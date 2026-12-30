// ConsorsOffice fork of rhwp-studio/src/embed/rpc-router.ts: plugin.* methods are removed and
// createBlankDocument, verifyBytes, setShellContext, getPrintPages, getSaveProtection, clearSaveProtection, exportHwpProtected, exportHwpxProtected, verifyProtectedBytes, enableHostFonts, hostFontsReply, setDragOver, readParagraphRange, applyCopilotEdits, previewCopilotText, getSelectionStart and getCaretRect are added for ConsorsOffice embed integration.
import { parsePrintBatchRange, type PrintBatchResult } from './print-batch.ts';
import {
  parseAddCommentParams,
  parseApplyCopilotEditsParams,
  parseFillTemplateFieldsParams,
  parseHighlightTargetParams,
  parseListTemplateFieldsParams,
  parsePreviewCopilotTextParams,
  parseReadParagraphRangeParams,
  parseReadTableRowsParams,
  parseSuggestRedlineParams,
  type AddCommentParams,
  type AddCommentResult,
  type ApplyCopilotEditsParams,
  type ApplyCopilotEditsResult,
  type CaretRect,
  type ClearHighlightResult,
  type DocumentOutlineResult,
  type FillTemplateFieldsParams,
  type FillTemplateFieldsResult,
  type HighlightTargetParams,
  type HighlightTargetResult,
  type HwpSelectionStart,
  type ListTemplateFieldsParams,
  type ListTemplateFieldsResult,
  type PreviewCopilotTextParams,
  type PreviewCopilotTextResult,
  type ReadParagraphRangeParams,
  type ReadParagraphRangeResult,
  type ReadTableRowsParams,
  type ReadTableRowsResult,
  type SuggestRedlineParams,
  type SuggestRedlineResult,
} from './copilot-bridge.ts';
import type { HmlSaveState } from '@/core/hml-save-capability.ts';
import type { EmbedFontDecisionTraceV1 } from '@/core/font-decision-trace.ts';
import {
  assertEmptyParams,
  assertOnlyParam,
  parseApplyTextCommand,
  parseBodyParagraphTarget,
  parseRevertTextCommand,
} from '../upstream/document-agent/contract.ts';
import type {
  RhwpApplyTextCommandV1,
  RhwpBodyParagraphTargetV1,
  RhwpDocumentStateV1,
  RhwpRevertTextCommandV1,
  RhwpSelectionContextV1,
  RhwpTextCommandReceiptV1,
} from '@/document-agent/types.ts';
import type {
  CanvasKitRenderModeRequest,
  CanvasKitSurfaceRequest,
  LayerRenderProfile,
  RenderBackend,
  RenderBackendRequest,
} from '@/view/render-backend.ts';

/** Allowed values of the optional `profile` argument of `getPageSvg` (the same as `LayerRenderProfile`). */
const SVG_PAGE_PROFILES: readonly LayerRenderProfile[] = ['fastPreview', 'screen', 'print', 'highQuality'];

export interface EmbedNotifySavedResult {
  ok: true;
  wasDirty: boolean;
}

