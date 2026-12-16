export interface GitHubUser {
  login: string;
  name: string | null;
  avatarUrl: string | null;
  htmlUrl: string;
}

export interface AuthStatus {
  connected: boolean;
  oauthConfigured: boolean;
  callbackUrl: string;
  user: GitHubUser | null;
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

export interface SandboxDatabaseState {
  owner: string;
  repo: string;
  branch: string;
  branches: string[];
  files: Record<string, string>;
  commits: RepoCommitSummary[];
}

export function createInitialSandboxState(): SandboxDatabaseState {
  const usersJson =
    JSON.stringify(
      [
        { id: 1, name: 'Ada Lovelace', role: 'admin', active: true, credits: 120 },
        { id: 2, name: 'Grace Hopper', role: 'editor', active: true, credits: 95 },
        { id: 3, name: 'Alan Turing', role: 'analyst', active: false, credits: 60 },
        { id: 4, name: 'Margaret Hamilton', role: 'architect', active: true, credits: 180 },
      ],
      null,
      2,
    ) + '\n';

  const ordersCsv =
    [
      'order_id,customer,amount,status,created_at',
      '101,Ada Lovelace,240.50,paid,2026-12-01',
      '102,Grace Hopper,89.00,paid,2026-12-04',
      '103,Alan Turing,150.00,pending,2026-12-10',
      '104,Margaret Hamilton,420.00,paid,2026-12-14',
    ].join('\n') + '\n';

  const sampleSql = [
    '-- Query JSON and CSV tables in your Git repository',
    'SHOW TABLES;',
    'SELECT name, role, credits FROM users WHERE active = true ORDER BY credits DESC;',
    'SELECT status, COUNT(*) AS total_orders, SUM(amount) AS revenue FROM orders GROUP BY status;',
  ].join('\n');

  return {
    owner: 'local-sandbox',
    repo: 'gitdb-demo',
    branch: 'main',
    branches: ['main'],
    files: {
      'tables/users.json': usersJson,
      'tables/orders.csv': ordersCsv,
      'queries/starter.sql': sampleSql,
    },
    commits: [
      {
        sha: 'a4f9c21b80e1d43298a11234567890abcdef1234',
        shortSha: 'a4f9c21',
        message: 'db: initialize starter JSON, CSV & SQL database',
        authorName: 'Local Sandbox',
        date: new Date().toISOString(),
        htmlUrl: '#sandbox',
      },
    ],
  };
}

const BLOB_CHUNK_BASE64_CHARS = 2_400_000; // 1.8 MB raw binary (divisible by 3 bytes & 4 base64 chars)
const READ_SLICE_BYTES = 1_800_000;
const SINGLE_COMMIT_CHAR_CAP = 2_400_000;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/\s+/g, '');
  const bin = atob(clean);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function toCleanBase64(content: string, encoding: 'utf8' | 'base64' = 'utf8'): string {
  if (encoding === 'base64') {
    return content.replace(/\s+/g, '');
  }
  return bytesToBase64(new TextEncoder().encode(content));
}

async function parseApiJson<T>(resp: Response, fallbackError: string): Promise<T> {
  const raw = await resp.text();
  const contentType = resp.headers.get('content-type') || '';
  if (!raw.trim()) {
    if (!resp.ok) {
      throw new Error(`${fallbackError} (HTTP ${resp.status})`);
    }
    return {} as T;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    if (contentType.includes('text/html') || raw.trimStart().startsWith('<')) {
      throw new Error(
        `API route returned HTML instead of JSON (HTTP ${resp.status}). Ensure /api serverless routes are deployed and not rewritten to index.html.`,
      );
    }
    throw new Error(`${fallbackError} (HTTP ${resp.status}): ${raw.slice(0, 140)}`);
  }
}

