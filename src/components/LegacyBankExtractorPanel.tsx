import { useEffect, useMemo, useState, type ChangeEvent } from 'react';
import {
  CheckCircle2,
  Database,
  Download,
  Eraser,
  Eye,
  EyeOff,
  FileArchive,
  FileCode2,
  FolderGit2,
  KeyRound,
  Lock,
  ShieldCheck,
  Sparkles,
  Upload,
} from 'lucide-react';
import {
  base64ToUint8Array,
  buildExtractedDatasetBundle,
  decryptLegacyEncryptedBank,
  encryptBankClientSide,
  generateRandomMasterKeyB64,
  normalizeLegacyBankUrl,
  parseLegacyEnvText,
  type DecryptedBankOutput,
  type EncryptedBankBundle,
  type ExtractedBundleFile,
  type ParsedLegacyEnvDb,
} from '../lib/legacyBankExtractor.ts';
import {
  githubClient,
  type RepoChangeInput,
  type RepoTreeItem,
} from '../lib/githubClient.ts';
import type { BankCompression, BankManifest, QuestionRecord } from '../shared/types.ts';

interface LegacyBankExtractorPanelProps {
  mode: 'github' | 'sandbox';
  selectedRepo: { owner: string; repo: string } | null;
  activeBranch: string;
  repoFiles: RepoTreeItem[];
  fileContents: Record<string, string>;
  serverDatabases: Array<{ id: string; githubUrl: string }>;
  bankUnlocked: boolean;
  onExtractUnlockedBank?: () => Promise<{ rawPayload: unknown; questions: QuestionRecord[]; bankVersion?: string }>;
  onStageFilesToGitDb: (changes: RepoChangeInput[], openPath?: string, notice?: string) => void;
}

type ExtractorSubMode = 'decrypt' | 'encrypt';
type DecryptSourceKind = 'url' | 'repo' | 'upload';

