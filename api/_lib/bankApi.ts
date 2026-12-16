import crypto from 'node:crypto';
import type { QuestionOption, QuestionRecord, BankCompression, BankManifest } from '../../src/shared/types.ts';
import {
  detectRawSchemaMode,
  normalizeBankPayload,
  rebuildRawPayload,
} from '../../src/shared/bankNormalizer.ts';
import { encryptBankBuffer } from '../../tools/encrypt-bank.ts';
import { decryptAndVerifyBankBuffer } from '../../tools/verify-decrypt-bank.ts';
import {
  authenticateSessionRequest,
  isPassphraseConfigured,
  verifyUserPassphrase,
} from './auth.ts';
import {
  assertValidBranch,
  assertValidOwnerRepo,
  commitRepoChanges,
  readRepoFile,
  sanitizeRepoPath,
} from './githubDb.ts';
import { getHeader, getClientIp, type ApiRequest } from './http.ts';
import { getMasterKeyForBankVersion } from './keywrap.ts';
import { getGitHubSessionFromReq, isAllowedRequestOrigin } from './oauth.ts';
import { sessionStore } from './store.ts';

export interface BankSourceTarget {
  sourceUrl?: string;
  owner?: string;
  repo?: string;
  branch?: string;
  encPath?: string;
  manifestPath?: string;
}

export interface BankApiAuthContext {
  ok: true;
  authMode: 'session' | 'passphrase';
  actorId: string;
}

export type BankApiAuthResult =
  | BankApiAuthContext
  | { ok: false; status: number; error: string; message: string };

interface LocalDemoAdapter {
  get: () => { manifest: BankManifest; ciphertextWithTag: Buffer };
  set: (manifest: BankManifest, ciphertextWithTag: Buffer) => void;
}

let localDemoAdapter: LocalDemoAdapter | null = null;

export function registerLocalDemoBankAdapter(adapter: LocalDemoAdapter): void {
  localDemoAdapter = adapter;
}

function isDisallowedHostname(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === '[::1]' ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true;
  }
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4Match) {
    const [a, b] = [Number(ipv4Match[1]), Number(ipv4Match[2])];
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
  }
  if (host.includes(':')) {
    return true;
  }
  return false;
}

function getConfiguredAllowedHosts(): Set<string> {
  const hosts = new Set<string>(['raw.githubusercontent.com', 'cdn.jsdelivr.net']);
  const candidates = [
    process.env.GITHUB_BANK_URL,
    process.env.VITE_GITHUB_BANK_BASE_URL,
  ];
  if (process.env.GITHUB_DATABASES_JSON?.trim()) {
    try {
      const parsed = JSON.parse(process.env.GITHUB_DATABASES_JSON) as
        | Array<{ githubUrl?: string }>
        | Record<string, string>;
      if (Array.isArray(parsed)) {
        parsed.forEach((item) => {
          if (item?.githubUrl) candidates.push(item.githubUrl);
        });
      } else if (parsed && typeof parsed === 'object') {
        Object.values(parsed).forEach((u) => {
          if (typeof u === 'string') candidates.push(u);
        });
      }
    } catch {
      // Ignore malformed env JSON
    }
  }
  for (const raw of candidates) {
    if (!raw?.trim()) continue;
    try {
      const u = new URL(raw.trim());
      if (u.protocol === 'https:' && !isDisallowedHostname(u.hostname)) {
        hosts.add(u.hostname.toLowerCase());
      }
    } catch {
      // Ignore relative paths like /demo-bank
    }
  }
  return hosts;
}

