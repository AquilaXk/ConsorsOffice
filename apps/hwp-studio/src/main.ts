import { WasmBridge } from '@/core/wasm-bridge';
import { installDocumentTitle } from '@/ui/document-title';
import type { PageInfo } from '@/core/types';
import { EventBus } from '@/core/event-bus';
import { CanvasView } from '@/view/canvas-view';
import { InputHandler } from '@/engine/input-handler';
import { Toolbar } from '@/ui/toolbar';
import { enhanceCustomSelects } from './ui/custom-select.ts';
import { enhanceCharShapeDialogs } from './ui/number-stepper.ts';
import { initIconToolbarScroller } from '@/ui/icon-toolbar-scroller';
import { initStyleToolbarOverflow } from '@/ui/style-toolbar-overflow';
import { MenuBar } from '@/ui/menu-bar';
import { loadWebFonts } from '@/core/font-loader';
import { CommandRegistry } from '@/command/registry';
import { AutomationHost } from '@/automation/host';
import { installSecretClipboardGuard, runEditCommand } from './embed/text-field-edit.ts';
import { getChromeVisibility, setChromeVisibility } from '@/automation/chrome';
import type { ChromeVisibility } from '@/automation/types';
import { CommandDispatcher } from '@/command/dispatcher';
import type { EditorContext, CommandServices, EditorEditMode } from '@/command/types';
import { defaultShortcuts } from '@/command/shortcut-map';
import { applyOfficialShortcuts } from './command/official-shortcuts.ts';
import { fileCommands } from '@/command/commands/file';
import { editCommands } from '@/command/commands/edit';
import { syncToolboxMenu, viewCommands } from '@/command/commands/view';
import { formatCommands } from '@/command/commands/format';
import { insertCommands } from '@/command/commands/insert';
import { tableCommands } from '@/command/commands/table';
import { pageCommands } from '@/command/commands/page';
import { toolCommands } from '@/command/commands/tool';
import { ContextMenu } from '@/ui/context-menu';
import { CommandPalette } from '@/ui/command-palette';
import { MODAL_DIALOG_CLOSED_EVENT } from '@/ui/dialog';
import {
  EMBED_HIDDEN_EDIT_COMMAND_IDS,
  EMBED_HIDDEN_FILE_COMMAND_IDS,
  isEmbedSwallowedFileShortcut,
} from '@/ui/chrome-mode';
import { DocumentDirtyState } from '@/core/document-dirty-state';
import { initThemeSync, setThemeMode, getThemeMode } from '@/core/theme';
import {
  getLocalFontState,
  setHostFontProvider,
  onHostFontsChanged,
  getHostFontState,
} from '@/core/local-fonts';
import { userSettings } from '@/core/user-settings';
import { CellSelectionRenderer } from '@/engine/cell-selection-renderer';
import { cellSelectionPhaseLabel, type CellSelectionPhase } from '@/engine/cell-selection-phase';
import { TableObjectRenderer } from '@/engine/table-object-renderer';
import { TableResizeRenderer } from '@/engine/table-resize-renderer';
import { Ruler } from '@/view/ruler';
import { detectPlatformKind } from '@/engine/navigation-keymap';
import { percentToZoomSliderPosition } from '@/view/zoom-status-controls';
import { RendererSession, type RendererSessionDiagnostics } from '@/view/renderer-session';
import type { RenderBackendFallbackReason } from '@/view/render-backend';
import { normalizeZoomFitMode } from '@/view/zoom-fit';
import { formatPageIndicator } from '@/view/page-indicator';
import { installEmbedRuntime } from '@/embed/runtime';
import { createShellShortcutRelay, matchShellShortcut, parseShellKeys } from './embed/shell-shortcuts.ts';
import {
  applyCopilotChromeContext,
  createShellCommandRelay,
  installShellMenu,
  observeChromeInsets,
  parseShellTheme,
  parseShellNativeMenu,
  parseShellToolbarLabels,
  renderShellOpenWindows,
  renderShellRecents,
  SHELL_COMMAND_REASON,
  SHELL_TOOLBAR_LABELS_REASON,
  sanitizeShellContext,
} from './embed/shell-menu.ts';
import { createHwpSplitCommands, createHwpSplitView, type HwpSplitViewController } from './embed/split-view.ts';
import { loadDocumentForOpen } from './embed/password-open.ts';
import { renderPrintBatch } from './embed/print-batch.ts';
import {
  addComment,
  applyCopilotEditsAsync,
  countTotalParagraphs,
  createCopilotActionRelay,
  createCopilotToggleRelay,
  createHighlightController,
  fillTemplateFields,
  listTemplateFields,
  previewCopilotText,
  readCaretRect,
  readDocumentOutlineAsync,
  readParagraphRangeAsync,
  readSelectionStart,
  readTableRowsAsync,
  suggestRedlineAsync,
  type CopilotInputBridge,
  type HighlightOverlayElement,
} from './embed/copilot-bridge.ts';
import { createShellFontBridge } from './embed/host-fonts.ts';
import { createShellHwpRpcBridge } from './embed/native-hwp-rpc.ts';
import { initToolbarLabels, onToolbarLabelsToggle, setToolbarLabels, toolbarLabelsCommand } from './ui/toolbar-labels.ts';
import { cellSelectionEnterCommand } from './command/cell-selection.ts';
import { createSavePassword } from './embed/save-password.ts';
import { showChangePasswordDialog } from './embed/password-change-dialog.ts';
import { distributionSaveDialogCommand, showDistributionSaveDialog } from './embed/distribution-save-dialog.ts';
import { convertEditableCommand } from './command/convert-editable.ts';
import { documentInfoCommand } from './command/document-info.ts';
import { pageNumberCommand } from './command/page-number.ts';
import { sectionBreakCommand } from './command/section-break.ts';
import { columnDefBreakCommand } from './command/column-break.ts';
import { columnSettingsCommands } from './command/column-settings.ts';
import { dateCodeCommand, dateFormatCommand, dateStringCommand } from './command/date-time.ts';
import { refreshFileNameFields } from './command/date-time-model.ts';
import { isRecord, parseWasmJson, tryWasmDoc } from './core/wasm-boundary.ts';
import { outlineShapeCommand } from './command/outline.ts';
import { outlineToggleCommand } from './command/outline-toggle.ts';
import { fileNameCommand } from './command/file-name.ts';
import { overlapCommand } from './command/overlap.ts';
import { changeCaseCommand, changeKanaCommand, changeScriptCommand, changeWidthCommand } from './command/char-convert.ts';
import { changeHanjaCommand, changeHangulCommand } from './command/hanja-convert.ts';
import { sortCommand } from './command/sort.ts';
import { skinSettingsCommand } from './command/skin-settings.ts';
import { documentSecurityCommand, privacyProtectionCommand } from './command/security-settings.ts';
import { horizontalRulerCommand, initRulers, verticalRulerCommand } from './ui/rulers.ts';
import {
  chartDataEditCommand,
  chartInsertCommand,
  crossReferenceCommand,
  docTabsCommand,
  docWindowSettingsCommand,
  helpCommand,
  initMissingBundlePreferences,
  initMissingBundleTabs,
  newTabCommand,
  pageOutlineCommand,
  scrollBarsCommand,
  statusLineCommand,
  templateGalleryCommand,
  trackAcceptAllCommand,
  trackChangesDialogCommand,
  trackChangesToggleCommand,
  trackRejectAllCommand,
} from './command/missing-bundle.ts';
import { showHwpSavePasswordDialog } from '@/ui/hwp-password-dialog';
import { safeCopyCommand, safeCutCommand } from './command/safe-cut.ts';
import { serializeEmbedRpcHandlers, type EmbedRendererRuntimeRequestV1 } from '@/embed/rpc-router';
import { enrichFontDecisionTrace } from '@/core/font-decision-trace';
import { DocumentAgentController } from '@/document-agent/controller';
import { initI18n, t } from '@/i18n/index.ts';
import { applyMacShortcutPresentation, installNonEditorContextMenuGuards } from './embed/desktop-chrome.ts';
import { setupGlobalShortcuts } from './embed/global-shortcuts.ts';
import { setupFileInput } from './embed/file-drop.ts';
import { createOpenPipeline, type OpenViewState } from './embed/open-pipeline.ts';
import { setupZoomControls } from './ui/zoom-controls.ts';
import { wireToolbars } from './ui/toolbar-wiring.ts';
import { wireContextToolbarGroups } from './ui/context-toolbar-groups.ts';
import { MemoController } from './memo/memo-controller.ts';
import { createMemoCommands, openMemoDialog } from './command/memo.ts';

