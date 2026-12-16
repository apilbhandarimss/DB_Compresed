import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  ArrowDownUp,
  ChevronLeft,
  ChevronRight,
  Columns,
  Database,
  Eye,
  EyeOff,
  FileArchive,
  FileText,
  GitCommitHorizontal,
  KeyRound,
  LayoutGrid,
  Lock,
  Plus,
  Search,
  ShieldCheck,
  Table2,
  Terminal,
  Trash2,
  Unlock,
} from 'lucide-react';
import {
  formatAutoCellDisplay,
  parseAutoCellInput,
} from '../lib/autoDatasetDetector.ts';
import { bankManager, type DownloadProgress } from '../lib/bankManager.ts';
import { parseLegacyEnvText } from '../lib/legacyBankExtractor.ts';
import { githubClient, type RepoSummary, type RepoTreeItem } from '../lib/githubClient.ts';
import type {
  BankManifest,
  CachePhase,
  CacheStats,
  QuestionRecord,
  SetupStatusResponse,
} from '../shared/types.ts';
import type {
  AutoRowsQueryResult,
  QuestionSortField,
  QueryResult,
  WorkerDatasetMeta,
  WorkerFacets,
} from '../workers/bankDecryptWorker.ts';
import { QuestionCard } from './QuestionCard.tsx';
import { QuestionEditorModal, type QuestionEditorFacets } from './QuestionEditorModal.tsx';
import { QuestionTableView } from './QuestionTableView.tsx';

export interface HostedDirectUnlockRequest {
  sourceType: 'url' | 'repo';
  sourceUrl: string;
  repoOwner: string;
  repoName: string;
  branch: string;
  manifestPath: string;
  encPath: string;
  masterKeyB64: string;
  keyring?: Record<string, string>;
}

interface HostedBankEncPanelProps {
  setupStatus: SetupStatusResponse | null;
  cacheStats: CacheStats;
  phase: CachePhase;
  downloadProgress: DownloadProgress;
  sourceUrl: string;
  serverDatabases: Array<{ id: string; githubUrl: string }>;
  errorMessage: string | null;
  noticeMessage: string | null;
  facets: WorkerFacets | null;
  datasetMeta: WorkerDatasetMeta | null;
  queryResult: QueryResult | null;
  search: string;
  exam: string;
  subject: string;
  chapter: string;
  difficulty: string;
  language: string;
  sortBy: QuestionSortField;
  sortDir: 'asc' | 'desc';
  page: number;
  pageSize: number;
  dirtyEdits: number;
  cachedManifest: BankManifest | null;
  onChangeSearch: (v: string) => void;
  onChangeExam: (v: string) => void;
  onChangeSubject: (v: string) => void;
  onChangeChapter: (v: string) => void;
  onChangeDifficulty: (v: string) => void;
  onChangeLanguage: (v: string) => void;
  onChangeSort: (field: QuestionSortField) => void;
  onChangePage: (p: number) => void;
  onChangePageSize: (ps: number) => void;
  onUnlockPassphrase: (userId: string, passphrase: string) => Promise<void>;
  onDirectMasterKeyUnlock: (req: HostedDirectUnlockRequest) => Promise<void>;
  onLockSession: () => Promise<void>;
  onOpenAddQuestion: () => void;
  onOpenEditQuestion: (q: QuestionRecord) => void;
  onDeleteQuestion: (q: QuestionRecord) => Promise<void>;
  onOpenSaveEncryptedModal: () => void;
  onExtractUnlockedToGitDb: () => Promise<void>;
  onDatasetMutatedFromAutoTable: (facets: WorkerFacets, meta: WorkerDatasetMeta, notice: string) => void;
  onOpenSqlConsole?: () => void;
}

type UnlockedViewMode = 'auto-table' | 'questions-cards' | 'questions-table';
type LockUnlockTab = 'masterkey' | 'passphrase';