export interface EmbedRpcHandlers {
  ready(): Promise<boolean>;
  loadFile(
    data: Uint8Array,
    fileName: string,
    skipUnsavedGuard: boolean,
    suppressDialogs: boolean,
    filePath?: string,
  ): Promise<{ pageCount: number }>;
  /** ConsorsOffice extension (blank-document-v1): replace the current document with a new blank one. */
  createBlankDocument(skipUnsavedGuard: boolean): Promise<{ pageCount: number }>;
  /** ConsorsOffice extension (verify-bytes-v1): parse bytes in a throw-away document; rejects when unreadable. */
  verifyBytes(data: Uint8Array): Promise<{ ok: true; pageCount: number; format: string }>;
  /** ConsorsOffice extension (shell-context-v1): the shell's theme and recent documents. */
  setShellContext(context: unknown): Promise<{ applied: true }>;
  /** ConsorsOffice extension (print-pages-v1): a batch of print-profile page SVGs with paper sizes. */
  getPrintPages(from: number, count: number): Promise<PrintBatchResult>;
  /** ConsorsOffice extension (save-protection-v1): whether the document was opened with a password. Never the password itself. */
  getSaveProtection(): Promise<{ passwordProtected: boolean; passwordSet: boolean; securityLevel?: 'normal' | 'high' }>;
  /** ConsorsOffice extension (save-password-v1): the bytes with the password set by 문서 암호 설정. The password never crosses the port. */
  exportHwpProtected(): Promise<Uint8Array>;
  exportHwpxProtected(): Promise<Uint8Array>;
  /** ConsorsOffice extension (hwp-distribution-v1): HWP 5.0 distribution (view-only) bytes (PD-1117). */
  exportHwpDistribution(options?: {
    promptDialog?: boolean;
    printProtect?: boolean;
    copyProtect?: boolean;
  }): Promise<Uint8Array | { cancelled: true }>;
  /** ConsorsOffice extension (save-password-v1): read bytes back with that password; rejects when they cannot be read. */
  verifyProtectedBytes(data: Uint8Array): Promise<{ ok: true; pageCount: number; format: string }>;
  /** ConsorsOffice extension (save-protection-v1): the shell wrote an unprotected copy, so the flag no longer applies. */
  clearSaveProtection(): Promise<{ cleared: true }>;
  /** ConsorsOffice extension (host-fonts-v1): use the fonts the shell lists as the host font catalog. */
  enableHostFonts(): Promise<{ enabled: true }>;
  /** ConsorsOffice extension (host-fonts-v1): the shell's answer to a `shell_fonts` event. */
  hostFontsReply(params: Record<string, unknown>): Promise<{ accepted: boolean }>;
  /** ConsorsOffice extension (native-hwp-rpc-v1): the shell's answer to a `shell_hwp_rpc` event. */
  hwpSessionReply(params: Record<string, unknown>): Promise<{ accepted: boolean }>;
  /** ConsorsOffice extension (drag-over-v1): show or hide the drop highlight (`drag-over` class) on the scroll container. */
  setDragOver(active: boolean): Promise<{ applied: true }>;
  /** ConsorsOffice extension (copilot-v1): bounded plain-text paragraph range read for Copilot context and tools. */
  readParagraphRange(params: ReadParagraphRangeParams): Promise<ReadParagraphRangeResult>;
  /** ConsorsOffice extension (copilot-v1): single-pass lightweight document outline (headings, tables, sections). */
  readDocumentOutline(): Promise<DocumentOutlineResult>;
  /** ConsorsOffice extension (copilot-v1): bounded direct table row-range read (bypasses 256-cell cache cap). */
  readTableRows(params: ReadTableRowsParams): Promise<ReadTableRowsResult>;
  /** ConsorsOffice extension (copilot-v1): single-snapshot batch paragraph replacement/append for Copilot. */
  applyCopilotEdits(params: ApplyCopilotEditsParams): Promise<ApplyCopilotEditsResult>;
  /** ConsorsOffice extension (copilot-v1): non-destructive track-change redline proposal. */
  suggestRedline(params: SuggestRedlineParams): Promise<SuggestRedlineResult>;
  /** ConsorsOffice extension (copilot-v1): review memo anchored to a unique text span. */
  addComment(params: AddCommentParams): Promise<AddCommentResult>;
  /** ConsorsOffice extension (copilot-v1): deterministic CLICK_HERE and {{key}} template filler. */
  fillTemplateFields(params: FillTemplateFieldsParams): Promise<FillTemplateFieldsResult>;
  /** ConsorsOffice extension (copilot-v1): lists CLICK_HERE and {{key}} template fields for preview & read_hwp_fields. */
  listTemplateFields(params: ListTemplateFieldsParams): Promise<ListTemplateFieldsResult>;
  /** ConsorsOffice extension (copilot-v1): lightweight non-destructive live telemetry highlight overlay. */
  highlightTarget(params: HighlightTargetParams): Promise<HighlightTargetResult>;
  /** ConsorsOffice extension (copilot-v1): removes the active non-destructive highlight overlay. */
  clearHighlight(): Promise<ClearHighlightResult>;
  /** ConsorsOffice extension (copilot-v1): ephemeral single-paragraph typing preview with caret rect (no undo snapshot). */
  previewCopilotText(params: PreviewCopilotTextParams): Promise<PreviewCopilotTextResult & { caret: CaretRect }>;
  /** ConsorsOffice extension (selection-start-v1): where a body selection starts, or the caret when there is none, read only. */
  getSelectionStart(): Promise<HwpSelectionStart>;
  /** ConsorsOffice extension (caret-rect-v1): the caret box in the editor's own viewport coordinates, read only (the shell adds the frame offset). */
  getCaretRect(): Promise<CaretRect>;
  pageCount(): Promise<number>;
  getRendererDiagnostics(page: number): Promise<EmbedRendererDiagnosticsV1>;
  getFontDecisionTrace(page: number, maxCharacters: number): Promise<EmbedFontDecisionTraceV1>;
  /** Without `profile` the screen render (`renderPageSvg`); `'print'` leaves out the editing-only elements. */
  getPageSvg(page: number, profile?: LayerRenderProfile): Promise<string>;
  exportHwp(): Promise<Uint8Array>;
  exportHwpx(): Promise<Uint8Array>;
  exportHml(): Promise<Uint8Array>;
  getHmlSaveState(): Promise<HmlSaveState>;
  exportHwpVerify(): Promise<unknown>;
  notifySaved(fileName?: string, filePath?: string): Promise<EmbedNotifySavedResult>;
  /** ConsorsOffice extension (refresh-filename-fields-v1): update `%pat $F` file-name code fields to `fileName`. PD-1117: `filePath` updates `경로 포함` codes. */
  refreshFileNameFields(fileName: string, filePath?: string): Promise<{ changed: number }>;
  /** ConsorsOffice extension (shared-buffer-v1): apply remote live-shared document bytes while preserving local scroll/cursor/zoom/split state. */
  applySharedBytes(data: Uint8Array, fileName: string, dirty: boolean): Promise<{ pageCount: number }>;
  /** ConsorsOffice extension (shared-buffer-v1): read local independent viewport/cursor/split state. */
  getViewState(): Promise<{
    scrollTop: number;
    scrollLeft: number;
    page: number;
    pageCount: number;
    zoom: number;
    splitMode: string;
    splitScrollTop: number;
    cursor: { sectionIndex: number; paragraphIndex: number; charOffset: number } | null;
  }>;
  getDocumentState(): Promise<RhwpDocumentStateV1 & { totalParagraphs?: number }>;
  getSelectionContext(): Promise<RhwpSelectionContextV1>;
  applyTextCommand(command: RhwpApplyTextCommandV1): Promise<RhwpTextCommandReceiptV1>;
  revertTextCommand(command: RhwpRevertTextCommandV1): Promise<RhwpTextCommandReceiptV1>;
  focusTarget(target: RhwpBodyParagraphTargetV1): Promise<{ focused: boolean; page: number }>;

