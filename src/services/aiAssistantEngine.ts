import { Alert, Bird, Position, Transmitter } from '../../types';
import { FIXED_FIELD_CAMPS, FieldCampPoint } from '../../constants';
import {
  classifyLocationType,
  findBirdForTransmitter,
  haversineKm,
  isValidCoordinate,
  normalizePttId,
  safeParseTimestamp,
} from '../../utils/formatting';
import { GarminTrack, reconstructTrackSegments } from '../../utils/gpxParser';

export type AiIntentType =
  | 'analyze_bird'
  | 'analyze_gpx'
  | 'generate_report'
  | 'generate_qgis_pdf'
  | 'app_action'
  | 'fleet_summary'
  | 'low_battery'
  | 'alerts_summary'
  | 'camp_query'
  | 'general_qa';

export type AiAppActionType =
  | 'add_transmitter'
  | 'update_transmitter'
  | 'delete_transmitter'
  | 'add_bird'
  | 'update_bird'
  | 'delete_bird'
  | 'assign_bird'
  | 'delete_gpx'
  | 'resolve_alerts';

export interface AiAppAction {
  actionType: AiAppActionType;
  destructive: boolean;
  title: string;
  summary: string;
  targetId?: string;
  transmitterDocId?: string;
  birdDocId?: string;
  gpxTrackId?: string;
  payload: Record<string, any>;
}

export interface QgisZoneSpec {
  id: 'almaty' | 'zhezqazgan' | 'uzbekistan' | 'el_bnoud' | 'auto' | 'custom';
  label: string;
  category: 'almaty' | 'zhezqazgan' | 'custom';
}

export interface ParsedAiIntent {
  type: AiIntentType;
  platformId?: string;
  platformIds?: string[];
  qgisZone?: QgisZoneSpec;
  includeCover?: boolean;
  gpxTrackNameOrId?: string;
  campId?: string;
  startDate: Date;
  endDate: Date;
  dateLabel: string;
  format?: 'pdf' | 'excel' | 'qgis' | 'summary';
  isBirdReport?: boolean;
  isGpxReport?: boolean;
  appAction?: AiAppAction;
}

export interface StopoverCluster {
  lat: number;
  lon: number;
  startIso: string;
  endIso: string;
  durationHours: number;
  fixCount: number;
}

export interface BirdTrackAnalysis {
  platformId: string;
  birdRingId?: string;
  species?: string;
  status: string;
  batteryVoltage?: number;
  startDateIso: string;
  endDateIso: string;
  totalFixes: number;
  gpsCount: number;
  dopplerCount: number;
  gpsPercent: number;
  locationClasses: Record<string, number>;
  totalPathKm: number;
  netDisplacementKm: number;
  straightnessRatio: number;
  netBearingDeg: number | null;
  compassDirection: string;
  avgSpeedKmh: number;
  maxStepSpeedKmh: number;
  implausibleJumpCount: number;
  activeDays: number;
  stopovers: StopoverCluster[];
  startFix?: { lat: number; lon: number; timestamp: string };
  endFix?: { lat: number; lon: number; timestamp: string };
  nearestCampStart?: { camp: FieldCampPoint; distanceKm: number };
  nearestCampEnd?: { camp: FieldCampPoint; distanceKm: number };
  minTempC?: number;
  maxTempC?: number;
  activeAlertsCount: number;
  sortedFixes: Array<{
    lat: number;
    lon: number;
    timestamp: string;
    locType: 'GPS' | 'DOPPLER';
    lc: string;
    speedKmh: number;
    battery?: number;
  }>;
}

export interface GarminSegmentSummary {
  index: number;
  pointCount: number;
  distanceKm: number;
  startTime?: string;
  endTime?: string;
  startCoord: [number, number];
  endCoord: [number, number];
}

export interface GarminTrackAnalysis {
  trackId: string;
  name: string;
  fileName: string;
  pointCount: number;
  waypointCount: number;
  segmentCount: number;
  totalGroundDistanceKm: number;
  interSegmentGapCount: number;
  durationHours: number | null;
  avgSpeedKmh: number | null;
  minElevationM: number | null;
  maxElevationM: number | null;
  elevationGainM: number | null;
  startTime?: string;
  endTime?: string;
  startCoord?: [number, number];
  endCoord?: [number, number];
  nearestCamp?: { camp: FieldCampPoint; distanceKm: number };
  roadEnhancedAt?: string;
  roadSnappedSegments?: number;
  segments: GarminSegmentSummary[];
  waypoints: Array<{ name: string; lat: number; lon: number; ele?: number; desc?: string }>;
}

export interface FleetSummaryMetrics {
  totalTransmitters: number;
  activeCount: number;
  staticTestCount: number;
  mortalityCount: number;
  inactiveCount: number;
  deadCount: number;
  trackedBirdsCount: number;
  fixesLast24h: number;
  activeAlertsCount: number;
  criticalAlertsCount: number;
  lowBatteryTransmitters: Array<{ platformId: string; voltage: number; status: string }>;
  criticalBatteryTransmitters: Array<{ platformId: string; voltage: number; status: string }>;
  flaggedMortalityOrDead: Array<{ platformId: string; status: string; lastFix?: string }>;
}

const COMPASS_DIRS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;

export function bearingToCompass(deg: number | null): string {
  if (deg === null || isNaN(deg)) return '—';
  const idx = Math.round((((deg % 360) + 360) % 360) / 45) % 8;
  return COMPASS_DIRS[idx];
}

export function computeBearingDeg(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const toDeg = (r: number) => (r * 180) / Math.PI;
  const dLon = toRad(lon2 - lon1);
  const y = Math.sin(dLon) * Math.cos(toRad(lat2));
  const x =
    Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) -
    Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(dLon);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

export function findNearestFieldCamp(lat: number, lon: number): { camp: FieldCampPoint; distanceKm: number } | undefined {
  if (!isValidCoordinate(lat, lon) || FIXED_FIELD_CAMPS.length === 0) return undefined;
  let best: { camp: FieldCampPoint; distanceKm: number } | undefined;
  for (const camp of FIXED_FIELD_CAMPS) {
    const d = haversineKm(lat, lon, camp.lat, camp.lon);
    if (!best || d < best.distanceKm) {
      best = { camp, distanceKm: Math.round(d * 10) / 10 };
    }
  }
  return best;
}

