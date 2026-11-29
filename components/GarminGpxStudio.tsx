import React, { useState, useMemo, useRef, useEffect } from 'react';
import {
  UploadCloud, Plus, X, Download, Archive, Route, MapPin, Layers,
  CheckCircle2, SlidersHorizontal, Trash2, FileCode, Navigation, Globe
} from 'lucide-react';
import { MapContainer, TileLayer, Polyline, CircleMarker, Popup, Tooltip, ZoomControl, useMap } from 'react-leaflet';
import L from 'leaflet';
import JSZip from 'jszip';
import {
  parseRawGpxXml,
  processGarminGpxFiles,
  buildGarminGpxXml,
  type ParsedGpxFile,
  type GarminStudioSettings,
  type RegionOutput,
} from '../utils/garminGpxStudio';

const DEFAULT_SETTINGS: GarminStudioSettings = {
  exportMode: 'split',
  filenamePrefix: 'DriveSmart76_',
  maxPointsPerRoute: 28,
  deduplicate: true,
  shapingPoints: true,
  calculationMode: 'Direct',
  maxRoutesPerFile: 20,
};

const FitBoundsHelper: React.FC<{ bounds: L.LatLngBoundsExpression | null }> = ({ bounds }) => {
  const map = useMap();

  useEffect(() => {
    map.invalidateSize();
    const t = setTimeout(() => map.invalidateSize(), 150);
    const container = map.getContainer();
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && container) {
      ro = new ResizeObserver(() => {
        map.invalidateSize();
      });
      ro.observe(container);
    }
    return () => {
      clearTimeout(t);
      ro?.disconnect();
    };
  }, [map]);

  useEffect(() => {
    if (bounds) {
      try {
        map.invalidateSize();
        map.fitBounds(bounds, { padding: [40, 40], maxZoom: 13, animate: false });
      } catch {
        // Ignore empty bounds
      }
    }
  }, [bounds, map]);

  return null;
};