  // ── 브리지 확장 (P4) ────────────────────────────────────
  // 자동화·플러그인·창 제어. 부모는 **구조화 복제 가능한 값만** 보낼 수 있으므로 함수를 받는
  // 표면(예: 확장 커맨드 등록)은 여기 없다 — 그건 iframe 안의 플러그인만 할 수 있다.
  automationList(): Promise<unknown>;
  automationMenuModel(): Promise<unknown>;
  automationIsEnabled(id: string): Promise<boolean>;
  automationExecute(
    id: string,
    params?: Record<string, unknown>,
    options?: { allowDialog?: boolean },
  ): Promise<unknown>;
  automationContext(): Promise<unknown>;
  chromeGet(): Promise<unknown>;
  chromeSet(next: Record<string, unknown>): Promise<unknown>;
}

export interface EmbedRendererDiagnosticsV1 {
  schemaVersion: 1;
  request: EmbedRendererRuntimeRequestV1 | null;
  initialized: boolean;
  initializationError: string | null;
  effectiveBackend: 'canvas2d' | 'canvaskit' | null;
  backendFallbackReason: string | null;
  selection: unknown;
  page: { index: number; canvaskit: unknown };
}

export interface EmbedRendererRuntimeRequestV1 {
  backend: Omit<RenderBackendRequest, 'backend'> & { backend: RenderBackend };
  canvaskitMode: CanvasKitRenderModeRequest;
  canvaskitSurface: CanvasKitSurfaceRequest;
  renderProfile: LayerRenderProfile;
}

function asParams(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : {};
}