export const githubClient = {
  async getAuthStatus(): Promise<AuthStatus> {
    const resp = await fetch('/api/auth/status', {
      credentials: 'include',
      cache: 'no-store',
    });
    const data = await parseApiJson<AuthStatus & { message?: string }>(
      resp,
      'Unable to check GitHub connection status',
    );
    if (!resp.ok) throw new Error(data.message || 'Unable to check GitHub connection status.');
    return data;
  },

  async getAuthUrl(): Promise<{ url: string }> {
    const resp = await fetch('/api/auth/url', {
      credentials: 'include',
      cache: 'no-store',
    });
    const data = await parseApiJson<{ url?: string; message?: string }>(
      resp,
      'Unable to start GitHub OAuth flow',
    );
    if (!resp.ok || !data.url) {
      throw new Error(data.message || 'Unable to start GitHub OAuth flow.');
    }
    return { url: data.url };
  },

  async logout(): Promise<void> {
    const resp = await fetch('/api/auth/logout', {
      method: 'POST',
      credentials: 'include',
    });
    if (!resp.ok) throw new Error('Logout failed.');
  },

  async listRepos(): Promise<RepoSummary[]> {
    const resp = await fetch('/api/github/repos', {
      credentials: 'include',
      cache: 'no-store',
    });
    const data = await parseApiJson<{ repos?: RepoSummary[]; message?: string }>(
      resp,
      'Failed to load repositories',
    );
    if (!resp.ok) throw new Error(data.message || 'Failed to load repositories.');
    return data.repos || [];
  },

  async createRepo(params: {
    name: string;
    description?: string;
    isPrivate: boolean;
    seedStarterTables: boolean;
  }): Promise<RepoSummary> {
    const resp = await fetch('/api/github/repos', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    const data = await parseApiJson<{ repo?: RepoSummary; message?: string }>(
      resp,
      'Failed to create repository',
    );
    if (!resp.ok || !data.repo) {
      throw new Error(data.message || 'Failed to create repository.');
    }
    return data.repo;
  },

  async getRepoTree(owner: string, repo: string, branch?: string): Promise<RepoOverview> {
    const qs = new URLSearchParams({ owner, repo });
    if (branch) qs.set('branch', branch);
    const resp = await fetch(`/api/github/tree?${qs.toString()}`, {
      credentials: 'include',
      cache: 'no-store',
    });
    const data = await parseApiJson<RepoOverview & { message?: string }>(
      resp,
      'Failed to load repository files',
    );
    if (!resp.ok) throw new Error(data.message || 'Failed to load repository files.');
    return data;
  },

  async readFile(
    owner: string,
    repo: string,
    branch: string,
    path: string,
    encoding: 'utf8' | 'base64' = 'utf8',
    knownSizeBytes?: number,
  ): Promise<{ path: string; sha: string; size: number; content: string; encoding?: 'utf8' | 'base64' }> {
    const readChunkedFile = async () => {
      let offset = 0;
      let totalBytes = Infinity;
      let lastSha = '';
      const chunks: Uint8Array[] = [];

      while (offset < totalBytes) {
        const qs = new URLSearchParams({
          owner,
          repo,
          branch,
          path,
          encoding: 'base64',
          offset: String(offset),
          length: String(READ_SLICE_BYTES),
        });
        const resp = await fetch(`/api/github/file?${qs.toString()}`, {
          credentials: 'include',
          cache: 'no-store',
        });
        const data = await parseApiJson<{
          path: string;
          sha: string;
          size: number;
          content: string;
          encoding?: 'utf8' | 'base64';
          length?: number;
          totalBytes?: number;
          message?: string;
        }>(resp, `Failed to read ${path}`);
        if (!resp.ok) throw new Error(data.message || `Failed to read ${path}.`);

        lastSha = data.sha;
        totalBytes = data.totalBytes ?? data.size;
        const sliceBytes = base64ToBytes(data.content);
        chunks.push(sliceBytes);
        const step = data.length ?? sliceBytes.byteLength;
        if (step <= 0) break;
        offset += step;
      }

      const full = new Uint8Array(chunks.reduce((sum, c) => sum + c.byteLength, 0));
      let pos = 0;
      for (const c of chunks) {
        full.set(c, pos);
        pos += c.byteLength;
      }

      const content =
        encoding === 'base64' ? bytesToBase64(full) : new TextDecoder().decode(full);
      return {
        path,
        sha: lastSha,
        size: full.byteLength,
        content,
        encoding,
      };
    };

    if (knownSizeBytes && knownSizeBytes > 2_500_000) {
      return readChunkedFile();
    }

    const qs = new URLSearchParams({ owner, repo, branch, path });
    if (encoding === 'base64') qs.set('encoding', 'base64');
    const resp = await fetch(`/api/github/file?${qs.toString()}`, {
      credentials: 'include',
      cache: 'no-store',
    });
    if (resp.status === 413 || resp.status === 500) {
      // Retry via ranged chunk reads in case an unlisted large file exceeded serverless response cap
      try {
        return await readChunkedFile();
      } catch {
        // Fall through to surface the primary API error if ranged read also fails
      }
    }
    const data = await parseApiJson<{
      path: string;
      sha: string;
      size: number;
      content: string;
      encoding?: 'utf8' | 'base64';
      message?: string;
    }>(resp, `Failed to read ${path}`);
    if (!resp.ok) throw new Error(data.message || `Failed to read ${path}.`);
    return data;
  },

  async createBranch(
    owner: string,
    repo: string,
    fromBranch: string,
    newBranch: string,
  ): Promise<{ branch: string; sha: string }> {
    const resp = await fetch('/api/github/branch', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ owner, repo, fromBranch, newBranch }),
    });
    const data = await parseApiJson<{ branch: string; sha: string; message?: string }>(
      resp,
      'Failed to create branch',
    );
    if (!resp.ok) throw new Error(data.message || 'Failed to create branch.');
    return data;
  },

  async commitChanges(params: {
    owner: string;
    repo: string;
    branch: string;
    message: string;
    changes: RepoChangeInput[];
    onProgress?: (status: string) => void;
  }): Promise<{ commitSha: string; commitUrl: string; message: string; filesCommitted: number }> {
    const { owner, repo, branch, message, changes, onProgress } = params;

    const totalContentChars = changes.reduce(
      (sum, c) => sum + (c.action === 'upsert' && c.content ? c.content.length : 0),
      0,
    );

    let preparedChanges: RepoChangeInput[] = changes;
    if (totalContentChars > SINGLE_COMMIT_CHAR_CAP) {
      preparedChanges = [];
      for (const change of changes) {
        if (
          change.action === 'upsert' &&
          change.content &&
          change.content.length > 1_800_000
        ) {
          const fullB64 = toCleanBase64(change.content, change.encoding || 'utf8');
          const totalChunks = Math.ceil(fullB64.length / BLOB_CHUNK_BASE64_CHARS);
          const chunkBlobShas: string[] = [];

          for (let i = 0; i < totalChunks; i++) {
            const chunkBase64 = fullB64.slice(
              i * BLOB_CHUNK_BASE64_CHARS,
              (i + 1) * BLOB_CHUNK_BASE64_CHARS,
            );
            onProgress?.(
              `Uploading ${change.path} chunk ${i + 1}/${totalChunks} (${((chunkBase64.length * 0.75) / (1024 * 1024)).toFixed(1)} MB)...`,
            );
            const chunkResp = await fetch('/api/github/blob-chunk', {
              method: 'POST',
              credentials: 'include',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ owner, repo, chunkBase64 }),
            });
            const chunkData = await parseApiJson<{
              chunkBlobSha?: string;
              message?: string;
            }>(chunkResp, `Failed uploading chunk ${i + 1}/${totalChunks} of ${change.path}`);
            if (!chunkResp.ok || !chunkData.chunkBlobSha) {
              throw new Error(
                chunkData.message ||
                  `Failed uploading chunk ${i + 1}/${totalChunks} of ${change.path}.`,
              );
            }
            chunkBlobShas.push(chunkData.chunkBlobSha);
          }

          onProgress?.(`Assembling ${change.path} and finalizing Git commit...`);
          preparedChanges.push({
            path: change.path,
            action: 'upsert',
            chunkBlobShas,
          });
        } else {
          preparedChanges.push(change);
        }
      }
    }

    const resp = await fetch('/api/github/commit', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        owner,
        repo,
        branch,
        message,
        changes: preparedChanges,
      }),
    });
    const data = await parseApiJson<{
      commitSha: string;
      commitUrl: string;
      message: string;
      filesCommitted: number;
    } & { message?: string }>(resp, 'Commit failed');
    if (!resp.ok) {
      throw new Error((data as { message?: string }).message || 'Commit failed.');
    }
    return data;
  },
};
