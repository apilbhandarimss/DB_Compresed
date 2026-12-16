import { createUserRepo, listUserRepos } from '../../_lib/githubDb.ts';
import {
  applySecurityHeadersAndCors,
  parseJsonBody,
  sendError,
  type ApiRequest,
  type ApiResponse,
} from '../../_lib/http.ts';
import { getGitHubSessionFromReq, isAllowedRequestOrigin } from '../../_lib/oauth.ts';

function handleErr(res: ApiResponse, err: unknown, fallback: string): void {
  const status =
    err && typeof err === 'object' && 'status' in err && typeof err.status === 'number'
      ? err.status
      : 400;
  sendError(
    res,
    status >= 400 && status < 500 ? status : 500,
    'GITHUB_API_ERROR',
    err instanceof Error ? err.message : fallback,
  );
}

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  if (!applySecurityHeadersAndCors(req, res)) return;

  const session = getGitHubSessionFromReq(req);
  if (!session) {
    sendError(res, 401, 'GITHUB_NOT_CONNECTED', 'Connect your GitHub account first.');
    return;
  }

  if (req.method === 'GET') {
    try {
      const repos = await listUserRepos(session.accessToken);
      res.status(200).json({ repos });
    } catch (err) {
      handleErr(res, err, 'Failed to list GitHub repositories.');
    }
    return;
  }

  if (req.method === 'POST') {
    if (!isAllowedRequestOrigin(req)) {
      sendError(res, 403, 'FORBIDDEN_ORIGIN', 'Invalid request origin.');
      return;
    }
    try {
      const body = await parseJsonBody<{
        name?: string;
        description?: string;
        isPrivate?: boolean;
        seedStarterTables?: boolean;
      }>(req);
      const repo = await createUserRepo(session.accessToken, {
        name: String(body?.name || ''),
        description: body?.description,
        isPrivate: Boolean(body?.isPrivate ?? true),
        seedStarterTables: Boolean(body?.seedStarterTables ?? true),
      });
      res.status(201).json({ repo });
    } catch (err) {
      handleErr(res, err, 'Failed to create GitHub repository.');
    }
    return;
  }

  sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Only GET and POST are supported.');
}
