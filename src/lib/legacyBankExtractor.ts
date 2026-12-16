import { normalizeBankPayload } from '../shared/bankNormalizer.ts';
import {
  AES_KEY_BITS,
  AES_KEY_BYTES,
  BANK_CIPHER_ALGORITHM,
  GCM_IV_BYTES,
  GCM_TAG_BYTES,
  MANIFEST_FORMAT_VERSION,
  buildBankAad,
} from '../shared/crypto-constants.ts';
import type { BankCompression, BankManifest, QuestionRecord } from '../shared/types.ts';
import { serializeCsvTable, type CellValue, type TableRow } from './csvCodec.ts';

export interface ParsedLegacyEnvDb {
  id: string;
  url: string;
}

export interface ParsedLegacyEnvResult {
  databases: ParsedLegacyEnvDb[];
  masterKeyB64: string;
  keyring: Record<string, string>;
  hasPassphraseHashes: boolean;
  hasVaultPassphrase: boolean;
  hasSessionSecret: boolean;
  warnings: string[];
}

export interface DecryptedBankOutput {
  manifest: BankManifest;
  rawPayload: unknown;
  plaintextJsonText: string;
  questions: QuestionRecord[];
}

export interface ExtractedBundleFile {
  path: string;
  content: string;
  format: 'json' | 'csv' | 'sql';
  rowCount?: number;
}

export interface EncryptedBankBundle {
  manifest: BankManifest;
  manifestJsonText: string;
  ciphertextBytes: Uint8Array;
  ciphertextBase64: string;
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(bytes.length, i + chunkSize));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function base64ToUint8Array(b64: string): Uint8Array<ArrayBuffer> {
  const cleaned = b64.replace(/\s+/g, '');
  const binary = atob(cleaned);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export async function sha256HexBytes(buffer: ArrayBuffer | Uint8Array): Promise<string> {
  const copy = buffer instanceof Uint8Array ? new Uint8Array(buffer) : new Uint8Array(buffer);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
  const view = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < view.length; i += 1) {
    hex += view[i].toString(16).padStart(2, '0');
  }
  return hex;
}

async function gunzipBytes(bytes: Uint8Array): Promise<ArrayBuffer> {
  const copy = new Uint8Array(bytes);
  const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).arrayBuffer();
}

async function gzipBytes(bytes: Uint8Array): Promise<Uint8Array> {
  const copy = new Uint8Array(bytes);
  const stream = new Blob([copy]).stream().pipeThrough(new CompressionStream('gzip'));
  const ab = await new Response(stream).arrayBuffer();
  return new Uint8Array(ab);
}

export function normalizeLegacyBankUrl(rawUrl: string): string {
  let trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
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

const RAW_BRANCH_CACHE_RE =
  /^https:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/([^/]+)(?:\/(.*))?$/;

/**
 * Resolves a branch-based raw.githubusercontent.com URL (which Fastly caches for 5 min
 * per path and can serve stale manifest.json + new bank.enc together) to an immutable
 * 40-char commit SHA URL via api.github.com. Falls back cleanly on offline/private repos.
 */
export async function resolveImmutableGitHubRawBaseUrl(baseUrl: string): Promise<string> {
  const clean = baseUrl.trim().replace(/\/+$/, '');
  const m = RAW_BRANCH_CACHE_RE.exec(clean);
  if (!m) return clean;
  const [, owner, repo, ref, subPath] = m;
  if (/^[a-fA-F0-9]{40}$/.test(ref)) {
    return clean;
  }
  try {
    const resp = await fetch(
      `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits/${encodeURIComponent(ref)}`,
      {
        headers: { Accept: 'application/vnd.github.sha' },
        cache: 'no-store',
      },
    );
    if (!resp.ok) return clean;
    const sha = (await resp.text()).trim();
    if (/^[a-fA-F0-9]{40}$/.test(sha)) {
      return `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${sha}${subPath ? `/${subPath}` : ''}`;
    }
  } catch {
    // Offline, CORS, or private repo: fall back to original URL
  }
  return clean;
}

function unquoteEnvValue(rawVal: string): string {
  const trimmed = rawVal.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    const inner = trimmed.slice(1, -1);
    if (trimmed.startsWith('"')) {
      return inner.replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    }
    return inner;
  }
  return trimmed;
}