export function validateAndNormalizeBankSourceUrl(rawUrl: string): string {
  let trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (!trimmed) {
    throw new Error('Bank source URL is empty.');
  }
  if (trimmed === '/demo-bank' && process.env.VERCEL !== '1') {
    return '/demo-bank';
  }
  if (trimmed.endsWith('/manifest.json')) {
    trimmed = trimmed.slice(0, -'/manifest.json'.length).replace(/\/+$/, '');
  } else if (trimmed.endsWith('/bank.enc')) {
    trimmed = trimmed.slice(0, -'/bank.enc'.length).replace(/\/+$/, '');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Bank source URL must be a valid HTTPS URL.');
  }

  if (parsed.protocol !== 'https:') {
    throw new Error('Bank source URL must use HTTPS.');
  }
  if (isDisallowedHostname(parsed.hostname)) {
    throw new Error('Private, loopback, and internal network hosts are blocked.');
  }

  if (parsed.hostname === 'github.com' || parsed.hostname === 'www.github.com') {
    const parts = parsed.pathname.split('/').filter(Boolean);
    if (parts.length >= 2) {
      const [owner, repo, mode, branch, ...rest] = parts;
      if ((mode === 'tree' || mode === 'blob') && branch) {
        const sub = rest.join('/');
        return `https://raw.githubusercontent.com/${owner}/${repo}/${branch}${sub ? `/${sub}` : ''}`;
      }
      return `https://raw.githubusercontent.com/${owner}/${repo}/main`;
    }
  }

  const allowedHosts = getConfiguredAllowedHosts();
  if (!allowedHosts.has(parsed.hostname.toLowerCase())) {
    throw new Error(
      `Host "${parsed.hostname}" is not in the allowlist (use raw.githubusercontent.com, cdn.jsdelivr.net, github.com, or a host configured in GITHUB_BANK_URL).`,
    );
  }

  return parsed.toString().replace(/\/+$/, '');
}

export function parseGitHubTargetFromSourceUrl(normalizedUrl: string): {
  owner: string;
  repo: string;
  branch: string;
  folder: string;
} | null {
  if (!normalizedUrl.startsWith('https://')) return null;
  try {
    const u = new URL(normalizedUrl);
    if (u.hostname === 'raw.githubusercontent.com') {
      const parts = u.pathname.split('/').filter(Boolean);
      if (parts.length >= 3) {
        const [owner, repo, branch, ...rest] = parts;
        return { owner, repo, branch, folder: rest.join('/') };
      }
    }
    if (u.hostname === 'cdn.jsdelivr.net') {
      const parts = u.pathname.split('/').filter(Boolean);
      if (parts[0] === 'gh' && parts.length >= 3 && parts[2].includes('@')) {
        const owner = parts[1];
        const atIdx = parts[2].lastIndexOf('@');
        const repo = parts[2].slice(0, atIdx);
        const branch = parts[2].slice(atIdx + 1) || 'main';
        const folder = parts.slice(3).join('/');
        return { owner, repo, branch, folder };
      }
    }
  } catch {
    return null;
  }
  return null;
}

export async function authenticateBankApiRequest(
  req: ApiRequest,
  bodyPassphrase?: unknown,
): Promise<BankApiAuthResult> {
  const clientIp = getClientIp(req);
  const ipLimit = await sessionStore.checkRateLimit(`bankapi:ip:${clientIp}`, 60, 15 * 60 * 1000);
  if (!ipLimit.allowed) {
    return {
      ok: false,
      status: 429,
      error: 'RATE_LIMITED',
      message: 'Too many API requests from this IP. Try again later.',
    };
  }

  const authHeader = getHeader(req, 'authorization');
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const sessionAuth = await authenticateSessionRequest(req);
    if (!sessionAuth.ok) {
      return sessionAuth;
    }
    if (sessionAuth.payload.credentialId === 'server-hosted-bank') {
      return {
        ok: false,
        status: 403,
        error: 'PASSPHRASE_SESSION_REQUIRED',
        message:
          'Bank REST API endpoints require passphrase authentication (X-Vault-Passphrase or a passphrase Bearer session).',
      };
    }
    return {
      ok: true,
      authMode: 'session',
      actorId: sessionAuth.payload.userId,
    };
  }

  const headerPass = getHeader(req, 'x-vault-passphrase');
  const providedPass =
    typeof headerPass === 'string' && headerPass.length > 0
      ? headerPass
      : typeof bodyPassphrase === 'string'
        ? bodyPassphrase
        : '';

  if (!providedPass) {
    return {
      ok: false,
      status: 401,
      error: 'AUTH_REQUIRED',
      message:
        'Provide either Authorization: Bearer <sessionToken> (from POST /api/access/request) or X-Vault-Passphrase header.',
    };
  }

  const passLimit = await sessionStore.checkRateLimit(
    `bankapi:pass:${clientIp}`,
    20,
    15 * 60 * 1000,
  );
  if (!passLimit.allowed) {
    return {
      ok: false,
      status: 429,
      error: 'RATE_LIMITED',
      message: 'Too many passphrase attempts. Try again later.',
    };
  }

  if (providedPass.length < 4 || providedPass.length > 256) {
    return {
      ok: false,
      status: 400,
      error: 'INVALID_PASSPHRASE',
      message: 'Passphrase format is invalid.',
    };
  }

  if (!(await isPassphraseConfigured())) {
    return {
      ok: false,
      status: 503,
      error: 'ACCESS_NOT_CONFIGURED',
      message: 'No access passphrase is configured on this server.',
    };
  }

  const verified = await verifyUserPassphrase(providedPass);
  if (!verified.valid || !verified.credentialId) {
    return {
      ok: false,
      status: 401,
      error: 'UNAUTHORIZED',
      message: 'Invalid passphrase.',
    };
  }

  return {
    ok: true,
    authMode: 'passphrase',
    actorId: verified.credentialId,
  };
}

