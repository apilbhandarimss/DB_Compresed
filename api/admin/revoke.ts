import { verifyAdminAuthorization } from '../_lib/auth.ts';
import {
  applySecurityHeadersAndCors,
  getClientIp,
  parseJsonBody,
  sendError,
  type ApiRequest,
  type ApiResponse,
} from '../_lib/http.ts';
import { sessionStore } from '../_lib/store.ts';
import { SESSION_TTL_SECONDS } from '../../src/shared/crypto-constants.ts';
import type { AdminRevokeRequestBody, AdminRevokeResponse } from '../../src/shared/types.ts';

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  if (!applySecurityHeadersAndCors(req, res)) return;
  if (req.method !== 'POST') {
    sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Only POST is supported.');
    return;
  }

  const clientIp = getClientIp(req);
  const ipLimit = await sessionStore.checkRateLimit(`admin:ip:${clientIp}`, 30, 15 * 60 * 1000);
  if (!ipLimit.allowed) {
    sendError(res, 429, 'RATE_LIMITED', 'Too many admin requests.');
    return;
  }

  if (!(await verifyAdminAuthorization(req))) {
    sendError(res, 403, 'FORBIDDEN', 'Invalid administrator credential.');
    return;
  }

  let body: AdminRevokeRequestBody;
  try {
    body = await parseJsonBody<AdminRevokeRequestBody>(req);
  } catch {
    sendError(res, 400, 'INVALID_BODY', 'Request body must be valid JSON.');
    return;
  }

  const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : undefined;
  const userId = typeof body.userId === 'string' ? body.userId.trim() : undefined;
  const revokeBefore =
    typeof body.revokeBefore === 'number' && Number.isFinite(body.revokeBefore)
      ? body.revokeBefore
      : undefined;

  if (!sessionId && !userId && revokeBefore === undefined) {
    sendError(
      res,
      400,
      'MISSING_TARGET',
      'Provide at least one of sessionId, userId, or revokeBefore.',
    );
    return;
  }

  const nowMs = Date.now();
  if (sessionId) {
    await sessionStore.revokeSession(sessionId, SESSION_TTL_SECONDS);
  }
  if (userId) {
    await sessionStore.revokeUser(userId, nowMs);
  }
  if (revokeBefore !== undefined) {
    await sessionStore.setRevokeBefore(revokeBefore);
  }

  const response: AdminRevokeResponse = {
    ok: true,
    revokedAt: nowMs,
    target: { sessionId, userId, revokeBefore },
  };
  res.status(200).json(response);
}
