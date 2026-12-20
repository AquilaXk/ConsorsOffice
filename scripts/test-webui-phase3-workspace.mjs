import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule } from "./test-support/modules.mjs";
import { demoHtml, openDemoDeck, openDemoWorkbook } from "./test-support/demo-fixtures.mjs";
import { makeFixtureFile, pickFile } from "./test-support/fixture-files.mjs";
import { cssDeclarations } from "./test-support/css-declarations.mjs";
import { readText } from "./test-support/read-text.mjs";
import { loadUiModule } from "./test-support/load-ui-module.mjs";

// 3단계 작업 영역(C17~C21): SHEET 격자 밀도·수식 입력줄·탭 바와 SLIDE 썸네일 레일·작업 영역.

const UI_DIR = new URL("../crates/consorsoffice-app/ui/", import.meta.url);
const readUi = (name) => readText(fileURLToPath(new URL(name, UI_DIR)));

async function openSheet() {
  const h = await createWorkspaceHarness({ transformHtml: demoHtml });
  await openDemoWorkbook(h.document);
  switchModule(h.document, "SHEET");
  await flushAsyncTurns(10);
  return h;
}

async function openSlide(deck) {
  const h = await createWorkspaceHarness();
  if (deck) await pickFile(h.document, makeFixtureFile("deck.pptx", deck));
  else await openDemoDeck(h.document);
  switchModule(h.document, "SLIDE");
  await flushAsyncTurns(10);
  return h;
}

test("C17/C18/C19: 치수·색 토큰과 규칙이 참조 실측을 따른다", () => {
  const tokens = new Map(cssDeclarations(readUi("tokens.css")));
  assert.equal(tokens.get("--sheet-row-height"), "16px");
  assert.equal(tokens.get("--sheet-head-height"), "19px");
  assert.equal(tokens.get("--sheet-row-head-width"), "28px");
  assert.equal(tokens.get("--sheet-col-width"), "68px");
  assert.equal(tokens.get("--sheet-formula-bar-height"), "35px");
  assert.equal(tokens.get("--sheet-tab-bar-height"), "30px");
  assert.equal(tokens.get("--slide-rail-width"), "258px");
  assert.equal(tokens.get("--slide-thumb-width"), "204px");
  assert.equal(tokens.get("--slide-thumb-height"), "115px");
  assert.ok(tokens.has("--accent-sheet"));
  assert.ok(tokens.has("--accent-slide"));

  const styles = readUi("styles.css");
  assert.match(styles, /\.sheet-grid td\.selected-cell \{[^}]*var\(--accent-sheet-soft\)/);
  assert.match(styles, /\.sheet-grid th\.active-axis \{[^}]*var\(--accent-sheet-soft\)[^}]*var\(--accent-sheet-strong\)/);
  assert.match(styles, /#pane-sheet \{[^}]*--table-selection-stroke:\s*var\(--sheet-selection-stroke\)/);
  assert.match(styles, /#pane-sheet \.sheet-formula-icon-btn \{[^}]*width:\s*var\(--sheet-formula-icon-btn-size\)/);
  assert.match(styles, /\.slide-workspace \{[^}]*grid-template-columns:\s*var\(--slide-rail-width\)/);
  assert.match(styles, /\.slide-thumb-preview \{[^}]*width:\s*var\(--slide-thumb-width\)[^}]*aspect-ratio:\s*16 \/ 9/);
  assert.match(styles, /\.slide-thumb\.active \.slide-thumb-preview \{[^}]*outline:\s*3px solid var\(--accent-slide\)/);
  assert.match(styles, /\.slide-main-col \{[^}]*var\(--slide-workspace-padding-right\)/);

  const shell = readUi("shell.css");
  assert.match(shell, /\.sheet-tab-bar:not\(\.base-sheet-tab-bar\) \{[^}]*height:\s*var\(--sheet-tab-bar-height\)/);
  assert.match(shell, /\.sheet-tab-bar:not\(\.base-sheet-tab-bar\) \.sheet-tab-btn\.active \{[^}]*color:\s*var\(--accent-sheet-strong\)/);
  const content = readUi("content.css");
  assert.match(content, /\.slide-thumb-preview,/);
});

