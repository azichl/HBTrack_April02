import { normalizePttId } from '../../utils/formatting';

export type HistoryMode = 'preset' | 'custom';
export type HistoryPreset = 'latest' | '24h' | '7d' | '30d' | '1y';
export type LocationTypeFilter = 'All' | 'GPS' | 'Doppler';
export type LocationAccuracyFilter = 'All' | 'high' | 'medium';

export interface DatabaseAdvancedFilter {
  historyMode: HistoryMode;
  historyPreset: HistoryPreset;
  customDates: { start: string; end: string };
  selectedTransmitterIds: string[];
  locationType: LocationTypeFilter;
  locationAccuracy: LocationAccuracyFilter;
}

export function getDefaultDatabaseFilter(nowMs: number = Date.now()): DatabaseAdvancedFilter {
  const endStr = new Date(nowMs).toISOString().split('T')[0];
  const startStr = new Date(nowMs - 7 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
  return {
    historyMode: 'preset',
    historyPreset: '24h',
    customDates: { start: startStr, end: endStr },
    selectedTransmitterIds: [],
    locationType: 'All',
    locationAccuracy: 'All',
  };
}

export function isDefaultDatabaseFilter(filter: DatabaseAdvancedFilter): boolean {
  return (
    filter.historyMode === 'preset' &&
    filter.historyPreset === '24h' &&
    filter.selectedTransmitterIds.length === 0 &&
    filter.locationType === 'All' &&
    filter.locationAccuracy === 'All'
  );
}

export function resolveDatabaseWindow(
  filter: DatabaseAdvancedFilter,
  nowMs: number = Date.now()
): { latestOnly: boolean; startDate?: Date; endDate?: Date; label: string } {
  if (filter.historyMode === 'preset') {
    if (filter.historyPreset === 'latest') {
      return { latestOnly: true, label: 'Latest Only' };
    }
    const hoursMap: Record<Exclude<HistoryPreset, 'latest'>, number> = {
      '24h': 24,
      '7d': 7 * 24,
      '30d': 30 * 24,
      '1y': 365 * 24,
    };
    const labelMap: Record<Exclude<HistoryPreset, 'latest'>, string> = {
      '24h': 'Last 24h',
      '7d': 'Last 7d',
      '30d': 'Last 30d',
      '1y': 'Last 1y',
    };
    const hours = hoursMap[filter.historyPreset] ?? 24;
    return {
      latestOnly: false,
      startDate: new Date(nowMs - hours * 60 * 60 * 1000),
      endDate: new Date(nowMs),
      label: labelMap[filter.historyPreset] ?? 'Last 24h',
    };
  }

  if (filter.customDates.start && filter.customDates.end) {
    const startDate = new Date(`${filter.customDates.start}T00:00:00.000Z`);
    const endDate = new Date(`${filter.customDates.end}T23:59:59.999Z`);
    return {
      latestOnly: false,
      startDate,
      endDate,
      label: `${filter.customDates.start} → ${filter.customDates.end}`,
    };
  }

  return {
    latestOnly: false,
    startDate: new Date(nowMs - 24 * 60 * 60 * 1000),
    endDate: new Date(nowMs),
    label: 'Last 24h',
  };
}

export function parseDeviceIdsInput(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .split(/[\s,;]+/)
        .map((token) => normalizePttId(token))
        .filter((token) => Boolean(token) && token !== 'NA')
    )
  );
}

/**
 * Applies the customized Advanced Filters strictly so only records matching
 * selected dates, transmitters, location type, and Doppler accuracy appear.
 */
export function filterDatabaseRecords<
  T extends {
    pttId?: string;
    platformId?: string;
    type?: string;
    locationType?: string;
    t?: number;
    errorRadiusM?: number;
  }
>(
  records: T[],
  filter: DatabaseAdvancedFilter,
  windowBounds: { latestOnly: boolean; startDate?: Date; endDate?: Date }
): T[] {
  const idSet = new Set(filter.selectedTransmitterIds.map((id) => normalizePttId(id)));
  const startMs = !windowBounds.latestOnly && windowBounds.startDate ? windowBounds.startDate.getTime() : null;
  const endMs = !windowBounds.latestOnly && windowBounds.endDate ? windowBounds.endDate.getTime() : null;

  return records.filter((rec) => {
    if (idSet.size > 0) {
      const recId = normalizePttId(String(rec.pttId || rec.platformId || ''));
      if (!idSet.has(recId)) return false;
    }

    if (typeof rec.t === 'number') {
      if (startMs !== null && rec.t < startMs) return false;
      if (endMs !== null && rec.t > endMs) return false;
    }

    const recType = String(rec.type || rec.locationType || '').toUpperCase();
    const isGps = recType === 'GPS';
    if (filter.locationType === 'GPS' && !isGps) return false;
    if (filter.locationType === 'Doppler' && isGps) return false;

    if (filter.locationAccuracy !== 'All' && !isGps) {
      const errM = typeof rec.errorRadiusM === 'number' ? rec.errorRadiusM : 0;
      if (filter.locationAccuracy === 'high' && !(errM < 250)) return false;
      if (filter.locationAccuracy === 'medium' && !(errM >= 250 && errM <= 1500)) return false;
    }

    return true;
  });
}
