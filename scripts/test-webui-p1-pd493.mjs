import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { createRunHarness, createSelection, p, rangeOf, textNodeOf } from "./test-support/doc-run-harness.mjs";
import { createMemoryStorage, studioItem, switchModule } from "./test-support/modules.mjs";
import { readText } from "./test-support/read-text.mjs";

const REPO = new URL("../", import.meta.url);
const read = (rel) => readText(fileURLToPath(new URL(rel, REPO)));
const byId = (doc, id) => doc.getElementById(id);

const VALID_PNG_1X1 = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg=="),
  (c) => c.charCodeAt(0),
);

function dispatchContextMenu(target, x = 120, y = 140) {
  return target.dispatchEvent({
    type: "contextmenu",
    target,
    clientX: x,
    clientY: y,
    bubbles: true,
    cancelable: true,
  }) === false;
}

function menuLabels(menu) {
  return [...menu.querySelectorAll(":scope > .md-item, :scope > .md-sub")].map((el) => {
    const label = el.querySelector(":scope > .md-label")?.textContent?.trim() || "";
    return { label, disabled: el.getAttribute("aria-disabled") === "true" };
  });
}

function clickMenuItemByLabel(h, menu, label) {
  const item = [...menu.querySelectorAll(".md-item")].find(
    (el) => el.querySelector(":scope > .md-label")?.textContent?.trim() === label,
  );
  assert.ok(item, `context menu item missing: ${label}`);
  h.userClick(item);
  return item;
}

async function openMod(mod, searchExtra = "") {
  const selection = createSelection();
  const localStorage = createMemoryStorage();
  const h = await createWorkspaceHarness({
    selection,
    localStorage,
    search: `?module=${mod}&win=w-pd493-${mod.toLowerCase()}${searchExtra ? "&" + searchExtra : ""}`,
  });
  h.selection = selection;
  h.localStorage = localStorage;
  await flushAsyncTurns(10);
  return h;
}

// ---- 1. DOC / Pages Right-Click Context Menu ----------------------------------------------------