/** Default string order (UTF-16 code units) as an explicit comparator. */
function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

function assertOnlyKeys(value: Record<string, unknown>, allowed: readonly string[], label: string): void {
  const unknown = Object.keys(value).filter(key => !allowed.includes(key));
  if (unknown.length > 0) {
    unknown.sort(compareCodeUnits);
    throw new Error(`${label} contains unknown field: ${unknown[0]}`);
  }
}

/** 비어 있지 않은 문자열 식별자. 라우터에서 거르지 않으면 핸들러마다 같은 검사를 반복한다. */
function asId(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error('id must be a non-empty string');
  }
  return value;
}

function asBytes(value: unknown, allowLegacyArray: boolean): Uint8Array {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (allowLegacyArray && Array.isArray(value)) return new Uint8Array(value);
  throw new Error('loadFile requires binary data');
}

function asPageIndex(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    throw new Error('page must be a non-negative safe integer');
  }
  return value as number;
}

const MAX_TRACE_CHARACTERS = 4096;
const DEFAULT_TRACE_CHARACTERS = 1024;

function parseFontTraceLimits(params: Record<string, unknown>): number {
  const raw = params.limits;
  if (raw !== undefined && (typeof raw !== 'object' || raw === null || Array.isArray(raw))) {
    throw new Error('limits must be an object');
  }
  const limits = raw === undefined ? {} : asParams(raw);
  assertOnlyKeys(limits, ['maxCharacters'], 'getFontDecisionTrace limits');
  const maxCharacters = limits.maxCharacters ?? DEFAULT_TRACE_CHARACTERS;
  if (!Number.isSafeInteger(maxCharacters)
    || (maxCharacters as number) < 1 || (maxCharacters as number) > MAX_TRACE_CHARACTERS) {
    throw new Error('maxCharacters must be a safe integer in 1..=4096');
  }
  return maxCharacters as number;
}

function routeFontDecisionTrace(params: Record<string, unknown>, handlers: EmbedRpcHandlers): Promise<unknown> {
  assertOnlyKeys(params, ['page', 'limits'], 'getFontDecisionTrace params');
  const page = asPageIndex(params.page ?? 0);
  return Promise.resolve(handlers.getFontDecisionTrace(page, parseFontTraceLimits(params)));
}

