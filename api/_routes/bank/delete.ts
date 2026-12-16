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

interface DeleteQuestionBody extends BankSourceTarget {
  passphrase?: string;
  githubToken?: string;
  id?: string | number;
  ids?: Array<string | number>;
  bankVersion?: string;
  compression?: BankCompression;
  commitMessage?: string;
  commit?: boolean;
  dryRun?: boolean;
}

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  if (!applySecurityHeadersAndCors(req, res)) return;
  if (req.method !== 'POST' && req.method !== 'DELETE') {
    sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Only POST and DELETE are supported.');
    return;
  }

  let body: DeleteQuestionBody = {};
  try {
    body = await parseJsonBody<DeleteQuestionBody>(req, 512 * 1024);
  } catch {
    body = {};
  }

  const auth = await authenticateBankApiRequest(req, body.passphrase);
  if (!auth.ok) {
    sendError(res, auth.status, auth.error, auth.message);
    return;
  }

  try {
    const queryId = (() => {
      try {
        return new URL(req.url || '/', 'http://localhost').searchParams.get('id') || undefined;
      } catch {
        return undefined;
      }
    })();

    const deleteIds: Array<string | number> = [];
    if (Array.isArray(body.ids)) {
      deleteIds.push(...body.ids);
    }
    if (body.id !== undefined && String(body.id).trim() !== '') {
      deleteIds.push(body.id);
    } else if (queryId) {
      deleteIds.push(queryId);
    }

    if (deleteIds.length === 0) {
      throw new Error('Provide "id" or "ids" to delete.');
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
      mutation: { deleteIds },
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
      'BANK_DELETE_ERROR',
      err instanceof Error ? err.message : 'Unable to delete question(s).',
    );
  }
}