function downloadTextFile(filename: string, content: string, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function downloadBinaryFile(filename: string, bytes: Uint8Array) {
  const copy = new Uint8Array(bytes);
  const blob = new Blob([copy.buffer], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function LegacyBankExtractorPanel({
  mode,
  selectedRepo,
  activeBranch,
  repoFiles,
  fileContents,
  serverDatabases,
  bankUnlocked,
  onExtractUnlockedBank,
  onStageFilesToGitDb,
}: LegacyBankExtractorPanelProps) {
  const [subMode, setSubMode] = useState<ExtractorSubMode>('decrypt');

  // Sensitivity note: all secrets below live strictly in React component state (never localStorage/server)
  const [envText, setEnvText] = useState('');
  const [masterKeyB64, setMasterKeyB64] = useState('');
  const [keyringJson, setKeyringJson] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [parsedDbs, setParsedDbs] = useState<ParsedLegacyEnvDb[]>([]);
  const [envWarnings, setEnvWarnings] = useState<string[]>([]);

  const [sourceKind, setSourceKind] = useState<DecryptSourceKind>('url');
  const [sourceUrl, setSourceUrl] = useState('');

  // Repo encrypted source selection
  const encRepoFiles = useMemo(
    () => repoFiles.filter((f) => f.path.toLowerCase().endsWith('.enc')),
    [repoFiles],
  );
  const manifestRepoFiles = useMemo(
    () => repoFiles.filter((f) => f.path.toLowerCase().endsWith('manifest.json')),
    [repoFiles],
  );
  const [repoEncPath, setRepoEncPath] = useState('');
  const [repoManifestPath, setRepoManifestPath] = useState('');

  // Local uploaded manifest.json + bank.enc
  const [uploadedManifestFile, setUploadedManifestFile] = useState<File | null>(null);
  const [uploadedEncFile, setUploadedEncFile] = useState<File | null>(null);

  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const [decrypted, setDecrypted] = useState<DecryptedBankOutput | null>(null);
  const [exportBaseName, setExportBaseName] = useState('extracted_bank');
  const [splitBySubject, setSplitBySubject] = useState(false);
  const [previewIdx, setPreviewIdx] = useState(0);

  // Re-encryption tab state
  const jsonSourceOptions = useMemo(
    () => repoFiles.filter((f) => f.format === 'json' && !f.path.toLowerCase().endsWith('manifest.json')),
    [repoFiles],
  );
  const [encryptSourcePath, setEncryptSourcePath] = useState('');
  const [encryptRawJson, setEncryptRawJson] = useState('');
  const [encryptVersion, setEncryptVersion] = useState(() => new Date().toISOString().slice(0, 10));
  const [encryptCompression, setEncryptCompression] = useState<BankCompression>('gzip');
  const [encryptOutDir, setEncryptOutDir] = useState('dist-bank');
  const [encryptResult, setEncryptResult] = useState<EncryptedBankBundle | null>(null);

  // Wipe secret inputs automatically when leaving the view
  useEffect(() => {
    return () => {
      setEnvText('');
      setMasterKeyB64('');
      setKeyringJson('');
    };
  }, []);

  useEffect(() => {
    if (encRepoFiles.length > 0 && !repoEncPath) {
      setRepoEncPath(encRepoFiles[0].path);
    }
    if (manifestRepoFiles.length > 0 && !repoManifestPath) {
      setRepoManifestPath(manifestRepoFiles[0].path);
    }
  }, [encRepoFiles, manifestRepoFiles, repoEncPath, repoManifestPath]);

  useEffect(() => {
    if (!sourceUrl && serverDatabases.length > 0) {
      setSourceUrl(serverDatabases[0].githubUrl);
    }
  }, [serverDatabases, sourceUrl]);

  useEffect(() => {
    if (jsonSourceOptions.length > 0 && !encryptSourcePath) {
      setEncryptSourcePath(jsonSourceOptions[0].path);
    }
  }, [jsonSourceOptions, encryptSourcePath]);

  const combinedDatabaseChoices = useMemo(() => {
    const out: Array<{ id: string; url: string; origin: string }> = [];
    const seen = new Set<string>();
    for (const db of parsedDbs) {
      if (!seen.has(db.url)) {
        seen.add(db.url);
        out.push({ id: db.id, url: db.url, origin: 'old .env' });
      }
    }
    for (const db of serverDatabases) {
      if (db.githubUrl && !seen.has(db.githubUrl)) {
        seen.add(db.githubUrl);
        out.push({ id: db.id, url: db.githubUrl, origin: 'server env' });
      }
    }
    return out;
  }, [parsedDbs, serverDatabases]);

  const extractedFiles: ExtractedBundleFile[] = useMemo(() => {
    if (!decrypted) return [];
    return buildExtractedDatasetBundle({
      rawPayload: decrypted.rawPayload,
      questions: decrypted.questions,
      bankVersion: decrypted.manifest.bankVersion,
      baseName: exportBaseName,
      splitBySubject,
    });
  }, [decrypted, exportBaseName, splitBySubject]);

  function handleClearSecrets() {
    setEnvText('');
    setMasterKeyB64('');
    setKeyringJson('');
    setParsedDbs([]);
    setEnvWarnings([]);
    setStatusMsg('Cleared pasted .env text and encryption keys from browser memory.');
  }

  function applyParsedEnv(raw: string) {
    setErrorMsg(null);
    const parsed = parseLegacyEnvText(raw);
    setParsedDbs(parsed.databases);
    setEnvWarnings(parsed.warnings);
    if (parsed.masterKeyB64) setMasterKeyB64(parsed.masterKeyB64);
    if (Object.keys(parsed.keyring).length > 0) {
      setKeyringJson(JSON.stringify(parsed.keyring, null, 2));
    }
    if (parsed.databases.length > 0) {
      setSourceUrl(parsed.databases[0].url);
      setSourceKind('url');
    }
    const summaryParts = [
      `${parsed.databases.length} database URL(s)`,
      parsed.masterKeyB64 ? 'BANK_MASTER_KEY_B64' : null,
      Object.keys(parsed.keyring).length > 0
        ? `${Object.keys(parsed.keyring).length} keyring key(s)`
        : null,
    ].filter(Boolean);
    setStatusMsg(
      summaryParts.length > 0
        ? `Parsed locally: ${summaryParts.join(', ')}.`
        : 'No database URLs or encryption keys found in the pasted .env text.',
    );
  }

  function parseKeyringState(): Record<string, string> {
    if (!keyringJson.trim()) return {};
    const parsed = JSON.parse(keyringJson) as Record<string, string>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('BANK_KEYRING_JSON must be a JSON object mapping version -> base64 key.');
    }
    return parsed;
  }

  async function handleDecryptSource() {
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const keyring = parseKeyringState();
      if (!masterKeyB64.trim() && Object.keys(keyring).length === 0) {
        throw new Error('Provide BANK_MASTER_KEY_B64 or BANK_KEYRING_JSON from your old .env.');
      }

      let manifest: BankManifest;
      let ciphertextBuffer: ArrayBuffer | Uint8Array;

      if (sourceKind === 'url') {
        const base = normalizeLegacyBankUrl(sourceUrl);
        if (!base) {
          throw new Error('Enter your old GITHUB_BANK_URL or choose one from your parsed .env.');
        }
        const manifestResp = await fetch(`${base}/manifest.json`, { cache: 'no-cache' });
        if (!manifestResp.ok) {
          throw new Error(`Could not fetch ${base}/manifest.json (HTTP ${manifestResp.status}).`);
        }
        manifest = (await manifestResp.json()) as BankManifest;
        const encFileName = manifest.encryptedFileName || 'bank.enc';
        const encResp = await fetch(`${base}/${encFileName}`, { cache: 'default' });
        if (!encResp.ok) {
          throw new Error(`Could not fetch ${base}/${encFileName} (HTTP ${encResp.status}).`);
        }
        ciphertextBuffer = await encResp.arrayBuffer();
      } else if (sourceKind === 'repo') {
        if (mode !== 'github' || !selectedRepo) {
          throw new Error('Connect a GitHub repository first.');
        }
        if (!repoManifestPath || !repoEncPath) {
          throw new Error('Select both manifest.json and the .enc file from the repository.');
        }
        const [manifestFile, encFile] = await Promise.all([
          githubClient.readFile(selectedRepo.owner, selectedRepo.repo, activeBranch, repoManifestPath, 'utf8'),
          githubClient.readFile(selectedRepo.owner, selectedRepo.repo, activeBranch, repoEncPath, 'base64'),
        ]);
        manifest = JSON.parse(manifestFile.content) as BankManifest;
        ciphertextBuffer = base64ToUint8Array(encFile.content);
      } else {
        if (!uploadedManifestFile || !uploadedEncFile) {
          throw new Error('Select both local manifest.json and bank.enc files.');
        }
        manifest = JSON.parse(await uploadedManifestFile.text()) as BankManifest;
        ciphertextBuffer = await uploadedEncFile.arrayBuffer();
      }

      const result = await decryptLegacyEncryptedBank({
        manifest,
        ciphertextBuffer,
        masterKeyB64,
        keyring,
      });

      setDecrypted(result);
      setPreviewIdx(0);
      setStatusMsg(
        `Verified & decrypted ${result.questions.length} records (bankVersion: ${result.manifest.bankVersion}).`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Decryption failed.');
    } finally {
      setBusy(false);
    }
  }

  async function handleExtractFromUnlockedSession() {
    if (!onExtractUnlockedBank) return;
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const exported = await onExtractUnlockedBank();
      const jsonText = JSON.stringify(exported.rawPayload ?? exported.questions, null, 2);
      setDecrypted({
        manifest: {
          formatVersion: 1,
          bankVersion: exported.bankVersion || 'unlocked-session',
          algorithm: 'AES-256-GCM',
          compression: 'gzip',
          ivB64: '',
          aad: '',
          plaintextSha256: '',
          ciphertextSha256: '',
          plaintextBytes: jsonText.length,
          ciphertextBytes: 0,
          questionCount: exported.questions.length,
          releasedAt: new Date().toISOString(),
        },
        rawPayload: exported.rawPayload ?? exported.questions,
        plaintextJsonText: jsonText,
        questions: exported.questions,
      });
      setPreviewIdx(0);
      setStatusMsg(
        `Extracted ${exported.questions.length} records from active 42-hour VaultBank session (server master key remained protected).`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to extract unlocked session.');
    } finally {
      setBusy(false);
    }
  }

  function handleImportExtractedToGitDb() {
    if (extractedFiles.length === 0) return;
    const changes: RepoChangeInput[] = extractedFiles.map((f) => ({
      path: f.path,
      action: 'upsert',
      content: f.content,
      encoding: 'utf8',
    }));
    const firstTable = extractedFiles.find((f) => f.path.startsWith('tables/') && f.format === 'json');
    onStageFilesToGitDb(
      changes,
      firstTable?.path || extractedFiles[0].path,
      `Imported ${extractedFiles.length} extracted file(s) (${decrypted?.questions.length ?? 0} records) into Git Database.`,
    );
  }

  async function handleRunClientEncrypt() {
    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      let jsonToEncrypt = encryptRawJson.trim();
      if (!jsonToEncrypt && encryptSourcePath) {
        if (fileContents[encryptSourcePath] !== undefined) {
          jsonToEncrypt = fileContents[encryptSourcePath];
        } else if (mode === 'github' && selectedRepo) {
          const loaded = await githubClient.readFile(
            selectedRepo.owner,
            selectedRepo.repo,
            activeBranch,
            encryptSourcePath,
            'utf8',
          );
          jsonToEncrypt = loaded.content;
        }
      }

      if (!jsonToEncrypt) {
        throw new Error('Select a JSON table or paste/upload JSON content to encrypt.');
      }
      if (!masterKeyB64.trim()) {
        throw new Error('Provide a 256-bit BANK_MASTER_KEY_B64 (or generate one).');
      }

      const bundle = await encryptBankClientSide({
        plaintextJsonText: jsonToEncrypt,
        masterKeyB64,
        bankVersion: encryptVersion,
        compression: encryptCompression,
      });
      setEncryptResult(bundle);
      setStatusMsg(
        `Encrypted ${bundle.manifest.questionCount} records with AES-256-GCM (${bundle.manifest.compression}).`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Encryption failed.');
    } finally {
      setBusy(false);
    }
  }

  function handleStageEncryptedBundle() {
    if (!encryptResult) return;
    if (encryptResult.ciphertextBase64.length > 2_800_000) {
      setErrorMsg(
        'Encrypted bundle exceeds the ~2.8 MB serverless commit limit. Download bank.enc and manifest.json and push them directly with Git.',
      );
      return;
    }
    const dir = encryptOutDir.trim().replace(/^\/+|\/+$/g, '');
    const prefix = dir ? `${dir}/` : '';
    onStageFilesToGitDb(
      [
        {
          path: `${prefix}manifest.json`,
          action: 'upsert',
          content: encryptResult.manifestJsonText,
          encoding: 'utf8',
        },
        {
          path: `${prefix}${encryptResult.manifest.encryptedFileName || 'bank.enc'}`,
          action: 'upsert',
          content: encryptResult.ciphertextBase64,
          encoding: 'base64',
        },
      ],
      `${prefix}manifest.json`,
      `Staged encrypted ${prefix}bank.enc + manifest.json (${encryptResult.manifest.bankVersion}) for Git commit.`,
    );
  }

  const activePreviewFile = extractedFiles[previewIdx] || extractedFiles[0] || null;

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-sky-600" aria-hidden="true" />
              <h2 className="text-base font-semibold text-slate-900">
                Extract Old Encrypted Database & AES-256-GCM Tooling
              </h2>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-slate-600">
              Extract legacy <code className="font-mono">bank.enc</code> +{' '}
              <code className="font-mono">manifest.json</code> databases using your old{' '}
              <code className="font-mono">.env</code> (<code className="font-mono">GITHUB_BANK_URL</code>,{' '}
              <code className="font-mono">GITHUB_DATABASES_JSON</code>,{' '}
              <code className="font-mono">BANK_MASTER_KEY_B64</code>,{' '}
              <code className="font-mono">BANK_KEYRING_JSON</code>) into JSON, CSV, and SQL — or
              re-encrypt tables back into <code className="font-mono">bank.enc</code>.
            </p>
          </div>

          <div className="flex items-center gap-2">
            {(envText || masterKeyB64 || keyringJson) && (
              <button
                type="button"
                onClick={handleClearSecrets}
                className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-100 whitespace-nowrap"
              >
                <Eraser className="h-3.5 w-3.5" aria-hidden="true" />
                Wipe Keys
              </button>
            )}
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50/70 px-3.5 py-2 text-xs text-emerald-900">
          <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-700" aria-hidden="true" />
          <span>
            Zero-upload browser cryptography: keys pasted from your old <code className="font-mono">.env</code>{' '}
            stay strictly in browser memory, never touch Vercel or external APIs, and are never stored in{' '}
            <code className="font-mono">localStorage</code>.
          </span>
        </div>

        <div className="mt-4 flex gap-1 rounded-lg bg-slate-100 p-1 w-fit">
          <button
            type="button"
            onClick={() => setSubMode('decrypt')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
              subMode === 'decrypt' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            <FileArchive className="h-3.5 w-3.5" aria-hidden="true" />
            Extract Old Encrypted DB
          </button>
          <button
            type="button"
            onClick={() => setSubMode('encrypt')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
              subMode === 'encrypt' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            <Lock className="h-3.5 w-3.5" aria-hidden="true" />
            Re-Encrypt to bank.enc
          </button>
        </div>
      </div>

      {statusMsg && (
        <div className="rounded-lg border border-sky-200 bg-sky-50 px-4 py-2.5 text-xs text-sky-900">
          {statusMsg}
        </div>
      )}

      {errorMsg && (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-xs text-red-800">
          {errorMsg}
        </div>
      )}

      {envWarnings.length > 0 && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-900">
          {envWarnings.map((w, i) => (
            <div key={i}>{w}</div>
          ))}
        </div>
      )}

      {/* Unlocked Session 1-Click Extract Banner */}
      {subMode === 'decrypt' && bankUnlocked && onExtractUnlockedBank && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-sky-200 bg-sky-50/70 px-5 py-3.5">
          <div>
            <div className="text-xs font-semibold text-slate-900">
              Active 42-Hour Question Bank Session Detected
            </div>
            <p className="mt-0.5 text-xs text-slate-600">
              You can extract the currently unlocked bank directly into JSON, CSV, and SQL without
              entering <code className="font-mono">BANK_MASTER_KEY_B64</code>.
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={handleExtractFromUnlockedSession}
            className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-sky-700 disabled:opacity-60 whitespace-nowrap"
          >
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            Extract Unlocked Session
          </button>
        </div>
      )}

      {/* Old .env + Keys Card */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-slate-900">
            1. Old <code className="font-mono text-xs">.env</code> Configuration & Master Key
          </h3>
          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50">
            <Upload className="h-3.5 w-3.5" aria-hidden="true" />
            Load .env File
            <input
              type="file"
              accept=".env,.txt,text/plain"
              className="hidden"
              onChange={(e: ChangeEvent<HTMLInputElement>) => {
                const f = e.target.files?.[0];
                if (!f) return;
                f.text().then((txt) => {
                  setEnvText(txt);
                  applyParsedEnv(txt);
                });
                e.target.value = '';
              }}
            />
          </label>
        </div>

        <div className="grid gap-3 lg:grid-cols-2">
          <div>
            <label htmlFor="legacy-env-paste" className="block text-xs font-medium text-slate-700">
              Paste Old <code className="font-mono">.env</code> Variables (Optional)
            </label>
            <textarea
              id="legacy-env-paste"
              value={envText}
              onChange={(e) => setEnvText(e.target.value)}
              rows={4}
              placeholder={'GITHUB_BANK_URL=https://raw.githubusercontent.com/org/repo/main\nBANK_MASTER_KEY_B64=...\nBANK_KEYRING_JSON={"2026.12.15":"..."}'}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 font-mono text-xs text-slate-900 focus:border-sky-600 focus:bg-white focus:outline-none"
            />
            <button
              type="button"
              onClick={() => applyParsedEnv(envText)}
              disabled={!envText.trim()}
              className="mt-2 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              Parse .env Locally
            </button>
          </div>

          <div className="space-y-3">
            <div>
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="legacy-master-key" className="block text-xs font-medium text-slate-700">
                  BANK_MASTER_KEY_B64 (256-bit Base64)
                </label>
                {subMode === 'encrypt' && (
                  <button
                    type="button"
                    onClick={() => setMasterKeyB64(generateRandomMasterKeyB64())}
                    className="text-[11px] font-medium text-sky-700 hover:underline"
                  >
                    Generate New Key
                  </button>
                )}
              </div>
              <div className="relative mt-1">
                <input
                  id="legacy-master-key"
                  type={showKey ? 'text' : 'password'}
                  value={masterKeyB64}
                  onChange={(e) => setMasterKeyB64(e.target.value)}
                  placeholder="32-byte base64 key"
                  className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-3 pr-9 font-mono text-xs text-slate-900 focus:border-sky-600 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowKey((v) => !v)}
                  aria-label={showKey ? 'Hide key' : 'Show key'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-800"
                >
                  {showKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                </button>
              </div>
            </div>

            {subMode === 'decrypt' && (
              <div>
                <label htmlFor="legacy-keyring" className="block text-xs font-medium text-slate-700">
                  BANK_KEYRING_JSON (Optional rotated version keys)
                </label>
                <textarea
                  id="legacy-keyring"
                  value={keyringJson}
                  onChange={(e) => setKeyringJson(e.target.value)}
                  rows={2}
                  placeholder='{"2026.12.01": "<base64>", "default": "<base64>"}'
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs text-slate-900 focus:border-sky-600 focus:outline-none"
                />
              </div>
            )}
          </div>
        </div>
      </div>

      {subMode === 'decrypt' ? (
        <>
          {/* Source & Decrypt Card */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
            <h3 className="text-sm font-semibold text-slate-900">
              2. Encrypted Bank Source (<code className="font-mono text-xs">manifest.json</code> +{' '}
              <code className="font-mono text-xs">bank.enc</code>)
            </h3>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setSourceKind('url')}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium ${
                  sourceKind === 'url'
                    ? 'border-slate-900 bg-slate-900 text-white'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <Database className="h-3.5 w-3.5" aria-hidden="true" />
                From GitHub URL / .env
              </button>
              <button
                type="button"
                onClick={() => setSourceKind('repo')}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium ${
                  sourceKind === 'repo'
                    ? 'border-slate-900 bg-slate-900 text-white'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <FolderGit2 className="h-3.5 w-3.5" aria-hidden="true" />
                From Connected Repo ({encRepoFiles.length} .enc)
              </button>
              <button
                type="button"
                onClick={() => setSourceKind('upload')}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium ${
                  sourceKind === 'upload'
                    ? 'border-slate-900 bg-slate-900 text-white'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                Upload Local Files
              </button>
            </div>

            {sourceKind === 'url' && (
              <div className="space-y-3">
                {combinedDatabaseChoices.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-medium text-slate-600">Detected Databases:</span>
                    {combinedDatabaseChoices.map((db) => (
                      <button
                        key={`${db.origin}-${db.url}`}
                        type="button"
                        onClick={() => setSourceUrl(db.url)}
                        className={`rounded-md border px-2.5 py-1 font-mono text-[11px] transition-colors ${
                          sourceUrl === db.url
                            ? 'border-sky-600 bg-sky-50 text-sky-900'
                            : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        {db.id} ({db.origin})
                      </button>
                    ))}
                  </div>
                )}

                <div>
                  <label htmlFor="legacy-source-url" className="block text-xs font-medium text-slate-700">
                    GITHUB_BANK_URL (Raw GitHub, jsDelivr, or /demo-bank)
                  </label>
                  <input
                    id="legacy-source-url"
                    type="text"
                    value={sourceUrl}
                    onChange={(e) => setSourceUrl(e.target.value)}
                    placeholder="https://raw.githubusercontent.com/org/repo/main"
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:border-sky-600 focus:outline-none"
                  />
                </div>
              </div>
            )}

            {sourceKind === 'repo' && (
              <div className="grid gap-3 sm:grid-cols-2">
                {mode !== 'github' || !selectedRepo ? (
                  <div className="sm:col-span-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
                    Connect and select a GitHub repository in the sidebar to decrypt private or public{' '}
                    <code className="font-mono">.enc</code> files directly from Git.
                  </div>
                ) : (
                  <>
                    <div>
                      <label htmlFor="repo-manifest-path" className="block text-xs font-medium text-slate-700">
                        Manifest File
                      </label>
                      <select
                        id="repo-manifest-path"
                        value={repoManifestPath}
                        onChange={(e) => setRepoManifestPath(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs"
                      >
                        {manifestRepoFiles.map((f) => (
                          <option key={f.path} value={f.path}>
                            {f.path}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label htmlFor="repo-enc-path" className="block text-xs font-medium text-slate-700">
                        Encrypted Binary (.enc)
                      </label>
                      <select
                        id="repo-enc-path"
                        value={repoEncPath}
                        onChange={(e) => setRepoEncPath(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs"
                      >
                        {encRepoFiles.map((f) => (
                          <option key={f.path} value={f.path}>
                            {f.path}
                          </option>
                        ))}
                      </select>
                    </div>
                  </>
                )}
              </div>
            )}

            {sourceKind === 'upload' && (
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="local-manifest-file" className="block text-xs font-medium text-slate-700">
                    Local manifest.json
                  </label>
                  <input
                    id="local-manifest-file"
                    type="file"
                    accept=".json,application/json"
                    onChange={(e) => setUploadedManifestFile(e.target.files?.[0] || null)}
                    className="mt-1 block w-full text-xs text-slate-700 file:mr-3 file:rounded-md file:border file:border-slate-300 file:bg-white file:px-3 file:py-1.5 file:text-xs file:font-medium"
                  />
                </div>
                <div>
                  <label htmlFor="local-enc-file" className="block text-xs font-medium text-slate-700">
                    Local bank.enc
                  </label>
                  <input
                    id="local-enc-file"
                    type="file"
                    accept=".enc,application/octet-stream"
                    onChange={(e) => setUploadedEncFile(e.target.files?.[0] || null)}
                    className="mt-1 block w-full text-xs text-slate-700 file:mr-3 file:rounded-md file:border file:border-slate-300 file:bg-white file:px-3 file:py-1.5 file:text-xs file:font-medium"
                  />
                </div>
              </div>
            )}

            <button
              type="button"
              disabled={busy}
              onClick={handleDecryptSource}
              className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-60"
            >
              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
              {busy ? 'Verifying & Decrypting...' : 'Verify SHA-256 & Decrypt Database'}
            </button>
          </div>

          {/* Decrypted Export & Import Panel */}
          {decrypted && (
            <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">
                    3. Extracted Database Output ({decrypted.questions.length} records)
                  </h3>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Version <code className="font-mono text-slate-700">{decrypted.manifest.bankVersion}</code> ·{' '}
                    Compression <code className="font-mono text-slate-700">{decrypted.manifest.compression}</code> ·
                    Original nested structure & tabular formats ready.
                  </p>
                </div>

                <button
                  type="button"
                  onClick={handleImportExtractedToGitDb}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-4 py-2 text-xs font-medium text-white hover:bg-sky-700 whitespace-nowrap"
                >
                  <FileCode2 className="h-3.5 w-3.5" aria-hidden="true" />
                  Import All into Git Database ({extractedFiles.length} files)
                </button>
              </div>

              <div className="flex flex-wrap items-end gap-4 border-y border-slate-100 py-3">
                <div>
                  <label htmlFor="export-base-name" className="block text-xs font-medium text-slate-700">
                    Target Table / Filename Slug
                  </label>
                  <input
                    id="export-base-name"
                    type="text"
                    value={exportBaseName}
                    onChange={(e) => setExportBaseName(e.target.value)}
                    className="mt-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs"
                  />
                </div>
                <label className="flex items-center gap-2 pb-1.5 text-xs text-slate-700">
                  <input
                    type="checkbox"
                    checked={splitBySubject}
                    onChange={(e) => setSplitBySubject(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  Also split into per-subject JSON & CSV tables
                </label>
              </div>

              {/* Generated File Tabs & Download */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap gap-1.5">
                  {extractedFiles.map((f, idx) => (
                    <button
                      key={f.path}
                      type="button"
                      onClick={() => setPreviewIdx(idx)}
                      className={`rounded-md border px-2.5 py-1 font-mono text-[11px] ${
                        idx === previewIdx
                          ? 'border-slate-900 bg-slate-900 text-white'
                          : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      {f.path}
                    </button>
                  ))}
                </div>
                {activePreviewFile && (
                  <button
                    type="button"
                    onClick={() =>
                      downloadTextFile(
                        activePreviewFile.path.split('/').pop() || 'export.txt',
                        activePreviewFile.content,
                      )
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    Download {activePreviewFile.path.split('/').pop()}
                  </button>
                )}
              </div>

              {activePreviewFile && (
                <pre className="max-h-72 overflow-auto rounded-lg border border-slate-200 bg-slate-900 p-3.5 font-mono text-[11px] leading-relaxed text-slate-100">
                  {activePreviewFile.content.slice(0, 6000)}
                  {activePreviewFile.content.length > 6000 ? '\n... (preview truncated)' : ''}
                </pre>
              )}
            </div>
          )}
        </>
      ) : (
        /* Re-Encrypt Panel */
        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <h3 className="text-sm font-semibold text-slate-900">
            2. Encrypt JSON Database into <code className="font-mono text-xs">bank.enc</code> +{' '}
            <code className="font-mono text-xs">manifest.json</code>
          </h3>

          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label htmlFor="enc-source-path" className="block text-xs font-medium text-slate-700">
                Source JSON File from Git Database
              </label>
              <select
                id="enc-source-path"
                value={encryptSourcePath}
                onChange={(e) => setEncryptSourcePath(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs"
              >
                <option value="">-- Paste or Upload JSON below --</option>
                {jsonSourceOptions.map((f) => (
                  <option key={f.path} value={f.path}>
                    {f.path}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="enc-version" className="block text-xs font-medium text-slate-700">
                Bank Version
              </label>
              <input
                id="enc-version"
                type="text"
                value={encryptVersion}
                onChange={(e) => setEncryptVersion(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs"
              />
            </div>

            <div>
              <label htmlFor="enc-compression" className="block text-xs font-medium text-slate-700">
                Compression
              </label>
              <select
                id="enc-compression"
                value={encryptCompression}
                onChange={(e) => setEncryptCompression(e.target.value as BankCompression)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
              >
                <option value="gzip">gzip (Recommended)</option>
                <option value="none">none (Uncompressed)</option>
              </select>
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="enc-raw-json" className="block text-xs font-medium text-slate-700">
                Optional Custom JSON Override (or leave blank to encrypt selected workspace JSON)
              </label>
              <label className="cursor-pointer text-xs font-medium text-sky-700 hover:underline">
                Upload .json
                <input
                  type="file"
                  accept=".json,application/json"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    f.text().then((txt) => setEncryptRawJson(txt));
                    e.target.value = '';
                  }}
                />
              </label>
            </div>
            <textarea
              id="enc-raw-json"
              value={encryptRawJson}
              onChange={(e) => setEncryptRawJson(e.target.value)}
              rows={4}
              placeholder="Leave blank to encrypt the selected Git Database JSON table..."
              className="mt-1 w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 font-mono text-xs focus:border-sky-600 focus:bg-white focus:outline-none"
            />
          </div>

          <button
            type="button"
            disabled={busy}
            onClick={handleRunClientEncrypt}
            className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-60"
          >
            <Lock className="h-3.5 w-3.5" aria-hidden="true" />
            {busy ? 'Encrypting...' : 'Encrypt with AES-256-GCM'}
          </button>

          {encryptResult && (
            <div className="space-y-3 rounded-lg border border-emerald-200 bg-emerald-50/70 p-4 text-xs text-emerald-950">
              <div className="font-semibold">
                Encrypted Ready · {encryptResult.manifest.questionCount} records ·{' '}
                {encryptResult.manifest.ciphertextBytes} bytes
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    downloadBinaryFile(
                      encryptResult.manifest.encryptedFileName || 'bank.enc',
                      encryptResult.ciphertextBytes,
                    )
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-medium text-slate-800 hover:bg-slate-50"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  Download bank.enc
                </button>
                <button
                  type="button"
                  onClick={() =>
                    downloadTextFile(
                      'manifest.json',
                      encryptResult.manifestJsonText,
                      'application/json',
                    )
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-medium text-slate-800 hover:bg-slate-50"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  Download manifest.json
                </button>

                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={encryptOutDir}
                    onChange={(e) => setEncryptOutDir(e.target.value)}
                    aria-label="Target folder inside repository"
                    placeholder="dist-bank"
                    className="w-28 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900"
                  />
                  <button
                    type="button"
                    onClick={handleStageEncryptedBundle}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 font-medium text-white hover:bg-sky-700"
                  >
                    <FolderGit2 className="h-3.5 w-3.5" aria-hidden="true" />
                    Stage to Git Database
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
