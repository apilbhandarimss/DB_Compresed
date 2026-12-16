import { useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent, type KeyboardEvent } from 'react';
import {
  CheckCircle2,
  Database,
  Download,
  Eye,
  EyeOff,
  FileText,
  FolderGit2,
  GitCommitHorizontal,
  KeyRound,
  Lock,
  Play,
  Save,
  ShieldCheck,
  Terminal,
  Unlock,
  Upload,
} from 'lucide-react';
import { normalizeSourceBaseUrl } from '../lib/bankManager.ts';
import { githubClient, type RepoSummary, type RepoTreeItem } from '../lib/githubClient.ts';
import {
  parseLegacyEnvText,
  type EncryptedBankBundle,
  type RoundTripVerifyResult,
} from '../lib/legacyBankExtractor.ts';
import { pickPairedManifestPath, sanitizeSqlTableName } from '../lib/sqlDatasetCodec.ts';
import type { SqlExecutionResult, SqlTableState } from '../lib/sqlEngine.ts';
import type { BankCompression, BankManifest, SetupStatusResponse } from '../shared/types.ts';
import type { HostedDirectUnlockRequest } from './HostedBankEncPanel.tsx';

export const SQL_ALL_TABLES_TARGET = '__all__';
export const SQL_EXTERNAL_ENC_TARGET = '__external_url__.enc';
export const SQL_LOCAL_ENC_TARGET = '__local_file__.enc';
export const SQL_HOSTED_ENC_TARGET = '__hosted_server_bank__.enc';

export interface DecryptedEncSqlEntry {
  targetPath: string;
  tableName: string;
  manifestPath: string;
  manifest: BankManifest;
  masterKeyB64: string;
  rawPayload: unknown;
  rowCount: number;
  columns: string[];
  dirtyCount: number;
  nextVersion: string;
  compression: BankCompression;
  reencryptedBundle: EncryptedBankBundle | null;
  roundTripVerify: RoundTripVerifyResult | null;
}

export interface SqlTargetOption {
  path: string;
  label: string;
  kind: 'all' | 'hosted-enc' | 'repo-enc' | 'external-enc' | 'local-enc' | 'json' | 'csv';
  tableName?: string;
  unlocked?: boolean;
  rowCount?: number;
  dirtyCount?: number;
}