function getDefaultConfiguredSourceUrl(): string {
  const fromMulti = (() => {
    const raw = process.env.GITHUB_DATABASES_JSON?.trim();
    if (!raw) return '';
    try {
      const parsed = JSON.parse(raw) as Array<{ githubUrl?: string }> | Record<string, string>;
      if (Array.isArray(parsed)) return parsed[0]?.githubUrl || '';
      if (parsed && typeof parsed === 'object') return Object.values(parsed)[0] || '';
    } catch {
      return '';
    }
    return '';
  })();

  const candidate =
    process.env.GITHUB_BANK_URL?.trim() ||
    fromMulti ||
    process.env.VITE_GITHUB_BANK_BASE_URL?.trim() ||
    (process.env.VERCEL !== '1' ? '/demo-bank' : '');

  return candidate;
}

export function resolveGitHubWriteToken(req: ApiRequest, bodyToken?: unknown): string | null {
  const hdrToken = getHeader(req, 'x-github-token')?.trim();
  if (hdrToken) return hdrToken;
  if (typeof bodyToken === 'string' && bodyToken.trim()) {
    return bodyToken.trim();
  }
  const envToken = process.env.GITHUB_WRITE_TOKEN?.trim();
  if (envToken) return envToken;

  // Allow browser GitHub OAuth cookie fallback ONLY if request passes same-origin / ALLOWED_ORIGINS check
  if (isAllowedRequestOrigin(req)) {
    const ghSession = getGitHubSessionFromReq(req);
    if (ghSession?.accessToken) return ghSession.accessToken;
  }

  return null;
}

interface ResolvedTarget {
  mode: 'demo' | 'github-or-url';
  normalizedUrl: string;
  owner?: string;
  repo?: string;
  branch?: string;
  encPath: string;
  manifestPath: string;
}

export function resolveBankTarget(target: BankSourceTarget): ResolvedTarget {
  const rawUrl = target.sourceUrl?.trim() || '';
  const hasExplicitRepo = Boolean(target.owner?.trim() && target.repo?.trim());

  if (hasExplicitRepo) {
    const owner = target.owner!.trim();
    const repo = target.repo!.trim();
    const branch = target.branch?.trim() || 'main';
    assertValidOwnerRepo(owner, repo);
    assertValidBranch(branch);
    const encPath = sanitizeRepoPath(target.encPath?.trim() || 'bank.enc');
    const folder = encPath.includes('/') ? encPath.slice(0, encPath.lastIndexOf('/')) : '';
    const defaultManifest = folder ? `${folder}/manifest.json` : 'manifest.json';
    const manifestPath = sanitizeRepoPath(target.manifestPath?.trim() || defaultManifest);

    return {
      mode: 'github-or-url',
      normalizedUrl: rawUrl
        ? validateAndNormalizeBankSourceUrl(rawUrl)
        : `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(branch)}${folder ? `/${folder}` : ''}`,
      owner,
      repo,
      branch,
      encPath,
      manifestPath,
    };
  }

  const chosenUrl = rawUrl || getDefaultConfiguredSourceUrl();
  if (!chosenUrl) {
    throw new Error(
      'No target bank configured. Provide sourceUrl (or owner/repo) in your request, or configure GITHUB_BANK_URL on the server.',
    );
  }

  const normalizedUrl = validateAndNormalizeBankSourceUrl(chosenUrl);
  if (normalizedUrl === '/demo-bank') {
    return {
      mode: 'demo',
      normalizedUrl: '/demo-bank',
      encPath: 'bank.enc',
      manifestPath: 'manifest.json',
    };
  }

  const gh = parseGitHubTargetFromSourceUrl(normalizedUrl);
  const encFile = sanitizeRepoPath(target.encPath?.trim() || 'bank.enc');
  const manifestFile = sanitizeRepoPath(target.manifestPath?.trim() || 'manifest.json');
  const prefix = gh?.folder ? `${gh.folder}/` : '';

  return {
    mode: 'github-or-url',
    normalizedUrl,
    owner: gh?.owner,
    repo: gh?.repo,
    branch: gh?.branch || 'main',
    encPath: target.encPath?.trim() ? encFile : `${prefix}bank.enc`,
    manifestPath: target.manifestPath?.trim() ? manifestFile : `${prefix}manifest.json`,
  };
}

