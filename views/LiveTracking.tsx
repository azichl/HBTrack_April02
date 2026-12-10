import React, { Component, useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { Layers, CircleDot, CheckCircle2, Check, ChevronDown, CloudSun, Search, Maximize, Minimize, Battery, Clock, Map as MapIcon, Wind, History, GripHorizontal, Cloud, X, Satellite, Calendar, ThermometerSun, Radio, Navigation, Globe, MapPin, ExternalLink, Loader2, Sparkles, BrainCircuit, Crosshair, Languages, Ruler, Trash2, PieChart as PieChartIcon, Droplets, SlidersHorizontal, Tent, Compass, FileSpreadsheet, Route } from 'lucide-react';
import { MapContainer, TileLayer, Marker, Popup, ZoomControl, ScaleControl, useMapEvents, Tooltip, useMap, Polyline, CircleMarker, GeoJSON } from 'react-leaflet';
import { PieChart, Pie, Cell, Tooltip as RechartsTooltip, ResponsiveContainer } from 'recharts';
import L from 'leaflet';
import html2canvas from 'html2canvas';
import { useAppStore } from '../store/appStore';
import { Transmitter } from '../types';
import { FIXED_FIELD_CAMPS } from '../constants';
import { formatDateTime, formatUtcDateTime, formatBattery, getYearMonthKey, getCurrentYearMonthKey, safeParseTimestamp, classifyLocationType, isHighQualityFix, isValidCoordinate, findBirdForTransmitter, isBirdLinkedToTransmitter, parseReleaseDateMs } from '../utils/formatting';
import { splitGroundSegments, reconstructTrackSegments } from '../utils/gpxParser';
import { canonType, mapLayers, haversineKm, type TypeFilter, type Fix } from '../utils/positionsEngine';
import { ALL_LIVE_MAP_STATUSES, isVisibleOnLiveMap, type LiveMapStatusKey } from '../utils/statusCalculator';
import { fetchLSTData } from '../utils/weatherService';
import { getHistoricalPositions } from '../services/firestoreService';
import { fetchAllLayers } from '../services/qgisLayerService';
import { HistoryTrackLayer } from '../src/components/map/HistoryTrackLayer';
import { SmoothCtrlZoom } from '../src/components/map/SmoothCtrlZoom';
import { orderLine } from '../src/features/track-order/orderLine';
import { normalizeFixes, isChronological, diagnoseOrder, popupTimes, parseUtc, type TimedFix } from '../src/features/track-order/fixTime';
import { normalizeHistoryFixes } from '../src/features/track-order/useHistoryFixes';
import { buildDerivedLatestPosition } from '../src/utils/resolveLatestTransmitterFix';
import {
  DEFAULT_WEATHER_LAYER_OPACITY,
  WEATHER_OPACITY_PRESETS,
  computeWeatherTileLayerOpacities,
} from '../src/utils/weatherLayerOpacity';
import Draggable from 'react-draggable';
import { mark } from '../src/diagnostics/bootProfiler';

const DraggableComponent = Draggable as any;
// Use exact user-requested hex colors for the map markers, adjusted size
const createSvgIcon = (colorHex: string) => {
  return L.divIcon({
    className: 'bg-transparent hb-strict-icon',
    html: `<div style="position: relative; width: 21px; height: 35px; pointer-events: none;">
             <img src="https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.7.1/images/marker-shadow.png" style="position: absolute; top: 0; left: 0; width: 35px; height: 35px; pointer-events: none;" />
             <svg width="21" height="35" viewBox="0 0 25 41" xmlns="http://www.w3.org/2000/svg" style="position: absolute; top: 0; left: 0; z-index: 10; pointer-events: none;">
               <path d="M12.5 0C5.596 0 0 5.596 0 12.5C0 21.875 12.5 41 12.5 41C12.5 41 25 21.875 25 12.5C25 5.596 19.404 0 12.5 0Z" fill="${colorHex}" stroke="#000000" stroke-width="1.5" stroke-opacity="0.3" style="pointer-events: visiblePainted; cursor: pointer;" />
               <circle cx="12.5" cy="12.5" r="5" fill="#ffffff" opacity="0.8" style="pointer-events: visiblePainted; cursor: pointer;" />
             </svg>
           </div>`,
    iconSize: [21, 35],
    iconAnchor: [10.5, 35],
    popupAnchor: [1, -28]
  });
};

const greenIcon = createSvgIcon('#22c55e');
const orangeIcon = createSvgIcon('#f97316');
const yellowIcon = createSvgIcon('#eab308');
const blackIcon = createSvgIcon('#0f172a');
const redIcon = createSvgIcon('#dc2626');
const blueIcon = createSvgIcon('#3b82f6');

// Helper to select icon based on derived_status
const getStatusIcon = (status: string) => {
    if (status === 'Active' || status === 'active') return greenIcon;
    if (status === 'Potential Mortality') return orangeIcon;
    if (status === 'Static test') return yellowIcon;
    if (status === 'Inactive' || status === 'inactive') return blackIcon;
    if (status === 'Dead' || status === 'dead') return redIcon;
    return blackIcon;
};

// Custom Target Icon (White circle with blue border and blue dot)
const targetIcon = L.divIcon({
  className: 'bg-transparent',
  html: `<div class="w-5 h-5 bg-white rounded-full border-2 border-blue-500 flex items-center justify-center shadow-md">
           <div class="w-2 h-2 bg-blue-600 rounded-full"></div>
         </div>`,
  iconSize: [20, 20],
  iconAnchor: [10, 10]
});

// Measurement Tool Icons
const measureDotIcon = L.divIcon({
    className: 'bg-transparent',
    html: `<div class="w-3 h-3 bg-white rounded-full border-2 border-yellow-500 shadow-sm"></div>`,
    iconSize: [12, 12],
    iconAnchor: [6, 6]
});

const measureEndIcon = L.divIcon({
    className: 'bg-transparent',
    html: `<div class="w-4 h-4 bg-yellow-500 rounded-full border-2 border-white shadow-md flex items-center justify-center">
             <div class="w-1 h-1 bg-white rounded-full"></div>
           </div>`,
    iconSize: [16, 16],
    iconAnchor: [8, 8]
});

// Fixed Field Camp Icon Helper — only the 38x38 camp circle itself captures clicks (not the label or surrounding area)
const createCampIcon = (campName: string) => L.divIcon({
  className: 'bg-transparent hb-strict-icon',
  html: `<div style="position: relative; width: 38px; height: 38px; pointer-events: none; user-select: none;">
           <div style="
             position: relative;
             width: 38px;
             height: 38px;
             border-radius: 50%;
             background: linear-gradient(135deg, #10b981 0%, #047857 100%);
             border: 2.5px solid #ffffff;
             box-shadow: 0 4px 12px rgba(0,0,0,0.45);
             display: flex;
             align-items: center;
             justify-content: center;
             color: #ffffff;
             pointer-events: auto;
             cursor: pointer;
             transition: transform 0.15s ease;
           ">
             <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="pointer-events: none;">
               <path d="M19 20 10 4 1 20h18Z" fill="#34d399" fill-opacity="0.35"/>
               <path d="M10 4 23 20"/>
               <path d="m10 4 4.5 16"/>
             </svg>
             <div style="position: absolute; top: -1px; right: -1px; width: 10px; height: 10px; border-radius: 50%; background: #34d399; border: 1.5px solid #ffffff; pointer-events: none;"></div>
           </div>
           <div style="
             position: absolute;
             top: 41px;
             left: 50%;
             transform: translateX(-50%);
             background: rgba(15, 23, 42, 0.94);
             color: #ffffff;
             padding: 2px 7px;
             border-radius: 6px;
             font-size: 11px;
             font-weight: 700;
             white-space: nowrap;
             box-shadow: 0 2px 6px rgba(0,0,0,0.4);
             border: 1px solid rgba(255,255,255,0.25);
             font-family: 'Sakkal Majalla', sans-serif;
             direction: rtl;
             line-height: 1.2;
             pointer-events: none;
           ">
             ${campName}
           </div>
         </div>`,
  iconSize: [38, 38],
  iconAnchor: [19, 19],
  popupAnchor: [0, -22]
});

// Helper to parse various coordinate formats (HDD, HDMM, HDMS)
const parseFlexibleCoordinates = (input: string): { lat: number, lon: number } | null => {
    const s = input.trim().toUpperCase();
    
    // 1. Try Decimal pair (HDD) - strict pairs
    // Matches: "12.34, 56.78" or "12.34 56.78"
    const hddRegex = /^(-?\d+(?:\.\d+)?)[,\s]+(-?\d+(?:\.\d+)?)$/;
    const hddMatch = s.match(hddRegex);
    if (hddMatch) {
        const lat = parseFloat(hddMatch[1]);
        const lon = parseFloat(hddMatch[2]);
        if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) return { lat, lon };
    }

    // 2. Try DMM/DMS with delimiters
    let parts: string[] = [];
    
    // Split by comma if present
    if (s.includes(',')) {
        parts = s.split(',');
    } else {
        // Split by N/S if present (Lat separator)
        // Matches " ... N ... "
        const match = s.match(/([NS])[\s,]*(.*)/);
        if (match) {
            const splitIdx = s.indexOf(match[1]) + 1;
            parts = [s.substring(0, splitIdx), s.substring(splitIdx)];
        }
    }

    if (parts.length !== 2) return null;

    const parsePart = (p: string) => {
        p = p.trim();
        let sign = 1;
        if (/[SW]/.test(p)) sign = -1;
        
        // Extract numbers
        const nums = p.match(/(\d+(?:\.\d+)?)/g);
        if (!nums) return NaN;
        
        const vals = nums.map(Number);
        let val = 0;
        
        if (vals.length === 3) {
            // DMS: D M S
            val = vals[0] + vals[1]/60 + vals[2]/3600;
        } else if (vals.length === 2) {
            // DMM: D M
            val = vals[0] + vals[1]/60;
        } else if (vals.length === 1) {
            // HDD with direction letter
            val = vals[0];
        } else {
            return NaN;
        }
        return val * sign;
    };

    const lat = parsePart(parts[0]);
    const lon = parsePart(parts[1]);

    if (!isNaN(lat) && !isNaN(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
        return { lat, lon };
    }

    return null;
};


const WEATHER_API_KEY = 'c748a0edae0f262b7a5405b65c42eac9';
const METEOBLUE_API_KEY = 'eMGFsQTKiUP31Yq0';

// Component to fly to selected bird or searched location
const MapController = ({ 
    selectedPos, 
    customFlyTo 
}: { 
    selectedPos: { lat: number, lon: number, transmitter_id?: any } | null, 
    customFlyTo: { lat: number, lon: number } | null 
}) => {
    const map = useMap();
    const lastFlownKeyRef = useRef<string | null>(null);
    const lastCustomFlyToRef = useRef<string | null>(null);
    
    useEffect(() => {
        if (selectedPos) {
            const posKey = `${selectedPos.transmitter_id || ''}_${selectedPos.lat}_${selectedPos.lon}`;
            if (lastFlownKeyRef.current !== posKey) {
                lastFlownKeyRef.current = posKey;
                map.flyTo([selectedPos.lat, selectedPos.lon], 9, { animate: true });
            }
        } else {
            lastFlownKeyRef.current = null;
        }
    }, [selectedPos, map]);

    useEffect(() => {
        if (customFlyTo) {
            const customKey = `${customFlyTo.lat}_${customFlyTo.lon}`;
            if (lastCustomFlyToRef.current !== customKey) {
                lastCustomFlyToRef.current = customKey;
                map.flyTo([customFlyTo.lat, customFlyTo.lon], 10, { animate: true });
            }
        } else {
            lastCustomFlyToRef.current = null;
        }
    }, [customFlyTo, map]);

    return null;
};

// Ensures Leaflet recalculates dimensions when returning to tracking tab
const MapResizeHandler = ({ viewMode }: { viewMode: string }) => {
    const map = useMap();
    useEffect(() => {
        if (viewMode === 'tracking') {
            const timer = setTimeout(() => {
                map.invalidateSize();
            }, 100);
            return () => clearTimeout(timer);
        }
    }, [viewMode, map]);
    return null;
};





// Handles clicking on map to close dropdowns and handle left-click interactions
const MapEventsHandler = ({ 
    closeDropdowns, 
    onWeatherClick, 
    activeWeatherLayer,
    onMapClick,
    onContextMenu,
    setSharedMapCenter,
    setSharedMapZoom
}: { 
    closeDropdowns: () => void; 
    onWeatherClick: (e: L.LeafletMouseEvent) => void; 
    activeWeatherLayer: string;
    onMapClick: (e: L.LeafletMouseEvent) => void;
    onContextMenu: (e: L.LeafletMouseEvent) => void;
    setSharedMapCenter?: (center: [number, number]) => void;
    setSharedMapZoom?: (zoom: number) => void;
}) => {
    const moveTimeoutRef = useRef<any>(null);

    useMapEvents({
        click: (e) => {
            closeDropdowns();
            if (activeWeatherLayer === 'temp_new') {
                onWeatherClick(e);
            } else {
                onMapClick(e);
            }
        },
        contextmenu: (e) => {
            closeDropdowns();
            onContextMenu(e); 
        },
        moveend: (e) => {
            if (setSharedMapCenter && setSharedMapZoom) {
                if (moveTimeoutRef.current) clearTimeout(moveTimeoutRef.current);
                moveTimeoutRef.current = setTimeout(() => {
                    const map = e.target;
                    const c = map.getCenter();
                    const z = map.getZoom();
                    setSharedMapCenter([c.lat, c.lng]);
                    setSharedMapZoom(z);
                }, 300);
            }
        }
    });

    return null;
};

// Helper Component to fetch and display local time for a coordinate
const LocationTimestamp = ({ timestamp, lat, lon, fallbackTimeZone }: { timestamp: string, lat: number, lon: number, fallbackTimeZone: string }) => {
    const [timeData, setTimeData] = useState<{ formatted: string, tz: string } | null>(null);

    // Compute instant geographic solar local time from longitude coordinates
    const getSolarLocalTime = (ts: string, longitude: number) => {
        try {
            let parsed = ts;
            if (!parsed.endsWith('Z') && !parsed.match(/[+-]\d{2}:?\d{2}$/)) {
                parsed = parsed.replace(' ', 'T') + 'Z';
            }
            const dt = new Date(parsed);
            if (isNaN(dt.getTime())) return { formatted: '-', label: 'UTC' };

            const offsetHours = Math.round(longitude / 15);
            const localMs = dt.getTime() + (offsetHours * 3600000);
            const localDt = new Date(localMs);

            const pad = (n: number) => String(n).padStart(2, '0');
            const formatted = `${pad(localDt.getUTCDate())}/${pad(localDt.getUTCMonth() + 1)}/${localDt.getUTCFullYear()} ${pad(localDt.getUTCHours())}:${pad(localDt.getUTCMinutes())}:${pad(localDt.getUTCSeconds())}`;
            const sign = offsetHours >= 0 ? '+' : '';
            const label = `Local (UTC${sign}${offsetHours})`;
            return { formatted, label };
        } catch {
            return { formatted: '-', label: 'UTC' };
        }
    };

    const solarTime = getSolarLocalTime(timestamp, lon);
    
    // Convert to local time explicitly
    const offsetHours = Math.round(lon / 15);
    const tzSign = offsetHours >= 0 ? '+' : '-';
    const displayLabel = `Local: UTC${tzSign}${Math.abs(offsetHours)}`;

    return (
        <div className="flex flex-col items-end leading-tight min-w-[120px]">
            <span className="font-medium text-gray-800">{solarTime.formatted}</span>
            <span className="text-[9px] text-brand-600 font-medium tracking-tight">{displayLabel}</span>
        </div>
    );
};

// Component for Popup with LST Data Fetching
const LSTPopupContent = ({ 
  lat, 
  lon, 
  timestamp, 
  fixDate,
  messageDate,
  usedFallback,
  pttId, 
  color, 
  type, 
  timeZone,
  locationClass,
  errorRadiusM,
  delay
}: { 
  lat: number; 
  lon: number; 
  timestamp: string; 
  fixDate?: string;
  messageDate?: string | null;
  usedFallback?: boolean;
  pttId: string; 
  color: string; 
  type?: string; 
  timeZone: string;
  locationClass?: string | null;
  errorRadiusM?: number;
  delay?: number | string;
}) => {
  const [data, setData] = useState<{
    airTemp: number | null;
    soilTemp: number | null;
    temp: number | null;
    loading: boolean;
    source?: string;
    timezone?: string;
  }>({ airTemp: null, soilTemp: null, temp: null, loading: true });

  const pTimes = useMemo(() => popupTimes({
    t: parseUtc(fixDate || timestamp) ?? Date.now(),
    messageT: messageDate ? parseUtc(messageDate) : null,
    usedFallback: !!usedFallback,
  }), [fixDate, timestamp, messageDate, usedFallback]);

  const weatherTime = pTimes.fixUtc ? new Date(pTimes.fixUtc.replace(' ', 'T') + 'Z').toISOString() : timestamp;

  useEffect(() => {
    let isMounted = true;
    const fetchData = async () => {
      const result = await fetchLSTData(lat, lon, weatherTime);
      if (isMounted) {
        if (result) {
          setData({
            airTemp: result.airTemp,
            soilTemp: result.soilTemp,
            temp: result.temp,
            loading: false,
            source: result.source,
            timezone: result.timezone
          });
        } else {
          setData({ airTemp: null, soilTemp: null, temp: null, loading: false });
        }
      }
    };
    fetchData();
    return () => { isMounted = false; };
  }, [lat, lon, weatherTime]);

  const formatDM = (val: number, isLat: boolean) => {
    const abs = Math.abs(val || 0);
    const deg = Math.floor(abs);
    const min = (abs - deg) * 60;
    const dir = isLat ? (val >= 0 ? "N" : "S") : (val >= 0 ? "E" : "W");
    return `${deg}° ${min.toFixed(3)}' ${dir}`;
  };

  const formatDMS = (val: number, isLat: boolean) => {
    const abs = Math.abs(val || 0);
    const deg = Math.floor(abs);
    const min = Math.floor((abs - deg) * 60);
    const sec = ((abs - deg) * 60 - min) * 60;
    const dir = isLat ? (val >= 0 ? "N" : "S") : (val >= 0 ? "E" : "W");
    return `${deg}° ${min}' ${sec.toFixed(1)}" ${dir}`;
  };

  const hddStr = `${lat?.toFixed(5)}, ${lon?.toFixed(5)}`;
  const hdmmStr = `${formatDM(lat, true)}  ${formatDM(lon, false)}`;
  const hdmsStr = `${formatDMS(lat, true)}  ${formatDMS(lon, false)}`;

  const isGps = (type || '').toUpperCase() === 'GPS';
  const delayStr = pTimes.delayText || (delay !== undefined && delay !== null && delay !== ''
    ? typeof delay === 'number'
      ? delay >= 60 ? `+${(delay / 60).toFixed(1)} h` : `+${Math.round(delay)} m`
      : `+${delay}`
    : null);

  return (
    <div className="text-center p-1 min-w-[210px]" style={{ fontFamily: "'Sakkal Majalla', sans-serif" }}>
        <div className="flex items-center justify-center flex-wrap gap-1 mb-1">
             <div className="font-bold text-[14px]" style={{color: color}}>{pttId}</div>
             {type && (
                 <span className={`text-[10px] px-1.5 py-0.5 rounded font-semibold ${isGps ? 'bg-blue-100 text-blue-700' : 'bg-purple-100 text-purple-700'}`}>
                     {type}
                 </span>
             )}
             {!isGps && locationClass && (
                 <span className="text-[10px] px-1.5 py-0.5 rounded font-semibold bg-amber-100 text-amber-800">
                     Class {locationClass}
                 </span>
             )}
             {!isGps && typeof errorRadiusM === 'number' && errorRadiusM > 0 && (
                 <span className="text-[9px] px-1 py-0.5 rounded bg-gray-100 text-gray-600">
                     ±{Math.round(errorRadiusM)}m
                 </span>
             )}
        </div>
        <div className="text-[12px] font-semibold text-gray-800 border-b border-gray-100 pb-2 mb-2 leading-tight">
            <div className="text-[11px] font-mono text-slate-700">Fix time (UTC): {pTimes.fixUtc}</div>
            <div className="text-[10px] text-gray-500 font-normal mt-0.5">Local: {formatDateTime(pTimes.fixUtc, data.timezone || timeZone)}</div>
            {pTimes.receivedUtc && (
              <div className="text-[10px] font-mono text-slate-500 mt-0.5">Received (UTC): {pTimes.receivedUtc}</div>
            )}
            {delayStr && (
              <div className="text-[9px] text-brand-600 font-medium mt-0.5">Delay: {delayStr}</div>
            )}
        </div>
        
        <div className="bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 p-2 rounded text-left font-mono text-[10px] text-slate-700 dark:text-slate-300 mb-2 leading-relaxed">
            <div><span className="font-bold">HDD:</span> {hddStr}</div>
            <div><span className="font-bold">HDMM:</span> {hdmmStr}</div>
            <div><span className="font-bold">HDMS:</span> {hdmsStr}</div>
        </div>

        <div className="bg-gradient-to-br from-orange-50 to-orange-100 rounded-lg p-2.5 border border-orange-200">
            <div className="text-[11px] uppercase font-bold text-orange-800 mb-1.5 flex items-center justify-center gap-1">
                 <ThermometerSun size={12} />
                 Weather Context
            </div>
            {data.loading ? (
                <div className="flex items-center justify-center gap-2 py-2">
                     <div className="w-3 h-3 border-2 border-orange-300 border-t-orange-600 rounded-full animate-spin"></div>
                     <span className="text-xs text-orange-600 font-medium">Loading Data...</span>
                </div>
            ) : (data.airTemp !== null) ? (
                <div>
                  <div className="flex items-center justify-center my-1">
                    <div className="flex flex-col items-center">
                      <span className="text-[10px] uppercase font-bold text-gray-500">Air Temp (2m)</span>
                      <span className="text-2xl font-black text-orange-600 tracking-tight">{data.airTemp}°C</span>
                    </div>
                  </div>
                  <div className="text-[9px] text-orange-400 mt-1 opacity-80 text-center">
                    Source: {data.source || 'Open-Meteo'}
                  </div>
                </div>
            ) : (
                <div className="text-xs text-gray-400 py-1 text-center">Data Unavailable</div>
            )}
        </div>

        <div className="mt-2">
            <a
                href={`https://earth.google.com/web/search/${lat},${lon}`}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full py-1.5 bg-blue-50 text-blue-700 font-semibold rounded hover:bg-blue-100 transition-colors text-[10px] uppercase tracking-wide flex items-center justify-center gap-1 border border-blue-200"
            >
                <Globe size={12} /> Earth
            </a>
        </div>
    </div>
  );
};

const haversineDistMeters = (lat1: number, lon1: number, lat2: number, lon2: number) => {
    const R = 6371000;
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLon = (lon2 - lon1) * Math.PI / 180;
    const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
              Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
              Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
};

interface TransmitterMarkerProps {
    pos: any;
    transmitter: any;
    bird: any;
    timeZone: string;
    setSelectedTransmitterIds: (ids: string[]) => void;
    setShowHistory: (show: boolean) => void;
    setNavTarget?: (target: {id: string, lat: number, lon: number} | null) => void;
    isTrackingUser?: boolean;
    latestPositions?: any[];
    transmitters?: any[];
    birds?: any[];
    historyPaths?: any[];
    historyFixType?: string;
    isMeasuring?: boolean;
    onMeasurePoint?: (lat: number, lon: number) => void;
}

// Component to dynamically fetch and display 2-m Air Temp for the latest position
const LastFixAirTemp: React.FC<{ lat?: number; lon?: number; timestamp?: string }> = ({ lat, lon, timestamp }) => {
  const [airTemp, setAirTemp] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let isMounted = true;
    if (lat === undefined || lon === undefined || !timestamp || !isValidCoordinate(lat, lon)) {
      setLoading(false);
      return;
    }

    setLoading(true);
    fetchLSTData(lat, lon, timestamp).then(res => {
      if (isMounted) {
        if (res && res.airTemp !== null) {
          setAirTemp(res.airTemp);
        } else {
          setAirTemp(null);
        }
        setLoading(false);
      }
    }).catch(() => {
      if (isMounted) setLoading(false);
    });

    return () => { isMounted = false; };
  }, [lat, lon, timestamp]);

  if (loading) return <span className="text-[10px] text-gray-400 font-normal animate-pulse">Loading...</span>;
  if (airTemp === null) return <span className="text-[10px] text-gray-400 font-normal">--</span>;
  return <span className="font-bold text-orange-600 dark:text-orange-400">{airTemp.toFixed(1)}°C</span>;
};

