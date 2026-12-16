import { useState, type FormEvent } from 'react';
import { X } from 'lucide-react';
import type { QuestionOption, QuestionRecord } from '../shared/types.ts';

interface QuestionEditorModalProps {
  initialQuestion?: QuestionRecord | null;
  onSave: (question: QuestionRecord) => Promise<void>;
  onClose: () => void;
}

function optionToString(opt: string | QuestionOption): string {
  return typeof opt === 'string' ? opt : opt.text;
}

export function QuestionEditorModal({
  initialQuestion = null,
  onSave,
  onClose,
}: QuestionEditorModalProps) {
  const isEditing = Boolean(initialQuestion);
  const [id, setId] = useState(
    initialQuestion ? String(initialQuestion.id) : `q-${Date.now().toString(36)}`,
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
  const [optionsText, setOptionsText] = useState(
    initialQuestion && Array.isArray(initialQuestion.options)
      ? initialQuestion.options.map(optionToString).join('\n')
      : '',
  );
  const [answerText, setAnswerText] = useState(
    initialQuestion?.answer !== undefined
      ? Array.isArray(initialQuestion.answer)
        ? initialQuestion.answer.join(', ')
        : String(initialQuestion.answer)
      : '',
  );
  const [solutionText, setSolutionText] = useState(initialQuestion?.solution || '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!id.trim() || !questionText.trim()) {
      setError('Question ID and question prompt are required.');
      return;
    }

    const parsedOptions = optionsText
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);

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
      options: parsedOptions,
      answer: answerText.trim(),
      solution: solutionText.trim() || undefined,
    };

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

          <div>
            <label htmlFor="qe-options" className="block font-medium text-slate-700">
              Options (one option per line)
            </label>
            <textarea
              id="qe-options"
              rows={4}
              value={optionsText}
              onChange={(e) => setOptionsText(e.target.value)}
              placeholder={'Option A\nOption B\nOption C\nOption D'}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white p-2.5 font-mono text-xs focus:border-sky-600 focus:outline-none"
            />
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
