import { describe, it, expect, vi, afterEach } from 'vitest';
import { enhanceGarminTrackAccuracy } from './trackAccuracyEnhancer';
import { reconstructTrackSegments, type GarminTrack } from './gpxParser';

describe('Track Accuracy Enhancer & Segment Reconstruction', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('snaps sparse road chords (e.g. M-36) to OSRM road geometry while preserving off-road tracks', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: any) => {
      const url = String(input);
      // M-36 coordinates: close to road (distance 2m), returns curved 4-point geometry
      if (url.includes('75.12536,44.3771')) {
        return new Response(
          JSON.stringify({
            code: 'Ok',
            waypoints: [{ distance: 2.6 }, { distance: 1.5 }],
            routes: [
              {
                distance: 19780,
                geometry: {
                  coordinates: [
                    [75.12536, 44.3771],
                    [75.205, 44.365],
                    [75.285, 44.35],
                    [75.36586, 44.33365],
                  ],
                },
              },
            ],
          }),
          { status: 200 }
        );
      }
      // Off-road desert coordinates: >250m from any road (distance 1200m) -> must NOT snap
      return new Response(
        JSON.stringify({
          code: 'Ok',
          waypoints: [{ distance: 1200 }, { distance: 1500 }],
          routes: [{ distance: 5000, geometry: { coordinates: [[67.8, 47.1], [67.85, 47.15]] } }],
        }),
        { status: 200 }
      );
    });

    const track: GarminTrack = {
      id: 'gpx-test',
      name: 'M36 + Desert',
      fileName: 'test.gpx',
      uploadedAt: '2026-11-29T00:00:00Z',
      color: '#f97316',
      pointCount: 4,
      waypointCount: 0,
      distanceKm: 25,
      segments: [
        // Road segment on M-36
        [
          { lat: 44.3771, lon: 75.12536 },
          { lat: 44.33365, lon: 75.36586 },
        ],
        // Off-road desert segment
        [
          { lat: 47.1, lon: 67.8 },
          { lat: 47.13, lon: 67.82 },
        ],
      ],
      points: [],
      waypoints: [],
    };
    track.points = track.segments!.flat();

    const enhanced = await enhanceGarminTrackAccuracy(track);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(enhanced.roadSnappedSegments).toBe(1);
    expect(enhanced.segments?.[0].length).toBeGreaterThan(2); // M-36 reconstructed with curve points
    expect(enhanced.segments?.[1]).toHaveLength(2); // Off-road desert segment untouched
  });

  it('reconstructs segments from segmentLengths without nested arrays', () => {
    const track: GarminTrack = {
      id: 'gpx-chunked',
      name: 'Chunked',
      fileName: 'chunked.gpx',
      uploadedAt: '2026-11-29T00:00:00Z',
      color: '#f97316',
      pointCount: 4,
      waypointCount: 0,
      distanceKm: 2,
      points: [
        { lat: 44.37, lon: 75.12 },
        { lat: 44.38, lon: 75.13 },
        { lat: 47.1, lon: 67.8 },
        { lat: 47.11, lon: 67.81 },
      ],
      segmentLengths: [2, 2],
      waypoints: [],
    };
    const segs = reconstructTrackSegments(track);
    expect(segs).toHaveLength(2);
    expect(segs[0]).toHaveLength(2);
    expect(segs[1]).toHaveLength(2);
  });
});
