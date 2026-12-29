import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createWebUiDom, createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { createRunHarness, createSelection, p, rangeOf } from "./test-support/doc-run-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";
import { readText } from "./test-support/read-text.mjs";
import { KNOWN_VACANT_PD_NUMBERS } from "./policy-decisions-contract.mjs";

// PD-1122: reopening and saving DOC columns keeps document-wide columns and section columns apart — a `이 지점부터`
// continuous section reopens with its own grid tracks, a uniform document uses the editor root grid without a section
// wrapper, 2-column custom widths round-trip, and a 2-column asymmetric section draws its own grid wrapper.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TWIPS_PER_MM = 1440 / 25.4;
const twips = (mm) => Math.round(mm * TWIPS_PER_MM);
const byId = (h, id) => h.document.getElementById(id);

const THREE = { count: 3, equal: false, gapTwips: twips(8), widthsTwips: [45, 50, 60].map(twips), gapsTwips: [8, 10, 8].map(twips) };
const THREE_LOOK = { separator: true, narrow: "none" };

async function openDecoded(input, extra = {}) {
  const blocks = Array.isArray(input) ? input : input?.blocks ?? [];
  const { sandbox } = await createWebUiDom();
  const cat = sandbox.__CONSORSOFFICE_RIBBON_CATALOG__;
  const offline = sandbox.__CONSORSOFFICE_CREATE_OFFLINE_RPC__({
    getActiveModule: () => "DOC",
    ribbonCategoryTools: cat.RIBBON_CATEGORY_TOOLS,
    ribbonStyleLabels: cat.RIBBON_STYLE_LABELS,
    contextualToolBadges: cat.CONTEXTUAL_TOOL_BADGES,
    moduleSpecs: cat.MODULE_SPECS,
    localRibbonState: cat.createDefaultRibbonState(),
  });
  const decoded = {
    status: "OK", action: "decode", fileName: "columns.docx", format: "docx", module: "DOC", kind: "document",
    title: "columns", sourceBytes: 64, specification: "OOXML", itemCount: blocks.length, warnings: [], blocks, ...extra,
  };
  const testIpc = async (cmd, rawPayload) => {
    const body = typeof rawPayload === "string" && rawPayload.trimStart().startsWith("{") ? JSON.parse(rawPayload) : null;
    if (cmd === "convert_document_format" && body?.action === "decode") return decoded;
    return offline[cmd](rawPayload);
  };
  const selection = createSelection();
  const h = await createWorkspaceHarness({ search: "?module=DOC&win=w-pd1122", testIpc, selection });
  await flushAsyncTurns(6);
  const opened = await h.host.__CONSORSOFFICE_WORKSPACE_API__.openDocumentFromBytes("columns.docx", new Uint8Array([80, 75, 3, 4]));
  assert.equal(opened.ok, true);
  await flushAsyncTurns(8);
  return { ...h, selection, editor: h.document.getElementById("doc-editor") };
}

const caretIn = async (h, block) => {
  const node = block.childNodes.find((n) => n.nodeType === 3) ?? block;
  h.selection.addRange(rangeOf(node, 0, node, 0));
  h.document.dispatchEvent({ type: "selectionchange" });
  await flushAsyncTurns(10);
};
const run = async (h, cmd) => {
  h.userClick(studioItem(h.document, cmd));
  await flushAsyncTurns(8);
};
const click = async (h, id) => {
  h.userClick(byId(h, id));
  await flushAsyncTurns(8);
};
const fire = (el, type = "change") => el.dispatchEvent(new Event(type, { bubbles: true }));
const setVal = (h, id, value) => {
  const el = byId(h, id);
  el.value = value;
  fire(el, "input");
  fire(el, "change");
};

