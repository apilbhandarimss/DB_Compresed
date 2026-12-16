import { authenticateSessionRequest } from '../../_lib/auth.ts';
import {
  applySecurityHeadersAndCors,
  getClientIp,
  sendError,
  type ApiRequest,
  type ApiResponse,
} from '../../_lib/http.ts';
import { sessionStore } from '../../_lib/store.ts';
import type { SessionValidateResponse } from '../../../src/shared/types.ts';

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  if (!applySecurityHeadersAndCors(req, res)) return;
  if (req.method !== 'POST') {
    sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Only POST is supported.');
    return;
  }

  const clientIp = getClientIp(req);
  const ipLimit = await sessionStore.checkRateLimit(`validate:ip:${clientIp}`, 120, 15 * 60 * 1000);
  if (!ipLimit.allowed) {
    sendError(res, 429, 'RATE_LIMITED', 'Too many validation requests.');
    return;
  }

  const auth = await authenticateSessionRequest(req);
  if (!auth.ok) {
    sendError(res, auth.status, auth.error, auth.message);
    return;
  }

  const response: SessionValidateResponse = {
    valid: true,
    session: auth.info,
  };
  res.status(200).json(response);
}
