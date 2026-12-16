import { useState } from 'react';
import { ChevronDown, ChevronUp, Check, Pencil, Trash2, X } from 'lucide-react';
import type { QuestionOption, QuestionRecord } from '../shared/types.ts';
import { MathText } from './MathText.tsx';
import { SafeSvgViewer } from './SafeSvgViewer.tsx';

interface QuestionCardProps {
  item: QuestionRecord;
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

function hasKnownAnswer(answer: QuestionRecord['answer']): boolean {
  if (answer === undefined || answer === null) return false;
  if (Array.isArray(answer)) return answer.length > 0;
  return String(answer).trim().length > 0;
}

function isCorrectOption(
  opt: string | QuestionOption,
  idx: number,
  answer: QuestionRecord['answer'],
): boolean {
  if (!hasKnownAnswer(answer)) return false;
  const optText = getOptionText(opt);
  const optKey = getOptionKey(opt, idx);

  if (Array.isArray(answer)) {
    return answer.includes(optText) || answer.includes(optKey);
  }
  if (typeof answer === 'number') {
    return idx === answer;
  }
  return optText === answer || optKey === answer;
}

export function QuestionCard({ item, onEdit, onDelete }: QuestionCardProps) {
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null);
  const [showSolution, setShowSolution] = useState(false);

  const letters = ['A', 'B', 'C', 'D', 'E', 'F'];
  const answerAvailable = hasKnownAnswer(item.answer);
  const chapterLabel = item.chapter_no ? `${item.chapter_no} ${item.chapter}` : item.chapter;

  return (
    <article className="db-panel overflow-hidden">
      {/* Classic Record Header Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#808080] bg-[#C6C2B8] px-3.5 py-2">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-black">
          <span className="border border-[#808080] bg-white px-1.5 py-0.5 font-mono text-[11px] font-bold text-[#000080] tabular-nums">
            {String(item.id)}
          </span>
          {item.exam && (
            <span className="bg-[#000080] px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase text-white">
              {item.exam}
            </span>
          )}
          <span className="font-bold capitalize text-black">{item.subject}</span>
          <span aria-hidden="true">|</span>
          <span className="font-medium text-[#222222]">{chapterLabel}</span>
          {item.difficulty && item.difficulty !== 'unspecified' && (
            <>
              <span aria-hidden="true">|</span>
              <span className="capitalize text-[#333333]">{String(item.difficulty)}</span>
            </>
          )}
          {item.language && (
            <>
              <span aria-hidden="true">|</span>
              <span className="text-[#333333]">{item.language}</span>
            </>
          )}
        </div>

        {(onEdit || onDelete) && (
          <div className="flex items-center gap-1.5 shrink-0">
            {onEdit && (
              <button
                type="button"
                onClick={() => onEdit(item)}
                title="Edit question"
                className="db-btn inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold"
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
                className="db-btn inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-[#991B1B]"
              >
                <Trash2 className="h-3 w-3" aria-hidden="true" />
                Delete
              </button>
            )}
          </div>
        )}
      </div>

      <div className="p-4">
        <div className="db-sunken p-3 text-[14px] font-medium leading-relaxed text-black">
          <MathText text={item.question} />
        </div>

        <SafeSvgViewer
          svg={typeof item.svg === 'string' ? item.svg : undefined}
          image={typeof item.image === 'string' ? item.image : undefined}
          alt={`Diagram for question ${String(item.id)}`}
        />

        {Array.isArray(item.options) && item.options.length > 0 && (
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            {item.options.map((opt, idx) => {
              const selected = selectedIdx === idx;
              const correct = isCorrectOption(opt, idx, item.answer);
              const showFeedback = selectedIdx !== null && answerAvailable;

              let btnStyle = 'db-btn bg-[#E5E2DA] text-black hover:bg-white';
              let keyStyle = 'border-[#808080] bg-white text-black';
              if (!answerAvailable && selected) {
                btnStyle = 'border-2 border-[#000080] bg-[#DCE8FA] text-black';
                keyStyle = 'border-[#000080] bg-[#000080] text-white';
              } else if (showFeedback && selected && correct) {
                btnStyle = 'border-2 border-[#14532D] bg-[#DCFCE7] text-[#14532D]';
                keyStyle = 'border-[#14532D] bg-[#14532D] text-white';
              } else if (showFeedback && selected && !correct) {
                btnStyle = 'border-2 border-[#991B1B] bg-[#FEE2E2] text-[#7F1D1D]';
                keyStyle = 'border-[#991B1B] bg-[#991B1B] text-white';
              } else if (showFeedback && !selected && correct) {
                btnStyle = 'border-2 border-[#15803D] bg-[#F0FDF4] text-[#14532D]';
                keyStyle = 'border-[#15803D] bg-[#DCFCE7] text-[#14532D]';
              }

              return (
                <button
                  key={`${String(item.id)}-opt-${idx}`}
                  type="button"
                  onClick={() => setSelectedIdx(idx)}
                  className={`flex items-start justify-between gap-2.5 px-3 py-2 text-left text-xs ${btnStyle}`}
                >
                  <span className="flex items-start gap-2">
                    <span
                      className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center border font-mono text-[11px] font-bold ${keyStyle}`}
                    >
                      {letters[idx] || idx + 1}
                    </span>
                    <span className="leading-snug text-[13px]">
                      <MathText text={getOptionText(opt)} />
                    </span>
                  </span>
                  {showFeedback && correct && (
                    <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-bold text-[#14532D]">
                      <Check className="h-3.5 w-3.5" aria-hidden="true" />
                      OK
                    </span>
                  )}
                  {showFeedback && selected && !correct && (
                    <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-bold text-[#991B1B]">
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                      No
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[#808080] pt-2.5">
          <div className="text-xs text-[#222222]">
            {selectedIdx !== null && answerAvailable ? (
              <span>
                Answer:{' '}
                <strong className="font-bold text-black">
                  <MathText text={String(item.answer)} />
                </strong>
              </span>
            ) : selectedIdx !== null ? (
              <span>Selected option {letters[selectedIdx] || selectedIdx + 1}</span>
            ) : (
              <span>
                {answerAvailable
                  ? 'Select an option to check your answer'
                  : 'Select an option'}
              </span>
            )}
          </div>

          {item.solution && (
            <button
              type="button"
              onClick={() => setShowSolution((prev) => !prev)}
              className="db-btn inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-[#000080] whitespace-nowrap"
            >
              {showSolution ? (
                <>
                  <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                  Hide Solution
                </>
              ) : (
                <>
                  <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                  View Solution
                </>
              )}
            </button>
          )}
        </div>

        {showSolution && item.solution && (
          <div className="db-sunken mt-2.5 bg-[#FFFCE0] p-3 text-xs leading-relaxed text-black">
            <MathText text={item.solution} />
          </div>
        )}
      </div>
    </article>
  );
}