test("PD-493-1: DOC/Pages context menu shows context items, executes commands with 1-step undo, and enforces reading/protected/HWP guards", async () => {
  const h = await createRunHarness([p("첫 문단 텍스트")]);
  const doc = h.document;
  const editor = h.editor;
  const menu = byId(doc, "doc-context-menu");
  assert.ok(menu, "#doc-context-menu must exist");

  // HWP embed mode must NOT interfere or open DOC menu.
  doc.defaultView.__EASYOFFICE_ACTIVATE_MODULE__("HWP");
  byId(doc, "app").dataset.hwpEmbed = "true";
  const hwpPrevented = dispatchContextMenu(editor.firstChild);
  assert.equal(hwpPrevented, false);
  assert.equal(menu.hidden, true);
  delete byId(doc, "app").dataset.hwpEmbed;

  // Back to DOC body context.
  doc.defaultView.__EASYOFFICE_ACTIVATE_MODULE__("DOC");
  await flushAsyncTurns(4);
  const tn = textNodeOf(editor.firstChild);
  h.selection.removeAllRanges();
  h.selection.addRange(rangeOf(tn, 0, tn, 1));
  assert.equal(dispatchContextMenu(editor.firstChild, 9999, 9999), true);
  assert.equal(menu.hidden, false);
  assert.deepEqual(
    menuLabels(menu).map((x) => x.label),
    ["잘라내기", "복사", "붙여넣기", "글꼴…", "단락…", "하이퍼링크…", "새 메모"],
  );

  // Viewport clamp must keep left/top finite non-negative numbers.
  assert.ok(Number.parseFloat(menu.style.left) >= 0);
  assert.ok(Number.parseFloat(menu.style.top) >= 0);

  // Escape closes menu.
  menu.dispatchEvent({ type: "keydown", key: "Escape", preventDefault() {}, stopPropagation() {} });
  assert.equal(menu.hidden, true);

  // Table cell in DOC vs Pages wording + 1-step undo.
  const tbl = doc.createElement("table");
  const tr = doc.createElement("tr");
  const td1 = doc.createElement("td");
  td1.textContent = "A1";
  const td2 = doc.createElement("td");
  td2.textContent = "B1";
  tr.appendChild(td1);
  tr.appendChild(td2);
  tbl.appendChild(tr);
  editor.appendChild(tbl);
  assert.equal(dispatchContextMenu(td1), true);
  const docTblLabels = menuLabels(menu).map((x) => x.label);
  for (const label of ["위에 행 삽입", "아래에 행 삽입", "왼쪽에 열 삽입", "오른쪽에 열 삽입", "행 삭제", "열 삭제", "셀 병합", "셀 분할"]) {
    assert.ok(docTblLabels.includes(label), `DOC table context missing ${label}`);
  }
  clickMenuItemByLabel(h, menu, "아래에 행 삽입");
  await flushAsyncTurns(4);
  assert.equal(tbl.querySelectorAll("tr").length, 2);
  assert.equal(h.host.__EASYOFFICE_NATIVE_MENU__("edit:undo"), true);
  await flushAsyncTurns(4);
  assert.equal(editor.querySelector("table").querySelectorAll("tr").length, 1);

  // Pages mode branching for common + table.
  editor.dataset.eoDocFlavor = "pages";
  doc.defaultView.__EASYOFFICE_ACTIVATE_MODULE__("DOC");
  await flushAsyncTurns(4);
  const tdPages = editor.querySelector("table td");
  assert.ok(tdPages, "restored table cell present");
  assert.equal(dispatchContextMenu(tdPages), true);
  const pagesTblLabels = menuLabels(menu).map((x) => x.label);
  for (const label of ["오려두기", "복사", "붙여넣기", "링크 추가…", "주석 추가", "위에 행 추가", "아래에 행 추가", "앞에 열 추가", "뒤에 열 추가", "셀 병합", "셀 병합 해제"]) {
    assert.ok(pagesTblLabels.includes(label), `Pages table context missing ${label}`);
  }
  menu.hidden = true;

  // Picture context: DOC vs Pages + Delete undo.
  await h.host.__EASYOFFICE_DOC_IMAGE_API__.insertImageBytes(VALID_PNG_1X1, "sample.png");
  const img = editor.querySelector("img.doc-inline-image");
  assert.ok(img, "inserted inline image");
  assert.equal(dispatchContextMenu(img), true);
  const pagesImgLabels = menuLabels(menu).map((x) => x.label);
  for (const label of ["마스크 편집", "원본 크기", "텍스트 줄 바꿈", "삭제"]) {
    assert.ok(pagesImgLabels.includes(label), `Pages picture context missing ${label}`);
  }
  menu.hidden = true;

  delete editor.dataset.eoDocFlavor;
  doc.defaultView.__EASYOFFICE_ACTIVATE_MODULE__("DOC");
  await flushAsyncTurns(4);
  assert.equal(dispatchContextMenu(img), true);
  const docImgLabels = menuLabels(menu).map((x) => x.label);
  for (const label of ["그림 서식/크기…", "대체 텍스트…", "텍스트 줄 바꿈", "자르기", "삭제"]) {
    assert.ok(docImgLabels.includes(label), `DOC picture context missing ${label}`);
  }
  clickMenuItemByLabel(h, menu, "삭제");
  await flushAsyncTurns(4);
  assert.equal(editor.querySelector("img.doc-inline-image"), null);
  assert.equal(h.host.__EASYOFFICE_NATIVE_MENU__("edit:undo"), true);
  await flushAsyncTurns(4);
  assert.ok(editor.querySelector("img.doc-inline-image"), "1-step undo restores deleted image");

  // Hyperlink context: edit / remove / open / copy.
  const linkP = editor.querySelector("p") || editor.firstChild;
  const link = doc.createElement("a");
  link.setAttribute("href", "https://example.org/docs");
  link.dataset.eoLink = "1";
  link.textContent = "문서 링크";
  linkP.replaceChildren(link);
  assert.equal(dispatchContextMenu(link), true);
  const linkLabels = menuLabels(menu).map((x) => x.label);
  for (const label of ["하이퍼링크 편집…", "하이퍼링크 제거", "링크 열기", "링크 주소 복사"]) {
    assert.ok(linkLabels.includes(label), `hyperlink context missing ${label}`);
  }
  clickMenuItemByLabel(h, menu, "하이퍼링크 제거");
  await flushAsyncTurns(4);
  assert.equal(linkP.querySelector("a"), null);

  // Reading mode guard: copy only / edits disabled.
  byId(doc, "app").dataset.docReading = "scroll";
  assert.equal(dispatchContextMenu(editor.firstChild), true);
  const readEntries = menuLabels(menu);
  assert.ok(readEntries.some((x) => x.label === "복사" && !x.disabled));
  for (const entry of readEntries) {
    if (entry.label !== "복사") assert.equal(entry.disabled, true, `reading mode must disable ${entry.label}`);
  }
  delete byId(doc, "app").dataset.docReading;
  menu.hidden = true;

  // Protected document guard: editing items disabled.
  editor.dataset.eoProtection = "readOnly";
  assert.equal(dispatchContextMenu(editor.firstChild), true);
  for (const entry of menuLabels(menu)) {
    if (entry.label === "잘라내기" || entry.label === "붙여넣기" || entry.label === "글꼴…" || entry.label === "단락…" || entry.label === "새 메모") {
      assert.equal(entry.disabled, true, `protected mode must disable ${entry.label}`);
    } else if (entry.label === "복사") {
      assert.equal(entry.disabled, false);
    }
  }
});

