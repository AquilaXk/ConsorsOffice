#!/usr/bin/env node
/**
 * Automated rendering fidelity measurement & screenshot harness in real WebKit.
 *
 * Loads the versioned fixture suite (`fixtures/rendering-fidelity/`) into ConsorsOffice's real
 * WebUI served by `consorsoffice-app --serve`, measures layout/typography/table/image/pagination
 * metrics directly from WebKit DOM/CSSOM/Range APIs, compares against official specification
 * baselines in `fixtures/rendering-fidelity/manifest.json`, and captures PNG screenshots.
 *
 * Usage:
 *   EO_PW_DIR=... PLAYWRIGHT_BROWSERS_PATH=... node scripts/measure-rendering-fidelity.mjs \
 *     [--phase before|after] [--shots-dir .scratch/shots] [--out .scratch/fidelity-before.json] [--strict]
 */
import fs from "node:fs";
import path from "node:path";
import { findEngine, loadPlaywright, REPO, sleep, startEngine } from "./webkit-dom/support.mjs";

const FIXTURE_DIR = path.join(REPO, "fixtures/rendering-fidelity");

function parseArgs(argv) {
  const opts = { phase: "", shotsDir: "", out: "", strict: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--phase") opts.phase = argv[++i] || "";
    else if (a === "--shots-dir") opts.shotsDir = argv[++i] || "";
    else if (a === "--out") opts.out = argv[++i] || "";
    else if (a === "--strict") opts.strict = true;
  }
  return opts;
}

const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, rel), "utf8"));
const round2 = (v) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v * 100) / 100 : v);

function evaluateMetric(spec, actual) {
  if (spec.unit === "enum" || spec.unit === "bool") {
    const pass = actual === spec.target;
    return { ...spec, actual, error: pass ? 0 : 1, pass };
  }
  const num = Number(actual);
  if (!Number.isFinite(num)) return { ...spec, actual, error: null, pass: false };
  const err = round2(num - spec.target);
  const pass = Math.abs(err) <= spec.tolerance + 1e-9;
  return { ...spec, actual: round2(num), error: err, pass };
}

