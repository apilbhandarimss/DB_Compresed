import type { CellValue, TableRow } from './csvCodec.ts';

export interface SqlTableState {
  name: string; // Display/short name or path
  path: string; // Repo path e.g. tables/users.json
  format: 'json' | 'csv';
  columns: string[];
  rows: TableRow[];
}

export interface SqlExecutionResult {
  kind: 'select' | 'mutation' | 'meta';
  statement: string;
  columns: string[];
  rows: TableRow[];
  affectedRows: number;
  message: string;
  mutatedPaths: string[];
  createdTables: SqlTableState[];
  droppedPaths: string[];
}

interface Token {
  type: 'keyword' | 'ident' | 'string' | 'number' | 'op' | 'punct';
  value: string;
}

const SQL_KEYWORDS = new Set([
  'SELECT',
  'DISTINCT',
  'FROM',
  'WHERE',
  'AND',
  'OR',
  'NOT',
  'IN',
  'IS',
  'NULL',
  'LIKE',
  'ILIKE',
  'ORDER',
  'BY',
  'ASC',
  'DESC',
  'GROUP',
  'LIMIT',
  'OFFSET',
  'AS',
  'INSERT',
  'INTO',
  'VALUES',
  'UPDATE',
  'SET',
  'DELETE',
  'CREATE',
  'TABLE',
  'IF',
  'EXISTS',
  'DROP',
  'ALTER',
  'ADD',
  'COLUMN',
  'SHOW',
  'TABLES',
  'DESCRIBE',
  'DESC',
  'TRUE',
  'FALSE',
]);

function tokenizeSql(sql: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;

  while (i < sql.length) {
    const ch = sql[i];

    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }

    // Line comments --
    if (ch === '-' && sql[i + 1] === '-') {
      while (i < sql.length && sql[i] !== '\n') i += 1;
      continue;
    }

    // Block comments /* ... */
    if (ch === '/' && sql[i + 1] === '*') {
      i += 2;
      while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }

    // Single-quoted string literal
    if (ch === "'") {
      let str = '';
      i += 1;
      while (i < sql.length) {
        if (sql[i] === "'" && sql[i + 1] === "'") {
          str += "'";
          i += 2;
          continue;
        }
        if (sql[i] === "'") {
          i += 1;
          break;
        }
        str += sql[i];
        i += 1;
      }
      tokens.push({ type: 'string', value: str });
      continue;
    }

    // Quoted identifier "..." or `...`
    if (ch === '"' || ch === '`') {
      const quote = ch;
      let ident = '';
      i += 1;
      while (i < sql.length && sql[i] !== quote) {
        ident += sql[i];
        i += 1;
      }
      i += 1;
      tokens.push({ type: 'ident', value: ident });
      continue;
    }

    // Two-char operators
    const two = sql.slice(i, i + 2);
    if (two === '<=' || two === '>=' || two === '!=' || two === '<>') {
      tokens.push({ type: 'op', value: two });
      i += 2;
      continue;
    }

    // Single-char operators & punctuation
    if ('=<>+-*/'.includes(ch)) {
      tokens.push({ type: 'op', value: ch });
      i += 1;
      continue;
    }

    if ('(),;.*'.includes(ch)) {
      tokens.push({ type: ch === '*' ? 'op' : 'punct', value: ch });
      i += 1;
      continue;
    }

    // Numbers
    if (/[0-9]/.test(ch) || (ch === '-' && /[0-9]/.test(sql[i + 1] || ''))) {
      let num = ch;
      i += 1;
      while (i < sql.length && /[0-9.]/.test(sql[i])) {
        num += sql[i];
        i += 1;
      }
      tokens.push({ type: 'number', value: num });
      continue;
    }

    // Unquoted identifiers & keywords (allow slash/dot inside path-like table names when quoted, or alphanumeric/_)
    if (/[a-zA-Z_]/.test(ch)) {
      let word = ch;
      i += 1;
      while (i < sql.length && /[a-zA-Z0-9_.]/.test(sql[i])) {
        word += sql[i];
        i += 1;
      }
      const upper = word.toUpperCase();
      if (SQL_KEYWORDS.has(upper)) {
        tokens.push({ type: 'keyword', value: upper });
      } else {
        tokens.push({ type: 'ident', value: word });
      }
      continue;
    }

    throw new Error(`Unexpected character "${ch}" in SQL.`);
  }

  return tokens;
}

