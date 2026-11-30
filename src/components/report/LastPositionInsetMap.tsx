import React, { useState, useEffect, useMemo, useRef } from 'react';
import { MapContainer, TileLayer, Polyline, CircleMarker, Marker, useMap } from 'react-leaflet';
import L from 'leaflet';
import { Plus, Minus, Crosshair, Move } from 'lucide-react';
import { getProductionTileLayer } from '../../../components/reports/QGISMapProductionReport';
import type { TrackRenderModel } from '../../features/report-track/trackRenderModel';
import { SmoothCtrlZoom } from '../map/SmoothCtrlZoom';

interface LastPositionInsetMapProps {
  lat: number;
  lon: number;
  pttId: string;
  latestDateStr: string;
  activeBaseLayer: 'google_hybrid' | 'google_roadmap' | 'google_satellite' | 'scienceterrain' | 'roadmap';
  showGoogleLabels: boolean;
  trackModel: TrackRenderModel;
  trackColor: string;
  trackWeight: number;
  trackDashed: boolean;
  latestPinColor: string;
  mainMapInstance: L.Map | null;
  mapContainerRef: React.RefObject<HTMLDivElement | null>;
  pos: { x: number; y: number };
  zoom: number;
  onChangePos: (pos: { x: number; y: number }) => void;
  onChangeZoom: (zoom: number) => void;
  language?: 'ar' | 'en';
}

