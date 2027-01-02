import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, createWebUiDom, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { makeFixtureFile, pickFile } from "./test-support/fixture-files.mjs";
import { switchModule, studioItem } from "./test-support/modules.mjs";
import { openDemoDeck } from "./test-support/demo-fixtures.mjs";
import { createRunHarness, p } from "./test-support/doc-run-harness.mjs";
import { readText } from "./test-support/read-text.mjs";

const PDF_MODEL = {
  title: "계약서",
  blocks: [{ type: "paragraph", runs: [{ text: "제1조 목적" }] }],
  pdfPages: [
    { pageNumber: 1, text: "제1조 목적" },
    { pageNumber: 2, text: "제2조 효력" },
  ],
};

function memoryStorage() {
  const map = new Map();
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

async function createPdfShellHarness() {
  const { sandbox } = await createWebUiDom();
  const cat = sandbox.__CONSORSOFFICE_RIBBON_CATALOG__;
  const offline = sandbox.__CONSORSOFFICE_CREATE_OFFLINE_RPC__({
    getActiveModule: () => "PDF",
    ribbonCategoryTools: cat.RIBBON_CATEGORY_TOOLS,
    ribbonStyleLabels: cat.RIBBON_STYLE_LABELS,
    contextualToolBadges: cat.CONTEXTUAL_TOOL_BADGES,
    moduleSpecs: cat.MODULE_SPECS,
    localRibbonState: cat.createDefaultRibbonState(),
  });
  const calls = [];
  const state = () => ({ pages: 2, sources: 1, turn: 0, stamp: null, watermark: null });
  const commands = {
    ipc_dispatch: async (args) => JSON.stringify(await offline[args.command](args.payload)),
    report_menu_state: () => null,
    take_pending_open: () => null,
    report_window_state: () => null,
    open_file_in_new_window: () => { calls.push({ name: "open_file_in_new_window" }); return null; },
    pdf_edit_open: (args) => { calls.push({ name: "pdf_edit_open", args }); return state(); },
    pdf_edit_apply: (args) => { calls.push({ name: "pdf_edit_apply", args }); return state(); },
    pdf_edit_save: (args) => { calls.push({ name: "pdf_edit_save", args }); return { status: "saved", name: "계약서.pdf", bytes: 1024, pages: 2 }; },
  };
  const h = await createWorkspaceHarness({ search: "?module=PDF&win=w-pdf-wave", shellCommands: commands });
  return { ...h, calls };
}

test("1. PDF 지우개(화이트아웃)·필기(잉크) UI 도구: 도구 전환·화이트아웃 redaction 연동·자유곡선 잉크·실행 취소/다시 실행·악의적 입력 차단", async () => {
  const { document, host, sandbox, userClick, calls } = await createPdfShellHarness();

  // 빈 PDF 상태: 중앙 빈 상태 버튼(#btn-pdf-empty-open) 제거, 상단 #pdf-toolbar의 #btn-pdf-open이 상시 활성화
  assert.equal(document.getElementById("btn-pdf-empty-open"), null, "#btn-pdf-empty-open 제거됨");
  assert.equal(document.getElementById("pdf-empty-state"), null, "#pdf-empty-state 제거됨");
  const pdfOpenBtn = document.getElementById("btn-pdf-open");
  assert.ok(pdfOpenBtn, "#btn-pdf-open 도구 막대 열기 단추 존재");
  assert.equal(pdfOpenBtn.disabled, false, "빈 PDF 상태에서도 #btn-pdf-open 활성");
  assert.equal(pdfOpenBtn.getAttribute("aria-label"), "열기");
  assert.equal(document.getElementById("btn-pdf-split").disabled, true, "빈 PDF 상태에서 분할 단추 비활성");
  assert.equal(document.getElementById("btn-pdf-spreadsheet-split").disabled, true, "빈 PDF 상태에서 스프레드시트 분할 단추 비활성");
  userClick(pdfOpenBtn);
  await flushAsyncTurns(4);
  assert.equal(
    calls.some((c) => c.name === "open_file_in_new_window"),
    true,
    "PDF 열기 단추 클릭 시 데스크톱 파일 열기 흐름 호출",
  );

  await pickFile(document, makeFixtureFile("계약서.pdf", PDF_MODEL));
  await flushAsyncTurns(10);
  assert.equal(pdfOpenBtn.disabled, false, "PDF 로드 후에도 #btn-pdf-open 활성 유지");
  assert.equal(document.getElementById("btn-pdf-split").disabled, false, "PDF 로드 후 분할 단추 활성");
  assert.equal(document.getElementById("btn-pdf-spreadsheet-split").disabled, false, "PDF 로드 후 스프레드시트 분할 단추 활성");

  const eraserBtn = document.getElementById("btn-pdf-eraser");
  const inkBtn = document.getElementById("btn-pdf-ink");
  const colorSel = document.getElementById("pdf-ink-color");
  const widthSel = document.getElementById("pdf-ink-width");
  assert.ok(eraserBtn && inkBtn && colorSel && widthSel, "PDF 지우개·잉크 컨트롤이 존재한다");
  assert.equal(eraserBtn.disabled, false, "PDF 로드 후 지우개 단추 활성화");
  assert.equal(inkBtn.disabled, false, "PDF 로드 후 잉크 단추 활성화");
  assert.equal(eraserBtn.getAttribute("aria-label"), "지우개");
  assert.equal(inkBtn.getAttribute("aria-label"), "잉크");

  const studio = host.__CONSORSOFFICE_PDF_STUDIO__;
  assert.ok(studio, "PDF 스튜디오 컨트롤러 등록됨");

  // 잉크 도구 선택 및 색/굵기 변경 + 자유곡선 주석 추가
  userClick(inkBtn);
  assert.equal(inkBtn.getAttribute("aria-pressed"), "true");
  assert.equal(eraserBtn.getAttribute("aria-pressed"), "false");
  colorSel.value = "#dc2626";
  colorSel.dispatchEvent({ type: "change", bubbles: true });
  widthSel.value = "4";
  widthSel.dispatchEvent({ type: "change", bubbles: true });
  assert.equal(studio.getInkColor(), "#dc2626");
  assert.equal(studio.getInkWidth(), 4);

  const stroke = studio.addInkStroke([[10, 20], [45, 60], [80, 35]]);
  assert.equal(stroke.color, "#dc2626");
  assert.equal(stroke.width, 4);
  assert.equal(document.querySelectorAll("#pdf-ink-layer .pdf-ink-path").length, 1);

  // 지우개(화이트아웃) 도구 전환 및 원본 PDF redaction 경로 연동
  userClick(eraserBtn);
  assert.equal(eraserBtn.getAttribute("aria-pressed"), "true");
  assert.equal(inkBtn.getAttribute("aria-pressed"), "false");
  const wo = studio.applyWhiteoutRect({ page: 1, x: 24, y: 40, width: 120, height: 18 });
  assert.equal(wo.redactionSynced, true, "원본 PDF 세션에서 addRedactionRegion과 동기화");
  assert.equal(document.querySelectorAll("#pdf-ink-layer .pdf-whiteout-rect").length, 1);

  // 저장 시 redact op과 inkStrokes가 셸로 전달된다
  userClick(studioItem(document, "studio-save"));
  await flushAsyncTurns(10);
  const redactCall = calls.find((c) => c.name === "pdf_edit_apply" && c.args?.op?.kind === "redact");
  assert.ok(redactCall, "저장 시 redact 작업이 pdf_edit_apply로 전송된다");
  assert.equal(redactCall.args.op.regions.length, 1);
  assert.equal(redactCall.args.op.regions[0].width, 120);
  const saveCall = calls.find((c) => c.name === "pdf_edit_save");
  assert.ok(saveCall, "저장 시 pdf_edit_save 호출됨");
  assert.equal(Array.isArray(saveCall.args.inkStrokes), true, "pdf_edit_save에 inkStrokes 전달");
  assert.equal(saveCall.args.inkStrokes.length, 1);
  assert.equal(saveCall.args.inkStrokes[0].color, "#dc2626");
  assert.equal(saveCall.args.inkStrokes[0].width, 4);
  assert.equal(saveCall.args.inkStrokes[0].page, 1);

  // 페이지 이동 시 쪽별 주석 분리 표시 회귀 검증 (1쪽 ↔ 2쪽)
  userClick(document.getElementById("btn-pdf-next-page"));
  await flushAsyncTurns(6);
  assert.equal(document.getElementById("pdf-page-card").dataset.activePage, "2");
  assert.equal(document.querySelectorAll("#pdf-ink-layer .pdf-ink-path").length, 0, "2쪽 이동 시 1쪽 잉크 숨김");
  assert.equal(document.querySelectorAll("#pdf-ink-layer .pdf-whiteout-rect").length, 0, "2쪽 이동 시 1쪽 화이트아웃 숨김");
  studio.addInkStroke([[15, 15], [30, 30]]);
  assert.equal(document.querySelectorAll("#pdf-ink-layer .pdf-ink-path").length, 1, "2쪽에 새 잉크 스트로크 표시");
  userClick(document.getElementById("btn-pdf-prev-page"));
  await flushAsyncTurns(6);
  assert.equal(document.getElementById("pdf-page-card").dataset.activePage, "1");
  assert.equal(document.querySelectorAll("#pdf-ink-layer .pdf-ink-path").length, 1, "1쪽 복귀 시 1쪽 잉크 표시");
  assert.equal(document.querySelectorAll("#pdf-ink-layer .pdf-whiteout-rect").length, 1, "1쪽 복귀 시 1쪽 화이트아웃 표시");

  // 2쪽 잉크 실행 취소 후 1쪽 화이트아웃/잉크 실행 취소 및 다시 실행 검증
  userClick(studioItem(document, "studio-undo"));
  await flushAsyncTurns(10);
  userClick(studioItem(document, "studio-undo"));
  await flushAsyncTurns(10);
  assert.equal(studio.getWhiteouts().length, 0, "실행 취소로 화이트아웃이 제거된다");
  assert.equal(studio.getStrokes().length, 1, "이전 잉크 스트로크는 유지된다");

  userClick(studioItem(document, "studio-undo"));
  await flushAsyncTurns(10);
  assert.equal(studio.getStrokes().length, 0, "두 번째 실행 취소로 잉크 스트로크가 제거된다");

  userClick(studioItem(document, "studio-redo"));
  await flushAsyncTurns(10);
  assert.equal(studio.getStrokes().length, 1, "다시 실행으로 잉크 스트로크가 복원된다");

  // Esc 키로 활성 도구(지우개/잉크) 해제 → 선택 도구 복귀 (열린 메뉴·콤보·컨텍스트 메뉴 위에서는 해제하지 않음)
  assert.equal(studio.getTool(), "eraser");
  const openMenu = document.querySelector(".menu-item");
  openMenu.classList.add("open");
  sandbox.dispatchWindowKeydown({ key: "Escape" });
  assert.equal(studio.getTool(), "eraser", "열린 메뉴(.menu-item.open) 위 Esc는 PDF 도구를 해제하지 않음");
  openMenu.classList.remove("open");

  const pdfCombo = document.querySelector('.custom-select[data-select-id="pdf-ink-color"]');
  if (pdfCombo) {
    pdfCombo.classList.add("open");
    sandbox.dispatchWindowKeydown({ key: "Escape" });
    assert.equal(studio.getTool(), "eraser", "열린 콤보(.custom-select.open) 위 Esc는 PDF 도구를 해제하지 않음");
    pdfCombo.classList.remove("open");
  }

  const ctxMenu = document.querySelector(".context-menu");
  if (ctxMenu) {
    const prevCtxHidden = ctxMenu.hidden;
    ctxMenu.hidden = false;
    sandbox.dispatchWindowKeydown({ key: "Escape" });
    assert.equal(studio.getTool(), "eraser", "열린 컨텍스트 메뉴 위 Esc는 PDF 도구를 해제하지 않음");
    ctxMenu.hidden = prevCtxHidden;
  }

  sandbox.dispatchWindowKeydown({ key: "Escape" });
  assert.equal(studio.getTool(), "", "열린 오버레이가 없을 때 Esc로 지우개 도구 해제");
  assert.equal(document.getElementById("status-command-feedback").textContent, "선택 도구");

  // 잉크 도구 활성 시 Delete/Backspace로 현재 쪽 마지막 잉크 획 제거(텍스트 입력 포커스 제외) + clearPageInk API
  userClick(inkBtn);
  assert.equal(studio.getTool(), "ink");
  studio.addInkStroke([[20, 20], [50, 50]]);
  assert.equal(studio.getStrokes().length, 2);
  const wmInput = document.getElementById("pdf-watermark-input");
  wmInput.focus();
  sandbox.dispatchWindowKeydown({ key: "Backspace", target: wmInput });
  assert.equal(studio.getStrokes().length, 2, "텍스트 입력 포커스 중 Backspace는 잉크 획을 제거하지 않음");
  document.getElementById("pdf-page-card").focus?.();
  sandbox.dispatchWindowKeydown({ key: "Backspace", target: document.getElementById("pdf-page-card") });
  assert.equal(studio.getStrokes().length, 1, "잉크 도구 활성 시 Backspace로 현재 쪽 마지막 획 제거");
  assert.equal(document.getElementById("status-command-feedback").textContent, "마지막 잉크 획 제거");
  // 마지막 획 제거는 실행 취소 스냅숏으로 복원 가능
  userClick(studioItem(document, "studio-undo"));
  await flushAsyncTurns(10);
  assert.equal(studio.getStrokes().length, 2, "실행 취소로 삭제한 마지막 획 복원");
  // 2쪽 잉크 추가 후 1쪽만 clearPageInk로 지우기
  studio.addInkStroke([[12, 12], [22, 22]], { page: 2 });
  const cleared = studio.clearPageInk(1);
  assert.equal(cleared, 2, "1쪽 잉크 2건 제거");
  assert.equal(studio.getStrokes().length, 1, "2쪽 잉크는 유지");
  assert.equal(studio.getStrokes()[0].page, 2);
  assert.match(document.getElementById("status-command-feedback").textContent, /현재 쪽 잉크 지움/);
  sandbox.dispatchWindowKeydown({ key: "Escape" });
  assert.equal(studio.getTool(), "", "Esc로 잉크 도구 해제");

  // pdfEdit.setInkStrokes Fail-Closed 검증
  const pdfEditApi = host.__CONSORSOFFICE_CREATE_PDF_EDIT__({
    document,
    desktopBridge: null,
    getPdfRotationDeg: () => 0,
  });
  const validated = pdfEditApi.setInkStrokes([
    { page: 1, color: "#2563EB", width: 3, points: [[10, 10], [20, 30]] },
    { page: 0, color: "#111827", width: 2, points: [[10, 10]] },
    { page: 1, color: "red", width: 2, points: [[10, 10]] },
    { page: 1, color: "#111827", width: 0, points: [[10, 10]] },
    { page: 1, color: "#111827", width: 2, points: [[NaN, 10]] },
    { page: 1, color: "#111827", width: 2, points: [] },
  ]);
  assert.equal(validated.length, 1, "비정상 잉크 획은 Fail-Closed로 제거되고 정상 획만 수용");
  assert.equal(validated[0].color, "#2563eb");

  // 악의적 입력 Fail-Closed 거부
  assert.throws(() => studio.addInkStroke([]), /유효하지 않은 잉크 경로/);
  assert.throws(() => studio.addInkStroke([[NaN, 10]]), /유효하지 않은 잉크 경로/);
  assert.throws(() => studio.applyWhiteoutRect({ page: 1, x: 10, y: 10, width: -5, height: 10 }), /유효하지 않은 지우개 영역/);
  assert.throws(() => studio.applyWhiteoutRect({ page: 0, x: 10, y: 10, width: 10, height: 10 }), /유효하지 않은 지우개 영역/);
});

test("2. F1 오프라인 내장 도움말: F1/메뉴 열기·6모듈 실시간 필터링·Esc 닫기·포커스 복원·설명 문장 없음", async () => {
  const { document, sandbox, userClick } = await createWorkspaceHarness({ search: "?module=DOC&win=w-help" });
  await flushAsyncTurns(8);

  const editor = document.getElementById("doc-editor");
  editor.focus();
  assert.equal(document.activeElement?.id, "doc-editor");

  // F1 단축키로 열기
  const ev = sandbox.dispatchWindowKeydown({ key: "F1" });
  await flushAsyncTurns(6);
  assert.equal(ev.defaultPrevented, true, "F1 기본 동작 방지");
  const dlg = document.getElementById("help-dialog");
  assert.ok(dlg && dlg.open, "F1으로 #help-dialog가 열린다");

  // 8개 모듈(DOC·SHEET·SLIDE·HWP·PDF·PAGES·BASE·BOARD) 모두 색인 포함 및 엔진 일치 미리보기 포함
  const allMods = new Set([...document.querySelectorAll("#help-index-body tr")].map((tr) => tr.dataset.helpModule));
  for (const mod of ["DOC", "SHEET", "SLIDE", "HWP", "PDF", "PAGES", "BASE", "BOARD"]) {
    assert.ok(allMods.has(mod), `도움말 색인에 ${mod} 모듈 포함`);
  }
  const modOptionValues = [...document.querySelectorAll("#help-module-select option")].map((o) => [o.value, o.textContent]);
  assert.ok(modOptionValues.some(([v, t]) => v === "BASE" && t === "데이터베이스"), "#help-module-select에 BASE 옵션 포함");
  assert.ok(modOptionValues.some(([v, t]) => v === "BOARD" && t === "보드"), "#help-module-select에 BOARD 옵션 포함");
  assert.ok(modOptionValues.some(([v, t]) => v === "HWP" && t === "HWP"), "HWP는 PD-545 준수로 HWP 유지");

  // 공식 인쇄 미리 보기 항목이 DOC·SHEET·SLIDE·PDF·PAGES에 포함되고 개발자 '엔진 일치 미리보기'는 제거됨
  const helpApi = document.defaultView.__CONSORSOFFICE_HELP_DIALOG__;
  assert.deepEqual(helpApi.filterEntries("엔진 일치 미리보기", "ALL"), [], "개발자 엔진 일치 미리보기 항목 제거됨");
  const previewEntries = helpApi.filterEntries("인쇄 미리 보기", "ALL");
  assert.deepEqual(previewEntries.map((e) => e.mod), ["DOC", "SHEET", "SLIDE", "PDF", "PAGES"]);

  // 원문(Ctrl+P)과 macOS 표기(⌘P, Cmd+P) 모두 검색 매칭
  assert.ok(helpApi.filterEntries("Ctrl+P", "DOC").some((e) => e.command === "인쇄"));
  assert.ok(helpApi.filterEntries("⌘P", "DOC").some((e) => e.command === "인쇄"));
  assert.ok(helpApi.filterEntries("Cmd+P", "DOC").some((e) => e.command === "인쇄"));
  assert.equal(helpApi.formatShortcut("Ctrl+P", false), "Ctrl+P");
  assert.equal(helpApi.formatShortcut("Ctrl+P", true), "⌘P");
  assert.equal(helpApi.formatShortcut("Ctrl+Shift+C", true), "⇧⌘C");
  assert.equal(helpApi.formatShortcut("Alt+F10", true), "⌥F10");

  // 행 클릭 및 Enter 즉시 실행 검증 (닫힌 뒤 대상 명령 실행)
  const searchInput = document.getElementById("help-search-input");
  searchInput.value = "굵게";
  searchInput.dispatchEvent({ type: "input", bubbles: true });
  const boldRow = document.querySelector('#help-index-body tr[data-help-module="DOC"]');
  assert.ok(boldRow, "굵게 행 존재");
  assert.equal(boldRow.getAttribute("tabindex"), "0", "도움말 행 키보드 포커스 가능");
  let boldClicked = 0;
  const boldBtn = document.getElementById("btn-stylebar-bold");
  boldBtn.addEventListener("click", () => { boldClicked += 1; });
  boldRow.dispatchEvent({ type: "keydown", key: "Enter", preventDefault() {}, stopPropagation() {} });
  await flushAsyncTurns(4);
  assert.equal(dlg.open, false, "Enter 실행 후 도움말 대화상자 닫힘");
  assert.equal(boldClicked, 1, "Enter로 굵게 명령 즉시 실행");

  // 다시 열어 클릭 실행 테스트 (비활성 모듈 항목은 안전하게 닫기만)
  helpApi.open({ module: "BOARD", query: "도형" });
  const boardRow = document.querySelector('#help-index-body tr[data-help-module="BOARD"]');
  assert.ok(boardRow);
  userClick(boardRow);
  await flushAsyncTurns(4);
  assert.equal(dlg.open, false, "비활성 모듈 행 클릭 시 안전하게 닫기만 처리");

  // 다시 열어 기존 필터·모듈 선택·Esc 포커스 복원 검증
  editor.focus();
  helpApi.open({ module: "ALL", query: "" });

  // 실시간 검색 필터링
  searchInput.value = "도형으로 마스크";
  searchInput.dispatchEvent({ type: "input", bubbles: true });
  const filteredRows = [...document.querySelectorAll("#help-index-body tr")];
  assert.equal(filteredRows.length, 1);
  assert.equal(filteredRows[0].dataset.helpModule, "PAGES");
  assert.match(document.getElementById("help-dialog-status").textContent, /^1건$/);

  // 모듈 선택 필터
  searchInput.value = "";
  searchInput.dispatchEvent({ type: "input", bubbles: true });
  const modSelect = document.getElementById("help-module-select");
  modSelect.value = "HWP";
  modSelect.dispatchEvent({ type: "change", bubbles: true });
  const hwpRows = [...document.querySelectorAll("#help-index-body tr")];
  assert.ok(hwpRows.length >= 5);
  assert.ok(hwpRows.every((tr) => tr.dataset.helpModule === "HWP"));

  // 설명 문장 및 <p> 금지
  assert.equal(dlg.querySelectorAll("p").length, 0, "도움말 대화상자에 설명 문단(<p>) 없음");
  assert.doesNotMatch(dlg.textContent, /(?:하세요|하십시오|해 주세요|클릭해)/);

  // Esc 닫기 후 포커스 복원
  dlg.dispatchEvent({ type: "keydown", key: "Escape", preventDefault() {}, stopPropagation() {} });
  await flushAsyncTurns(4);
  assert.equal(dlg.open, false);
  assert.equal(document.activeElement?.id, "doc-editor", "Esc 닫기 후 이전 포커스 복원");

  // 도움말 메뉴 항목 클릭으로도 열리고 닫기 단추로 닫힘
  const menuItem = document.querySelector('[data-help-open="true"]');
  userClick(menuItem);
  await flushAsyncTurns(4);
  assert.equal(dlg.open, true);
  userClick(document.getElementById("btn-help-close"));
  await flushAsyncTurns(4);
  assert.equal(dlg.open, false);
  assert.equal(document.activeElement === menuItem || document.activeElement === editor, true, "닫기 단추 후 이전 포커스 복원");
});

test("3. 코파일럿 대용량 AI-Aware 개요 눈금자(PD-1129): 3레인 마커·클릭 점프·키보드 탐색·ARIA 검증", async () => {
  const { document, host, userClick } = await createWorkspaceHarness({ search: "?module=DOC&win=w-ruler" });
  await flushAsyncTurns(8);

  const ruler = host.__CONSORSOFFICE_COPILOT_OVERVIEW_RULER__;
  assert.ok(ruler, "개요 눈금자 API 등록됨");

  const docNav = document.getElementById("doc-overview-ruler");
  const sheetNav = document.getElementById("sheet-overview-ruler");
  assert.ok(docNav && sheetNav, "DOC·SHEET 개요 눈금자 DOM 마운트됨");
  assert.equal(docNav.getAttribute("role"), "navigation");
  assert.equal(docNav.getAttribute("aria-label"), "개요 눈금자");
  assert.equal(docNav.hidden, true, "마커가 없으면 숨김");

  const lanes = [...docNav.querySelectorAll(".eo-copilot-ruler-lane")].map((el) => [el.dataset.rulerLane, el.getAttribute("aria-label")]);
  assert.deepEqual(lanes, [
    ["unreviewed", "미검토"],
    ["accepted", "수락"],
    ["mismatch", "숫자 불일치"],
  ]);

  // DOC 3레인 마커 등록 + 클릭 점프 + 키보드 ArrowDown/End/Home 이동
  ruler.setMarkers("DOC", [
    { id: "m1", lane: "unreviewed", ratio: 0.1, paragraphIndex: 0, label: "요약 문단" },
    { id: "m2", lane: "accepted", ratio: 0.5, paragraphIndex: 0, label: "적용 문단" },
    { id: "m3", lane: "mismatch", ratio: 0.85, paragraphIndex: 0, label: "합계 불일치" },
    { id: "bad", lane: "unknown", ratio: 0.5, label: "무시됨" },
  ]);
  assert.equal(docNav.hidden, false);
  const buttons = [...docNav.querySelectorAll(".eo-copilot-ruler-marker")];
  assert.equal(buttons.length, 3, "미허용 레인은 Fail-Closed로 무시됨");

  buttons[0].focus();
  docNav.dispatchEvent({ type: "keydown", key: "ArrowDown", preventDefault() {} });
  assert.equal(document.activeElement?.dataset?.markerId, buttons[1].dataset.markerId, "ArrowDown으로 다음 마커로 이동");
  docNav.dispatchEvent({ type: "keydown", key: "End", preventDefault() {} });
  assert.equal(document.activeElement?.dataset?.markerId, buttons[2].dataset.markerId, "End로 마지막 마커로 이동");
  docNav.dispatchEvent({ type: "keydown", key: "Home", preventDefault() {} });
  assert.equal(document.activeElement?.dataset?.markerId, buttons[0].dataset.markerId, "Home으로 첫 마커로 이동");

  userClick(buttons[2]);
  assert.equal(ruler.getLastJumped()?.id, "m3");
  assert.equal(ruler.getLastJumped()?.lane, "mismatch");

  // syncFromCopilot 부분 소스 업데이트 시 3레인 상호 덮어쓰기 방지 회귀 검증
  ruler.clear("DOC");
  ruler.syncFromCopilot({
    module: "DOC",
    revisions: [
      { actor: "ai", status: "pending", paragraphIndex: 0, summary: "미검토 초안" },
      { actor: "ai", status: "accepted", paragraphIndex: 0, summary: "수락 완료" },
    ],
  });
  ruler.syncFromCopilot({
    module: "DOC",
    mismatches: [{ paragraphIndex: 0, metric: "합계 불일치" }],
  });
  const mergedLanes = new Set(ruler.getMarkers("DOC").map((m) => m.lane));
  assert.deepEqual([...mergedLanes].sort((a, b) => a.localeCompare(b)), ["accepted", "mismatch", "unreviewed"], "mismatches 갱신 후에도 unreviewed/accepted가 보존된다");
  ruler.syncFromCopilot({
    module: "DOC",
    revisions: [{ actor: "ai", status: "accepted", paragraphIndex: 0, summary: "수락 갱신" }],
  });
  assert.ok(ruler.getMarkers("DOC").some((m) => m.lane === "mismatch"), "revisions 갱신 후에도 mismatch 레인이 보존된다");

  // SHEET 마커 점프
  switchModule(document, "SHEET");
  await flushAsyncTurns(6);
  ruler.setMarkers("SHEET", [
    { id: "s1", lane: "mismatch", ratio: 0.25, cellRef: "C4", label: "매출 합계" },
  ]);
  assert.equal(sheetNav.hidden, false);
  userClick(sheetNav.querySelector(".eo-copilot-ruler-marker"));
  assert.equal(ruler.getLastJumped()?.module, "SHEET");
  assert.equal(ruler.getLastJumped()?.cellRef, "C4");
});

test("4. 슬라이드 발표자/모니터·해상도 선택 UI: 쇼 설정 대화상자·리본·발표자 보기 상태 동기화", async () => {
  const { document, host, sandbox, userClick } = await createWorkspaceHarness({ search: "?module=SLIDE&win=w-slide-mon" });
  await openDemoDeck(document);
  switchModule(document, "SLIDE");
  await flushAsyncTurns(8);

  // 슬라이드 쇼 리본 탭의 모니터/해상도 컨트롤 검증
  userClick(document.querySelector('.eo-ribbon-tab[data-ribbon-tab="slideshow"]'));
  await flushAsyncTurns(6);
  const ribMon = document.getElementById("slide-ribbon-monitor");
  const ribRes = document.getElementById("slide-ribbon-resolution");
  assert.deepEqual([...ribMon.querySelectorAll("option")].map((o) => o.textContent), ["자동", "주 모니터", "보조 모니터"]);
  assert.deepEqual([...ribRes.querySelectorAll("option")].map((o) => o.textContent), ["현재 해상도 사용", "1920×1080", "1280×720", "1024×768"]);

  // 리본에서 변경하면 설정 상태에 반영
  ribMon.value = "secondary";
  ribMon.dispatchEvent({ type: "change", bubbles: true });
  ribRes.value = "1920x1080";
  ribRes.dispatchEvent({ type: "change", bubbles: true });
  await flushAsyncTurns(4);
  const settings = host.__CONSORSOFFICE_SLIDE_SHOW_SETTINGS__.get();
  assert.equal(settings.monitor, "secondary");
  assert.equal(settings.resolution, "1920x1080");

  // 슬라이드 쇼 설정 대화상자 열기 시 리본 값과 동기화되고, 변경 후 적용하면 리본·오버레이에 반영
  host.__CONSORSOFFICE_SLIDE_RUN_ACT__("show-setup");
  await flushAsyncTurns(6);
  const dlg = document.getElementById("slide-show-dialog");
  assert.equal(dlg.open, true);
  assert.equal(document.getElementById("slide-show-monitor").value, "secondary");
  assert.equal(document.getElementById("slide-show-resolution").value, "1920x1080");

  document.getElementById("slide-show-monitor").value = "primary";
  document.getElementById("slide-show-resolution").value = "1280x720";
  document.getElementById("slide-show-use-presenter").checked = true;
  userClick(document.getElementById("btn-slide-show-ok"));
  await flushAsyncTurns(6);

  assert.equal(dlg.open, false);
  assert.equal(ribMon.value, "primary");
  assert.equal(ribRes.value, "1280x720");

  // 쇼 시작 시 오버레이 데이터셋과 발표자 보기 상태가 동기화됨
  userClick(document.getElementById("btn-slide-show"));
  await flushAsyncTurns(4);
  const overlay = document.getElementById("slide-show-overlay");
  assert.equal(overlay.hidden, false);
  assert.equal(overlay.dataset.showMonitor, "primary");
  assert.equal(overlay.dataset.showResolution, "1280x720");
  assert.equal(document.getElementById("slide-show-presenter").hidden, false, "발표자 보기 사용 체크 시 발표자 패널 표시");
  sandbox.dispatchWindowKeydown({ key: "Escape" });
  await flushAsyncTurns(4);
  assert.equal(overlay.hidden, true);
  assert.equal(overlay.dataset.showMonitor, undefined);
});

test("5A. Pages 도형 마스크 확장: 자유 곡선·사용자 지정 다각형 편집, Fail-Closed 검증, 저장 손실 상태 보존", async () => {
  const h = await createRunHarness([p("Pages 본문")]);
  h.editor.dataset.eoDocFlavor = "pages";
  h.document.defaultView.__CONSORSOFFICE_ACTIVATE_MODULE__("DOC");
  await flushAsyncTurns(8);

  const img = h.document.createElement("img");
  img.className = "doc-inline-image";
  img.setAttribute("alt", "샘플 그림");
  img.src = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0lQAAAAASUVORK5CYII=";
  h.editor.appendChild(img);
  h.host.__CONSORSOFFICE_DOC_OBJECT_LAYER__.setPrimarySelection(img);

  h.userClick(studioItem(h.document, "image-mask-shape"));
  await flushAsyncTurns(6);
  const dlg = h.document.getElementById("doc-mask-shape-dialog");
  assert.equal(dlg.open, true);

  const sel = h.document.getElementById("doc-mask-shape-select");
  const maskTriggerValue = h.document.querySelector('.custom-select[data-select-id="doc-mask-shape-select"] .custom-select-value');
  if (maskTriggerValue) {
    assert.ok(maskTriggerValue.textContent.trim().length > 0, "#doc-mask-shape-select 커스텀 셀렉트 초기 트리거 라벨 비어 있지 않음");
  }
  const optionValues = [...sel.querySelectorAll("option")].map((o) => o.value);
  assert.ok(optionValues.includes("freeform"), "자유 곡선 옵션 존재");
  assert.ok(optionValues.includes("customPolygon"), "사용자 지정 다각형 옵션 존재");

  // 사용자 지정 다각형 선택 시 커스텀 편집 패널 표시
  sel.value = "customPolygon";
  sel.dispatchEvent({ type: "change", bubbles: true });
  const customRow = h.document.getElementById("doc-mask-custom-row");
  assert.equal(customRow.hidden, false);

  // 악의적 CSS 인젝션 입력 Fail-Closed 거부
  const ptsInput = h.document.getElementById("doc-mask-points-input");
  ptsInput.value = "0,0; background:url(javascript:alert(1))";
  h.userClick(h.document.getElementById("btn-doc-mask-shape-ok"));
  await flushAsyncTurns(4);
  assert.equal(dlg.open, true, "잘못된 꼭짓점 입력 시 대화상자 유지");
  assert.match(h.document.getElementById("doc-mask-shape-status").textContent, /꼭짓점/);

  // 유효한 사용자 지정 다각형 적용
  ptsInput.value = "50,0 100,50 75,100 25,100 0,50";
  ptsInput.dispatchEvent({ type: "input", bubbles: true });
  h.userClick(h.document.getElementById("btn-doc-mask-shape-ok"));
  await flushAsyncTurns(6);
  assert.equal(dlg.open, false);
  assert.equal(img.dataset.eoImageMask, "customPolygon");
  assert.equal(img.dataset.eoImageMaskPoints, "50,0 100,50 75,100 25,100 0,50");
  assert.equal(img.style.clipPath, "polygon(50% 0%, 100% 50%, 75% 100%, 25% 100%, 0% 50%)");

  // 자유 곡선 마스크 적용
  h.userClick(studioItem(h.document, "image-mask-shape"));
  await flushAsyncTurns(4);
  sel.value = "freeform";
  sel.dispatchEvent({ type: "change", bubbles: true });
  h.userClick(h.document.getElementById("btn-doc-mask-shape-ok"));
  await flushAsyncTurns(6);
  assert.equal(img.dataset.eoImageMask, "freeform");
  assert.match(img.style.clipPath, /^polygon\(/);
});

test("5B. Pages 도구 막대 사용자화 UI: 표시/순서 토글·localStorage 영속화·기본값 복원", async () => {
  const storage = memoryStorage();
  const h = await createWorkspaceHarness({ search: "?module=DOC&win=w-pages-tb", localStorage: storage });
  const editor = h.document.getElementById("doc-editor");
  editor.dataset.eoDocFlavor = "pages";
  h.document.defaultView.__CONSORSOFFICE_ACTIVATE_MODULE__("DOC");
  await flushAsyncTurns(10);

  const menuItem = h.document.querySelector('[data-pages-toolbar-customize="true"]');
  assert.ok(menuItem, "보기 ▸ 도구 막대 사용자화… 메뉴 항목 존재");
  editor.focus();
  assert.equal(h.document.activeElement?.id, "doc-editor");
  h.host.__CONSORSOFFICE_PAGES_UI__.openToolbarCustomizeDialog();
  await flushAsyncTurns(6);

  const dlg = h.document.getElementById("pages-toolbar-custom-dialog");
  assert.ok(dlg && dlg.open, "도구 막대 사용자화 대화상자 열림");

  // '확대/축소' 숨기고 '삽입'을 위로 이동하며 키보드 포커스 유지 검증
  const zoomCb = dlg.querySelector('input[data-pages-tb-visible="zoom"]');
  assert.ok(zoomCb && zoomCb.checked);
  zoomCb.checked = false;
  zoomCb.dispatchEvent({ type: "change", bubbles: true });

  const insertRow = dlg.querySelector('.pages-tb-custom-row[data-pages-tb-key="insert"]');
  const insertUp = insertRow.querySelector('button[data-pages-tb-move="up"]');
  insertUp.focus();
  h.userClick(insertUp);
  await flushAsyncTurns(4);
  assert.equal(h.document.activeElement?.dataset?.pagesTbMove, "up", "위로 이동 후 이동된 항목의 활성 위로 단추에 포커스 유지");
  assert.equal(h.document.activeElement?.closest?.(".pages-tb-custom-row")?.dataset?.pagesTbKey, "insert");

  // 최상단(인덱스 0)까지 이동해 위로 단추가 비활성화되면 아래로 단추로 포커스 전환
  h.userClick(h.document.activeElement);
  await flushAsyncTurns(4);
  assert.equal(h.document.activeElement?.dataset?.pagesTbMove, "down", "최상단 도달 시 아래로 단추로 포커스 유지");
  assert.equal(h.document.activeElement?.closest?.(".pages-tb-custom-row")?.dataset?.pagesTbKey, "insert");
  // 원래 테스트 순서(인덱스 1)로 한 칸 아래로 복귀
  h.userClick(h.document.activeElement);
  await flushAsyncTurns(4);

  h.userClick(h.document.getElementById("btn-pages-toolbar-ok"));
  await flushAsyncTurns(6);
  assert.equal(dlg.open, false);
  assert.equal(h.document.activeElement?.id, "doc-editor", "확인 닫기 후 호출 지점으로 포커스 복원");

  // 도구 막대 DOM과 localStorage에 반영됨
  assert.equal(h.document.querySelector('#icon-toolbar [data-pages-tool="zoom"]').hidden, true, "확대/축소 단추 숨김 적용");
  const saved = JSON.parse(storage.getItem("consorsoffice.pages.toolbar-custom.v1"));
  assert.deepEqual(saved.hidden, ["zoom"]);
  assert.equal(saved.order[1], "insert", "삽입 단추가 위로 이동됨");

  // Esc 닫기 시에도 포커스 복원 + 기본값 복원
  editor.focus();
  h.host.__CONSORSOFFICE_PAGES_UI__.openToolbarCustomizeDialog();
  await flushAsyncTurns(4);
  dlg.dispatchEvent({ type: "keydown", key: "Escape", preventDefault() {}, stopPropagation() {} });
  await flushAsyncTurns(4);
  assert.equal(dlg.open, false);
  assert.equal(h.document.activeElement?.id, "doc-editor", "Esc 닫기 후 포커스 복원");

  h.userClick(menuItem);
  await flushAsyncTurns(4);
  h.userClick(h.document.getElementById("btn-pages-toolbar-reset"));
  h.userClick(h.document.getElementById("btn-pages-toolbar-ok"));
  await flushAsyncTurns(6);
  assert.equal(h.document.querySelector('#icon-toolbar [data-pages-tool="zoom"]').hidden, false, "기본값 복원으로 다시 표시됨");
});

test("6. UX 마감 개선: 빈 .dialog-list 규칙 없음 누수 차단 · macOS 도움말 ⌘ 표기 · Pages 상태 배지 · 마스크 콤보 동기화", async () => {
  // 6A. shell.css 빈 .dialog-list 전역 "규칙 없음" 누수 제거 및 조건부 서식 한정 검증
  const shellCss = readText(fileURLToPath(new URL("../crates/consorsoffice-app/ui/shell.css", import.meta.url)));
  assert.doesNotMatch(shellCss, /\.tool-dialog \.dialog-list:empty::before\s*\{[^}]*content:\s*"규칙 없음"/, "전역 .dialog-list에 규칙 없음 누수 없음");
  assert.match(shellCss, /\.tool-dialog \.dialog-list\[data-empty-label\]:empty::before\s*\{\s*content:\s*attr\(data-empty-label\);/, "[data-empty-label] 지정 시에만 빈 라벨 표시");
  assert.match(shellCss, /#sheet-cf-dialog #sheet-cf-list:empty::before\s*\{\s*content:\s*"규칙 없음";/, "규칙 없음은 조건부 서식 목록에만 한정");

  // 6B. macOS 플랫폼에서 도움말 단축키 ⌘/⌥/⇧ 자동 표기
  const macH = await createWorkspaceHarness({ search: "?module=DOC&win=w-help-mac", platform: "MacIntel" });
  await flushAsyncTurns(8);
  macH.host.__CONSORSOFFICE_HELP_DIALOG__.open({ module: "DOC", query: "인쇄" });
  const macPrintRow = macH.document.querySelector('#help-index-body tr[data-help-module="DOC"]');
  assert.ok(macPrintRow);
  assert.equal(macPrintRow.children[2].textContent, "⌘P", "macOS에서 Ctrl+P가 ⌘P로 표시됨");
  macH.host.__CONSORSOFFICE_HELP_DIALOG__.close();

  // 모든 HELP_ENTRIES의 selector가 해당 모듈 활성화 시 DOM에 실존함을 회귀 검증
  for (const mod of ["DOC", "SHEET", "SLIDE", "HWP", "PDF", "PAGES", "BASE", "BOARD"]) {
    if (mod === "PAGES") {
      macH.document.getElementById("doc-editor").dataset.eoDocFlavor = "pages";
      switchModule(macH.document, "DOC");
    } else {
      delete macH.document.getElementById("doc-editor").dataset.eoDocFlavor;
      switchModule(macH.document, mod);
    }
    await flushAsyncTurns(4);
    for (const entry of macH.host.__CONSORSOFFICE_HELP_DIALOG__.entries) {
      if (entry.mod !== mod || !entry.selector) continue;
      const target = macH.document.querySelector(entry.selector);
      assert.ok(target, `도움말 [${mod}] "${entry.command}" 선택자(${entry.selector})가 DOM에 존재해야 함`);
    }
  }
  delete macH.document.getElementById("doc-editor").dataset.eoDocFlavor;
  switchModule(macH.document, "DOC");
  await flushAsyncTurns(4);

  // 6C. Pages 모드 상태 배지(#doc-pages-mode-badge) 토글 검증
  const badge = macH.document.getElementById("doc-pages-mode-badge");
  assert.ok(badge, "#doc-pages-mode-badge 존재");
  assert.equal(badge.textContent.trim(), "Pages");
  assert.equal(badge.hidden, true, "일반 DOC 모드에서 Pages 배지 숨김");

  const editor = macH.document.getElementById("doc-editor");
  editor.dataset.eoDocFlavor = "pages";
  macH.document.defaultView.__CONSORSOFFICE_ACTIVATE_MODULE__("DOC");
  await flushAsyncTurns(6);
  assert.equal(badge.hidden, false, "Pages 모드에서 Pages 배지 표시");

  switchModule(macH.document, "SHEET");
  await flushAsyncTurns(4);
  assert.equal(badge.hidden, true, "다른 모듈(SHEET) 전환 시 Pages 배지 숨김");

  switchModule(macH.document, "DOC");
  await flushAsyncTurns(4);
  assert.equal(badge.hidden, false, "Pages 탭 복귀 시 Pages 배지 다시 표시");
  delete editor.dataset.eoDocFlavor;
  macH.document.defaultView.__CONSORSOFFICE_ACTIVATE_MODULE__("DOC");
  await flushAsyncTurns(4);
  assert.equal(badge.hidden, true, "일반 DOC 복귀 시 Pages 배지 숨김");

  // 6D. #doc-mask-shape-dialog 열기 시 커스텀 셀렉트 초기 라벨 동기화 검증
  const img = macH.document.createElement("img");
  img.className = "doc-inline-image";
  img.setAttribute("alt", "그림");
  img.src = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0lQAAAAASUVORK5CYII=";
  editor.appendChild(img);
  macH.host.__CONSORSOFFICE_DOC_OBJECT_LAYER__.setPrimarySelection(img);
  let syncCalls = 0;
  const origSync = macH.host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect;
  if (macH.host.__CONSORSOFFICE_CUSTOM_SELECT__) {
    macH.host.__CONSORSOFFICE_CUSTOM_SELECT__.syncCustomSelect = (sel, opts) => {
      if (sel?.id === "doc-mask-shape-select") syncCalls += 1;
      return origSync?.(sel, opts);
    };
  }
  macH.userClick(studioItem(macH.document, "image-mask-shape"));
  await flushAsyncTurns(6);
  const maskSelect = macH.document.getElementById("doc-mask-shape-select");
  assert.equal(maskSelect.value, "ellipse");
  assert.ok(syncCalls >= 1, "#doc-mask-shape-dialog 열기 시 syncCustomSelect가 호출된다");
  const triggerVal = macH.document.querySelector('.custom-select[data-select-id="doc-mask-shape-select"] .custom-select-value');
  if (triggerVal) {
    assert.equal(triggerVal.textContent.trim(), "타원", "커스텀 셀렉트 트리거가 빈 칸 없이 '타원' 표시");
  }
  macH.document.getElementById("doc-mask-shape-dialog")?.close?.();
});