export async function routeEmbedRequest(
  method: string,
  rawParams: unknown,
  handlers: EmbedRpcHandlers,
  allowLegacyArray = false,
): Promise<unknown> {
  const params = asParams(rawParams);
  switch (method) {
    case 'ready': return handlers.ready();
    case 'loadFile':
      return handlers.loadFile(
        asBytes(params.data, allowLegacyArray),
        typeof params.fileName === 'string' ? params.fileName : 'document.hwp',
        params.skipUnsavedGuard === true,
        params.suppressDialogs === true,
        typeof params.filePath === 'string' && params.filePath.length > 0 && params.filePath.length <= 4096
          ? params.filePath
          : undefined,
      );
    case 'createBlankDocument': return handlers.createBlankDocument(params.skipUnsavedGuard === true);
    case 'verifyBytes': return handlers.verifyBytes(asBytes(params.data, allowLegacyArray));
    case 'setShellContext': return handlers.setShellContext(params);
    case 'getSaveProtection':
      assertEmptyParams(params, 'getSaveProtection params');
      return handlers.getSaveProtection();
    case 'clearSaveProtection':
      assertEmptyParams(params, 'clearSaveProtection params');
      return handlers.clearSaveProtection();
    case 'exportHwpProtected':
      assertEmptyParams(params, 'exportHwpProtected params');
      return handlers.exportHwpProtected();
    case 'exportHwpxProtected':
      assertEmptyParams(params, 'exportHwpxProtected params');
      return handlers.exportHwpxProtected();
    case 'verifyProtectedBytes': return handlers.verifyProtectedBytes(asBytes(params.data, allowLegacyArray));
    case 'enableHostFonts':
      assertEmptyParams(params, 'enableHostFonts params');
      return handlers.enableHostFonts();
    case 'hostFontsReply': return handlers.hostFontsReply(params);
    case 'hwpSessionReply': return handlers.hwpSessionReply(params);
    case 'setDragOver':
      assertOnlyKeys(params, ['active'], 'setDragOver params');
      if (typeof params.active !== 'boolean') throw new Error('active must be a boolean');
      return handlers.setDragOver(params.active);
    case 'readParagraphRange':
      return handlers.readParagraphRange(parseReadParagraphRangeParams(params));
    case 'readDocumentOutline':
      assertEmptyParams(params, 'readDocumentOutline params');
      return handlers.readDocumentOutline();
    case 'readTableRows':
      return handlers.readTableRows(parseReadTableRowsParams(params));
    case 'applyCopilotEdits':
      return handlers.applyCopilotEdits(parseApplyCopilotEditsParams(params));
    case 'suggestRedline':
      return handlers.suggestRedline(parseSuggestRedlineParams(params));
    case 'addComment':
      return handlers.addComment(parseAddCommentParams(params));
    case 'fillTemplateFields':
      return handlers.fillTemplateFields(parseFillTemplateFieldsParams(params));
    case 'listTemplateFields':
      return handlers.listTemplateFields(parseListTemplateFieldsParams(params));
    case 'highlightTarget':
      return handlers.highlightTarget(parseHighlightTargetParams(params));
    case 'clearHighlight':
      assertEmptyParams(params, 'clearHighlight params');
      return handlers.clearHighlight();
    case 'previewCopilotText':
      return handlers.previewCopilotText(parsePreviewCopilotTextParams(params));
    case 'getSelectionStart':
      assertEmptyParams(params, 'getSelectionStart params');
      return handlers.getSelectionStart();
    case 'getCaretRect':
      assertEmptyParams(params, 'getCaretRect params');
      return handlers.getCaretRect();
    case 'pageCount': return handlers.pageCount();
    case 'getPrintPages': {
      const range = parsePrintBatchRange(params);
      return handlers.getPrintPages(range.from, range.count);
    }
    case 'getRendererDiagnostics': return handlers.getRendererDiagnostics(asPageIndex(params.page ?? 0));
    case 'getFontDecisionTrace': return routeFontDecisionTrace(params, handlers);
    case 'getPageSvg': {
      const profile = params.profile;
      if (profile !== undefined && !SVG_PAGE_PROFILES.includes(profile as LayerRenderProfile)) {
        throw new Error(`profile must be one of ${SVG_PAGE_PROFILES.join(', ')}`);
      }
      return handlers.getPageSvg(
        typeof params.page === 'number' ? params.page : 0,
        profile as LayerRenderProfile | undefined,
      );
    }
    case 'exportHwpDistribution': {
      const keys = Object.keys(params);
      if (keys.length === 0) return handlers.exportHwpDistribution();
      assertOnlyKeys(params, ['promptDialog', 'printProtect', 'copyProtect'], 'exportHwpDistribution params');
      for (const k of keys) {
        if (typeof params[k] !== 'boolean') throw new Error(`${k} must be a boolean`);
      }
      return handlers.exportHwpDistribution({
        promptDialog: params.promptDialog === true,
        printProtect: params.printProtect === true,
        copyProtect: params.copyProtect === true,
      });
    }
    case 'exportHwp': return handlers.exportHwp();
    case 'exportHwpx': return handlers.exportHwpx();
    case 'exportHml': return handlers.exportHml();
    case 'getHmlSaveState': return handlers.getHmlSaveState();
    case 'exportHwpVerify': return handlers.exportHwpVerify();
    case 'notifySaved': return handlers.notifySaved(
      typeof params.fileName === 'string' && params.fileName.length > 0
        ? params.fileName
        : undefined,
      typeof params.filePath === 'string' && params.filePath.length > 0 && params.filePath.length <= 4096
        ? params.filePath
        : undefined,
    );
    case 'refreshFileNameFields': {
      assertOnlyKeys(params, ['fileName', 'filePath'], 'refreshFileNameFields params');
      if (typeof params.fileName !== 'string' || params.fileName.length === 0) {
        throw new Error('fileName must be a non-empty string');
      }
      if (params.filePath !== undefined && (typeof params.filePath !== 'string' || params.filePath.length > 4096)) {
        throw new Error('filePath must be a string of at most 4096 characters');
      }
      return handlers.refreshFileNameFields(params.fileName, params.filePath);
    }
    case 'applySharedBytes': {
      assertOnlyKeys(params, ['data', 'fileName', 'dirty'], 'applySharedBytes params');
      const bytes = asBytes(params.data, allowLegacyArray);
      const MAX_SHARED_BYTES = 12 * 1024 * 1024;
      if (bytes.byteLength < 8 || bytes.byteLength > MAX_SHARED_BYTES) {
        throw new Error('shared bytes exceed allowed size range');
      }
      const rawName = typeof params.fileName === 'string' ? params.fileName.trim() : '';
      if (rawName && (rawName === '.' || rawName === '..' || rawName.length > 200 || /[\\/\u0000-\u001f\u007f-\u009f]/.test(rawName))) {
        throw new Error('invalid shared fileName');
      }
      return handlers.applySharedBytes(
        bytes,
        rawName || 'document.hwpx',
        params.dirty === true,
      );
    }
    case 'getViewState':
      assertEmptyParams(params, 'getViewState params');
      return handlers.getViewState();
    case 'getDocumentState':
      assertEmptyParams(params, 'getDocumentState params');
      return handlers.getDocumentState();
    case 'getSelectionContext':
      assertEmptyParams(params, 'getSelectionContext params');
      return handlers.getSelectionContext();
    case 'applyTextCommand': return handlers.applyTextCommand(parseApplyTextCommand(
      assertOnlyParam(params, 'command', 'applyTextCommand params'),
    ));
    case 'revertTextCommand': return handlers.revertTextCommand(parseRevertTextCommand(
      assertOnlyParam(params, 'command', 'revertTextCommand params'),
    ));
    case 'focusTarget': return handlers.focusTarget(parseBodyParagraphTarget(
      assertOnlyParam(params, 'target', 'focusTarget params'),
    ));
    // ── 브리지 확장 (P4) ──────────────────────────────────
    case 'automation.list': return handlers.automationList();
    case 'automation.menuModel': return handlers.automationMenuModel();
    case 'automation.isEnabled': return handlers.automationIsEnabled(asId(params.id));
    case 'automation.execute': return handlers.automationExecute(
      asId(params.id),
      typeof params.params === 'object' && params.params !== null
        ? params.params as Record<string, unknown>
        : undefined,
      { allowDialog: params.allowDialog === true },
    );
    case 'automation.context': return handlers.automationContext();
    case 'chrome.get': return handlers.chromeGet();
    case 'chrome.set': return handlers.chromeSet(asParams(params.visibility));
    default: throw new Error(`Unknown method: ${method}`);
  }
}

