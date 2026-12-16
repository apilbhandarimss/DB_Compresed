import { useState, type KeyboardEvent } from 'react';
import { GitCommitHorizontal, Play, Save, Terminal } from 'lucide-react';
import type { SqlExecutionResult, SqlTableState } from '../lib/sqlEngine.ts';

interface SqlConsoleViewProps {
  tables: SqlTableState[];
  stagedCount: number;
  committing: boolean;
  onExecuteSql: (sqlText: string) => SqlExecutionResult[];
  onSaveSqlFile: (path: string, sqlText: string) => void;
  onCommitNow: (suggestedMessage: string) => Promise<void>;
}

export function SqlConsoleView({
  tables,
  stagedCount,
  committing,
  onExecuteSql,
  onSaveSqlFile,
  onCommitNow,
}: SqlConsoleViewProps) {
  const firstTable = tables[0]?.name || 'users';
  const [sqlText, setSqlText] = useState(
    `SHOW TABLES;\nSELECT * FROM ${firstTable} LIMIT 25;`,
  );
  const [results, setResults] = useState<SqlExecutionResult[] | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [savePath, setSavePath] = useState('queries/query.sql');
  const [showSaveBar, setShowSaveBar] = useState(false);

  function handleRun() {
    setErrorMsg(null);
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

  const sampleTable = tables[0];
  const sampleCols = sampleTable?.columns.slice(0, 3) || ['id', 'name'];

  const presets = [
    { label: 'SHOW TABLES', sql: 'SHOW TABLES;' },
    { label: 'SELECT', sql: `SELECT * FROM ${firstTable} LIMIT 25;` },
    {
      label: 'INSERT',
      sql: `INSERT INTO ${firstTable} (${sampleCols.join(', ')}) VALUES (${sampleCols
        .map((c, i) => (c === 'id' ? '99' : `'sample_${i + 1}'`))
        .join(', ')});`,
    },
    {
      label: 'UPDATE',
      sql: `UPDATE ${firstTable} SET ${sampleCols[sampleCols.length - 1]} = 'updated' WHERE ${sampleCols[0]} = 1;`,
    },
    {
      label: 'DELETE',
      sql: `DELETE FROM ${firstTable} WHERE ${sampleCols[0]} = 99;`,
    },
    {
      label: 'CREATE CSV',
      sql: `CREATE TABLE metrics.csv (id INT, metric TEXT, value NUMBER);\nINSERT INTO metrics.csv (id, metric, value) VALUES (1, 'latency_ms', 18), (2, 'throughput', 420);`,
    },
  ];

  const hasStagedFromSql = results?.some(
    (r) => r.mutatedPaths.length > 0 || r.droppedPaths.length > 0,
  );

  return (
    <div className="space-y-5">
      <div className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Terminal className="h-5 w-5 text-sky-600" aria-hidden="true" />
            <div>
              <h1 className="text-lg font-semibold text-slate-900">
                SQL Read & Write Console
              </h1>
              <p className="text-xs text-slate-600">
                Run SQL directly against JSON and CSV files in your Git repository. Writes stage
                changes for your next Git commit.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowSaveBar((s) => !s)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              <Save className="h-3.5 w-3.5" aria-hidden="true" />
              Save .sql
            </button>
            <button
              type="button"
              onClick={handleRun}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap"
            >
              <Play className="h-3.5 w-3.5" aria-hidden="true" />
              Run SQL (⌘/Ctrl+Enter)
            </button>
          </div>
        </div>

        {showSaveBar && (
          <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
            <input
              type="text"
              value={savePath}
              onChange={(e) => setSavePath(e.target.value)}
              placeholder="queries/report.sql"
              className="min-w-[220px] flex-1 rounded-md border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs focus:border-sky-600 focus:outline-none"
            />
            <button
              type="button"
              onClick={() => {
                onSaveSqlFile(savePath, sqlText);
                setShowSaveBar(false);
              }}
              className="rounded-md bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-700"
            >
              Stage Script in Repo
            </button>
          </div>
        )}

        {/* Quick SQL Template Buttons */}
        <div className="mt-4 flex flex-wrap gap-1.5">
          {presets.map((p) => (
            <button
              key={p.label}
              type="button"
              onClick={() => setSqlText(p.sql)}
              className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 font-mono text-[11px] font-medium text-slate-700 hover:bg-slate-100 hover:text-slate-900 whitespace-nowrap"
            >
              {p.label}
            </button>
          ))}
        </div>

        <textarea
          value={sqlText}
          onChange={(e) => setSqlText(e.target.value)}
          onKeyDown={handleKeyDown}
          rows={7}
          spellCheck={false}
          aria-label="SQL query editor"
          className="mt-3 w-full rounded-lg border border-slate-300 bg-slate-950 p-4 font-mono text-xs leading-relaxed text-slate-100 focus:border-sky-600 focus:outline-none"
        />

        {errorMsg && (
          <div role="alert" className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800">
            {errorMsg}
          </div>
        )}

        {(hasStagedFromSql || stagedCount > 0) && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-sky-200 bg-sky-50 px-4 py-2.5">
            <span className="text-xs font-medium text-sky-900">
              {stagedCount} file change(s) staged from SQL / Table edits and ready to commit.
            </span>
            <button
              type="button"
              disabled={committing}
              onClick={() => onCommitNow('db(sql): apply SQL table mutations')}
              className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-sky-700 disabled:opacity-60 whitespace-nowrap"
            >
              <GitCommitHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
              {committing ? 'Committing...' : 'Commit Staged to Git'}
            </button>
          </div>
        )}
      </div>

      {/* Results Output */}
      {results &&
        results.map((res, idx) => (
          <div key={idx} className="overflow-hidden rounded-xl border border-slate-200 bg-white">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50 px-4 py-2.5 text-xs">
              <code className="truncate font-mono text-slate-800">{res.statement}</code>
              <span className="font-medium text-slate-600 tabular-nums">{res.message}</span>
            </div>

            {res.columns.length > 0 && res.rows.length > 0 && (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-white text-slate-600">
                      {res.columns.map((col) => (
                        <th key={col} className="px-3 py-2 font-mono font-semibold">
                          {col}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {res.rows.map((row, rIdx) => (
                      <tr key={rIdx} className="h-9 hover:bg-slate-50">
                        {res.columns.map((col) => {
                          const val = row[col];
                          return (
                            <td
                              key={col}
                              className={`max-w-[260px] truncate px-3 py-1.5 ${
                                typeof val === 'number'
                                  ? 'font-mono tabular-nums text-slate-900'
                                  : 'text-slate-800'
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
      {tables.length > 0 && (
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <h2 className="text-sm font-semibold text-slate-900">Loaded Tables Schema</h2>
          <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {tables.map((t) => (
              <div key={t.path} className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-mono text-xs font-semibold text-slate-900">
                    {t.name}
                  </span>
                  <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                    {t.format.toUpperCase()} · {t.rows.length} rows
                  </span>
                </div>
                <div className="mt-1 truncate font-mono text-[11px] text-slate-500">
                  {t.path}
                </div>
                <div className="mt-2 font-mono text-[11px] text-slate-700">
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
