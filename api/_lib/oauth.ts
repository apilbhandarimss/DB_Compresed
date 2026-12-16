import crypto from 'node:crypto';
import { getSigningSecret } from './auth.ts';
import { getHeader, type ApiRequest, type ApiResponse } from './http.ts';
import { sessionStore } from './store.ts';

const STATE_TTL_MS = 10 * 60 * 1000;
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_LOCAL_CONSUMED_STATES = 2000;

export const STATE_COOKIE_NAME = 'oauth_state_nonce';
export const SESSION_COOKIE_NAME = 'oauth_session';

export interface GitHubUserProfile {
  login: string;
  name: string | null;
  avatarUrl: string | null;
  htmlUrl: string;
}

export interface SealedOAuthSession {
  accessToken: string;
  user: GitHubUserProfile;
  exp: number;
}

const globalStore = globalThis as typeof globalThis & {
  __consumedOAuthStateJtis?: Map<string, number>;
};
const consumedStateJtis = (globalStore.__consumedOAuthStateJtis ??= new Map());

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function getAppUrl(req?: ApiRequest): string {
  const explicit = process.env['APP_URL']?.trim();
  if (explicit) {
    try {
      const parsed = new URL(explicit);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return explicit.replace(/\/+$/, '');
      }
    } catch {
      // Ignore placeholder or malformed APP_URL values (e.g. "MY_APP_URL")
    }
  }
  const rawHost = req ? getHeader(req, 'x-forwarded-host') || getHeader(req, 'host') : undefined;
  const forwardedHost = rawHost?.split(',')[0]?.trim();
  if (forwardedHost) {
    const protoHeader = req ? getHeader(req, 'x-forwarded-proto')?.split(',')[0]?.trim() : undefined;
    const proto =
      protoHeader ||
      (forwardedHost.startsWith('localhost') || forwardedHost.startsWith('127.0.0.1') ? 'http' : 'https');
    return `${proto}://${forwardedHost}`;
  }
  if (process.env['VERCEL'] === '1') {
    const vercelHost =
      process.env['VERCEL_PROJECT_PRODUCTION_URL']?.trim() ||
      process.env['VERCEL_URL']?.trim();
    if (vercelHost) {
      return `https://${vercelHost}`;
    }
  }
  return 'http://localhost:3000';
}

export function getExpectedOrigin(req?: ApiRequest): string {
  return new URL(getAppUrl(req)).origin;
}

