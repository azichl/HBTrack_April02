import { gpx } from '@tmcw/togeojson';
import { haversineKm, isValidCoordinate } from './formatting';

export interface GarminTrackPoint {
  lat: number;
  lon: number;
  ele?: number;
  time?: string;
}

export interface GarminWaypoint {
  lat: number;
  lon: number;
  name?: string;
  desc?: string;
  ele?: number;
  time?: string;
}

export interface GarminTrack {
  id: string;
  name: string;
  fileName: string;
  uploadedAt: string;
  color: string;
  pointCount: number;
  waypointCount: number;
  distanceKm: number;
  startTime?: string;
  endTime?: string;
  points: GarminTrackPoint[];
  segments?: GarminTrackPoint[][];
  segmentLengths?: number[];
  waypoints: GarminWaypoint[];
  chunkCount?: number;
  roadEnhancedAt?: string;
  roadSnappedSegments?: number;
}

const TRACK_COLORS = ['#f97316', '#ec4899', '#8b5cf6', '#06b6d4', '#eab308', '#ef4444'];
export const MAX_GROUND_GAP_KM = 5;
export const MAX_TIME_GAP_MS = 20 * 60 * 1000; // 20 minutes gap starts a new segment
const RDP_ACCURACY_DEG = 0.0001; // ~11 meters shape preservation

function perpendicularDegDist(pt: GarminTrackPoint, a: GarminTrackPoint, b: GarminTrackPoint): number {
  const dx = b.lon - a.lon;
  const dy = b.lat - a.lat;
  if (dx === 0 && dy === 0) return Math.hypot(pt.lon - a.lon, pt.lat - a.lat);
  return Math.abs(dy * pt.lon - dx * pt.lat + b.lon * a.lat - b.lat * a.lon) / Math.hypot(dx, dy);
}

/**
 * Iterative Ramer-Douglas-Peucker simplification preserving curves within `epsilonDeg`.
 */
export function simplifyTrackSegmentRDP(
  points: GarminTrackPoint[],
  epsilonDeg = RDP_ACCURACY_DEG
): GarminTrackPoint[] {
  if (points.length <= 2) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;

  const stack: Array<[number, number]> = [[0, points.length - 1]];
  while (stack.length > 0) {
    const [start, end] = stack.pop()!;
    if (end - start <= 1) continue;
    let maxDist = 0;
    let idx = start;
    const a = points[start];
    const b = points[end];
    for (let i = start + 1; i < end; i++) {
      const d = perpendicularDegDist(points[i], a, b);
      if (d > maxDist) {
        maxDist = d;
        idx = i;
      }
    }
    if (maxDist > epsilonDeg) {
      keep[idx] = 1;
      stack.push([start, idx], [idx, end]);
    }
  }

  const out: GarminTrackPoint[] = [];
  for (let i = 0; i < points.length; i++) {
    if (keep[i]) out.push(points[i]);
  }
  return out;
}

/**
 * Splits a list of track points into continuous ground segments, breaking on
 * spatial jumps > `maxGapKm` or timestamp gaps > `maxTimeGapMs`.
 */
export function splitGroundSegments(
  points: GarminTrackPoint[],
  maxGapKm = MAX_GROUND_GAP_KM,
  maxTimeGapMs = MAX_TIME_GAP_MS
): GarminTrackPoint[][] {
  if (points.length === 0) return [];
  const segments: GarminTrackPoint[][] = [];
  let current: GarminTrackPoint[] = [points[0]];

  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1];
    const curr = points[i];
    const gapKm = haversineKm(prev.lat, prev.lon, curr.lat, curr.lon);
    let timeBreak = false;
    if (prev.time && curr.time) {
      const t0 = Date.parse(prev.time);
      const t1 = Date.parse(curr.time);
      if (!isNaN(t0) && !isNaN(t1) && Math.abs(t1 - t0) > maxTimeGapMs) {
        timeBreak = true;
      }
    }
    if (gapKm > maxGapKm || timeBreak) {
      if (current.length > 0) segments.push(current);
      current = [curr];
    } else {
      current.push(curr);
    }
  }
  if (current.length > 0) segments.push(current);
  return segments;
}

/**
 * Parses a Garmin GPX XML string into a curve-faithful GarminTrack object.
 * Uses ~11m RDP simplification per segment instead of uniform downsampling so
 * road curves (e.g. highway M-36) remain accurate.
 */
