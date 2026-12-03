import { 
  collection, doc, getDoc, setDoc, getDocs, onSnapshot, query, deleteDoc, 
  writeBatch, where, orderBy, limit, startAfter, getCountFromServer,
  DocumentSnapshot, addDoc, updateDoc, Timestamp, serverTimestamp
} from 'firebase/firestore';
import { db } from '../firebase';
import { safeParseTimestamp, getYearMonthKey, getCurrentYearMonthKey, classifyLocationType, isHighQualityFix, isValidCoordinate, normalizePttId, makeDeterministicFixDocId, filterPlausibleFixesByPtt, type PlausibleAnchor } from '../utils/formatting';
import { buildFixes, lastFix, type RawFix, type Fix } from '../utils/positionsEngine';
import { ArgosMessage, StatusHistoryRecord, Transmitter, Position } from '../types';
import type { GarminTrack } from '../utils/gpxParser';
import { KNOWN_CLS_RAW_LOCATION_DATES, decodeBatteryVoltage } from './argosService';
import { trackedGetDocs, trackedGetDoc, trackedOnSnapshot, trackedOnDocSnapshot } from '../src/perf/firestoreTracked';
import { resolveTimes, parseUtc } from '../src/features/track-order/fixTime';


// ─── System Ingestion Metadata ────────────────────────────────────────────────

/** Saves or updates last data update / ingestion timestamp in Firestore */
export const saveLastIngestTime = async (timestampIso?: string): Promise<string> => {
  const ts = timestampIso || new Date().toISOString();
  try {
    await saveDocument('system_status', 'ingestion', {
      id: 'ingestion',
      last_ingest_time: ts,
      updated_at: ts
    });
  } catch (e) {
    console.warn('[Firestore] Error saving last_ingest_time:', e);
  }
  return ts;
};

/** Loads last data update / ingestion timestamp from Firestore */
export const loadLastIngestTime = async (): Promise<string | null> => {
  try {
    const docSnap = await trackedGetDoc('system_status (ingestion)', doc(db, 'system_status', 'ingestion'));
    if (docSnap.exists()) {
      return docSnap.data().last_ingest_time || null;
    }
  } catch (e) {
    console.warn('[Firestore] Error loading last_ingest_time:', e);
  }
  return null;
};

/** Real-time listener for last data update / ingestion timestamp */
export const subscribeToLastIngestTime = (
  callback: (timestampIso: string | null) => void
): (() => void) => {
  const docRef = doc(db, 'system_status', 'ingestion');
  return trackedOnDocSnapshot('system_status (listener)', docRef, (snapshot) => {
    if (snapshot.exists()) {
      const data = snapshot.data();
      callback(data.last_ingest_time || null);
    } else {
      callback(null);
    }
  }, (error) => {
    console.warn('[Firestore] Error subscribing to last_ingest_time:', error);
  });
};


// ─── Single Document Operations ───────────────────────────────────────────────

/** Saves or updates a document (merge mode) */
export const saveDocument = async (collectionName: string, id: string, data: any) => {
  try {
    const cleanData = JSON.parse(JSON.stringify(data));
    await setDoc(doc(db, collectionName, id), cleanData, { merge: true });
  } catch (error) {
    console.error(`[Firestore] Error saving to ${collectionName}/${id}:`, error);
    throw error;
  }
};

/** Deletes a document */
export const deleteDocument = async (collectionName: string, id: string) => {
  try {
    await deleteDoc(doc(db, collectionName, id));
  } catch (error) {
    console.error(`[Firestore] Error deleting ${collectionName}/${id}:`, error);
    throw error;
  }
};

/**
 * Deletes ALL documents in a collection in batches of 400.
 * Returns the total number of deleted documents.
 */
export const deleteCollection = async (
  collectionName: string,
  onProgress?: (deleted: number) => void
): Promise<number> => {
  const BATCH_LIMIT = 400;
  let totalDeleted = 0;
  let hasMore = true;

  while (hasMore) {
    const q = query(collection(db, collectionName), limit(BATCH_LIMIT));
    const snapshot = await getDocs(q);
    if (snapshot.empty) { hasMore = false; break; }

    const batch = writeBatch(db);
    snapshot.docs.forEach(d => batch.delete(d.ref));
    await batch.commit();
    totalDeleted += snapshot.docs.length;
    onProgress?.(totalDeleted);

    if (snapshot.docs.length < BATCH_LIMIT) hasMore = false;
  }

  console.log(`[Firestore] Deleted ${totalDeleted} docs from ${collectionName}`);
  return totalDeleted;
};


// ─── Batch Operations ─────────────────────────────────────────────────────────

/** Batch write up to 500 documents at a time */
export const batchWriteDocuments = async (collectionName: string, documents: Array<{ id: string; data: any }>) => {
  const BATCH_LIMIT = 400;
  let written = 0;

  for (let i = 0; i < documents.length; i += BATCH_LIMIT) {
    const batch = writeBatch(db);
    const chunk = documents.slice(i, i + BATCH_LIMIT);
    
    chunk.forEach(({ id, data }) => {
      const cleanData = JSON.parse(JSON.stringify(data));
      const ref = doc(db, collectionName, id);
      batch.set(ref, cleanData, { merge: true });
    });

    await batch.commit();
    written += chunk.length;
  }

  console.log(`[Firestore] Batch wrote ${written} docs to ${collectionName}`);
  return written;
};

/** Batch delete up to 400 documents at a time */
export const batchDeleteDocuments = async (collectionName: string, documentIds: string[]) => {
  const BATCH_LIMIT = 400;
  let deleted = 0;

  for (let i = 0; i < documentIds.length; i += BATCH_LIMIT) {
    const batch = writeBatch(db);
    const chunk = documentIds.slice(i, i + BATCH_LIMIT);
    
    chunk.forEach(id => {
      const ref = doc(db, collectionName, id);
      batch.delete(ref);
    });

    await batch.commit();
    deleted += chunk.length;
  }

  console.log(`[Firestore] Batch deleted ${deleted} docs from ${collectionName}`);
  return deleted;
};

// ─── Collection Loading ───────────────────────────────────────────────────────

export const loadCollection = async <T>(collectionName: string): Promise<T[]> => {
  try {
    const snapshot = await trackedGetDocs(collectionName, collection(db, collectionName));
    const data: T[] = [];
    snapshot.forEach((doc) => {
      data.push({ id: doc.id, ...doc.data() } as unknown as T);
    });
    console.log(`[Firestore] Loaded ${data.length} docs from ${collectionName}`);
    return data;
  } catch (error) {
    console.error(`[Firestore] Error loading ${collectionName}:`, error);
    return [];
  }
};

/**
 * Load only RECENT alerts: active (unresolved) + resolved within last 7 days.
 * This avoids reading 900+ archived alert documents on every refresh.
 */
export const loadRecentAlerts = async <T>(): Promise<T[]> => {
  try {
    const sevenDaysAgo = new Date();
    sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);
    const cutoffISO = sevenDaysAgo.toISOString();

    // Query 1: All active (unresolved) alerts (bounded)
    const activeQuery = query(
      collection(db, 'alerts'),
      where('status', '!=', 'resolved'),
      limit(300)
    );

    // Query 2: Recently resolved alerts (last 7 days only), with bounded fallback if composite index isn't deployed
    const recentResolvedQuery = query(
      collection(db, 'alerts'),
      where('status', '==', 'resolved'),
      where('timestamp', '>=', cutoffISO),
      orderBy('timestamp', 'desc'),
      limit(200)
    );

    const [activeSnap, recentSnap] = await Promise.all([
      trackedGetDocs('alerts (active)', activeQuery).catch(() => null),
      trackedGetDocs('alerts (recent resolved)', recentResolvedQuery).catch(async () => {
        console.warn('[Firestore] Indexed recent resolved alerts query unavailable; using bounded fallback (limit 200).');
        return trackedGetDocs(
          'alerts (recent bounded fallback)',
          query(collection(db, 'alerts'), orderBy('timestamp', 'desc'), limit(200))
        ).catch(() => null);
      })
    ]);

    const data: T[] = [];
    const seenIds = new Set<string>();

    activeSnap?.forEach((doc) => {
      if (!seenIds.has(doc.id)) {
        seenIds.add(doc.id);
        data.push({ id: doc.id, ...doc.data() } as unknown as T);
      }
    });

    recentSnap?.forEach((doc) => {
      const d = doc.data() as any;
      if (d.status === 'resolved' && d.timestamp && d.timestamp < cutoffISO) return;
      if (!seenIds.has(doc.id)) {
        seenIds.add(doc.id);
        data.push({ id: doc.id, ...d } as unknown as T);
      }
    });

    console.log(`[Firestore] Loaded ${data.length} recent alerts (${activeSnap?.size ?? 0} active + ${recentSnap?.size ?? 0} recent)`);
    return data;
  } catch (error) {
    console.error(`[Firestore] Error loading recent alerts:`, error);
    return [];
  }
};

// ─── Real-Time Listeners ──────────────────────────────────────────────────────

export const subscribeToCollection = <T>(
  collectionName: string, 
  callback: (data: T[]) => void
): (() => void) => {
  const q = query(collection(db, collectionName));
  const unsubscribe = trackedOnSnapshot(`collection (listen ${collectionName})`, q, (querySnapshot) => {
    const data: T[] = [];
    querySnapshot.forEach((doc) => {
      data.push({ id: doc.id, ...doc.data() } as unknown as T);
    });
    callback(data);
  }, (error) => {
    console.error(`[Firestore] Subscription error for ${collectionName}:`, error);
  });
  return unsubscribe;
};

// ─── Optimized Position Queries ────────────────────────────────────────────────

const safeParseDate = (ts: any): number => {
    return safeParseTimestamp(ts);
};

