import { useState, type FormEvent } from 'react';
import { Check, Plus, Trash2, X } from 'lucide-react';
import type { QuestionOption, QuestionRecord } from '../shared/types.ts';

interface QuestionEditorModalProps {
  initialQuestion?: QuestionRecord | null;
  onSave: (question: QuestionRecord) => Promise<void>;
  onClose: () => void;
}

function optionToString(opt: string | QuestionOption): string {
  return typeof opt === 'string' ? opt : opt.text;
}

function generateQuestionHexId(): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function QuestionEditorModal({
  initialQuestion = null,
  onSave,
  onClose,
}: QuestionEditorModalProps) {
  const isEditing = Boolean(initialQuestion);
  const [id, setId] = useState(
    initialQuestion ? String(initialQuestion.id) : generateQuestionHexId(),
  );
  const [exam, setExam] = useState(initialQuestion?.exam || '');
  const [subject, setSubject] = useState(initialQuestion?.subject || 'General');
  const [chapter, setChapter] = useState(initialQuestion?.chapter || 'General');
  const [chapterNo, setChapterNo] = useState(initialQuestion?.chapter_no || '');
  const [difficulty, setDifficulty] = useState(
    initialQuestion?.difficulty && initialQuestion.difficulty !== 'unspecified'
      ? String(initialQuestion.difficulty)
      : 'medium',
  );
  const [language, setLanguage] = useState(initialQuestion?.language || 'English');
  const [questionText, setQuestionText] = useState(initialQuestion?.question || '');
  const [optionsList, setOptionsList] = useState<string[]>(() => {
    if (initialQuestion && Array.isArray(initialQuestion.options) && initialQuestion.options.length > 0) {
      return initialQuestion.options.map(optionToString);
    }
    return ['', '', '', ''];
  });
  const [answerText, setAnswerText] = useState(
    initialQuestion?.answer !== undefined
      ? Array.isArray(initialQuestion.answer)
        ? initialQuestion.answer.join(', ')
        : String(initialQuestion.answer)
      : '',
  );
  const [solutionText, setSolutionText] = useState(initialQuestion?.solution || '');
  const [pasteJsonText, setPasteJsonText] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function handleApplySingleQuestionJson() {
    setError(null);
    try {
      const normalizedSnippet = pasteJsonText.trim().replace(/,\s*$/, '');
      const parsed = JSON.parse(normalizedSnippet) as Record<string, unknown>;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Paste a single JSON question object { "id": "...", "question": "...", "options": [...] }.');
      }
      if (!isEditing && parsed.id !== undefined) setId(String(parsed.id));
      if (typeof parsed.exam === 'string') setExam(parsed.exam);
      if (typeof parsed.subject === 'string') setSubject(parsed.subject);
      if (typeof parsed.chapter === 'string') setChapter(parsed.chapter);
      if (parsed.chapter_no !== undefined) setChapterNo(String(parsed.chapter_no));
      if (typeof parsed.difficulty === 'string') setDifficulty(parsed.difficulty);
      if (typeof parsed.language === 'string') setLanguage(parsed.language);
      if (typeof parsed.question === 'string') setQuestionText(parsed.question);
      if (Array.isArray(parsed.options)) {
        setOptionsList(parsed.options.map((o) => optionToString(o as string | QuestionOption)));
      }
      if (parsed.answer !== undefined) {
        setAnswerText(
          Array.isArray(parsed.answer) ? parsed.answer.join(', ') : String(parsed.answer),
        );
      }
      if (typeof parsed.solution === 'string') setSolutionText(parsed.solution);
      setPasteJsonText('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid single-question JSON.');
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!id.trim() || !questionText.trim()) {
      setError('Question ID and question prompt are required.');
      return;
    }

    const cleanedOptions = optionsList.map((line) => line.trim()).filter((line) => line.length > 0);
    // Preserve { id, text } option objects if initialQuestion used object options
    const usedObjectOpts =
      initialQuestion &&
      Array.isArray(initialQuestion.options) &&
      initialQuestion.options.some((o) => typeof o === 'object' && o !== null);

    const formattedOptions: QuestionRecord['options'] = usedObjectOpts
      ? cleanedOptions.map((text, idx) => {
          const orig = initialQuestion?.options?.[idx];
          if (orig && typeof orig === 'object') {
            return { ...orig, text };
          }
          return { id: String.fromCharCode(65 + idx), text };
        })
      : cleanedOptions;

    const cleanedAnswer = answerText.trim();
    const nextRecord: QuestionRecord = {
      ...(initialQuestion || {}),
      id: id.trim(),
      exam: exam.trim() || undefined,
      subject: subject.trim() || 'General',
      chapter: chapter.trim() || 'General',
      chapter_no: chapterNo.trim() || undefined,
      difficulty: difficulty.trim() || 'medium',
      language: language.trim() || 'English',
      question: questionText.trim(),
      options: formattedOptions,
      solution: solutionText.trim() || undefined,
    };
    if (cleanedAnswer) {
      nextRecord.answer = cleanedAnswer;
    } else {
      delete nextRecord.answer;
    }

    setSaving(true);
    try {
      await onSave(nextRecord);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save question.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="q-editor-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
    >
      <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
        <div className="flex items-center justify-between gap-4 border-b border-slate-100 pb-3">
          <h2 id="q-editor-title" className="text-base font-semibold text-slate-900">
            {isEditing ? `Edit Question (${String(initialQuestion?.id)})` : 'Add New Question'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="rounded-md p-1 text-slate-500 hover:bg-slate-100"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-3.5 text-xs">
          {!isEditing && (
            <details className="rounded-lg border border-slate-200 bg-slate-50 p-2.5">
              <summary className="cursor-pointer font-medium text-slate-700">
                Quick Paste Single Question JSON (optional)
              </summary>
              <div className="mt-2 space-y-2">
                <textarea
                  rows={4}
                  value={pasteJsonText}
                  onChange={(e) => setPasteJsonText(e.target.value)}
                  placeholder={'{\n  "id": "3cef6a446e41",\n  "chapter_no": "1.1",\n  "chapter": "Sets and logic",\n  "question": "...",\n  "options": ["...", "..."]\n}'}
                  className="w-full rounded-md border border-slate-300 bg-white p-2 font-mono text-[11px]"
                />
                <button
                  type="button"
                  onClick={handleApplySingleQuestionJson}
                  className="rounded-md bg-slate-900 px-3 py-1 font-medium text-white hover:bg-slate-800"
                >
                  Fill Form from JSON
                </button>
              </div>
            </details>
          )}

          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label htmlFor="qe-id" className="block font-medium text-slate-700">
                Question ID
              </label>
              <input
                id="qe-id"
                type="text"
                required
                disabled={isEditing}
                value={id}
                onChange={(e) => setId(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono disabled:bg-slate-100"
              />
            </div>
            <div>
              <label htmlFor="qe-exam" className="block font-medium text-slate-700">
                Exam (optional)
              </label>
              <input
                id="qe-exam"
                type="text"
                value={exam}
                onChange={(e) => setExam(e.target.value)}
                placeholder="e.g. ioe"
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5"
              />
            </div>
            <div>
              <label htmlFor="qe-subject" className="block font-medium text-slate-700">
                Subject
              </label>
              <input
                id="qe-subject"
                type="text"
                required
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5"
              />
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-4">
            <div className="sm:col-span-2">
              <label htmlFor="qe-chapter" className="block font-medium text-slate-700">
                Chapter
              </label>
              <input
                id="qe-chapter"
                type="text"
                value={chapter}
                onChange={(e) => setChapter(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5"
              />
            </div>
            <div>
              <label htmlFor="qe-chapno" className="block font-medium text-slate-700">
                Chapter #
              </label>
              <input
                id="qe-chapno"
                type="text"
                value={chapterNo}
                onChange={(e) => setChapterNo(e.target.value)}
                placeholder="1.1"
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono"
              />
            </div>
            <div>
              <label htmlFor="qe-diff" className="block font-medium text-slate-700">
                Difficulty
              </label>
              <input
                id="qe-diff"
                type="text"
                value={difficulty}
                onChange={(e) => setDifficulty(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5"
              />
            </div>
          </div>

          <div>
            <label htmlFor="qe-question" className="block font-medium text-slate-700">
              Question Prompt (supports LaTeX math with $...$)
            </label>
            <textarea
              id="qe-question"
              required
              rows={3}
              value={questionText}
              onChange={(e) => setQuestionText(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-2.5 text-sm focus:border-sky-600 focus:outline-none"
            />
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="block font-medium text-slate-700">
                Options ({optionsList.length}) — click check to mark Correct Answer
              </span>
              <button
                type="button"
                onClick={() => setOptionsList((prev) => [...prev, ''])}
                className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-50"
              >
                <Plus className="h-3 w-3" aria-hidden="true" />
                Add Option
              </button>
            </div>
            <div className="space-y-1.5">
              {optionsList.map((optVal, idx) => {
                const isSelectedAnswer =
                  optVal.trim() !== '' && answerText.trim() === optVal.trim();
                return (
                  <div key={idx} className="flex items-center gap-1.5">
                    <button
                      type="button"
                      title="Set as correct answer"
                      onClick={() => {
                        if (optVal.trim()) setAnswerText(optVal.trim());
                      }}
                      className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md border text-[11px] font-semibold transition-colors ${
                        isSelectedAnswer
                          ? 'border-emerald-600 bg-emerald-600 text-white'
                          : 'border-slate-300 bg-white text-slate-600 hover:bg-slate-50'
                      }`}
                    >
                      {isSelectedAnswer ? (
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : (
                        String.fromCharCode(65 + idx)
                      )}
                    </button>
                    <input
                      type="text"
                      value={optVal}
                      onChange={(e) => {
                        const nextVal = e.target.value;
                        const wasSelected = optVal.trim() !== '' && answerText.trim() === optVal.trim();
                        setOptionsList((prev) =>
                          prev.map((item, i) => (i === idx ? nextVal : item)),
                        );
                        if (wasSelected) {
                          setAnswerText(nextVal.trim());
                        }
                      }}
                      placeholder={`Option ${String.fromCharCode(65 + idx)}`}
                      className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs focus:border-sky-600 focus:outline-none"
                    />
                    <button
                      type="button"
                      aria-label={`Remove option ${idx + 1}`}
                      onClick={() =>
                        setOptionsList((prev) => prev.filter((_, i) => i !== idx))
                      }
                      className="rounded-md p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="qe-answer" className="block font-medium text-slate-700">
                Correct Answer (exact option text or index)
              </label>
              <input
                id="qe-answer"
                type="text"
                value={answerText}
                onChange={(e) => setAnswerText(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5"
              />
            </div>
            <div>
              <label htmlFor="qe-lang" className="block font-medium text-slate-700">
                Language
              </label>
              <input
                id="qe-lang"
                type="text"
                value={language}
                onChange={(e) => setLanguage(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5"
              />
            </div>
          </div>

          <div>
            <label htmlFor="qe-solution" className="block font-medium text-slate-700">
              Solution / Explanation (optional)
            </label>
            <textarea
              id="qe-solution"
              rows={3}
              value={solutionText}
              onChange={(e) => setSolutionText(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-2.5 text-xs focus:border-sky-600 focus:outline-none"
            />
          </div>

          {error && (
            <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-red-800">
              {error}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-60"
            >
              {saving ? 'Updating...' : isEditing ? 'Save Changes' : 'Add Question'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
