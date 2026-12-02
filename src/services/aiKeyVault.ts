import { doc, getDoc, setDoc } from 'firebase/firestore';
import { auth, db } from '../../firebase';
import {
  AI_PROVIDERS,
  AiModelSettings,
  AiProviderId,
  SavedAiKeyEntry,
} from './aiAssistantEngine';

export const SETTINGS_STORAGE_KEY = 'raf_ai_model_settings';
const LEGACY_GEMINI_KEY = 'gemini_api_key';
const IDB_NAME = 'hbtrack_ai_vault_db';
const IDB_STORE = 'settings';
const IDB_KEY = 'ai_model_settings';

export interface StoredAiSettings extends AiModelSettings {
  updatedAt?: number;
  deletedSignatures?: string[];
}

export interface VaultSaveResult {
  localSaved: boolean;
  idbSaved: boolean;
  cloudSaved: boolean;
  error?: string;
}

export function getDefaultAiSettings(): StoredAiSettings {
  return {
    activeProvider: 'gemini',
    keys: {},
    models: {
      gemini: 'gemini-2.5-flash',
      openai: 'gpt-4o',
      anthropic: 'claude-sonnet-4-20250514',
      deepseek: 'deepseek-chat',
      openrouter: 'google/gemini-2.5-flash',
      custom: '',
    },
    customBaseUrl: 'https://api.openai.com/v1',
    savedKeys: [],
    deletedSignatures: [],
    updatedAt: 0,
  };
}

export function getKeySignature(provider: AiProviderId, apiKey: string): string {
  return `${provider}::${apiKey.trim()}`;
}

export function maskApiKey(rawKey: string): string {
  const k = rawKey.trim();
  if (!k) return '';
  if (k.length <= 8) return `${k.slice(0, 2)}••••`;
  return `${k.slice(0, 4)}••••${k.slice(-4)}`;
}

function getProviderShortLabel(provider: AiProviderId): string {
  const def = AI_PROVIDERS.find((p) => p.id === provider);
  if (!def) return provider;
  return def.label
    .replace('Google ', '')
    .replace('Anthropic ', '')
    .replace(' (OpenAI API)', '');
}

/**
 * Normalizes settings and guarantees every non-empty provider key in `settings.keys`
 * also has a corresponding entry in `savedKeys` so no introduced key is ever orphaned.
 */
export function normalizeAiSettings(raw?: Partial<StoredAiSettings> | null): StoredAiSettings {
  const defaults = getDefaultAiSettings();
  const base: StoredAiSettings = {
    activeProvider: (raw?.activeProvider as AiProviderId) || defaults.activeProvider,
    activeKeyId: raw?.activeKeyId,
    keys: { ...(raw?.keys || {}) },
    models: { ...defaults.models, ...(raw?.models || {}) },
    customBaseUrl: raw?.customBaseUrl || defaults.customBaseUrl,
    savedKeys: Array.isArray(raw?.savedKeys)
      ? raw!.savedKeys
          .filter((entry): entry is SavedAiKeyEntry => Boolean(entry && entry.apiKey && entry.provider))
          .map((entry) => ({
            ...entry,
            apiKey: entry.apiKey.trim(),
            model: (entry.model || defaults.models[entry.provider] || '').trim(),
            label: (entry.label || '').trim() || `${getProviderShortLabel(entry.provider)} (${maskApiKey(entry.apiKey)})`,
          }))
      : [],
    deletedSignatures: Array.isArray(raw?.deletedSignatures) ? [...raw!.deletedSignatures] : [],
    updatedAt: typeof raw?.updatedAt === 'number' ? raw.updatedAt : 0,
  };

  // Deduplicate savedKeys by signature (keep first occurrence)
  const seenSig = new Set<string>();
  const deduped: SavedAiKeyEntry[] = [];
  for (const item of base.savedKeys || []) {
    const sig = getKeySignature(item.provider, item.apiKey);
    if (seenSig.has(sig)) continue;
    seenSig.add(sig);
    deduped.push(item);
  }

  // Ensure any key present in `base.keys` exists in `savedKeys`
  (Object.keys(base.keys) as AiProviderId[]).forEach((prov) => {
    const val = (base.keys[prov] || '').trim();
    if (!val) return;
    const sig = getKeySignature(prov, val);
    if (!seenSig.has(sig)) {
      seenSig.add(sig);
      const countForProv = deduped.filter((k) => k.provider === prov).length + 1;
      deduped.unshift({
        id: `key_${prov}_${Date.now()}_${countForProv}`,
        label: `${getProviderShortLabel(prov)} Key #${countForProv}`,
        provider: prov,
        model: (base.models[prov] || defaults.models[prov] || '').trim(),
        ...(prov === 'custom' && base.customBaseUrl ? { baseUrl: base.customBaseUrl } : {}),
        apiKey: val,
        createdAt: new Date().toISOString(),
        lastUsedAt: new Date().toISOString(),
      });
    }
  });

  base.savedKeys = deduped;

  // Ensure activeKeyId resolves cleanly if active provider has a matching saved key
  const activeKeyVal = (base.keys[base.activeProvider] || '').trim();
  if (!base.activeKeyId && activeKeyVal) {
    const match = deduped.find(
      (k) => k.provider === base.activeProvider && k.apiKey === activeKeyVal
    );
    if (match) base.activeKeyId = match.id;
  }

  return base;
}