function parseDateTokens(text: string, now = new Date()): { startDate: Date; endDate: Date; dateLabel: string } {
  const lower = text.toLowerCase();

  // Explicit ISO YYYY-MM-DD dates (1 or 2 occurrences)
  const isoMatches = text.match(/\b(20\d{2}-\d{2}-\d{2})\b/g);
  if (isoMatches && isoMatches.length >= 2) {
    const s = new Date(`${isoMatches[0]}T00:00:00.000Z`);
    const e = new Date(`${isoMatches[1]}T23:59:59.999Z`);
    if (!isNaN(s.getTime()) && !isNaN(e.getTime())) {
      const [startDate, endDate] = s <= e ? [s, e] : [e, s];
      return {
        startDate,
        endDate,
        dateLabel: `${startDate.toISOString().slice(0, 10)} to ${endDate.toISOString().slice(0, 10)}`,
      };
    }
  } else if (isoMatches && isoMatches.length === 1) {
    const s = new Date(`${isoMatches[0]}T00:00:00.000Z`);
    if (!isNaN(s.getTime())) {
      const endDate = new Date(now);
      endDate.setHours(23, 59, 59, 999);
      return {
        startDate: s,
        endDate,
        dateLabel: `${s.toISOString().slice(0, 10)} to ${endDate.toISOString().slice(0, 10)}`,
      };
    }
  }

  // DD/MM/YYYY format
  const dmyMatches = text.match(/\b(\d{2})\/(\d{2})\/(20\d{2})\b/g);
  if (dmyMatches && dmyMatches.length >= 2) {
    const toIso = (s: string) => {
      const [dd, mm, yyyy] = s.split('/');
      return `${yyyy}-${mm}-${dd}`;
    };
    const s = new Date(`${toIso(dmyMatches[0])}T00:00:00.000Z`);
    const e = new Date(`${toIso(dmyMatches[1])}T23:59:59.999Z`);
    if (!isNaN(s.getTime()) && !isNaN(e.getTime())) {
      const [startDate, endDate] = s <= e ? [s, e] : [e, s];
      return {
        startDate,
        endDate,
        dateLabel: `${startDate.toISOString().slice(0, 10)} to ${endDate.toISOString().slice(0, 10)}`,
      };
    }
  }

  // Relative windows: "last N days", "past N weeks", "24h", "today", "this month"
  const endDate = new Date(now);
  endDate.setHours(23, 59, 59, 999);

  const daysMatch = lower.match(/(?:last|past|in)\s+(\d{1,3})\s*(?:days?|d|jours?|أيام|يوم)/i);
  if (daysMatch) {
    const days = Math.max(1, Math.min(3650, parseInt(daysMatch[1], 10)));
    const startDate = new Date(now.getTime() - days * 86400_000);
    startDate.setHours(0, 0, 0, 0);
    return { startDate, endDate, dateLabel: `Last ${days} days` };
  }

  const weeksMatch = lower.match(/(?:last|past)\s+(\d{1,2})\s*(?:weeks?|semaines?)/i);
  if (weeksMatch) {
    const days = Math.max(1, parseInt(weeksMatch[1], 10)) * 7;
    const startDate = new Date(now.getTime() - days * 86400_000);
    startDate.setHours(0, 0, 0, 0);
    return { startDate, endDate, dateLabel: `Last ${weeksMatch[1]} weeks` };
  }

  if (/\b(24\s*h|24\s*hours?|today|aujourd'hui|اليوم)\b/i.test(lower)) {
    const startDate = new Date(now.getTime() - 24 * 3600_000);
    return { startDate, endDate, dateLabel: 'Last 24 hours' };
  }

  if (/\b(this\s*month|current\s*month|ce\s*mois|هذا\s*الشهر)\b/i.test(lower)) {
    const startDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0));
    return { startDate, endDate, dateLabel: 'Current month' };
  }

  if (/\b(7d|week|semaine|أسبوع)\b/i.test(lower)) {
    const startDate = new Date(now.getTime() - 7 * 86400_000);
    startDate.setHours(0, 0, 0, 0);
    return { startDate, endDate, dateLabel: 'Last 7 days' };
  }

  const startDate = new Date(now.getTime() - 30 * 86400_000);
  startDate.setHours(0, 0, 0, 0);
  return { startDate, endDate, dateLabel: 'Last 30 days' };
}

function normalizeTargetStatus(raw: string): 'Active' | 'Potential Mortality' | 'Inactive' | 'Static test' | 'Dead' | null {
  const s = raw.toLowerCase().trim();
  if (/potential[\s_]*mortality|mortality|موت محتمل/.test(s)) return 'Potential Mortality';
  if (/static[\s_]*test|static|اختبار/.test(s)) return 'Static test';
  if (/inactive|غير نشط|متوقف/.test(s)) return 'Inactive';
  if (/dead|deceased|نافق|ميت/.test(s)) return 'Dead';
  if (/active|alive|حي|نشط/.test(s)) return 'Active';
  return null;
}

function extractKeyedString(prompt: string, keys: string[]): string | undefined {
  for (const k of keys) {
    const quoted = prompt.match(new RegExp(`(?:${k})\\s*[:=]?\\s*"([^"]+)"`, 'i'));
    if (quoted?.[1]) return quoted[1].trim();
    const unquoted = prompt.match(
      new RegExp(`(?:${k})\\s*(?:to|is|=|:)?\\s+([A-Za-z0-9_.\\/-]+(?:\\s+[A-Za-z0-9_.\\/-]+){0,2})`, 'i')
    );
    if (unquoted?.[1]) {
      return unquoted[1]
        .replace(/\b(?:status|model|battery|voltage|region|site|location|sex|species|lat|lon|to|with)\b.*$/i, '')
        .trim();
    }
  }
  return undefined;
}

