import crypto from 'node:crypto';
import { SESSION_TTL_MS, SESSION_TTL_SECONDS } from '../../src/shared/crypto-constants.ts';
import type { SessionInfo } from '../../src/shared/types.ts';
import { getHeader, type ApiRequest } from './http.ts';
import { sessionStore } from './store.ts';

interface PassphraseEntry {
  id: string;
  hash: string; // format: scrypt$<saltHex>$<derivedHex>
}

export interface SignedSessionPayload {
  sessionId: string;
  userId: string;
  jti: string;
  issuedAt: number;
  expiresAt: number;
  credentialId: string;
}

// Ephemeral fallback secret used only if SESSION_SIGNING_SECRET env is unset in local dev
let fallbackSigningSecret: Buffer | null = null;

export function getSigningSecret(): Buffer {
  const envSecret = process.env.SESSION_SIGNING_SECRET?.trim();
  if (envSecret) {
    return crypto.createHash('sha256').update(envSecret).digest();
  }
  if (!fallbackSigningSecret) {
    fallbackSigningSecret = crypto.randomBytes(32);
  }
  return fallbackSigningSecret;
}

export function hashScryptSecret(secret: string): string {
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(secret, salt, 32, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('hex')}$${derived.toString('hex')}`;
}

export function verifyScryptSecret(secret: string, encodedHash: string): boolean {
  const parts = encodedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') {
    return false;
  }
  const salt = Buffer.from(parts[1], 'hex');
  const expected = Buffer.from(parts[2], 'hex');
  if (salt.length < 8 || expected.length !== 32) {
    return false;
  }
  const actual = crypto.scryptSync(secret, salt, 32, { N: 16384, r: 8, p: 1 });
  return crypto.timingSafeEqual(actual, expected);
}

function parseConfiguredPassphrases(): PassphraseEntry[] {
  const raw = process.env.ACCESS_PASSPHRASE_HASHES?.trim();
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as PassphraseEntry[] | Record<string, string>;
    if (Array.isArray(parsed)) {
      return parsed.filter(
        (item) => item && typeof item.id === 'string' && typeof item.hash === 'string',
      );
    }
    if (parsed && typeof parsed === 'object') {
      return Object.entries(parsed).map(([id, hash]) => ({ id, hash }));
    }
  } catch {
    return [];
  }
  return [];
}

export async function isPassphraseConfigured(): Promise<boolean> {
  if (parseConfiguredPassphrases().length > 0) return true;
  if (process.env.VAULT_PASSPHRASE?.trim()) return true;
  const claimed = await sessionStore.getClaimedCredentials();
  return Boolean(claimed.passphrase);
}

export async function verifyUserPassphrase(
  passphrase: string,
): Promise<{ valid: boolean; credentialId: string | null }> {
  const configured = parseConfiguredPassphrases();
  if (configured.length > 0) {
    for (const entry of configured) {
      if (verifyScryptSecret(passphrase, entry.hash)) {
        return { valid: true, credentialId: entry.id };
      }
    }
    return { valid: false, credentialId: null };
  }

  const legacyEnvPassphrase = process.env.VAULT_PASSPHRASE?.trim();
  if (legacyEnvPassphrase) {
    const a = crypto.createHash('sha256').update(passphrase, 'utf8').digest();
    const b = crypto.createHash('sha256').update(legacyEnvPassphrase, 'utf8').digest();
    if (crypto.timingSafeEqual(a, b)) {
      return { valid: true, credentialId: 'vault-passphrase' };
    }
    return { valid: false, credentialId: null };
  }

  const claimed = await sessionStore.getClaimedCredentials();
  if (claimed.passphrase && verifyScryptSecret(passphrase, claimed.passphrase.hash)) {
    return { valid: true, credentialId: claimed.passphrase.id };
  }

  return { valid: false, credentialId: null };
}

export async function verifyAdminAuthorization(req: ApiRequest): Promise<boolean> {
  const authHeader = getHeader(req, 'authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return false;
  }
  const provided = authHeader.slice('Bearer '.length).trim();
  if (!provided) return false;

  const envAdminSecret = process.env.ADMIN_API_SECRET?.trim();
  if (envAdminSecret) {
    const a = crypto.createHash('sha256').update(provided).digest();
    const b = crypto.createHash('sha256').update(envAdminSecret).digest();
    return crypto.timingSafeEqual(a, b);
  }

  const claimed = await sessionStore.getClaimedCredentials();
  if (claimed.adminHash) {
    return verifyScryptSecret(provided, claimed.adminHash);
  }

  return false;
}

export function signSessionPayload(payload: SignedSessionPayload): string {
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSigningSecret())
    .update(encodedPayload)
    .digest('base64url');
  return `${encodedPayload}.${sig}`;
}

export function issueNewSession(
  userId: string,
  credentialId: string,
  nowMs: number = Date.now(),
  existingSessionId?: string,
): { token: string; payload: SignedSessionPayload; info: SessionInfo } {
  const payload: SignedSessionPayload = {
    sessionId: existingSessionId || crypto.randomUUID(),
    userId,
    jti: crypto.randomUUID(),
    issuedAt: nowMs,
    expiresAt: nowMs + SESSION_TTL_MS,
    credentialId,
  };
  const token = signSessionPayload(payload);
  const info: SessionInfo = {
    sessionId: payload.sessionId,
    userId: payload.userId,
    issuedAt: payload.issuedAt,
    expiresAt: payload.expiresAt,
    serverTime: nowMs,
    ttlSeconds: SESSION_TTL_SECONDS,
  };
  return { token, payload, info };
}

export type SessionAuthResult =
  | { ok: true; payload: SignedSessionPayload; info: SessionInfo }
  | { ok: false; status: number; error: string; message: string };

export async function authenticateSessionRequest(
  req: ApiRequest,
  nowMs: number = Date.now(),
): Promise<SessionAuthResult> {
  const authHeader = getHeader(req, 'authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return { ok: false, status: 401, error: 'MISSING_SESSION', message: 'Missing Bearer session token.' };
  }

  const token = authHeader.slice('Bearer '.length).trim();
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0 || dotIdx === token.length - 1) {
    return { ok: false, status: 401, error: 'INVALID_SESSION_FORMAT', message: 'Malformed session token.' };
  }

  const encodedPayload = token.slice(0, dotIdx);
  const providedSig = token.slice(dotIdx + 1);

  const expectedSig = crypto
    .createHmac('sha256', getSigningSecret())
    .update(encodedPayload)
    .digest('base64url');

  const sigA = Buffer.from(providedSig, 'utf8');
  const sigB = Buffer.from(expectedSig, 'utf8');
  if (sigA.length !== sigB.length || !crypto.timingSafeEqual(sigA, sigB)) {
    return { ok: false, status: 401, error: 'INVALID_SIGNATURE', message: 'Session signature invalid.' };
  }

  let payload: SignedSessionPayload;
  try {
    payload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8')) as SignedSessionPayload;
  } catch {
    return { ok: false, status: 401, error: 'INVALID_SESSION_PAYLOAD', message: 'Invalid session payload.' };
  }

  if (
    !payload.sessionId ||
    !payload.userId ||
    !payload.jti ||
    typeof payload.issuedAt !== 'number' ||
    typeof payload.expiresAt !== 'number'
  ) {
    return { ok: false, status: 401, error: 'INVALID_SESSION_CLAIMS', message: 'Incomplete session claims.' };
  }

  if (nowMs >= payload.expiresAt) {
    return {
      ok: false,
      status: 401,
      error: 'SESSION_EXPIRED',
      message: 'The 42-hour session has expired. Please reauthenticate.',
    };
  }

  const revoked = await sessionStore.isSessionRevoked(payload.sessionId, payload.userId, payload.issuedAt);
  if (revoked) {
    return {
      ok: false,
      status: 403,
      error: 'SESSION_REVOKED',
      message: 'Access for this session or user has been revoked.',
    };
  }

  return {
    ok: true,
    payload,
    info: {
      sessionId: payload.sessionId,
      userId: payload.userId,
      issuedAt: payload.issuedAt,
      expiresAt: payload.expiresAt,
      serverTime: nowMs,
      ttlSeconds: Math.max(0, Math.floor((payload.expiresAt - nowMs) / 1000)),
    },
  };
}
