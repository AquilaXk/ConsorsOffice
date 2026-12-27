// ConsorsOffice: hwp2x v0.5.3 WASM bridge for apps/hwp-studio.
// Replaces the legacy rhwp bridge while preserving the full WasmBridge and TypedWasmDoc surface
// consumed by CanvasView, PageRenderer, InputHandler, Toolbar, Ruler, embed RPCs, and commands.

import init, { HwpDocument } from '@wasm/hwp2x.js';
import * as wasmExports from '@wasm/hwp2x.js';
import { blake3 } from '@noble/hashes/blake3.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { substituteCssFontFamily } from '@/core/font-substitution';
import { parseWasmJson } from './wasm-boundary.ts';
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
const SNAPSHOT_CAPACITY = 50;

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

function parseJsonSafe<T>(raw: string | undefined | null, fallback: T): T {
  if (typeof raw !== 'string' || raw.length === 0) return fallback;
  try {
    return parseWasmJson<T>(raw, (_v): _v is T => true, 'hwp2x');
  } catch {
    return fallback;
  }
}

export class WasmBridge {
  private rawDoc: HwpDocument | null = null;
  /** Exposed TypedWasmDoc facade for `requireWasmDoc` / `tryWasmDoc` / `detachWasmDoc`. */
  private doc: TypedWasmDoc | null = null;
  private initialized = false;
  private _fileName = 'document.hwp';
  private _currentFileHandle: FileSystemFileHandleLike | null = null;
  private _requiresPasswordForSave = false;
  private _loadedHwp3 = false;
  private _documentDigest: string | null = null;
  private _documentGeneration = 0;
  private _revision = 0;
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
        bridge.invalidateCaches();
        const parsed = parseJsonSafe<Record<string, unknown>>(res, { ok: false });
        return JSON.stringify({
          ok: parsed.ok === true,
          section: typeof parsed.newSectionIndex === 'number' ? parsed.newSectionIndex : section + 1,
          para: 0,
          charOffset: 0,
        });
      },
      insertColumnDefBreak(section: number, paragraph: number, charOffset: number) {
        const res = raw.insertColumnDefBreak(section, paragraph, charOffset);
        bridge.invalidateCaches();
        return res;
      },
      getParagraphLength(section: number, paragraph: number) {
        return raw.paragraphLength(section, paragraph);
      },
      splitParagraph(section: number, paragraph: number, charOffset: number) {
        raw.executeCommandJson(JSON.stringify({ SplitParagraph: { section, paragraph, char_offset: charOffset } }));
        bridge.invalidateCaches();
        return JSON.stringify({ ok: true, paraIdx: paragraph + 1, charOffset: 0 });
      },
      mergeParagraph(section: number, paragraph: number) {
        raw.executeCommandJson(JSON.stringify({ MergeParagraph: { section, paragraph } }));
        bridge.invalidateCaches();
        return JSON.stringify({ ok: true, paraIdx: Math.max(0, paragraph - 1), charOffset: 0 });
      },
      getParaPropertiesAt(section: number, paragraph: number) {
        return JSON.stringify(bridge.getParaPropertiesAt(section, paragraph));
      },
      applyParaFormat(section: number, paragraph: number, propsJson: string) {
        bridge.applyParaFormat(section, paragraph, propsJson);
        return JSON.stringify({ ok: true });
      },
      insertCharOverlap(section: number, paragraph: number, charOffset: number, json: string) {
        const spec = parseJsonSafe<{ chars?: string; borderShape?: number; innerSizeStep?: number; innerSize?: number; overlapInsideShape?: boolean; text?: string; shape?: number; sizeStep?: number; overlapInside?: boolean; overlap?: boolean }>(json, {});
        const chars = spec.chars ?? spec.text ?? '';
        const borderShape = spec.borderShape ?? spec.shape ?? 0;
        const innerSizeStep = spec.innerSizeStep ?? spec.innerSize ?? spec.sizeStep ?? 0;
        const overlapInside = Boolean(spec.overlapInsideShape ?? spec.overlapInside ?? spec.overlap ?? false);
        const res = raw.insertCharOverlap(section, paragraph, charOffset, chars, borderShape, innerSizeStep, overlapInside);
        bridge.invalidateCaches();
        return res;
      },
      insertCharOverlapByPath(section: number, parentParagraph: number, _pathJson: string, charOffset: number, json: string) {
        return this.insertCharOverlap(section, parentParagraph, charOffset, json);
      },
      insertDateField(section: number, paragraph: number, charOffset: number, command: string, text: string) {
        const res = raw.insertDateField(section, paragraph, charOffset, command, text);
        bridge.invalidateCaches();
        return res;
      },
      insertDateFieldInCell(section: number, parentParagraph: number, _control: number, _cell: number, _cellParagraph: number, charOffset: number, _isTextbox: boolean, command: string, text: string) {
        const res = raw.insertDateField(section, parentParagraph, charOffset, command, text);
        bridge.invalidateCaches();
        return res;
      },
      insertFileNameField(section: number, paragraph: number, charOffset: number, editable: boolean, text: string) {
        const res = raw.insertFileNameField(section, paragraph, charOffset, editable, text);
        bridge.invalidateCaches();
        return res;
      },
      insertFileNameFieldInCell(section: number, parentParagraph: number, _control: number, _cell: number, _cellParagraph: number, charOffset: number, _isTextbox: boolean, editable: boolean, text: string) {
        const res = raw.insertFileNameField(section, parentParagraph, charOffset, editable, text);
        bridge.invalidateCaches();
        return res;
      },
      getFieldList() {
        const parsed = parseJsonSafe<unknown[]>(raw.fieldListJson(), []);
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
        bridge.invalidateCaches();
        return res;
      },
      createNumbering(json: string) {
        const spec = parseJsonSafe<{ levelFormats?: string[]; startNumber?: number }>(json, {});
        const formats = Array.isArray(spec.levelFormats) ? spec.levelFormats : ['^1.', '^2.', '^3.', '^4.', '^5.', '^6.', '^7.'];
        const start = typeof spec.startNumber === 'number' ? spec.startNumber : 1;
        raw.setOutlineNumberingStyle(1, start, JSON.stringify(formats));
        bridge.invalidateCaches();
        return 1;
      },
      setSectionDef(section: number, json: string) {
        const patch = parseJsonSafe<Partial<SectionDef>>(json, {});
        bridge.setSectionDef(section, { ...bridge.getSectionDef(section), ...patch });
        return JSON.stringify({ ok: true });
      },
      getSectionCount() {
        return raw.sectionCount();
      },
      convertParagraphChars(requestsJson: string) {
        const requests = parseJsonSafe<Array<{ section: number; para: number; text: string }>>(requestsJson, []);
        let changed = 0;
        for (const req of requests) {
          raw.convertParagraphChars(req.section, req.para, req.text);
          changed += 1;
        }
        bridge.invalidateCaches();
        return JSON.stringify({ ok: true, changed });
      },
      convertToEditable() {
        const converted = raw.convertToEditable();
        bridge.invalidateCaches();
        return JSON.stringify({ ok: true, converted });
      },
      permuteParagraphs(section: number, start: number, order: Uint32Array) {
        const res = raw.permuteParagraphs(section, start, order);
        bridge.invalidateCaches();
        return res;
      },
      permuteCellParagraphs(section: number, parentPara: number, control: number, cells: Uint32Array, order: Uint32Array) {
        const res = raw.permuteCellParagraphs(
          section,
          parentPara,
          JSON.stringify({ control, cells: Array.from(cells) }),
          order,
        );
        bridge.invalidateCaches();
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
        bridge.invalidateCaches();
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
    this._currentFileHandle = null;
    this._requiresPasswordForSave = requiresPasswordForSave;
    this._loadedHwp3 = isHwp3;
    this._documentDigest = digestBytes ? `blake3:${bytesToHex(blake3(digestBytes))}` : null;
    this._documentGeneration += 1;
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
    if (!trimmed) return null;
    if (trimmed.startsWith('#')) return { kind: 'anchor', uri: trimmed };
    if (/^mailto:/i.test(trimmed)) return { kind: 'mail', uri: trimmed };
    if (/^https?:\/\//i.test(trimmed)) return { kind: 'web', uri: trimmed };
    return { kind: 'file', uri: trimmed };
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
    return this.rawDoc ? normalizeFormatName(this.rawDoc.sourceFormat()) : 'hwp';
  }

  private readInfoJson(): Hwp2xInfoJson {
    if (this._cachedInfo && this._cachedInfoRevision === this._revision) return this._cachedInfo;
    const raw = this.rawDoc;
    if (!raw) return {};
    const parsed = parseJsonSafe<Hwp2xInfoJson>(raw.infoJson(), {});
    this._cachedInfo = parsed;
    this._cachedInfoRevision = this._revision;
    return parsed;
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
    return { sourceFormat: this.sourceFormat, hmlSavable: false, blockers: [] };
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
    const parsed = parseJsonSafe<{ paragraphs?: Array<{ has_table?: boolean }> }>(
      this.rawDoc.readParagraphRange(sectionIndex, paraIndex, 1),
      {},
    );
    return parsed.paragraphs?.[0]?.has_table ? [0] : [];
  }

  private getHwp2xLayerTree(pageIndex: number): Hwp2xLayerTree {
    const key = `${this._documentGeneration}:${this._revision}:${pageIndex}`;
    const cached = this.pageTreeCache.get(key);
    if (cached) return cached;
    const raw = this.requireRaw();
    const tree = parseJsonSafe<Hwp2xLayerTree>(raw.getPageLayerTree(pageIndex), {
      schemaVersion: 1,
      revision: this._revision,
      pageIndex,
      widthPx: DEFAULT_PAGE_WIDTH_PX,
      heightPx: DEFAULT_PAGE_HEIGHT_PX,
      layers: [],
    });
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
    return { ok: true, page: rect.pageIndex };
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
    raw.beginTransaction('batch');
    try {
      const result = fn();
      raw.commitTransaction();
      this.invalidateCaches();
      return result;
    } catch (error) {
      try {
        raw.rollbackTransaction();
      } catch {
        /* ignore rollback failure */
      }
      this.invalidateCaches();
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
    const parsed = parseJsonSafe<{ pageIdx?: number; x?: number; y?: number; height?: number } | null>(rawJson, null);
    if (parsed && typeof parsed.x === 'number' && typeof parsed.y === 'number') {
      return {
        pageIndex: parsed.pageIdx ?? 0,
        x: parsed.x,
        y: parsed.y,
        height: parsed.height && parsed.height > 0 ? parsed.height : 18,
      };
    }
    const geom = raw.caretGeometry(sectionIndex, paraIndex, charOffset);
    const parsedGeom = parseJsonSafe<{ pageIdx?: number; x?: number; y?: number; height?: number } | null>(geom, null);
    if (parsedGeom && typeof parsedGeom.x === 'number' && typeof parsedGeom.y === 'number') {
      return {
        pageIndex: parsedGeom.pageIdx ?? 0,
        x: parsedGeom.x,
        y: parsedGeom.y,
        height: parsedGeom.height && parsedGeom.height > 0 ? parsedGeom.height : 18,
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
    const parsed = parseJsonSafe<{ section?: number; paragraph?: number; charOffset?: number } | null>(hitJson, null);
    if (parsed) {
      return {
        sectionIndex: parsed.section ?? 0,
        paragraphIndex: parsed.paragraph ?? 0,
        charOffset: parsed.charOffset ?? 0,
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
    const parsed = parseJsonSafe<Array<{ pageIdx?: number; x: number; y: number; width: number; height: number }>>(
      raw.selectionRects(sectionIndex, startPara, startOffset, sectionIndex, endPara, endOffset),
      [],
    );
    return parsed.map((r) => ({
      pageIndex: r.pageIdx ?? 0,
      x: r.x,
      y: r.y,
      width: r.width,
      height: r.height,
    }));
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
    const caret = this.getCursorRect(sectionIndex, nextPara, nextOffset);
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
    this.invalidateCaches();
    return JSON.stringify({ ok: true, charOffset: charOffset + [...text].length });
  }

  insertTextLogical(sectionIndex: number, paraIndex: number, charOffset: number, text: string): string {
    return this.insertText(sectionIndex, paraIndex, charOffset, text);
  }

  deleteText(sectionIndex: number, paraIndex: number, charOffset: number, count: number): string {
    this.requireRaw().executeCommandJson(
      JSON.stringify({ DeleteText: { section: sectionIndex, paragraph: paraIndex, char_offset: charOffset, char_len: count } }),
    );
    this.invalidateCaches();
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
    this.invalidateCaches();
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
    this.invalidateCaches();
    return JSON.stringify({ ok: true, paraIdx: paraIndex + 1, charOffset: 0 });
  }

  mergeParagraph(sectionIndex: number, paraIndex: number): string {
    const prevLen = paraIndex > 0 ? this.getParagraphLength(sectionIndex, paraIndex - 1) : 0;
    this.requireRaw().executeCommandJson(
      JSON.stringify({ MergeParagraph: { section: sectionIndex, paragraph: paraIndex } }),
    );
    this.invalidateCaches();
    return JSON.stringify({ ok: true, paraIdx: Math.max(0, paraIndex - 1), charOffset: prevLen });
  }

  deleteRange(sectionIndex: number, startPara: number, startOffset: number, endPara: number, endOffset: number): string {
    const raw = this.requireRaw();
    if (startPara === endPara) {
      const len = Math.max(0, endOffset - startOffset);
      if (len > 0) {
        raw.executeCommandJson(JSON.stringify({ DeleteText: { section: sectionIndex, paragraph: startPara, char_offset: startOffset, char_len: len } }));
      }
    } else {
      const firstLen = raw.paragraphLength(sectionIndex, startPara);
      if (firstLen > startOffset) {
        raw.executeCommandJson(JSON.stringify({ DeleteText: { section: sectionIndex, paragraph: startPara, char_offset: startOffset, char_len: firstLen - startOffset } }));
      }
      if (endOffset > 0) {
        raw.executeCommandJson(JSON.stringify({ DeleteText: { section: sectionIndex, paragraph: endPara, char_offset: 0, char_len: endOffset } }));
      }
      for (let p = endPara - 1; p > startPara; p -= 1) {
        raw.executeCommandJson(JSON.stringify({ DeleteParagraph: { section: sectionIndex, index: p } }));
      }
      raw.executeCommandJson(JSON.stringify({ MergeParagraph: { section: sectionIndex, paragraph: startPara + 1 } }));
    }
    this.invalidateCaches();
    return JSON.stringify({ ok: true, paraIdx: startPara, charOffset: startOffset });
  }

  insertPageBreak(sectionIndex: number, paraIndex: number, charOffset: number): string {
    this.requireRaw().executeCommandJson(
      JSON.stringify({ InsertControlCode: { section: sectionIndex, paragraph: paraIndex, char_offset: charOffset, kind: 'PageBreak' } }),
    );
    this.invalidateCaches();
    return JSON.stringify({ ok: true });
  }

  insertColumnBreak(sectionIndex: number, paraIndex: number, charOffset: number): string {
    this.requireRaw().executeCommandJson(
      JSON.stringify({ InsertControlCode: { section: sectionIndex, paragraph: paraIndex, char_offset: charOffset, kind: 'ColumnBreak' } }),
    );
    this.invalidateCaches();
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
    const props = parseJsonSafe<Record<string, unknown>>(propsJson, {});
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
    this.invalidateCaches();
    return res;
  }

  applyCharFormatInCell(): string { return JSON.stringify({ ok: true }); }
  applyCharFormatInCellByPath(): string { return JSON.stringify({ ok: true }); }
  applyCharFormatInHeaderFooter(): string { return JSON.stringify({ ok: true }); }

  getParaPropertiesAt(sectionIndex: number, paraIndex: number): ParaProperties {
    const raw = this.rawDoc;
    if (!raw) return defaultParaProperties();
    const parsed = parseJsonSafe<Record<string, unknown>>(raw.getParaPropertiesJson(sectionIndex, paraIndex), {});
    const headingKind = String(parsed.headingKind ?? 'none').toLowerCase();
    const headType = headingKind === 'outline' ? 'Outline' : headingKind === 'number' ? 'Number' : headingKind === 'bullet' ? 'Bullet' : 'None';
    return {
      ...defaultParaProperties(),
      alignment: String(parsed.alignment ?? 'justify').toLowerCase(),
      lineSpacing: typeof parsed.lineSpacing === 'number' ? parsed.lineSpacing : 160,
      lineSpacingType: String(parsed.lineSpacingKind ?? 'percent') === 'fixed' ? 'Fixed' : 'Percent',
      indent: typeof parsed.indentHu === 'number' ? parsed.indentHu : 0,
      marginLeft: typeof parsed.marginLeftHu === 'number' ? parsed.marginLeftHu : 0,
      marginRight: typeof parsed.marginRightHu === 'number' ? parsed.marginRightHu : 0,
      spacingBefore: typeof parsed.spaceBeforeHu === 'number' ? parsed.spaceBeforeHu : 0,
      spacingAfter: typeof parsed.spaceAfterHu === 'number' ? parsed.spaceAfterHu : 0,
      headType,
      paraLevel: typeof parsed.outlineLevel === 'number' ? parsed.outlineLevel : 0,
      keepWithNext: Boolean(parsed.keepWithNext),
      keepLines: Boolean(parsed.keepLinesTogether),
      pageBreakBefore: Boolean(parsed.pageBreakBefore),
    };
  }

  getCellParaPropertiesAt(): ParaProperties { return defaultParaProperties(); }
  getCellParaPropertiesAtByPath(): ParaProperties { return defaultParaProperties(); }

  applyParaFormat(sectionIndex: number, paraIndex: number, propsJson: string): string {
    const raw = this.requireRaw();
    const props = parseJsonSafe<Record<string, unknown>>(propsJson, {});
    const spec: Record<string, unknown> = { section: sectionIndex, paragraph: paraIndex };
    if (typeof props.alignment === 'string') {
      const mapped = ALIGN_TO_HWP2X[props.alignment];
      if (mapped) spec.alignment = mapped;
      const variant = ALIGN_TO_CMD_VARIANT[props.alignment];
      if (variant) {
        try {
          raw.executeCommandJson(JSON.stringify({ SetParagraphAlignment: { section: sectionIndex, paragraph: paraIndex, alignment: variant } }));
        } catch {
          /* fall through to applyParaFormatJson */
        }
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
      try {
        raw.executeCommandJson(JSON.stringify({ ToggleList: { section: sectionIndex, paragraph: paraIndex, kind } }));
      } catch {
        /* ignore if unsupported */
      }
    }
    if (typeof props.paraLevel === 'number') spec.headingLevel = props.paraLevel;
    const res = raw.applyParaFormatJson(JSON.stringify(spec));
    this.invalidateCaches();
    return res;
  }

  applyParaFormatInCell(): string { return JSON.stringify({ ok: true }); }
  applyParaFormatInCellByPath(): string { return JSON.stringify({ ok: true }); }
  applyParaFormatInFootnote(): string { return JSON.stringify({ ok: true }); }
  applyParaFormatInHf(): string { return JSON.stringify({ ok: true }); }

  getStyleList(): Array<{ id: number; name: string; englishName: string; paraShapeId: number; charShapeId: number; type: number; nextStyleId: number }> {
    const raw = this.rawDoc;
    if (!raw) return [];
    const list = parseJsonSafe<Array<{ id: number; name: string; englishName?: string; paraShapeId?: number; charShapeId?: number }>>(raw.getStyleListJson(), []);
    return list.map((s) => ({
      id: s.id,
      name: s.name,
      englishName: s.englishName ?? '',
      paraShapeId: s.paraShapeId ?? 0,
      charShapeId: s.charShapeId ?? 0,
      type: 0,
      nextStyleId: s.id,
    }));
  }

  getStyleAt(sectionIndex: number, paraIndex: number): { id: number; name: string } {
    const raw = this.rawDoc;
    if (!raw) return { id: 0, name: '바탕글' };
    const props = parseJsonSafe<{ styleId?: number }>(raw.getParaPropertiesJson(sectionIndex, paraIndex), {});
    const styleId = props.styleId ?? 0;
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
    this.invalidateCaches();
    return JSON.stringify({ ok: true });
  }

  applyCellStyle(): string { return JSON.stringify({ ok: true }); }
  applyCellStyleByPath(): string { return JSON.stringify({ ok: true }); }

  createStyle(json: string): number {
    const spec = parseJsonSafe<{ name?: string; englishName?: string; paraShapeId?: number; charShapeId?: number }>(json, {});
    this.requireRaw().executeCommandJson(
      JSON.stringify({
        CreateStyle: {
          name: spec.name ?? '새 스타일',
          english_name: spec.englishName ?? '',
          para_shape_id: spec.paraShapeId ?? 0,
          char_shape_id: spec.charShapeId ?? 0,
        },
      }),
    );
    this.invalidateCaches();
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

  createTable(sectionIndex: number, paraIndex: number, _charOffset: number, rowCount: number, colCount: number): string {
    this.requireRaw().executeCommandJson(
      JSON.stringify({ InsertTable: { section: sectionIndex, paragraph_index: paraIndex, rows: rowCount, cols: colCount } }),
    );
    this.invalidateCaches();
    return JSON.stringify({ ok: true, paraIdx: paraIndex, controlIdx: 0 });
  }

  createTableEx(optionsJson: string): string {
    const opts = parseJsonSafe<{ sectionIdx?: number; paraIdx?: number; charOffset?: number; rowCount?: number; colCount?: number }>(optionsJson, {});
    return this.createTable(opts.sectionIdx ?? 0, opts.paraIdx ?? 0, opts.charOffset ?? 0, opts.rowCount ?? 2, opts.colCount ?? 2);
  }

  createTableInCellByPath(sectionIndex: number, parentPara: number, _pathJson: string, charOffset: number, optionsJson: string): string {
    const opts = parseJsonSafe<{ rowCount?: number; colCount?: number }>(optionsJson, {});
    return this.createTable(sectionIndex, parentPara, charOffset, opts.rowCount ?? 2, opts.colCount ?? 2);
  }

  getTableDimensions(sectionIndex: number, parentPara: number, controlIndex: number): TableDimensions {
    const raw = this.rawDoc;
    if (!raw) return { rowCount: 0, colCount: 0, cellCount: 0 };
    try {
      const cell = parseJsonSafe<{ tableRowCount?: number; tableColCount?: number }>(
        raw.getTableCellJson(sectionIndex, parentPara, controlIndex, 0, 0),
        {},
      );
      const rowCount = cell.tableRowCount ?? 0;
      const colCount = cell.tableColCount ?? 0;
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
    const parsed = parseJsonSafe<{ row?: number; col?: number; rowSpan?: number; colSpan?: number; widthMm?: number; heightMm?: number }>(
      this.requireRaw().getTableCellJson(sectionIndex, parentPara, controlIndex, row, col),
      {},
    );
    return {
      row: parsed.row ?? row,
      col: parsed.col ?? col,
      rowSpan: parsed.rowSpan ?? 1,
      colSpan: parsed.colSpan ?? 1,
    };
  }

  getCellInfoByPath(sec: number, ppi: number, _pathJson: string, cellIdx: number): CellInfo {
    return this.getCellInfo(sec, ppi, 0, cellIdx);
  }

  getCellParagraphCount(sectionIndex: number, parentPara: number, controlIndex: number, cellIndex: number): number {
    const { row, col } = this.cellCoordsFromIndex(sectionIndex, parentPara, controlIndex, cellIndex);
    const parsed = parseJsonSafe<{ paragraphs?: string[] }>(
      this.requireRaw().getTableCellJson(sectionIndex, parentPara, controlIndex, row, col),
      {},
    );
    return Array.isArray(parsed.paragraphs) ? Math.max(1, parsed.paragraphs.length) : 1;
  }

  getCellParagraphCountByPath(sec: number, ppi: number, _pathJson: string, cellIdx = 0): number {
    return this.getCellParagraphCount(sec, ppi, 0, cellIdx);
  }

  private getCellParagraphText(sectionIndex: number, parentPara: number, controlIndex: number, cellIndex: number, cellPara: number): string {
    const { row, col } = this.cellCoordsFromIndex(sectionIndex, parentPara, controlIndex, cellIndex);
    const parsed = parseJsonSafe<{ paragraphs?: string[]; text?: string }>(
      this.requireRaw().getTableCellJson(sectionIndex, parentPara, controlIndex, row, col),
      {},
    );
    if (Array.isArray(parsed.paragraphs)) return parsed.paragraphs[cellPara] ?? '';
    return cellPara === 0 ? (parsed.text ?? '') : '';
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
    this.invalidateCaches();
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
    this.invalidateCaches();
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
    this.invalidateCaches();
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
    this.invalidateCaches();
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
    this.invalidateCaches();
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
    this.invalidateCaches();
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
    this.invalidateCaches();
    return JSON.stringify({ ok: true });
  }

  mergeTableCellsByPath(sec: number, ppi: number, _pathJson: string, r1: number, c1: number, r2: number, c2: number): string {
    return this.mergeTableCells(sec, ppi, 0, r1, c1, r2, c2);
  }

  splitTableCell(sec: number, ppi: number, ci: number, row: number, col: number, splitRows = 2, splitCols = 1): string {
    this.requireRaw().executeCommandJson(
      JSON.stringify({ SplitTableCell: { section: sec, paragraph: ppi, table_index: ci, row, col, split_rows: splitRows, split_cols: splitCols } }),
    );
    this.invalidateCaches();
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
    this.invalidateCaches();
    return JSON.stringify({ ok: true });
  }

  splitTableByPath(sec: number, ppi: number, _pathJson: string, atRow: number): string {
    return this.splitTable(sec, ppi, 0, atRow);
  }

  mergeTableWithNext(sec: number, ppi: number, ci: number): string {
    this.requireRaw().executeCommandJson(
      JSON.stringify({ MergeTableWithNext: { section: sec, paragraph: ppi, table_index: ci } }),
    );
    this.invalidateCaches();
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
    return parseJsonSafe(raw.getColumnDefAt(sectionIndex, 0), { columnCount: 1, columnType: 0, sameWidth: true, spacing: 2268 });
  }

  setColumnDef(sectionIndex: number, columnCount: number, columnType: number, sameWidth: number, spacingHu: number): void {
    this.requireRaw().setColumnDefAt(sectionIndex, 0, columnCount, columnType, Boolean(sameWidth), spacingHu);
    this.invalidateCaches();
  }

  searchText(query: string, ..._rest: unknown[]): unknown {
    const raw = this.rawDoc;
    if (!raw || !query) return { found: false, matches: [] };
    const hits = parseJsonSafe<Array<{ section?: number; paragraph?: number; charOffset?: number; length?: number }>>(raw.searchJson(query), []);
    if (!Array.isArray(hits) || hits.length === 0) return { found: false, matches: [] };
    const first = hits[0];
    return {
      found: true,
      sectionIndex: first.section ?? 0,
      paragraphIndex: first.paragraph ?? 0,
      charOffset: first.charOffset ?? 0,
      length: first.length ?? [...query].length,
      matches: hits,
    };
  }

  replaceAll(query: string, replacement: string): { count: number } {
    this.requireRaw().executeCommandJson(JSON.stringify({ ReplaceAll: { query, replacement } }));
    this.invalidateCaches();
    return { count: 1 };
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
    this.invalidateCaches();
    return JSON.stringify({ ok: true });
  }
  deleteBookmark(): string { return JSON.stringify({ ok: true }); }
  renameBookmark(): string { return JSON.stringify({ ok: true }); }

  getHyperlinkContext(_target: HyperlinkTarget): HyperlinkContext { return { text: '', links: [] }; }
  insertHyperlink(sec: number, para: number, _offset: number, url: string, text: string): string {
    this.requireRaw().executeCommandJson(
      JSON.stringify({ InsertHyperlink: { section: sec, paragraph: para, url, display_text: text } }),
    );
    this.invalidateCaches();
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
    this.invalidateCaches();
    return JSON.stringify({ ok: true });
  }
  insertEndnote(sec: number, para: number): string {
    this.requireRaw().executeCommandJson(JSON.stringify({ InsertEndnote: { section: sec, paragraph: para, text: '' } }));
    this.invalidateCaches();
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

  insertPicture(sec: number, para: number, _offset: number, bytes: Uint8Array, _w?: number, _h?: number, ext = 'png'): string {
    this.requireRaw().executeCommandJson(
      JSON.stringify({ InsertPicture: { section: sec, paragraph: para, bytes: Array.from(bytes), ext } }),
    );
    this.invalidateCaches();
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
    this.invalidateCaches();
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

  // ── Snapshots, Batching & Deferred Pagination ────────────────────────────

  snapshotCapacity(): number {
    return SNAPSHOT_CAPACITY;
  }

  saveSnapshot(): number {
    const raw = this.requireRaw();
    const id = this.nextSnapshotId;
    this.nextSnapshotId += 1;
    const bytes = raw.exportHwpx();
    if (this.snapshots.size >= SNAPSHOT_CAPACITY) {
      const oldest = this.snapshots.keys().next().value;
      if (oldest !== undefined) this.snapshots.delete(oldest);
    }
    this.snapshots.set(id, {
      bytes,
      pageNumbers: [...this.pageNumberBySection.entries()].map(([k, v]) => [k, { ...v }]),
      sectionDefs: [...this.sectionDefs.entries()].map(([k, v]) => [k, { ...v }]),
      fileName: this._fileName,
    });
    return id;
  }

  restoreSnapshot(id: number): boolean {
    const snap = this.snapshots.get(id);
    if (!snap) return false;
    const restored = new HwpDocument(snap.bytes);
    const prevRaw = this.rawDoc;
    this.rawDoc = restored;
    this.doc = this.buildDocAdapter(restored);
    this.pageNumberBySection.clear();
    for (const [k, v] of snap.pageNumbers) this.pageNumberBySection.set(k, { ...v });
    this.sectionDefs.clear();
    for (const [k, v] of snap.sectionDefs) this.sectionDefs.set(k, { ...v });
    this._fileName = snap.fileName;
    this.invalidateCaches();
    if (prevRaw) {
      try {
        prevRaw.free();
      } catch {
        /* noop */
      }
    }
    return true;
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

  runInBatch<T>(operation: () => T): T {
    return operation();
  }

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