/**
 * Parses an old .env file purely in browser memory to discover legacy GitHub
 * encrypted bank URLs and AES-256-GCM decryption keys. Never transmits secrets.
 */
export function parseLegacyEnvText(envText: string): ParsedLegacyEnvResult {
  const vars: Record<string, string> = {};
  const warnings: string[] = [];

  const lines = envText.replace(/\r\n/g, '\n').split('\n');
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const withoutExport = line.startsWith('export ') ? line.slice('export '.length).trim() : line;
    const eqIdx = withoutExport.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = withoutExport.slice(0, eqIdx).trim();
    const val = unquoteEnvValue(withoutExport.slice(eqIdx + 1));
    if (key) {
      vars[key] = val;
    }
  }

  const databases: ParsedLegacyEnvDb[] = [];
  const seenUrls = new Set<string>();

  const pushDb = (id: string, rawUrl: string) => {
    try {
      const normalized = normalizeLegacyBankUrl(rawUrl);
      if (normalized && !seenUrls.has(normalized)) {
        seenUrls.add(normalized);
        databases.push({ id, url: normalized });
      }
    } catch {
      warnings.push(`Skipped non-HTTPS database URL for "${id}".`);
    }
  };

  if (vars.GITHUB_DATABASES_JSON?.trim()) {
    try {
      const parsed = JSON.parse(vars.GITHUB_DATABASES_JSON) as
        | Array<{ id?: string; githubUrl?: string }>
        | Record<string, string>;
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (item && typeof item.githubUrl === 'string') {
            pushDb(typeof item.id === 'string' && item.id ? item.id : 'db', item.githubUrl);
          }
        }
      } else if (parsed && typeof parsed === 'object') {
        for (const [id, url] of Object.entries(parsed)) {
          if (typeof url === 'string') pushDb(id, url);
        }
      }
    } catch {
      warnings.push('GITHUB_DATABASES_JSON could not be parsed as valid JSON.');
    }
  }

  if (vars.GITHUB_BANK_URL?.trim()) {
    pushDb('GITHUB_BANK_URL', vars.GITHUB_BANK_URL);
  }
  if (vars.VITE_GITHUB_BANK_BASE_URL?.trim()) {
    pushDb('VITE_GITHUB_BANK_BASE_URL', vars.VITE_GITHUB_BANK_BASE_URL);
  }

  let masterKeyB64 = '';
  if (vars.BANK_MASTER_KEY_B64?.trim()) {
    const candidate = vars.BANK_MASTER_KEY_B64.trim();
    try {
      const bytes = base64ToUint8Array(candidate);
      if (bytes.length === AES_KEY_BYTES) {
        masterKeyB64 = candidate;
      } else {
        warnings.push(`BANK_MASTER_KEY_B64 decoded to ${bytes.length} bytes (expected 32 bytes).`);
      }
      bytes.fill(0);
    } catch {
      warnings.push('BANK_MASTER_KEY_B64 is not valid base64.');
    }
  }

  const keyring: Record<string, string> = {};
  if (vars.BANK_KEYRING_JSON?.trim()) {
    try {
      const parsedRing = JSON.parse(vars.BANK_KEYRING_JSON) as Record<string, string>;
      if (parsedRing && typeof parsedRing === 'object' && !Array.isArray(parsedRing)) {
        for (const [ver, b64] of Object.entries(parsedRing)) {
          if (typeof b64 !== 'string' || !b64.trim()) continue;
          try {
            const keyBytes = base64ToUint8Array(b64.trim());
            if (keyBytes.length === AES_KEY_BYTES) {
              keyring[ver] = b64.trim();
            } else {
              warnings.push(`Keyring entry "${ver}" decoded to ${keyBytes.length} bytes (expected 32).`);
            }
            keyBytes.fill(0);
          } catch {
            warnings.push(`Keyring entry "${ver}" is not valid base64.`);
          }
        }
      }
    } catch {
      warnings.push('BANK_KEYRING_JSON could not be parsed as valid JSON.');
    }
  }

  return {
    databases,
    masterKeyB64,
    keyring,
    hasPassphraseHashes: Boolean(vars.ACCESS_PASSPHRASE_HASHES?.trim()),
    hasVaultPassphrase: Boolean(vars.VAULT_PASSPHRASE?.trim()),
    hasSessionSecret: Boolean(vars.SESSION_SIGNING_SECRET?.trim()),
    warnings,
  };
}

