import { describe, it, expect } from 'vitest';
import { parseGpxText, splitGroundSegments } from './gpxParser';

const SAMPLE_GPX = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Garmin GPSMAP 66i" xmlns="http://www.topografix.com/GPX/1/1">
  <wpt lat="47.14376" lon="67.81060">
    <ele>350</ele>
    <name>Base Camp</name>
    <desc>Field camp start</desc>
  </wpt>
  <trk>
    <name>Zhezkazgan Patrol</name>
    <trkseg>
      <trkpt lat="47.14376" lon="67.81060">
        <ele>350</ele>
        <time>2026-11-28T06:00:00Z</time>
      </trkpt>
      <trkpt lat="47.15276" lon="67.81060">
        <ele>355</ele>
        <time>2026-11-28T06:15:00Z</time>
      </trkpt>
    </trkseg>
  </trk>
</gpx>`;

describe('parseGpxText', () => {
  it('parses Garmin GPX track points, waypoints, distance, and times', () => {
    const track = parseGpxText(SAMPLE_GPX, 'patrol.gpx');
    expect(track.name).toBe('Zhezkazgan Patrol');
    expect(track.pointCount).toBe(2);
    expect(track.waypointCount).toBe(1);
    expect(track.distanceKm).toBeGreaterThan(0.9);
    expect(track.distanceKm).toBeLessThan(1.1);
    expect(track.startTime).toBe('2026-11-28T06:00:00Z');
    expect(track.endTime).toBe('2026-11-28T06:15:00Z');
    expect(track.waypoints[0].name).toBe('Base Camp');
  });

  it('rejects empty or invalid GPX without coordinates', () => {
    expect(() => parseGpxText('<gpx version="1.1"></gpx>', 'empty.gpx')).toThrow();
  });

  it('splits cross-country flight jumps (>20 km) into separate ground segments', () => {
    const segs = splitGroundSegments([
      { lat: 26.22, lon: 50.58 }, // Bahrain
      { lat: 26.23, lon: 50.59 }, // ~1.5 km ground
      { lat: 43.23, lon: 76.89 }, // Almaty (flight jump ~3,000 km)
      { lat: 43.24, lon: 76.90 }, // ~1.4 km ground
    ]);
    expect(segs).toHaveLength(2);
    expect(segs[0]).toHaveLength(2);
    expect(segs[1]).toHaveLength(2);
  });
});
