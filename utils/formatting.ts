

export const getSystemTimeZone = (): string => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch (e) {
    return 'UTC';
  }
};

export const formatDateTime = (isoString?: string | null, timeZone?: string): string => {
  if (!isoString) return '-';
  try {
    // Ensure the timestamp is parsed as UTC if it lacks a timezone indicator (like Z or +00:00)
    let parsedString = isoString;
    if (!parsedString.endsWith('Z') && !parsedString.match(/[+-]\d{2}:?\d{2}$/)) {
        // Only append Z if it looks like a standard date string without timezone
        parsedString = parsedString.replace(' ', 'T'); // Handle "YYYY-MM-DD HH:mm:ss"
        parsedString += 'Z';
    }

    const date = new Date(parsedString);
    if (isNaN(date.getTime())) return '-';
    
    // Determine target timezone: if specified and not 'system'/'auto'/'local', use it.
    // Otherwise default to the system device's local timezone.
    let targetTz = timeZone;
    if (!targetTz || targetTz === 'system' || targetTz === 'auto' || targetTz === 'local') {
      targetTz = getSystemTimeZone();
    }
    
    return new Intl.DateTimeFormat('en-GB', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
      timeZone: targetTz
    }).format(date).replace(',', '');
  } catch (e) {
    return '-';
  }
};

export const formatUtcDateTime = (val?: any): string => {
  if (!val) return '-';
  const ms = safeParseTimestamp(val);
  if (isNaN(ms) || ms <= 0) return '-';
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  const h = String(d.getUTCHours()).padStart(2, '0');
  const min = String(d.getUTCMinutes()).padStart(2, '0');
  const s = String(d.getUTCSeconds()).padStart(2, '0');
  const milli = d.getUTCMilliseconds();
  const milliStr = milli > 0 ? `.${String(milli).padStart(3, '0')}` : '';
  return `${y}-${m}-${day} ${h}:${min}:${s}${milliStr}`;
};

export const formatBattery = (voltage?: number): string => {
  if (voltage === undefined || voltage === null || voltage === 0) return '-- V';
  return `${voltage.toFixed(1)} V`;
};

export function safeParseTimestamp(ts: any): number {
  if (!ts) return NaN;
  if (typeof ts === 'number') {
    // Excel serial date number (~25000 is 1968, ~75000 is 2105)
    if (ts > 25000 && ts < 75000) {
      return Math.round((ts - 25569) * 86400 * 1000);
    }
    // Unix epoch seconds
    if (ts > 1e9 && ts < 1e11) return ts * 1000;
    return ts;
  }
  if (typeof ts === 'object') {
    if (typeof ts.seconds === 'number') return ts.seconds * 1000;
    if (typeof ts._seconds === 'number') return ts._seconds * 1000;
    if (ts.toDate && typeof ts.toDate === 'function') {
      try { return ts.toDate().getTime(); } catch (_) {}
    }
  }
  const str = String(ts).trim();
  if (!str) return NaN;

  // Pure numeric Excel serial number stored as string (e.g. "45480.41666")
  const numVal = Number(str);
  if (!isNaN(numVal) && numVal > 25000 && numVal < 75000 && !str.includes('-') && !str.includes('/') && !str.includes(':')) {
    return Math.round((numVal - 25569) * 86400 * 1000);
  }

  // DD/MM/YYYY HH:mm:ss or DD/MM/YYYY HH:mm or DD/MM/YYYY (supports 1 or 2 digit day/month)
  const dmyMatch = str.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (dmyMatch) {
    const [_, d, m, y, h, min, s] = dmyMatch;
    return Date.UTC(Number(y), Number(m)-1, Number(d), Number(h || 0), Number(min || 0), Number(s || 0));
  }

  // YYYY/MM/DD HH:mm:ss or YYYY/MM/DD (supports 1 or 2 digit day/month)
  const ymdSlashMatch = str.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (ymdSlashMatch) {
    const [_, y, m, d, h, min, s] = ymdSlashMatch;
    return Date.UTC(Number(y), Number(m)-1, Number(d), Number(h || 0), Number(min || 0), Number(s || 0));
  }

  // YYYY-MM-DD HH:mm:ss or YYYY-MM-DD HH:mm (with optional subseconds)
  const ymdMatch = str.match(/^(\d{4})-(\d{1,2})-(\d{1,2})[\sT](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.(\d+))?/);
  if (ymdMatch) {
    const [_, y, m, d, h, min, s, ms] = ymdMatch;
    let millis = 0;
    if (ms) {
      millis = Number(ms.padEnd(3, '0').slice(0, 3));
    }
    return Date.UTC(Number(y), Number(m)-1, Number(d), Number(h), Number(min), Number(s || 0), millis);
  }

  // Replace space with T for Safari/iOS compatibility
  const isoFormatted = str.includes(' ') && !str.includes('T') ? str.replace(' ', 'T') : str;
  const parsed = new Date(isoFormatted).getTime();
  return isNaN(parsed) ? new Date(str).getTime() : parsed;
}

