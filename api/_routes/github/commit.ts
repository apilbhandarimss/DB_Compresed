import { commitRepoChanges, type RepoChangeInput } from '../../_lib/githubDb.ts';
import {
  applySecurityHeadersAndCors,
  parseJsonBody,
  sendError,
  type ApiRequest,
  type ApiResponse,
} from '../../_lib/http.ts';
import { getGitHubSessionFromReq, isAllowedRequestOrigin } from '../../_lib/oauth.ts';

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

  const session = getGitHubSessionFromReq(req);
  if (!session) {
    sendError(res, 401, 'GITHUB_NOT_CONNECTED', 'Connect your GitHub account first.');
    return;
  }

  try {
    const body = await parseJsonBody<{
      owner?: string;
      repo?: string;
      branch?: string;
      message?: string;
      changes?: RepoChangeInput[];
    }>(req, 12 * 1024 * 1024);

    const result = await commitRepoChanges(session.accessToken, {
      owner: String(body?.owner || ''),
      repo: String(body?.repo || ''),
      branch: String(body?.branch || ''),
      message: String(body?.message || ''),
      changes: Array.isArray(body?.changes) ? body.changes : [],
    });
    res.status(200).json(result);
  } catch (err) {
    const status =
      err && typeof err === 'object' && 'status' in err && typeof err.status === 'number'
        ? err.status
        : 400;
    sendError(
      res,
      status >= 400 && status < 500 ? status : 500,
      'GITHUB_API_ERROR',
      err instanceof Error ? err.message : 'Failed to commit changes to GitHub.',
    );
  }
}
