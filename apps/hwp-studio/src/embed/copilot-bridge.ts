// ConsorsOffice extension (copilot-v1): bounded plain-text paragraph range reading and single-snapshot
// batch paragraph replacement/append for the shell Copilot panel, plus the 도구 -> 코파일럿 relay.
// Pure structural interfaces so Node's built-in TypeScript loader can exercise this module directly.
import { isRecord, isUnknownArray, parseWasmJson, utf8ByteLength } from '../core/wasm-boundary.ts';

export const COPILOT_MAX_READ_PARAGRAPHS = 200;
export const COPILOT_MAX_READ_BYTES = 64 * 1024;
export const COPILOT_MAX_OUTLINE_ITEMS = 512;
export const COPILOT_MAX_OUTLINE_BYTES = 32 * 1024;
export const COPILOT_MAX_OUTLINE_SCAN_PARAGRAPHS = 5_000;
export const COPILOT_OUTLINE_TITLE_MAX_CHARS = 120;
export const COPILOT_MAX_SELECTION_BYTES = 16 * 1024;
export const COPILOT_MAX_PARAGRAPH_CHARS = 8_000;
export const COPILOT_MAX_BATCH_STEPS = 64;
export const COPILOT_MAX_STEP_PARAGRAPHS = 128;
export const COPILOT_MAX_BATCH_WRITE_BYTES = 128 * 1024;
export const COPILOT_MAX_BLOCKS = 128;
export const COPILOT_MAX_TABLE_ROWS = 64;
export const COPILOT_MAX_TABLE_COLS = 32;
export const COPILOT_MAX_TABLE_CELLS = 1024;
export const COPILOT_MAX_TABLE_PATCH_ROWS = 256;
export const COPILOT_MAX_TABLE_PATCH_CELLS = 4096;
export const COPILOT_MAX_TABLE_PATCH_BYTES = 256 * 1024;
export const COPILOT_MULTI_PAGE_TABLE_ROW_THRESHOLD = 15;
export const COPILOT_MAX_TABLES_PER_PARAGRAPH = 8;
export const COPILOT_MAX_TABLES_READ = 32;
export const COPILOT_MAX_TEMPLATE_FIELDS = 128;
export const COPILOT_MAX_TEMPLATE_KEY_BYTES = 128;
export const COPILOT_MAX_TEMPLATE_VALUE_BYTES = 8_192;
export const COPILOT_MAX_TEMPLATE_TOTAL_BYTES = 128 * 1024;
export const COPILOT_MAX_REDLINE_SPAN_BYTES = 8_192;
export const COPILOT_MAX_REDLINE_REPLACEMENT_BYTES = 24 * 1024;
export const COPILOT_MAX_COMMENT_BYTES = 8_192;
export const COPILOT_MAX_AUTHOR_BYTES = 256;
export const COPILOT_MAX_HIGHLIGHT_LABEL_BYTES = 64;
const DEFAULT_COPILOT_AUTHOR = 'ConsorsOffice Copilot';
const COPILOT_MAX_CURSOR_LEN = 128;
export const SHELL_COPILOT_TOGGLE_REASON = 'shell_copilot_toggle' as const;
export const SHELL_COPILOT_ACTION_REASON = 'shell_copilot_action' as const;
export type CopilotContextActionId = 'inline_edit' | 'official_outline' | 'rewrite' | 'summarize';

export type TablePageBreakMode = 'None' | 'Cell' | 'Table';

export interface CopilotCursorPosition {
  sectionIndex: number;
  paragraphIndex: number;
  charOffset: number;
  parentParaIndex?: number;
}

export interface CopilotCharFormat {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strikethrough?: boolean;
  fontSize?: number;
  fontName?: string;
  textColor?: string;
  shadeColor?: string;
  underlineType?: 'None' | 'Bottom' | 'Top';
  underlineColor?: string;
  strikeColor?: string;
  superscript?: boolean;
  subscript?: boolean;
  kerning?: boolean;
  emboss?: boolean;
  engrave?: boolean;
  outlineType?: number;
  shadowType?: number;
  shadowColor?: string;
  shadowOffsetX?: number;
  shadowOffsetY?: number;
  emphasisDot?: number;
  underlineShape?: number;
  strikeShape?: number;
}

export interface CopilotParaFormat {
  alignment?: 'left' | 'center' | 'right' | 'justify' | 'distribute' | 'split' | 'division';
  lineSpacing?: number;
  lineSpacingType?: 'Percent' | 'Fixed' | 'SpaceOnly' | 'Minimum';
  indent?: number;
  marginLeft?: number;
  marginRight?: number;
  spacingBefore?: number;
  spacingAfter?: number;
  headType?: 'None' | 'Outline' | 'Number' | 'Bullet';
  paraLevel?: number;
  numberingId?: number;
  widowOrphan?: boolean;
  keepWithNext?: boolean;
  keepLines?: boolean;
  pageBreakBefore?: boolean;
  verticalAlign?: number;
}

export interface CopilotTableReadCell {
  cellIndex: number;
  row: number;
  col: number;
  rowSpan: number;
  colSpan: number;
  text: string;
}

export interface CopilotTableRead {
  controlIndex: number;
  rowCount: number;
  colCount: number;
  cellCount: number;
  cells: CopilotTableReadCell[];
}

export interface CopilotBlockSpec {
  kind: 'paragraph' | 'heading' | 'list' | 'table';
  text?: string;
  level?: number;
  listKind?: 'bullet' | 'ordered' | 'task';
  items?: string[];
  rows?: string[][];
  headerRow?: boolean;
}

export interface CopilotWasmSource {
  readonly pageCount: number;
  readonly documentGeneration: number;
  readonly contentGeneration?: number;
  getSectionCount(): number;
  getParagraphCount(sec: number): number;
  getParagraphLength(sec: number, para: number): number;
  getTextRange(sec: number, para: number, offset: number, count: number): string;
  getControlTextPositions(sec: number, para: number): number[];
  getFieldInfoAt?(pos: CopilotCursorPosition): { inField: boolean };
  getFieldList?(): string | unknown[];
  replaceText(
    sec: number,
    para: number,
    offset: number,
    length: number,
    newText: string,
  ): { ok: boolean; charOffset?: number; newLength?: number };
  insertText(sec: number, para: number, offset: number, text: string): unknown;
  deleteText(sec: number, para: number, offset: number, count: number): unknown;
  splitParagraph(sec: number, para: number, offset: number): unknown;
  mergeParagraph(sec: number, para: number): unknown;
  beginDeferredPagination?(budget?: number): unknown;
  flushDeferredPagination?(): unknown;
  cancelDeferredPagination?(): unknown;
  applyCharFormat?(sec: number, para: number, startOffset: number, endOffset: number, propsJson: string): unknown;
  applyParaFormat?(sec: number, para: number, propsJson: string): unknown;
  applyStyle?(sec: number, para: number, styleId: number): unknown;
  getStyleList?(): string | unknown[];
  getParaPropertiesAt?(sec: number, para: number): string | Record<string, unknown>;
  getOutlineNavigation?(): string | unknown[];
  applyCharFormatInCell?(
    sec: number,
    parentPara: number,
    control: number,
    cell: number,
    cellPara: number,
    startOffset: number,
    endOffset: number,
    propsJson: string,
  ): unknown;
  applyParaFormatInCell?(
    sec: number,
    parentPara: number,
    control: number,
    cell: number,
    cellPara: number,
    propsJson: string,
  ): unknown;
  getTableDimensions?(sec: number, parentPara: number, control: number): string | object;
  getCellInfo?(sec: number, parentPara: number, control: number, cell: number): string | object;
  getCellParagraphCount?(sec: number, parentPara: number, control: number, cell: number): number;
  getCellParagraphLength?(sec: number, parentPara: number, control: number, cell: number, cellPara: number): number;
  getTextInCell?(
    sec: number,
    parentPara: number,
    control: number,
    cell: number,
    cellPara: number,
    offset: number,
    count: number,
  ): string;
  createTableEx?(optionsJson: string): string | object;
  insertTextInCell?(
    sec: number,
    parentPara: number,
    control: number,
    cell: number,
    cellPara: number,
    offset: number,
    text: string,
  ): unknown;
  deleteTextInCell?(
    sec: number,
    parentPara: number,
    control: number,
    cell: number,
    cellPara: number,
    offset: number,
    count: number,
  ): unknown;
  splitParagraphInCell?(
    sec: number,
    parentPara: number,
    control: number,
    cell: number,
    cellPara: number,
    offset: number,
  ): unknown;
  mergeParagraphInCell?(
    sec: number,
    parentPara: number,
    control: number,
    cell: number,
    cellPara: number,
  ): unknown;
  insertTableRow?(sec: number, parentPara: number, control: number, row: number, below: boolean): unknown;
  deleteTableRow?(sec: number, parentPara: number, control: number, row: number): unknown;
  insertTableColumn?(sec: number, parentPara: number, control: number, col: number, right: boolean): unknown;
  deleteTableColumn?(sec: number, parentPara: number, control: number, col: number): unknown;
  mergeTableCells?(
    sec: number,
    parentPara: number,
    control: number,
    startRow: number,
    startCol: number,
    endRow: number,
    endCol: number,
  ): unknown;
  splitTableCell?(sec: number, parentPara: number, control: number, row: number, col: number): unknown;
  setCellProperties?(sec: number, parentPara: number, control: number, cell: number, json: string): unknown;
  getTableProperties?(sec: number, parentPara: number, control: number): string | Record<string, unknown>;
  setTableProperties?(sec: number, parentPara: number, control: number, props: Record<string, unknown> | string): unknown;
  readParagraphRangeAsync?(params: {
    startIndex?: number;
    cursor?: string;
    count?: number;
    maxBytes?: number;
    expectedDocumentGeneration?: number;
  }): Promise<Record<string, unknown>>;
  readTableRowsAsync?(params: {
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
  }): Promise<Record<string, unknown>>;
  patchTableRowsAsync?(params: {
    section?: number;
    para?: number;
    index?: number;
    tableIndex?: number;
    controlIndex?: number;
    rows: TablePatchRowSpec[];
    preserveMultiPageLayout?: boolean;
    treatAsChar?: boolean;
    repeatHeader?: boolean;
    pageBreak?: TablePageBreakMode;
    expectedDocumentGeneration?: number;
  }): Promise<Record<string, unknown>>;
  readDocumentOutlineAsync?(params?: { maxItems?: number; maxBytes?: number }): Promise<Record<string, unknown>>;
  listTrackChangesAsync?(): Promise<Array<Record<string, unknown>>>;
  insertTrackChangeAsync?(
    section: number,
    paragraph: number,
    id: number,
    op: 'insert' | 'delete',
    author: string,
    text: string,
  ): Promise<void>;
  resolveTrackChangeAsync?(id: number | null, accept: boolean): Promise<void>;
  undo?(): boolean;
  insertMemo?(
    target: {
      section: number;
      para: number;
      cellPath: Array<{ controlIndex: number; cellIndex: number; para: number }>;
    },
    start: number,
    end: number,
    author: string,
    text: string,
  ): string;
  getSelectionRects?(
    section: number,
    startPara: number,
    startOffset: number,
    endPara: number,
    endOffset: number,
  ): Array<{ left: number; top: number; width: number; height: number }>;
}

export interface CopilotInputBridge {
  getCursorPosition(): CopilotCursorPosition;
  getSelection(): { start: CopilotCursorPosition; end: CopilotCursorPosition } | null;
  moveCursorTo?(pos: CopilotCursorPosition): boolean;
  executeOperation(desc: {
    kind: 'snapshot';
    operationType: string;
    operation: (wasm: CopilotWasmSource) => CopilotCursorPosition | null;
    meta?: { refresh?: 'full' };
  }): void;
}

export interface ReadParagraphRangeParams {
  startIndex: number;
  count: number;
  aroundCursor?: boolean;
  cursor?: string;
  maxBytes?: number;
  expectedDocumentGeneration?: number;
}

export interface ReadTableRowsParams {
  index?: number;
  section?: number;
  para?: number;
  controlIndex: number;
  startRow: number;
  rowCount: number;
  cursor?: string;
  maxBytes?: number;
  expectedDocumentGeneration?: number;
}

export interface ReadTableRowsCell {
  row: number;
  col: number;
  rowSpan: number;
  colSpan: number;
  isHeader?: boolean;
  text: string;
  formula?: string;
}

export interface ReadTableRowsResult {
  documentGeneration: number;
  rowCount: number;
  colCount: number;
  startRow: number;
  nextRow: number | null;
  nextCursor: string | null;
  hasMore: boolean;
  truncatedByBytes: boolean;
  treatAsChar: boolean;
  repeatHeader: boolean;
  pageBreak: TablePageBreakMode;
  cells: ReadTableRowsCell[];
}

export interface TablePatchRowSpec {
  row: number;
  startCol?: number;
  cells: string[];
}

export interface MultiPageTableLayoutIssue {
  code: 'treat_as_char_clips_multipage' | 'page_break_none_blocks_split' | 'missing_repeat_header';
  severity: 'error' | 'warning';
  message: string;
}

export interface MultiPageTableLayoutLintResult {
  ok: boolean;
  isMultiPageCandidate: boolean;
  issues: MultiPageTableLayoutIssue[];
  recommendedProperties: {
    treatAsChar: boolean;
    pageBreak: TablePageBreakMode;
    repeatHeader: boolean;
  };
}

export interface OutlineSectionEntry {
  section: number;
  startParagraphIndex: number;
  paragraphCount: number;
}

export interface OutlineStyleEntry {
  id: number;
  name: string;
  englishName?: string;
}

export interface OutlineHeadingItem {
  kind: 'heading';
  index: number;
  section: number;
  paragraph: number;
  level: number;
  text: string;
}

export interface OutlineTableItem {
  kind: 'table';
  index: number;
  section: number;
  paragraph: number;
  controlIndex: number;
  rowCount: number;
  colCount: number;
  treatAsChar?: boolean;
  repeatHeader?: boolean;
  pageBreak?: TablePageBreakMode;
  headerSummary?: string;
}

export type DocumentOutlineItem = OutlineHeadingItem | OutlineTableItem;

export interface DocumentOutlineResult {
  documentGeneration: number;
  pageCount: number;
  sectionCount: number;
  totalParagraphs: number;
  sections: OutlineSectionEntry[];
  items: DocumentOutlineItem[];
  styles?: OutlineStyleEntry[];
  truncated: boolean;
}

export interface HwpParagraphEntry {
  index: number;
  section: number;
  paragraph: number;
  text: string;
  hasControls: boolean;
  tables?: CopilotTableRead[];
}

export interface HwpSelectionSnapshot {
  hasSelection: boolean;
  text: string;
  startParagraphIndex: number;
  endParagraphIndex: number;
}

/** The body position where a selection starts, or the caret when there is no selection. */
export interface HwpSelectionStart {
  sectionIndex: number;
  paragraphIndex: number;
  charOffset: number;
}

export interface ReadParagraphRangeResult {
  documentGeneration: number;
  pageCount: number;
  totalParagraphs: number;
  startIndex?: number;
  truncatedByBytes: boolean;
  nextStartIndex: number | null;
  nextCursor?: string | null;
  hasMore: boolean;
  paragraphs: HwpParagraphEntry[];
  selection: HwpSelectionSnapshot;
}

export type CopilotEditStep =
  | { kind: 'replace_paragraphs'; replacements: Array<{ index: number; text: string }> }
  | { kind: 'replace_span'; index: number; search: string; replace: string }
  | { kind: 'replace_range'; startIndex: number; endIndex: number; texts: string[] }
  | { kind: 'insert_after'; index: number; texts: string[] }
  | { kind: 'append'; texts: string[] }
  | { kind: 'format_span'; index: number; search?: string; occurrence?: number; start?: number; end?: number; format: CopilotCharFormat }
  | { kind: 'format_paragraph'; index: number; format: CopilotParaFormat }
  | {
    kind: 'table_create';
    index: number;
    rows: number;
    cols: number;
    cells?: string[][];
    headerRow?: boolean;
    inline?: boolean;
  }
  | {
    kind: 'table_replace_cell';
    index: number;
    controlIndex: number;
    cellIndex?: number;
    row?: number;
    col?: number;
    text?: string;
    paragraphs?: string[];
    paragraphFormat?: CopilotParaFormat;
  }
  | {
    kind: 'table_format_cell';
    index: number;
    controlIndex: number;
    cellIndex?: number;
    row?: number;
    col?: number;
    format?: CopilotCharFormat;
    paragraphFormat?: CopilotParaFormat;
  }
  | {
    kind: 'table_structure';
    index: number;
    controlIndex: number;
    action: 'insert_row' | 'delete_row' | 'insert_column' | 'delete_column' | 'merge_cells' | 'split_cell';
    row?: number;
    col?: number;
    below?: boolean;
    right?: boolean;
    startRow?: number;
    startCol?: number;
    endRow?: number;
    endCol?: number;
  }
  | {
    kind: 'table_patch_rows';
    index: number;
    controlIndex: number;
    rows: TablePatchRowSpec[];
    preserveMultiPageLayout?: boolean;
    treatAsChar?: boolean;
    repeatHeader?: boolean;
    pageBreak?: TablePageBreakMode;
  }
  | { kind: 'replace_blocks'; startIndex: number; endIndex: number; blocks: CopilotBlockSpec[] }
  | { kind: 'append_blocks'; blocks: CopilotBlockSpec[] }
  | {
    kind: 'suggest_redline';
    paragraphIndex: number;
    targetSpan: string;
    replacement: string;
    rationaleComment?: string;
    author?: string;
  }
  | {
    kind: 'add_comment';
    paragraphIndex: number;
    targetSpan: string;
    text: string;
    author?: string;
  }
  | {
    kind: 'fill_template_fields';
    fields: Record<string, string>;
  };

export interface SuggestRedlineParams {
  paragraphIndex: number;
  targetSpan: string;
  replacement: string;
  rationaleComment?: string;
  author?: string;
  expectedDocumentGeneration?: number;
}

export interface SuggestRedlineResult {
  ok: true;
  documentGeneration: number;
  paragraphIndex: number;
  deleteRevisionId: number;
  insertRevisionId: number | null;
  commentId: number | null;
}

export interface AddCommentParams {
  paragraphIndex: number;
  targetSpan: string;
  text: string;
  author?: string;
  expectedDocumentGeneration?: number;
}

export interface AddCommentResult {
  ok: true;
  documentGeneration: number;
  paragraphIndex: number;
  commentId: number;
}

export interface FillTemplateFieldsParams {
  fields: Record<string, string>;
  expectedDocumentGeneration?: number;
}

export interface TemplateFieldFillDiff {
  location: string;
  fieldKey: string;
  matchKind: 'click_here' | 'placeholder';
  before: string;
  after: string;
}

export interface FillTemplateFieldsResult {
  ok: true;
  documentGeneration: number;
  filledCount: number;
  diffs: TemplateFieldFillDiff[];
}

export interface ListTemplateFieldsParams {
  maxFields?: number;
}

export interface TemplateFieldEntry {
  name: string;
  currentValue: string;
  paragraphIndex: number;
  matchKind: 'click_here' | 'placeholder';
}

export interface ListTemplateFieldsResult {
  ok: true;
  documentGeneration: number;
  fields: TemplateFieldEntry[];
  truncated: boolean;
}

export type HighlightKind = 'read' | 'edit' | 'verify';

export interface HighlightTargetParams {
  paragraphIndex: number;
  startOffset?: number;
  endOffset?: number;
  label?: string;
  kind?: HighlightKind;
  autoScroll?: boolean;
}

export interface HighlightTargetResult {
  ok: true;
  visible: boolean;
  paragraphIndex: number;
  section: number;
  paragraph: number;
}

export interface ClearHighlightResult {
  ok: true;
  cleared: boolean;
}

export interface HighlightRect {
  visible: boolean;
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface HighlightOverlayElement {
  style: Record<string, string>;
  textContent: string | null;
  setAttribute(name: string, value: string): void;
  remove(): void;
}

export interface HighlightContainer {
  appendChild(node: HighlightOverlayElement): unknown;
  querySelector(selector: string): HighlightOverlayElement | null;
}

export interface HighlightHost {
  readonly container: HighlightContainer | null;
  createElement(tag: string): HighlightOverlayElement;
  getParagraphRect(
    section: number,
    paragraph: number,
    startOffset?: number,
    endOffset?: number,
  ): HighlightRect;
  scrollToParagraph?(section: number, paragraph: number): void;
}

export interface HighlightController {
  highlightTarget(wasm: CopilotWasmSource, params: HighlightTargetParams): HighlightTargetResult;
  clearHighlight(): ClearHighlightResult;
}

export interface ApplyCopilotEditsParams {
  expectedDocumentGeneration?: number;
  steps: CopilotEditStep[];
}

export interface ApplyCopilotEditsResult {
  ok: true;
  documentGeneration: number;
  pageCountBefore: number;
  pageCountAfter: number;
  totalParagraphsAfter: number;
  focusTarget: {
    kind: 'body_paragraph';
    section: number;
    paragraph: number;
    charOffset: 0;
    length: number;
    globalIndex: number;
  };
}

interface FlatParagraphCoord {
  index: number;
  section: number;
  paragraph: number;
}

interface FlatParagraphTable {
  sectionOffsets: number[];
  total: number;
}

function compareDesc(a: { index: number }, b: { index: number }): number {
  return b.index - a.index;
}

function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

function assertOnlyKeys(obj: Record<string, unknown>, allowed: readonly string[], label: string): void {
  const unknown = Object.keys(obj).filter(k => !allowed.includes(k));
  if (unknown.length > 0) {
    unknown.sort(compareCodeUnits);
    throw new Error(`${label} contains unknown field: ${unknown[0]}`);
  }
}

function asNonNegativeSafeInt(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    throw new Error(`${label} must be a non-negative safe integer`);
  }
  return value as number;
}

function cleanPlainText(raw: string): string {
  // Strip control codes other than \t and \n so control anchors never leak into prompt or replace text.
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code === 0x09 || code === 0x0a || code >= 0x20) {
      out += raw[i];
    } else if (code === 0x0d) {
      if (raw.charCodeAt(i + 1) !== 0x0a) out += '\n';
    }
  }
  return out;
}

function clipUtf8(raw: string, maxBytes: number): { text: string; truncated: boolean; byteLength: number } {
  const byteLength = utf8ByteLength(raw);
  if (byteLength <= maxBytes) return { text: raw, truncated: false, byteLength };
  let acc = 0;
  let end = 0;
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    let len: number;
    let step = 1;
    if (code < 0x80) {
      len = 1;
    } else if (code < 0x800) {
      len = 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < raw.length) {
      const next = raw.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        len = 4;
        step = 2;
      } else {
        len = 3;
      }
    } else {
      len = 3;
    }
    if (acc + len > maxBytes) break;
    acc += len;
    end += step;
    i += step - 1;
  }
  return { text: raw.slice(0, end), truncated: true, byteLength: acc };
}

// ---- Rich text and table helpers for the embedded HWP editor -----------------------------------

const CHAR_FORMAT_KEYS = [
  'bold', 'italic', 'underline', 'strikethrough', 'strike', 'fontSize', 'fontSizePt',
  'fontName', 'fontFamily', 'textColor', 'color', 'shadeColor', 'highlight', 'backgroundColor',
  'underlineType', 'underlineColor', 'strikeColor', 'superscript', 'subscript', 'kerning',
  'emboss', 'engrave', 'outlineType', 'shadowType', 'shadowColor', 'shadowOffsetX',
  'shadowOffsetY', 'emphasisDot', 'underlineShape', 'strikeShape',
] as const;

const PARA_FORMAT_KEYS = [
  'alignment', 'lineSpacing', 'lineSpacingType', 'indent', 'marginLeft', 'marginRight',
  'spacingBefore', 'spacingAfter', 'headType', 'paraLevel', 'numberingId', 'widowOrphan',
  'keepWithNext', 'keepLines', 'pageBreakBefore', 'verticalAlign',
] as const;

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

function asBool(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') throw new Error(`${label} must be a boolean`);
  return value;
}

function asStr(value: unknown, label: string): string {
  if (typeof value !== 'string') throw new Error(`${label} must be a string`);
  return value;
}

function asNumberInRange(value: unknown, min: number, max: number, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new Error(`${label} must be a number in ${min}..=${max}`);
  }
  return Math.round(value);
}

function normalizeHexColor(raw: string, label: string): string {
  const value = raw.trim();
  let match = /^#([0-9a-fA-F]{6})$/.exec(value);
  if (match) return `#${match[1].toUpperCase()}`;
  match = /^#([0-9a-fA-F]{3})$/.exec(value);
  if (match) {
    const [r, g, b] = match[1];
    return `#${r}${r}${g}${g}${b}${b}`.toUpperCase();
  }
  const rgb = /^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/i.exec(value);
  if (rgb) {
    const parts = [rgb[1], rgb[2], rgb[3]].map((n) => Number(n));
    if (parts.every((n) => n >= 0 && n <= 255)) {
      return `#${parts.map((n) => n.toString(16).padStart(2, '0')).join('')}`.toUpperCase();
    }
  }
  throw new Error(`${label} must be a hex color (#RRGGBB)`);
}

function parseDisplayFontSize(raw: string, label: string): number {
  const match = /^(\d+(?:\.\d+)?)\s*(pt|px)?$/i.exec(raw.trim());
  if (!match) throw new Error(`${label} must be a font size`);
  const value = Number(match[1]);
  const pt = match[2]?.toLowerCase() === 'px' ? value * 0.75 : value;
  if (!Number.isFinite(pt) || pt < 1 || pt > 1000) throw new Error(`${label} is out of range`);
  return Math.round(pt * 100);
}

