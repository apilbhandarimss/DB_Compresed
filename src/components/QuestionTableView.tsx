import { Fragment, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  ChevronDown,
  ChevronRight,
  Pencil,
  Trash2,
} from 'lucide-react';
import type { QuestionOption, QuestionRecord } from '../shared/types.ts';
import type { QuestionSortField } from '../workers/bankDecryptWorker.ts';
import { MathText } from './MathText.tsx';
import { SafeSvgViewer } from './SafeSvgViewer.tsx';

interface QuestionTableViewProps {
  items: QuestionRecord[];
  sortBy?: QuestionSortField;
  sortDir?: 'asc' | 'desc';
  onSort?: (field: QuestionSortField) => void;
  onEdit?: (item: QuestionRecord) => void;
  onDelete?: (item: QuestionRecord) => void;
}

function getOptionText(opt: string | QuestionOption): string {
  return typeof opt === 'string' ? opt : opt.text;
}

function getOptionKey(opt: string | QuestionOption, idx: number): string {
  if (typeof opt === 'string') return opt;
  return opt.id || opt.label || String(idx);
}

function isCorrectOption(
  opt: string | QuestionOption,
  idx: number,
  answer: QuestionRecord['answer'],
): boolean {
  if (answer === undefined || answer === null) return false;
  if (Array.isArray(answer) && answer.length === 0) return false;
  if (!Array.isArray(answer) && String(answer).trim().length === 0) return false;

  const optText = getOptionText(opt);
  const optKey = getOptionKey(opt, idx);
  if (Array.isArray(answer)) {
    return answer.includes(optText) || answer.includes(optKey);
  }
  if (typeof answer === 'number') {
    return idx === answer;
  }
  return optText.trim() === String(answer).trim() || optKey === String(answer);
}

