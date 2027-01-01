// ConsorsOffice: Native Rust hwp2x 0.5.5 IPC bridge for apps/hwp-studio (PD-1095).
// Replaces the legacy WASM bridge with zero WebAssembly and zero runtime npm dependencies,
// using coalesced EditTurnDelta + O(1) client read-cache + serialized async FIFO edit queue
// over the sandbox-preserving MessagePort reverse-RPC transport.

import { substituteCssFontFamily } from '@/core/font-substitution';
import { isRecord, parseWasmJson } from './wasm-boundary.ts';
import type { FileSystemFileHandleLike } from '@/command/file-system-access';
import type {
  BookmarkInfo,
  CanvasKitDocumentPreflight,
  CellBbox,
  CellInfo,
  CellPathEntry,
  CellProperties,
  CharProperties,
  CharShapeRun,
  ControlLayoutItem,
  ControlPlace,
  CursorRect,
  DeleteFootnoteResult,
  DocumentInfo,
  DocumentPosition,
  EndnoteShapeSettings,
  EquationProperties,
  FieldInfoResult,
  FootnoteAtCursorResult,
  HitTestResult,
  LayerRenderProfile,
  LineInfo,
  MoveVerticalResult,
  NavContextEntry,
  NoteControlRef,
  NoteEditInfo,
  PageBorderFillSettings,
  PageDef,
  PageInfo,
  PageLayerTree,
  ParaProperties,
  PictureProperties,
  SectionDef,
  SelectionRect,
  ShapeProperties,
  TableDimensions,
  TableProperties,
  BodyFootnoteMarkerHit,
} from '@/core/types';
import type { HmlSaveState } from '@/core/hml-save-capability';
import type { HyperlinkContext, HyperlinkInfo, HyperlinkTarget } from '@/core/hyperlink';
import type { LinkDestination } from '@/core/link-navigation';
import type { MemoAnchor } from '@/core/memo';
import type { MemoInfo } from '@/core/memo-editor';
import type {
  ChartDataResult,
  ChartEditsInput,
  ChartRefJson,
  SetChartDataResult,
} from '@/core/chart-data-target';
import type { BodyParagraphAddress } from '@/core/canvas-metric-session';
import type { EmbedFontDecisionTraceV1 } from '@/core/font-decision-trace';
import type { LocalBodyTextReplaceResult } from '@/core/local-text-replace-result';
import type { TypedWasmDoc } from './wasm-boundary.ts';
import type { ShellHwpRpcBridge } from '../embed/native-hwp-rpc.ts';
import { Hwp2xImageCache, paintHwp2xLayerTree, type Hwp2xLayerTree } from './hwp2x-canvas.ts';
import { DEFAULT_MEMO_SHAPE, normalizeMemoShape, type MemoShapeInfo } from './memo-shape.ts';

export type RemovedParaMeta = Record<string, unknown>;

export interface ValidationReport {
  count: number;
  summary: Record<string, number>;
  warnings: Array<{
    section: number;
    paragraph: number;
    kind: 'LinesegArrayEmpty' | 'LinesegUncomputed' | 'LinesegTextRunReflow';
    cell: { ctrl: number; row: number; col: number; innerPara: number } | null;
  }>;
}

export type HmlWarningCode =
  | 'UnsupportedElement'
  | 'UnsupportedAttribute'
  | 'UnsupportedEquationSemantics'
  | 'MissingResource'
  | 'ExternalResourceBlocked'
  | 'InvalidReference'
  | 'LossyConversion';

export interface HmlOpenMetadata {
  format: 'hml';
  hwpmlVersion?: string;
  encoding: 'utf-8' | 'utf-16le' | 'utf-16be';
  resourceCount: number;
  hmlSavable: boolean;
  saveBlockers: Array<{ code: string; xmlPath: string; message: string }>;
  warnings: Array<{ code: HmlWarningCode; xmlPath: string; message: string; preserved: boolean }>;
}

export interface TableCellResizeUpdate {
  cellIdx: number;
  widthDelta?: number;
  heightDelta?: number;
  localResize?: boolean;
  renderWidth?: number;
  renderHeight?: number;
}

export interface TableTransposeResult {
  ok: boolean;
  paraIdx?: number;
  controlIdx?: number;
  sourceRows: number;
  sourceCols: number;
  targetRows: number;
  targetCols: number;
}

export interface DeferredFocusedCellCursorGeometry {
  baseRevision: number;
  revision: number;
  sourceCharOffset: number;
  targetCharOffset: number;
  deltaX: number;
}

export interface DeferredFocusedPagePatch {
  pageIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DeferredCellTextMutationResult {
  ok: boolean;
  charOffset: number;
  paginationDeferred: boolean;
  cellFlowChanged: boolean;
  focusedPageTreePatched: boolean;
  focusedCursorGeometry?: DeferredFocusedCellCursorGeometry;
  focusedPagePatch?: DeferredFocusedPagePatch;
}

export type DeferredPaginationStatus = 'none' | 'pending' | 'complete' | 'fallback' | 'stale';

export interface DeferredPaginationResult {
  ok: boolean;
  status: DeferredPaginationStatus;
  revision: number;
  fragmentsProcessed: number;
  pageCount: number;
}

const MM_TO_PX = 96 / 25.4;
const MM_TO_HU = 7200 / 25.4;
const DEFAULT_PAGE_WIDTH_PX = 210 * MM_TO_PX;
const DEFAULT_PAGE_HEIGHT_PX = 297 * MM_TO_PX;
const DEFAULT_MARGIN_SIDE_PX = 30 * MM_TO_PX;
const DEFAULT_MARGIN_TOP_PX = 20 * MM_TO_PX;
const DEFAULT_MARGIN_BOTTOM_PX = 15 * MM_TO_PX;
const DEFAULT_MARGIN_HF_PX = 15 * MM_TO_PX;
const SNAPSHOT_CAPACITY = 100;
const PAGE_TREE_CACHE_LIMIT = 64;
/** Matches the editor dialog cap and the HWP5 serializer length prefix safety bound. */
const MAX_EQUATION_SCRIPT_LEN = 8000;
/** hwp2x `EquationObject::new` default base size (11pt) in HWPUNIT. */
const DEFAULT_EQUATION_FONT_SIZE = 1100;
const MIN_EQUATION_FONT_SIZE = 100;
const MAX_EQUATION_FONT_SIZE = 12700;
const MAX_EQUATION_COLOR = 0xffffff;

function hwpColorRefToRgb(colorRef: number): { r: number; g: number; b: number } {
  return {
    r: colorRef & 0xff,
    g: (colorRef >> 8) & 0xff,
    b: (colorRef >> 16) & 0xff,
  };
}

const OUTLINE_NUM_FMT_BY_CODE: Record<number, string> = {
  0: 'digit', 1: 'circled_digit', 2: 'upper_roman', 3: 'lower_roman',
  4: 'upper_alpha', 5: 'lower_alpha', 6: 'circled_upper_alpha', 7: 'circled_lower_alpha',
  8: 'hangul_syllable', 9: 'circled_hangul_syllable', 10: 'hangul_jamo', 11: 'circled_hangul_jamo',
  12: 'hangul_digit', 13: 'hanja_digit', 14: 'circled_hanja_digit', 15: 'hanja_gap_eul', 16: 'hanja_gap_eul_hanja',
  17: 'four_symbol', 18: 'user_char',
};

const OUTLINE_NUM_FMT_TO_HWP2X: Record<string, string> = {
  Digit: 'digit', CircledDigit: 'circled_digit', RomanCapital: 'upper_roman', RomanSmall: 'lower_roman',
  LatinCapital: 'upper_alpha', LatinSmall: 'lower_alpha', CircledLatinCapital: 'circled_upper_alpha',
  CircledLatinSmall: 'circled_lower_alpha', HangulSyllable: 'hangul_syllable',
  CircledHangulSyllable: 'circled_hangul_syllable', HangulJamo: 'hangul_jamo', CircledHangulJamo: 'circled_hangul_jamo',
  HangulDigit: 'hangul_digit', HanjaDigit: 'hanja_digit', CircledHanjaDigit: 'circled_hanja_digit',
  HanjaGapEul: 'hanja_gap_eul', HanjaGapEulHanja: 'hanja_gap_eul_hanja', FourSymbol: 'four_symbol', UserChar: 'user_char',
};

const ALIGN_TO_HWP2X: Record<string, string> = {
  left: 'left', center: 'center', right: 'right', justify: 'justify',
  distribute: 'distribute', split: 'distribute_space', division: 'distribute_space',
  Left: 'left', Center: 'center', Right: 'right', Justify: 'justify',
  Distribute: 'distribute', DistributeSpace: 'distribute_space',
};

const ALIGN_TO_CMD_VARIANT: Record<string, string> = {
  left: 'Left', center: 'Center', right: 'Right', justify: 'Justify',
  distribute: 'Distribute', split: 'DistributeSpace', division: 'DistributeSpace',
};

const UNSUPPORTED_JSON = JSON.stringify({ ok: false, error: '지원하지 않는 기능입니다.' });

function applyToString(applyTo: number): 'both' | 'even' | 'odd' {
  if (applyTo === 1) return 'even';
  if (applyTo === 2) return 'odd';
  return 'both';
}

function isArray(value: unknown): value is unknown[] { return Array.isArray(value); }
function numOr(value: unknown, fallback: number): number { return typeof value === 'number' && Number.isFinite(value) ? value : fallback; }
function strOr(value: unknown, fallback: string): string { return typeof value === 'string' ? value : fallback; }
function boolOr(value: unknown, fallback: boolean): boolean { return typeof value === 'boolean' ? value : fallback; }

function parseWasmRecord(raw: string | undefined | null, label: string): Record<string, unknown> {
  if (typeof raw !== 'string' || raw.length === 0) return {};
  return parseWasmJson(raw, isRecord, label);
}

function parseWasmArray(raw: string | undefined | null, label: string): unknown[] {
  if (typeof raw !== 'string' || raw.length === 0) return [];
  return parseWasmJson(raw, isArray, label);
}

function parseSingleCellPath(pathJson: string): { controlIndex: number; cellIndex: number; cellParaIndex: number } | null {
  try {
    const arr = parseWasmArray(pathJson, 'cellPath');
    if (arr.length !== 1) return null;
    const step = arr[0];
    if (isRecord(step) && typeof step.controlIndex === 'number' && typeof step.cellIndex === 'number') {
      const cellParaIndex = typeof step.cellParaIndex === 'number' ? step.cellParaIndex : 0;
      if (Number.isInteger(step.controlIndex) && step.controlIndex >= 0 && Number.isInteger(step.cellIndex) && step.cellIndex >= 0 && Number.isInteger(cellParaIndex) && cellParaIndex >= 0) {
        return { controlIndex: step.controlIndex, cellIndex: step.cellIndex, cellParaIndex };
      }
    }
    if (Array.isArray(step) && step.length >= 2 && typeof step[0] === 'number' && typeof step[1] === 'number') {
      const cellParaIndex = typeof step[2] === 'number' ? step[2] : 0;
      if (Number.isInteger(step[0]) && step[0] >= 0 && Number.isInteger(step[1]) && step[1] >= 0 && Number.isInteger(cellParaIndex) && cellParaIndex >= 0) {
        return { controlIndex: step[0], cellIndex: step[1], cellParaIndex };
      }
    }
  } catch {
    return null;
  }
  return null;
}

interface NormalizedCellStep {
  controlIndex: number;
  cellIndex: number;
  cellParaIndex: number;
}

function normalizeCellPath(value: unknown): NormalizedCellStep[] {
  let parsed: unknown;
  if (typeof value === 'string') {
    try {
      parsed = parseWasmJson(value, (item): item is unknown => true, 'cellPath');
    } catch {
      return [];
    }
  } else {
    parsed = value;
  }
  if (!Array.isArray(parsed)) return [];
  const out: NormalizedCellStep[] = [];
  for (const item of parsed) {
    if (isRecord(item)) {
      const controlIndex = numOr(item.controlIndex ?? item.controlIdx, -1);
      const cellIndex = numOr(item.cellIndex ?? item.cellIdx, -1);
      const cellParaIndex = numOr(item.cellParaIndex ?? item.cellParaIdx ?? item.paraIndex, 0);
      if (!Number.isInteger(controlIndex) || controlIndex < 0 || !Number.isInteger(cellIndex) || cellIndex < 0) return [];
      out.push({ controlIndex, cellIndex, cellParaIndex });
    } else if (Array.isArray(item)) {
      const controlIndex = numOr(item[0], -1);
      const cellIndex = numOr(item[1], -1);
      const cellParaIndex = numOr(item[2], 0);
      if (!Number.isInteger(controlIndex) || controlIndex < 0 || !Number.isInteger(cellIndex) || cellIndex < 0) return [];
      out.push({ controlIndex, cellIndex, cellParaIndex });
    } else {
      return [];
    }
  }
  return out;
}

function rpcCellPath(path: NormalizedCellStep[]): CellPathEntry[] {
  return path.map((step) => ({
    controlIndex: step.controlIndex,
    cellIndex: step.cellIndex,
    cellParaIndex: step.cellParaIndex,
  }));
}

function compareNumericKeys(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return a.length - b.length;
}

function isHwp2xLayerTree(value: unknown): value is Hwp2xLayerTree {
  return isRecord(value) && typeof value.widthPx === 'number' && typeof value.heightPx === 'number' && Array.isArray(value.layers);
}

function normalizeFormatName(raw: string): 'hwp' | 'hwpx' | 'hml' {
  const lower = String(raw || '').toLowerCase();
  if (lower === 'hwpx') return 'hwpx';
  if (lower === 'hml') return 'hml';
  return 'hwp';
}

function isHwp3Document(data: Uint8Array): boolean {
  if (data.byteLength < 20) return false;
  const header = 'HWP Document File V3.';
  for (let i = 0; i < header.length; i += 1) {
    if (data[i] !== header.charCodeAt(i)) return false;
  }
  return true;
}

let canvasFontSubstitutionInstalled = false;

function installCanvasFontSubstitution(): void {
  if (canvasFontSubstitutionInstalled || typeof CanvasRenderingContext2D === 'undefined') return;
  const proto = CanvasRenderingContext2D.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, 'font');
  if (!descriptor?.get || !descriptor.set || descriptor.configurable === false) return;
  Object.defineProperty(proto, 'font', {
    configurable: true,
    enumerable: descriptor.enumerable,
    get() { return descriptor.get!.call(this); },
    set(value: string) { descriptor.set!.call(this, substituteCssFontFamily(String(value))); },
  });
  canvasFontSubstitutionInstalled = true;
}

function defaultSectionDef(): SectionDef {
  return {
    outlineNumberingId: 1, pageNum: 1, pageNumType: 0, pictureNum: 1, tableNum: 1, equationNum: 1,
    columnSpacing: 2268, defaultTabSpacing: 8000, hideHeader: false, hideFooter: false,
    hideMasterPage: false, hideBorder: false, hideFill: false, hideEmptyLine: false,
  };
}

function defaultPageDef(widthMm = 210, heightMm = 297): PageDef {
  return {
    width: Math.round(widthMm * MM_TO_HU), height: Math.round(heightMm * MM_TO_HU),
    marginLeft: Math.round(30 * MM_TO_HU), marginRight: Math.round(30 * MM_TO_HU),
    marginTop: Math.round(20 * MM_TO_HU), marginBottom: Math.round(15 * MM_TO_HU),
    marginHeader: Math.round(15 * MM_TO_HU), marginFooter: Math.round(15 * MM_TO_HU),
    marginGutter: 0, landscape: widthMm > heightMm, binding: 0,
  };
}

function defaultCharProperties(): CharProperties {
  return {
    fontSize: 1000, bold: false, italic: false, underline: false, underlineType: 'None',
    underlineShape: 0, underlineColor: '#000000', strikethrough: false, strikeShape: 0,
    strikeColor: '#000000', textColor: '#000000', shadeColor: 'none', fontFamily: '함초롬바탕',
    fontId: 0, superscript: false, subscript: false, emboss: false, engrave: false,
    outlineType: 0, shadowType: 0, shadowColor: '#808080', shadowOffsetX: 10, shadowOffsetY: 10,
    emphasisDot: 0, kerning: false, ratio: 100, spacing: 0, relSize: 100, offset: 0,
  };
}

function defaultParaProperties(): ParaProperties {
  return {
    alignment: 'justify', lineSpacing: 160, lineSpacingType: 'Percent', indent: 0,
    marginLeft: 0, marginRight: 0, spacingBefore: 0, spacingAfter: 0,
    headType: 'None', paraLevel: 0, numberingId: 0, widowOrphan: false,
    keepWithNext: false, keepLines: false, pageBreakBefore: false, pageBreak: false, columnBreak: false,
  };
}

interface PageNumberRecord {
  position: number;
  format: number;
  dash: boolean;
  startNumber: number;
}

interface Hwp2xInfoJson {
  format?: string;
  version?: string;
  title?: string;
  author?: string;
  subject?: string;
  keywords?: string;
  section_count?: number;
  paragraph_count?: number;
  table_count?: number;
  equation_count?: number;
  field_count?: number;
  font_names?: string[];
  page_width_mm?: number;
  page_height_mm?: number;
}

interface CachedCell {
  row: number;
  col: number;
  rowSpan: number;
  colSpan: number;
  paragraphs: string[];
  paragraphControls: Array<Array<Record<string, unknown>>>;
  /** Nested tables per cell paragraph (depth >= 2), keyed by table ordinal. */
  paragraphTables: Array<Map<number, CachedTable>>;
}

interface CachedTable {
  tableIndex: number;
  rowCount: number;
  colCount: number;
  cellCount: number;
  bboxes: CellBbox[];
  cells: Map<string, CachedCell>;
  treatAsChar?: boolean;
  repeatHeader?: boolean;
  pageBreak?: number;
  cellSpacing?: number;
}

interface CachedParagraph {
  text: string;
  controls: Array<Record<string, unknown>>;
  paraProps: ParaProperties;
  styleId: number;
  tables: Map<number, CachedTable>;
}

interface CachedSection {
  totalParagraphs: number;
  paragraphs: CachedParagraph[];
}

function hydrateCachedTable(raw: unknown): CachedTable | null {
  if (!isRecord(raw)) return null;
  const tableIndex = numOr(raw.tableIndex, 0);
  const dims = isRecord(raw.dims) ? raw.dims : {};
  const rowCount = numOr(dims.rows, 0);
  const colCount = numOr(dims.cols, 0);
  const cellCount = numOr(dims.cell_count, rowCount * colCount);
  const cols = Math.max(1, colCount);
  const bboxes: CellBbox[] = [];
  if (Array.isArray(raw.bboxes)) {
    for (const b of raw.bboxes) {
      if (!isRecord(b)) continue;
      const row = numOr(b.row, 0);
      const col = numOr(b.col, 0);
      bboxes.push({
        cellIdx: row * cols + col,
        row,
        col,
        rowSpan: numOr(b.row_span, 1),
        colSpan: numOr(b.col_span, 1),
        pageIndex: numOr(b.page_index, 0),
        x: numOr(b.x_mm, 0) * MM_TO_PX,
        y: numOr(b.y_mm, 0) * MM_TO_PX,
        w: numOr(b.width_mm, 0) * MM_TO_PX,
        h: numOr(b.height_mm, 0) * MM_TO_PX,
      });
    }
  }
  const cells = new Map<string, CachedCell>();
  if (Array.isArray(raw.cells)) {
    for (const c of raw.cells) {
      if (!isRecord(c)) continue;
      const row = numOr(c.row, 0);
      const col = numOr(c.col, 0);
      const paras = Array.isArray(c.paragraphs)
        ? c.paragraphs.map((entry) => (typeof entry === 'string' ? entry : ''))
        : [''];
      const paragraphControls: Array<Array<Record<string, unknown>>> = [];
      if (Array.isArray(c.paragraphControls)) {
        for (const entry of c.paragraphControls) {
          paragraphControls.push(
            Array.isArray(entry)
              ? entry.filter((item): item is Record<string, unknown> => isRecord(item))
              : [],
          );
        }
      }
      const paragraphTables: Array<Map<number, CachedTable>> = [];
      const rawParagraphTables = Array.isArray(c.paragraphTables) ? c.paragraphTables : [];
      for (let cp = 0; cp < Math.max(paras.length, rawParagraphTables.length, paragraphControls.length); cp += 1) {
        const map = new Map<number, CachedTable>();
        const list = Array.isArray(rawParagraphTables[cp]) ? rawParagraphTables[cp] as unknown[] : [];
        for (const rt of list) {
          const nested = hydrateCachedTable(rt);
          if (nested) map.set(nested.tableIndex, nested);
        }
        paragraphTables.push(map);
      }
      cells.set(`${row}:${col}`, {
        row,
        col,
        rowSpan: numOr(c.rowSpan, 1),
        colSpan: numOr(c.colSpan, 1),
        paragraphs: paras.length > 0 ? paras : [''],
        paragraphControls,
        paragraphTables,
      });
    }
  }
  return {
    tableIndex,
    rowCount,
    colCount,
    cellCount,
    bboxes,
    cells,
    treatAsChar: typeof raw.treatAsChar === 'boolean' ? raw.treatAsChar : true,
    repeatHeader: typeof raw.repeatHeader === 'boolean' ? raw.repeatHeader : true,
    pageBreak: typeof raw.pageBreakCode === 'number'
      ? raw.pageBreakCode
      : (raw.pageBreak === 'None' ? 0 : raw.pageBreak === 'Table' ? 2 : 1),
    cellSpacing: numOr(raw.cellSpacing, 0),
  };
}

function cloneCachedTable(table: CachedTable): CachedTable {
  const cells = new Map<string, CachedCell>();
  for (const [key, cell] of table.cells) {
    cells.set(key, {
      ...cell,
      paragraphs: cell.paragraphs.slice(),
      paragraphControls: cell.paragraphControls.map((entry) => entry.map((c) => ({ ...c }))),
      paragraphTables: cell.paragraphTables.map((map) => {
        const next = new Map<number, CachedTable>();
        for (const [index, nested] of map) next.set(index, cloneCachedTable(nested));
        return next;
      }),
    });
  }
  return { ...table, bboxes: table.bboxes.map((b) => ({ ...b })), cells };
}

interface StyleEntry {
  id: number;
  name: string;
  englishName: string;
  paraShapeId: number;
  charShapeId: number;
  type: number;
  nextStyleId: number;
}

interface LocalSnapshotEntry {
  sections: CachedSection[];
  paraCounts: number[];
  pageCount: number;
  sectionCount: number;
  pageNumbers: Array<[number, PageNumberRecord]>;
  sectionDefs: Array<[number, SectionDef]>;
  headerFooters: Array<[number, Record<string, unknown>]>;
  columnDefs: Array<[string, Record<string, unknown>]>;
  fields: unknown[];
  outline: unknown[];
  fileName: string;
}

function stripNoteMarkers(full: string, controls: ReadonlyArray<Record<string, unknown>>): string {
  if (!full.includes('[')) return full;
  const noteMarkers = controls
    .filter((c) => (c.kind === 'footnote' || c.kind === 'endnote') && typeof c.char_offset === 'number')
    .sort((a, b) => (b.char_offset as number) - (a.char_offset as number));
  if (noteMarkers.length === 0) return full;
  const chars = [...full];
  for (const marker of noteMarkers) {
    const num = typeof marker.number === 'number' ? marker.number : null;
    const token = num !== null ? `[${num}]` : null;
    const offset = marker.char_offset as number;
    if (token && chars.slice(offset, offset + token.length).join('') === token) {
      chars.splice(offset, token.length);
    } else {
      const tail = chars.slice(offset).join('');
      const m = /^\[\d+\]/.exec(tail);
      if (m) chars.splice(offset, m[0].length);
    }
  }
  return chars.join('');
}

function logicalOffsetToRawTextOffset(
  full: string,
  controls: ReadonlyArray<Record<string, unknown>>,
  logicalOffset: number,
): number {
  const chars = [...full];
  if (logicalOffset <= 0) return 0;
  if (!full.includes('[')) return Math.min(logicalOffset, chars.length);
  const noteMarkers = controls
    .filter((c) => (c.kind === 'footnote' || c.kind === 'endnote') && typeof c.char_offset === 'number')
    .sort((a, b) => (a.char_offset as number) - (b.char_offset as number));
  if (noteMarkers.length === 0) return Math.min(logicalOffset, chars.length);
  const spans: Array<{ start: number; len: number }> = [];
  for (const marker of noteMarkers) {
    const start = marker.char_offset as number;
    const num = typeof marker.number === 'number' ? marker.number : null;
    const token = num !== null ? `[${num}]` : null;
    let len = 0;
    if (token && chars.slice(start, start + token.length).join('') === token) {
      len = token.length;
    } else {
      const m = /^\[\d+\]/.exec(chars.slice(start).join(''));
      if (m) len = m[0].length;
    }
    if (len > 0) spans.push({ start, len });
  }
  let raw = 0;
  let logical = 0;
  let spanIdx = 0;
  while (raw < chars.length && logical < logicalOffset) {
    if (spanIdx < spans.length && raw === spans[spanIdx].start) {
      raw += spans[spanIdx].len;
      spanIdx += 1;
      continue;
    }
    raw += 1;
    logical += 1;
  }
  while (spanIdx < spans.length && raw === spans[spanIdx].start) {
    raw += spans[spanIdx].len;
    spanIdx += 1;
  }
  return Math.min(raw, chars.length);
}

function parseParaPropsRecord(parsed: Record<string, unknown>): { props: ParaProperties; styleId: number } {
  const headingKind = strOr(parsed.headingKind, 'none').toLowerCase();
  const headType = headingKind === 'outline' ? 'Outline' : headingKind === 'number' ? 'Number' : headingKind === 'bullet' ? 'Bullet' : 'None';
  const paraShapeId = numOr(parsed.paraShapeId, 0);
  const props: ParaProperties = {
    ...defaultParaProperties(),
    paraShapeId,
    alignment: strOr(parsed.alignment, 'justify').toLowerCase(),
    lineSpacing: numOr(parsed.lineSpacing, 160),
    lineSpacingType: strOr(parsed.lineSpacingKind, 'percent') === 'fixed' ? 'Fixed' : 'Percent',
    indent: numOr(parsed.indentHu, 0),
    marginLeft: numOr(parsed.marginLeftHu, 0),
    marginRight: numOr(parsed.marginRightHu, 0),
    spacingBefore: numOr(parsed.spaceBeforeHu, 0),
    spacingAfter: numOr(parsed.spaceAfterHu, 0),
    headType,
    numberingId: numOr(parsed.headingId, headType === 'None' ? 0 : 1),
    paraLevel: numOr(parsed.outlineLevel, 0),
    keepWithNext: boolOr(parsed.keepWithNext, false),
    keepLines: boolOr(parsed.keepLinesTogether, false),
    pageBreakBefore: boolOr(parsed.pageBreakBefore, false),
    pageBreak: boolOr(parsed.pageBreak, false),
    columnBreak: boolOr(parsed.columnBreak, false),
  };
  return { props, styleId: numOr(parsed.styleId, 0) };
}

function cloneSections(sections: CachedSection[]): CachedSection[] {
  return sections.map((sec) => ({
    totalParagraphs: sec.totalParagraphs,
    paragraphs: sec.paragraphs.map((p) => {
      const tables = new Map<number, CachedTable>();
      for (const [k, t] of p.tables) {
        tables.set(k, cloneCachedTable(t));
      }
      return {
        text: p.text,
        controls: p.controls.map((c) => ({ ...c })),
        paraProps: { ...p.paraProps },
        styleId: p.styleId,
        tables,
      };
    }),
  }));
}

function normalizeRpcError(response: Record<string, unknown>, withPassword: boolean): Error {
  const code = typeof response.code === 'string' ? response.code : '';
  const msg = typeof response.error === 'string' && response.error ? response.error : 'HWP 네이티브 엔진 오류가 발생했습니다.';
  if (response.passwordRequired === true || code === 'password_required') {
    return new Error('비밀번호가 필요한 암호 문서입니다.');
  }
  if (response.wrongPassword === true || code === 'wrong_password' || (withPassword && /password|decrypt/i.test(msg))) {
    return new Error('비밀번호가 일치하지 않거나 암호화 데이터가 손상되었습니다.');
  }
  return new Error(msg);
}

export class WasmBridge {
  private rpc: ShellHwpRpcBridge | null = null;
  private sessionId: string | null = null;
  /** Exposed TypedWasmDoc facade for `requireWasmDoc` / `tryWasmDoc`. */
  private doc: TypedWasmDoc | null = null;
  private initialized = false;
  private _fileName = 'document.hwp';
  private _filePath = '';
  private _sourceFormat: 'hwp' | 'hwpx' | 'hml' = 'hwp';
  private _rawSourceFormat = 'blank';
  private _currentFileHandle: FileSystemFileHandleLike | null = null;
  private _requiresPasswordForSave = false;
  private _passwordSet = false;
  private _securityLevel: 'normal' | 'high' = 'high';
  private _isPasswordProtected = false;
  private _isDistribution = false;
  private _loadedHwp3 = false;
  private _documentDigest: string | null = null;
  private _sessionGeneration = 0;
  private _documentGeneration = 0;
  private _suppressGenerationBumpDepth = 0;
  private _rustRevision = 0;
  private _revision = 0;
  private _pageCount = 0;
  private _sectionCount = 0;
  private _paraCounts: number[] = [];
  private _canUndo = false;
  private _canRedo = false;
  private _canvasFontGeneration = 0;
  private _showControlCodes = false;
  private _showParagraphMarks = false;
  private _showTransparentBorders = false;
  private _clipEnabled = true;
  private _clipboardText = '';
  private _clipboardHtml = '';
  private _hasTableTransposeClipboard = false;
  private _caretPos = { section: 0, para: 0, offset: 0 };

  // O(1) client read-caches
  private _info: Hwp2xInfoJson = {};
  private _styles: StyleEntry[] = [];
  private _pageInfos: PageInfo[] = [];
  private _sections: CachedSection[] = [];
  private _cacheTruncated = false;
  private _fields: unknown[] = [];
  private _fieldSortKeys: number[][] = [];
  private _outline: unknown[] = [];
  private readonly pageTreeCache = new Map<number, Hwp2xLayerTree>();
  private readonly controlLayoutCache = new Map<number, ControlLayoutItem[]>();
  private _charts: ChartRefJson[] = [];
  private readonly chartDataCache = new Map<number, ChartDataResult>();
  private readonly pageTreeRevisions = new Map<number, number>();
  private readonly inFlightPageTrees = new Set<number>();
  private readonly inFlightPageTreeEpochs = new Map<number, number>();
  private pageCacheEpoch = 0;
  private readonly tailParaCache = new Map<string, string>();
  private readonly inFlightTailParas = new Set<string>();
  private readonly caretRectCache = new Map<string, CursorRect>();
  private readonly selectionRectCache = new Map<string, SelectionRect[]>();
  private readonly pageNumberBySection = new Map<number, PageNumberRecord>();
  private readonly headerFooterBySection = new Map<number, Record<string, unknown>>();
  private readonly columnDefs = new Map<string, Record<string, unknown>>();
  private readonly sectionDefs = new Map<number, SectionDef>();
  private readonly paraShapePropsById = new Map<number, ParaProperties>();
  private readonly localSnapshots = new Map<number, LocalSnapshotEntry>();
  private nextSnapshotId = 1;
  private readonly images = new Hwp2xImageCache();
  private _memos: MemoInfo[] = [];
  private _memoShapes: MemoShapeInfo[] = [{ ...DEFAULT_MEMO_SHAPE }];
  private _nextMemoId = 1;

  // Serialized async FIFO queue for all session mutations
  private opQueue: Promise<void> = Promise.resolve();
  private pendingOpsCount = 0;
  private needsTailCacheSync = false;
  private queueFailure: Error | null = null;
  private txDepth = 0;
  private txCommandBuffer: Array<Record<string, unknown>> | null = null;

  onRecoveryProtectionChanged?: () => void;
  onExternalImagesInjected?: (injected: number) => void;
  onFileNameChanged?: (fileName: string) => void;
  onBeforeExport?: () => void;
  onViewSyncNeeded?: () => void;
  onMemosChanged?: () => void;

  constructor(rpc?: ShellHwpRpcBridge) {
    if (rpc) this.rpc = rpc;
  }

  attachRpc(rpc: ShellHwpRpcBridge): void {
    this.rpc = rpc;
  }

  async initialize(): Promise<void> {
    if (this.initialized) return;
    installCanvasFontSubstitution();
    this.initialized = true;
  }

  private requireRpc(): ShellHwpRpcBridge {
    if (!this.rpc) throw new Error('HWP 네이티브 IPC 브리지가 초기화되지 않았습니다.');
    return this.rpc;
  }

  private requireSessionId(): string {
    if (!this.sessionId) throw new Error('문서가 로드되지 않았습니다.');
    return this.sessionId;
  }

  private async invokeRaw(payload: Record<string, unknown>, bytes?: Uint8Array): Promise<{ response: Record<string, unknown>; bytes?: Uint8Array }> {
    const rpc = this.requireRpc();
    const res = await rpc.invoke(payload, bytes);
    if (res.response.ok !== true) {
      throw normalizeRpcError(res.response, payload.password !== undefined);
    }
    return res;
  }

  private async resyncSessionFromRust(sid: string, sessionGen: number): Promise<void> {
    if (!this.rpc || sessionGen !== this._sessionGeneration || this.sessionId !== sid) return;
    try {
      const { response } = await this.rpc.invoke({ op: 'getSnapshot', sessionId: sid, initialLayerTreesMax: 4 });
      if (sessionGen !== this._sessionGeneration || this.sessionId !== sid) return;
      if (response.ok === true && isRecord(response.snapshot)) {
        const prevRustRev = this._rustRevision;
        this.hydrateSnapshot(response.snapshot);
        if (this._rustRevision !== prevRustRev) {
          this._documentGeneration += 1;
        }
        this.onViewSyncNeeded?.();
      } else if (response.expired === true) {
        this.sessionId = null;
        this.doc = null;
      }
    } catch {
      // Best-effort resync; queueFailure already preserves the fail-closed error for flush/export.
    }
  }

  private recordQueueFailure(op: unknown, err: Error): void {
    this.queueFailure = err;
    console.warn(`[NativeHwpBridge] op ${String(op)} failed:`, err.message);
  }

  /** Serializes a native session RPC onto the FIFO edit queue. */
  private enqueueSessionOp(
    opPayload: Record<string, unknown>,
    options: { applyDelta?: boolean; notifyView?: boolean } = {},
  ): void {
    const sid = this.sessionId;
    if (!sid || !this.rpc) return;
    const sessionGen = this._sessionGeneration;
    if (opPayload.includeCacheSync === true) {
      this.needsTailCacheSync = true;
    }
    this.pendingOpsCount += 1;
    const task = async () => {
      let decremented = false;
      try {
        if (sessionGen !== this._sessionGeneration || this.sessionId !== sid) return;
        const payload: Record<string, unknown> = { ...opPayload, sessionId: sid };
        if (this.pendingOpsCount === 1 && payload.includeCacheSync === false && (this.needsTailCacheSync || this._cacheTruncated)) {
          payload.includeCacheSync = true;
        }
        const { response } = await this.rpc!.invoke(payload);
        if (sessionGen !== this._sessionGeneration || this.sessionId !== sid) return;
        this.pendingOpsCount = Math.max(0, this.pendingOpsCount - 1);
        decremented = true;
        if (this.pendingOpsCount === 0) {
          this.needsTailCacheSync = false;
        }
        if (response.ok === true) {
          if (options.applyDelta !== false) {
            this.applyEditTurnDelta(response);
            if (options.notifyView !== false) {
              this.onViewSyncNeeded?.();
            }
          }
          return;
        }
        if (response.expired === true) {
          this.sessionId = null;
          this.doc = null;
          this.recordQueueFailure(opPayload.op, new Error('HWP 세션이 만료되었습니다. 문서를 다시 열어 주세요.'));
          return;
        }
        this.recordQueueFailure(opPayload.op, normalizeRpcError(response, false));
        await this.resyncSessionFromRust(sid, sessionGen);
      } catch (err) {
        this.recordQueueFailure(opPayload.op, err instanceof Error ? err : new Error(String(err || 'HWP 세션 IPC 오류')));
        if (sessionGen === this._sessionGeneration && this.sessionId === sid) {
          await this.resyncSessionFromRust(sid, sessionGen);
        }
      } finally {
        if (!decremented) {
          this.pendingOpsCount = Math.max(0, this.pendingOpsCount - 1);
          if (this.pendingOpsCount === 0) {
            this.needsTailCacheSync = false;
          }
        }
      }
    };
    this.opQueue = this.opQueue.then(task, task);
  }

  async flushPendingOps(): Promise<void> {
    await this.opQueue;
    if (this.queueFailure !== null) {
      const err = this.queueFailure;
      this.queueFailure = null;
      throw err;
    }
  }

  private enqueueCommand(cmd: Record<string, unknown>, syncCache = false): void {
    if (this.txDepth > 0 && this.txCommandBuffer !== null) {
      this.txCommandBuffer.push(cmd);
      return;
    }
    this.enqueueSessionOp({
      op: 'executeCommand',
      command: cmd,
      includeDirtyPagesMax: 4,
      includeCacheSync: syncCache,
      caretPos: { ...this._caretPos },
    });
  }

  private flushTxBufferIfNeeded(): void {
    if (this.txCommandBuffer && this.txCommandBuffer.length > 0) {
      const commands = this.txCommandBuffer;
      this.txCommandBuffer = null;
      this.enqueueSessionOp({
        op: 'executeBatch',
        label: 'batch',
        commands,
        includeDirtyPagesMax: 4,
        includeCacheSync: true,
        caretPos: { ...this._caretPos },
      });
    } else {
      this.txCommandBuffer = null;
    }
  }

  private enqueueMutationOp(op: string, params: Record<string, unknown>, syncCache = true): void {
    // If we were buffering pure EditCommands inside a batch, flush them first to preserve order.
    if (this.txDepth > 0 && this.txCommandBuffer && this.txCommandBuffer.length > 0) {
      this.flushTxBufferIfNeeded();
    }
    this.enqueueSessionOp({
      op,
      ...params,
      includeDirtyPagesMax: 4,
      includeCacheSync: syncCache,
      caretPos: { ...this._caretPos },
    });
  }

  private hydrateStyles(raw: unknown): void {
    const out: StyleEntry[] = [];
    if (Array.isArray(raw)) {
      for (const item of raw) {
        if (!isRecord(item) || typeof item.name !== 'string') continue;
        const id = typeof item.id === 'number'
          ? item.id
          : (typeof item.index === 'number' ? item.index : -1);
        if (id < 0) continue;
        out.push({
          id,
          name: item.name,
          englishName: strOr(item.englishName, ''),
          paraShapeId: numOr(item.paraShapeId, 0),
          charShapeId: numOr(item.charShapeId, 0),
          type: 0,
          nextStyleId: id,
        });
      }
    }
    this._styles = out;
  }

  private hydrateInfo(raw: unknown): void {
    if (!isRecord(raw)) { this._info = {}; return; }
    this._info = {
      format: typeof raw.format === 'string' ? raw.format : undefined,
      version: typeof raw.version === 'string' ? raw.version : undefined,
      title: typeof raw.title === 'string' ? raw.title : undefined,
      author: typeof raw.author === 'string' ? raw.author : undefined,
      subject: typeof raw.subject === 'string' ? raw.subject : undefined,
      keywords: typeof raw.keywords === 'string' ? raw.keywords : undefined,
      section_count: typeof raw.section_count === 'number' ? raw.section_count : undefined,
      paragraph_count: typeof raw.paragraph_count === 'number' ? raw.paragraph_count : undefined,
      table_count: typeof raw.table_count === 'number' ? raw.table_count : undefined,
      equation_count: typeof raw.equation_count === 'number' ? raw.equation_count : undefined,
      field_count: typeof raw.field_count === 'number' ? raw.field_count : undefined,
      font_names: Array.isArray(raw.font_names) ? raw.font_names.filter((f): f is string => typeof f === 'string') : undefined,
      page_width_mm: typeof raw.page_width_mm === 'number' ? raw.page_width_mm : undefined,
      page_height_mm: typeof raw.page_height_mm === 'number' ? raw.page_height_mm : undefined,
    };
  }

  private hydratePageInfos(raw: unknown, pageCount: number): void {
    const list: PageInfo[] = [];
    if (Array.isArray(raw)) {
      for (const item of raw) {
        if (!isRecord(item)) continue;
        const pageIndex = numOr(item.pageIndex, list.length);
        const width = numOr(item.width, DEFAULT_PAGE_WIDTH_PX);
        const height = numOr(item.height, DEFAULT_PAGE_HEIGHT_PX);
        list.push({
          pageIndex,
          pageNumber: numOr(item.pageNumber, pageIndex + 1),
          width,
          height,
          sectionIndex: numOr(item.sectionIndex, 0),
          marginLeft: DEFAULT_MARGIN_SIDE_PX,
          marginRight: DEFAULT_MARGIN_SIDE_PX,
          marginTop: DEFAULT_MARGIN_TOP_PX,
          marginBottom: DEFAULT_MARGIN_BOTTOM_PX,
          marginHeader: DEFAULT_MARGIN_HF_PX,
          marginFooter: DEFAULT_MARGIN_HF_PX,
          bodyLeft: DEFAULT_MARGIN_SIDE_PX,
          bodyRight: Math.max(DEFAULT_MARGIN_SIDE_PX + 100, width - DEFAULT_MARGIN_SIDE_PX),
        });
      }
    }
    while (list.length < pageCount) {
      const idx = list.length;
      list.push({
        pageIndex: idx,
        pageNumber: idx + 1,
        width: DEFAULT_PAGE_WIDTH_PX,
        height: DEFAULT_PAGE_HEIGHT_PX,
        sectionIndex: 0,
        marginLeft: DEFAULT_MARGIN_SIDE_PX,
        marginRight: DEFAULT_MARGIN_SIDE_PX,
        marginTop: DEFAULT_MARGIN_TOP_PX,
        marginBottom: DEFAULT_MARGIN_BOTTOM_PX,
        marginHeader: DEFAULT_MARGIN_HF_PX,
        marginFooter: DEFAULT_MARGIN_HF_PX,
        bodyLeft: DEFAULT_MARGIN_SIDE_PX,
        bodyRight: DEFAULT_PAGE_WIDTH_PX - DEFAULT_MARGIN_SIDE_PX,
      });
    }
    this._pageInfos = list;
  }

  private hydrateCharts(raw: unknown): void {
    if (!Array.isArray(raw)) {
      this._charts = [];
      return;
    }
    const charts: ChartRefJson[] = [];
    for (const item of raw) {
      if (!isRecord(item)) continue;
      const index = numOr(item.index, -1);
      const section = numOr(item.section, -1);
      const paragraph = numOr(item.paragraph, -1);
      const control = numOr(item.control, -1);
      if (index < 0 || section < 0 || paragraph < 0 || control < 0) continue;
      const ref: ChartRefJson = { index, section, paragraph, control };
      if (Array.isArray(item.container)) {
        ref.container = item.container as ChartRefJson['container'];
      }
      if (typeof item.zipPart === 'number') ref.zipPart = item.zipPart;
      if (typeof item.nestedCopy === 'number') ref.nestedCopy = item.nestedCopy;
      charts.push(ref);
    }
    this._charts = charts;
  }

  /** Counts changed series/values/labels between cached chart data and an edit payload. */
  private chartChangedCount(data: ChartDataResult | undefined, edits: ChartEditsInput): number {
    if (!data) return 1;
    let changed = edits.kind && data.kind !== undefined && edits.kind !== data.kind ? 1 : 0;
    const series = data.series ?? [];
    edits.series.forEach((incoming, i) => {
      const old = series[i];
      if (!old) {
        changed += 1;
        return;
      }
      if (incoming.name !== undefined && incoming.name !== (old.name ?? '')) changed += 1;
      if (incoming.values.length !== old.values.length
        || incoming.values.some((value, j) => String(value) !== old.values[j])) {
        changed += 1;
      }
    });
    if (edits.labels) {
      const old = data.labels ?? [];
      if (edits.labels.length !== old.length
        || edits.labels.some((label, i) => label !== old[i])) {
        changed += 1;
      }
    }
    return changed;
  }

  /** Applies an already-validated edit payload to the cached chart data for sync reads. */
  private applyChartEditsToCache(index: number, edits: ChartEditsInput): void {
    const data = this.chartDataCache.get(index);
    if (!data || data.ok !== true) return;
    const next: ChartDataResult = { ...data };
    if (edits.kind) {
      next.kind = edits.kind;
      next.plot = edits.kind === 'column' || edits.kind === 'bar' ? 'bar' : edits.kind;
    }
    if (edits.labels) next.labels = edits.labels.map(String);
    next.series = edits.series.map((incoming, i) => {
      const old = data.series?.[i];
      return {
        name: incoming.name !== undefined ? incoming.name : (old?.name ?? null),
        values: incoming.values.map(String),
      };
    });
    this.chartDataCache.set(index, next);
  }

  private storeControlLayout(pageIndex: number, raw: unknown): void {
    if (!Array.isArray(raw)) return;
    const controls: ControlLayoutItem[] = [];
    for (const entry of raw) {
      if (!isRecord(entry)) continue;
      const type = entry.type;
      if (
        typeof type !== 'string'
        || !['table', 'image', 'shape', 'equation', 'group', 'line', 'ole'].includes(type)
      ) continue;
      const x = entry.x;
      const y = entry.y;
      const w = entry.w;
      const h = entry.h;
      if (![x, y, w, h].every((v) => typeof v === 'number' && Number.isFinite(v))) continue;
      const control: ControlLayoutItem = {
        type: type as ControlLayoutItem['type'],
        x: x as number,
        y: y as number,
        w: w as number,
        h: h as number,
      };
      if (typeof entry.objectKind === 'string' && entry.objectKind.length <= 32) {
        control.objectKind = entry.objectKind;
      }
      const secIdx = entry.secIdx;
      if (typeof secIdx === 'number' && Number.isInteger(secIdx)) control.secIdx = secIdx;
      const paraIdx = entry.paraIdx;
      if (typeof paraIdx === 'number' && Number.isInteger(paraIdx)) control.paraIdx = paraIdx;
      const controlIdx = entry.controlIdx;
      if (typeof controlIdx === 'number' && Number.isInteger(controlIdx)) control.controlIdx = controlIdx;
      for (const key of ['x1', 'y1', 'x2', 'y2'] as const) {
        const value = entry[key];
        if (typeof value === 'number' && Number.isFinite(value)) control[key] = value;
      }
      const plane = entry.plane;
      if (typeof plane === 'number' && Number.isInteger(plane)) control.plane = plane;
      const zOrder = entry.zOrder;
      if (typeof zOrder === 'number' && Number.isInteger(zOrder)) control.zOrder = zOrder;
      const stableIndex = entry.stableIndex;
      if (Array.isArray(stableIndex) && stableIndex.every((v) => typeof v === 'number' && Number.isInteger(v))) {
        control.stableIndex = stableIndex as number[];
      }
      const wrap = entry.wrap;
      if (typeof wrap === 'string') control.wrap = wrap;
      const missing = entry.missing;
      if (typeof missing === 'boolean') control.missing = missing;
      for (const key of ['cellIdx', 'cellParaIdx', 'outerTableControlIdx'] as const) {
        const value = entry[key];
        if (typeof value === 'number' && Number.isInteger(value)) control[key] = value;
      }
      if (Array.isArray(entry.cellPath)) {
        const path: NonNullable<ControlLayoutItem['cellPath']> = [];
        for (const segment of entry.cellPath) {
          if (!isRecord(segment)) continue;
          const controlIdx = segment.controlIdx ?? segment.controlIndex;
          const cellIdx = segment.cellIdx ?? segment.cellIndex;
          const cellParaIdx = segment.cellParaIdx ?? segment.cellParaIndex;
          if (
            typeof controlIdx === 'number' && Number.isInteger(controlIdx)
            && typeof cellIdx === 'number' && Number.isInteger(cellIdx)
            && typeof cellParaIdx === 'number' && Number.isInteger(cellParaIdx)
          ) {
            path.push({ controlIdx, cellIdx, cellParaIdx });
          }
        }
        if (path.length === entry.cellPath.length) control.cellPath = path;
      }
      if (isRecord(entry.noteRef)) {
        const note = entry.noteRef;
        if (
          (note.kind === 'footnote' || note.kind === 'endnote')
          && [note.sectionIdx, note.paraIdx, note.controlIdx, note.noteParaIdx, note.innerControlIdx]
            .every((value) => typeof value === 'number' && Number.isInteger(value) && (value as number) >= 0)
        ) {
          control.noteRef = {
            kind: note.kind,
            sectionIdx: note.sectionIdx as number,
            paraIdx: note.paraIdx as number,
            controlIdx: note.controlIdx as number,
            noteParaIdx: note.noteParaIdx as number,
            innerControlIdx: note.innerControlIdx as number,
            ...(typeof note.objectType === 'string' && note.objectType.length <= 32
              ? { objectType: note.objectType }
              : {}),
          };
        }
      }
      if (isRecord(entry.headerFooter)) {
        const hf = entry.headerFooter;
        if (
          (hf.kind === 'header' || hf.kind === 'footer')
          && typeof hf.outerParaIdx === 'number' && Number.isInteger(hf.outerParaIdx)
          && typeof hf.outerControlIdx === 'number' && Number.isInteger(hf.outerControlIdx)
        ) {
          control.headerFooter = {
            kind: hf.kind,
            outerParaIdx: hf.outerParaIdx,
            outerControlIdx: hf.outerControlIdx,
          };
        }
      }
      if (Array.isArray(entry.chartContainer)) {
        const container: NonNullable<ControlLayoutItem['chartContainer']> = [];
        for (const step of entry.chartContainer) {
          if (!isRecord(step)) continue;
          const kind = step.kind;
          if (
            kind !== 'textbox' && kind !== 'header' && kind !== 'footer'
            && kind !== 'footnote' && kind !== 'endnote' && kind !== 'tableCell'
          ) continue;
          if (
            typeof step.control !== 'number' || !Number.isInteger(step.control)
            || typeof step.paragraph !== 'number' || !Number.isInteger(step.paragraph)
          ) continue;
          const item: NonNullable<ControlLayoutItem['chartContainer']>[number] = {
            kind,
            control: step.control,
            paragraph: step.paragraph,
          };
          if (typeof step.cell === 'number' && Number.isInteger(step.cell)) item.cell = step.cell;
          container.push(item);
        }
        if (container.length === entry.chartContainer.length) control.chartContainer = container;
      }
      controls.push(control);
    }
    if (this.controlLayoutCache.size >= PAGE_TREE_CACHE_LIMIT && !this.controlLayoutCache.has(pageIndex)) {
      const oldest = this.controlLayoutCache.keys().next().value;
      if (oldest !== undefined) this.controlLayoutCache.delete(oldest);
    }
    this.controlLayoutCache.set(pageIndex, controls);
  }

  private storeLayerTree(pageIndex: number, rawTree: unknown, revision = this._revision): void {
    if (!isHwp2xLayerTree(rawTree)) return;
    const cachedRev = this.pageTreeRevisions.get(pageIndex);
    if (cachedRev !== undefined && revision < cachedRev) return;
    if (this.pageTreeCache.size >= PAGE_TREE_CACHE_LIMIT && !this.pageTreeCache.has(pageIndex)) {
      const oldest = this.pageTreeCache.keys().next().value;
      if (oldest !== undefined) {
        this.pageTreeCache.delete(oldest);
        this.pageTreeRevisions.delete(oldest);
      }
    }
    this.pageTreeCache.set(pageIndex, rawTree);
    this.pageTreeRevisions.set(pageIndex, revision);
    if (this._pageInfos[pageIndex]) {
      const w = rawTree.widthPx || DEFAULT_PAGE_WIDTH_PX;
      const h = rawTree.heightPx || DEFAULT_PAGE_HEIGHT_PX;
      this._pageInfos[pageIndex].width = w;
      this._pageInfos[pageIndex].height = h;
      this._pageInfos[pageIndex].bodyRight = Math.max(DEFAULT_MARGIN_SIDE_PX + 100, w - DEFAULT_MARGIN_SIDE_PX);
    }
  }

  private hydrateEditorCache(raw: unknown): void {
    if (!isRecord(raw)) return;
    this._cacheTruncated = Boolean(raw.truncated);
    this.tailParaCache.clear();
    this.inFlightTailParas.clear();
    if (Array.isArray(raw.sections)) {
      const nextSections: CachedSection[] = [];
      for (const rawSec of raw.sections) {
        if (!isRecord(rawSec)) continue;
        const rawParas = Array.isArray(rawSec.paragraphs) ? rawSec.paragraphs : [];
        const paragraphs: CachedParagraph[] = [];
        for (const rp of rawParas) {
          if (!isRecord(rp)) continue;
          const controls = Array.isArray(rp.controls)
            ? rp.controls.filter((c): c is Record<string, unknown> => isRecord(c))
            : [];
          const { props, styleId } = parseParaPropsRecord(isRecord(rp.paraProps) ? rp.paraProps : {});
          this.paraShapePropsById.set(props.paraShapeId ?? 0, props);
          const tables = new Map<number, CachedTable>();
          if (Array.isArray(rp.tables)) {
            for (const rt of rp.tables) {
              const table = hydrateCachedTable(rt);
              if (table) tables.set(table.tableIndex, table);
            }
          }
          paragraphs.push({
            text: strOr(rp.text, ''),
            controls,
            paraProps: props,
            styleId,
            tables,
          });
        }
        nextSections.push({
          totalParagraphs: numOr(rawSec.totalParagraphs, paragraphs.length),
          paragraphs,
        });
      }
      this._sections = nextSections;
    }
    this.rebuildFieldsFromCache();
    if (isRecord(raw.columnDefs)) {
      this.columnDefs.clear();
      for (const [k, v] of Object.entries(raw.columnDefs)) {
        if (isRecord(v)) this.columnDefs.set(k, v);
      }
    }
    if (isRecord(raw.pageNumberPositions)) {
      this.pageNumberBySection.clear();
      for (const [k, v] of Object.entries(raw.pageNumberPositions)) {
        const sec = Number(k);
        if (!Number.isInteger(sec) || !isRecord(v)) continue;
        this.pageNumberBySection.set(sec, {
          position: numOr(v.position_code, 0),
          format: numOr(v.format_code, 0),
          dash: boolOr(v.dash, false),
          startNumber: numOr(v.start_number, 1),
        });
      }
    }
    if (isRecord(raw.headerFooters)) {
      this.headerFooterBySection.clear();
      for (const [k, v] of Object.entries(raw.headerFooters)) {
        const sec = Number(k);
        if (Number.isInteger(sec) && isRecord(v)) this.headerFooterBySection.set(sec, v);
      }
    }
    if (Array.isArray(raw.outline)) {
      this._outline = raw.outline;
    }
  }

  /** Rebuilds the document-order field list from the enriched paragraph control cache. */
  private rebuildFieldsFromCache(): void {
    const fields: Array<Record<string, unknown>> = [];
    const sortKeys: number[][] = [];
    let ordinal = 0;
    const pushField = (
      control: Record<string, unknown>,
      sectionIndex: number,
      paraIndex: number,
      path: Array<Record<string, number>>,
      sortKey: number[],
    ): void => {
      ordinal += 1;
      const rawKind = strOr(control.field_kind, '');
      const fieldType = rawKind === 'click_here'
        ? 'clickhere'
        : rawKind.toLowerCase() === 'path'
          ? 'path'
          : rawKind.toLowerCase();
      const start = typeof control.charStart === 'number'
        ? control.charStart
        : numOr(control.char_offset, 0);
      const end = typeof control.charEnd === 'number'
        ? control.charEnd
        : start + Array.from(strOr(control.text, '')).length;
      const guide = strOr(control.guide, '');
      const name = strOr(control.name, '');
      fields.push({
        fieldId: numOr(control.fieldId, ordinal),
        fieldType,
        name,
        command: strOr(control.command, ''),
        value: strOr(control.text, ''),
        text: strOr(control.text, ''),
        guide,
        guideName: guide || name,
        memo: strOr(control.memo, ''),
        editableInForm: control.editable !== false,
        isGuide: control.isGuide === true,
        uri: strOr(control.uri, ''),
        ...(typeof control.bookmark === 'string' ? { bookmark: control.bookmark } : {}),
        location: { sectionIndex, paraIndex, path },
        startOffset: start,
        length: Math.max(0, end - start),
        startCharIdx: start,
        endCharIdx: end,
      });
      sortKeys.push(sortKey);
    };
    const collectFields = (
      controls: Array<Record<string, unknown>>,
      tables: Map<number, CachedTable> | undefined,
      path: Array<Record<string, number>>,
      sortPrefix: number[],
      sectionIndex: number,
      paraIndex: number,
    ): void => {
      for (const control of controls) {
        if (control.kind === 'field') {
          const start = typeof control.charStart === 'number'
            ? control.charStart
            : numOr(control.char_offset, 0);
          pushField(control, sectionIndex, paraIndex, path, [...sortPrefix, start]);
          continue;
        }
        if (control.kind !== 'table') continue;
        const tableIndex = numOr(control.table_index, 0);
        const table = tables?.get(tableIndex);
        if (!table) continue;
        const tableOffset = numOr(control.char_offset, 0);
        const cols = Math.max(1, table.colCount);
        for (let row = 0; row < table.rowCount; row += 1) {
          for (let col = 0; col < cols; col += 1) {
            const cell = table.cells.get(`${row}:${col}`);
            if (!cell) continue;
            const cellIndex = row * cols + col;
            for (let cp = 0; cp < cell.paragraphs.length; cp += 1) {
              const step = { controlIndex: tableIndex, cellIndex, cellParaIndex: cp };
              collectFields(
                cell.paragraphControls[cp] ?? [],
                cell.paragraphTables?.[cp],
                [...path, step],
                [...sortPrefix, tableOffset, 1, tableIndex, cellIndex, cp],
                sectionIndex,
                paraIndex,
              );
            }
          }
        }
      }
    };
    for (let s = 0; s < this._sections.length; s += 1) {
      const paragraphs = this._sections[s]?.paragraphs ?? [];
      for (let p = 0; p < paragraphs.length; p += 1) {
        const paragraph = paragraphs[p];
        if (!paragraph) continue;
        collectFields(paragraph.controls, paragraph.tables, [], [s, p], s, p);
      }
    }
    this._fields = fields;
    this._fieldSortKeys = sortKeys;
  }

  private cachedParagraph(sec: number, para: number): CachedParagraph | null {
    if (!Number.isInteger(sec) || !Number.isInteger(para) || sec < 0 || para < 0) return null;
    return this._sections[sec]?.paragraphs[para] ?? null;
  }

  private cachedFieldById(fieldId: number): Record<string, unknown> | null {
    for (let s = 0; s < this._sections.length; s += 1) {
      const paragraphs = this._sections[s]?.paragraphs ?? [];
      for (let p = 0; p < paragraphs.length; p += 1) {
        for (const control of paragraphs[p]?.controls ?? []) {
          if (control.kind !== 'field') continue;
          if (numOr(control.fieldId, 0) === fieldId) return control;
        }
      }
    }
    return null;
  }

  private predictFieldIdAt(section: number, para: number, charOffset: number): number {
    const target = [section, para, charOffset];
    let count = 0;
    for (const key of this._fieldSortKeys) {
      if (compareNumericKeys(key, target) < 0) count += 1;
    }
    return count + 1;
  }

  private predictFieldIdAtCell(
    section: number,
    para: number,
    cellPath: NormalizedCellStep[],
    charOffset: number,
  ): number {
    if (cellPath.length === 0) return this.predictFieldIdAt(section, para, charOffset);
    const body = this.cachedParagraph(section, para);
    if (!body) return 1;
    let count = 0;
    let done = false;
    const stepEquals = (a: NormalizedCellStep, b: NormalizedCellStep): boolean =>
      a.controlIndex === b.controlIndex && a.cellIndex === b.cellIndex && a.cellParaIndex === b.cellParaIndex;
    const pathPrefixMatches = (path: NormalizedCellStep[], target: NormalizedCellStep[]): boolean =>
      path.length <= target.length && path.every((step, i) => stepEquals(step, target[i]));
    const visit = (
      controls: Array<Record<string, unknown>>,
      tables: Map<number, CachedTable> | undefined,
      path: NormalizedCellStep[],
    ): void => {
      if (done) return;
      const isTargetParagraph = path.length === cellPath.length && pathPrefixMatches(path, cellPath);
      for (const control of controls) {
        if (done) return;
        const kind = strOr(control.kind, '');
        if (kind === 'field') {
          const start = typeof control.charStart === 'number'
            ? control.charStart
            : numOr(control.char_offset, 0);
          if (isTargetParagraph && start >= charOffset) {
            done = true;
            return;
          }
          count += 1;
        } else if (kind === 'table') {
          const tableIndex = numOr(control.table_index, 0);
          const table = tables?.get(tableIndex);
          if (!table) continue;
          const cols = Math.max(1, table.colCount);
          const rows = Math.max(1, table.rowCount);
          for (let r = 0; r < rows && !done; r += 1) {
            for (let c = 0; c < cols && !done; c += 1) {
              const cell = table.cells.get(`${r}:${c}`);
              if (!cell) continue;
              const cellIndex = r * cols + c;
              for (let cp = 0; cp < cell.paragraphs.length && !done; cp += 1) {
                const step: NormalizedCellStep = {
                  controlIndex: tableIndex,
                  cellIndex,
                  cellParaIndex: cp,
                };
                const childPath = [...path, step];
                if (!pathPrefixMatches(childPath, cellPath) && path.length === 0) {
                  // Target is outside this table only when the first path step differs.
                  if (cellPath[0] && cellPath[0].controlIndex !== tableIndex) {
                    // Count every field in this unrelated table (document order).
                    visit(cell.paragraphControls[cp] ?? [], cell.paragraphTables?.[cp], childPath);
                    continue;
                  }
                }
                visit(cell.paragraphControls[cp] ?? [], cell.paragraphTables?.[cp], childPath);
              }
            }
          }
        }
      }
    };
    visit(body.controls, body.tables, []);
    return count + 1;
  }

  /** Resolves an arbitrary-depth cell path to its target cell paragraph. */
  private resolveCellPathContext(
    sec: number,
    para: number,
    cellPath: NormalizedCellStep[],
  ): {
    text: string;
    controls: Array<Record<string, unknown>>;
    tables: Map<number, CachedTable>;
    cell: CachedCell;
    step: NormalizedCellStep;
  } | null {
    if (cellPath.length === 0) return null;
    const paragraph = this.cachedParagraph(sec, para);
    if (!paragraph) return null;
    let tables: Map<number, CachedTable> | undefined = paragraph.tables;
    for (let i = 0; i < cellPath.length; i += 1) {
      const step = cellPath[i];
      const table = tables?.get(step.controlIndex);
      if (!table) return null;
      const cols = Math.max(1, table.colCount);
      const row = Math.floor(step.cellIndex / cols);
      const col = step.cellIndex % cols;
      const cell = table.cells.get(`${row}:${col}`);
      if (!cell) return null;
      if (i === cellPath.length - 1) {
        return {
          text: cell.paragraphs[step.cellParaIndex] ?? '',
          controls: cell.paragraphControls[step.cellParaIndex] ?? [],
          tables: cell.paragraphTables?.[step.cellParaIndex] ?? new Map(),
          cell,
          step,
        };
      }
      tables = cell.paragraphTables?.[step.cellParaIndex];
    }
    return null;
  }

  /** Resolves the nested table addressed by the last step of a cell path. */
  private cachedTableForPath(
    sec: number,
    para: number,
    cellPath: NormalizedCellStep[],
  ): CachedTable | null {
    if (cellPath.length === 0) return null;
    const paragraph = this.cachedParagraph(sec, para);
    if (!paragraph) return null;
    let tables: Map<number, CachedTable> | undefined = paragraph.tables;
    for (let i = 0; i < cellPath.length - 1; i += 1) {
      const step = cellPath[i];
      const table = tables?.get(step.controlIndex);
      if (!table) return null;
      const cols = Math.max(1, table.colCount);
      const row = Math.floor(step.cellIndex / cols);
      const col = step.cellIndex % cols;
      const cell = table.cells.get(`${row}:${col}`);
      if (!cell) return null;
      tables = cell.paragraphTables?.[step.cellParaIndex];
    }
    return tables?.get(cellPath[cellPath.length - 1].controlIndex) ?? null;
  }

  private cachedCellParagraphAt(
    sec: number,
    para: number,
    cellPath: NormalizedCellStep[],
  ): { text: string; controls: Array<Record<string, unknown>> } | null {
    const resolved = this.resolveCellPathContext(sec, para, cellPath);
    if (!resolved) return null;
    return { text: resolved.text, controls: resolved.controls };
  }

  private pictureControlAt(sec: number, para: number, ci: number): Record<string, unknown> | null {
    const paragraph = this.cachedParagraph(sec, para);
    if (!paragraph) return null;
    const pictures = paragraph.controls.filter((c) => c.kind === 'picture' || c.kind === 'emf');
    return pictures[ci] ?? null;
  }

  private shapeControlAt(sec: number, para: number, ci: number): Record<string, unknown> | null {
    const paragraph = this.cachedParagraph(sec, para);
    if (!paragraph) return null;
    const shapes = paragraph.controls.filter((c) => c.kind === 'shape');
    if (ci < shapes.length) return shapes[ci];
    const textboxes = paragraph.controls.filter((c) => c.kind === 'textbox');
    return textboxes[ci - shapes.length] ?? null;
  }

  private hydrateMemos(rawMemos: unknown, rawShapes: unknown, rawNextMemoId: unknown): void {
    const next: MemoInfo[] = [];
    if (Array.isArray(rawMemos)) {
      for (const item of rawMemos) {
        if (!isRecord(item)) continue;
        const id = numOr(item.id, 0);
        if (!Number.isSafeInteger(id) || id <= 0) continue;
        const sectionIndex = numOr(item.sectionIndex, 0);
        const paraIndex = item.paraIndex === null || item.paraIndex === undefined ? null : numOr(item.paraIndex, 0);
        const startCharIdx = item.startCharIdx === null || item.startCharIdx === undefined ? null : numOr(item.startCharIdx, 0);
        const endCharIdx = item.endCharIdx === null || item.endCharIdx === undefined ? null : numOr(item.endCharIdx, 0);
        next.push({
          id,
          index: numOr(item.index, next.length),
          parentId: item.parentId === null || item.parentId === undefined ? null : numOr(item.parentId, 0),
          author: strOr(item.author, ''),
          date: typeof item.date === 'string' && item.date ? item.date : null,
          text: strOr(item.text, ''),
          page: numOr(item.page, 0),
          editable: boolOr(item.editable, true),
          readOnlyReason: typeof item.readOnlyReason === 'string' ? item.readOnlyReason : null,
          sectionIndex,
          paraIndex,
          startCharIdx,
          endCharIdx,
          path: Array.isArray(item.path) ? item.path as MemoAnchor['path'] : null,
        });
      }
    }
    const shapes: MemoShapeInfo[] = [];
    if (Array.isArray(rawShapes)) {
      for (const item of rawShapes) shapes.push(normalizeMemoShape(item));
    }
    this._memos = next;
    this._memoShapes = shapes.length > 0 ? shapes : [{ ...DEFAULT_MEMO_SHAPE }];
    const maxId = next.reduce((max, memo) => Math.max(max, memo.id), 0);
    const serverNext = typeof rawNextMemoId === 'number' && Number.isSafeInteger(rawNextMemoId) && rawNextMemoId > 0
      ? rawNextMemoId
      : maxId + 1;
    this._nextMemoId = Math.max(1, serverNext);
    this.onMemosChanged?.();
  }

  private hydrateSnapshot(snapshot: Record<string, unknown>): void {
    this.hydrateInfo(snapshot.docInfo);
    this.hydrateStyles(snapshot.styles);
    this._sectionCount = numOr(snapshot.sectionCount, 1);
    this._pageCount = numOr(snapshot.pageCount, 1);
    this._paraCounts = Array.isArray(snapshot.paraCounts)
      ? snapshot.paraCounts.map((n) => numOr(n, 0))
      : [];
    this._rawSourceFormat = strOr(snapshot.sourceFormat, 'hwp');
    this._sourceFormat = normalizeFormatName(this._rawSourceFormat);
    this._isDistribution = boolOr(snapshot.isDistribution, false);
    this._isPasswordProtected = boolOr(snapshot.isPasswordProtected, false);
    this._passwordSet = boolOr(snapshot.passwordSet, false);
    this._requiresPasswordForSave = boolOr(snapshot.requiresPasswordForSave, false);
    this._securityLevel = snapshot.securityLevel === 'normal' ? 'normal' : 'high';
    this._canUndo = boolOr(snapshot.canUndo, false);
    this._canRedo = boolOr(snapshot.canRedo, false);
    const snapRev = numOr(snapshot.revision, 0);
    this._rustRevision = snapRev;
    this._revision = snapRev;
    this._documentDigest = typeof snapshot.docDigest === 'string' ? snapshot.docDigest : null;
    this.hydratePageInfos(snapshot.pageInfos, this._pageCount);
    this.pageTreeCache.clear();
    this.controlLayoutCache.clear();
    this.chartDataCache.clear();
    this.hydrateCharts(snapshot.charts);
    this.inFlightPageTrees.clear();
    this.caretRectCache.clear();
    this.selectionRectCache.clear();
    if (isRecord(snapshot.initialLayerTrees)) {
      for (const [k, v] of Object.entries(snapshot.initialLayerTrees)) {
        const idx = Number(k);
        if (Number.isInteger(idx)) this.storeLayerTree(idx, v);
      }
    }
    if (isRecord(snapshot.initialControlLayouts)) {
      for (const [k, v] of Object.entries(snapshot.initialControlLayouts)) {
        const idx = Number(k);
        if (Number.isInteger(idx)) this.storeControlLayout(idx, v);
      }
    }
    if (Array.isArray(snapshot.outline)) {
      this._outline = snapshot.outline;
    }
    this.hydrateEditorCache(snapshot.editorCache);
    this.hydrateMemos(snapshot.memos, snapshot.memoShapes, snapshot.nextMemoId);
  }

  private syncRustRevision(nextRev: unknown): number {
    if (typeof nextRev === 'number' && Number.isFinite(nextRev)) {
      if (nextRev !== this._rustRevision) {
        this._rustRevision = nextRev;
        if (this._suppressGenerationBumpDepth === 0) {
          this._documentGeneration += 1;
        }
      }
      this._revision = Math.max(this._revision, nextRev);
    }
    return this._rustRevision;
  }

  /** Runs an ephemeral cosmetic preview without advancing `documentGeneration` (real edits still advance it). */
  async runWithoutDocumentGenerationBump<T>(fn: () => Promise<T>): Promise<T> {
    this._suppressGenerationBumpDepth += 1;
    try {
      return await fn();
    } finally {
      this._suppressGenerationBumpDepth = Math.max(0, this._suppressGenerationBumpDepth - 1);
    }
  }

  private resolveExpectedRustRevision(expectedDocumentGeneration?: number): number | undefined {
    if (expectedDocumentGeneration === undefined) return undefined;
    if (expectedDocumentGeneration !== this._documentGeneration) {
      throw new Error(
        `documentGeneration mismatch: expected ${expectedDocumentGeneration}, actual ${this._documentGeneration}`,
      );
    }
    return this._rustRevision;
  }

  private applyEditTurnDelta(delta: Record<string, unknown>): void {
    this.syncRustRevision(delta.revision);
    if (typeof delta.pageCount === 'number') this._pageCount = delta.pageCount;
    if (typeof delta.sectionCount === 'number') this._sectionCount = delta.sectionCount;
    if (typeof delta.canUndo === 'boolean') this._canUndo = delta.canUndo;
    if (typeof delta.canRedo === 'boolean') this._canRedo = delta.canRedo;
    if (typeof delta.isDistribution === 'boolean') this._isDistribution = delta.isDistribution;
    if (typeof delta.isPasswordProtected === 'boolean') this._isPasswordProtected = delta.isPasswordProtected;
    if (typeof delta.sourceFormat === 'string') {
      this._rawSourceFormat = delta.sourceFormat;
      this._sourceFormat = normalizeFormatName(delta.sourceFormat);
    }
    if (Array.isArray(delta.paraCounts)) {
      this._paraCounts = delta.paraCounts.map((n) => numOr(n, 0));
    }
    if (Array.isArray(delta.pageInfos)) {
      this.hydratePageInfos(delta.pageInfos, this._pageCount);
    } else if (this._pageInfos.length !== this._pageCount) {
      this.hydratePageInfos(this._pageInfos, this._pageCount);
    }
    if (Array.isArray(delta.dirtyPages)) {
      this.pageCacheEpoch += 1;
      for (const p of delta.dirtyPages) {
        if (typeof p === 'number') {
          this.pageTreeCache.delete(p);
          this.controlLayoutCache.delete(p);
          this.pageTreeRevisions.delete(p);
          this.inFlightPageTreeEpochs.delete(p);
        }
      }
    }
    this.tailParaCache.clear();
    this.inFlightTailParas.clear();
    this.chartDataCache.clear();
    if (Array.isArray(delta.charts)) {
      this.hydrateCharts(delta.charts);
    }
    if (isRecord(delta.dirtyLayerTrees)) {
      for (const [k, v] of Object.entries(delta.dirtyLayerTrees)) {
        const idx = Number(k);
        if (Number.isInteger(idx)) this.storeLayerTree(idx, v, this._revision);
      }
    }
    if (isRecord(delta.dirtyControlLayouts)) {
      for (const [k, v] of Object.entries(delta.dirtyControlLayouts)) {
        const idx = Number(k);
        if (Number.isInteger(idx)) this.storeControlLayout(idx, v);
      }
    }
    this.caretRectCache.clear();
    this.selectionRectCache.clear();
    if (isRecord(delta.caretRect) && typeof delta.caretRect.x === 'number' && typeof delta.caretRect.y === 'number') {
      const key = `${this._caretPos.section}:${this._caretPos.para}:${this._caretPos.offset}`;
      this.caretRectCache.set(key, {
        pageIndex: numOr(delta.caretRect.pageIdx, 0),
        x: delta.caretRect.x,
        y: delta.caretRect.y,
        height: typeof delta.caretRect.height === 'number' && delta.caretRect.height > 0 ? delta.caretRect.height : 18,
      });
    }
    if (isRecord(delta.editorCache) && this.pendingOpsCount === 0) {
      this.hydrateEditorCache(delta.editorCache);
    }
    if (Array.isArray(delta.memos)) {
      this.hydrateMemos(delta.memos, delta.memoShapes, delta.nextMemoId);
    }
  }

  private installSession(
    nextSessionId: string,
    snapshot: Record<string, unknown>,
    fileName: string,
    isHwp3: boolean,
  ): void {
    const prevSessionId = this.sessionId;
    this.sessionId = nextSessionId;
    this.doc = this.buildDocAdapter();
    this._fileName = fileName;
    this._currentFileHandle = null;
    this._loadedHwp3 = isHwp3;
    this._sessionGeneration += 1;
    this._documentGeneration += 1;
    this._rustRevision = 0;
    this.queueFailure = null;
    this.needsTailCacheSync = false;
    this._cacheTruncated = false;
    this.pageCacheEpoch += 1;
    this.pageTreeRevisions.clear();
    this.controlLayoutCache.clear();
    this._charts = [];
    this.chartDataCache.clear();
    this.inFlightPageTreeEpochs.clear();
    this.tailParaCache.clear();
    this.inFlightTailParas.clear();
    this.txDepth = 0;
    this.txCommandBuffer = null;
    this.sectionDefs.clear();
    this.paraShapePropsById.clear();
    this.localSnapshots.clear();
    this._caretPos = { section: 0, para: 0, offset: 0 };
    this.images.clear();
    this._memos = [];
    this._memoShapes = [{ ...DEFAULT_MEMO_SHAPE }];
    this._nextMemoId = 1;
    this.hydrateSnapshot(snapshot);
    if (prevSessionId && prevSessionId !== nextSessionId && this.rpc) {
      void this.rpc.invoke({ op: 'close', sessionId: prevSessionId }).catch(() => {});
    }
    this.onFileNameChanged?.(this._fileName);
  }

  async loadDocument(data: Uint8Array, fileName = 'document.hwp'): Promise<DocumentInfo> {
    const { response } = await this.invokeRaw(
      { op: 'openBytes', fileName, initialLayerTreesMax: 4 },
      data,
    );
    const sid = strOr(response.sessionId, '');
    if (!sid || !isRecord(response.snapshot)) {
      throw new Error('HWP 세션 스냅샷을 받지 못했습니다.');
    }
    this.installSession(sid, response.snapshot, fileName, isHwp3Document(data));
    return this.getDocumentInfo();
  }

  async loadDocumentWithPassword(data: Uint8Array, password: string, fileName = 'document.hwp'): Promise<DocumentInfo> {
    const { response } = await this.invokeRaw(
      { op: 'openBytes', password, fileName, initialLayerTreesMax: 4 },
      data,
    );
    const sid = strOr(response.sessionId, '');
    if (!sid || !isRecord(response.snapshot)) {
      throw new Error('HWP 세션 스냅샷을 받지 못했습니다.');
    }
    this.installSession(sid, response.snapshot, fileName, isHwp3Document(data));
    return this.getDocumentInfo();
  }

  async createNewDocument(): Promise<DocumentInfo> {
    const { response } = await this.invokeRaw({
      op: 'createBlank',
      fileName: '새 문서.hwp',
      initialLayerTreesMax: 4,
    });
    const sid = strOr(response.sessionId, '');
    if (!sid || !isRecord(response.snapshot)) {
      throw new Error('새 HWP 세션 스냅샷을 받지 못했습니다.');
    }
    this.installSession(sid, response.snapshot, '새 문서.hwp', false);
    return this.getDocumentInfo();
  }

  releaseDocument(): void {
    const prev = this.sessionId;
    this.sessionId = null;
    this.doc = null;
    this._sessionGeneration += 1;
    this._documentGeneration += 1;
    this._rustRevision = 0;
    this._pageCount = 0;
    this._sectionCount = 0;
    this._paraCounts = [];
    this._sections = [];
    this._cacheTruncated = false;
    this._pageInfos = [];
    this._fields = [];
    this._outline = [];
    this.pageTreeCache.clear();
    this.pageTreeRevisions.clear();
    this.inFlightPageTrees.clear();
    this.inFlightPageTreeEpochs.clear();
    this.pageCacheEpoch += 1;
    this.tailParaCache.clear();
    this.inFlightTailParas.clear();
    this.queueFailure = null;
    this.needsTailCacheSync = false;
    this.caretRectCache.clear();
    this.selectionRectCache.clear();
    this.localSnapshots.clear();
    this.images.clear();
    this.pageNumberBySection.clear();
    this.headerFooterBySection.clear();
    this.columnDefs.clear();
    this.sectionDefs.clear();
    this.paraShapePropsById.clear();
    this._caretPos = { section: 0, para: 0, offset: 0 };
    this._currentFileHandle = null;
    this._requiresPasswordForSave = false;
    this._passwordSet = false;
    this._securityLevel = 'high';
    this._isPasswordProtected = false;
    this._loadedHwp3 = false;
    this._documentDigest = null;
    if (prev && this.rpc) {
      void this.rpc.invoke({ op: 'close', sessionId: prev }).catch(() => {});
    }
  }

  async verifyBytes(data: Uint8Array, password?: string): Promise<{ ok: true; pageCount: number; format: string }> {
    const payload: Record<string, unknown> = { op: 'verifyBytes' };
    if (password !== undefined) payload.password = password;
    const { response } = await this.invokeRaw(payload, data);
    return {
      ok: true,
      pageCount: numOr(response.pageCount, 0),
      format: strOr(response.format ?? response.sourceFormat, 'hwp'),
    };
  }

  async scanThreats(): Promise<{
    riskScore: number;
    threatCount: number;
    findings: unknown[];
    piiMatches: unknown[];
    summary: string;
  }> {
    await this.flushPendingOps();
    const sid = this.requireSessionId();
    const { response } = await this.invokeRaw({ op: 'scanThreats', sessionId: sid });
    const report = isRecord(response.report) ? response.report : {};
    return {
      riskScore: numOr(report.riskScore, 0),
      threatCount: numOr(report.threatCount, 0),
      findings: Array.isArray(report.findings) ? report.findings : [],
      piiMatches: Array.isArray(report.piiMatches) ? report.piiMatches : [],
      summary: strOr(report.summary, ''),
    };
  }

  async runHwpctlAction(action: string, paramsJson?: string): Promise<boolean> {
    await this.flushPendingOps();
    const sid = this.requireSessionId();
    const payload: Record<string, unknown> = {
      op: 'runHwpctlAction',
      sessionId: sid,
      action,
      includeDirtyPagesMax: 4,
      includeCacheSync: true,
      caretPos: { ...this._caretPos },
    };
    if (paramsJson !== undefined) payload.params = paramsJson;
    const { response } = await this.invokeRaw(payload);
    this.applyEditTurnDelta(response);
    this.onViewSyncNeeded?.();
    return response.result === true;
  }

  async getSaveProtection(): Promise<{ passwordProtected: boolean; passwordSet: boolean; securityLevel: 'normal' | 'high' }> {
    await this.flushPendingOps();
    if (!this.sessionId) {
      return { passwordProtected: false, passwordSet: false, securityLevel: this._securityLevel };
    }
    const { response } = await this.invokeRaw({ op: 'getSaveProtection', sessionId: this.sessionId });
    this._passwordSet = boolOr(response.passwordSet, false);
    this._requiresPasswordForSave = boolOr(response.requiresPasswordForSave, false);
    this._isPasswordProtected = boolOr(response.isPasswordProtected, false);
    this._securityLevel = response.securityLevel === 'normal' ? 'normal' : 'high';
    return {
      passwordProtected: this._requiresPasswordForSave,
      passwordSet: this._passwordSet,
      securityLevel: this._securityLevel,
    };
  }

  async setSavePassword(
    password: string,
    currentPassword?: string,
    securityLevel?: 'normal' | 'high',
  ): Promise<{ passwordSet: boolean; requiresPasswordForSave: boolean; isPasswordProtected: boolean; securityLevel: 'normal' | 'high' }> {
    await this.flushPendingOps();
    const sid = this.requireSessionId();
    const payload: Record<string, unknown> = { op: 'setSavePassword', sessionId: sid, password };
    if (currentPassword !== undefined) payload.currentPassword = currentPassword;
    if (securityLevel !== undefined) payload.securityLevel = securityLevel;
    const { response } = await this.invokeRaw(payload);
    this._passwordSet = boolOr(response.passwordSet, true);
    this._requiresPasswordForSave = boolOr(response.requiresPasswordForSave, true);
    this._isPasswordProtected = boolOr(response.isPasswordProtected, true);
    if (response.securityLevel === 'normal' || response.securityLevel === 'high') {
      this._securityLevel = response.securityLevel;
    }
    return {
      passwordSet: this._passwordSet,
      requiresPasswordForSave: this._requiresPasswordForSave,
      isPasswordProtected: this._isPasswordProtected,
      securityLevel: this._securityLevel,
    };
  }

  async clearSavePassword(
    currentPassword?: string,
  ): Promise<{ passwordSet: boolean; requiresPasswordForSave: boolean; isPasswordProtected: boolean; securityLevel: 'normal' | 'high' }> {
    await this.flushPendingOps();
    const sid = this.requireSessionId();
    const payload: Record<string, unknown> = { op: 'clearSavePassword', sessionId: sid };
    if (currentPassword !== undefined) payload.currentPassword = currentPassword;
    const { response } = await this.invokeRaw(payload);
    this._passwordSet = boolOr(response.passwordSet, false);
    this._requiresPasswordForSave = boolOr(response.requiresPasswordForSave, false);
    this._isPasswordProtected = boolOr(response.isPasswordProtected, false);
    if (response.securityLevel === 'normal' || response.securityLevel === 'high') {
      this._securityLevel = response.securityLevel;
    }
    return {
      passwordSet: this._passwordSet,
      requiresPasswordForSave: this._requiresPasswordForSave,
      isPasswordProtected: this._isPasswordProtected,
      securityLevel: this._securityLevel,
    };
  }

  async exportHwpProtected(): Promise<Uint8Array> {
    this.onBeforeExport?.();
    await this.flushPendingOps();
    const sid = this.requireSessionId();
    const { bytes } = await this.invokeRaw({ op: 'exportHwpProtected', sessionId: sid });
    if (!bytes) throw new Error('암호 문서를 만들지 못했습니다.');
    return bytes;
  }

  async exportHwpxProtected(): Promise<Uint8Array> {
    this.onBeforeExport?.();
    await this.flushPendingOps();
    const sid = this.requireSessionId();
    const { bytes } = await this.invokeRaw({ op: 'exportHwpxProtected', sessionId: sid });
    if (!bytes) throw new Error('암호 문서를 만들지 못했습니다.');
    return bytes;
  }

  async verifyProtectedBytes(data: Uint8Array): Promise<{ ok: true; pageCount: number; format: string }> {
    await this.flushPendingOps();
    const sid = this.requireSessionId();
    const { response } = await this.invokeRaw({ op: 'verifyProtectedBytes', sessionId: sid }, data);
    return {
      ok: true,
      pageCount: numOr(response.pageCount, 0),
      format: strOr(response.format ?? response.sourceFormat, 'hwp'),
    };
  }

  async prefetchCaretRect(section: number, para: number, offset: number): Promise<CursorRect | null> {
    await this.flushPendingOps();
    if (!this.sessionId || !this.rpc) return null;
    const key = `${section}:${para}:${offset}`;
    const existing = this.caretRectCache.get(key);
    if (existing) return existing;
    try {
      const { response } = await this.invokeRaw({
        op: 'getCaretRect',
        sessionId: this.sessionId,
        section,
        para,
        offset,
      });
      const r = isRecord(response.rect) ? response.rect : null;
      if (r && typeof r.x === 'number' && typeof r.y === 'number') {
        const rect: CursorRect = {
          pageIndex: numOr(r.pageIdx, 0),
          x: r.x,
          y: r.y,
          height: typeof r.height === 'number' && r.height > 0 ? r.height : 18,
        };
        this.caretRectCache.set(key, rect);
        return rect;
      }
    } catch {
      /* fallback to layer tree */
    }
    return null;
  }

  async prefetchSelectionRects(
    section: number,
    startPara: number,
    startOffset: number,
    endPara: number,
    endOffset: number,
  ): Promise<SelectionRect[]> {
    await this.flushPendingOps();
    if (!this.sessionId || !this.rpc) return [];
    const key = `${section}:${startPara}:${startOffset}:${endPara}:${endOffset}`;
    const existing = this.selectionRectCache.get(key);
    if (existing) return existing;
    try {
      const { response } = await this.invokeRaw({
        op: 'selectionRects',
        sessionId: this.sessionId,
        s1: section, p1: startPara, o1: startOffset,
        s2: section, p2: endPara, o2: endOffset,
      });
      const out: SelectionRect[] = [];
      if (Array.isArray(response.rects)) {
        for (const r of response.rects) {
          if (isRecord(r) && typeof r.x === 'number' && typeof r.y === 'number' && typeof r.width === 'number' && typeof r.height === 'number') {
            out.push({ pageIndex: numOr(r.pageIdx, 0), x: r.x, y: r.y, width: r.width, height: r.height });
          }
        }
      }
      this.selectionRectCache.set(key, out);
      return out;
    } catch {
      return [];
    }
  }

  async refreshEditorCache(): Promise<void> {
    await this.flushPendingOps();
    if (!this.sessionId || !this.rpc) return;
    const { response } = await this.invokeRaw({ op: 'getEditorCache', sessionId: this.sessionId });
    if (isRecord(response.editorCache)) {
      this.hydrateEditorCache(response.editorCache);
    }
  }

  async ensureParagraphsCached(section: number, start: number, count: number): Promise<void> {
    await this.flushPendingOps();
    const sec = this._sections[section];
    if (sec && sec.paragraphs.length >= Math.min(sec.totalParagraphs, start + count)) return;
    if (!this.sessionId || !this.rpc) return;
    const { response } = await this.invokeRaw({
      op: 'readParagraphRange',
      sessionId: this.sessionId,
      section,
      start,
      count,
    });
    if (!Array.isArray(response.paragraphs)) return;
    while (this._sections.length <= section) {
      this._sections.push({ totalParagraphs: 0, paragraphs: [] });
    }
    const targetSec = this._sections[section];
    targetSec.totalParagraphs = Math.max(targetSec.totalParagraphs, numOr(response.total, start + response.paragraphs.length));
    for (let i = 0; i < response.paragraphs.length; i += 1) {
      const idx = start + i;
      const item = response.paragraphs[i];
      const text = typeof item === 'string' ? item : isRecord(item) ? strOr(item.text, '') : '';
      while (targetSec.paragraphs.length <= idx) {
        targetSec.paragraphs.push({ text: '', controls: [], paraProps: defaultParaProperties(), styleId: 0, tables: new Map() });
      }
      targetSec.paragraphs[idx].text = text;
    }
  }

  async readParagraphRangeAsync(params: {
    startIndex?: number;
    cursor?: string;
    count?: number;
    maxBytes?: number;
    expectedDocumentGeneration?: number;
  }): Promise<Record<string, unknown>> {
    await this.flushPendingOps();
    const sid = this.requireSessionId();
    const expectedRustRev = this.resolveExpectedRustRevision(params.expectedDocumentGeneration);
    const req: Record<string, unknown> = {
      op: 'readParagraphRangeCursor',
      sessionId: sid,
      count: params.count ?? 200,
    };
    if (params.cursor !== undefined) req.cursor = params.cursor;
    else if (params.startIndex !== undefined) req.startIndex = params.startIndex;
    if (params.maxBytes !== undefined) req.maxBytes = params.maxBytes;
    if (expectedRustRev !== undefined) {
      req.expectedDocumentGeneration = expectedRustRev;
    }
    const { response } = await this.invokeRaw(req);
    const rustGen = this.syncRustRevision(response.documentGeneration);
    return {
      ...response,
      documentGeneration: this._documentGeneration,
      revision: rustGen,
    };
  }

  async readTableRowsAsync(params: {
    section?: number;
    para?: number;
    index?: number;
    tableIndex?: number;
    controlIndex?: number;
    startRow?: number;
    rowCount?: number;
    cursor?: string;
    maxBytes?: number;
    expectedDocumentGeneration?: number;
  }): Promise<Record<string, unknown>> {
    await this.flushPendingOps();
    const sid = this.requireSessionId();
    const expectedRustRev = this.resolveExpectedRustRevision(params.expectedDocumentGeneration);
    const req: Record<string, unknown> = {
      op: 'readTableRows',
      sessionId: sid,
      tableIndex: params.tableIndex ?? params.controlIndex ?? 0,
    };
    if (params.section !== undefined && params.para !== undefined) {
      req.section = params.section;
      req.para = params.para;
    } else if (params.index !== undefined) {
      req.index = params.index;
    }
    if (params.cursor !== undefined) req.cursor = params.cursor;
    else if (params.startRow !== undefined) req.startRow = params.startRow;
    if (params.rowCount !== undefined) req.rowCount = params.rowCount;
    if (params.maxBytes !== undefined) req.maxBytes = params.maxBytes;
    if (expectedRustRev !== undefined) {
      req.expectedDocumentGeneration = expectedRustRev;
    }
    const { response } = await this.invokeRaw(req);
    const rustGen = this.syncRustRevision(response.documentGeneration);
    return {
      ...response,
      documentGeneration: this._documentGeneration,
      revision: rustGen,
    };
  }

  async patchTableRowsAsync(params: {
    section?: number;
    para?: number;
    index?: number;
    tableIndex?: number;
    controlIndex?: number;
    rows: Array<{ row: number; startCol?: number; cells: string[] }>;
    preserveMultiPageLayout?: boolean;
    treatAsChar?: boolean;
    repeatHeader?: boolean;
    pageBreak?: 'None' | 'Cell' | 'Table' | number;
    expectedDocumentGeneration?: number;
  }): Promise<Record<string, unknown>> {
    await this.flushPendingOps();
    const sid = this.requireSessionId();
    const expectedRustRev = this.resolveExpectedRustRevision(params.expectedDocumentGeneration);
    const req: Record<string, unknown> = {
      op: 'patchTableRows',
      sessionId: sid,
      tableIndex: params.tableIndex ?? params.controlIndex ?? 0,
      rows: params.rows,
      preserveMultiPageLayout: params.preserveMultiPageLayout !== false,
      includeDirtyPagesMax: 4,
      includeCacheSync: true,
      caretPos: { ...this._caretPos },
    };
    if (params.section !== undefined && params.para !== undefined) {
      req.section = params.section;
      req.para = params.para;
    } else if (params.index !== undefined) {
      req.index = params.index;
    }
    if (params.treatAsChar !== undefined) req.treatAsChar = params.treatAsChar;
    if (params.repeatHeader !== undefined) req.repeatHeader = params.repeatHeader;
    if (params.pageBreak !== undefined) req.pageBreak = params.pageBreak;
    if (expectedRustRev !== undefined) {
      req.expectedDocumentGeneration = expectedRustRev;
    }
    const { response } = await this.invokeRaw(req);
    this.applyEditTurnDelta(response);
    this.onViewSyncNeeded?.();
    const resultObj = isRecord(response.result) ? response.result : {};
    return {
      ...resultObj,
      ok: true,
      documentGeneration: this._documentGeneration,
      revision: this._rustRevision,
    };
  }

  async readDocumentOutlineAsync(params?: {
    maxItems?: number;
    maxBytes?: number;
  }): Promise<Record<string, unknown>> {
    await this.flushPendingOps();
    const sid = this.requireSessionId();
    const req: Record<string, unknown> = {
      op: 'readDocumentOutline',
      sessionId: sid,
    };
    if (params?.maxItems !== undefined) req.maxItems = params.maxItems;
    if (params?.maxBytes !== undefined) req.maxBytes = params.maxBytes;
    const { response } = await this.invokeRaw(req);
    const rustGen = this.syncRustRevision(response.documentGeneration);
    return {
      ...response,
      documentGeneration: this._documentGeneration,
      revision: rustGen,
    };
  }

  async getTablePropertiesAsync(
    sectionIndex: number,
    parentPara: number,
    controlIndex: number,
  ): Promise<TableProperties> {
    await this.flushPendingOps();
    const sid = this.requireSessionId();
    const { response } = await this.invokeRaw({
      op: 'getTableProperties',
      sessionId: sid,
      section: sectionIndex,
      para: parentPara,
      tableIndex: controlIndex,
    });
    const pageBreak = typeof response.pageBreakCode === 'number'
      ? response.pageBreakCode
      : (response.pageBreak === 'None' ? 0 : response.pageBreak === 'Table' ? 2 : 1);
    const props: TableProperties = {
      cellSpacing: numOr(response.cellSpacing, 0),
      paddingLeft: 0,
      paddingRight: 0,
      paddingTop: 0,
      paddingBottom: 0,
      pageBreak,
      repeatHeader: boolOr(response.repeatHeader, true),
      treatAsChar: boolOr(response.treatAsChar, true),
      tableWidth: typeof response.tableWidth === 'number' ? response.tableWidth : undefined,
      tableHeight: typeof response.tableHeight === 'number' ? response.tableHeight : undefined,
      outerLeft: typeof response.outerLeft === 'number' ? response.outerLeft : undefined,
      outerRight: typeof response.outerRight === 'number' ? response.outerRight : undefined,
      outerTop: typeof response.outerTop === 'number' ? response.outerTop : undefined,
      outerBottom: typeof response.outerBottom === 'number' ? response.outerBottom : undefined,
      borderFillId: typeof response.borderFillId === 'number' ? response.borderFillId : undefined,
      textWrap: typeof response.textWrap === 'string' ? response.textWrap : undefined,
    };
    const cached = this.getCachedTable(sectionIndex, parentPara, controlIndex);
    if (cached) {
      cached.treatAsChar = props.treatAsChar;
      cached.repeatHeader = props.repeatHeader;
      cached.pageBreak = props.pageBreak;
      cached.cellSpacing = props.cellSpacing;
    }
    return props;
  }

  async setTablePropertiesAsync(
    sectionIndex: number,
    parentPara: number,
    controlIndex: number,
    props: Partial<TableProperties> | Record<string, unknown>,
    expectedDocumentGeneration?: number,
  ): Promise<Record<string, unknown>> {
    await this.flushPendingOps();
    const sid = this.requireSessionId();
    const expectedRustRev = this.resolveExpectedRustRevision(expectedDocumentGeneration);
    const req: Record<string, unknown> = {
      op: 'setTableProperties',
      sessionId: sid,
      section: sectionIndex,
      para: parentPara,
      tableIndex: controlIndex,
      includeDirtyPagesMax: 4,
      includeCacheSync: true,
      caretPos: { ...this._caretPos },
    };
    if (typeof props.treatAsChar === 'boolean') req.treatAsChar = props.treatAsChar;
    if (typeof props.repeatHeader === 'boolean') req.repeatHeader = props.repeatHeader;
    if (props.pageBreak !== undefined) req.pageBreak = props.pageBreak;
    if (typeof props.cellSpacing === 'number') req.cellSpacing = props.cellSpacing;
    if (expectedRustRev !== undefined) req.expectedDocumentGeneration = expectedRustRev;
    const { response } = await this.invokeRaw(req);
    this.applyEditTurnDelta(response);
    this.onViewSyncNeeded?.();
    const resultObj = isRecord(response.result) ? response.result : response;
    return {
      ...resultObj,
      ok: true,
      documentGeneration: this._documentGeneration,
      revision: this._rustRevision,
    };
  }

  private ensureCachedParagraph(section: number, para: number): CachedParagraph {
    while (this._sections.length <= section) {
      this._sections.push({ totalParagraphs: 0, paragraphs: [] });
    }
    const sec = this._sections[section];
    while (sec.paragraphs.length <= para) {
      sec.paragraphs.push({ text: '', controls: [], paraProps: defaultParaProperties(), styleId: 0, tables: new Map() });
    }
    sec.totalParagraphs = Math.max(sec.totalParagraphs, sec.paragraphs.length);
    this._sectionCount = Math.max(this._sectionCount, this._sections.length);
    while (this._paraCounts.length < this._sections.length) this._paraCounts.push(0);
    this._paraCounts[section] = Math.max(this._paraCounts[section], sec.totalParagraphs);
    return sec.paragraphs[para];
  }

  private optimisticInsertText(sec: number, para: number, offset: number, text: string): void {
    const p = this.ensureCachedParagraph(sec, para);
    const chars = [...p.text];
    const at = logicalOffsetToRawTextOffset(p.text, p.controls, offset);
    chars.splice(at, 0, ...text);
    p.text = chars.join('');
    this._revision += 1;
    this._canUndo = true;
    this.caretRectCache.clear();
  }

  private optimisticDeleteText(sec: number, para: number, offset: number, count: number): void {
    const p = this.ensureCachedParagraph(sec, para);
    const chars = [...p.text];
    const at = logicalOffsetToRawTextOffset(p.text, p.controls, offset);
    chars.splice(at, Math.max(0, count));
    p.text = chars.join('');
    this._revision += 1;
    this._canUndo = true;
    this.caretRectCache.clear();
  }

  private optimisticSplitParagraph(sec: number, para: number, offset: number): void {
    const p = this.ensureCachedParagraph(sec, para);
    const chars = [...p.text];
    const at = logicalOffsetToRawTextOffset(p.text, p.controls, offset);
    const head = chars.slice(0, at).join('');
    const tail = chars.slice(at).join('');
    p.text = head;
    const secObj = this._sections[sec];
    secObj.paragraphs.splice(para + 1, 0, {
      text: tail,
      controls: [],
      paraProps: { ...p.paraProps, pageBreak: false, columnBreak: false },
      styleId: p.styleId,
      tables: new Map(),
    });
    secObj.totalParagraphs += 1;
    this._paraCounts[sec] = secObj.totalParagraphs;
    this._revision += 1;
    this._canUndo = true;
    this.caretRectCache.clear();
  }

  private optimisticMergeParagraph(sec: number, para: number): number {
    if (para <= 0) return 0;
    const prev = this.ensureCachedParagraph(sec, para - 1);
    const cur = this.ensureCachedParagraph(sec, para);
    const prevLen = [...stripNoteMarkers(prev.text, prev.controls)].length;
    prev.text += cur.text;
    const secObj = this._sections[sec];
    secObj.paragraphs.splice(para, 1);
    secObj.totalParagraphs = Math.max(1, secObj.totalParagraphs - 1);
    this._paraCounts[sec] = secObj.totalParagraphs;
    this._revision += 1;
    this._canUndo = true;
    this.caretRectCache.clear();
    return prevLen;
  }

  private fetchPageLayerTreeAsync(pageIndex: number): void {
    if (!this.sessionId || !this.rpc || this.inFlightPageTrees.has(pageIndex)) return;
    const sid = this.sessionId;
    const sessionGen = this._sessionGeneration;
    const startRev = this._rustRevision;
    const epoch = this.pageCacheEpoch;
    this.inFlightPageTrees.add(pageIndex);
    this.inFlightPageTreeEpochs.set(pageIndex, epoch);
    void this.rpc.invoke({ op: 'getPageLayerTree', sessionId: sid, pageIndex })
      .then(({ response }) => {
        if (sessionGen !== this._sessionGeneration || this.sessionId !== sid) return;
        if (this.inFlightPageTreeEpochs.get(pageIndex) !== epoch) return;
        const respRev = typeof response.revision === 'number' ? response.revision : startRev;
        if (respRev < this._rustRevision) return;
        if (response.ok === true && response.layerTree) {
          this.storeLayerTree(pageIndex, response.layerTree, respRev);
          if (response.controlLayout !== undefined) {
            this.storeControlLayout(pageIndex, response.controlLayout);
          }
          this.onViewSyncNeeded?.();
        }
      })
      .catch(() => {})
      .finally(() => {
        this.inFlightPageTrees.delete(pageIndex);
        if (this.inFlightPageTreeEpochs.get(pageIndex) === epoch) {
          this.inFlightPageTreeEpochs.delete(pageIndex);
        }
      });
  }

  private buildDocAdapter(): TypedWasmDoc {
    const bridge = this;
    return {
      free() {
        bridge.releaseDocument();
      },
      getDocumentInfo() {
        return JSON.stringify(bridge.getDocumentInfo());
      },
      splitSection(section: number, paragraph: number, _charOffset: number) {
        const nextSec = section + 1;
        bridge._sectionCount += 1;
        bridge._sections.splice(nextSec, 0, {
          totalParagraphs: 1,
          paragraphs: [{ text: '', controls: [], paraProps: defaultParaProperties(), styleId: 0, tables: new Map() }],
        });
        bridge._paraCounts.splice(nextSec, 0, 1);
        bridge.enqueueMutationOp('splitSection', { section, para: paragraph }, true);
        return JSON.stringify({ ok: true, section: nextSec, para: 0, charOffset: 0 });
      },
      insertColumnDefBreak(section: number, paragraph: number, charOffset: number) {
        bridge.enqueueMutationOp('insertColumnDefBreak', { section, para: paragraph, charOffset }, true);
        return JSON.stringify({ ok: true });
      },
      getParagraphLength(section: number, paragraph: number) {
        return bridge.getParagraphLength(section, paragraph);
      },
      splitParagraph(section: number, paragraph: number, charOffset: number) {
        return bridge.splitParagraph(section, paragraph, charOffset);
      },
      getParagraphCount(section: number) {
        return bridge.getParagraphCount(section);
      },
      mergeParagraph(section: number, paragraph: number) {
        return bridge.mergeParagraph(section, paragraph);
      },
      getParaPropertiesAt(section: number, paragraph: number) {
        return JSON.stringify(bridge.getParaPropertiesAt(section, paragraph));
      },
      applyParaFormat(section: number, paragraph: number, propsJson: string) {
        bridge.applyParaFormat(section, paragraph, propsJson);
        return JSON.stringify({ ok: true });
      },
      insertCharOverlap(section: number, paragraph: number, charOffset: number, json: string) {
        const spec = parseWasmRecord(json, 'insertCharOverlap');
        const chars = strOr(spec.chars ?? spec.text, '');
        const borderShape = numOr(spec.borderShape ?? spec.shape, 0);
        const innerSizeStep = numOr(spec.innerSizeStep ?? spec.innerSize ?? spec.sizeStep, 0);
        const overlapInsideShape = Boolean(spec.overlapInsideShape ?? spec.overlapInside ?? spec.overlap ?? false);
        bridge.optimisticInsertText(section, paragraph, charOffset, chars);
        bridge.enqueueMutationOp('insertCharOverlap', {
          section, para: paragraph, charOffset, chars, borderShape, innerSizeStep, overlapInsideShape,
        }, true);
        return JSON.stringify({ ok: true, charOffset: charOffset + [...chars].length });
      },
      insertCharOverlapByPath(section: number, parentParagraph: number, pathJson: string, charOffset: number, json: string) {
        const parsed = parseSingleCellPath(pathJson);
        if (!parsed) return UNSUPPORTED_JSON;
        const spec = parseWasmRecord(json, 'insertCharOverlapByPath');
        const chars = strOr(spec.chars ?? spec.text, '');
        const borderShape = numOr(spec.borderShape ?? spec.shape, 0);
        const innerSizeStep = numOr(spec.innerSizeStep ?? spec.innerSize ?? spec.sizeStep, 0);
        const overlapInsideShape = Boolean(spec.overlapInsideShape ?? spec.overlapInside ?? spec.overlap ?? false);
        const { row, col } = bridge.cellCoordsFromIndex(section, parentParagraph, parsed.controlIndex, parsed.cellIndex);
        bridge.enqueueMutationOp('insertCharOverlapInCell', {
          section, para: parentParagraph, tableIndex: parsed.controlIndex,
          row, col, cellPara: parsed.cellParaIndex, charOffset, chars, borderShape, innerSizeStep, overlapInsideShape,
        }, true);
        return JSON.stringify({ ok: true, charOffset: charOffset + [...chars].length });
      },
      insertDateField(section: number, paragraph: number, charOffset: number, command: string, text: string) {
        bridge.optimisticInsertText(section, paragraph, charOffset, text);
        bridge.enqueueMutationOp('insertDateField', { section, para: paragraph, charOffset, command, text }, true);
        return JSON.stringify({ ok: true, charOffset: charOffset + [...text].length });
      },
      insertDateFieldInCell(section: number, parentParagraph: number, control: number, cell: number, cellParagraph: number, charOffset: number, isTextbox: boolean, command: string, text: string) {
        if (isTextbox) return UNSUPPORTED_JSON;
        const { row, col } = bridge.cellCoordsFromIndex(section, parentParagraph, control, cell);
        bridge.enqueueMutationOp('insertDateFieldInCell', {
          section, para: parentParagraph, tableIndex: control, row, col, cellPara: cellParagraph, charOffset, command, text,
        }, true);
        return JSON.stringify({ ok: true, charOffset: charOffset + [...text].length });
      },
      insertFileNameField(section: number, paragraph: number, charOffset: number, editable: boolean, text: string) {
        bridge.optimisticInsertText(section, paragraph, charOffset, text);
        bridge.enqueueMutationOp('insertFileNameField', { section, para: paragraph, charOffset, editable, text }, true);
        return JSON.stringify({ ok: true, charOffset: charOffset + [...text].length });
      },
      insertFileNameFieldInCell(section: number, parentParagraph: number, control: number, cell: number, cellParagraph: number, charOffset: number, isTextbox: boolean, editable: boolean, text: string) {
        if (isTextbox) return UNSUPPORTED_JSON;
        const { row, col } = bridge.cellCoordsFromIndex(section, parentParagraph, control, cell);
        bridge.enqueueMutationOp('insertFileNameFieldInCell', {
          section, para: parentParagraph, tableIndex: control, row, col, cellPara: cellParagraph, charOffset, editable, text,
        }, true);
        return JSON.stringify({ ok: true, charOffset: charOffset + [...text].length });
      },
      getFieldList() {
        return JSON.stringify(bridge._fields);
      },
      setCodeFieldTexts(pairsJson: string) {
        bridge.enqueueMutationOp('setCodeFieldTexts', { pairsJson }, true);
        const pairs = parseWasmArray(pairsJson, 'setCodeFieldTexts');
        return JSON.stringify({ ok: true, changed: pairs.length });
      },
      createNumbering(json: string) {
        const spec = parseWasmRecord(json, 'createNumbering');
        const levelFormats = Array.isArray(spec.levelFormats)
          ? spec.levelFormats.filter((v): v is string => typeof v === 'string')
          : ['^1.', '^2.', '^3.', '^4.', '^5.', '^6.', '^7.'];
        const rawNumberFormats = Array.isArray(spec.numberFormats) ? spec.numberFormats : [];
        const start = numOr(spec.startNumber, 1);
        const levelSpecs = levelFormats.map((fmt, idx) => {
          const entry = rawNumberFormats[idx];
          const mapped = typeof entry === 'number'
            ? (OUTLINE_NUM_FMT_BY_CODE[entry] ?? 'digit')
            : typeof entry === 'string'
              ? (OUTLINE_NUM_FMT_TO_HWP2X[entry] ?? 'digit')
              : 'digit';
          return { format: fmt, num_format: mapped };
        });
        bridge.enqueueMutationOp('setOutlineNumberingStyle', {
          numberingId: 0, start, formatsJson: JSON.stringify(levelSpecs),
        }, true);
        return 1;
      },
      setSectionDef(section: number, json: string) {
        const patch = parseWasmRecord(json, 'setSectionDef');
        bridge.setSectionDef(section, { ...bridge.getSectionDef(section), ...(patch as Partial<SectionDef>) });
        return JSON.stringify({ ok: true });
      },
      getSectionCount() {
        return bridge.getSectionCount();
      },
      convertParagraphChars(requestsJson: string) {
        const rawReqs = parseWasmArray(requestsJson, 'convertParagraphChars');
        let changed = 0;
        for (const item of rawReqs) {
          if (!isRecord(item) || typeof item.section !== 'number' || typeof item.para !== 'number' || typeof item.text !== 'string') {
            throw new Error('convertParagraphChars 요청 형식이 올바르지 않습니다.');
          }
          if (Array.isArray(item.cell) && item.cell.length === 3) {
            if (item.textbox === true) throw new Error('글상자 내부 글자 바꾸기는 지원하지 않습니다.');
            const [control, cellIdx, cellPara] = item.cell;
            if (typeof control !== 'number' || typeof cellIdx !== 'number' || typeof cellPara !== 'number') {
              throw new Error('convertParagraphChars 셀 좌표가 올바르지 않습니다.');
            }
            const { row, col } = bridge.cellCoordsFromIndex(item.section, item.para, control, cellIdx);
            bridge.enqueueMutationOp('convertCellParagraphChars', {
              section: item.section, para: item.para, tableIndex: control, row, col, cellPara, newText: item.text,
            }, true);
          } else {
            const cached = bridge.ensureCachedParagraph(item.section, item.para);
            cached.text = item.text;
            bridge.enqueueMutationOp('convertParagraphChars', {
              section: item.section, para: item.para, newText: item.text,
            }, true);
          }
          changed += 1;
        }
        return JSON.stringify({ ok: true, changed });
      },
      convertToEditable() {
        bridge._isDistribution = false;
        bridge.enqueueMutationOp('convertToEditable', {}, true);
        return JSON.stringify({ ok: true, converted: true });
      },
      permuteParagraphs(section: number, start: number, order: Uint32Array) {
        const sec = bridge._sections[section];
        if (sec && start + order.length <= sec.paragraphs.length) {
          const slice = sec.paragraphs.slice(start, start + order.length);
          for (let i = 0; i < order.length; i += 1) {
            const src = order[i];
            if (src < slice.length) sec.paragraphs[start + i] = slice[src];
          }
        }
        bridge.enqueueMutationOp('permuteParagraphs', { section, start, order: Array.from(order) }, true);
        return JSON.stringify({ ok: true, count: order.length });
      },
      permuteCellParagraphs(section: number, parentPara: number, control: number, cells: Uint32Array, order: Uint32Array) {
        const coords = Array.from(cells).map((cellIdx) => {
          const { row, col } = bridge.cellCoordsFromIndex(section, parentPara, control, cellIdx);
          return [row, col];
        });
        bridge.enqueueMutationOp('permuteCellParagraphs', {
          section, para: parentPara, cellsJson: JSON.stringify(coords), order: Array.from(order),
        }, true);
        return JSON.stringify({ ok: true, count: order.length });
      },
      getPageNumberPosition(section: number) {
        const rec = bridge.pageNumberBySection.get(section);
        const position = rec?.position ?? 0;
        const format = rec?.format ?? 0;
        const dash = rec?.dash ?? false;
        const exists = position !== 0;
        return JSON.stringify({ ok: true, exists, position: exists ? position : 5, format, dash });
      },
      setPageNumberPosition(section: number, position: number, format: number, dash: boolean) {
        const startNum = bridge.getSectionDef(section).pageNum || 1;
        bridge.pageNumberBySection.set(section, { position, format, dash: Boolean(dash), startNumber: startNum });
        bridge.enqueueMutationOp('setPageNumberPosition', {
          section,
          specJson: JSON.stringify({ position, format, start_number: startNum, dash: Boolean(dash) }),
        }, true);
        return JSON.stringify({ ok: true });
      },
      getColumnDefAt(sectionIdx: number, paraIdx: number) {
        const exact = bridge.columnDefs.get(`${sectionIdx}:${paraIdx}`);
        if (exact) return JSON.stringify(exact);
        const secDef = bridge.columnDefs.get(`${sectionIdx}:0`);
        if (secDef) return JSON.stringify(secDef);
        return JSON.stringify({ ok: true, columnCount: 1, columnType: 0, sameWidth: true, spacing: 2268 });
      },
      setColumnDefAt(sectionIdx: number, paraIdx: number, columnCount: number, columnType: number, sameWidth: number, spacingHu: number) {
        const record = { ok: true, columnCount, columnType, sameWidth: Boolean(sameWidth), spacing: spacingHu };
        bridge.columnDefs.set(`${sectionIdx}:${paraIdx}`, record);
        if (paraIdx === 0) bridge.columnDefs.set(`${sectionIdx}:0`, record);
        bridge.enqueueMutationOp('setColumnDefAt', {
          section: sectionIdx, para: paraIdx, columnCount, columnType, sameWidth: Boolean(sameWidth), spacingHu,
        }, true);
        return JSON.stringify(record);
      },
      getOutlineNavigation() {
        return JSON.stringify(bridge._outline);
      },
    };
  }

  // ── State & Diagnostics Getters ──────────────────────────────────────────

  getWasmModuleExports(): object { return {}; }
  getWasmLinearMemoryBytes(): number | null { return null; }
  get canvasMetricFontGeneration(): number { return this._canvasFontGeneration; }
  get hasHostFontLayoutEnvironment(): boolean { return true; }
  invalidateCanvasMetricFonts(): void { this._canvasFontGeneration += 1; this._revision += 1; }
  invalidateCanvasMetrics(): void { this._revision += 1; }
  async prepareCanvasMetrics(_b: string, _c: () => boolean = () => true, _e: number | null = null, _p?: BodyParagraphAddress): Promise<boolean> { return false; }
  releaseCanvasFontResources(): void { this._revision += 1; }
  getHostCanvasFontDiagnostics(): { loaded: number; pending: number; failed: number } { return { loaded: 0, pending: 0, failed: 0 }; }
  prepareOrdinaryTextFont(_data: ArrayBuffer, _faceIndex = 0): ArrayBuffer | null { return null; }
  withPortableMetrics<T>(operation: () => T): T { return operation(); }
  withPrintJobContext<T>(operation: () => T): T { return this.withPortableMetrics(operation); }

  hasLoadedDocument(): boolean { return this.sessionId !== null; }
  isNewDocument(): boolean { return this._rawSourceFormat === 'blank'; }
  hasPdfImportCapability(): boolean { return false; }
  hasHmlExportCapability(): boolean { return false; }

  classifyHyperlinkDestination(uri: string): LinkDestination | null {
    const trimmed = String(uri || '').trim();
    if (!trimmed || /[\x00-\x1f\x7f]/.test(trimmed)) return null;
    if (trimmed.startsWith('#')) return { kind: 'documentAnchor', uri: trimmed };
    if (/^mailto:/i.test(trimmed)) return { kind: 'mail', uri: trimmed };
    if (/^https?:\/\//i.test(trimmed)) {
      try {
        const parsed = new URL(trimmed);
        if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname || parsed.username || parsed.password) return null;
        return { kind: 'web', uri: parsed.href };
      } catch { return null; }
    }
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return null;
    if (trimmed.startsWith('//') || /(?:^|[/\\])\.\.(?:$|[/\\])/.test(trimmed)) return null;
    return { kind: 'relativeFile', uri: trimmed };
  }

  get fileName(): string { return this._fileName; }
  set fileName(name: string) { this._fileName = name; this.onFileNameChanged?.(name); }
  /** The open document's own file path when the shell knows it (PD-1117); empty otherwise. */
  get filePath(): string { return this._filePath; }
  set filePath(path: string) { this._filePath = typeof path === 'string' ? path : ''; }
  get documentDigest(): string | null { return this._documentDigest; }
  get documentGeneration(): number { return this._documentGeneration; }
  get rustRevision(): number { return this._rustRevision; }
  get contentGeneration(): number { return this._documentGeneration; }
  withPreviewGenerationFreeze<T>(fn: () => T): T {
    this._suppressGenerationBumpDepth += 1;
    try {
      return fn();
    } finally {
      this._suppressGenerationBumpDepth = Math.max(0, this._suppressGenerationBumpDepth - 1);
    }
  }
  get currentFileHandle(): FileSystemFileHandleLike | null { return this._currentFileHandle; }
  set currentFileHandle(handle: FileSystemFileHandleLike | null) { this._currentFileHandle = handle; }
  get requiresPasswordForSave(): boolean { return this._requiresPasswordForSave; }
  set requiresPasswordForSave(value: boolean) { this._requiresPasswordForSave = Boolean(value); }
  get passwordSet(): boolean { return this._passwordSet; }
  get securityLevel(): 'normal' | 'high' { return this._securityLevel; }
  get recoveryCipher(): null { return null; }
  setRecoveryCipher(_cipher: unknown): void {}
  borrowDocumentHandle(): TypedWasmDoc | null { return this.doc; }
  get pageCount(): number { return this.sessionId ? this._pageCount : 0; }
  getSourceFormat(): 'hwp' | 'hwpx' | 'hml' { return this.sessionId ? this._sourceFormat : 'hwp'; }

  getDocumentInfo(): DocumentInfo {
    this.requireSessionId();
    return {
      version: this._info.version || '5.1.0.1',
      title: this._info.title,
      author: this._info.author,
      subject: this._info.subject,
      keywords: this._info.keywords,
      sectionCount: this._sectionCount,
      pageCount: this._pageCount,
      encrypted: this._requiresPasswordForSave || this._isPasswordProtected,
      hwp3Variant: this._loadedHwp3 || this._rawSourceFormat === 'hwp3',
      fallbackFont: '함초롬바탕',
      fontsUsed: Array.isArray(this._info.font_names) ? this._info.font_names : ['함초롬바탕', '함초롬돋움'],
      fontSubstitutions: [],
    };
  }

  async getDocumentSummary(): Promise<{
    title: string;
    author: string;
    subject: string;
    keywords: string;
    date: string;
    description: string;
    lastSavedBy: string;
    fileSize: number;
    sourceFormat: string;
    programVersion: string;
    stats: {
      charsWithSpaces: number;
      charsWithoutSpaces: number;
      hanjaCount: number;
      wordCount: number;
      lineCount: number;
      paragraphCount: number;
      pageCount: number;
      objectCount: number;
      createdDate: string;
      modifiedDate: string;
    };
    images: ReadonlyArray<{ name: string; kind: string; page: number; path: string }>;
  }> {
    await this.flushPendingOps();
    const sid = this.requireSessionId();
    const { response } = await this.invokeRaw({ op: 'getDocumentSummary', sessionId: sid });
    const rawStats = (response.stats && typeof response.stats === 'object')
      ? response.stats as Record<string, unknown>
      : {};
    const numOr = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.trunc(v) : 0);
    const rawImages = Array.isArray(response.images) ? response.images : [];
    const images = rawImages.slice(0, 512).flatMap((entry) => {
      if (!entry || typeof entry !== 'object') return [];
      const rec = entry as Record<string, unknown>;
      return [{
        name: strOr(rec.name, ''),
        kind: strOr(rec.kind, ''),
        page: Math.max(1, numOr(rec.page)),
        path: strOr(rec.path, ''),
      }];
    });
    return {
      title: strOr(response.title, ''),
      author: strOr(response.author, ''),
      subject: strOr(response.subject, ''),
      keywords: strOr(response.keywords, ''),
      date: strOr(response.date, ''),
      description: strOr(response.description, ''),
      lastSavedBy: strOr(response.lastSavedBy, ''),
      fileSize: numOr(response.fileSize),
      sourceFormat: strOr(response.sourceFormat, this._rawSourceFormat),
      programVersion: strOr(response.programVersion, ''),
      stats: {
        charsWithSpaces: numOr(rawStats.charsWithSpaces),
        charsWithoutSpaces: numOr(rawStats.charsWithoutSpaces),
        hanjaCount: numOr(rawStats.hanjaCount),
        wordCount: numOr(rawStats.wordCount),
        lineCount: numOr(rawStats.lineCount),
        paragraphCount: numOr(rawStats.paragraphCount),
        pageCount: numOr(rawStats.pageCount) || this.pageCount,
        objectCount: numOr(rawStats.objectCount),
        createdDate: strOr(rawStats.createdDate, strOr(response.date, '')),
        modifiedDate: strOr(rawStats.modifiedDate, strOr(response.modified, '')),
      },
      images,
    };
  }

  async setDocumentSummary(summary: {
    title: string;
    author: string;
    subject: string;
    keywords: string;
    date?: string;
    description?: string;
  }): Promise<void> {
    this.requireSessionId();
    const payload: Record<string, unknown> = {
      title: summary.title,
      author: summary.author,
      subject: summary.subject,
      keywords: summary.keywords,
    };
    if (summary.date !== undefined) payload.date = summary.date;
    if (summary.description !== undefined) payload.description = summary.description;
    this.enqueueMutationOp('setDocumentSummary', payload, true);
    await this.flushPendingOps();
    this._info = {
      ...this._info,
      title: summary.title,
      author: summary.author,
      subject: summary.subject,
      keywords: summary.keywords,
    };
  }

  getDocumentFontCandidates(): string[] { return this.getDocumentInfo().fontsUsed; }
  getHmlOpenMetadata(): HmlOpenMetadata | null { return null; }
  getHmlSaveState(): HmlSaveState { return { sourceFormat: this.getSourceFormat(), hmlSavable: false, blockers: [] }; }

  // ── O(1) Synchronous Cached Document Reads ───────────────────────────────

  getSectionCount(): number { return this.sessionId ? this._sectionCount : 0; }

  getParagraphCount(sectionIndex: number): number {
    if (!this.sessionId) return 0;
    const sec = this._sections[sectionIndex];
    if (sec) return sec.totalParagraphs;
    return this._paraCounts[sectionIndex] ?? 0;
  }

  get isCacheTruncated(): boolean { return this._cacheTruncated; }

  private prefetchTailParagraph(sectionIndex: number, paraIndex: number): void {
    if (!this.sessionId || !this.rpc) return;
    const key = `${sectionIndex}:${paraIndex}`;
    if (this.inFlightTailParas.has(key) || this.tailParaCache.has(key)) return;
    const sid = this.sessionId;
    const gen = this._documentGeneration;
    this.inFlightTailParas.add(key);
    void this.rpc.invoke({ op: 'getParagraphLength', sessionId: sid, section: sectionIndex, para: paraIndex })
      .then(async ({ response }) => {
        if (gen !== this._documentGeneration || this.sessionId !== sid || response.ok !== true) return;
        const len = numOr(response.length, 0);
        if (len <= 0) {
          this.tailParaCache.set(key, '');
          return;
        }
        const tr = await this.rpc!.invoke({ op: 'getTextRange', sessionId: sid, section: sectionIndex, para: paraIndex, start: 0, count: len });
        if (gen !== this._documentGeneration || this.sessionId !== sid || tr.response.ok !== true) return;
        if (this.tailParaCache.size >= 256) {
          const oldest = this.tailParaCache.keys().next().value;
          if (oldest !== undefined) this.tailParaCache.delete(oldest);
        }
        this.tailParaCache.set(key, strOr(tr.response.text, ''));
        this.onViewSyncNeeded?.();
      })
      .catch(() => {})
      .finally(() => {
        this.inFlightTailParas.delete(key);
      });
  }

  async getParagraphTextAsync(sectionIndex: number, paraIndex: number): Promise<string> {
    await this.flushPendingOps();
    const p = this._sections[sectionIndex]?.paragraphs[paraIndex];
    if (p) return stripNoteMarkers(p.text, p.controls);
    const sid = this.requireSessionId();
    const lenRes = await this.invokeRaw({ op: 'getParagraphLength', sessionId: sid, section: sectionIndex, para: paraIndex });
    const len = numOr(lenRes.response.length, 0);
    if (len <= 0) return '';
    const textRes = await this.invokeRaw({ op: 'getTextRange', sessionId: sid, section: sectionIndex, para: paraIndex, start: 0, count: len });
    const text = strOr(textRes.response.text, '');
    this.tailParaCache.set(`${sectionIndex}:${paraIndex}`, text);
    return text;
  }

  private getCleanParagraphText(sectionIndex: number, paraIndex: number): string {
    const sec = this._sections[sectionIndex];
    const p = sec?.paragraphs[paraIndex];
    if (p) return stripNoteMarkers(p.text, p.controls);
    if (this._cacheTruncated && paraIndex >= 0 && paraIndex < this.getParagraphCount(sectionIndex)) {
      const key = `${sectionIndex}:${paraIndex}`;
      const cachedTail = this.tailParaCache.get(key);
      if (cachedTail !== undefined) return cachedTail;
      this.prefetchTailParagraph(sectionIndex, paraIndex);
    }
    return '';
  }

  getParagraphLength(sectionIndex: number, paraIndex: number): number {
    if (!this.sessionId) return 0;
    return [...this.getCleanParagraphText(sectionIndex, paraIndex)].length;
  }

  getLogicalLength(sectionIndex: number, paraIndex: number): number { return this.getParagraphLength(sectionIndex, paraIndex); }
  logicalToTextOffset(_s: number, _p: number, logical: number): number { return logical; }
  textToLogicalOffset(_s: number, _p: number, textOffset: number): number { return textOffset; }
  textOffsetAtCaret(_s: number, _p: number, offset: number): number { return offset; }
  hasBodyInlineCaretSlots(_s: number, _p: number): boolean { return false; }

  getTextRange(sectionIndex: number, paraIndex: number, offset: number, count: number): string {
    if (!this.sessionId || count <= 0) return '';
    const clean = this.getCleanParagraphText(sectionIndex, paraIndex);
    return [...clean].slice(offset, offset + count).join('');
  }

  getControlTextPositions(sectionIndex: number, paraIndex: number): number[] {
    const p = this._sections[sectionIndex]?.paragraphs[paraIndex];
    if (!p) return [];
    const offsets: number[] = [];
    for (const c of p.controls) {
      if (c.kind !== 'tab' && typeof c.char_offset === 'number') offsets.push(c.char_offset);
    }
    return offsets;
  }

  getPageInfo(pageIndex: number): PageInfo {
    const cached = this._pageInfos[pageIndex];
    if (cached) return cached;
    const tree = this.pageTreeCache.get(pageIndex);
    const width = tree?.widthPx || DEFAULT_PAGE_WIDTH_PX;
    const height = tree?.heightPx || DEFAULT_PAGE_HEIGHT_PX;
    return {
      pageIndex, pageNumber: pageIndex + 1, width, height, sectionIndex: 0,
      marginLeft: DEFAULT_MARGIN_SIDE_PX, marginRight: DEFAULT_MARGIN_SIDE_PX,
      marginTop: DEFAULT_MARGIN_TOP_PX, marginBottom: DEFAULT_MARGIN_BOTTOM_PX,
      marginHeader: DEFAULT_MARGIN_HF_PX, marginFooter: DEFAULT_MARGIN_HF_PX,
      bodyLeft: DEFAULT_MARGIN_SIDE_PX, bodyRight: Math.max(DEFAULT_MARGIN_SIDE_PX + 100, width - DEFAULT_MARGIN_SIDE_PX),
    };
  }

  getAllPageInfo(): PageInfo[] {
    const count = this.pageCount;
    return Array.from({ length: count }, (_, index) => this.getPageInfo(index));
  }

  getPageDef(_sectionIndex = 0): PageDef {
    return defaultPageDef(this._info.page_width_mm ?? 210, this._info.page_height_mm ?? 297);
  }

  setPageDef(sectionIndex: number, def: Partial<PageDef>): void {
    this.requireSessionId();
    const cmd: Record<string, unknown> = { section: sectionIndex };
    if (typeof def.width === 'number') cmd.width_hu = def.width;
    if (typeof def.height === 'number') cmd.height_hu = def.height;
    if (typeof def.marginLeft === 'number') cmd.margin_left_hu = def.marginLeft;
    if (typeof def.marginRight === 'number') cmd.margin_right_hu = def.marginRight;
    if (typeof def.marginTop === 'number') cmd.margin_top_hu = def.marginTop;
    if (typeof def.marginBottom === 'number') cmd.margin_bottom_hu = def.marginBottom;
    if (typeof def.marginHeader === 'number') cmd.margin_header_hu = def.marginHeader;
    if (typeof def.marginFooter === 'number') cmd.margin_footer_hu = def.marginFooter;
    if (typeof def.landscape === 'boolean') cmd.landscape = def.landscape;
    this.enqueueCommand({ SetPageSetup: cmd }, true);
  }

  setPageMargin(_pageIndex: number, marginKind: string, hwpunit: number): void {
    const patch: Partial<PageDef> = {};
    if (marginKind === 'left') patch.marginLeft = hwpunit;
    else if (marginKind === 'right') patch.marginRight = hwpunit;
    else if (marginKind === 'top') patch.marginTop = hwpunit;
    else if (marginKind === 'bottom') patch.marginBottom = hwpunit;
    else if (marginKind === 'header') patch.marginHeader = hwpunit;
    else if (marginKind === 'footer') patch.marginFooter = hwpunit;
    this.setPageDef(0, patch);
  }

  getSectionDef(sectionIndex = 0): SectionDef { return this.sectionDefs.get(sectionIndex) ?? defaultSectionDef(); }

  setSectionDef(sectionIndex: number, def: Partial<SectionDef>): void {
    this.requireSessionId();
    const next: SectionDef = { ...this.getSectionDef(sectionIndex), ...def };
    this.sectionDefs.set(sectionIndex, next);
    this.enqueueMutationOp('setSectionDef', { section: sectionIndex, specJson: JSON.stringify(def) }, true);
    const pn = this.pageNumberBySection.get(sectionIndex);
    if (pn && typeof def.pageNum === 'number' && def.pageNum !== pn.startNumber) {
      pn.startNumber = def.pageNum;
      this.doc?.setPageNumberPosition(sectionIndex, pn.position, pn.format, pn.dash);
    }
  }

  setSectionDefAll(def: Partial<SectionDef>): void {
    const total = Math.max(1, this.getSectionCount());
    for (let s = 0; s < total; s += 1) this.setSectionDef(s, def);
  }

  getPageBorderFill(_sectionIndex = 0): PageBorderFillSettings {
    return {
      attr: 0, basis: 'page', spacingLeft: 0, spacingRight: 0, spacingTop: 0, spacingBottom: 0,
      borderFillId: 0, headerInside: false, footerInside: false, fillArea: 'page', hideBorder: true,
      hideFill: true, borderLeft: { type: 0, width: 0, color: '#000000' }, borderRight: { type: 0, width: 0, color: '#000000' },
      borderTop: { type: 0, width: 0, color: '#000000' }, borderBottom: { type: 0, width: 0, color: '#000000' },
      fillType: 'none', fillColor: '#ffffff', patternColor: '#000000', patternType: 0, applyPage: 'all',
    };
  }
  setPageBorderFill(_s: number, _settings: Partial<PageBorderFillSettings>): void {}

  // ── Rendering (Canvas2D & Async Native SVG) ──────────────────────────────

  getPageLayerTree(pageIndex: number, profile: LayerRenderProfile = 'screen'): string {
    return JSON.stringify(this.getPageLayerTreeObject(pageIndex, profile));
  }
  getPageControlLayout(pageIndex: number): { controls: ControlLayoutItem[] } {
    const cached = this.controlLayoutCache.get(pageIndex);
    if (cached) return { controls: cached };
    if (this.sessionId && Number.isInteger(pageIndex) && pageIndex >= 0) {
      this.fetchPageLayerTreeAsync(pageIndex);
    }
    return { controls: [] };
  }
  getPageFlowImageOps(_p: number): string | null { return null; }
  getPageFootnoteInfo(_p: number): string { return '[]'; }
  getPageOverlayImages(_p: number): string { return '[]'; }
  getPageSourceImageKeys(_p: number): string { return '[]'; }
  getScreenPageChanges(_prev: string): null { return null; }

  getPageOfPosition(sectionIndex: number, paraIndex: number): { ok: boolean; page?: number } {
    if (!this.sessionId) return { ok: false };
    const rect = this.getCursorRect(sectionIndex, paraIndex, 0);
    return { ok: true, page: rect?.pageIndex ?? 0 };
  }

  getPositionOfPage(pageIndex: number): { ok: boolean; section?: number; paragraph?: number; charOffset?: number } {
    if (!this.sessionId) return { ok: false };
    const hit = this.hitTest(pageIndex, 0, 0);
    return { ok: true, section: hit.sectionIndex, paragraph: hit.paragraphIndex, charOffset: hit.charOffset };
  }

  getParaPropertiesInFootnote(): ParaProperties { return defaultParaProperties(); }
  getParaPropertiesInHf(): ParaProperties { return defaultParaProperties(); }

  runInBatch<T>(fn: () => T): T {
    if (!this.sessionId) return fn();
    const outer = this.txDepth === 0;
    if (outer) {
      this.txCommandBuffer = [];
    }
    this.txDepth += 1;
    try {
      const result = fn();
      this.txDepth -= 1;
      if (outer) {
        this.flushTxBufferIfNeeded();
      }
      return result;
    } catch (error) {
      this.txDepth = Math.max(0, this.txDepth - 1);
      if (outer) {
        this.txCommandBuffer = null;
      }
      throw error;
    }
  }

  getPageLayerTreeObject(pageIndex: number, profile: LayerRenderProfile = 'screen', _opts?: unknown): PageLayerTree {
    const tree = this.pageTreeCache.get(pageIndex);
    const info = this.getPageInfo(pageIndex);
    return {
      schemaVersion: 1, unit: 'px', profile,
      pageWidth: tree?.widthPx ?? info.width,
      pageHeight: tree?.heightPx ?? info.height,
      root: { kind: 'group', id: `page-${pageIndex}`, children: [] },
    };
  }

  renderPageToCanvasFiltered(
    pageIndex: number,
    canvas: HTMLCanvasElement,
    renderScale: number,
    filter?: string,
    _profile?: LayerRenderProfile,
  ): void {
    if (!this.sessionId) return;
    const tree = this.pageTreeCache.get(pageIndex);
    if (!tree) {
      this.fetchPageLayerTreeAsync(pageIndex);
      const info = this.getPageInfo(pageIndex);
      const emptyTree: Hwp2xLayerTree = {
        schemaVersion: 2,
        revision: this._revision,
        pageIndex,
        widthPx: info.width,
        heightPx: info.height,
        layers: [{ plane: 'background', ops: [{ op: 'fillRect', x: 0, y: 0, width: info.width, height: info.height, color: { r: 255, g: 255, b: 255 } }] }],
      };
      paintHwp2xLayerTree(emptyTree, canvas, renderScale, filter, this.images);
      return;
    }
    paintHwp2xLayerTree(tree, canvas, renderScale, filter, this.images, () => {
      paintHwp2xLayerTree(tree, canvas, renderScale, filter, this.images);
    });
  }

  renderPageToCanvas(pageIndex: number, canvas: HTMLCanvasElement, renderScale: number): void {
    this.renderPageToCanvasFiltered(pageIndex, canvas, renderScale, 'all', 'screen');
  }

  renderPagePatchToCanvasFiltered(pageIndex: number, canvas: HTMLCanvasElement, renderScale: number, filter?: string, profile?: LayerRenderProfile): void {
    this.renderPageToCanvasFiltered(pageIndex, canvas, renderScale, filter, profile);
  }

  private normalizeSvgTextRuns(svg: string): string {
    let out = svg.replace(/(<text\b[^>]*>)([^<\s][^<]*?)[ \t]+(<\/text>)(\s*<text\b)/g, '$1$2$3$4');
    out = out.replace(/<text([^>]*)>-\s+([^<\s]+)\s+-<\/text>/g, '<text$1>-</text><text$1>$2</text><text$1>-</text>');
    return out;
  }

  async renderPageSvg(pageIndex: number): Promise<string> {
    await this.flushPendingOps();
    const sid = this.requireSessionId();
    const { response } = await this.invokeRaw({ op: 'renderPageSvg', sessionId: sid, pageIndex, debugOverlay: false });
    return this.normalizeSvgTextRuns(strOr(response.svg, ''));
  }

  async renderPageSvgWithProfile(pageIndex: number, profile: LayerRenderProfile): Promise<string> {
    await this.flushPendingOps();
    const sid = this.requireSessionId();
    const hwp2xProfile = profile === 'print' ? 'print' : 'screen';
    const { response } = await this.invokeRaw({ op: 'renderPageSvgWithProfile', sessionId: sid, pageIndex, profile: hwp2xProfile });
    return this.normalizeSvgTextRuns(strOr(response.svg, ''));
  }

  getCanvasKitDocumentPreflight(mode: 'default' | 'compat' = 'default', profile: LayerRenderProfile = 'screen'): CanvasKitDocumentPreflight {
    return {
      schemaVersion: 1, mode, profile, status: 'ineligible', eligible: false, complete: true,
      pageCount: this.pageCount, scannedPages: 0, scannedWorkUnits: 0,
      limits: { maxPages: 0, maxWorkUnits: 0, maxBlockers: 0, maxRequiredFontFamilies: 0 },
      summary: { totalItems: 0, directItems: 0, directRequiredItems: 0, compatOverlayItems: 0, textFallbackItems: 0, unsupportedItems: 0, hiddenOverlayViolations: 0 },
      blockers: [], requiredFontFamilies: [], capabilityDigest: 'hwp2x-native-canvas2d',
    };
  }

  getFontDecisionTrace(pageIndex: number, _maxCharacters: number): EmbedFontDecisionTraceV1 {
    return {
      schemaVersion: 1, status: 'canvas2d-only', pageIndex, records: [], backendSummary: {}, reasons: [],
      layoutHash: { algorithm: 'sha256', value: null }, normalizedHash: { algorithm: 'sha256', value: null },
    };
  }

  getShowControlCodes(): boolean { return this._showControlCodes; }
  setShowControlCodes(value: boolean): void { this._showControlCodes = Boolean(value); }
  getShowParagraphMarks(): boolean { return this._showParagraphMarks; }
  setShowParagraphMarks(value: boolean): void { this._showParagraphMarks = Boolean(value); }
  getShowTransparentBorders(): boolean { return this._showTransparentBorders; }
  setShowTransparentBorders(value: boolean): void { this._showTransparentBorders = Boolean(value); }
  setClipEnabled(value: boolean): void { this._clipEnabled = Boolean(value); }

  // ── Caret, Selection, Hit-Test (O(1) Cached) ─────────────────────────────

  setCaretPosition(section: number, para: number, offset: number): void {
    this._caretPos = { section, para, offset };
  }

  getCaretPosition(): DocumentPosition {
    return { sectionIndex: this._caretPos.section, paragraphIndex: this._caretPos.para, charOffset: this._caretPos.offset };
  }

  getCursorRect(sectionIndex: number, paraIndex: number, charOffset: number): CursorRect | null {
    if (!this.sessionId) return null;
    const key = `${sectionIndex}:${paraIndex}:${charOffset}`;
    const cached = this.caretRectCache.get(key);
    if (cached) return cached;
    const targetPrefix = `s${sectionIndex}:pi=${paraIndex}`;
    for (let pageIdx = 0; pageIdx < this._pageCount; pageIdx += 1) {
      const tree = this.pageTreeCache.get(pageIdx);
      const hit = tree?.debugOps?.find((op) => typeof op.label === 'string' && op.label.startsWith(targetPrefix));
      if (hit && typeof hit.x === 'number' && typeof hit.y === 'number') {
        return {
          pageIndex: pageIdx,
          x: hit.x + Math.min(Math.max(0, (hit.width ?? 600) - 4), charOffset * 7),
          y: hit.y,
          height: hit.height && hit.height > 0 ? hit.height : 18,
        };
      }
    }
    return {
      pageIndex: 0,
      x: DEFAULT_MARGIN_SIDE_PX + charOffset * 7,
      y: DEFAULT_MARGIN_TOP_PX + DEFAULT_MARGIN_HF_PX + paraIndex * 22,
      height: 18,
    };
  }

  getCursorRectOnLine(sec: number, para: number, offset: number, _lineHint?: number): CursorRect | null {
    return this.getCursorRect(sec, para, offset);
  }

  getCursorRectInCell(sec: number, parentPara: number, ctrl: number, cell: number, _cellPara: number, offset: number): CursorRect | null {
    const bboxes = this.getTableCellBboxes(sec, parentPara, ctrl);
    const box = bboxes.find((b) => b.cellIdx === cell);
    if (!box) return null;
    return {
      pageIndex: box.pageIndex,
      x: box.x + Math.min(Math.max(0, box.w - 4), offset * 7),
      y: box.y + 2,
      height: Math.max(12, Math.min(18, box.h - 2)),
    };
  }

  getCursorRectByPath(sec: number, parentPara: number, pathJson: string, offset: number): CursorRect | null {
    const path = normalizeCellPath(pathJson);
    if (path.length === 0) return null;
    const resolved = this.resolveCellPathContext(sec, parentPara, path);
    if (!resolved) return null;
    const outer = path[0];
    const outerTable = this.getCachedTable(sec, parentPara, outer.controlIndex);
    let box = outerTable?.bboxes.find((b) => b.cellIdx === outer.cellIndex);
    if (path.length > 1) {
      const targetTable = this.cachedTableForPath(sec, parentPara, path);
      const last = path[path.length - 1];
      const innerBox = targetTable?.bboxes.find((b) => b.cellIdx === last.cellIndex);
      if (innerBox) box = innerBox;
      else if (targetTable) {
        box = {
          cellIdx: last.cellIndex,
          row: Math.floor(last.cellIndex / Math.max(1, targetTable.colCount)),
          col: last.cellIndex % Math.max(1, targetTable.colCount),
          rowSpan: 1,
          colSpan: 1,
          pageIndex: box?.pageIndex ?? 0,
          x: box?.x ?? 0,
          y: box?.y ?? 0,
          w: box?.w ?? 0,
          h: box?.h ?? 0,
        };
      }
    }
    if (!box) return null;
    return {
      pageIndex: box.pageIndex,
      x: box.x + Math.min(Math.max(0, box.w - 4), offset * 7),
      y: box.y + 2,
      height: Math.max(12, Math.min(18, box.h - 2)),
    };
  }
  getCursorRectByPathNear(sec: number, parentPara: number, pathJson: string, offset: number): CursorRect | null {
    return this.getCursorRectByPath(sec, parentPara, pathJson, offset);
  }
  getCursorRectOnLineByPath(sec: number, parentPara: number, pathJson: string, offset: number): CursorRect | null {
    return this.getCursorRectByPath(sec, parentPara, pathJson, offset);
  }
  getCursorRectInFootnote(sec: number, para: number, _ctrl: number, _fnPara: number, offset: number): CursorRect | null {
    return this.getCursorRect(sec, para, offset);
  }
  getCursorRectInNote(sec: number, para: number, _ctrl: number, _fnPara: number, offset: number): CursorRect | null {
    return this.getCursorRect(sec, para, offset);
  }
  getCursorRectInHeaderFooter(_sec: number, isHeader: boolean, _applyTo: number, _hfPara: number, offset: number): CursorRect | null {
    return {
      pageIndex: 0,
      x: DEFAULT_MARGIN_SIDE_PX + offset * 7,
      y: isHeader ? DEFAULT_MARGIN_TOP_PX : DEFAULT_PAGE_HEIGHT_PX - DEFAULT_MARGIN_BOTTOM_PX - DEFAULT_MARGIN_HF_PX,
      height: 16,
    };
  }

  hitTest(pageIndex: number, x: number, y: number): HitTestResult {
    if (!this.sessionId) return { sectionIndex: 0, paragraphIndex: 0, charOffset: 0 };
    // Check cached table cell bboxes first so clicks inside a table enter the exact cell in O(1).
    for (let s = 0; s < this._sections.length; s += 1) {
      const sec = this._sections[s];
      for (let p = 0; p < sec.paragraphs.length; p += 1) {
        const para = sec.paragraphs[p];
        for (const [tableIdx, table] of para.tables) {
          for (const box of table.bboxes) {
            if (box.pageIndex !== pageIndex) continue;
            if (x >= box.x && x <= box.x + box.w && y >= box.y && y <= box.y + box.h) {
              const cellLen = this.getCellParagraphLength(s, p, tableIdx, box.cellIdx, 0);
              return {
                sectionIndex: s,
                paragraphIndex: 0,
                charOffset: cellLen,
                parentParaIndex: p,
                controlIndex: tableIdx,
                cellIndex: box.cellIdx,
                cellParaIndex: 0,
                cellPath: [{ controlIndex: tableIdx, cellIndex: box.cellIdx, cellParaIndex: 0 }],
              };
            }
          }
        }
      }
    }
    // Check debugOps on the cached PageLayerTree for body paragraph hit.
    const tree = this.pageTreeCache.get(pageIndex);
    if (tree?.debugOps) {
      let best: { s: number; p: number; dist: number; x: number; w: number } | null = null;
      for (const op of tree.debugOps) {
        if (typeof op.label !== 'string' || typeof op.x !== 'number' || typeof op.y !== 'number') continue;
        const m = /^s(\d+):pi=(\d+)/.exec(op.label);
        if (!m) continue;
        const h = op.height && op.height > 0 ? op.height : 18;
        const w = op.width && op.width > 0 ? op.width : 400;
        const dy = y < op.y ? op.y - y : y > op.y + h ? y - (op.y + h) : 0;
        const dx = x < op.x ? op.x - x : x > op.x + w ? x - (op.x + w) : 0;
        const dist = dy * 10 + dx;
        if (!best || dist < best.dist) {
          best = { s: Number(m[1]), p: Number(m[2]), dist, x: op.x, w };
        }
      }
      if (best) {
        const pLen = this.getParagraphLength(best.s, best.p);
        const ratio = best.w > 0 ? Math.max(0, Math.min(1, (x - best.x) / best.w)) : 0;
        return {
          sectionIndex: best.s,
          paragraphIndex: best.p,
          charOffset: Math.round(ratio * pLen),
        };
      }
    }
    return { sectionIndex: 0, paragraphIndex: 0, charOffset: 0 };
  }

  hitTestBodyFootnoteMarker(): BodyFootnoteMarkerHit { return { hit: false }; }
  hitTestFootnote(): { hit: false } { return { hit: false }; }
  hitTestInFootnote(): { hit: false } { return { hit: false }; }
  hitTestHeaderFooter(): { hit: false } { return { hit: false }; }
  hitTestInHeaderFooter(): { hit: false } { return { hit: false }; }
  hitTestInHeaderFooterTarget(): { hit: false } { return { hit: false }; }

  getSelectionRects(
    sectionIndex: number,
    startPara: number,
    startOffset: number,
    endPara: number,
    endOffset: number,
  ): SelectionRect[] {
    if (!this.sessionId) return [];
    const key = `${sectionIndex}:${startPara}:${startOffset}:${endPara}:${endOffset}`;
    const cached = this.selectionRectCache.get(key);
    if (cached) return cached;
    const out: SelectionRect[] = [];
    for (let p = startPara; p <= endPara; p += 1) {
      const startRect = this.getCursorRect(sectionIndex, p, p === startPara ? startOffset : 0);
      const pLen = this.getParagraphLength(sectionIndex, p);
      const endOff = p === endPara ? endOffset : pLen;
      if (startRect) {
        const width = Math.max(4, (endOff - (p === startPara ? startOffset : 0)) * 7);
        out.push({ pageIndex: startRect.pageIndex, x: startRect.x, y: startRect.y, width, height: startRect.height });
      }
    }
    return out;
  }

  getSelectionRectsInCell(
    sec: number,
    parentPara: number,
    controlIndex: number,
    cellIndex: number,
    cellPara: number,
    startOffset: number,
    _endCellPara?: number,
    endOffset?: number,
    pageHints?: { startPageHint?: number },
  ): SelectionRect[] {
    if (!this.sessionId) return [];
    const rect = this.getCursorRectInCell(sec, parentPara, controlIndex, cellIndex, cellPara, startOffset);
    if (!rect) return [];
    const end = endOffset ?? startOffset;
    const width = Math.max(4, Math.abs(end - startOffset) * 7);
    if (pageHints?.startPageHint !== undefined && pageHints.startPageHint !== rect.pageIndex) return [];
    return [{ pageIndex: rect.pageIndex, x: rect.x, y: rect.y, width, height: rect.height }];
  }
  getSelectionRectsInCellByPath(
    sec: number,
    parentPara: number,
    pathJson: string,
    cellPara: number,
    startOffset: number,
    _endCellPara?: number,
    endOffset?: number,
    pageHints?: { startPageHint?: number },
  ): SelectionRect[] {
    const path = normalizeCellPath(pathJson);
    if (path.length === 0) return [];
    const rect = this.getCursorRectByPath(sec, parentPara, JSON.stringify(path), startOffset);
    if (!rect) return [];
    const end = endOffset ?? startOffset;
    const width = Math.max(4, Math.abs(end - startOffset) * 7);
    if (pageHints?.startPageHint !== undefined && pageHints.startPageHint !== rect.pageIndex) return [];
    void cellPara;
    return [{ pageIndex: rect.pageIndex, x: rect.x, y: rect.y, width, height: rect.height }];
  }
  getSelectionRectsInFootnote(): SelectionRect[] { return []; }
  getSelectionRectsInHeaderFooter(): SelectionRect[] { return []; }

  getLineInfo(sectionIndex: number, paraIndex: number, _charOffset: number): LineInfo {
    const len = this.getParagraphLength(sectionIndex, paraIndex);
    return { lineIndex: 0, lineCount: 1, charStart: 0, charEnd: len };
  }
  getLineInfoInCell(sec: number, ppi: number, ci: number, cellIdx: number, cellPara: number): LineInfo {
    const len = this.getCellParagraphLength(sec, ppi, ci, cellIdx, cellPara);
    return { lineIndex: 0, lineCount: 1, charStart: 0, charEnd: len };
  }
  getLineInfoInCellByPath(sec: number, ppi: number, pathJson: string): LineInfo {
    const path = normalizeCellPath(pathJson);
    const resolved = this.resolveCellPathContext(sec, ppi, path);
    if (!resolved) return { lineIndex: 0, lineCount: 1, charStart: 0, charEnd: 0 };
    return { lineIndex: 0, lineCount: 1, charStart: 0, charEnd: Array.from(resolved.text).length };
  }

  moveVertical(sectionIndex: number, paraIndex: number, charOffset: number, direction: number): MoveVerticalResult {
    const count = this.getParagraphCount(sectionIndex);
    const nextPara = Math.max(0, Math.min(count - 1, paraIndex + (direction >= 0 ? 1 : -1)));
    const nextLen = this.getParagraphLength(sectionIndex, nextPara);
    const nextOffset = Math.min(charOffset, nextLen);
    const caret = this.getCursorRect(sectionIndex, nextPara, nextOffset) ?? {
      pageIndex: 0, x: DEFAULT_MARGIN_SIDE_PX, y: DEFAULT_MARGIN_TOP_PX + DEFAULT_MARGIN_HF_PX, height: 18,
    };
    return {
      sectionIndex, paragraphIndex: nextPara, charOffset: nextOffset,
      pageIndex: caret.pageIndex, x: caret.x, y: caret.y, height: caret.height,
    };
  }
  moveVerticalByPath(sectionIndex: number, parentPara: number, _pathJson: string, charOffset: number, direction: number): MoveVerticalResult {
    return this.moveVertical(sectionIndex, parentPara, charOffset, direction);
  }

  // ── Text Editing (Optimistic Cache + Serialized FIFO Queue) ──────────────

  insertText(sectionIndex: number, paraIndex: number, charOffset: number, text: string): string {
    this.requireSessionId();
    this.optimisticInsertText(sectionIndex, paraIndex, charOffset, text);
    const nextOffset = charOffset + [...text].length;
    this._caretPos = { section: sectionIndex, para: paraIndex, offset: nextOffset };
    this.enqueueCommand({ InsertText: { section: sectionIndex, paragraph: paraIndex, char_offset: charOffset, text } }, false);
    return JSON.stringify({ ok: true, charOffset: nextOffset });
  }

  insertTextLogical(sectionIndex: number, paraIndex: number, charOffset: number, text: string): string {
    return this.insertText(sectionIndex, paraIndex, charOffset, text);
  }

  deleteText(sectionIndex: number, paraIndex: number, charOffset: number, count: number): string {
    this.requireSessionId();
    this.optimisticDeleteText(sectionIndex, paraIndex, charOffset, count);
    this._caretPos = { section: sectionIndex, para: paraIndex, offset: charOffset };
    this.enqueueCommand({ DeleteText: { section: sectionIndex, paragraph: paraIndex, char_offset: charOffset, char_len: count } }, false);
    return JSON.stringify({ ok: true, charOffset });
  }

  replaceText(sectionIndex: number, paraIndex: number, charOffset: number, length: number, newText: string): { ok: boolean; charOffset?: number; newLength?: number } {
    this.requireSessionId();
    this.optimisticDeleteText(sectionIndex, paraIndex, charOffset, length);
    this.optimisticInsertText(sectionIndex, paraIndex, charOffset, newText);
    const nextOffset = charOffset + [...newText].length;
    this._caretPos = { section: sectionIndex, para: paraIndex, offset: nextOffset };
    this.enqueueCommand({ ReplaceText: { section: sectionIndex, paragraph: paraIndex, char_offset: charOffset, char_len: length, replacement: newText } }, false);
    return { ok: true, charOffset: nextOffset, newLength: this.getParagraphLength(sectionIndex, paraIndex) };
  }

  replaceBodyTextLocal(sectionIndex: number, paraIndex: number, charOffset: number, length: number, newText: string): LocalBodyTextReplaceResult {
    const res = this.replaceText(sectionIndex, paraIndex, charOffset, length, newText);
    return { ok: true, charOffset: res.charOffset ?? charOffset, documentPaginationPending: false, flowChanged: true };
  }

  splitParagraph(sectionIndex: number, paraIndex: number, charOffset: number): string {
    this.requireSessionId();
    this.optimisticSplitParagraph(sectionIndex, paraIndex, charOffset);
    this._caretPos = { section: sectionIndex, para: paraIndex + 1, offset: 0 };
    this.enqueueCommand({ SplitParagraph: { section: sectionIndex, paragraph: paraIndex, char_offset: charOffset } }, true);
    return JSON.stringify({ ok: true, paraIdx: paraIndex + 1, charOffset: 0 });
  }

  mergeParagraph(sectionIndex: number, paraIndex: number): string {
    if (paraIndex <= 0) return JSON.stringify({ ok: false, error: '첫 번째 문단은 이전 문단과 합칠 수 없습니다.' });
    this.requireSessionId();
    const prevLen = this.optimisticMergeParagraph(sectionIndex, paraIndex);
    this._caretPos = { section: sectionIndex, para: paraIndex - 1, offset: prevLen };
    this.enqueueCommand({ MergeParagraph: { section: sectionIndex, paragraph: paraIndex - 1 } }, true);
    return JSON.stringify({ ok: true, paraIdx: paraIndex - 1, charOffset: prevLen });
  }

  deleteRange(sectionIndex: number, startPara: number, startOffset: number, endPara: number, endOffset: number): string {
    if (startPara > endPara || (startPara === endPara && startOffset > endOffset)) {
      return JSON.stringify({ ok: false, error: '삭제 범위가 올바르지 않습니다.' });
    }
    this.requireSessionId();
    this.runInBatch(() => {
      if (startPara === endPara) {
        const len = Math.max(0, endOffset - startOffset);
        if (len > 0) this.deleteText(sectionIndex, startPara, startOffset, len);
      } else {
        const firstLen = this.getParagraphLength(sectionIndex, startPara);
        if (firstLen > startOffset) {
          this.optimisticDeleteText(sectionIndex, startPara, startOffset, firstLen - startOffset);
          this.enqueueCommand({ DeleteText: { section: sectionIndex, paragraph: startPara, char_offset: startOffset, char_len: firstLen - startOffset } }, false);
        }
        if (endOffset > 0) {
          this.optimisticDeleteText(sectionIndex, endPara, 0, endOffset);
          this.enqueueCommand({ DeleteText: { section: sectionIndex, paragraph: endPara, char_offset: 0, char_len: endOffset } }, false);
        }
        for (let p = endPara - 1; p > startPara; p -= 1) {
          const sec = this._sections[sectionIndex];
          if (sec && p < sec.paragraphs.length) {
            sec.paragraphs.splice(p, 1);
            sec.totalParagraphs = Math.max(1, sec.totalParagraphs - 1);
            this._paraCounts[sectionIndex] = sec.totalParagraphs;
          }
          this.enqueueCommand({ DeleteParagraph: { section: sectionIndex, index: p } }, false);
        }
        this.optimisticMergeParagraph(sectionIndex, startPara + 1);
        this.enqueueCommand({ MergeParagraph: { section: sectionIndex, paragraph: startPara } }, true);
      }
    });
    return JSON.stringify({ ok: true, paraIdx: startPara, charOffset: startOffset });
  }

  insertPageBreak(sectionIndex: number, paraIndex: number, charOffset: number): string {
    this.requireSessionId();
    this.enqueueCommand({ InsertControlCode: { section: sectionIndex, paragraph: paraIndex, char_offset: charOffset, kind: 'PageBreak' } }, true);
    return JSON.stringify({ ok: true });
  }

  insertColumnBreak(sectionIndex: number, paraIndex: number, charOffset: number): string {
    this.requireSessionId();
    this.enqueueCommand({ InsertControlCode: { section: sectionIndex, paragraph: paraIndex, char_offset: charOffset, kind: 'ColumnBreak' } }, true);
    return JSON.stringify({ ok: true });
  }

  insertColumnBreakByPath(sectionIndex: number, paraIndex: number, _pathJson: string, charOffset: number): string {
    return this.insertColumnBreak(sectionIndex, paraIndex, charOffset);
  }

  // ── Formatting & Styles ──────────────────────────────────────────────────

  getCharPropertiesAt(): CharProperties { return defaultCharProperties(); }
  getCellCharPropertiesAt(): CharProperties { return defaultCharProperties(); }
  getCellCharPropertiesAtByPath(): CharProperties { return defaultCharProperties(); }
  getCharPropertiesInHeaderFooter(): CharProperties { return defaultCharProperties(); }

  private buildCharFormatSpec(
    props: Record<string, unknown>,
    base: Record<string, unknown>,
  ): Record<string, unknown> {
    const spec: Record<string, unknown> = { ...base };
    const boolKeys = [
      'bold', 'italic', 'strikethrough', 'strikeout', 'superscript', 'subscript',
      'kerning', 'emboss', 'engrave',
    ];
    for (const key of boolKeys) {
      if (typeof props[key] === 'boolean') spec[key] = props[key];
    }
    if (typeof props.underline === 'boolean' || typeof props.underline === 'string') {
      spec.underline = props.underline;
    }
    if (typeof props.underlineType === 'string') spec.underlineType = props.underlineType;
    if (typeof props.underlineShape === 'number' || typeof props.underlineShape === 'string') {
      spec.underlineShape = props.underlineShape;
    }
    if (typeof props.underlineColor === 'string') spec.underlineColor = props.underlineColor;
    if (typeof props.strikeShape === 'number' || typeof props.strikeShape === 'string') {
      spec.strikeShape = props.strikeShape;
    }
    if (typeof props.strikeColor === 'string') spec.strikeColor = props.strikeColor;
    if (typeof props.fontName === 'string') spec.fontName = props.fontName;
    if (typeof props.fontSize === 'number') spec.fontSize = props.fontSize;
    else if (typeof props.fontSizePt === 'number') spec.fontSizePt = props.fontSizePt;
    if (typeof props.textColor === 'string') spec.textColor = props.textColor;
    else if (typeof props.colorHex === 'string') spec.colorHex = props.colorHex;
    if (typeof props.shadeColor === 'string' || props.shadeColor === null) spec.shadeColor = props.shadeColor;
    else if (typeof props.shadeColorHex === 'string' || props.shadeColorHex === null) spec.shadeColorHex = props.shadeColorHex;
    if (typeof props.outlineType === 'number' || typeof props.outlineType === 'string') {
      spec.outlineType = props.outlineType;
    }
    if (typeof props.shadowType === 'number' || typeof props.shadowType === 'string') {
      spec.shadowType = props.shadowType;
    }
    if (typeof props.shadowColor === 'string') spec.shadowColor = props.shadowColor;
    if (typeof props.shadowOffsetX === 'number') spec.shadowOffsetX = props.shadowOffsetX;
    if (typeof props.shadowOffsetY === 'number') spec.shadowOffsetY = props.shadowOffsetY;
    if (typeof props.emphasisDot === 'number' || typeof props.emphasisDot === 'string') {
      spec.emphasisDot = props.emphasisDot;
    }
    if (typeof props.spacingPercent === 'number') spec.spacingPercent = props.spacingPercent;
    if (typeof props.ratioPercent === 'number') spec.ratioPercent = props.ratioPercent;
    return spec;
  }

  private buildParaFormatSpec(
    props: Record<string, unknown>,
    base: Record<string, unknown>,
    cached?: CachedParagraph,
  ): Record<string, unknown> {
    const spec: Record<string, unknown> = { ...base };
    if (typeof props.alignment === 'string') {
      const mapped = ALIGN_TO_HWP2X[props.alignment];
      if (mapped) {
        spec.alignment = mapped;
        if (cached) cached.paraProps.alignment = mapped;
      }
    }
    if (typeof props.lineSpacing === 'number') {
      spec.lineSpacing = props.lineSpacing;
      if (cached) cached.paraProps.lineSpacing = props.lineSpacing;
    }
    if (typeof props.lineSpacingType === 'string') spec.lineSpacingType = props.lineSpacingType;
    else if (typeof props.lineSpacingKind === 'string') spec.lineSpacingKind = props.lineSpacingKind;
    if (typeof props.indent === 'number') {
      spec.indentHu = props.indent;
      if (cached) cached.paraProps.indent = props.indent;
    } else if (typeof props.indentHu === 'number') {
      spec.indentHu = props.indentHu;
      if (cached) cached.paraProps.indent = props.indentHu;
    }
    if (typeof props.marginLeft === 'number') {
      spec.marginLeftHu = props.marginLeft;
      if (cached) cached.paraProps.marginLeft = props.marginLeft;
    } else if (typeof props.marginLeftHu === 'number') {
      spec.marginLeftHu = props.marginLeftHu;
      if (cached) cached.paraProps.marginLeft = props.marginLeftHu;
    }
    if (typeof props.marginRight === 'number') {
      spec.marginRightHu = props.marginRight;
      if (cached) cached.paraProps.marginRight = props.marginRight;
    } else if (typeof props.marginRightHu === 'number') {
      spec.marginRightHu = props.marginRightHu;
      if (cached) cached.paraProps.marginRight = props.marginRightHu;
    }
    if (typeof props.spacingBefore === 'number') {
      spec.spaceBeforeHu = props.spacingBefore;
      if (cached) cached.paraProps.spacingBefore = props.spacingBefore;
    } else if (typeof props.spaceBeforeHu === 'number') {
      spec.spaceBeforeHu = props.spaceBeforeHu;
      if (cached) cached.paraProps.spacingBefore = props.spaceBeforeHu;
    }
    if (typeof props.spacingAfter === 'number') {
      spec.spaceAfterHu = props.spacingAfter;
      if (cached) cached.paraProps.spacingAfter = props.spacingAfter;
    } else if (typeof props.spaceAfterHu === 'number') {
      spec.spaceAfterHu = props.spaceAfterHu;
      if (cached) cached.paraProps.spacingAfter = props.spaceAfterHu;
    }
    if (typeof props.widowOrphan === 'boolean') spec.widowOrphan = props.widowOrphan;
    if (typeof props.keepWithNext === 'boolean') spec.keepWithNext = props.keepWithNext;
    if (typeof props.keepLines === 'boolean') spec.keepLines = props.keepLines;
    else if (typeof props.keepLinesTogether === 'boolean') spec.keepLinesTogether = props.keepLinesTogether;
    if (typeof props.pageBreakBefore === 'boolean') spec.pageBreakBefore = props.pageBreakBefore;
    if (typeof props.verticalAlign === 'number' || typeof props.verticalAlign === 'string') {
      spec.verticalAlign = props.verticalAlign;
    }
    return spec;
  }

  applyCharFormat(sectionIndex: number, paraIndex: number, startOffset: number, endOffset: number, propsJson: string): string {
    this.requireSessionId();
    const props = parseWasmRecord(propsJson, 'applyCharFormat');
    const spec = this.buildCharFormatSpec(props, {
      section: sectionIndex, paragraph: paraIndex, startChar: startOffset, endChar: endOffset,
    });
    this.enqueueMutationOp('applyCharFormat', { specJson: JSON.stringify(spec) }, false);
    return JSON.stringify({ ok: true });
  }

  applyCharFormatInCell(
    sectionIndex: number,
    parentPara: number,
    controlIndex: number,
    cellIndex: number,
    cellPara: number,
    startOffset: number,
    endOffset: number,
    propsJson: string,
  ): string {
    this.requireSessionId();
    const props = parseWasmRecord(propsJson, 'applyCharFormatInCell');
    const { row, col } = this.cellCoordsFromIndex(sectionIndex, parentPara, controlIndex, cellIndex);
    const spec = this.buildCharFormatSpec(props, {});
    this.enqueueMutationOp('applyCharFormatInCell', {
      section: sectionIndex,
      para: parentPara,
      tableIndex: controlIndex,
      row,
      col,
      cellPara,
      startChar: startOffset,
      endChar: endOffset,
      propsJson: JSON.stringify(spec),
    }, false);
    return JSON.stringify({ ok: true });
  }
  applyCharFormatInCellByPath(
    sec: number,
    parentPara: number,
    pathJson: string,
    startOffset: number,
    endOffset: number,
    propsJson: string,
  ): string {
    const parsed = parseSingleCellPath(pathJson);
    if (!parsed) return UNSUPPORTED_JSON;
    return this.applyCharFormatInCell(
      sec,
      parentPara,
      parsed.controlIndex,
      parsed.cellIndex,
      parsed.cellParaIndex,
      startOffset,
      endOffset,
      propsJson,
    );
  }
  applyCharFormatInHeaderFooter(): string { return UNSUPPORTED_JSON; }

  getParaPropertiesAt(sectionIndex: number, paraIndex: number): ParaProperties {
    const p = this._sections[sectionIndex]?.paragraphs[paraIndex];
    if (p) return { ...p.paraProps };
    return { ...defaultParaProperties(), paraShapeId: 0 };
  }
  getCellParaPropertiesAt(): ParaProperties { return { ...defaultParaProperties(), paraShapeId: 0 }; }
  getCellParaPropertiesAtByPath(): ParaProperties { return { ...defaultParaProperties(), paraShapeId: 0 }; }

  applyParaFormat(sectionIndex: number, paraIndex: number, propsJson: string): string {
    this.requireSessionId();
    const props = parseWasmRecord(propsJson, 'applyParaFormat');
    const cached = this.ensureCachedParagraph(sectionIndex, paraIndex);
    const spec = this.buildParaFormatSpec(props, { section: sectionIndex, paragraph: paraIndex }, cached);
    if (typeof props.headType === 'string') {
      const kind = props.headType === 'Outline' ? 'Outline' : props.headType === 'Number' ? 'Number' : props.headType === 'Bullet' ? 'Bullet' : 'None';
      const headingId = typeof props.numberingId === 'number' ? props.numberingId : (kind === 'None' ? 0 : 1);
      const level = typeof props.paraLevel === 'number' ? props.paraLevel : 0;
      cached.paraProps.headType = kind;
      cached.paraProps.numberingId = headingId;
      cached.paraProps.paraLevel = level;
      this.enqueueCommand({ ToggleList: { section: sectionIndex, paragraph: paraIndex, kind, heading_id: headingId, level } }, true);
    } else if (typeof props.paraLevel === 'number') {
      spec.paraLevel = props.paraLevel;
      cached.paraProps.paraLevel = props.paraLevel;
    }
    if (typeof props.numberingId === 'number' && typeof props.headType !== 'string') {
      spec.numberingId = props.numberingId;
      cached.paraProps.numberingId = props.numberingId;
    }
    if (Object.keys(spec).length > 2) {
      this.enqueueMutationOp('applyParaFormat', { specJson: JSON.stringify(spec) }, true);
    }
    return JSON.stringify({ ok: true });
  }

  applyParaFormatInCell(
    sectionIndex: number,
    parentPara: number,
    controlIndex: number,
    cellIndex: number,
    cellPara: number,
    propsJson: string,
  ): string {
    this.requireSessionId();
    const props = parseWasmRecord(propsJson, 'applyParaFormatInCell');
    const { row, col } = this.cellCoordsFromIndex(sectionIndex, parentPara, controlIndex, cellIndex);
    const spec = this.buildParaFormatSpec(props, {});
    if (typeof props.headType === 'string') spec.headType = props.headType;
    if (typeof props.paraLevel === 'number') spec.paraLevel = props.paraLevel;
    if (typeof props.numberingId === 'number') spec.numberingId = props.numberingId;
    if (Object.keys(spec).length > 0) {
      this.enqueueMutationOp('applyParaFormatInCell', {
        section: sectionIndex,
        para: parentPara,
        tableIndex: controlIndex,
        row,
        col,
        cellPara,
        propsJson: JSON.stringify(spec),
      }, true);
    }
    return JSON.stringify({ ok: true });
  }
  applyParaFormatInCellByPath(): string { return UNSUPPORTED_JSON; }
  applyParaFormatInFootnote(): string { return UNSUPPORTED_JSON; }
  applyParaFormatInHf(): string { return UNSUPPORTED_JSON; }

  getStyleList(): StyleEntry[] { return this._styles.slice(); }

  getStyleAt(sectionIndex: number, paraIndex: number): { id: number; name: string } {
    const p = this._sections[sectionIndex]?.paragraphs[paraIndex];
    const styleId = p?.styleId ?? 0;
    const match = this._styles.find((s) => s.id === styleId);
    return { id: styleId, name: match?.name ?? '바탕글' };
  }
  getCellStyleAt(): { id: number; name: string } { return { id: 0, name: '바탕글' }; }
  getCellStyleAtByPath(): { id: number; name: string } { return { id: 0, name: '바탕글' }; }
  getStyleDetail(styleId: number): Record<string, unknown> {
    return this._styles.find((s) => s.id === styleId)
      ?? { id: styleId, name: '바탕글', englishName: 'Normal', type: 0, nextStyleId: 0, paraShapeId: 0, charShapeId: 0 };
  }

  applyStyle(sectionIndex: number, paraIndex: number, styleId: number): string {
    this.requireSessionId();
    const cached = this.ensureCachedParagraph(sectionIndex, paraIndex);
    cached.styleId = styleId;
    this.enqueueMutationOp('applyStyle', { section: sectionIndex, para: paraIndex, styleId }, true);
    return JSON.stringify({ ok: true });
  }
  applyCellStyle(): string { return UNSUPPORTED_JSON; }
  applyCellStyleByPath(): string { return UNSUPPORTED_JSON; }

  createStyle(json: string): number {
    this.requireSessionId();
    const spec = parseWasmRecord(json, 'createStyle');
    const name = strOr(spec.name, '새 스타일');
    const englishName = strOr(spec.englishName, '');
    const paraShapeId = numOr(spec.paraShapeId, 0);
    const charShapeId = numOr(spec.charShapeId, 0);
    const id = this._styles.length;
    this._styles.push({ id, name, englishName, paraShapeId, charShapeId, type: 0, nextStyleId: id });
    this.enqueueCommand({
      CreateStyle: { name, english_name: englishName, para_shape_id: paraShapeId, char_shape_id: charShapeId },
    }, true);
    return id;
  }

  updateStyle(): boolean { return false; }
  updateStyleShapes(): boolean { return false; }
  deleteStyle(): boolean { return false; }
  setCharShapeId(): void {}
  setParaShapeId(sectionIndex: number, paraIndex: number, paraShapeId: number): void {
    const saved = this.paraShapePropsById.get(paraShapeId);
    if (!saved) return;
    this.applyParaFormat(sectionIndex, paraIndex, JSON.stringify({
      alignment: saved.alignment, lineSpacing: saved.lineSpacing, indent: saved.indent,
      marginLeft: saved.marginLeft, marginRight: saved.marginRight, spacingBefore: saved.spacingBefore,
      spacingAfter: saved.spacingAfter, headType: saved.headType ?? 'None',
      numberingId: saved.numberingId ?? 0, paraLevel: saved.paraLevel ?? 0,
    }));
  }
  setCellParaShapeId(): void {}
  setCellParaShapeIdByPath(): void {}
  getCharShapeRuns(): CharShapeRun[] { return []; }
  getCharShapeRunsInCellByPath(): CharShapeRun[] { return []; }
  setCharShapeRuns(): void {}
  setCharShapeRunsInCellByPath(): void {}
  findOrCreateFontId(): number { return 0; }
  findOrCreateFontIdForLang(): number { return 0; }
  resolveFontSlotIds(): number[] { return [0, 0, 0, 0, 0, 0, 0]; }
  ensureDefaultBullet(): number { return 1; }
  ensureDefaultNumbering(): number { return 1; }
  createNumbering(json: string): number { return this.doc?.createNumbering(json) ?? 1; }
  getBulletList(): unknown[] { return []; }

  // ── Tables (O(1) Cached Reads + Native Mutations) ────────────────────────

  createTable(
    sectionIndex: number,
    paraIndex: number,
    _charOffset: number,
    rowCount: number,
    colCount: number,
    extraProps?: { treatAsChar?: boolean; repeatHeader?: boolean; pageBreak?: 'None' | 'Cell' | 'Table' | number },
  ): { ok: boolean; paraIdx: number; controlIdx: number } {
    this.requireSessionId();
    const para = this.ensureCachedParagraph(sectionIndex, paraIndex);
    const controlIdx = para.tables.size;
    const cells = new Map<string, CachedCell>();
    for (let r = 0; r < rowCount; r += 1) {
      for (let c = 0; c < colCount; c += 1) {
        cells.set(`${r}:${c}`, { row: r, col: c, rowSpan: 1, colSpan: 1, paragraphs: [''] });
      }
    }
    const treatAsChar = typeof extraProps?.treatAsChar === 'boolean' ? extraProps.treatAsChar : true;
    const repeatHeader = typeof extraProps?.repeatHeader === 'boolean' ? extraProps.repeatHeader : true;
    const pageBreakVariant: 'None' | 'Cell' | 'Table' =
      extraProps?.pageBreak === 0 || extraProps?.pageBreak === 'None'
        ? 'None'
        : extraProps?.pageBreak === 2 || extraProps?.pageBreak === 'Table'
          ? 'Table'
          : 'Cell';
    const pageBreakCode = pageBreakVariant === 'None' ? 0 : pageBreakVariant === 'Table' ? 2 : 1;
    para.controls.push({ kind: 'table', char_offset: 0 });
    para.tables.set(controlIdx, {
      tableIndex: controlIdx,
      rowCount,
      colCount,
      cellCount: rowCount * colCount,
      bboxes: [],
      cells,
      treatAsChar,
      repeatHeader,
      pageBreak: pageBreakCode,
      cellSpacing: 0,
    });
    const hasExplicitProps =
      extraProps !== undefined
      && (extraProps.treatAsChar !== undefined || extraProps.repeatHeader !== undefined || extraProps.pageBreak !== undefined);
    if (this.txDepth > 0 && this.txCommandBuffer !== null) {
      this.enqueueCommand({ InsertTable: { section: sectionIndex, paragraph_index: paraIndex, rows: rowCount, cols: colCount } }, true);
      if (hasExplicitProps) {
        this.enqueueCommand({
          SetTableProperties: {
            section: sectionIndex,
            paragraph: paraIndex,
            table_index: controlIdx,
            repeat_header: extraProps.repeatHeader ?? null,
            page_break: extraProps.pageBreak !== undefined ? pageBreakVariant : null,
            cell_spacing_hu: null,
            treat_as_char: extraProps.treatAsChar ?? null,
          },
        }, true);
      }
    } else if (hasExplicitProps) {
      this.enqueueMutationOp('createTable', {
        section: sectionIndex,
        para: paraIndex,
        rows: rowCount,
        cols: colCount,
        ...(extraProps.treatAsChar !== undefined ? { treatAsChar: extraProps.treatAsChar } : {}),
        ...(extraProps.repeatHeader !== undefined ? { repeatHeader: extraProps.repeatHeader } : {}),
        ...(extraProps.pageBreak !== undefined ? { pageBreak: pageBreakVariant } : {}),
      }, true);
    } else {
      this.enqueueCommand({ InsertTable: { section: sectionIndex, paragraph_index: paraIndex, rows: rowCount, cols: colCount } }, true);
    }
    return { ok: true, paraIdx: paraIndex, controlIdx };
  }

  createTableEx(optionsJson: string | Record<string, unknown>): { ok: boolean; paraIdx: number; controlIdx: number } {
    const opts = typeof optionsJson === 'string' ? parseWasmRecord(optionsJson, 'createTableEx') : optionsJson;
    const extraProps: { treatAsChar?: boolean; repeatHeader?: boolean; pageBreak?: 'None' | 'Cell' | 'Table' | number } = {};
    if (typeof opts.treatAsChar === 'boolean') extraProps.treatAsChar = opts.treatAsChar;
    if (typeof opts.repeatHeader === 'boolean') extraProps.repeatHeader = opts.repeatHeader;
    if (
      opts.pageBreak === 'None' || opts.pageBreak === 'Cell' || opts.pageBreak === 'Table'
      || opts.pageBreak === 0 || opts.pageBreak === 1 || opts.pageBreak === 2
    ) {
      extraProps.pageBreak = opts.pageBreak;
    }
    return this.createTable(
      numOr(opts.sectionIdx, 0), numOr(opts.paraIdx, 0), numOr(opts.charOffset, 0),
      numOr(opts.rowCount, 2), numOr(opts.colCount, 2),
      Object.keys(extraProps).length > 0 ? extraProps : undefined,
    );
  }
  createTableInCellByPath(): { ok: boolean; paraIdx: number; controlIdx: number } { return { ok: false, paraIdx: 0, controlIdx: 0 }; }

  private getCachedTable(sec: number, ppi: number, ci: number): CachedTable | undefined {
    return this._sections[sec]?.paragraphs[ppi]?.tables.get(ci);
  }

  getTableDimensions(sectionIndex: number, parentPara: number, controlIndex: number): TableDimensions {
    const t = this.getCachedTable(sectionIndex, parentPara, controlIndex);
    return t ? { rowCount: t.rowCount, colCount: t.colCount, cellCount: t.cellCount } : { rowCount: 0, colCount: 0, cellCount: 0 };
  }

  getTableDimensionsByPath(sectionIndex: number, parentPara: number, pathJson: string): TableDimensions {
    const table = this.cachedTableForPath(sectionIndex, parentPara, normalizeCellPath(pathJson));
    return table
      ? { rowCount: table.rowCount, colCount: table.colCount, cellCount: table.cellCount }
      : { rowCount: 0, colCount: 0, cellCount: 0 };
  }

  private cellCoordsFromIndex(sectionIndex: number, parentPara: number, controlIndex: number, cellIndex: number): { row: number; col: number; rowCount: number; colCount: number } {
    const dims = this.getTableDimensions(sectionIndex, parentPara, controlIndex);
    const cols = Math.max(1, dims.colCount);
    return { row: Math.floor(cellIndex / cols), col: cellIndex % cols, rowCount: dims.rowCount, colCount: dims.colCount };
  }

  getCellInfo(sectionIndex: number, parentPara: number, controlIndex: number, cellIndex: number): CellInfo {
    const { row, col } = this.cellCoordsFromIndex(sectionIndex, parentPara, controlIndex, cellIndex);
    const cell = this.getCachedTable(sectionIndex, parentPara, controlIndex)?.cells.get(`${row}:${col}`);
    return { row, col, rowSpan: cell?.rowSpan ?? 1, colSpan: cell?.colSpan ?? 1 };
  }

  getCellInfoByPath(sec: number, ppi: number, pathJson: string, cellIdx?: number): CellInfo {
    const path = normalizeCellPath(pathJson);
    if (path.length === 0) return { row: 0, col: 0, rowSpan: 1, colSpan: 1 };
    const last = path[path.length - 1];
    const cellIndex = cellIdx ?? last.cellIndex;
    const table = this.cachedTableForPath(sec, ppi, path);
    if (!table) return { row: 0, col: 0, rowSpan: 1, colSpan: 1 };
    const cols = Math.max(1, table.colCount);
    const row = Math.floor(cellIndex / cols);
    const col = cellIndex % cols;
    const cell = table.cells.get(`${row}:${col}`);
    return { row, col, rowSpan: cell?.rowSpan ?? 1, colSpan: cell?.colSpan ?? 1 };
  }

  getCellParagraphCount(sectionIndex: number, parentPara: number, controlIndex: number, cellIndex: number): number {
    const { row, col } = this.cellCoordsFromIndex(sectionIndex, parentPara, controlIndex, cellIndex);
    const cell = this.getCachedTable(sectionIndex, parentPara, controlIndex)?.cells.get(`${row}:${col}`);
    return cell ? Math.max(1, cell.paragraphs.length) : 1;
  }

  getCellParagraphCountByPath(sec: number, ppi: number, pathJson: string, cellIdx?: number): number {
    void cellIdx;
    const resolved = this.resolveCellPathContext(sec, ppi, normalizeCellPath(pathJson));
    return resolved ? Math.max(1, resolved.cell.paragraphs.length) : 0;
  }

  private getCellParagraphText(sectionIndex: number, parentPara: number, controlIndex: number, cellIndex: number, cellPara: number): string {
    const { row, col } = this.cellCoordsFromIndex(sectionIndex, parentPara, controlIndex, cellIndex);
    const cell = this.getCachedTable(sectionIndex, parentPara, controlIndex)?.cells.get(`${row}:${col}`);
    return cell?.paragraphs[cellPara] ?? '';
  }

  getCellParagraphLength(sectionIndex: number, parentPara: number, controlIndex: number, cellIndex: number, cellPara: number): number {
    return [...this.getCellParagraphText(sectionIndex, parentPara, controlIndex, cellIndex, cellPara)].length;
  }

  getCellParagraphLengthByPath(sec: number, ppi: number, pathJson: string, cellParaOrLogical?: number | boolean): number {
    const path = normalizeCellPath(pathJson);
    if (path.length === 0) return 0;
    if (typeof cellParaOrLogical === 'number') {
      path[path.length - 1] = { ...path[path.length - 1], cellParaIndex: cellParaOrLogical };
    }
    const resolved = this.resolveCellPathContext(sec, ppi, path);
    return resolved ? Array.from(resolved.text).length : 0;
  }

  getTextInCell(sectionIndex: number, parentPara: number, controlIndex: number, cellIndex: number, cellPara: number, offset: number, count: number): string {
    const text = this.getCellParagraphText(sectionIndex, parentPara, controlIndex, cellIndex, cellPara);
    return [...text].slice(offset, offset + count).join('');
  }

  getTextInCellByPath(sec: number, ppi: number, pathJson: string, offset: number, count: number): string {
    const resolved = this.resolveCellPathContext(sec, ppi, normalizeCellPath(pathJson));
    if (!resolved) return '';
    return Array.from(resolved.text).slice(offset, offset + count).join('');
  }

  insertTextInCell(sectionIndex: number, parentPara: number, controlIndex: number, cellIndex: number, cellPara: number, offset: number, text: string): string {
    this.requireSessionId();
    const { row, col } = this.cellCoordsFromIndex(sectionIndex, parentPara, controlIndex, cellIndex);
    const cell = this.getCachedTable(sectionIndex, parentPara, controlIndex)?.cells.get(`${row}:${col}`);
    if (cell) {
      while (cell.paragraphs.length <= cellPara) cell.paragraphs.push('');
      const chars = [...cell.paragraphs[cellPara]];
      chars.splice(Math.max(0, Math.min(chars.length, offset)), 0, ...text);
      cell.paragraphs[cellPara] = chars.join('');
    }
    this.enqueueMutationOp('insertTextInCell', {
      section: sectionIndex, para: parentPara, tableIndex: controlIndex, row, col, cellPara, charOffset: offset, text,
    }, true);
    return JSON.stringify({ ok: true, charOffset: offset + [...text].length });
  }

  insertTextInCellByPath(sec: number, ppi: number, pathJson: string, offset: number, text: string): string {
    const parsed = parseSingleCellPath(pathJson);
    if (parsed) return this.insertTextInCell(sec, ppi, parsed.controlIndex, parsed.cellIndex, parsed.cellParaIndex, offset, text);
    const path = normalizeCellPath(pathJson);
    if (path.length === 0) return UNSUPPORTED_JSON;
    this.requireSessionId();
    const resolved = this.resolveCellPathContext(sec, ppi, path);
    if (!resolved) return UNSUPPORTED_JSON;
    const last = path[path.length - 1];
    while (resolved.cell.paragraphs.length <= last.cellParaIndex) resolved.cell.paragraphs.push('');
    const chars = [...(resolved.cell.paragraphs[last.cellParaIndex] ?? '')];
    const clamped = Math.max(0, Math.min(chars.length, offset));
    chars.splice(clamped, 0, ...text);
    resolved.cell.paragraphs[last.cellParaIndex] = chars.join('');
    this.enqueueMutationOp('insertTextInCellByPath', {
      section: sec, para: ppi, cellPath: rpcCellPath(path), charOffset: clamped, text,
    }, true);
    return JSON.stringify({ ok: true, charOffset: clamped + [...text].length });
  }

  insertTextInCellDeferredPagination(sec: number, ppi: number, ci: number, cellIdx: number, cellPara: number, offset: number, text: string): DeferredCellTextMutationResult {
    this.insertTextInCell(sec, ppi, ci, cellIdx, cellPara, offset, text);
    return { ok: true, charOffset: offset + [...text].length, paginationDeferred: false, cellFlowChanged: true, focusedPageTreePatched: false };
  }

  deleteTextInCell(sectionIndex: number, parentPara: number, controlIndex: number, cellIndex: number, cellPara: number, offset: number, count: number): string {
    this.requireSessionId();
    const { row, col } = this.cellCoordsFromIndex(sectionIndex, parentPara, controlIndex, cellIndex);
    const cell = this.getCachedTable(sectionIndex, parentPara, controlIndex)?.cells.get(`${row}:${col}`);
    if (cell && cellPara < cell.paragraphs.length) {
      const chars = [...cell.paragraphs[cellPara]];
      chars.splice(Math.max(0, Math.min(chars.length, offset)), Math.max(0, count));
      cell.paragraphs[cellPara] = chars.join('');
    }
    this.enqueueMutationOp('deleteTextInCell', {
      section: sectionIndex, para: parentPara, tableIndex: controlIndex, row, col, cellPara, charOffset: offset, len: count,
    }, true);
    return JSON.stringify({ ok: true, charOffset: offset });
  }

  deleteTextInCellByPath(sec: number, ppi: number, pathJson: string, offset: number, count: number): string {
    const parsed = parseSingleCellPath(pathJson);
    if (parsed) return this.deleteTextInCell(sec, ppi, parsed.controlIndex, parsed.cellIndex, parsed.cellParaIndex, offset, count);
    const path = normalizeCellPath(pathJson);
    if (path.length === 0) return UNSUPPORTED_JSON;
    this.requireSessionId();
    const resolved = this.resolveCellPathContext(sec, ppi, path);
    if (!resolved) return UNSUPPORTED_JSON;
    const last = path[path.length - 1];
    const chars = [...(resolved.cell.paragraphs[last.cellParaIndex] ?? '')];
    chars.splice(Math.max(0, Math.min(chars.length, offset)), Math.max(0, count));
    resolved.cell.paragraphs[last.cellParaIndex] = chars.join('');
    this.enqueueMutationOp('deleteTextInCellByPath', {
      section: sec, para: ppi, cellPath: rpcCellPath(path), charOffset: offset, len: count,
    }, true);
    return JSON.stringify({ ok: true, charOffset: offset });
  }

  deleteTextInCellDeferredPagination(sec: number, ppi: number, ci: number, cellIdx: number, cellPara: number, offset: number, count: number): DeferredCellTextMutationResult {
    this.deleteTextInCell(sec, ppi, ci, cellIdx, cellPara, offset, count);
    return { ok: true, charOffset: offset, paginationDeferred: false, cellFlowChanged: true, focusedPageTreePatched: false };
  }

  replaceTextInCellDeferredPagination(sec: number, ppi: number, ci: number, cellIdx: number, cellPara: number, offset: number, len: number, text: string): DeferredCellTextMutationResult {
    this.deleteTextInCell(sec, ppi, ci, cellIdx, cellPara, offset, len);
    this.insertTextInCell(sec, ppi, ci, cellIdx, cellPara, offset, text);
    return { ok: true, charOffset: offset + [...text].length, paginationDeferred: false, cellFlowChanged: true, focusedPageTreePatched: false };
  }

  splitParagraphInCell(
    sectionIndex: number,
    parentPara: number,
    controlIndex: number,
    cellIndex: number,
    cellPara: number,
    charOffset: number,
  ): string {
    if (!Number.isInteger(cellPara) || cellPara < 0 || cellPara >= 256) {
      return JSON.stringify({ ok: false, error: '셀 문단 번호가 허용 범위(0..255)를 벗어났습니다.' });
    }
    this.requireSessionId();
    const { row, col } = this.cellCoordsFromIndex(sectionIndex, parentPara, controlIndex, cellIndex);
    const cell = this.getCachedTable(sectionIndex, parentPara, controlIndex)?.cells.get(`${row}:${col}`);
    if (cell) {
      while (cell.paragraphs.length <= cellPara) cell.paragraphs.push('');
      const chars = [...cell.paragraphs[cellPara]];
      const splitAt = Math.max(0, Math.min(chars.length, charOffset));
      const left = chars.slice(0, splitAt).join('');
      const right = chars.slice(splitAt).join('');
      cell.paragraphs.splice(cellPara, 1, left, right);
    }
    this.enqueueMutationOp('splitParagraphInCell', {
      section: sectionIndex,
      para: parentPara,
      tableIndex: controlIndex,
      row,
      col,
      cellPara,
      charOffset,
    }, true);
    return JSON.stringify({ ok: true, paraIdx: cellPara + 1 });
  }
  splitParagraphInCellByPath(sec: number, ppi: number, pathJson: string, charOffset: number, _removedParaMeta?: RemovedParaMeta): string {
    const parsed = parseSingleCellPath(pathJson);
    if (parsed) return this.splitParagraphInCell(sec, ppi, parsed.controlIndex, parsed.cellIndex, parsed.cellParaIndex, charOffset);
    const path = normalizeCellPath(pathJson);
    if (path.length === 0) return UNSUPPORTED_JSON;
    this.requireSessionId();
    const resolved = this.resolveCellPathContext(sec, ppi, path);
    if (!resolved) return UNSUPPORTED_JSON;
    const last = path[path.length - 1];
    const paraIdx = last.cellParaIndex;
    if (!Number.isInteger(paraIdx) || paraIdx < 0 || paraIdx >= 256) {
      return JSON.stringify({ ok: false, error: '셀 문단 번호가 허용 범위(0..255)를 벗어났습니다.' });
    }
    const cell = resolved.cell;
    while (cell.paragraphs.length <= paraIdx) cell.paragraphs.push('');
    const chars = [...cell.paragraphs[paraIdx]];
    const splitAt = Math.max(0, Math.min(chars.length, charOffset));
    cell.paragraphs.splice(paraIdx, 1, chars.slice(0, splitAt).join(''), chars.slice(splitAt).join(''));
    cell.paragraphControls.splice(paraIdx, 1, [], []);
    cell.paragraphTables.splice(paraIdx, 1, new Map(), new Map());
    this.enqueueMutationOp('splitParagraphInCellByPath', {
      section: sec, para: ppi, cellPath: rpcCellPath(path), charOffset: splitAt,
    }, true);
    return JSON.stringify({ ok: true, paraIdx: paraIdx + 1, paragraphCount: cell.paragraphs.length });
  }
  mergeParagraphInCell(
    sectionIndex: number,
    parentPara: number,
    controlIndex: number,
    cellIndex: number,
    cellPara: number,
  ): string {
    if (cellPara <= 0) {
      return JSON.stringify({ ok: false, error: '첫 번째 셀 문단은 이전 문단과 합칠 수 없습니다.' });
    }
    this.requireSessionId();
    const { row, col } = this.cellCoordsFromIndex(sectionIndex, parentPara, controlIndex, cellIndex);
    const cell = this.getCachedTable(sectionIndex, parentPara, controlIndex)?.cells.get(`${row}:${col}`);
    let prevLen = 0;
    if (cell && cellPara < cell.paragraphs.length) {
      const prev = cell.paragraphs[cellPara - 1] ?? '';
      prevLen = [...prev].length;
      cell.paragraphs[cellPara - 1] = prev + (cell.paragraphs[cellPara] ?? '');
      cell.paragraphs.splice(cellPara, 1);
    }
    this.enqueueMutationOp('mergeParagraphInCell', {
      section: sectionIndex,
      para: parentPara,
      tableIndex: controlIndex,
      row,
      col,
      cellPara: cellPara - 1,
    }, true);
    return JSON.stringify({ ok: true, paraIdx: cellPara - 1, charOffset: prevLen });
  }
  mergeParagraphInCellByPath(sec: number, ppi: number, pathJson: string): string {
    const parsed = parseSingleCellPath(pathJson);
    if (parsed) return this.mergeParagraphInCell(sec, ppi, parsed.controlIndex, parsed.cellIndex, parsed.cellParaIndex);
    const path = normalizeCellPath(pathJson);
    if (path.length === 0) return UNSUPPORTED_JSON;
    this.requireSessionId();
    const resolved = this.resolveCellPathContext(sec, ppi, path);
    if (!resolved) return UNSUPPORTED_JSON;
    const last = path[path.length - 1];
    const paraIdx = last.cellParaIndex;
    const cell = resolved.cell;
    if (paraIdx <= 0) {
      return JSON.stringify({ ok: false, error: '첫 번째 셀 문단은 이전 문단과 합칠 수 없습니다.' });
    }
    if (paraIdx >= cell.paragraphs.length) return UNSUPPORTED_JSON;
    const prev = cell.paragraphs[paraIdx - 1] ?? '';
    const prevLen = [...prev].length;
    cell.paragraphs[paraIdx - 1] = prev + (cell.paragraphs[paraIdx] ?? '');
    cell.paragraphs.splice(paraIdx, 1);
    cell.paragraphControls.splice(paraIdx, 1);
    cell.paragraphTables.splice(paraIdx, 1);
    this.enqueueMutationOp('mergeParagraphInCellByPath', {
      section: sec, para: ppi, cellPath: rpcCellPath(path),
    }, true);
    return JSON.stringify({ ok: true, paraIdx: paraIdx - 1, charOffset: prevLen, paragraphCount: cell.paragraphs.length });
  }
  deleteRangeInCell(): string { return UNSUPPORTED_JSON; }
  deleteRangeInCellByPath(): string { return UNSUPPORTED_JSON; }

  insertTableRow(sectionIndex: number, parentPara: number, controlIndex: number, row: number, below: boolean): string {
    this.requireSessionId();
    const t = this.getCachedTable(sectionIndex, parentPara, controlIndex);
    if (t) { t.rowCount += 1; t.cellCount = t.rowCount * t.colCount; }
    this.enqueueCommand({ InsertTableRow: { section: sectionIndex, paragraph: parentPara, table_index: controlIndex, at_row: below ? row + 1 : row } }, true);
    return JSON.stringify({ ok: true, ...this.getTableDimensions(sectionIndex, parentPara, controlIndex) });
  }
  insertTableRowByPath(sec: number, ppi: number, pathJson: string, row: number, below: boolean): string {
    const parsed = parseSingleCellPath(pathJson);
    if (parsed) return this.insertTableRow(sec, ppi, parsed.controlIndex, row, below);
    const path = normalizeCellPath(pathJson);
    if (path.length === 0) return UNSUPPORTED_JSON;
    this.requireSessionId();
    const table = this.cachedTableForPath(sec, ppi, path);
    if (!table) return UNSUPPORTED_JSON;
    const atRow = below ? row + 1 : row;
    table.rowCount += 1;
    table.cellCount = table.rowCount * table.colCount;
    this.enqueueMutationOp('insertTableRowAtPath', {
      section: sec, para: ppi, cellPath: rpcCellPath(path), atRow,
    }, true);
    return JSON.stringify({ ok: true, ...this.getTableDimensionsByPath(sec, ppi, pathJson) });
  }

  deleteTableRow(sectionIndex: number, parentPara: number, controlIndex: number, row: number): string {
    this.requireSessionId();
    const t = this.getCachedTable(sectionIndex, parentPara, controlIndex);
    if (t && t.rowCount > 1) { t.rowCount -= 1; t.cellCount = t.rowCount * t.colCount; }
    this.enqueueCommand({ DeleteTableRow: { section: sectionIndex, paragraph: parentPara, table_index: controlIndex, row } }, true);
    return JSON.stringify({ ok: true, ...this.getTableDimensions(sectionIndex, parentPara, controlIndex) });
  }
  deleteTableRowByPath(sec: number, ppi: number, pathJson: string, row: number): string {
    const parsed = parseSingleCellPath(pathJson);
    if (parsed) return this.deleteTableRow(sec, ppi, parsed.controlIndex, row);
    const path = normalizeCellPath(pathJson);
    if (path.length === 0) return UNSUPPORTED_JSON;
    this.requireSessionId();
    const table = this.cachedTableForPath(sec, ppi, path);
    if (!table || table.rowCount <= 1 || row < 0 || row >= table.rowCount) return UNSUPPORTED_JSON;
    table.rowCount -= 1;
    table.cellCount = table.rowCount * table.colCount;
    this.enqueueMutationOp('deleteTableRowAtPath', {
      section: sec, para: ppi, cellPath: rpcCellPath(path), row,
    }, true);
    return JSON.stringify({ ok: true, ...this.getTableDimensionsByPath(sec, ppi, pathJson) });
  }

  insertTableColumn(sectionIndex: number, parentPara: number, controlIndex: number, col: number, right: boolean): string {
    this.requireSessionId();
    const t = this.getCachedTable(sectionIndex, parentPara, controlIndex);
    if (t) { t.colCount += 1; t.cellCount = t.rowCount * t.colCount; }
    this.enqueueCommand({ InsertTableColumn: { section: sectionIndex, paragraph: parentPara, table_index: controlIndex, at_col: right ? col + 1 : col } }, true);
    return JSON.stringify({ ok: true, ...this.getTableDimensions(sectionIndex, parentPara, controlIndex) });
  }
  insertTableColumnByPath(sec: number, ppi: number, pathJson: string, col: number, right: boolean): string {
    const parsed = parseSingleCellPath(pathJson);
    if (parsed) return this.insertTableColumn(sec, ppi, parsed.controlIndex, col, right);
    const path = normalizeCellPath(pathJson);
    if (path.length === 0) return UNSUPPORTED_JSON;
    this.requireSessionId();
    const table = this.cachedTableForPath(sec, ppi, path);
    if (!table) return UNSUPPORTED_JSON;
    const atCol = right ? col + 1 : col;
    table.colCount += 1;
    table.cellCount = table.rowCount * table.colCount;
    this.enqueueMutationOp('insertTableColumnAtPath', {
      section: sec, para: ppi, cellPath: rpcCellPath(path), atCol,
    }, true);
    return JSON.stringify({ ok: true, ...this.getTableDimensionsByPath(sec, ppi, pathJson) });
  }

  deleteTableColumn(sectionIndex: number, parentPara: number, controlIndex: number, col: number): string {
    this.requireSessionId();
    const t = this.getCachedTable(sectionIndex, parentPara, controlIndex);
    if (t && t.colCount > 1) { t.colCount -= 1; t.cellCount = t.rowCount * t.colCount; }
    this.enqueueCommand({ DeleteTableColumn: { section: sectionIndex, paragraph: parentPara, table_index: controlIndex, col } }, true);
    return JSON.stringify({ ok: true, ...this.getTableDimensions(sectionIndex, parentPara, controlIndex) });
  }
  deleteTableColumnByPath(sec: number, ppi: number, pathJson: string, col: number): string {
    const parsed = parseSingleCellPath(pathJson);
    if (parsed) return this.deleteTableColumn(sec, ppi, parsed.controlIndex, col);
    const path = normalizeCellPath(pathJson);
    if (path.length === 0) return UNSUPPORTED_JSON;
    this.requireSessionId();
    const table = this.cachedTableForPath(sec, ppi, path);
    if (!table || table.colCount <= 1 || col < 0 || col >= table.colCount) return UNSUPPORTED_JSON;
    table.colCount -= 1;
    table.cellCount = table.rowCount * table.colCount;
    this.enqueueMutationOp('deleteTableColumnAtPath', {
      section: sec, para: ppi, cellPath: rpcCellPath(path), col,
    }, true);
    return JSON.stringify({ ok: true, ...this.getTableDimensionsByPath(sec, ppi, pathJson) });
  }

  mergeTableCells(sec: number, ppi: number, ci: number, r1: number, c1: number, r2: number, c2: number): string {
    this.requireSessionId();
    this.enqueueCommand({ MergeTableCells: { section: sec, paragraph: ppi, table_index: ci, r1, c1, r2, c2 } }, true);
    return JSON.stringify({ ok: true });
  }
  mergeTableCellsByPath(sec: number, ppi: number, pathJson: string, r1: number, c1: number, r2: number, c2: number): string {
    const parsed = parseSingleCellPath(pathJson);
    if (parsed) return this.mergeTableCells(sec, ppi, parsed.controlIndex, r1, c1, r2, c2);
    const path = normalizeCellPath(pathJson);
    if (path.length === 0) return UNSUPPORTED_JSON;
    this.requireSessionId();
    if (!this.cachedTableForPath(sec, ppi, path)) return UNSUPPORTED_JSON;
    this.enqueueMutationOp('mergeTableCellsAtPath', {
      section: sec, para: ppi, cellPath: rpcCellPath(path), r1, c1, r2, c2,
    }, true);
    return JSON.stringify({ ok: true });
  }

  splitTableCell(sec: number, ppi: number, ci: number, row: number, col: number, splitRows = 2, splitCols = 1): string {
    this.requireSessionId();
    this.enqueueCommand({ SplitTableCell: { section: sec, paragraph: ppi, table_index: ci, row, col, split_rows: splitRows, split_cols: splitCols } }, true);
    return JSON.stringify({ ok: true });
  }
  splitTableCellInto(sec: number, ppi: number, ci: number, row: number, col: number, rows: number, cols: number): string {
    return this.splitTableCell(sec, ppi, ci, row, col, rows, cols);
  }
  splitTableCellIntoByPath(sec: number, ppi: number, pathJson: string, row: number, col: number, rows: number, cols: number): string {
    const parsed = parseSingleCellPath(pathJson);
    if (parsed) return this.splitTableCell(sec, ppi, parsed.controlIndex, row, col, rows, cols);
    const path = normalizeCellPath(pathJson);
    if (path.length === 0) return UNSUPPORTED_JSON;
    this.requireSessionId();
    if (!this.cachedTableForPath(sec, ppi, path)) return UNSUPPORTED_JSON;
    this.enqueueMutationOp('splitTableCellAtPath', {
      section: sec, para: ppi, cellPath: rpcCellPath(path), row, col, splitRows: rows, splitCols: cols,
    }, true);
    return JSON.stringify({ ok: true });
  }
  splitTableCellsInRange(): string { return UNSUPPORTED_JSON; }
  splitTableCellsInRangeByPath(): string { return UNSUPPORTED_JSON; }

  splitTable(sec: number, ppi: number, ci: number, atRow: number): string {
    this.requireSessionId();
    this.enqueueCommand({ SplitTable: { section: sec, paragraph: ppi, table_index: ci, at_row: atRow } }, true);
    return JSON.stringify({ ok: true });
  }
  splitTableByPath(sec: number, ppi: number, pathJson: string, atRow: number): string {
    const parsed = parseSingleCellPath(pathJson);
    return parsed ? this.splitTable(sec, ppi, parsed.controlIndex, atRow) : UNSUPPORTED_JSON;
  }

  mergeTableWithNext(sec: number, ppi: number, ci: number): string {
    this.requireSessionId();
    this.enqueueCommand({ MergeTableWithNext: { section: sec, paragraph: ppi, table_index: ci } }, true);
    return JSON.stringify({ ok: true });
  }
  mergeTableWithNextByPath(sec: number, ppi: number, pathJson: string): string {
    const parsed = parseSingleCellPath(pathJson);
    return parsed ? this.mergeTableWithNext(sec, ppi, parsed.controlIndex) : UNSUPPORTED_JSON;
  }
  deleteTableControl(): string { return UNSUPPORTED_JSON; }
  deleteCellTableControlByPath(): string { return UNSUPPORTED_JSON; }

  getTableCellBboxes(sec: number, ppi: number, ci: number, pageHint?: number): CellBbox[] {
    const t = this.getCachedTable(sec, ppi, ci);
    if (!t) return [];
    if (typeof pageHint === 'number' && pageHint >= 0) {
      return t.bboxes.filter((b) => b.pageIndex === pageHint);
    }
    return t.bboxes.slice();
  }
  getTableCellBboxesAtPage(sec: number, ppi: number, ci: number, pageIdx: number): CellBbox[] {
    return this.getTableCellBboxes(sec, ppi, ci, pageIdx);
  }
  getTableCellBboxesByPath(sec: number, ppi: number, pathJson: string): CellBbox[] {
    const path = normalizeCellPath(pathJson);
    const table = this.cachedTableForPath(sec, ppi, path);
    if (table && table.bboxes.length > 0) return table.bboxes.slice();
    if (path.length > 1) {
      const outer = path[0];
      const outerTable = this.getCachedTable(sec, ppi, outer.controlIndex);
      const outerBox = outerTable?.bboxes.find((b) => b.cellIdx === outer.cellIndex);
      if (outerBox) {
        const last = path[path.length - 1];
        const cols = Math.max(1, table?.colCount ?? 1);
        return [{
          ...outerBox,
          cellIdx: last.cellIndex,
          row: Math.floor(last.cellIndex / cols),
          col: last.cellIndex % cols,
        }];
      }
    }
    return table ? table.bboxes.slice() : [];
  }
  getTableBBox(sec: number, ppi: number, ci: number): { pageIndex: number; x: number; y: number; w: number; h: number; width: number; height: number } | null {
    const boxes = this.getTableCellBboxes(sec, ppi, ci);
    if (boxes.length === 0) return null;
    const minX = Math.min(...boxes.map((b) => b.x));
    const minY = Math.min(...boxes.map((b) => b.y));
    const w = Math.max(...boxes.map((b) => b.x + b.w)) - minX;
    const h = Math.max(...boxes.map((b) => b.y + b.h)) - minY;
    return { pageIndex: boxes[0].pageIndex, x: minX, y: minY, w, h, width: w, height: h };
  }
  getTableBBoxAtPage(sec: number, ppi: number, ci: number, pageIdx: number): { pageIndex: number; x: number; y: number; w: number; h: number; width: number; height: number } | null {
    const boxes = this.getTableCellBboxesAtPage(sec, ppi, ci, pageIdx);
    if (boxes.length === 0) return null;
    const minX = Math.min(...boxes.map((b) => b.x));
    const minY = Math.min(...boxes.map((b) => b.y));
    const w = Math.max(...boxes.map((b) => b.x + b.w)) - minX;
    const h = Math.max(...boxes.map((b) => b.y + b.h)) - minY;
    return { pageIndex: pageIdx, x: minX, y: minY, w, h, width: w, height: h };
  }

  getTableProperties(sec = 0, ppi = 0, ci = 0): TableProperties {
    const t = this.getCachedTable(sec, ppi, ci);
    if (!t) {
      return {
        cellSpacing: 0,
        paddingLeft: 0,
        paddingRight: 0,
        paddingTop: 0,
        paddingBottom: 0,
        pageBreak: 1,
        repeatHeader: true,
        treatAsChar: true,
      };
    }
    return {
      cellSpacing: t.cellSpacing ?? 0,
      paddingLeft: 0,
      paddingRight: 0,
      paddingTop: 0,
      paddingBottom: 0,
      pageBreak: t.pageBreak ?? 1,
      repeatHeader: t.repeatHeader ?? true,
      treatAsChar: t.treatAsChar ?? true,
    };
  }
  getTablePropertiesByPath(sec: number, ppi: number, pathJson: string): TableProperties {
    const table = this.cachedTableForPath(sec, ppi, normalizeCellPath(pathJson));
    if (!table) {
      return {
        cellSpacing: 0,
        paddingLeft: 0,
        paddingRight: 0,
        paddingTop: 0,
        paddingBottom: 0,
        pageBreak: 1,
        repeatHeader: true,
        treatAsChar: true,
      };
    }
    return {
      cellSpacing: table.cellSpacing ?? 0,
      paddingLeft: 0,
      paddingRight: 0,
      paddingTop: 0,
      paddingBottom: 0,
      pageBreak: table.pageBreak ?? 1,
      repeatHeader: table.repeatHeader ?? true,
      treatAsChar: table.treatAsChar ?? true,
    };
  }
  setTableProperties(
    sec: number,
    ppi: number,
    ci: number,
    propsRaw: Partial<TableProperties> | Record<string, unknown> | string,
  ): string {
    this.requireSessionId();
    const props = typeof propsRaw === 'string'
      ? parseWasmRecord(propsRaw, 'setTableProperties')
      : (isRecord(propsRaw) ? propsRaw : {});
    const cached = this.getCachedTable(sec, ppi, ci);
    const payload: Record<string, unknown> = {
      section: sec,
      para: ppi,
      tableIndex: ci,
    };
    let pageBreakVariant: 'None' | 'Cell' | 'Table' | null = null;
    if (typeof props.treatAsChar === 'boolean') {
      payload.treatAsChar = props.treatAsChar;
      if (cached) cached.treatAsChar = props.treatAsChar;
    }
    if (typeof props.repeatHeader === 'boolean') {
      payload.repeatHeader = props.repeatHeader;
      if (cached) cached.repeatHeader = props.repeatHeader;
    }
    if (props.pageBreak !== undefined) {
      const pb = props.pageBreak;
      if (pb === 0 || pb === 'None' || pb === 'none') {
        pageBreakVariant = 'None';
        payload.pageBreak = 'None';
        if (cached) cached.pageBreak = 0;
      } else if (pb === 1 || pb === 'Cell' || pb === 'cell') {
        pageBreakVariant = 'Cell';
        payload.pageBreak = 'Cell';
        if (cached) cached.pageBreak = 1;
      } else if (pb === 2 || pb === 'Table' || pb === 'table') {
        pageBreakVariant = 'Table';
        payload.pageBreak = 'Table';
        if (cached) cached.pageBreak = 2;
      } else {
        return JSON.stringify({ ok: false, error: '지원하지 않는 pageBreak 값입니다.' });
      }
    }
    if (typeof props.cellSpacing === 'number' && Number.isFinite(props.cellSpacing)) {
      const spacing = Math.trunc(props.cellSpacing);
      payload.cellSpacing = spacing;
      if (cached) cached.cellSpacing = spacing;
    }
    if (this.txDepth > 0 && this.txCommandBuffer !== null) {
      this.enqueueCommand({
        SetTableProperties: {
          section: sec,
          paragraph: ppi,
          table_index: ci,
          repeat_header: typeof payload.repeatHeader === 'boolean' ? payload.repeatHeader : null,
          page_break: pageBreakVariant,
          cell_spacing_hu: typeof payload.cellSpacing === 'number' ? payload.cellSpacing : null,
          treat_as_char: typeof payload.treatAsChar === 'boolean' ? payload.treatAsChar : null,
        },
      }, true);
    } else {
      this.enqueueMutationOp('setTableProperties', payload, true);
    }
    return JSON.stringify({ ok: true, ...this.getTableProperties(sec, ppi, ci) });
  }
  setTablePropertiesByPath(
    sec: number,
    ppi: number,
    pathJson: string,
    propsRaw: Partial<TableProperties> | Record<string, unknown> | string,
  ): string {
    const parsed = parseSingleCellPath(pathJson);
    if (parsed) return this.setTableProperties(sec, ppi, parsed.controlIndex, propsRaw);
    const path = normalizeCellPath(pathJson);
    if (path.length === 0) return UNSUPPORTED_JSON;
    this.requireSessionId();
    const cached = this.cachedTableForPath(sec, ppi, path);
    if (!cached) return UNSUPPORTED_JSON;
    const props = typeof propsRaw === 'string'
      ? parseWasmRecord(propsRaw, 'setTableProperties')
      : (isRecord(propsRaw) ? propsRaw : {});
    const payload: Record<string, unknown> = {
      section: sec,
      para: ppi,
      cellPath: rpcCellPath(path),
    };
    if (typeof props.treatAsChar === 'boolean') {
      payload.treatAsChar = props.treatAsChar;
      cached.treatAsChar = props.treatAsChar;
    }
    if (typeof props.repeatHeader === 'boolean') {
      payload.repeatHeader = props.repeatHeader;
      cached.repeatHeader = props.repeatHeader;
    }
    if (props.pageBreak !== undefined) {
      const pb = props.pageBreak;
      if (pb === 0 || pb === 'None' || pb === 'none') {
        payload.pageBreak = 'None';
        cached.pageBreak = 0;
      } else if (pb === 1 || pb === 'Cell' || pb === 'cell') {
        payload.pageBreak = 'Cell';
        cached.pageBreak = 1;
      } else if (pb === 2 || pb === 'Table' || pb === 'table') {
        payload.pageBreak = 'Table';
        cached.pageBreak = 2;
      } else {
        return JSON.stringify({ ok: false, error: '지원하지 않는 pageBreak 값입니다.' });
      }
    }
    if (typeof props.cellSpacing === 'number' && Number.isFinite(props.cellSpacing)) {
      const spacing = Math.trunc(props.cellSpacing);
      payload.cellSpacing = spacing;
      cached.cellSpacing = spacing;
    }
    this.enqueueMutationOp('setTablePropertiesAtPath', payload, true);
    return JSON.stringify({ ok: true, ...this.getTablePropertiesByPath(sec, ppi, pathJson) });
  }
  getTableSignature(): string { return ''; }
  getCellProperties(): CellProperties { return {} as CellProperties; }
  getCellPropertiesByPath(): CellProperties { return {} as CellProperties; }
  getCellOwnProperties(): CellProperties { return {} as CellProperties; }
  getCellOwnPropertiesByPath(): CellProperties { return {} as CellProperties; }
  getCellTextDirection(): number { return 0; }
  setCellProperties(): string { return UNSUPPORTED_JSON; }
  setCellPropertiesByPath(): string { return UNSUPPORTED_JSON; }
  setCellZoneProperties(): string { return UNSUPPORTED_JSON; }
  setCellZonePropertiesByPath(): string { return UNSUPPORTED_JSON; }
  applyCellBorderFillIds(): string { return UNSUPPORTED_JSON; }
  applyCellBorderFillIdsByPath(): string { return UNSUPPORTED_JSON; }
  hasCellBorderFillInverse(): boolean { return false; }
  removeBorderFillTails(): void {}
  resizeTableCells(): string { return UNSUPPORTED_JSON; }
  resizeTableCellsByPath(): string { return UNSUPPORTED_JSON; }
  scaleTableByPath(): string { return UNSUPPORTED_JSON; }
  moveTableOffset(): string { return UNSUPPORTED_JSON; }
  getHorizontalTableStep(): { moved: false } { return { moved: false }; }
  evaluateTableFormula(): string { return JSON.stringify({ ok: false, error: 'not supported' }); }
  hasTableTransposeClipboard(): boolean { return this._hasTableTransposeClipboard; }
  copyTableCellsTransposed(): TableTransposeResult { return { ok: false, sourceRows: 0, sourceCols: 0, targetRows: 0, targetCols: 0 }; }
  pasteTableCellsTransposed(): TableTransposeResult { return { ok: false, sourceRows: 0, sourceCols: 0, targetRows: 0, targetCols: 0 }; }
  pasteTableCellsTransposedAsTable(): TableTransposeResult { return { ok: false, sourceRows: 0, sourceCols: 0, targetRows: 0, targetCols: 0 }; }
  transposeTableCellsInPlace(): TableTransposeResult { return { ok: false, sourceRows: 0, sourceCols: 0, targetRows: 0, targetCols: 0 }; }

  // ── Column Def, Search, Fields, Bookmarks, Hyperlinks, Notes, Headers ────

  getColumnDef(sectionIndex = 0): { columnCount: number; columnType: number; sameWidth: boolean; spacing: number } {
    const parsed = this.columnDefs.get(`${sectionIndex}:0`);
    if (!parsed) return { columnCount: 1, columnType: 0, sameWidth: true, spacing: 2268 };
    return {
      columnCount: numOr(parsed.columnCount, 1),
      columnType: numOr(parsed.columnType, 0),
      sameWidth: boolOr(parsed.sameWidth, true),
      spacing: numOr(parsed.spacing, 2268),
    };
  }

  setColumnDef(sectionIndex: number, columnCount: number, columnType: number, sameWidth: number, spacingHu: number): void {
    this.doc?.setColumnDefAt(sectionIndex, 0, columnCount, columnType, sameWidth, spacingHu);
  }

  private pickSearchHit(
    hits: Array<{ section: number; paragraph: number; charOffset: number; length: number }>,
    fromSec: number,
    fromPara: number,
    fromChar: number,
    forward: boolean,
  ): Record<string, unknown> {
    if (hits.length === 0) return { found: false, totalMatchCount: 0, matches: [] };
    const cmp = (h: { section: number; paragraph: number; charOffset: number }) =>
      h.section !== fromSec ? h.section - fromSec : h.paragraph !== fromPara ? h.paragraph - fromPara : h.charOffset - fromChar;
    let chosen = hits[0];
    let wrapped = false;
    if (forward) {
      const next = hits.find((h) => cmp(h) >= 0);
      if (next) { chosen = next; } else { chosen = hits[0]; wrapped = true; }
    } else {
      let prev: (typeof hits)[number] | null = null;
      for (let i = hits.length - 1; i >= 0; i -= 1) {
        if (cmp(hits[i]) < 0) { prev = hits[i]; break; }
      }
      if (prev) { chosen = prev; } else { chosen = hits[hits.length - 1]; wrapped = true; }
    }
    return {
      found: true,
      sec: chosen.section,
      para: chosen.paragraph,
      sectionIndex: chosen.section,
      paragraphIndex: chosen.paragraph,
      charOffset: chosen.charOffset,
      length: chosen.length,
      totalMatchCount: hits.length,
      wrapped,
      matches: hits,
    };
  }

  searchText(
    query: string,
    fromSec = 0,
    fromPara = 0,
    fromChar = 0,
    forward = true,
    caseSensitive = true,
    _includeTables = true,
  ): Record<string, unknown> {
    if (!this.sessionId || !query) return { found: false, totalMatchCount: 0, matches: [] };
    const qLen = [...query].length;
    const needle = caseSensitive ? query : query.toLowerCase();
    const hits: Array<{ section: number; paragraph: number; charOffset: number; length: number }> = [];
    for (let s = 0; s < this._sections.length; s += 1) {
      const sec = this._sections[s];
      for (let p = 0; p < sec.paragraphs.length; p += 1) {
        const text = this.getCleanParagraphText(s, p);
        const hay = caseSensitive ? text : text.toLowerCase();
        let idx = 0;
        while (idx <= hay.length) {
          const found = hay.indexOf(needle, idx);
          if (found < 0) break;
          const charOffset = [...text.slice(0, found)].length;
          hits.push({ section: s, paragraph: p, charOffset, length: qLen });
          idx = found + Math.max(1, needle.length);
        }
      }
    }
    return this.pickSearchHit(hits, fromSec, fromPara, fromChar, forward);
  }

  async searchTextAsync(
    query: string,
    fromSec = 0,
    fromPara = 0,
    fromChar = 0,
    forward = true,
    caseSensitive = true,
  ): Promise<Record<string, unknown>> {
    if (!this.sessionId || !query) return { found: false, totalMatchCount: 0, matches: [] };
    await this.flushPendingOps();
    const sid = this.requireSessionId();
    const { response } = await this.invokeRaw({
      op: 'search',
      sessionId: sid,
      query,
      caseSensitive: Boolean(caseSensitive),
    });
    const rawMatches = Array.isArray(response.matches) ? response.matches : [];
    const qLen = [...query].length;
    const hits: Array<{ section: number; paragraph: number; charOffset: number; length: number }> = [];
    for (const m of rawMatches) {
      if (!isRecord(m)) continue;
      hits.push({
        section: numOr(m.section, numOr(m.sectionIndex, 0)),
        paragraph: numOr(m.paragraph, numOr(m.paragraphIndex, 0)),
        charOffset: numOr(m.charOffset, numOr(m.offset, 0)),
        length: numOr(m.length, qLen),
      });
    }
    return this.pickSearchHit(hits, fromSec, fromPara, fromChar, forward);
  }

  replaceAll(query: string, replacement: string, caseSensitive = true): { ok: boolean; count: number } {
    this.requireSessionId();
    if (!query) return { ok: true, count: 0 };
    let count = 0;
    const needle = caseSensitive ? query : query.toLowerCase();
    for (const sec of this._sections) {
      for (const p of sec.paragraphs) {
        const text = p.text;
        const hay = caseSensitive ? text : text.toLowerCase();
        if (hay.length === text.length) {
          let idx = hay.indexOf(needle);
          if (idx < 0) continue;
          let out = '';
          let last = 0;
          while (idx >= 0) {
            out += text.slice(last, idx) + replacement;
            last = idx + needle.length;
            count += 1;
            idx = hay.indexOf(needle, last);
          }
          p.text = out + text.slice(last);
        } else {
          let out = '';
          let i = 0;
          let replacedHere = 0;
          while (i <= text.length - query.length) {
            if (text.slice(i, i + query.length).toLowerCase() === needle) {
              out += replacement;
              i += query.length;
              replacedHere += 1;
            } else {
              out += text[i];
              i += 1;
            }
          }
          if (replacedHere > 0) {
            count += replacedHere;
            p.text = out + text.slice(i);
          }
        }
      }
    }
    if (count > 0 || this._cacheTruncated) {
      this.enqueueCommand({ ReplaceAll: { pattern: query, replacement, case_sensitive: Boolean(caseSensitive) } }, true);
    }
    return { ok: true, count };
  }

  async replaceAllAsync(query: string, replacement: string, caseSensitive = true): Promise<{ ok: boolean; count: number }> {
    this.requireSessionId();
    if (!query) return { ok: true, count: 0 };
    await this.flushPendingOps();
    const sid = this.requireSessionId();
    const { response } = await this.invokeRaw({
      op: 'executeCommand',
      sessionId: sid,
      command: { ReplaceAll: { pattern: query, replacement, case_sensitive: Boolean(caseSensitive) } },
      includeDirtyPagesMax: 4,
      includeCacheSync: true,
      caretPos: { ...this._caretPos },
    });
    this.applyEditTurnDelta(response);
    this.onViewSyncNeeded?.();
    const rawResult = isRecord(response.result) ? response.result : {};
    const count = numOr(rawResult.count, numOr(rawResult.replaced, numOr(response.result, 0)));
    return { ok: true, count };
  }

  getFieldList(): string { return JSON.stringify(this._fields); }
  getFieldInfoAt(pos: { sectionIndex: number; paragraphIndex: number; charOffset: number }): FieldInfoResult {
    const section = Number(pos?.sectionIndex);
    const para = Number(pos?.paragraphIndex);
    const offset = Number(pos?.charOffset);
    if (!Number.isInteger(section) || !Number.isInteger(para) || !Number.isInteger(offset)) {
      return { inField: false };
    }
    const paragraph = this.cachedParagraph(section, para);
    if (!paragraph) return { inField: false };
    for (const control of paragraph.controls) {
      if (control.kind !== 'field') continue;
      const start = typeof control.charStart === 'number'
        ? control.charStart
        : numOr(control.char_offset, 0);
      const end = typeof control.charEnd === 'number' ? control.charEnd : start;
      const hit = end === start ? offset === start : offset >= start && offset <= end;
      if (!hit) continue;
      const rawKind = strOr(control.field_kind, '');
      const fieldType = rawKind === 'click_here' ? 'clickhere' : rawKind.toLowerCase();
      const guide = strOr(control.guide, '');
      const name = strOr(control.name, '');
      return {
        inField: true,
        fieldId: numOr(control.fieldId, 0) || undefined,
        fieldType,
        startCharIdx: start,
        endCharIdx: end,
        isGuide: control.isGuide === true,
        guideName: guide || name,
        editableInForm: control.editable !== false,
      };
    }
    return { inField: false };
  }
  getFieldInfoForControlAt(place: { section: number; para: number; cellPath?: unknown[] }, _controlIndex: number, offset: number): FieldInfoResult {
    if (!place || (Array.isArray(place.cellPath) && place.cellPath.length > 0)) return { inField: false };
    return this.getFieldInfoAt({ sectionIndex: place.section, paragraphIndex: place.para, charOffset: offset });
  }
  clearActiveField(): void {}
  setActiveField(): boolean { return false; }
  setActiveFieldAt(): boolean { return false; }
  insertClickHereField(
    pos: { sectionIndex: number; paragraphIndex: number; charOffset: number },
    guide: string,
    memo: string,
    name: string,
    editable: boolean,
  ): { ok: boolean; charOffset?: number } {
    if (!this.sessionId || !pos) return { ok: false };
    const section = Number(pos.sectionIndex);
    const para = Number(pos.paragraphIndex);
    const charOffset = Number(pos.charOffset);
    if (!Number.isInteger(section) || !Number.isInteger(para) || !Number.isInteger(charOffset)) {
      return { ok: false };
    }
    if (Array.from(guide ?? '').length > 250 || Array.from(memo ?? '').length > 1000 || Array.from(name ?? '').length > 250) {
      return { ok: false };
    }
    this.enqueueMutationOp('insertClickHere', {
      section,
      para,
      charOffset,
      guide: guide ?? '',
      memo: memo ?? '',
      name: name ?? '',
      editable: editable !== false,
    }, true);
    return { ok: true, charOffset: charOffset + Array.from(guide ?? '').length };
  }
  getClickHereProps(fieldId: number): { ok: boolean; guide?: string; memo?: string; name?: string; editable?: boolean } {
    const entry = this.cachedFieldById(fieldId);
    if (!entry || strOr(entry.field_kind, '') !== 'click_here') return { ok: false };
    return {
      ok: true,
      guide: strOr(entry.guide, ''),
      memo: strOr(entry.memo, ''),
      name: strOr(entry.name, ''),
      editable: entry.editable !== false,
    };
  }
  updateClickHereProps(fieldId: number, guide: string, memo: string, name: string, editable: boolean): { ok: boolean } {
    if (!this.sessionId) return { ok: false };
    const entry = this.cachedFieldById(fieldId);
    if (!entry || strOr(entry.field_kind, '') !== 'click_here') return { ok: false };
    if (Array.from(guide ?? '').length > 250 || Array.from(memo ?? '').length > 1000 || Array.from(name ?? '').length > 250) {
      return { ok: false };
    }
    this.enqueueMutationOp('updateClickHere', {
      fieldId,
      guide: guide ?? '',
      memo: memo ?? '',
      name: name ?? '',
      editable: editable !== false,
    }, true);
    return { ok: true };
  }
  removeFieldAt(pos: { sectionIndex: number; paragraphIndex: number; charOffset: number }): { ok: boolean } {
    if (!this.sessionId || !pos) return { ok: false };
    const section = Number(pos.sectionIndex);
    const para = Number(pos.paragraphIndex);
    const charOffset = Number(pos.charOffset);
    if (!Number.isInteger(section) || !Number.isInteger(para) || !Number.isInteger(charOffset)) {
      return { ok: false };
    }
    this.enqueueMutationOp('removeFieldAt', { section, para, charOffset }, true);
    return { ok: true };
  }

  getBookmarks(): BookmarkInfo[] { return []; }
  addBookmark(sec: number, para: number, _offset: number, name: string): string {
    this.requireSessionId();
    this.enqueueCommand({ InsertBookmark: { section: sec, paragraph: para, name } }, true);
    return JSON.stringify({ ok: true });
  }
  deleteBookmark(): string { return UNSUPPORTED_JSON; }
  renameBookmark(): string { return UNSUPPORTED_JSON; }

  private hyperlinkContextOf(text: string, controls: Array<Record<string, unknown>>): HyperlinkContext {
    const chars = Array.from(text ?? '');
    const links: HyperlinkInfo[] = [];
    for (const control of controls) {
      if (control.kind !== 'field' || strOr(control.field_kind, '') !== 'hyperlink') continue;
      const start = typeof control.charStart === 'number'
        ? control.charStart
        : numOr(control.char_offset, 0);
      const ownText = strOr(control.text, '');
      const end = typeof control.charEnd === 'number'
        ? control.charEnd
        : start + Array.from(ownText).length;
      const linkText = ownText || chars.slice(start, end).join('');
      let uri = strOr(control.uri, '');
      if (!uri) uri = strOr(control.command, strOr(control.name, ''));
      const info: HyperlinkInfo = {
        fieldId: numOr(control.fieldId, 0),
        start,
        end,
        text: linkText,
        uri,
      };
      if (typeof control.bookmark === 'string' && control.bookmark) {
        info.bookmark = control.bookmark;
      } else if (uri.startsWith('?')) {
        info.bookmark = uri.slice(1);
      }
      links.push(info);
    }
    return { text: text ?? '', links };
  }

  getHyperlinkContext(target: HyperlinkTarget): HyperlinkContext {
    if (!target) return { text: '', links: [] };
    const cellPath = normalizeCellPath(target.cellPath ?? []);
    if (cellPath.length > 0) {
      const cellParagraph = this.cachedCellParagraphAt(Number(target.section), Number(target.para), cellPath);
      if (!cellParagraph) return { text: '', links: [] };
      return this.hyperlinkContextOf(cellParagraph.text, cellParagraph.controls);
    }
    const paragraph = this.cachedParagraph(Number(target.section), Number(target.para));
    if (!paragraph) return { text: '', links: [] };
    return this.hyperlinkContextOf(paragraph.text ?? '', paragraph.controls);
  }

  insertHyperlink(target: HyperlinkTarget, start: number, end: number, uri: string): number {
    this.requireSessionId();
    const section = Number(target?.section);
    const para = Number(target?.para);
    if (!Number.isInteger(section) || !Number.isInteger(para) || !Number.isInteger(start) || !Number.isInteger(end) || start > end) {
      throw new Error('하이퍼링크 위치가 올바르지 않습니다.');
    }
    const cleanUri = String(uri ?? '').trim();
    if (!cleanUri || Array.from(cleanUri).length > 2048) {
      throw new Error('연결 주소를 확인해 주세요.');
    }
    const cellPath = normalizeCellPath(target.cellPath ?? []);
    const fieldId = cellPath.length > 0
      ? this.predictFieldIdAtCell(section, para, cellPath, start)
      : this.predictFieldIdAt(section, para, start);
    const payload: Record<string, unknown> = { section, para, start, end, uri: cleanUri };
    if (cellPath.length > 0) payload.cellPath = cellPath;
    this.enqueueMutationOp('insertHyperlink', payload, true);
    return fieldId;
  }
  updateHyperlink(target: HyperlinkTarget, fieldId: number, uri: string): string {
    this.requireSessionId();
    this.enqueueMutationOp('updateHyperlink', { fieldId: Number(fieldId), uri: String(uri ?? '').trim() }, true);
    return JSON.stringify({ ok: true });
  }
  replaceHyperlinkText(target: HyperlinkTarget, fieldId: number, text: string): string {
    this.requireSessionId();
    this.enqueueMutationOp('updateHyperlink', { fieldId: Number(fieldId), text: String(text ?? '') }, true);
    return JSON.stringify({ ok: true });
  }
  removeHyperlink(target: HyperlinkTarget, fieldId: number, keepText = true): string {
    this.requireSessionId();
    this.enqueueMutationOp('removeHyperlink', { fieldId: Number(fieldId), keepText: keepText !== false }, true);
    return JSON.stringify({ ok: true });
  }

  getOutlineNavigation(): string { return JSON.stringify(this._outline); }

  insertFootnote(sec: number, para: number, charOffset = 0, text = ''): { ok: boolean; paraIdx: number; controlIdx: number } {
    this.requireSessionId();
    this.enqueueMutationOp('insertFootnote', { section: sec, para, charOffset, text }, true);
    return { ok: true, paraIdx: para, controlIdx: 0 };
  }
  insertEndnote(sec: number, para: number, charOffset = 0, text = ''): { ok: boolean; paraIdx: number; controlIdx: number } {
    this.requireSessionId();
    this.enqueueMutationOp('insertEndnote', { section: sec, para, charOffset, text }, true);
    return { ok: true, paraIdx: para, controlIdx: 0 };
  }
  deleteFootnote(): DeleteFootnoteResult { return { ok: false, sectionIndex: 0, paragraphIndex: 0, controlIndex: 0, charOffset: 0, deletedNumber: 0 }; }
  getFootnoteAtCursor(): FootnoteAtCursorResult { return { hit: false }; }
  getFootnoteInfo(): null { return null; }
  getNoteEditInfo(): NoteEditInfo | null { return null; }
  getEndnoteShape(): EndnoteShapeSettings { return {} as EndnoteShapeSettings; }
  applyEndnoteShape(): string { return UNSUPPORTED_JSON; }
  insertTextInFootnote(): string { return UNSUPPORTED_JSON; }
  deleteTextInFootnote(): string { return UNSUPPORTED_JSON; }
  splitParagraphInFootnote(): string { return UNSUPPORTED_JSON; }
  mergeParagraphInFootnote(): string { return UNSUPPORTED_JSON; }
  pageHasFootnoteFootholds(): boolean { return false; }

  createHeaderFooter(sectionIndex: number, isHeader: boolean, applyTo = 0): string {
    this.requireSessionId();
    const applyPage = applyToString(applyTo);
    const cur = this.headerFooterBySection.get(sectionIndex) ?? { headers: [], footers: [] };
    const key = isHeader ? 'headers' : 'footers';
    const list = Array.isArray(cur[key]) ? (cur[key] as Array<Record<string, unknown>>) : [];
    if (!list.some((item) => item.apply_page === applyPage && item.is_page_number !== true)) {
      list.push({ apply_page: applyPage, text: '', paragraphs: [''], is_page_number: false });
    }
    this.headerFooterBySection.set(sectionIndex, { ...cur, [key]: list });
    this.enqueueMutationOp(isHeader ? 'createHeader' : 'createFooter', { section: sectionIndex, applyPage }, true);
    return JSON.stringify({ ok: true });
  }
  deleteHeaderFooter(): string { return UNSUPPORTED_JSON; }
  applyHfTemplate(): string { return UNSUPPORTED_JSON; }

  getHeaderFooter(sectionIndex: number, isHeader: boolean, applyTo = 0): string {
    if (!this.sessionId) return JSON.stringify({ exists: false });
    const parsed = this.headerFooterBySection.get(sectionIndex);
    if (!parsed) return JSON.stringify({ exists: false });
    const applyStr = applyToString(applyTo);
    const list = isHeader ? parsed.headers : parsed.footers;
    if (Array.isArray(list)) {
      const hit = list.find((item) => isRecord(item) && item.apply_page === applyStr && item.is_page_number !== true);
      if (isRecord(hit)) {
        return JSON.stringify({
          exists: true,
          applyTo,
          text: strOr(hit.text, ''),
          paragraphs: Array.isArray(hit.paragraphs) ? hit.paragraphs : [''],
        });
      }
    }
    return JSON.stringify({ exists: false });
  }
  getHeaderFooterEditTarget(): { sectionIndex: number; applyTo: number } { return { sectionIndex: 0, applyTo: 0 }; }
  getHeaderFooterParaInfo(sectionIndex: number, isHeader: boolean, applyTo = 0, paraIdx = 0): string {
    const hf = parseWasmRecord(this.getHeaderFooter(sectionIndex, isHeader, applyTo), 'getHeaderFooter');
    const paras = Array.isArray(hf.paragraphs) ? hf.paragraphs.filter((p): p is string => typeof p === 'string') : [];
    const text = paras[paraIdx] ?? '';
    return JSON.stringify({ ok: hf.exists === true, paraCount: Math.max(1, paras.length), charCount: [...text].length, text });
  }
  private headerFooterEntryAt(
    sec: number,
    outerParaIdx: number,
    outerControlIdx: number,
    kind?: 'header' | 'footer',
  ): { entry: Record<string, unknown>; kind: 'header' | 'footer' } | null {
    const parsed = this.headerFooterBySection.get(sec);
    if (!isRecord(parsed)) return null;
    const sentinel = 0xffffffff;
    const defIndex = outerParaIdx === sentinel ? outerControlIdx : outerParaIdx;
    if (!Number.isInteger(defIndex) || defIndex < 0) return null;
    const kinds: Array<'header' | 'footer'> = kind === 'header' || kind === 'footer' ? [kind] : ['header', 'footer'];
    for (const candidate of kinds) {
      const list = candidate === 'header' ? parsed.headers : parsed.footers;
      if (!Array.isArray(list)) continue;
      const item = list[defIndex];
      if (isRecord(item)) return { entry: item, kind: candidate };
    }
    return null;
  }

  private headerFooterParagraphControls(entry: Record<string, unknown>, para: number): Array<Record<string, unknown>> {
    const list = Array.isArray(entry.paragraphControls) ? entry.paragraphControls : [];
    const raw = list[para];
    const items = Array.isArray(raw)
      ? raw
      : isRecord(raw) && Array.isArray(raw.controls)
        ? raw.controls
        : [];
    return items.filter((c): c is Record<string, unknown> => isRecord(c));
  }

  private findHeaderFooterPictureControl(
    sec: number,
    outerParaIdx: number,
    outerControlIdx: number,
    para: number,
    ci: number,
    kind?: 'header' | 'footer',
  ): { control: Record<string, unknown>; kind: 'header' | 'footer' } | null {
    const kinds: Array<'header' | 'footer'> = kind === 'header' || kind === 'footer' ? [kind] : ['header', 'footer'];
    for (const candidate of kinds) {
      const hit = this.headerFooterEntryAt(sec, outerParaIdx, outerControlIdx, candidate);
      if (!hit) continue;
      const controls = this.headerFooterParagraphControls(hit.entry, para);
      const pictures = controls.filter((c) => c.kind === 'picture' || c.kind === 'emf');
      const control = pictures[ci];
      if (control) return { control, kind: hit.kind };
    }
    return null;
  }

  private findHeaderFooterShapeControl(
    sec: number,
    outerParaIdx: number,
    outerControlIdx: number,
    para: number,
    ci: number,
    kind?: 'header' | 'footer',
  ): { control: Record<string, unknown>; kind: 'header' | 'footer' } | null {
    const kinds: Array<'header' | 'footer'> = kind === 'header' || kind === 'footer' ? [kind] : ['header', 'footer'];
    for (const candidate of kinds) {
      const hit = this.headerFooterEntryAt(sec, outerParaIdx, outerControlIdx, candidate);
      if (!hit) continue;
      const controls = this.headerFooterParagraphControls(hit.entry, para);
      const shapes = controls.filter((c) => c.kind === 'shape');
      const control = ci < shapes.length
        ? shapes[ci]
        : controls.filter((c) => c.kind === 'textbox')[ci - shapes.length];
      if (control) return { control, kind: hit.kind };
    }
    return null;
  }

  getHeaderFooterPictureProperties(
    sec: number,
    outerParaIdx: number,
    outerControlIdx: number,
    para: number,
    ci: number,
    kind?: 'header' | 'footer',
  ): PictureProperties | null {
    const hit = this.findHeaderFooterPictureControl(
      Number(sec), Number(outerParaIdx), Number(outerControlIdx), Number(para), Number(ci), kind,
    );
    if (!hit || !isRecord(hit.control.pictureProps)) return null;
    const props = {} as PictureProperties;
    Object.assign(props, hit.control.pictureProps);
    return props;
  }

  setHeaderFooterPictureProperties(
    sec: number,
    outerParaIdx: number,
    outerControlIdx: number,
    para: number,
    ci: number,
    patch: Record<string, unknown>,
    kind?: 'header' | 'footer',
  ): string {
    this.requireSessionId();
    const hit = this.findHeaderFooterPictureControl(
      Number(sec), Number(outerParaIdx), Number(outerControlIdx), Number(para), Number(ci), kind,
    );
    if (!hit || !isRecord(hit.control.pictureProps)) {
      throw new Error('그림 컨트롤을 찾을 수 없습니다.');
    }
    this.enqueueMutationOp('setHeaderFooterPictureProperties', {
      section: Number(sec),
      kind: hit.kind,
      outerParaIdx: Number(outerParaIdx),
      outerControlIdx: Number(outerControlIdx),
      para: Number(para),
      controlIndex: Number(ci),
      patch: patch ?? {},
    }, true);
    Object.assign(hit.control.pictureProps as Record<string, unknown>, patch ?? {});
    return JSON.stringify({ ok: true });
  }

  getHeaderFooterShapeProperties(
    sec: number,
    outerParaIdx: number,
    outerControlIdx: number,
    para: number,
    ci: number,
    kind?: 'header' | 'footer',
  ): ShapeProperties | null {
    const hit = this.findHeaderFooterShapeControl(
      Number(sec), Number(outerParaIdx), Number(outerControlIdx), Number(para), Number(ci), kind,
    );
    if (!hit || !isRecord(hit.control.shapeProps)) return null;
    const props = {} as ShapeProperties;
    Object.assign(props, hit.control.shapeProps);
    return props;
  }

  setHeaderFooterShapeProperties(
    sec: number,
    outerParaIdx: number,
    outerControlIdx: number,
    para: number,
    ci: number,
    patch: Record<string, unknown>,
    kind?: 'header' | 'footer',
  ): string {
    this.requireSessionId();
    const hit = this.findHeaderFooterShapeControl(
      Number(sec), Number(outerParaIdx), Number(outerControlIdx), Number(para), Number(ci), kind,
    );
    if (!hit || !isRecord(hit.control.shapeProps)) {
      throw new Error('도형 컨트롤을 찾을 수 없습니다.');
    }
    this.enqueueMutationOp('setHeaderFooterShapeProperties', {
      section: Number(sec),
      kind: hit.kind,
      outerParaIdx: Number(outerParaIdx),
      outerControlIdx: Number(outerControlIdx),
      para: Number(para),
      controlIndex: Number(ci),
      patch: patch ?? {},
    }, true);
    Object.assign(hit.control.shapeProps as Record<string, unknown>, patch ?? {});
    return JSON.stringify({ ok: true });
  }
  getHeaderFooterPreviewPage(): number { return 0; }
  navigateHeaderFooterByPage(): null { return null; }
  renderHeaderFooterEditPreviewToCanvas(): void {}
  toggleHideHeaderFooter(): string { return UNSUPPORTED_JSON; }

  insertTextInHeaderFooter(sectionIndex: number, isHeader: boolean, applyTo: number, _paraIdx: number, offset: number, text: string): string {
    this.requireSessionId();
    const hf = parseWasmRecord(this.getHeaderFooter(sectionIndex, isHeader, applyTo), 'getHeaderFooter');
    const cur = [...strOr(hf.text, '')];
    cur.splice(offset, 0, ...text);
    const nextText = cur.join('');
    const applyPage = applyToString(applyTo);
    const secHf = this.headerFooterBySection.get(sectionIndex) ?? { headers: [], footers: [] };
    const key = isHeader ? 'headers' : 'footers';
    const list = Array.isArray(secHf[key]) ? (secHf[key] as Array<Record<string, unknown>>) : [];
    const hit = list.find((item) => item.apply_page === applyPage && item.is_page_number !== true);
    if (hit) { hit.text = nextText; hit.paragraphs = [nextText]; }
    this.enqueueMutationOp('setHeaderFooterText', { section: sectionIndex, isFooter: !isHeader, applyPage, text: nextText }, true);
    return JSON.stringify({ ok: true });
  }
  deleteTextInHeaderFooter(): string { return UNSUPPORTED_JSON; }
  splitParagraphInHeaderFooter(): string { return UNSUPPORTED_JSON; }
  mergeParagraphInHeaderFooter(): string { return UNSUPPORTED_JSON; }
  replaceRangeInHeaderFooter(): string { return UNSUPPORTED_JSON; }
  insertFieldInHf(): string { return UNSUPPORTED_JSON; }
  insertNewNumber(): string { return UNSUPPORTED_JSON; }

  // ── Pictures, Shapes, Equations, Charts, Memos, Forms, Controls ──────────

  insertPicture(sec: number, para: number, _offset: number, bytes: Uint8Array, w?: number, h?: number, ext = 'png'): string {
    this.requireSessionId();
    const widthMm = typeof w === 'number' && Number.isFinite(w) && w > 0 ? Math.min(500, w / MM_TO_HU) : 50;
    const heightMm = typeof h === 'number' && Number.isFinite(h) && h > 0 ? Math.min(500, h / MM_TO_HU) : 40;
    this.enqueueCommand({
      InsertPicture: { section: sec, paragraph: para, bytes: Array.from(bytes), ext, width_mm: widthMm, height_mm: heightMm, wrap_mode: 'Square', alt_text: '' },
    }, true);
    return JSON.stringify({ ok: true });
  }
  assignPictureImage(): string { return UNSUPPORTED_JSON; }
  deletePictureControl(): string { return UNSUPPORTED_JSON; }
  deleteCellPictureControlByPath(): string { return UNSUPPORTED_JSON; }
  getPictureProperties(sec: number, para: number, ci: number): PictureProperties | null {
    const control = this.pictureControlAt(Number(sec), Number(para), Number(ci));
    if (!control || !isRecord(control.pictureProps)) return null;
    const props = {} as PictureProperties;
    Object.assign(props, control.pictureProps);
    return props;
  }
  setPictureProperties(sec: number, para: number, ci: number, patch: Record<string, unknown>): string {
    this.requireSessionId();
    const control = this.pictureControlAt(Number(sec), Number(para), Number(ci));
    if (!control || !isRecord(control.pictureProps)) {
      throw new Error('그림 컨트롤을 찾을 수 없습니다.');
    }
    this.enqueueMutationOp('setPictureProperties', {
      section: Number(sec), para: Number(para), controlIndex: Number(ci), patch: patch ?? {},
    }, true);
    Object.assign(control.pictureProps as Record<string, unknown>, patch ?? {});
    return JSON.stringify({ ok: true });
  }
  private parseCellPathArg(cellPath: unknown): NormalizedCellStep[] | null {
    if (typeof cellPath === 'string') {
      if (!cellPath.trim()) return null;
      try {
        const parsed = parseWasmJson(cellPath, (item): item is unknown => true, 'cellPath');
        const steps = normalizeCellPath(parsed);
        return steps.length > 0 ? steps : null;
      } catch {
        return null;
      }
    }
    if (!Array.isArray(cellPath)) return null;
    const steps = normalizeCellPath(cellPath);
    return steps.length > 0 ? steps : null;
  }

  private hydrateCachedTableArray(raw: unknown): Map<number, CachedTable> {
    const out = new Map<number, CachedTable>();
    if (!Array.isArray(raw)) return out;
    for (const entry of raw) {
      const nested = hydrateCachedTable(entry);
      if (nested) out.set(nested.tableIndex, nested);
    }
    return out;
  }

  private resolveObjectCellContext(
    sec: number,
    para: number,
    cellPath: NormalizedCellStep[],
  ): { controls: Array<Record<string, unknown>>; tables: Map<number, CachedTable> } | null {
    const top = this.cachedParagraph(sec, para);
    if (!top) return null;
    let controls = top.controls;
    let tables = top.tables;
    for (const step of cellPath) {
      const table = tables?.get(step.controlIndex);
      if (table) {
        const cols = Math.max(1, table.colCount);
        const row = Math.floor(step.cellIndex / cols);
        const col = step.cellIndex % cols;
        const cell = table.cells.get(`${row}:${col}`);
        if (!cell) return null;
        controls = cell.paragraphControls[step.cellParaIndex] ?? [];
        tables = cell.paragraphTables?.[step.cellParaIndex] ?? new Map();
        continue;
      }
      if (step.cellIndex !== 0) return null;
      const boxes = controls.filter((c) => c.kind === 'shape' || c.kind === 'textbox');
      const box = boxes[step.controlIndex];
      if (!box || !Array.isArray(box.paragraphData)) return null;
      const raw = box.paragraphData[step.cellParaIndex];
      if (!isRecord(raw)) return null;
      controls = Array.isArray(raw.controls)
        ? raw.controls.filter((c): c is Record<string, unknown> => isRecord(c))
        : [];
      tables = this.hydrateCachedTableArray(raw.tables);
    }
    return { controls, tables };
  }

  private cellPictureControlAt(
    sec: number,
    para: number,
    cellPath: unknown,
    ci: number,
  ): Record<string, unknown> | null {
    const steps = this.parseCellPathArg(cellPath);
    if (!steps) return null;
    const context = this.resolveObjectCellContext(sec, para, steps);
    if (!context) return null;
    const pictures = context.controls.filter((c) => c.kind === 'picture' || c.kind === 'emf');
    return pictures[ci] ?? null;
  }

  private cellShapeControlAt(
    sec: number,
    para: number,
    cellPath: unknown,
    ci: number,
  ): Record<string, unknown> | null {
    const steps = this.parseCellPathArg(cellPath);
    if (!steps) return null;
    const context = this.resolveObjectCellContext(sec, para, steps);
    if (!context) return null;
    const shapes = context.controls.filter((c) => c.kind === 'shape');
    if (ci < shapes.length) return shapes[ci];
    return context.controls.filter((c) => c.kind === 'textbox')[ci - shapes.length] ?? null;
  }

  getCellPicturePropertiesByPath(
    sec: number,
    para: number,
    cellPath: unknown,
    ci: number,
  ): PictureProperties | null {
    const control = this.cellPictureControlAt(Number(sec), Number(para), cellPath, Number(ci));
    if (!control || !isRecord(control.pictureProps)) return null;
    const props = {} as PictureProperties;
    Object.assign(props, control.pictureProps);
    return props;
  }

  setCellPicturePropertiesByPath(
    sec: number,
    para: number,
    cellPath: unknown,
    ci: number,
    patch: Record<string, unknown>,
  ): string {
    this.requireSessionId();
    const steps = this.parseCellPathArg(cellPath);
    if (!steps) throw new Error('셀 경로가 올바르지 않습니다.');
    const control = this.cellPictureControlAt(Number(sec), Number(para), steps, Number(ci));
    if (!control || !isRecord(control.pictureProps)) {
      throw new Error('그림 컨트롤을 찾을 수 없습니다.');
    }
    this.enqueueMutationOp('setCellPictureProperties', {
      section: Number(sec),
      para: Number(para),
      cellPath: steps,
      innerControlIdx: Number(ci),
      patch: patch ?? {},
    }, true);
    Object.assign(control.pictureProps as Record<string, unknown>, patch ?? {});
    return JSON.stringify({ ok: true });
  }
  relocateFloatingPicture(): string { return UNSUPPORTED_JSON; }
  capturePictureTransform(): number { return 0; }
  swapPictureTransform(): void {}
  sealPictureTransform(): void {}
  discardPictureTransform(): void {}

  createShapeControl(): string { return UNSUPPORTED_JSON; }
  deleteShapeControl(): string { return UNSUPPORTED_JSON; }
  deleteCellShapeControlByPath(): string { return UNSUPPORTED_JSON; }
  getShapeBBox(): null { return null; }
  getShapeProperties(sec: number, para: number, ci: number): ShapeProperties | null {
    const control = this.shapeControlAt(Number(sec), Number(para), Number(ci));
    if (!control || !isRecord(control.shapeProps)) return null;
    const props = {} as ShapeProperties;
    Object.assign(props, control.shapeProps);
    return props;
  }
  setShapeProperties(sec: number, para: number, ci: number, patch: Record<string, unknown>): string {
    this.requireSessionId();
    const control = this.shapeControlAt(Number(sec), Number(para), Number(ci));
    if (!control || !isRecord(control.shapeProps)) {
      throw new Error('도형 컨트롤을 찾을 수 없습니다.');
    }
    this.enqueueMutationOp('setShapeProperties', {
      section: Number(sec), para: Number(para), controlIndex: Number(ci), patch: patch ?? {},
    }, true);
    Object.assign(control.shapeProps as Record<string, unknown>, patch ?? {});
    return JSON.stringify({ ok: true });
  }
  getCellShapePropertiesByPath(
    sec: number,
    para: number,
    cellPath: unknown,
    ci: number,
  ): ShapeProperties | null {
    const control = this.cellShapeControlAt(Number(sec), Number(para), cellPath, Number(ci));
    if (!control || !isRecord(control.shapeProps)) return null;
    const props = {} as ShapeProperties;
    Object.assign(props, control.shapeProps);
    return props;
  }

  setCellShapePropertiesByPath(
    sec: number,
    para: number,
    cellPath: unknown,
    ci: number,
    patch: Record<string, unknown>,
  ): string {
    this.requireSessionId();
    const steps = this.parseCellPathArg(cellPath);
    if (!steps) throw new Error('셀 경로가 올바르지 않습니다.');
    const control = this.cellShapeControlAt(Number(sec), Number(para), steps, Number(ci));
    if (!control || !isRecord(control.shapeProps)) {
      throw new Error('도형 컨트롤을 찾을 수 없습니다.');
    }
    this.enqueueMutationOp('setCellShapeProperties', {
      section: Number(sec),
      para: Number(para),
      cellPath: steps,
      innerControlIdx: Number(ci),
      patch: patch ?? {},
    }, true);
    Object.assign(control.shapeProps as Record<string, unknown>, patch ?? {});
    return JSON.stringify({ ok: true });
  }
  getShapeText(): string { return ''; }
  changeShapeZOrder(): string { return UNSUPPORTED_JSON; }
  applyShapeZOrderPairs(): string { return UNSUPPORTED_JSON; }
  hasShapeZOrderInverse(): boolean { return false; }
  groupShapes(): string { return UNSUPPORTED_JSON; }
  ungroupShape(): string { return UNSUPPORTED_JSON; }
  moveConnectorMidpoint(): string { return UNSUPPORTED_JSON; }
  moveLineEndpoint(): string { return UNSUPPORTED_JSON; }
  updateConnectorsInSection(): void {}

  private resolveEquationFontSize(value: unknown): number {
    if (value === undefined) return DEFAULT_EQUATION_FONT_SIZE;
    if (
      typeof value !== 'number'
      || !Number.isInteger(value)
      || value < MIN_EQUATION_FONT_SIZE
      || value > MAX_EQUATION_FONT_SIZE
    ) {
      throw new Error('수식 글자 크기는 1pt 이상 127pt 이하여야 합니다.');
    }
    return value;
  }

  private resolveEquationColor(value: unknown): number {
    if (value === undefined) return 0;
    if (
      typeof value !== 'number'
      || !Number.isInteger(value)
      || value < 0
      || value > MAX_EQUATION_COLOR
    ) {
      throw new Error('수식 색상 값이 올바르지 않습니다.');
    }
    return value;
  }

  /** Returns the `ci`-th cached equation control of a paragraph in equation ordinal order. */
  private cachedEquationControl(sec: number, para: number, ci: number): Record<string, unknown> | null {
    if (
      !Number.isInteger(sec)
      || !Number.isInteger(para)
      || !Number.isInteger(ci)
      || sec < 0
      || para < 0
      || ci < 0
    ) {
      return null;
    }
    const paragraph = this._sections[sec]?.paragraphs[para];
    if (!paragraph) return null;
    let ordinal = 0;
    for (const control of paragraph.controls) {
      if (control.kind !== 'equation') continue;
      if (ordinal === ci) return control;
      ordinal += 1;
    }
    return null;
  }

  private cachedCellEquationControl(
    sec: number,
    para: number,
    ci: number,
    cellPath: NormalizedCellStep[],
  ): Record<string, unknown> | null {
    if (cellPath.length === 0) return this.cachedEquationControl(sec, para, ci);
    const cellParagraph = this.cachedCellParagraphAt(sec, para, cellPath);
    if (!cellParagraph) return null;
    return cellParagraph.controls.filter((control) => control.kind === 'equation')[ci] ?? null;
  }

  private resolveEquationCellPath(
    cellPathRaw: unknown,
    cellIdx?: number,
    cellParaIdx?: number,
  ): NormalizedCellStep[] {
    const normalized = normalizeCellPath(cellPathRaw);
    if (normalized.length > 0) return normalized;
    if (cellIdx !== undefined || cellParaIdx !== undefined) {
      return [{
        controlIndex: 0,
        cellIndex: Number.isInteger(cellIdx) ? Number(cellIdx) : 0,
        cellParaIndex: Number.isInteger(cellParaIdx) ? Number(cellParaIdx) : 0,
      }];
    }
    return [];
  }

  private noteParagraphControls(noteRef?: NoteControlRef): Array<Record<string, unknown>> | null {
    if (!noteRef || !Number.isInteger(noteRef.sectionIdx) || !Number.isInteger(noteRef.paraIdx)) return null;
    const paragraph = this.cachedParagraph(noteRef.sectionIdx, noteRef.paraIdx);
    if (!paragraph) return null;
    const isEndnote = String(noteRef.kind ?? '').toLowerCase() === 'endnote';
    const notes = paragraph.controls.filter((control) => control.kind === 'footnote' || control.kind === 'endnote');
    const note = notes[numOr(noteRef.controlIdx, -1)];
    if (!note) return null;
    if ((note.kind === 'endnote') !== isEndnote) return null;
    const paragraphs = Array.isArray(note.paragraphs) ? note.paragraphs : [];
    const entry = isRecord(paragraphs[numOr(noteRef.noteParaIdx, -1)]) ? paragraphs[numOr(noteRef.noteParaIdx, -1)] as Record<string, unknown> : null;
    const controls = entry && Array.isArray(entry.controls) ? entry.controls.filter((item): item is Record<string, unknown> => isRecord(item)) : [];
    return controls;
  }

  private cachedNoteEquationControl(noteRef?: NoteControlRef): Record<string, unknown> | null {
    const controls = this.noteParagraphControls(noteRef);
    if (!controls) return null;
    return controls.filter((control) => control.kind === 'equation')[numOr(noteRef?.innerControlIdx, 0)] ?? null;
  }

  private cachedHeaderFooterEquationControl(
    sec: number,
    headerFooter: unknown,
    para: number,
    ci: number,
  ): Record<string, unknown> | null {
    if (!isRecord(headerFooter)) return null;
    const raw = this.headerFooterBySection.get(sec);
    if (!raw) return null;
    const isFooter = strOr(headerFooter.kind, '').toLowerCase() === 'footer';
    const listRaw = raw[isFooter ? 'footers' : 'headers'];
    if (!Array.isArray(listRaw)) return null;
    const item = listRaw[numOr(headerFooter.outerParaIdx, -1)];
    if (!isRecord(item) || !Array.isArray(item.paragraphControls)) return null;
    const paragraph = item.paragraphControls[para];
    if (!Array.isArray(paragraph)) return null;
    const controls = paragraph.filter((entry): entry is Record<string, unknown> => isRecord(entry));
    return controls.filter((control) => control.kind === 'equation')[ci] ?? null;
  }

  private resolveCachedEquationControl(
    sec: number,
    para: number,
    ci: number,
    cellPathRaw?: unknown,
    cellIdx?: number,
    cellParaIdx?: number,
    headerFooterRaw?: unknown,
  ): { control: Record<string, unknown> | null; cellPath: NormalizedCellStep[]; nested: boolean } {
    if (isRecord(headerFooterRaw)) {
      return {
        control: this.cachedHeaderFooterEquationControl(sec, headerFooterRaw, para, ci),
        cellPath: [],
        nested: true,
      };
    }
    const cellPath = this.resolveEquationCellPath(cellPathRaw, cellIdx, cellParaIdx);
    if (cellPath.length > 0) {
      return {
        control: this.cachedCellEquationControl(sec, para, ci, cellPath),
        cellPath,
        nested: true,
      };
    }
    return { control: this.cachedEquationControl(sec, para, ci), cellPath: [], nested: false };
  }

  private equationPropsOf(control: Record<string, unknown>): EquationProperties {
    return {
      script: strOr(control.script, ''),
      fontSize: numOr(control.fontSize, DEFAULT_EQUATION_FONT_SIZE),
      color: numOr(control.color, 0),
      baseline: numOr(control.baseline, 0),
      fontName: strOr(control.fontName, ''),
      width: numOr(control.width, 0),
      height: numOr(control.height, 0),
      treatAsChar: boolOr(control.treatAsChar, true),
    };
  }

  private resolveEquationPatch(
    control: Record<string, unknown>,
    propsRaw: Record<string, unknown> | string,
  ): { script: string; fontSize: number; color: number } {
    const props = typeof propsRaw === 'string'
      ? parseWasmRecord(propsRaw, 'setEquationProperties')
      : (isRecord(propsRaw) ? propsRaw : null);
    if (!props) throw new Error('수식 속성 값이 올바르지 않습니다.');
    for (const key of Object.keys(props)) {
      if (props[key] !== undefined && key !== 'script' && key !== 'fontSize' && key !== 'color') {
        throw new Error(`지원하지 않는 수식 속성입니다: ${key}`);
      }
    }
    let nextScript = strOr(control.script, '');
    let nextFontSize = numOr(control.fontSize, DEFAULT_EQUATION_FONT_SIZE);
    let nextColor = numOr(control.color, 0);
    if (typeof props.script === 'string') {
      if (props.script.length > MAX_EQUATION_SCRIPT_LEN) {
        throw new Error('수식 스크립트가 허용 길이를 초과했습니다.');
      }
      nextScript = props.script;
    } else if (props.script !== undefined) {
      throw new Error('수식 스크립트는 문자열이어야 합니다.');
    }
    if (props.fontSize !== undefined) nextFontSize = this.resolveEquationFontSize(props.fontSize);
    if (props.color !== undefined) nextColor = this.resolveEquationColor(props.color);
    return { script: nextScript, fontSize: nextFontSize, color: nextColor };
  }

  insertEquation(
    sec: number,
    para: number,
    _offset: number,
    script: string,
    fontSize?: number,
    color?: number,
  ): { ok: boolean; paraIdx: number; controlIdx: number } {
    this.requireSessionId();
    if (typeof script !== 'string' || script.length > MAX_EQUATION_SCRIPT_LEN) {
      throw new Error('수식 스크립트가 허용 길이를 초과했습니다.');
    }
    if (!Number.isInteger(sec) || sec < 0) throw new Error('구역 인덱스가 올바르지 않습니다.');
    if (!Number.isInteger(para) || para < 0) throw new Error('문단 인덱스가 올바르지 않습니다.');
    const resolvedFontSize = this.resolveEquationFontSize(fontSize);
    const resolvedColor = this.resolveEquationColor(color);
    const paraCount = this.getParagraphCount(sec);
    const paraIdx = Math.min(para, paraCount);
    while (this._sections.length <= sec) {
      this._sections.push({ totalParagraphs: 0, paragraphs: [] });
    }
    const secObj = this._sections[sec];
    while (secObj.paragraphs.length < paraIdx) {
      secObj.paragraphs.push({
        text: '',
        controls: [],
        paraProps: defaultParaProperties(),
        styleId: 0,
        tables: new Map(),
      });
    }
    secObj.paragraphs.splice(paraIdx, 0, {
      text: '',
      controls: [{
        kind: 'equation',
        char_offset: 0,
        script,
        fontSize: resolvedFontSize,
        color: resolvedColor,
        width: 0,
        height: 0,
        treatAsChar: true,
        baseline: 0,
        fontName: '',
      }],
      paraProps: defaultParaProperties(),
      styleId: 0,
      tables: new Map(),
    });
    secObj.totalParagraphs = paraCount + 1;
    this._sectionCount = Math.max(this._sectionCount, this._sections.length);
    while (this._paraCounts.length <= sec) this._paraCounts.push(0);
    this._paraCounts[sec] = secObj.totalParagraphs;
    this._revision += 1;
    this._canUndo = true;
    this.caretRectCache.clear();
    this.runInBatch(() => {
      this.enqueueCommand({
        InsertEquation: { section: sec, paragraph_index: paraIdx, script },
      }, true);
      this.enqueueCommand({
        UpdateEquation: {
          section: sec,
          paragraph: paraIdx,
          control_index: 0,
          script,
          base_size_pt: resolvedFontSize / 100,
          color: hwpColorRefToRgb(resolvedColor),
        },
      }, true);
    });
    return { ok: true, paraIdx, controlIdx: 0 };
  }
  deleteEquationControl(
    sec: number,
    para: number,
    ci: number,
    cellPath?: unknown,
    noteRef?: unknown,
    headerFooter?: unknown,
  ): string {
    this.requireSessionId();
    if (!Number.isInteger(sec) || !Number.isInteger(para) || !Number.isInteger(ci) || sec < 0 || para < 0 || ci < 0) {
      throw new Error('수식 컨트롤 주소가 올바르지 않습니다.');
    }
    const hasNoteRef = isRecord(noteRef);
    const hasHeaderFooter = isRecord(headerFooter);
    const normalizedPath = normalizeCellPath(cellPath ?? []);
    if (hasNoteRef || hasHeaderFooter || normalizedPath.length > 0) {
      const payload: Record<string, unknown> = { section: sec, para, controlIndex: ci };
      if (hasNoteRef) payload.noteRef = noteRef;
      else if (hasHeaderFooter) payload.headerFooter = headerFooter;
      else payload.cellPath = normalizedPath;
      if (hasNoteRef) {
        if (!this.cachedNoteEquationControl(noteRef as NoteControlRef)) {
          throw new Error('수식 컨트롤을 찾을 수 없습니다.');
        }
      } else if (hasHeaderFooter) {
        if (!this.cachedHeaderFooterEquationControl(sec, headerFooter, para, ci)) {
          throw new Error('수식 컨트롤을 찾을 수 없습니다.');
        }
      } else if (!this.cachedCellEquationControl(sec, para, ci, normalizedPath)) {
        throw new Error('수식 컨트롤을 찾을 수 없습니다.');
      }
      if (hasNoteRef) {
        const noteControls = this.noteParagraphControls(noteRef as NoteControlRef);
        if (noteControls) {
          let ordinal = 0;
          for (let i = 0; i < noteControls.length; i += 1) {
            if (noteControls[i].kind !== 'equation') continue;
            if (ordinal === ci) { noteControls.splice(i, 1); break; }
            ordinal += 1;
          }
        }
      } else if (hasHeaderFooter) {
        this.removeHeaderFooterEquation(sec, headerFooter, para, ci);
      } else {
        const cellParagraph = this.cachedCellParagraphAt(sec, para, normalizedPath);
        if (cellParagraph) {
          let ordinal = 0;
          for (let i = 0; i < cellParagraph.controls.length; i += 1) {
            if (cellParagraph.controls[i].kind !== 'equation') continue;
            if (ordinal === ci) { cellParagraph.controls.splice(i, 1); break; }
            ordinal += 1;
          }
        }
      }
      this._revision += 1;
      this._canUndo = true;
      this.caretRectCache.clear();
      this.enqueueMutationOp('deleteEquation', payload, true);
      return JSON.stringify({ ok: true });
    }
    const paragraph = this._sections[sec]?.paragraphs[para];
    if (!paragraph) throw new Error('수식 컨트롤을 찾을 수 없습니다.');
    let ordinal = 0;
    let found = -1;
    for (let i = 0; i < paragraph.controls.length; i += 1) {
      const control = paragraph.controls[i];
      if (control.kind !== 'equation') continue;
      if (ordinal === ci) {
        found = i;
        break;
      }
      ordinal += 1;
    }
    if (found < 0) throw new Error('수식 컨트롤을 찾을 수 없습니다.');
    paragraph.controls.splice(found, 1);
    this._revision += 1;
    this._canUndo = true;
    this.caretRectCache.clear();
    this.enqueueCommand({
      DeleteEquation: {
        section: sec,
        paragraph: para,
        control_index: ci,
      },
    }, true);
    return JSON.stringify({ ok: true });
  }

  private removeHeaderFooterEquation(sec: number, headerFooter: unknown, para: number, ci: number): void {
    if (!isRecord(headerFooter)) return;
    const raw = this.headerFooterBySection.get(sec);
    if (!raw) return;
    const isFooter = strOr(headerFooter.kind, '').toLowerCase() === 'footer';
    const listRaw = raw[isFooter ? 'footers' : 'headers'];
    if (!Array.isArray(listRaw)) return;
    const item = listRaw[numOr(headerFooter.outerParaIdx, -1)];
    if (!isRecord(item) || !Array.isArray(item.paragraphControls)) return;
    const controls = item.paragraphControls[para];
    if (!Array.isArray(controls)) return;
    let ordinal = 0;
    for (let i = 0; i < controls.length; i += 1) {
      const control = controls[i];
      if (!isRecord(control) || control.kind !== 'equation') continue;
      if (ordinal === ci) { controls.splice(i, 1); break; }
      ordinal += 1;
    }
  }

  getEquationProperties(
    sec: number,
    para: number,
    ci: number,
    cellIdx?: number,
    cellParaIdx?: number,
    cellPath?: unknown,
    headerFooter?: unknown,
  ): EquationProperties {
    this.requireSessionId();
    const { control } = this.resolveCachedEquationControl(
      sec, para, ci, cellPath, cellIdx, cellParaIdx, headerFooter,
    );
    if (!control) throw new Error('수식 컨트롤을 찾을 수 없습니다.');
    return this.equationPropsOf(control);
  }

  setEquationProperties(
    sec: number,
    para: number,
    ci: number,
    cellIdx: number | undefined,
    cellParaIdx: number | undefined,
    propsRaw: Record<string, unknown> | string,
    cellPathRaw?: unknown,
    headerFooterRaw?: unknown,
  ): string {
    this.requireSessionId();
    const { control, cellPath, nested } = this.resolveCachedEquationControl(
      sec, para, ci, cellPathRaw, cellIdx, cellParaIdx, headerFooterRaw,
    );
    if (!control) throw new Error('수식 컨트롤을 찾을 수 없습니다.');
    const next = this.resolveEquationPatch(control, propsRaw);
    control.script = next.script;
    control.fontSize = next.fontSize;
    control.color = next.color;
    this._revision += 1;
    this._canUndo = true;
    this.caretRectCache.clear();
    if (nested) {
      const payload: Record<string, unknown> = {
        section: sec,
        para,
        controlIndex: ci,
        properties: { script: next.script, fontSize: next.fontSize, color: next.color },
      };
      if (isRecord(headerFooterRaw)) payload.headerFooter = headerFooterRaw;
      else if (cellPath.length > 0) payload.cellPath = cellPath;
      this.enqueueMutationOp('setEquationProperties', payload, true);
    } else {
      this.enqueueCommand({
        UpdateEquation: {
          section: sec,
          paragraph: para,
          control_index: ci,
          script: next.script,
          base_size_pt: next.fontSize / 100,
          color: hwpColorRefToRgb(next.color),
        },
      }, true);
    }
    return JSON.stringify({ ok: true });
  }
  private noteObjectCache = new Map<string, Record<string, unknown>>();

  private normalizeBridgeNoteRef(raw: unknown): NoteControlRef | undefined {
    if (!isRecord(raw)) return undefined;
    if (raw.kind !== 'footnote' && raw.kind !== 'endnote') return undefined;
    const fields = [raw.sectionIdx, raw.paraIdx, raw.controlIdx, raw.noteParaIdx, raw.innerControlIdx];
    if (!fields.every((value) => typeof value === 'number' && Number.isInteger(value))) return undefined;
    return {
      kind: raw.kind,
      sectionIdx: raw.sectionIdx as number,
      paraIdx: raw.paraIdx as number,
      controlIdx: raw.controlIdx as number,
      noteParaIdx: raw.noteParaIdx as number,
      innerControlIdx: raw.innerControlIdx as number,
    };
  }

  private normalizeNoteObjectProps(objectType: string, raw: Record<string, unknown>): Record<string, unknown> {
    const width = numOr(raw.width, 0);
    const height = numOr(raw.height, 0);
    const base: Record<string, unknown> = {
      width,
      height,
      treatAsChar: boolOr(raw.treatAsChar, true),
      textWrap: strOr(raw.textWrap, 'TopAndBottom'),
      vertRelTo: 'Para',
      vertAlign: 'Top',
      horzRelTo: 'Para',
      horzAlign: 'Left',
      vertOffset: numOr(raw.vertOffset, 0),
      horzOffset: numOr(raw.horzOffset, 0),
      description: strOr(raw.description, ''),
      captionText: strOr(raw.captionText, ''),
      sizeProtect: false,
      restrictInPage: true,
      allowOverlap: false,
      rotationAngle: 0,
      horzFlip: false,
      vertFlip: false,
      brightness: 0,
      contrast: 0,
      effect: 'RealPic',
      transparency: 0,
      originalWidth: width,
      originalHeight: height,
      cropLeft: 0,
      cropTop: 0,
      cropRight: 0,
      cropBottom: 0,
      paddingLeft: 0,
      paddingTop: 0,
      paddingRight: 0,
      paddingBottom: 0,
      outerMarginLeft: 0,
      outerMarginTop: 0,
      outerMarginRight: 0,
      outerMarginBottom: 0,
      borderColor: 0,
      borderWidth: 0,
      hasCaption: false,
      captionDirection: 'Bottom',
      captionVertAlign: 'Center',
      captionWidth: 0,
      captionSpacing: 0,
      captionMaxWidth: 0,
      captionIncludeMargin: false,
    };
    if (objectType === 'shape' || objectType === 'line') {
      return {
        ...base,
        ...raw,
        borderColor: numOr(raw.strokeColor, 0),
        borderWidth: numOr(raw.strokeWidth, 0),
        fillBgColor: typeof raw.fillColor === 'number' ? raw.fillColor : undefined,
        lineType: 1,
        textWrap: strOr(raw.textWrap, 'TopAndBottom'),
        vertOffset: numOr(raw.vertOffset, 0),
        horzOffset: numOr(raw.horzOffset, 0),
      };
    }
    return { ...base, ...raw };
  }

  private noteObjectPatchFor(objectType: string, patch: Record<string, unknown>): Record<string, unknown> {
    const pictureExt = [
      'sizeProtect', 'vertRelTo', 'vertAlign', 'horzRelTo', 'horzAlign', 'vertOffset', 'horzOffset',
      'restrictInPage', 'allowOverlap', 'rotationAngle', 'horzFlip', 'vertFlip', 'originalWidth',
      'originalHeight', 'cropLeft', 'cropTop', 'cropRight', 'cropBottom', 'paddingLeft', 'paddingTop',
      'paddingRight', 'paddingBottom', 'outerMarginLeft', 'outerMarginTop', 'outerMarginRight',
      'outerMarginBottom', 'borderColor', 'borderWidth', 'hasCaption', 'captionDirection',
      'captionVertAlign', 'captionWidth', 'captionSpacing', 'captionMaxWidth', 'captionIncludeMargin',
      'captionText', 'brightness', 'contrast', 'effect', 'transparency', 'shadowType', 'shadowColor', 'shadowOffsetX',
      'shadowOffsetY', 'shadowTransparency', 'reflectionEnabled', 'reflectionSize',
      'reflectionDistance', 'glowEnabled', 'glowColor', 'glowTransparency', 'glowSize',
      'softEdgeEnabled', 'softEdgeSize',
    ];
    const shapeExt = [
      'sizeProtect', 'vertRelTo', 'vertAlign', 'horzRelTo', 'horzAlign', 'restrictInPage',
      'allowOverlap', 'rotationAngle', 'horzFlip', 'vertFlip', 'outerMarginLeft', 'outerMarginTop',
      'outerMarginRight', 'outerMarginBottom', 'hasCaption', 'captionDirection', 'captionVertAlign',
      'captionWidth', 'captionSpacing', 'captionMaxWidth', 'captionIncludeMargin', 'captionText', 'borderColor',
      'borderWidth', 'borderAttr', 'borderOutlineStyle', 'lineType', 'lineEndShape', 'arrowStart',
      'arrowEnd', 'arrowStartSize', 'arrowEndSize', 'tbMarginLeft', 'tbMarginRight', 'tbMarginTop',
      'tbMarginBottom', 'tbVerticalAlign', 'roundRate', 'fillType', 'fillBgColor', 'fillPatColor',
      'fillPatType', 'fillAlpha', 'gradientType', 'gradientAngle', 'gradientCenterX',
      'gradientCenterY', 'gradientBlur', 'gradientStartColor', 'gradientEndColor', 'shadowType',
      'shadowColor', 'shadowOffsetX', 'shadowOffsetY', 'shadowTransparency', 'reflectionEnabled',
      'reflectionSize', 'reflectionDistance', 'glowEnabled', 'glowColor', 'glowTransparency',
      'glowSize', 'softEdgeEnabled', 'softEdgeSize', 'description',
    ];
    const tableExt = [
      'horzOffset', 'vertOffset', 'horzRelTo', 'vertRelTo', 'horzAlign', 'vertAlign',
      'sizeProtect', 'restrictInPage', 'allowOverlap',
    ];
    const allowed = new Set<string>(
      objectType === 'picture'
        ? ['width', 'height', 'treatAsChar', 'textWrap', 'description', ...pictureExt]
        : objectType === 'table'
          ? ['width', 'height', 'treatAsChar', 'repeatHeader', 'pageBreak', 'cellSpacing',
             'outerMarginLeft', 'outerMarginRight', 'outerMarginTop', 'outerMarginBottom', 'textWrap',
             ...tableExt]
          : objectType === 'equation'
            ? ['script', 'fontSize', 'color', 'width', 'height', 'treatAsChar']
            : ['width', 'height', 'treatAsChar', 'textWrap', 'horzOffset', 'vertOffset',
               'strokeColor', 'strokeWidth', 'fillColor', ...shapeExt],
    );
    const out: Record<string, unknown> = {};
    const shapeAlias = objectType === 'shape' || objectType === 'line' || objectType === 'textbox';
    for (const [key, value] of Object.entries(patch ?? {})) {
      if (shapeAlias) {
        if (key === 'borderColor') { out.strokeColor = value; continue; }
        if (key === 'borderWidth') { out.strokeWidth = value; continue; }
        if (key === 'fillBgColor') { out.fillColor = typeof value === 'number' ? value : null; continue; }
      }
      if (allowed.has(key)) {
        out[key] = value;
      }
    }
    return out;
  }

  getNoteTableProperties(noteRef: NoteControlRef): TableProperties {
    const raw = this.getNoteObjectProperties(noteRef, 'table');
    const pb = typeof raw.pageBreakCode === 'number'
      ? raw.pageBreakCode
      : (strOr(raw.pageBreak, 'Cell') === 'None' ? 0 : strOr(raw.pageBreak, 'Cell') === 'Table' ? 2 : 1);
    return {
      cellSpacing: numOr(raw.cellSpacing, 0),
      paddingLeft: 0,
      paddingRight: 0,
      paddingTop: 0,
      paddingBottom: 0,
      pageBreak: pb,
      repeatHeader: boolOr(raw.repeatHeader, true),
      treatAsChar: boolOr(raw.treatAsChar, true),
      tableWidth: numOr(raw.tableWidth, numOr(raw.width, 0)),
      tableHeight: numOr(raw.tableHeight, numOr(raw.height, 0)),
      outerLeft: numOr(raw.outerLeft, 0),
      outerRight: numOr(raw.outerRight, 0),
      outerTop: numOr(raw.outerTop, 0),
      outerBottom: numOr(raw.outerBottom, 0),
      borderFillId: numOr(raw.borderFillId, 0),
      textWrap: strOr(raw.textWrap, 'TopAndBottom'),
    };
  }

  setNoteTableProperties(noteRef: NoteControlRef, props: Record<string, unknown>): string {
    const patch: Record<string, unknown> = {};
    if (typeof props.treatAsChar === 'boolean') patch.treatAsChar = props.treatAsChar;
    if (typeof props.repeatHeader === 'boolean') patch.repeatHeader = props.repeatHeader;
    if (props.pageBreak !== undefined) {
      patch.pageBreak = typeof props.pageBreak === 'number'
        ? (props.pageBreak === 0 ? 'None' : props.pageBreak === 2 ? 'Table' : 'Cell')
        : props.pageBreak;
    }
    if (typeof props.cellSpacing === 'number') patch.cellSpacing = props.cellSpacing;
    if (typeof props.textWrap === 'string') patch.textWrap = props.textWrap;
    if (typeof props.tableWidth === 'number') patch.width = props.tableWidth;
    if (typeof props.tableHeight === 'number') patch.height = props.tableHeight;
    if (typeof props.outerLeft === 'number') patch.outerMarginLeft = props.outerLeft;
    if (typeof props.outerRight === 'number') patch.outerMarginRight = props.outerRight;
    if (typeof props.outerTop === 'number') patch.outerMarginTop = props.outerTop;
    if (typeof props.outerBottom === 'number') patch.outerMarginBottom = props.outerBottom;
    if (typeof props.width === 'number') patch.width = props.width;
    if (typeof props.height === 'number') patch.height = props.height;
    return this.setNoteObjectProperties(noteRef, 'table', patch);
  }

  private noteObjectCacheKey(noteRef: NoteControlRef, objectType: string): string {
    const nr = this.normalizeBridgeNoteRef(noteRef) ?? noteRef;
    return [
      objectType,
      nr.kind,
      nr.sectionIdx,
      nr.paraIdx,
      nr.controlIdx,
      nr.noteParaIdx,
      nr.innerControlIdx,
    ].join(':');
  }

  /** Fetches note-scoped object properties and stores them for synchronous dialog reads. */
  async prefetchNoteObjectProperties(
    noteRef: NoteControlRef,
    objectType: string,
  ): Promise<Record<string, unknown>> {
    await this.flushPendingOps();
    const sid = this.requireSessionId();
    const normalized = this.normalizeBridgeNoteRef(noteRef);
    if (!normalized) throw new Error('각주·미주 주소가 올바르지 않습니다.');
    const { response } = await this.invokeRaw({
      op: 'getNoteObjectProperties',
      sessionId: sid,
      noteRef: normalized,
      objectType,
    });
    if (response.ok !== true) {
      throw new Error(strOr(response.error, '각주·미주 개체 속성을 읽지 못했습니다.'));
    }
    const properties = isRecord(response.properties) ? response.properties : {};
    const normalizedProps = this.normalizeNoteObjectProps(objectType, properties);
    this.noteObjectCache.set(this.noteObjectCacheKey(normalized, objectType), normalizedProps);
    return { ...normalizedProps };
  }

  getNoteObjectProperties(
    noteRef: NoteControlRef,
    objectType: string,
  ): Record<string, unknown> {
    const normalized = this.normalizeBridgeNoteRef(noteRef);
    if (!normalized) throw new Error('각주·미주 주소가 올바르지 않습니다.');
    const cached = this.noteObjectCache.get(this.noteObjectCacheKey(normalized, objectType));
    if (!cached) throw new Error('각주·미주 개체 속성을 먼저 불러와야 합니다.');
    return { ...cached };
  }

  setNoteObjectProperties(
    noteRef: NoteControlRef,
    objectType: string,
    patch: Record<string, unknown>,
  ): string {
    this.requireSessionId();
    const normalized = this.normalizeBridgeNoteRef(noteRef);
    if (!normalized) throw new Error('각주·미주 주소가 올바르지 않습니다.');
    const filtered = this.noteObjectPatchFor(objectType, patch ?? {});
    if (Object.keys(filtered).length === 0) return JSON.stringify({ ok: true, changed: false });
    this.enqueueMutationOp('setNoteObjectProperties', {
      noteRef: normalized,
      objectType,
      patch: filtered,
    }, true);
    const key = this.noteObjectCacheKey(normalized, objectType);
    const cached = this.noteObjectCache.get(key);
    if (cached) this.noteObjectCache.set(key, { ...cached, ...filtered });
    return JSON.stringify({ ok: true });
  }

  deleteNoteObject(noteRef: NoteControlRef, objectType: string): string {
    this.requireSessionId();
    const normalized = this.normalizeBridgeNoteRef(noteRef);
    if (!normalized) throw new Error('각주·미주 주소가 올바르지 않습니다.');
    this.enqueueMutationOp('deleteNoteObject', {
      noteRef: normalized,
      objectType,
    }, true);
    this.noteObjectCache.delete(this.noteObjectCacheKey(normalized, objectType));
    return JSON.stringify({ ok: true });
  }

  async copyNoteObjectAsync(noteRef: NoteControlRef, objectType: string): Promise<Record<string, unknown>> {
    await this.flushPendingOps();
    const sid = this.requireSessionId();
    const normalized = this.normalizeBridgeNoteRef(noteRef);
    if (!normalized) throw new Error('각주·미주 주소가 올바르지 않습니다.');
    const { response } = await this.invokeRaw({
      op: 'copyNoteObject',
      sessionId: sid,
      noteRef: normalized,
      objectType,
    });
    if (response.ok !== true) {
      throw new Error(strOr(response.error, '각주·미주 개체를 복사하지 못했습니다.'));
    }
    this._clipboardText = strOr(response.text, '[개체]');
    return response;
  }

  async cutNoteObjectAsync(noteRef: NoteControlRef, objectType: string): Promise<Record<string, unknown>> {
    await this.flushPendingOps();
    const sid = this.requireSessionId();
    const normalized = this.normalizeBridgeNoteRef(noteRef);
    if (!normalized) throw new Error('각주·미주 주소가 올바르지 않습니다.');
    const { response } = await this.invokeRaw({
      op: 'cutNoteObject',
      sessionId: sid,
      noteRef: normalized,
      objectType,
      includeDirtyPagesMax: 4,
      includeCacheSync: true,
      caretPos: { ...this._caretPos },
    });
    this.applyEditTurnDelta(response);
    this.onViewSyncNeeded?.();
    const result = isRecord(response.result) ? response.result : response;
    this.noteObjectCache.delete(this.noteObjectCacheKey(normalized, objectType));
    return result;
  }

  moveNoteObject(
    noteRef: NoteControlRef,
    objectType: string,
    targetNoteParaIdx: number,
    targetRunIndex?: number,
  ): string {
    this.requireSessionId();
    const normalized = this.normalizeBridgeNoteRef(noteRef);
    if (!normalized) throw new Error('각주·미주 주소가 올바르지 않습니다.');
    this.enqueueMutationOp('moveNoteObject', {
      noteRef: normalized,
      objectType,
      targetNoteParaIdx,
      ...(targetRunIndex !== undefined ? { targetRunIndex } : {}),
    }, true);
    return JSON.stringify({ ok: true });
  }

  resizeNoteObject(
    noteRef: NoteControlRef,
    objectType: string,
    width?: number,
    height?: number,
  ): string {
    this.requireSessionId();
    const normalized = this.normalizeBridgeNoteRef(noteRef);
    if (!normalized) throw new Error('각주·미주 주소가 올바르지 않습니다.');
    this.enqueueMutationOp('resizeNoteObject', {
      noteRef: normalized,
      objectType,
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
    }, true);
    return JSON.stringify({ ok: true });
  }

  getNoteEquationProperties(noteRef?: NoteControlRef): EquationProperties {
    if (!noteRef) throw new Error('각주·미주 수식 주소가 필요합니다.');
    const normalized = this.normalizeBridgeNoteRef(noteRef);
    if (!normalized) throw new Error('각주·미주 주소가 올바르지 않습니다.');
    const key = this.noteObjectCacheKey(normalized, 'equation');
    const cached = this.noteObjectCache.get(key);
    if (cached) {
      return {
        script: strOr(cached.script, ''),
        fontSize: numOr(cached.fontSize, DEFAULT_EQUATION_FONT_SIZE),
        color: numOr(cached.color, 0),
        width: numOr(cached.width, 0),
        height: numOr(cached.height, 0),
        treatAsChar: boolOr(cached.treatAsChar, true),
        baseline: numOr(cached.baseline, 0),
        fontName: strOr(cached.fontName, ''),
      };
    }
    const control = this.cachedNoteEquationControl(normalized);
    if (control) return this.equationPropsOf(control);
    throw new Error('각주·미주 개체 속성을 먼저 불러와야 합니다.');
  }

  setNoteEquationProperties(noteRef?: NoteControlRef, propsRaw?: Record<string, unknown> | string): string {
    if (!noteRef) throw new Error('각주·미주 수식 주소가 필요합니다.');
    const normalized = this.normalizeBridgeNoteRef(noteRef);
    if (!normalized) throw new Error('각주·미주 주소가 올바르지 않습니다.');
    const props = typeof propsRaw === 'string'
      ? parseWasmRecord(propsRaw, 'setNoteEquationProperties')
      : (isRecord(propsRaw) ? propsRaw : null);
    if (!props) throw new Error('수식 속성 값이 올바르지 않습니다.');
    const patch: Record<string, unknown> = {};
    if (typeof props.script === 'string') {
      if (props.script.length > MAX_EQUATION_SCRIPT_LEN) {
        throw new Error('수식 스크립트가 허용 길이를 초과했습니다.');
      }
      patch.script = props.script;
    } else if (props.script !== undefined) {
      throw new Error('수식 스크립트는 문자열이어야 합니다.');
    }
    if (props.fontSize !== undefined) patch.fontSize = this.resolveEquationFontSize(props.fontSize);
    if (props.color !== undefined) patch.color = this.resolveEquationColor(props.color);
    if (props.width !== undefined) patch.width = numOr(props.width, 0);
    if (props.height !== undefined) patch.height = numOr(props.height, 0);
    if (props.treatAsChar !== undefined) patch.treatAsChar = Boolean(props.treatAsChar);
    const key = this.noteObjectCacheKey(normalized, 'equation');
    if (this.noteObjectCache.has(key)) {
      const result = this.setNoteObjectProperties(normalized, 'equation', patch);
      const cached = this.noteObjectCache.get(key);
      if (cached) {
        if (patch.script !== undefined) cached.script = patch.script;
        if (patch.fontSize !== undefined) cached.fontSize = patch.fontSize;
        if (patch.color !== undefined) cached.color = patch.color;
        if (patch.width !== undefined) cached.width = patch.width;
        if (patch.height !== undefined) cached.height = patch.height;
        if (patch.treatAsChar !== undefined) cached.treatAsChar = patch.treatAsChar;
      }
      return result;
    }
    this.requireSessionId();
    const control = this.cachedNoteEquationControl(normalized);
    if (!control) throw new Error('각주·미주 안의 수식 컨트롤을 찾을 수 없습니다.');
    const next = this.resolveEquationPatch(control, patch);
    control.script = next.script;
    control.fontSize = next.fontSize;
    control.color = next.color;
    this._revision += 1;
    this._canUndo = true;
    this.caretRectCache.clear();
    this.enqueueMutationOp('setEquationProperties', {
      section: normalized.sectionIdx,
      para: normalized.paraIdx,
      controlIndex: normalized.innerControlIdx,
      noteRef: normalized,
      properties: { script: next.script, fontSize: next.fontSize, color: next.color },
    }, true);
    return JSON.stringify({ ok: true });
  }
  async renderEquationPreviewAsync(
    script: string,
    fontSizeHwpunit = DEFAULT_EQUATION_FONT_SIZE,
    color = 0,
  ): Promise<string> {
    const sid = this.requireSessionId();
    if (typeof script !== 'string' || script.length > MAX_EQUATION_SCRIPT_LEN) {
      throw new Error('수식 스크립트가 허용 길이를 초과했습니다.');
    }
    const size = this.resolveEquationFontSize(fontSizeHwpunit);
    const tint = this.resolveEquationColor(color);
    if (script.trim().length === 0) return '';
    const { response } = await this.invokeRaw({
      op: 'renderEquationPreview',
      sessionId: sid,
      script,
      fontSize: size,
      color: tint,
    });
    return strOr(response.svg, '');
  }
  promoteOleEquation(_sec?: number, _para?: number, _ci?: number): string {
    return JSON.stringify({
      ok: false,
      error: '레거시 OLE 수식의 네이티브 수식 전환은 지원하지 않습니다.',
    });
  }

  /** Cached body-chart enumeration, hydrated from snapshot/delta `charts` and `listChartsAsync`. */
  listCharts(): ChartRefJson[] { return this._charts.map((chart) => ({ ...chart })); }

  /** Cached chart data from the last `getChartDataAsync` / queued edit for this chart index. */
  getChartDataByIndex(index: number): ChartDataResult | null {
    const cached = this.chartDataCache.get(index);
    return cached ? { ...cached, series: cached.series?.map((s) => ({ ...s, values: [...s.values] })) } : null;
  }

  /**
   * Synchronous write path for snapshot-based editing: validates the payload shape, queues
   * `setChartDataByIndex` on the native FIFO queue, and returns the optimistic result the
   * dialog expects. Semantic rejection still comes from the Rust dryRun (`setChartDataAsync`).
   */
  setChartDataByIndex(index: number, edits: ChartEditsInput): SetChartDataResult {
    this.requireSessionId();
    if (!isRecord(edits) || !Array.isArray(edits.series)
      || !edits.series.every((series) => isRecord(series) && Array.isArray(series.values))) {
      return { ok: false, invalid: [{ reason: 'invalidEdits', message: 'chart edits must carry series values' }] };
    }
    const cached = this.chartDataCache.get(index);
    const changedCount = this.chartChangedCount(cached, edits);
    this.enqueueMutationOp('setChartDataByIndex', { index, edits }, true);
    this.applyChartEditsToCache(index, edits);
    this._revision += 1;
    this._canUndo = true;
    this.caretRectCache.clear();
    this.selectionRectCache.clear();
    return { ok: true, chart: index + 1, changedCount, wrote: ['nestedCopy'] };
  }

  getMemos(): MemoInfo[] {
    return this._memos.map((memo) => ({ ...memo }));
  }
  getMemoAnchors(): MemoAnchor[] {
    return this._memos.map((memo) => ({
      sectionIndex: memo.sectionIndex,
      paraIndex: memo.paraIndex,
      startCharIdx: memo.startCharIdx,
      endCharIdx: memo.endCharIdx,
      path: memo.path,
    }));
  }
  getMemoDisplayPage(memo: MemoInfo): number {
    const current = this._memos.find((item) => item.id === memo.id) ?? memo;
    return Math.max(0, Math.trunc(current.page || 0));
  }
  getMemoTarget(memo: MemoInfo, _forHitTest = false): {
    start: DocumentPosition;
    end: DocumentPosition;
    rect: CursorRect;
    highlight: SelectionRect[];
  } | null {
    const current = this._memos.find((item) => item.id === memo.id) ?? memo;
    if (current.paraIndex === null || current.sectionIndex < 0) return null;
    const startOffset = current.startCharIdx ?? 0;
    const endOffset = Math.max(startOffset, current.endCharIdx ?? startOffset);
    const pathEntries = Array.isArray(current.path) ? current.path : [];
    const noteEntry = pathEntries.find((entry) => entry.type === 'note');
    if (noteEntry && noteEntry.type === 'note') {
      const rect = this.getCursorRectInNote(
        current.sectionIndex,
        current.paraIndex,
        noteEntry.controlIndex,
        noteEntry.noteParaIndex,
        startOffset,
      );
      if (!rect) return null;
      const start: DocumentPosition = {
        sectionIndex: current.sectionIndex,
        paragraphIndex: current.paraIndex,
        charOffset: startOffset,
      };
      const end: DocumentPosition = { ...start, charOffset: endOffset };
      return { start, end, rect, highlight: [] };
    }
    if (pathEntries.length > 0) {
      const tuplePath = pathEntries.map((entry) => [
        entry.controlIndex,
        entry.type === 'cell' ? entry.cellIndex : 0,
        entry.type === 'note' ? entry.noteParaIndex : entry.paraIndex,
      ]);
      const pathJson = JSON.stringify(tuplePath);
      const rect = this.getCursorRectByPath(current.sectionIndex, current.paraIndex, pathJson, startOffset);
      if (!rect) return null;
      const last = tuplePath[tuplePath.length - 1];
      const cellPath: CellPathEntry[] = pathEntries.map((entry) => ({
        controlIndex: entry.controlIndex,
        cellIndex: entry.type === 'cell' ? entry.cellIndex : 0,
        cellParaIndex: entry.type === 'note' ? entry.noteParaIndex : entry.paraIndex,
      }));
      const start: DocumentPosition = {
        sectionIndex: current.sectionIndex,
        paragraphIndex: current.paraIndex,
        charOffset: startOffset,
        parentParaIndex: current.paraIndex,
        controlIndex: last[0],
        cellIndex: last[1],
        cellParaIndex: last[2],
        cellPath,
      };
      const end: DocumentPosition = { ...start, charOffset: endOffset };
      const highlight = endOffset > startOffset
        ? this.getSelectionRectsInCellByPath(
            current.sectionIndex,
            current.paraIndex,
            pathJson,
            last[2],
            startOffset,
            last[2],
            endOffset,
          )
        : [];
      return { start, end, rect, highlight };
    }
    const rect = this.getCursorRect(current.sectionIndex, current.paraIndex, startOffset);
    if (!rect) return null;
    const start: DocumentPosition = {
      sectionIndex: current.sectionIndex,
      paragraphIndex: current.paraIndex,
      charOffset: startOffset,
    };
    const end: DocumentPosition = {
      sectionIndex: current.sectionIndex,
      paragraphIndex: current.paraIndex,
      charOffset: endOffset,
    };
    const highlight = endOffset > startOffset
      ? this.getSelectionRects(current.sectionIndex, current.paraIndex, startOffset, current.paraIndex, endOffset)
      : [];
    return { start, end, rect, highlight };
  }
  insertMemo(target: HyperlinkTarget, start: number, end: number, author: string, text: string): string {
    if (!this.sessionId) {
      return JSON.stringify({ ok: false, code: 'memo_unsupported_place', message: '문서가 열려 있지 않습니다.' });
    }
    const authorText = String(author ?? '').trim();
    const body = String(text ?? '').replace(/[\r\n]+$/, '');
    if (!body.trim()) {
      return JSON.stringify({ ok: false, code: 'memo_text_too_long', message: '메모 내용을 입력해 주세요.' });
    }
    if (authorText.length > 256 || body.length > 65536) {
      return JSON.stringify({ ok: false, code: 'memo_text_too_long', message: '메모 내용이 너무 깁니다.' });
    }
    const paraIndex = target.para;
    const cellPath = normalizeCellPath(target.cellPath ?? []);
    if (target.noteRef) {
      if (cellPath.length > 0) {
        return JSON.stringify({ ok: false, code: 'memo_unsupported_place', message: '각주 주소와 셀 경로를 함께 쓸 수 없습니다.' });
      }
      const nr = target.noteRef;
      if ((nr.kind !== 'footnote' && nr.kind !== 'endnote')
        || !Number.isInteger(nr.controlIdx) || nr.controlIdx < 0
        || !Number.isInteger(nr.noteParaIdx) || nr.noteParaIdx < 0) {
        return JSON.stringify({ ok: false, code: 'memo_unsupported_place', message: '각주 주소가 올바르지 않습니다.' });
      }
      const noteMemoPath = [{
        type: 'note' as const,
        kind: nr.kind,
        controlIndex: nr.controlIdx,
        noteParaIndex: nr.noteParaIdx,
      }];
      const overlaps = this._memos.some((memo) => {
        const existing = memo.path ?? [];
        const entry = existing[0];
        return memo.sectionIndex === nr.sectionIdx
          && memo.paraIndex === nr.paraIdx
          && existing.length === 1
          && entry?.type === 'note'
          && entry.kind === nr.kind
          && entry.controlIndex === nr.controlIdx
          && entry.noteParaIndex === nr.noteParaIdx
          && (memo.startCharIdx ?? 0) < end && start < (memo.endCharIdx ?? start);
      });
      if (overlaps) {
        return JSON.stringify({ ok: false, code: 'memo_overlap', message: '선택한 범위에 이미 메모가 있습니다.' });
      }
      const id = this._nextMemoId;
      this._nextMemoId = id + 1;
      const date = new Date().toISOString();
      this._memos = [...this._memos, {
        id,
        index: this._memos.length,
        parentId: null,
        author: authorText,
        date,
        text: body,
        page: 0,
        editable: true,
        readOnlyReason: null,
        sectionIndex: nr.sectionIdx,
        paraIndex: nr.paraIdx,
        startCharIdx: start,
        endCharIdx: Math.max(start, end),
        path: noteMemoPath,
      }];
      this.onMemosChanged?.();
      this.enqueueMutationOp('insertMemo', {
        section: nr.sectionIdx,
        para: nr.paraIdx,
        startChar: start,
        endChar: Math.max(start, end),
        author: authorText,
        text: body,
        date,
        noteRef: { ...nr, innerControlIdx: nr.innerControlIdx ?? 0 },
      }, true);
      return JSON.stringify({ ok: true, id });
    }
    const memoPath = cellPath.map((step) => ({
      type: 'cell' as const,
      controlIndex: step.controlIndex,
      cellIndex: step.cellIndex,
      paraIndex: step.cellParaIndex,
    }));
    const pathMatches = (memo: MemoInfo): boolean => {
      const existing = memo.path ?? [];
      if (existing.length !== memoPath.length) return false;
      return existing.every((entry, index) => {
        const next = memoPath[index];
        return entry.type === next.type
          && entry.controlIndex === next.controlIndex
          && (entry.type === 'cell' ? entry.cellIndex : 0) === next.cellIndex
          && entry.paraIndex === next.paraIndex;
      });
    };
    const overlaps = this._memos.some((memo) => memo.sectionIndex === target.section
      && memo.paraIndex === paraIndex
      && pathMatches(memo)
      && (memo.startCharIdx ?? 0) < end && start < (memo.endCharIdx ?? start));
    if (overlaps) {
      return JSON.stringify({ ok: false, code: 'memo_overlap', message: '선택한 범위에 이미 메모가 있습니다.' });
    }
    const id = this._nextMemoId;
    this._nextMemoId = id + 1;
    const date = new Date().toISOString();
    const next: MemoInfo[] = [...this._memos, {
      id,
      index: this._memos.length,
      parentId: null,
      author: authorText,
      date,
      text: body,
      page: 0,
      editable: true,
      readOnlyReason: null,
      sectionIndex: target.section,
      paraIndex,
      startCharIdx: start,
      endCharIdx: Math.max(start, end),
      path: memoPath.length > 0 ? memoPath : null,
    }];
    this._memos = next;
    this.onMemosChanged?.();
    const payload: Record<string, unknown> = {
      section: target.section,
      para: paraIndex,
      startChar: start,
      endChar: Math.max(start, end),
      author: authorText,
      text: body,
      date,
    };
    if (memoPath.length > 0) {
      payload.cellPath = memoPath.map((entry) => ({
        controlIndex: entry.controlIndex,
        cellIndex: entry.cellIndex,
        cellParaIndex: entry.paraIndex,
      }));
    }
    this.enqueueMutationOp('insertMemo', payload, true);
    return JSON.stringify({ ok: true, id });
  }
  insertMemoReply(): string {
    return JSON.stringify({ ok: false, code: 'memo_unsupported_place', message: '지원하지 않는 메모 작업입니다.' });
  }
  updateMemo(id: number, text: string): string {
    const body = String(text ?? '').replace(/[\r\n]+$/, '');
    if (!body.trim()) {
      return JSON.stringify({ ok: false, code: 'memo_text_too_long', message: '메모 내용을 입력해 주세요.' });
    }
    if (body.length > 65536) {
      return JSON.stringify({ ok: false, code: 'memo_text_too_long', message: '메모 내용이 너무 깁니다.' });
    }
    const memo = this._memos.find((item) => item.id === id);
    if (!memo) {
      return JSON.stringify({ ok: false, code: 'memo_not_found', message: '메모를 찾지 못했습니다.' });
    }
    memo.text = body;
    this.onMemosChanged?.();
    this.enqueueMutationOp('updateMemo', { id, text: body }, true);
    return JSON.stringify({ ok: true, id });
  }
  removeMemo(id: number): string {
    const index = this._memos.findIndex((item) => item.id === id);
    if (index < 0) {
      return JSON.stringify({ ok: false, code: 'memo_not_found', message: '메모를 찾지 못했습니다.' });
    }
    this._memos.splice(index, 1);
    this._memos.forEach((memo, nextIndex) => { memo.index = nextIndex; });
    this.onMemosChanged?.();
    this.enqueueMutationOp('deleteMemo', { id }, true);
    return JSON.stringify({ ok: true, id });
  }
  getMemoShapes(): MemoShapeInfo[] {
    return this._memoShapes.map((shape) => ({ ...shape }));
  }
  updateMemoShape(shape: MemoShapeInfo): string {
    const normalized = normalizeMemoShape(shape);
    const index = this._memoShapes.findIndex((item) => item.id === normalized.id);
    if (index >= 0) this._memoShapes[index] = normalized;
    else this._memoShapes.push(normalized);
    this.onMemosChanged?.();
    this.enqueueMutationOp('updateMemoShape', { shape: normalized }, false);
    return JSON.stringify({ ok: true, shape: normalized });
  }

  getFormObjectAt(): { found: false } { return { found: false }; }
  getFormObjectInfo(): { ok: false } { return { ok: false }; }
  getFormActionContext(): null { return null; }
  applyFormActionUpdates(): void {}
  setFormValue(): string { return UNSUPPORTED_JSON; }
  setFormValueInCell(): string { return UNSUPPORTED_JSON; }

  getControls(): unknown[] { return []; }
  getControlImageData(): Uint8Array | null { return null; }
  getControlImageMime(): string { return 'image/png'; }
  getSourceImageBytes(): Uint8Array | null { return null; }
  getSourceFontBytes(): Uint8Array | null { return null; }
  findNearestControlAt(_place: ControlPlace): { type: 'none' } { return { type: 'none' }; }
  findNearestControlForward(): { type: 'none' } { return { type: 'none' }; }
  findNearestControlBackward(): { type: 'none' } { return { type: 'none' }; }

  navigateNextEditable(
    sec: number,
    para: number,
    charOffset: number,
    delta: number,
    contextJson = '[]',
  ): { type: 'text'; sec: number; para: number; charOffset: number; context: NavContextEntry[] } | { type: 'boundary' } {
    if (!this.sessionId) return { type: 'boundary' };
    try {
      if (parseWasmArray(contextJson, 'navigateNextEditable').length > 0) return { type: 'boundary' };
    } catch { return { type: 'boundary' }; }
    const paraCount = this.getParagraphCount(sec);
    if (para < 0 || para >= paraCount) return { type: 'boundary' };
    const step = delta >= 0 ? 1 : -1;
    const nextOffset = charOffset + step;
    const paraLen = this.getParagraphLength(sec, para);
    if (nextOffset >= 0 && nextOffset <= paraLen) return { type: 'text', sec, para, charOffset: nextOffset, context: [] };
    if (step > 0 && para + 1 < paraCount) return { type: 'text', sec, para: para + 1, charOffset: 0, context: [] };
    if (step < 0 && para > 0) return { type: 'text', sec, para: para - 1, charOffset: this.getParagraphLength(sec, para - 1), context: [] };
    return { type: 'boundary' };
  }

  // ── Clipboard ────────────────────────────────────────────────────────────

  hasInternalClipboard(): boolean { return this._clipboardText.length > 0; }
  clipboardHasControl(): boolean { return false; }
  getClipboardText(): string { return this._clipboardText; }
  getClipboardHtml(): string { return this._clipboardHtml; }

  copySelection(sectionIndex: number, startPara: number, startOffset: number, endPara: number, endOffset: number): string {
    const parts: string[] = [];
    for (let p = startPara; p <= endPara; p += 1) {
      const len = this.getParagraphLength(sectionIndex, p);
      const from = p === startPara ? startOffset : 0;
      const to = p === endPara ? Math.min(endOffset, len) : len;
      parts.push(this.getTextRange(sectionIndex, p, from, Math.max(0, to - from)));
    }
    this._clipboardText = parts.join('\n');
    return JSON.stringify({ ok: true, text: this._clipboardText });
  }
  copySelectionInCell(): string { return UNSUPPORTED_JSON; }
  copySelectionInCellByPath(): string { return UNSUPPORTED_JSON; }
  copySelectionInHeaderFooter(): string { return UNSUPPORTED_JSON; }
  copyControl(): string { return UNSUPPORTED_JSON; }
  copyTableCellRangeByPath(): string { return UNSUPPORTED_JSON; }
  pasteInternal(s: number, p: number, o: number): string { return this._clipboardText ? this.insertText(s, p, o, this._clipboardText) : JSON.stringify({ ok: false }); }
  pasteInternalInCell(s: number, p: number, c: number, cell: number, cp: number, o: number): string { return this._clipboardText ? this.insertTextInCell(s, p, c, cell, cp, o, this._clipboardText) : JSON.stringify({ ok: false }); }
  pasteInternalInCellByPath(s: number, p: number, path: string, o: number): string { return this._clipboardText ? this.insertTextInCellByPath(s, p, path, o, this._clipboardText) : JSON.stringify({ ok: false }); }
  pasteControl(): string { return UNSUPPORTED_JSON; }
  pasteHtml(s: number, p: number, o: number, html: string): string { return this.insertText(s, p, o, html.replace(/<[^>]+>/g, '')); }
  pasteHtmlInCell(s: number, p: number, c: number, cell: number, cp: number, o: number, html: string): string { return this.insertTextInCell(s, p, c, cell, cp, o, html.replace(/<[^>]+>/g, '')); }
  pasteHtmlInCellByPath(s: number, p: number, path: string, o: number, html: string): string { return this.insertTextInCellByPath(s, p, path, o, html.replace(/<[^>]+>/g, '')); }
  pasteHwpJson(): string { return UNSUPPORTED_JSON; }
  exportSelectionHtml(): string { return ''; }
  exportSelectionInCellHtml(): string { return ''; }
  exportSelectionInCellHtmlByPath(): string { return ''; }
  exportControlHtml(): string { return ''; }

  // ── Native Undo / Redo & In-Memory Rust Snapshots ────────────────────────

  canUndo(): boolean { return this.sessionId !== null && this._canUndo; }
  canRedo(): boolean { return this.sessionId !== null && this._canRedo; }

  undo(): boolean {
    if (!this.sessionId) return false;
    this.enqueueMutationOp('undo', {}, true);
    return true;
  }

  redo(): boolean {
    if (!this.sessionId) return false;
    this.enqueueMutationOp('redo', {}, true);
    return true;
  }

  snapshotCapacity(): number { return SNAPSHOT_CAPACITY; }

  saveSnapshot(): number {
    this.requireSessionId();
    const id = this.nextSnapshotId;
    this.nextSnapshotId += 1;
    if (this.localSnapshots.size >= SNAPSHOT_CAPACITY) {
      const oldest = this.localSnapshots.keys().next().value;
      if (oldest !== undefined) this.localSnapshots.delete(oldest);
    }
    this.localSnapshots.set(id, {
      sections: cloneSections(this._sections),
      paraCounts: this._paraCounts.slice(),
      pageCount: this._pageCount,
      sectionCount: this._sectionCount,
      pageNumbers: [...this.pageNumberBySection.entries()].map(([k, v]) => [k, { ...v }]),
      sectionDefs: [...this.sectionDefs.entries()].map(([k, v]) => [k, { ...v }]),
      headerFooters: [...this.headerFooterBySection.entries()].map(([k, v]) => [k, structuredClone(v)]),
      columnDefs: [...this.columnDefs.entries()].map(([k, v]) => [k, { ...v }]),
      fields: structuredClone(this._fields),
      outline: structuredClone(this._outline),
      fileName: this._fileName,
    });
    this.enqueueSessionOp({ op: 'saveSnapshot', snapshotId: id }, { applyDelta: false, notifyView: false });
    return id;
  }

  restoreSnapshot(id: number): boolean {
    const snap = this.localSnapshots.get(id);
    if (!snap || !this.sessionId) return false;
    this._sections = cloneSections(snap.sections);
    this._paraCounts = snap.paraCounts.slice();
    this._pageCount = snap.pageCount;
    this._sectionCount = snap.sectionCount;
    this.pageNumberBySection.clear();
    for (const [k, v] of snap.pageNumbers) this.pageNumberBySection.set(k, { ...v });
    this.sectionDefs.clear();
    for (const [k, v] of snap.sectionDefs) this.sectionDefs.set(k, { ...v });
    this.headerFooterBySection.clear();
    for (const [k, v] of snap.headerFooters) this.headerFooterBySection.set(k, structuredClone(v));
    this.columnDefs.clear();
    for (const [k, v] of snap.columnDefs) this.columnDefs.set(k, { ...v });
    this._fields = structuredClone(snap.fields);
    this._outline = structuredClone(snap.outline);
    this._fileName = snap.fileName;
    this._revision += 1;
    this.caretRectCache.clear();
    this.selectionRectCache.clear();
    this.enqueueMutationOp('restoreSnapshot', { snapshotId: id }, true);
    return true;
  }

  discardSnapshot(id: number): void {
    this.localSnapshots.delete(id);
    if (this.sessionId) {
      this.enqueueSessionOp({ op: 'discardSnapshot', snapshotId: id }, { applyDelta: false, notifyView: false });
    }
  }

  captureDeleteRange(): number { return this.saveSnapshot(); }
  restoreDeleteFragment(id: number): boolean { return this.restoreSnapshot(id); }
  discardDeleteFragment(id: number): void { this.discardSnapshot(id); }
  captureSectionRaw(): number { return this.saveSnapshot(); }
  restoreSectionRaw(id: number): boolean { return this.restoreSnapshot(id); }
  discardSectionRaw(id: number): void { this.discardSnapshot(id); }
  discardBorderPaintUndo(): void {}
  refreshLayout(): void { this._revision += 1; }

  beginDeferredPagination(): DeferredPaginationResult {
    return { ok: true, status: 'complete', revision: this._revision, fragmentsProcessed: 0, pageCount: this.pageCount };
  }
  flushDeferredPagination(): DeferredPaginationResult {
    return { ok: true, status: 'complete', revision: this._revision, fragmentsProcessed: 0, pageCount: this.pageCount };
  }
  cancelDeferredPagination(): boolean { return false; }

  // ── Native Async Exports ─────────────────────────────────────────────────

  async exportHwp(): Promise<Uint8Array> {
    this.onBeforeExport?.();
    await this.flushPendingOps();
    const sid = this.requireSessionId();
    const { bytes } = await this.invokeRaw({ op: 'exportHwp', sessionId: sid });
    if (!bytes) throw new Error('HWP 바이트를 내보내지 못했습니다.');
    return bytes;
  }

  async exportHwpx(): Promise<Uint8Array> {
    this.onBeforeExport?.();
    await this.flushPendingOps();
    const sid = this.requireSessionId();
    const { bytes } = await this.invokeRaw({ op: 'exportHwpx', sessionId: sid });
    if (!bytes) throw new Error('HWPX 바이트를 내보내지 못했습니다.');
    return bytes;
  }

  async exportHwpDistribution(options?: {
    printProtect?: boolean;
    copyProtect?: boolean;
    writePassword?: string;
  }): Promise<Uint8Array> {
    this.onBeforeExport?.();
    await this.flushPendingOps();
    const sid = this.requireSessionId();
    const req: Record<string, unknown> = { op: 'exportHwpDistribution', sessionId: sid };
    if (options?.printProtect === true) req.printProtect = true;
    if (options?.copyProtect === true) req.copyProtect = true;
    if (typeof options?.writePassword === 'string' && options.writePassword.length > 0) {
      req.writePassword = options.writePassword;
    }
    const { bytes } = await this.invokeRaw(req);
    if (!bytes) throw new Error('배포용 문서를 만들지 못했습니다.');
    return bytes;
  }

  exportHml(): Uint8Array {
    throw new Error('HML export is not supported in this build.');
  }

  // ── Native chart / cross-reference / track-change operations ─────────────

  async listChartsAsync(): Promise<ChartRefJson[]> {
    await this.flushPendingOps();
    const sid = this.requireSessionId();
    const { response } = await this.invokeRaw({ op: 'listCharts', sessionId: sid });
    if (response.ok === true && Array.isArray(response.charts)) {
      this.hydrateCharts(response.charts);
      return this.listCharts();
    }
    return [];
  }

  async getChartDataAsync(index: number): Promise<ChartDataResult> {
    await this.flushPendingOps();
    const sid = this.requireSessionId();
    const { response } = await this.invokeRaw({ op: 'getChartDataByIndex', sessionId: sid, index });
    const data = response as ChartDataResult;
    if (data.ok === true) this.chartDataCache.set(index, data);
    return data;
  }

  async setChartDataAsync(index: number, edits: ChartEditsInput, dryRun = false): Promise<SetChartDataResult> {
    await this.flushPendingOps();
    const sid = this.requireSessionId();
    if (dryRun) {
      const { response } = await this.invokeRaw({
        op: 'setChartDataByIndex',
        sessionId: sid,
        index,
        edits: { ...edits, dryRun: true },
      });
      const result = response.result;
      return (isRecord(result) ? result : response) as SetChartDataResult;
    }
    this.enqueueMutationOp('setChartDataByIndex', { index, edits }, true);
    await this.flushPendingOps();
    return { ok: true };
  }

  async insertChartAsync(spec: Record<string, unknown>): Promise<void> {
    this.enqueueMutationOp('insertChart', { spec }, true);
    await this.flushPendingOps();
  }

  async insertCrossReferenceAsync(
    section: number,
    paragraph: number,
    charOffset: number,
    target: string,
    kind: string,
    text: string,
  ): Promise<void> {
    this.enqueueMutationOp('insertCrossReference', { section, para: paragraph, charOffset, target, kind, text }, true);
    await this.flushPendingOps();
  }

  async listTrackChangesAsync(): Promise<Array<Record<string, unknown>>> {
    await this.flushPendingOps();
    const sid = this.requireSessionId();
    const { response } = await this.invokeRaw({ op: 'listTrackChanges', sessionId: sid });
    return Array.isArray(response.changes) ? response.changes as Array<Record<string, unknown>> : [];
  }

  async insertTrackChangeAsync(
    section: number,
    paragraph: number,
    id: number,
    op: 'insert' | 'delete',
    author: string,
    text: string,
  ): Promise<void> {
    this.enqueueMutationOp('insertTrackChange', { section, para: paragraph, id, op, author, text }, true);
    await this.flushPendingOps();
  }

  async resolveTrackChangeAsync(id: number | null, accept: boolean): Promise<void> {
    const payload: Record<string, unknown> = { accept };
    if (id !== null) payload.id = id;
    this.enqueueMutationOp('resolveTrackChange', payload, true);
    await this.flushPendingOps();
  }

  async exportHwpVerify(): Promise<string> {
    const bytes = await this.exportHwp();
    const before = this.pageCount;
    const verdict = await this.verifyBytes(bytes);
    return JSON.stringify({
      bytesLen: bytes.length,
      pageCountBefore: before,
      pageCountAfter: verdict.pageCount,
      recovered: verdict.pageCount > 0,
    });
  }
}

export { WasmBridge as NativeHwpBridge };
