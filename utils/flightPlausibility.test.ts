import { describe, it, expect } from 'vitest';
import {
  isPlausibleFlightMovement,
  maxPlausibleDistanceKm,
  filterPlausibleFixesByPtt,
  type PlausibleAnchor,
} from './formatting';

describe('Flight plausibility & outlier rejection', () => {
  it('computes reasonable max distances for short and 1-day intervals', () => {
    expect(maxPlausibleDistanceKm(1)).toBeCloseTo(135, 1);
    expect(maxPlausibleDistanceKm(12)).toBeCloseTo(1455, 1);
    expect(maxPlausibleDistanceKm(24)).toBeCloseTo(2055, 1);
  });

  it('rejects PTT 244292 Amazon outlier (-1.91030, -69.35580) vs Kazakhstan (45.4616, 65.23325)', () => {
    const tAnchor = Date.parse('2026-11-01T05:05:00.000Z');
    const tBad = Date.parse('2026-11-02T05:05:00.000Z');
    // ~13,400 km in 1 day -> impossible
    expect(isPlausibleFlightMovement(45.4616, 65.23325, tAnchor, -1.9103, -69.3558, tBad)).toBe(false);
  });

  it('allows normal Houbara migration and short-interval Doppler jitter', () => {
    const t0 = Date.parse('2026-11-01T05:00:00.000Z');
    // 10 km jitter in 1 minute
    expect(isPlausibleFlightMovement(45.46, 65.23, t0, 45.55, 65.23, t0 + 60_000)).toBe(true);
    // ~500 km migration in 24 hours
    expect(isPlausibleFlightMovement(45.46, 65.23, t0, 41.0, 65.23, t0 + 24 * 3600_000)).toBe(true);
  });

  it('filters out outlier against existing Firestore transmitter anchor', () => {
    const anchors = new Map<string, PlausibleAnchor>([
      ['244292', { lat: 45.4616, lon: 65.23325, timeMs: Date.parse('2026-11-01T20:00:00.000Z') }],
    ]);
    const fixes = [
      { pttId: '244292', lat: -1.9103, lon: -69.3558, ts: Date.parse('2026-11-02T05:05:00.000Z') },
      { pttId: '244292', lat: 45.46178, lon: 65.23315, ts: Date.parse('2026-11-02T09:44:46.457Z') },
    ];
    const { accepted, rejected } = filterPlausibleFixesByPtt(
      fixes,
      (f) => f.pttId,
      (f) => f.lat,
      (f) => f.lon,
      (f) => f.ts,
      anchors
    );
    expect(accepted).toHaveLength(1);
    expect(accepted[0].lat).toBeCloseTo(45.46178, 4);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toBe('SPEED_OUTLIER');
  });

  it('drops an unanchored leading outlier when subsequent fixes agree', () => {
    const fixes = [
      { pttId: '244292', lat: -1.9103, lon: -69.3558, ts: Date.parse('2026-11-02T05:05:00.000Z') },
      { pttId: '244292', lat: 45.4616, lon: 65.23325, ts: Date.parse('2026-11-02T09:18:46.609Z') },
      { pttId: '244292', lat: 45.46178, lon: 65.23315, ts: Date.parse('2026-11-02T09:44:46.457Z') },
    ];
    const { accepted, rejected } = filterPlausibleFixesByPtt(
      fixes,
      (f) => f.pttId,
      (f) => f.lat,
      (f) => f.lon,
      (f) => f.ts
    );
    expect(accepted).toHaveLength(2);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].item.lat).toBeCloseTo(-1.9103, 4);
  });
});
