import { describe, it, expect, beforeEach } from 'vitest';
import {
  activateSavedKey,
  getDefaultAiSettings,
  loadAiVaultSync,
  mergeAiSettings,
  removeSavedKey,
  saveAiVaultLocal,
  SETTINGS_STORAGE_KEY,
  upsertSavedKey,
} from '../src/services/aiKeyVault';

describe('aiKeyVault', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('saves every introduced API key without overwriting previous keys and supports switching', () => {
    let vault = getDefaultAiSettings();

    vault = upsertSavedKey(vault, {
      provider: 'gemini',
      apiKey: 'AIzaSyFirstGeminiKey1234',
      model: 'gemini-2.5-flash',
      label: 'Gemini Personal',
    });
    vault = upsertSavedKey(vault, {
      provider: 'gemini',
      apiKey: 'AIzaSySecondGeminiKey5678',
      model: 'gemini-2.5-pro',
      label: 'Gemini Office',
    });
    vault = upsertSavedKey(vault, {
      provider: 'custom',
      apiKey: 'gsk_groqTestKey9999',
      model: 'llama-3.3-70b-versatile',
      baseUrl: 'https://api.groq.com/openai/v1',
      label: 'Groq Fast',
    });

    expect(vault.savedKeys).toHaveLength(3);
    expect(vault.activeProvider).toBe('custom');
    expect(vault.models.custom).toBe('llama-3.3-70b-versatile');
    expect(vault.customBaseUrl).toBe('https://api.groq.com/openai/v1');

    // Switch back to the first Gemini key
    const firstKey = vault.savedKeys!.find((k) => k.label === 'Gemini Personal')!;
    vault = activateSavedKey(vault, firstKey.id);
    expect(vault.activeProvider).toBe('gemini');
    expect(vault.activeKeyId).toBe(firstKey.id);
    expect(vault.keys.gemini).toBe('AIzaSyFirstGeminiKey1234');
    expect(vault.models.gemini).toBe('gemini-2.5-flash');
  });

  it('persists saved keys across refresh via localStorage and restores via cloud/IDB merge', () => {
    let vault = getDefaultAiSettings();
    vault = upsertSavedKey(vault, {
      provider: 'openai',
      apiKey: 'sk-proj-test1234567890',
      model: 'gpt-4o',
      label: 'OpenAI Main',
    });
    vault = upsertSavedKey(vault, {
      provider: 'gemini',
      apiKey: 'AIzaSyPersistedGemKey001',
      model: 'gemini-2.5-flash',
      label: 'Gemini Field',
    });

    const savedOk = saveAiVaultLocal(vault);
    expect(savedOk).toBe(true);
    expect(window.localStorage.getItem(SETTINGS_STORAGE_KEY)).toBeTruthy();

    // Simulated refresh loading from storage
    const reloaded = loadAiVaultSync();
    expect(reloaded.savedKeys).toHaveLength(2);
    expect(reloaded.activeProvider).toBe('gemini');
    expect(reloaded.keys.gemini).toBe('AIzaSyPersistedGemKey001');
    expect(reloaded.keys.openai).toBe('sk-proj-test1234567890');

    // Simulated recovery if localStorage was wiped but remote/IDB has backup
    window.localStorage.clear();
    const emptyLocal = loadAiVaultSync();
    const recovered = mergeAiSettings(emptyLocal, reloaded);
    expect(recovered.savedKeys).toHaveLength(2);
    expect(recovered.keys.gemini).toBe('AIzaSyPersistedGemKey001');
    expect(recovered.keys.openai).toBe('sk-proj-test1234567890');
  });

  it('removes a key intentionally and prevents resurrection during merge', () => {
    let vault = getDefaultAiSettings();
    vault = upsertSavedKey(vault, {
      provider: 'gemini',
      apiKey: 'AIzaKeyKeep1111',
      label: 'Keep',
    });
    vault = upsertSavedKey(vault, {
      provider: 'openai',
      apiKey: 'sk-KeyRemove2222',
      label: 'Remove',
    });

    const remoteBackup = { ...vault, savedKeys: [...(vault.savedKeys || [])] };
    const removeTarget = vault.savedKeys!.find((k) => k.label === 'Remove')!;
    const afterDelete = removeSavedKey(vault, removeTarget.id);

    expect(afterDelete.savedKeys).toHaveLength(1);
    expect(afterDelete.savedKeys![0].label).toBe('Keep');
    expect(afterDelete.keys.openai).toBeUndefined();

    const merged = mergeAiSettings(afterDelete, remoteBackup);
    expect(merged.savedKeys).toHaveLength(1);
    expect(merged.savedKeys![0].label).toBe('Keep');
  });
});
