import { applySecurityHeadersAndCors, sendError, type ApiRequest, type ApiResponse } from '../../_lib/http.ts';
import { getGitHubSessionFromReq, getRedirectUri } from '../../_lib/oauth.ts';

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  if (!applySecurityHeadersAndCors(req, res)) return;
  if (req.method !== 'GET') {
    sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Only GET is supported.');
    return;
  }

  const session = getGitHubSessionFromReq(req);
  res.status(200).json({
    connected: Boolean(session),
    oauthConfigured: Boolean(
      process.env['GITHUB_CLIENT_ID']?.trim() && process.env['GITHUB_CLIENT_SECRET']?.trim(),
    ),
    callbackUrl: getRedirectUri('/auth/callback', req),
    user: session?.user ?? null,
  });
}