function parseFontName(raw: string, label: string): string {
  const value = raw.trim().replace(/^['"]|['"]$/g, '');
  if (!value || value.length > 64 || /[\u0000-\u001f\u007f;{}<>"']/.test(value)) {
    throw new Error(`${label} must be a valid font name`);
  }
  return value;
}

export function parseCopilotCharFormat(raw: unknown, label = 'format'): CopilotCharFormat {
  const obj = asRecord(raw, label);
  assertOnlyKeys(obj, CHAR_FORMAT_KEYS, label);
  const out: CopilotCharFormat = {};
  const boolKeys = ['bold', 'italic', 'underline', 'strikethrough', 'superscript', 'subscript', 'kerning', 'emboss', 'engrave'] as const;
  for (const key of boolKeys) {
    if (obj[key] !== undefined) out[key] = asBool(obj[key], `${label}.${key}`);
  }
  if (obj.strike !== undefined) out.strikethrough = asBool(obj.strike, `${label}.strike`);
  if (obj.fontSize !== undefined) out.fontSize = asNumberInRange(obj.fontSize, 100, 100000, `${label}.fontSize`);
  if (obj.fontSizePt !== undefined) out.fontSize = Math.round(asNumberInRange(obj.fontSizePt, 1, 1000, `${label}.fontSizePt`) * 100);
  if (obj.fontName !== undefined) out.fontName = parseFontName(asStr(obj.fontName, `${label}.fontName`), `${label}.fontName`);
  if (obj.fontFamily !== undefined) out.fontName = parseFontName(asStr(obj.fontFamily, `${label}.fontFamily`), `${label}.fontFamily`);
  if (obj.textColor !== undefined) out.textColor = normalizeHexColor(asStr(obj.textColor, `${label}.textColor`), `${label}.textColor`);
  if (obj.color !== undefined) out.textColor = normalizeHexColor(asStr(obj.color, `${label}.color`), `${label}.color`);
  if (obj.shadeColor !== undefined) out.shadeColor = normalizeHexColor(asStr(obj.shadeColor, `${label}.shadeColor`), `${label}.shadeColor`);
  if (obj.highlight !== undefined) out.shadeColor = normalizeHexColor(asStr(obj.highlight, `${label}.highlight`), `${label}.highlight`);
  if (obj.backgroundColor !== undefined) out.shadeColor = normalizeHexColor(asStr(obj.backgroundColor, `${label}.backgroundColor`), `${label}.backgroundColor`);
  if (obj.underlineType !== undefined) {
    if (obj.underlineType !== 'None' && obj.underlineType !== 'Bottom' && obj.underlineType !== 'Top') {
      throw new Error(`${label}.underlineType must be None, Bottom or Top`);
    }
    out.underlineType = obj.underlineType;
  }
  if (obj.underlineColor !== undefined) out.underlineColor = normalizeHexColor(asStr(obj.underlineColor, `${label}.underlineColor`), `${label}.underlineColor`);
  if (obj.strikeColor !== undefined) out.strikeColor = normalizeHexColor(asStr(obj.strikeColor, `${label}.strikeColor`), `${label}.strikeColor`);
  if (obj.shadowColor !== undefined) out.shadowColor = normalizeHexColor(asStr(obj.shadowColor, `${label}.shadowColor`), `${label}.shadowColor`);
  for (const key of ['outlineType', 'shadowType', 'emphasisDot', 'underlineShape', 'strikeShape'] as const) {
    if (obj[key] !== undefined) out[key] = asNumberInRange(obj[key], 0, 255, `${label}.${key}`);
  }
  for (const key of ['shadowOffsetX', 'shadowOffsetY'] as const) {
    if (obj[key] !== undefined) out[key] = asNumberInRange(obj[key], -128, 127, `${label}.${key}`);
  }
  return out;
}

export function parseCopilotParaFormat(raw: unknown, label = 'format'): CopilotParaFormat {
  const obj = asRecord(raw, label);
  assertOnlyKeys(obj, PARA_FORMAT_KEYS, label);
  const out: CopilotParaFormat = {};
  if (obj.alignment !== undefined) {
    const allowed = ['left', 'center', 'right', 'justify', 'distribute', 'split', 'division'] as const;
    if (typeof obj.alignment !== 'string' || !(allowed as readonly string[]).includes(obj.alignment)) {
      throw new Error(`${label}.alignment is not supported`);
    }
    out.alignment = obj.alignment as CopilotParaFormat['alignment'];
  }
  if (obj.lineSpacingType !== undefined) {
    const allowed = ['Percent', 'Fixed', 'SpaceOnly', 'Minimum'] as const;
    if (typeof obj.lineSpacingType !== 'string' || !(allowed as readonly string[]).includes(obj.lineSpacingType)) {
      throw new Error(`${label}.lineSpacingType is not supported`);
    }
    out.lineSpacingType = obj.lineSpacingType as CopilotParaFormat['lineSpacingType'];
  }
  if (obj.headType !== undefined) {
    const allowed = ['None', 'Outline', 'Number', 'Bullet'] as const;
    if (typeof obj.headType !== 'string' || !(allowed as readonly string[]).includes(obj.headType)) {
      throw new Error(`${label}.headType is not supported`);
    }
    out.headType = obj.headType as CopilotParaFormat['headType'];
  }
  if (obj.lineSpacing !== undefined) out.lineSpacing = asNumberInRange(obj.lineSpacing, 50, 1000, `${label}.lineSpacing`);
  for (const key of ['indent', 'marginLeft', 'marginRight', 'spacingBefore', 'spacingAfter'] as const) {
    if (obj[key] !== undefined) out[key] = asNumberInRange(obj[key], -100000, 100000, `${label}.${key}`);
  }
  if (obj.paraLevel !== undefined) out.paraLevel = asNumberInRange(obj.paraLevel, 0, 6, `${label}.paraLevel`);
  if (obj.numberingId !== undefined) out.numberingId = asNumberInRange(obj.numberingId, 0, 65535, `${label}.numberingId`);
  if (obj.verticalAlign !== undefined) out.verticalAlign = asNumberInRange(obj.verticalAlign, 0, 2, `${label}.verticalAlign`);
  for (const key of ['widowOrphan', 'keepWithNext', 'keepLines', 'pageBreakBefore'] as const) {
    if (obj[key] !== undefined) out[key] = asBool(obj[key], `${label}.${key}`);
  }
  return out;
}

interface RichRun {
  start: number;
  end: number;
  format: CopilotCharFormat;
}

interface RichLine {
  text: string;
  runs: RichRun[];
}

interface RichSegment {
  text: string;
  format: CopilotCharFormat;
}

function mergeFormat(base: CopilotCharFormat, patch: CopilotCharFormat): CopilotCharFormat {
  return { ...base, ...patch };
}

function parseInlineAttrs(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  for (const match of raw.matchAll(re)) {
    out[match[1].toLowerCase()] = match[2] ?? match[3] ?? '';
  }
  return out;
}

const ALLOWED_RICH_TAGS = new Set([
  'strong', 'b', 'em', 'i', 'u', 's', 'del', 'strike', 'mark', 'span', 'font', 'a',
  'sub', 'sup', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'br',
]);
const ALLOWED_RICH_ATTRS = new Set([
  'style', 'color', 'face', 'data-color', 'data-eo-color', 'data-eo-highlight',
  'data-eo-background', 'data-eo-size', 'data-eo-font', 'href',
]);

function parseInlineTagPatch(tag: string, attrs: Record<string, string>, label = 'text'): CopilotCharFormat {
  const patch: CopilotCharFormat = {};
  if (tag === 'strong' || tag === 'b') patch.bold = true;
  else if (tag === 'em' || tag === 'i') patch.italic = true;
  else if (tag === 'u') patch.underline = true;
  else if (tag === 's' || tag === 'del' || tag === 'strike') patch.strikethrough = true;
  else if (tag === 'sub') patch.subscript = true;
  else if (tag === 'sup') patch.superscript = true;
  else if (tag === 'mark') patch.shadeColor = '#FFFF00';
  if (tag === 'a' && attrs.href !== undefined) {
    if (!/^(?:https?:\/\/|mailto:)/i.test(attrs.href)) {
      throw new Error(`${label} anchor href must use http, https or mailto`);
    }
  }
  if (tag === 'a') {
    patch.underline = true;
    patch.textColor = '#0000FF';
  } else if (/^h[1-6]$/.test(tag)) {
    const sizes: Record<string, number> = { h1: 2400, h2: 2000, h3: 1800, h4: 1600, h5: 1400, h6: 1200 };
    patch.bold = true;
    patch.fontSize = sizes[tag];
  }
  if (tag === 'font') {
    if (attrs.color) patch.textColor = normalizeHexColor(attrs.color, 'font.color');
    if (attrs.face) patch.fontName = parseFontName(attrs.face, 'font.face');
  }
  if (attrs['data-eo-color']) patch.textColor = normalizeHexColor(attrs['data-eo-color'], 'data-eo-color');
  if (attrs['data-eo-highlight'] || attrs['data-eo-background']) {
    patch.shadeColor = normalizeHexColor(attrs['data-eo-highlight'] ?? attrs['data-eo-background'], 'data-eo-highlight');
  }
  if (attrs.color && (tag === 'span' || tag === 'mark')) patch.textColor = normalizeHexColor(attrs.color, 'color');
  if (attrs['data-color'] && tag === 'mark') patch.shadeColor = normalizeHexColor(attrs['data-color'], 'data-color');
  if (attrs['data-eo-size']) patch.fontSize = parseDisplayFontSize(attrs['data-eo-size'], 'data-eo-size');
  if (attrs['data-eo-font']) patch.fontName = parseFontName(attrs['data-eo-font'], 'data-eo-font');
  if (attrs.style !== undefined) {
    if (tag !== 'span' && tag !== 'mark' && tag !== 'font') {
      throw new Error(`${label} style attribute is only allowed on span, mark or font`);
    }
    for (const declaration of attrs.style.split(';')) {
      const colon = declaration.indexOf(':');
      if (colon < 0) {
        if (declaration.trim()) throw new Error(`${label} style declaration is invalid`);
        continue;
      }
      const prop = declaration.slice(0, colon).trim().toLowerCase();
      const value = declaration.slice(colon + 1).trim();
      if (!value) continue;
      if (prop === 'color') patch.textColor = normalizeHexColor(value, 'style.color');
      else if (prop === 'background-color' || prop === 'background') patch.shadeColor = normalizeHexColor(value, 'style.background-color');
      else if (prop === 'font-size') patch.fontSize = parseDisplayFontSize(value, 'style.font-size');
      else if (prop === 'font-family') patch.fontName = parseFontName(value.split(',')[0], 'style.font-family');
      else if (prop === 'font-weight') {
        if (/^bold$/i.test(value) || Number(value) >= 600) patch.bold = true;
        else if (/^normal$/i.test(value) || Number(value) < 600) patch.bold = false;
      } else if (prop === 'font-style') {
        if (/^italic$/i.test(value) || /^oblique$/i.test(value)) patch.italic = true;
        else if (/^normal$/i.test(value)) patch.italic = false;
      } else if (prop === 'text-decoration' || prop === 'text-decoration-line') {
        if (/underline/i.test(value)) patch.underline = true;
        if (/line-through/i.test(value)) patch.strikethrough = true;
        if (/^none$/i.test(value)) { patch.underline = false; patch.strikethrough = false; }
      } else if (prop === 'vertical-align') {
        if (/^super$/i.test(value)) patch.superscript = true;
        else if (/^sub$/i.test(value)) patch.subscript = true;
      } else {
        throw new Error(`${label} style.${prop} is not supported`);
      }
    }
  }
  return patch;
}

function buildRichLines(segments: RichSegment[], label: string): { lines: RichLine[]; codePoints: number } {
  const lines: RichLine[] = [{ text: '', runs: [] }];
  let total = 0;
  let activeRun: RichRun | null = null;
  const finishRun = () => {
    if (!activeRun) return;
    const line = lines[lines.length - 1];
    const last = line.runs[line.runs.length - 1];
    if (last && last.end === activeRun.start && JSON.stringify(last.format) === JSON.stringify(activeRun.format)) {
      last.end = activeRun.end;
    } else {
      line.runs.push(activeRun);
    }
    activeRun = null;
  };
  for (const segment of segments) {
    for (const ch of segment.text) {
      if (ch === '\n') {
        finishRun();
        lines.push({ text: '', runs: [] });
        continue;
      }
      total += 1;
      if (total > COPILOT_MAX_PARAGRAPH_CHARS * 4) {
        throw new Error(`${label} exceeds the paragraph text limit`);
      }
      const line = lines[lines.length - 1];
      const len = codePointLength(line.text);
      line.text += ch;
      const keys = Object.keys(segment.format);
      if (keys.length > 0) {
        const same = activeRun
          && activeRun.end === len
          && JSON.stringify(activeRun.format) === JSON.stringify(segment.format);
        if (same && activeRun) {
          activeRun.end += 1;
        } else {
          finishRun();
          activeRun = { start: len, end: len + 1, format: segment.format };
        }
      } else {
        finishRun();
      }
    }
  }
  finishRun();
  return { lines, codePoints: total };
}

export function parseRichText(raw: string, label = 'text'): { lines: RichLine[] } {
  const cleaned = cleanPlainText(String(raw ?? ''));
  const segments: RichSegment[] = [];
  let cursor = 0;
  let stack: Array<{ tag: string; prev: CopilotCharFormat }> = [];
  let current: CopilotCharFormat = {};
  const push = (text: string) => {
    if (text.length > 0) segments.push({ text, format: current });
  };
  const tagRe = /<\/?([a-zA-Z][a-zA-Z0-9]*)([^<>]*)>/g;
  for (const match of cleaned.matchAll(tagRe)) {
    const at = match.index ?? 0;
    if (at > cursor) push(cleaned.slice(cursor, at));
    cursor = at + match[0].length;
    const closing = match[0].startsWith('</');
    const tag = match[1].toLowerCase();
    if (!ALLOWED_RICH_TAGS.has(tag)) {
      throw new Error(`${label} contains unsupported tag <${tag}>`);
    }
    if (tag === 'br') {
      if (closing) throw new Error(`${label} has an unmatched closing tag </br>`);
      push('\n');
      continue;
    }
    if (closing) {
      const idx = stack.map((entry) => entry.tag).lastIndexOf(tag);
      if (idx < 0) {
        throw new Error(`${label} has an unmatched closing tag </${tag}>`);
      }
      if (idx !== stack.length - 1) {
        throw new Error(`${label} has a mismatched closing tag </${tag}>`);
      }
      current = stack[idx].prev;
      stack = stack.slice(0, idx);
      continue;
    }
    const attrs = parseInlineAttrs(match[2] ?? '');
    for (const key of Object.keys(attrs)) {
      if (!ALLOWED_RICH_ATTRS.has(key)) {
        throw new Error(`${label} contains unsupported attribute '${key}'`);
      }
    }
    const patch = parseInlineTagPatch(tag, attrs, label);
    const prev = current;
    stack.push({ tag, prev });
    current = mergeFormat(current, patch);
  }
  if (stack.length > 0) {
    throw new Error(`${label} has an unclosed tag <${stack[stack.length - 1].tag}>`);
  }
  if (cursor < cleaned.length) push(cleaned.slice(cursor));
  const { lines, codePoints } = buildRichLines(segments, label);
  if (codePoints > COPILOT_MAX_PARAGRAPH_CHARS) {
    throw new Error(`${label} exceeds ${COPILOT_MAX_PARAGRAPH_CHARS} characters`);
  }
  return { lines };
}

function isRichMarkup(raw: string): boolean {
  return /<\/?(?:strong|b|em|i|u|s|del|strike|mark|span|font|a|sub|sup|h[1-6]|br)\b/i.test(String(raw ?? ''));
}

function richLineHasFormat(line: RichLine): boolean {
  return line.runs.some((run) => run.end > run.start && Object.keys(run.format).length > 0);
}

function sliceCodePoints(text: string, start: number, end?: number): string {
  let out = '';
  let idx = 0;
  for (const ch of text) {
    if (idx >= start && (end === undefined || idx < end)) out += ch;
    idx += 1;
    if (end !== undefined && idx >= end) break;
  }
  return out;
}

function codePointIndexOfUtf16(text: string, utf16Index: number): number {
  return codePointLength(text.slice(0, utf16Index));
}

function parseJsonMaybe(value: unknown, label: string): Record<string, unknown> {
  if (typeof value === 'string') {
    try {
      return parseWasmJson(value, isRecord, label);
    } catch {
      throw new Error(`${label} returned invalid JSON`);
    }
  }
  return asRecord(value, label);
}

function paragraphHasInlineControls(wasm: CopilotWasmSource, sec: number, para: number): boolean {
  const positions = controlPositionsOf(wasm, sec, para);
  if (sec === 0 && para === 0 && positions.length >= 2 && positions[0] === 0 && positions[1] === 0) {
    // The first body paragraph carries the section and column definition controls in every document.
    return positions.length > 2;
  }
  return positions.length > 0;
}

function isSingleBlankDocument(wasm: CopilotWasmSource, sec: number, paraCount: number, lastLen: number): boolean {
  return sec === 0
    && paraCount === 1
    && lastLen === 0
    && !paragraphHasInlineControls(wasm, 0, 0);
}

function controlPositionsOf(wasm: CopilotWasmSource, sec: number, para: number): number[] {
  const raw = wasm.getControlTextPositions(sec, para) as unknown;
  if (Array.isArray(raw)) return raw as number[];
  if (typeof raw === 'string') {
    try {
      const parsed = parseWasmJson(raw, isUnknownArray, 'getControlTextPositions');
      return parsed.filter((item): item is number => typeof item === 'number');
    } catch {
      return [];
    }
  }
  return [];
}

function fieldInfoOf(wasm: CopilotWasmSource, pos: CopilotCursorPosition): { inField: boolean } {
  if (typeof wasm.getFieldInfoAt !== 'function') return { inField: false };
  const raw = wasm.getFieldInfoAt(pos) as unknown;
  if (typeof raw === 'string') {
    try {
      const parsed = parseWasmJson(raw, isRecord, 'getFieldInfoAt');
      return { inField: Boolean(parsed.inField) };
    } catch {
      return { inField: false };
    }
  }
  return { inField: Boolean((raw as { inField?: unknown } | null)?.inField) };
}

interface FieldCheckCache {
  index?: Set<string> | null;
}

// One getFieldList call replaces per-character field probing. A paragraph key is `section:paragraph`;
// `*:paragraph` matches an entry whose location omits the section index. `null` falls back to getFieldInfoAt.
function parseFieldParagraphIndex(wasm: CopilotWasmSource): Set<string> | null {
  if (typeof wasm.getFieldList !== 'function') return null;
  let raw: unknown;
  try {
    raw = wasm.getFieldList();
  } catch {
    return null;
  }
  let list: unknown = raw;
  if (typeof raw === 'string') {
    try {
      list = parseWasmJson(raw, isUnknownArray, 'getFieldList');
    } catch {
      return null;
    }
  }
  if (!Array.isArray(list)) return null;
  const paragraphs = new Set<string>();
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') return null;
    const field = entry as Record<string, unknown>;
    if (field.cellField === true) continue;
    const location = field.location;
    let sectionIndex: unknown;
    let paraIndex: unknown;
    if (location && typeof location === 'object' && !Array.isArray(location)) {
      const loc = location as Record<string, unknown>;
      sectionIndex = loc.sectionIndex;
      paraIndex = loc.paraIndex ?? loc.paragraphIndex;
    } else {
      sectionIndex = field.sectionIndex;
      paraIndex = field.paraIndex ?? field.paragraphIndex;
    }
    if (typeof paraIndex !== 'number' || !Number.isSafeInteger(paraIndex) || paraIndex < 0) return null;
    if (sectionIndex !== undefined && (typeof sectionIndex !== 'number' || !Number.isSafeInteger(sectionIndex) || sectionIndex < 0)) {
      return null;
    }
    paragraphs.add(`${sectionIndex === undefined ? '*' : sectionIndex}:${paraIndex}`);
  }
  return paragraphs;
}

function replaceOk(result: unknown): boolean {
  if (typeof result === 'string') {
    try {
      const parsed = parseWasmJson(result, isRecord, 'replaceText');
      return parsed.ok !== false;
    } catch {
      return false;
    }
  }
  if (result && typeof result === 'object') return (result as { ok?: unknown }).ok !== false;
  return false;
}

function asOkResult(value: unknown, label: string): void {
  if (value && typeof value === 'object' && (value as { ok?: unknown }).ok === false) {
    throw new Error(`${label} failed`);
  }
  if (typeof value === 'string' && value.trimStart().startsWith('{')) {
    const parsed = parseWasmJson(value, isRecord, label);
    if (parsed.ok === false) throw new Error(`${label} failed`);
  }
}

// Section counts only: resolving an index stays O(log sections) instead of reading every paragraph length.
function buildFlatParagraphTable(wasm: CopilotWasmSource): FlatParagraphTable {
  const sectionOffsets: number[] = [];
  let total = 0;
  const secCount = wasm.getSectionCount();
  for (let sec = 0; sec < secCount; sec += 1) {
    sectionOffsets.push(total);
    total += wasm.getParagraphCount(sec);
  }
  return { sectionOffsets, total };
}

/** Exact total paragraph count across all sections (no 2047 or 512 cache cap). */
export function countTotalParagraphs(wasm: CopilotWasmSource): number {
  return buildFlatParagraphTable(wasm).total;
}

function coordAt(table: FlatParagraphTable, index: number): FlatParagraphCoord | undefined {
  if (!Number.isSafeInteger(index) || index < 0 || index >= table.total) return undefined;
  let lo = 0;
  let hi = table.sectionOffsets.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (table.sectionOffsets[mid] <= index) lo = mid;
    else hi = mid - 1;
  }
  return { index, section: lo, paragraph: index - table.sectionOffsets[lo] };
}

function requireParagraphCoord(wasm: CopilotWasmSource, index: number): FlatParagraphCoord {
  const coord = coordAt(buildFlatParagraphTable(wasm), index);
  if (!coord) throw new Error(`문단 번호(${index + 1})가 문서 범위를 벗어났습니다.`);
  return coord;
}

function globalIndexOfPos(
  pos: CopilotCursorPosition,
  sectionOffsets: number[],
  totalParagraphs: number,
): number {
  if (totalParagraphs <= 0) return 0;
  const sec = Math.max(0, Math.min(sectionOffsets.length - 1, pos.sectionIndex));
  const localPara = pos.parentParaIndex ?? pos.paragraphIndex;
  const idx = (sectionOffsets[sec] ?? 0) + Math.max(0, localPara);
  return Math.max(0, Math.min(totalParagraphs - 1, idx));
}

function readSelectionSnapshot(
  wasm: CopilotWasmSource,
  input: CopilotInputBridge | null,
  table: FlatParagraphTable,
): HwpSelectionSnapshot {
  if (!input || table.total === 0) {
    return { hasSelection: false, text: '', startParagraphIndex: 0, endParagraphIndex: 0 };
  }
  const cursorIdx = globalIndexOfPos(input.getCursorPosition(), table.sectionOffsets, table.total);
  const sel = input.getSelection();
  if (!sel) {
    return { hasSelection: false, text: '', startParagraphIndex: cursorIdx, endParagraphIndex: cursorIdx };
  }
  // Sub-control selections (inside table cells/footnotes) carry parentParaIndex; treat only body selections as range text.
  if (sel.start.parentParaIndex !== undefined || sel.end.parentParaIndex !== undefined) {
    return { hasSelection: false, text: '', startParagraphIndex: cursorIdx, endParagraphIndex: cursorIdx };
  }
  let a = sel.start;
  let b = sel.end;
  const idxA = globalIndexOfPos(a, table.sectionOffsets, table.total);
  const idxB = globalIndexOfPos(b, table.sectionOffsets, table.total);
  if (idxA > idxB || (idxA === idxB && a.charOffset > b.charOffset)) {
    const tmp = a;
    a = b;
    b = tmp;
  }
  const startIdx = Math.min(idxA, idxB);
  const endIdx = Math.max(idxA, idxB);
  if (startIdx === endIdx && a.charOffset === b.charOffset) {
    return { hasSelection: false, text: '', startParagraphIndex: startIdx, endParagraphIndex: endIdx };
  }
  const pieces: string[] = [];
  let usedBytes = 0;
  for (let i = startIdx; i <= endIdx; i += 1) {
    const c = coordAt(table, i);
    if (!c) break;
    const length = wasm.getParagraphLength(c.section, c.paragraph);
    const from = i === startIdx ? Math.min(length, Math.max(0, a.charOffset)) : 0;
    const to = i === endIdx ? Math.min(length, Math.max(from, b.charOffset)) : length;
    const count = Math.min(COPILOT_MAX_PARAGRAPH_CHARS, Math.max(0, to - from));
    const chunk = count > 0 ? cleanPlainText(wasm.getTextRange(c.section, c.paragraph, from, count)) : '';
    const remain = COPILOT_MAX_SELECTION_BYTES - usedBytes;
    if (remain <= 0) break;
    const clipped = clipUtf8(chunk, remain);
    pieces.push(clipped.text);
    usedBytes += clipped.byteLength + 1;
    if (clipped.truncated) break;
  }
  const text = pieces.join('\n');
  return {
    hasSelection: text.trim().length > 0,
    text,
    startParagraphIndex: startIdx,
    endParagraphIndex: endIdx,
  };
}

function compareCursorPositions(a: CopilotCursorPosition, b: CopilotCursorPosition): number {
  if (a.sectionIndex !== b.sectionIndex) return a.sectionIndex < b.sectionIndex ? -1 : 1;
  const aPara = a.parentParaIndex ?? a.paragraphIndex;
  const bPara = b.parentParaIndex ?? b.paragraphIndex;
  if (aPara !== bPara) return aPara < bPara ? -1 : 1;
  if (a.charOffset !== b.charOffset) return a.charOffset < b.charOffset ? -1 : 1;
  return 0;
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return value === Number.POSITIVE_INFINITY ? max : min;
  const n = Math.trunc(value);
  if (n < min) return min;
  if (n > max) return max;
  return n;
}

function clampPositionToDocument(
  wasm: CopilotWasmSource,
  table: FlatParagraphTable,
  pos: CopilotCursorPosition,
): HwpSelectionStart {
  if (table.total === 0 || table.sectionOffsets.length === 0) {
    return { sectionIndex: 0, paragraphIndex: 0, charOffset: 0 };
  }
  const sectionIndex = clampInt(pos.sectionIndex, 0, table.sectionOffsets.length - 1);
  const paragraphCount = wasm.getParagraphCount(sectionIndex);
  if (paragraphCount <= 0) {
    const idx = Math.min(table.total - 1, table.sectionOffsets[sectionIndex] ?? 0);
    const anchor = coordAt(table, idx);
    if (!anchor) return { sectionIndex: 0, paragraphIndex: 0, charOffset: 0 };
    return { sectionIndex: anchor.section, paragraphIndex: anchor.paragraph, charOffset: 0 };
  }
  const paragraphIndex = clampInt(pos.parentParaIndex ?? pos.paragraphIndex, 0, paragraphCount - 1);
  const length = wasm.getParagraphLength(sectionIndex, paragraphIndex);
  return {
    sectionIndex,
    paragraphIndex,
    charOffset: clampInt(pos.charOffset, 0, length),
  };
}

/**
 * Read only. The shell's Copilot pointer uses the selection start to place its selection box where the
 * selection begins instead of at the caret (the end of a paragraph selection). A missing or collapsed
 * selection answers the caret; a reverse selection answers its earlier end; positions outside the
 * document clamp to the nearest paragraph character. Sub-control selections answer the caret.
 */
export function readSelectionStart(
  wasm: CopilotWasmSource,
  input: CopilotInputBridge | null,
): HwpSelectionStart {
  const table = buildFlatParagraphTable(wasm);
  if (!input) {
    return clampPositionToDocument(wasm, table, { sectionIndex: 0, paragraphIndex: 0, charOffset: 0 });
  }
  const cursor = input.getCursorPosition();
  const sel = input.getSelection();
  if (!sel || sel.start.parentParaIndex !== undefined || sel.end.parentParaIndex !== undefined) {
    return clampPositionToDocument(wasm, table, cursor);
  }
  const earliest = compareCursorPositions(sel.start, sel.end) <= 0 ? sel.start : sel.end;
  return clampPositionToDocument(wasm, table, earliest);
}

function applyCharFormatProps(wasm: CopilotWasmSource, sec: number, para: number, startOffset: number, endOffset: number, format: CopilotCharFormat): void {
  if (Object.keys(format).length === 0 || endOffset <= startOffset) return;
  if (typeof wasm.applyCharFormat !== 'function') {
    throw new Error('HWP 편집기가 글자 서식을 지원하지 않습니다.');
  }
  const res = wasm.applyCharFormat(sec, para, startOffset, endOffset, JSON.stringify(format));
  asOkResult(res, '글자 서식 적용');
}

function applyParaFormatProps(wasm: CopilotWasmSource, sec: number, para: number, format: CopilotParaFormat): void {
  if (Object.keys(format).length === 0) return;
  if (typeof wasm.applyParaFormat !== 'function') {
    throw new Error('HWP 편집기가 문단 서식을 지원하지 않습니다.');
  }
  const res = wasm.applyParaFormat(sec, para, JSON.stringify(format));
  asOkResult(res, '문단 서식 적용');
}

function applyCharFormatInCellProps(
  wasm: CopilotWasmSource,
  sec: number,
  parentPara: number,
  control: number,
  cell: number,
  cellPara: number,
  startOffset: number,
  endOffset: number,
  format: CopilotCharFormat,
): void {
  if (Object.keys(format).length === 0 || endOffset <= startOffset) return;
  if (typeof wasm.applyCharFormatInCell !== 'function') {
    throw new Error('HWP 편집기가 셀 글자 서식을 지원하지 않습니다.');
  }
  const res = wasm.applyCharFormatInCell(sec, parentPara, control, cell, cellPara, startOffset, endOffset, JSON.stringify(format));
  asOkResult(res, '셀 글자 서식 적용');
}

function applyParaFormatInCellProps(
  wasm: CopilotWasmSource,
  sec: number,
  parentPara: number,
  control: number,
  cell: number,
  cellPara: number,
  format: CopilotParaFormat,
): void {
  if (Object.keys(format).length === 0) return;
  if (typeof wasm.applyParaFormatInCell !== 'function') {
    throw new Error('HWP 편집기가 셀 문단 서식을 지원하지 않습니다.');
  }
  const res = wasm.applyParaFormatInCell(sec, parentPara, control, cell, cellPara, JSON.stringify(format));
  asOkResult(res, '셀 문단 서식 적용');
}

const RICH_DECORATION_RESET: CopilotCharFormat = {
  bold: false,
  italic: false,
  underline: false,
  strikethrough: false,
  superscript: false,
  subscript: false,
};

function applyRichRunsToParagraph(
  wasm: CopilotWasmSource,
  sec: number,
  para: number,
  baseOffset: number,
  runs: RichRun[],
  textLength: number,
  markupPresent = false,
): void {
  if (markupPresent && textLength > 0) {
    applyCharFormatProps(wasm, sec, para, baseOffset, baseOffset + textLength, RICH_DECORATION_RESET);
  }
  for (const run of runs) {
    if (run.end <= run.start || Object.keys(run.format).length === 0) continue;
    applyCharFormatProps(wasm, sec, para, baseOffset + run.start, baseOffset + run.end, run.format);
  }
}

function applyRichRunsToCell(
  wasm: CopilotWasmSource,
  sec: number,
  parentPara: number,
  control: number,
  cell: number,
  cellPara: number,
  baseOffset: number,
  runs: RichRun[],
): void {
  for (const run of runs) {
    if (run.end <= run.start || Object.keys(run.format).length === 0) continue;
    applyCharFormatInCellProps(wasm, sec, parentPara, control, cell, cellPara, baseOffset + run.start, baseOffset + run.end, run.format);
  }
}

function readTablesForParagraph(
  wasm: CopilotWasmSource,
  sec: number,
  para: number,
  controlCount: number,
  readBudget: { remaining: number; total: number },
): CopilotTableRead[] | undefined {
  if (typeof wasm.getTableDimensions !== 'function' || typeof wasm.getCellInfo !== 'function') return undefined;
  if (typeof wasm.getCellParagraphCount !== 'function' || typeof wasm.getCellParagraphLength !== 'function' || typeof wasm.getTextInCell !== 'function') return undefined;
  const tables: CopilotTableRead[] = [];
  for (let ci = 0; ci < Math.min(controlCount, COPILOT_MAX_TABLES_PER_PARAGRAPH * 4); ci += 1) {
    if (tables.length >= COPILOT_MAX_TABLES_PER_PARAGRAPH || readBudget.total >= COPILOT_MAX_TABLES_READ) break;
    let dims: Record<string, unknown>;
    try {
      dims = parseJsonMaybe(wasm.getTableDimensions(sec, para, ci), 'getTableDimensions');
    } catch {
      continue;
    }
    const rowCount = Number(dims.rowCount);
    const colCount = Number(dims.colCount);
    const cellCount = Number(dims.cellCount);
    if (!Number.isSafeInteger(rowCount) || !Number.isSafeInteger(colCount) || !Number.isSafeInteger(cellCount)) continue;
    if (rowCount < 0 || colCount < 0 || rowCount > COPILOT_MAX_TABLE_ROWS || colCount > COPILOT_MAX_TABLE_COLS || cellCount < 0) continue;
    const cells: CopilotTableReadCell[] = [];
    const limit = Math.min(cellCount, COPILOT_MAX_TABLE_CELLS);
    for (let cellIndex = 0; cellIndex < limit; cellIndex += 1) {
      if (readBudget.remaining <= 0) break;
      let info: Record<string, unknown>;
      try {
        info = parseJsonMaybe(wasm.getCellInfo(sec, para, ci, cellIndex), 'getCellInfo');
      } catch {
        continue;
      }
      const row = Number(info.row);
      const col = Number(info.col);
      if (!Number.isSafeInteger(row) || !Number.isSafeInteger(col)) continue;
      const rowSpan = Number.isSafeInteger(Number(info.rowSpan)) && Number(info.rowSpan) > 0 ? Number(info.rowSpan) : 1;
      const colSpan = Number.isSafeInteger(Number(info.colSpan)) && Number(info.colSpan) > 0 ? Number(info.colSpan) : 1;
      let paraCount = 1;
      try {
        const n = Number(wasm.getCellParagraphCount(sec, para, ci, cellIndex));
        if (Number.isSafeInteger(n) && n > 0) paraCount = Math.min(n, 256);
      } catch {
        paraCount = 1;
      }
      const pieces: string[] = [];
      for (let cp = 0; cp < paraCount; cp += 1) {
        let len = 0;
        try {
          const n = Number(wasm.getCellParagraphLength(sec, para, ci, cellIndex, cp));
          if (Number.isSafeInteger(n) && n > 0) len = Math.min(n, 4000);
        } catch {
          len = 0;
        }
        if (len <= 0) {
          pieces.push('');
          continue;
        }
        const take = Math.min(len, Math.max(0, Math.min(4000, readBudget.remaining)));
        let raw = '';
        try {
          raw = String(wasm.getTextInCell(sec, para, ci, cellIndex, cp, 0, take) ?? '');
        } catch {
          raw = '';
        }
        const cleaned = cleanPlainText(raw);
        const clipped = clipUtf8(cleaned, Math.min(2000, Math.max(0, readBudget.remaining)));
        readBudget.remaining -= clipped.byteLength + 1;
        pieces.push(clipped.text);
      }
      const text = pieces.join('\n');
      cells.push({ cellIndex, row, col, rowSpan, colSpan, text });
    }
    tables.push({ controlIndex: ci, rowCount, colCount, cellCount, cells });
    readBudget.total += 1;
  }
  return tables.length > 0 ? tables : undefined;
}

function parseStyleHeadingLevels(wasm: CopilotWasmSource): Map<number, number> {
  const levels = new Map<number, number>();
  if (typeof wasm.getStyleList !== 'function') return levels;
  let raw: unknown;
  try {
    raw = wasm.getStyleList();
  } catch {
    return levels;
  }
  let list: unknown = raw;
  if (typeof raw === 'string') {
    try {
      list = parseWasmJson(raw, isUnknownArray, 'getStyleList');
    } catch {
      return levels;
    }
  }
  if (!Array.isArray(list)) return levels;
  for (let i = 0; i < list.length; i += 1) {
    const entry = list[i];
    if (!isRecord(entry)) continue;
    const id = typeof entry.id === 'number' && Number.isSafeInteger(entry.id) ? entry.id : i;
    const name = typeof entry.name === 'string' ? entry.name.trim() : '';
    const engName = typeof entry.engName === 'string' ? entry.engName.trim() : '';
    const match = /^(?:개요|제목|heading)\s*([1-7])$/i.exec(name) ?? /^(?:outline|heading)\s*([1-7])$/i.exec(engName);
    if (match) {
      levels.set(id, Number(match[1]));
    }
  }
  return levels;
}

function parseOutlineNavigationIndex(wasm: CopilotWasmSource): Map<string, { level: number; text?: string }> | null {
  if (typeof wasm.getOutlineNavigation !== 'function') return null;
  let raw: unknown;
  try {
    raw = wasm.getOutlineNavigation();
  } catch {
    return null;
  }
  let list: unknown = raw;
  if (typeof raw === 'string') {
    try {
      list = parseWasmJson(raw, isUnknownArray, 'getOutlineNavigation');
    } catch {
      return null;
    }
  }
  if (!Array.isArray(list)) return null;
  const map = new Map<string, { level: number; text?: string }>();
  for (const entry of list) {
    if (!isRecord(entry)) continue;
    const sec = entry.sectionIndex ?? entry.section;
    const para = entry.paraIndex ?? entry.paragraphIndex ?? entry.paragraph;
    const levelRaw = entry.level ?? entry.outlineLevel;
    if (typeof sec === 'number' && typeof para === 'number' && typeof levelRaw === 'number' && levelRaw >= 1) {
      const text = typeof entry.text === 'string' ? entry.text : undefined;
      map.set(`${sec}:${para}`, { level: Math.min(7, Math.trunc(levelRaw)), text });
    }
  }
  return map;
}

function headingLevelAt(
  wasm: CopilotWasmSource,
  sec: number,
  para: number,
  outlineNav: Map<string, { level: number; text?: string }> | null,
  styleLevels: Map<number, number>,
): number {
  const fromNav = outlineNav?.get(`${sec}:${para}`);
  if (fromNav) return fromNav.level;
  if (typeof wasm.getParaPropertiesAt !== 'function') return 0;
  try {
    const props = parseJsonMaybe(wasm.getParaPropertiesAt(sec, para), 'getParaPropertiesAt');
    if (props.headType === 'Outline') {
      const level = typeof props.paraLevel === 'number' && Number.isFinite(props.paraLevel)
        ? Math.trunc(props.paraLevel) + 1
        : 1;
      return Math.max(1, Math.min(7, level));
    }
    if (typeof props.outlineLevel === 'number' && props.outlineLevel >= 1) {
      return Math.min(7, Math.trunc(props.outlineLevel));
    }
    if (typeof props.styleId === 'number') {
      return styleLevels.get(props.styleId) ?? 0;
    }
  } catch {
    return 0;
  }
  return 0;
}

/**
 * Single-pass lightweight outline scanner across all sections and paragraphs.
 * Collects heading/outline levels, table positions, section start offsets, and total paragraph count,
 * bounded to `COPILOT_MAX_OUTLINE_ITEMS` (512) and `COPILOT_MAX_OUTLINE_BYTES` (32 KiB).
 */
export function readDocumentOutline(wasm: CopilotWasmSource): DocumentOutlineResult {
  const secCount = wasm.getSectionCount();
  const sections: OutlineSectionEntry[] = [];
  const items: DocumentOutlineItem[] = [];
  const outlineNav = parseOutlineNavigationIndex(wasm);
  const styleLevels = parseStyleHeadingLevels(wasm);
  let totalParagraphs = 0;
  let scannedParagraphs = 0;
  let usedBytes = 0;
  let truncated = false;

  const tryPush = (item: DocumentOutlineItem): boolean => {
    if (items.length >= COPILOT_MAX_OUTLINE_ITEMS) {
      truncated = true;
      return false;
    }
    const itemBytes = utf8ByteLength(JSON.stringify(item)) + 1;
    if (usedBytes + itemBytes > COPILOT_MAX_OUTLINE_BYTES) {
      truncated = true;
      return false;
    }
    usedBytes += itemBytes;
    items.push(item);
    return true;
  };

  for (let sec = 0; sec < secCount; sec += 1) {
    const paraCount = wasm.getParagraphCount(sec);
    const startParagraphIndex = totalParagraphs;
    sections.push({ section: sec, startParagraphIndex, paragraphCount: paraCount });
    totalParagraphs += paraCount;
    if (truncated) continue;

    for (let para = 0; para < paraCount; para += 1) {
      if (scannedParagraphs >= COPILOT_MAX_OUTLINE_SCAN_PARAGRAPHS) {
        truncated = true;
        break;
      }
      scannedParagraphs += 1;
      const flatIndex = startParagraphIndex + para;
      const level = headingLevelAt(wasm, sec, para, outlineNav, styleLevels);
      if (level > 0) {
        const navText = outlineNav?.get(`${sec}:${para}`)?.text;
        let title = '';
        if (navText !== undefined) {
          title = cleanPlainText(navText).slice(0, COPILOT_OUTLINE_TITLE_MAX_CHARS);
        } else {
          const len = Math.min(wasm.getParagraphLength(sec, para), COPILOT_OUTLINE_TITLE_MAX_CHARS);
          title = len > 0 ? cleanPlainText(wasm.getTextRange(sec, para, 0, len)) : '';
        }
        if (!tryPush({ kind: 'heading', index: flatIndex, section: sec, paragraph: para, level, text: title })) {
          break;
        }
      }

      if (typeof wasm.getTableDimensions === 'function' && paragraphHasInlineControls(wasm, sec, para)) {
        const controlCount = controlPositionsOf(wasm, sec, para).length;
        const limit = Math.min(controlCount, COPILOT_MAX_TABLES_PER_PARAGRAPH);
        for (let ci = 0; ci < limit; ci += 1) {
          let dims: Record<string, unknown>;
          try {
            dims = parseJsonMaybe(wasm.getTableDimensions(sec, para, ci), 'getTableDimensions');
          } catch {
            continue;
          }
          const rowCount = Number(dims.rowCount);
          const colCount = Number(dims.colCount);
          if (!Number.isSafeInteger(rowCount) || rowCount <= 0 || !Number.isSafeInteger(colCount) || colCount <= 0) {
            continue;
          }
          if (!tryPush({ kind: 'table', index: flatIndex, section: sec, paragraph: para, controlIndex: ci, rowCount, colCount })) {
            break;
          }
        }
        if (truncated) break;
      }
    }
  }

  return {
    documentGeneration: docGen(wasm),
    pageCount: wasm.pageCount,
    sectionCount: secCount,
    totalParagraphs,
    sections,
    items,
    truncated,
  };
}

function normalizePageBreakMode(raw: unknown): TablePageBreakMode {
  if (raw === 'None' || raw === 'none' || raw === 0) return 'None';
  if (raw === 'Table' || raw === 'table' || raw === 'RowBreak' || raw === 2) return 'Table';
  return 'Cell';
}

function parsePageBreakModeStrict(raw: unknown, label: string): TablePageBreakMode {
  if (raw === 'None' || raw === 0) return 'None';
  if (raw === 'Cell' || raw === 1) return 'Cell';
  if (raw === 'Table' || raw === 2) return 'Table';
  throw new Error(`${label} must be 'None', 'Cell', or 'Table'`);
}

function parseCursorToken(raw: unknown, label: string): string {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > COPILOT_MAX_CURSOR_LEN) {
    throw new Error(`${label} must be a non-empty cursor string`);
  }
  return raw;
}