export async function loadAndDecryptTargetBank(params: {
  target: BankSourceTarget;
  githubToken?: string | null;
}): Promise<{
  resolved: ResolvedTarget;
  manifest: BankManifest;
  rawPayload: unknown;
  questions: QuestionRecord[];
}> {
  const resolved = resolveBankTarget(params.target);

  let manifest: BankManifest;
  let ciphertextBuf: Buffer;

  if (resolved.mode === 'demo') {
    if (!localDemoAdapter) {
      throw new Error('Local demo bank is unavailable.');
    }
    const demo = localDemoAdapter.get();
    manifest = demo.manifest;
    ciphertextBuf = demo.ciphertextWithTag;
  } else if (params.githubToken && resolved.owner && resolved.repo && resolved.branch) {
    const [mf, ef] = await Promise.all([
      readRepoFile(
        params.githubToken,
        resolved.owner,
        resolved.repo,
        resolved.branch,
        resolved.manifestPath,
        'utf8',
      ),
      readRepoFile(
        params.githubToken,
        resolved.owner,
        resolved.repo,
        resolved.branch,
        resolved.encPath,
        'base64',
      ),
    ]);
    manifest = JSON.parse(mf.content) as BankManifest;
    ciphertextBuf = Buffer.from(ef.content, 'base64');
  } else {
    const mfUrl = `${resolved.normalizedUrl}/manifest.json`;
    const mfResp = await fetch(mfUrl, { cache: 'no-store' });
    if (!mfResp.ok) {
      throw new Error(`Failed to fetch manifest.json from source (HTTP ${mfResp.status}).`);
    }
    manifest = (await mfResp.json()) as BankManifest;
    const encFileName = (manifest.encryptedFileName || 'bank.enc').trim();
    if (!encFileName || /[\\/]/.test(encFileName) || encFileName.includes('..')) {
      throw new Error('Invalid encryptedFileName in manifest.json.');
    }
    const encUrl = `${resolved.normalizedUrl}/${encodeURIComponent(encFileName)}`;
    const encResp = await fetch(encUrl, { cache: 'no-store' });
    if (!encResp.ok) {
      throw new Error(`Failed to fetch ${encFileName} from source (HTTP ${encResp.status}).`);
    }
    ciphertextBuf = Buffer.from(await encResp.arrayBuffer());
  }

  const masterKey = getMasterKeyForBankVersion(manifest.bankVersion);
  if (!masterKey) {
    throw new Error(
      `Server key is not configured for bank version "${manifest.bankVersion}". Configure BANK_MASTER_KEY_B64 or BANK_KEYRING_JSON.`,
    );
  }

  try {
    const verified = decryptAndVerifyBankBuffer(ciphertextBuf, manifest, masterKey);
    return {
      resolved,
      manifest: verified.manifest,
      rawPayload: verified.rawPayload,
      questions: verified.questions,
    };
  } finally {
    masterKey.fill(0);
  }
}

function optionText(opt: string | QuestionOption): string {
  return typeof opt === 'string' ? opt : opt.text;
}

