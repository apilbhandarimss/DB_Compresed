/**
 * Standalone, zero-dependency browser SDK for integrating VaultBank into any
 * external web application (Next.js, React, Vue, Svelte, or Vanilla TS).
 *
 * Security model:
 * - Encryption keys remain strictly on the Vercel key server.
 * - Encrypted database downloads go directly from GitHub to the browser's IndexedDB.
 * - Unwrapped CryptoKeys, session tokens, and decrypted records live strictly in JS memory.
 */

export interface VaultBankClientOptions {
  /** Base URL of your VaultBank Vercel API deployment (e.g. "https://vault-api.vercel.app") */
  apiBaseUrl: string;
  /** Optional GitHub raw/jsDelivr base URL. If omitted, discovered via GET /api/pipeline/config */
  githubDatabaseUrl?: string;
  /** Optional IndexedDB namespace if your app hosts multiple separate databases */
  cacheNamespace?: string;
}

export interface RemoteDatabaseManifest {
  formatVersion: number;
  bankVersion: string;
  algorithm: 'AES-256-GCM';
  compression: 'gzip' | 'none';
  ivB64: string;
  aad: string;
  plaintextSha256: string;
  ciphertextSha256: string;
  plaintextBytes: number;
  ciphertextBytes: number;
  questionCount: number;
  releasedAt: string;
  encryptedFileName?: string;
}

export interface VaultSessionInfo {
  sessionId: string;
  userId: string;
  issuedAt: number;
  expiresAt: number;
  serverTime: number;
  ttlSeconds: number;
}

export interface PipelineConfigResponse {
  defaultDatabaseUrl: string;
  databases: Array<{ id: string; githubUrl: string }>;
  protocol: {
    cipher: string;
    compression: Array<'gzip' | 'none'>;
    keyWrap: string;
    sessionTtlHours: number;
    keyConfigured: boolean;
  };
  endpoints: Record<string, string>;
}

export interface DatabaseQueryOptions {
  exam?: string;
  subject?: string;
  chapter?: string;
  difficulty?: string;
  language?: string;
  search?: string;
  offset?: number;
  limit?: number;
}

function flattenBankJson<T extends Record<string, unknown>>(parsed: unknown): T[] {
  const isObjArray = (v: unknown): v is T[] =>
    Array.isArray(v) && (v.length === 0 || (typeof v[0] === 'object' && v[0] !== null));

  if (isObjArray(parsed)) return parsed;
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Invalid decrypted database JSON structure.');
  }
  const root = parsed as Record<string, unknown>;
  if (isObjArray(root.questions)) return root.questions;

  const flat: T[] = [];
  for (const [topKey, topVal] of Object.entries(root)) {
    if (isObjArray(topVal)) {
      for (const item of topVal) {
        flat.push({ subject: topKey, ...item });
      }
    } else if (topVal && typeof topVal === 'object' && !Array.isArray(topVal)) {
      for (const [subKey, subVal] of Object.entries(topVal as Record<string, unknown>)) {
        if (isObjArray(subVal)) {
          for (const item of subVal) {
            flat.push({ exam: topKey, subject: subKey, ...item });
          }
        }
      }
    }
  }
  return flat;
}

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

async function sha256Hex(buffer: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

async function gunzipBuffer(compressed: ArrayBuffer): Promise<ArrayBuffer> {
  const stream = new Blob([compressed])
    .stream()
    .pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).arrayBuffer();
}

