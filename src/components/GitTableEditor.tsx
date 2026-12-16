import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  FileCode2,
  GitCommitHorizontal,
  LayoutGrid,
  Plus,
  Search,
  Table2,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  addColumnToRawPayload,
  appendRowToRawPayload,
  deleteRowFromRawPayload,
  extractNormalizedQuestionsFromPayload,
  inspectAutoDataset,
  updateRowInRawPayload,
  type AutoDatasetAnalysis,
} from '../lib/autoDatasetDetector.ts';
import { parseCsvTable, serializeCsvTable, type TableRow } from '../lib/csvCodec.ts';
import { serializeJsonTable } from '../lib/jsonTableCodec.ts';
import {
  rebuildRawPayload,
  type RawSchemaMode,
} from '../shared/bankNormalizer.ts';
import type { QuestionRecord } from '../shared/types.ts';
import type { QuestionSortField } from '../workers/bankDecryptWorker.ts';
import { AutoDataTableView } from './AutoDataTableView.tsx';
import { QuestionCard } from './QuestionCard.tsx';
import { QuestionEditorModal, type QuestionEditorFacets } from './QuestionEditorModal.tsx';
import { QuestionTableView } from './QuestionTableView.tsx';

export interface ActiveTableFile {
  path: string;
  format: 'json' | 'csv' | 'sql' | 'other';
  content: string;
  dirty: boolean;
}

interface GitTableEditorProps {
  file: ActiveTableFile | null;
  loadingFile: boolean;
  mode?: 'github' | 'sandbox';
  committing?: boolean;
  onUpdateContent: (path: string, newContent: string) => void;
  onDeleteFile: (path: string) => void;
  onImportAsNewTable: (filename: string, content: string) => void;
  onCommitNow?: (message: string) => Promise<void>;
  onOpenHistory?: () => void;
}

const QUESTION_PAGE_SIZE = 15;

