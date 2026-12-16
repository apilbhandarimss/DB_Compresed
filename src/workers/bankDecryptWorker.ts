import {
  addColumnToRawPayload,
  appendRowToRawPayload,
  deleteRowFromRawPayload,
  extractNormalizedQuestionsFromPayload,
  formatAutoCellDisplay,
  inspectAutoDataset,
  updateRowInRawPayload,
  type AutoContainerShape,
  type AutoDatasetAnalysis,
  type AutoFieldInfo,
  type AutoRowLocation,
} from '../lib/autoDatasetDetector.ts';
import {
  detectRawSchemaMode,
  rebuildRawPayload,
  type RawSchemaMode,
} from '../shared/bankNormalizer.ts';
import { buildBankAad } from '../shared/crypto-constants.ts';
import type { BankManifest, QuestionRecord } from '../shared/types.ts';

export interface WorkerFacets {
  totalQuestions: number;
  exams: Array<{ name: string; count: number }>;
  subjects: Array<{ name: string; count: number }>;
  chaptersBySubject: Record<string, string[]>;
  allChapters: string[];
  chapterNos: string[];
  chapterPairs: Array<{ chapterNo: string; chapter: string; subject: string }>;
  difficulties: string[];
  languages: string[];
}

export interface WorkerDatasetMeta {
  shapeKind: AutoContainerShape['kind'];
  totalRows: number;
  columns: string[];
  groupColumns: string[];
  fields: AutoFieldInfo[];
  questionDetected: boolean;
  questionReason: string;
}

export interface AutoRowsQueryFilters {
  search: string;
  sortCol: string | null;
  sortDesc: boolean;
  page: number;
  pageSize: number;
}

export interface AutoRowsQueryResult {
  items: Array<{
    originalIndex: number;
    row: Record<string, unknown>;
    loc: AutoRowLocation;
  }>;
  totalMatched: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export type QuestionSortField = 'default' | 'id' | 'chapter_no' | 'chapter' | 'subject';

export interface QueryFilters {
  search: string;
  exam: string;
  subject: string;
  chapter: string;
  difficulty: string;
  language: string;
  sortBy?: QuestionSortField;
  sortDir?: 'asc' | 'desc';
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
      type: 'QUERY_AUTO_ROWS';
      requestId: number;
      filters: AutoRowsQueryFilters;
    }
  | {
      type: 'UPDATE_AUTO_CELL';
      requestId: number;
      rowIndex: number;
      col: string;
      nextValue: unknown;
    }
  | {
      type: 'ADD_AUTO_ROW';
      requestId: number;
    }
  | {
      type: 'ADD_AUTO_COLUMN';
      requestId: number;
      columnName: string;
    }
  | {
      type: 'DELETE_AUTO_ROW';
      requestId: number;
      rowIndex: number;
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
      type: 'REPLACE_RAW_PAYLOAD';
      requestId: number;
      rawPayload: unknown;
    }
  | {
      type: 'LOCK';
      requestId: number;
    };

let inMemoryRawPayload: unknown = null;
let inMemoryAnalysis: AutoDatasetAnalysis | null = null;
let inMemorySchemaMode: RawSchemaMode = { kind: 'array' };
let inMemoryQuestions: QuestionRecord[] = [];
let inMemoryFacets: WorkerFacets | null = null;

function buildEmptyFacets(): WorkerFacets {
  return {
    totalQuestions: 0,
    exams: [],
    subjects: [],
    chaptersBySubject: {},
    allChapters: [],
    chapterNos: [],
    chapterPairs: [],
    difficulties: [],
    languages: [],
  };
}

function buildDatasetMeta(analysis: AutoDatasetAnalysis): WorkerDatasetMeta {
  return {
    shapeKind: analysis.shape.kind,
    totalRows: analysis.totalRows,
    columns: analysis.columns,
    groupColumns: analysis.groupColumns,
    fields: analysis.fields,
    questionDetected: analysis.questionDetection.detected,
    questionReason: analysis.questionDetection.reason,
  };
}

function syncQuestionsFromRaw(parsed: unknown, analysis: AutoDatasetAnalysis): void {
  if (analysis.questionDetection.detected) {
    try {
      const questions = extractNormalizedQuestionsFromPayload(parsed);
      inMemorySchemaMode = analysis.questionDetection.schemaMode;
      inMemoryQuestions = questions;
      inMemoryFacets = buildFacets(questions);
      return;
    } catch {
      // Fall through to non-question state
    }
  }
  inMemorySchemaMode = detectRawSchemaMode(parsed);
  inMemoryQuestions = [];
  inMemoryFacets = buildEmptyFacets();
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
  const allChapterSet = new Set<string>();
  const chapterNoSet = new Set<string>();
  const pairMap = new Map<string, { chapterNo: string; chapter: string; subject: string }>();
  const difficultySet = new Set<string>();
  const languageSet = new Set<string>();

  for (let i = 0; i < questions.length; i += 1) {
    const q = questions[i];
    if (q.exam) {
      examCounts.set(q.exam, (examCounts.get(q.exam) || 0) + 1);
    }
    const subj = String(q.subject || 'Uncategorized');
    const chap = String(q.chapter || 'General');
    const chapNo = q.chapter_no !== undefined ? String(q.chapter_no).trim() : '';
    subjectCounts.set(subj, (subjectCounts.get(subj) || 0) + 1);

    let chapSet = chapterSets.get(subj);
    if (!chapSet) {
      chapSet = new Set<string>();
      chapterSets.set(subj, chapSet);
    }
    chapSet.add(chap);
    allChapterSet.add(chap);
    if (chapNo) chapterNoSet.add(chapNo);

    const pairKey = `${subj}::${chapNo}::${chap}`;
    if (!pairMap.has(pairKey)) {
      pairMap.set(pairKey, { chapterNo: chapNo, chapter: chap, subject: subj });
    }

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
    allChapters: [...allChapterSet].sort((a, b) => a.localeCompare(b)),
    chapterNos: [...chapterNoSet].sort((a, b) =>
      a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }),
    ),
    chapterPairs: [...pairMap.values()].sort(
      (a, b) =>
        a.chapterNo.localeCompare(b.chapterNo, undefined, { numeric: true, sensitivity: 'base' }) ||
        a.chapter.localeCompare(b.chapter),
    ),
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

