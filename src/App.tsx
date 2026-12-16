import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  BookOpen,
  Check,
  Clock,
  Code2,
  Copy,
  Database,
  FileArchive,
  HardDrive,
  Lock,
  RefreshCw,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import { GitDatabaseWorkspace, type GitDbStageRequest } from './components/GitDatabaseWorkspace.tsx';
import type { HostedDirectUnlockRequest } from './components/HostedBankEncPanel.tsx';
import { QuestionEditorModal, type QuestionEditorFacets } from './components/QuestionEditorModal.tsx';
import { SaveEncryptedBankModal } from './components/SaveEncryptedBankModal.tsx';
import { WalkthroughModal } from './components/WalkthroughModal.tsx';
import {
  exportAutoDatasetToFormats,
  inspectAutoDataset,
} from './lib/autoDatasetDetector.ts';
import { bankManager, normalizeSourceBaseUrl, type DownloadProgress } from './lib/bankManager.ts';
import { computeServerSyncedRemainingSeconds } from './lib/cryptoClient.ts';
import { githubClient } from './lib/githubClient.ts';
import type { CachedBankRecord } from './lib/indexedDbManager.ts';
import { base64ToUint8Array, buildExtractedDatasetBundle } from './lib/legacyBankExtractor.ts';
import type {
  BankManifest,
  CachePhase,
  CacheStats,
  QuestionRecord,
  SessionInfo,
  SetupStatusResponse,
} from './shared/types.ts';
import type {
  QuestionSortField,
  QueryResult,
  WorkerDatasetMeta,
  WorkerFacets,
} from './workers/bankDecryptWorker.ts';

type WorkspaceSection = 'gitdb' | 'cache' | 'pipeline' | 'security';

