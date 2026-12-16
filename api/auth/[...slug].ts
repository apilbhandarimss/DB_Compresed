import { sendError, type ApiRequest, type ApiResponse } from '../_lib/http.ts';
import { resolveRouteAction } from '../_lib/routeAction.ts';
import callbackHandler from '../_routes/auth/callback.ts';
import logoutHandler from '../_routes/auth/logout.ts';
import statusHandler from '../_routes/auth/status.ts';
import urlHandler from '../_routes/auth/url.ts';

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  const action = resolveRouteAction(req, 'auth');
  switch (action) {
    case 'url':
      await urlHandler(req, res);
      return;
    case 'callback':
      await callbackHandler(req, res);
      return;
    case 'status':
      await statusHandler(req, res);
      return;
    case 'logout':
      await logoutHandler(req, res);
      return;
    default:
      sendError(res, 404, 'NOT_FOUND', `Unknown auth endpoint: ${action || '/'}`);
  }
}