/**
 * Multi-page table layout lint helper: flags `treatAsChar === true`, `pageBreak === 'None'`,
 * or disabled `repeatHeader` on tables spanning > 1 page or >= 15 rows so multi-page tables
 * split cleanly across pages instead of clipping/overflowing.
 */
export function lintMultiPageTableLayout(input: {
  rowCount: number;
  colCount?: number;
  pageSpan?: number;
  treatAsChar?: boolean;
  repeatHeader?: boolean;
  pageBreak?: TablePageBreakMode | number;
  hasHeaderRow?: boolean;
}): MultiPageTableLayoutLintResult {
  const rowCount = Number.isFinite(input.rowCount) ? Math.max(0, Math.trunc(input.rowCount)) : 0;
  const pageSpan = Number.isFinite(input.pageSpan) ? Math.max(1, Math.trunc(input.pageSpan as number)) : 1;
  const isMultiPageCandidate = pageSpan > 1 || rowCount >= COPILOT_MULTI_PAGE_TABLE_ROW_THRESHOLD;
  const treatAsChar = input.treatAsChar === true;
  const pageBreak = normalizePageBreakMode(input.pageBreak ?? 'Cell');
  const repeatHeader = input.repeatHeader !== false;
  const hasHeaderRow = input.hasHeaderRow !== false;
  const issues: MultiPageTableLayoutIssue[] = [];

  if (isMultiPageCandidate) {
    if (treatAsChar) {
      issues.push({
        code: 'treat_as_char_clips_multipage',
        severity: 'error',
        message: '여러 쪽에 걸치는 표는 글자처럼 취급을 꺼야 쪽 경계에서 잘리지 않습니다.',
      });
    }
    if (pageBreak === 'None') {
      issues.push({
        code: 'page_break_none_blocks_split',
        severity: 'error',
        message: '여러 쪽에 걸치는 표는 셀 단위로 나누기를 사용해야 합니다.',
      });
    }
    if (hasHeaderRow && !repeatHeader) {
      issues.push({
        code: 'missing_repeat_header',
        severity: 'warning',
        message: '여러 쪽에 걸치는 표는 제목 줄 자동 반복을 유지하는 것이 좋습니다.',
      });
    }
  }

  return {
    ok: issues.length === 0,
    isMultiPageCandidate,
    issues,
    recommendedProperties: isMultiPageCandidate
      ? { treatAsChar: false, pageBreak: 'Cell', repeatHeader: hasHeaderRow ? true : repeatHeader }
      : { treatAsChar, pageBreak, repeatHeader },
  };
}

export function parseReadParagraphRangeParams(raw: Record<string, unknown>): ReadParagraphRangeParams {
  assertOnlyKeys(
    raw,
    ['startIndex', 'count', 'aroundCursor', 'cursor', 'maxBytes', 'expectedDocumentGeneration'],
    'readParagraphRange params',
  );
  const startIndex = asNonNegativeSafeInt(raw.startIndex ?? 0, 'startIndex');
  const count = asNonNegativeSafeInt(raw.count ?? COPILOT_MAX_READ_PARAGRAPHS, 'count');
  if (count < 1 || count > COPILOT_MAX_READ_PARAGRAPHS) {
    throw new Error(`count must be in 1..=${COPILOT_MAX_READ_PARAGRAPHS}`);
  }
  const aroundCursor = raw.aroundCursor === undefined ? undefined : asBool(raw.aroundCursor, 'aroundCursor');
  const cursor = raw.cursor === undefined ? undefined : parseCursorToken(raw.cursor, 'cursor');
  let maxBytes: number | undefined;
  if (raw.maxBytes !== undefined) {
    maxBytes = asNonNegativeSafeInt(raw.maxBytes, 'maxBytes');
    if (maxBytes < 1 || maxBytes > COPILOT_MAX_READ_BYTES) {
      throw new Error(`maxBytes must be in 1..=${COPILOT_MAX_READ_BYTES}`);
    }
  }
  const expectedDocumentGeneration = raw.expectedDocumentGeneration === undefined
    ? undefined
    : asNonNegativeSafeInt(raw.expectedDocumentGeneration, 'expectedDocumentGeneration');
  return {
    startIndex,
    count,
    ...(aroundCursor !== undefined ? { aroundCursor } : {}),
    ...(cursor !== undefined ? { cursor } : {}),
    ...(maxBytes !== undefined ? { maxBytes } : {}),
    ...(expectedDocumentGeneration !== undefined ? { expectedDocumentGeneration } : {}),
  };
}

export function parseReadTableRowsParams(raw: Record<string, unknown>): ReadTableRowsParams {
  assertOnlyKeys(
    raw,
    ['index', 'section', 'para', 'controlIndex', 'tableIndex', 'startRow', 'rowCount', 'cursor', 'maxBytes', 'expectedDocumentGeneration'],
    'readTableRows params',
  );
  const hasFlat = raw.index !== undefined;
  const hasSecPara = raw.section !== undefined || raw.para !== undefined;
  if (!hasFlat && !hasSecPara) {
    throw new Error('readTableRows requires either index or section/para');
  }
  const index = hasFlat ? asNonNegativeSafeInt(raw.index, 'index') : undefined;
  const section = hasSecPara ? asNonNegativeSafeInt(raw.section, 'section') : undefined;
  const para = hasSecPara ? asNonNegativeSafeInt(raw.para, 'para') : undefined;
  const controlIndex = asNonNegativeSafeInt(raw.controlIndex ?? raw.tableIndex ?? 0, 'controlIndex');
  const startRow = asNonNegativeSafeInt(raw.startRow ?? 0, 'startRow');
  const rowCount = asNonNegativeSafeInt(raw.rowCount ?? COPILOT_MAX_TABLE_PATCH_ROWS, 'rowCount');
  if (rowCount < 1 || rowCount > COPILOT_MAX_TABLE_PATCH_ROWS) {
    throw new Error(`rowCount must be in 1..=${COPILOT_MAX_TABLE_PATCH_ROWS}`);
  }
  const cursor = raw.cursor === undefined ? undefined : parseCursorToken(raw.cursor, 'cursor');
  let maxBytes: number | undefined;
  if (raw.maxBytes !== undefined) {
    maxBytes = asNonNegativeSafeInt(raw.maxBytes, 'maxBytes');
    if (maxBytes < 1 || maxBytes > COPILOT_MAX_TABLE_PATCH_BYTES) {
      throw new Error(`maxBytes must be in 1..=${COPILOT_MAX_TABLE_PATCH_BYTES}`);
    }
  }
  const expectedDocumentGeneration = raw.expectedDocumentGeneration === undefined
    ? undefined
    : asNonNegativeSafeInt(raw.expectedDocumentGeneration, 'expectedDocumentGeneration');
  return {
    ...(index !== undefined ? { index } : {}),
    ...(section !== undefined ? { section } : {}),
    ...(para !== undefined ? { para } : {}),
    controlIndex,
    startRow,
    rowCount,
    ...(cursor !== undefined ? { cursor } : {}),
    ...(maxBytes !== undefined ? { maxBytes } : {}),
    ...(expectedDocumentGeneration !== undefined ? { expectedDocumentGeneration } : {}),
  };
}

/**
 * Async cursor-paginated direct paragraph read that bypasses the 512-paragraph editor cache
 * when backed by native `wasm.readParagraphRangeAsync`, falling back to synchronous `readParagraphRange`.
 */
export async function readParagraphRangeAsync(
  wasm: CopilotWasmSource,
  input: CopilotInputBridge | null,
  params: ReadParagraphRangeParams,
): Promise<ReadParagraphRangeResult> {
  if (
    params.expectedDocumentGeneration !== undefined
    && wasm.documentGeneration !== params.expectedDocumentGeneration
  ) {
    throw new Error('documentGeneration mismatch');
  }
  if (typeof wasm.readParagraphRangeAsync === 'function') {
    const table = buildFlatParagraphTable(wasm);
    let startIndex = params.startIndex;
    if (params.aroundCursor === true && params.cursor === undefined && table.total > 0) {
      const cursorIdx = input
        ? globalIndexOfPos(input.getCursorPosition(), table.sectionOffsets, table.total)
        : 0;
      const half = Math.floor(params.count / 2);
      const maxStart = Math.max(0, table.total - params.count);
      startIndex = Math.max(0, Math.min(cursorIdx - half, maxStart));
    }
    const raw = await wasm.readParagraphRangeAsync({
      startIndex,
      count: params.count,
      ...(params.cursor !== undefined ? { cursor: params.cursor } : {}),
      ...(params.maxBytes !== undefined ? { maxBytes: params.maxBytes } : {}),
      ...(params.expectedDocumentGeneration !== undefined ? { expectedDocumentGeneration: params.expectedDocumentGeneration } : {}),
    });
    const tableReadBudget = { remaining: 8 * 1024, total: 0 };
    const paragraphs: HwpParagraphEntry[] = Array.isArray(raw.paragraphs)
      ? raw.paragraphs
        .filter((item): item is Record<string, unknown> => isRecord(item))
        .map((item) => {
          const section = typeof item.section === 'number' ? item.section : 0;
          const paragraph = typeof item.paragraph === 'number' ? item.paragraph : 0;
          const hasControls = Boolean(item.hasControls);
          const controlCount = hasControls && typeof wasm.getControlTextPositions === 'function'
            ? controlPositionsOf(wasm, section, paragraph).length
            : 0;
          const tables = controlCount > 0
            ? readTablesForParagraph(wasm, section, paragraph, controlCount, tableReadBudget)
            : undefined;
          return {
            index: typeof item.index === 'number' ? item.index : 0,
            section,
            paragraph,
            text: typeof item.text === 'string' ? item.text : '',
            hasControls,
            ...(tables ? { tables } : {}),
          };
        })
      : [];
    const totalParagraphs = typeof raw.totalParagraphs === 'number' ? raw.totalParagraphs : table.total;
    const hasMore = Boolean(raw.hasMore);
    const nextStartIndex = typeof raw.nextStartIndex === 'number' ? raw.nextStartIndex : null;
    const nextCursor = typeof raw.nextCursor === 'string' ? raw.nextCursor : null;
    return {
      documentGeneration: typeof raw.documentGeneration === 'number' ? raw.documentGeneration : wasm.documentGeneration,
      pageCount: typeof raw.pageCount === 'number' ? raw.pageCount : wasm.pageCount,
      totalParagraphs,
      startIndex: typeof raw.startIndex === 'number' ? raw.startIndex : startIndex,
      truncatedByBytes: Boolean(raw.truncatedByBytes),
      nextStartIndex,
      nextCursor,
      hasMore,
      paragraphs,
      selection: readSelectionSnapshot(wasm, input, table),
    };
  }
  return readParagraphRange(wasm, input, params);
}