  if (filters.sortBy && filters.sortBy !== 'default') {
    const dir = filters.sortDir === 'desc' ? -1 : 1;
    const field = filters.sortBy;
    matched.sort((a, b) => {
      const va = String(a[field] ?? '');
      const vb = String(b[field] ?? '');
      return (
        va.localeCompare(vb, undefined, { numeric: true, sensitivity: 'base' }) * dir
      );
    });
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

function queryAutoRows(filters: AutoRowsQueryFilters): AutoRowsQueryResult {
  if (!inMemoryAnalysis) {
    return { items: [], totalMatched: 0, page: 1, pageSize: filters.pageSize, totalPages: 1 };
  }
  const analysis = inMemoryAnalysis;
  const searchLower = filters.search.trim().toLowerCase();
  const matched: Array<{
    originalIndex: number;
    row: Record<string, unknown>;
    loc: AutoRowLocation;
  }> = [];

  for (let i = 0; i < analysis.rows.length; i += 1) {
    const row = analysis.rows[i];
    const loc = analysis.rowLocations[i] || { pathKeys: [], index: i };
    if (searchLower) {
      const groupHit = loc.pathKeys.some((pk) => pk.toLowerCase().includes(searchLower));
      const fieldHit =
        groupHit ||
        analysis.columns.some((col) =>
          formatAutoCellDisplay(row[col]).toLowerCase().includes(searchLower),
        );
      if (!fieldHit) continue;
    }
    matched.push({ originalIndex: i, row, loc });
  }

  if (filters.sortCol) {
    const col = filters.sortCol;
    const dir = filters.sortDesc ? -1 : 1;
    matched.sort((a, b) => {
      const av =
        col === '_group'
          ? a.loc.pathKeys[0] ?? ''
          : col === '_subgroup'
            ? a.loc.pathKeys[1] ?? ''
            : a.row[col];
      const bv =
        col === '_group'
          ? b.loc.pathKeys[0] ?? ''
          : col === '_subgroup'
            ? b.loc.pathKeys[1] ?? ''
            : b.row[col];
      if (typeof av === 'number' && typeof bv === 'number') {
        return (av - bv) * dir;
      }
      return (
        formatAutoCellDisplay(av).localeCompare(formatAutoCellDisplay(bv), undefined, {
          numeric: true,
          sensitivity: 'base',
        }) * dir
      );
    });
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
      inMemoryAnalysis = null;
      inMemorySchemaMode = { kind: 'array' };
      inMemoryQuestions = [];
      inMemoryFacets = null;
      self.postMessage({ requestId: msg.requestId, ok: true });
      return;
    }

    if (msg.type === 'QUERY_AUTO_ROWS') {
      const autoResult = queryAutoRows(msg.filters);
      self.postMessage({ requestId: msg.requestId, ok: true, autoResult });
      return;
    }

    if (msg.type === 'UPDATE_AUTO_CELL') {
      if (!inMemoryAnalysis) throw new Error('No dataset unlocked.');
      const curRow = inMemoryAnalysis.rows[msg.rowIndex];
      if (!curRow) throw new Error('Row not found.');
      const nextRow = { ...curRow, [msg.col]: msg.nextValue };
      inMemoryRawPayload = updateRowInRawPayload(
        inMemoryRawPayload,
        inMemoryAnalysis,
        msg.rowIndex,
        nextRow,
      );
      inMemoryAnalysis = inspectAutoDataset(inMemoryRawPayload);
      syncQuestionsFromRaw(inMemoryRawPayload, inMemoryAnalysis);
      self.postMessage({
        requestId: msg.requestId,
        ok: true,
        facets: inMemoryFacets,
        datasetMeta: buildDatasetMeta(inMemoryAnalysis),
      });
      return;
    }

    if (msg.type === 'ADD_AUTO_ROW') {
      if (!inMemoryAnalysis) throw new Error('No dataset unlocked.');
      const blank: Record<string, unknown> = {};
      for (const col of inMemoryAnalysis.columns) {
        if (col === 'id') {
          blank[col] = `row_${inMemoryAnalysis.totalRows + 1}`;
        } else {
          blank[col] = '';
        }
      }
      if (Object.keys(blank).length === 0) {
        blank.id = 1;
        blank.value = '';
      }
      inMemoryRawPayload = appendRowToRawPayload(inMemoryRawPayload, inMemoryAnalysis, blank);
      inMemoryAnalysis = inspectAutoDataset(inMemoryRawPayload);
      syncQuestionsFromRaw(inMemoryRawPayload, inMemoryAnalysis);
      self.postMessage({
        requestId: msg.requestId,
        ok: true,
        facets: inMemoryFacets,
        datasetMeta: buildDatasetMeta(inMemoryAnalysis),
      });
      return;
    }

    if (msg.type === 'ADD_AUTO_COLUMN') {
      if (!inMemoryAnalysis) throw new Error('No dataset unlocked.');
      inMemoryRawPayload = addColumnToRawPayload(
        inMemoryRawPayload,
        inMemoryAnalysis,
        msg.columnName,
      );
      inMemoryAnalysis = inspectAutoDataset(inMemoryRawPayload);
      syncQuestionsFromRaw(inMemoryRawPayload, inMemoryAnalysis);
      self.postMessage({
        requestId: msg.requestId,
        ok: true,
        facets: inMemoryFacets,
        datasetMeta: buildDatasetMeta(inMemoryAnalysis),
      });
      return;
    }

    if (msg.type === 'DELETE_AUTO_ROW') {
      if (!inMemoryAnalysis) throw new Error('No dataset unlocked.');
      inMemoryRawPayload = deleteRowFromRawPayload(
        inMemoryRawPayload,
        inMemoryAnalysis,
        msg.rowIndex,
      );
      inMemoryAnalysis = inspectAutoDataset(inMemoryRawPayload);
      syncQuestionsFromRaw(inMemoryRawPayload, inMemoryAnalysis);
      self.postMessage({
        requestId: msg.requestId,
        ok: true,
        facets: inMemoryFacets,
        datasetMeta: buildDatasetMeta(inMemoryAnalysis),
      });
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
      inMemoryAnalysis = inspectAutoDataset(inMemoryRawPayload);
      inMemoryFacets = buildFacets(inMemoryQuestions);
      self.postMessage({
        requestId: msg.requestId,
        ok: true,
        facets: inMemoryFacets,
        datasetMeta: buildDatasetMeta(inMemoryAnalysis),
      });
      return;
    }

    if (msg.type === 'DELETE_QUESTION') {
      const targetId = String(msg.id);
      inMemoryQuestions = inMemoryQuestions.filter((q) => String(q.id) !== targetId);
      inMemoryRawPayload = rebuildRawPayload(inMemoryQuestions, inMemorySchemaMode);
      inMemoryAnalysis = inspectAutoDataset(inMemoryRawPayload);
      inMemoryFacets = buildFacets(inMemoryQuestions);
      self.postMessage({
        requestId: msg.requestId,
        ok: true,
        facets: inMemoryFacets,
        datasetMeta: buildDatasetMeta(inMemoryAnalysis),
      });
      return;
    }

    if (msg.type === 'EXPORT_BANK') {
      if (inMemoryRawPayload === null && inMemoryQuestions.length === 0) {
        throw new Error('Encrypted database is locked. Authenticate or unlock first to export.');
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

    if (msg.type === 'REPLACE_RAW_PAYLOAD') {
      if (inMemoryRawPayload === null && inMemoryQuestions.length === 0) {
        throw new Error('Encrypted database is locked. Unlock first to update.');
      }
      inMemoryRawPayload = msg.rawPayload;
      inMemoryAnalysis = inspectAutoDataset(inMemoryRawPayload);
      syncQuestionsFromRaw(inMemoryRawPayload, inMemoryAnalysis);
      self.postMessage({
        requestId: msg.requestId,
        ok: true,
        facets: inMemoryFacets,
        datasetMeta: buildDatasetMeta(inMemoryAnalysis),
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
      let parsed: unknown;
      try {
        parsed = JSON.parse(jsonText) as unknown;
      } catch {
        parsed = { raw_text: jsonText };
      }

      const analysis = inspectAutoDataset(parsed);
      inMemoryRawPayload = parsed;
      inMemoryAnalysis = analysis;
      syncQuestionsFromRaw(parsed, analysis);

      self.postMessage({
        requestId: msg.requestId,
        ok: true,
        facets: inMemoryFacets,
        datasetMeta: buildDatasetMeta(analysis),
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
