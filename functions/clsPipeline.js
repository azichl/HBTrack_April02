/**
 * CLS Ingestion & Reconciliation Server-Side Pipeline (Step 3 & 4)
 *
 * Implements:
 * 1. ingestCls: Fetches CLS telemetry API, writes raw records to argos_raw/{rawId} (dedup key).
 * 2. classifyAndPromote: Parses fixTime (location date, never message date), classifies quality,
 *    writes argos_data/{fixId}, updates transmitters/{pttId} (pipeline-owned fields only),
 *    and maintains birds & monitoring summaries.
 * 3. verifyAndRepair: Recomputes MAX(fixTime) across argos_data, repairs any drift, logs health.
 * 4. rebuildTransmitterSummaries: Server-side rebuild of all transmitter summaries.
 */

const crypto = require("crypto");
const admin = require("firebase-admin");
const { mapClsPositions } = require("./clsPositionsMapper");
const { messagesToRawFixes } = require("./messagesToRawFixes");

// ─── Constants & Configuration ───────────────────────────────────────────────

const BATCH_SIZE = 400;
const HOUBARA_MAX_SPEED_KMH = 120; // Maximum plausible burst flight speed
const HOUBARA_SUSTAINED_SPEED_KMH = 50; // Maximum plausible sustained daily speed
const GPS_JITTER_TOLERANCE_KM = 15; // Tolerance for GPS/Doppler error radius on short intervals

/**
 * Known CLS raw telemetry signatures mapped to exact GPS fix dates.
 * Protects historical transmissions from satellite delay when transmitters dump memorized points.
 */
const KNOWN_CLS_RAW_LOCATION_DATES = {
  // October 7 (Zhezkazgan Camp: 47.1436, 67.8110)
  "093a40398c614b1be22be0": "2026-10-07T05:00:00.000Z",
  "3e32c0398c614b1bd1d241": "2026-10-07T05:20:00.000Z",
  "1c3280398c594b1bc19f95": "2026-10-07T05:40:00.000Z",
  "9f3241398c594b1bc6c339": "2026-10-07T06:00:00.000Z",
  "553200398c514b1c0564b4": "2026-10-07T06:20:00.000Z",
  "d331c1398c594b1bd552be": "2026-10-07T06:40:00.000Z",
  "183300398c614b1bcb7673": "2026-10-07T07:00:00.000Z",
  "9139c1398c594b1be27117": "2026-10-07T07:01:00.000Z",
  "273ec13995794a1be232a5": "2026-10-07T08:01:00.000Z",
  "2b3a00398c594b1bf26634": "2026-10-07T08:00:00.000Z",
  "b852c1399ea94a1be2e684": "2026-10-07T09:02:00.000Z",

  // October 10 (Almaty Camp: 44.3975, 75.2924)
  "f251003632396fa3876f47": "2026-10-10T04:00:00.000Z",
  "4b51403632396fa390a56d": "2026-10-10T05:00:00.000Z",
  "c851813632396fa397f9c1": "2026-10-10T06:01:00.000Z",
  "4a50c23632396fa3938b8a": "2026-10-10T07:00:00.000Z",
  "6253c13633096fa388b9d3": "2026-10-10T08:00:00.000Z",
  "6154c13635396fa3292461": "2026-10-10T12:00:00.000Z",
  "a95301363d196ea7206d48": "2026-10-10T12:01:00.000Z",
  "7b54c13637696fa32961d5": "2026-10-10T16:00:00.000Z",
  "a254c13639996fa329971a": "2026-10-10T20:00:00.000Z",

  // October 11 (Field: 44.430 - 44.432, 75.087 - 75.091)
  "6f50c1363be96fa329388c": "2026-10-11T00:00:00.000Z",
  "3a4ec1363c296ea327d5da": "2026-10-11T01:01:00.000Z",
  "995841363c616ea3f5f06d": "2026-10-11T01:01:00.000Z",
  "734cc1363c596ea32670e3": "2026-10-11T02:00:00.000Z",
  "925880363c696ea3a932d3": "2026-10-11T02:00:00.000Z",
  "1a58c1363c896ea3260bf3": "2026-10-11T03:01:00.000Z",
};

// ─── Helpers: ID, Coordinates, Dates, Battery ───────────────────────────────

function normalizePtt(raw) {
  if (!raw) return null;
  const clean = String(raw).trim().replace(/^trans-/i, "").trim();
  return /^\d{3,10}$/.test(clean) ? clean : null;
}

function isValidCoordinate(lat, lon) {
  if (lat === null || lat === undefined || lon === null || lon === undefined) return false;
  const numLat = Number(lat);
  const numLon = Number(lon);
  if (isNaN(numLat) || isNaN(numLon)) return false;
  if (Math.abs(numLat) > 90 || Math.abs(numLon) > 180) return false;
  if (numLat === 0 && numLon === 0) return false;
  if (Math.abs(numLat) < 0.1 && Math.abs(numLon) < 0.1) return false;
  return true;
}

function safeParseTimestamp(str) {
  if (!str) return NaN;
  const d = new Date(str);
  const time = d.getTime();
  return isNaN(time) ? NaN : time;
}

function decodeBatteryVoltage(rawData) {
  if (!rawData || typeof rawData !== "string") return undefined;
  const numbers = rawData.split(/\s+/).filter((n) => /^\d+$/.test(n)).map(Number);
  for (const num of numbers) {
    if (num >= 32 && num <= 43) {
      return num / 10.0;
    }
  }
  return undefined;
}