// 언어팩 초기화 — 정적 마크업의 라벨을 결정된 로케일로 갱신한다. 카탈로그에 없는 키는
// 원문(ko)으로 물러나므로 번역이 없는 상태에서도 화면은 도입 전과 같다.
initI18n();

const shellHwpRpcBridge = createShellHwpRpcBridge();
const wasm = new WasmBridge(shellHwpRpcBridge);
installDocumentTitle(wasm);
const eventBus = new EventBus();
wasm.onViewSyncNeeded = () => {
  eventBus.emit('document-view-changed');
};
const documentState = new DocumentDirtyState(eventBus);
documentState.installBeforeUnload(window);
// ConsorsOffice: the shell's theme (light, dark or system) is applied before the first paint.
const shellThemeAtStart = parseShellTheme(window.location.search);
if (shellThemeAtStart) setThemeMode(shellThemeAtStart);
initThemeSync((effective, mode) => {
  eventBus.emit('theme-changed', { mode, effective });
  eventBus.emit('command-state-changed');
});
// 저장된 도구 상자(기본/서식) 보이기·숨기기 복원 — 문서 로드와 무관하고, WASM 초기화보다
// 먼저 반영해야 숨긴 도구 모음이 잠깐 보였다 사라지지 않는다(모듈 스크립트라 DOM 은 이미 파싱됨).
syncToolboxMenu();
initMissingBundlePreferences();
const iconToolbarScroller = initIconToolbarScroller(document.getElementById('icon-toolbar'));
initStyleToolbarOverflow(document.getElementById('style-bar'));

/**
 * 호스트 저장 완료 통지.
 *
 * 호스트가 내보내기 바이트의 영속화(업로드/핸드오프)를 마친 뒤 호출한다.
 * draft 삭제 "완료"까지 await하므로, resolve 이후 팝업을 닫아도 IndexedDB
 * 삭제가 잘리지 않는다. export 시점에는 호출하지 않는다(실패 시 백업 보존).
 */
async function refreshFileNameFieldsInEditor(fileName?: string, filePath?: string): Promise<{ changed: number }> {
  if (filePath) wasm.filePath = filePath;
  if (!fileName) return { changed: 0 };
  await wasm.flushPendingOps();
  wasm.fileName = fileName;
  const codeEngine = tryWasmDoc(wasm, ['getFieldList', 'setCodeFieldTexts']);
  const changed = codeEngine ? refreshFileNameFields(codeEngine, fileName, wasm.filePath) : 0;
  if (changed > 0) {
    await wasm.flushPendingOps();
    if (canvasView) await canvasView.loadDocument();
  }
  return { changed };
}

function toCopilotInputBridge(ih: InputHandler | null): CopilotInputBridge | null {
  if (!ih) return null;
  return {
    getCursorPosition: () => ih.getCursorPosition(),
    getSelection: () => ih.getSelection(),
    moveCursorTo: (pos) => ih.moveCursorTo(pos),
    executeOperation: (desc) => {
      ih.executeOperation({
        kind: desc.kind,
        operationType: desc.operationType,
        operation: (bridge) => desc.operation(bridge) ?? ih.getCursorPosition(),
        meta: desc.meta,
      });
    },
  };
}

function completeHostSave(fileName?: string, filePath?: string): Promise<{ ok: true; wasDirty: boolean }> {
  return Promise.resolve().then(async () => {
    const wasDirty = documentState.isDirty();
    if (filePath) wasm.filePath = filePath;
    if (fileName) await refreshFileNameFieldsInEditor(fileName, filePath);
    documentState.markClean('host-save');
    return { ok: true as const, wasDirty };
  });
}

// 호스트 통합용 공개 API — 팝업/포크 등 SDK 없이 스튜디오 페이지 안에서 통합하는
// 호스트를 위해 프로덕션 빌드에도 항상 노출한다 (iframe 호스트는 embed RPC 사용).
declare global {
  interface Window {
    rhwpStudio: {
      notifySaved: (fileName?: string) => ReturnType<typeof completeHostSave>;
      fonts: { setProvider: typeof setHostFontProvider; getState: typeof getHostFontState };
      automation?: AutomationHost;
    };
    __renderBackend?: RendererSessionDiagnostics['effectiveBackend'];
    __renderBackendFallbackReason?: RendererSessionDiagnostics['fallbackReason'];
    __rendererSelection?: RendererSessionDiagnostics;
  }
}

window.rhwpStudio = {
  notifySaved: (fileName?: string) => completeHostSave(fileName),
  fonts: { setProvider: setHostFontProvider, getState: getHostFontState },
};

let canvasView: CanvasView | null = null;
let inputHandler: InputHandler | null = null;
let documentAgent: DocumentAgentController | null = null;
let toolbar: Toolbar | null = null;
let ruler: Ruler | null = null;
let rendererSession: RendererSession | null = null;
let editMode: EditorEditMode = 'normal';
let rendererRuntimeRequest: EmbedRendererRuntimeRequestV1 | null = null;
let renderBackendFallbackReason: RenderBackendFallbackReason | null = null;
let rendererInitializationError: string | null = null;
let rendererInitialized = false;
let memoController: MemoController | null = null;
let suppressSharedChangeEvents = false;
let hwpSplitView: HwpSplitViewController | null = null;
const sharedBufferContext = {
  active: false,
  canUndo: false,
  canRedo: false,
  displayFileName: '',
};
// Written by the open pipeline, read by the status-bar listeners.
const viewState: OpenViewState = { totalSections: 1, lastAppliedLocalFontGeneration: null };
// ConsorsOffice: external web fonts are never loaded (bundled fonts only).
const extensionViewerSettings = { disableExternalWebFonts: true } as const;



// ─── UI chrome 프로파일


// ─── UI chrome 프로파일 ─────────────────────────────
// 문서 수명주기(열기/저장)를 호스트가 소유하는 임베드 구성용 opt-in 스위치.
// 파라미터가 없거나 미지원 값이면 full — 기존 표면 그대로다.
// ConsorsOffice: this build is embed-only. The host (parent window) owns open/save/new.
const chromeMode: 'embed' | 'full' = 'embed';

// ─── 커맨드 시스템 ─────────────────────────────
const registry = new CommandRegistry();

function getContext(): EditorContext {
  const hasDoc = wasm.pageCount > 0;
  const canEditFormField = inputHandler?.canEditCurrentFormField() ?? false;
  const isFormMode = editMode === 'form';
  return {
    hasDocument: hasDoc,
    hasSelection: inputHandler?.hasSelection() ?? false,
    hasCopiedFormat: inputHandler?.hasCopiedFormat() ?? false,
    inTable: inputHandler?.isInTable() ?? false,
    inCellSelectionMode: inputHandler?.isInCellSelectionMode() ?? false,
    hasMultiCellSelection: inputHandler?.hasMultiCellSelection() ?? false,
    hasTableTransposeClipboard: wasm.hasTableTransposeClipboard(),
    inTableObjectSelection: inputHandler?.isInTableObjectSelection() ?? false,
    inPictureObjectSelection: inputHandler?.isInPictureObjectSelection() ?? false,
    inField: inputHandler?.isInField() ?? false,
    isEditable: !isFormMode || canEditFormField,
    editMode,
    isFormMode,
    canEditFormField,
    canUndo: sharedBufferContext.active ? (sharedBufferContext.canUndo || (inputHandler?.canUndo() ?? false)) : (inputHandler?.canUndo() ?? false),
    canRedo: sharedBufferContext.active ? (sharedBufferContext.canRedo || (inputHandler?.canRedo() ?? false)) : (inputHandler?.canRedo() ?? false),
    zoom: canvasView?.getViewportManager().getZoom() ?? 1.0,
    showControlCodes: wasm.getShowControlCodes(),
    showParagraphMarks: wasm.getShowParagraphMarks(),
    isDirty: documentState.isDirty(),
    sourceFormat: hasDoc ? (wasm.getSourceFormat() as 'hwp' | 'hwpx' | 'hml') : undefined,
  };
}

