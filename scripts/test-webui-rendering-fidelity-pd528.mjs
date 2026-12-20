import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { ruleWithSelector, rulesFor } from "./test-support/css-rules.mjs";
import { readText } from "./test-support/read-text.mjs";

// PD-528: Rendering fidelity regression guards for DOC (WordprocessingML), Pages (ISO A4 Blank),
// SHEET (SpreadsheetML), and SLIDE (PresentationML/DrawingML) against fixtures/rendering-fidelity/.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI = (name) => path.join(REPO, "crates/easyoffice-app/ui", name);
const FIX_DIR = path.join(REPO, "fixtures/rendering-fidelity");

const CONTENT_CSS = readText(UI("content.css"));
const STYLES_CSS = readText(UI("styles.css"));
const SHELL_CSS = readText(UI("shell.css"));

test("versioned rendering fidelity fixture manifest and all 4 sample files are valid", () => {
  const manifest = JSON.parse(readText(path.join(FIX_DIR, "manifest.json")));
  assert.equal(manifest.version, 1);
  assert.deepEqual(Object.keys(manifest.fixtures).sort((a, b) => a.localeCompare(b)), ["doc", "pages", "sheet", "slide"]);
  for (const [key, rel] of Object.entries(manifest.fixtures)) {
    const file = path.join(FIX_DIR, rel);
    assert.ok(fs.existsSync(file), `missing fixture ${key}: ${rel}`);
    const data = JSON.parse(readText(file));
    assert.equal(data.version, 1, `${rel} matches manifest version`);
  }
  assert.ok(manifest.metrics.length >= 35, `expected >= 35 metrics, got ${manifest.metrics.length}`);
  const ids = new Set();
  for (const m of manifest.metrics) {
    assert.ok(m.id && !ids.has(m.id), `duplicate or empty metric id: ${m.id}`);
    ids.add(m.id);
    assert.ok(m.specRef && m.toleranceReason, `metric ${m.id} must cite specRef and toleranceReason`);
  }
});

test("DOC: file-open-doc preserves explicit 100% single line spacing and rejects invalid spacing values", async () => {
  const h = await createWorkspaceHarness({ search: "?module=DOC&win=w-doc-ls-pd528" });
  await flushAsyncTurns(4);
  const fod = h.host.__EASYOFFICE_FILE_OPEN_DOC__;

  const fix = JSON.parse(readText(path.join(FIX_DIR, "doc-sample.json")));
  const nodes = fod.buildEditorNodes(fix.blocks);
  const pSingle = nodes.find((n) => n.tag === "p" && n.data?.eoLineSpacing === "100");
  assert.ok(pSingle, "explicit lineSpacingPercent=100 must keep style.lineHeight=1 and data-eo-line-spacing=100");
  assert.equal(pSingle.style.lineHeight, "1");

  const pExact = nodes.find((n) => n.tag === "p" && n.data?.eoLineKind === "exact");
  assert.ok(pExact, "exact line spacing block present");
  assert.equal(pExact.style.lineHeight, "24px");

  // Boundary / invalid values fail closed without emitting invalid CSS
  const edgeNodes = fod.buildEditorNodes([
    { type: "paragraph", lineSpacingPercent: 0, runs: [{ text: "zero" }] },
    { type: "paragraph", lineSpacingPercent: -50, runs: [{ text: "neg" }] },
    { type: "paragraph", lineSpacingPercent: Number.NaN, runs: [{ text: "nan" }] },
  ]);
  for (const n of edgeNodes) {
    assert.equal(n.style.lineHeight, undefined);
    assert.equal(n.data.eoLineSpacing, undefined);
  }
});

test("DOC: CSS matches WordprocessingML TableNormal defaults and 2-inch 10pt footnote rules", () => {
  const tblBody = rulesFor(CONTENT_CSS, ["#doc-editor .doc-inline-table td"]).map((r) => r.body).join(" ");
  assert.ok(tblBody, "DOC table fidelity rule exists in content.css");
  assert.match(tblBody, /font-family:\s*inherit/);
  assert.match(tblBody, /font-size:\s*inherit/);
  assert.match(tblBody, /padding:\s*0 7\.2px/);
  assert.match(tblBody, /vertical-align:\s*top/);

  const fnRule = ruleWithSelector(CONTENT_CSS, "#doc-editor section.eo-doc-notes");
  assert.ok(fnRule);
  assert.match(fnRule.body, /font-size:\s*10pt/);
  assert.match(fnRule.body, /line-height:\s*1\.2/);

  const sepRule = ruleWithSelector(CONTENT_CSS, "#doc-editor section.eo-doc-notes::before");
  assert.ok(sepRule);
  assert.match(sepRule.body, /width:\s*192px/);
});