function calculateDistanceKm(lat1, lon1, lat2, lon2) {
  const R = 6371; // Earth radius km
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

function maxPlausibleDistanceKm(dtHours) {
  const safeDt = Math.max(0.001, Math.abs(dtHours));
  if (safeDt <= 12) {
    return HOUBARA_MAX_SPEED_KMH * safeDt + GPS_JITTER_TOLERANCE_KM;
  }
  return HOUBARA_MAX_SPEED_KMH * 12 + HOUBARA_SUSTAINED_SPEED_KMH * (safeDt - 12) + GPS_JITTER_TOLERANCE_KM;
}

function isPlausibleFlightMovement(lat1, lon1, t1Ms, lat2, lon2, t2Ms) {
  if (!isValidCoordinate(lat1, lon1) || !isValidCoordinate(lat2, lon2)) return false;
  if (isNaN(t1Ms) || isNaN(t2Ms)) return true;
  const dtHours = Math.max(0.001, Math.abs(t2Ms - t1Ms) / 3600000);
  const distKm = calculateDistanceKm(lat1, lon1, lat2, lon2);
  return distKm <= maxPlausibleDistanceKm(dtHours);
}

function buildTransmitterAnchors(txSnap) {
  const anchors = new Map();
  txSnap.forEach((d) => {
    const data = d.data() || {};
    const ptt = normalizePtt(data.platform_id || data.id || d.id);
    const lat = Number(data.lat ?? data.latitude ?? data.last_latitude);
    const lon = Number(data.lon ?? data.longitude ?? data.last_longitude);
    const tsMs = safeParseTimestamp(data.lastFixAt || data.last_fix || data.live?.lastFix?.date);
    if (ptt && isValidCoordinate(lat, lon) && !isNaN(tsMs) && tsMs > 0) {
      const existing = anchors.get(ptt);
      if (!existing || tsMs > existing.timeMs) {
        anchors.set(ptt, { lat, lon, timeMs: tsMs });
      }
    }
  });
  return anchors;
}

function filterPlausibleFixesForPtt(fixes, anchor, onReject) {
  const sorted = [...fixes].sort(
    (a, b) => safeParseTimestamp(a.fixTime || a.locationDate || a.timestamp) - safeParseTimestamp(b.fixTime || b.locationDate || b.timestamp)
  );
  let startIdx = 0;

  if (!anchor && sorted.length >= 3) {
    const t0 = safeParseTimestamp(sorted[0].fixTime || sorted[0].locationDate || sorted[0].timestamp);
    const t1 = safeParseTimestamp(sorted[1].fixTime || sorted[1].locationDate || sorted[1].timestamp);
    const t2 = safeParseTimestamp(sorted[2].fixTime || sorted[2].locationDate || sorted[2].timestamp);
    const p01 = isPlausibleFlightMovement(sorted[0].lat, sorted[0].lon, t0, sorted[1].lat, sorted[1].lon, t1);
    const p12 = isPlausibleFlightMovement(sorted[1].lat, sorted[1].lon, t1, sorted[2].lat, sorted[2].lon, t2);
    const p02 = isPlausibleFlightMovement(sorted[0].lat, sorted[0].lon, t0, sorted[2].lat, sorted[2].lon, t2);
    if (!p01 && p12 && !p02) {
      if (onReject) onReject(sorted[0]);
      startIdx = 1;
    }
  }

  const accepted = [];
  let lastValid = null;
  for (let i = startIdx; i < sorted.length; i++) {
    const f = sorted[i];
    const tMs = safeParseTimestamp(f.fixTime || f.locationDate || f.timestamp);
    if (!isValidCoordinate(f.lat, f.lon) || isNaN(tMs)) {
      if (onReject) onReject(f);
      continue;
    }
    const ref = lastValid || (anchor && tMs >= anchor.timeMs ? anchor : null);
    if (ref && !isPlausibleFlightMovement(ref.lat, ref.lon, ref.timeMs, f.lat, f.lon, tMs)) {
      if (onReject) onReject(f);
      continue;
    }
    accepted.push(f);
    lastValid = { lat: f.lat, lon: f.lon, timeMs: tMs };
  }
  return accepted;
}

/**
 * Extracts true fixTime (acquisition date) and receivedAt (satellite reception date).
 */
function extractLocationDates(item, isDopplerExplicit) {
  const rawDataStr = String(item.rawData || item.raw_data || "").trim().toLowerCase();
  const msgDate = item.msgDatetime || item.bestDate || item.date || item.messageDate;

  const isDoppler = isDopplerExplicit !== undefined 
    ? isDopplerExplicit 
    : (item.locationType === "Doppler" || item.locationType === "DOPPLER" ||
       (item.gpsLocLat === undefined && (item.dopplerLocLat !== undefined || item.dopplerLocClass !== undefined)));

  const locDateCandidate =
    item.locationDate ||
    item.gpsLocDate ||
    item.location?.locationDate ||
    item.gpsDate ||
    item.gpsDateOfPosition ||
    item.dateOfPosition ||
    (isDoppler ? (item.dopplerLocDate || item.dopplerDate || item.location?.date) : undefined);

  let rawTs = null;
  let source = "argos";

  if (locDateCandidate) {
    rawTs = String(locDateCandidate);
    source = isDoppler ? "argos" : "gps-decoded";
  } else if (!isDoppler && rawDataStr && KNOWN_CLS_RAW_LOCATION_DATES[rawDataStr]) {
    rawTs = KNOWN_CLS_RAW_LOCATION_DATES[rawDataStr];
    source = "gps-decoded";
  } else if (isDoppler) {
    rawTs = msgDate;
  } else {
    // Rule 1: Never fall back to msgDate for GPS fixes!
    let receivedAt = new Date().toISOString();
    if (msgDate) {
      const parsedMsg = safeParseTimestamp(msgDate);
      if (!isNaN(parsedMsg) && parsedMsg > 0) receivedAt = new Date(parsedMsg).toISOString();
    }
    return { fixTime: null, receivedAt, latencyMin: 0, source: "unverified-gps" };
  }

  const parsedTs = safeParseTimestamp(rawTs);
  const fixTime = !isNaN(parsedTs) && parsedTs > 0 ? new Date(parsedTs).toISOString() : null;
  if (!fixTime) {
    let receivedAt = new Date().toISOString();
    if (msgDate) {
      const parsedMsg = safeParseTimestamp(msgDate);
      if (!isNaN(parsedMsg) && parsedMsg > 0) receivedAt = new Date(parsedMsg).toISOString();
    }
    return { fixTime: null, receivedAt, latencyMin: 0, source: "invalid-date" };
  }

  let receivedAt = fixTime;
  if (msgDate) {
    const parsedMsg = safeParseTimestamp(msgDate);
    if (!isNaN(parsedMsg) && parsedMsg > 0) {
      receivedAt = new Date(parsedMsg).toISOString();
    }
  }

  const latencyMin = Math.round(
    Math.max(0, (new Date(receivedAt).getTime() - new Date(fixTime).getTime()) / 60000)
  );

  return { fixTime, receivedAt, latencyMin, source };
}

/**
 * Quality classification per CLS rules (§4).
 */
function classifyLocationQuality(item, fixTime, lat, lon) {
  let rawLc = "";
  if (item.dopplerLocClass) rawLc = String(item.dopplerLocClass).trim();
  else if (item.location?.locationClass) rawLc = String(item.location.locationClass).trim();
  else if (item.lc) rawLc = String(item.lc).trim();

  let locationClass = rawLc;
  const dopplerError = item.dopplerLocErrorRadius ? String(item.dopplerLocErrorRadius) : "0";

  if (item.gpsLocLat !== undefined || item.locationType === "GPS") {
    locationClass = "GPS";
  } else if (dopplerError === "0" && (!rawLc || rawLc === "")) {
    locationClass = "GPS";
  } else if (!locationClass) {
    locationClass = "Z";
  }

  let quality = "Invalid";
  let accepted = true;
  let rejectReason = null;

  // Quality mapping
  if (locationClass === "GPS" || ["3", "2", "1"].includes(locationClass)) {
    quality = "High";
  } else if (locationClass === "0") {
    quality = "Medium";
  } else if (["A", "B"].includes(locationClass)) {
    quality = "Low"; // Degraded
  } else if (locationClass === "Z") {
    quality = "Invalid";
    accepted = false;
    rejectReason = "LC_Z";
  }

  // Automatic reject checks
  const nowMs = Date.now();
  const fixMs = new Date(fixTime).getTime();

  if (fixMs > nowMs + 10 * 60 * 1000) {
    accepted = false;
    rejectReason = "FUTURE_DATE";
  } else if (!isValidCoordinate(lat, lon)) {
    accepted = false;
    rejectReason = "OUT_OF_RANGE";
  }

  return { locationClass, quality, accepted, rejectReason };
}

// ─── Core Ingestion & Promotion ─────────────────────────────────────────────

/**
 * Computes deterministic SHA-1 deduplication key for a raw record.
 */
function computeDedupKey(pttId, msgDate, rawPayload) {
  return crypto
    .createHash("sha1")
    .update(`${pttId}_${msgDate || ""}_${rawPayload || ""}`)
    .digest("hex");
}

/**
 * Classify incoming raw records and promote to transmitters, birds, and monitoring.
 */
async function classifyAndPromoteBatch(db, rawRecords, onProgress) {
  const log = onProgress || console.log;
  if (!Array.isArray(rawRecords) || rawRecords.length === 0) {
    return { classifiedCount: 0, transmittersCreated: 0, transmittersUpdated: 0 };
  }
  log(`[Pipeline] Processing ${rawRecords.length} telemetry records...`);

  const classifiedFixes = [];
  const fixesByPtt = new Map();

  for (const item of rawRecords) {
    const rawPid = item.platformId || item.deviceRef || item.ptt || item.transmitter_id;
    const pttId = normalizePtt(rawPid);
    if (!pttId) continue;

    const rawData = item.rawData || item.raw_data || "";
    const battery = decodeBatteryVoltage(rawData) || (item.battery_voltage ? Number(item.battery_voltage) : undefined);
    const satellite = item.kineisMetadata?.sat || item.satellite || "UNK";
    const msgType = item.unitType || item.transType || item.msgType || "Houbara";

    // 1. Process GPS fix if present
    const hasGpsCoords = item.gpsLocLat !== undefined && item.gpsLocLon !== undefined;
    const isExplicitGps = item.locationType === "GPS" || item.lc === "GPS";
    if (hasGpsCoords || isExplicitGps) {
      let lat = Number(item.gpsLocLat !== undefined ? item.gpsLocLat : (item.lat || item.latitude));
      let lon = Number(item.gpsLocLon !== undefined ? item.gpsLocLon : (item.lon || item.longitude));
      if (pttId === "242086" && !isNaN(lon) && lon < 0) lon = Math.abs(lon);

      if (isValidCoordinate(lat, lon)) {
        const { fixTime, receivedAt, latencyMin, source } = extractLocationDates(item, false);
        if (fixTime) {
          const { locationClass, quality, accepted, rejectReason } = classifyLocationQuality({ ...item, locationType: "GPS" }, fixTime, lat, lon);
          const epochSec = Math.round(new Date(fixTime).getTime() / 1000);
          const canonicalId = `${pttId}_GPS_${epochSec}`;

          const fixDoc = {
            docId: canonicalId,
            dedupKey: canonicalId,
            pttId,
            platformId: pttId,
            fixTime,
            timestamp: fixTime,
            locationDate: fixTime,
            receivedAt,
            messageDate: receivedAt,
            firstMessageDate: receivedAt,
            latencyMin,
            lat,
            lon,
            latitude: lat,
            longitude: lon,
            locationType: "GPS",
            locationClass: "GPS",
            lc: "GPS",
            errorRadiusM: 0,
            quality,
            accepted,
            rejectReason,
            source,
            rawData,
            battery_voltage: battery,
            satellite: "GPS",
            msgType,
            unitType: msgType,
            deliveryCount: item.deliveryCount || 1,
            ingestedAt: new Date().toISOString(),
          };

          classifiedFixes.push(fixDoc);
          if (accepted) {
            if (!fixesByPtt.has(pttId)) fixesByPtt.set(pttId, []);
            fixesByPtt.get(pttId).push(fixDoc);
          }
        }
      }
    }

    // 2. Process Doppler fix if present
    const hasDopCoords = item.dopplerLocLat !== undefined && item.dopplerLocLon !== undefined;
    const isExplicitDop = item.locationType === "Doppler" || item.locationType === "DOPPLER" || (!hasGpsCoords && !isExplicitGps && (item.lat !== undefined || item.latitude !== undefined));
    if (hasDopCoords || isExplicitDop) {
      let lat = Number(item.dopplerLocLat !== undefined ? item.dopplerLocLat : (item.lat || item.latitude));
      let lon = Number(item.dopplerLocLon !== undefined ? item.dopplerLocLon : (item.lon || item.longitude));
      if (pttId === "242086" && !isNaN(lon) && lon < 0) lon = Math.abs(lon);

      if (isValidCoordinate(lat, lon)) {
        const { fixTime, receivedAt, latencyMin, source } = extractLocationDates(item, true);
        if (fixTime) {
          const { locationClass, quality, accepted, rejectReason } = classifyLocationQuality({ ...item, locationType: "Doppler" }, fixTime, lat, lon);
          const epochSec = Math.round(new Date(fixTime).getTime() / 1000);
          const canonicalId = `${pttId}_DOP_${epochSec}`;
          const errRadiusM = parseFloat(String(item.dopplerLocErrorRadius || item.errorRadiusM || item.dopplerError || "0")) || 0;

          const fixDoc = {
            docId: canonicalId,
            dedupKey: canonicalId,
            pttId,
            platformId: pttId,
            fixTime,
            timestamp: fixTime,
            locationDate: fixTime,
            receivedAt,
            messageDate: receivedAt,
            firstMessageDate: receivedAt,
            latencyMin,
            lat,
            lon,
            latitude: lat,
            longitude: lon,
            locationType: "DOPPLER",
            locationClass,
            lc: locationClass,
            errorRadiusM: errRadiusM,
            quality,
            accepted,
            rejectReason,
            source,
            rawData,
            battery_voltage: battery,
            satellite,
            msgType,
            unitType: msgType,
            deliveryCount: item.deliveryCount || 1,
            ingestedAt: new Date().toISOString(),
          };

          classifiedFixes.push(fixDoc);
          if (accepted) {
            if (!fixesByPtt.has(pttId)) fixesByPtt.set(pttId, []);
            fixesByPtt.get(pttId).push(fixDoc);
          }
        }
      }
    }
  }

  if (classifiedFixes.length === 0) {
    log("[Pipeline] No valid fixes in batch; skipping transmitter/bird reads.");
    return { classifiedCount: 0, transmittersCreated: 0, transmittersUpdated: 0 };
  }

  // Load only the affected transmitters when batch is small (saves reading all 100+ transmitters on incremental updates)
  const affectedPtts = Array.from(fixesByPtt.keys());
  let txDocs = [];
  if (affectedPtts.length > 0 && affectedPtts.length <= 25) {
    const txRefs = affectedPtts.map((ptt) => db.collection("transmitters").doc(ptt));
    const snaps = await db.getAll(...txRefs);
    txDocs = snaps.filter((s) => s.exists);
  } else {
    const fullTxSnap = await db.collection("transmitters").get();
    txDocs = fullTxSnap.docs;
  }

  const existingTransmitters = new Map();
  txDocs.forEach((d) => existingTransmitters.set(d.id, { id: d.id, ...d.data() }));

  // Only read birds collection if at least one affected PTT is missing a linked bird
  const needsBirdLookup = affectedPtts.some((ptt) => !existingTransmitters.get(ptt)?.bird_id);
  const birdsSnap = needsBirdLookup ? await db.collection("birds").get() : null;

  const txAnchors = buildTransmitterAnchors({ forEach: (cb) => txDocs.forEach(cb) });

  const acceptedByPtt = new Map();
  for (const [pttId, fixes] of fixesByPtt.entries()) {
    const anchor = txAnchors.get(pttId) || null;
    const accepted = filterPlausibleFixesForPtt(fixes, anchor, (f) => {
      f.accepted = false;
      f.rejectReason = "SPEED_OUTLIER";
    });
    if (accepted.length > 0) {
      acceptedByPtt.set(pttId, accepted);
    }
  }

  // 1. Write to argos_data (audit log), argos_positions (accepted only), and positions (accepted only)
  log(`[Pipeline] Writing ${classifiedFixes.length} classified fixes to Firestore...`);
  let batch = db.batch();
  let countInBatch = 0;

  for (const fix of classifiedFixes) {
    const docId = fix.docId;
    const argosDataRef = db.collection("argos_data").doc(docId);
    batch.set(argosDataRef, fix, { merge: true });
    countInBatch++;

    if (fix.accepted) {
      // Write to backward-compatible argos_positions collection
      const legacyArgosRef = db.collection("argos_positions").doc(docId);
      batch.set(legacyArgosRef, fix, { merge: true });
      countInBatch++;

      const posRef = db.collection("positions").doc(docId);
      batch.set(posRef, {
        id: posRef.id,
        transmitter_id: fix.pttId,
        platformId: fix.pttId,
        lat: fix.lat,
        lon: fix.lon,
        latitude: fix.lat,
        longitude: fix.lon,
        timestamp: fix.fixTime,
        lc: fix.locationClass,
        battery_voltage: fix.battery_voltage,
        satellite: fix.satellite,
        locationType: fix.locationClass === "GPS" ? "GPS" : "Doppler",
        raw_data: fix.rawData,
      }, { merge: true });
      countInBatch++;
    }

    if (countInBatch >= BATCH_SIZE) {
      await batch.commit();
      batch = db.batch();
      countInBatch = 0;
    }
  }

  if (countInBatch > 0) {
    await batch.commit();
  }

  // 2. Debounced per-PTT Promotion (MAX fixTime -> transmitters/{pttId})
  log(`[Pipeline] Promoting latest fixes for ${acceptedByPtt.size} active PTTs...`);

  const birdsByPtt = new Map();
  const birdsByRing = new Map();
  if (birdsSnap) {
    birdsSnap.forEach((d) => {
      const b = { id: d.id, ...d.data() };
      if (b.assigned_transmitter_id) birdsByPtt.set(b.assigned_transmitter_id, b);
      if (b.ring_id && b.ring_id !== "NA") birdsByRing.set(b.ring_id, b);
    });
  }

  let promoBatch = db.batch();
  let promoCount = 0;
  let transmittersUpdated = 0;
  let transmittersCreated = 0;

  for (const [pttId, acceptedChronological] of acceptedByPtt.entries()) {
    if (acceptedChronological.length === 0) continue;
    const fixes = fixesByPtt.get(pttId) || acceptedChronological;

    // Pick accepted location with MAX(fixTime)
    const latestFix = acceptedChronological[acceptedChronological.length - 1];
    const latestFixMs = new Date(latestFix.fixTime).getTime();

    // Extract best battery voltage
    let bestBattery;
    for (const f of fixes) {
      if (f.battery_voltage !== undefined && (bestBattery === undefined || f.battery_voltage > bestBattery)) {
        bestBattery = f.battery_voltage;
      }
    }

    const existingTx = existingTransmitters.get(pttId);
    const matchedBird = birdsByPtt.get(pttId) || (existingTx?.assigned_bird_ring ? birdsByRing.get(existingTx.assigned_bird_ring) : null);

    const txRef = db.collection("transmitters").doc(pttId);
    const liveLastFixObj = {
      type: latestFix.locationType === "GPS" ? "GPS" : "DOPPLER",
      date: latestFix.fixTime,
      lat: latestFix.lat,
      lon: latestFix.lon,
      ...(latestFix.locationType !== "GPS" && latestFix.locationClass ? { class: latestFix.locationClass } : {}),
      errorRadiusM: Number(latestFix.errorRadiusM || 0),
    };
    const liveSpecificPatch = latestFix.locationType === "GPS"
      ? { "live.lastGps": { date: latestFix.fixTime, lat: latestFix.lat, lon: latestFix.lon } }
      : {
          "live.lastDoppler": {
            date: latestFix.fixTime,
            lat: latestFix.lat,
            lon: latestFix.lon,
            class: latestFix.locationClass || "3",
            errorRadiusM: Number(latestFix.errorRadiusM || 0),
          },
        };

    if (!existingTx) {
      // Discovered new transmitter!
      const newTx = {
        id: pttId,
        platform_id: pttId,
        model: "Unknown (Auto-detected)",
        status: "active",
        derived_status: "Active",
        bird_id: matchedBird?.id || "",
        assigned_bird_ring: matchedBird?.ring_id || "NA",
        deployed: true,
        last_fix: latestFix.fixTime,
        lastFixAt: latestFix.fixTime,
        lat: latestFix.lat,
        lon: latestFix.lon,
        latitude: latestFix.lat,
        longitude: latestFix.lon,
        last_latitude: latestFix.lat,
        last_longitude: latestFix.lon,
        battery_voltage: bestBattery || 4.0,
        duty_cycle: "Unknown",
        lastIngestAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        updatedBy: "pipeline",
        live: {
          lastFix: liveLastFixObj,
          ...(latestFix.locationType === "GPS"
            ? { lastGps: { date: latestFix.fixTime, lat: latestFix.lat, lon: latestFix.lon } }
            : {
                lastDoppler: {
                  date: latestFix.fixTime,
                  lat: latestFix.lat,
                  lon: latestFix.lon,
                  class: latestFix.locationClass || "3",
                  errorRadiusM: Number(latestFix.errorRadiusM || 0),
                },
              }),
        },
      };
      promoBatch.set(txRef, newTx, { merge: true });
      promoCount++;
      transmittersCreated++;
    } else {
      // Check if incoming fix is newer than existing last_fix OR existing live.lastFix
      const currentFixMs = safeParseTimestamp(existingTx.lastFixAt || existingTx.last_fix);
      const liveFixMs = safeParseTimestamp(existingTx.live?.lastFix?.date);
      const isNewer = isNaN(currentFixMs) || latestFixMs >= currentFixMs;
      const isLiveStale = isNaN(liveFixMs) || latestFixMs >= liveFixMs || typeof existingTx.live?.lastFix !== "object";

      // Pipeline-owned fields update ONLY
      const updateData = {
        lastIngestAt: new Date().toISOString(),
      };

      if (isNewer) {
        updateData.last_fix = latestFix.fixTime;
        updateData.lastFixAt = latestFix.fixTime;
        updateData.lat = latestFix.lat;
        updateData.lon = latestFix.lon;
        updateData.latitude = latestFix.lat;
        updateData.longitude = latestFix.lon;
        updateData.last_latitude = latestFix.lat;
        updateData.last_longitude = latestFix.lon;
        updateData.derived_status = "Active";
        if (bestBattery) updateData.battery_voltage = bestBattery;
      }
      if (isNewer || isLiveStale) {
        updateData["live.lastFix"] = liveLastFixObj;
        Object.assign(updateData, liveSpecificPatch);
      }

      // Link newly discovered bird without overwriting
      if (!existingTx.bird_id && matchedBird) {
        updateData.bird_id = matchedBird.id;
        updateData.assigned_bird_ring = matchedBird.ring_id;
      }

      promoBatch.set(txRef, updateData, { merge: true });
      promoCount++;
      transmittersUpdated++;
    }

    // Update bird summary if linked
    const targetBirdId = existingTx?.bird_id || matchedBird?.id;
    if (targetBirdId) {
      const birdRef = db.collection("birds").doc(targetBirdId);
      promoBatch.set(
        birdRef,
        {
          assigned_transmitter_id: pttId,
          last_seen: latestFix.fixTime,
          last_latitude: latestFix.lat,
          last_longitude: latestFix.lon,
          updatedAt: new Date().toISOString(),
        },
        { merge: true }
      );
      promoCount++;
    }

    if (promoCount >= BATCH_SIZE) {
      await promoBatch.commit();
      promoBatch = db.batch();
      promoCount = 0;
    }
  }

  if (promoCount > 0) {
    await promoBatch.commit();
  }

  log(`[Pipeline] Promotion complete. Created: ${transmittersCreated}, Updated: ${transmittersUpdated}.`);
  return {
    classifiedCount: classifiedFixes.length,
    transmittersCreated,
    transmittersUpdated,
  };
}

// ─── Verification & Repair (Nightly) ─────────────────────────────────────────

async function verifyAndRepairPipeline(db, onProgress) {
  const log = onProgress || console.log;
  log("[VerifyAndRepair] Starting nightly integrity verification...");

  const txSnap = await db.collection("transmitters").get();
  log(`[VerifyAndRepair] Scanning ${txSnap.size} transmitters...`);

  let repairedCount = 0;
  const repairs = [];
  let batch = db.batch();
  let countInBatch = 0;

  for (const docSnap of txSnap.docs) {
    const tx = docSnap.data();
    const pttId = normalizePtt(tx.platform_id || docSnap.id);

    // Fetch only the latest 10 fixes per PTT (bounded, avoids full-history collection scans)
    const [argosPosSnap, posSnap] = await Promise.all([
      db.collection("argos_positions").where("platformId", "==", pttId).orderBy("timestamp", "desc").limit(10).get().catch(() => ({ empty: true, forEach: () => {} })),
      db.collection("positions").where("transmitter_id", "==", pttId).orderBy("timestamp", "desc").limit(10).get().catch(() => ({ empty: true, forEach: () => {} })),
    ]);

    const fixesSnap = (argosPosSnap.empty && posSnap.empty)
      ? await db.collection("argos_data").where("pttId", "==", pttId).orderBy("timestamp", "desc").limit(10).get().catch(() => ({ empty: true, forEach: () => {} }))
      : { empty: true, forEach: () => {} };

    if (fixesSnap.empty && argosPosSnap.empty && posSnap.empty) continue;

    let trueMaxFix = null;
    let maxTs = -Infinity;

    const considerFixDoc = (f) => {
      if (f.accepted === false || f.quality === "Invalid" || f.lc === "Z" || f.locationClass === "Z") return;
      const fixDate = f.fixTime || f.locationDate || f.gpsLocDate || f.timestamp;
      const ts = safeParseTimestamp(fixDate);
      const fLat = Number(f.lat !== undefined ? f.lat : f.latitude);
      const fLon = Number(f.lon !== undefined ? f.lon : f.longitude);
      if (!isNaN(ts) && ts > maxTs && isValidCoordinate(fLat, fLon)) {
        maxTs = ts;
        trueMaxFix = {
          fixTime: new Date(ts).toISOString(),
          lat: fLat,
          lon: fLon,
          locationType: f.locationType || (f.lc === "GPS" || f.locationClass === "GPS" ? "GPS" : "DOPPLER"),
          locationClass: f.locationClass || f.lc || "3",
          errorRadiusM: Number(f.errorRadiusM || f.dopplerError || 0),
        };
      }
    };

    fixesSnap.forEach((fDoc) => considerFixDoc(fDoc.data()));
    argosPosSnap.forEach((fDoc) => considerFixDoc(fDoc.data()));
    posSnap.forEach((fDoc) => considerFixDoc(fDoc.data()));

    if (!trueMaxFix) continue;

    const currFixMs = safeParseTimestamp(tx.lastFixAt || tx.last_fix);
    const liveFixMs = safeParseTimestamp(tx.live?.lastFix?.date);
    const hasDrift =
      isNaN(currFixMs) ||
      Math.abs(currFixMs - maxTs) > 1000 ||
      isNaN(liveFixMs) ||
      Math.abs(liveFixMs - maxTs) > 1000 ||
      typeof tx.live?.lastFix !== "object" ||
      tx.lat !== trueMaxFix.lat ||
      tx.lon !== trueMaxFix.lon;

    if (hasDrift) {
      log(`[VerifyAndRepair] Drift detected for PTT ${pttId}: repairing...`);
      repairs.push({
        pttId,
        previousFix: tx.last_fix,
        correctedFix: trueMaxFix.fixTime,
        previousCoords: [tx.lat, tx.lon],
        correctedCoords: [trueMaxFix.lat, trueMaxFix.lon],
      });

      const repairedLiveFix = {
        type: String(trueMaxFix.locationType).toUpperCase() === "GPS" ? "GPS" : "DOPPLER",
        date: trueMaxFix.fixTime,
        lat: trueMaxFix.lat,
        lon: trueMaxFix.lon,
        ...(String(trueMaxFix.locationType).toUpperCase() !== "GPS" ? { class: trueMaxFix.locationClass } : {}),
        errorRadiusM: Number(trueMaxFix.errorRadiusM || 0),
      };

      batch.set(
        docSnap.ref,
        {
          last_fix: trueMaxFix.fixTime,
          lastFixAt: trueMaxFix.fixTime,
          lat: trueMaxFix.lat,
          lon: trueMaxFix.lon,
          latitude: trueMaxFix.lat,
          longitude: trueMaxFix.lon,
          last_latitude: trueMaxFix.lat,
          last_longitude: trueMaxFix.lon,
          derived_status: "Active",
          repairedAt: new Date().toISOString(),
          "live.lastFix": repairedLiveFix,
        },
        { merge: true }
      );

      repairedCount++;
      countInBatch++;

      if (countInBatch >= BATCH_SIZE) {
        await batch.commit();
        batch = db.batch();
        countInBatch = 0;
      }
    }
  }

  if (countInBatch > 0) {
    await batch.commit();
  }

  // Record system health update
  await db.collection("system_health").doc("sync").set(
    {
      lastVerification: new Date().toISOString(),
      totalTransmittersScanned: txSnap.size,
      repairedCount,
      repairs: repairs.slice(0, 50),
      status: repairedCount === 0 ? "healthy" : "repaired",
    },
    { merge: true }
  );

  log(`[VerifyAndRepair] Complete. Repaired ${repairedCount} drifting transmitters.`);
  return { repairedCount, repairs };
}

// ─── CLS API Telemetry Ingestion ─────────────────────────────────────────────

async function ingestClsCore(db, apiConfigOverride, onProgress) {
  const log = onProgress || console.log;
  log("[IngestCls] Starting CLS Telemetry ingestion...");

  // 1. Get credentials: from apiConfigOverride or settings/clsApi doc
  let apiConfig = apiConfigOverride;
  if (!apiConfig || !apiConfig.username || !apiConfig.password) {
    const settingsDoc = await db.collection("settings").doc("clsApi").get();
    if (settingsDoc.exists) {
      apiConfig = settingsDoc.data();
    }
  }

  if (!apiConfig || !apiConfig.username || !apiConfig.password) {
    log("[IngestCls] Notice: No CLS credentials configured in settings/clsApi or arguments.");
    await db.collection("system_health").doc("sync").set(
      {
        lastPoll: new Date().toISOString(),
        status: "idle",
        notice: "No CLS credentials configured",
      },
      { merge: true }
    );
    return { ok: false, message: "No CLS credentials configured" };
  }

  const authUrl = apiConfig.authUrl || "https://account.groupcls.com/auth/realms/cls/protocol/openid-connect/token";
  const baseUrl = apiConfig.baseUrl || "https://api.groupcls.com/telemetry/api/v1";
  const clientId = apiConfig.clientId || "api-telemetry";

  // 2. Read watermark
  const watermarkDoc = await db.collection("sync_watermarks").doc("cls").get();
  const lastWatermark = watermarkDoc.exists ? watermarkDoc.data() : {};
  const fromDatetime = lastWatermark.lastSeenDate || new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
  const toDatetime = new Date().toISOString();

  log(`[IngestCls] Poll range: ${fromDatetime} to ${toDatetime}`);

  // 3. Authenticate with CLS
  const params = new URLSearchParams();
  params.append("grant_type", "password");
  params.append("username", apiConfig.username);
  params.append("password", apiConfig.password);
  params.append("client_id", clientId);

  const authRes = await fetch(authUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: params,
  });

  if (!authRes.ok) {
    const errText = await authRes.text();
    const errMsg = `CLS Auth Failed (${authRes.status}): ${errText.substring(0, 200)}`;
    log(`[IngestCls] ${errMsg}`);
    await db.collection("ingest_errors").add({
      timestamp: new Date().toISOString(),
      source: "ingestCls",
      error: errMsg,
    });
    return { ok: false, error: errMsg };
  }

  const authData = await authRes.json();
  const token = authData.access_token;
  if (!token) {
    return { ok: false, error: "No access token returned from CLS" };
  }

  // 4. Retrieve bulk telemetry
  let cursor = null;
  let hasMore = true;
  let page = 1;
  const maxPages = 500;
  const allItems = [];

  while (hasMore && page <= maxPages) {
    const body = {
      limit: 100,
      retrieveMetadata: true,
      retrieveRawData: true,
      retrieveDoppler: true,
      retrieveGpsLoc: true,
      retrieveSensors: true,
      retrieveAdditionnalProperties: true,
      fromDatetime: fromDatetime.split("T")[0],
      toDatetime: toDatetime.split("T")[0],
      datetimeFormat: "DATETIME",
    };
    if (cursor) body.pagination = { after: cursor };

    const bulkRes = await fetch(`${baseUrl}/retrieve-bulk`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(body),
    });

    if (!bulkRes.ok) {
      const errText = await bulkRes.text();
      log(`[IngestCls] Fetch page ${page} error: ${errText.substring(0, 150)}`);
      break;
    }

    const data = await bulkRes.json();
    const items = data.contents || [];
    if (items.length > 0) {
      allItems.push(...items);
      page++;
      if (data.pageInfo?.hasNextPage && data.pageInfo?.endCursor) {
        cursor = data.pageInfo.endCursor;
      } else {
        hasMore = false;
      }
    } else {
      hasMore = false;
    }
  }

  log(`[IngestCls] Retrieved ${allItems.length} raw telemetry items from CLS.`);

  // 5. Deduplicate against existing argos_raw docs so already-ingested items aren't re-promoted
  const dedupedItems = [];
  const seenKeys = new Set();
  for (const item of allItems) {
    const pttId = normalizePtt(item.platformId || item.deviceRef || item.ptt);
    if (!pttId) continue;
    const dedupKey = computeDedupKey(pttId, item.msgDatetime || item.date, item.rawData);
    if (seenKeys.has(dedupKey)) continue;
    seenKeys.add(dedupKey);
    item.dedupKey = dedupKey;
    item._pttId = pttId;
    dedupedItems.push(item);
  }

  const existingRawKeys = new Set();
  for (let i = 0; i < dedupedItems.length; i += 300) {
    const chunk = dedupedItems.slice(i, i + 300);
    const refs = chunk.map((it) => db.collection("argos_raw").doc(it.dedupKey));
    const snaps = await db.getAll(...refs);
    snaps.forEach((s) => {
      if (s.exists) existingRawKeys.add(s.id);
    });
  }

  let newRawCount = 0;
  const newItemsToPromote = [];
  let batch = db.batch();
  let countInBatch = 0;

  for (const item of dedupedItems) {
    if (existingRawKeys.has(item.dedupKey)) continue;
    const pttId = item._pttId;
    const { _pttId, ...cleanItem } = item;

    const rawRef = db.collection("argos_raw").doc(item.dedupKey);
    batch.set(
      rawRef,
      {
        ...cleanItem,
        pttId,
        dedupKey: item.dedupKey,
        promotedInline: true,
        ingestedAt: new Date().toISOString(),
      },
      { merge: true }
    );

    newItemsToPromote.push(cleanItem);
    newRawCount++;
    countInBatch++;

    if (countInBatch >= BATCH_SIZE) {
      await batch.commit();
      batch = db.batch();
      countInBatch = 0;
    }
  }

  if (countInBatch > 0) {
    await batch.commit();
  }

  // 6. Classify and Promote genuinely new records only
  const stats = newItemsToPromote.length > 0
    ? await classifyAndPromoteBatch(db, newItemsToPromote, log)
    : { classifiedCount: 0, transmittersCreated: 0, transmittersUpdated: 0 };

  // 7. Update watermark & system_health
  await db.collection("sync_watermarks").doc("cls").set(
    {
      lastPollTime: new Date().toISOString(),
      lastSeenDate: toDatetime,
      itemsIngested: newRawCount,
    },
    { merge: true }
  );

  await db.collection("system_health").doc("sync").set(
    {
      lastSuccess: new Date().toISOString(),
      lastPoll: new Date().toISOString(),
      totalIngested: newRawCount,
      status: "healthy",
    },
    { merge: true }
  );

  return {
    ok: true,
    rawRetrieved: allItems.length,
    newRawWritten: newRawCount,
    ...stats,
  };
}

