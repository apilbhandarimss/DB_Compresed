import {
  detectRawSchemaMode,
  normalizeBankPayload,
  type RawSchemaMode,
} from '../shared/bankNormalizer.ts';
import type { QuestionRecord } from '../shared/types.ts';
import { serializeCsvTable, type CellValue, type TableRow } from './csvCodec.ts';
import { generateSqlDumpForRows } from './legacyBankExtractor.ts';

export type AutoFieldKind =
  | 'string'
  | 'number'
  | 'boolean'
  | 'array'
  | 'object'
  | 'null'
  | 'mixed';

export interface AutoFieldInfo {
  name: string;
  kind: AutoFieldKind;
  nonEmptyCount: number;
  sample: string;
}

export type AutoContainerShape =
  | { kind: 'array' }
  | { kind: 'wrapped'; key: string; meta: Record<string, unknown> }
  | { kind: 'grouped-map' }
  | { kind: 'nested-map' }
  | { kind: 'object' }
  | { kind: 'primitive-array' };

export interface AutoRowLocation {
  pathKeys: string[];
  index: number;
}

export interface QuestionFormatDetection {
  detected: boolean;
  matchedCount: number;
  sampleChecked: number;
  schemaMode: RawSchemaMode;
  reason: string;
}

export interface AutoDatasetAnalysis {
  shape: AutoContainerShape;
  totalRows: number;
  columns: string[];
  groupColumns: string[];
  fields: AutoFieldInfo[];
  rows: Record<string, unknown>[];
  rowLocations: AutoRowLocation[];
  questionDetection: QuestionFormatDetection;
}

const WRAPPER_COLLECTION_KEYS = new Set([
  'questions',
  'rows',
  'records',
  'items',
  'data',
  'entries',
  'list',
  'results',
]);

const PREFERRED_QUESTION_ORDER = [
  'id',
  'exam',
  'subject',
  'chapter_no',
  'chapter',
  'question',
  'options',
  'answer',
  'solution',
  'difficulty',
  'language',
];

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function isArrayOfObjects(val: unknown): val is Array<Record<string, unknown>> {
  if (!Array.isArray(val)) return false;
  if (val.length === 0) return false;
  return val.slice(0, 10).some((item) => isPlainObject(item));
}

function toRecordRow(item: unknown): Record<string, unknown> {
  if (isPlainObject(item)) {
    return { ...item };
  }
  return { value: item === undefined ? null : item };
}

function inferValueKind(val: unknown): AutoFieldKind {
  if (val === null || val === undefined) return 'null';
  if (Array.isArray(val)) return 'array';
  if (typeof val === 'number') return 'number';
  if (typeof val === 'boolean') return 'boolean';
  if (typeof val === 'object') return 'object';
  return 'string';
}

export function formatAutoCellDisplay(val: unknown): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'string') return val;
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  try {
    return JSON.stringify(val);
  } catch {
    return String(val);
  }
}

export function parseAutoCellInput(raw: string, previousValue: unknown): unknown {
  const trimmed = raw.trim();
  if (trimmed === '') {
    return typeof previousValue === 'string' || previousValue === undefined ? '' : null;
  }
  if (trimmed === 'null') return null;
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
    const n = Number(trimmed);
    if (Number.isFinite(n)) return n;
  }
  if (
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  ) {
    try {
      return JSON.parse(trimmed) as unknown;
    } catch {
      return raw;
    }
  }
  return raw;
}

