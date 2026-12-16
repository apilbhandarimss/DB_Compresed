import { sendError, type ApiRequest, type ApiResponse } from '../_lib/http.ts';
import { resolveRouteAction } from '../_lib/routeAction.ts';
import addHandler from '../_routes/bank/add.ts';
import deleteHandler from '../_routes/bank/delete.ts';
import mutateHandler from '../_routes/bank/mutate.ts';
import questionsHandler from '../_routes/bank/questions.ts';
import updateHandler from '../_routes/bank/update.ts';

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  const action = resolveRouteAction(req, 'bank');
  switch (action) {
    case 'questions':
      return questionsHandler(req, res);
    case 'add':
      return addHandler(req, res);
    case 'update':
      return updateHandler(req, res);
    case 'delete':
      return deleteHandler(req, res);
    case 'mutate':
      return mutateHandler(req, res);
    default:
      sendError(res, 404, 'NOT_FOUND', `Unknown bank API action "${action}".`);
  }
}
