import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { createMemoryStorage } from "./test-support/modules.mjs";

// PD-1142: SHEET 창 분할(나누기) 2분할(가로/세로)·4분할(사분면)·분할선 드래그/더블클릭/키보드 해제·
// 독립 스크롤/축 연동·활성 창 선택/편집/F6 순환·틀 고정 상호 배타·문서/시트별 localStorage 영속화·
// PD-1135 새 창 공유 버퍼 공존·기존 view-split 비교 패널 유지·Fail-Closed 악의 입력 검증.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");
const studioItem = (document, cmd) => document.querySelector(`.md-item[data-kinds*="SHEET"][data-studio-menu-cmd="${cmd}"]`);
const ribbonBtn = (document, cmd) => document.querySelector(`#eo-ribbon-tab-body .eo-ribbon-btn[data-eo-ribbon-target*="${cmd}"]`);

async function openSheet(winId, options = {}) {
  const localStorage = options.localStorage ?? createMemoryStorage();
  const h = await createWorkspaceHarness({
    search: `?module=SHEET&win=${winId}${options.extraSearch || ""}`,
    localStorage,
    shellCommands: options.shellCommands,
    env: options.env,
  });
  if (options.docName) {
    h.host.__CONSORSOFFICE_WINDOW_BRIDGE__?.instance?.setDocumentName?.(options.docName, "SHEET");
  }
  await flushAsyncTurns(4);
  return { ...h, localStorage };
}

async function openViewTab(h) {
  const tab = h.document.querySelector('.eo-ribbon-tab[data-ribbon-tab="view"]');
  assert.ok(tab, "SHEET 보기 리본 탭이 존재한다");
  h.userClick(tab);
  await flushAsyncTurns(4);
}

test("PD-1142 SHEET View Window 나누기 entry points (ribbon, web menu, native menu) toggle split and keep view-split compare intact", async () => {
  const h = await openSheet("w-sheet-split-entry", { docName: "budget.xlsx" });
  const d = h.document;
  await openViewTab(h);

  const btn = ribbonBtn(d, "view-sheet-split");
  assert.ok(btn, "리본 보기 ▸ 창 ▸ 나누기 단추가 view-sheet-split에 연결된다");
  assert.equal(btn.getAttribute("aria-label"), "나누기");
  assert.equal(btn.getAttribute("aria-pressed"), "false");

  const menuItem = studioItem(d, "view-sheet-split");
  assert.ok(menuItem, "웹 보기 메뉴에 SHEET 나누기 항목이 존재한다");
  assert.equal(menuItem.querySelector(".md-label").textContent, "나누기");
  assert.equal(menuItem.getAttribute("aria-checked"), "false");

  // Select E7 (row 7, col 5) -> 4-pane quad split.
  h.host.__CONSORSOFFICE_SHEET_CONTROLLER__.updateSheetSelectionAndAggregates("E7");
  h.userClick(btn);
  await flushAsyncTurns(4);

  const frame = d.getElementById("sheet-frame");
  assert.equal(frame.dataset.sheetSplit, "true");
  assert.equal(frame.dataset.sheetSplitMode, "quad");
  assert.equal(frame.dataset.sheetSplitActive, "bottomRight");
  assert.equal(btn.getAttribute("aria-pressed"), "true");
  assert.equal(btn.getAttribute("aria-label"), "나누기", "참조 앱과 같이 라벨은 나누기를 유지한다");
  assert.equal(menuItem.getAttribute("aria-checked"), "true");
  assert.equal(d.getElementById("status-command-feedback").textContent, "창 나누기 켜짐");

  // All 3 secondary panes and all 3 dividers are visible in quad mode.
  assert.equal(d.getElementById("sheet-split-pane-tr").hidden, false);
  assert.equal(d.getElementById("sheet-split-pane-bl").hidden, false);
  assert.equal(d.getElementById("sheet-split-pane-br").hidden, false);
  assert.equal(d.getElementById("sheet-split-bar-h").hidden, false);
  assert.equal(d.getElementById("sheet-split-bar-v").hidden, false);
  assert.equal(d.getElementById("sheet-split-bar-center").hidden, false);

  // Switching ribbon tabs and returning preserves active pressed state.
  h.userClick(d.querySelector('.eo-ribbon-tab[data-ribbon-tab="home"]'));
  await flushAsyncTurns(3);
  await openViewTab(h);
  assert.equal(ribbonBtn(d, "view-sheet-split").getAttribute("aria-pressed"), "true");

  // Existing view-split compare pane still works independently.
  const compareItem = studioItem(d, "view-split");
  assert.ok(compareItem);
  h.userClick(compareItem);
  await flushAsyncTurns(4);
  assert.ok(d.querySelector(".split-compare-pane"), "기존 view-split 비교 분할이 유지된다");

  // Native macOS menu view:sheet-split toggles split off cleanly.
  h.host.__CONSORSOFFICE_NATIVE_MENU__("view:sheet-split");
  await flushAsyncTurns(4);
  assert.equal(frame.dataset.sheetSplit, undefined);
  assert.equal(ribbonBtn(d, "view-sheet-split").getAttribute("aria-pressed"), "false");
  assert.equal(menuItem.getAttribute("aria-checked"), "false");
  assert.equal(d.getElementById("status-command-feedback").textContent, "창 나누기 해제됨");
});