/**
 * Async bounded table row-slice reader bypassing the 256-cell cache and 64x32 sync cap
 * when backed by native `wasm.readTableRowsAsync`.
 */
export async function readTableRowsAsync(
  wasm: CopilotWasmSource,
  params: ReadTableRowsParams,
): Promise<ReadTableRowsResult> {
  if (
    params.expectedDocumentGeneration !== undefined
    && wasm.documentGeneration !== params.expectedDocumentGeneration
  ) {
    throw new Error('documentGeneration mismatch');
  }
  if (typeof wasm.readTableRowsAsync === 'function') {
    const raw = await wasm.readTableRowsAsync({
      ...(params.index !== undefined ? { index: params.index } : {}),
      ...(params.section !== undefined ? { section: params.section } : {}),
      ...(params.para !== undefined ? { para: params.para } : {}),
      controlIndex: params.controlIndex,
      tableIndex: params.controlIndex,
      startRow: params.startRow,
      rowCount: params.rowCount,
      ...(params.cursor !== undefined ? { cursor: params.cursor } : {}),
      ...(params.maxBytes !== undefined ? { maxBytes: params.maxBytes } : {}),
      ...(params.expectedDocumentGeneration !== undefined ? { expectedDocumentGeneration: params.expectedDocumentGeneration } : {}),
    });
    const cells: ReadTableRowsCell[] = Array.isArray(raw.cells)
      ? raw.cells
        .filter((c): c is Record<string, unknown> => isRecord(c))
        .map((c) => ({
          row: typeof c.row === 'number' ? c.row : 0,
          col: typeof c.col === 'number' ? c.col : 0,
          rowSpan: typeof c.rowSpan === 'number' && c.rowSpan > 0 ? c.rowSpan : 1,
          colSpan: typeof c.colSpan === 'number' && c.colSpan > 0 ? c.colSpan : 1,
          ...(typeof c.isHeader === 'boolean' ? { isHeader: c.isHeader } : {}),
          text: typeof c.text === 'string' ? c.text : '',
          ...(typeof c.formula === 'string' ? { formula: c.formula } : {}),
        }))
      : [];
    return {
      documentGeneration: typeof raw.documentGeneration === 'number' ? raw.documentGeneration : wasm.documentGeneration,
      rowCount: typeof raw.rowCount === 'number' ? raw.rowCount : 0,
      colCount: typeof raw.colCount === 'number' ? raw.colCount : 0,
      startRow: typeof raw.startRow === 'number' ? raw.startRow : params.startRow,
      nextRow: typeof raw.nextRow === 'number' ? raw.nextRow : null,
      nextCursor: typeof raw.nextCursor === 'string' ? raw.nextCursor : null,
      hasMore: Boolean(raw.hasMore),
      truncatedByBytes: Boolean(raw.truncatedByBytes),
      treatAsChar: raw.treatAsChar === true,
      repeatHeader: raw.repeatHeader !== false,
      pageBreak: normalizePageBreakMode(raw.pageBreak),
      cells,
    };
  }

  // Fallback for synchronous/mock CopilotWasmSource.
  requireTableCellRead(wasm, '표 행 조회');
  let sec = params.section ?? 0;
  let para = params.para ?? 0;
  if (params.index !== undefined) {
    const coord = requireParagraphCoord(wasm, params.index);
    sec = coord.section;
    para = coord.paragraph;
  }
  const dims = parseJsonMaybe(wasm.getTableDimensions!(sec, para, params.controlIndex), 'getTableDimensions');
  const rowCount = Number(dims.rowCount ?? 0);
  const colCount = Number(dims.colCount ?? 0);
  const cellCount = Number(dims.cellCount ?? rowCount * colCount);
  const endRow = Math.min(rowCount, params.startRow + params.rowCount);
  const maxBytes = params.maxBytes ?? COPILOT_MAX_TABLE_PATCH_BYTES;
  let usedBytes = 0;
  let truncatedByBytes = false;
  const cells: ReadTableRowsCell[] = [];
  for (let cellIdx = 0; cellIdx < Math.min(cellCount, COPILOT_MAX_TABLE_PATCH_CELLS); cellIdx += 1) {
    let info: Record<string, unknown>;
    try {
      info = parseJsonMaybe(wasm.getCellInfo!(sec, para, params.controlIndex, cellIdx), 'getCellInfo');
    } catch {
      continue;
    }
    const row = Number(info.row);
    const col = Number(info.col);
    if (!Number.isSafeInteger(row) || row < params.startRow || row >= endRow) continue;
    const rowSpan = Number.isSafeInteger(Number(info.rowSpan)) && Number(info.rowSpan) > 0 ? Number(info.rowSpan) : 1;
    const colSpan = Number.isSafeInteger(Number(info.colSpan)) && Number(info.colSpan) > 0 ? Number(info.colSpan) : 1;
    const pCount = Math.max(1, Math.min(Number(wasm.getCellParagraphCount!(sec, para, params.controlIndex, cellIdx)) || 1, 64));
    const parts: string[] = [];
    for (let cp = 0; cp < pCount; cp += 1) {
      const len = Math.min(Number(wasm.getCellParagraphLength!(sec, para, params.controlIndex, cellIdx, cp)) || 0, COPILOT_MAX_PARAGRAPH_CHARS);
      parts.push(len > 0 ? cleanPlainText(wasm.getTextInCell!(sec, para, params.controlIndex, cellIdx, cp, 0, len)) : '');
    }
    const text = parts.join('\n');
    const textBytes = utf8ByteLength(text);
    if (usedBytes + textBytes > maxBytes) {
      truncatedByBytes = true;
      break;
    }
    usedBytes += textBytes;
    cells.push({ row, col, rowSpan, colSpan, text });
  }
  const hasMore = endRow < rowCount || truncatedByBytes;
  const props = typeof wasm.getTableProperties === 'function'
    ? parseJsonMaybe(wasm.getTableProperties(sec, para, params.controlIndex), 'getTableProperties')
    : {};
  return {
    documentGeneration: wasm.documentGeneration,
    rowCount,
    colCount,
    startRow: params.startRow,
    nextRow: hasMore ? endRow : null,
    nextCursor: hasMore ? `v1:${wasm.documentGeneration}:${endRow}` : null,
    hasMore,
    truncatedByBytes,
    treatAsChar: props.treatAsChar === true,
    repeatHeader: props.repeatHeader !== false,
    pageBreak: normalizePageBreakMode(props.pageBreak),
    cells,
  };
}

/**
 * Async document outline reader backed by native `wasm.readDocumentOutlineAsync` when available
 * (returning full AST headings + table layout/header summaries + styles under 32 KiB without
 * hitting the 512-paragraph editor cache cap), falling back to sync `readDocumentOutline`.
 */
export async function readDocumentOutlineAsync(wasm: CopilotWasmSource): Promise<DocumentOutlineResult> {
  if (typeof wasm.readDocumentOutlineAsync === 'function') {
    const raw = await wasm.readDocumentOutlineAsync({
      maxItems: COPILOT_MAX_OUTLINE_ITEMS,
      maxBytes: COPILOT_MAX_OUTLINE_BYTES,
    });
    const sections: OutlineSectionEntry[] = Array.isArray(raw.sections)
      ? raw.sections
        .filter((s): s is Record<string, unknown> => isRecord(s))
        .map((s) => ({
          section: typeof s.section === 'number' ? s.section : 0,
          startParagraphIndex: typeof s.startParagraphIndex === 'number' ? s.startParagraphIndex : 0,
          paragraphCount: typeof s.paragraphCount === 'number' ? s.paragraphCount : 0,
        }))
      : [];
    const items: DocumentOutlineItem[] = Array.isArray(raw.items)
      ? raw.items
        .filter((it): it is Record<string, unknown> => isRecord(it))
        .map((it): DocumentOutlineItem | null => {
          if (it.kind === 'heading') {
            return {
              kind: 'heading',
              index: typeof it.index === 'number' ? it.index : 0,
              section: typeof it.section === 'number' ? it.section : 0,
              paragraph: typeof it.paragraph === 'number' ? it.paragraph : 0,
              level: typeof it.level === 'number' ? it.level : 1,
              text: typeof it.text === 'string' ? it.text : '',
            };
          }
          if (it.kind === 'table') {
            return {
              kind: 'table',
              index: typeof it.index === 'number' ? it.index : 0,
              section: typeof it.section === 'number' ? it.section : 0,
              paragraph: typeof it.paragraph === 'number' ? it.paragraph : 0,
              controlIndex: typeof it.controlIndex === 'number' ? it.controlIndex : 0,
              rowCount: typeof it.rowCount === 'number' ? it.rowCount : 0,
              colCount: typeof it.colCount === 'number' ? it.colCount : 0,
              ...(typeof it.treatAsChar === 'boolean' ? { treatAsChar: it.treatAsChar } : {}),
              ...(typeof it.repeatHeader === 'boolean' ? { repeatHeader: it.repeatHeader } : {}),
              ...(it.pageBreak !== undefined ? { pageBreak: normalizePageBreakMode(it.pageBreak) } : {}),
              ...(typeof it.headerSummary === 'string' && it.headerSummary.length > 0 ? { headerSummary: it.headerSummary } : {}),
            };
          }
          return null;
        })
        .filter((it): it is DocumentOutlineItem => it !== null)
      : [];
    const styles: OutlineStyleEntry[] = Array.isArray(raw.styles)
      ? raw.styles
        .filter((st): st is Record<string, unknown> => isRecord(st) && typeof st.name === 'string')
        .map((st, idx) => ({
          id: typeof st.id === 'number' ? st.id : idx,
          name: st.name as string,
          ...(typeof st.englishName === 'string' && st.englishName.length > 0 ? { englishName: st.englishName } : {}),
        }))
      : [];
    return {
      documentGeneration: typeof raw.documentGeneration === 'number' ? raw.documentGeneration : wasm.documentGeneration,
      pageCount: typeof raw.pageCount === 'number' ? raw.pageCount : wasm.pageCount,
      sectionCount: typeof raw.sectionCount === 'number' ? raw.sectionCount : sections.length,
      totalParagraphs: typeof raw.totalParagraphs === 'number' ? raw.totalParagraphs : 0,
      sections,
      items,
      ...(styles.length > 0 ? { styles } : {}),
      truncated: Boolean(raw.truncated),
    };
  }
  return readDocumentOutline(wasm);
}

function docGen(wasm: CopilotWasmSource): number {
  return wasm.contentGeneration ?? wasm.documentGeneration;
}

export function readParagraphRange(
  wasm: CopilotWasmSource,
  input: CopilotInputBridge | null,
  params: ReadParagraphRangeParams,
): ReadParagraphRangeResult {
  const table = buildFlatParagraphTable(wasm);
  const totalParagraphs = table.total;
  let effectiveStartIndex = params.startIndex;
  if (params.aroundCursor === true && totalParagraphs > 0) {
    const cursorIdx = input
      ? globalIndexOfPos(input.getCursorPosition(), table.sectionOffsets, totalParagraphs)
      : 0;
    const half = Math.floor(params.count / 2);
    const maxStart = Math.max(0, totalParagraphs - params.count);
    effectiveStartIndex = Math.max(0, Math.min(cursorIdx - half, maxStart));
  }
  const endExclusive = Math.min(totalParagraphs, effectiveStartIndex + params.count);
  const maxBytes = params.maxBytes !== undefined
    ? Math.min(params.maxBytes, COPILOT_MAX_READ_BYTES)
    : COPILOT_MAX_READ_BYTES;
  const paragraphs: HwpParagraphEntry[] = [];
  let usedBytes = 0;
  let truncatedByBytes = false;
  const tableReadBudget = { remaining: 8 * 1024, total: 0 };

  for (let idx = effectiveStartIndex; idx < endExclusive; idx += 1) {
    const c = coordAt(table, idx);
    if (!c) break;
    const cLength = wasm.getParagraphLength(c.section, c.paragraph);
    const readLen = Math.min(cLength, COPILOT_MAX_PARAGRAPH_CHARS);
    const rawText = readLen > 0 ? wasm.getTextRange(c.section, c.paragraph, 0, readLen) : '';
    const cleaned = cleanPlainText(rawText);
    const controlPositions = controlPositionsOf(wasm, c.section, c.paragraph);
    const controlCount = controlPositions.length;
    const hasControls = paragraphHasInlineControls(wasm, c.section, c.paragraph);
    const remain = maxBytes - usedBytes;
    if (remain <= 0) {
      truncatedByBytes = true;
      break;
    }
    const clipped = clipUtf8(cleaned, remain);
    usedBytes += clipped.byteLength;
    const tables = hasControls
      ? readTablesForParagraph(wasm, c.section, c.paragraph, controlCount, tableReadBudget)
      : undefined;
    paragraphs.push({
      index: idx,
      section: c.section,
      paragraph: c.paragraph,
      text: clipped.text,
      hasControls,
      ...(tables ? { tables } : {}),
    });
    if (clipped.truncated) {
      truncatedByBytes = true;
      break;
    }
  }

  const nextIdx = paragraphs.length > 0 ? paragraphs[paragraphs.length - 1].index + 1 : effectiveStartIndex;
  const hasMore = nextIdx < totalParagraphs;
  const nextStartIndex = hasMore ? nextIdx : null;

  return {
    documentGeneration: docGen(wasm),
    pageCount: wasm.pageCount,
    totalParagraphs,
    startIndex: effectiveStartIndex,
    truncatedByBytes,
    nextStartIndex,
    hasMore,
    paragraphs,
    selection: readSelectionSnapshot(wasm, input, table),
  };
}

function parseTextsList(raw: unknown, label: string): string[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > COPILOT_MAX_STEP_PARAGRAPHS) {
    throw new Error(`${label} must be a non-empty array of at most ${COPILOT_MAX_STEP_PARAGRAPHS} strings`);
  }
  return raw.map((item, idx) => {
    if (typeof item !== 'string') throw new Error(`${label}[${idx}] must be a string`);
    const cleaned = cleanPlainText(item);
    if (cleaned.length > COPILOT_MAX_PARAGRAPH_CHARS) {
      throw new Error(`${label}[${idx}] exceeds ${COPILOT_MAX_PARAGRAPH_CHARS} characters`);
    }
    parseRichText(cleaned, `${label}[${idx}]`);
    return cleaned;
  });
}

function parseTableCellRows(raw: unknown, rows: number, cols: number, label: string): string[][] {
  if (!Array.isArray(raw) || raw.length !== rows) {
    throw new Error(`${label} must have ${rows} rows`);
  }
  return raw.map((row, rIdx) => {
    if (!Array.isArray(row) || row.length !== cols) {
      throw new Error(`${label}[${rIdx}] must have ${cols} cells`);
    }
    return row.map((cell, cIdx) => {
      if (typeof cell !== 'string') throw new Error(`${label}[${rIdx}][${cIdx}] must be a string`);
      const cleaned = cleanPlainText(cell);
      parseRichText(cleaned, `${label}[${rIdx}][${cIdx}]`);
      return cleaned;
    });
  });
}

function parseBlockSpecs(raw: unknown, label: string): CopilotBlockSpec[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > COPILOT_MAX_BLOCKS) {
    throw new Error(`${label} must be an array of 1..=${COPILOT_MAX_BLOCKS} blocks`);
  }
  return raw.map((entry, idx) => {
    const block = asRecord(entry, `${label}[${idx}]`);
    const normalizedKind = typeof block.kind === 'string' ? block.kind : '';
    if (normalizedKind === 'table') {
      assertOnlyKeys(block, ['kind', 'rows', 'headerRow'], `${label}[${idx}]`);
      if (!Array.isArray(block.rows) || block.rows.length === 0 || block.rows.length > COPILOT_MAX_TABLE_ROWS) {
        throw new Error(`${label}[${idx}].rows has an invalid row count`);
      }
      const cols = Array.isArray(block.rows[0]) ? block.rows[0].length : 0;
      if (cols === 0 || cols > COPILOT_MAX_TABLE_COLS) {
        throw new Error(`${label}[${idx}].rows has an invalid column count`);
      }
      const rows = parseTableCellRows(block.rows, block.rows.length, cols, `${label}[${idx}].rows`);
      const headerRow = block.headerRow === undefined ? true : asBool(block.headerRow, `${label}[${idx}].headerRow`);
      return { kind: 'table', rows, headerRow };
    }
    if (normalizedKind === 'list') {
      assertOnlyKeys(block, ['kind', 'listKind', 'items'], `${label}[${idx}]`);
      if (block.listKind !== 'bullet' && block.listKind !== 'ordered' && block.listKind !== 'task') {
        throw new Error(`${label}[${idx}].listKind must be bullet, ordered or task`);
      }
      if (!Array.isArray(block.items) || block.items.length === 0 || block.items.length > COPILOT_MAX_STEP_PARAGRAPHS) {
        throw new Error(`${label}[${idx}].items must be an array of 1..=${COPILOT_MAX_STEP_PARAGRAPHS} strings`);
      }
      const items = block.items.map((item, iIdx) => {
        if (typeof item !== 'string') throw new Error(`${label}[${idx}].items[${iIdx}] must be a string`);
        const cleaned = cleanPlainText(item);
        parseRichText(cleaned, `${label}[${idx}].items[${iIdx}]`);
        return cleaned;
      });
      return { kind: 'list', listKind: block.listKind, items };
    }
    if (normalizedKind === 'heading') {
      assertOnlyKeys(block, ['kind', 'level', 'text'], `${label}[${idx}]`);
      const level = asNumberInRange(block.level, 1, 6, `${label}[${idx}].level`);
      if (typeof block.text !== 'string') throw new Error(`${label}[${idx}].text must be a string`);
      const cleaned = cleanPlainText(block.text);
      parseRichText(cleaned, `${label}[${idx}].text`);
      return { kind: 'heading', level, text: cleaned };
    }
    if (normalizedKind === 'paragraph') {
      assertOnlyKeys(block, ['kind', 'text'], `${label}[${idx}]`);
      if (typeof block.text !== 'string') throw new Error(`${label}[${idx}].text must be a string`);
      const cleaned = cleanPlainText(block.text);
      parseRichText(cleaned, `${label}[${idx}].text`);
      return { kind: 'paragraph', text: cleaned };
    }
    if (normalizedKind !== '') {
      throw new Error(`${label}[${idx}].kind is not supported`);
    }
    if (block.table !== undefined) {
      assertOnlyKeys(block, ['table'], `${label}[${idx}]`);
      const table = asRecord(block.table, `${label}[${idx}].table`);
      assertOnlyKeys(table, ['kind', 'rows', 'headerRow'], `${label}[${idx}].table`);
      if (!Array.isArray(table.rows) || table.rows.length === 0 || table.rows.length > COPILOT_MAX_TABLE_ROWS) {
        throw new Error(`${label}[${idx}].table.rows has an invalid row count`);
      }
      const cols = Array.isArray(table.rows[0]) ? table.rows[0].length : 0;
      if (cols === 0 || cols > COPILOT_MAX_TABLE_COLS) {
        throw new Error(`${label}[${idx}].table.rows has an invalid column count`);
      }
      const rows = parseTableCellRows(table.rows, table.rows.length, cols, `${label}[${idx}].table.rows`);
      const headerRow = table.headerRow === undefined ? true : asBool(table.headerRow, `${label}[${idx}].table.headerRow`);
      return { kind: 'table', rows, headerRow };
    }
    if (block.list !== undefined) {
      assertOnlyKeys(block, ['list', 'items'], `${label}[${idx}]`);
      if (block.list !== 'bullet' && block.list !== 'ordered' && block.list !== 'task') {
        throw new Error(`${label}[${idx}].list must be bullet, ordered or task`);
      }
      if (!Array.isArray(block.items) || block.items.length === 0 || block.items.length > COPILOT_MAX_STEP_PARAGRAPHS) {
        throw new Error(`${label}[${idx}].items must be an array of 1..=${COPILOT_MAX_STEP_PARAGRAPHS} strings`);
      }
      const items = block.items.map((item, iIdx) => {
        if (typeof item !== 'string') throw new Error(`${label}[${idx}].items[${iIdx}] must be a string`);
        const cleaned = cleanPlainText(item);
        parseRichText(cleaned, `${label}[${idx}].items[${iIdx}]`);
        return cleaned;
      });
      return { kind: 'list', listKind: block.list, items };
    }
    if (block.heading !== undefined) {
      assertOnlyKeys(block, ['heading', 'text'], `${label}[${idx}]`);
      const level = asNumberInRange(block.heading, 1, 6, `${label}[${idx}].heading`);
      if (typeof block.text !== 'string') throw new Error(`${label}[${idx}].text must be a string`);
      const cleaned = cleanPlainText(block.text);
      parseRichText(cleaned, `${label}[${idx}].text`);
      return { kind: 'heading', level, text: cleaned };
    }
    assertOnlyKeys(block, ['text'], `${label}[${idx}]`);
    if (typeof block.text !== 'string') throw new Error(`${label}[${idx}].text must be a string`);
    const cleaned = cleanPlainText(block.text);
    parseRichText(cleaned, `${label}[${idx}].text`);
    return { kind: 'paragraph', text: cleaned };
  });
}

function parseTableCellTarget(obj: Record<string, unknown>, label: string): { row?: number; col?: number; cellIndex?: number } {
  if (obj.cellIndex !== undefined) {
    return { cellIndex: asNonNegativeSafeInt(obj.cellIndex, `${label}.cellIndex`) };
  }
  const row = asNonNegativeSafeInt(obj.row, `${label}.row`);
  const col = asNonNegativeSafeInt(obj.col, `${label}.col`);
  return { row, col };
}