async function measureDocAndPages(page, baseUrl, docFix, pagesFix, shotPath) {
  const results = {};

  // ---- DOC ----
  await page.goto(`${baseUrl}/?module=DOC&win=fidelity-doc`);
  await page.waitForSelector("#doc-editor");
  await sleep(250);

  const docData = await page.evaluate((fix) => {
    const editor = document.getElementById("doc-editor");
    const fod = window.__CONSORSOFFICE_FILE_OPEN_DOC__;
    const utils = window.__CONSORSOFFICE_SHEET_UTILS__;
    const notesWire = window.__CONSORSOFFICE_DOC_NOTES_WIRE__;
    const colsApi = window.__CONSORSOFFICE_DOC_WORD_COLUMNS__;
    const pagesCore = window.__CONSORSOFFICE_DOC_PAGES_CORE__;

    const specs = [
      ...fod.buildEditorNodes(fix.blocks),
      ...(notesWire?.annotationSectionSpecs ? notesWire.annotationSectionSpecs(fix) : []),
      ...fod.pageFrameNodes(fix),
    ];
    utils.restoreDomChildren(editor, specs, document);

    // Build footnote section if notesWire was not populated directly
    if (!editor.querySelector("section.eo-doc-notes") && Array.isArray(fix.footnotes) && fix.footnotes.length > 0) {
      const sec = document.createElement("section");
      sec.className = "eo-doc-notes eo-doc-footnote";
      sec.dataset.eoNotes = "footnote";
      for (const fn of fix.footnotes) {
        const item = document.createElement("div");
        item.className = "eo-doc-note-item";
        const num = document.createElement("span");
        num.className = "eo-doc-note-num";
        num.textContent = fn.id + ")";
        const body = document.createElement("p");
        body.className = "eo-doc-note-body";
        body.textContent = fn.text;
        item.append(num, body);
        sec.appendChild(item);
      }
      editor.appendChild(sec);
    }

    // Measure real per-section 2-column paragraph rendered from doc-sample.json
    colsApi?.sync?.(editor);
    const colPara = editor.querySelector("[data-eo-cols]");
    const colCs = colPara ? getComputedStyle(colPara) : null;
    const colCount = colCs ? Number.parseInt(colCs.columnCount, 10) : NaN;
    const colGapPx = colCs ? Number.parseFloat(colCs.columnGap) : NaN;

    const edCs = getComputedStyle(editor);
    const edRect = editor.getBoundingClientRect();
    const paras = Array.from(editor.querySelectorAll(":scope > p"));
    const pDefault = paras[0];
    const pSingle = paras[1];
    const pExact = paras[2];
    const tbl = editor.querySelector("table.doc-inline-table");
    const firstTd = tbl?.querySelector("td");
    const img = editor.querySelector("img.doc-inline-image");
    const fnSec = editor.querySelector("section.eo-doc-notes");
    const fnBody = fnSec?.querySelector(".eo-doc-note-body");

    const pDefCs = pDefault ? getComputedStyle(pDefault) : null;
    const pSingleCs = pSingle ? getComputedStyle(pSingle) : null;
    const pExactCs = pExact ? getComputedStyle(pExact) : null;
    const tdCs = firstTd ? getComputedStyle(firstTd) : null;
    const fnBeforeCs = fnSec ? getComputedStyle(fnSec, "::before") : null;
    const fnBodyCs = fnBody ? getComputedStyle(fnBody) : null;

    // Verify Calibri docDefaults font updates --doc-line-metric (1.2207) dynamically
    const docFontDefaults = window.__CONSORSOFFICE_DOC_FONT_DEFAULTS__;
    const prevFont = editor.style.fontFamily;
    const prevSize = editor.style.fontSize;
    const prevDefaults = editor.dataset.eoDefaults;
    const prevMetric = editor.style.getPropertyValue("--doc-line-metric");
    docFontDefaults?.setDefaults?.(editor, { font: "Calibri", eastFont: "Calibri", sizeHalfPt: 20 });
    const calibriLineHeight = pDefault ? Number.parseFloat(getComputedStyle(pDefault).lineHeight) : NaN;
    editor.style.fontFamily = prevFont;
    editor.style.fontSize = prevSize;
    if (prevDefaults) editor.dataset.eoDefaults = prevDefaults;
    else delete editor.dataset.eoDefaults;
    if (prevMetric) editor.style.setProperty("--doc-line-metric", prevMetric);
    else editor.style.removeProperty("--doc-line-metric");

    // Test pagination keepNext / keepLines through doc-pages-core + doc-pages style extraction
    // Place two blocks near page bottom: block A (keepNext=true, h=20) + block B (h=60) in room=40px.
    const geo = pagesCore.pageGeometry({ paper: "A4", padding: { top: 113.4, right: 96, bottom: 96, left: 96 } });
    // Also verify whether real doc-pages reads data-eo-keep-next / data-eo-keep-lines
    const testKeepNext = document.createElement("p");
    testKeepNext.dataset.eoKeepNext = "1";
    testKeepNext.textContent = "keepNext test";
    const testKeepLines = document.createElement("p");
    testKeepLines.dataset.eoKeepLines = "1";
    testKeepLines.textContent = "keepLines line 1\nkeepLines line 2\nkeepLines line 3\nkeepLines line 4";
    // Check live doc-pages engine by creating a synthetic page-bottom situation on a scratch check
    const docPagesApi = window.__CONSORSOFFICE_DOC_PAGES__;
    let keepNextMoved = false;
    let keepNextChainMoved = false;
    let keepLinesUnsplit = false;
    if (docPagesApi) {
      // Measure real pagination with a temporary spacer block pushing keepNext & keepLines across bottom of page 1
      const probe = document.createElement("div");
      probe.style.height = Math.round(geo.contentHeight - 30) + "px";
      const kn = document.createElement("p");
      kn.dataset.eoKeepNext = "1";
      kn.textContent = "KeepWithNext paragraph";
      const knFollow = document.createElement("div");
      knFollow.style.height = "60px";
      knFollow.textContent = "Following tall block";

      const origNodes = Array.from(editor.childNodes);
      const keepLayer = editor.querySelector(":scope > footer.doc-page-layer");
      for (const n of origNodes) if (n !== keepLayer) n.remove();
      editor.insertBefore(probe, keepLayer || null);
      editor.insertBefore(kn, keepLayer || null);
      editor.insertBefore(knFollow, keepLayer || null);
      docPagesApi.layoutNow?.();
      keepNextMoved = docPagesApi.pageOf(kn) === 2 && docPagesApi.pageOf(knFollow) === 2;

      // Test transitive keepNext chain: H1(keepNext, 20px) + H2(keepNext, 20px) + Body(60px) in 50px room -> all 3 move to page 2
      probe.style.height = Math.round(geo.contentHeight - 50) + "px";
      kn.remove();
      knFollow.remove();
      const ch1 = document.createElement("p");
      ch1.dataset.eoKeepNext = "1";
      ch1.style.margin = "0";
      ch1.style.lineHeight = "20px";
      ch1.textContent = "Chain heading 1";
      const ch2 = document.createElement("p");
      ch2.dataset.eoKeepNext = "1";
      ch2.style.margin = "0";
      ch2.style.lineHeight = "20px";
      ch2.textContent = "Chain heading 2";
      const chBody = document.createElement("div");
      chBody.style.height = "60px";
      chBody.textContent = "Chain body";
      editor.insertBefore(ch1, keepLayer || null);
      editor.insertBefore(ch2, keepLayer || null);
      editor.insertBefore(chBody, keepLayer || null);
      docPagesApi.layoutNow?.();
      keepNextChainMoved = docPagesApi.pageOf(ch1) === 2 && docPagesApi.pageOf(ch2) === 2 && docPagesApi.pageOf(chBody) === 2;
      ch1.remove();
      ch2.remove();
      chBody.remove();

      // Now test keepLines: 5 lines (100px) starting with 60px room left on page 1 (3+2 split would satisfy orphan/widow, so only keepLines prevents split)
      probe.style.height = Math.round(geo.contentHeight - 60) + "px";
      const kl = document.createElement("p");
      kl.dataset.eoKeepLines = "1";
      kl.style.lineHeight = "20px";
      kl.textContent = "Line 1\nLine 2\nLine 3\nLine 4\nLine 5";
      editor.insertBefore(kl, keepLayer || null);
      docPagesApi.layoutNow?.();
      keepLinesUnsplit = docPagesApi.pageOf(kl) === 2 && !kl.style.getPropertyValue("--pg-shape");

      // Restore fixture DOM for visual capture
      probe.remove();
      kl.remove();
      for (const n of origNodes) if (n !== keepLayer) editor.insertBefore(n, keepLayer || null);
      docPagesApi.layoutNow?.();
    }

    return {
      "doc.paper.width": edRect.width,
      "doc.margin.top": Number.parseFloat(edCs.paddingTop),
      "doc.margin.left": Number.parseFloat(edCs.paddingLeft),
      "doc.body.fontSize": Number.parseFloat(edCs.fontSize),
      "doc.body.defaultLineHeight": pDefCs ? Number.parseFloat(pDefCs.lineHeight) : NaN,
      "doc.body.calibriLineHeight": calibriLineHeight,
      "doc.para.spaceAfter": pDefCs ? Number.parseFloat(pDefCs.marginBottom) : NaN,
      "doc.para.exactLineHeight": pExactCs ? Number.parseFloat(pExactCs.lineHeight) : NaN,
      "doc.para.singleLineHeight": pSingleCs ? Number.parseFloat(pSingleCs.lineHeight) : NaN,
      "doc.table.cellPaddingY": tdCs ? Number.parseFloat(tdCs.paddingTop) : NaN,
      "doc.table.cellPaddingX": tdCs ? Number.parseFloat(tdCs.paddingLeft) : NaN,
      "doc.table.cellFontSize": tdCs ? Number.parseFloat(tdCs.fontSize) : NaN,
      "doc.table.cellVerticalAlign": tdCs ? tdCs.verticalAlign : "",
      "doc.table.col0Width": firstTd ? firstTd.getBoundingClientRect().width : NaN,
      "doc.image.width": img ? img.getBoundingClientRect().width : NaN,
      "doc.columns.count": colCount,
      "doc.columns.gap": colGapPx,
      "doc.footnote.separatorWidth": fnBeforeCs ? Number.parseFloat(fnBeforeCs.width) : NaN,
      "doc.footnote.fontSize": fnBodyCs ? Number.parseFloat(fnBodyCs.fontSize) : NaN,
      "doc.pagination.keepNextMoved": keepNextMoved,
      "doc.pagination.keepNextChainMoved": keepNextChainMoved,
      "doc.pagination.keepLinesUnsplit": keepLinesUnsplit,
    };
  }, docFix);
  Object.assign(results, docData);
  if (shotPath) await page.screenshot({ path: shotPath("doc") });

  // ---- Pages ----
  await page.goto(`${baseUrl}/?module=DOC&win=fidelity-pages`);
  await page.waitForSelector("#doc-editor");
  await sleep(250);

  const pagesData = await page.evaluate((fix) => {
    const app = document.getElementById("app");
    const editor = document.getElementById("doc-editor");
    const fod = window.__CONSORSOFFICE_FILE_OPEN_DOC__;
    const utils = window.__CONSORSOFFICE_SHEET_UTILS__;

    editor.dataset.eoDocFlavor = "pages";
    if (app) app.dataset.docFlavor = "pages";
    // Clear any inline overrides so Pages CSS defaults are measured faithfully
    editor.style.padding = "";
    editor.style.fontSize = "";
    editor.style.fontFamily = "";
    delete editor.dataset.eoPage;

    const notesWire = window.__CONSORSOFFICE_DOC_NOTES_WIRE__;
    const specs = [
      ...fod.buildEditorNodes(fix.blocks),
      ...(notesWire?.annotationSectionSpecs ? notesWire.annotationSectionSpecs(fix) : []),
      ...fod.pageFrameNodes(fix),
    ];
    utils.restoreDomChildren(editor, specs, document);
    editor.dispatchEvent(new Event("input", { bubbles: true }));
    window.__CONSORSOFFICE_DOC_PAGES__?.layoutNow?.();

    const edCs = getComputedStyle(editor);
    const firstP = editor.querySelector(":scope > p");
    const pCs = firstP ? getComputedStyle(firstP) : null;
    const td = editor.querySelector("table.doc-inline-table td");
    const tdCs = td ? getComputedStyle(td) : null;

    return {
      "pages.margin.top": Number.parseFloat(edCs.paddingTop),
      "pages.margin.left": Number.parseFloat(edCs.paddingLeft),
      "pages.body.fontSize": Number.parseFloat(edCs.fontSize),
      "pages.body.lineHeight": pCs ? Number.parseFloat(pCs.lineHeight) : NaN,
      "pages.para.spaceAfter": pCs ? Number.parseFloat(pCs.marginBottom) : NaN,
      "pages.table.cellPadding": tdCs ? Number.parseFloat(tdCs.paddingTop) : NaN,
      "pages.table.cellFontSize": tdCs ? Number.parseFloat(tdCs.fontSize) : NaN,
    };
  }, pagesFix);
  Object.assign(results, pagesData);
  if (shotPath) await page.screenshot({ path: shotPath("pages") });

  return results;
}