test("PD-1142 cell-position split rules: Column A -> horizontal, Row 1 -> vertical, E7 -> quad, A1 -> midpoint quad", async () => {
  const h = await openSheet("w-sheet-split-modes", { docName: "modes.xlsx" });
  const d = h.document;
  const ctrl = h.host.__CONSORSOFFICE_SHEET_CONTROLLER__;
  const split = h.host.__CONSORSOFFICE_SHEET_SPLIT__;
  const frame = d.getElementById("sheet-frame");

  // Column A, row 7 -> horizontal 2-pane split (topLeft + bottomLeft).
  ctrl.updateSheetSelectionAndAggregates("A7");
  split.toggle();
  await flushAsyncTurns(3);
  assert.equal(frame.dataset.sheetSplitMode, "horizontal");
  assert.equal(d.getElementById("sheet-split-pane-bl").hidden, false);
  assert.equal(d.getElementById("sheet-split-pane-tr").hidden, true);
  assert.equal(d.getElementById("sheet-split-pane-br").hidden, true);
  assert.equal(d.getElementById("sheet-split-bar-h").hidden, false);
  assert.equal(d.getElementById("sheet-split-bar-v").hidden, true);
  assert.equal(split.getState().activePane, "bottomLeft");
  split.close({ silent: true });

  // Row 1, col G (7) -> vertical 2-pane split (topLeft + topRight).
  ctrl.updateSheetSelectionAndAggregates("G1");
  split.toggle();
  await flushAsyncTurns(3);
  assert.equal(frame.dataset.sheetSplitMode, "vertical");
  assert.equal(d.getElementById("sheet-split-pane-tr").hidden, false);
  assert.equal(d.getElementById("sheet-split-pane-bl").hidden, true);
  assert.equal(d.getElementById("sheet-split-pane-br").hidden, true);
  assert.equal(d.getElementById("sheet-split-bar-v").hidden, false);
  assert.equal(d.getElementById("sheet-split-bar-h").hidden, true);
  assert.equal(split.getState().activePane, "topRight");
  split.close({ silent: true });

  // Cell A1 -> midpoint 4-pane quad split.
  ctrl.updateSheetSelectionAndAggregates("A1");
  split.toggle();
  await flushAsyncTurns(3);
  assert.equal(frame.dataset.sheetSplitMode, "quad");
  assert.equal(split.getState().activePane, "topLeft");
  split.close({ silent: true });
});

