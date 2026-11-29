import { isValidCoordinate } from './formatting';

// ─── Types ────────────────────────────────────────────────────────────────────

export interface GpxPoint {
  lat: number;
  lon: number;
  ele?: number;
  time?: string;
  name?: string;
  desc?: string;
  cmt?: string;
  sym?: string;
  categories?: string[];
  sourceFile?: string;
}

export interface GpxRoute {
  id: string;
  name: string;
  originalName: string;
  isFromTrack: boolean;
  points: GpxPoint[];
  simplifiedPoints: GpxPoint[];
  sourceFile: string;
  regionKey: string;
}

export interface GpxWaypoint extends GpxPoint {
  id: string;
  name: string;
  sourceFile: string;
  regionKey: string;
}

export interface ParsedGpxFile {
  id: string;
  fileName: string;
  tracks: Array<{ name: string; points: GpxPoint[] }>;
  routes: Array<{ name: string; points: GpxPoint[] }>;
  waypoints: GpxPoint[];
}

export interface GarminStudioSettings {
  exportMode: 'split' | 'merged';
  filenamePrefix: string;
  maxPointsPerRoute: number;
  deduplicate: boolean;
  shapingPoints: boolean;
  calculationMode: 'Direct' | 'FasterTime';
  maxRoutesPerFile: number;
}

export interface RegionBoundingBox {
  key: string;
  label: string;
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
  color: string;
}

export interface RegionOutput {
  regionKey: string;
  label: string;
  color: string;
  defaultFilename: string;
  routes: GpxRoute[];
  waypoints: GpxWaypoint[];
  duplicatesRemoved: number;
}

export interface ProcessedGpxResult {
  regions: RegionOutput[];
  allRoutes: GpxRoute[];
  allWaypoints: GpxWaypoint[];
  totalDuplicatesRemoved: number;
}

// ─── Priority Geographic Bounding Boxes ────────────────────────────────────────

export const PRIORITY_REGIONS: RegionBoundingBox[] = [
  {
    key: 'Qatar',
    label: 'Qatar',
    minLat: 24.45,
    maxLat: 26.20,
    minLon: 50.70,
    maxLon: 51.70,
    color: '#8A1538', // Maroon
  },
  {
    key: 'Algeria',
    label: 'Algeria',
    minLat: 18.95,
    maxLat: 37.15,
    minLon: -8.70,
    maxLon: 12.05,
    color: '#006233', // Emerald Green
  },
  {
    key: 'Kazakhstan',
    label: 'Kazakhstan',
    minLat: 40.55,
    maxLat: 55.45,
    minLon: 46.45,
    maxLon: 87.35,
    color: '#00AFCA', // Sky Blue
  },
];

export const NEIGHBORING_FALLBACK_REGIONS: RegionBoundingBox[] = [
  {
    key: 'UAE',
    label: 'UAE',
    minLat: 22.60,
    maxLat: 26.10,
    minLon: 51.50,
    maxLon: 56.40,
    color: '#B91C1C',
  },
  {
    key: 'Saudi_Arabia',
    label: 'Saudi Arabia',
    minLat: 16.35,
    maxLat: 32.16,
    minLon: 34.50,
    maxLon: 55.67,
    color: '#15803D',
  },
  {
    key: 'Uzbekistan',
    label: 'Uzbekistan',
    minLat: 37.15,
    maxLat: 45.60,
    minLon: 55.95,
    maxLon: 73.15,
    color: '#0284C7',
  },
];

const CLUSTER_COLORS = ['#f97316', '#8b5cf6', '#ec4899', '#eab308', '#6366f1', '#14b8a6'];

// ─── Geometry & Distance Helpers ──────────────────────────────────────────────

