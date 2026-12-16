import { useEffect, useState, type FormEvent } from 'react';
import { CheckCircle2, Download, Eye, EyeOff, FolderGit2, Lock, ShieldCheck, X } from 'lucide-react';
import { githubClient, type RepoSummary } from '../lib/githubClient.ts';
import {
  encryptBankClientSide,
  generateRandomMasterKeyB64,
  verifyEncryptedBankRoundTrip,
  type EncryptedBankBundle,
  type RoundTripVerifyResult,
} from '../lib/legacyBankExtractor.ts';
import type { BankCompression } from '../shared/types.ts';

interface SaveEncryptedBankModalProps {
  initialVersion?: string;
  initialMasterKeyB64?: string | null;
  initialGithubTarget?: {
    owner: string;
    repo: string;
    branch: string;
    folder: string;
  } | null;
  onExportPayload: () => Promise<{ rawPayload: unknown }>;
  onSaved?: (notice: string) => void;
  onClose: () => void;
}

function downloadText(filename: string, content: string) {
  const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function downloadBinary(filename: string, bytes: Uint8Array) {
  const copy = new Uint8Array(bytes);
  const blob = new Blob([copy.buffer], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function SaveEncryptedBankModal({
  initialVersion,
  initialMasterKeyB64,
  initialGithubTarget = null,
  onExportPayload,
  onSaved,
  onClose,
}: SaveEncryptedBankModalProps) {
  const [bankVersion, setBankVersion] = useState(
    initialVersion ? `${initialVersion.replace(/-rev.*$/, '')}-rev1` : new Date().toISOString().slice(0, 10),
  );
  const [compression, setCompression] = useState<BankCompression>('gzip');
  const [masterKeyB64, setMasterKeyB64] = useState(initialMasterKeyB64 || '');
  const [showKey, setShowKey] = useState(false);

  const [bundle, setBundle] = useState<EncryptedBankBundle | null>(null);
  const [roundTripVerify, setRoundTripVerify] = useState<RoundTripVerifyResult | null>(null);
  const [repos, setRepos] = useState<RepoSummary[]>([]);
  const [githubConnected, setGithubConnected] = useState(false);
  const [targetRepoFullName, setTargetRepoFullName] = useState(
    initialGithubTarget ? `${initialGithubTarget.owner}/${initialGithubTarget.repo}` : '',
  );
  const [targetBranch, setTargetBranch] = useState(initialGithubTarget?.branch || 'main');
  const [targetFolder, setTargetFolder] = useState(initialGithubTarget?.folder || 'dist-bank');
  const [commitMessage, setCommitMessage] = useState(`bank: update encrypted bank ${bankVersion}`);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => {
    githubClient
      .getAuthStatus()
      .then(async (s) => {
        setGithubConnected(s.connected);
        if (s.connected) {
          const list = await githubClient.listRepos();
          setRepos(list);
          if (!targetRepoFullName && list.length > 0) {
            setTargetRepoFullName(list[0].fullName);
            setTargetBranch(list[0].defaultBranch);
          }
        }
      })
      .catch(() => {
        setGithubConnected(false);
      });
  }, []);

  useEffect(() => {
    return () => {
      setMasterKeyB64('');
    };
  }, []);

  async function handleEncrypt(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setStatus(null);
    setRoundTripVerify(null);
    setBusy(true);
    try {
      const { rawPayload } = await onExportPayload();
      const jsonText = JSON.stringify(rawPayload);
      const encrypted = await encryptBankClientSide({
        plaintextJsonText: jsonText,
        masterKeyB64,
        bankVersion,
        compression,
      });
      const verified = await verifyEncryptedBankRoundTrip({
        bundle: encrypted,
        masterKeyB64,
        expectedPlaintextText: jsonText,
      });
      setBundle(encrypted);
      setRoundTripVerify(verified);
      setStatus(
        `Encrypted ${encrypted.manifest.questionCount} questions (${encrypted.manifest.ciphertextBytes} bytes) and passed round-trip decrypt check.`,
      );
    } catch (err) {
      setBundle(null);
      setRoundTripVerify(null);
      setError(err instanceof Error ? err.message : 'Encryption / decrypt check failed.');
    } finally {
      setBusy(false);
    }
  }

  async function handleCommitToGitHub() {
    if (!bundle || !roundTripVerify) {
      setError('Run Re-Encrypt & Test Decrypt verification before pushing to GitHub.');
      return;
    }
    if (bundle.ciphertextBase64.length > 2_800_000) {
      setError(
        'Encrypted bank exceeds the ~2.8 MB serverless commit limit. Download bank.enc & manifest.json and push directly with Git.',
      );
      return;
    }
    const [owner, repo] = targetRepoFullName.split('/');
    if (!owner || !repo) {
      setError('Select a target GitHub repository.');
      return;
    }

    setBusy(true);
    setError(null);
    try {
      const folder = targetFolder.trim().replace(/^\/+|\/+$/g, '');
      const prefix = folder ? `${folder}/` : '';
      const res = await githubClient.commitChanges({
        owner,
        repo,
        branch: targetBranch,
        message: commitMessage.trim() || `bank: update ${bundle.manifest.bankVersion}`,
        changes: [
          {
            path: `${prefix}manifest.json`,
            action: 'upsert',
            content: bundle.manifestJsonText,
            encoding: 'utf8',
          },
          {
            path: `${prefix}${bundle.manifest.encryptedFileName || 'bank.enc'}`,
            action: 'upsert',
            content: bundle.ciphertextBase64,
            encoding: 'base64',
          },
        ],
      });
      onSaved?.(`Committed updated ${prefix}bank.enc & manifest.json to ${owner}/${repo} (${res.commitSha.slice(0, 7)}).`);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'GitHub commit failed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="save-enc-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
    >
      <div className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
        <div className="flex items-center justify-between gap-4 border-b border-slate-100 pb-3">
          <div className="flex items-center gap-2">
            <Lock className="h-4 w-4 text-sky-600" aria-hidden="true" />
            <h2 id="save-enc-title" className="text-base font-semibold text-slate-900">
              Re-Encrypt & Save Question Bank (`bank.enc`)
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="rounded-md p-1 text-slate-500 hover:bg-slate-100"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleEncrypt} className="mt-4 space-y-3.5 text-xs">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="se-version" className="block font-medium text-slate-700">
                New Bank Version
              </label>
              <input
                id="se-version"
                type="text"
                required
                value={bankVersion}
                onChange={(e) => setBankVersion(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono"
              />
            </div>
            <div>
              <label htmlFor="se-comp" className="block font-medium text-slate-700">
                Compression
              </label>
              <select
                id="se-comp"
                value={compression}
                onChange={(e) => setCompression(e.target.value as BankCompression)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2"
              >
                <option value="gzip">gzip (Recommended)</option>
                <option value="none">none</option>
              </select>
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="se-key" className="block font-medium text-slate-700">
                BANK_MASTER_KEY_B64 (256-bit Base64)
              </label>
              <button
                type="button"
                onClick={() => setMasterKeyB64(generateRandomMasterKeyB64())}
                className="font-medium text-sky-700 hover:underline"
              >
                Generate New Key
              </button>
            </div>
            <div className="relative mt-1">
              <input
                id="se-key"
                type={showKey ? 'text' : 'password'}
                required
                value={masterKeyB64}
                onChange={(e) => setMasterKeyB64(e.target.value)}
                placeholder="Enter your 32-byte base64 master key"
                className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-3 pr-9 font-mono text-xs"
              />
              <button
                type="button"
                onClick={() => setShowKey((v) => !v)}
                aria-label={showKey ? 'Hide key' : 'Show key'}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500"
              >
                {showKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={busy}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 font-medium text-white hover:bg-slate-800 disabled:opacity-60"
          >
            <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
            {busy ? 'Encrypting & Verifying Decrypt...' : 'Encrypt & Verify Decrypt (AES-256-GCM)'}
          </button>
        </form>

        {status && (
          <div className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-900">
            {status}
          </div>
        )}
        {error && (
          <div role="alert" className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
            {error}
          </div>
        )}

        {bundle && roundTripVerify && (
          <div className="mt-4 space-y-4 border-t border-slate-100 pt-4 text-xs">
            <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 p-3 space-y-1">
              <div className="flex items-center gap-1.5 font-semibold text-emerald-900">
                <ShieldCheck className="h-4 w-4 text-emerald-600" aria-hidden="true" />
                Pre-Push Decrypt Verification Passed
              </div>
              <div className="font-mono text-[11px] text-emerald-800">
                AES-256-GCM decrypt + SHA-256 ({roundTripVerify.plaintextSha256.slice(0, 14)}…) + AAD verified
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() =>
                  downloadBinary(bundle.manifest.encryptedFileName || 'bank.enc', bundle.ciphertextBytes)
                }
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 font-medium text-slate-800 hover:bg-slate-50"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                Download bank.enc
              </button>
              <button
                type="button"
                onClick={() => downloadText('manifest.json', bundle.manifestJsonText)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 font-medium text-slate-800 hover:bg-slate-50"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                Download manifest.json
              </button>
            </div>

            {githubConnected && repos.length > 0 && (
              <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-3.5">
                <div className="flex items-center gap-1.5 font-semibold text-slate-900">
                  <FolderGit2 className="h-3.5 w-3.5 text-sky-600" aria-hidden="true" />
                  Commit Encrypted Update Directly to GitHub
                </div>
                <div className="grid gap-2.5 sm:grid-cols-3">
                  <select
                    value={targetRepoFullName}
                    onChange={(e) => {
                      setTargetRepoFullName(e.target.value);
                      const found = repos.find((r) => r.fullName === e.target.value);
                      if (found) setTargetBranch(found.defaultBranch);
                    }}
                    className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs sm:col-span-2"
                  >
                    {repos.map((r) => (
                      <option key={r.id} value={r.fullName}>
                        {r.fullName}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    value={targetFolder}
                    onChange={(e) => setTargetFolder(e.target.value)}
                    placeholder="dist-bank"
                    aria-label="Target folder"
                    className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs"
                  />
                </div>
                <div className="grid gap-2.5 sm:grid-cols-3">
                  <input
                    type="text"
                    value={targetBranch}
                    onChange={(e) => setTargetBranch(e.target.value)}
                    placeholder="main"
                    aria-label="Target branch"
                    className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs"
                  />
                  <input
                    type="text"
                    value={commitMessage}
                    onChange={(e) => setCommitMessage(e.target.value)}
                    placeholder="Commit message"
                    aria-label="Commit message"
                    className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs sm:col-span-2"
                  />
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleCommitToGitHub}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-2 font-medium text-white hover:bg-sky-700 disabled:opacity-60"
                >
                  <FolderGit2 className="h-3.5 w-3.5" aria-hidden="true" />
                  Commit bank.enc + manifest.json to GitHub
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
