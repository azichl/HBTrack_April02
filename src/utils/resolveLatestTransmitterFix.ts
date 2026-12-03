import { Position, Transmitter } from '../../types';
import {
  classifyLocationType as classifyLoc,
  isValidCoordinate,
  normalizePttId,
  safeParseTimestamp,
} from '../../utils/formatting';

export interface ResolvedTransmitterFix {
  timestamp: string;
  tsMs: number;
  lat: number;
  lon: number;
  locationType: 'GPS' | 'DOPPLER';
  locationClass: string | null;
  errorRadiusM: number;
  satellite: string;
  battery_voltage?: number;
  speed_kmh: number;
  course: number;
  altitude: number;
}

interface CandidateFix extends ResolvedTransmitterFix {
  precisionRank: number; // Prefer higher detail / GPS when timestamps match
}

function isRejectedPosition(p: any): boolean {
  if (!p) return true;
  if (p.accepted === false || p.quality === 'Invalid') return true;
  const lc = String(p.locationClass ?? p.lc ?? '').trim().toUpperCase();
  if (lc === 'Z') return true;
  const locType = classifyLoc(p.lc || p.locationClass, p.locationType, p.satellite);
  const errM = Number(p.errorRadiusM ?? p.dopplerError ?? 0);
  if (locType === 'DOPPLER' && !isNaN(errM) && errM > 2000) return true;
  return false;
}

function normalizeLonForKnownTag(pid: string, lon: number): number {
  if (pid === '242086' && lon < 0) return Math.abs(lon);
  return lon;
}

function tryBuildCandidate(
  pid: string,
  rawDate: any,
  rawLat: any,
  rawLon: any,
  opts: {
    locType?: any;
    locClass?: any;
    errRadius?: any;
    satellite?: any;
    battery?: any;
    speed?: any;
    course?: any;
    altitude?: any;
    precisionRank: number;
  }
): CandidateFix | null {
  const lat = Number(rawLat);
  let lon = Number(rawLon);
  if (!isValidCoordinate(lat, lon)) return null;
  lon = normalizeLonForKnownTag(pid, lon);

  const tsMs = safeParseTimestamp(rawDate);
  if (isNaN(tsMs) || tsMs <= 0) return null;

  const locType = classifyLoc(opts.locClass, opts.locType, opts.satellite);
  const rawLc = opts.locClass !== undefined && opts.locClass !== null ? String(opts.locClass).trim() : '';
  const locClass = locType === 'GPS' ? null : (rawLc && rawLc.toUpperCase() !== 'GPS' ? rawLc : '3');
  const errorRadiusM = locType === 'GPS' ? 0 : Math.max(0, Number(opts.errRadius || 0) || 0);
  if (locType === 'DOPPLER' && errorRadiusM > 2000) return null;
  if (rawLc.toUpperCase() === 'Z') return null;

  return {
    timestamp: new Date(tsMs).toISOString(),
    tsMs,
    lat,
    lon,
    locationType: locType,
    locationClass: locClass,
    errorRadiusM,
    satellite: String(opts.satellite || (locType === 'GPS' ? 'GPS' : 'Argos')),
    battery_voltage: opts.battery !== undefined ? Number(opts.battery) : undefined,
    speed_kmh: Number(opts.speed || 0) || 0,
    course: Number(opts.course || 0) || 0,
    altitude: Number(opts.altitude || 0) || 0,
    precisionRank: opts.precisionRank + (locType === 'GPS' ? 1 : 0),
  };
}

/**
 * Resolves the single authoritative latest valid fix for a transmitter by comparing
 * ALL candidate sources (`positions`, `live.lastFix`, `live.lastGps`, `live.lastDoppler`,
 * and top-level `tx.last_fix / lat / lon`), strictly selecting the maximum timestamp.
 * Prevents stale `live.lastFix` metadata from shadowing newer `last_fix` or position rows.
 */
