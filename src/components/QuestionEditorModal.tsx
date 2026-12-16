import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Check, Eye, Plus, RotateCcw, Trash2, X } from 'lucide-react';
import type { QuestionOption, QuestionRecord } from '../shared/types.ts';
import { MathText } from './MathText.tsx';

export interface QuestionEditorFacets {
  exams?: string[];
  subjects?: string[];
  chaptersBySubject?: Record<string, string[]>;
  allChapters?: string[];
  chapterNos?: string[];
  chapterPairs?: Array<{ chapterNo: string; chapter: string; subject: string }>;
  difficulties?: string[];
  languages?: string[];
}

interface QuestionEditorModalProps {
  initialQuestion?: QuestionRecord | null;
  facets?: QuestionEditorFacets | null;
  onSave: (question: QuestionRecord) => Promise<void>;
  onClose: () => void;
}

const ADD_NEW_SENTINEL = '__VAULT_ADD_NEW__';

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

function parseFlexibleQuestionJson(raw: string): Record<string, unknown> {
  const trimmed = raw.trim().replace(/,\s*$/, '');
  if (!trimmed) {
    throw new Error('Paste a JSON question object first.');
  }
  const candidates = [trimmed];
  if (trimmed.startsWith('{') && !trimmed.endsWith('}')) {
    candidates.push(`${trimmed}}`);
  }
  if (!trimmed.startsWith('{')) {
    candidates.push(`{${trimmed}}`);
  }

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Try next tolerant variation
    }
  }
  throw new Error(
    'Could not parse JSON. Paste an object like { "id": "...", "chapter_no": "1.1", "chapter": "...", "question": "...", "options": [...] }.',
  );
}

interface ExistingOrNewFieldProps {
  id: string;
  label: string;
  value: string;
  existingValues: string[];
  onChange: (nextVal: string) => void;
  placeholder?: string;
  emptyOptionLabel?: string;
  allowEmpty?: boolean;
  required?: boolean;
  mono?: boolean;
  optionFormatter?: (val: string) => string;
}

function ExistingOrNewField({
  id,
  label,
  value,
  existingValues,
  onChange,
  placeholder,
  emptyOptionLabel = '-- Use existing --',
  allowEmpty = false,
  required = false,
  mono = false,
  optionFormatter,
}: ExistingOrNewFieldProps) {
  const deduped = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of existingValues) {
      const clean = item.trim();
      if (clean && !seen.has(clean)) {
        seen.add(clean);
        out.push(clean);
      }
    }
    return out;
  }, [existingValues]);

  const hasExistingList = deduped.length > 0;
  const valueInExisting = value === '' ? allowEmpty : deduped.includes(value);
  const [customMode, setCustomMode] = useState<boolean>(
    !hasExistingList || (value.trim() !== '' && !deduped.includes(value)),
  );
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!hasExistingList) {
      setCustomMode(true);
    }
  }, [hasExistingList]);

  useEffect(() => {
    if (hasExistingList && value.trim() !== '' && !deduped.includes(value)) {
      setCustomMode(true);
    }
  }, [hasExistingList, value, deduped]);

  const showDropdown = hasExistingList && !customMode;

  return (
    <div>
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={id} className="block font-bold text-black">
          {label}
        </label>
        {hasExistingList && customMode && (
          <button
            type="button"
            onClick={() => {
              setCustomMode(false);
              if (!valueInExisting) {
                onChange(allowEmpty ? '' : deduped[0] || '');
              }
            }}
            className="inline-flex items-center gap-1 text-[11px] font-bold text-[#000080] underline"
          >
            <RotateCcw className="h-2.5 w-2.5" aria-hidden="true" />
            Use existing
          </button>
        )}
      </div>

      {showDropdown ? (
        <select
          id={id}
          required={required}
          value={deduped.includes(value) ? value : ''}
          onChange={(e) => {
            const next = e.target.value;
            if (next === ADD_NEW_SENTINEL) {
              setCustomMode(true);
              onChange('');
              window.setTimeout(() => inputRef.current?.focus(), 0);
            } else {
              onChange(next);
            }
          }}
          className={`db-input mt-1 w-full px-2.5 py-1.5 text-xs ${mono ? 'font-mono' : ''}`}
        >
          <option value="" disabled={!allowEmpty}>
            {emptyOptionLabel}
          </option>
          {deduped.map((item) => (
            <option key={item} value={item}>
              {optionFormatter ? optionFormatter(item) : item}
            </option>
          ))}
          <option value={ADD_NEW_SENTINEL}>+ Add new {label.toLowerCase()}...</option>
        </select>
      ) : (
        <div className="mt-1 flex items-center gap-1.5">
          <input
            ref={inputRef}
            id={id}
            type="text"
            required={required}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            placeholder={placeholder}
            className={`db-input w-full px-2.5 py-1.5 text-xs ${mono ? 'font-mono' : ''}`}
          />
        </div>
      )}
    </div>
  );
}

