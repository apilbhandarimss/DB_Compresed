import type { ApiRequest, ApiResponse } from '../../_lib/http.ts';
import {
  SESSION_COOKIE_NAME,
  STATE_COOKIE_NAME,
  appendSetCookie,
  consumeOAuthState,
  formatSetCookie,
  getQueryParam,
  getRedirectUri,
  parseCookies,
  renderOAuthCallbackHtml,
  sealSessionCookie,
  type GitHubUserProfile,
} from '../../_lib/oauth.ts';

const GITHUB_TOKEN_URL = 'https://github.com/login/oauth/access_token';

function sendHtml(res: ApiResponse, statusCode: number, html: string): void {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  res.status(statusCode).end(html);
}

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  const error = getQueryParam(req, 'error');
  const code = getQueryParam(req, 'code');
  const state = getQueryParam(req, 'state');

  const cookies = parseCookies(req);
  const stateNonce = cookies[STATE_COOKIE_NAME] || cookies[`${STATE_COOKIE_NAME}_api`];

  appendSetCookie(res, formatSetCookie(STATE_COOKIE_NAME, '', { path: '/auth/callback', maxAgeSeconds: 0 }));
  appendSetCookie(res, formatSetCookie(`${STATE_COOKIE_NAME}_api`, '', { path: '/api/auth/callback', maxAgeSeconds: 0 }));

  if (error || !code || !(await consumeOAuthState(state, stateNonce))) {
    sendHtml(res, 400, renderOAuthCallbackHtml(false, error || 'Invalid or expired OAuth state.'));
    return;
  }

  try {
    const tokenResp = await fetch(GITHUB_TOKEN_URL, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        client_id: process.env['GITHUB_CLIENT_ID']?.trim() || '',
        client_secret: process.env['GITHUB_CLIENT_SECRET']?.trim() || '',
        code,
        redirect_uri: getRedirectUri('/auth/callback', req),
      }),
    });

    const tokenData = (await tokenResp.json()) as {
      access_token?: string;
      error?: string;
      error_description?: string;
    };
    if (!tokenResp.ok || !tokenData.access_token) {
      throw new Error(tokenData.error_description || tokenData.error || 'Token exchange failed');
    }

    const userResp = await fetch('https://api.github.com/user', {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${tokenData.access_token}`,
        'User-Agent': 'VaultBank-GitDB/1.0',
      },
    });
    if (!userResp.ok) {
      throw new Error('Unable to load GitHub user profile.');
    }
    const userJson = (await userResp.json()) as {
      login: string;
      name: string | null;
      avatar_url: string | null;
      html_url: string;
    };

    const profile: GitHubUserProfile = {
      login: userJson.login,
      name: userJson.name,
      avatarUrl: userJson.avatar_url,
      htmlUrl: userJson.html_url,
    };

    const sealed = sealSessionCookie(tokenData.access_token, profile);
    appendSetCookie(
      res,
      formatSetCookie(SESSION_COOKIE_NAME, sealed, {
        path: '/',
        maxAgeSeconds: 7 * 24 * 60 * 60,
      }),
    );
    sendHtml(res, 200, renderOAuthCallbackHtml(true));
  } catch (err) {
    console.error('GitHub OAuth callback error:', err);
    sendHtml(
      res,
      500,
      renderOAuthCallbackHtml(false, err instanceof Error ? err.message : 'Token exchange failed'),
    );
  }
}