/** Reverse-RPC replies that resolve an in-flight handler's pending promise and must never deadlock behind the queue. */
export const QUEUE_BYPASS: ReadonlySet<string> = new Set(['hostFontsReply', 'hwpSessionReply']);

/** Serializes embed RPC handlers per connection while bypassing reverse-RPC reply handlers. */
export function serializeEmbedRpcHandlers(handlers: EmbedRpcHandlers): EmbedRpcHandlers {
  let queueTail: Promise<unknown> = Promise.resolve();
  const serialize = <T>(operation: () => Promise<T> | T): Promise<T> => {
    const run = () => Promise.resolve().then(operation);
    const next = queueTail.then(run, run);
    queueTail = next.then(() => undefined, () => undefined);
    return next;
  };
  const wrapperCache = new Map<string, { orig: unknown; wrapped: EmbedRpcHandlers[keyof EmbedRpcHandlers] }>();
  return new Proxy(handlers, {
    get(target, prop, receiver) {
      const value: unknown = Reflect.get(target, prop, receiver);
      if (typeof prop !== 'string' || !Object.hasOwn(target, prop) || typeof value !== 'function') {
        return value;
      }
      const cached = wrapperCache.get(prop);
      if (cached && cached.orig === value) return cached.wrapped;
      const wrapped = (...args: unknown[]) => {
        const invoke = () => Promise.resolve().then(() => Reflect.apply(value as (...a: unknown[]) => unknown, handlers, args));
        return QUEUE_BYPASS.has(prop) ? invoke() : serialize(invoke);
      };
      wrapperCache.set(prop, { orig: value, wrapped: wrapped as EmbedRpcHandlers[keyof EmbedRpcHandlers] });
      return wrapped;
    },
  });
}