export function QuestionEditorModal({
  initialQuestion = null,
  facets = null,
  onSave,
  onClose,
}: QuestionEditorModalProps) {
  const isEditing = Boolean(initialQuestion);
  const [id, setId] = useState(
    initialQuestion ? String(initialQuestion.id) : generateQuestionHexId(),
  );
  const [exam, setExam] = useState(
    initialQuestion?.exam || (facets?.exams?.length === 1 ? facets.exams[0] : ''),
  );
  const [subject, setSubject] = useState(
    initialQuestion?.subject || facets?.subjects?.[0] || 'General',
  );
  const [chapter, setChapter] = useState(initialQuestion?.chapter || '');
  const [chapterNo, setChapterNo] = useState(initialQuestion?.chapter_no || '');
  const [difficulty, setDifficulty] = useState(
    initialQuestion?.difficulty && initialQuestion.difficulty !== 'unspecified'
      ? String(initialQuestion.difficulty)
      : 'medium',
  );
  const [language, setLanguage] = useState(
    initialQuestion?.language || facets?.languages?.[0] || 'English',
  );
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
  const [customAnswerMode, setCustomAnswerMode] = useState<boolean>(() => {
    const ans =
      initialQuestion?.answer !== undefined
        ? Array.isArray(initialQuestion.answer)
          ? initialQuestion.answer.join(', ')
          : String(initialQuestion.answer)
        : '';
    if (!ans.trim()) return false;
    const opts =
      initialQuestion && Array.isArray(initialQuestion.options)
        ? initialQuestion.options.map((o) => optionToString(o).trim())
        : [];
    return !opts.includes(ans.trim());
  });
  const [solutionText, setSolutionText] = useState(initialQuestion?.solution || '');
  const [pasteJsonText, setPasteJsonText] = useState('');
  const [showMathPreview, setShowMathPreview] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const existingExams = useMemo(() => facets?.exams || [], [facets]);
  const existingSubjects = useMemo(
    () => (facets?.subjects && facets.subjects.length > 0 ? facets.subjects : ['General']),
    [facets],
  );
  const existingChapters = useMemo(() => {
    if (!facets) return [];
    const forSubject = subject && facets.chaptersBySubject?.[subject];
    if (forSubject && forSubject.length > 0) {
      const rest = (facets.allChapters || []).filter((c) => !forSubject.includes(c));
      return [...forSubject, ...rest];
    }
    return facets.allChapters || [];
  }, [facets, subject]);

  const existingChapterNos = useMemo(() => facets?.chapterNos || [], [facets]);

  const existingDifficulties = useMemo(() => {
    const base = ['easy', 'medium', 'hard'];
    const fromBank = (facets?.difficulties || []).filter((d) => d && d !== 'unspecified');
    return [...new Set([...fromBank, ...base])];
  }, [facets]);

  const existingLanguages = useMemo(() => {
    const base = ['English'];
    const fromBank = facets?.languages || [];
    return [...new Set([...fromBank, ...base])];
  }, [facets]);

  const chapterPairByChapter = useMemo(() => {
    const map = new Map<string, string>();
    for (const pair of facets?.chapterPairs || []) {
      if (pair.chapter && pair.chapterNo && !map.has(pair.chapter)) {
        map.set(pair.chapter, pair.chapterNo);
      }
    }
    return map;
  }, [facets]);

  const chapterPairByNo = useMemo(() => {
    const map = new Map<string, string>();
    for (const pair of facets?.chapterPairs || []) {
      if (pair.chapterNo && pair.chapter && !map.has(pair.chapterNo)) {
        map.set(pair.chapterNo, pair.chapter);
      }
    }
    return map;
  }, [facets]);

  function handleChapterChange(nextChapter: string) {
    setChapter(nextChapter);
    const matchedNo = chapterPairByChapter.get(nextChapter);
    if (matchedNo && (!chapterNo.trim() || chapterPairByNo.has(chapterNo))) {
      setChapterNo(matchedNo);
    }
  }

  function handleChapterNoChange(nextNo: string) {
    setChapterNo(nextNo);
    const matchedChap = chapterPairByNo.get(nextNo);
    if (matchedChap && (!chapter.trim() || chapterPairByChapter.has(chapter))) {
      setChapter(matchedChap);
    }
  }

  function handleApplySingleQuestionJson() {
    setError(null);
    try {
      const parsed = parseFlexibleQuestionJson(pasteJsonText);
      if (!isEditing && parsed.id !== undefined) setId(String(parsed.id));
      if (typeof parsed.exam === 'string') setExam(parsed.exam);
      if (typeof parsed.subject === 'string') setSubject(parsed.subject);
      if (typeof parsed.chapter === 'string') setChapter(parsed.chapter);
      if (parsed.chapter_no !== undefined) setChapterNo(String(parsed.chapter_no));
      if (typeof parsed.difficulty === 'string') setDifficulty(parsed.difficulty);
      if (typeof parsed.language === 'string') setLanguage(parsed.language);
      if (typeof parsed.question === 'string') setQuestionText(parsed.question);
      if (Array.isArray(parsed.options)) {
        const nextOpts = parsed.options.map((o) => optionToString(o as string | QuestionOption));
        setOptionsList(nextOpts.length > 0 ? nextOpts : ['', '', '', '']);
      }
      if (parsed.answer !== undefined) {
        const ansStr = Array.isArray(parsed.answer)
          ? parsed.answer.join(', ')
          : String(parsed.answer);
        setAnswerText(ansStr);
        setCustomAnswerMode(false);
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

  const nonEmptyOptions = optionsList.map((o) => o.trim()).filter(Boolean);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="q-editor-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
    >
      <div className="db-window flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden">
        <div className="db-titlebar flex items-center justify-between gap-3 px-3 py-1.5">
          <h2 id="q-editor-title" className="truncate text-xs font-bold">
            {isEditing ? `Edit Record [${String(initialQuestion?.id)}]` : 'Insert New Record'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="db-btn flex h-5 w-5 items-center justify-center p-0 text-black"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#808080] bg-[#D4D0C8] px-4 py-2 text-xs">
          <span className="text-[#222222]">
            Pick from existing bank values first or choose &ldquo;+ Add new...&rdquo; to create a new entry.
          </span>
          <button
            type="button"
            onClick={() => setShowMathPreview((v) => !v)}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold ${
              showMathPreview ? 'db-btn-primary' : 'db-btn'
            }`}
          >
            <Eye className="h-3.5 w-3.5" aria-hidden="true" />
            Math Preview
          </button>
        </div>

        <form onSubmit={handleSubmit} className="overflow-y-auto bg-[#D4D0C8] p-4 space-y-3.5 text-xs">
          <details className="db-group p-2.5">
            <summary className="cursor-pointer font-bold text-black">
              Quick Paste JSON Snippet (supports full or partial JSON like{' '}
              <code className="font-mono text-[11px]">{`{ id, chapter_no, chapter, question, options }`}</code>)
            </summary>
            <div className="mt-2.5 space-y-2">
              <textarea
                rows={4}
                value={pasteJsonText}
                onChange={(e) => setPasteJsonText(e.target.value)}
                placeholder={'{\n  "id": "3cef6a446e41",\n  "chapter_no": "1.1",\n  "chapter": "Sets and logic",\n  "question": "On the set $A = \\\\{1, 2, 3\\\\}$, ...",\n  "options": ["an equivalence relation", "..."]\n}'}
                className="db-input w-full p-2 font-mono text-[11px]"
              />
              <button
                type="button"
                onClick={handleApplySingleQuestionJson}
                className="db-btn-primary px-3 py-1.5 font-semibold"
              >
                Fill Form from JSON
              </button>
            </div>
          </details>

          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label htmlFor="qe-id" className="block font-bold text-black">
                Question ID
              </label>
              <input
                id="qe-id"
                type="text"
                required
                disabled={isEditing}
                value={id}
                onChange={(e) => setId(e.target.value)}
                className="db-input mt-1 w-full px-2.5 py-1.5 font-mono text-xs"
              />
            </div>

            <ExistingOrNewField
              id="qe-exam"
              label="Exam (optional)"
              value={exam}
              existingValues={existingExams}
              onChange={setExam}
              placeholder="e.g. ioe"
              emptyOptionLabel="-- None / Use existing --"
              allowEmpty
            />

            <ExistingOrNewField
              id="qe-subject"
              label="Subject"
              value={subject}
              existingValues={existingSubjects}
              onChange={setSubject}
              placeholder="e.g. mathematics"
              emptyOptionLabel="-- Select existing subject --"
              required
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-4">
            <div className="sm:col-span-2">
              <ExistingOrNewField
                id="qe-chapter"
                label="Chapter"
                value={chapter}
                existingValues={existingChapters}
                onChange={handleChapterChange}
                placeholder="e.g. Sets and logic"
                emptyOptionLabel="-- Use existing chapter --"
                allowEmpty
              />
            </div>

            <ExistingOrNewField
              id="qe-chapno"
              label="Chapter #"
              value={chapterNo}
              existingValues={existingChapterNos}
              onChange={handleChapterNoChange}
              placeholder="e.g. 1.1"
              emptyOptionLabel="-- Use existing # --"
              allowEmpty
              mono
              optionFormatter={(num) => {
                const matched = chapterPairByNo.get(num);
                return matched ? `${num} — ${matched}` : num;
              }}
            />

            <ExistingOrNewField
              id="qe-diff"
              label="Difficulty"
              value={difficulty}
              existingValues={existingDifficulties}
              onChange={setDifficulty}
              placeholder="e.g. medium"
              emptyOptionLabel="-- Use existing --"
            />
          </div>

          <div>
            <label htmlFor="qe-question" className="block font-bold text-black">
              Question Prompt (supports LaTeX math with <code className="font-mono">$...$</code>)
            </label>
            <textarea
              id="qe-question"
              required
              rows={3}
              value={questionText}
              onChange={(e) => setQuestionText(e.target.value)}
              className="db-input mt-1 w-full p-2 text-sm"
            />
            {showMathPreview && questionText.trim() && (
              <div className="db-sunken mt-2 bg-white px-3 py-2 text-sm text-black">
                <div className="mb-0.5 text-[11px] font-bold text-[#000080]">Live Preview</div>
                <MathText text={questionText} />
              </div>
            )}
          </div>

          <div className="db-group p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="block font-bold text-black">
                Options ({optionsList.length}) — click A/B/C/D to mark Correct Answer
              </span>
              <button
                type="button"
                onClick={() => setOptionsList((prev) => [...prev, ''])}
                className="db-btn inline-flex items-center gap-1 px-2.5 py-1 font-semibold"
              >
                <Plus className="h-3 w-3" aria-hidden="true" />
                Add Option
              </button>
            </div>
            <div className="space-y-2">
              {optionsList.map((optVal, idx) => {
                const isSelectedAnswer =
                  optVal.trim() !== '' && answerText.trim() === optVal.trim();
                return (
                  <div key={idx} className="space-y-1">
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        title="Set as correct answer"
                        onClick={() => {
                          if (optVal.trim()) {
                            setAnswerText(optVal.trim());
                            setCustomAnswerMode(false);
                          }
                        }}
                        className={`flex h-7 w-7 shrink-0 items-center justify-center text-[11px] font-bold ${
                          isSelectedAnswer
                            ? 'border-2 border-[#000080] bg-[#000080] text-white'
                            : 'db-btn'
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
                          const wasSelected =
                            optVal.trim() !== '' && answerText.trim() === optVal.trim();
                          setOptionsList((prev) =>
                            prev.map((item, i) => (i === idx ? nextVal : item)),
                          );
                          if (wasSelected) {
                            setAnswerText(nextVal.trim());
                          }
                        }}
                        placeholder={`Option ${String.fromCharCode(65 + idx)}`}
                        className="db-input min-w-0 flex-1 px-2.5 py-1.5 text-xs"
                      />
                      <button
                        type="button"
                        aria-label={`Remove option ${idx + 1}`}
                        onClick={() =>
                          setOptionsList((prev) => prev.filter((_, i) => i !== idx))
                        }
                        className="db-btn p-1.5 text-[#800000]"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                    {showMathPreview && optVal.includes('$') && (
                      <div className="ml-9 text-xs text-[#222222]">
                        <MathText text={optVal} />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="qe-answer" className="block font-bold text-black">
                  Correct Answer
                </label>
                {nonEmptyOptions.length > 0 && customAnswerMode && (
                  <button
                    type="button"
                    onClick={() => setCustomAnswerMode(false)}
                    className="inline-flex items-center gap-1 text-[11px] font-bold text-[#000080] underline"
                  >
                    <RotateCcw className="h-2.5 w-2.5" aria-hidden="true" />
                    Pick from options
                  </button>
                )}
              </div>
              {nonEmptyOptions.length > 0 && !customAnswerMode ? (
                <select
                  id="qe-answer"
                  value={nonEmptyOptions.includes(answerText.trim()) ? answerText.trim() : ''}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === ADD_NEW_SENTINEL) {
                      setCustomAnswerMode(true);
                    } else {
                      setAnswerText(val);
                    }
                  }}
                  className="db-input mt-1 w-full px-2.5 py-1.5 text-xs"
                >
                  <option value="">-- No answer set --</option>
                  {optionsList.map((opt, idx) => {
                    const clean = opt.trim();
                    if (!clean) return null;
                    return (
                      <option key={`${idx}-${clean}`} value={clean}>
                        {String.fromCharCode(65 + idx)}: {clean.slice(0, 72)}
                        {clean.length > 72 ? '…' : ''}
                      </option>
                    );
                  })}
                  <option value={ADD_NEW_SENTINEL}>+ Enter custom answer...</option>
                </select>
              ) : (
                <input
                  id="qe-answer"
                  type="text"
                  value={answerText}
                  onChange={(e) => setAnswerText(e.target.value)}
                  placeholder="Exact option text, index, or leave blank"
                  className="db-input mt-1 w-full px-2.5 py-1.5 text-xs"
                />
              )}
            </div>

            <ExistingOrNewField
              id="qe-lang"
              label="Language"
              value={language}
              existingValues={existingLanguages}
              onChange={setLanguage}
              placeholder="e.g. English"
              emptyOptionLabel="-- Use existing --"
            />
          </div>

          <div>
            <label htmlFor="qe-solution" className="block font-bold text-black">
              Solution / Explanation (optional)
            </label>
            <textarea
              id="qe-solution"
              rows={2}
              value={solutionText}
              onChange={(e) => setSolutionText(e.target.value)}
              className="db-input mt-1 w-full p-2 text-xs"
            />
          </div>

          {error && (
            <div role="alert" className="db-sunken border-[#800000] bg-white px-3 py-2 font-semibold text-[#800000]">
              {error}
            </div>
          )}

          <div className="flex justify-end gap-2 border-t border-[#808080] pt-3">
            <button
              type="button"
              onClick={onClose}
              className="db-btn px-4 py-1.5 text-xs font-semibold"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="db-btn-primary px-5 py-1.5 text-xs font-semibold"
            >
              {saving ? 'Updating...' : isEditing ? 'OK (Save Changes)' : 'OK (Add Record)'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
