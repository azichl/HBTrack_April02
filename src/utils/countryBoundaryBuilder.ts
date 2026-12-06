import * as countryCoder from '@rapideditor/country-coder';
import * as countries from 'i18n-iso-countries';
import englishCountries from 'i18n-iso-countries/langs/en.json';
import arabicCountries from 'i18n-iso-countries/langs/ar.json';
import * as topojson from 'topojson-client';
import worldAtlas50m from 'world-atlas/countries-50m.json';
import { CUSTOM_COUNTRY_POLYGONS } from '../constants/countryGeometries';

try {
  countries.registerLocale(englishCountries);
  countries.registerLocale(arabicCountries);
} catch {
  // Ignore duplicate registration
}

export interface CountrySvgResult {
  countryNameEn: string;
  countryNameAr: string;
  svgPath: string;
  birdPoint: { x: number; y: number };
  viewBox: string;
}

type Ring = [number, number][];
type PolygonCoords = Ring[];
type MultiPolygonCoords = PolygonCoords[];

interface PolygonBox {
  poly: PolygonCoords;
  minLon: number;
  maxLon: number;
  minLat: number;
  maxLat: number;
  areaScore: number;
}

let cachedAtlasByNumeric: Map<string, any> | null = null;
let cachedAtlasByName: Map<string, any> | null = null;
let cachedAtlasFeatures: any[] | null = null;

function getAtlasFeatures(): {
  byNumeric: Map<string, any>;
  byName: Map<string, any>;
  all: any[];
} {
  if (!cachedAtlasByNumeric || !cachedAtlasByName || !cachedAtlasFeatures) {
    const atlas: any = worldAtlas50m;
    const fc: any = topojson.feature(atlas, atlas.objects.countries);
    const byNumeric = new Map<string, any>();
    const byName = new Map<string, any>();
    const all: any[] = Array.isArray(fc?.features) ? fc.features : [];

    for (const f of all) {
      if (f?.id !== undefined && f?.id !== null) {
        const padded = String(f.id).padStart(3, '0');
        const unpadded = String(Number(f.id));
        byNumeric.set(padded, f);
        byNumeric.set(unpadded, f);
      }
      const nameKey = String(f?.properties?.name || '').trim().toLowerCase();
      if (nameKey) byName.set(nameKey, f);
    }

    cachedAtlasByNumeric = byNumeric;
    cachedAtlasByName = byName;
    cachedAtlasFeatures = all;
  }
  return {
    byNumeric: cachedAtlasByNumeric,
    byName: cachedAtlasByName,
    all: cachedAtlasFeatures,
  };
}

function normalizeCountryArName(name: string, iso2?: string): string {
  if (!name) return name;
  const code = String(iso2 || '').toUpperCase();
  if (code === 'DZ' || /الجزائر/.test(name)) return 'الجزائر';
  if (code === 'IN' || /الهند/.test(name)) return 'الهند';
  if (code === 'KZ' || /كازاخستان/.test(name)) return 'كازاخستان';
  if (code === 'UZ' || /أوزبكستان/.test(name)) return 'أوزبكستان';
  if (code === 'AE' || /الإمارات/.test(name)) return 'الإمارات العربية المتحدة';
  if (code === 'SA' || /السعودية/.test(name)) return 'المملكة العربية السعودية';
  if (code === 'QA' || /قطر/.test(name)) return 'قطر';
  if (code === 'MA' || /المغرب/.test(name)) return 'المغرب';
  if (code === 'OM' || /عمان|عُمان/.test(name)) return 'سلطنة عمان';
  return name;
}

function unwrapAntimeridianRing(ring: Ring): Ring {
  if (!ring || ring.length === 0) return ring;
  let posCount = 0;
  let negCount = 0;
  let minRaw = Infinity;
  let maxRaw = -Infinity;
  for (const [lon] of ring) {
    if (lon >= 0) posCount++;
    else negCount++;
    if (lon < minRaw) minRaw = lon;
    if (lon > maxRaw) maxRaw = lon;
  }
  if (maxRaw - minRaw <= 180) return ring;

  // Shift western-hemisphere vertices across +180 when majority lies in eastern hemisphere (or vice-versa)
  if (posCount >= negCount) {
    return ring.map(([lon, lat]) => [lon < 0 ? lon + 360 : lon, lat]);
  }
  return ring.map(([lon, lat]) => [lon > 0 ? lon - 360 : lon, lat]);
}