export function parseAppAction(
  prompt: string,
  context: {
    transmitters: Transmitter[];
    birds: Bird[];
    garminTracks: GarminTrack[];
  },
  matchedPlatformId?: string,
  matchedGpx?: string
): AiAppAction | null {
  const lower = prompt.toLowerCase();

  // 1. Resolve alerts
  if (/\b(resolve|clear|close|dismiss|حل)\b/i.test(lower) && /\b(alert|alerts|تنبيه|إنذار)\b/i.test(lower)) {
    const targetPtt = matchedPlatformId;
    return {
      actionType: 'resolve_alerts',
      destructive: false,
      title: targetPtt ? `Resolve Alerts for PTT ${targetPtt}` : 'Resolve All Active Alerts',
      summary: targetPtt
        ? `Mark all active alerts for transmitter **${targetPtt}** as resolved.`
        : 'Mark **all active alerts** in the system as resolved.',
      targetId: targetPtt,
      payload: { platformId: targetPtt, resolveAll: !targetPtt },
    };
  }

  // Match Bird by ring_id or explicit ring token
  let matchedBird: Bird | undefined;
  for (const b of context.birds) {
    if (b.ring_id && lower.includes(b.ring_id.toLowerCase())) {
      matchedBird = b;
      break;
    }
  }

  const matchedTx = matchedPlatformId
    ? context.transmitters.find((t) => normalizePttId(t.platform_id) === normalizePttId(matchedPlatformId))
    : undefined;

  // 2. Link / Assign transmitter to bird
  if (/\b(assign|link|connect|pair|ربط|تعيين)\b/i.test(lower) && matchedTx && matchedBird) {
    return {
      actionType: 'assign_bird',
      destructive: false,
      title: `Assign PTT ${matchedTx.platform_id} → Bird ${matchedBird.ring_id}`,
      summary: `Link transmitter **${matchedTx.platform_id}** to bird **${matchedBird.ring_id || matchedBird.id}**.`,
      targetId: matchedTx.platform_id,
      transmitterDocId: matchedTx.id,
      birdDocId: matchedBird.id,
      payload: { transmitterId: matchedTx.id, birdId: matchedBird.id },
    };
  }

  const isDelete = /\b(delete|remove|erase|drop|حذف|إزالة)\b/i.test(lower);
  const isAdd = /\b(add|create|new|register|insert|إضافة|تسجيل)\b/i.test(lower);
  const isUpdate = /\b(update|edit|modify|change|set|mark|rename|تعديل|تحديث|تغيير)\b/i.test(lower);

  const mentionsTx = /\b(transmitter|ptt|device|tracker|collar|جهاز)\b/i.test(lower);
  const mentionsBird = /\b(bird|ring|houbara|طائر|حجل)\b/i.test(lower);
  const mentionsGpx = /\b(gpx|garmin|track)\b/i.test(lower);

  // 3. Delete Actions
  if (isDelete) {
    if ((mentionsGpx || matchedGpx) && !matchedTx && !matchedBird) {
      const gpx = context.garminTracks.find((g) => g.id === matchedGpx) || context.garminTracks[0];
      if (gpx) {
        return {
          actionType: 'delete_gpx',
          destructive: true,
          title: `Delete Garmin GPX: ${gpx.name}`,
          summary: `Permanently delete Garmin GPX track **${gpx.name}** (${gpx.distanceKm} km) from Firestore and Live Map.`,
          targetId: gpx.id,
          gpxTrackId: gpx.id,
          payload: { trackId: gpx.id, name: gpx.name },
        };
      }
    }

    if (mentionsBird && (matchedBird || !mentionsTx)) {
      if (matchedBird) {
        return {
          actionType: 'delete_bird',
          destructive: true,
          title: `Delete Bird ${matchedBird.ring_id || matchedBird.id}`,
          summary: `Permanently remove bird **${matchedBird.ring_id || matchedBird.id}** (${matchedBird.species}) from Database.`,
          targetId: matchedBird.ring_id || matchedBird.id,
          birdDocId: matchedBird.id,
          payload: { birdId: matchedBird.id, ringId: matchedBird.ring_id },
        };
      }
    }

    if (matchedTx || (mentionsTx && matchedPlatformId)) {
      if (matchedTx) {
        return {
          actionType: 'delete_transmitter',
          destructive: true,
          title: `Delete Transmitter PTT ${matchedTx.platform_id}`,
          summary: `Permanently remove transmitter **${matchedTx.platform_id}** (${matchedTx.model}) from Firestore Database.`,
          targetId: matchedTx.platform_id,
          transmitterDocId: matchedTx.id,
          payload: { docId: matchedTx.id, platformId: matchedTx.platform_id },
        };
      }
    }
  }

  // 4. Add Actions
  if (isAdd) {
    if (mentionsBird && !mentionsTx) {
      const ringMatch = prompt.match(/\b([A-Z]{1,4}-\d{4}-\d{1,5}|[A-Z0-9]{2,6}-\d{2,5})\b/i);
      const ringId =
        extractKeyedString(prompt, ['ring(?:_id)?']) ||
        (ringMatch ? ringMatch[1].toUpperCase() : undefined) ||
        `HB-${new Date().getFullYear()}-${Math.floor(100 + Math.random() * 900)}`;

      const sexMatch = lower.match(/\b(male|female|sex\s*[:=]?\s*[mf])\b/i);
      const sex: 'M' | 'F' = sexMatch
        ? sexMatch[1].toLowerCase().startsWith('f') || sexMatch[1].toLowerCase().endsWith('f')
          ? 'F'
          : 'M'
        : 'M';

      const coordMatch = prompt.match(/(-?\d{1,2}\.\d{2,6})\s*[,\s]\s*(-?\d{1,3}\.\d{2,6})/);
      const releaseLat = coordMatch ? coordMatch[1] : '40.8397';
      const releaseLon = coordMatch ? coordMatch[2] : '66.4387';
      const species = extractKeyedString(prompt, ['species']) || 'Asian Houbara Bustard';
      const releaseLocation =
        extractKeyedString(prompt, ['location', 'site', 'region']) || 'Kyzylkum / Central Asia';

      return {
        actionType: 'add_bird',
        destructive: false,
        title: `Add Bird: ${ringId}`,
        summary: `Create bird **${ringId}** · Species: **${species}** · Sex: **${sex}** · Release: **${releaseLocation}** (\`${releaseLat}, ${releaseLon}\`).`,
        targetId: ringId,
        payload: {
          ring_id: ringId,
          species,
          sex,
          release_location: releaseLocation,
          release_lat: releaseLat,
          release_lon: releaseLon,
        },
      };
    }

    if (mentionsTx && matchedPlatformId) {
      const model = extractKeyedString(prompt, ['model']) || 'SolarPTT';
      const region = extractKeyedString(prompt, ['region']) || 'Central Asia';
      const site = extractKeyedString(prompt, ['site', 'location']) || '';
      const voltMatch = prompt.match(/(?:battery|volt(?:age)?)\s*[:=]?\s*(\d(?:\.\d{1,2})?)/i);
      const batteryVoltage = voltMatch ? Number(voltMatch[1]) : 4.0;
      const targetStatus = normalizeTargetStatus(prompt) || 'Active';

      return {
        actionType: 'add_transmitter',
        destructive: false,
        title: `Add Transmitter: PTT ${matchedPlatformId}`,
        summary: `Register transmitter **${matchedPlatformId}** · Model: **${model}** · Status: **${targetStatus}** · Battery: **${batteryVoltage}V**.`,
        targetId: matchedPlatformId,
        payload: {
          platform_id: matchedPlatformId,
          model,
          status: targetStatus === 'Active' ? 'active' : targetStatus.toLowerCase(),
          derived_status: targetStatus,
          battery_voltage: batteryVoltage,
          program_region: region,
          site_location: site,
          duty_cycle: '12h ON/12h OFF',
        },
      };
    }
  }

  // 5. Update Actions
  if (isUpdate && (matchedTx || matchedBird)) {
    if (matchedBird && (mentionsBird || !matchedTx)) {
      const updates: Record<string, any> = {};
      const species = extractKeyedString(prompt, ['species']);
      if (species) updates.species = species;
      const releaseLoc = extractKeyedString(prompt, ['location', 'site', 'region']);
      if (releaseLoc) updates.release_location = releaseLoc;
      if (/\b(female|sex\s*[:=]?\s*f)\b/i.test(lower)) updates.sex = 'F';
      else if (/\b(male|sex\s*[:=]?\s*m)\b/i.test(lower)) updates.sex = 'M';

      if (Object.keys(updates).length > 0) {
        return {
          actionType: 'update_bird',
          destructive: false,
          title: `Update Bird ${matchedBird.ring_id || matchedBird.id}`,
          summary: `Update bird **${matchedBird.ring_id || matchedBird.id}**: ${Object.entries(updates)
            .map(([k, v]) => `${k} → **${v}**`)
            .join(', ')}.`,
          targetId: matchedBird.ring_id || matchedBird.id,
          birdDocId: matchedBird.id,
          payload: updates,
        };
      }
    }

    if (matchedTx) {
      const updates: Record<string, any> = {};
      const targetStatus = normalizeTargetStatus(prompt);
      if (targetStatus) updates.targetStatus = targetStatus;
      const voltMatch = prompt.match(/(?:battery|volt(?:age)?)\s*(?:to|is|=|:)?\s*(\d(?:\.\d{1,2})?)/i);
      if (voltMatch) updates.battery_voltage = Number(voltMatch[1]);
      const model = extractKeyedString(prompt, ['model']);
      if (model) updates.model = model;
      const region = extractKeyedString(prompt, ['region']);
      if (region) updates.program_region = region;
      const site = extractKeyedString(prompt, ['site', 'location']);
      if (site) updates.site_location = site;

      if (Object.keys(updates).length > 0) {
        return {
          actionType: 'update_transmitter',
          destructive: false,
          title: `Update PTT ${matchedTx.platform_id}`,
          summary: `Update transmitter **${matchedTx.platform_id}**: ${Object.entries(updates)
            .map(([k, v]) => `${k === 'targetStatus' ? 'Status' : k} → **${v}**`)
            .join(', ')}.`,
          targetId: matchedTx.platform_id,
          transmitterDocId: matchedTx.id,
          payload: updates,
        };
      }
    }
  }

  return null;
}