export function createVaultBankClient<T extends Record<string, unknown> = Record<string, unknown>>(
  options: VaultBankClientOptions,
) {
  const apiBase = options.apiBaseUrl.replace(/\/+$/, '');
  const dbName = `vaultbank_sdk_${options.cacheNamespace || 'default'}_v1`;

  const cleanBaseUrl = (url: string): string => {
    let cleaned = url.trim().replace(/\/+$/, '');
    if (cleaned.endsWith('/manifest.json')) {
      cleaned = cleaned.slice(0, -'/manifest.json'.length).replace(/\/+$/, '');
    } else if (cleaned.endsWith('/bank.enc')) {
      cleaned = cleaned.slice(0, -'/bank.enc'.length).replace(/\/+$/, '');
    }
    return cleaned;
  };

  let configuredGithubUrl = options.githubDatabaseUrl ? cleanBaseUrl(options.githubDatabaseUrl) : '';
  let sessionToken: string | null = null;
  let sessionInfo: VaultSessionInfo | null = null;
  let records: T[] = [];
  let loadedManifest: RemoteDatabaseManifest | null = null;

  function openDb(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(dbName, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('active')) db.createObjectStore('active', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('staging')) db.createObjectStore('staging', { keyPath: 'id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('IndexedDB error'));
    });
  }

  async function getCached(): Promise<{ manifest: RemoteDatabaseManifest; ciphertext: ArrayBuffer } | null> {
    const db = await openDb();
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction('active', 'readonly');
        const req = tx.objectStore('active').get('current');
        req.onsuccess = () => resolve((req.result as { manifest: RemoteDatabaseManifest; ciphertext: ArrayBuffer } | undefined) || null);
        req.onerror = () => reject(req.error);
      });
    } finally {
      db.close();
    }
  }

  async function saveAtomically(manifest: RemoteDatabaseManifest, ciphertext: ArrayBuffer): Promise<void> {
    const db = await openDb();
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('staging', 'readwrite');
        tx.objectStore('staging').put({ id: 'pending', manifest, ciphertext });
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(['active', 'staging'], 'readwrite');
        tx.objectStore('active').put({ id: 'current', manifest, ciphertext });
        tx.objectStore('staging').delete('pending');
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  }

  async function resolveGithubUrl(): Promise<string> {
    if (configuredGithubUrl) return configuredGithubUrl;
    const resp = await fetch(`${apiBase}/api/pipeline/config`, { cache: 'no-store' });
    if (!resp.ok) {
      throw new Error('Unable to discover GitHub database URL from /api/pipeline/config.');
    }
    const cfg = (await resp.json()) as PipelineConfigResponse;
    if (!cfg.defaultDatabaseUrl) {
      throw new Error('No GitHub database URL configured on server or client.');
    }
    configuredGithubUrl = cleanBaseUrl(cfg.defaultDatabaseUrl);
    return configuredGithubUrl;
  }

  return {
    setGithubDatabaseUrl(url: string): void {
      configuredGithubUrl = cleanBaseUrl(url);
    },

    async getPipelineConfig(): Promise<PipelineConfigResponse> {
      const resp = await fetch(`${apiBase}/api/pipeline/config`, { cache: 'no-store' });
      if (!resp.ok) throw new Error(`Config fetch failed (${resp.status})`);
      return (await resp.json()) as PipelineConfigResponse;
    },

    async syncDatabase(): Promise<{ manifest: RemoteDatabaseManifest; downloaded: boolean }> {
      const githubBase = await resolveGithubUrl();
      const existing = await getCached();

      const manifestResp = await fetch(`${githubBase}/manifest.json`, { cache: 'no-cache' });
      if (!manifestResp.ok) {
        if (existing) {
          const sha = await sha256Hex(existing.ciphertext);
          if (sha === existing.manifest.ciphertextSha256) {
            return { manifest: existing.manifest, downloaded: false };
          }
        }
        throw new Error(`Failed to fetch manifest.json (${manifestResp.status})`);
      }

      const remoteManifest = (await manifestResp.json()) as RemoteDatabaseManifest;
      if (
        existing &&
        existing.manifest.bankVersion === remoteManifest.bankVersion &&
        existing.manifest.ciphertextSha256 === remoteManifest.ciphertextSha256
      ) {
        const localSha = await sha256Hex(existing.ciphertext);
        if (localSha === remoteManifest.ciphertextSha256) {
          return { manifest: existing.manifest, downloaded: false };
        }
      }

      const fileResp = await fetch(
        `${githubBase}/${remoteManifest.encryptedFileName || 'bank.enc'}`,
      );
      if (!fileResp.ok) throw new Error(`Encrypted database fetch failed (${fileResp.status})`);

      const ciphertext = await fileResp.arrayBuffer();
      const sha = await sha256Hex(ciphertext);
      if (sha !== remoteManifest.ciphertextSha256) {
        throw new Error('Downloaded encrypted database failed SHA-256 verification.');
      }

      await saveAtomically(remoteManifest, ciphertext);
      return { manifest: remoteManifest, downloaded: true };
    },

    async authenticate(userId: string, passphrase: string): Promise<VaultSessionInfo> {
      const resp = await fetch(`${apiBase}/api/access/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId, passphrase }),
      });
      const data = (await resp.json()) as {
        sessionToken?: string;
        session?: VaultSessionInfo;
        message?: string;
      };
      if (!resp.ok || !data.sessionToken || !data.session) {
        throw new Error(data.message || 'Authentication failed.');
      }
      sessionToken = data.sessionToken;
      sessionInfo = data.session;
      return data.session;
    },

    async unlockDatabase(): Promise<{
      records: T[];
      rawPayload: unknown;
      manifest: RemoteDatabaseManifest;
      session: VaultSessionInfo;
    }> {
      if (!sessionToken) throw new Error('Call authenticate(userId, passphrase) before unlockDatabase().');

      const { manifest } = await this.syncDatabase();
      const cached = await getCached();
      if (!cached) throw new Error('Encrypted database missing from IndexedDB cache.');

      const ecdhPair = await crypto.subtle.generateKey(
        { name: 'ECDH', namedCurve: 'P-256' },
        false,
        ['deriveBits'],
      );
      const clientJwk = await crypto.subtle.exportKey('jwk', ecdhPair.publicKey);

      const authResp = await fetch(`${apiBase}/api/key/authorize`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${sessionToken}`,
        },
        body: JSON.stringify({
          bankVersion: manifest.bankVersion,
          clientPublicKeyJwk: {
            kty: clientJwk.kty,
            crv: clientJwk.crv,
            x: clientJwk.x,
            y: clientJwk.y,
          },
        }),
      });

      const keyPayload = (await authResp.json()) as {
        serverPublicKeyJwk: JsonWebKey;
        saltB64: string;
        wrapIvB64: string;
        wrappedKeyB64: string;
        wrapAad: string;
        hkdfInfo: string;
        session: VaultSessionInfo;
        message?: string;
      };

      if (!authResp.ok) {
        throw new Error(keyPayload.message || 'Key authorization rejected.');
      }

      sessionInfo = keyPayload.session;

      const serverPub = await crypto.subtle.importKey(
        'jwk',
        {
          kty: 'EC',
          crv: 'P-256',
          x: keyPayload.serverPublicKeyJwk.x,
          y: keyPayload.serverPublicKeyJwk.y,
          ext: true,
        },
        { name: 'ECDH', namedCurve: 'P-256' },
        false,
        [],
      );

      const sharedBits = await crypto.subtle.deriveBits(
        { name: 'ECDH', public: serverPub },
        ecdhPair.privateKey,
        256,
      );
      const hkdfBase = await crypto.subtle.importKey('raw', sharedBits, 'HKDF', false, ['deriveKey']);
      const enc = new TextEncoder();

      const kek = await crypto.subtle.deriveKey(
        {
          name: 'HKDF',
          hash: 'SHA-256',
          salt: base64ToBytes(keyPayload.saltB64),
          info: enc.encode(keyPayload.hkdfInfo),
        },
        hkdfBase,
        { name: 'AES-GCM', length: 256 },
        false,
        ['unwrapKey'],
      );

      const bankKey = await crypto.subtle.unwrapKey(
        'raw',
        base64ToBytes(keyPayload.wrappedKeyB64),
        kek,
        {
          name: 'AES-GCM',
          iv: base64ToBytes(keyPayload.wrapIvB64),
          additionalData: enc.encode(keyPayload.wrapAad),
        },
        { name: 'AES-GCM', length: 256 },
        false,
        ['decrypt'],
      );

      const decrypted = await crypto.subtle.decrypt(
        {
          name: 'AES-GCM',
          iv: base64ToBytes(cached.manifest.ivB64),
          additionalData: enc.encode(cached.manifest.aad),
        },
        bankKey,
        cached.ciphertext,
      );

      const plaintext =
        cached.manifest.compression === 'gzip' ? await gunzipBuffer(decrypted) : decrypted;

      const actualPlainSha = await sha256Hex(plaintext);
      if (actualPlainSha !== cached.manifest.plaintextSha256) {
        throw new Error('Plaintext SHA-256 integrity check failed.');
      }

      const parsed = JSON.parse(new TextDecoder().decode(plaintext)) as unknown;
      records = flattenBankJson<T>(parsed);
      loadedManifest = cached.manifest;

      return { records, rawPayload: parsed, manifest: loadedManifest, session: sessionInfo };
    },

    query(opts: DatabaseQueryOptions = {}): { items: T[]; total: number } {
      const q = opts.search?.trim().toLowerCase() || '';
      const filtered = records.filter((item) => {
        if (opts.exam && item.exam !== opts.exam) return false;
        if (opts.subject && item.subject !== opts.subject) return false;
        if (opts.chapter && item.chapter !== opts.chapter) return false;
        if (opts.difficulty && item.difficulty !== opts.difficulty) return false;
        if (opts.language && item.language !== opts.language) return false;
        if (q) {
          const text = `${String(item.id || '')} ${String(item.exam || '')} ${String(item.question || '')} ${String(item.chapter_no || '')} ${String(item.chapter || '')}`.toLowerCase();
          if (!text.includes(q)) return false;
        }
        return true;
      });
      const offset = opts.offset ?? 0;
      const limit = opts.limit ?? 50;
      return {
        items: filtered.slice(offset, offset + limit),
        total: filtered.length,
      };
    },

    async renewSession(): Promise<VaultSessionInfo> {
      if (!sessionToken) throw new Error('No active session.');
      const resp = await fetch(`${apiBase}/api/session/renew`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${sessionToken}` },
      });
      const data = (await resp.json()) as {
        sessionToken?: string;
        session?: VaultSessionInfo;
        message?: string;
      };
      if (!resp.ok || !data.sessionToken || !data.session) {
        throw new Error(data.message || 'Renewal failed.');
      }
      sessionToken = data.sessionToken;
      sessionInfo = data.session;
      return data.session;
    },

    lock(): void {
      sessionToken = null;
      sessionInfo = null;
      records = [];
      loadedManifest = null;
    },

    async clearLocalDatabase(): Promise<void> {
      this.lock();
      const db = await openDb();
      try {
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(['active', 'staging'], 'readwrite');
          tx.objectStore('active').clear();
          tx.objectStore('staging').clear();
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });
      } finally {
        db.close();
      }
    },
  };
}
