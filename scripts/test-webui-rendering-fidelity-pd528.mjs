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
const UI = (name) => path.join(REPO, "crates/consorsoffice-app/ui", name);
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
  assert.ok(manifest.metrics.length >= 54, `expected >= 54 metrics, got ${manifest.metrics.length}`);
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
  const fod = h.host.__CONSORSOFFICE_FILE_OPEN_DOC__;

  const fix = JSON.parse(readText(path.join(FIX_DIR, "doc-sample.json")));
  const nodes = fod.buildEditorNodes(fix.blocks);
  const pSingle = nodes.find((n) => n.tag === "p" && n.data?.eoLineSpacing === "100");
  assert.ok(pSingle, "explicit lineSpacingPercent=100 must keep metric-scaled lineHeight and data-eo-line-spacing=100");
  assert.equal(pSingle.style.lineHeight, "calc(1 * var(--doc-line-metric, 1.3301))");

  // Font-metric line spacing engine (ECMA-376-1 §17.3.1.33) & save-payload round-trip
  const lsApi = h.host.__CONSORSOFFICE_DOC_LINE_SPACING__;
  assert.equal(lsApi.fontLineMetric("맑은 고딕"), 1.3301);
  assert.equal(lsApi.fontLineMetric("'Calibri', sans-serif"), 1.2207);
  assert.equal(lsApi.fontLineMetric("UnknownThemeFont, 'Calibri', sans-serif"), 1.2207);
  assert.equal(lsApi.fontLineMetric("Times New Roman"), 1.1499);
  assert.equal(lsApi.fontLineMetric("Unknown Custom Font"), 1.2);
  assert.equal(lsApi.multipleCss("1.50"), "calc(1.50 * var(--doc-line-metric, 1.3301))");
  assert.equal(lsApi.multipleCss("0"), "");
  assert.equal(lsApi.multipleCss("-1.5"), "");
  assert.equal(lsApi.multipleCss("1.5; color: red"), "");
  assert.equal(lsApi.parseMultipleCss("calc(1.15 * var(--doc-line-metric, 1.3301))"), 1.15);
  assert.equal(lsApi.parseMultipleCss("1.50"), 1.5);
  assert.equal(lsApi.parseMultipleCss("24px"), null);

  const pRoundTrip = h.document.createElement("p");
  pRoundTrip.style.lineHeight = lsApi.multipleCss("1.15");
  pRoundTrip.dataset.eoLineSpacing = "115";
  pRoundTrip.textContent = "metric line round-trip";
  const pRoundTrip100 = h.document.createElement("p");
  pRoundTrip100.style.lineHeight = lsApi.multipleCss(1);
  pRoundTrip100.dataset.eoLineSpacing = "100";
  pRoundTrip100.textContent = "explicit single line round-trip";
  const pDefault = h.document.createElement("p");
  pDefault.textContent = "default inherited line";
  const saveEditor = h.document.getElementById("doc-editor");
  saveEditor.replaceChildren(pRoundTrip, pRoundTrip100, pDefault);
  const savedBlocks = h.host.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(saveEditor);
  assert.equal(savedBlocks[0].lineSpacingPercent, 115, "save-payload parses calc() metric lineHeight back to exact 115%");
  assert.equal(savedBlocks[1].lineSpacingPercent, 100, "explicit 100% single line spacing survives save round-trip without reverting to 108%");
  assert.equal(savedBlocks[2].lineSpacingPercent, undefined, "inherited default paragraph omits lineSpacingPercent");

  // HWP mode syncMetricVar must never clobber CSS --doc-line-metric: 1 with inline font metric
  const appEl = h.document.getElementById("app");
  const prevMod = appEl.dataset.module;
  appEl.dataset.module = "HWP";
  saveEditor.style.fontFamily = '"함초롬바탕", serif';
  lsApi.syncMetricVar(saveEditor);
  assert.equal(saveEditor.style.getPropertyValue("--doc-line-metric"), "", "HWP mode removes inline --doc-line-metric so CSS 1 applies");
  appEl.dataset.module = prevMod;
  saveEditor.style.fontFamily = "";
  lsApi.syncMetricVar(saveEditor);

  const pExact = nodes.find((n) => n.tag === "p" && n.data?.eoLineKind === "exact");
  assert.ok(pExact, "exact line spacing block present");
  assert.equal(pExact.style.lineHeight, "24px");

  // Per-section multi-column block emits real CSS columnCount + columnGap
  const pCols = nodes.find((n) => n.tag === "p" && n.data?.eoCols === "2,1,720");
  assert.ok(pCols, "per-section 2-column block present");
  assert.equal(pCols.style.columnCount, "2");
  assert.equal(pCols.style.columnGap, "48px");

  // doc-word-columns sync() and setColumns() apply and clear section column styles
  const colsApi = h.host.__CONSORSOFFICE_DOC_WORD_COLUMNS__;
  const editor = h.document.getElementById("doc-editor");
  const pSec = h.document.createElement("p");
  pSec.dataset.eoCols = "3,1,720";
  pSec.dataset.eoColLook = "1,none";
  pSec.textContent = "section columns";
  editor.replaceChildren(pSec);
  colsApi.sync(editor);
  assert.equal(pSec.style.columnCount, "3");
  assert.equal(pSec.style.columnGap, "48px");
  assert.equal(pSec.style.columnRule, "1px solid #000000");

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

  const core = env.__CONSORSOFFICE_DOC_PAGES_CORE__;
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

  // Exercise live doc-pages engine on DOM nodes with data-eo-keep-next (single + transitive chain), brk, and data-eo-keep-lines
  function makeLivePages(specs) {
    const heights = new Map();
    const mkEl = (tag, ds = {}, h = 20, lh = 20) => {
      const styleMap = new Map();
      const el = {
        nodeType: 1,
        tagName: tag,
        className: "",
        dataset: { ...ds },
        hidden: false,
        isConnected: true,
        children: [],
        childNodes: [],
        parentNode: null,
        parentElement: null,
        previousElementSibling: null,
        offsetWidth: 794,
        getAttribute: (k) => (k === "style" ? "" : null),
        setAttribute: () => {},
        removeAttribute: () => {},
        classList: { contains: () => false, toggle: () => {}, add: () => {}, remove: () => {} },
        querySelector: () => null,
        querySelectorAll: () => [],
        appendChild: (c) => { c.parentNode = el; c.parentElement = el; el.children.push(c); return c; },
        remove: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        getBoundingClientRect: () => ({ top: 0, bottom: h, width: 794, height: h }),
        getClientRects: () => [el.getBoundingClientRect()],
        style: {
          marginTop: "",
          getPropertyValue: (k) => styleMap.get(k) || "",
          setProperty: (k, v) => styleMap.set(k, v),
          removeProperty: (k) => styleMap.delete(k),
        },
        _lh: lh,
      };
      heights.set(el, h);
      return el;
    };
    const editor = mkEl("DIV", { paperSize: "A4" }, 1123, 20);
    editor.style.maxWidth = "";
    const blocks = specs.map((s) => mkEl(s.tag || "P", s.ds || {}, s.h, s.lh || 20));
    let y = 113.4;
    blocks.forEach((b, i) => {
      const top = y;
      const h = heights.get(b);
      b.getBoundingClientRect = () => ({ top, bottom: top + h, width: 602, height: h });
      b.previousElementSibling = i > 0 ? blocks[i - 1] : null;
      editor.appendChild(b);
      y += h;
    });
    const fakeDoc = {
      createElement: (tag) => mkEl(tag.toUpperCase()),
      getSelection: () => null,
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    const fakeEnv = {
      CSS: { supports: () => true },
      getComputedStyle: (el) => el === editor
        ? { paddingTop: "113.4px", paddingRight: "96px", paddingBottom: "96px", paddingLeft: "96px", getPropertyValue: () => "" }
        : { display: "block", fontSize: "13.33px", lineHeight: (el._lh || 20) + "px" },
      setTimeout: (fn) => (fn(), 0),
    };
    const pages = env.__CONSORSOFFICE_CREATE_DOC_PAGES__({ document: fakeDoc, env: fakeEnv });
    pages.attach(editor);
    pages.layoutNow();
    return { pages, blocks };
  }

  // Transitive keepNext chain: H1(keepNext, 20) + H2(keepNext, 20) + Body(60) in 50px remaining room -> all 3 move to page 2
  const chain = makeLivePages([
    { tag: "DIV", h: geo.contentHeight - 50 },
    { tag: "P", ds: { eoKeepNext: "1" }, h: 20, lh: 20 },
    { tag: "P", ds: { eoKeepNext: "1" }, h: 20, lh: 20 },
    { tag: "DIV", h: 60, lh: 20 },
  ]);
  assert.equal(chain.pages.pageOf(chain.blocks[1]), 2, "first keepNext in chain moves to page 2");
  assert.equal(chain.pages.pageOf(chain.blocks[2]), 2, "second keepNext in chain moves to page 2");
  assert.equal(chain.pages.pageOf(chain.blocks[3]), 2, "body after chain moves to page 2");

  // keepNext before an explicit page break does not needlessly push the preceding block to page 2
  const beforeBreak = makeLivePages([
    { tag: "DIV", h: geo.contentHeight - 30 },
    { tag: "P", ds: { eoKeepNext: "1" }, h: 20, lh: 20 },
    { tag: "P", ds: { eoBreak: "page" }, h: 60, lh: 20 },
  ]);
  assert.equal(beforeBreak.pages.pageOf(beforeBreak.blocks[1]), 1, "keepNext before forced page break stays on page 1");
  assert.equal(beforeBreak.pages.pageOf(beforeBreak.blocks[2]), 2, "forced break starts page 2");

  // keepLines prevents 5-line (100px) block from splitting 3+2 across page 1/2
  const keepLinesLive = makeLivePages([
    { tag: "DIV", h: geo.contentHeight - 60 },
    { tag: "P", ds: { eoKeepLines: "1" }, h: 100, lh: 20 },
  ]);
  assert.equal(keepLinesLive.pages.pageOf(keepLinesLive.blocks[1]), 2, "keepLines moves whole paragraph to page 2");
});

