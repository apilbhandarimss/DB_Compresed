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
    <article className="rounded-xl border border-slate-200 bg-white p-6">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-500">
          <span className="font-mono font-medium text-slate-800 tabular-nums">{String(item.id)}</span>
          {item.exam && (
            <>
              <span aria-hidden="true">·</span>
              <span className="font-semibold uppercase tracking-wide text-sky-700">{item.exam}</span>
            </>
          )}
          <span aria-hidden="true">·</span>
          <span className="font-medium capitalize text-slate-700">{item.subject}</span>
          <span aria-hidden="true">·</span>
          <span>{chapterLabel}</span>
          {item.difficulty && item.difficulty !== 'unspecified' && (
            <>
              <span aria-hidden="true">·</span>
              <span className="capitalize">{String(item.difficulty)}</span>
            </>
          )}
          {item.language && (
            <>
              <span aria-hidden="true">·</span>
              <span>{item.language}</span>
            </>
          )}
        </div>

        {(onEdit || onDelete) && (
          <div className="flex items-center gap-1 shrink-0">
            {onEdit && (
              <button
                type="button"
                onClick={() => onEdit(item)}
                title="Edit question"
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-50 hover:text-slate-900"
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
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-red-600 hover:bg-red-50"
              >
                <Trash2 className="h-3 w-3" aria-hidden="true" />
                Delete
              </button>
            )}
          </div>
        )}
      </div>

      <h3 className="mt-3 text-base font-medium leading-relaxed text-slate-900">
        <MathText text={item.question} />
      </h3>

      <SafeSvgViewer
        svg={typeof item.svg === 'string' ? item.svg : undefined}
        image={typeof item.image === 'string' ? item.image : undefined}
        alt={`Diagram for question ${String(item.id)}`}
      />

      {Array.isArray(item.options) && item.options.length > 0 && (
        <div className="mt-4 grid gap-2 sm:grid-cols-2">
          {item.options.map((opt, idx) => {
            const selected = selectedIdx === idx;
            const correct = isCorrectOption(opt, idx, item.answer);
            const showFeedback = selectedIdx !== null && answerAvailable;

            let btnStyle =
              'border-slate-200 bg-white text-slate-800 hover:border-slate-300 hover:bg-slate-50';
            if (!answerAvailable && selected) {
              btnStyle = 'border-sky-600 bg-sky-50 text-sky-950';
            } else if (showFeedback && selected && correct) {
              btnStyle = 'border-emerald-600 bg-emerald-50 text-emerald-950';
            } else if (showFeedback && selected && !correct) {
              btnStyle = 'border-red-500 bg-red-50 text-red-950';
            } else if (showFeedback && !selected && correct) {
              btnStyle = 'border-emerald-300 bg-emerald-50/50 text-emerald-900';
            }

            return (
              <button
                key={`${String(item.id)}-opt-${idx}`}
                type="button"
                onClick={() => setSelectedIdx(idx)}
                className={`flex items-start justify-between gap-3 rounded-lg border px-3.5 py-2.5 text-left text-sm transition-colors ${btnStyle}`}
              >
                <span className="flex items-start gap-2.5">
                  <span className="mt-0.5 font-mono text-xs font-semibold text-slate-500">
                    {letters[idx] || idx + 1}.
                  </span>
                  <span>
                    <MathText text={getOptionText(opt)} />
                  </span>
                </span>
                {showFeedback && correct && (
                  <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-emerald-700">
                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                    Correct
                  </span>
                )}
                {showFeedback && selected && !correct && (
                  <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-red-700">
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                    Incorrect
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}

      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3">
        <div className="text-xs text-slate-600">
          {selectedIdx !== null && answerAvailable ? (
            <span>
              Answer:{' '}
              <strong className="font-medium text-slate-900">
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
            className="inline-flex items-center gap-1.5 whitespace-nowrap text-xs font-medium text-sky-700 hover:text-sky-900"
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
        <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-3.5 text-sm leading-relaxed text-slate-700">
          <MathText text={item.solution} />
        </div>
      )}
    </article>
  );
}
