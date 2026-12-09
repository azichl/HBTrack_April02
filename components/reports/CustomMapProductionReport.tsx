import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { 
  Download, RefreshCw, Compass, MapPin, 
  Calendar, ChevronDown, Check, Search, SlidersHorizontal, 
  Layers, Info, FileDown, CheckCircle2,
  Plus, Minus, Crosshair, Maximize2, Minimize2,
  Edit3, Trash2, History, Camera, Image as ImageIcon, Sparkles,
  Move, RotateCcw, GripHorizontal, Eye, EyeOff, Ruler, Building2, Upload,
  ChevronLeft, ChevronRight, Palette, ZoomIn, ZoomOut, X, Save, AlertTriangle,
  Bot, BookOpen
} from 'lucide-react';
import { MapContainer, TileLayer, Marker, Polyline, CircleMarker, useMap, useMapEvents, ScaleControl } from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import html2canvas from 'html2canvas';
import jsPDF from 'jspdf';
import { exportReport, leafletIdle } from '../TrackingReport/exportReport';
import Draggable from 'react-draggable';
const DraggableComponent = Draggable as any;

import { useAppStore } from '../../store/appStore';
import { db } from '../../firebase';
import { doc, updateDoc } from 'firebase/firestore';
import { getHistoricalPositions } from '../../services/firestoreService';
import { FIXED_FIELD_CAMPS, FieldCampPoint } from '../../constants';
import { 
  safeParseTimestamp, 
  classifyLocationType, 
  findBirdForTransmitter,
  isBirdLinkedToTransmitter,
  parseReleaseDateMs,
  isValidCoordinate
} from '../../utils/formatting';
import { parseBirdCoordinateCommand, resolveBirdOrTransmitter } from '../../utils/coordinateParser';
import { SevenDayTempChart } from './SevenDayTempChart';
import { CustomMapAnnotation, AnnotationShape, createCustomAnnotationDivIcon, renderCustomAnnotationSvg } from './CustomMapAnnotations';
import { generateReportPdfBlob } from '../TrackingReport/exportReportToBlob';
import { BotReportBridgeModal } from './BotReportBridgeModal';
import { SaveToReportButton, ReportBookManager } from './ReportBookManager';
import { CoverPage } from './CoverPage';
import type { ReportBookMeta, ReportBookPage, ReportBookCategory } from '../../src/types/multiReport';
import { ReportToolbar } from '../../src/components/report/ReportToolbar';
import { EditToolsPalette } from '../../src/components/report/EditToolsPalette';
import { BirdStatusChip } from '../../src/components/report/BirdStatusChip';
import { BirdIdCombobox, BirdOption } from '../../src/components/ui/BirdIdCombobox';
import { TrackPathButton } from '../../src/components/track/TrackPathButton';
import { Editable } from '../../src/components/report/Editable';
import { MapLabelsOverlay } from '../../src/components/report/MapLabelsOverlay';
import { MapLabel, ReportLegendItem, SectionId, DEFAULT_MAP_ELEMENTS, MapElements } from '../../src/types/report';
import { loadReportConfigForId, saveReportConfigForId } from '../../utils/reportPerIdConfig';
import { SmoothCtrlZoom } from '../../src/components/map/SmoothCtrlZoom';
import { LastPositionInsetMap } from '../../src/components/report/LastPositionInsetMap';
import { TrackPathSettings, DEFAULT_TRACK_SETTINGS } from '../../src/types/track';
import { useReportFixes } from '../../src/features/report-track/useReportFixes';
import { TrackOverlay, leafletAdapter } from '../../src/features/report-track/TrackOverlay';
import { buildTrackRenderModel, Fix, TrackRenderModel } from '../../src/features/report-track/trackRenderModel';
import { toFix } from '../../src/features/report-track/toFix';
import { useReportTrackSettings } from '../../src/features/report-track/useReportTrackSettings';
import '../../src/features/report-track/ReportTrack.css';
import { LegendBlock } from '../../src/features/report-track/LegendBlock';
import { LegendEditorPanel } from '../../src/features/report-track/LegendEditorPanel';
import { createLegendStore, LegendStore } from '../../src/features/report-track/legendStore';
import { DEFAULT_LEGEND_STATE, LegendState, ExtraItem } from '../../src/features/report-track/legendModel';
import { iconScaleVars, DEFAULT_ICON_SCALE } from '../../src/features/report-track/iconScale';
import { labelScaleVars, DEFAULT_LABEL_SCALE } from '../../src/features/report-track/labelScale';
import { getReportString } from '../../src/utils/reportDictionary';
import { resolveReportSubject, ReportSubject } from '../../src/utils/reportSubject';
import { BirdStatus } from '../../src/constants/statusColors';
import { normalizeFixes, isChronological, diagnoseOrder, parseUtc } from '../../src/features/track-order/fixTime';
import { normalizeHistoryFixes } from '../../src/features/track-order/useHistoryFixes';
import {
  FlightTrackCustomizer,
  FlightTrackConfig,
  buildColoredTrackSegments
} from './FlightTrackCustomizer';
import {
  calculateDistanceKm,
  calculateBearingDegrees,
  formatArabicBearing,
  formatEnglishBearing,
  formatBearingByLanguage,
  translateDirection,
  formatDMM,
  formatDateDDMMYYYY,
  formatDateYYYYMMDD,
  calculateDurationFromReleaseToToday,
  getProductionTileLayer,
  buildCountrySvgData,
  resolveLocationFromCoords,
  normalizeCountryAr,
  resolveRegionBilingual,
  AutoResolvedLocation,
  createLiveTrackingMarkerIcon
} from './QGISMapProductionReport';

/** Formats coordinate to DD, DMM, or DMS for the coordinates comparison table. Returns '—' for empty/0/NaN */
export const formatCoordinateForTable = (
  val: number,
  isLat: boolean,
  format: 'DD' | 'DMM' | 'DMS' = 'DMM'
): string => {
  const num = Number(val);
  if (isNaN(num) || num === 0) return '—';

  const abs = Math.abs(num);
  if (format === 'DD') {
    return `${abs.toFixed(4)}°`;
  }

  if (format === 'DMS') {
    const deg = Math.floor(abs);
    const min = Math.floor((abs - deg) * 60);
    const sec = Math.round(((abs - deg) * 60 - min) * 60);
    const degStr = isLat ? String(deg) : String(deg).padStart(3, '0');
    return `${degStr}° ${String(min).padStart(2, '0')}′ ${String(sec).padStart(2, '0')}″`;
  }

  // Default DMM (degree & minute, 4 decimal places)
  let deg = Math.floor(abs);
  let min = (abs - deg) * 60;
  if (min >= 59.99995) {
    deg += 1;
    min = 0;
  }
  const [minWhole, minFraction] = min.toFixed(4).split('.');
  const minStr = `${minWhole.padStart(2, '0')}.${minFraction}`;
  const degStr = isLat ? String(deg) : String(deg).padStart(3, '0');
  return `${degStr}° ${minStr}′`;
};

/** Backwards compatible alias */
export const formatTableDMM = (val: number, isLat: boolean): string => {
  return formatCoordinateForTable(val, isLat, 'DMM');
};

// ─── LEAFLET ICONS ────────────────────────────────────────────────────────────

const createLiveTrackingPinIcon = (pinColorHex: string, innerClass: string = '') => {
  return L.divIcon({
    className: 'bg-transparent',
    html: `
      <div class="${innerClass}" style="width: 25px; height: 41px; transform-origin: 50% 100%;">
        <svg width="25" height="41" viewBox="0 0 25 41" xmlns="http://www.w3.org/2000/svg" style="overflow: visible; display: block;">
          <path d="M12.5 0C5.596 0 0 5.596 0 12.5C0 21.875 12.5 41 12.5 41C12.5 41 25 21.875 25 12.5C25 5.596 19.404 0 12.5 0Z" fill="${pinColorHex}" stroke="#000000" stroke-width="1.2" stroke-opacity="0.3" />
          <circle cx="12.5" cy="12.5" r="5" fill="#ffffff" opacity="0.95" />
        </svg>
      </div>
    `,
    iconSize: [25, 41],
    iconAnchor: [12.5, 41],
  });
};

const createLiveTrackingLabelIcon = ({
  number,
  ringId,
  borderColorHex,
  labelTitle,
  position = 'top',
  innerClass = ''
}: {
  number: string;
  ringId?: string;
  borderColorHex: string;
  labelTitle?: string;
  position?: 'top' | 'right' | 'bottom' | 'left';
  innerClass?: string;
}) => {
  const rawId = String(number || '').trim().replace(/^trans-/, '');
  const isNA = !rawId || rawId.toUpperCase() === 'NA' || rawId.toUpperCase() === 'N/A' || rawId.toUpperCase() === 'NONE';
  const cleanId = isNA ? (String(ringId || 'NA').trim() || 'NA') : rawId;
  const hasTitle = Boolean(labelTitle);
  const pillW = Math.max(54, cleanId.length * 7.5 + 16);
  const titleW = hasTitle ? Math.max(54, (labelTitle || '').length * 8 + 12) : 0;
  const totalW = Math.max(pillW + 16, titleW + 16, 80);
  const totalH = hasTitle ? 45 : 25;

  let anchorX = totalW / 2;
  let anchorY = totalH + 35; // Default: 'top' (above pin)

  if (position === 'right') {
    // Label sits neatly to the right of the pin (e.g. Release label in Photo 1)
    anchorX = -12;
    anchorY = totalH / 2 + 6;
  } else if (position === 'left') {
    anchorX = totalW + 12;
    anchorY = totalH / 2 + 6;
  } else if (position === 'bottom') {
    anchorX = totalW / 2;
    anchorY = -12;
  }

  return L.divIcon({
    className: 'bg-transparent cursor-grab active:cursor-grabbing',
    html: `
      <div class="${innerClass}" style="transform-origin: ${anchorX}px ${anchorY}px; display: inline-block;">
        <svg width="${totalW}" height="${totalH}" viewBox="0 0 ${totalW} ${totalH}" xmlns="http://www.w3.org/2000/svg" style="overflow: visible; display: block;">
          ${hasTitle ? `
            <text 
              x="${totalW / 2}" 
              y="12" 
              text-anchor="middle" 
              dominant-baseline="middle"
              font-family="'Cairo', 'Tajawal', 'Segoe UI', Arial, sans-serif" 
              font-size="12" 
              font-weight="800" 
              fill="#ffffff" 
              stroke="#000000" 
              stroke-width="2.6" 
              stroke-linejoin="round" 
              paint-order="stroke fill"
            >
              ${labelTitle}
            </text>
          ` : ''}
          <rect 
            x="${(totalW - pillW) / 2}" 
            y="${hasTitle ? 20 : 2}" 
            width="${pillW}" 
            height="20" 
            rx="10" 
            fill="#ffffff" 
            stroke="${borderColorHex}" 
            stroke-width="2"
          />
          <text 
            x="${totalW / 2}" 
            y="${hasTitle ? 30.5 : 12.5}" 
            text-anchor="middle" 
            dominant-baseline="middle"
            font-family="'Cairo', monospace, Arial" 
            font-size="11.5" 
            font-weight="800" 
            fill="#0f172a"
          >
            ${cleanId}
          </text>
        </svg>
      </div>
    `,
    iconSize: [totalW, totalH],
    iconAnchor: [anchorX, anchorY],
  });
};

const createLiveTrackingCampPinIcon = (pinColorHex: string = '#f59e0b') => {
  return L.divIcon({
    className: 'bg-transparent',
    html: `
      <div class="hb-icon-camp" style="width: 30px; height: 30px; transform-origin: 50% 50%;">
        <svg width="30" height="30" viewBox="0 0 30 30" xmlns="http://www.w3.org/2000/svg" style="overflow: visible; display: block;">
          <circle cx="15" cy="15" r="14" fill="${pinColorHex}" stroke="#ffffff" stroke-width="2"/>
          <g transform="translate(6, 6) scale(0.75)">
            <path d="M19 20 10 4 1 20h18Z" fill="#ffffff" fill-opacity="0.35"/>
            <path d="M10 4 23 20" stroke="#ffffff" stroke-width="2.3" stroke-linecap="round"/>
            <path d="m10 4 4.5 16" stroke="#ffffff" stroke-width="2.3" stroke-linecap="round"/>
          </g>
        </svg>
      </div>
    `,
    iconSize: [30, 30],
    iconAnchor: [15, 15]
  });
};

const createLiveTrackingCampLabelIcon = (campName: string, innerClass: string = 'hb-label-camp') => {
  const totalW = 140;
  const totalH = 20;

  return L.divIcon({
    className: 'bg-transparent cursor-grab active:cursor-grabbing',
    html: `
      <div class="${innerClass}" style="transform-origin: 50% 50%; display: inline-block;">
        <svg width="${totalW}" height="${totalH}" viewBox="0 0 ${totalW} ${totalH}" xmlns="http://www.w3.org/2000/svg" style="overflow: visible; display: block;">
          <rect x="0" y="0" width="${totalW}" height="${totalH}" fill="none" pointer-events="all" style="cursor: grab;" />
          <text 
            x="${totalW / 2}" 
            y="12" 
            text-anchor="middle" 
            dominant-baseline="middle"
            font-family="'Cairo', 'Tajawal', 'Segoe UI', Arial, sans-serif" 
            font-size="12" 
            font-weight="800" 
            fill="#ffffff" 
            stroke="#000000" 
            stroke-width="2.6" 
            stroke-linejoin="round" 
            paint-order="stroke fill"
            pointer-events="none"
          >
            ${campName}
          </text>
        </svg>
      </div>
    `,
    iconSize: [totalW, totalH],
    iconAnchor: [totalW / 2, totalH + 20]
  });
};

const createDistancePillIcon = (
  text: string, 
  borderColor: string, 
  anchorOffset?: [number, number],
  innerClass: string = 'hb-label-distance'
) => {
  const pillW = Math.max(70, text.length * 7.5 + 16);
  const pillH = 24;
  const finalAnchor: [number, number] = anchorOffset || [pillW / 2, pillH / 2];

  return L.divIcon({
    className: 'bg-transparent cursor-grab active:cursor-grabbing',
    html: `
      <div class="${innerClass}" style="transform-origin: 50% 50%; display: inline-block;">
        <svg width="${pillW}" height="${pillH}" viewBox="0 0 ${pillW} ${pillH}" xmlns="http://www.w3.org/2000/svg" style="overflow: visible; display: block; cursor: grab; pointer-events: auto;">
          <rect 
            x="1" 
            y="1" 
            width="${pillW - 2}" 
            height="${pillH - 2}" 
            rx="11" 
            fill="#ffffff" 
            stroke="${borderColor}" 
            stroke-width="1.8"
          />
          <text 
            x="${pillW / 2}" 
            y="${pillH / 2 + 0.5}" 
            text-anchor="middle" 
            dominant-baseline="middle"
            font-family="monospace, Arial, sans-serif" 
            font-size="11" 
            font-weight="800" 
            fill="${borderColor}"
          >
            ${text}
          </text>
        </svg>
      </div>
    `,
    iconSize: [pillW, pillH],
    iconAnchor: finalAnchor
  });
};

/** Controller that sets map center and zoom level */
const CustomReportMapViewController = ({
  center,
  zoom,
  fitKey
}: {
  center: [number, number];
  zoom: number;
  fitKey: number;
}) => {
  const map = useMap();

  useEffect(() => {
    if (!map || !(map as any)._mapPane) return;
    map.invalidateSize();
    if (center && !isNaN(center[0]) && !isNaN(center[1])) {
      map.setView(center, zoom, { animate: false });
    }
  }, [map, center, zoom, fitKey]);

  return null;
};

const MapInstanceBinder = ({ onMapInstance }: { onMapInstance: (map: L.Map | null) => void }) => {
  const map = useMap();
  useEffect(() => {
    if (map) {
      onMapInstance(map);
      return () => {
        onMapInstance(null);
      };
    }
  }, [map, onMapInstance]);
  return null;
};

/**
 * Dynamic GIS Graphic Scale Bar matching reference model (e.g., 25 km with two-segment black/white bar)
 */
const CustomGraphicScaleControl = () => {
  const map = useMap();

  useEffect(() => {
    if (!map || !(map as any)._mapPane) return;

    const GraphicControl = L.Control.extend({
      options: { position: 'bottomright' },
      onAdd: function() {
        const div = L.DomUtil.create('div', 'leaflet-graphic-scale-card');
        div.style.backgroundColor = '#ffffff';
        div.style.padding = '5px 14px 6px 14px';
        div.style.borderRadius = '6px';
        div.style.boxShadow = '0 1px 4px rgba(0, 0, 0, 0.18)';
        div.style.border = '1px solid rgba(0, 0, 0, 0.2)';
        div.style.marginRight = '12px';
        div.style.marginBottom = '10px';
        div.style.display = 'flex';
        div.style.flexDirection = 'column';
        div.style.alignItems = 'center';
        div.style.minWidth = '115px';
        div.style.boxSizing = 'border-box';
        div.style.userSelect = 'none';
        div.style.pointerEvents = 'none';
        div.style.direction = 'ltr';
        div.innerHTML = `
          <div class="scale-text" style="font-size: 11px; font-weight: 600; color: #111827; font-family: Arial, sans-serif; line-height: 1.2; margin-bottom: 3px; text-align: center;">25 km</div>
          <div class="scale-bar" style="width: 80px; height: 4.5px; display: flex; border: 1px solid #111827; box-sizing: border-box; overflow: hidden;">
            <div style="width: 50%; height: 100%; background-color: #111827;"></div>
            <div style="width: 50%; height: 100%; background-color: #ffffff;"></div>
          </div>
        `;
        return div;
      }
    });

    const control = new GraphicControl();
    control.addTo(map);

    const updateScale = () => {
      const container = control.getContainer();
      if (!container) return;
      const size = map.getSize();
      if (!size.x || !size.y) return;

      const y = size.y / 2;
      const maxPixels = 80;
      const p1 = map.containerPointToLatLng([size.x / 2 - maxPixels / 2, y]);
      const p2 = map.containerPointToLatLng([size.x / 2 + maxPixels / 2, y]);
      const maxMeters = map.distance(p1, p2);
      if (!maxMeters || isNaN(maxMeters)) return;

      const pow10 = Math.pow(10, Math.floor(Math.log10(maxMeters)));
      const d = maxMeters / pow10;
      let roundFactor = 1;
      if (d >= 5) roundFactor = 5;
      else if (d >= 2.5) roundFactor = 2.5;
      else if (d >= 2) roundFactor = 2;
      else roundFactor = 1;
      const targetMeters = roundFactor * pow10;

      const actualWidthPx = Math.max(65, Math.min(95, Math.round((targetMeters / maxMeters) * maxPixels)));
      const text = targetMeters >= 1000 
        ? `${targetMeters / 1000} km` 
        : `${targetMeters} m`;

      const textEl = container.querySelector('.scale-text') as HTMLElement;
      const barEl = container.querySelector('.scale-bar') as HTMLElement;
      if (textEl) textEl.textContent = text;
      if (barEl) barEl.style.width = `${actualWidthPx}px`;
    };

    updateScale();
    map.on('zoomend moveend resize', updateScale);

    return () => {
      map.off('zoomend moveend resize', updateScale);
      control.remove();
    };
  }, [map]);

  return null;
};

// ─── DYNAMIC GIS GRATICULE (GRID LINES & PERIMETER TICKS THAT MOVE WITH MAP) ───
const getGraticuleGridStep = (span: number): number => {
  const candidates = [5.0, 2.0, 1.0, 0.5, 0.25, 1 / 6, 1 / 12, 1 / 30, 1 / 60];
  for (const step of candidates) {
    const count = span / step;
    if (count >= 1.5 && count <= 5) return step;
  }
  if (span > 5) return 2.0;
  if (span < 0.05) return 1 / 60;
  return 0.25;
};

const formatGraticuleLat = (lat: number): string => {
  const abs = Math.abs(lat);
  let deg = Math.floor(abs);
  let min = (abs - deg) * 60;
  if (min >= 59.9995) {
    deg += 1;
    min = 0;
  }
  const degStr = String(deg).padStart(2, '0');
  const minStr = (Math.round(min * 10000) / 10000).toFixed(4).padStart(7, '0');
  const dir = lat >= 0 ? 'N' : 'S';
  return `${degStr}° ${minStr}'${dir}`;
};

const formatGraticuleLon = (lon: number): string => {
  let normalized = ((lon + 180) % 360 + 360) % 360 - 180;
  const abs = Math.abs(normalized);
  let deg = Math.floor(abs);
  let min = (abs - deg) * 60;
  if (min >= 59.9995) {
    deg += 1;
    min = 0;
  }
  const degStr = String(deg).padStart(3, '0');
  const minStr = (Math.round(min * 10000) / 10000).toFixed(4).padStart(7, '0');
  const dir = normalized >= 0 ? 'E' : 'W';
  return `${degStr}° ${minStr}'${dir}`;
};

interface GraticuleData {
  latLines: { lat: number; y: number; label: string }[];
  lonLines: { lon: number; x: number; label: string }[];
  width: number;
  height: number;
}

const MapGraticuleListener = ({
  onUpdate
}: {
  onUpdate: (data: GraticuleData) => void;
}) => {
  const map = useMap();

  const calculate = useCallback(() => {
    if (!map || !(map as any)._mapPane) return;
    try {
      const bounds = map.getBounds();
      const size = map.getSize();
      if (!size.x || !size.y) return;

      const north = bounds.getNorth();
      const south = bounds.getSouth();
      const west = bounds.getWest();
      const east = bounds.getEast();

      const latSpan = Math.abs(north - south);
      const lonSpan = Math.abs(east - west);
      if (!latSpan || !lonSpan || isNaN(latSpan) || isNaN(lonSpan)) return;

      const latStep = getGraticuleGridStep(latSpan);
      const lonStep = getGraticuleGridStep(lonSpan);

      const latLines: { lat: number; y: number; label: string }[] = [];
      const startLatIdx = Math.ceil(south / latStep);
      const endLatIdx = Math.floor(north / latStep);
      for (let i = startLatIdx; i <= endLatIdx; i++) {
        const lat = Math.round(i * latStep * 1000000) / 1000000;
        const pt = map.latLngToContainerPoint([lat, (west + east) / 2]);
        latLines.push({
          lat,
          y: Math.round(pt.y),
          label: formatGraticuleLat(lat)
        });
      }

      const lonLines: { lon: number; x: number; label: string }[] = [];
      const startLonIdx = Math.ceil(west / lonStep);
      const endLonIdx = Math.floor(east / lonStep);
      for (let i = startLonIdx; i <= endLonIdx; i++) {
        const lon = Math.round(i * lonStep * 1000000) / 1000000;
        const pt = map.latLngToContainerPoint([(north + south) / 2, lon]);
        lonLines.push({
          lon,
          x: Math.round(pt.x),
          label: formatGraticuleLon(lon)
        });
      }

      onUpdate({ latLines, lonLines, width: size.x, height: size.y });
    } catch (e) {
      console.warn('Graticule calculation error:', e);
    }
  }, [map, onUpdate]);

  useMapEvents({
    move: calculate,
    zoom: calculate,
    moveend: calculate,
    zoomend: calculate,
    resize: calculate
  });

  useEffect(() => {
    calculate();
    const t = setTimeout(calculate, 200);
    return () => clearTimeout(t);
  }, [calculate]);

  return null;
};

// Map click listener for distance measurement
const MeasureMapEvents = ({
  isMeasuring,
  isDraggingPoint,
  onMapClick
}: {
  isMeasuring: boolean;
  isDraggingPoint: React.MutableRefObject<boolean>;
  onMapClick: (lat: number, lon: number) => void;
}) => {
  useMapEvents({
    click: (e) => {
      if (isMeasuring && !isDraggingPoint.current) {
        onMapClick(e.latlng.lat, e.latlng.lng);
      }
    }
  });
  return null;
};

// Multi-Measurement Data Model & Palette
export interface MapMeasurement {
  id: string;
  points: [number, number][];
  color: string;
  totalKm: string;
}

export const MEASUREMENT_COLORS = [
  '#eab308', // Amber / Yellow (default primary measurement)
  '#0284c7', // Sky Blue
  '#16a34a', // Emerald Green
  '#dc2626', // Red
  '#9333ea', // Purple
  '#ea580c', // Orange
  '#0d9488', // Teal
  '#e11d48', // Rose
];

// Distance Measurement Tool Icons (Optimized with easy-to-grab target and clear cursor)
const measureDotIconCache = new Map<string, L.DivIcon>();
const getMeasureDotIcon = (color: string = '#f59e0b') => {
  if (!measureDotIconCache.has(color)) {
    measureDotIconCache.set(color, L.divIcon({
      className: 'bg-transparent',
      html: `<div style="width: 22px; height: 22px; display: flex; align-items: center; justify-content: center; cursor: grab;" title="اسحب لتحريك النقطة / Drag to adjust point">
        <div style="width: 12px; height: 12px; background-color: #ffffff; border-radius: 9999px; border: 2.5px solid ${color}; box-shadow: 0 1px 4px rgba(0,0,0,0.5);"></div>
      </div>`,
      iconSize: [22, 22],
      iconAnchor: [11, 11]
    }));
  }
  return measureDotIconCache.get(color)!;
};

const measureEndIconCache = new Map<string, L.DivIcon>();
const getMeasureEndIcon = (color: string = '#f59e0b') => {
  if (!measureEndIconCache.has(color)) {
    measureEndIconCache.set(color, L.divIcon({
      className: 'bg-transparent',
      html: `<div style="width: 28px; height: 28px; display: flex; align-items: center; justify-content: center; cursor: grab;" title="اسحب لتحريك النقطة الأخيرة / Drag to adjust last point">
        <div style="width: 18px; height: 18px; background-color: ${color}; border-radius: 9999px; border: 2.5px solid #ffffff; box-shadow: 0 2px 6px rgba(0,0,0,0.5); display: flex; align-items: center; justify-content: center;">
          <div style="width: 5px; height: 5px; background-color: #ffffff; border-radius: 9999px;"></div>
        </div>
      </div>`,
      iconSize: [28, 28],
      iconAnchor: [14, 14]
    }));
  }
  return measureEndIconCache.get(color)!;
};

const measureDotIcon = getMeasureDotIcon('#f59e0b');
const measureEndIcon = getMeasureEndIcon('#f59e0b');

// ─── INTERFACES ─────────────────────────────────────────────────────────────

export interface HistoryTableRow {
  id: string;
  index: number;
  dateStr: string;
  timeStr: string;
  lat: number;
  lon: number;
  type: string;
  speed: string;
  altitude: string;
  notes: string;
}

export interface CustomLegendItem {
  id: string;
  label: string;
  color: string;
  symbol: 'circle' | 'line' | 'dashed-line' | 'tent' | 'square' | 'star';
  visible: boolean;
}

export const renderLegendSymbol = (symbol: string, color: string) => {
  switch (symbol) {
    case 'circle':
      return (
        <svg width="10" height="10" viewBox="0 0 10 10" style={{ display: 'inline-block', verticalAlign: 'middle', flexShrink: 0 }}>
          <circle cx="5" cy="5" r="4.2" fill={color} stroke="#ffffff" strokeWidth="1" />
        </svg>
      );
    case 'line':
      return (
        <svg width="18" height="10" viewBox="0 0 18 10" style={{ display: 'inline-block', verticalAlign: 'middle', flexShrink: 0 }}>
          <line x1="0" y1="5" x2="18" y2="5" stroke={color} strokeWidth="2.5" />
        </svg>
      );
    case 'dashed-line':
      return (
        <svg width="18" height="10" viewBox="0 0 18 10" style={{ display: 'inline-block', verticalAlign: 'middle', flexShrink: 0 }}>
          <line x1="0" y1="5" x2="18" y2="5" stroke={color} strokeWidth="2.5" strokeDasharray="3,2" />
        </svg>
      );
    case 'tent':
      return (
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" style={{ display: 'inline-block', verticalAlign: 'middle', flexShrink: 0 }}>
          <path d="M19 20 10 4 1 20h18Z" fill={color} fillOpacity="0.35"/>
          <path d="M10 4 23 20"/>
          <path d="m10 4 4.5 16"/>
        </svg>
      );
    case 'square':
      return (
        <svg width="10" height="10" viewBox="0 0 10 10" style={{ display: 'inline-block', verticalAlign: 'middle', flexShrink: 0 }}>
          <rect x="1" y="1" width="8" height="8" rx="1.5" fill={color} stroke="#ffffff" strokeWidth="1" />
        </svg>
      );
    case 'star':
      return (
        <svg width="12" height="12" viewBox="0 0 24 24" fill={color} stroke="#ffffff" strokeWidth="1" style={{ display: 'inline-block', verticalAlign: 'middle', flexShrink: 0 }}>
          <polygon points="12,2 15,9 22,9 17,14 19,21 12,17 5,21 7,14 2,9 9,9" />
        </svg>
      );
    case 'triangle':
      return (
        <svg width="11" height="11" viewBox="0 0 24 24" fill={color} stroke="#ffffff" strokeWidth="1" style={{ display: 'inline-block', verticalAlign: 'middle', flexShrink: 0 }}>
          <polygon points="12,3 22,21 2,21" />
        </svg>
      );
    case 'pin':
      return (
        <svg width="12" height="12" viewBox="0 0 24 24" fill={color} stroke="#ffffff" strokeWidth="1" style={{ display: 'inline-block', verticalAlign: 'middle', flexShrink: 0 }}>
          <path d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7zm0 9.5a2.5 2.5 0 1 1 0-5 2.5 2.5 0 0 1 0 5z"/>
        </svg>
      );
    default:
      return (
        <svg width="10" height="10" viewBox="0 0 10 10" style={{ display: 'inline-block', verticalAlign: 'middle', flexShrink: 0 }}>
          <circle cx="5" cy="5" r="4.2" fill={color} stroke="#ffffff" strokeWidth="1" />
        </svg>
      );
  }
};

export const getCampLegendLabel = (campIds: string[]): string => {
  if (campIds.length === 1) {
    const singleCamp = FIXED_FIELD_CAMPS.find(c => c.id === campIds[0]);
    return singleCamp?.name || 'مخيم';
  }
  return 'مخيم';
};

export interface ReportSectionVisibility {
  headerLogos: boolean;
  subtitle: boolean;
  birdDataCard: boolean;
  frequencyRow?: boolean;
  coordinatesCard: boolean;
  kpiCards: boolean;
  distTraveledKpi: boolean;
  tempChart: boolean;
  legendBar: boolean;
  scaleBar: boolean;
  northArrow: boolean;
  insetZoomMap?: boolean;
  footer: boolean;
}

export interface ReportThemeColors {
  primaryMaroon: string;
  latestGreen: string;
  releasePinColor: string;
  latestPinColor: string;
  campPinColor: string;
  trackLineColor: string;
  releaseDistLineColor: string;
  campDistLineColor: string;
}

export interface CustomMapProductionReportProps {
  onBack?: () => void;
  autoGenerateForId?: string;
  onAutoPdfReady?: (result: {
    blob: Blob;
    fileName: string;
    pttId: string;
    ringId?: string;
    region?: string;
    location?: string;
  }) => void;
  onAutoPdfError?: (errorMessage: string) => void;
}

export const CustomMapProductionReport: React.FC<CustomMapProductionReportProps> = ({
  onBack,
  autoGenerateForId,
  onAutoPdfReady,
  onAutoPdfError
}) => {
  const { 
    transmitters = [], 
    birds = [], 
    positions = [],
    exportedMapView,
    sharedMapCenter,
    sharedMapZoom
  } = useAppStore();

  // ─── 100% EDITABLE STUDIO: SECTION VISIBILITY & THEME COLORS ─────────────
  const [sectionVisibility, setSectionVisibility] = useState<ReportSectionVisibility>({
    headerLogos: true,
    subtitle: true,
    birdDataCard: true,
    frequencyRow: false,
    coordinatesCard: true,
    kpiCards: true,
    distTraveledKpi: true,
    tempChart: true,
    legendBar: true,
    scaleBar: true,
    northArrow: true,
    insetZoomMap: false,
    footer: true,
  });

  const [themeColors, setThemeColors] = useState<ReportThemeColors>({
    primaryMaroon: '#7a1c32',
    latestGreen: '#128a5b',
    releasePinColor: '#701a2b',
    latestPinColor: '#22c55e',
    campPinColor: '#f59e0b',
    trackLineColor: '#6366f1',
    releaseDistLineColor: '#dc2626',
    campDistLineColor: '#d97706',
  });

  const [isBotModalOpen, setIsBotModalOpen] = useState<boolean>(false);
  const [customAnnotations, setCustomAnnotations] = useState<CustomMapAnnotation[]>([]);
  const [newAnnText, setNewAnnText] = useState<string>('');
  const [newAnnShape, setNewAnnShape] = useState<AnnotationShape>('pill');
  const [newAnnBg, setNewAnnBg] = useState<string>('#ffffff');
  const [newAnnTextCol, setNewAnnTextCol] = useState<string>('#1f2937');
  const [newAnnBorderCol, setNewAnnBorderCol] = useState<string>('#dc2626');
  const [newAnnFontSize, setNewAnnFontSize] = useState<number>(12);

  const handleAddAnnotation = () => {
    if (!newAnnText.trim()) return;
    const newAnn: CustomMapAnnotation = {
      id: `ann-${Date.now()}`,
      text: newAnnText.trim(),
      shape: newAnnShape,
      bgColor: newAnnBg,
      textColor: newAnnTextCol,
      borderColor: newAnnBorderCol,
      fontSize: newAnnFontSize,
      lat: (telemetryData.lastGpsPos.lat) || 46.9965,
      lon: (telemetryData.lastGpsPos.lon) || 67.0222,
      xPercent: 50,
      yPercent: 50
    };
    setCustomAnnotations(prev => [...prev, newAnn]);
    setNewAnnText('');
  };

  const handleDeleteAnnotation = (id: string) => {
    setCustomAnnotations(prev => prev.filter(a => a.id !== id));
  };

  const updateAnnotationLatLon = (id: string, lat: number, lon: number) => {
    setCustomAnnotations(prev => prev.map(a => a.id === id ? { ...a, lat, lon } : a));
  };

  // Selected Transmitter (defaults to autoGenerateForId if provided, else exportedMapView / 244289)
  const initialPtt = useMemo(() => {
    if (autoGenerateForId) {
      const resolved = resolveBirdOrTransmitter(autoGenerateForId, transmitters, birds);
      if (resolved.pttId && resolved.pttId !== 'NA') return resolved.pttId;
      return autoGenerateForId;
    }
    if (exportedMapView?.transmitterId) return exportedMapView.transmitterId;
    return '244289';
  }, [autoGenerateForId, transmitters, birds, exportedMapView]);

  const initialNearestCamp = useMemo(() => {
    let nearest = FIXED_FIELD_CAMPS[0];
    let minDist = Infinity;
    const lat = 46.9965;
    const lon = 67.0222;
    for (const c of FIXED_FIELD_CAMPS) {
      const d = calculateDistanceKm(lat, lon, c.lat, c.lon);
      if (d < minDist) {
        minDist = d;
        nearest = c;
      }
    }
    return nearest;
  }, []);

  const [selectedPttId, setSelectedPttId] = useState<string>(initialPtt);

  // ─── MULTI-PTT STATE ─────────────────────────────────────────────────────
  /** All PTT IDs currently displayed (index 0 = primary PTT = selectedPttId) */
  const [activePttIds, setActivePttIds] = useState<string[]>(() => [initialPtt].filter(Boolean));
  /** Show the "Add Transmitter" dropdown modal */
  const [showAddPttModal, setShowAddPttModal] = useState<boolean>(false);
  /** Per-PTT loaded data (additional PTTs only; primary uses existing state) */
  const [additionalPttData, setAdditionalPttData] = useState<Record<string, {
    telemetryData: { releasePos: { lat: number; lon: number; dateStr: string }; lastGpsPos: { lat: number; lon: number; dateStr: string }; rawGpsCount: number; dataSource: 'telemetry' | 'manual' | 'reference_pdf'; };
    historyRows: any[];
    allHistoryPoints: Array<[number, number]>;
    rawHistoryRecords: any[];
    fixes?: Fix[];
    isLoading: boolean;
    color: string;
  }>>({});
  
  // Live Map palette — vibrant distinct colors for each transmitter
  const MULTI_PTT_COLORS = [
    '#6366f1', // Indigo / Purple-Blue — primary PTT 0 (matches Live Map)
    '#ec4899', // Pink / Magenta (PTT 1)
    '#14b8a6', // Teal / Turquoise (PTT 2)
    '#f59e0b', // Amber / Orange (PTT 3)
    '#8b5cf6', // Purple / Violet (PTT 4)
    '#ef4444', // Red (PTT 5)
    '#10b981', // Emerald Green (PTT 6)
    '#3b82f6', // Sky Blue (PTT 7)
  ];

  // Keep selectedPttId in sync with activePttIds[0]
  useEffect(() => {
    if (activePttIds[0] && activePttIds[0] !== selectedPttId) {
      setSelectedPttId(activePttIds[0]);
    }
  }, [activePttIds]);
  
  // Keep activePttIds[0] in sync when selectedPttId changes externally
  useEffect(() => {
    if (selectedPttId && activePttIds[0] !== selectedPttId) {
      setActivePttIds(prev => [selectedPttId, ...prev.slice(1)]);
    }
  }, [selectedPttId]);
  const [pttSearchTerm, setPttSearchTerm] = useState<string>('');
  const [isSearchOpen, setIsSearchOpen] = useState<boolean>(false);
  const [selectedCampId, setSelectedCampId] = useState<string>(initialNearestCamp.id);

  // Base Map Layer
  const initialBaseLayer = useMemo(() => {
    const imported = exportedMapView?.baseLayer;
    if (imported && ['google_hybrid', 'google_roadmap', 'google_satellite', 'scienceterrain', 'roadmap'].includes(imported)) {
      return imported as any;
    }
    return 'google_roadmap';
  }, [exportedMapView]);

  const [activeBaseLayer, setActiveBaseLayer] = useState<'google_hybrid' | 'google_roadmap' | 'google_satellite' | 'scienceterrain' | 'roadmap'>(initialBaseLayer);
  const [showLayerMenu, setShowLayerMenu] = useState<boolean>(false);
  const [showFooter, setShowFooter] = useState<boolean>(true);
  const [showGoogleLabels, setShowGoogleLabels] = useState<boolean>(true);
  const [reportLanguage, setReportLanguage] = useState<'ar' | 'en'>('ar');
  const [fitKey, setFitKey] = useState<number>(0);
  const [mapInstance, setMapInstance] = useState<L.Map | null>(null);

  // Map Display Mode:
  // 'snapshot': exact photo screened from live track or QGIS upload (default on export)
  // 'interactive': dynamic Leaflet map without the old rules (clean, matching live track)
  const [mapDisplayMode, setMapDisplayMode] = useState<'snapshot' | 'interactive'>(
    exportedMapView?.mapSnapshotImage ? 'snapshot' : 'interactive'
  );
  const [mapSnapshotUrl, setMapSnapshotUrl] = useState<string | null>(
    exportedMapView?.mapSnapshotImage || null
  );

  const [mapCenter, setMapCenter] = useState<[number, number]>(exportedMapView?.center || sharedMapCenter || [36.0, 42.0]);
  const [mapZoom, setMapZoom] = useState<number>(exportedMapView?.zoom || sharedMapZoom || 4);

  // ─── FIELD CAMPS FILTER & DISTANCES (AS REQUESTED) ──────────────────────────
  // Choose camps one by one (check case for every camp)
  const [visibleCampIds, setVisibleCampIds] = useState<string[]>(FIXED_FIELD_CAMPS.map(c => c.id));
  // Distance between each chosen camp and last position (all enabled by default per Spec v4 §4)
  const [campDistToLastEnabled, setCampDistToLastEnabled] = useState<{ [campId: string]: boolean }>(() => {
    const initial: Record<string, boolean> = {};
    FIXED_FIELD_CAMPS.forEach(c => { initial[c.id] = true; });
    return initial;
  });
  // Distance between camps
  const [showCampDistance, setShowCampDistance] = useState<boolean>(false);

  // ─── DISTANCE MEASUREMENT TOOL ON MAP (MULTI-MEASUREMENT SUPPORT) ───────────
  const [isMeasuring, setIsMeasuring] = useState<boolean>(false);
  const [savedMeasurements, setSavedMeasurements] = useState<MapMeasurement[]>([]);
  const [currentMeasurePoints, setCurrentMeasurePoints] = useState<[number, number][]>([]);
  const activeMeasurePolylineRef = useRef<L.Polyline | null>(null);
  const isDraggingMeasurePointRef = useRef<boolean>(false);

  // ─── RELEASE & TRACK TOGGLES ──────────────────────────────────────────────
  const [showReleaseMarker, setShowReleaseMarker] = useState<boolean>(true);
  const [showDistanceToRelease, setShowDistanceToRelease] = useState<boolean>(true);
  const [showFlightTrack, setShowFlightTrack] = useState<boolean>(true);
  const [flightTrackConfig, setFlightTrackConfig] = useState<FlightTrackConfig>({
    enabled: true,
    locationType: 'ALL',
    filterStartDate: '',
    filterEndDate: '',
    useColorPeriods: false,
    defaultColor: '#6366f1',
    lineWeight: 3,
    lineDashed: false,
    showTrackPoints: false,
    periods: [
      {
        id: 'period-1',
        label: '01/01/2026 → 30/04/2026',
        startDate: '2026-01-01',
        endDate: '2026-04-30',
        color: '#2563eb'
      },
      {
        id: 'period-2',
        label: '01/05/2026 → 22/10/2026',
        startDate: '2026-05-01',
        endDate: '2026-10-22',
        color: '#f97316'
      }
    ]
  });
  const [showGraticule, setShowGraticule] = useState<boolean>(true);
  const [graticuleData, setGraticuleData] = useState<GraticuleData>({
    latLines: [],
    lonLines: [],
    width: 800,
    height: 465
  });

  // ─── DRAG & DROP PERSONALIZATION MODE ──────────────────────────────────────
  const [isDragEnabled, setIsDragEnabled] = useState<boolean>(false);
  const [dragResetKey, setDragResetKey] = useState<number>(0);
  const [customCampDistPositions, setCustomCampDistPositions] = useState<{ [campId: string]: [number, number] }>({});
  const [customCampLabelPositions, setCustomCampLabelPositions] = useState<{ [campId: string]: [number, number] }>({});
  const [customReleaseDistPos, setCustomReleaseDistPos] = useState<[number, number] | null>(null);
  const [customReleaseMarkerPos, setCustomReleaseMarkerPos] = useState<[number, number] | null>(null);
  const [customLastPosMarkerPos, setCustomLastPosMarkerPos] = useState<[number, number] | null>(null);

  // Draggable label and distance positions for all PTTs
  const [customPttReleaseLabelPositions, setCustomPttReleaseLabelPositions] = useState<Record<string, [number, number]>>({});
  const [customPttLatestLabelPositions, setCustomPttLatestLabelPositions] = useState<Record<string, [number, number]>>({});
  const [customPttReleaseDistPositions, setCustomPttReleaseDistPositions] = useState<Record<string, [number, number]>>({});
  const [customPttCampDistPositions, setCustomPttCampDistPositions] = useState<Record<string, [number, number]>>({});
  const [customPttInterDistPositions, setCustomPttInterDistPositions] = useState<Record<string, [number, number]>>({});

  // Multi-PTT distance display options (Active / Inactive)
  const [showPttInterDistance, setShowPttInterDistance] = useState<boolean>(true);
  const [showAllPttCampDistance, setShowAllPttCampDistance] = useState<boolean>(true);
  const [showAllPttReleaseDistance, setShowAllPttReleaseDistance] = useState<boolean>(true);

  // ─── MAP CONTAINER REF & LABELS & TRACK SETTINGS ───────────────────────────
  const mapContainerRef = useRef<HTMLDivElement>(null);

  // Floating measurement bar drag & reposition state
  const [measureBarPos, setMeasureBarPos] = useState<{ x: number; y: number } | null>(null);
  const [isDraggingBar, setIsDraggingBar] = useState<boolean>(false);
  const dragBarStartRef = useRef<{ startX: number; startY: number; initX: number; initY: number } | null>(null);

  const handleBarPointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button')) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const rect = e.currentTarget.getBoundingClientRect();
    const parentRect = mapContainerRef.current?.getBoundingClientRect() || { left: 0, top: 0, width: 800, height: 600 };
    
    const currentX = measureBarPos ? measureBarPos.x : (rect.left - parentRect.left);
    const currentY = measureBarPos ? measureBarPos.y : (rect.top - parentRect.top);
    
    dragBarStartRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      initX: currentX,
      initY: currentY
    };
    setIsDraggingBar(true);
  }, [measureBarPos]);

  const handleBarPointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragBarStartRef.current || !isDraggingBar) return;
    const dx = e.clientX - dragBarStartRef.current.startX;
    const dy = e.clientY - dragBarStartRef.current.startY;
    
    const parentRect = mapContainerRef.current?.getBoundingClientRect();
    const maxW = parentRect ? parentRect.width - 120 : 800;
    const maxH = parentRect ? parentRect.height - 35 : 600;
    
    const newX = Math.max(8, Math.min(maxW, dragBarStartRef.current.initX + dx));
    const newY = Math.max(8, Math.min(maxH, dragBarStartRef.current.initY + dy));
    
    setMeasureBarPos({ x: newX, y: newY });
  }, [isDraggingBar]);

  const handleBarPointerUp = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (dragBarStartRef.current) {
      try {
        (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
      } catch {}
      dragBarStartRef.current = null;
      setIsDraggingBar(false);
    }
  }, []);
  const [coordFormat, setCoordFormat] = useState<'DD' | 'DMM' | 'DMS'>('DMM');
  const [distUnit, setDistUnit] = useState<'km' | 'mi'>('km');

  // Single unified ReportSubject feeding all blocks (§1)
  const [reportSubject, setReportSubject] = useState<ReportSubject>(() =>
    resolveReportSubject(initialPtt, birds, transmitters, reportLanguage)
  );

  // Keep reportSubject & bird metadata synchronized whenever selectedPttId, fleet data, or language changes
  const lastSubjectSyncKeyRef = useRef<string>('');
  const lastMetadataResetPttRef = useRef<string>(initialPtt);
  useEffect(() => {
    const targetPtt = selectedPttId || initialPtt;
    const subject = resolveReportSubject(targetPtt, birds, transmitters, reportLanguage);
    const syncKey = `${targetPtt}|${birds.length}|${transmitters.length}|${reportLanguage}|${subject.display.birdId}|${subject.display.ringNumber}|${subject.status}`;
    if (lastSubjectSyncKeyRef.current !== syncKey) {
      lastSubjectSyncKeyRef.current = syncKey;
      setReportSubject(subject);
    }

    if (lastMetadataResetPttRef.current !== targetPtt) {
      lastMetadataResetPttRef.current = targetPtt;
      const savedForTarget = loadReportConfigForId(targetPtt);
      if (!savedForTarget) {
        const rawSex = String(subject.bird?.sex || '').trim().toUpperCase();
        const mappedGender = rawSex === 'M' || rawSex === 'MALE' ? 'ذكر' : rawSex === 'F' || rawSex === 'FEMALE' ? 'أنثى' : '';
        setCustomMetadata(prev => ({
          ...prev,
          birdRing: subject.display.ringNumber || 'NA',
          species: subject.bird?.species || prev.species,
          gender: mappedGender || prev.gender,
          birdStatus: subject.status || prev.birdStatus,
          regionName: '',
          frequency: (subject.active as any)?.frequency ? String((subject.active as any).frequency) : prev.frequency,
        }));
      }
    }
  }, [selectedPttId, initialPtt, birds, transmitters, reportLanguage]);

  const [mapLabels, setMapLabels] = useState<MapLabel[]>(() => {
    try {
      return JSON.parse(localStorage.getItem('hbtrack_map_labels') || '[]');
    } catch {
      return [];
    }
  });

  useEffect(() => {
    localStorage.setItem('hbtrack_map_labels', JSON.stringify(mapLabels));
  }, [mapLabels]);

  // Dedicated single source of truth for report track settings
  const {
    committed: committedTrackSettings,
    draft: draftTrackSettings,
    preview: effectiveTrackSettings,
    updateDraft: handleTrackPreviewSettings,
    apply: handleApplyTrackSettings,
    cancel: handleCancelTrackSettings,
    reset: handleResetTrackSettings,
    importFromLive: handleImportTrackFromLive,
    isPreviewActive: isTrackPreviewActive
  } = useReportTrackSettings(selectedPttId);

  const [mapElements, setMapElements] = useState<MapElements>(DEFAULT_MAP_ELEMENTS);

  // ─── PER-ID SAVE & ONE-SHOT RESTORE (Non-intrusive: never locks pan/zoom/drag) ──
  const loadedPerIdRef = useRef<string | null>(null);
  const hasCustomViewportRef = useRef<boolean>(false);
  const savedViewportRef = useRef<{ center: [number, number]; zoom: number } | null>(null);
  const [justSavedPerId, setJustSavedPerId] = useState<string | null>(null);
  const [insetMapPos, setInsetMapPos] = useState<{ x: number; y: number }>({ x: 14, y: 14 });
  const [insetMapSize, setInsetMapSize] = useState<{ width: number; height: number }>({ width: 280, height: 215 });
  const [insetMapZoom, setInsetMapZoom] = useState<number>(10);
  const [insetIconScale, setInsetIconScale] = useState<number>(1.0);
  const [insetLabelScale, setInsetLabelScale] = useState<number>(1.0);
  const [insetIdLabelPos, setInsetIdLabelPos] = useState<[number, number] | null>(null);
  const [insetDateLabelPos, setInsetDateLabelPos] = useState<[number, number] | null>(null);
  const [insetArrowEnabled, setInsetArrowEnabled] = useState<boolean>(true);
  const [insetArrowColor, setInsetArrowColor] = useState<string>('#9a6b38');
  const [insetArrowSize, setInsetArrowSize] = useState<number>(3.5);
  const [insetBorderColor, setInsetBorderColor] = useState<string>('#8b5e34');
  const [insetTrackType, setInsetTrackType] = useState<'ALL' | 'GPS' | 'DOPPLER'>('ALL');

  // Sync with exportedMapView
  useEffect(() => {
    if (exportedMapView) {
      if (exportedMapView.transmitterId) setSelectedPttId(exportedMapView.transmitterId);
      if (exportedMapView.center) setMapCenter(exportedMapView.center);
      if (exportedMapView.zoom) setMapZoom(exportedMapView.zoom);
      if (exportedMapView.baseLayer) setActiveBaseLayer(exportedMapView.baseLayer as any);
      if (exportedMapView.mapSnapshotImage) {
        setMapSnapshotUrl(exportedMapView.mapSnapshotImage);
        setMapDisplayMode('snapshot');
      }
      setFitKey(k => k + 1);
    }
  }, [exportedMapView]);

  // Loading & Customization State
  const [isLoadingTelemetry, setIsLoadingTelemetry] = useState<boolean>(false);
  const [loadedTelemetryForPtt, setLoadedTelemetryForPtt] = useState<string | null>(null);
  const autoExportFiredForRef = useRef<string | null>(null);
  const [isExportingPdf, setIsExportingPdf] = useState<boolean>(false);
  const [isExportingPng, setIsExportingPng] = useState<boolean>(false);
  const [isReportFullscreen, setIsReportFullscreen] = useState<boolean>(false);
  const [isWorkspaceFullscreen, setIsWorkspaceFullscreen] = useState<boolean>(false);
  const [showCustomizer, setShowCustomizer] = useState<boolean>(false);

  // Toggle Workspace Fullscreen (entire custom report & map production studio)
  const handleToggleWorkspaceFullscreen = useCallback(() => {
    setIsWorkspaceFullscreen(prev => {
      const next = !prev;
      if (next) {
        if (typeof document !== 'undefined' && !document.fullscreenElement && document.documentElement?.requestFullscreen) {
          document.documentElement.requestFullscreen().catch(() => {});
        }
      } else {
        if (typeof document !== 'undefined' && document.fullscreenElement && document.exitFullscreen) {
          document.exitFullscreen().catch(() => {});
        }
      }
      return next;
    });
  }, []);

  // Keyboard shortcut: Escape exits fullscreen modes
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (isReportFullscreen) {
          setIsReportFullscreen(false);
        } else if (isWorkspaceFullscreen) {
          setIsWorkspaceFullscreen(false);
          if (typeof document !== 'undefined' && document.fullscreenElement && document.exitFullscreen) {
            document.exitFullscreen().catch(() => {});
          }
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isReportFullscreen, isWorkspaceFullscreen]);

  // Sync with native browser fullscreen exit (e.g. user pressed Esc on macOS)
  useEffect(() => {
    const handleNativeFullscreenChange = () => {
      if (!document.fullscreenElement && isWorkspaceFullscreen) {
        // Native fullscreen exited; sync state
        setIsWorkspaceFullscreen(false);
      }
    };
    document.addEventListener('fullscreenchange', handleNativeFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', handleNativeFullscreenChange);
  }, [isWorkspaceFullscreen]);

  // Lock outer scroll when any fullscreen mode is active
  useEffect(() => {
    if (isWorkspaceFullscreen || isReportFullscreen) {
      const originalOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
      return () => {
        document.body.style.overflow = originalOverflow;
      };
    }
  }, [isWorkspaceFullscreen, isReportFullscreen]);

  // ─── CHANGEABLE TABLE STATE ────────────────────────────────────────────────
  const [tableMode, setTableMode] = useState<'standard' | 'history_list' | 'both'>('standard');
  const [isTableEditing, setIsTableEditing] = useState<boolean>(false);
  const [historyRowCount, setHistoryRowCount] = useState<number>(8);

  // ─── PERSISTENT SETTINGS SAVE/LOAD ──────────────────────────────────────────
  useEffect(() => {
    const saved = localStorage.getItem('hbtrack_report_settings');
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (parsed.customMetadata) {
          const isExplicitTarget = Boolean(autoGenerateForId) || Boolean(exportedMapView?.transmitterId) || (selectedPttId && selectedPttId !== '244289');
          if (isExplicitTarget) {
            // Only apply global org/footer branding — never overwrite another bird's identity/region with stale 244289 metadata
            setCustomMetadata(prev => ({
              ...prev,
              agencyNameAr: parsed.customMetadata.agencyNameAr ?? prev.agencyNameAr,
              agencyNameEn: parsed.customMetadata.agencyNameEn ?? prev.agencyNameEn,
              footerLeft: parsed.customMetadata.footerLeft ?? prev.footerLeft,
              footerRight: parsed.customMetadata.footerRight ?? prev.footerRight,
            }));
          } else {
            setCustomMetadata(parsed.customMetadata);
          }
        }
        if (parsed.logoLeftUrl) setLogoLeftUrl(parsed.logoLeftUrl);
        if (parsed.logoLeftHeight) setLogoLeftHeight(parsed.logoLeftHeight);
        if (parsed.logoLeftWidth) setLogoLeftWidth(parsed.logoLeftWidth);
        if (parsed.logoRightUrl) setLogoRightUrl(parsed.logoRightUrl === '/qatar-emblem.png' ? '/external-reserves-office-logo.png' : parsed.logoRightUrl);
        if (parsed.logoRightHeight) setLogoRightHeight(parsed.logoRightHeight);
        if (parsed.logoRightWidth) setLogoRightWidth(parsed.logoRightWidth);

        // Do not let global fallback defaults overwrite a transmitter's saved per-ID config
        if (loadReportConfigForId(selectedPttId)) return;

        if (parsed.legendItems) setLegendItems(parsed.legendItems);
        if (parsed.showGoogleLabels !== undefined) setShowGoogleLabels(parsed.showGoogleLabels);
        if (parsed.activeBaseLayer) setActiveBaseLayer(parsed.activeBaseLayer);
        if (parsed.showFooter !== undefined) setShowFooter(parsed.showFooter);
        if (parsed.showFlightTrack !== undefined) setShowFlightTrack(parsed.showFlightTrack);
        if (parsed.showGraticule !== undefined) setShowGraticule(parsed.showGraticule);
        if (parsed.tableMode) setTableMode(parsed.tableMode);
        if (parsed.reportLanguage) setReportLanguage(parsed.reportLanguage);
        if (parsed.mapImageFit) setMapImageFit(parsed.mapImageFit);
        if (parsed.sectionVisibility) setSectionVisibility(prev => ({ ...prev, ...parsed.sectionVisibility, frequencyRow: parsed.sectionVisibility.frequencyRow ?? false }));
        if (parsed.themeColors) setThemeColors(parsed.themeColors);
        if (parsed.flightTrackConfig) setFlightTrackConfig(parsed.flightTrackConfig);
      } catch (e) {
        console.error('Failed to parse saved report settings', e);
      }
    }
  }, []);

  const saveSettings = () => {
    const settings = {
      customMetadata,
      logoLeftUrl,
      logoLeftHeight,
      logoLeftWidth,
      logoRightUrl,
      logoRightHeight,
      logoRightWidth,
      legendItems,
      showGoogleLabels,
      activeBaseLayer,
      showFooter,
      showFlightTrack,
      showGraticule,
      tableMode,
      reportLanguage,
      mapImageFit,
      sectionVisibility,
      themeColors,
      flightTrackConfig
    };
    localStorage.setItem('hbtrack_report_settings', JSON.stringify(settings));
    saveConfigForCurrentId();
  };


  // Editable Bird & Header & Footer Metadata
  const [customMetadata, setCustomMetadata] = useState<{
    birdRing: string;
    species: string;
    gender: string;
    birdStatus: string;
    frequency?: string;
    issueDate: string;
    reportTitle: string;
    regionName: string;
    tempChartTitle: string;
    agencyNameAr: string;
    agencyNameEn: string;
    footerRight: string;
    footerLeft: string;
    statDistFromRelease: string;
    statDirection: string;
    statDirectionDeg: string;
    statDistToCamp: string;
    statDistanceTraveled: string;
    statDuration: string;
  }>({
    birdRing: 'NA',
    statDistFromRelease: '',
    statDirection: '',
    statDirectionDeg: '',
    statDistToCamp: '',
    statDistanceTraveled: '',
    statDuration: '',

    species: 'وحش',
    gender: 'ذكر',
    birdStatus: 'حي',
    frequency: '',
    issueDate: formatDateYYYYMMDD(new Date()) || '2026-10-09',
    reportTitle: 'تقرير متابعة طائر حبارى مزود بجهاز تتبع',
    regionName: '',
    tempChartTitle: '',
    agencyNameAr: 'مكتب محميات الدولة الخارجية',
    agencyNameEn: 'External Reserves Office of The State',
    footerRight: 'المركز القطري لتكاثر الحبارى والصقور – كازاخستان',
    footerLeft: ''
  });

  // Editable Telemetry Values
  const [telemetryData, setTelemetryData] = useState<{
    releasePos: { lat: number; lon: number; dateStr: string };
    lastGpsPos: { lat: number; lon: number; dateStr: string };
    rawGpsCount: number;
    dataSource: 'telemetry' | 'manual' | 'reference_pdf';
  }>({
    releasePos: { lat: 46.94415, lon: 66.8242, dateStr: '16-10-2024' },
    lastGpsPos: { lat: 46.9965, lon: 67.0222, dateStr: '01-10-2026' },
    rawGpsCount: 0,
    dataSource: 'reference_pdf'
  });

  // History Trajectory Records Table (changeable & uploaded from transmitter history)
  const [historyRows, setHistoryRows] = useState<HistoryTableRow[]>([]);
  const [allHistoryPoints, setAllHistoryPoints] = useState<Array<[number, number]>>([]);
  const [rawHistoryRecords, setRawHistoryRecords] = useState<any[]>([]);
  const [historyUploadNotice, setHistoryUploadNotice] = useState<string | null>(null);

  // Self-contained data hook for report track fixes (same source as live map history)
  const { fixes: reportFixes, isLoading: isReportFixesLoading } = useReportFixes(selectedPttId);
  const isDebugTrack = useMemo(() => {
    if (typeof window === 'undefined') return false;
    return new URLSearchParams(window.location.search).get('debug') === 'track';
  }, []);

  // Pure track render model: filters (type, dates), periods, markers, and thinned labels
  const trackRenderModel = useMemo(() => {
    return buildTrackRenderModel(reportFixes, effectiveTrackSettings);
  }, [reportFixes, effectiveTrackSettings]);

  // Pure track render models for additional PTTs: synchronizes with effectiveTrackSettings (type, dates, style)
  const additionalPttRenderModels = useMemo(() => {
    const models: Record<string, TrackRenderModel> = {};
    activePttIds.slice(1).forEach((pttId, idx) => {
      const data = additionalPttData[pttId];
      const fixes = data?.fixes || [];
      const color = MULTI_PTT_COLORS[(idx + 1) % MULTI_PTT_COLORS.length];
      models[pttId] = buildTrackRenderModel(fixes, {
        ...effectiveTrackSettings,
        color
      });
    });
    return models;
  }, [activePttIds, additionalPttData, effectiveTrackSettings]);

  // Live GPS vs Doppler counts for popover (includes all active PTTs)
  const trackCounts = useMemo(() => {
    let gps = 0;
    let doppler = 0;
    for (const f of reportFixes) {
      if (f.kind === 'GPS') gps++;
      else if (f.kind === 'DOPPLER') doppler++;
    }
    activePttIds.slice(1).forEach(pttId => {
      const fixes = additionalPttData[pttId]?.fixes || [];
      for (const f of fixes) {
        if (f.kind === 'GPS') gps++;
        else if (f.kind === 'DOPPLER') doppler++;
      }
    });
    const addShown: number = Object.values(additionalPttRenderModels).reduce<number>((acc, m: any) => acc + (Number(m?.shown) || 0), 0);
    const addTotal: number = Object.values(additionalPttRenderModels).reduce<number>((acc, m: any) => acc + (Number(m?.total) || 0), 0);
    return {
      gps,
      doppler,
      total: reportFixes.length + addTotal,
      shown: trackRenderModel.shown + addShown
    };
  }, [reportFixes, trackRenderModel.shown, activePttIds, additionalPttData, additionalPttRenderModels]);

  // Leaflet Map adapter for SVG overlay
  const trackMapAdapter = useMemo(() => {
    return (mapInstance && (mapInstance as any)._mapPane) ? leafletAdapter(mapInstance) : null;
  }, [mapInstance]);

  const coloredTrackSegments = useMemo(() => {
    return trackRenderModel.segments.map((seg, idx) => ({
      id: seg.periodId || `seg-${idx}`,
      label: effectiveTrackSettings.periods.find(p => p.id === seg.periodId)?.label || `${seg.coords[0]?.[0]} → ${seg.coords.at(-1)?.[0]}`,
      color: seg.color,
      positions: seg.coords,
      pointCount: seg.coords.length,
      startDate: '',
      endDate: ''
    }));
  }, [trackRenderModel.segments, effectiveTrackSettings.periods]);

  const activeTrackPoints = useMemo(() => {
    return trackRenderModel.filtered.map(f => ({
      lat: f.lat,
      lon: f.lon,
      ts: f.t,
      type: f.kind,
      color: effectiveTrackSettings.color
    }));
  }, [trackRenderModel.filtered, effectiveTrackSettings.color]);

  const activeTrackPositions: [number, number][] = useMemo(
    () => trackRenderModel.filtered.map(p => [p.lat, p.lon] as [number, number]),
    [trackRenderModel.filtered]
  );

  const trackDateRange = useMemo(() => {
    if (!reportFixes.length) return undefined;
    const firstIso = new Date(reportFixes[0].t).toISOString().slice(0, 10);
    const lastIso = new Date(reportFixes[reportFixes.length - 1].t).toISOString().slice(0, 10);
    return { from: firstIso, to: lastIso };
  }, [reportFixes]);

  // Distance traveled based on GPS fixes only within chosen track customized path date range
  const calculatedDistanceTraveledKm = useMemo(() => {
    let loIso = effectiveTrackSettings.from;
    let hiIso = effectiveTrackSettings.to;

    if (!loIso && !hiIso && effectiveTrackSettings.periodsEnabled && effectiveTrackSettings.periods.length > 0) {
      const sortedStarts = effectiveTrackSettings.periods.map(p => p.from).filter(Boolean).sort();
      const sortedEnds = effectiveTrackSettings.periods.map(p => p.to).filter(Boolean).sort();
      if (sortedStarts.length > 0) loIso = sortedStarts[0];
      if (sortedEnds.length > 0) hiIso = sortedEnds[sortedEnds.length - 1];
    }

    const lo = loIso ? Date.parse(`${loIso}T00:00:00.000Z`) : -Infinity;
    const hi = hiIso ? Date.parse(`${hiIso}T23:59:59.999Z`) : Infinity;

    let gpsPoints: Array<{ lat: number; lon: number; t: number }> = [];

    if (reportFixes && reportFixes.length > 0) {
      gpsPoints = reportFixes
        .filter(f => f.kind === 'GPS' && f.t >= lo && f.t <= hi && !isNaN(f.lat) && !isNaN(f.lon) && f.lat !== 0 && f.lon !== 0)
        .map(f => ({ lat: f.lat, lon: f.lon, t: f.t }))
        .sort((a, b) => a.t - b.t);
    } else if (historyRows && historyRows.length > 0) {
      gpsPoints = historyRows
        .filter(r => r.type === 'GPS' && !isNaN(r.lat) && !isNaN(r.lon) && r.lat !== 0 && r.lon !== 0)
        .map(r => {
          const t = Date.parse(`${r.dateStr}T${r.timeStr || '00:00:00'}Z`) || 0;
          return { lat: r.lat, lon: r.lon, t };
        })
        .filter(p => p.t >= lo && p.t <= hi)
        .sort((a, b) => a.t - b.t);
    }

    if (gpsPoints.length < 2) return 0;

    let totalDist = 0;
    for (let i = 0; i < gpsPoints.length - 1; i++) {
      const p1 = gpsPoints[i];
      const p2 = gpsPoints[i + 1];
      const d = calculateDistanceKm(p1.lat, p1.lon, p2.lat, p2.lon);
      if (!isNaN(d) && d > 0) {
        totalDist += d;
      }
    }
    return Math.round(totalDist * 100) / 100;
  }, [reportFixes, historyRows, effectiveTrackSettings.from, effectiveTrackSettings.to, effectiveTrackSettings.periodsEnabled, effectiveTrackSettings.periods]);

  const T = {
    reportTitle: reportLanguage === 'ar'
      ? (customMetadata.reportTitle && !customMetadata.reportTitle.includes('Tracking Report') ? customMetadata.reportTitle : getReportString('report.title', 'ar'))
      : (customMetadata.reportTitle && !customMetadata.reportTitle.includes('تقرير') ? customMetadata.reportTitle : getReportString('report.title', reportLanguage)),
    issueDateLabel: getReportString('report.issueDate', reportLanguage),
    transmitterLabel: getReportString('report.birdId', reportLanguage),
    regionLabel: reportLanguage === 'ar' ? 'منطقة' : 'Region',
    campLabel: reportLanguage === 'ar' ? 'مخيم' : 'Camp',
    birdData: reportLanguage === 'ar' ? 'بيانات الطائر' : 'Bird Data',
    txId: reportLanguage === 'ar' ? 'رقم جهاز التتبع' : 'Transmitter ID',
    frequency: reportLanguage === 'ar' ? 'التردد' : 'Frequency',
    ringId: reportLanguage === 'ar' ? 'رقم الحجل' : 'Ring Number',
    species: reportLanguage === 'ar' ? 'النوعية' : 'Species',
    gender: reportLanguage === 'ar' ? 'الجنس' : 'Gender',
    status: reportLanguage === 'ar' ? 'حالة الطائر' : 'Bird Status',
    installHead: reportLanguage === 'ar' ? 'تركيب الجهاز' : 'Release',
    lastHead: reportLanguage === 'ar' ? 'آخر موقع' : 'Latest Location',
    dateHeader: reportLanguage === 'ar' ? 'التاريخ' : 'Date',
    latHeader: reportLanguage === 'ar' ? 'خط العرض (N)' : 'Latitude (N)',
    lonHeader: reportLanguage === 'ar' ? 'خط الطول (E)' : 'Longitude (E)',
    followUp: reportLanguage === 'ar' ? 'مدة المتابعة' : 'Follow-up Duration',
    days: reportLanguage === 'ar' ? 'يوم' : 'days',
    distToCamp: reportLanguage === 'ar' ? 'البعد عن المخيم' : 'Distance to Camp',
    direction: reportLanguage === 'ar' ? 'الاتجاه' : 'Direction',
    distFromRelease: reportLanguage === 'ar' ? 'المسافة من موقع التركيب' : 'Distance from Release',
    distanceTraveled: reportLanguage === 'ar' ? 'المسافة المقطوعة' : 'Distance Traveled',
    agencyAr: reportLanguage === 'ar' ? customMetadata.agencyNameAr : customMetadata.agencyNameEn,
    agencyEn: reportLanguage === 'ar' ? customMetadata.agencyNameEn : customMetadata.agencyNameAr,
    footerLeft: customMetadata.footerLeft,
    footerRight: reportLanguage === 'ar' ? customMetadata.footerRight : customMetadata.footerRight.includes('المركز القطري') ? 'Qatar Center for Houbara Breeding - Kazakhstan' : customMetadata.footerRight
  };

  const translateValue = (val: string) => {
    if (!val) return val;
    let res = val.trim();
    if (reportLanguage === 'en') {
      const dict: any = { 
        'حي': 'Alive', 'ميت': 'Dead', 'مفقود': 'Lost', 'ذكر': 'Male', 'أنثى': 'Female', 'وحش': 'Wild', 'إكثار أسري': 'Captive', 'NA': 'NA', 'كازاخستان': 'Kazakhstan',
        'موقع تركيب الجهاز': 'Release Location', 'موقع الإطلاق': 'Release Location', 'تركيب الجهاز': 'Release', 'آخر موقع': 'Latest Location', 'مخيم': 'Camp', 'طريق رئيسي': 'Main Road', 'مدن وقرى': 'Cities & Villages', 'البعد عنه': 'Distance to Camp', 'البعد عن المخيم': 'Distance to Camp',
        'مسار الطيران': 'Flight Track', 'مسار التتبع': 'Flight Track',
        'جيزقازغان': 'Zhezqazgan', 'ألماتي': 'Almaty', 'أوزبكستان': 'Uzbekistan', 'أوزباكستان': 'Uzbekistan', 'البنود': 'El Bnoud',
        'شمال': 'North', 'شمال شرق': 'Northeast', 'شرق': 'East', 'جنوب شرق': 'Southeast',
        'جنوب': 'South', 'جنوب غرب': 'Southwest', 'غرب': 'West', 'شمال غرب': 'Northwest'
      };
      if (dict[res]) return dict[res];
      if (res.includes('آخر موقع')) res = res.replace('آخر موقع', 'Latest Location');
      if (res.includes('البعد') || res.includes('المخيمات')) res = 'Distance to Camp';
      if (res.includes('مسار التتبع') || res.includes('مسار الطيران')) res = 'Flight Track';
      if (res.includes('مخيم جيزقازغان')) res = 'Zhezqazgan camp';
      else if (res.includes('جيزقازغان')) res = 'Zhezqazgan';
      if (res.includes('مخيم ألماتي')) res = 'Almaty camp';
      else if (res.includes('ألماتي')) res = 'Almaty';
      if (res.includes('مخيم البنود')) res = 'El Bnoud camp';
      else if (res.includes('البنود')) res = 'El Bnoud';
      if (res.includes('مخيم أوزبكستان') || res.includes('مخيم أوزباكستان')) res = 'Uzbekistan camp';
      else if (res.includes('أوزبكستان') || res.includes('أوزباكستان')) res = 'Uzbekistan';
      return res;
    } else {
      // reportLanguage === 'ar'
      const dictEnToAr: Record<string, string> = {
        'Alive': 'حي', 'Dead': 'ميت', 'Lost': 'مفقود', 'Male': 'ذكر', 'Female': 'أنثى', 'Wild': 'وحش', 'Captive': 'إكثار أسري', 'NA': 'NA', 'Kazakhstan': 'كازاخستان',
        'Release Location': 'موقع تركيب الجهاز', 'Release': 'تركيب الجهاز', 'Latest Location': 'آخر موقع', 'Camp': 'مخيم', 'Main Road': 'طريق رئيسي', 'Cities & Villages': 'مدن وقرى', 'Cities & Towns': 'مدن وقرى', 'Distance to Camp': 'البعد عن المخيم', 'Distance from Release': 'المسافة من موقع الإطلاق', 'Distance from Release point': 'المسافة من نقطة الإطلاق',
        'Flight Track': 'مسار التتبع', 'Track': 'مسار التتبع',
        'Zhezqazgan': 'جيزقازغان', 'Almaty': 'ألماتي', 'Uzbekistan': 'أوزبكستان', 'El Bnoud': 'البنود',
        'North': 'شمال', 'Northeast': 'شمال شرق', 'East': 'شرق', 'Southeast': 'جنوب شرق',
        'South': 'جنوب', 'Southwest': 'جنوب غرب', 'West': 'غرب', 'Northwest': 'شمال غرب'
      };
      if (dictEnToAr[res]) return dictEnToAr[res];
      if (res.toLowerCase().includes('latest location')) res = 'آخر موقع';
      if (res.toLowerCase().includes('flight track') || res.toLowerCase() === 'track') res = 'مسار التتبع';
      if (res.toLowerCase().includes('distance to camp')) res = 'المسافة إلى المخيم';
      if (res.toLowerCase().includes('distance from release')) res = 'المسافة من موقع الإطلاق';
      if (res.toLowerCase().includes('zhezqazgan camp')) res = 'مخيم جيزقازغان';
      else if (res.toLowerCase().includes('zhezqazgan')) res = 'جيزقازغان';
      if (res.toLowerCase().includes('almaty camp')) res = 'مخيم ألماتي';
      else if (res.toLowerCase().includes('almaty')) res = 'ألماتي';
      if (res.toLowerCase().includes('el bnoud camp')) res = 'مخيم البنود';
      else if (res.toLowerCase().includes('el bnoud')) res = 'البنود';
      if (res.toLowerCase().includes('uzbekistan camp')) res = 'مخيم أوزبكستان';
      else if (res.toLowerCase().includes('uzbekistan')) res = 'أوزبكستان';
      return res;
    }
  };

  const getBearingLabel = (deg: number) => {
    return formatBearingByLanguage(deg, reportLanguage).text;
  };


  const reportContainerRef = useRef<HTMLDivElement>(null);
  const mapViewportRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const coverPageRef = useRef<HTMLDivElement>(null);
  const [coverTitle, setCoverTitle] = useState('Houbara Bustard Tracking Report');
  const [coverDate, setCoverDate] = useState(new Date().toISOString().slice(0, 10));
  const [coverCount, setCoverCount] = useState(0);
  const [coverPages, setCoverPages] = useState<ReportBookPage[]>([]);
  const [coverCategory, setCoverCategory] = useState<ReportBookCategory>('almaty');
  const [coverNotes, setCoverNotes] = useState<string>(() => {
    try { return localStorage.getItem('hbtrack_cover_notes') || ''; } catch { return ''; }
  });
  const [isCoverPreviewOpen, setIsCoverPreviewOpen] = useState(false);
  const [isCollectionsOpen, setIsCollectionsOpen] = useState(false);

  const handleBeforeExport = useCallback((book: ReportBookMeta, pages: ReportBookPage[]) => {
    setCoverTitle(book.title);
    setCoverDate(book.issueDate);
    setCoverCount(pages.length);
    setCoverPages(pages);
    setCoverCategory(book.category);
    if (book.notes) setCoverNotes(book.notes);
  }, []);

  // ─── CUSTOM LOGOS & QGIS MAP UPLOAD (USER REQUESTED) ────────────────────────
  const [logoLeftUrl, setLogoLeftUrl] = useState<string>('/qatar-houbara-center-logo.png');
  const [logoRightUrl, setLogoRightUrl] = useState<string>('/external-reserves-office-logo.png');
  const [mapImageFit, setMapImageFit] = useState<'cover' | 'contain' | 'fill'>('cover');

  // Logo Dimensions Management (User requested: click and adjust dimensions)
  const [logoLeftHeight, setLogoLeftHeight] = useState<number>(78);
  const [logoLeftWidth, setLogoLeftWidth] = useState<number>(260);
  const [logoRightHeight, setLogoRightHeight] = useState<number>(64);
  const [logoRightWidth, setLogoRightWidth] = useState<number>(280);
  const [activeResizingLogo, setActiveResizingLogo] = useState<'left' | 'right' | null>(null);

  const mapImageInputRef = useRef<HTMLInputElement>(null);
  const logoLeftInputRef = useRef<HTMLInputElement>(null);
  const logoRightInputRef = useRef<HTMLInputElement>(null);

  const handleMapImageUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      const result = event.target?.result as string;
      if (result) {
        setMapSnapshotUrl(result);
        setMapDisplayMode('snapshot');
        setHistoryUploadNotice(`تم بنجاح تحميل خريطة QGIS (${file.name}) وتثبيتها في نافذة الخريطة.`);
      }
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleLogoUpload = (e: React.ChangeEvent<HTMLInputElement>, side: 'left' | 'right') => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      const result = event.target?.result as string;
      if (result) {
        if (side === 'left') {
          setLogoLeftUrl(result);
          setHistoryUploadNotice(`تم بنجاح تحديث الشعار الأيسر (${file.name}).`);
        } else {
          setLogoRightUrl(result);
          setHistoryUploadNotice(`تم بنجاح تحديث الشعار الأيمن (${file.name}).`);
        }
      }
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  // Close logo resizing popover when clicking outside
  useEffect(() => {
    const handleGlobalClick = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest('.logo-control-popover') && 
          !(e.target as HTMLElement).closest('.logo-clickable-container')) {
        setActiveResizingLogo(null);
      }
    };
    if (activeResizingLogo) {
      document.addEventListener('mousedown', handleGlobalClick);
      return () => document.removeEventListener('mousedown', handleGlobalClick);
    }
  }, [activeResizingLogo]);

  // Check if transmitter ID is NA -> Fallback to Ring ID
  const isPttNA = useMemo(() => {
    const raw = String(selectedPttId || '').trim().toUpperCase();
    return !raw || raw === 'NA' || raw === 'N/A' || raw === 'NONE';
  }, [selectedPttId]);

  const displayTransmitterLabel = useMemo(() => {
    if (isPttNA) {
      return customMetadata.birdRing || 'NA';
    }
    return String(selectedPttId).replace(/^trans-/, '');
  }, [isPttNA, selectedPttId, customMetadata.birdRing]);

  const currentTransmitter = useMemo(() => {
    if (reportSubject.active) return reportSubject.active;
    const clean = String(selectedPttId || '').trim().replace(/^trans-/, '');
    return transmitters.find(t =>
      String(t.platform_id) === clean ||
      String(t.id) === clean ||
      String(t.platform_id) === String(selectedPttId) ||
      String(t.id) === String(selectedPttId)
    );
  }, [reportSubject.active, transmitters, selectedPttId]);

  const autoFrequency = useMemo(() => {
    return currentTransmitter?.frequency || '';
  }, [currentTransmitter]);

  // Distance between camps (Zhezkazgan & Almaty)
  const campDistanceKm = useMemo(() => {
    if (FIXED_FIELD_CAMPS.length >= 2) {
      const c1 = FIXED_FIELD_CAMPS[0];
      const c2 = FIXED_FIELD_CAMPS[1];
      return calculateDistanceKm(c1.lat, c1.lon, c2.lat, c2.lon).toFixed(1);
    }
    return '0.0';
  }, []);

  const campsMidpoint = useMemo<[number, number]>(() => {
    if (FIXED_FIELD_CAMPS.length >= 2) {
      return [
        (FIXED_FIELD_CAMPS[0].lat + FIXED_FIELD_CAMPS[1].lat) / 2,
        (FIXED_FIELD_CAMPS[0].lon + FIXED_FIELD_CAMPS[1].lon) / 2
      ];
    }
    return [45.2, 72.1];
  }, []);

  // Distance Measurement Tool Calculations (Multi-measurement support)
  const calcPointsDistKm = useCallback((pts: [number, number][]): string => {
    if (pts.length < 2) return '0.00';
    let total = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      total += calculateDistanceKm(
        pts[i][0], pts[i][1],
        pts[i + 1][0], pts[i + 1][1]
      );
    }
    return total.toFixed(2);
  }, []);

  const calcPointsSegments = useCallback((pts: [number, number][]) => {
    if (pts.length < 2) return [];
    const list: { midpoint: [number, number]; distKm: string }[] = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const p1 = pts[i];
      const p2 = pts[i + 1];
      const d = calculateDistanceKm(p1[0], p1[1], p2[0], p2[1]);
      list.push({
        midpoint: [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2],
        distKm: d.toFixed(2)
      });
    }
    return list;
  }, []);

  const totalMeasurePointsCount = useMemo(() => {
    return savedMeasurements.reduce((acc, m) => acc + m.points.length, 0) + currentMeasurePoints.length;
  }, [savedMeasurements, currentMeasurePoints]);

  const totalAllMeasureDistanceKm = useMemo(() => {
    let sum = 0;
    savedMeasurements.forEach(m => {
      sum += parseFloat(m.totalKm) || 0;
    });
    if (currentMeasurePoints.length >= 2) {
      sum += parseFloat(calcPointsDistKm(currentMeasurePoints)) || 0;
    }
    return sum.toFixed(2);
  }, [savedMeasurements, currentMeasurePoints, calcPointsDistKm]);

  // Backward compatibility alias for total distance
  const totalMeasureDistanceKm = totalAllMeasureDistanceKm;

  // Validate current active measurement and add to saved list
  const handleValidateCurrentMeasure = useCallback(() => {
    if (currentMeasurePoints.length >= 2) {
      const dist = calcPointsDistKm(currentMeasurePoints);
      const color = MEASUREMENT_COLORS[savedMeasurements.length % MEASUREMENT_COLORS.length];
      const newMeasurement: MapMeasurement = {
        id: `measure-${Date.now()}-${savedMeasurements.length + 1}`,
        points: [...currentMeasurePoints],
        color,
        totalKm: dist
      };
      setSavedMeasurements(prev => [...prev, newMeasurement]);
      setCurrentMeasurePoints([]);
      setIsMeasuring(false);
    } else {
      setCurrentMeasurePoints([]);
      setIsMeasuring(false);
    }
  }, [currentMeasurePoints, savedMeasurements.length, calcPointsDistKm]);

  // Undo last point or last measurement
  const handleUndoLastMeasurement = useCallback(() => {
    if (currentMeasurePoints.length > 0) {
      setCurrentMeasurePoints(prev => prev.slice(0, -1));
    } else if (savedMeasurements.length > 0) {
      setSavedMeasurements(prev => prev.slice(0, -1));
    }
  }, [currentMeasurePoints.length, savedMeasurements.length]);

  // Clear all measurements
  const handleClearAllMeasurements = useCallback(() => {
    setSavedMeasurements([]);
    setCurrentMeasurePoints([]);
    setIsMeasuring(false);
  }, []);

  // ─── ONE SHARED LEGEND STORE (Pass 7 Single Source of Truth) ───────────────
  const legendStore = useMemo(() => {
    let initial = DEFAULT_LEGEND_STATE;
    try {
      const saved = localStorage.getItem('hbtrack_report_settings');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed.legend) initial = parsed.legend;
      }
    } catch (e) {
      console.error('Failed to load saved legend', e);
    }
    return createLegendStore(initial, (s) => {
      try {
        const saved = localStorage.getItem('hbtrack_report_settings');
        const parsed = saved ? JSON.parse(saved) : {};
        localStorage.setItem('hbtrack_report_settings', JSON.stringify({ ...parsed, legend: s }));
      } catch (e) {
        console.error('Failed to save legend', e);
      }
    });
  }, []);

  // ─── CUSTOMIZABLE MAP LEGEND ITEMS (ITEM BY ITEM) ───────────────────────────
  const [legendItems, setLegendItems] = useState<CustomLegendItem[]>([
    {
      id: 'release_pos',
      label: 'Release Location',
      color: '#701a2b',
      symbol: 'circle',
      visible: true
    },
    {
      id: 'last_pos',
      label: 'Latest Location',
      color: '#22c55e',
      symbol: 'circle',
      visible: true
    },
    {
      id: 'camps',
      label: 'Camp',
      color: '#f59e0b',
      symbol: 'tent',
      visible: true
    },
    {
      id: 'camp_dist',
      label: 'Distance to Camp',
      color: '#d97706',
      symbol: 'dashed-line',
      visible: true
    },
    {
      id: 'dist_release',
      label: 'Distance from Release',
      color: '#dc2626',
      symbol: 'dashed-line',
      visible: true
    },
    {
      id: 'flight_track',
      label: 'Flight Track',
      color: '#6366f1',
      symbol: 'line',
      visible: true
    },
    {
      id: 'main_road',
      label: 'Main Road',
      color: '#c4a47c',
      symbol: 'line',
      visible: true
    }
  ]);
  const [isLegendCustomizedByUser, setIsLegendCustomizedByUser] = useState<boolean>(false);
  const [isLegendEditorOpen, setIsLegendEditorOpen] = useState<boolean>(false);

  // Hydrate saved per-ID configuration on ID switch (placed after all report/legend state declarations)
  useEffect(() => {
    const ptt = String(selectedPttId || '').trim();
    if (!ptt || loadedPerIdRef.current === ptt) return;
    loadedPerIdRef.current = ptt;

    const saved = loadReportConfigForId(ptt);
    if (saved) {
      if (saved.hasCustomViewport && saved.mapCenter && saved.mapZoom !== undefined) {
        hasCustomViewportRef.current = true;
        savedViewportRef.current = { center: saved.mapCenter, zoom: saved.mapZoom };
        setMapCenter(saved.mapCenter);
        setMapZoom(saved.mapZoom);
        if (mapInstance && (mapInstance as any)._mapPane) {
          try {
            mapInstance.setView(saved.mapCenter, saved.mapZoom, { animate: false });
          } catch {}
        }
      } else {
        hasCustomViewportRef.current = false;
        savedViewportRef.current = null;
      }

      if (saved.activeBaseLayer) setActiveBaseLayer(saved.activeBaseLayer as any);
      if (saved.showGoogleLabels !== undefined) setShowGoogleLabels(saved.showGoogleLabels);
      if (saved.showGraticule !== undefined) setShowGraticule(saved.showGraticule);
      if (saved.showReleaseMarker !== undefined) setShowReleaseMarker(saved.showReleaseMarker);
      if (saved.showDistanceToRelease !== undefined) setShowDistanceToRelease(saved.showDistanceToRelease);
      if (saved.showFlightTrack !== undefined) setShowFlightTrack(saved.showFlightTrack);
      if (saved.visibleCampIds) setVisibleCampIds(saved.visibleCampIds);
      if (saved.campDistToLastEnabled) setCampDistToLastEnabled(saved.campDistToLastEnabled);
      if (saved.showCampDistance !== undefined) setShowCampDistance(saved.showCampDistance);
      if (saved.showPttInterDistance !== undefined) setShowPttInterDistance(saved.showPttInterDistance);
      if (saved.showAllPttCampDistance !== undefined) setShowAllPttCampDistance(saved.showAllPttCampDistance);
      if (saved.showAllPttReleaseDistance !== undefined) setShowAllPttReleaseDistance(saved.showAllPttReleaseDistance);
      if (saved.selectedCampId) setSelectedCampId(saved.selectedCampId);

      setCustomCampDistPositions(saved.customCampDistPositions || {});
      setCustomCampLabelPositions(saved.customCampLabelPositions || {});
      setCustomReleaseDistPos(saved.customReleaseDistPos ?? null);
      setCustomReleaseMarkerPos(saved.customReleaseMarkerPos ?? null);
      setCustomLastPosMarkerPos(saved.customLastPosMarkerPos ?? null);
      setCustomPttReleaseLabelPositions(saved.customPttReleaseLabelPositions || {});
      setCustomPttLatestLabelPositions(saved.customPttLatestLabelPositions || {});
      setCustomPttReleaseDistPositions(saved.customPttReleaseDistPositions || {});
      setCustomPttCampDistPositions(saved.customPttCampDistPositions || {});
      setCustomPttInterDistPositions(saved.customPttInterDistPositions || {});
      setMapLabels(saved.mapLabels || []);
      setSavedMeasurements(saved.savedMeasurements || []);

      if (saved.mapElements) setMapElements(saved.mapElements);
      if (saved.themeColors) setThemeColors(saved.themeColors);
      if (saved.sectionVisibility) setSectionVisibility(prev => ({ ...prev, ...saved.sectionVisibility }));
      if (saved.legendItems) setLegendItems(saved.legendItems);
      if (saved.isLegendCustomizedByUser !== undefined) setIsLegendCustomizedByUser(saved.isLegendCustomizedByUser);
      if (saved.legendState) legendStore.set(saved.legendState);
      if (saved.showFooter !== undefined) setShowFooter(saved.showFooter);
      if (saved.tableMode) setTableMode(saved.tableMode);
      if (saved.historyRowCount) setHistoryRowCount(saved.historyRowCount);
      if (saved.mapImageFit) setMapImageFit(saved.mapImageFit);
      if (saved.reportLanguage) setReportLanguage(saved.reportLanguage);
      if (saved.coordFormat) setCoordFormat(saved.coordFormat);
      if (saved.distUnit) setDistUnit(saved.distUnit);
      if (saved.flightTrackConfig) setFlightTrackConfig(saved.flightTrackConfig);
      if (saved.insetMapPos) setInsetMapPos(saved.insetMapPos);
      if (saved.insetMapSize) setInsetMapSize(saved.insetMapSize);
      if (saved.insetMapZoom !== undefined) setInsetMapZoom(saved.insetMapZoom);
      if (saved.insetIconScale !== undefined) setInsetIconScale(saved.insetIconScale);
      if (saved.insetLabelScale !== undefined) setInsetLabelScale(saved.insetLabelScale);
      setInsetIdLabelPos(saved.insetIdLabelPos ?? null);
      setInsetDateLabelPos(saved.insetDateLabelPos ?? null);
      setInsetArrowEnabled(saved.insetArrowEnabled ?? true);
      setInsetArrowColor(saved.insetArrowColor || '#9a6b38');
      setInsetArrowSize(saved.insetArrowSize ?? 3.5);
      setInsetBorderColor(saved.insetBorderColor || '#8b5e34');
      setInsetTrackType(saved.insetTrackType || 'ALL');
    } else {
      hasCustomViewportRef.current = false;
      savedViewportRef.current = null;
      setInsetIdLabelPos(null);
      setInsetDateLabelPos(null);
      setInsetArrowEnabled(true);
      setInsetArrowColor('#9a6b38');
      setInsetArrowSize(3.5);
      setInsetBorderColor('#8b5e34');
      setInsetTrackType('ALL');
      setCustomCampDistPositions({});
      setCustomCampLabelPositions({});
      setCustomReleaseDistPos(null);
      setCustomReleaseMarkerPos(null);
      setCustomLastPosMarkerPos(null);
      setCustomPttReleaseLabelPositions({});
      setCustomPttLatestLabelPositions({});
      setCustomPttReleaseDistPositions({});
      setCustomPttCampDistPositions({});
      setCustomPttInterDistPositions({});
      setMapLabels([]);
      setSavedMeasurements([]);
    }
  }, [selectedPttId, mapInstance, legendStore]);

  const saveConfigForCurrentId = useCallback(() => {
    const ptt = String(selectedPttId || '').trim();
    if (!ptt) return;

    if (isTrackPreviewActive) {
      handleApplyTrackSettings(draftTrackSettings);
    }

    let currentCenter = mapCenter;
    let currentZoom = mapZoom;
    if (mapInstance && (mapInstance as any)._mapPane) {
      try {
        const c = mapInstance.getCenter();
        currentCenter = [c.lat, c.lng];
        currentZoom = mapInstance.getZoom();
      } catch {}
    }

    hasCustomViewportRef.current = true;
    savedViewportRef.current = { center: currentCenter, zoom: currentZoom };

    saveReportConfigForId(ptt, {
      mapCenter: currentCenter,
      mapZoom: currentZoom,
      hasCustomViewport: true,
      activeBaseLayer,
      showGoogleLabels,
      showGraticule,
      showReleaseMarker,
      showDistanceToRelease,
      showFlightTrack,
      visibleCampIds,
      campDistToLastEnabled,
      showCampDistance,
      showPttInterDistance,
      showAllPttCampDistance,
      showAllPttReleaseDistance,
      selectedCampId,
      customCampDistPositions,
      customCampLabelPositions,
      customReleaseDistPos,
      customReleaseMarkerPos,
      customLastPosMarkerPos,
      customPttReleaseLabelPositions,
      customPttLatestLabelPositions,
      customPttReleaseDistPositions,
      customPttCampDistPositions,
      customPttInterDistPositions,
      mapLabels,
      savedMeasurements,
      mapElements,
      themeColors,
      sectionVisibility: sectionVisibility as any,
      legendItems,
      legendState: legendStore.get(),
      isLegendCustomizedByUser,
      showFooter,
      tableMode,
      historyRowCount,
      mapImageFit,
      reportLanguage,
      coordFormat,
      distUnit,
      flightTrackConfig,
      insetMapPos,
      insetMapSize,
      insetMapZoom,
      insetIconScale,
      insetLabelScale,
      insetIdLabelPos,
      insetDateLabelPos,
      insetArrowEnabled,
      insetArrowColor,
      insetArrowSize,
      insetBorderColor,
      insetTrackType,
    });

    setJustSavedPerId(ptt);
    setTimeout(() => setJustSavedPerId((cur) => (cur === ptt ? null : cur)), 2500);
    setHistoryUploadNotice(
      reportLanguage === 'en'
        ? `Saved map & report configuration for ID ${ptt}.`
        : `تم حفظ إعدادات الخريطة والتقرير للجهاز ${ptt} بنجاح.`
    );
    setTimeout(() => setHistoryUploadNotice(null), 3000);
  }, [
    selectedPttId, mapInstance, mapCenter, mapZoom,
    isTrackPreviewActive, draftTrackSettings, handleApplyTrackSettings,
    activeBaseLayer, showGoogleLabels, showGraticule, showReleaseMarker,
    showDistanceToRelease, showFlightTrack, visibleCampIds, campDistToLastEnabled,
    showCampDistance, showPttInterDistance, showAllPttCampDistance, showAllPttReleaseDistance,
    selectedCampId, customCampDistPositions, customCampLabelPositions, customReleaseDistPos,
    customReleaseMarkerPos, customLastPosMarkerPos, customPttReleaseLabelPositions,
    customPttLatestLabelPositions, customPttReleaseDistPositions, customPttCampDistPositions,
    customPttInterDistPositions, mapLabels, savedMeasurements, mapElements,
    themeColors, sectionVisibility, legendItems, legendStore, isLegendCustomizedByUser,
    showFooter, tableMode, historyRowCount, mapImageFit,
    reportLanguage, coordFormat, distUnit, flightTrackConfig,
    insetMapPos, insetMapSize, insetMapZoom,
    insetIconScale, insetLabelScale, insetIdLabelPos, insetDateLabelPos,
    insetArrowEnabled, insetArrowColor, insetArrowSize, insetBorderColor, insetTrackType
  ]);

  const handleUpdateLegendItem = useCallback((id: string, updates: Partial<CustomLegendItem>) => {
    setIsLegendCustomizedByUser(true);
    setLegendItems(prev => prev.map(item => item.id === id ? { ...item, ...updates } : item));
  }, []);

  const handleAddLegendItem = useCallback(() => {
    setIsLegendCustomizedByUser(true);
    const id = 'custom_' + Date.now();
    setLegendItems(prev => [
      ...prev,
      {
        id,
        label: 'عنصر جديد',
        color: '#0284c7',
        symbol: 'circle',
        visible: true
      }
    ]);
  }, []);

  const handleDeleteLegendItem = useCallback((id: string) => {
    setIsLegendCustomizedByUser(true);
    setLegendItems(prev => prev.filter(item => item.id !== id));
  }, []);

  const handleMoveLegendItem = useCallback((index: number, direction: 'left' | 'right') => {
    setIsLegendCustomizedByUser(true);
    setLegendItems(prev => {
      const targetIndex = direction === 'left' ? index + 1 : index - 1;
      if (targetIndex < 0 || targetIndex >= prev.length) return prev;
      const copy = [...prev];
      const temp = copy[index];
      copy[index] = copy[targetIndex];
      copy[targetIndex] = temp;
      return copy;
    });
  }, []);

  const handleResetLegendItems = useCallback(() => {
    setIsLegendCustomizedByUser(false);
    const dateStr = telemetryData.lastGpsPos?.dateStr || '01-10-2026';
    const campLabel = getCampLegendLabel(visibleCampIds);
    const items: CustomLegendItem[] = [
      {
        id: 'release_pos',
        label: reportLanguage === 'en' ? 'Release Location' : 'موقع تركيب الجهاز',
        color: '#701a2b',
        symbol: 'circle',
        visible: showReleaseMarker
      },
      {
        id: 'last_pos',
        label: reportLanguage === 'en' ? 'Latest Location' : 'آخر موقع',
        color: '#22c55e',
        symbol: 'circle',
        visible: true
      },
      {
        id: 'dist_release',
        label: reportLanguage === 'en' ? 'Distance from Release' : 'المسافة من موقع الإطلاق',
        color: '#dc2626',
        symbol: 'dashed-line',
        visible: true
      },
      {
        id: 'camps',
        label: campLabel,
        color: '#f59e0b',
        symbol: 'tent',
        visible: visibleCampIds.length > 0
      },
      {
        id: 'camp_dist',
        label: reportLanguage === 'en' ? 'Distance to Camp' : 'المسافة إلى المخيم',
        color: '#d97706',
        symbol: 'dashed-line',
        visible: true
      },
      {
        id: 'flight_track',
        label: reportLanguage === 'en' ? 'Flight Track' : 'مسار الطيران',
        color: effectiveTrackSettings.color || '#6366f1',
        symbol: 'line',
        visible: true
      },
      {
        id: 'main_road',
        label: reportLanguage === 'en' ? 'Main Road' : 'طريق رئيسي',
        color: '#c4a47c',
        symbol: 'line',
        visible: true
      }
    ];
    if (showCampDistance && visibleCampIds.length >= 2) {
      items.push({
        id: 'camp_distance',
        label: `بين المخيمات: ${campDistanceKm} km`,
        color: '#059669',
        symbol: 'dashed-line',
        visible: true
      });
    }
    if (savedMeasurements.length > 0 || currentMeasurePoints.length > 1) {
      const count = savedMeasurements.length + (currentMeasurePoints.length > 1 ? 1 : 0);
      items.push({
        id: 'measure_distance',
        label: reportLanguage === 'ar'
          ? (count > 1 ? `مسافات مقاسة (${count}): ${totalMeasureDistanceKm} km` : `مسافة مقاسة: ${totalMeasureDistanceKm} km`)
          : (count > 1 ? `Measured Distances (${count}): ${totalMeasureDistanceKm} km` : `Measured Distance: ${totalMeasureDistanceKm} km`),
        color: '#eab308',
        symbol: 'dashed-line',
        visible: true
      });
    }
    setLegendItems(items);
  }, [showReleaseMarker, visibleCampIds, showCampDistance, campDistanceKm, savedMeasurements, currentMeasurePoints.length, totalMeasureDistanceKm, reportLanguage]);

  // Keep legend items smoothly in sync with language & filters if not manually customized
  useEffect(() => {
    if (!isLegendCustomizedByUser) {
      setLegendItems(prev => prev.map(item => {
        const trans: Record<string, { en: string; ar: string }> = {
          'release_pos': { en: 'Release Location', ar: 'موقع تركيب الجهاز' },
          'last_pos': { en: 'Latest Location', ar: 'آخر موقع' },
          'dist_release': { en: 'Distance from Release', ar: 'المسافة من موقع الإطلاق' },
          'camp_dist': { en: 'Distance to Camp', ar: 'المسافة إلى المخيم' },
          'flight_track': { en: 'Flight Track', ar: 'مسار التتبع' },
          'main_road': { en: 'Main Road', ar: 'طريق رئيسي' },
        };
        if (trans[item.id]) {
          return { ...item, label: trans[item.id][reportLanguage as 'ar' | 'en'] || item.label };
        }
        return item;
      }));
    }
  }, [reportLanguage, isLegendCustomizedByUser]);

  useEffect(() => {
    if (!isLegendCustomizedByUser) {
      setLegendItems(prev => prev.map(item => {
        if (item.id === 'camps') {
          return {
            ...item,
            label: getCampLegendLabel(visibleCampIds),
            visible: visibleCampIds.length > 0
          };
        }
        return item;
      }));
    }
  }, [visibleCampIds, isLegendCustomizedByUser]);

  useEffect(() => {
    if (!isLegendCustomizedByUser) {
      setLegendItems(prev => prev.map(item => {
        if (item.id === 'release_pos') {
          return { ...item, visible: showReleaseMarker };
        }
        return item;
      }));
    }
  }, [showReleaseMarker, isLegendCustomizedByUser]);

  // ─── STUDIO TOOLBAR DATA ADAPTERS (SPEC V3) ─────────────────────────────────
  const [statusOverride, setStatusOverride] = useState<any>(undefined);

  const toolbarColors = useMemo(() => ({
    primary: themeColors.primaryMaroon,
    green: themeColors.latestGreen,
    lastLocation: themeColors.latestPinColor,
    releaseDots: themeColors.releasePinColor,
    stopoverDots: themeColors.campPinColor,
    trackLine: themeColors.trackLineColor,
    releaseDistance: themeColors.releaseDistLineColor,
    stopoverDistance: themeColors.campDistLineColor,
  }), [themeColors]);

  const handleToolbarColorsChange = useCallback((c: any) => {
    setThemeColors({
      primaryMaroon: c.primary,
      latestGreen: c.green,
      latestPinColor: c.lastLocation,
      releasePinColor: c.releaseDots,
      campPinColor: c.stopoverDots,
      trackLineColor: c.trackLine,
      releaseDistLineColor: c.releaseDistance,
      campDistLineColor: c.stopoverDistance,
    });
  }, []);

  const toolbarSections = useMemo((): Record<SectionId, boolean> => ({
    header: sectionVisibility.headerLogos,
    regionInfo: sectionVisibility.subtitle,
    birdTable: sectionVisibility.birdDataCard,
    frequency: !!sectionVisibility.frequencyRow,
    coordsTable: sectionVisibility.coordinatesCard,
    kpis: sectionVisibility.kpiCards,
    distTraveledKpi: sectionVisibility.distTraveledKpi !== false,
    tempCurve: sectionVisibility.tempChart,
    legend: sectionVisibility.legendBar,
    scaleBar: sectionVisibility.scaleBar,
    northArrow: sectionVisibility.northArrow,
    insetZoomMap: !!sectionVisibility.insetZoomMap,
    footer: sectionVisibility.footer,
  }), [sectionVisibility]);

  const handleToolbarSectionsChange = useCallback((s: Record<SectionId, boolean>) => {
    setSectionVisibility(prev => ({
      ...prev,
      headerLogos: s.header,
      subtitle: s.regionInfo,
      birdDataCard: s.birdTable,
      frequencyRow: s.frequency,
      coordinatesCard: s.coordsTable,
      kpiCards: s.kpis,
      distTraveledKpi: s.distTraveledKpi,
      tempChart: s.tempCurve,
      legendBar: s.legend,
      scaleBar: s.scaleBar,
      northArrow: s.northArrow,
      insetZoomMap: s.insetZoomMap,
      footer: s.footer,
    }));
  }, []);

  const toolbarTexts = useMemo(() => ({
    title: customMetadata.reportTitle,
    subtitle: customMetadata.regionName,
    orgAr: customMetadata.agencyNameAr,
    orgEn: customMetadata.agencyNameEn,
    notes: customMetadata.footerLeft
  }), [customMetadata]);

  const handleToolbarTextsChange = useCallback((t: any) => {
    setCustomMetadata(prev => ({
      ...prev,
      reportTitle: t.title !== undefined ? t.title : prev.reportTitle,
      regionName: t.subtitle !== undefined ? t.subtitle : prev.regionName,
      agencyNameAr: t.orgAr !== undefined ? t.orgAr : prev.agencyNameAr,
      agencyNameEn: t.orgEn !== undefined ? t.orgEn : prev.agencyNameEn,
      footerLeft: t.notes !== undefined ? t.notes : prev.footerLeft
    }));
  }, []);

  const toolbarLegendItems: ReportLegendItem[] = useMemo(() => {
    return legendItems.map(item => ({
      id: item.id,
      label: item.label,
      color: item.color,
      shape: (item.symbol === 'tent' ? 'triangle' : (item.symbol as any)) || 'circle',
      visible: item.visible,
      custom: item.id.startsWith('custom_')
    }));
  }, [legendItems]);

  const defaultToolbarLegendItems: ReportLegendItem[] = useMemo(() => {
    return [
      { id: 'release_pos', label: reportLanguage === 'en' ? 'Release Location' : 'موقع تركيب الجهاز', color: '#701a2b', shape: 'circle', visible: true },
      { id: 'last_pos', label: reportLanguage === 'en' ? 'Latest Location' : 'آخر موقع', color: '#22c55e', shape: 'circle', visible: true },
      { id: 'dist_release', label: reportLanguage === 'en' ? 'Distance from Release' : 'المسافة من موقع الإطلاق', color: '#dc2626', shape: 'dashed-line', visible: true },
      { id: 'camps', label: reportLanguage === 'en' ? 'Camp' : 'مخيم', color: '#f59e0b', shape: 'triangle', visible: true },
      { id: 'camp_dist', label: reportLanguage === 'en' ? 'Distance to Camp' : 'المسافة إلى المخيم', color: '#d97706', shape: 'dashed-line', visible: true },
      { id: 'flight_track', label: reportLanguage === 'en' ? 'Flight Track' : 'مسار الطيران', color: '#6366f1', shape: 'line', visible: true },
      { id: 'main_road', label: reportLanguage === 'en' ? 'Main Road' : 'طريق رئيسي', color: '#c4a47c', shape: 'line', visible: true }
    ];
  }, [reportLanguage]);

  const handleToolbarLegendItemsChange = useCallback((items: ReportLegendItem[]) => {
    setIsLegendCustomizedByUser(true);
    setLegendItems(items.map(item => ({
      id: item.id,
      label: item.label,
      color: item.color,
      symbol: item.shape === 'triangle' ? 'tent' : (item.shape as any),
      visible: item.visible
    })));
  }, []);

  // ─── UPLOAD FROM HISTORY FUNCTION ──────────────────────────────────────────
  const handleUploadFromHistory = useCallback(async (targetPttId?: string) => {
    const pttId = targetPttId || selectedPttId;
    if (!pttId) return;

    const savedForId = loadReportConfigForId(pttId);

    setIsLoadingTelemetry(true);
    setHistoryUploadNotice(null);
    if (!savedForId) {
      setCustomCampDistPositions({});
      setCustomCampLabelPositions({});
      setCustomReleaseDistPos(null);
      setCustomReleaseMarkerPos(null);
      setCustomLastPosMarkerPos(null);
      setCustomPttReleaseLabelPositions({});
      setCustomPttLatestLabelPositions({});
      setCustomPttReleaseDistPositions({});
      setCustomPttCampDistPositions({});
      setCustomPttInterDistPositions({});
    }

    try {
      const resolved = resolveBirdOrTransmitter(pttId, transmitters, birds);
      const queryPttId = resolved.pttId && resolved.pttId !== 'NA' ? resolved.pttId : pttId;
      const cleanId = String(queryPttId).replace(/^trans-/, '');
      const currentTransmitter = resolved.transmitter || transmitters.find(
        t => t.id === queryPttId || t.platform_id === queryPttId ||
             String(t.platform_id).replace(/^trans-/, '') === cleanId
      );
      const currentBird = resolved.bird || (currentTransmitter ? findBirdForTransmitter(birds, currentTransmitter) : null);

      const pttIdsToQuery = [queryPttId];
      if (currentTransmitter?.platform_id && !pttIdsToQuery.includes(currentTransmitter.platform_id)) {
        pttIdsToQuery.push(currentTransmitter.platform_id);
      }

      // Check if we already received history positions from Live Tracking export
      let rawPositions: any[] = [];
      if (exportedMapView?.historyPositions && exportedMapView.historyPositions.length > 0 && exportedMapView.transmitterId === pttId) {
        rawPositions = exportedMapView.historyPositions;
      } else {
        const now = new Date();
        const tenYearsAgo = new Date(now.getTime() - 10 * 365 * 24 * 60 * 60 * 1000);
        try {
          rawPositions = await getHistoricalPositions(pttIdsToQuery, tenYearsAgo, now);
        } catch (e) {
          console.warn('Historical query error, checking store positions:', e);
        }
      }

      const storePositions = positions.filter(p => {
        const pid = String(p.transmitter_id || (p as any).platformId || (p as any).platform_id || '');
        return pttIdsToQuery.includes(pid);
      });

      const allPositions = [...rawPositions, ...storePositions];

      // Ensure the history track polyline sorts strictly by the actual location timestamp
      const sortedTelemetry = [...allPositions].sort((a, b) => {
        const timeA = new Date(a.locationDate || a.fixTime || a.timestamp || 0).getTime();
        const timeB = new Date(b.locationDate || b.fixTime || b.timestamp || 0).getTime();
        return (isNaN(timeA) ? 0 : timeA) - (isNaN(timeB) ? 0 : timeB); // Oldest to newest chronological path
      });

      // Normalize strictly by LOCATION (fix) date, de-duplicated
      const normalizedPositions = normalizeHistoryFixes(sortedTelemetry);
      console.assert(isChronological(normalizedPositions), '[CustomMapReport] Positions must be strictly chronological by fix time');

      if (typeof window !== 'undefined' && window.location.search.includes('debug=order')) {
        const drawnBefore = [...allPositions].map(r => normalizeFixes([r], { getLat: x => x.lat, getLon: x => x.lon })[0]).filter(Boolean);
        drawnBefore.sort((a, b) => (a.messageT ?? a.t) - (b.messageT ?? b.t));
        console.log(`[CustomMapReport] Order diagnostics for PTT ${pttId}:`);
        console.log('Before fix (message order):');
        console.table(diagnoseOrder(drawnBefore));
        console.log('After fix (fix-time order):');
        console.table(diagnoseOrder(normalizedPositions));
      }

      const allSortedPositions = normalizedPositions.map(nf => {
        const iso = new Date(nf.t).toISOString();
        return {
          ...nf.raw,
          lat: nf.lat,
          lon: nf.lon,
          timestamp: iso,
          locationDate: iso,
          messageDate: nf.messageT ? new Date(nf.messageT).toISOString() : (nf.raw.messageDate || null),
          usedFallback: nf.usedFallback,
        };
      });

      // Filter valid coordinates for trajectory (Houbara range sanity check)
      const validPoints: Array<[number, number]> = [];
      allSortedPositions.forEach(p => {
        const lat = parseFloat(String(p.lat));
        const lon = parseFloat(String(p.lon));
        if (isValidCoordinate(lat, lon) && lat >= 10 && lat <= 60 && lon >= -20 && lon <= 110) {
          validPoints.push([lat, lon]);
        }
      });
      setAllHistoryPoints(validPoints);
      setRawHistoryRecords(allSortedPositions);

      const gpsPositions = allSortedPositions.filter(p => {
        const locType = classifyLocationType(p.lc, p.locationType, (p as any).satellite);
        return locType === 'GPS';
      });

      if (gpsPositions.length > 0) {
        const latestGps = gpsPositions[gpsPositions.length - 1];
        const latestGpsDate = formatDateDDMMYYYY(latestGps.timestamp);

        let relLat = currentBird?.release_lat ? parseFloat(String(currentBird.release_lat)) : NaN;
        let relLon = currentBird?.release_lon ? parseFloat(String(currentBird.release_lon)) : NaN;
        let relDate = currentBird?.release_date ? formatDateDDMMYYYY(currentBird.release_date) : '';

        if (isNaN(relLat) || isNaN(relLon)) {
          const firstFix = gpsPositions[0];
          relLat = parseFloat(String(firstFix.lat));
          relLon = parseFloat(String(firstFix.lon));
          relDate = formatDateDDMMYYYY(firstFix.timestamp);
        }

        const lastLat = parseFloat(String(latestGps.lat));
        const lastLon = parseFloat(String(latestGps.lon));

        setTelemetryData({
          releasePos: {
            lat: isNaN(relLat) ? 46.94415 : relLat,
            lon: isNaN(relLon) ? 66.8242 : relLon,
            dateStr: relDate || '16-10-2024'
          },
          lastGpsPos: {
            lat: isNaN(lastLat) ? 46.9965 : lastLat,
            lon: isNaN(lastLon) ? 67.0222 : lastLon,
            dateStr: latestGpsDate || formatDateDDMMYYYY(new Date())
          },
          rawGpsCount: gpsPositions.length,
          dataSource: 'telemetry'
        });

        setCustomMetadata(prev => ({
          ...prev,
          birdRing: currentBird?.ring_id || (resolved.matchedBy === 'RING' ? resolved.identifierUsed : prev.birdRing) || 'NA',
          species: currentBird?.species === 'Asian Houbara' ? 'وحش' : (currentBird?.species || prev.species || 'وحش'),
          gender: currentBird?.sex === 'M' ? 'ذكر' : currentBird?.sex === 'F' ? 'أنثى' : prev.gender,
          birdStatus: currentTransmitter?.status === 'active' ? 'حي' : (currentTransmitter?.status || prev.birdStatus || 'حي'),
          frequency: currentTransmitter?.frequency || prev.frequency || '',
          issueDate: formatDateYYYYMMDD(new Date()) || prev.issueDate,
          regionName: '',
          statDirection: '',
          statDirectionDeg: '',
          statDistFromRelease: '',
          statDistToCamp: '',
          statDistanceTraveled: '',
          statDuration: ''
        }));

        // Build History Table Rows from latest fixes (reverse chronological)
        const reversedGps = [...gpsPositions].reverse();
        const generatedRows: HistoryTableRow[] = reversedGps.slice(0, 30).map((pos, idx) => {
          const ts = safeParseTimestamp(pos.timestamp);
          const d = new Date(ts);
          const dateStr = formatDateDDMMYYYY(pos.timestamp);
          const timeStr = !isNaN(ts) ? `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} UTC` : '--:--';
          return {
            id: `hist-${pos.id || idx}-${ts}`,
            index: idx + 1,
            dateStr,
            timeStr,
            lat: parseFloat(Number(pos.lat).toFixed(5)),
            lon: parseFloat(Number(pos.lon).toFixed(5)),
            type: classifyLocationType(pos.lc, pos.locationType, (pos as any).satellite) || 'GPS',
            speed: typeof pos.speed_kmh === 'number' ? `${pos.speed_kmh.toFixed(1)} km/h` : '0.0 km/h',
            altitude: (pos as any).altitude ? `${(pos as any).altitude} m` : '-',
            notes: idx === 0 ? 'آخر موقع تم رصده' : idx === gpsPositions.length - 1 ? 'موقع تركيب الجهاز' : 'نقطة مسار'
          };
        });

        // Automatically find and select the nearest camp to the bird's last GPS fix
        const targetLastLat = isNaN(lastLat) ? 46.9965 : lastLat;
        const targetLastLon = isNaN(lastLon) ? 67.0222 : lastLon;
        let nearestCamp = FIXED_FIELD_CAMPS[0];
        let minCampDist = Infinity;
        for (const camp of FIXED_FIELD_CAMPS) {
          const dist = calculateDistanceKm(targetLastLat, targetLastLon, camp.lat, camp.lon);
          if (dist < minCampDist) {
            minCampDist = dist;
            nearestCamp = camp;
          }
        }

        if (!savedForId) {
          setSelectedCampId(nearestCamp.id);
          setCampDistToLastEnabled({ [nearestCamp.id]: true });
          setShowDistanceToRelease(true);
          setVisibleCampIds(prev => prev.includes(nearestCamp.id) ? prev : [...prev, nearestCamp.id]);
        }

        setHistoryRows(generatedRows);
        setHistoryUploadNotice(`تم تحميل ${gpsPositions.length} نقطة من سجل جهاز ${pttId} بنجاح!`);
      } else {
        const defLastLat = 46.9965;
        const defLastLon = 67.0222;
        let nearestCamp = FIXED_FIELD_CAMPS[0];
        let minCampDist = Infinity;
        for (const camp of FIXED_FIELD_CAMPS) {
          const dist = calculateDistanceKm(defLastLat, defLastLon, camp.lat, camp.lon);
          if (dist < minCampDist) {
            minCampDist = dist;
            nearestCamp = camp;
          }
        }
        if (!savedForId) {
          setSelectedCampId(nearestCamp.id);
          setCampDistToLastEnabled({ [nearestCamp.id]: true });
          setShowDistanceToRelease(true);
          setVisibleCampIds(prev => prev.includes(nearestCamp.id) ? prev : [...prev, nearestCamp.id]);
        }
        setHistoryUploadNotice(`تم تفعيل النموذج لجهاز ${pttId}.`);
      }
    } catch (err) {
      console.error('Error uploading from history:', err);
      setHistoryUploadNotice('حدث خطأ أثناء تحميل السجل.');
    } finally {
      setIsLoadingTelemetry(false);
      setLoadedTelemetryForPtt(pttId);
    }
  }, [selectedPttId, transmitters, birds, positions, exportedMapView]);

  // Initial load
  useEffect(() => {
    handleUploadFromHistory(selectedPttId);
  }, [selectedPttId, handleUploadFromHistory]);

  /** Add an additional PTT to the map */
  const handleAddAdditionalPtt = useCallback(async (pttId: string) => {
    if (!pttId || activePttIds.includes(pttId) || activePttIds.length >= 8) return;
    const newIndex = activePttIds.length;
    const color = MULTI_PTT_COLORS[newIndex % MULTI_PTT_COLORS.length];
    
    // Add immediately with loading state
    setActivePttIds(prev => [...prev, pttId]);
    setAdditionalPttData(prev => ({
      ...prev,
      [pttId]: {
        telemetryData: { releasePos: { lat: 0, lon: 0, dateStr: '—' }, lastGpsPos: { lat: 0, lon: 0, dateStr: '—' }, rawGpsCount: 0, dataSource: 'telemetry' },
        historyRows: [],
        allHistoryPoints: [],
        rawHistoryRecords: [],
        fixes: [],
        isLoading: true,
        color
      }
    }));
    
    try {
      const cleanId = String(pttId).replace(/^trans-/, '');
      const foundTx = transmitters.find(t =>
        String(t.platform_id) === cleanId ||
        String(t.platform_id) === pttId ||
        String(t.id) === pttId ||
        String(t.id) === cleanId
      );
      const bird = foundTx ? findBirdForTransmitter(birds, foundTx) : birds.find(b =>
        String(b.assigned_transmitter_id) === cleanId ||
        String((b as any).transmitter_id) === cleanId ||
        String(b.assigned_transmitter_id) === pttId ||
        String((b as any).transmitter_id) === pttId
      );

      const releaseDateStr = bird?.release_date || (foundTx as any)?.deployment_date || (foundTx as any)?.release_date;
      const relMs = parseReleaseDateMs(releaseDateStr);
      const officialRelLat = bird?.release_lat ? parseFloat(String(bird.release_lat)) : NaN;
      const officialRelLon = bird?.release_lon ? parseFloat(String(bird.release_lon)) : NaN;
      
      const tenYearsAgo = new Date(); tenYearsAgo.setFullYear(tenYearsAgo.getFullYear() - 10);
      const now = new Date();
      const queryIds = Array.from(new Set([cleanId, pttId, foundTx?.id, foundTx?.platform_id].filter(Boolean))) as string[];
      const rawPositions = await getHistoricalPositions(queryIds, tenYearsAgo, now);
      const storePositions = (positions || []).filter(p => {
        const pid = String(p.transmitter_id || (p as any).platformId || (p as any).platform_id || '');
        return queryIds.includes(pid);
      });
      const allTelemetry = [...rawPositions, ...storePositions];
      
      // Filter valid coordinates within realistic Houbara geography (10°N-60°N, -20°W-110°E)
      // to eliminate Doppler satellite spikes or Arctic/sub-equatorial artifacts
      const validPositions = allTelemetry.filter((p: any) => {
        const lat = parseFloat(String(p.latitude || p.lat || 0));
        const lon = parseFloat(String(p.longitude || p.lon || 0));
        if (!isValidCoordinate(lat, lon)) return false;
        if (lat < 10 || lat > 60 || lon < -20 || lon > 110) return false;
        return true;
      });

      // Filter out pre-release positions if bird's official release date is known
      let postReleasePositions = validPositions;
      if (relMs && relMs > 0) {
        postReleasePositions = validPositions.filter((p: any) => {
          const pTime = safeParseTimestamp(p.locationDate || p.timestamp || p.fixTime || p.date || 0);
          return !isNaN(pTime) && pTime >= relMs;
        });
        if (postReleasePositions.length === 0 && validPositions.length > 0) {
          postReleasePositions = validPositions;
        }
      }
      
      // Strict chronological sorting by actual location fix time
      const sortedTelemetry = [...postReleasePositions].sort((a: any, b: any) => {
        return safeParseTimestamp(a.locationDate || a.fixTime || a.timestamp || a.date || 0) -
               safeParseTimestamp(b.locationDate || b.fixTime || b.timestamp || b.date || 0);
      });

      const normalized = normalizeHistoryFixes(sortedTelemetry);
      const mappedFixes: Fix[] = [];
      for (const nf of normalized) {
        const fx = toFix({ ...nf.raw, t: nf.t, lat: nf.lat, lon: nf.lon });
        if (fx && fx.lat >= 10 && fx.lat <= 60 && fx.lon >= -20 && fx.lon <= 110) {
          mappedFixes.push(fx);
        }
      }

      const gpsFixes = mappedFixes.filter(f => f.kind === 'GPS');
      const availableFixes = gpsFixes.length > 0 ? gpsFixes : mappedFixes;
      
      let relTelemetry = { lat: 0, lon: 0, dateStr: '—' };
      let lastTelemetry = { lat: 0, lon: 0, dateStr: '—' };

      if (!isNaN(officialRelLat) && !isNaN(officialRelLon) && officialRelLat !== 0 && officialRelLon !== 0) {
        relTelemetry = {
          lat: officialRelLat,
          lon: officialRelLon,
          dateStr: releaseDateStr ? formatDateDDMMYYYY(releaseDateStr) : (availableFixes[0] ? formatDateDDMMYYYY(availableFixes[0].t) : '—')
        };
      } else if (availableFixes.length > 0) {
        const first = availableFixes[0];
        relTelemetry = {
          lat: first.lat,
          lon: first.lon,
          dateStr: releaseDateStr ? formatDateDDMMYYYY(releaseDateStr) : formatDateDDMMYYYY(first.t)
        };
      }

      if (availableFixes.length > 0) {
        const last = availableFixes[availableFixes.length - 1];
        lastTelemetry = {
          lat: last.lat,
          lon: last.lon,
          dateStr: formatDateDDMMYYYY(last.t)
        };
      }
      
      const allHistoryPoints: [number, number][] = availableFixes.map(f => [f.lat, f.lon]);

      const reversedFixes = [...availableFixes].reverse();
      const generatedRows = reversedFixes.slice(0, 30).map((fx, idx) => {
        const d = new Date(fx.t);
        const dateStr = formatDateDDMMYYYY(fx.t);
        const timeStr = !isNaN(fx.t) ? `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} UTC` : '--:--';
        return {
          id: `hist-add-${cleanId}-${idx}`,
          index: idx + 1,
          dateStr,
          timeStr,
          lat: parseFloat(Number(fx.lat).toFixed(5)),
          lon: parseFloat(Number(fx.lon).toFixed(5)),
          type: fx.kind,
          speed: '0.0 km/h',
          altitude: '-',
          notes: idx === 0 ? 'آخر موقع تم رصده' : idx === reversedFixes.length - 1 ? 'موقع تركيب الجهاز' : 'نقطة مسار'
        };
      });
      
      setAdditionalPttData(prev => ({
        ...prev,
        [pttId]: {
          telemetryData: { releasePos: relTelemetry, lastGpsPos: lastTelemetry, rawGpsCount: gpsFixes.length, dataSource: 'telemetry' },
          historyRows: generatedRows,
          allHistoryPoints,
          rawHistoryRecords: sortedTelemetry,
          fixes: mappedFixes,
          isLoading: false,
          color
        }
      }));
    } catch (err) {
      console.error('[MultiPTT] Failed to load additional PTT:', err);
      setAdditionalPttData(prev => ({ ...prev, [pttId]: { ...prev[pttId], isLoading: false } }));
    }
  }, [activePttIds, transmitters, birds, positions]);
  
  /** Remove an additional PTT from the map */
  const handleRemoveAdditionalPtt = useCallback((pttId: string) => {
    if (pttId === activePttIds[0]) return; // cannot remove primary
    setActivePttIds(prev => prev.filter(id => id !== pttId));
    setAdditionalPttData(prev => { const copy = { ...prev }; delete copy[pttId]; return copy; });
  }, [activePttIds]);
  
  /** All history points across all PTTs (for map bounds fitting) */
  const allMultiPttPoints = useMemo((): [number, number][] => {
    const primary: [number, number][] = trackRenderModel.filtered.length > 0
      ? trackRenderModel.filtered.map(p => [p.lat, p.lon] as [number, number])
      : allHistoryPoints.filter(([lat, lon]) => isValidCoordinate(lat, lon) && lat >= 10 && lat <= 60 && lon >= -20 && lon <= 110);
    const additional = activePttIds.slice(1).flatMap(pttId => {
      const model = additionalPttRenderModels[pttId];
      if (model && model.filtered.length > 0) {
        return model.filtered.map(p => [p.lat, p.lon] as [number, number]);
      }
      return (additionalPttData[pttId]?.allHistoryPoints ?? []).filter(([lat, lon]) => isValidCoordinate(lat, lon) && lat >= 10 && lat <= 60 && lon >= -20 && lon <= 110);
    });
    return [...primary, ...additional];
  }, [trackRenderModel.filtered, allHistoryPoints, activePttIds, additionalPttRenderModels, additionalPttData]);
  
  /** Currently selected history tab (for multi-PTT history table) */
  const [historyTabPttId, setHistoryTabPttId] = useState<string>('');
  const activeHistoryPttId = historyTabPttId || activePttIds[0] || selectedPttId;

  // Active Field Camp
  const activeCamp: FieldCampPoint = useMemo(() => {
    const visibleCamps = FIXED_FIELD_CAMPS.filter(c => visibleCampIds.includes(c.id));
    if (visibleCamps.length === 1) return visibleCamps[0];
    const matched = FIXED_FIELD_CAMPS.find(c => c.id === selectedCampId);
    if (matched) return matched;
    
    const candidates = visibleCamps.length > 0 ? visibleCamps : FIXED_FIELD_CAMPS;
    const lat = parseFloat(String(telemetryData.lastGpsPos.lat)) || 46.9965;
    const lon = parseFloat(String(telemetryData.lastGpsPos.lon)) || 67.0222;
    let nearest = candidates[0];
    let minDist = Infinity;
    for (const c of candidates) {
      const d = calculateDistanceKm(lat, lon, c.lat, c.lon);
      if (d < minDist) {
        minDist = d;
        nearest = c;
      }
    }
    return nearest;
  }, [selectedCampId, visibleCampIds, telemetryData.lastGpsPos]);

  // Metrics
  const metrics = useMemo(() => {
    const rLat = parseFloat(String(telemetryData.releasePos.lat)) || 0;
    const rLon = parseFloat(String(telemetryData.releasePos.lon)) || 0;
    const lLat = parseFloat(String(telemetryData.lastGpsPos.lat)) || 0;
    const lLon = parseFloat(String(telemetryData.lastGpsPos.lon)) || 0;
    const cLat = parseFloat(String(activeCamp.lat)) || 0;
    const cLon = parseFloat(String(activeCamp.lon)) || 0;

    const hasLast = !isNaN(lLat) && !isNaN(lLon) && lLat !== 0 && lLon !== 0;
    const hasRelease = !isNaN(rLat) && !isNaN(rLon) && rLat !== 0 && rLon !== 0;

    const distFromRelease = (hasRelease && hasLast) ? calculateDistanceKm(rLat, rLon, lLat, lLon) : NaN;
    const bearing = (hasRelease && hasLast) ? calculateBearingDegrees(rLat, rLon, lLat, lLon) : NaN;
    const bearingArabic = !isNaN(bearing) ? formatArabicBearing(bearing) : { direction: '—', degrees: 0 };
    const bearingEnglish = !isNaN(bearing) ? formatEnglishBearing(bearing) : '—';
    const activeBearing = reportLanguage === 'ar' ? bearingArabic : bearingEnglish;
    const distToCamp = hasLast ? calculateDistanceKm(lLat, lLon, cLat, cLon) : NaN;
    const durationDays = (hasLast && telemetryData.releasePos.dateStr && telemetryData.releasePos.dateStr !== '—')
      ? calculateDurationFromReleaseToToday(telemetryData.releasePos.dateStr)
      : 0;

    return {
      rLat,
      rLon,
      lLat,
      lLon,
      cLat,
      cLon,
      hasLast,
      hasRelease,
      bearingDegrees: !isNaN(bearing) ? bearing : 0,
      distFromReleaseKm: !isNaN(distFromRelease) ? distFromRelease.toFixed(2) : '—',
      bearingArabic: activeBearing,
      bearingEnglish,
      distToCampKm: !isNaN(distToCamp) ? distToCamp.toFixed(2) : '—',
      durationDays: durationDays > 0 ? durationDays : 0,
      releaseLatDMM: formatCoordinateForTable(rLat, true, coordFormat),
      releaseLonDMM: formatCoordinateForTable(rLon, false, coordFormat),
      lastGpsLatDMM: hasLast ? formatCoordinateForTable(lLat, true, coordFormat) : '—',
      lastGpsLonDMM: hasLast ? formatCoordinateForTable(lLon, false, coordFormat) : '—',
      releaseLatTableDMM: formatCoordinateForTable(rLat, true, coordFormat),
      releaseLonTableDMM: formatCoordinateForTable(rLon, false, coordFormat),
      lastGpsLatTableDMM: hasLast ? formatCoordinateForTable(lLat, true, coordFormat) : '—',
      lastGpsLonTableDMM: hasLast ? formatCoordinateForTable(lLon, false, coordFormat) : '—',
      releaseToLastMid: [
        (rLat + (hasLast ? lLat : rLat)) / 2,
        (rLon + (hasLast ? lLon : rLon)) / 2
      ] as [number, number]
    };
  }, [telemetryData, activeCamp, reportLanguage, coordFormat]);

  /** Get bird info for any PTT ID (for multi-column table) */
  const getPttBirdInfo = useCallback((pttId: string) => {
    const cleanId = String(pttId).replace(/^trans-/, '');
    const tx = transmitters.find(t =>
      String(t.platform_id) === cleanId ||
      String(t.id) === cleanId ||
      String(t.platform_id) === pttId
    );
    const bird = tx ? findBirdForTransmitter(birds, tx) : null;
    
    if (pttId === selectedPttId || pttId === activePttIds[0]) {
      // Primary PTT — use existing computed values
      return {
        transmitterId: displayTransmitterLabel || cleanId,
        ringNumber: customMetadata.birdRing || (bird?.ring_id ?? 'NA'),
        species: customMetadata.species || (bird?.species ?? 'Houbara Bustard - Wild'),
        gender: customMetadata.gender || (bird?.gender ?? '—'),
        status: customMetadata.birdStatus || ((bird as any)?.status ?? 'Unknown'),
        releaseLat: telemetryData.releasePos.lat,
        releaseLon: telemetryData.releasePos.lon,
        releaseDateStr: telemetryData.releasePos.dateStr,
        lastLat: telemetryData.lastGpsPos.lat,
        lastLon: telemetryData.lastGpsPos.lon,
        lastDateStr: telemetryData.lastGpsPos.dateStr,
      };
    }
    
    // Additional PTT
    const data = additionalPttData[pttId];
    return {
      transmitterId: cleanId,
      ringNumber: bird?.ring_id ?? 'NA',
      species: bird?.species ?? 'Houbara Bustard - Wild',
      gender: bird?.gender ?? '—',
      status: (bird as any)?.status ?? 'Unknown',
      releaseLat: data?.telemetryData.releasePos.lat ?? 0,
      releaseLon: data?.telemetryData.releasePos.lon ?? 0,
      releaseDateStr: data?.telemetryData.releasePos.dateStr ?? '—',
      lastLat: data?.telemetryData.lastGpsPos.lat ?? 0,
      lastLon: data?.telemetryData.lastGpsPos.lon ?? 0,
      lastDateStr: data?.telemetryData.lastGpsPos.dateStr ?? '—',
    };
  }, [selectedPttId, activePttIds, transmitters, birds, additionalPttData, displayTransmitterLabel, customMetadata, telemetryData]);
  
  /** Additional PTT metrics for the summary row */
  const additionalPttMetrics = useMemo(() => {
    return activePttIds.slice(1).map(pttId => {
      const data = additionalPttData[pttId];
      if (!data) return { pttId, available: false, distFromRelease: 0, bearing: 0, distTraveled: 0, durationDays: 0, color: data?.color || '#6366f1' };
      const rLat = data.telemetryData.releasePos.lat;
      const rLon = data.telemetryData.releasePos.lon;
      const lLat = data.telemetryData.lastGpsPos.lat;
      const lLon = data.telemetryData.lastGpsPos.lon;
      const hasRel = rLat !== 0 && rLon !== 0 && !isNaN(rLat) && !isNaN(rLon);
      const hasLast = lLat !== 0 && lLon !== 0 && !isNaN(lLat) && !isNaN(lLon);
      const distFromRelease = hasRel && hasLast ? calculateDistanceKm(rLat, rLon, lLat, lLon) : 0;
      const bearing = hasRel && hasLast ? calculateBearingDegrees(rLat, rLon, lLat, lLon) : 0;
      
      const model = additionalPttRenderModels[pttId];
      const pts = (model && model.filtered.length > 0)
        ? model.filtered.map(p => [p.lat, p.lon] as [number, number])
        : data.allHistoryPoints;

      let distTraveled = 0;
      for (let i = 1; i < pts.length; i++) {
        distTraveled += calculateDistanceKm(pts[i-1][0], pts[i-1][1], pts[i][0], pts[i][1]);
      }
      const durationDays = (hasRel && data.telemetryData.releasePos.dateStr && data.telemetryData.releasePos.dateStr !== '—')
        ? calculateDurationFromReleaseToToday(data.telemetryData.releasePos.dateStr)
        : 0;
      return {
        pttId,
        available: true,
        distFromRelease: Math.round(distFromRelease * 100) / 100,
        bearing,
        distTraveled: Math.round(distTraveled * 100) / 100,
        durationDays,
        color: data.color,
      };
    });
  }, [activePttIds, additionalPttData, additionalPttRenderModels]);

  /** Unified summary metrics for all active PTTs (multi-PTT comparative table) */
  const allPttSummaryMetrics = useMemo(() => {
    return activePttIds.map((pttId, idx) => {
      const color = MULTI_PTT_COLORS[idx % MULTI_PTT_COLORS.length];
      const cleanId = String(pttId).replace(/^trans-/, '');
      if (idx === 0) {
        return {
          pttId,
          cleanId,
          color,
          distFromRelease: metrics.hasLast ? metrics.distFromReleaseKm : '—',
          bearingFull: metrics.hasLast ? (metrics.bearingArabic?.full || `${metrics.bearingArabic?.text || ''} (${metrics.bearingArabic?.degrees || 0}°)`) : '—',
          distToCamp: metrics.hasLast ? metrics.distCampKm : '—',
          distTraveled: metrics.hasLast ? (calculatedDistanceTraveledKm > 0 ? calculatedDistanceTraveledKm.toFixed(2) : (reportFixes.length === 0 ? '—' : '0.00')) : '—',
          durationDays: metrics.hasLast && metrics.durationDays > 0 ? String(metrics.durationDays) : '—',
        };
      }
      const data = additionalPttData[pttId];
      if (!data) {
        return {
          pttId,
          cleanId,
          color,
          distFromRelease: '—',
          bearingFull: '—',
          distToCamp: '—',
          distTraveled: '—',
          durationDays: '—',
        };
      }
      const rLat = data.telemetryData.releasePos.lat;
      const rLon = data.telemetryData.releasePos.lon;
      const lLat = data.telemetryData.lastGpsPos.lat;
      const lLon = data.telemetryData.lastGpsPos.lon;
      const hasRel = rLat !== 0 && rLon !== 0 && !isNaN(rLat) && !isNaN(rLon);
      const hasLast = lLat !== 0 && lLon !== 0 && !isNaN(lLat) && !isNaN(lLon);
      const distFromRelease = hasRel && hasLast ? calculateDistanceKm(rLat, rLon, lLat, lLon) : 0;
      const bearing = hasRel && hasLast ? calculateBearingDegrees(rLat, rLon, lLat, lLon) : 0;
      const bearingObj = formatBearingByLanguage(bearing, reportLanguage);
      
      const model = additionalPttRenderModels[pttId];
      const pts = (model && model.filtered.length > 0)
        ? model.filtered.map(p => [p.lat, p.lon] as [number, number])
        : data.allHistoryPoints;

      let distTraveled = 0;
      for (let i = 1; i < pts.length; i++) {
        distTraveled += calculateDistanceKm(pts[i-1][0], pts[i-1][1], pts[i][0], pts[i][1]);
      }
      const durationDays = (hasRel && data.telemetryData.releasePos.dateStr && data.telemetryData.releasePos.dateStr !== '—')
        ? calculateDurationFromReleaseToToday(data.telemetryData.releasePos.dateStr)
        : 0;
      return {
        pttId,
        cleanId,
        color,
        distFromRelease: hasRel && hasLast ? (Math.round(distFromRelease * 100) / 100).toLocaleString() : '—',
        bearingFull: hasRel && hasLast ? bearingObj.full : '—',
        distToCamp: '—',
        distTraveled: (Math.round(distTraveled * 100) / 100).toLocaleString(),
        durationDays: durationDays > 0 ? String(durationDays) : '—',
      };
    });
  }, [activePttIds, additionalPttData, metrics, calculatedDistanceTraveledKm, reportFixes.length, reportLanguage, additionalPttRenderModels]);

  // Active locations for all displayed PTTs (for multi-PTT distance calculations)
  const activePttLocations = useMemo(() => {
    return activePttIds.map((pttId, idx) => {
      const cleanId = String(pttId).replace(/^trans-/, '');
      const color = MULTI_PTT_COLORS[idx % MULTI_PTT_COLORS.length];
      if (idx === 0) {
        if (metrics.hasLast && metrics.lLat !== 0 && !isNaN(metrics.lLat)) {
          return { pttId, cleanId, color, lat: metrics.lLat, lon: metrics.lLon, hasPos: true };
        }
        return { pttId, cleanId, color, lat: 0, lon: 0, hasPos: false };
      }
      const d = additionalPttData[pttId]?.telemetryData?.lastGpsPos;
      if (d && d.lat !== 0 && d.lon !== 0 && !isNaN(d.lat) && !isNaN(d.lon)) {
        return { pttId, cleanId, color, lat: d.lat, lon: d.lon, hasPos: true };
      }
      return { pttId, cleanId, color, lat: 0, lon: 0, hasPos: false };
    }).filter(p => p.hasPos);
  }, [activePttIds, metrics.hasLast, metrics.lLat, metrics.lLon, additionalPttData]);

  // Presence of elements on this map (for Pass 7 Legend sync)
  const presence = useMemo(() => ({
    release: !!metrics.hasRelease && mapElements.release?.visible !== false,
    latest: !!metrics.hasLast && mapElements.latest?.visible !== false,
    camp: visibleCampIds.length > 0 && mapElements.camps?.visible !== false,
    distCamp: !!(campDistToLastEnabled && Object.values(campDistToLastEnabled).some(Boolean) && metrics.hasLast && visibleCampIds.length > 0 && mapElements.distCamp?.visible !== false),
    distRelease: !!(metrics.hasRelease && metrics.hasLast && mapElements.distRelease?.visible !== false),
    track: activePttIds.length <= 1 && effectiveTrackSettings.show && trackRenderModel.shown > 0 && !effectiveTrackSettings.periodsEnabled && mapElements.track?.visible !== false,
    mainRoad: !!showGoogleLabels,
    towns: !!showGoogleLabels,
  }), [metrics.hasRelease, metrics.hasLast, mapElements, visibleCampIds.length, campDistToLastEnabled, effectiveTrackSettings.show, effectiveTrackSettings.periodsEnabled, trackRenderModel.shown, showGoogleLabels, activePttIds.length]);

  const periodItems: ExtraItem[] = useMemo(() => {
    // When multiple PTTs are selected, render an item per PTT in the legend with its unique color
    if (activePttIds.length > 1) {
      return activePttIds.map((pttId, idx) => {
        const cleanId = String(pttId).replace(/^trans-/, '');
        const color = MULTI_PTT_COLORS[idx % MULTI_PTT_COLORS.length];
        return {
          id: `ptt_track_${pttId}`,
          label: reportLanguage === 'ar' ? `مسار ${cleanId}` : `Track ${cleanId}`,
          color,
          shape: 'line' as const,
        };
      });
    }
    if (!effectiveTrackSettings.periodsEnabled || !effectiveTrackSettings.show || mapElements.track?.visible === false) return [];
    return trackRenderModel.legend.map(l => ({
      id: l.id,
      label: l.label,
      color: l.color,
      shape: 'line' as const,
    }));
  }, [activePttIds, reportLanguage, effectiveTrackSettings.periodsEnabled, effectiveTrackSettings.show, mapElements.track?.visible, trackRenderModel.legend]);

  // Recenter Map Helper (Fits bounds around Release Point, Last GPS Fix, and Active Camp)
  const handleRecenterMap = useCallback(() => {
    if (!mapInstance || !(mapInstance as any)._mapPane) return;
    try {
      mapInstance.invalidateSize();
      const pts: Array<[number, number]> = [];
      if (metrics.lLat && metrics.lLon && metrics.lLat !== 0 && metrics.lLon !== 0) {
        pts.push([metrics.lLat, metrics.lLon]);
      }
      if (metrics.rLat && metrics.rLon && metrics.rLat !== 0 && metrics.rLon !== 0) {
        pts.push([metrics.rLat, metrics.rLon]);
      }
      // Include all additional PTT release and latest positions (Houbara range sanity check)
      activePttIds.slice(1).forEach(pttId => {
        const d = additionalPttData[pttId];
        const rLat = d?.telemetryData?.releasePos?.lat;
        const rLon = d?.telemetryData?.releasePos?.lon;
        const lLat = d?.telemetryData?.lastGpsPos?.lat;
        const lLon = d?.telemetryData?.lastGpsPos?.lon;
        if (rLat && rLon && isValidCoordinate(rLat, rLon) && rLat >= 10 && rLat <= 60 && rLon >= -20 && rLon <= 110) {
          pts.push([rLat, rLon]);
        }
        if (lLat && lLon && isValidCoordinate(lLat, lLon) && lLat >= 10 && lLat <= 60 && lLon >= -20 && lLon <= 110) {
          pts.push([lLat, lLon]);
        }
      });
      if (activeCamp?.lat && activeCamp?.lon) {
        pts.push([activeCamp.lat, activeCamp.lon]);
      }

      if (pts.length >= 2) {
        const bounds = L.latLngBounds(pts.map(p => L.latLng(p[0], p[1])));
        mapInstance.fitBounds(bounds, { padding: [50, 50], maxZoom: 14 });
      } else if (metrics.lLat && metrics.lLon) {
        mapInstance.setView([metrics.lLat, metrics.lLon], 10);
      } else {
        mapInstance.setView(mapCenter, mapZoom);
      }
    } catch {
      // safe fallback if map is in transition
    }
  }, [mapInstance, metrics.lLat, metrics.lLon, metrics.rLat, metrics.rLon, activeCamp, mapCenter, mapZoom, activePttIds, additionalPttData]);

  // Auto-recenter when telemetry loads or changes (restores saved viewport if one exists for this ID)
  useEffect(() => {
    if (!mapInstance) return;
    const timer = setTimeout(() => {
      if (hasCustomViewportRef.current && savedViewportRef.current) {
        try {
          mapInstance.setView(savedViewportRef.current.center, savedViewportRef.current.zoom, { animate: false });
        } catch {}
        return;
      }
      handleRecenterMap();
    }, 200);
    return () => clearTimeout(timer);
  }, [mapInstance, telemetryData.lastGpsPos.lat, telemetryData.lastGpsPos.lon, selectedCampId, additionalPttData, handleRecenterMap]);

  // Close layer menu on outside click
  useEffect(() => {
    if (!showLayerMenu) return;
    const handleClickOutside = () => setShowLayerMenu(false);
    document.addEventListener('click', handleClickOutside);
    return () => document.removeEventListener('click', handleClickOutside);
  }, [showLayerMenu]);

  // Dynamic Country silhouette & bird location for the top-left locator map
  const insetMapData = useMemo(() => {
    const lastFix = reportFixes.length ? reportFixes[reportFixes.length - 1] : null;
    const lat = (!isNaN(metrics.lLat) && metrics.lLat !== 0) ? metrics.lLat : (lastFix?.lat || 46.9965);
    const lon = (!isNaN(metrics.lLon) && metrics.lLon !== 0) ? metrics.lLon : (lastFix?.lon || 67.0222);
    return buildCountrySvgData(lon, lat, 140, 78, 5);
  }, [metrics.lLat, metrics.lLon, reportFixes]);

  // Automatic Country & Region Detection based on Transmitter's Last GPS Location
  const [autoLocation, setAutoLocation] = useState<AutoResolvedLocation>(() => {
    const lastFix = reportFixes.length ? reportFixes[reportFixes.length - 1] : null;
    const lat = (!isNaN(metrics.lLat) && metrics.lLat !== 0) ? metrics.lLat : (lastFix?.lat || 46.9965);
    const lon = (!isNaN(metrics.lLon) && metrics.lLon !== 0) ? metrics.lLon : (lastFix?.lon || 67.0222);
    return resolveLocationFromCoords(lat, lon);
  });

  const detectedCountryName = useMemo(() => {
    if (reportLanguage === 'en') {
      return insetMapData.countryNameEn || autoLocation.countryEn || 'Kazakhstan';
    }
    return insetMapData.countryNameAr || autoLocation.countryAr || 'كازاخستان';
  }, [reportLanguage, insetMapData.countryNameEn, insetMapData.countryNameAr, autoLocation.countryEn, autoLocation.countryAr]);

  const detectedRegionName = useMemo(() => {
    if (customMetadata.regionName?.trim()) {
      const res = resolveRegionBilingual(customMetadata.regionName, customMetadata.regionName);
      return reportLanguage === 'ar' ? res.regionAr : res.regionEn;
    }
    return reportLanguage === 'ar' ? autoLocation.regionAr : autoLocation.regionEn;
  }, [customMetadata.regionName, reportLanguage, autoLocation.regionAr, autoLocation.regionEn]);

  useEffect(() => {
    const lastFix = reportFixes.length ? reportFixes[reportFixes.length - 1] : null;
    const lLat = (!isNaN(metrics.lLat) && metrics.lLat !== 0) ? Number(metrics.lLat) : (lastFix ? lastFix.lat : 0);
    const lLon = (!isNaN(metrics.lLon) && metrics.lLon !== 0) ? Number(metrics.lLon) : (lastFix ? lastFix.lon : 0);
    if (!lLat || !lLon || isNaN(lLat) || isNaN(lLon) || (lLat === 0 && lLon === 0)) return;

    // 1. Instant offline resolution (Uzbekistan, Kazakhstan, Algeria, etc.)
    const initial = resolveLocationFromCoords(lLat, lLon);
    setAutoLocation(initial);

    // 2. Async OpenStreetMap reverse geocoding to refine region bilingually
    const cacheKey = `${lLat.toFixed(2)},${lLon.toFixed(2)}`;
    try {
      const cached = sessionStorage.getItem(`hb_geo_v3_${cacheKey}`);
      if (cached) {
        const parsed = JSON.parse(cached);
        if (parsed?.regionAr && parsed?.countryAr) {
          setAutoLocation(parsed);
          return;
        }
      }
    } catch (_) {}

    let isMounted = true;
    Promise.all([
      fetch(`https://nominatim.openstreetmap.org/reverse?format=json&lat=${lLat}&lon=${lLon}&zoom=10&accept-language=ar`).then(r => r.json()).catch(() => null),
      fetch(`https://nominatim.openstreetmap.org/reverse?format=json&lat=${lLat}&lon=${lLon}&zoom=10&accept-language=en`).then(r => r.json()).catch(() => null)
    ])
      .then(([arData, enData]) => {
        if (!isMounted) return;
        const addrAr = arData?.address || {};
        const addrEn = enData?.address || {};

        const rawStateAr = addrAr.state || addrAr.county || addrAr.city || addrAr.district || '';
        const rawStateEn = addrEn.state || addrEn.county || addrEn.city || addrEn.district || '';

        const { regionAr, regionEn } = resolveRegionBilingual(
          rawStateAr,
          rawStateEn,
          initial.regionAr,
          initial.regionEn
        );

        const countryAr = normalizeCountryAr(addrAr.country || initial.countryAr, initial.iso2 || addrEn.country_code);
        const countryEn = addrEn.country || initial.countryEn;

        const refined: AutoResolvedLocation = {
          iso2: initial.iso2 || addrEn.country_code?.toUpperCase(),
          regionAr: regionAr || initial.regionAr,
          regionEn: regionEn || initial.regionEn,
          countryAr,
          countryEn
        };

        setAutoLocation(refined);
        try {
          sessionStorage.setItem(`hb_geo_v3_${cacheKey}`, JSON.stringify(refined));
        } catch (_) {}
      })
      .catch(() => {
        // Silently keep offline initial resolution
      });

    return () => {
      isMounted = false;
    };
  }, [metrics.lLat, metrics.lLon, reportFixes]);

  // Graticule Top Longitude (Meridian) Line Label (e.g. 067° 00.0000'E or 074° 15.0000'E)
  const graticuleLonLabel = useMemo(() => {
    const rawLon = Number(metrics.lLon);
    if (!rawLon || isNaN(rawLon)) return "067° 00.0000'E";
    const abs = Math.abs(rawLon);
    let deg = Math.floor(abs);
    let min = Math.round(((abs - deg) * 60) / 15) * 15;
    if (min >= 60) {
      deg += 1;
      min = 0;
    }
    const degStr = String(deg).padStart(3, '0');
    const minStr = String(min).padStart(2, '0');
    const dir = rawLon >= 0 ? 'E' : 'W';
    return `${degStr}° ${minStr}.0000'${dir}`;
  }, [metrics.lLon]);

  const currentRegionValue = useMemo(() => {
    if (customMetadata.regionName) {
      const res = resolveRegionBilingual(customMetadata.regionName, customMetadata.regionName);
      const reg = reportLanguage === 'ar' ? res.regionAr : res.regionEn;
      const cty = reportLanguage === 'ar' ? autoLocation.countryAr : autoLocation.countryEn;
      return `${reg ? reg + ' ' : ''}${cty ? '– ' + cty : ''}`.trim() || customMetadata.regionName;
    }
    if (autoLocation.regionEn || autoLocation.countryEn) {
      return reportLanguage === 'ar'
        ? `${T.regionLabel} ${autoLocation.regionAr || autoLocation.regionEn} – ${autoLocation.countryAr || autoLocation.countryEn}`
        : `${autoLocation.regionEn || autoLocation.regionAr} ${T.regionLabel} – ${autoLocation.countryEn || autoLocation.countryAr}`;
    }
    return selectedCampId === 'camp-almaty' ? 'Almaty Region' : selectedCampId === 'camp-zhezkazgan' ? 'Zhezqazgan Region' : 'Kazakhstan';
  }, [customMetadata.regionName, autoLocation, reportLanguage, selectedCampId, T.regionLabel]);

  const currentLocationValue = useMemo(() => {
    if (metrics.lastGpsLatTableDMM && metrics.lastGpsLonTableDMM) {
      return `${metrics.lastGpsLatTableDMM} N, ${metrics.lastGpsLonTableDMM} E`;
    }
    if (telemetryData.lastGpsPos?.lat && telemetryData.lastGpsPos?.lon) {
      return `${telemetryData.lastGpsPos.lat.toFixed(4)}°N, ${telemetryData.lastGpsPos.lon.toFixed(4)}°E`;
    }
    return '';
  }, [metrics.lastGpsLatTableDMM, metrics.lastGpsLonTableDMM, telemetryData.lastGpsPos]);

  // Effective cover pages: when coverPages is empty and multiple PTTs are on map, generate from all active PTTs
  const effectiveCoverPages: ReportBookPage[] = useMemo(() => {
    if (coverPages.length > 0) return coverPages;
    return activePttIds.map((pttId, idx) => {
      const cleanId = String(pttId).replace(/^trans-/, '');
      const data = idx === 0 ? null : additionalPttData[pttId];
      const ring = idx === 0 ? (customMetadata.birdRing || 'NA') : (data?.birdRing || 'NA');
      const region = currentRegionValue;
      const location = idx === 0
        ? currentLocationValue
        : (data?.telemetryData?.lastGpsPos?.lat
          ? `${data.telemetryData.lastGpsPos.lat.toFixed(4)}°, ${data.telemetryData.lastGpsPos.lon.toFixed(4)}°`
          : 'Kazakhstan');
      return {
        id: `ptt-page-${cleanId}`,
        bookId: 'current',
        order: idx,
        birdId: cleanId,
        birdLabel: cleanId,
        ring,
        region,
        location,
        storagePath: '',
        downloadUrl: '',
        addedAt: Date.now()
      };
    });
  }, [coverPages, activePttIds, additionalPttData, customMetadata.birdRing, currentRegionValue, currentLocationValue]);

  const filteredPtts = useMemo(() => {
    const list: string[] = ['244289', '244276'];
    transmitters.forEach(t => {
      if (t.platform_id && !list.includes(t.platform_id)) list.push(t.platform_id);
      if (t.id && !list.includes(t.id)) list.push(t.id);
    });
    if (!pttSearchTerm.trim()) return list;
    return list.filter(id => id.toLowerCase().includes(pttSearchTerm.toLowerCase()));
  }, [transmitters, pttSearchTerm]);

  // ─── UNIFIED BIRD ID SELECTOR & RESOLVER (PTT, RING, DARVIC) ──────────────
  const unifiedTargetOptions = useMemo<BirdOption[]>(() => {
    const options: BirdOption[] = [];
    const seenKeys = new Set<string>();

    // 1. All Transmitters from App Store
    transmitters.forEach(tx => {
      const ptt = tx.platform_id || tx.id;
      if (!ptt || seenKeys.has(`tx-${ptt}`)) return;
      seenKeys.add(`tx-${ptt}`);

      const linkedBird = birds.find(b => isBirdLinkedToTransmitter(b, tx));
      const ring = linkedBird?.ring_id;
      const darvic = linkedBird?.darvic_number;

      const subParts: string[] = [];
      if (ring && ring !== 'NA') subParts.push(`حجل: ${ring}`);
      if (darvic) subParts.push(`دارفيك: ${darvic}`);
      if (tx.status) subParts.push(`حالة: ${tx.status}`);

      options.push({
        key: `tx-${ptt}`,
        id: ptt,
        birdId: linkedBird?.id,
        kind: 'ptt',
        label: `جهاز PTT: ${ptt}`,
        sublabel: subParts.join(' | ') || 'جهاز تتبع',
        pttId: ptt,
        type: 'transmitter',
        searchValue: `${ptt} ${ring || ''} ${darvic || ''} ${tx.id || ''}`.toLowerCase()
      });
    });

    // 2. All Birds from App Store
    birds.forEach(b => {
      const ring = b.ring_id && b.ring_id !== 'NA' ? b.ring_id : '';
      const darvic = b.darvic_number || '';
      const linkedTx = transmitters.find(t => isBirdLinkedToTransmitter(b, t));
      const ptt = linkedTx?.platform_id || (b.assigned_transmitter_id ? String(b.assigned_transmitter_id).replace(/^trans-/, '') : '');

      if (ring && !seenKeys.has(`ring-${b.id}`)) {
        seenKeys.add(`ring-${b.id}`);
        options.push({
          key: `ring-${b.id}`,
          id: ring || b.id,
          birdId: b.id,
          kind: 'ring',
          label: `طائر (حجل): ${ring || b.id}`,
          sublabel: `جهاز: ${ptt && ptt !== 'NA' ? ptt : (reportLanguage === 'ar' ? 'بدون جهاز' : 'No Transmitter')}${darvic ? ` | دارفيك: ${darvic}` : ''}${b.species ? ` | ${b.species}` : ''}`,
          pttId: ptt,
          type: 'bird',
          searchValue: `${ring} ${ptt} ${darvic} ${b.species || ''} ${b.id}`.toLowerCase()
        });
      }

      if (darvic && !seenKeys.has(`darvic-${b.id}-${darvic}`)) {
        seenKeys.add(`darvic-${b.id}-${darvic}`);
        options.push({
          key: `darvic-${b.id}-${darvic}`,
          id: darvic,
          birdId: b.id,
          kind: 'darvic',
          label: `طائر (دارفيك): ${darvic}`,
          sublabel: `حجل: ${ring || 'NA'} | جهاز: ${ptt && ptt !== 'NA' ? ptt : (reportLanguage === 'ar' ? 'بدون جهاز' : 'No Transmitter')}`,
          pttId: ptt,
          type: 'bird',
          searchValue: `${darvic} ${ring} ${ptt}`.toLowerCase()
        });
      }
    });

    // Fallbacks
    ['244289', '244276'].forEach(demoPtt => {
      if (!seenKeys.has(`tx-${demoPtt}`)) {
        seenKeys.add(`tx-${demoPtt}`);
        options.unshift({
          key: `tx-${demoPtt}`,
          id: demoPtt,
          kind: 'ptt',
          label: `جهاز PTT: ${demoPtt}`,
          sublabel: 'نموذج قياسي',
          pttId: demoPtt,
          type: 'transmitter',
          searchValue: demoPtt.toLowerCase()
        });
      }
    });

    return options;
  }, [transmitters, birds, reportLanguage]);

  const filteredUnifiedTargets = useMemo(() => {
    if (!pttSearchTerm.trim()) return unifiedTargetOptions;
    const term = pttSearchTerm.trim().toLowerCase();
    return unifiedTargetOptions.filter(opt => opt.searchValue.includes(term));
  }, [unifiedTargetOptions, pttSearchTerm]);

  const handleSelectUnifiedTarget = useCallback((target: string | BirdOption) => {
    const targetId = typeof target === 'string' ? target : target.id;
    const birdId = typeof target === 'object' ? target.birdId : undefined;
    const kind = typeof target === 'object' ? target.kind : undefined;
    const pttId = typeof target === 'object' ? target.pttId : undefined;

    const subject = resolveReportSubject(
      { birdId, id: targetId, kind, value: targetId, pttId },
      birds,
      transmitters,
      reportLanguage
    );

    setReportSubject(subject);
    const targetPtt = subject.active?.platform_id || (subject.bird?.ring_id && subject.bird.ring_id !== 'NA' ? subject.bird.ring_id : targetId);
    setSelectedPttId(targetPtt);
    setPttSearchTerm('');
    setIsSearchOpen(false);

    // Cancel in-flight loads and CLEAR previous telemetry/track/KPI data immediately (§1)
    setTelemetryData({
      lastGpsPos: { lat: NaN, lon: NaN, dateStr: '—' },
      releasePos: subject.release
        ? { lat: subject.release.lat!, lon: subject.release.lon!, dateStr: subject.release.date || '—' }
        : { lat: NaN, lon: NaN, dateStr: '—' },
      dataSource: 'telemetry'
    });
    setRawHistoryRecords([]);
    setAllHistoryPoints([]);
    setHistoryRows([]);
    setCustomReleaseMarkerPos(null);
    setCustomLastPosMarkerPos(null);
    setCustomReleaseDistPos(null);
    setCustomCampDistPositions({});
    setCustomPttReleaseLabelPositions({});
    setCustomPttLatestLabelPositions({});
    setCustomPttReleaseDistPositions({});
    setCustomPttCampDistPositions({});
    setCustomPttInterDistPositions({});

    if (subject.bird) {
      const b = subject.bird;
      setCustomMetadata(prev => ({
        ...prev,
        birdRing: b.ring_id && b.ring_id !== 'NA' ? b.ring_id : 'NA',
        species: b.species === 'Asian Houbara' ? 'وحش' : (b.species || prev.species),
        gender: b.sex === 'M' ? 'ذكر' : b.sex === 'F' ? 'أنثى' : prev.gender,
        birdStatus: subject.status.value === 'alive' ? (reportLanguage === 'ar' ? 'حي' : 'Alive') : subject.status.value,
        frequency: subject.active?.frequency || prev.frequency || ''
      }));
    } else {
      setCustomMetadata(prev => ({
        ...prev,
        birdRing: 'NA',
        birdStatus: subject.status.value === 'alive' ? (reportLanguage === 'ar' ? 'حي' : 'Alive') : subject.status.value,
        frequency: subject.active?.frequency || prev.frequency || ''
      }));
    }

    // Only upload history if bird has an active transmitter
    if (subject.active) {
      handleUploadFromHistory(subject.active.platform_id);
    } else if (subject.release) {
      setMapCenter([subject.release.lat!, subject.release.lon!]);
      setFitKey(k => k + 1);
    }
  }, [transmitters, birds, reportLanguage, handleUploadFromHistory]);

  const handleUpdateBirdStatusInDb = useCallback(async (newStatus: BirdStatus) => {
    if (reportSubject.bird && reportSubject.status.editable) {
      try {
        const birdRef = doc(db, 'birds', reportSubject.bird.id);
        await updateDoc(birdRef, { status: newStatus });
        setReportSubject(prev => ({
          ...prev,
          status: { ...prev.status, value: newStatus }
        }));
        setCustomMetadata(prev => ({
          ...prev,
          birdStatus: reportLanguage === 'ar' ? (newStatus === 'alive' ? 'حي' : newStatus === 'dead' ? 'نافق' : newStatus === 'potential_mortality' ? 'نفوق محتمل' : 'غير نشط') : newStatus
        }));
      } catch (err) {
        console.error('Failed to update bird status in Firestore', err);
      }
    }
  }, [reportSubject, reportLanguage]);

  const handleApplyBotCommand = useCallback(async (identifier: string, lat?: number, lon?: number) => {
    if (identifier) {
      const resolved = resolveBirdOrTransmitter(identifier, transmitters, birds);
      const targetPtt = resolved.pttId && resolved.pttId !== 'NA' ? resolved.pttId : identifier;
      setSelectedPttId(targetPtt);
      if (resolved.bird) {
        const b = resolved.bird;
        setCustomMetadata(prev => ({
          ...prev,
          birdRing: b.ring_id || prev.birdRing || 'NA',
          species: b.species === 'Asian Houbara' ? 'وحش' : (b.species || prev.species),
          gender: b.sex === 'M' ? 'ذكر' : b.sex === 'F' ? 'أنثى' : prev.gender,
          birdStatus: resolved.transmitter?.status === 'active' ? 'حي' : (resolved.transmitter?.status || prev.birdStatus)
        }));
      }
      await handleUploadFromHistory(targetPtt);
    }

    if (lat !== undefined && lon !== undefined && !isNaN(lat) && !isNaN(lon)) {
      setTelemetryData(prev => ({
        ...prev,
        lastGpsPos: {
          lat,
          lon,
          dateStr: formatDateDDMMYYYY(new Date())
        },
        dataSource: 'telemetry'
      }));
      setMapCenter([lat, lon]);
      setFitKey(k => k + 1);
    }
  }, [transmitters, birds, handleUploadFromHistory]);

  const handleGeneratePdfBlob = useCallback(async (): Promise<{ blob: Blob; fileName: string; caption: string }> => {
    const node = reportContainerRef.current || document.getElementById('custom-map-production-print-area')!;
    const blob = await generateReportPdfBlob(node);
    const fileName = `Houbara_Tracking_Report_${selectedPttId}_${formatDateYYYYMMDD(new Date())}`;
    const caption = `🦅 تقرير متابعة الحبارى (Houbara Report)\nجهاز: ${selectedPttId}\nالحجل: ${customMetadata.birdRing || 'NA'}\nالتاريخ: ${telemetryData.lastGpsPos.dateStr}\nالموقع: ${metrics.lLat.toFixed(4)}, ${metrics.lLon.toFixed(4)}`;
    return { blob, fileName, caption };
  }, [selectedPttId, customMetadata.birdRing, telemetryData.lastGpsPos.dateStr, metrics.lLat, metrics.lLon]);

  // ─── HISTORY ROW EDITING HANDLERS ──────────────────────────────────────────
  const handleUpdateHistoryRow = (id: string, field: keyof HistoryTableRow, value: any) => {
    setHistoryRows(prev => prev.map(row => row.id === id ? { ...row, [field]: value } : row));
  };

  const handleDeleteHistoryRow = (id: string) => {
    setHistoryRows(prev => prev.filter(row => row.id !== id));
  };

  const handleAddCustomHistoryRow = () => {
    const newRow: HistoryTableRow = {
      id: `custom-${Date.now()}`,
      index: historyRows.length + 1,
      dateStr: formatDateDDMMYYYY(new Date()),
      timeStr: '12:00 UTC',
      lat: metrics.lLat,
      lon: metrics.lLon,
      type: 'GPS',
      speed: '0.0 km/h',
      altitude: '-',
      notes: 'نقطة مسار مخصصة'
    };
    setHistoryRows([newRow, ...historyRows]);
  };

  // Helper to ensure pixel-perfect, completely stable canvas rendering during html2canvas export / snapshot
  const buildHtml2CanvasMapExportOptions = useCallback((targetElement: HTMLElement, isSnapshotOnly: boolean) => {
    return {
      scale: isSnapshotOnly ? 2 : 2.5,
      useCORS: true,
      allowTaint: true,
      backgroundColor: '#ffffff',
      logging: false,
      scrollX: 0,
      scrollY: 0,
      ignoreElements: (el: Element) => 
        el.id === 'custom-map-quick-snap-btn' ||
        el.classList?.contains('no-export-snapshot') ||
        el.classList?.contains('no-print') || 
        el.classList?.contains('drag-handle') ||
        el.classList?.contains('leaflet-control-zoom') || 
        el.classList?.contains('leaflet-control-attribution'),
      onclone: (clonedDoc: Document) => {
        // 1. Copy all live canvas layers (Google Maps tiles, satellite, base layers)
        const origCanvases = Array.from(targetElement.querySelectorAll('canvas'));
        const clonedCanvases = Array.from(clonedDoc.querySelectorAll('canvas'));
        clonedCanvases.forEach((clonedC, i) => {
          const origC = origCanvases[i] as HTMLCanvasElement;
          if (origC && origC.width && origC.height) {
            clonedC.width = origC.width;
            clonedC.height = origC.height;
            const ctx = clonedC.getContext('2d');
            if (ctx) {
              ctx.drawImage(origC, 0, 0);
            }
          }
        });

        // 2. Format Graphic Scale Control card on white background (matching reference design)
        const clonedScaleCards = clonedDoc.querySelectorAll('.leaflet-graphic-scale-card');
        clonedScaleCards.forEach(card => {
          const el = card as HTMLElement;
          el.style.setProperty('background', '#ffffff', 'important');
          el.style.setProperty('background-color', '#ffffff', 'important');
          el.style.setProperty('border', '1px solid rgba(0, 0, 0, 0.2)', 'important');
          el.style.setProperty('border-radius', '6px', 'important');
          el.style.setProperty('padding', '5px 14px 6px 14px', 'important');
          el.style.setProperty('box-shadow', '0 1px 4px rgba(0, 0, 0, 0.18)', 'important');
          el.style.setProperty('display', 'flex', 'important');
          el.style.setProperty('flex-direction', 'column', 'important');
          el.style.setProperty('align-items', 'center', 'important');
          el.style.setProperty('min-width', '115px', 'important');
          el.style.setProperty('box-sizing', 'border-box', 'important');
          const txt = el.querySelector('.scale-text') as HTMLElement;
          if (txt) {
            txt.style.setProperty('font-size', '11px', 'important');
            txt.style.setProperty('font-weight', '600', 'important');
            txt.style.setProperty('color', '#111827', 'important');
            txt.style.setProperty('margin-bottom', '3px', 'important');
            txt.style.setProperty('line-height', '1.2', 'important');
            txt.style.setProperty('text-align', 'center', 'important');
          }
          const bar = el.querySelector('.scale-bar') as HTMLElement;
          if (bar) {
            bar.style.setProperty('margin', '0 auto', 'important');
            bar.style.setProperty('height', '4.5px', 'important');
          }
        });

        // 3. FORCE PERFECT VERTICAL CENTERING ACROSS ALL TABLES, CELLS, AND BADGES (HTML2CANVAS FIX)
        const clonedCardHeads = clonedDoc.querySelectorAll('#custom-map-production-print-area .trk-card__head');
        clonedCardHeads.forEach(ch => {
          const el = ch as HTMLElement;
          el.style.setProperty('display', 'flex', 'important');
          el.style.setProperty('align-items', 'center', 'important');
          el.style.setProperty('min-height', '38px', 'important');
          el.style.setProperty('padding', '0 14px', 'important');
          el.style.setProperty('box-sizing', 'border-box', 'important');
        });

        const isMultiPtt = activePttIds.length > 1;
        const clonedRows = clonedDoc.querySelectorAll('#custom-map-production-print-area .trk-row');
        clonedRows.forEach(row => {
          const el = row as HTMLElement;
          el.style.setProperty('display', 'flex', 'important');
          el.style.setProperty('flex-direction', 'row', 'important');
          el.style.setProperty('align-items', 'center', 'important');
          el.style.setProperty('min-height', isMultiPtt ? '30px' : '36px', 'important');
          if (isMultiPtt) {
            el.style.setProperty('height', 'auto', 'important');
          } else {
            el.style.setProperty('height', '36px', 'important');
          }
          el.style.setProperty('box-sizing', 'border-box', 'important');
        });

        const clonedKs = clonedDoc.querySelectorAll('#custom-map-production-print-area .trk-row .k');
        clonedKs.forEach(k => {
          const el = k as HTMLElement;
          el.style.setProperty('display', 'flex', 'important');
          el.style.setProperty('align-items', 'center', 'important');
          el.style.setProperty('height', '100%', 'important');
          el.style.setProperty('padding', isMultiPtt ? '0 6px' : '0 14px', 'important');
          el.style.setProperty('box-sizing', 'border-box', 'important');
          el.style.setProperty('line-height', '1.2', 'important');
        });

        const clonedVs = clonedDoc.querySelectorAll('#custom-map-production-print-area .trk-row .v');
        clonedVs.forEach(v => {
          const el = v as HTMLElement;
          el.style.setProperty('display', 'flex', 'important');
          el.style.setProperty('align-items', 'center', 'important');
          el.style.setProperty('justify-content', 'center', 'important');
          el.style.setProperty('height', '100%', 'important');
          el.style.setProperty('padding', isMultiPtt ? '0 4px' : '0 14px', 'important');
          el.style.setProperty('box-sizing', 'border-box', 'important');
          el.style.setProperty('line-height', '1.2', 'important');
        });

        const clonedTwoHead = clonedDoc.querySelectorAll('#custom-map-production-print-area .trk-twohead');
        clonedTwoHead.forEach(th => {
          const el = th as HTMLElement;
          el.style.setProperty('display', 'flex', 'important');
          el.style.setProperty('flex-direction', 'row', 'important');
          el.style.setProperty('align-items', 'stretch', 'important');
          el.style.setProperty('height', '40px', 'important');
          el.style.setProperty('min-height', '40px', 'important');
        });

        const clonedTwoHeadItems = clonedDoc.querySelectorAll('#custom-map-production-print-area .trk-twohead__install, #custom-map-production-print-area .trk-twohead__last');
        clonedTwoHeadItems.forEach(item => {
          const el = item as HTMLElement;
          el.style.setProperty('display', 'flex', 'important');
          el.style.setProperty('align-items', 'center', 'important');
          el.style.setProperty('justify-content', 'center', 'important');
          el.style.setProperty('height', '100%', 'important');
          el.style.setProperty('padding', '0 12px', 'important');
          el.style.setProperty('box-sizing', 'border-box', 'important');
          el.style.setProperty('line-height', '1.2', 'important');
        });

        const clonedTableSpans = clonedDoc.querySelectorAll('#custom-map-production-print-area .trk-table > span');
        clonedTableSpans.forEach(sp => {
          const el = sp as HTMLElement;
          el.style.setProperty('display', 'flex', 'important');
          el.style.setProperty('align-items', 'center', 'important');
          el.style.setProperty('height', '36px', 'important');
          el.style.setProperty('min-height', '36px', 'important');
          el.style.setProperty('box-sizing', 'border-box', 'important');
          el.style.setProperty('line-height', '1.2', 'important');
          if (el.classList.contains('lbl')) {
            el.style.setProperty('justify-content', 'flex-start', 'important');
            el.style.setProperty('padding', '0 14px', 'important');
          } else {
            el.style.setProperty('justify-content', 'center', 'important');
            el.style.setProperty('padding', '0 10px', 'important');
          }
        });

        const clonedStats = clonedDoc.querySelectorAll('#custom-map-production-print-area .trk-stat');
        clonedStats.forEach(st => {
          const el = st as HTMLElement;
          el.style.setProperty('display', 'flex', 'important');
          el.style.setProperty('flex-direction', 'column', 'important');
          el.style.setProperty('align-items', 'center', 'important');
          el.style.setProperty('justify-content', 'center', 'important');
          el.style.setProperty('min-height', '58px', 'important');
          el.style.setProperty('box-sizing', 'border-box', 'important');
        });

        const clonedPills = clonedDoc.querySelectorAll('#custom-map-production-print-area .pill');
        clonedPills.forEach(p => {
          const el = p as HTMLElement;
          el.style.setProperty('display', 'inline-flex', 'important');
          el.style.setProperty('align-items', 'center', 'important');
          el.style.setProperty('justify-content', 'center', 'important');
          el.style.setProperty('vertical-align', 'middle', 'important');
          el.style.setProperty('height', '22px', 'important');
          el.style.setProperty('line-height', '1', 'important');
          el.style.setProperty('box-sizing', 'border-box', 'important');
        });

        const clonedLegendBars = clonedDoc.querySelectorAll('#custom-map-legend-bar, #custom-map-production-print-area .trk-legend');
        clonedLegendBars.forEach(bar => {
          const el = bar as HTMLElement;
          el.style.setProperty('display', 'flex', 'important');
          el.style.setProperty('align-items', 'center', 'important');
          const items = el.querySelectorAll('div, span');
          items.forEach(it => {
            const elIt = it as HTMLElement;
            elIt.style.setProperty('display', 'inline-flex', 'important');
            elIt.style.setProperty('align-items', 'center', 'important');
            elIt.style.setProperty('vertical-align', 'middle', 'important');
            elIt.style.setProperty('line-height', '1', 'important');
          });
        });

        // Set IBM Plex Sans Arabic font on the cloned print container
        const clonedPrintArea = clonedDoc.getElementById('custom-map-production-print-area');
        if (clonedPrintArea) {
          clonedPrintArea.style.setProperty('font-family', "'IBM Plex Sans Arabic', 'Segoe UI', Tahoma, sans-serif", 'important');
        }

        // Ensure marker pane and distance pills sit cleanly on top
        const clonedMarkerPane = clonedDoc.querySelector('.leaflet-marker-pane') as HTMLElement;
        if (clonedMarkerPane) {
          clonedMarkerPane.style.zIndex = '800';
        }
      }
    };
  }, []);

  // Re-capture current interactive map view as snapshot photo
  // IMPORTANT: Hide any "التقاط كصورة" button or controls so it NEVER appears in the snapshot!
  const handleCaptureInteractiveMap = async () => {
    if (mapDisplayMode === 'snapshot') {
      setHistoryUploadNotice('الخريطة حالياً في وضع الصورة الثابتة. تم التبديل إلى "تفاعلية" لتتمكن من ضبط المنظور ثم النقر على التقاط كصورة.');
      setMapDisplayMode('interactive');
      setFitKey(k => k + 1);
      return;
    }
    if (!mapViewportRef.current) return;
    const snapBtn = document.getElementById('custom-map-quick-snap-btn');
    if (snapBtn) snapBtn.style.display = 'none';

    try {
      if (mapInstance) mapInstance.invalidateSize();
      await new Promise(r => setTimeout(r, 200));

      const canvas = await html2canvas(
        mapViewportRef.current, 
        buildHtml2CanvasMapExportOptions(mapViewportRef.current, true)
      );
      const dataUrl = canvas.toDataURL('image/jpeg', 0.96);
      setMapSnapshotUrl(dataUrl);
      setMapDisplayMode('snapshot');
      setHistoryUploadNotice('تم التقاط منظور الخريطة بنجاح وتثبيت المسارات وخطوط المسافات بدقة 100%!');
    } catch (e) {
      console.warn('Could not capture map view:', e);
      alert('حدث خطأ أثناء التقاط الخريطة كصورة.');
    } finally {
      if (snapBtn) snapBtn.style.display = '';
    }
  };

  // ─── EXPORT TO PDF & PNG ───────────────────────────────────────────────────
  const getCurrentPdfBlob = useCallback(async (): Promise<Blob> => {
    const node = reportContainerRef.current;
    if (!node) throw new Error('Report node not found');
    return generateReportPdfBlob(node);
  }, []);

  const getExportFileName = () => {
    let datePart = (customMetadata.issueDate || '').trim();
    if (!datePart || !/^\d{4}-\d{2}-\d{2}$/.test(datePart)) {
      datePart = formatDateYYYYMMDD(new Date()) || new Date().toISOString().slice(0, 10);
    }
    const transmitterPart = displayTransmitterLabel || 'NA';
    const suffix = reportLanguage === 'en' ? 'Tracking report' : 'تقرير تتبع';
    return `${datePart}_${transmitterPart}_${suffix}`;
  };

  const waitForMapReady = useCallback(async () => {
    if (mapDisplayMode === 'interactive' && mapInstance) {
      await leafletIdle(mapInstance);
    } else if (mapDisplayMode === 'live') {
      const checkReady = () => !!reportContainerRef.current?.querySelector('.rpt-mapframe [data-map-ready="1"]');
      if (!checkReady()) {
        await new Promise<void>((resolve) => {
          let elapsed = 0;
          const interval = setInterval(() => {
            elapsed += 60;
            if (checkReady() || elapsed >= 8000) {
              clearInterval(interval);
              resolve();
            }
          }, 60);
        });
      }
      if (mapInstance) {
        await leafletIdle(mapInstance);
      }
    }
  }, [mapDisplayMode, mapInstance]);

  const handleExportPdf = async () => {
    if (!reportContainerRef.current) return;
    setIsExportingPdf(true);

    const snapBtn = document.getElementById('custom-map-quick-snap-btn');
    if (snapBtn) snapBtn.style.display = 'none';

    try {
      if (mapInstance) mapInstance.invalidateSize();
      const element = reportContainerRef.current;
      if (!element) return;

      const exportFileName = getExportFileName();
      await exportReport(element, {
        fileName: exportFileName,
        format: 'pdf',
        pixelRatio: 2,
        waitForMap: waitForMapReady
      });
    } catch (error) {
      console.error('Error generating PDF:', error);
      alert(reportLanguage === 'en' ? 'An error occurred while exporting PDF.' : 'حدث خطأ أثناء تصدير ملف PDF.');
    } finally {
      if (snapBtn) snapBtn.style.display = '';
      setIsExportingPdf(false);
    }
  };

  const handleExportPng = async () => {
    if (!reportContainerRef.current) return;
    setIsExportingPng(true);

    const snapBtn = document.getElementById('custom-map-quick-snap-btn');
    if (snapBtn) snapBtn.style.display = 'none';

    try {
      if (mapInstance) mapInstance.invalidateSize();
      const element = reportContainerRef.current;
      if (!element) return;

      const exportFileName = getExportFileName();
      await exportReport(element, {
        fileName: exportFileName,
        format: 'png',
        pixelRatio: 2,
        waitForMap: waitForMapReady
      });
    } catch (error) {
      console.error('Error exporting image:', error);
      alert(reportLanguage === 'en' ? 'An error occurred while saving the image.' : 'حدث خطأ أثناء حفظ الصورة.');
    } finally {
      if (snapBtn) snapBtn.style.display = '';
      setIsExportingPng(false);
    }
  };

  // Sync selectedPttId when autoGenerateForId changes
  useEffect(() => {
    if (!autoGenerateForId) {
      autoExportFiredForRef.current = null;
      return;
    }
    const resolved = resolveBirdOrTransmitter(autoGenerateForId, transmitters, birds);
    const targetPtt = resolved.pttId && resolved.pttId !== 'NA' ? resolved.pttId : autoGenerateForId;
    if (targetPtt && targetPtt !== selectedPttId) {
      setSelectedPttId(targetPtt);
    }
  }, [autoGenerateForId, transmitters, birds, selectedPttId]);

  const latestAutoMetaRef = useRef<{ ringId?: string; region?: string; location?: string }>({});
  useEffect(() => {
    const cleanRing = reportSubject.display.ringNumber && reportSubject.display.ringNumber !== 'NA'
      ? reportSubject.display.ringNumber
      : (customMetadata.birdRing && customMetadata.birdRing !== 'NA' ? customMetadata.birdRing : undefined);
    latestAutoMetaRef.current = {
      ringId: cleanRing,
      region: currentRegionValue,
      location: currentLocationValue,
    };
  }, [reportSubject.display.ringNumber, customMetadata.birdRing, currentRegionValue, currentLocationValue]);

  // Headless automated QGIS PDF generation when invoked from AI Assistant
  useEffect(() => {
    if (!autoGenerateForId || !onAutoPdfReady) return;
    const resolved = resolveBirdOrTransmitter(autoGenerateForId, transmitters, birds);
    const targetPtt = resolved.pttId && resolved.pttId !== 'NA' ? resolved.pttId : autoGenerateForId;
    if (!targetPtt || selectedPttId !== targetPtt || isLoadingTelemetry || loadedTelemetryForPtt !== targetPtt) {
      return;
    }
    if (autoExportFiredForRef.current === targetPtt) return;

    let cancelled = false;
    const run = async () => {
      try {
        if (!loadReportConfigForId(targetPtt)) {
          setFitKey((k) => k + 1);
          await new Promise((r) => setTimeout(r, 350));
          if (cancelled) return;
        }
        if (mapInstance) mapInstance.invalidateSize();
        await new Promise((r) => setTimeout(r, 900));
        if (cancelled) return;
        const node = reportContainerRef.current;
        if (!node) throw new Error('QGIS report container is not mounted.');
        autoExportFiredForRef.current = targetPtt;
        const blob = await generateReportPdfBlob(node, waitForMapReady);
        if (cancelled) return;
        onAutoPdfReady({
          blob,
          fileName: `${getExportFileName()}.pdf`,
          pttId: targetPtt,
          ringId: latestAutoMetaRef.current.ringId,
          region: latestAutoMetaRef.current.region,
          location: latestAutoMetaRef.current.location,
        });
      } catch (err: any) {
        if (!cancelled) {
          onAutoPdfError?.(err?.message || 'Failed to generate QGIS Connect PDF map report.');
        }
      }
    };
    run();
    return () => {
      cancelled = true;
    };
  }, [
    autoGenerateForId,
    onAutoPdfReady,
    onAutoPdfError,
    transmitters,
    birds,
    selectedPttId,
    isLoadingTelemetry,
    loadedTelemetryForPtt,
    mapInstance,
    waitForMapReady,
  ]);

  return (
    <div className={
      isWorkspaceFullscreen
        ? "fixed inset-0 z-[5000] bg-slate-100 dark:bg-slate-950 overflow-y-auto overflow-x-hidden shadow-2xl"
        : "space-y-6"
    }>
      
      {/* ─── PRINT & REPORT STYLES ────────────────────────────────────────── */}
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;500;600;700&display=swap');

        :root {
          --z-report: 0;
          --z-studio-bar: 40;
          --z-popover: 1000;
          --z-dropdown: 1100;
          --z-modal: 1200;
          --z-toast: 1300;
        }

        #custom-map-production-print-area {
          position: relative;
          z-index: var(--z-report, 0);
          isolation: isolate;
          width: 1122px;
          min-width: 1122px;
          max-width: 1122px;
          height: 885px;
          min-height: 885px;
          max-height: 885px;
          box-sizing: border-box;
          overflow: hidden;
          --maroon: ${themeColors.primaryMaroon};
          --green: ${themeColors.latestGreen};
          --amber: ${themeColors.campPinColor};
          --brown: #7a4a12;
          --red: ${themeColors.releaseDistLineColor};
          --ink: #1f2937;
          --muted: #6b7280;
          --line: #d9dbe1;
          --bg: #f3f4f6;
          font-family: 'IBM Plex Sans Arabic', 'Segoe UI', Tahoma, sans-serif !important;
          color: var(--ink);
        }

        #custom-map-production-print-area,
        #custom-map-production-print-area * {
          font-family: 'IBM Plex Sans Arabic', 'Segoe UI', Tahoma, sans-serif !important;
        }

        /* Header UI (From Reference Design) */
        .trk-header { display: flex; justify-content: space-between; align-items: center; width: 100%; }
        .trk-header__agency { display: flex; align-items: center; gap: 14px; }
        .trk-header__agency img { height: 64px; }
        .trk-header__rule { width: 1px; height: 52px; background: var(--maroon, #7a1c32); }
        .trk-header__names { text-align: right; }
        .trk-header__names .ar { font-size: 18px; font-weight: 600; letter-spacing: 0.02em; color: #1b2433; line-height: 1.25; }
        .trk-header__names .en { font-size: 19px; font-weight: 500; color: #1b2433; line-height: 1.2; font-family: 'Inter', 'Segoe UI', Arial, sans-serif !important; }
        .trk-header__center { height: 78px; }
        .trk-hr { height: 2px; background: var(--maroon, #7a1c32); margin: 12px 0 18px; width: 100%; display: block; }

        .trk-title { text-align: center; font-size: 23px; font-weight: 700; margin: 0 0 8px; color: #1b2433; }
        .trk-sub { text-align: center; color: #6b7280; font-size: 13px; margin: 0 0 16px; }
        .trk-sub b { color: var(--maroon, #7a1c32); font-weight: 700; }

        /* Two columns: side panel (440px on right in RTL) and map (left) */
        .trk-grid { display: grid; grid-template-columns: 440px 1fr; gap: 24px; flex: 1; min-height: 520px; width: 100%; }
        .trk-side { display: flex; flex-direction: column; gap: 12px; }

        /* 1. Explicit line boxes & vertical alignment */
        .trk-card__head,
        .trk-twohead > div,
        .trk-row .k,
        .trk-row .v,
        .trk-table > span,
        .trk-stat .val,
        .trk-stat .lab,
        .trk-legend span {
          line-height: 1.35;
        }

        .trk-card { border: 1px solid #d9dbe1; border-radius: 8px; overflow: hidden; background: #fff; }
        .trk-card__head { 
          background: var(--maroon, #7a1c32); 
          color: #fff; 
          font-weight: 700; 
          font-size: 14.5px; 
          padding: 0 14px; 
          height: 38px; 
          min-height: 38px; 
          display: flex; 
          align-items: center; 
          justify-content: space-between; 
          box-sizing: border-box; 
          line-height: 1.35;
        }

        /* 2. Table cells: centre with flex and explicit box */
        .trk-row { 
          display: flex; 
          flex-direction: row; 
          align-items: stretch; 
          border-top: 1px solid #eceef2; 
          min-height: 36px; 
          box-sizing: border-box; 
        }
        .trk-row:first-of-type { border-top: 0; }
        .trk-row .k, .trk-row .v,
        .trk-table > span { 
          display: flex; 
          align-items: center; 
          min-height: 36px; 
          box-sizing: border-box; 
          line-height: 1.35; 
        }
        .trk-row .k { 
          flex: 1 1 50%; 
          width: 50%; 
          background: #f6f7f9; 
          padding: 0 14px; 
          font-weight: 600; 
          font-size: 13px; 
          text-align: right; 
          color: #374151; 
        }
        .trk-row .v { 
          flex: 1 1 50%; 
          width: 50%; 
          padding: 0 14px; 
          font-size: 13px; 
          text-align: center; 
          justify-content: center; 
        }
        .trk-row .v .maroon, .maroon { color: var(--maroon, #7a1c32); font-weight: 700; }

        /* 3. Pills: inline-flex + fixed height so they never clip */
        .pill { 
          display: inline-flex; 
          align-items: center; 
          justify-content: center; 
          height: 26px; 
          padding: 0 16px; 
          border-radius: 999px; 
          font-size: 11px; 
          font-weight: 600; 
          line-height: 1; 
          box-sizing: border-box; 
        }
        .pill--grey { background: #e8eaee; color: #6b7280; }
        .pill--ok { background: #e3f4ea; color: #15803d; }
        .pill--warn { background: #fdf0d5; color: #a16207; }
        .pill--bad { background: #fde4e4; color: #b91c1c; }

        .trk-card--table { border-color: #d9dbe1; }
        .trk-twohead { 
          display: flex; 
          flex-direction: row; 
          align-items: stretch; 
          color: #fff; 
          font-weight: 700; 
          font-size: 14px; 
          height: 40px; 
          min-height: 40px; 
          box-sizing: border-box; 
        }
        .trk-twohead::before { 
          content: ''; 
          background: #fff; 
          flex: 1 1 33.333%; 
          width: 33.333%; 
        }
        .trk-twohead > div {
          display: flex;
          align-items: center;
          justify-content: center;
          min-height: 40px;
          line-height: 1.35;
          box-sizing: border-box;
        }
        .trk-twohead__install { 
          background: var(--maroon, #7a1c32); 
          padding: 0 12px; 
          text-align: center; 
          flex: 1 1 33.333%; 
          width: 33.333%; 
        }
        .trk-twohead__last { 
          background: var(--green, #128a5b); 
          padding: 0 12px; 
          text-align: center; 
          flex: 1 1 33.333%; 
          width: 33.333%; 
        }
        .trk-table { 
          display: grid; 
          grid-template-columns: 1fr 1fr 1fr; 
        }
        .trk-table > span { 
          padding: 0 12px; 
          text-align: center; 
          font-size: 14px; 
          border-top: 1px solid #eceef2; 
          font-variant-numeric: tabular-nums; 
        }
        .trk-table > span:not(.lbl) {
          justify-content: center;
        }
        .trk-table .lbl { 
          background: #f6f7f9; 
          font-weight: 600; 
          text-align: right; 
          order: 0; 
          color: #374151; 
          justify-content: flex-start; 
          padding: 0 14px; 
        }

        .trk-stats { 
          display: flex !important; 
          flex-direction: row !important; 
          align-items: stretch !important; 
          gap: 6px !important; 
          width: 100% !important; 
          box-sizing: border-box !important; 
        }
        .trk-stat { 
          flex: 1 1 0px !important; 
          min-width: 0 !important; 
          border: 1px solid #d9dbe1; 
          border-radius: 8px; 
          padding: 6px 2px; 
          text-align: center; 
          background: #fff; 
          display: flex; 
          flex-direction: column; 
          align-items: center; 
          justify-content: center; 
          min-height: 58px; 
          box-sizing: border-box; 
          overflow: hidden; 
        }
        .trk-stat .val { 
          font-size: 13px; 
          font-weight: 700; 
          margin-bottom: 2px; 
          display: flex; 
          align-items: center; 
          justify-content: center; 
          line-height: 1.3; 
          white-space: nowrap; 
        }
        .trk-stat .val.red { color: #d9263a; }
        .trk-stat .val.brown { color: #7a4a12; }
        .trk-stat .val.blue { color: #2563eb; }
        .trk-stat .lab { 
          font-size: 9.5px; 
          color: #6b7280; 
          line-height: 1.25; 
          text-align: center; 
          white-space: nowrap; 
          overflow: hidden; 
          text-overflow: ellipsis; 
          max-width: 100%; 
          padding: 0 1px; 
        }

        /* 4. Legend: icon and label share flex row, wraps cleanly without clipping */
        .trk-legend, .report-legend {
          display: flex !important; 
          flex-wrap: wrap !important; 
          gap: 6px 18px !important; 
          min-width: 0 !important;
          justify-content: flex-start !important; 
          align-items: center;
          border: 1px solid #d9dbe1; 
          border-radius: 8px; 
          padding: 5px 12px; 
          margin-top: 6px; 
          font-size: 11px; 
          background: #fff; 
          white-space: nowrap; 
          width: 100%; 
          box-sizing: border-box; 
          min-height: 32px;
        }
        .trk-legend span, .trk-legend div { 
          display: inline-flex; 
          align-items: center; 
          gap: 8px; 
          line-height: 1.35; 
          vertical-align: middle; 
        }
        .trk-legend svg {
          flex: 0 0 auto;
          display: inline-block;
          vertical-align: middle;
        }
        .trk-legend i {
          flex: 0 0 auto;
          display: inline-block;
        }
        .trk-legend .dot { width: 11px; height: 11px; border-radius: 50%; display: inline-block; }
        .trk-legend .dot.maroon { background: #7a1c32; }
        .trk-legend .dot.green { background: #128a5b; }
        .trk-legend .tri { width: 0; height: 0; border-inline: 6px solid transparent; border-bottom: 11px solid #f5a623; }
        .trk-legend .line { width: 22px; height: 0; border-top: 3px solid #d9263a; display: inline-block; }
        .trk-legend .line.dotted { border-top: 2px dotted #f5a623; }
        .trk-legend .sq { width: 10px; height: 10px; background: #1c2430; display: inline-block; }
        .trk-footer { margin-top: 12px; border-top: 1px solid #d9dbe1; padding-top: 8px; color: #6b7280; font-size: 12px; text-align: left; }

        /* 5. Export mode: lock fonts/size so nothing reflows during capture */
        .trk-exporting { 
          -webkit-font-smoothing: antialiased; 
          font-kerning: normal; 
        }
        .trk-exporting .no-print, 
        .trk-exporting .no-export, 
        .trk-exporting .no-export-snapshot, 
        .trk-exporting .drag-handle, 
        .trk-exporting .logo-control-popover { 
          display: none !important; 
        }

        #custom-map-production-print-area .leaflet-control-scale {
          background: rgba(255, 255, 255, 0.95) !important;
          background-color: rgba(255, 255, 255, 0.95) !important;
          border: 1px solid rgba(0, 0, 0, 0.35) !important;
          border-radius: 4px !important;
          padding: 2px 6px 3px 6px !important;
          box-shadow: 0 1px 4px rgba(0, 0, 0, 0.25) !important;
          margin-right: 8px !important;
          margin-bottom: 8px !important;
          display: inline-block !important;
        }

        #custom-map-production-print-area .leaflet-control-scale-line {
          background: #ffffff !important;
          background-color: #ffffff !important;
          border: 2px solid #000000 !important;
          border-top: none !important;
          color: #000000 !important;
          font-weight: 800 !important;
          font-family: 'IBM Plex Sans Arabic', monospace, Arial, sans-serif !important;
          font-size: 10px !important;
          line-height: 1.1 !important;
          padding: 1px 5px !important;
          border-radius: 2px !important;
          text-shadow: none !important;
          box-sizing: border-box !important;
          display: block !important;
        }

        @media print {
          @page {
            size: A4 landscape;
            margin: 0;
          }
          html, body {
            background: #ffffff !important;
            margin: 0 !important;
            padding: 0 !important;
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
          }
          nav, header, aside, .no-print, .report-toolbar, .drag-handle, #custom-map-quick-snap-btn {
            display: none !important;
          }
          #custom-map-production-print-area {
            position: absolute !important;
            left: 0 !important;
            top: 0 !important;
            width: 297mm !important;
            height: 210mm !important;
            margin: 0 !important;
            padding: 8mm 10mm !important;
            box-shadow: none !important;
            border: none !important;
            page-break-after: avoid !important;
            page-break-inside: avoid !important;
            direction: ltr !important;
          }
        }
      `}</style>

      {/* Hidden File Inputs for QGIS Map & Custom Logos */}
      <input
        ref={mapImageInputRef}
        type="file"
        accept="image/png,image/jpeg,image/jpg,image/webp"
        className="hidden"
        onChange={handleMapImageUpload}
      />
      <input
        ref={logoLeftInputRef}
        type="file"
        accept="image/png,image/svg+xml,image/jpeg,image/webp"
        className="hidden"
        onChange={(e) => handleLogoUpload(e, 'left')}
      />
      <input
        ref={logoRightInputRef}
        type="file"
        accept="image/png,image/svg+xml,image/jpeg,image/webp"
        className="hidden"
        onChange={(e) => handleLogoUpload(e, 'right')}
      />

      {/* ─── STICKY STUDIO TOOLBAR (TOP DIRECTLY UNDER PAGE TITLE) ─────────────────── */}
      <div className={`no-print sticky top-0 w-full ${isWorkspaceFullscreen ? 'z-[1050]' : 'z-[40]'}`}>
        <ReportToolbar
          isEditMode={isTableEditing}
          onToggleEditMode={() => setIsTableEditing(p => !p)}
          isWorkspaceFullscreen={isWorkspaceFullscreen}
          onToggleWorkspaceFullscreen={handleToggleWorkspaceFullscreen}
          onPreviewSheet={() => setIsReportFullscreen(true)}
          mapImage={mapSnapshotUrl ? { url: mapSnapshotUrl, fit: mapImageFit } : undefined}
          onChangeMapImage={(url) => setMapSnapshotUrl(url || '')}
          onChangeMapImageFit={setMapImageFit}
          isSnapshotMode={mapDisplayMode === 'snapshot'}
          onToggleMapDisplayMode={(m) => setMapDisplayMode(m)}
          mapElements={mapElements}
          onChangeMapElements={setMapElements}
          visibleCampIds={visibleCampIds}
          onChangeVisibleCampIds={setVisibleCampIds}
          campDistToLastEnabled={campDistToLastEnabled}
          onChangeCampDistToLastEnabled={setCampDistToLastEnabled}
          activeBaseLayer={activeBaseLayer}
          onChangeBaseLayer={(layer) => setActiveBaseLayer(layer as any)}
          showGoogleLabels={showGoogleLabels}
          onChangeShowGoogleLabels={setShowGoogleLabels}
          showGraticule={showGraticule}
          onChangeShowGraticule={setShowGraticule}
          coordFormat={coordFormat}
          onChangeCoordFormat={setCoordFormat}
          distUnit="km"
          sections={toolbarSections}
          onChangeSections={handleToolbarSectionsChange}
          colors={toolbarColors}
          onChangeColors={handleToolbarColorsChange}
          labels={mapLabels}
          onChangeLabels={setMapLabels}
          mapCenter={{ lat: metrics.lLat || 46.9965, lon: metrics.lLon || 67.0222 }}
          legendStore={legendStore}
          legendPresence={presence}
          legendExtra={periodItems}
          legendItems={toolbarLegendItems}
          defaultLegendItems={defaultToolbarLegendItems}
          onChangeLegendItems={handleToolbarLegendItemsChange}
          trackSettings={committedTrackSettings}
          onChangeTrackSettings={(settings) => {
            handleApplyTrackSettings(settings);
          }}
          onPreviewTrackSettings={handleTrackPreviewSettings}
          onResetTrackSettings={handleResetTrackSettings}
          onImportTrackFromLive={handleImportTrackFromLive}
          trackCounts={trackCounts}
          trackDateRange={trackDateRange}
          trackPointsCount={{
            displayed: trackRenderModel.shown,
            total: trackRenderModel.total
          }}
          texts={toolbarTexts}
          onChangeTexts={handleToolbarTextsChange}
          reportLanguage={reportLanguage}
          onChangeReportLanguage={setReportLanguage}
          onExportPdf={handleExportPdf}
          onExportPng={handleExportPng}
          onPrint={() => window.print()}
          onShareWhatsApp={() => setIsBotModalOpen(true)}
          onOpenCollections={() => setIsCollectionsOpen(true)}
          isExporting={isExportingPdf || isExportingPng}
          language={reportLanguage}
        />
      </div>

      <div className={isWorkspaceFullscreen ? "p-3 md:p-6 space-y-4" : "space-y-6"}>

      {/* ─── FLOATING EDIT TOOLS PALETTE (SHOWN ONLY WHEN EDIT MODE IS ACTIVE) ───── */}
      {isTableEditing && (
        <EditToolsPalette
          activeTool={isMeasuring ? 'measure' : (isDragEnabled ? 'move' : 'select')}
          onSelectTool={(tool) => {
            if (tool === 'measure') {
              setIsMeasuring(true);
              setIsDragEnabled(false);
            } else if (tool === 'move') {
              setIsMeasuring(false);
              setIsDragEnabled(true);
            } else {
              setIsMeasuring(false);
              setIsDragEnabled(false);
            }
          }}
          onAddLabel={() => {
            const newLabel: MapLabel = {
              id: `label-${Date.now()}`,
              text: reportLanguage === 'ar' ? 'علامة جديدة' : 'New Label',
              shape: 'pill',
              bg: '#ffffff',
              fg: '#1f2937',
              border: '#dc2626',
              fontSize: 12,
              x: 50,
              y: 50,
              lat: metrics.lLat || 46.9965,
              lon: metrics.lLon || 67.0222,
              anchor: 'geo'
            };
            setMapLabels(prev => [...prev, newLabel]);
          }}
          measurePointsCount={totalMeasurePointsCount}
          totalMeasureKm={totalMeasureDistanceKm}
          onPinMeasure={() => {
            const lastPt = currentMeasurePoints.length >= 2
              ? currentMeasurePoints[currentMeasurePoints.length - 1]
              : savedMeasurements.length > 0
                ? savedMeasurements[savedMeasurements.length - 1].points[savedMeasurements[savedMeasurements.length - 1].points.length - 1]
                : null;
            if (lastPt) {
              const pinnedLabel: MapLabel = {
                id: `measure-pin-${Date.now()}`,
                text: `${totalMeasureDistanceKm} km`,
                shape: 'pill',
                bg: '#ffffff',
                fg: '#92400e',
                border: '#f59e0b',
                fontSize: 11,
                x: 50,
                y: 50,
                lat: lastPt[0],
                lon: lastPt[1],
                anchor: 'geo'
              };
              setMapLabels(prev => [...prev, pinnedLabel]);
            }
          }}
          onClearMeasure={handleClearAllMeasurements}
          language={reportLanguage}
        />
      )}

      {/* ─── CONTROL TOOLBAR (RTL) ────────────────────────────────────────── */}
      <div className="no-print bg-white dark:bg-slate-800 border border-gray-200 dark:border-slate-700 rounded-2xl p-5 shadow-sm space-y-4" dir="rtl">
        
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-gray-100 dark:border-slate-700/60 pb-4">
          <div className="flex items-center gap-3">
            <div className="p-2.5 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 rounded-xl">
              <Compass size={24} />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-lg font-bold text-gray-900 dark:text-white">
                  إنتاج الخرائط والتقارير المخصصة (Custom Map Report)
                </h2>
                <span className="text-xs font-bold px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300 flex items-center gap-1">
                  <Sparkles size={12} />
                  <span>منظور التتبع المباشر</span>
                </span>
                {mapDisplayMode === 'snapshot' && mapSnapshotUrl && (
                  <span className="text-xs font-semibold px-2.5 py-0.5 rounded-full bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300 flex items-center gap-1">
                    <Camera size={12} />
                    <span>صورة ملتقطة من الخريطة</span>
                  </span>
                )}
                {isTableEditing && (
                  <span className="text-xs font-bold px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-800 animate-pulse">
                    وضع تعديل النصوص والجداول مفعل
                  </span>
                )}
                {isDragEnabled && (
                  <span className="text-xs font-bold px-2.5 py-0.5 rounded-full bg-purple-100 text-purple-800 animate-pulse flex items-center gap-1">
                    <Move size={12} />
                    <span>وضع السحب والتحريك (Drag & Drop)</span>
                  </span>
                )}
              </div>
              <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                تقرير ذكي متكامل: تخصيص كامل لكافة النصوص، وتعديل الجداول، والسحب والتحريك، وفلاتر المسافات والمخيمات.
              </p>
            </div>
          </div>

          {/* Action Buttons - Shortened to fit comfortably on a single line */}
          <div className="flex items-center gap-1.5 flex-nowrap overflow-x-auto py-0.5">
            {/* Upload from History */}
            <button
              onClick={() => handleUploadFromHistory()}
              disabled={isLoadingTelemetry}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white rounded-lg text-xs font-bold shadow-xs transition-colors whitespace-nowrap"
              title="جلب إحداثيات ومسار الجهاز من السجل التاريخي لقاعدة البيانات"
            >
              <History size={14} className={isLoadingTelemetry ? 'animate-spin' : ''} />
              <span>{isLoadingTelemetry ? '...' : 'السجل'}</span>
            </button>

            {/* Toggle Table Edit Mode */}
            <button
              onClick={() => setIsTableEditing(!isTableEditing)}
              className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-bold shadow-xs transition-colors whitespace-nowrap ${
                isTableEditing 
                  ? 'bg-amber-600 hover:bg-amber-700 text-white' 
                  : 'bg-gray-100 hover:bg-gray-200 text-gray-800 dark:bg-slate-700 dark:text-white'
              }`}
              title="تعديل نصوص التقرير، التذييل، وجداول الإحداثيات مباشرة"
            >
              <Edit3 size={14} />
              <span>{isTableEditing ? 'حفظ' : 'تعديل'}</span>
            </button>

            {/* Drag & Drop Toggle */}
            <button
              onClick={() => setIsDragEnabled(!isDragEnabled)}
              className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-bold shadow-xs transition-colors whitespace-nowrap ${
                isDragEnabled 
                  ? 'bg-purple-600 hover:bg-purple-700 text-white' 
                  : 'bg-gray-100 hover:bg-gray-200 text-gray-800 dark:bg-slate-700 dark:text-white'
              }`}
              title="تفعيل/تعطيل إمكانية سحب وتحريك عناصر التقرير (Drag & Drop)"
            >
              <Move size={14} />
              <span>{isDragEnabled ? 'تثبيت' : 'تحريك'}</span>
            </button>

            {isDragEnabled && (
              <button
                onClick={() => setDragResetKey(k => k + 1)}
                className="p-1.5 bg-gray-100 hover:bg-gray-200 text-gray-700 dark:bg-slate-700 dark:text-gray-300 rounded-lg whitespace-nowrap"
                title="إعادة تعيين أماكن العناصر للوضع الافتراضي"
              >
                <RotateCcw size={14} />
              </button>
            )}

            {/* Distance Measurement Ruler */}
            <button
              onClick={() => {
                if (isMeasuring) {
                  if (currentMeasurePoints.length >= 2) {
                    handleValidateCurrentMeasure();
                  } else {
                    setIsMeasuring(false);
                    setCurrentMeasurePoints([]);
                  }
                } else {
                  setIsMeasuring(true);
                  setCurrentMeasurePoints([]);
                }
              }}
              className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-bold shadow-xs transition-colors whitespace-nowrap ${
                isMeasuring 
                  ? 'bg-amber-500 hover:bg-amber-600 text-white ring-2 ring-amber-300' 
                  : 'bg-amber-50 hover:bg-amber-100 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60'
              }`}
              title="أداة قياس المسافة برسم خطوط على الخريطة وتصديرها مع الـ PNG و PDF"
            >
              <Ruler size={14} className={isMeasuring ? 'animate-pulse' : ''} />
              <span>{isMeasuring ? 'إنهاء' : 'قياس'}</span>
              {(totalMeasurePointsCount > 1 || savedMeasurements.length > 0) && (
                <span className="bg-amber-700 text-white text-[10px] px-1 py-0.2 rounded font-mono">
                  {totalMeasureDistanceKm}k
                </span>
              )}
            </button>

            {(totalMeasurePointsCount > 0 || savedMeasurements.length > 0) && (
              <button
                onClick={handleClearAllMeasurements}
                className="p-1.5 bg-gray-100 hover:bg-red-50 text-gray-700 hover:text-red-600 dark:bg-slate-700 dark:text-gray-300 rounded-lg whitespace-nowrap"
                title="مسح جميع خطوط القياس من على الخريطة"
              >
                <Trash2 size={14} />
              </button>
            )}

            {/* Upload QGIS Map Image */}
            <button
              onClick={() => mapImageInputRef.current?.click()}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-sky-600 hover:bg-sky-700 text-white rounded-lg text-xs font-bold shadow-xs transition-colors whitespace-nowrap"
              title="رفع خريطة بصيغة PNG أو JPG مُعدلة في برنامج QGIS وعرضها بالتقرير"
            >
              <Upload size={14} />
              <span>خريطة QGIS</span>
            </button>

            {/* Export PDF */}
            <button
              onClick={handleExportPdf}
              disabled={isExportingPdf}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-lg text-xs font-bold shadow-xs transition-colors whitespace-nowrap"
              title="تصدير التقرير كملف PDF"
            >
              <FileDown size={14} />
              <span>{isExportingPdf ? '...' : 'PDF'}</span>
            </button>

            {/* Export PNG */}
            <button
              onClick={handleExportPng}
              disabled={isExportingPng}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-slate-700 hover:bg-slate-800 disabled:opacity-50 text-white rounded-lg text-xs font-bold shadow-xs transition-colors whitespace-nowrap"
              title="تصدير التقرير كصورة PNG"
            >
              <Download size={14} />
              <span>{isExportingPng ? '...' : 'صورة'}</span>
            </button>

            {/* Save to Report */}
            <SaveToReportButton
              onGetCurrentPdfBlob={getCurrentPdfBlob}
              coverNodeRef={coverPageRef}
              currentBirdLabel={displayTransmitterLabel || selectedPttId || 'Bird'}
              currentBirdId={selectedPttId ?? ''}
              currentBirdRing={customMetadata.birdRing || 'NA'}
              currentRegion={currentRegionValue}
              currentLocation={currentLocationValue}
              onBeforeExport={handleBeforeExport}
            />

            {/* Preview Cover & Notes */}
            <button
              type="button"
              onClick={() => setIsCoverPreviewOpen(true)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-bold shadow-xs transition-colors whitespace-nowrap"
              title={reportLanguage === 'ar' ? 'معاينة غلاف التقرير وتعديل الملاحظات' : 'Preview Cover Page & Edit Notes'}
            >
              <BookOpen size={14} />
              <span>{reportLanguage === 'ar' ? 'غلاف وملاحظات' : 'Cover & Notes'}</span>
            </button>

            {/* Fullscreen Workspace & Sheet Preview */}
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={handleToggleWorkspaceFullscreen}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold shadow-xs transition-colors whitespace-nowrap ${
                  isWorkspaceFullscreen 
                    ? 'bg-red-600 hover:bg-red-700 text-white' 
                    : 'bg-brand-600 hover:bg-brand-700 text-white'
                }`}
                title={
                  isWorkspaceFullscreen
                    ? (reportLanguage === 'ar' ? 'إنهاء ملء الشاشة والعودة للواجهة العادية (Esc)' : 'Exit Fullscreen Workspace (Esc)')
                    : (reportLanguage === 'ar' ? 'ملء الشاشة لمساحة العمل بالكامل لتعديل التقرير بأريحية' : 'Full Screen Workspace')
                }
              >
                {isWorkspaceFullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
                <span>
                  {isWorkspaceFullscreen 
                    ? (reportLanguage === 'ar' ? 'إنهاء ملء الشاشة (Esc)' : 'Exit Fullscreen') 
                    : (reportLanguage === 'ar' ? 'ملء الشاشة' : 'Fullscreen')}
                </span>
              </button>

              <button
                type="button"
                onClick={() => setIsReportFullscreen(true)}
                className="inline-flex items-center gap-1 px-2 py-1.5 bg-slate-700 hover:bg-slate-800 text-white rounded-lg text-xs font-bold shadow-xs transition-colors whitespace-nowrap"
                title={reportLanguage === 'ar' ? 'معاينة الورقة المطبوعة فقط بملء الشاشة' : 'Preview final report sheet'}
              >
                <Eye size={14} />
                <span>{reportLanguage === 'ar' ? 'معاينة' : 'Preview'}</span>
              </button>
            </div>

            {/* Language Toggle */}
            <div className="flex bg-gray-100 dark:bg-slate-800 rounded-lg p-0.5 shadow-inner">
              <button
                onClick={() => setReportLanguage('ar')}
                className={`px-2 py-1 text-xs font-bold rounded-md transition-colors ${reportLanguage === 'ar' ? 'bg-white dark:bg-slate-700 shadow-sm text-brand-600' : 'text-gray-500 hover:text-gray-800 dark:hover:text-gray-300'}`}
              >
                العربية
              </button>
              <button
                onClick={() => setReportLanguage('en')}
                className={`px-2 py-1 text-xs font-bold rounded-md transition-colors ${reportLanguage === 'en' ? 'bg-white dark:bg-slate-700 shadow-sm text-brand-600' : 'text-gray-500 hover:text-gray-800 dark:hover:text-gray-300'}`}
              >
                English
              </button>
            </div>

            {/* Telegram & WhatsApp Bot Bridge Trigger */}
            <button
              onClick={() => setIsBotModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-gradient-to-r from-sky-600 to-emerald-600 hover:from-sky-700 hover:to-emerald-700 text-white rounded-lg text-xs font-bold shadow-xs transition-all whitespace-nowrap"
              title="ربط التقرير مع بوت تيليجرام وواتساب واستقبال الأوامر تلقائياً"
            >
              <Bot size={15} />
              <span>📲 بوت تيليجرام / واتساب</span>
            </button>

            {/* Save Settings */}
            <button
              onClick={saveSettings}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold shadow-xs transition-colors whitespace-nowrap"
              title="حفظ الشعارات والتنسيقات للتقارير القادمة"
            >
              <Save size={14} />
              <span>حفظ الإعدادات</span>
            </button>

            {/* Filter & Customizer Toggle */}
            <button
              onClick={() => setShowCustomizer(!showCustomizer)}
              className={`p-1.5 rounded-lg border text-xs font-bold transition-colors whitespace-nowrap flex items-center gap-1 ${
                showCustomizer 
                  ? 'bg-brand-50 text-brand-600 border-brand-300 ring-2 ring-brand-500/30 dark:bg-brand-900/30' 
                  : 'bg-white text-gray-700 border-gray-200 hover:bg-gray-50 dark:bg-slate-700 dark:border-slate-600 dark:text-gray-300'
              }`}
              title="خيارات الفلاتر والمسافات وعناصر الخريطة المتقدمة"
            >
              <SlidersHorizontal size={15} />
            </button>
          </div>
        </div>

        {/* Notice Bar */}
        {historyUploadNotice && (
          <div className="flex items-center justify-between p-2.5 bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800 rounded-xl text-xs text-blue-800 dark:text-blue-300">
            <span className="flex items-center gap-2 font-semibold">
              <CheckCircle2 size={15} className="text-blue-600 dark:text-blue-400" />
              {historyUploadNotice}
            </span>
            <button onClick={() => setHistoryUploadNotice(null)} className="text-blue-500 hover:text-blue-700 font-bold">×</button>
          </div>
        )}

        {/* Primary Controls Row: Bird ID, Map Display, Table Style, Snapshot (Single Clean Row) */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 pt-1 items-stretch">
          
          {/* 1. Unified Bird ID Selector & Resolver (PTT / Ring / Darvic) */}
          <div className="relative flex flex-col justify-between">
            <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1.5 flex items-center justify-between">
              <span>{reportLanguage === 'ar' ? 'معرّف الطائر (Bird ID):' : 'Bird ID (PTT / Ring / Darvic):'}</span>
              <span className="text-[10px] text-brand-600 dark:text-brand-400 font-bold font-mono">PTT / Ring / Darvic</span>
            </label>
            <BirdIdCombobox
              value={selectedPttId}
              onSelect={(id) => handleSelectUnifiedTarget(id)}
              options={unifiedTargetOptions}
              language={reportLanguage}
              placeholder={reportLanguage === 'ar' ? 'ابحث برقم PTT أو الحجل أو الدارفيك...' : 'Search PTT, Ring or Darvic...'}
            />
            {/* ─── Multi-PTT chips + Add button ─── */}
            <div className="flex flex-wrap gap-1.5 items-center mt-1.5">
              {activePttIds.slice(1).map((pttId, idx) => {
                const chipColor = MULTI_PTT_COLORS[(idx + 1) % MULTI_PTT_COLORS.length];
                const data = additionalPttData[pttId];
                return (
                  <span key={pttId} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold text-white shadow-sm"
                    style={{ background: chipColor }}>
                    {data?.isLoading
                      ? <RefreshCw size={9} className="animate-spin" />
                      : <MapPin size={9} />}
                    {String(pttId).replace(/^trans-/, '')}
                    <button
                      onClick={() => handleRemoveAdditionalPtt(pttId)}
                      className="ml-0.5 hover:opacity-70 font-black leading-none"
                      title="Remove from map"
                    >×</button>
                  </span>
                );
              })}
              {activePttIds.length < 8 && (
                <div className="relative">
                  <button
                    onClick={() => setShowAddPttModal(v => !v)}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold
                               border border-dashed border-brand-400 text-brand-600 dark:text-brand-400
                               hover:bg-brand-50 dark:hover:bg-brand-900/20 transition-colors"
                    title={reportLanguage === 'ar' ? 'أضف جهاز إضافي على الخريطة' : 'Add another transmitter to map'}
                  >
                    <Plus size={10} />
                    {reportLanguage === 'ar' ? 'إضافة جهاز' : 'Add PTT'}
                  </button>
                  {showAddPttModal && (
                    <div className="absolute z-50 top-full mt-1 left-0 w-72 bg-white dark:bg-slate-900
                                    border border-brand-200 dark:border-slate-700 rounded-xl shadow-xl p-3">
                      <p className="text-xs font-semibold text-gray-600 dark:text-gray-300 mb-2">
                        {reportLanguage === 'ar' ? 'اختر جهازاً لإضافته على الخريطة:' : 'Select a transmitter to add to the map:'}
                      </p>
                      <BirdIdCombobox
                        value=""
                        onSelect={(id) => {
                          const pttId = typeof id === 'object' ? (id as any).pttId ?? (id as any).id : id;
                          handleAddAdditionalPtt(String(pttId));
                          setShowAddPttModal(false);
                        }}
                        options={unifiedTargetOptions.filter(o => {
                          const id = (o as any).pttId ?? (o as any).id ?? '';
                          return !activePttIds.some(ap => String(ap).replace(/^trans-/, '') === String(id).replace(/^trans-/, ''));
                        })}
                        language={reportLanguage}
                        placeholder={reportLanguage === 'ar' ? 'ابحث عن جهاز...' : 'Search transmitter...'}
                      />
                      <button onClick={() => setShowAddPttModal(false)}
                        className="mt-2 w-full text-xs text-gray-400 hover:text-gray-600 text-center">
                        {reportLanguage === 'ar' ? 'إلغاء' : 'Cancel'}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* 2. Map View Mode (Snapshot vs Interactive) */}
          <div className="flex flex-col justify-between">
            <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1.5 flex items-center justify-between">
              <span>{reportLanguage === 'ar' ? 'عرض الخريطة (Map Display):' : 'Map Display:'}</span>
              <span className="text-[10px] text-emerald-600 dark:text-emerald-400 font-bold">
                {mapDisplayMode === 'snapshot' ? (reportLanguage === 'ar' ? 'صورة ملتقطة' : 'Snapshot') : (reportLanguage === 'ar' ? 'تفاعلية' : 'Interactive')}
              </span>
            </label>
            <div className="flex bg-gray-100 dark:bg-slate-900 p-1 rounded-xl border border-gray-200 dark:border-slate-700 gap-1 h-[42px] items-center">
              <button
                type="button"
                onClick={() => setMapDisplayMode('snapshot')}
                className={`flex-1 h-full text-xs font-bold rounded-lg transition-all flex items-center justify-center gap-1.5 ${
                  mapDisplayMode === 'snapshot' 
                    ? 'bg-white dark:bg-slate-800 text-emerald-600 dark:text-emerald-400 shadow-sm' 
                    : 'text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200'
                }`}
                title={reportLanguage === 'ar' ? 'عرض الصورة الملتقطة طبق الأصل من شاشة التتبع المباشر' : 'Show captured map snapshot'}
              >
                <Camera size={14} />
                <span>{reportLanguage === 'ar' ? 'صورة ملتقطة' : 'Snapshot'}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMapDisplayMode('interactive');
                  setFitKey(k => k + 1);
                }}
                className={`flex-1 h-full text-xs font-bold rounded-lg transition-all flex items-center justify-center gap-1.5 ${
                  mapDisplayMode === 'interactive' 
                    ? 'bg-white dark:bg-slate-800 text-brand-600 dark:text-brand-400 shadow-sm' 
                    : 'text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200'
                }`}
                title={reportLanguage === 'ar' ? 'عرض خريطة تفاعلية نظيفة' : 'Show interactive dynamic map'}
              >
                <Layers size={14} />
                <span>{reportLanguage === 'ar' ? 'خريطة تفاعلية' : 'Interactive'}</span>
              </button>
            </div>
          </div>

          {/* 3. Table Display Mode */}
          <div className="flex flex-col justify-between">
            <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1.5 flex items-center justify-between">
              <span>{reportLanguage === 'ar' ? 'نوع الجدول (Table Style):' : 'Table Style:'}</span>
              <span className="text-[10px] text-gray-500 dark:text-gray-400 font-medium">
                {tableMode === 'standard' ? (reportLanguage === 'ar' ? 'القياسي' : 'Standard') : tableMode === 'history_list' ? (reportLanguage === 'ar' ? 'المسار' : 'Fixes') : (reportLanguage === 'ar' ? 'كلاهما' : 'Both')}
              </span>
            </label>
            <div className="relative">
              <select
                value={tableMode}
                onChange={(e) => setTableMode(e.target.value as any)}
                className="w-full h-[42px] px-3.5 py-2 text-xs bg-gray-50 dark:bg-slate-900 border border-gray-200 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-brand-500 outline-none text-gray-900 dark:text-white appearance-none cursor-pointer font-bold transition-all shadow-2xs"
              >
                <option value="standard">{reportLanguage === 'ar' ? 'الجدول القياسي (بيانات الطائر + الإحداثيات)' : 'Standard (Bird Data + Coords)'}</option>
                <option value="history_list">{reportLanguage === 'ar' ? 'جدول سجل المسار التاريخي (History Fixes)' : 'History Fixes Table'}</option>
                <option value="both">{reportLanguage === 'ar' ? 'عرض كلا الجدولين في التقرير' : 'Show Both Tables'}</option>
              </select>
              <ChevronDown size={15} className={`absolute ${reportLanguage === 'ar' ? 'left-3' : 'right-3'} top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none`} />
            </div>
          </div>

          {/* 4. Snapshot Button & Telemetry Status */}
          <div className="flex flex-col justify-between">
            <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300 mb-1.5 flex items-center justify-between">
              <span>{reportLanguage === 'ar' ? 'التقاط صورة الخريطة:' : 'Map Snapshot:'}</span>
              <span className="text-[10px] font-bold text-gray-600 dark:text-gray-300 flex items-center gap-1">
                {isLoadingTelemetry ? (
                  <>
                    <RefreshCw size={11} className="animate-spin text-brand-500" />
                    <span>{reportLanguage === 'ar' ? 'جلب...' : 'Loading...'}</span>
                  </>
                ) : telemetryData.rawGpsCount > 0 ? (
                  <>
                    <CheckCircle2 size={11} className="text-emerald-500" />
                    <span>{telemetryData.rawGpsCount} {reportLanguage === 'ar' ? 'نقطة' : 'pts'}</span>
                  </>
                ) : (
                  <span className="text-gray-400">{reportLanguage === 'ar' ? 'نموذج' : 'Demo'}</span>
                )}
              </span>
            </label>
            <button
              type="button"
              onClick={handleCaptureInteractiveMap}
              className="w-full h-[42px] px-3.5 py-2 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 text-white font-bold text-xs transition-all flex items-center justify-center gap-2 shadow-sm hover:shadow active:scale-[0.99] border border-emerald-500/20"
              title={reportLanguage === 'ar' ? 'التقاط المنظور الحالي للخريطة التفاعلية وتثبيته كصورة في التقرير' : 'Capture current interactive map view as a high-res image for the report'}
            >
              <Camera size={15} className="shrink-0" />
              <span>{reportLanguage === 'ar' ? 'التقاط كصورة' : 'Take Snapshot'}</span>
            </button>
          </div>

        </div>

        {/* ─── EXPANDABLE FILTER & CUSTOMIZER PANEL (PHOTO ATTACHED FEATURE) ─── */}
        {showCustomizer && (
          <div className="pt-4 border-t border-gray-200 dark:border-slate-700/70 space-y-4 animate-in fade-in slide-in-from-top-2">
            
            {/* Section A: Map Feature Filters & Distance Checkboxes (Compact short cells with checkboxes) */}
            <div className="bg-gray-50/80 dark:bg-slate-900/60 p-3 rounded-xl border border-gray-200 dark:border-slate-700 space-y-2.5">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <h4 className="text-xs font-bold text-gray-800 dark:text-gray-200 flex items-center gap-1.5">
                  <SlidersHorizontal size={14} className="text-brand-500" />
                  <span>فلاتر المخيمات، المسافات، وأداة القياس على الخريطة:</span>
                </h4>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      if (visibleCampIds.length === FIXED_FIELD_CAMPS.length) {
                        setVisibleCampIds([]);
                      } else {
                        setVisibleCampIds(FIXED_FIELD_CAMPS.map(c => c.id));
                      }
                    }}
                    className="text-[10px] text-brand-600 dark:text-brand-400 font-bold hover:underline"
                  >
                    {visibleCampIds.length === FIXED_FIELD_CAMPS.length ? 'إلغاء تحديد كل المخيمات' : 'تحديد كل المخيمات'}
                  </button>
                </div>
              </div>

              {/* Grid of short compact cells with check cases */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                {/* 1. Field Camps: Each in a short compact cell */}
                {FIXED_FIELD_CAMPS.map(camp => {
                  const isVisible = visibleCampIds.includes(camp.id);
                  const isDistToLastActive = campDistToLastEnabled[camp.id] || false;
                  const distToLast = metrics.lLat && metrics.lLon 
                    ? calculateDistanceKm(camp.lat, camp.lon, metrics.lLat, metrics.lLon).toFixed(1) 
                    : '0.0';

                  return (
                    <div 
                      key={camp.id}
                      className={`px-3 py-1.5 rounded-lg border flex items-center justify-between gap-2 transition-all ${
                        isVisible 
                          ? 'bg-white dark:bg-slate-800 border-emerald-300 dark:border-emerald-700/60 shadow-2xs' 
                          : 'bg-gray-100/60 dark:bg-slate-800/40 border-gray-200 dark:border-slate-700 opacity-60'
                      }`}
                    >
                      {/* Checkbox: Camp Show/Hide */}
                      <label className="flex items-center gap-2 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={isVisible}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setVisibleCampIds(prev => [...prev, camp.id]);
                            } else {
                              setVisibleCampIds(prev => prev.filter(id => id !== camp.id));
                              setCampDistToLastEnabled(prev => ({ ...prev, [camp.id]: false }));
                            }
                          }}
                          className="w-4 h-4 rounded text-emerald-600 focus:ring-emerald-500 cursor-pointer"
                        />
                        <span className="text-xs font-bold text-gray-900 dark:text-white whitespace-nowrap">
                          {camp.name}
                        </span>
                      </label>

                      {/* Checkbox: Distance to last position */}
                      <label className={`flex items-center gap-1.5 cursor-pointer select-none text-[11px] ${!isVisible ? 'opacity-30 pointer-events-none' : ''}`}>
                        <input
                          type="checkbox"
                          checked={isDistToLastActive}
                          disabled={!isVisible}
                          onChange={(e) => {
                            setCampDistToLastEnabled(prev => ({
                              ...prev,
                              [camp.id]: e.target.checked
                            }));
                          }}
                          className="w-3.5 h-3.5 rounded text-amber-600 focus:ring-amber-500 cursor-pointer"
                        />
                        <span className="text-amber-800 dark:text-amber-300 font-semibold whitespace-nowrap">
                          المسافة لآخر موقع ({distToLast} km)
                        </span>
                      </label>
                    </div>
                  );
                })}

                {/* 2. Show / Hide Release Marker Checkbox */}
                <label className="px-3 py-1.5 rounded-lg bg-white dark:bg-slate-800 border border-gray-200 dark:border-slate-700 flex items-center justify-between gap-2 cursor-pointer select-none shadow-2xs hover:border-red-300 transition-colors">
                  <div className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={showReleaseMarker}
                      onChange={(e) => setShowReleaseMarker(e.target.checked)}
                      className="w-4 h-4 rounded text-red-600 focus:ring-red-500 cursor-pointer"
                    />
                    <span className="text-xs font-bold text-gray-900 dark:text-white">
                      علامة "موقع التركيب"
                    </span>
                  </div>
                  <span className="text-[10px] font-mono text-gray-400 bg-gray-50 dark:bg-slate-700/60 px-1.5 py-0.5 rounded">
                    نقطة الإطلاق
                  </span>
                </label>

                {/* 3. Distance between Last Position & Release Location */}
                <label className="px-3 py-1.5 rounded-lg bg-white dark:bg-slate-800 border border-gray-200 dark:border-slate-700 flex items-center justify-between gap-2 cursor-pointer select-none shadow-2xs hover:border-red-300 transition-colors">
                  <div className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={showDistanceToRelease}
                      onChange={(e) => setShowDistanceToRelease(e.target.checked)}
                      className="w-4 h-4 rounded text-red-600 focus:ring-red-500 cursor-pointer"
                    />
                    <span className="text-xs font-bold text-gray-900 dark:text-white">
                      المسافة إلى موقع التركيب
                    </span>
                  </div>
                  <span className="text-[10px] font-mono font-bold text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/40 px-1.5 py-0.5 rounded">
                    {metrics.distFromReleaseKm} km
                  </span>
                </label>

                {/* 4. Distance Between Camps Checkbox */}
                <label className="px-3 py-1.5 rounded-lg bg-white dark:bg-slate-800 border border-gray-200 dark:border-slate-700 flex items-center justify-between gap-2 cursor-pointer select-none shadow-2xs hover:border-emerald-300 transition-colors">
                  <div className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={showCampDistance}
                      onChange={(e) => setShowCampDistance(e.target.checked)}
                      className="w-4 h-4 rounded text-emerald-600 focus:ring-emerald-500 cursor-pointer"
                    />
                    <span className="text-xs font-bold text-gray-900 dark:text-white">
                      المسافة بين المخيمات
                    </span>
                  </div>
                  <span className="text-[10px] font-mono font-bold text-emerald-600 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/40 px-1.5 py-0.5 rounded">
                    {campDistanceKm} km
                  </span>
                </label>

                {/* 4.5 Multi-PTT Distance Lines Toggles (Active / Inactive) */}
                {activePttIds.length > 1 && (
                  <>
                    {/* Distance between all PTTs */}
                    <label className="px-3 py-1.5 rounded-lg bg-white dark:bg-slate-800 border border-sky-300 dark:border-sky-700/60 flex items-center justify-between gap-2 cursor-pointer select-none shadow-2xs hover:border-sky-400 transition-colors">
                      <div className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={showPttInterDistance}
                          onChange={(e) => setShowPttInterDistance(e.target.checked)}
                          className="w-4 h-4 rounded text-sky-600 focus:ring-sky-500 cursor-pointer"
                        />
                        <span className="text-xs font-bold text-gray-900 dark:text-white">
                          {reportLanguage === 'en' ? 'Distance Between PTTs' : 'المسافة بين أجهزة التتبع'}
                        </span>
                      </div>
                      {activePttLocations.length >= 2 ? (
                        <span className="text-[10px] font-mono font-bold text-sky-700 dark:text-sky-300 bg-sky-100 dark:bg-sky-950/60 px-1.5 py-0.5 rounded">
                          {calculateDistanceKm(activePttLocations[0].lat, activePttLocations[0].lon, activePttLocations[1].lat, activePttLocations[1].lon).toFixed(1)} km
                        </span>
                      ) : (
                        <span className="text-[10px] font-mono text-gray-400">
                          {reportLanguage === 'en' ? 'Active' : 'مفعل'}
                        </span>
                      )}
                    </label>

                    {/* Distance from Camps for all PTTs */}
                    <label className="px-3 py-1.5 rounded-lg bg-white dark:bg-slate-800 border border-amber-300 dark:border-amber-700/60 flex items-center justify-between gap-2 cursor-pointer select-none shadow-2xs hover:border-amber-400 transition-colors">
                      <div className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={showAllPttCampDistance}
                          onChange={(e) => setShowAllPttCampDistance(e.target.checked)}
                          className="w-4 h-4 rounded text-amber-600 focus:ring-amber-500 cursor-pointer"
                        />
                        <span className="text-xs font-bold text-gray-900 dark:text-white">
                          {reportLanguage === 'en' ? 'Camps Distance (All PTTs)' : 'مسافة المخيمات لجميع الأجهزة'}
                        </span>
                      </div>
                      <span className="text-[10px] font-mono font-bold text-amber-700 dark:text-amber-300 bg-amber-100 dark:bg-amber-950/60 px-1.5 py-0.5 rounded">
                        {showAllPttCampDistance ? (reportLanguage === 'en' ? 'Active' : 'مفعل') : (reportLanguage === 'en' ? 'Inactive' : 'معطل')}
                      </span>
                    </label>

                    {/* Distance from Release for all PTTs */}
                    <label className="px-3 py-1.5 rounded-lg bg-white dark:bg-slate-800 border border-red-300 dark:border-red-700/60 flex items-center justify-between gap-2 cursor-pointer select-none shadow-2xs hover:border-red-400 transition-colors">
                      <div className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={showAllPttReleaseDistance}
                          onChange={(e) => setShowAllPttReleaseDistance(e.target.checked)}
                          className="w-4 h-4 rounded text-red-600 focus:ring-red-500 cursor-pointer"
                        />
                        <span className="text-xs font-bold text-gray-900 dark:text-white">
                          {reportLanguage === 'en' ? 'Release Distance (All PTTs)' : 'مسافة الإطلاق لجميع الأجهزة'}
                        </span>
                      </div>
                      <span className="text-[10px] font-mono font-bold text-red-700 dark:text-red-300 bg-red-100 dark:bg-red-950/60 px-1.5 py-0.5 rounded">
                        {showAllPttReleaseDistance ? (reportLanguage === 'en' ? 'Active' : 'مفعل') : (reportLanguage === 'en' ? 'Inactive' : 'معطل')}
                      </span>
                    </label>
                  </>
                )}
              </div>

              {/* 5. Compact Map Distance Measurement Tool */}
              <div className="px-3 py-1.5 rounded-lg bg-amber-50/70 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-700/60 flex items-center justify-between gap-2 shadow-2xs">
                <div className="flex items-center gap-2">
                  <Ruler size={14} className="text-amber-600 dark:text-amber-400" />
                  <span className="text-xs font-bold text-amber-900 dark:text-amber-200">
                    أداة قياس المسافة على الخريطة:
                  </span>
                  {(totalMeasurePointsCount > 1 || savedMeasurements.length > 0) && (
                    <span className="text-[11px] font-mono font-bold text-amber-800 dark:text-amber-200 bg-amber-200/80 dark:bg-amber-800/60 px-1.5 py-0.5 rounded">
                      {totalMeasureDistanceKm} km ({savedMeasurements.length > 0 ? `${savedMeasurements.length} قياسات / ` : ''}{totalMeasurePointsCount} نقاط)
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      if (isMeasuring) {
                        if (currentMeasurePoints.length >= 2) {
                          handleValidateCurrentMeasure();
                        } else {
                          setIsMeasuring(false);
                          setCurrentMeasurePoints([]);
                        }
                      } else {
                        setIsMeasuring(true);
                        setCurrentMeasurePoints([]);
                      }
                    }}
                    className={`py-1 px-3 rounded-lg text-xs font-bold transition-all ${
                      isMeasuring 
                        ? 'bg-amber-600 text-white' 
                        : 'bg-white dark:bg-slate-800 text-amber-800 dark:text-amber-300 border border-amber-300 hover:bg-amber-100'
                    }`}
                  >
                    {isMeasuring ? 'إنهاء الرسم' : (savedMeasurements.length > 0 ? '+ إضافة قياس' : 'بدء القياس بالمسطرة')}
                  </button>
                  {(totalMeasurePointsCount > 0 || savedMeasurements.length > 0) && (
                    <button
                      type="button"
                      onClick={handleClearAllMeasurements}
                      className="py-1 px-2 rounded-lg text-xs font-bold bg-white dark:bg-slate-800 text-red-600 border border-red-200 hover:bg-red-50"
                      title="مسح نقاط القياس"
                    >
                      مسح ({savedMeasurements.length > 0 ? `${savedMeasurements.length} قياس` : totalMeasurePointsCount})
                    </button>
                  )}
                </div>
              </div>

            </div>

            {/* Section B: Editable Texts, Footer, and Metadata */}
            <div className="space-y-2.5">
              <h4 className="text-xs font-bold text-gray-800 dark:text-gray-200">
                تخصيص نصوص وعناوين التقرير وتذييل الصفحة:
              </h4>

              <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-3">
                <div>
                  <label className="block text-[11px] text-gray-500 mb-1">عنوان التقرير:</label>
                  <input
                    type="text"
                    value={customMetadata.reportTitle}
                    onChange={(e) => setCustomMetadata({ ...customMetadata, reportTitle: e.target.value })}
                    className="w-full px-2.5 py-1.5 text-xs bg-gray-50 dark:bg-slate-900 border border-gray-200 dark:border-slate-700 rounded-lg outline-none"
                  />
                </div>

                <div>
                  <label className="block text-[11px] text-gray-500 mb-1">المنطقة الجغرافية:</label>
                  <input
                    type="text"
                    value={customMetadata.regionName}
                    onChange={(e) => setCustomMetadata({ ...customMetadata, regionName: e.target.value })}
                    className="w-full px-2.5 py-1.5 text-xs bg-gray-50 dark:bg-slate-900 border border-gray-200 dark:border-slate-700 rounded-lg outline-none"
                  />
                </div>

                <div>
                  <label className="block text-[11px] text-gray-500 mb-1">رقم الحجل (Ring ID):</label>
                  <input
                    type="text"
                    value={customMetadata.birdRing}
                    onChange={(e) => setCustomMetadata({ ...customMetadata, birdRing: e.target.value })}
                    className="w-full px-2.5 py-1.5 text-xs bg-gray-50 dark:bg-slate-900 border border-gray-200 dark:border-slate-700 rounded-lg outline-none font-mono font-bold"
                  />
                </div>

                <div>
                  <label className="block text-[11px] text-gray-500 mb-1">النوعية (Species):</label>
                  <input
                    type="text"
                    value={customMetadata.species}
                    onChange={(e) => setCustomMetadata({ ...customMetadata, species: e.target.value })}
                    className="w-full px-2.5 py-1.5 text-xs bg-gray-50 dark:bg-slate-900 border border-gray-200 dark:border-slate-700 rounded-lg outline-none"
                  />
                </div>

                <div>
                  <label className="block text-[11px] text-gray-500 mb-1">تاريخ الإصدار:</label>
                  <input
                    type="date"
                    value={customMetadata.issueDate}
                    onChange={(e) => setCustomMetadata({ ...customMetadata, issueDate: e.target.value })}
                    className="w-full px-2.5 py-1.5 text-xs bg-gray-50 dark:bg-slate-900 border border-gray-200 dark:border-slate-700 rounded-lg outline-none"
                  />
                </div>

                <div>
                  <label className="block text-[11px] text-gray-500 mb-1">نص تذييل الصفحة الأيمن:</label>
                  <input
                    type="text"
                    value={customMetadata.footerRight}
                    onChange={(e) => setCustomMetadata({ ...customMetadata, footerRight: e.target.value })}
                    className="w-full px-2.5 py-1.5 text-xs bg-gray-50 dark:bg-slate-900 border border-gray-200 dark:border-slate-700 rounded-lg outline-none font-bold"
                  />
                </div>
              </div>
            </div>

            {/* Section C: Upload & Display QGIS Map (Logos & Legend managed directly on the report) */}
            <div className="bg-sky-50/70 dark:bg-sky-950/30 p-3.5 rounded-xl border border-sky-200 dark:border-sky-800/60">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <div className="p-2 bg-gradient-to-br from-sky-600 to-indigo-600 text-white rounded-lg shadow-2xs">
                    <Upload size={16} />
                  </div>
                  <div>
                    <span className="text-xs font-bold text-gray-900 dark:text-white block">
                      خريطة معدّلة في QGIS (PNG / JPG)
                    </span>
                    <span className="text-[11px] text-gray-500 dark:text-gray-400">
                      رفع وتثبيت صورة خريطة خارجية عالية الدقة تم تصميمها ببرنامج QGIS
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-2 flex-wrap">
                  {/* Upload button */}
                  <button
                    type="button"
                    onClick={() => mapImageInputRef.current?.click()}
                    className="py-1.5 px-3 bg-gradient-to-r from-sky-600 to-indigo-600 hover:from-sky-700 hover:to-indigo-700 text-white rounded-lg text-xs font-bold transition-colors flex items-center gap-1.5 shadow-xs"
                  >
                    <Upload size={13} />
                    <span>رفع صورة خريطة QGIS جديدة</span>
                  </button>

                  {/* Display fit options */}
                  <div className="flex items-center gap-1 bg-white dark:bg-slate-900 p-0.5 rounded-lg border border-gray-200 dark:border-slate-700 text-[11px]">
                    <span className="px-1.5 text-gray-400 text-[10px] font-semibold">ملاءمة العرض:</span>
                    <button
                      type="button"
                      onClick={() => setMapImageFit('contain')}
                      className={`px-2 py-0.5 rounded text-[10px] font-bold ${mapImageFit === 'contain' ? 'bg-sky-600 text-white' : 'text-gray-600 dark:text-gray-300'}`}
                      title="احتواء كامل للخريطة دون اقتصاص الحواف"
                    >
                      احتواء (Contain)
                    </button>
                    <button
                      type="button"
                      onClick={() => setMapImageFit('cover')}
                      className={`px-2 py-0.5 rounded text-[10px] font-bold ${mapImageFit === 'cover' ? 'bg-sky-600 text-white' : 'text-gray-600 dark:text-gray-300'}`}
                      title="تغطية كامل نافذة الخريطة"
                    >
                      تغطية (Cover)
                    </button>
                    <button
                      type="button"
                      onClick={() => setMapImageFit('fill')}
                      className={`px-2 py-0.5 rounded text-[10px] font-bold ${mapImageFit === 'fill' ? 'bg-sky-600 text-white' : 'text-gray-600 dark:text-gray-300'}`}
                      title="ملء الإطار بالكامل"
                    >
                      ملء (Fill)
                    </button>
                  </div>

                  {mapSnapshotUrl && mapDisplayMode === 'snapshot' && (
                    <div className="flex items-center gap-1.5 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 px-2 py-1 rounded-lg text-xs">
                      <span className="text-emerald-700 dark:text-emerald-300 font-semibold flex items-center gap-1 text-[11px]">
                        <CheckCircle2 size={12} />
                        معروضة حالياً بالتقرير
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setMapDisplayMode('interactive');
                          setFitKey(k => k + 1);
                        }}
                        className="text-brand-600 hover:text-brand-700 font-bold text-[11px] underline"
                      >
                        العودة للتفاعلية
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Studio Section: Report Section Visibility */}
            <div className="bg-gray-50/80 dark:bg-slate-900/60 p-3 rounded-xl border border-gray-200 dark:border-slate-700 space-y-2">
              <h4 className="text-xs font-bold text-gray-800 dark:text-gray-200 flex items-center gap-1.5">
                <Eye size={14} className="text-brand-500" />
                <span>إظهار وإخفاء أقسام التقرير (100% Studio Section Visibility):</span>
              </h4>
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-2 text-[11px] font-medium text-gray-700 dark:text-gray-300">
                <label className="flex items-center gap-1.5 cursor-pointer bg-white dark:bg-slate-800 p-1.5 rounded-lg border border-gray-200 dark:border-slate-700 hover:bg-gray-50">
                  <input
                    type="checkbox"
                    checked={sectionVisibility.headerLogos}
                    onChange={(e) => setSectionVisibility(prev => ({ ...prev, headerLogos: e.target.checked }))}
                    className="rounded text-brand-600 w-3.5 h-3.5 cursor-pointer"
                  />
                  <span>رأس الصفحة والشعارات</span>
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer bg-white dark:bg-slate-800 p-1.5 rounded-lg border border-gray-200 dark:border-slate-700 hover:bg-gray-50">
                  <input
                    type="checkbox"
                    checked={sectionVisibility.subtitle}
                    onChange={(e) => setSectionVisibility(prev => ({ ...prev, subtitle: e.target.checked }))}
                    className="rounded text-brand-600 w-3.5 h-3.5 cursor-pointer"
                  />
                  <span>معلومات المنطقة والجهاز</span>
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer bg-white dark:bg-slate-800 p-1.5 rounded-lg border border-gray-200 dark:border-slate-700 hover:bg-gray-50">
                  <input
                    type="checkbox"
                    checked={sectionVisibility.birdDataCard}
                    onChange={(e) => setSectionVisibility(prev => ({ ...prev, birdDataCard: e.target.checked }))}
                    className="rounded text-brand-600 w-3.5 h-3.5 cursor-pointer"
                  />
                  <span>جدول بيانات الطائر</span>
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer bg-white dark:bg-slate-800 p-1.5 rounded-lg border border-gray-200 dark:border-slate-700 hover:bg-gray-50">
                  <input
                    type="checkbox"
                    checked={!!sectionVisibility.frequencyRow}
                    onChange={(e) => setSectionVisibility(prev => ({ ...prev, frequencyRow: e.target.checked }))}
                    className="rounded text-brand-600 w-3.5 h-3.5 cursor-pointer"
                  />
                  <span>تردد الجهاز (Frequency)</span>
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer bg-white dark:bg-slate-800 p-1.5 rounded-lg border border-gray-200 dark:border-slate-700 hover:bg-gray-50">
                  <input
                    type="checkbox"
                    checked={sectionVisibility.coordinatesCard}
                    onChange={(e) => setSectionVisibility(prev => ({ ...prev, coordinatesCard: e.target.checked }))}
                    className="rounded text-brand-600 w-3.5 h-3.5 cursor-pointer"
                  />
                  <span>جدول الإحداثيات</span>
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer bg-white dark:bg-slate-800 p-1.5 rounded-lg border border-gray-200 dark:border-slate-700 hover:bg-gray-50">
                  <input
                    type="checkbox"
                    checked={sectionVisibility.kpiCards}
                    onChange={(e) => setSectionVisibility(prev => ({ ...prev, kpiCards: e.target.checked }))}
                    className="rounded text-brand-600 w-3.5 h-3.5 cursor-pointer"
                  />
                  <span>بطاقات المؤشرات (KPIs)</span>
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer bg-white dark:bg-slate-800 p-1.5 rounded-lg border border-gray-200 dark:border-slate-700 hover:bg-gray-50">
                  <input
                    type="checkbox"
                    checked={sectionVisibility.distTraveledKpi}
                    onChange={(e) => setSectionVisibility(prev => ({ ...prev, distTraveledKpi: e.target.checked }))}
                    className="rounded text-brand-600 w-3.5 h-3.5 cursor-pointer"
                  />
                  <span>المسافة المقطوعة (KPI)</span>
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer bg-white dark:bg-slate-800 p-1.5 rounded-lg border border-gray-200 dark:border-slate-700 hover:bg-gray-50">
                  <input
                    type="checkbox"
                    checked={sectionVisibility.tempChart}
                    onChange={(e) => setSectionVisibility(prev => ({ ...prev, tempChart: e.target.checked }))}
                    className="rounded text-brand-600 w-3.5 h-3.5 cursor-pointer"
                  />
                  <span>منحنى درجات الحرارة (7 أيام)</span>
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer bg-white dark:bg-slate-800 p-1.5 rounded-lg border border-gray-200 dark:border-slate-700 hover:bg-gray-50">
                  <input
                    type="checkbox"
                    checked={sectionVisibility.legendBar}
                    onChange={(e) => setSectionVisibility(prev => ({ ...prev, legendBar: e.target.checked }))}
                    className="rounded text-brand-600 w-3.5 h-3.5 cursor-pointer"
                  />
                  <span>مفتاح الخريطة (Legend)</span>
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer bg-white dark:bg-slate-800 p-1.5 rounded-lg border border-gray-200 dark:border-slate-700 hover:bg-gray-50">
                  <input
                    type="checkbox"
                    checked={sectionVisibility.scaleBar}
                    onChange={(e) => setSectionVisibility(prev => ({ ...prev, scaleBar: e.target.checked }))}
                    className="rounded text-brand-600 w-3.5 h-3.5 cursor-pointer"
                  />
                  <span>مقياس الرسم (Scale Bar)</span>
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer bg-white dark:bg-slate-800 p-1.5 rounded-lg border border-gray-200 dark:border-slate-700 hover:bg-gray-50">
                  <input
                    type="checkbox"
                    checked={sectionVisibility.northArrow}
                    onChange={(e) => setSectionVisibility(prev => ({ ...prev, northArrow: e.target.checked }))}
                    className="rounded text-brand-600 w-3.5 h-3.5 cursor-pointer"
                  />
                  <span>سهم الشمال (North Arrow)</span>
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer bg-white dark:bg-slate-800 p-1.5 rounded-lg border border-gray-200 dark:border-slate-700 hover:bg-gray-50">
                  <input
                    type="checkbox"
                    checked={!!sectionVisibility.insetZoomMap}
                    onChange={(e) => setSectionVisibility(prev => ({ ...prev, insetZoomMap: e.target.checked }))}
                    className="rounded text-brand-600 w-3.5 h-3.5 cursor-pointer"
                  />
                  <span>خريطة التكبير لآخر موقع (Zoom Inset)</span>
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer bg-white dark:bg-slate-800 p-1.5 rounded-lg border border-gray-200 dark:border-slate-700 hover:bg-gray-50">
                  <input
                    type="checkbox"
                    checked={sectionVisibility.footer}
                    onChange={(e) => setSectionVisibility(prev => ({ ...prev, footer: e.target.checked }))}
                    className="rounded text-brand-600 w-3.5 h-3.5 cursor-pointer"
                  />
                  <span>تذييل الصفحة (Footer)</span>
                </label>
              </div>
            </div>

            {/* Studio Section: Theme Colors */}
            <div className="bg-gray-50/80 dark:bg-slate-900/60 p-3 rounded-xl border border-gray-200 dark:border-slate-700 space-y-2">
              <h4 className="text-xs font-bold text-gray-800 dark:text-gray-200 flex items-center gap-1.5">
                <Palette size={14} className="text-brand-500" />
                <span>ألوان عناصر التقرير والخريطة (Theme Colors):</span>
              </h4>
              <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-8 gap-2 text-xs">
                <div className="bg-white dark:bg-slate-800 p-2 rounded-lg border border-gray-200 dark:border-slate-700 text-center">
                  <input
                    type="color"
                    value={themeColors.primaryMaroon}
                    onChange={(e) => setThemeColors(prev => ({ ...prev, primaryMaroon: e.target.value }))}
                    className="w-full h-7 rounded border border-gray-300 cursor-pointer mb-1"
                  />
                  <span className="block text-[10.5px] font-bold">العنابي الأساسي</span>
                  <span className="text-[9.5px] text-gray-400 font-mono">{themeColors.primaryMaroon}</span>
                </div>
                <div className="bg-white dark:bg-slate-800 p-2 rounded-lg border border-gray-200 dark:border-slate-700 text-center">
                  <input
                    type="color"
                    value={themeColors.latestGreen}
                    onChange={(e) => setThemeColors(prev => ({ ...prev, latestGreen: e.target.value }))}
                    className="w-full h-7 rounded border border-gray-300 cursor-pointer mb-1"
                  />
                  <span className="block text-[10.5px] font-bold">الأخضر الأساسي</span>
                  <span className="text-[9.5px] text-gray-400 font-mono">{themeColors.latestGreen}</span>
                </div>
                <div className="bg-white dark:bg-slate-800 p-2 rounded-lg border border-gray-200 dark:border-slate-700 text-center">
                  <input
                    type="color"
                    value={themeColors.latestPinColor}
                    onChange={(e) => setThemeColors(prev => ({ ...prev, latestPinColor: e.target.value }))}
                    className="w-full h-7 rounded border border-gray-300 cursor-pointer mb-1"
                  />
                  <span className="block text-[10.5px] font-bold">دبوس آخر موقع</span>
                  <span className="text-[9.5px] text-gray-400 font-mono">{themeColors.latestPinColor}</span>
                </div>
                <div className="bg-white dark:bg-slate-800 p-2 rounded-lg border border-gray-200 dark:border-slate-700 text-center">
                  <input
                    type="color"
                    value={themeColors.releasePinColor}
                    onChange={(e) => setThemeColors(prev => ({ ...prev, releasePinColor: e.target.value }))}
                    className="w-full h-7 rounded border border-gray-300 cursor-pointer mb-1"
                  />
                  <span className="block text-[10.5px] font-bold">دبوس الإطلاق</span>
                  <span className="text-[9.5px] text-gray-400 font-mono">{themeColors.releasePinColor}</span>
                </div>
                <div className="bg-white dark:bg-slate-800 p-2 rounded-lg border border-gray-200 dark:border-slate-700 text-center">
                  <input
                    type="color"
                    value={themeColors.campPinColor}
                    onChange={(e) => setThemeColors(prev => ({ ...prev, campPinColor: e.target.value }))}
                    className="w-full h-7 rounded border border-gray-300 cursor-pointer mb-1"
                  />
                  <span className="block text-[10.5px] font-bold">دبوس المخيم</span>
                  <span className="text-[9.5px] text-gray-400 font-mono">{themeColors.campPinColor}</span>
                </div>
                <div className="bg-white dark:bg-slate-800 p-2 rounded-lg border border-gray-200 dark:border-slate-700 text-center">
                  <input
                    type="color"
                    value={themeColors.trackLineColor}
                    onChange={(e) => setThemeColors(prev => ({ ...prev, trackLineColor: e.target.value }))}
                    className="w-full h-7 rounded border border-gray-300 cursor-pointer mb-1"
                  />
                  <span className="block text-[10.5px] font-bold">خط المسار</span>
                  <span className="text-[9.5px] text-gray-400 font-mono">{themeColors.trackLineColor}</span>
                </div>
                <div className="bg-white dark:bg-slate-800 p-2 rounded-lg border border-gray-200 dark:border-slate-700 text-center">
                  <input
                    type="color"
                    value={themeColors.releaseDistLineColor}
                    onChange={(e) => setThemeColors(prev => ({ ...prev, releaseDistLineColor: e.target.value }))}
                    className="w-full h-7 rounded border border-gray-300 cursor-pointer mb-1"
                  />
                  <span className="block text-[10.5px] font-bold">مسافة الإطلاق</span>
                  <span className="text-[9.5px] text-gray-400 font-mono">{themeColors.releaseDistLineColor}</span>
                </div>
                <div className="bg-white dark:bg-slate-800 p-2 rounded-lg border border-gray-200 dark:border-slate-700 text-center">
                  <input
                    type="color"
                    value={themeColors.campDistLineColor}
                    onChange={(e) => setThemeColors(prev => ({ ...prev, campDistLineColor: e.target.value }))}
                    className="w-full h-7 rounded border border-gray-300 cursor-pointer mb-1"
                  />
                  <span className="block text-[10.5px] font-bold">مسافة المخيم</span>
                  <span className="text-[9.5px] text-gray-400 font-mono">{themeColors.campDistLineColor}</span>
                </div>
              </div>
            </div>

            {/* Studio Section: Draggable Custom Map Annotations */}
            <div className="bg-gray-50/80 dark:bg-slate-900/60 p-3 rounded-xl border border-gray-200 dark:border-slate-700 space-y-3">
              <h4 className="text-xs font-bold text-gray-800 dark:text-gray-200 flex items-center justify-between">
                <span className="flex items-center gap-1.5">
                  <MapPin size={14} className="text-brand-500" />
                  <span>تسميات وعلامات الخريطة المخصصة (Custom Map Labels & Shapes):</span>
                </span>
                <span className="text-[10px] text-gray-500">قابلة للسحب والتحريك على الخريطة</span>
              </h4>

              {/* Add Annotation Form */}
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-7 gap-2 items-end">
                <div className="md:col-span-2">
                  <label className="block text-[10px] font-bold text-gray-600 dark:text-gray-400 mb-1">نص التسمية:</label>
                  <input
                    type="text"
                    value={newAnnText}
                    onChange={(e) => setNewAnnText(e.target.value)}
                    placeholder="اكتب التسمية هنا..."
                    className="w-full px-2.5 py-1.5 text-xs border border-gray-300 rounded-lg bg-white dark:bg-slate-800"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-bold text-gray-600 dark:text-gray-400 mb-1">الشكل:</label>
                  <select
                    value={newAnnShape}
                    onChange={(e) => setNewAnnShape(e.target.value as AnnotationShape)}
                    className="w-full px-2 py-1.5 text-xs border border-gray-300 rounded-lg bg-white dark:bg-slate-800"
                  >
                    <option value="pill">كبسولة (Pill)</option>
                    <option value="rect">مستطيل (Rect)</option>
                    <option value="circle">دائرة (Circle)</option>
                    <option value="callout">مربع حواري (Callout)</option>
                    <option value="flag">علم (Flag)</option>
                    <option value="text-only">نص فقط (Text)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[10px] font-bold text-gray-600 dark:text-gray-400 mb-1">الخلفية:</label>
                  <input
                    type="color"
                    value={newAnnBg}
                    onChange={(e) => setNewAnnBg(e.target.value)}
                    className="w-full h-8 rounded border border-gray-300 cursor-pointer"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-bold text-gray-600 dark:text-gray-400 mb-1">لون النص:</label>
                  <input
                    type="color"
                    value={newAnnTextCol}
                    onChange={(e) => setNewAnnTextCol(e.target.value)}
                    className="w-full h-8 rounded border border-gray-300 cursor-pointer"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-bold text-gray-600 dark:text-gray-400 mb-1">لون الإطار:</label>
                  <input
                    type="color"
                    value={newAnnBorderCol}
                    onChange={(e) => setNewAnnBorderCol(e.target.value)}
                    className="w-full h-8 rounded border border-gray-300 cursor-pointer"
                  />
                </div>
                <div>
                  <button
                    type="button"
                    onClick={handleAddAnnotation}
                    className="w-full py-1.5 bg-brand-600 hover:bg-brand-700 text-white rounded-lg text-xs font-bold shadow-xs transition-colors flex items-center justify-center gap-1"
                  >
                    <Plus size={14} />
                    <span>إضافة</span>
                  </button>
                </div>
              </div>

              {/* List of active custom annotations */}
              {customAnnotations.length > 0 && (
                <div className="flex flex-wrap gap-2 pt-1 border-t border-gray-200 dark:border-slate-700">
                  {customAnnotations.map(ann => (
                    <div
                      key={ann.id}
                      className="inline-flex items-center gap-2 px-2.5 py-1 rounded-lg border text-xs bg-white dark:bg-slate-800"
                      style={{ borderColor: ann.borderColor }}
                    >
                      <span className="font-bold" style={{ color: ann.textColor }}>{ann.text}</span>
                      <span className="text-[10px] text-gray-400">({ann.shape})</span>
                      <button
                        type="button"
                        onClick={() => handleDeleteAnnotation(ann.id)}
                        className="text-red-500 hover:text-red-700"
                        title="حذف التسمية"
                      >
                        <X size={12} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

          </div>
        )}

      </div>

      {/* ─── OFFICIAL REPORT SHEET CONTAINER (A4 LANDSCAPE) ─── */}
      <div className={
        isReportFullscreen
          ? "fixed inset-0 z-[99999] bg-slate-950/95 backdrop-blur-md overflow-y-auto overflow-x-auto p-6 flex flex-col items-center"
          : "overflow-x-auto pb-6 flex justify-center"
      }>
        {isReportFullscreen && (
          <div className="no-print w-[1080px] max-w-full flex items-center justify-between mb-4 bg-slate-900/95 border border-slate-700 px-4 py-2.5 rounded-xl text-white select-none shadow-2xl sticky top-0 z-50" style={{ direction: 'rtl' }}>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setIsReportFullscreen(false)}
                className="flex items-center gap-1.5 bg-red-600 hover:bg-red-700 text-white px-3 py-1.5 rounded-lg text-xs font-bold transition-colors shadow-sm"
              >
                <Minimize2 size={14} />
                <span>إغلاق ملء الشاشة (Esc)</span>
              </button>
              <span className="text-xs font-bold text-gray-300">
                معاينة التقرير المخصص بملء الشاشة الكامل
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleExportPdf}
                disabled={isExportingPdf}
                className="flex items-center gap-1.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white px-3 py-1.5 rounded-lg text-xs font-bold transition-colors shadow-sm"
              >
                <FileDown size={14} />
                <span>{isExportingPdf ? 'جارِ التحميل...' : 'تصدير PDF'}</span>
              </button>
              <button
                type="button"
                onClick={handleExportPng}
                disabled={isExportingPng}
                className="flex items-center gap-1.5 bg-slate-700 hover:bg-slate-800 disabled:opacity-50 text-white px-3 py-1.5 rounded-lg text-xs font-bold transition-colors shadow-sm"
              >
                <Download size={14} />
                <span>{isExportingPng ? 'جارِ التحميل...' : 'تصدير PNG'}</span>
              </button>
              <SaveToReportButton
                onGetCurrentPdfBlob={getCurrentPdfBlob}
                coverNodeRef={coverPageRef}
                currentBirdLabel={displayTransmitterLabel || selectedPttId || 'Bird'}
                currentBirdId={selectedPttId ?? ''}
                currentBirdRing={customMetadata.birdRing || 'NA'}
                currentRegion={currentRegionValue}
                currentLocation={currentLocationValue}
                onBeforeExport={handleBeforeExport}
              />
              <button
                type="button"
                onClick={() => setIsCoverPreviewOpen(true)}
                className="flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-700 text-white px-3 py-1.5 rounded-lg text-xs font-bold transition-colors shadow-sm"
                title={reportLanguage === 'ar' ? 'معاينة غلاف التقرير وتعديل الملاحظات' : 'Preview Cover Page & Edit Notes'}
              >
                <BookOpen size={14} />
                <span>{reportLanguage === 'ar' ? 'غلاف وملاحظات' : 'Cover & Notes'}</span>
              </button>
            </div>
          </div>
        )}

        <div 
          id="custom-map-production-print-area"
          ref={reportContainerRef}
          data-exporting={isExportingPdf || isExportingPng ? 'true' : undefined}
          className="trk-page bg-white text-gray-900 w-[1122px] min-w-[1122px] max-w-[1122px] h-[885px] min-h-[885px] max-h-[885px] p-[28px_36px_18px] shadow-2xl rounded-sm border border-gray-300 relative select-none box-border overflow-hidden"
          dir={reportLanguage === 'ar' ? 'rtl' : 'ltr'}
          style={{
            direction: reportLanguage === 'ar' ? 'rtl' : 'ltr',
            fontFamily: "'IBM Plex Sans Arabic', 'Segoe UI', Tahoma, sans-serif",
            letterSpacing: 'normal'
          }}
        >

          {/* 1. REPORT HEADER (Pixel-faithful to reference design) */}
          {sectionVisibility.headerLogos && (
            <header className="trk-header relative" style={{ direction: 'rtl', zIndex: 2000 }}>
            
            {/* Agency Info: Emblem + Rule + Names (On Right in RTL) */}
            <div className="trk-header__agency relative">
              {/* Emblem Logo */}
              <div 
                className={`logo-clickable-container flex items-center justify-center relative group transition-all select-none ${
                  activeResizingLogo === 'right' 
                    ? 'ring-2 ring-brand-500 rounded p-1 bg-brand-50/20' 
                    : 'hover:ring-1 hover:ring-brand-300 rounded p-0.5'
                }`}
                style={{ position: 'relative', zIndex: activeResizingLogo === 'right' ? 3000 : 20 }}
              >
                <img 
                  src={logoRightUrl === '/qatar-emblem.png' ? '/external-reserves-office-logo.png' : logoRightUrl} 
                  alt="مكتب محميات الدولة الخارجية - شعار الدولة" 
                  className="object-contain cursor-pointer transition-all"
                  style={{
                    height: `${logoRightHeight}px`,
                    maxWidth: `${logoRightWidth}px`,
                    width: 'auto',
                    display: 'block'
                  }}
                  onClick={() => setActiveResizingLogo(activeResizingLogo === 'right' ? null : 'right')}
                  title="انقر على الشعار لتكبيره أو تصغيره وتعديل أبعاده"
                  onError={(e) => {
                    const target = e.target as HTMLImageElement;
                    if (!target.src.includes('external-reserves-office-logo.png')) {
                      target.src = '/external-reserves-office-logo.png';
                    }
                  }}
                />

                {/* Hover Quick Edit Badge */}
                <div className="no-export-snapshot no-print no-export absolute -bottom-2 right-0 opacity-0 group-hover:opacity-100 transition-opacity bg-black/85 backdrop-blur-xs text-white text-[10px] px-2 py-0.5 rounded-full flex items-center gap-1.5 shadow-lg z-20">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setActiveResizingLogo(activeResizingLogo === 'right' ? null : 'right');
                    }}
                    className="hover:text-amber-300 flex items-center gap-0.5 font-bold"
                    title="تعديل الأبعاد وتكبير أو تصغير الحجم"
                  >
                    <Maximize2 size={10} />
                    <span>تعديل الحجم ({logoRightHeight}px)</span>
                  </button>
                  <span className="text-gray-500">•</span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      logoRightInputRef.current?.click();
                    }}
                    className="hover:underline flex items-center gap-0.5 text-sky-300"
                    title="رفع شعار جديد (PNG أو SVG)"
                  >
                    <Upload size={10} />
                    <span>استبدال</span>
                  </button>
                  {logoRightUrl !== '/external-reserves-office-logo.png' && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setLogoRightUrl('/external-reserves-office-logo.png');
                      }}
                      className="hover:text-amber-300 font-bold mr-0.5"
                      title="استعادة الشعار الافتراضي"
                    >
                      ↺
                    </button>
                  )}
                </div>

                {/* Floating Dimension Controller Popover */}
                {activeResizingLogo === 'right' && (
                  <div 
                    className="logo-control-popover no-export-snapshot no-print no-export absolute top-full right-0 mt-2 bg-white dark:bg-slate-900 border border-brand-300 dark:border-brand-700 p-3 rounded-xl shadow-2xl w-64 text-right space-y-2.5 animate-in fade-in slide-in-from-top-2"
                    style={{ direction: 'rtl', zIndex: 9999, position: 'absolute' }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="flex items-center justify-between border-b border-gray-100 dark:border-slate-800 pb-1.5">
                      <span className="text-xs font-bold text-gray-900 dark:text-white flex items-center gap-1">
                        <Maximize2 size={13} className="text-brand-500" />
                        <span>تعديل حجم الشعار الأيمن</span>
                      </span>
                      <button
                        type="button"
                        onClick={() => setActiveResizingLogo(null)}
                        className="p-1 text-gray-400 hover:text-gray-700 dark:hover:text-white rounded-md"
                        title="إغلاق"
                      >
                        <X size={13} />
                      </button>
                    </div>

                    <div className="flex items-center justify-between gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          setLogoRightHeight(h => Math.max(30, h - 10));
                          setLogoRightWidth(w => Math.max(60, w - 20));
                        }}
                        className="flex-1 py-1 px-2 bg-gray-100 hover:bg-gray-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-gray-800 dark:text-gray-200 rounded text-xs font-bold flex items-center justify-center gap-1"
                      >
                        <Minus size={12} />
                        <span>تصغير</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setLogoRightHeight(h => Math.min(220, h + 10));
                          setLogoRightWidth(w => Math.min(480, w + 20));
                        }}
                        className="flex-1 py-1 px-2 bg-brand-600 hover:bg-brand-700 text-white rounded text-xs font-bold flex items-center justify-center gap-1 shadow-xs"
                      >
                        <Plus size={12} />
                        <span>تكبير</span>
                      </button>
                    </div>

                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[11px] font-semibold text-gray-700 dark:text-gray-300">
                        <span>الارتفاع:</span>
                        <span className="font-mono font-bold text-brand-600">{logoRightHeight} px</span>
                      </div>
                      <input
                        type="range"
                        min={30}
                        max={200}
                        step={5}
                        value={logoRightHeight}
                        onChange={(e) => setLogoRightHeight(Number(e.target.value))}
                        className="w-full accent-brand-600 cursor-pointer h-1.5"
                      />
                    </div>

                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[11px] font-semibold text-gray-700 dark:text-gray-300">
                        <span>العرض الأقصى:</span>
                        <span className="font-mono font-bold text-brand-600">{logoRightWidth} px</span>
                      </div>
                      <input
                        type="range"
                        min={60}
                        max={450}
                        step={10}
                        value={logoRightWidth}
                        onChange={(e) => setLogoRightWidth(Number(e.target.value))}
                        className="w-full accent-brand-600 cursor-pointer h-1.5"
                      />
                    </div>

                    <div className="flex items-center justify-between gap-1 pt-1 border-t border-gray-100 dark:border-slate-800">
                      <span className="text-[10px] text-gray-500">حجم سريع:</span>
                      <div className="flex gap-1">
                        <button
                          type="button"
                          onClick={() => { setLogoRightHeight(50); setLogoRightWidth(200); }}
                          className="px-1.5 py-0.5 text-[10px] bg-gray-100 hover:bg-gray-200 dark:bg-slate-800 rounded font-bold"
                        >
                          صغير
                        </button>
                        <button
                          type="button"
                          onClick={() => { setLogoRightHeight(64); setLogoRightWidth(280); }}
                          className="px-1.5 py-0.5 text-[10px] bg-gray-100 hover:bg-gray-200 dark:bg-slate-800 rounded font-bold"
                        >
                          افتراضي
                        </button>
                        <button
                          type="button"
                          onClick={() => { setLogoRightHeight(85); setLogoRightWidth(320); }}
                          className="px-1.5 py-0.5 text-[10px] bg-gray-100 hover:bg-gray-200 dark:bg-slate-800 rounded font-bold"
                        >
                          كبير
                        </button>
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-1.5 pt-1.5 border-t border-gray-100 dark:border-slate-800 text-[11px]">
                      <button
                        type="button"
                        onClick={() => logoRightInputRef.current?.click()}
                        className="text-sky-600 dark:text-sky-400 hover:underline font-bold flex items-center gap-1"
                      >
                        <Upload size={11} />
                        <span>استبدال الصورة</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => { setLogoRightHeight(64); setLogoRightWidth(280); }}
                        className="text-gray-500 hover:text-gray-800 dark:hover:text-white flex items-center gap-0.5"
                      >
                        <RotateCcw size={11} />
                        <span>الافتراضي</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>


            </div>

            {/* Center Logo (On Left in RTL) */}
            <div 
              className={`logo-clickable-container flex items-center justify-start relative group transition-all select-none ${
                activeResizingLogo === 'left' 
                  ? 'ring-2 ring-brand-500 rounded p-1 bg-brand-50/20' 
                  : 'hover:ring-1 hover:ring-brand-300 rounded p-0.5'
              }`}
              style={{ position: 'relative', zIndex: activeResizingLogo === 'left' ? 3000 : 20 }}
            >
              <img 
                src={logoLeftUrl} 
                alt="المركز القطري لتكاثر الحبارى والصقور" 
                className="trk-header__center object-contain cursor-pointer transition-all"
                style={{
                  height: `${logoLeftHeight}px`,
                  maxWidth: `${logoLeftWidth}px`,
                  width: 'auto',
                  display: 'block'
                }}
                onClick={() => setActiveResizingLogo(activeResizingLogo === 'left' ? null : 'left')}
                title="انقر على الشعار لتكبيره أو تصغيره وتعديل أبعاده"
                onError={(e) => {
                  (e.target as HTMLElement).style.display = 'none';
                }}
              />

              {/* Hover Quick Edit Badge */}
              <div className="no-export-snapshot no-print no-export absolute -bottom-2 left-0 opacity-0 group-hover:opacity-100 transition-opacity bg-black/85 backdrop-blur-xs text-white text-[10px] px-2 py-0.5 rounded-full flex items-center gap-1.5 shadow-lg z-20">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setActiveResizingLogo(activeResizingLogo === 'left' ? null : 'left');
                  }}
                  className="hover:text-amber-300 flex items-center gap-0.5 font-bold"
                  title="تعديل الأبعاد وتكبير أو تصغير الحجم"
                >
                  <Maximize2 size={10} />
                  <span>تعديل الحجم ({logoLeftHeight}px)</span>
                </button>
                <span className="text-gray-500">•</span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    logoLeftInputRef.current?.click();
                  }}
                  className="hover:underline flex items-center gap-0.5 text-sky-300"
                  title="رفع شعار جديد (PNG أو SVG)"
                >
                  <Upload size={10} />
                  <span>استبدال</span>
                </button>
                {logoLeftUrl !== '/qatar-houbara-center-logo.png' && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setLogoLeftUrl('/qatar-houbara-center-logo.png');
                    }}
                    className="hover:text-amber-300 font-bold ml-0.5"
                    title="استعادة الشعار الافتراضي"
                  >
                    ↺
                  </button>
                )}
              </div>

              {/* Floating Dimension Controller Popover */}
              {activeResizingLogo === 'left' && (
                <div 
                  className="logo-control-popover no-export-snapshot no-print no-export absolute top-full left-0 mt-2 bg-white dark:bg-slate-900 border border-brand-300 dark:border-brand-700 p-3 rounded-xl shadow-2xl w-64 text-right space-y-2.5 animate-in fade-in slide-in-from-top-2"
                  style={{ direction: 'rtl', zIndex: 9999, position: 'absolute' }}
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="flex items-center justify-between border-b border-gray-100 dark:border-slate-800 pb-1.5">
                    <span className="text-xs font-bold text-gray-900 dark:text-white flex items-center gap-1">
                      <Maximize2 size={13} className="text-brand-500" />
                      <span>تعديل حجم الشعار الأيسر</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => setActiveResizingLogo(null)}
                      className="p-1 text-gray-400 hover:text-gray-700 dark:hover:text-white rounded-md"
                      title="إغلاق"
                    >
                      <X size={13} />
                    </button>
                  </div>

                  <div className="flex items-center justify-between gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        setLogoLeftHeight(h => Math.max(30, h - 10));
                        setLogoLeftWidth(w => Math.max(60, w - 20));
                      }}
                      className="flex-1 py-1 px-2 bg-gray-100 hover:bg-gray-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-gray-800 dark:text-gray-200 rounded text-xs font-bold flex items-center justify-center gap-1"
                    >
                      <Minus size={12} />
                      <span>تصغير</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setLogoLeftHeight(h => Math.min(220, h + 10));
                        setLogoLeftWidth(w => Math.min(480, w + 20));
                      }}
                      className="flex-1 py-1 px-2 bg-brand-600 hover:bg-brand-700 text-white rounded text-xs font-bold flex items-center justify-center gap-1 shadow-xs"
                    >
                      <Plus size={12} />
                      <span>تكبير</span>
                    </button>
                  </div>

                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[11px] font-semibold text-gray-700 dark:text-gray-300">
                      <span>الارتفاع:</span>
                      <span className="font-mono font-bold text-brand-600">{logoLeftHeight} px</span>
                    </div>
                    <input
                      type="range"
                      min={30}
                      max={200}
                      step={5}
                      value={logoLeftHeight}
                      onChange={(e) => setLogoLeftHeight(Number(e.target.value))}
                      className="w-full accent-brand-600 cursor-pointer h-1.5"
                    />
                  </div>

                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[11px] font-semibold text-gray-700 dark:text-gray-300">
                      <span>العرض الأقصى:</span>
                      <span className="font-mono font-bold text-brand-600">{logoLeftWidth} px</span>
                    </div>
                    <input
                      type="range"
                      min={60}
                      max={450}
                      step={10}
                      value={logoLeftWidth}
                      onChange={(e) => setLogoLeftWidth(Number(e.target.value))}
                      className="w-full accent-brand-600 cursor-pointer h-1.5"
                    />
                  </div>

                  <div className="flex items-center justify-between gap-1 pt-1 border-t border-gray-100 dark:border-slate-800">
                    <span className="text-[10px] text-gray-500">حجم سريع:</span>
                    <div className="flex gap-1">
                      <button
                        type="button"
                        onClick={() => { setLogoLeftHeight(50); setLogoLeftWidth(160); }}
                        className="px-1.5 py-0.5 text-[10px] bg-gray-100 hover:bg-gray-200 dark:bg-slate-800 rounded font-bold"
                      >
                        صغير
                      </button>
                      <button
                        type="button"
                        onClick={() => { setLogoLeftHeight(78); setLogoLeftWidth(260); }}
                        className="px-1.5 py-0.5 text-[10px] bg-gray-100 hover:bg-gray-200 dark:bg-slate-800 rounded font-bold"
                      >
                        افتراضي
                      </button>
                      <button
                        type="button"
                        onClick={() => { setLogoLeftHeight(105); setLogoLeftWidth(340); }}
                        className="px-1.5 py-0.5 text-[10px] bg-gray-100 hover:bg-gray-200 dark:bg-slate-800 rounded font-bold"
                      >
                        كبير
                      </button>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-1.5 pt-1.5 border-t border-gray-100 dark:border-slate-800 text-[11px]">
                    <button
                      type="button"
                      onClick={() => logoLeftInputRef.current?.click()}
                      className="text-sky-600 dark:text-sky-400 hover:underline font-bold flex items-center gap-1"
                    >
                      <Upload size={11} />
                      <span>استبدال الصورة</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => { setLogoLeftHeight(78); setLogoLeftWidth(260); }}
                      className="text-gray-500 hover:text-gray-800 dark:hover:text-white flex items-center gap-0.5"
                    >
                      <RotateCcw size={11} />
                      <span>الافتراضي</span>
                    </button>
                  </div>
                </div>
              )}
            </div>

          </header>
          )}

          {/* 2px Solid Maroon Rule */}
          {sectionVisibility.headerLogos && <div className="trk-hr" />}

          {/* Centered Title */}
          {isTableEditing ? (
            <input
              type="text"
              value={customMetadata.reportTitle}
              onChange={(e) => setCustomMetadata({ ...customMetadata, reportTitle: e.target.value })}
              className="w-full text-center text-[28px] font-bold text-gray-900 border border-amber-300 rounded px-2 py-0.5 bg-amber-50/40 mb-2"
            />
          ) : (
            <h1 className="trk-title">
              {T.reportTitle}
            </h1>
          )}

          {/* Subtitle */}
          {sectionVisibility.subtitle && (
            <p className="trk-sub">
              {activePttIds.length > 1 ? (
                <>
                  <span>{reportLanguage === 'ar' ? 'أجهزة التتبع: ' : 'Bird IDs: '}</span>
                  {activePttIds.map((pId, idx) => {
                    const clean = String(pId).replace(/^trans-/, '');
                    const color = MULTI_PTT_COLORS[idx % MULTI_PTT_COLORS.length];
                    return (
                      <React.Fragment key={pId}>
                        {idx > 0 && <span className="text-gray-400">, </span>}
                        <b style={{ color }} className="font-mono">{clean}</b>
                      </React.Fragment>
                    );
                  })}
                </>
              ) : (
                <>{T.transmitterLabel} <b>{reportSubject.display.birdId}</b></>
              )} • {isTableEditing ? (
                <span className="inline-flex items-center gap-1 mx-1">
                  <input
                    type="text"
                    value={customMetadata.regionName}
                    onChange={(e) => setCustomMetadata({ ...customMetadata, regionName: e.target.value })}
                    className="text-xs font-semibold px-2 py-0.5 border border-amber-300 rounded bg-amber-50/50 text-gray-800"
                    placeholder={reportLanguage === 'ar' ? `${autoLocation.regionAr} – ${autoLocation.countryAr}` : `${autoLocation.regionEn} – ${autoLocation.countryEn}`}
                  />
                </span>
              ) : (
                <span>
                  {customMetadata.regionName 
                    ? (() => {
                        const res = resolveRegionBilingual(customMetadata.regionName, customMetadata.regionName);
                        const reg = reportLanguage === 'ar' ? res.regionAr : res.regionEn;
                        const cty = reportLanguage === 'ar' ? autoLocation.countryAr : autoLocation.countryEn;
                        return reportLanguage === 'ar'
                          ? `${T.regionLabel} ${reg} – ${cty}`
                          : `${reg} ${T.regionLabel} – ${cty}`;
                      })()
                    : (reportLanguage === 'ar' 
                        ? `${T.regionLabel} ${autoLocation.regionAr} – ${autoLocation.countryAr}`
                        : `${autoLocation.regionEn} ${T.regionLabel} – ${autoLocation.countryEn}`
                      )
                  }
                </span>
              )} • {T.issueDateLabel} <b dir="ltr">{customMetadata.issueDate}</b>
            </p>
          )}

          {/* 2. MAIN REPORT BODY */}
          <div className="trk-grid" dir={reportLanguage === 'ar' ? 'rtl' : 'ltr'}>

            {/* ─── COLUMN 1 (RIGHT in RTL): SIDE PANEL (440px) ───── */}
            <aside className="trk-side" key={dragResetKey}>
              
              {/* TABLE 1: BIRD DATA (بيانات الطائر) */}
              {sectionVisibility.birdDataCard && (tableMode === 'standard' || tableMode === 'both') && (
                <section id="custom-bird-data-table" className={`trk-card ${isDragEnabled ? 'ring-2 ring-purple-400 ring-offset-1 relative' : ''}`}>
                  {isDragEnabled && (
                    <div className="drag-handle bg-purple-600 text-white text-[10px] font-bold px-2 py-0.5 flex items-center justify-between cursor-move select-none no-print no-export">
                      <span className="flex items-center gap-1"><GripHorizontal size={12} /> اسحب لنقل جدول بيانات الطائر</span>
                      <span>⋮⋮</span>
                    </div>
                  )}

                  <div className="trk-card__head flex items-center justify-between">
                    <span>{T.birdData}</span>
                    {isTableEditing && (
                      <span className="text-[10px] bg-white/20 px-2 py-0.5 rounded text-white font-normal">
                        تعديل مباشر
                      </span>
                    )}
                  </div>

                  {activePttIds.length > 1 && (
                    <div className="trk-row bg-gray-50/90 font-bold text-[10.5px] border-b border-gray-200">
                      <span className="k text-gray-600 font-bold" style={{ flex: '1 1 26%', width: '26%', padding: '0 8px' }}>
                        {reportLanguage === 'ar' ? 'البيان' : 'Field'}
                      </span>
                      {activePttIds.map((pttId, idx) => {
                        const color = MULTI_PTT_COLORS[idx % MULTI_PTT_COLORS.length];
                        const cleanId = String(pttId).replace(/^trans-/, '');
                        return (
                          <span key={pttId} className="v flex items-center justify-center py-1 px-1" style={{ flex: '1 1 0', width: 'auto' }}>
                            <span className="px-2 py-0.5 rounded-full text-white text-[10px] font-mono font-bold shadow-2xs" style={{ background: color }}>
                              PTT {cleanId}
                            </span>
                          </span>
                        );
                      })}
                    </div>
                  )}

                  {activePttIds.length <= 1 && (
                    <div className="trk-row">
                      <span className="k">{T.txId}</span>
                      <span className="v">
                        {isTableEditing ? (
                          <input
                            type="text"
                            value={reportSubject.display.transmitterId}
                            onChange={(e) => {
                              setReportSubject(prev => ({
                                ...prev,
                                display: { ...prev.display, transmitterId: e.target.value }
                              }));
                            }}
                            className="w-full text-center font-bold text-[#7a1c32] text-[15px] border border-amber-300 rounded px-1.5 py-0.5 bg-amber-50/50"
                          />
                        ) : (
                          <b className="maroon">
                            {reportSubject.display.transmitterId}
                          </b>
                        )}
                      </span>
                    </div>
                  )}

                  {sectionVisibility.frequencyRow && (
                    <div className="trk-row">
                      <span className="k" style={activePttIds.length > 1 ? { flex: '1 1 26%', width: '26%', padding: '0 8px', fontSize: '11px' } : {}}>{T.frequency}</span>
                      <span className="v" style={activePttIds.length > 1 ? { flex: '1 1 0', width: 'auto', padding: '0 4px', fontSize: '11px' } : {}}>
                        {isTableEditing ? (
                          <input
                            type="text"
                            value={customMetadata.frequency !== undefined && customMetadata.frequency !== '' ? customMetadata.frequency : (autoFrequency || '')}
                            onChange={(e) => setCustomMetadata(prev => ({ ...prev, frequency: e.target.value }))}
                            placeholder={autoFrequency || 'NA'}
                            className="w-full text-center font-bold text-gray-800 text-[13px] border border-amber-300 rounded px-1.5 py-0.5 bg-amber-50/50"
                          />
                        ) : (
                          <span className="font-mono font-bold text-gray-800 text-[13px]">
                            {customMetadata.frequency || autoFrequency || 'NA'}
                          </span>
                        )}
                      </span>
                      {activePttIds.slice(1).map(pId => {
                        const cleanId = String(pId).replace(/^trans-/, '');
                        const tx = transmitters.find(t => String(t.platform_id) === cleanId || String(t.id) === cleanId || String(t.platform_id) === pId);
                        return (
                          <span key={pId} className="v" style={{ flex: '1 1 0', width: 'auto', padding: '0 4px', fontSize: '11px' }}>
                            <span className="font-mono font-bold text-gray-800 text-[11px]">{tx?.frequency || 'NA'}</span>
                          </span>
                        );
                      })}
                    </div>
                  )}

                  <div className="trk-row">
                    <span className="k" style={activePttIds.length > 1 ? { flex: '1 1 26%', width: '26%', padding: '0 8px', fontSize: '11px' } : {}}>{T.ringId}</span>
                    <span className="v" style={activePttIds.length > 1 ? { flex: '1 1 0', width: 'auto', padding: '0 4px', fontSize: '11px' } : {}}>
                      {isTableEditing ? (
                        <input
                          type="text"
                          value={reportSubject.display.ringNumber}
                          onChange={(e) => {
                            setReportSubject(prev => ({
                              ...prev,
                              display: { ...prev.display, ringNumber: e.target.value }
                            }));
                            setCustomMetadata(prev => ({ ...prev, birdRing: e.target.value }));
                          }}
                          className="w-full text-center font-bold text-gray-800 text-[13px] border border-amber-300 rounded px-1.5 py-0.5 bg-amber-50/50"
                        />
                      ) : (
                        <span className="pill pill--grey hb-chip" style={activePttIds.length > 1 ? { padding: '0 8px', height: '22px', fontSize: '10px' } : {}}>{translateValue(reportSubject.display.ringNumber || 'NA')}</span>
                      )}
                    </span>
                    {activePttIds.slice(1).map(pId => {
                      const info = getPttBirdInfo(pId);
                      return (
                        <span key={pId} className="v" style={{ flex: '1 1 0', width: 'auto', padding: '0 4px', fontSize: '11px' }}>
                          <span className="pill pill--grey hb-chip" style={{ padding: '0 8px', height: '22px', fontSize: '10px' }}>{translateValue(info.ringNumber || 'NA')}</span>
                        </span>
                      );
                    })}
                  </div>

                  <div className="trk-row">
                    <span className="k" style={activePttIds.length > 1 ? { flex: '1 1 26%', width: '26%', padding: '0 8px', fontSize: '11px' } : {}}>{T.species}</span>
                    <span className="v" style={activePttIds.length > 1 ? { flex: '1 1 0', width: 'auto', padding: '0 4px', fontSize: '10px', lineHeight: '1.2' } : {}}>
                      {isTableEditing ? (
                        <input
                          type="text"
                          value={customMetadata.species}
                          onChange={(e) => setCustomMetadata({ ...customMetadata, species: e.target.value })}
                          className="w-full text-center font-bold text-gray-800 text-[14px] border border-amber-300 rounded px-1.5 py-0.5 bg-amber-50/50"
                        />
                      ) : (
                        <span className={activePttIds.length > 1 ? "leading-tight font-medium text-[10px]" : ""}>{translateValue(customMetadata.species || 'وحش')}</span>
                      )}
                    </span>
                    {activePttIds.slice(1).map(pId => {
                      const info = getPttBirdInfo(pId);
                      return (
                        <span key={pId} className="v" style={{ flex: '1 1 0', width: 'auto', padding: '0 4px', fontSize: '10px', lineHeight: '1.2' }}>
                          <span className="leading-tight font-medium text-[10px]">{translateValue(info.species || 'وحش')}</span>
                        </span>
                      );
                    })}
                  </div>

                  <div className="trk-row">
                    <span className="k" style={activePttIds.length > 1 ? { flex: '1 1 26%', width: '26%', padding: '0 8px', fontSize: '11px' } : {}}>{T.gender}</span>
                    <span className="v" style={activePttIds.length > 1 ? { flex: '1 1 0', width: 'auto', padding: '0 4px', fontSize: '11px' } : {}}>
                      {isTableEditing ? (
                        <select
                          value={customMetadata.gender}
                          onChange={(e) => setCustomMetadata({ ...customMetadata, gender: e.target.value })}
                          className="w-full text-center font-bold text-gray-800 text-[14px] border border-amber-300 rounded px-1.5 py-0.5 bg-amber-50/50"
                        >
                          <option value="ذكر">ذكر</option>
                          <option value="أنثى">أنثى</option>
                          <option value="غير محدد">غير محدد</option>
                        </select>
                      ) : (
                        <span className={activePttIds.length > 1 ? "text-[10.5px]" : ""}>{translateValue(customMetadata.gender || 'ذكر')}</span>
                      )}
                    </span>
                    {activePttIds.slice(1).map(pId => {
                      const info = getPttBirdInfo(pId);
                      return (
                        <span key={pId} className="v" style={{ flex: '1 1 0', width: 'auto', padding: '0 4px', fontSize: '11px' }}>
                          <span className="text-[10.5px]">{translateValue(info.gender || 'ذكر')}</span>
                        </span>
                      );
                    })}
                  </div>

                  <div className="trk-row">
                    <span className="k" style={activePttIds.length > 1 ? { flex: '1 1 26%', width: '26%', padding: '0 8px', fontSize: '11px' } : {}}>{T.status}</span>
                    <span className="v flex items-center justify-center" style={activePttIds.length > 1 ? { flex: '1 1 0', width: 'auto', padding: '0 2px' } : {}}>
                      {activePttIds.length > 1 ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                          {reportLanguage === 'ar' ? 'حي' : 'Alive'}
                        </span>
                      ) : (
                        <BirdStatusChip
                          status={reportSubject.status.value}
                          isEditable={reportSubject.status.editable}
                          onUpdateStatus={(newStatus) => handleUpdateBirdStatusInDb(newStatus)}
                          isEditMode={isTableEditing}
                          language={reportLanguage}
                        />
                      )}
                    </span>
                    {activePttIds.slice(1).map(pId => {
                      const info = getPttBirdInfo(pId);
                      return (
                        <span key={pId} className="v flex items-center justify-center" style={{ flex: '1 1 0', width: 'auto', padding: '0 2px' }}>
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                            {reportLanguage === 'ar' ? 'حي' : 'Alive'}
                          </span>
                        </span>
                      );
                    })}
                  </div>
                </section>
              )}

              {/* TABLE 2: MOVEMENT & COORDINATES COMPARISON TABLE */}
              {sectionVisibility.coordinatesCard && (tableMode === 'standard' || tableMode === 'both') && (
                <section id="custom-table2-coordinates" className={`trk-card trk-card--table ${isDragEnabled ? 'ring-2 ring-purple-400 ring-offset-1 relative' : ''}`}>
                  {isDragEnabled && (
                    <div className="drag-handle bg-purple-600 text-white text-[10px] font-bold px-2 py-0.5 flex items-center justify-between cursor-move select-none no-print no-export">
                      <span className="flex items-center gap-1"><GripHorizontal size={12} /> {reportLanguage === 'ar' ? 'اسحب لنقل جدول مقارنة الإحداثيات' : 'Drag to move coordinates table'}</span>
                      <span>⋮⋮</span>
                    </div>
                  )}

                  {activePttIds.length > 1 ? (
                    <div className="w-full">
                      {/* Dual Headers: Release (Maroon) and Latest (Green) */}
                      <div className="grid grid-cols-12 text-white font-bold text-[10.5px] text-center" style={{ minHeight: '32px' }}>
                        <div className="col-span-2 bg-[#334155] flex items-center justify-center py-1">
                          {reportLanguage === 'ar' ? 'الجهاز' : 'PTT'}
                        </div>
                        <div className="col-span-5 bg-[#7a1c32] flex items-center justify-center py-1 border-x border-white/20">
                          {T.installHead}
                        </div>
                        <div className="col-span-5 bg-[#128a5b] flex items-center justify-center py-1">
                          {T.lastHead}
                        </div>
                      </div>

                      {/* Sub-header */}
                      <div className="grid grid-cols-12 bg-gray-100 text-[9px] font-bold text-gray-600 text-center border-b border-gray-200">
                        <div className="col-span-2 py-0.5 border-r border-gray-200">{reportLanguage === 'ar' ? 'الرقم' : 'ID'}</div>
                        <div className="col-span-2 py-0.5 border-r border-gray-200">{T.dateHeader}</div>
                        <div className="col-span-3 py-0.5 border-r border-gray-200">{reportLanguage === 'ar' ? 'الإحداثيات' : 'Coordinates'}</div>
                        <div className="col-span-2 py-0.5 border-r border-gray-200">{T.dateHeader}</div>
                        <div className="col-span-3 py-0.5">{reportLanguage === 'ar' ? 'الإحداثيات' : 'Coordinates'}</div>
                      </div>

                      {/* Rows for each active PTT */}
                      <div className="divide-y divide-gray-100">
                        {activePttIds.map((pId, idx) => {
                          const info = getPttBirdInfo(pId);
                          const color = MULTI_PTT_COLORS[idx % MULTI_PTT_COLORS.length];
                          const cleanId = String(pId).replace(/^trans-/, '');
                          const relLatStr = formatCoordinateForTable(info.releaseLat, true, coordFormat);
                          const relLonStr = formatCoordinateForTable(info.releaseLon, false, coordFormat);
                          const lastLatStr = formatCoordinateForTable(info.lastLat, true, coordFormat);
                          const lastLonStr = formatCoordinateForTable(info.lastLon, false, coordFormat);

                          return (
                            <div key={pId} className="grid grid-cols-12 items-center text-[9.5px] text-center hover:bg-gray-50/50 py-1 px-0.5">
                              <div className="col-span-2 flex items-center justify-center">
                                <span className="font-mono font-bold text-white px-1.5 py-0.5 rounded text-[9px] shadow-2xs" style={{ background: color }}>
                                  {cleanId}
                                </span>
                              </div>
                              <div className="col-span-2 font-mono text-[9px] text-gray-700" dir="ltr">
                                {info.releaseDateStr || '—'}
                              </div>
                              <div className="col-span-3 font-mono text-[9px] text-gray-800 font-semibold px-0.5 leading-tight" dir="ltr">
                                {info.releaseLat !== 0 ? (
                                  <>
                                    <div>{relLatStr}</div>
                                    <div className="text-gray-500">{relLonStr}</div>
                                  </>
                                ) : '—'}
                              </div>
                              <div className="col-span-2 font-mono text-[9px] text-gray-700" dir="ltr">
                                {info.lastDateStr || '—'}
                              </div>
                              <div className="col-span-3 font-mono text-[9px] text-emerald-800 font-semibold px-0.5 leading-tight" dir="ltr">
                                {info.lastLat !== 0 ? (
                                  <>
                                    <div>{lastLatStr}</div>
                                    <div className="text-gray-500">{lastLonStr}</div>
                                  </>
                                ) : '—'}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="trk-twohead">
                        <div className="trk-twohead__install">{T.installHead}</div>
                        <div className="trk-twohead__last">{T.lastHead}</div>
                      </div>
                      <div className="trk-table">
                        <span className="lbl">{T.dateHeader}</span>
                        <span dir="ltr">
                          {isTableEditing ? (
                            <input
                              type="text"
                              value={telemetryData.releasePos.dateStr}
                              onChange={(e) => setTelemetryData({ ...telemetryData, releasePos: { ...telemetryData.releasePos, dateStr: e.target.value } })}
                              className="w-full text-center font-bold text-[12px] border border-amber-300 rounded px-1 py-0.5 bg-amber-50/50"
                            />
                          ) : (
                            telemetryData.releasePos.dateStr
                          )}
                        </span>
                        <span dir="ltr">
                          {isTableEditing ? (
                            <input
                              type="text"
                              value={telemetryData.lastGpsPos.dateStr}
                              onChange={(e) => setTelemetryData({ ...telemetryData, lastGpsPos: { ...telemetryData.lastGpsPos, dateStr: e.target.value } })}
                              className="w-full text-center font-bold text-[12px] border border-amber-300 rounded px-1 py-0.5 bg-amber-50/50"
                            />
                          ) : (
                            telemetryData.lastGpsPos.dateStr
                          )}
                        </span>

                        <span className="lbl">{T.latHeader}</span>
                        <span dir="ltr">
                          {isTableEditing ? (
                            <input
                              type="number"
                              step="0.0001"
                              value={telemetryData.releasePos.lat}
                              onChange={(e) => setTelemetryData({ ...telemetryData, releasePos: { ...telemetryData.releasePos, lat: parseFloat(e.target.value) || 0 } })}
                              className="w-full text-center font-bold text-[12px] border border-amber-300 rounded px-1 py-0.5 bg-amber-50/50"
                            />
                          ) : (
                            metrics.releaseLatTableDMM
                          )}
                        </span>
                        <span dir="ltr">
                          {isTableEditing ? (
                            <input
                              type="number"
                              step="0.0001"
                              value={telemetryData.lastGpsPos.lat}
                              onChange={(e) => setTelemetryData({ ...telemetryData, lastGpsPos: { ...telemetryData.lastGpsPos, lat: parseFloat(e.target.value) || 0 } })}
                              className="w-full text-center font-bold text-[12px] border border-amber-300 rounded px-1 py-0.5 bg-amber-50/50"
                            />
                          ) : (
                            metrics.lastGpsLatTableDMM
                          )}
                        </span>

                        <span className="lbl">{T.lonHeader}</span>
                        <span dir="ltr">
                          {isTableEditing ? (
                            <input
                              type="number"
                              step="0.0001"
                              value={telemetryData.releasePos.lon}
                              onChange={(e) => setTelemetryData({ ...telemetryData, releasePos: { ...telemetryData.releasePos, lon: parseFloat(e.target.value) || 0 } })}
                              className="w-full text-center font-bold text-[12px] border border-amber-300 rounded px-1 py-0.5 bg-amber-50/50"
                            />
                          ) : (
                            metrics.releaseLonTableDMM
                          )}
                        </span>
                        <span dir="ltr">
                          {isTableEditing ? (
                            <input
                              type="number"
                              step="0.0001"
                              value={telemetryData.lastGpsPos.lon}
                              onChange={(e) => setTelemetryData({ ...telemetryData, lastGpsPos: { ...telemetryData.lastGpsPos, lon: parseFloat(e.target.value) || 0 } })}
                              className="w-full text-center font-bold text-[12px] border border-amber-300 rounded px-1 py-0.5 bg-amber-50/50"
                            />
                          ) : (
                            metrics.lastGpsLonTableDMM
                          )}
                        </span>
                      </div>
                    </>
                  )}
                </section>
              )}

              {/* TABLE 3: DETAILED HISTORY TRAJECTORY TABLE */}
              {(tableMode === 'history_list' || tableMode === 'both') && (() => {
                const displayedHistoryRows = activeHistoryPttId === activePttIds[0] || !activeHistoryPttId
                  ? historyRows
                  : (additionalPttData[activeHistoryPttId]?.historyRows ?? []);

                return (
                <div className={`border border-gray-300 rounded-xl overflow-hidden shadow-xs relative bg-white ${isDragEnabled ? 'ring-2 ring-purple-400 ring-offset-1' : ''}`}>
                  {isDragEnabled && (
                    <div className="drag-handle bg-purple-600 text-white text-[10px] font-bold px-2 py-0.5 flex items-center justify-between cursor-move select-none no-print no-export">
                      <span className="flex items-center gap-1"><GripHorizontal size={12} /> اسحب لنقل جدول سجل المسار</span>
                      <span>⋮⋮</span>
                    </div>
                  )}

                  {/* Multi-PTT history tab strip */}
                  {activePttIds.length > 1 && (
                    <div className="flex gap-1.5 p-2 bg-slate-100 dark:bg-slate-800 border-b border-gray-200 dark:border-slate-700 overflow-x-auto">
                      {activePttIds.map((pttId, idx) => {
                        const color = MULTI_PTT_COLORS[idx % MULTI_PTT_COLORS.length];
                        const isActive = activeHistoryPttId === pttId;
                        const cleanId = String(pttId).replace(/^trans-/, '');
                        return (
                          <button key={pttId}
                            type="button"
                            onClick={() => setHistoryTabPttId(pttId)}
                            className={`flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold transition-all whitespace-nowrap ${
                              isActive ? 'text-white shadow-sm' : 'text-gray-600 bg-white dark:bg-slate-700 hover:bg-gray-200 border border-gray-200'
                            }`}
                            style={isActive ? { background: color } : {}}>
                            <span style={isActive ? { width: 6, height: 6, borderRadius: '50%', background: '#fff', display: 'inline-block' } : { width: 8, height: 8, borderRadius: '50%', background: color, display: 'inline-block' }} />
                            PTT {cleanId}
                          </button>
                        );
                      })}
                    </div>
                  )}

                  <div className="w-full bg-[#1e293b] text-white py-1.5 px-3 flex items-center justify-between text-[12px] font-bold">
                    <span className="flex items-center gap-1.5">
                      <History size={14} className="text-amber-400" />
                      <span>سجل مسار وإحداثيات الطائر التاريخي</span>
                    </span>
                    <div className="flex items-center gap-2">
                      <span className="text-[10px] text-gray-300">
                        ({displayedHistoryRows.length} نقاط)
                      </span>
                      {isTableEditing && (
                        <button
                          onClick={handleAddCustomHistoryRow}
                          className="px-2 py-0.5 bg-blue-600 hover:bg-blue-700 text-white rounded text-[10px] font-bold flex items-center gap-1"
                        >
                          <Plus size={11} />
                          <span>إضافة نقطة</span>
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="max-h-[220px] overflow-y-auto">
                    <table id="custom-history-table" className="w-full text-[11px] text-center border-collapse">
                      <thead className="bg-gray-100 text-gray-700 sticky top-0 font-bold border-b border-gray-200">
                        <tr>
                          <th className="py-1 px-1.5 text-center">#</th>
                          <th className="py-1 px-1.5 text-center">التاريخ</th>
                          <th className="py-1 px-1.5 text-center">الوقت</th>
                          <th className="py-1 px-1.5 text-center">خط العرض</th>
                          <th className="py-1 px-1.5 text-center">خط الطول</th>
                          <th className="py-1 px-1.5 text-center">النوع</th>
                          <th className="py-1 px-1.5 text-center">ملاحظات</th>
                          {isTableEditing && <th className="py-1 px-1.5 text-center">إجراء</th>}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {displayedHistoryRows.slice(0, historyRowCount).map((row, idx) => (
                          <tr key={row.id} className={idx % 2 === 0 ? 'bg-white' : 'bg-gray-50/60'}>
                            <td className="py-1 px-1.5 font-mono text-[10px] text-gray-500">{idx + 1}</td>
                            <td className="py-1 px-1.5 font-mono text-[10.5px]">
                              {isTableEditing ? (
                                <input
                                  type="text"
                                  value={row.dateStr}
                                  onChange={(e) => handleUpdateHistoryRow(row.id, 'dateStr', e.target.value)}
                                  className="w-20 text-center border rounded px-0.5 py-0.2 bg-white text-[10px]"
                                />
                              ) : (
                                row.dateStr
                              )}
                            </td>
                            <td className="py-1 px-1.5 font-mono text-[10px] text-gray-600">
                              {isTableEditing ? (
                                <input
                                  type="text"
                                  value={row.timeStr}
                                  onChange={(e) => handleUpdateHistoryRow(row.id, 'timeStr', e.target.value)}
                                  className="w-16 text-center border rounded px-0.5 py-0.2 bg-white text-[10px]"
                                />
                              ) : (
                                row.timeStr
                              )}
                            </td>
                            <td className="py-1 px-1.5 font-mono text-[11px] font-bold text-gray-800">
                              {isTableEditing ? (
                                <input
                                  type="number"
                                  step="0.0001"
                                  value={row.lat}
                                  onChange={(e) => handleUpdateHistoryRow(row.id, 'lat', parseFloat(e.target.value) || 0)}
                                  className="w-16 text-center border rounded px-0.5 py-0.2 bg-white text-[10px]"
                                />
                              ) : (
                                row.lat.toFixed(4)
                              )}
                            </td>
                            <td className="py-1 px-1.5 font-mono text-[11px] font-bold text-gray-800">
                              {isTableEditing ? (
                                <input
                                  type="number"
                                  step="0.0001"
                                  value={row.lon}
                                  onChange={(e) => handleUpdateHistoryRow(row.id, 'lon', parseFloat(e.target.value) || 0)}
                                  className="w-16 text-center border rounded px-0.5 py-0.2 bg-white text-[10px]"
                                />
                              ) : (
                                row.lon.toFixed(4)
                              )}
                            </td>
                            <td className="py-1 px-1.5">
                              <span className={`px-1.5 py-0.2 text-[9px] font-bold rounded-full ${row.type === 'GPS' ? 'bg-emerald-100 text-emerald-800' : 'bg-blue-100 text-blue-800'}`}>
                                {row.type}
                              </span>
                            </td>
                            <td className="py-1 px-1.5 text-[10px] text-gray-600 truncate max-w-[100px]">
                              {isTableEditing ? (
                                <input
                                  type="text"
                                  value={row.notes}
                                  onChange={(e) => handleUpdateHistoryRow(row.id, 'notes', e.target.value)}
                                  className="w-full border rounded px-0.5 py-0.2 bg-white text-[10px]"
                                />
                              ) : (
                                row.notes
                              )}
                            </td>
                            {isTableEditing && (
                              <td className="py-1 px-1 text-center">
                                <button
                                  onClick={() => handleDeleteHistoryRow(row.id)}
                                  className="text-red-500 hover:text-red-700 p-0.5"
                                  title="حذف هذا الصف"
                                >
                                  <Trash2 size={12} />
                                </button>
                              </td>
                            )}
                          </tr>
                        ))}
                        {displayedHistoryRows.length === 0 && (
                          <tr>
                            <td colSpan={isTableEditing ? 8 : 7} className="py-4 text-center text-xs text-gray-400 italic">
                              لا توجد إحداثيات مسجلة. اضغط على زر "تحميل من سجل الجهاز" أعلاه لجلب البيانات.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
                );
              })()}

              {/* KPI METRIC TILES */}
              {sectionVisibility.kpiCards && (
                <div className={`${isDragEnabled ? 'ring-2 ring-purple-400 ring-offset-1 p-1 rounded-xl relative' : ''}`}>
                  {isDragEnabled && (
                    <div className="w-full drag-handle bg-purple-600 text-white text-[10px] font-bold px-2 py-0.5 flex items-center justify-between cursor-move select-none no-print no-export rounded-t-lg mb-1">
                      <span className="flex items-center gap-1"><GripHorizontal size={12} /> اسحب لنقل بطاقات المؤشرات</span>
                      <span>⋮⋮</span>
                    </div>
                  )}

                  {activePttIds.length > 1 ? (
                    <div className="border border-gray-200 dark:border-slate-700 rounded-lg overflow-hidden bg-white shadow-2xs">
                      <div className="bg-[#7a1c32] text-white text-[11px] font-bold px-3 py-1.5 flex items-center justify-between">
                        <span>{reportLanguage === 'ar' ? 'مؤشرات التتبع المقارنة' : 'Comparative Tracking Metrics'}</span>
                        <span className="text-[9.5px] text-white/80">{activePttIds.length} {reportLanguage === 'ar' ? 'أجهزة' : 'Transmitters'}</span>
                      </div>
                      <table className="w-full text-center text-[10px]">
                        <thead>
                          <tr className="bg-gray-100 text-gray-600 font-bold border-b border-gray-200 text-[9.5px]">
                            <th className="py-1 px-1">{reportLanguage === 'ar' ? 'الجهاز' : 'PTT'}</th>
                            <th className="py-1 px-1">{reportLanguage === 'ar' ? 'من الإطلاق' : 'From Release'}</th>
                            <th className="py-1 px-1">{reportLanguage === 'ar' ? 'الاتجاه' : 'Direction'}</th>
                            <th className="py-1 px-1">{reportLanguage === 'ar' ? 'المسافة المقطوعة' : 'Traveled'}</th>
                            <th className="py-1 px-1">{reportLanguage === 'ar' ? 'المدة' : 'Duration'}</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100">
                          {allPttSummaryMetrics.map(m => (
                            <tr key={m.pttId} className="hover:bg-gray-50/50">
                              <td className="py-1.5 px-1 font-bold">
                                <span className="inline-block px-1.5 py-0.5 rounded text-white text-[9px] font-mono shadow-2xs" style={{ background: m.color }}>
                                  {m.cleanId}
                                </span>
                              </td>
                              <td className="py-1.5 px-1 font-bold text-red-600 font-mono" dir="ltr">
                                {m.distFromRelease !== '—' ? `${m.distFromRelease} km` : '—'}
                              </td>
                              <td className="py-1.5 px-1 text-gray-700 text-[9px] font-medium leading-tight">
                                {m.bearingFull}
                              </td>
                              <td className="py-1.5 px-1 font-bold text-blue-600 font-mono" dir="ltr">
                                {m.distTraveled !== '—' ? `${m.distTraveled} km` : '—'}
                              </td>
                              <td className="py-1.5 px-1 font-medium text-gray-700 font-mono">
                                {m.durationDays !== '—' ? `${m.durationDays} ${T.days}` : '—'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <div className="trk-stats">
                      {/* Card 1: Distance from Release (Rightmost in RTL) */}
                      <div className="trk-stat">
                        <div className="val red" dir="ltr">
                          {isTableEditing ? (
                            <div className="flex items-center gap-1">
                              <input
                                type="text"
                                value={customMetadata.statDistFromRelease ?? ''}
                                onChange={(e) => setCustomMetadata({ ...customMetadata, statDistFromRelease: e.target.value })}
                                className="w-16 text-center border border-amber-300 rounded bg-amber-50/50 text-gray-800 font-bold"
                                placeholder={metrics.distFromReleaseKm.toString()}
                              />
                              <span>{distUnit}</span>
                            </div>
                          ) : (
                            <>{!metrics.hasLast ? '—' : (customMetadata.statDistFromRelease ? `${customMetadata.statDistFromRelease} ${distUnit}` : (distUnit === 'mi' ? `${(parseFloat(metrics.distFromReleaseKm) * 0.621371).toFixed(2)} mi` : `${metrics.distFromReleaseKm} km`))}</>
                          )}
                        </div>
                        <div className="lab">
                          {T.distFromRelease}
                        </div>
                      </div>

                      {/* Card 2: Bearing Direction & Degrees */}
                      <div className="trk-stat">
                        <div className="val">
                          {isTableEditing ? (
                            <input
                              type="text"
                              value={customMetadata.statDirection ?? ''}
                              onChange={(e) => setCustomMetadata({ ...customMetadata, statDirection: e.target.value })}
                              className="w-full text-center border border-amber-300 rounded bg-amber-50/50 text-gray-800 font-bold"
                              placeholder={metrics.bearingArabic.text}
                            />
                          ) : (
                            <>{!metrics.hasLast ? '—' : (customMetadata.statDirection ? translateDirection(customMetadata.statDirection, reportLanguage) : metrics.bearingArabic.text)}</>
                          )}
                        </div>
                        <div className="lab">
                          {T.direction} {!metrics.hasLast ? '' : `(${customMetadata.statDirectionDeg || metrics.bearingArabic.degrees}°)`}
                        </div>
                      </div>

                      {/* Card 3: Distance to Camp */}
                      <div className="trk-stat">
                        <div className="val brown" dir="ltr">
                          {isTableEditing ? (
                            <div className="flex items-center gap-1">
                              <input
                                type="text"
                                value={customMetadata.statDistToCamp ?? ''}
                                onChange={(e) => setCustomMetadata({ ...customMetadata, statDistToCamp: e.target.value })}
                                className="w-16 text-center border border-amber-300 rounded bg-amber-50/50 text-gray-800 font-bold"
                                placeholder={metrics.distToCampKm.toString()}
                              />
                              <span>{distUnit}</span>
                            </div>
                          ) : (
                            <>{!metrics.hasLast ? '—' : (customMetadata.statDistToCamp ? `${customMetadata.statDistToCamp} ${distUnit}` : (distUnit === 'mi' ? `${(parseFloat(metrics.distToCampKm) * 0.621371).toFixed(2)} mi` : `${metrics.distToCampKm} km`))}</>
                          )}
                        </div>
                        <div className="lab">
                          {T.distToCamp}
                        </div>
                      </div>

                      {/* Card 4: Distance Traveled (Based on GPS fixes in chosen track customized path date range) */}
                      {sectionVisibility.distTraveledKpi && (
                        <div className="trk-stat">
                          <div className="val blue" dir="ltr">
                            {isTableEditing ? (
                              <div className="flex items-center gap-1">
                                <input
                                  type="text"
                                  value={customMetadata.statDistanceTraveled ?? ''}
                                  onChange={(e) => setCustomMetadata({ ...customMetadata, statDistanceTraveled: e.target.value })}
                                  className="w-16 text-center border border-amber-300 rounded bg-amber-50/50 text-gray-800 font-bold"
                                  placeholder={calculatedDistanceTraveledKm > 0 ? calculatedDistanceTraveledKm.toFixed(2) : '0'}
                                />
                                <span>{distUnit}</span>
                              </div>
                            ) : (
                              <>{customMetadata.statDistanceTraveled ? `${customMetadata.statDistanceTraveled} ${distUnit}` : (calculatedDistanceTraveledKm > 0 ? (distUnit === 'mi' ? `${(calculatedDistanceTraveledKm * 0.621371).toFixed(2)} mi` : `${calculatedDistanceTraveledKm.toFixed(2)} km`) : (reportFixes.length === 0 ? '—' : `0.00 ${distUnit}`))}</>
                            )}
                          </div>
                          <div className="lab">
                            {T.distanceTraveled}
                          </div>
                        </div>
                      )}

                      {/* Card 5: Tracking Duration (Leftmost in RTL) */}
                      <div className="trk-stat">
                        <div className="val" dir={reportLanguage === 'ar' ? 'rtl' : 'ltr'}>
                          {isTableEditing ? (
                            <div className="flex items-center gap-1 justify-center">
                              <input
                                type="text"
                                value={customMetadata.statDuration ?? ''}
                                onChange={(e) => setCustomMetadata({ ...customMetadata, statDuration: e.target.value })}
                                className="w-12 text-center border border-amber-300 rounded bg-amber-50/50 text-gray-800 font-bold"
                                placeholder={metrics.durationDays.toString()}
                              />
                              <span>{T.days}</span>
                            </div>
                          ) : (
                            <span>{!metrics.hasLast || metrics.durationDays <= 0 ? '—' : `${customMetadata.statDuration || metrics.durationDays} ${T.days}`}</span>
                          )}
                        </div>
                        <div className="lab">
                          {T.followUp}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* 7-Day Min/Max Temperature Chart */}
              {sectionVisibility.tempChart && (
                <SevenDayTempChart
                  lat={metrics.hasLast ? metrics.lLat : (metrics.hasRelease ? metrics.rLat : NaN)}
                  lon={metrics.hasLast ? metrics.lLon : (metrics.hasRelease ? metrics.rLon : NaN)}
                  language={reportLanguage}
                  regionName={detectedRegionName}
                  customTitle={customMetadata.tempChartTitle || undefined}
                  onTitleChange={(newTitle) => setCustomMetadata(prev => ({ ...prev, tempChartTitle: newTitle }))}
                  isEditing={isTableEditing}
                />
              )}

            </aside>

            {/* ─── COLUMN 2 (LEFT in RTL): MAP WINDOW & LEGEND (1fr) ───── */}
            <div className="flex flex-col space-y-2.5 flex-1 min-h-0" style={{ direction: 'ltr', minWidth: 0 }}>
              
              {/* Map Viewport Frame */}
              <div 
                ref={mapViewportRef}
                className="trk-map relative border border-[#d9dbe1] rounded-[10px] overflow-hidden bg-[#ece8de] shadow-xs flex items-center justify-center flex-1 min-h-0"
                style={{
                  direction: 'ltr',
                  textAlign: 'left',
                  minHeight: 0,
                  flex: '1 1 0%',
                  ...(iconScaleVars(mapElements.iconScale ?? DEFAULT_ICON_SCALE) as any),
                  ...(labelScaleVars(mapElements.labelScale ?? DEFAULT_LABEL_SCALE) as any)
                }}
              >
                
                {/* 1. SCREENED PHOTO FROM LIVE TRACK OR UPLOADED QGIS MAP */}
                {mapDisplayMode === 'snapshot' && mapSnapshotUrl ? (
                  <div className="rpt-snapshot relative w-full h-full overflow-hidden bg-[#ece8de] flex items-center justify-center group">
                    <img 
                      src={mapSnapshotUrl} 
                      alt="خريطة التقرير (QGIS أو لقطة مباشرة)" 
                      className="w-full h-full select-none"
                      style={{ 
                        display: 'block', 
                        width: '100%', 
                        height: '100%',
                        objectFit: mapImageFit 
                      }}
                    />
                    {/* Floating Controls for Uploaded/Captured Map (Excluded during PDF/PNG export) */}
                    <div className="rpt-toolbar no-export-snapshot no-print no-export absolute top-2 right-2 flex items-center gap-1.5 bg-black/80 backdrop-blur-sm text-white px-2.5 py-1 rounded-lg text-xs shadow-lg opacity-85 hover:opacity-100 transition-opacity z-[1000]">
                      <span className="text-[10px] text-sky-400 font-bold pl-1 border-l border-white/20">خريطة QGIS / صورة</span>
                      <button
                        type="button"
                        onClick={() => mapImageInputRef.current?.click()}
                        className="hover:text-sky-300 flex items-center gap-1 px-1.5 py-0.5 rounded bg-white/10 hover:bg-white/20 text-[11px]"
                        title="استبدال بصورة خريطة QGIS أخرى"
                      >
                        <Upload size={11} />
                        <span>استبدال</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setMapImageFit(prev => prev === 'cover' ? 'contain' : 'cover')}
                        className="hover:text-sky-300 px-1.5 py-0.5 rounded bg-white/10 hover:bg-white/20 text-[11px] font-mono"
                        title="تبديل وضع ملاءمة العرض: Fill (تغطية) / Letterbox (احتواء)"
                      >
                        {mapImageFit === 'cover' ? 'Fit: Fill' : 'Fit: Letterbox'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setMapDisplayMode('interactive');
                          setFitKey(k => k + 1);
                        }}
                        className="hover:text-amber-300 flex items-center gap-1 px-1.5 py-0.5 rounded bg-white/10 hover:bg-white/20 text-[11px]"
                        title="العودة للخريطة التفاعلية"
                      >
                        <Layers size={11} />
                        <span>تفاعلية</span>
                      </button>
                    </div>

                    {/* Draggable Annotations in Snapshot Mode */}
                    {customAnnotations.map(ann => {
                      const { svgHtml, width, height } = renderCustomAnnotationSvg(ann);
                      return (
                        <DraggableComponent
                          key={ann.id}
                          disabled={!isDragEnabled}
                          defaultPosition={{ x: (ann.xPercent / 100) * 600, y: (ann.yPercent / 100) * 400 }}
                          onStop={(_: any, data: any) => {
                            setCustomAnnotations(prev => prev.map(a => a.id === ann.id ? { ...a, xPercent: (data.x / 600) * 100, yPercent: (data.y / 400) * 100 } : a));
                          }}
                        >
                          <div
                            className={`absolute z-[1000] ${isDragEnabled ? 'cursor-move ring-1 ring-brand-400' : 'pointer-events-auto'}`}
                            style={{ width, height }}
                            dangerouslySetInnerHTML={{ __html: svgHtml }}
                          />
                        </DraggableComponent>
                      );
                    })}
                  </div>
                ) : (
                  /* 2. CLEAN DYNAMIC MAP WITH APPLIED FILTERS (PER-BIRD INTERACTIVE MODE) */
                  <div ref={mapContainerRef} className="relative w-full h-full">
                    {/* Quick Button to Upload QGIS Map right from the interactive map view */}
                    <div className="rpt-toolbar no-export-snapshot no-print no-export absolute top-2 left-2 z-[400] flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => mapImageInputRef.current?.click()}
                        className="px-2.5 py-1 bg-white/95 dark:bg-slate-800/95 hover:bg-white text-gray-800 dark:text-gray-200 rounded-md shadow-md border border-gray-300 dark:border-slate-600 text-xs font-bold flex items-center gap-1.5 transition-all backdrop-blur-xs"
                        title="رفع خريطة PNG معدلة ببرنامج QGIS وتثبيتها مكان الخريطة التفاعلية"
                      >
                        <Upload size={12} className="text-sky-600" />
                        <span>رفع خريطة QGIS</span>
                      </button>
                      {mapSnapshotUrl && (
                        <button
                          type="button"
                          onClick={() => setMapDisplayMode('snapshot')}
                          className="px-2.5 py-1 bg-white/95 dark:bg-slate-800/95 hover:bg-white text-blue-800 dark:text-blue-300 rounded-md shadow-md border border-gray-300 dark:border-slate-600 text-xs font-bold flex items-center gap-1.5 transition-all backdrop-blur-xs"
                          title="عرض الصورة الملتقطة"
                        >
                          <Camera size={12} className="text-blue-600" />
                          <span>صورة ملتقطة</span>
                        </button>
                      )}
                    </div>
                    <MapContainer
                      key={`report-map-${mapDisplayMode}`}
                      center={mapCenter}
                      zoom={mapZoom}
                      zoomSnap={0.1}
                      zoomDelta={0.25}
                      wheelPxPerZoomLevel={240}
                      wheelDebounceTime={40}
                      zoomAnimation={false}
                      scrollWheelZoom={true}
                      dragging={true}
                      doubleClickZoom={true}
                      touchZoom={true}
                      zoomControl={false}
                      attributionControl={false}
                      preferCanvas={true}
                      className={`w-full h-full ${isMeasuring ? 'cursor-crosshair' : 'cursor-grab active:cursor-grabbing'}`}
                      style={{ direction: 'ltr', width: '100%', height: '100%' }}
                    >
                      <SmoothCtrlZoom ctrlStep={0.15} />
                      <MapInstanceBinder onMapInstance={setMapInstance} />
                      <MapGraticuleListener onUpdate={setGraticuleData} />

                      {/* Measure Map Click Events Listener */}
                      <MeasureMapEvents
                        isMeasuring={isMeasuring}
                        isDraggingPoint={isDraggingMeasurePointRef}
                        onMapClick={(lat, lon) => {
                          setCurrentMeasurePoints(prev => [...prev, [lat, lon]]);
                        }}
                      />

                      {/* Base Tile Layer */}
                      {getProductionTileLayer(activeBaseLayer)}

                      {/* Optional Google Labels Overlay (Roads & Cities) */}
                      {showGoogleLabels && (
                        <TileLayer
                          url="https://mt1.google.com/vt/lyrs=h&x={x}&y={y}&z={z}"
                          attribution="&copy; Google"
                          maxZoom={20}
                          zIndex={400}
                          crossOrigin="anonymous"
                        />
                      )}

                      {/* Map View Controller */}
                      <CustomReportMapViewController 
                        center={mapCenter}
                        zoom={mapZoom}
                        fitKey={fitKey}
                      />

                      {/* Dynamic GIS Graphic Scale Bar (Matching Model 25km Two-Segment Bar) */}
                      {sectionVisibility.scaleBar && <CustomGraphicScaleControl />}

                      {/* Self-contained SVG Track Overlay mounted in Leaflet hbTrack pane (z-index 450) */}
                      {effectiveTrackSettings.show && mapElements.track?.visible !== false && (
                        <>
                          <TrackOverlay
                            model={trackRenderModel}
                            settings={activePttIds.length > 1 ? { ...effectiveTrackSettings, color: MULTI_PTT_COLORS[0] } : effectiveTrackSettings}
                            adapter={trackMapAdapter}
                            debug={isDebugTrack}
                          />
                          {activePttIds.slice(1).map((pttId, idx) => {
                            const model = additionalPttRenderModels[pttId];
                            if (!model || model.shown === 0) return null;
                            const color = MULTI_PTT_COLORS[(idx + 1) % MULTI_PTT_COLORS.length];
                            return (
                              <React.Fragment key={`track-overlay-${pttId}`}>
                                <TrackOverlay
                                  model={model}
                                  settings={{ ...effectiveTrackSettings, color }}
                                  adapter={trackMapAdapter}
                                  debug={isDebugTrack}
                                />
                              </React.Fragment>
                            );
                          })}
                        </>
                      )}

                      {/* Distance line between Camps (Requested Filter) */}
                      {showCampDistance && visibleCampIds.length >= 2 && (() => {
                        const c1 = FIXED_FIELD_CAMPS.find(c => c.id === visibleCampIds[0]) || FIXED_FIELD_CAMPS[0];
                        const c2 = FIXED_FIELD_CAMPS.find(c => c.id === visibleCampIds[1]) || FIXED_FIELD_CAMPS[1];
                        const dKm = calculateDistanceKm(c1.lat, c1.lon, c2.lat, c2.lon).toFixed(1);
                        const mid: [number, number] = [(c1.lat + c2.lat) / 2, (c1.lon + c2.lon) / 2];
                        return (
                          <>
                            <Polyline
                              positions={[
                                [c1.lat, c1.lon],
                                [c2.lat, c2.lon]
                              ]}
                              pathOptions={{
                                color: themeColors.campDistLineColor,
                                weight: 2.5,
                                dashArray: '6, 6',
                                opacity: 0.95
                              }}
                            />
                            <Marker
                              position={mid}
                              icon={createDistancePillIcon(`${dKm} km`, themeColors.campDistLineColor)}
                              zIndexOffset={1500}
                              interactive={false}
                            />
                          </>
                        );
                      })()}

                      {/* Distance line between Chosen Camp(s) and Last Position (Requested Feature) */}
                      {mapElements.distCamp?.visible !== false && metrics.hasLast && visibleCampIds.map(campId => {
                        if (!campDistToLastEnabled[campId]) return null;
                        const camp = FIXED_FIELD_CAMPS.find(c => c.id === campId);
                        if (!camp || metrics.lLat === 0 || isNaN(metrics.lLat)) return null;

                        const rawDist = calculateDistanceKm(camp.lat, camp.lon, metrics.lLat, metrics.lLon);
                        const distFormatted = distUnit === 'mi' ? `${(rawDist * 0.621371).toFixed(1)} mi` : `${rawDist.toFixed(1)} km`;
                        const midLat = (camp.lat + metrics.lLat) / 2;
                        const midLon = (camp.lon + metrics.lLon) / 2;
                        const pillPos: [number, number] = customCampDistPositions[campId] || [midLat, midLon];

                        return (
                          <React.Fragment key={`camp-dist-to-last-${campId}`}>
                            <Polyline
                              positions={[
                                [camp.lat, camp.lon],
                                [metrics.lLat, metrics.lLon]
                              ]}
                              pathOptions={{
                                color: mapElements.distCamp?.color || themeColors.campDistLineColor,
                                weight: 2.5,
                                dashArray: '6, 6',
                                opacity: 0.95
                              }}
                            />
                            <Marker
                              position={pillPos}
                              icon={createDistancePillIcon(distFormatted, mapElements.distCamp?.color || themeColors.campDistLineColor)}
                              zIndexOffset={1600}
                              interactive={true}
                              draggable={true}
                              eventHandlers={{
                                dragend: (e) => {
                                  const marker = e.target;
                                  if (marker && marker.getLatLng) {
                                    const latLng = marker.getLatLng();
                                    setCustomCampDistPositions(prev => ({
                                      ...prev,
                                      [campId]: [latLng.lat, latLng.lng]
                                    }));
                                  }
                                }
                              }}
                            />
                          </React.Fragment>
                        );
                      })}

                      {/* Distance lines between Chosen Camp(s) and Additional PTTs */}
                      {mapElements.distCamp?.visible !== false && showAllPttCampDistance && activePttIds.slice(1).map((pttId, idx) => {
                        const data = additionalPttData[pttId];
                        const lastPos = data?.telemetryData?.lastGpsPos;
                        if (!lastPos || lastPos.lat === 0 || lastPos.lon === 0 || isNaN(lastPos.lat) || isNaN(lastPos.lon)) return null;
                        const color = MULTI_PTT_COLORS[(idx + 1) % MULTI_PTT_COLORS.length];
                        const cleanPttId = String(pttId).replace(/^trans-/, '');

                        return visibleCampIds.map(campId => {
                          if (!campDistToLastEnabled[campId]) return null;
                          const camp = FIXED_FIELD_CAMPS.find(c => c.id === campId);
                          if (!camp) return null;

                          const rawDist = calculateDistanceKm(camp.lat, camp.lon, lastPos.lat, lastPos.lon);
                          const distFormatted = distUnit === 'mi' ? `${(rawDist * 0.621371).toFixed(1)} mi` : `${rawDist.toFixed(1)} km`;
                          const midLat = (camp.lat + lastPos.lat) / 2;
                          const midLon = (camp.lon + lastPos.lon) / 2;
                          const pillKey = `${cleanPttId}_${campId}`;
                          const pillPos: [number, number] = customPttCampDistPositions[pillKey] || [midLat, midLon];

                          return (
                            <React.Fragment key={`camp-dist-ptt-${cleanPttId}-${campId}`}>
                              <Polyline
                                positions={[
                                  [camp.lat, camp.lon],
                                  [lastPos.lat, lastPos.lon]
                                ]}
                                pathOptions={{
                                  color,
                                  weight: 2.2,
                                  dashArray: '5, 5',
                                  opacity: 0.95
                                }}
                              />
                              <Marker
                                position={pillPos}
                                icon={createDistancePillIcon(
                                  `${cleanPttId} ↔ ${camp.name}: ${distFormatted}`,
                                  color
                                )}
                                zIndexOffset={1600 + idx}
                                interactive={true}
                                draggable={true}
                                eventHandlers={{
                                  dragend: (e) => {
                                    const marker = e.target;
                                    if (marker && marker.getLatLng) {
                                      const latLng = marker.getLatLng();
                                      setCustomPttCampDistPositions(prev => ({
                                        ...prev,
                                        [pillKey]: [latLng.lat, latLng.lng]
                                      }));
                                    }
                                  }
                                }}
                              />
                            </React.Fragment>
                          );
                        });
                      })}

                      {/* Distance line: Last Position to Release Location (Requested Filter) */}
                      {mapElements.distRelease?.visible !== false && showDistanceToRelease && metrics.hasLast && metrics.hasRelease && (
                        <>
                          <Polyline
                            positions={[
                              [metrics.lLat, metrics.lLon],
                              [metrics.rLat, metrics.rLon]
                            ]}
                            pathOptions={{
                              color: mapElements.distRelease?.color || themeColors.releaseDistLineColor,
                              weight: 2.5,
                              dashArray: '6, 6',
                              opacity: 0.95
                            }}
                          />
                          <Marker
                            position={customReleaseDistPos || metrics.releaseToLastMid}
                            icon={createDistancePillIcon(
                              distUnit === 'mi' ? `${(parseFloat(metrics.distFromReleaseKm) * 0.621371).toFixed(2)} mi` : `${metrics.distFromReleaseKm} km`, 
                              mapElements.distRelease?.color || themeColors.releaseDistLineColor,
                              [Math.max(70, `${metrics.distFromReleaseKm} km`.length * 7.5 + 16) + 16, 12]
                            )}
                            zIndexOffset={1500}
                            interactive={true}
                            draggable={true}
                            eventHandlers={{
                              dragend: (e) => {
                                const marker = e.target;
                                if (marker && marker.getLatLng) {
                                  const latLng = marker.getLatLng();
                                  setCustomReleaseDistPos([latLng.lat, latLng.lng]);
                                }
                              }
                            }}
                          />
                        </>
                      )}

                      {/* Distance lines: Last Position to Release Location for Additional PTTs */}
                      {mapElements.distRelease?.visible !== false && showAllPttReleaseDistance && activePttIds.slice(1).map((pttId, idx) => {
                        const data = additionalPttData[pttId];
                        const relPos = data?.telemetryData?.releasePos;
                        const lastPos = data?.telemetryData?.lastGpsPos;
                        if (!relPos || !lastPos) return null;
                        if (relPos.lat === 0 || relPos.lon === 0 || isNaN(relPos.lat) || isNaN(relPos.lon)) return null;
                        if (lastPos.lat === 0 || lastPos.lon === 0 || isNaN(lastPos.lat) || isNaN(lastPos.lon)) return null;

                        const rawDist = calculateDistanceKm(relPos.lat, relPos.lon, lastPos.lat, lastPos.lon);
                        const distFormatted = distUnit === 'mi' ? `${(rawDist * 0.621371).toFixed(2)} mi` : `${rawDist.toFixed(2)} km`;
                        const midLat = (relPos.lat + lastPos.lat) / 2;
                        const midLon = (relPos.lon + lastPos.lon) / 2;
                        const cleanPttId = String(pttId).replace(/^trans-/, '');
                        const color = MULTI_PTT_COLORS[(idx + 1) % MULTI_PTT_COLORS.length];
                        const pillPos: [number, number] = customPttReleaseDistPositions[cleanPttId] || [midLat, midLon];

                        return (
                          <React.Fragment key={`rel-dist-ptt-${cleanPttId}`}>
                            <Polyline
                              positions={[
                                [lastPos.lat, lastPos.lon],
                                [relPos.lat, relPos.lon]
                              ]}
                              pathOptions={{
                                color,
                                weight: 2.5,
                                dashArray: '6, 6',
                                opacity: 0.95
                              }}
                            />
                            <Marker
                              position={pillPos}
                              icon={createDistancePillIcon(
                                `${cleanPttId}: ${distFormatted}`,
                                color,
                                [Math.max(70, `${cleanPttId}: ${distFormatted}`.length * 7.5 + 16) + 16, 12]
                              )}
                              zIndexOffset={1510 + idx}
                              interactive={true}
                              draggable={true}
                              eventHandlers={{
                                dragend: (e) => {
                                  const marker = e.target;
                                  if (marker && marker.getLatLng) {
                                    const latLng = marker.getLatLng();
                                    setCustomPttReleaseDistPositions(prev => ({
                                      ...prev,
                                      [cleanPttId]: [latLng.lat, latLng.lng]
                                    }));
                                  }
                                }
                              }}
                            />
                          </React.Fragment>
                        );
                      })}

                      {/* Distance lines: Between all active PTTs */}
                      {showPttInterDistance && activePttLocations.map((pA, i) =>
                        activePttLocations.slice(i + 1).map((pB, j) => {
                          const rawDist = calculateDistanceKm(pA.lat, pA.lon, pB.lat, pB.lon);
                          const distFormatted = distUnit === 'mi' ? `${(rawDist * 0.621371).toFixed(1)} mi` : `${rawDist.toFixed(1)} km`;
                          const midLat = (pA.lat + pB.lat) / 2;
                          const midLon = (pA.lon + pB.lon) / 2;
                          const pairKey = `${pA.cleanId}_${pB.cleanId}`;
                          const pillPos: [number, number] = customPttInterDistPositions[pairKey] || [midLat, midLon];

                          return (
                            <React.Fragment key={`inter-ptt-${pairKey}`}>
                              <Polyline
                                positions={[
                                  [pA.lat, pA.lon],
                                  [pB.lat, pB.lon]
                                ]}
                                pathOptions={{
                                  color: '#0284c7',
                                  weight: 2.2,
                                  dashArray: '4, 4',
                                  opacity: 0.9
                                }}
                              />
                              <Marker
                                position={pillPos}
                                icon={createDistancePillIcon(
                                  `${pA.cleanId} ↔ ${pB.cleanId}: ${distFormatted}`,
                                  '#0284c7'
                                )}
                                zIndexOffset={1550 + i * 10 + j}
                                interactive={true}
                                draggable={true}
                                eventHandlers={{
                                  dragend: (e) => {
                                    const marker = e.target;
                                    if (marker && marker.getLatLng) {
                                      const latLng = marker.getLatLng();
                                      setCustomPttInterDistPositions(prev => ({
                                        ...prev,
                                        [pairKey]: [latLng.lat, latLng.lng]
                                      }));
                                    }
                                  }
                                }}
                              />
                            </React.Fragment>
                          );
                        })
                      )}

                      {/* Release Location Marker (Requested Filter) */}
                      {mapElements.release?.visible !== false && showReleaseMarker && metrics.rLat !== 0 && !isNaN(metrics.rLat) && (
                        <>
                          <Marker
                            position={[metrics.rLat, metrics.rLon]}
                            icon={createLiveTrackingPinIcon(mapElements.release?.color || themeColors.releasePinColor, 'hb-pin-release')}
                            zIndexOffset={1800}
                            interactive={false}
                          />
                          {(mapElements.labelsConfig?.showReleaseLabel ?? true) && (
                            <Marker
                              position={customReleaseMarkerPos || [metrics.rLat, metrics.rLon]}
                              icon={createLiveTrackingLabelIcon({
                                number: reportSubject.display.mapChipLabel,
                                ringId: reportSubject.display.ringNumber,
                                borderColorHex: mapElements.release?.color || themeColors.releasePinColor,
                                labelTitle: mapElements.labelsConfig?.releaseTitle ? translateValue(mapElements.labelsConfig.releaseTitle) : (reportLanguage === 'en' ? 'Release' : T.installHead),
                                position: mapElements.labelsConfig?.releasePosition || 'right',
                                innerClass: 'hb-label-release'
                              })}
                              zIndexOffset={1801}
                              draggable={true}
                              eventHandlers={{
                                dragend: (e) => {
                                  const marker = e.target;
                                  if (marker && marker.getLatLng) {
                                    const latLng = marker.getLatLng();
                                    setCustomReleaseMarkerPos([latLng.lat, latLng.lng]);
                                  }
                                }
                              }}
                            />
                          )}
                        </>
                      )}

                      {/* Current/Latest Active Transmitter Marker (With Ring fallback if NA) */}
                      {mapElements.latest?.visible !== false && metrics.hasLast && metrics.lLat !== 0 && !isNaN(metrics.lLat) && (
                        <>
                          <Marker
                            position={[metrics.lLat, metrics.lLon]}
                            icon={createLiveTrackingPinIcon(activePttIds.length > 1 ? MULTI_PTT_COLORS[0] : (mapElements.latest?.color || themeColors.latestPinColor), 'hb-pin-latest')}
                            zIndexOffset={2000}
                            interactive={false}
                          />
                          {(mapElements.labelsConfig?.showLatestLabel ?? true) && (
                            <Marker
                              position={customLastPosMarkerPos || [metrics.lLat, metrics.lLon]}
                              icon={createLiveTrackingLabelIcon({
                                number: reportSubject.display.mapChipLabel,
                                ringId: reportSubject.display.ringNumber,
                                borderColorHex: activePttIds.length > 1 ? MULTI_PTT_COLORS[0] : (mapElements.latest?.color || themeColors.latestPinColor),
                                labelTitle: mapElements.labelsConfig?.latestTitle ? translateValue(mapElements.labelsConfig.latestTitle) : (reportLanguage === 'en' ? 'Latest Location' : T.lastHead),
                                position: mapElements.labelsConfig?.latestPosition || 'top',
                                innerClass: 'hb-label-latest'
                              })}
                              zIndexOffset={2001}
                              draggable={true}
                              eventHandlers={{
                                dragend: (e) => {
                                  const marker = e.target;
                                  if (marker && marker.getLatLng) {
                                    const latLng = marker.getLatLng();
                                    setCustomLastPosMarkerPos([latLng.lat, latLng.lng]);
                                  }
                                }
                              }}
                            />
                          )}
                        </>
                      )}

                      {/* ─── Additional PTT Tracks & Markers ─── */}
                      {activePttIds.slice(1).map((pttId, idx) => {
                        const data = additionalPttData[pttId];
                        if (!data || data.isLoading) return null;
                        const color = MULTI_PTT_COLORS[(idx + 1) % MULTI_PTT_COLORS.length];
                        const relPos = data.telemetryData.releasePos;
                        const lastPos = data.telemetryData.lastGpsPos;
                        const cleanPttId = String(pttId).replace(/^trans-/, '');
                        
                        // Fallback Polyline only when SVG TrackOverlay adapter is not mounted
                        const model = additionalPttRenderModels[pttId];
                        const fallbackPoints: [number, number][] = (!trackMapAdapter && effectiveTrackSettings.show && mapElements.track?.visible !== false)
                          ? (model && model.filtered.length > 0 ? model.filtered.map(p => [p.lat, p.lon]) : data.allHistoryPoints)
                          : [];
                        
                        return (
                          <React.Fragment key={pttId}>
                            {/* Fallback Flight Track Polyline */}
                            {fallbackPoints.length > 1 && (
                              <Polyline
                                positions={fallbackPoints}
                                pathOptions={{
                                  color,
                                  weight: effectiveTrackSettings.width || 3,
                                  opacity: effectiveTrackSettings.opacity ?? 0.9,
                                  dashArray: effectiveTrackSettings.dash === 'dashed' ? '6, 6' : effectiveTrackSettings.dash === 'dotted' ? '2, 6' : undefined
                                }}
                              />
                            )}
                            {/* Release Marker: Pin + Draggable Label */}
                            {mapElements.release?.visible !== false && showReleaseMarker && relPos.lat !== 0 && relPos.lon !== 0 && !isNaN(relPos.lat) && !isNaN(relPos.lon) && (
                              <>
                                <Marker
                                  position={[relPos.lat, relPos.lon]}
                                  icon={createLiveTrackingPinIcon(color, 'hb-pin-release')}
                                  zIndexOffset={1800 + idx}
                                  interactive={false}
                                />
                                {(mapElements.labelsConfig?.showReleaseLabel ?? true) && (
                                  <Marker
                                    position={customPttReleaseLabelPositions[cleanPttId] || [relPos.lat, relPos.lon]}
                                    icon={createLiveTrackingLabelIcon({
                                      number: cleanPttId,
                                      ringId: data.birdRing || 'NA',
                                      borderColorHex: color,
                                      labelTitle: mapElements.labelsConfig?.releaseTitle
                                        ? `${cleanPttId} - ${translateValue(mapElements.labelsConfig.releaseTitle)}`
                                        : `${cleanPttId} - ${reportLanguage === 'en' ? 'Release' : T.installHead}`,
                                      position: 'right',
                                      innerClass: 'hb-label-release'
                                    })}
                                    zIndexOffset={1801 + idx}
                                    draggable={true}
                                    eventHandlers={{
                                      dragend: (e) => {
                                        const marker = e.target;
                                        if (marker && marker.getLatLng) {
                                          const latLng = marker.getLatLng();
                                          setCustomPttReleaseLabelPositions(prev => ({
                                            ...prev,
                                            [cleanPttId]: [latLng.lat, latLng.lng]
                                          }));
                                        }
                                      }
                                    }}
                                  />
                                )}
                              </>
                            )}
                            {/* Latest Position Marker: Pin + Draggable Label */}
                            {mapElements.latest?.visible !== false && lastPos.lat !== 0 && lastPos.lon !== 0 && !isNaN(lastPos.lat) && !isNaN(lastPos.lon) && (
                              <>
                                <Marker
                                  position={[lastPos.lat, lastPos.lon]}
                                  icon={createLiveTrackingPinIcon(color, 'hb-pin-latest')}
                                  zIndexOffset={2000 + idx}
                                  interactive={false}
                                />
                                {(mapElements.labelsConfig?.showLatestLabel ?? true) && (
                                  <Marker
                                    position={customPttLatestLabelPositions[cleanPttId] || [lastPos.lat, lastPos.lon]}
                                    icon={createLiveTrackingLabelIcon({
                                      number: cleanPttId,
                                      ringId: data.birdRing || 'NA',
                                      borderColorHex: color,
                                      labelTitle: mapElements.labelsConfig?.latestTitle
                                        ? `${cleanPttId} - ${translateValue(mapElements.labelsConfig.latestTitle)}`
                                        : `${cleanPttId} - ${reportLanguage === 'en' ? 'Latest Location' : T.lastHead}`,
                                      position: 'top',
                                      innerClass: 'hb-label-latest'
                                    })}
                                    zIndexOffset={2001 + idx}
                                    draggable={true}
                                    eventHandlers={{
                                      dragend: (e) => {
                                        const marker = e.target;
                                        if (marker && marker.getLatLng) {
                                          const latLng = marker.getLatLng();
                                          setCustomPttLatestLabelPositions(prev => ({
                                            ...prev,
                                            [cleanPttId]: [latLng.lat, latLng.lng]
                                          }));
                                        }
                                      }
                                    }}
                                  />
                                )}
                              </>
                            )}
                          </React.Fragment>
                        );
                      })}

                      {/* Field Camps - Filtered one by one (Requested Filter) */}
                      {FIXED_FIELD_CAMPS.filter(camp => visibleCampIds.includes(camp.id)).map(camp => {
                        const labelPos: [number, number] = customCampLabelPositions[camp.id] || [camp.lat, camp.lon];
                        return (
                          <React.Fragment key={camp.id}>
                            <Marker
                              position={[camp.lat, camp.lon]}
                              icon={createLiveTrackingCampPinIcon(themeColors.campPinColor)}
                              zIndexOffset={1000}
                              interactive={false}
                            />
                            {(mapElements.labelsConfig?.showCampLabels ?? true) && (
                              <Marker
                                key={`camp-label-${camp.id}`}
                                position={labelPos}
                                icon={createLiveTrackingCampLabelIcon(translateValue(camp.name), 'hb-label-camp')}
                                zIndexOffset={1001}
                                draggable={true}
                                eventHandlers={{
                                  dragend: (e) => {
                                    const marker = e.target;
                                    if (marker && marker.getLatLng) {
                                      const latLng = marker.getLatLng();
                                      setCustomCampLabelPositions(prev => ({
                                        ...prev,
                                        [camp.id]: [latLng.lat, latLng.lng]
                                      }));
                                    }
                                  }
                                }}
                              />
                            )}
                          </React.Fragment>
                        );
                      })}

                      {/* Custom Map Annotations */}
                      {customAnnotations.map(ann => (
                        <Marker
                          key={ann.id}
                          position={[ann.lat, ann.lon]}
                          icon={createCustomAnnotationDivIcon(ann)}
                          zIndexOffset={1800}
                          interactive={true}
                          draggable={isDragEnabled}
                          eventHandlers={{
                            dragend: (e) => {
                              const marker = e.target;
                              if (marker && marker.getLatLng) {
                                const latLng = marker.getLatLng();
                                updateAnnotationLatLon(ann.id, latLng.lat, latLng.lng);
                              }
                            }
                          }}
                        />
                      ))}

                      {/* Interactive Distance Measurement Tool Drawing (MULTI-MEASURE SUPPORT) */}
                      {/* 1. Previously Saved & Validated Measurements */}
                      {savedMeasurements.map((m, mIdx) => {
                        const mSegs = calcPointsSegments(m.points);
                        return (
                          <React.Fragment key={m.id}>
                            <Polyline
                              positions={m.points}
                              pathOptions={{
                                color: m.color,
                                weight: 3.5,
                                dashArray: '7, 7',
                                opacity: 0.95
                              }}
                            />
                            {m.points.map((point, pIdx) => (
                              <Marker
                                key={`${m.id}-pt-${pIdx}`}
                                position={point}
                                icon={pIdx === m.points.length - 1 ? getMeasureEndIcon(m.color) : getMeasureDotIcon(m.color)}
                                zIndexOffset={2500 + mIdx * 50 + pIdx}
                                interactive={true}
                                draggable={true}
                                eventHandlers={{
                                  mousedown: (e) => {
                                    (e as any).originalEvent?.stopPropagation?.();
                                    if (L.DomEvent?.stopPropagation) {
                                      L.DomEvent.stopPropagation((e as any).originalEvent || e);
                                    }
                                  },
                                  click: (e) => {
                                    (e as any).originalEvent?.stopPropagation?.();
                                    if (L.DomEvent?.stopPropagation) {
                                      L.DomEvent.stopPropagation((e as any).originalEvent || e);
                                    }
                                  },
                                  dragstart: (e) => {
                                    isDraggingMeasurePointRef.current = true;
                                    (e as any).originalEvent?.stopPropagation?.();
                                    if (L.DomEvent?.stopPropagation) {
                                      L.DomEvent.stopPropagation((e as any).originalEvent || e);
                                    }
                                  },
                                  dragend: (e) => {
                                    const marker = e.target;
                                    if (marker && marker.getLatLng) {
                                      const latLng = marker.getLatLng();
                                      setSavedMeasurements(prev => prev.map((item, idx) => {
                                        if (idx !== mIdx) return item;
                                        const newPts = [...item.points] as [number, number][];
                                        newPts[pIdx] = [latLng.lat, latLng.lng];
                                        return {
                                          ...item,
                                          points: newPts,
                                          totalKm: calcPointsDistKm(newPts)
                                        };
                                      }));
                                    }
                                    setTimeout(() => {
                                      isDraggingMeasurePointRef.current = false;
                                    }, 150);
                                  }
                                }}
                              />
                            ))}
                            {mSegs.map((seg, sIdx) => (
                              <Marker
                                key={`${m.id}-seg-${sIdx}`}
                                position={seg.midpoint}
                                icon={createDistancePillIcon(`${seg.distKm} km`, m.color, [32, 26])}
                                zIndexOffset={2300}
                                interactive={false}
                              />
                            ))}
                            {m.points.length > 2 && (
                              <Marker
                                position={m.points[m.points.length - 1]}
                                icon={createDistancePillIcon(
                                  reportLanguage === 'ar' ? `المجموع: ${m.totalKm} km` : `Total: ${m.totalKm} km`,
                                  m.color,
                                  [42, 30]
                                )}
                                zIndexOffset={2400}
                                interactive={false}
                              />
                            )}
                          </React.Fragment>
                        );
                      })}

                      {/* 2. Active In-Progress Measurement Line */}
                      {currentMeasurePoints.length > 0 && (
                        <>
                          <Polyline
                            ref={activeMeasurePolylineRef}
                            positions={currentMeasurePoints}
                            pathOptions={{
                              color: MEASUREMENT_COLORS[savedMeasurements.length % MEASUREMENT_COLORS.length],
                              weight: 3.5,
                              dashArray: '7, 7',
                              opacity: 0.95
                            }}
                          />
                          {currentMeasurePoints.map((point, idx) => {
                            const activeColor = MEASUREMENT_COLORS[savedMeasurements.length % MEASUREMENT_COLORS.length];
                            return (
                              <Marker
                                key={`active-measure-point-${idx}`}
                                position={point}
                                icon={idx === currentMeasurePoints.length - 1 ? getMeasureEndIcon(activeColor) : getMeasureDotIcon(activeColor)}
                                zIndexOffset={3000 + idx}
                                interactive={true}
                                draggable={true}
                                eventHandlers={{
                                  mousedown: (e) => {
                                    (e as any).originalEvent?.stopPropagation?.();
                                    if (L.DomEvent?.stopPropagation) {
                                      L.DomEvent.stopPropagation((e as any).originalEvent || e);
                                    }
                                  },
                                  click: (e) => {
                                    (e as any).originalEvent?.stopPropagation?.();
                                    if (L.DomEvent?.stopPropagation) {
                                      L.DomEvent.stopPropagation((e as any).originalEvent || e);
                                    }
                                  },
                                  dragstart: (e) => {
                                    isDraggingMeasurePointRef.current = true;
                                    (e as any).originalEvent?.stopPropagation?.();
                                    if (L.DomEvent?.stopPropagation) {
                                      L.DomEvent.stopPropagation((e as any).originalEvent || e);
                                    }
                                  },
                                  drag: (e) => {
                                    const marker = e.target;
                                    if (marker && marker.getLatLng && activeMeasurePolylineRef.current) {
                                      const latLng = marker.getLatLng();
                                      const currentPts = [...currentMeasurePoints];
                                      currentPts[idx] = [latLng.lat, latLng.lng];
                                      activeMeasurePolylineRef.current.setLatLngs(currentPts);
                                    }
                                  },
                                  dragend: (e) => {
                                    const marker = e.target;
                                    if (marker && marker.getLatLng) {
                                      const latLng = marker.getLatLng();
                                      setCurrentMeasurePoints(prev => {
                                        const updated = [...prev];
                                        updated[idx] = [latLng.lat, latLng.lng];
                                        return updated;
                                      });
                                    }
                                    setTimeout(() => {
                                      isDraggingMeasurePointRef.current = false;
                                    }, 150);
                                  }
                                }}
                              />
                            );
                          })}
                          {calcPointsSegments(currentMeasurePoints).map((seg, idx) => (
                            <Marker
                              key={`active-measure-seg-${idx}`}
                              position={seg.midpoint}
                              icon={createDistancePillIcon(
                                `${seg.distKm} km`,
                                MEASUREMENT_COLORS[savedMeasurements.length % MEASUREMENT_COLORS.length],
                                [32, 26]
                              )}
                              zIndexOffset={2900}
                              interactive={false}
                            />
                          ))}
                          {currentMeasurePoints.length > 2 && (
                            <Marker
                              position={currentMeasurePoints[currentMeasurePoints.length - 1]}
                              icon={createDistancePillIcon(
                                reportLanguage === 'ar' 
                                  ? `المجموع: ${calcPointsDistKm(currentMeasurePoints)} km` 
                                  : `Total: ${calcPointsDistKm(currentMeasurePoints)} km`,
                                MEASUREMENT_COLORS[savedMeasurements.length % MEASUREMENT_COLORS.length],
                                [42, 30]
                              )}
                              zIndexOffset={2950}
                              interactive={false}
                            />
                          )}
                        </>
                      )}

                    </MapContainer>

                    {/* Inset Zoom Map on Bird's Last Position (Toggled via Sections) */}
                    {sectionVisibility.insetZoomMap && metrics.lLat && metrics.lLon && (
                      <LastPositionInsetMap
                        lat={metrics.lLat}
                        lon={metrics.lLon}
                        pttId={selectedPttId}
                        latestDateStr={telemetryData.lastGpsPos.dateStr || ''}
                        activeBaseLayer={activeBaseLayer}
                        showGoogleLabels={showGoogleLabels}
                        fixes={reportFixes}
                        trackSettings={effectiveTrackSettings}
                        trackType={insetTrackType}
                        trackColor={effectiveTrackSettings.color || themeColors.trackLineColor}
                        trackWeight={effectiveTrackSettings.width || 3}
                        trackDashed={effectiveTrackSettings.dash === 'dashed' || effectiveTrackSettings.dash === 'dotted'}
                        latestPinColor={mapElements.latest?.color || themeColors.latestPinColor}
                        mainMapInstance={mapInstance}
                        mapContainerRef={mapContainerRef}
                        pos={insetMapPos}
                        size={insetMapSize}
                        zoom={insetMapZoom}
                        iconScale={insetIconScale}
                        labelScale={insetLabelScale}
                        idLabelPos={insetIdLabelPos}
                        dateLabelPos={insetDateLabelPos}
                        arrowEnabled={insetArrowEnabled}
                        arrowColor={insetArrowColor}
                        arrowSize={insetArrowSize}
                        borderColor={insetBorderColor}
                        onChangePos={setInsetMapPos}
                        onChangeSize={setInsetMapSize}
                        onChangeZoom={setInsetMapZoom}
                        onChangeIconScale={setInsetIconScale}
                        onChangeLabelScale={setInsetLabelScale}
                        onChangeIdLabelPos={setInsetIdLabelPos}
                        onChangeDateLabelPos={setInsetDateLabelPos}
                        onChangeArrowEnabled={setInsetArrowEnabled}
                        onChangeArrowColor={setInsetArrowColor}
                        onChangeArrowSize={setInsetArrowSize}
                        onChangeBorderColor={setInsetBorderColor}
                        onChangeTrackType={setInsetTrackType}
                        language={reportLanguage}
                      />
                    )}

                    {/* Floating Measurement Tool Controls (Like Live Tracking Overlay) */}
                    {(isMeasuring || savedMeasurements.length > 0 || currentMeasurePoints.length > 0) && (
                      <div 
                        onPointerDown={handleBarPointerDown}
                        onPointerMove={handleBarPointerMove}
                        onPointerUp={handleBarPointerUp}
                        className={`absolute z-[1000] no-export-snapshot no-print no-export select-none ${
                          isDraggingBar ? 'cursor-grabbing' : 'cursor-grab'
                        } animate-in fade-in`}
                        style={
                          measureBarPos
                            ? { left: `${measureBarPos.x}px`, top: `${measureBarPos.y}px`, touchAction: 'none' }
                            : { left: '50%', bottom: '16px', transform: 'translateX(-50%)', touchAction: 'none' }
                        }
                      >
                        <div 
                          style={{ transform: 'scale(0.85)', transformOrigin: 'center center' }}
                          className="flex items-center gap-1.5 bg-slate-900/95 backdrop-blur text-white px-3 py-1 rounded-full shadow-2xl border border-slate-700/80 text-xs shadow-black/50"
                        >
                          <div className="flex items-center text-slate-400 hover:text-slate-200 cursor-grab active:cursor-grabbing px-0.5" title={reportLanguage === 'ar' ? 'اسحب لتحريك شريط القياس' : 'Drag to reposition bar'}>
                            <GripHorizontal size={13} />
                          </div>

                          <div className="flex items-center gap-1 text-amber-400 font-bold whitespace-nowrap">
                            <Ruler size={13} />
                            <span>
                              {isMeasuring 
                                ? (savedMeasurements.length > 0
                                    ? (reportLanguage === 'ar' ? `قياس #${savedMeasurements.length + 1} (انقر للإضافة):` : `Measure #${savedMeasurements.length + 1} (click to add):`)
                                    : (reportLanguage === 'ar' ? 'وضع القياس (انقر للإضافة):' : 'Measuring (click to add):')
                                  )
                                : (savedMeasurements.length > 1
                                    ? (reportLanguage === 'ar' ? `المجموع (${savedMeasurements.length} قياسات):` : `Total (${savedMeasurements.length} measures):`)
                                    : (reportLanguage === 'ar' ? 'المسافة المقاسة:' : 'Measured Distance:')
                                  )
                              }
                            </span>
                          </div>
                          
                          <div className="h-3 w-px bg-slate-700"></div>
                          
                          <div className="font-mono font-bold text-amber-300 text-xs whitespace-nowrap">
                            {isMeasuring && currentMeasurePoints.length >= 2 
                              ? `${calcPointsDistKm(currentMeasurePoints)} km` 
                              : `${totalAllMeasureDistanceKm} km`
                            }
                          </div>

                          {/* If measuring additional line and already have saved lines, show total badge */}
                          {isMeasuring && savedMeasurements.length > 0 && currentMeasurePoints.length >= 2 && (
                            <span className="text-[10px] text-amber-200/90 font-mono bg-amber-950/70 px-1.5 py-0.5 rounded border border-amber-800/60 whitespace-nowrap" title={reportLanguage === 'ar' ? 'الإجمالي لجميع المسافات' : 'Total of all distances'}>
                              {reportLanguage === 'ar' ? 'الإجمالي:' : 'Total:'} {totalAllMeasureDistanceKm} km
                            </span>
                          )}
                          
                          <div className="text-[10px] text-gray-400 font-normal whitespace-nowrap">
                            ({isMeasuring ? currentMeasurePoints.length : totalMeasurePointsCount} {reportLanguage === 'ar' ? 'نقاط' : 'pts'})
                          </div>
                          
                          <div className="h-3 w-px bg-slate-700"></div>
                          
                          {isMeasuring ? (
                            <div className="flex items-center gap-1">
                              {/* Cancel/Discard current drawing */}
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setCurrentMeasurePoints([]);
                                  if (savedMeasurements.length > 0) {
                                    setIsMeasuring(false);
                                  }
                                }}
                                className="p-1 hover:bg-slate-800 rounded-full text-gray-400 hover:text-red-400 transition-colors"
                                title={reportLanguage === 'ar' ? 'إلغاء الرسم الحالي' : 'Cancel current measure'}
                              >
                                <X size={12} />
                              </button>

                              {/* Validate & lock this measurement */}
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleValidateCurrentMeasure();
                                }}
                                disabled={currentMeasurePoints.length < 2}
                                className={`p-1 rounded-full transition-colors ${
                                  currentMeasurePoints.length >= 2
                                    ? 'hover:bg-emerald-800/60 text-emerald-400 hover:text-emerald-300'
                                    : 'text-gray-600 cursor-not-allowed'
                                }`}
                                title={reportLanguage === 'ar' ? 'اعتماد وتثبيت المسافة' : 'Validate & lock distance'}
                              >
                                <Check size={13} />
                              </button>
                            </div>
                          ) : (
                            <div className="flex items-center gap-1">
                              {/* + Add Another Measurement Button */}
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setCurrentMeasurePoints([]);
                                  setIsMeasuring(true);
                                }}
                                className="flex items-center gap-1 px-2 py-0.5 bg-amber-500 hover:bg-amber-600 text-slate-950 font-bold text-[11px] rounded-full shadow transition-colors whitespace-nowrap"
                                title={reportLanguage === 'ar' ? 'إضافة مسافة قياس أخرى على الخريطة' : 'Add another measurement on the map'}
                              >
                                <Plus size={12} />
                                <span>{reportLanguage === 'ar' ? 'قياس آخر' : 'Add Measure'}</span>
                              </button>

                              {/* Undo last measurement */}
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleUndoLastMeasurement();
                                }}
                                className="p-1 hover:bg-slate-800 rounded-full text-gray-400 hover:text-amber-400 transition-colors"
                                title={reportLanguage === 'ar' ? 'تراجع عن آخر قياس' : 'Undo last measurement'}
                              >
                                <RotateCcw size={12} />
                              </button>

                              {/* Clear all measurements */}
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleClearAllMeasurements();
                                }}
                                className="p-1 hover:bg-slate-800 rounded-full text-gray-400 hover:text-red-400 transition-colors"
                                title={reportLanguage === 'ar' ? 'مسح جميع القياسات' : 'Clear all measurements'}
                              >
                                <Trash2 size={12} />
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    )}

                    {/* Floating Map Controls for Interactive Live Tracking feel (Hidden on Print & Export) */}
                    <div 
                      className="no-print no-export-snapshot no-export absolute bottom-2 left-2 z-[1000] flex items-center gap-1 bg-slate-900/85 backdrop-blur-md px-1.5 py-1 rounded-lg border border-white/20 shadow-lg text-white select-none"
                      style={{ direction: 'rtl' }}
                    >
                      {/* Fullscreen Toggle */}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleToggleWorkspaceFullscreen();
                        }}
                        className="p-1 rounded transition-colors text-white hover:bg-white/20"
                        title={isWorkspaceFullscreen ? (reportLanguage === 'ar' ? 'إنهاء ملء الشاشة' : 'Exit Fullscreen') : (reportLanguage === 'ar' ? 'توسيع مساحة العمل بالكامل بملء الشاشة' : 'Full Screen Workspace')}
                      >
                        {isWorkspaceFullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
                      </button>
                      <div className="w-px h-3.5 bg-white/25 mx-0.5" />

                      {/* Zoom In */}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          mapInstance?.zoomIn();
                        }}
                        className="p-1 hover:bg-white/20 rounded transition-colors text-white"
                        title="تكبير الخريطة (Zoom In)"
                      >
                        <Plus size={14} />
                      </button>
                      {/* Zoom Out */}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          mapInstance?.zoomOut();
                        }}
                        className="p-1 hover:bg-white/20 rounded transition-colors text-white"
                        title={reportLanguage === 'en' ? 'Zoom Out' : 'تصغير الخريطة (Zoom Out)'}
                      >
                        <Minus size={14} />
                      </button>
                      <div className="w-px h-3.5 bg-white/25 mx-0.5" />
                      {/* Recenter */}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleRecenterMap();
                        }}
                        className="flex items-center gap-1 px-1.5 py-0.5 hover:bg-white/20 rounded text-[11px] font-medium transition-colors text-white"
                        title={reportLanguage === 'en' ? 'Recenter map to fit points' : 'إعادة ضبط الموقع ليتناسب مع النقاط'}
                      >
                        <Crosshair size={13} />
                        <span>{reportLanguage === 'en' ? 'Center' : 'توسيط'}</span>
                      </button>
                      {(customReleaseMarkerPos || customLastPosMarkerPos || customReleaseDistPos || Object.keys(customCampDistPositions).length > 0 || Object.keys(customCampLabelPositions).length > 0 || Object.keys(customPttReleaseLabelPositions).length > 0 || Object.keys(customPttLatestLabelPositions).length > 0 || Object.keys(customPttReleaseDistPositions).length > 0 || Object.keys(customPttCampDistPositions).length > 0 || Object.keys(customPttInterDistPositions).length > 0) && (
                        <>
                          <div className="w-px h-3.5 bg-white/25 mx-0.5" />
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setCustomCampLabelPositions({});
                              setCustomCampDistPositions({});
                              setCustomReleaseMarkerPos(null);
                              setCustomLastPosMarkerPos(null);
                              setCustomReleaseDistPos(null);
                              setCustomPttReleaseLabelPositions({});
                              setCustomPttLatestLabelPositions({});
                              setCustomPttReleaseDistPositions({});
                              setCustomPttCampDistPositions({});
                              setCustomPttInterDistPositions({});
                            }}
                            className="flex items-center gap-1 px-1.5 py-0.5 hover:bg-white/20 rounded text-[11px] font-medium transition-colors text-amber-300 hover:text-amber-200"
                            title={reportLanguage === 'en' ? 'Reset dragged label positions' : 'إعادة ضبط مواضع التسميات المسحوبة'}
                          >
                            <RotateCcw size={12} />
                            <span>{reportLanguage === 'en' ? 'Reset Labels' : 'إعادة التسميات'}</span>
                          </button>
                        </>
                      )}
                      <div className="w-px h-3.5 bg-white/25 mx-0.5" />
                      {/* Save Map Config for Current ID */}
                      <button
                        type="button"
                        onClick={saveConfigForCurrentId}
                        className={`flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-bold transition-colors text-white ${
                          justSavedPerId === selectedPttId
                            ? 'bg-teal-500'
                            : 'bg-emerald-600 hover:bg-emerald-500'
                        }`}
                        title={reportLanguage === 'en' ? `Save map layout, labels, zoom & styles for ID ${selectedPttId}` : `حفظ إعدادات الخريطة والتسميات والزوم للجهاز ${selectedPttId}`}
                      >
                        {justSavedPerId === selectedPttId ? <Check size={12} /> : <Save size={12} />}
                        <span>
                          {justSavedPerId === selectedPttId
                            ? (reportLanguage === 'en' ? `Saved (${selectedPttId})` : `تم الحفظ (${selectedPttId})`)
                            : (reportLanguage === 'en' ? `Save (${selectedPttId})` : `حفظ (${selectedPttId})`)}
                        </span>
                      </button>
                      <div className="w-px h-3.5 bg-white/25 mx-0.5" />
                      {/* Layer Quick Switcher */}
                      <div className="relative">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setShowLayerMenu(prev => !prev);
                          }}
                          className={`flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-medium transition-colors text-white ${
                            showLayerMenu ? 'bg-brand-600' : 'hover:bg-white/20'
                          }`}
                          title={reportLanguage === 'en' ? 'Map Layers' : 'تغيير نوع الخريطة'}
                        >
                          <Layers size={13} />
                          <span>{reportLanguage === 'en' ? 'Layers' : 'الطبقات'}</span>
                        </button>
                        {showLayerMenu && (
                          <div 
                            className="absolute bottom-full left-0 mb-1.5 bg-slate-900/95 backdrop-blur-md border border-slate-700 rounded-lg p-1.5 shadow-2xl min-w-[175px] space-y-1 z-[1100]"
                            style={{
                              direction: reportLanguage === 'ar' ? 'rtl' : 'ltr',
                              textAlign: reportLanguage === 'ar' ? 'right' : 'left'
                            }}
                            onClick={(e) => e.stopPropagation()}
                          >
                            <div className="text-[10px] font-bold text-gray-400 px-2 py-0.5 border-b border-slate-800">
                              {reportLanguage === 'en' ? 'Base Map Type:' : 'نوع الخريطة (Base Map):'}
                            </div>
                            {[
                              { id: 'google_hybrid', name: reportLanguage === 'en' ? 'Google Hybrid' : 'جوجل هجين (Google Hybrid)' },
                              { id: 'google_roadmap', name: reportLanguage === 'en' ? 'Google Roadmap' : 'جوجل شوارع (Google Roadmap)' },
                              { id: 'google_satellite', name: reportLanguage === 'en' ? 'Google Satellite' : 'جوجل أقمار (Google Satellite)' },
                              { id: 'scienceterrain', name: reportLanguage === 'en' ? 'Esri Satellite' : 'أقمار Esri (Esri Satellite)' },
                              { id: 'roadmap', name: 'OpenStreetMap' }
                            ].map(l => (
                              <button
                                key={l.id}
                                type="button"
                                onClick={() => {
                                  setActiveBaseLayer(l.id as any);
                                  setShowLayerMenu(false);
                                }}
                                className={`w-full text-right px-2 py-1 text-[11px] rounded flex items-center justify-between transition-colors ${
                                  activeBaseLayer === l.id 
                                    ? 'bg-brand-600 text-white font-bold' 
                                    : 'text-gray-200 hover:bg-slate-800'
                                }`}
                              >
                                <span>{l.name}</span>
                                {activeBaseLayer === l.id && <Check size={12} />}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>

                  </div>
                )}

                {/* ─── MAP OVERLAYS (MATCHING REFERENCE DESIGN) ──────────────────── */}

                {/* Top-Left Inset: Country Silhouette Locator Map & Exact Bird Position */}
                {mapElements.miniMap?.visible !== false && (
                  <div className="absolute top-2 left-2 z-[1000] bg-white/95 backdrop-blur-sm border border-gray-400 rounded-md p-1 shadow-md w-[138px] pointer-events-none select-none">
                    <div className="relative w-full h-[76px] flex items-center justify-center bg-stone-50 border border-gray-200 rounded overflow-hidden">
                      {/* Automatically detected Country Name on top-left of this mini map */}
                      <div 
                        className="absolute top-1 left-1.5 z-10 px-1.5 py-0.5 rounded text-[8.5px] font-bold text-[#881337] bg-white/90 border border-[#881337]/25 shadow-2xs leading-none select-none pointer-events-none"
                        style={{ fontFamily: "'Cairo', 'Tajawal', 'Segoe UI', Arial, sans-serif" }}
                      >
                        {detectedCountryName}
                      </div>

                      {insetMapData.svgPath ? (
                        <svg viewBox={insetMapData.viewBox} className="w-full h-full">
                          {/* Country Silhouette Border */}
                          <path
                            d={insetMapData.svgPath}
                            fill="#fdfbf7"
                            fillRule="evenodd"
                            stroke="#881337"
                            strokeWidth="1.1"
                            strokeLinejoin="round"
                          />
                          {/* Red Location Point & Transmitter ID Callout Badge */}
                          {(() => {
                            const pttLabel = reportSubject.active ? reportSubject.active.platform_id : reportSubject.display.mapChipLabel;
                            const labelW = Math.max(28, pttLabel.length * 5.2 + 6);
                            const labelH = 10;
                            const badgeX = Math.max(labelW / 2 + 2, Math.min(140 - labelW / 2 - 2, insetMapData.birdPoint.x));
                            const isNearTop = insetMapData.birdPoint.y < 16;
                            const badgeY = isNearTop ? insetMapData.birdPoint.y + 4.5 : insetMapData.birdPoint.y - 12.5;

                            return (
                              <g>
                                {/* Pointer triangle connecting badge to exact point */}
                                <polygon 
                                  points={
                                    isNearTop
                                      ? `${insetMapData.birdPoint.x - 2},${badgeY} ${insetMapData.birdPoint.x + 2},${badgeY} ${insetMapData.birdPoint.x},${insetMapData.birdPoint.y + 1}`
                                      : `${insetMapData.birdPoint.x - 2},${badgeY + labelH} ${insetMapData.birdPoint.x + 2},${badgeY + labelH} ${insetMapData.birdPoint.x},${insetMapData.birdPoint.y - 1}`
                                  } 
                                  fill="#881337" 
                                />

                                {/* Transmitter ID Badge */}
                                <rect 
                                  x={badgeX - labelW / 2} 
                                  y={badgeY} 
                                  width={labelW} 
                                  height={labelH} 
                                  rx="2" 
                                  fill="#ffffff" 
                                  stroke="#881337" 
                                  strokeWidth="0.8" 
                                />
                                <text 
                                  x={badgeX} 
                                  y={badgeY + labelH / 2 + 0.6} 
                                  textAnchor="middle" 
                                  dominantBaseline="middle" 
                                  fontSize="6.8" 
                                  fontWeight="bold" 
                                  fontFamily="'Segoe UI', Roboto, monospace, sans-serif" 
                                  fill="#881337"
                                >
                                  {pttLabel}
                                </text>

                                {/* Red GPS Point with halo */}
                                <circle 
                                  cx={insetMapData.birdPoint.x} 
                                  cy={insetMapData.birdPoint.y} 
                                  r="4.2" 
                                  fill="#dc2626" 
                                  opacity="0.35" 
                                />
                                <circle 
                                  cx={insetMapData.birdPoint.x} 
                                  cy={insetMapData.birdPoint.y} 
                                  r="2.5" 
                                  fill="#dc2626" 
                                  stroke="#ffffff" 
                                  strokeWidth="0.8" 
                                />
                              </g>
                            );
                          })()}
                        </svg>
                      ) : (
                        <div className="text-[10px] text-gray-500 font-bold">{detectedCountryName}</div>
                      )}
                    </div>
                  </div>
                )}

                {/* Top-Right: GIS North Arrow Symbol */}
                {sectionVisibility.northArrow && mapElements.northArrow?.visible !== false && (
                  <div className="absolute top-2.5 right-3 z-[1000] flex flex-col items-center pointer-events-none drop-shadow">
                    <svg width="18" height="26" viewBox="0 0 20 30" fill="none">
                      <polygon points="10,0 0,26 10,20" fill="#ffffff" stroke="#000000" strokeWidth="1" />
                      <polygon points="10,0 20,26 10,20" fill="#111827" stroke="#000000" strokeWidth="1" />
                    </svg>
                    <span className="text-[11px] font-black text-white font-mono leading-none mt-0.5">N</span>
                  </div>
                )}

                {/* Dynamic GIS Graticule Grid Lines & Perimeter Coordinate Labels (Move smoothly with map pan/zoom) */}
                {showGraticule && mapDisplayMode !== 'snapshot' && (
                  <>
                    {/* Graticule Grid Lines (Thin, elegant, semi-transparent dashed lines across map) */}
                    <svg className="absolute inset-0 w-full h-full pointer-events-none z-[450]" style={{ display: 'block' }}>
                      {/* Horizontal Latitude Lines */}
                      {graticuleData.latLines.map(l => (
                        <line
                          key={`grat-line-lat-${l.lat}`}
                          x1="0"
                          y1={l.y}
                          x2="100%"
                          y2={l.y}
                          stroke="rgba(255, 255, 255, 0.4)"
                          strokeWidth="1"
                          strokeDasharray="4 6"
                        />
                      ))}
                      {/* Vertical Longitude Lines */}
                      {graticuleData.lonLines.map(l => (
                        <line
                          key={`grat-line-lon-${l.lon}`}
                          x1={l.x}
                          y1="0"
                          x2={l.x}
                          y2="100%"
                          stroke="rgba(255, 255, 255, 0.4)"
                          strokeWidth="1"
                          strokeDasharray="4 6"
                        />
                      ))}
                    </svg>

                    {/* Top Longitude Labels (Follow vertical meridian lines across the top frame) */}
                    {graticuleData.lonLines.length > 0 ? (
                      graticuleData.lonLines.map(l => {
                        // Prevent overlap with top-left locator map (w=138px + margin = 145px) and top-right north arrow
                        if (l.x < 145 || l.x > (graticuleData.width || 750) - 45) return null;
                        return (
                          <div
                            key={`grat-lbl-lon-${l.lon}`}
                            className="absolute top-1 z-[900] pointer-events-none select-none transition-none"
                            style={{ left: `${l.x - 40}px` }}
                          >
                            <svg width="80" height="16" viewBox="0 0 80 16" style={{ display: 'block' }}>
                              <rect x="0" y="0" width="80" height="16" rx="4" fill="rgba(0, 0, 0, 0.65)" />
                              <text x="40" y="8.5" textAnchor="middle" dy="0.3em" fill="#ffffff" fontSize="8" fontWeight="bold" fontFamily="monospace">
                                {l.label}
                              </text>
                            </svg>
                          </div>
                        );
                      })
                    ) : (
                      <div className="absolute top-1 left-38 z-[900] pointer-events-none select-none">
                        <svg width="80" height="16" viewBox="0 0 80 16" style={{ display: 'block' }}>
                          <rect x="0" y="0" width="80" height="16" rx="4" fill="rgba(0, 0, 0, 0.65)" />
                          <text x="40" y="8.5" textAnchor="middle" dy="0.3em" fill="#ffffff" fontSize="8" fontWeight="bold" fontFamily="monospace">
                            {graticuleLonLabel}
                          </text>
                        </svg>
                      </div>
                    )}

                    {/* Left Latitude Labels (Follow horizontal parallel lines down the left frame) */}
                    {graticuleData.latLines.length > 0 ? (
                      graticuleData.latLines.map(l => {
                        // Prevent labels from clipping off top or bottom frame
                        if (l.y < 22 || l.y > (graticuleData.height || 465) - 22) return null;
                        return (
                          <div
                            key={`grat-lbl-lat-${l.lat}`}
                            className="absolute left-1 z-[900] pointer-events-none select-none transition-none"
                            style={{ top: `${l.y - 8}px` }}
                          >
                            <svg width="74" height="16" viewBox="0 0 74 16" style={{ display: 'block' }}>
                              <rect x="0" y="0" width="74" height="16" rx="4" fill="rgba(0, 0, 0, 0.65)" />
                              <text x="37" y="8.5" textAnchor="middle" dy="0.3em" fill="#ffffff" fontSize="8.5" fontWeight="bold" fontFamily="monospace">
                                {l.label}
                              </text>
                            </svg>
                          </div>
                        );
                      })
                    ) : (
                      <>
                        <div className="absolute top-1/2 -translate-y-1/2 left-1 z-[900] pointer-events-none select-none">
                          <svg width="74" height="16" viewBox="0 0 74 16" style={{ display: 'block' }}>
                            <rect x="0" y="0" width="74" height="16" rx="4" fill="rgba(0, 0, 0, 0.65)" />
                            <text x="37" y="8.5" textAnchor="middle" dy="0.3em" fill="#ffffff" fontSize="8.5" fontWeight="bold" fontFamily="monospace">
                              {metrics.lLat ? `${Math.floor(metrics.lLat)}° 00.0000'N` : "47° 00.0000'N"}
                            </text>
                          </svg>
                        </div>
                        <div className="absolute bottom-10 left-1 z-[900] pointer-events-none select-none">
                          <svg width="74" height="16" viewBox="0 0 74 16" style={{ display: 'block' }}>
                            <rect x="0" y="0" width="74" height="16" rx="4" fill="rgba(0, 0, 0, 0.65)" />
                            <text x="37" y="8.5" textAnchor="middle" dy="0.3em" fill="#ffffff" fontSize="8.5" fontWeight="bold" fontFamily="monospace">
                              {metrics.lLat ? `${Math.floor(metrics.lLat) - 1}° 45.0000'N` : "46° 45.0000'N"}
                            </text>
                          </svg>
                        </div>
                      </>
                    )}

                    {/* Draggable Map Labels Overlay (Pointer-Events, Drag & Drop, Alt Snap, Geo Anchor) */}
                    <MapLabelsOverlay
                      labels={mapLabels}
                      onChangeLabels={setMapLabels}
                      mapInstance={mapInstance}
                      containerRef={mapContainerRef}
                      isExporting={isExportingPdf || isExportingPng}
                      language={reportLanguage}
                    />
                  </>
                )}

              </div>

              {/* Map Legend Bar */}
              {sectionVisibility.legendBar && (
                <div 
                  id="custom-map-legend-bar"
                  className="trk-legend relative group select-none transition-all flex-none"
                  style={{ direction: reportLanguage === 'ar' ? 'rtl' : 'ltr', margin: '4px 0 0 0', width: '100%', flex: 'none' }}
                >
                  <LegendBlock
                    store={legendStore}
                    lang={reportLanguage === 'ar' ? 'ar' : 'en'}
                    presence={presence}
                    extra={periodItems}
                    onEdit={isTableEditing ? () => setIsLegendEditorOpen(true) : undefined}
                  />
                </div>
              )}

            </div>

          </div>

          {/* 3. REPORT FOOTER (MODIFIABLE AND PERSONALIZED) */}
          {sectionVisibility.footer && (
            <footer className="trk-footer">
              <div className="flex items-center justify-between w-full" style={{ direction: 'rtl' }}>
                {/* Right Footer Text */}
                {isTableEditing ? (
                  <input
                    type="text"
                    value={customMetadata.footerRight}
                    onChange={(e) => setCustomMetadata({ ...customMetadata, footerRight: e.target.value })}
                    className="text-right border border-amber-300 rounded px-2 py-0.5 bg-amber-50/50 font-bold text-gray-700 text-[11.5px] w-[55%]"
                    title="تعديل نص التذييل الأيمن"
                  />
                ) : (
                  <span className="font-semibold text-[12px] text-gray-600">
                    {customMetadata.footerRight || 'المركز القطري لتكاثر الحبارى والصقور – كازاخستان'}
                  </span>
                )}

                {/* Left Footer Text */}
                {isTableEditing ? (
                  <input
                    type="text"
                    value={customMetadata.footerLeft}
                    onChange={(e) => setCustomMetadata({ ...customMetadata, footerLeft: e.target.value })}
                    className="text-left font-mono border border-amber-300 rounded px-2 py-0.5 bg-amber-50/50 font-bold text-gray-500 text-[10px] w-[40%]"
                    dir="ltr"
                    title="تعديل نص التذييل الأيسر"
                    placeholder="تذييل اختياري..."
                  />
                ) : customMetadata.footerLeft ? (
                  <span className="text-[11px] text-gray-400 font-mono" dir="ltr">
                    {customMetadata.footerLeft}
                  </span>
                ) : null}
              </div>
            </footer>
          )}

        </div>

      </div>

      {/* Telegram & WhatsApp Bot Bridge Modal */}
      <BotReportBridgeModal
        isOpen={isBotModalOpen}
        onClose={() => setIsBotModalOpen(false)}
        onApplyCommand={handleApplyBotCommand}
        onGeneratePdfBlob={handleGeneratePdfBlob}
      />

      {/* ─── MODAL: FULL MAP LEGEND EDITOR DIALOG ──────────────────────────── */}
      {isLegendEditorOpen && (
        <div 
          className="fixed inset-0 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4 z-[1200] no-print no-export"
          onClick={() => setIsLegendEditorOpen(false)}
        >
          <div 
            className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl border border-gray-200 dark:border-slate-800 w-full max-w-xl max-h-[85vh] flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-150"
            style={{ direction: reportLanguage === 'ar' ? 'rtl' : 'ltr' }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="px-5 py-3.5 border-b border-gray-200 dark:border-slate-800 flex items-center justify-between bg-gray-50/80 dark:bg-slate-800/60">
              <div className="flex items-center gap-2">
                <Palette size={18} className="text-amber-600 dark:text-amber-400" />
                <h3 className="text-sm font-bold text-gray-900 dark:text-gray-100">
                  {reportLanguage === 'ar' ? 'تعديل عناصر مفتاح الخريطة (Legend)' : 'Map Legend Editor'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setIsLegendEditorOpen(false)}
                className="p-1 rounded-lg text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            {/* Modal Body: LegendEditorPanel (Pass 7 Single Source of Truth) */}
            <div className="flex-1 overflow-y-auto p-4">
              <LegendEditorPanel
                store={legendStore}
                lang={reportLanguage === 'ar' ? 'ar' : 'en'}
                presence={presence}
                extra={periodItems}
                onDone={() => setIsLegendEditorOpen(false)}
              />
            </div>
          </div>
        </div>
      )}

      {/* On-map Debug chip for ?debug=track */}
      {isDebugTrack && (
        <div
          style={{
            position: 'fixed',
            left: 12,
            bottom: 12,
            zIndex: 9999,
            font: '11px/1.4 monospace',
            color: '#fff',
            background: 'rgba(0,0,0,0.85)',
            padding: '6px 10px',
            borderRadius: 6,
            pointerEvents: 'none',
            boxShadow: '0 2px 8px rgba(0,0,0,0.3)'
          }}
        >
          {`TRACK total ${reportFixes.length} · shown ${reportFixes.length} · ptt ${selectedPttId}`}
        </div>
      )}

      {/* Multi-Report Collection Management Modal */}
      {isCollectionsOpen && (
        <ReportBookManager
          onGetCurrentPdfBlob={getCurrentPdfBlob}
          coverNodeRef={coverPageRef}
          currentBirdLabel={displayTransmitterLabel || selectedPttId || 'Bird'}
          currentBirdId={selectedPttId ?? ''}
          currentBirdRing={customMetadata.birdRing || 'NA'}
          currentRegion={currentRegionValue}
          currentLocation={currentLocationValue}
          inline={false}
          onBeforeExport={handleBeforeExport}
          onClose={() => setIsCollectionsOpen(false)}
        />
      )}

      {/* Cover Page offscreen container for Multi-Report Export */}
      <div
        id="cover-page-offscreen-wrapper"
        style={{
          position: 'fixed',
          top: -10000,
          left: -10000,
          width: 1122,
          height: 885,
          overflow: 'hidden',
          pointerEvents: 'none',
          zIndex: -9999,
        }}
      >
        <CoverPage
          ref={coverPageRef}
          title={coverTitle}
          issueDate={coverDate}
          pageCount={coverCount || effectiveCoverPages.length}
          pages={effectiveCoverPages}
          category={coverCategory}
          language={reportLanguage}
          activeBirdId={selectedPttId ?? ''}
          activeBirdRegion={currentRegionValue}
          activeBirdLocation={currentLocationValue}
          logoLeftUrl={logoLeftUrl}
          logoRightUrl={logoRightUrl}
          logoLeftHeight={logoLeftHeight}
          logoLeftWidth={logoLeftWidth}
          logoRightHeight={logoRightHeight}
          logoRightWidth={logoRightWidth}
          notes={coverNotes}
          onNotesChange={(n) => {
            setCoverNotes(n);
            try { localStorage.setItem('hbtrack_cover_notes', n); } catch {}
          }}
          isEditable={true}
        />
      </div>

      {/* Cover Page Interactive Modal Preview (Allows viewing and modifying notes & layout) */}
      {isCoverPreviewOpen && (
        <div 
          className="fixed inset-0 z-[9999] bg-black/75 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto"
          onClick={() => setIsCoverPreviewOpen(false)}
        >
          <div 
            className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl border border-gray-200 dark:border-slate-700 overflow-hidden max-w-[95vw] max-h-[95vh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="flex items-center justify-between px-6 py-3 border-b border-gray-200 dark:border-slate-800 bg-gray-50 dark:bg-slate-800/60">
              <div className="flex items-center gap-2">
                <BookOpen size={18} className="text-brand-600" />
                <span className="font-bold text-sm text-gray-900 dark:text-white">
                  {reportLanguage === 'ar' ? 'معاينة غلاف التقرير المجمع وتعديل الملاحظات' : 'Multi-PTT Cover Page Preview & Notes'}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setIsCoverPreviewOpen(false)}
                className="p-1.5 rounded-lg text-gray-400 hover:text-gray-700 dark:hover:text-white hover:bg-gray-200 dark:hover:bg-slate-700 transition-colors"
                title="إغلاق"
              >
                <X size={18} />
              </button>
            </div>

            {/* Modal Body with Zoom / Fit container */}
            <div className="p-4 overflow-auto flex-1 flex justify-center bg-slate-100 dark:bg-slate-950">
              <div style={{ transform: 'scale(0.85)', transformOrigin: 'top center', marginBottom: -90 }}>
                <CoverPage
                  title={coverTitle}
                  issueDate={coverDate}
                  pageCount={coverCount || effectiveCoverPages.length}
                  pages={effectiveCoverPages}
                  category={coverCategory}
                  language={reportLanguage}
                  activeBirdId={selectedPttId ?? ''}
                  activeBirdRegion={currentRegionValue}
                  activeBirdLocation={currentLocationValue}
                  logoLeftUrl={logoLeftUrl}
                  logoRightUrl={logoRightUrl}
                  logoLeftHeight={logoLeftHeight}
                  logoLeftWidth={logoLeftWidth}
                  logoRightHeight={logoRightHeight}
                  logoRightWidth={logoRightWidth}
                  notes={coverNotes}
                  onNotesChange={(n) => {
                    setCoverNotes(n);
                    try { localStorage.setItem('hbtrack_cover_notes', n); } catch {}
                  }}
                  isEditable={true}
                />
              </div>
            </div>

            {/* Modal Footer */}
            <div className="px-6 py-3 border-t border-gray-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center justify-between">
              <span className="text-xs text-gray-500">
                {reportLanguage === 'ar' ? 'الملاحظات تُحفظ تلقائياً وتظهر على الغلاف عند التصدير' : 'Notes are auto-saved and appear on the cover page upon export'}
              </span>
              <button
                type="button"
                onClick={() => setIsCoverPreviewOpen(false)}
                className="px-4 py-1.5 bg-brand-600 hover:bg-brand-700 text-white rounded-lg text-xs font-bold shadow-xs transition-colors"
              >
                {reportLanguage === 'ar' ? 'حفظ وإغلاق' : 'Save & Close'}
              </button>
            </div>
          </div>
        </div>
      )}

      </div>

    </div>
  );
};