/**
 * Adds or updates a key entry in the vault and activates it, preserving all previously saved keys.
 */
export function upsertSavedKey(
  current: StoredAiSettings,
  input: {
    provider: AiProviderId;
    apiKey: string;
    model?: string;
    baseUrl?: string;
    label?: string;
  }
): StoredAiSettings {
  const cleanKey = input.apiKey.trim();
  if (!cleanKey) return current;

  const base = normalizeAiSettings(current);
  const defaults = getDefaultAiSettings();
  const sig = getKeySignature(input.provider, cleanKey);
  const nowIso = new Date().toISOString();
  const resolvedModel = (input.model ?? base.models[input.provider] ?? defaults.models[input.provider] ?? '').trim();
  const existing = (base.savedKeys || []).find((k) => getKeySignature(k.provider, k.apiKey) === sig);
  const countForProv = (base.savedKeys || []).filter((k) => k.provider === input.provider).length + 1;
  const cleanLabel =
    (input.label || '').trim() ||
    existing?.label ||
    `${getProviderShortLabel(input.provider)} Key #${countForProv}`;

  let nextSavedKeys: SavedAiKeyEntry[];
  let chosenId: string;

  if (existing) {
    chosenId = existing.id;
    const updated: SavedAiKeyEntry = {
      ...existing,
      label: cleanLabel,
      model: resolvedModel || existing.model,
      baseUrl: input.provider === 'custom' ? (input.baseUrl ?? existing.baseUrl ?? base.customBaseUrl) : existing.baseUrl,
      lastUsedAt: nowIso,
    };
    nextSavedKeys = [updated, ...(base.savedKeys || []).filter((k) => k.id !== existing.id)];
  } else {
    chosenId = `key_${input.provider}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const created: SavedAiKeyEntry = {
      id: chosenId,
      label: cleanLabel,
      provider: input.provider,
      model: resolvedModel,
      ...(input.provider === 'custom' ? { baseUrl: (input.baseUrl ?? base.customBaseUrl ?? '').trim() } : {}),
      apiKey: cleanKey,
      createdAt: nowIso,
      lastUsedAt: nowIso,
    };
    nextSavedKeys = [created, ...(base.savedKeys || [])];
  }

  return {
    ...base,
    activeProvider: input.provider,
    activeKeyId: chosenId,
    keys: {
      ...base.keys,
      [input.provider]: cleanKey,
    },
    models: {
      ...base.models,
      [input.provider]: resolvedModel,
    },
    customBaseUrl:
      input.provider === 'custom' && (input.baseUrl ?? '').trim()
        ? input.baseUrl!.trim()
        : base.customBaseUrl,
    savedKeys: nextSavedKeys,
    deletedSignatures: (base.deletedSignatures || []).filter((s) => s !== sig),
    updatedAt: Date.now(),
  };
}

/**
 * Switches the active AI provider, model, base URL, and key to an existing saved key profile.
 */
export function activateSavedKey(current: StoredAiSettings, keyId: string): StoredAiSettings {
  const base = normalizeAiSettings(current);
  const target = (base.savedKeys || []).find((k) => k.id === keyId);
  if (!target) return base;

  const nowIso = new Date().toISOString();
  const updatedList = (base.savedKeys || []).map((k) =>
    k.id === keyId ? { ...k, lastUsedAt: nowIso } : k
  );

  return {
    ...base,
    activeProvider: target.provider,
    activeKeyId: target.id,
    keys: {
      ...base.keys,
      [target.provider]: target.apiKey,
    },
    models: {
      ...base.models,
      [target.provider]: target.model || base.models[target.provider] || '',
    },
    customBaseUrl:
      target.provider === 'custom' && target.baseUrl
        ? target.baseUrl
        : base.customBaseUrl,
    savedKeys: updatedList,
    updatedAt: Date.now(),
  };
}

/**
 * Deletes a saved key profile from the vault and cleanly switches activeKeyId if it was active.
 */
export function removeSavedKey(current: StoredAiSettings, keyId: string): StoredAiSettings {
  const base = normalizeAiSettings(current);
  const target = (base.savedKeys || []).find((k) => k.id === keyId);
  if (!target) return base;

  const sig = getKeySignature(target.provider, target.apiKey);
  const remaining = (base.savedKeys || []).filter((k) => k.id !== keyId);
  const nextKeys = { ...base.keys };

  if ((nextKeys[target.provider] || '').trim() === target.apiKey) {
    const fallbackSameProv = remaining.find((k) => k.provider === target.provider);
    if (fallbackSameProv) {
      nextKeys[target.provider] = fallbackSameProv.apiKey;
    } else {
      delete nextKeys[target.provider];
    }
  }

  let nextActiveId = base.activeKeyId;
  let nextActiveProvider = base.activeProvider;
  if (base.activeKeyId === keyId) {
    const sameProvNext = remaining.find((k) => k.provider === target.provider);
    const anyNext = sameProvNext || remaining[0];
    nextActiveId = anyNext?.id;
    if (anyNext) {
      nextActiveProvider = anyNext.provider;
    }
  }

  return {
    ...base,
    activeProvider: nextActiveProvider,
    activeKeyId: nextActiveId,
    keys: nextKeys,
    savedKeys: remaining,
    deletedSignatures: Array.from(new Set([...(base.deletedSignatures || []), sig])).slice(-50),
    updatedAt: Date.now(),
  };
}

/**
 * Merges two vault snapshots (e.g. localStorage + Firestore/IndexedDB), preserving saved keys
 * across refreshes while respecting explicit deletion tombstones and newer active selections.
 */
export function mergeAiSettings(
  primary: StoredAiSettings,
  secondary?: Partial<StoredAiSettings> | null
): StoredAiSettings {
  const a = normalizeAiSettings(primary);
  if (!secondary) return a;
  const b = normalizeAiSettings(secondary);

  const tombstones = new Set<string>([
    ...(a.deletedSignatures || []),
    ...(b.deletedSignatures || []),
  ]);

  const bySig = new Map<string, SavedAiKeyEntry>();
  const aIsNewer = (a.updatedAt || 0) >= (b.updatedAt || 0);
  const firstList = aIsNewer ? a.savedKeys || [] : b.savedKeys || [];
  const secondList = aIsNewer ? b.savedKeys || [] : a.savedKeys || [];

  for (const item of [...firstList, ...secondList]) {
    const sig = getKeySignature(item.provider, item.apiKey);
    if (tombstones.has(sig)) continue;
    if (!bySig.has(sig)) bySig.set(sig, item);
  }

  const newer = aIsNewer ? a : b;
  const older = aIsNewer ? b : a;

  const mergedKeys: Partial<Record<AiProviderId, string>> = {};
  (Object.keys({ ...older.keys, ...newer.keys }) as AiProviderId[]).forEach((prov) => {
    const cand = (newer.keys[prov] || older.keys[prov] || '').trim();
    if (cand && !tombstones.has(getKeySignature(prov, cand))) {
      mergedKeys[prov] = cand;
    }
  });

  // Backfill active keys from merged savedKeys if missing
  for (const entry of bySig.values()) {
    if (!mergedKeys[entry.provider]) {
      mergedKeys[entry.provider] = entry.apiKey;
    }
  }

  return normalizeAiSettings({
    activeProvider: newer.activeProvider || older.activeProvider,
    activeKeyId: newer.activeKeyId || older.activeKeyId,
    keys: mergedKeys,
    models: { ...older.models, ...newer.models },
    customBaseUrl: newer.customBaseUrl || older.customBaseUrl,
    savedKeys: Array.from(bySig.values()),
    deletedSignatures: Array.from(tombstones),
    updatedAt: Math.max(a.updatedAt || 0, b.updatedAt || 0),
  });
}

export function loadAiVaultSync(): StoredAiSettings {
  if (typeof window === 'undefined' || !window.localStorage) {
    return getDefaultAiSettings();
  }
  try {
    const legacyGeminiKey = window.localStorage.getItem(LEGACY_GEMINI_KEY) || '';
    const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return normalizeAiSettings({
        ...parsed,
        keys: {
          ...(legacyGeminiKey ? { gemini: legacyGeminiKey } : {}),
          ...(parsed.keys || {}),
        },
      });
    }
    if (legacyGeminiKey) {
      return normalizeAiSettings({ keys: { gemini: legacyGeminiKey } });
    }
  } catch {
    // Ignore storage restriction or corrupt JSON
  }
  return getDefaultAiSettings();
}

export function saveAiVaultLocal(settings: StoredAiSettings): boolean {
  if (typeof window === 'undefined' || !window.localStorage) return false;
  try {
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
    const gemKey = (settings.keys.gemini || '').trim();
    if (gemKey) window.localStorage.setItem(LEGACY_GEMINI_KEY, gemKey);
    else window.localStorage.removeItem(LEGACY_GEMINI_KEY);
    return true;
  } catch {
    return false;
  }
}

function openVaultDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const database = req.result;
        if (!database.objectStoreNames.contains(IDB_STORE)) {
          database.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function saveAiVaultIdb(settings: StoredAiSettings): Promise<boolean> {
  const database = await openVaultDb();
  if (!database) return false;
  return new Promise((resolve) => {
    try {
      const tx = database.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(settings, IDB_KEY);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

async function loadAiVaultIdb(): Promise<StoredAiSettings | null> {
  const database = await openVaultDb();
  if (!database) return null;
  return new Promise((resolve) => {
    try {
      const tx = database.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(IDB_KEY);
      req.onsuccess = () => resolve(req.result ? normalizeAiSettings(req.result) : null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function resolveCloudDocId(userId?: string | null): string {
  const uid = (userId || auth?.currentUser?.uid || '').trim();
  return uid ? `ai_keys_${uid}` : 'ai_keys_shared';
}

export async function persistAiVaultEverywhere(
  settings: StoredAiSettings,
  userId?: string | null
): Promise<VaultSaveResult> {
  const normalized = normalizeAiSettings({
    ...settings,
    updatedAt: settings.updatedAt || Date.now(),
  });
  const localSaved = saveAiVaultLocal(normalized);
  const idbSaved = await saveAiVaultIdb(normalized);

  let cloudSaved = false;
  let errorMsg: string | undefined;
  if (auth?.currentUser || userId) {
    try {
      const docId = resolveCloudDocId(userId);
      await setDoc(doc(db, 'keys', docId), normalized);
      cloudSaved = true;
    } catch (err: any) {
      errorMsg = err?.message || 'Cloud sync failed';
    }
  }

  return {
    localSaved,
    idbSaved,
    cloudSaved,
    error: !localSaved && !idbSaved && !cloudSaved ? errorMsg || 'Failed to save API key.' : undefined,
  };
}

export async function loadAiVaultFromCloudAndIdb(
  userId?: string | null
): Promise<StoredAiSettings> {
  let merged = loadAiVaultSync();

  const idbSettings = await loadAiVaultIdb();
  if (idbSettings) {
    merged = mergeAiSettings(merged, idbSettings);
  }

  if (auth?.currentUser || userId) {
    try {
      const docId = resolveCloudDocId(userId);
      const snap = await getDoc(doc(db, 'keys', docId));
      if (snap.exists()) {
        merged = mergeAiSettings(merged, snap.data() as Partial<StoredAiSettings>);
      }
    } catch {
      // Ignore offline/network read errors and rely on IDB/localStorage
    }
  }

  saveAiVaultLocal(merged);
  void saveAiVaultIdb(merged);
  return merged;
}