interface SqlConsoleViewProps {
  tables: SqlTableState[];
  targetPath: string;
  onChangeTargetPath: (nextPath: string) => void;
  targetOptions: SqlTargetOption[];
  loadingTargetFile?: boolean;
  stagedCount: number;
  committing: boolean;
  mode: 'github' | 'sandbox';
  selectedRepo: { owner: string; repo: string } | null;
  activeBranch: string;
  repoFiles: RepoTreeItem[];
  fileContents: Record<string, string>;
  stagedChanges: Record<string, { content?: string }>;
  // Encrypted .enc support
  decryptedEncMap: Record<string, DecryptedEncSqlEntry>;
  hostedBankInfo?: {
    setupStatus: SetupStatusResponse | null;
    unlocked: boolean;
    dirtyEdits: number;
    sourceUrl: string;
    serverDatabases: Array<{ id: string; githubUrl: string }>;
    cachedManifest: BankManifest | null;
    onUnlockPassphrase: (userId: string, passphrase: string) => Promise<void>;
    onDirectMasterKeyUnlock: (req: HostedDirectUnlockRequest) => Promise<void>;
    onOpenSaveEncryptedModal: () => void;
    onLockSession: () => Promise<void>;
  };
  onDecryptEncTarget: (params: {
    targetPath: string;
    sourceKind: 'repo' | 'url' | 'local';
    manifestPath: string;
    externalUrl: string;
    localEncBytes: Uint8Array | null;
    localManifestText: string;
    masterKeyB64: string;
    keyringJson: string;
  }) => Promise<DecryptedEncSqlEntry>;
  onLockEncTarget: (targetPath: string) => void;
  onReencryptEncTarget: (params: {
    targetPath: string;
    nextVersion: string;
    compression: BankCompression;
    masterKeyB64: string;
  }) => Promise<void>;
  onStageEncTarget: (targetPath: string) => void;
  onPushEncTargetToGithub: (targetPath: string, commitMessage: string) => Promise<void>;
  onDownloadEncTarget: (targetPath: string, which: 'enc' | 'manifest') => void;
  // SQL execution & saving
  onExecuteSql: (sqlText: string) => SqlExecutionResult[];
  onSaveSqlFile: (path: string, sqlText: string) => void;
  onCommitNow: (suggestedMessage: string) => Promise<void>;
}

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function SqlConsoleView({
  tables,
  targetPath,
  onChangeTargetPath,
  targetOptions,
  loadingTargetFile = false,
  stagedCount,
  committing,
  mode,
  selectedRepo,
  activeBranch,
  repoFiles,
  fileContents,
  stagedChanges,
  decryptedEncMap,
  hostedBankInfo,
  onDecryptEncTarget,
  onLockEncTarget,
  onReencryptEncTarget,
  onStageEncTarget,
  onPushEncTargetToGithub,
  onDownloadEncTarget,
  onExecuteSql,
  onSaveSqlFile,
  onCommitNow,
}: SqlConsoleViewProps) {
  const selectedOption = useMemo(
    () => targetOptions.find((o) => o.path === targetPath) || targetOptions[0] || null,
    [targetOptions, targetPath],
  );

  const selectedTable = useMemo(() => {
    if (targetPath === SQL_ALL_TABLES_TARGET) {
      return tables[0] || null;
    }
    return tables.find((t) => t.path === targetPath) || null;
  }, [tables, targetPath]);

  const activeTableName = selectedTable?.name || selectedOption?.tableName || tables[0]?.name || 'users';
  const [sqlText, setSqlText] = useState(
    `SHOW TABLES;\nSELECT * FROM ${activeTableName} LIMIT 25;`,
  );
  const [hasCustomSqlEdit, setHasCustomSqlEdit] = useState(false);
  const [results, setResults] = useState<SqlExecutionResult[] | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const [savePath, setSavePath] = useState('queries/query.sql');
  const [showSaveBar, setShowSaveBar] = useState(false);

  // Encrypted target decryption state
  const manifestCandidates = useMemo(
    () => repoFiles.filter((f) => f.path.toLowerCase().endsWith('.json')).map((f) => f.path),
    [repoFiles],
  );

  const [manifestPathInput, setManifestPathInput] = useState('');
  const [externalUrlInput, setExternalUrlInput] = useState('');
  const [localEncBytes, setLocalEncBytes] = useState<Uint8Array | null>(null);
  const [localEncName, setLocalEncName] = useState('');
  const [localManifestText, setLocalManifestText] = useState('');
  const [inspectedManifest, setInspectedManifest] = useState<BankManifest | null>(null);
  const [inspectingManifest, setInspectingManifest] = useState(false);

  const [masterKeyInput, setMasterKeyInput] = useState('');
  const [keyringInput, setKeyringInput] = useState('');
  const [envPasteInput, setEnvPasteInput] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [decryptBusy, setDecryptBusy] = useState(false);

  // Hosted unlock sub-state when Hosted Encrypted File is selected and locked
  const [hostedUnlockTab, setHostedUnlockTab] = useState<'masterkey' | 'passphrase'>('masterkey');
  const [hostedSourceType, setHostedSourceType] = useState<'url' | 'repo'>('url');
  const [hostedUrlInput, setHostedUrlInput] = useState(hostedBankInfo?.sourceUrl || '');
  const [hostedUserId, setHostedUserId] = useState('client-01');
  const [hostedPassphrase, setHostedPassphrase] = useState('');
  const [hostedRepos, setHostedRepos] = useState<RepoSummary[]>([]);
  const [hostedRepoFull, setHostedRepoFull] = useState('');
  const [hostedRepoBranch, setHostedRepoBranch] = useState('main');
  const [hostedRepoTree, setHostedRepoTree] = useState<RepoTreeItem[]>([]);
  const [hostedRepoEncPath, setHostedRepoEncPath] = useState('dist-bank/bank.enc');
  const [hostedRepoManifestPath, setHostedRepoManifestPath] = useState('dist-bank/manifest.json');

  // Re-encrypt state for decrypted repo/url/local .enc files
  const activeDecryptedEnc = decryptedEncMap[targetPath] || null;
  const [reencVersion, setReencVersion] = useState('');
  const [reencCompression, setReencCompression] = useState<BankCompression>('gzip');
  const [reencKey, setReencKey] = useState('');
  const [reencCommitMsg, setReencCommitMsg] = useState('');
  const [reencBusy, setReencBusy] = useState(false);

  const localEncInputRef = useRef<HTMLInputElement | null>(null);
  const localManifestInputRef = useRef<HTMLInputElement | null>(null);

  // Sync hostedUrlInput when hostedBankInfo.sourceUrl arrives
  useEffect(() => {
    if (!hostedUrlInput && hostedBankInfo?.sourceUrl) {
      setHostedUrlInput(hostedBankInfo.sourceUrl);
    }
  }, [hostedBankInfo?.sourceUrl, hostedUrlInput]);

  // Reset decrypt form & update starter SQL when target changes
  useEffect(() => {
    setErrorMsg(null);
    setNoticeMsg(null);
    setInspectedManifest(null);
    setMasterKeyInput('');
    setKeyringInput('');
    setEnvPasteInput('');

    if (targetPath && targetPath !== SQL_ALL_TABLES_TARGET) {
      if (targetPath.toLowerCase().endsWith('.enc')) {
        setManifestPathInput(pickPairedManifestPath(targetPath, manifestCandidates));
      }
    }
  }, [targetPath, manifestCandidates]);

  // Sync re-encrypt defaults when activeDecryptedEnc changes
  useEffect(() => {
    if (activeDecryptedEnc) {
      setReencVersion(activeDecryptedEnc.nextVersion);
      setReencCompression(activeDecryptedEnc.compression);
      setReencKey(activeDecryptedEnc.masterKeyB64);
      setReencCommitMsg(`vault(sql): update ${activeDecryptedEnc.targetPath} (${activeDecryptedEnc.nextVersion})`);
    }
  }, [activeDecryptedEnc?.targetPath, activeDecryptedEnc?.manifest.bankVersion]);

  // Update starter SQL query when switching to a loaded table (unless user typed custom SQL)
  useEffect(() => {
    if (hasCustomSqlEdit) return;
    if (selectedTable) {
      setSqlText(`SELECT * FROM ${selectedTable.name} LIMIT 25;`);
    } else if (targetPath === SQL_ALL_TABLES_TARGET && tables.length > 0) {
      setSqlText(`SHOW TABLES;\nSELECT * FROM ${tables[0].name} LIMIT 25;`);
    }
  }, [selectedTable?.path, selectedTable?.name, targetPath, tables.length, hasCustomSqlEdit]);

  // Fetch GitHub repos if hosted target is in 'repo' mode
  useEffect(() => {
    if (
      targetPath !== SQL_HOSTED_ENC_TARGET ||
      hostedBankInfo?.unlocked ||
      hostedSourceType !== 'repo'
    ) {
      return;
    }
    let cancelled = false;
    githubClient
      .getAuthStatus()
      .then(async (st) => {
        if (cancelled || !st.connected) return;
        const list = await githubClient.listRepos();
        if (cancelled) return;
        setHostedRepos(list);
        if (list.length > 0 && !hostedRepoFull) {
          setHostedRepoFull(`${list[0].owner}/${list[0].name}`);
          setHostedRepoBranch(list[0].defaultBranch);
        }
      })
      .catch(() => {
        // Ignore if not connected
      });
    return () => {
      cancelled = true;
    };
  }, [targetPath, hostedBankInfo?.unlocked, hostedSourceType, hostedRepoFull]);

  useEffect(() => {
    if (
      targetPath !== SQL_HOSTED_ENC_TARGET ||
      hostedSourceType !== 'repo' ||
      !hostedRepoFull
    ) {
      return;
    }
    const [owner, repo] = hostedRepoFull.split('/');
    if (!owner || !repo) return;
    let cancelled = false;
    githubClient
      .getRepoTree(owner, repo, hostedRepoBranch || undefined)
      .then((overview) => {
        if (cancelled) return;
        setHostedRepoTree(overview.files);
        const enc = overview.files.find((f) => f.path.toLowerCase().endsWith('.enc'));
        const mf = overview.files.find((f) => f.path.toLowerCase().endsWith('manifest.json'));
        if (enc) setHostedRepoEncPath(enc.path);
        if (mf) setHostedRepoManifestPath(mf.path);
      })
      .catch(() => {
        if (!cancelled) setHostedRepoTree([]);
      });
    return () => {
      cancelled = true;
    };
  }, [targetPath, hostedSourceType, hostedRepoFull, hostedRepoBranch]);

  const isTargetEncrypted =
    selectedOption?.kind === 'hosted-enc' ||
    selectedOption?.kind === 'repo-enc' ||
    selectedOption?.kind === 'external-enc' ||
    selectedOption?.kind === 'local-enc';

  const isSelectedEncLocked =
    (selectedOption?.kind === 'hosted-enc' && !hostedBankInfo?.unlocked) ||
    ((selectedOption?.kind === 'repo-enc' ||
      selectedOption?.kind === 'external-enc' ||
      selectedOption?.kind === 'local-enc') &&
      !decryptedEncMap[targetPath]);

  async function handleInspectManifest() {
    setInspectingManifest(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      let rawJson: string | null = null;

      if (targetPath === SQL_HOSTED_ENC_TARGET) {
        if (hostedSourceType === 'url') {
          const base = normalizeSourceBaseUrl(hostedUrlInput);
          const r = await fetch(`${base}/manifest.json`, { cache: 'no-store' });
          if (!r.ok) throw new Error(`Failed to fetch manifest.json (HTTP ${r.status}).`);
          rawJson = await r.text();
        } else {
          const [owner, repo] = hostedRepoFull.split('/');
          if (!owner || !repo) throw new Error('Select a connected GitHub repository first.');
          const mf = await githubClient.readFile(
            owner,
            repo,
            hostedRepoBranch || 'main',
            hostedRepoManifestPath.trim(),
            'utf8',
          );
          rawJson = mf.content;
        }
      } else if (targetPath === SQL_EXTERNAL_ENC_TARGET) {
        const base = normalizeSourceBaseUrl(externalUrlInput);
        const r = await fetch(`${base}/manifest.json`, { cache: 'no-store' });
        if (!r.ok) throw new Error(`Failed to fetch manifest.json (HTTP ${r.status}).`);
        rawJson = await r.text();
      } else if (targetPath === SQL_LOCAL_ENC_TARGET) {
        if (!localManifestText.trim()) throw new Error('Choose a local manifest.json file first.');
        rawJson = localManifestText;
      } else {
        rawJson = stagedChanges[manifestPathInput]?.content ?? fileContents[manifestPathInput] ?? null;
        if (!rawJson && mode === 'github' && selectedRepo) {
          const rawBase = `https://raw.githubusercontent.com/${encodeURIComponent(selectedRepo.owner)}/${encodeURIComponent(selectedRepo.repo)}/${encodeURIComponent(activeBranch)}`;
          try {
            const r = await fetch(`${rawBase}/${manifestPathInput}`, { cache: 'no-store' });
            if (r.ok) rawJson = await r.text();
          } catch {
            // Fallback to API
          }
          if (!rawJson) {
            const mf = await githubClient.readFile(
              selectedRepo.owner,
              selectedRepo.repo,
              activeBranch,
              manifestPathInput,
              'utf8',
            );
            rawJson = mf.content;
          }
        }
      }

      if (!rawJson) {
        throw new Error(`Could not load manifest (${manifestPathInput || 'manifest.json'}).`);
      }
      const parsed = JSON.parse(rawJson) as BankManifest;
      if (!parsed.bankVersion || !parsed.ivB64) {
        throw new Error('Selected manifest.json is missing required cryptographic fields.');
      }
      setInspectedManifest(parsed);
      setNoticeMsg(
        `Loaded manifest.json (v${parsed.bankVersion}, ${parsed.algorithm} · ${parsed.compression}). Enter its Master Key to decrypt.`,
      );
    } catch (err) {
      setInspectedManifest(null);
      setErrorMsg(err instanceof Error ? err.message : 'Unable to inspect manifest.json.');
    } finally {
      setInspectingManifest(false);
    }
  }

  async function handleDecryptTargetSubmit(e: FormEvent) {
    e.preventDefault();
    setDecryptBusy(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      if (targetPath === SQL_HOSTED_ENC_TARGET && hostedBankInfo) {
        if (hostedUnlockTab === 'passphrase' && hostedBankInfo.setupStatus?.passphraseConfigured) {
          await hostedBankInfo.onUnlockPassphrase(hostedUserId.trim() || 'client-01', hostedPassphrase);
          setHasCustomSqlEdit(false);
          setNoticeMsg('Unlocked hosted encrypted file in memory — ready for SQL queries and mutations.');
          return;
        }
        const parsedRing = keyringInput.trim()
          ? (JSON.parse(keyringInput) as Record<string, string>)
          : undefined;
        const [owner, repo] = hostedRepoFull.split('/');
        await hostedBankInfo.onDirectMasterKeyUnlock({
          sourceType: hostedSourceType,
          sourceUrl: hostedUrlInput.trim(),
          repoOwner: owner || '',
          repoName: repo || '',
          branch: hostedRepoBranch || 'main',
          manifestPath: hostedRepoManifestPath,
          encPath: hostedRepoEncPath,
          masterKeyB64: masterKeyInput.trim(),
          keyring: parsedRing,
        });
        setHasCustomSqlEdit(false);
        setMasterKeyInput('');
        setNoticeMsg('Decrypted hosted .enc with Master Key — table loaded into SQL Console.');
        return;
      }

      const sourceKind: 'repo' | 'url' | 'local' =
        targetPath === SQL_EXTERNAL_ENC_TARGET
          ? 'url'
          : targetPath === SQL_LOCAL_ENC_TARGET
            ? 'local'
            : 'repo';

      const entry = await onDecryptEncTarget({
        targetPath,
        sourceKind,
        manifestPath: manifestPathInput,
        externalUrl: externalUrlInput,
        localEncBytes,
        localManifestText,
        masterKeyB64: masterKeyInput,
        keyringJson: keyringInput,
      });

      setHasCustomSqlEdit(false);
      setSqlText(`SELECT * FROM ${entry.tableName} LIMIT 25;`);
      setMasterKeyInput('');
      setNoticeMsg(
        `Decrypted ${targetPath} as SQL table "${entry.tableName}" (${entry.rowCount.toLocaleString()} rows, ${entry.columns.length} columns).`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to decrypt encrypted file.');
    } finally {
      setDecryptBusy(false);
    }
  }

  function handleRun() {
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const execResults = onExecuteSql(sqlText);
      setResults(execResults);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'SQL execution failed.');
    }
  }

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      handleRun();
    }
  }

  async function handleReencryptClick() {
    if (!activeDecryptedEnc) return;
    setReencBusy(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      await onReencryptEncTarget({
        targetPath: activeDecryptedEnc.targetPath,
        nextVersion: reencVersion,
        compression: reencCompression,
        masterKeyB64: reencKey,
      });
      setNoticeMsg(
        `Re-encrypted ${activeDecryptedEnc.targetPath} and verified AES-256-GCM round-trip decrypt.`,
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Re-encryption failed.');
    } finally {
      setReencBusy(false);
    }
  }

  async function handlePushEncClick() {
    if (!activeDecryptedEnc) return;
    setReencBusy(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      await onPushEncTargetToGithub(activeDecryptedEnc.targetPath, reencCommitMsg);
      setNoticeMsg(`Verified & pushed ${activeDecryptedEnc.targetPath} + manifest.json to GitHub.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'GitHub push failed.');
    } finally {
      setReencBusy(false);
    }
  }

  const sampleTable = selectedTable || tables[0];
  const sampleCols = sampleTable?.columns.filter((c) => c !== '_group' && c !== '_subgroup').slice(0, 3) || [
    'id',
    'name',
  ];
  const groupCol = sampleTable?.columns.includes('_group') ? '_group' : sampleCols[0] || 'id';

  const presets = [
    { label: 'SHOW TABLES', sql: 'SHOW TABLES;' },
    { label: 'SELECT', sql: `SELECT * FROM ${activeTableName} LIMIT 25;` },
    { label: 'DESCRIBE', sql: `DESCRIBE ${activeTableName};` },
    {
      label: 'COUNT / GROUP',
      sql: `SELECT ${groupCol}, COUNT(*) AS total FROM ${activeTableName} GROUP BY ${groupCol};`,
    },
    {
      label: 'INSERT',
      sql: `INSERT INTO ${activeTableName} (${sampleCols.join(', ')}) VALUES (${sampleCols
        .map((c, i) => (c === 'id' ? "'new_row_1'" : `'sample_${i + 1}'`))
        .join(', ')});`,
    },
    {
      label: 'UPDATE',
      sql: `UPDATE ${activeTableName} SET ${sampleCols[sampleCols.length - 1] || 'status'} = 'updated' WHERE ${sampleCols[0] || 'id'} = 1;`,
    },
    {
      label: 'DELETE',
      sql: `DELETE FROM ${activeTableName} WHERE ${sampleCols[0] || 'id'} = 'new_row_1';`,
    },
  ];

  const hasStagedFromSql = results?.some(
    (r) => r.mutatedPaths.length > 0 || r.droppedPaths.length > 0,
  );

  const visibleSchemaTables =
    targetPath === SQL_ALL_TABLES_TARGET
      ? tables
      : selectedTable
        ? [selectedTable]
        : tables;

  return (
    <div className="space-y-4">
      {/* 1. Target File Selector & Encrypted Status */}
      <div className="db-panel overflow-hidden">
        <div className="db-titlebar-muted flex flex-wrap items-center justify-between gap-2 px-3 py-1.5">
          <div className="flex items-center gap-2">
            <Database className="h-3.5 w-3.5" aria-hidden="true" />
            <h2 className="text-xs font-bold tracking-wide">
              1. Choose Target File for SQL Actions (.enc, .json, .csv)
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {selectedOption?.kind === 'hosted-enc' && hostedBankInfo?.unlocked && (
              <>
                <button
                  type="button"
                  onClick={hostedBankInfo.onOpenSaveEncryptedModal}
                  className={`inline-flex items-center gap-1 px-2.5 py-0.5 text-[11px] font-bold ${
                    hostedBankInfo.dirtyEdits > 0 ? 'db-btn-primary' : 'db-btn'
                  }`}
                >
                  <Lock className="h-3 w-3" aria-hidden="true" />
                  Re-Encrypt &amp; Save (.enc)
                </button>
                <button
                  type="button"
                  onClick={() => void hostedBankInfo.onLockSession()}
                  className="db-btn inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold"
                >
                  <Lock className="h-3 w-3" aria-hidden="true" />
                  Lock
                </button>
              </>
            )}

            {activeDecryptedEnc && (
              <button
                type="button"
                onClick={() => onLockEncTarget(activeDecryptedEnc.targetPath)}
                className="db-btn inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold"
              >
                <Lock className="h-3 w-3" aria-hidden="true" />
                Lock {sanitizeSqlTableName(activeDecryptedEnc.targetPath)}
              </button>
            )}
          </div>
        </div>

        <div className="p-3.5 space-y-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-2.5">
            <label htmlFor="sql-target-file" className="font-bold text-black whitespace-nowrap">
              Active File:
            </label>
            <select
              id="sql-target-file"
              value={selectedOption?.path || targetPath}
              onChange={(e) => {
                setHasCustomSqlEdit(false);
                onChangeTargetPath(e.target.value);
              }}
              className="db-input min-w-[260px] flex-1 px-2.5 py-1.5 font-mono text-xs"
            >
              <optgroup label="Encrypted Files (.enc — Decrypt with Master Key)">
                {targetOptions
                  .filter(
                    (o) =>
                      o.kind === 'hosted-enc' ||
                      o.kind === 'repo-enc' ||
                      o.kind === 'external-enc' ||
                      o.kind === 'local-enc',
                  )
                  .map((o) => (
                    <option key={o.path} value={o.path}>
                      {o.label}
                    </option>
                  ))}
              </optgroup>
              <optgroup label="Plaintext Tables (.json / .csv)">
                {targetOptions
                  .filter((o) => o.kind === 'json' || o.kind === 'csv')
                  .map((o) => (
                    <option key={o.path} value={o.path}>
                      {o.label}
                    </option>
                  ))}
              </optgroup>
              <optgroup label="Multi-Table Workspace">
                {targetOptions
                  .filter((o) => o.kind === 'all')
                  .map((o) => (
                    <option key={o.path} value={o.path}>
                      {o.label}
                    </option>
                  ))}
              </optgroup>
            </select>

            {loadingTargetFile ? (
              <span className="db-sunken px-2 py-1 font-mono text-[11px] font-bold text-[#000080]">
                Loading file...
              </span>
            ) : selectedTable ? (
              <span className="db-sunken px-2 py-1 font-mono text-[11px] font-bold text-[#000080] tabular-nums">
                READY | TABLE: {selectedTable.name} ({selectedTable.rows.length.toLocaleString()} rows)
              </span>
            ) : isSelectedEncLocked ? (
              <span className="db-sunken px-2 py-1 font-mono text-[11px] font-bold text-black">
                LOCKED .ENC — ENTER MASTER KEY BELOW
              </span>
            ) : null}
          </div>

          <p className="text-[11px] text-[#333333]">
            Select any <code className="font-mono font-bold">.enc</code>,{' '}
            <code className="font-mono font-bold">.json</code>, or{' '}
            <code className="font-mono font-bold">.csv</code> file to query or mutate with SQL.
            Encrypted <code className="font-mono">.enc</code> files are decrypted in memory using
            your Master Key and can be re-encrypted + verified directly after SQL edits.
          </p>
        </div>
      </div>

      {/* 2. Inline Master Key Decryption Panel (when chosen target is a locked .enc file) */}
      {isTargetEncrypted && isSelectedEncLocked && (
        <form onSubmit={handleDecryptTargetSubmit} className="db-panel overflow-hidden text-xs">
          <div className="db-titlebar-muted flex flex-wrap items-center justify-between gap-2 px-3 py-1.5">
            <div className="flex items-center gap-2 font-bold">
              <Unlock className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                2. Decrypt{' '}
                <code className="font-mono">
                  {selectedOption?.kind === 'hosted-enc'
                    ? 'Hosted Encrypted File (.enc)'
                    : selectedOption?.kind === 'external-enc'
                      ? 'External URL (.enc)'
                      : selectedOption?.kind === 'local-enc'
                        ? 'Local .enc File'
                        : targetPath}
                </code>{' '}
                with Master Key
              </span>
            </div>

            {targetPath !== SQL_LOCAL_ENC_TARGET && (
              <button
                type="button"
                disabled={inspectingManifest}
                onClick={() => void handleInspectManifest()}
                className="db-btn inline-flex items-center gap-1.5 px-2.5 py-0.5 text-[11px] font-bold text-[#000080] whitespace-nowrap"
              >
                <FileText className="h-3 w-3" aria-hidden="true" />
                {inspectingManifest ? 'Reading manifest.json...' : 'Load manifest.json'}
              </button>
            )}
          </div>

          <div className="space-y-3 p-3.5">
            {targetPath === SQL_HOSTED_ENC_TARGET && hostedBankInfo && (
              <>
                {hostedBankInfo.setupStatus?.passphraseConfigured && (
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => setHostedUnlockTab('masterkey')}
                      className={`px-2.5 py-1 font-semibold ${
                        hostedUnlockTab === 'masterkey' ? 'db-btn-primary' : 'db-btn'
                      }`}
                    >
                      Master Key (manifest.json)
                    </button>
                    <button
                      type="button"
                      onClick={() => setHostedUnlockTab('passphrase')}
                      className={`px-2.5 py-1 font-semibold ${
                        hostedUnlockTab === 'passphrase' ? 'db-btn-primary' : 'db-btn'
                      }`}
                    >
                      Passphrase Session (42h)
                    </button>
                  </div>
                )}

                {hostedUnlockTab === 'passphrase' &&
                hostedBankInfo.setupStatus?.passphraseConfigured ? (
                  <div className="grid gap-3 sm:grid-cols-2 max-w-md">
                    <div>
                      <label htmlFor="sql-hosted-uid" className="block font-bold">
                        Client ID
                      </label>
                      <input
                        id="sql-hosted-uid"
                        type="text"
                        value={hostedUserId}
                        onChange={(e) => setHostedUserId(e.target.value)}
                        className="db-input mt-1 w-full px-2.5 py-1.5 font-mono"
                      />
                    </div>
                    <div>
                      <label htmlFor="sql-hosted-pass" className="block font-bold">
                        Access Passphrase
                      </label>
                      <input
                        id="sql-hosted-pass"
                        type="password"
                        required
                        value={hostedPassphrase}
                        onChange={(e) => setHostedPassphrase(e.target.value)}
                        className="db-input mt-1 w-full px-2.5 py-1.5"
                      />
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    <div className="flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        onClick={() => setHostedSourceType('url')}
                        className={`px-2.5 py-1 font-semibold ${
                          hostedSourceType === 'url' ? 'db-btn-primary' : 'db-btn'
                        }`}
                      >
                        Raw GitHub / CDN URL
                      </button>
                      <button
                        type="button"
                        onClick={() => setHostedSourceType('repo')}
                        className={`px-2.5 py-1 font-semibold ${
                          hostedSourceType === 'repo' ? 'db-btn-primary' : 'db-btn'
                        }`}
                      >
                        GitHub Repo (.enc)
                      </button>
                    </div>

                    {hostedSourceType === 'url' ? (
                      <div className="space-y-2">
                        {hostedBankInfo.serverDatabases.length > 0 && (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-bold">Configured Links:</span>
                            {hostedBankInfo.serverDatabases.map((db) => (
                              <button
                                key={db.id}
                                type="button"
                                onClick={() => setHostedUrlInput(db.githubUrl)}
                                className={`px-2 py-0.5 font-mono text-[11px] ${
                                  hostedUrlInput === db.githubUrl ? 'db-btn-primary' : 'db-btn'
                                }`}
                              >
                                {db.id}
                              </button>
                            ))}
                          </div>
                        )}
                        <div>
                          <label htmlFor="sql-hosted-url" className="block font-bold">
                            Encrypted Distribution Base URL
                          </label>
                          <input
                            id="sql-hosted-url"
                            type="text"
                            required
                            value={hostedUrlInput}
                            onChange={(e) => setHostedUrlInput(e.target.value)}
                            placeholder="/demo-bank or https://raw.githubusercontent.com/org/repo/main/dist-bank"
                            className="db-input mt-1 w-full px-2.5 py-1.5 font-mono"
                          />
                        </div>
                      </div>
                    ) : (
                      <div className="grid gap-3 sm:grid-cols-3">
                        <div>
                          <label className="block font-bold">Repository</label>
                          <select
                            value={hostedRepoFull}
                            onChange={(e) => setHostedRepoFull(e.target.value)}
                            className="db-input mt-1 w-full px-2 py-1.5 font-mono"
                          >
                            {hostedRepos.length === 0 ? (
                              <option value="">Connect GitHub in sidebar first</option>
                            ) : (
                              hostedRepos.map((r) => (
                                <option key={r.fullName} value={r.fullName}>
                                  {r.fullName}
                                </option>
                              ))
                            )}
                          </select>
                        </div>
                        <div>
                          <label className="block font-bold">.enc File</label>
                          <input
                            type="text"
                            value={hostedRepoEncPath}
                            onChange={(e) => setHostedRepoEncPath(e.target.value)}
                            list="sql-hosted-enc-list"
                            className="db-input mt-1 w-full px-2 py-1.5 font-mono"
                          />
                          <datalist id="sql-hosted-enc-list">
                            {hostedRepoTree
                              .filter((f) => f.path.endsWith('.enc'))
                              .map((f) => (
                                <option key={f.path} value={f.path} />
                              ))}
                          </datalist>
                        </div>
                        <div>
                          <label className="block font-bold">Paired manifest.json</label>
                          <input
                            type="text"
                            value={hostedRepoManifestPath}
                            onChange={(e) => setHostedRepoManifestPath(e.target.value)}
                            list="sql-hosted-mf-list"
                            className="db-input mt-1 w-full px-2 py-1.5 font-mono"
                          />
                          <datalist id="sql-hosted-mf-list">
                            {hostedRepoTree
                              .filter((f) => f.path.endsWith('.json'))
                              .map((f) => (
                                <option key={f.path} value={f.path} />
                              ))}
                          </datalist>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </>
            )}

            {selectedOption?.kind === 'repo-enc' && (
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="sql-repo-manifest" className="block font-bold text-black">
                    Paired Manifest Path
                  </label>
                  <input
                    id="sql-repo-manifest"
                    type="text"
                    required
                    value={manifestPathInput}
                    onChange={(e) => {
                      setManifestPathInput(e.target.value);
                      setInspectedManifest(null);
                    }}
                    list="sql-manifest-options"
                    className="db-input mt-1 w-full px-2.5 py-1.5 font-mono text-xs"
                  />
                  <datalist id="sql-manifest-options">
                    {manifestCandidates.map((p) => (
                      <option key={p} value={p} />
                    ))}
                  </datalist>
                </div>
                <div className="flex items-end text-[11px] text-[#333333]">
                  Decrypts <code className="mx-1 font-mono font-bold">{targetPath}</code> in browser
                  memory so you can query and mutate it with SQL.
                </div>
              </div>
            )}

            {targetPath === SQL_EXTERNAL_ENC_TARGET && (
              <div>
                <label htmlFor="sql-ext-url" className="block font-bold text-black">
                  Raw GitHub / jsDelivr Distribution Folder URL
                </label>
                <input
                  id="sql-ext-url"
                  type="url"
                  required
                  value={externalUrlInput}
                  onChange={(e) => {
                    setExternalUrlInput(e.target.value);
                    setInspectedManifest(null);
                  }}
                  placeholder="https://raw.githubusercontent.com/owner/repo/main/dist-bank"
                  className="db-input mt-1 w-full px-2.5 py-1.5 font-mono text-xs"
                />
              </div>
            )}

            {targetPath === SQL_LOCAL_ENC_TARGET && (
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
                    className="db-btn flex w-full items-center justify-center gap-2 px-3 py-2 text-xs font-semibold"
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
                        try {
                          const parsed = JSON.parse(txt) as BankManifest;
                          if (parsed.bankVersion && parsed.ivB64) {
                            setInspectedManifest(parsed);
                          }
                        } catch {
                          setInspectedManifest(null);
                        }
                      });
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => localManifestInputRef.current?.click()}
                    className="db-btn flex w-full items-center justify-center gap-2 px-3 py-2 text-xs font-semibold"
                  >
                    <Upload className="h-3.5 w-3.5 text-[#000080]" aria-hidden="true" />
                    {localManifestText ? 'manifest.json loaded' : 'Choose local manifest.json'}
                  </button>
                </div>
              </div>
            )}

            {inspectedManifest && (
              <div className="db-sunken p-2.5 font-mono text-[11px] text-black space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2 font-sans text-xs font-bold text-[#000080]">
                  <span>Manifest Inspected</span>
                  <span>version: {inspectedManifest.bankVersion}</span>
                </div>
                <div className="grid gap-1 sm:grid-cols-2">
                  <div>
                    File: <strong>{inspectedManifest.encryptedFileName || 'bank.enc'}</strong>
                  </div>
                  <div>
                    Cipher:{' '}
                    <strong>
                      {inspectedManifest.algorithm} · {inspectedManifest.compression}
                    </strong>
                  </div>
                  <div>
                    Size:{' '}
                    <strong>
                      {formatBytes(inspectedManifest.plaintextBytes)} raw /{' '}
                      {formatBytes(inspectedManifest.ciphertextBytes)} enc
                    </strong>
                  </div>
                  <div className="truncate">
                    SHA-256: <strong>{inspectedManifest.ciphertextSha256.slice(0, 18)}…</strong>
                  </div>
                </div>
              </div>
            )}

            {!(
              targetPath === SQL_HOSTED_ENC_TARGET &&
              hostedUnlockTab === 'passphrase' &&
              hostedBankInfo?.setupStatus?.passphraseConfigured
            ) && (
              <>
                <div>
                  <label htmlFor="sql-master-key" className="block font-bold text-black">
                    {inspectedManifest
                      ? `Master Key for "${inspectedManifest.encryptedFileName || 'bank.enc'}" (v${inspectedManifest.bankVersion})`
                      : 'Master Key (BANK_MASTER_KEY_B64 · 256-bit Base64)'}
                  </label>
                  <div className="relative mt-1">
                    <input
                      id="sql-master-key"
                      type={showKey ? 'text' : 'password'}
                      required={!keyringInput.trim()}
                      value={masterKeyInput}
                      onChange={(e) => setMasterKeyInput(e.target.value)}
                      placeholder="Enter 32-byte base64 Master Key to decrypt"
                      className="db-input w-full py-1.5 pl-2.5 pr-8 font-mono text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => setShowKey((v) => !v)}
                      aria-label={showKey ? 'Hide master key' : 'Show master key'}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-[#404040]"
                    >
                      {showKey ? (
                        <EyeOff className="h-3.5 w-3.5" />
                      ) : (
                        <Eye className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                </div>

                <details className="db-group p-2">
                  <summary className="cursor-pointer font-bold text-black">
                    Optional: Paste <code className="font-mono">.env</code> or{' '}
                    <code className="font-mono">BANK_KEYRING_JSON</code>
                  </summary>
                  <div className="mt-2 space-y-2">
                    <textarea
                      rows={2}
                      value={envPasteInput}
                      onChange={(e) => {
                        setEnvPasteInput(e.target.value);
                        const parsed = parseLegacyEnvText(e.target.value);
                        if (parsed.masterKeyB64) setMasterKeyInput(parsed.masterKeyB64);
                        if (Object.keys(parsed.keyring).length > 0) {
                          setKeyringInput(JSON.stringify(parsed.keyring));
                        }
                        if (parsed.databases.length > 0) {
                          if (targetPath === SQL_HOSTED_ENC_TARGET && !hostedUrlInput) {
                            setHostedUrlInput(parsed.databases[0].url);
                          }
                          if (targetPath === SQL_EXTERNAL_ENC_TARGET && !externalUrlInput) {
                            setExternalUrlInput(parsed.databases[0].url);
                          }
                        }
                      }}
                      placeholder={'BANK_MASTER_KEY_B64=...\nBANK_KEYRING_JSON={"2026.12.15":"..."}'}
                      className="db-input w-full px-2 py-1 font-mono text-xs"
                    />
                    <input
                      type="text"
                      value={keyringInput}
                      onChange={(e) => setKeyringInput(e.target.value)}
                      placeholder='{"2026.12.15": "base64-key"}'
                      className="db-input w-full px-2 py-1 font-mono text-xs"
                    />
                  </div>
                </details>
              </>
            )}

            <button
              type="submit"
              disabled={decryptBusy}
              className="db-btn-primary inline-flex items-center gap-1.5 px-4 py-1.5 font-bold"
            >
              <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
              {decryptBusy ? 'Decrypting with Master Key...' : 'Decrypt with Master Key & Load into SQL'}
            </button>
          </div>
        </form>
      )}

      {/* 3. SQL Query & Mutation Editor */}
      <div className="db-panel overflow-hidden">
        <div className="db-titlebar-muted flex flex-wrap items-center justify-between gap-2 px-3 py-1.5">
          <div className="flex items-center gap-2">
            <Terminal className="h-3.5 w-3.5" aria-hidden="true" />
            <h1 className="text-xs font-bold tracking-wide">
              SQL Read &amp; Write Console
            </h1>
            {selectedTable && (
              <span className="border border-white/40 bg-black/20 px-1.5 py-0.5 font-mono text-[10px] font-bold">
                FROM {selectedTable.name}
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setShowSaveBar((s) => !s)}
              className="db-btn inline-flex items-center gap-1 px-2.5 py-0.5 text-[11px] font-semibold whitespace-nowrap"
            >
              <Save className="h-3 w-3" aria-hidden="true" />
              Save .sql
            </button>
            <button
              type="button"
              onClick={handleRun}
              disabled={tables.length === 0}
              className="db-btn-primary inline-flex items-center gap-1 px-3 py-0.5 text-[11px] font-bold whitespace-nowrap"
            >
              <Play className="h-3 w-3" aria-hidden="true" />
              Run SQL (Ctrl+Enter)
            </button>
          </div>
        </div>

        <div className="p-3.5">
          <p className="text-xs text-[#222222]">
            Run SQL directly against decrypted <code className="font-mono font-bold">.enc</code>{' '}
            files as well as <code className="font-mono font-bold">.json</code> and{' '}
            <code className="font-mono font-bold">.csv</code> tables. Nested{' '}
            <code className="font-mono">.enc</code> groups expose{' '}
            <code className="font-mono font-bold">_group</code> and{' '}
            <code className="font-mono font-bold">_subgroup</code> columns automatically.
          </p>

          {showSaveBar && (
            <div className="db-group mt-2.5 flex flex-wrap items-center gap-2 p-2.5">
              <input
                type="text"
                value={savePath}
                onChange={(e) => setSavePath(e.target.value)}
                placeholder="queries/report.sql"
                className="db-input min-w-[220px] flex-1 px-2.5 py-1 font-mono text-xs"
              />
              <button
                type="button"
                onClick={() => {
                  onSaveSqlFile(savePath, sqlText);
                  setShowSaveBar(false);
                }}
                className="db-btn-primary px-3 py-1 text-xs font-bold"
              >
                Stage Script in Repo
              </button>
            </div>
          )}

          {/* Quick SQL Template Buttons */}
          <div className="mt-3 flex flex-wrap gap-1.5">
            {presets.map((p) => (
              <button
                key={p.label}
                type="button"
                onClick={() => {
                  setHasCustomSqlEdit(true);
                  setSqlText(p.sql);
                }}
                className="db-btn px-2.5 py-1 font-mono text-[11px] font-bold whitespace-nowrap"
              >
                {p.label}
              </button>
            ))}
          </div>

          <textarea
            value={sqlText}
            onChange={(e) => {
              setHasCustomSqlEdit(true);
              setSqlText(e.target.value);
            }}
            onKeyDown={handleKeyDown}
            rows={7}
            spellCheck={false}
            aria-label="SQL query editor"
            className="db-sunken mt-2.5 w-full bg-white p-3 font-mono text-xs leading-relaxed text-black focus:outline-none"
          />

          {noticeMsg && (
            <div className="db-sunken mt-2.5 border-[#000080] bg-white px-3 py-2 text-xs font-medium text-[#000080]">
              {noticeMsg}
            </div>
          )}

          {errorMsg && (
            <div role="alert" className="db-sunken mt-2.5 border-[#800000] bg-white px-3 py-2 text-xs text-[#800000]">
              {errorMsg}
            </div>
          )}

          {selectedOption?.kind === 'hosted-enc' &&
            hostedBankInfo?.unlocked &&
            hostedBankInfo.dirtyEdits > 0 && (
              <div className="db-group mt-2.5 flex flex-wrap items-center justify-between gap-3 px-3 py-2">
                <span className="text-xs font-bold text-[#000080]">
                  Hosted encrypted database has {hostedBankInfo.dirtyEdits} in-memory change(s) from SQL / editor.
                </span>
                <button
                  type="button"
                  onClick={hostedBankInfo.onOpenSaveEncryptedModal}
                  className="db-btn-primary inline-flex items-center gap-1.5 px-3 py-1 text-xs font-bold whitespace-nowrap"
                >
                  <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                  Re-Encrypt &amp; Save (.enc)
                </button>
              </div>
            )}

          {(hasStagedFromSql || stagedCount > 0) && (
            <div className="db-group mt-2.5 flex flex-wrap items-center justify-between gap-3 px-3 py-2">
              <span className="text-xs font-bold text-[#000080]">
                {stagedCount} file change(s) staged from SQL / Table edits and ready to commit.
              </span>
              <button
                type="button"
                disabled={committing}
                onClick={() => onCommitNow('db(sql): apply SQL table mutations')}
                className="db-btn-primary inline-flex items-center gap-1.5 px-3 py-1 text-xs font-bold whitespace-nowrap"
              >
                <GitCommitHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                {committing ? 'Committing...' : 'Commit Staged to Git'}
              </button>
            </div>
          )}
        </div>
      </div>

      {/* 4. Re-Encrypt & Save Panel for Decrypted Repo/URL/Local .enc files */}
      {activeDecryptedEnc && (
        <div className="db-panel overflow-hidden text-xs">
          <div className="db-titlebar-muted flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 font-bold">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                Re-Encrypt &amp; Save Decrypted{' '}
                <code className="font-mono">{activeDecryptedEnc.targetPath}</code>
              </span>
            </div>
            {activeDecryptedEnc.dirtyCount > 0 && (
              <span className="border border-[#000080] bg-white px-1.5 py-0.5 font-mono text-[10px] font-bold text-[#000080]">
                {activeDecryptedEnc.dirtyCount} SQL mutation(s) in memory
              </span>
            )}
          </div>

          <div className="space-y-3 p-3.5">
            <div className="grid gap-3 sm:grid-cols-3">
              <div>
                <label htmlFor="sql-reenc-ver" className="block font-bold text-black">
                  New Bank Version
                </label>
                <input
                  id="sql-reenc-ver"
                  type="text"
                  value={reencVersion}
                  onChange={(e) => setReencVersion(e.target.value)}
                  className="db-input mt-1 w-full px-2.5 py-1.5 font-mono"
                />
              </div>
              <div>
                <label htmlFor="sql-reenc-comp" className="block font-bold text-black">
                  Compression
                </label>
                <select
                  id="sql-reenc-comp"
                  value={reencCompression}
                  onChange={(e) => setReencCompression(e.target.value as BankCompression)}
                  className="db-input mt-1 w-full px-2.5 py-1.5"
                >
                  <option value="gzip">gzip (Recommended)</option>
                  <option value="none">none</option>
                </select>
              </div>
              <div>
                <label htmlFor="sql-reenc-key" className="block font-bold text-black">
                  Master Key (Base64)
                </label>
                <input
                  id="sql-reenc-key"
                  type={showKey ? 'text' : 'password'}
                  value={reencKey}
                  onChange={(e) => setReencKey(e.target.value)}
                  className="db-input mt-1 w-full px-2.5 py-1.5 font-mono"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={reencBusy}
                onClick={() => void handleReencryptClick()}
                className="db-btn-primary inline-flex items-center gap-1.5 px-3.5 py-1.5 font-bold"
              >
                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                {reencBusy ? 'Encrypting & Testing Decrypt...' : 'Re-Encrypt & Test Decrypt'}
              </button>

              {activeDecryptedEnc.reencryptedBundle && activeDecryptedEnc.roundTripVerify && (
                <>
                  {selectedOption?.kind === 'repo-enc' &&
                    activeDecryptedEnc.reencryptedBundle.ciphertextBase64.length <= 2_800_000 && (
                      <button
                        type="button"
                        disabled={reencBusy}
                        onClick={() => onStageEncTarget(activeDecryptedEnc.targetPath)}
                        className="db-btn inline-flex items-center gap-1.5 px-3 py-1.5 font-semibold"
                      >
                        <GitCommitHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                        Stage .enc + manifest.json
                      </button>
                    )}
                  <button
                    type="button"
                    onClick={() => onDownloadEncTarget(activeDecryptedEnc.targetPath, 'enc')}
                    className="db-btn inline-flex items-center gap-1 px-2.5 py-1.5 font-semibold"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    Download .enc
                  </button>
                  <button
                    type="button"
                    onClick={() => onDownloadEncTarget(activeDecryptedEnc.targetPath, 'manifest')}
                    className="db-btn inline-flex items-center gap-1 px-2.5 py-1.5 font-semibold"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    Download manifest.json
                  </button>
                </>
              )}
            </div>

            {activeDecryptedEnc.reencryptedBundle && activeDecryptedEnc.roundTripVerify && (
              <div className="db-sunken space-y-2 border-[#000080] bg-white p-2.5 text-black">
                <div className="flex flex-wrap items-center justify-between gap-2 font-bold text-[#000080]">
                  <span className="inline-flex items-center gap-1.5">
                    <ShieldCheck className="h-4 w-4 text-[#000080]" aria-hidden="true" />
                    Round-Trip Decrypt Passed — Verified Safe
                  </span>
                  <span className="font-mono text-[11px] text-black">
                    {formatBytes(activeDecryptedEnc.roundTripVerify.plaintextBytes)} -&gt;{' '}
                    {formatBytes(activeDecryptedEnc.roundTripVerify.ciphertextBytes)}
                  </span>
                </div>

                {mode === 'github' &&
                  selectedRepo &&
                  selectedOption?.kind === 'repo-enc' &&
                  activeDecryptedEnc.reencryptedBundle.ciphertextBase64.length <= 2_800_000 && (
                    <div className="flex flex-wrap items-center gap-2 border-t border-[#808080] pt-2">
                      <input
                        type="text"
                        value={reencCommitMsg}
                        onChange={(e) => setReencCommitMsg(e.target.value)}
                        placeholder="Commit message"
                        aria-label="Commit message"
                        className="db-input min-w-[200px] flex-1 px-2.5 py-1 text-xs"
                      />
                      <button
                        type="button"
                        disabled={reencBusy}
                        onClick={() => void handlePushEncClick()}
                        className="db-btn-primary inline-flex items-center gap-1.5 px-3 py-1 font-bold"
                      >
                        <FolderGit2 className="h-3.5 w-3.5" aria-hidden="true" />
                        Push Verified .enc to GitHub
                      </button>
                    </div>
                  )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Results Output */}
      {results &&
        results.map((res, idx) => (
          <div key={idx} className="db-panel overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#808080] bg-[#C6C2B8] px-3 py-1.5 text-xs">
              <code className="truncate font-mono font-bold text-black">{res.statement}</code>
              <span className="font-mono font-semibold text-[#000080] tabular-nums">{res.message}</span>
            </div>

            {res.columns.length > 0 && res.rows.length > 0 && (
              <div className="db-sunken m-2 overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr>
                      {res.columns.map((col) => (
                        <th key={col} className="db-th px-2.5 py-1.5 font-mono text-[11px] font-bold">
                          {col}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {res.rows.map((row, rIdx) => (
                      <tr
                        key={rIdx}
                        className={`h-8 border-b border-[#C0C0C0] hover:bg-[#DCE8FA] ${
                          rIdx % 2 === 0 ? 'bg-white' : 'bg-[#F4F3EE]'
                        }`}
                      >
                        {res.columns.map((col) => {
                          const val = row[col];
                          return (
                            <td
                              key={col}
                              className={`max-w-[260px] truncate border-r border-[#D4D0C8] px-2.5 py-1 ${
                                typeof val === 'number'
                                  ? 'font-mono tabular-nums text-black'
                                  : 'text-black'
                              }`}
                            >
                              {val === null || val === undefined
                                ? 'NULL'
                                : typeof val === 'object'
                                  ? JSON.stringify(val)
                                  : String(val)}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ))}

      {/* Available Schema Reference */}
      {visibleSchemaTables.length > 0 && (
        <div className="db-panel overflow-hidden">
          <div className="db-titlebar-muted px-3 py-1.5 text-xs font-bold">
            {targetPath === SQL_ALL_TABLES_TARGET
              ? 'Loaded Tables Schema'
              : `Target Table Schema (${visibleSchemaTables[0]?.name})`}
          </div>
          <div className="grid gap-2.5 p-3.5 sm:grid-cols-2 lg:grid-cols-3">
            {visibleSchemaTables.map((t) => (
              <div key={t.path} className="db-sunken p-2.5">
                <div className="flex items-center justify-between gap-2 border-b border-[#D4D0C8] pb-1">
                  <span className="truncate font-mono text-xs font-bold text-[#000080]">
                    {t.name}
                  </span>
                  <span className="font-mono text-[10px] font-semibold text-[#404040] tabular-nums">
                    {t.path.endsWith('.enc') ? 'ENC (UNLOCKED)' : t.format.toUpperCase()} · {t.rows.length} rows
                  </span>
                </div>
                <div className="mt-1 truncate font-mono text-[11px] text-[#555555]">
                  {t.path}
                </div>
                <div className="mt-1.5 font-mono text-[11px] text-black">
                  {t.columns.length > 0 ? t.columns.join(', ') : '(no columns)'}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