test("PD-1142 independent scrolling, axis coupling, secondary pane editing, F6 cycling, and divider drag/double-click dismiss", async () => {
  const h = await openSheet("w-sheet-split-interact", { docName: "interact.xlsx" });
  const d = h.document;
  const ctrl = h.host.__CONSORSOFFICE_SHEET_CONTROLLER__;
  const split = h.host.__CONSORSOFFICE_SHEET_SPLIT__;

  await ctrl.applyCellEdits([
    { ref: "A1", value: "항목", formula: "" },
    { ref: "E7", value: "37.3", formula: "" },
    { ref: "E8", value: "", formula: "=E7*2" },
  ]);
  await flushAsyncTurns(4);

  ctrl.updateSheetSelectionAndAggregates("E7");
  split.toggle();
  await flushAsyncTurns(3);

  const tl = d.getElementById("sheet-viewport");
  const tr = d.getElementById("sheet-split-pane-tr");
  const bl = d.getElementById("sheet-split-pane-bl");
  const br = d.getElementById("sheet-split-pane-br");

  // Axis-coupled independent scrolling:
  // Bottom-right vertical scroll moves bottom-left, NOT top-left/top-right.
  tl.scrollTop = 0;
  tr.scrollTop = 0;
  br.scrollTop = 440;
  br.dispatchEvent({ type: "scroll" });
  assert.equal(bl.scrollTop, 440, "하단 좌/우 창 세로 스크롤 연동");
  assert.equal(tl.scrollTop, 0, "상단 좌측 창 세로 스크롤 독립 유지");
  assert.equal(tr.scrollTop, 0, "상단 우측 창 세로 스크롤 독립 유지");

  // Bottom-right horizontal scroll moves top-right, NOT top-left/bottom-left.
  tl.scrollLeft = 0;
  bl.scrollLeft = 0;
  br.scrollLeft = 360;
  br.dispatchEvent({ type: "scroll" });
  assert.equal(tr.scrollLeft, 360, "우측 상/하 창 가로 스크롤 연동");
  assert.equal(tl.scrollLeft, 0, "좌측 상단 창 가로 스크롤 독립 유지");
  assert.equal(bl.scrollLeft, 0, "좌측 하단 창 가로 스크롤 독립 유지");

  // Secondary pane cells use data-split-cell (never polluting canonical td[data-cell]).
  const brCellE7 = br.querySelector('td[data-split-cell="E7"]');
  assert.ok(brCellE7, "우하단 분할 창에 E7 셀이 렌더된다");
  assert.equal(brCellE7.textContent, "37.3");
  assert.equal(br.querySelector('td[data-cell="E7"]'), null, "보조 창은 정본 data-cell을 오염시키지 않는다");

  // Double-clicking E7 in bottomRight enters inline edit and commits via applyCellEdits (1 undo step).
  brCellE7.dispatchEvent({ type: "dblclick", bubbles: true, target: brCellE7, preventDefault() {} });
  await flushAsyncTurns(2);
  const liveE7 = br.querySelector('td[data-split-cell="E7"]');
  assert.equal(liveE7.getAttribute("contenteditable"), "true");
  liveE7.textContent = "100";
  liveE7.dispatchEvent({ type: "input", bubbles: true, target: liveE7 });
  assert.equal(d.getElementById("formula-input").value, "100");
  liveE7.dispatchEvent({ type: "keydown", key: "Enter", bubbles: true, target: liveE7, preventDefault() {} });
  await flushAsyncTurns(6);
  assert.equal(ctrl.getEntry("E7")?.value, "100", "보조 창 제자리 편집이 정본 모델에 반영된다");

  // F6 cycles active pane clockwise across all 4 panes.
  split.setActivePane("topLeft", { focus: false });
  assert.equal(split.getState().activePane, "topLeft");
  split.cyclePane(1);
  assert.equal(split.getState().activePane, "topRight");
  split.cyclePane(1);
  assert.equal(split.getState().activePane, "bottomRight");
  split.cyclePane(1);
  assert.equal(split.getState().activePane, "bottomLeft");
  split.cyclePane(-1);
  assert.equal(split.getState().activePane, "bottomRight");

  // Divider drag adjusts ratio and edge-drag dismisses that axis.
  const frame = d.getElementById("sheet-frame");
  frame.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 600, right: 1000, bottom: 600 });
  const barH = d.getElementById("sheet-split-bar-h");
  barH.dispatchEvent({ type: "mousedown", button: 0, clientX: 400, clientY: 300, bubbles: true, preventDefault() {} });
  d.dispatchEvent({ type: "mousemove", clientX: 400, clientY: 210, bubbles: true });
  d.dispatchEvent({ type: "mouseup", clientX: 400, clientY: 210, bubbles: true });
  assert.equal(split.getState().yRatio, 35);

  // Double-click horizontal divider in quad mode removes only horizontal axis -> vertical mode.
  barH.dispatchEvent({ type: "dblclick", bubbles: true, preventDefault() {} });
  assert.equal(split.getState().mode, "vertical");
  assert.equal(d.getElementById("status-command-feedback").textContent, "가로 분할 해제됨");

  // Edge-drag vertical divider to left edge (<6%) dismisses vertical split completely -> off.
  const barV = d.getElementById("sheet-split-bar-v");
  barV.dispatchEvent({ type: "mousedown", button: 0, clientX: 500, clientY: 200, bubbles: true, preventDefault() {} });
  d.dispatchEvent({ type: "mousemove", clientX: 20, clientY: 200, bubbles: true });
  d.dispatchEvent({ type: "mouseup", clientX: 20, clientY: 200, bubbles: true });
  assert.equal(split.isOpen(), false);
  assert.equal(d.getElementById("status-command-feedback").textContent, "창 나누기 해제됨");

  // Double-clicking center intersection in quad mode removes both splits at once.
  ctrl.updateSheetSelectionAndAggregates("D5");
  split.toggle();
  assert.equal(split.getState().mode, "quad");
  d.getElementById("sheet-split-bar-center").dispatchEvent({ type: "dblclick", bubbles: true, preventDefault() {} });
  assert.equal(split.isOpen(), false);
});