export function GitTableEditor({
  file,
  loadingFile,
  mode = 'sandbox',
  committing = false,
  onUpdateContent,
  onDeleteFile,
  onImportAsNewTable,
  onCommitNow,
  onOpenHistory,
}: GitTableEditorProps) {
  const [viewMode, setViewMode] = useState<'grid' | 'questions' | 'raw'>('grid');
  const [qnDisplayMode, setQnDisplayMode] = useState<'table' | 'cards'>('table');
  const [qnSearch, setQnSearch] = useState('');
  const [qnSortBy, setQnSortBy] = useState<QuestionSortField>('default');
  const [qnSortDir, setQnSortDir] = useState<'asc' | 'desc'>('asc');
  const [qnPage, setQnPage] = useState(1);
  const [editingQuestion, setEditingQuestion] = useState<QuestionRecord | 'new' | null>(null);
  const [quickCommitMsg, setQuickCommitMsg] = useState('');

  const [rawDraft, setRawDraft] = useState('');
  const [rawError, setRawError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setRawDraft(file?.content || '');
    setRawError(null);
    setQnSearch('');
    setQnPage(1);
    setEditingQuestion(null);
    setQuickCommitMsg(file ? `db: update ${file.path}` : '');
    if (file && file.format !== 'json' && file.format !== 'csv') {
      setViewMode('raw');
    } else {
      setViewMode('grid');
    }
  }, [file?.path]);

  useEffect(() => {
    if (file && !rawError) {
      setRawDraft(file.content);
    }
  }, [file?.content, rawError]);

  const parsedDataset = useMemo<{
    parseError: string | null;
    rawPayload: unknown;
    analysis: AutoDatasetAnalysis | null;
    csvColumns: string[];
  }>(() => {
    if (!file || (file.format !== 'json' && file.format !== 'csv')) {
      return { parseError: null, rawPayload: null, analysis: null, csvColumns: [] };
    }

    if (file.format === 'csv') {
      try {
        const csvParsed = parseCsvTable(file.content);
        const analysis = inspectAutoDataset(csvParsed.rows);
        return {
          parseError: null,
          rawPayload: csvParsed.rows,
          analysis: {
            ...analysis,
            columns: csvParsed.columns.length > 0 ? csvParsed.columns : analysis.columns,
          },
          csvColumns: csvParsed.columns,
        };
      } catch (err) {
        return {
          parseError: err instanceof Error ? err.message : 'Unable to parse CSV.',
          rawPayload: null,
          analysis: null,
          csvColumns: [],
        };
      }
    }

    const trimmed = file.content.trim();
    if (!trimmed) {
      return {
        parseError: null,
        rawPayload: [],
        analysis: inspectAutoDataset([]),
        csvColumns: [],
      };
    }

    try {
      const parsed = JSON.parse(trimmed) as unknown;
      const analysis = inspectAutoDataset(parsed);
      return {
        parseError: null,
        rawPayload: parsed,
        analysis,
        csvColumns: [],
      };
    } catch (err) {
      return {
        parseError: err instanceof Error ? err.message : 'Unable to parse JSON.',
        rawPayload: null,
        analysis: null,
        csvColumns: [],
      };
    }
  }, [file?.format, file?.content]);

  const questionsState = useMemo<{
    questions: QuestionRecord[];
    schemaMode: RawSchemaMode;
    wasSingleObject: boolean;
  }>(() => {
    if (!parsedDataset.analysis?.questionDetection.detected || parsedDataset.rawPayload === null) {
      return { questions: [], schemaMode: { kind: 'array' }, wasSingleObject: false };
    }
    try {
      const qs = extractNormalizedQuestionsFromPayload(parsedDataset.rawPayload);
      return {
        questions: qs,
        schemaMode: parsedDataset.analysis.questionDetection.schemaMode,
        wasSingleObject: parsedDataset.analysis.shape.kind === 'object',
      };
    } catch {
      return { questions: [], schemaMode: { kind: 'array' }, wasSingleObject: false };
    }
  }, [parsedDataset]);

  const editorFacets = useMemo<QuestionEditorFacets>(() => {
    const exams = new Set<string>();
    const subjects = new Set<string>();
    const allChapters = new Set<string>();
    const chapterNos = new Set<string>();
    const chaptersBySubject: Record<string, Set<string>> = {};
    const pairMap = new Map<string, { chapterNo: string; chapter: string; subject: string }>();
    const difficulties = new Set<string>();
    const languages = new Set<string>();

    for (const q of questionsState.questions) {
      if (q.exam) exams.add(q.exam);
      const subj = String(q.subject || 'General');
      const chap = String(q.chapter || 'General');
      const chapNo = q.chapter_no !== undefined ? String(q.chapter_no).trim() : '';
      subjects.add(subj);
      allChapters.add(chap);
      if (chapNo) chapterNos.add(chapNo);
      if (!chaptersBySubject[subj]) chaptersBySubject[subj] = new Set();
      chaptersBySubject[subj].add(chap);
      const pairKey = `${subj}::${chapNo}::${chap}`;
      if (!pairMap.has(pairKey)) {
        pairMap.set(pairKey, { chapterNo: chapNo, chapter: chap, subject: subj });
      }
      if (q.difficulty && q.difficulty !== 'unspecified') difficulties.add(String(q.difficulty));
      if (q.language) languages.add(String(q.language));
    }

    const chaptersBySubjectArr: Record<string, string[]> = {};
    for (const [k, s] of Object.entries(chaptersBySubject)) {
      chaptersBySubjectArr[k] = Array.from(s).sort();
    }

    return {
      exams: Array.from(exams).sort(),
      subjects: Array.from(subjects).sort(),
      chaptersBySubject: chaptersBySubjectArr,
      allChapters: Array.from(allChapters).sort(),
      chapterNos: Array.from(chapterNos).sort((a, b) =>
        a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }),
      ),
      chapterPairs: Array.from(pairMap.values()),
      difficulties: Array.from(difficulties).sort(),
      languages: Array.from(languages).sort(),
    };
  }, [questionsState.questions]);

  const filteredQuestions = useMemo(() => {
    const qLower = qnSearch.trim().toLowerCase();
    const list = questionsState.questions.filter((item) => {
      if (!qLower) return true;
      if (String(item.id).toLowerCase().includes(qLower)) return true;
      if (item.question.toLowerCase().includes(qLower)) return true;
      if (item.chapter?.toLowerCase().includes(qLower)) return true;
      if (item.chapter_no?.toLowerCase().includes(qLower)) return true;
      if (item.subject?.toLowerCase().includes(qLower)) return true;
      return false;
    });
    if (qnSortBy !== 'default') {
      const dir = qnSortDir === 'desc' ? -1 : 1;
      list.sort((a, b) =>
        String(a[qnSortBy] ?? '').localeCompare(String(b[qnSortBy] ?? ''), undefined, {
          numeric: true,
          sensitivity: 'base',
        }) * dir,
      );
    }
    return list;
  }, [questionsState.questions, qnSearch, qnSortBy, qnSortDir]);

  if (loadingFile) {
    return (
      <div className="db-panel p-6">
        <div className="space-y-2.5">
          <div className="h-5 w-48 animate-pulse bg-[#C0C0C0]" />
          <div className="h-8 w-full animate-pulse bg-[#C6C2B8]" />
          <div className="h-8 w-full animate-pulse bg-[#C6C2B8]" />
          <div className="h-8 w-full animate-pulse bg-[#C6C2B8]" />
        </div>
      </div>
    );
  }

  if (!file) {
    return (
      <div className="db-panel overflow-hidden">
        <div className="db-titlebar-muted px-3 py-1.5 text-xs font-bold">
          Datasheet View — No Table Selected
        </div>
        <div className="p-8 text-center">
          <Table2 className="mx-auto h-8 w-8 text-[#404040]" aria-hidden="true" />
          <h2 className="mt-2.5 text-sm font-bold text-black">
            Select or Create a Table
          </h2>
          <p className="mx-auto mt-1 max-w-md text-xs text-[#222222]">
            Pick a JSON, CSV, or .enc database from the sidebar, create a new table, or import a
            local file to auto-detect fields and edit records.
          </p>
          <div className="mt-4 flex justify-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,.csv,.sql"
              className="hidden"
              onChange={(e: ChangeEvent<HTMLInputElement>) => {
                const picked = e.target.files?.[0];
                if (!picked) return;
                picked.text().then((txt) => {
                  onImportAsNewTable(`tables/${picked.name}`, txt);
                });
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="db-btn inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold whitespace-nowrap"
            >
              <Upload className="h-3.5 w-3.5" aria-hidden="true" />
              Import JSON / CSV
            </button>
          </div>
        </div>
      </div>
    );
  }

  const { parseError, rawPayload, analysis, csvColumns } = parsedDataset;
  const isStructured = (file.format === 'json' || file.format === 'csv') && !parseError && analysis !== null;

  function persistNextPayload(nextPayload: unknown, customCols?: string[]) {
    if (!file) return;
    if (file.format === 'csv') {
      const nextRows = Array.isArray(nextPayload) ? (nextPayload as TableRow[]) : [];
      const nextAnalysis = inspectAutoDataset(nextRows);
      const cols = customCols || (nextAnalysis.columns.length > 0 ? nextAnalysis.columns : csvColumns);
      onUpdateContent(file.path, serializeCsvTable(cols, nextRows));
    } else {
      onUpdateContent(file.path, `${JSON.stringify(nextPayload, null, 2)}\n`);
    }
  }

  function handleAutoCellUpdate(rowIndex: number, col: string, nextValue: unknown) {
    if (!analysis) return;
    const cur = analysis.rows[rowIndex];
    if (!cur) return;
    const nextPayload = updateRowInRawPayload(rawPayload, analysis, rowIndex, {
      ...cur,
      [col]: nextValue,
    });
    persistNextPayload(nextPayload);
  }

  function handleAutoAddRow() {
    if (!analysis) return;
    const blank: Record<string, unknown> = {};
    const effectiveCols = analysis.columns.length > 0 ? analysis.columns : ['id', 'name'];
    for (const c of effectiveCols) {
      if (c === 'id') {
        const maxId = analysis.rows.reduce((max, r) => {
          const n = Number(r.id);
          return Number.isFinite(n) && n > max ? n : max;
        }, 0);
        blank[c] = maxId + 1;
      } else {
        blank[c] = '';
      }
    }
    const nextPayload = appendRowToRawPayload(rawPayload, analysis, blank);
    persistNextPayload(nextPayload, effectiveCols);
  }

  function handleAutoAddColumn(colName: string) {
    if (!analysis) return;
    const nextCols = [...analysis.columns, colName];
    const nextPayload = addColumnToRawPayload(rawPayload, analysis, colName);
    persistNextPayload(nextPayload, nextCols);
  }

  function handleAutoDeleteRow(rowIndex: number) {
    if (!analysis) return;
    const nextPayload = deleteRowFromRawPayload(rawPayload, analysis, rowIndex);
    persistNextPayload(nextPayload);
  }

  function commitQuestionsChange(nextQuestions: QuestionRecord[]) {
    if (questionsState.wasSingleObject && nextQuestions.length === 1) {
      persistNextPayload(nextQuestions[0]);
      return;
    }
    const rebuilt = rebuildRawPayload(nextQuestions, questionsState.schemaMode);
    persistNextPayload(rebuilt);
  }

  async function handleSaveQuestion(nextQ: QuestionRecord) {
    const targetId = String(nextQ.id);
    const existingIdx = questionsState.questions.findIndex((q) => String(q.id) === targetId);
    const nextQuestions =
      existingIdx >= 0
        ? [
            ...questionsState.questions.slice(0, existingIdx),
            nextQ,
            ...questionsState.questions.slice(existingIdx + 1),
          ]
        : [nextQ, ...questionsState.questions];
    commitQuestionsChange(nextQuestions);
    if (existingIdx < 0) {
      setQnSearch('');
      setQnPage(1);
      if (file) {
        setQuickCommitMsg(`db: add question ${targetId} to ${file.path}`);
      }
    }
  }

  function handleDeleteQuestion(q: QuestionRecord) {
    const targetId = String(q.id);
    const nextQuestions = questionsState.questions.filter((item) => String(item.id) !== targetId);
    commitQuestionsChange(nextQuestions);
  }

  function handleApplyRaw() {
    if (!file) return;
    setRawError(null);
    if (file.format === 'json') {
      try {
        const parsed = JSON.parse(rawDraft);
        onUpdateContent(file.path, `${JSON.stringify(parsed, null, 2)}\n`);
      } catch (err) {
        setRawError(err instanceof Error ? err.message : 'Invalid JSON syntax.');
      }
      return;
    }
    onUpdateContent(file.path, rawDraft);
  }

  function handleDownloadExport(targetFmt: 'json' | 'csv') {
    if (!file || !analysis) return;
    let outText = file.content;
    if (targetFmt === 'csv' && file.format === 'json') {
      outText = serializeCsvTable(
        [...analysis.groupColumns, ...analysis.columns],
        analysis.rows as TableRow[],
      );
    } else if (targetFmt === 'json' && file.format === 'csv') {
      outText = serializeJsonTable(analysis.rows as TableRow[], { mode: 'array' });
    }
    const base = file.path.split('/').pop()?.replace(/\.(json|csv|sql)$/i, '') || 'table';
    const blob = new Blob([outText], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${base}.${targetFmt}`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const totalQnPages = Math.max(1, Math.ceil(filteredQuestions.length / QUESTION_PAGE_SIZE));
  const safeQnPage = Math.min(qnPage, totalQnPages);
  const qnPageItems = filteredQuestions.slice(
    (safeQnPage - 1) * QUESTION_PAGE_SIZE,
    safeQnPage * QUESTION_PAGE_SIZE,
  );

  return (
    <div className="space-y-4">
      {/* Table Header & Controls */}
      <div className="db-panel overflow-hidden">
        <div className="db-titlebar-muted flex flex-wrap items-center justify-between gap-2 px-3 py-1.5">
          <div className="flex min-w-0 items-center gap-2">
            <Table2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <h1 className="truncate font-mono text-xs font-bold">{file.path}</h1>
            <span className="border border-white/40 bg-black/20 px-1.5 py-0.5 font-mono text-[10px] uppercase">
              {file.format}
            </span>
            {file.dirty && (
              <span className="border border-[#000080] bg-white px-1.5 py-0.5 font-mono text-[10px] font-bold text-[#000080]">
                MODIFIED
              </span>
            )}
          </div>
          <span className="font-mono text-[11px] tabular-nums">
            {analysis ? `${analysis.totalRows.toLocaleString()} rows · ${analysis.columns.length} fields` : ''}
          </span>
        </div>

        <div className="p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {isStructured && (
                <>
                  <button
                    type="button"
                    onClick={() => setViewMode('grid')}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold whitespace-nowrap ${
                      viewMode === 'grid' ? 'db-btn-primary' : 'db-btn'
                    }`}
                  >
                    <Table2 className="h-3.5 w-3.5" aria-hidden="true" />
                    Auto Data Table
                  </button>
                  {analysis.questionDetection.detected && (
                    <button
                      type="button"
                      onClick={() => setViewMode('questions')}
                      className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold whitespace-nowrap ${
                        viewMode === 'questions' ? 'db-btn-primary' : 'db-btn'
                      }`}
                    >
                      <LayoutGrid className="h-3.5 w-3.5" aria-hidden="true" />
                      Loaded Questions ({questionsState.questions.length})
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setRawDraft(file.content);
                      setViewMode('raw');
                    }}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold whitespace-nowrap ${
                      viewMode === 'raw' ? 'db-btn-primary' : 'db-btn'
                    }`}
                  >
                    <FileCode2 className="h-3.5 w-3.5" aria-hidden="true" />
                    Raw {file.format.toUpperCase()}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDownloadExport('csv')}
                    className="db-btn inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium whitespace-nowrap"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    CSV
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDownloadExport('json')}
                    className="db-btn inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium whitespace-nowrap"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    JSON
                  </button>
                </>
              )}
            </div>

            <button
              type="button"
              onClick={() => onDeleteFile(file.path)}
              className="db-btn inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-[#800000] whitespace-nowrap"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              Delete File
            </button>
          </div>

          {file.dirty && (
            <div className="db-sunken mt-2.5 flex flex-wrap items-center justify-between gap-2 border-[#000080] bg-white px-3 py-2 text-xs">
              <div className="flex items-center gap-2 font-bold text-[#000080]">
                <GitCommitHorizontal className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>CHANGED: {file.path} is staged and ready to commit.</span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {onCommitNow && (
                  <>
                    <input
                      type="text"
                      value={quickCommitMsg}
                      onChange={(e) => setQuickCommitMsg(e.target.value)}
                      placeholder={`db: update ${file.path}`}
                      aria-label="Commit message"
                      className="db-input w-56 px-2 py-1 text-xs"
                    />
                    <button
                      type="button"
                      disabled={committing}
                      onClick={() =>
                        void onCommitNow(quickCommitMsg.trim() || `db: update ${file.path}`)
                      }
                      className="db-btn-primary inline-flex items-center gap-1 px-3 py-1 text-xs font-bold whitespace-nowrap"
                    >
                      <GitCommitHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                      {committing
                        ? 'Committing...'
                        : mode === 'github'
                          ? 'Commit & Push to GitHub'
                          : 'Commit to Sandbox'}
                    </button>
                  </>
                )}
                {onOpenHistory && (
                  <button
                    type="button"
                    onClick={onOpenHistory}
                    className="db-btn px-2.5 py-1 text-xs font-semibold whitespace-nowrap"
                  >
                    Review Staged
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {parseError && (
        <div role="alert" className="db-sunken border-[#800000] bg-white px-3 py-2 text-xs text-[#800000]">
          Parse error: {parseError}. Edit the raw file below to fix syntax.
        </div>
      )}

      {/* Auto-Detected Data Grid View */}
      {isStructured && viewMode === 'grid' && analysis ? (
        <AutoDataTableView
          analysis={analysis}
          onUpdateCell={handleAutoCellUpdate}
          onAddRow={handleAutoAddRow}
          onAddColumn={handleAutoAddColumn}
          onDeleteRow={handleAutoDeleteRow}
          onLoadQuestions={
            analysis.questionDetection.detected
              ? () => {
                  setViewMode('questions');
                  setQnPage(1);
                }
              : undefined
          }
        />
      ) : isStructured && viewMode === 'questions' && analysis?.questionDetection.detected ? (
        /* Loaded Questions View (only shown when question format is detected) */
        <div className="space-y-3">
          <div className="db-panel p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-[200px]">
                <Search
                  className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#404040]"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  value={qnSearch}
                  onChange={(e) => {
                    setQnSearch(e.target.value);
                    setQnPage(1);
                  }}
                  placeholder="Search questions..."
                  className="db-input w-full py-1 pl-8 pr-2.5 text-xs"
                />
              </div>

              <button
                type="button"
                onClick={() => setQnDisplayMode('table')}
                className={`inline-flex items-center gap-1 px-2.5 py-1 font-semibold ${
                  qnDisplayMode === 'table' ? 'db-btn-primary' : 'db-btn'
                }`}
              >
                <Table2 className="h-3.5 w-3.5" aria-hidden="true" />
                Question Table
              </button>
              <button
                type="button"
                onClick={() => setQnDisplayMode('cards')}
                className={`inline-flex items-center gap-1 px-2.5 py-1 font-semibold ${
                  qnDisplayMode === 'cards' ? 'db-btn-primary' : 'db-btn'
                }`}
              >
                <LayoutGrid className="h-3.5 w-3.5" aria-hidden="true" />
                Cards
              </button>
            </div>

            <button
              type="button"
              onClick={() => setEditingQuestion('new')}
              className="db-btn-primary inline-flex items-center gap-1 px-3 py-1 font-bold"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              Add Question
            </button>
          </div>

          {qnPageItems.length === 0 ? (
            <div className="db-panel p-8 text-center text-xs text-[#404040]">
              No matching questions found.
            </div>
          ) : qnDisplayMode === 'table' ? (
            <QuestionTableView
              items={qnPageItems}
              sortBy={qnSortBy}
              sortDir={qnSortDir}
              onSort={(field) => {
                if (qnSortBy === field) setQnSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
                else {
                  setQnSortBy(field);
                  setQnSortDir('asc');
                }
                setQnPage(1);
              }}
              onEdit={(q) => setEditingQuestion(q)}
              onDelete={handleDeleteQuestion}
            />
          ) : (
            <div className="space-y-3">
              {qnPageItems.map((q) => (
                <QuestionCard
                  key={String(q.id)}
                  item={q}
                  onEdit={(item) => setEditingQuestion(item)}
                  onDelete={handleDeleteQuestion}
                />
              ))}
            </div>
          )}

          {totalQnPages > 1 && (
            <div className="db-panel flex items-center justify-between px-3 py-2 text-xs">
              <span className="font-mono">
                Page {safeQnPage} of {totalQnPages}
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={safeQnPage <= 1}
                  onClick={() => setQnPage((p) => Math.max(1, p - 1))}
                  className="db-btn inline-flex items-center gap-1 px-2 py-1 font-semibold"
                >
                  <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                  Prev
                </button>
                <button
                  type="button"
                  disabled={safeQnPage >= totalQnPages}
                  onClick={() => setQnPage((p) => Math.min(totalQnPages, p + 1))}
                  className="db-btn inline-flex items-center gap-1 px-2 py-1 font-semibold"
                >
                  Next
                  <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>
          )}
        </div>
      ) : (
        /* Raw Source Editor */
        <div className="db-panel overflow-hidden">
          <div className="flex items-center justify-between gap-3 border-b border-[#808080] bg-[#C6C2B8] px-3 py-1.5">
            <span className="text-xs font-bold text-black">
              Raw {file.format.toUpperCase()} Source
            </span>
            <button
              type="button"
              onClick={handleApplyRaw}
              className="db-btn-primary px-3 py-1 text-xs font-bold whitespace-nowrap"
            >
              Apply &amp; Stage Edit
            </button>
          </div>
          <div className="p-3">
            {rawError && (
              <div role="alert" className="db-sunken mb-2.5 border-[#800000] bg-white px-3 py-2 text-xs text-[#800000]">
                {rawError}
              </div>
            )}
            <textarea
              value={rawDraft}
              onChange={(e) => setRawDraft(e.target.value)}
              rows={18}
              spellCheck={false}
              aria-label="Raw file editor"
              className="db-sunken w-full bg-white p-3 font-mono text-xs leading-relaxed text-black focus:outline-none"
            />
          </div>
        </div>
      )}

      {editingQuestion !== null && (
        <QuestionEditorModal
          initialQuestion={editingQuestion === 'new' ? null : editingQuestion}
          facets={editorFacets}
          onSave={handleSaveQuestion}
          onClose={() => setEditingQuestion(null)}
        />
      )}
    </div>
  );
}
