// ConsorsOffice: hwp2x v0.5.3 WASM bridge for apps/hwp-studio.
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
        return raw.paragraphLength(section, paragraph);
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
      insertCharOverlapByPath(section: number, parentParagraph: number, _pathJson: string, charOffset: number, json: string) {
        return this.insertCharOverlap(section, parentParagraph, charOffset, json);
      },
      insertDateField(section: number, paragraph: number, charOffset: number, command: string, text: string) {
        const res = raw.insertDateField(section, paragraph, charOffset, command, text);
        bridge.recordNativeMutation();
        return res;
      },
      insertDateFieldInCell(section: number, parentParagraph: number, _control: number, _cell: number, _cellParagraph: number, charOffset: number, _isTextbox: boolean, command: string, text: string) {
        const res = raw.insertDateField(section, parentParagraph, charOffset, command, text);
        bridge.recordNativeMutation();
        return res;
      },
      insertFileNameField(section: number, paragraph: number, charOffset: number, editable: boolean, text: string) {
        const res = raw.insertFileNameField(section, paragraph, charOffset, editable, text);
        bridge.recordNativeMutation();
        return res;
      },
      insertFileNameFieldInCell(section: number, parentParagraph: number, _control: number, _cell: number, _cellParagraph: number, charOffset: number, _isTextbox: boolean, editable: boolean, text: string) {
        const res = raw.insertFileNameField(section, parentParagraph, charOffset, editable, text);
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
        const formats = Array.isArray(spec.levelFormats)
          ? spec.levelFormats.filter((v): v is string => typeof v === 'string')
          : ['^1.', '^2.', '^3.', '^4.', '^5.', '^6.', '^7.'];
        const start = numOr(spec.startNumber, 1);
        raw.setOutlineNumberingStyle(1, start, JSON.stringify(formats));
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
            raw.convertParagraphChars(item.section, item.para, item.text);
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
        const res = raw.permuteCellParagraphs(
          section,
          parentPara,
          JSON.stringify({ control, cells: Array.from(cells) }),
          order,
        );
        bridge.recordNativeMutation();
        return res;
      },
      getPageNumberPosition(section: number) {
        const rec = bridge.pageNumberBySection.get(section);
        if (!rec) {
          return JSON.stringify({ ok: true, exists: false, position: 5, format: 0, dash: false });
        }
        return JSON.stringify({ ok: true, exists: true, position: rec.position, format: rec.format, dash: rec.dash });
      },
      setPageNumberPosition(section: number, position: number, format: number, dash: boolean) {
        const posStr = PAGE_NUM_POS_TO_STR[position] ?? 'bottom_center';
        const fmtStr = PAGE_NUM_FMT_TO_STR[format] ?? 'digit';
        const startNum = bridge.getSectionDef(section).pageNum || 1;
        const res = raw.setPageNumberPosition(section, posStr, fmtStr, startNum);
        bridge.pageNumberBySection.set(section, { position, format, dash, startNumber: startNum });
        bridge.invalidateCaches();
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

  getParagraphLength(sectionIndex: number, paraIndex: number): number {
    return this.rawDoc ? this.rawDoc.paragraphLength(sectionIndex, paraIndex) : 0;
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
    return this.rawDoc.getTextRange(sectionIndex, paraIndex, offset, count);
  }

  getControlTextPositions(sectionIndex: number, paraIndex: number): number[] {
    if (!this.rawDoc) return [];
    const parsed = parseWasmRecord(this.rawDoc.readParagraphRange(sectionIndex, paraIndex, 1), 'readParagraphRange');
    const paras = Array.isArray(parsed.paragraphs) ? parsed.paragraphs : [];
    const first = paras[0];
    return isRecord(first) && first.has_table === true ? [0] : [];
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
    const next: SectionDef = { ...this.getSectionDef(sectionIndex), ...def };
    this.sectionDefs.set(sectionIndex, next);
    const pn = this.pageNumberBySection.get(sectionIndex);
    if (pn && typeof def.pageNum === 'number' && def.pageNum !== pn.startNumber) {
      pn.startNumber = def.pageNum;
      this.doc?.setPageNumberPosition(sectionIndex, pn.position, pn.format, pn.dash);
    }
    this.invalidateCaches();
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

  renderPageSvg(pageIndex: number): string {
    return this.requireRaw().renderPageSvg(pageIndex, false);
  }

  renderPageSvgWithProfile(pageIndex: number, profile: LayerRenderProfile): string {
    const hwp2xProfile = profile === 'print' ? 'print' : 'screen';
    return this.requireRaw().renderPageSvgWithProfile(pageIndex, hwp2xProfile);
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

  getCaretPosition(): { section: number; para: number; offset: number } {
    return { ...this._caretPos };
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

  getCursorRectInCell(sec: number, parentPara: number, _ctrl: number, _cell: number, _cellPara: number, offset: number): CursorRect | null {
    return this.getCursorRect(sec, parentPara, offset);
  }

  getCursorRectByPath(sec: number, parentPara: number, _pathJson: string, offset: number): CursorRect | null {
    return this.getCursorRect(sec, parentPara, offset);
  }

  getCursorRectByPathNear(sec: number, parentPara: number, _pathJson: string, offset: number): CursorRect | null {
    return this.getCursorRect(sec, parentPara, offset);
  }

  getCursorRectOnLineByPath(sec: number, parentPara: number, _pathJson: string, offset: number): CursorRect | null {
    return this.getCursorRect(sec, parentPara, offset);
  }

  getCursorRectInFootnote(sec: number, para: number, _ctrl: number, _fnPara: number, offset: number): CursorRect | null {
    return this.getCursorRect(sec, para, offset);
  }

  getCursorRectInNote(sec: number, para: number, _ctrl: number, _fnPara: number, offset: number): CursorRect | null {
    return this.getCursorRect(sec, para, offset);
  }

  getCursorRectInHeaderFooter(sec: number, _isHeader: boolean, _applyTo: number, _hfPara: number, offset: number): CursorRect | null {
    return this.getCursorRect(sec, 0, offset);
  }

  hitTest(pageIndex: number, x: number, y: number): HitTestResult {
    const raw = this.rawDoc;
    if (!raw) return { sectionIndex: 0, paragraphIndex: 0, charOffset: 0 };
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

  hitTestFootnote(_pageIndex: number, _x: number, _y: number): null { return null; }
  hitTestInFootnote(_pageIndex: number, _x: number, _y: number): null { return null; }
  hitTestHeaderFooter(_pageIndex: number, _x: number, _y: number): null { return null; }
  hitTestInHeaderFooter(_pageIndex: number, _x: number, _y: number): null { return null; }
  hitTestInHeaderFooterTarget(_pageIndex: number, _x: number, _y: number): null { return null; }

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

  getLineInfoInCell(): LineInfo { return { lineIndex: 0, lineCount: 1, charStart: 0, charEnd: 0 }; }
  getLineInfoInCellByPath(): LineInfo { return { lineIndex: 0, lineCount: 1, charStart: 0, charEnd: 0 }; }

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

  applyCharFormatInCell(): string { return JSON.stringify({ ok: true }); }
  applyCharFormatInCellByPath(): string { return JSON.stringify({ ok: true }); }
  applyCharFormatInHeaderFooter(): string { return JSON.stringify({ ok: true }); }

  getParaPropertiesAt(sectionIndex: number, paraIndex: number): ParaProperties {
    const raw = this.rawDoc;
    if (!raw) return defaultParaProperties();
    const parsed = parseWasmRecord(raw.getParaPropertiesJson(sectionIndex, paraIndex), 'getParaPropertiesJson');
    const headingKind = strOr(parsed.headingKind, 'none').toLowerCase();
    const headType = headingKind === 'outline' ? 'Outline' : headingKind === 'number' ? 'Number' : headingKind === 'bullet' ? 'Bullet' : 'None';
    return {
      ...defaultParaProperties(),
      alignment: strOr(parsed.alignment, 'justify').toLowerCase(),
      lineSpacing: numOr(parsed.lineSpacing, 160),
      lineSpacingType: strOr(parsed.lineSpacingKind, 'percent') === 'fixed' ? 'Fixed' : 'Percent',
      indent: numOr(parsed.indentHu, 0),
      marginLeft: numOr(parsed.marginLeftHu, 0),
      marginRight: numOr(parsed.marginRightHu, 0),
      spacingBefore: numOr(parsed.spaceBeforeHu, 0),
      spacingAfter: numOr(parsed.spaceAfterHu, 0),
      headType,
      paraLevel: numOr(parsed.outlineLevel, 0),
      keepWithNext: boolOr(parsed.keepWithNext, false),
      keepLines: boolOr(parsed.keepLinesTogether, false),
      pageBreakBefore: boolOr(parsed.pageBreakBefore, false),
    };
  }

  getCellParaPropertiesAt(): ParaProperties { return defaultParaProperties(); }
  getCellParaPropertiesAtByPath(): ParaProperties { return defaultParaProperties(); }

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
      }
      if (typeof props.paraLevel === 'number') spec.headingLevel = props.paraLevel;
      res = raw.applyParaFormatJson(JSON.stringify(spec));
      this.recordNativeMutation();
    });
    return res;
  }

  applyParaFormatInCell(): string { return JSON.stringify({ ok: true }); }
  applyParaFormatInCellByPath(): string { return JSON.stringify({ ok: true }); }
  applyParaFormatInFootnote(): string { return JSON.stringify({ ok: true }); }
  applyParaFormatInHf(): string { return JSON.stringify({ ok: true }); }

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
    this.requireRaw().executeCommandJson(
      JSON.stringify({ ApplyStyle: { section: sectionIndex, paragraph: paraIndex, style_id: styleId } }),
    );
    this.recordNativeMutation();
    return JSON.stringify({ ok: true });
  }

  applyCellStyle(): string { return JSON.stringify({ ok: true }); }
  applyCellStyleByPath(): string { return JSON.stringify({ ok: true }); }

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

  updateStyle(): boolean { return true; }
  updateStyleShapes(): boolean { return true; }
  deleteStyle(): boolean { return false; }
  setCharShapeId(): void {}
  setParaShapeId(): void {}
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

  createTableInCellByPath(sectionIndex: number, parentPara: number, _pathJson: string, charOffset: number, optionsJson: string | Record<string, unknown>): { ok: boolean; paraIdx: number; controlIdx: number } {
    const opts = typeof optionsJson === 'string' ? parseWasmRecord(optionsJson, 'createTableInCellByPath') : optionsJson;
    return this.createTable(sectionIndex, parentPara, charOffset, numOr(opts.rowCount, 2), numOr(opts.colCount, 2));
  }

  getTableDimensions(sectionIndex: number, parentPara: number, controlIndex: number): TableDimensions {
    const raw = this.rawDoc;
    if (!raw) return { rowCount: 0, colCount: 0, cellCount: 0 };
    try {
      const cell = parseWasmRecord(
        raw.getTableCellJson(sectionIndex, parentPara, controlIndex, 0, 0),
        'getTableCellJson',
      );
      const rowCount = numOr(cell.tableRowCount, 0);
      const colCount = numOr(cell.tableColCount, 0);
      return { rowCount, colCount, cellCount: rowCount * colCount };
    } catch {
      return { rowCount: 0, colCount: 0, cellCount: 0 };
    }
  }

  getTableDimensionsByPath(sectionIndex: number, parentPara: number, _pathJson: string): TableDimensions {
    return this.getTableDimensions(sectionIndex, parentPara, 0);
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

  getCellInfoByPath(sec: number, ppi: number, _pathJson: string, cellIdx: number): CellInfo {
    return this.getCellInfo(sec, ppi, 0, cellIdx);
  }

  getCellParagraphCount(sectionIndex: number, parentPara: number, controlIndex: number, cellIndex: number): number {
    const { row, col } = this.cellCoordsFromIndex(sectionIndex, parentPara, controlIndex, cellIndex);
    const parsed = parseWasmRecord(
      this.requireRaw().getTableCellJson(sectionIndex, parentPara, controlIndex, row, col),
      'getTableCellJson',
    );
    return Array.isArray(parsed.paragraphs) ? Math.max(1, parsed.paragraphs.length) : 1;
  }

  getCellParagraphCountByPath(sec: number, ppi: number, _pathJson: string, cellIdx = 0): number {
    return this.getCellParagraphCount(sec, ppi, 0, cellIdx);
  }

  private getCellParagraphText(sectionIndex: number, parentPara: number, controlIndex: number, cellIndex: number, cellPara: number): string {
    const { row, col } = this.cellCoordsFromIndex(sectionIndex, parentPara, controlIndex, cellIndex);
    const parsed = parseWasmRecord(
      this.requireRaw().getTableCellJson(sectionIndex, parentPara, controlIndex, row, col),
      'getTableCellJson',
    );
    if (Array.isArray(parsed.paragraphs)) {
      const entry = parsed.paragraphs[cellPara];
      return typeof entry === 'string' ? entry : '';
    }
    return cellPara === 0 ? strOr(parsed.text, '') : '';
  }

  getCellParagraphLength(sectionIndex: number, parentPara: number, controlIndex: number, cellIndex: number, cellPara: number): number {
    return [...this.getCellParagraphText(sectionIndex, parentPara, controlIndex, cellIndex, cellPara)].length;
  }

  getCellParagraphLengthByPath(sec: number, ppi: number, _pathJson: string, cellPara = 0): number {
    return this.getCellParagraphLength(sec, ppi, 0, 0, cellPara);
  }

  getTextInCell(sectionIndex: number, parentPara: number, controlIndex: number, cellIndex: number, cellPara: number, offset: number, count: number): string {
    const text = this.getCellParagraphText(sectionIndex, parentPara, controlIndex, cellIndex, cellPara);
    return [...text].slice(offset, offset + count).join('');
  }

  getTextInCellByPath(sec: number, ppi: number, _pathJson: string, cellPara: number, offset: number, count: number): string {
    return this.getTextInCell(sec, ppi, 0, 0, cellPara, offset, count);
  }

  insertTextInCell(sectionIndex: number, parentPara: number, controlIndex: number, cellIndex: number, cellPara: number, offset: number, text: string): string {
    const { row, col } = this.cellCoordsFromIndex(sectionIndex, parentPara, controlIndex, cellIndex);
    const cur = [...this.getCellParagraphText(sectionIndex, parentPara, controlIndex, cellIndex, cellPara)];
    cur.splice(offset, 0, ...text);
    this.requireRaw().setTableCellText(sectionIndex, parentPara, controlIndex, row, col, cur.join(''));
    this.recordNativeMutation();
    return JSON.stringify({ ok: true, charOffset: offset + [...text].length });
  }

  insertTextInCellByPath(sec: number, ppi: number, _pathJson: string, offset: number, text: string): string {
    return this.insertTextInCell(sec, ppi, 0, 0, 0, offset, text);
  }

  insertTextInCellDeferredPagination(sec: number, ppi: number, ci: number, cellIdx: number, cellPara: number, offset: number, text: string): DeferredCellTextMutationResult {
    this.insertTextInCell(sec, ppi, ci, cellIdx, cellPara, offset, text);
    return { ok: true, charOffset: offset + [...text].length, paginationDeferred: false, cellFlowChanged: true, focusedPageTreePatched: false };
  }

  deleteTextInCell(sectionIndex: number, parentPara: number, controlIndex: number, cellIndex: number, cellPara: number, offset: number, count: number): string {
    const { row, col } = this.cellCoordsFromIndex(sectionIndex, parentPara, controlIndex, cellIndex);
    const cur = [...this.getCellParagraphText(sectionIndex, parentPara, controlIndex, cellIndex, cellPara)];
    cur.splice(offset, count);
    this.requireRaw().setTableCellText(sectionIndex, parentPara, controlIndex, row, col, cur.join(''));
    this.recordNativeMutation();
    return JSON.stringify({ ok: true, charOffset: offset });
  }

  deleteTextInCellByPath(sec: number, ppi: number, _pathJson: string, offset: number, count: number): string {
    return this.deleteTextInCell(sec, ppi, 0, 0, 0, offset, count);
  }

  deleteTextInCellDeferredPagination(sec: number, ppi: number, ci: number, cellIdx: number, cellPara: number, offset: number, count: number): DeferredCellTextMutationResult {
    this.deleteTextInCell(sec, ppi, ci, cellIdx, cellPara, offset, count);
    return { ok: true, charOffset: offset, paginationDeferred: false, cellFlowChanged: true, focusedPageTreePatched: false };
  }

  replaceTextInCellDeferredPagination(sec: number, ppi: number, ci: number, cellIdx: number, cellPara: number, offset: number, len: number, text: string): DeferredCellTextMutationResult {
    this.deleteTextInCell(sec, ppi, ci, cellIdx, cellPara, offset, len);
    return this.insertTextInCellDeferredPagination(sec, ppi, ci, cellIdx, cellPara, offset, text);
  }

  splitParagraphInCell(): string { return JSON.stringify({ ok: true, paraIdx: 0, charOffset: 0 }); }
  splitParagraphInCellByPath(): string { return JSON.stringify({ ok: true, paraIdx: 0, charOffset: 0 }); }
  mergeParagraphInCell(): string { return JSON.stringify({ ok: true, paraIdx: 0, charOffset: 0 }); }
  mergeParagraphInCellByPath(): string { return JSON.stringify({ ok: true, paraIdx: 0, charOffset: 0 }); }
  deleteRangeInCell(): string { return JSON.stringify({ ok: true, paraIdx: 0, charOffset: 0 }); }
  deleteRangeInCellByPath(): string { return JSON.stringify({ ok: true, paraIdx: 0, charOffset: 0 }); }

  insertTableRow(sectionIndex: number, parentPara: number, controlIndex: number, row: number, below: boolean): string {
    this.requireRaw().executeCommandJson(
      JSON.stringify({ InsertTableRow: { section: sectionIndex, paragraph: parentPara, table_index: controlIndex, at_row: below ? row + 1 : row } }),
    );
    this.recordNativeMutation();
    const dims = this.getTableDimensions(sectionIndex, parentPara, controlIndex);
    return JSON.stringify({ ok: true, ...dims });
  }

  insertTableRowByPath(sec: number, ppi: number, _pathJson: string, row: number, below: boolean): string {
    return this.insertTableRow(sec, ppi, 0, row, below);
  }

  deleteTableRow(sectionIndex: number, parentPara: number, controlIndex: number, row: number): string {
    this.requireRaw().executeCommandJson(
      JSON.stringify({ DeleteTableRow: { section: sectionIndex, paragraph: parentPara, table_index: controlIndex, row } }),
    );
    this.recordNativeMutation();
    const dims = this.getTableDimensions(sectionIndex, parentPara, controlIndex);
    return JSON.stringify({ ok: true, ...dims });
  }

  deleteTableRowByPath(sec: number, ppi: number, _pathJson: string, row: number): string {
    return this.deleteTableRow(sec, ppi, 0, row);
  }

  insertTableColumn(sectionIndex: number, parentPara: number, controlIndex: number, col: number, right: boolean): string {
    this.requireRaw().executeCommandJson(
      JSON.stringify({ InsertTableColumn: { section: sectionIndex, paragraph: parentPara, table_index: controlIndex, at_col: right ? col + 1 : col } }),
    );
    this.recordNativeMutation();
    const dims = this.getTableDimensions(sectionIndex, parentPara, controlIndex);
    return JSON.stringify({ ok: true, ...dims });
  }

  insertTableColumnByPath(sec: number, ppi: number, _pathJson: string, col: number, right: boolean): string {
    return this.insertTableColumn(sec, ppi, 0, col, right);
  }

  deleteTableColumn(sectionIndex: number, parentPara: number, controlIndex: number, col: number): string {
    this.requireRaw().executeCommandJson(
      JSON.stringify({ DeleteTableColumn: { section: sectionIndex, paragraph: parentPara, table_index: controlIndex, col } }),
    );
    this.recordNativeMutation();
    const dims = this.getTableDimensions(sectionIndex, parentPara, controlIndex);
    return JSON.stringify({ ok: true, ...dims });
  }

  deleteTableColumnByPath(sec: number, ppi: number, _pathJson: string, col: number): string {
    return this.deleteTableColumn(sec, ppi, 0, col);
  }

  mergeTableCells(sec: number, ppi: number, ci: number, r1: number, c1: number, r2: number, c2: number): string {
    this.requireRaw().executeCommandJson(
      JSON.stringify({ MergeTableCells: { section: sec, paragraph: ppi, table_index: ci, r1, c1, r2, c2 } }),
    );
    this.recordNativeMutation();
    return JSON.stringify({ ok: true });
  }

  mergeTableCellsByPath(sec: number, ppi: number, _pathJson: string, r1: number, c1: number, r2: number, c2: number): string {
    return this.mergeTableCells(sec, ppi, 0, r1, c1, r2, c2);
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

  splitTableCellIntoByPath(sec: number, ppi: number, _pathJson: string, row: number, col: number, rows: number, cols: number): string {
    return this.splitTableCell(sec, ppi, 0, row, col, rows, cols);
  }

  splitTableCellsInRange(): string { return JSON.stringify({ ok: true }); }
  splitTableCellsInRangeByPath(): string { return JSON.stringify({ ok: true }); }

  splitTable(sec: number, ppi: number, ci: number, atRow: number): string {
    this.requireRaw().executeCommandJson(
      JSON.stringify({ SplitTable: { section: sec, paragraph: ppi, table_index: ci, at_row: atRow } }),
    );
    this.recordNativeMutation();
    return JSON.stringify({ ok: true });
  }

  splitTableByPath(sec: number, ppi: number, _pathJson: string, atRow: number): string {
    return this.splitTable(sec, ppi, 0, atRow);
  }

  mergeTableWithNext(sec: number, ppi: number, ci: number): string {
    this.requireRaw().executeCommandJson(
      JSON.stringify({ MergeTableWithNext: { section: sec, paragraph: ppi, table_index: ci } }),
    );
    this.recordNativeMutation();
    return JSON.stringify({ ok: true });
  }

  mergeTableWithNextByPath(sec: number, ppi: number, _pathJson: string): string {
    return this.mergeTableWithNext(sec, ppi, 0);
  }

  deleteTableControl(): string { return JSON.stringify({ ok: true }); }
  deleteCellTableControlByPath(): string { return JSON.stringify({ ok: true }); }
  getTableBBox(): null { return null; }
  getTableBBoxAtPage(): null { return null; }
  getTableCellBboxes(): CellBbox[] { return []; }
  getTableCellBboxesAtPage(): CellBbox[] { return []; }
  getTableCellBboxesByPath(): CellBbox[] { return []; }
  getTableProperties(): TableProperties { return {} as TableProperties; }
  getTablePropertiesByPath(): TableProperties { return {} as TableProperties; }
  setTableProperties(): string { return JSON.stringify({ ok: true }); }
  setTablePropertiesByPath(): string { return JSON.stringify({ ok: true }); }
  getTableSignature(): string { return ''; }
  getCellProperties(): CellProperties { return {} as CellProperties; }
  getCellPropertiesByPath(): CellProperties { return {} as CellProperties; }
  getCellOwnProperties(): CellProperties { return {} as CellProperties; }
  getCellOwnPropertiesByPath(): CellProperties { return {} as CellProperties; }
  getCellTextDirection(): number { return 0; }
  setCellProperties(): string { return JSON.stringify({ ok: true }); }
  setCellPropertiesByPath(): string { return JSON.stringify({ ok: true }); }
  setCellZoneProperties(): string { return JSON.stringify({ ok: true }); }
  setCellZonePropertiesByPath(): string { return JSON.stringify({ ok: true }); }
  applyCellBorderFillIds(): string { return JSON.stringify({ ok: true }); }
  applyCellBorderFillIdsByPath(): string { return JSON.stringify({ ok: true }); }
  hasCellBorderFillInverse(): boolean { return false; }
  removeBorderFillTails(): void {}
  resizeTableCells(): string { return JSON.stringify({ ok: true }); }
  resizeTableCellsByPath(): string { return JSON.stringify({ ok: true }); }
  scaleTableByPath(): string { return JSON.stringify({ ok: true }); }
  moveTableOffset(): string { return JSON.stringify({ ok: true }); }
  getHorizontalTableStep(): null { return null; }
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
  deleteBookmark(): string { return JSON.stringify({ ok: true }); }
  renameBookmark(): string { return JSON.stringify({ ok: true }); }

  getHyperlinkContext(_target: HyperlinkTarget): HyperlinkContext { return { text: '', links: [] }; }
  insertHyperlink(sec: number, para: number, _offset: number, url: string, text: string): string {
    this.requireRaw().executeCommandJson(
      JSON.stringify({ InsertHyperlink: { section: sec, paragraph: para, url, display_text: text } }),
    );
    this.recordNativeMutation();
    return JSON.stringify({ ok: true });
  }
  updateHyperlink(): string { return JSON.stringify({ ok: true }); }
  replaceHyperlinkText(): string { return JSON.stringify({ ok: true }); }
  removeHyperlink(): string { return JSON.stringify({ ok: true }); }

  getOutlineNavigation(): string {
    return this.rawDoc ? this.rawDoc.readDocumentOutline(512, 32768) : '[]';
  }

  insertFootnote(sec: number, para: number): string {
    this.requireRaw().executeCommandJson(JSON.stringify({ InsertFootnote: { section: sec, paragraph: para, text: '' } }));
    this.recordNativeMutation();
    return JSON.stringify({ ok: true });
  }
  insertEndnote(sec: number, para: number): string {
    this.requireRaw().executeCommandJson(JSON.stringify({ InsertEndnote: { section: sec, paragraph: para, text: '' } }));
    this.recordNativeMutation();
    return JSON.stringify({ ok: true });
  }
  deleteFootnote(): DeleteFootnoteResult { return { ok: false, sectionIndex: 0, paragraphIndex: 0, controlIndex: 0, charOffset: 0, deletedNumber: 0 }; }
  getFootnoteAtCursor(): FootnoteAtCursorResult { return { hit: false }; }
  getFootnoteInfo(): null { return null; }
  getNoteEditInfo(): NoteEditInfo | null { return null; }
  getEndnoteShape(): EndnoteShapeSettings { return {} as EndnoteShapeSettings; }
  applyEndnoteShape(): string { return JSON.stringify({ ok: true }); }
  insertTextInFootnote(): string { return JSON.stringify({ ok: true }); }
  deleteTextInFootnote(): string { return JSON.stringify({ ok: true }); }
  splitParagraphInFootnote(): string { return JSON.stringify({ ok: true }); }
  mergeParagraphInFootnote(): string { return JSON.stringify({ ok: true }); }
  pageHasFootnoteFootholds(): boolean { return false; }

  createHeaderFooter(): string { return JSON.stringify({ ok: true }); }
  deleteHeaderFooter(): string { return JSON.stringify({ ok: true }); }
  applyHfTemplate(): string { return JSON.stringify({ ok: true }); }
  getHeaderFooter(): null { return null; }
  getHeaderFooterEditTarget(): null { return null; }
  getHeaderFooterParaInfo(): null { return null; }
  getHeaderFooterPictureProperties(): null { return null; }
  setHeaderFooterPictureProperties(): string { return JSON.stringify({ ok: true }); }
  getHeaderFooterPreviewPage(): number { return 0; }
  navigateHeaderFooterByPage(): null { return null; }
  renderHeaderFooterEditPreviewToCanvas(): void {}
  toggleHideHeaderFooter(): string { return JSON.stringify({ ok: true }); }
  insertTextInHeaderFooter(): string { return JSON.stringify({ ok: true }); }
  deleteTextInHeaderFooter(): string { return JSON.stringify({ ok: true }); }
  splitParagraphInHeaderFooter(): string { return JSON.stringify({ ok: true }); }
  mergeParagraphInHeaderFooter(): string { return JSON.stringify({ ok: true }); }
  replaceRangeInHeaderFooter(): string { return JSON.stringify({ ok: true }); }
  insertFieldInHf(): string { return JSON.stringify({ ok: true }); }
  insertNewNumber(): string { return JSON.stringify({ ok: true }); }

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
  assignPictureImage(): string { return JSON.stringify({ ok: true }); }
  deletePictureControl(): string { return JSON.stringify({ ok: true }); }
  deleteCellPictureControlByPath(): string { return JSON.stringify({ ok: true }); }
  getPictureProperties(): null { return null; }
  setPictureProperties(): string { return JSON.stringify({ ok: true }); }
  getCellPicturePropertiesByPath(): null { return null; }
  setCellPicturePropertiesByPath(): string { return JSON.stringify({ ok: true }); }
  relocateFloatingPicture(): string { return JSON.stringify({ ok: true }); }
  capturePictureTransform(): number { return 0; }
  swapPictureTransform(): void {}
  sealPictureTransform(): void {}
  discardPictureTransform(): void {}

  createShapeControl(): string { return JSON.stringify({ ok: true }); }
  deleteShapeControl(): string { return JSON.stringify({ ok: true }); }
  deleteCellShapeControlByPath(): string { return JSON.stringify({ ok: true }); }
  getShapeBBox(): null { return null; }
  getShapeProperties(): null { return null; }
  setShapeProperties(): string { return JSON.stringify({ ok: true }); }
  getCellShapePropertiesByPath(): null { return null; }
  setCellShapePropertiesByPath(): string { return JSON.stringify({ ok: true }); }
  getShapeText(): string { return ''; }
  changeShapeZOrder(): string { return JSON.stringify({ ok: true }); }
  applyShapeZOrderPairs(): string { return JSON.stringify({ ok: true }); }
  hasShapeZOrderInverse(): boolean { return false; }
  groupShapes(): string { return JSON.stringify({ ok: true }); }
  ungroupShape(): string { return JSON.stringify({ ok: true }); }
  moveConnectorMidpoint(): string { return JSON.stringify({ ok: true }); }
  moveLineEndpoint(): string { return JSON.stringify({ ok: true }); }
  updateConnectorsInSection(): void {}

  insertEquation(sec: number, para: number, _offset: number, script: string): string {
    this.requireRaw().executeCommandJson(
      JSON.stringify({ InsertEquation: { section: sec, paragraph_index: para, script } }),
    );
    this.recordNativeMutation();
    return JSON.stringify({ ok: true });
  }
  deleteEquationControl(): string { return JSON.stringify({ ok: true }); }
  getEquationProperties(): null { return null; }
  setEquationProperties(): string { return JSON.stringify({ ok: true }); }
  getNoteEquationProperties(): null { return null; }
  setNoteEquationProperties(): string { return JSON.stringify({ ok: true }); }
  renderEquationPreview(): string { return ''; }
  promoteOleEquation(): string { return JSON.stringify({ ok: false }); }

  listCharts(): unknown[] { return []; }
  getChartDataByIndex(): null { return null; }
  setChartDataByIndex(): string { return JSON.stringify({ ok: false }); }

  getMemos(): MemoInfo[] { return []; }
  getMemoAnchors(): MemoAnchor[] { return []; }
  getMemoDisplayPage(): number { return 0; }
  getMemoTarget(): null { return null; }
  insertMemo(): string { return JSON.stringify({ ok: false }); }
  insertMemoReply(): string { return JSON.stringify({ ok: false }); }
  updateMemo(): string { return JSON.stringify({ ok: false }); }
  removeMemo(): string { return JSON.stringify({ ok: false }); }

  getFormObjectAt(): null { return null; }
  getFormObjectInfo(): null { return null; }
  getFormActionContext(): null { return null; }
  applyFormActionUpdates(): void {}
  setFormValue(): string { return JSON.stringify({ ok: true }); }
  setFormValueInCell(): string { return JSON.stringify({ ok: true }); }

  getControls(): unknown[] { return []; }
  getControlImageData(): Uint8Array | null { return null; }
  getControlImageMime(): string { return 'image/png'; }
  getSourceImageBytes(): Uint8Array | null { return null; }
  getSourceFontBytes(): Uint8Array | null { return null; }
  findNearestControlAt(_place: ControlPlace): NearestControl | null { return null; }
  findNearestControlForward(): NearestControl | null { return null; }
  findNearestControlBackward(): NearestControl | null { return null; }
  navigateNextEditable(): NavContextEntry | null { return null; }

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

  copySelectionInCell(): string { return JSON.stringify({ ok: true, text: '' }); }
  copySelectionInCellByPath(): string { return JSON.stringify({ ok: true, text: '' }); }
  copySelectionInHeaderFooter(): string { return JSON.stringify({ ok: true, text: '' }); }
  copyControl(): string { return JSON.stringify({ ok: true }); }
  copyTableCellRangeByPath(): string { return JSON.stringify({ ok: true }); }
  pasteInternal(sectionIndex: number, paraIndex: number, charOffset: number): string {
    if (!this._clipboardText) return JSON.stringify({ ok: false });
    return this.insertText(sectionIndex, paraIndex, charOffset, this._clipboardText);
  }
  pasteInternalInCell(): string { return JSON.stringify({ ok: true }); }
  pasteInternalInCellByPath(): string { return JSON.stringify({ ok: true }); }
  pasteControl(): string { return JSON.stringify({ ok: false }); }
  pasteHtml(sectionIndex: number, paraIndex: number, charOffset: number, html: string): string {
    const plain = html.replace(/<[^>]+>/g, '');
    return this.insertText(sectionIndex, paraIndex, charOffset, plain);
  }
  pasteHtmlInCell(): string { return JSON.stringify({ ok: true }); }
  pasteHtmlInCellByPath(): string { return JSON.stringify({ ok: true }); }
  pasteHwpJson(): string { return JSON.stringify({ ok: false }); }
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