// Extracted Marker Component to fix Popup data staleness issue & support Group Selection for overlapping markers
const TransmitterMarkerInner: React.FC<TransmitterMarkerProps> = ({ 
    pos, 
    transmitter, 
    bird, 
    timeZone, 
    setSelectedTransmitterIds, 
    setShowHistory,
    setNavTarget,
    isTrackingUser,
    latestPositions = [],
    transmitters = [],
    birds = [],
    historyPaths = [],
    historyFixType = 'All',
    isMeasuring = false,
    onMeasurePoint
}) => {
    const { setActiveTab, currentUserRole, unmarkTransmitterDead, markTransmitterDead, currentUser, currentUserPermissions } = useAppStore();
    const [isOpen, setIsOpen] = useState(false);
    const [activeTabMode, setActiveTabMode] = useState<'group' | 'single'>('group');
    const [selectedSinglePos, setSelectedSinglePos] = useState<any>(pos);

    const isMobileScreen = typeof window !== 'undefined' ? window.innerWidth < 768 : false;

    // Compute overlapping positions within 300 meters (fast bounding-box check first to avoid heavy trig calculations)
    const overlappingPositions = useMemo(() => {
        if (!latestPositions || latestPositions.length <= 1) return [pos];
        return latestPositions.filter(p => {
            if (p.id === pos.id) return true;
            if (Math.abs(pos.lat - p.lat) > 0.003 || Math.abs(pos.lon - p.lon) > 0.004) return false;
            return haversineDistMeters(pos.lat, pos.lon, p.lat, p.lon) <= 300;
        });
    }, [latestPositions, pos.lat, pos.lon, pos.id]);

    const isGroup = overlappingPositions.length > 1;

    // Use current active single pos (either initial pos or user-clicked item in list)
    const currentPos = selectedSinglePos || pos;
    const activePttId = String(currentPos.transmitter_id);
    const activeHistoryTrack = historyPaths?.find(hp => String(hp.id) === activePttId);
    const newestTrackPoint = activeHistoryTrack?.path && activeHistoryTrack.path.length > 0
        ? activeHistoryTrack.path[activeHistoryTrack.path.length - 1]
        : null;

    // Track v4: Last fix follows the active button (GPS -> newest GPS, DOPPLER -> newest accepted Doppler, ALL -> newest of both)
    const displayPos = newestTrackPoint || currentPos;
    const isDisplayGps = String(displayPos.type || displayPos.locationType || (displayPos.lc === 'GPS' ? 'GPS' : '')).toUpperCase() === 'GPS';
    const displayType = isDisplayGps ? 'GPS' : 'DOPPLER';
    const displayClass = isDisplayGps ? null : (displayPos.locationClass || displayPos.cls || (displayPos.lc !== 'GPS' ? displayPos.lc : null));
    const displayErr = isDisplayGps ? 0 : (Number(displayPos.errorRadiusM) || 0);
    const displayTs = displayPos.timestamp || displayPos.locationDate;
    const displayContact = displayPos.firstMessageDate || displayPos.receivedAt || displayPos.messageDate;
    const displayDelay = displayPos.delay !== undefined ? displayPos.delay : displayPos.lagMinutes;

    const currentTransmitter = transmitters.find(t => String(t.platform_id) === String(currentPos.transmitter_id)) || transmitter;
    const currentBird = findBirdForTransmitter(birds, currentTransmitter?.bird_id) || bird;

    // Props are now passed directly to ensure reactivity
    const status = currentTransmitter?.derived_status || currentTransmitter?.status || 'inactive';
        let badgeColorClass = 'bg-slate-900 text-white'; 
    if (status === 'Active' || status === 'active') badgeColorClass = 'bg-green-100 text-green-700';
    if (status === 'Potential Mortality') badgeColorClass = 'bg-[#FFAA33]/20 text-[#FFAA33]';
    if (status === 'Static test') badgeColorClass = 'bg-[#FFEA00]/20 text-[#e6b800]';
    if (status === 'Inactive' || status === 'inactive') badgeColorClass = 'bg-slate-900 text-white';
    if (status === 'Dead' || status === 'dead') badgeColorClass = 'bg-red-600 text-white';

    let ticketClass = 'bg-white text-slate-900 border-2 border-slate-900';
    if (status === 'Active' || status === 'active') ticketClass = 'bg-white text-slate-900 border-2 border-green-500';
    if (status === 'Potential Mortality') ticketClass = 'bg-white text-slate-900 border-2 border-[#FFAA33]';
    if (status === 'Static test') ticketClass = 'bg-white text-slate-900 border-2 border-[#FFEA00]';
    if (status === 'Inactive' || status === 'inactive') ticketClass = 'bg-white text-slate-900 border-2 border-slate-900';
    if (status === 'Dead' || status === 'dead') ticketClass = 'bg-white text-slate-900 border-2 border-red-600';

    const handleAIAnalysis = () => {
        setSelectedTransmitterIds([currentPos.transmitter_id]);
        setActiveTab('AI Predictions');
    };

    return (
        <Marker 
            position={[pos.lat, pos.lon]}
            icon={getStatusIcon(status)}
            eventHandlers={{
                click: (e) => {
                    if (isMeasuring) {
                        L.DomEvent.stopPropagation(e);
                        e.target.closePopup();
                        onMeasurePoint?.(pos.lat, pos.lon);
                    }
                },
                popupopen: (e) => {
                    if (isMeasuring) {
                        e.target.closePopup();
                        return;
                    }
                    setIsOpen(true);
                    if (overlappingPositions.length > 1) {
                        setActiveTabMode('group');
                    } else {
                        setActiveTabMode('single');
                    }
                    if (setNavTarget) {
                        setNavTarget({
                            id: currentPos.transmitter_id,
                            lat: Number(displayPos.lat),
                            lon: Number(displayPos.lon)
                        });
                    }
                },
                popupclose: () => {
                    setIsOpen(false);
                    setSelectedSinglePos(null);
                }
            }}
        >
            <Tooltip 
                permanent 
                direction="top" 
                offset={[0, -28]} 
                className="!bg-transparent !border-0 !shadow-none !p-0 !pointer-events-none before:!hidden"
            >
                <div 
                    className={`px-1.5 py-0 rounded-full shadow-sm text-xs font-bold flex items-center gap-1 pointer-events-none ${ticketClass}`}
                    style={{ fontFamily: "'Sakkal Majalla', sans-serif" }}
                >
                    {isGroup ? (
                        <>
                            <span className="w-2 h-2 rounded-full bg-brand-500 animate-ping"></span>
                            <span>{overlappingPositions.length} PTTs</span>
                        </>
                    ) : (
                        <span>{pos.transmitter_id}</span>
                    )}
                </div>
            </Tooltip>
            {!isMeasuring && (
            <Popup closeButton={false} minWidth={240}>
                {isOpen && (
                <div className="p-1">
                    {/* Header Tabs for Overlapping Markers */}
                    {overlappingPositions.length > 1 && (
                        <div className="flex border-b border-gray-100 dark:border-slate-700 mb-3 bg-gray-50 dark:bg-slate-900 rounded-t p-1">
                            <button
                                onClick={() => setActiveTabMode('group')}
                                className={`flex-1 py-1 text-[10px] font-bold rounded transition-colors ${activeTabMode === 'group' ? 'bg-white dark:bg-slate-800 text-brand-600 shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}
                            >
                                All ({overlappingPositions.length})
                            </button>
                            <button
                                onClick={() => setActiveTabMode('single')}
                                className={`flex-1 py-1 text-[10px] font-bold rounded transition-colors ${activeTabMode === 'single' ? 'bg-white dark:bg-slate-800 text-brand-600 shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}
                            >
                                Selected
                            </button>
                        </div>
                    )}

                    {activeTabMode === 'group' && overlappingPositions.length > 1 ? (
                        <div>
                            <div className="text-[11px] font-bold text-gray-500 dark:text-gray-400 mb-2 uppercase tracking-wider">
                                {overlappingPositions.length} Transmitters at this Location
                            </div>
                            <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
                                {overlappingPositions.map(itemPos => {
                                    const itemT = transmitters.find(t => String(t.platform_id) === String(itemPos.transmitter_id));
                                    const itemB = findBirdForTransmitter(birds, itemT?.bird_id);
                                    const itemStatus = itemT?.derived_status || itemT?.status || 'inactive';
                                    const isItemSel = currentPos.transmitter_id === itemPos.transmitter_id;
                                    
                                    let sBadge = 'bg-slate-900 text-white';
                                    if (itemStatus === 'Active' || itemStatus === 'active') sBadge = 'bg-green-100 text-green-700';
                                    if (itemStatus === 'Potential Mortality') sBadge = 'bg-[#FFAA33]/20 text-[#FFAA33]';
                                    if (itemStatus === 'Static test') sBadge = 'bg-[#FFEA00]/20 text-[#e6b800]';
                                    if (itemStatus === 'Dead' || itemStatus === 'dead') sBadge = 'bg-red-600 text-white';

                                    return (
                                        <div 
                                            key={itemPos.transmitter_id}
                                            onClick={() => {
                                                setSelectedSinglePos(itemPos);
                                                setActiveTabMode('single');
                                                if (setNavTarget) {
                                                    setNavTarget({ id: itemPos.transmitter_id, lat: itemPos.lat, lon: itemPos.lon });
                                                }
                                            }}
                                            className={`p-2 rounded-lg border transition-all flex items-center justify-between cursor-pointer ${isItemSel ? 'border-brand-500 bg-brand-50/50 dark:bg-brand-900/20' : 'border-gray-100 dark:border-slate-700 hover:bg-gray-50 dark:hover:bg-slate-800'}`}
                                        >
                                            <div>
                                                <div className="font-bold text-gray-900 dark:text-white text-xs">{itemPos.transmitter_id}</div>
                                                <div className="text-[10px] text-gray-500 dark:text-gray-400">{itemB ? `Bird: ${itemB.ring_id}` : 'Unassigned'}</div>
                                            </div>
                                            <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded ${sBadge}`}>{itemStatus}</span>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    ) : (
                        <div>
                            <div className="flex items-center justify-between mb-2 pb-2 border-b border-gray-100 dark:border-slate-700">
                                <h3 className="font-bold text-brand-900 dark:text-white text-base">{currentPos.transmitter_id}</h3>
                                <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full uppercase ${badgeColorClass}`}>
                                    {status}
                                </span>
                            </div>
                            
                            <div className="space-y-2 text-xs">
                                <div className="flex justify-between items-center">
                                    <span className="text-gray-500 flex items-center gap-1"><CircleDot size={12}/> Ring ID</span>
                                    <span className="font-medium text-gray-800 dark:text-gray-200">{currentBird?.ring_id || 'Unassigned'}</span>
                                </div>
                                <div className="space-y-1.5 py-1 border-t border-b border-gray-100 dark:border-slate-700 my-1">
                                    <div className="flex justify-between items-start">
                                        <span className="text-gray-500 flex items-center gap-1 mt-0.5"><Clock size={12}/> Last Fix</span>
                                        <div className="flex flex-col items-end leading-tight text-right min-w-[130px]">
                                            <span className="font-mono font-bold text-gray-900 dark:text-white text-[11px]">
                                                {formatUtcDateTime(displayTs)}
                                            </span>
                                            <span className="text-[9px] text-brand-600 font-medium">
                                                Local: {formatDateTime(displayTs, timeZone)}
                                            </span>
                                        </div>
                                    </div>
                                    <div className="flex justify-between items-center">
                                        <span className="text-gray-500 flex items-center gap-1"><Navigation size={12}/> Type</span>
                                        <div className="flex items-center gap-1">
                                            <span className={`text-[10px] px-1.5 py-0.5 rounded font-bold ${isDisplayGps ? 'bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300' : 'bg-purple-100 text-purple-700 dark:bg-purple-900/40 dark:text-purple-300'}`}>
                                                {displayType}
                                            </span>
                                            {!isDisplayGps && displayClass && (
                                                <span className="text-[10px] px-1 py-0.5 rounded font-semibold bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300">
                                                    Class {displayClass}
                                                </span>
                                            )}
                                            {!isDisplayGps && displayErr > 0 && (
                                                <span className="text-[9px] px-1 py-0.5 rounded bg-gray-100 dark:bg-slate-700 text-gray-600 dark:text-gray-300 font-mono">
                                                    ±{Math.round(displayErr)}m
                                                </span>
                                            )}
                                        </div>
                                    </div>
                                    {(displayContact || displayDelay !== undefined) && (
                                        <div className="flex justify-between items-center text-[10px]">
                                            <span className="text-gray-500 flex items-center gap-1"><Satellite size={12}/> Last Contact</span>
                                            <div className="text-right text-gray-700 dark:text-gray-300">
                                                {displayContact && <span>{formatUtcDateTime(displayContact)}</span>}
                                                {displayDelay !== undefined && displayDelay !== null && (
                                                    <span className="ml-1 text-brand-600 font-semibold">
                                                        (+{typeof displayDelay === 'number' ? (displayDelay >= 60 ? `${(displayDelay / 60).toFixed(1)}h` : `${Math.round(displayDelay)}m`) : displayDelay})
                                                    </span>
                                                )}
                                            </div>
                                        </div>
                                    )}
                                </div>
                                <div className="flex justify-between items-center">
                                    <span className="text-gray-500 flex items-center gap-1"><Battery size={12}/> Battery</span>
                                    <span className={`font-medium ${
                                        (currentTransmitter?.battery_voltage || 0) < 3.5 && (currentTransmitter?.battery_voltage || 0) > 0 
                                        ? 'text-red-600' : 'text-green-600'
                                    }`}>
                                        {formatBattery(currentTransmitter?.battery_voltage)}
                                    </span>
                                </div>
                                <div className="flex justify-between items-center">
                                    <span className="text-gray-500 flex items-center gap-1"><ThermometerSun size={12}/> Air Temp (2m)</span>
                                    <LastFixAirTemp lat={Number(displayPos.lat)} lon={Number(displayPos.lon)} timestamp={displayTs} />
                                </div>
                            </div>

                            <div className="mt-3 pt-2 border-t border-gray-100 dark:border-slate-700 flex justify-between text-xs text-gray-500 font-mono">
                                <span>Lat: {Number(displayPos.lat)?.toFixed(5)}</span>
                                <span>Lon: {Number(displayPos.lon)?.toFixed(5)}</span>
                            </div>
                            
                            <div className="mt-3">
                                <button 
                                    onClick={() => {
                                        setSelectedTransmitterIds([currentPos.transmitter_id]);
                                        setShowHistory(true);
                                    }}
                                    className="w-full py-1.5 bg-brand-50 text-brand-700 font-semibold rounded hover:bg-brand-100 transition-colors text-[10px] uppercase tracking-wide flex items-center justify-center gap-1"
                                >
                                    <History size={12} /> Focus & History
                                </button>
                            </div>

                            <div className="mt-2">
                                <a
                                    href={`https://earth.google.com/web/search/${currentPos.lat},${currentPos.lon}`}
                                    target={isMobileScreen ? "_top" : "_blank"}
                                    onClick={(e) => {
                                        if (isMobileScreen) {
                                            e.preventDefault();
                                            window.location.href = `https://earth.google.com/web/search/${currentPos.lat},${currentPos.lon}`;
                                        }
                                    }}
                                    rel="noopener noreferrer"
                                    className="w-full py-1.5 bg-blue-50 text-blue-700 font-semibold rounded hover:bg-blue-100 transition-colors text-[10px] uppercase tracking-wide flex items-center justify-center gap-1 border border-blue-200"
                                >
                                    <Globe size={12} /> Google Earth
                                </a>
                            </div>

                            {!isMobileScreen && currentTransmitter && (
                                <div className="mt-2">
                                    {currentTransmitter.derived_status === 'Dead' ? (
                                        currentUserRole === 'Administrator' && (
                                            <button
                                                onClick={async () => {
                                                    await unmarkTransmitterDead(currentTransmitter.id);
                                                }}
                                                className="w-full py-1.5 bg-emerald-50 text-emerald-700 font-semibold rounded hover:bg-emerald-100 transition-colors text-[10px] uppercase tracking-wide flex items-center justify-center gap-1 border border-emerald-200"
                                            >
                                                Unmark as Dead
                                            </button>
                                        )
                                    ) : (
                                        (currentUserRole === 'Administrator' || currentUserRole === 'Researcher' || currentUserRole === 'Field Coordinator') && (
                                            <button
                                                onClick={async () => {
                                                    if (window.confirm(`This will permanently mark ${currentTransmitter.platform_id} as Dead. This cannot be automatically reversed. Continue?`)) {
                                                        const userProfile = {
                                                            id: currentUser?.uid || 'user',
                                                            name: currentUser?.displayName || currentUser?.email || 'User',
                                                            email: currentUser?.email || '',
                                                            role: currentUserRole,
                                                            status: 'active' as const,
                                                            permissions: currentUserPermissions
                                                        };
                                                        await markTransmitterDead(currentTransmitter.id, userProfile);
                                                    }
                                                }}
                                                className="w-full py-1.5 bg-red-50 text-red-700 font-semibold rounded hover:bg-red-100 transition-colors text-[10px] uppercase tracking-wide flex items-center justify-center gap-1 border border-red-200"
                                            >
                                                Mark as Dead
                                            </button>
                                        )
                                    )}
                                </div>
                            )}
                        </div>
                    )}
                </div>
                )}
            </Popup>
            )}
        </Marker>
    );
};

// Memoize to prevent re-renders when parent state (like navTarget) changes
const TransmitterMarker = React.memo(TransmitterMarkerInner, (prevProps, nextProps) => {
    return (
        prevProps.pos === nextProps.pos &&
        prevProps.transmitter === nextProps.transmitter &&
        prevProps.bird === nextProps.bird &&
        prevProps.timeZone === nextProps.timeZone &&
        prevProps.isTrackingUser === nextProps.isTrackingUser &&
        prevProps.latestPositions === nextProps.latestPositions &&
        prevProps.transmitters === nextProps.transmitters &&
        prevProps.birds === nextProps.birds &&
        prevProps.historyPaths === nextProps.historyPaths &&
        prevProps.historyFixType === nextProps.historyFixType &&
        prevProps.isMeasuring === nextProps.isMeasuring
    );
});

// ErrorBoundary to catch render crashes and auto-recover instead of blank screen
interface LiveTrackingErrorBoundaryProps {
    children: React.ReactNode;
}

interface LiveTrackingErrorBoundaryState {
    hasError: boolean;
    errorCount: number;
}

class LiveTrackingErrorBoundary extends (React.Component as any) {
    constructor(props: LiveTrackingErrorBoundaryProps) {
        super(props);
        this.state = { hasError: false, errorCount: 0 };
    }
    static getDerivedStateFromError() {
        return { hasError: true };
    }
    componentDidCatch(error: any, info: any) {
        console.error('LiveTracking ErrorBoundary caught:', error, info);
    }
    render() {
        if (this.state.hasError) {
            return (
                <div className="flex flex-col items-center justify-center h-full bg-gray-50 dark:bg-slate-900 p-8">
                    <div className="bg-white dark:bg-slate-800 rounded-xl shadow-lg p-6 max-w-md text-center">
                        <div className="text-4xl mb-3">⚠️</div>
                        <h3 className="text-lg font-bold text-gray-900 dark:text-white mb-2">Something went wrong</h3>
                        <p className="text-sm text-gray-500 dark:text-gray-400 mb-4">The map view encountered an error. Click below to reload.</p>
                        <button
                            onClick={() => this.setState({ hasError: false, errorCount: this.state.errorCount + 1 })}
                            className="px-4 py-2 bg-brand-600 text-white rounded-lg hover:bg-brand-700 transition-colors font-semibold text-sm"
                        >
                            🔄 Reload View
                        </button>
                    </div>
                </div>
            );
        }
        return this.props.children;
    }
}

interface StaticTestClusterMarkerProps {
    cluster: { lat: number; lon: number; positions: any[] };
    transmitters: any[];
    birds: any[];
    timeZone: string;
    setSelectedTransmitterIds: (ids: string[]) => void;
    setShowHistory: (show: boolean) => void;
    isMeasuring?: boolean;
    onMeasurePoint?: (lat: number, lon: number) => void;
}

const StaticTestClusterMarker: React.FC<StaticTestClusterMarkerProps> = ({
    cluster,
    transmitters,
    birds,
    timeZone,
    setSelectedTransmitterIds,
    setShowHistory,
    isMeasuring = false,
    onMeasurePoint
}) => {
    const map = useMap();
    const count = cluster.positions.length;

    const clusterHtml = `
        <div class="flex flex-col items-center" style="font-family: 'Sakkal Majalla', sans-serif; pointer-events: none;">
            <div class="px-3 py-0.5 rounded-full shadow-md text-xs font-extrabold bg-white text-slate-900 border-2 border-[#eab308] whitespace-nowrap flex items-center justify-center" style="pointer-events: none;">
                <span>${count} PTTs</span>
            </div>
            <div class="-mt-1 flex flex-col items-center" style="pointer-events: none;">
                <svg width="24" height="28" viewBox="0 0 24 30" fill="none" xmlns="http://www.w3.org/2000/svg" class="drop-shadow-md" style="pointer-events: none;">
                    <path d="M12 0C5.37 0 0 5.37 0 12C0 21 12 30 12 30C12 30 24 21 24 12C24 5.37 18.63 0 12 0Z" fill="#eab308" style="pointer-events: visiblePainted; cursor: pointer;"/>
                    <circle cx="12" cy="11" r="4" fill="white" style="pointer-events: visiblePainted; cursor: pointer;"/>
                </svg>
            </div>
        </div>
    `;

    const clusterIcon = L.divIcon({
        className: 'custom-static-cluster-icon hb-strict-icon',
        html: clusterHtml,
        iconSize: [80, 46],
        iconAnchor: [40, 46]
    });

    const [isOpen, setIsOpen] = useState(false);

    return (
        <Marker
            position={[cluster.lat, cluster.lon]}
            icon={clusterIcon}
            eventHandlers={{
                click: (e) => {
                    if (isMeasuring) {
                        L.DomEvent.stopPropagation(e);
                        e.target.closePopup();
                        onMeasurePoint?.(cluster.lat, cluster.lon);
                        return;
                    }
                    if (map.getZoom() < 14) {
                        map.flyTo([cluster.lat, cluster.lon], Math.min(map.getZoom() + 3, 14));
                    }
                },
                popupopen: (e) => {
                    if (isMeasuring) {
                        e.target.closePopup();
                        return;
                    }
                    setIsOpen(true);
                },
                popupclose: () => setIsOpen(false)
            }}
        >
            {!isMeasuring && (
            <Popup closeButton={false} minWidth={240}>
                {isOpen && (
                <div className="p-1" style={{ fontFamily: "'Sakkal Majalla', sans-serif" }}>
                    <div className="flex items-center justify-between pb-2 border-b border-gray-100 dark:border-slate-700">
                        <div className="font-bold text-gray-900 dark:text-white text-sm">
                            {count} Static Test PTTs
                        </div>
                        <button
                            onClick={() => {
                                map.flyTo([cluster.lat, cluster.lon], Math.min(map.getZoom() + 3, 14));
                            }}
                            className="text-[10px] bg-yellow-400 hover:bg-yellow-500 text-slate-900 font-bold px-2 py-0.5 rounded transition-colors"
                        >
                            Zoom In
                        </button>
                    </div>

                    <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1 mt-2">
                        {cluster.positions.map(p => {
                            const itemT = transmitters.find(t => String(t.platform_id) === String(p.transmitter_id));
                            const itemB = findBirdForTransmitter(birds, itemT?.bird_id);

                            return (
                                <div 
                                    key={p.transmitter_id}
                                    onClick={() => {
                                        setSelectedTransmitterIds([String(p.transmitter_id)]);
                                        setShowHistory(true);
                                    }}
                                    className="p-2 rounded-lg border border-yellow-200 dark:border-yellow-900/40 bg-yellow-50/50 dark:bg-yellow-950/20 hover:bg-yellow-100/50 flex items-center justify-between cursor-pointer transition-colors"
                                >
                                    <div>
                                        <div className="font-bold text-gray-900 dark:text-white text-xs">{p.transmitter_id}</div>
                                        <div className="text-[10px] text-gray-500 dark:text-gray-400">{itemB ? `Bird: ${itemB.ring_id}` : 'Unassigned'}</div>
                                    </div>
                                    <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-[#FFEA00]/20 text-[#e6b800] border border-yellow-300">Static test</span>
                                </div>
                            );
                        })}
                    </div>
                </div>
                )}
            </Popup>
            )}
        </Marker>
    );
};

interface StaticTestClusteredMarkersProps {
    staticTestPositions: any[];
    transmitters: any[];
    birds: any[];
    timeZone: string;
    setSelectedTransmitterIds: (ids: string[]) => void;
    setShowHistory: (show: boolean) => void;
    setNavTarget?: (target: {id: string, lat: number, lon: number} | null) => void;
    isTrackingUser?: boolean;
    historyPaths?: any[];
    historyFixType?: string;
    isMeasuring?: boolean;
    onMeasurePoint?: (lat: number, lon: number) => void;
}

const StaticTestClusteredMarkers: React.FC<StaticTestClusteredMarkersProps> = ({
    staticTestPositions,
    transmitters,
    birds,
    timeZone,
    setSelectedTransmitterIds,
    setShowHistory,
    setNavTarget,
    isTrackingUser,
    historyPaths = [],
    historyFixType = 'All',
    isMeasuring = false,
    onMeasurePoint
}) => {
    const map = useMap();
    const [mapVersion, setMapVersion] = useState(0);

    useMapEvents({
        zoomend: () => setMapVersion(v => v + 1),
        moveend: () => setMapVersion(v => v + 1)
    });

    const clusters = useMemo(() => {
        if (!staticTestPositions || staticTestPositions.length === 0) return [];
        
        const result: { lat: number; lon: number; positions: any[] }[] = [];
        const CLUSTER_PIXEL_RADIUS = 50;

        staticTestPositions.forEach(pos => {
            const pPoint = map.latLngToLayerPoint([pos.lat, pos.lon]);
            
            let targetCluster = result.find(c => {
                const cPoint = map.latLngToLayerPoint([c.lat, c.lon]);
                const dx = pPoint.x - cPoint.x;
                const dy = pPoint.y - cPoint.y;
                return (dx * dx + dy * dy) <= (CLUSTER_PIXEL_RADIUS * CLUSTER_PIXEL_RADIUS);
            });

            if (targetCluster) {
                targetCluster.positions.push(pos);
                const len = targetCluster.positions.length;
                targetCluster.lat = targetCluster.positions.reduce((sum, p) => sum + p.lat, 0) / len;
                targetCluster.lon = targetCluster.positions.reduce((sum, p) => sum + p.lon, 0) / len;
            } else {
                result.push({
                    lat: pos.lat,
                    lon: pos.lon,
                    positions: [pos]
                });
            }
        });

        return result;
    }, [staticTestPositions, map, mapVersion]);

    return (
        <>
            {clusters.map((c, idx) => {
                if (c.positions.length === 1) {
                    const pos = c.positions[0];
                    const transmitter = transmitters.find(t => String(t.platform_id) === String(pos.transmitter_id));
                    const bird = findBirdForTransmitter(birds, transmitter?.bird_id);
                    return (
                        <TransmitterMarker 
                            key={pos.id || `static-single-${idx}`} 
                            pos={pos}
                            transmitter={transmitter}
                            bird={bird}
                            timeZone={timeZone}
                            setSelectedTransmitterIds={setSelectedTransmitterIds}
                            setShowHistory={setShowHistory}
                            setNavTarget={setNavTarget}
                            isTrackingUser={isTrackingUser}
                            latestPositions={staticTestPositions}
                            transmitters={transmitters}
                            birds={birds}
                            historyPaths={historyPaths}
                            historyFixType={historyFixType}
                            isMeasuring={isMeasuring}
                            onMeasurePoint={onMeasurePoint}
                        />
                    );
                }

                return (
                    <StaticTestClusterMarker
                        key={`static-cluster-${c.positions.map(p => p.transmitter_id).join('-')}-${idx}`}
                        cluster={c}
                        transmitters={transmitters}
                        birds={birds}
                        timeZone={timeZone}
                        setSelectedTransmitterIds={setSelectedTransmitterIds}
                        setShowHistory={setShowHistory}
                        isMeasuring={isMeasuring}
                        onMeasurePoint={onMeasurePoint}
                    />
                );
            })}
        </>
    );
};

interface HistoricalMarkerProps {
    point: { 
      lat: number; 
      lon: number; 
      timestamp: string; 
      fixDate?: string;
      messageDate?: string | null;
      usedFallback?: boolean;
      type?: string; 
      isDegraded?: boolean;
      locationClass?: string | null;
      errorRadiusM?: number;
      delay?: number | string;
    };
    pttId: string;
    color: string;
    timeZone: string;
}

// Extracted Component for Historical Points to handle lazy-loading (memoized to prevent UI thread lag)
const HistoricalMarker: React.FC<HistoricalMarkerProps> = React.memo(({ 
    point, 
    pttId, 
    color, 
    timeZone 
}) => {
    const [isOpen, setIsOpen] = useState(false);
    const isDoppler = (point.type || '').toUpperCase() === 'DOPPLER';

    return (
        <CircleMarker
            center={[point.lat, point.lon]}
            radius={isDoppler ? 3 : 5}
            pathOptions={isDoppler ? {
                color: color,
                fillColor: 'white',
                fillOpacity: 0.25,
                opacity: 0.65,
                weight: 1.5
            } : { 
                color: color, 
                fillColor: color, 
                fillOpacity: point.isDegraded ? 0.45 : 0.95, 
                opacity: point.isDegraded ? 0.45 : 1, 
                weight: point.isDegraded ? 1.5 : 2 
            }}
            eventHandlers={{
                popupopen: () => setIsOpen(true),
                popupclose: () => setIsOpen(false)
            }}
        >
            <Popup closeButton={false} minWidth={210}>
                {isOpen && (
                    <LSTPopupContent 
                        lat={point.lat} 
                        lon={point.lon} 
                        timestamp={point.timestamp} 
                        fixDate={point.fixDate}
                        messageDate={point.messageDate}
                        usedFallback={point.usedFallback}
                        pttId={pttId} 
                        color={color}
                        type={point.type}
                        timeZone={timeZone}
                        locationClass={point.locationClass}
                        errorRadiusM={point.errorRadiusM}
                        delay={point.delay}
                    />
                )}
            </Popup>
        </CircleMarker>
    );
}, (prevProps, nextProps) => {
    return (
        prevProps.pttId === nextProps.pttId &&
        prevProps.color === nextProps.color &&
        prevProps.timeZone === nextProps.timeZone &&
        prevProps.point.lat === nextProps.point.lat &&
        prevProps.point.lon === nextProps.point.lon &&
        prevProps.point.timestamp === nextProps.point.timestamp &&
        prevProps.point.fixDate === nextProps.point.fixDate &&
        prevProps.point.messageDate === nextProps.point.messageDate &&
        prevProps.point.usedFallback === nextProps.point.usedFallback &&
        prevProps.point.type === nextProps.point.type &&
        prevProps.point.locationClass === nextProps.point.locationClass &&
        prevProps.point.errorRadiusM === nextProps.point.errorRadiusM &&
        prevProps.point.delay === nextProps.point.delay &&
        prevProps.point.isDegraded === nextProps.point.isDegraded
    );
});

// Coordinate formatting helper
const formatCoordinateSystems = (lat: number, lon: number) => {
    const formatDM = (val: number, isLat: boolean) => {
        const num = Number(val);
        if (isNaN(num) || num === 0) {
            return `000° 00.0000′ ${isLat ? 'N' : 'E'}`;
        }
        const abs = Math.abs(num);
        let deg = Math.floor(abs);
        let min = (abs - deg) * 60;
        if (min >= 59.99995) {
            deg += 1;
            min = 0;
        }
        const [minWhole, minFraction] = min.toFixed(4).split('.');
        const minStr = `${minWhole.padStart(2, '0')}.${minFraction}`;
        const degStr = String(deg).padStart(3, '0');
        const dir = isLat ? (num >= 0 ? "N" : "S") : (num >= 0 ? "E" : "W");
        return `${degStr}° ${minStr}′ ${dir}`;
    };

    const formatDMS = (val: number, isLat: boolean) => {
        const abs = Math.abs(val || 0);
        const deg = Math.floor(abs);
        const min = Math.floor((abs - deg) * 60);
        const sec = ((abs - deg) * 60 - min) * 60;
        const dir = isLat ? (val >= 0 ? "N" : "S") : (val >= 0 ? "E" : "W");
        return `${deg}° ${min}' ${sec.toFixed(1)}" ${dir}`;
    };

    return {
        HDD: `${lat?.toFixed(6)}, ${lon?.toFixed(6)}`,
        HDMM: `${formatDM(lat, true)}  ${formatDM(lon, false)}`,
        HDMS: `${formatDMS(lat, true)}  ${formatDMS(lon, false)}`
    };
};

const LiveTrackingInner = () => {
  const { 
      transmitters, 
      birds, 
      positions, 
      generateLivePositions, 
      selectedTransmitterIds, 
      setSelectedTransmitterIds,
      timeZone,
      activeGeeLayer,
      setActiveGeeLayer,
      geeNdviTileUrl,
      geeLstTileUrl,
      geeSaviTileUrl,
      geeNdwiTileUrl,
      markTransmitterDead,
      unmarkTransmitterDead,
      currentUserRole,
      currentUserPermissions,
      currentUser,
      sharedMapCenter,
      sharedMapZoom,
      activeBaseLayer,
      weatherLayerOpacity,
      setSharedMapCenter,
      setSharedMapZoom,
      setActiveBaseLayer,
      setWeatherLayerOpacity,
      qgisLayers,
      qgisLayersLoaded,
      setQGISLayers,
      qgisGeoJSONCache,
      cacheQGISGeoJSON,
      setExportedMapView,
      setQgisConnectActiveTab,
      setActiveTab,
      garminTracks,
      loadGarminTracksAction
  } = useAppStore();

  useEffect(() => {
    loadGarminTracksAction().catch(console.warn);
  }, [loadGarminTracksAction]);
  
  const [confirmDeadTransmitter, setConfirmDeadTransmitter] = useState<Transmitter | null>(null);
  
  // View Mode State
  const [viewMode, setViewMode] = useState<'tracking' | 'weather' | 'weather2'>('tracking');

  useEffect(() => {
    mark('live_map:first_paint');
  }, []);

  // Load QGIS layers metadata from Firestore once per session
  useEffect(() => {
    if (qgisLayersLoaded) return;
    fetchAllLayers()
      .then(layers => {
        if (setQGISLayers) {
          setQGISLayers(layers || []);
        }
      })
      .catch(e => console.warn('Failed to fetch QGIS layers on LiveTracking mount:', e));
  }, [qgisLayersLoaded, setQGISLayers]);

  // QGIS Layer GeoJSON loader
  useEffect(() => {
    if (!qgisLayers || qgisLayers.length === 0) return;
    const visibleFileLayers = qgisLayers.filter(l => l.visible && l.type === 'file' && l.storageUrl && !qgisGeoJSONCache?.[l.id]);
    visibleFileLayers.forEach(async (layer) => {
      try {
        const response = await fetch(layer.storageUrl!);
        if (response.ok) {
          const geojson = await response.json();
          if (cacheQGISGeoJSON) cacheQGISGeoJSON(layer.id, geojson);
        }
      } catch (e) {
        console.warn(`Failed to load QGIS layer ${layer.name}:`, e);
      }
    });
  }, [qgisLayers, qgisGeoJSONCache, cacheQGISGeoJSON]);

  // Tracking Map State
  const [layerOpen, setLayerOpen] = useState(false);
  const [weatherOpen, setWeatherOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false); // New History Dropdown State
  const [statusDropdownOpen, setStatusDropdownOpen] = useState(false);
  const [activeLayer, setActiveLayer] = useState(activeBaseLayer);
  
  useEffect(() => {
    setActiveLayer(activeBaseLayer);
  }, [activeBaseLayer]);
  const [activeWeatherLayer, setActiveWeatherLayer] = useState('none');
  const [showLabels, setShowLabels] = useState(false);
  const [showFieldCamps, setShowFieldCamps] = useState(true);
  const [showGarminTracks, setShowGarminTracks] = useState(true);
  const [showDegradedFixes, setShowDegradedFixes] = useState(false);
  const [selectedStatus, setSelectedStatus] = useState<LiveMapStatusKey[]>([...ALL_LIVE_MAP_STATUSES]);

  // Measurement Tool State
  const [isMeasuring, setIsMeasuring] = useState(false);
  const [measurePoints, setMeasurePoints] = useState<L.LatLng[]>([]);

  // GPS Navigation State
  const [userLocation, setUserLocation] = useState<{lat: number, lon: number, accuracy: number, heading?: number | null} | null>(null);
  const [isTrackingUser, setIsTrackingUser] = useState(false);
  const watchIdRef = useRef<number | null>(null);
  const hasFlownToUserRef = useRef(false);
  const [navTarget, setNavTargetRaw] = useState<{id: string, lat: number, lon: number} | null>(null);
  const setNavTarget = useCallback((target: {id: string, lat: number, lon: number} | null) => {
    setNavTargetRaw(target);
  }, []);

  const toggleUserTracking = () => {
      if (isTrackingUser) {
          if (watchIdRef.current !== null) navigator.geolocation.clearWatch(watchIdRef.current);
          watchIdRef.current = null;
          setIsTrackingUser(false);
          setUserLocation(null);
          setNavTarget(null);
          hasFlownToUserRef.current = false;
      } else {
          setIsTrackingUser(true);
          hasFlownToUserRef.current = false;
          if ('geolocation' in navigator) {
              watchIdRef.current = navigator.geolocation.watchPosition(
                  (pos) => {
                      setUserLocation(prev => {
                          let computedHeading = pos.coords.heading;
                          if ((computedHeading === null || isNaN(computedHeading)) && prev) {
                              const lat1 = prev.lat * Math.PI / 180;
                              const lat2 = pos.coords.latitude * Math.PI / 180;
                              const dLon = (pos.coords.longitude - prev.lon) * Math.PI / 180;
                              const y = Math.sin(dLon) * Math.cos(lat2);
                              const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
                              const brng = (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
                              
                              // Only update heading if moved > 1 meter to avoid jitter
                              const R = 6371e3;
                              const dLat = (pos.coords.latitude - prev.lat) * Math.PI / 180;
                              const a = Math.sin(dLat/2) * Math.sin(dLat/2) + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon/2) * Math.sin(dLon/2);
                              const dist = R * (2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a)));
                              
                              if (dist > 1) {
                                  computedHeading = brng;
                              } else {
                                  computedHeading = prev.heading;
                              }
                          }
                          return { lat: pos.coords.latitude, lon: pos.coords.longitude, accuracy: pos.coords.accuracy, heading: computedHeading };
                      });
                      
                      if (!hasFlownToUserRef.current) {
                          setCustomFlyTo({ lat: pos.coords.latitude, lon: pos.coords.longitude });
                          hasFlownToUserRef.current = true;
                      }
                  },
                  (err) => { 
                      console.error("GPS location error:", err); 
                      setIsTrackingUser(false); 
                  },
                  { enableHighAccuracy: true, maximumAge: 0 }
              );
          } else {
              setIsTrackingUser(false);
          }
      }
  };

  useEffect(() => {
      return () => {
          if (watchIdRef.current !== null) navigator.geolocation.clearWatch(watchIdRef.current);
      };
  }, []);
  const [measureToolOffset, setMeasureToolOffset] = useState({ x: 0, y: 0 });
  const [isDraggingMeasureTool, setIsDraggingMeasureTool] = useState(false);
  const measureToolDragStartRef = useRef({ x: 0, y: 0 });
  const measureToolInitialOffsetRef = useRef({ x: 0, y: 0 });

  // History Popup drag state
  const [historyPopupPos, setHistoryPopupPos] = useState({ x: 0, y: 0 });
  const isDraggingHistoryRef = useRef(false);
  const historyDragStartRef = useRef({ x: 0, y: 0 });
  const historyInitialPosRef = useRef({ x: 0, y: 0 });

  const handleHistoryMouseDown = (e: React.MouseEvent) => {
    // Only drag from the header, not from interactive children
    if ((e.target as HTMLElement).closest('button, input, select, label')) return;
    isDraggingHistoryRef.current = true;
    historyDragStartRef.current = { x: e.clientX, y: e.clientY };
    historyInitialPosRef.current = { ...historyPopupPos };
    e.preventDefault();
    const onMove = (me: MouseEvent) => {
      if (!isDraggingHistoryRef.current) return;
      setHistoryPopupPos({
        x: historyInitialPosRef.current.x + me.clientX - historyDragStartRef.current.x,
        y: historyInitialPosRef.current.y + me.clientY - historyDragStartRef.current.y,
      });
    };
    const onUp = () => {
      isDraggingHistoryRef.current = false;
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  // History State
  const [showHistory, setShowHistory] = useState(false);
  const [historyMode, setHistoryMode] = useState<'preset' | 'custom'>('preset');
  const [historyPreset, setHistoryPreset] = useState<'last_pos' | '24h' | '7d' | '30d' | '1y' | '2y'>('24h');
  const [isHistoryLoading, setIsHistoryLoading] = useState(false);
  const [historyFixType, setHistoryFixType] = useState<'All' | 'GPS' | 'Doppler'>('All');
  const [customDates, setCustomDates] = useState({
      start: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString().split('T')[0],
      end: new Date().toISOString().split('T')[0]
  });
  
  const [historyPaths, setHistoryPaths] = useState<Array<{
    id: string;
    path: Array<{
      lat: number;
      lon: number;
      timestamp: string;
      type?: string;
      isDegraded?: boolean;
      locationClass?: string | null;
      errorRadiusM?: number;
      delay?: number | string;
    }>;
    dopplerDots?: Array<{
      lat: number;
      lon: number;
      timestamp: string;
      type?: string;
      isDegraded?: boolean;
      locationClass?: string | null;
      errorRadiusM?: number;
      delay?: number | string;
    }>;
    segments?: Array<Array<[number, number]>>;
    polyline?: Array<[number, number]>;
    styledSegments?: Array<{ points: [number, number][]; kind: 'GPS' | 'TOUCHING_DOPPLER' }>;
    color: string;
    releaseDate?: string;
  }>>([]);

  // Search State
  const [searchQuery, setSearchQuery] = useState("");
  const [isSearchFocused, setIsSearchFocused] = useState(false);

  // Geo Search & Real-Time Info State
  const [geoQuery, setGeoQuery] = useState("");
  const [isGeoSearching, setIsGeoSearching] = useState(false);
  const [customFlyTo, setCustomFlyTo] = useState<{lat: number, lon: number} | null>(null);
  const [searchMarkerPos, setSearchMarkerPos] = useState<{lat: number, lon: number, label: string} | null>(null);
  const searchMarkerRef = useRef<L.Marker>(null);

  // Click Coordinates State
  const [clickedPos, setClickedPos] = useState<{lat: number, lon: number} | null>(null);
  const [locationName, setLocationName] = useState<string | null>(null); // For AI name fetching
  const clickMarkerRef = useRef<L.Marker>(null);

  // Weather Map State
  const [weatherType, setWeatherType] = useState("temp");
  const [searchLocation, setSearchLocation] = useState("");
  const [windyBulkOpen, setWindyBulkOpen] = useState(false);

  // Shared State
  const [tempPopup, setTempPopup] = useState<{lat: number, lon: number, temp: number, description: string} | null>(null);

  // Legend Dragging State
  const [legendOffset, setLegendOffset] = useState({ x: 0, y: 0 });
  const [isDraggingLegend, setIsDraggingLegend] = useState(false);
  const dragStartRef = useRef({ x: 0, y: 0 });
  const initialOffsetRef = useRef({ x: 0, y: 0 });

  // Click Popup Dragging State
  const [clickPopupOffset, setClickPopupOffset] = useState({ x: 0, y: 0 });
  const [isDraggingClickPopup, setIsDraggingClickPopup] = useState(false);
  const clickPopupStartRef = useRef({ x: 0, y: 0 });
  const clickPopupInitialOffsetRef = useRef({ x: 0, y: 0 });


  // Fullscreen & Floating Donut State
  const containerRef = useRef<HTMLDivElement>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const [showDonutWidget, setShowDonutWidget] = useState(() => typeof window !== 'undefined' ? window.innerWidth >= 640 : false);
  const [mobileToolsOpen, setMobileToolsOpen] = useState(false);
  
  const isMobileScreen = typeof window !== 'undefined' ? window.innerWidth < 768 : false;
  const [donutOffset, setDonutOffset] = useState({ x: 0, y: 0 });
  const [isDraggingDonut, setIsDraggingDonut] = useState(false);
  const donutDragStartRef = useRef({ x: 0, y: 0 });
  const donutInitialOffsetRef = useRef({ x: 0, y: 0 });

  // Map of static test transmitters that have transmissions in the current calendar month
  const currentYearMonthKey = useMemo(() => getCurrentYearMonthKey(), []);

  const hasCurrentMonthFixesMap = useMemo(() => {
    const map = new Map<string, boolean>();
    positions.forEach(p => {
      const pid = String(p.transmitter_id || (p as any).platformId || (p as any).platform_id || '');
      if (!pid) return;
      if (getYearMonthKey(p.timestamp) === currentYearMonthKey) {
        map.set(pid, true);
      }
    });
    return map;
  }, [positions, currentYearMonthKey]);

  // Network Status Donut Data
  const donutStatusData = useMemo(() => {
    let active = 0;
    let mortality = 0;
    let staticTest = 0;
    let inactive = 0;
    let dead = 0;

    transmitters.forEach(t => {
      const status = t.derived_status || t.status || 'Active';
      const isStatic = status === 'Static test' || status === 'Static Test' || status === 'static';

      // Static Test Rule: display on live map ONLY if tested during the current calendar month
      if (isStatic && !hasCurrentMonthFixesMap.get(String(t.platform_id))) {
        return;
      }

      if (status === 'Active' || status === 'active') active++;
      else if (status === 'Potential Mortality') mortality++;
      else if (isStatic) staticTest++;
      else if (status === 'Inactive' || status === 'inactive') inactive++;
      else if (status === 'Dead' || status === 'dead') dead++;
      else active++;
    });

    return [
      { name: 'Active', value: active, color: '#22c55e' },
      { name: 'Potential Mortality', value: mortality, color: '#f97316' },
      { name: 'Static test', value: staticTest, color: '#eab308' },
      { name: 'Inactive', value: inactive, color: '#0f172a' },
      { name: 'Dead', value: dead, color: '#dc2626' }
    ].filter(d => d.value > 0);
  }, [transmitters, hasCurrentMonthFixesMap]);

  const renderDonutLabel = (props: any) => {
    const { cx, cy, midAngle, innerRadius, outerRadius, value } = props;
    if (!value || value === 0) return null;
    const RADIAN = Math.PI / 180;
    const radius = innerRadius + (outerRadius - innerRadius) * 0.55;
    const x = cx + radius * Math.cos(-midAngle * RADIAN);
    const y = cy + radius * Math.sin(-midAngle * RADIAN);

    return (
      <text
        x={x}
        y={y}
        fill="#ffffff"
        textAnchor="middle"
        dominantBaseline="central"
        style={{
          fontSize: '12px',
          fontWeight: '900',
          filter: 'drop-shadow(0px 1.5px 3px rgba(0,0,0,0.95))'
        }}
      >
        {value}
      </text>
    );
  };

  // Ensure positions are generated (if simulated, otherwise real data stays)
  useEffect(() => {
    generateLivePositions();
  }, [generateLivePositions]);

  // Ensure history is shown when component mounts if transmitters are already selected
  useEffect(() => {
    if (selectedTransmitterIds.length > 0) {
      setShowHistory(true);
    }
  }, []);

  // Open popup when search marker is placed
  useEffect(() => {
    if (searchMarkerPos && searchMarkerRef.current) {
        // Slight delay to ensure marker is rendered
        setTimeout(() => {
            searchMarkerRef.current?.openPopup();
        }, 100);
    }
  }, [searchMarkerPos]);

  // Compute LATEST positions for markers (Strictly one per transmitter based on timestamp)
  const latestPositions = useMemo(() => {
    // 1. Identify relevant transmitters based on status filter & current month static test rule
    const relevantTransmitters = transmitters.filter(t => {
       const hasFixInCurrentMonth = Boolean(hasCurrentMonthFixesMap.get(String(t.platform_id)) || (t.last_fix && getYearMonthKey(t.last_fix) === currentYearMonthKey));
       return isVisibleOnLiveMap(t, selectedStatus, hasFixInCurrentMonth);
    });
    
    const relevantIds = new Set(relevantTransmitters.map(t => String(t.platform_id)));
    
    // 2. Map to store latest position per ID
    const latestMap = new Map<string, typeof positions[0]>();
      positions.forEach(p => {
        const pid = String(p.transmitter_id || (p as any).platformId || (p as any).platform_id || '');
        if (!pid) return;

        // Filter by transmitter status validity
        if (!relevantIds.has(pid)) return;

        // Filter by selection (if any selection is active in search)
        if (selectedTransmitterIds.length > 0 && !selectedTransmitterIds.includes(pid)) {
            return;
        }

        // For Static Test tags: only consider current month positions for live map display
        const tr = transmitters.find(t => String(t.platform_id) === pid);
        const st = tr?.derived_status || tr?.status;
        const isStatic = st === 'Static test' || st === 'Static Test' || st === 'static';
        if (isStatic && getYearMonthKey(p.timestamp) !== currentYearMonthKey) {
          return;
        }

        // Filter invalid zero coordinates for marker display
        const numLat = Number(p.lat);
        const numLon = Number(p.lon);
        if (!isValidCoordinate(numLat, numLon)) {
            return;
        }

        // Quality & Rejection filter: Exclude invalid fixes (LC Z, invalid coords, accepted === false)
        const rawLc = String(p.lc || '').trim();
        const isRejected = (p as any).accepted === false || (p as any).quality === 'Invalid' || rawLc === 'Z';
        if (isRejected) return;

        // Track v4: Doppler error radius > 2000 m is rejected (GPS is never affected)
        const locType = classifyLocationType(p.lc, p.locationType, (p as any).satellite);
        const errRadiusM = Number((p as any).errorRadiusM || (p as any).dopplerError || 0);
        if (locType === 'DOPPLER' && errRadiusM > 2000) return;

        // Filter by historyFixType (Location Type) only when history tracking is active for selected transmitters
        const reqType: TypeFilter = historyFixType === 'GPS' ? 'GPS' : (historyFixType === 'Doppler' ? 'DOPPLER' : 'ALL');
        if (showHistory && selectedTransmitterIds.length > 0 && reqType !== 'ALL' && locType !== reqType) return;

        const currentTs = safeParseTimestamp(p.timestamp);
        // Skip invalid dates
        if (isNaN(currentTs) || currentTs <= 0) return;

        const existing = latestMap.get(pid);
        
        // Strict Time Comparison: Keep the one with greater timestamp
        if (!existing) {
            latestMap.set(pid, p);
        } else {
             const existingTs = safeParseTimestamp(existing.timestamp);
             if (currentTs > existingTs) {
                 latestMap.set(pid, p);
             }
        }
    });

    // Reconcile every relevant transmitter with canonical max(timestamp) across store & transmitter summary
    // (fixes both missing-cache fallbacks AND stale cache rows older than t.last_fix / live.lastDoppler / live.lastGps)
    relevantTransmitters.forEach(t => {
      const pid = String(t.platform_id);
      const st = t.derived_status || t.status;
      const isStatic = st === 'Static test' || st === 'Static Test' || st === 'static';
      if (isStatic && !hasCurrentMonthFixesMap.get(pid)) return;
      if (selectedTransmitterIds.length > 0 && !selectedTransmitterIds.includes(pid)) return;

      const resolvedPos = buildDerivedLatestPosition(t);
      if (!resolvedPos) return;

      const reqType: TypeFilter = historyFixType === 'GPS' ? 'GPS' : (historyFixType === 'Doppler' ? 'DOPPLER' : 'ALL');
      if (showHistory && selectedTransmitterIds.length > 0 && reqType !== 'ALL' && resolvedPos.locationType !== reqType) {
        return;
      }

      const existing = latestMap.get(pid);
      const resolvedTs = safeParseTimestamp(resolvedPos.timestamp);
      const existingTs = existing ? safeParseTimestamp(existing.timestamp) : -Infinity;

      if (!existing || resolvedTs > existingTs) {
        latestMap.set(pid, {
          ...resolvedPos,
          id: existing ? existing.id : `pos-fallback-${pid}`,
        } as any);
      }
    });

    // OVERRIDE WITH HISTORY IF ACTIVE
    if (showHistory && historyPaths.length > 0) {
        historyPaths.forEach(hp => {
            const allPoints = [...(hp.path || []), ...(hp.dopplerDots || [])];
            allPoints.sort((a, b) => safeParseTimestamp(a.timestamp) - safeParseTimestamp(b.timestamp));
            if (allPoints.length > 0) {
                const lastPoint = allPoints[allPoints.length - 1];
                const existingPos = latestMap.get(hp.id);
                
                const overridePos = {
                    ...(existingPos || {}),
                    id: existingPos?.id || `history-latest-${hp.id}`,
                    transmitter_id: hp.id,
                    lat: lastPoint.lat,
                    lon: lastPoint.lon,
                    timestamp: lastPoint.timestamp,
                    locationType: lastPoint.type || (historyFixType === 'GPS' ? 'GPS' : (historyFixType === 'Doppler' ? 'DOPPLER' : 'GPS')),
                    lc: (lastPoint as any).locationClass || (lastPoint.type === 'GPS' ? 'GPS' : 'Z'),
                    errorRadiusM: (lastPoint as any).errorRadiusM || 0
                };
                
                latestMap.set(hp.id, overridePos as any);
            }
        });
    }

    return Array.from(latestMap.values());
  }, [positions, selectedTransmitterIds, selectedStatus, transmitters, historyFixType, showHistory, historyPaths, hasCurrentMonthFixesMap, currentYearMonthKey, showDegradedFixes]);
  
  // ── Cache raw history so changing GPS/Doppler filter does NOT re-fetch from Firestore ──
  const rawHistoryCache = useRef<any[]>([]);
  const rawHistoryCacheKey = useRef('');

  // Phase 1: Fetch from Firestore ONLY when date range or selected PTTs change
  useEffect(() => {
    if (!showHistory || selectedTransmitterIds.length === 0) {
        rawHistoryCache.current = [];
        rawHistoryCacheKey.current = '';
        setHistoryPaths([]);
        return;
    }

    let startDate = new Date();
    let endDate = new Date();
    const now = new Date();

    if (historyMode === 'preset') {
        if (historyPreset === 'last_pos') {
            setHistoryPaths([]);
            rawHistoryCache.current = [];
            rawHistoryCacheKey.current = '';
            setIsHistoryLoading(false);
            return;
        }
        if (historyPreset === '24h') startDate = new Date(now.getTime() - 24 * 60 * 60 * 1000);
        else if (historyPreset === '7d') startDate = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
        else if (historyPreset === '30d') startDate = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
        else if (historyPreset === '1y') startDate = new Date(now.getTime() - 365 * 24 * 60 * 60 * 1000);
        else if (historyPreset === '2y') startDate = new Date(now.getTime() - 730 * 24 * 60 * 60 * 1000);
        else startDate = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    } else {
         startDate = new Date(customDates.start);
         endDate = new Date(customDates.end);
         endDate.setHours(23,59,59);
    }

    const cacheKey = `${selectedTransmitterIds.join(',')}_${startDate.getTime()}_${endDate.getTime()}`;
    if (cacheKey === rawHistoryCacheKey.current && rawHistoryCache.current.length > 0) {
        // Data already cached, skip Firestore fetch
        return;
    }

    const loadHistory = async () => {
        setIsHistoryLoading(true);
        const rawPositions = await getHistoricalPositions(selectedTransmitterIds, startDate, endDate);
        rawHistoryCache.current = rawPositions;
        rawHistoryCacheKey.current = cacheKey;
        setIsHistoryLoading(false);
    };

    loadHistory();
  }, [showHistory, historyMode, historyPreset, customDates, selectedTransmitterIds]);

  // Phase 2: Filter cached raw data by GPS/Doppler type (NO Firestore reads)
  useEffect(() => {
    if (!showHistory || selectedTransmitterIds.length === 0 || rawHistoryCache.current.length === 0) {
        if (!showHistory || selectedTransmitterIds.length === 0) setHistoryPaths([]);
        return;
    }

    const rawPositions = rawHistoryCache.current;

    // Ensure the history track polyline sorts strictly by the actual location timestamp
    const sortedTelemetry = [...rawPositions].sort((a, b) => {
      const timeA = new Date(a.locationDate || a.fixTime || a.timestamp || 0).getTime();
      const timeB = new Date(b.locationDate || b.fixTime || b.timestamp || 0).getTime();
      return (isNaN(timeA) ? 0 : timeA) - (isNaN(timeB) ? 0 : timeB); // Oldest to newest chronological path
    });

    const newPaths: Array<typeof historyPaths[0]> = [];
    const colors = ['#6366f1', '#ec4899', '#14b8a6', '#f59e0b', '#8b5cf6', '#ef4444', '#10b981', '#3b82f6'];

    selectedTransmitterIds.forEach((pttId, index) => {
        // 1. Filter points for the active PTT track
        let rawTrackPoints = rawPositions.filter(p => p.transmitter_id === pttId || p.platformId === pttId);

        // Filter out positions before the official release date of the bird
        const tr = transmitters.find(t => String(t.platform_id) === String(pttId) || String(t.id) === String(pttId));
        const bird = findBirdForTransmitter(birds, tr) || birds.find(b => String(b.assigned_transmitter_id) === String(pttId) || String((b as any).transmitter_id) === String(pttId));
        const releaseDateStr = bird?.release_date || (tr as any)?.deployment_date || (tr as any)?.release_date;
        const relMs = parseReleaseDateMs(releaseDateStr);
        if (relMs && relMs > 0) {
          rawTrackPoints = rawTrackPoints.filter(p => {
            const pTime = new Date(p.locationDate || p.timestamp || p.fixTime || 0).getTime();
            return !isNaN(pTime) && pTime >= relMs;
          });
        }

        // 2. FORCE strict chronological sorting by the actual GPS/location timestamp (oldest to newest)
        const sortedTrackPoints = [...rawTrackPoints].sort((a, b) => {
            const timeA = new Date(a.locationDate || a.timestamp || a.fixTime || 0).getTime();
            const timeB = new Date(b.locationDate || b.timestamp || b.fixTime || 0).getTime();
            return (isNaN(timeA) ? 0 : timeA) - (isNaN(timeB) ? 0 : timeB);
        });

        let track = sortedTrackPoints;

        // For Static Test tags, only display positions from the current calendar month on live map history track
        const st = tr?.derived_status || tr?.status;
        if (st === 'Static test' || st === 'Static Test' || st === 'static') {
          track = track.filter(p => getYearMonthKey(p.locationDate || p.timestamp) === currentYearMonthKey);
        }

        const normalized = normalizeHistoryFixes(track);
        console.assert(isChronological(normalized), `[LiveTracking] History track for ${pttId} must be chronological`);

        if (typeof window !== 'undefined' && window.location.search.includes('debug=order')) {
          const drawnBefore = [...track].map(r => normalizeFixes([r], { getLat: x => x.lat, getLon: x => x.lon })[0]).filter(Boolean);
          drawnBefore.sort((a, b) => (a.messageT ?? a.t) - (b.messageT ?? b.t));
          console.log(`[TrackOrder] Diagnostics for device ${pttId}:`);
          console.log('Before fix (message order):');
          console.table(diagnoseOrder(drawnBefore));
          console.log('After fix (fix-time order):');
          console.table(diagnoseOrder(normalized));
        }

        const normMap = new Map<string, TimedFix<any>>(normalized.map(nf => [nf.id, nf]));

        const pttFixes: Fix[] = normalized.map(nf => {
          const p = nf.raw;
          const locTs = nf.t;
          const fType: 'GPS' | 'DOPPLER' = canonType(p.locationType || p.lc) === 'GPS' ? 'GPS' : 'DOPPLER';
          const validFirstMsg = nf.messageT != null ? nf.messageT : (p.lagMinutes !== undefined ? locTs + (p.lagMinutes * 60000) : undefined);
          return {
            id: nf.id,
            pttId,
            type: fType,
            cls: fType === 'GPS' ? null : (p.locationClass || (p.lc !== 'GPS' ? p.lc : null) || null),
            errorRadiusM: fType === 'GPS' ? 0 : (Number(p.errorRadiusM) || 0),
            t: locTs,
            lat: nf.lat,
            lon: nf.lon,
            firstMessageMs: validFirstMsg,
            deliveries: p.deliveryCount || 1,
            revision: p.revision ?? null,
            unitTypes: [p.unitType || 'Houbara']
          };
        }).filter(f => isValidCoordinate(f.lat, f.lon) && !isNaN(f.t) && f.t > 0);

        const engineType: TypeFilter = historyFixType === 'GPS' ? 'GPS' : (historyFixType === 'Doppler' ? 'DOPPLER' : 'ALL');
        // Track v4: Continuous history path through ALL points of selected type, Doppler > 2000 m rejected
        const layers = mapLayers(pttFixes, {
          type: engineType,
          dopplerMaxErrorM: 2000
        });

        const orderedLine = orderLine(layers.line.points, {
          timeOf: f => normMap.get(f.id)?.t ?? f.t,
          tieOf: f => normMap.get(f.id)?.messageT ?? f.firstMessageMs,
          label: `live-history-${pttId}`,
          describe: f => ({ id: f.id, type: f.type, cls: f.cls }),
        }).points;

        const formatPoint = (f: Fix) => {
          const nf = normMap.get(f.id);
          const locIso = new Date(f.t).toISOString();
          const msgIso = nf?.messageT ? new Date(nf.messageT).toISOString() : null;
          return {
            lat: f.lat,
            lon: f.lon,
            timestamp: locIso,
            fixDate: locIso,
            locationDate: locIso,
            messageDate: msgIso,
            usedFallback: nf ? nf.usedFallback : false,
            type: f.type,
            isDegraded: f.cls === 'A' || f.cls === 'B',
            locationClass: f.cls,
            errorRadiusM: f.errorRadiusM,
            delay: nf?.messageT ? Math.max(0, Math.round((nf.messageT - f.t) / 60000)) : (f.firstMessageMs ? Math.max(0, Math.round((f.firstMessageMs - f.t) / 60000)) : 0)
          };
        };

        // 2. FORCE strict chronological sorting by the actual GPS/location timestamp (oldest to newest)
        const sortedHistoryPoints = [...orderedLine.map(formatPoint)].sort((a, b) => {
          const timeA = new Date(a.locationDate || a.timestamp || (a as any).fixTime || a.fixDate || 0).getTime();
          const timeB = new Date(b.locationDate || b.timestamp || (b as any).fixTime || b.fixDate || 0).getTime();
          return (isNaN(timeA) ? 0 : timeA) - (isNaN(timeB) ? 0 : timeB); // Prevents packet ingestion-order zig-zag jumps
        });

        // 2.5 Hard Anti-Zigzag Guard:
        // A) Consecutive Deduplication: purge rapid repeat echo packets (<0.0001 deg within 4 hours)
        const coordDedupedPoints: typeof sortedHistoryPoints = [];
        for (const pt of sortedHistoryPoints) {
          if (coordDedupedPoints.length > 0) {
            const prev = coordDedupedPoints[coordDedupedPoints.length - 1];
            if (Math.abs(pt.lat - prev.lat) < 0.0001 && Math.abs(pt.lon - prev.lon) < 0.0001) {
              const tPrev = new Date(prev.locationDate || prev.timestamp || prev.fixDate || 0).getTime();
              const tCurr = new Date(pt.locationDate || pt.timestamp || pt.fixDate || 0).getTime();
              if (Math.abs(tCurr - tPrev) < 4 * 3600 * 1000) {
                continue;
              }
            }
          }
          coordDedupedPoints.push(pt);
        }

        // B) Isolated Doppler Mirror Spike & Speed Outlier Filter:
        // Catches isolated points jumping >25km at impossible speed (>120 km/h) relative to both prev and next
        const outlierFilteredPoints: typeof sortedHistoryPoints = [];
        for (let i = 0; i < coordDedupedPoints.length; i++) {
          const pt = coordDedupedPoints[i];
          const prev = outlierFilteredPoints[outlierFilteredPoints.length - 1];
          const next = i + 1 < coordDedupedPoints.length ? coordDedupedPoints[i + 1] : null;

          let isSpike = false;
          if (prev && next) {
            const tPrev = new Date(prev.locationDate || prev.timestamp || prev.fixDate || 0).getTime();
            const tCurr = new Date(pt.locationDate || pt.timestamp || pt.fixDate || 0).getTime();
            const tNext = new Date(next.locationDate || next.timestamp || next.fixDate || 0).getTime();

            const dtPrevH = Math.max(0.001, (tCurr - tPrev) / 3600000);
            const dtNextH = Math.max(0.001, (tNext - tCurr) / 3600000);

            const dPrev = haversineKm(prev.lat, prev.lon, pt.lat, pt.lon);
            const dNext = haversineKm(pt.lat, pt.lon, next.lat, next.lon);

            const spdPrev = dPrev / dtPrevH;
            const spdNext = dNext / dtNextH;

            if ((spdPrev > 120 && dPrev > 25) || (spdNext > 120 && dNext > 25)) {
              const dDirect = haversineKm(prev.lat, prev.lon, next.lat, next.lon);
              const dtDirectH = Math.max(0.001, (tNext - tPrev) / 3600000);
              const spdDirect = dDirect / dtDirectH;

              if (spdDirect < 120 || spdDirect < Math.min(spdPrev, spdNext)) {
                isSpike = true;
              }
            }
          }

          if (!isSpike) {
            outlierFilteredPoints.push(pt);
          }
        }

        // C) Robust Excursion / Hairpin Reversal Filter
        // Catches both single-point spikes and multi-point buffered echo bursts (k = 3, 2, 1 consecutive points)
        // that jump >35km away from the base location and return to <25km of where they started.
        const cleanHistoryPoints: typeof sortedHistoryPoints = [];
        let curIdx = 0;
        while (curIdx < outlierFilteredPoints.length) {
          const prev = cleanHistoryPoints[cleanHistoryPoints.length - 1];
          if (prev && curIdx < outlierFilteredPoints.length - 1) {
            let matchedBurstLen = 0;
            for (let k = Math.min(3, outlierFilteredPoints.length - 1 - curIdx); k >= 1; k--) {
              const after = outlierFilteredPoints[curIdx + k];
              const dNet = haversineKm(prev.lat, prev.lon, after.lat, after.lon);
              if (dNet < 25) {
                let allAway = true;
                for (let j = 0; j < k; j++) {
                  const pt = outlierFilteredPoints[curIdx + j];
                  const dAway = haversineKm(prev.lat, prev.lon, pt.lat, pt.lon);
                  if (dAway < 35) {
                    allAway = false;
                    break;
                  }
                }
                if (allAway) {
                  matchedBurstLen = k;
                  break;
                }
              }
            }

            if (matchedBurstLen > 0) {
              console.warn(`[LiveTracking] Purged ${matchedBurstLen}-point excursion spike for ${pttId} at index ${curIdx}`);
              curIdx += matchedBurstLen;
              continue;
            }
          }

          cleanHistoryPoints.push(outlierFilteredPoints[curIdx]);
          curIdx++;
        }

        // 3. Map into clean [lat, lng] tuples for Leaflet's Polyline:
        // Relays every post-release position chronologically into an unbroken continuous path
        const polylineCoordinates = cleanHistoryPoints
          .filter(pt => (pt.lat !== undefined && (pt.lon !== undefined || (pt as any).lng !== undefined)) || (pt as any).HDD)
          .map(pt => [pt.lat ?? (pt as any).HDD?.lat, pt.lon ?? (pt as any).lng ?? (pt as any).HDD?.lng ?? (pt as any).HDD?.lon] as [number, number]);

        const polylineCoords: Array<[number, number]> = polylineCoordinates;
        const markers = cleanHistoryPoints;

        const styledSegments: Array<{ points: [number, number][]; kind: 'GPS' | 'TOUCHING_DOPPLER' }> = [];
        for (let i = 1; i < cleanHistoryPoints.length; i++) {
          const p1 = cleanHistoryPoints[i - 1];
          const p2 = cleanHistoryPoints[i];

          const kind = (p1.type === 'GPS' && p2.type === 'GPS') ? 'GPS' : 'TOUCHING_DOPPLER';
          styledSegments.push({
            points: [[p1.lat, p1.lon], [p2.lat, p2.lon]],
            kind
          });
        }

        if (markers.length > 0) {
          newPaths.push({
            id: pttId,
            path: markers,
            dopplerDots: [],
            polyline: polylineCoords,
            segments: polylineCoords.length > 0 ? [polylineCoords] : [],
            styledSegments: styledSegments,
            color: colors[index % colors.length],
            releaseDate: releaseDateStr
          });
        }
    });
    
    setHistoryPaths(newPaths);
  }, [showHistory, historyFixType, selectedTransmitterIds, rawHistoryCache.current, birds, transmitters]);

  // Filter transmitters for search suggestion
  const searchResults = useMemo(() => {
    const lowerQuery = searchQuery.toLowerCase();
    return transmitters.filter(t => 
        String(t.platform_id || '').toLowerCase().includes(lowerQuery)
    );
  }, [searchQuery, transmitters]);

  const handleSearchToggle = (pttId: string) => {
      if (selectedTransmitterIds.includes(pttId)) {
          setSelectedTransmitterIds(selectedTransmitterIds.filter(id => id !== pttId));
      } else {
          setSelectedTransmitterIds([...selectedTransmitterIds, pttId]);
          setShowHistory(true); // Auto-show history when selecting via search
      }
  };

  const clearSelection = () => {
      setSelectedTransmitterIds([]);
      setSearchQuery("");
      setShowHistory(false); 
      setHistoryFixType('All');
  };
  
  const selectAllFiltered = () => {
      const ids = searchResults.map(t => String(t.platform_id));
      const newSelection = Array.from(new Set([...selectedTransmitterIds, ...ids]));
      setSelectedTransmitterIds(newSelection);
      setShowHistory(true);
  };

  const [isExportingView, setIsExportingView] = useState(false);

  const handleExportViewToReport = async () => {
    setIsExportingView(true);
    try {
      let targetTransmitterId = '';
      if (selectedTransmitterIds && selectedTransmitterIds.length > 0) {
        targetTransmitterId = String(selectedTransmitterIds[0]);
      } else {
        targetTransmitterId = '244289';
      }

      const loadedHistory = rawHistoryCache.current || [];

      // Capture screenshot of the exact live tracking map view
      let snapshotDataUrl: string | undefined = undefined;
      const mapContainerEl = containerRef.current?.querySelector('.leaflet-container') as HTMLElement;
      if (mapContainerEl) {
        try {
          const canvas = await html2canvas(mapContainerEl, {
            useCORS: true,
            allowTaint: true,
            scale: 2,
            backgroundColor: '#ffffff',
            logging: false,
            ignoreElements: (el) => {
              return el.classList?.contains('leaflet-control-zoom') ||
                     el.classList?.contains('leaflet-control-attribution');
            },
            onclone: (clonedDoc) => {
              // Copy all live canvas layers (Google tiles, Leaflet vector canvas) so paths and tiles are never lost or blank
              const origCanvases = Array.from(mapContainerEl.querySelectorAll('canvas'));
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
            }
          });
          snapshotDataUrl = canvas.toDataURL('image/jpeg', 0.95);
        } catch (captureErr) {
          console.warn('Could not take live map screenshot:', captureErr);
        }
      }

      setExportedMapView({
        center: sharedMapCenter || [47.05, 67.32],
        zoom: sharedMapZoom || 9,
        baseLayer: activeLayer || 'google_hybrid',
        transmitterId: targetTransmitterId,
        transmitterIds: selectedTransmitterIds.length > 0 ? selectedTransmitterIds : [targetTransmitterId],
        historyPositions: loadedHistory.length > 0 ? loadedHistory : undefined,
        capturedAt: new Date().toISOString(),
        mapSnapshotImage: snapshotDataUrl
      });


      if (setQgisConnectActiveTab) {
        setQgisConnectActiveTab('custom-report');
      }
      if (setActiveTab) {
        setActiveTab('QGIS Connect');
      }
    } catch (e) {
      console.error('Error exporting view to report:', e);
    } finally {
      setIsExportingView(false);
    }
  };

  const handleGeoSearch = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!geoQuery.trim()) return;

    // Fast client-side parsing for all coordinate formats
    const coords = parseFlexibleCoordinates(geoQuery);
    if (coords) {
         setCustomFlyTo(coords);
         setSearchMarkerPos({ lat: coords.lat, lon: coords.lon, label: `Coordinates: ${coords.lat.toFixed(5)}, ${coords.lon.toFixed(5)}` });
         closeAllDropdowns();
         return;
    }

    // Match known field camps (e.g. مخيم جيزقازغان / مخيم ألماتي)
    const lowerQ = geoQuery.trim().toLowerCase();
    const matchedCamp = FIXED_FIELD_CAMPS.find(c =>
         lowerQ.includes(c.name.toLowerCase()) ||
         (c.nameEn && lowerQ.includes(c.nameEn.toLowerCase())) ||
         (c.id === 'almaty_camp' && (lowerQ.includes('ألماتي') || lowerQ.includes('الماتي') || lowerQ.includes('almaty'))) ||
         (c.id === 'zhezkazgan_camp' && (lowerQ.includes('جيزقازغان') || lowerQ.includes('zhezkazgan') || lowerQ.includes('جيز'))) ||
         (c.id === 'el_bnoud_camp' && (lowerQ.includes('البنود') || lowerQ.includes('بنود') || lowerQ.includes('bnoud') || lowerQ.includes('el bnoud'))) ||
         (c.id === 'uzbekistan_camp' && (lowerQ.includes('أوزبكستان') || lowerQ.includes('اوزبكستان') || lowerQ.includes('أوزباكستان') || lowerQ.includes('اوزباكستان') || lowerQ.includes('uzbekistan') || lowerQ.includes('uzbek')))
    );
    if (matchedCamp) {
         setCustomFlyTo({ lat: matchedCamp.lat, lon: matchedCamp.lon });
         setSearchMarkerPos({ lat: matchedCamp.lat, lon: matchedCamp.lon, label: `${matchedCamp.name} (${matchedCamp.nameEn})` });
         closeAllDropdowns();
         return;
    }
    
    setIsGeoSearching(true);
    setSearchMarkerPos(null);
    closeAllDropdowns(); // Close other UI elements

    try {
        // Try Nominatim OSM Geocoding first (instant, free, accurate for any location/city/country name)
        const nomRes = await fetch(`https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(geoQuery.trim())}`);
        if (nomRes.ok) {
            const nomData = await nomRes.json();
            if (Array.isArray(nomData) && nomData.length > 0) {
                const lat = parseFloat(nomData[0].lat);
                const lon = parseFloat(nomData[0].lon);
                if (!isNaN(lat) && !isNaN(lon)) {
                    setCustomFlyTo({ lat, lon });
                    setSearchMarkerPos({ lat, lon, label: nomData[0].display_name || geoQuery });
                    return;
                }
            }
        }

        const apiKey = process.env.API_KEY || (import.meta as any).env?.VITE_GEMINI_API_KEY;
        if (apiKey) {
            const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-pro:generateContent?key=${apiKey}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    contents: [{
                        parts: [{ text: `User Query: "${geoQuery}"\nFind the coordinates for this location using Google Search.\nReturn ONLY the latitude and longitude in this format: [COORDS: lat, lon]` }]
                    }]
                })
            });

            if (res.ok) {
                const data = await res.json();
                const fullText = data.candidates?.[0]?.content?.parts?.[0]?.text || "";
                const aiCoordMatch = fullText.match(/\[COORDS:\s*(-?\d+(\.\d+)?)[,\s]+(-?\d+(\.\d+)?)\]/);
                if (aiCoordMatch) {
                    const lat = parseFloat(aiCoordMatch[1]);
                    const lon = parseFloat(aiCoordMatch[3]);
                    setCustomFlyTo({ lat, lon });
                    setSearchMarkerPos({ lat, lon, label: geoQuery });
                }
            }
        }
    } catch (err) {
        console.error("Geo search error:", err);
    } finally {
        setIsGeoSearching(false);
    }
  };
  
  // Right-Click Context Menu Logic
  const handleContextMenu = async (e: L.LeafletMouseEvent) => {
      // If measuring, right click does nothing or cancels last point (optional, but preventing default here)
      if (isMeasuring) return;

      if (clickedPos) {
          // Toggle OFF if a marker is already there
          setClickedPos(null);
          setLocationName(null);
      } else {
          // Toggle ON
          setClickedPos({ lat: e.latlng.lat, lon: e.latlng.lng });
          setClickPopupOffset({ x: 0, y: 0 }); // Reset drag position
          setSearchMarkerPos(null); // Clear other markers
          
          // Auto-fetch name
          setLocationName("Fetching location name...");
          try {
             const apiKey = process.env.API_KEY || (import.meta as any).env?.VITE_GEMINI_API_KEY;
             if (!apiKey) {
                setLocationName("API Key Missing");
                return;
             }
             const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${apiKey}`, {
                 method: 'POST',
                 headers: { 'Content-Type': 'application/json' },
                 body: JSON.stringify({
                     contents: [{
                         parts: [{ text: `What is the name of the place at coordinates ${e.latlng.lat}, ${e.latlng.lng}? Return ONLY the location name (City, Country or Region).` }]
                     }]
                 })
             });
             const data = await res.json();
             const fullText = data.candidates?.[0]?.content?.parts?.[0]?.text || "";
             setLocationName(fullText.trim() || 'Unknown Location');
          } catch(err) {
              setLocationName("Unknown Location");
          }
      }
  };

  const handleMapClick = (e: L.LeafletMouseEvent) => {
    if (isMeasuring) {
        setMeasurePoints(prev => [...prev, e.latlng]);
    } else {
        // Normal click logic (optional: clear marker on normal click if desired, but user asked for right-click toggle)
        // setClickedPos({ lat: e.latlng.lat, lon: e.latlng.lng });
        setSearchMarkerPos(null);
    }
  };

  // Measurement distance calculation
  const calculateTotalDistance = useMemo(() => {
      if (measurePoints.length < 2) return 0;
      let totalDist = 0;
      for (let i = 0; i < measurePoints.length - 1; i++) {
          totalDist += measurePoints[i].distanceTo(measurePoints[i+1]);
      }
      return totalDist;
  }, [measurePoints]);
  
  const formatDistance = (meters: number) => {
      if (meters < 1000) return `${Math.round(meters)} m`;
      return `${(meters / 1000).toFixed(2)} km`;
  };

  // Find position to fly to
  const flyToPos = useMemo(() => {
      // Only fly if exactly one is selected
      if (selectedTransmitterIds.length === 1) {
          const pos = latestPositions.find(p => p.transmitter_id === selectedTransmitterIds[0]);
          if (pos) return pos;
      }
      return null;
  }, [selectedTransmitterIds, latestPositions]);

  // Drag Event Handlers
  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      // Handle Legend Drag
      if (isDraggingLegend) {
          const dx = e.clientX - dragStartRef.current.x;
          const dy = e.clientY - dragStartRef.current.y;
          setLegendOffset({
            x: initialOffsetRef.current.x + dx,
            y: initialOffsetRef.current.y + dy
          });
      }
      
      // Handle Click Popup Drag
      if (isDraggingClickPopup) {
          const dx = e.clientX - clickPopupStartRef.current.x;
          const dy = e.clientY - clickPopupStartRef.current.y;
          setClickPopupOffset({
            x: clickPopupInitialOffsetRef.current.x + dx,
            y: clickPopupInitialOffsetRef.current.y + dy
          });
      }

      // Handle Measure Tool Drag
      if (isDraggingMeasureTool) {
          const dx = e.clientX - measureToolDragStartRef.current.x;
          const dy = e.clientY - measureToolDragStartRef.current.y;
          setMeasureToolOffset({
            x: measureToolInitialOffsetRef.current.x + dx,
            y: measureToolInitialOffsetRef.current.y + dy
          });
      }
    };

    const handleMouseUp = () => {
      setIsDraggingLegend(false);
      setIsDraggingClickPopup(false);
      setIsDraggingMeasureTool(false);
    };

    if (isDraggingLegend || isDraggingClickPopup || isDraggingMeasureTool) {
      window.addEventListener('mousemove', handleMouseMove);
      window.addEventListener('mouseup', handleMouseUp);
    }

    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [isDraggingLegend, isDraggingClickPopup, isDraggingMeasureTool]);

  // Fullscreen Event Listener
  useEffect(() => {
    const onFullscreenChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
      // Force Leaflet to recalculate size after entering/exiting fullscreen
      setTimeout(() => {
        window.dispatchEvent(new Event('resize'));
      }, 100);
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, []);

  const toggleFullscreen = () => {
    if (!containerRef.current) return;
    const el = containerRef.current as any;
    
    if (isFullscreen) {
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      else if ((document as any).webkitFullscreenElement) (document as any).webkitExitFullscreen();
      setIsFullscreen(false);
    } else {
      if (el.requestFullscreen) {
        el.requestFullscreen().then(() => setIsFullscreen(true)).catch(() => setIsFullscreen(true));
      } else if (el.webkitRequestFullscreen) {
        try {
            el.webkitRequestFullscreen();
        } catch (e) {
            console.warn('webkitRequestFullscreen failed, using CSS fallback', e);
        }
        setIsFullscreen(true); // Force CSS fallback if native fails or silently does nothing
      } else {
        setIsFullscreen(true);
      }
    }
    
    // Force Leaflet to recalculate immediately
    setTimeout(() => {
        window.dispatchEvent(new Event('resize'));
    }, 150);
  };

  const handleLegendMouseDown = (e: React.MouseEvent) => {
    e.preventDefault(); 
    e.stopPropagation();
    setIsDraggingLegend(true);
    dragStartRef.current = { x: e.clientX, y: e.clientY };
    initialOffsetRef.current = { ...legendOffset };
  };
  
  const handleClickPopupMouseDown = (e: React.MouseEvent) => {
    e.preventDefault(); 
    e.stopPropagation();
    setIsDraggingClickPopup(true);
    clickPopupStartRef.current = { x: e.clientX, y: e.clientY };
    clickPopupInitialOffsetRef.current = { ...clickPopupOffset };
  };

  const handleMeasureToolMouseDown = (e: React.MouseEvent) => {
    e.preventDefault(); 
    e.stopPropagation();
    setIsDraggingMeasureTool(true);
    measureToolDragStartRef.current = { x: e.clientX, y: e.clientY };
    measureToolInitialOffsetRef.current = { ...measureToolOffset };
  };

  const handleDonutMouseDown = (e: React.MouseEvent | React.TouchEvent) => {
    e.stopPropagation();
    const clientX = 'touches' in e ? e.touches[0].clientX : e.clientX;
    const clientY = 'touches' in e ? e.touches[0].clientY : e.clientY;
    setIsDraggingDonut(true);
    donutDragStartRef.current = { x: clientX, y: clientY };
    donutInitialOffsetRef.current = { ...donutOffset };
  };

  useEffect(() => {
    const handleMouseMove = (e: MouseEvent | TouchEvent) => {
      if (isDraggingDonut) {
        const clientX = 'touches' in e ? e.touches[0].clientX : e.clientX;
        const clientY = 'touches' in e ? e.touches[0].clientY : e.clientY;
        const deltaX = clientX - donutDragStartRef.current.x;
        const deltaY = clientY - donutDragStartRef.current.y;
        setDonutOffset({
          x: donutInitialOffsetRef.current.x + deltaX,
          y: donutInitialOffsetRef.current.y + deltaY
        });
      }
    };

    const handleMouseUp = () => {
      if (isDraggingDonut) {
        setIsDraggingDonut(false);
      }
    };

    if (isDraggingDonut) {
      window.addEventListener('mousemove', handleMouseMove);
      window.addEventListener('mouseup', handleMouseUp);
      window.addEventListener('touchmove', handleMouseMove);
      window.addEventListener('touchend', handleMouseUp);
    }
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
      window.removeEventListener('touchmove', handleMouseMove);
      window.removeEventListener('touchend', handleMouseUp);
    };
  }, [isDraggingDonut]);

  const closeAllDropdowns = () => {
    setMobileToolsOpen(false);
    setWindyBulkOpen(false);
    setLayerOpen(false);
    setWeatherOpen(false);
    setStatusDropdownOpen(false);
    setHistoryOpen(false);
    setTempPopup(null); 
    setIsSearchFocused(false);
  };

  const handleWeatherClick = async (e: L.LeafletMouseEvent) => {
      // If measuring, don't allow weather clicks
      if (isMeasuring) return;

      try {
        const response = await fetch(
          `https://api.openweathermap.org/data/2.5/weather?lat=${e.latlng.lat}&lon=${e.latlng.lng}&units=metric&appid=${WEATHER_API_KEY}`
        );
        const data = await response.json();
        if (data.main) {
          setTempPopup({
            lat: e.latlng.lat,
            lon: e.latlng.lng,
            temp: data.main.temp,
            description: data.weather[0]?.description || 'Unknown'
          });
        }
      } catch (error) {
        console.error("Error fetching weather:", error);
      }
  };

  const getTileLayer = (layerId: string) => {
    switch(layerId) {
      case 'roadmap':
        return <TileLayer key="base-roadmap" url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" attribution='&copy; OpenStreetMap' crossOrigin="anonymous" zIndex={1} maxNativeZoom={19} maxZoom={21} />;
      case 'google_roadmap':
        return <TileLayer key="base-google_roadmap" url="https://mt1.google.com/vt/lyrs=m&x={x}&y={y}&z={z}" attribution='&copy; Google' crossOrigin="anonymous" zIndex={1} maxNativeZoom={20} maxZoom={21} />;
      case 'google_hybrid':
        return <TileLayer key="base-google_hybrid" url="https://mt1.google.com/vt/lyrs=y&x={x}&y={y}&z={z}" attribution='&copy; Google' crossOrigin="anonymous" zIndex={1} maxNativeZoom={20} maxZoom={21} />;
      case 'scienceterrain':
        return <TileLayer key="base-scienceterrain" url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}" attribution='&copy; Esri' crossOrigin="anonymous" zIndex={1} maxNativeZoom={19} maxZoom={21} />;
      case 'maptiler_outdoor':
        return <TileLayer key="base-maptiler_outdoor" url="https://api.maptiler.com/maps/satellite/{z}/{x}/{y}.jpg?key=wSEj7Jfw4drYYrF3X294" attribution='&copy; MapTiler' crossOrigin="anonymous" zIndex={1} maxNativeZoom={20} maxZoom={21} />;
      default:
        return <TileLayer key={`base-${layerId || 'default'}`} url="https://mt1.google.com/vt/lyrs=m&x={x}&y={y}&z={z}" attribution='&copy; Google' crossOrigin="anonymous" zIndex={1} maxNativeZoom={20} maxZoom={21} />;
    }
  };

  const layers = [
    { id: 'google_roadmap', name: 'Google Maps' },
    { id: 'google_hybrid', name: 'Google Satellite' },
    { id: 'maptiler_outdoor', name: 'MapTiler Outdoor' },
    { id: 'roadmap', name: 'OpenStreetMap' },
    { id: 'scienceterrain', name: 'Satellite Imagery' },
  ];
  
  const weatherLayers = [
    { id: 'none', name: 'None' },
    { id: 'clouds_new', name: 'Clouds' },
    { id: 'precipitation_new', name: 'Precipitation' },
    { id: 'temp_new', name: 'Temperature' },
    { id: 'wind_new', name: 'Wind Speed' },
  ];

  const weatherOptions = [
    { value: "temp", label: "Temperature", layerId: "temp_new" },
    { value: "wind", label: "Wind", layerId: "wind_new" },
    { value: "clouds", label: "Clouds", layerId: "clouds_new" },
    { value: "rain", label: "Precipitation", layerId: "precipitation_new" },
    { value: "pressure", label: "Pressure", layerId: "pressure_new" },
  ];

  const weatherOpacities = useMemo(
    () => computeWeatherTileLayerOpacities(weatherLayerOpacity),
    [weatherLayerOpacity]
  );

  const renderWeatherOverlayBody = (closeOnLayerSelect: boolean) => (
    <>
      <div className="space-y-1">
        {weatherLayers.map(layer => (
          <button
            key={layer.id}
            onClick={() => {
              setActiveWeatherLayer(layer.id);
              if (closeOnLayerSelect) setWeatherOpen(false);
            }}
            className={`w-full text-left px-3 py-2 rounded-md text-sm flex items-center justify-between ${
              activeWeatherLayer === layer.id
                ? 'bg-brand-50 text-brand-700 font-medium'
                : 'text-gray-600 hover:bg-gray-50'
            }`}
          >
            {layer.name}
            {activeWeatherLayer === layer.id && <CheckCircle2 size={14} className="text-brand-500" />}
          </button>
        ))}
      </div>

      {/* Weather Layer Opacity Settings (50% = baseline/current intensity) */}
      <div
        className="mt-3 pt-3 border-t border-gray-100"
        onMouseDown={(e) => e.stopPropagation()}
        onTouchStart={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-2">
          <span className="text-[11px] font-bold text-gray-500 uppercase tracking-wider flex items-center gap-1.5">
            <SlidersHorizontal size={12} className="text-brand-500" />
            Layer Opacity
          </span>
          <div className="flex items-center gap-1.5">
            {weatherLayerOpacity !== DEFAULT_WEATHER_LAYER_OPACITY && (
              <button
                type="button"
                onClick={() => setWeatherLayerOpacity(DEFAULT_WEATHER_LAYER_OPACITY)}
                className="text-[10px] font-semibold text-gray-400 hover:text-brand-600 transition-colors"
                title="Reset opacity to 50%"
              >
                Reset
              </button>
            )}
            <span className="text-[11px] font-bold px-1.5 py-0.5 rounded bg-brand-50 text-brand-700 tabular-nums">
              {weatherLayerOpacity}%
            </span>
          </div>
        </div>

        <input
          type="range"
          min={0}
          max={100}
          step={1}
          value={weatherLayerOpacity}
          onChange={(e) => setWeatherLayerOpacity(Number(e.target.value))}
          aria-label="Weather layer opacity"
          className="w-full h-1.5 bg-gray-200 rounded-lg appearance-none cursor-pointer accent-brand-500"
        />

        <div className="flex items-center justify-between text-[10px] text-gray-400 mt-1 px-0.5">
          <span>Less</span>
          <span className={weatherLayerOpacity === DEFAULT_WEATHER_LAYER_OPACITY ? 'text-brand-600 font-semibold' : ''}>
            50% (Default)
          </span>
          <span>More</span>
        </div>

        <div className="grid grid-cols-5 gap-1 mt-2">
          {WEATHER_OPACITY_PRESETS.map((preset) => (
            <button
              key={preset}
              type="button"
              onClick={() => setWeatherLayerOpacity(preset)}
              className={`py-1 rounded text-[10px] font-semibold border transition-colors ${
                weatherLayerOpacity === preset
                  ? 'bg-brand-50 text-brand-700 border-brand-300'
                  : 'bg-gray-50 text-gray-600 border-gray-200 hover:bg-gray-100'
              }`}
            >
              {preset}%
            </button>
          ))}
        </div>

        {activeWeatherLayer === 'none' && (
          <p className="text-[10px] text-gray-400 italic mt-2">
            Select a weather layer above to preview opacity.
          </p>
        )}
      </div>
    </>
  );

  const renderTrackingMap = () => (
    <div className="relative w-full h-full" style={{ height: '100%', width: '100%', minHeight: '400px' }}>
        <MapContainer 
            center={sharedMapCenter} 
            zoom={sharedMapZoom} 
            minZoom={3}
            zoomSnap={0.1}
            zoomDelta={0.25}
            wheelPxPerZoomLevel={240}
            wheelDebounceTime={40}
            maxBounds={[[-90, -180], [90, 180]]}
            preferCanvas={true}
            className={`w-full h-full z-0 ${isMeasuring ? 'cursor-crosshair' : ''}`}
            style={{ height: '100%', width: '100%' }}
            zoomControl={false}
        >
            <SmoothCtrlZoom ctrlStep={0.15} />
            <MapController selectedPos={flyToPos} customFlyTo={customFlyTo} />
            <MapResizeHandler viewMode={viewMode} />
            
            <MapEventsHandler 

                closeDropdowns={closeAllDropdowns} 
                onWeatherClick={handleWeatherClick}
                activeWeatherLayer={activeWeatherLayer}
                onMapClick={handleMapClick}
                onContextMenu={handleContextMenu}
                setSharedMapCenter={setSharedMapCenter}
                setSharedMapZoom={setSharedMapZoom}
            />
            
            {getTileLayer(activeLayer)}
            
            {showLabels && (
                 <TileLayer 
                    key="overlay-google-labels"
                    url="https://mt1.google.com/vt/lyrs=h&x={x}&y={y}&z={z}" 
                    attribution="&copy; Google"
                    zIndex={500}
                 />
            )}

            {activeWeatherLayer !== 'none' && (
                <>
                    <TileLayer
                        key={`${activeWeatherLayer}-base`}
                        url={`https://tile.openweathermap.org/map/${activeWeatherLayer}/{z}/{x}/{y}.png?appid=${WEATHER_API_KEY}`}
                        attribution='&copy; OpenWeatherMap'
                        zIndex={600}
                        opacity={weatherOpacities.base}
                        maxNativeZoom={18}
                        maxZoom={19}
                        className="filter contrast-150 saturate-[3] brightness-110"
                    />
                    {weatherOpacities.boost1 > 0 && (
                        <TileLayer
                            key={`${activeWeatherLayer}-boost-1`}
                            url={`https://tile.openweathermap.org/map/${activeWeatherLayer}/{z}/{x}/{y}.png?appid=${WEATHER_API_KEY}`}
                            attribution=""
                            zIndex={601}
                            opacity={weatherOpacities.boost1}
                            maxNativeZoom={18}
                            maxZoom={19}
                            className="filter contrast-150 saturate-[3] brightness-110"
                        />
                    )}
                    {weatherOpacities.boost2 > 0 && (
                        <TileLayer
                            key={`${activeWeatherLayer}-boost-2`}
                            url={`https://tile.openweathermap.org/map/${activeWeatherLayer}/{z}/{x}/{y}.png?appid=${WEATHER_API_KEY}`}
                            attribution=""
                            zIndex={602}
                            opacity={weatherOpacities.boost2}
                            maxNativeZoom={18}
                            maxZoom={19}
                            className="filter contrast-150 saturate-[3] brightness-110"
                        />
                    )}
                </>
            )}

            {/* GEE Satellite Layers */}
            {activeGeeLayer === 'ndvi' && geeNdviTileUrl && (
                <TileLayer key={`gee-ndvi-${geeNdviTileUrl}`} url={geeNdviTileUrl} zIndex={400} />
            )}
            {activeGeeLayer === 'savi' && geeSaviTileUrl && (
                <TileLayer key={`gee-savi-${geeSaviTileUrl}`} url={geeSaviTileUrl} zIndex={400} />
            )}
            {activeGeeLayer === 'ndwi' && geeNdwiTileUrl && (
                <TileLayer key={`gee-ndwi-${geeNdwiTileUrl}`} url={geeNdwiTileUrl} zIndex={400} />
            )}
            {activeGeeLayer === 'lst' && geeLstTileUrl && (
                <TileLayer key={`gee-lst-${geeLstTileUrl}`} url={geeLstTileUrl} zIndex={400} />
            )}
            
            {/* QGIS Imported Vector Layers */}
            {qgisLayers && qgisLayers.filter(l => l.visible && l.type === 'file' && qgisGeoJSONCache?.[l.id]).map(layer => (
                <GeoJSON 
                  key={`qgis-${layer.id}-${JSON.stringify(layer.style)}`}
                  data={qgisGeoJSONCache[layer.id]}
                  style={(feature) => ({
                    color: feature?.properties?._color || layer.style.color,
                    fillColor: feature?.properties?._color || layer.style.fillColor,
                    fillOpacity: layer.style.fillOpacity,
                    weight: layer.style.weight,
                    radius: layer.style.radius || 6
                  })}
                  pointToLayer={(feature, latlng) => {
                    const featColor = feature?.properties?._color || layer.style.fillColor;
                    const strokeColor = feature?.properties?._color || layer.style.color;
                    return L.circleMarker(latlng, {
                      radius: layer.style.radius || 6,
                      fillColor: featColor,
                      color: strokeColor,
                      weight: layer.style.weight,
                      opacity: 1,
                      fillOpacity: layer.style.fillOpacity
                    });
                  }}
                  onEachFeature={(feature, leafletLayer) => {
                    if (feature.properties) {
                      const props = Object.entries(feature.properties)
                        .filter(([k, v]) => v !== null && v !== undefined && k !== '_color')
                        .map(([k, v]) => `<b>${k === '_qgisLayer' ? 'QGIS Layer' : k}:</b> ${v}`)
                        .join('<br/>');
                      if (props) {
                        leafletLayer.bindPopup(`<div style="max-height:200px;overflow-y:auto;font-size:12px"><b style="color:#059669">${feature.properties._qgisLayer || layer.name}</b><br/><hr style="margin:4px 0;border-color:#e5e7eb"/>${props}</div>`);
                      }
                    }
                  }}
                />
            ))}

            {/* QGIS WMS Layers */}
            {qgisLayers && qgisLayers.filter(l => l.visible && l.type === 'wms' && l.sourceUrl).map(layer => (
                <TileLayer
                  key={`wms-${layer.id}`}
                  url={`${layer.sourceUrl}${layer.sourceUrl!.includes('?') ? '&' : '?'}service=WMS&request=GetMap&layers=${layer.wmsLayers || ''}&styles=&format=image/png&transparent=true&version=1.1.1&srs=EPSG:4326&bbox={bbox-epsg-3857}&width=256&height=256`}
                  zIndex={layer.zIndex || 700}
                />
            ))}

            {/* Historical Tracks */}
            {showHistory && (
                <HistoryTrackLayer
                    mode="live"
                    historyPaths={historyPaths}
                    timeZone={timeZone}
                    renderPointMarker={(point, pttId, color) => (
                        <HistoricalMarker
                            key={`${pttId}-${point.timestamp}`}
                            point={point}
                            pttId={pttId}
                            color={color}
                            timeZone={timeZone}
                        />
                    )}
                />
            )}
            
            <ZoomControl position="bottomright" />
            <ScaleControl position="bottomleft" />

            {/* Standard Bird Markers (PREVIOUS DESIGN RESTORED) */}
            {latestPositions
                .filter(pos => {
                    const t = transmitters.find(tr => String(tr.platform_id) === String(pos.transmitter_id));
                    const st = t?.derived_status || t?.status;
                    if (st === 'Static test' || st === 'Static Test' || st === 'static') return false; // Handled exclusively by StaticTestClusteredMarkers below
                    const hasFixInCurrentMonth = Boolean(hasCurrentMonthFixesMap.get(String(pos.transmitter_id)) || (pos.timestamp && getYearMonthKey(pos.timestamp) === currentYearMonthKey));
                    return t ? isVisibleOnLiveMap(t, selectedStatus, hasFixInCurrentMonth) : true;
                })
                .map((pos) => {
                    const transmitter = transmitters.find(t => String(t.platform_id) === String(pos.transmitter_id));
                    const bird = findBirdForTransmitter(birds, transmitter?.bird_id);
                    
                    return (
                        <TransmitterMarker 
                            key={pos.id} 
                            pos={pos}
                            transmitter={transmitter}
                            bird={bird}
                            timeZone={timeZone}
                            setSelectedTransmitterIds={setSelectedTransmitterIds}
                            setShowHistory={setShowHistory}
                            setNavTarget={setNavTarget}
                            isTrackingUser={isTrackingUser}
                            latestPositions={latestPositions}
                            transmitters={transmitters}
                            birds={birds}
                            historyPaths={historyPaths}
                            historyFixType={historyFixType}
                            isMeasuring={isMeasuring}
                            onMeasurePoint={(lat, lon) => setMeasurePoints(prev => [...prev, L.latLng(lat, lon)])}
                        />
                    );
                })
            }

            {/* Static Test Markers (CLUSTERED WITH YELLOW BADGES ONLY FOR STATIC TEST) */}
            <StaticTestClusteredMarkers 
                staticTestPositions={latestPositions.filter(pos => {
                    const t = transmitters.find(tr => String(tr.platform_id) === String(pos.transmitter_id));
                    const st = t?.derived_status || t?.status;
                    return st === 'Static test' || st === 'Static Test';
                })}
                transmitters={transmitters}
                birds={birds}
                timeZone={timeZone}
                setSelectedTransmitterIds={setSelectedTransmitterIds}
                setShowHistory={setShowHistory}
                setNavTarget={setNavTarget}
                isTrackingUser={isTrackingUser}
                historyPaths={historyPaths}
                historyFixType={historyFixType}
                isMeasuring={isMeasuring}
                onMeasurePoint={(lat, lon) => setMeasurePoints(prev => [...prev, L.latLng(lat, lon)])}
            />


            {/* User GPS Location & Navigation Line */}
            {userLocation && (
                <>
                    {userLocation.accuracy && (
                        <CircleMarker 
                            center={[userLocation.lat, userLocation.lon]} 
                            radius={Math.min(userLocation.accuracy / 2, 100)} 
                            pathOptions={{ color: '#0ea5e9', fillColor: '#0ea5e9', fillOpacity: 0.1, weight: 1 }} 
                        />
                    )}
                    {(() => {
                        let bearing = 0;
                        if (navTarget) {
                            const dLon = (navTarget.lon - userLocation.lon) * Math.PI / 180;
                            const lat1r = userLocation.lat * Math.PI / 180;
                            const lat2r = navTarget.lat * Math.PI / 180;
                            const yB = Math.sin(dLon) * Math.cos(lat2r);
                            const xB = Math.cos(lat1r) * Math.sin(lat2r) - Math.sin(lat1r) * Math.cos(lat2r) * Math.cos(dLon);
                            bearing = (Math.atan2(yB, xB) * 180 / Math.PI + 360) % 360;
                        }
                        const rotation = userLocation.heading !== null && userLocation.heading !== undefined && !isNaN(userLocation.heading) ? userLocation.heading : 0;

                        return (
                            <Marker
                                position={[userLocation.lat, userLocation.lon]}
                                icon={L.divIcon({
                                    className: 'bg-transparent',
                                    html: `<svg width="40" height="40" viewBox="0 0 40 40" style="transform: rotate(${rotation}deg); transform-origin: center center; filter: drop-shadow(0 4px 6px rgba(0,0,0,0.6)); overflow: visible;">
                                        <path d="M 20 4 L 34 34 L 20 28 L 6 34 Z" fill="#0ea5e9" stroke="#0284c7" stroke-width="2" stroke-linejoin="round" />
                                    </svg>`,
                                    iconSize: [40, 40],
                                    iconAnchor: [20, 20]
                                })}
                                zIndexOffset={2000}
                            >
                                <Popup>Your Location</Popup>
                            </Marker>
                        );
                    })()}
                    {navTarget && (() => {
                        return (
                            <>
                                {/* Glow line */}
                                <Polyline 
                                    positions={[[userLocation.lat, userLocation.lon], [navTarget.lat, navTarget.lon]]}
                                    pathOptions={{ color: '#065f46', weight: 14, opacity: 0.3 }}
                                />
                                {/* Main nav line */}
                                <Polyline 
                                    positions={[[userLocation.lat, userLocation.lon], [navTarget.lat, navTarget.lon]]}
                                    pathOptions={{ color: '#10b981', weight: 7, opacity: 0.95 }}
                                />
                            </>
                        );
                    })()}
                </>
            )}

            {/* Measurement Tool Drawing */}
            {isMeasuring && measurePoints.length > 0 && (
                <>
                    <Polyline 
                        positions={measurePoints}
                        pathOptions={{ color: '#eab308', weight: 3, dashArray: '8, 8', opacity: 0.8 }}
                    />
                    {measurePoints.map((point, idx) => (
                        <Marker 
                            key={`measure-${idx}`}
                            position={point}
                            icon={idx === measurePoints.length - 1 ? measureEndIcon : measureDotIcon}
                            zIndexOffset={1000}
                        >
                            {idx === measurePoints.length - 1 && measurePoints.length > 1 && (
                                <Tooltip permanent direction="right" offset={[10, 0]} className="!bg-slate-900 !text-white !border-0 !rounded-md !px-2 !py-1 !font-bold !shadow-md">
                                    {formatDistance(calculateTotalDistance)}
                                </Tooltip>
                            )}
                        </Marker>
                    ))}
                </>
            )}

            {/* Search Result Marker */}
            {searchMarkerPos && (
                <Marker 
                    ref={searchMarkerRef}
                    position={[searchMarkerPos.lat, searchMarkerPos.lon]}
                    icon={blueIcon}
                    zIndexOffset={1000} // Ensure it's on top
                >
                    <Popup>
                        <div className="p-1 text-center" style={{ fontFamily: "'Sakkal Majalla', sans-serif" }}>
                            <div className="font-bold text-blue-700 text-sm mb-1">{searchMarkerPos.label}</div>
                            <div className="text-xs text-gray-500">{searchMarkerPos.lat?.toFixed(5)}, {searchMarkerPos.lon?.toFixed(5)}</div>
                        </div>
                    </Popup>
                </Marker>
            )}

            {/* User Click Marker (Without internal Popup) */}
            {clickedPos && !isMeasuring && (
                <Marker
                    ref={clickMarkerRef}
                    position={[clickedPos.lat, clickedPos.lon]}
                    icon={targetIcon}
                    zIndexOffset={999}
                />
            )}

            {/* Fixed Field Camps (e.g. مخيم جيزقازغان 47.143761, 67.810600) */}
            {showFieldCamps && FIXED_FIELD_CAMPS.map((camp) => (
                <Marker
                    key={camp.id}
                    position={[camp.lat, camp.lon]}
                    icon={createCampIcon(camp.name)}
                    zIndexOffset={1200}
                    eventHandlers={{
                        click: (e) => {
                            if (isMeasuring) {
                                L.DomEvent.stopPropagation(e);
                                e.target.closePopup();
                                setMeasurePoints(prev => [...prev, L.latLng(camp.lat, camp.lon)]);
                            }
                        },
                        popupopen: (e) => {
                            if (isMeasuring) e.target.closePopup();
                        }
                    }}
                >
                    {!isMeasuring && (
                    <Popup className="camp-popup" minWidth={240}>
                        <div className="p-1 space-y-2.5" style={{ fontFamily: "'Sakkal Majalla', sans-serif" }}>
                            <div className="flex items-center gap-2.5 border-b border-gray-100 pb-2">
                                <div className="w-9 h-9 rounded-full bg-emerald-600 text-white flex items-center justify-center font-bold text-lg shadow-sm flex-shrink-0">
                                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                                        <path d="M19 20 10 4 1 20h18Z" fill="#34d399" fillOpacity="0.35"/>
                                        <path d="M10 4 23 20"/>
                                        <path d="m10 4 4.5 16"/>
                                    </svg>
                                </div>
                                <div className="flex-1 min-w-0">
                                    <h4 className="font-bold text-gray-900 text-base leading-tight">{camp.name}</h4>
                                    <span className="text-[11px] text-emerald-700 font-semibold block">{camp.nameEn} • {camp.country}</span>
                                </div>
                            </div>

                            {(() => {
                                const cSys = formatCoordinateSystems(camp.lat, camp.lon);
                                return (
                                    <div className="bg-slate-50 dark:bg-slate-800/60 rounded-lg p-2.5 text-xs space-y-1.5 border border-slate-100 dark:border-slate-700">
                                        <div className="flex justify-between items-center text-gray-600 dark:text-gray-300">
                                            <span className="text-gray-400 font-semibold font-sans">HDD:</span>
                                            <span className="font-mono font-bold text-gray-900 dark:text-white select-all">{cSys.HDD}</span>
                                        </div>
                                        <div className="flex justify-between items-center text-gray-600 dark:text-gray-300">
                                            <span className="text-gray-400 font-semibold font-sans">HDDMM:</span>
                                            <span className="font-mono font-bold text-emerald-700 dark:text-emerald-400 select-all">{cSys.HDMM}</span>
                                        </div>
                                        {camp.region && (
                                            <div className="flex justify-between items-center text-gray-600 dark:text-gray-300 pt-1 border-t border-slate-200/60 dark:border-slate-700">
                                                <span className="text-gray-400 font-medium">المنطقة (Region):</span>
                                                <span className="font-semibold text-gray-800 dark:text-gray-200">{camp.region}</span>
                                            </div>
                                        )}
                                    </div>
                                );
                            })()}

                            <div className="flex gap-2 pt-0.5">
                                <button
                                    onClick={() => {
                                        setCustomFlyTo({ lat: camp.lat, lon: camp.lon });
                                    }}
                                    className="flex-1 py-1.5 px-2 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 font-bold text-xs rounded-lg transition-colors flex items-center justify-center gap-1 border border-emerald-200"
                                >
                                    <Crosshair size={13} />
                                    <span>تكبير (Center)</span>
                                </button>
                                <button
                                    onClick={() => {
                                        setNavTarget({ id: camp.id, lat: camp.lat, lon: camp.lon });
                                        if (!isTrackingUser) toggleUserTracking();
                                    }}
                                    className="flex-1 py-1.5 px-2 bg-brand-500 hover:bg-brand-600 text-white font-bold text-xs rounded-lg transition-colors flex items-center justify-center gap-1 shadow-sm"
                                >
                                    <Navigation size={13} />
                                    <span>ملاحة (Navigate)</span>
                                </button>
                            </div>
                        </div>
                    </Popup>
                    )}
                </Marker>
            ))}

            {/* Garmin GPS Trajets (GPX) — split into ground segments (no flight links between countries) */}
            {showGarminTracks && garminTracks.map((track) => {
                const trackColor = track.color || '#f97316';
                const groundSegments = reconstructTrackSegments(track);
                const groundDistKm = Math.round(
                    groundSegments.reduce((sum, seg) => {
                        let d = 0;
                        for (let i = 1; i < seg.length; i++) {
                            d += haversineKm(seg[i - 1].lat, seg[i - 1].lon, seg[i].lat, seg[i].lon);
                        }
                        return sum + d;
                    }, 0) * 100
                ) / 100;
                const firstSeg = groundSegments[0];
                const lastSeg = groundSegments[groundSegments.length - 1];
                const firstPt = firstSeg?.[0] ? [firstSeg[0].lat, firstSeg[0].lon] as [number, number] : undefined;
                const lastPt = lastSeg?.[lastSeg.length - 1] ? [lastSeg[lastSeg.length - 1].lat, lastSeg[lastSeg.length - 1].lon] as [number, number] : undefined;
                return (
                    <React.Fragment key={track.id}>
                        {groundSegments.map((seg, segIdx) => {
                            const segLatLngs: [number, number][] = seg.map(pt => [pt.lat, pt.lon]);
                            if (segLatLngs.length < 2) return null;
                            return (
                                <Polyline
                                    key={`${track.id}-seg-${segIdx}`}
                                    positions={segLatLngs}
                                    interactive={!isMeasuring}
                                    pathOptions={{ color: trackColor, weight: 3.5, opacity: 0.9 }}
                                >
                                    {!isMeasuring && (
                                    <Popup minWidth={210}>
                                        <div className="p-1 space-y-1.5 text-xs">
                                            <div className="flex items-center gap-2 font-bold text-gray-900 border-b border-gray-100 pb-1">
                                                <span className="w-2.5 h-2.5 rounded-full flex-shrink-0" style={{ backgroundColor: trackColor }} />
                                                <span className="truncate">{track.name}</span>
                                            </div>
                                            <div className="text-gray-600 space-y-0.5">
                                                <div>Ground Distance: <span className="font-semibold text-gray-900">{groundDistKm} km</span></div>
                                                <div>Segments: <span className="font-semibold text-gray-900">{groundSegments.length}</span> · Points: <span className="font-semibold text-gray-900">{track.pointCount}</span></div>
                                                {track.startTime && <div>Start: <span className="font-mono">{formatDateTime(track.startTime)}</span></div>}
                                                {track.endTime && <div>End: <span className="font-mono">{formatDateTime(track.endTime)}</span></div>}
                                            </div>
                                            <button
                                                onClick={() => setCustomFlyTo({ lat: segLatLngs[0][0], lon: segLatLngs[0][1] })}
                                                className="w-full mt-1 py-1 px-2 bg-orange-50 hover:bg-orange-100 text-orange-700 font-bold rounded border border-orange-200 flex items-center justify-center gap-1"
                                            >
                                                <Crosshair size={12} /> Center on Segment
                                            </button>
                                        </div>
                                    </Popup>
                                    )}
                                </Polyline>
                            );
                        })}
                        {firstPt && (
                            <CircleMarker
                                center={firstPt}
                                radius={5}
                                pathOptions={{ color: '#ffffff', weight: 2, fillColor: '#16a34a', fillOpacity: 1 }}
                            >
                                <Tooltip direction="top">{track.name} (Start)</Tooltip>
                            </CircleMarker>
                        )}
                        {lastPt && (track.points?.length || 0) > 1 && (
                            <CircleMarker
                                center={lastPt}
                                radius={5}
                                pathOptions={{ color: '#ffffff', weight: 2, fillColor: trackColor, fillOpacity: 1 }}
                            >
                                <Tooltip direction="top">{track.name} (End)</Tooltip>
                            </CircleMarker>
                        )}
                        {(track.waypoints || []).map((wp, wIdx) => (
                            <CircleMarker
                                key={`${track.id}-wp-${wIdx}`}
                                center={[wp.lat, wp.lon]}
                                radius={5}
                                pathOptions={{ color: '#ffffff', weight: 1.5, fillColor: trackColor, fillOpacity: 0.95 }}
                                eventHandlers={{
                                    click: (e) => {
                                        if (isMeasuring) {
                                            L.DomEvent.stopPropagation(e);
                                            e.target.closePopup();
                                            setMeasurePoints(prev => [...prev, L.latLng(wp.lat, wp.lon)]);
                                        }
                                    }
                                }}
                            >
                                {!isMeasuring && (
                                <Popup>
                                    <div className="text-xs space-y-0.5">
                                        <div className="font-bold text-gray-900">{wp.name || `Waypoint ${wIdx + 1}`}</div>
                                        {wp.desc && <div className="text-gray-600">{wp.desc}</div>}
                                        {wp.ele !== undefined && <div>Elevation: {Math.round(wp.ele)} m</div>}
                                        <div className="font-mono text-[11px] text-gray-500">{wp.lat.toFixed(5)}, {wp.lon.toFixed(5)}</div>
                                    </div>
                                </Popup>
                                )}
                            </CircleMarker>
                        ))}
                    </React.Fragment>
                );
            })}

            {/* Weather Popup */}
            {tempPopup && (
                <Popup position={[tempPopup.lat, tempPopup.lon]} className="weather-mini-popup">
                    <div 
                        onClick={(e) => {
                            e.stopPropagation(); 
                            setTempPopup(null);
                        }}
                        className="text-center cursor-pointer hover:bg-gray-50 transition-colors rounded py-0.5 px-1" 
                        title="Click to close"
                        style={{ fontFamily: "'Sakkal Majalla', sans-serif" }}
                    >
                        <div className="text-[9px] text-gray-500 font-semibold uppercase tracking-tight mb-0.5 whitespace-nowrap overflow-hidden text-ellipsis">{tempPopup.description}</div>
                        <div className={`text-base font-bold leading-none ${
                            tempPopup.temp > 30 ? 'text-red-500' : 
                            tempPopup.temp > 20 ? 'text-orange-500' : 
                            tempPopup.temp > 10 ? 'text-brand-500' : 'text-blue-500'
                        }`}>
                            {Math.round(tempPopup.temp)}°C
                        </div>
                    </div>
                </Popup>
            )}
        </MapContainer>

        {/* Custom Draggable Bottom Popup for Right-Click Selection */}
        {clickedPos && !isMeasuring && (
             <div 
                className="absolute z-[500] bottom-10 left-1/2 -translate-x-1/2 bg-white rounded-xl shadow-xl border border-gray-200 overflow-hidden flex flex-col min-w-[280px]"
                style={{ 
                    transform: `translate(calc(-50% + ${clickPopupOffset.x}px), ${clickPopupOffset.y}px)`,
                    cursor: isDraggingClickPopup ? 'grabbing' : 'default'
                }}
             >
                 <div 
                    className="p-2 bg-blue-50 border-b border-blue-100 flex justify-between items-center cursor-grab active:cursor-grabbing select-none"
                    onMouseDown={handleClickPopupMouseDown}
                 >
                     <div className="flex items-center gap-2">
                         <Crosshair size={14} className="text-blue-600" />
                         <span className="text-xs font-bold text-blue-900 uppercase">Selected Location</span>
                     </div>
                     <div className="flex items-center gap-2">
                         <GripHorizontal size={14} className="text-blue-300" />
                         <button onClick={() => setClickedPos(null)} className="text-blue-400 hover:text-blue-600">
                             <X size={14} />
                         </button>
                     </div>
                 </div>
                 
                 <div className="p-3 bg-white space-y-3">
                     {/* Location Name */}
                     <div className="text-center border-b border-gray-50 pb-2">
                         <h3 className="font-bold text-gray-800 text-sm leading-tight" style={{ fontFamily: "'Sakkal Majalla', sans-serif" }}>
                            {locationName || "Unidentified Location"}
                         </h3>
                         {locationName === "Fetching location name..." && <Loader2 size={12} className="animate-spin inline-block ml-1 text-blue-500" />}
                     </div>

                     {/* Coordinates */}
                     {(() => {
                        const coords = formatCoordinateSystems(clickedPos.lat, clickedPos.lon);
                        return (
                            <div className="space-y-1.5">
                                <div className="flex justify-between items-center bg-gray-50 px-2 py-1 rounded">
                                    <span className="text-[10px] font-bold text-gray-400 uppercase">HDD</span>
                                    <span className="text-[13px] font-bold text-slate-700 tracking-wide" style={{ fontFamily: "'Sakkal Majalla', sans-serif" }}>{coords.HDD}</span>
                                </div>
                                <div className="flex justify-between items-center bg-gray-50 px-2 py-1 rounded">
                                    <span className="text-[10px] font-bold text-gray-400 uppercase">HDMM</span>
                                    <span className="text-[13px] font-bold text-slate-700 tracking-wide" style={{ fontFamily: "'Sakkal Majalla', sans-serif" }}>{coords.HDMM}</span>
                                </div>
                                <div className="flex justify-between items-center bg-gray-50 px-2 py-1 rounded">
                                    <span className="text-[10px] font-bold text-gray-400 uppercase">HDMS</span>
                                    <span className="text-[13px] font-bold text-slate-700 tracking-wide" style={{ fontFamily: "'Sakkal Majalla', sans-serif" }}>{coords.HDMS}</span>
                                </div>
                            </div>
                        );
                     })()}
                 </div>
             </div>
        )}

        {/* Measurement Tool Overlay Controls */}
        {isMeasuring && (
            <div 
                className={`absolute ${isMobileScreen ? 'bottom-12' : 'bottom-10'} left-1/2 -translate-x-1/2 z-[500] flex items-center gap-2 sm:gap-3 bg-slate-900/90 backdrop-blur text-white px-3.5 sm:px-4 py-2 rounded-full shadow-xl border border-slate-700 cursor-grab active:cursor-grabbing select-none animate-in fade-in slide-in-from-bottom-4 max-w-[95vw]`}
                style={{ 
                    transform: `translate(calc(-50% + ${measureToolOffset.x}px), ${measureToolOffset.y}px)`
                }}
                onMouseDown={handleMeasureToolMouseDown}
            >
                 <div className="flex items-center gap-1.5 text-yellow-400 flex-shrink-0">
                      <Ruler size={16} />
                      <span className="text-xs sm:text-sm font-bold whitespace-nowrap">{isMobileScreen ? 'Distance' : 'Measurement Mode'}</span>
                 </div>
                 
                 <div className="h-4 sm:h-5 w-px bg-slate-600 mx-0.5 sm:mx-1 flex-shrink-0"></div>
                 
                 <div className="text-xs sm:text-sm font-mono font-bold whitespace-nowrap text-center px-1 flex-shrink-0">
                      {formatDistance(calculateTotalDistance)}
                 </div>

                 <div className="h-4 sm:h-5 w-px bg-slate-600 mx-0.5 sm:mx-1 flex-shrink-0"></div>

                 <div className="flex items-center gap-1 flex-shrink-0" onMouseDown={(e) => e.stopPropagation()}>
                      <button 
                        onClick={() => setMeasurePoints([])}
                        className="p-1 sm:p-1.5 hover:bg-slate-700 rounded-full text-gray-400 hover:text-white transition-colors"
                        title="Clear Points"
                        disabled={measurePoints.length === 0}
                      >
                         <Trash2 size={16} />
                      </button>
                      <button 
                        onClick={() => { setIsMeasuring(false); setMeasurePoints([]); }}
                        className="p-1 sm:p-1.5 hover:bg-red-900/50 rounded-full text-red-400 hover:text-red-300 transition-colors"
                        title="Exit Measurement Mode"
                      >
                         <X size={18} />
                      </button>
                 </div>
            </div>
        )}

        {/* Smart Geo-Search Bar (Top Center) */}
        {!isMeasuring && (
        <div className={`absolute ${isMobileScreen ? 'top-3 left-1/2 -translate-x-1/2 w-[55vw] max-w-[210px] xs:max-w-[240px] md:max-w-md' : 'top-16 sm:top-4 left-1/2 -translate-x-1/2'} z-[390] flex flex-col items-center shadow-lg rounded-xl`}>
             <div className="relative group shadow-lg rounded-xl w-full">
                 <form 
                    onSubmit={handleGeoSearch}
                    className={`flex items-center bg-white rounded-xl border border-gray-200 transition-all duration-200 ${isMobileScreen ? 'w-full' : 'w-64 sm:w-80 focus-within:w-72 sm:focus-within:w-96'} focus-within:ring-2 focus-within:ring-blue-500 focus-within:border-transparent overflow-hidden`}
                 >
                     <Globe className="ml-2 text-blue-500 flex-shrink-0" size={14} />
                     <input 
                         type="text" 
                         value={geoQuery}
                         onChange={(e) => setGeoQuery(e.target.value)}
                         placeholder="Search Google Maps..."
                         className="w-full py-1.5 px-1.5 sm:py-2 sm:px-2.5 text-[11px] sm:text-xs bg-transparent border-none focus:ring-0 outline-none text-gray-800 placeholder-gray-400"
                     />
                     <button 
                         type="submit"
                         disabled={isGeoSearching || !geoQuery.trim()}
                         className="bg-blue-600 hover:bg-blue-700 text-white p-1.5 sm:p-2 transition-colors disabled:bg-gray-300 flex-shrink-0"
                     >
                        {isGeoSearching ? <Loader2 className="animate-spin" size={14} /> : <Search size={14} />}
                     </button>
                 </form>
             </div>
        </div>
        )}

        {/* Map Controls (Left) */}
        {/* Compass Widget - Positioned cleanly on top of zoom controls, scaled by 70% */}
        <div className="absolute bottom-36 md:bottom-32 right-3 z-[500]" style={{width:80,height:80}}>
            <div style={{width:80,height:80,borderRadius:'50%',background:'rgba(0,0,0,0.7)',backdropFilter:'blur(8px)',border:'2px solid rgba(255,255,255,0.3)',display:'flex',alignItems:'center',justifyContent:'center',boxShadow:'0 4px 16px rgba(0,0,0,0.4)',position:'relative'}}>
                <div style={{position:'absolute',top:5,left:'50%',transform:'translateX(-50%)',color:'#ef4444',fontWeight:900,fontSize:13,lineHeight:1}}>N</div>
                <div style={{position:'absolute',bottom:5,left:'50%',transform:'translateX(-50%)',color:'rgba(255,255,255,0.6)',fontWeight:700,fontSize:11,lineHeight:1}}>S</div>
                <div style={{position:'absolute',right:6,top:'50%',transform:'translateY(-50%)',color:'rgba(255,255,255,0.6)',fontWeight:700,fontSize:11,lineHeight:1}}>E</div>
                <div style={{position:'absolute',left:6,top:'50%',transform:'translateY(-50%)',color:'rgba(255,255,255,0.6)',fontWeight:700,fontSize:11,lineHeight:1}}>W</div>
                {/* Compass needle */}
                <svg width="28" height="48" viewBox="0 0 24 40" style={{position:'absolute'}}>
                    <polygon points="12,2 8,20 12,17 16,20" fill="#ef4444" />
                    <polygon points="12,38 8,20 12,23 16,20" fill="white" opacity="0.7" />
                </svg>
                {/* Tick marks */}
                {[0,45,90,135,180,225,270,315].map(deg => (
                    <div key={deg} style={{position:'absolute',width:deg % 90 === 0 ? 2 : 1,height:deg % 90 === 0 ? 7 : 4,background:deg % 90 === 0 ? 'rgba(255,255,255,0.7)' : 'rgba(255,255,255,0.3)',transform:`rotate(${deg}deg) translateY(-34px)`,transformOrigin:'center center'}} />
                ))}
            </div>
        </div>

        {/* Navigation Info Panel — shows bearing, distance, target ID when navigating */}
        {userLocation && navTarget && (() => {
            const dLon = (navTarget.lon - userLocation.lon) * Math.PI / 180;
            const lat1r = userLocation.lat * Math.PI / 180;
            const lat2r = navTarget.lat * Math.PI / 180;
            const yB = Math.sin(dLon) * Math.cos(lat2r);
            const xB = Math.cos(lat1r) * Math.sin(lat2r) - Math.sin(lat1r) * Math.cos(lat2r) * Math.cos(dLon);
            const bearing = (Math.atan2(yB, xB) * 180 / Math.PI + 360) % 360;
            const distM = L.latLng(userLocation.lat, userLocation.lon).distanceTo(L.latLng(navTarget.lat, navTarget.lon));
            const distText = distM < 1000 ? Math.round(distM) + ' m' : (distM/1000).toFixed(1) + ' km';
            const cardinalDirs = ['N','NNE','NE','ENE','E','ESE','SE','SSE','S','SSW','SW','WSW','W','WNW','NW','NNW'];
            const cardinal = cardinalDirs[Math.round(bearing / 22.5) % 16];
            return (
                <div className="absolute bottom-4 left-1/2 -translate-x-1/2 z-[500] w-[calc(100%-32px)] max-w-md">
                    <div style={{background:'rgba(0,0,0,0.85)',backdropFilter:'blur(12px)',borderRadius:14,padding:'8px 12px',display:'flex',alignItems:'center',gap:12,border:'1px solid rgba(16,185,129,0.4)',boxShadow:'0 8px 32px rgba(0,0,0,0.5)'}}>
                        {/* Bearing compass mini */}
                        <div style={{display:'flex',flexDirection:'column',alignItems:'center',flexShrink:0}}>
                            <div style={{width:36,height:36,borderRadius:'50%',border:'2px solid #10b981',display:'flex',alignItems:'center',justifyContent:'center',position:'relative',background:'rgba(16,185,129,0.1)'}}>
                                <svg width="14" height="22" viewBox="0 0 18 28" style={{transform:`rotate(${bearing}deg)`,transition:'transform 0.3s ease'}}>
                                    <polygon points="9,0 5,14 9,11 13,14" fill="#10b981" />
                                    <polygon points="9,28 5,14 9,17 13,14" fill="rgba(255,255,255,0.3)" />
                                </svg>
                            </div>
                            <span style={{color:'#10b981',fontSize:9,fontWeight:800,marginTop:1}}>{cardinal}</span>
                        </div>
                        {/* Bearing degrees */}
                        <div style={{display:'flex',flexDirection:'column',alignItems:'center',flexShrink:0}}>
                            <span style={{color:'rgba(255,255,255,0.5)',fontSize:8,fontWeight:700,textTransform:'uppercase',letterSpacing:0.5}}>Bearing</span>
                            <span style={{color:'white',fontSize:18,fontWeight:900,lineHeight:1,fontFamily:'Arial Black,sans-serif'}}>{Math.round(bearing)}°</span>
                        </div>
                        <div style={{width:1,height:28,background:'rgba(255,255,255,0.15)',flexShrink:0}} />
                        {/* Distance */}
                        <div style={{display:'flex',flexDirection:'column',alignItems:'center',flex:1,minWidth:0}}>
                            <span style={{color:'rgba(255,255,255,0.5)',fontSize:8,fontWeight:700,textTransform:'uppercase',letterSpacing:0.5}}>Distance</span>
                            <span style={{color:'#10b981',fontSize:18,fontWeight:900,lineHeight:1,fontFamily:'Arial Black,sans-serif'}}>{distText}</span>
                        </div>
                        <div style={{width:1,height:28,background:'rgba(255,255,255,0.15)',flexShrink:0}} />
                        {/* Target */}
                        <div style={{display:'flex',flexDirection:'column',alignItems:'center',flexShrink:0}}>
                            <span style={{color:'rgba(255,255,255,0.5)',fontSize:8,fontWeight:700,textTransform:'uppercase',letterSpacing:0.5}}>Target</span>
                            <span style={{color:'white',fontSize:14,fontWeight:800,lineHeight:1}}>{navTarget.id}</span>
                        </div>
                        {/* Close nav */}
                        <button 
                            onClick={() => setNavTarget(null)}
                            onTouchEnd={(e) => { e.preventDefault(); setNavTarget(null); }}
                            style={{flexShrink:0,width:28,height:28,borderRadius:'50%',background:'rgba(239,68,68,0.2)',border:'1px solid rgba(239,68,68,0.4)',display:'flex',alignItems:'center',justifyContent:'center',cursor:'pointer',color:'#ef4444',fontSize:14,fontWeight:900,touchAction:'manipulation'}}
                        >✕</button>
                    </div>
                </div>
            );
        })()}

        {/* Map Controls (Left) */}
        {isMobileScreen ? (
          <div className="absolute top-3 left-3 z-[500] flex flex-col gap-2">
            <div className="relative">
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  setMobileToolsOpen(!mobileToolsOpen);
                }}
                className={`p-2.5 bg-white rounded-xl shadow-lg border border-gray-200 transition-all flex items-center justify-center ${mobileToolsOpen ? 'bg-brand-50 text-brand-600 ring-2 ring-brand-500/50' : 'text-gray-700'}`}
                title="Map Tools & Search"
              >
                <SlidersHorizontal size={18} />
              </button>

              {mobileToolsOpen && (
                <div 
                  className="absolute top-full left-0 mt-2 w-72 bg-white/95 backdrop-blur-md p-3 rounded-2xl shadow-2xl border border-gray-200 flex flex-col gap-3 animate-in fade-in slide-in-from-top-2 z-[900]"
                  onClick={(e) => e.stopPropagation()}
                >
                  {/* PTT ID Search Bar Inside Gathered Tools */}
                  <div className="relative">
                    <div className={`flex items-center bg-gray-50 rounded-xl border border-gray-200 p-1.5 transition-all ${isSearchFocused || searchQuery ? 'ring-2 ring-brand-500 bg-white' : ''}`}>
                      <Search size={16} className="ml-1 text-gray-400 flex-shrink-0" />
                      <input 
                        type="text" 
                        placeholder={selectedTransmitterIds.length > 0 ? `${selectedTransmitterIds.length} PTTs Selected` : "Search PTT ID..."}
                        value={searchQuery}
                        onFocus={() => setIsSearchFocused(true)}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        className="w-full py-1 px-1.5 text-xs bg-transparent border-none focus:ring-0 outline-none text-gray-700 placeholder-gray-400"
                      />
                      {selectedTransmitterIds.length > 0 && (
                        <button onClick={clearSelection} className="mr-1 text-gray-400 hover:text-red-500">
                          <X size={14} />
                        </button>
                      )}
                    </div>

                    {isSearchFocused && (
                      <div className="absolute top-full left-0 mt-1 w-full bg-white rounded-xl shadow-xl border border-gray-100 max-h-[220px] overflow-hidden flex flex-col z-[1000]">
                        <div className="p-1.5 border-b border-gray-100 flex gap-1 bg-gray-50">
                          <button onClick={selectAllFiltered} className="flex-1 py-1 text-[10px] font-bold text-brand-700 bg-brand-50 rounded">Select All</button>
                          <button onClick={clearSelection} className="flex-1 py-1 text-[10px] font-bold text-gray-600 bg-white border rounded">Clear</button>
                          <button onClick={() => setIsSearchFocused(false)} className="px-1.5 text-gray-400"><X size={12} /></button>
                        </div>
                        <div className="overflow-y-auto flex-1 max-h-[160px]">
                          {searchResults.length > 0 ? (
                            searchResults.map(t => {
                              const isSelected = selectedTransmitterIds.includes(String(t.platform_id || ''));
                              return (
                                <div 
                                  key={t.id} 
                                  onClick={() => handleSearchToggle(String(t.platform_id || ''))}
                                  className={`px-3 py-2 text-xs border-b border-gray-50 flex justify-between items-center cursor-pointer ${isSelected ? 'bg-brand-50' : 'hover:bg-gray-50'}`}
                                >
                                  <span className="font-bold text-gray-900">{t.platform_id}</span>
                                  <span className={`w-2 h-2 rounded-full ${t.derived_status === 'active' || t.status === 'Active' ? 'bg-green-500' : 'bg-gray-400'}`} />
                                </div>
                              );
                            })
                          ) : (
                            <div className="p-3 text-xs text-gray-400 text-center italic">No PTT found</div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Quick Action Tools Grid (Balanced 3x2 Grid: Layers, Weather, History, Ruler, GPS, Stats) */}
                  <div className="grid grid-cols-3 gap-2 pt-1 border-t border-gray-100">
                    <button 
                      onClick={() => { closeAllDropdowns(); setLayerOpen(!layerOpen); setMobileToolsOpen(false); }}
                      className={`p-2 rounded-xl flex flex-col items-center justify-center gap-1 text-[10px] font-bold transition-all ${layerOpen ? 'bg-brand-50 text-brand-600 border border-brand-200' : 'bg-gray-50 text-gray-700 hover:bg-gray-100'}`}
                    >
                      <Layers size={16} />
                      <span>Layers</span>
                    </button>

                    <button 
                      onClick={() => { closeAllDropdowns(); setWeatherOpen(!weatherOpen); setMobileToolsOpen(false); }}
                      className={`p-2 rounded-xl flex flex-col items-center justify-center gap-1 text-[10px] font-bold transition-all ${weatherOpen ? 'bg-brand-50 text-brand-600 border border-brand-200' : 'bg-gray-50 text-gray-700 hover:bg-gray-100'}`}
                    >
                      <CloudSun size={16} />
                      <span>Weather</span>
                    </button>

                    <button 
                      onClick={() => { closeAllDropdowns(); setHistoryOpen(!historyOpen); setMobileToolsOpen(false); }}
                      className={`p-2 rounded-xl flex flex-col items-center justify-center gap-1 text-[10px] font-bold transition-all ${historyOpen ? 'bg-brand-50 text-brand-600 border border-brand-200' : 'bg-gray-50 text-gray-700 hover:bg-gray-100'}`}
                    >
                      <History size={16} />
                      <span>History</span>
                    </button>

                    <button 
                      onClick={() => { closeAllDropdowns(); setIsMeasuring(!isMeasuring); if(!isMeasuring) setMeasurePoints([]); setMobileToolsOpen(false); }}
                      className={`p-2 rounded-xl flex flex-col items-center justify-center gap-1 text-[10px] font-bold transition-all ${isMeasuring ? 'bg-yellow-50 text-yellow-600 border border-yellow-200' : 'bg-gray-50 text-gray-700 hover:bg-gray-100'}`}
                    >
                      <Ruler size={16} />
                      <span>Ruler</span>
                    </button>

                    <button 
                      onClick={() => { closeAllDropdowns(); toggleUserTracking(); setMobileToolsOpen(false); }}
                      className={`p-2 rounded-xl flex flex-col items-center justify-center gap-1 text-[10px] font-bold transition-all ${isTrackingUser ? 'bg-blue-50 text-blue-600 border border-blue-200' : 'bg-gray-50 text-gray-700 hover:bg-gray-100'}`}
                    >
                      <Crosshair size={16} />
                      <span>GPS</span>
                    </button>

                    <button 
                      onClick={() => { closeAllDropdowns(); setShowDonutWidget(!showDonutWidget); setMobileToolsOpen(false); }}
                      className={`p-2 rounded-xl flex flex-col items-center justify-center gap-1 text-[10px] font-bold transition-all ${showDonutWidget ? 'bg-brand-50 text-brand-600 border border-brand-200' : 'bg-gray-50 text-gray-700 hover:bg-gray-100'}`}
                    >
                      <PieChartIcon size={16} />
                      <span>Stats</span>
                    </button>
                  </div>
                </div>
              )}

              {/* iOS Layer Control Popup */}
              {layerOpen && (
                <div className="absolute top-full left-0 mt-2 bg-white p-4 rounded-xl shadow-2xl w-64 border border-gray-200 animate-in fade-in slide-in-from-top-2 z-[1000]" onClick={(e) => e.stopPropagation()}>
                  <div className="flex justify-between items-center mb-3 pb-2 border-b border-gray-100">
                    <h4 className="text-xs font-bold text-gray-500 uppercase tracking-wider flex items-center gap-1"><GripHorizontal size={14} className="text-gray-400"/> Map Layers</h4>
                    <button onClick={() => setLayerOpen(false)} className="p-1 text-gray-400 hover:text-gray-600 rounded-lg hover:bg-gray-100">
                      <X size={16} />
                    </button>
                  </div>
                  <div className="space-y-1 mb-4">
                    {layers.map(layer => (
                      <button
                        key={layer.id}
                        onClick={() => { setActiveLayer(layer.id); setActiveBaseLayer(layer.id); setLayerOpen(false); }}
                        className={`w-full text-left px-3 py-2 rounded-md text-sm flex items-center justify-between ${
                          activeLayer === layer.id 
                            ? 'bg-brand-50 text-brand-700 font-medium' 
                            : 'text-gray-600 hover:bg-gray-50'
                        }`}
                      >
                        {layer.name}
                        {activeLayer === layer.id && <CheckCircle2 size={14} className="text-brand-500" />}
                      </button>
                    ))}
                  </div>
                  <h4 className="text-xs font-bold text-gray-400 uppercase tracking-wider mb-3 pt-3 border-t border-gray-100">Overlays</h4>
                  <div className="space-y-2">
                    <label className="flex items-center gap-3 px-3 py-2 rounded-md hover:bg-gray-50 cursor-pointer">
                      <input 
                        type="checkbox" 
                        checked={showLabels}
                        onChange={(e) => setShowLabels(e.target.checked)}
                        className="rounded text-brand-500 focus:ring-brand-500" 
                      />
                      <span className="text-sm text-gray-700">Google Labels</span>
                    </label>
                    <label className="flex items-center gap-3 px-3 py-2 rounded-md hover:bg-gray-50 cursor-pointer">
                      <input 
                        type="checkbox" 
                        checked={showFieldCamps}
                        onChange={(e) => setShowFieldCamps(e.target.checked)}
                        className="rounded text-brand-500 focus:ring-brand-500" 
                      />
                      <span className="text-sm text-gray-700 flex items-center gap-2">
                        <Tent size={14} className="text-emerald-600" />
                        <span>مخيمات الميدان (Field Camps)</span>
                      </span>
                    </label>
                    <label className="flex items-center gap-3 px-3 py-2 rounded-md hover:bg-gray-50 cursor-pointer">
                      <input 
                        type="checkbox" 
                        checked={showGarminTracks}
                        onChange={(e) => setShowGarminTracks(e.target.checked)}
                        className="rounded text-brand-500 focus:ring-brand-500" 
                      />
                      <span className="text-sm text-gray-700 flex items-center gap-2">
                        <Route size={14} className="text-orange-500" />
                        <span>Garmin GPS (GPX){garminTracks.length > 0 ? ` (${garminTracks.length})` : ''}</span>
                      </span>
                    </label>
                    <label className="flex items-center gap-3 px-3 py-2 rounded-md hover:bg-gray-50 cursor-pointer">
                      <input 
                        type="checkbox" 
                        checked={showDegradedFixes}
                        onChange={(e) => setShowDegradedFixes(e.target.checked)}
                        className="rounded text-brand-500 focus:ring-brand-500" 
                      />
                      <span className="text-sm text-gray-700">Show Degraded Fixes (LC A/B)</span>
                    </label>
                  </div>
                </div>
              )}

              {/* iOS Weather Control Popup */}
              {weatherOpen && (
                <div className="absolute top-full left-0 mt-2 bg-white p-4 rounded-xl shadow-2xl w-64 border border-gray-200 animate-in fade-in slide-in-from-top-2 z-[1000]" onClick={(e) => e.stopPropagation()}>
                  <div className="flex justify-between items-center mb-3 pb-2 border-b border-gray-100">
                    <h4 className="text-xs font-bold text-gray-500 uppercase tracking-wider flex items-center gap-1"><GripHorizontal size={14} className="text-gray-400"/> Weather Layers</h4>
                    <button onClick={() => setWeatherOpen(false)} className="p-1 text-gray-400 hover:text-gray-600 rounded-lg hover:bg-gray-100">
                      <X size={16} />
                    </button>
                  </div>
                  {renderWeatherOverlayBody(true)}
                </div>
              )}

              {/* iOS History Control Popup */}
              {historyOpen && (
                <div
                  className="absolute top-full left-0 mt-2 bg-white rounded-xl shadow-2xl w-72 max-w-[85vw] border border-gray-200 animate-in fade-in slide-in-from-top-2 flex flex-col overflow-hidden z-[1000]"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="flex items-center justify-between p-3.5 bg-white border-b border-gray-100 flex-shrink-0 select-none">
                    <h4 className="text-xs font-bold text-gray-500 uppercase tracking-wider flex items-center gap-1"><GripHorizontal size={14} className="text-gray-400"/> Track History</h4>
                    <div className="flex items-center gap-2">
                      {isHistoryLoading && <Loader2 size={14} className="text-brand-500 animate-spin" />}
                      <button onClick={() => setHistoryOpen(false)} className="p-1 text-gray-400 hover:text-gray-600 rounded-lg hover:bg-gray-100">
                        <X size={16} />
                      </button>
                    </div>
                  </div>
                  
                  <div className="p-4 pt-3 overflow-y-auto custom-scrollbar max-h-[55vh]">
                    {selectedTransmitterIds.length === 0 ? (
                      <p className="text-xs text-gray-500 italic">Please select a transmitter to view history.</p>
                    ) : (
                      <div className="space-y-3">
                        <div className="flex items-center justify-between bg-gray-50 p-2 rounded-lg">
                          <span className="text-xs font-semibold text-gray-700">Show Tracks</span>
                          <button 
                            onClick={() => setShowHistory(!showHistory)}
                            className={`w-9 h-5 rounded-full transition-colors relative ${showHistory ? 'bg-brand-600' : 'bg-gray-300'}`}
                          >
                            <div className={`absolute top-1 left-1 w-3 h-3 bg-white rounded-full transition-transform ${showHistory ? 'translate-x-4' : ''}`} />
                          </button>
                        </div>
                        
                        {showHistory && (
                          <div className="space-y-3 pt-2">
                            <div className="flex bg-gray-100 p-0.5 rounded-lg">
                              <button 
                                onClick={() => setHistoryMode('preset')}
                                className={`flex-1 text-xs font-medium py-1.5 rounded-md transition-all ${historyMode === 'preset' ? 'bg-white text-brand-700 shadow-sm' : 'text-gray-500'}`}
                              >
                                Preset
                              </button>
                              <button 
                                onClick={() => setHistoryMode('custom')}
                                className={`flex-1 text-xs font-medium py-1.5 rounded-md transition-all ${historyMode === 'custom' ? 'bg-white text-brand-700 shadow-sm' : 'text-gray-500'}`}
                              >
                                Custom Date
                              </button>
                            </div>

                            {historyMode === 'preset' ? (
                              <div className="space-y-1">
                                {['last_pos', '24h', '7d', '30d', '1y', '2y'].map(range => (
                                  <button
                                    key={range}
                                    onClick={() => setHistoryPreset(range as any)}
                                    className={`w-full text-left px-3 py-2 rounded-md text-sm flex items-center justify-between ${
                                      historyPreset === range 
                                        ? 'bg-brand-50 text-brand-700 font-medium' 
                                        : 'text-gray-600 hover:bg-gray-50'
                                    }`}
                                  >
                                    {range === 'last_pos' ? 'Last Position' : range === '24h' ? 'Last 24 Hours' : range === '7d' ? 'Last 7 Days' : range === '30d' ? 'Last 30 Days' : range === '1y' ? 'Last 1 Year' : 'Last 2 Years'}
                                    {historyPreset === range && <CheckCircle2 size={14} className="text-brand-500" />}
                                  </button>
                                ))}
                              </div>
                            ) : (
                              <div className="space-y-3 p-2 bg-gray-50 rounded-lg">
                                <div>
                                  <label className="text-[10px] uppercase font-bold text-gray-500 mb-1 block">Start Date</label>
                                  <input 
                                    type="date"
                                    value={customDates.start}
                                    onChange={(e) => setCustomDates({...customDates, start: e.target.value})}
                                    className="w-full text-xs p-2 border border-gray-200 rounded outline-none focus:border-brand-500"
                                  />
                                </div>
                                <div>
                                  <label className="text-[10px] uppercase font-bold text-gray-500 mb-1 block">End Date</label>
                                  <input 
                                    type="date"
                                    value={customDates.end}
                                    onChange={(e) => setCustomDates({...customDates, end: e.target.value})}
                                    className="w-full text-xs p-2 border border-gray-200 rounded outline-none focus:border-brand-500"
                                  />
                                </div>
                              </div>
                            )}

                            {/* GPS / Doppler Filter */}
                            <div className="pt-2 border-t border-gray-100">
                              <label className="text-[10px] uppercase font-bold text-gray-400 mb-2 block">Location Type</label>
                              <div className="flex bg-gray-100 p-0.5 rounded-lg">
                                {['All', 'GPS', 'Doppler'].map(type => (
                                  <button 
                                    key={type}
                                    onClick={() => setHistoryFixType(type as any)}
                                    className={`flex-1 text-[10px] font-bold py-1.5 rounded-md transition-all uppercase ${historyFixType === type ? 'bg-white text-brand-700 shadow-sm' : 'text-gray-500'}`}
                                  >
                                    {type}
                                  </button>
                                ))}
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Standalone Fullscreen Button directly under the bulk icons button */}
            <button
              onClick={(e) => {
                e.stopPropagation();
                toggleFullscreen();
              }}
              onTouchEnd={(e) => {
                e.preventDefault();
                e.stopPropagation();
                toggleFullscreen();
              }}
              className={`p-2.5 bg-white rounded-xl shadow-lg border border-gray-200 transition-all flex items-center justify-center ${isFullscreen ? 'bg-brand-50 text-brand-600 ring-2 ring-brand-500/50' : 'text-gray-700 hover:bg-gray-50'}`}
              title={isFullscreen ? "Exit Fullscreen" : "Maximize Map"}
            >
              {isFullscreen ? <Minimize size={18} /> : <Maximize size={18} />}
            </button>
          </div>
        ) : (
          <div className="absolute top-4 left-4 flex flex-col gap-2 z-[500]">
            {/* Layer Control */}
            <div className="relative">
                <button 
                    onClick={(e) => { e.stopPropagation(); closeAllDropdowns(); setLayerOpen(!layerOpen); }}
                    className={`p-2.5 bg-white rounded-lg shadow-md hover:bg-brand-50 transition-colors ${layerOpen ? 'text-brand-600 bg-brand-50' : 'text-gray-700'}`}
                    title="Map Layers"
                >
                    <Layers size={20} />
                </button>
                {layerOpen && (
                    <DraggableComponent cancel="button, input, select, label">
                    <div className="absolute top-0 left-14 bg-white p-4 rounded-xl shadow-xl w-56 border border-gray-100 animate-in fade-in slide-in-from-left-2 cursor-move" onClick={(e) => e.stopPropagation()} style={{ zIndex: 1000, pointerEvents: 'auto' }}>
                        <h4 className="text-xs font-bold text-gray-400 uppercase tracking-wider mb-3 flex items-center gap-1"><GripHorizontal size={14} className="text-gray-300"/> Map Layers</h4>
                        <div className="space-y-1 mb-4">
                            {layers.map(layer => (
                                <button
                                    key={layer.id}
                                    onClick={() => { setActiveLayer(layer.id); setActiveBaseLayer(layer.id); }}
                                    className={`w-full text-left px-3 py-2 rounded-md text-sm flex items-center justify-between ${
                                        activeLayer === layer.id 
                                            ? 'bg-brand-50 text-brand-700 font-medium' 
                                            : 'text-gray-600 hover:bg-gray-50'
                                    }`}
                                >
                                    {layer.name}
                                    {activeLayer === layer.id && <CheckCircle2 size={14} className="text-brand-500" />}
                                </button>
                            ))}
                        </div>
                        <h4 className="text-xs font-bold text-gray-400 uppercase tracking-wider mb-3 pt-3 border-t border-gray-100">Overlays</h4>
                        <div className="space-y-2">
                             <label className="flex items-center gap-3 px-3 py-2 rounded-md hover:bg-gray-50 cursor-pointer">
                                <input 
                                    type="checkbox" 
                                    checked={showLabels}
                                    onChange={(e) => setShowLabels(e.target.checked)}
                                    className="rounded text-brand-500 focus:ring-brand-500" 
                                />
                                <span className="text-sm text-gray-700">Google Labels</span>
                            </label>
                            <label className="flex items-center gap-3 px-3 py-2 rounded-md hover:bg-gray-50 cursor-pointer">
                                <input 
                                    type="checkbox" 
                                    checked={showFieldCamps}
                                    onChange={(e) => setShowFieldCamps(e.target.checked)}
                                    className="rounded text-brand-500 focus:ring-brand-500" 
                                />
                                <span className="text-sm text-gray-700 flex items-center gap-2">
                                    <Tent size={14} className="text-emerald-600" />
                                    <span>مخيمات الميدان (Field Camps)</span>
                                </span>
                            </label>
                            <label className="flex items-center gap-3 px-3 py-2 rounded-md hover:bg-gray-50 cursor-pointer">
                                <input 
                                    type="checkbox" 
                                    checked={showGarminTracks}
                                    onChange={(e) => setShowGarminTracks(e.target.checked)}
                                    className="rounded text-brand-500 focus:ring-brand-500" 
                                />
                                <span className="text-sm text-gray-700 flex items-center gap-2">
                                    <Route size={14} className="text-orange-500" />
                                    <span>Garmin GPS (GPX){garminTracks.length > 0 ? ` (${garminTracks.length})` : ''}</span>
                                </span>
                            </label>
                            <label className="flex items-center gap-3 px-3 py-2 rounded-md hover:bg-gray-50 cursor-pointer">
                                <input 
                                    type="checkbox" 
                                    checked={showDegradedFixes}
                                    onChange={(e) => setShowDegradedFixes(e.target.checked)}
                                    className="rounded text-brand-500 focus:ring-brand-500" 
                                />
                                <span className="text-sm text-gray-700">Show Degraded Fixes (LC A/B)</span>
                            </label>
                        </div>

                        <h4 className="text-xs font-bold text-gray-400 uppercase tracking-wider mb-3 pt-3 border-t border-gray-100">GEE Satellite Layers</h4>
                        <div className="flex gap-1.5">
                            {(['ndvi', 'savi', 'ndwi', 'lst'] as const).map(layer => (
                                <button
                                    key={layer}
                                    onClick={() => {
                                        if (activeGeeLayer === layer) {
                                            setActiveGeeLayer(null);
                                        } else {
                                            setActiveGeeLayer(layer);
                                        }
                                    }}
                                    className={`flex-1 py-1.5 text-[9px] font-bold uppercase tracking-wide rounded-md border transition-all flex items-center justify-center gap-1 ${
                                        activeGeeLayer === layer
                                        ? 'bg-brand-50 text-brand-700 border-brand-300'
                                        : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'
                                    }`}
                                >
                                    {layer === 'ndvi' && <Satellite size={11} />}
                                    {layer === 'savi' && <Satellite size={11} />}
                                    {layer === 'ndwi' && <Droplets size={11} />}
                                    {layer === 'lst' && <ThermometerSun size={11} />}
                                    {layer.toUpperCase()}
                                </button>
                            ))}
                        </div>
                     </div>
                    </DraggableComponent>
                )}
            </div>

            {/* Weather Control */}
            <div className="relative">
                <button 
                    onClick={(e) => { e.stopPropagation(); closeAllDropdowns(); setWeatherOpen(!weatherOpen); }}
                    className={`p-2.5 bg-white rounded-lg shadow-md hover:bg-brand-50 transition-colors ${weatherOpen ? 'text-brand-600 bg-brand-50' : 'text-gray-700'}`}
                    title="Weather Overlays"
                >
                    <CloudSun size={20} />
                </button>
                 {weatherOpen && (
                    <DraggableComponent cancel="button, input, select, label">
                    <div className="absolute top-0 left-14 bg-white p-4 rounded-xl shadow-xl w-64 border border-gray-100 animate-in fade-in slide-in-from-left-2 cursor-move" onClick={(e) => e.stopPropagation()} style={{ zIndex: 1000, pointerEvents: 'auto' }}>
                        <h4 className="text-xs font-bold text-gray-400 uppercase tracking-wider mb-3 flex items-center gap-1"><GripHorizontal size={14} className="text-gray-300"/> Weather Layers</h4>
                        {renderWeatherOverlayBody(false)}
                     </div>
                    </DraggableComponent>
                 )}
            </div>

            {/* History Control */}
            <div className="relative">
                <button 
                    onClick={(e) => { e.stopPropagation(); closeAllDropdowns(); setHistoryOpen(!historyOpen); }}
                    className={`p-2.5 bg-white rounded-lg shadow-md hover:bg-brand-50 transition-colors ${historyOpen ? 'text-brand-600 bg-brand-50' : 'text-gray-700'}`}
                    title="Historical Tracks"
                >
                    <History size={20} />
                </button>
                 {historyOpen && (
                    <div
                      className="absolute bg-white rounded-xl shadow-xl w-72 border border-gray-100 animate-in fade-in slide-in-from-left-2 flex flex-col overflow-hidden"
                      style={{ zIndex: 1000, pointerEvents: 'auto', top: historyPopupPos.y, left: 56 + historyPopupPos.x }}
                      onClick={(e) => e.stopPropagation()}
                    >
                        {/* Drag Handle Header */}
                        <div
                          className="flex items-center justify-between p-4 pb-3 bg-white border-b border-gray-50 cursor-move flex-shrink-0 select-none"
                          onMouseDown={handleHistoryMouseDown}
                        >
                            <h4 className="text-xs font-bold text-gray-400 uppercase tracking-wider flex items-center gap-1"><GripHorizontal size={14} className="text-gray-300"/> Track History</h4>
                            {isHistoryLoading && <Loader2 size={14} className="text-brand-500 animate-spin" />}
                        </div>
                        
                        {/* Scrollable Content */}
                        <div className="p-4 pt-3 overflow-y-auto custom-scrollbar max-h-[60vh]">
                        {selectedTransmitterIds.length === 0 ? (
                            <p className="text-xs text-gray-500 italic">Please select a transmitter to view history.</p>
                        ) : (
                            <div className="space-y-3">
                                <div className="flex items-center justify-between bg-gray-50 p-2 rounded-lg">
                                    <span className="text-xs font-semibold text-gray-700">Show Tracks</span>
                                    <button 
                                        onClick={() => setShowHistory(!showHistory)}
                                        className={`w-9 h-5 rounded-full transition-colors relative ${showHistory ? 'bg-brand-600' : 'bg-gray-300'}`}
                                    >
                                        <div className={`absolute top-1 left-1 w-3 h-3 bg-white rounded-full transition-transform ${showHistory ? 'translate-x-4' : ''}`} />
                                    </button>
                                </div>
                                
                                {showHistory && (
                                    <div className="space-y-3 pt-2">
                                        <div className="flex bg-gray-100 p-0.5 rounded-lg">
                                            <button 
                                                onClick={() => setHistoryMode('preset')}
                                                className={`flex-1 text-xs font-medium py-1.5 rounded-md transition-all ${historyMode === 'preset' ? 'bg-white text-brand-700 shadow-sm' : 'text-gray-500'}`}
                                            >
                                                Preset
                                            </button>
                                            <button 
                                                onClick={() => setHistoryMode('custom')}
                                                className={`flex-1 text-xs font-medium py-1.5 rounded-md transition-all ${historyMode === 'custom' ? 'bg-white text-brand-700 shadow-sm' : 'text-gray-500'}`}
                                            >
                                                Custom Date
                                            </button>
                                        </div>

                                        {historyMode === 'preset' ? (
                                            <div className="space-y-1">
                                                {['last_pos', '24h', '7d', '30d', '1y', '2y'].map(range => (
                                                    <button
                                                        key={range}
                                                        onClick={() => setHistoryPreset(range as any)}
                                                        className={`w-full text-left px-3 py-2 rounded-md text-sm flex items-center justify-between ${
                                                            historyPreset === range 
                                                                ? 'bg-brand-50 text-brand-700 font-medium' 
                                                                : 'text-gray-600 hover:bg-gray-50'
                                                        }`}
                                                    >
                                                        {range === 'last_pos' ? 'Last Position' : range === '24h' ? 'Last 24 Hours' : range === '7d' ? 'Last 7 Days' : range === '30d' ? 'Last 30 Days' : range === '1y' ? 'Last 1 Year' : 'Last 2 Years'}
                                                        {historyPreset === range && <CheckCircle2 size={14} className="text-brand-500" />}
                                                    </button>
                                                ))}
                                            </div>
                                        ) : (
                                            <div className="space-y-3 p-2 bg-gray-50 rounded-lg">
                                                <div>
                                                    <label className="text-[10px] uppercase font-bold text-gray-500 mb-1 block">Start Date</label>
                                                    <input 
                                                        type="date"
                                                        value={customDates.start}
                                                        onChange={(e) => setCustomDates({...customDates, start: e.target.value})}
                                                        className="w-full text-xs p-2 border border-gray-200 rounded outline-none focus:border-brand-500"
                                                    />
                                                </div>
                                                <div>
                                                    <label className="text-[10px] uppercase font-bold text-gray-500 mb-1 block">End Date</label>
                                                    <input 
                                                        type="date"
                                                        value={customDates.end}
                                                        onChange={(e) => setCustomDates({...customDates, end: e.target.value})}
                                                        className="w-full text-xs p-2 border border-gray-200 rounded outline-none focus:border-brand-500"
                                                    />
                                                </div>
                                            </div>
                                        )}

                                        {/* GPS / Doppler Filter */}
                                        <div className="pt-2 border-t border-gray-100">
                                            <label className="text-[10px] uppercase font-bold text-gray-400 mb-2 block">Location Type</label>
                                            <div className="flex bg-gray-100 p-0.5 rounded-lg">
                                                {['All', 'GPS', 'Doppler'].map(type => (
                                                    <button 
                                                        key={type}
                                                        onClick={() => setHistoryFixType(type as any)}
                                                        className={`flex-1 text-[10px] font-bold py-1.5 rounded-md transition-all uppercase ${historyFixType === type ? 'bg-white text-brand-700 shadow-sm' : 'text-gray-500'}`}
                                                    >
                                                        {type}
                                                    </button>
                                                ))}
                                            </div>
                                        </div>
                                    </div>
                                )}
                            </div>
                        )}
                        </div>
                    </div>
                 )}
            </div>

            {/* Measurement Tool Toggle */}
            <div className="relative">
                <button 
                    onClick={(e) => { 
                        e.stopPropagation(); 
                        closeAllDropdowns();
                        setIsMeasuring(!isMeasuring);
                        if (!isMeasuring) setMeasurePoints([]); // Clear points when starting new
                    }}
                    className={`p-2.5 bg-white rounded-lg shadow-md hover:bg-brand-50 transition-colors ${isMeasuring ? 'text-yellow-600 bg-yellow-50 ring-2 ring-yellow-500' : 'text-gray-700'}`}
                    title="Distance Measurement Tool"
                >
                    <Ruler size={20} />
                </button>
            </div>

            {/* GPS Navigation Toggle */}
            <div className="relative" style={{WebkitTapHighlightColor:'transparent'}}>
                <button 
                    type="button"
                    onClick={(e) => { 
                        e.stopPropagation(); 
                        e.preventDefault();
                        closeAllDropdowns();
                        toggleUserTracking();
                    }}
                    onTouchStart={(e) => {
                        e.stopPropagation();
                    }}
                    onTouchEnd={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        closeAllDropdowns();
                        toggleUserTracking();
                    }}
                    className={`bg-white rounded-lg shadow-md active:scale-95 transition-all duration-150 ${isTrackingUser ? 'text-blue-600 bg-blue-50 ring-2 ring-blue-500' : 'text-gray-700 hover:bg-brand-50'}`}
                    title="Toggle My GPS Position & Navigation"
                    style={{ minWidth: 48, minHeight: 48, padding: 12, touchAction: 'manipulation', WebkitTouchCallout: 'none', userSelect: 'none', cursor: 'pointer' }}
                >
                    <Crosshair size={24} />
                </button>
            </div>

            {/* Network Status Donut Toggle */}
            <div className="relative">
                <button 
                    onClick={(e) => { 
                        e.stopPropagation(); 
                        closeAllDropdowns();
                        setShowDonutWidget(!showDonutWidget);
                    }}
                    className={`p-2.5 bg-white rounded-lg shadow-md hover:bg-brand-50 transition-colors ${showDonutWidget ? 'text-brand-600 bg-brand-50 ring-2 ring-brand-500/50' : 'text-gray-700'}`}
                    title="Toggle Network Status Donut Chart"
                >
                    <PieChartIcon size={20} />
                </button>
            </div>

            {/* Export View to Report Button */}
            <div className="relative">
                <button 
                    onClick={(e) => { 
                        e.stopPropagation(); 
                        closeAllDropdowns();
                        handleExportViewToReport();
                    }}
                    className="p-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg shadow-md transition-colors flex items-center justify-center"
                    title="تصدير العرض إلى التقرير (Export View to Report)"
                >
                    <Compass size={20} />
                </button>
            </div>

            <button 
                onClick={toggleFullscreen}
                onTouchEnd={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    toggleFullscreen();
                }}
                className={`p-2.5 bg-white rounded-lg shadow-md hover:bg-brand-50 transition-colors ${isFullscreen ? 'text-brand-600' : 'text-gray-700'}`}
                title={isFullscreen ? "Exit Fullscreen" : "Maximize Map"}
                style={{ minWidth: 44, minHeight: 44, touchAction: 'manipulation' }}
            >
                {isFullscreen ? <Minimize size={20} /> : <Maximize size={20} />}
            </button>
        </div>
        )}

        {/* Floating Draggable Network Status Donut Chart (Default at Bottom-Right, Fully Movable via Drag and Drop, Transparent Background, Numbers on Slices) */}
        {showDonutWidget && (
          <div 
            className="absolute bottom-10 right-10 z-[600] select-none group"
            style={{
              transform: `translate(${donutOffset.x}px, ${donutOffset.y}px)`,
              cursor: isDraggingDonut ? 'grabbing' : 'grab'
            }}
            onMouseDown={handleDonutMouseDown}
            onTouchStart={handleDonutMouseDown}
          >
            {/* Header / Drag Bar */}
            <div className="flex items-center justify-between px-2.5 py-1 bg-slate-900/70 backdrop-blur-md rounded-lg text-white/90 opacity-0 group-hover:opacity-100 transition-opacity mb-1 border border-white/15 shadow-lg">
              <span className="text-[10px] font-extrabold tracking-wider uppercase flex items-center gap-1.5">
                <GripHorizontal size={13} className="text-amber-400" /> Network Status
              </span>
              <button 
                onClick={(e) => {
                  e.stopPropagation();
                  setShowDonutWidget(false);
                }}
                onMouseDown={(e) => e.stopPropagation()}
                onTouchStart={(e) => e.stopPropagation()}
                className="text-gray-400 hover:text-white ml-2 p-0.5 rounded transition-colors"
                title="Close Donut Chart"
              >
                <X size={12} />
              </button>
            </div>

            {/* Transparent Donut Chart */}
            <div className="w-52 h-52 relative drop-shadow-[0_10px_25px_rgba(0,0,0,0.7)]">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={donutStatusData}
                    cx="50%"
                    cy="50%"
                    innerRadius={36}
                    outerRadius={74}
                    paddingAngle={3}
                    dataKey="value"
                    animationDuration={800}
                    labelLine={false}
                    label={renderDonutLabel}
                  >
                    {donutStatusData.map((entry, index) => (
                      <Cell key={`cell-${index}`} fill={entry.color} stroke="rgba(255,255,255,0.7)" strokeWidth={1.5} />
                    ))}
                  </Pie>
                  <RechartsTooltip 
                    formatter={(val: any, name: any) => [`${val} Transmitters`, name]}
                    contentStyle={{ backgroundColor: 'rgba(15, 23, 42, 0.95)', borderColor: 'rgba(255, 255, 255, 0.2)', borderRadius: '10px', color: '#fff', fontSize: '11px', fontWeight: 'bold', boxShadow: '0 10px 25px -5px rgba(0,0,0,0.5)' }}
                    itemStyle={{ color: '#fff' }}
                  />
                </PieChart>
              </ResponsiveContainer>
            </div>
          </div>
        )}

        {/* Search Bar (Desktop Only) */}
        {!isMobileScreen && (
          <div className="absolute top-4 left-14 sm:left-16 z-[400] max-w-[calc(100vw-170px)] sm:max-w-none">
              <div className="relative group">
                  <div className={`flex items-center bg-white rounded-lg shadow-md border border-gray-200 transition-all duration-200 ${isSearchFocused || searchQuery ? 'w-44 xs:w-56 sm:w-64 ring-2 ring-brand-500 border-transparent' : 'w-32 xs:w-44 sm:w-56'}`}>
                      <Search size={16} className="ml-2.5 sm:ml-3 text-gray-400 flex-shrink-0" />
                      <input 
                          type="text" 
                          placeholder={selectedTransmitterIds.length > 0 ? `${selectedTransmitterIds.length} PTTs` : "Search ID..."}
                          value={searchQuery}
                          onFocus={() => setIsSearchFocused(true)}
                          onChange={(e) => setSearchQuery(e.target.value)}
                          className="w-full py-2 px-1.5 sm:py-2.5 sm:px-2 text-xs sm:text-sm bg-transparent border-none focus:ring-0 outline-none text-gray-700 placeholder-gray-400"
                      />
                      {selectedTransmitterIds.length > 0 && (
                          <button 
                              onClick={clearSelection}
                              className="mr-2 text-gray-400 hover:text-red-500 flex-shrink-0"
                              title="Clear All Selections"
                          >
                              <X size={16} />
                          </button>
                      )}
                  </div>

                  {isSearchFocused && (
                      <div className="absolute top-full left-0 mt-2 w-64 sm:w-72 bg-white rounded-xl shadow-xl border border-gray-100 max-h-[350px] sm:max-h-[400px] overflow-hidden flex flex-col animate-in fade-in slide-in-from-top-2">
                          <div className="p-2 border-b border-gray-100 flex gap-2 bg-gray-50">
                              <button 
                                  onClick={selectAllFiltered}
                                  className="flex-1 px-2 py-1.5 text-xs font-medium text-brand-700 bg-brand-50 hover:bg-brand-100 rounded transition-colors"
                              >
                                  Select All Filtered
                              </button>
                              <button 
                                  onClick={clearSelection}
                                  className="flex-1 px-2 py-1.5 text-xs font-medium text-gray-600 bg-white border border-gray-200 hover:bg-gray-100 rounded transition-colors"
                              >
                                  Clear Selection
                              </button>
                               <button 
                                  onClick={() => setIsSearchFocused(false)}
                                  className="px-2 py-1.5 text-xs font-medium text-gray-500 hover:text-gray-700 rounded transition-colors"
                              >
                                  <X size={14} />
                              </button>
                          </div>

                          <div className="overflow-y-auto flex-1">
                              {searchResults.length > 0 ? (
                                  searchResults.map(t => {
                                      const bird = findBirdForTransmitter(birds, t.bird_id);
                                      const isSelected = selectedTransmitterIds.includes(String(t.platform_id || ''));
                                      return (
                                          <div
                                              key={t.id}
                                              onClick={() => handleSearchToggle(String(t.platform_id || ''))}
                                              className={`w-full text-left px-4 py-3 border-b border-gray-50 last:border-none flex items-center justify-between cursor-pointer transition-colors ${isSelected ? 'bg-brand-50/50' : 'hover:bg-gray-50'}`}
                                          >
                                              <div className="flex items-center gap-3 overflow-hidden">
                                                  <div className={`w-4 h-4 rounded border flex items-center justify-center flex-shrink-0 transition-colors ${isSelected ? 'bg-brand-500 border-brand-500' : 'border-gray-300 bg-white'}`}>
                                                      {isSelected && <Check size={12} className="text-white" />}
                                                  </div>
                                                  <div className="min-w-0">
                                                      <div className="text-sm font-bold text-gray-900 truncate">{t.platform_id}</div>
                                                      <div className="text-xs text-gray-500 truncate">{bird?.ring_id || 'Unassigned'}</div>
                                                  </div>
                                              </div>
                                              <div className={`w-2 h-2 rounded-full flex-shrink-0 ${(() => {
                                                  const s = t.derived_status || t.status;
                                                  if (s === 'Active' || s === 'active') return 'bg-green-500';
                                                  if (s === 'Inactive' || s === 'inactive') return 'bg-slate-900';
                                                  if (s === 'Dead' || s === 'dead') return 'bg-red-600';
                                                  if (s === 'Static test') return 'bg-[#FFEA00]';
                                                  return 'bg-[#FFAA33]';
                                              })()}`}></div>
                                          </div>
                                      );
                                  })
                              ) : (
                                  <div className="px-4 py-8 text-sm text-gray-500 text-center italic">No transmitters found</div>
                              )}
                          </div>
                      </div>
                  )}
              </div>
          </div>
        )}

        {/* Status Filter Dropdown (Multi-Select Checkbox + Display All / Hide All) */}
        <div className={`absolute ${isMobileScreen ? 'top-3 right-3' : 'top-4 right-3 sm:right-4'} z-[600]`}>
             <div className="relative">
                {(() => {
                  const statusOptions: Array<{ id: LiveMapStatusKey; label: string; shortLabel: string; color: string }> = [
                    { id: 'active', label: 'Active', shortLabel: 'Active', color: 'bg-green-500' },
                    { id: 'mortality', label: 'Potential Mortality', shortLabel: 'Mortality', color: 'bg-[#FFAA33]' },
                    { id: 'inactive', label: 'Inactive', shortLabel: 'Inactive', color: 'bg-slate-900' },
                    { id: 'static', label: 'Static test', shortLabel: 'Static test', color: 'bg-[#FFEA00]' },
                    { id: 'dead', label: 'Dead', shortLabel: 'Dead', color: 'bg-red-600' },
                  ];
                  const isAll = selectedStatus.length === statusOptions.length;
                  const isNone = selectedStatus.length === 0;
                  const activeOptions = statusOptions.filter((o) => selectedStatus.includes(o.id));
                  const triggerLabel = isAll
                    ? 'All Statuses'
                    : isNone
                      ? 'Hide All (0)'
                      : activeOptions.length === 1
                        ? activeOptions[0].shortLabel
                        : `${activeOptions.length} Statuses`;
                  const triggerDotClass = isAll
                    ? 'bg-gray-900'
                    : isNone
                      ? 'border-2 border-gray-400 bg-transparent'
                      : activeOptions[0].color;

                  const toggleStatus = (id: LiveMapStatusKey) => {
                    setSelectedStatus((prev) =>
                      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
                    );
                  };

                  return (
                    <>
                      <button
                          onClick={(e) => { e.stopPropagation(); closeAllDropdowns(); setStatusDropdownOpen(!statusDropdownOpen); }}
                          className={`flex items-center justify-center bg-white rounded-xl shadow-md hover:bg-gray-50 border border-gray-200 transition-all ${
                            isMobileScreen ? 'p-2.5' : 'gap-1.5 sm:gap-2 px-2.5 sm:px-4 py-2'
                          }`}
                          title="Filter Transmitters by Status"
                      >
                          {activeOptions.length > 1 && !isAll ? (
                            <div className="flex items-center -space-x-1 flex-shrink-0">
                              {activeOptions.slice(0, 3).map((opt) => (
                                <div key={opt.id} className={`w-2.5 h-2.5 rounded-full ring-1 ring-white ${opt.color}`} />
                              ))}
                            </div>
                          ) : (
                            <div className={`w-3 h-3 rounded-full flex-shrink-0 ${triggerDotClass}`} />
                          )}
                          {!isMobileScreen && (
                            <>
                              <span className="text-xs sm:text-sm font-medium text-gray-700 max-w-[95px] sm:max-w-none truncate">
                                  {triggerLabel}
                              </span>
                              <ChevronDown size={14} className="text-gray-400 flex-shrink-0" />
                            </>
                          )}
                      </button>

                      {statusDropdownOpen && (
                          <div 
                              className="absolute top-full right-0 mt-2 w-60 bg-white rounded-xl shadow-2xl border border-gray-200 overflow-hidden animate-in fade-in slide-in-from-top-2 z-[950]" 
                              onClick={(e) => e.stopPropagation()}
                              style={{ fontFamily: "'Sakkal Majalla', sans-serif" }}
                          >
                              {/* Display All / Hide All quick bar */}
                              <div className="px-3 py-2 bg-gray-50 border-b border-gray-100 flex items-center justify-between gap-1.5">
                                  <button
                                      type="button"
                                      onClick={() => setSelectedStatus([...ALL_LIVE_MAP_STATUSES])}
                                      className={`flex-1 py-1 px-2 rounded-lg text-xs font-bold transition-colors ${
                                        isAll
                                          ? 'bg-gray-900 text-white shadow-xs'
                                          : 'bg-white text-gray-700 border border-gray-200 hover:bg-gray-100'
                                      }`}
                                  >
                                      Display All
                                  </button>
                                  <button
                                      type="button"
                                      onClick={() => setSelectedStatus([])}
                                      className={`flex-1 py-1 px-2 rounded-lg text-xs font-bold transition-colors ${
                                        isNone
                                          ? 'bg-red-600 text-white shadow-xs'
                                          : 'bg-white text-gray-700 border border-gray-200 hover:bg-red-50 hover:text-red-700'
                                      }`}
                                  >
                                      Hide All
                                  </button>
                              </div>

                              {/* Per-Status Checkbox Items */}
                              <div className="py-1">
                                  {statusOptions.map((option) => {
                                      const checked = selectedStatus.includes(option.id);
                                      return (
                                          <label
                                              key={option.id}
                                              onClick={(e) => {
                                                e.preventDefault();
                                                toggleStatus(option.id);
                                              }}
                                              className={`w-full px-3.5 py-2.5 text-sm flex items-center justify-between gap-2 cursor-pointer transition-colors hover:bg-gray-50 ${
                                                checked ? 'bg-brand-50/40 text-gray-900 font-medium' : 'text-gray-500'
                                              }`}
                                          >
                                              <span className="flex items-center gap-2.5 min-w-0">
                                                  <input
                                                      type="checkbox"
                                                      checked={checked}
                                                      onChange={() => {}}
                                                      className="w-4 h-4 rounded border-gray-300 text-brand-600 focus:ring-brand-500 cursor-pointer accent-emerald-600"
                                                  />
                                                  <span className={`w-2.5 h-2.5 rounded-full flex-shrink-0 ${option.color}`} />
                                                  <span className="truncate">{option.label}</span>
                                              </span>
                                          </label>
                                      );
                                  })}
                              </div>
                          </div>
                      )}
                    </>
                  );
                })()}
             </div>
        </div>


        {/* Legend */}
        {activeWeatherLayer === 'temp_new' && (
            isMobileScreen ? (
                /* iOS: vertical compact legend on left side, 50% reduced size */
                <div
                    className="absolute left-2 z-[400] select-none"
                    style={{ bottom: '80px' }}
                >
                    <div className="bg-white/90 backdrop-blur rounded-lg shadow-lg border border-gray-200 px-1.5 py-2 flex flex-col items-center gap-1" style={{ width: 28 }}>
                        {/* Title rotated */}
                        <span className="text-gray-500 font-bold" style={{ fontSize: 7, writingMode: 'vertical-rl', transform: 'rotate(180deg)', letterSpacing: 0.5, whiteSpace: 'nowrap', marginBottom: 2 }}>Temp (°C)</span>
                        {/* Gradient bar - vertical, top=hot, bottom=cold */}
                        <div
                            className="rounded-sm border border-gray-100 shadow-inner relative"
                            style={{
                                width: 12,
                                height: 90,
                                background: 'linear-gradient(to bottom, #7a0403, #d02f05, #fb7e21, #eecf3a, #a4fc3c, #32f298, #28bceb, #466be3, #30123b)'
                            }}
                        >
                            {/* Ticks every 10°C */}
                            {[0, 0.25, 0.5, 0.75, 1].map((pos, i) => (
                                <div
                                    key={i}
                                    className="absolute right-0 w-1.5 h-px bg-white/60"
                                    style={{ top: `${pos * 100}%` }}
                                />
                            ))}
                        </div>
                        {/* Labels: top=40, bottom=-40 */}
                        <div className="flex flex-col items-center justify-between" style={{ height: 90, position: 'absolute', right: 2, top: 28 }}>
                            {['40','20','0','-20','-40'].map((label, i) => (
                                <span key={i} className="text-gray-500 leading-none" style={{ fontSize: 6, fontWeight: 600 }}>{label}</span>
                            ))}
                        </div>
                    </div>
                </div>
            ) : (
                /* Web: original horizontal draggable legend at bottom center */
                <div
                    className="absolute bottom-8 left-1/2 -translate-x-1/2 bg-white/95 backdrop-blur rounded-xl shadow-xl border border-gray-200 z-[400] w-96 select-none"
                    style={{
                        transform: `translate(calc(-50% + ${legendOffset.x}px), ${legendOffset.y}px)`,
                        cursor: isDraggingLegend ? 'grabbing' : 'grab'
                    }}
                    onMouseDown={handleLegendMouseDown}
                >
                    <div className="px-4 py-2 flex items-center justify-between border-b border-gray-100 bg-gray-50/50 rounded-t-xl">
                        <div className="flex items-center gap-2 text-xs font-bold text-gray-600">
                           <GripHorizontal size={14} className="text-gray-400" />
                           Temperature (°C)
                        </div>
                    </div>
                    <div className="p-4">
                       <div className="h-6 rounded-md w-full mb-1 shadow-inner border border-gray-100 relative"
                           style={{
                               background: 'linear-gradient(to right, #30123b, #466be3, #28bceb, #32f298, #a4fc3c, #eecf3a, #fb7e21, #d02f05, #7a0403)'
                           }}
                       >
                           {Array.from({length: 17}).map((_, i) => (
                                <div
                                   key={i}
                                   className="absolute bottom-0 h-2 w-px bg-white/50"
                                   style={{ left: `${(i / 16) * 100}%` }}
                                />
                           ))}
                       </div>
                       <div className="flex justify-between text-[10px] font-medium text-gray-500 px-0.5 mt-1">
                           <span>-40</span>
                           <span>-30</span>
                           <span>-20</span>
                           <span>-10</span>
                           <span>0</span>
                           <span>10</span>
                           <span>20</span>
                           <span>30</span>
                           <span>40</span>
                       </div>
                    </div>
                </div>
            )
        )}
    </div>
  );
  
  const renderWeatherMap = () => {
    const centerLat = sharedMapCenter ? sharedMapCenter[0] : (latestPositions.length > 0 ? latestPositions[0].lat : 24.4539);
    const centerLon = sharedMapCenter ? sharedMapCenter[1] : (latestPositions.length > 0 ? latestPositions[0].lon : 54.3773);
    const zoomLevel = sharedMapZoom || 6;
    const getTransmitterUrl = () => {
      if (latestPositions.length === 0) return '';
      // Limit to 10 coords max to keep embed URL concise for mobile WebKit
      return latestPositions.slice(0, 10).map(p => `${p.lat},${p.lon}`).join(';');
    };
    const transmitterCoords = encodeURIComponent(getTransmitterUrl());
    const windyUrl = `https://embed.windy.com/embed2.html?lat=${centerLat}&lon=${centerLon}&detailLat=${centerLat}&detailLon=${centerLon}&zoom=${zoomLevel}&level=surface&overlay=${weatherType}&product=ecmwf&menu=&message=&marker=${transmitterCoords}&calendar=now&pressure=&type=map&location=coordinates&detail=&metricWind=default&metricTemp=default&radarRange=-1`;

    return (
        <div className="relative w-full h-full">
            {isMobileScreen ? (
              /* iOS Mode: Bulk tools icon on top-left + Fullscreen button directly under it */
              <div className="absolute top-3 left-3 z-[500] flex flex-col gap-2">
                <div className="relative">
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      setWindyBulkOpen(!windyBulkOpen);
                    }}
                    className={`p-2.5 bg-white rounded-xl shadow-lg border border-gray-200 transition-all flex items-center justify-center ${
                      windyBulkOpen ? 'bg-brand-50 text-brand-600 ring-2 ring-brand-500/50' : 'text-gray-700'
                    }`}
                    title="Weather Layer Options"
                  >
                    <SlidersHorizontal size={18} />
                  </button>

                  {windyBulkOpen && (
                    <div 
                      className="absolute top-full left-0 mt-2 bg-white/95 backdrop-blur-md p-3 rounded-2xl shadow-2xl border border-gray-200 w-52 flex flex-col gap-1 z-[900] animate-in fade-in slide-in-from-top-2"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <h4 className="text-xs font-bold text-gray-500 uppercase tracking-wider mb-1 px-1 flex items-center gap-1.5 border-b border-gray-100 pb-1.5">
                        <CloudSun size={14} className="text-brand-500" /> Weather Layers
                      </h4>
                      {weatherOptions.map(opt => (
                        <button
                          key={opt.value}
                          onClick={() => {
                            setWeatherType(opt.value);
                            setActiveWeatherLayer(opt.layerId);
                            setWindyBulkOpen(false);
                          }}
                          className={`w-full text-left px-3 py-2 rounded-xl text-xs font-bold transition-all flex items-center justify-between ${
                            weatherType === opt.value
                              ? 'bg-brand-50 text-brand-700 border border-brand-200'
                              : 'text-gray-700 hover:bg-gray-50'
                          }`}
                        >
                          <span>{opt.label}</span>
                          {weatherType === opt.value && <CheckCircle2 size={14} className="text-brand-500" />}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleFullscreen();
                  }}
                  onTouchEnd={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    toggleFullscreen();
                  }}
                  className={`p-2.5 bg-white rounded-xl shadow-lg border border-gray-200 transition-all flex items-center justify-center ${
                    isFullscreen ? 'bg-brand-50 text-brand-600 ring-2 ring-brand-500/50' : 'text-gray-700 hover:bg-gray-50'
                  }`}
                  title={isFullscreen ? "Exit Fullscreen" : "Maximize Map"}
                >
                  {isFullscreen ? <Minimize size={18} /> : <Maximize size={18} />}
                </button>
              </div>
            ) : (
              /* Web Mode Header Bar */
              <div className="absolute top-0 left-0 right-0 z-[500] bg-white border-b border-gray-200 p-4 flex items-center justify-between shadow-sm">
                   <div className="flex items-center gap-4">
                      <h3 className="font-bold text-gray-900 flex items-center gap-2">
                          <Cloud className="text-brand-500" size={20} />
                          Weather Analysis
                      </h3>
                      <div className="h-6 w-px bg-gray-200" />
                      <div className="flex gap-2">
                           {weatherOptions.map(opt => (
                               <button
                                   key={opt.value}
                                   onClick={() => {
                                       setWeatherType(opt.value);
                                       setActiveWeatherLayer(opt.layerId);
                                   }}
                                   className={`px-3 py-1.5 text-xs font-medium rounded-full transition-colors ${
                                       weatherType === opt.value 
                                       ? 'bg-brand-500 text-white shadow-md shadow-brand-100' 
                                       : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                                   }`}
                               >
                                   {opt.label}
                               </button>
                            ))}
                      </div>
                   </div>
                   
                   <div className="flex items-center gap-3">
                      <div className="relative">
                          <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" size={14} />
                          <input 
                              type="text" 
                              placeholder="Search location..." 
                              value={searchLocation}
                              onChange={(e) => setSearchLocation(e.target.value)}
                              className="pl-9 pr-4 py-1.5 bg-gray-50 border border-gray-200 rounded-full text-sm w-64 focus:ring-2 focus:ring-brand-500 focus:border-transparent outline-none"
                          />
                      </div>
                      <button 
                          onClick={toggleFullscreen}
                          className="p-2 text-gray-500 hover:bg-gray-100 rounded-full transition-colors"
                      >
                           {isFullscreen ? <Minimize size={18} /> : <Maximize size={18} />}
                      </button>
                   </div>
              </div>
            )}

            <div className={`w-full h-full ${isMobileScreen ? 'pt-0' : 'pt-16'} bg-slate-900`}>
                <iframe
                    src={windyUrl}
                    className="w-full h-full border-none"
                    title="Windy Weather Map"
                    allow="geolocation; autoplay; encrypted-media"
                />
            </div>
        </div>
    );
  };

  const renderWeatherMap2 = () => {
    const centerLat = sharedMapCenter ? sharedMapCenter[0] : (latestPositions.length > 0 ? latestPositions[0].lat : 36.0);
    const centerLon = sharedMapCenter ? sharedMapCenter[1] : (latestPositions.length > 0 ? latestPositions[0].lon : 59.0);
    const meteoblueUrl = `https://www.meteoblue.com/en/weather/maps/widget?apikey=${METEOBLUE_API_KEY}#coords=5/${centerLat}/${centerLon}&map=windAnimation~rainbow~auto~10%20m%20above%20gnd~none`;

    return (
        <div className="relative w-full h-full">
            {isMobileScreen ? (
              <div className="absolute top-3 left-3 z-[500] flex flex-col gap-2">
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleFullscreen();
                  }}
                  onTouchEnd={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    toggleFullscreen();
                  }}
                  className={`p-2.5 bg-white rounded-xl shadow-lg border border-gray-200 transition-all flex items-center justify-center ${
                    isFullscreen ? 'bg-brand-50 text-brand-600 ring-2 ring-brand-500/50' : 'text-gray-700 hover:bg-gray-50'
                  }`}
                  title={isFullscreen ? "Exit Fullscreen" : "Maximize Map"}
                >
                  {isFullscreen ? <Minimize size={18} /> : <Maximize size={18} />}
                </button>
              </div>
            ) : (
              <div className="absolute top-0 left-0 right-0 z-[500] bg-white border-b border-gray-200 p-4 flex items-center justify-between shadow-sm">
                   <div className="flex items-center gap-4">
                      <h3 className="font-bold text-gray-900 flex items-center gap-2">
                          <Satellite className="text-brand-500" size={20} />
                          Satellite Weather (Meteoblue)
                      </h3>
                   </div>
                   <button 
                      onClick={toggleFullscreen}
                      className="p-2 text-gray-500 hover:bg-gray-100 rounded-full transition-colors"
                   >
                        {isFullscreen ? <Minimize size={18} /> : <Maximize size={18} />}
                   </button>
              </div>
            )}
            <div className={`w-full h-full ${isMobileScreen ? 'pt-0' : 'pt-16'} bg-slate-900`}>
                <iframe
                    src={meteoblueUrl}
                    className="w-full h-full border-none"
                    title="Meteoblue Weather Map"
                    allow="geolocation; autoplay; encrypted-media"
                />
            </div>
        </div>
    );
  };

  return (
    <div className="flex flex-col h-full space-y-4">
        {/* Top Header / Switcher & Export to Report Button */}
        <div className="flex items-center justify-between gap-2 flex-wrap flex-shrink-0">
          <div className="flex gap-1 bg-gray-100 p-1 rounded-lg w-fit flex-wrap flex-shrink-0">
            <button
                onClick={() => setViewMode('tracking')}
                className={`flex items-center gap-1.5 px-3 py-1.5 sm:px-4 sm:py-2 rounded-md text-xs sm:text-sm font-semibold transition-all ${
                    viewMode === 'tracking' 
                    ? 'bg-white text-brand-900 shadow-sm' 
                    : 'text-gray-500 hover:text-gray-700'
                }`}
            >
                <MapIcon size={14} className={viewMode === 'tracking' ? 'text-brand-500' : 'text-gray-400'} />
                <span className="hidden sm:inline">Live</span> Tracking
            </button>
            <button
                onClick={() => setViewMode('weather')}
                className={`flex items-center gap-1.5 px-3 py-1.5 sm:px-4 sm:py-2 rounded-md text-xs sm:text-sm font-semibold transition-all ${
                    viewMode === 'weather' 
                    ? 'bg-white text-brand-900 shadow-sm' 
                    : 'text-gray-500 hover:text-gray-700'
                }`}
            >
                <Wind size={14} className={viewMode === 'weather' ? 'text-brand-500' : 'text-gray-400'} />
                <span className="hidden sm:inline">Weather</span> Windy
            </button>
            <button
                onClick={() => setViewMode('weather2')}
                className={`flex items-center gap-1.5 px-3 py-1.5 sm:px-4 sm:py-2 rounded-md text-xs sm:text-sm font-semibold transition-all ${
                    viewMode === 'weather2' 
                    ? 'bg-white text-brand-900 shadow-sm' 
                    : 'text-gray-500 hover:text-gray-700'
                }`}
            >
                <Satellite size={14} className={viewMode === 'weather2' ? 'text-brand-500' : 'text-gray-400'} />
                <span className="hidden sm:inline">Weather</span> Meteoblue
            </button>
          </div>

          {/* Export View to Report Button */}
          <button
            onClick={handleExportViewToReport}
            disabled={isExportingView}
            className="flex items-center gap-2 px-3.5 py-1.5 sm:px-4 sm:py-2 rounded-lg text-xs sm:text-sm font-bold bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white shadow-md hover:shadow-lg transition-all active:scale-95"
            title="تصدير المنظور الجغرافي الحالي للخريطة وجهاز التتبع المختار إلى تقرير المتابعة الرسمي المخصص"
          >
            <Compass size={16} className={`text-white flex-shrink-0 ${isExportingView ? 'animate-spin' : ''}`} />
            <span>{isExportingView ? 'جارِ التقاط العرض...' : 'تصدير العرض إلى التقرير (Export View to Report)'}</span>
            {selectedTransmitterIds.length > 0 && !isExportingView && (
              <span className="px-1.5 py-0.5 rounded-full bg-emerald-800 text-[10px] font-mono font-normal">
                {selectedTransmitterIds[0]}
              </span>
            )}
          </button>
        </div>

        {/* Main Map Area */}
        <div 
            ref={containerRef} 
            className={`flex-1 rounded-xl border border-gray-200 shadow-sm overflow-hidden bg-gray-50 relative group ${isFullscreen ? '!fixed !inset-0 !z-[9999] !p-0 !m-0 !rounded-none !border-none !w-screen !h-[100dvh] !max-w-none !max-h-none' : ''}`}
        >
            <div className={`w-full h-full ${viewMode === 'tracking' ? 'block' : 'hidden'}`}>
                {renderTrackingMap()}
            </div>
            <div className={`w-full h-full ${viewMode === 'weather' ? 'block' : 'hidden'}`}>
                {renderWeatherMap()}
            </div>
            <div className={`w-full h-full ${viewMode === 'weather2' ? 'block' : 'hidden'}`}>
                {renderWeatherMap2()}
            </div>
        </div>

        {/* Mark as Dead Confirmation Modal */}
        {confirmDeadTransmitter && (
          <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-[9999] p-4">
            <div className="bg-white dark:bg-slate-800 rounded-xl shadow-2xl max-w-md w-full p-6 border border-gray-100 dark:border-slate-700 animate-in fade-in zoom-in-95">
              <div className="flex items-center gap-3 text-red-600 dark:text-red-400 mb-4">
                <div className="w-10 h-10 rounded-full bg-red-100 dark:bg-red-900/40 flex items-center justify-center flex-shrink-0">
                  <X size={20} />
                </div>
                <div>
                  <h3 className="font-bold text-lg text-gray-900 dark:text-white">Confirm Mark as Dead</h3>
                  <p className="text-xs text-gray-500 dark:text-gray-400">Manual Status Override</p>
                </div>
              </div>
              <p className="text-sm text-gray-700 dark:text-gray-300 mb-6 leading-relaxed">
                This will permanently mark <strong>{confirmDeadTransmitter.platform_id}</strong> as <strong>Dead</strong>. This cannot be automatically reversed. Continue?
              </p>
              <div className="flex justify-end gap-3">
                <button
                  onClick={() => setConfirmDeadTransmitter(null)}
                  className="px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-300 bg-gray-100 dark:bg-slate-700 hover:bg-gray-200 rounded-lg transition-colors"
                >
                  Cancel
                </button>
                <button
                  onClick={async () => {
                    const userProfile = {
                      id: currentUser?.uid || 'user',
                      name: currentUser?.displayName || currentUser?.email || 'User',
                      email: currentUser?.email || '',
                      role: currentUserRole,
                      status: 'active' as const,
                      permissions: currentUserPermissions
                    };
                    await markTransmitterDead(confirmDeadTransmitter.id, userProfile);
                    setConfirmDeadTransmitter(null);
                  }}
                  className="px-4 py-2 text-sm font-bold text-white bg-red-600 hover:bg-red-700 rounded-lg shadow-md transition-colors"
                >
                  Confirm Mark as Dead
                </button>
              </div>
            </div>
          </div>
        )}
    </div>
  );
};

export const LiveTracking = () => (
    <LiveTrackingErrorBoundary>
        <LiveTrackingInner />
    </LiveTrackingErrorBoundary>
);
