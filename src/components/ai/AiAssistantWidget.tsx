import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import {
  Bot,
  Calendar,
  Check,
  CheckCircle2,
  Download,
  Eye,
  EyeOff,
  FileSpreadsheet,
  FileText,
  KeyRound,
  Loader2,
  MapPin,
  Maximize2,
  Minimize2,
  Paperclip,
  Plus,
  Radio,
  Route,
  Send,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { useAppStore } from '../../../store/appStore';
import { FIXED_FIELD_CAMPS } from '../../../constants';
import {
  getHistoricalPositions,
  hydrateGarminTrackChunks,
} from '../../../services/firestoreService';
import { GarminTrack, parseGpxFile } from '../../../utils/gpxParser';
import {
  findBirdForTransmitter,
  normalizePttId,
} from '../../../utils/formatting';
import {
  AI_PROVIDERS,
  AiAppAction,
  AiModelSettings,
  AiProviderId,
  analyzeBirdTrackMetrics,
  analyzeGarminTrackMetrics,
  BirdTrackAnalysis,
  buildFleetSummary,
  enhanceWithAiProvider,
  findNearestFieldCamp,
  FleetSummaryMetrics,
  formatBirdAnalysisMarkdown,
  formatFleetSummaryMarkdown,
  formatGpxAnalysisMarkdown,
  GarminTrackAnalysis,
  parseAiIntent,
} from '../../services/aiAssistantEngine';
import {
  activateSavedKey,
  loadAiVaultFromCloudAndIdb,
  loadAiVaultSync,
  maskApiKey,
  mergeAiSettings,
  persistAiVaultEverywhere,
  removeSavedKey,
  StoredAiSettings,
  upsertSavedKey,
} from '../../services/aiKeyVault';
import {
  exportBirdTrackExcel,
  exportBirdTrackPdf,
  exportFleetReportExcel,
  exportFleetReportPdf,
  exportGpxAnalysisExcel,
  exportGpxAnalysisPdf,
} from '../../services/aiReportExporter';

import { CoverPage } from '../../../components/reports/CoverPage';
import { ReportBookPage } from '../../types/multiReport';
import {
  QGIS_ZONE_PRESETS,
  QgisZonePreset,
  buildQgisPdfWithCover,
} from '../../services/qgisPdfAssembler';
import type { QgisZoneSpec } from '../../services/aiAssistantEngine';

const LazyCustomMapProductionReport = React.lazy(() =>
  import('../../../components/reports/CustomMapProductionReport').then((m) => ({
    default: m.CustomMapProductionReport,
  }))
);

type QuickToolTab = 'bird' | 'gpx' | 'report';

interface ChatMetricBadge {
  label: string;
  value: string;
}

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  timestamp: string;
  metrics?: ChatMetricBadge[];
  birdAnalysis?: BirdTrackAnalysis;
  gpxAnalysis?: GarminTrackAnalysis;
  rawUploadedTrack?: GarminTrack;
  fleetSummary?: FleetSummaryMetrics;
  mapFocus?: { lat: number; lon: number; zoom?: number; txId?: string };
  qgisPdfResult?: {
    pttId: string;
    fileName: string;
    blobUrl: string;
    sizeKb: number;
    zoneLabel?: string;
    includedIds?: string[];
  };
  qgisPdfResults?: Array<{
    pttId: string;
    fileName: string;
    blobUrl: string;
    sizeKb: number;
  }>;
  qgisPromptConfig?: {
    initialIds: string[];
    zoneId?: QgisZonePreset['id'];
    includeCover: boolean;
    submitted?: boolean;
  };
  pendingAction?: AiAppAction;
  actionStatus?: 'pending' | 'applying' | 'applied' | 'cancelled' | 'error';
  actionFeedback?: string;
}

interface QgisPromptConfigCardProps {
  initialIds: string[];
  defaultZoneId?: QgisZonePreset['id'];
  defaultIncludeCover: boolean;
  submitted?: boolean;
  transmitters: any[];
  onSubmit: (opts: {
    ids: string[];
    zone: QgisZoneSpec;
    customZoneTitle?: string;
    includeCover: boolean;
    combinedBook: boolean;
  }) => void;
}

const QgisPromptConfigCard: React.FC<QgisPromptConfigCardProps> = ({
  initialIds,
  defaultZoneId = 'almaty',
  defaultIncludeCover,
  submitted,
  transmitters,
  onSubmit,
}) => {
  const [idsInput, setIdsInput] = useState<string>(initialIds.join(', '));
  const [zoneId, setZoneId] = useState<QgisZonePreset['id']>(defaultZoneId);
  const [customZoneTitle, setCustomZoneTitle] = useState<string>('');
  const [includeCover, setIncludeCover] = useState<boolean>(defaultIncludeCover);
  const [combinedBook, setCombinedBook] = useState<boolean>(true);

  const parsedIds = useMemo(
    () =>
      Array.from(
        new Set(
          idsInput
            .split(/[\s,;]+/)
            .map((s) => s.replace(/^trans-/i, '').trim())
            .filter(Boolean)
        )
      ),
    [idsInput]
  );

  const handleAddIdFromSelect = (val: string) => {
    if (!val) return;
    const clean = val.replace(/^trans-/i, '').trim();
    if (!parsedIds.includes(clean)) {
      setIdsInput(parsedIds.length > 0 ? `${parsedIds.join(', ')}, ${clean}` : clean);
    }
  };

  if (submitted) {
    const selectedLabel =
      zoneId === 'custom'
        ? customZoneTitle.trim() || 'Custom Zone'
        : QGIS_ZONE_PRESETS.find((z) => z.id === zoneId)?.label || zoneId;
    return (
      <div className="mt-2 pt-2 border-t border-slate-100 dark:border-slate-700 text-[11px] text-emerald-700 dark:text-emerald-300 font-semibold">
        Started generation: {parsedIds.join(', ')} · {selectedLabel} · Cover: {includeCover ? 'ON' : 'OFF'}
      </div>
    );
  }

  return (
    <div className="mt-2.5 pt-2.5 border-t border-slate-100 dark:border-slate-700 space-y-2.5">
      <div>
        <div className="flex items-center justify-between gap-2 mb-1">
          <label className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
            Bird / PTT IDs (1 or multiple)
          </label>
          <select
            value=""
            onChange={(e) => handleAddIdFromSelect(e.target.value)}
            className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-700 text-[10px] font-semibold text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-600 outline-none"
          >
            <option value="">+ Add ID</option>
            {transmitters.map((t) => (
              <option key={t.id} value={t.platform_id}>
                {t.platform_id}
              </option>
            ))}
          </select>
        </div>
        <input
          type="text"
          value={idsInput}
          onChange={(e) => setIdsInput(e.target.value)}
          placeholder="e.g. 43574, 284108, 284106"
          className="w-full px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[11px] font-mono text-slate-800 dark:text-slate-100 outline-none focus:border-brand-500"
        />
      </div>

      <div>
        <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">
          Select Zone (for Cover & Reserve Layout)
        </div>
        <div className="flex flex-wrap gap-1">
          {[...QGIS_ZONE_PRESETS, { id: 'custom' as const, label: 'Custom Zone', labelAr: 'منطقة مخصصة', category: 'custom' as const, coverTitle: 'Custom Tracking Report' }].map((z) => {
            const active = zoneId === z.id;
            return (
              <button
                key={z.id}
                type="button"
                onClick={() => setZoneId(z.id)}
                className={`px-2 py-1 rounded-lg text-[10px] font-bold border transition-colors ${
                  active
                    ? 'bg-brand-600 text-white border-brand-600'
                    : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100'
                }`}
              >
                {z.label}
              </button>
            );
          })}
        </div>
        {zoneId === 'custom' && (
          <input
            type="text"
            value={customZoneTitle}
            onChange={(e) => setCustomZoneTitle(e.target.value)}
            placeholder="Custom Zone / Reserve cover title..."
            className="mt-1.5 w-full px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[11px] text-slate-800 dark:text-slate-100 outline-none focus:border-brand-500"
          />
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <label className="flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-200 cursor-pointer">
          <input
            type="checkbox"
            checked={includeCover}
            onChange={(e) => setIncludeCover(e.target.checked)}
            className="rounded border-slate-300 text-brand-600 focus:ring-brand-500"
          />
          Include Cover Page
        </label>

        {parsedIds.length > 1 && (
          <div className="flex items-center gap-1 bg-slate-100 dark:bg-slate-700/60 p-0.5 rounded-lg">
            <button
              type="button"
              onClick={() => setCombinedBook(true)}
              className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                combinedBook ? 'bg-white dark:bg-slate-900 text-brand-600 shadow-sm' : 'text-slate-500'
              }`}
            >
              Combined Book
            </button>
            <button
              type="button"
              onClick={() => setCombinedBook(false)}
              className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                !combinedBook ? 'bg-white dark:bg-slate-900 text-brand-600 shadow-sm' : 'text-slate-500'
              }`}
            >
              Separate PDFs
            </button>
          </div>
        )}
      </div>

      <button
        type="button"
        disabled={parsedIds.length === 0}
        onClick={() => {
          const preset = QGIS_ZONE_PRESETS.find((z) => z.id === zoneId);
          const zone: QgisZoneSpec =
            zoneId === 'custom'
              ? { id: 'custom', label: customZoneTitle.trim() || 'Custom Zone Report', category: 'custom' }
              : {
                  id: preset?.id || 'almaty',
                  label: preset?.label || 'Almaty Zone',
                  category: preset?.category || 'almaty',
                };
          onSubmit({
            ids: parsedIds,
            zone,
            customZoneTitle: zoneId === 'custom' ? customZoneTitle.trim() : undefined,
            includeCover,
            combinedBook,
          });
        }}
        className="w-full py-1.5 px-3 rounded-lg bg-brand-600 hover:bg-brand-700 disabled:opacity-40 text-white text-[11px] font-bold flex items-center justify-center gap-1.5 transition-colors"
      >
        Produce {parsedIds.length > 1 ? `${parsedIds.length} Map Reports PDF` : 'Map Report PDF'}
      </button>
    </div>
  );
};

