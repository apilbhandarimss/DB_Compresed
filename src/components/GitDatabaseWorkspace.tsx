import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  FileCode2,
  FileSpreadsheet,
  FileText,
  GitCommitHorizontal,
  History,
  KeyRound,
  Lock,
  Plus,
  RefreshCw,
  Table2,
  Terminal,
  Upload,
} from 'lucide-react';
import { EncryptedEncEditor } from './EncryptedEncEditor.tsx';
import { GitHistoryView } from './GitHistoryView.tsx';
import { GitTableEditor, type ActiveTableFile } from './GitTableEditor.tsx';
import { HostedBankEncPanel } from './HostedBankEncPanel.tsx';
import { LegacyBankExtractorPanel } from './LegacyBankExtractorPanel.tsx';
import { RepoWorkspacePanel } from './RepoWorkspacePanel.tsx';
import { SqlConsoleView } from './SqlConsoleView.tsx';
import type { QuestionRecord } from '../shared/types.ts';
import type { ComponentProps } from 'react';
import { parseCsvTable, serializeCsvTable } from '../lib/csvCodec.ts';
import {
  createInitialSandboxState,
  githubClient,
  type AuthStatus,
  type RepoChangeInput,
  type RepoCommitSummary,
  type RepoSummary,
  type RepoTreeItem,
  type SandboxDatabaseState,
} from '../lib/githubClient.ts';
import {
  parseJsonTable,
  serializeJsonTable,
  type JsonWrapperKind,
} from '../lib/jsonTableCodec.ts';
import {
  executeSqlBatch,
  type SqlExecutionResult,
  type SqlTableState,
} from '../lib/sqlEngine.ts';

type GitDbSubTab = 'tables' | 'sql' | 'extract' | 'history';

export const HOSTED_BANK_VIRTUAL_PATH = '__hosted_server_bank__.enc';

export type HostedBankPanelProps = ComponentProps<typeof HostedBankEncPanel>;

export interface GitDbStageRequest {
  id: number;
  openExtractor?: boolean;
  openHostedBank?: boolean;
  changes: RepoChangeInput[];
  openPath?: string;
  notice?: string;
}

interface GitDatabaseWorkspaceProps {
  serverDatabases?: Array<{ id: string; githubUrl: string }>;
  bankUnlocked?: boolean;
  hostedBank?: HostedBankPanelProps;
  onExtractUnlockedBank?: () => Promise<{
    rawPayload: unknown;
    questions: QuestionRecord[];
    bankVersion?: string;
  }>;
  pendingStageRequest?: GitDbStageRequest | null;
  onConsumePendingStage?: () => void;
}

function inferFormat(path: string): 'json' | 'csv' | 'sql' | 'enc' | 'other' {
  const lower = path.toLowerCase();
  if (lower.endsWith('.json')) return 'json';
  if (lower.endsWith('.csv')) return 'csv';
  if (lower.endsWith('.sql')) return 'sql';
  if (lower.endsWith('.enc')) return 'enc';
  return 'other';
}

function tableNameFromPath(path: string): string {
  const base = path.split('/').pop() || path;
  return base.replace(/\.(json|csv)$/i, '');
}