// ---- 2. Unified Non-Modal Docked Panels ----------------------------------------------------------

test("PD-493-2: 6 panels open non-modally via show(), mutually exclude docked peers, allow Ctrl+Z, close on module switch, and keep doc.md:68 parity", async () => {
  const chromeSrc = read("crates/easyoffice-app/ui/shell-chrome.js");
  for (const id of [
    "doc-select-dialog",
    "sheet-select-dialog",
    "doc-styles-dialog",
    "outline-dialog",
    "slide-anim-dialog",
    "a11y-check-dialog",
    "slide-select-dialog",
    "slide-comments-dialog",
    "sheet-watch-dialog",
  ]) {
    assert.ok(chromeSrc.includes(`"${id}"`), `shell-chrome NON_MODAL_DOCKED_DIALOGS missing ${id}`);
  }

  // DOC: doc-select-dialog vs doc-styles-dialog vs outline-dialog vs a11y-check-dialog
  const h = await openMod("DOC");
  const d = h.document;
  const spyShowModal = (id) => {
    const dlg = byId(d, id);
    let modalCalls = 0;
    let showCalls = 0;
    const origModal = dlg.showModal.bind(dlg);
    const origShow = dlg.show.bind(dlg);
    dlg.showModal = () => { modalCalls += 1; origModal(); };
    dlg.show = () => { showCalls += 1; origShow(); };
    return () => ({ modalCalls, showCalls, open: dlg.open });
  };
  const docSel = spyShowModal("doc-select-dialog");
  const docStyles = spyShowModal("doc-styles-dialog");
  const outlineSpy = spyShowModal("outline-dialog");
  const a11ySpy = spyShowModal("a11y-check-dialog");

  h.userClick(studioItem(d, "doc-obj-select-pane"));
  await flushAsyncTurns(4);
  assert.deepEqual(docSel(), { modalCalls: 0, showCalls: 1, open: true });

  h.userClick(studioItem(d, "format-styles"));
  await flushAsyncTurns(4);
  assert.deepEqual(docStyles(), { modalCalls: 0, showCalls: 1, open: true });
  assert.equal(byId(d, "doc-select-dialog").open, false, "opening doc-styles closes doc-select");

  // Style apply keeps docked #doc-styles-dialog open & Ctrl+Z still works while docked!
  const pEl = byId(d, "doc-editor").querySelector("p");
  pEl.replaceChildren(d.createTextNode("스타일 문단"));
  const tn = pEl.firstChild;
  h.selection.removeAllRanges();
  h.selection.addRange(rangeOf(tn, 0, tn, 2));
  byId(d, "doc-styles-list").value = "제목 1";
  h.userClick(byId(d, "btn-doc-styles-apply"));
  await flushAsyncTurns(6);
  assert.equal(byId(d, "doc-styles-dialog").open, true, "docked styles pane stays open on apply");
  assert.ok(byId(d, "doc-editor").querySelector("h1"), "제목 1 converts paragraph to h1");
  assert.equal(h.host.__EASYOFFICE_NATIVE_MENU__("edit:undo"), true, "undo works with docked styles pane open");
  await flushAsyncTurns(6);
  assert.equal(byId(d, "doc-editor").querySelector("h1"), null, "undo reverts h1 back to p");

  // Foreground modal (doc-style-edit-dialog) blocks docked Escape until foreground modal closes.
  h.userClick(byId(d, "btn-doc-styles-new"));
  await flushAsyncTurns(4);
  assert.equal(byId(d, "doc-style-edit-dialog").open, true);
  d.dispatchEvent({ type: "keydown", key: "Escape", preventDefault() {}, stopPropagation() {} });
  assert.equal(byId(d, "doc-styles-dialog").open, true, "Escape must not close docked panel while foreground modal is open");
  byId(d, "doc-style-edit-dialog").close();

  // Opening outline closes doc-styles, then Escape closes outline.
  h.userClick(studioItem(d, "view-outline"));
  await flushAsyncTurns(4);
  assert.deepEqual(outlineSpy(), { modalCalls: 0, showCalls: 1, open: true });
  assert.equal(byId(d, "doc-styles-dialog").open, false);

  // Opening a11y-check closes outline.
  h.userClick(d.querySelector('.md-item[data-verify-act="a11y-check"]'));
  await flushAsyncTurns(4);
  assert.deepEqual(a11ySpy(), { modalCalls: 0, showCalls: 1, open: true });
  assert.equal(byId(d, "outline-dialog").open, false);

  // Module switch closes any open docked panel.
  switchModule(d, "SHEET");
  await flushAsyncTurns(6);
  assert.equal(byId(d, "a11y-check-dialog").open, false, "module switch closes docked a11y panel");

  // SHEET: sheet-select-dialog vs sheet-watch-dialog
  const sheetSel = spyShowModal("sheet-select-dialog");
  h.userClick(d.querySelector('[data-sheet-act="select-pane"]'));
  await flushAsyncTurns(4);
  assert.deepEqual(sheetSel(), { modalCalls: 0, showCalls: 1, open: true });
  h.userClick(d.querySelector('[data-sheet-act="watch-window"]'));
  await flushAsyncTurns(4);
  assert.equal(byId(d, "sheet-watch-dialog").open, true);
  assert.equal(byId(d, "sheet-select-dialog").open, false);

  // SLIDE: slide-anim-dialog vs slide-select-dialog
  switchModule(d, "SLIDE");
  await flushAsyncTurns(6);
  assert.equal(byId(d, "sheet-watch-dialog").open, false);
  const animSpy = spyShowModal("slide-anim-dialog");
  h.host.__EASYOFFICE_SLIDE_CANVAS__.addElement({ kind: "textbox", x: 60, y: 60, w: 200, h: 60, text: "애니메이션" });
  h.host.__EASYOFFICE_SLIDE_RUN_ACT__("anim-pane");
  await flushAsyncTurns(4);
  assert.deepEqual(animSpy(), { modalCalls: 0, showCalls: 1, open: true });
  h.host.__EASYOFFICE_SLIDE_RUN_ACT__("select-pane");
  await flushAsyncTurns(4);
  assert.equal(byId(d, "slide-select-dialog").open, true);
  assert.equal(byId(d, "slide-anim-dialog").open, false);
});

