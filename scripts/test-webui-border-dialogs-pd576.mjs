import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem, switchModule } from "./test-support/modules.mjs";
import { createRunHarness, rangeOf, p } from "./test-support/doc-run-harness.mjs";

// Border and shading dialogs (PD-576): tabs, setting groups, preview stage, SVG line and side icons, keyboard and the
// SHEET cell format border/fill pane follow the reference dialog.

const UI = (name) => new URL("../crates/consorsoffice-app/ui/" + name, import.meta.url);
const TOKENS = fs.readFileSync(UI("tokens.css"), "utf8");
const byId = (h, id) => h.document.getElementById(id);
const run = async (h, cmd) => {
  h.userClick(studioItem(h.document, cmd));
  await flushAsyncTurns(8);
};
const change = (h, id, value) => {
  const el = byId(h, id);
  el.value = String(value);
  el.dispatchEvent({ type: "change", target: el, bubbles: true });
};
const esc = (h, dialog) => !dialog.dispatchEvent({ type: "keydown", key: "Escape", target: dialog });

test("reference dimensions are tokens and the dialog frames keep the reference width", () => {
  for (const [name, value] of [
    ["--border-dialog-height", "278px"],
    ["--border-preview-doc", "155px"],
    ["--border-preview-hwp", "134px"],
    ["--border-preview-sheet-width", "200px"],
    ["--border-preview-sheet-height", "150px"],
    ["--border-preset-size", "40px"],
    ["--border-edge-size", "20px"],
    ["--border-sheet-edge-size", "30px"],
  ]) assert.match(TOKENS, new RegExp(name + ":\\s*" + value));
  const css = fs.readFileSync(UI("shell.css"), "utf8");
  assert.match(css, /#doc-para-border-dialog,\s*#doc-cell-border-dialog \{ width: min\(526px/);
  assert.match(css, /#doc-cell-border-dialog\[data-eo-flavor="hwp"\] \{ width: min\(500px/);
});

test("DOC paragraph border dialog: three reference tabs, icon presets, style dropdown with SVG previews, options and Escape", async () => {
  const h = await createRunHarness([p("테두리")]);
  const node = h.editor.firstChild.firstChild;
  h.selection.addRange(rangeOf(node, 0, node, 0));
  h.document.dispatchEvent({ type: "selectionchange" });
  await flushAsyncTurns(10);
  await run(h, "format-borders");
  const dlg = byId(h, "doc-para-border-dialog");
  assert.equal(dlg.open, true);
  assert.deepEqual([...dlg.querySelectorAll(".dialog-tab")].map((b) => b.textContent), ["테두리(B)", "페이지 테두리(P)", "음영(S)"]);
  assert.deepEqual([...dlg.querySelectorAll(".dialog-footer .dialog-btn")].map((b) => b.textContent), ["취소", "확인"]);
  const presets = [...dlg.querySelectorAll("[data-pb-preset]")];
  assert.deepEqual(presets.map((b) => b.getAttribute("aria-label")), ["없음", "상자", "모두", "격자", "사용자 지정"]);
  assert.ok(presets.every((b) => b.querySelector("svg")), "preset buttons draw SVG icons");
  assert.equal(byId(h, "doc-pb-style").tagName, "SELECT");
  assert.equal(byId(h, "doc-pb-style").classList.contains("doc-line-style"), true);
  assert.equal(byId(h, "doc-pb-style").querySelectorAll("option").length, 25);
  assert.deepEqual([...byId(h, "doc-pb-style").querySelectorAll("option")].slice(0, 2).map((o) => o.textContent), ["실선", "가는 점선"]);
  assert.equal(byId(h, "doc-pb-width").querySelectorAll("option").length, 9);
  const sides = [...dlg.querySelectorAll("[data-pb-side]")];
  assert.deepEqual(sides.map((b) => b.getAttribute("aria-label")), ["위쪽", "아래쪽", "왼쪽", "오른쪽"]);
  assert.ok(sides.every((b) => b.querySelector("svg")), "side buttons draw SVG icons");
  h.userClick(byId(h, "doc-pb-options-toggle"));
  await flushAsyncTurns(6);
  const optDlg = byId(h, "doc-para-option-dialog");
  assert.equal(optDlg.open, true);
  byId(h, "doc-po-top").value = "7";
  byId(h, "doc-po-bottom").value = "7";
  byId(h, "doc-po-left").value = "7";
  byId(h, "doc-po-right").value = "7";
  h.userClick(byId(h, "btn-doc-po-ok"));
  assert.equal(optDlg.open, false);
  assert.equal(byId(h, "doc-pb-space").value, "7");
  h.userClick(dlg.querySelector('[data-pb-preset="box"]'));
  change(h, "doc-pb-style", "double");
  assert.match(byId(h, "doc-pb-preview").style.borderTop, /double/);
  assert.equal(esc(h, dlg), true);
  assert.equal(dlg.open, false);
});

test("DOC page border tab: five icon presets, preview, target select and options panel apply the border", async () => {
  const h = await createRunHarness([p("본문")]);
  await run(h, "layout-page-border");
  const dlg = byId(h, "doc-para-border-dialog");
  assert.equal(dlg.querySelector('[data-pb-pane="page"]').hidden, false);
  const presets = [...dlg.querySelectorAll("[data-pg-preset]")];
  assert.deepEqual(presets.map((b) => b.getAttribute("aria-label")), ["없음", "상자", "그림자", "3차원", "사용자 지정"]);
  assert.ok(presets.every((b) => b.querySelector("svg")));
  assert.equal(byId(h, "doc-pg-style").tagName, "SELECT");
  assert.equal(byId(h, "doc-pg-apply-to").tagName, "SELECT");
  h.userClick(byId(h, "doc-pg-options-toggle"));
  await flushAsyncTurns(6);
  const optDlg = byId(h, "doc-page-border-option-dialog");
  assert.equal(optDlg.open, true);
  byId(h, "doc-pgo-top").value = "10";
  byId(h, "doc-pgo-bottom").value = "10";
  byId(h, "doc-pgo-left").value = "10";
  byId(h, "doc-pgo-right").value = "10";
  h.userClick(byId(h, "doc-pgo-ok"));
  assert.equal(optDlg.open, false);
  h.userClick(dlg.querySelector('[data-pg-preset="box"]'));
  change(h, "doc-pg-style", "double");
  change(h, "doc-pg-width", "12");
  change(h, "doc-pg-from", "text");
  h.userClick(byId(h, "btn-doc-pb-ok"));
  await flushAsyncTurns(8);
  const border = h.host.__CONSORSOFFICE_SAVE_DOC_META__.collectDocAnnotations(h.editor).pageBorder;
  assert.deepEqual(border, { fromText: true, effect: "none", top: { style: "double", eighths: 12, space: 10 }, right: { style: "double", eighths: 12, space: 10 }, bottom: { style: "double", eighths: 12, space: 10 }, left: { style: "double", eighths: 12, space: 10 } });
});

test("DOC table border and shading dialogs expose the reference controls and preserve applying borders and fill", async () => {
  const h = await createWorkspaceHarness({ search: "?module=DOC&win=w-border-shading-pd576" });
  await flushAsyncTurns(10);
  const dlg = byId(h, "doc-cell-border-dialog");
  assert.deepEqual([...dlg.querySelectorAll(".dialog-tab")].map((b) => b.textContent), ["테두리", "음영"]);
  assert.deepEqual([...dlg.querySelectorAll(".dialog-footer .dialog-btn")].map((b) => b.textContent), ["취소", "확인"]);
  assert.equal(byId(h, "doc-cell-border-line").tagName, "SELECT");
  assert.equal(byId(h, "doc-cell-border-line").classList.contains("doc-line-style"), true);
  assert.equal(byId(h, "doc-cell-border-line").querySelectorAll("option").length, 25);
  assert.equal(byId(h, "doc-cell-border-width").querySelectorAll("option").length, 9);
  assert.deepEqual([...dlg.querySelectorAll("[data-border-preset]")].map((b) => b.getAttribute("aria-label")), ["없음", "상자", "모두", "격자", "사용자 지정"]);
  assert.equal(dlg.querySelector("#doc-cell-border-preview").getAttribute("viewBox"), "0 0 120 120");
  assert.ok(dlg.querySelector("[data-border-preset] svg"), "table presets have SVG icons");
  assert.ok(dlg.querySelector("[data-border-pos] svg"), "table side buttons have SVG icons");
  assert.deepEqual([...dlg.querySelectorAll("[data-border-pos]")].map((b) => b.getAttribute("aria-label")), ["위쪽", "아래쪽", "왼쪽", "오른쪽", "가로 중심선", "세로 중심선", "상향 대각선", "하향 대각선"]);
});

test("SHEET cell format border and fill tab: reference labels, line dropdown, 200x150 preview, icon presets and shared pane", async () => {
  const h = await createWorkspaceHarness({ search: "?module=SHEET&win=w-border-shading-pd576-sheet" });
  await flushAsyncTurns(10);
  h.userClick(h.document.querySelector('[data-sheet-numfmt="dialog"]'));
  await flushAsyncTurns(8);
  h.userClick(h.document.querySelector('#sheet-numfmt-dialog [data-fmt-tab="border"]'));
  const dlg = byId(h, "sheet-numfmt-dialog");
  assert.equal(byId(h, "sheet-fmt-pane-border").hidden, false);
  assert.equal(byId(h, "sheet-fmt-pane-fill").hidden, false);
  assert.deepEqual([...dlg.querySelectorAll("#sheet-fmt-pane-border .sheet-border-controls .dialog-label")].map((el) => el.textContent), ["선 스타일:", "선 색:", "배경 색:"]);
  assert.equal(byId(h, "sheet-border-line").tagName, "SELECT");
  assert.equal(byId(h, "sheet-border-line").classList.contains("doc-line-style"), true);
  assert.equal(byId(h, "sheet-border-line").querySelectorAll("option").length, 13);
  assert.deepEqual([...byId(h, "sheet-border-line").querySelectorAll("option")].map((o) => o.textContent), ["가는 실선", "가는 점선", "점선", "파선", "일점 쇄선", "이점 쇄선", "보통 이점 쇄선", "보통 일점 쇄선", "보통 파선", "보통 실선", "굵은 실선", "경사 일점 쇄선", "이중 실선"]);
  assert.equal(byId(h, "sheet-border-preview").getAttribute("viewBox"), "0 0 160 120");
  assert.deepEqual([...dlg.querySelectorAll("[data-border-preset]")].map((b) => b.getAttribute("aria-label")), ["없음", "윤곽선", "안쪽"]);
  assert.deepEqual([...dlg.querySelectorAll(".sheet-preset-item > span")].map((el) => el.textContent), ["없음", "윤곽선", "안쪽"]);
  assert.ok(dlg.querySelector("[data-border-preset] svg"));
  assert.deepEqual([...dlg.querySelectorAll("[data-border-pos]")].map((b) => b.getAttribute("aria-label")), ["위쪽", "아래쪽", "왼쪽", "오른쪽", "가로 중심선", "세로 중심선", "상향 대각선", "하향 대각선"]);
  assert.equal(dlg.querySelector(".dialog-footer .dialog-btn-primary").textContent.trim(), "확인");
  dlg.close();
});

test("HWP cell border dialog uses the reference title and tab, with the 134px preview flavor", async () => {
  const h = await createWorkspaceHarness({ search: "?module=HWP&win=w-border-shading-pd576-hwp" });
  await flushAsyncTurns(10);
  switchModule(h.document, "HWP");
  await flushAsyncTurns(8);
  h.host.__CONSORSOFFICE_DIALOG_LAZY__?.hydrateDialog?.("doc-cell-border-dialog", h.document);
  await flushAsyncTurns(4);
  const dlg = byId(h, "doc-cell-border-dialog");
  assert.equal(dlg.dataset.eoFlavor, "hwp");
  assert.equal(byId(h, "doc-cell-border-title").textContent, "테두리 및 배경");
  assert.equal(byId(h, "doc-cb-tab-bg").textContent, "배경");
  assert.equal(dlg.querySelector(".dialog-tabs").getAttribute("aria-label"), "테두리 및 배경");
  assert.equal(byId(h, "doc-hwp-border-style").querySelectorAll("option").length, 11);
  assert.equal(byId(h, "doc-hwp-border-width").querySelectorAll("option").length, 16);
  assert.deepEqual([...byId(h, "doc-hwp-border-width").querySelectorAll("option")].map((o) => o.textContent), ["0.1 mm", "0.12 mm", "0.15 mm", "0.2 mm", "0.25 mm", "0.3 mm", "0.4 mm", "0.5 mm", "0.6 mm", "0.7 mm", "1 mm", "1.5 mm", "2 mm", "3 mm", "4 mm", "5 mm"]);
  assert.equal(dlg.querySelectorAll("[data-hwp-border-preset]").length, 3);
  assert.equal(dlg.querySelectorAll("[data-hwp-border-pos]").length, 8);
  assert.equal(dlg.querySelectorAll("[data-hwp-border-pos] svg").length, 8);
  h.userClick(byId(h, "doc-hwp-border-immediate"));
  h.userClick(byId(h, "doc-cb-tab-bg"));
  assert.equal(dlg.querySelectorAll("#doc-cb-pane-bg .hwp-shade-pane [data-grad-preset]").length, 4);
  assert.equal(byId(h, "doc-hwp-fill-style").querySelectorAll("option").length, 7);
  assert.equal(byId(h, "doc-hwp-bg-range").querySelectorAll("option").length, 2);
});
