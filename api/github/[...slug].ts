import { sendError, type ApiRequest, type ApiResponse } from '../_lib/http.ts';
import { resolveRouteAction } from '../_lib/routeAction.ts';
import blobChunkHandler from '../_routes/github/blob-chunk.ts';
import branchHandler from '../_routes/github/branch.ts';
import commitHandler from '../_routes/github/commit.ts';
import fileHandler from '../_routes/github/file.ts';
import reposHandler from '../_routes/github/repos.ts';
import treeHandler from '../_routes/github/tree.ts';

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  const action = resolveRouteAction(req, 'github');
  switch (action) {
    case 'repos':
      await reposHandler(req, res);
      return;
    case 'tree':
      await treeHandler(req, res);
      return;
    case 'file':
      await fileHandler(req, res);
      return;
    case 'branch':
      await branchHandler(req, res);
      return;
    case 'blob-chunk':
      await blobChunkHandler(req, res);
      return;
    case 'commit':
      await commitHandler(req, res);
      return;
    default:
      sendError(res, 404, 'NOT_FOUND', `Unknown github endpoint: ${action || '/'}`);
  }
}
