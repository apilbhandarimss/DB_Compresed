import {
  authenticateBankApiRequest,
  mutateEncryptVerifyAndOptionallyCommit,
  resolveGitHubWriteToken,
  type BankSourceTarget,
  type QuestionUpdatePatch,
} from '../../_lib/bankApi.ts';
import {
  applySecurityHeadersAndCors,
  parseJsonBody,
  sendError,
  type ApiRequest,
  type ApiResponse,
} from '../../_lib/http.ts';
import type { BankCompression } from '../../../src/shared/types.ts';

interface UpdateQuestionBody extends BankSourceTarget, Partial<QuestionUpdatePatch> {
  passphrase?: string;
  githubToken?: string;
  updates?: QuestionUpdatePatch[];
  bankVersion?: string;
  compression?: BankCompression;
  commitMessage?: string;
  commit?: boolean;
  dryRun?: boolean;
}

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  if (!applySecurityHeadersAndCors(req, res)) return;
  if (req.method !== 'POST' && req.method !== 'PUT' && req.method !== 'PATCH') {
    sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Only POST, PUT, or PATCH is supported.');
    return;
  }

  let body: UpdateQuestionBody;
  try {
    body = await parseJsonBody<UpdateQuestionBody>(req, 2 * 1024 * 1024);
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
    let updates: QuestionUpdatePatch[] = [];
    if (Array.isArray(body.updates) && body.updates.length > 0) {
      updates = body.updates;
    } else if (body.id !== undefined && String(body.id).trim() !== '') {
      updates = [
        {
          id: body.id,
          exam: body.exam,
          subject: body.subject,
          chapter: body.chapter,
          chapter_no: body.chapter_no,
          difficulty: body.difficulty,
          language: body.language,
          question: body.question,
          options: body.options,
          optionUpdates: body.optionUpdates,
          addOption: body.addOption,
          removeOptionIndex: body.removeOptionIndex,
          answer: body.answer,
          solution: body.solution,
        },
      ];
    } else {
      throw new Error('Provide "id" with fields to update, or an "updates" array.');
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
      mutation: { update: updates },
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
      'BANK_UPDATE_ERROR',
      err instanceof Error ? err.message : 'Unable to update question(s).',
    );
  }
}