export function GitDatabaseWorkspace({
  serverDatabases = [],
  bankUnlocked = false,
  hostedBank,
  onExtractUnlockedBank,
  pendingStageRequest = null,
  onConsumePendingStage,
}: GitDatabaseWorkspaceProps) {
  const [subTab, setSubTab] = useState<GitDbSubTab>('tables');

  const [authStatus, setAuthStatus] = useState<AuthStatus | null>(null);
  const [repos, setRepos] = useState<RepoSummary[]>([]);
  const [loadingRepos, setLoadingRepos] = useState(false);

  const [mode, setMode] = useState<'github' | 'sandbox'>('sandbox');
  const [sandbox, setSandbox] = useState<SandboxDatabaseState>(() => createInitialSandboxState());

  const [selectedRepo, setSelectedRepo] = useState<{ owner: string; repo: string } | null>(null);
  const [activeBranch, setActiveBranch] = useState('main');
  const [branches, setBranches] = useState<string[]>(['main']);
  const [repoFiles, setRepoFiles] = useState<RepoTreeItem[]>([]);
  const [commits, setCommits] = useState<RepoCommitSummary[]>([]);
  const [loadingRepoTree, setLoadingRepoTree] = useState(false);

  const [fileContents, setFileContents] = useState<Record<string, string>>({});
  const [stagedChanges, setStagedChanges] = useState<Record<string, RepoChangeInput>>({});
  const [activeFilePath, setActiveFilePath] = useState<string | null>('tables/users.json');
  const [loadingFile, setLoadingFile] = useState(false);
  const [committing, setCommitting] = useState(false);

  const [bannerNotice, setBannerNotice] = useState<string | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);

  const [showNewTable, setShowNewTable] = useState(false);
  const [newTableName, setNewTableName] = useState('');
  const [newTableFormat, setNewTableFormat] = useState<'json' | 'csv'>('json');
  const [newTableCols, setNewTableCols] = useState('id, name, status');

  const importInputRef = useRef<HTMLInputElement | null>(null);

  const syncFromSandbox = useCallback((sb: SandboxDatabaseState, nextActivePath?: string | null) => {
    const items: RepoTreeItem[] = Object.entries(sb.files)
      .map(([path, content]) => ({
        path,
        sha: 'sandbox',
        size: content.length,
        type: 'blob' as const,
        format: inferFormat(path),
      }))
      .sort((a, b) => a.path.localeCompare(b.path));

    setBranches(sb.branches);
    setActiveBranch(sb.branch);
    setRepoFiles(items);
    setCommits(sb.commits);
    setFileContents({ ...sb.files });
    setStagedChanges({});
    if (nextActivePath !== undefined) {
      setActiveFilePath(nextActivePath);
    } else {
      const firstTable = items.find((f) => f.format === 'json' || f.format === 'csv');
      setActiveFilePath(firstTable?.path ?? items[0]?.path ?? null);
    }
  }, []);

  useEffect(() => {
    syncFromSandbox(sandbox, 'tables/users.json');
  }, []);

  const loadGitHubRepoTree = useCallback(
    async (owner: string, repo: string, branch?: string) => {
      setLoadingRepoTree(true);
      setBannerError(null);
      try {
        const overview = await githubClient.getRepoTree(owner, repo, branch);
        setMode('github');
        setSelectedRepo({ owner: overview.owner, repo: overview.repo });
        setActiveBranch(overview.branch);
        setBranches(overview.branches.length > 0 ? overview.branches : [overview.branch]);
        setRepoFiles(overview.files);
        setCommits(overview.commits);
        setFileContents({});
        setStagedChanges({});

        const firstDataFile =
          overview.files.find((f) => f.format === 'json' || f.format === 'csv') ||
          overview.files[0] ||
          null;

        if (firstDataFile) {
          setActiveFilePath(firstDataFile.path);
          setLoadingFile(true);
          try {
            const loaded = await githubClient.readFile(
              overview.owner,
              overview.repo,
              overview.branch,
              firstDataFile.path,
            );
            setFileContents({ [loaded.path]: loaded.content });
          } finally {
            setLoadingFile(false);
          }
        } else {
          setActiveFilePath(null);
        }
      } catch (err) {
        setBannerError(err instanceof Error ? err.message : 'Unable to load repository.');
      } finally {
        setLoadingRepoTree(false);
      }
    },
    [],
  );

  const refreshAuthAndRepos = useCallback(async () => {
    try {
      const status = await githubClient.getAuthStatus();
      setAuthStatus(status);
      if (status.connected) {
        setLoadingRepos(true);
        try {
          const repoList = await githubClient.listRepos();
          setRepos(repoList);
          if (!selectedRepo && repoList.length > 0) {
            await loadGitHubRepoTree(repoList[0].owner, repoList[0].name, repoList[0].defaultBranch);
          }
        } finally {
          setLoadingRepos(false);
        }
      } else {
        setRepos([]);
      }
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Unable to check GitHub status.');
    }
  }, [selectedRepo, loadGitHubRepoTree]);

  useEffect(() => {
    void refreshAuthAndRepos();
  }, []);

  useEffect(() => {
    if (subTab !== 'sql' || mode !== 'github' || !selectedRepo) return;
    const dataFiles = repoFiles.filter(
      (f) =>
        (f.format === 'json' || f.format === 'csv') &&
        fileContents[f.path] === undefined &&
        stagedChanges[f.path]?.action !== 'delete' &&
        f.size < 1_500_000,
    );
    if (dataFiles.length === 0) return;

    let cancelled = false;
    (async () => {
      const updates: Record<string, string> = {};
      await Promise.all(
        dataFiles.slice(0, 20).map(async (f) => {
          try {
            const res = await githubClient.readFile(
              selectedRepo.owner,
              selectedRepo.repo,
              activeBranch,
              f.path,
            );
            updates[res.path] = res.content;
          } catch {
            // Skip unreadable files
          }
        }),
      );
      if (!cancelled && Object.keys(updates).length > 0) {
        setFileContents((prev) => ({ ...updates, ...prev }));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [subTab, mode, selectedRepo, activeBranch, repoFiles, fileContents, stagedChanges]);

  async function handleSelectFile(path: string) {
    setBannerError(null);
    setActiveFilePath(path);
    setSubTab('tables');

    if (inferFormat(path) === 'enc') {
      return;
    }

    if (fileContents[path] !== undefined || stagedChanges[path]?.content !== undefined) {
      return;
    }

    if (mode === 'github' && selectedRepo) {
      setLoadingFile(true);
      try {
        const file = await githubClient.readFile(
          selectedRepo.owner,
          selectedRepo.repo,
          activeBranch,
          path,
        );
        setFileContents((prev) => ({ ...prev, [file.path]: file.content }));
      } catch (err) {
        setBannerError(err instanceof Error ? err.message : `Unable to load ${path}.`);
      } finally {
        setLoadingFile(false);
      }
    }
  }

  async function handleLogout() {
    await githubClient.logout();
    setAuthStatus((prev) => (prev ? { ...prev, connected: false, user: null } : null));
    setRepos([]);
    setSelectedRepo(null);
    setMode('sandbox');
    syncFromSandbox(sandbox, 'tables/users.json');
    setBannerNotice('Disconnected GitHub account. Switched to Local Git Sandbox.');
  }

  async function handleCreateRepo(params: {
    name: string;
    description: string;
    isPrivate: boolean;
    seedStarterTables: boolean;
  }) {
    const created = await githubClient.createRepo(params);
    const repoList = await githubClient.listRepos();
    setRepos(repoList);
    await loadGitHubRepoTree(created.owner, created.name, created.defaultBranch);
    setBannerNotice(`Created GitHub repository ${created.fullName} and initialized workspace.`);
  }

  async function handleCreateBranch(newBranch: string) {
    if (mode !== 'github' || !selectedRepo) return;
    await githubClient.createBranch(selectedRepo.owner, selectedRepo.repo, activeBranch, newBranch);
    await loadGitHubRepoTree(selectedRepo.owner, selectedRepo.repo, newBranch);
    setBannerNotice(`Created and switched to branch "${newBranch}".`);
  }

  function handleUpdateFileContent(
    path: string,
    newContent: string,
    encoding: 'utf8' | 'base64' = 'utf8',
  ) {
    if (encoding === 'utf8') {
      setFileContents((prev) => ({ ...prev, [path]: newContent }));
    }
    setStagedChanges((prev) => ({
      ...prev,
      [path]: { path, action: 'upsert', content: newContent, encoding },
    }));
    setRepoFiles((prev) => {
      if (prev.some((f) => f.path === path)) return prev;
      return [
        ...prev,
        {
          path,
          sha: 'new',
          size: newContent.length,
          type: 'blob' as const,
          format: inferFormat(path),
        },
      ].sort((a, b) => a.path.localeCompare(b.path));
    });
  }

  function handleStageManyFiles(changes: RepoChangeInput[], openPath?: string, notice?: string) {
    for (const c of changes) {
      if (c.action === 'delete') {
        handleDeleteFile(c.path);
      } else {
        handleUpdateFileContent(c.path, c.content || '', c.encoding || 'utf8');
      }
    }
    if (openPath) {
      setActiveFilePath(openPath);
      setSubTab('tables');
    }
    if (notice) {
      setBannerNotice(notice);
    }
  }

  useEffect(() => {
    if (!pendingStageRequest) return;
    if (pendingStageRequest.openExtractor) {
      setSubTab('extract');
    } else if (pendingStageRequest.openHostedBank) {
      setActiveFilePath(HOSTED_BANK_VIRTUAL_PATH);
      setSubTab('tables');
    }
    if (pendingStageRequest.changes.length > 0) {
      handleStageManyFiles(
        pendingStageRequest.changes,
        pendingStageRequest.openPath,
        pendingStageRequest.notice,
      );
    } else if (pendingStageRequest.notice) {
      setBannerNotice(pendingStageRequest.notice);
    }
    onConsumePendingStage?.();
  }, [pendingStageRequest]);

  function handleDeleteFile(path: string) {
    setStagedChanges((prev) => ({
      ...prev,
      [path]: { path, action: 'delete' },
    }));
    setRepoFiles((prev) => prev.filter((f) => f.path !== path));
    if (activeFilePath === path) {
      const remaining = repoFiles.filter((f) => f.path !== path);
      setActiveFilePath(remaining[0]?.path ?? null);
    }
    setBannerNotice(`Staged deletion of ${path}. Commit changes to push to Git.`);
  }

  function handleCreateTableSubmit(e: FormEvent) {
    e.preventDefault();
    const cleanedName = newTableName.trim().replace(/^\/+/, '');
    if (!cleanedName) return;

    const ext = newTableFormat;
    const finalPath = cleanedName.includes('/')
      ? cleanedName.endsWith(`.${ext}`)
        ? cleanedName
        : `${cleanedName}.${ext}`
      : `tables/${cleanedName.replace(/\.(json|csv)$/i, '')}.${ext}`;

    const cols = newTableCols
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const starterRow: Record<string, string | number> = {};
    cols.forEach((c, idx) => {
      starterRow[c] = c === 'id' ? 1 : idx === 1 ? 'Sample' : 'active';
    });

    const content =
      ext === 'csv'
        ? serializeCsvTable(cols, cols.length > 0 ? [starterRow] : [])
        : serializeJsonTable(cols.length > 0 ? [starterRow] : [], { mode: 'array' });

    handleUpdateFileContent(finalPath, content);
    setActiveFilePath(finalPath);
    setSubTab('tables');
    setShowNewTable(false);
    setNewTableName('');
    setBannerNotice(`Created ${finalPath} and staged for Git commit.`);
  }

  const sqlTableBundle = useMemo(() => {
    const wrappers = new Map<string, JsonWrapperKind>();
    const tables: SqlTableState[] = [];

    const allPaths = new Set<string>([
      ...repoFiles
        .filter((f) => f.format === 'json' || f.format === 'csv')
        .map((f) => f.path),
      ...Object.keys(stagedChanges).filter((p) => {
        const fmt = inferFormat(p);
        return (fmt === 'json' || fmt === 'csv') && stagedChanges[p].action === 'upsert';
      }),
    ]);

    for (const path of allPaths) {
      if (stagedChanges[path]?.action === 'delete') continue;
      const raw = stagedChanges[path]?.content ?? fileContents[path];
      if (raw === undefined) continue;
      const fmt = inferFormat(path);
      if (fmt === 'csv') {
        try {
          const parsed = parseCsvTable(raw);
          tables.push({
            name: tableNameFromPath(path),
            path,
            format: 'csv',
            columns: parsed.columns,
            rows: parsed.rows,
          });
        } catch {
          // Ignore malformed CSV
        }
      } else if (fmt === 'json') {
        try {
          const parsed = parseJsonTable(raw);
          wrappers.set(path, parsed.wrapper);
          tables.push({
            name: tableNameFromPath(path),
            path,
            format: 'json',
            columns: parsed.columns,
            rows: parsed.rows,
          });
        } catch {
          // Ignore malformed JSON
        }
      }
    }

    return { tables, wrappers };
  }, [repoFiles, fileContents, stagedChanges]);

  function handleExecuteSql(sqlText: string): SqlExecutionResult[] {
    const { results, finalTables } = executeSqlBatch(sqlText, sqlTableBundle.tables);

    const mutated = new Set<string>();
    const dropped = new Set<string>();

    for (const r of results) {
      r.mutatedPaths.forEach((p) => mutated.add(p));
      r.droppedPaths.forEach((p) => dropped.add(p));
    }

    for (const path of mutated) {
      const tbl = finalTables.get(path);
      if (!tbl) continue;
      const serialized =
        tbl.format === 'csv'
          ? serializeCsvTable(tbl.columns, tbl.rows)
          : serializeJsonTable(tbl.rows, sqlTableBundle.wrappers.get(path) || { mode: 'array' });
      handleUpdateFileContent(path, serialized);
    }

    for (const path of dropped) {
      handleDeleteFile(path);
    }

    return results;
  }

  async function handleCommitChanges(message: string) {
    const changes = Object.values(stagedChanges);
    if (changes.length === 0) return;

    setCommitting(true);
    setBannerError(null);
    setBannerNotice(null);

    try {
      if (mode === 'github' && selectedRepo) {
        const res = await githubClient.commitChanges({
          owner: selectedRepo.owner,
          repo: selectedRepo.repo,
          branch: activeBranch,
          message,
          changes,
        });
        setStagedChanges({});
        await loadGitHubRepoTree(selectedRepo.owner, selectedRepo.repo, activeBranch);
        setBannerNotice(
          `Committed ${res.filesCommitted} file(s) to ${selectedRepo.owner}/${selectedRepo.repo} (${res.commitSha.slice(0, 7)}).`,
        );
      } else {
        const nextFiles = { ...sandbox.files };
        for (const c of changes) {
          if (c.action === 'delete') {
            delete nextFiles[c.path];
          } else {
            nextFiles[c.path] = c.content || '';
          }
        }
        const sha = Array.from(crypto.getRandomValues(new Uint8Array(20)))
          .map((b) => b.toString(16).padStart(2, '0'))
          .join('');
        const newCommit: RepoCommitSummary = {
          sha,
          shortSha: sha.slice(0, 7),
          message,
          authorName: 'Local Sandbox',
          date: new Date().toISOString(),
          htmlUrl: '#sandbox',
        };
        const updatedSandbox: SandboxDatabaseState = {
          ...sandbox,
          files: nextFiles,
          commits: [newCommit, ...sandbox.commits],
        };
        setSandbox(updatedSandbox);
        syncFromSandbox(updatedSandbox, activeFilePath);
        setBannerNotice(`Committed ${changes.length} file(s) to Local Git Sandbox (${newCommit.shortSha}).`);
      }
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : 'Git commit failed.');
    } finally {
      setCommitting(false);
    }
  }

  function handleDiscardChange(path: string) {
    setStagedChanges((prev) => {
      const next = { ...prev };
      delete next[path];
      return next;
    });
    if (mode === 'sandbox') {
      syncFromSandbox(sandbox, activeFilePath);
    } else if (selectedRepo) {
      void loadGitHubRepoTree(selectedRepo.owner, selectedRepo.repo, activeBranch);
    }
  }

  function handleDiscardAll() {
    setStagedChanges({});
    if (mode === 'sandbox') {
      syncFromSandbox(sandbox, activeFilePath);
    } else if (selectedRepo) {
      void loadGitHubRepoTree(selectedRepo.owner, selectedRepo.repo, activeBranch);
    }
    setBannerNotice('Discarded all uncommitted working changes.');
  }

  const stagedList = Object.values(stagedChanges);
  const activeFile: ActiveTableFile | null = activeFilePath
    ? {
        path: activeFilePath,
        format: (() => {
          const fmt = inferFormat(activeFilePath);
          return fmt === 'enc' ? 'other' : fmt;
        })(),
        content: stagedChanges[activeFilePath]?.content ?? fileContents[activeFilePath] ?? '',
        dirty: Boolean(stagedChanges[activeFilePath]),
      }
    : null;

  const repoDisplayLabel =
    mode === 'github' && selectedRepo
      ? `${selectedRepo.owner}/${selectedRepo.repo}`
      : `${sandbox.owner}/${sandbox.repo}`;

  const dataAndSqlFiles = repoFiles.filter(
    (f) => f.format === 'json' || f.format === 'csv' || f.format === 'sql' || f.format === 'enc',
  );

  return (
    <div className="space-y-4">
      {/* Sub-navigation bar */}
      <div className="db-panel flex flex-wrap items-center justify-between gap-2 px-3 py-2">
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            onClick={() => setSubTab('tables')}
            className={`inline-flex items-center gap-1.5 px-3 py-1 text-xs font-semibold whitespace-nowrap ${
              subTab === 'tables' ? 'db-btn-primary' : 'db-btn'
            }`}
          >
            <Table2 className="h-3.5 w-3.5" aria-hidden="true" />
            Tables (JSON / CSV)
          </button>
          <button
            type="button"
            onClick={() => setSubTab('sql')}
            className={`inline-flex items-center gap-1.5 px-3 py-1 text-xs font-semibold whitespace-nowrap ${
              subTab === 'sql' ? 'db-btn-primary' : 'db-btn'
            }`}
          >
            <Terminal className="h-3.5 w-3.5" aria-hidden="true" />
            SQL Console
          </button>
          <button
            type="button"
            onClick={() => setSubTab('extract')}
            className={`inline-flex items-center gap-1.5 px-3 py-1 text-xs font-semibold whitespace-nowrap ${
              subTab === 'extract' ? 'db-btn-primary' : 'db-btn'
            }`}
          >
            <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
            Extract / Encrypt (.env)
          </button>
          <button
            type="button"
            onClick={() => setSubTab('history')}
            className={`inline-flex items-center gap-1.5 px-3 py-1 text-xs font-semibold whitespace-nowrap ${
              subTab === 'history' ? 'db-btn-primary' : 'db-btn'
            }`}
          >
            <History className="h-3.5 w-3.5" aria-hidden="true" />
            Git Commits ({stagedList.length} staged)
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          {stagedList.length > 0 && (
            <button
              type="button"
              onClick={() => setSubTab('history')}
              className="db-btn-primary inline-flex items-center gap-1.5 px-3 py-1 text-xs font-bold whitespace-nowrap"
            >
              <GitCommitHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
              Review &amp; Commit ({stagedList.length})
            </button>
          )}
          {mode === 'github' && selectedRepo && (
            <button
              type="button"
              onClick={() => void loadGitHubRepoTree(selectedRepo.owner, selectedRepo.repo, activeBranch)}
              className="db-btn inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold whitespace-nowrap"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingRepoTree ? 'animate-spin' : ''}`} aria-hidden="true" />
              Sync Repo
            </button>
          )}
        </div>
      </div>

      {bannerNotice && (
        <div className="border border-[#000080] bg-[#DCE8FA] px-3 py-2 text-xs font-medium text-[#000080]">
          {bannerNotice}
        </div>
      )}

      {bannerError && (
        <div role="alert" className="border border-[#800000] bg-[#FEE2E2] px-3 py-2 text-xs font-medium text-[#800000]">
          {bannerError}
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-[290px_minmax(0,1fr)]">
        <aside className="space-y-3">
          <RepoWorkspacePanel
            authStatus={authStatus}
            repos={repos}
            loadingRepos={loadingRepos}
            selectedRepo={selectedRepo}
            activeBranch={activeBranch}
            branches={branches}
            mode={mode}
            onAuthChanged={refreshAuthAndRepos}
            onLogout={handleLogout}
            onSelectRepo={loadGitHubRepoTree}
            onCreateRepo={handleCreateRepo}
            onSelectBranch={async (branch) => {
              if (selectedRepo) {
                await loadGitHubRepoTree(selectedRepo.owner, selectedRepo.repo, branch);
              }
            }}
            onCreateBranch={handleCreateBranch}
            onUseSandbox={() => {
              setMode('sandbox');
              syncFromSandbox(sandbox, 'tables/users.json');
              setBannerNotice('Switched to Local Git Sandbox.');
            }}
          />

          <section className="db-panel overflow-hidden">
            <div className="db-titlebar-muted flex items-center justify-between gap-2 px-3 py-1.5">
              <h2 className="text-xs font-bold tracking-wide">Tables &amp; Files</h2>
              <div className="flex items-center gap-1">
                <input
                  ref={importInputRef}
                  type="file"
                  accept=".json,.csv,.sql,.enc"
                  className="hidden"
                  onChange={(e: ChangeEvent<HTMLInputElement>) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    if (f.name.toLowerCase().endsWith('.enc')) {
                      const existingEnc = repoFiles.find((rf) => rf.format === 'enc');
                      const targetPath = existingEnc?.path || `dist-bank/${f.name}`;
                      if (f.size <= 2_800_000) {
                        f.arrayBuffer().then((buf) => {
                          const bytes = new Uint8Array(buf);
                          let bin = '';
                          for (let i = 0; i < bytes.length; i += 0x8000) {
                            bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
                          }
                          handleUpdateFileContent(targetPath, btoa(bin), 'base64');
                          setActiveFilePath(targetPath);
                          setSubTab('tables');
                        });
                      } else {
                        setActiveFilePath(targetPath);
                        setSubTab('tables');
                        setBannerNotice(
                          `${f.name} is ${(f.size / (1024 * 1024)).toFixed(1)} MB — use "Local .enc File (40 MB+)" in the .enc editor to load it along with manifest.json.`,
                        );
                      }
                    } else {
                      f.text().then((txt) => {
                        const targetPath = `tables/${f.name}`;
                        handleUpdateFileContent(targetPath, txt);
                        setActiveFilePath(targetPath);
                        setSubTab('tables');
                      });
                    }
                    e.target.value = '';
                  }}
                />
                <button
                  type="button"
                  onClick={() => importInputRef.current?.click()}
                  title="Import JSON/CSV/SQL/.enc file"
                  className="db-btn p-1"
                >
                  <Upload className="h-3 w-3" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const existingEnc = repoFiles.find((rf) => rf.format === 'enc');
                    setActiveFilePath(existingEnc?.path || 'dist-bank/bank.enc');
                    setSubTab('tables');
                  }}
                  title="Open .enc Question Editor (Repo, URL, or Local 40MB+ file)"
                  className="db-btn inline-flex items-center gap-1 px-1.5 py-0.5 text-[11px] font-bold text-[#000080] whitespace-nowrap"
                >
                  <Lock className="h-3 w-3" aria-hidden="true" />
                  .enc
                </button>
                <button
                  type="button"
                  onClick={() => setShowNewTable((v) => !v)}
                  className="db-btn-primary inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-bold whitespace-nowrap"
                >
                  <Plus className="h-3 w-3" aria-hidden="true" />
                  New
                </button>
              </div>
            </div>

            <div className="p-3">
              <div className="truncate font-mono text-[11px] text-[#404040]">
                {repoDisplayLabel} · {activeBranch}
              </div>

              {showNewTable && (
                <form onSubmit={handleCreateTableSubmit} className="db-group mt-2.5 space-y-2 p-2.5">
                  <div>
                    <label htmlFor="new-table-name" className="block text-[11px] font-bold text-black">
                      Table Name
                    </label>
                    <input
                      id="new-table-name"
                      type="text"
                      value={newTableName}
                      onChange={(e) => setNewTableName(e.target.value)}
                      required
                      placeholder="customers"
                      className="db-input mt-0.5 w-full px-2 py-1 font-mono text-xs"
                    />
                  </div>
                  <div>
                    <label htmlFor="new-table-fmt" className="block text-[11px] font-bold text-black">
                      Storage Format
                    </label>
                    <select
                      id="new-table-fmt"
                      value={newTableFormat}
                      onChange={(e) => setNewTableFormat(e.target.value as 'json' | 'csv')}
                      className="db-input mt-0.5 w-full px-2 py-1 text-xs"
                    >
                      <option value="json">JSON (.json)</option>
                      <option value="csv">CSV (.csv)</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="new-table-cols" className="block text-[11px] font-bold text-black">
                      Columns (comma-separated)
                    </label>
                    <input
                      id="new-table-cols"
                      type="text"
                      value={newTableCols}
                      onChange={(e) => setNewTableCols(e.target.value)}
                      className="db-input mt-0.5 w-full px-2 py-1 font-mono text-xs"
                    />
                  </div>
                  <div className="flex gap-1.5">
                    <button
                      type="submit"
                      className="db-btn-primary flex-1 px-2.5 py-1 text-xs font-bold"
                    >
                      Create
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowNewTable(false)}
                      className="db-btn px-2.5 py-1 text-xs font-medium"
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              )}

              <div className="db-sunken mt-2.5 max-h-80 overflow-y-auto p-0.5">
                {hostedBank && (
                  <button
                    type="button"
                    onClick={() => {
                      setActiveFilePath(HOSTED_BANK_VIRTUAL_PATH);
                      setSubTab('tables');
                    }}
                    className={`flex w-full items-center justify-between gap-2 border-b border-[#C0C0C0] px-2 py-1.5 text-left text-xs ${
                      activeFilePath === HOSTED_BANK_VIRTUAL_PATH
                        ? 'bg-[#000080] text-white'
                        : 'bg-[#EEF4FC] text-black hover:bg-[#DCE8FA]'
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <Lock
                        className={`h-3.5 w-3.5 shrink-0 ${
                          activeFilePath === HOSTED_BANK_VIRTUAL_PATH ? 'text-white' : 'text-[#000080]'
                        }`}
                        aria-hidden="true"
                      />
                      <span className="truncate font-mono font-bold">
                        Hosted / Server (.enc)
                      </span>
                    </span>
                    <span
                      className={`shrink-0 font-mono text-[10px] font-bold uppercase ${
                        activeFilePath === HOSTED_BANK_VIRTUAL_PATH
                          ? 'text-[#DCE8FA]'
                          : hostedBank.phase === 'unlocked'
                            ? 'text-[#14532D]'
                            : 'text-[#404040]'
                      }`}
                    >
                      {hostedBank.phase === 'unlocked' ? 'OPEN' : 'ENC'}
                    </span>
                  </button>
                )}

                {dataAndSqlFiles.length > 0 ? (
                  dataAndSqlFiles.map((f) => {
                    const isActive = activeFilePath === f.path;
                    const isDirty = Boolean(stagedChanges[f.path]);
                    return (
                      <button
                        key={f.path}
                        type="button"
                        onClick={() => handleSelectFile(f.path)}
                        className={`flex w-full items-center justify-between gap-2 px-2 py-1 text-left text-xs ${
                          isActive ? 'bg-[#000080] text-white' : 'text-black hover:bg-[#DCE8FA]'
                        }`}
                      >
                        <span className="flex min-w-0 items-center gap-1.5">
                          {f.format === 'csv' ? (
                            <FileSpreadsheet className="h-3.5 w-3.5 shrink-0 opacity-80" aria-hidden="true" />
                          ) : f.format === 'sql' ? (
                            <FileText className="h-3.5 w-3.5 shrink-0 opacity-80" aria-hidden="true" />
                          ) : f.format === 'enc' ? (
                            <Lock
                              className={`h-3.5 w-3.5 shrink-0 ${isActive ? 'text-white' : 'text-[#000080]'}`}
                              aria-hidden="true"
                            />
                          ) : (
                            <FileCode2 className="h-3.5 w-3.5 shrink-0 opacity-80" aria-hidden="true" />
                          )}
                          <span className="truncate font-mono">{f.path}</span>
                        </span>
                        <span
                          className={`shrink-0 font-mono text-[10px] uppercase ${
                            isDirty
                              ? isActive
                                ? 'text-[#FDE68A] font-bold'
                                : 'text-[#B45309] font-bold'
                              : isActive
                                ? 'text-[#DCE8FA]'
                                : 'text-[#555555]'
                          }`}
                        >
                          {isDirty ? 'MOD' : f.format}
                        </span>
                      </button>
                    );
                  })
                ) : (
                  <div className="py-4 text-center text-xs text-[#404040]">
                    {loadingRepoTree
                      ? 'Scanning repository files...'
                      : 'No JSON, CSV, or SQL files yet. Click "+ New" to create one.'}
                  </div>
                )}
              </div>
            </div>
          </section>
        </aside>

        <div className="min-w-0 space-y-4">
          {subTab === 'tables' &&
            (activeFilePath === HOSTED_BANK_VIRTUAL_PATH && hostedBank ? (
              <HostedBankEncPanel {...hostedBank} />
            ) : activeFilePath && inferFormat(activeFilePath) === 'enc' ? (
              <EncryptedEncEditor
                encPath={activeFilePath}
                mode={mode}
                selectedRepo={selectedRepo}
                activeBranch={activeBranch}
                repoFiles={repoFiles}
                fileContents={fileContents}
                stagedChanges={stagedChanges}
                onStageVerifiedFiles={(changes, notice) => {
                  handleStageManyFiles(changes, undefined, notice);
                  setSubTab('history');
                }}
                onCommittedToGithub={async (notice) => {
                  setStagedChanges({});
                  if (selectedRepo) {
                    await loadGitHubRepoTree(selectedRepo.owner, selectedRepo.repo, activeBranch);
                  }
                  setBannerNotice(notice);
                }}
              />
            ) : (
              <GitTableEditor
                file={activeFile}
                loadingFile={loadingFile}
                onUpdateContent={handleUpdateFileContent}
                onDeleteFile={handleDeleteFile}
                onImportAsNewTable={(filename, content) => {
                  handleUpdateFileContent(filename, content);
                  setActiveFilePath(filename);
                }}
              />
            ))}

          {subTab === 'sql' && (
            <SqlConsoleView
              tables={sqlTableBundle.tables}
              stagedCount={stagedList.length}
              committing={committing}
              onExecuteSql={handleExecuteSql}
              onSaveSqlFile={(path, sqlText) => {
                const cleanPath = path.trim().endsWith('.sql') ? path.trim() : `${path.trim()}.sql`;
                handleUpdateFileContent(cleanPath, sqlText);
                setBannerNotice(`Staged ${cleanPath} for Git commit.`);
              }}
              onCommitNow={handleCommitChanges}
            />
          )}

          {subTab === 'extract' && (
            <LegacyBankExtractorPanel
              mode={mode}
              selectedRepo={selectedRepo}
              activeBranch={activeBranch}
              repoFiles={repoFiles}
              fileContents={fileContents}
              serverDatabases={serverDatabases}
              bankUnlocked={bankUnlocked}
              onExtractUnlockedBank={onExtractUnlockedBank}
              onStageFilesToGitDb={handleStageManyFiles}
            />
          )}

          {subTab === 'history' && (
            <GitHistoryView
              repoLabel={repoDisplayLabel}
              branch={activeBranch}
              mode={mode}
              stagedChanges={stagedList}
              commits={commits}
              committing={committing}
              onCommit={handleCommitChanges}
              onDiscardChange={handleDiscardChange}
              onDiscardAll={handleDiscardAll}
            />
          )}
        </div>
      </div>
    </div>
  );
}
