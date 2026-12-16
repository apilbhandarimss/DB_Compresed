import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  CheckCircle2,
  Download,
  Eye,
  EyeOff,
  FolderGit2,
  GitCommitHorizontal,
  KeyRound,
  Lock,
  Plus,
  ShieldCheck,
  Table2,
  Trash2,
  Unlock,
} from 'lucide-react';
import { githubClient, type RepoChangeInput, type RepoTreeItem } from '../lib/githubClient.ts';
import {
  base64ToUint8Array,
  decryptLegacyEncryptedBank,
  encryptBankClientSide,
  parseLegacyEnvText,
  verifyEncryptedBankRoundTrip,
  type EncryptedBankBundle,
  type RoundTripVerifyResult,
} from '../lib/legacyBankExtractor.ts';
import type { BankCompression, BankManifest } from '../shared/types.ts';

interface EncryptedEncEditorProps {
  encPath: string;
  mode: 'github' | 'sandbox';
  selectedRepo: { owner: string; repo: string } | null;
  activeBranch: string;
  repoFiles: RepoTreeItem[];
  fileContents: Record<string, string>;
  stagedChanges: Record<string, RepoChangeInput>;
  onStageVerifiedFiles: (changes: RepoChangeInput[], notice: string) => void;
  onCommittedToGithub: (notice: string) => Promise<void>;
}

function getParentFolder(filePath: string): string {
  const idx = filePath.lastIndexOf('/');
  return idx === -1 ? '' : filePath.slice(0, idx);
}