export function splitSqlStatements(sql: string): string[] {
  const stmts: string[] = [];
  let current = '';
  let inSingle = false;
  let inDouble = false;
  let inBacktick = false;

  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    if (ch === "'" && !inDouble && !inBacktick) {
      inSingle = !inSingle;
      current += ch;
      continue;
    }
    if (ch === '"' && !inSingle && !inBacktick) {
      inDouble = !inDouble;
      current += ch;
      continue;
    }
    if (ch === '`' && !inSingle && !inDouble) {
      inBacktick = !inBacktick;
      current += ch;
      continue;
    }
    if (ch === ';' && !inSingle && !inDouble && !inBacktick) {
      if (current.trim()) stmts.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim()) stmts.push(current.trim());
  return stmts;
}

class Parser {
  private pos = 0;
  constructor(private tokens: Token[]) {}

  peek(offset = 0): Token | undefined {
    return this.tokens[this.pos + offset];
  }

  next(): Token {
    const tok = this.tokens[this.pos];
    if (!tok) throw new Error('Unexpected end of SQL statement.');
    this.pos += 1;
    return tok;
  }

  matchKeyword(kw: string): boolean {
    const t = this.peek();
    if (t && t.type === 'keyword' && t.value === kw) {
      this.pos += 1;
      return true;
    }
    return false;
  }

  matchValue(val: string): boolean {
    const t = this.peek();
    if (t && t.value === val) {
      this.pos += 1;
      return true;
    }
    return false;
  }

  expectKeyword(kw: string): void {
    if (!this.matchKeyword(kw)) {
      const found = this.peek()?.value ?? 'EOF';
      throw new Error(`Expected SQL keyword ${kw}, found "${found}".`);
    }
  }

  expectIdent(): string {
    const t = this.next();
    if (t.type !== 'ident' && t.type !== 'keyword') {
      throw new Error(`Expected identifier, found "${t.value}".`);
    }
    return t.value;
  }

  parseLiteral(): CellValue {
    const t = this.next();
    if (t.type === 'string') return t.value;
    if (t.type === 'number') return Number(t.value);
    if (t.type === 'keyword') {
      if (t.value === 'NULL') return null;
      if (t.value === 'TRUE') return true;
      if (t.value === 'FALSE') return false;
    }
    throw new Error(`Expected literal value, found "${t.value}".`);
  }

  parsePredicate(): (row: TableRow) => boolean {
    return this.parseOr();
  }

  private parseOr(): (row: TableRow) => boolean {
    let left = this.parseAnd();
    while (this.matchKeyword('OR')) {
      const right = this.parseAnd();
      const prev = left;
      left = (row) => prev(row) || right(row);
    }
    return left;
  }

  private parseAnd(): (row: TableRow) => boolean {
    let left = this.parseNot();
    while (this.matchKeyword('AND')) {
      const right = this.parseNot();
      const prev = left;
      left = (row) => prev(row) && right(row);
    }
    return left;
  }

  private parseNot(): (row: TableRow) => boolean {
    if (this.matchKeyword('NOT')) {
      const inner = this.parseNot();
      return (row) => !inner(row);
    }
    return this.parsePrimaryPredicate();
  }

  private parsePrimaryPredicate(): (row: TableRow) => boolean {
    if (this.matchValue('(')) {
      const inner = this.parseOr();
      if (!this.matchValue(')')) throw new Error('Expected closing ")" in WHERE clause.');
      return inner;
    }

    const col = this.expectIdent();

    if (this.matchKeyword('IS')) {
      const negate = this.matchKeyword('NOT');
      this.expectKeyword('NULL');
      return (row) => {
        const val = row[col];
        const isNull = val === null || val === undefined || val === '';
        return negate ? !isNull : isNull;
      };
    }

    if (this.matchKeyword('NOT')) {
      if (this.matchKeyword('IN')) {
        const vals = this.parseInList();
        return (row) => !vals.some((v) => compareValues(row[col], v) === 0);
      }
      if (this.matchKeyword('LIKE') || this.matchKeyword('ILIKE')) {
        const pattern = String(this.parseLiteral() ?? '');
        const regex = likeToRegex(pattern);
        return (row) => !regex.test(String(row[col] ?? ''));
      }
      throw new Error('Expected IN or LIKE after NOT.');
    }

    if (this.matchKeyword('IN')) {
      const vals = this.parseInList();
      return (row) => vals.some((v) => compareValues(row[col], v) === 0);
    }

    if (this.matchKeyword('LIKE') || this.matchKeyword('ILIKE')) {
      const pattern = String(this.parseLiteral() ?? '');
      const regex = likeToRegex(pattern);
      return (row) => regex.test(String(row[col] ?? ''));
    }

    const opTok = this.next();
    if (opTok.type !== 'op' || !['=', '!=', '<>', '<', '<=', '>', '>='].includes(opTok.value)) {
      throw new Error(`Unsupported comparison operator "${opTok.value}".`);
    }
    const literal = this.parseLiteral();

    return (row) => {
      const cell = row[col];
      if (cell === null || cell === undefined) return false;
      const cmp = compareValues(cell, literal);
      switch (opTok.value) {
        case '=':
          return cmp === 0;
        case '!=':
        case '<>':
          return cmp !== 0;
        case '<':
          return cmp < 0;
        case '<=':
          return cmp <= 0;
        case '>':
          return cmp > 0;
        case '>=':
          return cmp >= 0;
        default:
          return false;
      }
    };
  }

