// ConsorsOffice: hwp2x v0.5.4 WASM bridge for apps/hwp-studio.
// Replaces the legacy rhwp bridge while preserving the full WasmBridge and TypedWasmDoc surface
// consumed by CanvasView, PageRenderer, InputHandler, Toolbar, Ruler, embed RPCs, and commands.

import init, { HwpDocument } from '@wasm/hwp2x.js';
import * as wasmExports from '@wasm/hwp2x.js';
import { blake3 } from '@noble/hashes/blake3.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { substituteCssFontFamily } from '@/core/font-substitution';
import { isRecord, parseWasmJson } from './wasm-boundary.ts';
import type { FileSystemFileHandleLike } from '@/command/file-system-access';
import type {
  BookmarkInfo,
  CanvasKitDocumentPreflight,
  CellBbox,
  CellInfo,
  CellPathLike,
  CellProperties,
  CharProperties,
  CharShapeRun,
  ControlPlace,
  CursorRect,
  DeleteFootnoteResult,
  DocumentInfo,
  DocumentPosition,
  EndnoteShapeSettings,
  FieldInfoResult,
  FootnoteAtCursorResult,
  HitTestResult,
  LayerRenderProfile,
  LineInfo,
  MoveVerticalResult,
  NavContextEntry,
  NearestControl,
  NoteEditInfo,
  PageBorderFillSettings,
  PageDef,
  PageInfo,
  PageLayerTree,
  ParaProperties,
  SectionDef,
  SelectionRect,
  TableDimensions,
  TableProperties,
  BodyFootnoteMarkerHit,
} from '@/core/types';
import type { HmlSaveState } from '@/core/hml-save-capability';
import type { HyperlinkContext, HyperlinkTarget } from '@/core/hyperlink';
import type { LinkDestination } from '@/core/link-navigation';
import type { MemoAnchor } from '@/core/memo';
import type { MemoInfo } from '@/core/memo-editor';
import type { BodyParagraphAddress } from '@/core/canvas-metric-session';
import type { EmbedFontDecisionTraceV1 } from '@/core/font-decision-trace';
import type { LocalBodyTextReplaceResult } from '@/core/local-text-replace-result';
import type { TypedWasmDoc } from './wasm-boundary.ts';
import { Hwp2xImageCache, paintHwp2xLayerTree, type Hwp2xLayerTree } from './hwp2x-canvas.ts';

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

const PAGE_NUM_POS_TO_STR: Record<number, string> = {
  0: 'none',
  1: 'top_left',
  2: 'top_center',
  3: 'top_right',
  4: 'bottom_left',
  5: 'bottom_center',
  6: 'bottom_right',
  7: 'outside_top',
  8: 'outside_bottom',
  9: 'inside_top',
  10: 'inside_bottom',
};

const PAGE_NUM_FMT_TO_STR: Record<number, string> = {
  0: 'digit',
  1: 'circled_digit',
  2: 'upper_roman',
  3: 'lower_roman',
  4: 'upper_alpha',
  5: 'lower_alpha',
  6: 'upper_alpha',
  7: 'lower_alpha',
  8: 'hangul_syllable',
  9: 'hangul_syllable',
  10: 'hangul_jamo',
  11: 'hangul_jamo',
  12: 'hangul_syllable',
  13: 'digit',
  14: 'circled_digit',
  15: 'digit',
  16: 'digit',
};

const OUTLINE_NUM_FMT_BY_CODE: Record<number, string> = {
  0: 'digit',
  1: 'circled_digit',
  2: 'upper_roman',
  3: 'lower_roman',
  4: 'upper_alpha',
  5: 'lower_alpha',
  6: 'circled_upper_alpha',
  7: 'hanja',
  8: 'hangul_syllable',
  9: 'circled_hangul_syllable',
  10: 'hangul_jamo',
  11: 'circled_hangul_jamo',
};

const OUTLINE_NUM_FMT_TO_HWP2X: Record<string, string> = {
  Digit: 'digit',
  CircledDigit: 'circled_digit',
  RomanCapital: 'upper_roman',
  RomanSmall: 'lower_roman',
  LatinCapital: 'upper_alpha',
  LatinSmall: 'lower_alpha',
  CircledLatinCapital: 'circled_upper_alpha',
  CircledLatinSmall: 'circled_lower_alpha',
  HangulSyllable: 'hangul_syllable',
  CircledHangulSyllable: 'circled_hangul_syllable',
  HangulJamo: 'hangul_jamo',
  CircledHangulJamo: 'circled_hangul_jamo',
};

const UNSUPPORTED_JSON = JSON.stringify({ ok: false, error: '지원하지 않는 기능입니다.' });

function applyToString(applyTo: number): 'both' | 'even' | 'odd' {
  if (applyTo === 1) return 'even';
  if (applyTo === 2) return 'odd';
  return 'both';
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

const ALIGN_TO_HWP2X: Record<string, string> = {
  left: 'left',
  center: 'center',
  right: 'right',
  justify: 'justify',
  distribute: 'distribute',
  split: 'distribute_space',
  division: 'distribute_space',
  Left: 'left',
  Center: 'center',
  Right: 'right',
  Justify: 'justify',
  Distribute: 'distribute',
  DistributeSpace: 'distribute_space',
};

const ALIGN_TO_CMD_VARIANT: Record<string, string> = {
  left: 'Left',
  center: 'Center',
  right: 'Right',
  justify: 'Justify',
  distribute: 'Distribute',
  split: 'DistributeSpace',
  division: 'DistributeSpace',
};

let canvasFontSubstitutionInstalled = false;

function isHwp3Document(data: Uint8Array): boolean {
  if (data.byteLength < 20) return false;
  const header = 'HWP Document File V3.';
  for (let i = 0; i < header.length; i += 1) {
    if (data[i] !== header.charCodeAt(i)) return false;
  }
  return true;
}

function installCanvasFontSubstitution(): void {
  if (canvasFontSubstitutionInstalled || typeof CanvasRenderingContext2D === 'undefined') return;
  const proto = CanvasRenderingContext2D.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, 'font');
  if (!descriptor?.get || !descriptor.set || descriptor.configurable === false) return;
  Object.defineProperty(proto, 'font', {
    configurable: true,
    enumerable: descriptor.enumerable,
    get() {
      return descriptor.get!.call(this);
    },
    set(value: string) {
      descriptor.set!.call(this, substituteCssFontFamily(String(value)));
    },
  });
  canvasFontSubstitutionInstalled = true;
}

function normalizeLoadError(error: unknown, withPassword: boolean): Error {
  const raw = error instanceof Error ? error.message : String(error);
  if (/PasswordRequired|requires a password|Password-encrypted/i.test(raw)) {
    return new Error('비밀번호가 필요한 암호 문서입니다.');
  }
  if (withPassword && /WrongPassword|password verification failed|corrupt deflate stream|decrypt/i.test(raw)) {
    return new Error('비밀번호가 일치하지 않거나 암호화 데이터가 손상되었습니다.');
  }
  return error instanceof Error ? error : new Error(raw);
}

interface PageNumberRecord {
  position: number;
  format: number;
  dash: boolean;
  startNumber: number;
}

interface StoredSnapshot {
  bytes: Uint8Array;
  sourceFormat: 'hwp' | 'hwpx' | 'hml';
  undoDepth: number;
  timelineId: number;
  pageNumbers: Array<[number, PageNumberRecord]>;
  sectionDefs: Array<[number, SectionDef]>;
  fileName: string;
}

interface Hwp2xInfoJson {
  format?: string;
  version?: string;
  title?: string;
  author?: string;
  section_count?: number;
  paragraph_count?: number;
  table_count?: number;
  equation_count?: number;
  field_count?: number;
  font_names?: string[];
  page_width_mm?: number;
  page_height_mm?: number;
}

function defaultSectionDef(): SectionDef {
  return {
    outlineNumberingId: 1,
    pageNum: 1,
    pageNumType: 0,
    pictureNum: 1,
    tableNum: 1,
    equationNum: 1,
    columnSpacing: 2268,
    defaultTabSpacing: 8000,
    hideHeader: false,
    hideFooter: false,
    hideMasterPage: false,
    hideBorder: false,
    hideFill: false,
    hideEmptyLine: false,
  };
}

function defaultPageDef(widthMm = 210, heightMm = 297): PageDef {
  return {
    width: Math.round(widthMm * MM_TO_HU),
    height: Math.round(heightMm * MM_TO_HU),
    marginLeft: Math.round(30 * MM_TO_HU),
    marginRight: Math.round(30 * MM_TO_HU),
    marginTop: Math.round(20 * MM_TO_HU),
    marginBottom: Math.round(15 * MM_TO_HU),
    marginHeader: Math.round(15 * MM_TO_HU),
    marginFooter: Math.round(15 * MM_TO_HU),
    marginGutter: 0,
    landscape: widthMm > heightMm,
    binding: 0,
  };
}

function defaultCharProperties(): CharProperties {
  return {
    fontSize: 1000,
    bold: false,
    italic: false,
    underline: false,
    underlineType: 'None',
    underlineShape: 0,
    underlineColor: '#000000',
    strikethrough: false,
    strikeShape: 0,
    strikeColor: '#000000',
    textColor: '#000000',
    shadeColor: 'none',
    fontFamily: '함초롬바탕',
    fontId: 0,
    superscript: false,
    subscript: false,
    emboss: false,
    engrave: false,
    outlineType: 0,
    shadowType: 0,
    shadowColor: '#808080',
    shadowOffsetX: 10,
    shadowOffsetY: 10,
    emphasisDot: 0,
    kerning: false,
    ratio: 100,
    spacing: 0,
    relSize: 100,
    offset: 0,
  };
}

function defaultParaProperties(): ParaProperties {
  return {
    alignment: 'justify',
    lineSpacing: 160,
    lineSpacingType: 'Percent',
    indent: 0,
    marginLeft: 0,
    marginRight: 0,
    spacingBefore: 0,
    spacingAfter: 0,
    headType: 'None',
    paraLevel: 0,
    numberingId: 0,
    widowOrphan: false,
    keepWithNext: false,
    keepLines: false,
    pageBreakBefore: false,
  };
}

function normalizeFormatName(raw: string): 'hwp' | 'hwpx' | 'hml' {
  const lower = String(raw || '').toLowerCase();
  if (lower === 'hwpx') return 'hwpx';
  if (lower === 'hml') return 'hml';
  return 'hwp';
}

function isArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function isHwp2xLayerTree(value: unknown): value is Hwp2xLayerTree {
  return isRecord(value) && typeof value.widthPx === 'number' && typeof value.heightPx === 'number' && Array.isArray(value.layers);
}

function isNullableRecord(value: unknown): value is Record<string, unknown> | null {
  return value === null || isRecord(value);
}

function parseWasmRecord(raw: string | undefined | null, label: string): Record<string, unknown> {
  if (typeof raw !== 'string' || raw.length === 0) return {};
  return parseWasmJson(raw, isRecord, label);
}

function parseWasmNullableRecord(raw: string | undefined | null, label: string): Record<string, unknown> | null {
  if (typeof raw !== 'string' || raw.length === 0) return null;
  return parseWasmJson(raw, isNullableRecord, label);
}

function parseWasmArray(raw: string | undefined | null, label: string): unknown[] {
  if (typeof raw !== 'string' || raw.length === 0) return [];
  return parseWasmJson(raw, isArray, label);
}

function numOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function strOr(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value : fallback;
}

