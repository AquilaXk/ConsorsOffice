import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";
import { createRunHarness, p, rangeOf, textNodeOf } from "./test-support/doc-run-harness.mjs";
import { readText } from "./test-support/read-text.mjs";

// PD-1128: DOC 창 나누기 동일 문서 상하 분할 (독립 스크롤·구분선 드래그·더블클릭/토글/단축키 해제·
// 양방향 편집/선택/커서/서식/실행 취소/클립보드/편집 제한 일관성·기존 view-split 비교 분할 유지).

const UI_DIR = new URL("../crates/consorsoffice-app/ui/", import.meta.url);
const readUi = (name) => readText(fileURLToPath(new URL(name, UI_DIR)));
const byId = (h, id) => h.document.getElementById(id);

async function runMenu(h, cmd) {
  h.userClick(studioItem(h.document, cmd));
  await flushAsyncTurns(8);
}

async function openViewRibbon(h) {
  const viewTab = h.document.querySelector('.eo-ribbon-tab[data-ribbon-tab="view"]');
  assert.ok(viewTab, "DOC 보기 리본 탭이 존재한다");
  h.userClick(viewTab);
  await flushAsyncTurns(6);
}

test("PD-1128 DOC View Window 나누기 toggles vertical same-document split while keeping view-split compare intact", async () => {
  const h = await createRunHarness([p("첫째 문단 본문"), p("둘째 문단 검토"), p("셋째 문단 결론")]);
  const split = h.host.__CONSORSOFFICE_DOC_SPLIT__;
  assert.ok(split, "DOC 상하 분할 컨트롤러가 초기화된다");
  assert.equal(split.isActive(), false);

  await openViewRibbon(h);
  const winGroup = h.document.querySelector('#eo-ribbon-tab-body .eo-ribbon-tab-group[aria-label="창"]');
  const splitBtn = winGroup.querySelector('.eo-ribbon-btn[data-eo-ribbon-target*="view-doc-split"]');
  assert.ok(splitBtn, "보기 ▸ 창 ▸ 나누기 버튼이 view-doc-split에 연결된다");
  assert.equal(splitBtn.getAttribute("aria-label"), "나누기");
  assert.equal(splitBtn.getAttribute("aria-pressed"), "false");

  // Click ribbon button to activate vertical split.
  h.userClick(splitBtn);
  await flushAsyncTurns(8);

  const grid = h.document.querySelector(".doc-studio-grid");
  const divider = byId(h, "doc-split-divider");
  const bottomPane = byId(h, "doc-split-pane-bottom");
  const bottomEditor = byId(h, "doc-editor-split");
  assert.equal(split.isActive(), true);
  assert.equal(grid.dataset.docSplit, "true");
  assert.equal(divider.hidden, false);
  assert.equal(bottomPane.hidden, false);
  assert.equal(divider.getAttribute("role"), "separator");
  assert.equal(divider.getAttribute("aria-orientation"), "horizontal");
  assert.equal(divider.getAttribute("aria-valuenow"), "50");
  assert.equal(splitBtn.getAttribute("aria-pressed"), "true");
  assert.equal(splitBtn.getAttribute("aria-label"), "나누기 제거");
  assert.equal(studioItem(h.document, "view-doc-split").getAttribute("aria-checked"), "true");
  assert.equal(byId(h, "status-command-feedback").textContent, "창 나누기 켜짐");

  // Both panes display the exact same document content.
  assert.equal(bottomEditor.querySelectorAll("p").length, 3);
  assert.equal(bottomEditor.querySelectorAll("p")[0].textContent, "첫째 문단 본문");
  assert.equal(bottomEditor.querySelectorAll("p")[2].textContent, "셋째 문단 결론");

  // Switching ribbon tabs and returning to View keeps active 나누기 제거 state.
  h.userClick(h.document.querySelector('.eo-ribbon-tab[data-ribbon-tab="review"]'));
  await flushAsyncTurns(4);
  await openViewRibbon(h);
  const splitBtnAgain = h.document.querySelector('#eo-ribbon-tab-body .eo-ribbon-btn[data-eo-ribbon-target*="view-doc-split"]');
  assert.equal(splitBtnAgain.getAttribute("aria-pressed"), "true");
  assert.equal(splitBtnAgain.getAttribute("aria-label"), "나누기 제거");

  // Existing view-split 2-column comparison split still works independently.
  const stage = h.document.querySelector(".canvas-stage");
  assert.notEqual(stage.dataset.splitView, "true");
  await runMenu(h, "view-split");
  assert.equal(stage.dataset.splitView, "true");
  assert.ok(stage.querySelector(".split-compare-pane"), "기존 view-split 비교 분할이 유지된다");

  // Clicking 나누기 제거 toggles vertical split off cleanly.
  h.userClick(splitBtnAgain);
  await flushAsyncTurns(8);
  assert.equal(split.isActive(), false);
  assert.equal(grid.dataset.docSplit, undefined);
  assert.equal(divider.hidden, true);
  assert.equal(bottomPane.hidden, true);
  assert.equal(splitBtnAgain.getAttribute("aria-pressed"), "false");
  assert.equal(splitBtnAgain.getAttribute("aria-label"), "나누기");
  assert.equal(byId(h, "status-command-feedback").textContent, "창 나누기 해제됨");
});