function setEditMode(mode: EditorEditMode): void {
  editMode = mode;
  inputHandler?.setEditMode(mode);
  document.documentElement.dataset.editMode = mode;
  document.querySelectorAll('[data-cmd="view:form-mode"]').forEach(el => {
    el.classList.toggle('active', mode === 'form');
  });
  sbMessage().textContent = mode === 'form' ? t('ui.sbMessage.formMode') : t('ui.sbMessage.editMode');
  eventBus.emit('edit-mode-changed', mode);
  eventBus.emit('command-state-changed');
}

const commandServices: CommandServices = {
  eventBus,
  wasm,
  documentState,
  getContext,
  getInputHandler: () => inputHandler,
  getViewportManager: () => canvasView?.getViewportManager() ?? null,
  gotoPage: (globalPage) => canvasView?.gotoPage(globalPage) ?? false,
  refreshDocumentStatus: () => {
    sbMessage().textContent = t('ui.sbMessage.filePages', { p1: wasm.fileName, p2: wasm.pageCount });
  },
  setEditMode,
};

const dispatcher = new CommandDispatcher(registry, commandServices, eventBus);

// 자동화 표면 — 외부 JavaScript 가 커맨드·메뉴를 다루는 자리. 실행은 메뉴·툴바·키보드와 같은
// dispatcher 를 타므로 게이트가 갈리지 않는다. 메뉴 컨테이너는 이 시점에 아직 없을 수 있어
// 함수로 넘긴다.
const automation = new AutomationHost({
  registry,
  dispatcher,
  getContext,
  getMenuContainer: () => document.getElementById('menu-bar'),
});
window.rhwpStudio.automation = automation;


// 모든 내장 커맨드 등록. embed 프로파일에서는 문서 수명주기 커맨드를 등록하지 않는다 —
// registerAll이 메뉴 클릭·단축키·전역 단축키·커맨드 팔레트가 모두 지나는 choke point라
// 이 필터 하나로 충분하다. 파일 수명주기 커맨드에 더해 edit:compare-documents도 거른다:
// 비교 실행이 오른쪽 문서를 현재 에디터에 로드하는, 호스트가 감지할 수 없는 문서 교체
// 진입점이다. shortcut-map의 파일 매핑은 그대로 둔다: 매핑이 남아야 Ctrl+S/Ctrl+P가
// preventDefault로 계속 삼켜져 브라우저 저장/인쇄 대화상자로 빠지지 않는다.
// Ctrl+Shift+S의 셀 블록 문맥 라우터도 Save As가 미등록이면 이벤트만 소비하므로
// table:block-sum으로 폴스루하지 않는다. 미등록 커맨드 dispatch는 무해하게 false를 반환한다.
registry.registerAll(
  chromeMode === 'embed'
    ? fileCommands.filter((cmd) => !EMBED_HIDDEN_FILE_COMMAND_IDS.includes(cmd.id))
    : fileCommands,
);
registry.registerAll(
  chromeMode === 'embed'
    ? editCommands.filter((cmd) => !EMBED_HIDDEN_EDIT_COMMAND_IDS.includes(cmd.id))
    : editCommands,
);
// 오려 두기는 시스템 클립보드가 받은 뒤에만 선택 영역을 지운다 (메뉴가 보낸 명령에는 사용자 제스처가 없다).
const upstreamCut = registry.get('edit:cut');
if (upstreamCut) registry.register(safeCutCommand(upstreamCut));
const upstreamCopy = registry.get('edit:copy');
if (upstreamCopy) registry.register(safeCopyCommand(upstreamCopy));
const upstreamUndo = registry.get('edit:undo');
if (upstreamUndo) {
  registry.register({
    ...upstreamUndo,
    execute(services, params) {
      if (sharedBufferContext.active && sharedBufferContext.canUndo && shellCommandRelay.hasListener()) {
        shellCommandRelay.forward({ schemaVersion: 1, reason: SHELL_COMMAND_REASON, command: 'hwp-undo' });
        return;
      }
      return upstreamUndo.execute(services, params);
    },
  });
}
const upstreamRedo = registry.get('edit:redo');
if (upstreamRedo) {
  registry.register({
    ...upstreamRedo,
    execute(services, params) {
      if (sharedBufferContext.active && sharedBufferContext.canRedo && shellCommandRelay.hasListener()) {
        shellCommandRelay.forward({ schemaVersion: 1, reason: SHELL_COMMAND_REASON, command: 'hwp-redo' });
        return;
      }
      return upstreamRedo.execute(services, params);
    },
  });
}
registry.registerAll(viewCommands);
hwpSplitView = createHwpSplitView({
  getSource: () => wasm,
  onLayoutChanged: () => {
    window.dispatchEvent(new Event('resize'));
  },
});
registry.registerAll(createHwpSplitCommands(hwpSplitView));
registry.register(toolbarLabelsCommand);
initToolbarLabels();
const initialToolbarLabels = parseShellToolbarLabels(window.location.search);
if (initialToolbarLabels !== null) setToolbarLabels(initialToolbarLabels);
if (parseShellNativeMenu(window.location.search)) document.documentElement.dataset.nativeMenu = 'true';
registry.registerAll(formatCommands);
registry.registerAll(insertCommands);
registry.registerAll(tableCommands);
registry.register(cellSelectionEnterCommand);
// 보안 ▸ 문서 암호 설정·해제·배포용 문서 편집: passwords live only in native Rust HwpEditorSession (PD-396, PD-431, PD-1095).
const savePassword = createSavePassword(
  showHwpSavePasswordDialog,
  () => { eventBus.emit('document-password-set'); eventBus.emit('command-state-changed'); },
  () => eventBus.emit('command-state-changed'),
  () => wasm.requiresPasswordForSave || wasm.passwordSet,
  () => wasm.documentGeneration,
  showChangePasswordDialog);
registry.register(savePassword.command);
registry.register(savePassword.clearCommand);
registry.register(savePassword.changeCommand);
registry.register(distributionSaveDialogCommand);
registry.register(convertEditableCommand);
registry.register(documentInfoCommand);
registry.registerAll(pageCommands);
registry.register(pageNumberCommand);
registry.register(sectionBreakCommand);
// 쪽 > 다단 설정 나누기 (PD-459) 및 캐럿 기준 다단 설정 (PD-477).
registry.register(columnDefBreakCommand);
registry.registerAll(columnSettingsCommands);
// 입력 > 날짜/시간/파일 이름, 서식 > 개요 번호 모양, 도구 > 정렬, 보기 > 문서 창 > 가로·세로 눈금자 (PD-447).
registry.registerAll([dateStringCommand, dateCodeCommand, dateFormatCommand, outlineShapeCommand, sortCommand, skinSettingsCommand, privacyProtectionCommand, documentSecurityCommand]);
registry.registerAll([horizontalRulerCommand, verticalRulerCommand]);
// 보기 > 문서 창, 파일 > 새 탭·문서마당, 입력 > 차트·상호 참조, 검토 > 변경 내용 추적, 도움말 > 도움말 (PD-1116).
registry.registerAll([
  docTabsCommand, statusLineCommand, scrollBarsCommand, pageOutlineCommand, docWindowSettingsCommand,
  newTabCommand, templateGalleryCommand, chartInsertCommand, chartDataEditCommand, crossReferenceCommand,
  trackChangesToggleCommand, trackChangesDialogCommand, trackAcceptAllCommand, trackRejectAllCommand,
  helpCommand,
]);
initMissingBundleTabs(commandServices);
// 입력 > 파일 이름 넣기·글자 겹치기, 서식 > 개요 적용/해제, 편집 > 글자 바꾸기 (PD-452).
registry.registerAll([fileNameCommand, overlapCommand, outlineToggleCommand, changeCaseCommand, changeWidthCommand, changeKanaCommand]);
registry.registerAll([changeHanjaCommand, changeHangulCommand, changeScriptCommand]);
initRulers();
registry.registerAll(toolCommands);
// 입력·보기·검토 메뉴의 메모 명령(메모 창·메모 모양·새 메모)은 native session의 메모 API와 함께 동작한다.
registry.registerAll(createMemoCommands(() => memoController));
// 공식 메뉴의 키: 문자표 Ctrl+F10, 줄/칸 추가하기 Alt+Insert(줄/칸 지우기는 Alt+Delete), chord 표기는 Ctrl+K,H 꼴.
applyOfficialShortcuts(defaultShortcuts, registry);
const copilotToggleRelay = createCopilotToggleRelay();
const copilotActionRelay = createCopilotActionRelay();
registry.register({
  id: 'tool:copilot',
  label: '코파일럿',
  execute() {
    copilotToggleRelay.toggle();
  },
});

