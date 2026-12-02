
import React, { useEffect, useRef, useState, useCallback } from 'react';
import { onAuthStateChanged, signOut } from 'firebase/auth';
import { auth, db } from './firebase';
import { getDoc, doc, onSnapshot } from 'firebase/firestore';
import { trackedGetDoc } from './src/perf/firestoreTracked';
import { bootInteractive } from './src/perf/bootTrace';
import { countCollections } from './src/perf/bootQueries';
import { useIdleTimeout } from './hooks/useIdleTimeout';
import { logUserActivity } from './services/activityLogger';
import { Login } from './views/Login';
import { Sidebar } from './components/Sidebar';
import { useAppStore } from './store/appStore';
import { Role } from './types';
import { mark, bootReport } from './src/diagnostics/bootProfiler';
import { IOSBottomNav } from './components/IOSBottomNav';
import { Bell, Search, UserCircle, Menu, LogOut, Radio, X, AlertTriangle, CheckCircle, Info, Tent } from 'lucide-react';
import { HoubaraIcon } from './components/HoubaraIcon';
import { FIXED_FIELD_CAMPS } from './constants';
import { ToastContainer } from './src/components/ToastContainer';

if (typeof window !== 'undefined') {
  (window as any).__countDocs = () => countCollections(db, [
    'transmitters', 'birds', 'positions', 'argos_positions', 'argos_data',
    'alerts', 'users', 'system_health', 'static_test_periods', 'status_history',
    'user_activity_logs', 'qgis_layers', 'ingest_runs'
  ]);
}


// Lazy-loaded heavy views for fast initial load
const Dashboard = React.lazy(() => import('./views/Dashboard').then(m => ({ default: m.Dashboard })));
const LiveTracking = React.lazy(() => import('./views/LiveTracking').then(m => ({ default: m.LiveTracking })));
const GeofenceAlerts = React.lazy(() => import('./views/GeofenceAlerts').then(m => ({ default: m.GeofenceAlerts })));
const AIPredictions = React.lazy(() => import('./views/AIPredictions').then(m => ({ default: m.AIPredictions })));
const Database = React.lazy(() => import('./views/Database').then(m => ({ default: m.Database })));
const Monitoring = React.lazy(() => import('./views/Monitoring').then(m => ({ default: m.Monitoring })));
const Reports = React.lazy(() => import('./views/Reports').then(m => ({ default: m.Reports })));
const Alerts = React.lazy(() => import('./views/Alerts').then(m => ({ default: m.Alerts })));
const UserManagement = React.lazy(() => import('./views/UserManagement').then(m => ({ default: m.UserManagement })));
const GISFeatures = React.lazy(() => import('./views/GISFeatures').then(m => ({ default: m.GISFeatures })));
const QGISConnect = React.lazy(() => import('./views/QGISConnect').then(m => ({ default: m.QGISConnect })));
const Settings = React.lazy(() => import('./views/Settings').then(m => ({ default: m.Settings })));
const HelpSupport = React.lazy(() => import('./views/HelpSupport').then(m => ({ default: m.HelpSupport })));
const GeoSpatialAnalysis = React.lazy(() => import('./views/GeoSpatialAnalysis').then(m => ({ default: m.GeoSpatialAnalysis })));
const DataUpload = React.lazy(() => import('./views/DataUpload').then(m => ({ default: m.DataUpload })));
const AiAssistantWidget = React.lazy(() => import('./src/components/ai/AiAssistantWidget').then(m => ({ default: m.AiAssistantWidget })));

const ViewLoader = () => (
  <div className="flex-1 flex flex-col items-center justify-center min-h-[50vh] text-gray-400 dark:text-gray-500">
    <div className="w-8 h-8 border-2 border-brand-500 border-t-transparent rounded-full animate-spin mb-3" />
    <span className="text-xs font-semibold tracking-wide uppercase text-gray-500 dark:text-gray-400">Loading module...</span>
  </div>
);

// Placeholder components for other views
const PlaceholderView = ({ title }: { title: string }) => (
  <div className="flex flex-col items-center justify-center h-96 text-gray-400 dark:text-gray-500">
    <h2 className="text-2xl font-bold text-gray-300 dark:text-gray-600 mb-2">{title}</h2>
    <p>This module is under construction.</p>
  </div>
);

