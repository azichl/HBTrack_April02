import { describe, it, expect } from 'vitest';
import {
  parseRawGpxXml,
  processGarminGpxFiles,
  buildGarminGpxXml,
  simplifyRDP,
  sanitizeGpxName,
  type GarminStudioSettings,
} from './garminGpxStudio';

const DEFAULT_SETTINGS: GarminStudioSettings = {
  exportMode: 'split',
  filenamePrefix: 'DriveSmart76_',
  maxPointsPerRoute: 28,
  deduplicate: true,
  shapingPoints: true,
  calculationMode: 'Direct',
  maxRoutesPerFile: 20,
};

describe('Garmin DriveSmart 76 GPX Studio', () => {
  it('sanitizes punctuation-only and empty names while preserving Arabic/Cyrillic', () => {
    expect(sanitizeGpxName('.', 'WPT', 1)).toBe('WPT_001');
    expect(sanitizeGpxName(' : ', 'WPT', 2)).toBe('WPT_002');
    expect(sanitizeGpxName('مخيم جيزقازغان', 'WPT', 3)).toBe('مخيم جيزقازغان');
  });

  it('simplifies long tracks with RDP to <= 28 points keeping exact start and end', () => {
    const pts = Array.from({ length: 120 }, (_, i) => ({
      lat: 47.0 + i * 0.01 + Math.sin(i / 5) * 0.02,
      lon: 67.0 + i * 0.01,
    }));
    const simplified = simplifyRDP(pts, 28);
    expect(simplified.length).toBeLessThanOrEqual(28);
    expect(simplified[0]).toEqual(pts[0]);
    expect(simplified[simplified.length - 1]).toEqual(pts[pts.length - 1]);
  });

  it('splits by Qatar, Algeria, Kazakhstan, deduplicates 10m waypoints & paired tracks, and emits gpxx shaping points', () => {
    const gpxXml = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" xmlns="http://www.topografix.com/GPX/1/1" xmlns:gpxx="http://www.garmin.com/xmlschemas/GpxExtensions/v3">
  <wpt lat="25.2854" lon="51.5310">
    <name>.</name>
    <extensions><gpxx:WaypointExtension><gpxx:Categories><gpxx:Category>Camp</gpxx:Category></gpxx:Categories></gpxx:WaypointExtension></extensions>
  </wpt>
  <wpt lat="25.28541" lon="51.53101">
    <name>Duplicate within 10m</name>
  </wpt>
  <wpt lat="33.8000" lon="2.8800">
    <name>مخيم الجزائر</name>
  </wpt>
  <trk>
    <name>Patrol_KZ</name>
    <trkseg>
      <trkpt lat="47.14" lon="67.81"/>
      <trkpt lat="47.15" lon="67.82"/>
      <trkpt lat="47.16" lon="67.83"/>
    </trkseg>
  </trk>
  <rte>
    <name>Patrol_KZ (Route)</name>
    <rtept lat="47.14" lon="67.81"/>
    <rtept lat="47.15" lon="67.82"/>
    <rtept lat="47.16" lon="67.83"/>
  </rte>
</gpx>`;

    const parsed = parseRawGpxXml(gpxXml, 'mixed.gpx');
    const result = processGarminGpxFiles([parsed], DEFAULT_SETTINGS);

    const keys = result.regions.map((r) => r.regionKey);
    expect(keys).toEqual(['Qatar', 'Algeria', 'Kazakhstan']);

    const qatar = result.regions.find((r) => r.regionKey === 'Qatar')!;
    expect(qatar.defaultFilename).toBe('DriveSmart76_Qatar.gpx');
    expect(qatar.waypoints).toHaveLength(1);
    expect(qatar.waypoints[0].name).toBe('WPT_001');
    expect(qatar.duplicatesRemoved).toBe(1);

    const kz = result.regions.find((r) => r.regionKey === 'Kazakhstan')!;
    expect(kz.routes).toHaveLength(1);
    expect(kz.routes[0].name).toBe('Patrol_KZ (Route)');

    const kzXml = buildGarminGpxXml(kz, true, 'Direct');
    expect(kzXml).toContain('creator="Garmin Desktop App"');
    expect(kzXml).toContain('xmlns:trp="http://www.garmin.com/xmlschemas/TripExtensions/v1"');
    expect(kzXml).toContain('<gpxx:RouteExtension>');
    expect(kzXml).toContain('<trp:ViaPoint>');
    expect(kzXml).toContain('<trp:CalculationMode>Direct</trp:CalculationMode>');
    expect(kzXml).toContain('<trp:ShapingPoint />');
    expect(kzXml).toContain('<gpxx:RoutePointExtension>');

    const kzOnRoadXml = buildGarminGpxXml(kz, true, 'FasterTime');
    expect(kzOnRoadXml).toContain('<trp:CalculationMode>FasterTime</trp:CalculationMode>');

    const qatarXml = buildGarminGpxXml(qatar, true, 'Direct');
    expect(qatarXml).toContain('<gpxx:Category>Camp</gpxx:Category>');
  });

  it('caps each exported file at 20 routes max and numbers overflow parts', () => {
    const routes = Array.from({ length: 45 }, (_, i) => ({
      name: `Route_${i + 1}`,
      points: [
        { lat: 28.0 + i * 0.01, lon: 2.0 },
        { lat: 28.05 + i * 0.01, lon: 2.05 },
      ],
    }));
    const result = processGarminGpxFiles(
      [{ id: 'f1', fileName: 'algeria.gpx', tracks: [], routes, waypoints: [] }],
      DEFAULT_SETTINGS
    );
    expect(result.regions).toHaveLength(3);
    expect(result.regions.map((r) => r.defaultFilename)).toEqual([
      'DriveSmart76_Algeria_Part1.gpx',
      'DriveSmart76_Algeria_Part2.gpx',
      'DriveSmart76_Algeria_Part3.gpx',
    ]);
    expect(result.regions[0].routes).toHaveLength(20);
    expect(result.regions[1].routes).toHaveLength(20);
    expect(result.regions[2].routes).toHaveLength(5);
  });
});