  private parseInList(): CellValue[] {
    if (!this.matchValue('(')) throw new Error('Expected "(" after IN.');
    const vals: CellValue[] = [];
    while (true) {
      vals.push(this.parseLiteral());
      if (this.matchValue(',')) continue;
      if (this.matchValue(')')) break;
      throw new Error('Expected "," or ")" in IN list.');
    }
    return vals;
  }

  atEnd(): boolean {
    return this.pos >= this.tokens.length;
  }
}

function likeToRegex(pattern: string): RegExp {
  const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regexStr = '^' + escaped.replace(/%/g, '.*').replace(/_/g, '.') + '$';
  return new RegExp(regexStr, 'i');
}

function compareValues(a: CellValue | undefined, b: CellValue | undefined): number {
  if (a === b) return 0;
  if (a === null || a === undefined) return -1;
  if (b === null || b === undefined) return 1;

  if (typeof a === 'number' && typeof b === 'number') {
    return a - b;
  }
  const numA = typeof a === 'number' ? a : typeof a === 'string' && /^-?\d+(\.\d+)?$/.test(a.trim()) ? Number(a) : NaN;
  const numB = typeof b === 'number' ? b : typeof b === 'string' && /^-?\d+(\.\d+)?$/.test(b.trim()) ? Number(b) : NaN;
  if (!Number.isNaN(numA) && !Number.isNaN(numB)) {
    return numA - numB;
  }

  return String(a).localeCompare(String(b));
}

function resolveTable(tables: Map<string, SqlTableState>, refName: string): SqlTableState {
  // 1. Exact path match
  const exact = tables.get(refName);
  if (exact) return exact;

  // 2. Match by normalized filename or table short name (e.g. "users" -> "tables/users.json")
  const lower = refName.toLowerCase();
  const matches: SqlTableState[] = [];
  for (const t of tables.values()) {
    const pathLower = t.path.toLowerCase();
    const baseName = pathLower.split('/').pop() || pathLower;
    const stem = baseName.replace(/\.(json|csv)$/i, '');
    if (pathLower === lower || baseName === lower || stem === lower || t.name.toLowerCase() === lower) {
      matches.push(t);
    }
  }
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) {
    throw new Error(
      `Ambiguous table name "${refName}" (matches ${matches.map((m) => m.path).join(', ')}). Quote the full path.`,
    );
  }
  throw new Error(`Table "${refName}" not found. Run SHOW TABLES; to list available tables.`);
}

interface SelectProjection {
  type: 'star' | 'col' | 'agg';
  col?: string;
  aggFn?: 'COUNT' | 'SUM' | 'AVG' | 'MIN' | 'MAX';
  alias: string;
}

function computeAggregate(
  fn: 'COUNT' | 'SUM' | 'AVG' | 'MIN' | 'MAX',
  col: string,
  groupRows: TableRow[],
): CellValue {
  if (fn === 'COUNT') {
    if (col === '*') return groupRows.length;
    return groupRows.filter((r) => r[col] !== null && r[col] !== undefined && r[col] !== '').length;
  }
  const vals = groupRows
    .map((r) => r[col])
    .filter((v) => v !== null && v !== undefined && v !== '');
  if (vals.length === 0) return null;

  if (fn === 'SUM' || fn === 'AVG') {
    const nums = vals.map((v) => Number(v)).filter((n) => Number.isFinite(n));
    if (nums.length === 0) return null;
    const sum = nums.reduce((acc, n) => acc + n, 0);
    return fn === 'SUM' ? Number(sum.toFixed(6)) : Number((sum / nums.length).toFixed(6));
  }

  let best = vals[0];
  for (let i = 1; i < vals.length; i += 1) {
    const cmp = compareValues(vals[i], best);
    if ((fn === 'MIN' && cmp < 0) || (fn === 'MAX' && cmp > 0)) {
      best = vals[i];
    }
  }
  return best;
}

