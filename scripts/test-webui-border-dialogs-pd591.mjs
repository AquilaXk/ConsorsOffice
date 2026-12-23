import test from "node:test";
import assert from "node:assert/strict";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem, switchModule } from "./test-support/modules.mjs";
import { createRunHarness, rangeOf, p } from "./test-support/doc-run-harness.mjs";

// Border and shading rework (PD-591): full icon style lists, separate option windows, per-side paragraph spacing,
// shading patterns and extra side marks.

const UI = new URL("../crates/consorsoffice-app/ui/", import.meta.url);
const byId = (h, id) => h.document.getElementById(id);
const run = async (h, cmd) => { h.userClick(studioItem(h.document, cmd)); await flushAsyncTurns(8); };
const change = (h, id, value) => {
  const el = byId(h, id);
  el.value = String(value);
  el.dispatchEvent({ type: "change", target: el, bubbles: true });
};

test("border icon sets expose the reference counts and draw SVGs", async () => {
  const h = await createWorkspaceHarness({ search: "?module=DOC&win=w-pd591-icons" });
  await flushAsyncTurns(8);
  const bs = h.host.__CONSORSOFFICE_BORDER_STYLES__;
  assert.ok(bs);
  assert.equal(bs.DOC_STYLES.length, 25);
  assert.equal(bs.DOC_WIDTHS.length, 9);
  assert.equal(bs.SHEET_STYLES.length, 13);
  assert.equal(bs.HWP_STYLES.length, 11);
  assert.equal(bs.HWP_WIDTH_LABELS.length, 16);
  assert.equal(bs.HWP_PATTERNS.length, 7);
  assert.equal(bs.FILL_PATTERNS.length, 49);
  for (const [set, value] of [["doc", "wave"], ["docWidth", "12"], ["sheet", "slantDashDot"], ["hwp", "thinThick"], ["hwpWidth", "2"], ["fillPattern", "f24"], ["hwpPattern", "p6"]]) {
    assert.match(bs.markup(set, value), /<svg[^>]+viewBox=/, set + " " + value);
  }
  assert.match(bs.edgeIcon("du"), /<line/);
  const root = bs.elementFromMarkup(
    h.document,
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 20" role="img" aria-label="샘플" data-extra="ignored"><line x1="1" y1="2" x2="3" y2="4"/></svg>',
  );
  assert.equal(root.getAttribute("viewBox"), "0 0 10 20");
  assert.equal(root.getAttribute("role"), "img");
  assert.equal(root.getAttribute("aria-label"), "샘플");
  assert.equal(root.getAttribute("xmlns"), "http://www.w3.org/2000/svg");
  assert.equal(root.getAttribute("data-extra"), null);
  assert.equal(root.firstChild.tagName.toLowerCase(), "line");
  const generated = bs.elementFromMarkup(h.document, bs.markup("doc", "wave"));
  assert.equal(generated.getAttribute("viewBox"), "0 0 125 20");
  assert.equal(generated.getAttribute("role"), "img");
  assert.equal(generated.getAttribute("aria-label"), "선 스타일");
});

test("paragraph option window keeps separate side gaps and applies them to the four borders", async () => {
  const h = await createRunHarness([p("테두리")]);
  const node = h.editor.firstChild.firstChild;
  h.selection.addRange(rangeOf(node, 0, node, 0));
  h.document.dispatchEvent({ type: "selectionchange" });
  await flushAsyncTurns(10);
  await run(h, "format-borders");
  const dlg = byId(h, "doc-para-border-dialog");
  h.userClick(dlg.querySelector('[data-pb-preset="all"]'));
  h.userClick(byId(h, "doc-pb-options-toggle"));
  await flushAsyncTurns(6);
  const opt = byId(h, "doc-para-option-dialog");
  assert.equal(opt.open, true);
  byId(h, "doc-po-top").value = "3";
  byId(h, "doc-po-bottom").value = "5";
  byId(h, "doc-po-left").value = "7";
  byId(h, "doc-po-right").value = "9";
  h.userClick(byId(h, "btn-doc-po-ok"));
  await flushAsyncTurns(4);
  assert.equal(opt.open, false);
  h.userClick(byId(h, "btn-doc-pb-ok"));
  await flushAsyncTurns(8);
  const border = h.host.__CONSORSOFFICE_DOC_WORD_BLOCKS__.decodeBorders(h.editor.firstChild.dataset.eoBorder);
  assert.equal(border.top.space, 3);
  assert.equal(border.bottom.space, 5);
  assert.equal(border.left.space, 7);
  assert.equal(border.right.space, 9);
  assert.equal(border.top.style, "single");
  // Every preset button is present (5) and the style list carries 25 entries in the native select.
  assert.equal(dlg.querySelectorAll("[data-pb-preset]").length, 5);
  assert.equal(byId(h, "doc-pb-style").querySelectorAll("option").length, 25);
});