export function isAllowedRequestOrigin(req: ApiRequest): boolean {
  const origin = getHeader(req, 'origin');
  if (!origin) return false;
  const expected = getExpectedOrigin(req);
  if (origin === expected) return true;
  const allowedList = (process.env['ALLOWED_ORIGINS'] || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return allowedList.includes(origin);
}

export function getRedirectUri(callbackPath = '/auth/callback', req?: ApiRequest): string {
  return `${getAppUrl(req)}${callbackPath}`;
}

export function parseCookies(req: ApiRequest): Record<string, string> {
  const raw = getHeader(req, 'cookie');
  if (!raw) return {};
  const out: Record<string, string> = {};
  for (const part of raw.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

export function appendSetCookie(res: ApiResponse, cookieStr: string): void {
  const holder = res as unknown as {
    getHeader?: (name: string) => string | string[] | undefined;
  };
  const existing = typeof holder.getHeader === 'function' ? holder.getHeader('Set-Cookie') : undefined;
  if (!existing) {
    res.setHeader('Set-Cookie', cookieStr);
  } else if (Array.isArray(existing)) {
    res.setHeader('Set-Cookie', [...existing, cookieStr]);
  } else {
    res.setHeader('Set-Cookie', [existing, cookieStr]);
  }
}

export function formatSetCookie(
  name: string,
  value: string,
  options: { path: string; maxAgeSeconds: number },
): string {
  return [
    `${name}=${encodeURIComponent(value)}`,
    `Path=${options.path}`,
    `Max-Age=${options.maxAgeSeconds}`,
    'HttpOnly',
    'Secure',
    'SameSite=None',
  ].join('; ');
}

export function createOAuthState(): { state: string; nonce: string } {
  const nonce = crypto.randomBytes(32).toString('hex');
  const payload = {
    jti: crypto.randomBytes(16).toString('hex'),
    nonceHash: sha256Hex(nonce),
    exp: Date.now() + STATE_TTL_MS,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSigningSecret())
    .update(encoded)
    .digest('base64url');
  return { state: `${encoded}.${sig}`, nonce };
}

export async function consumeOAuthState(
  incomingState: string | undefined,
  cookieNonce: string | undefined,
): Promise<boolean> {
  if (!incomingState || !cookieNonce) return false;
  const dot = incomingState.indexOf('.');
  if (dot <= 0 || dot === incomingState.length - 1) return false;

  const encoded = incomingState.slice(0, dot);
  const providedSig = incomingState.slice(dot + 1);
  const expectedSig = crypto
    .createHmac('sha256', getSigningSecret())
    .update(encoded)
    .digest('base64url');

  const sigA = Buffer.from(providedSig, 'utf8');
  const sigB = Buffer.from(expectedSig, 'utf8');
  if (sigA.length !== sigB.length || !crypto.timingSafeEqual(sigA, sigB)) {
    return false;
  }

  let payload: { jti?: string; nonceHash?: string; exp?: number };
  try {
    payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as {
      jti?: string;
      nonceHash?: string;
      exp?: number;
    };
  } catch {
    return false;
  }

  if (!payload.jti || !payload.nonceHash || typeof payload.exp !== 'number') {
    return false;
  }
  if (payload.exp <= Date.now()) {
    return false;
  }

  // Enforce single-use in local memory and KV (when configured)
  const now = Date.now();
  for (const [k, exp] of consumedStateJtis.entries()) {
    if (exp <= now) consumedStateJtis.delete(k);
  }
  if (consumedStateJtis.has(payload.jti)) {
    return false;
  }
  while (consumedStateJtis.size >= MAX_LOCAL_CONSUMED_STATES) {
    const oldest = consumedStateJtis.keys().next().value;
    if (!oldest) break;
    consumedStateJtis.delete(oldest);
  }
  consumedStateJtis.set(payload.jti, payload.exp);

  const freshKv = await sessionStore.consumeRenewalJti(`oauth:${payload.jti}`, 600);
  if (!freshKv) {
    return false;
  }

  const expectedBuf = Buffer.from(payload.nonceHash, 'utf8');
  const actualBuf = Buffer.from(sha256Hex(cookieNonce), 'utf8');
  return expectedBuf.length === actualBuf.length && crypto.timingSafeEqual(expectedBuf, actualBuf);
}

export function sealSessionCookie(accessToken: string, user: GitHubUserProfile): string {
  const key = getSigningSecret();
  const iv = crypto.randomBytes(12);
  const payload: SealedOAuthSession = {
    accessToken,
    user,
    exp: Date.now() + SESSION_TTL_MS,
  };
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([
    cipher.update(JSON.stringify(payload), 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

export function unsealSessionCookie(cookieVal: string | undefined): SealedOAuthSession | null {
  if (!cookieVal) return null;
  const parts = cookieVal.split('.');
  if (parts.length !== 3) return null;
  try {
    const key = getSigningSecret();
    const iv = Buffer.from(parts[0], 'base64url');
    const tag = Buffer.from(parts[1], 'base64url');
    const ciphertext = Buffer.from(parts[2], 'base64url');
    if (iv.length !== 12 || tag.length !== 16) return null;

    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    const parsed = JSON.parse(decrypted) as SealedOAuthSession;
    if (!parsed.accessToken || !parsed.user?.login || typeof parsed.exp !== 'number') {
      return null;
    }
    if (parsed.exp <= Date.now()) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function getGitHubSessionFromReq(req: ApiRequest): SealedOAuthSession | null {
  const cookies = parseCookies(req);
  return unsealSessionCookie(cookies[SESSION_COOKIE_NAME]);
}

export function getQueryParam(req: ApiRequest, key: string): string | undefined {
  if (req.query && key in req.query) {
    const v = req.query[key];
    return Array.isArray(v) ? v[0] : v;
  }
  if (!req.url) return undefined;
  try {
    const parsed = new URL(req.url, 'http://localhost');
    return parsed.searchParams.get(key) ?? undefined;
  } catch {
    return undefined;
  }
}

export function renderOAuthCallbackHtml(success: boolean, errorMessage?: string): string {
  const payload = success
    ? { type: 'OAUTH_AUTH_SUCCESS' }
    : { type: 'OAUTH_AUTH_ERROR', error: errorMessage || 'Authentication failed' };
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  const statusText = success
    ? 'GitHub connected successfully. This window will close automatically.'
    : 'Authentication failed. You can close this window and try again.';

  return `<!doctype html>
<html>
  <head><meta charset="utf-8" /><title>GitHub OAuth Callback</title></head>
  <body>
    <script>
      (function () {
        var msg = ${safeJson};
        if (window.opener) {
          window.opener.postMessage(msg, window.location.origin);
          window.close();
        } else {
          window.location.href = '/';
        }
      })();
    </script>
    <p>${statusText}</p>
  </body>
</html>`;
}
