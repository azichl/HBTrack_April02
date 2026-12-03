import { describe, it, expect } from 'vitest';
import {
  DEFAULT_WEATHER_LAYER_OPACITY,
  WEATHER_OPACITY_PRESETS,
  clampWeatherOpacity,
  computeWeatherTileLayerOpacities,
} from '../src/utils/weatherLayerOpacity';

function effectiveAlpha(tileAlpha: number, opacityPercent: number): number {
  const { base, boost1, boost2 } = computeWeatherTileLayerOpacities(opacityPercent);
  const remain = (1 - tileAlpha * base) * (1 - tileAlpha * boost1) * (1 - tileAlpha * boost2);
  return 1 - remain;
}

describe('weatherLayerOpacity', () => {
  it('sets 50% as the baseline default', () => {
    expect(DEFAULT_WEATHER_LAYER_OPACITY).toBe(50);
    expect(WEATHER_OPACITY_PRESETS).toEqual([0, 25, 50, 75, 100]);
  });

  it('clamps and rounds opacity values safely', () => {
    expect(clampWeatherOpacity(-20)).toBe(0);
    expect(clampWeatherOpacity(150)).toBe(100);
    expect(clampWeatherOpacity(49.6)).toBe(50);
    expect(clampWeatherOpacity(Number.NaN)).toBe(50);
    expect(clampWeatherOpacity(Number.POSITIVE_INFINITY)).toBe(50);
  });

  it('maps 50% to a single full-opacity base layer (matching original baseline)', () => {
    expect(computeWeatherTileLayerOpacities(50)).toEqual({
      base: 1,
      boost1: 0,
      boost2: 0,
    });
  });

  it('fades base layer linearly from 0% to 50%', () => {
    expect(computeWeatherTileLayerOpacities(0)).toEqual({ base: 0, boost1: 0, boost2: 0 });
    expect(computeWeatherTileLayerOpacities(25)).toEqual({ base: 0.5, boost1: 0, boost2: 0 });
  });

  it('adds boost layers smoothly above 50% up to 100%', () => {
    expect(computeWeatherTileLayerOpacities(75)).toEqual({ base: 1, boost1: 1, boost2: 0 });
    expect(computeWeatherTileLayerOpacities(100)).toEqual({ base: 1, boost1: 1, boost2: 1 });
    const mid = computeWeatherTileLayerOpacities(62);
    expect(mid.base).toBe(1);
    expect(mid.boost1).toBeCloseTo(0.48, 5);
    expect(mid.boost2).toBe(0);
  });

  it('increases effective alpha monotonically from 0% to 100% while keeping clear pixels transparent', () => {
    const sampleTileAlpha = 0.45;
    let prev = -1;
    for (let pct = 0; pct <= 100; pct += 5) {
      const alpha = effectiveAlpha(sampleTileAlpha, pct);
      expect(alpha).toBeGreaterThan(prev);
      prev = alpha;
      expect(effectiveAlpha(0, pct)).toBe(0);
    }
    expect(effectiveAlpha(sampleTileAlpha, 50)).toBeCloseTo(sampleTileAlpha, 5);
    expect(effectiveAlpha(sampleTileAlpha, 100)).toBeGreaterThan(0.8);
  });
});