export function parseApplyCopilotEditsParams(raw: Record<string, unknown>): ApplyCopilotEditsParams {
  assertOnlyKeys(raw, ['expectedDocumentGeneration', 'steps'], 'applyCopilotEdits params');
  let expectedDocumentGeneration: number | undefined;
  if (raw.expectedDocumentGeneration !== undefined) {
    expectedDocumentGeneration = asNonNegativeSafeInt(raw.expectedDocumentGeneration, 'expectedDocumentGeneration');
  }
  if (!Array.isArray(raw.steps) || raw.steps.length === 0 || raw.steps.length > COPILOT_MAX_BATCH_STEPS) {
    throw new Error(`steps must be an array of 1..=${COPILOT_MAX_BATCH_STEPS} steps`);
  }
  let totalBytes = 0;
  const chargeText = (t: string): void => {
    totalBytes += utf8ByteLength(t);
    if (totalBytes > COPILOT_MAX_BATCH_WRITE_BYTES) {
      throw new Error(`batch write text exceeds ${COPILOT_MAX_BATCH_WRITE_BYTES} bytes`);
    }
  };

  const steps: CopilotEditStep[] = raw.steps.map((entry, stepIdx) => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new Error(`steps[${stepIdx}] must be an object`);
    }
    const obj = entry as Record<string, unknown>;
    const kind = obj.kind;
    if (kind === 'replace_paragraphs') {
      assertOnlyKeys(obj, ['kind', 'replacements'], `steps[${stepIdx}]`);
      if (!Array.isArray(obj.replacements) || obj.replacements.length === 0 || obj.replacements.length > COPILOT_MAX_STEP_PARAGRAPHS) {
        throw new Error(`steps[${stepIdx}].replacements must have 1..=${COPILOT_MAX_STEP_PARAGRAPHS} items`);
      }
      const seen = new Set<number>();
      const replacements = obj.replacements.map((rep, rIdx) => {
        if (typeof rep !== 'object' || rep === null || Array.isArray(rep)) {
          throw new Error(`replacements[${rIdx}] must be an object`);
        }
        const rObj = rep as Record<string, unknown>;
        assertOnlyKeys(rObj, ['index', 'text'], `replacements[${rIdx}]`);
        const index = asNonNegativeSafeInt(rObj.index, `replacements[${rIdx}].index`);
        if (seen.has(index)) {
          throw new Error(`duplicate replacement paragraph index: ${index}`);
        }
        seen.add(index);
        if (typeof rObj.text !== 'string') throw new Error(`replacements[${rIdx}].text must be a string`);
        const text = cleanPlainText(rObj.text);
        if (text.length > COPILOT_MAX_PARAGRAPH_CHARS) {
          throw new Error(`replacements[${rIdx}].text exceeds ${COPILOT_MAX_PARAGRAPH_CHARS} characters`);
        }
        parseRichText(text, `replacements[${rIdx}].text`);
        chargeText(text);
        return { index, text };
      });
      return { kind: 'replace_paragraphs', replacements };
    }
    if (kind === 'replace_span') {
      assertOnlyKeys(obj, ['kind', 'index', 'search', 'replace'], `steps[${stepIdx}]`);
      const index = asNonNegativeSafeInt(obj.index, `steps[${stepIdx}].index`);
      if (typeof obj.search !== 'string' || typeof obj.replace !== 'string') {
        throw new Error(`steps[${stepIdx}] search/replace must be strings`);
      }
      const search = cleanPlainText(obj.search);
      const replace = cleanPlainText(obj.replace);
      if (!search.trim()) {
        throw new Error(`steps[${stepIdx}].search must not be empty`);
      }
      if (search.length > COPILOT_MAX_PARAGRAPH_CHARS || replace.length > COPILOT_MAX_PARAGRAPH_CHARS) {
        throw new Error(`steps[${stepIdx}] span text exceeds ${COPILOT_MAX_PARAGRAPH_CHARS} characters`);
      }
      parseRichText(replace, `steps[${stepIdx}].replace`);
      chargeText(replace);
      return { kind: 'replace_span', index, search, replace };
    }
    if (kind === 'replace_range') {
      assertOnlyKeys(obj, ['kind', 'startIndex', 'endIndex', 'texts'], `steps[${stepIdx}]`);
      const startIndex = asNonNegativeSafeInt(obj.startIndex, 'startIndex');
      const endIndex = asNonNegativeSafeInt(obj.endIndex, 'endIndex');
      if (endIndex < startIndex || endIndex - startIndex + 1 > COPILOT_MAX_STEP_PARAGRAPHS) {
        throw new Error('replace_range span is invalid');
      }
      const texts = parseTextsList(obj.texts, `steps[${stepIdx}].texts`);
      for (const t of texts) chargeText(t);
      return { kind: 'replace_range', startIndex, endIndex, texts };
    }
    if (kind === 'insert_after') {
      assertOnlyKeys(obj, ['kind', 'index', 'texts'], `steps[${stepIdx}]`);
      const index = asNonNegativeSafeInt(obj.index, `steps[${stepIdx}].index`);
      const texts = parseTextsList(obj.texts, `steps[${stepIdx}].texts`);
      for (const t of texts) chargeText(t);
      return { kind: 'insert_after', index, texts };
    }
    if (kind === 'append') {
      assertOnlyKeys(obj, ['kind', 'texts'], `steps[${stepIdx}]`);
      const texts = parseTextsList(obj.texts, `steps[${stepIdx}].texts`);
      for (const t of texts) chargeText(t);
      return { kind: 'append', texts };
    }
    if (kind === 'format_span') {
      assertOnlyKeys(obj, ['kind', 'index', 'search', 'occurrence', 'start', 'end', 'format'], `steps[${stepIdx}]`);
      const index = asNonNegativeSafeInt(obj.index, `steps[${stepIdx}].index`);
      const format = parseCopilotCharFormat(obj.format, `steps[${stepIdx}].format`);
      const hasSearch = obj.search !== undefined;
      const hasRange = obj.start !== undefined || obj.end !== undefined;
      if (hasSearch === hasRange) {
        throw new Error(`steps[${stepIdx}] must name either search or start/end`);
      }
      if (hasSearch) {
        if (typeof obj.search !== 'string') throw new Error(`steps[${stepIdx}].search must be a string`);
        const search = cleanPlainText(obj.search);
        if (!search.trim() || search.length > COPILOT_MAX_PARAGRAPH_CHARS) {
          throw new Error(`steps[${stepIdx}].search is invalid`);
        }
        const occurrence = obj.occurrence === undefined ? 0 : asNonNegativeSafeInt(obj.occurrence, `steps[${stepIdx}].occurrence`);
        chargeText(search);
        return { kind: 'format_span', index, search, occurrence, format };
      }
      const start = asNonNegativeSafeInt(obj.start, `steps[${stepIdx}].start`);
      const end = asNonNegativeSafeInt(obj.end, `steps[${stepIdx}].end`);
      if (end <= start || end > COPILOT_MAX_PARAGRAPH_CHARS) {
        throw new Error(`steps[${stepIdx}] start/end range is invalid`);
      }
      return { kind: 'format_span', index, start, end, format };
    }
    if (kind === 'format_paragraph') {
      assertOnlyKeys(obj, ['kind', 'index', 'format'], `steps[${stepIdx}]`);
      const index = asNonNegativeSafeInt(obj.index, `steps[${stepIdx}].index`);
      const format = parseCopilotParaFormat(obj.format, `steps[${stepIdx}].format`);
      return { kind: 'format_paragraph', index, format };
    }
    if (kind === 'table_create') {
      assertOnlyKeys(obj, ['kind', 'index', 'rows', 'cols', 'cells', 'headerRow', 'inline'], `steps[${stepIdx}]`);
      const index = asNonNegativeSafeInt(obj.index, `steps[${stepIdx}].index`);
      const rows = asNonNegativeSafeInt(obj.rows, `steps[${stepIdx}].rows`);
      const cols = asNonNegativeSafeInt(obj.cols, `steps[${stepIdx}].cols`);
      if (rows < 1 || rows > COPILOT_MAX_TABLE_ROWS || cols < 1 || cols > COPILOT_MAX_TABLE_COLS) {
        throw new Error(`steps[${stepIdx}] table size is out of range`);
      }
      const cells = obj.cells === undefined ? undefined : parseTableCellRows(obj.cells, rows, cols, `steps[${stepIdx}].cells`);
      if (cells) for (const row of cells) for (const cell of row) chargeText(cell);
      const headerRow = obj.headerRow === undefined ? false : asBool(obj.headerRow, `steps[${stepIdx}].headerRow`);
      const inline = obj.inline === undefined ? false : asBool(obj.inline, `steps[${stepIdx}].inline`);
      return { kind: 'table_create', index, rows, cols, ...(cells ? { cells } : {}), headerRow, inline };
    }
    if (kind === 'table_replace_cell') {
      assertOnlyKeys(obj, ['kind', 'index', 'controlIndex', 'cellIndex', 'row', 'col', 'text', 'paragraphs', 'paragraphFormat'], `steps[${stepIdx}]`);
      const index = asNonNegativeSafeInt(obj.index, `steps[${stepIdx}].index`);
      const controlIndex = obj.controlIndex === undefined ? 0 : asNonNegativeSafeInt(obj.controlIndex, `steps[${stepIdx}].controlIndex`);
      const target = parseTableCellTarget(obj, `steps[${stepIdx}]`);
      if ((obj.text !== undefined) === (obj.paragraphs !== undefined)) {
        throw new Error(`steps[${stepIdx}] must give text or paragraphs`);
      }
      let paragraphs: string[];
      if (obj.text !== undefined) {
        if (typeof obj.text !== 'string') throw new Error(`steps[${stepIdx}].text must be a string`);
        const cleaned = cleanPlainText(obj.text);
        parseRichText(cleaned, `steps[${stepIdx}].text`);
        paragraphs = cleaned.split('\n');
      } else {
        if (!Array.isArray(obj.paragraphs) || obj.paragraphs.length === 0 || obj.paragraphs.length > COPILOT_MAX_STEP_PARAGRAPHS) {
          throw new Error(`steps[${stepIdx}].paragraphs must be a non-empty array`);
        }
        paragraphs = obj.paragraphs.map((text, pIdx) => {
          if (typeof text !== 'string') throw new Error(`steps[${stepIdx}].paragraphs[${pIdx}] must be a string`);
          const cleaned = cleanPlainText(text);
          parseRichText(cleaned, `steps[${stepIdx}].paragraphs[${pIdx}]`);
          return cleaned;
        });
      }
      for (const paragraph of paragraphs) {
        if (paragraph.length > COPILOT_MAX_PARAGRAPH_CHARS) throw new Error(`steps[${stepIdx}] cell text exceeds ${COPILOT_MAX_PARAGRAPH_CHARS} characters`);
        chargeText(paragraph);
      }
      const paragraphFormat = obj.paragraphFormat === undefined
        ? undefined
        : parseCopilotParaFormat(obj.paragraphFormat, `steps[${stepIdx}].paragraphFormat`);
      return {
        kind: 'table_replace_cell',
        index,
        controlIndex,
        ...target,
        paragraphs,
        ...(paragraphFormat ? { paragraphFormat } : {}),
      };
    }
    if (kind === 'table_format_cell') {
      assertOnlyKeys(obj, ['kind', 'index', 'controlIndex', 'cellIndex', 'row', 'col', 'format', 'paragraphFormat'], `steps[${stepIdx}]`);
      const index = asNonNegativeSafeInt(obj.index, `steps[${stepIdx}].index`);
      const controlIndex = obj.controlIndex === undefined ? 0 : asNonNegativeSafeInt(obj.controlIndex, `steps[${stepIdx}].controlIndex`);
      const target = parseTableCellTarget(obj, `steps[${stepIdx}]`);
      const format = obj.format === undefined ? undefined : parseCopilotCharFormat(obj.format, `steps[${stepIdx}].format`);
      const paragraphFormat = obj.paragraphFormat === undefined ? undefined : parseCopilotParaFormat(obj.paragraphFormat, `steps[${stepIdx}].paragraphFormat`);
      if (!format && !paragraphFormat) throw new Error(`steps[${stepIdx}] needs format or paragraphFormat`);
      return {
        kind: 'table_format_cell',
        index,
        controlIndex,
        ...target,
        ...(format ? { format } : {}),
        ...(paragraphFormat ? { paragraphFormat } : {}),
      };
    }
    if (kind === 'table_structure') {
      assertOnlyKeys(obj, ['kind', 'index', 'controlIndex', 'action', 'row', 'col', 'below', 'right', 'startRow', 'startCol', 'endRow', 'endCol'], `steps[${stepIdx}]`);
      const index = asNonNegativeSafeInt(obj.index, `steps[${stepIdx}].index`);
      const controlIndex = obj.controlIndex === undefined ? 0 : asNonNegativeSafeInt(obj.controlIndex, `steps[${stepIdx}].controlIndex`);
      const action = obj.action;
      if (action !== 'insert_row' && action !== 'delete_row' && action !== 'insert_column' && action !== 'delete_column' && action !== 'merge_cells' && action !== 'split_cell') {
        throw new Error(`steps[${stepIdx}].action is not supported`);
      }
      if (action === 'merge_cells') {
        const startRow = asNonNegativeSafeInt(obj.startRow, `steps[${stepIdx}].startRow`);
        const startCol = asNonNegativeSafeInt(obj.startCol, `steps[${stepIdx}].startCol`);
        const endRow = asNonNegativeSafeInt(obj.endRow, `steps[${stepIdx}].endRow`);
        const endCol = asNonNegativeSafeInt(obj.endCol, `steps[${stepIdx}].endCol`);
        if (endRow < startRow || endCol < startCol || endRow >= COPILOT_MAX_TABLE_ROWS || endCol >= COPILOT_MAX_TABLE_COLS) {
          throw new Error(`steps[${stepIdx}] merge range is invalid`);
        }
        return { kind: 'table_structure', index, controlIndex, action, startRow, startCol, endRow, endCol };
      }
      if (action === 'split_cell') {
        const row = asNonNegativeSafeInt(obj.row, `steps[${stepIdx}].row`);
        const col = asNonNegativeSafeInt(obj.col, `steps[${stepIdx}].col`);
        if (row >= COPILOT_MAX_TABLE_ROWS || col >= COPILOT_MAX_TABLE_COLS) {
          throw new Error(`steps[${stepIdx}] table position is out of range`);
        }
        return { kind: 'table_structure', index, controlIndex, action, row, col };
      }
      if (action.includes('row')) {
        const row = asNonNegativeSafeInt(obj.row, `steps[${stepIdx}].row`);
        if (row >= COPILOT_MAX_TABLE_ROWS) {
          throw new Error(`steps[${stepIdx}] table position is out of range`);
        }
        return {
          kind: 'table_structure',
          index,
          controlIndex,
          action,
          row,
          ...(action === 'insert_row' ? { below: obj.below === undefined ? true : asBool(obj.below, `steps[${stepIdx}].below`) } : {}),
        };
      }
      const col = asNonNegativeSafeInt(obj.col, `steps[${stepIdx}].col`);
      if (col >= COPILOT_MAX_TABLE_COLS) {
        throw new Error(`steps[${stepIdx}] table position is out of range`);
      }
      return {
        kind: 'table_structure',
        index,
        controlIndex,
        action,
        col,
        ...(action === 'insert_column' ? { right: obj.right === undefined ? true : asBool(obj.right, `steps[${stepIdx}].right`) } : {}),
      };
    }
    if (kind === 'table_patch_rows') {
      assertOnlyKeys(
        obj,
        ['kind', 'index', 'controlIndex', 'rows', 'preserveMultiPageLayout', 'treatAsChar', 'repeatHeader', 'pageBreak'],
        `steps[${stepIdx}]`,
      );
      const index = asNonNegativeSafeInt(obj.index, `steps[${stepIdx}].index`);
      const controlIndex = obj.controlIndex === undefined ? 0 : asNonNegativeSafeInt(obj.controlIndex, `steps[${stepIdx}].controlIndex`);
      if (!Array.isArray(obj.rows) || obj.rows.length === 0 || obj.rows.length > COPILOT_MAX_TABLE_PATCH_ROWS) {
        throw new Error(`steps[${stepIdx}].rows must have 1..=${COPILOT_MAX_TABLE_PATCH_ROWS} rows`);
      }
      let stepCells = 0;
      let stepBytes = 0;
      const rows: TablePatchRowSpec[] = obj.rows.map((rowEntry, rIdx) => {
        const rObj = asRecord(rowEntry, `steps[${stepIdx}].rows[${rIdx}]`);
        assertOnlyKeys(rObj, ['row', 'startCol', 'cells'], `steps[${stepIdx}].rows[${rIdx}]`);
        const row = asNonNegativeSafeInt(rObj.row, `steps[${stepIdx}].rows[${rIdx}].row`);
        const startCol = rObj.startCol === undefined ? 0 : asNonNegativeSafeInt(rObj.startCol, `steps[${stepIdx}].rows[${rIdx}].startCol`);
        if (!Array.isArray(rObj.cells) || rObj.cells.length === 0) {
          throw new Error(`steps[${stepIdx}].rows[${rIdx}].cells must be a non-empty string array`);
        }
        const cells = rObj.cells.map((cellVal, cIdx) => {
          if (typeof cellVal !== 'string') {
            throw new Error(`steps[${stepIdx}].rows[${rIdx}].cells[${cIdx}] must be a string`);
          }
          const cleaned = cleanPlainText(cellVal);
          if (cleaned.length > COPILOT_MAX_PARAGRAPH_CHARS) {
            throw new Error(`steps[${stepIdx}].rows[${rIdx}].cells[${cIdx}] exceeds ${COPILOT_MAX_PARAGRAPH_CHARS} characters`);
          }
          stepCells += 1;
          if (stepCells > COPILOT_MAX_TABLE_PATCH_CELLS) {
            throw new Error(`steps[${stepIdx}] exceeds ${COPILOT_MAX_TABLE_PATCH_CELLS} patched cells`);
          }
          stepBytes += utf8ByteLength(cleaned);
          if (stepBytes > COPILOT_MAX_TABLE_PATCH_BYTES) {
            throw new Error(`steps[${stepIdx}] exceeds ${COPILOT_MAX_TABLE_PATCH_BYTES} bytes`);
          }
          return cleaned;
        });
        return startCol === 0 ? { row, cells } : { row, startCol, cells };
      });
      const preserveMultiPageLayout = obj.preserveMultiPageLayout === undefined
        ? true
        : asBool(obj.preserveMultiPageLayout, `steps[${stepIdx}].preserveMultiPageLayout`);
      const treatAsChar = obj.treatAsChar === undefined ? undefined : asBool(obj.treatAsChar, `steps[${stepIdx}].treatAsChar`);
      const repeatHeader = obj.repeatHeader === undefined ? undefined : asBool(obj.repeatHeader, `steps[${stepIdx}].repeatHeader`);
      const pageBreak = obj.pageBreak === undefined ? undefined : parsePageBreakModeStrict(obj.pageBreak, `steps[${stepIdx}].pageBreak`);
      return {
        kind: 'table_patch_rows',
        index,
        controlIndex,
        rows,
        preserveMultiPageLayout,
        ...(treatAsChar !== undefined ? { treatAsChar } : {}),
        ...(repeatHeader !== undefined ? { repeatHeader } : {}),
        ...(pageBreak !== undefined ? { pageBreak } : {}),
      };
    }
    if (kind === 'replace_blocks') {
      assertOnlyKeys(obj, ['kind', 'startIndex', 'endIndex', 'blocks'], `steps[${stepIdx}]`);
      const startIndex = asNonNegativeSafeInt(obj.startIndex, `steps[${stepIdx}].startIndex`);
      const endIndex = asNonNegativeSafeInt(obj.endIndex, `steps[${stepIdx}].endIndex`);
      if (endIndex < startIndex || endIndex - startIndex + 1 > COPILOT_MAX_STEP_PARAGRAPHS) {
        throw new Error(`steps[${stepIdx}] block range is invalid`);
      }
      const blocks = parseBlockSpecs(obj.blocks, `steps[${stepIdx}].blocks`);
      return { kind: 'replace_blocks', startIndex, endIndex, blocks };
    }
    if (kind === 'append_blocks') {
      assertOnlyKeys(obj, ['kind', 'blocks'], `steps[${stepIdx}]`);
      const blocks = parseBlockSpecs(obj.blocks, `steps[${stepIdx}].blocks`);
      return { kind: 'append_blocks', blocks };
    }
    if (kind === 'suggest_redline') {
      const parsed = parseSuggestRedlineParams(
        Object.fromEntries(Object.entries(obj).filter(([k]) => k !== 'kind')),
      );
      chargeText(parsed.replacement);
      return {
        kind: 'suggest_redline',
        paragraphIndex: parsed.paragraphIndex,
        targetSpan: parsed.targetSpan,
        replacement: parsed.replacement,
        ...(parsed.rationaleComment !== undefined ? { rationaleComment: parsed.rationaleComment } : {}),
        ...(parsed.author !== undefined ? { author: parsed.author } : {}),
      };
    }
    if (kind === 'add_comment') {
      const parsed = parseAddCommentParams(
        Object.fromEntries(Object.entries(obj).filter(([k]) => k !== 'kind')),
      );
      chargeText(parsed.text);
      return {
        kind: 'add_comment',
        paragraphIndex: parsed.paragraphIndex,
        targetSpan: parsed.targetSpan,
        text: parsed.text,
        ...(parsed.author !== undefined ? { author: parsed.author } : {}),
      };
    }
    if (kind === 'fill_template_fields') {
      const parsed = parseFillTemplateFieldsParams(
        Object.fromEntries(Object.entries(obj).filter(([k]) => k !== 'kind')),
      );
      for (const val of Object.values(parsed.fields)) chargeText(val);
      return {
        kind: 'fill_template_fields',
        fields: parsed.fields,
      };
    }
    throw new Error(`Unknown copilot edit step kind: ${String(kind)}`);
  });

  return { expectedDocumentGeneration, steps };
}

function assertEditableParagraph(
  wasm: CopilotWasmSource,
  sec: number,
  para: number,
  len: number,
  fieldCache?: FieldCheckCache,
): void {
  if (paragraphHasInlineControls(wasm, sec, para)) {
    throw new Error('컨트롤 또는 표·그림이 포함된 문단은 코파일럿으로 덮어쓸 수 없습니다.');
  }
  if (typeof wasm.getFieldInfoAt !== 'function' && typeof wasm.getFieldList !== 'function') return;
  let index = fieldCache ? fieldCache.index : undefined;
  if (index === undefined) {
    index = parseFieldParagraphIndex(wasm);
    if (fieldCache) fieldCache.index = index;
  }
  if (index !== null) {
    if (index.has(`${sec}:${para}`) || index.has(`*:${para}`)) {
      throw new Error('누름틀·필드가 포함된 문단은 코파일럿으로 덮어쓸 수 없습니다.');
    }
    return;
  }
  if (typeof wasm.getFieldInfoAt !== 'function') return;
  const checkCount = Math.min(len, COPILOT_MAX_PARAGRAPH_CHARS);
  for (let offset = 0; offset <= checkCount; offset += 1) {
    if (fieldInfoOf(wasm, { sectionIndex: sec, paragraphIndex: para, charOffset: offset }).inField) {
      throw new Error('누름틀·필드가 포함된 문단은 코파일럿으로 덮어쓸 수 없습니다.');
    }
  }
}

function replaceSingleParagraphWithLines(
  wasm: CopilotWasmSource,
  sec: number,
  para: number,
  rawText: string,
  fieldCache?: FieldCheckCache,
): { paragraph: number; charOffset: number } {
  const markupPresent = isRichMarkup(rawText);
  const { lines } = parseRichText(rawText, '문단 텍스트');
  const curLen = wasm.getParagraphLength(sec, para);
  assertEditableParagraph(wasm, sec, para, curLen, fieldCache);
  const firstLine = lines[0] ?? { text: '', runs: [] };
  const replaced = wasm.replaceText(sec, para, 0, curLen, firstLine.text);
  if (!replaceOk(replaced)) {
    throw new Error('문단 텍스트 교체에 실패했습니다.');
  }
  let curPara = para;
  applyRichRunsToParagraph(wasm, sec, curPara, 0, firstLine.runs, codePointLength(firstLine.text), markupPresent);
  let curOffset = wasm.getParagraphLength(sec, curPara);
  for (let i = 1; i < lines.length; i += 1) {
    wasm.splitParagraph(sec, curPara, curOffset);
    curPara += 1;
    const line = lines[i] ?? { text: '', runs: [] };
    if (line.text.length > 0) {
      wasm.insertText(sec, curPara, 0, line.text);
    }
    applyRichRunsToParagraph(wasm, sec, curPara, 0, line.runs, codePointLength(line.text), markupPresent);
    curOffset = wasm.getParagraphLength(sec, curPara);
  }
  return { paragraph: curPara, charOffset: curOffset };
}

// 글 목록을 줄 단위 문단 목록으로 편다. 줄 수가 상한을 넘으면 `overflowMessage`로 거부한다.
function splitTextLines(rawTexts: string[], overflowMessage: string): RichLine[] {
  const lines: RichLine[] = [];
  for (const t of rawTexts) {
    const parsed = parseRichText(t, '문단 텍스트');
    for (const line of parsed.lines) {
      lines.push(line);
      if (lines.length > COPILOT_MAX_STEP_PARAGRAPHS * 2) {
        throw new Error(overflowMessage);
      }
    }
  }
  return lines;
}

function applyRangeReplaceStep(
  wasm: CopilotWasmSource,
  startIndex: number,
  endIndex: number,
  rawTexts: string[],
  fieldCache?: FieldCheckCache,
): CopilotCursorPosition {
  const table = buildFlatParagraphTable(wasm);
  const first = coordAt(table, startIndex);
  const last = coordAt(table, endIndex);
  if (!first || !last) {
    throw new Error('교체할 문단 범위가 문서 범위를 벗어났습니다.');
  }
  if (first.section !== last.section) {
    throw new Error('구역 경계를 넘는 문단 범위는 한 번에 교체할 수 없습니다.');
  }
  const sec = first.section;
  const p0 = first.paragraph;
  const oldCount = endIndex - startIndex + 1;
  for (let k = 0; k < oldCount; k += 1) {
    const pLen = wasm.getParagraphLength(sec, p0 + k);
    assertEditableParagraph(wasm, sec, p0 + k, pLen, fieldCache);
  }

  const lines = splitTextLines(rawTexts, '교체 문단 줄 수가 허용 상한을 초과했습니다.');
  if (lines.length === 0) lines.push({ text: '', runs: [] });

  const common = Math.min(oldCount, lines.length);
  for (let k = 0; k < common; k += 1) {
    const pLen = wasm.getParagraphLength(sec, p0 + k);
    const res = wasm.replaceText(sec, p0 + k, 0, pLen, lines[k].text);
    if (!replaceOk(res)) throw new Error('문단 범위 교체에 실패했습니다.');
    applyRichRunsToParagraph(wasm, sec, p0 + k, 0, lines[k].runs, codePointLength(lines[k].text), lines[k].runs.length > 0);
  }

  if (lines.length > oldCount) {
    let curPara = p0 + oldCount - 1;
    let curLen = wasm.getParagraphLength(sec, curPara);
    for (let k = oldCount; k < lines.length; k += 1) {
      wasm.splitParagraph(sec, curPara, curLen);
      curPara += 1;
      if (lines[k].text.length > 0) {
        wasm.insertText(sec, curPara, 0, lines[k].text);
      }
      applyRichRunsToParagraph(wasm, sec, curPara, 0, lines[k].runs, codePointLength(lines[k].text), lines[k].runs.length > 0);
      curLen = wasm.getParagraphLength(sec, curPara);
    }
    return { sectionIndex: sec, paragraphIndex: curPara, charOffset: curLen };
  }

  if (lines.length < oldCount) {
    const removeStart = p0 + lines.length;
    const toRemove = oldCount - lines.length;
    for (let r = 0; r < toRemove; r += 1) {
      const remLen = wasm.getParagraphLength(sec, removeStart);
      if (remLen > 0) {
        wasm.deleteText(sec, removeStart, 0, remLen);
      }
      wasm.mergeParagraph(sec, removeStart);
    }
  }
  const endPara = p0 + lines.length - 1;
  return {
    sectionIndex: sec,
    paragraphIndex: endPara,
    charOffset: wasm.getParagraphLength(sec, endPara),
  };
}

// `splitParagraph` takes the editor's cursor offset, which counts every inline control (table, picture) as one place besides the
// text. A split at the text length alone lands before a control that ends the paragraph and carries it into the new paragraph.
// `getControlTextPositions` has one entry per control, so the text length plus that count reaches the end whatever the controls are
// (the split clamps what is past it).
function paragraphEndOffset(wasm: CopilotWasmSource, sec: number, para: number): number {
  return wasm.getParagraphLength(sec, para) + controlPositionsOf(wasm, sec, para).length;
}

// 아래에 삽입: 문단 `index`의 글과 서식은 그대로 두고, 그 바로 아래에 줄마다 새 문단을 넣는다.
function applyInsertAfterStep(wasm: CopilotWasmSource, index: number, rawTexts: string[]): CopilotCursorPosition {
  const table = buildFlatParagraphTable(wasm);
  const target = coordAt(table, index);
  if (!target) {
    throw new Error(`문단 번호(${index + 1})가 문서 범위를 벗어났습니다.`);
  }
  const lines = splitTextLines(rawTexts, '삽입 문단 줄 수가 허용 상한을 초과했습니다.');
  const sec = target.section;
  let curPara = target.paragraph;
  for (const line of lines) {
    wasm.splitParagraph(sec, curPara, paragraphEndOffset(wasm, sec, curPara));
    curPara += 1;
    if (line.text.length > 0) {
      wasm.insertText(sec, curPara, 0, line.text);
    }
    applyRichRunsToParagraph(wasm, sec, curPara, 0, line.runs, codePointLength(line.text), line.runs.length > 0);
  }
  return { sectionIndex: sec, paragraphIndex: curPara, charOffset: wasm.getParagraphLength(sec, curPara) };
}

function applyAppendStep(wasm: CopilotWasmSource, rawTexts: string[]): CopilotCursorPosition {
  const secCount = wasm.getSectionCount();
  if (secCount <= 0) throw new Error('문서가 로드되지 않았습니다.');
  const lines = splitTextLines(rawTexts, '추가 문단 줄 수가 허용 상한을 초과했습니다.');
  if (lines.length === 0) return { sectionIndex: 0, paragraphIndex: 0, charOffset: 0 };

  const lastSec = secCount - 1;
  let curPara = Math.max(0, wasm.getParagraphCount(lastSec) - 1);
  let curLen = wasm.getParagraphLength(lastSec, curPara);
  const singleBlankDoc = isSingleBlankDocument(wasm, secCount - 1, wasm.getParagraphCount(0), curLen);

  let startIdx = 0;
  if (singleBlankDoc) {
    if (lines[0].text.length > 0) {
      wasm.insertText(0, 0, 0, lines[0].text);
    }
    applyRichRunsToParagraph(wasm, 0, 0, 0, lines[0].runs, codePointLength(lines[0].text), lines[0].runs.length > 0);
    curLen = wasm.getParagraphLength(0, 0);
    startIdx = 1;
  }

  for (let i = startIdx; i < lines.length; i += 1) {
    wasm.splitParagraph(lastSec, curPara, paragraphEndOffset(wasm, lastSec, curPara));
    curPara += 1;
    if (lines[i].text.length > 0) {
      wasm.insertText(lastSec, curPara, 0, lines[i].text);
    }
    applyRichRunsToParagraph(wasm, lastSec, curPara, 0, lines[i].runs, codePointLength(lines[i].text), lines[i].runs.length > 0);
    curLen = wasm.getParagraphLength(lastSec, curPara);
  }
  return { sectionIndex: lastSec, paragraphIndex: curPara, charOffset: curLen };
}