test("DOC pagination: doc-pages honors data-eo-keep-next and data-eo-keep-lines (including edge cases)", () => {
  const env = { CSS: { supports: () => true } };
  loadUiModule(UI("doc-pages-core.js"), env);
  loadUiModule(UI("doc-pages.js"), env);

  const core = env.__EASYOFFICE_DOC_PAGES_CORE__;
  const geo = core.pageGeometry({ paper: "A4", padding: { top: 113.4, right: 96, bottom: 96, left: 96 } });

  // keepNext moves paragraph + following non-splitting block together to page 2
  const keepNextPlan = core.paginate([
    { h: geo.contentHeight - 30, gap: 113.4, lines: false, lh: 20, brk: false, keep: false, keepMin: 0 },
    { h: 20, gap: 0, lines: true, lh: 20, brk: false, keep: true, keepMin: 60 },
    { h: 60, gap: 0, lines: false, lh: 20, brk: false, keep: false, keepMin: 0 },
  ], geo);
  assert.equal(keepNextPlan.page[1], 1, "keepNext paragraph moves to page 2");
  assert.equal(keepNextPlan.page[2], 1, "following block moves to page 2");

  // keepLines (lines: false) keeps 5-line (100px) block whole on page 2 instead of splitting 3+2
  const keepLinesPlan = core.paginate([
    { h: geo.contentHeight - 60, gap: 113.4, lines: false, lh: 20, brk: false, keep: false, keepMin: 0 },
    { h: 100, gap: 0, lines: false, lh: 20, brk: false, keep: false, keepMin: 0 },
  ], geo);
  assert.equal(keepLinesPlan.page[1], 1);
  assert.equal(keepLinesPlan.bands[1], null, "keepLines block is not split");

  // Edge case: keepLines taller than full page contentHeight still terminates cleanly without pushing forever
  const oversizePlan = core.paginate([
    { h: geo.contentHeight + 120, gap: 113.4, lines: false, lh: 20, brk: false, keep: false, keepMin: 0 },
  ], geo);
  assert.equal(oversizePlan.page[0], 0);
  assert.ok(oversizePlan.pageCount >= 2);

  // Verify doc-pages.js source wires data-eo-keep-next and data-eo-keep-lines into styleInfo and WATCHED_ATTRS
  const docPagesSrc = readText(UI("doc-pages.js"));
  assert.match(docPagesSrc, /"data-eo-keep-next"/);
  assert.match(docPagesSrc, /"data-eo-keep-lines"/);
  assert.match(docPagesSrc, /el\.dataset\?\.eoKeepNext === "1"/);
  assert.match(docPagesSrc, /el\.dataset\?\.eoKeepLines === "1"/);
});

test("Pages mode: CSS and page-setup/page-frame defaults match Pages ISO A4 Blank specification", async () => {
  const pagesRule = ruleWithSelector(CONTENT_CSS, '#doc-editor[data-eo-doc-flavor="pages"]');
  assert.ok(pagesRule, "Pages mode editor defaults exist in content.css");
  assert.match(pagesRule.body, /padding:\s*75\.6px/);
  assert.match(pagesRule.body, /font-size:\s*11pt/);
  assert.match(pagesRule.body, /line-height:\s*1\.2/);
  assert.match(pagesRule.body, /--hf-hd:\s*47\.27px/);
  assert.match(pagesRule.body, /--hf-ft:\s*56\.67px/);

  const pagesPara = ruleWithSelector(CONTENT_CSS, '#doc-editor[data-eo-doc-flavor="pages"] > p:not(.manuscript-notice)');
  assert.ok(pagesPara);
  assert.match(pagesPara.body, /margin:\s*0/);

  const pagesTblBody = rulesFor(CONTENT_CSS, ['#doc-editor[data-eo-doc-flavor="pages"] .doc-inline-table td']).map((r) => r.body).join(" ");
  assert.ok(pagesTblBody);
  assert.match(pagesTblBody, /padding:\s*5\.33px/);

  const h = await createWorkspaceHarness({ search: "?module=DOC&win=w-pages-pd528" });
  await flushAsyncTurns(6);
  const editor = h.document.getElementById("doc-editor");
  editor.dataset.eoDocFlavor = "pages";
  delete editor.dataset.eoPage;
  editor.style.padding = "";

  const setupSrc = readText(UI("doc-page-setup.js"));
  const frameSrc = readText(UI("doc-page-frame.js"));
  assert.match(setupSrc, /PAGES_DEFAULT_SIDE\s*=\s*\{\s*top:\s*1134,\s*bottom:\s*1134,\s*left:\s*1134,\s*right:\s*1134,\s*header:\s*709,\s*footer:\s*850\s*\}/);
  assert.match(frameSrc, /PAGES_DEFAULT_MARGINS\s*=\s*\{\s*top:\s*1134,\s*bottom:\s*1134,\s*header:\s*709,\s*footer:\s*850\s*\}/);
});