export function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function perpendicularDistance(pt: GpxPoint, lineStart: GpxPoint, lineEnd: GpxPoint): number {
  const dx = lineEnd.lon - lineStart.lon;
  const dy = lineEnd.lat - lineStart.lat;
  if (dx === 0 && dy === 0) {
    return Math.hypot(pt.lon - lineStart.lon, pt.lat - lineStart.lat);
  }
  const num = Math.abs(dy * pt.lon - dx * pt.lat + lineEnd.lon * lineStart.lat - lineEnd.lat * lineStart.lon);
  const den = Math.hypot(dx, dy);
  return num / den;
}

function rdpWithEpsilon(points: GpxPoint[], epsilon: number): GpxPoint[] {
  if (points.length <= 2) return points;
  let maxDist = 0;
  let index = 0;
  const end = points.length - 1;
  for (let i = 1; i < end; i++) {
    const d = perpendicularDistance(points[i], points[0], points[end]);
    if (d > maxDist) {
      maxDist = d;
      index = i;
    }
  }
  if (maxDist > epsilon) {
    const left = rdpWithEpsilon(points.slice(0, index + 1), epsilon);
    const right = rdpWithEpsilon(points.slice(index), epsilon);
    return [...left.slice(0, -1), ...right];
  }
  return [points[0], points[end]];
}

/**
 * Ramer-Douglas-Peucker simplification that guarantees <= maxPoints points
 * while always preserving the exact Start and End points.
 */
export function simplifyRDP(points: GpxPoint[], maxPoints = 28): GpxPoint[] {
  if (points.length <= maxPoints || maxPoints < 2) {
    return [...points];
  }
  let low = 0;
  let high = 5.0; // degrees (large enough for any global track)
  let best = [points[0], points[points.length - 1]];

  for (let iter = 0; iter < 32; iter++) {
    const mid = (low + high) / 2;
    const candidate = rdpWithEpsilon(points, mid);
    if (candidate.length <= maxPoints) {
      best = candidate;
      high = mid;
    } else {
      low = mid;
    }
  }

  // Fallback uniform downsample if many collinear/coincident points remain
  if (best.length > maxPoints) {
    const step = (best.length - 1) / (maxPoints - 1);
    const trimmed: GpxPoint[] = [];
    for (let i = 0; i < maxPoints - 1; i++) {
      trimmed.push(best[Math.round(i * step)]);
    }
    trimmed.push(best[best.length - 1]);
    return trimmed;
  }

  return best;
}

// ─── Name Sanitization ────────────────────────────────────────────────────────

/**
 * Sanitizes punctuation-only or empty waypoint/route names (e.g. `.`, `:`, `-`)
 * so Garmin DriveSmart 76 database indexer never stalls.
 */
export function sanitizeGpxName(rawName: string | undefined | null, fallbackPrefix: string, index: number): string {
  const trimmed = (rawName || '').trim();
  // Check if name has at least one letter or digit (including Arabic/Cyrillic/Unicode letters/numbers)
  const hasAlnum = /[\p{L}\p{N}]/u.test(trimmed);
  if (!trimmed || !hasAlnum) {
    return `${fallbackPrefix}_${String(index).padStart(3, '0')}`;
  }
  return trimmed;
}

// ─── GPX XML Parser ───────────────────────────────────────────────────────────

function getDirectChildText(el: Element, tagName: string): string | undefined {
  for (let i = 0; i < el.children.length; i++) {
    const child = el.children[i];
    if (child.localName === tagName || child.tagName === tagName) {
      const txt = child.textContent?.trim();
      return txt || undefined;
    }
  }
  return undefined;
}

function extractCategories(el: Element): string[] {
  const cats: string[] = [];
  const nodes = el.getElementsByTagName('*');
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (node.localName === 'Category' || node.tagName.endsWith(':Category')) {
      const val = node.textContent?.trim();
      if (val) cats.push(val);
    }
  }
  return cats;
}

