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
import {
  SQL_ALL_TABLES_TARGET,
  SQL_EXTERNAL_ENC_TARGET,
  SQL_HOSTED_ENC_TARGET,
  SQL_LOCAL_ENC_TARGET,
  SqlConsoleView,
  type DecryptedEncSqlEntry,
  type SqlTargetOption,
} from './SqlConsoleView.tsx';
import type { BankCompression, BankManifest, QuestionRecord } from '../shared/types.ts';
import type { ComponentProps } from 'react';
import { normalizeSourceBaseUrl } from '../lib/bankManager.ts';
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
  base64ToUint8Array,
  decryptLegacyEncryptedBank,
  encryptBankClientSide,
  resolveImmutableGitHubRawBaseUrl,
  verifyEncryptedBankRoundTrip,
} from '../lib/legacyBankExtractor.ts';
import {
  applySqlTableToRawPayload,
  pickPairedManifestPath,
  rawPayloadToSqlTable,
  sanitizeSqlTableName,
  type SqlDatasetBinding,
} from '../lib/sqlDatasetCodec.ts';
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
  openHistory?: boolean;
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
  onReplaceUnlockedPayload?: (nextRawPayload: unknown) => Promise<void>;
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
  onReplaceUnlockedPayload,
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
  const [pendingEncDirty, setPendingEncDirty] = useState<Record<string, string>>({});
  const [commitGeneration, setCommitGeneration] = useState(0);
  const [activeFilePath, setActiveFilePath] = useState<string | null>('tables/users.json');
  const [loadingFile, setLoadingFile] = useState(false);
  const [committing, setCommitting] = useState(false);

  const [sqlTargetPath, setSqlTargetPath] = useState<string>(SQL_ALL_TABLES_TARGET);
  const [loadingSqlTargetFile, setLoadingSqlTargetFile] = useState(false);
  const [hostedUnlockedPayload, setHostedUnlockedPayload] = useState<unknown>(null);
  const [decryptedEncMap, setDecryptedEncMap] = useState<
    Record<string, { entry: DecryptedEncSqlEntry; binding: SqlDatasetBinding }>
  >({});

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
    setPendingEncDirty({});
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
        setPendingEncDirty({});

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

  // Sync unlocked hosted encrypted bank payload for SQL Console whenever unlocked or mutated
  useEffect(() => {
    if (!bankUnlocked || !onExtractUnlockedBank) {
      setHostedUnlockedPayload(null);
      return;
    }
    let cancelled = false;
    onExtractUnlockedBank()
      .then((res) => {
        if (!cancelled) {
          setHostedUnlockedPayload(res.rawPayload ?? res.questions);
        }
      })
      .catch(() => {
        if (!cancelled) setHostedUnlockedPayload(null);
      });
    return () => {
      cancelled = true;
    };
  }, [
    bankUnlocked,
    onExtractUnlockedBank,
    hostedBank?.dirtyEdits,
    hostedBank?.cachedManifest?.bankVersion,
  ]);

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
      if (pendingStageRequest.openHistory) {
        setSubTab('history');
      }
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
    const datasetBindings = new Map<string, SqlDatasetBinding>();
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
          const parsedJson = JSON.parse(raw) as unknown;
          const parsed = parseJsonTable(raw);
          if (
            parsed.wrapper.mode === 'object' &&
            parsedJson &&
            typeof parsedJson === 'object' &&
            !Array.isArray(parsedJson)
          ) {
            const converted = rawPayloadToSqlTable(parsedJson, tableNameFromPath(path), path);
            if (
              converted.binding.analysis.shape.kind === 'grouped-map' ||
              converted.binding.analysis.shape.kind === 'nested-map'
            ) {
              datasetBindings.set(path, converted.binding);
              tables.push(converted.table);
              continue;
            }
          }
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

    if (bankUnlocked && hostedUnlockedPayload !== null && hostedUnlockedPayload !== undefined) {
      const hostedConverted = rawPayloadToSqlTable(
        hostedUnlockedPayload,
        'hosted_bank',
        HOSTED_BANK_VIRTUAL_PATH,
      );
      datasetBindings.set(HOSTED_BANK_VIRTUAL_PATH, hostedConverted.binding);
      tables.push(hostedConverted.table);
    }

    for (const [encTargetPath, item] of Object.entries(decryptedEncMap)) {
      datasetBindings.set(encTargetPath, item.binding);
      tables.push({
        name: item.entry.tableName,
        path: encTargetPath,
        format: 'json',
        columns: item.entry.columns,
        rows: rawPayloadToSqlTable(item.entry.rawPayload, item.entry.tableName, encTargetPath).table.rows,
      });
    }

    return { tables, wrappers, datasetBindings };
  }, [
    repoFiles,
    fileContents,
    stagedChanges,
    bankUnlocked,
    hostedUnlockedPayload,
    decryptedEncMap,
  ]);

  const sqlTargetOptions = useMemo<SqlTargetOption[]>(() => {
    const opts: SqlTargetOption[] = [];

    if (hostedBank) {
      const hostedTable = sqlTableBundle.tables.find((t) => t.path === HOSTED_BANK_VIRTUAL_PATH);
      opts.push({
        path: SQL_HOSTED_ENC_TARGET,
        label: bankUnlocked
          ? `Hosted Encrypted File (.enc) [UNLOCKED · hosted_bank · ${hostedTable?.rows.length ?? 0} rows]`
          : 'Hosted Encrypted File (.enc) [LOCKED — Master Key Required]',
        kind: 'hosted-enc',
        tableName: 'hosted_bank',
        unlocked: bankUnlocked,
        rowCount: hostedTable?.rows.length,
        dirtyCount: hostedBank.dirtyEdits,
      });
    }

    const encFiles = repoFiles.filter((f) => f.format === 'enc');
    for (const f of encFiles) {
      const dec = decryptedEncMap[f.path]?.entry;
      opts.push({
        path: f.path,
        label: dec
          ? `${f.path} [UNLOCKED · ${dec.tableName} · ${dec.rowCount} rows]`
          : `${f.path} [LOCKED .enc — Master Key]`,
        kind: 'repo-enc',
        tableName: dec?.tableName || sanitizeSqlTableName(f.path),
        unlocked: Boolean(dec),
        rowCount: dec?.rowCount,
        dirtyCount: dec?.dirtyCount,
      });
    }

    const extDec = decryptedEncMap[SQL_EXTERNAL_ENC_TARGET]?.entry;
    opts.push({
      path: SQL_EXTERNAL_ENC_TARGET,
      label: extDec
        ? `External URL (.enc) [UNLOCKED · ${extDec.tableName} · ${extDec.rowCount} rows]`
        : 'External URL (.enc + manifest.json)',
      kind: 'external-enc',
      tableName: extDec?.tableName || 'external_bank',
      unlocked: Boolean(extDec),
      rowCount: extDec?.rowCount,
      dirtyCount: extDec?.dirtyCount,
    });

    const localDec = decryptedEncMap[SQL_LOCAL_ENC_TARGET]?.entry;
    opts.push({
      path: SQL_LOCAL_ENC_TARGET,
      label: localDec
        ? `Local .enc File [UNLOCKED · ${localDec.tableName} · ${localDec.rowCount} rows]`
        : 'Local .enc File Upload (40 MB+)',
      kind: 'local-enc',
      tableName: localDec?.tableName || 'local_bank',
      unlocked: Boolean(localDec),
      rowCount: localDec?.rowCount,
      dirtyCount: localDec?.dirtyCount,
    });

    const plainPaths = new Set<string>([
      ...repoFiles.filter((f) => f.format === 'json' || f.format === 'csv').map((f) => f.path),
      ...Object.keys(stagedChanges).filter((p) => {
        const fmt = inferFormat(p);
        return (fmt === 'json' || fmt === 'csv') && stagedChanges[p].action === 'upsert';
      }),
    ]);

    for (const p of Array.from(plainPaths).sort()) {
      if (stagedChanges[p]?.action === 'delete') continue;
      const fmt = inferFormat(p) as 'json' | 'csv';
      const tbl = sqlTableBundle.tables.find((t) => t.path === p);
      opts.push({
        path: p,
        label: tbl ? `${p} (${tbl.name} · ${tbl.rows.length} rows)` : `${p} (click to load)`,
        kind: fmt,
        tableName: tbl?.name || tableNameFromPath(p),
        rowCount: tbl?.rows.length,
      });
    }

    opts.push({
      path: SQL_ALL_TABLES_TARGET,
      label: `All Loaded Tables (${sqlTableBundle.tables.length} tables)`,
      kind: 'all',
    });

    return opts;
  }, [hostedBank, bankUnlocked, repoFiles, stagedChanges, sqlTableBundle.tables, decryptedEncMap]);

  async function handleSelectSqlTargetPath(nextPath: string) {
    setSqlTargetPath(nextPath);
    if (
      nextPath === SQL_ALL_TABLES_TARGET ||
      nextPath === SQL_HOSTED_ENC_TARGET ||
      nextPath === SQL_EXTERNAL_ENC_TARGET ||
      nextPath === SQL_LOCAL_ENC_TARGET ||
      inferFormat(nextPath) === 'enc'
    ) {
      return;
    }
    if (
      mode === 'github' &&
      selectedRepo &&
      fileContents[nextPath] === undefined &&
      stagedChanges[nextPath]?.content === undefined
    ) {
      setLoadingSqlTargetFile(true);
      try {
        const file = await githubClient.readFile(
          selectedRepo.owner,
          selectedRepo.repo,
          activeBranch,
          nextPath,
        );
        setFileContents((prev) => ({ ...prev, [file.path]: file.content }));
      } catch (err) {
        setBannerError(err instanceof Error ? err.message : `Unable to load ${nextPath}.`);
      } finally {
        setLoadingSqlTargetFile(false);
      }
    }
  }

  async function handleDecryptEncForSql(params: {
    targetPath: string;
    sourceKind: 'repo' | 'url' | 'local';
    manifestPath: string;
    externalUrl: string;
    localEncBytes: Uint8Array | null;
    localManifestText: string;
    masterKeyB64: string;
    keyringJson: string;
  }): Promise<DecryptedEncSqlEntry> {
    const {
      targetPath,
      sourceKind,
      manifestPath,
      externalUrl,
      localEncBytes,
      localManifestText,
      masterKeyB64,
      keyringJson,
    } = params;

    let cipherBytes: Uint8Array | null = null;
    let manifest: BankManifest | null = null;
    let resolvedManifestPath = manifestPath;

    if (sourceKind === 'local') {
      if (!localEncBytes || !localManifestText.trim()) {
        throw new Error('Select both your local .enc file and its paired manifest.json file.');
      }
      cipherBytes = localEncBytes;
      manifest = JSON.parse(localManifestText) as BankManifest;
      resolvedManifestPath = 'manifest.json';
    } else if (sourceKind === 'url') {
      const base = await resolveImmutableGitHubRawBaseUrl(normalizeSourceBaseUrl(externalUrl));
      const manifestResp = await fetch(`${base}/manifest.json`, { cache: 'no-store' });
      if (!manifestResp.ok) {
        throw new Error(`Failed to fetch manifest.json (HTTP ${manifestResp.status}).`);
      }
      manifest = (await manifestResp.json()) as BankManifest;
      const encName = manifest.encryptedFileName || 'bank.enc';
      const encResp = await fetch(`${base}/${encName}`, { cache: 'no-store' });
      if (!encResp.ok) {
        throw new Error(`Failed to fetch ${encName} (HTTP ${encResp.status}).`);
      }
      cipherBytes = new Uint8Array(await encResp.arrayBuffer());
      resolvedManifestPath = 'manifest.json';
    } else {
      const stagedEnc = stagedChanges[targetPath];
      const stagedManifest = stagedChanges[manifestPath];
      let manifestText: string | null = stagedManifest?.content ?? fileContents[manifestPath] ?? null;

      if (stagedEnc?.content) {
        cipherBytes =
          stagedEnc.encoding === 'base64'
            ? base64ToUint8Array(stagedEnc.content)
            : new TextEncoder().encode(stagedEnc.content);
      } else if (fileContents[targetPath]) {
        cipherBytes = base64ToUint8Array(fileContents[targetPath]);
      }

      if (mode === 'github' && selectedRepo) {
        if (!manifestText) {
          const mf = await githubClient.readFile(
            selectedRepo.owner,
            selectedRepo.repo,
            activeBranch,
            manifestPath,
            'utf8',
          );
          manifestText = mf.content;
        }
        const parsedManifest = JSON.parse(manifestText) as BankManifest;
        const headSha = commits[0]?.sha;
        if (!cipherBytes && headSha) {
          const immutableRawUrl = `https://raw.githubusercontent.com/${encodeURIComponent(selectedRepo.owner)}/${encodeURIComponent(selectedRepo.repo)}/${encodeURIComponent(headSha)}/${targetPath}`;
          try {
            const r = await fetch(immutableRawUrl, { cache: 'no-store' });
            if (r.ok) {
              const candidate = new Uint8Array(await r.arrayBuffer());
              if (candidate.byteLength === parsedManifest.ciphertextBytes) {
                cipherBytes = candidate;
              }
            }
          } catch {
            // Fallback to GitHub API
          }
        }
        if (!cipherBytes) {
          const targetItem = repoFiles.find((rf) => rf.path === targetPath);
          const ef = await githubClient.readFile(
            selectedRepo.owner,
            selectedRepo.repo,
            activeBranch,
            targetPath,
            'base64',
            targetItem?.size,
          );
          cipherBytes = base64ToUint8Array(ef.content);
        }
        manifest = parsedManifest;
      } else {
        if (!cipherBytes || !manifestText) {
          throw new Error(`Could not load ${targetPath} and ${manifestPath}.`);
        }
        manifest = JSON.parse(manifestText) as BankManifest;
      }
    }

    const keyring = keyringJson.trim()
      ? (JSON.parse(keyringJson) as Record<string, string>)
      : {};
    if (!masterKeyB64.trim() && Object.keys(keyring).length === 0) {
      throw new Error(`Master key required to decrypt ${targetPath} (v${manifest.bankVersion}).`);
    }

    const decrypted = await decryptLegacyEncryptedBank({
      manifest,
      ciphertextBuffer: cipherBytes,
      masterKeyB64,
      keyring,
      allowAnyPayload: true,
    });

    const usedKey = keyring[manifest.bankVersion] || keyring.default || masterKeyB64.trim();
    const baseName =
      targetPath === SQL_EXTERNAL_ENC_TARGET
        ? manifest.encryptedFileName || 'external_bank'
        : targetPath === SQL_LOCAL_ENC_TARGET
          ? manifest.encryptedFileName || 'local_bank'
          : targetPath;
    const converted = rawPayloadToSqlTable(decrypted.rawPayload, baseName, targetPath);

    const entry: DecryptedEncSqlEntry = {
      targetPath,
      tableName: converted.table.name,
      manifestPath: resolvedManifestPath,
      manifest,
      masterKeyB64: usedKey,
      rawPayload: decrypted.rawPayload,
      rowCount: converted.table.rows.length,
      columns: converted.table.columns,
      dirtyCount: 0,
      nextVersion: `${manifest.bankVersion.replace(/-rev\d+$/, '')}-rev1`,
      compression: manifest.compression,
      reencryptedBundle: null,
      roundTripVerify: null,
    };

    setDecryptedEncMap((prev) => ({
      ...prev,
      [targetPath]: { entry, binding: converted.binding },
    }));

    return entry;
  }

  function handleLockEncForSql(targetPath: string) {
    setDecryptedEncMap((prev) => {
      const next = { ...prev };
      delete next[targetPath];
      return next;
    });
    setBannerNotice(`Cleared decrypted ${targetPath} from SQL memory.`);
  }

  async function handleReencryptEncForSql(params: {
    targetPath: string;
    nextVersion: string;
    compression: BankCompression;
    masterKeyB64: string;
  }) {
    const item = decryptedEncMap[params.targetPath];
    if (!item) throw new Error('Target encrypted file is not decrypted.');
    const keyToUse = params.masterKeyB64.trim() || item.entry.masterKeyB64;
    if (!keyToUse) throw new Error('Master key is required for re-encryption.');

    const plaintextJsonText =
      typeof item.entry.rawPayload === 'string'
        ? item.entry.rawPayload
        : JSON.stringify(item.entry.rawPayload);

    const encName =
      item.entry.manifest.encryptedFileName ||
      params.targetPath.split('/').pop() ||
      'bank.enc';

    const bundle = await encryptBankClientSide({
      plaintextJsonText,
      masterKeyB64: keyToUse,
      bankVersion: params.nextVersion.trim() || new Date().toISOString().slice(0, 10),
      compression: params.compression,
      encryptedFileName: encName,
      allowAnyPayload: true,
    });

    const verify = await verifyEncryptedBankRoundTrip({
      bundle,
      masterKeyB64: keyToUse,
      expectedPlaintextText: plaintextJsonText,
      allowAnyPayload: true,
    });

    setDecryptedEncMap((prev) => {
      const cur = prev[params.targetPath];
      if (!cur) return prev;
      return {
        ...prev,
        [params.targetPath]: {
          ...cur,
          entry: {
            ...cur.entry,
            masterKeyB64: keyToUse,
            nextVersion: bundle.manifest.bankVersion,
            compression: params.compression,
            reencryptedBundle: bundle,
            roundTripVerify: verify,
          },
        },
      };
    });
  }

  function handleStageEncForSql(targetPath: string) {
    const item = decryptedEncMap[targetPath];
    if (!item?.entry.reencryptedBundle || !item.entry.roundTripVerify) return;
    const { reencryptedBundle, manifestPath } = item.entry;
    handleStageManyFiles(
      [
        {
          path: targetPath,
          action: 'upsert',
          content: reencryptedBundle.ciphertextBase64,
          encoding: 'base64',
        },
        {
          path: manifestPath,
          action: 'upsert',
          content: reencryptedBundle.manifestJsonText,
          encoding: 'utf8',
        },
      ],
      undefined,
      `Verified decrypt & staged ${targetPath} + ${manifestPath} for Git commit.`,
    );
    setDecryptedEncMap((prev) => {
      const cur = prev[targetPath];
      if (!cur) return prev;
      return {
        ...prev,
        [targetPath]: {
          ...cur,
          entry: { ...cur.entry, dirtyCount: 0 },
        },
      };
    });
  }

  async function handlePushEncForSql(targetPath: string, commitMessage: string) {
    if (mode !== 'github' || !selectedRepo) return;
    const item = decryptedEncMap[targetPath];
    if (!item?.entry.reencryptedBundle || !item.entry.roundTripVerify) {
      throw new Error('Run Re-Encrypt & Test Decrypt before pushing to GitHub.');
    }
    const { reencryptedBundle, manifestPath } = item.entry;

    const res = await githubClient.commitChanges({
      owner: selectedRepo.owner,
      repo: selectedRepo.repo,
      branch: activeBranch,
      message:
        commitMessage.trim() ||
        `vault(sql): update ${targetPath} (${reencryptedBundle.manifest.bankVersion})`,
      changes: [
        {
          path: targetPath,
          action: 'upsert',
          content: reencryptedBundle.ciphertextBase64,
          encoding: 'base64',
        },
        {
          path: manifestPath,
          action: 'upsert',
          content: reencryptedBundle.manifestJsonText,
          encoding: 'utf8',
        },
      ],
      onProgress: (msg) => setBannerNotice(msg),
    });

    setStagedChanges({});
    setDecryptedEncMap((prev) => {
      const cur = prev[targetPath];
      if (!cur) return prev;
      return {
        ...prev,
        [targetPath]: {
          ...cur,
          entry: {
            ...cur.entry,
            manifest: reencryptedBundle.manifest,
            dirtyCount: 0,
          },
        },
      };
    });
    await loadGitHubRepoTree(selectedRepo.owner, selectedRepo.repo, activeBranch);
    setBannerNotice(
      `Decrypt-verified & pushed ${targetPath} + ${manifestPath} to ${selectedRepo.owner}/${selectedRepo.repo} (${res.commitSha.slice(0, 7)}).`,
    );
  }

  function handleDownloadEncForSql(targetPath: string, which: 'enc' | 'manifest') {
    const item = decryptedEncMap[targetPath];
    if (!item?.entry.reencryptedBundle) return;
    const { reencryptedBundle, manifestPath } = item.entry;
    const filename =
      which === 'enc'
        ? reencryptedBundle.manifest.encryptedFileName ||
          targetPath.split('/').pop() ||
          'bank.enc'
        : manifestPath.split('/').pop() || 'manifest.json';

    const blob =
      which === 'enc'
        ? new Blob([new Uint8Array(reencryptedBundle.ciphertextBytes).buffer], {
            type: 'application/octet-stream',
          })
        : new Blob([reencryptedBundle.manifestJsonText], {
            type: 'application/json;charset=utf-8',
          });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }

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

      if (path === HOSTED_BANK_VIRTUAL_PATH) {
        const binding = sqlTableBundle.datasetBindings.get(path);
        if (binding) {
          const nextRawPayload = applySqlTableToRawPayload(binding, tbl);
          setHostedUnlockedPayload(nextRawPayload);
          void onReplaceUnlockedPayload?.(nextRawPayload);
        }
        continue;
      }

      const encItem = decryptedEncMap[path];
      if (encItem) {
        const nextRawPayload = applySqlTableToRawPayload(encItem.binding, tbl);
        const reconverted = rawPayloadToSqlTable(nextRawPayload, encItem.entry.tableName, path);
        setDecryptedEncMap((prev) => {
          const cur = prev[path];
          if (!cur) return prev;
          return {
            ...prev,
            [path]: {
              binding: reconverted.binding,
              entry: {
                ...cur.entry,
                rawPayload: nextRawPayload,
                rowCount: reconverted.table.rows.length,
                columns: reconverted.table.columns,
                dirtyCount: cur.entry.dirtyCount + 1,
                reencryptedBundle: null,
                roundTripVerify: null,
              },
            },
          };
        });
        continue;
      }

      const dsBinding = sqlTableBundle.datasetBindings.get(path);
      if (dsBinding) {
        const nextRawPayload = applySqlTableToRawPayload(dsBinding, tbl);
        handleUpdateFileContent(path, `${JSON.stringify(nextRawPayload, null, 2)}\n`);
        continue;
      }

      const serialized =
        tbl.format === 'csv'
          ? serializeCsvTable(tbl.columns, tbl.rows)
          : serializeJsonTable(tbl.rows, sqlTableBundle.wrappers.get(path) || { mode: 'array' });
      handleUpdateFileContent(path, serialized);
    }

    for (const path of dropped) {
      if (
        path === HOSTED_BANK_VIRTUAL_PATH ||
        path === SQL_EXTERNAL_ENC_TARGET ||
        path === SQL_LOCAL_ENC_TARGET ||
        decryptedEncMap[path]
      ) {
        throw new Error(`DROP TABLE is disabled for encrypted container "${path}".`);
      }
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
          onProgress: (msg) => setBannerNotice(msg),
        });
        setStagedChanges({});
        setPendingEncDirty({});
        setCommitGeneration((g) => g + 1);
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
        setPendingEncDirty({});
        setCommitGeneration((g) => g + 1);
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
      setFileContents((prev) => {
        const next = { ...prev };
        delete next[path];
        return next;
      });
      void loadGitHubRepoTree(selectedRepo.owner, selectedRepo.repo, activeBranch);
    }
  }

  function handleDiscardAll() {
    setStagedChanges({});
    setPendingEncDirty({});
    setCommitGeneration((g) => g + 1);
    if (mode === 'sandbox') {
      syncFromSandbox(sandbox, activeFilePath);
    } else if (selectedRepo) {
      void loadGitHubRepoTree(selectedRepo.owner, selectedRepo.repo, activeBranch);
    }
    setBannerNotice('Discarded all uncommitted working changes.');
  }

  const stagedList = Object.values(stagedChanges);
  const unstagedEncCount = Object.keys(pendingEncDirty).filter((p) => !stagedChanges[p]).length;
  const hostedDirtyCount = hostedBank?.dirtyEdits ? 1 : 0;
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
            onClick={() => {
              if (
                activeFilePath &&
                (activeFilePath === HOSTED_BANK_VIRTUAL_PATH ||
                  inferFormat(activeFilePath) === 'enc' ||
                  inferFormat(activeFilePath) === 'json' ||
                  inferFormat(activeFilePath) === 'csv')
              ) {
                void handleSelectSqlTargetPath(activeFilePath);
              }
              setSubTab('sql');
            }}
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
          {stagedList.length > 0 ? (
            <button
              type="button"
              onClick={() => setSubTab('history')}
              className="db-btn-primary inline-flex items-center gap-1.5 px-3 py-1 text-xs font-bold whitespace-nowrap"
            >
              <GitCommitHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
              Review &amp; Commit ({stagedList.length})
            </button>
          ) : (unstagedEncCount > 0 || hostedDirtyCount > 0) && (
            <button
              type="button"
              onClick={() => {
                if (hostedDirtyCount > 0 && hostedBank) {
                  hostedBank.onOpenSaveEncryptedModal();
                } else {
                  const dirtyEncPath = Object.keys(pendingEncDirty).find((p) => !stagedChanges[p]);
                  if (dirtyEncPath) {
                    setActiveFilePath(dirtyEncPath);
                    setSubTab('tables');
                  }
                }
              }}
              className="db-btn-primary inline-flex items-center gap-1.5 px-3 py-1 text-xs font-bold whitespace-nowrap"
            >
              <GitCommitHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
              Unsaved .enc Changes — Encrypt &amp; Commit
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
        <div className="db-sunken border-[#000080] bg-white px-3 py-2 text-xs font-medium text-[#000080]">
          {bannerNotice}
        </div>
      )}

      {bannerError && (
        <div role="alert" className="db-sunken border-[#800000] bg-white px-3 py-2 text-xs font-medium text-[#800000]">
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
                      if (f.size <= 35_000_000) {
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
                          `${f.name} is ${(f.size / (1024 * 1024)).toFixed(1)} MB — use "Local .enc File" in the .enc editor to load it along with manifest.json.`,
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
                        Encrypted File (.enc)
                      </span>
                    </span>
                    <span
                      className={`shrink-0 font-mono text-[10px] font-bold uppercase ${
                        activeFilePath === HOSTED_BANK_VIRTUAL_PATH
                          ? 'text-white'
                          : hostedBank.dirtyEdits > 0 || hostedBank.phase === 'unlocked'
                            ? 'text-[#000080]'
                            : 'text-[#404040]'
                      }`}
                    >
                      {hostedBank.dirtyEdits > 0
                        ? `MOD (${hostedBank.dirtyEdits})`
                        : hostedBank.phase === 'unlocked'
                          ? 'OPEN'
                          : 'ENC'}
                    </span>
                  </button>
                )}

                {dataAndSqlFiles.length > 0 ? (
                  dataAndSqlFiles.map((f) => {
                    const isActive = activeFilePath === f.path;
                    const isDirty = Boolean(stagedChanges[f.path] || pendingEncDirty[f.path]);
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
                                ? 'text-white font-bold'
                                : 'text-[#000080] font-bold'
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
          {activeFilePath && inferFormat(activeFilePath) === 'enc' && (
            <div className={subTab === 'tables' ? 'space-y-4' : 'hidden'}>
              <EncryptedEncEditor
                encPath={activeFilePath}
                mode={mode}
                selectedRepo={selectedRepo}
                activeBranch={activeBranch}
                latestCommitSha={commits[0]?.sha || null}
                repoFiles={repoFiles}
                fileContents={fileContents}
                stagedChanges={stagedChanges}
                committing={committing}
                commitGeneration={commitGeneration}
                onStageVerifiedFiles={(changes, notice) => {
                  handleStageManyFiles(changes, undefined, notice);
                  setSubTab('history');
                }}
                onAutoStageVerifiedFiles={(changes, notice) => {
                  handleStageManyFiles(changes, undefined, notice);
                }}
                onDirtyStateChange={(dirty, summary) => {
                  setPendingEncDirty((prev) => {
                    if (dirty && summary) {
                      if (prev[activeFilePath] === summary) return prev;
                      return { ...prev, [activeFilePath]: summary };
                    }
                    if (!(activeFilePath in prev)) return prev;
                    const next = { ...prev };
                    delete next[activeFilePath];
                    return next;
                  });
                }}
                onCommitNow={handleCommitChanges}
                onOpenHistory={() => setSubTab('history')}
                onCommittedToGithub={async (notice) => {
                  setStagedChanges({});
                  setPendingEncDirty({});
                  setCommitGeneration((g) => g + 1);
                  if (selectedRepo) {
                    await loadGitHubRepoTree(selectedRepo.owner, selectedRepo.repo, activeBranch);
                  }
                  setBannerNotice(notice);
                }}
                onOpenSqlWithDecrypted={(data) => {
                  const converted = rawPayloadToSqlTable(
                    data.rawPayload,
                    data.encPath,
                    data.encPath,
                  );
                  const entry: DecryptedEncSqlEntry = {
                    targetPath: data.encPath,
                    tableName: converted.table.name,
                    manifestPath: data.manifestPath,
                    manifest: data.manifest,
                    masterKeyB64: data.masterKeyB64,
                    rawPayload: data.rawPayload,
                    rowCount: converted.table.rows.length,
                    columns: converted.table.columns,
                    dirtyCount: 0,
                    nextVersion: `${data.manifest.bankVersion.replace(/-rev\d+$/, '')}-rev1`,
                    compression: data.manifest.compression,
                    reencryptedBundle: null,
                    roundTripVerify: null,
                  };
                  setDecryptedEncMap((prev) => ({
                    ...prev,
                    [data.encPath]: { entry, binding: converted.binding },
                  }));
                  setSqlTargetPath(data.encPath);
                  setSubTab('sql');
                }}
              />
            </div>
          )}

          {subTab === 'tables' &&
            (activeFilePath === HOSTED_BANK_VIRTUAL_PATH && hostedBank ? (
              <HostedBankEncPanel
                {...hostedBank}
                onOpenSqlConsole={() => {
                  setSqlTargetPath(SQL_HOSTED_ENC_TARGET);
                  setSubTab('sql');
                }}
              />
            ) : activeFilePath && inferFormat(activeFilePath) === 'enc' ? null : (
              <GitTableEditor
                file={activeFile}
                loadingFile={loadingFile}
                mode={mode}
                committing={committing}
                onUpdateContent={handleUpdateFileContent}
                onDeleteFile={handleDeleteFile}
                onImportAsNewTable={(filename, content) => {
                  handleUpdateFileContent(filename, content);
                  setActiveFilePath(filename);
                }}
                onCommitNow={handleCommitChanges}
                onOpenHistory={() => setSubTab('history')}
              />
            ))}

          {subTab === 'sql' && (
            <SqlConsoleView
              tables={sqlTableBundle.tables}
              targetPath={sqlTargetPath}
              onChangeTargetPath={(nextPath) => void handleSelectSqlTargetPath(nextPath)}
              targetOptions={sqlTargetOptions}
              loadingTargetFile={loadingSqlTargetFile}
              stagedCount={stagedList.length}
              committing={committing}
              mode={mode}
              selectedRepo={selectedRepo}
              activeBranch={activeBranch}
              repoFiles={repoFiles}
              fileContents={fileContents}
              stagedChanges={stagedChanges}
              decryptedEncMap={Object.fromEntries(
                Object.entries(decryptedEncMap).map(([k, v]) => [k, v.entry]),
              )}
              hostedBankInfo={
                hostedBank
                  ? {
                      setupStatus: hostedBank.setupStatus,
                      unlocked: bankUnlocked,
                      dirtyEdits: hostedBank.dirtyEdits,
                      sourceUrl: hostedBank.sourceUrl,
                      serverDatabases: hostedBank.serverDatabases,
                      cachedManifest: hostedBank.cachedManifest,
                      onUnlockPassphrase: hostedBank.onUnlockPassphrase,
                      onDirectMasterKeyUnlock: hostedBank.onDirectMasterKeyUnlock,
                      onOpenSaveEncryptedModal: hostedBank.onOpenSaveEncryptedModal,
                      onLockSession: hostedBank.onLockSession,
                    }
                  : undefined
              }
              onDecryptEncTarget={handleDecryptEncForSql}
              onLockEncTarget={handleLockEncForSql}
              onReencryptEncTarget={handleReencryptEncForSql}
              onStageEncTarget={handleStageEncForSql}
              onPushEncTargetToGithub={handlePushEncForSql}
              onDownloadEncTarget={handleDownloadEncForSql}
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