export function parseAiIntent(
  prompt: string,
  context: {
    transmitters: Transmitter[];
    birds: Bird[];
    garminTracks: GarminTrack[];
  },
  now = new Date()
): ParsedAiIntent {
  const lower = prompt.toLowerCase();
  const { startDate, endDate, dateLabel } = parseDateTokens(prompt, now);

  // Match known PTT ID or Bird Ring ID
  let matchedPlatformId: string | undefined;
  const knownIds = new Set(context.transmitters.map((t) => normalizePttId(t.platform_id)));

  // Look for explicit numeric tokens (4-7 digits)
  const digitTokens = prompt.match(/\b\d{4,7}\b/g) || [];
  for (const tok of digitTokens) {
    const norm = normalizePttId(tok);
    if (knownIds.has(norm)) {
      matchedPlatformId = norm;
      break;
    }
  }
  // If user typed a plausible 5-6 digit ID even if transmitter list is partial
  if (!matchedPlatformId && digitTokens.length > 0) {
    const candidate = digitTokens.find((tok) => !/^20\d{2}$/.test(tok));
    if (candidate) matchedPlatformId = normalizePttId(candidate);
  }

  // Or match by Bird ring_id
  if (!matchedPlatformId) {
    for (const b of context.birds) {
      if (b.ring_id && lower.includes(b.ring_id.toLowerCase())) {
        const linkedTx = context.transmitters.find(
          (t) => String(t.bird_id) === String(b.id) || String(t.bird_id) === String(b.ring_id)
        );
        if (linkedTx) {
          matchedPlatformId = normalizePttId(linkedTx.platform_id);
          break;
        }
      }
    }
  }

  // Match Garmin GPX track by name/fileName
  let matchedGpx: string | undefined;
  for (const track of context.garminTracks) {
    const n = (track.name || '').toLowerCase();
    const fn = (track.fileName || '').toLowerCase().replace(/\.gpx$/i, '');
    if ((n && n.length > 2 && lower.includes(n)) || (fn && fn.length > 2 && lower.includes(fn))) {
      matchedGpx = track.id;
      break;
    }
  }

  // Match Field Camp
  let matchedCampId: string | undefined;
  for (const camp of FIXED_FIELD_CAMPS) {
    const en = (camp.nameEn || '').toLowerCase().replace(' camp', '');
    if (
      lower.includes(camp.name.toLowerCase()) ||
      (en && lower.includes(en)) ||
      (camp.id === 'el_bnoud_camp' && lower.includes('bnoud'))
    ) {
      matchedCampId = camp.id;
      break;
    }
  }

  // Format preference
  let format: ParsedAiIntent['format'] = 'summary';
  if (/\b(excel|xlsx|spreadsheet|csv)\b/i.test(lower)) format = 'excel';
  else if (/\b(qgis|map\s*report|map\s*reports|map\s*pdf|carte|خريطة)\b/i.test(lower)) format = 'qgis';
  else if (/\b(pdf|print|document)\b/i.test(lower)) format = 'pdf';

  // Extract all matching Bird/PTT IDs in prompt order (supports multiple comma/space separated IDs)
  const extractedPlatformIds: string[] = [];
  const pushPlatformId = (id: string) => {
    const clean = normalizePttId(id);
    if (clean && !extractedPlatformIds.includes(clean)) {
      extractedPlatformIds.push(clean);
    }
  };
  const allDigitTokens = prompt.match(/\b\d{4,7}\b/g) || [];
  for (const tok of allDigitTokens) {
    if (/^20\d{2}$/.test(tok)) continue; // skip calendar years like 2024..2026
    const norm = normalizePttId(tok);
    const knownTx = context.transmitters.find((t) => normalizePttId(t.platform_id) === norm);
    if (knownTx || !matchedPlatformId || allDigitTokens.length > 1) {
      pushPlatformId(norm);
    }
  }
  const ringMatches = prompt.match(/\b[A-Z]{1,4}[-_]\d{2,4}[-_]\d{1,5}\b/gi) || [];
  for (const rTok of ringMatches) {
    const bird = context.birds.find((b) => String(b.ring_id || '').toLowerCase() === rTok.toLowerCase());
    if (bird) {
      const linkedTx = context.transmitters.find(
        (t) => t.bird_id === bird.id || t.id === bird.assigned_transmitter_id
      );
      if (linkedTx) pushPlatformId(linkedTx.platform_id);
    }
  }
  if (matchedPlatformId) pushPlatformId(matchedPlatformId);
  const finalPlatformIds =
    extractedPlatformIds.length > 0
      ? extractedPlatformIds
      : matchedPlatformId
        ? [matchedPlatformId]
        : [];

  // Detect optional zone & cover preference in QGIS map requests
  let detectedZone: QgisZoneSpec | undefined;
  if (/\b(almaty|ألماتي|الماتي)\b/i.test(lower)) {
    detectedZone = { id: 'almaty', label: 'Almaty Zone', category: 'almaty' };
  } else if (/\b(zhezqazgan|zhezkazgan|jezkazgan|جيزكازغان)\b/i.test(lower)) {
    detectedZone = { id: 'zhezqazgan', label: 'Zhezqazgan Zone', category: 'zhezqazgan' };
  } else if (/\b(uzbekistan|navoiy|kyzylkum|أوزبكستان)\b/i.test(lower)) {
    detectedZone = { id: 'uzbekistan', label: 'Uzbekistan Zone', category: 'custom' };
  } else if (/\b(el\s*bnoud|bnoud|algeria|البنود)\b/i.test(lower)) {
    detectedZone = { id: 'el_bnoud', label: 'El Bnoud Zone', category: 'custom' };
  } else if (/\b(auto\s*zone|bird\s*region)\b/i.test(lower)) {
    detectedZone = { id: 'auto', label: 'Auto (Bird Region)', category: 'custom' };
  }

  const wantsNoCover = /\b(without\s*cover|no\s*cover|skip\s*cover|بدون\s*غلاف)\b/i.test(lower);
  const wantsCover = wantsNoCover
    ? false
    : /\b(with\s*cover|cover\s*page|cover|غلاف)\b/i.test(lower)
      ? true
      : undefined;

  const explicitlyQgisPhrase =
    /\b(qgis|map\s*report|map\s*reports|map\s*pdf|carte|خريطة)\b/i.test(lower) ||
    (/\b(produce|send|make|generate|create)\b/i.test(lower) && /\b(map|qgis)\b/i.test(lower));

  const wantsQgisMapReport =
    (finalPlatformIds.length > 0 && explicitlyQgisPhrase) ||
    (explicitlyQgisPhrase && !/\b(gpx|garmin|fleet)\b/i.test(lower));

  if (wantsQgisMapReport) {
    return {
      type: 'generate_qgis_pdf',
      platformId: finalPlatformIds[0] || matchedPlatformId,
      platformIds: finalPlatformIds,
      qgisZone: detectedZone,
      includeCover: wantsCover,
      format: 'qgis',
      startDate,
      endDate,
      dateLabel,
    };
  }

  // Check CRUD / app action intents before general reporting/analysis
  const parsedAction = parseAppAction(prompt, context, matchedPlatformId, matchedGpx);
  if (parsedAction) {
    return {
      type: 'app_action',
      platformId: matchedPlatformId,
      gpxTrackNameOrId: matchedGpx,
      startDate,
      endDate,
      dateLabel,
      appAction: parsedAction,
    };
  }

  const wantsGpx =
    Boolean(matchedGpx) ||
    /\b(gpx|garmin|drivesmart|off-road|road track|ground track)\b/i.test(lower);
  const wantsReport =
    /\b(report|rapport|make report|generate report|produce report|export|تقرير|إنشاء تقرير)\b/i.test(lower) ||
    format === 'pdf' ||
    format === 'excel' ||
    format === 'qgis';

  if (wantsReport) {
    return {
      type: 'generate_report',
      platformId: matchedPlatformId,
      gpxTrackNameOrId: matchedGpx,
      isBirdReport: Boolean(matchedPlatformId),
      isGpxReport: wantsGpx,
      format: format === 'summary' ? 'pdf' : format,
      startDate,
      endDate,
      dateLabel,
    };
  }

  if (wantsGpx) {
    return {
      type: 'analyze_gpx',
      gpxTrackNameOrId: matchedGpx || context.garminTracks[0]?.id,
      startDate,
      endDate,
      dateLabel,
    };
  }

  if (/\b(battery|batterie|voltage|volt|low power|بطارية)\b/i.test(lower)) {
    return { type: 'low_battery', platformId: matchedPlatformId, startDate, endDate, dateLabel };
  }

  if (/\b(alert|alerts|mortality|dead|warning|anomal|إنذار|تنبيه|وفيات)\b/i.test(lower)) {
    return { type: 'alerts_summary', platformId: matchedPlatformId, startDate, endDate, dateLabel };
  }

  if (matchedCampId || /\b(camp|camps|مخيم|مخيمات)\b/i.test(lower)) {
    return { type: 'camp_query', campId: matchedCampId, startDate, endDate, dateLabel };
  }

  if (matchedPlatformId || /\b(analy[sz]e|track|bird|ptt|migration|flight|speed|حلل|مسار|طائر)\b/i.test(lower)) {
    if (matchedPlatformId) {
      return { type: 'analyze_bird', platformId: matchedPlatformId, startDate, endDate, dateLabel };
    }
    return { type: 'fleet_summary', startDate, endDate, dateLabel };
  }

  if (/\b(fleet|status|summary|overview|healthy|total|كم|الأسطول|ملخص)\b/i.test(lower)) {
    return { type: 'fleet_summary', startDate, endDate, dateLabel };
  }

  return { type: 'general_qa', startDate, endDate, dateLabel };
}

