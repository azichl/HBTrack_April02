import React, { useState, useEffect, useRef, useMemo } from 'react';
import { Radio, AlertTriangle, Battery, Activity, ShieldAlert, Maximize, Minimize, Filter, Search, Check, X, ChevronDown, SlidersHorizontal, Percent, FileText, MapPin, Tent, ArrowRight, Globe } from 'lucide-react';
import { HoubaraIcon } from '../components/HoubaraIcon';
import { useAppStore } from '../store/appStore';
import { FIXED_FIELD_CAMPS } from '../constants';
import { MapContainer, TileLayer, CircleMarker, Tooltip as LeafletTooltip, useMap } from 'react-leaflet';
import { 
  AreaChart, Area, 
  BarChart, Bar, 
  PieChart, Pie, Cell, 
  RadarChart, PolarGrid, PolarAngleAxis, Radar,
  XAxis, YAxis, CartesianGrid, Tooltip as RechartsTooltip, ResponsiveContainer
} from 'recharts';
import { formatDateTime, formatBattery, getYearMonthKey, getCurrentYearMonthKey, getSystemTimeZone, findBirdForTransmitter, isBirdLinkedToTransmitter, isValidCoordinate } from '../utils/formatting';
import { calculateNormalAccuracy, calculateStaticTestAccuracy } from '../utils/accuracyCalculator';

const DashboardMapSync: React.FC<{ triggerKey: string | boolean }> = ({ triggerKey }) => {
  const map = useMap();
  useEffect(() => {
    const t = setTimeout(() => {
      map.invalidateSize();
    }, 150);
    return () => clearTimeout(t);
  }, [map, triggerKey]);
  return null;
};

const renderCustomizedLabel = (props: any) => {
  const { cx, cy, midAngle, innerRadius, outerRadius, value, name, x, y } = props;
  const RADIAN = Math.PI / 180;
  const isMobile = typeof window !== 'undefined' && window.innerWidth < 640;
  
  // Inner text position (number)
  const insideRadius = innerRadius + (outerRadius - innerRadius) * 0.5;
  const xInside = cx + insideRadius * Math.cos(-midAngle * RADIAN);
  const yInside = cy + insideRadius * Math.sin(-midAngle * RADIAN);

  // Exclude 0 values to avoid clutter
  if (value === 0) return null;

  return (
    <g>
      <text 
        x={x} 
        y={y} 
        fill="currentColor" 
        className="text-slate-700 dark:text-slate-300 font-medium" 
        textAnchor={x > cx ? 'start' : 'end'} 
        dominantBaseline="central" 
        fontSize={isMobile ? 11 : 13} 
      >
        {name}
      </text>
      <text 
        x={xInside} 
        y={yInside} 
        fill="#ffffff" 
        textAnchor="middle" 
        dominantBaseline="central" 
        fontSize={isMobile ? 11 : 13} 
        fontWeight="bold"
      >
        {value}
      </text>
    </g>
  );
};