export function generateRandomMasterKeyB64(): string {
  const bytes = new Uint8Array(AES_KEY_BYTES);
  crypto.getRandomValues(bytes);
  const b64 = bytesToBase64(bytes);
  bytes.fill(0);
  return b64;
}

/**
 * Verifies ciphertext SHA-256, manifest AAD, AES-256-GCM tag, optional gzip,
 * and plaintext SHA-256 using Web Crypto strictly in browser memory.
 */
export async function decryptLegacyEncryptedBank(params: {
  manifest: BankManifest;
  ciphertextBuffer: ArrayBuffer | Uint8Array;
  masterKeyB64?: string;
  keyring?: Record<string, string>;
  allowAnyPayload?: boolean;
}): Promise<DecryptedBankOutput> {
  const {
    manifest,
    ciphertextBuffer,
    masterKeyB64 = '',
    keyring = {},
    allowAnyPayload = false,
  } = params;

  if (!manifest || !manifest.bankVersion || !manifest.ivB64 || !manifest.ciphertextSha256) {
    throw new Error('Manifest is missing required encryption metadata.');
  }
  if (manifest.algorithm !== BANK_CIPHER_ALGORITHM) {
    throw new Error(`Unsupported cipher algorithm: ${manifest.algorithm}`);
  }

  const cipherBytes =
    ciphertextBuffer instanceof Uint8Array
      ? ciphertextBuffer
      : new Uint8Array(ciphertextBuffer);

  if (cipherBytes.byteLength !== manifest.ciphertextBytes) {
    throw new Error(
      `Ciphertext size mismatch (expected ${manifest.ciphertextBytes} bytes, got ${cipherBytes.byteLength}).`,
    );
  }
  if (cipherBytes.byteLength <= GCM_TAG_BYTES) {
    throw new Error('Ciphertext is too short to contain an AES-GCM authentication tag.');
  }

  const actualCipherSha = await sha256HexBytes(cipherBytes);
  if (actualCipherSha !== manifest.ciphertextSha256) {
    throw new Error('Ciphertext SHA-256 verification failed.');
  }

  const expectedAad = buildBankAad(
    manifest.bankVersion,
    manifest.plaintextSha256,
    manifest.formatVersion,
  );
  if (manifest.aad !== expectedAad) {
    throw new Error('Manifest AAD metadata verification failed.');
  }

  const candidateKeyB64 =
    keyring[manifest.bankVersion] || keyring.default || masterKeyB64.trim();
  if (!candidateKeyB64) {
    throw new Error(
      `No matching 256-bit key found for bank version "${manifest.bankVersion}". Provide BANK_MASTER_KEY_B64 or a matching BANK_KEYRING_JSON entry.`,
    );
  }

  const rawKeyBytes = base64ToUint8Array(candidateKeyB64);
  if (rawKeyBytes.length !== AES_KEY_BYTES) {
    rawKeyBytes.fill(0);
    throw new Error(`Master key must be ${AES_KEY_BYTES} bytes (got ${rawKeyBytes.length}).`);
  }

  let decryptedBuffer: ArrayBuffer;
  try {
    const cryptoKey = await crypto.subtle.importKey(
      'raw',
      rawKeyBytes,
      { name: 'AES-GCM', length: AES_KEY_BITS },
      false,
      ['decrypt'],
    );
    const iv = base64ToUint8Array(manifest.ivB64);
    if (iv.length !== GCM_IV_BYTES) {
      throw new Error(`Invalid IV length (${iv.length} bytes).`);
    }
    const aadBytes = new TextEncoder().encode(manifest.aad);
    const cipherCopy = new Uint8Array(cipherBytes);
    decryptedBuffer = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: aadBytes },
      cryptoKey,
      cipherCopy.buffer,
    );
  } catch (err) {
    if (err instanceof Error && err.message.includes('Invalid IV')) throw err;
    throw new Error('AES-256-GCM decryption failed. Check that your master key matches this encrypted database.');
  } finally {
    rawKeyBytes.fill(0);
  }

  const plainBytes =
    manifest.compression === 'gzip'
      ? await gunzipBytes(new Uint8Array(decryptedBuffer))
      : decryptedBuffer;

  const actualPlainSha = await sha256HexBytes(plainBytes);
  if (actualPlainSha !== manifest.plaintextSha256) {
    throw new Error('Decrypted plaintext SHA-256 verification failed.');
  }

  const plaintextJsonText = new TextDecoder().decode(plainBytes);
  let rawPayload: unknown = plaintextJsonText;
  let questions: QuestionRecord[] = [];
  if (allowAnyPayload) {
    try {
      rawPayload = JSON.parse(plaintextJsonText) as unknown;
      try {
        questions = normalizeBankPayload(rawPayload);
      } catch {
        questions = [];
      }
    } catch {
      rawPayload = plaintextJsonText;
      questions = [];
    }
  } else {
    rawPayload = JSON.parse(plaintextJsonText) as unknown;
    questions = normalizeBankPayload(rawPayload);
  }

  return {
    manifest,
    rawPayload,
    plaintextJsonText,
    questions,
  };
}

