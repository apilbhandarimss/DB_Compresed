import { useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  Edit3,
  Eye,
  EyeOff,
  FileText,
  FolderGit2,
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
  Upload,
} from 'lucide-react';
import {
  addColumnToRawPayload,
  appendRowToRawPayload,
  deleteRowFromRawPayload,
  extractNormalizedQuestionsFromPayload,
  inspectAutoDataset,
  updateRowInRawPayload,
  type AutoDatasetAnalysis,
} from '../lib/autoDatasetDetector.ts';
import { AutoDataTableView } from './AutoDataTableView.tsx';
import { MathText } from './MathText.tsx';
import { QuestionEditorModal, type QuestionEditorFacets } from './QuestionEditorModal.tsx';
import { QuestionTableView } from './QuestionTableView.tsx';
import { normalizeSourceBaseUrl } from '../lib/bankManager.ts';
import type { QuestionSortField } from '../workers/bankDecryptWorker.ts';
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
  committing?: boolean;
  commitGeneration?: number;
  onStageVerifiedFiles: (changes: RepoChangeInput[], notice: string) => void;
  onAutoStageVerifiedFiles?: (changes: RepoChangeInput[], notice: string) => void;
  onDirtyStateChange?: (dirty: boolean, summary: string | null) => void;
  onCommitNow?: (message: string) => Promise<void>;
  onOpenHistory?: () => void;
  onCommittedToGithub: (notice: string) => Promise<void>;
  onOpenSqlWithDecrypted?: (data: {
    encPath: string;
    manifestPath: string;
    manifest: BankManifest;
    masterKeyB64: string;
    rawPayload: unknown;
  }) => void;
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