function boolOr(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

export class WasmBridge {
  private rawDoc: HwpDocument | null = null;
  /** Exposed TypedWasmDoc facade for `requireWasmDoc` / `tryWasmDoc` / `detachWasmDoc`. */
  private doc: TypedWasmDoc | null = null;
  private initialized = false;
  private _fileName = 'document.hwp';
  private _sourceFormat: 'hwp' | 'hwpx' | 'hml' = 'hwp';
  private _currentFileHandle: FileSystemFileHandleLike | null = null;
  private _requiresPasswordForSave = false;
  private _loadedHwp3 = false;
  private _documentDigest: string | null = null;
  private _documentGeneration = 0;
  private _revision = 0;
  private _undoDepth = 0;
  private _timelineId = 1;
  private _txDepth = 0;
  private _txMutated = false;
  private _canvasFontGeneration = 0;
  private _showControlCodes = false;
  private _showParagraphMarks = false;
  private _showTransparentBorders = false;
  private _clipEnabled = true;
  private _clipboardText = '';
  private _clipboardHtml = '';
  private _hasTableTransposeClipboard = false;
  private _wasmLinearMemory: WebAssembly.Memory | null = null;
  private _caretPos = { section: 0, para: 0, offset: 0 };
  private readonly snapshots = new Map<number, StoredSnapshot>();
  private nextSnapshotId = 1;
  private readonly pageNumberBySection = new Map<number, PageNumberRecord>();
  private readonly sectionDefs = new Map<number, SectionDef>();
  private readonly paraShapePropsById = new Map<number, ParaProperties>();
  private readonly pageTreeCache = new Map<string, Hwp2xLayerTree>();
  private readonly images = new Hwp2xImageCache();
  private _cachedInfo: Hwp2xInfoJson | null = null;
  private _cachedInfoRevision = -1;

  onRecoveryProtectionChanged?: () => void;
  onExternalImagesInjected?: (injected: number) => void;
  onFileNameChanged?: (fileName: string) => void;
  onBeforeExport?: () => void;

  async initialize(): Promise<void> {
    if (this.initialized) return;
    installCanvasFontSubstitution();
    const wasmModule = (await init()) as { memory?: WebAssembly.Memory };
    this._wasmLinearMemory = wasmModule?.memory ?? null;
    this.initialized = true;
  }

  getWasmModuleExports(): object {
    return wasmExports;
  }

  getWasmLinearMemoryBytes(): number | null {
    return this._wasmLinearMemory?.buffer.byteLength ?? null;
  }

  get canvasMetricFontGeneration(): number {
    return this._canvasFontGeneration;
  }

  get hasHostFontLayoutEnvironment(): boolean {
    return false;
  }

  invalidateCanvasMetricFonts(): void {
    this._canvasFontGeneration += 1;
    this.invalidateCaches();
  }

  invalidateCanvasMetrics(): void {
    this.invalidateCaches();
  }

  async prepareCanvasMetrics(
    _backend: string,
    _isCurrent: () => boolean = () => true,
    _editedPage: number | null = null,
    _bodyParagraph?: BodyParagraphAddress,
  ): Promise<boolean> {
    return false;
  }

  releaseCanvasFontResources(): void {
    this.invalidateCaches();
  }

  getHostCanvasFontDiagnostics(): { loaded: number; pending: number; failed: number } {
    return { loaded: 0, pending: 0, failed: 0 };
  }

  prepareOrdinaryTextFont(_data: ArrayBuffer, _faceIndex = 0): ArrayBuffer | null {
    return null;
  }

  withPortableMetrics<T>(operation: () => T): T {
    return operation();
  }

  withPrintJobContext<T>(operation: () => T): T {
    return this.withPortableMetrics(operation);
  }

  private invalidateCaches(): void {
    this._revision += 1;
    this.pageTreeCache.clear();
    this._cachedInfo = null;
    this._cachedInfoRevision = -1;
  }

  private recordNativeMutation(): void {
    if (this._txDepth > 0) {
      this._txMutated = true;
    } else {
      if (this.rawDoc?.canRedo()) {
        this._timelineId += 1;
      }
      this._undoDepth += 1;
    }
    this.invalidateCaches();
  }

  private clearSnapshots(): void {
    this.snapshots.clear();
  }

  private requireRaw(): HwpDocument {
    if (!this.rawDoc) throw new Error('문서가 로드되지 않았습니다.');
    return this.rawDoc;
  }

  private buildDocAdapter(raw: HwpDocument): TypedWasmDoc {
    const bridge = this;
    return {
      free() {
        try {
          raw.free();
        } catch {
          /* ignore double free on trapped handle */
        }
        if (bridge.rawDoc === raw) {
          bridge.rawDoc = null;
        }
      },
      getDocumentInfo() {
        return JSON.stringify(bridge.getDocumentInfo());
      },
      splitSection(section: number, paragraph: number, _charOffset: number) {
        const res = raw.splitSection(section, paragraph);
        bridge.recordNativeMutation();
        const parsed = parseWasmRecord(res, 'splitSection');
        return JSON.stringify({
          ok: parsed.ok === true,
          section: typeof parsed.newSectionIndex === 'number' ? parsed.newSectionIndex : section + 1,
          para: 0,
          charOffset: 0,
        });
      },
      insertColumnDefBreak(section: number, paragraph: number, charOffset: number) {
        const res = raw.insertColumnDefBreak(section, paragraph, charOffset);
        bridge.recordNativeMutation();
        return res;
      },
      getParagraphLength(section: number, paragraph: number) {
        return bridge.getParagraphLength(section, paragraph);
      },
      splitParagraph(section: number, paragraph: number, charOffset: number) {
        raw.executeCommandJson(JSON.stringify({ SplitParagraph: { section, paragraph, char_offset: charOffset } }));
        bridge.recordNativeMutation();
        return JSON.stringify({ ok: true, paraIdx: paragraph + 1, charOffset: 0 });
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
        const overlapInside = Boolean(spec.overlapInsideShape ?? spec.overlapInside ?? spec.overlap ?? false);
        const res = raw.insertCharOverlap(section, paragraph, charOffset, chars, borderShape, innerSizeStep, overlapInside);
        bridge.recordNativeMutation();
        return res;
      },
      insertCharOverlapByPath(section: number, parentParagraph: number, pathJson: string, charOffset: number, json: string) {
        const parsed = parseSingleCellPath(pathJson);
        if (!parsed) return UNSUPPORTED_JSON;
        const spec = parseWasmRecord(json, 'insertCharOverlapByPath');
        const chars = strOr(spec.chars ?? spec.text, '');
        const borderShape = numOr(spec.borderShape ?? spec.shape, 0);
        const innerSizeStep = numOr(spec.innerSizeStep ?? spec.innerSize ?? spec.sizeStep, 0);
        const overlapInside = Boolean(spec.overlapInsideShape ?? spec.overlapInside ?? spec.overlap ?? false);
        const { row, col } = bridge.cellCoordsFromIndex(section, parentParagraph, parsed.controlIndex, parsed.cellIndex);
        const res = raw.insertCharOverlapInCell(
          section,
          parentParagraph,
          parsed.controlIndex,
          row,
          col,
          parsed.cellParaIndex,
          charOffset,
          chars,
          borderShape,
          innerSizeStep,
          overlapInside,
        );
        bridge.recordNativeMutation();
        return res;
      },
      insertDateField(section: number, paragraph: number, charOffset: number, command: string, text: string) {
        const res = raw.insertDateField(section, paragraph, charOffset, command, text);
        bridge.recordNativeMutation();
        return res;
      },
      insertDateFieldInCell(section: number, parentParagraph: number, control: number, cell: number, cellParagraph: number, charOffset: number, isTextbox: boolean, command: string, text: string) {
        if (isTextbox) return UNSUPPORTED_JSON;
        const { row, col } = bridge.cellCoordsFromIndex(section, parentParagraph, control, cell);
        const res = raw.insertDateFieldInCell(section, parentParagraph, control, row, col, cellParagraph, charOffset, command, text);
        bridge.recordNativeMutation();
        return res;
      },
      insertFileNameField(section: number, paragraph: number, charOffset: number, editable: boolean, text: string) {
        const res = raw.insertFileNameField(section, paragraph, charOffset, editable, text);
        bridge.recordNativeMutation();
        return res;
      },
      insertFileNameFieldInCell(section: number, parentParagraph: number, control: number, cell: number, cellParagraph: number, charOffset: number, isTextbox: boolean, editable: boolean, text: string) {
        if (isTextbox) return UNSUPPORTED_JSON;
        const { row, col } = bridge.cellCoordsFromIndex(section, parentParagraph, control, cell);
        const res = raw.insertFileNameFieldInCell(section, parentParagraph, control, row, col, cellParagraph, charOffset, editable, text);
        bridge.recordNativeMutation();
        return res;
      },
      getFieldList() {
        const parsed = parseWasmArray(raw.fieldListJson(), 'fieldListJson');
        const normalized = parsed.map((entry) => {
          if (typeof entry === 'string') {
            return { fieldType: entry === '%dte' ? 'date' : entry === '%pat' ? 'path' : entry, command: entry === '%pat' ? '$F' : '', value: '' };
          }
          return entry;
        });
        return JSON.stringify(normalized);
      },
      setCodeFieldTexts(pairsJson: string) {
        const res = raw.setCodeFieldTexts(pairsJson);
        bridge.recordNativeMutation();
        return res;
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
        // Default outline numbering in DocInfo::standard_hwp_blank() lives at index 0.
        raw.setOutlineNumberingStyle(0, start, JSON.stringify(levelSpecs));
        bridge.recordNativeMutation();
        return 1;
      },
      setSectionDef(section: number, json: string) {
        const patch = parseWasmRecord(json, 'setSectionDef');
        bridge.setSectionDef(section, { ...bridge.getSectionDef(section), ...(patch as Partial<SectionDef>) });
        return JSON.stringify({ ok: true });
      },
      getSectionCount() {
        return raw.sectionCount();
      },
      convertParagraphChars(requestsJson: string) {
        const rawReqs = parseWasmArray(requestsJson, 'convertParagraphChars');
        let changed = 0;
        bridge.runInBatch(() => {
          for (const item of rawReqs) {
            if (!isRecord(item) || typeof item.section !== 'number' || typeof item.para !== 'number' || typeof item.text !== 'string') {
              throw new Error('convertParagraphChars 요청 형식이 올바르지 않습니다.');
            }
            if (Array.isArray(item.cell) && item.cell.length === 3) {
              if (item.textbox === true) {
                throw new Error('글상자 내부 글자 바꾸기는 지원하지 않습니다.');
              }
              const [control, cellIdx, cellPara] = item.cell;
              if (typeof control !== 'number' || typeof cellIdx !== 'number' || typeof cellPara !== 'number') {
                throw new Error('convertParagraphChars 셀 좌표가 올바르지 않습니다.');
              }
              const { row, col } = bridge.cellCoordsFromIndex(item.section, item.para, control, cellIdx);
              raw.convertCellParagraphChars(item.section, item.para, control, row, col, cellPara, item.text);
              bridge.recordNativeMutation();
            } else {
              raw.convertParagraphChars(item.section, item.para, item.text);
              bridge.recordNativeMutation();
            }
            changed += 1;
          }
        });
        return JSON.stringify({ ok: true, changed });
      },
      convertToEditable() {
        const converted = raw.convertToEditable();
        bridge.invalidateCaches();
        return JSON.stringify({ ok: true, converted });
      },
      permuteParagraphs(section: number, start: number, order: Uint32Array) {
        const res = raw.permuteParagraphs(section, start, order);
        bridge.recordNativeMutation();
        return res;
      },
      permuteCellParagraphs(section: number, parentPara: number, control: number, cells: Uint32Array, order: Uint32Array) {
        const coords = Array.from(cells).map((cellIdx) => {
          const { row, col } = bridge.cellCoordsFromIndex(section, parentPara, control, cellIdx);
          return [row, col];
        });
        const res = raw.permuteCellParagraphs(section, parentPara, JSON.stringify(coords), order);
        bridge.recordNativeMutation();
        return res;
      },
      getPageNumberPosition(section: number) {
        const parsed = parseWasmRecord(raw.getPageNumberPositionJson(section), 'getPageNumberPositionJson');
        const position = numOr(parsed.position_code, 0);
        const format = numOr(parsed.format_code, 0);
        const dash = boolOr(parsed.dash, false);
        const exists = position !== 0;
        return JSON.stringify({ ok: true, exists, position: exists ? position : 5, format, dash });
      },
      setPageNumberPosition(section: number, position: number, format: number, dash: boolean) {
        const startNum = bridge.getSectionDef(section).pageNum || 1;
        const res = raw.setPageNumberPositionJson(
          section,
          JSON.stringify({ position, format, start_number: startNum, dash: Boolean(dash) }),
        );
        bridge.pageNumberBySection.set(section, { position, format, dash: Boolean(dash), startNumber: startNum });
        bridge.recordNativeMutation();
        return res;
      },
      getColumnDefAt(sectionIdx: number, paraIdx: number) {
        return raw.getColumnDefAt(sectionIdx, paraIdx);
      },
      setColumnDefAt(sectionIdx: number, paraIdx: number, columnCount: number, columnType: number, sameWidth: number, spacingHu: number) {
        const res = raw.setColumnDefAt(sectionIdx, paraIdx, columnCount, columnType, Boolean(sameWidth), spacingHu);
        bridge.recordNativeMutation();
        return res;
      },
      getOutlineNavigation() {
        return raw.readDocumentOutline(512, 32768);
      },
    };
  }

  private installDocument(
    nextRaw: HwpDocument,
    fileName: string,
    requiresPasswordForSave: boolean,
    digestBytes: Uint8Array | null,
    isHwp3: boolean,
  ): void {
    const prevRaw = this.rawDoc;
    this.rawDoc = nextRaw;
    this.doc = this.buildDocAdapter(nextRaw);
    this._fileName = fileName;
    this._sourceFormat = normalizeFormatName(nextRaw.sourceFormat());
    this._currentFileHandle = null;
    this._requiresPasswordForSave = requiresPasswordForSave;
    this._loadedHwp3 = isHwp3;
    this._documentDigest = digestBytes ? `blake3:${bytesToHex(blake3(digestBytes))}` : null;
    this._documentGeneration += 1;
    this._undoDepth = 0;
    this._timelineId += 1;
    this._txDepth = 0;
    this._txMutated = false;
    this.pageNumberBySection.clear();
    this.sectionDefs.clear();
    this.paraShapePropsById.clear();
    this._caretPos = { section: 0, para: 0, offset: 0 };
    this.clearSnapshots();
    this.images.clear();
    this.invalidateCaches();
    if (prevRaw) {
      try {
        prevRaw.free();
      } catch {
        /* ignore cleanup errors */
      }
    }
    this.onFileNameChanged?.(this._fileName);
  }

  releaseDocument(): void {
    this._documentGeneration += 1;
    this.clearSnapshots();
    this.images.clear();
    this.pageNumberBySection.clear();
    this.sectionDefs.clear();
    this.paraShapePropsById.clear();
    this._caretPos = { section: 0, para: 0, offset: 0 };
    this.invalidateCaches();
    if (this.rawDoc) {
      try {
        this.rawDoc.free();
      } catch {
        /* noop */
      }
      this.rawDoc = null;
    }
    this.doc = null;
    this._currentFileHandle = null;
    this._requiresPasswordForSave = false;
    this._loadedHwp3 = false;
    this._documentDigest = null;
  }

  loadDocument(data: Uint8Array, fileName = 'document.hwp'): DocumentInfo {
    let next: HwpDocument;
    try {
      next = new HwpDocument(data);
    } catch (error) {
      throw normalizeLoadError(error, false);
    }
    try {
      next.convertToEditable();
    } catch {
      /* optional on already-editable docs */
    }
    this.installDocument(next, fileName, false, data, isHwp3Document(data));
    return this.getDocumentInfo();
  }

  loadDocumentWithPassword(data: Uint8Array, password: string, fileName = 'document.hwp'): void {
    let next: HwpDocument;
    try {
      next = HwpDocument.newWithPassword(data, password);
    } catch (error) {
      throw normalizeLoadError(error, true);
    }
    try {
      next.convertToEditable();
    } catch {
      /* optional on already-editable docs */
    }
    this.installDocument(next, fileName, true, data, isHwp3Document(data));
  }

  createNewDocument(): DocumentInfo {
    const next = HwpDocument.createBlank();
    let digestBytes: Uint8Array | null = null;
    try {
      digestBytes = next.exportHwp();
    } catch {
      digestBytes = null;
    }
    this.installDocument(next, '새 문서.hwp', false, digestBytes, false);
    return this.getDocumentInfo();
  }

  hasLoadedDocument(): boolean {
    return this.rawDoc !== null;
  }

  isNewDocument(): boolean {
    return this.rawDoc?.sourceFormat() === 'blank';
  }

  hasPdfImportCapability(): boolean {
    return false;
  }

  hasHmlExportCapability(): boolean {
    return false;
  }

  classifyHyperlinkDestination(uri: string): LinkDestination | null {
    const trimmed = String(uri || '').trim();
    if (!trimmed || /[\x00-\x1f\x7f]/.test(trimmed)) return null;
    if (trimmed.startsWith('#')) return { kind: 'documentAnchor', uri: trimmed };
    if (/^mailto:/i.test(trimmed)) return { kind: 'mail', uri: trimmed };
    if (/^https?:\/\//i.test(trimmed)) {
      try {
        const parsed = new URL(trimmed);
        if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname || parsed.username || parsed.password) {
          return null;
        }
        return { kind: 'web', uri: parsed.href };
      } catch {
        return null;
      }
    }
    // Fail-Closed: reject javascript:, data:, vbscript:, blob:, file:, and all other explicit schemes.
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return null;
    if (trimmed.startsWith('//') || /(?:^|[/\\])\.\.(?:$|[/\\])/.test(trimmed)) return null;
    return { kind: 'relativeFile', uri: trimmed };
  }

  get fileName(): string {
    return this._fileName;
  }

  set fileName(name: string) {
    this._fileName = name;
    this.onFileNameChanged?.(name);
  }

  get documentDigest(): string | null {
    return this._documentDigest;
  }

  get documentGeneration(): number {
    return this._documentGeneration;
  }

  get currentFileHandle(): FileSystemFileHandleLike | null {
    return this._currentFileHandle;
  }

  set currentFileHandle(handle: FileSystemFileHandleLike | null) {
    this._currentFileHandle = handle;
  }

  get requiresPasswordForSave(): boolean {
    return this._requiresPasswordForSave;
  }

  set requiresPasswordForSave(value: boolean) {
    this._requiresPasswordForSave = Boolean(value);
  }

  get recoveryCipher(): null {
    return null;
  }

  setRecoveryCipher(_cipher: unknown): void {
    // No recovery cipher in embed mode.
  }

  borrowDocumentHandle(): TypedWasmDoc | null {
    return this.doc;
  }

  get pageCount(): number {
    return this.rawDoc ? this.rawDoc.pageCount() : 0;
  }

  getSourceFormat(): 'hwp' | 'hwpx' | 'hml' {
    return this.rawDoc ? this._sourceFormat : 'hwp';
  }

  private readInfoJson(): Hwp2xInfoJson {
    if (this._cachedInfo && this._cachedInfoRevision === this._revision) return this._cachedInfo;
    const raw = this.rawDoc;
    if (!raw) return {};
    const parsed = parseWasmRecord(raw.infoJson(), 'infoJson');
    const info: Hwp2xInfoJson = {
      format: typeof parsed.format === 'string' ? parsed.format : undefined,
      version: typeof parsed.version === 'string' ? parsed.version : undefined,
      title: typeof parsed.title === 'string' ? parsed.title : undefined,
      author: typeof parsed.author === 'string' ? parsed.author : undefined,
      section_count: typeof parsed.section_count === 'number' ? parsed.section_count : undefined,
      paragraph_count: typeof parsed.paragraph_count === 'number' ? parsed.paragraph_count : undefined,
      table_count: typeof parsed.table_count === 'number' ? parsed.table_count : undefined,
      equation_count: typeof parsed.equation_count === 'number' ? parsed.equation_count : undefined,
      field_count: typeof parsed.field_count === 'number' ? parsed.field_count : undefined,
      font_names: Array.isArray(parsed.font_names) ? parsed.font_names.filter((f): f is string => typeof f === 'string') : undefined,
      page_width_mm: typeof parsed.page_width_mm === 'number' ? parsed.page_width_mm : undefined,
      page_height_mm: typeof parsed.page_height_mm === 'number' ? parsed.page_height_mm : undefined,
    };
    this._cachedInfo = info;
    this._cachedInfoRevision = this._revision;
    return info;
  }

  getDocumentInfo(): DocumentInfo {
    const raw = this.requireRaw();
    const info = this.readInfoJson();
    return {
      version: info.version || '5.1.0.1',
      sectionCount: raw.sectionCount(),
      pageCount: raw.pageCount(),
      encrypted: this._requiresPasswordForSave || raw.isPasswordProtected(),
      hwp3Variant: this._loadedHwp3 || raw.sourceFormat() === 'hwp3',
      fallbackFont: '함초롬바탕',
      fontsUsed: Array.isArray(info.font_names) ? info.font_names : ['함초롬바탕', '함초롬돋움'],
      fontSubstitutions: [],
    };
  }

  getDocumentFontCandidates(): string[] {
    return this.getDocumentInfo().fontsUsed;
  }

  getHmlOpenMetadata(): HmlOpenMetadata | null {
    return null;
  }

  getHmlSaveState(): HmlSaveState {
    return { sourceFormat: this.getSourceFormat(), hmlSavable: false, blockers: [] };
  }

  getSectionCount(): number {
    return this.rawDoc ? this.rawDoc.sectionCount() : 0;
  }

  getParagraphCount(sectionIndex: number): number {
    return this.rawDoc ? this.rawDoc.paragraphCount(sectionIndex) : 0;
  }

  private readBodyTextStrippingNoteMarkers(sectionIndex: number, paraIndex: number): string {
    const raw = this.rawDoc;
    if (!raw) return '';
    const rawLen = raw.paragraphLength(sectionIndex, paraIndex);
    if (rawLen <= 0) return '';
    const full = raw.getTextRange(sectionIndex, paraIndex, 0, rawLen);
    if (!full.includes('[')) return full;
    const controls = parseWasmArray(raw.getParagraphControlsJson(sectionIndex, paraIndex), 'getParagraphControlsJson');
    const noteMarkers = controls
      .filter((c): c is Record<string, unknown> => isRecord(c) && (c.kind === 'footnote' || c.kind === 'endnote') && typeof c.char_offset === 'number')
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

  getParagraphLength(sectionIndex: number, paraIndex: number): number {
    if (!this.rawDoc) return 0;
    const rawLen = this.rawDoc.paragraphLength(sectionIndex, paraIndex);
    if (rawLen <= 0) return 0;
    const full = this.rawDoc.getTextRange(sectionIndex, paraIndex, 0, rawLen);
    if (!full.includes('[')) return rawLen;
    return [...this.readBodyTextStrippingNoteMarkers(sectionIndex, paraIndex)].length;
  }

  getLogicalLength(sectionIndex: number, paraIndex: number): number {
    return this.getParagraphLength(sectionIndex, paraIndex);
  }

  logicalToTextOffset(_sectionIndex: number, _paraIndex: number, logical: number): number {
    return logical;
  }

  textToLogicalOffset(_sectionIndex: number, _paraIndex: number, textOffset: number): number {
    return textOffset;
  }

  textOffsetAtCaret(_sectionIndex: number, _paraIndex: number, offset: number): number {
    return offset;
  }

  hasBodyInlineCaretSlots(_sectionIndex: number, _paraIndex: number): boolean {
    return false;
  }

  getTextRange(sectionIndex: number, paraIndex: number, offset: number, count: number): string {
    if (!this.rawDoc || count <= 0) return '';
    const rawLen = this.rawDoc.paragraphLength(sectionIndex, paraIndex);
    if (rawLen <= 0) return '';
    const full = this.rawDoc.getTextRange(sectionIndex, paraIndex, 0, rawLen);
    if (!full.includes('[')) {
      return this.rawDoc.getTextRange(sectionIndex, paraIndex, offset, count);
    }
    const clean = this.readBodyTextStrippingNoteMarkers(sectionIndex, paraIndex);
    return [...clean].slice(offset, offset + count).join('');
  }

  getControlTextPositions(sectionIndex: number, paraIndex: number): number[] {
    if (!this.rawDoc) return [];
    const controls = parseWasmArray(this.rawDoc.getParagraphControlsJson(sectionIndex, paraIndex), 'getParagraphControlsJson');
    const offsets: number[] = [];
    for (const c of controls) {
      if (isRecord(c) && c.kind !== 'tab' && typeof c.char_offset === 'number') {
        offsets.push(c.char_offset);
      }
    }
    return offsets;
  }

  private getHwp2xLayerTree(pageIndex: number): Hwp2xLayerTree {
    const key = `${this._documentGeneration}:${this._revision}:${pageIndex}`;
    const cached = this.pageTreeCache.get(key);
    if (cached) return cached;
    const raw = this.requireRaw();
    const rawTree = raw.getPageLayerTree(pageIndex);
    const tree = parseWasmJson(rawTree, isHwp2xLayerTree, 'getPageLayerTree');
    if (this.pageTreeCache.size > 64) this.pageTreeCache.clear();
    this.pageTreeCache.set(key, tree);
    return tree;
  }

  getPageInfo(pageIndex: number): PageInfo {
    const tree = this.getHwp2xLayerTree(pageIndex);
    const width = tree.widthPx || DEFAULT_PAGE_WIDTH_PX;
    const height = tree.heightPx || DEFAULT_PAGE_HEIGHT_PX;
    return {
      pageIndex,
      pageNumber: pageIndex + 1,
      width,
      height,
      sectionIndex: 0,
      marginLeft: DEFAULT_MARGIN_SIDE_PX,
      marginRight: DEFAULT_MARGIN_SIDE_PX,
      marginTop: DEFAULT_MARGIN_TOP_PX,
      marginBottom: DEFAULT_MARGIN_BOTTOM_PX,
      marginHeader: DEFAULT_MARGIN_HF_PX,
      marginFooter: DEFAULT_MARGIN_HF_PX,
      bodyLeft: DEFAULT_MARGIN_SIDE_PX,
      bodyRight: Math.max(DEFAULT_MARGIN_SIDE_PX + 100, width - DEFAULT_MARGIN_SIDE_PX),
    };
  }

  getAllPageInfo(): PageInfo[] {
    const count = this.pageCount;
    return Array.from({ length: count }, (_, index) => this.getPageInfo(index));
  }

  getPageDef(_sectionIndex = 0): PageDef {
    const info = this.readInfoJson();
    return defaultPageDef(info.page_width_mm ?? 210, info.page_height_mm ?? 297);
  }

  setPageDef(sectionIndex: number, def: Partial<PageDef>): void {
    const raw = this.requireRaw();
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
    raw.executeCommandJson(JSON.stringify({ SetPageSetup: cmd }));
    this.invalidateCaches();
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

  getSectionDef(sectionIndex = 0): SectionDef {
    return this.sectionDefs.get(sectionIndex) ?? defaultSectionDef();
  }

  setSectionDef(sectionIndex: number, def: Partial<SectionDef>): void {
    const raw = this.requireRaw();
    const next: SectionDef = { ...this.getSectionDef(sectionIndex), ...def };
    this.sectionDefs.set(sectionIndex, next);
    raw.setSectionDefJson(sectionIndex, JSON.stringify(def));
    this.recordNativeMutation();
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
      attr: 0,
      basis: 'page',
      spacingLeft: 0,
      spacingRight: 0,
      spacingTop: 0,
      spacingBottom: 0,
      borderFillId: 0,
      headerInside: false,
      footerInside: false,
      fillArea: 'page',
      hideBorder: true,
      hideFill: true,
      borderLeft: { type: 0, width: 0, color: '#000000' },
      borderRight: { type: 0, width: 0, color: '#000000' },
      borderTop: { type: 0, width: 0, color: '#000000' },
      borderBottom: { type: 0, width: 0, color: '#000000' },
      fillType: 'none',
      fillColor: '#ffffff',
      patternColor: '#000000',
      patternType: 0,
      applyPage: 'all',
    };
  }

  setPageBorderFill(_sectionIndex: number, _settings: Partial<PageBorderFillSettings>): void {
    this.invalidateCaches();
  }

  // ── Rendering (Canvas2D & SVG) ───────────────────────────────────────────

  getPageLayerTree(pageIndex: number, profile: LayerRenderProfile = 'screen'): string {
    return JSON.stringify(this.getPageLayerTreeObject(pageIndex, profile));
  }

  getPageControlLayout(_pageIndex: number): { controls: never[] } {
    return { controls: [] };
  }

  getPageFlowImageOps(_pageIndex: number): string | null {
    return null;
  }

  getPageFootnoteInfo(_pageIndex: number): string {
    return '[]';
  }

  getPageOverlayImages(_pageIndex: number): string {
    return '[]';
  }

  getPageSourceImageKeys(_pageIndex: number): string {
    return '[]';
  }

  getScreenPageChanges(_previousRevision: string): null {
    return null;
  }

  getPageOfPosition(sectionIndex: number, paraIndex: number): { ok: boolean; page?: number } {
    if (!this.rawDoc) return { ok: false };
    const rect = this.getCursorRect(sectionIndex, paraIndex, 0);
    return { ok: true, page: rect?.pageIndex ?? 0 };
  }

  getPositionOfPage(pageIndex: number): { ok: boolean; section?: number; paragraph?: number; charOffset?: number } {
    if (!this.rawDoc) return { ok: false };
    const hit = this.hitTest(pageIndex, 0, 0);
    if (hit) {
      return { ok: true, section: hit.sectionIndex, paragraph: hit.paragraphIndex, charOffset: hit.charOffset };
    }
    return { ok: true, section: 0, paragraph: 0, charOffset: 0 };
  }

  getParaPropertiesInFootnote(): ParaProperties {
    return defaultParaProperties();
  }

  getParaPropertiesInHf(): ParaProperties {
    return defaultParaProperties();
  }

  runInBatch<T>(fn: () => T): T {
    const raw = this.rawDoc;
    if (!raw) return fn();
    const outer = this._txDepth === 0;
    if (outer) {
      raw.beginTransaction('batch');
      this._txMutated = false;
    }
    this._txDepth += 1;
    try {
      const result = fn();
      this._txDepth -= 1;
      if (outer) {
        raw.commitTransaction();
        if (this._txMutated) {
          this._txMutated = false;
          this._undoDepth += 1;
        }
        this.invalidateCaches();
      }
      return result;
    } catch (error) {
      this._txDepth = Math.max(0, this._txDepth - 1);
      if (outer) {
        this._txMutated = false;
        try {
          raw.rollbackTransaction();
        } catch {
          /* ignore rollback failure */
        }
        this.invalidateCaches();
      }
      throw error;
    }
  }

  getPageLayerTreeObject(pageIndex: number, profile: LayerRenderProfile = 'screen', _opts?: unknown): PageLayerTree {
    const tree = this.getHwp2xLayerTree(pageIndex);
    return {
      schemaVersion: 1,
      unit: 'px',
      profile,
      pageWidth: tree.widthPx,
      pageHeight: tree.heightPx,
      root: {
        kind: 'group',
        id: `page-${tree.pageIndex}`,
        children: [],
      },
    };
  }

  renderPageToCanvasFiltered(
    pageIndex: number,
    canvas: HTMLCanvasElement,
    renderScale: number,
    filter?: string,
    _profile?: LayerRenderProfile,
  ): void {
    if (!this.rawDoc) return;
    const tree = this.getHwp2xLayerTree(pageIndex);
    paintHwp2xLayerTree(tree, canvas, renderScale, filter, this.images, () => {
      paintHwp2xLayerTree(tree, canvas, renderScale, filter, this.images);
    });
  }

  renderPageToCanvas(pageIndex: number, canvas: HTMLCanvasElement, renderScale: number): void {
    this.renderPageToCanvasFiltered(pageIndex, canvas, renderScale, 'all', 'screen');
  }

  renderPagePatchToCanvasFiltered(
    pageIndex: number,
    canvas: HTMLCanvasElement,
    renderScale: number,
    filter?: string,
    profile?: LayerRenderProfile,
  ): void {
    this.renderPageToCanvasFiltered(pageIndex, canvas, renderScale, filter, profile);
  }

  private normalizeSvgTextRuns(svg: string): string {
    // Trim redundant trailing whitespace on standalone list/outline prefix <text> nodes when
    // immediately followed by a separately positioned <text> node, and split dash-wrapped page
    // number <text> nodes into separate dash/number/dash <text> spans matching the print SVG schema.
    let out = svg.replace(
      /(<text\b[^>]*>)([^<\s][^<]*?)[ \t]+(<\/text>)(\s*<text\b)/g,
      '$1$2$3$4',
    );
    out = out.replace(
      /<text([^>]*)>-\s+([^<\s]+)\s+-<\/text>/g,
      '<text$1>-</text><text$1>$2</text><text$1>-</text>',
    );
    return out;
  }

  renderPageSvg(pageIndex: number): string {
    return this.normalizeSvgTextRuns(this.requireRaw().renderPageSvg(pageIndex, false));
  }

  renderPageSvgWithProfile(pageIndex: number, profile: LayerRenderProfile): string {
    const hwp2xProfile = profile === 'print' ? 'print' : 'screen';
    return this.normalizeSvgTextRuns(this.requireRaw().renderPageSvgWithProfile(pageIndex, hwp2xProfile));
  }

  getCanvasKitDocumentPreflight(mode: 'default' | 'compat' = 'default', profile: LayerRenderProfile = 'screen'): CanvasKitDocumentPreflight {
    return {
      schemaVersion: 1,
      mode,
      profile,
      status: 'ineligible',
      eligible: false,
      complete: true,
      pageCount: this.pageCount,
      scannedPages: 0,
      scannedWorkUnits: 0,
      limits: { maxPages: 0, maxWorkUnits: 0, maxBlockers: 0, maxRequiredFontFamilies: 0 },
      summary: {
        totalItems: 0,
        directItems: 0,
        directRequiredItems: 0,
        compatOverlayItems: 0,
        textFallbackItems: 0,
        unsupportedItems: 0,
        hiddenOverlayViolations: 0,
      },
      blockers: [],
      requiredFontFamilies: [],
      capabilityDigest: 'hwp2x-canvas2d',
    };
  }

  getFontDecisionTrace(pageIndex: number, _maxCharacters: number): EmbedFontDecisionTraceV1 {
    return {
      schemaVersion: 1,
      status: 'canvas2d-only',
      pageIndex,
      records: [],
      backendSummary: {},
      reasons: [],
      layoutHash: { algorithm: 'sha256', value: null },
      normalizedHash: { algorithm: 'sha256', value: null },
    };
  }

  getShowControlCodes(): boolean { return this._showControlCodes; }
  setShowControlCodes(value: boolean): void { this._showControlCodes = Boolean(value); }
  getShowParagraphMarks(): boolean { return this._showParagraphMarks; }
  setShowParagraphMarks(value: boolean): void { this._showParagraphMarks = Boolean(value); }
  getShowTransparentBorders(): boolean { return this._showTransparentBorders; }
  setShowTransparentBorders(value: boolean): void { this._showTransparentBorders = Boolean(value); }
  setClipEnabled(value: boolean): void { this._clipEnabled = Boolean(value); }

  // ── Caret, Selection, Hit-Test ───────────────────────────────────────────

  setCaretPosition(section: number, para: number, offset: number): void {
    this._caretPos = { section, para, offset };
  }

  getCaretPosition(): DocumentPosition {
    return {
      sectionIndex: this._caretPos.section,
      paragraphIndex: this._caretPos.para,
      charOffset: this._caretPos.offset,
    };
  }

  getCursorRect(sectionIndex: number, paraIndex: number, charOffset: number): CursorRect | null {
    const raw = this.rawDoc;
    if (!raw) return null;
    const rawJson = raw.getCaretRect(sectionIndex, paraIndex, charOffset);
    const parsed = parseWasmNullableRecord(rawJson, 'getCaretRect');
    if (parsed && typeof parsed.x === 'number' && typeof parsed.y === 'number') {
      return {
        pageIndex: numOr(parsed.pageIdx, 0),
        x: parsed.x,
        y: parsed.y,
        height: typeof parsed.height === 'number' && parsed.height > 0 ? parsed.height : 18,
      };
    }
    const geom = raw.caretGeometry(sectionIndex, paraIndex, charOffset);
    const parsedGeom = parseWasmNullableRecord(geom, 'caretGeometry');
    if (parsedGeom && typeof parsedGeom.x === 'number' && typeof parsedGeom.y === 'number') {
      return {
        pageIndex: numOr(parsedGeom.pageIdx, 0),
        x: parsedGeom.x,
        y: parsedGeom.y,
        height: typeof parsedGeom.height === 'number' && parsedGeom.height > 0 ? parsedGeom.height : 18,
      };
    }
    // Fallback to debugBox for empty paragraphs so caret is visible on blank documents.
    const count = raw.pageCount();
    const targetPrefix = `s${sectionIndex}:pi=${paraIndex}`;
    for (let pageIdx = 0; pageIdx < count; pageIdx += 1) {
      const tree = this.getHwp2xLayerTree(pageIdx);
      const hit = tree.debugOps?.find((op) => typeof op.label === 'string' && op.label.startsWith(targetPrefix));
      if (hit && typeof hit.x === 'number' && typeof hit.y === 'number') {
        return {
          pageIndex: pageIdx,
          x: hit.x,
          y: hit.y,
          height: hit.height && hit.height > 0 ? hit.height : 18,
        };
      }
    }
    return { pageIndex: 0, x: DEFAULT_MARGIN_SIDE_PX, y: DEFAULT_MARGIN_TOP_PX + DEFAULT_MARGIN_HF_PX, height: 18 };
  }

  getCursorRectOnLine(sec: number, para: number, offset: number, _lineHint?: number): CursorRect | null {
    return this.getCursorRect(sec, para, offset);
  }

  getCursorRectInCell(sec: number, parentPara: number, ctrl: number, cell: number, _cellPara: number, offset: number): CursorRect | null {
    const bboxes = this.getTableCellBboxes(sec, parentPara, ctrl);
    const box = bboxes.find((b) => b.cellIdx === cell);
    if (box) {
      return {
        pageIndex: box.pageIndex,
        x: box.x + Math.min(Math.max(0, box.w - 4), offset * 7),
        y: box.y + 2,
        height: Math.max(12, Math.min(18, box.h - 2)),
      };
    }
    return null;
  }

  getCursorRectByPath(sec: number, parentPara: number, pathJson: string, offset: number): CursorRect | null {
    const parsed = parseSingleCellPath(pathJson);
    if (!parsed) return null;
    return this.getCursorRectInCell(sec, parentPara, parsed.controlIndex, parsed.cellIndex, parsed.cellParaIndex, offset);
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

  getCursorRectInHeaderFooter(sec: number, isHeader: boolean, _applyTo: number, _hfPara: number, offset: number): CursorRect | null {
    return {
      pageIndex: 0,
      x: DEFAULT_MARGIN_SIDE_PX + offset * 7,
      y: isHeader ? DEFAULT_MARGIN_TOP_PX : DEFAULT_PAGE_HEIGHT_PX - DEFAULT_MARGIN_BOTTOM_PX - DEFAULT_MARGIN_HF_PX,
      height: 16,
    };
  }

  hitTest(pageIndex: number, x: number, y: number): HitTestResult {
    const raw = this.rawDoc;
    if (!raw) return { sectionIndex: 0, paragraphIndex: 0, charOffset: 0 };
    // Check table cell bboxes on this page first so clicks inside a table enter the exact cell.
    const secCount = raw.sectionCount();
    for (let s = 0; s < secCount; s += 1) {
      const pCount = raw.paragraphCount(s);
      for (let p = 0; p < pCount; p += 1) {
        const controls = parseWasmArray(raw.getParagraphControlsJson(s, p), 'getParagraphControlsJson');
        let tableIdx = 0;
        for (const ctrl of controls) {
          if (!isRecord(ctrl) || ctrl.kind !== 'table') continue;
          const bboxes = this.getTableCellBboxesAtPage(s, p, tableIdx, pageIndex);
          for (const box of bboxes) {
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
          tableIdx += 1;
        }
      }
    }
    const hitJson = raw.hitTestPoint(pageIndex, x, y);
    const parsed = parseWasmNullableRecord(hitJson, 'hitTestPoint');
    if (parsed) {
      return {
        sectionIndex: numOr(parsed.section, 0),
        paragraphIndex: numOr(parsed.paragraph, 0),
        charOffset: numOr(parsed.charOffset, 0),
      };
    }
    return { sectionIndex: 0, paragraphIndex: 0, charOffset: 0 };
  }

  hitTestBodyFootnoteMarker(_pageIndex: number, _x: number, _y: number): BodyFootnoteMarkerHit {
    return { hit: false };
  }

  hitTestFootnote(_pageIndex: number, _x: number, _y: number): { hit: false } { return { hit: false }; }
  hitTestInFootnote(_pageIndex: number, _x: number, _y: number): { hit: false } { return { hit: false }; }
  hitTestHeaderFooter(_pageIndex: number, _x: number, _y: number): { hit: false } { return { hit: false }; }
  hitTestInHeaderFooter(_pageIndex: number, _x: number, _y: number): { hit: false } { return { hit: false }; }
  hitTestInHeaderFooterTarget(_pageIndex: number, _x: number, _y: number): { hit: false } { return { hit: false }; }

  getSelectionRects(
    sectionIndex: number,
    startPara: number,
    startOffset: number,
    endPara: number,
    endOffset: number,
  ): SelectionRect[] {
    const raw = this.rawDoc;
    if (!raw) return [];
    const parsed = parseWasmArray(
      raw.selectionRects(sectionIndex, startPara, startOffset, sectionIndex, endPara, endOffset),
      'selectionRects',
    );
    const out: SelectionRect[] = [];
    for (const r of parsed) {
      if (isRecord(r) && typeof r.x === 'number' && typeof r.y === 'number' && typeof r.width === 'number' && typeof r.height === 'number') {
        out.push({
          pageIndex: numOr(r.pageIdx, 0),
          x: r.x,
          y: r.y,
          width: r.width,
          height: r.height,
        });
      }
    }
    return out;
  }

  getSelectionRectsInCell(): SelectionRect[] { return []; }
  getSelectionRectsInCellByPath(): SelectionRect[] { return []; }
  getSelectionRectsInFootnote(): SelectionRect[] { return []; }
  getSelectionRectsInHeaderFooter(): SelectionRect[] { return []; }

  getLineInfo(sectionIndex: number, paraIndex: number, _charOffset: number): LineInfo {
    const len = this.getParagraphLength(sectionIndex, paraIndex);
    return { lineIndex: 0, lineCount: 1, charStart: 0, charEnd: len };
  }

  getLineInfoInCell(sec: number, ppi: number, ci: number, cellIdx: number, cellPara: number, _offset?: number): LineInfo {
    const len = this.getCellParagraphLength(sec, ppi, ci, cellIdx, cellPara);
    return { lineIndex: 0, lineCount: 1, charStart: 0, charEnd: len };
  }

  getLineInfoInCellByPath(sec: number, ppi: number, pathJson: string, offset?: number): LineInfo {
    const parsed = parseSingleCellPath(pathJson);
    if (!parsed) return { lineIndex: 0, lineCount: 1, charStart: 0, charEnd: 0 };
    return this.getLineInfoInCell(sec, ppi, parsed.controlIndex, parsed.cellIndex, parsed.cellParaIndex, offset);
  }

  moveVertical(sectionIndex: number, paraIndex: number, charOffset: number, direction: number): MoveVerticalResult {
    const count = this.getParagraphCount(sectionIndex);
    const nextPara = Math.max(0, Math.min(count - 1, paraIndex + (direction >= 0 ? 1 : -1)));
    const nextLen = this.getParagraphLength(sectionIndex, nextPara);
    const nextOffset = Math.min(charOffset, nextLen);
    const caret = this.getCursorRect(sectionIndex, nextPara, nextOffset) ?? {
      pageIndex: 0,
      x: DEFAULT_MARGIN_SIDE_PX,
      y: DEFAULT_MARGIN_TOP_PX + DEFAULT_MARGIN_HF_PX,
      height: 18,
    };
    return {
      sectionIndex,
      paragraphIndex: nextPara,
      charOffset: nextOffset,
      pageIndex: caret.pageIndex,
      x: caret.x,
      y: caret.y,
      height: caret.height,
    };
  }

  moveVerticalByPath(sectionIndex: number, parentPara: number, _pathJson: string, charOffset: number, direction: number): MoveVerticalResult {
    return this.moveVertical(sectionIndex, parentPara, charOffset, direction);
  }

  // ── Text Editing ─────────────────────────────────────────────────────────

  insertText(sectionIndex: number, paraIndex: number, charOffset: number, text: string): string {
    this.requireRaw().executeCommandJson(
      JSON.stringify({ InsertText: { section: sectionIndex, paragraph: paraIndex, char_offset: charOffset, text } }),
    );
    this.recordNativeMutation();
    return JSON.stringify({ ok: true, charOffset: charOffset + [...text].length });
  }

  insertTextLogical(sectionIndex: number, paraIndex: number, charOffset: number, text: string): string {
    return this.insertText(sectionIndex, paraIndex, charOffset, text);
  }

  deleteText(sectionIndex: number, paraIndex: number, charOffset: number, count: number): string {
    this.requireRaw().executeCommandJson(
      JSON.stringify({ DeleteText: { section: sectionIndex, paragraph: paraIndex, char_offset: charOffset, char_len: count } }),
    );
    this.recordNativeMutation();
    return JSON.stringify({ ok: true, charOffset });
  }

  replaceText(
    sectionIndex: number,
    paraIndex: number,
    charOffset: number,
    length: number,
    newText: string,
  ): { ok: boolean; charOffset?: number; newLength?: number } {
    this.requireRaw().executeCommandJson(
      JSON.stringify({
        ReplaceText: { section: sectionIndex, paragraph: paraIndex, char_offset: charOffset, char_len: length, replacement: newText },
      }),
    );
    this.recordNativeMutation();
    return { ok: true, charOffset: charOffset + [...newText].length, newLength: this.getParagraphLength(sectionIndex, paraIndex) };
  }

  replaceBodyTextLocal(
    sectionIndex: number,
    paraIndex: number,
    charOffset: number,
    length: number,
    newText: string,
  ): LocalBodyTextReplaceResult {
    const res = this.replaceText(sectionIndex, paraIndex, charOffset, length, newText);
    return {
      ok: true,
      charOffset: res.charOffset ?? charOffset,
      documentPaginationPending: false,
      flowChanged: true,
    };
  }

  splitParagraph(sectionIndex: number, paraIndex: number, charOffset: number): string {
    this.requireRaw().executeCommandJson(
      JSON.stringify({ SplitParagraph: { section: sectionIndex, paragraph: paraIndex, char_offset: charOffset } }),
    );
    this.recordNativeMutation();
    return JSON.stringify({ ok: true, paraIdx: paraIndex + 1, charOffset: 0 });
  }

  mergeParagraph(sectionIndex: number, paraIndex: number): string {
    if (paraIndex <= 0) {
      return JSON.stringify({ ok: false, error: '첫 번째 문단은 이전 문단과 합칠 수 없습니다.' });
    }
    const prevLen = this.getParagraphLength(sectionIndex, paraIndex - 1);
    this.requireRaw().executeCommandJson(
      JSON.stringify({ MergeParagraph: { section: sectionIndex, paragraph: paraIndex - 1 } }),
    );
    this.recordNativeMutation();
    return JSON.stringify({ ok: true, paraIdx: paraIndex - 1, charOffset: prevLen });
  }

  deleteRange(sectionIndex: number, startPara: number, startOffset: number, endPara: number, endOffset: number): string {
    if (startPara > endPara || (startPara === endPara && startOffset > endOffset)) {
      return JSON.stringify({ ok: false, error: '삭제 범위가 올바르지 않습니다.' });
    }
    const raw = this.requireRaw();
    this.runInBatch(() => {
      if (startPara === endPara) {
        const len = Math.max(0, endOffset - startOffset);
        if (len > 0) {
          raw.executeCommandJson(JSON.stringify({ DeleteText: { section: sectionIndex, paragraph: startPara, char_offset: startOffset, char_len: len } }));
          this.recordNativeMutation();
        }
      } else {
        const firstLen = raw.paragraphLength(sectionIndex, startPara);
        if (firstLen > startOffset) {
          raw.executeCommandJson(JSON.stringify({ DeleteText: { section: sectionIndex, paragraph: startPara, char_offset: startOffset, char_len: firstLen - startOffset } }));
          this.recordNativeMutation();
        }
        if (endOffset > 0) {
          raw.executeCommandJson(JSON.stringify({ DeleteText: { section: sectionIndex, paragraph: endPara, char_offset: 0, char_len: endOffset } }));
          this.recordNativeMutation();
        }
        for (let p = endPara - 1; p > startPara; p -= 1) {
          raw.executeCommandJson(JSON.stringify({ DeleteParagraph: { section: sectionIndex, index: p } }));
          this.recordNativeMutation();
        }
        raw.executeCommandJson(JSON.stringify({ MergeParagraph: { section: sectionIndex, paragraph: startPara } }));
        this.recordNativeMutation();
      }
    });
    return JSON.stringify({ ok: true, paraIdx: startPara, charOffset: startOffset });
  }

  insertPageBreak(sectionIndex: number, paraIndex: number, charOffset: number): string {
    this.requireRaw().executeCommandJson(
      JSON.stringify({ InsertControlCode: { section: sectionIndex, paragraph: paraIndex, char_offset: charOffset, kind: 'PageBreak' } }),
    );
    this.recordNativeMutation();
    return JSON.stringify({ ok: true });
  }

  insertColumnBreak(sectionIndex: number, paraIndex: number, charOffset: number): string {
    this.requireRaw().executeCommandJson(
      JSON.stringify({ InsertControlCode: { section: sectionIndex, paragraph: paraIndex, char_offset: charOffset, kind: 'ColumnBreak' } }),
    );
    this.recordNativeMutation();
    return JSON.stringify({ ok: true });
  }

  insertColumnBreakByPath(sectionIndex: number, paraIndex: number, _pathJson: string, charOffset: number): string {
    return this.insertColumnBreak(sectionIndex, paraIndex, charOffset);
  }

  // ── Formatting & Styles ──────────────────────────────────────────────────

  getCharPropertiesAt(_sectionIndex: number, _paraIndex: number, _charOffset: number): CharProperties {
    return defaultCharProperties();
  }

  getCellCharPropertiesAt(): CharProperties { return defaultCharProperties(); }
  getCellCharPropertiesAtByPath(): CharProperties { return defaultCharProperties(); }
  getCharPropertiesInHeaderFooter(): CharProperties { return defaultCharProperties(); }

  applyCharFormat(
    sectionIndex: number,
    paraIndex: number,
    startOffset: number,
    endOffset: number,
    propsJson: string,
  ): string {
    const props = parseWasmRecord(propsJson, 'applyCharFormat');
    const spec: Record<string, unknown> = {
      section: sectionIndex,
      paragraph: paraIndex,
      startChar: startOffset,
      endChar: endOffset,
    };
    if (typeof props.bold === 'boolean') spec.bold = props.bold;
    if (typeof props.italic === 'boolean') spec.italic = props.italic;
    if (typeof props.underline === 'boolean') spec.underline = props.underline;
    if (typeof props.strikethrough === 'boolean') spec.strikeout = props.strikethrough;
    if (typeof props.fontName === 'string') spec.fontName = props.fontName;
    if (typeof props.fontSize === 'number') spec.fontSizePt = props.fontSize / 100;
    if (typeof props.textColor === 'string') spec.colorHex = props.textColor;
    const res = this.requireRaw().applyCharFormatJson(JSON.stringify(spec));
    this.recordNativeMutation();
    return res;
  }

  applyCharFormatInCell(): string { return UNSUPPORTED_JSON; }
  applyCharFormatInCellByPath(): string { return UNSUPPORTED_JSON; }
  applyCharFormatInHeaderFooter(): string { return UNSUPPORTED_JSON; }

  getParaPropertiesAt(sectionIndex: number, paraIndex: number): ParaProperties {
    const raw = this.rawDoc;
    if (!raw) return { ...defaultParaProperties(), paraShapeId: 0 };
    const parsed = parseWasmRecord(raw.getParaPropertiesJson(sectionIndex, paraIndex), 'getParaPropertiesJson');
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
    };
    this.paraShapePropsById.set(paraShapeId, props);
    return props;
  }

  getCellParaPropertiesAt(): ParaProperties { return { ...defaultParaProperties(), paraShapeId: 0 }; }
  getCellParaPropertiesAtByPath(): ParaProperties { return { ...defaultParaProperties(), paraShapeId: 0 }; }

  applyParaFormat(sectionIndex: number, paraIndex: number, propsJson: string): string {
    const raw = this.requireRaw();
    const props = parseWasmRecord(propsJson, 'applyParaFormat');
    const spec: Record<string, unknown> = { section: sectionIndex, paragraph: paraIndex };
    let res = JSON.stringify({ ok: true });
    this.runInBatch(() => {
      if (typeof props.alignment === 'string') {
        const mapped = ALIGN_TO_HWP2X[props.alignment];
        if (mapped) spec.alignment = mapped;
        const variant = ALIGN_TO_CMD_VARIANT[props.alignment];
        if (variant) {
          raw.executeCommandJson(JSON.stringify({ SetParagraphAlignment: { section: sectionIndex, paragraph: paraIndex, alignment: variant } }));
          this.recordNativeMutation();
        }
      }
      if (typeof props.lineSpacing === 'number') spec.lineSpacing = props.lineSpacing;
      if (typeof props.indent === 'number') spec.indentHu = props.indent;
      if (typeof props.marginLeft === 'number') spec.marginLeftHu = props.marginLeft;
      if (typeof props.marginRight === 'number') spec.marginRightHu = props.marginRight;
      if (typeof props.spacingBefore === 'number') spec.spaceBeforeHu = props.spacingBefore;
      if (typeof props.spacingAfter === 'number') spec.spaceAfterHu = props.spacingAfter;
      if (typeof props.headType === 'string') {
        const kind = props.headType === 'Outline' ? 'Outline' : props.headType === 'Number' ? 'Number' : props.headType === 'Bullet' ? 'Bullet' : 'None';
        const headingId = typeof props.numberingId === 'number' ? props.numberingId : (kind === 'None' ? 0 : 1);
        const level = typeof props.paraLevel === 'number' ? props.paraLevel : 0;
        raw.executeCommandJson(JSON.stringify({ ToggleList: { section: sectionIndex, paragraph: paraIndex, kind, heading_id: headingId, level } }));
        this.recordNativeMutation();
      } else if (typeof props.paraLevel === 'number') {
        spec.headingLevel = props.paraLevel;
      }
      if (Object.keys(spec).length > 2) {
        res = raw.applyParaFormatJson(JSON.stringify(spec));
        this.recordNativeMutation();
      }
    });
    return res;
  }

  applyParaFormatInCell(): string { return UNSUPPORTED_JSON; }
  applyParaFormatInCellByPath(): string { return UNSUPPORTED_JSON; }
  applyParaFormatInFootnote(): string { return UNSUPPORTED_JSON; }
  applyParaFormatInHf(): string { return UNSUPPORTED_JSON; }

  getStyleList(): Array<{ id: number; name: string; englishName: string; paraShapeId: number; charShapeId: number; type: number; nextStyleId: number }> {
    const raw = this.rawDoc;
    if (!raw) return [];
    const list = parseWasmArray(raw.getStyleListJson(), 'getStyleListJson');
    const out: Array<{ id: number; name: string; englishName: string; paraShapeId: number; charShapeId: number; type: number; nextStyleId: number }> = [];
    for (const item of list) {
      if (!isRecord(item) || typeof item.id !== 'number' || typeof item.name !== 'string') continue;
      out.push({
        id: item.id,
        name: item.name,
        englishName: strOr(item.englishName, ''),
        paraShapeId: numOr(item.paraShapeId, 0),
        charShapeId: numOr(item.charShapeId, 0),
        type: 0,
        nextStyleId: item.id,
      });
    }
    return out;
  }

  getStyleAt(sectionIndex: number, paraIndex: number): { id: number; name: string } {
    const raw = this.rawDoc;
    if (!raw) return { id: 0, name: '바탕글' };
    const props = parseWasmRecord(raw.getParaPropertiesJson(sectionIndex, paraIndex), 'getParaPropertiesJson');
    const styleId = numOr(props.styleId, 0);
    const match = this.getStyleList().find((s) => s.id === styleId);
    return { id: styleId, name: match?.name ?? '바탕글' };
  }

  getCellStyleAt(): { id: number; name: string } { return { id: 0, name: '바탕글' }; }
  getCellStyleAtByPath(): { id: number; name: string } { return { id: 0, name: '바탕글' }; }

  getStyleDetail(styleId: number): Record<string, unknown> {
    const found = this.getStyleList().find((s) => s.id === styleId);
    return found ?? { id: styleId, name: '바탕글', englishName: 'Normal', type: 0, nextStyleId: 0, paraShapeId: 0, charShapeId: 0 };
  }

  applyStyle(sectionIndex: number, paraIndex: number, styleId: number): string {
    const res = this.requireRaw().applyStyle(sectionIndex, paraIndex, styleId);
    this.recordNativeMutation();
    return res;
  }

  applyCellStyle(): string { return UNSUPPORTED_JSON; }
  applyCellStyleByPath(): string { return UNSUPPORTED_JSON; }

  createStyle(json: string): number {
    const spec = parseWasmRecord(json, 'createStyle');
    this.requireRaw().executeCommandJson(
      JSON.stringify({
        CreateStyle: {
          name: strOr(spec.name, '새 스타일'),
          english_name: strOr(spec.englishName, ''),
          para_shape_id: numOr(spec.paraShapeId, 0),
          char_shape_id: numOr(spec.charShapeId, 0),
        },
      }),
    );
    this.recordNativeMutation();
    return Math.max(0, this.getStyleList().length - 1);
  }

  updateStyle(): boolean { return false; }
  updateStyleShapes(): boolean { return false; }
  deleteStyle(): boolean { return false; }
  setCharShapeId(): void {}
  setParaShapeId(sectionIndex: number, paraIndex: number, paraShapeId: number): void {
    const saved = this.paraShapePropsById.get(paraShapeId);
    if (!saved) return;
    this.applyParaFormat(sectionIndex, paraIndex, JSON.stringify({
      alignment: saved.alignment,
      lineSpacing: saved.lineSpacing,
      indent: saved.indent,
      marginLeft: saved.marginLeft,
      marginRight: saved.marginRight,
      spacingBefore: saved.spacingBefore,
      spacingAfter: saved.spacingAfter,
      headType: saved.headType ?? 'None',
      numberingId: saved.numberingId ?? 0,
      paraLevel: saved.paraLevel ?? 0,
    }));
  }
  setCellParaShapeId(): void {}
  setCellParaShapeIdByPath(): void {}
  getCharShapeRuns(): CharShapeRun[] { return []; }
  getCharShapeRunsInCellByPath(): CharShapeRun[] { return []; }
  setCharShapeRuns(): void {}
  setCharShapeRunsInCellByPath(): void {}
  findOrCreateFontId(_name: string): number { return 0; }
  findOrCreateFontIdForLang(_name: string, _lang?: number): number { return 0; }
  resolveFontSlotIds(): number[] { return [0, 0, 0, 0, 0, 0, 0]; }
  ensureDefaultBullet(): number { return 1; }
  ensureDefaultNumbering(): number { return 1; }
  createNumbering(json: string): number { return this.doc?.createNumbering(json) ?? 1; }
  getBulletList(): unknown[] { return []; }

  // ── Tables ───────────────────────────────────────────────────────────────

  createTable(sectionIndex: number, paraIndex: number, _charOffset: number, rowCount: number, colCount: number): { ok: boolean; paraIdx: number; controlIdx: number } {
    this.requireRaw().executeCommandJson(
      JSON.stringify({ InsertTable: { section: sectionIndex, paragraph_index: paraIndex, rows: rowCount, cols: colCount } }),
    );
    this.recordNativeMutation();
    return { ok: true, paraIdx: paraIndex, controlIdx: 0 };
  }

  createTableEx(optionsJson: string | Record<string, unknown>): { ok: boolean; paraIdx: number; controlIdx: number } {
    const opts = typeof optionsJson === 'string' ? parseWasmRecord(optionsJson, 'createTableEx') : optionsJson;
    return this.createTable(
      numOr(opts.sectionIdx, 0),
      numOr(opts.paraIdx, 0),
      numOr(opts.charOffset, 0),
      numOr(opts.rowCount, 2),
      numOr(opts.colCount, 2),
    );
  }

  createTableInCellByPath(): { ok: boolean; paraIdx: number; controlIdx: number } {
    return { ok: false, paraIdx: 0, controlIdx: 0 };
  }

  getTableDimensions(sectionIndex: number, parentPara: number, controlIndex: number): TableDimensions {
    const raw = this.rawDoc;
    if (!raw) return { rowCount: 0, colCount: 0, cellCount: 0 };
    try {
      const dims = parseWasmRecord(
        raw.getTableDimensionsJson(sectionIndex, parentPara, controlIndex),
        'getTableDimensionsJson',
      );
      const rowCount = numOr(dims.rows, 0);
      const colCount = numOr(dims.cols, 0);
      const cellCount = numOr(dims.cell_count, rowCount * colCount);
      return { rowCount, colCount, cellCount };
    } catch {
      return { rowCount: 0, colCount: 0, cellCount: 0 };
    }
  }

  getTableDimensionsByPath(sectionIndex: number, parentPara: number, pathJson: string): TableDimensions {
    const parsed = parseSingleCellPath(pathJson);
    if (!parsed) return { rowCount: 0, colCount: 0, cellCount: 0 };
    return this.getTableDimensions(sectionIndex, parentPara, parsed.controlIndex);
  }

  private cellCoordsFromIndex(sectionIndex: number, parentPara: number, controlIndex: number, cellIndex: number): { row: number; col: number; rowCount: number; colCount: number } {
    const dims = this.getTableDimensions(sectionIndex, parentPara, controlIndex);
    const cols = Math.max(1, dims.colCount);
    return { row: Math.floor(cellIndex / cols), col: cellIndex % cols, rowCount: dims.rowCount, colCount: dims.colCount };
  }

  getCellInfo(sectionIndex: number, parentPara: number, controlIndex: number, cellIndex: number): CellInfo {
    const { row, col } = this.cellCoordsFromIndex(sectionIndex, parentPara, controlIndex, cellIndex);
    const parsed = parseWasmRecord(
      this.requireRaw().getTableCellJson(sectionIndex, parentPara, controlIndex, row, col),
      'getTableCellJson',
    );
    return {
      row: numOr(parsed.row, row),
      col: numOr(parsed.col, col),
      rowSpan: numOr(parsed.rowSpan, 1),
      colSpan: numOr(parsed.colSpan, 1),
    };
  }

  getCellInfoByPath(sec: number, ppi: number, pathJson: string, cellIdx?: number): CellInfo {
    const parsed = parseSingleCellPath(pathJson);
    if (!parsed) return { row: 0, col: 0, rowSpan: 1, colSpan: 1 };
    return this.getCellInfo(sec, ppi, parsed.controlIndex, cellIdx ?? parsed.cellIndex);
  }

  getCellParagraphCount(sectionIndex: number, parentPara: number, controlIndex: number, cellIndex: number): number {
    const { row, col } = this.cellCoordsFromIndex(sectionIndex, parentPara, controlIndex, cellIndex);
    const parsed = parseWasmRecord(
      this.requireRaw().getTableCellJson(sectionIndex, parentPara, controlIndex, row, col),
      'getTableCellJson',
    );
    return Array.isArray(parsed.paragraphs) ? Math.max(1, parsed.paragraphs.length) : 1;
  }

  getCellParagraphCountByPath(sec: number, ppi: number, pathJson: string, cellIdx?: number): number {
    const parsed = parseSingleCellPath(pathJson);
    if (!parsed) return 0;
    return this.getCellParagraphCount(sec, ppi, parsed.controlIndex, cellIdx ?? parsed.cellIndex);
  }

  private getCellParagraphText(sectionIndex: number, parentPara: number, controlIndex: number, cellIndex: number, cellPara: number): string {
    const { row, col } = this.cellCoordsFromIndex(sectionIndex, parentPara, controlIndex, cellIndex);
    return this.requireRaw().getTableCellParaText(sectionIndex, parentPara, controlIndex, row, col, cellPara);
  }

  getCellParagraphLength(sectionIndex: number, parentPara: number, controlIndex: number, cellIndex: number, cellPara: number): number {
    return [...this.getCellParagraphText(sectionIndex, parentPara, controlIndex, cellIndex, cellPara)].length;
  }

  getCellParagraphLengthByPath(sec: number, ppi: number, pathJson: string, cellParaOrLogical?: number | boolean): number {
    const parsed = parseSingleCellPath(pathJson);
    if (!parsed) return 0;
    const cellPara = typeof cellParaOrLogical === 'number' ? cellParaOrLogical : parsed.cellParaIndex;
    return this.getCellParagraphLength(sec, ppi, parsed.controlIndex, parsed.cellIndex, cellPara);
  }

  getTextInCell(sectionIndex: number, parentPara: number, controlIndex: number, cellIndex: number, cellPara: number, offset: number, count: number): string {
    const text = this.getCellParagraphText(sectionIndex, parentPara, controlIndex, cellIndex, cellPara);
    return [...text].slice(offset, offset + count).join('');
  }

  getTextInCellByPath(sec: number, ppi: number, pathJson: string, cellPara: number, offset: number, count: number): string {
    const parsed = parseSingleCellPath(pathJson);
    if (!parsed) return '';
    return this.getTextInCell(sec, ppi, parsed.controlIndex, parsed.cellIndex, cellPara, offset, count);
  }

  insertTextInCell(sectionIndex: number, parentPara: number, controlIndex: number, cellIndex: number, cellPara: number, offset: number, text: string): string {
    const { row, col } = this.cellCoordsFromIndex(sectionIndex, parentPara, controlIndex, cellIndex);
    this.requireRaw().insertTextInCell(sectionIndex, parentPara, controlIndex, row, col, cellPara, offset, text);
    this.recordNativeMutation();
    return JSON.stringify({ ok: true, charOffset: offset + [...text].length });
  }

  insertTextInCellByPath(sec: number, ppi: number, pathJson: string, offset: number, text: string): string {
    const parsed = parseSingleCellPath(pathJson);
    if (!parsed) return UNSUPPORTED_JSON;
    return this.insertTextInCell(sec, ppi, parsed.controlIndex, parsed.cellIndex, parsed.cellParaIndex, offset, text);
  }

  insertTextInCellDeferredPagination(sec: number, ppi: number, ci: number, cellIdx: number, cellPara: number, offset: number, text: string): DeferredCellTextMutationResult {
    this.insertTextInCell(sec, ppi, ci, cellIdx, cellPara, offset, text);
    return { ok: true, charOffset: offset + [...text].length, paginationDeferred: false, cellFlowChanged: true, focusedPageTreePatched: false };
  }

  deleteTextInCell(sectionIndex: number, parentPara: number, controlIndex: number, cellIndex: number, cellPara: number, offset: number, count: number): string {
    const { row, col } = this.cellCoordsFromIndex(sectionIndex, parentPara, controlIndex, cellIndex);
    this.requireRaw().deleteTextInCell(sectionIndex, parentPara, controlIndex, row, col, cellPara, offset, count);
    this.recordNativeMutation();
    return JSON.stringify({ ok: true, charOffset: offset });
  }

  deleteTextInCellByPath(sec: number, ppi: number, pathJson: string, offset: number, count: number): string {
    const parsed = parseSingleCellPath(pathJson);
    if (!parsed) return UNSUPPORTED_JSON;
    return this.deleteTextInCell(sec, ppi, parsed.controlIndex, parsed.cellIndex, parsed.cellParaIndex, offset, count);
  }

  deleteTextInCellDeferredPagination(sec: number, ppi: number, ci: number, cellIdx: number, cellPara: number, offset: number, count: number): DeferredCellTextMutationResult {
    this.deleteTextInCell(sec, ppi, ci, cellIdx, cellPara, offset, count);
    return { ok: true, charOffset: offset, paginationDeferred: false, cellFlowChanged: true, focusedPageTreePatched: false };
  }

  replaceTextInCellDeferredPagination(sec: number, ppi: number, ci: number, cellIdx: number, cellPara: number, offset: number, len: number, text: string): DeferredCellTextMutationResult {
    this.runInBatch(() => {
      this.deleteTextInCell(sec, ppi, ci, cellIdx, cellPara, offset, len);
      this.insertTextInCell(sec, ppi, ci, cellIdx, cellPara, offset, text);
    });
    return { ok: true, charOffset: offset + [...text].length, paginationDeferred: false, cellFlowChanged: true, focusedPageTreePatched: false };
  }

  splitParagraphInCell(): string { return UNSUPPORTED_JSON; }
  splitParagraphInCellByPath(): string { return UNSUPPORTED_JSON; }
  mergeParagraphInCell(): string { return UNSUPPORTED_JSON; }
  mergeParagraphInCellByPath(): string { return UNSUPPORTED_JSON; }
  deleteRangeInCell(): string { return UNSUPPORTED_JSON; }
  deleteRangeInCellByPath(): string { return UNSUPPORTED_JSON; }

  insertTableRow(sectionIndex: number, parentPara: number, controlIndex: number, row: number, below: boolean): string {
    this.requireRaw().executeCommandJson(
      JSON.stringify({ InsertTableRow: { section: sectionIndex, paragraph: parentPara, table_index: controlIndex, at_row: below ? row + 1 : row } }),
    );
    this.recordNativeMutation();
    const dims = this.getTableDimensions(sectionIndex, parentPara, controlIndex);
    return JSON.stringify({ ok: true, ...dims });
  }

  insertTableRowByPath(sec: number, ppi: number, pathJson: string, row: number, below: boolean): string {
    const parsed = parseSingleCellPath(pathJson);
    if (!parsed) return UNSUPPORTED_JSON;
    return this.insertTableRow(sec, ppi, parsed.controlIndex, row, below);
  }

  deleteTableRow(sectionIndex: number, parentPara: number, controlIndex: number, row: number): string {
    this.requireRaw().executeCommandJson(
      JSON.stringify({ DeleteTableRow: { section: sectionIndex, paragraph: parentPara, table_index: controlIndex, row } }),
    );
    this.recordNativeMutation();
    const dims = this.getTableDimensions(sectionIndex, parentPara, controlIndex);
    return JSON.stringify({ ok: true, ...dims });
  }

  deleteTableRowByPath(sec: number, ppi: number, pathJson: string, row: number): string {
    const parsed = parseSingleCellPath(pathJson);
    if (!parsed) return UNSUPPORTED_JSON;
    return this.deleteTableRow(sec, ppi, parsed.controlIndex, row);
  }

  insertTableColumn(sectionIndex: number, parentPara: number, controlIndex: number, col: number, right: boolean): string {
    this.requireRaw().executeCommandJson(
      JSON.stringify({ InsertTableColumn: { section: sectionIndex, paragraph: parentPara, table_index: controlIndex, at_col: right ? col + 1 : col } }),
    );
    this.recordNativeMutation();
    const dims = this.getTableDimensions(sectionIndex, parentPara, controlIndex);
    return JSON.stringify({ ok: true, ...dims });
  }

  insertTableColumnByPath(sec: number, ppi: number, pathJson: string, col: number, right: boolean): string {
    const parsed = parseSingleCellPath(pathJson);
    if (!parsed) return UNSUPPORTED_JSON;
    return this.insertTableColumn(sec, ppi, parsed.controlIndex, col, right);
  }

  deleteTableColumn(sectionIndex: number, parentPara: number, controlIndex: number, col: number): string {
    this.requireRaw().executeCommandJson(
      JSON.stringify({ DeleteTableColumn: { section: sectionIndex, paragraph: parentPara, table_index: controlIndex, col } }),
    );
    this.recordNativeMutation();
    const dims = this.getTableDimensions(sectionIndex, parentPara, controlIndex);
    return JSON.stringify({ ok: true, ...dims });
  }

  deleteTableColumnByPath(sec: number, ppi: number, pathJson: string, col: number): string {
    const parsed = parseSingleCellPath(pathJson);
    if (!parsed) return UNSUPPORTED_JSON;
    return this.deleteTableColumn(sec, ppi, parsed.controlIndex, col);
  }

  mergeTableCells(sec: number, ppi: number, ci: number, r1: number, c1: number, r2: number, c2: number): string {
    this.requireRaw().executeCommandJson(
      JSON.stringify({ MergeTableCells: { section: sec, paragraph: ppi, table_index: ci, r1, c1, r2, c2 } }),
    );
    this.recordNativeMutation();
    return JSON.stringify({ ok: true });
  }

  mergeTableCellsByPath(sec: number, ppi: number, pathJson: string, r1: number, c1: number, r2: number, c2: number): string {
    const parsed = parseSingleCellPath(pathJson);
    if (!parsed) return UNSUPPORTED_JSON;
    return this.mergeTableCells(sec, ppi, parsed.controlIndex, r1, c1, r2, c2);
  }

  splitTableCell(sec: number, ppi: number, ci: number, row: number, col: number, splitRows = 2, splitCols = 1): string {
    this.requireRaw().executeCommandJson(
      JSON.stringify({ SplitTableCell: { section: sec, paragraph: ppi, table_index: ci, row, col, split_rows: splitRows, split_cols: splitCols } }),
    );
    this.recordNativeMutation();
    return JSON.stringify({ ok: true });
  }

  splitTableCellInto(sec: number, ppi: number, ci: number, row: number, col: number, rows: number, cols: number): string {
    return this.splitTableCell(sec, ppi, ci, row, col, rows, cols);
  }

  splitTableCellIntoByPath(sec: number, ppi: number, pathJson: string, row: number, col: number, rows: number, cols: number): string {
    const parsed = parseSingleCellPath(pathJson);
    if (!parsed) return UNSUPPORTED_JSON;
    return this.splitTableCell(sec, ppi, parsed.controlIndex, row, col, rows, cols);
  }

  splitTableCellsInRange(): string { return UNSUPPORTED_JSON; }
  splitTableCellsInRangeByPath(): string { return UNSUPPORTED_JSON; }

  splitTable(sec: number, ppi: number, ci: number, atRow: number): string {
    this.requireRaw().executeCommandJson(
      JSON.stringify({ SplitTable: { section: sec, paragraph: ppi, table_index: ci, at_row: atRow } }),
    );
    this.recordNativeMutation();
    return JSON.stringify({ ok: true });
  }

  splitTableByPath(sec: number, ppi: number, pathJson: string, atRow: number): string {
    const parsed = parseSingleCellPath(pathJson);
    if (!parsed) return UNSUPPORTED_JSON;
    return this.splitTable(sec, ppi, parsed.controlIndex, atRow);
  }

  mergeTableWithNext(sec: number, ppi: number, ci: number): string {
    this.requireRaw().executeCommandJson(
      JSON.stringify({ MergeTableWithNext: { section: sec, paragraph: ppi, table_index: ci } }),
    );
    this.recordNativeMutation();
    return JSON.stringify({ ok: true });
  }

  mergeTableWithNextByPath(sec: number, ppi: number, pathJson: string): string {
    const parsed = parseSingleCellPath(pathJson);
    if (!parsed) return UNSUPPORTED_JSON;
    return this.mergeTableWithNext(sec, ppi, parsed.controlIndex);
  }

  deleteTableControl(): string { return UNSUPPORTED_JSON; }
  deleteCellTableControlByPath(): string { return UNSUPPORTED_JSON; }

  getTableCellBboxes(sec: number, ppi: number, ci: number, pageHint?: number): CellBbox[] {
    const raw = this.rawDoc;
    if (!raw) return [];
    let list: unknown[];
    try {
      list = parseWasmArray(raw.getTableCellBboxesJson(sec, ppi, ci), 'getTableCellBboxesJson');
    } catch {
      return [];
    }
    const dims = this.getTableDimensions(sec, ppi, ci);
    const cols = Math.max(1, dims.colCount);
    const out: CellBbox[] = [];
    for (const item of list) {
      if (!isRecord(item)) continue;
      const row = numOr(item.row, 0);
      const col = numOr(item.col, 0);
      const pageIndex = numOr(item.page_index, 0);
      if (typeof pageHint === 'number' && pageHint >= 0 && pageIndex !== pageHint) continue;
      out.push({
        cellIdx: row * cols + col,
        row,
        col,
        rowSpan: numOr(item.row_span, 1),
        colSpan: numOr(item.col_span, 1),
        pageIndex,
        x: numOr(item.x_mm, 0) * MM_TO_PX,
        y: numOr(item.y_mm, 0) * MM_TO_PX,
        w: numOr(item.width_mm, 0) * MM_TO_PX,
        h: numOr(item.height_mm, 0) * MM_TO_PX,
      });
    }
    return out;
  }

  getTableCellBboxesAtPage(sec: number, ppi: number, ci: number, pageIdx: number): CellBbox[] {
    return this.getTableCellBboxes(sec, ppi, ci, pageIdx);
  }

  getTableCellBboxesByPath(sec: number, ppi: number, pathJson: string): CellBbox[] {
    const parsed = parseSingleCellPath(pathJson);
    if (!parsed) return [];
    return this.getTableCellBboxes(sec, ppi, parsed.controlIndex);
  }

  getTableBBox(sec: number, ppi: number, ci: number): { pageIndex: number; x: number; y: number; w: number; h: number; width: number; height: number } | null {
    const boxes = this.getTableCellBboxes(sec, ppi, ci);
    if (boxes.length === 0) return null;
    const minX = Math.min(...boxes.map((b) => b.x));
    const minY = Math.min(...boxes.map((b) => b.y));
    const maxX = Math.max(...boxes.map((b) => b.x + b.w));
    const maxY = Math.max(...boxes.map((b) => b.y + b.h));
    const w = maxX - minX;
    const h = maxY - minY;
    return { pageIndex: boxes[0].pageIndex, x: minX, y: minY, w, h, width: w, height: h };
  }

  getTableBBoxAtPage(sec: number, ppi: number, ci: number, pageIdx: number): { pageIndex: number; x: number; y: number; w: number; h: number; width: number; height: number } | null {
    const boxes = this.getTableCellBboxesAtPage(sec, ppi, ci, pageIdx);
    if (boxes.length === 0) return null;
    const minX = Math.min(...boxes.map((b) => b.x));
    const minY = Math.min(...boxes.map((b) => b.y));
    const maxX = Math.max(...boxes.map((b) => b.x + b.w));
    const maxY = Math.max(...boxes.map((b) => b.y + b.h));
    const w = maxX - minX;
    const h = maxY - minY;
    return { pageIndex: pageIdx, x: minX, y: minY, w, h, width: w, height: h };
  }

  getTableProperties(): TableProperties { return {} as TableProperties; }
  getTablePropertiesByPath(): TableProperties { return {} as TableProperties; }
  setTableProperties(): string { return UNSUPPORTED_JSON; }
  setTablePropertiesByPath(): string { return UNSUPPORTED_JSON; }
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
    const raw = this.rawDoc;
    if (!raw) return { columnCount: 1, columnType: 0, sameWidth: true, spacing: 2268 };
    const parsed = parseWasmRecord(raw.getColumnDefAt(sectionIndex, 0), 'getColumnDefAt');
    return {
      columnCount: numOr(parsed.columnCount, 1),
      columnType: numOr(parsed.columnType, 0),
      sameWidth: boolOr(parsed.sameWidth, true),
      spacing: numOr(parsed.spacing, 2268),
    };
  }

  setColumnDef(sectionIndex: number, columnCount: number, columnType: number, sameWidth: number, spacingHu: number): void {
    this.requireRaw().setColumnDefAt(sectionIndex, 0, columnCount, columnType, Boolean(sameWidth), spacingHu);
    this.recordNativeMutation();
  }

  searchText(query: string, ..._rest: unknown[]): unknown {
    const raw = this.rawDoc;
    if (!raw || !query) return { found: false, matches: [] };
    const rawHits = parseWasmArray(raw.searchJson(query), 'searchJson');
    const hits: Array<{ section: number; paragraph: number; charOffset: number; length: number }> = [];
    for (const h of rawHits) {
      if (!isRecord(h)) continue;
      hits.push({
        section: numOr(h.section, 0),
        paragraph: numOr(h.paragraph, 0),
        charOffset: numOr(h.charOffset ?? h.char_offset, 0),
        length: numOr(h.length, [...query].length),
      });
    }
    if (hits.length === 0) return { found: false, matches: [] };
    const first = hits[0];
    return {
      found: true,
      sectionIndex: first.section,
      paragraphIndex: first.paragraph,
      charOffset: first.charOffset,
      length: first.length,
      matches: hits,
    };
  }

  replaceAll(query: string, replacement: string, caseSensitive = true): { count: number } {
    const raw = this.requireRaw();
    if (!query) return { count: 0 };
    const beforeHits = parseWasmArray(raw.searchJson(query), 'searchJson');
    const count = beforeHits.length;
    if (count === 0) return { count: 0 };
    raw.executeCommandJson(JSON.stringify({ ReplaceAll: { pattern: query, replacement, case_sensitive: Boolean(caseSensitive) } }));
    this.recordNativeMutation();
    return { count };
  }

  getFieldList(): string {
    return this.doc?.getFieldList() ?? '[]';
  }

  getFieldInfoAt(): FieldInfoResult { return { inField: false }; }
  getFieldInfoForControlAt(): FieldInfoResult { return { inField: false }; }
  clearActiveField(): void {}
  setActiveField(): void {}
  setActiveFieldAt(): void {}
  insertClickHereField(): string { return JSON.stringify({ ok: false }); }
  getClickHereProps(): { ok: boolean } { return { ok: false }; }
  updateClickHereProps(): { ok: boolean } { return { ok: false }; }
  removeFieldAt(): { ok: boolean } { return { ok: false }; }

  getBookmarks(): BookmarkInfo[] { return []; }
  addBookmark(sec: number, para: number, _offset: number, name: string): string {
    this.requireRaw().executeCommandJson(JSON.stringify({ InsertBookmark: { section: sec, paragraph: para, name } }));
    this.recordNativeMutation();
    return JSON.stringify({ ok: true });
  }
  deleteBookmark(): string { return UNSUPPORTED_JSON; }
  renameBookmark(): string { return UNSUPPORTED_JSON; }

  getHyperlinkContext(_target: HyperlinkTarget): HyperlinkContext { return { text: '', links: [] }; }
  insertHyperlink(sec: number, para: number, _offset: number, url: string, text: string): string {
    this.requireRaw().executeCommandJson(
      JSON.stringify({ InsertHyperlink: { section: sec, paragraph: para, url, display_text: text } }),
    );
    this.recordNativeMutation();
    return JSON.stringify({ ok: true });
  }
  updateHyperlink(): string { return UNSUPPORTED_JSON; }
  replaceHyperlinkText(): string { return UNSUPPORTED_JSON; }
  removeHyperlink(): string { return UNSUPPORTED_JSON; }

  getOutlineNavigation(): string {
    return this.rawDoc ? this.rawDoc.readDocumentOutline(512, 32768) : '[]';
  }

  insertFootnote(sec: number, para: number, charOffset = 0, text = ''): { ok: boolean; paraIdx: number; controlIdx: number } {
    const res = parseWasmRecord(this.requireRaw().insertFootnote(sec, para, charOffset, text), 'insertFootnote');
    this.recordNativeMutation();
    return { ok: res.ok === true, paraIdx: para, controlIdx: 0 };
  }
  insertEndnote(sec: number, para: number, charOffset = 0, text = ''): { ok: boolean; paraIdx: number; controlIdx: number } {
    const res = parseWasmRecord(this.requireRaw().insertEndnote(sec, para, charOffset, text), 'insertEndnote');
    this.recordNativeMutation();
    return { ok: res.ok === true, paraIdx: para, controlIdx: 0 };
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
    const raw = this.requireRaw();
    const applyStr = applyToString(applyTo);
    const res = isHeader ? raw.createHeader(sectionIndex, applyStr) : raw.createFooter(sectionIndex, applyStr);
    this.recordNativeMutation();
    return res;
  }
  deleteHeaderFooter(): string { return UNSUPPORTED_JSON; }
  applyHfTemplate(): string { return UNSUPPORTED_JSON; }
  getHeaderFooter(sectionIndex: number, isHeader: boolean, applyTo = 0): string {
    const raw = this.rawDoc;
    if (!raw) return JSON.stringify({ exists: false });
    const parsed = parseWasmRecord(raw.getHeaderFooterJson(sectionIndex), 'getHeaderFooterJson');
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
  getHeaderFooterEditTarget(_pageIndex: number, _isHeader: boolean): { sectionIndex: number; applyTo: number } {
    return { sectionIndex: 0, applyTo: 0 };
  }
  getHeaderFooterParaInfo(sectionIndex: number, isHeader: boolean, applyTo = 0, paraIdx = 0): string {
    const hf = parseWasmRecord(this.getHeaderFooter(sectionIndex, isHeader, applyTo), 'getHeaderFooter');
    const paras = Array.isArray(hf.paragraphs) ? hf.paragraphs.filter((p): p is string => typeof p === 'string') : [];
    const count = Math.max(1, paras.length);
    const text = paras[paraIdx] ?? '';
    return JSON.stringify({ ok: hf.exists === true, paraCount: count, charCount: [...text].length, text });
  }
  getHeaderFooterPictureProperties(): null { return null; }
  setHeaderFooterPictureProperties(): string { return UNSUPPORTED_JSON; }
  getHeaderFooterPreviewPage(): number { return 0; }
  navigateHeaderFooterByPage(): null { return null; }
  renderHeaderFooterEditPreviewToCanvas(): void {}
  toggleHideHeaderFooter(): string { return UNSUPPORTED_JSON; }
  insertTextInHeaderFooter(sectionIndex: number, isHeader: boolean, applyTo: number, _paraIdx: number, offset: number, text: string): string {
    const hf = parseWasmRecord(this.getHeaderFooter(sectionIndex, isHeader, applyTo), 'getHeaderFooter');
    const cur = [...strOr(hf.text, '')];
    cur.splice(offset, 0, ...text);
    const res = this.requireRaw().setHeaderFooterText(sectionIndex, !isHeader, applyToString(applyTo), cur.join(''));
    this.recordNativeMutation();
    return res;
  }
  deleteTextInHeaderFooter(): string { return UNSUPPORTED_JSON; }
  splitParagraphInHeaderFooter(): string { return UNSUPPORTED_JSON; }
  mergeParagraphInHeaderFooter(): string { return UNSUPPORTED_JSON; }
  replaceRangeInHeaderFooter(): string { return UNSUPPORTED_JSON; }
  insertFieldInHf(): string { return UNSUPPORTED_JSON; }
  insertNewNumber(): string { return UNSUPPORTED_JSON; }

  // ── Pictures, Shapes, Equations, Charts, Memos, Forms, Controls ──────────

  insertPicture(sec: number, para: number, _offset: number, bytes: Uint8Array, w?: number, h?: number, ext = 'png'): string {
    const widthMm = typeof w === 'number' && Number.isFinite(w) && w > 0 ? Math.min(500, w / MM_TO_HU) : 50;
    const heightMm = typeof h === 'number' && Number.isFinite(h) && h > 0 ? Math.min(500, h / MM_TO_HU) : 40;
    this.requireRaw().executeCommandJson(
      JSON.stringify({
        InsertPicture: {
          section: sec,
          paragraph: para,
          bytes: Array.from(bytes),
          ext,
          width_mm: widthMm,
          height_mm: heightMm,
          wrap_mode: 'Square',
          alt_text: '',
        },
      }),
    );
    this.recordNativeMutation();
    return JSON.stringify({ ok: true });
  }
  assignPictureImage(): string { return UNSUPPORTED_JSON; }
  deletePictureControl(): string { return UNSUPPORTED_JSON; }
  deleteCellPictureControlByPath(): string { return UNSUPPORTED_JSON; }
  getPictureProperties(): null { return null; }
  setPictureProperties(): string { return UNSUPPORTED_JSON; }
  getCellPicturePropertiesByPath(): null { return null; }
  setCellPicturePropertiesByPath(): string { return UNSUPPORTED_JSON; }
  relocateFloatingPicture(): string { return UNSUPPORTED_JSON; }
  capturePictureTransform(): number { return 0; }
  swapPictureTransform(): void {}
  sealPictureTransform(): void {}
  discardPictureTransform(): void {}

  createShapeControl(): string { return UNSUPPORTED_JSON; }
  deleteShapeControl(): string { return UNSUPPORTED_JSON; }
  deleteCellShapeControlByPath(): string { return UNSUPPORTED_JSON; }
  getShapeBBox(): null { return null; }
  getShapeProperties(): null { return null; }
  setShapeProperties(): string { return UNSUPPORTED_JSON; }
  getCellShapePropertiesByPath(): null { return null; }
  setCellShapePropertiesByPath(): string { return UNSUPPORTED_JSON; }
  getShapeText(): string { return ''; }
  changeShapeZOrder(): string { return UNSUPPORTED_JSON; }
  applyShapeZOrderPairs(): string { return UNSUPPORTED_JSON; }
  hasShapeZOrderInverse(): boolean { return false; }
  groupShapes(): string { return UNSUPPORTED_JSON; }
  ungroupShape(): string { return UNSUPPORTED_JSON; }
  moveConnectorMidpoint(): string { return UNSUPPORTED_JSON; }
  moveLineEndpoint(): string { return UNSUPPORTED_JSON; }
  updateConnectorsInSection(): void {}

  insertEquation(sec: number, para: number, _offset: number, script: string): string {
    this.requireRaw().executeCommandJson(
      JSON.stringify({ InsertEquation: { section: sec, paragraph_index: para, script } }),
    );
    this.recordNativeMutation();
    return JSON.stringify({ ok: true });
  }
  deleteEquationControl(): string { return UNSUPPORTED_JSON; }
  getEquationProperties(): null { return null; }
  setEquationProperties(): string { return UNSUPPORTED_JSON; }
  getNoteEquationProperties(): null { return null; }
  setNoteEquationProperties(): string { return UNSUPPORTED_JSON; }
  renderEquationPreview(): string { return ''; }
  promoteOleEquation(): string { return UNSUPPORTED_JSON; }

  listCharts(): unknown[] { return []; }
  getChartDataByIndex(): null { return null; }
  setChartDataByIndex(): string { return UNSUPPORTED_JSON; }

  getMemos(): MemoInfo[] { return []; }
  getMemoAnchors(): MemoAnchor[] { return []; }
  getMemoDisplayPage(): number { return 0; }
  getMemoTarget(): null { return null; }
  insertMemo(): string { return UNSUPPORTED_JSON; }
  insertMemoReply(): string { return UNSUPPORTED_JSON; }
  updateMemo(): string { return UNSUPPORTED_JSON; }
  removeMemo(): string { return UNSUPPORTED_JSON; }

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
    if (!this.rawDoc) return { type: 'boundary' };
    let context: NavContextEntry[] = [];
    try {
      const parsed = parseWasmArray(contextJson, 'navigateNextEditable');
      if (parsed.length > 0) return { type: 'boundary' };
    } catch {
      return { type: 'boundary' };
    }
    const paraCount = this.getParagraphCount(sec);
    if (para < 0 || para >= paraCount) return { type: 'boundary' };
    const step = delta >= 0 ? 1 : -1;
    const nextOffset = charOffset + step;
    const paraLen = this.getParagraphLength(sec, para);
    if (nextOffset >= 0 && nextOffset <= paraLen) {
      return { type: 'text', sec, para, charOffset: nextOffset, context };
    }
    if (step > 0 && para + 1 < paraCount) {
      return { type: 'text', sec, para: para + 1, charOffset: 0, context };
    }
    if (step < 0 && para > 0) {
      return { type: 'text', sec, para: para - 1, charOffset: this.getParagraphLength(sec, para - 1), context };
    }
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
  pasteInternal(sectionIndex: number, paraIndex: number, charOffset: number): string {
    if (!this._clipboardText) return JSON.stringify({ ok: false });
    return this.insertText(sectionIndex, paraIndex, charOffset, this._clipboardText);
  }
  pasteInternalInCell(sectionIndex: number, parentPara: number, controlIndex: number, cellIndex: number, cellPara: number, offset: number): string {
    if (!this._clipboardText) return JSON.stringify({ ok: false });
    return this.insertTextInCell(sectionIndex, parentPara, controlIndex, cellIndex, cellPara, offset, this._clipboardText);
  }
  pasteInternalInCellByPath(sectionIndex: number, parentPara: number, pathJson: string, offset: number): string {
    if (!this._clipboardText) return JSON.stringify({ ok: false });
    return this.insertTextInCellByPath(sectionIndex, parentPara, pathJson, offset, this._clipboardText);
  }
  pasteControl(): string { return UNSUPPORTED_JSON; }
  pasteHtml(sectionIndex: number, paraIndex: number, charOffset: number, html: string): string {
    const plain = html.replace(/<[^>]+>/g, '');
    return this.insertText(sectionIndex, paraIndex, charOffset, plain);
  }
  pasteHtmlInCell(sectionIndex: number, parentPara: number, controlIndex: number, cellIndex: number, cellPara: number, offset: number, html: string): string {
    const plain = html.replace(/<[^>]+>/g, '');
    return this.insertTextInCell(sectionIndex, parentPara, controlIndex, cellIndex, cellPara, offset, plain);
  }
  pasteHtmlInCellByPath(sectionIndex: number, parentPara: number, pathJson: string, offset: number, html: string): string {
    const plain = html.replace(/<[^>]+>/g, '');
    return this.insertTextInCellByPath(sectionIndex, parentPara, pathJson, offset, plain);
  }
  pasteHwpJson(): string { return UNSUPPORTED_JSON; }
  exportSelectionHtml(): string { return ''; }
  exportSelectionInCellHtml(): string { return ''; }
  exportSelectionInCellHtmlByPath(): string { return ''; }
  exportControlHtml(): string { return ''; }

  // ── Native Undo / Redo & Snapshots ───────────────────────────────────────

  canUndo(): boolean {
    return this.rawDoc ? this.rawDoc.canUndo() : false;
  }

  canRedo(): boolean {
    return this.rawDoc ? this.rawDoc.canRedo() : false;
  }

  undo(): boolean {
    const raw = this.rawDoc;
    if (!raw || !raw.canUndo()) return false;
    const ok = raw.undo();
    if (ok) {
      this._undoDepth = Math.max(0, this._undoDepth - 1);
      this.invalidateCaches();
    }
    return ok;
  }

  redo(): boolean {
    const raw = this.rawDoc;
    if (!raw || !raw.canRedo()) return false;
    const ok = raw.redo();
    if (ok) {
      this._undoDepth += 1;
      this.invalidateCaches();
    }
    return ok;
  }

  snapshotCapacity(): number {
    return SNAPSHOT_CAPACITY;
  }

  private exportNativeSnapshotBytes(raw: HwpDocument): Uint8Array {
    if (this._sourceFormat === 'hwp') {
      try {
        return raw.exportHwp();
      } catch {
        return raw.exportHwpx();
      }
    }
    return raw.exportHwpx();
  }

  saveSnapshot(): number {
    const raw = this.requireRaw();
    const id = this.nextSnapshotId;
    this.nextSnapshotId += 1;
    const bytes = this.exportNativeSnapshotBytes(raw);
    if (this.snapshots.size >= SNAPSHOT_CAPACITY) {
      const oldest = this.snapshots.keys().next().value;
      if (oldest !== undefined) this.snapshots.delete(oldest);
    }
    this.snapshots.set(id, {
      bytes,
      sourceFormat: this._sourceFormat,
      undoDepth: this._undoDepth,
      timelineId: this._timelineId,
      pageNumbers: [...this.pageNumberBySection.entries()].map(([k, v]) => [k, { ...v }]),
      sectionDefs: [...this.sectionDefs.entries()].map(([k, v]) => [k, { ...v }]),
      fileName: this._fileName,
    });
    return id;
  }

  restoreSnapshot(id: number): boolean {
    const snap = this.snapshots.get(id);
    if (!snap) return false;
    const raw = this.rawDoc;
    // Prefer native HwpDocument::undo()/redo() on the linear timeline so HWP 5.0 sourceFormat
    // and in-memory state stay intact with zero HWPX conversion.
    if (raw && snap.timelineId === this._timelineId && snap.undoDepth !== this._undoDepth) {
      if (snap.undoDepth < this._undoDepth) {
        let steps = this._undoDepth - snap.undoDepth;
        let nativeOk = true;
        while (steps > 0) {
          if (!raw.canUndo() || !raw.undo()) {
            nativeOk = false;
            break;
          }
          this._undoDepth -= 1;
          steps -= 1;
        }
        if (nativeOk && this._undoDepth === snap.undoDepth) {
          this.restoreSnapshotMetadata(snap);
          return true;
        }
      } else if (snap.undoDepth > this._undoDepth) {
        let steps = snap.undoDepth - this._undoDepth;
        let nativeOk = true;
        while (steps > 0) {
          if (!raw.canRedo() || !raw.redo()) {
            nativeOk = false;
            break;
          }
          this._undoDepth += 1;
          steps -= 1;
        }
        if (nativeOk && this._undoDepth === snap.undoDepth) {
          this.restoreSnapshotMetadata(snap);
          return true;
        }
      }
    }
    const restored = new HwpDocument(snap.bytes);
    const prevRaw = this.rawDoc;
    this.rawDoc = restored;
    this.doc = this.buildDocAdapter(restored);
    this._sourceFormat = snap.sourceFormat;
    this._undoDepth = 0;
    this._timelineId += 1;
    this.restoreSnapshotMetadata(snap);
    if (prevRaw) {
      try {
        prevRaw.free();
      } catch {
        /* noop */
      }
    }
    return true;
  }

  private restoreSnapshotMetadata(snap: StoredSnapshot): void {
    this.pageNumberBySection.clear();
    for (const [k, v] of snap.pageNumbers) this.pageNumberBySection.set(k, { ...v });
    this.sectionDefs.clear();
    for (const [k, v] of snap.sectionDefs) this.sectionDefs.set(k, { ...v });
    this._fileName = snap.fileName;
    this.invalidateCaches();
  }

  discardSnapshot(id: number): void {
    this.snapshots.delete(id);
  }

  captureDeleteRange(_sec: number, _startPara: number, _endPara: number): number {
    return this.saveSnapshot();
  }

  restoreDeleteFragment(id: number): boolean {
    return this.restoreSnapshot(id);
  }

  discardDeleteFragment(id: number): void {
    this.discardSnapshot(id);
  }

  captureSectionRaw(_sec: number): number {
    return this.saveSnapshot();
  }

  restoreSectionRaw(id: number): boolean {
    return this.restoreSnapshot(id);
  }

  discardSectionRaw(id: number): void {
    this.discardSnapshot(id);
  }

  discardBorderPaintUndo(_id: number): void {}

  refreshLayout(): void {
    this.invalidateCaches();
  }

  beginDeferredPagination(_budget?: number): DeferredPaginationResult {
    return { ok: true, status: 'complete', revision: this._revision, fragmentsProcessed: 0, pageCount: this.pageCount };
  }

  flushDeferredPagination(): DeferredPaginationResult {
    return { ok: true, status: 'complete', revision: this._revision, fragmentsProcessed: 0, pageCount: this.pageCount };
  }

  cancelDeferredPagination(): boolean {
    return false;
  }

  // ── Export ───────────────────────────────────────────────────────────────

  exportHwp(): Uint8Array {
    this.onBeforeExport?.();
    return this.requireRaw().exportHwp();
  }

  exportHwpx(): Uint8Array {
    this.onBeforeExport?.();
    return this.requireRaw().exportHwpx();
  }

  exportHwpWithPassword(password: string): Uint8Array {
    this.onBeforeExport?.();
    return this.requireRaw().exportHwpWithPassword(password);
  }

  exportHwpxWithPassword(password: string): Uint8Array {
    this.onBeforeExport?.();
    return this.requireRaw().exportHwpxWithPassword(password);
  }

  exportHml(): Uint8Array {
    throw new Error('HML export is not supported in this build.');
  }

  exportHwpVerify(): string {
    const bytes = this.exportHwp();
    const before = this.pageCount;
    const probe = new HwpDocument(bytes);
    try {
      const after = probe.pageCount();
      return JSON.stringify({ bytesLen: bytes.length, pageCountBefore: before, pageCountAfter: after, recovered: after > 0 });
    } finally {
      probe.free();
    }
  }
}