test("paragraph shading pattern applies a pattern and colour to the paragraph and preview", async () => {
  const h = await createRunHarness([p("테두리")]);
  const node = h.editor.firstChild.firstChild;
  h.selection.addRange(rangeOf(node, 0, node, 0));
  h.document.dispatchEvent({ type: "selectionchange" });
  await flushAsyncTurns(10);
  await run(h, "format-borders");
  const dlg = byId(h, "doc-para-border-dialog");
  h.userClick(dlg.querySelector('[data-pb-tab="shade"]'));
  assert.equal(byId(h, "doc-pb-pattern").querySelectorAll("option").length, 49);
  change(h, "doc-pb-shade", "#ffff00");
  change(h, "doc-pb-pattern", "f13");
  change(h, "doc-pb-pattern-color", "#ff0000");
  h.userClick(byId(h, "btn-doc-pb-ok"));
  await flushAsyncTurns(8);
  const para = h.editor.firstChild;
  assert.equal(para.dataset.eoShade, "FFFF00");
  assert.equal(para.dataset.eoShadePattern, "f13");
  assert.equal(para.dataset.eoShadePatternColor, "FF0000");
  assert.match(para.style.backgroundImage, /gradient/);
});

test("sheet border pane offers 13 line styles and eight side marks including diagonals", async () => {
  const h = await createWorkspaceHarness({ search: "?module=SHEET&win=w-pd591-sheet" });
  await flushAsyncTurns(10);
  h.userClick(h.document.querySelector('[data-sheet-numfmt="dialog"]'));
  await flushAsyncTurns(8);
  h.userClick(h.document.querySelector('#sheet-numfmt-dialog [data-fmt-tab="border"]'));
  const dlg = byId(h, "sheet-numfmt-dialog");
  assert.equal(byId(h, "sheet-border-line").querySelectorAll("option").length, 13);
  assert.equal(dlg.querySelectorAll("[data-border-pos]").length, 8);
  const du = dlg.querySelector('[data-border-pos="du"]');
  const dd = dlg.querySelector('[data-border-pos="dd"]');
  h.userClick(du);
  h.userClick(dd);
  assert.equal(du.getAttribute("aria-pressed"), "true");
  assert.equal(dd.getAttribute("aria-pressed"), "true");
  assert.ok(byId(h, "sheet-border-preview").querySelectorAll("line").length >= 2);
  const rootSelect = dlg.querySelector('.custom-select[data-select-id="sheet-border-line"]');
  assert.equal(rootSelect.querySelectorAll(".custom-select-option").length, 13);
  assert.equal(rootSelect.querySelectorAll(".custom-select-option .eo-option-icon svg").length, 13);
});

test("HWP cell background pane exposes fill, gradient, picture and apply range controls", async () => {
  const h = await createWorkspaceHarness({ search: "?module=HWP&win=w-pd591-hwp" });
  await flushAsyncTurns(10);
  switchModule(h.document, "HWP");
  await flushAsyncTurns(8);
  h.host.__CONSORSOFFICE_DIALOG_LAZY__?.hydrateDialog?.("doc-cell-border-dialog", h.document);
  await flushAsyncTurns(4);
  const dlg = byId(h, "doc-cell-border-dialog");
  h.userClick(byId(h, "doc-cb-tab-bg"));
  assert.equal(dlg.querySelectorAll("#doc-cb-pane-bg .hwp-shade-pane [data-grad-preset]").length, 4);
  assert.equal(byId(h, "doc-hwp-fill-style").querySelectorAll("option").length, 7);
  assert.equal(byId(h, "doc-hwp-pic-type").querySelectorAll("option").length, 3);
  assert.equal(byId(h, "doc-hwp-pic-effect").querySelectorAll("option").length, 4);
  assert.equal(byId(h, "doc-hwp-bg-range").querySelectorAll("option").length, 2);
  assert.equal(dlg.querySelectorAll("#doc-cb-pane-bg .hwp-shade-pane .dialog-checkbox").length >= 4, true);
});
