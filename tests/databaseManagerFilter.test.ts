import { describe, it, expect } from 'vitest';
import {
  filterDatabaseRecords,
  getDefaultDatabaseFilter,
  isDefaultDatabaseFilter,
  parseDeviceIdsInput,
  resolveDatabaseWindow,
} from '../src/utils/databaseManagerFilter';

describe('databaseManagerFilter', () => {
  it('defaults to Last 24h window and recognizes customized filters', () => {
    const fixedNow = Date.UTC(2026, 11, 3, 8, 0, 0);
    const def = getDefaultDatabaseFilter(fixedNow);

    expect(def.historyMode).toBe('preset');
    expect(def.historyPreset).toBe('24h');
    expect(def.selectedTransmitterIds).toEqual([]);
    expect(isDefaultDatabaseFilter(def)).toBe(true);

    const win = resolveDatabaseWindow(def, fixedNow);
    expect(win.latestOnly).toBe(false);
    expect(win.label).toBe('Last 24h');
    expect(win.endDate?.getTime()).toBe(fixedNow);
    expect(win.startDate?.getTime()).toBe(fixedNow - 24 * 60 * 60 * 1000);

    expect(isDefaultDatabaseFilter({ ...def, selectedTransmitterIds: ['43574'] })).toBe(false);
    expect(isDefaultDatabaseFilter({ ...def, historyPreset: '7d' })).toBe(false);
  });

  it('parses comma/space-separated IDs and filters strictly by user criteria', () => {
    expect(parseDeviceIdsInput('43574, trans-284108 244289;43574')).toEqual([
      '43574',
      '284108',
      '244289',
    ]);

    const tIn = Date.UTC(2026, 11, 2, 12, 0, 0);
    const tOut = Date.UTC(2026, 10, 20, 12, 0, 0);
    const sample = [
      { pttId: '43574', type: 'GPS', t: tIn, errorRadiusM: 0 },
      { pttId: '43574', type: 'DOPPLER', t: tIn, errorRadiusM: 180 },
      { pttId: '43574', type: 'DOPPLER', t: tIn, errorRadiusM: 900 },
      { pttId: '284108', type: 'GPS', t: tIn, errorRadiusM: 0 },
      { pttId: '43574', type: 'GPS', t: tOut, errorRadiusM: 0 },
    ];

    const customFilter = {
      ...getDefaultDatabaseFilter(Date.UTC(2026, 11, 3, 8, 0, 0)),
      historyMode: 'custom' as const,
      customDates: { start: '2026-12-01', end: '2026-12-03' },
      selectedTransmitterIds: ['43574'],
      locationType: 'Doppler' as const,
      locationAccuracy: 'high' as const,
    };

    const bounds = resolveDatabaseWindow(customFilter);
    const result = filterDatabaseRecords(sample, customFilter, bounds);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      pttId: '43574',
      type: 'DOPPLER',
      errorRadiusM: 180,
    });
  });
});