async function measureSheet(page, baseUrl, sheetFix, shotPath) {
  await page.goto(`${baseUrl}/?module=SHEET&win=fidelity-sheet`);
  await page.waitForSelector("#pane-sheet td[data-cell]");
  await sleep(250);

  const sheetData = await page.evaluate(async (fix) => {
    const api = window.__CONSORSOFFICE_WORKSPACE_API__;
    const colFit = window.__CONSORSOFFICE_SHEET_COL_FIT__;
    const createRowFit = window.__CONSORSOFFICE_CREATE_ROW_FIT__;
    const sheetRefs = window.__CONSORSOFFICE_SHEET_REFS__;

    // Measure empty/new sheet default row height & column width BEFORE opening sample XLSX
    const emptyTdA1 = document.querySelector('#pane-sheet td[data-cell="A1"]');
    const emptyRowHeight = emptyTdA1 ? emptyTdA1.closest("tr").getBoundingClientRect().height : NaN;
    const emptyColWidth = emptyTdA1 ? emptyTdA1.getBoundingClientRect().width : NaN;

    // Verify sheet-row-fit uses 5px horizontal inset (width = 72 - 5 = 67px fits 64px text on 1 line, whereas 72 - 13 = 59px would wrap to 2 lines)
    let rowFitWrapInsetMatch = false;
    if (createRowFit && sheetRefs) {
      const probeFit = createRowFit({
        rowH: () => 22,
        maxRows: 1048576,
        getSheetName: () => "Probe",
        getMap: () => ({ A1: { value: "12345678", style: { wrap: true } } }),
        columnWidth: () => 72,
        isRowHidden: () => false,
        isMerged: () => false,
        measure: (text, width) => Math.ceil((text.length * 8) / width),
        packRef: sheetRefs.packRef,
      });
      probeFit.sync();
      rowFitWrapInsetMatch = probeFit.heightOf(1) === 22;
    }

    // Open a real XLSX produced by the Rust engine with explicit defaultRowHeight, rowHeights, defaultFont, cells
    const resp = await fetch("/api/ipc", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-ConsorsOffice-Ipc": "1" },
      body: JSON.stringify({
        command: "convert_document_format",
        payload: JSON.stringify({
          sourceFormat: "xlsx",
          targetFormat: "xlsx",
          title: "sheet-fidelity-sample",
          forSave: true,
          defaultFont: fix.defaultFont,
          sheets: fix.sheets.map((s) => ({
            name: s.name,
            ...(s.defaultColWidth ? { defaultColWidth: s.defaultColWidth } : {}),
            ...(Array.isArray(s.numFmts) && s.numFmts.length ? { numFmts: s.numFmts } : {}),
            defaultRowHeight: [fix.defaultRowHeightPt],
            rowHeights: s.rowHeights,
            ...(Array.isArray(s.tables) && s.tables.length ? { tables: s.tables } : {}),
            cells: s.cells.map(({ ref, raw, style }) => ({ ref, raw, ...(style ? { style } : {}) })),
          })),
        }),
      }),
    });
    const res = await resp.json();
    if (!res.convertedBase64) throw new Error("xlsx convert failed: " + JSON.stringify(res));
    const bin = Uint8Array.from(atob(res.convertedBase64), (c) => c.charCodeAt(0));
    const origConfirm = window.confirm;
    window.confirm = () => true;
    try {
      await api.openDocumentFromBytes(fix.name, bin);
    } finally {
      window.confirm = origConfirm;
    }
    await new Promise((r) => setTimeout(r, 350));

    const tdA2 = document.querySelector('#pane-sheet td[data-cell="A2"]');
    const tdB2 = document.querySelector('#pane-sheet td[data-cell="B2"]');
    const tdB3 = document.querySelector('#pane-sheet td[data-cell="B3"]');
    const tdC4 = document.querySelector('#pane-sheet td[data-cell="C4"]');
    const tdTable = document.querySelector('#pane-sheet td[data-cell="A6"][data-ts]');

    const csA2 = tdA2 ? getComputedStyle(tdA2) : null;
    const csC4 = tdC4 ? getComputedStyle(tdC4) : null;
    const csTable = tdTable ? getComputedStyle(tdTable) : null;
    const cssInset = csA2
      ? Number.parseFloat(csA2.paddingLeft) + Number.parseFloat(csA2.paddingRight) + Number.parseFloat(csA2.borderRightWidth)
      : NaN;
    const tsPadDelta = csA2 && csTable ? Number.parseFloat(csTable.paddingLeft) - Number.parseFloat(csA2.paddingLeft) : NaN;
    const row2H = tdA2 ? tdA2.closest("tr").getBoundingClientRect().height : NaN;
    const colBWidth = tdB2 ? tdB2.getBoundingClientRect().width : NaN;
    const noFalseHash = tdB2 ? tdB2.textContent === "12345678" : false;
    const commaFormatted = tdB3 ? tdB3.textContent === "123,456" : false;

    return {
      "sheet.cell.paddingInset": cssInset,
      "sheet.colFit.paddingInset": colFit ? colFit.PADDING_PX : NaN,
      "sheet.rowFit.wrapInsetMatch": rowFitWrapInsetMatch,
      "sheet.empty.defaultRowHeight": emptyRowHeight,
      "sheet.empty.defaultColWidth": emptyColWidth,
      "sheet.tableCell.paddingMatch": Math.abs(tsPadDelta),
      "sheet.cell.verticalAlign": csA2 ? csA2.verticalAlign : "",
      "sheet.row.explicitHeight30pt": row2H,
      "sheet.col.defaultWidthOpened": colBWidth,
      "sheet.numfmt.noFalseHash": noFalseHash,
      "sheet.numfmt.commaFormatted": commaFormatted,
      "sheet.cell.wrapApplied": csC4 ? csC4.whiteSpace : "",
    };
  }, sheetFix);

  if (shotPath) await page.screenshot({ path: shotPath("sheet") });
  return sheetData;
}

