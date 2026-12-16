import { readRepoFile } from '../../_lib/githubDb.ts';
import { applySecurityHeadersAndCors, sendError, type ApiRequest, type ApiResponse } from '../../_lib/http.ts';
import { getGitHubSessionFromReq, getQueryParam } from '../../_lib/oauth.ts';

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  if (!applySecurityHeadersAndCors(req, res)) return;
  if (req.method !== 'GET') {
    sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Only GET is supported.');
    return;
  }

  const session = getGitHubSessionFromReq(req);
  if (!session) {
    sendError(res, 401, 'GITHUB_NOT_CONNECTED', 'Connect your GitHub account first.');
    return;
  }

  try {
    const owner = getQueryParam(req, 'owner') || '';
    const repo = getQueryParam(req, 'repo') || '';
    const branch = getQueryParam(req, 'branch') || 'main';
    const filePath = getQueryParam(req, 'path') || '';
    const encodingParam = getQueryParam(req, 'encoding') === 'base64' ? 'base64' : 'utf8';
    const rawOffset = getQueryParam(req, 'offset');
    const rawLength = getQueryParam(req, 'length');
    const offset = rawOffset !== undefined ? Number(rawOffset) : undefined;
    const length = rawLength !== undefined ? Number(rawLength) : undefined;
    const file = await readRepoFile(session.accessToken, owner, repo, branch, filePath, encodingParam, {
      offset,
      length,
    });
    res.status(200).json(file);
  } catch (err) {
    const status =
      err && typeof err === 'object' && 'status' in err && typeof err.status === 'number'
        ? err.status
        : 400;
    sendError(
      res,
      status >= 400 && status < 500 ? status : 500,
      'GITHUB_API_ERROR',
      err instanceof Error ? err.message : 'Failed to read file from GitHub.',
    );
  }
}
