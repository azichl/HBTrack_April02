#!/usr/bin/env node
/**
 * Standalone script to enhance Garmin GPX track accuracy by snapping road-bound
 * segments (like highway M-36) onto OpenStreetMap roads via OSRM while preserving
 * off-road desert tracks.
 *
 * Usage:
 *   1. Enhance all `garmin_tracks` stored in Firestore:
 *      node scripts/enhance_garmin_tracks.mjs
 *
 *   2. Enhance a local GPX file and output `<name>_enhanced.gpx`:
 *      node scripts/enhance_garmin_tracks.mjs path/to/track.gpx
 */

import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const OSRM_BASE = process.env.OSRM_BASE_URL || 'https://router.project-osrm.org';
const MAX_ROAD_SNAP_METERS = 500;
const MAX_CHORD_KM = 30;
const MAX_GROUND_GAP_KM = 25;
const CHUNK_SIZE = 4500;

function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function perpendicularDegDist(pt, a, b) {
  const dx = b.lon - a.lon;
  const dy = b.lat - a.lat;
  if (dx === 0 && dy === 0) return Math.hypot(pt.lon - a.lon, pt.lat - a.lat);
  return Math.abs(dy * pt.lon - dx * pt.lat + b.lon * a.lat - b.lat * a.lon) / Math.hypot(dx, dy);
}

function simplifyRDP(points, epsilonDeg = 0.00008) {
  if (points.length <= 2) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  while (stack.length > 0) {
    const [start, end] = stack.pop();
    if (end - start <= 1) continue;
    let maxDist = 0;
    let idx = start;
    for (let i = start + 1; i < end; i++) {
      const d = perpendicularDegDist(points[i], points[start], points[end]);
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
  return points.filter((_, i) => keep[i] === 1);
}

function splitGroundSegments(points, maxGapKm = MAX_GROUND_GAP_KM) {
  if (!points || points.length === 0) return [];
  const segs = [];
  let cur = [points[0]];
  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1];
    const curr = points[i];
    if (haversineKm(prev.lat, prev.lon, curr.lat, curr.lon) > maxGapKm) {
      segs.push(cur);
      cur = [curr];
    } else {
      cur.push(curr);
    }
  }
  if (cur.length > 0) segs.push(cur);
  return segs;
}

async function snapChordToRoad(a, b) {
  const chordKm = haversineKm(a.lat, a.lon, b.lat, b.lon);
  if (chordKm < 0.15 || chordKm > MAX_CHORD_KM) return null;
  const url = `${OSRM_BASE}/route/v1/driving/${a.lon},${a.lat};${b.lon},${b.lat}?overview=full&geometries=geojson`;
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const data = await res.json();
    if (data.code !== 'Ok' || !data.routes?.length) return null;
    const wps = data.waypoints || [];
    if (wps.length >= 2 && (wps[0].distance > MAX_ROAD_SNAP_METERS || wps[1].distance > MAX_ROAD_SNAP_METERS)) {
      return null;
    }
    const route = data.routes[0];
    if (route.distance / 1000 > chordKm * 1.65 + 0.6) return null;
    const coords = route.geometry?.coordinates || [];
    if (coords.length < 2) return null;
    return coords.map(([lon, lat], idx) => ({
      lat: Math.round(lat * 1e6) / 1e6,
      lon: Math.round(lon * 1e6) / 1e6,
      ...(idx === 0 && a.time ? { time: a.time } : {}),
      ...(idx === coords.length - 1 && b.time ? { time: b.time } : {}),
    }));
  } catch {
    return null;
  }
}

async function enhancePoints(rawPoints) {
  const baseSegments = splitGroundSegments(rawPoints);
  const enhancedSegments = [];
  let snappedCount = 0;

  for (const seg of baseSegments) {
    if (seg.length < 2) {
      enhancedSegments.push(seg);
      continue;
    }
    const built = [seg[0]];
    for (let i = 1; i < seg.length; i++) {
      const prev = seg[i - 1];
      const curr = seg[i];
      const roadPts = await snapChordToRoad(prev, curr);
      if (roadPts && roadPts.length >= 2) {
        built.push(...roadPts.slice(1));
        snappedCount++;
      } else {
        built.push(curr);
      }
    }
    enhancedSegments.push(simplifyRDP(built, 0.00008));
  }

  let distanceKm = 0;
  for (const seg of enhancedSegments) {
    for (let i = 1; i < seg.length; i++) {
      distanceKm += haversineKm(seg[i - 1].lat, seg[i - 1].lon, seg[i].lat, seg[i].lon);
    }
  }

  return {
    segments: enhancedSegments,
    segmentLengths: enhancedSegments.map((s) => s.length),
    points: enhancedSegments.flat(),
    distanceKm: Math.round(distanceKm * 100) / 100,
    snappedCount,
  };
}

