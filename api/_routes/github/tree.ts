import { getRepoOverview } from '../../_lib/githubDb.ts';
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
    const branch = getQueryParam(req, 'branch');
    const overview = await getRepoOverview(session.accessToken, owner, repo, branch);
    res.status(200).json(overview);
  } catch (err) {
    const status =
      err && typeof err === 'object' && 'status' in err && typeof err.status === 'number'
        ? err.status
        : 400;
    sendError(
      res,
      status >= 400 && status < 500 ? status : 500,
      'GITHUB_API_ERROR',
      err instanceof Error ? err.message : 'Failed to load repository tree.',
    );
  }
}
