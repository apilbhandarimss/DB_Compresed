import {
  isPassphraseConfigured,
  issueNewSession,
  verifyUserPassphrase,
} from '../_lib/auth.ts';
import {
  applySecurityHeadersAndCors,
  getClientIp,
  parseJsonBody,
  sendError,
  type ApiRequest,
  type ApiResponse,
} from '../_lib/http.ts';
import { sessionStore } from '../_lib/store.ts';
import type { AccessRequestBody, AccessRequestResponse } from '../../src/shared/types.ts';

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  if (!applySecurityHeadersAndCors(req, res)) return;
  if (req.method !== 'POST') {
    sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Only POST is supported.');
    return;
  }

  const clientIp = getClientIp(req);
  const ipLimit = await sessionStore.checkRateLimit(`access:ip:${clientIp}`, 40, 15 * 60 * 1000);
  if (!ipLimit.allowed) {
    res.setHeader('Retry-After', String(Math.ceil((ipLimit.resetAtMs - Date.now()) / 1000)));
    sendError(res, 429, 'RATE_LIMITED', 'Too many access attempts. Try again later.');
    return;
  }

  let body: AccessRequestBody;
  try {
    body = await parseJsonBody<AccessRequestBody>(req);
  } catch {
    sendError(res, 400, 'INVALID_BODY', 'Request body must be valid JSON.');
    return;
  }

  if ((body as { mode?: string }).mode === 'server-auto') {
    sendError(
      res,
      403,
      'AUTO_UNLOCK_DISABLED',
      'Automatic server master-key unlock is disabled. Decrypt each file directly with its Master Key per manifest.json or authenticate with a configured passphrase.',
    );
    return;
  }

  const userId = typeof body.userId === 'string' ? body.userId.trim() : '';
  const passphrase = typeof body.passphrase === 'string' ? body.passphrase : '';

  if (userId.length < 2 || userId.length > 128 || !/^[a-zA-Z0-9._@+-]+$/.test(userId)) {
    sendError(
      res,
      400,
      'INVALID_USER_ID',
      'User ID must be 2–128 characters (letters, numbers, ., _, @, +, -).',
    );
    return;
  }

  if (passphrase.length < 4 || passphrase.length > 256) {
    sendError(res, 400, 'INVALID_PASSPHRASE', 'Passphrase format is invalid.');
    return;
  }

  if (!(await isPassphraseConfigured())) {
    sendError(
      res,
      503,
      'ACCESS_NOT_CONFIGURED',
      'No access passphrase is configured yet. Complete initial setup or configure ACCESS_PASSPHRASE_HASHES.',
    );
    return;
  }

  const userLimit = await sessionStore.checkRateLimit(`access:user:${userId}`, 10, 15 * 60 * 1000);
  if (!userLimit.allowed) {
    sendError(res, 429, 'RATE_LIMITED', 'Too many failed attempts for this user ID.');
    return;
  }

  const verified = await verifyUserPassphrase(passphrase);
  if (!verified.valid || !verified.credentialId) {
    sendError(res, 401, 'UNAUTHORIZED', 'Invalid user ID or access passphrase.');
    return;
  }

  const nowMs = Date.now();
  const { token, payload, info } = issueNewSession(userId, verified.credentialId, nowMs);

  // Check if user was previously revoked globally after now (edge case)
  const revoked = await sessionStore.isSessionRevoked(payload.sessionId, userId, payload.issuedAt);
  if (revoked) {
    sendError(res, 403, 'USER_REVOKED', 'Access for this user has been revoked by an administrator.');
    return;
  }

  const response: AccessRequestResponse = {
    sessionToken: token,
    session: info,
  };
  res.status(200).json(response);
}