/**
 * Browser-side Web Crypto encryptor producing the exact same bank.enc (ciphertext || GCM tag)
 * and manifest.json format as tools/encrypt-bank.ts.
 */
export async function encryptBankClientSide(params: {
  plaintextJsonText: string;
  masterKeyB64: string;
  bankVersion: string;
  compression?: BankCompression;
  encryptedFileName?: string;
  allowAnyPayload?: boolean;
}): Promise<EncryptedBankBundle> {
  const {
    plaintextJsonText,
    masterKeyB64,
    bankVersion,
    compression = 'gzip',
    encryptedFileName = 'bank.enc',
    allowAnyPayload = false,
  } = params;

  const version = bankVersion.trim();
  if (!version) throw new Error('bankVersion is required.');

  let normalized: QuestionRecord[] = [];
  if (allowAnyPayload) {
    try {
      const parsed = JSON.parse(plaintextJsonText) as unknown;
      try {
        normalized = normalizeBankPayload(parsed);
      } catch {
        normalized = Array.isArray(parsed) ? (parsed as QuestionRecord[]) : [];
      }
    } catch {
      normalized = [];
    }
  } else {
    const parsed = JSON.parse(plaintextJsonText) as unknown;
    normalized = normalizeBankPayload(parsed);
  }

  const plainBytes = new TextEncoder().encode(plaintextJsonText);
  const plaintextSha256 = await sha256HexBytes(plainBytes);
  const payloadToEncrypt = compression === 'gzip' ? await gzipBytes(plainBytes) : plainBytes;

  const rawKeyBytes = base64ToUint8Array(masterKeyB64.trim());
  if (rawKeyBytes.length !== AES_KEY_BYTES) {
    rawKeyBytes.fill(0);
    throw new Error(`Master key must be ${AES_KEY_BYTES} bytes (256-bit base64).`);
  }

  const iv = new Uint8Array(new ArrayBuffer(GCM_IV_BYTES));
  crypto.getRandomValues(iv);
  const aad = buildBankAad(version, plaintextSha256, MANIFEST_FORMAT_VERSION);

  let ciphertextWithTag: Uint8Array;
  try {
    const key = await crypto.subtle.importKey(
      'raw',
      rawKeyBytes,
      { name: 'AES-GCM', length: AES_KEY_BITS },
      false,
      ['encrypt'],
    );
    const payloadCopy = new Uint8Array(payloadToEncrypt);
    const encryptedAb = await crypto.subtle.encrypt(
      {
        name: 'AES-GCM',
        iv,
        additionalData: new TextEncoder().encode(aad),
      },
      key,
      payloadCopy.buffer,
    );
    ciphertextWithTag = new Uint8Array(encryptedAb);
  } finally {
    rawKeyBytes.fill(0);
  }

  const ciphertextSha256 = await sha256HexBytes(ciphertextWithTag);
  const manifest: BankManifest = {
    formatVersion: MANIFEST_FORMAT_VERSION,
    bankVersion: version,
    algorithm: BANK_CIPHER_ALGORITHM,
    compression,
    ivB64: bytesToBase64(iv),
    aad,
    plaintextSha256,
    ciphertextSha256,
    plaintextBytes: plainBytes.byteLength,
    ciphertextBytes: ciphertextWithTag.byteLength,
    questionCount: normalized.length,
    releasedAt: new Date().toISOString(),
    encryptedFileName,
  };

  return {
    manifest,
    manifestJsonText: `${JSON.stringify(manifest, null, 2)}\n`,
    ciphertextBytes: ciphertextWithTag,
    ciphertextBase64: bytesToBase64(ciphertextWithTag),
  };
}

