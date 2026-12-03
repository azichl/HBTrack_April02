import { describe, it, expect } from 'vitest';
import {
  buildDerivedLatestPosition,
  resolveLatestTransmitterFix,
} from '../src/utils/resolveLatestTransmitterFix';
import { Position, Transmitter } from '../types';

describe('resolveLatestTransmitterFix', () => {
  it('picks the newest timestamp across store positions, last_fix, and live sub-objects without letting stale live.lastFix win', () => {
    const staleTx: Transmitter = {
      id: '244289',
      platform_id: '244289',
      model: 'Solar Argos/GPS PTT',
      status: 'active',
      derived_status: 'Active',
      bird_id: '',
      duty_cycle: '12h',
      last_fix: '2026-11-27T10:50:42.155Z',
      lat: 39.7112,
      lon: 60.5123,
      live: {
        lastFix: {
          type: 'DOPPLER',
          date: '2026-11-06T10:24:35.292Z',
          lat: 39.64777,
          lon: 60.42157,
          class: 'A',
          errorRadiusM: 578,
        },
        lastDoppler: {
          date: '2026-11-27T10:50:42.155Z',
          lat: 39.7112,
          lon: 60.5123,
          class: 'B',
          errorRadiusM: 778,
        },
      },
    };

    const resolvedFromTx = resolveLatestTransmitterFix(staleTx);
    expect(resolvedFromTx).not.toBeNull();
    expect(resolvedFromTx!.timestamp).toBe('2026-11-27T10:50:42.155Z');
    expect(resolvedFromTx!.lat).toBeCloseTo(39.7112, 4);
    expect(resolvedFromTx!.lon).toBeCloseTo(60.5123, 4);
    expect(resolvedFromTx!.locationClass).toBe('B');
    expect(resolvedFromTx!.errorRadiusM).toBe(778);

    // Even when tx.last_fix is stale (2026-11-06), a newer position row in positions[] wins
    const fullyStaleTx: Transmitter = {
      ...staleTx,
      last_fix: '2026-11-06T10:24:35.292Z',
      lat: 39.64777,
      lon: 60.42157,
      live: {
        lastFix: {
          type: 'DOPPLER',
          date: '2026-11-06T10:24:35.292Z',
          lat: 39.64777,
          lon: 60.42157,
          class: 'A',
          errorRadiusM: 578,
        },
      },
    };
    const newerStorePos: Position[] = [
      {
        id: '244289_DOP_1795776642',
        transmitter_id: '244289',
        timestamp: '2026-11-27T10:50:42.155Z',
        lat: 39.7112,
        lon: 60.5123,
        lc: 'B' as any,
        locationType: 'DOPPLER',
        errorRadiusM: 778,
        is_kalman: false,
      } as any,
    ];

    const derived = buildDerivedLatestPosition(fullyStaleTx, newerStorePos);
    expect(derived).not.toBeNull();
    expect(derived!.timestamp).toBe('2026-11-27T10:50:42.155Z');
    expect(derived!.lat).toBeCloseTo(39.7112, 4);
    expect(derived!.lc).toBe('B');
  });

  it('ignores rejected LC Z, invalid coordinates, and >2000m Doppler outliers', () => {
    const tx: Transmitter = {
      id: '284108',
      platform_id: '284108',
      model: 'SolarPTT',
      status: 'active',
      bird_id: 'b1',
      duty_cycle: '12h',
      last_fix: '2026-11-20T08:00:00.000Z',
      lat: 44.5,
      lon: 75.3,
    };

    const badPositions: Position[] = [
      {
        id: 'bad-z',
        transmitter_id: '284108',
        timestamp: '2026-12-02T10:00:00.000Z',
        lat: 44.6,
        lon: 75.4,
        lc: 'Z' as any,
        is_kalman: false,
      },
      {
        id: 'bad-err',
        transmitter_id: '284108',
        timestamp: '2026-12-01T10:00:00.000Z',
        lat: 44.7,
        lon: 75.5,
        lc: 'B' as any,
        locationType: 'DOPPLER',
        errorRadiusM: 3500,
        is_kalman: false,
      } as any,
    ];

    const resolved = resolveLatestTransmitterFix(tx, badPositions);
    expect(resolved).not.toBeNull();
    expect(resolved!.timestamp).toBe('2026-11-20T08:00:00.000Z');
  });
});