export function queryBankQuestions(
  questions: QuestionRecord[],
  opts: {
    id?: string;
    search?: string;
    exam?: string;
    subject?: string;
    chapter?: string;
    difficulty?: string;
    language?: string;
    page?: number;
    pageSize?: number;
  },
) {
  if (opts.id !== undefined && String(opts.id).trim() !== '') {
    const targetId = String(opts.id).trim();
    const match = questions.find((q) => String(q.id) === targetId) || null;
    return {
      totalMatched: match ? 1 : 0,
      page: 1,
      pageSize: 1,
      totalPages: 1,
      items: match ? [match] : [],
      question: match,
    };
  }

  const qLower = (opts.search || '').trim().toLowerCase();
  const matched = questions.filter((item) => {
    if (opts.exam && opts.exam !== 'all' && String(item.exam || '') !== opts.exam) return false;
    if (opts.subject && opts.subject !== 'all' && String(item.subject || '') !== opts.subject) return false;
    if (opts.chapter && opts.chapter !== 'all' && String(item.chapter || '') !== opts.chapter) return false;
    if (
      opts.difficulty &&
      opts.difficulty !== 'all' &&
      String(item.difficulty || '').toLowerCase() !== opts.difficulty.toLowerCase()
    ) {
      return false;
    }
    if (opts.language && opts.language !== 'all' && String(item.language || '') !== opts.language) {
      return false;
    }
    if (!qLower) return true;
    if (String(item.id).toLowerCase().includes(qLower)) return true;
    if (item.question.toLowerCase().includes(qLower)) return true;
    if (item.chapter?.toLowerCase().includes(qLower)) return true;
    if (item.chapter_no?.toLowerCase().includes(qLower)) return true;
    if (item.subject?.toLowerCase().includes(qLower)) return true;
    if (item.exam?.toLowerCase().includes(qLower)) return true;
    if (
      Array.isArray(item.options) &&
      item.options.some((o) => optionText(o).toLowerCase().includes(qLower))
    ) {
      return true;
    }
    return false;
  });

  const pageSize = Math.max(1, Math.min(100, Number(opts.pageSize || 20)));
  const totalPages = Math.max(1, Math.ceil(matched.length / pageSize));
  const page = Math.max(1, Math.min(totalPages, Number(opts.page || 1)));
  const start = (page - 1) * pageSize;

  return {
    totalMatched: matched.length,
    page,
    pageSize,
    totalPages,
    items: matched.slice(start, start + pageSize),
  };
}

export interface QuestionUpdatePatch {
  id: string | number;
  exam?: string;
  subject?: string;
  chapter?: string;
  chapter_no?: string;
  difficulty?: string;
  language?: string;
  question?: string;
  options?: Array<string | QuestionOption>;
  optionUpdates?: Record<string, string>;
  addOption?: string;
  removeOptionIndex?: number;
  answer?: string | string[] | number | null;
  solution?: string | null;
}

export interface BankMutationSpec {
  add?: Array<Record<string, unknown>>;
  upsert?: boolean;
  update?: QuestionUpdatePatch[];
  deleteIds?: Array<string | number>;
}

function nextAutoRevision(currentVersion: string): string {
  const m = /-rev(\d+)$/.exec(currentVersion);
  if (m) {
    return `${currentVersion.slice(0, -m[0].length)}-rev${Number(m[1]) + 1}`;
  }
  return `${currentVersion}-rev1`;
}

function coerceIncomingQuestion(
  raw: Record<string, unknown>,
  defaultExam?: string,
  defaultSubject?: string,
): QuestionRecord {
  const id =
    raw.id !== undefined && String(raw.id).trim() !== ''
      ? String(raw.id).trim()
      : crypto.randomBytes(6).toString('hex');
  const question = typeof raw.question === 'string' ? raw.question.trim() : '';
  if (!question) {
    throw new Error(`Question "${id}" is missing a non-empty "question" string.`);
  }
  const options = Array.isArray(raw.options) ? (raw.options as QuestionRecord['options']) : [];
  const normalized = normalizeBankPayload([
    {
      ...raw,
      id,
      question,
      options,
      exam: typeof raw.exam === 'string' && raw.exam.trim() ? raw.exam.trim() : defaultExam,
      subject:
        typeof raw.subject === 'string' && raw.subject.trim()
          ? raw.subject.trim()
          : defaultSubject || 'General',
    },
  ])[0];
  if (raw.answer === undefined && raw.correct_answer === undefined && raw.correct_option === undefined) {
    delete normalized.answer;
  }
  return normalized;
}

