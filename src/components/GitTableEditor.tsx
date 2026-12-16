import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import {
  ArrowDownUp,
  Download,
  FileCode2,
  Plus,
  Search,
  Table2,
  Trash2,
  Upload,
} from 'lucide-react';
import { parseCsvTable, serializeCsvTable, type CellValue, type TableRow } from '../lib/csvCodec.ts';
import {
  parseJsonTable,
  serializeJsonTable,
  type JsonWrapperKind,
} from '../lib/jsonTableCodec.ts';

export interface ActiveTableFile {
  path: string;
  format: 'json' | 'csv' | 'sql' | 'other';
  content: string;
  dirty: boolean;
}

interface GitTableEditorProps {
  file: ActiveTableFile | null;
  loadingFile: boolean;
  onUpdateContent: (path: string, newContent: string) => void;
  onDeleteFile: (path: string) => void;
  onImportAsNewTable: (filename: string, content: string) => void;
}

function formatCellDisplay(val: CellValue): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'object') return JSON.stringify(val);
  return String(val);
}

function parseUserCellInput(raw: string, previousValue: CellValue): CellValue {
  const trimmed = raw.trim();
  if (trimmed === '') return typeof previousValue === 'string' ? '' : null;
  if (trimmed === 'null') return null;
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (typeof previousValue === 'number' || /^-?\d+(\.\d+)?$/.test(trimmed)) {
    const n = Number(trimmed);
    if (Number.isFinite(n) && /^-?\d+(\.\d+)?$/.test(trimmed)) return n;
  }
  if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    try {
      return JSON.parse(trimmed) as CellValue;
    } catch {
      return raw;
    }
  }
  return raw;
}

