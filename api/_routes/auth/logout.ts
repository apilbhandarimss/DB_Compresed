import { applySecurityHeadersAndCors, sendError, type ApiRequest, type ApiResponse } from '../../_lib/http.ts';
import {
  SESSION_COOKIE_NAME,
  appendSetCookie,
  formatSetCookie,
  isAllowedRequestOrigin,
} from '../../_lib/oauth.ts';

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  if (!applySecurityHeadersAndCors(req, res)) return;
  if (req.method !== 'POST') {
    sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Only POST is supported.');
    return;
  }
  if (!isAllowedRequestOrigin(req)) {
    sendError(res, 403, 'FORBIDDEN_ORIGIN', 'Invalid request origin.');
    return;
  }

  appendSetCookie(
    res,
    formatSetCookie(SESSION_COOKIE_NAME, '', {
      path: '/',
      maxAgeSeconds: 0,
    }),
  );
  res.status(200).json({ ok: true });
}