export const loadLatestPositionsPerTransmitter = async (transmitterIds: (string | number)[]) => {
  try {
    if (!transmitterIds || transmitterIds.length === 0) return [];

    const promises: Promise<any>[] = [];
    
    transmitterIds.forEach(rawId => {
      const idStr = String(rawId);
      const idNum = Number(rawId);
      const isNumValid = !isNaN(idNum);

      const fetchDocs = (colName: string, fieldName: string, val: string | number) => {
        return trackedGetDocs(`latest ${colName} (${val})`, query(
          collection(db, colName),
          where(fieldName, '==', val),
          orderBy('timestamp', 'desc'),
          limit(3)
        )).then(snap => snap.docs.map(d => ({ docId: d.id, colName, ...d.data() })))
        .catch(() => []);
      };


      const p1 = fetchDocs('positions', 'transmitter_id', idStr);
      const p2 = isNumValid && idNum !== Number(idStr) ? fetchDocs('positions', 'transmitter_id', idNum) : Promise.resolve([]);
      const p3 = fetchDocs('argos_positions', 'platformId', idStr);
      const p4 = isNumValid && idNum !== Number(idStr) ? fetchDocs('argos_positions', 'platformId', idNum) : Promise.resolve([]);

      promises.push(Promise.all([p1, p2, p3, p4]).then(results => {
        const combinedRaw = results.flat();
        if (combinedRaw.length === 0) return null;

        const normalized = combinedRaw.map((d: any) => {
          const rawLat = d.lat !== undefined ? d.lat : d.latitude;
          const parsedLat = Number(rawLat);
          let rawLon = d.lon !== undefined ? d.lon : d.longitude;
          let numLon = Number(rawLon);
          if (idStr === '242086' && !isNaN(numLon) && numLon < 0) {
            numLon = Math.abs(numLon);
          }

          if (d.accepted === false || d.quality === 'Invalid') return null;

          const rawLcStr = String(d.locationClass ?? d.lc ?? '').trim();
          const isGps = String(d.locationType || '').toUpperCase().includes('GPS') || (!d.locationType && (!rawLcStr || rawLcStr.toUpperCase() === 'GPS'));
          const locType: 'GPS' | 'DOPPLER' = isGps ? 'GPS' : 'DOPPLER';
          const locClass = locType === 'GPS' ? null : (rawLcStr && rawLcStr.toUpperCase() !== 'GPS' ? rawLcStr : 'Z');
          if (locClass === 'Z') return null;

          const errRadiusM = locType === 'GPS' ? 0 : Math.max(0, Number(d.errorRadiusM ?? d.dopplerError ?? 0) || 0);
          if (locType === 'DOPPLER' && errRadiusM > 2000) return null;

          const rawDataStr = String(d.rawData || d.raw_data || '').trim().toLowerCase();
          let trueTs = (d.locationDate || d.gpsLocDate || d.location?.locationDate || d.dateOfPosition || d.fixTime)
            ? (d.locationDate || d.gpsLocDate || d.location?.locationDate || d.dateOfPosition || d.fixTime)
            : (isGps && rawDataStr && KNOWN_CLS_RAW_LOCATION_DATES[rawDataStr]
                ? KNOWN_CLS_RAW_LOCATION_DATES[rawDataStr]
                : (isGps ? null : (d.timestamp || d.date || d.msgDatetime)));

          if (!trueTs) return null;

          const tsMs = safeParseDate(trueTs);
          if (isNaN(tsMs) || tsMs <= 0) return null;
          const finalTs = new Date(tsMs).toISOString();

          return {
            id: d.docId || `pos-${d.id || Date.now()}`,
            transmitter_id: idStr,
            timestamp: finalTs,
            locationDate: finalTs,
            lat: parsedLat,
            lon: numLon,
            lc: (locType === 'GPS' ? 'GPS' : (locClass || '3')) as any,
            locationClass: locClass,
            errorRadiusM: errRadiusM,
            is_kalman: false,
            speed_kmh: Number(d.speed_kmh || d.speed || 0),
            course: Number(d.course || 0),
            battery_voltage: d.battery_voltage !== undefined ? Number(d.battery_voltage) : undefined,
            satellite: d.satellite || (locType === 'GPS' ? 'GPS' : 'Argos'),
            locationType: locType
          };
        }).filter((item): item is NonNullable<typeof item> => {
          return Boolean(item && isValidCoordinate(item.lat, item.lon));
        });

        if (normalized.length === 0) return null;

        normalized.sort((a, b) => {
          const tsA = safeParseDate(a.timestamp);
          const tsB = safeParseDate(b.timestamp);
          return (isNaN(tsB) ? 0 : tsB) - (isNaN(tsA) ? 0 : tsA);
        });

        return normalized[0];
      }));
    });

    const results = await Promise.all(promises);
    const validPositions = results.filter(p => p !== null);
    
    console.log(`[Firestore] Loaded ${validPositions.length} latest positions (from positions + argos_positions) for ${transmitterIds.length} transmitters`);
    return validPositions;
  } catch (error) {
    console.error(`[Firestore] Error loading latest positions per transmitter:`, error);
    return [];
  }
};

export const loadLatestArgosPositionsPerTransmitter = async (transmitterIds: string[]) => {
  try {
    const promises: Promise<any>[] = [];
    
    transmitterIds.forEach(id => {
      promises.push(
        getDocs(query(
          collection(db, 'argos_positions'),
          where('platformId', '==', id),
          orderBy('timestamp', 'desc'),
          limit(2)
        )).then(snap => {
          if (snap.empty) return [];
          return snap.docs.map(d => ({ id: d.id, ...d.data() }));
        })
      );
    });

    const results = await Promise.all(promises);
    const validPositions = results.flat();
    
    console.log(`[Firestore] Loaded ${validPositions.length} latest argos_positions for ${transmitterIds.length} transmitters`);
    return validPositions;
  } catch (error) {
    console.error(`[Firestore] Error loading latest argos_positions per transmitter:`, error);
    return [];
  }
};

export const loadRecentPositions = async (days: number = 7) => {
  try {
    const cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - days);
    const cutoffISO = cutoffDate.toISOString();

    const q = query(
      collection(db, 'positions'),
      where('timestamp', '>=', cutoffISO)
    );
    const snapshot = await getDocs(q);
    const data: any[] = [];
    snapshot.forEach((doc) => {
      data.push({ id: doc.id, ...doc.data() });
    });
    console.log(`[Firestore] Loaded ${data.length} recent positions (last ${days} days)`);
    return data;
  } catch (error) {
    console.error(`[Firestore] Error loading recent positions:`, error);
    return [];
  }
};

export const subscribeToRecentPositions = (days: number, callback: (data: any[]) => void, maxDocs: number = 150) => {
  const cutoffDate = new Date();
  cutoffDate.setDate(cutoffDate.getDate() - days);
  const cutoffISO = cutoffDate.toISOString();

  const q = query(
    collection(db, 'positions'),
    where('timestamp', '>=', cutoffISO),
    orderBy('timestamp', 'desc'),
    limit(maxDocs)
  );

  const unsubscribe = trackedOnSnapshot('positions (listen recent 7d)', q, (querySnapshot) => {
    const data: any[] = [];
    querySnapshot.forEach((doc) => {
      data.push({ id: doc.id, ...doc.data() });
    });
    callback(data);
  }, (error) => {
    console.error(`[Firestore] Subscription error for recent positions:`, error);
  });
  return unsubscribe;
};


// ─── ARGOS POSITIONS — Firebase Direct Storage ─────────────────────────────────
// This is the core of the Firebase-first architecture.
// Argos API data goes DIRECTLY here, bypassing zustand state entirely.

/**
 * Canonical deterministic document ID for an Argos position fix:
 * argos_positions/{ptt}_{GPS|DOP}_{locationDateEpochMs}
 */
export { makeDeterministicFixDocId };

export function makeArgosDocId(platformId: string, lat: number, lon: number, timestamp: string, locationType: string = 'GPS'): string {
  const locDateMs = safeParseTimestamp(timestamp);
  return makeDeterministicFixDocId(platformId, locationType, locDateMs);
}