test("PD-1142 mutual exclusion with Freeze Panes (틀 고정), per-sheet switching, and per-document localStorage persistence (Fail-Closed)", async () => {
  const sharedStorage = createMemoryStorage();
  const h = await openSheet("w-sheet-split-persist", { docName: "quarterly.xlsx", localStorage: sharedStorage });
  const d = h.document;
  const ctrl = h.host.__CONSORSOFFICE_SHEET_CONTROLLER__;
  const split = h.host.__CONSORSOFFICE_SHEET_SPLIT__;
  const layout = h.host.__CONSORSOFFICE_SHEET_LAYOUT__;

  // 1) Freeze first row -> then enabling Split clears Freeze.
  await ctrl.runSheetStructure("freeze-first-row");
  await flushAsyncTurns(4);
  assert.deepEqual(layout.freezeOf("Sheet1"), { rows: 1, cols: 0 });
  ctrl.updateSheetSelectionAndAggregates("D6");
  split.toggle();
  await flushAsyncTurns(4);
  assert.equal(split.isOpen(), true);
  assert.equal(split.getState().mode, "quad");
  assert.equal(layout.freezeOf("Sheet1"), null, "나누기 활성화 시 틀 고정이 자동 해제된다");

  // 2) Enabling Freeze while Split is active clears Split.
  await ctrl.runSheetStructure("freeze-first-row");
  await flushAsyncTurns(4);
  assert.equal(split.isOpen(), false, "틀 고정 활성화 시 나누기가 자동 해제된다");
  assert.deepEqual(layout.freezeOf("Sheet1"), { rows: 1, cols: 0 });

  // 3) Re-enable Split on Sheet1, adjust ratios, switch to Sheet2 (unsplit), switch back to Sheet1 (restored).
  ctrl.updateSheetSelectionAndAggregates("C5");
  split.toggle();
  split.setSplitRatios(42, 38);
  await flushAsyncTurns(3);
  d.getElementById("btn-add-sheet-tab").click();
  await flushAsyncTurns(6);
  assert.equal(split.isOpen(), false, "새 시트 Sheet2는 기본 비분할 상태다");
  await ctrl.switchSheetTab("Sheet1");
  await flushAsyncTurns(6);
  assert.equal(split.isOpen(), true, "Sheet1로 돌아오면 분할 상태가 복원된다");
  assert.equal(split.getState().xRatio, 42);
  assert.equal(split.getState().yRatio, 38);

  // 4) Per-document persistence in localStorage restores on reopen of the same document.
  const rawStored = sharedStorage.getItem(split.STORAGE_KEY);
  assert.ok(rawStored, "localStorage에 문서별 분할 상태가 기록된다");
  const h2 = await openSheet("w-sheet-split-reopen", { docName: "quarterly.xlsx", localStorage: sharedStorage });
  h2.host.__CONSORSOFFICE_SHEET_SPLIT__.restoreForCurrentDocument();
  await flushAsyncTurns(4);
  assert.equal(h2.host.__CONSORSOFFICE_SHEET_SPLIT__.isOpen(), true);
  assert.equal(h2.host.__CONSORSOFFICE_SHEET_SPLIT__.getState().mode, "quad");
  assert.equal(h2.host.__CONSORSOFFICE_SHEET_SPLIT__.getState().xRatio, 42);
  assert.equal(h2.host.__CONSORSOFFICE_SHEET_SPLIT__.getState().yRatio, 38);

  // 5) Malformed / prototype-polluted / out-of-range storage fails closed without throwing.
  const hostileStorage = createMemoryStorage();
  hostileStorage.setItem(
    split.STORAGE_KEY,
    JSON.stringify({
      version: 1,
      docs: {
        "__proto__": { updatedAt: 999, sheets: { Sheet1: { mode: "quad" } } },
        "bad.xlsx": {
          updatedAt: 100,
          sheets: {
            Sheet1: { mode: "evil", xRatio: 9999, yRatio: -50, activePane: "hack" },
          },
        },
      },
    }),
  );
  const h3 = await openSheet("w-sheet-split-hostile", { docName: "bad.xlsx", localStorage: hostileStorage });
  h3.host.__CONSORSOFFICE_SHEET_SPLIT__.restoreForCurrentDocument();
  assert.equal(h3.host.__CONSORSOFFICE_SHEET_SPLIT__.isOpen(), false, "악의적/손상된 영속화 데이터는 Fail-Closed 거부한다");
  assert.equal(({}).polluted, undefined);
});