const InsetViewSync: React.FC<{ center: [number, number]; zoom: number; onMapReady: (m: L.Map) => void }> = ({
  center,
  zoom,
  onMapReady,
}) => {
  const map = useMap();

  useEffect(() => {
    onMapReady(map);
    map.invalidateSize();
    const t = setTimeout(() => map.invalidateSize(), 150);
    return () => clearTimeout(t);
  }, [map, onMapReady]);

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
  trackModel,
  trackColor,
  trackWeight,
  trackDashed,
  latestPinColor,
  mainMapInstance,
  mapContainerRef,
  pos,
  zoom,
  onChangePos,
  onChangeZoom,
  language = 'ar',
}) => {
  const [insetMap, setInsetMap] = useState<L.Map | null>(null);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ startX: number; startY: number; initX: number; initY: number } | null>(null);
  const [arrowCoords, setArrowCoords] = useState<{ x1: number; y1: number; x2: number; y2: number } | null>(null);

  const center = useMemo<[number, number]>(() => [lat, lon], [lat, lon]);

  // Compute callout arrow from Latest Location on main map to nearest edge of inset window
  useEffect(() => {
    if (!mainMapInstance || !mapContainerRef.current) {
      setArrowCoords(null);
      return;
    }

    const updateArrow = () => {
      try {
        const pt = mainMapInstance.latLngToContainerPoint(L.latLng(lat, lon));
        const containerW = mapContainerRef.current?.clientWidth || 800;
        const containerH = mapContainerRef.current?.clientHeight || 465;
        const boxW = boxRef.current?.offsetWidth || 280;
        const boxH = boxRef.current?.offsetHeight || 220;

        // Clamp target inside the main map frame
        if (pt.x < 0 || pt.y < 0 || pt.x > containerW || pt.y > containerH) {
          setArrowCoords(null);
          return;
        }

        // If latest point is already covered by the inset box, hide the arrow
        if (pt.x >= pos.x && pt.x <= pos.x + boxW && pt.y >= pos.y && pt.y <= pos.y + boxH) {
          setArrowCoords(null);
          return;
        }

        // Connect from latest location on main map to the closest point on the inset frame edge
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
  }, [mainMapInstance, mapContainerRef, lat, lon, pos.x, pos.y]);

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
    const boxW = boxRef.current?.offsetWidth || 280;
    const boxH = boxRef.current?.offsetHeight || 220;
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

  const latestPinIcon = useMemo(() => {
    const color = latestPinColor || '#f97316';
    return L.divIcon({
      className: 'bg-transparent',
      html: `<div style="position:relative;width:28px;height:36px;transform:translate(-14px,-34px);">
        <svg width="28" height="36" viewBox="0 0 28 36" xmlns="http://www.w3.org/2000/svg">
          <path d="M14 1C7.4 1 2 6.4 2 13c0 8.5 12 22 12 22s12-13.5 12-22C26 6.4 20.6 1 14 1z" fill="${color}" stroke="#ffffff" stroke-width="2"/>
          <circle cx="14" cy="13" r="4.5" fill="#ffffff"/>
        </svg>
        <div style="position:absolute;right:24px;top:-2px;background:rgba(255,255,255,0.92);color:#9a3412;border:1px solid ${color};border-radius:4px;padding:0 4px;font-size:10px;font-weight:800;white-space:nowrap;box-shadow:0 1px 3px rgba(0,0,0,0.25);">${pttId}</div>
        ${latestDateStr ? `<div style="position:absolute;left:22px;top:16px;background:rgba(255,255,255,0.92);color:#1e3a8a;border:1px solid #93c5fd;border-radius:4px;padding:0 4px;font-size:9.5px;font-weight:700;white-space:nowrap;box-shadow:0 1px 3px rgba(0,0,0,0.2);">${latestDateStr}</div>` : ''}
      </div>`,
      iconSize: [0, 0],
      iconAnchor: [0, 0],
    });
  }, [latestPinColor, pttId, latestDateStr]);

  return (
    <>
      {/* Callout Arrow from Latest Position on main map to Inset Box */}
      {arrowCoords && (
        <svg
          className="absolute inset-0 w-full h-full pointer-events-none"
          style={{ zIndex: 940 }}
        >
          <defs>
            <marker
              id="inset-callout-arrowhead"
              markerWidth="9"
              markerHeight="7"
              refX="7"
              refY="3.5"
              orient="auto"
            >
              <polygon points="0 0, 9 3.5, 0 7" fill="#9a6b38" />
            </marker>
          </defs>
          <line
            x1={arrowCoords.x1}
            y1={arrowCoords.y1}
            x2={arrowCoords.x2}
            y2={arrowCoords.y2}
            stroke="#9a6b38"
            strokeWidth="3.5"
            strokeOpacity="0.88"
            markerEnd="url(#inset-callout-arrowhead)"
          />
        </svg>
      )}

      {/* Framed Inset Zoom Map */}
      <div
        ref={boxRef}
        className="absolute bg-white shadow-2xl overflow-hidden select-none"
        style={{
          left: pos.x,
          top: pos.y,
          width: '40%',
          minWidth: 220,
          maxWidth: 340,
          height: '52%',
          minHeight: 175,
          maxHeight: 270,
          zIndex: 950,
          border: '2.5px solid #8b5e34',
          borderRadius: '3px',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Drag Handle + Zoom Controls (hidden during clean export) */}
        <div
          onPointerDown={handleDragStart}
          onPointerMove={handleDragMove}
          onPointerUp={handleDragEnd}
          className="no-export-snapshot no-print no-export absolute top-1.5 right-1.5 z-[1000] flex items-center gap-1 bg-slate-900/80 backdrop-blur-xs text-white px-1.5 py-0.5 rounded shadow-md cursor-move"
          title={language === 'en' ? 'Drag to reposition inset map' : 'اسحب لتحريك خريطة التكبير'}
        >
          <Move size={11} className="text-amber-300" />
          <button
            type="button"
            onClick={() => onChangeZoom(Math.min(17, zoom + 0.5))}
            className="p-0.5 hover:bg-white/20 rounded"
            title="Zoom In"
          >
            <Plus size={11} />
          </button>
          <button
            type="button"
            onClick={() => onChangeZoom(Math.max(5, zoom - 0.5))}
            className="p-0.5 hover:bg-white/20 rounded"
            title="Zoom Out"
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
          <InsetViewSync center={center} zoom={zoom} onMapReady={setInsetMap} />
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
          {trackModel.filtered.map((fix, idx) => (
            <CircleMarker
              key={`inset-pt-${idx}`}
              center={[fix.lat, fix.lon]}
              radius={3.5}
              pathOptions={{
                color: trackColor || '#ea580c',
                weight: 1.5,
                fillColor: '#ffffff',
                fillOpacity: 1,
              }}
            />
          ))}

          {/* Latest Location Pin */}
          <Marker position={center} icon={latestPinIcon} zIndexOffset={1000} />
        </MapContainer>
      </div>
    </>
  );
};