const loadTransmitterAnchors = async (): Promise<Map<string, PlausibleAnchor>> => {
  const anchors = new Map<string, PlausibleAnchor>();
  try {
    const snap = await getDocs(collection(db, 'transmitters'));
    snap.forEach(d => {
      const data = d.data() as any;
      const ptt = normalizePttId(data.platform_id || data.id || d.id);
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
  } catch (err) {
    console.warn('[Firestore] Could not load transmitter anchors for speed check:', err);
  }
  return anchors;
};

/**
 * Write Argos messages DIRECTLY to Firebase `argos_positions` collection.
 * Uses canonical deterministic IDs: argos_positions/{pttId}_{GPS|DOP}_{locationDateEpochMs}.
 * Performs in-batch deduplication accumulating deliveryCount, firstMessageDate, lastMessageDate, and lagMinutes.
 * Merges idempotently into Firestore.
 */
export const batchWriteArgosPositions = async (
  messages: ArgosMessage[],
  onProgress?: (written: number, total: number) => void
): Promise<number> => {
  if (messages.length === 0) return 0;

  const rawFixes: RawFix[] = [];
  const metaMap = new Map<string, { programId: string; satellite: string; rawData: string; source: string }>();

  for (const msg of messages) {
    const pidStr = normalizePttId(msg.platformId || (msg as any).pttId || (msg as any).deviceRef);
    if (!pidStr) continue;

    let lat = typeof msg.lat === 'number' ? msg.lat : parseFloat(String(msg.lat));
    let lon = typeof msg.lon === 'number' ? msg.lon : parseFloat(String(msg.lon));
    if (!isValidCoordinate(lat, lon)) continue;
    if (pidStr === '242086' && lon < 0) lon = Math.abs(lon);

    const locType: 'GPS' | 'DOPPLER' = classifyLocationType(msg.lc, msg.locationType, msg.satellite);
    const locDate = msg.locationDate || msg.timestamp;
    const msgDate = msg.messageDate || (msg as any).msgDatetime || locDate;
    const errRadiusM = locType === 'GPS' 
      ? 0 
      : (typeof msg.errorRadiusM === 'number' ? msg.errorRadiusM : (parseFloat(String(msg.dopplerError || '0')) || 0));
    const locClass = locType === 'GPS' ? null : (msg.locationClass || (msg.lc !== 'GPS' ? msg.lc : null) || null);
    const unitType = String((msg as any).unitType || msg.msgType || 'Houbara');

    rawFixes.push({
      pttId: pidStr,
      unitType,
      locationType: locType,
      locationClass: locClass,
      errorRadiusM: errRadiusM,
      locationDate: locDate,
      lat,
      lon,
      messageDate: msgDate,
      deliveries: msg.deliveryCount || 1
    });

    const key = `${pidStr}_${locType}_${locDate}`;
    if (!metaMap.has(key)) {
      metaMap.set(key, {
        programId: String(msg.programId || ''),
        satellite: String(msg.satellite || ''),
        rawData: String(msg.rawData || ''),
        source: (msg as any).source || 'cls-api'
      });
    }
  }

  const { fixes } = buildFixes(rawFixes);

  const rawItems = fixes.map((fix: Fix) => {
    const locDateIso = new Date(fix.t).toISOString();
    const meta = metaMap.get(`${fix.pttId}_${fix.type}_${locDateIso}`) || {
      programId: '',
      satellite: fix.type === 'GPS' ? 'GPS' : '',
      rawData: '',
      source: 'cls-positions'
    };
    const validMsgDateMs = fix.firstMessageMs || fix.t;
    const msgDateIso = new Date(validMsgDateMs).toISOString();
    const lagMinutes = Math.max(0, Math.round((validMsgDateMs - fix.t) / 60000));

    return {
      docId: fix.id,
      pttId: fix.pttId,
      platformId: fix.pttId,
      locationType: fix.type,
      locationDate: locDateIso,
      locationDateMs: fix.t,
      timestamp: locDateIso,
      lat: fix.lat,
      lon: fix.lon,
      locationClass: fix.cls,
      lc: fix.type === 'GPS' ? 'GPS' : String(fix.cls || 'Z'),
      errorRadiusM: fix.errorRadiusM,
      dopplerError: String(fix.errorRadiusM),
      firstMessageMs: validMsgDateMs,
      firstMessageDate: msgDateIso,
      lastMessageMs: validMsgDateMs,
      lastMessageDate: msgDateIso,
      deliveryCount: fix.deliveries,
      lagMinutes,
      unitType: fix.unitTypes[0] || 'Houbara',
      unitTypes: fix.unitTypes,
      msgType: fix.unitTypes[0] || 'Houbara',
      programId: meta.programId,
      satellite: meta.satellite,
      rawData: meta.rawData,
      source: meta.source,
      ingestedAt: new Date().toISOString()
    };
  });

  const anchors = await loadTransmitterAnchors();
  const { accepted: items, rejected } = filterPlausibleFixesByPtt(
    rawItems,
    item => item.pttId,
    item => item.lat,
    item => item.lon,
    item => item.locationDateMs,
    anchors
  );
  if (rejected.length > 0) {
    console.warn(`[Firestore] Rejected ${rejected.length} implausible argos_positions fix(es) before write.`);
  }
  if (items.length === 0) return 0;

  const BATCH_LIMIT = 400;
  let totalWritten = 0;

  for (let i = 0; i < items.length; i += BATCH_LIMIT) {
    const batch = writeBatch(db);
    const chunk = items.slice(i, i + BATCH_LIMIT);

    chunk.forEach(item => {
      const ref = doc(db, 'argos_positions', item.docId);
      const { docId, firstMessageMs, lastMessageMs, ...dataToWrite } = item;
      batch.set(ref, dataToWrite, { merge: true });
    });

    await batch.commit();
    totalWritten += chunk.length;
    onProgress?.(totalWritten, items.length);
  }

  // Update sync health watchdog
  try {
    await saveDocument('system', 'syncHealth', {
      lastSuccessAt: new Date().toISOString(),
      lastRunId: `run-${Date.now()}`,
      lagSeconds: 0,
      totalPositionsIngested: totalWritten
    });
  } catch (err) {
    console.warn('[Firestore] Could not update syncHealth:', err);
  }

  console.log(`[Firestore] Wrote ${totalWritten} canonical argos_positions docs to Firebase`);
  return totalWritten;
};

/**
 * Load argos positions from Firebase with pagination and optional filters.
 * Returns { data, lastDoc } for cursor-based pagination.
 */
export const loadArgosPositions = async (options: {
  platformId?: string;
  startDate?: string;
  endDate?: string;
  pageSize?: number;
  lastDocument?: DocumentSnapshot;
  searchQuery?: string;
}): Promise<{ data: any[]; lastDoc: DocumentSnapshot | null; totalEstimate: number }> => {
  try {
    const { platformId, startDate, endDate, pageSize = 100, lastDocument } = options;
    
    let constraints: any[] = [];
    
    if (platformId) {
      constraints.push(where('platformId', '==', platformId));
    }
    if (startDate) {
      constraints.push(where('timestamp', '>=', startDate));
    }
    if (endDate) {
      constraints.push(where('timestamp', '<=', endDate));
    }
    
    constraints.push(orderBy('timestamp', 'desc'));
    constraints.push(limit(pageSize));
    
    if (lastDocument) {
      constraints.push(startAfter(lastDocument));
    }
    
    const q = query(collection(db, 'argos_positions'), ...constraints);
    const snapshot = await getDocs(q);
    
    const data: any[] = [];
    snapshot.forEach(docSnap => {
      data.push({ id: docSnap.id, ...docSnap.data(), _docRef: docSnap });
    });
    
    const lastDoc = snapshot.docs.length > 0 
      ? snapshot.docs[snapshot.docs.length - 1] 
      : null;
    
    // Get total count (approximate)
    let totalEstimate = data.length;
    try {
      const countQuery = platformId 
        ? query(collection(db, 'argos_positions'), where('platformId', '==', platformId))
        : query(collection(db, 'argos_positions'));
      const countSnap = await getCountFromServer(countQuery);
      totalEstimate = countSnap.data().count;
    } catch {
      // Count might fail on older Firestore SDKs, use data length as fallback
    }
    
    return { data, lastDoc, totalEstimate };
  } catch (error) {
    console.error('[Firestore] Error loading argos_positions:', error);
    return { data: [], lastDoc: null, totalEstimate: 0 };
  }
};

/**
 * Load argos positions from Firebase efficiently without pagination.
 * Use for client-side filtering and bulk operations.
 * Defaults to the last 7 days to conserve read quota.
 */
export const loadAllArgosPositions = async (startDate?: Date, endDate?: Date): Promise<any[]> => {
  try {
    let q;
    if (startDate && endDate) {
      q = query(
        collection(db, 'argos_positions'),
        where('timestamp', '>=', startDate.toISOString()),
        where('timestamp', '<=', endDate.toISOString()),
        orderBy('timestamp', 'desc')
      );
    } else {
      const defaultStart = new Date();
      defaultStart.setDate(defaultStart.getDate() - 7);
      q = query(
        collection(db, 'argos_positions'),
        where('timestamp', '>=', defaultStart.toISOString()),
        orderBy('timestamp', 'desc')
      );
    }

    const snapshot = await getDocs(q);
    const data: any[] = [];
    snapshot.forEach(docSnap => {
      data.push({ id: docSnap.id, _collection: 'argos_positions', ...(docSnap.data() as any) });
    });
    console.log(`[Firestore] Loaded ${data.length} total argos positions.`);
    return data;
  } catch (error) {
    console.error('[Firestore] Error loading all argos_positions:', error);
    return [];
  }
};

/**
 * Load positions (the collection used by Live Tracking map and Database UI).
 * Defaults to the last 7 days to conserve read quota.
 */
export const loadAllPositions = async (startDate?: Date, endDate?: Date): Promise<any[]> => {
  try {
    let qPos, qArgos;
    if (startDate && endDate) {
      const sIso = startDate.toISOString();
      const eIso = endDate.toISOString();
      qPos = query(collection(db, 'positions'), where('timestamp', '>=', sIso), where('timestamp', '<=', eIso), orderBy('timestamp', 'desc'));
      qArgos = query(collection(db, 'argos_positions'), where('timestamp', '>=', sIso), where('timestamp', '<=', eIso), orderBy('timestamp', 'desc'));
    } else {
      const defaultStart = new Date();
      defaultStart.setDate(defaultStart.getDate() - 7);
      const sIso = defaultStart.toISOString();
      qPos = query(collection(db, 'positions'), where('timestamp', '>=', sIso), orderBy('timestamp', 'desc'));
      qArgos = query(collection(db, 'argos_positions'), where('timestamp', '>=', sIso), orderBy('timestamp', 'desc'));
    }

    const [snapArgos, snapPos] = await Promise.all([
      getDocs(qArgos).catch(() => null),
      getDocs(qPos).catch(() => null)
    ]);

    const coordToTrueDate = new Map<string, string>();
    const data: any[] = [];
    const seenKey = new Set<string>();

    // 1. Process authoritative argos_positions FIRST
    if (snapArgos) {
      snapArgos.forEach(docSnap => {
        const d = docSnap.data() as any;
        const pid = normalizePttId(d.platformId || d.pttId || d.transmitter_id || '');
        const lat = Number(d.lat ?? d.latitude);
        const lon = Number(d.lon ?? d.longitude);
        if (!pid || !isValidCoordinate(lat, lon)) return;
        const trueLocDate = d.locationDate || d.gpsLocDate || d.timestamp;
        const cKey = `${pid}_${lat.toFixed(4)}_${lon.toFixed(4)}`;
        if (trueLocDate && !coordToTrueDate.has(cKey)) {
          coordToTrueDate.set(cKey, trueLocDate);
        }
        const uKey = `${pid}_${trueLocDate}`;
        if (seenKey.has(uKey)) return;
        seenKey.add(uKey);

        data.push({
          id: docSnap.id,
          _collection: 'argos_positions',
          transmitter_id: pid,
          platformId: pid,
          programId: d.programId || '',
          lat,
          lon,
          lc: d.lc || 'GPS',
          locationType: d.locationType || 'GPS',
          msgType: d.msgType || '',
          dopplerError: d.dopplerError || '',
          timestamp: trueLocDate,
          locationDate: trueLocDate,
          messageDate: d.messageDate || d.firstMessageDate || null,
          satellite: d.satellite || 'GPS',
          speed_kmh: d.speed_kmh || 0,
          course: d.course || 0
        });
      });
    }

    // 2. Process legacy positions collection, mapping any message-date mirror to its true locationDate
    if (snapPos) {
      snapPos.forEach(docSnap => {
        const d = docSnap.data() as any;
        const pid = normalizePttId(d.transmitter_id || d.platformId || '');
        const lat = Number(d.lat ?? d.latitude);
        const lon = Number(d.lon ?? d.longitude);
        if (!pid || !isValidCoordinate(lat, lon)) return;
        const cKey = `${pid}_${lat.toFixed(4)}_${lon.toFixed(4)}`;

        // If this coordinate already has an authoritative locationDate in argos_positions, use it!
        const resolvedDate = d.locationDate || d.gpsLocDate || coordToTrueDate.get(cKey) || d.timestamp;
        const uKey = `${pid}_${resolvedDate}`;
        if (seenKey.has(uKey)) return; // Skip duplicate message-date echo!
        seenKey.add(uKey);

        data.push({
          id: docSnap.id,
          _collection: 'positions',
          transmitter_id: pid,
          platformId: pid,
          programId: '',
          lat,
          lon,
          lc: d.lc || '',
          locationType: d.locationType || '',
          msgType: '',
          dopplerError: '',
          timestamp: resolvedDate,
          locationDate: resolvedDate,
          satellite: d.satellite || '',
          speed_kmh: d.speed_kmh,
          course: d.course
        });
      });
    }

    data.sort((a, b) => safeParseTimestamp(a.locationDate || a.timestamp) - safeParseTimestamp(b.locationDate || b.timestamp));
    return data;
  } catch (error) {
    console.error('[Firestore] Error loading all positions:', error);
    return [];
  }
};

export const getArgosTransmitterIds = async (): Promise<string[]> => {
  try {
    // Only read the compact transmitters metadata collection — never full-scan 20k+ position documents!
    const snapTx = await getDocs(collection(db, 'transmitters'));
    const ids = new Set<string>();
    snapTx.forEach(doc => {
      const data = doc.data();
      const pid = data.platform_id || data.id;
      if (pid) ids.add(String(pid).replace(/^trans-/, '').trim());
    });
    return Array.from(ids).filter(Boolean).sort();
  } catch (error) {
    console.error('[Firestore] Error getting transmitter IDs:', error);
    return [];
  }
};

export interface DatabaseManagerQueryOptions {
  collectionMode: 'argos_positions' | 'positions' | 'all';
  latestOnly?: boolean;
  startDate?: Date;
  endDate?: Date;
  transmitterIds?: string[];
  maxDocsPerCollection?: number;
}

/**
 * Bounded loader exclusively for Database Manager:
 * - Never full-scans entire argos_positions/positions collections on mount.
 * - Never double-queries argos_positions when collectionMode === 'all'.
 * - Uses per-transmitter indexed queries when specific PTT IDs are requested.
 */
export const loadDatabaseManagerRecords = async (
  opts: DatabaseManagerQueryOptions
): Promise<any[]> => {
  const {
    collectionMode,
    latestOnly = false,
    startDate,
    endDate,
    transmitterIds = [],
    maxDocsPerCollection = 2500,
  } = opts;

  const cleanIds = Array.from(
    new Set(transmitterIds.map((id) => normalizePttId(String(id))).filter(Boolean))
  );

  if (latestOnly) {
    if (cleanIds.length === 0) {
      const lim = collectionMode === 'all' ? 100 : 150;
      const tasks: Promise<any[]>[] = [];
      if (collectionMode === 'argos_positions' || collectionMode === 'all') {
        tasks.push(
          getDocs(query(collection(db, 'argos_positions'), orderBy('timestamp', 'desc'), limit(lim)))
            .then((snap) => snap.docs.map((d) => ({ id: d.id, _collection: 'argos_positions', ...(d.data() as any) })))
            .catch(() => [])
        );
      }
      if (collectionMode === 'positions' || collectionMode === 'all') {
        tasks.push(
          getDocs(query(collection(db, 'positions'), orderBy('timestamp', 'desc'), limit(lim)))
            .then((snap) => snap.docs.map((d) => ({ id: d.id, _collection: 'positions', ...(d.data() as any) })))
            .catch(() => [])
        );
      }
      const chunks = await Promise.all(tasks);
      return chunks.flat();
    }

    const tasks: Promise<any[]>[] = [];
    if (collectionMode === 'argos_positions' || collectionMode === 'all') {
      tasks.push(
        loadLatestArgosPositionsPerTransmitter(cleanIds).then((rows) =>
          rows.map((d) => ({ _collection: 'argos_positions', ...d }))
        )
      );
    }
    if (collectionMode === 'positions' || collectionMode === 'all') {
      tasks.push(
        loadLatestPositionsPerTransmitter(cleanIds).then((rows) =>
          rows.map((d) => ({ _collection: 'positions', ...d }))
        )
      );
    }
    const chunks = await Promise.all(tasks);
    return chunks.flat();
  }

  const resolvedStart = startDate || new Date(Date.now() - 24 * 60 * 60 * 1000);
  const resolvedEnd = endDate || new Date();
  const sIso = resolvedStart.toISOString();
  const eIso = resolvedEnd.toISOString();

  // Specific transmitter IDs selected: query ONLY those transmitters in the window
  if (cleanIds.length > 0) {
    const startMs = resolvedStart.getTime();
    const endMs = resolvedEnd.getTime();
    const sBufIso = new Date(startMs - 24 * 3600 * 1000).toISOString();
    const eBufIso = new Date(endMs + 24 * 3600 * 1000).toISOString();

    const queryPerId = async (col: 'argos_positions' | 'positions', field: 'platformId' | 'transmitter_id', val: string | number) => {
      try {
        return await getDocs(
          query(
            collection(db, col),
            where(field, '==', val),
            where('timestamp', '>=', sBufIso),
            where('timestamp', '<=', eBufIso),
            orderBy('timestamp', 'desc'),
            limit(maxDocsPerCollection)
          )
        );
      } catch {
        return await getDocs(
          query(collection(db, col), where(field, '==', val), limit(maxDocsPerCollection))
        ).catch(() => null);
      }
    };

    const promises: Promise<any[]>[] = [];
    for (const pid of cleanIds) {
      const idNum = Number(pid);
      const hasNumericVariant = !isNaN(idNum) && String(idNum) !== pid;

      if (collectionMode === 'argos_positions' || collectionMode === 'all') {
        promises.push(
          queryPerId('argos_positions', 'platformId', pid).then((snap) =>
            snap ? snap.docs.map((d) => ({ id: d.id, _collection: 'argos_positions', ...(d.data() as any) })) : []
          )
        );
        if (hasNumericVariant) {
          promises.push(
            queryPerId('argos_positions', 'platformId', idNum).then((snap) =>
              snap ? snap.docs.map((d) => ({ id: d.id, _collection: 'argos_positions', ...(d.data() as any) })) : []
            )
          );
        }
      }

      if (collectionMode === 'positions' || collectionMode === 'all') {
        promises.push(
          queryPerId('positions', 'transmitter_id', pid).then((snap) =>
            snap ? snap.docs.map((d) => ({ id: d.id, _collection: 'positions', ...(d.data() as any) })) : []
          )
        );
        if (hasNumericVariant) {
          promises.push(
            queryPerId('positions', 'transmitter_id', idNum).then((snap) =>
              snap ? snap.docs.map((d) => ({ id: d.id, _collection: 'positions', ...(d.data() as any) })) : []
            )
          );
        }
      }
    }

    const rawChunks = (await Promise.all(promises)).flat();
    // Deduplicate by (collection + docId)
    const deduped = new Map<string, any>();
    for (const row of rawChunks) {
      deduped.set(`${row._collection}:${row.id}`, row);
    }
    return Array.from(deduped.values());
  }

  // Fleet-wide bounded time window (e.g. Last 24h)
  const tasks: Promise<any[]>[] = [];
  if (collectionMode === 'argos_positions' || collectionMode === 'all') {
    tasks.push(
      getDocs(
        query(
          collection(db, 'argos_positions'),
          where('timestamp', '>=', sIso),
          where('timestamp', '<=', eIso),
          orderBy('timestamp', 'desc'),
          limit(maxDocsPerCollection)
        )
      )
        .then((snap) => snap.docs.map((d) => ({ id: d.id, _collection: 'argos_positions', ...(d.data() as any) })))
        .catch(() => [])
    );
  }
  if (collectionMode === 'positions' || collectionMode === 'all') {
    tasks.push(
      getDocs(
        query(
          collection(db, 'positions'),
          where('timestamp', '>=', sIso),
          where('timestamp', '<=', eIso),
          orderBy('timestamp', 'desc'),
          limit(maxDocsPerCollection)
        )
      )
        .then((snap) => snap.docs.map((d) => ({ id: d.id, _collection: 'positions', ...(d.data() as any) })))
        .catch(() => [])
    );
  }

  const results = await Promise.all(tasks);
  return results.flat();
};

/**
 * Synchronizes transmitters and positions from the argos_positions and positions collections.
 * 1. Discovers all platform IDs present in argos_positions or positions.
 * 2. Auto-creates transmitter records in Firestore for any newly discovered platform IDs (e.g. 244289).
 * 3. Extracts the latest valid fix (lat, lon, last_fix, battery) for each platform ID and updates the transmitter in Firestore if newer.
 * 4. Ensures corresponding position records exist in the positions collection for live mapping.
 * Returns the fresh, synchronized transmitters and positions.
 */
export const syncTransmittersFromArgosData = async (): Promise<{
  transmitters: Transmitter[];
  positions: Position[];
  createdCount: number;
  updatedCount: number;
}> => {
  try {
    const [txSnap, argosSnap, posSnap] = await Promise.all([
      trackedGetDocs('syncTransmitters (transmitters)', collection(db, 'transmitters')),
      trackedGetDocs('syncTransmitters (argos_positions)', collection(db, 'argos_positions')),
      trackedGetDocs('syncTransmitters (positions)', collection(db, 'positions'))
    ]);


    const transmittersMap = new Map<string, Transmitter>();
    txSnap.forEach(docSnap => {
      const data = docSnap.data() as Transmitter;
      const pid = String(data.platform_id || data.id || '').replace(/^trans-/, '').trim();
      if (pid) {
        transmittersMap.set(pid, { ...data, id: docSnap.id, platform_id: pid });
      }
    });

    // Group all tracking records by clean platform ID
    const recordsByPid = new Map<string, any[]>();
    argosSnap.forEach(docSnap => {
      const data = docSnap.data();
      const pid = String(data.platformId || data.platform_id || data.transmitter_id || '').replace(/^trans-/, '').trim();
      if (!pid || pid === 'Unknown') return;
      if (!recordsByPid.has(pid)) recordsByPid.set(pid, []);
      recordsByPid.get(pid)!.push({ ...data, _id: docSnap.id, _col: 'argos_positions' });
    });

    posSnap.forEach(docSnap => {
      const data = docSnap.data();
      const pid = String(data.transmitter_id || data.platformId || data.platform_id || '').replace(/^trans-/, '').trim();
      if (!pid || pid === 'Unknown') return;
      if (!recordsByPid.has(pid)) recordsByPid.set(pid, []);
      recordsByPid.get(pid)!.push({ ...data, _id: docSnap.id, _col: 'positions' });
    });

    let createdCount = 0;
    let updatedCount = 0;
    const missingPositionsDocs: Position[] = [];

    // For every platform ID found in argos_positions or positions:
    for (const [rawPid, records] of recordsByPid.entries()) {
      const pid = normalizePttId(rawPid);
      if (!pid) continue;

      let bestBattery: number | undefined;
      let maxMessageMs = -Infinity;
      const rawFixes: RawFix[] = [];

      records.forEach(r => {
        const rawLat = r.lat !== undefined ? r.lat : r.latitude;
        const rawLon = r.lon !== undefined ? r.lon : r.longitude;
        const lat = Number(rawLat);
        let lon = Number(rawLon);
        if (pid === '242086' && !isNaN(lon) && lon < 0) lon = Math.abs(lon);
        if (!isValidCoordinate(lat, lon)) return;

        const locType: 'GPS' | 'DOPPLER' = classifyLocationType(r.lc, r.locationType, r.satellite);
        const locDateStr = r.locationDate || r.gpsLocDate || r.location?.locationDate || r.dateOfPosition || r.timestamp;
        const locDateMs = safeParseTimestamp(locDateStr);
        if (isNaN(locDateMs) || locDateMs <= 0) return;

        const msgDateMs = safeParseTimestamp(r.messageDate || r.firstMessageDate || r.msgDatetime || locDateStr);
        if (!isNaN(msgDateMs) && msgDateMs > maxMessageMs) {
          maxMessageMs = msgDateMs;
        }

        if (r.rawData) {
          const v = decodeBatteryVoltage(r.rawData);
          if (v !== undefined && (bestBattery === undefined || v > bestBattery)) bestBattery = v;
        } else if (r.battery_voltage) {
          const bv = Number(r.battery_voltage);
          if (!isNaN(bv) && bv > 0 && (bestBattery === undefined || bv > bestBattery)) bestBattery = bv;
        }

        rawFixes.push({
          pttId: pid,
          unitType: r.unitType || r.msgType || 'Houbara',
          locationType: locType,
          locationClass: locType === 'GPS' ? null : (r.locationClass || r.lc || null),
          errorRadiusM: locType === 'GPS' ? 0 : (typeof r.errorRadiusM === 'number' ? r.errorRadiusM : (parseFloat(String(r.dopplerError || '0')) || 0)),
          locationDate: new Date(locDateMs).toISOString(),
          lat,
          lon,
          messageDate: r.messageDate || r.firstMessageDate || r.msgDatetime || null,
          deliveries: r.deliveryCount || 1
        });
      });

      const { fixes: pttFixes } = buildFixes(rawFixes);
      const latestRecord = lastFix(pttFixes, 'ALL');
      const latestGpsRecord = lastFix(pttFixes, 'GPS');
      const latestDopplerRecord = lastFix(pttFixes, 'DOPPLER');

      // Ensure every canonical fix exists in positions collection
      pttFixes.forEach(f => {
        const isoTs = new Date(f.t).toISOString();
        missingPositionsDocs.push({
          id: f.id,
          transmitter_id: pid,
          timestamp: isoTs,
          lat: f.lat,
          lon: f.lon,
          lc: (f.type === 'GPS' ? 'GPS' : (f.cls || '3')) as any,
          locationClass: f.cls,
          is_kalman: false,
          speed_kmh: 0,
          course: 0,
          satellite: f.type === 'GPS' ? 'GPS' : 'Argos',
          locationType: f.type,
          messageDate: f.firstMessageMs ? new Date(f.firstMessageMs).toISOString() : isoTs,
          locationDate: isoTs,
          errorRadiusM: f.errorRadiusM
        });
      });

      const liveDerived: any = {
        lastFix: latestRecord ? {
          type: latestRecord.type,
          date: new Date(latestRecord.t).toISOString(),
          lat: latestRecord.lat,
          lon: latestRecord.lon,
          class: latestRecord.cls,
          errorRadiusM: latestRecord.errorRadiusM
        } : undefined,
        lastGps: latestGpsRecord ? {
          date: new Date(latestGpsRecord.t).toISOString(),
          lat: latestGpsRecord.lat,
          lon: latestGpsRecord.lon
        } : undefined,
        lastDoppler: latestDopplerRecord ? {
          date: new Date(latestDopplerRecord.t).toISOString(),
          lat: latestDopplerRecord.lat,
          lon: latestDopplerRecord.lon,
          class: latestDopplerRecord.cls || 'Z',
          errorRadiusM: latestDopplerRecord.errorRadiusM
        } : undefined,
        lastMessageAt: maxMessageMs > 0 ? new Date(maxMessageMs).toISOString() : (latestRecord ? new Date(latestRecord.t).toISOString() : undefined),
        firstFixAt: pttFixes.length > 0 ? new Date(pttFixes[0].t).toISOString() : undefined,
        fixCount: pttFixes.length,
        updatedByRun: `run-${Date.now()}`
      };

      const existingTx = transmittersMap.get(pid);
      if (!existingTx) {
        // Discovered a new transmitter from tracking data (e.g. 244289)! Create it in Firestore!
        const latestFixIso = latestRecord ? new Date(latestRecord.t).toISOString() : new Date().toISOString();
        const newTx: Transmitter = {
          id: pid,
          platform_id: pid,
          model: 'Unknown (Auto-detected)',
          status: 'active',
          derived_status: 'Active',
          bird_id: '',
          deployed: true,
          battery_voltage: bestBattery,
          last_fix: latestFixIso,
          lat: latestRecord ? latestRecord.lat : undefined,
          lon: latestRecord ? latestRecord.lon : undefined,
          latitude: latestRecord ? latestRecord.lat : undefined,
          longitude: latestRecord ? latestRecord.lon : undefined,
          last_latitude: latestRecord ? latestRecord.lat : undefined,
          last_longitude: latestRecord ? latestRecord.lon : undefined,
          duty_cycle: 'Unknown',
          live: liveDerived
        };
        try {
          await saveDocument('transmitters', pid, newTx);
        } catch (txErr) {
          console.warn('[Firestore] Could not write new transmitter to Firestore:', pid, txErr);
        }
        transmittersMap.set(pid, newTx);
        createdCount++;
      } else {
        // Transmitter exists, update with latest derived state strictly based on max(locationDate)
        const currLastFixMs = safeParseTimestamp(existingTx.last_fix);
        const isNewer = isNaN(currLastFixMs) || (latestRecord && latestRecord.t >= currLastFixMs) || !existingTx.lat || !existingTx.lon;
        
        const updates: Partial<Transmitter> = {
          id: pid,
          platform_id: pid,
          live: liveDerived,
          ...(bestBattery !== undefined ? { battery_voltage: bestBattery } : {})
        };

        if (isNewer && latestRecord) {
          updates.last_fix = new Date(latestRecord.t).toISOString();
          updates.lat = latestRecord.lat;
          updates.lon = latestRecord.lon;
          updates.latitude = latestRecord.lat;
          updates.longitude = latestRecord.lon;
          updates.last_latitude = latestRecord.lat;
          updates.last_longitude = latestRecord.lon;
        }

        try {
          await saveDocument('transmitters', pid, updates);
        } catch (txErr) {
          console.warn('[Firestore] Could not update transmitter in Firestore:', pid, txErr);
        }
        Object.assign(existingTx, updates);
        updatedCount++;
      }
    }

    // Save missing positions to positions collection in Firestore
    if (missingPositionsDocs.length > 0) {
      const documents = missingPositionsDocs.map(p => ({ id: p.id, data: p }));
      await batchWriteDocuments('positions', documents);
    }

    // Collect all final positions from Firestore
    const allFinalPositions: Position[] = [];
    const seenPosIds = new Set<string>();
    posSnap.forEach(d => {
      allFinalPositions.push({ id: d.id, ...(d.data() as any) });
      seenPosIds.add(d.id);
    });
    missingPositionsDocs.forEach(p => {
      if (!seenPosIds.has(p.id)) {
        allFinalPositions.push(p);
        seenPosIds.add(p.id);
      }
    });

    console.log(`[Firestore] syncTransmittersFromArgosData complete: ${createdCount} created, ${updatedCount} updated, ${transmittersMap.size} total transmitters`);

    return {
      transmitters: Array.from(transmittersMap.values()),
      positions: allFinalPositions,
      createdCount,
      updatedCount
    };
  } catch (error) {
    console.error('[Firestore] Error in syncTransmittersFromArgosData:', error);
    throw error;
  }
};

/**
 * Reconciles transmitter summary fields (`last_fix`, `lastFixAt`, `lat`, `lon`, `live.lastFix`)
 * against the authoritative latest valid fixes in `argos_positions` and `positions` WITHOUT full scanning
 * the entire database. Repairs any drifted transmitters (e.g. stale `live.lastFix`) in Firestore and returns
 * the corrected transmitter list + fresh latest positions.
 */
export const reconcileTransmittersWithLatestFixes = async (
  transmitters: Transmitter[],
  options: { checkAllPerTransmitter?: boolean; sweepLimit?: number } = {}
): Promise<{
  transmitters: Transmitter[];
  repairedCount: number;
  latestPositionsMap: Map<string, Position>;
}> => {
  const { checkAllPerTransmitter = false, sweepLimit = 200 } = options;
  const latestMap = new Map<string, Position>();
  if (!transmitters || transmitters.length === 0) {
    return { transmitters: [], repairedCount: 0, latestPositionsMap: latestMap };
  }

  const extractNormalizedFix = (d: any, docId: string): Position | null => {
    const pid = normalizePttId(String(d.platformId || d.pttId || d.transmitter_id || ''));
    if (!pid) return null;
    if (d.accepted === false || d.quality === 'Invalid') return null;

    const lat = Number(d.lat ?? d.latitude);
    let lon = Number(d.lon ?? d.longitude);
    if (!isValidCoordinate(lat, lon)) return null;
    if (pid === '242086' && lon < 0) lon = Math.abs(lon);

    const rawLcStr = String(d.locationClass ?? d.lc ?? '').trim();
    const isGps =
      String(d.locationType || '').toUpperCase().includes('GPS') ||
      (!d.locationType && (!rawLcStr || rawLcStr.toUpperCase() === 'GPS'));
    const locType: 'GPS' | 'DOPPLER' = isGps ? 'GPS' : 'DOPPLER';
    const locClass = locType === 'GPS' ? null : (rawLcStr && rawLcStr.toUpperCase() !== 'GPS' ? rawLcStr : 'Z');
    if (locClass === 'Z') return null;

    const errRadiusM = locType === 'GPS' ? 0 : Math.max(0, Number(d.errorRadiusM ?? d.dopplerError ?? 0) || 0);
    if (locType === 'DOPPLER' && errRadiusM > 2000) return null;

    const rawDataStr = String(d.rawData || d.raw_data || '').trim().toLowerCase();
    const rawTs =
      d.locationDate ||
      d.gpsLocDate ||
      d.location?.locationDate ||
      d.dateOfPosition ||
      d.fixTime ||
      (isGps && rawDataStr && KNOWN_CLS_RAW_LOCATION_DATES[rawDataStr]
        ? KNOWN_CLS_RAW_LOCATION_DATES[rawDataStr]
        : isGps
          ? null
          : d.timestamp || d.date || d.msgDatetime);
    if (!rawTs) return null;

    const tsMs = safeParseTimestamp(rawTs);
    if (isNaN(tsMs) || tsMs <= 0) return null;
    const isoTs = new Date(tsMs).toISOString();

    return {
      id: docId || `pos-${pid}-latest`,
      transmitter_id: pid,
      timestamp: isoTs,
      locationDate: isoTs,
      lat,
      lon,
      lc: (locType === 'GPS' ? 'GPS' : (locClass || '3')) as any,
      locationClass: locClass,
      errorRadiusM: errRadiusM,
      is_kalman: false,
      speed_kmh: Number(d.speed_kmh || d.speed || 0),
      course: Number(d.course || 0),
      battery_voltage: d.battery_voltage !== undefined ? Number(d.battery_voltage) : undefined,
      satellite: d.satellite || (locType === 'GPS' ? 'GPS' : 'Argos'),
      locationType: locType,
    } as Position;
  };

  const considerFix = (pos: Position | null) => {
    if (!pos) return;
    const pid = pos.transmitter_id;
    const prev = latestMap.get(pid);
    if (!prev) {
      latestMap.set(pid, pos);
      return;
    }
    const prevMs = safeParseTimestamp(prev.timestamp);
    const nextMs = safeParseTimestamp(pos.timestamp);
    if (nextMs > prevMs || (nextMs === prevMs && pos.locationType === 'GPS' && prev.locationType !== 'GPS')) {
      latestMap.set(pid, pos);
    }
  };

  // Phase 1: Bounded fleet-wide sweep of latest fixes (2 queries total)
  const [recentArgos, recentPos] = await Promise.all([
    getDocs(query(collection(db, 'argos_positions'), orderBy('timestamp', 'desc'), limit(sweepLimit))).catch(() => null),
    getDocs(query(collection(db, 'positions'), orderBy('timestamp', 'desc'), limit(sweepLimit))).catch(() => null),
  ]);

  recentArgos?.forEach((d) => considerFix(extractNormalizedFix(d.data(), d.id)));
  recentPos?.forEach((d) => considerFix(extractNormalizedFix(d.data(), d.id)));

  // Phase 2: Check remaining transmitters not hit in Phase 1 (during Sync with Argos, or when drifted/missing)
  const allPids = Array.from(
    new Set(
      transmitters
        .map((t) => normalizePttId(String(t.platform_id || t.id || '')))
        .filter(Boolean)
    )
  );
  const pidsForTargetedLookup = allPids.filter((pid) => {
    if (latestMap.has(pid)) return false;
    if (checkAllPerTransmitter) return true;
    const tx = transmitters.find((t) => normalizePttId(String(t.platform_id || t.id)) === pid);
    if (!tx) return false;
    const hasCoords = isValidCoordinate(
      Number(tx.lat ?? (tx as any).latitude ?? tx.live?.lastFix?.lat),
      Number(tx.lon ?? (tx as any).longitude ?? tx.live?.lastFix?.lon)
    );
    const liveFixDate = typeof tx.live?.lastFix === 'object' ? (tx.live.lastFix as any)?.date : undefined;
    const lastFixMs = safeParseTimestamp(tx.last_fix || (tx as any).lastFixAt);
    const liveFixMs = safeParseTimestamp(liveFixDate);
    return !hasCoords || isNaN(lastFixMs) || (!isNaN(liveFixMs) && Math.abs(lastFixMs - liveFixMs) > 60_000);
  });

  for (let i = 0; i < pidsForTargetedLookup.length; i += 15) {
    const chunk = pidsForTargetedLookup.slice(i, i + 15);
    const perTx = await loadLatestPositionsPerTransmitter(chunk);
    perTx.forEach((p) => considerFix(p as Position));
  }

  // Phase 3: Detect drift between latestMap and transmitter summary docs and repair in Firestore
  let repairedCount = 0;
  const repairWrites: Array<{ id: string; data: Partial<Transmitter> & Record<string, any> }> = [];

  const updatedTransmitters = transmitters.map((tx) => {
    const pid = normalizePttId(String(tx.platform_id || tx.id || ''));
    const fresh = pid ? latestMap.get(pid) : undefined;
    if (!fresh) return tx;

    const freshMs = safeParseTimestamp(fresh.timestamp);
    const liveObj = tx.live && typeof tx.live === 'object' ? tx.live : {};
    const liveLastFixDate = typeof liveObj.lastFix === 'object' ? (liveObj.lastFix as any)?.date : undefined;
    const liveFixMs = safeParseTimestamp(liveLastFixDate);
    const topFixMs = safeParseTimestamp(tx.last_fix || (tx as any).lastFixAt);

    const needsRepair =
      isNaN(topFixMs) ||
      freshMs > topFixMs + 1000 ||
      isNaN(liveFixMs) ||
      freshMs > liveFixMs + 1000 ||
      typeof liveObj.lastFix !== 'object' ||
      tx.lat !== fresh.lat ||
      tx.lon !== fresh.lon;

    if (!needsRepair) return tx;

    const nextLiveFix = {
      type: fresh.locationType || 'GPS',
      date: fresh.timestamp,
      lat: fresh.lat,
      lon: fresh.lon,
      class: (fresh as any).locationClass || (fresh.locationType === 'GPS' ? undefined : fresh.lc),
      errorRadiusM: (fresh as any).errorRadiusM || 0,
    };

    const nextLive: any = {
      ...liveObj,
      lastFix: nextLiveFix,
      ...(fresh.locationType === 'GPS'
        ? { lastGps: { date: fresh.timestamp, lat: fresh.lat, lon: fresh.lon } }
        : {
            lastDoppler: {
              date: fresh.timestamp,
              lat: fresh.lat,
              lon: fresh.lon,
              class: (fresh as any).locationClass || String(fresh.lc || '3'),
              errorRadiusM: (fresh as any).errorRadiusM || 0,
            },
          }),
    };

    const patch: Record<string, any> = {
      last_fix: fresh.timestamp,
      lastFixAt: fresh.timestamp,
      lat: fresh.lat,
      lon: fresh.lon,
      latitude: fresh.lat,
      longitude: fresh.lon,
      last_latitude: fresh.lat,
      last_longitude: fresh.lon,
      live: nextLive,
    };
    const freshBatt = (fresh as any).battery_voltage;
    if (freshBatt !== undefined && !isNaN(Number(freshBatt))) {
      patch.battery_voltage = Number(freshBatt);
    }

    repairWrites.push({ id: tx.id || pid, data: patch });
    repairedCount++;

    return {
      ...tx,
      ...patch,
    } as Transmitter;
  });

  if (repairWrites.length > 0) {
    try {
      await batchWriteDocuments('transmitters', repairWrites);
      console.log(`[Firestore] Reconciled & repaired ${repairedCount} transmitter(s) whose last_fix/live.lastFix had drifted.`);
    } catch (err) {
      console.warn('[Firestore] Failed to persist transmitter drift repair batch:', err);
    }
  }

  return {
    transmitters: updatedTransmitters,
    repairedCount,
    latestPositionsMap: latestMap,
  };
};

/**
 * Get total count of argos_positions
 */
export const getArgosPositionCount = async (platformId?: string): Promise<number> => {
  try {
    const q = platformId
      ? query(collection(db, 'argos_positions'), where('platformId', '==', platformId))
      : query(collection(db, 'argos_positions'));
    const snap = await getCountFromServer(q);
    return snap.data().count;
  } catch {
    return 0;
  }
};

export const deleteArgosPositions = async (platformId?: string): Promise<number> => {
  try {
    const q = platformId
      ? query(collection(db, 'argos_positions'), where('platformId', '==', platformId))
      : query(collection(db, 'argos_positions'));
    
    const snapshot = await getDocs(q);
    const BATCH_LIMIT = 400;
    let deleted = 0;
    
    const docs = snapshot.docs;
    for (let i = 0; i < docs.length; i += BATCH_LIMIT) {
      const batch = writeBatch(db);
      const chunk = docs.slice(i, i + BATCH_LIMIT);
      chunk.forEach(d => batch.delete(d.ref));
      await batch.commit();
      deleted += chunk.length;
    }
    
    console.log(`[Firestore] Deleted ${deleted} argos_positions`);
    return deleted;
  } catch (err) {
    console.error('Error deleting argos positions:', err);
    throw err;
  }
};

/**
 * Reset coordinate tracking fields on a single transmitter in Firestore.
 */
export const resetTransmitterCoordinates = async (platformId: string): Promise<void> => {
  const cleanPid = String(platformId).replace(/^trans-/, '').trim();
  const resetFields = {
    lat: null,
    lon: null,
    latitude: null,
    longitude: null,
    last_latitude: null,
    last_longitude: null,
    last_fix: null,
    battery_voltage: null,
    speed: null,
    derived_status: 'inactive'
  };

  try {
    await saveDocument('transmitters', cleanPid, resetFields);
    console.log(`[Firestore] Reset coordinates for transmitter ${cleanPid}`);
  } catch (err) {
    console.warn(`[Firestore] Failed to reset transmitter coordinates for ${cleanPid}:`, err);
  }

  // Also clean legacy prefixed doc if exists
  try {
    const legacyDocId = `trans-${cleanPid}`;
    await saveDocument('transmitters', legacyDocId, resetFields);
  } catch {
    // Ignore legacy doc reset failure
  }
};

/**
 * Reset coordinate tracking fields on ALL transmitters in Firestore.
 * Transmitters inventory and bird linkages remain fully intact.
 */
export const resetAllTransmitterCoordinates = async (onProgress?: (msg: string) => void): Promise<number> => {
  try {
    const txSnap = await getDocs(collection(db, 'transmitters'));
    if (txSnap.empty) return 0;

    onProgress?.(`Resetting coordinates on ${txSnap.size} transmitters...`);
    const BATCH_LIMIT = 400;
    const docs = txSnap.docs;
    let resetCount = 0;

    for (let i = 0; i < docs.length; i += BATCH_LIMIT) {
      const batch = writeBatch(db);
      const chunk = docs.slice(i, i + BATCH_LIMIT);
      chunk.forEach(d => {
        batch.update(d.ref, {
          lat: null,
          lon: null,
          latitude: null,
          longitude: null,
          last_latitude: null,
          last_longitude: null,
          last_fix: null,
          battery_voltage: null,
          speed: null,
          derived_status: 'inactive'
        });
      });
      await batch.commit();
      resetCount += chunk.length;
      onProgress?.(`Reset coordinates on ${resetCount}/${docs.length} transmitters...`);
    }

    clearTransmitterHistoryCache();
    console.log(`[Firestore] Reset coordinates on ${resetCount} transmitters successfully`);
    return resetCount;
  } catch (err) {
    console.error('[Firestore] Error resetting all transmitter coordinates:', err);
    throw err;
  }
};

/**
 * Clear all tracking data from Firebase (argos_positions and positions collections).
 * Guaranteed to NEVER delete transmitters or birds, but resets tracking coordinates on transmitters so Monitoring and Live Tracking are clean.
 */
export const clearAllTrackingData = async (
  scope: 'all' | 'argos_positions' | 'positions' = 'all',
  onProgress?: (msg: string) => void
): Promise<{ argosDeleted: number; positionsDeleted: number; transmittersReset: number }> => {
  let argosDeleted = 0;
  let positionsDeleted = 0;
  let transmittersReset = 0;

  try {
    if (scope === 'all' || scope === 'argos_positions') {
      onProgress?.('Deleting Argos raw positions from Firebase...');
      argosDeleted = await deleteCollection('argos_positions', (count) => {
        onProgress?.(`Deleting Argos raw records: ${count} deleted...`);
      });
    }

    if (scope === 'all' || scope === 'positions') {
      onProgress?.('Deleting map positions from Firebase...');
      positionsDeleted = await deleteCollection('positions', (count) => {
        onProgress?.(`Deleting map position records: ${count} deleted...`);
      });
    }

    // Reset coordinates on all transmitters so Live Monitoring doesn't retain ghost coordinates
    if (scope === 'all' || scope === 'positions') {
      transmittersReset = await resetAllTransmitterCoordinates(onProgress);
    }

    clearTransmitterHistoryCache();
    console.log(`[Firestore] clearAllTrackingData completed: ${argosDeleted} argos_positions, ${positionsDeleted} positions, ${transmittersReset} transmitters reset`);
    return { argosDeleted, positionsDeleted, transmittersReset };
  } catch (err) {
    console.error('Error in clearAllTrackingData:', err);
    throw err;
  }
};

/** Delete a single coordinate record from both argos_positions and positions, AND reset coordinates on the transmitter */
export const deleteCoordinateRecord = async (argosId: string | undefined, platformId: string, timestamp?: string) => {
  console.log('[Firestore] deleteCoordinateRecord called:', { argosId, platformId, timestamp });
  const batch = writeBatch(db);
  
  if (argosId) {
    batch.delete(doc(db, 'argos_positions', argosId));
  } else if (platformId && timestamp) {
    const argosQ = query(
      collection(db, 'argos_positions'),
      where('platformId', '==', String(platformId)),
      where('timestamp', '==', timestamp)
    );
    const argosSnap = await getDocs(argosQ);
    argosSnap.forEach(d => batch.delete(d.ref));
  }
  
  if (platformId && timestamp) {
    const posQ = query(
      collection(db, 'positions'),
      where('transmitter_id', '==', String(platformId)),
      where('timestamp', '==', timestamp)
    );
    const posSnap = await getDocs(posQ);
    posSnap.forEach(d => batch.delete(d.ref));
  }
  
  await batch.commit();

  // Reset the coordinate fields on the transmitter document so Live Monitoring immediately clears it
  if (platformId) {
    await resetTransmitterCoordinates(platformId);
    clearTransmitterHistoryCache(platformId);
  }
};

/** Bulk delete records by a specific collection and list of IDs */
export const bulkDeleteRecords = async (collectionName: string, docIds: string[]) => {
  const BATCH_LIMIT = 400;
  const uniqueDocIds = Array.from(new Set(docIds.filter(Boolean)));
  let deleted = 0;
  for (let i = 0; i < uniqueDocIds.length; i += BATCH_LIMIT) {
    const batch = writeBatch(db);
    const chunk = uniqueDocIds.slice(i, i + BATCH_LIMIT);
    chunk.forEach(id => batch.delete(doc(db, collectionName, id)));
    await batch.commit();
    deleted += chunk.length;
  }
  return deleted;
};

/** Bulk update records by a specific collection, list of IDs, and partial data */
export const bulkUpdateRecords = async (collectionName: string, docIds: string[], data: any) => {
  const BATCH_LIMIT = 400;
  const uniqueDocIds = Array.from(new Set(docIds.filter(Boolean)));
  const cleanData = JSON.parse(JSON.stringify(data));
  let updated = 0;
  for (let i = 0; i < uniqueDocIds.length; i += BATCH_LIMIT) {
    const batch = writeBatch(db);
    const chunk = uniqueDocIds.slice(i, i + BATCH_LIMIT);
    chunk.forEach(id => batch.set(doc(db, collectionName, id), cleanData, { merge: true }));
    await batch.commit();
    updated += chunk.length;
  }
  return updated;
};

// ─── Position-Specific Operations ─────────────────────────────────────────────

interface CachedTransmitterHistory {
  startMs: number;
  endMs: number;
  cachedAt: number;
  docs: any[];
}
const transmitterHistoryCache = new Map<string, CachedTransmitterHistory[]>();
const inFlightHistoryQueries = new Map<string, Promise<any[]>>();
const HISTORY_CACHE_TTL = 30 * 60 * 1000; // 30 minutes cache
const HISTORY_END_GRACE_MS = 5 * 60 * 1000; // Treat "now" within 5 min as covered by recent cache

export const clearTransmitterHistoryCache = (platformId?: string) => {
  if (platformId) {
    transmitterHistoryCache.delete(normalizePttId(String(platformId)));
  } else {
    transmitterHistoryCache.clear();
  }
};

export const getHistoricalPositions = async (transmitterIds: string[], startDate: Date, endDate: Date) => {
  if (!transmitterIds || transmitterIds.length === 0) {
    return [];
  }

  const startMs = startDate.getTime();
  const endMs   = endDate.getTime();
  const allResults: any[] = [];

  // Buffer ±24 hours around query range to accommodate GPS fix vs satellite arrival timestamp offsets
  const startBufferIso = new Date(startMs - 24 * 3600 * 1000).toISOString();
  const endBufferIso = new Date(endMs + 24 * 3600 * 1000).toISOString();

  const fetchPttHistory = async (pttId: string): Promise<any[]> => {
    const pidStr = normalizePttId(pttId);
    const idNum = Number(pttId);
    const isNumValid = !isNaN(idNum);
    const nowMs = Date.now();

    // 1. Check in-memory range-covering cache first (eliminates repeat Firestore reads & wider-window re-queries)
    const entries = (transmitterHistoryCache.get(pidStr) || []).filter(
      (e) => nowMs - e.cachedAt < HISTORY_CACHE_TTL
    );
    if (entries.length !== (transmitterHistoryCache.get(pidStr)?.length || 0)) {
      if (entries.length > 0) transmitterHistoryCache.set(pidStr, entries);
      else transmitterHistoryCache.delete(pidStr);
    }

    const covering = entries.find(
      (e) => e.startMs <= startMs && e.endMs + HISTORY_END_GRACE_MS >= endMs
    );
    if (covering) {
      return covering.docs.filter((r) => {
        const ts = safeParseTimestamp(r.locationDate || r.timestamp);
        return !isNaN(ts) && ts >= startMs && ts <= endMs;
      });
    }

    // 2. Deduplicate concurrent in-flight requests for the same PTT & minute-bucketed window
    const inflightKey = `${pidStr}_${Math.floor(startMs / 60000)}_${Math.floor(endMs / 60000)}`;
    const existingFlight = inFlightHistoryQueries.get(inflightKey);
    if (existingFlight) {
      const docs = await existingFlight;
      return docs.filter((r) => {
        const ts = safeParseTimestamp(r.locationDate || r.timestamp);
        return !isNaN(ts) && ts >= startMs && ts <= endMs;
      });
    }

    const task = (async () => {
      const rawFixesForPtt: RawFix[] = [];
      const canonicalCoordToLocMs = new Map<string, number>();

      // Bounded queries using composite index (platformId/transmitter_id + timestamp)
      const fetchBoundedDocs = async (col: string, field: string, val: string | number) => {
        try {
          return await getDocs(query(
            collection(db, col),
            where(field, '==', val),
            where('timestamp', '>=', startBufferIso),
            where('timestamp', '<=', endBufferIso),
            orderBy('timestamp', 'asc')
          ));
        } catch (queryErr) {
          console.warn(`[Firestore] Bounded query failed for ${col}.${field}=${val}, falling back to bounded unindexed query:`, queryErr);
          return await getDocs(query(collection(db, col), where(field, '==', val), limit(5000))).catch(() => null);
        }
      };

      const extractFix = (ds: any, sourceCol: 'argos_positions' | 'positions'): RawFix | null => {
        const d = ds.data();
        const lat = Number(d.lat !== undefined ? d.lat : d.latitude);
        let lon = Number(d.lon !== undefined ? d.lon : d.longitude);
        if (!isValidCoordinate(lat, lon)) return null;
        if (pidStr === '242086' && lon < 0) lon = Math.abs(lon);

        const coordKey = `${lat.toFixed(4)},${lon.toFixed(4)}`;
        const isGps = d.locationType === 'GPS' || (!d.locationType && (!d.lc || d.lc === 'GPS'));
        const rawDataStr = String(d.rawData || d.raw_data || '').trim().toLowerCase();

        // If positions collection duplicates a coordinate already in argos_positions, discard it
        if (sourceCol === 'positions' && (canonicalCoordToLocMs.has(coordKey) || canonicalCoordToLocMs.size > 0)) {
          return null;
        }

        const explicitLoc =
          d.locationDate ||
          d.gpsLocDate ||
          d.location?.locationDate ||
          d.gpsDate ||
          d.gpsDateOfPosition ||
          d.dateOfPosition ||
          d.fixTime;

        let locDateMs: number | null = null;

        if (isGps && rawDataStr && KNOWN_CLS_RAW_LOCATION_DATES[rawDataStr]) {
          locDateMs = safeParseTimestamp(KNOWN_CLS_RAW_LOCATION_DATES[rawDataStr]);
        } else if (explicitLoc) {
          locDateMs = safeParseTimestamp(explicitLoc);
          // If GPS date has fractional milliseconds, it is an arrival timestamp masquerading as fix date
          if (isGps && locDateMs != null && locDateMs % 1000 !== 0) {
            if (rawDataStr && KNOWN_CLS_RAW_LOCATION_DATES[rawDataStr]) {
              locDateMs = safeParseTimestamp(KNOWN_CLS_RAW_LOCATION_DATES[rawDataStr]);
            } else {
              locDateMs = Math.round(locDateMs / 60000) * 60000;
            }
          }
        } else {
          if (isGps) {
            // Rule 1: Never fall back to message arrival date for GPS fixes!
            return null;
          }
          const { fix, message } = resolveTimes(d);
          locDateMs = fix ?? message;
        }

        if (locDateMs == null || isNaN(locDateMs) || locDateMs <= 0) return null;

        const locType: 'GPS' | 'DOPPLER' = isGps ? 'GPS' : 'DOPPLER';
        const locClass = locType === 'GPS' ? null : (d.locationClass || (d.lc !== 'GPS' ? d.lc : null) || null);
        const errRadiusM = locType === 'GPS' ? 0 : (typeof d.errorRadiusM === 'number' ? d.errorRadiusM : (parseFloat(String(d.dopplerError || '0')) || 0));
        const arrivalDate = d.messageDate || d.firstMessageDate || d.receivedAt || d.msgDatetime || null;

        return {
          pttId: pidStr,
          unitType: d.unitType || d.msgType || 'Houbara',
          locationType: locType,
          locationClass: locClass,
          errorRadiusM: errRadiusM,
          locationDate: new Date(locDateMs).toISOString(),
          lat,
          lon,
          messageDate: arrivalDate,
          deliveries: d.deliveryCount || 1
        };
      };

      // Pass 1: Query authoritative argos_positions FIRST (cuts reads by ~50% by skipping legacy positions unless empty)
      const argosPromises: Promise<any>[] = [
        fetchBoundedDocs('argos_positions', 'platformId', pidStr)
      ];
      if (isNumValid && idNum !== Number(pidStr)) {
        argosPromises.push(fetchBoundedDocs('argos_positions', 'platformId', idNum));
      }
      const argosSnaps = await Promise.all(argosPromises);

      argosSnaps.forEach(snap => {
        if (!snap) return;
        snap.forEach((ds: any) => {
          const rf = extractFix(ds, 'argos_positions');
          if (rf) rawFixesForPtt.push(rf);
        });
      });

      // Pass 2: Query legacy positions ONLY IF argos_positions returned no fixes for this PTT
      if (rawFixesForPtt.length === 0) {
        const posPromises: Promise<any>[] = [
          fetchBoundedDocs('positions', 'transmitter_id', pidStr)
        ];
        if (isNumValid && idNum !== Number(pidStr)) {
          posPromises.push(fetchBoundedDocs('positions', 'transmitter_id', idNum));
        }
        const posSnaps = await Promise.all(posPromises);
        posSnaps.forEach(snap => {
          if (!snap) return;
          snap.forEach((ds: any) => {
            const rf = extractFix(ds, 'positions');
            if (rf) rawFixesForPtt.push(rf);
          });
        });
      }

      // Sort candidate raw fixes ascending by true location date
      rawFixesForPtt.sort((a, b) => safeParseTimestamp(a.locationDate) - safeParseTimestamp(b.locationDate));

      // Coordinate deduplication: keep earliest genuine GPS acquisition, drop late arrival echoes
      const coordToEarliestFix = new Map<string, RawFix>();
      for (const rf of rawFixesForPtt) {
        const cKey = `${rf.lat.toFixed(4)},${rf.lon.toFixed(4)}`;
        if (!coordToEarliestFix.has(cKey)) {
          coordToEarliestFix.set(cKey, rf);
        }
      }
      const dedupedRawFixes = Array.from(coordToEarliestFix.values());

      const { fixes } = buildFixes(dedupedRawFixes);
      const sortedFixes = [...fixes].sort((a, b) => a.t - b.t);

      // Deduplicate identical coordinates: keep earliest GPS acquisition fix, drop late arrival echoes
      const seenPttCoords = new Set<string>();
      const cleanFixes: Fix[] = [];
      for (const f of sortedFixes) {
        const cKey = `${f.lat.toFixed(4)},${f.lon.toFixed(4)}`;
        if (seenPttCoords.has(cKey)) {
          continue;
        }
        seenPttCoords.add(cKey);
        cleanFixes.push(f);
      }

      const pttDocs = cleanFixes.map((f: Fix) => {
        const locDateIso = new Date(f.t).toISOString();
        return {
          id: f.id,
          transmitter_id: f.pttId,
          platformId: f.pttId,
          deviceId: f.pttId,
          lat: f.lat,
          lon: f.lon,
          timestamp: locDateIso,
          locationDate: locDateIso,
          lc: (f.type === 'GPS' ? 'GPS' : String(f.cls || 'Z')) as any,
          locationClass: f.cls,
          errorRadiusM: f.errorRadiusM,
          lagMinutes: f.firstMessageMs ? Math.max(0, Math.round((f.firstMessageMs - f.t) / 60000)) : 0,
          delay: f.firstMessageMs ? Math.max(0, Math.round((f.firstMessageMs - f.t) / 60000)) : 0,
          firstMessageDate: f.firstMessageMs ? new Date(f.firstMessageMs).toISOString() : null,
          messageDate: f.firstMessageMs ? new Date(f.firstMessageMs).toISOString() : null,
          receivedAt: f.firstMessageMs ? new Date(f.firstMessageMs).toISOString() : null,
          satellite: f.type === 'GPS' ? 'GPS' : '',
          locationType: f.type,
          speed_kmh: 0,
        };
      });

      const dateFiltered = pttDocs.filter(r => {
        const ts = safeParseTimestamp(r.locationDate || r.timestamp);
        return !isNaN(ts) && ts >= startMs && ts <= endMs;
      });

      // Bound cache size per PTT and globally to prevent memory bloat
      if (transmitterHistoryCache.size >= 40 && !transmitterHistoryCache.has(pidStr)) {
        const oldestKey = transmitterHistoryCache.keys().next().value;
        if (oldestKey) transmitterHistoryCache.delete(oldestKey);
      }
      const nextEntries = [
        ...entries.slice(-3),
        { startMs, endMs, cachedAt: Date.now(), docs: dateFiltered },
      ];
      transmitterHistoryCache.set(pidStr, nextEntries);
      return dateFiltered;
    })();

    inFlightHistoryQueries.set(inflightKey, task);
    try {
      return await task;
    } finally {
      inFlightHistoryQueries.delete(inflightKey);
    }
  };

  try {
    const perPttDocs = await Promise.all(transmitterIds.map((pid) => fetchPttHistory(pid)));
    perPttDocs.forEach((docs) => allResults.push(...docs));
    allResults.sort((a, b) => safeParseTimestamp(a.locationDate || a.timestamp) - safeParseTimestamp(b.locationDate || b.timestamp));
    return allResults;
  } catch (error) {
    console.error('[Firestore] Error in getHistoricalPositions:', error);
    return [];
  }
};

/** Save positions in batch, using composite key as document ID */
export const savePositions = async (positions: Array<{ id: string; [key: string]: any }>) => {
  const coordValid = positions.filter(pos => isValidCoordinate(pos.lat, pos.lon));
  if (coordValid.length === 0) return 0;

  const anchors = await loadTransmitterAnchors();
  const { accepted: validPositions, rejected } = filterPlausibleFixesByPtt(
    coordValid,
    pos => String(pos.platformId || pos.transmitter_id || ''),
    pos => Number(pos.lat),
    pos => Number(pos.lon),
    pos => safeParseTimestamp(pos.locationDate || pos.timestamp),
    anchors
  );
  if (rejected.length > 0) {
    console.warn(`[Firestore] Rejected ${rejected.length} implausible positions fix(es) before write.`);
  }
  if (validPositions.length === 0) return 0;
  
  const documents = validPositions.map(pos => ({
    id: pos.id,
    data: {
      transmitter_id: pos.transmitter_id,
      timestamp: pos.timestamp,
      lat: pos.lat,
      lon: pos.lon,
      lc: pos.lc,
      is_kalman: pos.is_kalman,
      speed_kmh: pos.speed_kmh,
      course: pos.course,
      satellite: pos.satellite,
      locationType: classifyLocationType(pos.lc, pos.locationType, pos.satellite)
    }
  }));

  return batchWriteDocuments('positions', documents);
};

/** Cleanup disabled — retain all data */
export const cleanupOldPositions = async () => {
  console.log('[Firestore] Cleanup disabled to retain historical tracking data permanently.');
  return 0;
};

/**
 * Static Test Month Archiving Service
 * Groups positions for static test transmitters by month (YYYY-MM).
 * Past months (older than current month) are archived into Firestore collection `static_test_archives`.
 */
export const archiveStaticTestSessions = async (
  positions: any[],
  transmitters: any[]
): Promise<number> => {
  try {
    const currentYM = getCurrentYearMonthKey();

    const staticTxIds = new Set<string>();
    transmitters.forEach(t => {
      const st = t.derived_status || t.status || '';
      if (st === 'Static test' || st === 'Static Test' || st === 'static') {
        staticTxIds.add(String(t.platform_id));
      }
    });

    if (staticTxIds.size === 0) return 0;

    const grouped = new Map<string, { pid: string; ym: string; fixes: any[] }>();

    positions.forEach(p => {
      const pid = String(p.transmitter_id || p.platformId || p.platform_id || '');
      if (!staticTxIds.has(pid)) return;

      const ym = getYearMonthKey(p.timestamp);
      if (!ym) return;

      const key = `${pid}_${ym}`;
      if (!grouped.has(key)) {
        grouped.set(key, { pid, ym, fixes: [] });
      }
      grouped.get(key)!.fixes.push(p);
    });

    const archiveDocs: Array<{ id: string; data: any }> = [];

    grouped.forEach(({ pid, ym, fixes }, key) => {
      if (ym < currentYM && fixes.length > 0) {
        const sortedFixes = [...fixes].sort((a, b) => safeParseTimestamp(a.timestamp) - safeParseTimestamp(b.timestamp));
        archiveDocs.push({
          id: key,
          data: {
            id: key,
            transmitter_id: pid,
            year_month: ym,
            status: 'Static test',
            start_date: sortedFixes[0].timestamp,
            end_date: sortedFixes[sortedFixes.length - 1].timestamp,
            total_fixes: fixes.length,
            positions: sortedFixes,
            archived_at: new Date().toISOString()
          }
        });
      }
    });

    if (archiveDocs.length > 0) {
      await batchWriteDocuments('static_test_archives', archiveDocs);
      console.log(`[Firestore] Archived ${archiveDocs.length} past static test monthly sessions`);
    }

    return archiveDocs.length;
  } catch (error) {
    console.error('[Firestore] Error archiving static test sessions:', error);
    return 0;
  }
};

/**
 * Transmitter Status History Archiving Service
 * Records status transitions linked by date and duration.
 */
export const recordStatusTransition = async (
  platform_id: string,
  newStatus: 'Active' | 'Potential Mortality' | 'Inactive' | 'Static test' | 'Dead',
  bird_id?: string,
  setBy: string = 'system',
  comment?: string
): Promise<StatusHistoryRecord | null> => {
  try {
    const pidStr = String(platform_id);
    const nowIso = new Date().toISOString();

    // Query active status records for this transmitter
    const q = query(
      collection(db, 'status_history'),
      where('platform_id', '==', pidStr)
    );
    const snap = await getDocs(q);
    const historyDocs = snap.docs.map(d => ({ id: d.id, ...d.data() } as StatusHistoryRecord));
    
    // Find open record (where end_date is null or undefined)
    const openRecord = historyDocs.find(r => !r.end_date);

    if (openRecord) {
      if (openRecord.status === newStatus) {
        // Status has not changed, keep current open record
        return openRecord;
      }

      // Close previous status record
      const startMs = safeParseTimestamp(openRecord.start_date);
      const nowMs = Date.now();
      const durationDays = isNaN(startMs) ? 1 : Math.max(1, Math.ceil((nowMs - startMs) / (1000 * 60 * 60 * 24)));

      await saveDocument('status_history', openRecord.id, {
        end_date: nowIso,
        duration_days: durationDays
      });
    }

    // Open new status history record
    const newRecordId = `sh_${pidStr}_${Date.now()}`;
    const newRecord: StatusHistoryRecord = {
      id: newRecordId,
      transmitter_id: pidStr,
      platform_id: pidStr,
      bird_id: bird_id || '',
      status: newStatus,
      start_date: nowIso,
      end_date: null,
      duration_days: 1,
      set_by: setBy,
      comment: comment || `Status updated to ${newStatus}`,
      created_at: nowIso
    };

    await saveDocument('status_history', newRecordId, newRecord);
    console.log(`[Firestore] Recorded status transition for PTT ${pidStr}: -> ${newStatus}`);
    return newRecord;
  } catch (error) {
    console.error(`[Firestore] Error recording status transition for ${platform_id}:`, error);
    return null;
  }
};

export const loadStatusHistoryForTransmitter = async (platform_id: string): Promise<StatusHistoryRecord[]> => {
  try {
    const q = query(
      collection(db, 'status_history'),
      where('platform_id', '==', String(platform_id))
    );
    const snap = await getDocs(q);
    const docs = snap.docs.map(d => ({ id: d.id, ...d.data() } as StatusHistoryRecord));
    docs.sort((a, b) => safeParseTimestamp(a.start_date) - safeParseTimestamp(b.start_date));
    return docs;
  } catch (error) {
    console.error(`[Firestore] Error loading status history for ${platform_id}:`, error);
    return [];
  }
};

export const loadAllStatusHistory = async (): Promise<StatusHistoryRecord[]> => {
  try {
    const docs = await loadCollection<StatusHistoryRecord>('status_history');
    docs.sort((a, b) => safeParseTimestamp(a.start_date) - safeParseTimestamp(b.start_date));
    return docs;
  } catch (error) {
    console.error('[Firestore] Error loading all status history:', error);
    return [];
  }
};

/**
 * Get status of transmitter at specific historical date
 */
export const getStatusAtDate = (
  history: StatusHistoryRecord[],
  targetDate: string | Date
): 'Active' | 'Potential Mortality' | 'Inactive' | 'Static test' | 'Dead' | 'Unknown' => {
  const targetMs = typeof targetDate === 'string' ? safeParseTimestamp(targetDate) : targetDate.getTime();
  if (isNaN(targetMs)) return 'Unknown';

  const sorted = [...history].sort((a, b) => safeParseTimestamp(a.start_date) - safeParseTimestamp(b.start_date));
  for (const record of sorted) {
    const startMs = safeParseTimestamp(record.start_date);
    const endMs = record.end_date ? safeParseTimestamp(record.end_date) : Infinity;
    if (targetMs >= startMs && targetMs <= endMs) {
      return record.status;
    }
  }

  return 'Unknown';
};

// ─── Sync Helpers ─────────────────────────────────────────────────────────────

export const syncTransmitters = async (transmitters: Array<{ id: string; [key: string]: any }>) => {
  const documents = transmitters.map(t => ({
    id: t.id,
    data: { ...t }
  }));
  return batchWriteDocuments('transmitters', documents);
};

export const syncBirds = async (birds: Array<{ id: string; [key: string]: any }>) => {
  const documents = birds.map(b => ({
    id: b.id,
    data: { ...b }
  }));
  return batchWriteDocuments('birds', documents);
};

export const syncAlerts = async (alerts: Array<{ id: string; [key: string]: any }>) => {
  const documents = alerts.map(a => ({
    id: a.id,
    data: { ...a }
  }));
  return batchWriteDocuments('alerts', documents);
};

// ─── Support Tickets ──────────────────────────────────────────────────────────

export interface SupportTicket {
  id: string;
  subject: string;
  description: string;
  status: 'open' | 'in-progress' | 'resolved';
  priority: 'low' | 'medium' | 'high';
  createdBy: string;       // uid of creator
  createdByName: string;   // display name
  createdByEmail: string;  // email
  created: string;         // ISO date string
  lastUpdate: string;      // ISO date string
  resolvedBy?: string | null;    // name of who resolved
}

/** Create a new support ticket */
export const createTicket = async (ticket: Omit<SupportTicket, 'id'>): Promise<string> => {
  try {
    const docRef = await addDoc(collection(db, 'support_tickets'), {
      ...ticket,
      createdAt: serverTimestamp()
    });
    // Update the doc with its own ID for easy reference
    await updateDoc(docRef, { id: docRef.id });
    return docRef.id;
  } catch (error) {
    console.error('[Firestore] Error creating ticket:', error);
    throw error;
  }
};

/** Update a ticket (status change, etc.) */
export const updateTicket = async (ticketId: string, updates: Partial<SupportTicket>): Promise<void> => {
  try {
    const docRef = doc(db, 'support_tickets', ticketId);
    await updateDoc(docRef, { ...updates, lastUpdate: new Date().toISOString().split('T')[0] });
  } catch (error) {
    console.error(`[Firestore] Error updating ticket ${ticketId}:`, error);
    throw error;
  }
};

/** Subscribe to all tickets (real-time) */
export const subscribeToTickets = (
  callback: (tickets: SupportTicket[]) => void
): (() => void) => {
  const q = query(collection(db, 'support_tickets'));
  return onSnapshot(q, (snapshot) => {
    const tickets: SupportTicket[] = snapshot.docs.map(d => ({
      ...d.data(),
      id: d.id
    } as SupportTicket));
    // Sort by created date descending
    tickets.sort((a, b) => (b.created || '').localeCompare(a.created || ''));
    callback(tickets);
  }, (error) => {
    console.error('[Firestore] Error subscribing to tickets:', error);
  });
};

export const purgeInvalidCoordinates = async (onProgress?: (msg: string) => void) => {
  let count = 0;
  try {
    // Purge positions
    onProgress?.('Fetching positions...');
    const posRef = collection(db, 'positions');
    const posSnap = await getDocs(posRef);
    const posBatch = [];
    let currentBatch = writeBatch(db);
    let ops = 0;

    posSnap.forEach(doc => {
       const data = doc.data();
       const lat = Number(data.lat);
       const lon = Number(data.lon);
       if (Math.abs(lat) < 1 || Math.abs(lon) < 1 || isNaN(lat) || isNaN(lon)) {
         currentBatch.delete(doc.ref);
         ops++;
         count++;
         if (ops === 490) {
           posBatch.push(currentBatch);
           currentBatch = writeBatch(db);
           ops = 0;
         }
       }
    });
    if (ops > 0) posBatch.push(currentBatch);

    for(let i=0; i < posBatch.length; i++) {
      await posBatch[i].commit();
      onProgress?.(`Deleted batch ${i+1}/${posBatch.length} from positions`);
    }

    // Purge argos_positions
    onProgress?.('Fetching argos_positions...');
    const argosRef = collection(db, 'argos_positions');
    const argosSnap = await getDocs(argosRef);
    const argosBatch = [];
    currentBatch = writeBatch(db);
    ops = 0;
    
    argosSnap.forEach(doc => {
       const data = doc.data();
       const lat = Number(data.lat);
       const lon = Number(data.lon);
       if (Math.abs(lat) < 1 || Math.abs(lon) < 1 || isNaN(lat) || isNaN(lon)) {
         currentBatch.delete(doc.ref);
         ops++;
         count++;
         if (ops === 490) {
           argosBatch.push(currentBatch);
           currentBatch = writeBatch(db);
           ops = 0;
         }
       }
    });
    if (ops > 0) argosBatch.push(currentBatch);
    
    for(let i=0; i < argosBatch.length; i++) {
      await argosBatch[i].commit();
      onProgress?.(`Deleted batch ${i+1}/${argosBatch.length} from argos_positions`);
    }

    onProgress?.(`✅ Purged ${count} invalid coordinates from database!`);
  } catch (err) {
    console.error('Purge error:', err);
    onProgress?.(`❌ Purge error: ${(err as any).message}`);
  }
  return count;
};

// ─── Garmin GPX Tracks Persistence ───────────────────────────────────────────

const GARMIN_CHUNK_SIZE = 4500;

export const hydrateGarminTrackChunks = async (rawTrack: any): Promise<GarminTrack> => {
  const track = { ...rawTrack } as GarminTrack;
  if (track.chunkCount && track.chunkCount > 0 && (!track.points || track.points.length === 0)) {
    try {
      const chunksSnap = await getDocs(collection(db, 'garmin_tracks', track.id, 'chunks'));
      const sorted = chunksSnap.docs
        .map((d) => ({ idx: Number(d.id), pts: (d.data() as any).points || [] }))
        .sort((a, b) => a.idx - b.idx);
      track.points = sorted.flatMap((c) => c.pts);
    } catch (err) {
      console.warn(`[Firestore] Failed to load chunks for garmin track ${track.id}:`, err);
    }
  }
  return track;
};

export const saveGarminTrack = async (track: GarminTrack): Promise<void> => {
  // Never send nested arrays (`segments`) to Firestore; store `segmentLengths` + flat `points` (chunked if > 4500)
  const { segments, ...rest } = track;
  const segmentLengths =
    track.segmentLengths && track.segmentLengths.length > 0
      ? track.segmentLengths
      : segments && segments.length > 0
        ? segments.map((s) => s.length)
        : undefined;

  const allPoints = track.points || [];
  // Delete any pre-existing chunks cleanly
  try {
    const oldChunks = await getDocs(collection(db, 'garmin_tracks', track.id, 'chunks'));
    if (!oldChunks.empty) {
      const delBatch = writeBatch(db);
      oldChunks.docs.forEach((d) => delBatch.delete(d.ref));
      await delBatch.commit();
    }
  } catch {
    // ignore if none
  }

  if (allPoints.length <= GARMIN_CHUNK_SIZE) {
    const payload: any = { ...rest, points: allPoints, chunkCount: 0 };
    if (segmentLengths) payload.segmentLengths = segmentLengths;
    await setDoc(doc(db, 'garmin_tracks', track.id), payload);
    return;
  }

  const chunks: Array<typeof allPoints> = [];
  for (let i = 0; i < allPoints.length; i += GARMIN_CHUNK_SIZE) {
    chunks.push(allPoints.slice(i, i + GARMIN_CHUNK_SIZE));
  }

  const parentPayload: any = {
    ...rest,
    points: [],
    chunkCount: chunks.length,
  };
  if (segmentLengths) parentPayload.segmentLengths = segmentLengths;
  await setDoc(doc(db, 'garmin_tracks', track.id), parentPayload);

  for (let i = 0; i < chunks.length; i++) {
    await setDoc(doc(db, 'garmin_tracks', track.id, 'chunks', String(i).padStart(4, '0')), {
      points: chunks[i],
    });
  }
};

export const loadGarminTracks = async (): Promise<GarminTrack[]> => {
  try {
    const snap = await getDocs(collection(db, 'garmin_tracks'));
    const rawTracks = snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) }));
    const tracks = await Promise.all(rawTracks.map(hydrateGarminTrackChunks));
    return tracks.sort((a, b) => (b.uploadedAt || '').localeCompare(a.uploadedAt || ''));
  } catch (err) {
    console.warn('[Firestore] Failed to load garmin_tracks:', err);
    return [];
  }
};

export const deleteGarminTrackFromFirestore = async (id: string): Promise<void> => {
  try {
    const oldChunks = await getDocs(collection(db, 'garmin_tracks', id, 'chunks'));
    if (!oldChunks.empty) {
      const delBatch = writeBatch(db);
      oldChunks.docs.forEach((d) => delBatch.delete(d.ref));
      await delBatch.commit();
    }
  } catch {
    // ignore
  }
  await deleteDoc(doc(db, 'garmin_tracks', id));
};