export function analyzeBirdTrackMetrics(params: {
  platformId: string;
  rawFixes: any[];
  transmitter?: Transmitter;
  bird?: Bird;
  alerts?: Alert[];
  startDate: Date;
  endDate: Date;
}): BirdTrackAnalysis {
  const { platformId, rawFixes, transmitter, bird, alerts = [], startDate, endDate } = params;
  const startMs = startDate.getTime();
  const endMs = endDate.getTime();

  // Deduplicate & sort chronologically inside [startMs, endMs]
  const dedup = new Map<string, {
    lat: number;
    lon: number;
    tsMs: number;
    timestamp: string;
    locType: 'GPS' | 'DOPPLER';
    lc: string;
    speedKmh: number;
    battery?: number;
    temp?: number;
  }>();

  for (const p of rawFixes) {
    const lat = Number(p.lat ?? p.latitude);
    const lon = Number(p.lon ?? p.longitude);
    if (!isValidCoordinate(lat, lon)) continue;
    const tsMs = safeParseTimestamp(p.timestamp || p.locationDate || p.msgDate);
    if (isNaN(tsMs) || tsMs < startMs || tsMs > endMs) continue;

    const lcRaw = String(p.lc || p.locationClass || (p.locationType === 'GPS' ? 'GPS' : 'Unknown')).trim();
    const locType = classifyLocationType(lcRaw, p.locationType, p.satellite);
    const key = `${tsMs}_${lat.toFixed(4)}_${lon.toFixed(4)}`;
    const existing = dedup.get(key);
    // Prefer GPS fix on exact same timestamp+coord
    if (!existing || (existing.locType === 'DOPPLER' && locType === 'GPS')) {
      dedup.set(key, {
        lat,
        lon,
        tsMs,
        timestamp: new Date(tsMs).toISOString(),
        locType,
        lc: locType === 'GPS' ? 'GPS' : lcRaw || 'Unknown',
        speedKmh: Number(p.speed_kmh) || 0,
        battery: typeof p.battery_voltage === 'number' ? p.battery_voltage : undefined,
        temp: typeof p.temperature_c === 'number' ? p.temperature_c : undefined,
      });
    }
  }

  const fixes = Array.from(dedup.values()).sort((a, b) => a.tsMs - b.tsMs);

  let gpsCount = 0;
  let dopplerCount = 0;
  const locationClasses: Record<string, number> = {};
  const activeDayKeys = new Set<string>();

  let totalPathKm = 0;
  let maxStepSpeedKmh = 0;
  let implausibleJumpCount = 0;
  let minTempC: number | undefined;
  let maxTempC: number | undefined;

  const stopovers: StopoverCluster[] = [];
  let clusterStartIdx = 0;

  for (let i = 0; i < fixes.length; i++) {
    const f = fixes[i];
    if (f.locType === 'GPS') gpsCount++;
    else dopplerCount++;

    locationClasses[f.lc] = (locationClasses[f.lc] || 0) + 1;
    activeDayKeys.add(f.timestamp.slice(0, 10));

    if (typeof f.temp === 'number' && !isNaN(f.temp)) {
      minTempC = minTempC === undefined ? f.temp : Math.min(minTempC, f.temp);
      maxTempC = maxTempC === undefined ? f.temp : Math.max(maxTempC, f.temp);
    }

    if (i > 0) {
      const prev = fixes[i - 1];
      const stepKm = haversineKm(prev.lat, prev.lon, f.lat, f.lon);
      const dtHours = Math.max(0.01, (f.tsMs - prev.tsMs) / 3600_000);
      const stepSpeed = stepKm / dtHours;

      if (stepSpeed > 120 && stepKm > 15) {
        implausibleJumpCount++;
      } else {
        totalPathKm += stepKm;
        if (stepSpeed > maxStepSpeedKmh) maxStepSpeedKmh = stepSpeed;
      }
      f.speedKmh = Math.round(stepSpeed * 10) / 10;

      // Stopover detection: consecutive fixes within 1.5 km spanning >= 24h
      const distFromClusterStart = haversineKm(
        fixes[clusterStartIdx].lat,
        fixes[clusterStartIdx].lon,
        f.lat,
        f.lon
      );
      if (distFromClusterStart > 1.5) {
        const durHours = (fixes[i - 1].tsMs - fixes[clusterStartIdx].tsMs) / 3600_000;
        if (durHours >= 24 && i - clusterStartIdx >= 3) {
          stopovers.push({
            lat: fixes[clusterStartIdx].lat,
            lon: fixes[clusterStartIdx].lon,
            startIso: fixes[clusterStartIdx].timestamp,
            endIso: fixes[i - 1].timestamp,
            durationHours: Math.round(durHours * 10) / 10,
            fixCount: i - clusterStartIdx,
          });
        }
        clusterStartIdx = i;
      }
    }
  }

  if (fixes.length > 0) {
    const lastIdx = fixes.length - 1;
    const durHours = (fixes[lastIdx].tsMs - fixes[clusterStartIdx].tsMs) / 3600_000;
    if (durHours >= 24 && lastIdx - clusterStartIdx + 1 >= 3) {
      stopovers.push({
        lat: fixes[clusterStartIdx].lat,
        lon: fixes[clusterStartIdx].lon,
        startIso: fixes[clusterStartIdx].timestamp,
        endIso: fixes[lastIdx].timestamp,
        durationHours: Math.round(durHours * 10) / 10,
        fixCount: lastIdx - clusterStartIdx + 1,
      });
    }
  }

  const startFix = fixes[0]
    ? { lat: fixes[0].lat, lon: fixes[0].lon, timestamp: fixes[0].timestamp }
    : undefined;
  const endFix = fixes.length > 0
    ? { lat: fixes[fixes.length - 1].lat, lon: fixes[fixes.length - 1].lon, timestamp: fixes[fixes.length - 1].timestamp }
    : undefined;

  const netDisplacementKm =
    startFix && endFix ? haversineKm(startFix.lat, startFix.lon, endFix.lat, endFix.lon) : 0;
  const netBearingDeg =
    startFix && endFix && netDisplacementKm > 0.05
      ? Math.round(computeBearingDeg(startFix.lat, startFix.lon, endFix.lat, endFix.lon))
      : null;

  const totalSpanHours =
    fixes.length >= 2 ? Math.max(1, (fixes[fixes.length - 1].tsMs - fixes[0].tsMs) / 3600_000) : 1;

  const activeAlertsCount = alerts.filter(
    (a) =>
      a.status === 'active' &&
      normalizePttId(a.transmitter_id) === normalizePttId(platformId)
  ).length;

  return {
    platformId: normalizePttId(platformId),
    birdRingId: bird?.ring_id,
    species: bird?.species || 'Asian Houbara Bustard',
    status: transmitter?.derived_status || transmitter?.status || 'Unknown',
    batteryVoltage: transmitter?.battery_voltage,
    startDateIso: startDate.toISOString(),
    endDateIso: endDate.toISOString(),
    totalFixes: fixes.length,
    gpsCount,
    dopplerCount,
    gpsPercent: fixes.length > 0 ? Math.round((gpsCount / fixes.length) * 1000) / 10 : 0,
    locationClasses,
    totalPathKm: Math.round(totalPathKm * 100) / 100,
    netDisplacementKm: Math.round(netDisplacementKm * 100) / 100,
    straightnessRatio:
      totalPathKm > 0.1 ? Math.round((netDisplacementKm / totalPathKm) * 100) / 100 : 1,
    netBearingDeg,
    compassDirection: bearingToCompass(netBearingDeg),
    avgSpeedKmh: Math.round((totalPathKm / totalSpanHours) * 100) / 100,
    maxStepSpeedKmh: Math.round(maxStepSpeedKmh * 10) / 10,
    implausibleJumpCount,
    activeDays: activeDayKeys.size,
    stopovers,
    startFix,
    endFix,
    nearestCampStart: startFix ? findNearestFieldCamp(startFix.lat, startFix.lon) : undefined,
    nearestCampEnd: endFix ? findNearestFieldCamp(endFix.lat, endFix.lon) : undefined,
    minTempC,
    maxTempC,
    activeAlertsCount,
    sortedFixes: fixes.map(({ lat, lon, timestamp, locType, lc, speedKmh, battery }) => ({
      lat,
      lon,
      timestamp,
      locType,
      lc,
      speedKmh,
      battery,
    })),
  };
}