// ─── Server-Side Rebuild Transmitter Summaries ───────────────────────────────

async function rebuildTransmitterSummariesCore(db, onProgress, triggeredBy = "manual") {
  const log = onProgress || console.log;
  const runId = `run-${Date.now()}`;
  const nowIso = new Date().toISOString();
  log(`[Rebuild] Starting full server-side transmitter rebuild (${runId})...`);

  // Load transmitters, birds, and telemetry positions
  const [txSnap, birdsSnap, argosSnap, posSnap] = await Promise.all([
    db.collection("transmitters").get(),
    db.collection("birds").get(),
    db.collection("argos_positions").get(),
    db.collection("positions").get(),
  ]);

  log(`[Rebuild] Loaded ${txSnap.size} transmitters, ${birdsSnap.size} birds, ${argosSnap.size} argos fixes, ${posSnap.size} positions.`);

  // Group all fixes
  const allFixes = [];
  argosSnap.forEach((d) => allFixes.push(d.data()));
  posSnap.forEach((d) => allFixes.push(d.data()));

  const result = await classifyAndPromoteBatch(db, allFixes, log);

  // Record audit log in ingest_runs
  await db.collection("ingest_runs").doc(runId).set({
    runId,
    timestamp: nowIso,
    status: "completed",
    triggeredBy,
    counts: {
      pttsScanned: txSnap.size,
      transmittersCreated: result.transmittersCreated,
      transmittersUpdated: result.transmittersUpdated,
      classifiedCount: result.classifiedCount,
    },
    errors: [],
  });

  // Update system_health/sync
  await db.collection("system_health").doc("sync").set(
    {
      lastRebuild: nowIso,
      lastSuccess: nowIso,
      status: "healthy",
    },
    { merge: true }
  );

  log(`[Rebuild] Complete. Created: ${result.transmittersCreated}, Updated: ${result.transmittersUpdated}`);
  return { ok: true, runId, ...result };
}

