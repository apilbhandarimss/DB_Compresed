import {
  inspectAutoDataset,
  parseAutoCellInput,
  type AutoDatasetAnalysis,
} from './autoDatasetDetector.ts';
import type { CellValue, TableRow } from './csvCodec.ts';
import type { SqlTableState } from './sqlEngine.ts';

export interface SqlDatasetBinding {
  analysis: AutoDatasetAnalysis;
  rawPayload: unknown;
}

export function sanitizeSqlTableName(pathOrName: string): string {
  const base = pathOrName.split('/').pop() || pathOrName;
  const noExt = base.replace(/\.(enc|json|csv|sql)$/i, '');
  const cleaned = noExt.replace(/[^a-zA-Z0-9_]/g, '_').replace(/^_+|_+$/g, '');
  if (!cleaned) return 'dataset';
  return /^[0-9]/.test(cleaned) ? `t_${cleaned}` : cleaned;
}

export function pickPairedManifestPath(encFilePath: string, candidates: string[]): string {
  const idx = encFilePath.lastIndexOf('/');
  const folder = idx === -1 ? '' : encFilePath.slice(0, idx);
  const baseNoExt = encFilePath.replace(/\.enc$/i, '');
  const specificManifest = `${baseNoExt}.manifest.json`;
  if (candidates.includes(specificManifest)) return specificManifest;
  const folderManifest = folder ? `${folder}/manifest.json` : 'manifest.json';
  if (candidates.includes(folderManifest)) return folderManifest;
  return candidates.find((p) => p.endsWith('manifest.json')) || folderManifest;
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

/**
 * Converts any decoded JSON/object/nested-map payload (including decrypted .enc payloads)
 * into a SqlTableState compatible with executeSqlBatch while keeping lossless reconstruction info.
 */
export function rawPayloadToSqlTable(
  rawPayload: unknown,
  tableName: string,
  path: string,
): { table: SqlTableState; binding: SqlDatasetBinding } {
  const analysis = inspectAutoDataset(rawPayload);
  const columns = [...analysis.groupColumns, ...analysis.columns];
  const rows: TableRow[] = analysis.rows.map((row, idx) => {
    const loc = analysis.rowLocations[idx];
    const out: TableRow = {};
    if (analysis.groupColumns.includes('_group')) {
      out._group = loc?.pathKeys[0] ?? null;
    }
    if (analysis.groupColumns.includes('_subgroup')) {
      out._subgroup = loc?.pathKeys[1] ?? null;
    }
    for (const col of analysis.columns) {
      const val = row[col];
      out[col] = (val === undefined ? null : val) as CellValue;
    }
    return out;
  });

  return {
    table: {
      name: sanitizeSqlTableName(tableName),
      path,
      format: 'json',
      columns,
      rows,
    },
    binding: {
      analysis,
      rawPayload,
    },
  };
}

function coerceSqlCellToPayloadValue(
  val: CellValue | undefined,
  fieldKind: string | undefined,
): unknown {
  if (val === undefined) return null;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (
      (fieldKind === 'array' || fieldKind === 'object' || fieldKind === 'mixed') &&
      ((trimmed.startsWith('[') && trimmed.endsWith(']')) ||
        (trimmed.startsWith('{') && trimmed.endsWith('}')))
    ) {
      try {
        return JSON.parse(trimmed) as unknown;
      } catch {
        return val;
      }
    }
    if (fieldKind === 'array' || fieldKind === 'object') {
      return parseAutoCellInput(val, undefined);
    }
  }
  return val;
}

function stripGroupCols(
  row: TableRow,
  fieldKindMap: Map<string, string>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (k === '_group' || k === '_subgroup') continue;
    out[k] = coerceSqlCellToPayloadValue(v, fieldKindMap.get(k));
  }
  return out;
}

/**
 * Reconstructs the original nested/wrapped/array JSON payload after SQL mutations
 * (INSERT, UPDATE, DELETE, ALTER TABLE).
 */
export function applySqlTableToRawPayload(
  binding: SqlDatasetBinding,
  finalTable: SqlTableState,
): unknown {
  const { analysis, rawPayload } = binding;
  const fieldKindMap = new Map<string, string>();
  for (const f of analysis.fields) {
    fieldKindMap.set(f.name, f.kind);
  }

  if (analysis.shape.kind === 'primitive-array') {
    return finalTable.rows.map((r) => r.value ?? null);
  }

  if (analysis.shape.kind === 'array') {
    return finalTable.rows.map((r) => stripGroupCols(r, fieldKindMap));
  }

  if (analysis.shape.kind === 'object') {
    if (finalTable.rows.length === 0) return {};
    if (finalTable.rows.length === 1) return stripGroupCols(finalTable.rows[0], fieldKindMap);
    return finalTable.rows.map((r) => stripGroupCols(r, fieldKindMap));
  }

  if (analysis.shape.kind === 'wrapped') {
    const root = isPlainObject(rawPayload) ? { ...rawPayload } : {};
    root[analysis.shape.key] = finalTable.rows.map((r) => stripGroupCols(r, fieldKindMap));
    return root;
  }

  if (analysis.shape.kind === 'grouped-map') {
    const root: Record<string, unknown[]> = {};
    const defaultGroup = analysis.rowLocations[0]?.pathKeys[0] || 'default';
    for (const row of finalTable.rows) {
      const g =
        typeof row._group === 'string' && row._group.trim()
          ? row._group.trim()
          : defaultGroup;
      if (!root[g]) root[g] = [];
      root[g].push(stripGroupCols(row, fieldKindMap));
    }
    return root;
  }

  if (analysis.shape.kind === 'nested-map') {
    const root: Record<string, unknown> = {};
    const defaultGroup = analysis.rowLocations[0]?.pathKeys[0] || 'default';
    const defaultSub = analysis.rowLocations[0]?.pathKeys[1] || 'general';
    for (const row of finalTable.rows) {
      const g =
        typeof row._group === 'string' && row._group.trim()
          ? row._group.trim()
          : defaultGroup;
      const sg = typeof row._subgroup === 'string' && row._subgroup.trim() ? row._subgroup.trim() : '';
      const cleanRow = stripGroupCols(row, fieldKindMap);
      if (sg) {
        const subObj = isPlainObject(root[g]) ? (root[g] as Record<string, unknown[]>) : {};
        if (!subObj[sg]) subObj[sg] = [];
        subObj[sg].push(cleanRow);
        root[g] = subObj;
      } else {
        // Check if this group already has a nested object or should use defaultSub
        if (isPlainObject(root[g])) {
          const subObj = root[g] as Record<string, unknown[]>;
          if (!subObj[defaultSub]) subObj[defaultSub] = [];
          subObj[defaultSub].push(cleanRow);
        } else {
          if (!Array.isArray(root[g])) root[g] = [];
          (root[g] as unknown[]).push(cleanRow);
        }
      }
    }
    return root;
  }

  return finalTable.rows.map((r) => stripGroupCols(r, fieldKindMap));
}
