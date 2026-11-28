import { describe, it, expect } from 'vitest';
import { parseGpxText } from './gpxParser';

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
});