// ─── Global Search Bar ────────────────────────────────────────────────────────
const GlobalSearch = ({ onNavigate }: { onNavigate: (tab: string) => void }) => {
  const { transmitters, birds, alerts } = useAppStore();
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  const q = query.toLowerCase().trim();

  const matchedTransmitters = q
    ? transmitters.filter(t =>
        t.platform_id?.toLowerCase().includes(q) ||
        t.model?.toLowerCase().includes(q) ||
        t.status?.toLowerCase().includes(q)
      ).slice(0, 4)
    : [];

  const matchedBirds = q
    ? birds.filter(b =>
        b.ring_id?.toLowerCase().includes(q) ||
        b.species?.toLowerCase().includes(q) ||
        b.sex?.toLowerCase().includes(q)
      ).slice(0, 4)
    : [];

  const matchedAlerts = q
    ? alerts.filter(a =>
        a.message?.toLowerCase().includes(q) ||
        a.transmitter_id?.toLowerCase().includes(q) ||
        a.type?.toLowerCase().includes(q)
      ).slice(0, 4)
    : [];

  const matchedCamps = q
    ? FIXED_FIELD_CAMPS.filter(c =>
        c.name.toLowerCase().includes(q) ||
        (c.nameEn && c.nameEn.toLowerCase().includes(q)) ||
        q.includes('مخيم') ||
        (c.id === 'almaty_camp' && (q.includes('ألماتي') || q.includes('الماتي') || q.includes('almaty'))) ||
        (c.id === 'zhezkazgan_camp' && (q.includes('جيزقازغان') || q.includes('zhezkazgan') || q.includes('جيز'))) ||
        (c.id === 'el_bnoud_camp' && (q.includes('البنود') || q.includes('بنود') || q.includes('bnoud') || q.includes('el bnoud'))) ||
        (c.id === 'uzbekistan_camp' && (q.includes('أوزبكستان') || q.includes('اوزبكستان') || q.includes('أوزباكستان') || q.includes('اوزباكستان') || q.includes('uzbekistan') || q.includes('uzbek')))
      )
    : [];

  const hasResults = matchedTransmitters.length > 0 || matchedBirds.length > 0 || matchedAlerts.length > 0 || matchedCamps.length > 0;

  const handleSelect = (tab: string) => {
    setQuery('');
    setOpen(false);
    onNavigate(tab);
  };

  const handleSelectCamp = (camp: typeof FIXED_FIELD_CAMPS[0]) => {
    setQuery('');
    setOpen(false);
    useAppStore.getState().setSharedMapCenter([camp.lat, camp.lon]);
    useAppStore.getState().setSharedMapZoom(11);
    onNavigate('Live Tracking');
  };

  return (
    <div ref={ref} className="relative hidden md:flex items-center flex-1 max-w-md">
      <div className="relative w-full">
        <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" />
        <input
          type="text"
          value={query}
          onChange={e => { setQuery(e.target.value); setOpen(true); }}
          onFocus={() => setOpen(true)}
          placeholder="Search birds, transmitters, or alerts..."
          className="w-full pl-9 pr-9 py-2 bg-gray-100 dark:bg-slate-700 border border-transparent focus:border-brand-400 focus:ring-2 focus:ring-brand-200 dark:focus:ring-brand-900 rounded-lg text-sm outline-none text-gray-700 dark:text-gray-200 placeholder-gray-400 transition-all"
        />
        {query && (
          <button onClick={() => { setQuery(''); setOpen(false); }} className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600">
            <X size={14} />
          </button>
        )}
      </div>

      {/* Results Dropdown */}
      {open && q && (
        <div className="absolute top-full left-0 right-0 mt-2 bg-white dark:bg-slate-800 rounded-xl border border-gray-200 dark:border-slate-700 shadow-2xl z-[200] overflow-hidden max-h-96 overflow-y-auto">
          {!hasResults && (
            <div className="px-4 py-8 text-center text-sm text-gray-400">No results for "{query}"</div>
          )}

          {matchedTransmitters.length > 0 && (
            <div>
              <div className="px-4 py-2 text-[10px] font-bold text-gray-400 uppercase tracking-wider border-b border-gray-100 dark:border-slate-700 bg-gray-50 dark:bg-slate-900/50">Transmitters</div>
              {matchedTransmitters.map(t => (
                <button key={t.id} onClick={() => handleSelect('Database')} className="w-full flex items-center gap-3 px-4 py-3 hover:bg-brand-50 dark:hover:bg-brand-900/20 transition-colors text-left group">
                  <div className="w-8 h-8 bg-blue-100 dark:bg-blue-900/30 rounded-lg flex items-center justify-center flex-shrink-0">
                    <Radio size={14} className="text-blue-600 dark:text-blue-400" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-bold text-gray-900 dark:text-white truncate">{t.platform_id}</p>
                    <p className="text-xs text-gray-400 truncate">{t.model} · <span className={`font-medium ${t.status === 'active' ? 'text-green-500' : 'text-red-400'}`}>{t.status}</span></p>
                  </div>
                </button>
              ))}
            </div>
          )}

          {matchedBirds.length > 0 && (
            <div>
              <div className="px-4 py-2 text-[10px] font-bold text-gray-400 uppercase tracking-wider border-b border-gray-100 dark:border-slate-700 bg-gray-50 dark:bg-slate-900/50">Birds</div>
              {matchedBirds.map(b => (
                <button key={b.id} onClick={() => handleSelect('Live Tracking')} className="w-full flex items-center gap-3 px-4 py-3 hover:bg-brand-50 dark:hover:bg-brand-900/20 transition-colors text-left">
                  <div className="w-8 h-8 bg-brand-50 dark:bg-brand-900/30 rounded-lg flex items-center justify-center flex-shrink-0">
                    <HoubaraIcon size={18} />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-bold text-gray-900 dark:text-white truncate">{b.ring_id}</p>
                    <p className="text-xs text-gray-400 truncate">{b.species} · {b.sex === 'M' ? 'Male' : 'Female'}</p>
                  </div>
                </button>
              ))}
            </div>
          )}

          {matchedAlerts.length > 0 && (
            <div>
              <div className="px-4 py-2 text-[10px] font-bold text-gray-400 uppercase tracking-wider border-b border-gray-100 dark:border-slate-700 bg-gray-50 dark:bg-slate-900/50">Alerts</div>
              {matchedAlerts.map(a => (
                <button key={a.id} onClick={() => handleSelect('Real-Time Alerts')} className="w-full flex items-center gap-3 px-4 py-3 hover:bg-brand-50 dark:hover:bg-brand-900/20 transition-colors text-left">
                  <div className={`w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0 ${a.severity === 'critical' ? 'bg-red-100 dark:bg-red-900/30' : a.severity === 'warning' ? 'bg-amber-100 dark:bg-amber-900/30' : 'bg-blue-100 dark:bg-blue-900/30'}`}>
                    <AlertTriangle size={14} className={a.severity === 'critical' ? 'text-red-600' : a.severity === 'warning' ? 'text-amber-600' : 'text-blue-600'} />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-gray-900 dark:text-white truncate">{a.message}</p>
                    <p className="text-xs text-gray-400 truncate">{a.transmitter_id} · {a.type.replace(/_/g, ' ')}</p>
                  </div>
                </button>
              ))}
            </div>
          )}

          {matchedCamps.length > 0 && (
            <div>
              <div className="px-4 py-2 text-[10px] font-bold text-gray-400 uppercase tracking-wider border-b border-gray-100 dark:border-slate-700 bg-gray-50 dark:bg-slate-900/50">Field Camps (مخيمات الميدان)</div>
              {matchedCamps.map(c => (
                <button key={c.id} onClick={() => handleSelectCamp(c)} className="w-full flex items-center gap-3 px-4 py-3 hover:bg-emerald-50 dark:hover:bg-emerald-900/20 transition-colors text-left group">
                  <div className="w-8 h-8 bg-emerald-100 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-400 rounded-lg flex items-center justify-center flex-shrink-0">
                    <Tent size={16} />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-bold text-gray-900 dark:text-white truncate">{c.name}</p>
                    <p className="text-xs text-gray-400 truncate">{c.nameEn} · {c.lat.toFixed(5)}, {c.lon.toFixed(5)} ({c.country})</p>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

// ─── Notification Bell Panel ──────────────────────────────────────────────────
const NotificationPanel = ({ onNavigate }: { onNavigate: (tab: string) => void }) => {
  const { alerts, resolveAlert, currentUserRole } = useAppStore();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  const activeAlerts = alerts.filter(a => {
    if (a.status !== 'active') return false;
    if (a.type === 'ticket_created' && !['Administrator', 'Researcher', 'Data Analyst', 'Data Entry'].includes(currentUserRole)) {
      return false;
    }
    return true;
  });
  
  const recent = [...activeAlerts].sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()).slice(0, 8);

  const severityIcon = (sev: string) => {
    if (sev === 'critical') return <AlertTriangle size={14} className="text-red-500" />;
    if (sev === 'warning') return <AlertTriangle size={14} className="text-amber-500" />;
    return <Info size={14} className="text-blue-500" />;
  };

  const severityBg = (sev: string) => {
    if (sev === 'critical') return 'bg-red-50 dark:bg-red-900/20 border-red-100 dark:border-red-800/30';
    if (sev === 'warning') return 'bg-amber-50 dark:bg-amber-900/20 border-amber-100 dark:border-amber-800/30';
    return 'bg-blue-50 dark:bg-blue-900/20 border-blue-100 dark:border-blue-800/30';
  };

  const formatTime = (ts: string) => {
    const diff = (Date.now() - new Date(ts).getTime()) / 1000;
    if (diff < 60) return `${Math.floor(diff)}s ago`;
    if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
    return new Date(ts).toLocaleDateString();
  };

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen(!open)}
        className="relative p-2 text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-slate-700 rounded-full transition-colors"
      >
        <Bell size={20} />
        {activeAlerts.length > 0 && (
          <span className="absolute top-1 right-1 min-w-[16px] h-4 px-1 bg-red-500 rounded-full border-2 border-white dark:border-slate-800 flex items-center justify-center text-[9px] font-bold text-white leading-none">
            {activeAlerts.length > 9 ? '9+' : activeAlerts.length}
          </span>
        )}
      </button>

      {open && (
        <div className="absolute right-0 top-full mt-2 w-80 bg-white dark:bg-slate-800 rounded-xl border border-gray-200 dark:border-slate-700 shadow-2xl z-[200] overflow-hidden">
          {/* Header */}
          <div className="px-4 py-3 border-b border-gray-100 dark:border-slate-700 flex items-center justify-between">
            <div>
              <h3 className="text-sm font-bold text-gray-900 dark:text-white">Notifications</h3>
              <p className="text-xs text-gray-400">{activeAlerts.length} active alert{activeAlerts.length !== 1 ? 's' : ''}</p>
            </div>
            <button
              onClick={() => { setOpen(false); onNavigate('Real-Time Alerts'); }}
              className="text-xs text-brand-600 dark:text-brand-400 hover:underline font-medium"
            >
              View all
            </button>
          </div>

          {/* Alert list */}
          <div className="max-h-72 overflow-y-auto divide-y divide-gray-50 dark:divide-slate-700">
            {recent.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-10 text-gray-400">
                <CheckCircle size={28} className="mb-2 text-green-400" />
                <p className="text-sm">All clear! No recent alerts.</p>
              </div>
            ) : (
              recent.map(alert => (
                <div key={alert.id} className={`flex items-start gap-3 px-4 py-3 ${alert.status === 'active' ? '' : 'opacity-50'}`}>
                  <div className={`w-7 h-7 rounded-lg flex items-center justify-center flex-shrink-0 mt-0.5 border ${severityBg(alert.severity)}`}>
                    {severityIcon(alert.severity)}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-semibold text-gray-900 dark:text-white leading-tight truncate">{alert.message}</p>
                    <p className="text-[10px] text-gray-400 mt-0.5">{alert.transmitter_id} · {formatTime(alert.timestamp)}</p>
                  </div>
                  {alert.status === 'active' && (
                    <button
                      onClick={() => resolveAlert(alert.id)}
                      className="flex-shrink-0 text-gray-400 hover:text-green-600 dark:hover:text-green-400 transition-colors"
                      title="Resolve alert"
                    >
                      <CheckCircle size={14} />
                    </button>
                  )}
                </div>
              ))
            )}
          </div>

          {/* Footer */}
          <div className="px-4 py-3 border-t border-gray-100 dark:border-slate-700 bg-gray-50 dark:bg-slate-900/40">
            <button
              onClick={() => { setOpen(false); onNavigate('Real-Time Alerts'); }}
              className="w-full py-1.5 text-xs font-semibold text-brand-600 dark:text-brand-400 hover:bg-brand-50 dark:hover:bg-brand-900/20 rounded-lg transition-colors"
            >
              Manage All Alerts →
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

// ─── App ──────────────────────────────────────────────────────────────────────
const App = () => {
  const { activeTab, darkMode, sidebarOpen, toggleSidebar, currentUser, setCurrentUser, authLoading, setAuthLoading, initializeFromFirestore, subscribeToLivePositions, setActiveTab, currentUserRole, currentUserPermissions, currentUserAppAccess, currentUserIosDataUpload, setCurrentUserProfile } = useAppStore();
  const liveUnsubRef = useRef<(() => void) | null>(null);
  const firestoreInitialized = useRef(false);

  const canUploadData = 
    currentUserRole === 'Manager' || 
    currentUserIosDataUpload === true ||
    (currentUserAppAccess && currentUserAppAccess.includes('ios_data_upload'));

  const canUseAiAssistant =
    currentUserRole === 'Manager' ||
    (Array.isArray(currentUserAppAccess) && currentUserAppAccess.includes('ai_assistant'));

  // Define auto-logout behavior on idle
  const handleIdle = useCallback(() => {
    if (currentUser) {
      logUserActivity(currentUser.uid, currentUser.email || '', 'AUTO_LOGOUT_IDLE', 'Logged out due to 30 mins of inactivity');
      signOut(auth).catch(console.error);
    }
  }, [currentUser]);

  useIdleTimeout({ onIdle: handleIdle, idleTimeMs: 30 * 60 * 1000 }); // 30 minutes

  // --- Tracking: Page Views & Time Spent ---
  const tabEnteredAt = useRef(Date.now());
  const prevTab = useRef(activeTab);

  useEffect(() => {
    if (currentUser && prevTab.current !== activeTab) {
      const timeSpentSeconds = Math.round((Date.now() - tabEnteredAt.current) / 1000);
      
      // Log time spent on the previous page
      logUserActivity(currentUser.uid, currentUser.email || '', 'TIME_SPENT_ON_PAGE', `Spent ${timeSpentSeconds}s on ${prevTab.current}`);
      
      // Log page view for the new page
      logUserActivity(currentUser.uid, currentUser.email || '', 'PAGE_VIEW', `Viewed ${activeTab}`);

      tabEnteredAt.current = Date.now();
      prevTab.current = activeTab;
    }
  }, [activeTab, currentUser]);

  // --- Tracking: Meaningful Clicks ---
  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      if (!currentUser) return;
      const target = e.target as HTMLElement;
      // Find closest button or link
      const clickable = target.closest('button, a');
      if (clickable) {
        const text = clickable.textContent?.trim().slice(0, 50) || clickable.getAttribute('aria-label') || clickable.getAttribute('title') || 'Icon/Element';
        if (text) {
          const type = clickable.tagName.toLowerCase();
          logUserActivity(currentUser.uid, currentUser.email || '', 'USER_CLICK', `Clicked ${type} "${text}"`);
        }
      }
    };

    document.addEventListener('click', handleClick);
    return () => document.removeEventListener('click', handleClick);
  }, [currentUser]);
  const [accessError, setAccessError] = useState<string | null>(null);

  // Step 3 Watchdog: check system/syncHealth and display banner if lag > 15 minutes
  const [syncHealthWarning, setSyncHealthWarning] = useState<string | null>(null);

  useEffect(() => {
    if (!currentUser) return;
    const unsub = onSnapshot(doc(db, 'system', 'syncHealth'), (snap) => {
      if (snap.exists()) {
        const data = snap.data();
        const lastSuccess = data.lastSuccessAt || data.updatedAt;
        const lastSuccessMs = lastSuccess ? (lastSuccess.toMillis ? lastSuccess.toMillis() : new Date(lastSuccess).getTime()) : NaN;
        if (!isNaN(lastSuccessMs)) {
          const lagMinutes = Math.round((Date.now() - lastSuccessMs) / 60000);
          if (lagMinutes > 15) {
            setSyncHealthWarning(`Argos auto-sync delayed: last successful sync was ${lagMinutes} min ago.`);
          } else {
            setSyncHealthWarning(null);
          }
        }
      }
    }, (err) => {
      console.warn('Sync health monitor:', err);
    });

    return () => unsub();
  }, [currentUser]);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      if (user && !firestoreInitialized.current) {
        mark('auth:ready');
        try {
          // Parallelize user profile verification and store initialization (1 RTT)
          const [userDoc] = await Promise.all([
            trackedGetDoc('user profile (users)', doc(db, 'users', user.uid)),
            initializeFromFirestore()
          ]);

          if (userDoc.exists()) {
             const userData = userDoc.data();
             const appAccess = userData.appAccess || ['web', 'ios'];
             
             if (Array.isArray(appAccess) && appAccess.length > 0 && !appAccess.includes('web') && !appAccess.includes('ios')) {
                setAccessError("account not activated");
                await signOut(auth);
                setAuthLoading(false);
                return;
             }

             // Set RBAC profile
             const rawRole = userData.role || 'Viewer';
             const roleMap: Record<string, Role> = {
               'manager': 'Manager',
               'admin': 'Administrator',
               'administrator': 'Administrator',
               'researcher': 'Researcher',
               'field_operator': 'Field Coordinator',
               'field_coordinator': 'Field Coordinator',
               'data_entry': 'Data Entry',
               'viewer': 'Viewer'
             };
             const role: Role = roleMap[String(rawRole).toLowerCase()] || (rawRole as Role);

             let permissions: string[] = [];
             if (Array.isArray(userData.permissions)) {
               permissions = [...userData.permissions];
             } else if (userData.permissions && typeof userData.permissions === 'object') {
               permissions = Object.keys(userData.permissions).filter(k => userData.permissions[k]);
             } else {
               permissions = ['View Data'];
             }

             // Normalize Manage Users <-> User Management aliases
             if (permissions.includes('Manage Users') && !permissions.includes('User Management')) {
               permissions.push('User Management');
             } else if (permissions.includes('User Management') && !permissions.includes('Manage Users')) {
               permissions.push('Manage Users');
             }

             const iosDataUpload = userData.iosDataUpload === true || appAccess.includes('ios_data_upload');
             const iosPttVisibility = userData.iosPttVisibility || 'all';
             const iosVisiblePtts = Array.isArray(userData.iosVisiblePtts) ? userData.iosVisiblePtts : [];
             setCurrentUserProfile(role, permissions, appAccess, iosDataUpload, iosPttVisibility, iosVisiblePtts);
          } else {
             if (user.email === 'admin@houbaratracker.com') {
               setCurrentUserProfile('Administrator', ['View Data', 'Upload Data', 'Manage Database', 'Manage Users', 'User Management'], ['web', 'ios', 'ios_data_upload'], true, 'all', []);
             }
          }
          mark('role:ready');
        } catch (err) {
          console.error("Failed to verify user access", err);
        }

        setAccessError(null);
        setCurrentUser(user);
        firestoreInitialized.current = true;
        // Log Session Start when user successfully authenticates
        logUserActivity(user.uid, user.email || '', 'SESSION_START', 'User logged in');
        
        liveUnsubRef.current = subscribeToLivePositions();
        mark('data:first');
        setAuthLoading(false);
        setShowAppIntro(false);
        mark('shell:visible');
        mark('ui:interactive');
        bootReport();
      } else if (user) {
        // If already initialized, just set user
        mark('auth:ready');
        setCurrentUser(user);
        setAuthLoading(false);
        setShowAppIntro(false);
        mark('ui:interactive');
        bootReport();
      }

      if (!user) {
        setCurrentUser(null);
        setAuthLoading(false);
        setShowAppIntro(false);
        firestoreInitialized.current = false;
        if (liveUnsubRef.current) {
          liveUnsubRef.current();
          liveUnsubRef.current = null;
        }
      }
    });
    return () => {
      unsubscribe();
      if (liveUnsubRef.current) liveUnsubRef.current();
    };
  }, []);

  const handleLogout = async () => {
    try {
      if (currentUser) {
        await logUserActivity(currentUser.uid, currentUser.email || '', 'SESSION_END', 'User logged out manually');
      }
      await signOut(auth);
    } catch (error) {
      console.error("Logout error:", error);
    }
  };

  const handleNavigate = useCallback((tab: string) => {
    setActiveTab(tab);
  }, [setActiveTab]);

  const searchParams = new URLSearchParams(window.location.search);
  const isStandalone = searchParams.get('standalone') === 'true';
  const isMobileScreen = typeof window !== 'undefined' ? window.innerWidth < 768 : false;
  const urlTab = searchParams.get('tab');
  const currentView = (isStandalone && urlTab) ? urlTab : activeTab;

  const [showAppIntro, setShowAppIntro] = useState(false);

  useEffect(() => {
    if (!authLoading) {
      bootInteractive();
    }
  }, [authLoading]);


  if (authLoading && !showAppIntro) {
    return (
      <div className="h-screen w-screen flex items-center justify-center bg-slate-900">
        <div className="animate-spin rounded-full h-12 w-12 border-t-2 border-b-2 border-brand-500"></div>
      </div>
    );
  }

  if (!currentUser) {
    return (
      <>
        {showAppIntro && (
          <div className="fixed inset-0 z-[99999] flex flex-col items-center justify-center bg-slate-950 text-white pointer-events-none transition-all duration-700">
            <style>{`
              @keyframes logoIntroZoom {
                0% { transform: scale(2.2); opacity: 0; filter: blur(8px); }
                20% { transform: scale(1.1); opacity: 1; filter: blur(0px); }
                75% { transform: scale(1.0); opacity: 1; filter: blur(0px); }
                100% { transform: scale(0.3); opacity: 0; filter: blur(10px); }
              }
            `}</style>
            <div className="animate-[logoIntroZoom_3.6s_cubic-bezier(0.16,1,0.3,1)_forwards] flex flex-col items-center justify-center p-6 text-center">
              <img 
                src="/ministry-logo-pure-white.png" 
                alt="Ministry Logo" 
                className="w-80 max-w-[88vw] h-auto object-contain drop-shadow-[0_12px_35px_rgba(0,0,0,0.9)] mb-6" 
              />
              <div className="mt-3 flex items-center gap-2">
                <div className="w-2 h-2 rounded-full bg-brand-500 animate-ping" />
                <span className="text-xs text-brand-400 font-semibold tracking-wider uppercase">Loading Application...</span>
              </div>
            </div>
          </div>
        )}
        <Login externalError={accessError} />
        <ToastContainer />
      </>
    );
  }

  const renderContent = () => {
    let content: React.ReactNode;
    switch (currentView) {
      case 'Dashboard': content = <Dashboard />; break;
      case 'Real-Time Alerts': content = <Alerts />; break;
      case 'Live Tracking': content = <LiveTracking />; break;
      case 'AI Predictions': content = <AIPredictions />; break;
      case 'Database': content = <Database />; break;
      case 'Data Upload':
      case 'CLS Sync':
        if (!canUploadData) {
          content = <Dashboard />;
        } else {
          content = <DataUpload />;
        }
        break;
      case 'Monitoring': content = <Monitoring />; break;
      case 'Reports': content = <Reports />; break;
      case 'Geo Spatial Analysis': content = <GeoSpatialAnalysis />; break;
      case 'Alerts': content = <Alerts />; break;
      case 'Geofence Alerts': content = <GeofenceAlerts />; break;
      case 'User Management': {
        const canAccessUM = currentUserRole === 'Manager' || 
          currentUserPermissions.includes('User Management') || 
          currentUserPermissions.includes('Manage Users');
        content = canAccessUM ? <UserManagement /> : <Dashboard />;
        break;
      }
      case 'GIS Features': content = <GISFeatures />; break;
      case 'QGIS Connect': content = <QGISConnect />; break;
      case 'Settings': content = <Settings />; break;
      case 'Help & Support': content = <HelpSupport />; break;
      default: content = <PlaceholderView title={currentView} />; break;
    }
    return (
      <React.Suspense fallback={<ViewLoader />}>
        {content}
      </React.Suspense>
    );
  };

  if (isStandalone) {
     return (
        <div className={`${darkMode ? 'dark' : ''} h-screen w-screen bg-gray-50 dark:bg-slate-900 overflow-hidden flex flex-col relative`}>
             {/* Intro Splash Animation with Logo */}
             {showAppIntro && (
               <div className="fixed inset-0 z-[99999] flex flex-col items-center justify-center bg-slate-950 text-white pointer-events-none transition-all duration-700">
                 <style>{`
                   @keyframes logoIntroZoom {
                     0% {
                       transform: scale(2.2);
                       opacity: 0;
                       filter: blur(8px);
                     }
                     20% {
                       transform: scale(1.1);
                       opacity: 1;
                       filter: blur(0px);
                     }
                     75% {
                       transform: scale(1.0);
                       opacity: 1;
                       filter: blur(0px);
                     }
                     100% {
                       transform: scale(0.3);
                       opacity: 0;
                       filter: blur(10px);
                     }
                   }
                 `}</style>
                 <div className="animate-[logoIntroZoom_3.6s_cubic-bezier(0.16,1,0.3,1)_forwards] flex flex-col items-center justify-center p-6 text-center">
                   <img 
                     src="/ministry-logo-pure-white.png" 
                     alt="Ministry Logo" 
                     className="w-80 max-w-[88vw] h-auto object-contain drop-shadow-[0_12px_35px_rgba(0,0,0,0.9)] mb-6" 
                   />
                   <div className="mt-3 flex items-center gap-2">
                     <div className="w-2 h-2 rounded-full bg-brand-500 animate-ping" />
                     <span className="text-xs text-brand-400 font-semibold tracking-wider uppercase">Loading Application...</span>
                   </div>
                 </div>
               </div>
             )}
             <main className="flex-1 overflow-y-auto p-4 md:p-6">
                {renderContent()}
             </main>
        </div>
     );
  }

  return (
    <div className={`${darkMode ? 'dark' : ''} h-full`}>
      {/* Intro Splash Animation with Logo for Web & iOS App */}
      {showAppIntro && (
        <div className="fixed inset-0 z-[99999] flex flex-col items-center justify-center bg-slate-950 text-white pointer-events-none transition-all duration-700">
          <style>{`
            @keyframes logoIntroZoom {
              0% {
                transform: scale(2.2);
                opacity: 0;
                filter: blur(8px);
              }
              20% {
                transform: scale(1.1);
                opacity: 1;
                filter: blur(0px);
              }
              75% {
                transform: scale(1.0);
                opacity: 1;
                filter: blur(0px);
              }
              100% {
                transform: scale(0.3);
                opacity: 0;
                filter: blur(10px);
              }
            }
          `}</style>
          <div className="animate-[logoIntroZoom_3.6s_cubic-bezier(0.16,1,0.3,1)_forwards] flex flex-col items-center justify-center p-6 text-center">
            <img 
              src="/ministry-logo-pure-white.png" 
              alt="Ministry Logo" 
              className="w-80 max-w-[88vw] h-auto object-contain drop-shadow-[0_12px_35px_rgba(0,0,0,0.9)] mb-6" 
            />

            <div className="mt-3 flex items-center gap-2">
              <div className="w-2 h-2 rounded-full bg-brand-500 animate-ping" />
              <span className="text-xs text-brand-400 font-semibold tracking-wider uppercase">Loading Application...</span>
            </div>
          </div>
        </div>
      )}

      <div className="flex h-[100dvh] bg-gray-50 dark:bg-slate-900 font-sans text-slate-900 dark:text-gray-100 transition-colors duration-300 pt-[env(safe-area-inset-top,0px)]">

        {!isMobileScreen && sidebarOpen && (
          <div
            className="fixed inset-0 z-[990] bg-black/50 backdrop-blur-sm lg:hidden"
            onClick={toggleSidebar}
          />
        )}

        {!isMobileScreen && (
          <div className={`
              fixed inset-y-0 left-0 z-[1000] w-64 bg-white dark:bg-slate-900 transition-transform duration-300 shadow-2xl lg:shadow-none lg:static lg:transform-none lg:transition-[width] lg:overflow-hidden
              ${sidebarOpen ? 'translate-x-0 lg:w-64' : '-translate-x-full lg:w-0'}
          `}>
             <Sidebar />
          </div>
        )}

        <div className="flex-1 flex flex-col overflow-hidden w-full relative">
          {/* Step 3 Watchdog Banner */}
          {syncHealthWarning && (
            <div className="bg-red-600 text-white text-xs px-4 py-2 flex items-center justify-between font-semibold z-[1100] shadow-md shrink-0">
              <div className="flex items-center gap-2">
                <AlertTriangle size={15} className="shrink-0 animate-pulse text-amber-300" />
                <span>{syncHealthWarning}</span>
              </div>
              <button 
                onClick={() => setSyncHealthWarning(null)} 
                className="text-white/80 hover:text-white p-0.5 rounded"
                title="Dismiss"
              >
                <X size={14} />
              </button>
            </div>
          )}

          {/* Top Header (Web Mode Only) */}
          {!isMobileScreen && (
            <header className="h-16 bg-white dark:bg-slate-800 border-b border-gray-200 dark:border-slate-700 flex items-center justify-between px-4 md:px-6 shadow-sm z-[900] relative transition-colors duration-300 flex-shrink-0">
              <div className="flex items-center gap-4 flex-1">
                <button
                  onClick={toggleSidebar}
                  onTouchEnd={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      toggleSidebar();
                  }}
                  className="p-2 text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-slate-700 rounded-lg transition-colors focus:outline-none focus:ring-2 focus:ring-brand-500"
                  aria-label="Toggle Sidebar"
                  style={{ minWidth: 44, minHeight: 44, touchAction: 'manipulation', WebkitTapHighlightColor: 'transparent' }}
                >
                  <Menu size={20} />
                </button>

                {/* Functional Global Search */}
                <GlobalSearch onNavigate={handleNavigate} />
              </div>

              <div className="flex items-center gap-2 md:gap-4">
                {/* Mobile Search Button */}
                <button className="md:hidden p-2 text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-slate-700 rounded-full">
                  <Search size={20} />
                </button>

                {/* Functional Notification Bell */}
                <NotificationPanel onNavigate={handleNavigate} />

                <div className="flex items-center gap-3 pl-2 md:pl-4 border-l border-gray-200 dark:border-slate-700">
                  <div className="text-right hidden md:block">
                    <p className="text-sm font-semibold text-gray-900 dark:text-gray-100">
                      {currentUser?.email?.toLowerCase().includes('apple') ? 'Apple' : (currentUser?.displayName || currentUser?.email?.split('@')[0] || 'User')}
                    </p>
                    {!currentUser?.email?.toLowerCase().includes('apple') && (
                      <p className="text-xs text-gray-500 dark:text-gray-400">{currentUser?.email || ''}</p>
                    )}
                  </div>
                  <div className="w-8 h-8 md:w-10 md:h-10 bg-brand-50 dark:bg-slate-700 rounded-full flex items-center justify-center text-brand-600 dark:text-brand-400 border border-brand-100 dark:border-slate-600">
                    <UserCircle size={20} className="md:w-6 md:h-6" />
                  </div>
                  <button
                    onClick={handleLogout}
                    title="Log out"
                    className="p-2 ml-1 text-red-500 hover:bg-red-50 dark:hover:bg-red-400/10 rounded-lg transition-colors flex items-center gap-2"
                  >
                    <LogOut size={20} />
                    <span className="hidden md:inline text-sm font-medium">Logout</span>
                  </button>
                </div>
              </div>
            </header>
          )}

          {/* Standalone Integrated Exit / Logout Button (iOS Mode Only - Top Right) */}
          {isMobileScreen && (
            <button
              onClick={handleLogout}
              onTouchEnd={(e) => {
                e.preventDefault();
                e.stopPropagation();
                handleLogout();
              }}
              className="absolute top-3 right-3 z-[600] p-2.5 bg-white/95 dark:bg-slate-800/95 backdrop-blur-md rounded-xl shadow-lg border border-gray-200 dark:border-slate-700 text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20 active:scale-95 transition-all flex items-center justify-center"
              title="Log out"
              aria-label="Log out"
              style={{ minWidth: 40, minHeight: 40, touchAction: 'manipulation' }}
            >
              <LogOut size={18} />
            </button>
          )}

          {/* Main Content Area */}
          <main className={`flex-1 overflow-hidden relative bg-gray-50/50 dark:bg-slate-900/50 flex flex-col ${isMobileScreen ? 'pb-16' : ''}`}>
            <div className="flex-1 overflow-y-auto p-4 md:p-6 w-full mx-auto flex flex-col h-full">
               {renderContent()}
            </div>
          </main>

          {/* Render iOS Bottom Tab Bar when in iOS mode or mobile device */}
          {isMobileScreen && <IOSBottomNav activeTab={activeTab} onSelectTab={handleNavigate} />}
        </div>
      </div>
      <ToastContainer />
      {canUseAiAssistant && (
        <React.Suspense fallback={null}>
          <AiAssistantWidget />
        </React.Suspense>
      )}
    </div>
  );
};

export default App;
