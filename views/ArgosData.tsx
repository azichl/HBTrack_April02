import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useAppStore } from '../store/appStore';
import { Download, Search, Trash2, Database, ChevronLeft, ChevronRight, RefreshCw, Loader2, Filter, X, Save, Plus, Layers, ShieldCheck, AlertTriangle } from 'lucide-react';
import { exportToCSV } from '../utils/csvExport';
import { useSortableTable, SortableHeader } from '../components/TableComponents';
import { BulkActionsToolbar } from '../components/BulkActionsToolbar';
import { formatDateTime, formatUtcDateTime, normalizePttId, safeParseTimestamp, isValidCoordinate } from '../utils/formatting';
import { buildFixes, fixId, parseUtc, type RawFix, type Fix } from '../utils/positionsEngine';
import { loadDatabaseManagerRecords, clearAllTrackingData, deleteCoordinateRecord, getArgosTransmitterIds, saveDocument, bulkDeleteRecords, bulkUpdateRecords, clearTransmitterHistoryCache } from '../services/firestoreService';
import {
  DatabaseAdvancedFilter,
  filterDatabaseRecords,
  getDefaultDatabaseFilter,
  HistoryPreset,
  isDefaultDatabaseFilter,
  LocationAccuracyFilter,
  LocationTypeFilter,
  parseDeviceIdsInput,
  resolveDatabaseWindow,
} from '../src/utils/databaseManagerFilter';
import { KNOWN_CLS_RAW_LOCATION_DATES } from '../services/argosService';
import { CustomSelect } from '../components/CustomSelect';
import Draggable from 'react-draggable';
const DraggableComponent = Draggable as any;
import { ArgosMessage } from '../types';

type CollectionMode = 'argos_positions' | 'positions' | 'all';
type DateRangeType = 'latest' | '7d' | '30d' | 'custom';

