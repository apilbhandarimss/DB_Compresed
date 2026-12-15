import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Code2,
  Copy,
  Database,
  HardDrive,
  Lock,
  RefreshCw,
  Search,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import { AccessGate } from './components/AccessGate.tsx';
import { QuestionCard } from './components/QuestionCard.tsx';
import { bankManager, normalizeSourceBaseUrl, type DownloadProgress } from './lib/bankManager.ts';
import { computeServerSyncedRemainingSeconds } from './lib/cryptoClient.ts';
import type { CachedBankRecord } from './lib/indexedDbManager.ts';
import type {
  BankManifest,
  CachePhase,
  CacheStats,
  SessionInfo,
  SetupStatusResponse,
} from './shared/types.ts';
import type { QueryResult, WorkerFacets } from './workers/bankDecryptWorker.ts';

type WorkspaceSection = 'bank' | 'cache' | 'pipeline' | 'security';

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
  const [section, setSection] = useState<WorkspaceSection>('bank');
  const [setupStatus, setSetupStatus] = useState<SetupStatusResponse | null>(null);
  const [sourceUrl, setSourceUrl] = useState<string>(
    normalizeSourceBaseUrl(import.meta.env.VITE_GITHUB_BANK_BASE_URL || '/demo-bank'),
  );
  const [sourceInput, setSourceInput] = useState<string>(
    normalizeSourceBaseUrl(import.meta.env.VITE_GITHUB_BANK_BASE_URL || '/demo-bank'),
  );

  const [cacheStats, setCacheStats] = useState<CacheStats>(EMPTY_CACHE_STATS);
  const [remoteManifest, setRemoteManifest] = useState<BankManifest | null>(null);
  const [cachedRecord, setCachedRecord] = useState<CachedBankRecord | null>(null);
  const [phase, setPhase] = useState<CachePhase>('idle');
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
  const [queryResult, setQueryResult] = useState<QueryResult | null>(null);
  const [search, setSearch] = useState('');
  const [exam, setExam] = useState('all');
  const [subject, setSubject] = useState('all');
  const [chapter, setChapter] = useState('all');
  const [difficulty, setDifficulty] = useState('all');
  const [language, setLanguage] = useState('all');
  const [page, setPage] = useState(1);

  // Admin revocation tester state
  const [adminSecret, setAdminSecret] = useState('');
  const [revokeTargetSessionId, setRevokeTargetSessionId] = useState('');
  const [revokeTargetUserId, setRevokeTargetUserId] = useState('');
  const [revokeFeedback, setRevokeFeedback] = useState<string | null>(null);
  const [copiedSnippet, setCopiedSnippet] = useState(false);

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

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const status = await bankManager.fetchSetupStatus();
        if (!active) return;
        setSetupStatus(status);
        const resolvedUrl = normalizeSourceBaseUrl(
          import.meta.env.VITE_GITHUB_BANK_BASE_URL || status.defaultSourceUrl || '/demo-bank',
        );
        setSourceUrl(resolvedUrl);
        setSourceInput(resolvedUrl);
        await refreshCacheStatus(resolvedUrl);
      } catch (err) {
        if (!active) return;
        setErrorMsg(err instanceof Error ? err.message : 'Unable to initialize workspace.');
      }
    })();
    return () => {
      active = false;
    };
  }, [refreshCacheStatus]);

  // Update server-synced 42h countdown every second while unlocked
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

  // Run worker queries whenever filters or unlocked state change
  useEffect(() => {
    if (phase !== 'unlocked' || !facets) return;
    let active = true;
    bankManager
      .queryQuestions({
        search,
        exam,
        subject,
        chapter,
        difficulty,
        language,
        page,
        pageSize: 10,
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
  }, [phase, facets, search, exam, subject, chapter, difficulty, language, page]);

  async function handleClaimInitialPassphrase(passphrase: string, label: string) {
    const res = await bankManager.claimInitialPassphrase(passphrase, label);
    const updatedStatus = await bankManager.fetchSetupStatus();
    setSetupStatus(updatedStatus);
    return res;
  }

  async function handleUnlock(userId: string, passphrase: string) {
    setErrorMsg(null);
    setNoticeMsg(null);

    // 1. Authenticate & mint individual 42h session on Vercel
    const authRes = await bankManager.requestAccessSession(userId, passphrase);
    setSession(authRes.session);
    setSyncedAtMs(authRes.syncedAtClientMs);
    setRevokeTargetSessionId(authRes.session.sessionId);
    setRevokeTargetUserId(authRes.session.userId);

    // 2. Sync encrypted bank directly from GitHub ONLY if missing, outdated, or corrupted
    const record = await bankManager.ensureEncryptedBankCached(
      sourceUrl,
      (prog) => setDownloadProgress(prog),
      (p) => setPhase(p),
    );
    setCachedRecord(record);

    // 3. Request ephemeral ECDH-wrapped key & decrypt in Web Worker
    setPhase('decrypting');
    const unlocked = await bankManager.authorizeAndDecryptBank(record);
    setSession(unlocked.session);
    setSyncedAtMs(unlocked.syncedAtClientMs);
    setFacets(unlocked.facets);
    setPhase('unlocked');
    setSection('bank');
    await refreshCacheStatus(sourceUrl);
  }

  async function handleLockSession() {
    await bankManager.lockAndClearMemoryKey();
    setSession(null);
    setFacets(null);
    setQueryResult(null);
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
      setQueryResult(null);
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
      setQueryResult(null);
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
    setQueryResult(null);
    setCachedRecord(null);
    setPhase('idle');
    await refreshCacheStatus(sourceUrl);
    setNoticeMsg('Cleared encrypted cache from IndexedDB and discarded memory keys.');
  }

  async function handleSourceChange(e: FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const normalized = normalizeSourceBaseUrl(sourceInput);
      setSourceInput(normalized);
      setSourceUrl(normalized);
      await bankManager.fetchRemoteManifest(normalized);
      await refreshCacheStatus(normalized);
      setNoticeMsg(`Distribution source verified and updated to ${normalized}`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to reach manifest.json at source URL.');
    }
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

  const availableChapters =
    subject !== 'all' && facets?.chaptersBySubject[subject]
      ? facets.chaptersBySubject[subject]
      : [];

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      {/* Three-Zone Top Bar */}
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-8 px-6 py-4">
          <a
            href="#top"
            onClick={(e) => {
              e.preventDefault();
              setSection('bank');
            }}
            className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            VaultBank
          </a>

          <nav aria-label="Primary" className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600">
            <button
              type="button"
              onClick={() => setSection('bank')}
              className={`transition-colors whitespace-nowrap shrink-0 hover:text-slate-900 ${
                section === 'bank' ? 'text-slate-900 underline decoration-sky-600 underline-offset-8' : ''
              }`}
            >
              Question Bank
            </button>
            <button
              type="button"
              onClick={() => setSection('cache')}
              className={`transition-colors whitespace-nowrap shrink-0 hover:text-slate-900 ${
                section === 'cache' ? 'text-slate-900 underline decoration-sky-600 underline-offset-8' : ''
              }`}
            >
              Cache & Source
            </button>
            <button
              type="button"
              onClick={() => setSection('pipeline')}
              className={`transition-colors whitespace-nowrap shrink-0 hover:text-slate-900 ${
                section === 'pipeline' ? 'text-slate-900 underline decoration-sky-600 underline-offset-8' : ''
              }`}
            >
              API Pipeline
            </button>
            <button
              type="button"
              onClick={() => setSection('security')}
              className={`transition-colors whitespace-nowrap shrink-0 hover:text-slate-900 ${
                section === 'security' ? 'text-slate-900 underline decoration-sky-600 underline-offset-8' : ''
              }`}
            >
              Session & Revocation
            </button>
          </nav>

          <div className="flex items-center shrink-0">
            {phase === 'unlocked' ? (
              <button
                type="button"
                onClick={handleLockSession}
                className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-900 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
              >
                <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                Lock Session
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setSection('bank')}
                className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-slate-800 whitespace-nowrap shrink-0"
              >
                Unlock Access
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Main Workspace Canvas */}
      <div className="mx-auto grid max-w-[1440px] gap-6 px-6 py-6 lg:grid-cols-[280px_minmax(0,1fr)]">
        {/* Sidebar */}
        <aside className="space-y-4">
          {/* 42-Hour Session Card */}
          <section className="rounded-xl border border-slate-200 bg-white p-5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-slate-900">42-Hour Session</h2>
              <Clock className="h-4 w-4 text-slate-500" aria-hidden="true" />
            </div>

            {session ? (
              <div className="mt-3 space-y-3">
                <div>
                  <div className="text-xs text-slate-500">Server-Synced Remaining</div>
                  <div className="mt-0.5 font-mono text-lg font-semibold text-slate-900 tabular-nums">
                    {formatCountdown(remainingSeconds)}
                  </div>
                </div>

                <div className="space-y-1 border-t border-slate-100 pt-2.5 text-xs text-slate-600">
                  <div className="flex justify-between gap-2">
                    <span>User</span>
                    <span className="truncate font-mono text-slate-900">{session.userId}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span>Session ID</span>
                    <span className="font-mono text-slate-900">
                      {session.sessionId.slice(0, 8)}…
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span>Key Storage</span>
                    <span className="font-medium text-emerald-700">Memory Only</span>
                  </div>
                </div>

                <div className="flex gap-2 pt-1">
                  <button
                    type="button"
                    onClick={handleValidateSession}
                    className="flex-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                  >
                    Validate
                  </button>
                  <button
                    type="button"
                    onClick={handleRenewSession}
                    className="flex-1 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-700 whitespace-nowrap"
                  >
                    Renew 42h
                  </button>
                </div>
              </div>
            ) : (
              <p className="mt-2 text-xs leading-relaxed text-slate-500">
                No active session in memory. Authenticate to obtain an individual wrapped key.
              </p>
            )}
          </section>

          {/* Local IndexedDB Cache Card */}
          <section className="rounded-xl border border-slate-200 bg-white p-5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-slate-900">IndexedDB Cache</h2>
              <HardDrive className="h-4 w-4 text-slate-500" aria-hidden="true" />
            </div>

            <div className="mt-3 space-y-1.5 text-xs text-slate-600">
              <div className="flex justify-between gap-2">
                <span>Status</span>
                <span className="font-medium text-slate-900">
                  {cacheStats.hasCachedBank ? 'Cached & Verified' : 'Not Cached'}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span>Local Version</span>
                <span className="font-mono text-slate-900 tabular-nums">
                  {cacheStats.cachedVersion || '—'}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span>Remote Version</span>
                <span className="font-mono text-slate-900 tabular-nums">
                  {cacheStats.remoteVersion || '—'}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span>Encrypted Size</span>
                <span className="font-mono text-slate-900 tabular-nums">
                  {formatBytes(cacheStats.ciphertextBytes)}
                </span>
              </div>
              {(cachedRecord?.manifest || remoteManifest) && (
                <div className="flex justify-between gap-2">
                  <span>Compression</span>
                  <span className="font-mono text-emerald-700 tabular-nums">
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
                <span>Persistence</span>
                <span className="text-slate-900">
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
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                Sync
              </button>
              <button
                type="button"
                onClick={handlePurgeCache}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 whitespace-nowrap"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                Clear
              </button>
            </div>
          </section>

          {/* Exam & Subject Facets when Unlocked */}
          {phase === 'unlocked' && facets && (
            <>
              {facets.exams.length > 0 && (
                <section className="rounded-xl border border-slate-200 bg-white p-5">
                  <h2 className="text-sm font-semibold text-slate-900">Exams</h2>
                  <div className="mt-3 space-y-1">
                    <button
                      type="button"
                      onClick={() => {
                        setExam('all');
                        setPage(1);
                      }}
                      className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors ${
                        exam === 'all'
                          ? 'bg-slate-900 text-white'
                          : 'text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      <span>All Exams</span>
                      <span className="font-mono tabular-nums">{facets.totalQuestions}</span>
                    </button>
                    {facets.exams.map((ex) => (
                      <button
                        key={ex.name}
                        type="button"
                        onClick={() => {
                          setExam(ex.name);
                          setPage(1);
                        }}
                        className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs font-medium uppercase transition-colors ${
                          exam === ex.name
                            ? 'bg-slate-900 text-white'
                            : 'text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        <span className="truncate">{ex.name}</span>
                        <span className="font-mono tabular-nums">{ex.count}</span>
                      </button>
                    ))}
                  </div>
                </section>
              )}

              <section className="rounded-xl border border-slate-200 bg-white p-5">
                <h2 className="text-sm font-semibold text-slate-900">Subjects</h2>
                <div className="mt-3 space-y-1">
                  <button
                    type="button"
                    onClick={() => {
                      setSubject('all');
                      setChapter('all');
                      setPage(1);
                    }}
                    className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors ${
                      subject === 'all'
                        ? 'bg-slate-900 text-white'
                        : 'text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    <span>All Subjects</span>
                    <span className="font-mono tabular-nums">{facets.totalQuestions}</span>
                  </button>
                  {facets.subjects.map((subj) => (
                    <button
                      key={subj.name}
                      type="button"
                      onClick={() => {
                        setSubject(subj.name);
                        setChapter('all');
                        setPage(1);
                      }}
                      className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs font-medium capitalize transition-colors ${
                        subject === subj.name
                          ? 'bg-slate-900 text-white'
                          : 'text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      <span className="truncate">{subj.name}</span>
                      <span className="font-mono tabular-nums">{subj.count}</span>
                    </button>
                  ))}
                </div>
              </section>
            </>
          )}
        </aside>

        {/* Main Content Viewport */}
        <main className="min-w-0 space-y-5">
          {/* Mobile Section Switcher */}
          <div className="flex gap-1 rounded-lg bg-slate-200/70 p-1 md:hidden">
            {(['bank', 'cache', 'pipeline', 'security'] as WorkspaceSection[]).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setSection(tab)}
                className={`flex-1 rounded-md px-2 py-1.5 text-xs font-medium capitalize ${
                  section === tab ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                }`}
              >
                {tab}
              </button>
            ))}
          </div>

          {noticeMsg && (
            <div className="rounded-lg border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-900">
              {noticeMsg}
            </div>
          )}

          {errorMsg && section !== 'bank' && (
            <div
              role="alert"
              className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
            >
              {errorMsg}
            </div>
          )}

          {section === 'bank' && (
            <>
              {phase !== 'unlocked' ? (
                <AccessGate
                  setupStatus={setupStatus}
                  cacheStats={cacheStats}
                  phase={phase}
                  downloadPercent={downloadProgress.percent}
                  errorMessage={errorMsg}
                  onClaimInitialPassphrase={handleClaimInitialPassphrase}
                  onUnlock={handleUnlock}
                />
              ) : (
                <div className="space-y-4">
                  {/* Filter Toolbar */}
                  <div className="rounded-xl border border-slate-200 bg-white p-4">
                    <div className="grid gap-3 md:grid-cols-4">
                      <div className="relative md:col-span-2">
                        <Search
                          className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
                          aria-hidden="true"
                        />
                        <input
                          type="search"
                          value={search}
                          onChange={(e) => {
                            setSearch(e.target.value);
                            setPage(1);
                          }}
                          placeholder="Search questions, IDs, or chapters..."
                          aria-label="Search questions"
                          className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm text-slate-900 focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/15"
                        />
                      </div>

                      <select
                        value={difficulty}
                        onChange={(e) => {
                          setDifficulty(e.target.value);
                          setPage(1);
                        }}
                        aria-label="Filter by difficulty"
                        className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-sky-600 focus:outline-none"
                      >
                        <option value="all">All Difficulties</option>
                        {facets?.difficulties.map((d) => (
                          <option key={d} value={d}>
                            {d}
                          </option>
                        ))}
                      </select>

                      <select
                        value={language}
                        onChange={(e) => {
                          setLanguage(e.target.value);
                          setPage(1);
                        }}
                        aria-label="Filter by language"
                        className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-sky-600 focus:outline-none"
                      >
                        <option value="all">All Languages</option>
                        {facets?.languages.map((lang) => (
                          <option key={lang} value={lang}>
                            {lang}
                          </option>
                        ))}
                      </select>
                    </div>

                    {availableChapters.length > 0 && (
                      <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
                        <span className="text-xs font-medium text-slate-500">Chapter:</span>
                        <select
                          value={chapter}
                          onChange={(e) => {
                            setChapter(e.target.value);
                            setPage(1);
                          }}
                          aria-label="Filter by chapter"
                          className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-sky-600 focus:outline-none"
                        >
                          <option value="all">All Chapters in {subject}</option>
                          {availableChapters.map((c) => (
                            <option key={c} value={c}>
                              {c}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                  </div>

                  {/* Results Summary & Pagination */}
                  {queryResult && (
                    <div className="flex flex-wrap items-center justify-between gap-3 px-1 text-xs text-slate-600">
                      <span className="font-mono tabular-nums">
                        Showing {queryResult.items.length} of {queryResult.totalMatched} matched questions
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={queryResult.page <= 1}
                          onClick={() => setPage((p) => Math.max(1, p - 1))}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                        >
                          <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                          Prev
                        </button>
                        <span className="font-mono tabular-nums">
                          Page {queryResult.page} / {queryResult.totalPages}
                        </span>
                        <button
                          type="button"
                          disabled={queryResult.page >= queryResult.totalPages}
                          onClick={() => setPage((p) => Math.min(queryResult.totalPages, p + 1))}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                        >
                          Next
                          <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Question List */}
                  {queryResult && queryResult.items.length > 0 ? (
                    <div className="space-y-4">
                      {queryResult.items.map((item) => (
                        <QuestionCard key={String(item.id)} item={item} />
                      ))}
                    </div>
                  ) : (
                    <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-600">
                      No questions match your current filters.
                    </div>
                  )}
                </div>
              )}
            </>
          )}

          {section === 'cache' && (
            <div className="space-y-6">
              <div className="rounded-xl border border-slate-200 bg-white p-6">
                <div className="flex items-center gap-2.5">
                  <Database className="h-5 w-5 text-sky-600" aria-hidden="true" />
                  <h1 className="text-lg font-semibold text-slate-900">
                    Direct GitHub Distribution & Integrity Manifest
                  </h1>
                </div>
                <p className="mt-2 text-sm leading-relaxed text-slate-600">
                  The browser streams <code className="text-xs">bank.enc</code> directly from your
                  public GitHub repository or CDN mirror and verifies SHA-256 integrity before
                  committing atomically to IndexedDB. Vercel routes never proxy the encrypted file.
                </p>

                <form onSubmit={handleSourceChange} className="mt-5 flex flex-wrap gap-3">
                  <input
                    type="text"
                    value={sourceInput}
                    onChange={(e) => setSourceInput(e.target.value)}
                    placeholder="https://raw.githubusercontent.com/org/repo/main"
                    aria-label="GitHub distribution base URL"
                    className="min-w-[280px] flex-1 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 font-mono focus:border-sky-600 focus:outline-none"
                  />
                  <button
                    type="submit"
                    className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 whitespace-nowrap"
                  >
                    Apply Source URL
                  </button>
                </form>

                {(cachedRecord?.manifest || remoteManifest) && (
                  <div className="mt-6 overflow-hidden rounded-lg border border-slate-200">
                    <table className="w-full text-left text-xs">
                      <tbody className="divide-y divide-slate-100">
                        {Object.entries(cachedRecord?.manifest || remoteManifest!).map(
                          ([key, val]) => (
                            <tr key={key} className="bg-white">
                              <th className="w-48 px-4 py-2.5 font-medium text-slate-600">{key}</th>
                              <td className="break-all px-4 py-2.5 font-mono text-slate-900 tabular-nums">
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
          )}

          {section === 'pipeline' && (
            <div className="space-y-6">
              <div className="rounded-xl border border-slate-200 bg-white p-6">
                <div className="flex items-center gap-2.5">
                  <Code2 className="h-5 w-5 text-sky-600" aria-hidden="true" />
                  <h1 className="text-lg font-semibold text-slate-900">
                    Use as a Database API Pipeline in Another App
                  </h1>
                </div>
                <p className="mt-2 text-sm leading-relaxed text-slate-600">
                  Any external frontend app can treat this deployment as an encrypted database
                  authority. Your GitHub repo serves the compressed{' '}
                  <code className="text-xs">bank.enc</code> directly to the client’s IndexedDB,
                  while this Vercel server holds <code className="text-xs">BANK_MASTER_KEY_B64</code>{' '}
                  and issues ephemeral ECDH-wrapped keys for 42-hour sessions.
                </p>

                <div className="mt-5 grid gap-4 md:grid-cols-2">
                  <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
                    <div className="text-xs font-semibold text-slate-900">
                      1. Set Cross-Origin & GitHub Link on Vercel
                    </div>
                    <ul className="mt-2 space-y-1.5 text-xs text-slate-600">
                      <li>
                        <code className="font-mono text-slate-800">ALLOWED_ORIGINS</code>: Add your
                        other app’s URL (e.g. <code className="font-mono">https://quiz.example.com</code>)
                      </li>
                      <li>
                        <code className="font-mono text-slate-800">GITHUB_BANK_URL</code>: Your
                        public GitHub raw or jsDelivr database URL
                      </li>
                      <li>
                        <code className="font-mono text-slate-800">BANK_MASTER_KEY_B64</code>:
                        Server-only 256-bit AES key (never exposed)
                      </li>
                    </ul>
                  </div>

                  <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
                    <div className="text-xs font-semibold text-slate-900">
                      2. Configure GitHub Database Link Here
                    </div>
                    <form onSubmit={handleSourceChange} className="mt-2.5 flex gap-2">
                      <input
                        type="text"
                        value={sourceInput}
                        onChange={(e) => setSourceInput(e.target.value)}
                        placeholder="https://cdn.jsdelivr.net/gh/org/repo@main"
                        aria-label="External GitHub database URL"
                        className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-mono text-slate-900 focus:border-sky-600 focus:outline-none"
                      />
                      <button
                        type="submit"
                        className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap"
                      >
                        Set Link
                      </button>
                    </form>
                    <p className="mt-2 text-xs text-slate-500">
                      Active link: <code className="font-mono text-slate-700">{sourceUrl}</code>
                    </p>
                  </div>
                </div>

                <div className="mt-6">
                  <div className="flex items-center justify-between gap-4">
                    <h2 className="text-sm font-semibold text-slate-900">
                      Drop-In Client SDK Usage (<code className="text-xs">src/sdk/vaultbankClient.ts</code>)
                    </h2>
                    <button
                      type="button"
                      onClick={() => {
                        const snippet = `import { createVaultBankClient } from './vaultbankClient';

const db = createVaultBankClient({
  apiBaseUrl: '${typeof window !== 'undefined' ? window.location.origin : 'https://your-vault.vercel.app'}',
  githubDatabaseUrl: '${sourceUrl.startsWith('/') ? 'https://cdn.jsdelivr.net/gh/YOUR_ORG/YOUR_REPO@main' : sourceUrl}',
});

// 1. Authenticate user (mints 42h server-signed session)
await db.authenticate('user-1042', 'your-access-passphrase');

// 2. Sync bank.enc directly from GitHub -> IndexedDB + unwrap ECDH key + gunzip & decrypt
const { manifest } = await db.unlockDatabase();
console.log('Loaded', manifest.questionCount, 'questions');

// 3. Query locally in milliseconds with zero extra API/Vercel bandwidth
const { items, total } = db.query({ subject: 'Physics', difficulty: 'medium', limit: 20 });`;
                        navigator.clipboard?.writeText(snippet);
                        setCopiedSnippet(true);
                        window.setTimeout(() => setCopiedSnippet(false), 2000);
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                    >
                      {copiedSnippet ? (
                        <>
                          <Check className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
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

                  <pre className="mt-2.5 overflow-x-auto rounded-lg border border-slate-200 bg-slate-900 p-4 text-xs leading-relaxed text-slate-100">
{`import { createVaultBankClient } from './vaultbankClient';

const db = createVaultBankClient({
  apiBaseUrl: '${typeof window !== 'undefined' ? window.location.origin : 'https://your-vault.vercel.app'}',
  githubDatabaseUrl: '${sourceUrl.startsWith('/') ? 'https://cdn.jsdelivr.net/gh/YOUR_ORG/YOUR_REPO@main' : sourceUrl}',
});

// 1. Authenticate user (mints 42h server-signed session)
await db.authenticate('user-1042', 'your-access-passphrase');

// 2. Sync bank.enc directly from GitHub -> IndexedDB + unwrap ECDH key + gunzip & decrypt
const { manifest } = await db.unlockDatabase();

// 3. Query locally in milliseconds with zero Vercel bandwidth
const { items, total } = db.query({ subject: 'Physics', difficulty: 'medium', limit: 20 });`}
                  </pre>
                </div>

                <div className="mt-6 overflow-hidden rounded-lg border border-slate-200">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 text-slate-600">
                      <tr>
                        <th className="px-4 py-2.5 font-medium">Endpoint</th>
                        <th className="px-4 py-2.5 font-medium">Method</th>
                        <th className="px-4 py-2.5 font-medium">Purpose</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 bg-white">
                      <tr>
                        <td className="px-4 py-2.5 font-mono text-slate-900">/api/pipeline/config</td>
                        <td className="px-4 py-2.5 font-mono text-slate-600">GET</td>
                        <td className="px-4 py-2.5 text-slate-700">Discover GitHub database URL(s) & protocol metadata</td>
                      </tr>
                      <tr>
                        <td className="px-4 py-2.5 font-mono text-slate-900">/api/access/request</td>
                        <td className="px-4 py-2.5 font-mono text-slate-600">POST</td>
                        <td className="px-4 py-2.5 text-slate-700">Verify passphrase & issue 42-hour Bearer session token</td>
                      </tr>
                      <tr>
                        <td className="px-4 py-2.5 font-mono text-slate-900">/api/key/authorize</td>
                        <td className="px-4 py-2.5 font-mono text-slate-600">POST</td>
                        <td className="px-4 py-2.5 text-slate-700">Ephemeral ECDH wrap of server master key (&lt; 1 KB)</td>
                      </tr>
                      <tr>
                        <td className="px-4 py-2.5 font-mono text-slate-900">/api/session/validate</td>
                        <td className="px-4 py-2.5 font-mono text-slate-600">POST</td>
                        <td className="px-4 py-2.5 text-slate-700">Verify server clock & revocation status</td>
                      </tr>
                      <tr>
                        <td className="px-4 py-2.5 font-mono text-slate-900">/api/session/renew</td>
                        <td className="px-4 py-2.5 font-mono text-slate-600">POST</td>
                        <td className="px-4 py-2.5 text-slate-700">Rotate token & extend active session by 42 hours</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {section === 'security' && (
            <div className="space-y-6">
              <div className="rounded-xl border border-slate-200 bg-white p-6">
                <div className="flex items-center gap-2.5">
                  <ShieldAlert className="h-5 w-5 text-sky-600" aria-hidden="true" />
                  <h1 className="text-lg font-semibold text-slate-900">
                    Administrator Session Revocation
                  </h1>
                </div>
                <p className="mt-2 text-sm leading-relaxed text-slate-600">
                  Revoke an active 42-hour session or all sessions for a user ID via{' '}
                  <code className="text-xs">POST /api/admin/revoke</code>. Expired or revoked
                  sessions are blocked from renewing or receiving wrapped decryption keys.
                </p>

                <form onSubmit={handleAdminRevoke} className="mt-5 space-y-4 max-w-xl">
                  <div>
                    <label htmlFor="admin-secret" className="block text-xs font-medium text-slate-700">
                      Admin Bearer Token (ADMIN_API_SECRET or preview token)
                    </label>
                    <input
                      id="admin-secret"
                      type="password"
                      value={adminSecret}
                      onChange={(e) => setAdminSecret(e.target.value)}
                      required
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-mono focus:border-sky-600 focus:outline-none"
                    />
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label htmlFor="rev-sid" className="block text-xs font-medium text-slate-700">
                        Target Session ID
                      </label>
                      <input
                        id="rev-sid"
                        type="text"
                        value={revokeTargetSessionId}
                        onChange={(e) => setRevokeTargetSessionId(e.target.value)}
                        placeholder="UUID"
                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-mono focus:border-sky-600 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label htmlFor="rev-uid" className="block text-xs font-medium text-slate-700">
                        Target User ID (optional)
                      </label>
                      <input
                        id="rev-uid"
                        type="text"
                        value={revokeTargetUserId}
                        onChange={(e) => setRevokeTargetUserId(e.target.value)}
                        placeholder="e.g. student-01"
                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-mono focus:border-sky-600 focus:outline-none"
                      />
                    </div>
                  </div>

                  {revokeFeedback && (
                    <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-800">
                      {revokeFeedback}
                    </div>
                  )}

                  <button
                    type="submit"
                    className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 whitespace-nowrap"
                  >
                    Revoke Access
                  </button>
                </form>
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
