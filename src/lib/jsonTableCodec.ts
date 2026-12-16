import type { CellValue, TableRow } from './csvCodec.ts';

export type JsonWrapperKind =
  | { mode: 'array' }
  | { mode: 'wrapped'; key: string; meta: Record<string, unknown> }
  | { mode: 'object' };

export interface ParsedJsonTable {
  columns: string[];
  rows: TableRow[];
  wrapper: JsonWrapperKind;
}

function normalizeRowRecord(item: unknown): TableRow {
  if (item && typeof item === 'object' && !Array.isArray(item)) {
    const out: TableRow = {};
    for (const [k, v] of Object.entries(item as Record<string, unknown>)) {
      out[k] = (v === undefined ? null : v) as CellValue;
    }
    return out;
  }
  return { value: (item === undefined ? null : item) as CellValue };
}

function collectColumns(rows: TableRow[]): string[] {
  const cols: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (!seen.has(key)) {
        seen.add(key);
        cols.push(key);
      }
    }
  }
  return cols;
}

export function parseJsonTable(jsonText: string): ParsedJsonTable {
  const trimmed = jsonText.trim();
  if (!trimmed) {
    return { columns: [], rows: [], wrapper: { mode: 'array' } };
  }

  const parsed = JSON.parse(trimmed) as unknown;

  if (Array.isArray(parsed)) {
    const rows = parsed.map(normalizeRowRecord);
    return { columns: collectColumns(rows), rows, wrapper: { mode: 'array' } };
  }

  if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    const preferredKeys = ['rows', 'records', 'items', 'data', 'questions', 'entries'];
    for (const k of preferredKeys) {
      if (Array.isArray(obj[k])) {
        const meta: Record<string, unknown> = {};
        for (const [mk, mv] of Object.entries(obj)) {
          if (mk !== k) meta[mk] = mv;
        }
        const rows = (obj[k] as unknown[]).map(normalizeRowRecord);
        return {
          columns: collectColumns(rows),
          rows,
          wrapper: { mode: 'wrapped', key: k, meta },
        };
      }
    }

    // Any first array-of-objects property inside a JSON object
    for (const [k, v] of Object.entries(obj)) {
      if (
        Array.isArray(v) &&
        (v.length === 0 || (typeof v[0] === 'object' && v[0] !== null && !Array.isArray(v[0])))
      ) {
        const meta: Record<string, unknown> = {};
        for (const [mk, mv] of Object.entries(obj)) {
          if (mk !== k) meta[mk] = mv;
        }
        const rows = v.map(normalizeRowRecord);
        return {
          columns: collectColumns(rows),
          rows,
          wrapper: { mode: 'wrapped', key: k, meta },
        };
      }
    }

    const singleRow = normalizeRowRecord(obj);
    return {
      columns: Object.keys(singleRow),
      rows: [singleRow],
      wrapper: { mode: 'object' },
    };
  }

  return {
    columns: ['value'],
    rows: [{ value: parsed as CellValue }],
    wrapper: { mode: 'array' },
  };
}

export function serializeJsonTable(
  rows: TableRow[],
  wrapper: JsonWrapperKind = { mode: 'array' },
): string {
  if (wrapper.mode === 'wrapped') {
    return (
      JSON.stringify(
        {
          ...wrapper.meta,
          [wrapper.key]: rows,
        },
        null,
        2,
      ) + '\n'
    );
  }
  if (wrapper.mode === 'object' && rows.length === 1) {
    return JSON.stringify(rows[0], null, 2) + '\n';
  }
  return JSON.stringify(rows, null, 2) + '\n';
}
