import React, { useState, useEffect, useMemo, useRef } from 'react';
import { MapContainer, TileLayer, Polyline, CircleMarker, Marker, useMap } from 'react-leaflet';
import L from 'leaflet';
import { Plus, Minus, Crosshair, Move, SlidersHorizontal, RotateCcw } from 'lucide-react';
import { getProductionTileLayer, formatDateDDMMYYYY } from '../../../components/reports/QGISMapProductionReport';
import {
  buildTrackRenderModel,
  filterFixes,
  type Fix,
  type PointType,
  type TrackSettings,
} from '../../features/report-track/trackRenderModel';
import { SmoothCtrlZoom } from '../map/SmoothCtrlZoom';

interface LastPositionInsetMapProps {
  lat: number;
  lon: number;
  pttId: string;
  latestDateStr: string;
  activeBaseLayer: 'google_hybrid' | 'google_roadmap' | 'google_satellite' | 'scienceterrain' | 'roadmap';
  showGoogleLabels: boolean;
  fixes: Fix[];
  trackSettings: TrackSettings;
  trackType: PointType;
  trackColor: string;
  trackWeight: number;
  trackDashed: boolean;
  latestPinColor: string;
  mainMapInstance: L.Map | null;
  mapContainerRef: React.RefObject<HTMLDivElement | null>;
  pos: { x: number; y: number };
  size: { width: number; height: number };
  zoom: number;
  iconScale: number;
  labelScale: number;
  idLabelPos: [number, number] | null;
  dateLabelPos: [number, number] | null;
  arrowEnabled: boolean;
  arrowColor: string;
  arrowSize: number;
  borderColor?: string;
  onChangePos: (pos: { x: number; y: number }) => void;
  onChangeSize: (size: { width: number; height: number }) => void;
  onChangeZoom: (zoom: number) => void;
  onChangeIconScale: (scale: number) => void;
  onChangeLabelScale: (scale: number) => void;
  onChangeIdLabelPos: (pos: [number, number] | null) => void;
  onChangeDateLabelPos: (pos: [number, number] | null) => void;
  onChangeArrowEnabled: (enabled: boolean) => void;
  onChangeArrowColor: (color: string) => void;
  onChangeArrowSize: (size: number) => void;
  onChangeBorderColor?: (color: string) => void;
  onChangeTrackType: (trackType: PointType) => void;
  language?: 'ar' | 'en';
}

const InsetViewSync: React.FC<{
  center: [number, number];
  zoom: number;
  size: { width: number; height: number };
  onMapReady: (m: L.Map) => void;
}> = ({ center, zoom, size, onMapReady }) => {
  const map = useMap();

  useEffect(() => {
    onMapReady(map);
    map.invalidateSize();
    const t = setTimeout(() => map.invalidateSize(), 150);
    return () => clearTimeout(t);
  }, [map, onMapReady]);

  useEffect(() => {
    map.invalidateSize();
  }, [map, size.width, size.height]);

  useEffect(() => {
    try {
      map.setView(center, zoom, { animate: false });
    } catch {
      // ignore
    }
  }, [map, center, zoom]);

  return null;
};

