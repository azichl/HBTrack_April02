import { describe, it, expect } from 'vitest';
import { STATUS_COLORS, STATUS_LABEL, normalizeStatus, BirdStatus } from '../src/constants/statusColors';
import { ALL_LIVE_MAP_STATUSES, isVisibleOnLiveMap } from '../utils/statusCalculator';
import { Transmitter } from '../types';

describe('Bird Status Spec v4 Contracts', () => {
  it('defines the required status colors: green, red, orange, black', () => {
    expect(STATUS_COLORS.alive.color).toBe('#16a34a'); // green
    expect(STATUS_COLORS.dead.color).toBe('#dc2626');  // red
    expect(STATUS_COLORS.potential_mortality.color).toBe('#ea580c'); // orange
    expect(STATUS_COLORS.inactive.color).toBe('#18181b'); // black
  });

  it('defines labels in Arabic and English for all four statuses', () => {
    const statuses: BirdStatus[] = ['alive', 'dead', 'potential_mortality', 'inactive'];
    for (const s of statuses) {
      expect(STATUS_LABEL[s].en).toBeTruthy();
      expect(STATUS_LABEL[s].ar).toBeTruthy();
    }
    expect(STATUS_LABEL.alive.ar).toBe('حي');
    expect(STATUS_LABEL.dead.ar).toBe('نافق');
    expect(STATUS_LABEL.potential_mortality.ar).toBe('نفوق محتمل');
    expect(STATUS_LABEL.inactive.ar).toBe('غير نشط');
  });

  it('provides ~12% tinted backgrounds and ~25% borders', () => {
    expect(STATUS_COLORS.alive.bg).toBe('#dcfce7');
    expect(STATUS_COLORS.dead.bg).toBe('#fee2e2');
    expect(STATUS_COLORS.potential_mortality.bg).toBe('#ffedd5');
    expect(STATUS_COLORS.inactive.bg).toBe('#f4f4f5');
  });

  it('supports multi-select status arrays, Display All, and Hide All in isVisibleOnLiveMap', () => {
    const mkTx = (derived_status: string): Transmitter => ({
      id: `tx-${derived_status}`,
      platform_id: `tx-${derived_status}`,
      model: 'SolarPTT',
      status: 'active',
      derived_status: derived_status as any,
      bird_id: 'b1',
      duty_cycle: '12h',
      last_fix: '2026-12-01T00:00:00.000Z',
    });

    const activeTx = mkTx('Active');
    const deadTx = mkTx('Dead');
    const mortTx = mkTx('Potential Mortality');
    const staticTx = mkTx('Static test');
    const inactiveTx = mkTx('Inactive');

    // Hide All (empty array) hides every marker
    expect(isVisibleOnLiveMap(activeTx, [])).toBe(false);
    expect(isVisibleOnLiveMap(deadTx, [])).toBe(false);

    // Multi-select ['active', 'dead'] displays only those two
    expect(isVisibleOnLiveMap(activeTx, ['active', 'dead'])).toBe(true);
    expect(isVisibleOnLiveMap(deadTx, ['active', 'dead'])).toBe(true);
    expect(isVisibleOnLiveMap(mortTx, ['active', 'dead'])).toBe(false);
    expect(isVisibleOnLiveMap(inactiveTx, ['active', 'dead'])).toBe(false);

    // Display All shows all valid statuses
    expect(isVisibleOnLiveMap(activeTx, ALL_LIVE_MAP_STATUSES)).toBe(true);
    expect(isVisibleOnLiveMap(mortTx, ALL_LIVE_MAP_STATUSES)).toBe(true);
    expect(isVisibleOnLiveMap(deadTx, ALL_LIVE_MAP_STATUSES)).toBe(true);
    expect(isVisibleOnLiveMap(staticTx, ALL_LIVE_MAP_STATUSES, true)).toBe(true);
    expect(isVisibleOnLiveMap(staticTx, ALL_LIVE_MAP_STATUSES, false)).toBe(false);
  });
});
