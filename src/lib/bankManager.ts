import type {
  AccessRequestResponse,
  BankManifest,
  CachePhase,
  CacheStats,
  KeyAuthorizeResponse,
  SessionInfo,
  SessionRenewResponse,
  SessionValidateResponse,
  SetupStatusResponse,
} from '../shared/types.ts';
import type { QueryFilters, QueryResult, WorkerFacets } from '../workers/bankDecryptWorker.ts';
import {
  generateEphemeralEcdh,
  sha256Hex,
  unwrapBankDecryptionKey,
} from './cryptoClient.ts';
import {
  clearCachedBank,
  commitBankAtomically,
  getActiveCachedBank,
  requestPersistentStorage,
  type CachedBankRecord,
} from './indexedDbManager.ts';

export interface DownloadProgress {
  loadedBytes: number;
  totalBytes: number;
  percent: number;
}

class WorkerClient {
  private worker: Worker | null = null;
  private nextRequestId = 1;
  private pending = new Map<
    number,
    { resolve: (val: unknown) => void; reject: (err: Error) => void }
  >();

  private ensureWorker(): Worker {
    if (!this.worker) {
      this.worker = new Worker(new URL('../workers/bankDecryptWorker.ts', import.meta.url), {
        type: 'module',
      });
      this.worker.onmessage = (event: MessageEvent<{ requestId: number; ok: boolean; error?: string; facets?: WorkerFacets; result?: QueryResult }>) => {
        const msg = event.data;
        const entry = this.pending.get(msg.requestId);
        if (!entry) return;
        this.pending.delete(msg.requestId);
        if (!msg.ok) {
          entry.reject(new Error(msg.error || 'Worker operation failed.'));
        } else {
          entry.resolve(msg);
        }
      };
      this.worker.onerror = (err) => {
        for (const entry of this.pending.values()) {
          entry.reject(new Error(err.message || 'Worker crashed.'));
        }
        this.pending.clear();
      };
    }
    return this.worker;
  }

  call<T>(payload: Record<string, unknown>): Promise<T> {
    const worker = this.ensureWorker();
    const requestId = this.nextRequestId;
    this.nextRequestId += 1;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(requestId, {
        resolve: resolve as (val: unknown) => void,
        reject,
      });
      worker.postMessage({ ...payload, requestId });
    });
  }

  terminate(): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
      this.pending.clear();
    }
  }
}

export function normalizeSourceBaseUrl(url: string): string {
  let trimmed = url.trim().replace(/\/+$/, '');
  if (!trimmed) throw new Error('Source URL cannot be empty.');
  if (trimmed.endsWith('/manifest.json')) {
    trimmed = trimmed.slice(0, -'/manifest.json'.length).replace(/\/+$/, '');
  } else if (trimmed.endsWith('/bank.enc')) {
    trimmed = trimmed.slice(0, -'/bank.enc'.length).replace(/\/+$/, '');
  }
  if (trimmed.startsWith('/')) return trimmed;

  const parsed = new URL(trimmed);
  if (parsed.protocol !== 'https:') {
    throw new Error('GitHub distribution URL must use HTTPS.');
  }

  // Convert standard GitHub web URLs (github.com/owner/repo[/tree/branch/path]) to raw.githubusercontent.com
  if (parsed.hostname === 'github.com' || parsed.hostname === 'www.github.com') {
    const parts = parsed.pathname.split('/').filter(Boolean);
    if (parts.length >= 2) {
      const [owner, repo, mode, branch, ...rest] = parts;
      if ((mode === 'tree' || mode === 'blob') && branch) {
        const subPath = rest.join('/');
        return `https://raw.githubusercontent.com/${owner}/${repo}/${branch}${subPath ? `/${subPath}` : ''}`;
      }
      return `https://raw.githubusercontent.com/${owner}/${repo}/main`;
    }
  }

  return trimmed;
}

export class QuestionBankManager {
  // Session token & unwrapped CryptoKey exist strictly in memory (never localStorage or IndexedDB)
  private sessionToken: string | null = null;
  private sessionInfo: SessionInfo | null = null;
  private sessionSyncedAtMs = 0;
  private decryptionKey: CryptoKey | null = null;
  private workerClient = new WorkerClient();

