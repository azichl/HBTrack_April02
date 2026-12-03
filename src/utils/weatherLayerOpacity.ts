export const DEFAULT_WEATHER_LAYER_OPACITY = 50;

export const WEATHER_OPACITY_PRESETS = [0, 25, 50, 75, 100] as const;

export interface WeatherTileLayerOpacities {
  /** Primary weather tile layer opacity (0..1). Equals 1 at the 50% baseline. */
  base: number;
  /** First alpha-amplification tile layer opacity (0..1) for 51%..100%. */
  boost1: number;
  /** Second alpha-amplification tile layer opacity (0..1) for 76%..100%. */
  boost2: number;
}

/**
 * Clamps a weather opacity percentage to an integer in [0, 100].
 * Falls back to DEFAULT_WEATHER_LAYER_OPACITY (50) for non-finite inputs.
 */
export function clampWeatherOpacity(value: number): number {
  if (!Number.isFinite(value)) {
    return DEFAULT_WEATHER_LAYER_OPACITY;
  }
  return Math.min(100, Math.max(0, Math.round(value)));
}

/**
 * Maps a 0..100% weather layer opacity setting to Leaflet TileLayer opacities.
 *
 * The current/baseline rendering (a single OpenWeatherMap TileLayer at Leaflet
 * opacity 1.0) is calibrated as 50% on the slider:
 * - 0%..50%: fades the single layer linearly from 0 to 1.0 (less color).
 * - 51%..100%: stacks up to two additional cached tile layers so semi-transparent
 *   weather pixels gain color density without tinting clear areas (more color).
 */
export function computeWeatherTileLayerOpacities(
  opacityPercent: number
): WeatherTileLayerOpacities {
  const clamped = clampWeatherOpacity(opacityPercent);

  if (clamped <= 50) {
    return {
      base: clamped / 50,
      boost1: 0,
      boost2: 0,
    };
  }

  return {
    base: 1,
    boost1: Math.min(1, (clamped - 50) / 25),
    boost2: clamped > 75 ? Math.min(1, (clamped - 75) / 25) : 0,
  };
}