test("Pages mode: CSS and page-setup/page-frame defaults match Pages ISO A4 Blank specification", async () => {
  const pagesRule = ruleWithSelector(CONTENT_CSS, '#doc-editor[data-eo-doc-flavor="pages"]');
  assert.ok(pagesRule, "Pages mode editor defaults exist in content.css");
  assert.match(pagesRule.body, /--doc-line-metric:\s*1;/, "Pages uses unit line metric so explicit multiples are not double-multiplied");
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

  const pagesPrintRule = ruleWithSelector(CONTENT_CSS, '.eo-print-doc-page[data-eo-doc-flavor="pages"]');
  assert.ok(pagesPrintRule, "Pages print page inherits 11pt Helvetica Neue / 1.2 line-height");
  assert.match(pagesPrintRule.body, /--doc-line-metric:\s*1;/, "Pages print uses unit line metric");
  assert.match(pagesPrintRule.body, /font-size:\s*11pt/);
  assert.match(pagesPrintRule.body, /line-height:\s*1\.2/);

  const hwpPrintRule = ruleWithSelector(CONTENT_CSS, '.eo-print-doc-page[data-eo-doc-flavor="hwp"]');
  assert.ok(hwpPrintRule, "HWP print page preserves --doc-line-metric: 1 and line-height: 1.6");
  assert.match(hwpPrintRule.body, /--doc-line-metric:\s*1;/);
  assert.match(hwpPrintRule.body, /line-height:\s*1\.6/);

  // Verify doc-page-setup and doc-page-print runtime behavior in Pages flavor
  const h = await createWorkspaceHarness({ search: "?module=DOC&win=w-pages-pd528" });
  await flushAsyncTurns(6);
  const editor = h.document.getElementById("doc-editor");
  editor.dataset.eoDocFlavor = "pages";
  delete editor.dataset.eoPage;
  editor.style.padding = "";

  const ps = h.host.__CONSORSOFFICE_CREATE_DOC_PAGE_SETUP__({
    document: h.document,
    env: { getComputedStyle: () => ({ paddingTop: "75.6px", paddingRight: "75.6px", paddingBottom: "75.6px", paddingLeft: "75.6px" }) },
    getActiveModule: () => "DOC",
  });
  const pagesSetup = ps.current(editor);
  assert.equal(pagesSetup.top, 1134, "Pages default top = 20mm (1134 twips)");
  assert.equal(pagesSetup.bottom, 1134, "Pages default bottom = 20mm (1134 twips)");
  assert.equal(pagesSetup.left, 1134, "Pages default left = 20mm (1134 twips)");
  assert.equal(pagesSetup.right, 1134, "Pages default right = 20mm (1134 twips)");
  assert.equal(pagesSetup.header, 709, "Pages default header = 12.5mm (709 twips)");
  assert.equal(pagesSetup.footer, 850, "Pages default footer = 15mm (850 twips)");

  // Switching flavor back to DOC restores Korean Word defaults
  editor.dataset.eoDocFlavor = "";
  const docPs = h.host.__CONSORSOFFICE_CREATE_DOC_PAGE_SETUP__({
    document: h.document,
    env: { getComputedStyle: () => ({ paddingTop: "113.4px", paddingRight: "96px", paddingBottom: "96px", paddingLeft: "96px" }) },
    getActiveModule: () => "DOC",
  });
  const docSetup = docPs.current(editor);
  assert.equal(docSetup.top, 1701, "DOC default top = 30mm (1701 twips)");
  assert.equal(docSetup.left, 1440, "DOC default left = 25.4mm (1440 twips)");
  editor.dataset.eoDocFlavor = "pages";

  // Verify doc-page-print propagates data-eo-doc-flavor="pages" onto printed page boxes
  const printEnv = {};
  loadUiModule(UI("doc-page-print.js"), printEnv);
  const printPages = printEnv.__CONSORSOFFICE_DOC_PAGE_PRINT__.buildPages({
    document: h.document,
    editor,
    plan: { pageCount: 1, geo: { width: 794, height: 1123, padLeft: 75.6, padRight: 75.6, contentTop: 75.6, contentHeight: 971.8, pitch: 1133 }, units: [] },
    frame: null,
    rules: { classFor: () => "eo-paper-a4" },
    pageClass: "eo-print-page",
  });
  assert.equal(printPages.length, 1);
  assert.equal(printPages[0].dataset.eoDocFlavor, "pages");
});

