import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  CheckCircle2,
  Database,
  FolderGit2,
  Github,
  KeyRound,
  Lock,
  Plus,
  ShieldCheck,
  Trash2,
  Unlock,
} from 'lucide-react';
import { githubClient, type AuthStatus, type RepoSummary } from '../lib/githubClient.ts';
import {
  DEFAULT_KEYSTORE_REPO_NAME,
  KEYSTORE_REPO_FILE_PATH,
  sealKeystoreProfiles,
  unsealKeystoreProfiles,
  type EncryptedKeystoreEnvelope,
  type SavedVaultDbProfile,
} from '../lib/keychainVault.ts';

interface AccountKeychainPanelProps {
  onSelectProfileToUnlock: (profile: SavedVaultDbProfile) => Promise<void>;
  draftToSave?: {
    sourceType: 'url' | 'github';
    sourceUrl?: string;
    repoOwner?: string;
    repoName?: string;
    branch?: string;
    manifestPath?: string;
    encPath?: string;
    masterKeyB64: string;
    keyring?: Record<string, string>;
  } | null;
}

export function AccountKeychainPanel({
  onSelectProfileToUnlock,
  draftToSave = null,
}: AccountKeychainPanelProps) {
  const [authStatus, setAuthStatus] = useState<AuthStatus | null>(null);
  const [privateRepos, setPrivateRepos] = useState<RepoSummary[]>([]);
  const [selectedKeystoreRepo, setSelectedKeystoreRepo] = useState<string>(''); // "owner/name"
  const [keystoreBranch, setKeystoreBranch] = useState<string>('main');
  const [keystoreExists, setKeystoreExists] = useState<boolean>(false);
  const [envelope, setEnvelope] = useState<EncryptedKeystoreEnvelope | null>(null);

  const [keychainPassphrase, setKeychainPassphrase] = useState('');
  const [unlockedProfiles, setUnlockedProfiles] = useState<SavedVaultDbProfile[] | null>(null);
  const [saveLabel, setSaveLabel] = useState('My Encrypted Bank');

  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadGitHubAccount = useCallback(async () => {
    try {
      const status = await githubClient.getAuthStatus();
      setAuthStatus(status);
      if (!status.connected) {
        setPrivateRepos([]);
        setUnlockedProfiles(null);
        return;
      }
      const allRepos = await githubClient.listRepos();
      const priv = allRepos.filter((r) => r.private);
      setPrivateRepos(priv);
      if (priv.length > 0) {
        const preferred =
          priv.find((r) => r.name === DEFAULT_KEYSTORE_REPO_NAME) || priv[0];
        setSelectedKeystoreRepo((prev) => prev || preferred.fullName);
        setKeystoreBranch(preferred.defaultBranch);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to check GitHub keychain status.');
    }
  }, []);

  useEffect(() => {
    void loadGitHubAccount();
  }, [loadGitHubAccount]);

  const checkKeystoreFile = useCallback(async (fullName: string, branch: string) => {
    if (!fullName) {
      setKeystoreExists(false);
      setEnvelope(null);
      return;
    }
    const [owner, repo] = fullName.split('/');
    if (!owner || !repo) return;
    try {
      const file = await githubClient.readFile(
        owner,
        repo,
        branch || 'main',
        KEYSTORE_REPO_FILE_PATH,
        'utf8',
      );
      const parsed = JSON.parse(file.content) as EncryptedKeystoreEnvelope;
      setEnvelope(parsed);
      setKeystoreExists(true);
    } catch {
      setEnvelope(null);
      setKeystoreExists(false);
    }
  }, []);

  useEffect(() => {
    if (selectedKeystoreRepo && authStatus?.connected) {
      void checkKeystoreFile(selectedKeystoreRepo, keystoreBranch);
    }
  }, [selectedKeystoreRepo, keystoreBranch, authStatus?.connected, checkKeystoreFile]);

  // Wipe passphrase & decrypted profiles from memory on unmount
  useEffect(() => {
    return () => {
      setKeychainPassphrase('');
      setUnlockedProfiles(null);
    };
  }, []);

  async function handleGitHubLoginPopup() {
    setErrorMsg(null);
    setBusy(true);
    try {
      const { url } = await githubClient.getAuthUrl();
      const popup = window.open(url, 'vaultbank_github_oauth', 'width=640,height=740');
      if (!popup) {
        throw new Error('Popup blocked. Allow popups for this site and try again.');
      }

      await new Promise<void>((resolve, reject) => {
        let finished = false;
        const cleanup = () => {
          window.removeEventListener('message', onMsg);
          window.clearInterval(pollTimer);
        };
        const onMsg = (ev: MessageEvent) => {
          if (ev.origin !== window.location.origin) return;
          if (ev.source !== popup) return;
          if (!ev.data || typeof ev.data !== 'object') return;
          const payload = ev.data as { type?: string; error?: string };
          if (payload.type === 'OAUTH_AUTH_SUCCESS') {
            finished = true;
            cleanup();
            resolve();
          } else if (payload.type === 'OAUTH_AUTH_ERROR') {
            finished = true;
            cleanup();
            reject(new Error(payload.error || 'GitHub sign-in failed.'));
          }
        };
        const pollTimer = window.setInterval(() => {
          if (popup.closed && !finished) {
            cleanup();
            resolve();
          }
        }, 400);
        window.addEventListener('message', onMsg);
      });

      await loadGitHubAccount();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'GitHub sign-in failed.');
    } finally {
      setBusy(false);
    }
  }

  async function handleCreatePrivateKeystoreRepo() {
    setBusy(true);
    setErrorMsg(null);
    try {
      const created = await githubClient.createRepo({
        name: DEFAULT_KEYSTORE_REPO_NAME,
        description: 'Private end-to-end encrypted VaultBank master key vault',
        isPrivate: true,
        seedStarterTables: false,
      });
      await loadGitHubAccount();
      setSelectedKeystoreRepo(created.fullName);
      setKeystoreBranch(created.defaultBranch);
      setStatusMsg(`Created private repository ${created.fullName} for your encrypted master keys.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to create private keystore repo.');
    } finally {
      setBusy(false);
    }
  }

  async function handleUnlockOrCreateKeystore(e: FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setStatusMsg(null);
    setBusy(true);
    try {
      const [owner, repo] = selectedKeystoreRepo.split('/');
      const repoObj = privateRepos.find((r) => r.fullName === selectedKeystoreRepo);
      if (!owner || !repo || !repoObj?.private) {
        throw new Error('Select a private GitHub repository to store your encrypted keychain.');
      }

      if (keystoreExists && envelope) {
        const profiles = await unsealKeystoreProfiles(envelope, keychainPassphrase);
        setUnlockedProfiles(profiles);
        setStatusMsg(`Unlocked ${profiles.length} saved database key(s) from ${repoObj.fullName}.`);
      } else {
        const initialEnvelope = await sealKeystoreProfiles([], keychainPassphrase);
        await githubClient.commitChanges({
          owner,
          repo,
          branch: keystoreBranch || repoObj.defaultBranch,
          message: 'vault: initialize encrypted keystore',
          changes: [
            {
              path: KEYSTORE_REPO_FILE_PATH,
              action: 'upsert',
              content: `${JSON.stringify(initialEnvelope, null, 2)}\n`,
              encoding: 'utf8',
            },
          ],
        });
        setEnvelope(initialEnvelope);
        setKeystoreExists(true);
        setUnlockedProfiles([]);
        setStatusMsg(`Initialized encrypted keystore in ${repoObj.fullName}.`);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to unlock keystore.');
    } finally {
      setBusy(false);
    }
  }

  async function persistProfiles(nextProfiles: SavedVaultDbProfile[], commitMessage: string) {
    const [owner, repo] = selectedKeystoreRepo.split('/');
    const repoObj = privateRepos.find((r) => r.fullName === selectedKeystoreRepo);
    if (!owner || !repo || !repoObj?.private) {
      throw new Error('Keystore must be stored in a private GitHub repository.');
    }
    const nextEnvelope = await sealKeystoreProfiles(nextProfiles, keychainPassphrase);
    await githubClient.commitChanges({
      owner,
      repo,
      branch: keystoreBranch || repoObj.defaultBranch,
      message: commitMessage,
      changes: [
        {
          path: KEYSTORE_REPO_FILE_PATH,
          action: 'upsert',
          content: `${JSON.stringify(nextEnvelope, null, 2)}\n`,
          encoding: 'utf8',
        },
      ],
    });
    setEnvelope(nextEnvelope);
    setKeystoreExists(true);
    setUnlockedProfiles(nextProfiles);
  }

  async function handleSaveDraftProfile() {
    if (!draftToSave || !draftToSave.masterKeyB64.trim()) {
      setErrorMsg('Enter a 256-bit master key and source link/repo above before saving.');
      return;
    }
    if (unlockedProfiles === null) {
      setErrorMsg('Unlock or initialize your private GitHub Keychain first.');
      return;
    }

    setBusy(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const nextProfile: SavedVaultDbProfile = {
        id: crypto.randomUUID(),
        label: saveLabel.trim() || 'Saved Encrypted Bank',
        sourceType: draftToSave.sourceType,
        sourceUrl: draftToSave.sourceUrl,
        repoOwner: draftToSave.repoOwner,
        repoName: draftToSave.repoName,
        branch: draftToSave.branch,
        manifestPath: draftToSave.manifestPath,
        encPath: draftToSave.encPath,
        masterKeyB64: draftToSave.masterKeyB64.trim(),
        keyring: draftToSave.keyring,
        updatedAt: new Date().toISOString(),
      };
      const updated = [nextProfile, ...unlockedProfiles];
      await persistProfiles(updated, `vault: save key profile "${nextProfile.label}"`);
      setStatusMsg(`Encrypted & saved "${nextProfile.label}" to your private GitHub keychain.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save key profile.');
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteProfile(id: string) {
    if (!unlockedProfiles) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const updated = unlockedProfiles.filter((p) => p.id !== id);
      await persistProfiles(updated, 'vault: remove saved key profile');
      setStatusMsg('Removed profile from encrypted GitHub keychain.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to remove profile.');
    } finally {
      setBusy(false);
    }
  }

  function handleLockKeychain() {
    setUnlockedProfiles(null);
    setKeychainPassphrase('');
    setStatusMsg('Locked account keychain and cleared decrypted keys from memory.');
  }

  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <KeyRound className="h-4 w-4 text-sky-600" aria-hidden="true" />
          <h3 className="text-sm font-semibold text-slate-900">
            Saved Master Keys (Encrypted GitHub Account Keychain)
          </h3>
        </div>

        {authStatus?.connected && authStatus.user && (
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
            <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
            @{authStatus.user.login}
          </span>
        )}
      </div>

      <p className="text-xs leading-relaxed text-slate-600">
        Save your <code className="font-mono">BANK_MASTER_KEY_B64</code> and external database links
        or repos directly in a <strong>private</strong> repository in your GitHub account,
        end-to-end encrypted in your browser with <code className="font-mono">PBKDF2-SHA256</code> +{' '}
        <code className="font-mono">AES-256-GCM</code> before upload.
      </p>

      {statusMsg && (
        <div className="rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-xs text-sky-900">
          {statusMsg}
        </div>
      )}
      {errorMsg && (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
          {errorMsg}
        </div>
      )}

      {!authStatus?.connected ? (
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={busy || authStatus?.oauthConfigured === false}
            onClick={handleGitHubLoginPopup}
            className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            <Github className="h-3.5 w-3.5" aria-hidden="true" />
            Sign in with GitHub to Access Saved Keys
          </button>
          {authStatus?.oauthConfigured === false && (
            <span className="text-xs text-amber-800">
              Configure <code className="font-mono">GITHUB_CLIENT_ID</code> &{' '}
              <code className="font-mono">GITHUB_CLIENT_SECRET</code> to enable GitHub account saving.
            </span>
          )}
        </div>
      ) : privateRepos.length === 0 ? (
        <div className="space-y-3 rounded-lg border border-slate-200 bg-white p-4">
          <p className="text-xs text-slate-700">
            For security, saved master keys can only be stored in a <strong>private</strong> GitHub
            repository. Create a private <code className="font-mono">{DEFAULT_KEYSTORE_REPO_NAME}</code>{' '}
            repository in your account to store your encrypted keychain.
          </p>
          <button
            type="button"
            disabled={busy}
            onClick={handleCreatePrivateKeystoreRepo}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-60"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            Create Private Keystore Repo ({DEFAULT_KEYSTORE_REPO_NAME})
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="keystore-repo-select" className="block text-xs font-medium text-slate-700">
                Private Keystore Repository
              </label>
              <select
                id="keystore-repo-select"
                value={selectedKeystoreRepo}
                onChange={(e) => {
                  const full = e.target.value;
                  setSelectedKeystoreRepo(full);
                  const found = privateRepos.find((r) => r.fullName === full);
                  if (found) setKeystoreBranch(found.defaultBranch);
                  setUnlockedProfiles(null);
                }}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs"
              >
                {privateRepos.map((r) => (
                  <option key={r.id} value={r.fullName}>
                    {r.fullName} (private)
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-end">
              {!privateRepos.some((r) => r.name === DEFAULT_KEYSTORE_REPO_NAME) && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleCreatePrivateKeystoreRepo}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  New Private {DEFAULT_KEYSTORE_REPO_NAME}
                </button>
              )}
            </div>
          </div>

          {unlockedProfiles === null ? (
            <form onSubmit={handleUnlockOrCreateKeystore} className="flex flex-wrap items-end gap-2.5">
              <div className="min-w-[220px] flex-1">
                <label htmlFor="keychain-pass" className="block text-xs font-medium text-slate-700">
                  {keystoreExists
                    ? 'Keychain Passphrase (to decrypt saved keys)'
                    : 'Create Keychain Passphrase (min 8 chars)'}
                </label>
                <input
                  id="keychain-pass"
                  type="password"
                  required
                  minLength={8}
                  value={keychainPassphrase}
                  onChange={(e) => setKeychainPassphrase(e.target.value)}
                  placeholder="Enter your keychain passphrase"
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs focus:border-sky-600 focus:outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={busy}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-60"
              >
                <Unlock className="h-3.5 w-3.5" aria-hidden="true" />
                {keystoreExists ? 'Unlock Saved Keys' : 'Initialize Encrypted Keystore'}
              </button>
            </form>
          ) : (
            <div className="space-y-3 rounded-lg border border-slate-200 bg-white p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
                  <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                  Keychain Unlocked ({unlockedProfiles.length} saved)
                </span>
                <button
                  type="button"
                  onClick={handleLockKeychain}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                >
                  <Lock className="h-3 w-3" aria-hidden="true" />
                  Lock Keychain
                </button>
              </div>

              {draftToSave && draftToSave.masterKeyB64.trim() && (
                <div className="flex flex-wrap items-end gap-2 rounded-lg border border-sky-200 bg-sky-50/70 p-2.5">
                  <div className="min-w-[180px] flex-1">
                    <label htmlFor="save-profile-label" className="block text-[11px] font-medium text-slate-700">
                      Save Current Link / Repo + Master Key as
                    </label>
                    <input
                      id="save-profile-label"
                      type="text"
                      value={saveLabel}
                      onChange={(e) => setSaveLabel(e.target.value)}
                      placeholder="e.g. IOE Question Bank 2026"
                      className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs"
                    />
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleSaveDraftProfile}
                    className="inline-flex items-center gap-1.5 rounded-md bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-700 disabled:opacity-60"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    Save to Account
                  </button>
                </div>
              )}

              {unlockedProfiles.length === 0 ? (
                <p className="py-2 text-xs text-slate-500">
                  No saved master keys yet. Enter a database link/repo + master key above and click
                  "Save to Account".
                </p>
              ) : (
                <div className="space-y-2">
                  {unlockedProfiles.map((p) => (
                    <div
                      key={p.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 px-3 py-2 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 font-semibold text-slate-900">
                          {p.sourceType === 'github' ? (
                            <FolderGit2 className="h-3.5 w-3.5 text-sky-600" aria-hidden="true" />
                          ) : (
                            <Database className="h-3.5 w-3.5 text-sky-600" aria-hidden="true" />
                          )}
                          <span>{p.label}</span>
                        </div>
                        <div className="truncate font-mono text-[11px] text-slate-500">
                          {p.sourceType === 'github'
                            ? `${p.repoOwner}/${p.repoName}@${p.branch} · ${p.encPath}`
                            : p.sourceUrl}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void onSelectProfileToUnlock(p)}
                          className="rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-60"
                        >
                          Unlock Bank
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleDeleteProfile(p.id)}
                          aria-label={`Delete ${p.label}`}
                          className="rounded-md border border-slate-200 p-1.5 text-red-600 hover:bg-red-50"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
