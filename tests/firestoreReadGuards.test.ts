import { describe, it, expect, vi, beforeEach } from 'vitest';

const getDocsMock = vi.fn();

vi.mock('firebase/firestore', () => ({
  collection: (_db: any, name: string) => ({ __col: name }),
  doc: (_db: any, col: string, id: string) => ({ __doc: `${col}/${id}` }),
  getDoc: vi.fn(),
  setDoc: vi.fn(),
  getDocs: (...args: any[]) => getDocsMock(...args),
  onSnapshot: vi.fn(),
  query: (col: any, ...constraints: any[]) => ({ col, constraints }),
  deleteDoc: vi.fn(),
  writeBatch: vi.fn(),
  where: (field: string, op: string, val: any) => ({ type: 'where', field, op, val }),
  orderBy: (field: string, dir: string) => ({ type: 'orderBy', field, dir }),
  limit: (n: number) => ({ type: 'limit', n }),
  startAfter: vi.fn(),
  getCountFromServer: vi.fn(),
  addDoc: vi.fn(),
  updateDoc: vi.fn(),
  Timestamp: {},
  serverTimestamp: vi.fn(),
}));

vi.mock('../firebase', () => ({
  db: {},
}));

import {
  getHistoricalPositions,
  clearTransmitterHistoryCache,
  loadRecentAlerts,
} from '../services/firestoreService';

describe('Firestore read-reduction guards', () => {
  beforeEach(() => {
    clearTransmitterHistoryCache();
    getDocsMock.mockReset();
  });

  it('queries only argos_positions first and skips legacy positions when argos_positions has data', async () => {
    getDocsMock.mockImplementation(async (q: any) => {
      if (q?.col?.__col === 'argos_positions') {
        return {
          empty: false,
          size: 1,
          docs: [],
          forEach: (cb: any) =>
            cb({
              id: '284106_GPS_1764662400',
              data: () => ({
                platformId: '284106',
                locationType: 'GPS',
                locationClass: 'GPS',
                locationDate: '2026-12-01T08:00:00.000Z',
                timestamp: '2026-12-01T08:00:00.000Z',
                lat: 44.5,
                lon: 75.2,
              }),
            }),
        };
      }
      throw new Error(`Unexpected query to ${q?.col?.__col}`);
    });

    const end1 = new Date('2026-12-02T10:00:00.000Z');
    const start1 = new Date('2026-11-01T00:00:00.000Z');
    const res1 = await getHistoricalPositions(['284106'], start1, end1);

    expect(res1).toHaveLength(1);
    expect(getDocsMock).toHaveBeenCalledTimes(1);

    // Calling again seconds later with a different `now` ms or a narrower sub-window hits cache (0 Firestore reads)
    const end2 = new Date('2026-12-02T10:02:30.000Z');
    const start2 = new Date('2026-11-15T00:00:00.000Z');
    const res2 = await getHistoricalPositions(['284106'], start2, end2);

    expect(res2).toHaveLength(1);
    expect(getDocsMock).toHaveBeenCalledTimes(1);
  });

  it('falls back to bounded limit(200) alerts query instead of full collection scan if composite index is missing', async () => {
    getDocsMock.mockImplementation(async (q: any) => {
      const hasStatusEq = q?.constraints?.some((c: any) => c.type === 'where' && c.field === 'status' && c.op === '==' && c.val === 'resolved');
      if (hasStatusEq) {
        throw new Error('failed-precondition: The query requires an index');
      }
      const limitConstraint = q?.constraints?.find((c: any) => c.type === 'limit');
      expect(limitConstraint?.n).toBeLessThanOrEqual(300);
      return {
        empty: true,
        size: 0,
        docs: [],
        forEach: () => {},
        metadata: { fromCache: false },
      };
    });

    const alerts = await loadRecentAlerts();
    expect(alerts).toEqual([]);
  });

  it('skips transmitter/bird reads in Cloud Function classifyAndPromoteBatch when input is empty', async () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const clsPipeline = require('../functions/clsPipeline.js');
    const fakeDb = {
      collection: vi.fn(() => {
        throw new Error('Should not touch Firestore when batch is empty');
      }),
    };
    const res = await clsPipeline.classifyAndPromoteBatch(fakeDb, []);
    expect(res).toEqual({ classifiedCount: 0, transmittersCreated: 0, transmittersUpdated: 0 });
  });
});
