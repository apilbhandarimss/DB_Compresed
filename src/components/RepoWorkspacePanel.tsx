import { useEffect, useRef, useState, type FormEvent } from 'react';
import { FolderGit2, GitBranch, LogOut, Plus, RefreshCw, Search } from 'lucide-react';
import { githubClient, type AuthStatus, type RepoSummary } from '../lib/githubClient.ts';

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
      const { url } = await githubClient.getAuthUrl();

      const popup = window.open(url, 'oauth_popup', 'width=620,height=720');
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
          const st = await githubClient.getAuthStatus();
          if (st.connected) {
            await onAuthChanged();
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
    <section className="db-panel overflow-hidden">
      <div className="db-titlebar-muted flex items-center justify-between gap-2 px-3 py-1.5">
        <h2 className="text-xs font-bold tracking-wide">GitHub Repository</h2>
        <FolderGit2 className="h-3.5 w-3.5" aria-hidden="true" />
      </div>

      <div className="p-3">
        {authStatus?.connected && authStatus.user ? (
          <div className="space-y-2.5">
            <div className="db-group flex items-center justify-between gap-2 p-2">
              <div className="flex min-w-0 items-center gap-2">
                {authStatus.user.avatarUrl ? (
                  <img
                    src={authStatus.user.avatarUrl}
                    alt={authStatus.user.login}
                    referrerPolicy="no-referrer"
                    className="h-7 w-7 shrink-0 border border-[#808080] object-cover"
                  />
                ) : (
                  <div className="flex h-7 w-7 shrink-0 items-center justify-center bg-[#000080] text-xs font-bold text-white">
                    {authStatus.user.login.slice(0, 2).toUpperCase()}
                  </div>
                )}
                <div className="min-w-0">
                  <div className="truncate text-xs font-bold text-black">
                    {authStatus.user.name || authStatus.user.login}
                  </div>
                  <div className="truncate font-mono text-[11px] text-[#404040]">
                    @{authStatus.user.login}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={onLogout}
                title="Disconnect GitHub"
                className="db-btn p-1.5"
              >
                <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-bold text-[#222222] uppercase">Select Repository</span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => onAuthChanged()}
                  title="Refresh repositories"
                  className="db-btn p-1"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loadingRepos ? 'animate-spin' : ''}`} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => setShowCreateRepo((v) => !v)}
                  className="db-btn-primary inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold whitespace-nowrap"
                >
                  <Plus className="h-3 w-3" aria-hidden="true" />
                  New Repo
                </button>
              </div>
            </div>

            {showCreateRepo && (
              <form onSubmit={handleCreateRepoSubmit} className="db-group space-y-2 p-2.5">
                <div>
                  <label htmlFor="new-repo-name" className="block text-[11px] font-bold text-black">
                    Repository Name
                  </label>
                  <input
                    id="new-repo-name"
                    type="text"
                    value={newRepoName}
                    onChange={(e) => setNewRepoName(e.target.value)}
                    required
                    placeholder="my-git-database"
                    className="db-input mt-0.5 w-full px-2 py-1 text-xs font-mono"
                  />
                </div>
                <div>
                  <label htmlFor="new-repo-desc" className="block text-[11px] font-bold text-black">
                    Description
                  </label>
                  <input
                    id="new-repo-desc"
                    type="text"
                    value={newRepoDesc}
                    onChange={(e) => setNewRepoDesc(e.target.value)}
                    className="db-input mt-0.5 w-full px-2 py-1 text-xs"
                  />
                </div>
                <label className="flex items-center gap-2 text-xs text-black">
                  <input
                    type="checkbox"
                    checked={newRepoPrivate}
                    onChange={(e) => setNewRepoPrivate(e.target.checked)}
                  />
                  Private repository
                </label>
                <label className="flex items-center gap-2 text-xs text-black">
                  <input
                    type="checkbox"
                    checked={seedStarterTables}
                    onChange={(e) => setSeedStarterTables(e.target.checked)}
                  />
                  Seed starter JSON & CSV tables
                </label>
                <div className="flex gap-1.5">
                  <button
                    type="submit"
                    disabled={creatingRepo}
                    className="db-btn-primary flex-1 px-2.5 py-1 text-xs font-bold"
                  >
                    {creatingRepo ? 'Creating...' : 'Create'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowCreateRepo(false)}
                    className="db-btn px-2.5 py-1 text-xs font-medium"
                  >
                    Cancel
                  </button>
                </div>
              </form>
            )}

            <div className="relative">
              <Search
                className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#404040]"
                aria-hidden="true"
              />
              <input
                type="search"
                value={repoSearch}
                onChange={(e) => setRepoSearch(e.target.value)}
                placeholder="Filter repos..."
                aria-label="Filter GitHub repositories"
                className="db-input w-full py-1 pl-7 pr-2 text-xs"
              />
            </div>

            <div className="db-sunken max-h-44 overflow-y-auto p-0.5">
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
                      className={`flex w-full items-center justify-between gap-2 px-2 py-1 text-left text-xs ${
                        active ? 'bg-[#000080] text-white' : 'text-black hover:bg-[#DCE8FA]'
                      }`}
                    >
                      <span className="truncate font-mono">{r.fullName}</span>
                      <span className={`shrink-0 text-[10px] font-mono ${active ? 'text-[#DCE8FA]' : 'text-[#555555]'}`}>
                        {r.private ? 'PRIV' : 'PUB'}
                      </span>
                    </button>
                  );
                })
              ) : (
                <div className="py-3 text-center text-xs text-[#404040]">
                  {loadingRepos ? 'Loading repositories...' : 'No matching repositories.'}
                </div>
              )}
            </div>

            {selectedRepo && mode === 'github' && branches.length > 0 && (
              <div className="db-group space-y-2 p-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1 text-[11px] font-bold text-black uppercase">
                    <GitBranch className="h-3.5 w-3.5" aria-hidden="true" />
                    Branch
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowNewBranch((v) => !v)}
                    className="db-btn px-2 py-0.5 text-[11px] font-semibold"
                  >
                    + Branch
                  </button>
                </div>
                <select
                  value={activeBranch}
                  onChange={(e) => onSelectBranch(e.target.value)}
                  aria-label="Select branch"
                  className="db-input w-full px-2 py-1 font-mono text-xs"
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
                      className="db-input min-w-0 flex-1 px-2 py-1 font-mono text-xs"
                    />
                    <button
                      type="submit"
                      disabled={creatingBranch}
                      className="db-btn-primary px-2.5 py-1 text-xs font-bold"
                    >
                      {creatingBranch ? '...' : 'Go'}
                    </button>
                  </form>
                )}
              </div>
            )}

            {mode === 'sandbox' && (
              <div className="border-t border-[#808080] pt-2 text-[11px] text-[#333333]">
                Currently viewing Local Sandbox. Pick any repo above to switch to GitHub.
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-2.5">
            <p className="text-xs leading-relaxed text-[#222222]">
              Sign in with GitHub to select any repository or create a new one, then read and write
              JSON, CSV, and SQL directly via Git commits.
            </p>

            <button
              type="button"
              onClick={handleConnectGitHub}
              disabled={connecting}
              className="db-btn-primary w-full px-3 py-1.5 text-xs font-bold whitespace-nowrap"
            >
              {connecting ? 'Connecting GitHub...' : 'Connect GitHub Account'}
            </button>

            {!authStatus?.oauthConfigured && authStatus?.callbackUrl && (
              <div className="border border-[#B45309] bg-[#FEF3C7] p-2.5 text-xs text-[#78350F]">
                <div className="font-bold">GitHub OAuth Setup Needed</div>
                <p className="mt-1 leading-relaxed">
                  Set <code className="font-mono">GITHUB_CLIENT_ID</code> and{' '}
                  <code className="font-mono">GITHUB_CLIENT_SECRET</code> in Settings, with callback:
                </p>
                <code className="mt-1 block break-all border border-[#D97706] bg-white px-2 py-1 font-mono text-[11px] text-black select-all">
                  {`${typeof window !== 'undefined' ? window.location.origin : ''}/auth/callback`}
                </code>
              </div>
            )}

            <button
              type="button"
              onClick={onUseSandbox}
              className={`w-full px-3 py-1.5 text-xs font-semibold whitespace-nowrap ${
                mode === 'sandbox' ? 'db-btn-primary' : 'db-btn'
              }`}
            >
              {mode === 'sandbox' ? 'Using Local Git Sandbox' : 'Use Local Git Sandbox'}
            </button>
          </div>
        )}

        {oauthError && (
          <div role="alert" className="mt-2.5 border border-[#800000] bg-[#FEE2E2] px-2.5 py-2 text-xs text-[#800000]">
            {oauthError}
          </div>
        )}
      </div>
    </section>
  );
}
