import crypto from 'node:crypto';

const GITHUB_API_BASE = 'https://api.github.com';

const OWNER_REPO_REGEX = /^[a-zA-Z0-9._-]{1,100}$/;
const BRANCH_REGEX = /^[a-zA-Z0-9._/-]{1,120}$/;
const GIT_SHA_REGEX = /^[a-fA-F0-9]{40}$/;
const MAX_CHUNK_BASE64_CHARS = 2_800_000;
const MAX_CHUNKS_PER_FILE = 60;
const CHUNK_CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_CACHED_CHUNKS = 32;

const globalChunkStore = globalThis as typeof globalThis & {
  __vaultBankBlobCache?: Map<string, { buf: Buffer; expiresAt: number }>;
};
const transientBlobCache = (globalChunkStore.__vaultBankBlobCache ??= new Map());

function hashTokenScope(accessToken: string): string {
  return crypto.createHash('sha256').update(accessToken, 'utf8').digest('hex').slice(0, 24);
}

function setCachedBlobBuffer(cacheKey: string, buf: Buffer): void {
  const now = Date.now();
  for (const [k, v] of transientBlobCache.entries()) {
    if (v.expiresAt <= now) transientBlobCache.delete(k);
  }
  while (transientBlobCache.size >= MAX_CACHED_CHUNKS) {
    const oldest = transientBlobCache.keys().next().value;
    if (!oldest) break;
    transientBlobCache.delete(oldest);
  }
  transientBlobCache.set(cacheKey, { buf, expiresAt: now + CHUNK_CACHE_TTL_MS });
}

function getCachedBlobBuffer(cacheKey: string): Buffer | null {
  const entry = transientBlobCache.get(cacheKey);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    transientBlobCache.delete(cacheKey);
    return null;
  }
  return entry.buf;
}

export interface RepoSummary {
  id: number;
  name: string;
  fullName: string;
  owner: string;
  private: boolean;
  defaultBranch: string;
  description: string | null;
  htmlUrl: string;
  updatedAt: string;
}

export interface RepoTreeItem {
  path: string;
  sha: string;
  size: number;
  type: 'blob' | 'tree';
  format: 'json' | 'csv' | 'sql' | 'enc' | 'other';
}

export interface RepoCommitSummary {
  sha: string;
  shortSha: string;
  message: string;
  authorName: string;
  date: string;
  htmlUrl: string;
}

export interface RepoOverview {
  owner: string;
  repo: string;
  branch: string;
  branches: string[];
  files: RepoTreeItem[];
  commits: RepoCommitSummary[];
  emptyRepo: boolean;
}

export interface RepoChangeInput {
  path: string;
  action: 'upsert' | 'delete';
  content?: string;
  encoding?: 'utf8' | 'base64';
  chunkBlobShas?: string[];
}

export function assertValidOwnerRepo(owner: string, repo: string): void {
  if (!OWNER_REPO_REGEX.test(owner) || owner === '.' || owner === '..') {
    throw new Error('Invalid repository owner.');
  }
  if (!OWNER_REPO_REGEX.test(repo) || repo === '.' || repo === '..') {
    throw new Error('Invalid repository name.');
  }
}

export function assertValidBranch(branch: string): void {
  if (
    !BRANCH_REGEX.test(branch) ||
    branch.startsWith('/') ||
    branch.endsWith('/') ||
    branch.includes('..')
  ) {
    throw new Error('Invalid branch name.');
  }
}

export function sanitizeRepoPath(rawPath: string): string {
  const cleaned = rawPath.trim().replace(/^\/+/, '');
  if (!cleaned || cleaned.length > 512 || cleaned.includes('\0')) {
    throw new Error('Invalid file path.');
  }
  const segments = cleaned.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') {
      throw new Error('Path traversal is not allowed.');
    }
  }
  return cleaned;
}

function detectFormat(filePath: string): RepoTreeItem['format'] {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.json')) return 'json';
  if (lower.endsWith('.csv')) return 'csv';
  if (lower.endsWith('.sql')) return 'sql';
  if (lower.endsWith('.enc')) return 'enc';
  return 'other';
}

function encodeRepoPath(filePath: string): string {
  return filePath.split('/').map(encodeURIComponent).join('/');
}

