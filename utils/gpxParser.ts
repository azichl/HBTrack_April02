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
  waypoints: GarminWaypoint[];
}

const TRACK_COLORS = ['#f97316', '#ec4899', '#8b5cf6', '#06b6d4', '#eab308', '#ef4444'];
const MAX_STORED_POINTS = 4000;
export const MAX_GROUND_GAP_KM = 20;

/**
 * Splits a flat list of track points into continuous ground segments,
 * breaking wherever consecutive points jump more than `maxGapKm` (e.g. flights between countries).
 */
export function splitGroundSegments(
  points: GarminTrackPoint[],
  maxGapKm = MAX_GROUND_GAP_KM
): GarminTrackPoint[][] {
  if (points.length === 0) return [];
  const segments: GarminTrackPoint[][] = [];
  let current: GarminTrackPoint[] = [points[0]];

  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1];
    const curr = points[i];
    const gapKm = haversineKm(prev.lat, prev.lon, curr.lat, curr.lon);
    if (gapKm > maxGapKm) {
      if (current.length > 0) segments.push(current);
      current = [curr];
    } else {
      current.push(curr);
    }
  }
  if (current.length > 0) segments.push(current);
  return segments;
}

function downsamplePoints(points: GarminTrackPoint[], maxPoints: number): GarminTrackPoint[] {
  if (points.length <= maxPoints) return points;
  const step = (points.length - 1) / (maxPoints - 1);
  const sampled: GarminTrackPoint[] = [];
  for (let i = 0; i < maxPoints - 1; i++) {
    sampled.push(points[Math.round(i * step)]);
  }
  sampled.push(points[points.length - 1]);
  return sampled;
}

/**
 * Parses a Garmin GPX XML string into a normalized GarminTrack object.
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
          const pt: GarminTrackPoint = { lat, lon };
          if (ele !== undefined && !isNaN(ele)) pt.ele = ele;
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
            const pt: GarminTrackPoint = { lat, lon };
            if (ele !== undefined && !isNaN(ele)) pt.ele = ele;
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
        const wp: GarminWaypoint = { lat, lon };
        if (props.name) wp.name = String(props.name);
        if (props.desc) wp.desc = String(props.desc);
        if (ele !== undefined && !isNaN(ele)) wp.ele = ele;
        if (props.time) wp.time = String(props.time);
        waypoints.push(wp);
      }
    }
  }

  const points = rawSegments.flat();

  if (points.length === 0 && waypoints.length === 0) {
    throw new Error('No valid track points or waypoints found in GPX file.');
  }

  let distanceKm = 0;
  for (const seg of rawSegments) {
    for (let i = 1; i < seg.length; i++) {
      distanceKm += haversineKm(seg[i - 1].lat, seg[i - 1].lon, seg[i].lat, seg[i].lon);
    }
  }

  const startTime = points.find((p) => p.time)?.time || waypoints.find((w) => w.time)?.time;
  const endTime = [...points].reverse().find((p) => p.time)?.time;

  const baseName = fileName.replace(/\.gpx$/i, '').trim();
  const safeIdSlug = baseName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 32) || 'track';

  const sampledPoints = downsamplePoints(points, MAX_STORED_POINTS);
  const track: GarminTrack = {
    id: `gpx-${safeIdSlug}-${Date.now()}`,
    name: trackName || baseName || 'Garmin GPS Track',
    fileName,
    uploadedAt: new Date().toISOString(),
    color: TRACK_COLORS[colorIndex % TRACK_COLORS.length],
    pointCount: points.length,
    waypointCount: waypoints.length,
    distanceKm: Math.round(distanceKm * 100) / 100,
    points: sampledPoints,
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