export function executeSqlBatch(
  sqlText: string,
  initialTables: SqlTableState[],
): {
  results: SqlExecutionResult[];
  finalTables: Map<string, SqlTableState>;
} {
  const statements = splitSqlStatements(sqlText);
  if (statements.length === 0) {
    throw new Error('Enter a SQL statement to execute.');
  }

  const tables = new Map<string, SqlTableState>();
  for (const t of initialTables) {
    tables.set(t.path, {
      ...t,
      columns: [...t.columns],
      rows: t.rows.map((r) => ({ ...r })),
    });
  }

  const results: SqlExecutionResult[] = [];

  for (const stmt of statements) {
    const tokens = tokenizeSql(stmt);
    if (tokens.length === 0) continue;
    const parser = new Parser(tokens);
    const first = parser.next();

    if (first.type !== 'keyword') {
      throw new Error(`Unsupported SQL command starting with "${first.value}".`);
    }

    if (first.value === 'SHOW') {
      parser.expectKeyword('TABLES');
      const rows: TableRow[] = [...tables.values()].map((t) => ({
        table_name: t.name,
        repo_path: t.path,
        format: t.format.toUpperCase(),
        rows: t.rows.length,
        columns: t.columns.join(', '),
      }));
      results.push({
        kind: 'meta',
        statement: stmt,
        columns: ['table_name', 'repo_path', 'format', 'rows', 'columns'],
        rows,
        affectedRows: rows.length,
        message: `${rows.length} table(s) available in repository.`,
        mutatedPaths: [],
        createdTables: [],
        droppedPaths: [],
      });
      continue;
    }

    if (first.value === 'DESCRIBE' || first.value === 'DESC') {
      const tableRef = parser.expectIdent();
      const tbl = resolveTable(tables, tableRef);
      const rows: TableRow[] = tbl.columns.map((col, idx) => {
        const sample = tbl.rows.find((r) => r[col] !== null && r[col] !== undefined && r[col] !== '')?.[col];
        return {
          ordinal: idx + 1,
          column_name: col,
          inferred_type: sample === undefined || sample === null ? 'text' : typeof sample,
          sample_value: typeof sample === 'object' ? JSON.stringify(sample) : (sample ?? null),
        };
      });
      results.push({
        kind: 'meta',
        statement: stmt,
        columns: ['ordinal', 'column_name', 'inferred_type', 'sample_value'],
        rows,
        affectedRows: rows.length,
        message: `Schema for ${tbl.path} (${tbl.rows.length} rows).`,
        mutatedPaths: [],
        createdTables: [],
        droppedPaths: [],
      });
      continue;
    }

    if (first.value === 'SELECT') {
      const distinct = parser.matchKeyword('DISTINCT');
      const projections: SelectProjection[] = [];

      while (true) {
        const tok = parser.peek();
        if (!tok) throw new Error('Unexpected end in SELECT list.');

        if (tok.value === '*') {
          parser.next();
          projections.push({ type: 'star', alias: '*' });
        } else {
          const ident = parser.expectIdent();
          const upper = ident.toUpperCase();
          if (
            ['COUNT', 'SUM', 'AVG', 'MIN', 'MAX'].includes(upper) &&
            parser.matchValue('(')
          ) {
            const argTok = parser.next();
            const argCol = argTok.value;
            if (!parser.matchValue(')')) {
              throw new Error(`Expected ")" after ${upper}(${argCol}).`);
            }
            let alias = `${upper.toLowerCase()}_${argCol === '*' ? 'all' : argCol}`;
            if (parser.matchKeyword('AS')) {
              alias = parser.expectIdent();
            }
            projections.push({
              type: 'agg',
              aggFn: upper as SelectProjection['aggFn'],
              col: argCol,
              alias,
            });
          } else {
            let alias = ident;
            if (parser.matchKeyword('AS')) {
              alias = parser.expectIdent();
            }
            projections.push({ type: 'col', col: ident, alias });
          }
        }

        if (parser.matchValue(',')) continue;
        break;
      }

      parser.expectKeyword('FROM');
      const tableRef = parser.expectIdent();
      const tbl = resolveTable(tables, tableRef);

      let workingRows = tbl.rows;
      if (parser.matchKeyword('WHERE')) {
        const predicate = parser.parsePredicate();
        workingRows = workingRows.filter(predicate);
      }

      const groupByCols: string[] = [];
      if (parser.matchKeyword('GROUP')) {
        parser.expectKeyword('BY');
        while (true) {
          groupByCols.push(parser.expectIdent());
          if (!parser.matchValue(',')) break;
        }
      }

      const hasAgg = projections.some((p) => p.type === 'agg');
      let projectedRows: TableRow[] = [];
      let outputColumns: string[] = [];

      if (hasAgg || groupByCols.length > 0) {
        const groups = new Map<string, TableRow[]>();
        if (groupByCols.length === 0) {
          groups.set('__all__', workingRows);
        } else {
          for (const r of workingRows) {
            const key = JSON.stringify(groupByCols.map((c) => r[c] ?? null));
            const list = groups.get(key) || [];
            list.push(r);
            groups.set(key, list);
          }
        }

        for (const groupRows of groups.values()) {
          const out: TableRow = {};
          for (const proj of projections) {
            if (proj.type === 'agg' && proj.aggFn && proj.col) {
              out[proj.alias] = computeAggregate(proj.aggFn, proj.col, groupRows);
            } else if (proj.type === 'col' && proj.col) {
              out[proj.alias] = groupRows[0]?.[proj.col] ?? null;
            }
          }
          projectedRows.push(out);
        }
        outputColumns = projections.map((p) => p.alias);
      } else {
        const expandedCols: string[] = [];
        for (const p of projections) {
          if (p.type === 'star') {
            for (const c of tbl.columns) {
              if (!expandedCols.includes(c)) expandedCols.push(c);
            }
          } else {
            expandedCols.push(p.alias);
          }
        }
        outputColumns = expandedCols;

        projectedRows = workingRows.map((row) => {
          const out: TableRow = {};
          for (const p of projections) {
            if (p.type === 'star') {
              for (const c of tbl.columns) {
                out[c] = row[c] ?? null;
              }
            } else if (p.col) {
              out[p.alias] = row[p.col] ?? null;
            }
          }
          return out;
        });
      }

      if (distinct) {
        const seen = new Set<string>();
        projectedRows = projectedRows.filter((row) => {
          const sig = JSON.stringify(row);
          if (seen.has(sig)) return false;
          seen.add(sig);
          return true;
        });
      }

      if (parser.matchKeyword('ORDER')) {
        parser.expectKeyword('BY');
        const orderClauses: Array<{ col: string; desc: boolean }> = [];
        while (true) {
          const col = parser.expectIdent();
          let desc = false;
          if (parser.matchKeyword('DESC')) desc = true;
          else parser.matchKeyword('ASC');
          orderClauses.push({ col, desc });
          if (!parser.matchValue(',')) break;
        }
        projectedRows.sort((a, b) => {
          for (const cl of orderClauses) {
            const cmp = compareValues(a[cl.col], b[cl.col]);
            if (cmp !== 0) return cl.desc ? -cmp : cmp;
          }
          return 0;
        });
      }

      let offset = 0;
      let limit = Infinity;
      if (parser.matchKeyword('LIMIT')) {
        const lim = Number(parser.parseLiteral());
        if (!Number.isFinite(lim) || lim < 0) throw new Error('Invalid LIMIT value.');
        limit = Math.floor(lim);
      }
      if (parser.matchKeyword('OFFSET')) {
        const off = Number(parser.parseLiteral());
        if (!Number.isFinite(off) || off < 0) throw new Error('Invalid OFFSET value.');
        offset = Math.floor(off);
      }
      if (!parser.atEnd()) {
        throw new Error(`Unexpected token "${parser.peek()?.value}" in SELECT.`);
      }

      const finalRows = projectedRows.slice(offset, limit === Infinity ? undefined : offset + limit);
      results.push({
        kind: 'select',
        statement: stmt,
        columns: outputColumns,
        rows: finalRows,
        affectedRows: finalRows.length,
        message: `Returned ${finalRows.length} row(s) from ${tbl.path}.`,
        mutatedPaths: [],
        createdTables: [],
        droppedPaths: [],
      });
      continue;
    }

    if (first.value === 'INSERT') {
      parser.expectKeyword('INTO');
      const tableRef = parser.expectIdent();
      const tbl = resolveTable(tables, tableRef);

      let targetCols = [...tbl.columns];
      if (parser.matchValue('(')) {
        targetCols = [];
        while (true) {
          targetCols.push(parser.expectIdent());
          if (parser.matchValue(',')) continue;
          if (parser.matchValue(')')) break;
          throw new Error('Expected "," or ")" in INSERT column list.');
        }
      }

      parser.expectKeyword('VALUES');
      const insertedRows: TableRow[] = [];

      while (true) {
        if (!parser.matchValue('(')) throw new Error('Expected "(" for VALUES tuple.');
        const vals: CellValue[] = [];
        while (true) {
          vals.push(parser.parseLiteral());
          if (parser.matchValue(',')) continue;
          if (parser.matchValue(')')) break;
          throw new Error('Expected "," or ")" in VALUES tuple.');
        }
        if (vals.length !== targetCols.length) {
          throw new Error(
            `Column count (${targetCols.length}) does not match value count (${vals.length}).`,
          );
        }
        const row: TableRow = {};
        for (const c of tbl.columns) row[c] = null;
        targetCols.forEach((col, idx) => {
          row[col] = vals[idx];
          if (!tbl.columns.includes(col)) tbl.columns.push(col);
        });
        tbl.rows.push(row);
        insertedRows.push(row);

        if (!parser.matchValue(',')) break;
      }

      results.push({
        kind: 'mutation',
        statement: stmt,
        columns: tbl.columns,
        rows: insertedRows,
        affectedRows: insertedRows.length,
        message: `Inserted ${insertedRows.length} row(s) into ${tbl.path}. Staged for Git commit.`,
        mutatedPaths: [tbl.path],
        createdTables: [],
        droppedPaths: [],
      });
      continue;
    }

    if (first.value === 'UPDATE') {
      const tableRef = parser.expectIdent();
      const tbl = resolveTable(tables, tableRef);
      parser.expectKeyword('SET');

      const assignments: Array<{ col: string; val: CellValue }> = [];
      while (true) {
        const col = parser.expectIdent();
        if (!parser.matchValue('=')) throw new Error('Expected "=" in UPDATE SET.');
        const val = parser.parseLiteral();
        assignments.push({ col, val });
        if (!parser.matchValue(',')) break;
      }

      let predicate: (row: TableRow) => boolean = () => true;
      if (parser.matchKeyword('WHERE')) {
        predicate = parser.parsePredicate();
      }

      let updatedCount = 0;
      for (const row of tbl.rows) {
        if (predicate(row)) {
          for (const a of assignments) {
            row[a.col] = a.val;
            if (!tbl.columns.includes(a.col)) tbl.columns.push(a.col);
          }
          updatedCount += 1;
        }
      }

      results.push({
        kind: 'mutation',
        statement: stmt,
        columns: [],
        rows: [],
        affectedRows: updatedCount,
        message: `Updated ${updatedCount} row(s) in ${tbl.path}. Staged for Git commit.`,
        mutatedPaths: updatedCount > 0 ? [tbl.path] : [],
        createdTables: [],
        droppedPaths: [],
      });
      continue;
    }

    if (first.value === 'DELETE') {
      parser.expectKeyword('FROM');
      const tableRef = parser.expectIdent();
      const tbl = resolveTable(tables, tableRef);

      let predicate: (row: TableRow) => boolean = () => true;
      if (parser.matchKeyword('WHERE')) {
        predicate = parser.parsePredicate();
      }

      const before = tbl.rows.length;
      tbl.rows = tbl.rows.filter((r) => !predicate(r));
      const deletedCount = before - tbl.rows.length;

      results.push({
        kind: 'mutation',
        statement: stmt,
        columns: [],
        rows: [],
        affectedRows: deletedCount,
        message: `Deleted ${deletedCount} row(s) from ${tbl.path}. Staged for Git commit.`,
        mutatedPaths: deletedCount > 0 ? [tbl.path] : [],
        createdTables: [],
        droppedPaths: [],
      });
      continue;
    }

    if (first.value === 'CREATE') {
      parser.expectKeyword('TABLE');
      let ifNotExists = false;
      if (parser.matchKeyword('IF')) {
        parser.expectKeyword('NOT');
        parser.expectKeyword('EXISTS');
        ifNotExists = true;
      }

      const rawName = parser.expectIdent();
      const isCsv = rawName.toLowerCase().endsWith('.csv');
      const format: 'json' | 'csv' = isCsv ? 'csv' : 'json';
      const normalizedPath = rawName.includes('/')
        ? rawName.endsWith('.json') || rawName.endsWith('.csv')
          ? rawName
          : `${rawName}.${format}`
        : `tables/${rawName.endsWith('.json') || rawName.endsWith('.csv') ? rawName : `${rawName}.${format}`}`;

      if (tables.has(normalizedPath)) {
        if (ifNotExists) {
          results.push({
            kind: 'mutation',
            statement: stmt,
            columns: [],
            rows: [],
            affectedRows: 0,
            message: `Table ${normalizedPath} already exists (skipped).`,
            mutatedPaths: [],
            createdTables: [],
            droppedPaths: [],
          });
          continue;
        }
        throw new Error(`Table "${normalizedPath}" already exists.`);
      }

      const columns: string[] = [];
      if (parser.matchValue('(')) {
        while (true) {
          const colName = parser.expectIdent();
          columns.push(colName);
          // Skip optional SQL column type tokens like TEXT, INT, INTEGER, BOOLEAN, VARCHAR(255)
          while (parser.peek() && parser.peek()!.value !== ',' && parser.peek()!.value !== ')') {
            parser.next();
          }
          if (parser.matchValue(',')) continue;
          if (parser.matchValue(')')) break;
          throw new Error('Expected "," or ")" in CREATE TABLE definition.');
        }
      }

      const newTable: SqlTableState = {
        name: normalizedPath.split('/').pop()?.replace(/\.(json|csv)$/i, '') || rawName,
        path: normalizedPath,
        format,
        columns,
        rows: [],
      };
      tables.set(normalizedPath, newTable);

      results.push({
        kind: 'mutation',
        statement: stmt,
        columns: [],
        rows: [],
        affectedRows: 0,
        message: `Created ${normalizedPath} (${format.toUpperCase()}). Staged for Git commit.`,
        mutatedPaths: [normalizedPath],
        createdTables: [newTable],
        droppedPaths: [],
      });
      continue;
    }

    if (first.value === 'DROP') {
      parser.expectKeyword('TABLE');
      let ifExists = false;
      if (parser.matchKeyword('IF')) {
        parser.expectKeyword('EXISTS');
        ifExists = true;
      }
      const tableRef = parser.expectIdent();
      let tbl: SqlTableState | null = null;
      try {
        tbl = resolveTable(tables, tableRef);
      } catch (err) {
        if (ifExists) {
          results.push({
            kind: 'mutation',
            statement: stmt,
            columns: [],
            rows: [],
            affectedRows: 0,
            message: `Table "${tableRef}" does not exist (skipped).`,
            mutatedPaths: [],
            createdTables: [],
            droppedPaths: [],
          });
          continue;
        }
        throw err;
      }
      tables.delete(tbl.path);
      results.push({
        kind: 'mutation',
        statement: stmt,
        columns: [],
        rows: [],
        affectedRows: 1,
        message: `Dropped ${tbl.path}. Staged deletion for Git commit.`,
        mutatedPaths: [],
        createdTables: [],
        droppedPaths: [tbl.path],
      });
      continue;
    }

    if (first.value === 'ALTER') {
      parser.expectKeyword('TABLE');
      const tableRef = parser.expectIdent();
      const tbl = resolveTable(tables, tableRef);
      parser.expectKeyword('ADD');
      parser.matchKeyword('COLUMN');
      const colName = parser.expectIdent();
      if (!tbl.columns.includes(colName)) {
        tbl.columns.push(colName);
        for (const r of tbl.rows) {
          r[colName] = null;
        }
      }
      results.push({
        kind: 'mutation',
        statement: stmt,
        columns: [],
        rows: [],
        affectedRows: tbl.rows.length,
        message: `Added column "${colName}" to ${tbl.path}. Staged for Git commit.`,
        mutatedPaths: [tbl.path],
        createdTables: [],
        droppedPaths: [],
      });
      continue;
    }

    throw new Error(`Unsupported SQL statement "${first.value}".`);
  }

  return { results, finalTables: tables };
}