async function githubFetch<T>(
  accessToken: string,
  path: string,
  init: RequestInit = {},
): Promise<{ status: number; data: T }> {
  const resp = await fetch(`${GITHUB_API_BASE}${path}`, {
    ...init,
    cache: 'no-store',
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${accessToken}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'VaultBank-GitDB/1.0',
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init.headers || {}),
    },
  });

  const text = await resp.text();
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = { message: text };
  }

  if (!resp.ok) {
    const errMsg =
      parsed && typeof parsed === 'object' && 'message' in parsed
        ? String((parsed as { message: unknown }).message)
        : `GitHub API error (${resp.status})`;
    const error = new Error(errMsg) as Error & { status?: number };
    error.status = resp.status;
    throw error;
  }

  return { status: resp.status, data: parsed as T };
}

export async function listUserRepos(accessToken: string): Promise<RepoSummary[]> {
  const { data } = await githubFetch<
    Array<{
      id: number;
      name: string;
      full_name: string;
      owner: { login: string };
      private: boolean;
      default_branch: string;
      description: string | null;
      html_url: string;
      updated_at: string;
    }>
  >(
    accessToken,
    '/user/repos?sort=updated&per_page=100&affiliation=owner,collaborator,organization_member',
  );

  return data.map((r) => ({
    id: r.id,
    name: r.name,
    fullName: r.full_name,
    owner: r.owner.login,
    private: r.private,
    defaultBranch: r.default_branch || 'main',
    description: r.description,
    htmlUrl: r.html_url,
    updatedAt: r.updated_at,
  }));
}

export async function createUserRepo(
  accessToken: string,
  params: {
    name: string;
    description?: string;
    isPrivate: boolean;
    seedStarterTables?: boolean;
  },
): Promise<RepoSummary> {
  const repoName = params.name.trim();
  if (!OWNER_REPO_REGEX.test(repoName)) {
    throw new Error('Repository name must contain only letters, numbers, ., _, or -.');
  }

  const { data } = await githubFetch<{
    id: number;
    name: string;
    full_name: string;
    owner: { login: string };
    private: boolean;
    default_branch: string;
    description: string | null;
    html_url: string;
    updated_at: string;
  }>(accessToken, '/user/repos', {
    method: 'POST',
    body: JSON.stringify({
      name: repoName,
      description: params.description?.trim() || 'Git-backed JSON, CSV & SQL database',
      private: params.isPrivate,
      auto_init: true,
    }),
  });

  const summary: RepoSummary = {
    id: data.id,
    name: data.name,
    fullName: data.full_name,
    owner: data.owner.login,
    private: data.private,
    defaultBranch: data.default_branch || 'main',
    description: data.description,
    htmlUrl: data.html_url,
    updatedAt: data.updated_at,
  };

  if (params.seedStarterTables) {
    const starterUsers = JSON.stringify(
      [
        { id: 1, name: 'Ada Lovelace', role: 'admin', active: true, credits: 120 },
        { id: 2, name: 'Grace Hopper', role: 'editor', active: true, credits: 95 },
        { id: 3, name: 'Alan Turing', role: 'analyst', active: false, credits: 60 },
      ],
      null,
      2,
    );
    const starterOrders = [
      'order_id,customer,amount,status,created_at',
      '101,Ada Lovelace,240.50,paid,2026-12-01',
      '102,Grace Hopper,89.00,paid,2026-12-04',
      '103,Alan Turing,150.00,pending,2026-12-10',
    ].join('\n');

    await commitRepoChanges(accessToken, {
      owner: summary.owner,
      repo: summary.name,
      branch: summary.defaultBranch,
      message: 'db: initialize starter JSON & CSV tables',
      changes: [
        { path: 'tables/users.json', action: 'upsert', content: starterUsers },
        { path: 'tables/orders.csv', action: 'upsert', content: starterOrders },
      ],
    });
  }

  return summary;
}