export function getYearMonthKey(ts: any): string {
  if (!ts) return '';
  const timeMs = safeParseTimestamp(ts);
  if (isNaN(timeMs) || timeMs <= 0) return '';
  const d = new Date(timeMs);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

export function getCurrentYearMonthKey(): string {
  const d = new Date();
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

/**
 * Normalizes a PTT ID: digits only, no prefix (e.g. 'trans-'), no leading zeros.
 * Consistent across ingest, reconcile, queries, and UI.
 */
export const normalizePttId = (ptt: any): string => {
  if (ptt === null || ptt === undefined) return '';
  const str = String(ptt).trim();
  const digits = str.replace(/\D/g, '');
  if (!digits) return '';
  const stripped = digits.replace(/^0+/, '');
  return stripped || '0';
};

/**
 * Accurately determines whether a telemetry fix is GPS or Doppler.
 * GPS fixes have explicit GPS locationType, LC 'GPS'/'G', or satellite 'GPS'.
 * Doppler fixes have locationType 'DOPPLER' or LC in '3', '2', '1', '0', 'A', 'B', 'Z' (when not explicitly GPS).
 */
export const classifyLocationType = (lc?: string, rawLocType?: string, satellite?: string): 'GPS' | 'DOPPLER' => {
  const lcUp = String(lc || '').trim().toUpperCase();
  const rtUp = String(rawLocType || '').trim().toUpperCase();
  const satUp = String(satellite || '').trim().toUpperCase();

  // 1. Explicit GPS indicators take highest precedence
  if (rtUp === 'GPS' || rtUp.includes('GPS') || lcUp === 'GPS' || lcUp === 'G' || satUp === 'GPS') {
    return 'GPS';
  }

  // 2. Explicit Doppler indicators
  if (rtUp === 'DOPPLER' || rtUp.includes('DOP') || rtUp === 'DOP') {
    return 'DOPPLER';
  }

  // 3. Argos Doppler Location Classes (when not explicitly GPS)
  if (['3', '2', '1', '0', 'A', 'B', 'Z'].includes(lcUp)) {
    return 'DOPPLER';
  }

  // Default fallback
  return 'GPS';
};

/**
 * Validates whether a fix is high quality (GPS or Doppler LC 3, 2, 1).
 * Poor Doppler classes (0, A, B, Z) with error radii > 1.5km are excluded.
 */
export const isHighQualityFix = (lc?: string, locType?: string, satellite?: string): boolean => {
  const lcUp = String(lc || '').trim().toUpperCase();
  const type = classifyLocationType(lc, locType, satellite);

  if (type === 'GPS') {
    return true;
  }

  // For Doppler, only accept high quality classes (3, 2, 1)
  // LC 3: < 250m
  // LC 2: 250 - 500m
  // LC 1: 500 - 1500m
  // LC 0, A, B, Z: > 1500m or unbounded error -> REJECT
  if (['3', '2', '1'].includes(lcUp)) {
    return true;
  }

  return false;
};


/**
 * Validates whether latitude and longitude are valid non-zero geographic coordinates.
 * Strictly rejects:
 * - NaN, null, undefined
 * - Out of bounds (|lat| > 90 or |lon| > 180)
 * - Exact zero (lat === 0 or lon === 0)
 * - Near-zero / "Null Island" noise in Gulf of Guinea / Equatorial Guinea (|lat| < 1 && |lon| < 1)
 */
export const isValidCoordinate = (lat: any, lon: any): boolean => {
  if (lat === undefined || lat === null || lon === undefined || lon === null) return false;
  const numLat = typeof lat === 'number' ? lat : parseFloat(String(lat));
  const numLon = typeof lon === 'number' ? lon : parseFloat(String(lon));

  if (isNaN(numLat) || isNaN(numLon)) return false;
  if (Math.abs(numLat) > 90 || Math.abs(numLon) > 180) return false;
  if (numLat === 0 || numLon === 0) return false;
  if (Math.abs(numLat) < 1 && Math.abs(numLon) < 1) return false;

  return true;
};

/**
 * Seamlessly matches a transmitter's bird_id or assigned_bird_ring to a Bird object.
 * Checks by b.id, b.ring_id, and prefix-stripped variants to ensure compatibility.
 */
export const findBirdForTransmitter = (birds: any[], birdIdOrTransmitter?: any): any | undefined => {
  if (!birdIdOrTransmitter || !birds || birds.length === 0) return undefined;
  let targetId = '';
  let targetRing = '';
  if (typeof birdIdOrTransmitter === 'string') {
    targetId = birdIdOrTransmitter.trim();
  } else if (typeof birdIdOrTransmitter === 'object') {
    targetId = birdIdOrTransmitter.bird_id ? String(birdIdOrTransmitter.bird_id).trim() : '';
    targetRing = birdIdOrTransmitter.assigned_bird_ring ? String(birdIdOrTransmitter.assigned_bird_ring).trim() : '';
  }

  const targets = [targetId, targetRing].filter(Boolean);
  if (targets.length === 0) return undefined;

  return birds.find(b => {
    if (!b) return false;
    return targets.some(target => {
      const strippedTarget = target.replace(/^bird-/, '');
      if (b.id === target || (b.id && b.id.replace(/^bird-/, '') === strippedTarget)) return true;
      const targetIsNA = target.toUpperCase() === 'NA' || target.toUpperCase() === 'N/A';
      const birdRingIsNA = !b.ring_id || b.ring_id.toUpperCase() === 'NA' || b.ring_id.toUpperCase() === 'N/A';
      if (!targetIsNA && !birdRingIsNA) {
        if (b.ring_id === target || b.ring_id.replace(/^bird-/, '') === strippedTarget) return true;
      }
      return false;
    });
  });
};

/**
 * Checks if a Bird is linked to a Transmitter.
 */
export const isBirdLinkedToTransmitter = (bird: any, transmitter: any): boolean => {
  if (!bird || !transmitter) return false;
  const targetId = transmitter.bird_id ? String(transmitter.bird_id).trim() : '';
  const targetRing = transmitter.assigned_bird_ring ? String(transmitter.assigned_bird_ring).trim() : '';
  
  const targets = [targetId, targetRing].filter(Boolean);
  if (targets.length === 0) return false;

  return targets.some(target => {
    const strippedTarget = target.replace(/^bird-/, '');
    if (target === bird.id || (bird.id && bird.id.replace(/^bird-/, '') === strippedTarget)) return true;
    const targetIsNA = target.toUpperCase() === 'NA' || target.toUpperCase() === 'N/A';
    const birdRingIsNA = !bird.ring_id || bird.ring_id.toUpperCase() === 'NA' || bird.ring_id.toUpperCase() === 'N/A';
    if (!targetIsNA && !birdRingIsNA) {
      if (bird.ring_id === target || bird.ring_id.replace(/^bird-/, '') === strippedTarget) return true;
    }
    return false;
  });
};

/**
 * Formats coordinates into HDD (Decimal Degrees) and HDDMM (Degrees Decimal Minutes)
 */
export const formatCoordinateSystems = (lat: number, lon: number) => {
  const formatDM = (val: number, isLat: boolean) => {
    const num = Number(val);
    if (isNaN(num) || num === 0) {
      return `000° 00.0000′ ${isLat ? 'N' : 'E'}`;
    }
    const abs = Math.abs(num);
    let deg = Math.floor(abs);
    let min = (abs - deg) * 60;
    if (min >= 59.99995) {
      deg += 1;
      min = 0;
    }
    const [minWhole, minFraction] = min.toFixed(4).split('.');
    const minStr = `${minWhole.padStart(2, '0')}.${minFraction}`;
    const degStr = String(deg).padStart(3, '0');
    const dir = isLat ? (num >= 0 ? "N" : "S") : (num >= 0 ? "E" : "W");
    return `${degStr}° ${minStr}′ ${dir}`;
  };

  const formatDMS = (val: number, isLat: boolean) => {
    const abs = Math.abs(val || 0);
    const deg = Math.floor(abs);
    const min = Math.floor((abs - deg) * 60);
    const sec = ((abs - deg) * 60 - min) * 60;
    const dir = isLat ? (val >= 0 ? "N" : "S") : (val >= 0 ? "E" : "W");
    return `${deg}° ${min}' ${sec.toFixed(1)}" ${dir}`;
  };

  return {
    HDD: `${lat?.toFixed(6)}, ${lon?.toFixed(6)}`,
    HDMM: `${formatDM(lat, true)}  ${formatDM(lon, false)}`,
    HDMS: `${formatDMS(lat, true)}  ${formatDMS(lon, false)}`
  };
};

import { 
  fixId, 
  canonType, 
  parseUtc, 
  buildFixes, 
  byDateAsc, 
  byDateDesc, 
  filterFixes, 
  lastFix, 
  buildTrack, 
  presetWindow, 
  haversineKm, 
  type LocType, 
  type TypeFilter, 
  type RawFix, 
  type Fix, 
  type Track, 
  type FilterOpts, 
  type TrackOpts 
} from './positionsEngine';

export { 
  fixId, 
  canonType, 
  parseUtc, 
  buildFixes, 
  byDateAsc, 
  byDateDesc, 
  filterFixes, 
  lastFix, 
  buildTrack, 
  presetWindow, 
  haversineKm, 
  type LocType, 
  type TypeFilter, 
  type RawFix, 
  type Fix, 
  type Track, 
  type FilterOpts, 
  type TrackOpts 
};

export function makeDeterministicFixDocId(pttId: string | number, locationType: string, locationDateEpochMs: number): string {
  const normPtt = normalizePttId(pttId);
  const typeTag: LocType = String(locationType).toUpperCase().includes('GPS') ? 'GPS' : 'DOPPLER';
  return fixId(normPtt, typeTag, locationDateEpochMs);
}

/**
 * Safely parses a bird's official release date (ISO, DD-MM-YYYY, MM-YYYY, YYYY, etc.)
 * into a UTC millisecond timestamp (00:00:00.000Z unless explicit time is provided).
 */
export function parseReleaseDateMs(releaseDateStr?: string | null): number | null {
  if (!releaseDateStr || typeof releaseDateStr !== 'string' || !releaseDateStr.trim()) return null;
  const str = releaseDateStr.trim();
  if (str.includes('T')) {
    const exact = new Date(str).getTime();
    if (!isNaN(exact) && exact > 0) return exact;
  }
  // YYYY (4 digits)
  if (/^\d{4}$/.test(str)) {
    return Date.UTC(Number(str), 0, 1, 0, 0, 0, 0);
  }
  // MM-YYYY or MM/YYYY
  const my = str.match(/^(\d{1,2})[-/](\d{4})$/);
  if (my) {
    const [_, m, y] = my;
    return Date.UTC(Number(y), Number(m) - 1, 1, 0, 0, 0, 0);
  }
  // YYYY-MM
  const ym = str.match(/^(\d{4})[-/](\d{1,2})$/);
  if (ym) {
    const [_, y, m] = ym;
    return Date.UTC(Number(y), Number(m) - 1, 1, 0, 0, 0, 0);
  }
  const ymd = str.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (ymd) {
    const [_, y, m, d] = ymd;
    return Date.UTC(Number(y), Number(m) - 1, Number(d), 0, 0, 0, 0);
  }
  const dmy = str.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
  if (dmy) {
    const [_, d, m, y] = dmy;
    return Date.UTC(Number(y), Number(m) - 1, Number(d), 0, 0, 0, 0);
  }
  const parsed = new Date(str).getTime();
  return (!isNaN(parsed) && parsed > 0) ? parsed : null;
}

/**
 * Standardizes display of dates across tables to DD-MM-YYYY (or MM-YYYY or YYYY)
 */
export const formatDisplayDate = (val?: string | null): string => {
  if (!val) return '-';
  const s = String(val).trim();
  if (!s) return '-';
  // DD-MM-YYYY or DD/MM/YYYY or DD.MM.YYYY
  const dmy = s.match(/^(\d{1,2})[\/\-\.](\d{1,2})[\/\-\.](\d{4})$/);
  if (dmy) {
    const dd = dmy[1].padStart(2, '0');
    const mm = dmy[2].padStart(2, '0');
    return `${dd}-${mm}-${dmy[3]}`;
  }
  // MM-YYYY or MM/YYYY
  const my = s.match(/^(\d{1,2})[\/\-](\d{4})$/);
  if (my) {
    const mm = my[1].padStart(2, '0');
    return `${mm}-${my[2]}`;
  }
  // YYYY (4 digits)
  if (/^\d{4}$/.test(s)) {
    return s;
  }
  // YYYY-MM-DD or YYYY/MM/DD
  const ymd = s.match(/^(\d{4})[\/\-\.](\d{1,2})[\/\-\.](\d{1,2})/);
  if (ymd) {
    const dd = ymd[3].padStart(2, '0');
    const mm = ymd[2].padStart(2, '0');
    return `${dd}-${mm}-${ymd[1]}`;
  }
  // YYYY-MM
  const ym = s.match(/^(\d{4})[\/\-](\d{1,2})$/);
  if (ym) {
    const mm = ym[2].padStart(2, '0');
    return `${mm}-${ym[1]}`;
  }
  // Full ISO timestamp (e.g. 2024-03-15T12:00:00.000Z)
  if (s.includes('T')) {
    const d = new Date(s);
    if (!isNaN(d.getTime())) {
      const dd = String(d.getUTCDate()).padStart(2, '0');
      const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
      const yyyy = d.getUTCFullYear();
      return `${dd}-${mm}-${yyyy}`;
    }
  }
  return s;
};

export const HOUBARA_MAX_SPEED_KMH = 120;
export const HOUBARA_SUSTAINED_SPEED_KMH = 50;
export const GPS_JITTER_TOLERANCE_KM = 15;

/**
 * Maximum plausible straight-line distance (km) a Houbara Bustard can travel
 * over a given time interval (hours):
 * - Up to 12h: burst speed 120 km/h + 15 km GPS/Doppler jitter tolerance
 * - Over 12h: 1,440 km + 50 km/h sustained daily travel + 15 km tolerance
 */
export const maxPlausibleDistanceKm = (dtHours: number): number => {
  const safeDt = Math.max(0.001, Math.abs(dtHours));
  if (safeDt <= 12) {
    return HOUBARA_MAX_SPEED_KMH * safeDt + GPS_JITTER_TOLERANCE_KM;
  }
  return HOUBARA_MAX_SPEED_KMH * 12 + HOUBARA_SUSTAINED_SPEED_KMH * (safeDt - 12) + GPS_JITTER_TOLERANCE_KM;
};

/**
 * Returns true if moving between two fixes is physically/biologically plausible.
 */
export const isPlausibleFlightMovement = (
  lat1: number,
  lon1: number,
  t1Ms: number,
  lat2: number,
  lon2: number,
  t2Ms: number
): boolean => {
  if (!isValidCoordinate(lat1, lon1) || !isValidCoordinate(lat2, lon2)) return false;
  if (isNaN(t1Ms) || isNaN(t2Ms)) return true;
  const dtHours = Math.max(0.001, Math.abs(t2Ms - t1Ms) / 3600000);
  const distKm = haversineKm(lat1, lon1, lat2, lon2);
  return distKm <= maxPlausibleDistanceKm(dtHours);
};

export interface PlausibleAnchor {
  lat: number;
  lon: number;
  timeMs: number;
}

/**
 * Filters out biologically/physically implausible speed/distance outliers per PTT.
 * Compares chronologically against the transmitter's existing Firestore anchor (for fixes
 * at or after the anchor time) and against the previous accepted fix in the batch.
 */
export function filterPlausibleFixesByPtt<T>(
  items: T[],
  getPtt: (item: T) => string,
  getLat: (item: T) => number,
  getLon: (item: T) => number,
  getTimeMs: (item: T) => number,
  anchorsByPtt: Map<string, PlausibleAnchor> = new Map()
): { accepted: T[]; rejected: Array<{ item: T; reason: string }> } {
  const byPtt = new Map<string, T[]>();
  const rejected: Array<{ item: T; reason: string }> = [];

  for (const item of items) {
    const ptt = normalizePttId(getPtt(item));
    if (!ptt) {
      rejected.push({ item, reason: 'MISSING_PTT' });
      continue;
    }
    if (!byPtt.has(ptt)) byPtt.set(ptt, []);
    byPtt.get(ptt)!.push(item);
  }

  const accepted: T[] = [];

  for (const [ptt, group] of byPtt.entries()) {
    group.sort((a, b) => getTimeMs(a) - getTimeMs(b));
    const anchor = anchorsByPtt.get(ptt);
    let startIdx = 0;

    // Guard against an unanchored batch starting with a single-point outlier
    if (!anchor && group.length >= 3) {
      const f0 = group[0];
      const f1 = group[1];
      const f2 = group[2];
      const p01 = isPlausibleFlightMovement(getLat(f0), getLon(f0), getTimeMs(f0), getLat(f1), getLon(f1), getTimeMs(f1));
      const p12 = isPlausibleFlightMovement(getLat(f1), getLon(f1), getTimeMs(f1), getLat(f2), getLon(f2), getTimeMs(f2));
      const p02 = isPlausibleFlightMovement(getLat(f0), getLon(f0), getTimeMs(f0), getLat(f2), getLon(f2), getTimeMs(f2));
      if (!p01 && p12 && !p02) {
        rejected.push({ item: f0, reason: 'SPEED_OUTLIER' });
        startIdx = 1;
      }
    }

    let lastValid: PlausibleAnchor | null = null;
    for (let i = startIdx; i < group.length; i++) {
      const item = group[i];
      const lat = getLat(item);
      const lon = getLon(item);
      const tMs = getTimeMs(item);

      if (!isValidCoordinate(lat, lon) || isNaN(tMs)) {
        rejected.push({ item, reason: 'INVALID_COORDINATE_OR_TIME' });
        continue;
      }

      const ref: PlausibleAnchor | null =
        lastValid ?? (anchor && tMs >= anchor.timeMs ? anchor : null);

      if (ref && !isPlausibleFlightMovement(ref.lat, ref.lon, ref.timeMs, lat, lon, tMs)) {
        rejected.push({ item, reason: 'SPEED_OUTLIER' });
        continue;
      }

      accepted.push(item);
      lastValid = { lat, lon, timeMs: tMs };
    }
  }

  return { accepted, rejected };
}