export function GitTableEditor({
  file,
  loadingFile,
  onUpdateContent,
  onDeleteFile,
  onImportAsNewTable,
}: GitTableEditorProps) {
  const [viewMode, setViewMode] = useState<'grid' | 'raw'>('grid');
  const [search, setSearch] = useState('');
  const [sortCol, setSortCol] = useState<string | null>(null);
  const [sortDesc, setSortDesc] = useState(false);
  const [editingCell, setEditingCell] = useState<{ rowIdx: number; col: string } | null>(null);
  const [editingValue, setEditingValue] = useState('');
  const [newColName, setNewColName] = useState('');
  const [showAddCol, setShowAddCol] = useState(false);

  const [rawDraft, setRawDraft] = useState('');
  const [rawError, setRawError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setRawDraft(file?.content || '');
    setRawError(null);
    setEditingCell(null);
    setSortCol(null);
    setSearch('');
    if (file && file.format !== 'json' && file.format !== 'csv') {
      setViewMode('raw');
    } else {
      setViewMode('grid');
    }
  }, [file?.path]);

  useEffect(() => {
    if (file && !rawError) {
      setRawDraft(file.content);
    }
  }, [file?.content]);

  if (loadingFile) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-8">
        <div className="space-y-3">
          <div className="h-5 w-48 animate-pulse rounded bg-slate-200" />
          <div className="h-9 w-full animate-pulse rounded bg-slate-100" />
          <div className="h-9 w-full animate-pulse rounded bg-slate-100" />
          <div className="h-9 w-full animate-pulse rounded bg-slate-100" />
        </div>
      </div>
    );
  }

  if (!file) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-10 text-center">
        <Table2 className="mx-auto h-8 w-8 text-slate-400" aria-hidden="true" />
        <h2 className="mt-3 text-base font-semibold text-slate-900">
          Select or Create a Table
        </h2>
        <p className="mx-auto mt-1.5 max-w-md text-sm text-slate-600">
          Pick a JSON or CSV file from the repository sidebar, create a new table, or import a
          local spreadsheet to start reading and writing via Git.
        </p>
        <div className="mt-5 flex justify-center gap-3">
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,.csv,.sql"
            className="hidden"
            onChange={(e: ChangeEvent<HTMLInputElement>) => {
              const picked = e.target.files?.[0];
              if (!picked) return;
              picked.text().then((txt) => {
                onImportAsNewTable(`tables/${picked.name}`, txt);
              });
              e.target.value = '';
            }}
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
          >
            <Upload className="h-3.5 w-3.5" aria-hidden="true" />
            Import JSON / CSV
          </button>
        </div>
      </div>
    );
  }

  // Parse structured table for JSON or CSV
  let parseError: string | null = null;
  let columns: string[] = [];
  let rows: TableRow[] = [];
  let jsonWrapper: JsonWrapperKind = { mode: 'array' };

  if (file.format === 'csv') {
    try {
      const parsed = parseCsvTable(file.content);
      columns = parsed.columns;
      rows = parsed.rows;
    } catch (err) {
      parseError = err instanceof Error ? err.message : 'Unable to parse CSV.';
    }
  } else if (file.format === 'json') {
    try {
      const parsed = parseJsonTable(file.content);
      columns = parsed.columns;
      rows = parsed.rows;
      jsonWrapper = parsed.wrapper;
    } catch (err) {
      parseError = err instanceof Error ? err.message : 'Unable to parse JSON.';
    }
  }

  function commitTableRows(nextColumns: string[], nextRows: TableRow[]) {
    if (!file) return;
    if (file.format === 'csv') {
      onUpdateContent(file.path, serializeCsvTable(nextColumns, nextRows));
    } else if (file.format === 'json') {
      onUpdateContent(file.path, serializeJsonTable(nextRows, jsonWrapper));
    }
  }

  function handleSaveCell(actualRowIndex: number, col: string) {
    const nextRows = rows.map((r, idx) =>
      idx === actualRowIndex
        ? { ...r, [col]: parseUserCellInput(editingValue, r[col]) }
        : r,
    );
    commitTableRows(columns, nextRows);
    setEditingCell(null);
  }

  function handleAddRow() {
    const effectiveCols = columns.length > 0 ? columns : ['id', 'name'];
    const blankRow: TableRow = {};
    for (const c of effectiveCols) {
      if (c === 'id') {
        const maxId = rows.reduce((max, r) => {
          const n = Number(r.id);
          return Number.isFinite(n) && n > max ? n : max;
        }, 0);
        blankRow[c] = maxId + 1;
      } else {
        blankRow[c] = '';
      }
    }
    commitTableRows(effectiveCols, [...rows, blankRow]);
  }

  function handleDeleteRow(actualRowIndex: number) {
    const nextRows = rows.filter((_, idx) => idx !== actualRowIndex);
    commitTableRows(columns, nextRows);
  }

  function handleAddColumn() {
    const col = newColName.trim();
    if (!col || columns.includes(col)) return;
    const nextCols = [...columns, col];
    const nextRows = rows.map((r) => ({ ...r, [col]: '' }));
    commitTableRows(nextCols, nextRows);
    setNewColName('');
    setShowAddCol(false);
  }

  function handleApplyRaw() {
    if (!file) return;
    setRawError(null);
    if (file.format === 'json') {
      try {
        const parsed = JSON.parse(rawDraft);
        onUpdateContent(file.path, JSON.stringify(parsed, null, 2) + '\n');
      } catch (err) {
        setRawError(err instanceof Error ? err.message : 'Invalid JSON syntax.');
      }
      return;
    }
    onUpdateContent(file.path, rawDraft);
  }

  function handleDownloadExport(targetFmt: 'json' | 'csv') {
    if (!file) return;
    let outText = file.content;
    let ext: string = targetFmt;
    if (targetFmt === 'csv' && file.format === 'json') {
      outText = serializeCsvTable(columns, rows);
    } else if (targetFmt === 'json' && file.format === 'csv') {
      outText = serializeJsonTable(rows, { mode: 'array' });
    }
    const base = file.path.split('/').pop()?.replace(/\.(json|csv|sql)$/i, '') || 'table';
    const blob = new Blob([outText], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${base}.${ext}`;
    a.click();
    URL.revokeObjectURL(url);
  }

  // Filter & sort rows while keeping original row indices for safe editing
  const searchLower = search.trim().toLowerCase();
  const indexedRows = rows
    .map((row, originalIndex) => ({ row, originalIndex }))
    .filter(({ row }) => {
      if (!searchLower) return true;
      return columns.some((c) => formatCellDisplay(row[c]).toLowerCase().includes(searchLower));
    });

  if (sortCol) {
    indexedRows.sort((a, b) => {
      const av = a.row[sortCol];
      const bv = b.row[sortCol];
      if (typeof av === 'number' && typeof bv === 'number') {
        return sortDesc ? bv - av : av - bv;
      }
      const cmp = formatCellDisplay(av).localeCompare(formatCellDisplay(bv));
      return sortDesc ? -cmp : cmp;
    });
  }

  const isStructured = (file.format === 'json' || file.format === 'csv') && !parseError;

  return (
    <div className="space-y-4">
      {/* Table Header & Controls */}
      <div className="rounded-xl border border-slate-200 bg-white p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-xs text-slate-500">
              <span className="uppercase">{file.format}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">{rows.length} rows</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">{columns.length} columns</span>
              {file.dirty && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-medium text-amber-700">Modified (unstaged/staged)</span>
                </>
              )}
            </div>
            <h1 className="mt-0.5 truncate font-mono text-base font-semibold text-slate-900">
              {file.path}
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {isStructured && (
              <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
                <button
                  type="button"
                  onClick={() => setViewMode('grid')}
                  className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                    viewMode === 'grid'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Table2 className="h-3.5 w-3.5" aria-hidden="true" />
                  Table Grid
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setRawDraft(file.content);
                    setViewMode('raw');
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                    viewMode === 'raw'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <FileCode2 className="h-3.5 w-3.5" aria-hidden="true" />
                  Raw {file.format.toUpperCase()}
                </button>
              </div>
            )}

            {isStructured && (
              <>
                <button
                  type="button"
                  onClick={() => handleDownloadExport('csv')}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  CSV
                </button>
                <button
                  type="button"
                  onClick={() => handleDownloadExport('json')}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  JSON
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() => onDeleteFile(file.path)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 whitespace-nowrap"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              Delete File
            </button>
          </div>
        </div>

        {isStructured && viewMode === 'grid' && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3">
            <div className="relative min-w-[220px] flex-1 max-w-sm">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"
                aria-hidden="true"
              />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search rows..."
                aria-label="Search table rows"
                className="w-full rounded-lg border border-slate-300 bg-white py-1.5 pl-8 pr-3 text-xs text-slate-900 focus:border-sky-600 focus:outline-none"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {showAddCol ? (
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={newColName}
                    onChange={(e) => setNewColName(e.target.value)}
                    placeholder="column_name"
                    className="w-36 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs focus:border-sky-600 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={handleAddColumn}
                    className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800"
                  >
                    Add
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowAddCol(false)}
                    className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-600 hover:bg-slate-50"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setShowAddCol(true)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  Column
                </button>
              )}

              <button
                type="button"
                onClick={handleAddRow}
                className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                Add Row
              </button>
            </div>
          </div>
        )}
      </div>

      {parseError && (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800">
          Parse error: {parseError}. Edit the raw file below to fix syntax.
        </div>
      )}

      {/* Data Grid View */}
      {isStructured && viewMode === 'grid' ? (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-700">
                  <th className="w-12 px-3 py-2.5 font-mono text-[11px] font-medium text-slate-500">
                    #
                  </th>
                  {columns.map((col) => (
                    <th key={col} className="min-w-[140px] px-3 py-2.5 font-semibold">
                      <button
                        type="button"
                        onClick={() => {
                          if (sortCol === col) setSortDesc((d) => !d);
                          else {
                            setSortCol(col);
                            setSortDesc(false);
                          }
                        }}
                        className="inline-flex items-center gap-1.5 font-mono text-xs text-slate-800 hover:text-sky-700"
                      >
                        <span>{col}</span>
                        <ArrowDownUp className="h-3 w-3 text-slate-400" aria-hidden="true" />
                      </button>
                    </th>
                  ))}
                  <th className="w-14 px-3 py-2.5 text-right font-medium text-slate-500">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {indexedRows.length > 0 ? (
                  indexedRows.map(({ row, originalIndex }, displayIdx) => (
                    <tr key={originalIndex} className="h-10 hover:bg-slate-50/80">
                      <td className="px-3 py-2 font-mono text-[11px] text-slate-400 tabular-nums">
                        {displayIdx + 1}
                      </td>
                      {columns.map((col) => {
                        const isEditing =
                          editingCell?.rowIdx === originalIndex && editingCell?.col === col;
                        const cellVal = row[col];
                        const isNumeric = typeof cellVal === 'number';
                        return (
                          <td
                            key={col}
                            onClick={() => {
                              if (!isEditing) {
                                setEditingCell({ rowIdx: originalIndex, col });
                                setEditingValue(formatCellDisplay(cellVal));
                              }
                            }}
                            className={`cursor-text px-3 py-1.5 align-middle ${
                              isNumeric ? 'font-mono tabular-nums text-slate-900' : 'text-slate-800'
                            }`}
                          >
                            {isEditing ? (
                              <input
                                type="text"
                                autoFocus
                                value={editingValue}
                                onChange={(e) => setEditingValue(e.target.value)}
                                onBlur={() => handleSaveCell(originalIndex, col)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    handleSaveCell(originalIndex, col);
                                  } else if (e.key === 'Escape') {
                                    setEditingCell(null);
                                  }
                                }}
                                className="w-full rounded border border-sky-600 bg-white px-2 py-1 font-mono text-xs text-slate-900 focus:outline-none"
                              />
                            ) : (
                              <div className="max-w-[260px] truncate" title={formatCellDisplay(cellVal)}>
                                {cellVal === null || cellVal === undefined ? (
                                  <span className="font-mono text-slate-300">NULL</span>
                                ) : typeof cellVal === 'boolean' ? (
                                  <span className="font-mono text-sky-700">{String(cellVal)}</span>
                                ) : (
                                  formatCellDisplay(cellVal)
                                )}
                              </div>
                            )}
                          </td>
                        );
                      })}
                      <td className="px-3 py-1.5 text-right">
                        <button
                          type="button"
                          onClick={() => handleDeleteRow(originalIndex)}
                          title="Delete row"
                          className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-700"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td
                      colSpan={columns.length + 2}
                      className="px-4 py-10 text-center text-xs text-slate-500"
                    >
                      {rows.length === 0
                        ? 'This table has 0 rows. Click "Add Row" or run an INSERT statement in SQL Console.'
                        : 'No rows match your search filter.'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <div className="border-t border-slate-100 bg-slate-50/70 px-4 py-2 text-[11px] text-slate-500">
            Click any cell to edit inline. Press Enter to update in memory, then commit staged changes to GitHub.
          </div>
        </div>
      ) : (
        /* Raw Source Editor */
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="mb-3 flex items-center justify-between gap-3">
            <span className="text-xs font-medium text-slate-600">
              Raw {file.format.toUpperCase()} Source
            </span>
            <button
              type="button"
              onClick={handleApplyRaw}
              className="rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap"
            >
              Apply & Stage Edit
            </button>
          </div>
          {rawError && (
            <div role="alert" className="mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
              {rawError}
            </div>
          )}
          <textarea
            value={rawDraft}
            onChange={(e) => setRawDraft(e.target.value)}
            rows={18}
            spellCheck={false}
            aria-label="Raw file editor"
            className="w-full rounded-lg border border-slate-300 bg-slate-950 p-4 font-mono text-xs leading-relaxed text-slate-100 focus:border-sky-600 focus:outline-none"
          />
        </div>
      )}
    </div>
  );
}