test("SHEET: CSS cell inset, table-style padding, vertical-align bottom, and fitToCell inset align to ECMA-376 5px", () => {
  const env = {};
  loadUiModule(UI("sheet-utils.js"), env);
  loadUiModule(UI("sheet-numfmt.js"), env);
  loadUiModule(UI("sheet-grid-text.js"), env);

  assert.equal(env.__EASYOFFICE_SHEET_UTILS__.CELL_INSET_PX, 5);

  const cellBody = rulesFor(STYLES_CSS, [".sheet-grid td"]).map((r) => r.body).join(" ");
  assert.ok(cellBody);
  assert.match(cellBody, /padding:\s*0 2px/);
  assert.match(cellBody, /vertical-align:\s*bottom/);

  const tsRule = ruleWithSelector(STYLES_CSS, ".sheet-grid td[data-ts]");
  assert.ok(tsRule);
  assert.match(tsRule.body, /padding:\s*0 3px 1px 2px/);

  // 8-digit number (8 * 8px = 64px) fits in 72px column with 5px inset (room = 67px) without false hash marks;
  // 12-digit number (96px > 67px) still shows hash marks.
  const fit = env.__EASYOFFICE_SHEET_NUMFMT__.fitNumber;
  const measure8 = (t) => t.length * 8;
  assert.equal(fit("12345678", 72 - env.__EASYOFFICE_SHEET_UTILS__.CELL_INSET_PX, measure8), "12345678");
  assert.match(fit("123456789012", 72 - env.__EASYOFFICE_SHEET_UTILS__.CELL_INSET_PX, measure8), /^#+$/);
});

test("SLIDE: DrawingML insets, 1.2 line-height, object-fit fill, table scaling, and static cqw font scaling", async () => {
  const tbBox = ruleWithSelector(SHELL_CSS, ".slide-el--textbox");
  assert.ok(tbBox);
  assert.match(tbBox.body, /padding:\s*0\.375cqw 0\.75cqw/);

  const tbStatic = ruleWithSelector(SHELL_CSS, ".slide-canvas-layer--static .slide-el--textbox");
  assert.ok(tbStatic);
  assert.match(tbStatic.body, /border-color:\s*transparent/);

  const tbText = ruleWithSelector(SHELL_CSS, ".slide-el-textbox");
  assert.ok(tbText);
  assert.match(tbText.body, /line-height:\s*1\.2/);

  const shText = ruleWithSelector(SHELL_CSS, ".slide-el-shape-text");
  assert.ok(shText);
  assert.match(shText.body, /inset:\s*0\.375cqw 0\.75cqw/);
  assert.match(shText.body, /line-height:\s*1\.2/);

  const imgRule = ruleWithSelector(SHELL_CSS, ".slide-el-image");
  assert.ok(imgRule);
  assert.match(imgRule.body, /object-fit:\s*fill/);

  const tblRule = ruleWithSelector(SHELL_CSS, ".slide-el-table");
  assert.ok(tblRule);
  assert.match(tblRule.body, /font-size:\s*1\.875cqw/);

  const tblCellBody = rulesFor(SHELL_CSS, [".slide-el-table td"]).map((r) => r.body).join(" ");
  assert.ok(tblCellBody);
  assert.match(tblCellBody, /padding:\s*0\.375cqw 0\.75cqw/);

  const h = await createWorkspaceHarness({ search: "?module=SLIDE&win=w-slide-pd528" });
  await flushAsyncTurns(4);
  const codec = h.host.__EASYOFFICE_SLIDE_CANVAS_CODEC__;
  const stage16x9 = codec.stageSizeOf("16:9", "landscape");
  const stage4x3 = codec.stageSizeOf("4:3", "landscape");
  const el = codec.normalizeSlideElement({ kind: "textbox", x: 40, y: 40, w: 300, h: 80, text: "Hi", fontSizePt: 18 }, "16:9", "t1", "landscape");

  const staticCard16 = codec.buildElementDom(h.document, el, stage16x9, { interactive: false });
  assert.equal(staticCard16.querySelector(".slide-el-textbox").style.fontSize, "1.88cqw");

  const staticCard43 = codec.buildElementDom(h.document, { ...el, fontSizePt: 16 }, stage4x3, { interactive: false });
  assert.equal(staticCard43.querySelector(".slide-el-textbox").style.fontSize, "2.22cqw");

  const interactiveCard = codec.buildElementDom(h.document, el, stage16x9, { interactive: true });
  assert.equal(interactiveCard.querySelector(".slide-el-textbox").style.fontSize, "18pt");
});
