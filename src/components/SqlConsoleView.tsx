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
    <div className="space-y-4">
      <div className="db-panel overflow-hidden">
        <div className="db-titlebar-muted flex flex-wrap items-center justify-between gap-2 px-3 py-1.5">
          <div className="flex items-center gap-2">
            <Terminal className="h-3.5 w-3.5" aria-hidden="true" />
            <h1 className="text-xs font-bold tracking-wide">
              SQL Read &amp; Write Console
            </h1>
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
              className="db-btn-primary inline-flex items-center gap-1 px-3 py-0.5 text-[11px] font-bold whitespace-nowrap"
            >
              <Play className="h-3 w-3" aria-hidden="true" />
              Run SQL (⌘/Ctrl+Enter)
            </button>
          </div>
        </div>

        <div className="p-3.5">
          <p className="text-xs text-[#222222]">
            Run SQL directly against JSON and CSV files in your Git repository. Writes stage changes
            for your next Git commit.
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
                onClick={() => setSqlText(p.sql)}
                className="db-btn px-2.5 py-1 font-mono text-[11px] font-bold whitespace-nowrap"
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
            className="db-sunken mt-2.5 w-full bg-[#0B1020] p-3 font-mono text-xs leading-relaxed text-[#E2E8F0] focus:outline-none"
          />

          {errorMsg && (
            <div role="alert" className="mt-2.5 border border-[#800000] bg-[#FEE2E2] px-3 py-2 text-xs text-[#800000]">
              {errorMsg}
            </div>
          )}

          {(hasStagedFromSql || stagedCount > 0) && (
            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-3 border border-[#000080] bg-[#DCE8FA] px-3 py-2">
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
      {tables.length > 0 && (
        <div className="db-panel overflow-hidden">
          <div className="db-titlebar-muted px-3 py-1.5 text-xs font-bold">
            Loaded Tables Schema
          </div>
          <div className="grid gap-2.5 p-3.5 sm:grid-cols-2 lg:grid-cols-3">
            {tables.map((t) => (
              <div key={t.path} className="db-sunken p-2.5">
                <div className="flex items-center justify-between gap-2 border-b border-[#D4D0C8] pb-1">
                  <span className="truncate font-mono text-xs font-bold text-[#000080]">
                    {t.name}
                  </span>
                  <span className="font-mono text-[10px] font-semibold text-[#404040] tabular-nums">
                    {t.format.toUpperCase()} · {t.rows.length} rows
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