export function analyzeGarminTrackMetrics(track: GarminTrack): GarminTrackAnalysis {
  const segments = reconstructTrackSegments(track);
  let totalGroundDistanceKm = 0;
  let minEle: number | null = null;
  let maxEle: number | null = null;
  let elevationGainM = 0;
  let prevEle: number | null = null;

  const segSummaries: GarminSegmentSummary[] = [];
  for (let sIdx = 0; sIdx < segments.length; sIdx++) {
    const seg = segments[sIdx];
    if (seg.length === 0) continue;
    let segDist = 0;
    for (let i = 0; i < seg.length; i++) {
      const pt = seg[i];
      if (typeof pt.ele === 'number' && !isNaN(pt.ele)) {
        minEle = minEle === null ? pt.ele : Math.min(minEle, pt.ele);
        maxEle = maxEle === null ? pt.ele : Math.max(maxEle, pt.ele);
        if (prevEle !== null && pt.ele > prevEle) {
          elevationGainM += pt.ele - prevEle;
        }
        prevEle = pt.ele;
      }
      if (i > 0) {
        segDist += haversineKm(seg[i - 1].lat, seg[i - 1].lon, pt.lat, pt.lon);
      }
    }
    totalGroundDistanceKm += segDist;
    segSummaries.push({
      index: sIdx + 1,
      pointCount: seg.length,
      distanceKm: Math.round(segDist * 100) / 100,
      startTime: seg.find((p) => p.time)?.time,
      endTime: [...seg].reverse().find((p) => p.time)?.time,
      startCoord: [seg[0].lat, seg[0].lon],
      endCoord: [seg[seg.length - 1].lat, seg[seg.length - 1].lon],
    });
  }

  const allPts = segments.flat();
  const startCoord: [number, number] | undefined = allPts[0]
    ? [allPts[0].lat, allPts[0].lon]
    : track.waypoints?.[0]
      ? [track.waypoints[0].lat, track.waypoints[0].lon]
      : undefined;
  const endCoord: [number, number] | undefined =
    allPts.length > 0 ? [allPts[allPts.length - 1].lat, allPts[allPts.length - 1].lon] : startCoord;

  const startTime = track.startTime || allPts.find((p) => p.time)?.time;
  const endTime = track.endTime || [...allPts].reverse().find((p) => p.time)?.time;

  let durationHours: number | null = null;
  let avgSpeedKmh: number | null = null;
  if (startTime && endTime) {
    const sMs = new Date(startTime).getTime();
    const eMs = new Date(endTime).getTime();
    if (!isNaN(sMs) && !isNaN(eMs) && eMs > sMs) {
      durationHours = Math.round(((eMs - sMs) / 3600_000) * 100) / 100;
      if (durationHours > 0.01) {
        avgSpeedKmh = Math.round((totalGroundDistanceKm / durationHours) * 10) / 10;
      }
    }
  }

  return {
    trackId: track.id,
    name: track.name,
    fileName: track.fileName,
    pointCount: track.pointCount || allPts.length,
    waypointCount: (track.waypoints || []).length,
    segmentCount: segSummaries.length,
    totalGroundDistanceKm: Math.round(totalGroundDistanceKm * 100) / 100,
    interSegmentGapCount: Math.max(0, segSummaries.length - 1),
    durationHours,
    avgSpeedKmh,
    minElevationM: minEle !== null ? Math.round(minEle) : null,
    maxElevationM: maxEle !== null ? Math.round(maxEle) : null,
    elevationGainM: minEle !== null ? Math.round(elevationGainM) : null,
    startTime,
    endTime,
    startCoord,
    endCoord,
    nearestCamp: endCoord ? findNearestFieldCamp(endCoord[0], endCoord[1]) : undefined,
    roadEnhancedAt: track.roadEnhancedAt,
    roadSnappedSegments: track.roadSnappedSegments,
    segments: segSummaries,
    waypoints: (track.waypoints || []).map((w, i) => ({
      name: w.name || `Waypoint ${i + 1}`,
      lat: w.lat,
      lon: w.lon,
      ele: w.ele,
      desc: w.desc,
    })),
  };
}

