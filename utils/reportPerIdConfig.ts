import type { MapLabel, MapElements, SectionId } from '../src/types/report';

export const REPORT_CONFIG_BY_ID_STORAGE_KEY = 'hbtrack_report_config_by_id_v1';

export interface PerIdReportConfig {
  pttId: string;
  updatedAt: string;
  // Map viewport (zoom & center)
  mapCenter?: [number, number];
  mapZoom?: number;
  hasCustomViewport?: boolean;
  // Map layers & overlays
  activeBaseLayer?: string;
  showGoogleLabels?: boolean;
  showGraticule?: boolean;
  showReleaseMarker?: boolean;
  showDistanceToRelease?: boolean;
  showFlightTrack?: boolean;
  visibleCampIds?: string[];
  campDistToLastEnabled?: Record<string, boolean>;
  showCampDistance?: boolean;
  showPttInterDistance?: boolean;
  showAllPttCampDistance?: boolean;
  showAllPttReleaseDistance?: boolean;
  // Label & marker positions, sizes, and annotations
  customCampDistPositions?: Record<string, [number, number]>;
  customCampLabelPositions?: Record<string, [number, number]>;
  customReleaseDistPos?: [number, number] | null;
  customReleaseMarkerPos?: [number, number] | null;
  customLastPosMarkerPos?: [number, number] | null;
  customPttReleaseLabelPositions?: Record<string, [number, number]>;
  customPttLatestLabelPositions?: Record<string, [number, number]>;
  customPttReleaseDistPositions?: Record<string, [number, number]>;
  customPttCampDistPositions?: Record<string, [number, number]>;
  customPttInterDistPositions?: Record<string, [number, number]>;
  mapLabels?: MapLabel[];
  savedMeasurements?: any[];
  // Appearance, sizes, colors, sections, language
  mapElements?: MapElements;
  themeColors?: any;
  sectionVisibility?: Record<SectionId, boolean>;
  selectedCampId?: string;
  legendItems?: any[];
  legendState?: any;
  isLegendCustomizedByUser?: boolean;
  showFooter?: boolean;
  tableMode?: 'standard' | 'history_list' | 'both';
  historyRowCount?: number;
  mapImageFit?: 'cover' | 'contain' | 'fill';
  reportLanguage?: 'ar' | 'en';
  coordFormat?: 'DD' | 'DMM' | 'DMS';
  distUnit?: 'km' | 'mi';
  flightTrackConfig?: any;
  insetMapPos?: { x: number; y: number };
  insetMapSize?: { width: number; height: number };
  insetMapZoom?: number;
  insetIconScale?: number;
  insetLabelScale?: number;
  insetIdLabelPos?: [number, number] | null;
  insetDateLabelPos?: [number, number] | null;
  insetArrowEnabled?: boolean;
  insetArrowColor?: string;
  insetArrowSize?: number;
  insetBorderColor?: string;
  insetTrackType?: 'ALL' | 'GPS' | 'DOPPLER';
}

function readAllConfigs(): Record<string, PerIdReportConfig> {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(REPORT_CONFIG_BY_ID_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function loadReportConfigForId(pttId: string): PerIdReportConfig | null {
  const key = String(pttId || '').trim();
  if (!key) return null;
  const all = readAllConfigs();
  return all[key] || null;
}

export function saveReportConfigForId(pttId: string, config: Omit<PerIdReportConfig, 'pttId' | 'updatedAt'>): void {
  const key = String(pttId || '').trim();
  if (!key) return;
  try {
    if (typeof localStorage === 'undefined') return;
    const all = readAllConfigs();
    all[key] = {
      ...config,
      pttId: key,
      updatedAt: new Date().toISOString(),
    };
    localStorage.setItem(REPORT_CONFIG_BY_ID_STORAGE_KEY, JSON.stringify(all));
  } catch (err) {
    console.warn('[ReportConfig] Failed to save per-ID config:', err);
  }
}

export function listSavedReportConfigIds(): string[] {
  return Object.keys(readAllConfigs());
}