  async fetchSetupStatus(): Promise<SetupStatusResponse> {
    const resp = await fetch('/api/setup/status', { cache: 'no-store' });
    if (!resp.ok) {
      throw new Error('Unable to fetch server setup status.');
    }
    return (await resp.json()) as SetupStatusResponse;
  }

  async claimInitialPassphrase(
    passphrase: string,
    label: string,
  ): Promise<{ ok: boolean; adminTokenOnce: string; note: string }> {
    const resp = await fetch('/api/setup/status', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passphrase, label }),
    });
    const data = (await resp.json()) as {
      ok?: boolean;
      adminTokenOnce?: string;
      note?: string;
      message?: string;
    };
    if (!resp.ok) {
      throw new Error(data.message || 'Initial setup failed.');
    }
    return {
      ok: true,
      adminTokenOnce: data.adminTokenOnce || '',
      note: data.note || '',
    };
  }

  async fetchRemoteManifest(sourceBaseUrl: string): Promise<BankManifest> {
    const base = normalizeSourceBaseUrl(sourceBaseUrl);
    const manifestUrl = `${base}/manifest.json`;
    let resp: Response;
    try {
      resp = await fetch(manifestUrl, {
        cache: 'no-cache',
      });
    } catch (err) {
      const detail = err instanceof Error ? err.message : 'Network/CORS error';
      throw new Error(
        `Failed to fetch manifest.json from "${manifestUrl}" (${detail}). Check the URL or switch to /demo-bank for the built-in preview bank.`,
      );
    }
    if (!resp.ok) {
      throw new Error(
        `Failed to fetch manifest.json from "${manifestUrl}" (HTTP ${resp.status}). Verify the URL points to the folder containing manifest.json (e.g. include /dist-bank if nested), or use /demo-bank.`,
      );
    }
    const manifest = (await resp.json()) as BankManifest;
    if (!manifest.bankVersion || !manifest.ciphertextSha256 || !manifest.ivB64) {
      throw new Error('Remote manifest.json is missing required cryptographic fields.');
    }
    return manifest;
  }

  async inspectCacheAndSyncState(sourceBaseUrl: string): Promise<{
    stats: CacheStats;
    remoteManifest: BankManifest | null;
    cachedRecord: CachedBankRecord | null;
    phase: CachePhase;
  }> {
    const storageInfo = await requestPersistentStorage();
    const cachedRecord = await getActiveCachedBank();

    let remoteManifest: BankManifest | null = null;
    let integrityVerified = false;

    if (cachedRecord) {
      const actualSha = await sha256Hex(cachedRecord.ciphertextBuffer);
      integrityVerified = actualSha === cachedRecord.manifest.ciphertextSha256;
    }

    try {
      remoteManifest = await this.fetchRemoteManifest(sourceBaseUrl);
    } catch {
      // Offline or remote unreachable: still allow unlocking verified local cache
    }

    const hasValidCache = Boolean(cachedRecord && integrityVerified);
    const updateAvailable = Boolean(
      remoteManifest &&
        (!hasValidCache ||
          cachedRecord!.manifest.bankVersion !== remoteManifest.bankVersion ||
          cachedRecord!.manifest.ciphertextSha256 !== remoteManifest.ciphertextSha256),
    );

    const stats: CacheStats = {
      hasCachedBank: hasValidCache,
      cachedVersion: cachedRecord?.manifest.bankVersion || null,
      remoteVersion: remoteManifest?.bankVersion || null,
      updateAvailable,
      ciphertextBytes:
        cachedRecord?.manifest.ciphertextBytes || remoteManifest?.ciphertextBytes || 0,
      questionCount:
        cachedRecord?.manifest.questionCount || remoteManifest?.questionCount || null,
      downloadedAt: cachedRecord?.downloadedAt || null,
      integrityVerified,
      persistentStorageGranted: storageInfo.persisted,
      sourceUrl: sourceBaseUrl,
    };

    return {
      stats,
      remoteManifest,
      cachedRecord: hasValidCache ? cachedRecord : null,
      phase: hasValidCache ? 'cached' : 'idle',
    };
  }

  /**
   * Downloads encrypted bank directly from GitHub ONLY when missing, outdated,
   * or failing local SHA-256 verification. Uses atomic staging -> active promotion.
   */
  async ensureEncryptedBankCached(
    sourceBaseUrl: string,
    onProgress?: (progress: DownloadProgress) => void,
    onPhase?: (phase: CachePhase) => void,
  ): Promise<CachedBankRecord> {
    const base = normalizeSourceBaseUrl(sourceBaseUrl);
    onPhase?.('checking');

    const existing = await getActiveCachedBank();
    let remoteManifest: BankManifest | null = null;

    try {
      remoteManifest = await this.fetchRemoteManifest(base);
    } catch (err) {
      if (existing) {
        const existingSha = await sha256Hex(existing.ciphertextBuffer);
        if (existingSha === existing.manifest.ciphertextSha256) {
          onPhase?.('cached');
          return existing;
        }
      }
      throw err;
    }

    if (existing) {
      const matchesVersion =
        existing.manifest.bankVersion === remoteManifest.bankVersion &&
        existing.manifest.ciphertextSha256 === remoteManifest.ciphertextSha256;

      if (matchesVersion) {
        const actualSha = await sha256Hex(existing.ciphertextBuffer);
        if (actualSha === remoteManifest.ciphertextSha256) {
          onPhase?.('cached');
          return existing;
        }
      }
    }

    onPhase?.('downloading');
    const encFileName = remoteManifest.encryptedFileName || 'bank.enc';
    const response = await fetch(`${base}/${encFileName}`, {
      cache: 'default',
    });
    if (!response.ok) {
      throw new Error(`Direct download failed (${response.status}).`);
    }

    const totalBytes =
      Number(response.headers.get('content-length')) || remoteManifest.ciphertextBytes;
    const reader = response.body?.getReader();

    let downloadedBuffer: ArrayBuffer;
    if (reader) {
      const chunks: Uint8Array[] = [];
      let loadedBytes = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          chunks.push(value);
          loadedBytes += value.byteLength;
          onProgress?.({
            loadedBytes,
            totalBytes,
            percent: totalBytes > 0 ? Math.min(100, Math.round((loadedBytes / totalBytes) * 100)) : 0,
          });
        }
      }
      const combined = new Uint8Array(new ArrayBuffer(loadedBytes));
      let offset = 0;
      for (const chunk of chunks) {
        combined.set(chunk, offset);
        offset += chunk.byteLength;
      }
      downloadedBuffer = combined.buffer;
    } else {
      downloadedBuffer = await response.arrayBuffer();
      onProgress?.({
        loadedBytes: downloadedBuffer.byteLength,
        totalBytes: downloadedBuffer.byteLength,
        percent: 100,
      });
    }

    onPhase?.('verifying');
    if (downloadedBuffer.byteLength !== remoteManifest.ciphertextBytes) {
      throw new Error(
        `Downloaded size mismatch (expected ${remoteManifest.ciphertextBytes} bytes, got ${downloadedBuffer.byteLength}).`,
      );
    }

    const actualSha = await sha256Hex(downloadedBuffer);
    if (actualSha !== remoteManifest.ciphertextSha256) {
      throw new Error('Downloaded bank failed SHA-256 integrity verification.');
    }

    const committed = await commitBankAtomically(remoteManifest, downloadedBuffer, base);
    onPhase?.('cached');
    return committed;
  }

  async requestAccessSession(userId: string, passphrase: string): Promise<{
    session: SessionInfo;
    syncedAtClientMs: number;
  }> {
    const resp = await fetch('/api/access/request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId, passphrase }),
    });
    const data = (await resp.json()) as AccessRequestResponse & { message?: string };
    if (!resp.ok) {
      throw new Error(data.message || 'Access denied.');
    }
    this.sessionToken = data.sessionToken;
    this.sessionInfo = data.session;
    this.sessionSyncedAtMs = Date.now();
    return {
      session: data.session,
      syncedAtClientMs: this.sessionSyncedAtMs,
    };
  }

  async validateServerSession(): Promise<{ session: SessionInfo; syncedAtClientMs: number }> {
    if (!this.sessionToken) {
      throw new Error('No active session in memory.');
    }
    const resp = await fetch('/api/session/validate', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.sessionToken}`,
      },
    });
    const data = (await resp.json()) as SessionValidateResponse & { message?: string; error?: string };
    if (!resp.ok) {
      if (resp.status === 401 || resp.status === 403) {
        await this.lockAndClearMemoryKey();
      }
      throw new Error(data.message || 'Session validation failed.');
    }
    this.sessionInfo = data.session;
    this.sessionSyncedAtMs = Date.now();
    return {
      session: data.session,
      syncedAtClientMs: this.sessionSyncedAtMs,
    };
  }

  async renewServerSession(): Promise<{ session: SessionInfo; syncedAtClientMs: number }> {
    if (!this.sessionToken) {
      throw new Error('No active session to renew.');
    }
    const resp = await fetch('/api/session/renew', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.sessionToken}`,
      },
    });
    const data = (await resp.json()) as SessionRenewResponse & { message?: string };
    if (!resp.ok) {
      if (resp.status === 401 || resp.status === 403) {
        await this.lockAndClearMemoryKey();
      }
      throw new Error(data.message || 'Session renewal failed.');
    }
    this.sessionToken = data.sessionToken;
    this.sessionInfo = data.session;
    this.sessionSyncedAtMs = Date.now();
    return {
      session: data.session,
      syncedAtClientMs: this.sessionSyncedAtMs,
    };
  }

  async authorizeAndDecryptBank(cachedRecord: CachedBankRecord): Promise<{
    facets: WorkerFacets;
    session: SessionInfo;
    syncedAtClientMs: number;
  }> {
    if (!this.sessionToken) {
      throw new Error('Authenticate first to authorize decryption.');
    }

    // 1. Generate ephemeral non-extractable client ECDH keypair
    const ecdh = await generateEphemeralEcdh();

    // 2. Request wrapped master key from Vercel (tiny payload < 1 KB)
    const resp = await fetch('/api/key/authorize', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.sessionToken}`,
      },
      body: JSON.stringify({
        bankVersion: cachedRecord.manifest.bankVersion,
        clientPublicKeyJwk: ecdh.publicKeyJwk,
      }),
    });

    const data = (await resp.json()) as KeyAuthorizeResponse & { message?: string };
    if (!resp.ok) {
      if (resp.status === 401 || resp.status === 403) {
        await this.lockAndClearMemoryKey();
      }
      throw new Error(data.message || 'Decryption authorization failed.');
    }

    this.sessionInfo = data.session;
    this.sessionSyncedAtMs = Date.now();

    // 3. Unwrap into non-extractable in-memory CryptoKey
    this.decryptionKey = await unwrapBankDecryptionKey(ecdh.privateKey, data);

    // 4. Decrypt, decompress, verify SHA-256, and index inside Web Worker
    const workerResp = await this.workerClient.call<{ facets: WorkerFacets }>({
      type: 'DECRYPT_AND_LOAD',
      key: this.decryptionKey,
      manifest: cachedRecord.manifest,
      ciphertextBuffer: cachedRecord.ciphertextBuffer,
    });

    return {
      facets: workerResp.facets,
      session: data.session,
      syncedAtClientMs: this.sessionSyncedAtMs,
    };
  }

  async queryQuestions(filters: QueryFilters): Promise<QueryResult> {
    const resp = await this.workerClient.call<{ result: QueryResult }>({
      type: 'QUERY',
      filters,
    });
    return resp.result;
  }

  async lockAndClearMemoryKey(): Promise<void> {
    this.sessionToken = null;
    this.sessionInfo = null;
    this.decryptionKey = null;
    try {
      await this.workerClient.call({ type: 'LOCK' });
    } catch {
      this.workerClient.terminate();
    }
  }

  async purgeLocalCache(): Promise<void> {
    await this.lockAndClearMemoryKey();
    await clearCachedBank();
  }

  getActiveSession(): { session: SessionInfo | null; syncedAtClientMs: number } {
    return {
      session: this.sessionInfo,
      syncedAtClientMs: this.sessionSyncedAtMs,
    };
  }

  hasSessionInMemory(): boolean {
    return Boolean(this.sessionToken && this.sessionInfo);
  }
}

export const bankManager = new QuestionBankManager();
