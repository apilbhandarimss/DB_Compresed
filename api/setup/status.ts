import crypto from 'node:crypto';
import { hashScryptSecret, isPassphraseConfigured } from '../_lib/auth.ts';
import {
  applySecurityHeadersAndCors,
  getClientIp,
  parseJsonBody,
  sendError,
  type ApiRequest,
  type ApiResponse,
} from '../_lib/http.ts';
import { isMasterKeyConfigured } from '../_lib/keywrap.ts';
import { sessionStore } from '../_lib/store.ts';
import type { SetupClaimBody, SetupStatusResponse } from '../../src/shared/types.ts';

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  if (!applySecurityHeadersAndCors(req, res)) return;

  const clientIp = getClientIp(req);
  const ipLimit = await sessionStore.checkRateLimit(`setup:ip:${clientIp}`, 40, 15 * 60 * 1000);
  if (!ipLimit.allowed) {
    sendError(res, 429, 'RATE_LIMITED', 'Too many setup requests.');
    return;
  }

  if (req.method === 'GET') {
    const passphraseConfigured = await isPassphraseConfigured();
    const masterKeyConfigured = isMasterKeyConfigured();
    const autoUnlockAvailable = false;
    const browserSetupAllowed =
      !passphraseConfigured && !masterKeyConfigured && process.env.VERCEL !== '1';

    const multiFallback = (() => {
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

    const rawSourceUrl =
      process.env.GITHUB_BANK_URL?.trim() ||
      multiFallback ||
      process.env.VITE_GITHUB_BANK_BASE_URL?.trim() ||
      (process.env.VERCEL !== '1' ? '/demo-bank' : '');
    const defaultSourceUrl = rawSourceUrl
      .replace(/\/+$/, '')
      .replace(/\/(?:manifest\.json|bank\.enc)$/, '');

    const response: SetupStatusResponse = {
      passphraseConfigured,
      masterKeyConfigured,
      autoUnlockAvailable,
      requiresFirstRunSetup: browserSetupAllowed,
      storageMode: sessionStore.getMode(),
      defaultSourceUrl,
    };
    res.status(200).json(response);
    return;
  }

  if (req.method === 'POST') {
    if (isMasterKeyConfigured() || process.env.VERCEL === '1') {
      sendError(
        res,
        403,
        'ENV_PASSPHRASE_REQUIRED',
        'Browser passphrase claiming is disabled when a master key is configured on the server or Vercel deployment. Set ACCESS_PASSPHRASE_HASHES directly in Vercel Environment Variables if needed.',
      );
      return;
    }

    // Locks permanently once ACCESS_PASSPHRASE_HASHES env var is set or already claimed
    if (await isPassphraseConfigured()) {
      sendError(
        res,
        409,
        'ALREADY_CONFIGURED',
        'Access passphrase is already configured. Use ACCESS_PASSPHRASE_HASHES in Vercel env to update.',
      );
      return;
    }

    let body: SetupClaimBody;
    try {
      body = await parseJsonBody<SetupClaimBody>(req);
    } catch {
      sendError(res, 400, 'INVALID_BODY', 'Request body must be valid JSON.');
      return;
    }

    const passphrase = typeof body.passphrase === 'string' ? body.passphrase.trim() : '';
    const label = typeof body.label === 'string' && body.label.trim() ? body.label.trim() : 'primary-access';
    if (passphrase.length < 8 || passphrase.length > 256) {
      sendError(
        res,
        400,
        'WEAK_PASSPHRASE',
        'Passphrase must be between 8 and 256 characters.',
      );
      return;
    }

    const passphraseHash = hashScryptSecret(passphrase);
    const adminSecret = crypto.randomBytes(24).toString('base64url');
    const adminHash = hashScryptSecret(adminSecret);

    const claimed = await sessionStore.claimInitialCredentials(
      { id: label.slice(0, 64), hash: passphraseHash },
      adminHash,
    );

    if (!claimed) {
      sendError(res, 409, 'ALREADY_CLAIMED', 'Initial setup has already been claimed.');
      return;
    }

    res.status(200).json({
      ok: true,
      credentialId: label.slice(0, 64),
      adminTokenOnce: adminSecret,
      note: 'Save this one-time admin revocation token if testing revocation in preview. Configure ACCESS_PASSPHRASE_HASHES and ADMIN_API_SECRET in Vercel Env before production deployment.',
    });
    return;
  }

  sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Only GET and POST are supported.');
}