test("PD-1128 independent scrolling, divider drag ratio adjustment, edge-drag dismiss, double-click and keyboard shortcuts", async () => {
  const h = await createRunHarness([p("상단 1페이지"), p("중간 2페이지"), p("하단 3페이지")]);
  const split = h.host.__CONSORSOFFICE_DOC_SPLIT__;
  await runMenu(h, "view-doc-split");
  assert.equal(split.isActive(), true);

  const topPane = h.document.querySelector(".doc-scroll-container");
  const bottomPane = byId(h, "doc-split-pane-bottom");
  const divider = byId(h, "doc-split-divider");
  const grid = h.document.querySelector(".doc-studio-grid");

  // Independent scroll positions in top & bottom panes.
  topPane.scrollTop = 120;
  bottomPane.scrollTop = 960;
  assert.equal(topPane.scrollTop, 120);
  assert.equal(bottomPane.scrollTop, 960);

  // Dragging divider adjusts vertical ratio smoothly and clamps to [15, 85].
  topPane.getBoundingClientRect = () => ({ top: 100, bottom: 397, left: 0, right: 900, width: 900, height: 297 });
  bottomPane.getBoundingClientRect = () => ({ top: 403, bottom: 700, left: 0, right: 900, width: 900, height: 297 });
  divider.dispatchEvent({ type: "pointerdown", button: 0, clientY: 400, preventDefault() {} });
  h.document.dispatchEvent({ type: "pointermove", clientY: 280 }); // (280 - 100) / 600 = 30%
  assert.equal(Math.round(split.ratio()), 30);
  assert.equal(grid.style.getPropertyValue("--doc-split-top"), "30fr");
  assert.equal(grid.style.getPropertyValue("--doc-split-bottom"), "70fr");
  assert.equal(divider.getAttribute("aria-valuenow"), "30");
  h.document.dispatchEvent({ type: "pointerup" });
  assert.equal(split.isActive(), true);
  // Independent scroll positions survive resize.
  assert.equal(topPane.scrollTop, 120);
  assert.equal(bottomPane.scrollTop, 960);

  // Keyboard resize on divider.
  divider.dispatchEvent({ type: "keydown", key: "ArrowDown", preventDefault() {} });
  assert.equal(Math.round(split.ratio()), 35);
  divider.dispatchEvent({ type: "keydown", key: "Home", preventDefault() {} });
  assert.equal(Math.round(split.ratio()), 50);

  // Double-clicking divider removes split.
  divider.dispatchEvent({ type: "dblclick", preventDefault() {} });
  assert.equal(split.isActive(), false);

  // Ctrl+Alt+S toggles split on; dragging divider to top edge (<= 6%) removes split on release.
  h.document.dispatchEvent({ type: "keydown", key: "s", ctrlKey: true, altKey: true, preventDefault() {} });
  assert.equal(split.isActive(), true);
  divider.dispatchEvent({ type: "pointerdown", button: 0, clientY: 400, preventDefault() {} });
  h.document.dispatchEvent({ type: "pointermove", clientY: 112 }); // 2%
  h.document.dispatchEvent({ type: "pointerup" });
  assert.equal(split.isActive(), false);

  // Native macOS menu view:doc-split toggles split on; Alt+Shift+C removes split.
  h.host.__CONSORSOFFICE_NATIVE_MENU__("view:doc-split");
  await flushAsyncTurns(6);
  assert.equal(split.isActive(), true);
  h.document.dispatchEvent({ type: "keydown", key: "c", altKey: true, shiftKey: true, preventDefault() {} });
  assert.equal(split.isActive(), false);
});

