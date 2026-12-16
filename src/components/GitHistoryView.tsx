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
    <div className="space-y-6">
      {/* Staged Changes Panel */}
      <div className="rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <GitCommitHorizontal className="h-5 w-5 text-sky-600" aria-hidden="true" />
            <div>
              <h1 className="text-lg font-semibold text-slate-900">
                Staged Database Changes
              </h1>
              <p className="text-xs text-slate-600">
                Target: <code className="font-mono text-slate-800">{repoLabel}</code> · Branch{' '}
                <code className="font-mono text-slate-800">{branch}</code> (
                {mode === 'github' ? 'Direct GitHub Atomic Commit' : 'Local Git Sandbox'})
              </p>
            </div>
          </div>

          {stagedChanges.length > 0 && (
            <button
              type="button"
              onClick={onDiscardAll}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              Discard All
            </button>
          )}
        </div>

        {stagedChanges.length > 0 ? (
          <form onSubmit={handleSubmit} className="mt-5 space-y-4">
            <div className="divide-y divide-slate-100 overflow-hidden rounded-lg border border-slate-200">
              {stagedChanges.map((change) => (
                <div key={change.path} className="bg-white">
                  <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-xs">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className={`font-mono font-semibold uppercase ${
                          change.action === 'delete' ? 'text-red-700' : 'text-emerald-700'
                        }`}
                      >
                        {change.action === 'delete' ? 'DEL' : 'MOD'}
                      </span>
                      <span className="truncate font-mono text-slate-900">{change.path}</span>
                    </div>
                    <div className="flex items-center gap-3">
                      {change.action === 'upsert' && (
                        <button
                          type="button"
                          onClick={() =>
                            setPreviewPath((cur) => (cur === change.path ? null : change.path))
                          }
                          className="text-sky-700 hover:text-sky-800"
                        >
                          {previewPath === change.path ? 'Hide Content' : 'Preview'}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onDiscardChange(change.path)}
                        className="text-slate-500 hover:text-red-700"
                      >
                        Discard
                      </button>
                    </div>
                  </div>
                  {previewPath === change.path && change.content !== undefined && (
                    <pre className="max-h-60 overflow-auto border-t border-slate-100 bg-slate-950 p-4 font-mono text-[11px] leading-relaxed text-slate-100">
                      {change.encoding === 'base64'
                        ? `[Binary base64 payload — ${change.content.length.toLocaleString()} base64 chars, AES-256-GCM encrypted]`
                        : change.content}
                    </pre>
                  )}
                </div>
              ))}
            </div>

            <div className="flex flex-wrap gap-3">
              <input
                type="text"
                value={commitMessage}
                onChange={(e) => setCommitMessage(e.target.value)}
                required
                placeholder="Commit message (e.g. db: insert 3 new user records)"
                aria-label="Git commit message"
                className="min-w-[260px] flex-1 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 focus:border-sky-600 focus:outline-none"
              />
              <button
                type="submit"
                disabled={committing}
                className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-5 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-60 whitespace-nowrap"
              >
                <GitCommitHorizontal className="h-4 w-4" aria-hidden="true" />
                {committing
                  ? 'Committing...'
                  : mode === 'github'
                    ? `Commit & Push (${stagedChanges.length})`
                    : `Commit to Sandbox (${stagedChanges.length})`}
              </button>
            </div>
          </form>
        ) : (
          <div className="mt-4 rounded-lg border border-slate-100 bg-slate-50 px-4 py-6 text-center text-xs text-slate-600">
            Working tree clean. Edit rows in Database or run INSERT/UPDATE/DELETE/CREATE in SQL
            Console to stage changes.
          </div>
        )}
      </div>

      {/* Git Commit Log */}
      <div className="rounded-xl border border-slate-200 bg-white p-6">
        <div className="flex items-center gap-2.5">
          <History className="h-5 w-5 text-sky-600" aria-hidden="true" />
          <h2 className="text-base font-semibold text-slate-900">
            Git Commit History
          </h2>
        </div>

        {commits.length > 0 ? (
          <div className="mt-4 divide-y divide-slate-100 overflow-hidden rounded-lg border border-slate-200">
            {commits.map((c) => (
              <div
                key={c.sha}
                className="flex flex-wrap items-center justify-between gap-3 bg-white px-4 py-3 text-xs"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="truncate font-medium text-slate-900">{c.message}</div>
                  <div className="flex flex-wrap items-center gap-2 text-slate-500">
                    <span className="font-mono text-slate-700">{c.shortSha}</span>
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
                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                  >
                    View on GitHub
                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                  </a>
                )}
              </div>
            ))}
          </div>
        ) : (
          <p className="mt-3 text-xs text-slate-500">No commits found on this branch yet.</p>
        )}
      </div>
    </div>
  );
}
