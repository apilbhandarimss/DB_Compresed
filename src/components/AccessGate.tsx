import { useState, type FormEvent } from 'react';
import { CheckCircle2, KeyRound, Lock, ShieldCheck } from 'lucide-react';
import type { CachePhase, CacheStats, SetupStatusResponse } from '../shared/types.ts';

interface AccessGateProps {
  setupStatus: SetupStatusResponse | null;
  cacheStats: CacheStats;
  phase: CachePhase;
  downloadPercent: number;
  errorMessage: string | null;
  onClaimInitialPassphrase: (passphrase: string, label: string) => Promise<{
    adminTokenOnce: string;
    note: string;
  }>;
  onUnlock: (userId: string, passphrase: string) => Promise<void>;
}

export function AccessGate({
  setupStatus,
  cacheStats,
  phase,
  downloadPercent,
  errorMessage,
  onClaimInitialPassphrase,
  onUnlock,
}: AccessGateProps) {
  const [userId, setUserId] = useState('student-01');
  const [passphrase, setPassphrase] = useState('');
  const [setupPassphrase, setSetupPassphrase] = useState('');
  const [setupLabel, setSetupLabel] = useState('cohort-2026');
  const [claimedAdminToken, setClaimedAdminToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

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

  const combinedError = localError || errorMessage;

  return (
    <div className="mx-auto max-w-2xl py-6">
      {setupStatus?.requiresFirstRunSetup && !claimedAdminToken ? (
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
      )}
    </div>
  );
}
