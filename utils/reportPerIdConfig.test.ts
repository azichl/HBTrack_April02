import { describe, it, expect, beforeEach } from 'vitest';
import {
  loadReportConfigForId,
  saveReportConfigForId,
  listSavedReportConfigIds,
  REPORT_CONFIG_BY_ID_STORAGE_KEY,
} from './reportPerIdConfig';

describe('Per-ID Report & Map Configuration Persistence', () => {
  beforeEach(() => {
    localStorage.removeItem(REPORT_CONFIG_BY_ID_STORAGE_KEY);
  });

  it('saves and restores independent map configurations per transmitter ID', () => {
    saveReportConfigForId('244292', {
      mapCenter: [44.17, 63.68],
      mapZoom: 7,
      hasCustomViewport: true,
      customReleaseDistPos: [45.1, 64.2],
      showGraticule: true,
    });

    saveReportConfigForId('244289', {
      mapCenter: [41.5, 60.2],
      mapZoom: 9,
      hasCustomViewport: true,
      showGraticule: false,
    });

    const cfg244292 = loadReportConfigForId('244292');
    const cfg244289 = loadReportConfigForId('244289');

    expect(cfg244292?.mapZoom).toBe(7);
    expect(cfg244292?.mapCenter).toEqual([44.17, 63.68]);
    expect(cfg244292?.customReleaseDistPos).toEqual([45.1, 64.2]);
    expect(cfg244292?.showGraticule).toBe(true);

    expect(cfg244289?.mapZoom).toBe(9);
    expect(cfg244289?.showGraticule).toBe(false);
    expect(listSavedReportConfigIds().sort()).toEqual(['244289', '244292']);
  });
});