// ---- 3. SLIDE Formatting Toolbar (#slide-style-bar) ----------------------------------------------

test("PD-493-3: SLIDE formatting toolbar uses tokens.css chrome/color-picker, syncs with selection, and mutates with 1-step undo", async () => {
  const h = await openMod("SLIDE");
  const d = h.document;

  const bar = byId(d, "slide-style-bar");
  assert.ok(bar, "#slide-style-bar must exist");
  assert.equal(bar.closest("[hidden]"), null, "#slide-style-bar visible in SLIDE");
  switchModule(d, "DOC");
  await flushAsyncTurns(4);
  assert.notEqual(bar.closest("[hidden]"), null, "#slide-style-bar hidden outside SLIDE");
  switchModule(d, "SLIDE");
  await flushAsyncTurns(4);

  // Font select wrapped by custom-select, color picker has no visible native <input type=color>.
  assert.ok(byId(d, "slide-font-select")?.parentElement?.classList?.contains("custom-select"));
  const colorInp = byId(d, "slide-textcolor-input");
  assert.ok(colorInp);
  assert.equal(colorInp.classList.contains("eo-color-input"), true);
  assert.equal(colorInp.getAttribute("aria-hidden"), "true");
  assert.equal(byId(d, "btn-slide-style-bold")?.getAttribute("title"), "굵게 (Ctrl+B)");
  assert.equal(byId(d, "btn-slide-style-italic")?.getAttribute("title"), "기울임꼴 (Ctrl+I)");
  assert.equal(byId(d, "btn-slide-style-underline")?.getAttribute("title"), "밑줄 (Ctrl+U)");

  const canvas = h.host.__EASYOFFICE_SLIDE_CANVAS__;
  const el = canvas.addElement({
    kind: "textbox", x: 100, y: 100, w: 320, h: 120,
    text: "제목 글\n본문 둘", font: "Pretendard", fontSizePt: 24, bold: true, italic: false, underline: false, align: "center", color: "2563EB",
  });
  await flushAsyncTurns(4);

  // Syncs from selected element.
  assert.equal(byId(d, "slide-font-select").value, "Pretendard");
  assert.equal(byId(d, "slide-font-size-input").value, "24");
  assert.equal(byId(d, "btn-slide-style-bold").getAttribute("aria-pressed"), "true");
  assert.equal(byId(d, "btn-slide-align-center").getAttribute("aria-pressed"), "true");

  // Mutate via toolbar -> 1-step undo restores.
  h.userClick(byId(d, "btn-slide-style-italic"));
  await flushAsyncTurns(4);
  assert.equal(canvas.getSelectedElement().italic, true);
  assert.equal(h.host.__EASYOFFICE_NATIVE_MENU__("edit:undo"), true);
  await flushAsyncTurns(4);
  assert.equal(canvas.getSelectedElement().italic, false);

  // Alignment, bullet, font size & color picker popover.
  h.userClick(byId(d, "btn-slide-align-right"));
  h.userClick(byId(d, "btn-slide-bullet"));
  await flushAsyncTurns(4);
  assert.equal(canvas.getSelectedElement().align, "right");
  assert.ok(canvas.getSelectedElement().para?.bullet, "bullet enabled");
  assert.equal(byId(d, "btn-slide-bullet").getAttribute("aria-pressed"), "true");

  h.userClick(byId(d, "slide-textcolor-host").querySelector("[data-color-toggle]"));
  const redSwatch = [...byId(d, "slide-textcolor-host").querySelectorAll(".sb-hl-swatch")].find((b) => b.getAttribute("aria-label") === "#ff0000");
  assert.ok(redSwatch);
  h.userClick(redSwatch);
  await flushAsyncTurns(4);
  assert.equal(canvas.getSelectedElement().color, "FF0000");

  // Undo clears bullet step cleanly.
  assert.equal(h.host.__EASYOFFICE_NATIVE_MENU__("edit:undo"), true);
  await flushAsyncTurns(4);
  assert.notEqual(canvas.getSelectedElement().color, "FF0000");
});