function parsePointElement(el: Element, sourceFile: string): GpxPoint | null {
  const lat = parseFloat(el.getAttribute('lat') || '');
  const lon = parseFloat(el.getAttribute('lon') || '');
  if (!isValidCoordinate(lat, lon)) return null;

  const eleStr = getDirectChildText(el, 'ele');
  const ele = eleStr !== undefined ? parseFloat(eleStr) : undefined;
  const pt: GpxPoint = {
    lat,
    lon,
    sourceFile,
  };
  if (ele !== undefined && !isNaN(ele)) pt.ele = ele;
  const time = getDirectChildText(el, 'time');
  if (time) pt.time = time;
  const name = getDirectChildText(el, 'name');
  if (name) pt.name = name;
  const desc = getDirectChildText(el, 'desc');
  if (desc) pt.desc = desc;
  const cmt = getDirectChildText(el, 'cmt');
  if (cmt) pt.cmt = cmt;
  const sym = getDirectChildText(el, 'sym');
  if (sym) pt.sym = sym;
  const categories = extractCategories(el);
  if (categories.length > 0) pt.categories = categories;
  return pt;
}

export function parseRawGpxXml(xmlText: string, fileName: string): ParsedGpxFile {
  const parser = new DOMParser();
  const dom = parser.parseFromString(xmlText, 'application/xml');
  if (dom.querySelector('parsererror')) {
    throw new Error(`Invalid GPX XML in "${fileName}".`);
  }

  const root = dom.documentElement;
  const waypoints: GpxPoint[] = [];
  const routes: Array<{ name: string; points: GpxPoint[] }> = [];
  const tracks: Array<{ name: string; points: GpxPoint[] }> = [];

  for (let i = 0; i < root.children.length; i++) {
    const child = root.children[i];
    const tag = child.localName || child.tagName;

    if (tag === 'wpt') {
      const pt = parsePointElement(child, fileName);
      if (pt) waypoints.push(pt);
    } else if (tag === 'rte') {
      const name = getDirectChildText(child, 'name') || fileName.replace(/\.gpx$/i, '');
      const pts: GpxPoint[] = [];
      for (let j = 0; j < child.children.length; j++) {
        const sub = child.children[j];
        if ((sub.localName || sub.tagName) === 'rtept') {
          const pt = parsePointElement(sub, fileName);
          if (pt) pts.push(pt);
        }
      }
      if (pts.length > 0) routes.push({ name, points: pts });
    } else if (tag === 'trk') {
      const name = getDirectChildText(child, 'name') || fileName.replace(/\.gpx$/i, '');
      const pts: GpxPoint[] = [];
      for (let j = 0; j < child.children.length; j++) {
        const seg = child.children[j];
        if ((seg.localName || seg.tagName) === 'trkseg') {
          for (let k = 0; k < seg.children.length; k++) {
            const trkpt = seg.children[k];
            if ((trkpt.localName || trkpt.tagName) === 'trkpt') {
              const pt = parsePointElement(trkpt, fileName);
              if (pt) pts.push(pt);
            }
          }
        }
      }
      if (pts.length > 0) tracks.push({ name, points: pts });
    }
  }

  return {
    id: `file-${fileName}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    fileName,
    tracks,
    routes,
    waypoints,
  };
}

// ─── Regional Bounding Box & 500 km Clustering ──────────────────────────────────

function matchBoundingBox(lat: number, lon: number, box: RegionBoundingBox): boolean {
  return lat >= box.minLat && lat <= box.maxLat && lon >= box.minLon && lon <= box.maxLon;
}

export function classifyCoordinateRegion(
  lat: number,
  lon: number,
  unmatchedClusters: Array<{ key: string; label: string; color: string; lat: number; lon: number }>
): { key: string; label: string; color: string } {
  for (const box of PRIORITY_REGIONS) {
    if (matchBoundingBox(lat, lon, box)) {
      return { key: box.key, label: box.label, color: box.color };
    }
  }
  for (const box of NEIGHBORING_FALLBACK_REGIONS) {
    if (matchBoundingBox(lat, lon, box)) {
      return { key: box.key, label: box.label, color: box.color };
    }
  }

  // 500 km proximity cluster for unmatched coordinates
  for (const cluster of unmatchedClusters) {
    if (haversineMeters(lat, lon, cluster.lat, cluster.lon) <= 500_000) {
      return { key: cluster.key, label: cluster.label, color: cluster.color };
    }
  }

  const idx = unmatchedClusters.length + 1;
  const key = `Region_${String(idx).padStart(2, '0')}`;
  const newCluster = {
    key,
    label: key,
    color: CLUSTER_COLORS[(idx - 1) % CLUSTER_COLORS.length],
    lat,
    lon,
  };
  unmatchedClusters.push(newCluster);
  return { key: newCluster.key, label: newCluster.label, color: newCluster.color };
}

// ─── Merge, Convert, Simplify, Deduplicate & Split Pipeline ───────────────────

export function processGarminGpxFiles(
  parsedFiles: ParsedGpxFile[],
  settings: GarminStudioSettings
): ProcessedGpxResult {
  const unmatchedClusters: Array<{ key: string; label: string; color: string; lat: number; lon: number }> = [];
  const regionMap = new Map<string, RegionOutput>();
  let totalDuplicatesRemoved = 0;

  const ensureRegion = (info: { key: string; label: string; color: string }): RegionOutput => {
    const rKey = settings.exportMode === 'merged' ? 'Merged_All' : info.key;
    const rLabel = settings.exportMode === 'merged' ? 'All Regions (Merged)' : info.label;
    if (!regionMap.has(rKey)) {
      regionMap.set(rKey, {
        regionKey: rKey,
        label: rLabel,
        color: settings.exportMode === 'merged' ? '#f97316' : info.color,
        defaultFilename: `${settings.filenamePrefix}${rKey}.gpx`,
        routes: [],
        waypoints: [],
        duplicatesRemoved: 0,
      });
    }
    return regionMap.get(rKey)!;
  };

  // 1. Collect routes & tracks (with paired "(Route)" deduplication)
  const rawRoutes: Array<{ name: string; isFromTrack: boolean; points: GpxPoint[]; sourceFile: string }> = [];
  const existingRouteNames = new Set<string>();

  for (const f of parsedFiles) {
    for (const r of f.routes) {
      existingRouteNames.add(r.name.trim().toLowerCase());
      rawRoutes.push({ name: r.name, isFromTrack: false, points: r.points, sourceFile: f.fileName });
    }
  }

  for (const f of parsedFiles) {
    for (const t of f.tracks) {
      const norm = t.name.trim().toLowerCase();
      // If deduplication is enabled and a "(Route)" or matching route exists, skip the track
      if (
        settings.deduplicate &&
        (existingRouteNames.has(`${norm} (route)`) || existingRouteNames.has(norm))
      ) {
        totalDuplicatesRemoved++;
        continue;
      }
      rawRoutes.push({ name: t.name, isFromTrack: true, points: t.points, sourceFile: f.fileName });
    }
  }

  // Convert & simplify routes, then assign to region based on first point
  let rteCounter = 1;
  for (const r of rawRoutes) {
    if (r.points.length === 0) continue;
    const cleanName = sanitizeGpxName(r.name, 'RTE', rteCounter++);
    const simplified = simplifyRDP(r.points, settings.maxPointsPerRoute);
    const regionInfo = classifyCoordinateRegion(r.points[0].lat, r.points[0].lon, unmatchedClusters);
    const region = ensureRegion(regionInfo);
    region.routes.push({
      id: `rte-${region.routes.length + 1}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: cleanName,
      originalName: r.name,
      isFromTrack: r.isFromTrack,
      points: r.points,
      simplifiedPoints: simplified,
      sourceFile: r.sourceFile,
      regionKey: region.regionKey,
    });
  }

  // 2. Collect & deduplicate waypoints (within 10 meters)
  let wptCounter = 1;
  const acceptedWaypoints: GpxWaypoint[] = [];

  for (const f of parsedFiles) {
    for (const wp of f.waypoints) {
      const regionInfo = classifyCoordinateRegion(wp.lat, wp.lon, unmatchedClusters);
      const region = ensureRegion(regionInfo);

      if (settings.deduplicate) {
        const isDup = acceptedWaypoints.some(
          (existing) => haversineMeters(existing.lat, existing.lon, wp.lat, wp.lon) <= 10
        );
        if (isDup) {
          region.duplicatesRemoved++;
          totalDuplicatesRemoved++;
          continue;
        }
      }

      const cleanName = sanitizeGpxName(wp.name, 'WPT', wptCounter++);
      const finalWp: GpxWaypoint = {
        ...wp,
        id: `wpt-${wptCounter}-${Math.random().toString(36).slice(2, 6)}`,
        name: cleanName,
        sourceFile: f.fileName,
        regionKey: region.regionKey,
      };
      acceptedWaypoints.push(finalWp);
      region.waypoints.push(finalWp);
    }
  }

  // Sort regions: Qatar, Algeria, Kazakhstan first, then others
  const order = ['Qatar', 'Algeria', 'Kazakhstan', 'UAE', 'Saudi_Arabia', 'Uzbekistan'];
  const baseRegions = Array.from(regionMap.values()).sort((a, b) => {
    const ia = order.indexOf(a.regionKey);
    const ib = order.indexOf(b.regionKey);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return a.label.localeCompare(b.label);
  });

  // Cap each exported .gpx file at maxRoutesPerFile (default 20 for DriveSmart 76 Trip Planner)
  const maxRoutes = Math.max(1, settings.maxRoutesPerFile || 20);
  const regions: RegionOutput[] = [];
  for (const reg of baseRegions) {
    if (reg.routes.length <= maxRoutes) {
      regions.push(reg);
    } else {
      const totalParts = Math.ceil(reg.routes.length / maxRoutes);
      for (let p = 0; p < totalParts; p++) {
        const partNum = p + 1;
        const partRoutes = reg.routes.slice(p * maxRoutes, (p + 1) * maxRoutes);
        regions.push({
          regionKey: `${reg.regionKey}_Part${partNum}`,
          label: `${reg.label} (Part ${partNum}/${totalParts})`,
          color: reg.color,
          defaultFilename: `${settings.filenamePrefix}${reg.regionKey}_Part${partNum}.gpx`,
          routes: partRoutes,
          waypoints: p === 0 ? reg.waypoints : [],
          duplicatesRemoved: p === 0 ? reg.duplicatesRemoved : 0,
        });
      }
    }
  }

  return {
    regions,
    allRoutes: regions.flatMap((r) => r.routes),
    allWaypoints: regions.flatMap((r) => r.waypoints),
    totalDuplicatesRemoved,
  };
}