async function runOnLocalGpx(filePath) {
  const xml = fs.readFileSync(filePath, 'utf8');
  const matches = [...xml.matchAll(/<(?:trkpt|rtept)\s+[^>]*lat="([-\d.]+)"\s+lon="([-\d.]+)"/g)];
  const rawPoints = matches.map((m) => ({ lat: parseFloat(m[1]), lon: parseFloat(m[2]) }));
  console.log(`Loaded ${rawPoints.length} points from ${filePath}`);
  const result = await enhancePoints(rawPoints);
  console.log(`Snapped ${result.snappedCount} road segment(s). Output: ${result.points.length} pts, ${result.distanceKm} km.`);

  const outPath = filePath.replace(/\.gpx$/i, '_enhanced.gpx');
  const gpxLines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<gpx version="1.1" creator="HBTrack Track Accuracy Enhancer" xmlns="http://www.topografix.com/GPX/1/1">',
    '  <trk><name>Enhanced Track</name>',
    ...result.segments.map(
      (seg) =>
        '    <trkseg>\n' +
        seg.map((p) => `      <trkpt lat="${p.lat.toFixed(6)}" lon="${p.lon.toFixed(6)}"/>`).join('\n') +
        '\n    </trkseg>'
    ),
    '  </trk>',
    '</gpx>',
  ];
  fs.writeFileSync(outPath, gpxLines.join('\n'), 'utf8');
  console.log(`Saved enhanced GPX to ${outPath}`);
}

async function runOnFirestore() {
  const admin = require('firebase-admin');
  const saPath = path.resolve(process.cwd(), 'serviceAccountKey.json');
  if (fs.existsSync(saPath)) {
    admin.initializeApp({ credential: admin.credential.cert(require(saPath)) });
  } else {
    admin.initializeApp();
  }
  const db = admin.firestore();
  const snap = await db.collection('garmin_tracks').get();
  console.log(`Found ${snap.size} track(s) in Firestore garmin_tracks.`);

  for (const docSnap of snap.docs) {
    const data = docSnap.data();
    let pts = data.points || [];
    if (data.chunkCount > 0 && pts.length === 0) {
      const chunks = await docSnap.ref.collection('chunks').get();
      pts = chunks.docs
        .map((c) => ({ idx: Number(c.id), pts: c.data().points || [] }))
        .sort((a, b) => a.idx - b.idx)
        .flatMap((c) => c.pts);
    }
    console.log(`Enhancing "${data.name || docSnap.id}" (${pts.length} points)...`);
    const enhanced = await enhancePoints(pts);

    const oldChunks = await docSnap.ref.collection('chunks').get();
    if (!oldChunks.empty) {
      const delBatch = db.batch();
      oldChunks.docs.forEach((c) => delBatch.delete(c.ref));
      await delBatch.commit();
    }

    const meta = {
      pointCount: enhanced.points.length,
      distanceKm: enhanced.distanceKm,
      segmentLengths: enhanced.segmentLengths,
      roadEnhancedAt: new Date().toISOString(),
      roadSnappedSegments: enhanced.snappedCount,
    };

    if (enhanced.points.length <= CHUNK_SIZE) {
      await docSnap.ref.set({ ...meta, points: enhanced.points, chunkCount: 0 }, { merge: true });
    } else {
      const chunkCount = Math.ceil(enhanced.points.length / CHUNK_SIZE);
      await docSnap.ref.set({ ...meta, points: [], chunkCount }, { merge: true });
      for (let i = 0; i < chunkCount; i++) {
        await docSnap.ref
          .collection('chunks')
          .doc(String(i).padStart(4, '0'))
          .set({ points: enhanced.points.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE) });
      }
    }
    console.log(`Updated ${docSnap.id}: ${enhanced.snappedCount} road segments snapped, ${enhanced.points.length} pts.`);
  }
}

const arg = process.argv[2];
if (arg) {
  runOnLocalGpx(arg).catch((err) => {
    console.error(err);
    process.exit(1);
  });
} else {
  runOnFirestore().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