export function resolveLatestTransmitterFix(
  tx: Transmitter,
  candidatePositions: Position[] = []
): ResolvedTransmitterFix | null {
  const pid = normalizePttId(String(tx.platform_id || tx.id || ''));
  const txAny = tx as any;
  const candidates: CandidateFix[] = [];

  // 1. Positions from store / recent queries matching this PTT
  for (const p of candidatePositions) {
    const pPid = normalizePttId(String(p.transmitter_id || (p as any).platformId || (p as any).platform_id || ''));
    if (!pid || pPid !== pid) continue;
    if (isRejectedPosition(p)) continue;
    const cand = tryBuildCandidate(
      pid,
      (p as any).locationDate || p.timestamp,
      p.lat ?? (p as any).latitude,
      p.lon ?? (p as any).longitude,
      {
        locType: p.locationType,
        locClass: (p as any).locationClass || p.lc,
        errRadius: (p as any).errorRadiusM ?? (p as any).dopplerError,
        satellite: p.satellite,
        battery: (p as any).battery_voltage ?? tx.battery_voltage,
        speed: p.speed_kmh,
        course: p.course,
        altitude: (p as any).altitude,
        precisionRank: 4,
      }
    );
    if (cand) candidates.push(cand);
  }

  // 2. Transmitter `live` summary sub-objects (ignore if `live.lastFix` was accidentally stored as string)
  const live = tx.live;
  if (live) {
    if (live.lastFix && typeof live.lastFix === 'object') {
      const lf: any = live.lastFix;
      const cand = tryBuildCandidate(pid, lf.date || tx.last_fix || txAny.lastFixAt, lf.lat, lf.lon, {
        locType: lf.type,
        locClass: lf.class,
        errRadius: lf.errorRadiusM,
        battery: tx.battery_voltage,
        speed: txAny.speed_kmh,
        course: txAny.course,
        altitude: txAny.altitude,
        precisionRank: 3,
      });
      if (cand) candidates.push(cand);
    }
    if (live.lastGps && typeof live.lastGps === 'object') {
      const lg: any = live.lastGps;
      const cand = tryBuildCandidate(pid, lg.date, lg.lat, lg.lon, {
        locType: 'GPS',
        locClass: 'GPS',
        errRadius: 0,
        satellite: 'GPS',
        battery: tx.battery_voltage,
        precisionRank: 3,
      });
      if (cand) candidates.push(cand);
    }
    if (live.lastDoppler && typeof live.lastDoppler === 'object') {
      const ld: any = live.lastDoppler;
      const cand = tryBuildCandidate(pid, ld.date, ld.lat, ld.lon, {
        locType: 'DOPPLER',
        locClass: ld.class,
        errRadius: ld.errorRadiusM,
        satellite: 'Argos',
        battery: tx.battery_voltage,
        precisionRank: 2,
      });
      if (cand) candidates.push(cand);
    }
  }

  // 3. Top-level transmitter fields (`last_fix`, `lastFixAt`, `lat`, `lon`)
  const topDate = tx.last_fix || txAny.lastFixAt || txAny.updatedAt;
  const topLat = tx.lat ?? txAny.latitude ?? txAny.last_latitude;
  const topLon = tx.lon ?? txAny.longitude ?? txAny.last_longitude;
  const topCand = tryBuildCandidate(pid, topDate, topLat, topLon, {
    locType: txAny.locationType || (txAny.lc && txAny.lc !== 'GPS' ? 'DOPPLER' : undefined),
    locClass: txAny.locationClass || txAny.lc,
    errRadius: txAny.errorRadiusM,
    battery: tx.battery_voltage,
    speed: txAny.speed_kmh ?? txAny.speed,
    course: txAny.course,
    altitude: txAny.altitude,
    precisionRank: 1,
  });
  if (topCand) candidates.push(topCand);

  if (candidates.length === 0) return null;

  candidates.sort((a, b) => {
    if (b.tsMs !== a.tsMs) return b.tsMs - a.tsMs;
    return b.precisionRank - a.precisionRank;
  });

  const best = candidates[0];
  return {
    timestamp: best.timestamp,
    tsMs: best.tsMs,
    lat: best.lat,
    lon: best.lon,
    locationType: best.locationType,
    locationClass: best.locationClass,
    errorRadiusM: best.errorRadiusM,
    satellite: best.satellite,
    battery_voltage: best.battery_voltage,
    speed_kmh: best.speed_kmh,
    course: best.course,
    altitude: best.altitude,
  };
}

export function buildDerivedLatestPosition(
  tx: Transmitter,
  candidatePositions: Position[] = []
): Position | null {
  const best = resolveLatestTransmitterFix(tx, candidatePositions);
  if (!best) return null;
  const pid = normalizePttId(String(tx.platform_id || tx.id || ''));
  if (!pid) return null;

  return {
    id: `pos-${pid}-latest`,
    transmitter_id: pid,
    timestamp: best.timestamp,
    locationDate: best.timestamp,
    lat: best.lat,
    lon: best.lon,
    lc: (best.locationType === 'GPS' ? 'GPS' : (best.locationClass || '3')) as any,
    locationClass: best.locationClass,
    errorRadiusM: best.errorRadiusM,
    is_kalman: false,
    speed_kmh: best.speed_kmh,
    course: best.course,
    altitude: best.altitude,
    battery_voltage: best.battery_voltage,
    satellite: best.satellite,
    locationType: best.locationType,
  } as Position;
}