test("S1: SHEET 격자 지표는 토큰과 sheet-grid·layout·default-font 상수가 같은 한 원천을 쓴다", () => {
  const tokens = new Map(cssDeclarations(readUi("tokens.css")));
  const ui = (name) => fileURLToPath(new URL("../crates/consorsoffice-app/ui/" + name, import.meta.url));
  const env = {};
  loadUiModule(ui("sheet-utils.js"), env);
  loadUiModule(ui("sheet-refs.js"), env);
  loadUiModule(ui("sheet-grid-text.js"), env);
  loadUiModule(ui("sheet-layout-objects.js"), env);
  loadUiModule(ui("sheet-row-height.js"), env);
  loadUiModule(ui("sheet-layout.js"), env);
  loadUiModule(ui("sheet-default-font.js"), env);
  loadUiModule(ui("sheet-grid.js"), env);
  const metrics = env.__CONSORSOFFICE_SHEET_GRID_METRICS__;
  assert.deepEqual(metrics, { ROW_H: 16, HEAD_H: 19, ROW_HEAD_W: 28, DEFAULT_COL_W: 68 });
  assert.equal(env.__CONSORSOFFICE_SHEET_UTILS__.GRID_METRICS, metrics, "sheet-utils holds the one object");
  assert.equal(tokens.get("--sheet-row-height"), `${metrics.ROW_H}px`);
  assert.equal(tokens.get("--sheet-head-height"), `${metrics.HEAD_H}px`);
  assert.equal(tokens.get("--sheet-row-head-width"), `${metrics.ROW_HEAD_W}px`);
  assert.equal(tokens.get("--sheet-col-width"), `${metrics.DEFAULT_COL_W}px`);
  assert.equal(env.__CONSORSOFFICE_SHEET_LAYOUT__.DEFAULT_COL_PX, metrics.DEFAULT_COL_W);
  assert.equal(env.__CONSORSOFFICE_SHEET_LAYOUT_OBJECTS__.DEFAULT_COL_PX, metrics.DEFAULT_COL_W);
  assert.equal(env.__CONSORSOFFICE_SHEET_DEFAULT_FONT__.STANDARD_COL_PX, metrics.DEFAULT_COL_W);
});

test("C17: 기본 열 폭 68px과 머리글 28/19px·선택 초록 클래스가 활성 칸에 붙는다", async () => {
  const h = await openSheet();
  const { document, userClick } = h;
  assert.equal(document.querySelector('#pane-sheet thead th[data-col="A"]').style.width, "68px");
  assert.equal(document.querySelector("#pane-sheet thead th.sheet-corner").textContent, "", "corner is blank");
  const a1 = document.querySelector('#pane-sheet td[data-cell="A1"]');
  assert.equal(document.querySelector('#pane-sheet thead th[data-col="A"]').classList.contains("active-axis"), true);
  assert.equal(document.querySelector('#pane-sheet tbody th[data-row="1"]').classList.contains("active-axis"), true);
  assert.equal(a1.classList.contains("selected-cell"), true);
  const b2 = document.querySelector('#pane-sheet td[data-cell="B2"]');
  userClick(b2);
  await flushAsyncTurns(4);
  assert.equal(b2.classList.contains("selected-cell"), true);
  assert.equal(document.querySelector('#pane-sheet thead th[data-col="B"]').classList.contains("active-axis"), true);
  assert.equal(document.querySelector('#pane-sheet thead th[data-col="A"]').classList.contains("active-axis"), false);
  assert.equal(document.getElementById("active-cell-ref").textContent, "B2");
});

