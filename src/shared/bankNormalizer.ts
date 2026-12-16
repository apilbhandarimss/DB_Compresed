import type { QuestionRecord } from './types.ts';

function isQuestionArray(val: unknown): val is Array<Record<string, unknown>> {
  return (
    Array.isArray(val) &&
    (val.length === 0 || (typeof val[0] === 'object' && val[0] !== null && !Array.isArray(val[0])))
  );
}

function enrichQuestion(
  raw: Record<string, unknown>,
  exam?: string,
  subject?: string,
): QuestionRecord {
  const resolvedSubject =
    typeof raw.subject === 'string' && raw.subject.trim()
      ? raw.subject
      : subject || 'General';

  const resolvedChapter =
    typeof raw.chapter === 'string' && raw.chapter.trim()
      ? raw.chapter
      : 'General';

  const resolvedAnswer =
    raw.answer !== undefined
      ? raw.answer
      : raw.correct_answer !== undefined
        ? raw.correct_answer
        : raw.correct_option !== undefined
          ? raw.correct_option
          : '';

  const resolvedSolution =
    typeof raw.solution === 'string'
      ? raw.solution
      : typeof raw.explanation === 'string'
        ? raw.explanation
        : undefined;

  return {
    ...raw,
    id: (raw.id as string | number) ?? 'unknown',
    exam: typeof raw.exam === 'string' && raw.exam.trim() ? raw.exam : exam,
    subject: resolvedSubject,
    chapter: resolvedChapter,
    chapter_no: typeof raw.chapter_no === 'string' || typeof raw.chapter_no === 'number'
      ? String(raw.chapter_no)
      : undefined,
    question: typeof raw.question === 'string' ? raw.question : '',
    options: Array.isArray(raw.options) ? (raw.options as QuestionRecord['options']) : [],
    answer: resolvedAnswer as QuestionRecord['answer'],
    solution: resolvedSolution,
    difficulty: typeof raw.difficulty === 'string' && raw.difficulty.trim() ? raw.difficulty : 'unspecified',
    language: typeof raw.language === 'string' && raw.language.trim() ? raw.language : 'English',
  };
}

/**
 * Normalizes any supported Python pipeline JSON format into flat indexed records
 * while preserving all original fields:
 * - Nested { [exam]: { [subject]: Question[] } }  (e.g. { ioe: { mathematics: [...] } })
 * - Single-level { [subject]: Question[] }
 * - Wrapper { questions: Question[] }
 * - Flat Question[]
 */
export function normalizeBankPayload(parsed: unknown): QuestionRecord[] {
  if (isQuestionArray(parsed)) {
    return parsed.map((q) => enrichQuestion(q));
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Bank JSON must be an array or an object mapping categories/subjects to question arrays.');
  }

  const root = parsed as Record<string, unknown>;

  if (isQuestionArray(root.questions)) {
    return root.questions.map((q) => enrichQuestion(q));
  }

  const out: QuestionRecord[] = [];
  let foundAnyArray = false;

  for (const [topKey, topVal] of Object.entries(root)) {
    if (isQuestionArray(topVal)) {
      foundAnyArray = true;
      for (const item of topVal) {
        out.push(enrichQuestion(item, undefined, topKey));
      }
    } else if (topVal && typeof topVal === 'object' && !Array.isArray(topVal)) {
      for (const [subKey, subVal] of Object.entries(topVal as Record<string, unknown>)) {
        if (isQuestionArray(subVal)) {
          foundAnyArray = true;
          for (const item of subVal) {
            out.push(enrichQuestion(item, topKey, subKey));
          }
        }
      }
    }
  }

  if (!foundAnyArray) {
    throw new Error('Could not locate question arrays inside bank JSON.');
  }

  return out;
}

const WRAPPED_ARRAY_KEYS = new Set([
  'questions',
  'rows',
  'records',
  'items',
  'data',
  'entries',
  'list',
  'results',
]);

export type RawSchemaMode =
  | { kind: 'array' }
  | { kind: 'wrapped-questions'; key?: string; meta: Record<string, unknown> }
  | { kind: 'single-subject' }
  | { kind: 'nested-exam-subject' };

export function detectRawSchemaMode(parsed: unknown): RawSchemaMode {
  if (Array.isArray(parsed)) return { kind: 'array' };
  if (parsed && typeof parsed === 'object') {
    const root = parsed as Record<string, unknown>;
    const entries = Object.entries(root);
    const wrappedEntry = entries.find(
      ([k, v]) =>
        Array.isArray(v) &&
        (k === 'questions' ||
          (WRAPPED_ARRAY_KEYS.has(k) &&
            entries.some(([mk, mv]) => mk !== k && !Array.isArray(mv)))),
    );
    if (wrappedEntry) {
      const [wrapKey] = wrappedEntry;
      const meta: Record<string, unknown> = {};
      for (const [k, v] of entries) {
        if (k !== wrapKey) meta[k] = v;
      }
      return { kind: 'wrapped-questions', key: wrapKey, meta };
    }
    for (const val of Object.values(root)) {
      if (Array.isArray(val)) return { kind: 'single-subject' };
      if (val && typeof val === 'object' && !Array.isArray(val)) {
        return { kind: 'nested-exam-subject' };
      }
    }
  }
  return { kind: 'array' };
}

export function rebuildRawPayload(questions: QuestionRecord[], mode: RawSchemaMode): unknown {
  if (mode.kind === 'array') return questions;
  if (mode.kind === 'wrapped-questions') {
    const key = mode.key || 'questions';
    return { ...mode.meta, [key]: questions };
  }
  if (mode.kind === 'single-subject') {
    if (questions.length === 0) return { General: [] };
    const grouped: Record<string, QuestionRecord[]> = {};
    for (const q of questions) {
      const subj = String(q.subject || 'General');
      if (!grouped[subj]) grouped[subj] = [];
      grouped[subj].push(q);
    }
    return grouped;
  }
  if (questions.length === 0) return { general: { General: [] } };
  const nested: Record<string, Record<string, QuestionRecord[]>> = {};
  for (const q of questions) {
    const ex = String(q.exam || 'general');
    const subj = String(q.subject || 'General');
    if (!nested[ex]) nested[ex] = {};
    if (!nested[ex][subj]) nested[ex][subj] = [];
    nested[ex][subj].push(q);
  }
  return nested;
}