export const ArgosData = () => {
  const { 
    timeZone,
    transmitters: storeTransmitters = [],
    isArgosModalOpen: isModalOpen,
    setIsArgosModalOpen: setIsModalOpen,
    editingRecordId,
    setEditingRecordId
  } = useAppStore();

  const [formData, setFormData] = useState<Partial<ArgosMessage>>({});
  const nodeRef = useRef<HTMLDivElement>(null);

  // Data state — loaded directly, not from store
  const [allData, setAllData] = useState<any[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  // Collection mode
  const [collectionMode, setCollectionMode] = useState<CollectionMode>('all');

  // Pagination & Filtering state
  type QualityFilterType = 'accepted' | 'all' | 'high' | 'medium' | 'degraded' | 'rejected';
  const [qualityFilter, setQualityFilter] = useState<QualityFilterType>('accepted');
  const [rejectReasonFilter, setRejectReasonFilter] = useState<string>('all');
  const [currentPageIndex, setCurrentPageIndex] = useState(0);
  const [searchQuery, setSearchQuery] = useState('');
  const [platformFilter, setPlatformFilter] = useState('');
  const [availablePlatforms, setAvailablePlatforms] = useState<string[]>([]);
  const [rowsPerPage, setRowsPerPage] = useState(100);

  // Clear Tracking Data Modal State
  const [isClearModalOpen, setIsClearModalOpen] = useState(false);
  const [isClearing, setIsClearing] = useState(false);
  const [clearProgress, setClearProgress] = useState<string>('');
  const [clearScope, setClearScope] = useState<'all' | 'argos_positions' | 'positions'>('all');

  // Advanced Filter State: defaults to Last 24h; draftFilter changes do NOT fetch until Apply is clicked
  const [isFilterOpen, setFilterOpen] = useState(false);
  const [appliedFilter, setAppliedFilter] = useState<DatabaseAdvancedFilter>(() => getDefaultDatabaseFilter());
  const [draftFilter, setDraftFilter] = useState<DatabaseAdvancedFilter>(() => getDefaultDatabaseFilter());
  const [deviceSearchQuery, setDeviceSearchQuery] = useState('');

  const activeWindowInfo = resolveDatabaseWindow(appliedFilter);
  const isDefault24h = isDefaultDatabaseFilter(appliedFilter);

  // Merge available transmitter IDs from loaded store transmitters immediately (no full DB scan)
  useEffect(() => {
    const fromStore = (storeTransmitters || [])
      .map((t: any) => normalizePttId(String(t.platform_id || t.id || '')))
      .filter(Boolean);
    if (fromStore.length > 0) {
      setAvailablePlatforms((prev) => Array.from(new Set([...prev, ...fromStore])).sort());
    }
  }, [storeTransmitters]);

  // Load bounded data from Firebase (defaults to Last 24h or exact user-applied Advanced Filters)
  const loadData = useCallback(async () => {
    setIsLoading(true);
    try {
      const windowBounds = resolveDatabaseWindow(appliedFilter);
      let data = await loadDatabaseManagerRecords({
        collectionMode,
        latestOnly: windowBounds.latestOnly,
        startDate: windowBounds.startDate,
        endDate: windowBounds.endDate,
        transmitterIds: appliedFilter.selectedTransmitterIds,
      });

      // Defensive client-side platform filter in case mixed numeric/string IDs returned
      if (appliedFilter.selectedTransmitterIds.length > 0) {
        const idSet = new Set(appliedFilter.selectedTransmitterIds.map((id) => normalizePttId(id)));
        data = data.filter((d) => idSet.has(normalizePttId(String(d.platformId || d.transmitter_id || ''))));
      }

      // Build canonical fixes using positionsEngine
      const rawFixes: RawFix[] = [];
      const fixToRawDocsMap = new Map<string, { col: string; realId: string; platformId: string; timestamp: string }[]>();

      data.forEach(d => {
        const rawLc = String(d.locationClass || d.lc || '').trim();
        const latNum = Number(d.lat !== undefined ? d.lat : d.latitude);
        const lonNum = Number(d.lon !== undefined ? d.lon : d.longitude);
        if (isNaN(latNum) || isNaN(lonNum)) return;

        const rawLocType = String(d.locationType || '').toUpperCase();
        const isGps = rawLocType.includes('GPS') || (!d.locationType && (!rawLc || rawLc === 'GPS'));
        const locationType: 'GPS' | 'DOPPLER' = isGps ? 'GPS' : 'DOPPLER';
        const locationClass = isGps ? null : (rawLc !== 'GPS' && rawLc ? rawLc : 'Z');
        const errorRadiusM = isGps ? 0 : (typeof d.errorRadiusM === 'number' ? d.errorRadiusM : (parseFloat(String(d.dopplerError || '0')) || 0));

        const rawDataStr = String(d.rawData || d.raw_data || '').trim().toLowerCase();
        let locDateStr = d.locationDate || d.fixTime || d.gpsLocDate || d.dateOfPosition || d.location?.locationDate;
        if (!locDateStr) {
          if (isGps) {
            if (rawDataStr && KNOWN_CLS_RAW_LOCATION_DATES[rawDataStr]) {
              locDateStr = KNOWN_CLS_RAW_LOCATION_DATES[rawDataStr];
            } else {
              // Rule 1: Never fall back to message arrival date for GPS fixes!
              return;
            }
          } else {
            locDateStr = d.timestamp || d.date || d.msgDatetime;
          }
        }
        if (!locDateStr) return;

        const pttId = normalizePttId(String(d.pttId || d.platformId || d.transmitter_id || ''));
        if (!pttId) return;

        const receivedAtStr = d.firstMessageDate || d.receivedAt || d.messageDate || d.timestamp;
        const unitType = String(d.unitType || d.msgType || 'Houbara');

        try {
          const tMs = parseUtc(locDateStr);
          const fId = fixId(pttId, locationType, tMs);
          const docId = d.id;
          const col = d._collection || (collectionMode === 'positions' ? 'positions' : 'argos_positions');
          if (fId && docId) {
            const list = fixToRawDocsMap.get(fId) || [];
            if (!list.some(item => item.realId === docId && item.col === col)) {
              list.push({ col, realId: docId, platformId: pttId, timestamp: locDateStr });
            }
            fixToRawDocsMap.set(fId, list);
          }
        } catch {
          // Ignore parse errors, buildFixes will handle rejected items
        }

        rawFixes.push({
          pttId,
          unitType,
          locationType,
          locationClass,
          errorRadiusM,
          locationDate: locDateStr,
          lat: latNum,
          lon: lonNum,
          messageDate: receivedAtStr,
          deliveries: Number(d.deliveryCount || 1)
        });
      });

      const { fixes: canonicalFixes } = buildFixes(rawFixes);
      const targetFixes = filterDatabaseRecords(canonicalFixes, appliedFilter, windowBounds);

      const enriched = targetFixes.map((fix: Fix) => {
        const locDateIso = new Date(fix.t).toISOString();
        const receivedAtIso = fix.firstMessageMs ? new Date(fix.firstMessageMs).toISOString() : locDateIso;
        const delayMin = fix.firstMessageMs ? Math.max(0, Math.round((fix.firstMessageMs - fix.t) / 60000)) : 0;
        const isGps = fix.type === 'GPS';

        let quality = 'High';
        let accepted = true;
        let rejectReason: string | null = null;

        if (isGps || ['3', '2', '1'].includes(String(fix.cls))) quality = 'High';
        else if (fix.cls === '0') quality = 'Medium';
        else if (['A', 'B'].includes(String(fix.cls))) quality = 'Low';
        else {
          quality = 'Invalid';
          accepted = false;
          rejectReason = 'LC_Z';
        }

        if (!isValidCoordinate(fix.lat, fix.lon)) {
          accepted = false;
          if (!rejectReason) rejectReason = 'OUT_OF_RANGE';
        }

        if (!isGps && fix.errorRadiusM > 2000) {
          accepted = false;
          if (!rejectReason) rejectReason = 'DOPPLER_ERROR_GT_2000';
        }

        const unitType = fix.unitTypes[0] || 'Houbara';
        const sourceRefs = fixToRawDocsMap.get(fix.id) || [];
        const hasPositions = sourceRefs.some(s => s.col === 'positions');
        const hasArgos = sourceRefs.some(s => s.col === 'argos_positions');
        const primaryCollection = hasArgos ? 'argos_positions' : (hasPositions ? 'positions' : (collectionMode === 'positions' ? 'positions' : 'argos_positions'));

        return {
          id: fix.id,
          _sourceRefs: sourceRefs,
          pttId: fix.pttId,
          platformId: fix.pttId,
          unitType,
          msgType: unitType,
          locationClass: fix.cls,
          lc: isGps ? 'GPS' : (fix.cls || 'Z'),
          locationType: fix.type,
          errorRadiusM: fix.errorRadiusM,
          locationDate: locDateIso,
          fixTime: locDateIso,
          timestamp: locDateIso,
          receivedAt: receivedAtIso,
          firstMessageDate: receivedAtIso,
          lagMinutes: delayMin,
          latencyMin: delayMin,
          deliveryCount: fix.deliveries,
          lat: fix.lat,
          lon: fix.lon,
          quality,
          accepted,
          rejectReason,
          _collection: primaryCollection
        };
      });

      setAllData(enriched);
    } catch (error) {
      console.error('Failed to load data:', error);
    } finally {
      setIsLoading(false);
    }
  }, [collectionMode, appliedFilter]);

  // Load bounded window on mount & when appliedFilter or collectionMode changes
  useEffect(() => {
    loadData();
    getArgosTransmitterIds().then((ids) => {
      if (ids.length > 0) {
        setAvailablePlatforms((prev) => Array.from(new Set([...prev, ...ids])).sort());
      }
    });
  }, [loadData]);

  useEffect(() => {
    if (isModalOpen) {
      if (editingRecordId) {
        const p = allData.find(x => x.id === editingRecordId);
        if (p) setFormData(p);
      } else {
        setFormData({
          programId: '',
          platformId: '',
          timestamp: new Date().toISOString(),
          lat: '0',
          lon: '0',
          lc: '3',
          msgType: 'ds',
          satellite: 'Manual',
          rawData: ''
        });
      }
    }
  }, [isModalOpen, editingRecordId, allData]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const existingRow = editingRecordId ? allData.find(x => x.id === editingRecordId) : null;
    const realDocId = existingRow?._sourceRefs?.[0]?.realId || editingRecordId || `argos-${Date.now()}`;
    const targetCol = existingRow?._sourceRefs?.[0]?.col || existingRow?._collection || 'argos_positions';

    const newPos: ArgosMessage = {
      id: realDocId,
      ...formData as ArgosMessage
    };
    await saveDocument(targetCol, realDocId, newPos);
    setIsModalOpen(false);
    await loadData();
  };

  // Pre-filter by platform


  // Quality & Reject Reason Filtering
  const qualityFilteredData = allData.filter(row => {
    if (qualityFilter === 'accepted') {
      return row.accepted !== false && row.quality !== 'Invalid' && row.lc !== 'Z';
    }
    if (qualityFilter === 'high') {
      return row.quality === 'High';
    }
    if (qualityFilter === 'medium') {
      return row.quality === 'Medium';
    }
    if (qualityFilter === 'degraded') {
      return row.quality === 'Low' || ['A', 'B'].includes(row.lc);
    }
    if (qualityFilter === 'rejected') {
      return row.accepted === false || row.quality === 'Invalid' || row.lc === 'Z';
    }
    return true; // 'all'
  }).filter(row => {
    if (rejectReasonFilter !== 'all') {
      return row.rejectReason === rejectReasonFilter;
    }
    return true;
  });

  // Global search — search across ALL fields
  const searchableData = searchQuery
    ? qualityFilteredData.filter(row => {
        const q = searchQuery.toLowerCase();
        return (
          String(row.platformId || '').toLowerCase().includes(q) ||
          String(row.programId || '').toLowerCase().includes(q) ||
          String(row.lc || '').toLowerCase().includes(q) ||
          String(row.quality || '').toLowerCase().includes(q) ||
          String(row.rejectReason || '').toLowerCase().includes(q) ||
          String(row.msgType || '').toLowerCase().includes(q) ||
          String(row.satellite || '').toLowerCase().includes(q) ||
          String(row.lat || '').includes(q) ||
          String(row.lon || '').includes(q) ||
          String(row.locationType || '').toLowerCase().includes(q) ||
          String(row._collection || '').toLowerCase().includes(q)
        );
      })
    : qualityFilteredData;

  // Apply sorting, column filtering, and selection
  const { 
    sortedData, 
    requestSort, 
    sortConfig, 
    filters, 
    setFilter, 
    selectedIds,
    toggleSelection,
    selectAllFiltered,
    clearSelection,
    filteredData 
  } = useSortableTable<any>(searchableData, 'locationDate', 'desc');

  // Reset pagination on filter change
  useEffect(() => {
    setCurrentPageIndex(0);
  }, [qualityFilter, rejectReasonFilter, searchQuery, filters, rowsPerPage]);

  const totalRecords = filteredData.length;
  const totalPages = Math.max(1, Math.ceil(totalRecords / rowsPerPage));
  
  // Client-side pagination
  const startIndex = currentPageIndex * rowsPerPage;
  const paginatedData = sortedData.slice(startIndex, startIndex + rowsPerPage);

  const handleNextPage = () => {
    if (currentPageIndex < totalPages - 1) setCurrentPageIndex(prev => prev + 1);
  };

  const handlePrevPage = () => {
    if (currentPageIndex > 0) setCurrentPageIndex(prev => prev - 1);
  };

  const handleRefresh = async () => {
    await loadData();
    getArgosTransmitterIds().then((ids) => {
      if (ids.length > 0) {
        setAvailablePlatforms((prev) => Array.from(new Set([...prev, ...ids])).sort());
      }
    });
  };

  const handleExport = () => {
    const exportRows = sortedData.map(row => ({
      'PTT': row.pttId || row.platformId,
      'Unit type': row.unitType || row.msgType || 'Houbara',
      'Location class': row.locationType === 'GPS' ? '' : (row.locationClass || row.lc || ''),
      'Location type': row.locationType === 'GPS' ? 'GPS' : 'Doppler',
      'Error radius (m)': row.locationType === 'GPS' ? 0 : (row.errorRadiusM ?? 0),
      'Location date (UTC)': row.locationDate ? formatUtcDateTime(row.locationDate) : '',
      'Longitude': typeof row.lon === 'number' ? Number(row.lon.toFixed(5)) : row.lon,
      'Latitude': typeof row.lat === 'number' ? Number(row.lat.toFixed(5)) : row.lat,
      'Received (first message)': row.receivedAt ? formatUtcDateTime(row.receivedAt) : (row.firstMessageDate ? formatUtcDateTime(row.firstMessageDate) : (row.messageDate ? formatUtcDateTime(row.messageDate) : '')),
      'Delay': row.lagMinutes !== undefined ? (row.lagMinutes >= 60 ? `+${(row.lagMinutes / 60).toFixed(1)}h` : `+${row.lagMinutes}m`) : '',
      'Deliveries': row.deliveryCount || 1
    }));
    exportToCSV(exportRows, 'Argos_CLS_Positions');
  };

  const handleOpenClearModal = () => {
    setClearScope(collectionMode === 'all' ? 'all' : collectionMode);
    setClearProgress('');
    setIsClearModalOpen(true);
  };

  const handleConfirmClear = async () => {
    setIsClearing(true);
    setClearProgress('Initiating deletion of tracking records...');
    try {
      const result = await clearAllTrackingData(clearScope, (msg) => {
        setClearProgress(msg);
      });

      // Clear local in-memory positions and reset transmitter coordinates in Zustand store
      if (clearScope === 'all' || clearScope === 'positions') {
        const { transmitters } = useAppStore.getState();
        const cleanTransmitters = transmitters.map(t => ({
          ...t,
          lat: undefined,
          lon: undefined,
          latitude: undefined,
          longitude: undefined,
          last_latitude: undefined,
          last_longitude: undefined,
          last_fix: '',
          battery_voltage: undefined,
          speed: undefined,
          derived_status: 'inactive' as any
        }));

        useAppStore.setState({ 
          positions: [], 
          transmitters: cleanTransmitters,
          lastSaved: new Date().toISOString() 
        });
      }

      setIsClearModalOpen(false);
      await loadData();
      getArgosTransmitterIds().then((ids) => {
        if (ids.length > 0) {
          setAvailablePlatforms((prev) => Array.from(new Set([...prev, ...ids])).sort());
        }
      });

      const totalDeleted = result.argosDeleted + result.positionsDeleted;
      alert(`Success: Cleared ${totalDeleted} tracking records and reset tracking coordinates on transmitters.\n\nTransmitters and Birds registry remains safe.`);
    } catch (err: any) {
      console.error('Error clearing tracking data:', err);
      alert(`Error clearing tracking data: ${err?.message || 'Unknown error'}`);
    } finally {
      setIsClearing(false);
      setClearProgress('');
    }
  };

  const handleDeleteRow = async (row: any) => {
    if (!window.confirm("Are you sure you want to permanently delete this coordinate from the database?")) {
      return;
    }

    // 1. Optimistic removal from table for instant feedback
    const deletedId = row.id;
    setAllData(prev => prev.filter(r => r.id !== deletedId));
    selectedIds.delete(deletedId);

    try {
      const sourceRefs = (row._sourceRefs && row._sourceRefs.length > 0)
        ? row._sourceRefs
        : [{ col: row._collection || 'argos_positions', realId: row.id, platformId: row.platformId, timestamp: row.timestamp }];

      const argosRealIds: string[] = [];
      const posRealIds: string[] = [];

      sourceRefs.forEach((ref: any) => {
        if (ref.col === 'positions') posRealIds.push(ref.realId);
        else argosRealIds.push(ref.realId);
      });

      const promises: Promise<any>[] = [];
      if (argosRealIds.length > 0) {
        promises.push(bulkDeleteRecords('argos_positions', argosRealIds));
      }
      if (posRealIds.length > 0) {
        promises.push(bulkDeleteRecords('positions', posRealIds));
      }

      await Promise.all(promises);

      if (row.platformId) {
        clearTransmitterHistoryCache(String(row.platformId));
      }
    } catch (err: any) {
      console.error('Error deleting coordinate row:', err);
      alert(`Error deleting row: ${err?.message || 'Unknown error'}`);
      await loadData();
    }
  };

  // Bulk Handlers — group by real Firestore doc IDs
  const handleBulkDelete = async (ids: string[]) => {
    if (!ids || ids.length === 0) return;

    // 1. Optimistic removal from table
    const idsSet = new Set(ids);
    const deletedRows = allData.filter(r => idsSet.has(r.id));
    setAllData(prev => prev.filter(r => !idsSet.has(r.id)));
    clearSelection();

    try {
      const argosRealIds: string[] = [];
      const posRealIds: string[] = [];
      const touchedTransmitters = new Set<string>();

      deletedRows.forEach(row => {
        if (row.platformId) touchedTransmitters.add(String(row.platformId));
        const sourceRefs = (row._sourceRefs && row._sourceRefs.length > 0)
          ? row._sourceRefs
          : [{ col: row._collection || 'argos_positions', realId: row.id, platformId: row.platformId, timestamp: row.timestamp }];

        sourceRefs.forEach((ref: any) => {
          if (ref.col === 'positions') posRealIds.push(ref.realId);
          else argosRealIds.push(ref.realId);
        });
      });

      const promises: Promise<any>[] = [];
      if (argosRealIds.length > 0) {
        promises.push(bulkDeleteRecords('argos_positions', argosRealIds));
      }
      if (posRealIds.length > 0) {
        promises.push(bulkDeleteRecords('positions', posRealIds));
      }

      await Promise.all(promises);
      touchedTransmitters.forEach(tId => clearTransmitterHistoryCache(tId));
    } catch (err: any) {
      console.error('Error during bulk delete:', err);
      alert(`Error deleting records: ${err?.message || 'Unknown error'}`);
      await loadData();
    }
  };

  const handleBulkReplace = async (ids: string[], field: string, value: string) => {
    if (!ids || ids.length === 0) return;

    let cleanVal: any = value;
    if (field === 'lat' || field === 'lon' || field === 'errorRadiusM') {
      const num = Number(value);
      if (!isNaN(num)) cleanVal = num;
    }

    // 1. Optimistic update
    const idsSet = new Set(ids);
    const targetRows = allData.filter(r => idsSet.has(r.id));
    setAllData(prev => prev.map(row => {
      if (idsSet.has(row.id)) {
        return {
          ...row,
          [field]: cleanVal,
          ...(field === 'lc' ? { locationClass: cleanVal } : {}),
          ...(field === 'platformId' ? { pttId: cleanVal } : {}),
          ...(field === 'unitType' ? { msgType: cleanVal } : {})
        };
      }
      return row;
    }));
    clearSelection();

    try {
      const updateData: Record<string, any> = { [field]: cleanVal };
      if (field === 'lat') updateData.latitude = cleanVal;
      if (field === 'lon') updateData.longitude = cleanVal;
      if (field === 'lc') updateData.locationClass = cleanVal;
      if (field === 'platformId') {
        updateData.transmitter_id = cleanVal;
        updateData.pttId = cleanVal;
      }
      if (field === 'unitType') updateData.msgType = cleanVal;

      const argosRealIds: string[] = [];
      const posRealIds: string[] = [];
      const touchedTransmitters = new Set<string>();

      targetRows.forEach(row => {
        if (row.platformId) touchedTransmitters.add(String(row.platformId));
        const sourceRefs = (row._sourceRefs && row._sourceRefs.length > 0)
          ? row._sourceRefs
          : [{ col: row._collection || 'argos_positions', realId: row.id, platformId: row.platformId, timestamp: row.timestamp }];

        sourceRefs.forEach((ref: any) => {
          if (ref.col === 'positions') posRealIds.push(ref.realId);
          else argosRealIds.push(ref.realId);
        });
      });

      const promises: Promise<any>[] = [];
      if (argosRealIds.length > 0) {
        promises.push(bulkUpdateRecords('argos_positions', argosRealIds, updateData));
      }
      if (posRealIds.length > 0) {
        promises.push(bulkUpdateRecords('positions', posRealIds, updateData));
      }

      await Promise.all(promises);
      touchedTransmitters.forEach(tId => clearTransmitterHistoryCache(tId));
    } catch (err: any) {
      console.error('Error during bulk replace:', err);
      alert(`Error updating records: ${err?.message || 'Unknown error'}`);
      await loadData();
    }
  };

  // Row click handler — toggle selection
  const handleRowClick = (e: React.MouseEvent, rowId: string) => {
    // Don't toggle if clicking on a button or input
    const target = e.target as HTMLElement;
    if (target.closest('button') || target.closest('input')) return;
    toggleSelection(rowId);
  };

  const isAllSelected = paginatedData.length > 0 && paginatedData.every(r => selectedIds.has(r.id));
  const isSomeSelected = paginatedData.some(r => selectedIds.has(r.id));

  return (
    <div className="space-y-4 h-[calc(100vh-140px)] flex flex-col relative">
      <BulkActionsToolbar
        selectedIds={Array.from(selectedIds)}
        onClearSelection={clearSelection}
        onBulkDelete={handleBulkDelete}
        onBulkReplace={handleBulkReplace}
        availableFields={[
          { key: 'lc', label: 'Location Class (LC)', options: ['GPS', '3', '2', '1', '0', 'A', 'B', 'Z'] },
          { key: 'locationType', label: 'Location Type', options: ['GPS', 'DOPPLER'] },
          { key: 'unitType', label: 'Unit Type', options: ['Houbara', 'DS', 'Falcon', 'Solar', 'Manual'] },
          { key: 'lat', label: 'Latitude', placeholder: 'e.g. 24.12345' },
          { key: 'lon', label: 'Longitude', placeholder: 'e.g. 54.12345' },
          { key: 'errorRadiusM', label: 'Error Radius (m)', placeholder: 'e.g. 150' },
          { key: 'platformId', label: 'Platform ID', placeholder: 'e.g. 284104' },
          { key: 'satellite', label: 'Satellite', placeholder: 'e.g. NOAA-15' }
        ]}
      />

      {/* Header */}
      <div className="flex justify-between items-center flex-shrink-0">
        <div>
          <h2 className="text-2xl font-bold text-gray-900 dark:text-white">Database Manager</h2>
          <p className="text-gray-500 dark:text-gray-400 text-sm mt-1">
             Firebase • {allData.length.toLocaleString()} records loaded • <span className="font-semibold text-brand-700 dark:text-brand-300">{activeWindowInfo.label}</span>
             {collectionMode === 'all' ? ' (argos_positions + positions)' : ` (${collectionMode})`}
          </p>
        </div>
        <button 
          onClick={handleRefresh}
          disabled={isLoading}
          className="flex items-center gap-2 px-3 py-2 bg-brand-50 dark:bg-brand-900/30 text-brand-700 dark:text-brand-300 rounded-lg text-sm font-medium hover:bg-brand-100 dark:hover:bg-brand-900/50 transition-colors"
        >
          <RefreshCw size={14} className={isLoading ? 'animate-spin' : ''} />
          Refresh
        </button>
      </div>

      {/* Filters + Controls */}
      <div className="bg-white dark:bg-slate-800 rounded-xl border border-gray-200 dark:border-slate-700 shadow-sm p-4 flex flex-col gap-4 flex-shrink-0">
          <div className="flex items-center justify-between gap-4 flex-wrap">
               {/* Collection Switcher */}
               <div className="flex items-center gap-2">
                 <Layers size={14} className="text-gray-400" />
                 <div className="flex bg-gray-100 dark:bg-slate-900 rounded-lg p-0.5">
                   <button 
                     onClick={() => setCollectionMode('all')}
                     className={`px-3 py-1.5 text-xs font-bold rounded-md transition-all ${collectionMode === 'all' ? 'bg-white dark:bg-slate-700 text-brand-700 dark:text-brand-300 shadow-sm' : 'text-gray-500 dark:text-gray-400 hover:text-gray-700'}`}
                   >
                     All Collections
                   </button>
                   <button 
                     onClick={() => setCollectionMode('argos_positions')}
                     className={`px-3 py-1.5 text-xs font-bold rounded-md transition-all ${collectionMode === 'argos_positions' ? 'bg-white dark:bg-slate-700 text-brand-700 dark:text-brand-300 shadow-sm' : 'text-gray-500 dark:text-gray-400 hover:text-gray-700'}`}
                   >
                     Argos Raw
                   </button>
                   <button 
                     onClick={() => setCollectionMode('positions')}
                     className={`px-3 py-1.5 text-xs font-bold rounded-md transition-all ${collectionMode === 'positions' ? 'bg-white dark:bg-slate-700 text-brand-700 dark:text-brand-300 shadow-sm' : 'text-gray-500 dark:text-gray-400 hover:text-gray-700'}`}
                   >
                     Map Positions
                   </button>
                 </div>
               </div>

               {/* Advanced Filters Button */}
               <div className="relative flex items-center gap-2">
                 <button 
                   onClick={() => {
                     setDraftFilter(appliedFilter);
                     setFilterOpen(!isFilterOpen);
                   }}
                   className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-colors shadow-sm ${
                     isFilterOpen || !isDefault24h
                       ? 'bg-brand-600 text-white hover:bg-brand-700'
                       : 'bg-slate-800 text-white hover:bg-slate-700'
                   }`}
                 >
                   <Filter size={16} />
                   Advanced Filters
                   {!isDefault24h && (
                     <span className="px-1.5 py-0.5 text-[10px] font-bold rounded bg-white/20">
                       Custom
                     </span>
                   )}
                 </button>
                 {!isDefault24h && (
                   <button
                     onClick={() => {
                       const def = getDefaultDatabaseFilter();
                       setDraftFilter(def);
                       setAppliedFilter(def);
                     }}
                     className="px-2.5 py-2 rounded-lg text-xs font-semibold bg-amber-50 text-amber-700 border border-amber-200 hover:bg-amber-100 dark:bg-amber-900/30 dark:text-amber-300 dark:border-amber-700"
                     title="Reset back to default Last 24h view"
                   >
                     Last 24h
                   </button>
                 )}
               </div>

               {/* Search */}
               <div className="relative flex-1 max-w-md">
                 <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                 <input 
                     type="text" 
                     placeholder="Search all records (coordinates, ID, satellite...)" 
                     value={searchQuery}
                     onChange={(e) => setSearchQuery(e.target.value)}
                     className="w-full pl-9 pr-4 py-2 bg-gray-50 dark:bg-slate-900 border border-gray-200 dark:border-slate-600 rounded-lg text-sm outline-none focus:ring-2 focus:ring-brand-500"
                 />
               </div>
               {/* Actions */}
               <div className="flex gap-2">
                   <button 
                      onClick={handleOpenClearModal}
                      className="px-3 py-2 bg-white dark:bg-slate-800 border border-red-200 dark:border-red-900/50 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/20 rounded-lg text-xs font-bold flex items-center gap-2 transition-all shadow-xs"
                      title="Clear tracking data from Firebase"
                   >
                       <Trash2 size={14} />
                       Clear All
                   </button>
                   <button 
                      onClick={handleExport}
                      className="px-3 py-2 bg-white dark:bg-slate-800 border border-gray-200 dark:border-slate-600 rounded-lg text-xs font-bold hover:bg-gray-50 dark:hover:bg-slate-700 flex items-center gap-2 text-gray-600 dark:text-gray-300"
                   >
                       <Download size={14} /> Export CSV
                   </button>
               </div>
          </div>

          {/* Quality Classification Filter Bar */}
          <div className="flex items-center justify-between gap-3 flex-wrap pt-2 border-t border-gray-100 dark:border-slate-700/60">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-xs font-semibold text-gray-500 dark:text-gray-400 mr-1">Classification:</span>
              {(() => {
                const rejectedCount = allData.filter(r => r.accepted === false || r.quality === 'Invalid' || r.lc === 'Z').length;
                const acceptedCount = allData.filter(r => r.accepted !== false && r.quality !== 'Invalid' && r.lc !== 'Z').length;
                return (['accepted', 'all', 'high', 'medium', 'degraded', 'rejected'] as const).map((q) => {
                  const labelMap: Record<string, string> = {
                    accepted: `Accepted (${acceptedCount})`,
                    all: 'All Statuses',
                    high: 'High (GPS/3/2/1)',
                    medium: 'Medium (0)',
                    degraded: 'Degraded (A/B)',
                    rejected: `Rejected (${rejectedCount})`
                  };
                const colorMap: Record<string, string> = {
                  accepted: qualityFilter === 'accepted' ? 'bg-emerald-600 text-white shadow-xs' : 'bg-gray-100 dark:bg-slate-700 text-gray-700 dark:text-gray-300 hover:bg-gray-200',
                  all: qualityFilter === 'all' ? 'bg-slate-700 text-white shadow-xs' : 'bg-gray-100 dark:bg-slate-700 text-gray-700 dark:text-gray-300 hover:bg-gray-200',
                  high: qualityFilter === 'high' ? 'bg-emerald-600 text-white shadow-xs' : 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100',
                  medium: qualityFilter === 'medium' ? 'bg-amber-600 text-white shadow-xs' : 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 hover:bg-amber-100',
                  degraded: qualityFilter === 'degraded' ? 'bg-orange-600 text-white shadow-xs' : 'bg-orange-50 dark:bg-orange-950/40 text-orange-700 dark:text-orange-300 hover:bg-orange-100',
                  rejected: qualityFilter === 'rejected' ? 'bg-rose-600 text-white shadow-xs' : 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 hover:bg-rose-100'
                };
                return (
                  <button
                    key={q}
                    onClick={() => setQualityFilter(q)}
                    className={`px-2.5 py-1 text-xs font-medium rounded-full transition-all ${colorMap[q]}`}
                  >
                    {labelMap[q]}
                  </button>
                );
              });
            })()}
            </div>

            {/* Reject Reason filter dropdown */}
            {(qualityFilter === 'rejected' || qualityFilter === 'all') && (
              <div className="flex items-center gap-2 text-xs">
                <span className="text-gray-500 dark:text-gray-400">Reject Reason:</span>
                <select
                  value={rejectReasonFilter}
                  onChange={(e) => setRejectReasonFilter(e.target.value)}
                  className="bg-gray-50 dark:bg-slate-900 border border-gray-200 dark:border-slate-700 rounded-md px-2 py-1 text-xs text-gray-700 dark:text-gray-200 outline-none focus:ring-1 focus:ring-brand-500"
                >
                  <option value="all">All Reasons</option>
                  <option value="LC_Z">LC_Z (No fix)</option>
                  <option value="OUT_OF_RANGE">OUT_OF_RANGE</option>
                  <option value="FUTURE_TIMESTAMP">FUTURE_TIMESTAMP</option>
                  <option value="RETROGRADE">RETROGRADE</option>
                </select>
              </div>
            )}
          </div>

          {/* Active filter summary */}
          {(Object.values(filters).some(v => v) || searchQuery || !isDefault24h || appliedFilter.selectedTransmitterIds.length > 0) && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-brand-600 dark:text-brand-400">
              <Filter size={12} />
              <span className="font-medium">
                {totalRecords.toLocaleString()} of {allData.length.toLocaleString()} records ({activeWindowInfo.label})
              </span>
              {appliedFilter.selectedTransmitterIds.length > 0 && (
                <span className="px-2 py-0.5 bg-sky-100 dark:bg-sky-900/40 text-sky-700 dark:text-sky-300 rounded font-semibold">
                  IDs: {appliedFilter.selectedTransmitterIds.join(', ')}
                </span>
              )}
              {appliedFilter.locationType !== 'All' && (
                <span className="px-2 py-0.5 bg-purple-100 dark:bg-purple-900/40 text-purple-700 dark:text-purple-300 rounded font-semibold">
                  Type: {appliedFilter.locationType}
                </span>
              )}
              {appliedFilter.locationAccuracy !== 'All' && (
                <span className="px-2 py-0.5 bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300 rounded font-semibold">
                  Accuracy: {appliedFilter.locationAccuracy === 'high' ? '< 250m' : '250m - 1500m'}
                </span>
              )}
              {selectedIds.size > 0 && (
                <span className="ml-2 px-2 py-0.5 bg-brand-100 dark:bg-brand-900/30 rounded font-bold">
                  {selectedIds.size} selected
                </span>
              )}
            </div>
          )}
      </div>

      {/* Table Container */}
      <div className="bg-white dark:bg-slate-800 rounded-xl border border-gray-200 dark:border-slate-700 shadow-sm flex flex-col overflow-hidden flex-1 relative">
          <div className="overflow-auto flex-1 relative">
            {isLoading && allData.length === 0 ? (
              <div className="flex flex-col items-center justify-center h-full p-8 text-gray-400">
                <Loader2 size={32} className="mb-2 animate-spin text-brand-500" />
                <p>Loading {activeWindowInfo.label} data...</p>
                <p className="text-xs mt-1">
                  {appliedFilter.selectedTransmitterIds.length > 0
                    ? `Querying ${appliedFilter.selectedTransmitterIds.length} selected transmitter(s)...`
                    : 'Fetching bounded records from Firebase.'}
                </p>
              </div>
            ) : allData.length === 0 ? (
              <div className="flex flex-col items-center justify-center h-full p-8 text-gray-400">
                <Database size={32} className="mb-2 opacity-50" />
                <p>No records found in {activeWindowInfo.label}.</p>
                <div className="flex items-center gap-2 mt-3">
                  <button
                    onClick={() => {
                      setDraftFilter(appliedFilter);
                      setFilterOpen(true);
                    }}
                    className="px-3 py-1.5 rounded-lg bg-slate-800 text-white text-xs font-semibold hover:bg-slate-700 flex items-center gap-1.5"
                  >
                    <Filter size={12} /> Customize Advanced Filters
                  </button>
                  {appliedFilter.historyMode === 'preset' && appliedFilter.historyPreset === '24h' && (
                    <button
                      onClick={() => {
                        const next = { ...appliedFilter, historyPreset: '7d' as HistoryPreset };
                        setDraftFilter(next);
                        setAppliedFilter(next);
                      }}
                      className="px-3 py-1.5 rounded-lg bg-brand-50 text-brand-700 border border-brand-200 text-xs font-semibold hover:bg-brand-100"
                    >
                      Load Last 7d
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-gray-100 dark:bg-slate-900 border-b border-gray-200 dark:border-slate-700">
                      {/* Sticky checkbox column */}
                      <th className="px-3 py-3 w-10 sticky left-0 top-0 bg-gray-100 dark:bg-slate-900 z-30 shadow-[2px_0_5px_-2px_rgba(0,0,0,0.1)]">
                        <input 
                          type="checkbox" 
                          checked={isAllSelected}
                          ref={el => { if (el) el.indeterminate = isSomeSelected && !isAllSelected; }}
                          onChange={(e) => {
                            if (e.target.checked) {
                              selectAllFiltered(true, (item) => item.id);
                            } else {
                              clearSelection();
                            }
                          }}
                          className="rounded border-gray-300 text-brand-600 focus:ring-brand-500 w-4 h-4"
                        />
                      </th>
                      {/* Source collection indicator */}
                      {collectionMode === 'all' && (
                        <SortableHeader label="Source" sortKey="_collection" currentSort={sortConfig} onSort={requestSort} filterValue={filters['_collection']} onFilter={setFilter} />
                      )}
                      <SortableHeader label="PTT" sortKey="pttId" currentSort={sortConfig} onSort={requestSort} filterValue={filters['pttId']} onFilter={setFilter} />
                      <SortableHeader label="Unit type" sortKey="unitType" currentSort={sortConfig} onSort={requestSort} filterValue={filters['unitType']} onFilter={setFilter} />
                      <SortableHeader label="Location class" sortKey="locationClass" currentSort={sortConfig} onSort={requestSort} filterValue={filters['locationClass']} onFilter={setFilter} />
                      <SortableHeader label="Location type" sortKey="locationType" currentSort={sortConfig} onSort={requestSort} filterValue={filters['locationType']} onFilter={setFilter} />
                      <SortableHeader label="Error radius (m)" sortKey="errorRadiusM" currentSort={sortConfig} onSort={requestSort} filterValue={filters['errorRadiusM']} onFilter={setFilter} />
                      <SortableHeader label="Location date (UTC)" sortKey="locationDate" currentSort={sortConfig} onSort={requestSort} filterValue={filters['locationDate']} onFilter={setFilter} />
                      <SortableHeader label="Longitude" sortKey="lon" currentSort={sortConfig} onSort={requestSort} filterValue={filters['lon']} onFilter={setFilter} />
                      <SortableHeader label="Latitude" sortKey="lat" currentSort={sortConfig} onSort={requestSort} filterValue={filters['lat']} onFilter={setFilter} />
                      <SortableHeader label="Received" sortKey="receivedAt" currentSort={sortConfig} onSort={requestSort} filterValue={filters['receivedAt']} onFilter={setFilter} />
                      <SortableHeader label="Delay" sortKey="lagMinutes" currentSort={sortConfig} onSort={requestSort} filterValue={filters['lagMinutes']} onFilter={setFilter} />
                      <SortableHeader label="Deliveries" sortKey="deliveryCount" currentSort={sortConfig} onSort={requestSort} filterValue={filters['deliveryCount']} onFilter={setFilter} />
                      <SortableHeader label="Quality" sortKey="quality" currentSort={sortConfig} onSort={requestSort} filterValue={filters['quality']} onFilter={setFilter} />
                      <th className="px-4 py-3 text-xs font-bold text-gray-500 uppercase tracking-wider text-right sticky top-0 bg-gray-100 dark:bg-slate-900 z-20 shadow-sm">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100 dark:divide-slate-700 bg-white dark:bg-slate-800">
                 {paginatedData.map((row: any, idx: number) => {
                      const isSelected = selectedIds.has(row.id);
                      const isPositionsCol = row._collection === 'positions';

                      return (
                        <tr 
                          key={row.id || idx} 
                          onClick={(e) => handleRowClick(e, row.id)}
                          className={`transition-colors cursor-pointer group ${isSelected ? 'bg-brand-50 dark:bg-brand-900/20 ring-1 ring-inset ring-brand-300 dark:ring-brand-700' : 'hover:bg-gray-50 dark:hover:bg-slate-800'}`}
                        >
                          {/* Sticky checkbox */}
                          <td className={`px-3 py-2.5 sticky left-0 z-10 shadow-[2px_0_5px_-2px_rgba(0,0,0,0.05)] transition-colors ${isSelected ? 'bg-brand-50 dark:bg-brand-900' : 'bg-white dark:bg-slate-900 group-hover:bg-gray-50 dark:group-hover:bg-slate-800'}`}>
                            <input 
                              type="checkbox" 
                              checked={isSelected}
                              onChange={() => toggleSelection(row.id)}
                              className="rounded border-gray-300 text-brand-600 focus:ring-brand-500 w-4 h-4"
                            />
                          </td>
                          {/* Source badge */}
                          {collectionMode === 'all' && (
                            <td className="px-4 py-2.5 text-xs">
                              <span className={`px-2 py-0.5 rounded-full text-xs font-bold ${isPositionsCol ? 'bg-purple-100 text-purple-700 dark:bg-purple-900/30 dark:text-purple-300' : 'bg-sky-100 text-sky-700 dark:bg-sky-900/30 dark:text-sky-300'}`}>
                                {isPositionsCol ? 'MAP' : 'ARGOS'}
                              </span>
                            </td>
                          )}
                          <td className="px-4 py-2.5 text-sm font-bold text-gray-900 dark:text-white">{row.pttId || row.platformId}</td>
                          <td className="px-4 py-2.5 text-sm text-gray-600 dark:text-gray-300">{row.unitType || row.msgType || 'Houbara'}</td>
                          <td className="px-4 py-2.5 text-sm">
                            {row.locationType === 'GPS' ? (
                              <span className="text-gray-400 text-xs">-</span>
                            ) : (
                              <span className={`px-2 py-0.5 rounded text-xs font-bold ${
                                ['3','2','1'].includes(String(row.locationClass || row.lc)) ? 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-300' : 
                                ['A','B'].includes(String(row.locationClass || row.lc)) ? 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300' : 
                                'bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-300'
                              }`}>
                                {row.locationClass || row.lc || 'Z'}
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-2.5 text-xs">
                            <span className={`px-2 py-0.5 rounded-full text-xs font-bold ${
                              row.locationType === 'GPS' 
                                ? 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300' 
                                : 'bg-purple-100 text-purple-700 dark:bg-purple-900/30 dark:text-purple-300'
                            }`}>
                              {row.locationType || (row.lc === 'GPS' ? 'GPS' : 'DOPPLER')}
                            </span>
                          </td>
                          <td className="px-4 py-2.5 text-sm font-mono text-xs text-gray-700 dark:text-gray-200">
                            {row.locationType === 'GPS' ? '0' : (row.errorRadiusM !== undefined ? `${row.errorRadiusM}` : '0')}
                          </td>
                          <td className="px-4 py-2.5 text-sm text-gray-900 dark:text-gray-100 whitespace-nowrap font-mono text-xs font-medium">
                            {row.locationDate ? formatUtcDateTime(row.locationDate) : '-'}
                          </td>
                          <td className="px-4 py-2.5 text-sm font-mono text-xs text-gray-600 dark:text-gray-300">{row.lon}</td>
                          <td className="px-4 py-2.5 text-sm font-mono text-xs text-gray-600 dark:text-gray-300">{row.lat}</td>
                          <td className="px-4 py-2.5 text-sm text-gray-500 dark:text-gray-400 whitespace-nowrap font-mono text-xs">
                            {row.receivedAt ? formatUtcDateTime(row.receivedAt) : '-'}
                          </td>
                          <td className="px-4 py-2.5 text-xs whitespace-nowrap">
                            {row.lagMinutes !== undefined ? (
                              <span className={`font-mono ${row.lagMinutes > 120 ? 'text-amber-600 dark:text-amber-400 font-bold' : 'text-gray-600 dark:text-gray-300'}`}>
                                {row.lagMinutes >= 60 ? `+${(row.lagMinutes / 60).toFixed(1)}h` : `+${row.lagMinutes}m`}
                              </span>
                            ) : '-'}
                          </td>
                          <td className="px-4 py-2.5 text-sm font-bold text-center text-gray-800 dark:text-gray-200">
                            {row.deliveryCount || 1}
                          </td>
                          <td className="px-4 py-2.5 text-xs">
                            <span className={`px-2 py-0.5 rounded-full text-xs font-bold ${
                              row.quality === 'High' ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300' :
                              row.quality === 'Medium' ? 'bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300' :
                              row.quality === 'Low' ? 'bg-orange-100 text-orange-800 dark:bg-orange-900/30 dark:text-orange-300' :
                              'bg-rose-100 text-rose-800 dark:bg-rose-900/30 dark:text-rose-300'
                            }`}>
                              {row.quality || 'Unknown'}
                            </span>
                          </td>
                          <td className="px-4 py-2.5 text-sm text-right">
                            <button
                              onClick={(e) => { e.stopPropagation(); handleDeleteRow(row); }}
                              className="p-1.5 text-red-500 hover:bg-red-50 dark:hover:bg-red-900/30 rounded-md transition-colors"
                              title="Delete coordinate"
                            >
                              <Trash2 size={14} />
                            </button>
                          </td>
                        </tr>
                      );
                  })}
                </tbody>
              </table>
            )}
          </div>

          {/* Pagination Footer */}
          <div className="bg-gray-50 dark:bg-slate-900 px-6 py-3 border-t border-gray-200 dark:border-slate-700 flex flex-wrap gap-3 items-center justify-between flex-shrink-0">
              <span className="text-xs text-gray-500 dark:text-gray-400">
                  Showing {Math.min(startIndex + 1, totalRecords)}-{Math.min(startIndex + rowsPerPage, totalRecords)} of {totalRecords.toLocaleString()} filtered records
                  {selectedIds.size > 0 && <span className="ml-2 font-bold text-brand-600">• {selectedIds.size} selected</span>}
              </span>
              
              <div className="flex items-center gap-2 overflow-visible">
                  <button 
                    onClick={handlePrevPage}
                    disabled={currentPageIndex === 0}
                    className="p-1.5 rounded-md hover:bg-gray-200 dark:hover:bg-slate-700 disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                      <ChevronLeft size={16} className="text-gray-600 dark:text-gray-400" />
                  </button>
                  <span className="text-xs font-medium text-gray-700 dark:text-gray-300">
                    Page {currentPageIndex + 1} of {totalPages}
                  </span>
                  <button 
                    onClick={handleNextPage}
                    disabled={currentPageIndex >= totalPages - 1}
                    className="p-1.5 rounded-md hover:bg-gray-200 dark:hover:bg-slate-700 disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                      <ChevronRight size={16} className="text-gray-600 dark:text-gray-400" />
                  </button>
                  
                  <CustomSelect 
                    value={rowsPerPage.toString()}
                    onChange={(val) => setRowsPerPage(Number(val))}
                    className="ml-2 w-28"
                    menuPlacement="top"
                    buttonClassName="px-2 py-0.5 border border-gray-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-[14px]"
                    options={[
                      { value: '50', label: '50' },
                      { value: '100', label: '100' },
                      { value: '500', label: '500' },
                      { value: '2000', label: '2000' }
                    ]}
                  />
              </div>
          </div>
      </div>

      {/* Filter Modal */}
      {isFilterOpen && (
        <div className="fixed inset-0 z-[400] flex items-center justify-center pointer-events-none">
          <DraggableComponent handle=".modal-handle" nodeRef={nodeRef}>
            <div ref={nodeRef} className="pointer-events-auto w-full max-w-md bg-white dark:bg-slate-900 rounded-xl shadow-2xl border border-gray-200 dark:border-slate-700/50 flex flex-col font-sans overflow-hidden relative z-[500]">
              <div className="modal-handle flex items-center justify-between p-4 border-b border-gray-200 dark:border-slate-700/50 bg-gray-50 dark:bg-slate-900 cursor-move">
                  <h3 className="text-lg font-bold text-gray-900 dark:text-white select-none">Filters</h3>
                  <button onClick={() => setFilterOpen(false)} className="text-gray-500 hover:text-gray-700 dark:text-slate-400 dark:hover:text-white transition-colors cursor-pointer p-1">
                      <X size={20} />
                  </button>
              </div>

              <div className="p-4 flex justify-between items-center bg-white dark:bg-slate-900 border-b border-gray-100 dark:border-slate-800">
                  <span className="text-xs text-gray-500 dark:text-slate-400">
                    Customize filters and click <strong>Apply</strong> to load matching records.
                  </span>
                  <button 
                      onClick={() => {
                          setDraftFilter(getDefaultDatabaseFilter());
                          setDeviceSearchQuery('');
                      }}
                      className="text-xs font-semibold text-gray-500 hover:text-gray-700 dark:text-slate-300 dark:hover:text-white flex items-center gap-1.5 transition-colors"
                  >
                      <RefreshCw size={12} /> Reset to Last 24h
                  </button>
              </div>

              <div className="p-4 space-y-4 overflow-y-auto max-h-[60vh] bg-white dark:bg-slate-900">
                  {/* Period Filter */}
                  <div className="bg-gray-50 dark:bg-slate-800 rounded-lg p-4 border border-gray-200 dark:border-slate-700/50">
                      <label className="text-sm font-semibold text-gray-900 dark:text-slate-200 mb-3 flex items-center gap-2">
                          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"></path></svg>
                          What period do you want to work on? (UTC)
                      </label>
                      <div className="flex flex-col gap-3">
                          <select 
                              value={draftFilter.historyMode === 'preset' ? draftFilter.historyPreset : 'custom'}
                              onChange={(e) => {
                                  if (e.target.value === 'custom') {
                                    setDraftFilter((prev) => ({ ...prev, historyMode: 'custom' }));
                                  } else {
                                    setDraftFilter((prev) => ({
                                      ...prev,
                                      historyMode: 'preset',
                                      historyPreset: e.target.value as HistoryPreset,
                                    }));
                                  }
                              }}
                              className="w-full bg-white dark:bg-slate-900 border border-gray-300 dark:border-slate-600 text-gray-900 dark:text-slate-200 text-sm rounded-lg px-3 py-2.5 outline-none focus:border-brand-500 focus:ring-1 focus:ring-brand-500"
                          >
                              <option value="24h">Last 24h (Default)</option>
                              <option value="latest">Latest Only (1 position)</option>
                              <option value="7d">Last 7d</option>
                              <option value="30d">Last 30d</option>
                              <option value="1y">Last 1y</option>
                              <option value="custom">Custom</option>
                          </select>
                          {draftFilter.historyMode === 'custom' && (
                              <div className="flex items-center gap-2 mt-2">
                                  <input 
                                      type="date" 
                                      value={draftFilter.customDates.start}
                                      onChange={e => setDraftFilter(p => ({ ...p, customDates: { ...p.customDates, start: e.target.value } }))}
                                      className="flex-1 bg-white dark:bg-slate-900 border border-gray-300 dark:border-slate-600 text-gray-900 dark:text-slate-200 text-sm rounded-lg px-3 py-2.5 outline-none focus:border-brand-500 focus:ring-1 focus:ring-brand-500"
                                  />
                                  <input 
                                      type="date" 
                                      value={draftFilter.customDates.end}
                                      onChange={e => setDraftFilter(p => ({ ...p, customDates: { ...p.customDates, end: e.target.value } }))}
                                      className="flex-1 bg-white dark:bg-slate-900 border border-gray-300 dark:border-slate-600 text-gray-900 dark:text-slate-200 text-sm rounded-lg px-3 py-2.5 outline-none focus:border-brand-500 focus:ring-1 focus:ring-brand-500"
                                  />
                              </div>
                          )}
                      </div>
                  </div>

                  {/* Devices Filter */}
                  <div className="bg-gray-50 dark:bg-slate-800 rounded-lg p-4 border border-gray-200 dark:border-slate-700/50">
                      <div className="flex items-center justify-between mb-3">
                        <label className="text-sm font-semibold text-gray-900 dark:text-slate-200 flex items-center gap-2">
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M13 10V3L4 14h7v7l9-11h-7z"></path></svg>
                            Devices ({draftFilter.selectedTransmitterIds.length > 0 ? `${draftFilter.selectedTransmitterIds.length} selected` : 'All'})
                        </label>
                        {draftFilter.selectedTransmitterIds.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setDraftFilter(p => ({ ...p, selectedTransmitterIds: [] }))}
                            className="text-xs font-semibold text-red-500 hover:text-red-600"
                          >
                            Clear IDs
                          </button>
                        )}
                      </div>
                      <div className="flex bg-gray-200 dark:bg-slate-900 p-1 rounded-lg mb-4">
                          <button className="flex-1 py-1.5 px-3 rounded-md bg-white dark:bg-emerald-400 text-gray-900 text-xs font-bold shadow-sm flex items-center justify-center gap-1.5">
                              <div className="w-1.5 h-1.5 rounded-full bg-brand-500 dark:bg-slate-900"></div>
                              Unitary device
                          </button>
                          <button className="flex-1 py-1.5 px-3 rounded-md text-gray-500 dark:text-slate-400 hover:text-gray-700 dark:hover:text-slate-200 text-xs font-medium flex items-center justify-center gap-1.5 transition-colors">
                              <Layers size={12} />
                              Device group(s)
                          </button>
                      </div>
                      <div>
                          <label className="text-xs font-medium text-gray-500 dark:text-slate-400 mb-1 block">Search or paste comma/space-separated IDs</label>
                          <div className="flex gap-1.5">
                              <div className="relative flex-1">
                                <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 dark:text-slate-400" />
                                <input 
                                    type="text"
                                    placeholder="e.g. 43574, 284108"
                                    value={deviceSearchQuery}
                                    onChange={e => setDeviceSearchQuery(e.target.value)}
                                    className="w-full bg-white dark:bg-slate-900 border border-gray-300 dark:border-slate-600 text-gray-900 dark:text-slate-200 text-sm rounded-lg pl-9 pr-3 py-2 outline-none focus:border-brand-500 focus:ring-1 focus:ring-brand-500"
                                />
                              </div>
                              {parseDeviceIdsInput(deviceSearchQuery).length > 0 && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    const pasted = parseDeviceIdsInput(deviceSearchQuery);
                                    setDraftFilter((p) => ({
                                      ...p,
                                      selectedTransmitterIds: Array.from(new Set([...p.selectedTransmitterIds, ...pasted])),
                                    }));
                                  }}
                                  className="px-2.5 py-2 rounded-lg bg-brand-600 text-white text-xs font-bold hover:bg-brand-700 shrink-0"
                                >
                                  + Select
                                </button>
                              )}
                          </div>
                          
                          <div className="mt-3 max-h-32 overflow-y-auto space-y-1">
                              {availablePlatforms
                                  .filter(id => !deviceSearchQuery.trim() || id.toLowerCase().includes(deviceSearchQuery.trim().toLowerCase()))
                                  .map(id => {
                                    const checked = draftFilter.selectedTransmitterIds.includes(id);
                                    return (
                                      <div 
                                          key={id}
                                          onClick={() => setDraftFilter(prev => ({
                                            ...prev,
                                            selectedTransmitterIds: checked
                                              ? prev.selectedTransmitterIds.filter(p => p !== id)
                                              : [...prev.selectedTransmitterIds, id],
                                          }))}
                                          className={`px-3 py-2 rounded-lg text-sm cursor-pointer flex items-center justify-between transition-colors ${checked ? 'bg-brand-50 dark:bg-emerald-400/10 text-brand-700 dark:text-emerald-400 border border-brand-200 dark:border-emerald-400/20' : 'text-gray-700 dark:text-slate-300 hover:bg-gray-100 dark:hover:bg-slate-700'}`}
                                      >
                                          {id}
                                          {checked && <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M5 13l4 4L19 7"></path></svg>}
                                      </div>
                                    );
                                  })}
                          </div>
                      </div>
                  </div>

                  {/* Location Accuracy Filter */}
                  <div className="bg-gray-50 dark:bg-slate-800 rounded-lg p-4 border border-gray-200 dark:border-slate-700/50">
                      <label className="text-sm font-semibold text-gray-900 dark:text-slate-200 mb-3 flex items-center gap-2">
                          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z"></path><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M15 11a3 3 0 11-6 0 3 3 0 016 0z"></path></svg>
                          Location accuracy
                      </label>
                      <div className="space-y-4">
                          <div>
                              <label className="text-xs font-medium text-gray-500 dark:text-slate-400 mb-1 block">Location Type</label>
                              <select 
                                  value={draftFilter.locationType}
                                  onChange={e => setDraftFilter(p => ({ ...p, locationType: e.target.value as LocationTypeFilter }))}
                                  className="w-full bg-white dark:bg-slate-900 border border-gray-300 dark:border-slate-600 text-gray-900 dark:text-slate-200 text-sm rounded-lg px-3 py-2.5 outline-none focus:border-brand-500 focus:ring-1 focus:ring-brand-500"
                              >
                                  <option value="All">Select... (All)</option>
                                  <option value="GPS">GPS Only</option>
                                  <option value="Doppler">Doppler Only</option>
                              </select>
                          </div>
                          <div>
                              <label className="text-xs font-medium text-gray-500 dark:text-slate-400 mb-1 block">Error radius (for Doppler positions only)</label>
                              <select 
                                  value={draftFilter.locationAccuracy}
                                  onChange={e => setDraftFilter(p => ({ ...p, locationAccuracy: e.target.value as LocationAccuracyFilter }))}
                                  className="w-full bg-white dark:bg-slate-900 border border-gray-300 dark:border-slate-600 text-gray-900 dark:text-slate-200 text-sm rounded-lg px-3 py-2.5 outline-none focus:border-brand-500 focus:ring-1 focus:ring-brand-500"
                              >
                                  <option value="All">All</option>
                                  <option value="high">High Accuracy (&lt; 250m)</option>
                                  <option value="medium">Medium Accuracy (250m - 1500m)</option>
                              </select>
                          </div>
                      </div>
                  </div>
              </div>

              {/* Footer */}
              <div className="p-4 bg-gray-50 dark:bg-slate-900 border-t border-gray-200 dark:border-slate-700/50 flex justify-end gap-3 rounded-b-xl">
                  <button 
                      onClick={() => setFilterOpen(false)}
                      className="px-5 py-2 rounded-lg text-sm font-semibold text-gray-600 hover:text-gray-900 dark:text-slate-300 dark:hover:text-white transition-colors"
                  >
                      Cancel
                  </button>
                  <button 
                      onClick={() => {
                          setAppliedFilter(draftFilter);
                          setFilterOpen(false);
                      }}
                      className="px-5 py-2 rounded-lg text-sm font-bold bg-brand-600 text-white dark:bg-emerald-400 dark:text-slate-900 hover:bg-brand-700 dark:hover:bg-emerald-300 transition-colors shadow-lg shadow-brand-500/20 dark:shadow-emerald-400/20"
                  >
                      Apply
                  </button>
              </div>
            </div>
          </DraggableComponent>
        </div>
      )}
       {/* Add/Edit Argos Modal */}
       {isModalOpen && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 backdrop-blur-sm">
          <DraggableComponent handle=".modal-handle" nodeRef={nodeRef}>
            <div ref={nodeRef} className="bg-white dark:bg-slate-800 rounded-xl shadow-xl w-full max-w-2xl mx-4 overflow-hidden flex flex-col">
              <div className="modal-handle cursor-move px-6 py-4 bg-gray-50 dark:bg-slate-900 border-b border-gray-100 dark:border-slate-700 flex justify-between items-center">
                <h3 className="text-lg font-bold text-gray-900 dark:text-white">{editingRecordId ? 'Edit Argos Record' : 'Add Manual Argos Record'}</h3>
                <button onClick={() => setIsModalOpen(false)} className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200">
                  <X size={20} />
                </button>
              </div>
              
              <div className="p-6 overflow-y-auto max-h-[70vh]">
                <form onSubmit={handleSubmit} className="space-y-4">
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-medium text-gray-700 dark:text-gray-300 mb-1">Platform ID</label>
                      <input type="text" required value={formData.platformId || ''} onChange={e => setFormData({...formData, platformId: e.target.value})} className="w-full border border-gray-200 dark:border-slate-600 dark:bg-slate-900 dark:text-white p-2 rounded text-sm outline-none focus:ring-2 focus:ring-sky-500" />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-gray-700 dark:text-gray-300 mb-1">Timestamp</label>
                      <input type="datetime-local" step="1" required value={formData.timestamp ? formData.timestamp.substring(0, 19) : ''} onChange={e => setFormData({...formData, timestamp: new Date(e.target.value).toISOString()})} className="w-full border border-gray-200 dark:border-slate-600 dark:bg-slate-900 dark:text-white p-2 rounded text-sm outline-none focus:ring-2 focus:ring-sky-500" />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-medium text-gray-700 dark:text-gray-300 mb-1">Latitude</label>
                      <input type="text" required value={formData.lat || ''} onChange={e => setFormData({...formData, lat: e.target.value})} className="w-full border border-gray-200 dark:border-slate-600 dark:bg-slate-900 dark:text-white p-2 rounded text-sm outline-none focus:ring-2 focus:ring-sky-500" />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-gray-700 dark:text-gray-300 mb-1">Longitude</label>
                      <input type="text" required value={formData.lon || ''} onChange={e => setFormData({...formData, lon: e.target.value})} className="w-full border border-gray-200 dark:border-slate-600 dark:bg-slate-900 dark:text-white p-2 rounded text-sm outline-none focus:ring-2 focus:ring-sky-500" />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-medium text-gray-700 dark:text-gray-300 mb-1">Location Class (LC)</label>
                      <input type="text" required value={formData.lc || ''} onChange={e => setFormData({...formData, lc: e.target.value})} className="w-full border border-gray-200 dark:border-slate-600 dark:bg-slate-900 dark:text-white p-2 rounded text-sm outline-none focus:ring-2 focus:ring-sky-500" />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-gray-700 dark:text-gray-300 mb-1">Program ID</label>
                      <input type="text" value={formData.programId || ''} onChange={e => setFormData({...formData, programId: e.target.value})} className="w-full border border-gray-200 dark:border-slate-600 dark:bg-slate-900 dark:text-white p-2 rounded text-sm outline-none focus:ring-2 focus:ring-sky-500" />
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-gray-700 dark:text-gray-300 mb-1">Raw Data (Optional)</label>
                    <textarea rows={3} value={formData.rawData || ''} onChange={e => setFormData({...formData, rawData: e.target.value})} className="w-full border border-gray-200 dark:border-slate-600 dark:bg-slate-900 dark:text-white p-2 rounded text-sm outline-none focus:ring-2 focus:ring-sky-500 font-mono"></textarea>
                  </div>
                </form>
              </div>

              <div className="px-6 py-4 bg-gray-50 dark:bg-slate-900 border-t border-gray-100 dark:border-slate-700 flex justify-end gap-3 flex-shrink-0">
                  <button type="button" onClick={() => setIsModalOpen(false)} className="px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-slate-700 rounded-lg">Cancel</button>
                  <button type="button" onClick={handleSubmit} className="px-4 py-2 bg-sky-600 text-white rounded-lg text-sm font-medium hover:bg-sky-700 flex items-center gap-2">
                    <Save size={16} /> Save Record
                  </button>
              </div>
            </div>
          </DraggableComponent>
        </div>
      )}

      {/* Clear Tracking Data Confirmation Modal */}
      {isClearModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 animate-in fade-in duration-200">
          <div className="bg-white dark:bg-slate-800 rounded-2xl border border-gray-200 dark:border-slate-700 shadow-2xl max-w-lg w-full overflow-hidden">
            {/* Modal Header */}
            <div className="p-5 border-b border-gray-100 dark:border-slate-700/60 flex items-center justify-between bg-red-50/50 dark:bg-red-950/20">
              <div className="flex items-center gap-3">
                <div className="p-2.5 bg-red-100 dark:bg-red-900/40 text-red-600 dark:text-red-400 rounded-xl">
                  <Trash2 size={22} />
                </div>
                <div>
                  <h3 className="text-base font-bold text-gray-900 dark:text-white">
                    Clear Tracking Data
                  </h3>
                  <p className="text-xs text-gray-500 dark:text-gray-400">
                    Delete transmitter tracking coordinates from Firebase
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => !isClearing && setIsClearModalOpen(false)}
                disabled={isClearing}
                className="p-1.5 text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 rounded-lg hover:bg-gray-100 dark:hover:bg-slate-700 disabled:opacity-30"
              >
                <X size={18} />
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-5 space-y-4 text-sm">
              <p className="text-gray-700 dark:text-gray-300 font-medium">
                Are you sure you want to clear tracking coordinates from Firebase? This will wipe the tracking records so you can upload a fresh clean dataset.
              </p>

              {/* Protection Guarantee Notice */}
              <div className="p-3.5 bg-emerald-50/80 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/60 rounded-xl flex items-start gap-3">
                <ShieldCheck className="text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" size={20} />
                <div className="text-xs space-y-1">
                  <span className="font-bold text-emerald-800 dark:text-emerald-300 block">
                    Transmitters & Birds Data Protected
                  </span>
                  <p className="text-emerald-700/90 dark:text-emerald-400/90">
                    The <b>Transmitters registry</b> and <b>Birds database</b> will <b>NOT</b> be deleted. Only telemetry tracking coordinates uploaded via API or Excel are erased.
                  </p>
                </div>
              </div>

              {/* Scope Selection */}
              <div className="space-y-2 pt-1">
                <label className="block text-xs font-bold text-gray-700 dark:text-gray-300">
                  Select Scope to Clear:
                </label>
                <div className="space-y-2">
                  <label className={`flex items-start gap-3 p-3 rounded-xl border cursor-pointer transition-all ${
                    clearScope === 'all'
                      ? 'border-red-400 bg-red-50/40 dark:border-red-600 dark:bg-red-950/20'
                      : 'border-gray-200 dark:border-slate-700 hover:bg-gray-50 dark:hover:bg-slate-700/40'
                  }`}>
                    <input
                      type="radio"
                      name="clearScope"
                      checked={clearScope === 'all'}
                      onChange={() => setClearScope('all')}
                      disabled={isClearing}
                      className="mt-0.5 text-red-600 focus:ring-red-500 cursor-pointer"
                    />
                    <div className="text-xs">
                      <span className="font-bold text-gray-900 dark:text-white block">
                        All Tracking Data (argos_positions + positions) <span className="text-[10px] bg-red-100 text-red-700 dark:bg-red-900/50 dark:text-red-300 px-1.5 py-0.5 rounded font-bold ml-1">Recommended</span>
                      </span>
                      <span className="text-gray-500 dark:text-gray-400 block mt-0.5">
                        Clears both raw Argos messages and processed map positions completely.
                      </span>
                    </div>
                  </label>

                  <label className={`flex items-start gap-3 p-3 rounded-xl border cursor-pointer transition-all ${
                    clearScope === 'argos_positions'
                      ? 'border-red-400 bg-red-50/40 dark:border-red-600 dark:bg-red-950/20'
                      : 'border-gray-200 dark:border-slate-700 hover:bg-gray-50 dark:hover:bg-slate-700/40'
                  }`}>
                    <input
                      type="radio"
                      name="clearScope"
                      checked={clearScope === 'argos_positions'}
                      onChange={() => setClearScope('argos_positions')}
                      disabled={isClearing}
                      className="mt-0.5 text-red-600 focus:ring-red-500 cursor-pointer"
                    />
                    <div className="text-xs">
                      <span className="font-bold text-gray-900 dark:text-white block">
                        Argos Raw Data only (argos_positions)
                      </span>
                      <span className="text-gray-500 dark:text-gray-400 block mt-0.5">
                        Clears only raw telemetry ingested from Argos CLS API or Excel files.
                      </span>
                    </div>
                  </label>

                  <label className={`flex items-start gap-3 p-3 rounded-xl border cursor-pointer transition-all ${
                    clearScope === 'positions'
                      ? 'border-red-400 bg-red-50/40 dark:border-red-600 dark:bg-red-950/20'
                      : 'border-gray-200 dark:border-slate-700 hover:bg-gray-50 dark:hover:bg-slate-700/40'
                  }`}>
                    <input
                      type="radio"
                      name="clearScope"
                      checked={clearScope === 'positions'}
                      onChange={() => setClearScope('positions')}
                      disabled={isClearing}
                      className="mt-0.5 text-red-600 focus:ring-red-500 cursor-pointer"
                    />
                    <div className="text-xs">
                      <span className="font-bold text-gray-900 dark:text-white block">
                        Map Positions only (positions)
                      </span>
                      <span className="text-gray-500 dark:text-gray-400 block mt-0.5">
                        Clears only processed coordinate points displayed on the tracking map.
                      </span>
                    </div>
                  </label>
                </div>
              </div>

              {/* In-progress banner */}
              {isClearing && (
                <div className="p-3 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded-xl flex items-center gap-3 animate-pulse">
                  <Loader2 size={18} className="animate-spin text-amber-600 dark:text-amber-400 shrink-0" />
                  <span className="text-xs font-semibold text-amber-800 dark:text-amber-300">
                    {clearProgress || 'Deleting records from Firebase in batches... Please wait.'}
                  </span>
                </div>
              )}
            </div>

            {/* Modal Footer */}
            <div className="p-4 bg-gray-50 dark:bg-slate-900/50 border-t border-gray-100 dark:border-slate-700/60 flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => setIsClearModalOpen(false)}
                disabled={isClearing}
                className="px-4 py-2 text-xs font-bold text-gray-600 dark:text-gray-400 hover:text-gray-800 dark:hover:text-white bg-white dark:bg-slate-800 border border-gray-200 dark:border-slate-700 rounded-xl transition-colors disabled:opacity-40"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmClear}
                disabled={isClearing}
                className="px-4 py-2 text-xs font-bold text-white bg-red-600 hover:bg-red-700 rounded-xl transition-colors flex items-center gap-2 shadow-xs disabled:opacity-50"
              >
                {isClearing ? (
                  <>
                    <Loader2 size={14} className="animate-spin" />
                    <span>Clearing Records...</span>
                  </>
                ) : (
                  <>
                    <Trash2 size={14} />
                    <span>Confirm & Clear Data</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