test("C18: 이름 상자·세로 점·취소·확인·fx·입력 줄이 있고 취소와 확인·이름 목록이 동작한다", async () => {
  const h = await openSheet();
  const { document, userClick } = h;
  const bar = document.getElementById("sheet-formula-bar");
  const field = bar.querySelector(".sb-formula-field");
  assert.deepEqual([...field.children].map((el) => el.id || el.className), [
    "sheet-name-box", "btn-name-box-menu", "btn-formula-cancel", "btn-eval-formula", "sheet-formula-fx", "sb-formula-wrap",
  ]);
  assert.equal(document.getElementById("formula-input").getAttribute("placeholder"), "텍스트 또는 함수");
  assert.equal(field.querySelector(".sheet-formula-fx").textContent, "fx");
  assert.equal(document.getElementById("btn-formula-cancel").dataset.icon, "close");
  assert.equal(document.getElementById("btn-eval-formula").dataset.icon, "check");
  assert.equal(document.getElementById("btn-name-box-menu").dataset.icon, "ellipsis-vertical");
  assert.equal(document.getElementById("btn-eval-formula").getAttribute("aria-label"), "확인");

  // 이름 상자 목록은 기존 화살표와 새 세로 점 단추 모두에서 열린다.
  const menu = document.getElementById("sheet-name-box-list");
  const arrow = document.getElementById("btn-name-box-list");
  const press = (el) => el.dispatchEvent({ type: "mousedown", target: el, button: 0, preventDefault() {} });
  press(arrow);
  assert.equal(menu.hidden, false);
  press(arrow);
  assert.equal(menu.hidden, true);
  const dots = document.getElementById("btn-name-box-menu");
  dots.dispatchEvent({ type: "mousedown", target: dots, button: 0, preventDefault() {} });
  assert.equal(menu.hidden, false, "vertical dots opens the name list");
  document.dispatchEvent({ type: "mousedown", target: document.body });
  assert.equal(menu.hidden, true, "outside press closes the list");

  // 취소는 수식 입력 칸을 활성 셀의 원래 값으로 되돌리고 격자로 포커스를 돌린다.
  const input = document.getElementById("formula-input");
  const b2 = document.querySelector('#pane-sheet td[data-cell="B2"]');
  b2.focus();
  await flushAsyncTurns(3);
  const original = input.value;
  input.focus();
  input.value = "=12345";
  userClick(document.getElementById("btn-formula-cancel"));
  await flushAsyncTurns(3);
  assert.equal(input.value, original, "cancel restores the formula input");
  assert.equal(document.activeElement, b2, "cancel gives focus back to the grid cell");

  // 확인은 기존 수식 계산 동작을 그대로 실행한다.
  const c2 = document.querySelector('#pane-sheet td[data-cell="C2"]');
  userClick(c2);
  await flushAsyncTurns(3);
  input.value = "321";
  userClick(document.getElementById("btn-eval-formula"));
  await flushAsyncTurns(8);
  assert.equal(c2.textContent, "321");
});

test("C19: 탭 바 좌우 이동 버튼과 + 버튼, 구분선·활성 표시가 있고 탭 이동이 동작한다", async () => {
  const h = await openSheet();
  const { document, userClick } = h;
  const bar = document.getElementById("sheet-tab-bar");
  const list = document.getElementById("sheet-tab-list");
  assert.ok(bar && list);
  assert.equal(document.getElementById("btn-add-sheet-tab").parentElement, bar);
  const ids = ["btn-sheet-first-tab", "btn-sheet-prev-tab", "btn-sheet-next-tab", "btn-sheet-last-tab", "btn-add-sheet-tab"];
  for (const id of ids) {
    const el = document.getElementById(id);
    assert.ok(el, id);
    assert.ok(el.querySelector("svg.eo-icon"), `${id} draws an icon`);
    assert.ok(el.getAttribute("aria-label"), `${id} has an accessible name`);
  }
  assert.equal(document.getElementById("btn-add-sheet-tab").querySelector(".sheet-tab-add-icon").dataset.icon, "plus");
  assert.equal(document.getElementById("btn-sheet-first-tab").dataset.icon, "chevrons-left");
  assert.equal(document.getElementById("btn-sheet-last-tab").dataset.icon, "chevrons-right");

  userClick(document.getElementById("btn-add-sheet-tab"));
  await flushAsyncTurns(20);
  const tabs = () => [...document.querySelectorAll("#sheet-tab-list .sheet-tab-btn[data-sheet-tab]")];
  assert.equal(tabs().length, 3);
  const active = () => document.querySelector("#sheet-tab-bar .sheet-tab-btn.active")?.dataset.sheetTab;
  assert.equal(active(), tabs()[2].dataset.sheetTab);
  userClick(document.getElementById("btn-sheet-first-tab"));
  await flushAsyncTurns(12);
  assert.equal(active(), "Sheet1");
  userClick(document.getElementById("btn-sheet-next-tab"));
  await flushAsyncTurns(12);
  assert.equal(active(), "Sheet2");
  userClick(document.getElementById("btn-sheet-last-tab"));
  await flushAsyncTurns(12);
  assert.equal(active(), "Sheet3");
  userClick(document.getElementById("btn-sheet-prev-tab"));
  await flushAsyncTurns(12);
  assert.equal(active(), "Sheet2");
});