test("PD-1142 coexists with PD-1135 SHEET shared buffer new windows without disturbing local split state", async () => {
  const peersByName = new Map();
  class SharedBC {
    constructor(name) {
      this.name = name;
      this.onmessage = null;
      if (!peersByName.has(name)) peersByName.set(name, new Set());
      peersByName.get(name).add(this);
    }
    postMessage(data) {
      for (const peer of peersByName.get(this.name) || []) {
        if (peer !== this && typeof peer.onmessage === "function") {
          peer.onmessage({ data: structuredClone(data) });
        }
      }
    }
    close() {
      peersByName.get(this.name)?.delete(this);
    }
  }
  const sharedStorage = createMemoryStorage();
  const group = "grp-pd1142-coexist";
  const w1 = await createWorkspaceHarness({
    search: `?module=SHEET&win=w1-pd1142&shared=${group}`,
    localStorage: sharedStorage,
    hostEnvExtras: { BroadcastChannel: SharedBC },
  });
  const w2 = await createWorkspaceHarness({
    search: `?module=SHEET&win=w2-pd1142&shared=${group}`,
    localStorage: sharedStorage,
    hostEnvExtras: { BroadcastChannel: SharedBC },
  });
  await flushAsyncTurns(10);

  // Enable 4-pane split in w2 only; w1 stays unsplit.
  w2.host.__CONSORSOFFICE_SHEET_CONTROLLER__.updateSheetSelectionAndAggregates("D5");
  w2.host.__CONSORSOFFICE_SHEET_SPLIT__.toggle();
  await flushAsyncTurns(4);
  assert.equal(w1.host.__CONSORSOFFICE_SHEET_SPLIT__.isOpen(), false);
  assert.equal(w2.host.__CONSORSOFFICE_SHEET_SPLIT__.isOpen(), true);
  assert.equal(w2.host.__CONSORSOFFICE_SHEET_SPLIT__.getState().mode, "quad");

  // Edit cell D5 in w1 -> live syncs into w2's bottom-right split pane while keeping w2's split intact.
  await w1.host.__CONSORSOFFICE_SHEET_CONTROLLER__.applyCellEdits([{ ref: "D5", value: "공유동기화", formula: "" }]);
  await flushAsyncTurns(12);
  assert.equal(w2.host.__CONSORSOFFICE_SHEET_SPLIT__.isOpen(), true, "원격 편집 후에도 창 2 분할 상태가 유지된다");
  const brD5 = w2.document.querySelector('#sheet-split-pane-br td[data-split-cell="D5"]');
  assert.ok(brD5);
  assert.equal(brD5.textContent, "공유동기화");
});

test("PD-1142 CSS uses tokens only and sheet-window-split.js is bundled inside sheet-workbench chunk", () => {
  const css = read("crates/consorsoffice-app/ui/shell.css");
  const idx = css.indexOf("/* SHEET 창 나누기(분할)");
  assert.ok(idx > 0, "shell.css에 PD-1142 SHEET 분할 스타일 블록이 존재한다");
  const block = css.slice(idx);
  assert.equal(/#[0-9a-fA-F]{3,8}\b|\brgb\s*\(/.test(block), false, "shell.css 분할 규칙에 리터럴 색상이 없다");
  const manifest = JSON.parse(read("crates/consorsoffice-app/ui/chunks/manifest.json"));
  const sheetChunk = manifest.chunks.find((c) => c.id === "sheet-workbench");
  assert.ok(sheetChunk.files.includes("sheet-window-split.js"), "sheet-window-split.js가 sheet-workbench 청크에 번들된다");
});
