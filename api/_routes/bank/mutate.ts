import {
  authenticateBankApiRequest,
  mutateEncryptVerifyAndOptionallyCommit,
  resolveGitHubWriteToken,
  type BankMutationSpec,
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

interface MutateBankBody extends BankSourceTarget, BankMutationSpec {
  passphrase?: string;
  githubToken?: string;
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

  let body: MutateBankBody;
  try {
    body = await parseJsonBody<MutateBankBody>(req, 4 * 1024 * 1024);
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
        add: body.add,
        upsert: Boolean(body.upsert),
        update: body.update,
        deleteIds: body.deleteIds,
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
      'BANK_MUTATE_ERROR',
      err instanceof Error ? err.message : 'Unable to apply bank mutation.',
    );
  }
}