export const Dashboard = () => {
  const {
    transmitters,
    birds,
    alerts,
    positions,
    garminTracks,
    timeZone,
    setActiveTab,
    setDatabaseActiveTab,
    lastIngestTime,
    resolveAlert,
    resolveAllAlerts,
    setSharedMapCenter,
    setSharedMapZoom,
    setSelectedTransmitterIds
  } = useAppStore();
  const containerRef = useRef<HTMLDivElement>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [fleetStatusFilter, setFleetStatusFilter] = useState<string>('All');

  useEffect(() => {
    const handleFSChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement || (document as any).webkitFullscreenElement));
    };
    document.addEventListener('fullscreenchange', handleFSChange);
    document.addEventListener('webkitfullscreenchange', handleFSChange);
    return () => {
      document.removeEventListener('fullscreenchange', handleFSChange);
      document.removeEventListener('webkitfullscreenchange', handleFSChange);
    };
  }, []);

  const toggleFullscreen = () => {
    const el = containerRef.current || document.documentElement;
    if (isFullscreen) {
      if (document.fullscreenElement) {
        document.exitFullscreen().catch(() => {});
      } else if ((document as any).webkitFullscreenElement) {
        (document as any).webkitExitFullscreen();
      }
      setIsFullscreen(false);
    } else {
      if (el.requestFullscreen) {
        el.requestFullscreen().then(() => setIsFullscreen(true)).catch(() => setIsFullscreen(true));
      } else if ((el as any).webkitRequestFullscreen) {
        (el as any).webkitRequestFullscreen();
        setIsFullscreen(true);
      } else {
        setIsFullscreen(true);
      }
    }
  };

  // 1. Generate chart data from real positions for the last 7 days (Volume - Area Chart)
  const chartData = useMemo(() => {
    const data = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const dayStart = new Date(d);
      dayStart.setHours(0, 0, 0, 0);
      const dayEnd = new Date(d);
      dayEnd.setHours(23, 59, 59, 999);
      
      const fixes = positions.filter(p => {
        const t = new Date(p.timestamp).getTime();
        return t >= dayStart.getTime() && t <= dayEnd.getTime();
      }).length;

      data.push({
        name: d.toLocaleDateString('en-US', { weekday: 'short' }),
        fixes
      });
    }
    return data;
  }, [positions]);

  // Accuracy analysis state
  const [accuracyMode, setAccuracyMode] = useState<'normal' | 'static_test'>('normal');
  const [selectedAccuracyTxIds, setSelectedAccuracyTxIds] = useState<string[]>([]);
  const [accuracyDatePreset, setAccuracyDatePreset] = useState<'last_7_days' | 'last_30_days' | 'custom'>('last_7_days');
  const [accuracyStartDate, setAccuracyStartDate] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() - 7);
    return d.toISOString().split('T')[0];
  });
  const [accuracyEndDate, setAccuracyEndDate] = useState(() => new Date().toISOString().split('T')[0]);
  const [isTxModalOpen, setIsTxModalOpen] = useState(false);
  const [txSearchQuery, setTxSearchQuery] = useState('');
  const [isAccuracyFullscreen, setIsAccuracyFullscreen] = useState(false);

  // Esc key listener to exit full screen view
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isAccuracyFullscreen) {
        setIsAccuracyFullscreen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isAccuracyFullscreen]);

  // Handle date preset changes
  const handleDatePresetChange = (preset: 'last_7_days' | 'last_30_days' | 'custom') => {
    setAccuracyDatePreset(preset);
    const end = new Date().toISOString().split('T')[0];
    setAccuracyEndDate(end);
    if (preset === 'last_7_days') {
      const start = new Date();
      start.setDate(start.getDate() - 7);
      setAccuracyStartDate(start.toISOString().split('T')[0]);
    } else if (preset === 'last_30_days') {
      const start = new Date();
      start.setDate(start.getDate() - 30);
      setAccuracyStartDate(start.toISOString().split('T')[0]);
    }
  };

  // Normal accuracy calculation (percentages by Location Class)
  const { chartData: normalAccuracyData, totalFixes: normalTotalFixes } = useMemo(() => {
    return calculateNormalAccuracy(positions, selectedAccuracyTxIds, accuracyStartDate, accuracyEndDate);
  }, [positions, selectedAccuracyTxIds, accuracyStartDate, accuracyEndDate]);

  // Static Test accuracy calculation (SensorStaticTest.R)
  const staticTestAnalysis = useMemo(() => {
    return calculateStaticTestAccuracy(positions, transmitters, selectedAccuracyTxIds, accuracyStartDate, accuracyEndDate);
  }, [positions, transmitters, selectedAccuracyTxIds, accuracyStartDate, accuracyEndDate]);

  // Modal helpers for selecting transmitters
  const filteredModalTransmitters = useMemo(() => {
    const q = txSearchQuery.toLowerCase().trim();
    return transmitters.filter(t => {
      const bird = findBirdForTransmitter(birds, t.bird_id);
      const matchId = String(t.platform_id).toLowerCase().includes(q);
      const matchBird = bird ? (bird.ring_id.toLowerCase().includes(q) || (bird as any).name?.toLowerCase().includes(q)) : false;
      return !q || matchId || matchBird;
    });
  }, [transmitters, birds, txSearchQuery]);

  const selectAllFilteredTx = () => {
    const ids = filteredModalTransmitters.map(t => String(t.platform_id));
    setSelectedAccuracyTxIds(prev => Array.from(new Set([...prev, ...ids])));
  };

  const clearTxSelection = () => {
    setSelectedAccuracyTxIds([]);
  };

  const toggleTxSelection = (platformId: string) => {
    setSelectedAccuracyTxIds(prev =>
      prev.includes(platformId) ? prev.filter(id => id !== platformId) : [...prev, platformId]
    );
  };

  // 3. Battery Health Stats across deployed transmitters
  const batteryStats = useMemo(() => {
    let critical = 0; // < 3.6V
    let low = 0;      // 3.6 - 3.79V
    let healthy = 0;  // >= 3.8V
    let unknown = 0;

    transmitters.forEach(t => {
      const s = (t.derived_status || t.status || '').toLowerCase();
      if (s === 'dead' || s === 'inactive') return;
      if (!t.battery_voltage || t.battery_voltage <= 0) {
        unknown++;
      } else if (t.battery_voltage < 3.6) {
        critical++;
      } else if (t.battery_voltage < 3.8) {
        low++;
      } else {
        healthy++;
      }
    });

    const knownTotal = critical + low + healthy;
    const healthyPct = knownTotal > 0 ? Math.round((healthy / knownTotal) * 100) : 100;
    const lowPct = knownTotal > 0 ? Math.round((low / knownTotal) * 100) : 0;
    const criticalPct = knownTotal > 0 ? Math.max(0, 100 - healthyPct - lowPct) : 0;

    return {
      critical,
      low,
      healthy,
      unknown,
      knownTotal,
      healthyPct,
      lowPct,
      criticalPct
    };
  }, [transmitters]);

  const total7dFixes = useMemo(() => chartData.reduce((sum, d) => sum + d.fixes, 0), [chartData]);

  // Dynamic counts
  const activeBirdsCount = useMemo(() => {
    const activeTx = transmitters.filter(t => {
      const s = t.derived_status || t.status;
      return s === 'Active' || s === 'active';
    });
    const linkedBirds = birds.filter(b => 
      activeTx.some(t => isBirdLinkedToTransmitter(b, t))
    );
    return linkedBirds.length > 0 ? linkedBirds.length : activeTx.filter(t => t.bird_id || (t as any).assigned_bird_ring).length;
  }, [birds, transmitters]);
  const systemAlerts = alerts.filter(a => a.type !== 'ticket_created');
  const activeAlertsCount = systemAlerts.filter(a => a.status === 'active').length;
  const criticalAlertsCount = systemAlerts.filter(a => a.status === 'active' && a.severity === 'critical').length;
  
  // Recent 24h Activity
  const fixesLast24h = useMemo(() => {
    const now = Date.now();
    const dayAgo = now - 24 * 60 * 60 * 1000;
    return positions.filter(p => new Date(p.timestamp).getTime() >= dayAgo).length;
  }, [positions]);

  // Ingestion date/time (the moment when data update occurred, formatted in device system timezone)
  const lastIngestDate = useMemo(() => {
    if (lastIngestTime) {
      return formatDateTime(lastIngestTime, getSystemTimeZone());
    }
    // Fallback: Find the latest (max) position timestamp or transmitter last_fix across system
    let maxTs: number | null = null;
    positions.forEach(p => {
      const t = new Date(p.timestamp).getTime();
      if (!isNaN(t) && (maxTs === null || t > maxTs)) {
        maxTs = t;
      }
    });
    if (!maxTs) {
      transmitters.forEach(tx => {
        if (tx.last_fix) {
          const t = new Date(tx.last_fix).getTime();
          if (!isNaN(t) && (maxTs === null || t > maxTs)) {
            maxTs = t;
          }
        }
      });
    }
    if (!maxTs) return 'No Data';
    return formatDateTime(new Date(maxTs).toISOString(), getSystemTimeZone());
  }, [lastIngestTime, positions, transmitters]);

  // Current calendar month key for static test active filtering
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

  // Transmitters Status Data (Mirroring Live Map current situation)
  const normalizeStatus = (raw?: string): string => {
    if (!raw) return 'Unknown';
    const trimmed = raw.trim().toLowerCase();
    if (trimmed === 'active') return 'Active';
    if (trimmed === 'inactive') return 'Inactive';
    if (trimmed === 'potential mortality' || trimmed === 'potential_mortality') return 'Potential Mortality';
    if (trimmed === 'static test' || trimmed === 'static_test') return 'Static test';
    if (trimmed === 'dead') return 'Dead';
    return raw.charAt(0).toUpperCase() + raw.slice(1);
  };

  const activeLiveTransmitters = useMemo(() => {
    return transmitters.filter(t => {
      const pid = String(t.platform_id || '').trim();
      if (pid === '36130') return false;
      const status = normalizeStatus(t.derived_status || t.status);
      if (status === 'Static test') {
        return hasCurrentMonthFixesMap.get(String(t.platform_id));
      }
      return true;
    });
  }, [transmitters, hasCurrentMonthFixesMap]);

  const allStatuses = useMemo(() => {
    return activeLiveTransmitters.reduce((acc, t) => {
      const s = normalizeStatus(t.derived_status || t.status);
      acc[s] = (acc[s] || 0) + 1;
      return acc;
    }, {} as Record<string, number>);
  }, [activeLiveTransmitters]);
  
  const CHART_COLORS = ['#3b82f6', '#8b5cf6', '#ec4899', '#14b8a6', '#6366f1', '#a855f7', '#d946ef'];
  const transmitterStatusData = useMemo(() => {
    return Object.entries(allStatuses).map(([name, value], i) => {
      let color = CHART_COLORS[i % CHART_COLORS.length];
      if (name.toLowerCase() === 'active') color = '#10b981'; // Green
      else if (name.toLowerCase() === 'static test') color = '#eab308'; // Yellow
      else if (name.toLowerCase() === 'potential mortality') color = '#f97316'; // Orange
      else if (name.toLowerCase() === 'inactive') color = '#0f172a'; // Slate-900 / Near-black
      else if (name.toLowerCase() === 'dead') color = '#dc2626'; // Red
      
      return { name, value, color };
    });
  }, [allStatuses]);
  
  const statusData = useMemo(() => {
    return [
      { name: 'Active', value: activeLiveTransmitters.filter(t => normalizeStatus(t.derived_status || t.status) === 'Active').length, color: '#10b981' },
      { name: 'Static test', value: activeLiveTransmitters.filter(t => normalizeStatus(t.derived_status || t.status) === 'Static test').length, color: '#eab308' },
      { name: 'Potential Mortality', value: activeLiveTransmitters.filter(t => normalizeStatus(t.derived_status || t.status) === 'Potential Mortality').length, color: '#f97316' },
      { name: 'Inactive', value: activeLiveTransmitters.filter(t => normalizeStatus(t.derived_status || t.status) === 'Inactive').length, color: '#0f172a' },
      { name: 'Dead', value: activeLiveTransmitters.filter(t => normalizeStatus(t.derived_status || t.status) === 'Dead').length, color: '#dc2626' }
    ].filter(d => d.value > 0);
  }, [activeLiveTransmitters]);

  // Latest valid coordinates per transmitter for map preview & quick locate
  const latestCoordsByTx = useMemo(() => {
    const map = new Map<string, { lat: number; lon: number; ts: number }>();
    positions.forEach((p: any) => {
      const pid = String(p.transmitter_id || p.platformId || p.platform_id || '').trim();
      if (!pid) return;
      const lat = Number(p.lat ?? p.latitude);
      const lon = Number(p.lon ?? p.longitude);
      if (!isValidCoordinate(lat, lon)) return;
      const ts = new Date(p.timestamp).getTime() || 0;
      const existing = map.get(pid);
      if (!existing || ts >= existing.ts) {
        map.set(pid, { lat, lon, ts });
      }
    });
    transmitters.forEach((t: any) => {
      const pid = String(t.platform_id || '').trim();
      if (!pid || map.has(pid)) return;
      const lat = Number(t.lat ?? t.latitude);
      const lon = Number(t.lon ?? t.longitude);
      if (isValidCoordinate(lat, lon)) {
        map.set(pid, { lat, lon, ts: t.last_fix ? new Date(t.last_fix).getTime() : 0 });
      }
    });
    return map;
  }, [positions, transmitters]);

  const mapPreviewMarkers = useMemo(() => {
    return activeLiveTransmitters
      .map(t => {
        const pid = String(t.platform_id || '').trim();
        const coords = latestCoordsByTx.get(pid);
        if (!coords) return null;
        const st = normalizeStatus(t.derived_status || t.status);
        let color = '#10b981';
        if (st === 'Static test') color = '#eab308';
        else if (st === 'Potential Mortality') color = '#f97316';
        else if (st === 'Inactive') color = '#0f172a';
        else if (st === 'Dead') color = '#dc2626';
        return { pid, status: st, color, lat: coords.lat, lon: coords.lon };
      })
      .filter((x): x is { pid: string; status: string; color: string; lat: number; lon: number } => Boolean(x));
  }, [activeLiveTransmitters, latestCoordsByTx]);

  // Fleet Overview (filtered by selected status pill, top 6 recent)
  const filteredRecentFleet = useMemo(() => {
    return [...activeLiveTransmitters]
      .filter(t => t.last_fix)
      .filter(t => fleetStatusFilter === 'All' || normalizeStatus(t.derived_status || t.status) === fleetStatusFilter)
      .sort((a, b) => new Date(b.last_fix).getTime() - new Date(a.last_fix).getTime())
      .slice(0, 6);
  }, [activeLiveTransmitters, fleetStatusFilter]);

  const sortedDashboardAlerts = useMemo(() => {
    return [...systemAlerts].sort((a, b) => {
      if (a.status === 'active' && b.status !== 'active') return -1;
      if (a.status !== 'active' && b.status === 'active') return 1;
      return new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime();
    });
  }, [systemAlerts]);

  const flyToMapLocation = (lat: number, lon: number, zoom = 11, txIds?: string[]) => {
    setSharedMapCenter([lat, lon]);
    setSharedMapZoom(zoom);
    if (txIds && txIds.length > 0) {
      setSelectedTransmitterIds(txIds);
    }
    setActiveTab('Live Tracking');
  };

  const openTransmitterOnMap = (platformId: string) => {
    const pid = String(platformId || '').trim();
    const coords = latestCoordsByTx.get(pid);
    if (coords) {
      flyToMapLocation(coords.lat, coords.lon, 12, [pid]);
    } else {
      setSelectedTransmitterIds([pid]);
      setActiveTab('Live Tracking');
    }
  };

  const openTransmitterReport = (platformId: string) => {
    setSelectedTransmitterIds([String(platformId)]);
    setActiveTab('Reports');
  };

  const openTransmittersDatabase = () => {
    setDatabaseActiveTab('Transmitters');
    setActiveTab('Database');
  };

  const formatShortAgo = (ts?: string) => {
    if (!ts) return '—';
    const diffSec = Math.max(0, Math.floor((Date.now() - new Date(ts).getTime()) / 1000));
    if (diffSec < 60) return `${diffSec}s ago`;
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
    return `${Math.floor(diffSec / 86400)}d ago`;
  };

  const isMobileScreen = typeof window !== 'undefined' ? window.innerWidth < 768 : false;

  const [isIPad, setIsIPad] = useState(false);
  useEffect(() => {
    if (typeof window !== 'undefined') {
      const checkIPad = () => {
        // Use 640px to capture iPad mini as well
        setIsIPad((window.innerWidth >= 640 && window.innerHeight >= 800) || (window.innerWidth >= 800 && window.innerHeight >= 640));
      };
      checkIPad();
      window.addEventListener('resize', checkIPad);
      return () => window.removeEventListener('resize', checkIPad);
    }
  }, []);

  if (isMobileScreen) {
    return (
      <div className="p-2 sm:p-4 max-w-3xl sm:max-w-4xl lg:max-w-5xl mx-auto space-y-3 animate-fade-in pb-16">
        {/* iOS Transmitters Status Breakdown Card Only */}
        <div className="bg-gradient-to-br from-slate-50 via-white to-slate-50/50 dark:from-slate-800 dark:via-slate-800 dark:to-slate-850 p-5 sm:p-8 rounded-2xl sm:rounded-3xl border border-slate-200/80 dark:border-slate-700 shadow-md sm:shadow-xl relative overflow-hidden flex flex-col justify-between">
          <div className="absolute -top-4 -right-4 sm:-top-6 sm:-right-6 p-6 sm:p-10 opacity-5 pointer-events-none">
            <Radio size={isIPad ? 210 : 140} className="text-brand-600 dark:text-brand-400" />
          </div>

          {/* Card Header */}
          <div className="flex items-center justify-between w-full z-10 mb-2 sm:mb-5">
            <div className="flex items-center gap-2.5 sm:gap-4">
              <div className="p-2 sm:p-3 bg-brand-50 dark:bg-brand-900/30 rounded-xl sm:rounded-2xl border border-brand-100 dark:border-brand-800/50">
                <Radio size={isIPad ? 30 : 20} className="text-brand-600 dark:text-brand-400" />
              </div>
              <div>
                <h3 className="text-base sm:text-2xl font-bold text-gray-900 dark:text-white leading-tight">Transmitters Status</h3>
                <p className="text-xs sm:text-lg text-gray-500 dark:text-gray-400 mt-1 sm:mt-1.5">Real-time health & operational status of deployed PTTs</p>
              </div>
            </div>
            
            <div className="flex items-center gap-1.5 sm:gap-2.5 bg-slate-100 dark:bg-slate-700/80 px-3 sm:px-5 py-1 sm:py-2.5 rounded-full border border-slate-200 dark:border-slate-600 flex-shrink-0">
              <span className="text-xs sm:text-base text-slate-500 dark:text-slate-400 font-medium">Total:</span>
              <strong className="text-slate-900 dark:text-white font-bold text-sm sm:text-xl">{activeLiveTransmitters.length}</strong>
            </div>
          </div>
          
          {/* Main Donut Chart Container */}
          <div className="h-[280px] sm:h-[420px] w-full z-10 my-1 sm:my-3 relative flex items-center justify-center">
             {transmitterStatusData.length > 0 ? (
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie 
                    data={transmitterStatusData} 
                    cx="50%" 
                    cy="50%" 
                    innerRadius={isIPad ? 100 : 65} 
                    outerRadius={isIPad ? 165 : 110} 
                    paddingAngle={3} 
                    dataKey="value" 
                    stroke="#ffffff"
                    strokeWidth={isIPad ? 3 : 2}
                    labelLine={{ stroke: '#9ca3af', strokeWidth: isIPad ? 2 : 1.5 }}
                    label={renderCustomizedLabel}
                    animationDuration={1200}
                  >
                    {transmitterStatusData.map((entry, index) => (
                      <Cell key={`cell-${index}`} fill={entry.color} />
                    ))}
                  </Pie>
                  {/* Center Donut Label */}
                  <text x="50%" y="46%" textAnchor="middle" dominantBaseline="middle" className="fill-gray-900 dark:fill-white font-black text-2xl sm:text-4xl">
                    {activeLiveTransmitters.length}
                  </text>
                  <text x="50%" y="57%" textAnchor="middle" dominantBaseline="middle" className="fill-gray-400 dark:fill-gray-500 font-bold text-[10px] sm:text-[15px] uppercase tracking-wider">
                    Units
                  </text>
                  <RechartsTooltip 
                    contentStyle={{ fontSize: '12px', padding: '6px 12px', borderRadius: '8px', backgroundColor: 'rgba(15, 23, 42, 0.95)', border: '1px solid #334155', color: '#fff', boxShadow: '0 10px 15px -3px rgba(0,0,0,0.3)' }} 
                    itemStyle={{ color: '#fff', fontWeight: 600 }} 
                  />
                </PieChart>
              </ResponsiveContainer>
            ) : null}
          </div>

          {/* Status Breakdown Pills - Adaptable Grid */}
          <div className="z-10 mt-2 sm:mt-6 pt-3 sm:pt-5 border-t border-slate-100 dark:border-slate-700/60 grid grid-cols-2 gap-2 sm:gap-3 w-full">
            {transmitterStatusData.map((st) => (
              <div 
                key={st.name} 
                className="flex items-center justify-between gap-1.5 sm:gap-2 bg-white dark:bg-slate-750 px-3 sm:px-5 py-2 sm:py-3 rounded-xl border border-slate-200/80 dark:border-slate-700 shadow-2xs sm:shadow-sm transition-all w-full min-w-0"
              >
                <div className="flex items-center gap-1.5 sm:gap-2.5 min-w-0">
                  <span className="w-2.5 h-2.5 sm:w-4 sm:h-4 rounded-full flex-shrink-0" style={{ backgroundColor: st.color }} />
                  <span className="text-[11px] sm:text-lg font-semibold text-slate-700 dark:text-slate-300 whitespace-nowrap">{st.name}:</span>
                </div>
                <span className="text-[11px] sm:text-lg font-black px-1.5 sm:px-2.5 py-0.5 sm:py-1 rounded-md bg-slate-100 dark:bg-slate-700 text-slate-900 dark:text-white flex-shrink-0 ml-1">
                  {st.value}
                </span>
              </div>
            ))}
          </div>

          {/* Last Data Update Timestamp Info in the same window */}
          <div className="z-10 mt-4 sm:mt-6 pt-3 sm:pt-5 border-t border-slate-100 dark:border-slate-700/60 flex items-center justify-between text-xs sm:text-lg text-gray-500 dark:text-gray-400">
            <div className="flex items-center gap-1.5 sm:gap-2.5">
              <Activity size={isIPad ? 20 : 14} className="text-brand-600 animate-pulse" />
              <span>Last Data Update:</span>
            </div>
            <span className="font-semibold text-gray-900 dark:text-gray-200 tracking-wide sm:text-xl" style={{ fontFamily: "'Sakkal Majalla', sans-serif" }}>
              {lastIngestDate}
            </span>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div 
      ref={containerRef}
      className={`space-y-6 animate-fade-in pb-8 transition-all duration-300 ${
        isFullscreen ? 'p-6 bg-slate-50 dark:bg-slate-900 overflow-y-auto h-screen w-screen fixed top-0 left-0 z-50' : ''
      }`}
    >
      <div className="flex justify-between items-center flex-wrap gap-4">
        <div>
          <h2 className="text-2xl font-bold text-gray-900 dark:text-white">Global Command Center</h2>
          <p className="text-sm text-gray-500 dark:text-gray-400">Asian Houbara Satellite Tracking Dashboard</p>
        </div>
        <div className="flex items-center gap-3">
          <div className="text-sm text-gray-500 dark:text-gray-400 bg-white dark:bg-slate-800 py-2 px-4 rounded-full border border-gray-200 dark:border-slate-700 shadow-md flex items-center gap-2">
            <Activity size={16} className="text-brand-600 animate-pulse" />
            Last Ingest: <span className="font-semibold text-gray-900 dark:text-gray-200 tracking-wide" style={{ fontFamily: "'Sakkal Majalla', sans-serif" }}>{lastIngestDate}</span>
          </div>

          <button
            onClick={toggleFullscreen}
            className={`py-2 px-4.5 rounded-full border border-gray-200 dark:border-slate-700 shadow-md flex items-center gap-2 text-xs font-bold transition-all ${
              isFullscreen 
                ? 'bg-brand-600 text-white border-brand-600 hover:bg-brand-700' 
                : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700'
            }`}
            title={isFullscreen ? "Exit Fullscreen" : "Fullscreen View"}
          >
            {isFullscreen ? <Minimize size={16} /> : <Maximize size={16} />}
            <span>{isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}</span>
          </button>
        </div>
      </div>

      {/* Top Level KPIs (Enhanced Design 1) */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
        {/* 1. Active Transmitters */}
        <button
          type="button"
          onClick={openTransmittersDatabase}
          className="text-left bg-white dark:bg-slate-800 p-5 rounded-2xl border border-slate-200/80 dark:border-slate-700 shadow-sm hover:shadow-md hover:border-brand-300 dark:hover:border-brand-700 transition-all relative overflow-hidden group flex flex-col justify-between"
        >
          <div className="flex items-center justify-between w-full mb-1">
            <span className="text-xs font-bold text-slate-500 dark:text-slate-400">Active Transmitters</span>
            <span className="text-[11px] font-extrabold px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300 border border-emerald-100 dark:border-emerald-800/40">
              {activeLiveTransmitters.length > 0 ? Math.round(((allStatuses['Active'] || 0) / activeLiveTransmitters.length) * 100) : 0}% Live
            </span>
          </div>
          <div className="flex items-baseline gap-2 my-1">
            <h3 className="text-3xl font-black text-gray-900 dark:text-white leading-none">{allStatuses['Active'] || 0}</h3>
            <span className="text-sm font-semibold text-slate-400 dark:text-slate-500">/ {activeLiveTransmitters.length} units</span>
          </div>
          <div className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 bg-slate-100/80 dark:bg-slate-700/60 w-fit px-2.5 py-1 rounded-lg mt-1">
            {allStatuses['Static test'] || 0} Static Test · {allStatuses['Potential Mortality'] || 0} Mortality
          </div>
        </button>

        {/* 2. Birds Tracked (Preserving Custom Houbara Icon) */}
        <button
          type="button"
          onClick={() => setActiveTab('Live Tracking')}
          className="text-left bg-gradient-to-br from-brand-50 to-white dark:from-slate-800 dark:to-slate-800 p-5 rounded-2xl border border-brand-200/80 dark:border-slate-700 shadow-sm hover:shadow-md hover:border-brand-400 transition-all relative overflow-hidden group flex flex-col justify-between"
        >
          <div className="absolute -top-1 -right-1 p-2 opacity-10 group-hover:opacity-20 transition-opacity pointer-events-none">
            <HoubaraIcon size={82} color="#b79355" />
          </div>
          <div className="relative z-10 flex items-center gap-3.5">
            <div className="w-12 h-12 rounded-xl bg-brand-100/70 dark:bg-brand-900/30 border border-brand-200 dark:border-brand-800/50 flex items-center justify-center flex-shrink-0">
              <HoubaraIcon size={38} color="currentColor" className="text-brand-700 dark:text-brand-400 flex-shrink-0" />
            </div>
            <div>
              <p className="text-xs font-bold text-brand-700 dark:text-brand-400 leading-tight">Birds Tracked</p>
              <h3 className="text-3xl font-black text-gray-900 dark:text-white leading-tight mt-0.5">{activeBirdsCount}</h3>
            </div>
          </div>
          <div className="relative z-10 flex items-center gap-2 text-[11px] font-semibold text-brand-700 dark:text-brand-300 bg-brand-100/60 dark:bg-slate-700 w-fit px-2.5 py-1 rounded-lg mt-2">
            <span>{activeBirdsCount > 0 ? 'Fleet tracking active' : 'No birds registered'}</span>
          </div>
        </button>

        {/* 3. 24h Fixes & Battery Health */}
        <div className="bg-white dark:bg-slate-800 p-5 rounded-2xl border border-slate-200/80 dark:border-slate-700 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between w-full mb-1">
            <span className="text-xs font-bold text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
              <Battery size={14} className="text-emerald-600 dark:text-emerald-400" />
              24h Fixes &amp; Battery Health
            </span>
            <span className="text-[11px] font-extrabold text-emerald-600 dark:text-emerald-400">
              {batteryStats.healthyPct}% ≥3.8V
            </span>
          </div>
          <div className="flex items-baseline gap-1.5 my-1">
            <h3 className="text-3xl font-black text-gray-900 dark:text-white leading-none">{fixesLast24h.toLocaleString()}</h3>
            <span className="text-sm font-semibold text-slate-400 dark:text-slate-500">fixes</span>
          </div>
          <div className="flex items-center gap-2 mt-2">
            <div className="flex-1 h-2 rounded-full bg-slate-100 dark:bg-slate-700 overflow-hidden flex">
              <div className="h-full bg-emerald-500 transition-all" style={{ width: `${batteryStats.healthyPct}%` }} />
              <div className="h-full bg-amber-500 transition-all" style={{ width: `${batteryStats.lowPct}%` }} />
              <div className="h-full bg-red-500 transition-all" style={{ width: `${batteryStats.criticalPct}%` }} />
            </div>
            <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400 whitespace-nowrap">
              {batteryStats.low} Low · {batteryStats.critical} Crit
            </span>
          </div>
        </div>

        {/* 4. Active Alerts */}
        <button
          type="button"
          onClick={() => setActiveTab('Real-Time Alerts')}
          className={`text-left bg-gradient-to-br ${criticalAlertsCount > 0 ? 'from-red-50 border-red-200 hover:border-red-300' : 'from-emerald-50 border-emerald-200 hover:border-emerald-300'} to-white dark:from-slate-800 dark:to-slate-800 p-5 rounded-2xl border dark:border-slate-700 shadow-sm hover:shadow-md transition-all relative overflow-hidden group flex flex-col justify-between`}
        >
          <div className="absolute top-0 right-0 p-3 opacity-10 group-hover:opacity-20 transition-opacity pointer-events-none">
            <ShieldAlert size={76} className={criticalAlertsCount > 0 ? 'text-red-600' : 'text-emerald-600'} />
          </div>
          <div className="relative z-10 flex items-center justify-between w-full">
            <p className={`text-xs font-bold flex items-center gap-1.5 ${criticalAlertsCount > 0 ? 'text-red-700 dark:text-red-400' : 'text-emerald-700 dark:text-emerald-400'}`}>
              <AlertTriangle size={14} /> Active Alerts
            </p>
            {activeAlertsCount > 0 && (
              <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300">
                Action Needed
              </span>
            )}
          </div>
          <h3 className="relative z-10 text-3xl font-black text-gray-900 dark:text-white my-1">{activeAlertsCount}</h3>
          <div className={`relative z-10 flex items-center gap-2 text-[11px] font-semibold w-fit px-2.5 py-1 rounded-lg ${criticalAlertsCount > 0 ? 'text-red-700 bg-red-100/60 dark:bg-slate-700 dark:text-red-300' : 'text-emerald-700 bg-emerald-100/60 dark:bg-slate-700 dark:text-emerald-300'}`}>
            <span>{activeAlertsCount === 0 ? 'System completely healthy' : `${criticalAlertsCount} critical alerts`}</span>
          </div>
        </button>
      </div>

      {/* Main Bento Grid */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        
        {/* Left Column - Map Preview, Status Breakdown, Ingestion Flow, Fix Accuracy */}
        <div className="xl:col-span-2 space-y-6">

          {/* Top Split: Live Regional Map Preview + Transmitters Status Breakdown */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Interactive Regional Map Preview */}
            <div className="bg-white dark:bg-slate-800 p-5 rounded-2xl border border-slate-200/80 dark:border-slate-700 shadow-sm flex flex-col justify-between">
              <div className="flex items-center justify-between mb-3">
                <div>
                  <h3 className="text-base font-bold text-gray-900 dark:text-white leading-tight flex items-center gap-2">
                    <Globe size={16} className="text-brand-600 dark:text-brand-400" />
                    Live Regional Map Preview
                  </h3>
                  <p className="text-xs text-gray-500 dark:text-gray-400">Field camps &amp; active Houbara positions</p>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] font-bold px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300 border border-emerald-200/70 dark:border-emerald-800/40">
                    {FIXED_FIELD_CAMPS.length} Camps
                  </span>
                  <button
                    type="button"
                    onClick={() => setActiveTab('GIS Features')}
                    className="text-[11px] font-bold px-2 py-0.5 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-200 dark:hover:bg-slate-600 transition-colors"
                    title="Open Garmin GPX & GIS Features"
                  >
                    {garminTracks.length} GPX
                  </button>
                </div>
              </div>

              <div className="relative h-[240px] w-full rounded-xl overflow-hidden border border-slate-200 dark:border-slate-700 z-0">
                <MapContainer
                  center={[42.5, 65.5]}
                  zoom={4}
                  zoomControl={false}
                  attributionControl={false}
                  scrollWheelZoom={false}
                  style={{ height: '100%', width: '100%' }}
                >
                  <DashboardMapSync triggerKey={isFullscreen} />
                  <TileLayer url="https://mt1.google.com/vt/lyrs=m&x={x}&y={y}&z={z}" />
                  {FIXED_FIELD_CAMPS.map((camp) => (
                    <CircleMarker
                      key={camp.id}
                      center={[camp.lat, camp.lon]}
                      radius={6}
                      pathOptions={{ color: '#ffffff', weight: 2, fillColor: '#16a34a', fillOpacity: 1 }}
                      eventHandlers={{
                        click: () => flyToMapLocation(camp.lat, camp.lon, 11)
                      }}
                    >
                      <LeafletTooltip direction="top">{camp.nameEn || camp.name}</LeafletTooltip>
                    </CircleMarker>
                  ))}
                  {mapPreviewMarkers.map((m) => (
                    <CircleMarker
                      key={m.pid}
                      center={[m.lat, m.lon]}
                      radius={4.5}
                      pathOptions={{ color: '#ffffff', weight: 1.5, fillColor: m.color, fillOpacity: 0.95 }}
                      eventHandlers={{
                        click: () => openTransmitterOnMap(m.pid)
                      }}
                    >
                      <LeafletTooltip direction="top">{m.pid} · {m.status}</LeafletTooltip>
                    </CircleMarker>
                  ))}
                </MapContainer>

                <button
                  type="button"
                  onClick={() => setActiveTab('Live Tracking')}
                  className="absolute bottom-3 left-3 z-[500] bg-white/95 hover:bg-white dark:bg-slate-900/95 dark:hover:bg-slate-900 text-slate-900 dark:text-white border border-slate-200 dark:border-slate-700 px-3 py-1.5 rounded-xl text-xs font-bold shadow-lg flex items-center gap-1.5 transition-all"
                >
                  <span>Open Full Live Map</span>
                  <ArrowRight size={13} />
                </button>
              </div>
            </div>

            {/* Transmitters Status Breakdown */}
            <div className="bg-gradient-to-br from-slate-50 via-white to-slate-50/50 dark:from-slate-800 dark:via-slate-800 dark:to-slate-850 p-5 rounded-2xl border border-slate-200/80 dark:border-slate-700 shadow-sm relative overflow-hidden flex flex-col justify-between">
              <div className="flex items-center justify-between w-full z-10 mb-1">
                <div className="flex items-center gap-2">
                  <div className="p-1.5 bg-brand-50 dark:bg-brand-900/30 rounded-lg border border-brand-100 dark:border-brand-800/50">
                    <Radio size={17} className="text-brand-600 dark:text-brand-400" />
                  </div>
                  <div>
                    <h3 className="text-base font-bold text-gray-900 dark:text-white leading-tight">Transmitters Status Breakdown</h3>
                    <p className="text-xs text-gray-500 dark:text-gray-400">Click status to filter Fleet table</p>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 bg-slate-100 dark:bg-slate-700/80 px-3 py-1 rounded-full border border-slate-200 dark:border-slate-600">
                  <span className="text-xs text-slate-500 dark:text-slate-400 font-medium">Total:</span>
                  <strong className="text-slate-900 dark:text-white font-bold text-xs">{activeLiveTransmitters.length}</strong>
                </div>
              </div>

              <div className="h-[190px] w-full z-10 relative flex items-center justify-center">
                {transmitterStatusData.length > 0 ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie
                        data={transmitterStatusData}
                        cx="50%"
                        cy="50%"
                        innerRadius={50}
                        outerRadius={78}
                        paddingAngle={3}
                        dataKey="value"
                        stroke="#ffffff"
                        strokeWidth={2}
                        animationDuration={1000}
                      >
                        {transmitterStatusData.map((entry, index) => (
                          <Cell key={`cell-${index}`} fill={entry.color} />
                        ))}
                      </Pie>
                      <text x="50%" y="46%" textAnchor="middle" dominantBaseline="middle" className="fill-gray-900 dark:fill-white font-black text-xl">
                        {activeLiveTransmitters.length}
                      </text>
                      <text x="50%" y="59%" textAnchor="middle" dominantBaseline="middle" className="fill-gray-400 dark:fill-gray-500 font-bold text-[9px] uppercase tracking-wider">
                        Units
                      </text>
                      <RechartsTooltip
                        contentStyle={{ fontSize: '12px', padding: '6px 12px', borderRadius: '8px', backgroundColor: 'rgba(15, 23, 42, 0.95)', border: '1px solid #334155', color: '#fff' }}
                        itemStyle={{ color: '#fff', fontWeight: 600 }}
                      />
                    </PieChart>
                  </ResponsiveContainer>
                ) : null}
              </div>

              <div className="z-10 pt-2 border-t border-slate-100 dark:border-slate-700/60 grid grid-cols-2 sm:grid-cols-3 gap-1.5 w-full">
                {transmitterStatusData.map((st) => {
                  const isActiveFilter = fleetStatusFilter === st.name;
                  return (
                    <button
                      type="button"
                      key={st.name}
                      onClick={() => setFleetStatusFilter(prev => prev === st.name ? 'All' : st.name)}
                      className={`flex items-center justify-between gap-1 px-2.5 py-1.5 rounded-xl border transition-all w-full min-w-0 ${
                        isActiveFilter
                          ? 'bg-brand-50 dark:bg-brand-900/30 border-brand-400 ring-1 ring-brand-400'
                          : 'bg-white dark:bg-slate-750 border-slate-200/80 dark:border-slate-700 hover:border-slate-300'
                      }`}
                    >
                      <div className="flex items-center gap-1.5 min-w-0 truncate">
                        <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ backgroundColor: st.color }} />
                        <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-300 truncate">{st.name}</span>
                      </div>
                      <span className="text-[11px] font-black px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-700 text-slate-900 dark:text-white flex-shrink-0">
                        {st.value}
                      </span>
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={() => setFleetStatusFilter('All')}
                  className={`flex items-center justify-between gap-1 px-2.5 py-1.5 rounded-xl border transition-all w-full min-w-0 ${
                    fleetStatusFilter === 'All'
                      ? 'bg-brand-50 dark:bg-brand-900/30 border-brand-300 text-brand-800 dark:text-brand-200'
                      : 'bg-slate-50 dark:bg-slate-800 border-slate-200/80 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  <span className="text-[11px] font-bold">All</span>
                  <span className="text-[11px] font-black">{activeLiveTransmitters.length}</span>
                </button>
              </div>
            </div>
          </div>

          {/* Advanced Area Chart for Data Volume */}
          <div className="bg-white dark:bg-slate-800 p-6 rounded-2xl border border-gray-100 dark:border-slate-700 shadow-sm relative">
            <div className="flex items-center justify-between mb-4">
              <div>
                <h3 className="text-lg font-bold text-gray-900 dark:text-white">Data Ingestion Flow</h3>
                <p className="text-xs text-gray-500 dark:text-gray-400">Argos message volume processed over the last 7 days</p>
              </div>
              <span className="text-xs font-extrabold px-3 py-1 rounded-full bg-brand-50 text-brand-700 dark:bg-brand-900/30 dark:text-brand-300 border border-brand-200 dark:border-brand-800/50">
                {total7dFixes.toLocaleString()} Total Fixes
              </span>
            </div>
            
            <div className="h-56 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={chartData} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                  <defs>
                    <linearGradient id="colorFixes" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#b79355" stopOpacity={0.4}/>
                      <stop offset="95%" stopColor="#b79355" stopOpacity={0}/>
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e5e7eb" opacity={0.4} />
                  <XAxis dataKey="name" axisLine={false} tickLine={false} tick={{fontSize: 12, fill: '#6b7280', fontWeight: 500}} dy={10} />
                  <YAxis axisLine={false} tickLine={false} tick={{fontSize: 12, fill: '#6b7280', fontWeight: 500}} />
                  <RechartsTooltip 
                    contentStyle={{ backgroundColor: 'rgba(30, 41, 59, 0.95)', borderColor: '#334155', color: '#f8fafc', borderRadius: '12px', backdropFilter: 'blur(4px)', boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.1)' }}
                    itemStyle={{ color: '#f8fafc', fontWeight: 600 }}
                  />
                  <Area type="monotone" dataKey="fixes" name="Total Fixes" stroke="#b79355" strokeWidth={4} fillOpacity={1} fill="url(#colorFixes)" animationDuration={1500} activeDot={{r: 8, strokeWidth: 0, fill: '#b79355'}} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </div>

          {/* Lower Analytical Section (Extended Fix Accuracy Analysis) */}
          <div className="w-full">
            
            {/* Fix Accuracy Card (Supports Normal % & SensorStaticTest.R) */}
            <div className={`bg-white dark:bg-slate-800 p-6 rounded-2xl border border-gray-100 dark:border-slate-700 shadow-sm transition-all w-full ${
              isAccuracyFullscreen 
                ? 'fixed inset-0 z-[9999] m-0 rounded-none p-6 md:p-10 overflow-y-auto w-screen h-screen bg-white dark:bg-slate-900 animate-in fade-in duration-200' 
                : ''
            }`}>
              
              {/* Header & Controls Bar */}
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 mb-6 pb-4 border-b border-gray-100 dark:border-slate-700">
                <div>
                  <div className="flex items-center gap-2">
                    <h3 className="text-lg font-bold text-gray-900 dark:text-white">Fix Accuracy Analysis</h3>
                    <span className={`text-[10px] uppercase font-bold px-2 py-0.5 rounded-full ${accuracyMode === 'normal' ? 'bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300' : 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900/40 dark:text-yellow-300'}`}>
                      {accuracyMode === 'normal' ? 'Percentage Mode' : 'Static Test (SensorStaticTest.R)'}
                    </span>
                    {isAccuracyFullscreen && (
                      <span className="text-[10px] uppercase font-extrabold px-2 py-0.5 rounded-full bg-brand-100 text-brand-700 dark:bg-brand-900/40 dark:text-brand-300">
                        Full Screen Mode
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                    {selectedAccuracyTxIds.length === 0 ? 'All Transmitters' : `${selectedAccuracyTxIds.length} Transmitters Selected`} · {accuracyStartDate} to {accuracyEndDate}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {/* Mode Toggle */}
                  <div className="flex bg-gray-100 dark:bg-slate-700/60 p-1 rounded-xl">
                    <button
                      onClick={() => setAccuracyMode('normal')}
                      className={`px-3 py-1.5 text-xs font-bold rounded-lg transition-colors flex items-center gap-1.5 ${accuracyMode === 'normal' ? 'bg-white dark:bg-slate-800 text-brand-600 dark:text-brand-300 shadow-sm' : 'text-gray-600 dark:text-gray-400 hover:text-gray-900'}`}
                    >
                      <Percent size={13} />
                      Normal Fixes
                    </button>
                    <button
                      onClick={() => setAccuracyMode('static_test')}
                      className={`px-3 py-1.5 text-xs font-bold rounded-lg transition-colors flex items-center gap-1.5 ${accuracyMode === 'static_test' ? 'bg-yellow-400 text-slate-900 shadow-sm font-extrabold' : 'text-gray-600 dark:text-gray-400 hover:text-gray-900'}`}
                    >
                      <SlidersHorizontal size={13} />
                      Static Test Only
                    </button>
                  </div>

                  {/* Transmitter Selection Trigger Button */}
                  <button
                    onClick={() => setIsTxModalOpen(true)}
                    className="px-3 py-1.5 text-xs font-bold rounded-xl border border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-900 hover:bg-gray-100 dark:hover:bg-slate-800 text-gray-700 dark:text-gray-300 flex items-center gap-1.5 transition-colors shadow-sm"
                  >
                    <Filter size={13} className="text-brand-600 dark:text-brand-400" />
                    {selectedAccuracyTxIds.length === 0 ? 'All Transmitters' : `${selectedAccuracyTxIds.length} Selected`}
                    <ChevronDown size={13} className="text-gray-400" />
                  </button>

                  {/* Date Range Selector */}
                  <div className="flex items-center gap-1 bg-gray-50 dark:bg-slate-900 border border-gray-200 dark:border-slate-700 rounded-xl p-1 text-xs">
                    <button
                      onClick={() => handleDatePresetChange('last_7_days')}
                      className={`px-2.5 py-1 rounded-lg font-semibold transition-colors ${accuracyDatePreset === 'last_7_days' ? 'bg-brand-600 text-white shadow-sm' : 'text-gray-600 dark:text-gray-400 hover:text-gray-900'}`}
                    >
                      7D
                    </button>
                    <button
                      onClick={() => handleDatePresetChange('last_30_days')}
                      className={`px-2.5 py-1 rounded-lg font-semibold transition-colors ${accuracyDatePreset === 'last_30_days' ? 'bg-brand-600 text-white shadow-sm' : 'text-gray-600 dark:text-gray-400 hover:text-gray-900'}`}
                    >
                      30D
                    </button>
                    <button
                      onClick={() => setAccuracyDatePreset('custom')}
                      className={`px-2.5 py-1 rounded-lg font-semibold transition-colors ${accuracyDatePreset === 'custom' ? 'bg-brand-600 text-white shadow-sm' : 'text-gray-600 dark:text-gray-400 hover:text-gray-900'}`}
                    >
                      Custom
                    </button>
                  </div>

                  {accuracyDatePreset === 'custom' && (
                    <div className="flex items-center gap-1 text-xs">
                      <input
                        type="date"
                        value={accuracyStartDate}
                        onChange={(e) => setAccuracyStartDate(e.target.value)}
                        className="px-2 py-1 bg-gray-50 dark:bg-slate-900 border border-gray-200 dark:border-slate-700 rounded-lg text-gray-700 dark:text-gray-300 text-xs"
                      />
                      <span className="text-gray-400">-</span>
                      <input
                        type="date"
                        value={accuracyEndDate}
                        onChange={(e) => setAccuracyEndDate(e.target.value)}
                        className="px-2 py-1 bg-gray-50 dark:bg-slate-900 border border-gray-200 dark:border-slate-700 rounded-lg text-gray-700 dark:text-gray-300 text-xs"
                      />
                    </div>
                  )}

                  {/* Full Screen View Toggle Button */}
                  <button
                    onClick={() => setIsAccuracyFullscreen(!isAccuracyFullscreen)}
                    title={isAccuracyFullscreen ? "Exit Full Screen (Esc)" : "Full Screen View"}
                    className="p-2 rounded-xl border border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-900 hover:bg-brand-50 hover:border-brand-300 dark:hover:bg-slate-800 text-gray-700 dark:text-gray-300 hover:text-brand-600 dark:hover:text-brand-400 flex items-center justify-center transition-all shadow-sm"
                  >
                    {isAccuracyFullscreen ? <Minimize size={15} /> : <Maximize size={15} />}
                  </button>
                </div>
              </div>

              {/* Normal Mode Presentation */}
              {accuracyMode === 'normal' && (
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-center">
                  <div className={`w-full lg:col-span-1 transition-all ${isAccuracyFullscreen ? 'h-[440px]' : 'h-64'}`}>
                    <ResponsiveContainer width="100%" height="100%">
                      <RadarChart cx="50%" cy="50%" outerRadius="75%" data={normalAccuracyData}>
                        <PolarGrid stroke="#e5e7eb" />
                        <PolarAngleAxis dataKey="lc" tick={{ fill: '#6b7280', fontSize: 11, fontWeight: 700 }} />
                        <Radar name="Accuracy (%)" dataKey="percentage" stroke="#3b82f6" strokeWidth={2.5} fill="#3b82f6" fillOpacity={0.4} animationDuration={1200} />
                        <RechartsTooltip 
                          formatter={(val: any, name: any, item: any) => [`${val}% (${item.payload.count} fixes)`, 'Accuracy']}
                          contentStyle={{ backgroundColor: 'rgba(30, 41, 59, 0.95)', borderColor: '#334155', borderRadius: '8px' }}
                          itemStyle={{ color: '#3b82f6', fontWeight: 600 }}
                        />
                      </RadarChart>
                    </ResponsiveContainer>
                  </div>

                  {/* Percentage Pill Breakdown (Expanded Full Width Grid) */}
                  <div className="lg:col-span-2 grid grid-cols-2 sm:grid-cols-4 gap-3">
                    {normalAccuracyData.map(item => (
                      <div key={item.lc} className="bg-gray-50 dark:bg-slate-900/60 p-3.5 rounded-xl border border-gray-100 dark:border-slate-700/50 shadow-sm flex flex-col justify-between">
                        <div className="text-xs text-gray-500 dark:text-gray-400 font-semibold truncate">{item.label}</div>
                        <div className="text-xl font-extrabold text-gray-900 dark:text-white my-1">{item.percentage}%</div>
                        <div className="text-[11px] text-brand-600 dark:text-brand-400 font-mono font-medium">{item.count} fixes</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Static Test Mode Presentation (SensorStaticTest.R) */}
              {accuracyMode === 'static_test' && (
                <div className="space-y-6">
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                    {/* Spatial Accuracy Bins Chart */}
                    <div className="md:col-span-1 bg-yellow-50/50 dark:bg-yellow-950/20 p-4 rounded-xl border border-yellow-200 dark:border-yellow-900/40">
                      <h4 className="text-xs font-bold text-yellow-900 dark:text-yellow-300 uppercase tracking-wider mb-2 flex items-center gap-1.5">
                        <SlidersHorizontal size={14} /> Spatial Accuracy Bins
                      </h4>
                      <p className="text-[11px] text-gray-500 dark:text-gray-400 mb-3">Excludes 2 initial days + 1 final day</p>
                      
                      <div className={`w-full transition-all ${isAccuracyFullscreen ? 'h-[360px]' : 'h-44'}`}>
                        <ResponsiveContainer width="100%" height="100%">
                          <BarChart data={staticTestAnalysis.aggregateSpatial} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                            <CartesianGrid strokeDasharray="3 3" vertical={false} opacity={0.3} />
                            <XAxis dataKey="bin" tick={{ fontSize: 10, fill: '#854d0e', fontWeight: 600 }} />
                            <YAxis tick={{ fontSize: 10, fill: '#6b7280' }} unit="%" />
                            <RechartsTooltip
                              formatter={(val: any) => [`${val}%`, 'Spatial Accuracy']}
                              contentStyle={{ backgroundColor: 'rgba(30, 41, 59, 0.95)', borderColor: '#eab308', borderRadius: '8px' }}
                              itemStyle={{ color: '#eab308', fontWeight: 600 }}
                            />
                            <Bar dataKey="percentage" radius={[4, 4, 0, 0]} fill="#eab308" animationDuration={1000} />
                          </BarChart>
                        </ResponsiveContainer>
                      </div>
                    </div>

                    {/* SensorStaticTest.R Telemetry Sessions Table */}
                    <div className="md:col-span-2 overflow-x-auto">
                      <div className="flex items-center justify-between mb-2">
                        <h4 className="text-xs font-bold text-gray-900 dark:text-white uppercase tracking-wider flex items-center gap-1.5">
                          <FileText size={14} className="text-yellow-600" /> Test Sessions Summary (SensorStaticTest.R)
                        </h4>
                        <span className="text-xs text-gray-500">{staticTestAnalysis.results.length} Sessions Analyzed</span>
                      </div>

                      {staticTestAnalysis.results.length > 0 ? (
                        <table className="w-full text-xs text-left border-collapse">
                          <thead>
                            <tr className="bg-gray-50 dark:bg-slate-900 border-b border-gray-200 dark:border-slate-700 text-gray-500 dark:text-gray-400 uppercase text-[10px] font-bold">
                              <th className="px-3 py-2">Transmitter</th>
                              <th className="px-3 py-2">Model</th>
                              <th className="px-3 py-2 text-center">Effect. Duration</th>
                              <th className="px-3 py-2 text-center">Barycentre (Lat, Lon)</th>
                              <th className="px-3 py-2 text-center">GPS Fixes (nPos)</th>
                              <th className="px-3 py-2 text-center">Mean/Day</th>
                              <th className="px-3 py-2 text-center">P0_10 (&le;10m)</th>
                              <th className="px-3 py-2 text-center">P0_20 (&le;20m)</th>
                              <th className="px-3 py-2 text-center">P20_50</th>
                              <th className="px-3 py-2 text-center">Psupp50 (&gt;50m)</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-gray-100 dark:divide-slate-700">
                            {staticTestAnalysis.results.map((r, idx) => (
                              <tr key={`${r.transmitterId}-${idx}`} className="hover:bg-yellow-50/40 dark:hover:bg-slate-700/50 transition-colors">
                                <td className="px-3 py-2.5 font-bold text-gray-900 dark:text-white">{r.transmitterId}</td>
                                <td className="px-3 py-2.5 text-gray-500">{r.model || 'SolarPTT'}</td>
                                <td className="px-3 py-2.5 text-center font-medium">{r.effectiveDurationDays} d</td>
                                <td className="px-3 py-2.5 text-center font-mono text-[11px]">{r.mLat.toFixed(3)}, {r.mLon.toFixed(3)}</td>
                                <td className="px-3 py-2.5 text-center font-bold text-brand-600 dark:text-brand-400">{r.nPos}</td>
                                <td className="px-3 py-2.5 text-center font-medium">{r.meanPosDay}</td>
                                <td className="px-3 py-2.5 text-center font-semibold text-emerald-600">{r.p0_10}%</td>
                                <td className="px-3 py-2.5 text-center font-semibold text-emerald-600">{r.p0_20}%</td>
                                <td className="px-3 py-2.5 text-center font-medium text-amber-600">{r.p20_50}%</td>
                                <td className="px-3 py-2.5 text-center font-bold text-red-500">{r.psupp50}%</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      ) : (
                        <div className="p-8 text-center bg-gray-50 dark:bg-slate-900 rounded-xl border border-gray-100 dark:border-slate-700 text-gray-400 text-xs">
                          No active Static Test sessions found in the selected date window.
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}

            </div>
          </div>
        </div>

        {/* Right Column - Control & Triage Side Panels */}
        <div className="space-y-6">
          
          {/* Live Alert Command Feed (Inline Triage & Map Locate) */}
          <div className="bg-white dark:bg-slate-800 p-5 rounded-2xl border border-slate-200/80 dark:border-slate-700 shadow-sm flex flex-col max-h-[380px]">
            <div className="flex justify-between items-center mb-3 gap-2">
              <div>
                <h3 className="text-base font-bold text-gray-900 dark:text-white flex items-center gap-2">
                  Live Alert Command Feed
                </h3>
                <p className="text-xs text-gray-500 dark:text-gray-400">Monitoring anomalies · inline triage</p>
              </div>
              <div className="flex items-center gap-1.5 flex-shrink-0">
                {activeAlertsCount > 0 && (
                  <button
                    type="button"
                    onClick={() => resolveAllAlerts()}
                    className="text-[11px] font-bold text-emerald-700 hover:text-emerald-800 bg-emerald-50 hover:bg-emerald-100 dark:text-emerald-300 dark:bg-emerald-900/30 dark:hover:bg-emerald-900/50 px-2.5 py-1.5 rounded-lg transition-colors"
                    title="Resolve all active alerts"
                  >
                    Resolve All
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setActiveTab('Real-Time Alerts')}
                  className="text-xs font-bold text-brand-700 hover:text-brand-800 bg-brand-50 hover:bg-brand-100 px-3 py-1.5 rounded-lg transition-colors dark:text-brand-300 dark:bg-brand-900/20 dark:hover:bg-brand-900/40"
                >
                  View All
                </button>
              </div>
            </div>

            <div className="space-y-2.5 flex-1 overflow-y-auto pr-1 custom-scrollbar">
              {sortedDashboardAlerts.length > 0 ? sortedDashboardAlerts.slice(0, 8).map((alert) => {
                const isActiveAlert = alert.status === 'active';
                return (
                  <div
                    key={alert.id}
                    className={`flex items-center justify-between gap-2.5 p-3 rounded-xl border transition-all ${
                      isActiveAlert
                        ? 'bg-slate-50/90 dark:bg-slate-700/50 border-slate-200/80 dark:border-slate-600/60 hover:bg-white dark:hover:bg-slate-700 hover:shadow-sm'
                        : 'bg-slate-50/40 dark:bg-slate-800/40 border-slate-100 dark:border-slate-700/40 opacity-60'
                    }`}
                  >
                    <div className="flex items-start gap-2.5 min-w-0 flex-1">
                      <div className={`w-2.5 h-2.5 mt-1.5 rounded-full flex-shrink-0 ${
                        alert.severity === 'critical' ? 'bg-red-500' : alert.severity === 'warning' ? 'bg-amber-500' : 'bg-blue-400'
                      }`} />
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-bold text-gray-900 dark:text-gray-100 leading-snug line-clamp-2">{alert.message}</p>
                        <div className="flex items-center gap-2 mt-1">
                          <span className="text-[11px] font-bold text-brand-700 dark:text-brand-400 bg-brand-100/60 dark:bg-brand-900/30 px-1.5 py-0.5 rounded">
                            {alert.transmitter_id}
                          </span>
                          <span className="text-[10px] text-gray-400 dark:text-gray-400 font-medium">
                            {formatDateTime(alert.timestamp, timeZone).split(' ')[1] || formatShortAgo(alert.timestamp)}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 flex-shrink-0">
                      <button
                        type="button"
                        onClick={() => openTransmitterOnMap(alert.transmitter_id)}
                        className="px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-[11px] font-bold flex items-center gap-1 transition-colors"
                        title="Locate PTT on Live Map"
                      >
                        <MapPin size={12} className="text-brand-600 dark:text-brand-400" />
                        <span>Map</span>
                      </button>
                      {isActiveAlert && (
                        <button
                          type="button"
                          onClick={() => resolveAlert(alert.id)}
                          className="p-1.5 rounded-lg border border-emerald-200 dark:border-emerald-800/50 bg-emerald-50 hover:bg-emerald-100 dark:bg-emerald-900/30 dark:hover:bg-emerald-900/50 text-emerald-700 dark:text-emerald-300 transition-colors"
                          title="Resolve alert"
                        >
                          <Check size={13} />
                        </button>
                      )}
                    </div>
                  </div>
                );
              }) : (
                <div className="py-10 flex flex-col items-center justify-center text-gray-400 space-y-2">
                  <div className="w-12 h-12 rounded-full bg-gray-50 dark:bg-slate-700/50 flex items-center justify-center">
                    <ShieldAlert size={24} className="text-gray-300 dark:text-gray-500" />
                  </div>
                  <span className="text-sm font-semibold">No anomalies detected</span>
                </div>
              )}
            </div>
          </div>

          {/* Field Camps Quick-Jump */}
          <div className="bg-white dark:bg-slate-800 p-5 rounded-2xl border border-slate-200/80 dark:border-slate-700 shadow-sm">
            <div className="mb-3">
              <h3 className="text-base font-bold text-gray-900 dark:text-white leading-tight">Field Camps Quick-Jump</h3>
              <p className="text-xs text-gray-500 dark:text-gray-400">Fly directly to camp sector on Live Map</p>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              {FIXED_FIELD_CAMPS.map((camp) => (
                <button
                  type="button"
                  key={camp.id}
                  onClick={() => flyToMapLocation(camp.lat, camp.lon, 11)}
                  className="flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl bg-slate-50 hover:bg-emerald-50 dark:bg-slate-700/50 dark:hover:bg-emerald-900/20 border border-slate-200/80 hover:border-emerald-300 dark:border-slate-600/60 transition-all text-left group"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <Tent size={14} className="text-emerald-600 dark:text-emerald-400 flex-shrink-0" />
                    <span className="text-xs font-bold text-slate-800 dark:text-slate-200 truncate">
                      {camp.nameEn ? camp.nameEn.replace(' Camp', '') : camp.name}
                    </span>
                  </div>
                  <ArrowRight size={13} className="text-emerald-600 dark:text-emerald-400 opacity-70 group-hover:translate-x-0.5 transition-transform flex-shrink-0" />
                </button>
              ))}
            </div>
          </div>

          {/* Recent Fleet & Quick Control */}
          <div className="bg-white dark:bg-slate-800 p-5 rounded-2xl border border-slate-200/80 dark:border-slate-700 shadow-sm flex flex-col">
            <div className="flex items-center justify-between mb-3 gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-base font-bold text-gray-900 dark:text-white leading-tight">Recent Fleet &amp; Quick Control</h3>
                  {fleetStatusFilter !== 'All' && (
                    <button
                      type="button"
                      onClick={() => setFleetStatusFilter('All')}
                      className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-brand-100 text-brand-800 dark:bg-brand-900/40 dark:text-brand-300 flex items-center gap-1"
                    >
                      {fleetStatusFilter} <X size={10} />
                    </button>
                  )}
                </div>
                <p className="text-xs text-gray-500 dark:text-gray-400">Latest telemetry fixes · jump to map or report</p>
              </div>
              <button
                type="button"
                onClick={openTransmittersDatabase}
                className="text-xs font-bold text-slate-600 hover:text-brand-700 dark:text-slate-300 dark:hover:text-brand-300 whitespace-nowrap flex items-center gap-1 transition-colors"
              >
                All PTTs <ArrowRight size={12} />
              </button>
            </div>

            <div className="overflow-x-auto">
              {filteredRecentFleet.length > 0 ? (
                <table className="w-full text-xs text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-700 text-[10px] uppercase text-slate-400 font-bold">
                      <th className="py-2 pr-2">PTT ID</th>
                      <th className="py-2 px-2">Status</th>
                      <th className="py-2 px-2">Batt</th>
                      <th className="py-2 px-2">Last Fix</th>
                      <th className="py-2 pl-2 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-700/60">
                    {filteredRecentFleet.map((tx) => {
                      const st = normalizeStatus(tx.derived_status || tx.status);
                      let badgeCls = 'bg-slate-100 text-slate-700 dark:bg-slate-700 dark:text-slate-200';
                      if (st === 'Active') badgeCls = 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300';
                      else if (st === 'Static test') badgeCls = 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900/40 dark:text-yellow-300';
                      else if (st === 'Potential Mortality') badgeCls = 'bg-orange-100 text-orange-800 dark:bg-orange-900/40 dark:text-orange-300';
                      else if (st === 'Dead') badgeCls = 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300';
                      else if (st === 'Inactive') badgeCls = 'bg-slate-900 text-white dark:bg-slate-600';

                      const volt = tx.battery_voltage;
                      const battClass = volt && volt < 3.6
                        ? 'text-red-600 dark:text-red-400 font-bold'
                        : volt && volt < 3.8
                          ? 'text-amber-600 dark:text-amber-400 font-semibold'
                          : 'text-slate-700 dark:text-slate-300 font-semibold';

                      return (
                        <tr key={tx.id || tx.platform_id} className="hover:bg-slate-50/80 dark:hover:bg-slate-700/40 transition-colors">
                          <td className="py-2.5 pr-2 font-extrabold text-gray-900 dark:text-white">{tx.platform_id}</td>
                          <td className="py-2.5 px-2">
                            <span className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-bold whitespace-nowrap ${badgeCls}`}>
                              {st === 'Potential Mortality' ? 'Mortality' : st}
                            </span>
                          </td>
                          <td className={`py-2.5 px-2 whitespace-nowrap ${battClass}`}>
                            {volt ? formatBattery(volt) : '--'}
                          </td>
                          <td className="py-2.5 px-2 text-slate-500 dark:text-slate-400 whitespace-nowrap">
                            {formatShortAgo(tx.last_fix)}
                          </td>
                          <td className="py-2.5 pl-2 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => openTransmitterOnMap(String(tx.platform_id))}
                                className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-800 hover:bg-brand-50 hover:border-brand-300 text-brand-600 dark:text-brand-400 transition-colors"
                                title="Locate on Live Map"
                              >
                                <MapPin size={12} />
                              </button>
                              <button
                                type="button"
                                onClick={() => openTransmitterReport(String(tx.platform_id))}
                                className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 transition-colors"
                                title="Open Report for PTT"
                              >
                                <FileText size={12} />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              ) : (
                <div className="py-6 text-center text-xs text-slate-400">
                  No transmitters match the selected filter.
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Transmitter Selection Modal */}
      {isTxModalOpen && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-[10000] flex items-center justify-center p-4 animate-in fade-in">
          <div className="bg-white dark:bg-slate-800 rounded-2xl shadow-2xl max-w-lg w-full p-6 border border-gray-100 dark:border-slate-700 max-h-[85vh] flex flex-col">
            <div className="flex items-center justify-between pb-4 border-b border-gray-100 dark:border-slate-700">
              <div>
                <h3 className="font-bold text-lg text-gray-900 dark:text-white">Select Transmitters</h3>
                <p className="text-xs text-gray-500 dark:text-gray-400">Filter accuracy metrics by individual or bulk transmitters</p>
              </div>
              <button
                onClick={() => setIsTxModalOpen(false)}
                className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 transition-colors p-1"
              >
                <X size={18} />
              </button>
            </div>

            <div className="py-4 space-y-3 flex-1 overflow-hidden flex flex-col">
              {/* Search Input */}
              <div className="relative">
                <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                <input
                  type="text"
                  placeholder="Search Transmitter ID or Bird..."
                  value={txSearchQuery}
                  onChange={(e) => setTxSearchQuery(e.target.value)}
                  className="w-full pl-9 pr-4 py-2 bg-gray-50 dark:bg-slate-900 border border-gray-200 dark:border-slate-700 rounded-xl text-sm outline-none focus:ring-2 focus:ring-brand-500 text-gray-800 dark:text-gray-200"
                />
              </div>

              {/* Action Buttons */}
              <div className="flex gap-2 text-xs">
                <button
                  onClick={selectAllFilteredTx}
                  className="flex-1 py-1.5 font-bold text-brand-700 dark:text-brand-300 bg-brand-50 dark:bg-brand-900/30 hover:bg-brand-100 rounded-lg transition-colors"
                >
                  Select All ({filteredModalTransmitters.length})
                </button>
                <button
                  onClick={clearTxSelection}
                  className="flex-1 py-1.5 font-bold text-gray-600 dark:text-gray-300 bg-gray-100 dark:bg-slate-700 hover:bg-gray-200 rounded-lg transition-colors"
                >
                  Clear Selection
                </button>
              </div>

              {/* Transmitter Checkbox List */}
              <div className="flex-1 overflow-y-auto pr-1 space-y-1 custom-scrollbar">
                {filteredModalTransmitters.map((t) => {
                  const bird = findBirdForTransmitter(birds, t.bird_id);
                  const isSelected = selectedAccuracyTxIds.includes(String(t.platform_id));
                  const status = t.derived_status || t.status;

                  let badgeColor = 'bg-slate-900 text-white';
                  if (status === 'Active' || status === 'active') badgeColor = 'bg-green-100 text-green-700';
                  if (status === 'Potential Mortality') badgeColor = 'bg-amber-100 text-amber-800';
                  if (status === 'Static test') badgeColor = 'bg-yellow-100 text-yellow-800';
                  if (status === 'Dead' || status === 'dead') badgeColor = 'bg-red-600 text-white';

                  return (
                    <div
                      key={t.id}
                      onClick={() => toggleTxSelection(String(t.platform_id))}
                      className={`p-3 rounded-xl border flex items-center justify-between cursor-pointer transition-colors ${
                        isSelected
                          ? 'border-brand-500 bg-brand-50/50 dark:bg-brand-900/20'
                          : 'border-gray-100 dark:border-slate-700/60 hover:bg-gray-50 dark:hover:bg-slate-700/50'
                      }`}
                    >
                      <div className="flex items-center gap-3">
                        <div
                          className={`w-4 h-4 rounded border flex items-center justify-center transition-colors ${
                            isSelected ? 'bg-brand-600 border-brand-600 text-white' : 'border-gray-300 dark:border-slate-600 bg-white dark:bg-slate-900'
                          }`}
                        >
                          {isSelected && <Check size={12} />}
                        </div>
                        <div>
                          <div className="text-sm font-bold text-gray-900 dark:text-white">{t.platform_id}</div>
                          <div className="text-xs text-gray-500 dark:text-gray-400">
                            {bird ? `Bird: ${bird.ring_id}` : 'Unassigned'} · {t.model}
                          </div>
                        </div>
                      </div>
                      <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${badgeColor}`}>
                        {status}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="pt-4 border-t border-gray-100 dark:border-slate-700 flex justify-between items-center">
              <span className="text-xs text-gray-500 dark:text-gray-400">
                {selectedAccuracyTxIds.length === 0 ? 'All Transmitters Active' : `${selectedAccuracyTxIds.length} Transmitters Selected`}
              </span>
              <button
                onClick={() => setIsTxModalOpen(false)}
                className="px-5 py-2 text-xs font-bold text-white bg-brand-600 hover:bg-brand-700 rounded-xl shadow-sm transition-colors"
              >
                Apply Selection
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};