function collectColumnsAndFields(rows: Record<string, unknown>[]): {
  columns: string[];
  fields: AutoFieldInfo[];
} {
  const orderedCols: string[] = [];
  const seenCols = new Set<string>();
  const stats = new Map<
    string,
    { kinds: Set<AutoFieldKind>; nonEmptyCount: number; sample: string }
  >();

  // Scan up to 2,500 rows for schema discovery so even 70k+ files stay instantaneous
  const scanLimit = Math.min(rows.length, 2500);
  for (let i = 0; i < scanLimit; i += 1) {
    const row = rows[i];
    for (const [key, val] of Object.entries(row)) {
      if (!seenCols.has(key)) {
        seenCols.add(key);
        orderedCols.push(key);
        stats.set(key, { kinds: new Set(), nonEmptyCount: 0, sample: '' });
      }
      const entry = stats.get(key)!;
      const k = inferValueKind(val);
      if (k !== 'null') {
        entry.kinds.add(k);
      }
      const hasContent =
        val !== null &&
        val !== undefined &&
        !(typeof val === 'string' && val.trim() === '') &&
        !(Array.isArray(val) && val.length === 0);
      if (hasContent) {
        entry.nonEmptyCount += 1;
        if (!entry.sample) {
          const text = formatAutoCellDisplay(val);
          entry.sample = text.length > 48 ? `${text.slice(0, 45)}...` : text;
        }
      }
    }
  }

  // Order preferred question/id columns first if present, keeping all discovered extra fields intact
  const prioritized: string[] = [];
  const remaining: string[] = [];
  const colSet = new Set(orderedCols);
  for (const pref of PREFERRED_QUESTION_ORDER) {
    if (colSet.has(pref)) prioritized.push(pref);
  }
  const priSet = new Set(prioritized);
  for (const col of orderedCols) {
    if (!priSet.has(col)) remaining.push(col);
  }
  const columns = [...prioritized, ...remaining];

  const fields: AutoFieldInfo[] = columns.map((name) => {
    const entry = stats.get(name)!;
    let kind: AutoFieldKind = 'null';
    if (entry.kinds.size === 1) {
      kind = [...entry.kinds][0];
    } else if (entry.kinds.size > 1) {
      kind = 'mixed';
    }
    return {
      name,
      kind,
      nonEmptyCount: entry.nonEmptyCount,
      sample: entry.sample,
    };
  });

  return { columns, fields };
}

function isQuestionLikeRecord(row: Record<string, unknown>): boolean {
  const hasQuestionStr = typeof row.question === 'string';
  const hasOptionsArr = Array.isArray(row.options);
  const hasChapterMeta =
    typeof row.chapter === 'string' ||
    typeof row.chapter_no === 'string' ||
    typeof row.chapter_no === 'number';
  const hasAnswerMeta =
    row.answer !== undefined ||
    row.correct_answer !== undefined ||
    row.correct_option !== undefined;

  if (hasQuestionStr && hasOptionsArr) return true;
  if (hasQuestionStr && (hasChapterMeta || hasAnswerMeta)) return true;
  if (hasOptionsArr && row.options && (row.options as unknown[]).length > 0 && hasChapterMeta) {
    return true;
  }
  return false;
}

export function detectQuestionFormatFromRows(
  rows: Record<string, unknown>[],
  parsed: unknown,
  shape: AutoContainerShape,
): QuestionFormatDetection {
  const schemaMode: RawSchemaMode =
    shape.kind === 'object' ? { kind: 'array' } : detectRawSchemaMode(parsed);

  if (rows.length === 0) {
    return {
      detected: false,
      matchedCount: 0,
      sampleChecked: 0,
      schemaMode,
      reason: 'Dataset has 0 rows.',
    };
  }

  const sampleChecked = Math.min(rows.length, 100);
  let matchedCount = 0;
  for (let i = 0; i < sampleChecked; i += 1) {
    if (isQuestionLikeRecord(rows[i])) {
      matchedCount += 1;
    }
  }

  const ratio = matchedCount / sampleChecked;
  const detected = matchedCount > 0 && ratio >= 0.5;

  return {
    detected,
    matchedCount,
    sampleChecked,
    schemaMode,
    reason: detected
      ? `Detected question schema (${matchedCount}/${sampleChecked} sampled records include question/options/chapter fields).`
      : 'Records do not match the question/options format.',
  };
}

/**
 * Automatically inspects ANY JSON/object/array payload, discovers all fields,
 * builds tabular rows + row coordinates, and checks whether it matches the
 * Question Bank format ({ id, chapter_no, chapter, question, options, ... }).
 */