export const AiAssistantWidget: React.FC = () => {
  const {
    transmitters,
    birds,
    positions,
    alerts,
    garminTracks,
    addGarminTrack,
    removeGarminTrack,
    addTransmitter,
    updateTransmitter,
    deleteTransmitter,
    setTransmitterStatus,
    addBird,
    updateBird,
    deleteBird,
    assignTransmitterToBird,
    resolveAlert,
    resolveAllAlerts,
    currentUser,
    currentUserRole,
    currentUserPermissions,
    setActiveTab,
    setQgisConnectActiveTab,
    setSharedMapCenter,
    setSharedMapZoom,
    setSelectedTransmitterIds,
  } = useAppStore();

  const [isOpen, setIsOpen] = useState(false);
  const [isExpanded, setIsExpanded] = useState(false);
  const [showKeyConfig, setShowKeyConfig] = useState(false);
  const [showRawKey, setShowRawKey] = useState(false);
  const [aiSettings, setAiSettings] = useState<StoredAiSettings>(() => loadAiVaultSync());
  const [keyInputDraft, setKeyInputDraft] = useState<string>(
    () => loadAiVaultSync().keys[loadAiVaultSync().activeProvider] || ''
  );
  const [keyLabelDraft, setKeyLabelDraft] = useState<string>('');
  const [keySaveStatus, setKeySaveStatus] = useState<{ text: string; tone: 'ok' | 'warn' | 'err' } | null>(null);
  const currentUserId = currentUser?.uid || currentUser?.id || null;
  const [qgisQueueJob, setQgisQueueJob] = useState<{
    jobKey: string;
    queue: string[];
    currentIndex: number;
    zone: QgisZoneSpec;
    customZoneTitle?: string;
    includeCover: boolean;
    combinedBook: boolean;
    completed: Array<{
      pttId: string;
      ringId?: string;
      region?: string;
      location?: string;
      blob: Blob;
      fileName: string;
    }>;
  } | null>(null);
  const [qgisCoverRender, setQgisCoverRender] = useState<{
    title: string;
    issueDate: string;
    pageCount: number;
    pages: ReportBookPage[];
    category: 'almaty' | 'zhezqazgan' | 'custom';
    activeBirdId?: string;
    activeBirdRegion?: string;
    activeBirdLocation?: string;
  } | null>(null);
  const qgisCoverRef = useRef<HTMLDivElement | null>(null);
  const [awaitingQgisZoneForIds, setAwaitingQgisZoneForIds] = useState<string[] | null>(null);
  const [isFinalizingQgis, setIsFinalizingQgis] = useState(false);
  const envGeminiKey = ((import.meta as any).env?.VITE_GEMINI_API_KEY) || '';

  const activeProviderDef =
    AI_PROVIDERS.find((p) => p.id === aiSettings.activeProvider) || AI_PROVIDERS[0];
  const activeApiKey =
    (aiSettings.keys[aiSettings.activeProvider] || '').trim() ||
    (aiSettings.activeProvider === 'gemini' ? envGeminiKey : '');
  const activeModelName =
    (aiSettings.models[aiSettings.activeProvider] || activeProviderDef.defaultModels[0] || '').trim();

  const aiSettingsRef = useRef(aiSettings);
  aiSettingsRef.current = aiSettings;

  const updateAiSettings = (updater: (prev: StoredAiSettings) => StoredAiSettings) => {
    const next = updater(aiSettingsRef.current);
    setAiSettings(next);
    void persistAiVaultEverywhere(next, currentUserId).then((res) => {
      if (res.error) {
        setKeySaveStatus({ text: res.error, tone: 'err' });
      }
    });
    return next;
  };

  // Hydrate API key vault from IndexedDB + Cloud Firestore on mount & user auth change
  useEffect(() => {
    let cancelled = false;
    void loadAiVaultFromCloudAndIdb(currentUserId).then((remote) => {
      if (cancelled) return;
      setAiSettings((prev) => {
        const merged = mergeAiSettings(prev, remote);
        const restoredKey = merged.keys[merged.activeProvider] || '';
        if (restoredKey) {
          setKeyInputDraft((curr) => (curr.trim() ? curr : restoredKey));
        }
        return merged;
      });
    });
    return () => {
      cancelled = true;
    };
  }, [currentUserId]);

  const commitKeyToVault = async (rawKey: string, rawLabel?: string) => {
    const cleanKey = rawKey.trim();
    if (!cleanKey) {
      setKeySaveStatus({ text: 'Enter an API key first.', tone: 'warn' });
      return;
    }
    const base = aiSettingsRef.current;
    const next = upsertSavedKey(base, {
      provider: base.activeProvider,
      apiKey: cleanKey,
      model: base.models[base.activeProvider] || activeModelName,
      baseUrl: base.activeProvider === 'custom' ? base.customBaseUrl : undefined,
      label: rawLabel,
    });
    setAiSettings(next);
    setKeyInputDraft(cleanKey);
    const savedEntry = (next.savedKeys || []).find((k) => k.id === next.activeKeyId);
    if (savedEntry) setKeyLabelDraft(savedEntry.label);

    const res = await persistAiVaultEverywhere(next, currentUserId);
    if (res.error) {
      setKeySaveStatus({ text: res.error, tone: 'err' });
    } else if (res.cloudSaved) {
      setKeySaveStatus({ text: 'Saved to Browser + Cloud Vault', tone: 'ok' });
    } else {
      setKeySaveStatus({ text: 'Saved locally (persists across refresh)', tone: 'ok' });
    }
  };

  const handleSelectSavedKey = (keyId: string) => {
    const next = updateAiSettings((prev) => activateSavedKey(prev, keyId));
    const selected = (next.savedKeys || []).find((k) => k.id === keyId);
    if (selected) {
      setKeyInputDraft(selected.apiKey);
      setKeyLabelDraft(selected.label);
      setKeySaveStatus({ text: `Switched to "${selected.label}"`, tone: 'ok' });
    }
  };

  const handleDeleteSavedKey = (keyId: string) => {
    const next = updateAiSettings((prev) => removeSavedKey(prev, keyId));
    const nextKey = next.keys[next.activeProvider] || '';
    setKeyInputDraft(nextKey);
    const nextEntry = (next.savedKeys || []).find((k) => k.id === next.activeKeyId);
    setKeyLabelDraft(nextEntry?.label || '');
    setKeySaveStatus({ text: 'Removed saved key', tone: 'warn' });
  };

  const handleStartNewKeyDraft = () => {
    setKeyInputDraft('');
    setKeyLabelDraft('');
    setShowRawKey(true);
    setKeySaveStatus({ text: 'Enter new API key & click Save Key', tone: 'warn' });
  };

  const [quickTab, setQuickTab] = useState<QuickToolTab>('bird');
  const [selectedPtt, setSelectedPtt] = useState<string>('');
  const [startDateStr, setStartDateStr] = useState<string>(() => {
    const d = new Date();
    d.setDate(d.getDate() - 30);
    return d.toISOString().slice(0, 10);
  });
  const [endDateStr, setEndDateStr] = useState<string>(() => new Date().toISOString().slice(0, 10));
  const [selectedGpxId, setSelectedGpxId] = useState<string>('');
  const [reportScope, setReportScope] = useState<'fleet' | 'bird' | 'gpx'>('fleet');

  const [inputText, setInputText] = useState('');
  const [isBusy, setIsBusy] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const scrollEndRef = useRef<HTMLDivElement>(null);

  const [messages, setMessages] = useState<ChatMessage[]>(() => [
    {
      id: 'welcome',
      role: 'assistant',
      timestamp: new Date().toISOString(),
      text: `Hello! I am your **RAF Tracking AI Assistant**.\n\nI can:\n- **Produce QGIS Connect PDF Map Reports** — just give me an ID (e.g. \`QGIS PDF 284108\`)\n- **Execute App Actions** — \`Add\`, \`Update\`, or \`Delete\` birds, transmitters, GPX tracks, or resolve alerts\n- **Analyze a bird track** over any date range or inspect **Garmin GPX tracks**\n- **Export PDF / Excel reports** & monitor batteries/alerts`,
    },
  ]);

  // Default PTT and GPX selections
  const sortedTransmitters = useMemo(() => {
    return [...transmitters]
      .filter((t) => normalizePttId(t.platform_id) !== '36130')
      .sort((a, b) => String(a.platform_id).localeCompare(String(b.platform_id)));
  }, [transmitters]);

  useEffect(() => {
    if (!selectedPtt && sortedTransmitters.length > 0) {
      setSelectedPtt(normalizePttId(sortedTransmitters[0].platform_id));
    }
  }, [selectedPtt, sortedTransmitters]);

  useEffect(() => {
    if (!selectedGpxId && garminTracks.length > 0) {
      setSelectedGpxId(garminTracks[0].id);
    }
  }, [selectedGpxId, garminTracks]);

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, isOpen]);

  const appendMessage = (msg: Omit<ChatMessage, 'id' | 'timestamp'>) => {
    setMessages((prev) => [
      ...prev,
      {
        ...msg,
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        timestamp: new Date().toISOString(),
      },
    ]);
  };

  const applyDatePreset = (days: number) => {
    const end = new Date();
    const start = new Date();
    start.setDate(end.getDate() - days);
    setStartDateStr(start.toISOString().slice(0, 10));
    setEndDateStr(end.toISOString().slice(0, 10));
  };

  const runBirdTrackAnalysis = async (
    platformId: string,
    startDate: Date,
    endDate: Date,
    userLabel?: string,
    autoExportFormat?: 'pdf' | 'excel' | 'qgis'
  ) => {
    const pid = normalizePttId(platformId);
    const tx = transmitters.find((t) => normalizePttId(t.platform_id) === pid);
    const bird = findBirdForTransmitter(birds, tx?.bird_id);

    const hist = await getHistoricalPositions([pid], startDate, endDate).catch(() => []);
    const liveMatches = positions.filter((p) => normalizePttId(p.transmitter_id) === pid);
    const analysis = analyzeBirdTrackMetrics({
      platformId: pid,
      rawFixes: [...hist, ...liveMatches],
      transmitter: tx,
      bird,
      alerts,
      startDate,
      endDate,
    });

    const baseMd = formatBirdAnalysisMarkdown(analysis);
    let finalText = baseMd;
    if (activeApiKey && analysis.totalFixes > 0) {
      try {
        finalText = await enhanceWithAiProvider({
          provider: aiSettings.activeProvider,
          apiKey: activeApiKey,
          model: activeModelName,
          baseUrl: aiSettings.activeProvider === 'custom' ? aiSettings.customBaseUrl : undefined,
          userQuestion: userLabel || `Analyze bird track PTT ${pid} from ${startDate.toISOString().slice(0, 10)} to ${endDate.toISOString().slice(0, 10)}.`,
          factualSummary: baseMd,
        });
      } catch (aiErr: any) {
        finalText = `${baseMd}\n\n> *${activeProviderDef.label} unavailable (${aiErr?.message || 'API error'}). Showing verified telemetry calculations.*`;
      }
    }

    if (autoExportFormat === 'pdf') {
      exportBirdTrackPdf(analysis, finalText);
    } else if (autoExportFormat === 'excel') {
      exportBirdTrackExcel(analysis);
    } else if (autoExportFormat === 'qgis') {
      setSelectedTransmitterIds([pid]);
      setQgisConnectActiveTab('reports');
      setActiveTab('QGIS Connect');
    }

    const metrics: ChatMetricBadge[] = [
      { label: 'Fixes', value: String(analysis.totalFixes) },
      { label: 'Path', value: `${analysis.totalPathKm} km` },
      { label: 'Net', value: `${analysis.netDisplacementKm} km` },
      { label: 'GPS', value: `${analysis.gpsPercent}%` },
    ];

    appendMessage({
      role: 'assistant',
      text: autoExportFormat && autoExportFormat !== 'qgis'
        ? `${finalText}\n\n*Downloaded ${autoExportFormat.toUpperCase()} report for PTT ${pid}.*`
        : finalText,
      metrics,
      birdAnalysis: analysis,
      mapFocus: analysis.endFix
        ? { lat: analysis.endFix.lat, lon: analysis.endFix.lon, zoom: 11, txId: pid }
        : undefined,
    });
  };

  const runGarminTrackAnalysis = async (
    trackOrId: GarminTrack | string,
    userLabel?: string,
    autoExportFormat?: 'pdf' | 'excel',
    isUnsavedUpload = false
  ) => {
    let targetTrack: GarminTrack | undefined =
      typeof trackOrId === 'string'
        ? garminTracks.find((t) => t.id === trackOrId)
        : trackOrId;

    if (!targetTrack) {
      appendMessage({
        role: 'assistant',
        text: 'No Garmin GPX tracks are loaded yet. Upload a `.gpx` file using the paperclip icon below or in **GIS Features**.',
      });
      return;
    }

    targetTrack = await hydrateGarminTrackChunks(targetTrack);
    const analysis = analyzeGarminTrackMetrics(targetTrack);
    const baseMd = formatGpxAnalysisMarkdown(analysis);

    let finalText = baseMd;
    if (activeApiKey) {
      try {
        finalText = await enhanceWithAiProvider({
          provider: aiSettings.activeProvider,
          apiKey: activeApiKey,
          model: activeModelName,
          baseUrl: aiSettings.activeProvider === 'custom' ? aiSettings.customBaseUrl : undefined,
          userQuestion: userLabel || `Analyze Garmin GPX track "${analysis.name}".`,
          factualSummary: baseMd,
        });
      } catch (aiErr: any) {
        finalText = `${baseMd}\n\n> *${activeProviderDef.label} unavailable (${aiErr?.message || 'API error'}). Showing verified telemetry calculations.*`;
      }
    }

    if (autoExportFormat === 'pdf') exportGpxAnalysisPdf(analysis, finalText);
    else if (autoExportFormat === 'excel') exportGpxAnalysisExcel(analysis);

    const focusCoord = analysis.endCoord || analysis.startCoord;
    appendMessage({
      role: 'assistant',
      text: autoExportFormat
        ? `${finalText}\n\n*Downloaded ${autoExportFormat.toUpperCase()} report for **${analysis.name}**.*`
        : finalText,
      metrics: [
        { label: 'Ground', value: `${analysis.totalGroundDistanceKm} km` },
        { label: 'Segments', value: String(analysis.segmentCount) },
        { label: 'Points', value: String(analysis.pointCount) },
        { label: 'Waypoints', value: String(analysis.waypointCount) },
      ],
      gpxAnalysis: analysis,
      rawUploadedTrack: isUnsavedUpload ? targetTrack : undefined,
      mapFocus: focusCoord ? { lat: focusCoord[0], lon: focusCoord[1], zoom: 11 } : undefined,
    });
  };

  const isWorking = isBusy || Boolean(qgisQueueJob) || isFinalizingQgis;

  const triggerBlobDownload = (url: string, fileName: string) => {
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  const hasManagePermission = (kind: 'db' | 'alerts' | 'reports'): boolean => {
    if (currentUserRole === 'Manager' || currentUserRole === 'Administrator') return true;
    if (kind === 'alerts') return currentUserPermissions.includes('Manage Alerts');
    if (kind === 'reports') return currentUserPermissions.includes('Generate Reports');
    return (
      currentUserPermissions.includes('Manage Database') ||
      currentUserPermissions.includes('Manage Transmitters')
    );
  };

  const qgisQueueJobRef = useRef(qgisQueueJob);
  qgisQueueJobRef.current = qgisQueueJob;

  const normalizeZoneFromPreset = (
    presetOrSpec: QgisZonePreset | QgisZoneSpec,
    customTitle?: string
  ): QgisZoneSpec => {
    if (presetOrSpec.id === 'custom') {
      const cleanCustom = (customTitle || presetOrSpec.label || 'Custom Zone Report').trim();
      return { id: 'custom', label: cleanCustom, category: 'custom' };
    }
    return {
      id: presetOrSpec.id,
      label: presetOrSpec.label,
      category: presetOrSpec.category,
    };
  };

  const getCoverTitleForZone = (zone: QgisZoneSpec, customTitle?: string) => {
    if (zone.id === 'custom') return (customTitle || zone.label || 'Houbara Tracking Report').trim();
    const preset = QGIS_ZONE_PRESETS.find((p) => p.id === zone.id);
    return preset?.coverTitle || 'Houbara Tracking Report';
  };

  const askWhichZoneForQgis = (
    initialIds: string[],
    opts?: { defaultZoneId?: QgisZonePreset['id']; includeCover?: boolean }
  ) => {
    if (!hasManagePermission('reports')) {
      appendMessage({
        role: 'assistant',
        text: 'Permission denied: your account does not have **Generate Reports** access to produce QGIS Map PDFs.',
      });
      return;
    }
    const cleanIds = Array.from(new Set(initialIds.map((id) => normalizePttId(id)).filter(Boolean)));
    setAwaitingQgisZoneForIds(cleanIds.length > 0 ? cleanIds : null);
    const idSummary =
      cleanIds.length > 0
        ? ` for **${cleanIds.join(', ')}**`
        : '';
    appendMessage({
      role: 'assistant',
      text: `### Select Zone & Report Options\nWhich **Zone** would you like for this QGIS Map Report${idSummary}?\n\nYou can pick a zone below, add multiple Bird/PTT IDs, toggle the **Cover Page**, or simply reply with a zone name (e.g. \`Almaty\`, \`Zhezqazgan\`, \`Uzbekistan\`, \`El Bnoud\`).`,
      qgisPromptConfig: {
        initialIds: cleanIds,
        zoneId: opts?.defaultZoneId || 'almaty',
        includeCover: opts?.includeCover ?? true,
        submitted: false,
      },
    });
  };

  const startQgisQueueJob = (options: {
    ids: string[];
    zone: QgisZoneSpec;
    customZoneTitle?: string;
    includeCover?: boolean;
    combinedBook?: boolean;
    sourceMsgId?: string;
  }) => {
    if (!hasManagePermission('reports')) {
      appendMessage({
        role: 'assistant',
        text: 'Permission denied: your account does not have **Generate Reports** access to produce QGIS Map PDFs.',
      });
      return;
    }
    const queue = Array.from(new Set(options.ids.map((id) => normalizePttId(id)).filter(Boolean)));
    if (queue.length === 0) {
      appendMessage({
        role: 'assistant',
        text: 'Please specify at least one Bird Ring or PTT ID (for example: `43574` or `43574, 284108`).',
      });
      return;
    }
    if (options.sourceMsgId) {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === options.sourceMsgId && m.qgisPromptConfig
            ? { ...m, qgisPromptConfig: { ...m.qgisPromptConfig, submitted: true } }
            : m
        )
      );
    }
    setAwaitingQgisZoneForIds(null);
    setQgisQueueJob({
      jobKey: `qgis-${Date.now()}`,
      queue,
      currentIndex: 0,
      zone: normalizeZoneFromPreset(options.zone, options.customZoneTitle),
      customZoneTitle: options.customZoneTitle,
      includeCover: options.includeCover ?? true,
      combinedBook: options.combinedBook ?? true,
      completed: [],
    });
  };

  const startQgisPdfGeneration = (id: string, zoneOverride?: QgisZoneSpec, includeCover = true) => {
    if (!zoneOverride) {
      askWhichZoneForQgis([id], { includeCover });
      return;
    }
    startQgisQueueJob({
      ids: [id],
      zone: zoneOverride,
      includeCover,
      combinedBook: true,
    });
  };

  const waitForNextFrame = () =>
    new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 220)))
    );

  const finalizeQgisResults = async (
    job: NonNullable<typeof qgisQueueJob>,
    items: Array<{
      pttId: string;
      ringId?: string;
      region?: string;
      location?: string;
      blob: Blob;
      fileName: string;
    }>
  ) => {
    setIsFinalizingQgis(true);
    try {
      const issueDate = new Date().toISOString().slice(0, 10);
      const preset = QGIS_ZONE_PRESETS.find((p) => p.id === job.zone.id);
      const zoneTitle = getCoverTitleForZone(job.zone, job.customZoneTitle);

      const toCoverPages = (subset: typeof items): ReportBookPage[] =>
        subset.map((it, idx) => ({
          id: `qgis-page-${it.pttId}-${idx}`,
          bookId: job.jobKey,
          order: idx,
          birdId: it.pttId,
          birdLabel: it.pttId,
          ringId: it.ringId || undefined,
          region: it.region || preset?.regionHint || job.zone.label,
          location: it.location || preset?.regionHint || '',
          storagePath: '',
          downloadUrl: '',
          addedAt: Date.now(),
        }));

      if (job.combinedBook || items.length === 1) {
        let finalBlob: Blob;
        if (job.includeCover) {
          const pages = toCoverPages(items);
          setQgisCoverRender({
            title: zoneTitle,
            issueDate,
            pageCount: items.length,
            pages,
            category: job.zone.category,
            activeBirdId: items[0]?.pttId,
            activeBirdRegion: pages[0]?.region,
            activeBirdLocation: pages[0]?.location,
          });
          await waitForNextFrame();
          finalBlob = await buildQgisPdfWithCover({
            coverNode: qgisCoverRef.current,
            reportBlobs: items.map((i) => i.blob),
          });
          setQgisCoverRender(null);
        } else {
          finalBlob = await buildQgisPdfWithCover({
            coverNode: null,
            reportBlobs: items.map((i) => i.blob),
          });
        }

        const safeZoneSlug = job.zone.label.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_|_$/g, '');
        const outFileName =
          items.length === 1
            ? `${issueDate}_${items[0].pttId}_${safeZoneSlug}_Tracking_report.pdf`
            : `${issueDate}_${safeZoneSlug}_Multi_${items.length}_Tracking_reports.pdf`;
        const blobUrl = URL.createObjectURL(finalBlob);
        triggerBlobDownload(blobUrl, outFileName);
        const sizeKb = Math.max(1, Math.round(finalBlob.size / 1024));
        const idList = items.map((i) => `\`${i.pttId}\``).join(', ');
        appendMessage({
          role: 'assistant',
          text: `### QGIS Connect Map Report${items.length > 1 ? 's' : ''} Ready\n- **ID(s):** ${idList}\n- **Zone:** ${job.zone.label}\n- **Cover Page:** ${job.includeCover ? 'Included' : 'Omitted'}\n- **File:** **${outFileName}** (${sizeKb} KB)`,
          qgisPdfResult: {
            pttId: items[0].pttId,
            fileName: outFileName,
            blobUrl,
            sizeKb,
            zoneLabel: job.zone.label,
            includedIds: items.map((i) => i.pttId),
          },
        });
      } else {
        const safeZoneSlug = job.zone.label.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_|_$/g, '');
        const outputs: Array<{ pttId: string; fileName: string; blobUrl: string; sizeKb: number }> = [];
        for (const it of items) {
          let singleBlob = it.blob;
          if (job.includeCover) {
            const pages = toCoverPages([it]);
            setQgisCoverRender({
              title: zoneTitle,
              issueDate,
              pageCount: 1,
              pages,
              category: job.zone.category,
              activeBirdId: it.pttId,
              activeBirdRegion: pages[0]?.region,
              activeBirdLocation: pages[0]?.location,
            });
            await waitForNextFrame();
            singleBlob = await buildQgisPdfWithCover({
              coverNode: qgisCoverRef.current,
              reportBlobs: [it.blob],
            });
          }
          const outFileName = `${issueDate}_${it.pttId}_${safeZoneSlug}_Tracking_report.pdf`;
          const blobUrl = URL.createObjectURL(singleBlob);
          triggerBlobDownload(blobUrl, outFileName);
          outputs.push({
            pttId: it.pttId,
            fileName: outFileName,
            blobUrl,
            sizeKb: Math.max(1, Math.round(singleBlob.size / 1024)),
          });
        }
        setQgisCoverRender(null);
        appendMessage({
          role: 'assistant',
          text: `### ${outputs.length} QGIS Connect Map Reports Ready (${job.zone.label})\nGenerated and downloaded **${outputs.length}** individual PDFs ${job.includeCover ? 'with Cover Pages' : 'without cover pages'}.`,
          qgisPdfResults: outputs,
        });
      }
    } catch (err: any) {
      setQgisCoverRender(null);
      appendMessage({
        role: 'assistant',
        text: `Failed while assembling Cover Page & QGIS Map PDF: ${err?.message || 'Unexpected error'}`,
      });
    } finally {
      setIsFinalizingQgis(false);
    }
  };

  const handleAutoQgisReady = useCallback(
    (result: {
      blob: Blob;
      fileName: string;
      pttId: string;
      ringId?: string;
      region?: string;
      location?: string;
    }) => {
      const currentJob = qgisQueueJobRef.current;
      if (!currentJob) return;
      const nextCompleted = [
        ...currentJob.completed,
        {
          pttId: result.pttId,
          ringId: result.ringId,
          region: result.region,
          location: result.location,
          blob: result.blob,
          fileName: result.fileName,
        },
      ];
      if (currentJob.currentIndex + 1 < currentJob.queue.length) {
        setQgisQueueJob({
          ...currentJob,
          currentIndex: currentJob.currentIndex + 1,
          completed: nextCompleted,
        });
      } else {
        setQgisQueueJob(null);
        void finalizeQgisResults(currentJob, nextCompleted);
      }
    },
    []
  );

  const handleAutoQgisError = useCallback((errMessage: string) => {
    setQgisQueueJob(null);
    setQgisCoverRender(null);
    appendMessage({
      role: 'assistant',
      text: `Could not generate QGIS Connect PDF map report: ${errMessage}`,
    });
  }, []);

  useEffect(() => {
    if (!qgisQueueJob) return;
    const activeId = qgisQueueJob.queue[qgisQueueJob.currentIndex];
    const timer = setTimeout(() => {
      setQgisQueueJob(null);
      setQgisCoverRender(null);
      appendMessage({
        role: 'assistant',
        text: `Timed out while rendering QGIS Map Report for **${activeId}**. You can open **QGIS Connect** directly and click **Export PDF**.`,
      });
    }, 45000);
    return () => clearTimeout(timer);
  }, [qgisQueueJob?.jobKey, qgisQueueJob?.currentIndex]);

  const executeAppAction = async (msgId: string, action: AiAppAction) => {
    const permKind = action.actionType === 'resolve_alerts' ? 'alerts' : 'db';
    if (!hasManagePermission(permKind)) {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === msgId
            ? { ...m, actionStatus: 'error', actionFeedback: 'Permission denied for this operation.' }
            : m
        )
      );
      return;
    }

    setMessages((prev) =>
      prev.map((m) => (m.id === msgId ? { ...m, actionStatus: 'applying', actionFeedback: undefined } : m))
    );

    try {
      const actorObj: any = {
        id: currentUser?.uid || 'ai-assistant',
        name: currentUser?.displayName || currentUser?.email || 'RAF AI Assistant',
        email: currentUser?.email || '',
        role: currentUserRole,
        status: 'active',
        permissions: currentUserPermissions,
      };

      switch (action.actionType) {
        case 'add_transmitter': {
          const pid = normalizePttId(action.payload.platform_id);
          const duplicate = transmitters.find((t) => normalizePttId(t.platform_id) === pid);
          if (duplicate) {
            throw new Error(`Transmitter PTT ${pid} already exists.`);
          }
          await addTransmitter({
            id: `trans-${pid}`,
            platform_id: pid,
            model: action.payload.model || 'SolarPTT',
            status: action.payload.status || 'active',
            derived_status: action.payload.derived_status || 'Active',
            bird_id: '',
            battery_voltage: action.payload.battery_voltage ?? 4.0,
            last_fix: new Date().toISOString(),
            duty_cycle: action.payload.duty_cycle || '12h ON/12h OFF',
            program_region: action.payload.program_region || 'Central Asia',
            site_location: action.payload.site_location || '',
          });
          break;
        }
        case 'update_transmitter': {
          const docId = action.transmitterDocId;
          if (!docId) throw new Error('Transmitter record not found.');
          const { targetStatus, ...fieldUpdates } = action.payload;
          if (targetStatus) {
            await setTransmitterStatus(docId, targetStatus, actorObj);
          }
          if (Object.keys(fieldUpdates).length > 0) {
            await updateTransmitter(docId, fieldUpdates);
          }
          break;
        }
        case 'delete_transmitter': {
          if (!action.transmitterDocId) throw new Error('Transmitter record not found.');
          await deleteTransmitter(action.transmitterDocId);
          break;
        }
        case 'add_bird': {
          const newId = `bird-${Date.now()}`;
          await addBird({
            id: newId,
            ring_id: action.payload.ring_id,
            species: action.payload.species || 'Asian Houbara Bustard',
            sex: action.payload.sex || 'M',
            release_location: action.payload.release_location || 'Central Asia',
            release_lat: String(action.payload.release_lat || '40.8397'),
            release_lon: String(action.payload.release_lon || '66.4387'),
            release_date: new Date().toISOString().slice(0, 10),
          });
          break;
        }
        case 'update_bird': {
          if (!action.birdDocId) throw new Error('Bird record not found.');
          await updateBird(action.birdDocId, action.payload);
          break;
        }
        case 'delete_bird': {
          if (!action.birdDocId) throw new Error('Bird record not found.');
          await deleteBird(action.birdDocId);
          break;
        }
        case 'assign_bird': {
          if (!action.transmitterDocId || !action.birdDocId) {
            throw new Error('Transmitter or Bird record missing.');
          }
          assignTransmitterToBird(action.transmitterDocId, action.birdDocId);
          break;
        }
        case 'delete_gpx': {
          if (!action.gpxTrackId) throw new Error('Garmin GPX track not found.');
          await removeGarminTrack(action.gpxTrackId);
          break;
        }
        case 'resolve_alerts': {
          if (action.payload.resolveAll) {
            resolveAllAlerts();
          } else {
            const matching = alerts.filter(
              (a) =>
                a.status === 'active' &&
                normalizePttId(a.transmitter_id) === normalizePttId(action.payload.platformId)
            );
            matching.forEach((a) => resolveAlert(a.id));
          }
          break;
        }
      }

      setMessages((prev) =>
        prev.map((m) =>
          m.id === msgId
            ? { ...m, actionStatus: 'applied', actionFeedback: `Executed: ${action.title}` }
            : m
        )
      );
    } catch (err: any) {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === msgId
            ? { ...m, actionStatus: 'error', actionFeedback: err?.message || 'Action failed.' }
            : m
        )
      );
    }
  };

  const handlePromptSubmit = async (promptOverride?: string) => {
    const raw = (promptOverride ?? inputText).trim();
    if (!raw || isWorking) return;
    if (!promptOverride) setInputText('');

    appendMessage({ role: 'user', text: raw });
    setIsBusy(true);

    try {
      // If assistant asked "Which zone?", accept direct natural-language zone replies (e.g. "Almaty", "Zhezqazgan", "Uzbekistan", "El Bnoud")
      if (awaitingQgisZoneForIds && awaitingQgisZoneForIds.length > 0) {
        const lower = raw.toLowerCase();
        const looksLikeZoneReply =
          /^(almaty|zhezqazgan|zhezkazgan|jezkazgan|uzbekistan|el\s*bnoud|auto|without\s*cover|no\s*cover|separate|combined)/i.test(lower) ||
          /\b(almaty|zhezqazgan|zhezkazgan|jezkazgan|uzbekistan|el\s*bnoud|ألماتي|جيزكازغان|أوزبكستان|البنود)\b/i.test(lower);
        if (looksLikeZoneReply && !/\b(delete|add|update|battery|alert|gpx|fleet)\b/i.test(lower)) {
          const extraIds = (raw.match(/\b\d{4,7}\b/g) || []).filter((t) => !/^20\d{2}$/.test(t));
          const mergedIds = Array.from(new Set([...awaitingQgisZoneForIds, ...extraIds]));
          let replyZone: QgisZoneSpec = { id: 'almaty', label: 'Almaty Zone', category: 'almaty' };
          if (/\b(zhezqazgan|zhezkazgan|jezkazgan|جيزكازغان)\b/i.test(lower)) {
            replyZone = { id: 'zhezqazgan', label: 'Zhezqazgan Zone', category: 'zhezqazgan' };
          } else if (/\b(uzbekistan|أوزبكستان)\b/i.test(lower)) {
            replyZone = { id: 'uzbekistan', label: 'Uzbekistan Zone', category: 'custom' };
          } else if (/\b(el\s*bnoud|bnoud|البنود)\b/i.test(lower)) {
            replyZone = { id: 'el_bnoud', label: 'El Bnoud Zone', category: 'custom' };
          } else if (/\b(auto)\b/i.test(lower)) {
            replyZone = { id: 'auto', label: 'Auto (Bird Region)', category: 'custom' };
          }
          const wantsNoCover = /\b(without\s*cover|no\s*cover|skip\s*cover)\b/i.test(lower);
          const wantsSeparate = /\b(separate|individual)\b/i.test(lower);
          startQgisQueueJob({
            ids: mergedIds,
            zone: replyZone,
            includeCover: !wantsNoCover,
            combinedBook: !wantsSeparate,
          });
          return;
        }
      }

      const intent = parseAiIntent(raw, { transmitters, birds, garminTracks });

      if (intent.type === 'generate_qgis_pdf') {
        const requestedIds =
          intent.platformIds && intent.platformIds.length > 0
            ? intent.platformIds
            : intent.platformId
              ? [intent.platformId]
              : [];
        if (intent.qgisZone && requestedIds.length > 0) {
          startQgisQueueJob({
            ids: requestedIds,
            zone: intent.qgisZone,
            includeCover: intent.includeCover ?? true,
            combinedBook: !/\b(separate|individual)\b/i.test(raw),
          });
        } else {
          askWhichZoneForQgis(requestedIds, {
            defaultZoneId: intent.qgisZone?.id || 'almaty',
            includeCover: intent.includeCover ?? true,
          });
        }
        return;
      }

      if (intent.type === 'app_action' && intent.appAction) {
        appendMessage({
          role: 'assistant',
          text: `### Proposed App Action: ${intent.appAction.title}\n${intent.appAction.summary}`,
          pendingAction: intent.appAction,
          actionStatus: 'pending',
        });
        return;
      }

      if (intent.type === 'analyze_bird' && intent.platformId) {
        await runBirdTrackAnalysis(intent.platformId, intent.startDate, intent.endDate, raw);
        return;
      }

      if (intent.type === 'analyze_gpx') {
        await runGarminTrackAnalysis(intent.gpxTrackNameOrId || '', raw);
        return;
      }

      if (intent.type === 'generate_report') {
        const exportFmt =
          intent.format === 'excel' || intent.format === 'pdf' || intent.format === 'qgis'
            ? intent.format
            : 'pdf';

        if (intent.isGpxReport && (intent.gpxTrackNameOrId || garminTracks[0])) {
          await runGarminTrackAnalysis(
            intent.gpxTrackNameOrId || garminTracks[0],
            raw,
            exportFmt === 'excel' ? 'excel' : 'pdf'
          );
          return;
        }
        if (intent.platformId) {
          if (exportFmt === 'qgis') {
            startQgisPdfGeneration(intent.platformId);
            return;
          }
          await runBirdTrackAnalysis(intent.platformId, intent.startDate, intent.endDate, raw, exportFmt);
          return;
        }
        // Fleet report
        const fleet = buildFleetSummary({ transmitters, birds, alerts, positions });
        const md = formatFleetSummaryMarkdown(fleet);
        if (exportFmt === 'excel') exportFleetReportExcel(fleet, transmitters);
        else if (exportFmt === 'qgis') {
          setQgisConnectActiveTab('reports');
          setActiveTab('QGIS Connect');
        } else {
          exportFleetReportPdf(fleet, md);
        }
        appendMessage({
          role: 'assistant',
          text:
            exportFmt === 'qgis'
              ? `${md}\n\n*Opened **QGIS Connect → Map Reports**.*`
              : `${md}\n\n*Downloaded Fleet **${exportFmt.toUpperCase()}** report.*`,
          fleetSummary: fleet,
          metrics: [
            { label: 'Active', value: String(fleet.activeCount) },
            { label: 'Total', value: String(fleet.totalTransmitters) },
            { label: 'Alerts', value: String(fleet.activeAlertsCount) },
          ],
        });
        return;
      }

      if (intent.type === 'low_battery') {
        const fleet = buildFleetSummary({ transmitters, birds, alerts, positions });
        const critLines = fleet.criticalBatteryTransmitters.map(
          (t) => `- **PTT \`${t.platformId}\`**: **${t.voltage.toFixed(2)} V** (Critical · ${t.status})`
        );
        const lowLines = fleet.lowBatteryTransmitters.map(
          (t) => `- **PTT \`${t.platformId}\`**: **${t.voltage.toFixed(2)} V** (Low · ${t.status})`
        );
        const text =
          critLines.length === 0 && lowLines.length === 0
            ? '### Battery Health\nAll active transmitters with reported voltage are healthy (**≥ 3.80 V**).'
            : `### Low & Critical Battery Units\n${[...critLines, ...lowLines].join('\n')}`;
        appendMessage({
          role: 'assistant',
          text,
          metrics: [
            { label: 'Critical (<3.6V)', value: String(fleet.criticalBatteryTransmitters.length) },
            { label: 'Low (3.6-3.79V)', value: String(fleet.lowBatteryTransmitters.length) },
          ],
        });
        return;
      }

      if (intent.type === 'alerts_summary') {
        const activeList = alerts
          .filter((a) => a.type !== 'ticket_created' && a.status === 'active')
          .slice(0, 8);
        const text =
          activeList.length === 0
            ? '### Active Alerts\nNo active telemetry anomalies right now.'
            : `### Active Alerts (${activeList.length})\n${activeList
                .map((a) => `- **[${a.severity.toUpperCase()}]** PTT \`${a.transmitter_id}\`: ${a.message}`)
                .join('\n')}`;
        appendMessage({
          role: 'assistant',
          text,
          metrics: [{ label: 'Active Alerts', value: String(activeList.length) }],
        });
        return;
      }

      if (intent.type === 'camp_query') {
        if (intent.campId) {
          const camp = FIXED_FIELD_CAMPS.find((c) => c.id === intent.campId);
          if (camp) {
            const nearbyCount = transmitters.filter((t: any) => {
              const near = findNearestFieldCamp(Number(t.lat ?? t.latitude), Number(t.lon ?? t.longitude));
              return near && near.camp.id === camp.id && near.distanceKm <= 150;
            }).length;
            appendMessage({
              role: 'assistant',
              text: `### ${camp.nameEn} (${camp.name})\n- **Region:** ${camp.region}, ${camp.country}\n- **Coordinates:** \`${camp.lat.toFixed(5)}, ${camp.lon.toFixed(5)}\`\n- **Units within 150 km:** ${nearbyCount}`,
              mapFocus: { lat: camp.lat, lon: camp.lon, zoom: 11 },
            });
            return;
          }
        }
        const listMd = FIXED_FIELD_CAMPS.map(
          (c) => `- **${c.nameEn}** (${c.name}) — ${c.country} \`${c.lat.toFixed(4)}, ${c.lon.toFixed(4)}\``
        ).join('\n');
        appendMessage({
          role: 'assistant',
          text: `### Field Camps\n${listMd}`,
        });
        return;
      }

      // Fleet summary or General Q&A
      const fleet = buildFleetSummary({ transmitters, birds, alerts, positions });
      const factual = formatFleetSummaryMarkdown(fleet);
      let replyText = factual;
      if (activeApiKey && intent.type === 'general_qa') {
        try {
          replyText = await enhanceWithAiProvider({
            provider: aiSettings.activeProvider,
            apiKey: activeApiKey,
            model: activeModelName,
            baseUrl: aiSettings.activeProvider === 'custom' ? aiSettings.customBaseUrl : undefined,
            userQuestion: raw,
            factualSummary: `${factual}\n\nLoaded Garmin GPX tracks: ${garminTracks.map((g) => `${g.name} (${g.distanceKm} km)`).join(', ') || 'None'}`,
          });
        } catch (aiErr: any) {
          replyText = `${factual}\n\n> *${activeProviderDef.label} unavailable (${aiErr?.message || 'API error'}).*\n\n*Tip: Mention a PTT ID + dates (e.g. "Analyze 284108 last 14 days"), a Garmin GPX name, or ask to "Make PDF report".*`;
        }
      } else if (intent.type === 'general_qa') {
        replyText = `${factual}\n\n*Tip: You can ask me things like **"Analyze 284108 from 2026-11-01 to 2026-11-30"**, **"Analyze Garmin GPX"**, **"Make PDF report for 284108"**, or **"Show low battery transmitters"**.*`;
      }
      appendMessage({
        role: 'assistant',
        text: replyText,
        fleetSummary: fleet,
        metrics: [
          { label: 'Active', value: String(fleet.activeCount) },
          { label: 'Total PTTs', value: String(fleet.totalTransmitters) },
          { label: '24h Fixes', value: String(fleet.fixesLast24h) },
        ],
      });
    } catch (err: any) {
      appendMessage({
        role: 'assistant',
        text: `Could not complete analysis: ${err?.message || 'Unexpected error'}`,
      });
    } finally {
      setIsBusy(false);
    }
  };

  const handleQuickAnalyzeBird = async () => {
    if (!selectedPtt || isBusy) return;
    const s = new Date(`${startDateStr}T00:00:00.000Z`);
    const e = new Date(`${endDateStr}T23:59:59.999Z`);
    const label = `Analyze PTT ${selectedPtt} from ${startDateStr} to ${endDateStr}`;
    appendMessage({ role: 'user', text: label });
    setIsBusy(true);
    try {
      await runBirdTrackAnalysis(selectedPtt, s, e, label);
    } finally {
      setIsBusy(false);
    }
  };

  const handleQuickAnalyzeGpx = async () => {
    if (isBusy) return;
    const trk = garminTracks.find((t) => t.id === selectedGpxId) || garminTracks[0];
    const label = trk ? `Analyze Garmin GPX: ${trk.name}` : 'Analyze Garmin GPX';
    appendMessage({ role: 'user', text: label });
    setIsBusy(true);
    try {
      await runGarminTrackAnalysis(trk || '', label);
    } finally {
      setIsBusy(false);
    }
  };

  const handleQuickReport = async (fmt: 'pdf' | 'excel' | 'qgis') => {
    if (isWorking) return;
    if (fmt === 'qgis' && selectedPtt && reportScope !== 'gpx') {
      appendMessage({ role: 'user', text: `Produce QGIS Connect PDF map report for ${selectedPtt}` });
      startQgisPdfGeneration(selectedPtt);
      return;
    }
    const scopeText =
      reportScope === 'bird'
        ? `PTT ${selectedPtt}`
        : reportScope === 'gpx'
          ? 'Garmin GPX'
          : 'Fleet';
    appendMessage({ role: 'user', text: `Generate ${fmt.toUpperCase()} report for ${scopeText}` });
    setIsBusy(true);
    try {
      if (reportScope === 'bird' && selectedPtt) {
        const s = new Date(`${startDateStr}T00:00:00.000Z`);
        const e = new Date(`${endDateStr}T23:59:59.999Z`);
        await runBirdTrackAnalysis(selectedPtt, s, e, undefined, fmt);
      } else if (reportScope === 'gpx') {
        const trk = garminTracks.find((t) => t.id === selectedGpxId) || garminTracks[0];
        if (fmt === 'qgis') {
          setQgisConnectActiveTab('reports');
          setActiveTab('QGIS Connect');
          appendMessage({ role: 'assistant', text: 'Opened **QGIS Connect → Map Reports**.' });
        } else {
          await runGarminTrackAnalysis(trk || '', undefined, fmt);
        }
      } else {
        const fleet = buildFleetSummary({ transmitters, birds, alerts, positions });
        const md = formatFleetSummaryMarkdown(fleet);
        if (fmt === 'excel') exportFleetReportExcel(fleet, transmitters);
        else if (fmt === 'qgis') {
          setQgisConnectActiveTab('reports');
          setActiveTab('QGIS Connect');
        } else exportFleetReportPdf(fleet, md);
        appendMessage({
          role: 'assistant',
          text:
            fmt === 'qgis'
              ? `${md}\n\n*Opened **QGIS Connect → Map Reports**.*`
              : `${md}\n\n*Downloaded Fleet **${fmt.toUpperCase()}** report.*`,
          fleetSummary: fleet,
        });
      }
    } finally {
      setIsBusy(false);
    }
  };

  const handleGpxFilePicked = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || isBusy) return;
    appendMessage({ role: 'user', text: `Analyze uploaded GPX file: ${file.name}` });
    setIsBusy(true);
    try {
      const parsed = await parseGpxFile(file, garminTracks.length);
      await runGarminTrackAnalysis(parsed, `Analyze ${file.name}`, undefined, true);
    } catch (err: any) {
      appendMessage({
        role: 'assistant',
        text: `Failed to parse GPX file \`${file.name}\`: ${err?.message || 'Invalid XML/GPX'}`,
      });
    } finally {
      setIsBusy(false);
    }
  };

  const handleFlyToMap = (focus: NonNullable<ChatMessage['mapFocus']>) => {
    setSharedMapCenter([focus.lat, focus.lon]);
    setSharedMapZoom(focus.zoom || 11);
    if (focus.txId) setSelectedTransmitterIds([focus.txId]);
    setActiveTab('Live Tracking');
  };

  if (!isOpen) {
    return (
      <button
        type="button"
        onClick={() => setIsOpen(true)}
        className="fixed bottom-20 md:bottom-5 right-4 md:right-5 z-[1200] flex items-center gap-2.5 px-4 py-3 rounded-full bg-slate-900 hover:bg-slate-800 text-white shadow-2xl border border-brand-500/60 transition-all hover:scale-[1.03] active:scale-95 group"
        title="Open RAF AI Assistant"
      >
        <div className="w-7 h-7 rounded-full bg-brand-500/20 border border-brand-400/60 flex items-center justify-center text-brand-300">
          <Sparkles size={15} className="group-hover:rotate-12 transition-transform" />
        </div>
        <span className="text-xs font-bold tracking-wide">AI Assistant</span>
        <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
      </button>
    );
  }

  return (
    <div
      className={`fixed bottom-16 md:bottom-5 right-3 md:right-5 z-[1300] flex flex-col bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl shadow-2xl overflow-hidden transition-all duration-200 ${
        isExpanded
          ? 'w-[min(760px,calc(100vw-1.5rem))] h-[min(82vh,760px)]'
          : 'w-[min(430px,calc(100vw-1.5rem))] h-[min(76vh,640px)]'
      }`}
    >
      {/* Header */}
      <div className="bg-slate-900 text-white px-4 py-3 flex items-center justify-between border-b border-brand-500/40 shrink-0">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-xl bg-brand-500/20 border border-brand-400/50 flex items-center justify-center text-brand-300">
            <Bot size={18} />
          </div>
          <div>
            <div className="text-sm font-extrabold leading-tight flex items-center gap-2 flex-wrap">
              <span>RAF AI Assistant</span>
              {(aiSettings.savedKeys || []).length > 1 ? (
                <select
                  value={aiSettings.activeKeyId || ''}
                  onChange={(e) => {
                    if (e.target.value) handleSelectSavedKey(e.target.value);
                  }}
                  title="Switch active saved API key"
                  className="text-[9px] font-bold px-1.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 outline-none cursor-pointer max-w-[175px]"
                >
                  {aiSettings.savedKeys!.map((k) => (
                    <option key={k.id} value={k.id} className="bg-slate-900 text-white">
                      {k.label} ({k.model || k.provider})
                    </option>
                  ))}
                </select>
              ) : (
                <button
                  type="button"
                  onClick={() => setShowKeyConfig((v) => !v)}
                  className={`text-[9px] font-bold px-2 py-0.5 rounded-full ${
                    activeApiKey
                      ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                      : 'bg-brand-500/20 text-brand-200 border border-brand-400/40'
                  }`}
                  title="Configure AI Provider & Saved API Keys"
                >
                  {activeApiKey
                    ? `${activeProviderDef.label.replace('Google ', '').replace('Anthropic ', '').replace(' (OpenAI API)', '')} · ${activeModelName || 'Custom'}`
                    : 'Smart Telemetry Engine'}
                </button>
              )}
            </div>
            <p className="text-[10px] text-slate-400">Tracks, Garmin GPX &amp; Instant Reports</p>
          </div>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setShowKeyConfig((v) => !v)}
            className={`p-1.5 rounded-lg transition-colors ${
              showKeyConfig ? 'bg-brand-500 text-slate-950' : 'text-slate-300 hover:bg-slate-800'
            }`}
            title="AI Models & API Keys"
          >
            <KeyRound size={15} />
          </button>
          <button
            type="button"
            onClick={() => setIsExpanded((v) => !v)}
            className="p-1.5 rounded-lg text-slate-300 hover:bg-slate-800 transition-colors"
            title={isExpanded ? 'Compact size' : 'Expand assistant'}
          >
            {isExpanded ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
          </button>
          <button
            type="button"
            onClick={() =>
              setMessages([
                {
                  id: 'reset',
                  role: 'assistant',
                  timestamp: new Date().toISOString(),
                  text: 'Chat cleared. Ask me to analyze a bird track, inspect a Garmin GPX track, or generate a report.',
                },
              ])
            }
            className="p-1.5 rounded-lg text-slate-300 hover:bg-slate-800 transition-colors"
            title="Clear conversation"
          >
            <Trash2 size={15} />
          </button>
          <button
            type="button"
            onClick={() => setIsOpen(false)}
            className="p-1.5 rounded-lg text-slate-300 hover:bg-red-500/20 hover:text-red-300 transition-colors"
            title="Close AI Assistant"
          >
            <X size={16} />
          </button>
        </div>
      </div>

      {/* AI Provider, Model & Saved API Keys Vault Panel */}
      {showKeyConfig && (
        <div className="px-3 py-2.5 bg-slate-50 dark:bg-slate-800 border-b border-slate-200 dark:border-slate-700 text-xs shrink-0 space-y-2 max-h-[340px] overflow-y-auto">
          <div className="flex items-center justify-between font-bold text-slate-700 dark:text-slate-200 gap-2">
            <span>AI Provider &amp; API Key Vault</span>
            <div className="flex items-center gap-1.5">
              {keySaveStatus ? (
                <span
                  className={`text-[10px] font-semibold flex items-center gap-1 ${
                    keySaveStatus.tone === 'ok'
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : keySaveStatus.tone === 'err'
                        ? 'text-red-600 dark:text-red-400'
                        : 'text-amber-600 dark:text-amber-400'
                  }`}
                >
                  {keySaveStatus.tone === 'ok' && <CheckCircle2 size={11} />}
                  {keySaveStatus.text}
                </span>
              ) : (
                <span className="text-[10px] font-normal text-slate-500 dark:text-slate-400">
                  Telemetry works even without key
                </span>
              )}
            </div>
          </div>

          {/* Saved API Keys Switcher (every introduced key is kept here) */}
          {(aiSettings.savedKeys || []).length > 0 && (
            <div className="bg-white dark:bg-slate-900/80 border border-slate-200 dark:border-slate-700 rounded-xl p-2 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                  Saved API Keys ({aiSettings.savedKeys!.length}) — Click to Switch
                </span>
                <button
                  type="button"
                  onClick={handleStartNewKeyDraft}
                  className="px-2 py-0.5 rounded-md bg-brand-50 hover:bg-brand-100 dark:bg-brand-500/20 text-brand-700 dark:text-brand-300 text-[10px] font-bold flex items-center gap-1"
                >
                  <Plus size={10} /> Add New Key
                </button>
              </div>
              <div className="space-y-1 max-h-28 overflow-y-auto pr-0.5">
                {aiSettings.savedKeys!.map((entry) => {
                  const isActive =
                    aiSettings.activeKeyId === entry.id ||
                    (aiSettings.activeProvider === entry.provider &&
                      (aiSettings.keys[entry.provider] || '').trim() === entry.apiKey);
                  return (
                    <div
                      key={entry.id}
                      className={`flex items-center gap-1.5 px-2 py-1 rounded-lg border transition-colors ${
                        isActive
                          ? 'bg-emerald-50/90 dark:bg-emerald-900/25 border-emerald-400 dark:border-emerald-700'
                          : 'bg-slate-50 dark:bg-slate-800/70 border-slate-200 dark:border-slate-700 hover:border-brand-400'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => handleSelectSavedKey(entry.id)}
                        className="flex-1 min-w-0 flex items-center justify-between gap-2 text-left"
                        title={`Switch active key to ${entry.label}`}
                      >
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span
                            className={`w-2 h-2 rounded-full shrink-0 ${
                              isActive ? 'bg-emerald-500' : 'bg-slate-300 dark:bg-slate-600'
                            }`}
                          />
                          <span className="text-[11px] font-bold text-slate-800 dark:text-slate-100 truncate">
                            {entry.label}
                          </span>
                          <span className="text-[9px] px-1.5 py-0.5 rounded bg-slate-200/70 dark:bg-slate-700 text-slate-600 dark:text-slate-300 font-semibold uppercase shrink-0">
                            {entry.provider}
                          </span>
                        </div>
                        <span className="text-[10px] font-mono text-slate-500 dark:text-slate-400 shrink-0">
                          {maskApiKey(entry.apiKey)}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteSavedKey(entry.id)}
                        className="p-1 rounded text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-900/30 shrink-0"
                        title={`Delete saved key "${entry.label}"`}
                      >
                        <Trash2 size={11} />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Provider Switcher Chips */}
          <div className="flex flex-wrap gap-1">
            {AI_PROVIDERS.map((prov) => {
              const isCurrent = aiSettings.activeProvider === prov.id;
              const hasKey =
                Boolean((aiSettings.keys[prov.id] || '').trim()) ||
                (aiSettings.savedKeys || []).some((k) => k.provider === prov.id) ||
                (prov.id === 'gemini' && Boolean(envGeminiKey));
              return (
                <button
                  key={prov.id}
                  type="button"
                  onClick={() => {
                    const provId = prov.id as AiProviderId;
                    const next = updateAiSettings((prev) => {
                      const fallbackSaved = (prev.savedKeys || []).find((k) => k.provider === provId);
                      const resolvedKey = (prev.keys[provId] || fallbackSaved?.apiKey || '').trim();
                      return {
                        ...prev,
                        activeProvider: provId,
                        activeKeyId: fallbackSaved?.id,
                        keys: resolvedKey ? { ...prev.keys, [provId]: resolvedKey } : prev.keys,
                      };
                    });
                    const matchingEntry = (next.savedKeys || []).find((k) => k.provider === provId);
                    setKeyInputDraft(next.keys[provId] || matchingEntry?.apiKey || '');
                    setKeyLabelDraft(matchingEntry?.label || '');
                  }}
                  className={`px-2 py-1 rounded-lg text-[10px] font-bold flex items-center gap-1 border transition-colors ${
                    isCurrent
                      ? 'bg-slate-900 text-white border-slate-900 dark:bg-brand-600 dark:border-brand-500'
                      : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-600 hover:border-brand-400'
                  }`}
                >
                  {hasKey && <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />}
                  <span>{prov.label.replace('Google ', '').replace('Anthropic ', '').replace(' (OpenAI API)', '')}</span>
                </button>
              );
            })}
          </div>

          {/* Model Selection / Custom Model Input */}
          <div className="flex items-center gap-1.5">
            {activeProviderDef.defaultModels.length > 0 && (
              <select
                value={
                  activeProviderDef.defaultModels.includes(activeModelName)
                    ? activeModelName
                    : '__custom__'
                }
                onChange={(e) => {
                  const val = e.target.value;
                  if (val === '__custom__') return;
                  updateAiSettings((prev) => ({
                    ...prev,
                    models: { ...prev.models, [prev.activeProvider]: val },
                    updatedAt: Date.now(),
                  }));
                }}
                className="w-40 px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-[11px] font-semibold text-slate-800 dark:text-slate-100"
              >
                {activeProviderDef.defaultModels.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
                <option value="__custom__">Custom model...</option>
              </select>
            )}
            <input
              type="text"
              value={aiSettings.models[aiSettings.activeProvider] ?? activeModelName}
              onChange={(e) => {
                const val = e.target.value;
                updateAiSettings((prev) => ({
                  ...prev,
                  models: { ...prev.models, [prev.activeProvider]: val },
                  updatedAt: Date.now(),
                }));
              }}
              placeholder="Model ID (e.g. gpt-4o, claude-sonnet-4...)"
              className="flex-1 min-w-0 px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-[11px] text-slate-800 dark:text-slate-100 outline-none focus:ring-2 focus:ring-brand-500"
            />
          </div>

          {/* Base URL for Custom OpenAI-compatible provider */}
          {aiSettings.activeProvider === 'custom' && (
            <input
              type="text"
              value={aiSettings.customBaseUrl || ''}
              onChange={(e) => {
                const val = e.target.value;
                updateAiSettings((prev) => ({ ...prev, customBaseUrl: val, updatedAt: Date.now() }));
              }}
              placeholder="Base URL (e.g. https://api.groq.com/openai/v1 or http://localhost:11434/v1)"
              className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-[11px] text-slate-800 dark:text-slate-100 outline-none focus:ring-2 focus:ring-brand-500"
            />
          )}

          {/* Key Label + API Key Input with Auto-Save + Explicit Save Key */}
          <div className="space-y-1.5">
            <input
              type="text"
              value={keyLabelDraft}
              onChange={(e) => setKeyLabelDraft(e.target.value)}
              placeholder={`Optional Key Label (e.g. ${activeProviderDef.label.split(' ')[0]} Work Key)`}
              className="w-full px-2.5 py-1 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-[11px] text-slate-800 dark:text-slate-100 outline-none focus:ring-2 focus:ring-brand-500"
            />
            <div className="flex items-center gap-1.5">
              <div className="relative flex-1 min-w-0">
                <input
                  type={showRawKey ? 'text' : 'password'}
                  value={keyInputDraft}
                  onChange={(e) => {
                    const val = e.target.value;
                    setKeyInputDraft(val);
                    updateAiSettings((prev) => ({
                      ...prev,
                      keys: { ...prev.keys, [prev.activeProvider]: val },
                      updatedAt: Date.now(),
                    }));
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void commitKeyToVault(keyInputDraft, keyLabelDraft);
                    }
                  }}
                  onBlur={() => {
                    if (keyInputDraft.trim().length >= 16) {
                      void commitKeyToVault(keyInputDraft, keyLabelDraft);
                    }
                  }}
                  placeholder={`Paste ${activeProviderDef.label} API key...`}
                  className="w-full pl-2.5 pr-8 py-1.5 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-xs text-slate-800 dark:text-slate-100 outline-none focus:ring-2 focus:ring-brand-500"
                />
                <button
                  type="button"
                  onClick={() => setShowRawKey((v) => !v)}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                  title={showRawKey ? 'Hide key' : 'Show key'}
                >
                  {showRawKey ? <EyeOff size={13} /> : <Eye size={13} />}
                </button>
              </div>
              <button
                type="button"
                onClick={() => void commitKeyToVault(keyInputDraft, keyLabelDraft)}
                className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold flex items-center gap-1 shrink-0"
                title="Save key to persistent vault"
              >
                <Check size={12} /> Save Key
              </button>
              <button
                type="button"
                onClick={() => setShowKeyConfig(false)}
                className="px-2 py-1.5 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 text-[11px] font-bold"
                title="Close panel"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Quick Action Builder Bar */}
      <div className="px-3 py-2 bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-700 shrink-0 space-y-2">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setQuickTab('bird')}
            className={`flex-1 py-1 px-2 rounded-lg text-[11px] font-bold flex items-center justify-center gap-1 transition-colors ${
              quickTab === 'bird'
                ? 'bg-white dark:bg-slate-900 text-brand-700 dark:text-brand-300 shadow-sm border border-brand-200 dark:border-brand-800'
                : 'text-slate-500 hover:text-slate-800 dark:text-slate-400'
            }`}
          >
            <Radio size={12} /> Bird Track
          </button>
          <button
            type="button"
            onClick={() => setQuickTab('gpx')}
            className={`flex-1 py-1 px-2 rounded-lg text-[11px] font-bold flex items-center justify-center gap-1 transition-colors ${
              quickTab === 'gpx'
                ? 'bg-white dark:bg-slate-900 text-orange-600 dark:text-orange-300 shadow-sm border border-orange-200 dark:border-orange-800'
                : 'text-slate-500 hover:text-slate-800 dark:text-slate-400'
            }`}
          >
            <Route size={12} /> Garmin GPX
          </button>
          <button
            type="button"
            onClick={() => setQuickTab('report')}
            className={`flex-1 py-1 px-2 rounded-lg text-[11px] font-bold flex items-center justify-center gap-1 transition-colors ${
              quickTab === 'report'
                ? 'bg-white dark:bg-slate-900 text-emerald-700 dark:text-emerald-300 shadow-sm border border-emerald-200 dark:border-emerald-800'
                : 'text-slate-500 hover:text-slate-800 dark:text-slate-400'
            }`}
          >
            <FileText size={12} /> Make Report
          </button>
        </div>

        {quickTab === 'bird' && (
          <div className="space-y-1.5">
            <div className="flex gap-1.5">
              <select
                value={selectedPtt}
                onChange={(e) => setSelectedPtt(e.target.value)}
                className="flex-1 min-w-0 px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-800 dark:text-slate-100"
              >
                {sortedTransmitters.map((t) => {
                  const b = findBirdForTransmitter(birds, t.bird_id);
                  return (
                    <option key={t.id || t.platform_id} value={normalizePttId(t.platform_id)}>
                      {t.platform_id} {b ? `(${b.ring_id})` : ''}
                    </option>
                  );
                })}
              </select>
              <button
                type="button"
                onClick={() => applyDatePreset(7)}
                className="px-2 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-600 text-[10px] font-bold text-slate-600 dark:text-slate-300 hover:border-brand-400"
              >
                7D
              </button>
              <button
                type="button"
                onClick={() => applyDatePreset(30)}
                className="px-2 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-600 text-[10px] font-bold text-slate-600 dark:text-slate-300 hover:border-brand-400"
              >
                30D
              </button>
            </div>
            <div className="flex items-center gap-1.5">
              <Calendar size={12} className="text-slate-400 shrink-0" />
              <input
                type="date"
                value={startDateStr}
                onChange={(e) => setStartDateStr(e.target.value)}
                className="flex-1 min-w-0 px-1.5 py-1 rounded-lg border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-900 text-[11px] text-slate-700 dark:text-slate-200"
              />
              <span className="text-[10px] text-slate-400">to</span>
              <input
                type="date"
                value={endDateStr}
                onChange={(e) => setEndDateStr(e.target.value)}
                className="flex-1 min-w-0 px-1.5 py-1 rounded-lg border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-900 text-[11px] text-slate-700 dark:text-slate-200"
              />
              <button
                type="button"
                onClick={handleQuickAnalyzeBird}
                disabled={!selectedPtt || isBusy}
                className="px-2.5 py-1 rounded-lg bg-brand-600 hover:bg-brand-700 disabled:opacity-50 text-white text-[11px] font-bold shrink-0"
              >
                Analyze
              </button>
            </div>
          </div>
        )}

        {quickTab === 'gpx' && (
          <div className="flex items-center gap-1.5">
            <select
              value={selectedGpxId}
              onChange={(e) => setSelectedGpxId(e.target.value)}
              className="flex-1 min-w-0 px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-800 dark:text-slate-100"
            >
              {garminTracks.length === 0 ? (
                <option value="">No saved GPX tracks (upload .gpx →)</option>
              ) : (
                garminTracks.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} ({t.distanceKm} km)
                  </option>
                ))
              )}
            </select>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-900 text-[11px] font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-100 shrink-0"
              title="Upload a .gpx file to analyze"
            >
              + GPX
            </button>
            <button
              type="button"
              onClick={handleQuickAnalyzeGpx}
              disabled={garminTracks.length === 0 || isBusy}
              className="px-2.5 py-1.5 rounded-lg bg-orange-600 hover:bg-orange-700 disabled:opacity-50 text-white text-[11px] font-bold shrink-0"
            >
              Analyze
            </button>
          </div>
        )}

        {quickTab === 'report' && (
          <div className="flex items-center gap-1.5 flex-wrap">
            <select
              value={reportScope}
              onChange={(e) => setReportScope(e.target.value as 'fleet' | 'bird' | 'gpx')}
              className="flex-1 min-w-[120px] px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-800 dark:text-slate-100"
            >
              <option value="fleet">Whole Fleet Summary</option>
              <option value="bird">Selected Bird ({selectedPtt || 'None'})</option>
              <option value="gpx">Garmin GPX Track</option>
            </select>
            <button
              type="button"
              onClick={() => handleQuickReport('pdf')}
              disabled={isWorking}
              className="px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-[11px] font-bold flex items-center gap-1"
            >
              <Download size={12} /> PDF
            </button>
            <button
              type="button"
              onClick={() => handleQuickReport('excel')}
              disabled={isWorking}
              className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-[11px] font-bold flex items-center gap-1"
            >
              <FileSpreadsheet size={12} /> Excel
            </button>
            <button
              type="button"
              onClick={() => handleQuickReport('qgis')}
              disabled={isWorking}
              className="px-2.5 py-1.5 rounded-lg bg-brand-600 hover:bg-brand-700 disabled:opacity-50 text-white text-[11px] font-bold"
              title="Produce full QGIS Connect Map Report PDF"
            >
              QGIS PDF
            </button>
          </div>
        )}
      </div>

      {/* Chat Messages */}
      <div className="flex-1 overflow-y-auto px-3 py-3 space-y-3 bg-slate-50/50 dark:bg-slate-950/40 custom-scrollbar">
        {messages.map((msg) => (
          <div
            key={msg.id}
            className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
          >
            <div
              className={`max-w-[92%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed shadow-sm ${
                msg.role === 'user'
                  ? 'bg-slate-900 text-white rounded-br-sm'
                  : 'bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 border border-slate-200/80 dark:border-slate-700 rounded-bl-sm'
              }`}
            >
              {msg.metrics && msg.metrics.length > 0 && (
                <div className="flex flex-wrap gap-1.5 mb-2 pb-2 border-b border-slate-100 dark:border-slate-700">
                  {msg.metrics.map((m) => (
                    <div
                      key={m.label}
                      className="px-2 py-0.5 rounded-md bg-brand-50 dark:bg-brand-900/30 border border-brand-200/70 dark:border-brand-800/50 text-[10px]"
                    >
                      <span className="text-slate-500 dark:text-slate-400">{m.label}: </span>
                      <strong className="text-brand-800 dark:text-brand-200">{m.value}</strong>
                    </div>
                  ))}
                </div>
              )}

              <div className="prose prose-xs dark:prose-invert max-w-none [&_h3]:text-sm [&_h3]:font-extrabold [&_h3]:mb-1 [&_h4]:text-xs [&_h4]:font-bold [&_h4]:mt-2 [&_h4]:mb-1 [&_ul]:my-1 [&_li]:my-0.5">
                <ReactMarkdown>{msg.text}</ReactMarkdown>
              </div>

              {/* App Action Confirmation Card (Add / Update / Delete / Assign / Resolve) */}
              {msg.pendingAction && (
                <div className="mt-2.5 pt-2 border-t border-slate-100 dark:border-slate-700 space-y-2">
                  {msg.actionStatus === 'pending' && (
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <button
                        type="button"
                        onClick={() => executeAppAction(msg.id, msg.pendingAction!)}
                        className={`px-2.5 py-1 rounded-lg text-white text-[10px] font-bold flex items-center gap-1 ${
                          msg.pendingAction.destructive
                            ? 'bg-red-600 hover:bg-red-700'
                            : 'bg-emerald-600 hover:bg-emerald-700'
                        }`}
                      >
                        <Check size={11} />
                        {msg.pendingAction.destructive ? 'Confirm Delete' : 'Confirm & Apply'}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setMessages((prev) =>
                            prev.map((m) => (m.id === msg.id ? { ...m, actionStatus: 'cancelled' } : m))
                          )
                        }
                        className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-600 bg-slate-50 dark:bg-slate-700 text-slate-600 dark:text-slate-200 text-[10px] font-bold"
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                  {msg.actionStatus === 'applying' && (
                    <span className="inline-flex items-center gap-1 text-[10px] font-bold text-brand-600">
                      <Loader2 size={11} className="animate-spin" /> Applying action...
                    </span>
                  )}
                  {msg.actionStatus === 'applied' && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-300 text-[10px] font-bold border border-emerald-200 dark:border-emerald-800">
                      <Check size={11} /> {msg.actionFeedback || 'Applied'}
                    </span>
                  )}
                  {msg.actionStatus === 'cancelled' && (
                    <span className="inline-block px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-700 text-slate-500 text-[10px] font-semibold">
                      Cancelled
                    </span>
                  )}
                  {msg.actionStatus === 'error' && (
                    <span className="inline-block px-2 py-0.5 rounded-md bg-red-50 dark:bg-red-900/30 text-red-600 dark:text-red-300 text-[10px] font-bold border border-red-200 dark:border-red-800">
                      {msg.actionFeedback || 'Failed'}
                    </span>
                  )}
                </div>
              )}

              {/* Interactive QGIS Zone / Multi-ID / Cover Selector */}
              {msg.qgisPromptConfig && (
                <QgisPromptConfigCard
                  initialIds={msg.qgisPromptConfig.initialIds}
                  defaultZoneId={msg.qgisPromptConfig.zoneId}
                  defaultIncludeCover={msg.qgisPromptConfig.includeCover}
                  submitted={msg.qgisPromptConfig.submitted}
                  transmitters={transmitters}
                  onSubmit={(opts) =>
                    startQgisQueueJob({
                      ...opts,
                      sourceMsgId: msg.id,
                    })
                  }
                />
              )}

              {/* QGIS Connect PDF Map Report Result Card */}
              {msg.qgisPdfResult && (
                <div className="mt-2.5 pt-2 border-t border-slate-100 dark:border-slate-700 flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      triggerBlobDownload(msg.qgisPdfResult!.blobUrl, msg.qgisPdfResult!.fileName)
                    }
                    className="px-2.5 py-1 rounded-lg bg-brand-600 hover:bg-brand-700 text-white text-[10px] font-bold flex items-center gap-1"
                  >
                    <Download size={11} /> Download QGIS Map PDF ({msg.qgisPdfResult.sizeKb} KB)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedTransmitterIds([msg.qgisPdfResult!.pttId]);
                      setQgisConnectActiveTab('reports');
                      setActiveTab('QGIS Connect');
                    }}
                    className="px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200 text-[10px] font-bold"
                  >
                    Open in QGIS Studio
                  </button>
                </div>
              )}

              {/* Multiple Individual QGIS PDF Results */}
              {msg.qgisPdfResults && msg.qgisPdfResults.length > 0 && (
                <div className="mt-2.5 pt-2 border-t border-slate-100 dark:border-slate-700 flex flex-wrap gap-1.5">
                  {msg.qgisPdfResults.map((res) => (
                    <button
                      key={res.fileName}
                      type="button"
                      onClick={() => triggerBlobDownload(res.blobUrl, res.fileName)}
                      className="px-2 py-1 rounded-lg bg-brand-600 hover:bg-brand-700 text-white text-[10px] font-bold flex items-center gap-1"
                    >
                      <Download size={10} /> {res.pttId} ({res.sizeKb} KB)
                    </button>
                  ))}
                </div>
              )}

              {/* Action Buttons on Bot Reply */}
              {msg.role === 'assistant' &&
                (msg.birdAnalysis || msg.gpxAnalysis || msg.fleetSummary || msg.mapFocus) && (
                  <div className="mt-2.5 pt-2 border-t border-slate-100 dark:border-slate-700 flex flex-wrap gap-1.5">
                    {msg.mapFocus && (
                      <button
                        type="button"
                        onClick={() => handleFlyToMap(msg.mapFocus!)}
                        className="px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-slate-700 dark:hover:bg-slate-600 text-slate-800 dark:text-slate-100 text-[10px] font-bold flex items-center gap-1"
                      >
                        <MapPin size={11} className="text-brand-600 dark:text-brand-400" /> Live Map
                      </button>
                    )}

                    {msg.birdAnalysis && (
                      <>
                        <button
                          type="button"
                          onClick={() => exportBirdTrackPdf(msg.birdAnalysis!, msg.text)}
                          className="px-2 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-[10px] font-bold flex items-center gap-1"
                        >
                          <Download size={11} /> PDF
                        </button>
                        <button
                          type="button"
                          onClick={() => exportBirdTrackExcel(msg.birdAnalysis!)}
                          className="px-2 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[10px] font-bold flex items-center gap-1"
                        >
                          <FileSpreadsheet size={11} /> Excel
                        </button>
                        <button
                          type="button"
                          onClick={() => startQgisPdfGeneration(msg.birdAnalysis!.platformId)}
                          disabled={isWorking}
                          className="px-2 py-1 rounded-lg bg-brand-600 hover:bg-brand-700 disabled:opacity-50 text-white text-[10px] font-bold flex items-center gap-1"
                        >
                          <FileText size={11} /> QGIS PDF
                        </button>
                      </>
                    )}

                    {msg.gpxAnalysis && (
                      <>
                        <button
                          type="button"
                          onClick={() => exportGpxAnalysisPdf(msg.gpxAnalysis!, msg.text)}
                          className="px-2 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-[10px] font-bold flex items-center gap-1"
                        >
                          <Download size={11} /> PDF
                        </button>
                        <button
                          type="button"
                          onClick={() => exportGpxAnalysisExcel(msg.gpxAnalysis!)}
                          className="px-2 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[10px] font-bold flex items-center gap-1"
                        >
                          <FileSpreadsheet size={11} /> Excel
                        </button>
                        {msg.rawUploadedTrack && (
                          <button
                            type="button"
                            onClick={async () => {
                              await addGarminTrack(msg.rawUploadedTrack!);
                              setActiveTab('Live Tracking');
                            }}
                            className="px-2 py-1 rounded-lg bg-orange-600 hover:bg-orange-700 text-white text-[10px] font-bold"
                          >
                            Save GPX to Map
                          </button>
                        )}
                      </>
                    )}

                    {msg.fleetSummary && (
                      <>
                        <button
                          type="button"
                          onClick={() => exportFleetReportPdf(msg.fleetSummary!, msg.text)}
                          className="px-2 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-[10px] font-bold flex items-center gap-1"
                        >
                          <Download size={11} /> Fleet PDF
                        </button>
                        <button
                          type="button"
                          onClick={() => exportFleetReportExcel(msg.fleetSummary!, transmitters)}
                          className="px-2 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[10px] font-bold flex items-center gap-1"
                        >
                          <FileSpreadsheet size={11} /> Fleet Excel
                        </button>
                      </>
                    )}
                  </div>
                )}
            </div>
          </div>
        ))}

        {isWorking && (
          <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 px-2">
            <Loader2 size={14} className="animate-spin text-brand-600" />
            <span>
              {qgisQueueJob
                ? `Rendering QGIS Connect Map Report PDF (${qgisQueueJob.currentIndex + 1}/${qgisQueueJob.queue.length}: ${qgisQueueJob.queue[qgisQueueJob.currentIndex]})...`
                : isFinalizingQgis
                  ? 'Rendering Official Cover Page & assembling PDF...'
                  : 'Analyzing telemetry & generating insights...'}
            </span>
          </div>
        )}
        <div ref={scrollEndRef} />
      </div>

      {/* Off-screen QGIS Connect Map Report Renderer (active only during AI PDF job) */}
      {qgisQueueJob && (
        <div
          aria-hidden="true"
          style={{
            position: 'fixed',
            left: '-12000px',
            top: 0,
            width: '1200px',
            height: '960px',
            overflow: 'hidden',
            opacity: 0.01,
            pointerEvents: 'none',
            zIndex: -1,
          }}
        >
          <React.Suspense fallback={null}>
            <LazyCustomMapProductionReport
              key={`${qgisQueueJob.jobKey}-${qgisQueueJob.currentIndex}-${qgisQueueJob.queue[qgisQueueJob.currentIndex]}`}
              autoGenerateForId={qgisQueueJob.queue[qgisQueueJob.currentIndex]}
              onAutoPdfReady={handleAutoQgisReady}
              onAutoPdfError={handleAutoQgisError}
            />
          </React.Suspense>
        </div>
      )}

      {/* Off-screen Official CoverPage Renderer (active briefly while assembling PDF cover) */}
      {qgisCoverRender && (
        <div
          aria-hidden="true"
          style={{
            position: 'fixed',
            left: '-12000px',
            top: 0,
            width: '1122px',
            height: '885px',
            overflow: 'hidden',
            pointerEvents: 'none',
            zIndex: -1,
          }}
        >
          <CoverPage
            ref={qgisCoverRef}
            title={qgisCoverRender.title}
            issueDate={qgisCoverRender.issueDate}
            pageCount={qgisCoverRender.pageCount}
            pages={qgisCoverRender.pages}
            category={qgisCoverRender.category}
            language="en"
            activeBirdId={qgisCoverRender.activeBirdId}
            activeBirdRegion={qgisCoverRender.activeBirdRegion}
            activeBirdLocation={qgisCoverRender.activeBirdLocation}
            isEditable={false}
          />
        </div>
      )}

      {/* Quick Prompt Suggestions */}
      <div className="px-3 py-1.5 bg-white dark:bg-slate-900 border-t border-slate-100 dark:border-slate-800 flex items-center gap-1.5 overflow-x-auto scrollbar-hide shrink-0">
        {[
          { label: 'QGIS PDF', prompt: selectedPtt ? `QGIS PDF ${selectedPtt}` : 'Produce QGIS map reports' },
          { label: 'Fleet Summary', prompt: 'Show fleet summary' },
          { label: 'Low Battery', prompt: 'Show low battery transmitters' },
          { label: 'Active Alerts', prompt: 'Show active alerts' },
        ].map((chip) => (
          <button
            key={chip.label}
            type="button"
            onClick={() => handlePromptSubmit(chip.prompt)}
            disabled={isWorking}
            className="px-2.5 py-1 rounded-full bg-slate-100 hover:bg-brand-50 dark:bg-slate-800 dark:hover:bg-slate-700 text-[10px] font-bold text-slate-700 dark:text-slate-300 border border-slate-200/80 dark:border-slate-700 whitespace-nowrap transition-colors"
          >
            {chip.label}
          </button>
        ))}
      </div>

      {/* Composer */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          handlePromptSubmit();
        }}
        className="p-2.5 bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-700 flex items-center gap-2 shrink-0"
      >
        <input
          ref={fileInputRef}
          type="file"
          accept=".gpx,application/gpx+xml,text/xml"
          className="hidden"
          onChange={handleGpxFilePicked}
        />
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          disabled={isWorking}
          className="p-2 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-orange-600 hover:bg-orange-50 dark:hover:bg-slate-800 transition-colors shrink-0"
          title="Attach Garmin .gpx file to analyze"
        >
          <Paperclip size={16} />
        </button>
        <input
          type="text"
          value={inputText}
          onChange={(e) => setInputText(e.target.value)}
          placeholder="Ask AI: 'QGIS PDF 284108', 'Add PTT 299100', 'Update 284108 status Static test'..."
          className="flex-1 min-w-0 px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 border border-transparent focus:border-brand-400 text-xs text-slate-800 dark:text-slate-100 outline-none"
        />
        <button
          type="submit"
          disabled={!inputText.trim() || isWorking}
          className="p-2 rounded-xl bg-brand-600 hover:bg-brand-700 disabled:opacity-40 text-white transition-colors shrink-0"
          title="Send"
        >
          <Send size={16} />
        </button>
      </form>
    </div>
  );
};