export function parseGpxText(xmlText: string, fileName: string, colorIndex = 0): GarminTrack {
  const parser = new DOMParser();
  const dom = parser.parseFromString(xmlText, 'application/xml');
  const parseError = dom.querySelector('parsererror');
  if (parseError) {
    throw new Error('Invalid GPX XML file.');
  }

  const geojson = gpx(dom);
  const rawSegments: GarminTrackPoint[][] = [];
  const waypoints: GarminWaypoint[] = [];
  let trackName = '';

  const features = Array.isArray(geojson?.features) ? geojson.features : [];
  for (const feature of features) {
    const geom = feature?.geometry;
    const props = (feature?.properties || {}) as Record<string, any>;
    if (!geom) continue;

    if (!trackName && typeof props.name === 'string' && props.name.trim() && geom.type !== 'Point') {
      trackName = props.name.trim();
    }

    if (geom.type === 'LineString' && Array.isArray(geom.coordinates)) {
      const rawTimes = props.coordinateProperties?.times ?? props.coordTimes;
      const coordTimes: string[] = Array.isArray(rawTimes) ? rawTimes : [];
      const seg: GarminTrackPoint[] = [];
      geom.coordinates.forEach((coord: number[], idx: number) => {
        const lon = Number(coord[0]);
        const lat = Number(coord[1]);
        const ele = coord.length > 2 && typeof coord[2] === 'number' ? coord[2] : undefined;
        if (isValidCoordinate(lat, lon)) {
          const pt: GarminTrackPoint = {
            lat: Math.round(lat * 1e6) / 1e6,
            lon: Math.round(lon * 1e6) / 1e6,
          };
          if (ele !== undefined && !isNaN(ele)) pt.ele = Math.round(ele * 10) / 10;
          if (coordTimes[idx]) pt.time = String(coordTimes[idx]);
          seg.push(pt);
        }
      });
      if (seg.length > 0) {
        rawSegments.push(...splitGroundSegments(seg));
      }
    } else if (geom.type === 'MultiLineString' && Array.isArray(geom.coordinates)) {
      const rawTimesList = props.coordinateProperties?.times ?? props.coordTimes;
      const coordTimesList: string[][] = Array.isArray(rawTimesList) ? rawTimesList : [];
      geom.coordinates.forEach((line: number[][], lineIdx: number) => {
        const lineTimes = Array.isArray(coordTimesList[lineIdx]) ? coordTimesList[lineIdx] : [];
        const seg: GarminTrackPoint[] = [];
        line.forEach((coord: number[], idx: number) => {
          const lon = Number(coord[0]);
          const lat = Number(coord[1]);
          const ele = coord.length > 2 && typeof coord[2] === 'number' ? coord[2] : undefined;
          if (isValidCoordinate(lat, lon)) {
            const pt: GarminTrackPoint = {
              lat: Math.round(lat * 1e6) / 1e6,
              lon: Math.round(lon * 1e6) / 1e6,
            };
            if (ele !== undefined && !isNaN(ele)) pt.ele = Math.round(ele * 10) / 10;
            if (lineTimes[idx]) pt.time = String(lineTimes[idx]);
            seg.push(pt);
          }
        });
        if (seg.length > 0) {
          rawSegments.push(...splitGroundSegments(seg));
        }
      });
    } else if (geom.type === 'Point' && Array.isArray(geom.coordinates)) {
      const lon = Number(geom.coordinates[0]);
      const lat = Number(geom.coordinates[1]);
      const ele = geom.coordinates.length > 2 && typeof geom.coordinates[2] === 'number' ? geom.coordinates[2] : undefined;
      if (isValidCoordinate(lat, lon)) {
        const wp: GarminWaypoint = {
          lat: Math.round(lat * 1e6) / 1e6,
          lon: Math.round(lon * 1e6) / 1e6,
        };
        if (props.name) wp.name = String(props.name);
        if (props.desc) wp.desc = String(props.desc);
        if (ele !== undefined && !isNaN(ele)) wp.ele = Math.round(ele * 10) / 10;
        if (props.time) wp.time = String(props.time);
        waypoints.push(wp);
      }
    }
  }

  const rawPointCount = rawSegments.reduce((s, seg) => s + seg.length, 0);
  if (rawPointCount === 0 && waypoints.length === 0) {
    throw new Error('No valid track points or waypoints found in GPX file.');
  }

  let distanceKm = 0;
  for (const seg of rawSegments) {
    for (let i = 1; i < seg.length; i++) {
      distanceKm += haversineKm(seg[i - 1].lat, seg[i - 1].lon, seg[i].lat, seg[i].lon);
    }
  }

  const rdpSegments = rawSegments.map((seg) => simplifyTrackSegmentRDP(seg, RDP_ACCURACY_DEG));
  const points = rdpSegments.flat();
  const segmentLengths = rdpSegments.map((s) => s.length);

  const startTime = points.find((p) => p.time)?.time || waypoints.find((w) => w.time)?.time;
  const endTime = [...points].reverse().find((p) => p.time)?.time;

  const baseName = fileName.replace(/\.gpx$/i, '').trim();
  const safeIdSlug = baseName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 32) || 'track';

  const track: GarminTrack = {
    id: `gpx-${safeIdSlug}-${Date.now()}`,
    name: trackName || baseName || 'Garmin GPS Track',
    fileName,
    uploadedAt: new Date().toISOString(),
    color: TRACK_COLORS[colorIndex % TRACK_COLORS.length],
    pointCount: rawPointCount,
    waypointCount: waypoints.length,
    distanceKm: Math.round(distanceKm * 100) / 100,
    points,
    segments: rdpSegments,
    segmentLengths,
    waypoints,
  };
  if (startTime) track.startTime = startTime;
  if (endTime) track.endTime = endTime;
  return track;
}

export async function parseGpxFile(file: File, colorIndex = 0): Promise<GarminTrack> {
  const text = await file.text();
  return parseGpxText(text, file.name, colorIndex);
}

/**
 * Rebuilds continuous ground segments from `track.segments` or `track.segmentLengths` + `track.points`,
 * falling back to spatial/time splitting for legacy tracks.
 */
export function reconstructTrackSegments(track: GarminTrack): GarminTrackPoint[][] {
  if (Array.isArray(track.segments) && track.segments.length > 0) {
    return track.segments;
  }
  const pts = track.points || [];
  if (Array.isArray(track.segmentLengths) && track.segmentLengths.length > 0) {
    const out: GarminTrackPoint[][] = [];
    let offset = 0;
    for (const len of track.segmentLengths) {
      if (len > 0 && offset < pts.length) {
        out.push(pts.slice(offset, offset + len));
      }
      offset += len;
    }
    if (offset < pts.length) {
      out.push(...splitGroundSegments(pts.slice(offset)));
    }
    if (out.length > 0) return out;
  }
  return splitGroundSegments(pts);
}