const COPILOT_TABLE_SCAN_LIMIT = 4096;

function requireTableCellRead(wasm: CopilotWasmSource, label: string): void {
  if (
    typeof wasm.getTableDimensions !== 'function'
    || typeof wasm.getCellInfo !== 'function'
    || typeof wasm.getCellParagraphCount !== 'function'
    || typeof wasm.getCellParagraphLength !== 'function'
    || typeof wasm.getTextInCell !== 'function'
  ) {
    throw new Error(`HWP 편집기가 ${label}를 지원하지 않습니다.`);
  }
}

function resolveTableCellIndex(
  wasm: CopilotWasmSource,
  sec: number,
  parentPara: number,
  controlIndex: number,
  target: { cellIndex?: number; row?: number; col?: number },
): number {
  requireTableCellRead(wasm, '표 셀 조회');
  const dims = parseJsonMaybe(wasm.getTableDimensions!(sec, parentPara, controlIndex), 'getTableDimensions');
  const cellCount = Number(dims.cellCount);
  if (!Number.isSafeInteger(cellCount) || cellCount < 0 || cellCount > COPILOT_TABLE_SCAN_LIMIT) {
    throw new Error('표 셀 개수가 허용 범위를 벗어났습니다.');
  }
  if (target.cellIndex !== undefined) {
    if (target.cellIndex >= cellCount) throw new Error('표 셀 번호가 범위를 벗어났습니다.');
    return target.cellIndex;
  }
  const row = target.row;
  const col = target.col;
  if (!Number.isSafeInteger(row) || !Number.isSafeInteger(col) || (row as number) < 0 || (col as number) < 0) {
    throw new Error('표 셀 행·열 위치가 올바르지 않습니다.');
  }
  for (let cellIndex = 0; cellIndex < cellCount; cellIndex += 1) {
    let info: Record<string, unknown>;
    try {
      info = parseJsonMaybe(wasm.getCellInfo!(sec, parentPara, controlIndex, cellIndex), 'getCellInfo');
    } catch {
      continue;
    }
    const r = Number(info.row);
    const c = Number(info.col);
    const rs = Number.isSafeInteger(Number(info.rowSpan)) && Number(info.rowSpan) > 0 ? Number(info.rowSpan) : 1;
    const cs = Number.isSafeInteger(Number(info.colSpan)) && Number(info.colSpan) > 0 ? Number(info.colSpan) : 1;
    if ((row as number) >= r && (row as number) < r + rs && (col as number) >= c && (col as number) < c + cs) {
      return cellIndex;
    }
  }
  throw new Error('표에서 지정한 셀을 찾을 수 없습니다.');
}

function writeCellParagraphs(
  wasm: CopilotWasmSource,
  sec: number,
  parentPara: number,
  control: number,
  cell: number,
  rawParagraphs: string[],
  paragraphFormat?: CopilotParaFormat,
): void {
  if (
    typeof wasm.getCellParagraphCount !== 'function'
    || typeof wasm.getCellParagraphLength !== 'function'
    || typeof wasm.deleteTextInCell !== 'function'
    || typeof wasm.insertTextInCell !== 'function'
    || typeof wasm.splitParagraphInCell !== 'function'
    || typeof wasm.mergeParagraphInCell !== 'function'
  ) {
    throw new Error('HWP 편집기가 셀 문단 편집을 지원하지 않습니다.');
  }
  const lines: RichLine[] = [];
  for (const raw of rawParagraphs) {
    const parsed = parseRichText(raw, '셀 문단');
    lines.push(...parsed.lines);
  }
  if (lines.length === 0) lines.push({ text: '', runs: [] });
  let count = Number(wasm.getCellParagraphCount(sec, parentPara, control, cell));
  if (!Number.isSafeInteger(count) || count < 1) throw new Error('셀 문단 수를 읽지 못했습니다.');
  for (let p = 0; p < count; p += 1) {
    const len = Number(wasm.getCellParagraphLength(sec, parentPara, control, cell, p));
    if (Number.isSafeInteger(len) && len > 0) {
      asOkResult(wasm.deleteTextInCell(sec, parentPara, control, cell, p, 0, len), '셀 텍스트 삭제');
    }
  }
  while (count > lines.length) {
    asOkResult(wasm.mergeParagraphInCell(sec, parentPara, control, cell, count - 1), '셀 문단 병합');
    count -= 1;
  }
  while (count < lines.length) {
    asOkResult(wasm.splitParagraphInCell(sec, parentPara, control, cell, count - 1, 0), '셀 문단 분할');
    count += 1;
  }
  for (let p = 0; p < lines.length; p += 1) {
    const line = lines[p];
    if (line.text.length > 0) {
      asOkResult(wasm.insertTextInCell(sec, parentPara, control, cell, p, 0, line.text), '셀 텍스트 입력');
    }
    if (line.runs.length > 0 && line.text.length > 0) {
      applyCharFormatInCellProps(wasm, sec, parentPara, control, cell, p, 0, codePointLength(line.text), RICH_DECORATION_RESET);
    }
    applyRichRunsToCell(wasm, sec, parentPara, control, cell, p, 0, line.runs);
    if (paragraphFormat) {
      applyParaFormatInCellProps(wasm, sec, parentPara, control, cell, p, paragraphFormat);
    }
  }
}

function fillTableCells(
  wasm: CopilotWasmSource,
  sec: number,
  parentPara: number,
  control: number,
  rows: number,
  cols: number,
  cells: string[][],
  headerRow: boolean,
): void {
  if (typeof wasm.createTableEx !== 'function' && typeof wasm.insertTextInCell !== 'function') {
    throw new Error('HWP 편집기가 표 편집을 지원하지 않습니다.');
  }
  if (typeof wasm.getTableDimensions !== 'function' || typeof wasm.getCellInfo !== 'function') {
    throw new Error('HWP 편집기가 표 편집을 지원하지 않습니다.');
  }
  const dims = parseJsonMaybe(wasm.getTableDimensions(sec, parentPara, control), 'getTableDimensions');
  const cellCount = Number(dims.cellCount);
  if (!Number.isSafeInteger(cellCount) || cellCount < 0 || cellCount > COPILOT_TABLE_SCAN_LIMIT) {
    throw new Error('표 셀 개수가 허용 범위를 벗어났습니다.');
  }
  const byCoord = new Map<string, number>();
  for (let cellIndex = 0; cellIndex < cellCount; cellIndex += 1) {
    let info: Record<string, unknown>;
    try {
      info = parseJsonMaybe(wasm.getCellInfo(sec, parentPara, control, cellIndex), 'getCellInfo');
    } catch {
      continue;
    }
    const row = Number(info.row);
    const col = Number(info.col);
    const rs = Number.isSafeInteger(Number(info.rowSpan)) && Number(info.rowSpan) > 0 ? Number(info.rowSpan) : 1;
    const cs = Number.isSafeInteger(Number(info.colSpan)) && Number(info.colSpan) > 0 ? Number(info.colSpan) : 1;
    if (!Number.isSafeInteger(row) || !Number.isSafeInteger(col)) continue;
    for (let r = row; r < row + rs; r += 1) {
      for (let c = col; c < col + cs; c += 1) byCoord.set(`${r}:${c}`, cellIndex);
    }
  }
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      const cellIndex = byCoord.get(`${r}:${c}`);
      if (cellIndex === undefined) continue;
      const cellText = cells[r]?.[c] ?? '';
      if (cellText.length > 0) {
        writeCellParagraphs(wasm, sec, parentPara, control, cellIndex, [cellText]);
      }
      if (headerRow && r === 0 && cellText.length > 0) {
        const lines = parseRichText(cellText, '표 머리글').lines;
        let p = 0;
        for (const line of lines) {
          if (line.text.length > 0) {
            applyCharFormatInCellProps(wasm, sec, parentPara, control, cellIndex, p, 0, codePointLength(line.text), { bold: true });
          }
          p += 1;
        }
      }
    }
  }
}

function createTableAt(
  wasm: CopilotWasmSource,
  sec: number,
  para: number,
  rows: number,
  cols: number,
  cells: string[][] | undefined,
  headerRow: boolean,
  inline: boolean,
): void {
  const len = wasm.getParagraphLength(sec, para);
  if (len > 0) {
    throw new Error('표를 넣을 문단은 비어 있어야 합니다.');
  }
  if (typeof wasm.createTableEx !== 'function') {
    throw new Error('HWP 편집기가 표 만들기를 지원하지 않습니다.');
  }
  const effectiveInline = rows >= COPILOT_MULTI_PAGE_TABLE_ROW_THRESHOLD ? false : inline;
  const res = parseJsonMaybe(
    wasm.createTableEx(JSON.stringify({
      sectionIdx: sec,
      paraIdx: para,
      charOffset: 0,
      rowCount: rows,
      colCount: cols,
      treatAsChar: effectiveInline,
      repeatHeader: headerRow || rows >= COPILOT_MULTI_PAGE_TABLE_ROW_THRESHOLD,
      pageBreak: 'Cell',
    })),
    'createTableEx',
  );
  if (res.ok === false) throw new Error('표 만들기에 실패했습니다.');
  const controlIdx = Number(res.controlIdx ?? 0);
  if (!Number.isSafeInteger(controlIdx) || controlIdx < 0) throw new Error('표 컨트롤 번호를 읽지 못했습니다.');
  if (cells) {
    fillTableCells(wasm, sec, para, controlIdx, rows, cols, cells, headerRow);
  }
}

function createTableStep(wasm: CopilotWasmSource, step: Extract<CopilotEditStep, { kind: 'table_create' }>): CopilotCursorPosition {
  const target = requireParagraphCoord(wasm, step.index);
  createTableAt(wasm, target.section, target.paragraph, step.rows, step.cols, step.cells, Boolean(step.headerRow), Boolean(step.inline));
  return { sectionIndex: target.section, paragraphIndex: target.paragraph, charOffset: 0 };
}

function applyFormatSpanStep(wasm: CopilotWasmSource, step: Extract<CopilotEditStep, { kind: 'format_span' }>): CopilotCursorPosition {
  const target = requireParagraphCoord(wasm, step.index);
  const paraLen = wasm.getParagraphLength(target.section, target.paragraph);
  let start: number;
  let end: number;
  if (step.search !== undefined) {
    const curText = paraLen > 0
      ? cleanPlainText(wasm.getTextRange(target.section, target.paragraph, 0, Math.min(paraLen, COPILOT_MAX_PARAGRAPH_CHARS * 4)))
      : '';
    const want = step.occurrence ?? 0;
    let from = 0;
    let found = -1;
    for (let n = 0; n <= want; n += 1) {
      found = curText.indexOf(step.search, from);
      if (found < 0) break;
      from = found + step.search.length;
    }
    if (found < 0) throw new Error('서식을 적용할 대상 구간을 문단에서 찾을 수 없습니다.');
    start = codePointLength(curText.slice(0, found));
    end = start + codePointLength(step.search);
  } else {
    start = step.start as number;
    end = step.end as number;
  }
  if (end > paraLen) throw new Error('서식 적용 구간이 문단 범위를 벗어났습니다.');
  applyCharFormatProps(wasm, target.section, target.paragraph, start, end, step.format);
  return { sectionIndex: target.section, paragraphIndex: target.paragraph, charOffset: end };
}

function applyFormatParagraphStep(wasm: CopilotWasmSource, step: Extract<CopilotEditStep, { kind: 'format_paragraph' }>): CopilotCursorPosition {
  const target = requireParagraphCoord(wasm, step.index);
  applyParaFormatProps(wasm, target.section, target.paragraph, step.format);
  return { sectionIndex: target.section, paragraphIndex: target.paragraph, charOffset: wasm.getParagraphLength(target.section, target.paragraph) };
}

function applyTableReplaceCellStep(wasm: CopilotWasmSource, step: Extract<CopilotEditStep, { kind: 'table_replace_cell' }>): CopilotCursorPosition {
  const target = requireParagraphCoord(wasm, step.index);
  const cell = resolveTableCellIndex(wasm, target.section, target.paragraph, step.controlIndex, step);
  writeCellParagraphs(wasm, target.section, target.paragraph, step.controlIndex, cell, step.paragraphs ?? [], step.paragraphFormat);
  return { sectionIndex: target.section, paragraphIndex: target.paragraph, charOffset: 0 };
}

function applyTableFormatCellStep(wasm: CopilotWasmSource, step: Extract<CopilotEditStep, { kind: 'table_format_cell' }>): CopilotCursorPosition {
  const target = requireParagraphCoord(wasm, step.index);
  const cell = resolveTableCellIndex(wasm, target.section, target.paragraph, step.controlIndex, step);
  requireTableCellRead(wasm, '표 셀 서식');
  const count = Number(wasm.getCellParagraphCount!(target.section, target.paragraph, step.controlIndex, cell));
  if (!Number.isSafeInteger(count) || count < 1) throw new Error('셀 문단 수를 읽지 못했습니다.');
  for (let p = 0; p < count; p += 1) {
    const len = Number(wasm.getCellParagraphLength!(target.section, target.paragraph, step.controlIndex, cell, p));
    const textLen = Number.isSafeInteger(len) && len > 0 ? len : 0;
    if (step.format && textLen > 0) {
      applyCharFormatInCellProps(wasm, target.section, target.paragraph, step.controlIndex, cell, p, 0, textLen, step.format);
    }
    if (step.paragraphFormat) {
      applyParaFormatInCellProps(wasm, target.section, target.paragraph, step.controlIndex, cell, p, step.paragraphFormat);
    }
  }
  return { sectionIndex: target.section, paragraphIndex: target.paragraph, charOffset: 0 };
}

function applyTablePatchRowsSync(
  wasm: CopilotWasmSource,
  step: Extract<CopilotEditStep, { kind: 'table_patch_rows' }>,
): CopilotCursorPosition {
  const target = requireParagraphCoord(wasm, step.index);
  for (const rowSpec of step.rows) {
    const startCol = rowSpec.startCol ?? 0;
    for (let i = 0; i < rowSpec.cells.length; i += 1) {
      const cell = resolveTableCellIndex(wasm, target.section, target.paragraph, step.controlIndex, {
        row: rowSpec.row,
        col: startCol + i,
      });
      writeCellParagraphs(wasm, target.section, target.paragraph, step.controlIndex, cell, [rowSpec.cells[i]]);
    }
  }
  if (typeof wasm.setTableProperties === 'function') {
    let rowCount = 0;
    if (typeof wasm.getTableDimensions === 'function') {
      try {
        const dims = parseJsonMaybe(wasm.getTableDimensions(target.section, target.paragraph, step.controlIndex), 'getTableDimensions');
        rowCount = Number(dims.rowCount ?? 0);
      } catch {
        rowCount = 0;
      }
    }
    const propsPatch: Record<string, unknown> = {};
    if (step.treatAsChar !== undefined) propsPatch.treatAsChar = step.treatAsChar;
    if (step.repeatHeader !== undefined) propsPatch.repeatHeader = step.repeatHeader;
    if (step.pageBreak !== undefined) propsPatch.pageBreak = step.pageBreak;
    if (step.preserveMultiPageLayout !== false && rowCount >= COPILOT_MULTI_PAGE_TABLE_ROW_THRESHOLD) {
      if (propsPatch.treatAsChar === undefined) propsPatch.treatAsChar = false;
      if (propsPatch.pageBreak === undefined) propsPatch.pageBreak = 'Cell';
      if (propsPatch.repeatHeader === undefined) propsPatch.repeatHeader = true;
    }
    if (Object.keys(propsPatch).length > 0) {
      asOkResult(wasm.setTableProperties(target.section, target.paragraph, step.controlIndex, propsPatch), '표 레이아웃 속성 적용');
    }
  }
  return { sectionIndex: target.section, paragraphIndex: target.paragraph, charOffset: 0 };
}

function applyTableStructureStep(wasm: CopilotWasmSource, step: Extract<CopilotEditStep, { kind: 'table_structure' }>): CopilotCursorPosition {
  const target = requireParagraphCoord(wasm, step.index);
  const sec = target.section;
  const parent = target.paragraph;
  const control = step.controlIndex;
  if (step.action === 'insert_row') {
    if (typeof wasm.insertTableRow !== 'function') throw new Error('HWP 편집기가 표 줄 추가를 지원하지 않습니다.');
    asOkResult(wasm.insertTableRow(sec, parent, control, step.row ?? 0, step.below !== false), '표 줄 추가');
    if (typeof wasm.getTableDimensions === 'function' && typeof wasm.setTableProperties === 'function') {
      try {
        const dims = parseJsonMaybe(wasm.getTableDimensions(sec, parent, control), 'getTableDimensions');
        const rowCount = Number(dims.rowCount ?? 0);
        if (rowCount >= COPILOT_MULTI_PAGE_TABLE_ROW_THRESHOLD) {
          wasm.setTableProperties(sec, parent, control, { treatAsChar: false, pageBreak: 'Cell', repeatHeader: true });
        }
      } catch {
        /* best effort layout preservation */
      }
    }
  } else if (step.action === 'delete_row') {
    if (typeof wasm.deleteTableRow !== 'function') throw new Error('HWP 편집기가 표 줄 삭제를 지원하지 않습니다.');
    asOkResult(wasm.deleteTableRow(sec, parent, control, step.row ?? 0), '표 줄 삭제');
  } else if (step.action === 'insert_column') {
    if (typeof wasm.insertTableColumn !== 'function') throw new Error('HWP 편집기가 표 칸 추가를 지원하지 않습니다.');
    asOkResult(wasm.insertTableColumn(sec, parent, control, step.col ?? 0, step.right !== false), '표 칸 추가');
  } else if (step.action === 'delete_column') {
    if (typeof wasm.deleteTableColumn !== 'function') throw new Error('HWP 편집기가 표 칸 삭제를 지원하지 않습니다.');
    asOkResult(wasm.deleteTableColumn(sec, parent, control, step.col ?? 0), '표 칸 삭제');
  } else if (step.action === 'merge_cells') {
    if (typeof wasm.mergeTableCells !== 'function') throw new Error('HWP 편집기가 셀 병합을 지원하지 않습니다.');
    asOkResult(wasm.mergeTableCells(
      sec,
      parent,
      control,
      step.startRow ?? 0,
      step.startCol ?? 0,
      step.endRow ?? 0,
      step.endCol ?? 0,
    ), '셀 병합');
  } else if (step.action === 'split_cell') {
    if (typeof wasm.splitTableCell !== 'function') throw new Error('HWP 편집기가 셀 나누기를 지원하지 않습니다.');
    asOkResult(wasm.splitTableCell(sec, parent, control, step.row ?? 0, step.col ?? 0), '셀 나누기');
  }
  return { sectionIndex: sec, paragraphIndex: parent, charOffset: 0 };
}

function applyBasePatchToRuns(textLength: number, runs: RichRun[], base: CopilotCharFormat): RichRun[] {
  if (textLength <= 0) return [];
  const out: RichRun[] = [];
  let cursor = 0;
  for (const run of runs) {
    if (run.end <= run.start) continue;
    if (run.start > cursor) {
      out.push({ start: cursor, end: run.start, format: { ...base } });
    }
    out.push({ start: run.start, end: run.end, format: mergeFormat(base, run.format) });
    cursor = Math.max(cursor, run.end);
  }
  if (cursor < textLength) {
    out.push({ start: cursor, end: textLength, format: { ...base } });
  }
  return out;
}

function blockLines(block: CopilotBlockSpec): RichLine[] {
  if (block.kind === 'paragraph') return parseRichText(block.text ?? '', '문단 블록').lines;
  if (block.kind === 'heading') {
    const lines = parseRichText(block.text ?? '', '제목 블록').lines;
    const level = Math.min(6, Math.max(1, block.level ?? 1));
    const patch = parseInlineTagPatch(`h${level}`, {});
    return lines.map((line) => ({
      text: line.text,
      runs: applyBasePatchToRuns(codePointLength(line.text), line.runs, patch),
    }));
  }
  if (block.kind === 'list') {
    const out: RichLine[] = [];
    const items = block.items ?? [];
    items.forEach((item, idx) => {
      const prefix = block.listKind === 'ordered' ? `${idx + 1}. ` : block.listKind === 'task' ? '☐ ' : '• ';
      const lines = parseRichText(item, '목록 항목').lines;
      lines.forEach((line, lineIdx) => {
        if (lineIdx === 0) {
          const shift = codePointLength(prefix);
          out.push({
            text: prefix + line.text,
            runs: line.runs.map((run) => ({ ...run, start: run.start + shift, end: run.end + shift })),
          });
        } else {
          out.push(line);
        }
      });
    });
    return out;
  }
  return [];
}

function applyBlocksStep(
  wasm: CopilotWasmSource,
  step: Extract<CopilotEditStep, { kind: 'replace_blocks' | 'append_blocks' }>,
  fieldCache?: FieldCheckCache,
): CopilotCursorPosition {
  let sec: number;
  let curPara: number;
  let curLen: number;
  if (step.kind === 'replace_blocks') {
    const table = buildFlatParagraphTable(wasm);
    const firstTarget = coordAt(table, step.startIndex);
    const lastTarget = coordAt(table, step.endIndex);
    if (!firstTarget || !lastTarget) {
      throw new Error('교체할 문단 범위가 문서 범위를 벗어났습니다.');
    }
    if (firstTarget.section !== lastTarget.section) {
      throw new Error('구역 경계를 넘는 문단 범위는 한 번에 교체할 수 없습니다.');
    }
    applyRangeReplaceStep(wasm, step.startIndex, step.endIndex, [''], fieldCache);
    const first = requireParagraphCoord(wasm, step.startIndex);
    sec = first.section;
    curPara = first.paragraph;
    if (wasm.getParagraphLength(sec, curPara) !== 0) {
      throw new Error('블록을 넣을 문단을 비우지 못했습니다.');
    }
    curLen = 0;
  } else {
    const secCount = wasm.getSectionCount();
    if (secCount <= 0) throw new Error('문서가 로드되지 않았습니다.');
    sec = secCount - 1;
    const paraCount = wasm.getParagraphCount(sec);
    const lastPara = Math.max(0, paraCount - 1);
    const lastLen = wasm.getParagraphLength(sec, lastPara);
    const singleBlankDoc = isSingleBlankDocument(wasm, secCount - 1, paraCount, lastLen);
    if (singleBlankDoc) {
      curPara = 0;
      curLen = 0;
    } else {
      wasm.splitParagraph(sec, lastPara, paragraphEndOffset(wasm, sec, lastPara));
      curPara = lastPara + 1;
      curLen = 0;
    }
  }

  const blocks = step.blocks;
  for (let bIdx = 0; bIdx < blocks.length; bIdx += 1) {
    const block = blocks[bIdx];
    const isLast = bIdx === blocks.length - 1;
    if (block.kind === 'table') {
      const rows = block.rows ?? [];
      const cols = rows[0]?.length ?? 0;
      createTableAt(wasm, sec, curPara, rows.length, cols, rows, block.headerRow !== false, false);
      if (!isLast) {
        wasm.splitParagraph(sec, curPara, paragraphEndOffset(wasm, sec, curPara));
        curPara += 1;
        curLen = 0;
      }
      continue;
    }
    const lines = blockLines(block);
    if (lines.length === 0) lines.push({ text: '', runs: [] });
    for (let i = 0; i < lines.length; i += 1) {
      if (i > 0) {
        wasm.splitParagraph(sec, curPara, paragraphEndOffset(wasm, sec, curPara));
        curPara += 1;
      }
      const line = lines[i];
      if (line.text.length > 0) wasm.insertText(sec, curPara, 0, line.text);
      applyRichRunsToParagraph(wasm, sec, curPara, 0, line.runs, codePointLength(line.text), true);
      curLen = wasm.getParagraphLength(sec, curPara);
    }
    if (!isLast) {
      wasm.splitParagraph(sec, curPara, paragraphEndOffset(wasm, sec, curPara));
      curPara += 1;
      curLen = 0;
    }
  }
  return { sectionIndex: sec, paragraphIndex: curPara, charOffset: curLen };
}

