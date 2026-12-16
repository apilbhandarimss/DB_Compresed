import { useEffect, useRef, useState, type FormEvent } from 'react';
import { FolderGit2, GitBranch, LogOut, Plus, RefreshCw, Search } from 'lucide-react';
import type { AuthStatus, RepoSummary } from '../lib/githubClient.ts';

interface RepoWorkspacePanelProps {
  authStatus: AuthStatus | null;
  repos: RepoSummary[];
  loadingRepos: boolean;
  selectedRepo: { owner: string; repo: string } | null;
  activeBranch: string;
  branches: string[];
  mode: 'github' | 'sandbox';
  onAuthChanged: () => Promise<void>;
  onLogout: () => Promise<void>;
  onSelectRepo: (owner: string, repo: string, branch?: string) => Promise<void>;
  onCreateRepo: (params: {
    name: string;
    description: string;
    isPrivate: boolean;
    seedStarterTables: boolean;
  }) => Promise<void>;
  onSelectBranch: (branch: string) => Promise<void>;
  onCreateBranch: (newBranch: string) => Promise<void>;
  onUseSandbox: () => void;
}

export function RepoWorkspacePanel({
  authStatus,
  repos,
  loadingRepos,
  selectedRepo,
  activeBranch,
  branches,
  mode,
  onAuthChanged,
  onLogout,
  onSelectRepo,
  onCreateRepo,
  onSelectBranch,
  onCreateBranch,
  onUseSandbox,
}: RepoWorkspacePanelProps) {
  const [connecting, setConnecting] = useState(false);
  const [oauthError, setOauthError] = useState<string | null>(null);
  const [repoSearch, setRepoSearch] = useState('');
  const [showCreateRepo, setShowCreateRepo] = useState(false);
  const [newRepoName, setNewRepoName] = useState('');
  const [newRepoDesc, setNewRepoDesc] = useState('Git-backed JSON, CSV & SQL database');
  const [newRepoPrivate, setNewRepoPrivate] = useState(true);
  const [seedStarterTables, setSeedStarterTables] = useState(true);
  const [creatingRepo, setCreatingRepo] = useState(false);

  const [showNewBranch, setShowNewBranch] = useState(false);
  const [newBranchName, setNewBranchName] = useState('');
  const [creatingBranch, setCreatingBranch] = useState(false);

  const popupRef = useRef<Window | null>(null);
  const pollTimerRef = useRef<number | null>(null);

  const stopPolling = () => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  };

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (!popupRef.current || event.source !== popupRef.current) return;
      if (event.data?.type === 'OAUTH_AUTH_SUCCESS') {
        stopPolling();
        popupRef.current = null;
        setConnecting(false);
        setOauthError(null);
        void onAuthChanged();
      } else if (event.data?.type === 'OAUTH_AUTH_ERROR') {
        stopPolling();
        popupRef.current = null;
        setConnecting(false);
        setOauthError(event.data.error || 'GitHub authentication failed.');
      }
    };
    window.addEventListener('message', handleMessage);
    return () => {
      window.removeEventListener('message', handleMessage);
      stopPolling();
    };
  }, [onAuthChanged]);

  async function handleConnectGitHub() {
    setOauthError(null);
    setConnecting(true);
    try {
      const resp = await fetch('/api/auth/url', { credentials: 'include' });
      const data = (await resp.json()) as { url?: string; message?: string };
      if (!resp.ok || !data.url) {
        throw new Error(data.message || 'Failed to get GitHub authorization URL.');
      }

      const popup = window.open(data.url, 'oauth_popup', 'width=620,height=720');
      if (!popup) {
        setConnecting(false);
        setOauthError('Please allow popups for this site to connect GitHub.');
        return;
      }

      popupRef.current = popup;
      stopPolling();
      pollTimerRef.current = window.setInterval(async () => {
        if (!popup.closed) return;
        stopPolling();
        popupRef.current = null;
        setConnecting(false);
        try {
          const statusResp = await fetch('/api/auth/status', { credentials: 'include' });
          if (statusResp.ok) {
            const st = (await statusResp.json()) as { connected: boolean };
            if (st.connected) {
              await onAuthChanged();
            }
          }
        } catch {
          // Ignore transient status check errors when popup closes
        }
      }, 500);
    } catch (err) {
      setConnecting(false);
      setOauthError(err instanceof Error ? err.message : 'GitHub login failed.');
    }
  }

  async function handleCreateRepoSubmit(e: FormEvent) {
    e.preventDefault();
    if (!newRepoName.trim()) return;
    setCreatingRepo(true);
    setOauthError(null);
    try {
      await onCreateRepo({
        name: newRepoName.trim(),
        description: newRepoDesc.trim(),
        isPrivate: newRepoPrivate,
        seedStarterTables,
      });
      setNewRepoName('');
      setShowCreateRepo(false);
    } catch (err) {
      setOauthError(err instanceof Error ? err.message : 'Could not create repository.');
    } finally {
      setCreatingRepo(false);
    }
  }

  async function handleCreateBranchSubmit(e: FormEvent) {
    e.preventDefault();
    if (!newBranchName.trim()) return;
    setCreatingBranch(true);
    setOauthError(null);
    try {
      await onCreateBranch(newBranchName.trim());
      setNewBranchName('');
      setShowNewBranch(false);
    } catch (err) {
      setOauthError(err instanceof Error ? err.message : 'Could not create branch.');
    } finally {
      setCreatingBranch(false);
    }
  }

  const filteredRepos = repos.filter((r) =>
    r.fullName.toLowerCase().includes(repoSearch.trim().toLowerCase()),
  );

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-5">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-slate-900">GitHub Repository</h2>
        <FolderGit2 className="h-4 w-4 text-slate-500" aria-hidden="true" />
      </div>

      {authStatus?.connected && authStatus.user ? (
        <div className="mt-3 space-y-3">
          <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-3">
            <div className="flex min-w-0 items-center gap-2.5">
              {authStatus.user.avatarUrl ? (
                <img
                  src={authStatus.user.avatarUrl}
                  alt={authStatus.user.login}
                  referrerPolicy="no-referrer"
                  className="h-7 w-7 shrink-0 rounded-full border border-slate-200 object-cover"
                />
              ) : (
                <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-slate-900 text-xs font-semibold text-white">
                  {authStatus.user.login.slice(0, 2).toUpperCase()}
                </div>
              )}
              <div className="min-w-0">
                <div className="truncate text-xs font-semibold text-slate-900">
                  {authStatus.user.name || authStatus.user.login}
                </div>
                <div className="truncate font-mono text-xs text-slate-500">
                  @{authStatus.user.login}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={onLogout}
              title="Disconnect GitHub"
              className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-50 hover:text-slate-900"
            >
              <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-slate-600">Select Repository</span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => onAuthChanged()}
                title="Refresh repositories"
                className="rounded-md border border-slate-200 p-1 text-slate-600 hover:bg-slate-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loadingRepos ? 'animate-spin' : ''}`} aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => setShowCreateRepo((v) => !v)}
                className="inline-flex items-center gap-1 rounded-md bg-slate-900 px-2.5 py-1 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap"
              >
                <Plus className="h-3 w-3" aria-hidden="true" />
                New Repo
              </button>
            </div>
          </div>

          {showCreateRepo && (
            <form onSubmit={handleCreateRepoSubmit} className="space-y-2.5 rounded-lg border border-slate-200 bg-slate-50 p-3">
              <div>
                <label htmlFor="new-repo-name" className="block text-xs font-medium text-slate-700">
                  Repository Name
                </label>
                <input
                  id="new-repo-name"
                  type="text"
                  value={newRepoName}
                  onChange={(e) => setNewRepoName(e.target.value)}
                  required
                  placeholder="my-git-database"
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-mono text-slate-900 focus:border-sky-600 focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="new-repo-desc" className="block text-xs font-medium text-slate-700">
                  Description
                </label>
                <input
                  id="new-repo-desc"
                  type="text"
                  value={newRepoDesc}
                  onChange={(e) => setNewRepoDesc(e.target.value)}
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-sky-600 focus:outline-none"
                />
              </div>
              <label className="flex items-center gap-2 text-xs text-slate-700">
                <input
                  type="checkbox"
                  checked={newRepoPrivate}
                  onChange={(e) => setNewRepoPrivate(e.target.checked)}
                />
                Private repository
              </label>
              <label className="flex items-center gap-2 text-xs text-slate-700">
                <input
                  type="checkbox"
                  checked={seedStarterTables}
                  onChange={(e) => setSeedStarterTables(e.target.checked)}
                />
                Seed starter JSON & CSV tables
              </label>
              <div className="flex gap-2">
                <button
                  type="submit"
                  disabled={creatingRepo}
                  className="flex-1 rounded-md bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-700 disabled:opacity-60"
                >
                  {creatingRepo ? 'Creating...' : 'Create'}
                </button>
                <button
                  type="button"
                  onClick={() => setShowCreateRepo(false)}
                  className="rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
              </div>
            </form>
          )}

          <div className="relative">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"
              aria-hidden="true"
            />
            <input
              type="search"
              value={repoSearch}
              onChange={(e) => setRepoSearch(e.target.value)}
              placeholder="Filter repos..."
              aria-label="Filter GitHub repositories"
              className="w-full rounded-lg border border-slate-200 bg-white py-1.5 pl-8 pr-2.5 text-xs text-slate-900 focus:border-sky-600 focus:outline-none"
            />
          </div>

          <div className="max-h-44 space-y-1 overflow-y-auto pr-0.5">
            {filteredRepos.length > 0 ? (
              filteredRepos.map((r) => {
                const active =
                  mode === 'github' &&
                  selectedRepo?.owner === r.owner &&
                  selectedRepo?.repo === r.name;
                return (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => onSelectRepo(r.owner, r.name, r.defaultBranch)}
                    className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors ${
                      active ? 'bg-slate-900 text-white' : 'text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    <span className="truncate font-mono">{r.fullName}</span>
                    <span className={`shrink-0 text-[11px] ${active ? 'text-slate-300' : 'text-slate-400'}`}>
                      {r.private ? 'Private' : 'Public'}
                    </span>
                  </button>
                );
              })
            ) : (
              <div className="py-3 text-center text-xs text-slate-500">
                {loadingRepos ? 'Loading repositories...' : 'No matching repositories.'}
              </div>
            )}
          </div>

          {selectedRepo && mode === 'github' && branches.length > 0 && (
            <div className="space-y-2 border-t border-slate-100 pt-3">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-600">
                  <GitBranch className="h-3.5 w-3.5" aria-hidden="true" />
                  Branch
                </span>
                <button
                  type="button"
                  onClick={() => setShowNewBranch((v) => !v)}
                  className="text-xs font-medium text-sky-700 hover:text-sky-800"
                >
                  + Branch
                </button>
              </div>
              <select
                value={activeBranch}
                onChange={(e) => onSelectBranch(e.target.value)}
                aria-label="Select branch"
                className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-sky-600 focus:outline-none"
              >
                {branches.map((b) => (
                  <option key={b} value={b}>
                    {b}
                  </option>
                ))}
              </select>

              {showNewBranch && (
                <form onSubmit={handleCreateBranchSubmit} className="flex gap-1.5">
                  <input
                    type="text"
                    value={newBranchName}
                    onChange={(e) => setNewBranchName(e.target.value)}
                    placeholder="feature/db-edit"
                    required
                    className="min-w-0 flex-1 rounded-md border border-slate-300 bg-white px-2 py-1 font-mono text-xs focus:border-sky-600 focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={creatingBranch}
                    className="rounded-md bg-slate-900 px-2.5 py-1 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-60"
                  >
                    {creatingBranch ? '...' : 'Go'}
                  </button>
                </form>
              )}
            </div>
          )}

          {mode === 'sandbox' && (
            <div className="border-t border-slate-100 pt-2.5 text-xs text-slate-500">
              Currently viewing Local Sandbox. Pick any repo above to switch to GitHub.
            </div>
          )}
        </div>
      ) : (
        <div className="mt-3 space-y-3">
          <p className="text-xs leading-relaxed text-slate-600">
            Sign in with GitHub to select any repository or create a new one, then read and write
            JSON, CSV, and SQL directly via Git commits.
          </p>

          <button
            type="button"
            onClick={handleConnectGitHub}
            disabled={connecting}
            className="w-full rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-slate-800 disabled:opacity-60 whitespace-nowrap"
          >
            {connecting ? 'Connecting GitHub...' : 'Connect GitHub Account'}
          </button>

          {!authStatus?.oauthConfigured && authStatus?.callbackUrl && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
              <div className="font-medium">GitHub OAuth Setup Needed</div>
              <p className="mt-1 leading-relaxed text-amber-800">
                Set <code className="font-mono">GITHUB_CLIENT_ID</code> and{' '}
                <code className="font-mono">GITHUB_CLIENT_SECRET</code> in Settings, with callback:
              </p>
              <code className="mt-1 block break-all rounded bg-white/80 px-2 py-1 font-mono text-[11px] text-slate-900 select-all">
                {`${typeof window !== 'undefined' ? window.location.origin : ''}/auth/callback`}
              </code>
            </div>
          )}

          <button
            type="button"
            onClick={onUseSandbox}
            className={`w-full rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              mode === 'sandbox'
                ? 'border-sky-600 bg-sky-50 text-sky-900'
                : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            {mode === 'sandbox' ? 'Using Local Git Sandbox' : 'Use Local Git Sandbox'}
          </button>
        </div>
      )}

      {oauthError && (
        <div role="alert" className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
          {oauthError}
        </div>
      )}
    </section>
  );
}