function getFileName(filePath: string): string {
  const idx = filePath.lastIndexOf('/');
  return idx === -1 ? filePath : filePath.slice(idx + 1);
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function downloadBlob(filename: string, data: Uint8Array | string, mime: string) {
  const blob =
    typeof data === 'string'
      ? new Blob([data], { type: mime })
      : new Blob([new Uint8Array(data).buffer], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

interface EditableArrayHandle {
  rows: Array<Record<string, unknown>>;
  columns: string[];
  rebuild: (nextRows: Array<Record<string, unknown>>) => string;
}

function tryExtractEditableArray(text: string): EditableArrayHandle | null {
  try {
    const parsed = JSON.parse(text) as unknown;
    let rows: Array<Record<string, unknown>> | null = null;
    let rebuild: ((nextRows: Array<Record<string, unknown>>) => string) | null = null;

    if (
      Array.isArray(parsed) &&
      parsed.every((item) => item && typeof item === 'object' && !Array.isArray(item))
    ) {
      rows = parsed as Array<Record<string, unknown>>;
      rebuild = (nextRows) => `${JSON.stringify(nextRows, null, 2)}\n`;
    } else if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const obj = parsed as Record<string, unknown>;
      const wrapperKey = ['questions', 'records', 'rows', 'items', 'data'].find(
        (k) =>
          Array.isArray(obj[k]) &&
          (obj[k] as unknown[]).every((item) => item && typeof item === 'object' && !Array.isArray(item)),
      );
      if (wrapperKey) {
        rows = obj[wrapperKey] as Array<Record<string, unknown>>;
        rebuild = (nextRows) => `${JSON.stringify({ ...obj, [wrapperKey]: nextRows }, null, 2)}\n`;
      }
    }

    if (!rows || !rebuild) return null;
    const colSet = new Set<string>();
    for (const r of rows.slice(0, 200)) {
      for (const k of Object.keys(r)) colSet.add(k);
    }
    return {
      rows,
      columns: Array.from(colSet),
      rebuild,
    };
  } catch {
    return null;
  }
}

export function EncryptedEncEditor({
  encPath,
  mode,
  selectedRepo,
  activeBranch,
  repoFiles,
  fileContents,
  stagedChanges,
  onStageVerifiedFiles,
  onCommittedToGithub,
}: EncryptedEncEditorProps) {
  const folder = getParentFolder(encPath);
  const defaultManifestPath = folder ? `${folder}/manifest.json` : 'manifest.json';

  const manifestCandidates = useMemo(
    () => repoFiles.filter((f) => f.path.toLowerCase().endsWith('.json')).map((f) => f.path),
    [repoFiles],
  );

  const [manifestPath, setManifestPath] = useState(
    manifestCandidates.includes(defaultManifestPath)
      ? defaultManifestPath
      : manifestCandidates.find((p) => p.endsWith('manifest.json')) || defaultManifestPath,
  );
  const [masterKeyB64, setMasterKeyB64] = useState('');
  const [keyringJson, setKeyringJson] = useState('');
  const [envSnippet, setEnvSnippet] = useState('');
  const [showKey, setShowKey] = useState(false);

  // Decrypted editing session
  const [decryptedManifest, setDecryptedManifest] = useState<BankManifest | null>(null);
  const [originalPlaintext, setOriginalPlaintext] = useState<string>('');
  const [editedText, setEditedText] = useState<string>('');
  const [editorTab, setEditorTab] = useState<'table' | 'raw'>('raw');
  const [tableSearch, setTableSearch] = useState('');

  // Re-encryption + mandatory round-trip decrypt check
  const [nextVersion, setNextVersion] = useState('');
  const [compression, setCompression] = useState<BankCompression>('gzip');
  const [reencryptKeyB64, setReencryptKeyB64] = useState('');
  const [reencryptedBundle, setReencryptedBundle] = useState<EncryptedBankBundle | null>(null);
  const [roundTripVerify, setRoundTripVerify] = useState<RoundTripVerifyResult | null>(null);
  const [commitMessage, setCommitMessage] = useState(`vault: update & verify ${encPath}`);

  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    setManifestPath(
      manifestCandidates.includes(defaultManifestPath)
        ? defaultManifestPath
        : manifestCandidates.find((p) => p.endsWith('manifest.json')) || defaultManifestPath,
    );
    setDecryptedManifest(null);
    setOriginalPlaintext('');
    setEditedText('');
    setReencryptedBundle(null);
    setRoundTripVerify(null);
    setStatusMsg(null);
    setErrorMsg(null);
    setCommitMessage(`vault: update & verify ${encPath}`);
  }, [encPath]);

  useEffect(() => {
    return () => {
      setMasterKeyB64('');
      setReencryptKeyB64('');
      setKeyringJson('');
      setEnvSnippet('');
    };
  }, []);

  // Any edit invalidates previous re-encrypted bundle & verification so stale ciphertext can never be pushed
  function applyEditedText(next: string) {
    setEditedText(next);
    setReencryptedBundle(null);
    setRoundTripVerify(null);
  }

  function handleApplyEnvSnippet(text: string) {
    setEnvSnippet(text);
    const parsed = parseLegacyEnvText(text);
    if (parsed.masterKeyB64) setMasterKeyB64(parsed.masterKeyB64);
    if (Object.keys(parsed.keyring).length > 0) {
      setKeyringJson(JSON.stringify(parsed.keyring));
    }
  }

  async function handleDecryptFile(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      let cipherBytes: Uint8Array;
      let manifestText: string;

      // Prefer staged content if user already staged an update in this session
      const stagedEnc = stagedChanges[encPath];
      const stagedManifest = stagedChanges[manifestPath];

      if (stagedEnc?.content) {
        cipherBytes =
          stagedEnc.encoding === 'base64'
            ? base64ToUint8Array(stagedEnc.content)
            : new TextEncoder().encode(stagedEnc.content);
      } else if (mode === 'github' && selectedRepo) {
        const encFile = await githubClient.readFile(
          selectedRepo.owner,
          selectedRepo.repo,
          activeBranch,
          encPath,
          'base64',
        );
        cipherBytes = base64ToUint8Array(encFile.content);
      } else if (fileContents[encPath]) {
        cipherBytes = base64ToUint8Array(fileContents[encPath]);
      } else {
        throw new Error(`Could not load ${encPath}.`);
      }

      if (stagedManifest?.content) {
        manifestText = stagedManifest.content;
      } else if (fileContents[manifestPath]) {
        manifestText = fileContents[manifestPath];
      } else if (mode === 'github' && selectedRepo) {
        const mf = await githubClient.readFile(
          selectedRepo.owner,
          selectedRepo.repo,
          activeBranch,
          manifestPath,
          'utf8',
        );
        manifestText = mf.content;
      } else {
        throw new Error(`Could not load paired manifest file (${manifestPath}).`);
      }

      const manifest = JSON.parse(manifestText) as BankManifest;
      const keyring = keyringJson.trim()
        ? (JSON.parse(keyringJson) as Record<string, string>)
        : {};

      const decrypted = await decryptLegacyEncryptedBank({
        manifest,
        ciphertextBuffer: cipherBytes,
        masterKeyB64,
        keyring,
        allowAnyPayload: true,
      });

      let formatted = decrypted.plaintextJsonText;
      if (typeof decrypted.rawPayload === 'object' && decrypted.rawPayload !== null) {
        formatted = `${JSON.stringify(decrypted.rawPayload, null, 2)}\n`;
      }

      const usedKey = keyring[manifest.bankVersion] || keyring.default || masterKeyB64.trim();
      setDecryptedManifest(manifest);
      setOriginalPlaintext(formatted);
      setEditedText(formatted);
      setCompression(manifest.compression);
      setNextVersion(`${manifest.bankVersion.replace(/-rev\d+$/, '')}-rev1`);
      setReencryptKeyB64(usedKey);
      setReencryptedBundle(null);
      setRoundTripVerify(null);
      setEditorTab(tryExtractEditableArray(formatted) ? 'table' : 'raw');
      setStatusMsg(
        `Decrypted ${encPath} (${formatBytes(decrypted.manifest.plaintextBytes)} plaintext, version ${manifest.bankVersion}).`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to decrypt .enc file.');
    } finally {
      setBusy(false);
    }
  }

  async function buildAndVerifyEncrypted(): Promise<{
    bundle: EncryptedBankBundle;
    verify: RoundTripVerifyResult;
  }> {
    const keyToUse = reencryptKeyB64.trim() || masterKeyB64.trim();
    if (!keyToUse) {
      throw new Error('Provide the 256-bit base64 key to re-encrypt and verify.');
    }

    const bundle = await encryptBankClientSide({
      plaintextJsonText: editedText,
      masterKeyB64: keyToUse,
      bankVersion: nextVersion.trim() || new Date().toISOString().slice(0, 10),
      compression,
      encryptedFileName: getFileName(encPath),
      allowAnyPayload: true,
    });

    // Mandatory immediate decrypt verification before allowing staging or push
    const verify = await verifyEncryptedBankRoundTrip({
      bundle,
      masterKeyB64: keyToUse,
      expectedPlaintextText: editedText,
      allowAnyPayload: true,
    });

    setReencryptedBundle(bundle);
    setRoundTripVerify(verify);
    return { bundle, verify };
  }

  async function handleReencryptAndVerify() {
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const { bundle, verify } = await buildAndVerifyEncrypted();
      setStatusMsg(
        `Re-encrypted (${formatBytes(verify.ciphertextBytes)}) and verified decrypt round-trip (SHA-256 ${verify.plaintextSha256.slice(0, 12)}...). Ready to push.`,
      );
      setCommitMessage(`vault: update ${encPath} (${bundle.manifest.bankVersion})`);
    } catch (err) {
      setReencryptedBundle(null);
      setRoundTripVerify(null);
      setErrorMsg(err instanceof Error ? err.message : 'Re-encrypt / decrypt verification failed.');
    } finally {
      setBusy(false);
    }
  }

  function handleStageVerified() {
    if (!reencryptedBundle || !roundTripVerify) return;
    onStageVerifiedFiles(
      [
        {
          path: encPath,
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
      `Verified decrypt & staged ${encPath} + ${manifestPath} for Git commit.`,
    );
  }

  async function handleVerifyAndPushDirect() {
    if (mode !== 'github' || !selectedRepo) return;
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const { bundle, verify } =
        reencryptedBundle && roundTripVerify
          ? { bundle: reencryptedBundle, verify: roundTripVerify }
          : await buildAndVerifyEncrypted();

      if (bundle.ciphertextBase64.length > 2_800_000) {
        throw new Error(
          'Encrypted .enc exceeds the ~2.8 MB serverless commit limit. Download both files below and push via Git CLI.',
        );
      }

      const res = await githubClient.commitChanges({
        owner: selectedRepo.owner,
        repo: selectedRepo.repo,
        branch: activeBranch,
        message: commitMessage.trim() || `vault: update ${encPath} (${bundle.manifest.bankVersion})`,
        changes: [
          {
            path: encPath,
            action: 'upsert',
            content: bundle.ciphertextBase64,
            encoding: 'base64',
          },
          {
            path: manifestPath,
            action: 'upsert',
            content: bundle.manifestJsonText,
            encoding: 'utf8',
          },
        ],
      });

      setOriginalPlaintext(editedText);
      setDecryptedManifest(bundle.manifest);
      setStatusMsg(
        `Verified decrypt (${verify.plaintextSha256.slice(0, 10)}...) and pushed ${encPath} + ${manifestPath} (${res.commitSha.slice(0, 7)}).`,
      );
      await onCommittedToGithub(
        `Decrypt-verified & pushed ${encPath} + ${manifestPath} to ${selectedRepo.owner}/${selectedRepo.repo} (${res.commitSha.slice(0, 7)}).`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Push failed.');
    } finally {
      setBusy(false);
    }
  }

  const editableArray = useMemo(() => tryExtractEditableArray(editedText), [editedText]);
  const isModified = decryptedManifest !== null && editedText !== originalPlaintext;

  const filteredRows = useMemo(() => {
    if (!editableArray) return [];
    const q = tableSearch.trim().toLowerCase();
    return editableArray.rows
      .map((row, idx) => ({ row, idx }))
      .filter(({ row }) => {
        if (!q) return true;
        return JSON.stringify(row).toLowerCase().includes(q);
      });
  }, [editableArray, tableSearch]);

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <Lock className="h-5 w-5 shrink-0 text-sky-600" aria-hidden="true" />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="truncate font-mono text-sm font-semibold text-slate-900">
                  {encPath}
                </h2>
                <span className="rounded bg-slate-100 px-2 py-0.5 font-mono text-[10px] font-semibold uppercase text-slate-700">
                  AES-256-GCM .ENC
                </span>
                {isModified && (
                  <span className="rounded bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                    EDITED
                  </span>
                )}
                {roundTripVerify && (
                  <span className="inline-flex items-center gap-1 rounded bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-800">
                    <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                    DECRYPT VERIFIED
                  </span>
                )}
              </div>
              <p className="mt-0.5 text-xs text-slate-600">
                Decrypt in browser memory → edit content → re-encrypt &amp; test decrypt → push verified{' '}
                <code className="font-mono">.enc</code> + <code className="font-mono">manifest.json</code>.
              </p>
            </div>
          </div>

          {decryptedManifest && (
            <button
              type="button"
              onClick={() => {
                setDecryptedManifest(null);
                setOriginalPlaintext('');
                setEditedText('');
                setReencryptedBundle(null);
                setRoundTripVerify(null);
                setStatusMsg('Cleared decrypted plaintext from memory.');
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <Lock className="h-3.5 w-3.5" aria-hidden="true" />
              Lock File
            </button>
          )}
        </div>

        {statusMsg && (
          <div className="mt-4 rounded-lg border border-sky-200 bg-sky-50 px-3.5 py-2.5 text-xs text-sky-900">
            {statusMsg}
          </div>
        )}
        {errorMsg && (
          <div role="alert" className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800">
            {errorMsg}
          </div>
        )}
      </div>

      {/* Step 1: Decrypt .enc */}
      {!decryptedManifest ? (
        <form onSubmit={handleDecryptFile} className="rounded-xl border border-slate-200 bg-white p-5 space-y-4 text-xs">
          <div className="flex items-center gap-2 font-semibold text-slate-900 text-sm">
            <Unlock className="h-4 w-4 text-sky-600" aria-hidden="true" />
            Step 1: Decrypt <code className="font-mono">{getFileName(encPath)}</code>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="enc-manifest-path" className="block font-medium text-slate-700">
                Paired Manifest Path
              </label>
              <input
                id="enc-manifest-path"
                type="text"
                required
                value={manifestPath}
                onChange={(e) => setManifestPath(e.target.value)}
                list="manifest-path-options"
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs"
              />
              <datalist id="manifest-path-options">
                {manifestCandidates.map((p) => (
                  <option key={p} value={p} />
                ))}
              </datalist>
            </div>

            <div>
              <label htmlFor="enc-master-key" className="block font-medium text-slate-700">
                BANK_MASTER_KEY_B64 (256-bit Base64)
              </label>
              <div className="relative mt-1">
                <input
                  id="enc-master-key"
                  type={showKey ? 'text' : 'password'}
                  value={masterKeyB64}
                  onChange={(e) => setMasterKeyB64(e.target.value)}
                  placeholder="Enter 32-byte base64 key"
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
          </div>

          <details className="rounded-lg border border-slate-200 bg-slate-50 p-3">
            <summary className="cursor-pointer font-medium text-slate-700">
              Optional: Paste old <code className="font-mono">.env</code> or{' '}
              <code className="font-mono">BANK_KEYRING_JSON</code>
            </summary>
            <div className="mt-3 space-y-2.5">
              <textarea
                rows={2}
                value={envSnippet}
                onChange={(e) => handleApplyEnvSnippet(e.target.value)}
                placeholder={'BANK_MASTER_KEY_B64=...\nBANK_KEYRING_JSON={"2026.12.15":"..."}'}
                className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs"
              />
              <input
                type="text"
                value={keyringJson}
                onChange={(e) => setKeyringJson(e.target.value)}
                placeholder='{"2026.12.15": "base64-key"}'
                className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs"
              />
            </div>
          </details>

          <button
            type="submit"
            disabled={busy}
            className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 font-medium text-white hover:bg-slate-800 disabled:opacity-60"
          >
            <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
            {busy ? 'Decrypting...' : `Decrypt ${getFileName(encPath)}`}
          </button>
        </form>
      ) : (
        <>
          {/* Step 2: Edit Decrypted Content */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <span className="text-sm font-semibold text-slate-900">
                  Step 2: Edit Decrypted Data
                </span>
                <span className="font-mono text-xs text-slate-500">
                  ({formatBytes(new TextEncoder().encode(editedText).byteLength)}
                  {editableArray ? ` · ${editableArray.rows.length} rows` : ''})
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {editableArray && (
                  <div className="flex rounded-lg bg-slate-100 p-0.5 text-xs">
                    <button
                      type="button"
                      onClick={() => setEditorTab('table')}
                      className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium ${
                        editorTab === 'table'
                          ? 'bg-white text-slate-900 shadow-sm'
                          : 'text-slate-600'
                      }`}
                    >
                      <Table2 className="h-3 w-3" aria-hidden="true" />
                      Table ({editableArray.rows.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditorTab('raw')}
                      className={`rounded-md px-2.5 py-1 font-medium ${
                        editorTab === 'raw'
                          ? 'bg-white text-slate-900 shadow-sm'
                          : 'text-slate-600'
                      }`}
                    >
                      Raw JSON
                    </button>
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => {
                    try {
                      const pretty = `${JSON.stringify(JSON.parse(editedText), null, 2)}\n`;
                      applyEditedText(pretty);
                      setErrorMsg(null);
                    } catch (err) {
                      setErrorMsg(err instanceof Error ? err.message : 'Invalid JSON.');
                    }
                  }}
                  className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Format JSON
                </button>
                <button
                  type="button"
                  disabled={!isModified}
                  onClick={() => applyEditedText(originalPlaintext)}
                  className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                >
                  Reset Changes
                </button>
              </div>
            </div>

            {editorTab === 'table' && editableArray ? (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <input
                    type="search"
                    value={tableSearch}
                    onChange={(e) => setTableSearch(e.target.value)}
                    placeholder="Filter decrypted rows..."
                    className="w-64 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs focus:border-sky-600 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const template: Record<string, unknown> = {};
                      editableArray.columns.forEach((c) => {
                        template[c] = '';
                      });
                      const nextRows = [template, ...editableArray.rows];
                      applyEditedText(editableArray.rebuild(nextRows));
                    }}
                    className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    Add Row
                  </button>
                </div>

                <div className="max-h-96 overflow-auto rounded-lg border border-slate-200">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead className="sticky top-0 bg-slate-50 text-[11px] font-semibold text-slate-700">
                      <tr>
                        <th className="border-b border-slate-200 px-2.5 py-2">#</th>
                        {editableArray.columns.map((col) => (
                          <th key={col} className="border-b border-slate-200 px-2.5 py-2 font-mono">
                            {col}
                          </th>
                        ))}
                        <th className="border-b border-slate-200 px-2.5 py-2 text-right">Del</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredRows.slice(0, 150).map(({ row, idx }) => (
                        <tr key={idx} className="hover:bg-slate-50/70">
                          <td className="px-2.5 py-1.5 font-mono text-[11px] text-slate-400">
                            {idx + 1}
                          </td>
                          {editableArray.columns.map((col) => {
                            const val = row[col];
                            const display =
                              val === undefined || val === null
                                ? ''
                                : typeof val === 'object'
                                  ? JSON.stringify(val)
                                  : String(val);
                            return (
                              <td key={col} className="min-w-[140px] px-1.5 py-1">
                                <input
                                  type="text"
                                  value={display}
                                  onChange={(e) => {
                                    const rawInput = e.target.value;
                                    let parsedVal: unknown = rawInput;
                                    if (
                                      (rawInput.startsWith('{') && rawInput.endsWith('}')) ||
                                      (rawInput.startsWith('[') && rawInput.endsWith(']'))
                                    ) {
                                      try {
                                        parsedVal = JSON.parse(rawInput);
                                      } catch {
                                        parsedVal = rawInput;
                                      }
                                    } else if (typeof val === 'number' && rawInput !== '' && !Number.isNaN(Number(rawInput))) {
                                      parsedVal = Number(rawInput);
                                    } else if (typeof val === 'boolean' && (rawInput === 'true' || rawInput === 'false')) {
                                      parsedVal = rawInput === 'true';
                                    }
                                    const nextRows = editableArray.rows.map((r, rIdx) =>
                                      rIdx === idx ? { ...r, [col]: parsedVal } : r,
                                    );
                                    applyEditedText(editableArray.rebuild(nextRows));
                                  }}
                                  className="w-full rounded border border-transparent bg-transparent px-1.5 py-1 text-xs focus:border-sky-500 focus:bg-white focus:outline-none"
                                />
                              </td>
                            );
                          })}
                          <td className="px-2 py-1 text-right">
                            <button
                              type="button"
                              aria-label={`Delete row ${idx + 1}`}
                              onClick={() => {
                                const nextRows = editableArray.rows.filter((_, rIdx) => rIdx !== idx);
                                applyEditedText(editableArray.rebuild(nextRows));
                              }}
                              className="rounded p-1 text-red-600 hover:bg-red-50"
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {filteredRows.length > 150 && (
                  <p className="text-[11px] text-slate-500">
                    Showing first 150 matching rows. Filter above or switch to Raw JSON to edit all records.
                  </p>
                )}
              </div>
            ) : (
              <textarea
                rows={16}
                value={editedText}
                onChange={(e) => applyEditedText(e.target.value)}
                spellCheck={false}
                className="w-full rounded-lg border border-slate-300 bg-slate-950 p-4 font-mono text-xs leading-relaxed text-slate-100 focus:border-sky-500 focus:outline-none"
              />
            )}
          </div>

          {/* Step 3: Re-Encrypt, Decrypt-Verify, & Push */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <ShieldCheck className="h-4 w-4 text-emerald-600" aria-hidden="true" />
                Step 3: Re-Encrypt &amp; Verify Decrypt Before Pushing
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              <div>
                <label htmlFor="enc-next-ver" className="block font-medium text-slate-700">
                  New Version
                </label>
                <input
                  id="enc-next-ver"
                  type="text"
                  value={nextVersion}
                  onChange={(e) => {
                    setNextVersion(e.target.value);
                    setReencryptedBundle(null);
                    setRoundTripVerify(null);
                  }}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono"
                />
              </div>
              <div>
                <label htmlFor="enc-next-comp" className="block font-medium text-slate-700">
                  Compression
                </label>
                <select
                  id="enc-next-comp"
                  value={compression}
                  onChange={(e) => {
                    setCompression(e.target.value as BankCompression);
                    setReencryptedBundle(null);
                    setRoundTripVerify(null);
                  }}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5"
                >
                  <option value="gzip">gzip (Recommended)</option>
                  <option value="none">none</option>
                </select>
              </div>
              <div>
                <label htmlFor="enc-rekey" className="block font-medium text-slate-700">
                  Encryption Key (Base64)
                </label>
                <input
                  id="enc-rekey"
                  type={showKey ? 'text' : 'password'}
                  value={reencryptKeyB64}
                  onChange={(e) => {
                    setReencryptKeyB64(e.target.value);
                    setReencryptedBundle(null);
                    setRoundTripVerify(null);
                  }}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleReencryptAndVerify()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 font-medium text-white hover:bg-slate-800 disabled:opacity-60"
              >
                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                {busy ? 'Encrypting & Testing Decrypt...' : 'Re-Encrypt & Test Decrypt'}
              </button>

              {reencryptedBundle && roundTripVerify && (
                <>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleStageVerified}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 font-medium text-slate-800 hover:bg-slate-50"
                  >
                    <GitCommitHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                    Stage Both for Commit
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      downloadBlob(getFileName(encPath), reencryptedBundle.ciphertextBytes, 'application/octet-stream')
                    }
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-2 text-slate-700 hover:bg-slate-50"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    {getFileName(encPath)}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      downloadBlob(
                        getFileName(manifestPath),
                        reencryptedBundle.manifestJsonText,
                        'application/json;charset=utf-8',
                      )
                    }
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-2 text-slate-700 hover:bg-slate-50"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    {getFileName(manifestPath)}
                  </button>
                </>
              )}
            </div>

            {reencryptedBundle && roundTripVerify && (
              <div className="space-y-3 rounded-lg border border-emerald-200 bg-emerald-50/70 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-900">
                    <ShieldCheck className="h-4 w-4 text-emerald-600" aria-hidden="true" />
                    Round-Trip Decrypt Passed — Safe to Push
                  </span>
                  <span className="font-mono text-[11px] text-emerald-800">
                    {formatBytes(roundTripVerify.plaintextBytes)} → {formatBytes(roundTripVerify.ciphertextBytes)}
                  </span>
                </div>
                <div className="grid gap-1.5 font-mono text-[11px] text-emerald-900 sm:grid-cols-2">
                  <div>✓ Ciphertext SHA-256: {roundTripVerify.ciphertextSha256.slice(0, 16)}…</div>
                  <div>✓ Plaintext SHA-256: {roundTripVerify.plaintextSha256.slice(0, 16)}…</div>
                  <div>✓ Manifest AAD verified</div>
                  <div>✓ AES-256-GCM decrypt matches edited data</div>
                </div>

                {mode === 'github' && selectedRepo && (
                  <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-emerald-200">
                    <input
                      type="text"
                      value={commitMessage}
                      onChange={(e) => setCommitMessage(e.target.value)}
                      placeholder="Commit message"
                      aria-label="Commit message"
                      className="min-w-[220px] flex-1 rounded-md border border-emerald-300 bg-white px-3 py-1.5 text-xs text-slate-900"
                    />
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleVerifyAndPushDirect()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-1.5 font-medium text-white hover:bg-emerald-800 disabled:opacity-60"
                    >
                      <FolderGit2 className="h-3.5 w-3.5" aria-hidden="true" />
                      Push Verified .enc + manifest.json to GitHub
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