export function applyCopilotEdits(
  wasm: CopilotWasmSource,
  input: CopilotInputBridge | null,
  params: ApplyCopilotEditsParams,
): ApplyCopilotEditsResult {
  if (!input) {
    throw new Error('편집기가 아직 준비되지 않았습니다.');
  }
  if (
    params.expectedDocumentGeneration !== undefined
    && docGen(wasm) !== params.expectedDocumentGeneration
  ) {
    throw new Error('미리보기 생성 이후 문서가 변경되어 적용을 중단했습니다.');
  }
  const pageCountBefore = wasm.pageCount;
  let finalPos: CopilotCursorPosition = input.getCursorPosition();

  input.executeOperation({
    kind: 'snapshot',
    operationType: 'copilot_batch_edit',
    meta: { refresh: 'full' },
    operation: (targetWasm) => {
      let deferred = false;
      if (typeof targetWasm.beginDeferredPagination === 'function') {
        targetWasm.beginDeferredPagination(1);
        deferred = true;
      }
      try {
        let pos: CopilotCursorPosition = input.getCursorPosition();
        const fieldCache: FieldCheckCache = {};
        for (const step of params.steps) {
          if (step.kind === 'replace_paragraphs') {
            const table = buildFlatParagraphTable(targetWasm);
            const ordered = step.replacements.slice().sort(compareDesc);
            for (const item of ordered) {
              const target = coordAt(table, item.index);
              if (!target) {
                throw new Error(`문단 번호(${item.index + 1})가 문서 범위를 벗어났습니다.`);
              }
              const res = replaceSingleParagraphWithLines(
                targetWasm,
                target.section,
                target.paragraph,
                item.text,
                fieldCache,
              );
              pos = { sectionIndex: target.section, paragraphIndex: res.paragraph, charOffset: res.charOffset };
            }
          } else if (step.kind === 'replace_span') {
            const target = requireParagraphCoord(targetWasm, step.index);
            const curLen = targetWasm.getParagraphLength(target.section, target.paragraph);
            const curText = curLen > 0
              ? cleanPlainText(targetWasm.getTextRange(target.section, target.paragraph, 0, curLen))
              : '';
            const firstAt = curText.indexOf(step.search);
            if (firstAt < 0) {
              throw new Error('변경할 대상 구간을 문단에서 찾을 수 없습니다.');
            }
            if (curText.indexOf(step.search, firstAt + 1) >= 0) {
              throw new Error('동일한 문구가 여러 번 나타나 바꿀 위치를 특정할 수 없습니다.');
            }
            const parsedReplace = parseRichText(step.replace, '치환 텍스트');
            const replaceLines = parsedReplace.lines;
            const replacement = replaceLines[0]?.text ?? '';
            if (replaceLines.length > 1) {
              assertEditableParagraph(targetWasm, target.section, target.paragraph, curLen, fieldCache);
              const charStart = codePointIndexOfUtf16(curText, firstAt);
              const charCount = codePointLength(step.search);
              const markupPresent = isRichMarkup(step.replace);
              const first = replaceLines[0] ?? { text: '', runs: [] };
              const res = targetWasm.replaceText(target.section, target.paragraph, charStart, charCount, first.text);
              if (!replaceOk(res)) throw new Error('문단 부분 교체에 실패했습니다.');
              applyRichRunsToParagraph(
                targetWasm,
                target.section,
                target.paragraph,
                charStart,
                first.runs,
                codePointLength(first.text),
                markupPresent,
              );
              const splitAt = charStart + codePointLength(first.text);
              targetWasm.splitParagraph(target.section, target.paragraph, splitAt);
              let tailPara = target.paragraph + 1;
              for (let i = 1; i < replaceLines.length; i += 1) {
                const line = replaceLines[i] ?? { text: '', runs: [] };
                if (line.text.length > 0) {
                  targetWasm.insertText(target.section, tailPara, 0, line.text);
                }
                applyRichRunsToParagraph(
                  targetWasm,
                  target.section,
                  tailPara,
                  0,
                  line.runs,
                  codePointLength(line.text),
                  markupPresent,
                );
                if (i < replaceLines.length - 1) {
                  targetWasm.splitParagraph(target.section, tailPara, codePointLength(line.text));
                  tailPara += 1;
                }
              }
              pos = {
                sectionIndex: target.section,
                paragraphIndex: tailPara,
                charOffset: targetWasm.getParagraphLength(target.section, tailPara),
              };
            } else {
              const nextText = curText.slice(0, firstAt) + replacement + curText.slice(firstAt + step.search.length);
              if (nextText.length > COPILOT_MAX_PARAGRAPH_CHARS) {
                throw new Error(`치환 후 문단 길이가 ${COPILOT_MAX_PARAGRAPH_CHARS}자를 초과했습니다.`);
              }
              if (typeof targetWasm.applyCharFormat === 'function') {
                assertEditableParagraph(targetWasm, target.section, target.paragraph, curLen, fieldCache);
                const charStart = codePointIndexOfUtf16(curText, firstAt);
                const charCount = codePointLength(step.search);
                const res = targetWasm.replaceText(target.section, target.paragraph, charStart, charCount, replacement);
                if (!replaceOk(res)) throw new Error('문단 부분 교체에 실패했습니다.');
                applyRichRunsToParagraph(
                  targetWasm,
                  target.section,
                  target.paragraph,
                  charStart,
                  replaceLines[0].runs,
                  codePointLength(replacement),
                  isRichMarkup(step.replace),
                );
                pos = {
                  sectionIndex: target.section,
                  paragraphIndex: target.paragraph,
                  charOffset: charStart + codePointLength(replacement),
                };
              } else {
                const res = replaceSingleParagraphWithLines(targetWasm, target.section, target.paragraph, nextText, fieldCache);
                pos = { sectionIndex: target.section, paragraphIndex: res.paragraph, charOffset: res.charOffset };
              }
            }
          } else if (step.kind === 'replace_range') {
            pos = applyRangeReplaceStep(targetWasm, step.startIndex, step.endIndex, step.texts, fieldCache);
          } else if (step.kind === 'insert_after') {
            pos = applyInsertAfterStep(targetWasm, step.index, step.texts);
          } else if (step.kind === 'append') {
            pos = applyAppendStep(targetWasm, step.texts);
          } else if (step.kind === 'format_span') {
            pos = applyFormatSpanStep(targetWasm, step);
          } else if (step.kind === 'format_paragraph') {
            pos = applyFormatParagraphStep(targetWasm, step);
          } else if (step.kind === 'table_create') {
            pos = createTableStep(targetWasm, step);
          } else if (step.kind === 'table_replace_cell') {
            pos = applyTableReplaceCellStep(targetWasm, step);
          } else if (step.kind === 'table_format_cell') {
            pos = applyTableFormatCellStep(targetWasm, step);
          } else if (step.kind === 'table_structure') {
            pos = applyTableStructureStep(targetWasm, step);
          } else if (step.kind === 'table_patch_rows') {
            pos = applyTablePatchRowsSync(targetWasm, step);
          } else if (step.kind === 'replace_blocks' || step.kind === 'append_blocks') {
            pos = applyBlocksStep(targetWasm, step, fieldCache);
          }
          // Edits can shift paragraph indexes or fields, so the next step reads the field list again.
          fieldCache.index = undefined;
        }
        if (deferred && typeof targetWasm.flushDeferredPagination === 'function') {
          targetWasm.flushDeferredPagination();
          deferred = false;
        }
        finalPos = pos;
        return pos;
      } catch (err) {
        if (deferred && typeof targetWasm.cancelDeferredPagination === 'function') {
          try { targetWasm.cancelDeferredPagination(); } catch { /* snapshot rollback restores wasm state */ }
        }
        throw err;
      }
    },
  });

  const afterTable = buildFlatParagraphTable(wasm);
  const globalIndex = globalIndexOfPos(finalPos, afterTable.sectionOffsets, afterTable.total);
  const located = coordAt(afterTable, globalIndex);
  const coord = located ?? { index: 0, section: 0, paragraph: 0 };
  const coordLength = located
    ? wasm.getParagraphLength(coord.section, coord.paragraph)
    : (wasm.getSectionCount() > 0 && wasm.getParagraphCount(0) > 0 ? wasm.getParagraphLength(0, 0) : 0);

  // Clear any pre-existing selection (e.g. from focusTarget before apply) and collapse caret onto finalPos,
  // falling back to the clamped valid paragraph start if finalPos became invalid after range deletion.
  if (typeof input.moveCursorTo === 'function' && !input.moveCursorTo(finalPos)) {
    input.moveCursorTo({ sectionIndex: coord.section, paragraphIndex: coord.paragraph, charOffset: 0 });
  }

  return {
    ok: true,
    documentGeneration: docGen(wasm),
    pageCountBefore,
    pageCountAfter: wasm.pageCount,
    totalParagraphsAfter: afterTable.total,
    focusTarget: {
      kind: 'body_paragraph',
      section: coord.section,
      paragraph: coord.paragraph,
      charOffset: 0,
      length: coordLength,
      globalIndex: coord.index,
    },
  };
}

/**
 * Async edit executor that routes `table_patch_rows` directly to native `wasm.patchTableRowsAsync`
 * (single atomic Rust transaction bypassing the 256-cell cache) while delegating all other steps
 * to `applyCopilotEdits`.
 */
export async function applyCopilotEditsAsync(
  wasm: CopilotWasmSource,
  input: CopilotInputBridge | null,
  params: ApplyCopilotEditsParams,
): Promise<ApplyCopilotEditsResult> {
  if (!input) {
    throw new Error('편집기가 아직 준비되지 않았습니다.');
  }
  if (
    params.expectedDocumentGeneration !== undefined
    && wasm.documentGeneration !== params.expectedDocumentGeneration
  ) {
    throw new Error('미리보기 생성 이후 문서가 변경되어 적용을 중단했습니다.');
  }
  const hasNativePatch = typeof wasm.patchTableRowsAsync === 'function';
  const hasExtendedAsyncSteps = params.steps.some(
    (s) => s.kind === 'suggest_redline' || s.kind === 'add_comment' || s.kind === 'fill_template_fields',
  );
  const allTablePatchRows = hasNativePatch && params.steps.every((s) => s.kind === 'table_patch_rows');
  if (!allTablePatchRows && !hasExtendedAsyncSteps) {
    if (!hasNativePatch || !params.steps.some((s) => s.kind === 'table_patch_rows')) {
      return applyCopilotEdits(wasm, input, params);
    }
  }

  const pageCountBefore = wasm.pageCount;
  let lastCoord: FlatParagraphCoord = { index: 0, section: 0, paragraph: 0 };
  let lastGen = wasm.documentGeneration;
  let expectedGen = params.expectedDocumentGeneration;

  for (const step of params.steps) {
    if (step.kind === 'table_patch_rows' && typeof wasm.patchTableRowsAsync === 'function') {
      const target = requireParagraphCoord(wasm, step.index);
      const res = await wasm.patchTableRowsAsync({
        section: target.section,
        para: target.paragraph,
        tableIndex: step.controlIndex,
        controlIndex: step.controlIndex,
        rows: step.rows,
        preserveMultiPageLayout: step.preserveMultiPageLayout !== false,
        ...(step.treatAsChar !== undefined ? { treatAsChar: step.treatAsChar } : {}),
        ...(step.repeatHeader !== undefined ? { repeatHeader: step.repeatHeader } : {}),
        ...(step.pageBreak !== undefined ? { pageBreak: step.pageBreak } : {}),
        ...(expectedGen !== undefined ? { expectedDocumentGeneration: expectedGen } : {}),
      });
      lastCoord = target;
      lastGen = typeof res.documentGeneration === 'number' ? res.documentGeneration : wasm.documentGeneration;
      expectedGen = undefined;
    } else if (step.kind === 'suggest_redline') {
      const target = requireParagraphCoord(wasm, step.paragraphIndex);
      const res = await suggestRedlineAsync(wasm, input, {
        paragraphIndex: step.paragraphIndex,
        targetSpan: step.targetSpan,
        replacement: step.replacement,
        ...(step.rationaleComment !== undefined ? { rationaleComment: step.rationaleComment } : {}),
        ...(step.author !== undefined ? { author: step.author } : {}),
        ...(expectedGen !== undefined ? { expectedDocumentGeneration: expectedGen } : {}),
      });
      lastCoord = target;
      lastGen = res.documentGeneration;
      expectedGen = undefined;
    } else if (step.kind === 'add_comment') {
      const target = requireParagraphCoord(wasm, step.paragraphIndex);
      const res = addComment(wasm, {
        paragraphIndex: step.paragraphIndex,
        targetSpan: step.targetSpan,
        text: step.text,
        ...(step.author !== undefined ? { author: step.author } : {}),
        ...(expectedGen !== undefined ? { expectedDocumentGeneration: expectedGen } : {}),
      });
      lastCoord = target;
      lastGen = res.documentGeneration;
      expectedGen = undefined;
    } else if (step.kind === 'fill_template_fields') {
      const res = fillTemplateFields(wasm, input, {
        fields: step.fields,
        ...(expectedGen !== undefined ? { expectedDocumentGeneration: expectedGen } : {}),
      });
      lastGen = res.documentGeneration;
      expectedGen = undefined;
    } else {
      const sub = applyCopilotEdits(wasm, input, {
        ...(expectedGen !== undefined ? { expectedDocumentGeneration: expectedGen } : {}),
        steps: [step],
      });
      lastCoord = {
        index: sub.focusTarget.globalIndex,
        section: sub.focusTarget.section,
        paragraph: sub.focusTarget.paragraph,
      };
      lastGen = sub.documentGeneration;
      expectedGen = undefined;
    }
  }

  const afterTable = buildFlatParagraphTable(wasm);
  const coordLength = afterTable.total > 0 && lastCoord.section < wasm.getSectionCount()
    ? wasm.getParagraphLength(lastCoord.section, lastCoord.paragraph)
    : 0;
  if (typeof input.moveCursorTo === 'function') {
    input.moveCursorTo({ sectionIndex: lastCoord.section, paragraphIndex: lastCoord.paragraph, charOffset: 0 });
  }
  return {
    ok: true,
    documentGeneration: lastGen,
    pageCountBefore,
    pageCountAfter: wasm.pageCount,
    totalParagraphsAfter: afterTable.total,
    focusTarget: {
      kind: 'body_paragraph',
      section: lastCoord.section,
      paragraph: lastCoord.paragraph,
      charOffset: 0,
      length: coordLength,
      globalIndex: lastCoord.index,
    },
  };
}

export interface PreviewCopilotTextParams {
  index: number;
  charOffset: number;
  deleteCount: number;
  text: string;
  expectedDocumentGeneration?: number;
  render?: boolean;
}

export interface PreviewCopilotTextResult {
  ok: true;
  appliedLength: number;
  cursorOffset: number;
}

function codePointLength(str: string): number {
  let count = 0;
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) i += 1;
    }
    count += 1;
  }
  return count;
}

export function parsePreviewCopilotTextParams(raw: Record<string, unknown>): PreviewCopilotTextParams {
  assertOnlyKeys(
    raw,
    ['index', 'charOffset', 'deleteCount', 'text', 'expectedDocumentGeneration', 'render'],
    'previewCopilotText params',
  );
  const index = asNonNegativeSafeInt(raw.index, 'index');
  const charOffset = asNonNegativeSafeInt(raw.charOffset, 'charOffset');
  const deleteCount = asNonNegativeSafeInt(raw.deleteCount, 'deleteCount');
  if (typeof raw.text !== 'string') {
    throw new Error('text must be a string');
  }
  const text = cleanPlainText(raw.text).replace(/\n/g, ' ');
  if (codePointLength(text) > COPILOT_MAX_PARAGRAPH_CHARS) {
    throw new Error(`미리보기 텍스트 길이가 ${COPILOT_MAX_PARAGRAPH_CHARS}자를 초과했습니다.`);
  }
  const expectedDocumentGeneration = raw.expectedDocumentGeneration === undefined
    ? undefined
    : asNonNegativeSafeInt(raw.expectedDocumentGeneration, 'expectedDocumentGeneration');
  if (raw.render !== undefined && typeof raw.render !== 'boolean') {
    throw new Error('render must be a boolean');
  }
  return {
    index,
    charOffset,
    deleteCount,
    text,
    ...(expectedDocumentGeneration !== undefined ? { expectedDocumentGeneration } : {}),
    ...(raw.render !== undefined ? { render: raw.render } : {}),
  };
}

/**
 * Ephemeral single-paragraph text update for Copilot character-by-character typing preview.
 * Writes directly to WASM without creating an undo snapshot; the caller restores before the atomic commit.
 */
export function previewCopilotText(
  wasm: CopilotWasmSource,
  input: CopilotInputBridge | null,
  params: PreviewCopilotTextParams,
): PreviewCopilotTextResult {
  if (
    params.expectedDocumentGeneration !== undefined
    && docGen(wasm) !== params.expectedDocumentGeneration
  ) {
    throw new Error('문서가 변경되어 미리보기를 적용할 수 없습니다.');
  }
  const c = requireParagraphCoord(wasm, params.index);
  const cLength = wasm.getParagraphLength(c.section, c.paragraph);
  assertEditableParagraph(wasm, c.section, c.paragraph, cLength);
  if (params.charOffset > cLength || params.charOffset + params.deleteCount > cLength) {
    throw new Error('미리보기 문자 오프셋이 문단 범위를 벗어났습니다.');
  }
  const insertedChars = codePointLength(params.text);
  const nextLength = cLength - params.deleteCount + insertedChars;
  if (nextLength > COPILOT_MAX_PARAGRAPH_CHARS) {
    throw new Error(`미리보기 후 문단 길이가 ${COPILOT_MAX_PARAGRAPH_CHARS}자를 초과했습니다.`);
  }
  const res = wasm.replaceText(c.section, c.paragraph, params.charOffset, params.deleteCount, params.text);
  if (!replaceOk(res)) {
    throw new Error('문단 미리보기 치환에 실패했습니다.');
  }
  const appliedLength = typeof res.newLength === 'number' && Number.isSafeInteger(res.newLength) && res.newLength >= 0
    ? res.newLength
    : insertedChars;
  const cursorOffset = params.charOffset + appliedLength;
  if (params.render !== false && typeof input?.moveCursorTo === 'function') {
    input.moveCursorTo({ sectionIndex: c.section, paragraphIndex: c.paragraph, charOffset: cursorOffset });
  }
  return {
    ok: true,
    appliedLength,
    cursorOffset,
  };
}