// ---- 4. SHEET & SLIDE 파일 ▸ 옵션 ----------------------------------------------------------------

test("PD-493-4: SHEET 파일 ▸ 옵션 persists localStorage, validates fail-closed bounds, and wires Enter dir/zero display/R1C1/calc/gridlines/save format", async () => {
  const h = await openMod("SHEET");
  const d = h.document;

  const menuItem = d.querySelector('#menu-bar .md-item[data-kinds~="SHEET"][data-studio-menu-cmd="doc-options"]');
  assert.ok(menuItem && !menuItem.hidden, "SHEET File > Option visible");
  h.userClick(menuItem);
  await flushAsyncTurns(4);

  const dlg = byId(d, "sheet-options-dialog");
  assert.ok(dlg && dlg.open, "#sheet-options-dialog opens");
  assert.deepEqual([...dlg.querySelectorAll(".dialog-tab")].map((t) => t.textContent), ["일반", "수식", "고급", "저장"]);

  // Fail-closed invalid inputs clamped cleanly.
  byId(d, "sheet-opt-font-size").value = "9999";
  byId(d, "sheet-opt-sheet-count").value = "99";
  byId(d, "sheet-opt-user-name").value = "홍길동";
  byId(d, "sheet-opt-calc-mode").value = "manual";
  byId(d, "sheet-opt-r1c1").checked = true;
  byId(d, "sheet-opt-enter-dir").value = "right";
  byId(d, "sheet-opt-gridlines").checked = false;
  byId(d, "sheet-opt-show-zeros").checked = false;
  byId(d, "sheet-opt-autorecover-min").value = "500";
  byId(d, "sheet-opt-save-fmt").value = "ods";

  h.userClick(byId(d, "btn-sheet-opt-ok"));
  await flushAsyncTurns(6);
  assert.equal(dlg.open, false);

  const stored = JSON.parse(h.localStorage.getItem("easyoffice.sheet-options"));
  assert.equal(stored.defaultFontSizePt, 11, "invalid font size fails closed to default 11");
  assert.equal(stored.newSheetCount, 1, "out-of-range 99 sheet count fails closed to default 1");
  assert.equal(stored.autoRecoverMinutes, 10, "out-of-range 500 autoRecover fails closed to default 10");
  assert.equal(stored.userName, "홍길동");
  assert.equal(stored.calcMode, "manual");
  assert.equal(stored.r1c1, true);
  assert.equal(stored.enterMoveDir, "right");
  assert.equal(stored.showGridlines, false);
  assert.equal(stored.showZeros, false);
  assert.equal(stored.defaultSaveFormat, "ods");

  // Live effects: calc mode, gridlines, R1C1 headers/active ref, zero display, note author, save spec, Enter move right!
  assert.equal(h.host.__EASYOFFICE_SHEET_CALC_OPTIONS__.mode(), "manual");
  assert.equal(byId(d, "sheet-grid").dataset.gridlines, "off");
  assert.equal(byId(d, "active-cell-ref").textContent, "R1C1");
  assert.equal(d.querySelector("#sheet-grid thead th[data-col='B']")?.textContent, "2");

  // Zero value cell visually hidden, underlying raw value preserved.
  const a1 = d.querySelector('#pane-sheet td[data-cell="A1"]');
  assert.ok(a1);
  h.host.__EASYOFFICE_SHEET_GRID_TEXT__.setDisplayValue(a1, "0");
  assert.equal(a1.textContent, "");
  assert.equal(h.host.__EASYOFFICE_SHEET_GRID_TEXT__.readTdValue(a1), "0");

  // Enter move direction -> right (A1 -> B1).
  a1.dispatchEvent({ type: "keydown", key: "Enter", shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, target: a1, preventDefault() {} });
  assert.equal(byId(d, "active-cell-ref").textContent, "R1C2");
});