function formatBytesShort(bytes: number): string {
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function HostedBankEncPanel({
  setupStatus,
  cacheStats,
  phase,
  downloadProgress,
  sourceUrl,
  serverDatabases,
  errorMessage,
  noticeMessage,
  facets,
  datasetMeta,
  queryResult,
  search,
  exam,
  subject,
  chapter,
  difficulty,
  language,
  sortBy,
  sortDir,
  page,
  pageSize,
  dirtyEdits,
  cachedManifest,
  onChangeSearch,
  onChangeExam,
  onChangeSubject,
  onChangeChapter,
  onChangeDifficulty,
  onChangeLanguage,
  onChangeSort,
  onChangePage,
  onChangePageSize,
  onUnlockPassphrase,
  onDirectMasterKeyUnlock,
  onLockSession,
  onOpenAddQuestion,
  onOpenEditQuestion,
  onDeleteQuestion,
  onOpenSaveEncryptedModal,
  onExtractUnlockedToGitDb,
  onDatasetMutatedFromAutoTable,
  onOpenSqlConsole,
}: HostedBankEncPanelProps) {
  // Always land on Auto-Detected Data Table first when unlocked, then let user click "Load Questions" if detected
  const [unlockedView, setUnlockedView] = useState<UnlockedViewMode>('auto-table');

  // Worker-backed Auto-Table state
  const [autoSearch, setAutoSearch] = useState('');
  const [autoSortCol, setAutoSortCol] = useState<string | null>(null);
  const [autoSortDesc, setAutoSortDesc] = useState(false);
  const [autoPage, setAutoPage] = useState(1);
  const [autoPageSize, setAutoPageSize] = useState(25);
  const [autoResult, setAutoResult] = useState<AutoRowsQueryResult | null>(null);
  const [editingCell, setEditingCell] = useState<{ rowIdx: number; col: string } | null>(null);
  const [editingValue, setEditingValue] = useState('');
  const [showAddCol, setShowAddCol] = useState(false);
  const [newColName, setNewColName] = useState('');
  const [autoBusy, setAutoBusy] = useState(false);
  const [localErr, setLocalErr] = useState<string | null>(null);

  // Locked panel forms — always prompt for Master Key per manifest.json
  const [unlockTab, setUnlockTab] = useState<LockUnlockTab>('masterkey');
  const [userId, setUserId] = useState('client-01');
  const [passphrase, setPassphrase] = useState('');
  const [lockBusy, setLockBusy] = useState(false);
  const [lockError, setLockError] = useState<string | null>(null);

  // Direct master-key unlock form
  const [directSourceType, setDirectSourceType] = useState<'url' | 'repo'>('url');
  const [directUrl, setDirectUrl] = useState(sourceUrl || '');
  const [directMasterKey, setDirectMasterKey] = useState('');
  const [showDirectKey, setShowDirectKey] = useState(false);
  const [directKeyring, setDirectKeyring] = useState('');
  const [directEnvPaste, setDirectEnvPaste] = useState('');
  const [inspectedManifest, setInspectedManifest] = useState<BankManifest | null>(null);
  const [inspectingManifest, setInspectingManifest] = useState(false);
  const [repoConnected, setRepoConnected] = useState(false);
  const [repos, setRepos] = useState<RepoSummary[]>([]);
  const [selectedRepoFull, setSelectedRepoFull] = useState('');
  const [repoBranch, setRepoBranch] = useState('main');
  const [repoTreeFiles, setRepoTreeFiles] = useState<RepoTreeItem[]>([]);
  const [repoManifestPath, setRepoManifestPath] = useState('dist-bank/manifest.json');
  const [repoEncPath, setRepoEncPath] = useState('dist-bank/bank.enc');

  useEffect(() => {
    if (!setupStatus?.passphraseConfigured && unlockTab === 'passphrase') {
      setUnlockTab('masterkey');
    }
  }, [setupStatus?.passphraseConfigured, unlockTab]);

  useEffect(() => {
    if (!directUrl && sourceUrl) {
      setDirectUrl(sourceUrl);
    }
  }, [sourceUrl, directUrl]);

  // Clear entered master key whenever target encrypted file changes
  useEffect(() => {
    setDirectMasterKey('');
    setInspectedManifest(null);
    setLockError(null);
  }, [directSourceType, directUrl, selectedRepoFull, repoEncPath, repoManifestPath]);

  // Reset to Auto Data Table whenever freshly unlocked or dataset changes
  useEffect(() => {
    if (phase === 'unlocked') {
      setUnlockedView('auto-table');
      setAutoPage(1);
      setAutoSearch('');
      setAutoSortCol(null);
      setAutoSortDesc(false);
    }
  }, [phase, cachedManifest?.bankVersion]);

  const refreshAutoRows = useCallback(async () => {
    if (phase !== 'unlocked' || !datasetMeta) return;
    try {
      const res = await bankManager.queryAutoRows({
        search: autoSearch,
        sortCol: autoSortCol,
        sortDesc: autoSortDesc,
        page: autoPage,
        pageSize: autoPageSize,
      });
      setAutoResult(res);
    } catch (err) {
      setLocalErr(err instanceof Error ? err.message : 'Unable to query auto-detected table.');
    }
  }, [phase, datasetMeta, autoSearch, autoSortCol, autoSortDesc, autoPage, autoPageSize]);

  useEffect(() => {
    void refreshAutoRows();
  }, [refreshAutoRows]);

  useEffect(() => {
    if (unlockTab !== 'masterkey' || directSourceType !== 'repo') return;
    let cancelled = false;
    githubClient
      .getAuthStatus()
      .then(async (st) => {
        if (cancelled) return;
        setRepoConnected(st.connected);
        if (st.connected && repos.length === 0) {
          const list = await githubClient.listRepos();
          if (cancelled) return;
          setRepos(list);
          if (list.length > 0 && !selectedRepoFull) {
            setSelectedRepoFull(`${list[0].owner}/${list[0].name}`);
            setRepoBranch(list[0].defaultBranch);
          }
        }
      })
      .catch(() => {
        if (!cancelled) setRepoConnected(false);
      });
    return () => {
      cancelled = true;
    };
  }, [unlockTab, directSourceType]);

  useEffect(() => {
    if (!selectedRepoFull || directSourceType !== 'repo') return;
    const [owner, repo] = selectedRepoFull.split('/');
    if (!owner || !repo) return;
    let cancelled = false;
    githubClient
      .getRepoTree(owner, repo, repoBranch || undefined)
      .then((overview) => {
        if (cancelled) return;
        setRepoTreeFiles(overview.files);
        const enc = overview.files.find((f) => f.path.toLowerCase().endsWith('.enc'));
        const mf = overview.files.find((f) => f.path.toLowerCase().endsWith('manifest.json'));
        if (enc) setRepoEncPath(enc.path);
        if (mf) setRepoManifestPath(mf.path);
      })
      .catch(() => {
        if (!cancelled) setRepoTreeFiles([]);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedRepoFull, repoBranch, directSourceType]);

  const availableChapters = useMemo(() => {
    if (subject !== 'all' && facets?.chaptersBySubject[subject]) {
      return facets.chaptersBySubject[subject];
    }
    return facets?.allChapters || [];
  }, [facets, subject]);

  const displayColumns = useMemo(
    () => (datasetMeta ? [...datasetMeta.groupColumns, ...datasetMeta.columns] : []),
    [datasetMeta],
  );

  async function handleSaveAutoCell(originalIndex: number, col: string, prevValue: unknown) {
    setAutoBusy(true);
    setLocalErr(null);
    try {
      const nextVal = parseAutoCellInput(editingValue, prevValue);
      const res = await bankManager.updateAutoCell(originalIndex, col, nextVal);
      setEditingCell(null);
      onDatasetMutatedFromAutoTable(
        res.facets,
        res.datasetMeta,
        `Updated field "${col}" on row #${originalIndex + 1} in memory. Click "Re-Encrypt & Save" to persist.`,
      );
      await refreshAutoRows();
    } catch (err) {
      setLocalErr(err instanceof Error ? err.message : 'Failed to update cell.');
    } finally {
      setAutoBusy(false);
    }
  }

  async function handleAddAutoRow() {
    setAutoBusy(true);
    setLocalErr(null);
    try {
      const res = await bankManager.addAutoRow();
      onDatasetMutatedFromAutoTable(
        res.facets,
        res.datasetMeta,
        'Added new blank row in memory.',
      );
      await refreshAutoRows();
    } catch (err) {
      setLocalErr(err instanceof Error ? err.message : 'Failed to add row.');
    } finally {
      setAutoBusy(false);
    }
  }

  async function handleAddAutoColumn() {
    const col = newColName.trim();
    if (!col || col.startsWith('_') || datasetMeta?.columns.includes(col)) return;
    setAutoBusy(true);
    setLocalErr(null);
    try {
      const res = await bankManager.addAutoColumn(col);
      setNewColName('');
      setShowAddCol(false);
      onDatasetMutatedFromAutoTable(
        res.facets,
        res.datasetMeta,
        `Added field "${col}" across records in memory.`,
      );
      await refreshAutoRows();
    } catch (err) {
      setLocalErr(err instanceof Error ? err.message : 'Failed to add column.');
    } finally {
      setAutoBusy(false);
    }
  }

  async function handleDeleteAutoRow(originalIndex: number) {
    setAutoBusy(true);
    setLocalErr(null);
    try {
      const res = await bankManager.deleteAutoRow(originalIndex);
      onDatasetMutatedFromAutoTable(
        res.facets,
        res.datasetMeta,
        `Deleted row #${originalIndex + 1} from memory.`,
      );
      await refreshAutoRows();
    } catch (err) {
      setLocalErr(err instanceof Error ? err.message : 'Failed to delete row.');
    } finally {
      setAutoBusy(false);
    }
  }

  async function handleInspectManifest() {
    setInspectingManifest(true);
    setLockError(null);
    try {
      if (directSourceType === 'url') {
        const target = directUrl.trim();
        if (!target) throw new Error('Enter a distribution base URL first.');
        const manifest = await bankManager.fetchRemoteManifest(target);
        setInspectedManifest(manifest);
      } else {
        const [owner, repo] = selectedRepoFull.split('/');
        if (!owner || !repo) throw new Error('Select a connected GitHub repository first.');
        if (!repoManifestPath.trim()) throw new Error('Enter the paired manifest.json path.');
        const mf = await githubClient.readFile(
          owner,
          repo,
          repoBranch || 'main',
          repoManifestPath.trim(),
          'utf8',
        );
        const manifest = JSON.parse(mf.content) as BankManifest;
        if (!manifest.bankVersion || !manifest.ivB64) {
          throw new Error('Selected manifest.json is missing required cryptographic fields.');
        }
        setInspectedManifest(manifest);
      }
    } catch (err) {
      setInspectedManifest(null);
      setLockError(err instanceof Error ? err.message : 'Unable to read manifest.json.');
    } finally {
      setInspectingManifest(false);
    }
  }

  async function handlePassphraseSubmit(e: FormEvent) {
    e.preventDefault();
    setLockBusy(true);
    setLockError(null);
    try {
      await onUnlockPassphrase(userId.trim() || 'client-01', passphrase);
    } catch (err) {
      setLockError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setLockBusy(false);
    }
  }

  async function handleDirectUnlockSubmit(e: FormEvent) {
    e.preventDefault();
    setLockBusy(true);
    setLockError(null);
    try {
      const parsedRing = directKeyring.trim()
        ? (JSON.parse(directKeyring) as Record<string, string>)
        : undefined;
      const [owner, repo] = selectedRepoFull.split('/');
      await onDirectMasterKeyUnlock({
        sourceType: directSourceType,
        sourceUrl: directUrl.trim(),
        repoOwner: owner || '',
        repoName: repo || '',
        branch: repoBranch || 'main',
        manifestPath: repoManifestPath,
        encPath: repoEncPath,
        masterKeyB64: directMasterKey.trim(),
        keyring: parsedRing,
      });
    } catch (err) {
      setLockError(err instanceof Error ? err.message : 'Direct unlock failed.');
    } finally {
      setLockBusy(false);
    }
  }

  const activeManifestPreview = useMemo(() => {
    if (inspectedManifest) return inspectedManifest;
    if (
      directSourceType === 'url' &&
      cachedManifest &&
      directUrl.trim() &&
      cacheStats.sourceUrl === directUrl.trim()
    ) {
      return cachedManifest;
    }
    return null;
  }, [inspectedManifest, directSourceType, cachedManifest, directUrl, cacheStats.sourceUrl]);

  return (
    <div className="space-y-4">
      {/* Encrypted .enc Fetch & Unlock Bar */}
      <div className="db-panel overflow-hidden">
        <div className="db-titlebar-muted flex flex-wrap items-center justify-between gap-2 px-3 py-1.5">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <Database className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <h2 className="truncate font-mono text-xs font-bold">
              Encrypted Database (.enc) — Manifest &amp; Master Key Unlock
            </h2>
            <span className="border border-white/40 bg-black/20 px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase">
              {phase === 'unlocked'
                ? `UNLOCKED${cachedManifest?.bankVersion ? ` · v${cachedManifest.bankVersion}` : ''}`
                : cacheStats.hasCachedBank
                  ? `CACHED${cacheStats.cachedVersion ? ` · v${cacheStats.cachedVersion}` : ''}`
                  : 'LOCKED'}
            </span>
            {dirtyEdits > 0 && (
              <span className="border border-[#000080] bg-white px-1.5 py-0.5 font-mono text-[10px] font-bold text-[#000080]">
                CHANGED ({dirtyEdits})
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            {phase === 'unlocked' && (
              <>
                <button
                  type="button"
                  onClick={onOpenSaveEncryptedModal}
                  className={`inline-flex items-center gap-1 px-2.5 py-0.5 text-[11px] font-bold whitespace-nowrap ${
                    dirtyEdits > 0 ? 'db-btn-primary' : 'db-btn'
                  }`}
                >
                  <Lock className="h-3 w-3" aria-hidden="true" />
                  Re-Encrypt &amp; Save
                </button>
                {onOpenSqlConsole && (
                  <button
                    type="button"
                    onClick={onOpenSqlConsole}
                    className="db-btn inline-flex items-center gap-1 px-2.5 py-0.5 text-[11px] font-bold text-[#000080] whitespace-nowrap"
                  >
                    <Terminal className="h-3 w-3" aria-hidden="true" />
                    SQL Console
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void onExtractUnlockedToGitDb()}
                  className="db-btn inline-flex items-center gap-1 px-2.5 py-0.5 text-[11px] font-semibold text-[#000080] whitespace-nowrap"
                >
                  <FileArchive className="h-3 w-3" aria-hidden="true" />
                  Extract to Git Tables
                </button>
                <button
                  type="button"
                  onClick={() => void onLockSession()}
                  className="db-btn inline-flex items-center gap-1 px-2.5 py-0.5 text-[11px] font-semibold whitespace-nowrap"
                >
                  <Lock className="h-3 w-3" aria-hidden="true" />
                  Lock
                </button>
              </>
            )}
          </div>
        </div>

        <div className="p-3 text-xs space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[#222222]">
            <span>
              Source: <code className="font-mono font-bold text-black">{sourceUrl || '(none)'}</code>
              {datasetMeta && (
                <>
                  {' · '}Shape: <code className="font-mono">{datasetMeta.shapeKind}</code>
                  {' · '}
                  <span className="font-mono font-bold tabular-nums">
                    {datasetMeta.totalRows.toLocaleString()}
                  </span>{' '}
                  records
                </>
              )}
            </span>

            {(phase === 'downloading' || phase === 'verifying' || phase === 'decrypting') && (
              <span className="font-mono font-bold text-[#000080] tabular-nums">
                {phase.toUpperCase()} {downloadProgress.percent > 0 ? `(${downloadProgress.percent}%)` : ''}
              </span>
            )}
          </div>

          {phase === 'unlocked' && dirtyEdits > 0 && (
            <div className="db-sunken flex flex-wrap items-center justify-between gap-2 border-[#000080] bg-white px-3 py-2 text-xs">
              <div className="flex items-center gap-2 font-bold text-[#000080]">
                <GitCommitHorizontal className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>
                  CHANGED: {dirtyEdits} in-memory edit{dirtyEdits === 1 ? '' : 's'} ready to re-encrypt, verify &amp; commit/push.
                </span>
              </div>
              <button
                type="button"
                onClick={onOpenSaveEncryptedModal}
                className="db-btn-primary inline-flex items-center gap-1.5 px-3 py-1 text-xs font-bold whitespace-nowrap"
              >
                <GitCommitHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                Re-Encrypt, Commit &amp; Push
              </button>
            </div>
          )}

          {noticeMessage && (
            <div className="db-sunken border-[#000080] bg-white px-3 py-2 text-xs font-medium text-[#000080]">
              {noticeMessage}
            </div>
          )}
          {(errorMessage || localErr || lockError) && (
            <div role="alert" className="db-sunken border-[#800000] bg-white px-3 py-2 text-xs font-medium text-[#800000]">
              {localErr || lockError || errorMessage}
            </div>
          )}
        </div>
      </div>

      {/* LOCKED VIEW: Always ask for Master Key according to manifest.json (zero autofetch) */}
      {phase !== 'unlocked' ? (
        <div className="db-panel overflow-hidden text-xs">
          <div className="db-titlebar-muted flex items-center gap-2 px-3 py-1.5 font-bold">
            <Unlock className="h-3.5 w-3.5" aria-hidden="true" />
            Decrypt Encrypted File with Master Key (per manifest.json)
          </div>

          <div className="space-y-4 p-4">
            {setupStatus?.passphraseConfigured && (
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => setUnlockTab('masterkey')}
                  className={`px-3 py-1 font-semibold ${
                    unlockTab === 'masterkey' ? 'db-btn-primary' : 'db-btn'
                  }`}
                >
                  Master Key (manifest.json)
                </button>
                <button
                  type="button"
                  onClick={() => setUnlockTab('passphrase')}
                  className={`px-3 py-1 font-semibold ${
                    unlockTab === 'passphrase' ? 'db-btn-primary' : 'db-btn'
                  }`}
                >
                  Passphrase Session (42h)
                </button>
              </div>
            )}

            {unlockTab === 'passphrase' && setupStatus?.passphraseConfigured && (
              <form onSubmit={handlePassphraseSubmit} className="db-group space-y-3 p-3.5 max-w-md">
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label htmlFor="hosted-uid" className="block font-bold">Client ID</label>
                    <input
                      id="hosted-uid"
                      type="text"
                      value={userId}
                      onChange={(e) => setUserId(e.target.value)}
                      className="db-input mt-1 w-full px-2.5 py-1.5 font-mono"
                    />
                  </div>
                  <div>
                    <label htmlFor="hosted-pass" className="block font-bold">Access Passphrase</label>
                    <input
                      id="hosted-pass"
                      type="password"
                      required
                      value={passphrase}
                      onChange={(e) => setPassphrase(e.target.value)}
                      className="db-input mt-1 w-full px-2.5 py-1.5"
                    />
                  </div>
                </div>
                <button type="submit" disabled={lockBusy} className="db-btn-primary inline-flex items-center gap-1.5 px-4 py-1.5 font-bold">
                  <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                  {lockBusy ? 'Authorizing...' : 'Unlock 42-Hour Session'}
                </button>
              </form>
            )}

            {unlockTab === 'masterkey' && (
              <form onSubmit={handleDirectUnlockSubmit} className="db-group space-y-3 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => setDirectSourceType('url')}
                      className={`px-2.5 py-1 font-semibold ${directSourceType === 'url' ? 'db-btn-primary' : 'db-btn'}`}
                    >
                      Raw GitHub / CDN URL
                    </button>
                    <button
                      type="button"
                      onClick={() => setDirectSourceType('repo')}
                      className={`px-2.5 py-1 font-semibold ${directSourceType === 'repo' ? 'db-btn-primary' : 'db-btn'}`}
                    >
                      GitHub Repo (.enc)
                    </button>
                  </div>

                  <button
                    type="button"
                    disabled={inspectingManifest}
                    onClick={() => void handleInspectManifest()}
                    className="db-btn inline-flex items-center gap-1.5 px-3 py-1 font-bold text-[#000080] whitespace-nowrap"
                  >
                    <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                    {inspectingManifest ? 'Reading manifest.json...' : 'Load manifest.json'}
                  </button>
                </div>

                {directSourceType === 'url' ? (
                  <div className="space-y-2">
                    {serverDatabases.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-bold">Configured Links:</span>
                        {serverDatabases.map((db) => (
                          <button
                            key={db.id}
                            type="button"
                            onClick={() => setDirectUrl(db.githubUrl)}
                            className={`px-2 py-0.5 font-mono text-[11px] ${
                              directUrl === db.githubUrl ? 'db-btn-primary' : 'db-btn'
                            }`}
                          >
                            {db.id}
                          </button>
                        ))}
                      </div>
                    )}
                    <div>
                      <label htmlFor="direct-enc-url" className="block font-bold">
                        Encrypted Distribution Base URL
                      </label>
                      <input
                        id="direct-enc-url"
                        type="text"
                        required
                        value={directUrl}
                        onChange={(e) => setDirectUrl(e.target.value)}
                        placeholder="https://raw.githubusercontent.com/org/repo/main/dist-bank"
                        className="db-input mt-1 w-full px-2.5 py-1.5 font-mono"
                      />
                    </div>
                  </div>
                ) : !repoConnected ? (
                  <p className="text-[#404040]">
                    Sign in to GitHub in the left &ldquo;GitHub Repo Connection&rdquo; panel to pick private or public repo <code className="font-mono">.enc</code> files.
                  </p>
                ) : (
                  <div className="grid gap-3 sm:grid-cols-3">
                    <div>
                      <label className="block font-bold">Repository</label>
                      <select
                        value={selectedRepoFull}
                        onChange={(e) => setSelectedRepoFull(e.target.value)}
                        className="db-input mt-1 w-full px-2 py-1.5 font-mono"
                      >
                        {repos.map((r) => (
                          <option key={r.fullName} value={r.fullName}>{r.fullName}</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block font-bold">.enc File</label>
                      <input
                        type="text"
                        value={repoEncPath}
                        onChange={(e) => setRepoEncPath(e.target.value)}
                        list="hosted-enc-paths"
                        className="db-input mt-1 w-full px-2 py-1.5 font-mono"
                      />
                      <datalist id="hosted-enc-paths">
                        {repoTreeFiles.filter((f) => f.path.endsWith('.enc')).map((f) => (
                          <option key={f.path} value={f.path} />
                        ))}
                      </datalist>
                    </div>
                    <div>
                      <label className="block font-bold">Paired manifest.json</label>
                      <input
                        type="text"
                        value={repoManifestPath}
                        onChange={(e) => setRepoManifestPath(e.target.value)}
                        list="hosted-manifest-paths"
                        className="db-input mt-1 w-full px-2 py-1.5 font-mono"
                      />
                      <datalist id="hosted-manifest-paths">
                        {repoTreeFiles.filter((f) => f.path.endsWith('.json')).map((f) => (
                          <option key={f.path} value={f.path} />
                        ))}
                      </datalist>
                    </div>
                  </div>
                )}

                {activeManifestPreview ? (
                  <div className="db-sunken p-2.5 font-mono text-[11px] text-black space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-2 font-sans text-xs font-bold text-[#000080]">
                      <span>Manifest Inspected — Key Requirements</span>
                      <span>version: {activeManifestPreview.bankVersion}</span>
                    </div>
                    <div className="grid gap-1 sm:grid-cols-2">
                      <div>File: <strong>{activeManifestPreview.encryptedFileName || 'bank.enc'}</strong></div>
                      <div>Cipher: <strong>{activeManifestPreview.algorithm} · {activeManifestPreview.compression}</strong></div>
                      <div>Size: <strong>{formatBytesShort(activeManifestPreview.plaintextBytes)} raw / {formatBytesShort(activeManifestPreview.ciphertextBytes)} enc</strong></div>
                      <div className="truncate">SHA-256: <strong>{activeManifestPreview.ciphertextSha256.slice(0, 18)}…</strong></div>
                    </div>
                  </div>
                ) : (
                  <div className="db-sunken px-2.5 py-2 text-[11px] text-[#333333]">
                    No autofetch: click <strong>Load manifest.json</strong> above to inspect version &amp; key requirements before fetching, or enter the Master Key for this encrypted file below.
                  </div>
                )}

                <div>
                  <label htmlFor="hosted-master-key" className="block font-bold">
                    {activeManifestPreview
                      ? `Master Key for "${activeManifestPreview.encryptedFileName || 'bank.enc'}" (version ${activeManifestPreview.bankVersion})`
                      : 'Master Key (BANK_MASTER_KEY_B64 · 256-bit Base64)'}
                  </label>
                  <div className="relative mt-1">
                    <input
                      id="hosted-master-key"
                      type={showDirectKey ? 'text' : 'password'}
                      required={!directKeyring.trim()}
                      value={directMasterKey}
                      onChange={(e) => setDirectMasterKey(e.target.value)}
                      placeholder={
                        activeManifestPreview
                          ? `Enter 32-byte key for v${activeManifestPreview.bankVersion}`
                          : 'Enter 32-byte base64 key'
                      }
                      className="db-input w-full py-1.5 pl-2.5 pr-8 font-mono"
                    />
                    <button
                      type="button"
                      onClick={() => setShowDirectKey((v) => !v)}
                      aria-label={showDirectKey ? 'Hide master key' : 'Show master key'}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-[#404040]"
                    >
                      {showDirectKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    </button>
                  </div>
                </div>

                <details className="db-sunken p-2">
                  <summary className="cursor-pointer font-bold">
                    Optional: Paste .env snippet or BANK_KEYRING_JSON
                  </summary>
                  <div className="mt-2 space-y-2">
                    <textarea
                      rows={2}
                      value={directEnvPaste}
                      onChange={(e) => {
                        setDirectEnvPaste(e.target.value);
                        const parsed = parseLegacyEnvText(e.target.value);
                        if (parsed.masterKeyB64) setDirectMasterKey(parsed.masterKeyB64);
                        if (Object.keys(parsed.keyring).length > 0) {
                          setDirectKeyring(JSON.stringify(parsed.keyring));
                        }
                        if (parsed.databases.length > 0) setDirectUrl(parsed.databases[0].url);
                      }}
                      placeholder={'GITHUB_BANK_URL=...\nBANK_MASTER_KEY_B64=...'}
                      className="db-input w-full px-2 py-1 font-mono"
                    />
                  </div>
                </details>

                <button type="submit" disabled={lockBusy} className="db-btn-primary inline-flex items-center gap-1.5 px-4 py-1.5 font-bold">
                  <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                  {lockBusy ? 'Fetching & Decrypting...' : 'Fetch & Decrypt with Master Key'}
                </button>
              </form>
            )}
          </div>
        </div>
      ) : (
        /* UNLOCKED VIEW: Auto-Detected Data Table FIRST + Conditional "Load Questions" option */
        <div className="space-y-3.5">
          {/* Mode Switcher & Detection Banner */}
          <div className="db-panel p-3 text-xs space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setUnlockedView('auto-table')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1 font-bold ${
                    unlockedView === 'auto-table' ? 'db-btn-primary' : 'db-btn'
                  }`}
                >
                  <Columns className="h-3.5 w-3.5" aria-hidden="true" />
                  Auto-Detected Data Table
                </button>

                {datasetMeta?.questionDetected && (
                  <>
                    <button
                      type="button"
                      onClick={() => setUnlockedView('questions-cards')}
                      className={`inline-flex items-center gap-1.5 px-3 py-1 font-bold ${
                        unlockedView === 'questions-cards' ? 'db-btn-primary' : 'db-btn'
                      }`}
                    >
                      <LayoutGrid className="h-3.5 w-3.5" aria-hidden="true" />
                      Question Cards
                    </button>
                    <button
                      type="button"
                      onClick={() => setUnlockedView('questions-table')}
                      className={`inline-flex items-center gap-1.5 px-3 py-1 font-bold ${
                        unlockedView === 'questions-table' ? 'db-btn-primary' : 'db-btn'
                      }`}
                    >
                      <Table2 className="h-3.5 w-3.5" aria-hidden="true" />
                      Questions Table
                    </button>
                  </>
                )}
              </div>

              {datasetMeta && (
                <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
                  <span className="font-bold text-[#000080]">
                    {datasetMeta.fields.length} fields:
                  </span>
                  {datasetMeta.fields.slice(0, 7).map((f) => (
                    <span key={f.name} className="border border-[#808080] bg-white px-1.5 py-0.5 text-black">
                      {f.name}
                    </span>
                  ))}
                  {datasetMeta.fields.length > 7 && (
                    <span className="text-[#404040]">+{datasetMeta.fields.length - 7}</span>
                  )}
                </div>
              )}
            </div>

            {datasetMeta?.questionDetected && unlockedView === 'auto-table' && (
              <div className="db-group flex flex-wrap items-center justify-between gap-2.5 px-3 py-2 text-black">
                <div className="flex items-center gap-2">
                  <Database className="h-4 w-4 shrink-0 text-[#000080]" aria-hidden="true" />
                  <span>
                    <strong>Question Format Detected</strong> ({facets?.totalQuestions.toLocaleString() ?? datasetMeta.totalRows.toLocaleString()}{' '}
                    questions matching <code className="font-mono font-bold">question</code> /{' '}
                    <code className="font-mono font-bold">options</code> /{' '}
                    <code className="font-mono font-bold">chapter</code>).
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setUnlockedView('questions-table')}
                  className="db-btn-primary inline-flex items-center gap-1.5 px-3 py-1 font-bold whitespace-nowrap"
                >
                  Load Questions
                </button>
              </div>
            )}
          </div>

          {unlockedView === 'auto-table' ? (
            /* AUTO-DETECTED DATA TABLE (WORKS FOR ANY DECRYPTED DATA SHAPE OR SIZE) */
            <div className="space-y-3">
              <div className="db-panel p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="relative min-w-[200px] flex-1 max-w-sm">
                  <Search
                    className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#404040]"
                    aria-hidden="true"
                  />
                  <input
                    type="search"
                    value={autoSearch}
                    onChange={(e) => {
                      setAutoSearch(e.target.value);
                      setAutoPage(1);
                    }}
                    placeholder="Filter across all auto-detected fields..."
                    aria-label="Filter auto table"
                    className="db-input w-full py-1 pl-8 pr-2.5 text-xs"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {showAddCol ? (
                    <div className="flex items-center gap-1">
                      <input
                        type="text"
                        value={newColName}
                        onChange={(e) => setNewColName(e.target.value)}
                        placeholder="field_name"
                        className="db-input w-32 px-2 py-1 font-mono text-xs"
                      />
                      <button
                        type="button"
                        disabled={autoBusy}
                        onClick={() => void handleAddAutoColumn()}
                        className="db-btn-primary px-2.5 py-1 text-xs font-bold"
                      >
                        Add
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowAddCol(false)}
                        className="db-btn px-2 py-1 text-xs"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled={autoBusy}
                      onClick={() => setShowAddCol(true)}
                      className="db-btn inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold whitespace-nowrap"
                    >
                      <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                      Column
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={autoBusy}
                    onClick={() => void handleAddAutoRow()}
                    className="db-btn-primary inline-flex items-center gap-1 px-3 py-1 text-xs font-bold whitespace-nowrap"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    Add Row
                  </button>

                  <select
                    aria-label="Auto table rows per page"
                    value={autoPageSize}
                    onChange={(e) => {
                      setAutoPageSize(Number(e.target.value));
                      setAutoPage(1);
                    }}
                    className="db-input px-2 py-1 font-mono text-xs"
                  >
                    <option value={15}>15 / pg</option>
                    <option value={25}>25 / pg</option>
                    <option value={50}>50 / pg</option>
                    <option value={100}>100 / pg</option>
                  </select>
                </div>
              </div>

              <div className="db-panel p-1.5">
                <div className="db-sunken overflow-x-auto">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead>
                      <tr>
                        <th className="db-th w-12 px-2.5 py-1.5 font-mono text-[11px] font-bold">#</th>
                        {displayColumns.map((col) => (
                          <th key={col} className="db-th min-w-[140px] px-2.5 py-1.5 font-bold">
                            <button
                              type="button"
                              onClick={() => {
                                if (autoSortCol === col) setAutoSortDesc((d) => !d);
                                else {
                                  setAutoSortCol(col);
                                  setAutoSortDesc(false);
                                }
                                setAutoPage(1);
                              }}
                              className="inline-flex items-center gap-1.5 font-mono text-xs text-black hover:text-[#000080] whitespace-nowrap"
                            >
                              <span>
                                {col === '_group' ? 'group' : col === '_subgroup' ? 'subgroup' : col}
                              </span>
                              <ArrowDownUp className="h-3 w-3 text-[#404040]" aria-hidden="true" />
                            </button>
                          </th>
                        ))}
                        <th className="db-th w-14 px-2.5 py-1.5 text-right font-bold">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {autoResult && autoResult.items.length > 0 ? (
                        autoResult.items.map(({ row, loc, originalIndex }, displayIdx) => (
                          <tr
                            key={originalIndex}
                            className={`h-8 border-b border-[#C0C0C0] hover:bg-[#DCE8FA] ${
                              displayIdx % 2 === 0 ? 'bg-white' : 'bg-[#F4F3EE]'
                            }`}
                          >
                            <td className="border-r border-[#D4D0C8] bg-[#EFECE4] px-2.5 py-1 font-mono text-[11px] text-[#404040] tabular-nums">
                              {originalIndex + 1}
                            </td>
                            {displayColumns.map((col) => {
                              const isGroupCol = col === '_group' || col === '_subgroup';
                              const cellVal =
                                col === '_group'
                                  ? loc.pathKeys[0] ?? ''
                                  : col === '_subgroup'
                                    ? loc.pathKeys[1] ?? ''
                                    : row[col];
                              const formatted = formatAutoCellDisplay(cellVal);
                              const isEditing =
                                !isGroupCol &&
                                editingCell?.rowIdx === originalIndex &&
                                editingCell?.col === col;

                              return (
                                <td
                                  key={col}
                                  onClick={() => {
                                    if (!isGroupCol && !isEditing) {
                                      setEditingCell({ rowIdx: originalIndex, col });
                                      setEditingValue(formatted);
                                    }
                                  }}
                                  className={`border-r border-[#D4D0C8] px-2.5 py-1 align-middle ${
                                    isGroupCol
                                      ? 'bg-[#F9F8F4] font-mono text-[11px] font-semibold text-[#000080]'
                                      : 'cursor-text text-black'
                                  } ${typeof cellVal === 'number' ? 'font-mono tabular-nums' : ''}`}
                                >
                                  {isEditing ? (
                                    <input
                                      type="text"
                                      autoFocus
                                      value={editingValue}
                                      onChange={(e) => setEditingValue(e.target.value)}
                                      onBlur={() => void handleSaveAutoCell(originalIndex, col, cellVal)}
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter') {
                                          void handleSaveAutoCell(originalIndex, col, cellVal);
                                        } else if (e.key === 'Escape') {
                                          setEditingCell(null);
                                        }
                                      }}
                                      className="w-full border border-[#000080] bg-white px-1.5 py-0.5 font-mono text-xs text-black focus:outline-none"
                                    />
                                  ) : (
                                    <div className="max-w-[280px] truncate" title={formatted}>
                                      {cellVal === null || cellVal === undefined ? (
                                        <span className="font-mono text-[#808080]">NULL</span>
                                      ) : typeof cellVal === 'boolean' ? (
                                        <span className="font-mono font-semibold text-[#000080]">
                                          {String(cellVal)}
                                        </span>
                                      ) : (
                                        formatted
                                      )}
                                    </div>
                                  )}
                                </td>
                              );
                            })}
                            <td className="px-2.5 py-1 text-right">
                              <button
                                type="button"
                                disabled={autoBusy}
                                onClick={() => void handleDeleteAutoRow(originalIndex)}
                                title="Delete row"
                                className="db-btn px-1.5 py-0.5 text-[#800000]"
                              >
                                <Trash2 className="h-3 w-3" aria-hidden="true" />
                              </button>
                            </td>
                          </tr>
                        ))
                      ) : (
                        <tr>
                          <td
                            colSpan={displayColumns.length + 2}
                            className="px-4 py-8 text-center text-xs text-[#404040]"
                          >
                            No matching records in unlocked database.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>

                {autoResult && (
                  <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 border-t border-[#808080] bg-[#D4D0C8] px-2 py-1 text-[11px] text-[#222222]">
                    <span>
                      Click any cell to edit inline and press Enter.{' '}
                      {autoResult.totalMatched.toLocaleString()} matched record(s).
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={autoResult.page <= 1}
                        onClick={() => setAutoPage((p) => Math.max(1, p - 1))}
                        className="db-btn inline-flex items-center gap-1 px-2 py-0.5 font-semibold"
                      >
                        <ChevronLeft className="h-3 w-3" aria-hidden="true" />
                        Prev
                      </button>
                      <span className="db-sunken px-2 py-0.5 font-mono font-bold tabular-nums">
                        {autoResult.page} / {autoResult.totalPages}
                      </span>
                      <button
                        type="button"
                        disabled={autoResult.page >= autoResult.totalPages}
                        onClick={() => setAutoPage((p) => Math.min(autoResult.totalPages, p + 1))}
                        className="db-btn inline-flex items-center gap-1 px-2 py-0.5 font-semibold"
                      >
                        Next
                        <ChevronRight className="h-3 w-3" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          ) : (
            /* LOADED QUESTIONS VIEW (Cards + Question Table + QuestionEditorModal) */
            <div className="space-y-3.5">
              <div className="db-panel p-3.5">
                <div className="grid gap-2.5 md:grid-cols-5">
                  <div className="relative md:col-span-2">
                    <Search
                      className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#404040]"
                      aria-hidden="true"
                    />
                    <input
                      type="search"
                      value={search}
                      onChange={(e) => {
                        onChangeSearch(e.target.value);
                        onChangePage(1);
                      }}
                      placeholder="Search questions, IDs, or chapters..."
                      aria-label="Search questions"
                      className="db-input w-full py-1.5 pl-8 pr-3 text-xs"
                    />
                  </div>

                  {facets && facets.exams.length > 0 && (
                    <select
                      value={exam}
                      onChange={(e) => {
                        onChangeExam(e.target.value);
                        onChangePage(1);
                      }}
                      aria-label="Filter by exam"
                      className="db-input px-2.5 py-1.5 text-xs"
                    >
                      <option value="all">All Exams</option>
                      {facets.exams.map((ex) => (
                        <option key={ex.name} value={ex.name}>
                          {ex.name} ({ex.count})
                        </option>
                      ))}
                    </select>
                  )}

                  <select
                    value={subject}
                    onChange={(e) => {
                      onChangeSubject(e.target.value);
                      onChangeChapter('all');
                      onChangePage(1);
                    }}
                    aria-label="Filter by subject"
                    className="db-input px-2.5 py-1.5 text-xs"
                  >
                    <option value="all">All Subjects</option>
                    {facets?.subjects.map((s) => (
                      <option key={s.name} value={s.name}>
                        {s.name} ({s.count})
                      </option>
                    ))}
                  </select>

                  <select
                    value={difficulty}
                    onChange={(e) => {
                      onChangeDifficulty(e.target.value);
                      onChangePage(1);
                    }}
                    aria-label="Filter by difficulty"
                    className="db-input px-2.5 py-1.5 text-xs"
                  >
                    <option value="all">All Difficulties</option>
                    {facets?.difficulties.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                </div>

                {(availableChapters.length > 0 || (facets && facets.languages.length > 1)) && (
                  <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-[#808080] pt-2.5 text-xs">
                    {availableChapters.length > 0 && (
                      <>
                        <span className="font-bold text-black">Chapter:</span>
                        <select
                          value={chapter}
                          onChange={(e) => {
                            onChangeChapter(e.target.value);
                            onChangePage(1);
                          }}
                          aria-label="Filter by chapter"
                          className="db-input px-2.5 py-1 text-xs"
                        >
                          <option value="all">All Chapters</option>
                          {availableChapters.map((c) => (
                            <option key={c} value={c}>
                              {c}
                            </option>
                          ))}
                        </select>
                      </>
                    )}

                    {facets && facets.languages.length > 1 && (
                      <>
                        <span className="font-bold text-black">Language:</span>
                        <select
                          value={language}
                          onChange={(e) => {
                            onChangeLanguage(e.target.value);
                            onChangePage(1);
                          }}
                          aria-label="Filter by language"
                          className="db-input px-2.5 py-1 text-xs"
                        >
                          <option value="all">All Languages</option>
                          {facets.languages.map((lang) => (
                            <option key={lang} value={lang}>
                              {lang}
                            </option>
                          ))}
                        </select>
                      </>
                    )}
                  </div>
                )}
              </div>

              {queryResult && (
                <div className="db-panel flex flex-wrap items-center justify-between gap-2.5 px-3.5 py-2.5 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="db-sunken px-2 py-0.5 font-mono font-bold text-[#000080] tabular-nums">
                      {queryResult.items.length} / {queryResult.totalMatched} questions
                    </span>
                    <button
                      type="button"
                      onClick={onOpenAddQuestion}
                      className="db-btn-primary inline-flex items-center gap-1 px-2.5 py-1 font-bold whitespace-nowrap"
                    >
                      <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                      Add Question
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <select
                      aria-label="Questions per page"
                      value={pageSize}
                      onChange={(e) => {
                        onChangePageSize(Number(e.target.value));
                        onChangePage(1);
                      }}
                      className="db-input px-2 py-1 font-mono text-xs"
                    >
                      <option value={10}>10 / pg</option>
                      <option value={25}>25 / pg</option>
                      <option value={50}>50 / pg</option>
                      <option value={100}>100 / pg</option>
                    </select>
                    <button
                      type="button"
                      disabled={queryResult.page <= 1}
                      onClick={() => onChangePage(Math.max(1, queryResult.page - 1))}
                      className="db-btn inline-flex items-center gap-1 px-2 py-1 font-semibold"
                    >
                      <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                      Prev
                    </button>
                    <span className="db-sunken px-2 py-0.5 font-mono font-bold tabular-nums">
                      {queryResult.page} / {queryResult.totalPages}
                    </span>
                    <button
                      type="button"
                      disabled={queryResult.page >= queryResult.totalPages}
                      onClick={() => onChangePage(Math.min(queryResult.totalPages, queryResult.page + 1))}
                      className="db-btn inline-flex items-center gap-1 px-2 py-1 font-semibold"
                    >
                      Next
                      <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              )}

              {queryResult && queryResult.items.length > 0 ? (
                unlockedView === 'questions-table' ? (
                  <QuestionTableView
                    items={queryResult.items}
                    sortBy={sortBy}
                    sortDir={sortDir}
                    onSort={(field) => {
                      onChangeSort(field);
                      onChangePage(1);
                    }}
                    onEdit={onOpenEditQuestion}
                    onDelete={(q) => void onDeleteQuestion(q)}
                  />
                ) : (
                  <div className="space-y-3.5">
                    {queryResult.items.map((item) => (
                      <QuestionCard
                        key={String(item.id)}
                        item={item}
                        onEdit={onOpenEditQuestion}
                        onDelete={(q) => void onDeleteQuestion(q)}
                      />
                    ))}
                  </div>
                )
              ) : (
                <div className="db-panel p-8 text-center text-xs font-semibold text-[#333333]">
                  No questions match your current filters.
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// Re-export QuestionEditorModal / facets types for convenience if needed
export { QuestionEditorModal, type QuestionEditorFacets };
