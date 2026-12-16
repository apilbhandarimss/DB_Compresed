import {
  authenticateBankApiRequest,
  mutateEncryptVerifyAndOptionallyCommit,
  resolveGitHubWriteToken,
  type BankSourceTarget,
} from '../../_lib/bankApi.ts';
import {
  applySecurityHeadersAndCors,
  parseJsonBody,
  sendError,
  type ApiRequest,
  type ApiResponse,
} from '../../_lib/http.ts';
import type { BankCompression } from '../../../src/shared/types.ts';

interface AddQuestionBody extends BankSourceTarget {
  passphrase?: string;
  githubToken?: string;
  question?: Record<string, unknown> | string;
  questions?: Array<Record<string, unknown>>;
  upsert?: boolean;
  bankVersion?: string;
  compression?: BankCompression;
  commitMessage?: string;
  commit?: boolean;
  dryRun?: boolean;
}

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  if (!applySecurityHeadersAndCors(req, res)) return;
  if (req.method !== 'POST') {
    sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Only POST is supported.');
    return;
  }

  let body: AddQuestionBody & Record<string, unknown>;
  try {
    body = await parseJsonBody<AddQuestionBody & Record<string, unknown>>(req, 2 * 1024 * 1024);
  } catch {
    sendError(res, 400, 'INVALID_BODY', 'Request body must be valid JSON.');
    return;
  }

  const auth = await authenticateBankApiRequest(req, body.passphrase);
  if (!auth.ok) {
    sendError(res, auth.status, auth.error, auth.message);
    return;
  }

  try {
    let itemsToAdd: Array<Record<string, unknown>> = [];
    if (Array.isArray(body.questions)) {
      itemsToAdd = body.questions;
    } else if (body.question && typeof body.question === 'object' && !Array.isArray(body.question)) {
      itemsToAdd = [body.question];
    } else if (typeof body.question === 'string') {
      // Direct flat single question object at root body: { id, chapter_no, chapter, question, options }
      itemsToAdd = [body];
    } else {
      throw new Error('Provide "question" (object), "questions" (array), or a flat question JSON object.');
    }

    const result = await mutateEncryptVerifyAndOptionallyCommit({
      req,
      target: {
        sourceUrl: body.sourceUrl,
        owner: body.owner,
        repo: body.repo,
        branch: body.branch,
        encPath: body.encPath,
        manifestPath: body.manifestPath,
      },
      mutation: {
        add: itemsToAdd,
        upsert: Boolean(body.upsert),
      },
      bankVersion: body.bankVersion,
      compression: body.compression,
      commitMessage: body.commitMessage,
      commit: body.commit,
      dryRun: body.dryRun,
      githubToken: resolveGitHubWriteToken(req, body.githubToken),
    });

    res.status(200).json(result);
  } catch (err) {
    sendError(
      res,
      400,
      'BANK_ADD_ERROR',
      err instanceof Error ? err.message : 'Unable to add question(s).',
    );
  }
}