export interface RoundTripVerifyResult {
  verified: true;
  ciphertextSha256: string;
  plaintextSha256: string;
  ciphertextBytes: number;
  plaintextBytes: number;
  questionCount: number;
  compression: BankCompression;
  aad: string;
}

/**
 * Mandatory pre-push round-trip decrypt verification:
 * Decrypts the freshly encrypted .enc bundle using the target master key,
 * verifies ciphertext SHA-256, manifest AAD, AES-256-GCM auth tag, gunzip,
 * plaintext SHA-256, and exact byte-for-byte plaintext equality.
 */
export async function verifyEncryptedBankRoundTrip(params: {
  bundle: EncryptedBankBundle;
  masterKeyB64: string;
  expectedPlaintextText: string;
  allowAnyPayload?: boolean;
}): Promise<RoundTripVerifyResult> {
  const { bundle, masterKeyB64, expectedPlaintextText, allowAnyPayload = false } = params;
  const decrypted = await decryptLegacyEncryptedBank({
    manifest: bundle.manifest,
    ciphertextBuffer: bundle.ciphertextBytes,
    masterKeyB64,
    allowAnyPayload,
  });

  if (decrypted.plaintextJsonText !== expectedPlaintextText) {
    throw new Error(
      'Pre-push decrypt verification failed: decrypted plaintext does not match edited content.',
    );
  }
  if (decrypted.manifest.plaintextSha256 !== bundle.manifest.plaintextSha256) {
    throw new Error('Pre-push decrypt verification failed: plaintext SHA-256 mismatch.');
  }

  return {
    verified: true,
    ciphertextSha256: bundle.manifest.ciphertextSha256,
    plaintextSha256: bundle.manifest.plaintextSha256,
    ciphertextBytes: bundle.manifest.ciphertextBytes,
    plaintextBytes: bundle.manifest.plaintextBytes,
    questionCount: bundle.manifest.questionCount,
    compression: bundle.manifest.compression,
    aad: bundle.manifest.aad,
  };
}

function slugifyName(input: string): string {
  const cleaned = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned || 'questions';
}

function toSqlLiteral(val: CellValue | undefined): string {
  if (val === null || val === undefined) return 'NULL';
  if (typeof val === 'number') return Number.isFinite(val) ? String(val) : 'NULL';
  if (typeof val === 'boolean') return val ? 'TRUE' : 'FALSE';
  const str = typeof val === 'object' ? JSON.stringify(val) : String(val);
  return `'${str.replace(/\0/g, '').replace(/'/g, "''")}'`;
}

function sanitizeSqlIdent(ident: string): string {
  return ident.replace(/[^a-zA-Z0-9_]/g, '_') || 'col';
}

