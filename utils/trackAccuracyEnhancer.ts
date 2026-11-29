import { haversineKm } from './formatting';
import {
  splitGroundSegments,
  simplifyTrackSegmentRDP,
  type GarminTrack,
  type GarminTrackPoint,
} from './gpxParser';

export interface RoadEnhanceOptions {
  /** Max distance (meters) from a road for a GPS point to be considered on-road. Default 500m */
  maxRoadSnapMeters?: number;
  /** Max chord distance (km) to attempt road-route reconstruction between sparse points. Default 30km */
  maxChordKm?: number;
  /** Max gap (km) between consecutive ground points before splitting into separate segments. Default 25km */
  maxGroundGapKm?: number;
  /** Optional OSRM base URL */
  osrmBaseUrl?: string;
  /** Optional progress callback */
  onProgress?: (msg: string, done: number, total: number) => void;
}

const DEFAULT_OSRM_BASE = 'https://router.project-osrm.org';

/**
 * Checks whether a batch of consecutive points (2..20) all lie on/near an OSM road
 * and returns the snapped road geometry if valid; returns null for off-road/mixed batches.
 */
async function snapBatchToRoad(
  pts: GarminTrackPoint[],
  maxRoadSnapMeters: number,
  osrmBaseUrl: string
): Promise<GarminTrackPoint[] | null> {
  if (pts.length < 2) return null;
  let chordSumKm = 0;
  for (let i = 1; i < pts.length; i++) {
    chordSumKm += haversineKm(pts[i - 1].lat, pts[i - 1].lon, pts[i].lat, pts[i].lon);
  }
  if (chordSumKm < 0.05) return null;

  const coordStr = pts.map((p) => `${p.lon},${p.lat}`).join(';');
  const url = `${osrmBaseUrl}/route/v1/driving/${coordStr}?overview=full&geometries=geojson`;
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const data = await res.json();
    if (data.code !== 'Ok' || !Array.isArray(data.routes) || data.routes.length === 0) {
      return null;
    }

    const waypoints = Array.isArray(data.waypoints) ? data.waypoints : [];
    if (waypoints.length < pts.length) return null;
    for (const wp of waypoints) {
      if (Number(wp?.distance ?? Infinity) > maxRoadSnapMeters) {
        return null;
      }
    }

    const route = data.routes[0];
    const routeKm = Number(route.distance || 0) / 1000;
    if (routeKm > chordSumKm * 1.65 + 0.6) {
      return null;
    }

    const coords: number[][] = route?.geometry?.coordinates || [];
    if (coords.length < 2) return null;

    return coords.map(([lon, lat], idx) => {
      const pt: GarminTrackPoint = {
        lat: Math.round(lat * 1e6) / 1e6,
        lon: Math.round(lon * 1e6) / 1e6,
      };
      if (idx === 0 && pts[0].time) pt.time = pts[0].time;
      if (idx === coords.length - 1 && pts[pts.length - 1].time) pt.time = pts[pts.length - 1].time;
      return pt;
    });
  } catch {
    return null;
  }
}

/**
 * Enhances track accuracy for a GarminTrack without deleting any track segments:
 * 1. Preserves all ground segments (splitting only on >25 km jumps).
 * 2. Snaps road-bound chords/batches (like M-36) onto OpenStreetMap roads via OSRM.
 * 3. Keeps off-road desert segments completely intact.
 */
export async function enhanceGarminTrackAccuracy(
  track: GarminTrack,
  options: RoadEnhanceOptions = {}
): Promise<GarminTrack> {
  const maxRoadSnapMeters = options.maxRoadSnapMeters ?? 500;
  const maxChordKm = options.maxChordKm ?? 30;
  const maxGroundGapKm = options.maxGroundGapKm ?? 25;
  const osrmBaseUrl = options.osrmBaseUrl ?? DEFAULT_OSRM_BASE;

  const baseSegments =
    track.segments && track.segments.length > 0
      ? track.segments.flatMap((s) => splitGroundSegments(s, maxGroundGapKm))
      : splitGroundSegments(track.points || [], maxGroundGapKm);

  const enhancedSegments: GarminTrackPoint[][] = [];
  let snappedCount = 0;

  const totalSteps = baseSegments.reduce((sum, seg) => sum + Math.max(1, seg.length - 1), 0);
  let completedSteps = 0;

  for (const seg of baseSegments) {
    if (seg.length < 2) {
      enhancedSegments.push(seg);
      continue;
    }

    const built: GarminTrackPoint[] = [seg[0]];
    let i = 0;

    while (i < seg.length - 1) {
      // Try batching up to 12 consecutive points first when chords are <= maxChordKm
      const batchEnd = Math.min(seg.length - 1, i + 12);
      const batchSlice = seg.slice(i, batchEnd + 1);
      const batchAllValidDist = batchSlice.every(
        (pt, idx) =>
          idx === 0 || haversineKm(batchSlice[idx - 1].lat, batchSlice[idx - 1].lon, pt.lat, pt.lon) <= maxChordKm
      );

      if (batchSlice.length >= 3 && batchAllValidDist) {
        const snappedBatch = await snapBatchToRoad(batchSlice, maxRoadSnapMeters, osrmBaseUrl);
        if (snappedBatch && snappedBatch.length >= 2) {
          built.push(...snappedBatch.slice(1));
          snappedCount++;
          completedSteps += batchEnd - i;
          i = batchEnd;
          options.onProgress?.(`Enhancing road accuracy (${completedSteps}/${totalSteps})...`, completedSteps, totalSteps);
          continue;
        }
      }

      // Pairwise fallback (handles transitions between highway M-36 and off-road desert)
      const prev = seg[i];
      const curr = seg[i + 1];
      const distKm = haversineKm(prev.lat, prev.lon, curr.lat, curr.lon);
      if (distKm >= 0.12 && distKm <= maxChordKm) {
        const roadPts = await snapBatchToRoad([prev, curr], maxRoadSnapMeters, osrmBaseUrl);
        if (roadPts && roadPts.length >= 2) {
          built.push(...roadPts.slice(1));
          snappedCount++;
        } else {
          built.push(curr);
        }
      } else {
        built.push(curr);
      }

      i++;
      completedSteps++;
      if (completedSteps % 10 === 0 || completedSteps === totalSteps) {
        options.onProgress?.(
          `Enhancing road accuracy (${completedSteps}/${totalSteps})...`,
          completedSteps,
          totalSteps
        );
      }
    }

    enhancedSegments.push(simplifyTrackSegmentRDP(built, 0.00008));
  }

  let distanceKm = 0;
  for (const seg of enhancedSegments) {
    for (let i = 1; i < seg.length; i++) {
      distanceKm += haversineKm(seg[i - 1].lat, seg[i - 1].lon, seg[i].lat, seg[i].lon);
    }
  }

  const allPoints = enhancedSegments.flat();
  const segmentLengths = enhancedSegments.map((s) => s.length);
  return {
    ...track,
    points: allPoints,
    segments: enhancedSegments,
    segmentLengths,
    pointCount: allPoints.length,
    distanceKm: Math.round(distanceKm * 100) / 100,
    roadEnhancedAt: new Date().toISOString(),
    roadSnappedSegments: snappedCount,
  };
}
