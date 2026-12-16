import { useEffect, useState, type FormEvent } from 'react';
import {
  CheckCircle2,
  Database,
  Eye,
  EyeOff,
  FolderGit2,
  KeyRound,
  Lock,
  ShieldCheck,
} from 'lucide-react';
import { AccountKeychainPanel } from './AccountKeychainPanel.tsx';
import { githubClient, type RepoSummary, type RepoTreeItem } from '../lib/githubClient.ts';
import type { SavedVaultDbProfile } from '../lib/keychainVault.ts';
import { parseLegacyEnvText } from '../lib/legacyBankExtractor.ts';
import type { CachePhase, CacheStats, SetupStatusResponse } from '../shared/types.ts';

export type DirectUnlockRequest =
  | {
      sourceType: 'url';
      sourceUrl: string;
      masterKeyB64: string;
      keyring?: Record<string, string>;
    }
  | {
      sourceType: 'github';
      repoOwner: string;
      repoName: string;
      branch: string;
      manifestPath: string;
      encPath: string;
      masterKeyB64: string;
      keyring?: Record<string, string>;
    };

interface AccessGateProps {
  setupStatus: SetupStatusResponse | null;
  cacheStats: CacheStats;
  phase: CachePhase;
  downloadPercent: number;
  errorMessage: string | null;
  defaultSourceUrl: string;
  serverDatabases?: Array<{ id: string; githubUrl: string }>;
  onClaimInitialPassphrase: (passphrase: string, label: string) => Promise<{
    adminTokenOnce: string;
    note: string;
  }>;
  onUnlock: (userId: string, passphrase: string) => Promise<void>;
  onDirectMasterKeyUnlock: (req: DirectUnlockRequest) => Promise<void>;
}

