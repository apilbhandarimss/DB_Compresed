import { authenticateSessionRequest, issueNewSession } from '../../_lib/auth.ts';
import {
  applySecurityHeadersAndCors,
  getClientIp,
  sendError,
  type ApiRequest,
  type ApiResponse,
} from '../../_lib/http.ts';
import { sessionStore } from '../../_lib/store.ts';
import { SESSION_TTL_SECONDS } from '../../../src/shared/crypto-constants.ts';
import type { SessionRenewResponse } from '../../../src/shared/types.ts';

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  if (!applySecurityHeadersAndCors(req, res)) return;
  if (req.method !== 'POST') {
    sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Only POST is supported.');
    return;
  }

  const clientIp = getClientIp(req);
  const ipLimit = await sessionStore.checkRateLimit(`renew:ip:${clientIp}`, 30, 15 * 60 * 1000);
  if (!ipLimit.allowed) {
    sendError(res, 429, 'RATE_LIMITED', 'Too many renewal requests.');
    return;
  }

  const auth = await authenticateSessionRequest(req);
  if (!auth.ok) {
    sendError(res, auth.status, auth.error, auth.message);
    return;
  }

  // Prevent replay of an already-rotated renewal token
  const freshJti = await sessionStore.consumeRenewalJti(auth.payload.jti, SESSION_TTL_SECONDS);
  if (!freshJti) {
    sendError(
      res,
      409,
      'TOKEN_ALREADY_ROTATED',
      'This session token has already been renewed. Use the latest session token.',
    );
    return;
  }

  const nowMs = Date.now();
  const renewed = issueNewSession(
    auth.payload.userId,
    auth.payload.credentialId,
    nowMs,
    auth.payload.sessionId,
  );

  const response: SessionRenewResponse = {
    sessionToken: renewed.token,
    session: renewed.info,
  };
  res.status(200).json(response);
}