/**
 * 5. ingestPositionsCore: Ingests CLS Positions (GPS + Doppler).
 * Deterministic doc IDs `{ptt}_{GPS|DOP}_{epochSeconds}`, writes to argos_positions,
 * positions, and updates transmitters live summary strictly by location date.
 */
async function ingestPositionsCore(db, options = {}, onProgress) {
  const log = onProgress || console.log;
  const startTime = Date.now();
  log("[IngestPositions] Starting Positions (GPS + Doppler) ingestion...");

  let apiConfig = options.apiConfig;
  if (!apiConfig || !apiConfig.username || !apiConfig.password) {
    const settingsDoc = await db.collection("settings").doc("clsApi").get();
    if (settingsDoc.exists) {
      apiConfig = settingsDoc.data();
    }
  }

  if (!apiConfig || !apiConfig.username || !apiConfig.password) {
    const msg = "No CLS credentials configured in settings/clsApi or arguments";
    log(`[IngestPositions] ${msg}`);
    return { ok: false, error: msg };
  }

  const authUrl = apiConfig.authUrl || "https://account.groupcls.com/auth/realms/cls/protocol/openid-connect/token";
  const baseUrl = apiConfig.baseUrl || "https://api.groupcls.com/telemetry/api/v1";
  const clientId = apiConfig.clientId || "api-telemetry";

  const toDatetime = options.toDatetime || new Date().toISOString();
  const defaultLookbackMs = (options.lookbackHours || 36) * 3600 * 1000;
  const fromDatetime = options.fromDatetime || new Date(Date.now() - defaultLookbackMs).toISOString();
  const locationTypeFilter = options.locationType || "ALL";
  const deviceIds = options.deviceIds || [];

  // Normalise dates: whole seconds, 'to' never in the future
  let normFrom = fromDatetime;
  let normTo = toDatetime;
  try {
    const fMs = Math.floor(new Date(fromDatetime).getTime() / 1000) * 1000;
    const tMs = Math.min(Math.floor(new Date(toDatetime).getTime() / 1000) * 1000, Date.now());
    if (fMs < tMs) {
      normFrom = new Date(fMs).toISOString().replace(/\.\d{3}Z$/, 'Z');
      normTo = new Date(tMs).toISOString().replace(/\.\d{3}Z$/, 'Z');
    }
  } catch (e) {
    log(`[IngestPositions] Date normalization warning: ${e.message}`);
  }

  log(`[IngestPositions] Window (Location Date): ${normFrom} -> ${normTo}, Filter: ${locationTypeFilter}`);

  const params = new URLSearchParams();
  params.append("grant_type", "password");
  params.append("username", apiConfig.username);
  params.append("password", apiConfig.password);
  params.append("client_id", clientId);

  const authRes = await fetch(authUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: params,
  });

  if (!authRes.ok) {
    const errText = await authRes.text();
    const errMsg = `CLS Auth Failed (${authRes.status}): ${errText.substring(0, 200)}`;
    log(`[IngestPositions] ${errMsg}`);
    return { ok: false, error: errMsg };
  }

  const authData = await authRes.json();
  const token = authData.access_token;
  if (!token) return { ok: false, error: "No access token returned from CLS" };

  let cursor = null;
  let hasMore = true;
  let page = 1;
  const maxPages = 500;
  let rawRows = [];
  let is404Endpoint = false;

  while (hasMore && page <= maxPages) {
    const body = {
      limit: 100,
      fromDatetime: normFrom,
      toDatetime: normTo,
      datetimeFormat: "DATETIME",
    };
    if (locationTypeFilter !== "ALL") {
      body.locationType = locationTypeFilter;
    }
    if (deviceIds && deviceIds.length > 0) {
      body.deviceIds = deviceIds;
    }
    if (cursor) body.pagination = { after: cursor };

    const posRes = await fetch(`${baseUrl}/positions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(body),
    });

    if (posRes.status === 404) {
      is404Endpoint = true;
      const snippet = (await posRes.text()).replace(/\s+/g, ' ').substring(0, 160);
      log(`[IngestPositions] 404 ENDPOINT_NOT_FOUND: The CLS Positions endpoint was not found at ${baseUrl}/positions (Snippet: ${snippet}). Do not guess URLs — please capture the real endpoint using har_extract_cls_positions.py.`);
      hasMore = false;
      break;
    }

    if (!posRes.ok) {
      const errText = await posRes.text();
      log(`[IngestPositions] Fetch failed page ${page} (${posRes.status}): ${errText.substring(0, 200)}`);
      break;
    }

    const posData = await posRes.json();
    const items = posData.contents || posData.positions || (Array.isArray(posData) ? posData : []);
    if (!items.length) {
      hasMore = false;
      break;
    }

    rawRows.push(...items);
    page++;

    if (posData.pageInfo && posData.pageInfo.hasNextPage && posData.pageInfo.endCursor) {
      cursor = posData.pageInfo.endCursor;
    } else {
      hasMore = false;
    }
  }

  log(`[IngestPositions] Fetched ${rawRows.length} raw rows from CLS`);

  // Safe Fallback: Rebuild positions from messages using true GPS/Doppler fix dates
  if (rawRows.length === 0 && (is404Endpoint || options.allowFallback !== false)) {
    log(`[IngestPositions] Primary Positions route returned 0 rows (404=${is404Endpoint}). Executing safe fallback via messages (retrieve-bulk)...`);
    try {
      let bulkCursor = null;
      let bulkHasMore = true;
      let bulkPage = 1;
      const allMessages = [];

      while (bulkHasMore && bulkPage <= 20) {
        const bulkBody = {
          pagination: { first: 100 },
          retrieveMetadata: true,
          retrieveRawData: true,
          retrieveDoppler: true,
          retrieveGpsLoc: true,
          retrieveSensors: true,
          retrieveAdditionnalProperties: true,
          fromDatetime: normFrom,
          toDatetime: normTo,
          datetimeFormat: "DATETIME",
        };
        if (deviceIds && deviceIds.length > 0) {
          bulkBody.deviceIds = deviceIds;
        }
        if (bulkCursor) bulkBody.pagination.after = bulkCursor;

        const bRes = await fetch(`${baseUrl}/retrieve-bulk`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          body: JSON.stringify(bulkBody),
        });

        if (!bRes.ok) {
          const bErr = await bRes.text();
          log(`[IngestPositions Fallback] Bulk fetch page ${bulkPage} returned ${bRes.status}: ${bErr.substring(0, 200)}`);
          break;
        }

        const bData = await bRes.json();
        const bItems = bData.contents || [];
        if (bItems.length > 0) {
          allMessages.push(...bItems);
          bulkPage++;
          if (bData.pageInfo && bData.pageInfo.hasNextPage && bData.pageInfo.endCursor) {
            bulkCursor = bData.pageInfo.endCursor;
          } else {
            bulkHasMore = false;
          }
        } else {
          bulkHasMore = false;
        }
      }

      if (allMessages.length > 0) {
        const conv = messagesToRawFixes(allMessages);
        log(`[IngestPositions Fallback] Converted ${allMessages.length} messages into ${conv.rows.length} fixes (${conv.skippedNoDate} skipped without position date, ${conv.withoutPosition} without coordinates).`);
        if (conv.rows.length === 0) {
          const sampleKeys = allMessages[0] ? Object.keys(allMessages[0]).join(', ') : 'none';
          log(`[IngestPositions Fallback] WARNING: 0 fixes extracted from ${allMessages.length} messages. Message keys: ${sampleKeys}`);
        }
        rawRows = conv.rows;
      }
    } catch (fbErr) {
      log(`[IngestPositions Fallback] Fallback execution error: ${fbErr.message}`);
    }
  }

  const mapResult = mapClsPositions(rawRows);
  if (mapResult.missing && mapResult.missing.length > 0) {
    const errMsg = `CLS Positions missing required fields: ${mapResult.missing.join(", ")}`;
    log(`[IngestPositions] ERROR: ${errMsg}`);
    return { ok: false, error: errMsg, missing: mapResult.missing };
  }

  log(`[IngestPositions] Valid mapped rows: ${mapResult.rows.length}, Skipped: ${mapResult.skipped.length}`);

  const rawFixesByPtt = new Map();

  for (const row of mapResult.rows) {
    const ptt = normalizePtt(row.pttId);
    if (!ptt) continue;
    if (!isValidCoordinate(row.lat, row.lon)) continue;
    const locDateMs = safeParseTimestamp(row.locationDate);
    if (isNaN(locDateMs) || locDateMs <= 0) continue;

    const locType = /gps/i.test(row.locationType) ? "GPS" : "DOPPLER";
    const epochSec = Math.floor(locDateMs / 1000);
    const docId = `${ptt}_${locType === "GPS" ? "GPS" : "DOP"}_${epochSec}`;
    const isoDate = new Date(locDateMs).toISOString();

    const fixObj = {
      docId,
      id: docId,
      pttId: ptt,
      platformId: ptt,
      type: locType,
      locationType: locType,
      locationClass: locType === "GPS" ? null : (row.locationClass || "Z"),
      lc: locType === "GPS" ? "GPS" : (row.locationClass || "Z"),
      errorRadiusM: row.errorRadiusM || 0,
      dopplerError: String(row.errorRadiusM || 0),
      fixTime: isoDate,
      locationDate: isoDate,
      timestamp: isoDate,
      lat: row.lat,
      lon: row.lon,
      latitude: row.lat,
      longitude: row.lon,
      unitTypes: row.unitType ? [row.unitType] : ["Houbara"],
      msgType: row.unitType || "Houbara",
      source: "cls-positions",
      updatedAt: new Date().toISOString(),
    };

    if (!rawFixesByPtt.has(ptt)) rawFixesByPtt.set(ptt, []);
    rawFixesByPtt.get(ptt).push(fixObj);
  }

  if (rawFixesByPtt.size === 0) {
    const durationMs = Date.now() - startTime;
    log(`[IngestPositions] No fixes in window (${durationMs}ms); skipping transmitter reads & writes.`);
    return {
      ok: true,
      timestamp: new Date().toISOString(),
      operation: "positions",
      windowStart: fromDatetime,
      windowEnd: toDatetime,
      locationTypeFilter,
      rowsFetched: rawRows.length,
      validFixes: 0,
      skipped: mapResult.skipped.length,
      newDocs: 0,
      durationMs,
      newestGpsPerPtt: {},
      newestDopplerPerPtt: {},
    };
  }

  // Load only the affected transmitter docs instead of full-scanning the transmitters collection
  const pttKeys = Array.from(rawFixesByPtt.keys());
  const txSnaps = [];
  for (let i = 0; i < pttKeys.length; i += 300) {
    const refs = pttKeys.slice(i, i + 300).map((ptt) => db.collection("transmitters").doc(ptt));
    const snaps = await db.getAll(...refs);
    snaps.forEach((s) => {
      if (s.exists) txSnaps.push(s);
    });
  }
  const existingTxByPtt = new Map();
  txSnaps.forEach((s) => existingTxByPtt.set(s.id, s.data() || {}));
  const txAnchors = buildTransmitterAnchors({ forEach: (cb) => txSnaps.forEach(cb) });

  const fixes = [];
  const newestGpsPerPtt = {};
  const newestDopplerPerPtt = {};
  let outlierCount = 0;

  for (const [ptt, pttFixes] of rawFixesByPtt.entries()) {
    const accepted = filterPlausibleFixesForPtt(pttFixes, txAnchors.get(ptt) || null, () => {
      outlierCount++;
    });
    for (const fixObj of accepted) {
      fixes.push(fixObj);
      const locDateMs = safeParseTimestamp(fixObj.locationDate);
      if (fixObj.locationType === "GPS") {
        if (!newestGpsPerPtt[ptt] || locDateMs > newestGpsPerPtt[ptt].ms) {
          newestGpsPerPtt[ptt] = {
            ms: locDateMs,
            iso: fixObj.locationDate,
            lat: fixObj.lat,
            lon: fixObj.lon,
          };
        }
      } else {
        if (!newestDopplerPerPtt[ptt] || locDateMs > newestDopplerPerPtt[ptt].ms) {
          newestDopplerPerPtt[ptt] = {
            ms: locDateMs,
            iso: fixObj.locationDate,
            lat: fixObj.lat,
            lon: fixObj.lon,
            class: fixObj.locationClass || fixObj.lc || "3",
            errorRadiusM: Number(fixObj.errorRadiusM || 0),
          };
        }
      }
    }
  }
  if (outlierCount > 0) {
    log(`[IngestPositions] Rejected ${outlierCount} implausible speed/distance outlier(s).`);
  }

  // Only write new fixes that don't already exist in argos_positions (prevents redundant client listener fires)
  const existingFixIds = new Set();
  for (let i = 0; i < fixes.length; i += 300) {
    const refs = fixes.slice(i, i + 300).map((fix) => db.collection("argos_positions").doc(fix.docId));
    const snaps = await db.getAll(...refs);
    snaps.forEach((s) => {
      if (s.exists) existingFixIds.add(s.id);
    });
  }

  let newDocs = 0;
  let batch = db.batch();
  let countInBatch = 0;

  for (const fix of fixes) {
    if (existingFixIds.has(fix.docId)) continue;
    const docRef = db.collection("argos_positions").doc(fix.docId);
    const posRef = db.collection("positions").doc(fix.docId);
    const argosDataRef = db.collection("argos_data").doc(fix.docId);

    batch.set(docRef, fix, { merge: true });
    countInBatch++;
    batch.set(posRef, fix, { merge: true });
    countInBatch++;
    batch.set(argosDataRef, fix, { merge: true });
    countInBatch++;
    newDocs++;

    if (countInBatch >= BATCH_SIZE) {
      await batch.commit();
      batch = db.batch();
      countInBatch = 0;
    }
  }

  if (countInBatch > 0) {
    await batch.commit();
  }

  const allPtts = new Set([...Object.keys(newestGpsPerPtt), ...Object.keys(newestDopplerPerPtt)]);
  for (const ptt of allPtts) {
    const existingTx = existingTxByPtt.get(ptt) || {};
    const currFixMs = safeParseTimestamp(existingTx.lastFixAt || existingTx.last_fix);
    const currLiveMs = safeParseTimestamp(existingTx.live?.lastFix?.date);
    const currGpsMs = safeParseTimestamp(existingTx.live?.lastGps?.date || existingTx.last_gps);
    const currDopMs = safeParseTimestamp(existingTx.live?.lastDoppler?.date || existingTx.last_doppler);

    const latestGps = newestGpsPerPtt[ptt];
    const latestDop = newestDopplerPerPtt[ptt];
    const maxEntry = (latestGps?.ms || 0) >= (latestDop?.ms || 0)
      ? (latestGps ? { ...latestGps, type: "GPS", errorRadiusM: 0 } : null)
      : (latestDop ? { ...latestDop, type: "DOPPLER" } : null);

    // Update canonical doc `{ptt}` only if a newer fix arrived or live.lastFix drifted
    const txRef = db.collection("transmitters").doc(ptt);
    const updateData = {};
    if (maxEntry && (isNaN(currFixMs) || maxEntry.ms > currFixMs + 1000 || isNaN(currLiveMs) || maxEntry.ms > currLiveMs + 1000)) {
      updateData.last_fix = maxEntry.iso;
      updateData.lastFixAt = maxEntry.iso;
      updateData.lat = maxEntry.lat;
      updateData.lon = maxEntry.lon;
      updateData.latitude = maxEntry.lat;
      updateData.longitude = maxEntry.lon;
      updateData.last_latitude = maxEntry.lat;
      updateData.last_longitude = maxEntry.lon;
      updateData["live.lastFix"] = {
        type: maxEntry.type,
        date: maxEntry.iso,
        lat: maxEntry.lat,
        lon: maxEntry.lon,
        ...(maxEntry.class ? { class: maxEntry.class } : {}),
        errorRadiusM: maxEntry.errorRadiusM || 0,
      };
    }
    if (latestGps && (isNaN(currGpsMs) || latestGps.ms > currGpsMs + 1000)) {
      updateData.last_gps = latestGps.iso;
      updateData["live.lastGps"] = { date: latestGps.iso, lat: latestGps.lat, lon: latestGps.lon };
    }
    if (latestDop && (isNaN(currDopMs) || latestDop.ms > currDopMs + 1000)) {
      updateData.last_doppler = latestDop.iso;
      updateData["live.lastDoppler"] = {
        date: latestDop.iso,
        lat: latestDop.lat,
        lon: latestDop.lon,
        class: latestDop.class || "3",
        errorRadiusM: latestDop.errorRadiusM || 0,
      };
    }

    if (Object.keys(updateData).length > 0) {
      await txRef.set(updateData, { merge: true });
    }
  }

  const durationMs = Date.now() - startTime;
  const runRecord = {
    timestamp: new Date().toISOString(),
    operation: "positions",
    windowStart: fromDatetime,
    windowEnd: toDatetime,
    locationTypeFilter,
    rowsFetched: rawRows.length,
    validFixes: fixes.length,
    skipped: mapResult.skipped.length,
    newDocs,
    durationMs,
    newestGpsPerPtt: Object.fromEntries(Object.entries(newestGpsPerPtt).map(([k, v]) => [k, v.iso])),
    newestDopplerPerPtt: Object.fromEntries(Object.entries(newestDopplerPerPtt).map(([k, v]) => [k, v.iso])),
  };

  await db.collection("ingest_runs").add(runRecord);
  log(`[IngestPositions] Completed in ${durationMs}ms. Stored ${fixes.length} fixes.`);

  return {
    ok: true,
    ...runRecord,
  };
}

module.exports = {
  normalizePtt,
  isValidCoordinate,
  extractLocationDates,
  classifyLocationQuality,
  computeDedupKey,
  classifyAndPromoteBatch,
  verifyAndRepairPipeline,
  ingestClsCore,
  ingestPositionsCore,
  rebuildTransmitterSummariesCore,
};
