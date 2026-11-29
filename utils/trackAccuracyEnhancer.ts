import { haversineKm } from './formatting';
import {
  splitGroundSegments,
  simplifyTrackSegmentRDP,
  type GarminTrack,
  type GarminTrackPoint,
} from './gpxParser';

export interface RoadEnhanceOptions {
  /** Max distance (meters) from a road for a GPS point to be considered on-road. Default 250m */
  maxRoadSnapMeters?: number;
  /** Max chord distance (km) to attempt road-route reconstruction between sparse points. Default 25km */
  maxChordKm?: number;
  /** Max gap (km) between consecutive ground points before splitting into separate segments. Default 20km */
  maxGroundGapKm?: number;
  /** Optional OSRM base URL */
  osrmBaseUrl?: string;
  /** Optional progress callback */
  onProgress?: (msg: string, done: number, total: number) => void;
}

const DEFAULT_OSRM_BASE = 'https://router.project-osrm.org';

/**
 * Checks whether a coordinate pair snaps onto a road via OSRM route/v1/driving
 * and returns the reconstructed road geometry if both endpoints are within `maxRoadSnapMeters`
 * and the road distance is plausible relative to the straight-line chord.
 */
async function snapChordToRoad(
  a: GarminTrackPoint,
  b: GarminTrackPoint,
  maxRoadSnapMeters: number,
  osrmBaseUrl: string
): Promise<GarminTrackPoint[] | null> {
  const chordKm = haversineKm(a.lat, a.lon, b.lat, b.lon);
  if (chordKm < 0.05) return null;

  const url = `${osrmBaseUrl}/route/v1/driving/${a.lon},${a.lat};${b.lon},${b.lat}?overview=full&geometries=geojson`;
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const data = await res.json();
    if (data.code !== 'Ok' || !Array.isArray(data.routes) || data.routes.length === 0) {
      return null;
    }

    const waypoints = Array.isArray(data.waypoints) ? data.waypoints : [];
    if (waypoints.length >= 2) {
      const d0 = Number(waypoints[0]?.distance ?? Infinity);
      const d1 = Number(waypoints[1]?.distance ?? Infinity);
      // Guard against falsely pulling off-road desert points onto distant highways
      if (d0 > maxRoadSnapMeters || d1 > maxRoadSnapMeters) {
        return null;
      }
    }

    const route = data.routes[0];
    const routeKm = Number(route.distance || 0) / 1000;
    // If road route detours way farther than the straight chord, it's off-road or wrong road
    if (routeKm > chordKm * 1.65 + 0.6) {
      return null;
    }

    const coords: number[][] = route?.geometry?.coordinates || [];
    if (coords.length < 2) return null;

    return coords.map(([lon, lat], idx) => {
      const pt: GarminTrackPoint = {
        lat: Math.round(lat * 1e6) / 1e6,
        lon: Math.round(lon * 1e6) / 1e6,
      };
      if (idx === 0 && a.time) pt.time = a.time;
      if (idx === coords.length - 1 && b.time) pt.time = b.time;
      return pt;
    });
  } catch {
    return null;
  }
}

/**
 * Enhances a dense road-adjacent sequence of points via OSRM map-matching (`match/v1/driving`).
 */
async function matchSegmentBatch(
  pts: GarminTrackPoint[],
  maxRoadSnapMeters: number,
  osrmBaseUrl: string
): Promise<GarminTrackPoint[] | null> {
  if (pts.length < 2 || pts.length > 80) return null;
  const coordsParam = pts.map((p) => `${p.lon},${p.lat}`).join(';');
  const radiuses = pts.map(() => String(Math.min(200, maxRoadSnapMeters))).join(';');
  const url = `${osrmBaseUrl}/match/v1/driving/${coordsParam}?overview=full&geometries=geojson&gaps=split&tidy=true&radiuses=${radiuses}`;
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const data = await res.json();
    if (data.code !== 'Ok' || !Array.isArray(data.matchings) || data.matchings.length === 0) {
      return null;
    }
    const merged: GarminTrackPoint[] = [];
    for (const m of data.matchings) {
      const coords: number[][] = m?.geometry?.coordinates || [];
      for (const [lon, lat] of coords) {
        merged.push({
          lat: Math.round(lat * 1e6) / 1e6,
          lon: Math.round(lon * 1e6) / 1e6,
        });
      }
    }
    return merged.length >= 2 ? merged : null;
  } catch {
    return null;
  }
}

