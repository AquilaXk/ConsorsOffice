import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { readText } from "./test-support/read-text.mjs";
import { switchModule } from "./test-support/modules.mjs";
import { openDemoWorkbook } from "./test-support/demo-fixtures.mjs";

// SHEET 범위 편집 권한 대화상자 완전 번들(PD-1089):
// 1. 제목 줄 도움말 ?(`dialog-help`)와 RefEdit 범위 축소/복귀(`sheet-refedit` / `sheet-refedit-expand`) 2종 아이콘 자산 및 테마 적응
// 2. `#sheet-ranges-dialog`·`#sheet-password-dialog` 제목 줄 `?` 토글·Esc 우선 해제·닫힘 초기화, `#sheet-range-edit-dialog` 제목 줄 `?` 부재
// 3. `#sheet-range-edit-dialog` RefEdit 축소/펼침, 캡처 단계 셀 클릭·드래그 범위 정규화(`=$B$2:$D$4`), Esc 이전 값 복원, 빈 값 활성 셀 폴백, 축소 중 닫힘·목록 draft 보존

const UI = (name) => readText(fileURLToPath(new URL("../crates/consorsoffice-app/ui/" + name, import.meta.url)));
const ICONS_JS = UI("icons.js");
const HOME_CSS = UI("home.css");
const INDEX_HTML = UI("index.html");
const SHELL_CSS = UI("shell.css");

async function openSheet() {
  const h = await createWorkspaceHarness();
  await openDemoWorkbook(h.document);
  switchModule(h.document, "SHEET");
  await flushAsyncTurns();
  const byId = (id) => h.document.getElementById(id);
  const act = async (name) => {
    h.userClick(h.document.querySelector(`.md-item[data-sheet-act="${name}"]`));
    await flushAsyncTurns(20);
  };
  const click = async (id) => {
    byId(id).click();
    await flushAsyncTurns(20);
  };
  const cell = (ref) => h.document.querySelector(`#pane-sheet td[data-cell="${ref}"]`);
  const fire = (target, type, props = {}) => {
    const ev = {
      type,
      target,
      bubbles: true,
      cancelable: true,
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() {},
      stopImmediatePropagation() {},
      ...props,
    };
    const res = target.dispatchEvent(ev);
    return { ev, prevented: res === false || ev.defaultPrevented };
  };
  return { ...h, byId, act, click, cell, fire, layout: h.host.__CONSORSOFFICE_SHEET_LAYOUT__ };
}