function applyQuestionPatch(existing: QuestionRecord, patch: QuestionUpdatePatch): QuestionRecord {
  const next: QuestionRecord = { ...existing };
  if (patch.exam !== undefined) next.exam = patch.exam || undefined;
  if (patch.subject !== undefined) next.subject = patch.subject || 'General';
  if (patch.chapter !== undefined) next.chapter = patch.chapter || 'General';
  if (patch.chapter_no !== undefined) next.chapter_no = patch.chapter_no || undefined;
  if (patch.difficulty !== undefined) next.difficulty = patch.difficulty;
  if (patch.language !== undefined) next.language = patch.language;
  if (patch.question !== undefined) {
    if (!patch.question.trim()) throw new Error(`Question "${existing.id}" prompt cannot be empty.`);
    next.question = patch.question;
  }

  let nextOptions = Array.isArray(next.options) ? [...next.options] : [];
  if (Array.isArray(patch.options)) {
    nextOptions = patch.options;
  } else {
    if (patch.optionUpdates && typeof patch.optionUpdates === 'object') {
      for (const [idxStr, val] of Object.entries(patch.optionUpdates)) {
        const idx = Number(idxStr);
        if (!Number.isInteger(idx) || idx < 0 || idx >= nextOptions.length) {
          throw new Error(`Option index ${idxStr} is out of bounds for question "${existing.id}".`);
        }
        const cur = nextOptions[idx];
        nextOptions[idx] =
          typeof cur === 'object' && cur !== null ? { ...cur, text: String(val) } : String(val);
      }
    }
    if (typeof patch.addOption === 'string' && patch.addOption.trim()) {
      const usedObj = nextOptions.some((o) => typeof o === 'object' && o !== null);
      nextOptions.push(
        usedObj
          ? { id: String.fromCharCode(65 + nextOptions.length), text: patch.addOption.trim() }
          : patch.addOption.trim(),
      );
    }
    if (typeof patch.removeOptionIndex === 'number') {
      if (patch.removeOptionIndex < 0 || patch.removeOptionIndex >= nextOptions.length) {
        throw new Error(
          `removeOptionIndex ${patch.removeOptionIndex} is out of bounds for question "${existing.id}".`,
        );
      }
      nextOptions.splice(patch.removeOptionIndex, 1);
    }
  }
  next.options = nextOptions;

  if (patch.answer === null) {
    delete next.answer;
  } else if (patch.answer !== undefined) {
    next.answer = patch.answer;
  }
  if (patch.solution === null) {
    delete next.solution;
  } else if (patch.solution !== undefined) {
    next.solution = patch.solution;
  }

  return next;
}