test("PD-1122 document-wide columns classify only uniform paragraph layouts without section breaks", async () => {
  const h = await createRunHarness([p("가")]);
  const metaApi = h.host.__CONSORSOFFICE_SAVE_DOC_META__;
  const para = (text, columns, columnLook, sectionBreak) => ({
    type: "paragraph", runs: [{ text }], ...(columns ? { columns } : {}), ...(columnLook ? { columnLook } : {}), ...(sectionBreak ? { sectionBreak } : {}),
  });
  const mixed = { blocks: [para("하나"), para("둘", THREE, THREE_LOOK), para("셋", THREE, THREE_LOOK)] };
  assert.equal(metaApi.docColumnsOfOpen(mixed), null, "a single-column start plus a later section is not a document-wide setting");
  assert.equal(metaApi.readWordMeta(metaApi.wordMetaOfOpen(mixed, "point.docx")).columns, undefined);

  const broken = { blocks: [para("하나", THREE, THREE_LOOK, "continuous"), para("둘", THREE, THREE_LOOK)] };
  assert.equal(metaApi.docColumnsOfOpen(broken), null, "a section break keeps section-level columns");
  assert.equal(metaApi.readWordMeta(metaApi.wordMetaOfOpen(broken, "sections.docx")).columns, undefined);

  const uniform = { blocks: [para("하나", THREE, THREE_LOOK), para("둘", THREE, THREE_LOOK)] };
  assert.deepEqual(metaApi.docColumnsOfOpen(uniform).columns, THREE);
  const openedMeta = metaApi.readWordMeta(metaApi.wordMetaOfOpen(uniform, "whole.docx"));
  assert.deepEqual(openedMeta.columns.widthsMm, [45, 50, 60]);
  assert.deepEqual(openedMeta.columns.gapsMm, [8, 10, 8]);
  assert.equal(openedMeta.columns.sep, true);

  const asymmetric = { blocks: [para("하나", { count: 2, equal: false, gapTwips: twips(9), widthsTwips: [twips(42), twips(108)], gapsTwips: [twips(9), 0] }, { separator: true, narrow: "first" })] };
  const asymmetricMeta = metaApi.readWordMeta(metaApi.wordMetaOfOpen(asymmetric, "two.docx"));
  assert.equal(asymmetricMeta.columns.narrow, "first");
  assert.deepEqual([asymmetricMeta.columns.w1Mm, asymmetricMeta.columns.w2Mm], [42, 108]);
  const payload = metaApi.wordMetaPayload(metaApi.wordMetaOfOpen(asymmetric, "two.docx"));
  assert.deepEqual(payload.docColumnWidths, [twips(42), twips(108)]);
  assert.deepEqual(payload.docColumnGaps, [twips(9), 0]);
});

test("PD-1122 reopening a 이 지점부터 document keeps the section grid, restores its table, and does not read it as whole-document columns", async () => {
  const h = await openDecoded({
    blocks: [
      { type: "paragraph", runs: [{ text: "앞 구역" }] },
      { type: "paragraph", columns: THREE, columnLook: THREE_LOOK, runs: [{ text: "둘째 구역 1" }] },
      { type: "paragraph", columns: THREE, columnLook: THREE_LOOK, runs: [{ text: "둘째 구역 2" }] },
    ],
  });
  const ed = h.editor;
  assert.equal(ed.style.columnCount, "", "a mixed-section document has no document-wide column count");
  assert.equal(ed.style.gridTemplateColumns, "", "the editor root does not take the section's grid");
  assert.equal(ed.dataset.eoColLook, undefined);
  const wraps = Array.from(ed.children).filter((el) => el.dataset.eoColSection !== undefined);
  assert.equal(wraps.length, 1);
  assert.equal(wraps[0].children.length, 2);
  assert.equal(wraps[0].style.gridTemplateColumns, `${twips(45)}fr 30px ${twips(50)}fr 38px ${twips(60)}fr`);
  assert.equal(ed.children[0].dataset.eoCols, undefined, "the first single-column paragraph stays outside the section");
  const editorBlocks = h.host.__CONSORSOFFICE_SAVE_DOC_META__.readWordMeta(ed.dataset.eoWordMeta);
  assert.equal(editorBlocks.columns, undefined);

  const saved = h.host.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(ed);
  assert.equal(saved[0].columns, undefined);
  assert.deepEqual(saved[1].columns, THREE);
  assert.deepEqual(saved[2].columns, THREE);

  // Caret in the plain first paragraph: the dialog opens as one column, whole document, with no leaked separator.
  await caretIn(h, ed.children[0]);
  await run(h, "layout-columns");
  assert.equal(byId(h, "doc-col-count").value, "1");
  assert.equal(byId(h, "doc-col-sep").checked, false);
  assert.equal(byId(h, "doc-col-gap").value, "12.7");
  assert.equal(byId(h, "doc-col-apply-to").value, "whole");
  await click(h, "btn-doc-col-cancel");
  assert.equal(wraps.length, 1);
  assert.equal(wraps[0].children.length, 2);

  // Caret in the 3-column section: the dialog restores each width/gap and targets that section.
  await caretIn(h, wraps[0].children[0]);
  await run(h, "layout-columns");
  assert.equal(byId(h, "doc-col-count").value, "3");
  assert.equal(byId(h, "doc-col-equal-width").checked, false);
  assert.equal(byId(h, "doc-col-sep").checked, true);
  assert.equal(byId(h, "doc-col-ws-width-1").value, "45");
  assert.equal(byId(h, "doc-col-ws-width-2").value, "50");
  assert.equal(byId(h, "doc-col-ws-width-3").value, "60");
  assert.equal(byId(h, "doc-col-ws-spacing-1").value, "8");
  assert.equal(byId(h, "doc-col-ws-spacing-2").value, "10");
  assert.equal(byId(h, "doc-col-apply-to").value, "section");
  await click(h, "btn-doc-col-cancel");
});