export function AccessGate({
  setupStatus,
  cacheStats,
  phase,
  downloadPercent,
  errorMessage,
  defaultSourceUrl,
  serverDatabases = [],
  onClaimInitialPassphrase,
  onUnlock,
  onDirectMasterKeyUnlock,
}: AccessGateProps) {
  const [gateTab, setGateTab] = useState<'server' | 'masterkey'>('server');

  // Server 42h Session state (preserved unchanged)
  const [userId, setUserId] = useState('student-01');
  const [passphrase, setPassphrase] = useState('');
  const [setupPassphrase, setSetupPassphrase] = useState('');
  const [setupLabel, setSetupLabel] = useState('cohort-2026');
  const [claimedAdminToken, setClaimedAdminToken] = useState<string | null>(null);

  // Direct Master Key / External Link / Repo state
  const [directSourceType, setDirectSourceType] = useState<'url' | 'github'>('url');
  const [directUrl, setDirectUrl] = useState(defaultSourceUrl);
  const [directKeyB64, setDirectKeyB64] = useState('');
  const [directKeyringJson, setDirectKeyringJson] = useState('');
  const [envSnippet, setEnvSnippet] = useState('');
  const [showDirectKey, setShowDirectKey] = useState(false);

  // Connected GitHub Repo browser inside Direct Master Key tab
  const [repos, setRepos] = useState<RepoSummary[]>([]);
  const [selectedRepoFullName, setSelectedRepoFullName] = useState('');
  const [repoBranch, setRepoBranch] = useState('main');
  const [repoBranches, setRepoBranches] = useState<string[]>([]);
  const [repoFiles, setRepoFiles] = useState<RepoTreeItem[]>([]);
  const [manifestPath, setManifestPath] = useState('');
  const [encPath, setEncPath] = useState('');

  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    setDirectUrl((prev) => prev || defaultSourceUrl);
  }, [defaultSourceUrl]);

  // Wipe pasted key material if component unmounts
  useEffect(() => {
    return () => {
      setDirectKeyB64('');
      setDirectKeyringJson('');
      setEnvSnippet('');
    };
  }, []);

  useEffect(() => {
    if (gateTab !== 'masterkey' || directSourceType !== 'github') return;
    let active = true;
    githubClient
      .getAuthStatus()
      .then(async (status) => {
        if (!active || !status.connected) return;
        const list = await githubClient.listRepos();
        if (!active) return;
        setRepos(list);
        if (list.length > 0 && !selectedRepoFullName) {
          setSelectedRepoFullName(list[0].fullName);
          setRepoBranch(list[0].defaultBranch);
        }
      })
      .catch(() => {
        // Not signed into GitHub yet
      });
    return () => {
      active = false;
    };
  }, [gateTab, directSourceType, selectedRepoFullName]);

  useEffect(() => {
    if (gateTab !== 'masterkey' || directSourceType !== 'github' || !selectedRepoFullName) return;
    const [owner, repo] = selectedRepoFullName.split('/');
    if (!owner || !repo) return;
    let active = true;
    githubClient
      .getRepoTree(owner, repo, repoBranch)
      .then((overview) => {
        if (!active) return;
        setRepoBranches(overview.branches.length > 0 ? overview.branches : [overview.branch]);
        setRepoFiles(overview.files);
        const manifests = overview.files.filter((f) => f.path.toLowerCase().endsWith('manifest.json'));
        const encs = overview.files.filter((f) => f.path.toLowerCase().endsWith('.enc'));
        setManifestPath(manifests[0]?.path || '');
        setEncPath(encs[0]?.path || '');
      })
      .catch((err) => {
        if (active) setLocalError(err instanceof Error ? err.message : 'Unable to scan repository.');
      });
    return () => {
      active = false;
    };
  }, [gateTab, directSourceType, selectedRepoFullName, repoBranch]);

  const isBusyPhase =
    busy ||
    phase === 'checking' ||
    phase === 'downloading' ||
    phase === 'verifying' ||
    phase === 'decrypting';

  async function handleSetupSubmit(e: FormEvent) {
    e.preventDefault();
    setLocalError(null);
    setBusy(true);
    try {
      const res = await onClaimInitialPassphrase(setupPassphrase, setupLabel);
      setClaimedAdminToken(res.adminTokenOnce);
      setPassphrase(setupPassphrase);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Setup failed.');
    } finally {
      setBusy(false);
    }
  }

  async function handleUnlockSubmit(e: FormEvent) {
    e.preventDefault();
    setLocalError(null);
    setBusy(true);
    try {
      await onUnlock(userId, passphrase);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Unable to unlock question bank.');
    } finally {
      setBusy(false);
    }
  }

  function handleParseEnvSnippet() {
    setLocalError(null);
    const parsed = parseLegacyEnvText(envSnippet);
    if (parsed.masterKeyB64) setDirectKeyB64(parsed.masterKeyB64);
    if (Object.keys(parsed.keyring).length > 0) {
      setDirectKeyringJson(JSON.stringify(parsed.keyring, null, 2));
    }
    if (parsed.databases.length > 0) {
      setDirectUrl(parsed.databases[0].url);
      setDirectSourceType('url');
    }
  }

  async function handleDirectUnlockSubmit(e: FormEvent) {
    e.preventDefault();
    setLocalError(null);
    setBusy(true);
    try {
      let keyring: Record<string, string> | undefined;
      if (directKeyringJson.trim()) {
        keyring = JSON.parse(directKeyringJson) as Record<string, string>;
      }

      if (directSourceType === 'url') {
        await onDirectMasterKeyUnlock({
          sourceType: 'url',
          sourceUrl: directUrl,
          masterKeyB64: directKeyB64,
          keyring,
        });
      } else {
        const [owner, repo] = selectedRepoFullName.split('/');
        if (!owner || !repo || !manifestPath || !encPath) {
          throw new Error('Select a GitHub repository, manifest.json, and .enc file.');
        }
        await onDirectMasterKeyUnlock({
          sourceType: 'github',
          repoOwner: owner,
          repoName: repo,
          branch: repoBranch,
          manifestPath,
          encPath,
          masterKeyB64: directKeyB64,
          keyring,
        });
      }
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Direct master key decryption failed.');
    } finally {
      setBusy(false);
    }
  }

  async function handleUnlockFromSavedProfile(profile: SavedVaultDbProfile) {
    setLocalError(null);
    setBusy(true);
    try {
      if (profile.sourceType === 'github' && profile.repoOwner && profile.repoName) {
        await onDirectMasterKeyUnlock({
          sourceType: 'github',
          repoOwner: profile.repoOwner,
          repoName: profile.repoName,
          branch: profile.branch || 'main',
          manifestPath: profile.manifestPath || 'manifest.json',
          encPath: profile.encPath || 'bank.enc',
          masterKeyB64: profile.masterKeyB64,
          keyring: profile.keyring,
        });
      } else {
        await onDirectMasterKeyUnlock({
          sourceType: 'url',
          sourceUrl: profile.sourceUrl || defaultSourceUrl,
          masterKeyB64: profile.masterKeyB64,
          keyring: profile.keyring,
        });
      }
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Unable to unlock saved database.');
    } finally {
      setBusy(false);
    }
  }

  const combinedError = localError || errorMessage;
  const manifestChoices = repoFiles.filter((f) => f.path.toLowerCase().endsWith('manifest.json'));
  const encChoices = repoFiles.filter((f) => f.path.toLowerCase().endsWith('.enc'));

  let parsedKeyringForDraft: Record<string, string> | undefined;
  try {
    if (directKeyringJson.trim()) {
      parsedKeyringForDraft = JSON.parse(directKeyringJson) as Record<string, string>;
    }
  } catch {
    parsedKeyringForDraft = undefined;
  }

  const [selectedOwner, selectedName] = selectedRepoFullName.split('/');

  return (
    <div className="mx-auto max-w-3xl py-4 space-y-5">
      {/* Mode Switcher */}
      <div className="flex flex-wrap gap-1 rounded-xl border border-slate-200 bg-white p-1.5">
        <button
          type="button"
          onClick={() => {
            setGateTab('server');
            setLocalError(null);
          }}
          className={`flex-1 rounded-lg px-4 py-2 text-xs font-medium transition-colors ${
            gateTab === 'server'
              ? 'bg-slate-900 text-white'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          42-Hour Server Session (Passphrase)
        </button>
        <button
          type="button"
          onClick={() => {
            setGateTab('masterkey');
            setLocalError(null);
          }}
          className={`flex-1 rounded-lg px-4 py-2 text-xs font-medium transition-colors ${
            gateTab === 'masterkey'
              ? 'bg-slate-900 text-white'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          Master Key / Saved Account Keys (Any Link or Repo)
        </button>
      </div>

      {gateTab === 'server' ? (
        setupStatus?.requiresFirstRunSetup && !claimedAdminToken ? (
          <div className="rounded-xl border border-slate-200 bg-white p-8">
            <div className="flex items-center gap-3 text-slate-900">
              <KeyRound className="h-5 w-5 text-sky-600" aria-hidden="true" />
              <h1 className="text-xl font-semibold">First-Run Access Setup</h1>
            </div>
            <p className="mt-2 text-sm leading-relaxed text-slate-600">
              No <code className="text-xs text-slate-800">ACCESS_PASSPHRASE_HASHES</code> environment
              variable is configured yet. Create an initial access passphrase to test the encrypted
              pipeline in preview. Set server environment variables before production deployment.
            </p>

            <form onSubmit={handleSetupSubmit} className="mt-6 space-y-4">
              <div>
                <label htmlFor="setup-label" className="block text-sm font-medium text-slate-700">
                  Credential Label
                </label>
                <input
                  id="setup-label"
                  type="text"
                  value={setupLabel}
                  onChange={(e) => setSetupLabel(e.target.value)}
                  required
                  className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/15"
                />
              </div>

              <div>
                <label htmlFor="setup-pass" className="block text-sm font-medium text-slate-700">
                  Initial Access Passphrase (min 8 characters)
                </label>
                <input
                  id="setup-pass"
                  type="password"
                  value={setupPassphrase}
                  onChange={(e) => setSetupPassphrase(e.target.value)}
                  minLength={8}
                  required
                  placeholder="Choose an access passphrase"
                  className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/15"
                />
              </div>

              {combinedError && (
                <div
                  role="alert"
                  className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800"
                >
                  {combinedError}
                </div>
              )}

              <button
                type="submit"
                disabled={busy}
                className="inline-flex items-center justify-center gap-2 rounded-lg bg-slate-900 px-5 py-2.5 text-sm font-medium text-white transition-colors hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60 whitespace-nowrap"
              >
                {busy ? 'Saving Credential...' : 'Save Initial Passphrase'}
              </button>
            </form>
          </div>
        ) : (
          <div className="rounded-xl border border-slate-200 bg-white p-8">
            {claimedAdminToken && (
              <div className="mb-6 rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">
                <div className="flex items-center gap-2 font-medium">
                  <CheckCircle2 className="h-4 w-4 text-emerald-700" aria-hidden="true" />
                  <span>Initial passphrase saved on server (hashed with scrypt)</span>
                </div>
                <p className="mt-1.5 text-xs text-emerald-800">
                  One-time preview admin revocation token (copy if you want to test revocation):{' '}
                  <code className="font-mono font-semibold select-all">{claimedAdminToken}</code>
                </p>
              </div>
            )}

            <div className="flex items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <Lock className="h-5 w-5 text-slate-900" aria-hidden="true" />
                <h1 className="text-xl font-semibold text-slate-900">
                  Authorize 42-Hour Question Bank Access
                </h1>
              </div>
            </div>

            <p className="mt-2 text-sm leading-relaxed text-slate-600">
              Authenticate to receive an individual 42-hour session and an ephemeral ECDH-wrapped
              decryption key held strictly in browser memory.
            </p>

            <div className="mt-5 flex flex-wrap items-center gap-x-3 gap-y-1 border-y border-slate-100 py-3 text-xs text-slate-600">
              <span className="inline-flex items-center gap-1.5 font-medium text-slate-800">
                <ShieldCheck className="h-4 w-4 text-sky-600" aria-hidden="true" />
                {cacheStats.hasCachedBank
                  ? 'Encrypted bank verified in IndexedDB'
                  : 'Encrypted bank will download directly from source'}
              </span>
              {cacheStats.cachedVersion && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">
                    Version {cacheStats.cachedVersion}
                  </span>
                </>
              )}
              {cacheStats.hasCachedBank && !cacheStats.updateAvailable && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-emerald-700 font-medium">Zero re-download required</span>
                </>
              )}
            </div>

            <form onSubmit={handleUnlockSubmit} className="mt-6 space-y-4">
              <div>
                <label htmlFor="user-id" className="block text-sm font-medium text-slate-700">
                  User Identifier
                </label>
                <input
                  id="user-id"
                  type="text"
                  value={userId}
                  onChange={(e) => setUserId(e.target.value)}
                  required
                  placeholder="e.g. candidate-1042 or email"
                  className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/15"
                />
              </div>

              <div>
                <label htmlFor="access-passphrase" className="block text-sm font-medium text-slate-700">
                  Access Passphrase
                </label>
                <input
                  id="access-passphrase"
                  type="password"
                  value={passphrase}
                  onChange={(e) => setPassphrase(e.target.value)}
                  required
                  placeholder="Enter your authorized passphrase"
                  className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-sky-600 focus:outline-none focus:ring-2 focus:ring-sky-600/15"
                />
              </div>

              {isBusyPhase && (
                <div className="rounded-lg border border-sky-200 bg-sky-50 px-3.5 py-2.5 text-sm text-sky-900">
                  <div className="flex items-center justify-between font-medium">
                    <span>
                      {phase === 'checking' && 'Checking remote manifest...'}
                      {phase === 'downloading' && 'Streaming encrypted bank directly from source...'}
                      {phase === 'verifying' && 'Verifying SHA-256 and committing atomic cache...'}
                      {phase === 'decrypting' && 'Unwrapping ECDH key and decrypting in Web Worker...'}
                      {phase !== 'checking' &&
                        phase !== 'downloading' &&
                        phase !== 'verifying' &&
                        phase !== 'decrypting' &&
                        'Requesting 42-hour session...'}
                    </span>
                    {phase === 'downloading' && (
                      <span className="font-mono tabular-nums">{downloadPercent}%</span>
                    )}
                  </div>
                </div>
              )}

              {combinedError && (
                <div
                  role="alert"
                  className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800"
                >
                  {combinedError}
                </div>
              )}

              <button
                type="submit"
                disabled={isBusyPhase}
                className="inline-flex items-center justify-center gap-2 rounded-lg bg-slate-900 px-5 py-2.5 text-sm font-medium text-white transition-colors hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60 whitespace-nowrap"
              >
                {isBusyPhase ? 'Authorizing...' : 'Unlock Question Bank'}
              </button>
            </form>
          </div>
        )
      ) : (
        <div className="space-y-5">
          <div className="rounded-xl border border-slate-200 bg-white p-7 space-y-5">
            <div>
              <div className="flex items-center gap-2.5">
                <KeyRound className="h-5 w-5 text-sky-600" aria-hidden="true" />
                <h1 className="text-xl font-semibold text-slate-900">
                  Unlock Any Link or GitHub Repo with Master Key
                </h1>
              </div>
              <p className="mt-1.5 text-sm leading-relaxed text-slate-600">
                Enter your <code className="font-mono text-xs">BANK_MASTER_KEY_B64</code> directly
                to decrypt, browse, edit, and re-encrypt any external link or private GitHub
                repository inside Question Bank.
              </p>
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setDirectSourceType('url')}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium ${
                  directSourceType === 'url'
                    ? 'border-slate-900 bg-slate-900 text-white'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <Database className="h-3.5 w-3.5" aria-hidden="true" />
                Any HTTPS Link / GitHub Raw / CDN
              </button>
              <button
                type="button"
                onClick={() => setDirectSourceType('github')}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium ${
                  directSourceType === 'github'
                    ? 'border-slate-900 bg-slate-900 text-white'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <FolderGit2 className="h-3.5 w-3.5" aria-hidden="true" />
                Connected GitHub Repo (Public or Private)
              </button>
            </div>

            <form onSubmit={handleDirectUnlockSubmit} className="space-y-4">
              {directSourceType === 'url' ? (
                <div className="space-y-2">
                  <label htmlFor="direct-url" className="block text-xs font-medium text-slate-700">
                    Encrypted Database Base URL (folder containing manifest.json & bank.enc)
                  </label>
                  <input
                    id="direct-url"
                    type="text"
                    required
                    value={directUrl}
                    onChange={(e) => setDirectUrl(e.target.value)}
                    placeholder="https://raw.githubusercontent.com/org/repo/main/dist-bank"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 font-mono text-xs text-slate-900 focus:border-sky-600 focus:outline-none"
                  />
                  {serverDatabases.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      <span className="text-[11px] text-slate-500">Presets:</span>
                      {serverDatabases.map((db) => (
                        <button
                          key={db.id}
                          type="button"
                          onClick={() => setDirectUrl(db.githubUrl)}
                          className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-[11px] text-slate-700 hover:bg-slate-100"
                        >
                          {db.id}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ) : repos.length === 0 ? (
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
                  Sign in with GitHub below in the Account Keychain panel to browse and unlock your
                  private or public GitHub repositories here.
                </div>
              ) : (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label htmlFor="direct-repo" className="block text-xs font-medium text-slate-700">
                      GitHub Repository
                    </label>
                    <select
                      id="direct-repo"
                      value={selectedRepoFullName}
                      onChange={(e) => {
                        setSelectedRepoFullName(e.target.value);
                        const found = repos.find((r) => r.fullName === e.target.value);
                        if (found) setRepoBranch(found.defaultBranch);
                      }}
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs"
                    >
                      {repos.map((r) => (
                        <option key={r.id} value={r.fullName}>
                          {r.fullName} {r.private ? '(private)' : '(public)'}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="direct-branch" className="block text-xs font-medium text-slate-700">
                      Branch
                    </label>
                    <select
                      id="direct-branch"
                      value={repoBranch}
                      onChange={(e) => setRepoBranch(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs"
                    >
                      {(repoBranches.length > 0 ? repoBranches : [repoBranch]).map((b) => (
                        <option key={b} value={b}>
                          {b}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="direct-manifest" className="block text-xs font-medium text-slate-700">
                      manifest.json Path
                    </label>
                    <select
                      id="direct-manifest"
                      value={manifestPath}
                      onChange={(e) => setManifestPath(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs"
                    >
                      <option value="">-- Select manifest.json --</option>
                      {manifestChoices.map((f) => (
                        <option key={f.path} value={f.path}>
                          {f.path}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="direct-enc" className="block text-xs font-medium text-slate-700">
                      Encrypted File (.enc)
                    </label>
                    <select
                      id="direct-enc"
                      value={encPath}
                      onChange={(e) => setEncPath(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs"
                    >
                      <option value="">-- Select .enc file --</option>
                      {encChoices.map((f) => (
                        <option key={f.path} value={f.path}>
                          {f.path}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}

              <div>
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="direct-master-key" className="block text-xs font-medium text-slate-700">
                    BANK_MASTER_KEY_B64 (256-bit Base64)
                  </label>
                </div>
                <div className="relative mt-1">
                  <input
                    id="direct-master-key"
                    type={showDirectKey ? 'text' : 'password'}
                    value={directKeyB64}
                    onChange={(e) => setDirectKeyB64(e.target.value)}
                    placeholder="Paste your 256-bit base64 master key"
                    className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-3.5 pr-9 font-mono text-xs text-slate-900 focus:border-sky-600 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowDirectKey((v) => !v)}
                    aria-label={showDirectKey ? 'Hide master key' : 'Show master key'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-800"
                  >
                    {showDirectKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  </button>
                </div>
              </div>

              <details className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs">
                <summary className="cursor-pointer font-medium text-slate-700">
                  Optional: Paste Old <code className="font-mono">.env</code> or{' '}
                  <code className="font-mono">BANK_KEYRING_JSON</code>
                </summary>
                <div className="mt-3 space-y-2.5">
                  <div>
                    <textarea
                      value={envSnippet}
                      onChange={(e) => setEnvSnippet(e.target.value)}
                      rows={3}
                      placeholder="GITHUB_BANK_URL=...\nBANK_MASTER_KEY_B64=..."
                      className="w-full rounded-md border border-slate-300 bg-white p-2 font-mono text-xs"
                    />
                    <button
                      type="button"
                      onClick={handleParseEnvSnippet}
                      disabled={!envSnippet.trim()}
                      className="mt-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                    >
                      Auto-Fill URL & Key from .env
                    </button>
                  </div>
                  <div>
                    <label htmlFor="direct-keyring" className="block text-[11px] font-medium text-slate-700">
                      BANK_KEYRING_JSON
                    </label>
                    <input
                      id="direct-keyring"
                      type="text"
                      value={directKeyringJson}
                      onChange={(e) => setDirectKeyringJson(e.target.value)}
                      placeholder='{"2026.12.15":"<b64>"}'
                      className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs"
                    />
                  </div>
                </div>
              </details>

              {combinedError && (
                <div
                  role="alert"
                  className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800"
                >
                  {combinedError}
                </div>
              )}

              <button
                type="submit"
                disabled={isBusyPhase}
                className="inline-flex items-center justify-center gap-2 rounded-lg bg-slate-900 px-5 py-2.5 text-sm font-medium text-white transition-colors hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60 whitespace-nowrap"
              >
                {isBusyPhase ? 'Decrypting...' : 'Decrypt & Open in Question Bank'}
              </button>
            </form>
          </div>

          <AccountKeychainPanel
            onSelectProfileToUnlock={handleUnlockFromSavedProfile}
            draftToSave={
              directKeyB64.trim()
                ? directSourceType === 'github' && selectedOwner && selectedName
                  ? {
                      sourceType: 'github',
                      repoOwner: selectedOwner,
                      repoName: selectedName,
                      branch: repoBranch,
                      manifestPath,
                      encPath,
                      masterKeyB64: directKeyB64,
                      keyring: parsedKeyringForDraft,
                    }
                  : {
                      sourceType: 'url',
                      sourceUrl: directUrl,
                      masterKeyB64: directKeyB64,
                      keyring: parsedKeyringForDraft,
                    }
                : null
            }
          />
        </div>
      )}
    </div>
  );
}