export async function mutateEncryptVerifyAndOptionallyCommit(params: {
  req: ApiRequest;
  target: BankSourceTarget;
  mutation: BankMutationSpec;
  bankVersion?: string;
  compression?: BankCompression;
  commitMessage?: string;
  commit?: boolean;
  dryRun?: boolean;
  githubToken?: string | null;
}) {
  const { resolved, manifest, rawPayload, questions } = await loadAndDecryptTargetBank({
    target: params.target,
    githubToken: params.githubToken,
  });

  const schemaMode = detectRawSchemaMode(rawPayload);
  const defaultExam = questions[0]?.exam;
  const defaultSubject = questions[0]?.subject;

  let working = [...questions];
  let addedCount = 0;
  let updatedCount = 0;
  let deletedCount = 0;

  if (Array.isArray(params.mutation.deleteIds) && params.mutation.deleteIds.length > 0) {
    const delSet = new Set(params.mutation.deleteIds.map((d) => String(d)));
    const before = working.length;
    working = working.filter((q) => !delSet.has(String(q.id)));
    deletedCount = before - working.length;
    if (deletedCount === 0) {
      throw new Error(`No matching question found to delete for ID(s): ${[...delSet].join(', ')}`);
    }
  }

  if (Array.isArray(params.mutation.update) && params.mutation.update.length > 0) {
    for (const patch of params.mutation.update) {
      const targetId = String(patch.id);
      const idx = working.findIndex((q) => String(q.id) === targetId);
      if (idx === -1) {
        throw new Error(`Question "${targetId}" not found for update.`);
      }
      working[idx] = applyQuestionPatch(working[idx], patch);
      updatedCount += 1;
    }
  }

  if (Array.isArray(params.mutation.add) && params.mutation.add.length > 0) {
    for (const rawItem of params.mutation.add) {
      const nextQ = coerceIncomingQuestion(rawItem, defaultExam, defaultSubject);
      const existingIdx = working.findIndex((q) => String(q.id) === String(nextQ.id));
      if (existingIdx >= 0) {
        if (!params.mutation.upsert) {
          throw new Error(
            `Question ID "${String(nextQ.id)}" already exists. Pass "upsert": true or use /api/bank/update.`,
          );
        }
        working[existingIdx] = nextQ;
        updatedCount += 1;
      } else {
        working.unshift(nextQ);
        addedCount += 1;
      }
    }
  }

  if (addedCount === 0 && updatedCount === 0 && deletedCount === 0) {
    throw new Error('No changes requested (specify add, update, or deleteIds).');
  }

  const rebuiltPayload = rebuildRawPayload(working, schemaMode);
  const plaintextJson = Buffer.from(JSON.stringify(rebuiltPayload), 'utf8');
  const nextVersion = params.bankVersion?.trim() || nextAutoRevision(manifest.bankVersion);
  const compression: BankCompression = params.compression || manifest.compression || 'gzip';
  const encryptedFileName = manifest.encryptedFileName || 'bank.enc';

  const encryptionKey =
    getMasterKeyForBankVersion(nextVersion) || getMasterKeyForBankVersion(manifest.bankVersion);
  if (!encryptionKey) {
    throw new Error('Server encryption key is not configured.');
  }

  let encrypted: ReturnType<typeof encryptBankBuffer>;
  try {
    encrypted = encryptBankBuffer({
      plaintextJson,
      masterKey: encryptionKey,
      bankVersion: nextVersion,
      compression,
      questionCount: working.length,
      encryptedFileName,
    });

    // Mandatory round-trip decrypt check BEFORE committing or returning
    const roundTrip = decryptAndVerifyBankBuffer(
      encrypted.ciphertextWithTag,
      encrypted.manifest,
      encryptionKey,
    );
    if (!roundTrip.plaintextJson.equals(plaintextJson)) {
      throw new Error('Round-trip decrypt verification failed: plaintext mismatch.');
    }
  } finally {
    encryptionKey.fill(0);
  }

  const shouldCommit = params.dryRun ? false : params.commit !== false;
  let commitResult: {
    committed: boolean;
    mode: 'demo' | 'github' | 'dry-run';
    commitSha?: string;
    commitUrl?: string;
    message?: string;
  } = { committed: false, mode: 'dry-run' };

  if (shouldCommit) {
    if (resolved.mode === 'demo') {
      if (!localDemoAdapter) {
        throw new Error('Local demo bank adapter is not registered.');
      }
      localDemoAdapter.set(encrypted.manifest, encrypted.ciphertextWithTag);
      commitResult = {
        committed: true,
        mode: 'demo',
        message: 'Updated local preview demo bank after round-trip decrypt verification.',
      };
    } else {
      if (!resolved.owner || !resolved.repo || !resolved.branch) {
        throw new Error(
          'Cannot determine GitHub repository owner/repo/branch from sourceUrl. Pass owner, repo, branch, encPath or set GITHUB_BANK_URL to a raw.githubusercontent.com/cdn.jsdelivr.net URL.',
        );
      }
      if (!params.githubToken) {
        throw new Error(
          'GitHub write token is required to commit changes. Set GITHUB_WRITE_TOKEN in Vercel env, pass X-GitHub-Token header, or set dryRun: true to verify without pushing.',
        );
      }
      const message =
        params.commitMessage?.trim() ||
        `vault(api): +${addedCount} ~${updatedCount} -${deletedCount} (${nextVersion})`;
      const ghCommit = await commitRepoChanges(params.githubToken, {
        owner: resolved.owner,
        repo: resolved.repo,
        branch: resolved.branch,
        message,
        changes: [
          {
            path: resolved.encPath,
            action: 'upsert',
            content: encrypted.ciphertextWithTag.toString('base64'),
            encoding: 'base64',
          },
          {
            path: resolved.manifestPath,
            action: 'upsert',
            content: `${JSON.stringify(encrypted.manifest, null, 2)}\n`,
            encoding: 'utf8',
          },
        ],
      });
      commitResult = {
        committed: true,
        mode: 'github',
        commitSha: ghCommit.commitSha,
        commitUrl: ghCommit.commitUrl,
        message: ghCommit.message,
      };
    }
  }

  return {
    ok: true,
    verified: true,
    schemaMode: schemaMode.kind,
    stats: {
      added: addedCount,
      updated: updatedCount,
      deleted: deletedCount,
      totalQuestions: working.length,
    },
    manifest: encrypted.manifest,
    target: {
      encPath: resolved.encPath,
      manifestPath: resolved.manifestPath,
      owner: resolved.owner,
      repo: resolved.repo,
      branch: resolved.branch,
    },
    commit: commitResult,
  };
}