// ─── Garmin GPX 1.1 XML Serializer ────────────────────────────────────────────

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function buildGarminGpxXml(
  region: RegionOutput,
  shapingPoints: boolean,
  calculationMode: 'Direct' | 'FasterTime' = 'Direct'
): string {
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8" standalone="no" ?>',
    '<gpx xmlns="http://www.topografix.com/GPX/1/1"',
    '     xmlns:gpxx="http://www.garmin.com/xmlschemas/GpxExtensions/v3"',
    '     xmlns:trp="http://www.garmin.com/xmlschemas/TripExtensions/v1"',
    '     xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"',
    '     creator="Garmin Desktop App"',
    '     version="1.1"',
    '     xsi:schemaLocation="http://www.topografix.com/GPX/1/1 http://www.topografix.com/GPX/1/1/gpx.xsd http://www.garmin.com/xmlschemas/GpxExtensions/v3 http://www8.garmin.com/xmlschemas/GpxExtensionsv3.xsd http://www.garmin.com/xmlschemas/TripExtensions/v1 http://www8.garmin.com/xmlschemas/TripExtensionsv1.xsd">',
    '  <metadata>',
    '    <link href="http://www.garmin.com">',
    '      <text>Garmin International</text>',
    '    </link>',
    `    <time>${new Date().toISOString()}</time>`,
    '  </metadata>',
  ];

  // Waypoints (Appear in Where To? > Saved)
  for (const wp of region.waypoints) {
    lines.push(`  <wpt lat="${wp.lat.toFixed(6)}" lon="${wp.lon.toFixed(6)}">`);
    if (wp.ele !== undefined) lines.push(`    <ele>${wp.ele}</ele>`);
    if (wp.time) lines.push(`    <time>${escapeXml(wp.time)}</time>`);
    lines.push(`    <name>${escapeXml(wp.name)}</name>`);
    if (wp.cmt) lines.push(`    <cmt>${escapeXml(wp.cmt)}</cmt>`);
    if (wp.desc) lines.push(`    <desc>${escapeXml(wp.desc)}</desc>`);
    lines.push(`    <sym>${escapeXml(wp.sym || 'Flag, Blue')}</sym>`);
    lines.push('    <extensions>');
    lines.push('      <gpxx:WaypointExtension>');
    lines.push('        <gpxx:DisplayMode>SymbolAndName</gpxx:DisplayMode>');
    if (wp.categories && wp.categories.length > 0) {
      lines.push('        <gpxx:Categories>');
      for (const cat of wp.categories) {
        lines.push(`          <gpxx:Category>${escapeXml(cat)}</gpxx:Category>`);
      }
      lines.push('        </gpxx:Categories>');
    }
    lines.push('      </gpxx:WaypointExtension>');
    lines.push('    </extensions>');
    lines.push('  </wpt>');
  }

  // Routes (Appear in Apps > Trip Planner > Menu > Import)
  for (const rte of region.routes) {
    lines.push('  <rte>');
    lines.push(`    <name>${escapeXml(rte.name)}</name>`);
    lines.push('    <extensions>');
    lines.push('      <gpxx:RouteExtension>');
    lines.push('        <gpxx:IsAutoNamed>false</gpxx:IsAutoNamed>');
    lines.push('        <gpxx:DisplayColor>Magenta</gpxx:DisplayColor>');
    lines.push('      </gpxx:RouteExtension>');
    lines.push('    </extensions>');

    const pts = rte.simplifiedPoints;
    pts.forEach((pt, idx) => {
      const isFirst = idx === 0;
      const isLast = idx === pts.length - 1;
      const isEndpoint = isFirst || isLast;
      const ptName = pt.name && /[\p{L}\p{N}]/u.test(pt.name)
        ? pt.name.trim()
        : isFirst
          ? 'Start'
          : isLast
            ? 'End'
            : `Via${String(idx).padStart(2, '0')}`;

      lines.push(`    <rtept lat="${pt.lat.toFixed(6)}" lon="${pt.lon.toFixed(6)}">`);
      if (pt.ele !== undefined) lines.push(`      <ele>${pt.ele}</ele>`);
      if (pt.time) lines.push(`      <time>${escapeXml(pt.time)}</time>`);
      lines.push(`      <name>${escapeXml(ptName)}</name>`);
      lines.push('      <sym>Waypoint</sym>');
      lines.push('      <extensions>');
      if (isEndpoint || !shapingPoints) {
        lines.push('        <trp:ViaPoint>');
        lines.push(`          <trp:CalculationMode>${calculationMode}</trp:CalculationMode>`);
        lines.push('        </trp:ViaPoint>');
      } else {
        lines.push('        <trp:ShapingPoint />');
      }
      lines.push('        <gpxx:RoutePointExtension>');
      lines.push('          <gpxx:Subclass>000000000000FFFFFFFFFFFFFFFFFFFFFFFF</gpxx:Subclass>');
      lines.push('        </gpxx:RoutePointExtension>');
      lines.push('      </extensions>');
      lines.push('    </rtept>');
    });
    lines.push('  </rte>');
  }

  lines.push('</gpx>');
  return lines.join('\n');
}