test("PD-493-4b: SLIDE 파일 ▸ 옵션 persists localStorage, validates fail-closed bounds, and wires ratio/save/black end/undo cap/snap", async () => {
  const h = await openMod("SLIDE");
  const d = h.document;

  const menuItem = d.querySelector('#menu-bar .md-item[data-kinds~="SLIDE"][data-studio-menu-cmd="doc-options"]');
  assert.ok(menuItem && !menuItem.hidden, "SLIDE File > Option visible");
  h.userClick(menuItem);
  await flushAsyncTurns(4);

  const dlg = byId(d, "slide-options-dialog");
  assert.ok(dlg && dlg.open, "#slide-options-dialog opens");
  assert.deepEqual([...dlg.querySelectorAll(".dialog-tab")].map((t) => t.textContent), ["일반", "저장", "고급"]);

  byId(d, "slide-opt-user-name").value = "이순신";
  byId(d, "slide-opt-user-initials").value = "LSS";
  byId(d, "slide-opt-aspect").value = "4:3";
  byId(d, "slide-opt-save-fmt").value = "odp";
  byId(d, "slide-opt-autorecover-min").value = "15";
  byId(d, "slide-opt-end-black").checked = true;
  byId(d, "slide-opt-max-undo").value = "15";
  byId(d, "slide-opt-snap").checked = false;

  h.userClick(byId(d, "btn-slide-opt-ok"));
  await flushAsyncTurns(6);
  assert.equal(dlg.open, false);

  const stored = JSON.parse(h.localStorage.getItem("easyoffice.slide-options"));
  assert.deepEqual(stored, {
    userName: "이순신",
    userInitials: "LSS",
    defaultAspect: "4:3",
    defaultSaveFormat: "odp",
    autoRecoverMinutes: 15,
    endWithBlackSlide: true,
    maxUndoSteps: 15,
    snapToGuides: false,
  });

  // Live effects on blank deck ratio, snap, maxUndo, and end-black screen.
  assert.equal(byId(d, "slide-stage-box").dataset.aspect, "4:3");
  assert.equal(h.host.__EASYOFFICE_SLIDE_CANVAS__.isSnapEnabled?.(), false);
  h.userClick(byId(d, "btn-slide-show"));
  await flushAsyncTurns(4);
  const overlay = byId(d, "slide-show-overlay");
  assert.equal(overlay.hidden, false);
  overlay.dispatchEvent({ type: "keydown", key: "ArrowRight", preventDefault() {}, stopPropagation() {} });
  assert.equal(overlay.hidden, false, "end-black slide keeps show open at black screen");
  assert.equal(overlay.dataset.screen, "end-black");
  overlay.dispatchEvent({ type: "keydown", key: "ArrowRight", preventDefault() {}, stopPropagation() {} });
  assert.equal(overlay.hidden, true, "next after end-black exits show");
});