test("PD-1089 registers shared dialog-help and sheet-refedit icon keys with theme-adaptive strokes/fills", () => {
  for (const key of ['"dialog-help"', '"sheet-refedit"', '"sheet-refedit-expand"']) {
    assert.ok(ICONS_JS.includes(key), `icons.js defines ${key}`);
  }
  assert.match(HOME_CSS, /\.dialog-title-actions\s*\{/);
  assert.match(HOME_CSS, /\.dialog-help\s*\.eo-icon\s*\{\s*stroke-width:\s*2\.25;\s*\}/);
  assert.match(SHELL_CSS, /#sheet-range-edit-dialog\s+\.sheet-range-edit-ref-field\s+#sheet-range-edit-cells\s*\{\s*padding-right:\s*calc\(var\(--control-height-sm\)\s*\+\s*var\(--space-1\)\);\s*\}/);
  const rangesBlock = /<dialog id="sheet-ranges-dialog"[\s\S]*?<\/dialog>/.exec(INDEX_HTML)?.[0] || "";
  const passwordBlock = /<dialog id="sheet-password-dialog"[\s\S]*?<\/dialog>/.exec(INDEX_HTML)?.[0] || "";
  const editBlock = /<dialog id="sheet-range-edit-dialog"[\s\S]*?<\/dialog>/.exec(INDEX_HTML)?.[0] || "";
  assert.ok(rangesBlock.includes('id="btn-sheet-ranges-help"') && rangesBlock.includes('data-icon="dialog-help"'));
  assert.ok(passwordBlock.includes('id="btn-sheet-password-help"') && passwordBlock.includes('data-icon="dialog-help"'));
  assert.equal(editBlock.includes("dialog-help"), false, "새 범위 titlebar matches reference capture without ?");
  assert.ok(editBlock.includes('id="btn-sheet-range-edit-refedit"') && editBlock.includes('data-icon="sheet-refedit"'));
});

test("PD-1089 titlebar help buttons render dialog-help SVG, toggle state, yield Escape before closing, and reset on close", async () => {
  const h = await openSheet();
  await h.act("range-allow");
  const rangesDlg = h.byId("sheet-ranges-dialog");
  const rangesHelp = h.byId("btn-sheet-ranges-help");
  assert.ok(rangesHelp.querySelector("svg.eo-icon"), "ranges dialog renders dialog-help SVG");
  assert.equal(rangesHelp.getAttribute("aria-pressed"), "false");

  await h.click("btn-sheet-ranges-help");
  assert.equal(rangesHelp.getAttribute("aria-pressed"), "true");
  assert.equal(rangesDlg.dataset.rangesHelpActive, "true");

  // Escape exits help mode before closing the dialog.
  const esc1 = h.fire(rangesHelp, "keydown", { key: "Escape" });
  assert.equal(esc1.prevented, true);
  assert.equal(rangesHelp.getAttribute("aria-pressed"), "false");
  assert.equal(rangesDlg.dataset.rangesHelpActive, undefined);
  assert.equal(rangesDlg.open, true);

  // Re-activate and close directly: state resets cleanly.
  await h.click("btn-sheet-ranges-help");
  assert.equal(rangesHelp.getAttribute("aria-pressed"), "true");
  await h.click("btn-sheet-ranges-cancel");
  assert.equal(rangesDlg.open, false);
  assert.equal(rangesHelp.getAttribute("aria-pressed"), "false");

  // Password confirmation dialog (2-step 암호 확인) also has titlebar help.
  await h.act("range-allow");
  await h.click("btn-sheet-ranges-new");
  h.byId("sheet-range-edit-title").value = "도움말범위";
  h.byId("sheet-range-edit-cells").value = "=$B$2:$C$3";
  h.byId("sheet-range-edit-password").value = "Pass!1089";
  await h.click("btn-sheet-range-edit-apply");

  const pwdDlg = h.byId("sheet-password-dialog");
  const pwdHelp = h.byId("btn-sheet-password-help");
  assert.equal(pwdDlg.open, true);
  assert.ok(pwdHelp.querySelector("svg.eo-icon"), "password dialog renders dialog-help SVG");
  await h.click("btn-sheet-password-help");
  assert.equal(pwdHelp.getAttribute("aria-pressed"), "true");
  assert.equal(pwdDlg.dataset.passwordHelpActive, "true");

  const esc2 = h.fire(pwdHelp, "keydown", { key: "Escape" });
  assert.equal(esc2.prevented, true);
  assert.equal(pwdHelp.getAttribute("aria-pressed"), "false");
  assert.equal(pwdDlg.open, true);

  await h.click("btn-sheet-password-cancel");
  await h.click("btn-sheet-range-edit-cancel");
  await h.click("btn-sheet-ranges-cancel");
});

test("PD-1089 RefEdit button collapses 새 범위, drags normalized ranges without losing list draft, handles Esc/empty/close", async () => {
  const h = await openSheet();
  await h.act("range-allow");

  // Add one range first so draft is dirty before testing RefEdit suspend/restore.
  await h.click("btn-sheet-ranges-new");
  h.byId("sheet-range-edit-title").value = "기존초안";
  h.byId("sheet-range-edit-cells").value = "=$A$1:$A$2";
  await h.click("btn-sheet-range-edit-apply");
  assert.equal(h.byId("btn-sheet-ranges-apply").disabled, false);

  // Open a second new range and trigger RefEdit drag (bottom-right to top-left normalization).
  await h.click("btn-sheet-ranges-new");
  const rangesDlg = h.byId("sheet-ranges-dialog");
  const editDlg = h.byId("sheet-range-edit-dialog");
  const refBtn = h.byId("btn-sheet-range-edit-refedit");
  const cellsInput = h.byId("sheet-range-edit-cells");
  assert.ok(refBtn.querySelector("svg.eo-icon"), "RefEdit button renders sheet-refedit SVG");
  assert.equal(refBtn.querySelector("[data-icon]")?.dataset.icon, "sheet-refedit");

  cellsInput.value = "=$A$1";
  await h.click("btn-sheet-range-edit-refedit");
  assert.equal(editDlg.dataset.rangeRefedit, "true");
  assert.equal(refBtn.getAttribute("aria-pressed"), "true");
  assert.equal(refBtn.querySelector("[data-icon]")?.dataset.icon, "sheet-refedit-expand");
  assert.equal(rangesDlg.dataset.rangeRefeditSuspended, "true");
  assert.equal(h.byId("btn-sheet-ranges-apply").disabled, false, "suspending ranges dialog never rolls back dirty draft");
  // Simulate WebKit's asynchronous queued `close` event firing after showModal() -> show() mode switch.
  editDlg.dispatchEvent({ type: "close", target: editDlg });
  rangesDlg.dispatchEvent({ type: "close", target: rangesDlg });
  assert.equal(editDlg.dataset.rangeRefedit, "true", "async mode-switch close never exits RefEdit");
  assert.equal(h.byId("btn-sheet-ranges-apply").disabled, false, "async suspend close never rolls back draft");

  // Drag D4 -> B2 across sheet cells.
  const d4 = h.cell("D4");
  const b2 = h.cell("B2");
  assert.ok(d4 && b2);
  h.fire(d4, "mousedown", { button: 0 });
  assert.equal(cellsInput.value, "=$D$4");
  assert.equal(editDlg.dataset.rangeRefedit, "true");
  h.fire(b2, "mouseover");
  assert.equal(cellsInput.value, "=$B$2:$D$4");
  h.fire(b2, "mouseup");
  await flushAsyncTurns(4);

  assert.equal(editDlg.dataset.rangeRefedit, undefined, "mouseup exits RefEdit mode");
  assert.equal(refBtn.getAttribute("aria-pressed"), "false");
  assert.equal(refBtn.querySelector("[data-icon]")?.dataset.icon, "sheet-refedit");
  assert.equal(cellsInput.value, "=$B$2:$D$4");
  assert.equal(rangesDlg.open, true, "ranges dialog is restored behind edit dialog");
  assert.equal(editDlg.open, true);
  assert.equal(h.byId("btn-sheet-ranges-apply").disabled, false, "dirty draft survives RefEdit");

  // Escape during RefEdit restores previous value and stays open.
  await h.click("btn-sheet-range-edit-refedit");
  h.fire(h.cell("C5"), "mousedown", { button: 0 });
  assert.equal(cellsInput.value, "=$C$5");
  const esc = h.fire(cellsInput, "keydown", { key: "Escape" });
  assert.equal(esc.prevented, true);
  assert.equal(editDlg.dataset.rangeRefedit, undefined);
  assert.equal(cellsInput.value, "=$B$2:$D$4", "Escape restores previous range formula");
  assert.equal(editDlg.open, true);

  // Synthetic single-cell click fallback picks one cell and exits RefEdit.
  await h.click("btn-sheet-range-edit-refedit");
  h.fire(h.cell("E6"), "click");
  await flushAsyncTurns(4);
  assert.equal(cellsInput.value, "=$E$6");
  assert.equal(editDlg.dataset.rangeRefedit, undefined);

  // Re-clicking expand button while input is empty inserts active selection formula.
  cellsInput.value = "";
  await h.click("btn-sheet-range-edit-refedit");
  await h.click("btn-sheet-range-edit-refedit");
  assert.equal(editDlg.dataset.rangeRefedit, undefined);
  assert.match(cellsInput.value, /^=\$[A-Z]+\$\d+(?::\$[A-Z]+\$\d+)?$/);

  // Closing directly during RefEdit cleans up and restores ranges dialog with draft intact.
  await h.click("btn-sheet-range-edit-refedit");
  editDlg.querySelector(".dialog-close").click();
  await flushAsyncTurns(4);
  assert.equal(editDlg.open, false);
  assert.equal(editDlg.dataset.rangeRefedit, undefined);
  assert.equal(rangesDlg.open, true);
  assert.equal(rangesDlg.dataset.rangeRefeditSuspended, undefined);
  assert.equal(h.byId("sheet-ranges-list").querySelectorAll("li").length, 1);

  await h.click("btn-sheet-ranges-cancel");
});