test("PD-1122 reopening a uniform 3-column document uses the root grid without a section wrapper and keeps block data for save", async () => {
  const h = await openDecoded({
    blocks: [
      { type: "paragraph", columns: THREE, columnLook: THREE_LOOK, runs: [{ text: "하나" }] },
      { type: "paragraph", columns: THREE, columnLook: THREE_LOOK, runs: [{ text: "둘" }] },
      { type: "paragraph", columns: THREE, columnLook: THREE_LOOK, runs: [{ text: "셋" }] },
    ],
  });
  const ed = h.editor;
  assert.equal(ed.style.columnCount, "3");
  assert.equal(ed.style.gridTemplateColumns, "45fr 30px 50fr 38px 60fr");
  assert.equal(ed.querySelectorAll("[data-eo-col-section]").length, 0, "the root grid does not wrap its blocks a second time");
  assert.deepEqual(Array.from(ed.children, (el) => el.style.gridColumn), ["1", "3", "5"]);
  assert.equal(ed.children[0].style.columnCount, "", "the root grid owns the column count, not each block");
  const blocks = h.host.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(ed);
  assert.deepEqual(blocks.map((b) => b.columns), [THREE, THREE, THREE]);
  assert.deepEqual(h.host.__CONSORSOFFICE_SAVE_DOC_META__.wordMetaPayload(ed.dataset.eoWordMeta).docColumnWidths, THREE.widthsTwips);

  await caretIn(h, ed.children[0]);
  await run(h, "layout-columns");
  assert.equal(byId(h, "doc-col-count").value, "3");
  assert.equal(byId(h, "doc-col-apply-to").value, "whole");
  assert.equal(byId(h, "doc-col-ws-width-1").value, "45");
  await click(h, "btn-doc-col-cancel");
});

test("PD-1122 reopening a uniform 2-column asymmetric document restores its custom widths and keeps them through save", async () => {
  const two = { count: 2, equal: false, gapTwips: twips(9), widthsTwips: [twips(42), twips(108)], gapsTwips: [twips(9), 0] };
  const look = { separator: true, narrow: "first" };
  const h = await openDecoded({
    blocks: [
      { type: "paragraph", columns: two, columnLook: look, runs: [{ text: "하나" }] },
      { type: "paragraph", columns: two, columnLook: look, runs: [{ text: "둘" }] },
    ],
  });
  const ed = h.editor;
  assert.equal(ed.style.columnCount, "2");
  assert.equal(ed.dataset.eoColNarrow, "first");
  assert.equal(ed.style.getPropertyValue("--col-w1"), "42fr");
  assert.equal(ed.style.getPropertyValue("--col-w2"), "108fr");
  assert.equal(ed.querySelectorAll("[data-eo-col-section]").length, 0);
  assert.equal(ed.children[0].style.columnCount, "");
  await caretIn(h, ed.children[0]);
  await run(h, "layout-columns");
  assert.equal(byId(h, "doc-col-count").value, "2");
  assert.equal(byId(h, "doc-col-preset-left").checked, true);
  assert.equal(byId(h, "doc-col-ws-width-1").value, "42");
  assert.equal(byId(h, "doc-col-ws-width-2").value, "108");
  assert.equal(byId(h, "doc-col-ws-spacing-1").value, "9");
  assert.equal(byId(h, "doc-col-apply-to").value, "whole");
  await click(h, "btn-doc-col-cancel");
  const payload = h.host.__CONSORSOFFICE_SAVE_DOC_META__.wordMetaPayload(ed.dataset.eoWordMeta);
  assert.deepEqual(payload.docColumnWidths, [twips(42), twips(108)]);
  assert.deepEqual(payload.docColumnGaps, [twips(9), 0]);
});