export function inspectAutoDataset(parsed: unknown): AutoDatasetAnalysis {
  let shape: AutoContainerShape = { kind: 'array' };
  let rows: Record<string, unknown>[] = [];
  let rowLocations: AutoRowLocation[] = [];
  let groupColumns: string[] = [];

  if (Array.isArray(parsed)) {
    const allPrimitives =
      parsed.length > 0 && parsed.every((item) => !isPlainObject(item));
    if (allPrimitives) {
      shape = { kind: 'primitive-array' };
      rows = parsed.map((val) => ({ value: val }));
      rowLocations = parsed.map((_, index) => ({ pathKeys: [], index }));
    } else {
      shape = { kind: 'array' };
      rows = parsed.map((item) => toRecordRow(item));
      rowLocations = parsed.map((_, index) => ({ pathKeys: [], index }));
    }
  } else if (isPlainObject(parsed)) {
    const entries = Object.entries(parsed);

    // 1. Check wrapped collection (e.g. { questions: [...] } or { meta: ..., items: [...] })
    const arrayObjEntries = entries.filter(
      ([k, v]) =>
        Array.isArray(v) &&
        (isArrayOfObjects(v) || (v.length === 0 && WRAPPER_COLLECTION_KEYS.has(k))),
    );

    const hasNestedObjOfArrays = entries.some(
      ([, v]) =>
        isPlainObject(v) &&
        Object.values(v).some((sv) => isArrayOfObjects(sv) || (Array.isArray(sv) && sv.length === 0)),
    );

    if (
      arrayObjEntries.length === 1 &&
      !hasNestedObjOfArrays &&
      (WRAPPER_COLLECTION_KEYS.has(arrayObjEntries[0][0]) ||
        entries.some(([mk, mv]) => mk !== arrayObjEntries[0][0] && !Array.isArray(mv)))
    ) {
      const [wrapKey, wrapVal] = arrayObjEntries[0];
      const meta: Record<string, unknown> = {};
      for (const [mk, mv] of entries) {
        if (mk !== wrapKey) meta[mk] = mv;
      }
      const arr = wrapVal as unknown[];
      shape = { kind: 'wrapped', key: wrapKey, meta };
      rows = arr.map((item) => toRecordRow(item));
      rowLocations = arr.map((_, index) => ({ pathKeys: [], index }));
    } else if (hasNestedObjOfArrays) {
      // 2. Check 2-level nested object map (and possibly mixed 1-level arrays)
      shape = { kind: 'nested-map' };
      groupColumns = ['_group', '_subgroup'];
      for (const [topKey, topVal] of entries) {
        if (Array.isArray(topVal) && (isArrayOfObjects(topVal) || topVal.length === 0)) {
          topVal.forEach((item, index) => {
            rows.push(toRecordRow(item));
            rowLocations.push({ pathKeys: [topKey], index });
          });
        } else if (isPlainObject(topVal)) {
          for (const [subKey, subVal] of Object.entries(topVal)) {
            if (Array.isArray(subVal)) {
              subVal.forEach((item, index) => {
                rows.push(toRecordRow(item));
                rowLocations.push({ pathKeys: [topKey, subKey], index });
              });
            }
          }
        }
      }
    } else if (arrayObjEntries.length >= 1) {
      // 3. 1-level grouped object map: { mathematics: [...], physics: [...] }
      shape = { kind: 'grouped-map' };
      groupColumns = ['_group'];
      for (const [groupKey, groupVal] of entries) {
        if (Array.isArray(groupVal)) {
          groupVal.forEach((item, index) => {
            rows.push(toRecordRow(item));
            rowLocations.push({ pathKeys: [groupKey], index });
          });
        }
      }
    } else {
      // 4. Single JSON object record (e.g. { id, chapter_no, chapter, question, options } or config object)
      shape = { kind: 'object' };
      rows = [toRecordRow(parsed)];
      rowLocations = [{ pathKeys: [], index: -1 }];
    }
  } else if (parsed !== undefined && parsed !== null && String(parsed).trim() !== '') {
    shape = { kind: 'primitive-array' };
    rows = [{ value: parsed }];
    rowLocations = [{ pathKeys: [], index: 0 }];
  }

  const { columns, fields } = collectColumnsAndFields(rows);
  const questionDetection = detectQuestionFormatFromRows(rows, parsed, shape);

  return {
    shape,
    totalRows: rows.length,
    columns,
    groupColumns,
    fields,
    rows,
    rowLocations,
    questionDetection,
  };
}

/**
 * Safely normalizes a detected question dataset into QuestionRecord[]
 * regardless of whether it was a flat array, wrapped object, nested map,
 * or single question JSON object.
 */
export function extractNormalizedQuestionsFromPayload(parsed: unknown): QuestionRecord[] {
  if (isPlainObject(parsed)) {
    const analysis = inspectAutoDataset(parsed);
    if (analysis.shape.kind === 'object') {
      return normalizeBankPayload([parsed]);
    }
    if (analysis.shape.kind === 'wrapped') {
      const target = parsed[analysis.shape.key];
      if (Array.isArray(target)) {
        return normalizeBankPayload(target);
      }
    }
  }
  return normalizeBankPayload(parsed);
}