test("PD-1128 editing, selection, cursor, formatting, undo/redo, and read-only guard stay consistent across both panes", async () => {
  const h = await createRunHarness([p("첫째 문단 텍스트"), p("둘째 문단 대상")]);
  const split = h.host.__CONSORSOFFICE_DOC_SPLIT__;
  await runMenu(h, "view-doc-split");

  const topPane = h.document.querySelector(".doc-scroll-container");
  const bottomPane = byId(h, "doc-split-pane-bottom");
  const topEd = h.editor;
  const botEd = byId(h, "doc-editor-split");
  topPane.scrollTop = 40;
  bottomPane.scrollTop = 640;

  // 1. Editing in top pane syncs live to bottom pane without disturbing bottom scrollTop.
  textNodeOf(topEd.querySelectorAll("p")[0]).nodeValue = "첫째 문단 상단 수정";
  topEd.dispatchEvent({ type: "input", bubbles: true });
  await flushAsyncTurns(4);
  assert.equal(botEd.querySelectorAll("p")[0].textContent, "첫째 문단 상단 수정");
  assert.equal(bottomPane.scrollTop, 640);

  // 2. Editing in bottom pane syncs live to canonical top editor without disturbing top scrollTop.
  botEd.dispatchEvent({ type: "focus" });
  assert.equal(split.activePane(), "bottom");
  const botP2 = botEd.querySelectorAll("p")[1];
  const botText2 = textNodeOf(botP2);
  botEd.dispatchEvent({ type: "beforeinput", bubbles: true, preventDefault() {} });
  botText2.nodeValue = "둘째 문단 하단 수정";
  h.selection.removeAllRanges();
  h.selection.addRange(rangeOf(botText2, 0, botText2, 5));
  botEd.dispatchEvent({ type: "input", bubbles: true });
  await flushAsyncTurns(6);
  assert.equal(topEd.querySelectorAll("p")[1].textContent, "둘째 문단 하단 수정");
  assert.equal(topPane.scrollTop, 40);

  // 3. Selecting text in bottom pane and applying Bold formats canonical editor and mirrors back with selection preserved.
  const freshBotText2 = textNodeOf(botEd.querySelectorAll("p")[1]);
  h.selection.removeAllRanges();
  h.selection.addRange(rangeOf(freshBotText2, 0, freshBotText2, 5));
  h.document.dispatchEvent({ type: "selectionchange" });
  const runsCtl = h.host.__CONSORSOFFICE_DOC_RUNS_CONTROLLER__;
  runsCtl.toggle("bold");
  await flushAsyncTurns(6);

  const topBold = topEd.querySelectorAll("p")[1].querySelector('span.eo-run[data-eo-bold="true"]');
  const botBold = botEd.querySelectorAll("p")[1].querySelector('span.eo-run[data-eo-bold="true"]');
  assert.ok(topBold, "하단 분할에서 적용한 굵게 서식이 상단 원본 편집기에 반영된다");
  assert.equal(topBold.textContent, "둘째 문단");
  assert.ok(botBold, "굵게 서식이 하단 분할 편집기에도 동기화된다");
  assert.equal(botBold.textContent, "둘째 문단");
  assert.equal(h.selection.rangeCount, 1);
  assert.equal(botEd.contains(h.selection.getRangeAt(0).startContainer), true, "서식 적용 후 선택이 하단 분할에 유지된다");

  // 4. Undo from bottom pane reverts bold formatting in BOTH panes.
  botEd.dispatchEvent({ type: "keydown", key: "z", ctrlKey: true, preventDefault() {} });
  await flushAsyncTurns(10);
  split.syncFromTop();
  assert.equal(topEd.querySelectorAll("p")[1].querySelector('span.eo-run[data-eo-bold="true"]'), null);
  assert.equal(botEd.querySelectorAll("p")[1].querySelector('span.eo-run[data-eo-bold="true"]'), null);

  // 5. F6 toggles active pane between bottom and top.
  assert.equal(split.activePane(), "bottom");
  h.document.dispatchEvent({ type: "keydown", key: "F6", preventDefault() {} });
  assert.equal(split.activePane(), "top");
  h.document.dispatchEvent({ type: "keydown", key: "F6", preventDefault() {} });
  assert.equal(split.activePane(), "bottom");

  // 6. Read-only protection blocks beforeinput inside bottom split editor too.
  topEd.dataset.eoProtection = "readOnly";
  const allowed = botEd.dispatchEvent({ type: "beforeinput", bubbles: true });
  assert.equal(allowed, false, "편집 제한이 하단 분할 편집기에도 동일하게 적용된다");
  assert.equal(byId(h, "status-command-feedback").textContent, "편집 제한이 적용된 문서입니다");
  delete topEd.dataset.eoProtection;

  // 7. Closing split while editing in bottom pane preserves canonical caret in top editor.
  split.close();
  assert.equal(split.isActive(), false);
  assert.equal(topEd.contains(runsCtl.currentRange().startContainer), true);
});

test("PD-1128 split styling keeps tokens-only chrome rules and mirrors paper palette on #doc-editor-split", () => {
  const tokens = readUi("tokens.css");
  const shell = readUi("shell.css");
  const content = readUi("content.css");
  assert.match(tokens, /--split-divider-size:\s*6px;/);
  assert.match(shell, /\.doc-studio-grid\[data-doc-split="true"\]/);
  assert.match(shell, /\.doc-split-divider\s*\{[^}]*cursor:\s*row-resize;/);
  assert.match(content, /#doc-editor-split,\s*\n#doc-editor,/);
  assert.match(content, /#doc-editor-split\.eo-paged,\s*\n#doc-editor\.eo-paged/);
});