function computePolygonBox(poly: PolygonCoords): PolygonBox {
  const unwrapped: PolygonCoords = poly.map(unwrapAntimeridianRing);
  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;

  for (const ring of unwrapped) {
    for (const [lon, lat] of ring) {
      if (lon < minLon) minLon = lon;
      if (lon > maxLon) maxLon = lon;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
    }
  }

  const midLat = (minLat + maxLat) / 2;
  const cosMid = Math.max(0.1, Math.cos((midLat * Math.PI) / 180));
  const areaScore = Math.max(0, (maxLon - minLon) * cosMid) * Math.max(0, maxLat - minLat);

  return { poly: unwrapped, minLon, maxLon, minLat, maxLat, areaScore };
}

function pointInRing(lon: number, lat: number, ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const intersect =
      yi > lat !== yj > lat &&
      lon < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointInPolygon(lon: number, lat: number, poly: PolygonCoords): boolean {
  if (!poly.length || !pointInRing(lon, lat, poly[0])) return false;
  for (let i = 1; i < poly.length; i++) {
    if (pointInRing(lon, lat, poly[i])) return false;
  }
  return true;
}

function boxDistanceDeg(a: PolygonBox, b: PolygonBox): number {
  const dx = Math.max(0, a.minLon - b.maxLon, b.minLon - a.maxLon);
  const dy = Math.max(0, a.minLat - b.maxLat, b.minLat - a.maxLat);
  return Math.hypot(dx, dy);
}

/**
 * Keeps the mainland/target regional cluster and omits distant overseas territories
 * (e.g., Canary Islands when bird is in Andalusia, French Guiana when bird is in France,
 * Alaska/Hawaii when bird is in contiguous US), while preserving nearby archipelagos
 * (e.g., India mainland + Andaman & Nicobar + Lakshadweep, Spain + Balearic Islands).
 */
function selectRegionalPolygons(
  geometry: any,
  birdLon: number,
  birdLat: number
): PolygonCoords[] {
  const rawPolys: PolygonCoords[] =
    geometry.type === 'Polygon'
      ? [geometry.coordinates]
      : geometry.type === 'MultiPolygon'
        ? geometry.coordinates
        : [];

  if (rawPolys.length <= 1) {
    return rawPolys.map((p) => p.map(unwrapAntimeridianRing));
  }

  const boxes = rawPolys.map(computePolygonBox);

  // Anchor = polygon containing bird, or closest polygon if near coast, or largest polygon
  let anchor = boxes.find((b) => pointInPolygon(birdLon, birdLat, b.poly));
  if (!anchor) {
    const totalLonSpan = Math.max(...boxes.map((b) => b.maxLon)) - Math.min(...boxes.map((b) => b.minLon));
    const totalLatSpan = Math.max(...boxes.map((b) => b.maxLat)) - Math.min(...boxes.map((b) => b.minLat));
    // Only pick closest polygon to bird if the country genuinely spans huge ocean gaps (>20°)
    if (totalLonSpan > 20 || totalLatSpan > 20) {
      let bestDist = Infinity;
      for (const b of boxes) {
        const dx = Math.max(0, b.minLon - birdLon, birdLon - b.maxLon);
        const dy = Math.max(0, b.minLat - birdLat, birdLat - b.maxLat);
        const dist = Math.hypot(dx, dy);
        if (dist < bestDist) {
          bestDist = dist;
          anchor = b;
        }
      }
    }
    if (!anchor) {
      anchor = [...boxes].sort((a, b) => b.areaScore - a.areaScore)[0];
    }
  }

  // Keep polygons within 4° of the anchor polygon's bounding box (keeps Balearics with Iberia, Andaman with India, etc.)
  const kept = boxes.filter((b) => boxDistanceDeg(anchor!, b) <= 4.0);
  return (kept.length > 0 ? kept : [anchor]).map((b) => b.poly);
}

function lookupAtlasFeatureByIso2(iso2: string): any | null {
  const code = String(iso2 || '').trim().toUpperCase();
  if (!code) return null;
  const { byNumeric, byName } = getAtlasFeatures();

  const numeric = (countries as any).alpha2ToNumeric(code);
  if (numeric) {
    const padded = String(numeric).padStart(3, '0');
    const feat = byNumeric.get(padded) || byNumeric.get(String(Number(numeric)));
    if (feat) return feat;
  }

  if (code === 'XK') return byName.get('kosovo') || null;
  if (code === 'EH') return byNumeric.get('732') || byName.get('w. sahara') || null;
  if (code === 'PS') return byNumeric.get('275') || byName.get('palestine') || null;
  if (code === 'TW') return byNumeric.get('158') || byName.get('taiwan') || null;

  const enName = (countries as any).getName(code, 'en');
  if (enName) {
    const exact = byName.get(String(enName).toLowerCase());
    if (exact) return exact;
  }
  return null;
}

function resolveCountryFromAtlasByPoint(lon: number, lat: number): { iso2?: string; feature: any } | null {
  const { all } = getAtlasFeatures();
  const numericToA2: Record<string, string> = (countries as any).numericToAlpha2?.() || {};

  for (const f of all) {
    const geom = f?.geometry;
    if (!geom) continue;
    const polys: PolygonCoords[] =
      geom.type === 'Polygon'
        ? [geom.coordinates]
        : geom.type === 'MultiPolygon'
          ? geom.coordinates
          : [];
    for (const poly of polys) {
      if (pointInPolygon(lon, lat, poly)) {
        const padded = f.id !== undefined && f.id !== null ? String(f.id).padStart(3, '0') : '';
        const iso2 =
          (padded && (numericToA2[padded] || (countries as any).numericToAlpha2?.(padded))) ||
          (f.properties?.name === 'Kosovo' ? 'XK' : undefined);
        return { iso2, feature: f };
      }
    }
  }
  return null;
}

/**
 * Generates an accurate SVG silhouette path and projected bird marker coordinate
 * for the mini locator map using Natural Earth 1:50m boundaries (and high-res custom
 * polygons where provided, such as Qatar).
 */
export function buildCountrySvgDataFromAtlas(
  lon: number,
  lat: number,
  width: number = 140,
  height: number = 78,
  padding: number = 5
): CountrySvgResult {
  let iso2: string | undefined;
  let coderFeat: any = null;

  const isQatarCoords = lon >= 50.7 && lon <= 51.75 && lat >= 24.5 && lat <= 26.35;
  if (isQatarCoords) {
    iso2 = 'QA';
  } else {
    try {
      coderFeat = (countryCoder as any).feature([lon, lat]);
    } catch {
      coderFeat = null;
    }
    if (!coderFeat) {
      try {
        const containing = (countryCoder as any).featuresContaining([lon, lat]) || [];
        coderFeat = containing.find((f: any) => f && (f.properties?.iso1A2 || f.properties?.country)) || null;
      } catch {
        coderFeat = null;
      }
    }
    iso2 = coderFeat?.properties?.iso1A2 || coderFeat?.properties?.country;
  }

  let geometry: any = null;
  let atlasFeat: any = null;

  // 1. Custom ultra-high-resolution overrides (e.g., Qatar peninsula)
  if (iso2 && CUSTOM_COUNTRY_POLYGONS[iso2]) {
    geometry = {
      type: 'Polygon',
      coordinates: [CUSTOM_COUNTRY_POLYGONS[iso2]],
    };
  }

  // 2. Authoritative Natural Earth 50m land border geometry (accurate coastlines & borders for all countries)
  if (!geometry && iso2) {
    atlasFeat = lookupAtlasFeatureByIso2(iso2);
    if (atlasFeat?.geometry) {
      geometry = atlasFeat.geometry;
    }
  }

  // 3. Direct Natural Earth point-in-polygon fallback (useful if country-coder returns null on coastlines)
  if (!geometry) {
    const byPoint = resolveCountryFromAtlasByPoint(lon, lat);
    if (byPoint?.feature?.geometry) {
      atlasFeat = byPoint.feature;
      geometry = atlasFeat.geometry;
      if (!iso2 && byPoint.iso2) iso2 = byPoint.iso2;
    }
  }

  // 4. Legacy @rapideditor/country-coder fallback for microstates omitted from Natural Earth 50m
  if (!geometry && coderFeat) {
    if (coderFeat.geometry) {
      geometry = coderFeat.geometry;
    } else if (Array.isArray(coderFeat.properties?.members)) {
      const memberCoords: any[] = [];
      for (const mId of coderFeat.properties.members) {
        try {
          const mFeat = (countryCoder as any).feature(mId);
          if (mFeat?.geometry?.type === 'MultiPolygon') memberCoords.push(...mFeat.geometry.coordinates);
          else if (mFeat?.geometry?.type === 'Polygon') memberCoords.push(mFeat.geometry.coordinates);
        } catch {
          // ignore
        }
      }
      if (memberCoords.length > 0) {
        geometry = { type: 'MultiPolygon', coordinates: memberCoords };
      }
    }
  }

  // 5. Absolute default fallback to Kazakhstan
  if (!geometry) {
    iso2 = iso2 || 'KZ';
    atlasFeat = lookupAtlasFeatureByIso2('KZ');
    geometry = atlasFeat?.geometry || (countryCoder as any).feature('KZ')?.geometry;
  }

  let countryNameEn =
    (iso2 ? (countries as any).getName(iso2, 'en') : undefined) ||
    coderFeat?.properties?.nameEn ||
    atlasFeat?.properties?.name ||
    'Kazakhstan';
  if (!countryNameEn) countryNameEn = 'Kazakhstan';

  let countryNameAr = 'كازاخستان';
  if (iso2) {
    try {
      const ar = (countries as any).getName(iso2, 'ar');
      if (ar) countryNameAr = ar;
    } catch {
      // ignore
    }
  }
  countryNameAr = normalizeCountryArName(countryNameAr, iso2);

  if (!geometry) {
    return {
      countryNameEn,
      countryNameAr,
      svgPath: '',
      birdPoint: { x: width / 2, y: height / 2 },
      viewBox: `0 0 ${width} ${height}`,
    };
  }

  const regionalPolygons = selectRegionalPolygons(geometry, lon, lat);
  if (regionalPolygons.length === 0) {
    return {
      countryNameEn,
      countryNameAr,
      svgPath: '',
      birdPoint: { x: width / 2, y: height / 2 },
      viewBox: `0 0 ${width} ${height}`,
    };
  }

  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (const poly of regionalPolygons) {
    for (const ring of poly) {
      for (const [cLon, cLat] of ring) {
        if (cLon < minLon) minLon = cLon;
        if (cLon > maxLon) maxLon = cLon;
        if (cLat < minLat) minLat = cLat;
        if (cLat > maxLat) maxLat = cLat;
      }
    }
  }

  const spanLon = maxLon - minLon || 1;
  const spanLat = maxLat - minLat || 1;
  const availW = width - padding * 2;
  const availH = height - padding * 2;

  const midLat = (minLat + maxLat) / 2;
  const cosMid = Math.max(0.1, Math.cos((midLat * Math.PI) / 180));
  const geoW = spanLon * cosMid;
  const geoH = spanLat;
  const geoAspect = geoW / geoH;
  const boxAspect = availW / availH;

  const scale = boxAspect > geoAspect ? availH / geoH : availW / geoW;
  const projW = geoW * scale;
  const projH = geoH * scale;
  const offsetX = padding + (availW - projW) / 2;
  const offsetY = padding + (availH - projH) / 2;

  // Adjust bird longitude across antimeridian if polygon was shifted
  let adjustedLon = lon;
  if (maxLon > 180 && lon < 0) adjustedLon = lon + 360;
  else if (minLon < -180 && lon > 0) adjustedLon = lon - 360;

  const project = (pLon: number, pLat: number) => ({
    x: offsetX + (pLon - minLon) * cosMid * scale,
    y: offsetY + (maxLat - pLat) * scale,
  });

  const ringsToD = (rings: PolygonCoords) =>
    rings
      .map(
        (ring) =>
          ring
            .map((pt, i) => {
              const { x, y } = project(pt[0], pt[1]);
              return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
            })
            .join('') + 'Z'
      )
      .join(' ');

  const svgPath = regionalPolygons.map(ringsToD).join(' ');

  const rawBird = project(adjustedLon, lat);
  const birdPoint = {
    x: Math.max(padding, Math.min(width - padding, rawBird.x)),
    y: Math.max(padding, Math.min(height - padding, rawBird.y)),
  };

  return {
    countryNameEn,
    countryNameAr,
    svgPath,
    birdPoint,
    viewBox: `0 0 ${width} ${height}`,
  };
}