/**
 * Applies a row edit back onto a cloned copy of the raw payload, preserving
 * wrappers and nested group keys.
 */
export function updateRowInRawPayload(
  rawPayload: unknown,
  analysis: AutoDatasetAnalysis,
  rowIndex: number,
  nextRow: Record<string, unknown>,
): unknown {
  if (rowIndex < 0 || rowIndex >= analysis.rowLocations.length) {
    return rawPayload;
  }
  const loc = analysis.rowLocations[rowIndex];

  if (analysis.shape.kind === 'primitive-array') {
    const arr = Array.isArray(rawPayload) ? [...rawPayload] : [];
    arr[loc.index] = nextRow.value;
    return arr;
  }

  if (analysis.shape.kind === 'array') {
    const arr = Array.isArray(rawPayload) ? [...rawPayload] : [];
    arr[loc.index] = { ...nextRow };
    return arr;
  }

  if (analysis.shape.kind === 'object') {
    return { ...nextRow };
  }

  if (analysis.shape.kind === 'wrapped') {
    const root = isPlainObject(rawPayload) ? { ...rawPayload } : {};
    const key = analysis.shape.key;
    const list = Array.isArray(root[key]) ? [...(root[key] as unknown[])] : [];
    list[loc.index] = { ...nextRow };
    root[key] = list;
    return root;
  }

  if (analysis.shape.kind === 'grouped-map' || analysis.shape.kind === 'nested-map') {
    const root = isPlainObject(rawPayload) ? { ...rawPayload } : {};
    if (loc.pathKeys.length === 1) {
      const [g] = loc.pathKeys;
      const list = Array.isArray(root[g]) ? [...(root[g] as unknown[])] : [];
      list[loc.index] = { ...nextRow };
      root[g] = list;
    } else if (loc.pathKeys.length === 2) {
      const [g, sg] = loc.pathKeys;
      const subObj = isPlainObject(root[g]) ? { ...(root[g] as Record<string, unknown>) } : {};
      const list = Array.isArray(subObj[sg]) ? [...(subObj[sg] as unknown[])] : [];
      list[loc.index] = { ...nextRow };
      subObj[sg] = list;
      root[g] = subObj;
    }
    return root;
  }

  return rawPayload;
}

export function appendRowToRawPayload(
  rawPayload: unknown,
  analysis: AutoDatasetAnalysis,
  newRow: Record<string, unknown>,
  targetGroup?: string,
): unknown {
  if (analysis.shape.kind === 'primitive-array') {
    const arr = Array.isArray(rawPayload) ? [...rawPayload] : [];
    arr.push(newRow.value ?? '');
    return arr;
  }

  if (analysis.shape.kind === 'array') {
    const arr = Array.isArray(rawPayload) ? [...rawPayload] : [];
    arr.push({ ...newRow });
    return arr;
  }

  if (analysis.shape.kind === 'object') {
    // Convert single object to array of 2 rows if a second row is added
    return [toRecordRow(rawPayload), { ...newRow }];
  }

  if (analysis.shape.kind === 'wrapped') {
    const root = isPlainObject(rawPayload) ? { ...rawPayload } : {};
    const key = analysis.shape.key;
    const list = Array.isArray(root[key]) ? [...(root[key] as unknown[])] : [];
    list.push({ ...newRow });
    root[key] = list;
    return root;
  }

  if (analysis.shape.kind === 'grouped-map') {
    const root = isPlainObject(rawPayload) ? { ...rawPayload } : {};
    const firstLoc = analysis.rowLocations[0]?.pathKeys[0];
    const key = targetGroup || firstLoc || 'items';
    const list = Array.isArray(root[key]) ? [...(root[key] as unknown[])] : [];
    list.push({ ...newRow });
    root[key] = list;
    return root;
  }

  if (analysis.shape.kind === 'nested-map') {
    const root = isPlainObject(rawPayload) ? { ...rawPayload } : {};
    const loc = analysis.rowLocations[0];
    const g = loc?.pathKeys[0] || 'default';
    const sg = loc?.pathKeys[1];
    if (sg) {
      const subObj = isPlainObject(root[g]) ? { ...(root[g] as Record<string, unknown>) } : {};
      const list = Array.isArray(subObj[sg]) ? [...(subObj[sg] as unknown[])] : [];
      list.push({ ...newRow });
      subObj[sg] = list;
      root[g] = subObj;
    } else {
      const list = Array.isArray(root[g]) ? [...(root[g] as unknown[])] : [];
      list.push({ ...newRow });
      root[g] = list;
    }
    return root;
  }

  return [newRow];
}

