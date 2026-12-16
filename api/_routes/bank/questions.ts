import {
  authenticateBankApiRequest,
  loadAndDecryptTargetBank,
  queryBankQuestions,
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

interface QuestionsQueryBody extends BankSourceTarget {
  passphrase?: string;
  githubToken?: string;
  id?: string;
  q?: string;
  search?: string;
  exam?: string;
  subject?: string;
  chapter?: string;
  difficulty?: string;
  language?: string;
  page?: number;
  pageSize?: number;
}

function getQueryParam(req: ApiRequest, key: string): string | undefined {
  const fromQuery = req.query?.[key];
  if (typeof fromQuery === 'string') return fromQuery;
  if (Array.isArray(fromQuery) && fromQuery[0]) return fromQuery[0];
  try {
    const u = new URL(req.url || '/', 'http://localhost');
    const val = u.searchParams.get(key);
    return val ?? undefined;
  } catch {
    return undefined;
  }
}

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  if (!applySecurityHeadersAndCors(req, res)) return;

  if (req.method !== 'GET' && req.method !== 'POST') {
    sendError(res, 405, 'METHOD_NOT_ALLOWED', 'Only GET and POST are supported.');
    return;
  }

  let body: QuestionsQueryBody = {};
  if (req.method === 'POST') {
    try {
      body = await parseJsonBody<QuestionsQueryBody>(req, 256 * 1024);
    } catch {
      sendError(res, 400, 'INVALID_BODY', 'Request body must be valid JSON.');
      return;
    }
  }

  const auth = await authenticateBankApiRequest(req, body.passphrase);
  if (!auth.ok) {
    sendError(res, auth.status, auth.error, auth.message);
    return;
  }

  try {
    const target: BankSourceTarget = {
      sourceUrl: body.sourceUrl || getQueryParam(req, 'sourceUrl'),
      owner: body.owner || getQueryParam(req, 'owner'),
      repo: body.repo || getQueryParam(req, 'repo'),
      branch: body.branch || getQueryParam(req, 'branch'),
      encPath: body.encPath || getQueryParam(req, 'encPath'),
      manifestPath: body.manifestPath || getQueryParam(req, 'manifestPath'),
    };

    const githubToken = resolveGitHubWriteToken(req, body.githubToken);
    const { manifest, questions } = await loadAndDecryptTargetBank({ target, githubToken });

    const pageRaw = body.page ?? Number(getQueryParam(req, 'page') || 1);
    const pageSizeRaw = body.pageSize ?? Number(getQueryParam(req, 'pageSize') || 20);

    const result = queryBankQuestions(questions, {
      id: body.id ?? getQueryParam(req, 'id'),
      search: body.search ?? body.q ?? getQueryParam(req, 'search') ?? getQueryParam(req, 'q'),
      exam: body.exam ?? getQueryParam(req, 'exam'),
      subject: body.subject ?? getQueryParam(req, 'subject'),
      chapter: body.chapter ?? getQueryParam(req, 'chapter'),
      difficulty: body.difficulty ?? getQueryParam(req, 'difficulty'),
      language: body.language ?? getQueryParam(req, 'language'),
      page: Number.isFinite(pageRaw) ? pageRaw : 1,
      pageSize: Number.isFinite(pageSizeRaw) ? pageSizeRaw : 20,
    });

    res.status(200).json({
      ok: true,
      bankVersion: manifest.bankVersion,
      totalBankQuestions: questions.length,
      ...result,
    });
  } catch (err) {
    sendError(
      res,
      400,
      'BANK_QUERY_ERROR',
      err instanceof Error ? err.message : 'Unable to query encrypted question bank.',
    );
  }
}