function pickPairedManifestPath(encFilePath: string, candidates: string[]): string {
  const folder = getParentFolder(encFilePath);
  const baseNoExt = encFilePath.replace(/\.enc$/i, '');
  const specificManifest = `${baseNoExt}.manifest.json`;
  if (candidates.includes(specificManifest)) return specificManifest;
  const folderManifest = folder ? `${folder}/manifest.json` : 'manifest.json';
  if (candidates.includes(folderManifest)) return folderManifest;
  return candidates.find((p) => p.endsWith('manifest.json')) || folderManifest;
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
  committing = false,
  commitGeneration = 0,
  onStageVerifiedFiles,
  onAutoStageVerifiedFiles,
  onDirtyStateChange,
  onCommitNow,
  onOpenHistory,
  onCommittedToGithub,
  onOpenSqlWithDecrypted,
}: EncryptedEncEditorProps) {
  const manifestCandidates = useMemo(
    () => repoFiles.filter((f) => f.path.toLowerCase().endsWith('.json')).map((f) => f.path),
    [repoFiles],
  );

  const hasRepoEncFile = repoFiles.some((f) => f.path === encPath);
  const [loadSource, setLoadSource] = useState<'repo' | 'url' | 'local'>(
    hasRepoEncFile ? 'repo' : 'local',
  );
  const [manifestPath, setManifestPath] = useState(() =>
    pickPairedManifestPath(encPath, manifestCandidates),
  );
  const [externalUrl, setExternalUrl] = useState('');
  const [localEncBytes, setLocalEncBytes] = useState<Uint8Array | null>(null);
  const [localEncName, setLocalEncName] = useState<string>('');
  const [localManifestText, setLocalManifestText] = useState<string>('');
  const [inspectedManifest, setInspectedManifest] = useState<BankManifest | null>(null);
  const [inspectingManifest, setInspectingManifest] = useState(false);

  const [masterKeyB64, setMasterKeyB64] = useState('');
  const [keyringJson, setKeyringJson] = useState('');
  const [envSnippet, setEnvSnippet] = useState('');
  const [showKey, setShowKey] = useState(false);

  // Decrypted structured state (never stringifies 40 MB JSON into DOM/textarea!)
  const [decryptedManifest, setDecryptedManifest] = useState<BankManifest | null>(null);
  const [editMode, setEditMode] = useState<'auto-table' | 'questions' | 'raw'>('auto-table');
  const [rawPayload, setRawPayload] = useState<unknown>(null);
  const [schemaMode, setSchemaMode] = useState<RawSchemaMode>({ kind: 'array' });
  const [questions, setQuestions] = useState<QuestionRecord[]>([]);
  const [dirtyStats, setDirtyStats] = useState({ added: 0, edited: 0, deleted: 0 });

  // Search & pagination for huge question banks
  const [searchQuery, setSearchQuery] = useState('');
  const [examFilter, setExamFilter] = useState('all');
  const [subjectFilter, setSubjectFilter] = useState('all');
  const [viewMode, setViewMode] = useState<'cards' | 'table'>('cards');
  const [sortBy, setSortBy] = useState<QuestionSortField>('default');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [page, setPage] = useState(1);
  const [editingModalQuestion, setEditingModalQuestion] = useState<QuestionRecord | null | 'new'>(null);

  // Small non-JSON fallback raw text editor (< 512 KB only)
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
    setManifestPath(pickPairedManifestPath(encPath, manifestCandidates));
    setMasterKeyB64('');
    setKeyringJson('');
    setEnvSnippet('');
    setReencryptKeyB64('');
    setLocalEncBytes(null);
    setLocalEncName('');
    setLocalManifestText('');
    setInspectedManifest(null);
    setDecryptedManifest(null);
    setRawPayload(null);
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
    setDirtyStats({ added: 0, edited: 0, deleted: 0 });
    setOriginalRawText((cur) => (editMode === 'raw' ? editedRawText : cur));
  }, [commitGeneration]);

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

  async function tryAutoEncryptAndStage(opts: {
    plaintextJsonText: string;
    summaryLabel: string;
    defaultCommitMsg: string;
  }) {
    const keyToUse = reencryptKeyB64.trim() || masterKeyB64.trim();
    if (!keyToUse) return;
    if (opts.plaintextJsonText.length > 5_000_000) {
      setStatusMsg(
        `${opts.summaryLabel} Large payload — click "Re-Encrypt & Test Decrypt" in Step 3 when finished editing.`,
      );
      return;
    }

    try {
      const targetVer = nextVersion.trim() || new Date().toISOString().slice(0, 10);
      const bundle = await encryptBankClientSide({
        plaintextJsonText: opts.plaintextJsonText,
        masterKeyB64: keyToUse,
        bankVersion: targetVer,
        compression,
        encryptedFileName: getFileName(encPath) || 'bank.enc',
        allowAnyPayload: true,
      });

      const verify = await verifyEncryptedBankRoundTrip({
        bundle,
        masterKeyB64: keyToUse,
        expectedPlaintextText: opts.plaintextJsonText,
        allowAnyPayload: true,
      });

      setReencryptedBundle(bundle);
      setRoundTripVerify(verify);
      setCommitMessage(opts.defaultCommitMsg);

      if (bundle.ciphertextBase64.length <= 2_800_000 && onAutoStageVerifiedFiles) {
        onAutoStageVerifiedFiles(
          [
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
          `${opts.summaryLabel} Decrypt-verified & staged ${encPath} + ${manifestPath} for Git commit.`,
        );
        setStatusMsg(
          `${opts.summaryLabel} Re-encrypted, decrypt-verified & staged for commit.`,
        );
      } else {
        setStatusMsg(
          `${opts.summaryLabel} Re-encrypted (${formatBytes(verify.ciphertextBytes)}) & decrypt-verified.`,
        );
      }
    } catch (err) {
      invalidateVerification();
      setStatusMsg(
        `${opts.summaryLabel} Saved in memory (re-encrypt when ready: ${err instanceof Error ? err.message : 'verification pending'}).`,
      );
    }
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

  const previewManifest = useMemo<BankManifest | null>(() => {
    if (inspectedManifest) return inspectedManifest;
    try {
      if (loadSource === 'local' && localManifestText.trim()) {
        const parsed = JSON.parse(localManifestText) as BankManifest;
        return parsed.bankVersion && parsed.ivB64 ? parsed : null;
      }
      if (loadSource === 'repo') {
        const cachedText = stagedChanges[manifestPath]?.content ?? fileContents[manifestPath];
        if (cachedText?.trim()) {
          const parsed = JSON.parse(cachedText) as BankManifest;
          return parsed.bankVersion && parsed.ivB64 ? parsed : null;
        }
      }
    } catch {
      return null;
    }
    return null;
  }, [inspectedManifest, loadSource, localManifestText, stagedChanges, manifestPath, fileContents]);

  async function handleInspectManifestOnly() {
    setInspectingManifest(true);
    setErrorMsg(null);
    try {
      let rawJson: string | null = null;
      if (loadSource === 'local') {
        if (!localManifestText.trim()) {
          throw new Error('Choose your local manifest.json file first.');
        }
        rawJson = localManifestText;
      } else if (loadSource === 'url') {
        const base = normalizeSourceBaseUrl(externalUrl);
        const resp = await fetch(`${base}/manifest.json`, { cache: 'no-store' });
        if (!resp.ok) {
          throw new Error(`Failed to fetch manifest.json (HTTP ${resp.status}).`);
        }
        rawJson = await resp.text();
      } else {
        rawJson = stagedChanges[manifestPath]?.content ?? fileContents[manifestPath] ?? null;
        if (!rawJson && mode === 'github' && selectedRepo) {
          const rawBase = `https://raw.githubusercontent.com/${encodeURIComponent(selectedRepo.owner)}/${encodeURIComponent(selectedRepo.repo)}/${encodeURIComponent(activeBranch)}`;
          try {
            const r = await fetch(`${rawBase}/${manifestPath}`, { cache: 'no-store' });
            if (r.ok) rawJson = await r.text();
          } catch {
            // fallback to API
          }
          if (!rawJson) {
            const mf = await githubClient.readFile(
              selectedRepo.owner,
              selectedRepo.repo,
              activeBranch,
              manifestPath,
              'utf8',
            );
            rawJson = mf.content;
          }
        }
      }
      if (!rawJson) {
        throw new Error(`Could not locate ${manifestPath}.`);
      }
      const parsed = JSON.parse(rawJson) as BankManifest;
      if (!parsed.bankVersion || !parsed.ivB64) {
        throw new Error('Selected manifest.json is missing required cryptographic fields.');
      }
      setInspectedManifest(parsed);
      setStatusMsg(
        `Loaded manifest.json (version ${parsed.bankVersion}, file ${parsed.encryptedFileName || getFileName(encPath)}). Enter its Master Key below.`,
      );
    } catch (err) {
      setInspectedManifest(null);
      setErrorMsg(err instanceof Error ? err.message : 'Unable to read manifest.json.');
    } finally {
      setInspectingManifest(false);
    }
  }

  async function handleDecryptFile(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const { cipherBytes, manifest } = await loadEncAndManifestBytes();
      setInspectedManifest(manifest);
      const keyring = keyringJson.trim()
        ? (JSON.parse(keyringJson) as Record<string, string>)
        : {};
      if (!masterKeyB64.trim() && Object.keys(keyring).length === 0) {
        throw new Error(
          `Master key required for "${manifest.encryptedFileName || getFileName(encPath)}" (manifest version ${manifest.bankVersion}).`,
        );
      }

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

      if (decrypted.rawPayload !== null && typeof decrypted.rawPayload === 'object') {
        const analysis = inspectAutoDataset(decrypted.rawPayload);
        setRawPayload(decrypted.rawPayload);
        setEditMode('auto-table');
        setOriginalRawText('');
        setEditedRawText('');

        if (analysis.questionDetection.detected) {
          try {
            const normalizedQs =
              decrypted.questions.length > 0
                ? decrypted.questions
                : extractNormalizedQuestionsFromPayload(decrypted.rawPayload);
            setSchemaMode(analysis.questionDetection.schemaMode);
            setQuestions(normalizedQs);
          } catch {
            setQuestions([]);
          }
        } else {
          setQuestions([]);
        }

        setStatusMsg(
          `Decrypted ${encPath} (${formatBytes(manifest.plaintextBytes)}, v${manifest.bankVersion}). Auto-detected ${analysis.fields.length} field(s) across ${analysis.totalRows.toLocaleString()} record(s)${
            analysis.questionDetection.detected ? ' — Question format recognized ("Load Questions View" available).' : '.'
          }`,
        );
      } else {
        if (manifest.plaintextBytes > RAW_TEXT_LIMIT_BYTES) {
          throw new Error(
            `Decrypted payload (${formatBytes(manifest.plaintextBytes)}) is non-JSON text exceeding the 512 KB raw text limit.`,
          );
        }
        const formatted = decrypted.plaintextJsonText;
        setRawPayload(null);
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

  const autoAnalysis = useMemo<AutoDatasetAnalysis | null>(() => {
    if (rawPayload === null || typeof rawPayload !== 'object') return null;
    return inspectAutoDataset(rawPayload);
  }, [rawPayload]);

  function handleAutoTableUpdateCell(rowIndex: number, col: string, nextValue: unknown) {
    if (!autoAnalysis) return;
    const curRow = autoAnalysis.rows[rowIndex];
    if (!curRow) return;
    const nextPayload = updateRowInRawPayload(rawPayload, autoAnalysis, rowIndex, {
      ...curRow,
      [col]: nextValue,
    });
    setRawPayload(nextPayload);
    if (autoAnalysis.questionDetection.detected) {
      try {
        setQuestions(extractNormalizedQuestionsFromPayload(nextPayload));
      } catch {
        // Ignore if transient partial edit
      }
    }
    setDirtyStats((s) => ({ ...s, edited: s.edited + 1 }));
    invalidateVerification();
    void tryAutoEncryptAndStage({
      plaintextJsonText: JSON.stringify(nextPayload),
      summaryLabel: `Updated "${col}" on row #${rowIndex + 1}.`,
      defaultCommitMsg: `vault: update ${col} in ${encPath}`,
    });
  }

  function handleAutoTableAddRow() {
    if (!autoAnalysis) return;
    const blank: Record<string, unknown> = {};
    for (const col of autoAnalysis.columns) {
      blank[col] = col === 'id' ? `row_${autoAnalysis.totalRows + 1}` : '';
    }
    if (Object.keys(blank).length === 0) {
      blank.id = 1;
      blank.value = '';
    }
    const nextPayload = appendRowToRawPayload(rawPayload, autoAnalysis, blank);
    setRawPayload(nextPayload);
    if (autoAnalysis.questionDetection.detected) {
      try {
        setQuestions(extractNormalizedQuestionsFromPayload(nextPayload));
      } catch {
        // Ignore
      }
    }
    setDirtyStats((s) => ({ ...s, added: s.added + 1 }));
    invalidateVerification();
    void tryAutoEncryptAndStage({
      plaintextJsonText: JSON.stringify(nextPayload),
      summaryLabel: `Added new row.`,
      defaultCommitMsg: `vault: add row to ${encPath}`,
    });
  }

  function handleAutoTableAddColumn(columnName: string) {
    if (!autoAnalysis) return;
    const nextPayload = addColumnToRawPayload(rawPayload, autoAnalysis, columnName);
    setRawPayload(nextPayload);
    setDirtyStats((s) => ({ ...s, edited: s.edited + 1 }));
    invalidateVerification();
    void tryAutoEncryptAndStage({
      plaintextJsonText: JSON.stringify(nextPayload),
      summaryLabel: `Added column "${columnName}".`,
      defaultCommitMsg: `vault: add column ${columnName} in ${encPath}`,
    });
  }

  function handleAutoTableDeleteRow(rowIndex: number) {
    if (!autoAnalysis) return;
    const nextPayload = deleteRowFromRawPayload(rawPayload, autoAnalysis, rowIndex);
    setRawPayload(nextPayload);
    if (autoAnalysis.questionDetection.detected) {
      try {
        setQuestions(extractNormalizedQuestionsFromPayload(nextPayload));
      } catch {
        // Ignore
      }
    }
    setDirtyStats((s) => ({ ...s, deleted: s.deleted + 1 }));
    invalidateVerification();
    void tryAutoEncryptAndStage({
      plaintextJsonText: JSON.stringify(nextPayload),
      summaryLabel: `Deleted row #${rowIndex + 1}.`,
      defaultCommitMsg: `vault: delete row in ${encPath}`,
    });
  }

  function handleLoadQuestionsView() {
    if (rawPayload) {
      try {
        const qs = extractNormalizedQuestionsFromPayload(rawPayload);
        setQuestions(qs);
        setSchemaMode(detectRawSchemaMode(rawPayload));
      } catch {
        // Keep existing questions
      }
    }
    setEditMode('questions');
    setViewMode('table');
    setPage(1);
  }

  async function handleSaveQuestion(nextQ: QuestionRecord) {
    const targetId = String(nextQ.id);
    const existingIdx = questions.findIndex((q) => String(q.id) === targetId);
    const nextQuestions =
      existingIdx >= 0
        ? [...questions.slice(0, existingIdx), nextQ, ...questions.slice(existingIdx + 1)]
        : [nextQ, ...questions];
    const nextPayload = rebuildRawPayload(nextQuestions, schemaMode);
    setQuestions(nextQuestions);
    setRawPayload(nextPayload);

    if (existingIdx >= 0) {
      setDirtyStats((s) => ({ ...s, edited: s.edited + 1 }));
      invalidateVerification();
      await tryAutoEncryptAndStage({
        plaintextJsonText: JSON.stringify(nextPayload),
        summaryLabel: `Updated question "${targetId}".`,
        defaultCommitMsg: `vault: update question ${targetId} in ${encPath}`,
      });
    } else {
      setDirtyStats((s) => ({ ...s, added: s.added + 1 }));
      setSearchQuery('');
      setExamFilter('all');
      setSubjectFilter('all');
      setPage(1);
      invalidateVerification();
      await tryAutoEncryptAndStage({
        plaintextJsonText: JSON.stringify(nextPayload),
        summaryLabel: `Added question "${targetId}".`,
        defaultCommitMsg: `vault: add question ${targetId} to ${encPath}`,
      });
    }
  }

  function handleDeleteQuestion(q: QuestionRecord) {
    const targetId = String(q.id);
    const nextQuestions = questions.filter((item) => String(item.id) !== targetId);
    const nextPayload = rebuildRawPayload(nextQuestions, schemaMode);
    setQuestions(nextQuestions);
    setRawPayload(nextPayload);
    setDirtyStats((s) => ({ ...s, deleted: s.deleted + 1 }));
    invalidateVerification();
    void tryAutoEncryptAndStage({
      plaintextJsonText: JSON.stringify(nextPayload),
      summaryLabel: `Deleted question "${targetId}".`,
      defaultCommitMsg: `vault: delete question ${targetId} from ${encPath}`,
    });
  }

  function buildPlaintextForEncrypt(): string {
    if (editMode === 'questions') {
      const rebuilt = rebuildRawPayload(questions, schemaMode);
      return JSON.stringify(rebuilt);
    }
    if (editMode === 'auto-table' && rawPayload !== null) {
      return JSON.stringify(rawPayload);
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
      allowAnyPayload: true,
    });

    // Mandatory immediate decrypt verification before pushing or downloading
    const verify = await verifyEncryptedBankRoundTrip({
      bundle,
      masterKeyB64: keyToUse,
      expectedPlaintextText: plaintextJsonText,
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

  const editorFacets = useMemo<QuestionEditorFacets>(() => {
    const exams = new Set<string>();
    const subjects = new Set<string>();
    const allChapters = new Set<string>();
    const chapterNos = new Set<string>();
    const chaptersBySubject: Record<string, Set<string>> = {};
    const pairMap = new Map<string, { chapterNo: string; chapter: string; subject: string }>();
    const difficulties = new Set<string>();
    const languages = new Set<string>();

    for (const q of questions) {
      if (q.exam) exams.add(q.exam);
      const subj = String(q.subject || 'General');
      const chap = String(q.chapter || 'General');
      const chapNo = q.chapter_no !== undefined ? String(q.chapter_no).trim() : '';
      subjects.add(subj);
      allChapters.add(chap);
      if (chapNo) chapterNos.add(chapNo);
      if (!chaptersBySubject[subj]) chaptersBySubject[subj] = new Set();
      chaptersBySubject[subj].add(chap);
      const pairKey = `${subj}::${chapNo}::${chap}`;
      if (!pairMap.has(pairKey)) {
        pairMap.set(pairKey, { chapterNo: chapNo, chapter: chap, subject: subj });
      }
      if (q.difficulty && q.difficulty !== 'unspecified') difficulties.add(String(q.difficulty));
      if (q.language) languages.add(String(q.language));
    }

    const chaptersBySubjectArr: Record<string, string[]> = {};
    for (const [k, s] of Object.entries(chaptersBySubject)) {
      chaptersBySubjectArr[k] = Array.from(s).sort();
    }

    return {
      exams: Array.from(exams).sort(),
      subjects: Array.from(subjects).sort(),
      chaptersBySubject: chaptersBySubjectArr,
      allChapters: Array.from(allChapters).sort(),
      chapterNos: Array.from(chapterNos).sort((a, b) =>
        a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }),
      ),
      chapterPairs: Array.from(pairMap.values()),
      difficulties: Array.from(difficulties).sort(),
      languages: Array.from(languages).sort(),
    };
  }, [questions]);

  const filteredQuestions = useMemo(() => {
    const qLower = searchQuery.trim().toLowerCase();
    const list = questions.filter((item) => {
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
    if (sortBy !== 'default') {
      const dir = sortDir === 'desc' ? -1 : 1;
      list.sort((a, b) =>
        String(a[sortBy] ?? '').localeCompare(String(b[sortBy] ?? ''), undefined, {
          numeric: true,
          sensitivity: 'base',
        }) * dir,
      );
    }
    return list;
  }, [questions, examFilter, subjectFilter, searchQuery, sortBy, sortDir]);

  const totalPages = Math.max(1, Math.ceil(filteredQuestions.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageItems = filteredQuestions.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  const hasChanges =
    editMode === 'questions' || editMode === 'auto-table'
      ? dirtyStats.added > 0 || dirtyStats.edited > 0 || dirtyStats.deleted > 0
      : editedRawText !== originalRawText;

  const isStagedForEnc = Boolean(stagedChanges[encPath]);

  useEffect(() => {
    const summary = hasChanges
      ? `+${dirtyStats.added} / ~${dirtyStats.edited} / -${dirtyStats.deleted}`
      : null;
    onDirtyStateChange?.(Boolean(decryptedManifest && hasChanges), summary);
  }, [decryptedManifest, hasChanges, dirtyStats.added, dirtyStats.edited, dirtyStats.deleted]);

  async function handleOneClickEncryptAndCommit() {
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const { bundle, verify } =
        reencryptedBundle && roundTripVerify
          ? { bundle: reencryptedBundle, verify: roundTripVerify }
          : await buildAndVerifyEncrypted();

      if (bundle.ciphertextBase64.length > 2_800_000) {
        setErrorMsg(
          `Encrypted .enc (${formatBytes(verify.ciphertextBytes)}) exceeds Vercel's 2.8 MB API commit limit. Download both files in Step 3 and push with Git CLI.`,
        );
        return;
      }

      const changes: RepoChangeInput[] = [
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
      ];

      if (mode === 'github' && selectedRepo) {
        await handleVerifyAndPushDirect();
        return;
      }

      if (onAutoStageVerifiedFiles) {
        onAutoStageVerifiedFiles(
          changes,
          `Verified decrypt & staged ${encPath} + ${manifestPath}.`,
        );
      }
      if (onCommitNow) {
        await onCommitNow(
          commitMessage.trim() || `vault: update ${encPath} (${bundle.manifest.bankVersion})`,
        );
        setDirtyStats({ added: 0, edited: 0, deleted: 0 });
        setDecryptedManifest(bundle.manifest);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Commit failed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="db-panel overflow-hidden">
        <div className="db-titlebar-muted flex flex-wrap items-center justify-between gap-2 px-3 py-1.5">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <h2 className="truncate font-mono text-xs font-bold">
              {encPath}
            </h2>
            <span className="border border-white/40 bg-black/20 px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase">
              AES-256-GCM .ENC
            </span>
            {(hasChanges || isStagedForEnc) && (
              <span className="border border-[#000080] bg-white px-1.5 py-0.5 font-mono text-[10px] font-bold text-[#000080]">
                CHANGED {hasChanges ? `(+${dirtyStats.added} / ~${dirtyStats.edited} / -${dirtyStats.deleted})` : ''}
              </span>
            )}
            {roundTripVerify && (
              <span className="inline-flex items-center gap-1 border border-[#000080] bg-white px-1.5 py-0.5 text-[10px] font-bold text-[#000080]">
                <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                DECRYPT VERIFIED
              </span>
            )}
          </div>

          {decryptedManifest && (
            <div className="flex items-center gap-1.5">
              {onOpenSqlWithDecrypted && rawPayload !== null && typeof rawPayload === 'object' && (
                <button
                  type="button"
                  onClick={() =>
                    onOpenSqlWithDecrypted({
                      encPath,
                      manifestPath,
                      manifest: decryptedManifest,
                      masterKeyB64: reencryptKeyB64 || masterKeyB64,
                      rawPayload,
                    })
                  }
                  className="db-btn inline-flex items-center gap-1 px-2.5 py-0.5 text-[11px] font-bold text-[#000080]"
                >
                  <Terminal className="h-3 w-3" aria-hidden="true" />
                  SQL Console
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setDecryptedManifest(null);
                  setRawPayload(null);
                  setQuestions([]);
                  setOriginalRawText('');
                  setEditedRawText('');
                  setDirtyStats({ added: 0, edited: 0, deleted: 0 });
                  invalidateVerification();
                  setStatusMsg('Cleared decrypted data from memory.');
                }}
                className="db-btn inline-flex items-center gap-1 px-2.5 py-0.5 text-[11px] font-semibold"
              >
                <Lock className="h-3 w-3" aria-hidden="true" />
                Lock File
              </button>
            </div>
          )}
        </div>

        <div className="p-3 space-y-2.5">
          <p className="text-xs text-[#222222]">
            Decrypt in memory → search, add, edit options, or delete questions (never freezes on big files) → re-encrypt &amp; verify decrypt before pushing.
          </p>

          {decryptedManifest && (hasChanges || isStagedForEnc) && (
            <div className="db-sunken flex flex-wrap items-center justify-between gap-2 border-[#000080] bg-white px-3 py-2 text-xs">
              <div className="flex flex-wrap items-center gap-2 font-bold text-[#000080]">
                <GitCommitHorizontal className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>
                  CHANGED ({dirtyStats.added} added, {dirtyStats.edited} edited, {dirtyStats.deleted} deleted)
                  {isStagedForEnc ? ' · Staged in Git Commits' : ''}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <input
                  type="text"
                  value={commitMessage}
                  onChange={(e) => setCommitMessage(e.target.value)}
                  placeholder={`vault: update ${encPath}`}
                  aria-label="Encrypted commit message"
                  className="db-input w-56 px-2 py-1 text-xs"
                />
                {mode === 'github' && selectedRepo ? (
                  <button
                    type="button"
                    disabled={busy || committing}
                    onClick={() => void handleOneClickEncryptAndCommit()}
                    className="db-btn-primary inline-flex items-center gap-1 px-3 py-1 text-xs font-bold whitespace-nowrap"
                  >
                    <FolderGit2 className="h-3.5 w-3.5" aria-hidden="true" />
                    {busy || committing ? 'Encrypting & Pushing...' : 'Commit & Push to GitHub'}
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={busy || committing}
                    onClick={() => void handleOneClickEncryptAndCommit()}
                    className="db-btn-primary inline-flex items-center gap-1 px-3 py-1 text-xs font-bold whitespace-nowrap"
                  >
                    <GitCommitHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                    {busy || committing ? 'Committing...' : 'Commit to Sandbox'}
                  </button>
                )}
                {!isStagedForEnc && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      setErrorMsg(null);
                      try {
                        const { bundle } = await buildAndVerifyEncrypted();
                        if (bundle.ciphertextBase64.length <= 2_800_000) {
                          onStageVerifiedFiles(
                            [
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
                            `Verified decrypt & staged ${encPath} + ${manifestPath} for Git commit.`,
                          );
                        }
                      } catch (err) {
                        setErrorMsg(err instanceof Error ? err.message : 'Encrypt & stage failed.');
                      } finally {
                        setBusy(false);
                      }
                    }}
                    className="db-btn px-2.5 py-1 text-xs font-semibold whitespace-nowrap"
                  >
                    Encrypt &amp; Stage
                  </button>
                )}
                {isStagedForEnc && onOpenHistory && (
                  <button
                    type="button"
                    onClick={onOpenHistory}
                    className="db-btn px-2.5 py-1 text-xs font-semibold whitespace-nowrap"
                  >
                    Review in Git Commits
                  </button>
                )}
              </div>
            </div>
          )}

          {statusMsg && (
            <div className="db-sunken border-[#000080] bg-white px-3 py-2 text-xs font-medium text-[#000080]">
              {statusMsg}
            </div>
          )}
          {errorMsg && (
            <div role="alert" className="db-sunken border-[#800000] bg-white px-3 py-2 text-xs font-medium text-[#800000]">
              {errorMsg}
            </div>
          )}
        </div>
      </div>

      {/* Step 1: Decrypt .enc */}
      {!decryptedManifest ? (
        <form onSubmit={handleDecryptFile} className="db-panel overflow-hidden text-xs">
          <div className="db-titlebar-muted flex flex-wrap items-center justify-between gap-2 px-3 py-1.5">
            <div className="flex items-center gap-2 font-bold text-xs">
              <Unlock className="h-3.5 w-3.5" aria-hidden="true" />
              Step 1: Decrypt <code className="font-mono">{getFileName(encPath)}</code>
            </div>
          </div>

          <div className="space-y-3 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setLoadSource('repo');
                    setInspectedManifest(null);
                  }}
                  className={`px-2.5 py-1 text-xs font-semibold ${
                    loadSource === 'repo' ? 'db-btn-primary' : 'db-btn'
                  }`}
                >
                  From Repo
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setLoadSource('url');
                    setInspectedManifest(null);
                  }}
                  className={`px-2.5 py-1 text-xs font-semibold ${
                    loadSource === 'url' ? 'db-btn-primary' : 'db-btn'
                  }`}
                >
                  Raw GitHub / CDN URL
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setLoadSource('local');
                    setInspectedManifest(null);
                  }}
                  className={`px-2.5 py-1 text-xs font-semibold ${
                    loadSource === 'local' ? 'db-btn-primary' : 'db-btn'
                  }`}
                >
                  Local .enc File (40 MB+)
                </button>
              </div>

              {loadSource !== 'local' && (
                <button
                  type="button"
                  disabled={inspectingManifest}
                  onClick={() => void handleInspectManifestOnly()}
                  className="db-btn inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-bold text-[#000080] whitespace-nowrap"
                >
                  <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                  {inspectingManifest ? 'Reading manifest.json...' : 'Load manifest.json'}
                </button>
              )}
            </div>

            {loadSource === 'repo' && (
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="enc-manifest-path" className="block font-bold text-black">
                    Paired Manifest Path
                  </label>
                  <input
                    id="enc-manifest-path"
                    type="text"
                    required
                    value={manifestPath}
                    onChange={(e) => {
                      setManifestPath(e.target.value);
                      setInspectedManifest(null);
                      setMasterKeyB64('');
                    }}
                    list="manifest-path-options"
                    className="db-input mt-1 w-full px-2.5 py-1.5 font-mono text-xs"
                  />
                  <datalist id="manifest-path-options">
                    {manifestCandidates.map((p) => (
                      <option key={p} value={p} />
                    ))}
                  </datalist>
                </div>
                <div className="flex items-end text-[11px] text-[#333333]">
                  Public repos stream directly from <code className="mx-1 font-mono">raw.githubusercontent.com</code> (no size limit).
                </div>
              </div>
            )}

            {loadSource === 'url' && (
              <div>
                <label htmlFor="enc-ext-url" className="block font-bold text-black">
                  Raw GitHub / jsDelivr Folder URL
                </label>
                <input
                  id="enc-ext-url"
                  type="url"
                  required
                  value={externalUrl}
                  onChange={(e) => {
                    setExternalUrl(e.target.value);
                    setInspectedManifest(null);
                    setMasterKeyB64('');
                  }}
                  placeholder="https://raw.githubusercontent.com/owner/repo/main/dist-bank"
                  className="db-input mt-1 w-full px-2.5 py-1.5 font-mono text-xs"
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
                        setMasterKeyB64('');
                      });
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => localEncInputRef.current?.click()}
                    className="db-btn flex w-full items-center justify-center gap-2 px-3 py-2.5 text-xs font-semibold"
                  >
                    <Upload className="h-3.5 w-3.5 text-[#000080]" aria-hidden="true" />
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
                      f.text().then((txt) => {
                        setLocalManifestText(txt);
                        setInspectedManifest(null);
                        setMasterKeyB64('');
                      });
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => localManifestInputRef.current?.click()}
                    className="db-btn flex w-full items-center justify-center gap-2 px-3 py-2.5 text-xs font-semibold"
                  >
                    <Upload className="h-3.5 w-3.5 text-[#000080]" aria-hidden="true" />
                    {localManifestText ? 'manifest.json loaded' : 'Choose local manifest.json'}
                  </button>
                </div>
              </div>
            )}

            {previewManifest ? (
              <div className="db-sunken p-2.5 font-mono text-[11px] text-black space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2 font-sans text-xs font-bold text-[#000080]">
                  <span>Paired manifest.json — Key Requirements</span>
                  <span>version: {previewManifest.bankVersion}</span>
                </div>
                <div className="grid gap-1 sm:grid-cols-2">
                  <div>Target File: <strong>{previewManifest.encryptedFileName || getFileName(encPath)}</strong></div>
                  <div>Cipher: <strong>{previewManifest.algorithm} · {previewManifest.compression}</strong></div>
                  <div>Size: <strong>{formatBytes(previewManifest.plaintextBytes)} raw / {formatBytes(previewManifest.ciphertextBytes)} enc</strong></div>
                  <div className="truncate">SHA-256: <strong>{previewManifest.ciphertextSha256.slice(0, 18)}…</strong></div>
                </div>
              </div>
            ) : (
              <div className="db-sunken px-2.5 py-2 text-[11px] text-[#333333]">
                Load or choose <code className="font-mono font-bold">manifest.json</code> to verify the required{' '}
                <code className="font-mono">bankVersion</code> and enter the Master Key for{' '}
                <code className="font-mono font-bold">{getFileName(encPath)}</code>.
              </div>
            )}

            <div>
              <label htmlFor="enc-master-key" className="block font-bold text-black">
                {previewManifest
                  ? `Master Key for "${previewManifest.encryptedFileName || getFileName(encPath)}" (version ${previewManifest.bankVersion})`
                  : `Master Key for "${getFileName(encPath)}" (BANK_MASTER_KEY_B64)`}
              </label>
              <div className="relative mt-1">
                <input
                  id="enc-master-key"
                  type={showKey ? 'text' : 'password'}
                  required={!keyringJson.trim()}
                  value={masterKeyB64}
                  onChange={(e) => setMasterKeyB64(e.target.value)}
                  placeholder={
                    previewManifest
                      ? `Enter 32-byte key for v${previewManifest.bankVersion}`
                      : 'Enter 32-byte base64 key'
                  }
                  className="db-input w-full py-1.5 pl-2.5 pr-8 font-mono text-xs"
                />
                <button
                  type="button"
                  onClick={() => setShowKey((v) => !v)}
                  aria-label={showKey ? 'Hide key' : 'Show key'}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-[#404040]"
                >
                  {showKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                </button>
              </div>
            </div>

            <details className="db-group p-2.5">
              <summary className="cursor-pointer font-bold text-black">
                Optional: Paste old <code className="font-mono">.env</code> or{' '}
                <code className="font-mono">BANK_KEYRING_JSON</code>
              </summary>
              <div className="mt-2.5 space-y-2">
                <textarea
                  rows={2}
                  value={envSnippet}
                  onChange={(e) => handleApplyEnvSnippet(e.target.value)}
                  placeholder={'GITHUB_BANK_URL=...\nBANK_MASTER_KEY_B64=...\nBANK_KEYRING_JSON={"2026.12.15":"..."}'}
                  className="db-input w-full px-2 py-1.5 font-mono text-xs"
                />
                <input
                  type="text"
                  value={keyringJson}
                  onChange={(e) => setKeyringJson(e.target.value)}
                  placeholder='{"2026.12.15": "base64-key"}'
                  className="db-input w-full px-2 py-1.5 font-mono text-xs"
                />
              </div>
            </details>

            <button
              type="submit"
              disabled={busy}
              className="db-btn-primary inline-flex items-center gap-1.5 px-4 py-1.5 font-bold"
            >
              <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
              {busy ? 'Decrypting...' : `Decrypt ${getFileName(encPath)}`}
            </button>
          </div>
        </form>
      ) : (
        <>
          {/* Step 2: Mode Switcher (Auto-Detected Table vs Loaded Questions vs Raw) */}
          {autoAnalysis && (
            <div className="db-panel flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs">
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setEditMode('auto-table')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1 font-bold ${
                    editMode === 'auto-table' ? 'db-btn-primary' : 'db-btn'
                  }`}
                >
                  <Table2 className="h-3.5 w-3.5" aria-hidden="true" />
                  Auto-Detected Data Table
                </button>
                {autoAnalysis.questionDetection.detected && (
                  <button
                    type="button"
                    onClick={handleLoadQuestionsView}
                    className={`inline-flex items-center gap-1.5 px-3 py-1 font-bold ${
                      editMode === 'questions' ? 'db-btn-primary' : 'db-btn'
                    }`}
                  >
                    <LayoutGrid className="h-3.5 w-3.5" aria-hidden="true" />
                    Loaded Questions View ({questions.length.toLocaleString()})
                  </button>
                )}
              </div>
              <span className="font-mono text-[11px] text-[#333333]">
                {autoAnalysis.fields.length} auto-detected field(s) · {autoAnalysis.totalRows.toLocaleString()} row(s)
              </span>
            </div>
          )}

          {editMode === 'auto-table' && autoAnalysis ? (
            <AutoDataTableView
              analysis={autoAnalysis}
              onUpdateCell={handleAutoTableUpdateCell}
              onAddRow={handleAutoTableAddRow}
              onAddColumn={handleAutoTableAddColumn}
              onDeleteRow={handleAutoTableDeleteRow}
              onLoadQuestions={autoAnalysis.questionDetection.detected ? handleLoadQuestionsView : undefined}
            />
          ) : editMode === 'questions' ? (
            <div className="db-panel overflow-hidden">
              <div className="db-titlebar-muted flex flex-wrap items-center justify-between gap-2 px-3 py-1.5">
                <div>
                  <h3 className="text-xs font-bold">
                    Step 2: Loaded Questions — Search, Add, Edit Options, or Delete
                  </h3>
                </div>
                <span className="font-mono text-[11px] tabular-nums">
                  Showing {filteredQuestions.length.toLocaleString()} of {questions.length.toLocaleString()} ({schemaMode.kind})
                </span>
              </div>

              <div className="space-y-3 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setViewMode('cards')}
                      className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold ${
                        viewMode === 'cards' ? 'db-btn-primary' : 'db-btn'
                      }`}
                    >
                      <LayoutGrid className="h-3.5 w-3.5" aria-hidden="true" />
                      Cards
                    </button>
                    <button
                      type="button"
                      onClick={() => setViewMode('table')}
                      className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold ${
                        viewMode === 'table' ? 'db-btn-primary' : 'db-btn'
                      }`}
                    >
                      <Table2 className="h-3.5 w-3.5" aria-hidden="true" />
                      Table
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => setEditingModalQuestion('new')}
                    className="db-btn-primary inline-flex items-center gap-1.5 px-3 py-1 text-xs font-bold"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    Add Question
                  </button>
                </div>

                <div className="grid gap-2 sm:grid-cols-4">
                  <div className="relative sm:col-span-2">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#404040]" aria-hidden="true" />
                    <input
                      type="search"
                      value={searchQuery}
                      onChange={(e) => {
                        setSearchQuery(e.target.value);
                        setPage(1);
                      }}
                      placeholder="Search by ID, question text, chapter, or option..."
                      className="db-input w-full py-1.5 pl-8 pr-2.5 text-xs"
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
                      className="db-input px-2 py-1.5 text-xs"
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
                    className="db-input px-2 py-1.5 text-xs"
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
                  <div className="db-sunken p-6 text-center text-xs text-[#404040]">
                    No matching questions found. Try clearing filters or click "+ Add Question".
                  </div>
                ) : viewMode === 'table' ? (
                  <QuestionTableView
                    items={pageItems}
                    sortBy={sortBy}
                    sortDir={sortDir}
                    onSort={(field) => {
                      if (sortBy === field) {
                        setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
                      } else {
                        setSortBy(field);
                        setSortDir('asc');
                      }
                      setPage(1);
                    }}
                    onEdit={(q) => setEditingModalQuestion(q)}
                    onDelete={(q) => handleDeleteQuestion(q)}
                  />
                ) : (
                  <div className="space-y-3">
                    {pageItems.map((q) => {
                      const opts = Array.isArray(q.options) ? q.options : [];
                      const ansStr = Array.isArray(q.answer) ? q.answer.join(', ') : String(q.answer ?? '');
                      return (
                        <div
                          key={String(q.id)}
                          className="db-panel overflow-hidden text-xs"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#808080] bg-[#C6C2B8] px-3 py-1.5">
                            <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-[#222222]">
                              <span className="border border-[#808080] bg-white px-1.5 py-0.5 font-bold text-black">
                                {String(q.id)}
                              </span>
                              {q.exam && <span className="font-bold uppercase text-[#000080]">{q.exam}</span>}
                              <span className="font-semibold">{q.subject}</span>
                              {q.chapter_no && <span>· {q.chapter_no}</span>}
                              {q.chapter && <span>· {q.chapter}</span>}
                            </div>

                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                onClick={() => setEditingModalQuestion(q)}
                                className="db-btn inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold"
                              >
                                <Edit3 className="h-3 w-3" aria-hidden="true" />
                                Edit Qn / Options
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteQuestion(q)}
                                className="db-btn inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold text-[#800000]"
                              >
                                <Trash2 className="h-3 w-3" aria-hidden="true" />
                                Delete
                              </button>
                            </div>
                          </div>

                          <div className="p-3 space-y-2">
                            <div className="db-sunken p-2.5 text-sm font-medium text-black">
                              <MathText text={q.question || '(Empty question prompt)'} />
                            </div>

                            {opts.length > 0 && (
                              <div className="grid gap-1.5 sm:grid-cols-2">
                                {opts.map((opt, idx) => {
                                  const txt = optionText(opt);
                                  const isCorrect = ansStr !== '' && txt.trim() === ansStr.trim();
                                  return (
                                    <div
                                      key={idx}
                                      className={`border px-2.5 py-1.5 text-xs ${
                                        isCorrect
                                          ? 'border-[#000080] bg-[#DCE8FA] text-black font-bold'
                                          : 'border-[#808080] bg-white text-black'
                                      }`}
                                    >
                                      <span className="mr-1.5 font-mono text-[11px] font-bold">
                                        {String.fromCharCode(65 + idx)}.
                                      </span>
                                      <MathText text={txt} />
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {totalPages > 1 && (
                  <div className="flex items-center justify-between border-t border-[#808080] pt-2.5 text-xs font-medium text-black">
                    <span className="font-mono">
                      Page {safePage} of {totalPages.toLocaleString()}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={safePage <= 1}
                        onClick={() => setPage((p) => Math.max(1, p - 1))}
                        className="db-btn inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold"
                      >
                        <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                        Prev
                      </button>
                      <button
                        type="button"
                        disabled={safePage >= totalPages}
                        onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                        className="db-btn inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold"
                      >
                        Next
                        <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="db-panel overflow-hidden">
              <div className="db-titlebar-muted flex items-center justify-between gap-2 px-3 py-1.5">
                <h3 className="text-xs font-bold">
                  Step 2: Edit Decrypted Payload
                </h3>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      void tryAutoEncryptAndStage({
                        plaintextJsonText: editedRawText,
                        summaryLabel: 'Applied raw text edit.',
                        defaultCommitMsg: `vault: update ${encPath}`,
                      });
                    }}
                    className="db-btn-primary px-2.5 py-0.5 text-[11px] font-bold"
                  >
                    Apply &amp; Stage
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEditedRawText(originalRawText);
                      invalidateVerification();
                    }}
                    className="db-btn px-2.5 py-0.5 text-[11px] font-semibold"
                  >
                    Reset
                  </button>
                </div>
              </div>
              <div className="p-3">
                <textarea
                  rows={14}
                  value={editedRawText}
                  onChange={(e) => {
                    setEditedRawText(e.target.value);
                    invalidateVerification();
                  }}
                  spellCheck={false}
                  className="db-sunken w-full bg-white p-3 font-mono text-xs leading-relaxed text-black focus:outline-none"
                />
              </div>
            </div>
          )}

          {/* Step 3: Re-Encrypt, Verify Decrypt & Push */}
          <div className="db-panel overflow-hidden text-xs">
            <div className="db-titlebar-muted flex items-center gap-2 px-3 py-1.5 font-bold">
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              Step 3: Re-Encrypt &amp; Verify Decrypt Before Pushing
            </div>

            <div className="space-y-3 p-3.5">
              <div className="grid gap-3 sm:grid-cols-3">
                <div>
                  <label htmlFor="enc-next-ver" className="block font-bold text-black">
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
                    className="db-input mt-1 w-full px-2.5 py-1.5 font-mono"
                  />
                </div>
                <div>
                  <label htmlFor="enc-next-comp" className="block font-bold text-black">
                    Compression
                  </label>
                  <select
                    id="enc-next-comp"
                    value={compression}
                    onChange={(e) => {
                      setCompression(e.target.value as BankCompression);
                      invalidateVerification();
                    }}
                    className="db-input mt-1 w-full px-2.5 py-1.5"
                  >
                    <option value="gzip">gzip (Recommended)</option>
                    <option value="none">none</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="enc-rekey" className="block font-bold text-black">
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
                    className="db-input mt-1 w-full px-2.5 py-1.5 font-mono"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleReencryptAndVerify()}
                  className="db-btn-primary inline-flex items-center gap-1.5 px-4 py-1.5 font-bold"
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
                        className="db-btn inline-flex items-center gap-1.5 px-3 py-1.5 font-semibold"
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
                      className="db-btn inline-flex items-center gap-1 px-2.5 py-1.5 font-semibold"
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
                      className="db-btn inline-flex items-center gap-1 px-2.5 py-1.5 font-semibold"
                    >
                      <Download className="h-3.5 w-3.5" aria-hidden="true" />
                      {getFileName(manifestPath) || 'manifest.json'}
                    </button>
                  </>
                )}
              </div>

              {reencryptedBundle && roundTripVerify && (
                <div className="db-sunken space-y-2.5 border-[#000080] bg-white p-3 text-black">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[#000080]">
                    <span className="inline-flex items-center gap-1.5 font-bold">
                      <ShieldCheck className="h-4 w-4 text-[#000080]" aria-hidden="true" />
                      Round-Trip Decrypt Passed — Safe to Push
                    </span>
                    <span className="font-mono text-[11px] text-black">
                      {formatBytes(roundTripVerify.plaintextBytes)} -&gt; {formatBytes(roundTripVerify.ciphertextBytes)}
                    </span>
                  </div>
                  <div className="grid gap-1 font-mono text-[11px] sm:grid-cols-2">
                    <div>[OK] Ciphertext SHA-256: {roundTripVerify.ciphertextSha256.slice(0, 16)}...</div>
                    <div>[OK] Plaintext SHA-256: {roundTripVerify.plaintextSha256.slice(0, 16)}...</div>
                    <div>[OK] Manifest AAD verified</div>
                    <div>[OK] AES-256-GCM decrypt matches edited data</div>
                  </div>

                  {mode === 'github' && selectedRepo && (
                    reencryptedBundle.ciphertextBase64.length <= 2_800_000 ? (
                      <div className="flex flex-wrap items-center gap-2 border-t border-[#808080] pt-2">
                        <input
                          type="text"
                          value={commitMessage}
                          onChange={(e) => setCommitMessage(e.target.value)}
                          placeholder="Commit message"
                          aria-label="Commit message"
                          className="db-input min-w-[220px] flex-1 px-2.5 py-1 text-xs"
                        />
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleVerifyAndPushDirect()}
                          className="db-btn-primary inline-flex items-center gap-1.5 px-3.5 py-1 font-bold"
                        >
                          <FolderGit2 className="h-3.5 w-3.5" aria-hidden="true" />
                          Push Verified .enc + manifest.json to GitHub
                        </button>
                      </div>
                    ) : (
                      <div className="border-t border-[#808080] pt-2 text-[11px]">
                        This verified `.enc` is {formatBytes(roundTripVerify.ciphertextBytes)} (above Vercel's ~2.8 MB API push cap). Download both files above and push them to your repo with Git.
                      </div>
                    )
                  )}
                </div>
              )}
            </div>
          </div>
        </>
      )}

      {editingModalQuestion !== null && (
        <QuestionEditorModal
          initialQuestion={editingModalQuestion === 'new' ? null : editingModalQuestion}
          facets={editorFacets}
          onSave={handleSaveQuestion}
          onClose={() => setEditingModalQuestion(null)}
        />
      )}
    </div>
  );
}