/** The caret box in the editor's viewport coordinates. `visible` is false while the editor shows no caret (no paste, no change of the document). */
export interface CaretRect {
  visible: boolean;
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The caret element (`.caret`) the editor draws; only what the Document interface needs of the page. */
export interface CaretHost {
  querySelector(selector: string): { getBoundingClientRect(): { left: number; top: number; width: number; height: number }; style?: { display?: string } } | null;
}

/**
 * Read only. The shell's Copilot pointer asks where the caret is after it moved the editor to a paragraph, so the pointer can go there.
 * Numbers that are not finite or a box without size read as "not visible".
 */
export function readCaretRect(root: CaretHost): CaretRect {
  const hidden: CaretRect = { visible: false, left: 0, top: 0, width: 0, height: 0 };
  const caret = root.querySelector('.caret');
  if (!caret || caret.style?.display === 'none') return hidden;
  const { left, top, width, height } = caret.getBoundingClientRect();
  if (![left, top, width, height].every(Number.isFinite) || height <= 0) return hidden;
  return { visible: true, left, top, width, height };
}

export interface CopilotToggleRelay {
  add(listener: (event: { schemaVersion: 1; reason: typeof SHELL_COPILOT_TOGGLE_REASON }) => void): () => void;
  toggle(): void;
}

export function createCopilotToggleRelay(): CopilotToggleRelay {
  const listeners = new Set<(event: { schemaVersion: 1; reason: typeof SHELL_COPILOT_TOGGLE_REASON }) => void>();
  return {
    add(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    toggle() {
      const payload = { schemaVersion: 1 as const, reason: SHELL_COPILOT_TOGGLE_REASON };
      for (const listener of listeners) listener(payload);
    },
  };
}

export interface CopilotActionEvent {
  schemaVersion: 1;
  reason: typeof SHELL_COPILOT_ACTION_REASON;
  action: CopilotContextActionId;
  sectionIndex?: number;
  paragraphIndex?: number;
  charOffset?: number;
}

export interface CopilotActionRelay {
  add(listener: (event: CopilotActionEvent) => void): () => void;
  emit(action: CopilotContextActionId, start?: HwpSelectionStart): void;
}

export function createCopilotActionRelay(): CopilotActionRelay {
  const listeners = new Set<(event: CopilotActionEvent) => void>();
  return {
    add(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    emit(action, start) {
      const payload: CopilotActionEvent = {
        schemaVersion: 1,
        reason: SHELL_COPILOT_ACTION_REASON,
        action,
        ...(start !== undefined ? {
          sectionIndex: start.sectionIndex,
          paragraphIndex: start.paragraphIndex,
          charOffset: start.charOffset,
        } : {}),
      };
      for (const listener of listeners) listener(payload);
    },
  };
}

function hasDisallowedXmlControlChars(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (
      (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d)
      || (code >= 0x7f && code <= 0x9f)
      || code === 0xfffe
      || code === 0xffff
    ) {
      return true;
    }
  }
  return false;
}

function parseOptionalAuthor(raw: unknown, label: string): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string') throw new Error(`${label} must be a string`);
  const trimmed = raw.trim();
  if (trimmed.length === 0) return undefined;
  if (utf8ByteLength(trimmed) > COPILOT_MAX_AUTHOR_BYTES || hasDisallowedXmlControlChars(trimmed)) {
    throw new Error(`${label} is invalid or exceeds ${COPILOT_MAX_AUTHOR_BYTES} bytes`);
  }
  return trimmed;
}

function findUniqueSpanUtf16(paragraphText: string, targetSpan: string): number {
  const firstAt = paragraphText.indexOf(targetSpan);
  if (firstAt < 0) {
    throw new Error('대상 문구(targetSpan)를 문단에서 찾을 수 없습니다.');
  }
  if (paragraphText.indexOf(targetSpan, firstAt + 1) >= 0) {
    throw new Error('대상 문구(targetSpan)가 문단에 여러 번 나타나 위치를 특정할 수 없습니다.');
  }
  return firstAt;
}

export function parseSuggestRedlineParams(raw: Record<string, unknown>): SuggestRedlineParams {
  assertOnlyKeys(
    raw,
    ['paragraphIndex', 'index', 'targetSpan', 'replacement', 'rationaleComment', 'author', 'expectedDocumentGeneration'],
    'suggestRedline params',
  );
  const rawIdx = raw.paragraphIndex !== undefined ? raw.paragraphIndex : raw.index;
  const paragraphIndex = asNonNegativeSafeInt(rawIdx, 'paragraphIndex');
  if (typeof raw.targetSpan !== 'string') throw new Error('targetSpan must be a string');
  if (typeof raw.replacement !== 'string') throw new Error('replacement must be a string');
  if (raw.targetSpan.trim().length === 0 || utf8ByteLength(raw.targetSpan) > COPILOT_MAX_REDLINE_SPAN_BYTES || hasDisallowedXmlControlChars(raw.targetSpan)) {
    throw new Error('targetSpan is empty or exceeds size limit');
  }
  if (utf8ByteLength(raw.replacement) > COPILOT_MAX_REDLINE_REPLACEMENT_BYTES || hasDisallowedXmlControlChars(raw.replacement)) {
    throw new Error('replacement exceeds size limit or contains invalid control characters');
  }
  let rationaleComment: string | undefined;
  if (raw.rationaleComment !== undefined && raw.rationaleComment !== null) {
    if (typeof raw.rationaleComment !== 'string') throw new Error('rationaleComment must be a string');
    const trimmed = raw.rationaleComment.trim();
    if (trimmed.length > 0) {
      if (utf8ByteLength(trimmed) > COPILOT_MAX_COMMENT_BYTES || hasDisallowedXmlControlChars(trimmed)) {
        throw new Error('rationaleComment exceeds size limit or contains invalid control characters');
      }
      rationaleComment = trimmed;
    }
  }
  const author = parseOptionalAuthor(raw.author, 'author');
  const expectedDocumentGeneration = raw.expectedDocumentGeneration === undefined
    ? undefined
    : asNonNegativeSafeInt(raw.expectedDocumentGeneration, 'expectedDocumentGeneration');
  return {
    paragraphIndex,
    targetSpan: raw.targetSpan,
    replacement: raw.replacement,
    ...(rationaleComment !== undefined ? { rationaleComment } : {}),
    ...(author !== undefined ? { author } : {}),
    ...(expectedDocumentGeneration !== undefined ? { expectedDocumentGeneration } : {}),
  };
}

function nextTrackChangeRevisionId(existing: Array<Record<string, unknown>>): number {
  let maxId = 0;
  for (const item of existing) {
    const id = item.id;
    if (typeof id === 'number' && Number.isSafeInteger(id) && id > maxId) {
      maxId = id;
    }
  }
  return maxId + 1;
}

/**
 * Applies a non-destructive Copilot redline proposal (`doc.suggest_redline`) on an HWP/HWPX
 * paragraph at any valid index (including past 2047) using native track-change revisions and
 * optional rationale memo.
 */
export async function suggestRedlineAsync(
  wasm: CopilotWasmSource,
  input: CopilotInputBridge | null,
  params: SuggestRedlineParams,
): Promise<SuggestRedlineResult> {
  if (
    params.expectedDocumentGeneration !== undefined
    && wasm.documentGeneration !== params.expectedDocumentGeneration
  ) {
    throw new Error('documentGeneration mismatch');
  }
  if (typeof wasm.insertTrackChangeAsync !== 'function') {
    throw new Error('이 HWP 편집기 인스턴스는 변경 추적 제안을 지원하지 않습니다.');
  }
  const target = requireParagraphCoord(wasm, params.paragraphIndex);
  const paraLen = wasm.getParagraphLength(target.section, target.paragraph);
  const paraText = paraLen > 0
    ? cleanPlainText(wasm.getTextRange(target.section, target.paragraph, 0, Math.min(paraLen, COPILOT_MAX_PARAGRAPH_CHARS)))
    : '';
  const matchUtf16 = findUniqueSpanUtf16(paraText, params.targetSpan);
  const charStart = codePointIndexOfUtf16(paraText, matchUtf16);
  const charEnd = charStart + codePointLength(params.targetSpan);

  const author = params.author ?? DEFAULT_COPILOT_AUTHOR;
  const existing = typeof wasm.listTrackChangesAsync === 'function' ? await wasm.listTrackChangesAsync() : [];
  if (
    params.expectedDocumentGeneration !== undefined
    && wasm.documentGeneration !== params.expectedDocumentGeneration
  ) {
    throw new Error('documentGeneration mismatch');
  }
  const deleteRevisionId = nextTrackChangeRevisionId(existing);
  await wasm.insertTrackChangeAsync(target.section, target.paragraph, deleteRevisionId, 'delete', author, params.targetSpan);

  let insertRevisionId: number | null = null;
  if (params.replacement.length > 0) {
    insertRevisionId = deleteRevisionId + 1;
    try {
      await wasm.insertTrackChangeAsync(target.section, target.paragraph, insertRevisionId, 'insert', author, params.replacement);
    } catch (insertErr) {
      // Atomic rollback: remove the preceding delete revision so no half-redline remains.
      try {
        if (typeof wasm.resolveTrackChangeAsync === 'function') {
          await wasm.resolveTrackChangeAsync(deleteRevisionId, false);
        } else if (typeof wasm.undo === 'function') {
          wasm.undo();
        }
      } catch {
        // Preserve original insert error if rollback itself fails.
      }
      throw insertErr;
    }
  }

  let commentId: number | null = null;
  if (params.rationaleComment !== undefined && typeof wasm.insertMemo === 'function') {
    try {
      const memoRaw = wasm.insertMemo(
        { section: target.section, para: target.paragraph, cellPath: [] },
        charStart,
        charEnd,
        author,
        params.rationaleComment,
      );
      const memoParsed = parseWasmJson(memoRaw, isRecord, 'insertMemo');
      if (memoParsed.ok === true && typeof memoParsed.id === 'number' && Number.isSafeInteger(memoParsed.id)) {
        commentId = memoParsed.id;
      }
    } catch (memoErr) {
      // Atomic rollback of track changes if rationale memo insertion throws.
      try {
        if (typeof wasm.resolveTrackChangeAsync === 'function') {
          if (insertRevisionId !== null) await wasm.resolveTrackChangeAsync(insertRevisionId, false);
          await wasm.resolveTrackChangeAsync(deleteRevisionId, false);
        } else if (typeof wasm.undo === 'function') {
          if (insertRevisionId !== null) wasm.undo();
          wasm.undo();
        }
      } catch {
        // Preserve original memo error.
      }
      throw memoErr;
    }
  }

  if (typeof input?.moveCursorTo === 'function') {
    input.moveCursorTo({ sectionIndex: target.section, paragraphIndex: target.paragraph, charOffset: charStart });
  }

  return {
    ok: true,
    documentGeneration: wasm.documentGeneration,
    paragraphIndex: params.paragraphIndex,
    deleteRevisionId,
    insertRevisionId,
    commentId,
  };
}

export function parseAddCommentParams(raw: Record<string, unknown>): AddCommentParams {
  assertOnlyKeys(
    raw,
    ['paragraphIndex', 'index', 'targetSpan', 'text', 'author', 'expectedDocumentGeneration'],
    'addComment params',
  );
  const rawIdx = raw.paragraphIndex !== undefined ? raw.paragraphIndex : raw.index;
  const paragraphIndex = asNonNegativeSafeInt(rawIdx, 'paragraphIndex');
  if (typeof raw.targetSpan !== 'string') throw new Error('targetSpan must be a string');
  if (typeof raw.text !== 'string') throw new Error('text must be a string');
  if (raw.targetSpan.trim().length === 0 || utf8ByteLength(raw.targetSpan) > COPILOT_MAX_REDLINE_SPAN_BYTES || hasDisallowedXmlControlChars(raw.targetSpan)) {
    throw new Error('targetSpan is empty or exceeds size limit');
  }
  const text = raw.text.trim();
  if (text.length === 0 || utf8ByteLength(text) > COPILOT_MAX_COMMENT_BYTES || hasDisallowedXmlControlChars(text)) {
    throw new Error('text is empty or exceeds size limit');
  }
  const author = parseOptionalAuthor(raw.author, 'author');
  const expectedDocumentGeneration = raw.expectedDocumentGeneration === undefined
    ? undefined
    : asNonNegativeSafeInt(raw.expectedDocumentGeneration, 'expectedDocumentGeneration');
  return {
    paragraphIndex,
    targetSpan: raw.targetSpan,
    text,
    ...(author !== undefined ? { author } : {}),
    ...(expectedDocumentGeneration !== undefined ? { expectedDocumentGeneration } : {}),
  };
}

/**
 * Anchors a review memo (`doc.add_comment`) to a unique text span in any valid HWP/HWPX paragraph.
 */
export function addComment(
  wasm: CopilotWasmSource,
  params: AddCommentParams,
): AddCommentResult {
  if (
    params.expectedDocumentGeneration !== undefined
    && wasm.documentGeneration !== params.expectedDocumentGeneration
  ) {
    throw new Error('documentGeneration mismatch');
  }
  if (typeof wasm.insertMemo !== 'function') {
    throw new Error('이 HWP 편집기 인스턴스는 검토 메모 삽입을 지원하지 않습니다.');
  }
  const target = requireParagraphCoord(wasm, params.paragraphIndex);
  const paraLen = wasm.getParagraphLength(target.section, target.paragraph);
  const paraText = paraLen > 0
    ? cleanPlainText(wasm.getTextRange(target.section, target.paragraph, 0, Math.min(paraLen, COPILOT_MAX_PARAGRAPH_CHARS)))
    : '';
  const matchUtf16 = findUniqueSpanUtf16(paraText, params.targetSpan);
  const charStart = codePointIndexOfUtf16(paraText, matchUtf16);
  const charEnd = charStart + codePointLength(params.targetSpan);

  const author = params.author ?? DEFAULT_COPILOT_AUTHOR;
  const rawRes = wasm.insertMemo(
    { section: target.section, para: target.paragraph, cellPath: [] },
    charStart,
    charEnd,
    author,
    params.text,
  );
  const parsed = parseWasmJson(rawRes, isRecord, 'insertMemo');
  if (parsed.ok !== true || typeof parsed.id !== 'number' || !Number.isSafeInteger(parsed.id)) {
    const msg = typeof parsed.message === 'string' ? parsed.message : '메모 추가에 실패했습니다.';
    throw new Error(msg);
  }
  return {
    ok: true,
    documentGeneration: wasm.documentGeneration,
    paragraphIndex: params.paragraphIndex,
    commentId: parsed.id,
  };
}

export function parseFillTemplateFieldsParams(raw: Record<string, unknown>): FillTemplateFieldsParams {
  assertOnlyKeys(raw, ['fields', 'expectedDocumentGeneration'], 'fillTemplateFields params');
  const fieldsObj = asRecord(raw.fields, 'fields');
  const entries = Object.entries(fieldsObj);
  if (entries.length === 0 || entries.length > COPILOT_MAX_TEMPLATE_FIELDS) {
    throw new Error(`fields must contain 1..=${COPILOT_MAX_TEMPLATE_FIELDS} entries`);
  }
  const fields: Record<string, string> = Object.create(null) as Record<string, string>;
  let totalBytes = 0;
  for (const [rawKey, rawVal] of entries) {
    const key = rawKey.trim();
    if (
      key.length === 0
      || key === '__proto__'
      || key === 'constructor'
      || key === 'prototype'
      || utf8ByteLength(key) > COPILOT_MAX_TEMPLATE_KEY_BYTES
      || hasDisallowedXmlControlChars(key)
    ) {
      throw new Error(`template field key '${rawKey}' is invalid`);
    }
    if (Object.hasOwn(fields, key)) {
      throw new Error(`duplicate template field key '${key}'`);
    }
    if (typeof rawVal !== 'string') {
      throw new Error(`template field '${key}' value must be a string`);
    }
    if (utf8ByteLength(rawVal) > COPILOT_MAX_TEMPLATE_VALUE_BYTES || hasDisallowedXmlControlChars(rawVal)) {
      throw new Error(`template field '${key}' value exceeds limit or has invalid control characters`);
    }
    totalBytes += utf8ByteLength(key) + utf8ByteLength(rawVal);
    if (totalBytes > COPILOT_MAX_TEMPLATE_TOTAL_BYTES) {
      throw new Error(`template fields exceed total limit (${COPILOT_MAX_TEMPLATE_TOTAL_BYTES} bytes)`);
    }
    fields[key] = rawVal;
  }
  const expectedDocumentGeneration = raw.expectedDocumentGeneration === undefined
    ? undefined
    : asNonNegativeSafeInt(raw.expectedDocumentGeneration, 'expectedDocumentGeneration');
  return {
    fields,
    ...(expectedDocumentGeneration !== undefined ? { expectedDocumentGeneration } : {}),
  };
}

function extractClickHereFieldKey(entry: Record<string, unknown>): string | null {
  const fieldType = typeof entry.fieldType === 'string' ? entry.fieldType.trim() : '';
  const command = typeof entry.command === 'string' ? entry.command.trim() : '';
  const name = typeof entry.name === 'string' ? entry.name.trim() : '';
  const isClickHere = fieldType.toUpperCase() === 'CLICK_HERE'
    || fieldType.toLowerCase() === 'click_here'
    || command.startsWith('CLICK_HERE');
  if (!isClickHere) return null;
  if (name.length > 0) return name;
  if (command.startsWith('CLICK_HERE')) {
    const rest = command.slice('CLICK_HERE'.length).trim();
    if (rest.length > 0) return rest;
  }
  return null;
}

function replaceMustacheSinglePass(
  text: string,
  fieldMap: ReadonlyMap<string, string>,
  location: string,
  diffs: TemplateFieldFillDiff[],
): { text: string; changed: boolean } {
  let out = '';
  let pos = 0;
  let changed = false;
  while (pos < text.length) {
    const open = text.indexOf('{{', pos);
    if (open < 0) break;
    const innerStart = open + 2;
    const close = text.indexOf('}}', innerStart);
    if (close < 0) break;
    const inner = text.slice(innerStart, close);
    const nested = inner.indexOf('{{');
    if (nested >= 0) {
      out += text.slice(pos, innerStart + nested);
      pos = innerStart + nested;
      continue;
    }
    const key = inner.trim();
    if (key.length > 0 && !key.includes('\n') && !key.includes('\r') && fieldMap.has(key)) {
      const replacement = fieldMap.get(key) ?? '';
      out += text.slice(pos, open);
      out += replacement;
      diffs.push({
        location,
        fieldKey: key,
        matchKind: 'placeholder',
        before: text.slice(open, close + 2),
        after: replacement,
      });
      pos = close + 2;
      changed = true;
    } else {
      out += text.slice(pos, close + 2);
      pos = close + 2;
    }
  }
  if (!changed) return { text, changed: false };
  out += text.slice(pos);
  return { text: out, changed: true };
}

/**
 * Deterministically fills HWPX `CLICK_HERE` fields and `{{key}}` placeholders across body
 * paragraphs in a single forward pass (replaced text is never re-scanned) inside one undo snapshot.
 */
export function fillTemplateFields(
  wasm: CopilotWasmSource,
  input: CopilotInputBridge | null,
  params: FillTemplateFieldsParams,
): FillTemplateFieldsResult {
  if (!input) {
    throw new Error('편집기가 아직 준비되지 않았습니다.');
  }
  if (
    params.expectedDocumentGeneration !== undefined
    && wasm.documentGeneration !== params.expectedDocumentGeneration
  ) {
    throw new Error('documentGeneration mismatch');
  }
  const fieldMap = new Map<string, string>(Object.entries(params.fields));
  const diffs: TemplateFieldFillDiff[] = [];

  input.executeOperation({
    kind: 'snapshot',
    operationType: 'copilot_fill_template_fields',
    meta: { refresh: 'full' },
    operation: (targetWasm) => {
      const clickHereFilledParas = new Set<string>();
      // Pass 1: CLICK_HERE fields from getFieldList().
      if (typeof targetWasm.getFieldList === 'function') {
        let rawList: unknown;
        try {
          rawList = targetWasm.getFieldList();
        } catch {
          rawList = null;
        }
        let parsedList: unknown = rawList;
        if (typeof rawList === 'string') {
          try {
            parsedList = parseWasmJson(rawList, isUnknownArray, 'getFieldList');
          } catch {
            parsedList = null;
          }
        }
        if (Array.isArray(parsedList)) {
          for (const entry of parsedList) {
            if (!isRecord(entry) || entry.cellField === true) continue;
            const rawKey = extractClickHereFieldKey(entry);
            if (!rawKey) continue;
            const strippedKey = rawKey.replace(/^[\s{}]+|[\s{}]+$/g, '');
            const matchedKey = fieldMap.has(rawKey)
              ? rawKey
              : (fieldMap.has(strippedKey) ? strippedKey : null);
            if (!matchedKey) continue;
            const loc = isRecord(entry.location) ? entry.location : entry;
            const sec = typeof loc.sectionIndex === 'number' && Number.isSafeInteger(loc.sectionIndex) && loc.sectionIndex >= 0
              ? loc.sectionIndex
              : 0;
            const paraVal = loc.paraIndex !== undefined ? loc.paraIndex : loc.paragraphIndex;
            if (typeof paraVal !== 'number' || !Number.isSafeInteger(paraVal) || paraVal < 0) continue;
            if (sec >= targetWasm.getSectionCount() || paraVal >= targetWasm.getParagraphCount(sec)) continue;
            const paraLen = targetWasm.getParagraphLength(sec, paraVal);
            const curText = paraLen > 0
              ? cleanPlainText(targetWasm.getTextRange(sec, paraVal, 0, Math.min(paraLen, COPILOT_MAX_PARAGRAPH_CHARS)))
              : '';
            const startOffset = typeof entry.startOffset === 'number' && Number.isSafeInteger(entry.startOffset) && entry.startOffset >= 0
              ? Math.min(entry.startOffset, paraLen)
              : 0;
            const spanLen = typeof entry.length === 'number' && Number.isSafeInteger(entry.length) && entry.length >= 0
              ? Math.min(entry.length, Math.max(0, paraLen - startOffset))
              : paraLen;
            const replacement = fieldMap.get(matchedKey) ?? '';
            const res = targetWasm.replaceText(sec, paraVal, startOffset, spanLen, replacement);
            if (replaceOk(res)) {
              clickHereFilledParas.add(`${sec}:${paraVal}`);
              diffs.push({
                location: `paragraph[${sec}:${paraVal}]`,
                fieldKey: matchedKey,
                matchKind: 'click_here',
                before: curText.slice(startOffset, startOffset + spanLen),
                after: replacement,
              });
            }
          }
        }
      }

      // Pass 2: Single forward pass for {{key}} placeholders across paragraphs not filled in Pass 1.
      const table = buildFlatParagraphTable(targetWasm);
      const scanLimit = Math.min(table.total, COPILOT_MAX_OUTLINE_SCAN_PARAGRAPHS);
      for (let flatIdx = 0; flatIdx < scanLimit; flatIdx += 1) {
        const c = coordAt(table, flatIdx);
        if (!c) break;
        if (clickHereFilledParas.has(`${c.section}:${c.paragraph}`)) continue;
        if (paragraphHasInlineControls(targetWasm, c.section, c.paragraph)) continue;
        const paraLen = targetWasm.getParagraphLength(c.section, c.paragraph);
        if (paraLen <= 0 || paraLen > COPILOT_MAX_PARAGRAPH_CHARS) continue;
        const curText = cleanPlainText(targetWasm.getTextRange(c.section, c.paragraph, 0, paraLen));
        if (!curText.includes('{{')) continue;
        const next = replaceMustacheSinglePass(curText, fieldMap, `paragraph[${flatIdx}]`, diffs);
        if (!next.changed) continue;
        if (codePointLength(next.text) > COPILOT_MAX_PARAGRAPH_CHARS) {
          throw new Error(`템플릿 치환 후 문단 길이가 ${COPILOT_MAX_PARAGRAPH_CHARS}자를 초과했습니다.`);
        }
        const res = targetWasm.replaceText(c.section, c.paragraph, 0, paraLen, next.text);
        if (!replaceOk(res)) {
          throw new Error(`문단(${flatIdx + 1}) 템플릿 채우기에 실패했습니다.`);
        }
      }
      return input.getCursorPosition();
    },
  });

  return {
    ok: true,
    documentGeneration: wasm.documentGeneration,
    filledCount: diffs.length,
    diffs,
  };
}

export function parseListTemplateFieldsParams(raw: Record<string, unknown>): ListTemplateFieldsParams {
  assertOnlyKeys(raw, ['maxFields'], 'listTemplateFields params');
  if (raw.maxFields === undefined || raw.maxFields === null) {
    return {};
  }
  const maxFields = asNonNegativeSafeInt(raw.maxFields, 'maxFields');
  if (maxFields < 1 || maxFields > 256) {
    throw new Error('maxFields must be in 1..=256');
  }
  return { maxFields };
}

/**
 * Lists all HWPX `CLICK_HERE` template fields and `{{key}}` placeholders with their current
 * values and flat paragraph index for interactive preview and `read_hwp_fields`.
 */
export function listTemplateFields(
  wasm: CopilotWasmSource,
  params: ListTemplateFieldsParams = {},
): ListTemplateFieldsResult {
  const maxFields = params.maxFields ?? COPILOT_MAX_TEMPLATE_FIELDS;
  const table = buildFlatParagraphTable(wasm);
  const fields: TemplateFieldEntry[] = [];
  const seen = new Set<string>();
  let truncated = false;

  // Pass 1: CLICK_HERE fields from getFieldList().
  if (typeof wasm.getFieldList === 'function') {
    let rawList: unknown;
    try {
      rawList = wasm.getFieldList();
    } catch {
      rawList = null;
    }
    let parsedList: unknown = rawList;
    if (typeof rawList === 'string') {
      try {
        parsedList = parseWasmJson(rawList, isUnknownArray, 'getFieldList');
      } catch {
        parsedList = null;
      }
    }
    if (Array.isArray(parsedList)) {
      for (const entry of parsedList) {
        if (!isRecord(entry) || entry.cellField === true) continue;
        const name = extractClickHereFieldKey(entry);
        if (!name) continue;
        const loc = isRecord(entry.location) ? entry.location : entry;
        const sec = typeof loc.sectionIndex === 'number' && Number.isSafeInteger(loc.sectionIndex) && loc.sectionIndex >= 0
          ? loc.sectionIndex
          : 0;
        const paraVal = loc.paraIndex !== undefined ? loc.paraIndex : loc.paragraphIndex;
        if (typeof paraVal !== 'number' || !Number.isSafeInteger(paraVal) || paraVal < 0) continue;
        if (sec >= wasm.getSectionCount() || paraVal >= wasm.getParagraphCount(sec)) continue;
        const flatIndex = (table.sectionOffsets[sec] ?? 0) + paraVal;
        const paraLen = wasm.getParagraphLength(sec, paraVal);
        const curText = paraLen > 0
          ? cleanPlainText(wasm.getTextRange(sec, paraVal, 0, Math.min(paraLen, COPILOT_MAX_PARAGRAPH_CHARS)))
          : '';
        const startOffset = typeof entry.startOffset === 'number' && Number.isSafeInteger(entry.startOffset) && entry.startOffset >= 0
          ? Math.min(entry.startOffset, curText.length)
          : 0;
        const spanLen = typeof entry.length === 'number' && Number.isSafeInteger(entry.length) && entry.length >= 0
          ? Math.min(entry.length, Math.max(0, curText.length - startOffset))
          : curText.length;
        const currentValue = curText.slice(startOffset, startOffset + spanLen);
        const dedupKey = `click:${flatIndex}:${name}`;
        if (seen.has(dedupKey)) continue;
        if (fields.length >= maxFields) {
          truncated = true;
          break;
        }
        seen.add(dedupKey);
        fields.push({
          name,
          currentValue,
          paragraphIndex: flatIndex,
          matchKind: 'click_here',
        });
      }
    }
  }

  // Pass 2: {{key}} mustache placeholders in body paragraphs.
  const scanLimit = Math.min(table.total, COPILOT_MAX_OUTLINE_SCAN_PARAGRAPHS);
  for (let flatIdx = 0; flatIdx < scanLimit && !truncated; flatIdx += 1) {
    const c = coordAt(table, flatIdx);
    if (!c) break;
    const paraLen = wasm.getParagraphLength(c.section, c.paragraph);
    if (paraLen <= 0 || paraLen > COPILOT_MAX_PARAGRAPH_CHARS) continue;
    const text = cleanPlainText(wasm.getTextRange(c.section, c.paragraph, 0, paraLen));
    if (!text.includes('{{')) continue;
    let pos = 0;
    while (pos < text.length) {
      const open = text.indexOf('{{', pos);
      if (open < 0) break;
      const close = text.indexOf('}}', open + 2);
      if (close < 0) break;
      const key = text.slice(open + 2, close).trim();
      pos = close + 2;
      if (key.length === 0 || key.includes('\n') || key.includes('\r') || key.includes('{{')) continue;
      const dedupKey = `mustache:${flatIdx}:${key}`;
      if (seen.has(dedupKey)) continue;
      if (fields.length >= maxFields) {
        truncated = true;
        break;
      }
      seen.add(dedupKey);
      fields.push({
        name: key,
        currentValue: text.slice(open, close + 2),
        paragraphIndex: flatIdx,
        matchKind: 'placeholder',
      });
    }
  }

  return {
    ok: true,
    documentGeneration: wasm.documentGeneration,
    fields,
    truncated,
  };
}

export function parseHighlightTargetParams(raw: Record<string, unknown>): HighlightTargetParams {
  assertOnlyKeys(
    raw,
    ['paragraphIndex', 'index', 'startOffset', 'endOffset', 'label', 'kind', 'autoScroll'],
    'highlightTarget params',
  );
  const rawIdx = raw.paragraphIndex !== undefined ? raw.paragraphIndex : raw.index;
  const paragraphIndex = asNonNegativeSafeInt(rawIdx, 'paragraphIndex');
  const startOffset = raw.startOffset === undefined
    ? undefined
    : asNonNegativeSafeInt(raw.startOffset, 'startOffset');
  const endOffset = raw.endOffset === undefined
    ? undefined
    : asNonNegativeSafeInt(raw.endOffset, 'endOffset');
  if (startOffset !== undefined && endOffset !== undefined && endOffset < startOffset) {
    throw new Error('endOffset must be >= startOffset');
  }
  let label: string | undefined;
  if (raw.label !== undefined && raw.label !== null) {
    if (typeof raw.label !== 'string') throw new Error('label must be a string');
    const trimmed = raw.label.trim();
    if (trimmed.length > 0) {
      if (utf8ByteLength(trimmed) > COPILOT_MAX_HIGHLIGHT_LABEL_BYTES || hasDisallowedXmlControlChars(trimmed)) {
        throw new Error(`label exceeds ${COPILOT_MAX_HIGHLIGHT_LABEL_BYTES} bytes or has invalid control characters`);
      }
      label = trimmed;
    }
  }
  let kind: HighlightKind | undefined;
  if (raw.kind !== undefined && raw.kind !== null) {
    if (raw.kind !== 'read' && raw.kind !== 'edit' && raw.kind !== 'verify') {
      throw new Error("kind must be 'read', 'edit', or 'verify'");
    }
    kind = raw.kind;
  }
  let autoScroll: boolean | undefined;
  if (raw.autoScroll !== undefined && raw.autoScroll !== null) {
    if (typeof raw.autoScroll !== 'boolean') {
      throw new Error('autoScroll must be a boolean');
    }
    autoScroll = raw.autoScroll;
  }
  return {
    paragraphIndex,
    ...(startOffset !== undefined ? { startOffset } : {}),
    ...(endOffset !== undefined ? { endOffset } : {}),
    ...(label !== undefined ? { label } : {}),
    ...(kind !== undefined ? { kind } : {}),
    ...(autoScroll !== undefined ? { autoScroll } : {}),
  };
}

const HIGHLIGHT_KIND_TOKENS: Record<HighlightKind, { border: string; bg: string; pillBg: string }> = {
  read: {
    border: 'var(--eo-copilot-hl-read-border, var(--accent-color, #1473e6))',
    bg: 'var(--eo-copilot-hl-read-bg, var(--accent-subtle, rgba(20, 115, 230, 0.10)))',
    pillBg: 'var(--eo-copilot-hl-read-pill, var(--accent-color, #1473e6))',
  },
  edit: {
    border: 'var(--eo-copilot-hl-edit-border, var(--status-warning-color, #d97706))',
    bg: 'var(--eo-copilot-hl-edit-bg, rgba(217, 119, 6, 0.12))',
    pillBg: 'var(--eo-copilot-hl-edit-pill, var(--status-warning-color, #d97706))',
  },
  verify: {
    border: 'var(--eo-copilot-hl-verify-border, var(--status-positive-color, #12805c))',
    bg: 'var(--eo-copilot-hl-verify-bg, rgba(18, 128, 92, 0.12))',
    pillBg: 'var(--eo-copilot-hl-verify-pill, var(--status-positive-color, #12805c))',
  },
};

/**
 * Lightweight non-destructive in-iframe highlight overlay for live AI telemetry cursor/read radar.
 * Renders a subtle border box (never overwriting body text) plus a separate floating label pill
 * positioned above the highlight box. Never mutates document model, undo history, or `documentGeneration`.
 */
export function createHighlightController(host: HighlightHost): HighlightController {
  let activeOverlay: HighlightOverlayElement | null = null;
  let activePill: HighlightOverlayElement | null = null;

  const clearHighlight = (): ClearHighlightResult => {
    let cleared = false;
    if (activeOverlay) {
      activeOverlay.remove();
      activeOverlay = null;
      cleared = true;
    }
    if (activePill) {
      activePill.remove();
      activePill = null;
      cleared = true;
    }
    const staleBox = host.container?.querySelector('[data-eo-copilot-highlight="1"]') ?? null;
    if (staleBox) {
      staleBox.remove();
      cleared = true;
    }
    const stalePill = host.container?.querySelector('[data-eo-copilot-highlight-pill="1"]') ?? null;
    if (stalePill) {
      stalePill.remove();
      cleared = true;
    }
    return { ok: true, cleared };
  };

  const highlightTarget = (
    wasm: CopilotWasmSource,
    params: HighlightTargetParams,
  ): HighlightTargetResult => {
    const coord = requireParagraphCoord(wasm, params.paragraphIndex);
    clearHighlight();
    if (params.autoScroll === true && typeof host.scrollToParagraph === 'function') {
      host.scrollToParagraph(coord.section, coord.paragraph);
    }
    const rect = host.getParagraphRect(coord.section, coord.paragraph, params.startOffset, params.endOffset);
    if (!rect.visible || !host.container || ![rect.left, rect.top, rect.width, rect.height].every(Number.isFinite)) {
      return {
        ok: true,
        visible: false,
        paragraphIndex: params.paragraphIndex,
        section: coord.section,
        paragraph: coord.paragraph,
      };
    }
    const kind: HighlightKind = params.kind ?? 'read';
    const palette = HIGHLIGHT_KIND_TOKENS[kind];
    const boxLeft = Math.max(0, Math.round(rect.left));
    const boxTop = Math.max(0, Math.round(rect.top));

    const el = host.createElement('div');
    el.setAttribute('data-eo-copilot-highlight', '1');
    el.setAttribute('data-eo-copilot-highlight-kind', kind);
    el.setAttribute('aria-hidden', 'true');
    el.style.position = 'absolute';
    el.style.pointerEvents = 'none';
    el.style.left = `${boxLeft}px`;
    el.style.top = `${boxTop}px`;
    el.style.width = `${Math.max(24, Math.round(rect.width))}px`;
    el.style.height = `${Math.max(16, Math.round(rect.height))}px`;
    el.style.zIndex = '40';
    el.style.borderRadius = '3px';
    el.style.boxSizing = 'border-box';
    el.style.border = `1.5px solid ${palette.border}`;
    el.style.backgroundColor = palette.bg;
    el.style.transition = 'top 140ms ease-out, left 140ms ease-out, width 140ms ease-out, height 140ms ease-out';
    host.container.appendChild(el);
    activeOverlay = el;

    if (params.label) {
      el.setAttribute('data-eo-copilot-highlight-label', params.label);
      const pill = host.createElement('div');
      pill.setAttribute('data-eo-copilot-highlight-pill', '1');
      pill.setAttribute('data-eo-copilot-highlight-kind', kind);
      pill.setAttribute('aria-hidden', 'true');
      pill.textContent = params.label;
      pill.style.position = 'absolute';
      pill.style.pointerEvents = 'none';
      pill.style.left = `${boxLeft}px`;
      pill.style.top = `${Math.max(0, boxTop - 22)}px`;
      pill.style.zIndex = '41';
      pill.style.borderRadius = '4px';
      pill.style.padding = '1px 6px';
      pill.style.fontSize = '11px';
      pill.style.lineHeight = '16px';
      pill.style.fontWeight = '600';
      pill.style.color = '#ffffff';
      pill.style.backgroundColor = palette.pillBg;
      pill.style.whiteSpace = 'nowrap';
      pill.style.boxShadow = '0 1px 3px rgba(0, 0, 0, 0.16)';
      host.container.appendChild(pill);
      activePill = pill;
    }

    return {
      ok: true,
      visible: true,
      paragraphIndex: params.paragraphIndex,
      section: coord.section,
      paragraph: coord.paragraph,
    };
  };

  return { highlightTarget, clearHighlight };
}