/**
 * Enhances track accuracy for a GarminTrack by:
 * 1. Splitting into clean ground segments (removing cross-country & >20km jumps)
 * 2. Reconstructing road curves (such as highway M-36) between sparse points using OSRM
 *    while leaving off-road desert segments untouched.
 * 3. Preserving full curve shape with ~10m RDP simplification.
 */
export async function enhanceGarminTrackAccuracy(
  track: GarminTrack,
  options: RoadEnhanceOptions = {}
): Promise<GarminTrack> {
  const maxRoadSnapMeters = options.maxRoadSnapMeters ?? 250;
  const maxChordKm = options.maxChordKm ?? 25;
  const maxGroundGapKm = options.maxGroundGapKm ?? 20;
  const osrmBaseUrl = options.osrmBaseUrl ?? DEFAULT_OSRM_BASE;

  const baseSegments =
    track.segments && track.segments.length > 0
      ? track.segments.flatMap((s) => splitGroundSegments(s, maxGroundGapKm))
      : splitGroundSegments(track.points || [], maxGroundGapKm);

  const enhancedSegments: GarminTrackPoint[][] = [];
  let snappedCount = 0;

  // Count total chords/segments for progress reporting
  const totalSteps = baseSegments.reduce((sum, seg) => sum + Math.max(1, seg.length - 1), 0);
  let completedSteps = 0;

  for (const seg of baseSegments) {
    if (seg.length < 2) {
      enhancedSegments.push(seg);
      continue;
    }

    // Check if segment has sparse chords (> 0.25 km) that cut across road bends
    const hasSparseChords = seg.some(
      (pt, idx) => idx > 0 && haversineKm(seg[idx - 1].lat, seg[idx - 1].lon, pt.lat, pt.lon) > 0.25
    );

    if (!hasSparseChords && seg.length <= 80) {
      const matched = await matchSegmentBatch(seg, maxRoadSnapMeters, osrmBaseUrl);
      if (matched) {
        enhancedSegments.push(simplifyTrackSegmentRDP(matched, 0.00008));
        snappedCount++;
        completedSteps += seg.length - 1;
        options.onProgress?.(`Snapped dense segment to road`, completedSteps, totalSteps);
        continue;
      }
    }

    // Step through consecutive pairs and snap road-bound chords (0.15 km .. maxChordKm)
    const built: GarminTrackPoint[] = [seg[0]];
    for (let i = 1; i < seg.length; i++) {
      const prev = seg[i - 1];
      const curr = seg[i];
      const distKm = haversineKm(prev.lat, prev.lon, curr.lat, curr.lon);

      if (distKm >= 0.15 && distKm <= maxChordKm) {
        const roadPts = await snapChordToRoad(prev, curr, maxRoadSnapMeters, osrmBaseUrl);
        if (roadPts && roadPts.length >= 2) {
          built.push(...roadPts.slice(1));
          snappedCount++;
        } else {
          built.push(curr);
        }
      } else {
        built.push(curr);
      }

      completedSteps++;
      if (completedSteps % 10 === 0 || completedSteps === totalSteps) {
        options.onProgress?.(
          `Enhancing track accuracy (${completedSteps}/${totalSteps})...`,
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
  return {
    ...track,
    points: allPoints,
    segments: enhancedSegments,
    pointCount: allPoints.length,
    distanceKm: Math.round(distanceKm * 100) / 100,
    roadEnhancedAt: new Date().toISOString(),
    roadSnappedSegments: snappedCount,
  };
}