async function measureSlide(page, baseUrl, slideFix, shotPath) {
  await page.goto(`${baseUrl}/?module=SLIDE&win=fidelity-slide`);
  await page.waitForSelector("#slide-thumb-list .slide-thumb");
  await sleep(250);

  const slideData = await page.evaluate(async (fix) => {
    const canvas = window.__CONSORSOFFICE_SLIDE_CANVAS__;
    const codec = window.__CONSORSOFFICE_SLIDE_CANVAS_CODEC__;
    const stage = document.querySelector(".slide-stage");

    // Clear existing elements and populate fixture elements on slide 1 (triggering real thumbnail refresh)
    for (const el of [...(canvas?.getElements?.() || [])]) canvas.deleteElement?.(el.id);
    const slide = fix.slides[0];
    for (const el of slide.elements) canvas?.addElement?.(el, { recordUndo: false });
    canvas?.clearSelection?.();
    // Wait for the real left thumbnail rail to paint the updated slide elements
    for (let i = 0; i < 20; i += 1) {
      if (document.querySelector('#slide-thumb-list .slide-thumb-preview .slide-canvas-layer--static .slide-el[data-kind="textbox"]')) break;
      await new Promise((r) => setTimeout(r, 50));
    }

    const stageRect = stage.getBoundingClientRect();
    const tbCard = document.querySelector('#slide-canvas-layer .slide-el[data-kind="textbox"]');
    const tbNode = tbCard?.querySelector(".slide-el-textbox");
    const shapeNode = document.querySelector('#slide-canvas-layer .slide-el[data-kind="shape"] .slide-el-shape-text');
    const tblCell = document.querySelector('#slide-canvas-layer .slide-el-table td');
    const imgNode = document.querySelector('#slide-canvas-layer .slide-el-image');

    const tbCardCs = tbCard ? getComputedStyle(tbCard) : null;
    const tbNodeCs = tbNode ? getComputedStyle(tbNode) : null;
    const shapeNodeCs = shapeNode ? getComputedStyle(shapeNode) : null;
    const tblCellCs = tblCell ? getComputedStyle(tblCell) : null;
    const imgCs = imgNode ? getComputedStyle(imgNode) : null;

    const interactiveTbFontPct = tbNodeCs && stageRect.width > 0
      ? (Number.parseFloat(tbNodeCs.fontSize) / stageRect.width) * 100
      : NaN;
    const interactiveShapeFontPct = shapeNodeCs && stageRect.width > 0
      ? (Number.parseFloat(shapeNodeCs.fontSize) / stageRect.width) * 100
      : NaN;

    const tbLhRatio = tbNodeCs
      ? Number.parseFloat(tbNodeCs.lineHeight) / Number.parseFloat(tbNodeCs.fontSize)
      : NaN;

    // Measure the REAL left thumbnail rail static layer (no synthetic offscreen copy)
    const realThumb = document.querySelector("#slide-thumb-list .slide-thumb-preview");
    const staticTbCard = realThumb?.querySelector('.slide-canvas-layer--static .slide-el[data-kind="textbox"]');
    const staticTbNode = staticTbCard?.querySelector(".slide-el-textbox");
    const staticTbCardCs = staticTbCard ? getComputedStyle(staticTbCard) : null;
    const staticTbNodeCs = staticTbNode ? getComputedStyle(staticTbNode) : null;
    const thumbWidth = realThumb ? realThumb.getBoundingClientRect().width : NaN;
    const staticFontPct = staticTbNodeCs && thumbWidth > 0
      ? (Number.parseFloat(staticTbNodeCs.fontSize) / thumbWidth) * 100
      : NaN;
    const staticBorderColor = staticTbCardCs ? staticTbCardCs.borderTopColor : "";
    const staticBorderless = staticBorderColor === "rgba(0, 0, 0, 0)" || staticBorderColor === "transparent";

    // Also verify 4:3 (720pt) aspect-accurate scaling via renderStaticElementsLayer
    const probe43 = document.createElement("div");
    probe43.className = "slide-thumb-preview";
    probe43.style.position = "fixed";
    probe43.style.left = "-9999px";
    probe43.style.width = "360px";
    codec.applyStageSize(probe43, "4:3", "landscape");
    const layer43 = codec.renderStaticElementsLayer(document, { elements: canvas.getElements() }, "4:3", { orientation: "landscape" });
    probe43.appendChild(layer43);
    document.body.appendChild(probe43);
    const w43 = probe43.getBoundingClientRect().width;
    const tb43Cs = getComputedStyle(layer43.querySelector('.slide-el[data-kind="textbox"]'));
    const tbl43Cs = getComputedStyle(layer43.querySelector(".slide-el-table"));
    const inset43X = w43 > 0 ? (Number.parseFloat(tb43Cs.paddingLeft) / w43) * 100 : NaN;
    const tableFont43Pct = w43 > 0 ? (Number.parseFloat(tbl43Cs.fontSize) / w43) * 100 : NaN;
    probe43.remove();

    return {
      "slide.stage.ratio16x9": stageRect.width / stageRect.height,
      "slide.textbox.lineHeight": tbLhRatio,
      "slide.textbox.insetX": tbCardCs && stageRect.width > 0 ? (Number.parseFloat(tbCardCs.paddingLeft) / stageRect.width) * 100 : NaN,
      "slide.textbox.insetY": tbCardCs && stageRect.width > 0 ? (Number.parseFloat(tbCardCs.paddingTop) / stageRect.width) * 100 : NaN,
      "slide.interactive.textboxFontScale": interactiveTbFontPct,
      "slide.interactive.shapeFontScale": interactiveShapeFontPct,
      "slide.static.textboxFontScale": staticFontPct,
      "slide.static.textboxBorderless": staticBorderless,
      "slide.table.cellInsetX": tblCellCs && stageRect.width > 0 ? (Number.parseFloat(tblCellCs.paddingLeft) / stageRect.width) * 100 : NaN,
      "slide.table.cellInsetY": tblCellCs && stageRect.width > 0 ? (Number.parseFloat(tblCellCs.paddingTop) / stageRect.width) * 100 : NaN,
      "slide.image.objectFit": imgCs ? imgCs.objectFit : "",
      "slide.aspect4x3.insetX": inset43X,
      "slide.aspect4x3.tableFontScale": tableFont43Pct,
    };
  }, slideFix);

  if (shotPath) await page.screenshot({ path: shotPath("slide") });
  return slideData;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const manifest = readJson("manifest.json");
  const docFix = readJson(manifest.fixtures.doc);
  const pagesFix = readJson(manifest.fixtures.pages);
  const sheetFix = readJson(manifest.fixtures.sheet);
  const slideFix = readJson(manifest.fixtures.slide);

  if (opts.shotsDir) fs.mkdirSync(opts.shotsDir, { recursive: true });
  const shotPath = opts.shotsDir
    ? (mod) => path.join(opts.shotsDir, `${opts.phase ? opts.phase + "-" : ""}${mod}.png`)
    : null;

  const playwright = loadPlaywright();
  const engine = await startEngine(findEngine());
  const baseUrl = `http://127.0.0.1:${engine.port}`;
  let browser;
  try {
    browser = await playwright.webkit.launch();
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();

    const measured = {
      ...(await measureDocAndPages(page, baseUrl, docFix, pagesFix, shotPath)),
      ...(await measureSheet(page, baseUrl, sheetFix, shotPath)),
      ...(await measureSlide(page, baseUrl, slideFix, shotPath)),
    };

    const rows = manifest.metrics.map((m) => evaluateMetric(m, measured[m.id]));
    const passed = rows.filter((r) => r.pass).length;
    const failed = rows.length - passed;

    console.log(`\nRendering Fidelity Measurement (fixture v${manifest.version}, phase=${opts.phase || "run"}): ${passed}/${rows.length} within tolerance (${failed} drifted)\n`);
    console.log("| Module | Metric ID | Basis | Target | Actual | Error | Tol | Pass |");
    console.log("| :--- | :--- | :--- | ---: | ---: | ---: | ---: | :---: |");
    for (const r of rows) {
      console.log(`| ${r.module} | ${r.id} | ${r.basis} | ${r.target} ${r.unit} | ${r.actual} ${r.unit} | ${r.error} | ±${r.tolerance} | ${r.pass ? "PASS" : "FAIL"} |`);
    }

    if (opts.out) {
      fs.mkdirSync(path.dirname(opts.out), { recursive: true });
      fs.writeFileSync(opts.out, JSON.stringify({ version: manifest.version, phase: opts.phase, passed, failed, total: rows.length, rows }, null, 2) + "\n");
    }

    if (opts.strict && failed > 0) process.exitCode = 1;
  } finally {
    await browser?.close();
    await engine.stop();
  }
}

await main();