test("C20/C21: 썸네일은 실제 슬라이드 프레임을 그리되 텍스트 요약이 없고, 선택 테두리·번호·노트 기본 숨김을 지킨다", async () => {
  const h = await openSlide({ slides: [{ title: "첫 슬라이드", bullets: ["본문"], notes: "" }] });
  const { document, userClick } = h;
  const thumb = document.querySelector("#slide-thumb-list .slide-thumb");
  assert.ok(thumb.querySelector(".slide-thumb-preview .slide-show-frame"), "the preview draws the show frame");
  assert.equal(thumb.querySelector(".slide-thumb-title"), null);
  assert.equal(thumb.querySelector(".slide-thumb-snippet"), null);
  const title = document.querySelector("#slide-title-zone h2").textContent;
  assert.equal(thumb.querySelector(".slide-thumb-preview h2").textContent, title);
  assert.equal(thumb.classList.contains("active"), true);
  assert.match(thumb.getAttribute("aria-label"), /^1번 슬라이드: /);
  const notes = document.querySelector(".slide-notes-box");
  assert.equal(notes.querySelector("textarea")?.id, "slide-presenter-notes");
  assert.equal(notes.hidden, true, "노트 상자는 기본 숨김(PD-512)");
  assert.equal(document.getElementById("slide-stage-box").dataset.aspect, "16:9");

  userClick(document.getElementById("btn-add-slide"));
  await flushAsyncTurns(6);
  const second = document.querySelector('#slide-thumb-list .slide-thumb[data-slide-idx="1"]');
  assert.equal(second.classList.contains("active"), true);
  assert.equal(second.querySelector(".slide-thumb-preview .slide-show-frame") !== null, true);
  assert.equal(document.querySelector('#slide-thumb-list .slide-thumb[data-slide-idx="0"] .slide-show-frame') !== null, true);
});

test("C20: 대형 덱은 슬라이드 단추 전부를 두되 보이는 창만 프레임을 그리고 스크롤 때 그 창을 옮긴다", async () => {
  const deck = { slides: Array.from({ length: 300 }, (_, i) => ({ title: "슬라이드 " + (i + 1), bullets: ["본문 " + (i + 1)], notes: "" })) };
  const h = await openSlide(deck);
  const { document } = h;
  const list = document.getElementById("slide-thumb-list");
  const thumbs = [...list.querySelectorAll(".slide-thumb")];
  assert.equal(thumbs.length, 300, "every slide keeps its button");
  const mounted = () => document.querySelectorAll("#slide-thumb-list .slide-thumb-preview > .slide-show-frame").length;
  const countAtStart = mounted();
  assert.ok(countAtStart >= 1 && countAtStart <= 16, `mounted frames at start: ${countAtStart}`);
  assert.equal(thumbs[0].dataset.previewMounted, "true");
  assert.equal(thumbs[100].dataset.previewMounted, "false", "offscreen frame is not built");

  thumbs.forEach((btn) => { btn.getBoundingClientRect = () => ({ left: 0, right: 258, top: 0, bottom: 130.75, width: 258, height: 130.75 }); });
  list.scrollTop = 100 * 131;
  list.dispatchEvent({ type: "scroll" });
  await flushAsyncTurns(2);
  const countAfter = mounted();
  assert.ok(countAfter >= 1 && countAfter <= 16, `mounted frames after scroll: ${countAfter}`);
  assert.equal(thumbs[100].dataset.previewMounted, "true", "scrolled slide frame is built");
  assert.equal(thumbs[100].querySelector(".slide-thumb-preview h2").textContent, "슬라이드 101");
  assert.equal(thumbs[50].dataset.previewMounted, "false", "frames far outside the window are dropped");
  assert.ok(countAfter < 300);
});