function collectQuestionColumns(rows: QuestionRecord[]): string[] {
  const preferred = [
    'id',
    'exam',
    'subject',
    'chapter',
    'chapter_no',
    'difficulty',
    'language',
    'question',
    'options',
    'answer',
    'solution',
  ];
  const seen = new Set<string>();
  const cols: string[] = [];
  for (const key of preferred) {
    if (rows.some((r) => r[key] !== undefined)) {
      seen.add(key);
      cols.push(key);
    }
  }
  for (const r of rows) {
    for (const key of Object.keys(r)) {
      if (!seen.has(key)) {
        seen.add(key);
        cols.push(key);
      }
    }
  }
  return cols;
}

export function generateSqlDumpForRows(tableName: string, columns: string[], rows: TableRow[]): string {
  const safeTable = sanitizeSqlIdent(tableName);
  const safeCols = columns.map(sanitizeSqlIdent);

  const colDefs = safeCols
    .map((c) => {
      const sample = rows.find((r) => r[c] !== null && r[c] !== undefined)?.[c];
      const sqlType =
        typeof sample === 'number'
          ? 'DOUBLE PRECISION'
          : typeof sample === 'boolean'
            ? 'BOOLEAN'
            : 'TEXT';
      return `  ${c} ${sqlType}`;
    })
    .join(',\n');

  const lines: string[] = [
    `-- Extracted SQL dump for table "${safeTable}" (${rows.length} rows)`,
    `CREATE TABLE IF NOT EXISTS ${safeTable} (`,
    colDefs || '  id TEXT',
    `);`,
    '',
  ];

  const colList = safeCols.join(', ');
  for (const row of rows) {
    const vals = columns.map((origCol) => toSqlLiteral(row[origCol])).join(', ');
    lines.push(`INSERT INTO ${safeTable} (${colList}) VALUES (${vals});`);
  }

  return `${lines.join('\n')}\n`;
}

/**
 * Produces lossless Original JSON, tabular JSON, CSV, and SQL files from a decrypted bank.
 */
export function buildExtractedDatasetBundle(params: {
  rawPayload: unknown;
  questions: QuestionRecord[];
  bankVersion?: string;
  baseName?: string;
  splitBySubject?: boolean;
}): ExtractedBundleFile[] {
  const {
    rawPayload,
    questions,
    baseName = 'extracted_bank',
    splitBySubject = false,
  } = params;

  const slug = slugifyName(baseName);
  const cols = collectQuestionColumns(questions);
  const tableRows = questions as unknown as TableRow[];

  const files: ExtractedBundleFile[] = [
    {
      path: `${slug}.original.json`,
      content: `${JSON.stringify(rawPayload, null, 2)}\n`,
      format: 'json',
      rowCount: questions.length,
    },
    {
      path: `tables/${slug}.json`,
      content: `${JSON.stringify(questions, null, 2)}\n`,
      format: 'json',
      rowCount: questions.length,
    },
    {
      path: `tables/${slug}.csv`,
      content: serializeCsvTable(cols, tableRows),
      format: 'csv',
      rowCount: questions.length,
    },
    {
      path: `migrations/${slug}.sql`,
      content: generateSqlDumpForRows(slug, cols, tableRows),
      format: 'sql',
      rowCount: questions.length,
    },
  ];

  if (splitBySubject && questions.length > 0) {
    const bySubject = new Map<string, QuestionRecord[]>();
    for (const q of questions) {
      const subjSlug = slugifyName(String(q.subject || 'general'));
      const list = bySubject.get(subjSlug) || [];
      list.push(q);
      bySubject.set(subjSlug, list);
    }

    if (bySubject.size > 1) {
      for (const [subjSlug, subjRows] of bySubject.entries()) {
        const subjCols = collectQuestionColumns(subjRows);
        files.push({
          path: `tables/${subjSlug}.json`,
          content: `${JSON.stringify(subjRows, null, 2)}\n`,
          format: 'json',
          rowCount: subjRows.length,
        });
        files.push({
          path: `tables/${subjSlug}.csv`,
          content: serializeCsvTable(subjCols, subjRows as unknown as TableRow[]),
          format: 'csv',
          rowCount: subjRows.length,
        });
      }
    }
  }

  return files;
}