export const GarminGpxStudio: React.FC = () => {
  const [settings, setSettings] = useState<GarminStudioSettings>(DEFAULT_SETTINGS);
  const [uploadedFiles, setUploadedFiles] = useState<ParsedGpxFile[]>([]);
  const [dragActive, setDragActive] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);
  const [baseMap, setBaseMap] = useState<'satellite' | 'osm'>('satellite');
  const [activeRegionFilter, setActiveRegionFilter] = useState<string>('ALL');
  const [customFilenames, setCustomFilenames] = useState<Record<string, string>>({});
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleFilesAdded = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setParseError(null);
    const newlyParsed: ParsedGpxFile[] = [];
    const errors: string[] = [];

    for (let i = 0; i < fileList.length; i++) {
      const f = fileList[i];
      if (!f.name.toLowerCase().endsWith('.gpx')) {
        errors.push(`"${f.name}" is not a .gpx file`);
        continue;
      }
      try {
        const text = await f.text();
        newlyParsed.push(parseRawGpxXml(text, f.name));
      } catch (err: any) {
        errors.push(err?.message || `Failed to parse ${f.name}`);
      }
    }

    if (newlyParsed.length > 0) {
      setUploadedFiles((prev) => [...prev, ...newlyParsed]);
    }
    if (errors.length > 0) {
      setParseError(errors.join(' · '));
    }
  };

  const removeFile = (id: string) => {
    setUploadedFiles((prev) => prev.filter((f) => f.id !== id));
  };

  const processed = useMemo(
    () => processGarminGpxFiles(uploadedFiles, settings),
    [uploadedFiles, settings]
  );

  // Keep editable filenames synced when prefix or regions change (unless user customized)
  const getOutputFilename = (region: RegionOutput): string => {
    return customFilenames[region.regionKey] ?? region.defaultFilename;
  };

  const visibleRegions = useMemo(() => {
    if (activeRegionFilter === 'ALL') return processed.regions;
    return processed.regions.filter((r) => r.regionKey === activeRegionFilter);
  }, [processed.regions, activeRegionFilter]);

  const mapBounds = useMemo((): L.LatLngBoundsExpression | null => {
    const coords: [number, number][] = [];
    for (const reg of visibleRegions) {
      for (const rte of reg.routes) {
        for (const pt of rte.simplifiedPoints) {
          coords.push([pt.lat, pt.lon]);
        }
      }
      for (const wp of reg.waypoints) {
        coords.push([wp.lat, wp.lon]);
      }
    }
    if (coords.length === 0) return null;
    return L.latLngBounds(coords);
  }, [visibleRegions]);

  const downloadSingleRegion = (region: RegionOutput) => {
    const xml = buildGarminGpxXml(region, settings.shapingPoints, settings.calculationMode);
    const blob = new Blob([xml], { type: 'application/gpx+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const fname = getOutputFilename(region);
    a.download = fname.toLowerCase().endsWith('.gpx') ? fname : `${fname}.gpx`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const downloadAllZip = async () => {
    if (processed.regions.length === 0) return;
    const zip = new JSZip();
    for (const region of processed.regions) {
      const xml = buildGarminGpxXml(region, settings.shapingPoints, settings.calculationMode);
      const fname = getOutputFilename(region);
      const safeName = fname.toLowerCase().endsWith('.gpx') ? fname : `${fname}.gpx`;
      zip.file(safeName, xml);
    }
    const content = await zip.generateAsync({ type: 'blob' });
    const url = URL.createObjectURL(content);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${settings.filenamePrefix}GPX_Bundle.zip`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-5">
      {/* 1. Pre-Configured Garmin DriveSmart 76 Settings Bar */}
      <div className="bg-white dark:bg-slate-900 rounded-xl border border-gray-200 dark:border-slate-800 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 dark:border-slate-800 pb-2.5">
          <div className="flex items-center gap-2">
            <SlidersHorizontal size={16} className="text-brand-600" />
            <h3 className="text-xs font-bold uppercase tracking-wider text-gray-700 dark:text-gray-200">
              Garmin DriveSmart 76 &amp; BaseCamp Configuration
            </h3>
          </div>
          <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
            Pre-configured: Qatar · Algeria · Kazakhstan
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-6 gap-3 text-xs">
          {/* Export Mode */}
          <div>
            <label className="block font-bold text-gray-600 dark:text-gray-400 mb-1">Export Mode</label>
            <select
              value={settings.exportMode}
              onChange={(e) => setSettings({ ...settings, exportMode: e.target.value as 'split' | 'merged' })}
              className="w-full px-2.5 py-1.5 rounded-lg border border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-800 text-gray-900 dark:text-white font-semibold"
            >
              <option value="split">Merge &amp; Split by Country / Region</option>
              <option value="merged">Single Merged GPX</option>
            </select>
          </div>

          {/* Navigation Mode */}
          <div>
            <label className="block font-bold text-gray-600 dark:text-gray-400 mb-1">Navigation Mode</label>
            <select
              value={settings.calculationMode}
              onChange={(e) => setSettings({ ...settings, calculationMode: e.target.value as 'Direct' | 'FasterTime' })}
              className="w-full px-2.5 py-1.5 rounded-lg border border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-800 text-gray-900 dark:text-white font-semibold"
            >
              <option value="Direct">Direct (Off-Road / Desert)</option>
              <option value="FasterTime">FasterTime (On-Road)</option>
            </select>
          </div>

          {/* Filename Prefix */}
          <div>
            <label className="block font-bold text-gray-600 dark:text-gray-400 mb-1">Filename Prefix</label>
            <input
              type="text"
              value={settings.filenamePrefix}
              onChange={(e) => {
                setCustomFilenames({});
                setSettings({ ...settings, filenamePrefix: e.target.value });
              }}
              placeholder="DriveSmart76_"
              className="w-full px-2.5 py-1.5 rounded-lg border border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-800 text-gray-900 dark:text-white font-mono"
            />
          </div>

          {/* Max Points per Route */}
          <div>
            <label className="block font-bold text-gray-600 dark:text-gray-400 mb-1">Max Points / Route (RDP)</label>
            <input
              type="number"
              min={2}
              max={250}
              value={settings.maxPointsPerRoute}
              onChange={(e) => setSettings({ ...settings, maxPointsPerRoute: Math.max(2, Number(e.target.value) || 28) })}
              className="w-full px-2.5 py-1.5 rounded-lg border border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-800 text-gray-900 dark:text-white font-mono"
            />
          </div>

          {/* Deduplication */}
          <label className="flex items-center gap-2 p-2 rounded-lg border border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-800 cursor-pointer">
            <input
              type="checkbox"
              checked={settings.deduplicate}
              onChange={(e) => setSettings({ ...settings, deduplicate: e.target.checked })}
              className="rounded text-brand-600"
            />
            <div>
              <div className="font-bold text-gray-800 dark:text-gray-200">Deduplicate (10m)</div>
              <div className="text-[10px] text-gray-500">Keep (Route) pairs</div>
            </div>
          </label>

          {/* Shaping Points Extension */}
          <label className="flex items-center gap-2 p-2 rounded-lg border border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-800 cursor-pointer">
            <input
              type="checkbox"
              checked={settings.shapingPoints}
              onChange={(e) => setSettings({ ...settings, shapingPoints: e.target.checked })}
              className="rounded text-brand-600"
            />
            <div>
              <div className="font-bold text-gray-800 dark:text-gray-200">Shaping Points</div>
              <div className="text-[10px] text-gray-500">&lt;gpxx:RoutePointExtension&gt;</div>
            </div>
          </label>
        </div>
      </div>

      {/* 2. Multi-File Input & File Queue */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div
          onDragOver={(e) => { e.preventDefault(); setDragActive(true); }}
          onDragLeave={() => setDragActive(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragActive(false);
            handleFilesAdded(e.dataTransfer.files);
          }}
          className={`border-2 border-dashed rounded-xl p-5 flex flex-col items-center justify-center text-center transition-colors ${
            dragActive
              ? 'border-brand-500 bg-brand-50/70 dark:bg-brand-950/20'
              : 'border-gray-300 dark:border-slate-700 bg-white dark:bg-slate-900'
          }`}
        >
          <UploadCloud size={28} className="text-brand-600 mb-2" />
          <p className="text-sm font-bold text-gray-900 dark:text-white">Drop Multiple .GPX Files Here</p>
          <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5 mb-3">
            Preserves UTF-8 Arabic/Cyrillic &amp; &lt;gpxx:Categories&gt;
          </p>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept=".gpx"
            className="hidden"
            onChange={(e) => {
              handleFilesAdded(e.target.files);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="px-4 py-1.5 bg-brand-600 hover:bg-brand-700 text-white rounded-lg text-xs font-bold flex items-center gap-1.5 shadow-sm"
          >
            <Plus size={14} /> {uploadedFiles.length > 0 ? 'Add More Files' : 'Select GPX Files'}
          </button>
          {parseError && (
            <p className="mt-2 text-xs text-red-600 dark:text-red-400 font-medium">{parseError}</p>
          )}
        </div>

        {/* Uploaded File Queue */}
        <div className="lg:col-span-2 bg-white dark:bg-slate-900 rounded-xl border border-gray-200 dark:border-slate-800 p-4 flex flex-col">
          <div className="flex items-center justify-between mb-2.5 pb-2 border-b border-gray-100 dark:border-slate-800">
            <span className="text-xs font-bold uppercase tracking-wider text-gray-600 dark:text-gray-300">
              Uploaded File Queue ({uploadedFiles.length})
            </span>
            {uploadedFiles.length > 0 && (
              <button
                type="button"
                onClick={() => setUploadedFiles([])}
                className="text-[11px] font-bold text-red-600 hover:underline flex items-center gap-1"
              >
                <Trash2 size={12} /> Clear All
              </button>
            )}
          </div>
          {uploadedFiles.length === 0 ? (
            <div className="flex-1 flex items-center justify-center text-xs text-gray-400 py-6">
              No GPX files queued yet. Upload one or more Garmin .gpx files to merge, convert, and split by country.
            </div>
          ) : (
            <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
              {uploadedFiles.map((f) => (
                <div
                  key={f.id}
                  className="flex items-center justify-between px-3 py-2 rounded-lg bg-gray-50 dark:bg-slate-800/70 border border-gray-100 dark:border-slate-700 text-xs"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <FileCode size={14} className="text-brand-600 flex-shrink-0" />
                    <span className="font-bold text-gray-800 dark:text-white truncate">{f.fileName}</span>
                  </div>
                  <div className="flex items-center gap-3 flex-shrink-0">
                    <span className="text-[11px] text-gray-500 dark:text-gray-400">
                      {f.tracks.length} trk · {f.routes.length} rte · {f.waypoints.length} wpt
                    </span>
                    <button
                      type="button"
                      onClick={() => removeFile(f.id)}
                      className="p-0.5 text-gray-400 hover:text-red-600 rounded"
                      title="Remove file"
                    >
                      <X size={14} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* 3. Interactive Satellite Map Preview & Verification */}
      <div className="bg-white dark:bg-slate-900 rounded-xl border border-gray-200 dark:border-slate-800 overflow-hidden">
        <div className="p-3 border-b border-gray-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
          {/* Region Filter Tabs */}
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setActiveRegionFilter('ALL')}
              className={`px-3 py-1 rounded-full text-xs font-bold transition-colors ${
                activeRegionFilter === 'ALL'
                  ? 'bg-gray-900 text-white dark:bg-white dark:text-gray-900'
                  : 'bg-gray-100 text-gray-600 hover:bg-gray-200 dark:bg-slate-800 dark:text-gray-300'
              }`}
            >
              All Regions ({processed.regions.length})
            </button>
            {processed.regions.map((reg) => (
              <button
                key={reg.regionKey}
                type="button"
                onClick={() => setActiveRegionFilter(reg.regionKey)}
                className={`px-3 py-1 rounded-full text-xs font-bold flex items-center gap-1.5 transition-all border ${
                  activeRegionFilter === reg.regionKey
                    ? 'text-white shadow-sm'
                    : 'bg-white dark:bg-slate-800 text-gray-700 dark:text-gray-200 border-gray-200 dark:border-slate-700'
                }`}
                style={activeRegionFilter === reg.regionKey ? { backgroundColor: reg.color, borderColor: reg.color } : {}}
              >
                <span className="w-2 h-2 rounded-full" style={{ backgroundColor: activeRegionFilter === reg.regionKey ? '#fff' : reg.color }} />
                {reg.label} ({reg.routes.length}R / {reg.waypoints.length}W)
              </button>
            ))}
          </div>

          {/* Satellite / OSM Switcher */}
          <div className="flex items-center gap-1 bg-gray-100 dark:bg-slate-800 p-0.5 rounded-lg">
            <button
              type="button"
              onClick={() => setBaseMap('satellite')}
              className={`px-2.5 py-1 rounded-md text-xs font-bold flex items-center gap-1 ${
                baseMap === 'satellite' ? 'bg-white dark:bg-slate-700 text-brand-600 shadow-sm' : 'text-gray-500'
              }`}
            >
              <Globe size={12} /> ESRI Satellite
            </button>
            <button
              type="button"
              onClick={() => setBaseMap('osm')}
              className={`px-2.5 py-1 rounded-md text-xs font-bold flex items-center gap-1 ${
                baseMap === 'osm' ? 'bg-white dark:bg-slate-700 text-brand-600 shadow-sm' : 'text-gray-500'
              }`}
            >
              <Layers size={12} /> OpenStreetMap
            </button>
          </div>
        </div>

        <div className="h-[420px] w-full relative z-0">
          <MapContainer
            center={[34.0, 50.0]}
            zoom={4}
            zoomControl={false}
            style={{ height: '100%', width: '100%' }}
          >
            <ZoomControl position="topright" />
            {baseMap === 'satellite' ? (
              <TileLayer
                key="esri-satellite"
                attribution="Esri World Imagery"
                url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
                keepBuffer={4}
                updateWhenIdle={false}
              />
            ) : (
              <TileLayer
                key="osm-standard"
                attribution="&copy; OpenStreetMap contributors"
                url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
                keepBuffer={4}
                updateWhenIdle={false}
              />
            )}
            <FitBoundsHelper bounds={mapBounds} />

            {visibleRegions.map((reg) => (
              <React.Fragment key={reg.regionKey}>
                {reg.routes.map((rte) => {
                  const latLngs: [number, number][] = rte.simplifiedPoints.map((p) => [p.lat, p.lon]);
                  const start = latLngs[0];
                  const end = latLngs[latLngs.length - 1];
                  return (
                    <React.Fragment key={rte.id}>
                      {latLngs.length >= 2 && (
                        <Polyline positions={latLngs} pathOptions={{ color: reg.color, weight: 3.5, opacity: 0.9 }}>
                          <Popup>
                            <div dir="auto" className="text-xs space-y-1">
                              <div className="font-bold text-gray-900">{rte.name}</div>
                              <div className="text-gray-600">Region: <b>{reg.label}</b></div>
                              <div className="text-gray-600">
                                Points: <b>{rte.simplifiedPoints.length}</b> (from {rte.points.length})
                              </div>
                              <div className="text-gray-500">Source: {rte.sourceFile}</div>
                              <div className="text-gray-500">Output: {getOutputFilename(reg)}</div>
                            </div>
                          </Popup>
                        </Polyline>
                      )}
                      {latLngs.map((pt, pIdx) => {
                        const isStart = pIdx === 0;
                        const isEnd = pIdx === latLngs.length - 1 && latLngs.length > 1;
                        return (
                          <CircleMarker
                            key={`${rte.id}-pt-${pIdx}`}
                            center={pt}
                            radius={isStart || isEnd ? 5 : 2.5}
                            pathOptions={{
                              color: '#ffffff',
                              weight: isStart || isEnd ? 2 : 1,
                              fillColor: isStart ? '#16a34a' : isEnd ? '#dc2626' : reg.color,
                              fillOpacity: 1,
                            }}
                          >
                            {(isStart || isEnd) && (
                              <Tooltip direction="top">
                                {rte.name} ({isStart ? 'Start' : 'End'})
                              </Tooltip>
                            )}
                          </CircleMarker>
                        );
                      })}
                    </React.Fragment>
                  );
                })}

                {reg.waypoints.map((wp) => (
                  <CircleMarker
                    key={wp.id}
                    center={[wp.lat, wp.lon]}
                    radius={5.5}
                    pathOptions={{ color: '#ffffff', weight: 2, fillColor: reg.color, fillOpacity: 0.95 }}
                  >
                    <Popup>
                      <div dir="auto" className="text-xs space-y-1 min-w-[180px]">
                        <div className="font-bold text-gray-900 text-sm">{wp.name}</div>
                        {wp.categories && wp.categories.length > 0 && (
                          <div className="text-emerald-700 font-semibold">
                            Category: {wp.categories.join(', ')}
                          </div>
                        )}
                        {wp.desc && <div className="text-gray-600">{wp.desc}</div>}
                        <div className="text-gray-500">Source: {wp.sourceFile}</div>
                        <div className="text-gray-500">Target File: <b>{getOutputFilename(reg)}</b></div>
                        <div className="font-mono text-[11px] text-gray-400">
                          {wp.lat.toFixed(5)}, {wp.lon.toFixed(5)}
                        </div>
                      </div>
                    </Popup>
                  </CircleMarker>
                ))}
              </React.Fragment>
            ))}
          </MapContainer>
        </div>
      </div>

      {/* 4. Editable Summary Table & Batch Download */}
      {processed.regions.length > 0 && (
        <div className="bg-white dark:bg-slate-900 rounded-xl border border-gray-200 dark:border-slate-800 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-gray-900 dark:text-white flex items-center gap-2">
                <CheckCircle2 size={16} className="text-emerald-600" />
                Regional Export Summary ({processed.regions.length} Output File{processed.regions.length > 1 ? 's' : ''})
              </h3>
              <p className="text-xs text-gray-500">
                Total: {processed.allRoutes.length} Routes (≤{settings.maxPointsPerRoute} pts, ≤{settings.maxRoutesPerFile}/file) · {processed.allWaypoints.length} Waypoints · {processed.totalDuplicatesRemoved} Duplicates Removed
              </p>
            </div>
            <button
              type="button"
              onClick={downloadAllZip}
              className="px-4 py-2 bg-brand-600 hover:bg-brand-700 text-white rounded-lg text-xs font-bold flex items-center gap-2 shadow-sm"
            >
              <Archive size={14} /> Download All (ZIP)
            </button>
          </div>

          <div className="p-2.5 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-200 flex items-center gap-2">
            <Navigation size={14} className="text-amber-600 flex-shrink-0" />
            <span>
              On your DriveSmart 76, set <b>Settings &gt; Navigation &gt; Calculation Mode</b> to <b>Off Road</b> before starting a desert trip.
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left border-collapse">
              <thead>
                <tr className="border-b border-gray-200 dark:border-slate-700 text-gray-500 uppercase text-[10px]">
                  <th className="py-2 pr-3">Region</th>
                  <th className="py-2 pr-3">Output Filename (Editable)</th>
                  <th className="py-2 pr-3 text-center">Routes</th>
                  <th className="py-2 pr-3 text-center">Waypoints</th>
                  <th className="py-2 pr-3 text-center">Duplicates Removed</th>
                  <th className="py-2 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 dark:divide-slate-800">
                {processed.regions.map((reg) => (
                  <tr key={reg.regionKey}>
                    <td className="py-2.5 pr-3 font-bold text-gray-900 dark:text-white">
                      <span className="inline-flex items-center gap-2">
                        <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: reg.color }} />
                        {reg.label}
                      </span>
                    </td>
                    <td className="py-2.5 pr-3">
                      <input
                        type="text"
                        value={getOutputFilename(reg)}
                        onChange={(e) =>
                          setCustomFilenames((prev) => ({ ...prev, [reg.regionKey]: e.target.value }))
                        }
                        className="w-full max-w-xs px-2.5 py-1 rounded border border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-800 font-mono text-gray-800 dark:text-white"
                      />
                    </td>
                    <td className="py-2.5 pr-3 text-center font-semibold">{reg.routes.length}</td>
                    <td className="py-2.5 pr-3 text-center font-semibold">{reg.waypoints.length}</td>
                    <td className="py-2.5 pr-3 text-center text-gray-500">{reg.duplicatesRemoved}</td>
                    <td className="py-2.5 text-right">
                      <button
                        type="button"
                        onClick={() => downloadSingleRegion(reg)}
                        className="px-3 py-1.5 bg-gray-900 hover:bg-gray-800 dark:bg-slate-700 dark:hover:bg-slate-600 text-white rounded-md font-bold inline-flex items-center gap-1.5"
                      >
                        <Download size={12} /> Download .gpx
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