/**
 * embed 프로파일의 메뉴·도구막대 정리 — index.html은 그대로 두고 부트 시 런타임에
 * 제거한다(기본 full 프로파일의 정적 마크업·테스트에 무회귀). 숨김 커맨드를 참조하는
 * 모든 표면(파일 메뉴 항목, 편집 메뉴의 문서 비교, 도구막대 버튼·split 메뉴 항목)을
 * data-cmd로 일괄 제거한다. 모듈 스크립트는 문서 파스 후 실행되므로 이 시점의 톱레벨
 * DOM 접근은 안전하고, MenuBar는 이후 initialize()에서 정리된 DOM을 읽는다.
 * `#file-input`은 커맨드 표면이 아니라 입력 채널이므로 건드리지 않는다 —
 * setupFileInput이 존재를 전제한다.
 */
function pruneEmbedChrome(): void {
  for (const id of [...EMBED_HIDDEN_FILE_COMMAND_IDS, ...EMBED_HIDDEN_EDIT_COMMAND_IDS]) {
    document.querySelectorAll(`[data-cmd="${id}"]`).forEach((item) => item.remove());
  }
  const dropdown = document.querySelector('.menu-item[data-menu="file"] .menu-dropdown');
  if (!dropdown) return;
  dropdown.querySelectorAll('.md-sub[data-recent]').forEach((sub) => sub.remove());
  // 고아가 된 구분선 정리: 선행 항목이 없거나 구분선끼리 연속이면 제거하고,
  // 말단에 남은 구분선도 제거한다.
  dropdown.querySelectorAll('.md-sep').forEach((sep) => {
    const prev = sep.previousElementSibling;
    if (!prev || prev.classList.contains('md-sep')) sep.remove();
  });
  const last = dropdown.lastElementChild;
  if (last?.classList.contains('md-sep')) last.remove();
}
if (chromeMode === 'embed') pruneEmbedChrome();

if (chromeMode === 'embed') {
  // 문서 로드 전에는 InputHandler가 없어 shortcut-map 경로가 저장·인쇄 단축키를
  // 삼키지 못하고 브라우저 저장/인쇄 대화상자로 빠진다. 초기화를 기다리지 않는
  // 모듈 최상위 등록이라 WASM 로딩 중에도 새지 않고, capture 단계라 다이얼로그
  // 등의 stopPropagation보다 먼저 돌며, preventDefault만 한다 — 대상 커맨드는
  // embed에서 미등록이고, InputHandler 활성 시의 중복 preventDefault는 무해하다.
  document.addEventListener('keydown', (e) => {
    if (isEmbedSwallowedFileShortcut(e)) e.preventDefault();
  }, true);
}

// ConsorsOffice: 편집기에 포커스가 있어도 셸의 Ctrl+S·O·N·K·W를 쓸 수 있도록, 셸이 `?shellKeys=`로 알려 준
// 조합만 embed 포트로 전달한다. 전달하는 것은 조합 문자열뿐이며 일반 입력은 건드리지 않는다.
const shellShortcutRelay = createShellShortcutRelay();
if (chromeMode === 'embed') {
  const shellKeys = parseShellKeys(window.location.search);
  if (shellKeys.length > 0) {
    const shellKeySet: ReadonlySet<string> = new Set(shellKeys);
    document.addEventListener('keydown', (e) => {
      const combo = matchShellShortcut(e, shellKeySet);
      if (combo === null || !shellShortcutRelay.hasListener()) return;
      e.preventDefault();
      e.stopPropagation();
      shellShortcutRelay.forward(combo);
    }, true);
  }
}

// ConsorsOffice: the 파일 and 보기 ▸ 창 menus carry shell commands; they travel over the embed port by name only.
const shellCommandRelay = createShellCommandRelay();
if (chromeMode === 'embed') {
  const menuBar = document.getElementById('menu-bar');
  if (menuBar) installShellMenu(menuBar, shellCommandRelay, () => copilotToggleRelay.toggle());
  const iconToolbar = document.getElementById('icon-toolbar');
  if (iconToolbar) installShellMenu(iconToolbar, shellCommandRelay);
}

// ConsorsOffice (host-fonts-v1): the machine's fonts come from the shell over the embed port (PD-128).
const shellFontBridge = createShellFontBridge();

// 상태 바 요소
const sbMessage = () => document.getElementById('sb-message')!;
const sbPage = () => document.getElementById('sb-page')!;
const sbSection = () => document.getElementById('sb-section')!;
const sbZoomVal = () => document.getElementById('sb-zoom-val')!;
async function initialize(): Promise<void> {
  const msg = sbMessage();
  try {
    msg.textContent = extensionViewerSettings.disableExternalWebFonts
      ? '로컬 폰트 준비 중…'
      : '웹폰트 로딩 중…';
    await loadWebFonts([], undefined, extensionViewerSettings);  // CSS @font-face 등록 + CRITICAL 폰트만 로드
    msg.textContent = '편집기 준비 중…';
    await wasm.initialize();
    // ConsorsOffice: Canvas2D only (CanvasKit is not bundled).
    const renderBackendRequest = { backend: 'canvas2d' as const, source: 'default' as const };
    const canvaskitModeRequest = { mode: 'default' as const, source: 'default' as const };
    const canvaskitSurfaceRequest = { preference: 'auto' as const, requested: 'auto' as const };
    const renderProfile = 'screen' as const;
    rendererRuntimeRequest = {
      backend: renderBackendRequest,
      canvaskitMode: canvaskitModeRequest,
      canvaskitSurface: canvaskitSurfaceRequest,
      renderProfile,
    };
    renderBackendFallbackReason = null;
    rendererSession = new RendererSession(
      renderBackendRequest,
      canvaskitModeRequest,
      canvaskitSurfaceRequest,
      renderProfile,
      async () => {
        throw new Error('CanvasKit is not available in the ConsorsOffice build');
      },
    );
    msg.textContent = 'HWP 파일을 선택해주세요.';

    const container = document.getElementById('scroll-container')!;
    canvasView = new CanvasView(
      container,
      wasm,
      eventBus,
      rendererSession,
    );

    // [#3313] 외부 연결 그림(HWP3 pic_type=0)의 비동기 주입이 첫 렌더 이후에 끝나면
    // 화면이 이전 프레임(그림 없는 상태)에 머무른다. 주입 완료 시 뷰 문서를 다시
    // 로드해 페이지 트리를 재구성한다 — dirty 마킹 없는 뷰 전용 갱신.
    wasm.onExternalImagesInjected = () => {
      void canvasView?.loadDocument();
    };

    // 눈금자 초기화
    ruler = new Ruler(
      document.getElementById('h-ruler') as HTMLCanvasElement,
      document.getElementById('v-ruler') as HTMLCanvasElement,
      container,
      eventBus,
      wasm,
      canvasView.getVirtualScroll(),
      canvasView.getViewportManager(),
    );

    inputHandler = new InputHandler(
      container, wasm, eventBus,
      canvasView.getVirtualScroll(),
      canvasView.getViewportManager(),
    );
    inputHandler.setEditMode(editMode);
    documentAgent?.dispose();
    documentAgent = new DocumentAgentController({
      wasm,
      input: inputHandler,
      eventBus,
      isDirty: () => documentState.isDirty(),
      render: () => canvasView!.refreshDocumentAgentMutation(),
    });

    // 눈금자 핀 드래그 커밋 — 종류(문단 서식/쪽 여백)에 따라 InputHandler 호출은 다르지만
    // 진입점은 하나다. 콜백 두 개로 나뉘어 있었을 때 한쪽만 executeOperation 커밋 경로를
    // 타고 다른 쪽은 wasm을 직접 호출하는 어긋남이 실제로 발생했었다 — 쪽 여백 핀 드래그가
    // 모델은 바꿨지만 CanvasView를 재플로우시키지 못한 사례. 여기서 그 어긋남을 구조적으로
    // 막는다: 두 갈래 모두 이 한 함수 안에서, 같은 InputHandler 커밋 원리(executeOperation)
    // 를 거친다.
    ruler.onCommitPin = (commit) => {
      if (!inputHandler) return;
      if (commit.kind === 'paraProps') {
        inputHandler.applyParaPropsAtCursor(commit.props);
        return;
      }
      inputHandler.executeOperation({
        kind: 'snapshot',
        operationType: 'pageMargin',
        operation: (wasm) => {
          wasm.setPageMargin(commit.pageIdx, commit.marginKind, commit.hwpunit);
          return inputHandler!.getCursorPosition();
        },
      });
    };

    // [#4180] 저장 시점 캐럿 스탬핑 — 셀/글상자 캐럿은 현행 캐럿 필드(list_id 를
    // 구역 인덱스로 쓰는 rhwp 관례)로 표현 불가 → 호스트 문단 시작으로 강등.
    wasm.onBeforeExport = () => {
      const p = inputHandler?.getCursorPosition();
      if (!p) return;
      wasm.setCaretPosition(
        p.sectionIndex,
        p.parentParaIndex ?? p.paragraphIndex,
        p.parentParaIndex !== undefined ? 0 : p.charOffset,
      );
    };

    toolbar = new Toolbar(document.getElementById('style-bar')!, wasm, eventBus, dispatcher);
    toolbar.setEnabled(false);

    // InputHandler에 커맨드 디스패처 및 컨텍스트 메뉴 주입
    inputHandler.setDispatcher(dispatcher);
    inputHandler.setContextMenu(new ContextMenu(dispatcher, registry, (action) => {
      const sel = readSelectionStart(wasm, toCopilotInputBridge(inputHandler));
      copilotActionRelay.emit(action, sel);
    }));
    inputHandler.setCommandPalette(new CommandPalette(registry, dispatcher));
    inputHandler.setCellSelectionRenderer(
      new CellSelectionRenderer(
        container,
        canvasView.getVirtualScroll(),
        (phase) => eventBus.emit('cell-selection-phase-changed', phase),
      ),
    );
    inputHandler.setTableObjectRenderer(
      new TableObjectRenderer(container, canvasView.getVirtualScroll()),
    );
    inputHandler.setTableResizeRenderer(
      new TableResizeRenderer(container, canvasView.getVirtualScroll()),
    );
    inputHandler.setPictureObjectRenderer(
      new TableObjectRenderer(container, canvasView.getVirtualScroll(), true),
    );

    enhanceCustomSelects(document);
    enhanceCharShapeDialogs(document);

    new MenuBar(document.getElementById('menu-bar')!, eventBus, dispatcher, registry);

    if (detectPlatformKind() === 'mac') applyMacShortcutPresentation(document);
    installNonEditorContextMenuGuards(document);

    wireToolbars(dispatcher);

    setupFileInput({ wasm, chromeMode, loadFile, getInputHandler: () => inputHandler });
    setupZoomControls(canvasView, dispatcher);
    setupEventListeners();
    memoController = new MemoController(commandServices);
    memoController.editHandler = (id) => {
      if (memoController) openMemoDialog(commandServices, memoController, { initialId: id, editOnly: true }, false);
    };
    setupModalFocusRestore();
    setupGlobalShortcuts({ dispatcher, getInputHandler: () => inputHandler, getCanvasView: () => canvasView });
    installSecretClipboardGuard(document);
    // ConsorsOffice: no startup document. The host loads or creates the document over the embed protocol.
    rendererInitialized = true;
  } catch (error) {
    rendererInitializationError = error instanceof Error ? error.message : String(error);
    msg.textContent = `편집기 초기화 실패: ${error}`;
    console.error('[main] 편집기 초기화 실패:', error);
  }
}