test("PD-1122 a 2-column asymmetric 이 지점부터 section renders its own width tracks and restores its widths", async () => {
  const h = await createRunHarness([p("앞 구역"), p("본 구역 1"), p("본 구역 2")]);
  const [p1, p2, p3] = h.editor.children;
  p1.dataset.eoSectionBreak = "continuous";
  await caretIn(h, p2);
  await run(h, "layout-columns");
  byId(h, "doc-col-preset-left").checked = true;
  fire(byId(h, "doc-col-preset-left"));
  setVal(h, "doc-col-ws-width-1", "42");
  setVal(h, "doc-col-ws-width-2", "108");
  setVal(h, "doc-col-ws-spacing-1", "9");
  byId(h, "doc-col-sep").checked = true;
  fire(byId(h, "doc-col-sep"));
  byId(h, "doc-col-apply-to").value = "section";
  fire(byId(h, "doc-col-apply-to"));
  await click(h, "btn-doc-col-ok");

  assert.equal(p1.dataset.eoCols, undefined);
  const wrap = Array.from(h.editor.children).find((el) => el.dataset.eoColSection !== undefined);
  assert.ok(wrap, "the asymmetric 2-column section uses the section grid wrapper");
  assert.equal(wrap.dataset.eoColSection, "2");
  assert.equal(wrap.style.gridTemplateColumns, `${twips(42)}fr 34px ${twips(108)}fr`);
  assert.match(wrap.style.backgroundImage, /linear-gradient\(to right/, "the grid wrapper draws the separator line between its columns");
  assert.deepEqual(Array.from(wrap.children), [p2, p3]);
  assert.deepEqual(Array.from(wrap.children, (el) => [el.style.gridColumn, el.style.gridRow]), [["1", "1"], ["3", "1"]]);
  assert.equal(p2.dataset.eoColWidths, `${twips(42)},${twips(108)}`);

  await caretIn(h, p2);
  await run(h, "layout-columns");
  assert.equal(byId(h, "doc-col-count").value, "2");
  assert.equal(byId(h, "doc-col-preset-left").checked, true);
  assert.equal(byId(h, "doc-col-ws-width-1").value, "42");
  assert.equal(byId(h, "doc-col-ws-width-2").value, "108");
  assert.equal(byId(h, "doc-col-ws-spacing-1").value, "9");
  assert.equal(byId(h, "doc-col-sep").checked, true);
  assert.equal(byId(h, "doc-col-apply-to").value, "section");
  await click(h, "btn-doc-col-cancel");
});

test("PD-1122 policy entry, design/parity docs and weights are registered", () => {
  const policy = readText(path.join(REPO, "docs/policy-decisions.md"));
  const design = readText(path.join(REPO, "docs/design-system.md"));
  const parity = readText(path.join(REPO, "docs/parity/doc.md"));
  const weights = JSON.parse(readText(path.join(REPO, "scripts/node-test-weights.json")));
  assert.match(policy, /^## PD-1122: /m);
  assert.match(policy, /- \*\*Decision \(`PD-1122`\)\*\*/);
  assert.match(policy, /scripts\/test-webui-doc-columns-reopen-pd1122\.mjs/);
  assert.match(design, /PD-1122/);
  assert.match(parity, /PD-1122/);
  assert.ok(weights["test-webui-doc-columns-reopen-pd1122.mjs"] >= 1);
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1122), false);
});
