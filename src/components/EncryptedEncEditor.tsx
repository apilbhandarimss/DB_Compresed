import { useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  Edit3,
  Eye,
  EyeOff,
  FolderGit2,
  GitCommitHorizontal,
  KeyRound,
  Lock,
  Plus,
  Search,
  ShieldCheck,
  Trash2,
  Unlock,
  Upload,
} from 'lucide-react';
import { MathText } from './MathText.tsx';
import { QuestionEditorModal } from './QuestionEditorModal.tsx';
import { normalizeSourceBaseUrl } from '../lib/bankManager.ts';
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
import {
  detectRawSchemaMode,
  normalizeBankPayload,
  rebuildRawPayload,
  type RawSchemaMode,
} from '../shared/bankNormalizer.ts';
import type { BankCompression, BankManifest, QuestionOption, QuestionRecord } from '../shared/types.ts';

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

const RAW_TEXT_LIMIT_BYTES = 512 * 1024;
const PAGE_SIZE = 10;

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

function optionText(opt: string | QuestionOption): string {
  return typeof opt === 'string' ? opt : opt.text;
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

  const hasRepoEncFile = repoFiles.some((f) => f.path === encPath);
  const [loadSource, setLoadSource] = useState<'repo' | 'url' | 'local'>(
    hasRepoEncFile ? 'repo' : 'local',
  );
  const [manifestPath, setManifestPath] = useState(
    manifestCandidates.includes(defaultManifestPath)
      ? defaultManifestPath
      : manifestCandidates.find((p) => p.endsWith('manifest.json')) || defaultManifestPath,
  );
  const [externalUrl, setExternalUrl] = useState('');
  const [localEncBytes, setLocalEncBytes] = useState<Uint8Array | null>(null);
  const [localEncName, setLocalEncName] = useState<string>('');
  const [localManifestText, setLocalManifestText] = useState<string>('');

  const [masterKeyB64, setMasterKeyB64] = useState('');
  const [keyringJson, setKeyringJson] = useState('');
  const [envSnippet, setEnvSnippet] = useState('');
  const [showKey, setShowKey] = useState(false);

  // Decrypted structured state (never stringifies 40 MB JSON into DOM/textarea!)
  const [decryptedManifest, setDecryptedManifest] = useState<BankManifest | null>(null);
  const [editMode, setEditMode] = useState<'questions' | 'raw'>('questions');
  const [schemaMode, setSchemaMode] = useState<RawSchemaMode>({ kind: 'array' });
  const [questions, setQuestions] = useState<QuestionRecord[]>([]);
  const [dirtyStats, setDirtyStats] = useState({ added: 0, edited: 0, deleted: 0 });

  // Search & pagination for huge question banks
  const [searchQuery, setSearchQuery] = useState('');
  const [examFilter, setExamFilter] = useState('all');
  const [subjectFilter, setSubjectFilter] = useState('all');
  const [page, setPage] = useState(1);
  const [editingModalQuestion, setEditingModalQuestion] = useState<QuestionRecord | null | 'new'>(null);

  // Small non-question fallback raw text editor (< 512 KB only)
  const [originalRawText, setOriginalRawText] = useState('');
  const [editedRawText, setEditedRawText] = useState('');

  // Re-encryption + mandatory round-trip decrypt verification
  const [nextVersion, setNextVersion] = useState('');
  const [compression, setCompression] = useState<BankCompression>('gzip');
  const [reencryptKeyB64, setReencryptKeyB64] = useState('');
  const [reencryptedBundle, setReencryptedBundle] = useState<EncryptedBankBundle | null>(null);
  const [roundTripVerify, setRoundTripVerify] = useState<RoundTripVerifyResult | null>(null);
  const [commitMessage, setCommitMessage] = useState(`vault: update & verify ${encPath}`);

  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const localEncInputRef = useRef<HTMLInputElement | null>(null);
  const localManifestInputRef = useRef<HTMLInputElement | null>(null);

  const selectedRepoFile = useMemo(
    () => repoFiles.find((f) => f.path === encPath) || null,
    [repoFiles, encPath],
  );

  useEffect(() => {
    setLoadSource(repoFiles.some((f) => f.path === encPath) ? 'repo' : 'local');
    setManifestPath(
      manifestCandidates.includes(defaultManifestPath)
        ? defaultManifestPath
        : manifestCandidates.find((p) => p.endsWith('manifest.json')) || defaultManifestPath,
    );
    setDecryptedManifest(null);
    setQuestions([]);
    setOriginalRawText('');
    setEditedRawText('');
    setDirtyStats({ added: 0, edited: 0, deleted: 0 });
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

  function invalidateVerification() {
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
    if (parsed.databases.length > 0 && !externalUrl) {
      setExternalUrl(parsed.databases[0].url);
    }
  }

  async function loadEncAndManifestBytes(): Promise<{
    cipherBytes: Uint8Array;
    manifest: BankManifest;
  }> {
    if (loadSource === 'local') {
      if (!localEncBytes || !localManifestText.trim()) {
        throw new Error('Select both your local .enc file and its paired manifest.json file.');
      }
      return {
        cipherBytes: localEncBytes,
        manifest: JSON.parse(localManifestText) as BankManifest,
      };
    }

    if (loadSource === 'url') {
      const base = normalizeSourceBaseUrl(externalUrl);
      const manifestResp = await fetch(`${base}/manifest.json`, { cache: 'no-store' });
      if (!manifestResp.ok) {
        throw new Error(`Failed to fetch manifest.json (HTTP ${manifestResp.status}).`);
      }
      const manifest = (await manifestResp.json()) as BankManifest;
      const encName = manifest.encryptedFileName || getFileName(encPath) || 'bank.enc';
      const encResp = await fetch(`${base}/${encName}`, { cache: 'no-store' });
      if (!encResp.ok) {
        throw new Error(`Failed to fetch ${encName} (HTTP ${encResp.status}).`);
      }
      const buf = await encResp.arrayBuffer();
      return { cipherBytes: new Uint8Array(buf), manifest };
    }

    // Repo source
    const stagedEnc = stagedChanges[encPath];
    const stagedManifest = stagedChanges[manifestPath];
    let cipherBytes: Uint8Array | null = null;
    let manifestText: string | null = null;

    if (stagedManifest?.content) {
      manifestText = stagedManifest.content;
    } else if (fileContents[manifestPath]) {
      manifestText = fileContents[manifestPath];
    }

    if (stagedEnc?.content) {
      cipherBytes =
        stagedEnc.encoding === 'base64'
          ? base64ToUint8Array(stagedEnc.content)
          : new TextEncoder().encode(stagedEnc.content);
    } else if (fileContents[encPath]) {
      cipherBytes = base64ToUint8Array(fileContents[encPath]);
    }

    if (mode === 'github' && selectedRepo) {
      // For public repos or files > 2.5 MB, try raw.githubusercontent.com directly from browser first
      // so Vercel's 4.5 MB serverless limit never blocks large .enc downloads!
      const rawBase = `https://raw.githubusercontent.com/${encodeURIComponent(selectedRepo.owner)}/${encodeURIComponent(selectedRepo.repo)}/${encodeURIComponent(activeBranch)}`;

      if (!manifestText) {
        try {
          const r = await fetch(`${rawBase}/${manifestPath}`, { cache: 'no-store' });
          if (r.ok) manifestText = await r.text();
        } catch {
          // Fall back to authenticated GitHub proxy API
        }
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
      }

      if (!cipherBytes) {
        try {
          const r = await fetch(`${rawBase}/${encPath}`, { cache: 'no-store' });
          if (r.ok) {
            cipherBytes = new Uint8Array(await r.arrayBuffer());
          }
        } catch {
          // Fall back to authenticated GitHub proxy API
        }
        if (!cipherBytes) {
          if (selectedRepoFile && selectedRepoFile.size > 3_100_000) {
            throw new Error(
              `Private repo file ${encPath} (${formatBytes(selectedRepoFile.size)}) exceeds Vercel's 4.5 MB API proxy limit. Switch Source above to "Upload Local .enc + manifest.json" or make the distribution repo public to stream directly from GitHub.`,
            );
          }
          const ef = await githubClient.readFile(
            selectedRepo.owner,
            selectedRepo.repo,
            activeBranch,
            encPath,
            'base64',
          );
          cipherBytes = base64ToUint8Array(ef.content);
        }
      }
    }

    if (!cipherBytes || !manifestText) {
      throw new Error(`Could not load ${encPath} and ${manifestPath}.`);
    }

    return {
      cipherBytes,
      manifest: JSON.parse(manifestText) as BankManifest,
    };
  }

  async function handleDecryptFile(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const { cipherBytes, manifest } = await loadEncAndManifestBytes();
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

      const usedKey = keyring[manifest.bankVersion] || keyring.default || masterKeyB64.trim();
      setDecryptedManifest(manifest);
      setCompression(manifest.compression);
      setNextVersion(`${manifest.bankVersion.replace(/-rev\d+$/, '')}-rev1`);
      setReencryptKeyB64(usedKey);
      setDirtyStats({ added: 0, edited: 0, deleted: 0 });
      setSearchQuery('');
      setExamFilter('all');
      setSubjectFilter('all');
      setPage(1);
      invalidateVerification();

      let isQuestionCollection = decrypted.questions.length > 0;
      if (!isQuestionCollection) {
        try {
          normalizeBankPayload(decrypted.rawPayload);
          isQuestionCollection = true;
        } catch {
          isQuestionCollection = false;
        }
      }

      if (isQuestionCollection) {
        const detectedMode = detectRawSchemaMode(decrypted.rawPayload);
        setEditMode('questions');
        setSchemaMode(detectedMode);
        setQuestions(decrypted.questions);
        setOriginalRawText('');
        setEditedRawText('');
        setStatusMsg(
          `Decrypted ${decrypted.questions.length.toLocaleString()} questions (${formatBytes(manifest.plaintextBytes)} JSON, v${manifest.bankVersion}). Search, add, edit options, or delete questions below without loading the full JSON text.`,
        );
      } else {
        if (manifest.plaintextBytes > RAW_TEXT_LIMIT_BYTES) {
          throw new Error(
            `Decrypted payload (${formatBytes(manifest.plaintextBytes)}) is not a question collection and is too large for a raw text box.`,
          );
        }
        const formatted =
          typeof decrypted.rawPayload === 'object' && decrypted.rawPayload !== null
            ? `${JSON.stringify(decrypted.rawPayload, null, 2)}\n`
            : decrypted.plaintextJsonText;
        setEditMode('raw');
        setQuestions([]);
        setOriginalRawText(formatted);
        setEditedRawText(formatted);
        setStatusMsg(
          `Decrypted ${encPath} (${formatBytes(manifest.plaintextBytes)}, version ${manifest.bankVersion}).`,
        );
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to decrypt .enc file.');
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveQuestion(nextQ: QuestionRecord) {
    const targetId = String(nextQ.id);
    const existingIdx = questions.findIndex((q) => String(q.id) === targetId);
    if (existingIdx >= 0) {
      setQuestions((prev) => [
        ...prev.slice(0, existingIdx),
        nextQ,
        ...prev.slice(existingIdx + 1),
      ]);
      setDirtyStats((s) => ({ ...s, edited: s.edited + 1 }));
      setStatusMsg(`Updated question "${targetId}" in memory. Click "Re-Encrypt & Test Decrypt" when ready.`);
    } else {
      setQuestions((prev) => [nextQ, ...prev]);
      setDirtyStats((s) => ({ ...s, added: s.added + 1 }));
      setPage(1);
      setStatusMsg(`Added new question "${targetId}" in memory. Click "Re-Encrypt & Test Decrypt" when ready.`);
    }
    invalidateVerification();
  }

  function handleDeleteQuestion(q: QuestionRecord) {
    const targetId = String(q.id);
    setQuestions((prev) => prev.filter((item) => String(item.id) !== targetId));
    setDirtyStats((s) => ({ ...s, deleted: s.deleted + 1 }));
    invalidateVerification();
    setStatusMsg(`Deleted question "${targetId}" from memory. Re-encrypt & test decrypt before pushing.`);
  }

  function buildPlaintextForEncrypt(): string {
    if (editMode === 'questions') {
      const rebuilt = rebuildRawPayload(questions, schemaMode);
      return JSON.stringify(rebuilt);
    }
    return editedRawText;
  }

  async function buildAndVerifyEncrypted(): Promise<{
    bundle: EncryptedBankBundle;
    verify: RoundTripVerifyResult;
  }> {
    const keyToUse = reencryptKeyB64.trim() || masterKeyB64.trim();
    if (!keyToUse) {
      throw new Error('Provide the 256-bit base64 key to re-encrypt and verify.');
    }

    const plaintextJsonText = buildPlaintextForEncrypt();
    const bundle = await encryptBankClientSide({
      plaintextJsonText,
      masterKeyB64: keyToUse,
      bankVersion: nextVersion.trim() || new Date().toISOString().slice(0, 10),
      compression,
      encryptedFileName: getFileName(encPath) || 'bank.enc',
      allowAnyPayload: editMode !== 'questions',
    });

    // Mandatory immediate decrypt verification before pushing or downloading
    const verify = await verifyEncryptedBankRoundTrip({
      bundle,
      masterKeyB64: keyToUse,
      expectedPlaintextText: plaintextJsonText,
      allowAnyPayload: editMode !== 'questions',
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
        `Re-encrypted (${formatBytes(verify.ciphertextBytes)}) and passed round-trip decrypt check (SHA-256 ${verify.plaintextSha256.slice(0, 12)}...). Ready to push or download.`,
      );
      setCommitMessage(`vault: update ${encPath} (${bundle.manifest.bankVersion})`);
    } catch (err) {
      invalidateVerification();
      setErrorMsg(err instanceof Error ? err.message : 'Re-encrypt / decrypt verification failed.');
    } finally {
      setBusy(false);
    }
  }

  function handleStageVerified() {
    if (!reencryptedBundle || !roundTripVerify) return;
    if (reencryptedBundle.ciphertextBase64.length > 2_800_000) {
      setErrorMsg(
        `Encrypted .enc (${formatBytes(roundTripVerify.ciphertextBytes)}) exceeds Vercel's 2.8 MB API commit limit. Download both files below and push with Git CLI.`,
      );
      return;
    }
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
          `Encrypted .enc (${formatBytes(verify.ciphertextBytes)}) exceeds Vercel's 2.8 MB serverless commit limit. Use the Download buttons below and push with Git.`,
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

      setDirtyStats({ added: 0, edited: 0, deleted: 0 });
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

  const availableExams = useMemo(() => {
    const s = new Set<string>();
    for (const q of questions) {
      if (q.exam) s.add(q.exam);
    }
    return Array.from(s).sort();
  }, [questions]);

  const availableSubjects = useMemo(() => {
    const s = new Set<string>();
    for (const q of questions) {
      if (examFilter !== 'all' && q.exam !== examFilter) continue;
      if (q.subject) s.add(q.subject);
    }
    return Array.from(s).sort();
  }, [questions, examFilter]);

  const filteredQuestions = useMemo(() => {
    const qLower = searchQuery.trim().toLowerCase();
    return questions.filter((item) => {
      if (examFilter !== 'all' && item.exam !== examFilter) return false;
      if (subjectFilter !== 'all' && item.subject !== subjectFilter) return false;
      if (!qLower) return true;
      if (String(item.id).toLowerCase().includes(qLower)) return true;
      if (item.question.toLowerCase().includes(qLower)) return true;
      if (item.chapter?.toLowerCase().includes(qLower)) return true;
      if (item.chapter_no?.toLowerCase().includes(qLower)) return true;
      if (item.subject?.toLowerCase().includes(qLower)) return true;
      if (
        Array.isArray(item.options) &&
        item.options.some((o) => optionText(o).toLowerCase().includes(qLower))
      ) {
        return true;
      }
      return false;
    });
  }, [questions, examFilter, subjectFilter, searchQuery]);

  const totalPages = Math.max(1, Math.ceil(filteredQuestions.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageItems = filteredQuestions.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  const hasChanges =
    editMode === 'questions'
      ? dirtyStats.added > 0 || dirtyStats.edited > 0 || dirtyStats.deleted > 0
      : editedRawText !== originalRawText;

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
                {hasChanges && (
                  <span className="rounded bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                    +{dirtyStats.added} / ~{dirtyStats.edited} / -{dirtyStats.deleted}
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
                Decrypt in memory → search, add, edit options, or delete questions (never freezes on big files) → re-encrypt &amp; verify decrypt before pushing.
              </p>
            </div>
          </div>

          {decryptedManifest && (
            <button
              type="button"
              onClick={() => {
                setDecryptedManifest(null);
                setQuestions([]);
                setOriginalRawText('');
                setEditedRawText('');
                invalidateVerification();
                setStatusMsg('Cleared decrypted data from memory.');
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
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-semibold text-slate-900 text-sm">
              <Unlock className="h-4 w-4 text-sky-600" aria-hidden="true" />
              Step 1: Decrypt <code className="font-mono">{getFileName(encPath)}</code>
            </div>

            <div className="flex rounded-lg bg-slate-100 p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setLoadSource('repo')}
                className={`rounded-md px-2.5 py-1 font-medium ${
                  loadSource === 'repo' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                }`}
              >
                From Repo
              </button>
              <button
                type="button"
                onClick={() => setLoadSource('url')}
                className={`rounded-md px-2.5 py-1 font-medium ${
                  loadSource === 'url' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                }`}
              >
                Raw GitHub / CDN URL
              </button>
              <button
                type="button"
                onClick={() => setLoadSource('local')}
                className={`rounded-md px-2.5 py-1 font-medium ${
                  loadSource === 'local' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                }`}
              >
                Local .enc File (40 MB+)
              </button>
            </div>
          </div>

          {loadSource === 'repo' && (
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
              <div className="flex items-end text-[11px] text-slate-500">
                Public repos stream directly from <code className="mx-1 font-mono">raw.githubusercontent.com</code> (no size limit).
              </div>
            </div>
          )}

          {loadSource === 'url' && (
            <div>
              <label htmlFor="enc-ext-url" className="block font-medium text-slate-700">
                Raw GitHub / jsDelivr Folder URL
              </label>
              <input
                id="enc-ext-url"
                type="url"
                required
                value={externalUrl}
                onChange={(e) => setExternalUrl(e.target.value)}
                placeholder="https://raw.githubusercontent.com/owner/repo/main/dist-bank"
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs"
              />
            </div>
          )}

          {loadSource === 'local' && (
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <input
                  ref={localEncInputRef}
                  type="file"
                  accept=".enc"
                  className="hidden"
                  onChange={(e: ChangeEvent<HTMLInputElement>) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    f.arrayBuffer().then((buf) => {
                      setLocalEncBytes(new Uint8Array(buf));
                      setLocalEncName(`${f.name} (${formatBytes(buf.byteLength)})`);
                    });
                  }}
                />
                <button
                  type="button"
                  onClick={() => localEncInputRef.current?.click()}
                  className="flex w-full items-center justify-center gap-2 rounded-lg border border-dashed border-slate-300 bg-slate-50 px-3 py-3 text-xs font-medium text-slate-700 hover:bg-slate-100"
                >
                  <Upload className="h-4 w-4 text-sky-600" aria-hidden="true" />
                  {localEncName || 'Choose local .enc file'}
                </button>
              </div>
              <div>
                <input
                  ref={localManifestInputRef}
                  type="file"
                  accept=".json"
                  className="hidden"
                  onChange={(e: ChangeEvent<HTMLInputElement>) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    f.text().then((txt) => setLocalManifestText(txt));
                  }}
                />
                <button
                  type="button"
                  onClick={() => localManifestInputRef.current?.click()}
                  className="flex w-full items-center justify-center gap-2 rounded-lg border border-dashed border-slate-300 bg-slate-50 px-3 py-3 text-xs font-medium text-slate-700 hover:bg-slate-100"
                >
                  <Upload className="h-4 w-4 text-sky-600" aria-hidden="true" />
                  {localManifestText ? 'manifest.json loaded ✓' : 'Choose local manifest.json'}
                </button>
              </div>
            </div>
          )}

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
                placeholder={'GITHUB_BANK_URL=...\nBANK_MASTER_KEY_B64=...\nBANK_KEYRING_JSON={"2026.12.15":"..."}'}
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
          {/* Step 2: Question Search / Add / Edit Options / Delete */}
          {editMode === 'questions' ? (
            <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">
                    Step 2: Search, Add, Edit Options, or Delete Questions
                  </h3>
                  <p className="text-xs text-slate-500">
                    Showing {filteredQuestions.length.toLocaleString()} of {questions.length.toLocaleString()} questions ({schemaMode.kind} schema)
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => setEditingModalQuestion('new')}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-sky-700"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  Add Question
                </button>
              </div>

              <div className="grid gap-2.5 sm:grid-cols-4">
                <div className="relative sm:col-span-2">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" aria-hidden="true" />
                  <input
                    type="search"
                    value={searchQuery}
                    onChange={(e) => {
                      setSearchQuery(e.target.value);
                      setPage(1);
                    }}
                    placeholder="Search by ID, question text, chapter, or option..."
                    className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-xs focus:border-sky-600 focus:outline-none"
                  />
                </div>

                {availableExams.length > 0 && (
                  <select
                    value={examFilter}
                    onChange={(e) => {
                      setExamFilter(e.target.value);
                      setSubjectFilter('all');
                      setPage(1);
                    }}
                    className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs"
                  >
                    <option value="all">All Exams</option>
                    {availableExams.map((ex) => (
                      <option key={ex} value={ex}>
                        {ex}
                      </option>
                    ))}
                  </select>
                )}

                <select
                  value={subjectFilter}
                  onChange={(e) => {
                    setSubjectFilter(e.target.value);
                    setPage(1);
                  }}
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs"
                >
                  <option value="all">All Subjects</option>
                  {availableSubjects.map((sub) => (
                    <option key={sub} value={sub}>
                      {sub}
                    </option>
                  ))}
                </select>
              </div>

              {pageItems.length === 0 ? (
                <div className="rounded-lg border border-dashed border-slate-200 p-6 text-center text-xs text-slate-500">
                  No matching questions found. Try clearing filters or click "+ Add Question".
                </div>
              ) : (
                <div className="space-y-3">
                  {pageItems.map((q) => {
                    const opts = Array.isArray(q.options) ? q.options : [];
                    const ansStr = Array.isArray(q.answer) ? q.answer.join(', ') : String(q.answer ?? '');
                    return (
                      <div
                        key={String(q.id)}
                        className="rounded-lg border border-slate-200 bg-slate-50/50 p-4 text-xs"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-slate-500">
                            <span className="rounded bg-white px-1.5 py-0.5 border border-slate-200 text-slate-800">
                              {String(q.id)}
                            </span>
                            {q.exam && <span className="uppercase text-sky-700">{q.exam}</span>}
                            <span>{q.subject}</span>
                            {q.chapter_no && <span>· {q.chapter_no}</span>}
                            {q.chapter && <span>· {q.chapter}</span>}
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => setEditingModalQuestion(q)}
                              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                            >
                              <Edit3 className="h-3 w-3" aria-hidden="true" />
                              Edit Qn / Options
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteQuestion(q)}
                              className="inline-flex items-center gap-1 rounded-md border border-red-200 bg-white px-2.5 py-1 text-[11px] font-medium text-red-700 hover:bg-red-50"
                            >
                              <Trash2 className="h-3 w-3" aria-hidden="true" />
                              Delete
                            </button>
                          </div>
                        </div>

                        <div className="mt-2 text-sm font-medium text-slate-900">
                          <MathText text={q.question || '(Empty question prompt)'} />
                        </div>

                        {opts.length > 0 && (
                          <div className="mt-2 grid gap-1.5 sm:grid-cols-2">
                            {opts.map((opt, idx) => {
                              const txt = optionText(opt);
                              const isCorrect = ansStr !== '' && txt.trim() === ansStr.trim();
                              return (
                                <div
                                  key={idx}
                                  className={`rounded-md border px-2.5 py-1.5 text-xs ${
                                    isCorrect
                                      ? 'border-emerald-300 bg-emerald-50 text-emerald-950 font-medium'
                                      : 'border-slate-200 bg-white text-slate-700'
                                  }`}
                                >
                                  <span className="mr-1.5 font-mono text-[11px] text-slate-400">
                                    {String.fromCharCode(65 + idx)}.
                                  </span>
                                  <MathText text={txt} />
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {totalPages > 1 && (
                <div className="flex items-center justify-between border-t border-slate-100 pt-3 text-xs text-slate-600">
                  <span>
                    Page {safePage} of {totalPages.toLocaleString()}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={safePage <= 1}
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1 hover:bg-slate-50 disabled:opacity-40"
                    >
                      <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                      Prev
                    </button>
                    <button
                      type="button"
                      disabled={safePage >= totalPages}
                      onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1 hover:bg-slate-50 disabled:opacity-40"
                    >
                      Next
                      <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-slate-900">
                  Step 2: Edit Decrypted Payload
                </h3>
                <button
                  type="button"
                  onClick={() => {
                    setEditedRawText(originalRawText);
                    invalidateVerification();
                  }}
                  className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Reset
                </button>
              </div>
              <textarea
                rows={14}
                value={editedRawText}
                onChange={(e) => {
                  setEditedRawText(e.target.value);
                  invalidateVerification();
                }}
                spellCheck={false}
                className="w-full rounded-lg border border-slate-300 bg-slate-950 p-4 font-mono text-xs leading-relaxed text-slate-100 focus:border-sky-500 focus:outline-none"
              />
            </div>
          )}

          {/* Step 3: Re-Encrypt, Verify Decrypt & Push */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4 text-xs">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              <ShieldCheck className="h-4 w-4 text-emerald-600" aria-hidden="true" />
              Step 3: Re-Encrypt &amp; Verify Decrypt Before Pushing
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
                    invalidateVerification();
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
                    invalidateVerification();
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
                    invalidateVerification();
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
                  {reencryptedBundle.ciphertextBase64.length <= 2_800_000 && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={handleStageVerified}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 font-medium text-slate-800 hover:bg-slate-50"
                    >
                      <GitCommitHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                      Stage Both for Commit
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      downloadBlob(
                        getFileName(encPath) || 'bank.enc',
                        reencryptedBundle.ciphertextBytes,
                        'application/octet-stream',
                      )
                    }
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-2 text-slate-700 hover:bg-slate-50"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    {getFileName(encPath) || 'bank.enc'}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      downloadBlob(
                        getFileName(manifestPath) || 'manifest.json',
                        reencryptedBundle.manifestJsonText,
                        'application/json;charset=utf-8',
                      )
                    }
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-2 text-slate-700 hover:bg-slate-50"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    {getFileName(manifestPath) || 'manifest.json'}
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
                  reencryptedBundle.ciphertextBase64.length <= 2_800_000 ? (
                    <div className="flex flex-wrap items-center gap-2 border-t border-emerald-200 pt-2">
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
                  ) : (
                    <div className="border-t border-emerald-200 pt-2 text-[11px] text-emerald-900">
                      This verified `.enc` is {formatBytes(roundTripVerify.ciphertextBytes)} (above Vercel's ~2.8 MB API push cap). Download both files above and push them to your repo with Git.
                    </div>
                  )
                )}
              </div>
            )}
          </div>
        </>
      )}

      {editingModalQuestion !== null && (
        <QuestionEditorModal
          initialQuestion={editingModalQuestion === 'new' ? null : editingModalQuestion}
          onSave={handleSaveQuestion}
          onClose={() => setEditingModalQuestion(null)}
        />
      )}
    </div>
  );
}
