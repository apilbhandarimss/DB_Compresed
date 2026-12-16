import { applySecurityHeadersAndCors, sendError, type ApiRequest, type ApiResponse } from '../../_lib/http.ts';
import {
  STATE_COOKIE_NAME,
  appendSetCookie,
  createOAuthState,
  formatSetCookie,
  getRedirectUri,
} from '../../_lib/oauth.ts';

const GITHUB_AUTHORIZE_URL = 'https://github.com/login/oauth/authorize';
const GITHUB_SCOPE = 'repo read:user';

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  if (!applySecurityHeadersAndCors(req, res)) return;
  if (req.method !== 'GET') {
    sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Only GET is supported.');
    return;
  }

  const clientId = process.env['GITHUB_CLIENT_ID']?.trim();
  if (!clientId) {
    res.status(500).json({
      error: 'GITHUB_OAUTH_NOT_CONFIGURED',
      message: 'GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET must be configured in environment variables.',
      callbackUrl: getRedirectUri('/auth/callback', req),
    });
    return;
  }

  const { state, nonce } = createOAuthState();
  appendSetCookie(
    res,
    formatSetCookie(STATE_COOKIE_NAME, nonce, {
      path: '/auth/callback',
      maxAgeSeconds: 600,
    }),
  );
  // Also allow /api/auth/callback when hit directly
  appendSetCookie(
    res,
    formatSetCookie(`${STATE_COOKIE_NAME}_api`, nonce, {
      path: '/api/auth/callback',
      maxAgeSeconds: 600,
    }),
  );

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: getRedirectUri('/auth/callback', req),
    scope: GITHUB_SCOPE,
    state,
  });

  res.status(200).json({ url: `${GITHUB_AUTHORIZE_URL}?${params.toString()}` });
}
