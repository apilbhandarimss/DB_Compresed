import { normalizeBankPayload } from '../shared/bankNormalizer.ts';
import { buildBankAad } from '../shared/crypto-constants.ts';
import type { BankManifest, QuestionRecord } from '../shared/types.ts';

export interface WorkerFacets {
  totalQuestions: number;
  exams: Array<{ name: string; count: number }>;
  subjects: Array<{ name: string; count: number }>;
  chaptersBySubject: Record<string, string[]>;
  difficulties: string[];
  languages: string[];
}

export interface QueryFilters {
  search: string;
  exam: string;
  subject: string;
  chapter: string;
  difficulty: string;
  language: string;
  page: number;
  pageSize: number;
}

export interface QueryResult {
  items: QuestionRecord[];
  totalMatched: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

type RawSchemaMode =
  | { kind: 'array' }
  | { kind: 'wrapped-questions'; meta: Record<string, unknown> }
  | { kind: 'single-subject' }
  | { kind: 'nested-exam-subject' };

type WorkerInboundMessage =
  | {
      type: 'DECRYPT_AND_LOAD';
      requestId: number;
      key: CryptoKey;
      manifest: BankManifest;
      ciphertextBuffer: ArrayBuffer;
    }
  | {
      type: 'QUERY';
      requestId: number;
      filters: QueryFilters;
    }
  | {
      type: 'UPSERT_QUESTION';
      requestId: number;
      question: QuestionRecord;
    }
  | {
      type: 'DELETE_QUESTION';
      requestId: number;
      id: string | number;
    }
  | {
      type: 'EXPORT_BANK';
      requestId: number;
    }
  | {
      type: 'LOCK';
      requestId: number;
    };

let inMemoryRawPayload: unknown = null;
let inMemorySchemaMode: RawSchemaMode = { kind: 'array' };
let inMemoryQuestions: QuestionRecord[] = [];
let inMemoryFacets: WorkerFacets | null = null;

function detectRawSchemaMode(parsed: unknown): RawSchemaMode {
  if (Array.isArray(parsed)) return { kind: 'array' };
  if (parsed && typeof parsed === 'object') {
    const root = parsed as Record<string, unknown>;
    if (Array.isArray(root.questions)) {
      const meta: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(root)) {
        if (k !== 'questions') meta[k] = v;
      }
      return { kind: 'wrapped-questions', meta };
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

function rebuildRawPayload(questions: QuestionRecord[], mode: RawSchemaMode): unknown {
  if (mode.kind === 'array') return questions;
  if (mode.kind === 'wrapped-questions') {
    return { ...mode.meta, questions };
  }
  if (mode.kind === 'single-subject') {
    const grouped: Record<string, QuestionRecord[]> = {};
    for (const q of questions) {
      const subj = String(q.subject || 'General');
      if (!grouped[subj]) grouped[subj] = [];
      grouped[subj].push(q);
    }
    return grouped;
  }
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

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(b64);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function sha256Hex(buffer: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  const view = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < view.length; i += 1) {
    hex += view[i].toString(16).padStart(2, '0');
  }
  return hex;
}

async function decompressGzip(compressedBytes: ArrayBuffer): Promise<ArrayBuffer> {
  const stream = new Blob([compressedBytes])
    .stream()
    .pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).arrayBuffer();
}

function buildFacets(questions: QuestionRecord[]): WorkerFacets {
  const examCounts = new Map<string, number>();
  const subjectCounts = new Map<string, number>();
  const chapterSets = new Map<string, Set<string>>();
  const difficultySet = new Set<string>();
  const languageSet = new Set<string>();

  for (let i = 0; i < questions.length; i += 1) {
    const q = questions[i];
    if (q.exam) {
      examCounts.set(q.exam, (examCounts.get(q.exam) || 0) + 1);
    }
    const subj = String(q.subject || 'Uncategorized');
    const chap = String(q.chapter || 'General');
    subjectCounts.set(subj, (subjectCounts.get(subj) || 0) + 1);

    let chapSet = chapterSets.get(subj);
    if (!chapSet) {
      chapSet = new Set<string>();
      chapterSets.set(subj, chapSet);
    }
    chapSet.add(chap);

    if (q.difficulty) difficultySet.add(String(q.difficulty));
    if (q.language) languageSet.add(String(q.language));
  }

  const exams = [...examCounts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

  const subjects = [...subjectCounts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

  const chaptersBySubject: Record<string, string[]> = {};
  for (const [subj, set] of chapterSets.entries()) {
    chaptersBySubject[subj] = [...set].sort((a, b) => a.localeCompare(b));
  }

  return {
    totalQuestions: questions.length,
    exams,
    subjects,
    chaptersBySubject,
    difficulties: [...difficultySet].sort(),
    languages: [...languageSet].sort(),
  };
}

function queryQuestions(filters: QueryFilters): QueryResult {
  const searchLower = filters.search.trim().toLowerCase();
  const matched: QuestionRecord[] = [];

  for (let i = 0; i < inMemoryQuestions.length; i += 1) {
    const q = inMemoryQuestions[i];
    if (filters.exam && filters.exam !== 'all' && String(q.exam || '') !== filters.exam) {
      continue;
    }
    if (filters.subject && filters.subject !== 'all' && String(q.subject) !== filters.subject) {
      continue;
    }
    if (filters.chapter && filters.chapter !== 'all' && String(q.chapter) !== filters.chapter) {
      continue;
    }
    if (
      filters.difficulty &&
      filters.difficulty !== 'all' &&
      String(q.difficulty || '').toLowerCase() !== filters.difficulty.toLowerCase()
    ) {
      continue;
    }
    if (filters.language && filters.language !== 'all' && String(q.language || '') !== filters.language) {
      continue;
    }
    if (searchLower) {
      const hay = `${q.id} ${q.exam || ''} ${q.question} ${q.subject} ${q.chapter_no || ''} ${q.chapter}`.toLowerCase();
      if (!hay.includes(searchLower)) continue;
    }
    matched.push(q);
  }

  const pageSize = Math.max(1, Math.min(100, filters.pageSize));
  const totalPages = Math.max(1, Math.ceil(matched.length / pageSize));
  const page = Math.max(1, Math.min(totalPages, filters.page));
  const start = (page - 1) * pageSize;

  return {
    items: matched.slice(start, start + pageSize),
    totalMatched: matched.length,
    page,
    pageSize,
    totalPages,
  };
}

self.onmessage = async (event: MessageEvent<WorkerInboundMessage>) => {
  const msg = event.data;

  try {
    if (msg.type === 'LOCK') {
      inMemoryRawPayload = null;
      inMemorySchemaMode = { kind: 'array' };
      inMemoryQuestions = [];
      inMemoryFacets = null;
      self.postMessage({ requestId: msg.requestId, ok: true });
      return;
    }

    if (msg.type === 'UPSERT_QUESTION') {
      const targetId = String(msg.question.id);
      const idx = inMemoryQuestions.findIndex((q) => String(q.id) === targetId);
      if (idx >= 0) {
        inMemoryQuestions = [
          ...inMemoryQuestions.slice(0, idx),
          msg.question,
          ...inMemoryQuestions.slice(idx + 1),
        ];
      } else {
        inMemoryQuestions = [msg.question, ...inMemoryQuestions];
      }
      inMemoryRawPayload = rebuildRawPayload(inMemoryQuestions, inMemorySchemaMode);
      inMemoryFacets = buildFacets(inMemoryQuestions);
      self.postMessage({ requestId: msg.requestId, ok: true, facets: inMemoryFacets });
      return;
    }

    if (msg.type === 'DELETE_QUESTION') {
      const targetId = String(msg.id);
      inMemoryQuestions = inMemoryQuestions.filter((q) => String(q.id) !== targetId);
      inMemoryRawPayload = rebuildRawPayload(inMemoryQuestions, inMemorySchemaMode);
      inMemoryFacets = buildFacets(inMemoryQuestions);
      self.postMessage({ requestId: msg.requestId, ok: true, facets: inMemoryFacets });
      return;
    }

    if (msg.type === 'EXPORT_BANK') {
      if (!inMemoryRawPayload && inMemoryQuestions.length === 0) {
        throw new Error('Question bank is locked. Authenticate first to export.');
      }
      self.postMessage({
        requestId: msg.requestId,
        ok: true,
        exportData: {
          rawPayload: inMemoryRawPayload,
          questions: inMemoryQuestions,
        },
      });
      return;
    }

    if (msg.type === 'QUERY') {
      const result = queryQuestions(msg.filters);
      self.postMessage({ requestId: msg.requestId, ok: true, result });
      return;
    }

    if (msg.type === 'DECRYPT_AND_LOAD') {
      const { manifest, ciphertextBuffer, key } = msg;
      const expectedAad = buildBankAad(
        manifest.bankVersion,
        manifest.plaintextSha256,
        manifest.formatVersion,
      );
      if (manifest.aad !== expectedAad) {
        throw new Error('Manifest AAD integrity verification failed.');
      }

      const decryptedBuffer = await crypto.subtle.decrypt(
        {
          name: 'AES-GCM',
          iv: base64ToBytes(manifest.ivB64),
          additionalData: new TextEncoder().encode(manifest.aad),
        },
        key,
        ciphertextBuffer,
      );

      const plaintextBuffer =
        manifest.compression === 'gzip'
          ? await decompressGzip(decryptedBuffer)
          : decryptedBuffer;

      const actualPlainSha = await sha256Hex(plaintextBuffer);
      if (actualPlainSha !== manifest.plaintextSha256) {
        throw new Error('Decrypted plaintext SHA-256 verification failed.');
      }

      const jsonText = new TextDecoder().decode(plaintextBuffer);
      const parsed = JSON.parse(jsonText) as unknown;
      const questions = normalizeBankPayload(parsed);

      inMemorySchemaMode = detectRawSchemaMode(parsed);
      inMemoryRawPayload = parsed;
      inMemoryQuestions = questions;
      inMemoryFacets = buildFacets(questions);

      self.postMessage({
        requestId: msg.requestId,
        ok: true,
        facets: inMemoryFacets,
      });
    }
  } catch (err) {
    self.postMessage({
      requestId: msg.requestId,
      ok: false,
      error: err instanceof Error ? err.message : 'Worker processing failed.',
    });
  }
};
