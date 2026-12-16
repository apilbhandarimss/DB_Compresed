import { useState, type FormEvent } from 'react';
import { ExternalLink, GitCommitHorizontal, History, RotateCcw } from 'lucide-react';
import type { RepoChangeInput, RepoCommitSummary } from '../lib/githubClient.ts';

interface GitHistoryViewProps {
  repoLabel: string;
  branch: string;
  mode: 'github' | 'sandbox';
  stagedChanges: RepoChangeInput[];
  commits: RepoCommitSummary[];
  committing: boolean;
  onCommit: (message: string) => Promise<void>;
  onDiscardChange: (path: string) => void;
  onDiscardAll: () => void;
}

export function GitHistoryView({
  repoLabel,
  branch,
  mode,
  stagedChanges,
  commits,
  committing,
  onCommit,
  onDiscardChange,
  onDiscardAll,
}: GitHistoryViewProps) {
  const [commitMessage, setCommitMessage] = useState('db: update repository tables');
  const [previewPath, setPreviewPath] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (stagedChanges.length === 0 || !commitMessage.trim()) return;
    await onCommit(commitMessage.trim());
    setCommitMessage('db: update repository tables');
    setPreviewPath(null);
  }

  return (
    <div className="space-y-4">
      {/* Staged Changes Panel */}
      <div className="db-panel overflow-hidden">
        <div className="db-titlebar-muted flex flex-wrap items-center justify-between gap-2 px-3 py-1.5">
          <div className="flex items-center gap-2">
            <GitCommitHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
            <h1 className="text-xs font-bold tracking-wide">
              Staged Database Changes
            </h1>
          </div>

          {stagedChanges.length > 0 && (
            <button
              type="button"
              onClick={onDiscardAll}
              className="db-btn inline-flex items-center gap-1 px-2.5 py-0.5 text-[11px] font-semibold whitespace-nowrap"
            >
              <RotateCcw className="h-3 w-3" aria-hidden="true" />
              Discard All
            </button>
          )}
        </div>

        <div className="p-3.5">
          <p className="text-xs text-[#222222]">
            Target: <code className="font-mono font-bold text-black">{repoLabel}</code> · Branch{' '}
            <code className="font-mono font-bold text-black">{branch}</code> (
            {mode === 'github' ? 'Direct GitHub Atomic Commit' : 'Local Git Sandbox'})
          </p>

          {stagedChanges.length > 0 ? (
            <form onSubmit={handleSubmit} className="mt-3 space-y-3">
              <div className="db-sunken divide-y divide-[#D4D0C8]">
                {stagedChanges.map((change) => (
                  <div key={change.path} className="bg-white">
                    <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span
                          className={`border px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase ${
                            change.action === 'delete'
                              ? 'border-[#800000] bg-[#FEE2E2] text-[#800000]'
                              : 'border-[#166534] bg-[#DCFCE7] text-[#14532D]'
                          }`}
                        >
                          {change.action === 'delete' ? 'DEL' : 'MOD'}
                        </span>
                        <span className="truncate font-mono text-black">{change.path}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        {change.action === 'upsert' && (
                          <button
                            type="button"
                            onClick={() =>
                              setPreviewPath((cur) => (cur === change.path ? null : change.path))
                            }
                            className="db-btn px-2 py-0.5 text-[11px] font-medium"
                          >
                            {previewPath === change.path ? 'Hide Content' : 'Preview'}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onDiscardChange(change.path)}
                          className="db-btn px-2 py-0.5 text-[11px] font-medium text-[#800000]"
                        >
                          Discard
                        </button>
                      </div>
                    </div>
                    {previewPath === change.path && change.content !== undefined && (
                      <pre className="max-h-60 overflow-auto border-t border-[#808080] bg-[#0B1020] p-3 font-mono text-[11px] leading-relaxed text-[#E2E8F0]">
                        {change.encoding === 'base64'
                          ? `[Binary base64 payload — ${change.content.length.toLocaleString()} base64 chars, AES-256-GCM encrypted]`
                          : change.content}
                      </pre>
                    )}
                  </div>
                ))}
              </div>

              <div className="flex flex-wrap gap-2">
                <input
                  type="text"
                  value={commitMessage}
                  onChange={(e) => setCommitMessage(e.target.value)}
                  required
                  placeholder="Commit message (e.g. db: insert 3 new user records)"
                  aria-label="Git commit message"
                  className="db-input min-w-[260px] flex-1 px-2.5 py-1.5 text-xs"
                />
                <button
                  type="submit"
                  disabled={committing}
                  className="db-btn-primary inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-bold whitespace-nowrap"
                >
                  <GitCommitHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                  {committing
                    ? 'Committing...'
                    : mode === 'github'
                      ? `Commit & Push (${stagedChanges.length})`
                      : `Commit to Sandbox (${stagedChanges.length})`}
                </button>
              </div>
            </form>
          ) : (
            <div className="db-sunken mt-3 px-4 py-5 text-center text-xs text-[#404040]">
              Working tree clean. Edit rows in Database or run INSERT/UPDATE/DELETE/CREATE in SQL
              Console to stage changes.
            </div>
          )}
        </div>
      </div>

      {/* Git Commit Log */}
      <div className="db-panel overflow-hidden">
        <div className="db-titlebar-muted flex items-center gap-2 px-3 py-1.5">
          <History className="h-3.5 w-3.5" aria-hidden="true" />
          <h2 className="text-xs font-bold tracking-wide">
            Git Commit History
          </h2>
        </div>

        <div className="p-3.5">
          {commits.length > 0 ? (
            <div className="db-sunken divide-y divide-[#D4D0C8]">
              {commits.map((c, idx) => (
                <div
                  key={c.sha}
                  className={`flex flex-wrap items-center justify-between gap-3 px-3 py-2 text-xs ${
                    idx % 2 === 0 ? 'bg-white' : 'bg-[#F4F3EE]'
                  }`}
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="truncate font-bold text-black">{c.message}</div>
                    <div className="flex flex-wrap items-center gap-2 text-[#404040]">
                      <span className="font-mono font-semibold text-[#000080]">{c.shortSha}</span>
                      <span aria-hidden="true">·</span>
                      <span>{c.authorName}</span>
                      {c.date && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">
                            {new Date(c.date).toLocaleString()}
                          </span>
                        </>
                      )}
                    </div>
                  </div>

                  {c.htmlUrl && c.htmlUrl !== '#sandbox' && (
                    <a
                      href={c.htmlUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="db-btn inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold whitespace-nowrap"
                    >
                      View on GitHub
                      <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    </a>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <p className="text-xs text-[#404040]">No commits found on this branch yet.</p>
          )}
        </div>
      </div>
    </div>
  );
}