export function buildFleetSummary(params: {
  transmitters: Transmitter[];
  birds: Bird[];
  alerts: Alert[];
  positions: Position[];
}): FleetSummaryMetrics {
  const { transmitters, birds, alerts, positions } = params;
  let activeCount = 0;
  let staticTestCount = 0;
  let mortalityCount = 0;
  let inactiveCount = 0;
  let deadCount = 0;

  const lowBatteryTransmitters: Array<{ platformId: string; voltage: number; status: string }> = [];
  const criticalBatteryTransmitters: Array<{ platformId: string; voltage: number; status: string }> = [];
  const flaggedMortalityOrDead: Array<{ platformId: string; status: string; lastFix?: string }> = [];

  for (const t of transmitters) {
    const pid = normalizePttId(t.platform_id);
    if (pid === '36130') continue;
    const raw = (t.derived_status || t.status || '').trim().toLowerCase();

    if (raw === 'active') activeCount++;
    else if (raw === 'static test' || raw === 'static_test') staticTestCount++;
    else if (raw === 'potential mortality' || raw === 'potential_mortality') {
      mortalityCount++;
      flaggedMortalityOrDead.push({ platformId: pid, status: 'Potential Mortality', lastFix: t.last_fix });
    } else if (raw === 'inactive') inactiveCount++;
    else if (raw === 'dead') {
      deadCount++;
      flaggedMortalityOrDead.push({ platformId: pid, status: 'Dead', lastFix: t.last_fix });
    }

    if (typeof t.battery_voltage === 'number' && t.battery_voltage > 0 && raw !== 'dead') {
      if (t.battery_voltage < 3.6) {
        criticalBatteryTransmitters.push({
          platformId: pid,
          voltage: t.battery_voltage,
          status: t.derived_status || t.status,
        });
      } else if (t.battery_voltage < 3.8) {
        lowBatteryTransmitters.push({
          platformId: pid,
          voltage: t.battery_voltage,
          status: t.derived_status || t.status,
        });
      }
    }
  }

  const dayAgoMs = Date.now() - 24 * 3600_000;
  const fixesLast24h = positions.filter((p) => safeParseTimestamp(p.timestamp) >= dayAgoMs).length;

  const sysAlerts = alerts.filter((a) => a.type !== 'ticket_created');
  const activeAlertsCount = sysAlerts.filter((a) => a.status === 'active').length;
  const criticalAlertsCount = sysAlerts.filter((a) => a.status === 'active' && a.severity === 'critical').length;

  return {
    totalTransmitters: transmitters.filter((t) => normalizePttId(t.platform_id) !== '36130').length,
    activeCount,
    staticTestCount,
    mortalityCount,
    inactiveCount,
    deadCount,
    trackedBirdsCount: birds.length,
    fixesLast24h,
    activeAlertsCount,
    criticalAlertsCount,
    lowBatteryTransmitters: lowBatteryTransmitters.sort((a, b) => a.voltage - b.voltage),
    criticalBatteryTransmitters: criticalBatteryTransmitters.sort((a, b) => a.voltage - b.voltage),
    flaggedMortalityOrDead,
  };
}

export function formatBirdAnalysisMarkdown(a: BirdTrackAnalysis): string {
  const lines: string[] = [];
  lines.push(`### Bird Track Analysis — PTT \`${a.platformId}\`${a.birdRingId ? ` (Ring: **${a.birdRingId}**)` : ''}`);
  lines.push(
    `**Period:** \`${a.startDateIso.slice(0, 10)}\` to \`${a.endDateIso.slice(0, 10)}\` · **Status:** ${a.status}${
      a.batteryVoltage ? ` · **Battery:** ${a.batteryVoltage.toFixed(2)}V` : ''
    }`
  );

  if (a.totalFixes === 0) {
    lines.push('\nNo valid position fixes were found for this transmitter inside the selected period.');
    return lines.join('\n');
  }

  lines.push('\n#### Movement & Telemetry Summary');
  lines.push(`- **Total Fixes:** ${a.totalFixes} (**${a.gpsCount}** GPS / ${a.gpsPercent}% · **${a.dopplerCount}** Doppler) across **${a.activeDays}** active days`);
  lines.push(`- **Cumulative Path Distance:** **${a.totalPathKm} km** · **Net Displacement:** **${a.netDisplacementKm} km** (Straightness: ${a.straightnessRatio})`);
  lines.push(
    `- **Net Bearing:** ${a.netBearingDeg !== null ? `${a.netBearingDeg}° (${a.compassDirection})` : 'Stationary'} · **Peak Plausible Step Speed:** ${a.maxStepSpeedKmh} km/h`
  );

  if (a.startFix && a.endFix) {
    lines.push(
      `- **Start Position:** \`${a.startFix.lat.toFixed(4)}, ${a.startFix.lon.toFixed(4)}\` (${a.startFix.timestamp.slice(0, 16).replace('T', ' ')} UTC)${
        a.nearestCampStart ? ` — ${a.nearestCampStart.distanceKm} km from **${a.nearestCampStart.camp.nameEn}**` : ''
      }`
    );
    lines.push(
      `- **End Position:** \`${a.endFix.lat.toFixed(4)}, ${a.endFix.lon.toFixed(4)}\` (${a.endFix.timestamp.slice(0, 16).replace('T', ' ')} UTC)${
        a.nearestCampEnd ? ` — ${a.nearestCampEnd.distanceKm} km from **${a.nearestCampEnd.camp.nameEn}**` : ''
      }`
    );
  }

  if (a.stopovers.length > 0) {
    lines.push(`\n#### Stopover / Stationary Clusters (${a.stopovers.length})`);
    a.stopovers.slice(0, 4).forEach((s, idx) => {
      lines.push(
        `- **Stopover ${idx + 1}:** ${s.durationHours}h (${s.fixCount} fixes) near \`${s.lat.toFixed(4)}, ${s.lon.toFixed(4)}\` (${s.startIso.slice(0, 10)} → ${s.endIso.slice(0, 10)})`
      );
    });
  }

  if (a.implausibleJumpCount > 0 || a.activeAlertsCount > 0) {
    lines.push('\n#### Quality & Risk Flags');
    if (a.implausibleJumpCount > 0) {
      lines.push(`- **${a.implausibleJumpCount}** outlier jump(s) exceeding 120 km/h detected and excluded from cumulative path distance.`);
    }
    if (a.activeAlertsCount > 0) {
      lines.push(`- **${a.activeAlertsCount}** active alert(s) currently flagged on PTT \`${a.platformId}\`.`);
    }
  }

  return lines.join('\n');
}

export function formatGpxAnalysisMarkdown(a: GarminTrackAnalysis): string {
  const lines: string[] = [];
  lines.push(`### Garmin GPX Track Analysis — **${a.name}**`);
  lines.push(`**File:** \`${a.fileName}\` · **Ground Distance:** **${a.totalGroundDistanceKm} km** · **Ground Segments:** ${a.segmentCount}`);
  lines.push('\n#### Track Breakdown');
  lines.push(`- **Points & Waypoints:** ${a.pointCount} track points · ${a.waypointCount} waypoints`);
  lines.push(`- **Cross-Region Flight Gaps Excluded:** ${a.interSegmentGapCount} jump(s) (>25 km split into continuous ground segments)`);
  if (a.durationHours !== null) {
    lines.push(`- **Elapsed Time:** ${a.durationHours}h${a.avgSpeedKmh !== null ? ` · **Avg Ground Speed:** ${a.avgSpeedKmh} km/h` : ''}`);
  }
  if (a.minElevationM !== null && a.maxElevationM !== null) {
    lines.push(`- **Elevation:** ${a.minElevationM} m min → ${a.maxElevationM} m max (Total climb: +${a.elevationGainM ?? 0} m)`);
  }
  if (a.nearestCamp) {
    lines.push(`- **Nearest Field Camp:** **${a.nearestCamp.camp.nameEn}** (${a.nearestCamp.distanceKm} km away)`);
  }
  if (a.roadEnhancedAt) {
    lines.push(`- **Road Accuracy:** Enhanced via OSRM (${a.roadSnappedSegments ?? a.segmentCount} segments snapped)`);
  }
  if (a.segments.length > 0) {
    lines.push('\n#### Ground Segments');
    a.segments.slice(0, 6).forEach((seg) => {
      lines.push(`- **Segment ${seg.index}:** ${seg.distanceKm} km (${seg.pointCount} pts)`);
    });
  }
  return lines.join('\n');
}