export function deleteRowFromRawPayload(
  rawPayload: unknown,
  analysis: AutoDatasetAnalysis,
  rowIndex: number,
): unknown {
  if (rowIndex < 0 || rowIndex >= analysis.rowLocations.length) {
    return rawPayload;
  }
  const loc = analysis.rowLocations[rowIndex];

  if (analysis.shape.kind === 'array' || analysis.shape.kind === 'primitive-array') {
    const arr = Array.isArray(rawPayload) ? [...rawPayload] : [];
    arr.splice(loc.index, 1);
    return arr;
  }

  if (analysis.shape.kind === 'object') {
    return {};
  }

  if (analysis.shape.kind === 'wrapped') {
    const root = isPlainObject(rawPayload) ? { ...rawPayload } : {};
    const key = analysis.shape.key;
    const list = Array.isArray(root[key]) ? [...(root[key] as unknown[])] : [];
    list.splice(loc.index, 1);
    root[key] = list;
    return root;
  }

  if (analysis.shape.kind === 'grouped-map' || analysis.shape.kind === 'nested-map') {
    const root = isPlainObject(rawPayload) ? { ...rawPayload } : {};
    if (loc.pathKeys.length === 1) {
      const [g] = loc.pathKeys;
      const list = Array.isArray(root[g]) ? [...(root[g] as unknown[])] : [];
      list.splice(loc.index, 1);
      root[g] = list;
    } else if (loc.pathKeys.length === 2) {
      const [g, sg] = loc.pathKeys;
      const subObj = isPlainObject(root[g]) ? { ...(root[g] as Record<string, unknown>) } : {};
      const list = Array.isArray(subObj[sg]) ? [...(subObj[sg] as unknown[])] : [];
      list.splice(loc.index, 1);
      subObj[sg] = list;
      root[g] = subObj;
    }
    return root;
  }

  return rawPayload;
}

export function addColumnToRawPayload(
  rawPayload: unknown,
  analysis: AutoDatasetAnalysis,
  columnName: string,
): unknown {
  let next = rawPayload;
  analysis.rows.forEach((row, idx) => {
    if (!(columnName in row)) {
      next = updateRowInRawPayload(next, analysis, idx, { ...row, [columnName]: '' });
    }
  });
  return next;
}

export function exportAutoDatasetToFormats(
  rawPayload: unknown,
  analysis: AutoDatasetAnalysis,
  baseSlug = 'dataset',
): Array<{ path: string; content: string; format: 'json' | 'csv' | 'sql'; rowCount: number }> {
  const cleanSlug =
    baseSlug
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'dataset';

  const exportCols = [...analysis.groupColumns, ...analysis.columns];
  const exportRows: TableRow[] = analysis.rows.map((row, i) => {
    const loc = analysis.rowLocations[i];
    const out: TableRow = {};
    if (analysis.groupColumns.includes('_group') && loc?.pathKeys[0]) {
      out._group = loc.pathKeys[0];
    }
    if (analysis.groupColumns.includes('_subgroup') && loc?.pathKeys[1]) {
      out._subgroup = loc.pathKeys[1];
    }
    for (const c of analysis.columns) {
      out[c] = (row[c] ?? null) as CellValue;
    }
    return out;
  });

  return [
    {
      path: `${cleanSlug}.original.json`,
      content: `${JSON.stringify(rawPayload, null, 2)}\n`,
      format: 'json',
      rowCount: analysis.totalRows,
    },
    {
      path: `tables/${cleanSlug}.json`,
      content: `${JSON.stringify(exportRows, null, 2)}\n`,
      format: 'json',
      rowCount: analysis.totalRows,
    },
    {
      path: `tables/${cleanSlug}.csv`,
      content: serializeCsvTable(exportCols, exportRows),
      format: 'csv',
      rowCount: analysis.totalRows,
    },
    {
      path: `migrations/${cleanSlug}.sql`,
      content: generateSqlDumpForRows(cleanSlug, exportCols, exportRows),
      format: 'sql',
      rowCount: analysis.totalRows,
    },
  ];
}
