import {
  applySecurityHeadersAndCors,
  getClientIp,
  sendError,
  type ApiRequest,
  type ApiResponse,
} from '../_lib/http.ts';
import { isMasterKeyConfigured } from '../_lib/keywrap.ts';
import { sessionStore } from '../_lib/store.ts';
import {
  BANK_CIPHER_ALGORITHM,
  SESSION_TTL_HOURS,
} from '../../src/shared/crypto-constants.ts';

export interface DatabaseSourceDescriptor {
  id: string;
  githubUrl: string;
}

function cleanDatabaseUrl(url: string): string {
  return url
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/(?:manifest\.json|bank\.enc)$/, '');
}

function parseConfiguredDatabases(): DatabaseSourceDescriptor[] {
  const raw = process.env.GITHUB_DATABASES_JSON?.trim();
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Record<string, string> | DatabaseSourceDescriptor[];
      if (Array.isArray(parsed)) {
        return parsed
          .filter(
            (entry) => entry && typeof entry.id === 'string' && typeof entry.githubUrl === 'string',
          )
          .map((entry) => ({ id: entry.id, githubUrl: cleanDatabaseUrl(entry.githubUrl) }));
      }
      if (parsed && typeof parsed === 'object') {
        return Object.entries(parsed).map(([id, githubUrl]) => ({
          id,
          githubUrl: cleanDatabaseUrl(githubUrl),
        }));
      }
    } catch {
      return [];
    }
  }

  const singleUrl = cleanDatabaseUrl(
    process.env.GITHUB_BANK_URL?.trim() ||
      process.env.VITE_GITHUB_BANK_BASE_URL?.trim() ||
      (process.env.VERCEL !== '1' ? '/demo-bank' : ''),
  );

  return singleUrl ? [{ id: 'default', githubUrl: singleUrl }] : [];
}

/**
 * Public discovery endpoint for external apps using this service as an API pipeline.
 * Returns only public GitHub database URLs and protocol metadata (never encryption keys).
 */
export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  if (!applySecurityHeadersAndCors(req, res)) return;
  if (req.method !== 'GET') {
    sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Only GET is supported.');
    return;
  }

  const clientIp = getClientIp(req);
  const limit = await sessionStore.checkRateLimit(`pipeline:cfg:${clientIp}`, 120, 15 * 60 * 1000);
  if (!limit.allowed) {
    sendError(res, 429, 'RATE_LIMITED', 'Too many configuration requests.');
    return;
  }

  const databases = parseConfiguredDatabases();
  const defaultDatabaseUrl = databases[0]?.githubUrl || '';

  res.status(200).json({
    defaultDatabaseUrl,
    databases,
    protocol: {
      cipher: BANK_CIPHER_ALGORITHM,
      compression: ['gzip', 'none'],
      keyWrap: 'ECDH-P256 + HKDF-SHA-256 + AES-256-GCM',
      sessionTtlHours: SESSION_TTL_HOURS,
      keyConfigured: isMasterKeyConfigured(),
    },
    endpoints: {
      accessRequest: '/api/access/request',
      keyAuthorize: '/api/key/authorize',
      sessionValidate: '/api/session/validate',
      sessionRenew: '/api/session/renew',
      adminRevoke: '/api/admin/revoke',
      bankQuestions: '/api/bank/questions',
      bankAdd: '/api/bank/add',
      bankUpdate: '/api/bank/update',
      bankDelete: '/api/bank/delete',
      bankMutate: '/api/bank/mutate',
    },
  });
}