export function formatFleetSummaryMarkdown(f: FleetSummaryMetrics): string {
  const lines: string[] = [];
  lines.push('### RAF Fleet Command Summary');
  lines.push(
    `- **Deployed Units:** ${f.totalTransmitters} PTTs · **Tracked Birds:** ${f.trackedBirdsCount} · **24h Fixes:** ${f.fixesLast24h}`
  );
  lines.push(
    `- **Status Breakdown:** **${f.activeCount}** Active · **${f.staticTestCount}** Static Test · **${f.mortalityCount}** Potential Mortality · **${f.inactiveCount}** Inactive · **${f.deadCount}** Dead`
  );
  lines.push(
    `- **Alerts:** ${f.activeAlertsCount} active (${f.criticalAlertsCount} critical) · **Low Battery:** ${f.criticalBatteryTransmitters.length} critical (<3.6V), ${f.lowBatteryTransmitters.length} low (3.6–3.79V)`
  );

  if (f.flaggedMortalityOrDead.length > 0) {
    lines.push('\n#### Flagged Units (Mortality / Dead)');
    f.flaggedMortalityOrDead.slice(0, 6).forEach((u) => {
      lines.push(`- PTT \`${u.platformId}\` — **${u.status}**`);
    });
  }

  return lines.join('\n');
}

export type AiProviderId =
  | 'gemini'
  | 'openai'
  | 'anthropic'
  | 'deepseek'
  | 'openrouter'
  | 'custom';

export interface AiProviderDefinition {
  id: AiProviderId;
  label: string;
  defaultBaseUrl: string;
  defaultModels: string[];
}

export const AI_PROVIDERS: AiProviderDefinition[] = [
  {
    id: 'gemini',
    label: 'Google Gemini',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    defaultModels: ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.0-flash'],
  },
  {
    id: 'openai',
    label: 'OpenAI',
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultModels: ['gpt-4o', 'gpt-4o-mini', 'gpt-4.1', 'o3-mini'],
  },
  {
    id: 'anthropic',
    label: 'Anthropic Claude',
    defaultBaseUrl: 'https://api.anthropic.com/v1',
    defaultModels: ['claude-sonnet-4-20250514', 'claude-3-7-sonnet-latest', 'claude-3-5-haiku-latest'],
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    defaultBaseUrl: 'https://api.deepseek.com',
    defaultModels: ['deepseek-chat', 'deepseek-reasoner'],
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    defaultModels: ['google/gemini-2.5-flash', 'openai/gpt-4o', 'anthropic/claude-sonnet-4'],
  },
  {
    id: 'custom',
    label: 'Custom (OpenAI API)',
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultModels: [],
  },
];

export interface SavedAiKeyEntry {
  id: string;
  label: string;
  provider: AiProviderId;
  model: string;
  baseUrl?: string;
  apiKey: string;
  createdAt: string;
  lastUsedAt?: string;
}

export interface AiModelSettings {
  activeProvider: AiProviderId;
  activeKeyId?: string;
  keys: Partial<Record<AiProviderId, string>>;
  models: Partial<Record<AiProviderId, string>>;
  customBaseUrl?: string;
  savedKeys?: SavedAiKeyEntry[];
}

const SYSTEM_ANALYST_PROMPT = `You are the RAF Tracking AI Analyst for the External Reserves Office (Asian Houbara Satellite Tracking & Field Operations).
Respond concisely in clear markdown (same language as the user's request — English, Arabic, or French).
Strictly rely ONLY on the telemetry facts provided below. Never invent coordinates, bird IDs, dates, or battery numbers not present in the facts. Give actionable ecological or operational insights (migration direction, stopovers, battery/mortality risk, field patrol coverage).`;

export async function enhanceWithAiProvider(params: {
  provider: AiProviderId;
  apiKey: string;
  model?: string;
  baseUrl?: string;
  userQuestion: string;
  factualSummary: string;
}): Promise<string> {
  const { provider, apiKey, model, baseUrl, userQuestion, factualSummary } = params;
  const providerDef = AI_PROVIDERS.find((p) => p.id === provider) || AI_PROVIDERS[0];
  const resolvedModel = (model || providerDef.defaultModels[0] || '').trim();
  const promptBody = `USER REQUEST:\n${userQuestion}\n\nVERIFIED TELEMETRY FACTS:\n${factualSummary}`;

  if (provider === 'gemini') {
    const geminiModel = resolvedModel || 'gemini-2.5-flash';
    const root = (baseUrl || providerDef.defaultBaseUrl).replace(/\/+$/, '');
    const endpoint = `${root}/models/${encodeURIComponent(geminiModel)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [
          {
            role: 'user',
            parts: [{ text: `${SYSTEM_ANALYST_PROMPT}\n\n${promptBody}` }],
          },
        ],
      }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Gemini HTTP ${res.status}`);
    }
    const data = await res.json();
    const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!text) throw new Error('Empty response from Gemini API.');
    return text;
  }

  if (provider === 'anthropic') {
    const root = (baseUrl || providerDef.defaultBaseUrl).replace(/\/+$/, '');
    const res = await fetch(`${root}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: JSON.stringify({
        model: resolvedModel || 'claude-sonnet-4-20250514',
        max_tokens: 1024,
        system: SYSTEM_ANALYST_PROMPT,
        messages: [{ role: 'user', content: promptBody }],
      }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error?.message || `Anthropic HTTP ${res.status}`);
    }
    const data = await res.json();
    const text = Array.isArray(data.content)
      ? data.content.map((c: any) => c?.text || '').join('').trim()
      : '';
    if (!text) throw new Error('Empty response from Anthropic API.');
    return text;
  }

  // OpenAI-compatible providers (openai, deepseek, openrouter, custom)
  if (!resolvedModel) {
    throw new Error('Model name is required for custom provider.');
  }
  const rawBase = (baseUrl || providerDef.defaultBaseUrl).replace(/\/+$/, '');
  const endpoint = rawBase.endsWith('/chat/completions')
    ? rawBase
    : `${rawBase}/chat/completions`;

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: resolvedModel,
      messages: [
        { role: 'system', content: SYSTEM_ANALYST_PROMPT },
        { role: 'user', content: promptBody },
      ],
      temperature: 0.3,
    }),
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error?.message || `${providerDef.label} HTTP ${res.status}`);
  }
  const data = await res.json();
  const text = data.choices?.[0]?.message?.content;
  if (!text) throw new Error(`Empty response from ${providerDef.label}.`);
  return text;
}

export async function enhanceWithGemini(params: {
  apiKey: string;
  userQuestion: string;
  factualSummary: string;
  model?: 'gemini-2.5-flash' | 'gemini-2.5-pro';
}): Promise<string> {
  return enhanceWithAiProvider({
    provider: 'gemini',
    apiKey: params.apiKey,
    model: params.model || 'gemini-2.5-flash',
    userQuestion: params.userQuestion,
    factualSummary: params.factualSummary,
  });
}