/** 마지막 모달 종료 뒤 활성 편집기의 키보드 진입점을 textarea로 되돌린다. */
function setupModalFocusRestore(): void {
  document.addEventListener(MODAL_DIALOG_CLOSED_EVENT, () => {
    if (inputHandler?.isActive()) inputHandler.focus();
  });
}

function setupEventListeners(): void {
  sbPage().addEventListener('click', () => {
    dispatcher.dispatch('edit:goto');
  });

  eventBus.on('current-page-changed', (page, _total) => {
    const pageIdx = page as number;
    // 쪽 정보 한 번으로 쪽번호와 구역을 함께 갱신한다.
    let pageInfo: PageInfo | null = null;
    if (wasm.pageCount > 0) {
      try {
        pageInfo = wasm.getPageInfo(pageIdx);
      } catch { /* 무시 */ }
    }
    // 현재 쪽은 문서가 매기는 쪽번호를 쓴다 — 한글과 같은 규칙이다.
    sbPage().textContent = formatPageIndicator({
      pageIndex: pageIdx,
      totalPages: _total as number,
      documentPageNumber: pageInfo?.pageNumber,
    });
    if (pageInfo) {
      // 구역 나누기가 구역 수를 바꾸므로 문서를 열 때 센 값을 쓰지 않고 쪽이 바뀔 때마다 읽는다 (PD-403).
      viewState.totalSections = wasm.getSectionCount();
      sbSection().textContent = t('ui.sbSection.text', { p1: pageInfo.sectionIndex + 1, p2: viewState.totalSections });
    }
  });

  // 맞춤 선택은 배율 수치가 아니라 규칙이므로 그 자체를 저장한다 — 휠·가로바·수치 배율은
  // 뷰포트가 'none' 을 알려 저장된 맞춤을 푼다.
  eventBus.on('zoom-fit-mode-changed', (mode) => {
    userSettings.setZoomFitMode(normalizeZoomFitMode(mode));
  });

  eventBus.on('zoom-level-display', (zoom) => {
    const percent = Math.round((zoom as number) * 100);
    sbZoomVal().textContent = `${percent}%`;
    const range = document.getElementById('sb-zoom-range') as HTMLInputElement | null;
    if (range) {
      range.value = String(percentToZoomSliderPosition(percent));
      range.setAttribute('aria-valuetext', `${percent}%`);
    }
  });

  // 삽입/수정 모드 토글
  eventBus.on('insert-mode-changed', (insertMode) => {
    document.getElementById('sb-mode')!.textContent = (insertMode as boolean) ? t('ui.sbMode.label') : t('ui.sbMode.label.overwrite');
  });

  eventBus.on('cell-selection-phase-changed', (nextPhase) => {
    const selectionStatus = document.getElementById('sb-cell-selection')!;
    const phase = nextPhase as CellSelectionPhase | null;
    selectionStatus.hidden = phase === null;
    const nextLabel = phase === null ? '' : cellSelectionPhaseLabel(phase);
    // zoom·방향키로 동일 단계를 다시 그릴 때 live region을 반복 발화하지 않는다.
    if (selectionStatus.textContent !== nextLabel) selectionStatus.textContent = nextLabel;
  });

  eventBus.on('document-mutated', (reason) => {
    if (!suppressSharedChangeEvents) {
      documentState.markDirty(typeof reason === 'string' ? reason : 'document-mutated');
    }
    void hwpSplitView?.refresh({ preserveScroll: true });
  });

  eventBus.on('document-changed', (reason) => {
    if (reason === 'copilot-preview') return;
    if (!suppressSharedChangeEvents) {
      documentState.markDirty(typeof reason === 'string' ? reason : 'document-changed');
    }
    void hwpSplitView?.refresh({ preserveScroll: true });
  });

  eventBus.on('renderer-selection-changed', (payload) => {
    const diagnostics = payload as RendererSessionDiagnostics;
    renderBackendFallbackReason = diagnostics.fallbackReason;
    if (import.meta.env.DEV) {
      window.__renderBackend = diagnostics.effectiveBackend;
      window.__renderBackendFallbackReason = diagnostics.fallbackReason;
      window.__rendererSelection = diagnostics;
    }
  });

  onHostFontsChanged(() => {
    if (!canvasView || wasm.pageCount === 0) return;
    wasm.invalidateCanvasMetricFonts();
    void canvasView.refreshFontResources().catch(error => {
      console.warn('[HostFonts] View refresh failed:', error);
    });
  });

  eventBus.on('local-fonts-changed', () => {
    if (!canvasView || wasm.pageCount === 0) return;
    const state = getLocalFontState();
    const generation = `${state.detectedAt ?? 'none'}:${state.source ?? 'none'}:${state.count}`;
    if (generation === viewState.lastAppliedLocalFontGeneration) return;
    viewState.lastAppliedLocalFontGeneration = generation;
    wasm.invalidateCanvasMetricFonts();

    // Canvas2D는 Rust layout과 문서를 다시 열지 않고 현재 보이는 view만 새 family chain으로 그린다.
    eventBus.emit('document-view-changed');
  });

  document.fonts.addEventListener('loadingdone', () => {
    if (!canvasView || wasm.pageCount === 0) return;
    wasm.invalidateCanvasMetricFonts();
    eventBus.emit('document-view-changed');
  });

  eventBus.on('document-dirty-changed', () => {
    eventBus.emit('command-state-changed');
  });

  // 필드 정보 표시
  const sbField = document.getElementById('sb-field');
  eventBus.on('field-info-changed', (info) => {
    if (!sbField) return;
    const fi = info as { fieldId: number; fieldType: string; guideName?: string } | null;
    if (fi) {
      const label = fi.guideName || `#${fi.fieldId}`;
      sbField.textContent = `[누름틀] ${label}`;
      sbField.style.display = '';
    } else {
      sbField.textContent = '';
      sbField.style.display = 'none';
    }
  });

  wireContextToolbarGroups(eventBus, iconToolbarScroller);
}

