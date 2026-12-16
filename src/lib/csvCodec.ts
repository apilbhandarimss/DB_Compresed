export type CellValue = string | number | boolean | null | Record<string, unknown> | unknown[];
export type TableRow = Record<string, CellValue>;

function inferCsvScalar(raw: string, wasQuoted: boolean): CellValue {
  if (wasQuoted) return raw;
  const trimmed = raw.trim();
  if (trimmed === '') return '';
  if (trimmed === 'null' || trimmed === 'NULL') return null;
  if (trimmed === 'true' || trimmed === 'TRUE') return true;
  if (trimmed === 'false' || trimmed === 'FALSE') return false;
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
    const n = Number(trimmed);
    if (Number.isSafeInteger(n) || (Number.isFinite(n) && !trimmed.startsWith('0') || trimmed.startsWith('0.'))) {
      return n;
    }
  }
  return raw;
}

export function parseCsvRecords(csvText: string): Array<Array<{ value: string; quoted: boolean }>> {
  const rows: Array<Array<{ value: string; quoted: boolean }>> = [];
  let currentRow: Array<{ value: string; quoted: boolean }> = [];
  let currentField = '';
  let inQuotes = false;
  let fieldQuoted = false;
  let i = 0;

  const normalized = csvText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  while (i < normalized.length) {
    const ch = normalized[i];

    if (inQuotes) {
      if (ch === '"') {
        if (normalized[i + 1] === '"') {
          currentField += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        continue;
      }
      currentField += ch;
      i += 1;
      continue;
    }

    if (ch === '"' && currentField.length === 0) {
      inQuotes = true;
      fieldQuoted = true;
      i += 1;
      continue;
    }

    if (ch === ',') {
      currentRow.push({ value: currentField, quoted: fieldQuoted });
      currentField = '';
      fieldQuoted = false;
      i += 1;
      continue;
    }

    if (ch === '\n') {
      currentRow.push({ value: currentField, quoted: fieldQuoted });
      if (currentRow.some((cell) => cell.value !== '' || cell.quoted)) {
        rows.push(currentRow);
      }
      currentRow = [];
      currentField = '';
      fieldQuoted = false;
      i += 1;
      continue;
    }

    currentField += ch;
    i += 1;
  }

  if (currentField.length > 0 || fieldQuoted || currentRow.length > 0) {
    currentRow.push({ value: currentField, quoted: fieldQuoted });
    if (currentRow.some((cell) => cell.value !== '' || cell.quoted)) {
      rows.push(currentRow);
    }
  }

  return rows;
}

export function parseCsvTable(csvText: string): { columns: string[]; rows: TableRow[] } {
  const rawRows = parseCsvRecords(csvText);
  if (rawRows.length === 0) {
    return { columns: [], rows: [] };
  }

  const headers = rawRows[0].map((cell, idx) => {
    const h = cell.value.trim();
    return h || `col_${idx + 1}`;
  });

  // Deduplicate header names if any collide
  const seen = new Map<string, number>();
  const columns = headers.map((h) => {
    const count = seen.get(h) || 0;
    seen.set(h, count + 1);
    return count === 0 ? h : `${h}_${count + 1}`;
  });

  const rows: TableRow[] = [];
  for (let r = 1; r < rawRows.length; r += 1) {
    const record = rawRows[r];
    const rowObj: TableRow = {};
    for (let c = 0; c < columns.length; c += 1) {
      const cell = record[c];
      rowObj[columns[c]] = cell ? inferCsvScalar(cell.value, cell.quoted) : '';
    }
    rows.push(rowObj);
  }

  return { columns, rows };
}

function escapeCsvCell(val: CellValue): string {
  if (val === null || val === undefined) return '';
  const str = typeof val === 'object' ? JSON.stringify(val) : String(val);
  if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function serializeCsvTable(columns: string[], rows: TableRow[]): string {
  const effectiveCols = [...columns];
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (!effectiveCols.includes(key)) {
        effectiveCols.push(key);
      }
    }
  }
  if (effectiveCols.length === 0) return '';

  const lines: string[] = [effectiveCols.map((c) => escapeCsvCell(c)).join(',')];
  for (const row of rows) {
    lines.push(effectiveCols.map((col) => escapeCsvCell(row[col])).join(','));
  }
  return lines.join('\n') + '\n';
}