test("SHEET: CSS cell inset, col-fit/row-fit 5px inset, empty 22px/72px ECMA-376 defaults, table-style padding, vertical-align bottom, and fitToCell inset align", () => {
  const env = {};
  loadUiModule(UI("sheet-utils.js"), env);
  loadUiModule(UI("sheet-numfmt.js"), env);
  loadUiModule(UI("sheet-grid-text.js"), env);
  loadUiModule(UI("sheet-col-fit.js"), env);
  loadUiModule(UI("sheet-look.js"), env);
  loadUiModule(UI("sheet-refs.js"), env);
  loadUiModule(UI("sheet-row-fit.js"), env);

  assert.equal(env.__CONSORSOFFICE_SHEET_UTILS__.CELL_INSET_PX, 5);
  assert.equal(env.__CONSORSOFFICE_SHEET_COL_FIT__.PADDING_PX, 5, "sheet-col-fit shares ECMA-376 5px horizontal inset");
  assert.deepEqual(env.__CONSORSOFFICE_SHEET_UTILS__.GRID_METRICS, { ROW_H: 22, HEAD_H: 19, ROW_HEAD_W: 28, DEFAULT_COL_W: 72 });

  // sheet-row-fit subtracts 5px (not stale 13px): 64px text fits inside 72 - 5 = 67px on 1 line (22px).
  const rf = env.__CONSORSOFFICE_CREATE_ROW_FIT__({
    rowH: () => 22,
    maxRows: 1048576,
    getSheetName: () => "S",
    getMap: () => ({ A1: { value: "12345678", style: { wrap: true } } }),
    columnWidth: () => 72,
    isRowHidden: () => false,
    isMerged: () => false,
    measure: (text, width) => Math.ceil((text.length * 8) / width),
    packRef: env.__CONSORSOFFICE_SHEET_REFS__.packRef,
  });
  rf.sync();
  assert.equal(rf.heightOf(1), 22, "64px text in 72px col (67px inner width) stays single-line");

  const cellBody = rulesFor(STYLES_CSS, [".sheet-grid td"]).map((r) => r.body).join(" ");
  assert.ok(cellBody);
  assert.match(cellBody, /padding:\s*0 2px/);
  assert.match(cellBody, /vertical-align:\s*bottom/);

  const tsRule = ruleWithSelector(STYLES_CSS, ".sheet-grid td[data-ts]");
  assert.ok(tsRule);
  assert.match(tsRule.body, /padding:\s*0 3px 1px 2px/);

  // 8-digit number (8 * 8px = 64px) fits in 72px column with 5px inset (room = 67px) without false hash marks;
  // 12-digit number (96px > 67px) still shows hash marks.
  const fit = env.__CONSORSOFFICE_SHEET_NUMFMT__.fitNumber;
  const measure8 = (t) => t.length * 8;
  assert.equal(fit("12345678", 72 - env.__CONSORSOFFICE_SHEET_UTILS__.CELL_INSET_PX, measure8), "12345678");
  assert.match(fit("123456789012", 72 - env.__CONSORSOFFICE_SHEET_UTILS__.CELL_INSET_PX, measure8), /^#+$/);
});

test("SLIDE: DrawingML insets, 1.2 line-height, object-fit fill (audio contain), aspect-aware scaling, and static cqw font scaling", async () => {
  const tbBox = ruleWithSelector(SHELL_CSS, ".slide-el--textbox");
  assert.ok(tbBox);
  assert.match(tbBox.body, /padding:\s*calc\(360cqw \/ var\(--slide-stage-w, 960\)\) calc\(720cqw \/ var\(--slide-stage-w, 960\)\)/);

  const tbStatic = ruleWithSelector(SHELL_CSS, ".slide-canvas-layer--static .slide-el--textbox");
  assert.ok(tbStatic);
  assert.match(tbStatic.body, /border-color:\s*transparent/);

  const tbText = ruleWithSelector(SHELL_CSS, ".slide-el-textbox");
  assert.ok(tbText);
  assert.match(tbText.body, /line-height:\s*1\.2/);

  const shText = ruleWithSelector(SHELL_CSS, ".slide-el-shape-text");
  assert.ok(shText);
  assert.match(shText.body, /inset:\s*calc\(360cqw \/ var\(--slide-stage-w, 960\)\) calc\(720cqw \/ var\(--slide-stage-w, 960\)\)/);
  assert.match(shText.body, /line-height:\s*1\.2/);

  const imgRule = ruleWithSelector(SHELL_CSS, ".slide-el-image");
  assert.ok(imgRule);
  assert.match(imgRule.body, /object-fit:\s*fill/);

  const audioImgRule = ruleWithSelector(SHELL_CSS, '.slide-el--image[data-media="audio"] .slide-el-image');
  assert.ok(audioImgRule);
  assert.match(audioImgRule.body, /object-fit:\s*contain/);

  const tblRule = ruleWithSelector(SHELL_CSS, ".slide-el-table");
  assert.ok(tblRule);
  assert.match(tblRule.body, /font-size:\s*calc\(1800cqw \/ var\(--slide-stage-w, 960\)\)/);

  const tblCellBody = rulesFor(SHELL_CSS, [".slide-el-table td"]).map((r) => r.body).join(" ");
  assert.ok(tblCellBody);
  assert.match(tblCellBody, /padding:\s*calc\(360cqw \/ var\(--slide-stage-w, 960\)\) calc\(720cqw \/ var\(--slide-stage-w, 960\)\)/);

  const h = await createWorkspaceHarness({ search: "?module=SLIDE&win=w-slide-pd528" });
  await flushAsyncTurns(4);
  const codec = h.host.__CONSORSOFFICE_SLIDE_CANVAS_CODEC__;
  const stage16x9 = codec.stageSizeOf("16:9", "landscape");
  const stage4x3 = codec.stageSizeOf("4:3", "landscape");
  const el = codec.normalizeSlideElement({ kind: "textbox", x: 40, y: 40, w: 300, h: 80, text: "Hi", fontSizePt: 18 }, "16:9", "t1", "landscape");

  const staticCard16 = codec.buildElementDom(h.document, el, stage16x9, { interactive: false });
  assert.equal(staticCard16.querySelector(".slide-el-textbox").style.fontSize, "1.88cqw");

  const staticCard43 = codec.buildElementDom(h.document, { ...el, fontSizePt: 16 }, stage4x3, { interactive: false });
  assert.equal(staticCard43.querySelector(".slide-el-textbox").style.fontSize, "2.22cqw");

  const interactiveCard = codec.buildElementDom(h.document, el, stage16x9, { interactive: true });
  assert.equal(interactiveCard.querySelector(".slide-el-textbox").style.fontSize, "1.88cqw", "interactive editing stage scales proportionally like static/thumbnail/show");

  const interactiveShape43 = codec.buildElementDom(h.document, { kind: "shape", x: 40, y: 40, w: 200, h: 80, shapeType: "roundRect", text: "S", fontSizePt: 16 }, stage4x3, { interactive: true });
  assert.equal(interactiveShape43.querySelector(".slide-el-shape-text").style.fontSize, "2.22cqw", "4:3 interactive shape scales to 16/720 = 2.22cqw");

  // applyStageSize & renderStaticElementsLayer set --slide-stage-w accurately for 16:9, 4:3, and portrait
  const probe = h.document.createElement("div");
  codec.applyStageSize(probe, "4:3", "landscape");
  assert.equal(probe.style.getPropertyValue("--slide-stage-w"), "720");
  codec.applyStageSize(probe, "16:9", "portrait");
  assert.equal(probe.style.getPropertyValue("--slide-stage-w"), "540");

  const staticLayer43 = codec.renderStaticElementsLayer(h.document, { elements: [el] }, "4:3", { orientation: "landscape" });
  assert.equal(staticLayer43.style.getPropertyValue("--slide-stage-w"), "720");
});