export async function getRepoOverview(
  accessToken: string,
  owner: string,
  repo: string,
  requestedBranch?: string,
): Promise<RepoOverview> {
  assertValidOwnerRepo(owner, repo);

  const { data: repoInfo } = await githubFetch<{ default_branch: string }>(
    accessToken,
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
  );

  const { data: branchList } = await githubFetch<Array<{ name: string }>>(
    accessToken,
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/branches?per_page=100`,
  );

  const branches = branchList.map((b) => b.name);
  if (branches.length === 0) {
    return {
      owner,
      repo,
      branch: repoInfo.default_branch || 'main',
      branches: [],
      files: [],
      commits: [],
      emptyRepo: true,
    };
  }

  const branch =
    requestedBranch && branches.includes(requestedBranch)
      ? requestedBranch
      : repoInfo.default_branch && branches.includes(repoInfo.default_branch)
        ? repoInfo.default_branch
        : branches[0];

  assertValidBranch(branch);

  const [treeResp, commitsResp] = await Promise.all([
    githubFetch<{
      tree: Array<{ path: string; sha: string; size?: number; type: string }>;
    }>(
      accessToken,
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(branch)}?recursive=1`,
    ),
    githubFetch<
      Array<{
        sha: string;
        html_url: string;
        commit: {
          message: string;
          author: { name: string; date: string };
        };
      }>
    >(
      accessToken,
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits?sha=${encodeURIComponent(branch)}&per_page=20`,
    ),
  ]);

  const files: RepoTreeItem[] = treeResp.data.tree
    .filter((item) => item.type === 'blob')
    .map((item) => ({
      path: item.path,
      sha: item.sha,
      size: item.size ?? 0,
      type: 'blob' as const,
      format: detectFormat(item.path),
    }))
    .sort((a, b) => a.path.localeCompare(b.path));

  const commits: RepoCommitSummary[] = commitsResp.data.map((c) => ({
    sha: c.sha,
    shortSha: c.sha.slice(0, 7),
    message: c.commit.message,
    authorName: c.commit.author?.name || 'GitHub User',
    date: c.commit.author?.date || '',
    htmlUrl: c.html_url,
  }));

  return {
    owner,
    repo,
    branch,
    branches,
    files,
    commits,
    emptyRepo: false,
  };
}

export async function readRepoFile(
  accessToken: string,
  owner: string,
  repo: string,
  branch: string,
  rawPath: string,
  encoding: 'utf8' | 'base64' = 'utf8',
  range?: { offset?: number; length?: number },
): Promise<{
  path: string;
  sha: string;
  size: number;
  content: string;
  encoding: 'utf8' | 'base64';
  offset?: number;
  length?: number;
  totalBytes?: number;
}> {
  assertValidOwnerRepo(owner, repo);
  assertValidBranch(branch);
  const filePath = sanitizeRepoPath(rawPath);

  const { data } = await githubFetch<{
    type: string;
    sha: string;
    size: number;
    content?: string;
    encoding?: string;
  }>(
    accessToken,
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodeRepoPath(filePath)}?ref=${encodeURIComponent(branch)}`,
  );

  if (data.type !== 'file') {
    throw new Error('Selected path is not a file.');
  }

  const hasRange =
    range !== undefined &&
    typeof range.offset === 'number' &&
    Number.isFinite(range.offset) &&
    range.offset >= 0 &&
    typeof range.length === 'number' &&
    Number.isFinite(range.length) &&
    range.length > 0;

  const tokenScope = hashTokenScope(accessToken);
  const blobCacheKey = `${tokenScope}:${owner}/${repo}:blob:${data.sha}`;

  let fileBuf: Buffer | null = hasRange ? getCachedBlobBuffer(blobCacheKey) : null;
  if (!fileBuf) {
    if (data.content && data.encoding === 'base64') {
      const cleanB64 = data.content.replace(/\n/g, '');
      fileBuf = Buffer.from(cleanB64, 'base64');
    } else {
      const blobResp = await githubFetch<{ content: string; encoding: string; size: number }>(
        accessToken,
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/blobs/${encodeURIComponent(data.sha)}`,
      );
      if (blobResp.data.encoding === 'base64') {
        fileBuf = Buffer.from(blobResp.data.content.replace(/\n/g, ''), 'base64');
      } else {
        fileBuf = Buffer.from(blobResp.data.content, 'utf8');
      }
    }
    if (hasRange && fileBuf.byteLength <= 45 * 1024 * 1024) {
      setCachedBlobBuffer(blobCacheKey, fileBuf);
    }
  }

  if (hasRange) {
    const start = Math.max(0, Math.floor(range!.offset!));
    const maxSlice = Math.min(2_100_000, Math.max(1, Math.floor(range!.length!)));
    const end = Math.min(fileBuf.byteLength, start + maxSlice);
    const slice = fileBuf.subarray(start, end);
    return {
      path: filePath,
      sha: data.sha,
      size: fileBuf.byteLength,
      content: slice.toString('base64'),
      encoding: 'base64',
      offset: start,
      length: slice.byteLength,
      totalBytes: fileBuf.byteLength,
    };
  }

  const content =
    encoding === 'base64' ? fileBuf.toString('base64') : fileBuf.toString('utf8');
  return { path: filePath, sha: data.sha, size: fileBuf.byteLength, content, encoding };
}

export async function uploadRepoBlobChunk(
  accessToken: string,
  params: {
    owner: string;
    repo: string;
    chunkBase64: string;
  },
): Promise<{ chunkBlobSha: string; bytes: number }> {
  const { owner, repo, chunkBase64 } = params;
  assertValidOwnerRepo(owner, repo);

  const cleanB64 = chunkBase64.replace(/\s+/g, '');
  if (!cleanB64) {
    throw new Error('Chunk payload is empty.');
  }
  if (cleanB64.length > MAX_CHUNK_BASE64_CHARS) {
    throw new Error('Chunk exceeds maximum 2.8 MB base64 transfer cap.');
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(cleanB64) || cleanB64.length % 4 !== 0) {
    throw new Error('Invalid base64 chunk encoding.');
  }

  const buf = Buffer.from(cleanB64, 'base64');
  const { data: blob } = await githubFetch<{ sha: string }>(
    accessToken,
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/blobs`,
    {
      method: 'POST',
      body: JSON.stringify({
        content: cleanB64,
        encoding: 'base64',
      }),
    },
  );

  const tokenScope = hashTokenScope(accessToken);
  setCachedBlobBuffer(`${tokenScope}:${owner}/${repo}:chunk:${blob.sha}`, buf);
  return { chunkBlobSha: blob.sha, bytes: buf.byteLength };
}

async function assembleChunkedBlobBase64(
  accessToken: string,
  owner: string,
  repo: string,
  chunkBlobShas: string[],
): Promise<string> {
  if (chunkBlobShas.length === 0 || chunkBlobShas.length > MAX_CHUNKS_PER_FILE) {
    throw new Error(`Invalid chunk count (must be 1..${MAX_CHUNKS_PER_FILE}).`);
  }
  for (const sha of chunkBlobShas) {
    if (!GIT_SHA_REGEX.test(sha)) {
      throw new Error('Invalid chunk blob SHA.');
    }
  }

  const tokenScope = hashTokenScope(accessToken);
  const chunkBuffers = await Promise.all(
    chunkBlobShas.map(async (sha) => {
      const cached = getCachedBlobBuffer(`${tokenScope}:${owner}/${repo}:chunk:${sha}`);
      if (cached) return cached;

      const { data: blobResp } = await githubFetch<{ content: string; encoding: string }>(
        accessToken,
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/blobs/${encodeURIComponent(sha)}`,
      );
      if (blobResp.encoding === 'base64') {
        return Buffer.from(blobResp.content.replace(/\s+/g, ''), 'base64');
      }
      return Buffer.from(blobResp.content, 'utf8');
    }),
  );

  return Buffer.concat(chunkBuffers).toString('base64');
}

export async function createBranch(
  accessToken: string,
  owner: string,
  repo: string,
  fromBranch: string,
  newBranch: string,
): Promise<{ branch: string; sha: string }> {
  assertValidOwnerRepo(owner, repo);
  assertValidBranch(fromBranch);
  assertValidBranch(newBranch);

  const { data: refData } = await githubFetch<{ object: { sha: string } }>(
    accessToken,
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/ref/heads/${encodeURIComponent(fromBranch)}`,
  );

  await githubFetch(
    accessToken,
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/refs`,
    {
      method: 'POST',
      body: JSON.stringify({
        ref: `refs/heads/${newBranch}`,
        sha: refData.object.sha,
      }),
    },
  );

  return { branch: newBranch, sha: refData.object.sha };
}

export async function commitRepoChanges(
  accessToken: string,
  params: {
    owner: string;
    repo: string;
    branch: string;
    message: string;
    changes: RepoChangeInput[];
  },
): Promise<{
  commitSha: string;
  commitUrl: string;
  message: string;
  filesCommitted: number;
}> {
  const { owner, repo, branch, message, changes } = params;
  assertValidOwnerRepo(owner, repo);
  assertValidBranch(branch);

  if (!message.trim()) {
    throw new Error('Commit message is required.');
  }
  if (!Array.isArray(changes) || changes.length === 0) {
    throw new Error('At least one file change is required to commit.');
  }
  if (changes.length > 50) {
    throw new Error('Maximum 50 file changes per atomic commit.');
  }

  const sanitizedChanges = changes.map((c) => ({
    path: sanitizeRepoPath(c.path),
    action: c.action,
    content: typeof c.content === 'string' ? c.content : '',
    encoding: (c.encoding === 'base64' ? 'base64' : 'utf8') as 'utf8' | 'base64',
    chunkBlobShas: Array.isArray(c.chunkBlobShas)
      ? c.chunkBlobShas.map((s) => String(s).trim()).filter(Boolean)
      : undefined,
  }));

  async function resolveChangeBase64Body(change: (typeof sanitizedChanges)[number]): Promise<string> {
    if (change.chunkBlobShas && change.chunkBlobShas.length > 0) {
      return assembleChunkedBlobBase64(accessToken, owner, repo, change.chunkBlobShas);
    }
    return change.encoding === 'base64'
      ? change.content.replace(/\s+/g, '')
      : Buffer.from(change.content, 'utf8').toString('base64');
  }

  let headSha: string | null = null;
  try {
    const refResp = await githubFetch<{ object: { sha: string } }>(
      accessToken,
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/ref/heads/${encodeURIComponent(branch)}`,
    );
    headSha = refResp.data.object.sha;
  } catch (err) {
    const status = (err as Error & { status?: number }).status;
    if (status !== 404 && status !== 409) {
      throw err;
    }
  }

  let remainingChanges = sanitizedChanges;
  if (!headSha) {
    const firstUpsert =
      sanitizedChanges.find((c) => c.action === 'upsert' && (!c.chunkBlobShas || c.chunkBlobShas.length === 0)) ||
      sanitizedChanges.find((c) => c.action === 'upsert');
    if (!firstUpsert) {
      throw new Error('Cannot delete files from an empty repository.');
    }
    const base64Body = await resolveChangeBase64Body(firstUpsert);
    const initResp = await githubFetch<{ commit: { sha: string; html_url: string } }>(
      accessToken,
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodeRepoPath(firstUpsert.path)}`,
      {
        method: 'PUT',
        body: JSON.stringify({
          message: sanitizedChanges.length === 1 ? message.trim() : `init: ${firstUpsert.path}`,
          content: base64Body,
          branch,
        }),
      },
    );
    if (sanitizedChanges.length === 1) {
      return {
        commitSha: initResp.data.commit.sha,
        commitUrl: initResp.data.commit.html_url,
        message: message.trim(),
        filesCommitted: 1,
      };
    }
    headSha = initResp.data.commit.sha;
    remainingChanges = sanitizedChanges.filter((c) => c !== firstUpsert);
  }

  const { data: headCommit } = await githubFetch<{ tree: { sha: string } }>(
    accessToken,
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/commits/${encodeURIComponent(headSha)}`,
  );

  const treeEntries = await Promise.all(
    remainingChanges.map(async (change) => {
      if (change.action === 'delete') {
        return {
          path: change.path,
          mode: '100644' as const,
          type: 'blob' as const,
          sha: null,
        };
      }
      const base64Body = await resolveChangeBase64Body(change);
      const { data: blob } = await githubFetch<{ sha: string }>(
        accessToken,
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/blobs`,
        {
          method: 'POST',
          body: JSON.stringify({
            content: base64Body,
            encoding: 'base64',
          }),
        },
      );
      return {
        path: change.path,
        mode: '100644' as const,
        type: 'blob' as const,
        sha: blob.sha,
      };
    }),
  );

  const { data: newTree } = await githubFetch<{ sha: string }>(
    accessToken,
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees`,
    {
      method: 'POST',
      body: JSON.stringify({
        base_tree: headCommit.tree.sha,
        tree: treeEntries,
      }),
    },
  );

  const { data: newCommit } = await githubFetch<{ sha: string; html_url: string }>(
    accessToken,
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/commits`,
    {
      method: 'POST',
      body: JSON.stringify({
        message: message.trim(),
        tree: newTree.sha,
        parents: [headSha],
      }),
    },
  );

  await githubFetch(
    accessToken,
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/refs/heads/${encodeURIComponent(branch)}`,
    {
      method: 'PATCH',
      body: JSON.stringify({
        sha: newCommit.sha,
        force: false,
      }),
    },
  );

  return {
    commitSha: newCommit.sha,
    commitUrl: newCommit.html_url,
    message: message.trim(),
    filesCommitted: sanitizedChanges.length,
  };
}
