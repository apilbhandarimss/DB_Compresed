import { useMemo, useState } from 'react';
import {
  ArrowDownUp,
  ChevronLeft,
  ChevronRight,
  Columns,
  Plus,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  formatAutoCellDisplay,
  parseAutoCellInput,
  type AutoDatasetAnalysis,
} from '../lib/autoDatasetDetector.ts';

interface AutoDataTableViewProps {
  analysis: AutoDatasetAnalysis;
  onUpdateCell?: (originalIndex: number, col: string, nextValue: unknown) => void;
  onAddRow?: () => void;
  onAddColumn?: (columnName: string) => void;
  onDeleteRow?: (originalIndex: number) => void;
  onLoadQuestions?: () => void;
  readOnly?: boolean;
}

export function AutoDataTableView({
  analysis,
  onUpdateCell,
  onAddRow,
  onAddColumn,
  onDeleteRow,
  onLoadQuestions,
  readOnly = false,
}: AutoDataTableViewProps) {
  const [search, setSearch] = useState('');
  const [sortCol, setSortCol] = useState<string | null>(null);
  const [sortDesc, setSortDesc] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [editingCell, setEditingCell] = useState<{ rowIdx: number; col: string } | null>(null);
  const [editingValue, setEditingValue] = useState('');
  const [showAddCol, setShowAddCol] = useState(false);
  const [newColName, setNewColName] = useState('');

  const displayColumns = useMemo(
    () => [...analysis.groupColumns, ...analysis.columns],
    [analysis.groupColumns, analysis.columns],
  );

  const filteredAndSorted = useMemo(() => {
    const qLower = search.trim().toLowerCase();
    const list = analysis.rows
      .map((row, originalIndex) => {
        const loc = analysis.rowLocations[originalIndex];
        return { row, loc, originalIndex };
      })
      .filter(({ row, loc }) => {
        if (!qLower) return true;
        if (loc?.pathKeys.some((pk) => pk.toLowerCase().includes(qLower))) return true;
        return analysis.columns.some((c) =>
          formatAutoCellDisplay(row[c]).toLowerCase().includes(qLower),
        );
      });

    if (sortCol) {
      list.sort((a, b) => {
        const getVal = (item: typeof a): unknown => {
          if (sortCol === '_group') return item.loc?.pathKeys[0] ?? '';
          if (sortCol === '_subgroup') return item.loc?.pathKeys[1] ?? '';
          return item.row[sortCol];
        };
        const av = getVal(a);
        const bv = getVal(b);
        if (typeof av === 'number' && typeof bv === 'number') {
          return sortDesc ? bv - av : av - bv;
        }
        const cmp = formatAutoCellDisplay(av).localeCompare(formatAutoCellDisplay(bv), undefined, {
          numeric: true,
          sensitivity: 'base',
        });
        return sortDesc ? -cmp : cmp;
      });
    }

    return list;
  }, [analysis.rows, analysis.rowLocations, analysis.columns, search, sortCol, sortDesc]);

  const totalPages = Math.max(1, Math.ceil(filteredAndSorted.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pageItems = filteredAndSorted.slice((safePage - 1) * pageSize, safePage * pageSize);

  function commitCellEdit(originalIndex: number, col: string, previousValue: unknown) {
    if (onUpdateCell) {
      onUpdateCell(originalIndex, col, parseAutoCellInput(editingValue, previousValue));
    }
    setEditingCell(null);
  }

  function handleConfirmAddColumn() {
    const col = newColName.trim();
    if (!col || analysis.columns.includes(col) || col.startsWith('_')) return;
    onAddColumn?.(col);
    setNewColName('');
    setShowAddCol(false);
  }

  return (
    <div className="space-y-3">
      {/* Auto-Detected Fields Strip */}
      <div className="db-panel p-3 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1 font-bold text-[#000080]">
              <Columns className="h-3.5 w-3.5" aria-hidden="true" />
              Auto-Detected Schema ({analysis.shape.kind})
            </span>
            <span className="font-mono text-[11px] text-[#333333] tabular-nums">
              {analysis.fields.length} field{analysis.fields.length === 1 ? '' : 's'} ·{' '}
              {analysis.totalRows.toLocaleString()} record{analysis.totalRows === 1 ? '' : 's'}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-[#222222]">
            {analysis.fields.slice(0, 10).map((f) => (
              <span
                key={f.name}
                title={f.sample ? `Sample: ${f.sample}` : f.name}
                className="border border-[#808080] bg-white px-1.5 py-0.5 text-black"
              >
                <span className="font-bold">{f.name}</span>
                <span className="text-[#555555]">:{f.kind}</span>
              </span>
            ))}
            {analysis.fields.length > 10 && (
              <span className="text-[#404040]">+{analysis.fields.length - 10} more</span>
            )}
          </div>
        </div>

        {/* Conditional Question Format Detection Banner */}
        {analysis.questionDetection.detected && onLoadQuestions && (
          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2.5 border border-[#166534] bg-[#DCFCE7] px-3 py-2 text-[#14532D]">
            <div className="flex items-center gap-2 text-xs">
              <Sparkles className="h-4 w-4 shrink-0 text-[#166534]" aria-hidden="true" />
              <span>
                <strong>Question Format Detected</strong> ({analysis.totalRows.toLocaleString()}{' '}
                record{analysis.totalRows === 1 ? '' : 's'} with{' '}
                <code className="font-mono font-bold">question</code> /{' '}
                <code className="font-mono font-bold">options</code> /{' '}
                <code className="font-mono font-bold">chapter</code> fields).
              </span>
            </div>
            <button
              type="button"
              onClick={onLoadQuestions}
              className="db-btn-primary inline-flex items-center gap-1.5 px-3 py-1 text-xs font-bold whitespace-nowrap"
            >
              Load Questions View
            </button>
          </div>
        )}

        {/* Toolbar */}
        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-[#808080] pt-2.5">
          <div className="relative min-w-[200px] flex-1 max-w-sm">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#404040]"
              aria-hidden="true"
            />
            <input
              type="search"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Filter rows across detected fields..."
              aria-label="Filter auto-detected rows"
              className="db-input w-full py-1 pl-8 pr-2.5 text-xs"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {!readOnly && onAddColumn && (
              showAddCol ? (
                <div className="flex items-center gap-1">
                  <input
                    type="text"
                    value={newColName}
                    onChange={(e) => setNewColName(e.target.value)}
                    placeholder="field_name"
                    className="db-input w-32 px-2 py-1 font-mono text-xs"
                  />
                  <button
                    type="button"
                    onClick={handleConfirmAddColumn}
                    className="db-btn-primary px-2 py-1 text-xs font-bold"
                  >
                    Add
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowAddCol(false)}
                    className="db-btn px-2 py-1 text-xs"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setShowAddCol(true)}
                  className="db-btn inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold whitespace-nowrap"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  Column
                </button>
              )
            )}

            {!readOnly && onAddRow && (
              <button
                type="button"
                onClick={onAddRow}
                className="db-btn-primary inline-flex items-center gap-1 px-3 py-1 text-xs font-bold whitespace-nowrap"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                Add Row
              </button>
            )}

            <select
              aria-label="Rows per page"
              value={pageSize}
              onChange={(e) => {
                setPageSize(Number(e.target.value));
                setPage(1);
              }}
              className="db-input px-2 py-1 font-mono text-xs"
            >
              <option value={15}>15 / pg</option>
              <option value={25}>25 / pg</option>
              <option value={50}>50 / pg</option>
              <option value={100}>100 / pg</option>
            </select>
          </div>
        </div>
      </div>

      {/* Auto-Columned Datasheet */}
      <div className="db-panel p-1.5">
        <div className="db-sunken overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr>
                <th className="db-th w-12 px-2.5 py-1.5 font-mono text-[11px] font-bold">#</th>
                {displayColumns.map((col) => (
                  <th key={col} className="db-th min-w-[140px] px-2.5 py-1.5 font-bold">
                    <button
                      type="button"
                      onClick={() => {
                        if (sortCol === col) setSortDesc((d) => !d);
                        else {
                          setSortCol(col);
                          setSortDesc(false);
                        }
                        setPage(1);
                      }}
                      className="inline-flex items-center gap-1.5 font-mono text-xs text-black hover:text-[#000080] whitespace-nowrap"
                    >
                      <span>{col === '_group' ? 'group' : col === '_subgroup' ? 'subgroup' : col}</span>
                      <ArrowDownUp className="h-3 w-3 text-[#404040]" aria-hidden="true" />
                    </button>
                  </th>
                ))}
                {!readOnly && onDeleteRow && (
                  <th className="db-th w-14 px-2.5 py-1.5 text-right font-bold">Actions</th>
                )}
              </tr>
            </thead>
            <tbody>
              {pageItems.length > 0 ? (
                pageItems.map(({ row, loc, originalIndex }, displayIdx) => (
                  <tr
                    key={originalIndex}
                    className={`h-8 border-b border-[#C0C0C0] hover:bg-[#DCE8FA] ${
                      displayIdx % 2 === 0 ? 'bg-white' : 'bg-[#F4F3EE]'
                    }`}
                  >
                    <td className="border-r border-[#D4D0C8] bg-[#EFECE4] px-2.5 py-1 font-mono text-[11px] text-[#404040] tabular-nums">
                      {(safePage - 1) * pageSize + displayIdx + 1}
                    </td>

                    {displayColumns.map((col) => {
                      const isGroupCol = col === '_group' || col === '_subgroup';
                      const cellVal =
                        col === '_group'
                          ? loc?.pathKeys[0] ?? ''
                          : col === '_subgroup'
                            ? loc?.pathKeys[1] ?? ''
                            : row[col];

                      const canEditCell = !readOnly && !isGroupCol && Boolean(onUpdateCell);
                      const isEditing =
                        canEditCell &&
                        editingCell?.rowIdx === originalIndex &&
                        editingCell?.col === col;
                      const isNumeric = typeof cellVal === 'number';
                      const formatted = formatAutoCellDisplay(cellVal);

                      return (
                        <td
                          key={col}
                          onClick={() => {
                            if (canEditCell && !isEditing) {
                              setEditingCell({ rowIdx: originalIndex, col });
                              setEditingValue(formatted);
                            }
                          }}
                          className={`border-r border-[#D4D0C8] px-2.5 py-1 align-middle ${
                            canEditCell ? 'cursor-text' : ''
                          } ${isNumeric ? 'font-mono tabular-nums text-black' : 'text-black'} ${
                            isGroupCol ? 'bg-[#F9F8F4] font-mono text-[11px] font-semibold text-[#000080]' : ''
                          }`}
                        >
                          {isEditing ? (
                            <input
                              type="text"
                              autoFocus
                              value={editingValue}
                              onChange={(e) => setEditingValue(e.target.value)}
                              onBlur={() => commitCellEdit(originalIndex, col, cellVal)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  commitCellEdit(originalIndex, col, cellVal);
                                } else if (e.key === 'Escape') {
                                  setEditingCell(null);
                                }
                              }}
                              className="w-full border border-[#000080] bg-[#FFFFE1] px-1.5 py-0.5 font-mono text-xs text-black focus:outline-none"
                            />
                          ) : (
                            <div className="max-w-[280px] truncate" title={formatted}>
                              {cellVal === null || cellVal === undefined ? (
                                <span className="font-mono text-[#808080]">NULL</span>
                              ) : typeof cellVal === 'boolean' ? (
                                <span className="font-mono font-semibold text-[#000080]">
                                  {String(cellVal)}
                                </span>
                              ) : (
                                formatted
                              )}
                            </div>
                          )}
                        </td>
                      );
                    })}

                    {!readOnly && onDeleteRow && (
                      <td className="px-2.5 py-1 text-right">
                        <button
                          type="button"
                          onClick={() => onDeleteRow(originalIndex)}
                          title="Delete row"
                          className="db-btn px-1.5 py-0.5 text-[#800000]"
                        >
                          <Trash2 className="h-3 w-3" aria-hidden="true" />
                        </button>
                      </td>
                    )}
                  </tr>
                ))
              ) : (
                <tr>
                  <td
                    colSpan={displayColumns.length + (!readOnly && onDeleteRow ? 2 : 1)}
                    className="px-4 py-8 text-center text-xs text-[#404040]"
                  >
                    {analysis.totalRows === 0
                      ? 'Dataset has 0 records.'
                      : 'No rows match your current filter.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 border-t border-[#808080] bg-[#D4D0C8] px-2 py-1 text-[11px] text-[#222222]">
          <span>
            {readOnly
              ? 'Read-only preview from worker memory.'
              : 'Click any cell to edit inline and press Enter.'}{' '}
            Showing {pageItems.length} of {filteredAndSorted.length.toLocaleString()} matched rows.
          </span>

          {totalPages > 1 && (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={safePage <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="db-btn inline-flex items-center gap-1 px-2 py-0.5 font-semibold"
              >
                <ChevronLeft className="h-3 w-3" aria-hidden="true" />
                Prev
              </button>
              <span className="db-sunken px-2 py-0.5 font-mono font-bold tabular-nums">
                {safePage} / {totalPages.toLocaleString()}
              </span>
              <button
                type="button"
                disabled={safePage >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="db-btn inline-flex items-center gap-1 px-2 py-0.5 font-semibold"
              >
                Next
                <ChevronRight className="h-3 w-3" aria-hidden="true" />
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
