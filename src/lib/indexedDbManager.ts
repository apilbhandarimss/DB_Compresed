import type { BankManifest } from '../shared/types.ts';

const DB_NAME = 'vaultbank_encrypted_cache_v1';
const DB_VERSION = 1;
const STORE_ACTIVE = 'active_bank';
const STORE_STAGING = 'staging_bank';
const KEY_CURRENT = 'current';
const KEY_PENDING = 'pending';

export interface CachedBankRecord {
  id: string;
  manifest: BankManifest;
  ciphertextBuffer: ArrayBuffer;
  downloadedAt: number;
  sourceUrl: string;
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is unavailable in this browser context.'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_ACTIVE)) {
        db.createObjectStore(STORE_ACTIVE, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_STAGING)) {
        db.createObjectStore(STORE_STAGING, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Failed to open IndexedDB.'));
  });
}

export async function getActiveCachedBank(): Promise<CachedBankRecord | null> {
  const db = await openDatabase();
  try {
    return await new Promise<CachedBankRecord | null>((resolve, reject) => {
      const tx = db.transaction(STORE_ACTIVE, 'readonly');
      const req = tx.objectStore(STORE_ACTIVE).get(KEY_CURRENT);
      req.onsuccess = () => resolve((req.result as CachedBankRecord | undefined) || null);
      req.onerror = () => reject(req.error || new Error('Failed to read cached bank.'));
    });
  } finally {
    db.close();
  }
}

/**
 * Atomic two-phase cache update:
 * 1. Writes downloaded ciphertext into staging_bank.
 * 2. Promotes staging_bank -> active_bank and clears staging in a single transaction,
 *    preserving any prior valid cache if a download is interrupted or corrupted.
 */
export async function commitBankAtomically(
  manifest: BankManifest,
  ciphertextBuffer: ArrayBuffer,
  sourceUrl: string,
): Promise<CachedBankRecord> {
  if (ciphertextBuffer.byteLength !== manifest.ciphertextBytes) {
    throw new Error('Cannot cache bank: ciphertext size does not match manifest.');
  }

  const db = await openDatabase();
  const downloadedAt = Date.now();

  try {
    // Phase 1: Stage
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_STAGING, 'readwrite');
      tx.objectStore(STORE_STAGING).put({
        id: KEY_PENDING,
        manifest,
        ciphertextBuffer,
        downloadedAt,
        sourceUrl,
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Failed to stage bank cache.'));
      tx.onabort = () => reject(tx.error || new Error('Staging transaction aborted.'));
    });

    // Phase 2: Atomic swap into active_bank
    const activeRecord: CachedBankRecord = {
      id: KEY_CURRENT,
      manifest,
      ciphertextBuffer,
      downloadedAt,
      sourceUrl,
    };

    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_ACTIVE, STORE_STAGING], 'readwrite');
      tx.objectStore(STORE_ACTIVE).put(activeRecord);
      tx.objectStore(STORE_STAGING).delete(KEY_PENDING);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Failed to commit bank cache.'));
      tx.onabort = () => reject(tx.error || new Error('Commit transaction aborted.'));
    });

    return activeRecord;
  } finally {
    db.close();
  }
}

export async function clearCachedBank(): Promise<void> {
  const db = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_ACTIVE, STORE_STAGING], 'readwrite');
      tx.objectStore(STORE_ACTIVE).delete(KEY_CURRENT);
      tx.objectStore(STORE_STAGING).delete(KEY_PENDING);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Failed to clear IndexedDB cache.'));
    });
  } finally {
    db.close();
  }
}

export async function requestPersistentStorage(): Promise<{
  persisted: boolean | null;
  quotaBytes: number | null;
  usageBytes: number | null;
}> {
  let persisted: boolean | null = null;
  let quotaBytes: number | null = null;
  let usageBytes: number | null = null;

  try {
    if (navigator.storage?.persisted) {
      persisted = await navigator.storage.persisted();
      if (!persisted && navigator.storage.persist) {
        persisted = await navigator.storage.persist();
      }
    }
    if (navigator.storage?.estimate) {
      const estimate = await navigator.storage.estimate();
      quotaBytes = estimate.quota ?? null;
      usageBytes = estimate.usage ?? null;
    }
  } catch {
    // Non-fatal in restricted browser environments
  }

  return { persisted, quotaBytes, usageBytes };
}