// 수식 더블클릭 → 수식 편집 대화상자
eventBus.on('equation-edit-request', () => {
  dispatcher.dispatch('insert:equation-edit');
});

// [#4694] 차트 더블클릭 → 차트 데이터 편집 대화상자
eventBus.on('chart-data-edit-request', () => {
  dispatcher.dispatch('insert:chart-data-edit');
});

const { loadFile, loadBytes, createNewDocument, canReplaceCurrentDocument } = createOpenPipeline({
  wasm,
  eventBus,
  documentState,
  commandServices,
  chromeMode,
  extensionViewerSettings,
  viewState,
  getCanvasView: () => canvasView,
  getInputHandler: () => inputHandler,
  getToolbar: () => toolbar,
  sbMessage,
  sbSection,
});

const initPromise = initialize();

const domHighlightNodes = new WeakMap<HighlightOverlayElement, HTMLElement>();

function wrapDomHighlightElement(el: HTMLElement): HighlightOverlayElement {
  const wrapper: HighlightOverlayElement = {
    get style(): Record<string, string> {
      return new Proxy<Record<string, string>>({}, {
        set(_target, prop, value) {
          if (typeof prop === 'string' && typeof value === 'string') {
            el.style.setProperty(prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`), value);
          }
          return true;
        },
      });
    },
    get textContent(): string | null { return el.textContent; },
    set textContent(v: string | null) { el.textContent = v; },
    setAttribute(name: string, value: string): void { el.setAttribute(name, value); },
    remove(): void { el.remove(); },
  };
  domHighlightNodes.set(wrapper, el);
  return wrapper;
}

const copilotHighlighter = createHighlightController({
  get container() {
    const sc = document.getElementById('scroll-container');
    if (!sc) return null;
    return {
      appendChild(node: HighlightOverlayElement) {
        const realEl = domHighlightNodes.get(node);
        if (realEl) sc.appendChild(realEl);
        return node;
      },
      querySelector(selector: string) {
        const found = sc.querySelector(selector);
        return found instanceof HTMLElement ? wrapDomHighlightElement(found) : null;
      },
    };
  },
  createElement(tag: string): HighlightOverlayElement {
    return wrapDomHighlightElement(document.createElement(tag));
  },
  getParagraphRect(section: number, paragraph: number, startOffset?: number, endOffset?: number) {
    const start = startOffset ?? 0;
    const len = wasm.getParagraphLength(section, paragraph);
    const end = endOffset !== undefined ? Math.min(endOffset, len) : Math.max(start + 1, Math.min(len, start + 32));
    const rects = typeof wasm.getSelectionRects === 'function'
      ? wasm.getSelectionRects(section, paragraph, start, paragraph, end)
      : [];
    const first = rects[0];
    if (first && Number.isFinite(first.left) && Number.isFinite(first.top) && first.height > 0) {
      return { visible: true, left: first.left, top: first.top, width: Math.max(24, first.width), height: first.height };
    }
    return { visible: false, left: 0, top: 0, width: 0, height: 0 };
  },
  scrollToParagraph(section: number, paragraph: number) {
    const sc = document.getElementById('scroll-container');
    if (!sc) return;
    const len = wasm.getParagraphLength(section, paragraph);
    const rects = len > 0 && typeof wasm.getSelectionRects === 'function'
      ? wasm.getSelectionRects(section, paragraph, 0, paragraph, Math.max(1, Math.min(len, 16)))
      : [];
    const first = rects[0];
    if (first && Number.isFinite(first.top)) {
      const targetTop = Math.max(0, Math.round(first.top - sc.clientHeight * 0.3));
      sc.scrollTo({ top: targetTop, behavior: 'smooth' });
      return;
    }
    const pageRes = wasm.getPageOfPosition(section, paragraph);
    if (pageRes.ok && typeof pageRes.page === 'number' && Number.isSafeInteger(pageRes.page) && pageRes.page >= 0) {
      const vs = canvasView?.getVirtualScroll();
      if (vs) {
        const y = vs.getPageOffset(pageRes.page);
        if (Number.isFinite(y)) {
          sc.scrollTo({ top: Math.max(0, Math.round(y)), behavior: 'smooth' });
        }
      }
    }
  },
});

installEmbedRuntime({
  hostWindow: window,
  parentWindow: window.parent,
  // ConsorsOffice: besides agent changes, the host is told about dirty-state transitions and every
  // edit (reason 'dirty_changed' / 'edited'), so it can drive its unsaved-changes guard and autosave.
  subscribeDocumentChanged: (listener) => {
    const offs = [
      shellShortcutRelay.add(listener),
      shellCommandRelay.add(listener),
      copilotToggleRelay.add(listener),
      copilotActionRelay.add(listener),
      observeChromeInsets(listener),
      onToolbarLabelsToggle((visible) => listener({ schemaVersion: 1, reason: SHELL_TOOLBAR_LABELS_REASON, visible })),
      shellFontBridge.relay.add((request) => listener({ ...request })),
      shellHwpRpcBridge.relay.add((request) => listener({ ...request })),
      eventBus.on('document-agent-changed', listener),
      eventBus.on('document-dirty-changed', (change) => {
        if (suppressSharedChangeEvents) return;
        listener({ schemaVersion: 1, reason: 'dirty_changed', dirty: (change as { dirty?: boolean })?.dirty === true });
      }),
      // 보안 ▸ 문서 암호 설정: the host drops its plain autosave copy at once (only the fact, never the password).
      eventBus.on('document-password-set', () => listener({ schemaVersion: 1, reason: 'password_set' })),
      eventBus.on('document-mutated', () => {
        if (!suppressSharedChangeEvents) listener({ schemaVersion: 1, reason: 'edited', documentGeneration: wasm.documentGeneration });
      }),
      eventBus.on('document-changed', (reason) => {
        if (reason !== 'copilot-preview' && !suppressSharedChangeEvents) listener({ schemaVersion: 1, reason: 'edited', documentGeneration: wasm.documentGeneration });
      }),
    ];
    return () => offs.forEach((off) => off());
  },
  handlers: serializeEmbedRpcHandlers({
    async ready() {
      await initPromise;
      return true;
    },
    async loadFile(data, fileName, skipUnsavedGuard, suppressDialogs, filePath) {
      await initPromise;
      await wasm.flushPendingOps();
      if (!await canReplaceCurrentDocument(skipUnsavedGuard)) {
        throw new Error('문서 열기가 취소되었습니다.');
      }
      await loadBytes(data, fileName, null, undefined, { suppressDialogs });
      wasm.filePath = typeof filePath === 'string' ? filePath : '';
      return { pageCount: wasm.pageCount };
    },
    async pageCount() {
      await initPromise;
      await wasm.flushPendingOps();
      return wasm.pageCount;
    },
    // ConsorsOffice extension (save-protection-v1): native Rust session reports protection flags only (never the password).
    async getSaveProtection() {
      await initPromise;
      return wasm.getSaveProtection();
    },
    // ConsorsOffice extension (save-password-v1): native Rust session encrypts and verifies using its stored ZeroizingSecret.
    async exportHwpProtected() {
      await initPromise;
      return savePassword.exportBytes(wasm, 'hwp');
    },
    async exportHwpxProtected() {
      await initPromise;
      return savePassword.exportBytes(wasm, 'hwpx');
    },
    async verifyProtectedBytes(data) {
      await initPromise;
      return savePassword.verifyBytes(wasm, data);
    },
    async clearSaveProtection() {
      await initPromise;
      await wasm.clearSavePassword();
      return { cleared: true as const };
    },
    // ConsorsOffice extension (host-fonts-v1): the shell lists the installed fonts and reads one on
    // request; the editor draws the document in them when it has them and keeps its bundled fonts
    // otherwise. The catalog loads in the background, so this answers at once.
    async enableHostFonts() {
      await initPromise;
      void setHostFontProvider(shellFontBridge.provider);
      return { enabled: true as const };
    },
    async hostFontsReply(params) {
      return shellFontBridge.reply(params);
    },
    async hwpSessionReply(params) {
      return shellHwpRpcBridge.reply(params);
    },
    // ConsorsOffice extension (drag-over-v1): the shell tells the editor a droppable file is over the window.
    async setDragOver(active) {
      document.getElementById('scroll-container')?.classList.toggle('drag-over', active);
      return { applied: true as const };
    },
    // ConsorsOffice extension (copilot-v1): bounded paragraph range reading, outline scan, and single-snapshot batch edits.
    async readParagraphRange(params) {
      await initPromise;
      await wasm.flushPendingOps();
      return readParagraphRangeAsync(wasm, toCopilotInputBridge(inputHandler), params);
    },
    async readDocumentOutline() {
      await initPromise;
      await wasm.flushPendingOps();
      return readDocumentOutlineAsync(wasm);
    },
    async readTableRows(params) {
      await initPromise;
      await wasm.flushPendingOps();
      return readTableRowsAsync(wasm, params);
    },
    async applyCopilotEdits(params) {
      await initPromise;
      await wasm.flushPendingOps();
      const result = await applyCopilotEditsAsync(wasm, toCopilotInputBridge(inputHandler), params);
      await wasm.flushPendingOps();
      result.documentGeneration = wasm.documentGeneration;
      result.pageCountAfter = wasm.pageCount;
      if (canvasView) {
        sbMessage().textContent = t('ui.sbMessage.filePages', { p1: wasm.fileName, p2: wasm.pageCount });
      }
      return result;
    },
    async suggestRedline(params) {
      await initPromise;
      await wasm.flushPendingOps();
      const result = await suggestRedlineAsync(wasm, toCopilotInputBridge(inputHandler), params);
      await wasm.flushPendingOps();
      result.documentGeneration = wasm.documentGeneration;
      return result;
    },
    async addComment(params) {
      await initPromise;
      await wasm.flushPendingOps();
      const result = addComment(wasm, params);
      await wasm.flushPendingOps();
      result.documentGeneration = wasm.documentGeneration;
      return result;
    },
    async fillTemplateFields(params) {
      await initPromise;
      await wasm.flushPendingOps();
      const result = fillTemplateFields(wasm, toCopilotInputBridge(inputHandler), params);
      await wasm.flushPendingOps();
      result.documentGeneration = wasm.documentGeneration;
      if (canvasView) {
        sbMessage().textContent = t('ui.sbMessage.filePages', { p1: wasm.fileName, p2: wasm.pageCount });
      }
      return result;
    },
    async listTemplateFields(params) {
      await initPromise;
      await wasm.flushPendingOps();
      return listTemplateFields(wasm, params);
    },
    async highlightTarget(params) {
      await initPromise;
      return copilotHighlighter.highlightTarget(wasm, params);
    },
    async clearHighlight() {
      await initPromise;
      return copilotHighlighter.clearHighlight();
    },
    async previewCopilotText(params) {
      await initPromise;
      await wasm.flushPendingOps();
      const result = await wasm.runWithoutDocumentGenerationBump(async () => {
        const previewRes = previewCopilotText(wasm, toCopilotInputBridge(inputHandler), params);
        await wasm.flushPendingOps();
        return previewRes;
      });
      if (params.render !== false) {
        eventBus.emit('document-changed', 'copilot-preview');
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      }
      return { ...result, caret: readCaretRect(document) };
    },
    // ConsorsOffice extension (selection-start-v1): where the selection starts, or the caret when there is none (read only).
    async getSelectionStart() {
      await initPromise;
      await wasm.flushPendingOps();
      return readSelectionStart(wasm, toCopilotInputBridge(inputHandler));
    },
    // ConsorsOffice extension (caret-rect-v1): where the caret is, read only (the Copilot pointer of the shell goes there).
    async getCaretRect() {
      await initPromise;
      await wasm.flushPendingOps();
      return readCaretRect(document);
    },
    async getRendererDiagnostics(pageIndex) {
      await initPromise;
      const selection = canvasView?.getRendererSessionDiagnostics() ?? null;
      return {
        schemaVersion: 1 as const,
        request: rendererRuntimeRequest,
        initialized: rendererInitialized,
        initializationError: rendererInitializationError,
        effectiveBackend: selection?.effectiveBackend ?? null,
        backendFallbackReason: selection?.fallbackReason ?? renderBackendFallbackReason,
        selection,
        page: {
          index: pageIndex,
          canvaskit: null,
        },
      };
    },
    async getFontDecisionTrace(pageIndex, maxCharacters) {
      await initPromise;
      return enrichFontDecisionTrace(
        JSON.stringify(wasm.getFontDecisionTrace(pageIndex, maxCharacters)),
        {
          canvasKitEvidence: () => null,
        },
      );
    },
    async getPageSvg(page, profile) {
      await initPromise;
      return profile === undefined ? wasm.renderPageSvg(page) : wasm.renderPageSvgWithProfile(page, profile);
    },
    // ConsorsOffice extension (print-pages-v1): the shell prints from batches of print-profile pages.
    async getPrintPages(from, count) {
      await initPromise;
      if (from === 0) commandServices.getInputHandler()?.flushDeferredPaginationIfNeeded('print');
      return renderPrintBatch(wasm, from, count);
    },
    async exportHwp() {
      await initPromise;
      return wasm.exportHwp();
    },
    async exportHwpx() {
      await initPromise;
      return wasm.exportHwpx();
    },
    async exportHwpDistribution(options) {
      await initPromise;
      if (options?.promptDialog === true) {
        const choice = await showDistributionSaveDialog();
        if (!choice) return { cancelled: true as const };
        return wasm.exportHwpDistribution(choice);
      }
      return wasm.exportHwpDistribution(options);
    },
    async exportHml() {
      await initPromise;
      return wasm.exportHml();
    },
    async getHmlSaveState() {
      await initPromise;
      return wasm.getHmlSaveState();
    },
    async exportHwpVerify() {
      await initPromise;
      return parseWasmJson(await wasm.exportHwpVerify(), isRecord, 'exportHwpVerify');
    },
    async notifySaved(fileName, filePath) {
      await initPromise;
      return completeHostSave(fileName, filePath);
    },
    async refreshFileNameFields(fileName, filePath) {
      await initPromise;
      return refreshFileNameFieldsInEditor(fileName, filePath);
    },
    async applySharedBytes(data, fileName, dirty) {
      await initPromise;
      await wasm.flushPendingOps();
      const sc = document.getElementById('scroll-container');
      const prevScrollTop = sc ? sc.scrollTop : 0;
      const prevScrollLeft = sc ? sc.scrollLeft : 0;
      const vm = canvasView?.getViewportManager() ?? null;
      const prevZoom = vm ? vm.getZoom() : 1.0;
      const prevCursor = inputHandler?.getCursorPosition() ?? null;
      const prevSplitScrolls = hwpSplitView?.getScrollStates() ?? [];

      suppressSharedChangeEvents = true;
      try {
        // Non-interactive load: encrypted/password-required documents fail closed without opening a prompt.
        const docInfo = await wasm.loadDocument(data, fileName);
        canvasView?.prepareDocumentLoad();
        eventBus.emit('document-swapped');
        viewState.totalSections = docInfo.sectionCount ?? 1;
        sbSection().textContent = t('ui.sbSection.text', { p1: 1, p2: viewState.totalSections });
        await canvasView?.loadDocument();
        if (vm && Math.abs(vm.getZoom() - prevZoom) > 0.001) {
          vm.setZoom(prevZoom);
        }
        if (sc) {
          const maxY = Math.max(0, sc.scrollHeight - sc.clientHeight);
          const maxX = Math.max(0, sc.scrollWidth - sc.clientWidth);
          sc.scrollTop = Math.max(0, Math.min(prevScrollTop, maxY));
          sc.scrollLeft = Math.max(0, Math.min(prevScrollLeft, maxX));
          vm?.setScrollTop(sc.scrollTop);
          vm?.setScrollLeft(sc.scrollLeft);
        }
        if (inputHandler && prevCursor) {
          const secCount = Math.max(1, wasm.getSectionCount());
          const sec = Math.max(0, Math.min(prevCursor.sectionIndex, secCount - 1));
          const paraCount = Math.max(1, wasm.getParagraphCount(sec));
          const para = Math.max(0, Math.min(prevCursor.paragraphIndex, paraCount - 1));
          const paraLen = Math.max(0, wasm.getParagraphLength(sec, para));
          const offset = Math.max(0, Math.min(prevCursor.charOffset, paraLen));
          try {
            inputHandler.moveCursorTo({ sectionIndex: sec, paragraphIndex: para, charOffset: offset });
          } catch {
            // Keep default caret if layout coordinates changed across sections.
          }
        }
        if (dirty) documentState.markDirty('shared-sync');
        else documentState.markClean('shared-sync');
        const shownName = sharedBufferContext.displayFileName || fileName;
        sbMessage().textContent = t('ui.sbMessage.filePages', { p1: shownName, p2: wasm.pageCount });
      } finally {
        suppressSharedChangeEvents = false;
      }
      if (hwpSplitView && hwpSplitView.getMode() !== 'none') {
        await hwpSplitView.refresh({ preserveScroll: false });
        hwpSplitView.restoreScrollStates(prevSplitScrolls);
      }
      eventBus.emit('command-state-changed');
      return { pageCount: wasm.pageCount };
    },
    async getViewState() {
      await initPromise;
      await wasm.flushPendingOps();
      const sc = document.getElementById('scroll-container');
      const vm = canvasView?.getViewportManager() ?? null;
      const cur = inputHandler?.getCursorPosition() ?? null;
      const pageText = sbPage().textContent ?? '';
      const pageMatch = /(\d+)\s*\//.exec(pageText);
      const page = pageMatch ? Number.parseInt(pageMatch[1], 10) : 1;
      return {
        scrollTop: sc ? Math.round(sc.scrollTop) : 0,
        scrollLeft: sc ? Math.round(sc.scrollLeft) : 0,
        page: Number.isFinite(page) && page >= 1 ? page : 1,
        pageCount: wasm.pageCount,
        zoom: vm ? vm.getZoom() : 1.0,
        splitMode: hwpSplitView?.getMode() ?? 'none',
        splitScrollTop: Math.round(hwpSplitView?.getPrimarySplitScrollTop() ?? 0),
        cursor: cur
          ? { sectionIndex: cur.sectionIndex, paragraphIndex: cur.paragraphIndex, charOffset: cur.charOffset }
          : null,
      };
    },
    async getDocumentState() {
      await initPromise;
      await wasm.flushPendingOps();
      if (!documentAgent) throw new Error('Document agent is not initialized');
      const state = await documentAgent.getDocumentState();
      return { ...state, totalParagraphs: countTotalParagraphs(wasm) };
    },
    async getSelectionContext() {
      await initPromise;
      await wasm.flushPendingOps();
      if (!documentAgent) throw new Error('Document agent is not initialized');
      return documentAgent.getSelectionContext();
    },
    async applyTextCommand(command) {
      await initPromise;
      await wasm.flushPendingOps();
      if (!documentAgent) throw new Error('Document agent is not initialized');
      const receipt = await documentAgent.applyTextCommand(command);
      await wasm.flushPendingOps();
      return receipt;
    },
    async revertTextCommand(command) {
      await initPromise;
      await wasm.flushPendingOps();
      if (!documentAgent) throw new Error('Document agent is not initialized');
      const receipt = await documentAgent.revertTextCommand(command);
      await wasm.flushPendingOps();
      return receipt;
    },
    async focusTarget(target) {
      await initPromise;
      await wasm.flushPendingOps();
      if (!documentAgent) throw new Error('Document agent is not initialized');
      await Promise.all([
        wasm.prefetchCaretRect(target.section, target.paragraph, 0),
        wasm.prefetchCaretRect(target.section, target.paragraph, target.length),
        wasm.prefetchSelectionRects(target.section, target.paragraph, 0, target.paragraph, target.length),
      ]);
      return documentAgent.focusTarget(target);
    },

    // ── 브리지 확장 (P4) — 자동화·플러그인·창 제어 ─────────
    async automationList() { await initPromise; return automation.listCommands(); },
    async automationMenuModel() { await initPromise; return automation.getMenuModel(); },
    async automationIsEnabled(id) { await initPromise; await wasm.flushPendingOps(); return automation.isEnabled(id); },
    async automationExecute(id, params, options) {
      await initPromise;
      await wasm.flushPendingOps();
      const result = await runEditCommand(
        id,
        document.activeElement,
        (name) => document.execCommand(name),
        () => automation.execute(id, params, options),
      );
      await wasm.flushPendingOps();
      return result;
    },
    async automationContext() { await initPromise; await wasm.flushPendingOps(); return automation.getContext(); },
    async createBlankDocument(skipUnsavedGuard) {
      await initPromise;
      await wasm.flushPendingOps();
      if (!await canReplaceCurrentDocument(skipUnsavedGuard)) {
        throw new Error('문서 열기가 취소되었습니다.');
      }
      await createNewDocument();
      wasm.filePath = '';
      return { pageCount: wasm.pageCount };
    },
    // ConsorsOffice extension (verify-bytes-v1): statelessly verify exported bytes in native Rust.
    async verifyBytes(data) {
      await initPromise;
      return wasm.verifyBytes(data);
    },
    // ConsorsOffice extension (shell-context-v1): one theme and a recent-documents list from the shell.
    setShellContext(raw) {
      return Promise.resolve().then(() => {
        const context = sanitizeShellContext(raw);
        if (context.theme && context.theme !== getThemeMode()) setThemeMode(context.theme);
        const panel = document.getElementById('shell-recents-panel');
        if (context.recents && panel) {
          renderShellRecents(panel, context.recents);
          if (detectPlatformKind() === 'mac') {
            applyMacShortcutPresentation(panel);
          }
        }
        const openWinPanel = document.getElementById('shell-open-windows-list');
        const openWinSep = document.getElementById('shell-open-windows-sep');
        if (context.openWindows && openWinPanel) {
          renderShellOpenWindows(openWinPanel, openWinSep, context.openWindows);
        }
        // "PDF로 내보내기" is shown only when the shell says it can do it (desktop app).
        const pdfItem = document.querySelector<HTMLElement>('[data-shell-cmd="export-pdf"]');
        if (pdfItem && context.pdfExport !== null) pdfItem.hidden = !context.pdfExport;
        if (context.toolbarLabels !== null) setToolbarLabels(context.toolbarLabels);
        applyCopilotChromeContext(context);
        let sharedChanged = false;
        if (context.sharedActive !== null && sharedBufferContext.active !== context.sharedActive) {
          sharedBufferContext.active = context.sharedActive;
          sharedChanged = true;
        }
        if (context.sharedCanUndo !== null && sharedBufferContext.canUndo !== context.sharedCanUndo) {
          sharedBufferContext.canUndo = context.sharedCanUndo;
          sharedChanged = true;
        }
        if (context.sharedCanRedo !== null && sharedBufferContext.canRedo !== context.sharedCanRedo) {
          sharedBufferContext.canRedo = context.sharedCanRedo;
          sharedChanged = true;
        }
        if (context.displayFileName !== null && sharedBufferContext.displayFileName !== context.displayFileName) {
          sharedBufferContext.displayFileName = context.displayFileName;
          if (wasm.pageCount > 0) {
            sbMessage().textContent = t('ui.sbMessage.filePages', { p1: context.displayFileName, p2: wasm.pageCount });
          }
        }
        if (sharedChanged) eventBus.emit('command-state-changed');
        return { applied: true as const };
      });
    },
    async chromeGet() { return getChromeVisibility(); },
    async chromeSet(next) { return setChromeVisibility(next as Partial<ChromeVisibility>); },
  }),
});