export const LastPositionInsetMap: React.FC<LastPositionInsetMapProps> = ({
  lat,
  lon,
  pttId,
  latestDateStr,
  activeBaseLayer,
  showGoogleLabels,
  fixes,
  trackSettings,
  trackType,
  trackColor,
  trackWeight,
  trackDashed,
  latestPinColor,
  mainMapInstance,
  mapContainerRef,
  pos,
  size,
  zoom,
  iconScale,
  labelScale,
  idLabelPos,
  dateLabelPos,
  arrowEnabled,
  arrowColor,
  arrowSize,
  borderColor = '#8b5e34',
  onChangePos,
  onChangeSize,
  onChangeZoom,
  onChangeIconScale,
  onChangeLabelScale,
  onChangeIdLabelPos,
  onChangeDateLabelPos,
  onChangeArrowEnabled,
  onChangeArrowColor,
  onChangeArrowSize,
  onChangeBorderColor,
  onChangeTrackType,
  language = 'ar',
}) => {
  const [insetMap, setInsetMap] = useState<L.Map | null>(null);
  const [showStyleControls, setShowStyleControls] = useState(false);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ startX: number; startY: number; initX: number; initY: number } | null>(null);
  const resizeRef = useRef<{ startX: number; startY: number; initW: number; initH: number } | null>(null);
  const [arrowCoords, setArrowCoords] = useState<{ x1: number; y1: number; x2: number; y2: number } | null>(null);

  const trackModel = useMemo(
    () => buildTrackRenderModel(fixes, { ...trackSettings, type: trackType }),
    [fixes, trackSettings, trackType]
  );

  // Resolve the latest position matching the active zoom-map filter (ALL / GPS / DOPPLER)
  const latestFilteredFix = useMemo(() => {
    const filtered = trackModel.filtered.length > 0
      ? trackModel.filtered
      : filterFixes(fixes, { ...trackSettings, type: trackType });
    return filtered.length > 0 ? filtered[filtered.length - 1] : null;
  }, [trackModel.filtered, fixes, trackSettings, trackType]);

  const activeLat = latestFilteredFix ? latestFilteredFix.lat : lat;
  const activeLon = latestFilteredFix ? latestFilteredFix.lon : lon;
  const activeDateStr = useMemo(() => {
    if (latestFilteredFix) {
      const formatted = formatDateDDMMYYYY(latestFilteredFix.t);
      if (formatted && formatted !== 'NA') return formatted;
    }
    return latestDateStr;
  }, [latestFilteredFix, latestDateStr]);

  const center = useMemo<[number, number]>(() => [activeLat, activeLon], [activeLat, activeLon]);

  // Compute default label coordinates slightly offset from the latest pin based on current zoom
  const effectiveIdLabelPos = useMemo<[number, number]>(() => {
    if (idLabelPos) return idLabelPos;
    const degOffset = 0.06 / Math.pow(2, Math.max(0, zoom - 10));
    return [activeLat + degOffset * 0.28, activeLon - degOffset * 0.45];
  }, [idLabelPos, activeLat, activeLon, zoom]);

  const effectiveDateLabelPos = useMemo<[number, number]>(() => {
    if (dateLabelPos) return dateLabelPos;
    const degOffset = 0.06 / Math.pow(2, Math.max(0, zoom - 10));
    return [activeLat - degOffset * 0.12, activeLon + degOffset * 0.48];
  }, [dateLabelPos, activeLat, activeLon, zoom]);

  // Compute callout arrow from Latest Location on main map to nearest edge of inset window
  useEffect(() => {
    if (!mainMapInstance || !mapContainerRef.current) {
      setArrowCoords(null);
      return;
    }

    const updateArrow = () => {
      try {
        const pt = mainMapInstance.latLngToContainerPoint(L.latLng(activeLat, activeLon));
        const containerW = mapContainerRef.current?.clientWidth || 800;
        const containerH = mapContainerRef.current?.clientHeight || 465;
        const boxW = boxRef.current?.offsetWidth || size.width;
        const boxH = boxRef.current?.offsetHeight || size.height;

        if (pt.x < 0 || pt.y < 0 || pt.x > containerW || pt.y > containerH) {
          setArrowCoords(null);
          return;
        }

        if (pt.x >= pos.x && pt.x <= pos.x + boxW && pt.y >= pos.y && pt.y <= pos.y + boxH) {
          setArrowCoords(null);
          return;
        }

        const targetX = Math.max(pos.x, Math.min(pos.x + boxW, pt.x));
        const targetY = Math.max(pos.y, Math.min(pos.y + boxH, pt.y));
        setArrowCoords({ x1: pt.x, y1: pt.y, x2: targetX, y2: targetY });
      } catch {
        setArrowCoords(null);
      }
    };

    updateArrow();
    mainMapInstance.on('move', updateArrow);
    mainMapInstance.on('zoom', updateArrow);
    mainMapInstance.on('resize', updateArrow);
    return () => {
      mainMapInstance.off('move', updateArrow);
      mainMapInstance.off('zoom', updateArrow);
      mainMapInstance.off('resize', updateArrow);
    };
  }, [mainMapInstance, mapContainerRef, activeLat, activeLon, pos.x, pos.y, size.width, size.height]);

  const handleDragStart = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button')) return;
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    dragRef.current = { startX: e.clientX, startY: e.clientY, initX: pos.x, initY: pos.y };
  };

  const handleDragMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    const parentW = mapContainerRef.current?.clientWidth || 800;
    const parentH = mapContainerRef.current?.clientHeight || 465;
    const boxW = boxRef.current?.offsetWidth || size.width;
    const boxH = boxRef.current?.offsetHeight || size.height;
    const nx = Math.max(6, Math.min(parentW - boxW - 6, dragRef.current.initX + (e.clientX - dragRef.current.startX)));
    const ny = Math.max(6, Math.min(parentH - boxH - 6, dragRef.current.initY + (e.clientY - dragRef.current.startY)));
    onChangePos({ x: nx, y: ny });
  };

  const handleDragEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {}
    dragRef.current = null;
  };

  const handleResizeStart = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    resizeRef.current = { startX: e.clientX, startY: e.clientY, initW: size.width, initH: size.height };
  };

  const handleResizeMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!resizeRef.current) return;
    const parentW = mapContainerRef.current?.clientWidth || 800;
    const parentH = mapContainerRef.current?.clientHeight || 465;
    const maxW = Math.max(200, parentW - pos.x - 10);
    const maxH = Math.max(160, parentH - pos.y - 10);
    const nw = Math.round(Math.max(160, Math.min(maxW, resizeRef.current.initW + (e.clientX - resizeRef.current.startX))));
    const nh = Math.round(Math.max(130, Math.min(maxH, resizeRef.current.initH + (e.clientY - resizeRef.current.startY))));
    onChangeSize({ width: nw, height: nh });
  };

  const handleResizeEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!resizeRef.current) return;
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {}
    resizeRef.current = null;
  };

  const latestPinIcon = useMemo(() => {
    const color = latestPinColor || '#f97316';
    const w = Math.round(28 * iconScale);
    const h = Math.round(36 * iconScale);
    const ax = Math.round(w / 2);
    const ay = h - 2;
    return L.divIcon({
      className: 'bg-transparent',
      html: `<div style="width:${w}px;height:${h}px;">
        <svg width="${w}" height="${h}" viewBox="0 0 28 36" xmlns="http://www.w3.org/2000/svg">
          <path d="M14 1C7.4 1 2 6.4 2 13c0 8.5 12 22 12 22s12-13.5 12-22C26 6.4 20.6 1 14 1z" fill="${color}" stroke="#ffffff" stroke-width="2"/>
          <circle cx="14" cy="13" r="4.5" fill="#ffffff"/>
        </svg>
      </div>`,
      iconSize: [w, h],
      iconAnchor: [ax, ay],
    });
  }, [latestPinColor, iconScale]);

  const idLabelIcon = useMemo(() => {
    const color = latestPinColor || '#f97316';
    const fontSize = Math.max(7, Math.round(10 * labelScale));
    const padV = Math.max(0, Math.round(1 * labelScale));
    const padH = Math.max(2, Math.round(4 * labelScale));
    return L.divIcon({
      className: 'bg-transparent',
      html: `<div style="display:inline-block;transform:translate(-50%,-50%);cursor:grab;background:rgba(255,255,255,0.94);color:#9a3412;border:1px solid ${color};border-radius:4px;padding:${padV}px ${padH}px;font-size:${fontSize}px;line-height:1.25;font-weight:800;white-space:nowrap;box-shadow:0 1px 3px rgba(0,0,0,0.28);">${pttId}</div>`,
      iconSize: [0, 0],
      iconAnchor: [0, 0],
    });
  }, [latestPinColor, pttId, labelScale]);

  const dateLabelIcon = useMemo(() => {
    const fontSize = Math.max(7, Math.round(9.5 * labelScale));
    const padV = Math.max(0, Math.round(1 * labelScale));
    const padH = Math.max(2, Math.round(4 * labelScale));
    return L.divIcon({
      className: 'bg-transparent',
      html: `<div style="display:inline-block;transform:translate(-50%,-50%);cursor:grab;background:rgba(255,255,255,0.94);color:#1e3a8a;border:1px solid #93c5fd;border-radius:4px;padding:${padV}px ${padH}px;font-size:${fontSize}px;line-height:1.25;font-weight:700;white-space:nowrap;box-shadow:0 1px 3px rgba(0,0,0,0.24);">${activeDateStr}</div>`,
      iconSize: [0, 0],
      iconAnchor: [0, 0],
    });
  }, [activeDateStr, labelScale]);

  return (
    <>
      {/* Callout Arrow from Latest Position on main map to Inset Box */}
      {arrowEnabled && arrowCoords && (() => {
        const markerId = `inset-arrow-${arrowColor.replace('#', '')}`;
        const headW = Math.max(8, Math.round(arrowSize * 3.2));
        const headH = Math.max(7, Math.round(arrowSize * 2.6));
        // Shorten line slightly so tip of arrowhead lands cleanly at the box border
        const dx = arrowCoords.x2 - arrowCoords.x1;
        const dy = arrowCoords.y2 - arrowCoords.y1;
        const len = Math.hypot(dx, dy) || 1;
        const trim = Math.min(len * 0.4, headW * 0.7);
        const endX = arrowCoords.x2 - (dx / len) * trim;
        const endY = arrowCoords.y2 - (dy / len) * trim;

        return (
          <svg
            className="absolute inset-0 w-full h-full pointer-events-none"
            style={{ zIndex: 940 }}
          >
            <defs>
              <marker
                id={markerId}
                markerWidth={headW}
                markerHeight={headH}
                refX={0}
                refY={headH / 2}
                markerUnits="userSpaceOnUse"
                orient="auto"
              >
                <polygon points={`0 0, ${headW} ${headH / 2}, 0 ${headH}`} fill={arrowColor} />
              </marker>
            </defs>
            <line
              x1={arrowCoords.x1}
              y1={arrowCoords.y1}
              x2={endX}
              y2={endY}
              stroke={arrowColor}
              strokeWidth={arrowSize}
              strokeOpacity="0.9"
              markerEnd={`url(#${markerId})`}
            />
          </svg>
        );
      })()}

      {/* Framed Inset Zoom Map */}
      <div
        ref={boxRef}
        className="absolute bg-white shadow-2xl overflow-hidden select-none"
        style={{
          left: pos.x,
          top: pos.y,
          width: size.width,
          height: size.height,
          zIndex: 950,
          border: `2.5px solid ${borderColor}`,
          borderRadius: '3px',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Track Type Quick Filter Pill (GPS / Doppler / All - only on this zoom map) */}
        <div
          className="no-export-snapshot no-print no-export absolute top-1.5 left-1.5 z-[1000] flex items-center bg-slate-900/85 backdrop-blur-xs text-white p-0.5 rounded shadow-md text-[10px] font-bold"
          onPointerDown={(e) => e.stopPropagation()}
          title={language === 'en' ? 'Filter track points on zoom map only' : 'تصفية نقاط المسار على خريطة التكبير فقط'}
        >
          {(['ALL', 'GPS', 'DOPPLER'] as PointType[]).map((mode) => (
            <button
              key={mode}
              type="button"
              onClick={() => onChangeTrackType(mode)}
              className={`px-1.5 py-0.5 rounded transition-colors ${
                trackType === mode
                  ? 'bg-amber-500 text-slate-950'
                  : 'text-slate-200 hover:bg-white/15'
              }`}
            >
              {mode === 'ALL' ? (language === 'en' ? 'All' : 'الكل') : mode === 'GPS' ? 'GPS' : 'Doppler'}
            </button>
          ))}
        </div>

        {/* Drag Handle + Zoom + Size Controls (hidden during clean export) */}
        <div
          onPointerDown={handleDragStart}
          onPointerMove={handleDragMove}
          onPointerUp={handleDragEnd}
          className="no-export-snapshot no-print no-export absolute top-1.5 right-1.5 z-[1000] flex items-center gap-0.5 bg-slate-900/85 backdrop-blur-xs text-white px-1.5 py-0.5 rounded shadow-md cursor-move"
          title={language === 'en' ? 'Drag to reposition inset map' : 'اسحب لتحريك خريطة التكبير'}
        >
          <Move size={11} className="text-amber-300 mr-0.5" />
          <button
            type="button"
            onClick={() => onChangeZoom(Math.min(17, zoom + 0.5))}
            className="p-0.5 hover:bg-white/20 rounded"
            title={language === 'en' ? 'Zoom In' : 'تكبير'}
          >
            <Plus size={11} />
          </button>
          <button
            type="button"
            onClick={() => onChangeZoom(Math.max(5, zoom - 0.5))}
            className="p-0.5 hover:bg-white/20 rounded"
            title={language === 'en' ? 'Zoom Out' : 'تصغير'}
          >
            <Minus size={11} />
          </button>
          <button
            type="button"
            onClick={() => {
              insetMap?.setView(center, zoom, { animate: false });
            }}
            className="p-0.5 hover:bg-white/20 rounded"
            title={language === 'en' ? 'Center on latest location' : 'توسيط على آخر موقع'}
          >
            <Crosshair size={11} />
          </button>
          <button
            type="button"
            onClick={() => setShowStyleControls((v) => !v)}
            className={`p-0.5 rounded ${showStyleControls ? 'bg-amber-500 text-slate-900' : 'hover:bg-white/20'}`}
            title={language === 'en' ? 'Adjust box, label & pin sizes' : 'تعديل حجم النافذة والتسميات والأيقونة'}
          >
            <SlidersHorizontal size={11} />
          </button>
        </div>

        {/* Size Controls Popover (Box, Labels, Last Position Icon) */}
        {showStyleControls && (
          <div
            className="no-export-snapshot no-print no-export absolute top-8 right-1.5 z-[1001] w-52 bg-slate-900/95 backdrop-blur-md text-white rounded-lg border border-slate-700 p-2.5 shadow-2xl space-y-2 text-[10.5px]"
            onPointerDown={(e) => e.stopPropagation()}
          >
            <div>
              <div className="flex justify-between font-bold text-slate-200 mb-0.5">
                <span>{language === 'en' ? 'Pin Icon Size' : 'حجم أيقونة الموقع'}</span>
                <span className="font-mono text-amber-300">{Math.round(iconScale * 100)}%</span>
              </div>
              <input
                type="range"
                min={0.5}
                max={2.0}
                step={0.1}
                value={iconScale}
                onChange={(e) => onChangeIconScale(parseFloat(e.target.value))}
                className="w-full h-1.5 accent-amber-400 cursor-pointer"
              />
            </div>

            <div>
              <div className="flex justify-between font-bold text-slate-200 mb-0.5">
                <span>{language === 'en' ? 'Label Size' : 'حجم التسميات'}</span>
                <span className="font-mono text-amber-300">{Math.round(labelScale * 100)}%</span>
              </div>
              <input
                type="range"
                min={0.6}
                max={2.0}
                step={0.1}
                value={labelScale}
                onChange={(e) => onChangeLabelScale(parseFloat(e.target.value))}
                className="w-full h-1.5 accent-amber-400 cursor-pointer"
              />
            </div>

            <div>
              <div className="flex justify-between font-bold text-slate-200 mb-0.5">
                <span>{language === 'en' ? 'Window Size' : 'حجم الإطار'}</span>
                <span className="font-mono text-amber-300">{size.width}×{size.height}</span>
              </div>
              <div className="flex gap-1">
                <button
                  type="button"
                  onClick={() => onChangeSize({ width: 210, height: 165 })}
                  className="flex-1 py-0.5 bg-slate-800 hover:bg-slate-700 rounded border border-slate-600 font-bold"
                >
                  S
                </button>
                <button
                  type="button"
                  onClick={() => onChangeSize({ width: 280, height: 215 })}
                  className="flex-1 py-0.5 bg-slate-800 hover:bg-slate-700 rounded border border-slate-600 font-bold"
                >
                  M
                </button>
                <button
                  type="button"
                  onClick={() => onChangeSize({ width: 360, height: 270 })}
                  className="flex-1 py-0.5 bg-slate-800 hover:bg-slate-700 rounded border border-slate-600 font-bold"
                >
                  L
                </button>
              </div>
            </div>

            <div className="pt-1.5 border-t border-slate-700 space-y-1.5">
              {onChangeBorderColor && (
                <div className="flex items-center justify-between">
                  <span className="font-bold text-slate-200">
                    {language === 'en' ? 'Border Color' : 'لون الإطار'}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <span className="font-mono text-[9.5px] text-slate-400 uppercase">{borderColor}</span>
                    <input
                      type="color"
                      value={borderColor}
                      onChange={(e) => onChangeBorderColor(e.target.value)}
                      className="w-6 h-4 rounded border border-slate-600 bg-transparent cursor-pointer"
                      title={language === 'en' ? 'Zoom map border color' : 'لون إطار خريطة التكبير'}
                    />
                  </div>
                </div>
              )}

              <div className="flex items-center justify-between">
                <label className="flex items-center gap-1.5 font-bold text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={arrowEnabled}
                    onChange={(e) => onChangeArrowEnabled(e.target.checked)}
                    className="rounded accent-amber-400 cursor-pointer"
                  />
                  <span>{language === 'en' ? 'Callout Arrow' : 'سهم التوجيه'}</span>
                </label>
                {arrowEnabled && (
                  <input
                    type="color"
                    value={arrowColor}
                    onChange={(e) => onChangeArrowColor(e.target.value)}
                    className="w-6 h-4 rounded border border-slate-600 bg-transparent cursor-pointer"
                    title={language === 'en' ? 'Arrow color' : 'لون السهم'}
                  />
                )}
              </div>
              {arrowEnabled && (
                <div>
                  <div className="flex justify-between font-bold text-slate-300 mb-0.5">
                    <span>{language === 'en' ? 'Arrow Size' : 'حجم السهم'}</span>
                    <span className="font-mono text-amber-300">{arrowSize.toFixed(1)}px</span>
                  </div>
                  <input
                    type="range"
                    min={1.5}
                    max={8}
                    step={0.5}
                    value={arrowSize}
                    onChange={(e) => onChangeArrowSize(parseFloat(e.target.value))}
                    className="w-full h-1.5 accent-amber-400 cursor-pointer"
                  />
                </div>
              )}
            </div>

            {(idLabelPos || dateLabelPos) && (
              <button
                type="button"
                onClick={() => {
                  onChangeIdLabelPos(null);
                  onChangeDateLabelPos(null);
                }}
                className="w-full py-1 bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/40 rounded font-bold flex items-center justify-center gap-1"
              >
                <RotateCcw size={10} />
                <span>{language === 'en' ? 'Reset Dragged Labels' : 'إعادة ضبط التسميات'}</span>
              </button>
            )}
          </div>
        )}

        {/* Bottom-Right Resize Corner Handle */}
        <div
          onPointerDown={handleResizeStart}
          onPointerMove={handleResizeMove}
          onPointerUp={handleResizeEnd}
          className="no-export-snapshot no-print no-export absolute bottom-0 right-0 z-[1001] w-4 h-4 cursor-nwse-resize flex items-end justify-end p-0.5 bg-slate-900/50 hover:bg-amber-600/80 rounded-tl transition-colors"
          title={language === 'en' ? 'Drag to resize zoom map' : 'اسحب لتغيير حجم نافذة التكبير'}
        >
          <svg width="9" height="9" viewBox="0 0 10 10" className="text-white">
            <path d="M9 1L1 9M9 5L5 9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
        </div>

        <MapContainer
          center={center}
          zoom={zoom}
          zoomSnap={0.25}
          zoomDelta={0.5}
          zoomControl={false}
          attributionControl={false}
          dragging={true}
          scrollWheelZoom={true}
          preferCanvas={true}
          style={{ width: '100%', height: '100%', direction: 'ltr' }}
        >
          <SmoothCtrlZoom ctrlStep={0.2} />
          <InsetViewSync center={center} zoom={zoom} size={size} onMapReady={setInsetMap} />
          {getProductionTileLayer(activeBaseLayer)}
          {showGoogleLabels && (
            <TileLayer
              url="https://mt1.google.com/vt/lyrs=h&x={x}&y={y}&z={z}"
              attribution="&copy; Google"
              maxZoom={20}
              zIndex={400}
              crossOrigin="anonymous"
            />
          )}

          {/* Track segments */}
          {trackModel.segments.map((seg, idx) => (
            <Polyline
              key={`inset-seg-${idx}`}
              positions={seg.coords}
              pathOptions={{
                color: seg.color || trackColor,
                weight: Math.max(2, trackWeight),
                dashArray: trackDashed ? '6, 5' : undefined,
                opacity: 0.92,
              }}
            />
          ))}

          {/* Track fix points */}
          {trackModel.filtered.map((fix, idx) => {
            const ptColor =
              trackSettings.pointColorMode === 'type'
                ? fix.kind === 'GPS'
                  ? (trackSettings.gpsColor || '#16a34a')
                  : (trackSettings.dopplerColor || '#ea580c')
                : (trackColor || '#ea580c');
            return (
              <CircleMarker
                key={`inset-pt-${idx}`}
                center={[fix.lat, fix.lon]}
                radius={Math.max(2, Math.round(3.5 * iconScale))}
                pathOptions={{
                  color: ptColor,
                  weight: 1.5,
                  fillColor: '#ffffff',
                  fillOpacity: 1,
                }}
              />
            );
          })}

          {/* Latest Location Pin */}
          <Marker position={center} icon={latestPinIcon} zIndexOffset={1000} />

          {/* Draggable PTT ID Label */}
          <Marker
            position={effectiveIdLabelPos}
            icon={idLabelIcon}
            draggable={true}
            zIndexOffset={1100}
            eventHandlers={{
              dragend: (e) => {
                const ll = e.target.getLatLng();
                onChangeIdLabelPos([ll.lat, ll.lng]);
              },
            }}
          />

          {/* Draggable Latest Date Label */}
          {activeDateStr && (
            <Marker
              position={effectiveDateLabelPos}
              icon={dateLabelIcon}
              draggable={true}
              zIndexOffset={1100}
              eventHandlers={{
                dragend: (e) => {
                  const ll = e.target.getLatLng();
                  onChangeDateLabelPos([ll.lat, ll.lng]);
                },
              }}
            />
          )}
        </MapContainer>
      </div>
    </>
  );
};