export function QuestionTableView({
  items,
  sortBy = 'default',
  sortDir = 'asc',
  onSort,
  onEdit,
  onDelete,
}: QuestionTableViewProps) {
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const letters = ['A', 'B', 'C', 'D', 'E', 'F'];

  function toggleRow(idStr: string) {
    setExpandedIds((prev) => ({ ...prev, [idStr]: !prev[idStr] }));
  }

  function renderSortIcon(field: QuestionSortField) {
    if (sortBy !== field) {
      return <ArrowUpDown className="h-3 w-3 text-[#404040]" aria-hidden="true" />;
    }
    return sortDir === 'asc' ? (
      <ArrowUp className="h-3 w-3 text-[#000080]" aria-hidden="true" />
    ) : (
      <ArrowDown className="h-3 w-3 text-[#000080]" aria-hidden="true" />
    );
  }

  function SortHeader({
    field,
    label,
    className = '',
  }: {
    field: QuestionSortField;
    label: string;
    className?: string;
  }) {
    if (!onSort) {
      return <th className={`db-th px-2.5 py-2 font-bold text-black ${className}`}>{label}</th>;
    }
    return (
      <th className={`db-th px-2.5 py-2 font-bold text-black ${className}`}>
        <button
          type="button"
          onClick={() => onSort(field)}
          className="inline-flex w-full items-center justify-between gap-1 text-left hover:text-[#000080] whitespace-nowrap"
        >
          <span>{label}</span>
          {renderSortIcon(field)}
        </button>
      </th>
    );
  }

  return (
    <div className="db-sunken overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[880px] border-collapse text-left text-xs">
          <thead>
            <tr>
              <th className="db-th w-9 px-1.5 py-2 text-center font-bold text-black" aria-label="Expand row">
                #
              </th>
              <SortHeader field="id" label="ID" className="w-32" />
              <SortHeader field="chapter_no" label="Ch #" className="w-20" />
              <SortHeader field="chapter" label="Chapter" className="w-44" />
              <th className="db-th px-2.5 py-2 font-bold text-black">Question</th>
              <th className="db-th w-[340px] px-2.5 py-2 font-bold text-black">Options</th>
              {(onEdit || onDelete) && (
                <th className="db-th w-32 px-2.5 py-2 text-right font-bold text-black">
                  Actions
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {items.map((item, rowIdx) => {
              const idStr = String(item.id);
              const isExpanded = Boolean(expandedIds[idStr]);
              const opts = Array.isArray(item.options) ? item.options : [];
              const hasExtraDetails = Boolean(item.solution || item.svg || item.image);

              return (
                <Fragment key={idStr}>
                  <tr
                    className={`align-top border-b border-[#C0C0C0] ${
                      rowIdx % 2 === 0 ? 'bg-white' : 'bg-[#F4F3EE]'
                    } hover:bg-[#DCE8FA]`}
                  >
                    <td className="db-th w-9 px-1.5 py-2 text-center align-top">
                      <button
                        type="button"
                        onClick={() => toggleRow(idStr)}
                        aria-label={isExpanded ? `Collapse row ${idStr}` : `Expand row ${idStr}`}
                        title="Toggle details & JSON record"
                        className="db-btn inline-flex h-5 w-5 items-center justify-center p-0 text-black"
                      >
                        {isExpanded ? (
                          <ChevronDown className="h-3 w-3" aria-hidden="true" />
                        ) : (
                          <ChevronRight className="h-3 w-3" aria-hidden="true" />
                        )}
                      </button>
                    </td>

                    <td className="border-r border-[#D4D0C8] px-2.5 py-2 font-mono text-[11px] font-semibold text-black tabular-nums">
                      <div className="truncate max-w-[116px]" title={idStr}>
                        {idStr}
                      </div>
                      {(item.exam || item.subject) && (
                        <div className="mt-1 truncate text-[11px] font-sans font-normal text-[#404040]">
                          {item.exam ? (
                            <>
                              <span className="uppercase font-bold text-[#000080]">{item.exam}</span>
                              <span className="mx-1" aria-hidden="true">·</span>
                            </>
                          ) : null}
                          <span className="capitalize">{item.subject}</span>
                        </div>
                      )}
                    </td>

                    <td className="border-r border-[#D4D0C8] px-2.5 py-2 font-mono text-xs font-bold text-[#000080] tabular-nums whitespace-nowrap">
                      {item.chapter_no || '—'}
                    </td>

                    <td className="border-r border-[#D4D0C8] px-2.5 py-2 text-black">
                      <div className="font-semibold leading-snug">{item.chapter || 'General'}</div>
                      {item.difficulty && item.difficulty !== 'unspecified' && (
                        <div className="mt-1 text-[11px] capitalize text-[#404040]">
                          {String(item.difficulty)}
                          {item.language ? ` · ${item.language}` : ''}
                        </div>
                      )}
                    </td>

                    <td className="border-r border-[#D4D0C8] px-2.5 py-2 text-[13px] leading-relaxed text-black">
                      <MathText text={item.question || '(Empty question prompt)'} />
                      {hasExtraDetails && !isExpanded && (
                        <button
                          type="button"
                          onClick={() => toggleRow(idStr)}
                          className="mt-1.5 block text-[11px] font-bold text-[#000080] underline hover:text-[#104E8B]"
                        >
                          Show {item.solution ? 'solution' : 'diagram'}
                        </button>
                      )}
                    </td>

                    <td className="border-r border-[#D4D0C8] px-2.5 py-2">
                      {opts.length > 0 ? (
                        <ol className="space-y-1">
                          {opts.map((opt, idx) => {
                            const correct = isCorrectOption(opt, idx, item.answer);
                            return (
                              <li
                                key={idx}
                                className={`flex items-start gap-1.5 border px-1.5 py-0.5 leading-snug ${
                                  correct
                                    ? 'border-[#14532D] bg-[#DCFCE7] font-semibold text-[#14532D]'
                                    : 'border-transparent text-black'
                                }`}
                              >
                                <span className="mt-0.5 shrink-0 font-mono text-[11px] text-[#404040]">
                                  {letters[idx] || idx + 1}.
                                </span>
                                <span className="min-w-0 flex-1">
                                  <MathText text={getOptionText(opt)} />
                                </span>
                                {correct && (
                                  <Check
                                    className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#14532D]"
                                    aria-hidden="true"
                                  />
                                )}
                              </li>
                            );
                          })}
                        </ol>
                      ) : (
                        <span className="text-[#404040]">No options</span>
                      )}
                    </td>

                    {(onEdit || onDelete) && (
                      <td className="px-2.5 py-2 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          {onEdit && (
                            <button
                              type="button"
                              onClick={() => onEdit(item)}
                              title="Edit question"
                              className="db-btn inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold"
                            >
                              <Pencil className="h-3 w-3" aria-hidden="true" />
                              Edit
                            </button>
                          )}
                          {onDelete && (
                            <button
                              type="button"
                              onClick={() => onDelete(item)}
                              title="Delete question"
                              className="db-btn inline-flex items-center gap-1 px-1.5 py-1 text-[11px] font-semibold text-[#991B1B]"
                            >
                              <Trash2 className="h-3 w-3" aria-hidden="true" />
                            </button>
                          )}
                        </div>
                      </td>
                    )}
                  </tr>

                  {isExpanded && (
                    <tr className="border-b border-[#808080] bg-[#E8E4DC]">
                      <td colSpan={onEdit || onDelete ? 7 : 6} className="px-5 py-3.5">
                        <div className="grid gap-4 md:grid-cols-2">
                          <div className="space-y-3">
                            {(item.svg || item.image) && (
                              <SafeSvgViewer
                                svg={typeof item.svg === 'string' ? item.svg : undefined}
                                image={typeof item.image === 'string' ? item.image : undefined}
                                alt={`Diagram for question ${idStr}`}
                              />
                            )}
                            {item.solution ? (
                              <div className="db-sunken p-3 text-xs leading-relaxed text-black">
                                <div className="mb-1 font-bold text-[#000080]">Solution</div>
                                <MathText text={item.solution} />
                              </div>
                            ) : (
                              <div className="text-xs text-[#404040]">
                                No solution text stored for this record.
                              </div>
                            )}
                          </div>
                          <div>
                            <div className="mb-1 text-[11px] font-bold uppercase text-black">
                              Record JSON Preview
                            </div>
                            <pre className="db-sunken max-h-48 overflow-auto bg-[#0B1020] p-3 font-mono text-[11px] leading-relaxed text-[#E2E8F0]">
                              {JSON.stringify(
                                {
                                  id: item.id,
                                  chapter_no: item.chapter_no,
                                  chapter: item.chapter,
                                  question: item.question,
                                  options: opts.map(getOptionText),
                                  ...(item.answer !== undefined && String(item.answer).trim() !== ''
                                    ? { answer: item.answer }
                                    : {}),
                                },
                                null,
                                2,
                              )}
                            </pre>
                          </div>
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