function formatCountdown(totalSeconds: number): string {
  const hrs = Math.floor(totalSeconds / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;
  return `${String(hrs).padStart(2, '0')}h ${String(mins).padStart(2, '0')}m ${String(secs).padStart(2, '0')}s`;
}

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

const EMPTY_CACHE_STATS: CacheStats = {
  hasCachedBank: false,
  cachedVersion: null,
  remoteVersion: null,
  updateAvailable: false,
  ciphertextBytes: 0,
  questionCount: null,
  downloadedAt: null,
  integrityVerified: false,
  persistentStorageGranted: null,
  sourceUrl: '',
};

export default function App() {
  const initialCandidateUrl = import.meta.env.VITE_GITHUB_BANK_BASE_URL?.trim() || '/demo-bank';
  const [section, setSection] = useState<WorkspaceSection>('gitdb');
  const [setupStatus, setSetupStatus] = useState<SetupStatusResponse | null>(null);
  const [sourceUrl, setSourceUrl] = useState<string>(
    initialCandidateUrl ? normalizeSourceBaseUrl(initialCandidateUrl) : '',
  );
  const [sourceInput, setSourceInput] = useState<string>(
    initialCandidateUrl ? normalizeSourceBaseUrl(initialCandidateUrl) : '',
  );

  const [cacheStats, setCacheStats] = useState<CacheStats>(EMPTY_CACHE_STATS);
  const [remoteManifest, setRemoteManifest] = useState<BankManifest | null>(null);
  const [cachedRecord, setCachedRecord] = useState<CachedBankRecord | null>(null);
  const [phase, setPhase] = useState<CachePhase>('idle');
  const [autoUnlocking, setAutoUnlocking] = useState(false);
  const [unlockMode, setUnlockMode] = useState<'server-auto' | 'passphrase' | 'direct-key' | null>(null);
  const [downloadProgress, setDownloadProgress] = useState<DownloadProgress>({
    loadedBytes: 0,
    totalBytes: 0,
    percent: 0,
  });
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  const [session, setSession] = useState<SessionInfo | null>(null);
  const [syncedAtMs, setSyncedAtMs] = useState<number>(0);
  const [remainingSeconds, setRemainingSeconds] = useState<number>(0);

  const [facets, setFacets] = useState<WorkerFacets | null>(null);
  const [datasetMeta, setDatasetMeta] = useState<WorkerDatasetMeta | null>(null);
  const [queryResult, setQueryResult] = useState<QueryResult | null>(null);
  const [search, setSearch] = useState('');
  const [exam, setExam] = useState('all');
  const [subject, setSubject] = useState('all');
  const [chapter, setChapter] = useState('all');
  const [difficulty, setDifficulty] = useState('all');
  const [language, setLanguage] = useState('all');
  const [sortBy, setSortBy] = useState<QuestionSortField>('default');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [pageSize, setPageSize] = useState<number>(10);
  const [page, setPage] = useState(1);

  const [walkthroughOpen, setWalkthroughOpen] = useState(false);

  const [adminSecret, setAdminSecret] = useState('');
  const [revokeTargetSessionId, setRevokeTargetSessionId] = useState('');
  const [revokeTargetUserId, setRevokeTargetUserId] = useState('');
  const [revokeFeedback, setRevokeFeedback] = useState<string | null>(null);
  const [copiedSnippet, setCopiedSnippet] = useState(false);
  const [pipelineDatabases, setPipelineDatabases] = useState<Array<{ id: string; githubUrl: string }>>([]);
  const [pendingGitStage, setPendingGitStage] = useState<GitDbStageRequest | null>(null);
  const [dirtyQuestionEdits, setDirtyQuestionEdits] = useState(0);
  const [editingQuestion, setEditingQuestion] = useState<QuestionRecord | 'new' | null>(null);
  const [showSaveEncryptedModal, setShowSaveEncryptedModal] = useState(false);
  const [activeGithubBankTarget, setActiveGithubBankTarget] = useState<{
    owner: string;
    repo: string;
    branch: string;
    folder: string;
  } | null>(null);

  const refreshCacheStatus = useCallback(async (targetUrl: string) => {
    try {
      const inspected = await bankManager.inspectCacheAndSyncState(targetUrl);
      setCacheStats(inspected.stats);
      setRemoteManifest(inspected.remoteManifest);
      setCachedRecord(inspected.cachedRecord);
      setPhase((prev) => (prev === 'unlocked' ? 'unlocked' : inspected.phase));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to inspect local cache.');
    }
  }, []);

  const handleAutoUnlockHostedBank = useCallback(
    async (overrideUrl?: string) => {
      const targetUrl = (overrideUrl ?? sourceUrl).trim();
      if (!targetUrl) {
        setErrorMsg(
          'No encrypted bank source URL is configured yet. Set GITHUB_BANK_URL on the server or enter a URL in Cache & Source.',
        );
        return;
      }

      setAutoUnlocking(true);
      setErrorMsg(null);
      setNoticeMsg(null);

      try {
        const record = await bankManager.ensureEncryptedBankCached(
          targetUrl,
          (prog) => setDownloadProgress(prog),
          (p) => setPhase(p),
        );
        setCachedRecord(record);

        const authRes = await bankManager.requestHostedBankSession('question-bank');
        setSession(authRes.session);
        setSyncedAtMs(authRes.syncedAtClientMs);
        setRevokeTargetSessionId(authRes.session.sessionId);
        setRevokeTargetUserId(authRes.session.userId);

        setPhase('decrypting');
        const unlocked = await bankManager.authorizeAndDecryptBank(record);
        setSession(unlocked.session);
        setSyncedAtMs(unlocked.syncedAtClientMs);
        setFacets(unlocked.facets);
        setDatasetMeta(unlocked.datasetMeta);
        setDirtyQuestionEdits(0);
        setActiveGithubBankTarget(null);
        setUnlockMode('server-auto');
        setPhase('unlocked');
        setNoticeMsg(
          `Fetched & decrypted ${record.manifest.bankVersion} (${unlocked.datasetMeta.totalRows.toLocaleString()} records, ${unlocked.datasetMeta.fields.length} auto-detected fields).`,
        );
        await refreshCacheStatus(targetUrl);
      } catch (err) {
        setPhase((prev) => (prev === 'unlocked' ? 'unlocked' : cachedRecord ? 'cached' : 'idle'));
        setErrorMsg(
          err instanceof Error
            ? err.message
            : 'Unable to auto-unlock hosted encrypted database from server master key.',
        );
      } finally {
        setAutoUnlocking(false);
      }
    },
    [sourceUrl, cachedRecord, refreshCacheStatus],
  );

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const [status, pipelineResp] = await Promise.all([
          bankManager.fetchSetupStatus(),
          fetch('/api/pipeline/config', { cache: 'no-store' })
            .then((r) => (r.ok ? (r.json() as Promise<{ databases?: Array<{ id: string; githubUrl: string }> }>) : null))
            .catch(() => null),
        ]);
        if (!active) return;
        setSetupStatus(status);
        if (pipelineResp?.databases) {
          setPipelineDatabases(pipelineResp.databases);
        }

        const rawCandidate =
          import.meta.env.VITE_GITHUB_BANK_BASE_URL?.trim() || status.defaultSourceUrl?.trim() || '';
        const resolvedUrl = rawCandidate ? normalizeSourceBaseUrl(rawCandidate) : '';
        setSourceUrl(resolvedUrl);
        setSourceInput(resolvedUrl);

        if (resolvedUrl) {
          await refreshCacheStatus(resolvedUrl);
          if (active && status.autoUnlockAvailable) {
            await handleAutoUnlockHostedBank(resolvedUrl);
            if (active) {
              setPendingGitStage({
                id: Date.now(),
                openHostedBank: true,
                changes: [],
              });
            }
          }
        }
      } catch (err) {
        if (!active) return;
        setErrorMsg(err instanceof Error ? err.message : 'Unable to initialize workspace.');
      }
    })();
    return () => {
      active = false;
    };
    // Run once on initial mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!session) {
      setRemainingSeconds(0);
      return;
    }
    const updateTick = () => {
      const rem = computeServerSyncedRemainingSeconds(session, syncedAtMs);
      setRemainingSeconds(rem);
      if (rem <= 0 && phase === 'unlocked') {
        bankManager.lockAndClearMemoryKey().then(() => {
          setSession(null);
          setFacets(null);
          setDatasetMeta(null);
          setQueryResult(null);
          setPhase(cachedRecord ? 'cached' : 'idle');
          setErrorMsg('Your 42-hour session has expired. Reauthenticate to unlock the cached database.');
        });
      }
    };
    updateTick();
    const timer = window.setInterval(updateTick, 1000);
    return () => window.clearInterval(timer);
  }, [session, syncedAtMs, phase, cachedRecord]);

  useEffect(() => {
    if (phase !== 'unlocked' || !facets || !datasetMeta?.questionDetected) return;
    let active = true;
    bankManager
      .queryQuestions({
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
      })
      .then((res) => {
        if (active) setQueryResult(res);
      })
      .catch((err) => {
        if (active) setErrorMsg(err instanceof Error ? err.message : 'Query failed.');
      });
    return () => {
      active = false;
    };
  }, [phase, facets, datasetMeta?.questionDetected, search, exam, subject, chapter, difficulty, language, sortBy, sortDir, page, pageSize]);

  async function handleClaimInitialPassphrase(passphrase: string, label: string) {
    const res = await bankManager.claimInitialPassphrase(passphrase, label);
    const updatedStatus = await bankManager.fetchSetupStatus();
    setSetupStatus(updatedStatus);
    return res;
  }

  async function handleUnlock(userId: string, passphrase: string) {
    setErrorMsg(null);
    setNoticeMsg(null);

    const authRes = await bankManager.requestAccessSession(userId, passphrase);
    setSession(authRes.session);
    setSyncedAtMs(authRes.syncedAtClientMs);
    setRevokeTargetSessionId(authRes.session.sessionId);
    setRevokeTargetUserId(authRes.session.userId);

    const record = await bankManager.ensureEncryptedBankCached(
      sourceUrl,
      (prog) => setDownloadProgress(prog),
      (p) => setPhase(p),
    );
    setCachedRecord(record);

    setPhase('decrypting');
    const unlocked = await bankManager.authorizeAndDecryptBank(record);
    setSession(unlocked.session);
    setSyncedAtMs(unlocked.syncedAtClientMs);
    setFacets(unlocked.facets);
    setDatasetMeta(unlocked.datasetMeta);
    setDirtyQuestionEdits(0);
    setActiveGithubBankTarget(null);
    setUnlockMode('passphrase');
    setPhase('unlocked');
    setSection('gitdb');
    setPendingGitStage({ id: Date.now(), openHostedBank: true, changes: [] });
    await refreshCacheStatus(sourceUrl);
  }

  async function handleDirectMasterKeyUnlock(req: HostedDirectUnlockRequest) {
    setErrorMsg(null);
    setNoticeMsg(null);

    if (req.sourceType === 'url') {
      const normalized = normalizeSourceBaseUrl(req.sourceUrl);
      setSourceUrl(normalized);
      setSourceInput(normalized);

      const record = await bankManager.ensureEncryptedBankCached(
        normalized,
        (prog) => setDownloadProgress(prog),
        (p) => setPhase(p),
      );
      setPhase('decrypting');
      const unlocked = await bankManager.unlockWithDirectMasterKey({
        manifest: record.manifest,
        ciphertextBuffer: record.ciphertextBuffer,
        masterKeyB64: req.masterKeyB64,
        keyring: req.keyring,
        sourceUrlForCache: normalized,
      });
      setCachedRecord(unlocked.cachedRecord);
      setSession(null);
      setFacets(unlocked.facets);
      setDatasetMeta(unlocked.datasetMeta);
      setDirtyQuestionEdits(0);
      setActiveGithubBankTarget(null);
      setUnlockMode('direct-key');
      setPhase('unlocked');
      setSection('gitdb');
      await refreshCacheStatus(normalized);
      setNoticeMsg(`Unlocked encrypted database from ${normalized} with direct master key.`);
      return;
    }

    setPhase('downloading');
    const [manifestFile, encFile] = await Promise.all([
      githubClient.readFile(req.repoOwner, req.repoName, req.branch, req.manifestPath, 'utf8'),
      githubClient.readFile(req.repoOwner, req.repoName, req.branch, req.encPath, 'base64'),
    ]);
    const manifest = JSON.parse(manifestFile.content) as BankManifest;
    const cipherBytes = base64ToUint8Array(encFile.content);

    setPhase('decrypting');
    const unlocked = await bankManager.unlockWithDirectMasterKey({
      manifest,
      ciphertextBuffer: cipherBytes.buffer,
      masterKeyB64: req.masterKeyB64,
      keyring: req.keyring,
    });
    const folder = req.encPath.includes('/')
      ? req.encPath.slice(0, req.encPath.lastIndexOf('/'))
      : '';
    setCachedRecord(unlocked.cachedRecord);
    setSession(null);
    setFacets(unlocked.facets);
    setDatasetMeta(unlocked.datasetMeta);
    setDirtyQuestionEdits(0);
    setActiveGithubBankTarget({
      owner: req.repoOwner,
      repo: req.repoName,
      branch: req.branch,
      folder,
    });
    setUnlockMode('direct-key');
    setPhase('unlocked');
    setSection('gitdb');
    setNoticeMsg(
      `Unlocked ${req.repoOwner}/${req.repoName}@${req.branch} (${req.encPath}) with master key.`,
    );
  }

  async function handleSaveQuestionEdit(nextQuestion: QuestionRecord) {
    const res = await bankManager.upsertQuestion(nextQuestion);
    setFacets(res.facets);
    if (res.datasetMeta) setDatasetMeta(res.datasetMeta);
    setDirtyQuestionEdits((c) => c + 1);
    const refreshed = await bankManager.queryQuestions({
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
    });
    setQueryResult(refreshed);
    setNoticeMsg(`Updated question "${String(nextQuestion.id)}" in memory. Re-encrypt to save to GitHub.`);
  }

  async function handleDeleteQuestion(target: QuestionRecord) {
    const res = await bankManager.deleteQuestion(target.id);
    setFacets(res.facets);
    if (res.datasetMeta) setDatasetMeta(res.datasetMeta);
    setDirtyQuestionEdits((c) => c + 1);
    const refreshed = await bankManager.queryQuestions({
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
    });
    setQueryResult(refreshed);
    setNoticeMsg(`Deleted question "${String(target.id)}" from memory. Re-encrypt to persist changes.`);
  }

  async function handleLockSession() {
    await bankManager.lockAndClearMemoryKey();
    setSession(null);
    setFacets(null);
    setDatasetMeta(null);
    setQueryResult(null);
    setDirtyQuestionEdits(0);
    setActiveGithubBankTarget(null);
    setUnlockMode(null);
    setPhase(cachedRecord ? 'cached' : 'idle');
    setNoticeMsg('Memory key discarded. Encrypted database remains cached in IndexedDB.');
  }

  async function handleValidateSession() {
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await bankManager.validateServerSession();
      setSession(res.session);
      setSyncedAtMs(res.syncedAtClientMs);
      setNoticeMsg('Server validated active session and revocation status.');
    } catch (err) {
      setSession(null);
      setFacets(null);
      setDatasetMeta(null);
      setQueryResult(null);
      setUnlockMode(null);
      setPhase(cachedRecord ? 'cached' : 'idle');
      setErrorMsg(err instanceof Error ? err.message : 'Session no longer valid.');
    }
  }

  async function handleRenewSession() {
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await bankManager.renewServerSession();
      setSession(res.session);
      setSyncedAtMs(res.syncedAtClientMs);
      setNoticeMsg('Session rotated and renewed for a fresh 42-hour window.');
    } catch (err) {
      setSession(null);
      setFacets(null);
      setDatasetMeta(null);
      setQueryResult(null);
      setUnlockMode(null);
      setPhase(cachedRecord ? 'cached' : 'idle');
      setErrorMsg(err instanceof Error ? err.message : 'Session renewal rejected.');
    }
  }

  async function handleSyncCacheOnly() {
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const prevVersion = cachedRecord?.manifest.bankVersion;
      const record = await bankManager.ensureEncryptedBankCached(
        sourceUrl,
        (prog) => setDownloadProgress(prog),
        (p) => {
          if (phase !== 'unlocked') setPhase(p);
        },
      );
      setCachedRecord(record);
      await refreshCacheStatus(sourceUrl);
      if (prevVersion && prevVersion === record.manifest.bankVersion) {
        setNoticeMsg('Local IndexedDB cache already matches the latest SHA-256 manifest. Skipped download.');
      } else {
        setNoticeMsg(`Synced encrypted bank version ${record.manifest.bankVersion} into IndexedDB.`);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Sync failed.');
    }
  }

  async function handlePurgeCache() {
    setErrorMsg(null);
    setNoticeMsg(null);
    await bankManager.purgeLocalCache();
    setSession(null);
    setFacets(null);
    setDatasetMeta(null);
    setQueryResult(null);
    setCachedRecord(null);
    setUnlockMode(null);
    setPhase('idle');
    await refreshCacheStatus(sourceUrl);
    setNoticeMsg('Cleared encrypted cache from IndexedDB and discarded memory keys.');
  }

  async function applyDistributionUrl(nextUrl: string) {
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const normalized = normalizeSourceBaseUrl(nextUrl);
      setSourceInput(normalized);
      setSourceUrl(normalized);
      await bankManager.fetchRemoteManifest(normalized);
      await refreshCacheStatus(normalized);
      setNoticeMsg(`Distribution source verified and updated to ${normalized}`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to reach manifest.json at source URL.');
    }
  }

  async function handleSourceChange(e: FormEvent) {
    e.preventDefault();
    await applyDistributionUrl(sourceInput);
  }

  async function handleExtractUnlockedBank() {
    const data = await bankManager.exportUnlockedBank();
    return {
      ...data,
      bankVersion: cachedRecord?.manifest.bankVersion,
    };
  }

  async function handleSendUnlockedToGitDb() {
    setErrorMsg(null);
    try {
      const data = await handleExtractUnlockedBank();
      const baseSlug = (cachedRecord?.manifest.bankVersion || 'encrypted_data').replace(/[^a-zA-Z0-9]+/g, '_');
      const files =
        data.questions.length > 0
          ? buildExtractedDatasetBundle({
              rawPayload: data.rawPayload ?? data.questions,
              questions: data.questions,
              bankVersion: data.bankVersion,
              baseName: baseSlug,
            })
          : exportAutoDatasetToFormats(
              data.rawPayload,
              inspectAutoDataset(data.rawPayload),
              baseSlug,
            );

      setPendingGitStage({
        id: Date.now(),
        changes: files.map((f) => ({
          path: f.path,
          action: 'upsert',
          content: f.content,
          encoding: 'utf8',
        })),
        openPath: `tables/${baseSlug.toLowerCase()}.json`,
        notice: `Extracted ${files[0]?.rowCount ?? 0} records into Original JSON, Table JSON, CSV, and SQL.`,
      });
      setSection('gitdb');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to extract unlocked database.');
    }
  }

  function handleOpenLegacyExtractor() {
    setPendingGitStage({
      id: Date.now(),
      openExtractor: true,
      changes: [],
    });
    setSection('gitdb');
  }

  async function handleAdminRevoke(e: FormEvent) {
    e.preventDefault();
    setRevokeFeedback(null);
    try {
      const resp = await fetch('/api/admin/revoke', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminSecret.trim()}`,
        },
        body: JSON.stringify({
          sessionId: revokeTargetSessionId.trim() || undefined,
          userId: revokeTargetUserId.trim() || undefined,
        }),
      });
      const data = (await resp.json()) as { ok?: boolean; message?: string };
      if (!resp.ok) {
        throw new Error(data.message || 'Revocation request rejected.');
      }
      setRevokeFeedback(
        'Revocation recorded on server. Click "Validate" in the sidebar to verify server enforcement.',
      );
    } catch (err) {
      setRevokeFeedback(err instanceof Error ? err.message : 'Revocation failed.');
    }
  }

  const editorFacets = useMemo<QuestionEditorFacets | null>(() => {
    if (!facets) return null;
    return {
      exams: facets.exams.map((e) => e.name),
      subjects: facets.subjects.map((s) => s.name),
      chaptersBySubject: facets.chaptersBySubject,
      allChapters: facets.allChapters,
      chapterNos: facets.chapterNos,
      chapterPairs: facets.chapterPairs,
      difficulties: facets.difficulties,
      languages: facets.languages,
    };
  }, [facets]);

  function openWalkthrough() {
    setWalkthroughOpen(true);
  }

  return (
    <div className="min-h-screen bg-[#1F6363] p-2 sm:p-4 text-black">
      <div className="db-window mx-auto max-w-[1440px] overflow-hidden">
        {/* Classic 90s Workstation Titlebar + Menu Strip */}
        <header>
          <div className="db-titlebar flex items-center justify-between gap-4 px-3 py-1.5">
            <div className="flex items-center gap-2 min-w-0">
              <Database className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="truncate text-xs font-bold tracking-wide">
                VaultBank 97 — Git Database &amp; Encrypted Store
              </span>
            </div>
            <div className="hidden sm:flex items-center gap-2 font-mono text-[11px] text-[#DCE8FA] whitespace-nowrap">
              <span>{phase === 'unlocked' ? 'HOSTED .ENC: UNLOCKED' : 'HOSTED .ENC: LOCKED'}</span>
              {cacheStats.cachedVersion && (
                <span>| VER: {cacheStats.cachedVersion}</span>
              )}
            </div>
          </div>

          <div className="flex items-center justify-between gap-4 border-b-2 border-[#808080] bg-[#D4D0C8] px-4 py-2">
            <a
              href="#top"
              onClick={(e) => {
                e.preventDefault();
                setSection('gitdb');
              }}
              className="inline-flex items-center gap-2 text-sm font-bold tracking-tight text-black whitespace-nowrap shrink-0"
            >
              <span className="bg-[#000080] px-2 py-0.5 font-mono text-xs text-white">VB</span>
              <span>VaultBank</span>
            </a>

            <nav aria-label="Primary" className="hidden md:flex items-center gap-1.5 text-xs font-semibold">
              <button
                type="button"
                onClick={() => setSection('gitdb')}
                className={`px-3 py-1.5 whitespace-nowrap shrink-0 ${
                  section === 'gitdb' ? 'db-btn-primary' : 'db-btn'
                }`}
              >
                Git Database
              </button>
              <button
                type="button"
                onClick={() => setSection('cache')}
                className={`px-3 py-1.5 whitespace-nowrap shrink-0 ${
                  section === 'cache' ? 'db-btn-primary' : 'db-btn'
                }`}
              >
                Cache &amp; Source
              </button>
              <button
                type="button"
                onClick={() => setSection('pipeline')}
                className={`px-3 py-1.5 whitespace-nowrap shrink-0 ${
                  section === 'pipeline' ? 'db-btn-primary' : 'db-btn'
                }`}
              >
                API Pipeline
              </button>
              <button
                type="button"
                onClick={() => setSection('security')}
                className={`px-3 py-1.5 whitespace-nowrap shrink-0 ${
                  section === 'security' ? 'db-btn-primary' : 'db-btn'
                }`}
              >
                Session &amp; Revocation
              </button>
            </nav>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={openWalkthrough}
                className="db-btn inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold whitespace-nowrap shrink-0"
              >
                <BookOpen className="h-3.5 w-3.5 text-[#000080]" aria-hidden="true" />
                Setup Guide
              </button>

              {phase === 'unlocked' ? (
                <button
                  type="button"
                  onClick={handleLockSession}
                  className="db-btn inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-black whitespace-nowrap shrink-0"
                >
                  <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                  Lock Hosted .enc
                </button>
              ) : setupStatus?.autoUnlockAvailable && sourceUrl ? (
                <button
                  type="button"
                  disabled={autoUnlocking}
                  onClick={() => {
                    setSection('gitdb');
                    setPendingGitStage({ id: Date.now(), openHostedBank: true, changes: [] });
                    void handleAutoUnlockHostedBank();
                  }}
                  className="db-btn-primary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold whitespace-nowrap shrink-0"
                >
                  {autoUnlocking ? 'Loading .enc...' : 'Load Hosted .enc'}
                </button>
              ) : null}
            </div>
          </div>
        </header>

        {/* Mobile Section Switcher */}
        <div className="border-b border-[#808080] bg-[#C6C2B8] px-3 py-2 md:hidden">
          <div className="flex gap-1">
            {(
              [
                { id: 'gitdb', label: 'Git DB' },
                { id: 'cache', label: 'Cache' },
                { id: 'pipeline', label: 'API' },
                { id: 'security', label: 'Admin' },
              ] as const
            ).map((tabItem) => (
              <button
                key={tabItem.id}
                type="button"
                onClick={() => setSection(tabItem.id)}
                className={`flex-1 px-2 py-1 text-xs font-bold ${
                  section === tabItem.id ? 'db-btn-primary' : 'db-btn'
                }`}
              >
                {tabItem.label}
              </button>
            ))}
          </div>
        </div>

        {section === 'gitdb' ? (
          <div className="bg-[#D4D0C8] p-4">
            <GitDatabaseWorkspace
              serverDatabases={pipelineDatabases}
              bankUnlocked={phase === 'unlocked'}
              onExtractUnlockedBank={handleExtractUnlockedBank}
              pendingStageRequest={pendingGitStage}
              onConsumePendingStage={() => setPendingGitStage(null)}
              hostedBank={{
                setupStatus,
                cacheStats,
                phase,
                autoUnlocking,
                downloadProgress,
                sourceUrl,
                serverDatabases: pipelineDatabases,
                errorMessage: errorMsg,
                noticeMessage: noticeMsg,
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
                dirtyEdits: dirtyQuestionEdits,
                cachedManifest: cachedRecord?.manifest || null,
                onChangeSearch: setSearch,
                onChangeExam: setExam,
                onChangeSubject: setSubject,
                onChangeChapter: setChapter,
                onChangeDifficulty: setDifficulty,
                onChangeLanguage: setLanguage,
                onChangeSort: (field) => {
                  if (sortBy === field) {
                    setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
                  } else {
                    setSortBy(field);
                    setSortDir('asc');
                  }
                },
                onChangePage: setPage,
                onChangePageSize: setPageSize,
                onAutoUnlockHostedBank: async () => {
                  await handleAutoUnlockHostedBank();
                },
                onClaimInitialPassphrase: handleClaimInitialPassphrase,
                onUnlockPassphrase: handleUnlock,
                onDirectMasterKeyUnlock: handleDirectMasterKeyUnlock,
                onLockSession: handleLockSession,
                onOpenAddQuestion: () => setEditingQuestion('new'),
                onOpenEditQuestion: (q) => setEditingQuestion(q),
                onDeleteQuestion: handleDeleteQuestion,
                onOpenSaveEncryptedModal: () => setShowSaveEncryptedModal(true),
                onExtractUnlockedToGitDb: handleSendUnlockedToGitDb,
                onDatasetMutatedFromAutoTable: (nextFacets, nextMeta, notice) => {
                  setFacets(nextFacets);
                  setDatasetMeta(nextMeta);
                  setDirtyQuestionEdits((c) => c + 1);
                  setNoticeMsg(notice);
                },
              }}
            />
          </div>
        ) : (
          /* Two-Column 90s Workstation Canvas for Cache, API Pipeline, Security */
          <div className="grid gap-4 bg-[#D4D0C8] p-4 lg:grid-cols-[276px_minmax(0,1fr)]">
            <aside className="space-y-3.5">
              {/* Walkthrough Launcher Panel */}
              <section className="db-panel overflow-hidden">
                <div className="db-titlebar-muted flex items-center justify-between gap-2 px-3 py-1 text-xs font-bold">
                  <span>Setup &amp; API Guide</span>
                  <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
                </div>
                <div className="p-3.5 space-y-2.5">
                  <p className="text-xs leading-relaxed text-[#222222]">
                    Clone, generate keys, deploy to Vercel, auto-detect tables, and connect your other apps.
                  </p>
                  <button
                    type="button"
                    onClick={openWalkthrough}
                    className="db-btn-primary w-full px-3 py-1.5 text-xs font-bold whitespace-nowrap"
                  >
                    Open Setup &amp; API Guide
                  </button>
                </div>
              </section>

              {/* 42-Hour Session Panel */}
              <section className="db-panel overflow-hidden">
                <div className="db-titlebar-muted flex items-center justify-between gap-2 px-3 py-1 text-xs font-bold">
                  <span>42-Hour Session</span>
                  <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                </div>

                <div className="p-3.5">
                  {session ? (
                    <div className="space-y-3">
                      <div className="db-sunken px-2.5 py-2">
                        <div className="text-[11px] font-bold uppercase text-[#404040]">
                          Server-Synced Remaining
                        </div>
                        <div className="mt-0.5 font-mono text-base font-bold text-[#000080] tabular-nums">
                          {formatCountdown(remainingSeconds)}
                        </div>
                      </div>

                      <div className="space-y-1 border-t border-[#808080] pt-2 text-xs text-[#222222]">
                        <div className="flex justify-between gap-2">
                          <span className="font-semibold">Key Source</span>
                          <span className="font-bold text-[#000080]">
                            {unlockMode === 'server-auto' ? 'Server Master Key (Auto)' : 'Passphrase Session'}
                          </span>
                        </div>
                        <div className="flex justify-between gap-2">
                          <span className="font-semibold">Client ID</span>
                          <span className="truncate font-mono text-black">{session.userId}</span>
                        </div>
                        <div className="flex justify-between gap-2">
                          <span className="font-semibold">Session ID</span>
                          <span className="font-mono text-black select-all" title={session.sessionId}>
                            {session.sessionId.slice(0, 8)}…
                          </span>
                        </div>
                        <div className="flex justify-between gap-2">
                          <span className="font-semibold">Key Storage</span>
                          <span className="font-bold text-[#14532D]">Memory Only</span>
                        </div>
                      </div>

                      <div className="flex gap-2 pt-1">
                        <button
                          type="button"
                          onClick={handleValidateSession}
                          className="db-btn flex-1 px-2.5 py-1.5 text-xs font-semibold whitespace-nowrap"
                        >
                          Validate
                        </button>
                        <button
                          type="button"
                          onClick={handleRenewSession}
                          className="db-btn-primary flex-1 px-2.5 py-1.5 text-xs font-semibold whitespace-nowrap"
                        >
                          Renew 42h
                        </button>
                      </div>
                    </div>
                  ) : phase === 'unlocked' ? (
                    <div className="space-y-2 text-xs text-[#222222]">
                      <div className="flex justify-between gap-2">
                        <span className="font-semibold">Unlock Mode</span>
                        <span className="font-bold text-[#000080]">Direct Master Key</span>
                      </div>
                      <div className="flex justify-between gap-2">
                        <span className="font-semibold">Key Storage</span>
                        <span className="font-bold text-[#14532D]">Memory Only</span>
                      </div>
                      {activeGithubBankTarget && (
                        <div className="db-sunken truncate px-2 py-1 font-mono text-[11px] text-black">
                          {activeGithubBankTarget.owner}/{activeGithubBankTarget.repo}
                        </div>
                      )}
                    </div>
                  ) : (
                    <p className="text-xs leading-relaxed text-[#333333]">
                      {setupStatus?.autoUnlockAvailable
                        ? 'Server master key is configured. Open Hosted / Server (.enc) inside Git Database to fetch & unlock automatically.'
                        : 'No active session in memory. Open Hosted / Server (.enc) inside Git Database to unlock.'}
                    </p>
                  )}
                </div>
              </section>

              {/* Local IndexedDB Cache Panel */}
              <section className="db-panel overflow-hidden">
                <div className="db-titlebar-muted flex items-center justify-between gap-2 px-3 py-1 text-xs font-bold">
                  <span>IndexedDB Cache</span>
                  <HardDrive className="h-3.5 w-3.5" aria-hidden="true" />
                </div>

                <div className="p-3.5">
                  <div className="space-y-1.5 text-xs text-[#222222]">
                    <div className="flex justify-between gap-2">
                      <span className="font-semibold">Status</span>
                      <span className="font-bold text-black">
                        {cacheStats.hasCachedBank ? 'Cached & Verified' : 'Not Cached'}
                      </span>
                    </div>
                    <div className="flex justify-between gap-2">
                      <span className="font-semibold">Local Version</span>
                      <span className="font-mono text-black tabular-nums">
                        {cacheStats.cachedVersion || '—'}
                      </span>
                    </div>
                    <div className="flex justify-between gap-2">
                      <span className="font-semibold">Remote Version</span>
                      <span className="font-mono text-black tabular-nums">
                        {cacheStats.remoteVersion || '—'}
                      </span>
                    </div>
                    <div className="flex justify-between gap-2">
                      <span className="font-semibold">Encrypted Size</span>
                      <span className="font-mono text-black tabular-nums">
                        {formatBytes(cacheStats.ciphertextBytes)}
                      </span>
                    </div>
                    {(cachedRecord?.manifest || remoteManifest) && (
                      <div className="flex justify-between gap-2">
                        <span className="font-semibold">Compression</span>
                        <span className="font-mono font-bold text-[#14532D] tabular-nums">
                          {(() => {
                            const m = cachedRecord?.manifest || remoteManifest!;
                            if (m.compression !== 'gzip' || !m.plaintextBytes) return m.compression;
                            const pct = Math.max(
                              0,
                              Math.round((1 - m.ciphertextBytes / m.plaintextBytes) * 100),
                            );
                            return `gzip (-${pct}%)`;
                          })()}
                        </span>
                      </div>
                    )}
                    <div className="flex justify-between gap-2">
                      <span className="font-semibold">Persistence</span>
                      <span className="text-black">
                        {cacheStats.persistentStorageGranted === true
                          ? 'Granted'
                          : cacheStats.persistentStorageGranted === false
                            ? 'Best-Effort'
                            : 'Unknown'}
                      </span>
                    </div>
                  </div>

                  <div className="mt-3 flex gap-2 pt-1">
                    <button
                      type="button"
                      onClick={handleSyncCacheOnly}
                      className="db-btn inline-flex flex-1 items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold whitespace-nowrap"
                    >
                      <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                      Sync
                    </button>
                    <button
                      type="button"
                      onClick={handlePurgeCache}
                      className="db-btn inline-flex flex-1 items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold text-[#991B1B] whitespace-nowrap"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      Clear
                    </button>
                  </div>
                </div>
              </section>
            </aside>

            {/* Main Content Viewport */}
            <main className="min-w-0 space-y-4">
              {noticeMsg && (
                <div className="border-2 border-[#000080] bg-[#DCE8FA] px-3.5 py-2 text-xs font-semibold text-[#000080]">
                  {noticeMsg}
                </div>
              )}

              {errorMsg && (
                <div
                  role="alert"
                  className="border-2 border-[#991B1B] bg-[#FEE2E2] px-3.5 py-2 text-xs font-semibold text-[#7F1D1D]"
                >
                  {errorMsg}
                </div>
              )}

              {section === 'cache' && (
                <div className="space-y-4">
                  <div className="db-panel overflow-hidden">
                    <div className="db-titlebar flex items-center gap-2 px-3 py-1.5 text-xs font-bold">
                      <Database className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Direct GitHub Distribution &amp; Integrity Manifest</span>
                    </div>

                    <div className="p-5">
                      <p className="text-xs leading-relaxed text-[#222222]">
                        The browser streams <code className="font-mono font-semibold">bank.enc</code>{' '}
                        directly from your public GitHub repository or CDN mirror and verifies SHA-256
                        integrity before committing atomically to IndexedDB. Vercel routes never
                        proxy the encrypted file.
                      </p>

                      <form onSubmit={handleSourceChange} className="mt-4 flex flex-wrap gap-2.5">
                        <input
                          type="text"
                          value={sourceInput}
                          onChange={(e) => setSourceInput(e.target.value)}
                          placeholder="https://raw.githubusercontent.com/org/repo/main"
                          aria-label="GitHub distribution base URL"
                          className="db-input min-w-[280px] flex-1 px-3 py-1.5 text-xs font-mono"
                        />
                        <button
                          type="submit"
                          className="db-btn-primary px-4 py-1.5 text-xs font-bold whitespace-nowrap"
                        >
                          Apply Source URL
                        </button>
                        {setupStatus?.autoUnlockAvailable && sourceUrl && (
                          <button
                            type="button"
                            disabled={autoUnlocking}
                            onClick={() => {
                              setSection('gitdb');
                              setPendingGitStage({ id: Date.now(), openHostedBank: true, changes: [] });
                              void handleAutoUnlockHostedBank();
                            }}
                            className="db-btn inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-bold text-[#14532D] whitespace-nowrap"
                          >
                            {autoUnlocking ? 'Decrypting...' : 'Load & Decrypt in Git DB'}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={handleOpenLegacyExtractor}
                          className="db-btn inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-[#000080] whitespace-nowrap"
                        >
                          <FileArchive className="h-3.5 w-3.5" aria-hidden="true" />
                          Extract Old .env DB
                        </button>
                      </form>

                      {pipelineDatabases.length > 0 && (
                        <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
                          <span className="font-bold text-black">Configured Server Databases:</span>
                          {pipelineDatabases.map((db) => (
                            <button
                              key={db.id}
                              type="button"
                              onClick={() => void applyDistributionUrl(db.githubUrl)}
                              className={`px-2.5 py-1 font-mono text-[11px] ${
                                sourceUrl === db.githubUrl ? 'db-btn-primary' : 'db-btn'
                              }`}
                            >
                              {db.id}: {db.githubUrl}
                            </button>
                          ))}
                        </div>
                      )}

                      {(cachedRecord?.manifest || remoteManifest) && (
                        <div className="db-sunken mt-5 overflow-hidden">
                          <table className="w-full border-collapse text-left text-xs">
                            <tbody>
                              {Object.entries(cachedRecord?.manifest || remoteManifest!).map(
                                ([key, val], idx) => (
                                  <tr
                                    key={key}
                                    className={`border-b border-[#C0C0C0] ${
                                      idx % 2 === 0 ? 'bg-white' : 'bg-[#F4F3EE]'
                                    }`}
                                  >
                                    <th className="db-th w-48 px-3 py-2 font-bold text-black">
                                      {key}
                                    </th>
                                    <td className="break-all px-3 py-2 font-mono text-black tabular-nums">
                                      {String(val)}
                                    </td>
                                  </tr>
                                ),
                              )}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {section === 'pipeline' && (
                <div className="space-y-4">
                  <div className="db-panel overflow-hidden">
                    <div className="db-titlebar flex items-center gap-2 px-3 py-1.5 text-xs font-bold">
                      <Code2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Use as a Database API Pipeline in Another App</span>
                    </div>

                    <div className="p-5 space-y-5 text-xs">
                      <p className="leading-relaxed text-[#222222]">
                        Deploy your own copy of VaultBank to Vercel with your keys, then connect any
                        of your other apps. Your GitHub repo serves compressed{' '}
                        <code className="font-mono font-semibold">bank.enc</code> directly to the
                        client&apos;s IndexedDB while your Vercel deployment enforces access and
                        exposes REST CRUD endpoints.
                      </p>

                      <div className="grid gap-3.5 md:grid-cols-2">
                        <div className="db-group p-3.5">
                          <div className="text-xs font-bold text-[#000080]">
                            1. Set Cross-Origin &amp; Keys on Your Vercel Deploy
                          </div>
                          <ul className="mt-2 space-y-1.5 text-xs text-black">
                            <li>
                              <code className="font-mono font-bold">ALLOWED_ORIGINS</code>: Add your
                              other app&apos;s URL (e.g.{' '}
                              <code className="font-mono">https://my-other-app.vercel.app</code>)
                            </li>
                            <li>
                              <code className="font-mono font-bold">GITHUB_BANK_URL</code>: Your
                              public GitHub raw or jsDelivr database folder URL
                            </li>
                            <li>
                              <code className="font-mono font-bold">BANK_MASTER_KEY_B64</code>:
                              Your server-only 256-bit AES key (never in client code)
                            </li>
                            <li>
                              <code className="font-mono font-bold">ACCESS_PASSPHRASE_HASHES</code> &amp;{' '}
                              <code className="font-mono font-bold">SESSION_SIGNING_SECRET</code>:
                              Auth credentials generated via <code className="font-mono">npm run key:generate</code>
                            </li>
                          </ul>
                        </div>

                        <div className="db-group p-3.5">
                          <div className="text-xs font-bold text-[#000080]">
                            2. Test / Preview Active GitHub Database Link
                          </div>
                          <form onSubmit={handleSourceChange} className="mt-2.5 flex gap-2">
                            <input
                              type="text"
                              value={sourceInput}
                              onChange={(e) => setSourceInput(e.target.value)}
                              placeholder="https://cdn.jsdelivr.net/gh/org/repo@main"
                              aria-label="External GitHub database URL"
                              className="db-input min-w-0 flex-1 px-2.5 py-1.5 text-xs font-mono"
                            />
                            <button
                              type="submit"
                              className="db-btn-primary px-3 py-1.5 text-xs font-bold whitespace-nowrap"
                            >
                              Set Link
                            </button>
                          </form>
                          <p className="mt-2 text-xs text-[#333333]">
                            Active link: <code className="font-mono text-black">{sourceUrl}</code>
                          </p>
                        </div>
                      </div>

                      <div>
                        <div className="flex items-center justify-between gap-4">
                          <h2 className="text-xs font-bold uppercase text-black">
                            Option A: Drop-In Browser SDK (<code className="font-mono">src/sdk/vaultbankClient.ts</code>)
                          </h2>
                          <button
                            type="button"
                            onClick={() => {
                              const snippet = `import { createVaultBankClient } from './vaultbankClient';

const db = createVaultBankClient({
  apiBaseUrl: '${typeof window !== 'undefined' ? window.location.origin : 'https://your-vault.vercel.app'}',
  githubDatabaseUrl: '${sourceUrl.startsWith('/') ? 'https://cdn.jsdelivr.net/gh/YOUR_ORG/YOUR_REPO@main' : sourceUrl}',
});

// 1. Authenticate (mints 42h server-signed session)
await db.authenticate('my-app-client', 'your-access-passphrase');

// 2. Sync bank.enc directly from GitHub -> IndexedDB + unwrap ECDH key + gunzip & decrypt
const { manifest } = await db.unlockDatabase();
console.log('Loaded', manifest.questionCount, 'questions');

// 3. Query locally in milliseconds with zero Vercel bandwidth
const { items, total } = db.query({ subject: 'Physics', difficulty: 'medium', limit: 20 });`;
                              navigator.clipboard?.writeText(snippet);
                              setCopiedSnippet(true);
                              window.setTimeout(() => setCopiedSnippet(false), 2000);
                            }}
                            className="db-btn inline-flex items-center gap-1.5 px-3 py-1 text-xs font-semibold whitespace-nowrap"
                          >
                            {copiedSnippet ? (
                              <>
                                <Check className="h-3.5 w-3.5 text-[#14532D]" aria-hidden="true" />
                                Copied
                              </>
                            ) : (
                              <>
                                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                                Copy Snippet
                              </>
                            )}
                          </button>
                        </div>

                        <pre className="db-sunken mt-2 overflow-x-auto bg-[#0B1020] p-3.5 text-xs leading-relaxed text-[#E2E8F0]">
{`import { createVaultBankClient } from './vaultbankClient';

const db = createVaultBankClient({
  apiBaseUrl: '${typeof window !== 'undefined' ? window.location.origin : 'https://your-vault.vercel.app'}',
  githubDatabaseUrl: '${sourceUrl.startsWith('/') ? 'https://cdn.jsdelivr.net/gh/YOUR_ORG/YOUR_REPO@main' : sourceUrl}',
});

// 1. Authenticate (mints 42h server-signed session)
await db.authenticate('my-app-client', 'your-access-passphrase');

// 2. Sync bank.enc directly from GitHub -> IndexedDB + unwrap ECDH key + gunzip & decrypt
const { manifest } = await db.unlockDatabase();

// 3. Query locally in milliseconds with zero Vercel bandwidth
const { items, total } = db.query({ subject: 'Physics', difficulty: 'medium', limit: 20 });`}
                        </pre>
                      </div>

                      <div className="db-sunken overflow-x-auto">
                        <table className="w-full border-collapse text-left text-xs">
                          <thead>
                            <tr>
                              <th className="db-th px-3 py-2 font-bold">Endpoint</th>
                              <th className="db-th px-3 py-2 font-bold">Method</th>
                              <th className="db-th px-3 py-2 font-bold">Purpose</th>
                            </tr>
                          </thead>
                          <tbody>
                            {[
                              ['/api/pipeline/config', 'GET', 'Discover GitHub database URL(s) & protocol metadata'],
                              ['/api/access/request', 'POST', 'Verify passphrase & issue 42-hour Bearer session token'],
                              ['/api/key/authorize', 'POST', 'Ephemeral ECDH wrap of server master key (< 1 KB)'],
                              ['/api/bank/questions', 'GET / POST', 'Search, filter, or fetch by ID (Passphrase or Bearer auth)'],
                              ['/api/bank/add', 'POST', 'Add question(s) -> re-encrypt -> decrypt check -> push GitHub'],
                              ['/api/bank/update', 'POST / PATCH', 'Edit question text, single option, or answer -> verify -> push'],
                              ['/api/bank/delete', 'POST / DELETE', 'Delete question(s) by ID -> re-encrypt -> verify -> push'],
                              ['/api/bank/mutate', 'POST', 'Atomic batch add + update + delete in a single Git commit'],
                              ['/api/session/validate', 'POST', 'Verify server clock & revocation status'],
                              ['/api/session/renew', 'POST', 'Rotate token & extend active session by 42 hours'],
                            ].map(([ep, method, purpose], idx) => (
                              <tr
                                key={ep}
                                className={`border-b border-[#C0C0C0] ${
                                  idx % 2 === 0 ? 'bg-white' : 'bg-[#F4F3EE]'
                                }`}
                              >
                                <td className="border-r border-[#D4D0C8] px-3 py-2 font-mono font-semibold text-[#000080]">
                                  {ep}
                                </td>
                                <td className="border-r border-[#D4D0C8] px-3 py-2 font-mono text-black">
                                  {method}
                                </td>
                                <td className="px-3 py-2 text-black">{purpose}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>

                      <div className="space-y-2">
                        <h2 className="text-xs font-bold uppercase text-black">
                          Option B: Edit &amp; Query Encrypted <code className="font-mono">.enc</code> via REST API
                        </h2>
                        <p className="text-xs text-[#222222]">
                          Authenticate with <code className="font-mono font-bold">X-Vault-Passphrase</code>{' '}
                          (or <code className="font-mono font-bold">Authorization: Bearer &lt;token&gt;</code>{' '}
                          from <code className="font-mono">/api/access/request</code>). Set{' '}
                          <code className="font-mono font-bold">GITHUB_WRITE_TOKEN</code> on Vercel (or pass{' '}
                          <code className="font-mono font-bold">X-GitHub-Token</code>) so verified edits push automatically to GitHub.
                        </p>
                        <pre className="db-sunken overflow-x-auto bg-[#0B1020] p-3.5 text-xs leading-relaxed text-[#E2E8F0]">
{`# 1. Search questions (paginated, fast even on 70k+ question .enc files)
curl -H "X-Vault-Passphrase: YOUR_PASSPHRASE" \\
  "${typeof window !== 'undefined' ? window.location.origin : 'https://your-vault.vercel.app'}/api/bank/questions?search=Sets&page=1&pageSize=10"

# 2. Add a question (encrypts + runs round-trip decrypt check + commits to GitHub)
curl -X POST "${typeof window !== 'undefined' ? window.location.origin : 'https://your-vault.vercel.app'}/api/bank/add" \\
  -H "Content-Type: application/json" \\
  -H "X-Vault-Passphrase: YOUR_PASSPHRASE" \\
  -d '{
    "question": {
      "id": "3cef6a446e41",
      "chapter_no": "1.1",
      "chapter": "Sets and logic",
      "question": "On the set $A = \\\\{1, 2, 3\\\\}$, the relation $R$ is",
      "options": [
        "an equivalence relation",
        "reflexive and transitive but not symmetric",
        "reflexive and symmetric but not transitive",
        "symmetric and transitive but not reflexive"
      ]
    }
  }'

# 3. Edit an option or question text by ID
curl -X PATCH "${typeof window !== 'undefined' ? window.location.origin : 'https://your-vault.vercel.app'}/api/bank/update" \\
  -H "Content-Type: application/json" \\
  -H "X-Vault-Passphrase: YOUR_PASSPHRASE" \\
  -d '{"id":"3cef6a446e41","optionUpdates":{"2":"reflexive and symmetric only"},"answer":"reflexive and symmetric only"}'

# 4. Delete a question by ID
curl -X POST "${typeof window !== 'undefined' ? window.location.origin : 'https://your-vault.vercel.app'}/api/bank/delete" \\
  -H "Content-Type: application/json" \\
  -H "X-Vault-Passphrase: YOUR_PASSPHRASE" \\
  -d '{"id":"3cef6a446e41"}'`}
                        </pre>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {section === 'security' && (
                <div className="space-y-4">
                  <div className="db-panel overflow-hidden">
                    <div className="db-titlebar flex items-center gap-2 px-3 py-1.5 text-xs font-bold">
                      <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Session Revocation Console</span>
                    </div>

                    <div className="p-5">
                      <p className="text-xs leading-relaxed text-[#222222]">
                        Revoke an active 42-hour session or all sessions for a client ID via{' '}
                        <code className="font-mono font-semibold">POST /api/admin/revoke</code>.
                        The Target Session ID UUID appears in the left &ldquo;42-Hour Session&rdquo;
                        box (auto-filled when you unlock) or in the JSON response from{' '}
                        <code className="font-mono">/api/access/request</code>.
                      </p>

                      <form onSubmit={handleAdminRevoke} className="mt-4 space-y-3.5 max-w-xl text-xs">
                        <div>
                          <label htmlFor="admin-secret" className="block font-bold text-black">
                            Admin Bearer Token (ADMIN_API_SECRET or preview token)
                          </label>
                          <input
                            id="admin-secret"
                            type="password"
                            value={adminSecret}
                            onChange={(e) => setAdminSecret(e.target.value)}
                            required
                            className="db-input mt-1 w-full px-3 py-1.5 font-mono text-xs"
                          />
                        </div>
                        <div className="grid gap-3 sm:grid-cols-2">
                          <div>
                            <div className="flex items-center justify-between gap-2">
                              <label htmlFor="rev-sid" className="block font-bold text-black">
                                Target Session ID
                              </label>
                              {session && (
                                <button
                                  type="button"
                                  onClick={() => setRevokeTargetSessionId(session.sessionId)}
                                  className="text-[11px] font-bold text-[#000080] underline"
                                >
                                  Use current
                                </button>
                              )}
                            </div>
                            <input
                              id="rev-sid"
                              type="text"
                              value={revokeTargetSessionId}
                              onChange={(e) => setRevokeTargetSessionId(e.target.value)}
                              placeholder="UUID from 42-Hour Session"
                              className="db-input mt-1 w-full px-3 py-1.5 font-mono text-xs"
                            />
                          </div>
                          <div>
                            <label htmlFor="rev-uid" className="block font-bold text-black">
                              Target Client / User ID (optional)
                            </label>
                            <input
                              id="rev-uid"
                              type="text"
                              value={revokeTargetUserId}
                              onChange={(e) => setRevokeTargetUserId(e.target.value)}
                              placeholder="e.g. client-01"
                              className="db-input mt-1 w-full px-3 py-1.5 font-mono text-xs"
                            />
                          </div>
                        </div>

                        {revokeFeedback && (
                          <div className="db-sunken px-3 py-2 text-xs font-semibold text-black">
                            {revokeFeedback}
                          </div>
                        )}

                        <button
                          type="submit"
                          className="db-btn-primary px-4 py-1.5 text-xs font-bold whitespace-nowrap"
                        >
                          Revoke Access
                        </button>
                      </form>
                    </div>
                  </div>
                </div>
              )}
            </main>
          </div>
        )}
      </div>

      {editingQuestion !== null && (
        <QuestionEditorModal
          initialQuestion={editingQuestion === 'new' ? null : editingQuestion}
          facets={editorFacets}
          onSave={handleSaveQuestionEdit}
          onClose={() => setEditingQuestion(null)}
        />
      )}

      {showSaveEncryptedModal && (
        <SaveEncryptedBankModal
          initialVersion={cachedRecord?.manifest.bankVersion}
          initialMasterKeyB64={bankManager.getDirectMasterKeyInMemory()}
          initialGithubTarget={activeGithubBankTarget}
          onExportPayload={() => bankManager.exportUnlockedBank()}
          onSaved={(msg) => {
            setDirtyQuestionEdits(0);
            setNoticeMsg(msg);
          }}
          onClose={() => setShowSaveEncryptedModal(false)}
        />
      )}

      {walkthroughOpen && (
        <WalkthroughModal
          onNavigate={(target) => setSection(target)}
          onClose={() => setWalkthroughOpen(false)}
        />
      )}
    </div>
  );
}
