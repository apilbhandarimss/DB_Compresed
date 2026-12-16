import { sendError, type ApiRequest, type ApiResponse } from '../_lib/http.ts';
import { resolveRouteAction } from '../_lib/routeAction.ts';
import renewHandler from '../_routes/session/renew.ts';
import validateHandler from '../_routes/session/validate.ts';

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  const action = resolveRouteAction(req, 'session');
  switch (action) {
    case 'validate':
      await validateHandler(req, res);
      return;
    case 'renew':
      await renewHandler(req, res);
      return;
    default:
      sendError(res, 404, 'NOT_FOUND', `Unknown session endpoint: ${action || '/'}`);
  }
}
