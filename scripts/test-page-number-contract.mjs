// Page number contract across DOC/SHEET/SLIDE/HWP/Pages: number shapes (digits, roman, hangul), starting
// number and per-section restart, total-page fields, header/footer position and round trip, corrupted
// input refusal, and cross references from documents/settings to existing contract evidence (PD-881).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stripTypeScriptTypes } from "node:module";
import { readText } from "./test-support/read-text.mjs";
import { createRunHarness, p as paraSpec } from "./test-support/doc-run-harness.mjs";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule, studioItem } from "./test-support/modules.mjs";
import { checkParitySummary } from "./parity-summary-rule.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const COMMAND_DIR = path.join(REPO, "apps/hwp-studio/src/command");

async function loadTs(file) {
  const full = path.join(COMMAND_DIR, file);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "eo-page-contract-"));
  const out = path.join(dir, `${path.basename(file, ".ts")}.mjs`);
  const resolved = readText(full).replace(/from\s+['"](\.\.?\/[^'"]+\.ts)['"]/g, (_, spec) => `from ${JSON.stringify(pathToFileURL(path.resolve(path.dirname(full), spec)).href)}`);
  fs.writeFileSync(out, stripTypeScriptTypes(resolved));
  return import(pathToFileURL(out).href);
}

async function loadEngine() {
  globalThis.measureTextWidth = (_font, text) => text.length * 10;
  const mod = await import(pathToFileURL(path.join(REPO, "vendor/rhwp-core/rhwp.js")).href);
  mod.initSync({ module: fs.readFileSync(path.join(REPO, "vendor/rhwp-core/rhwp_bg.wasm")) });
  return mod;
}

function sampleHwp(engine, lines = ["첫 문단입니다", "둘째 문단입니다"]) {
  const doc = engine.HwpDocument.createEmpty();
  doc.createBlankDocument();
  doc.insertText(0, 0, 0, lines[0]);
  for (let i = 1; i < lines.length; i += 1) {
    doc.splitParagraph(0, i - 1, doc.getParagraphLength(0, i - 1));
    doc.insertText(0, i, 0, lines[i]);
  }
  return doc;
}

const svgTexts = (svg) => (svg.match(/<text[^>]*>[^<]*<\/text>/g) ?? []).map((node) => node.replace(/<[^>]*>/g, ""));
const readPosition = (doc, section = 0) => JSON.parse(doc.getPageNumberPosition(section));

test("HWP: all 17 number shapes render digits, roman and hangul; shape, start and section restart round-trip", async () => {
  const { NUMBER_FORMATS, START_NUMBER_MAX } = await loadTs("page-number-model.ts");
  const samples = Object.fromEntries(NUMBER_FORMATS);
  assert.equal(START_NUMBER_MAX, 65535);
  assert.equal(samples[0], "1, 2, 3");
  assert.equal(samples[2], "I, II, III");
  assert.equal(samples[3], "i, ii, iii");
  assert.equal(samples[8], "가, 나, 다");
  assert.equal(samples[10], "ㄱ, ㄴ, ㄷ");
  assert.equal(samples[12], "일, 이, 삼");
  assert.equal(samples[13], "一, 二, 三");
  assert.deepEqual(NUMBER_FORMATS.map(([code]) => code), Array.from({ length: 17 }, (_, i) => i));

  const engine = await loadEngine();
  const doc = sampleHwp(engine);
  for (const [format, sample] of NUMBER_FORMATS) {
    assert.equal(JSON.parse(doc.setPageNumberPosition(0, 5, format, false)).ok, true, `format ${format}`);
    const first = sample.split(",")[0].trim();
    assert.ok(svgTexts(doc.renderPageSvg(0)).includes(first), `format ${format} draws ${first}`);
    assert.deepEqual(readPosition(doc), { ok: true, exists: true, position: 5, format, dash: false });
    for (const [name, bytes] of [["hwp", doc.exportHwp()], ["hwpx", doc.exportHwpx()]]) {
      const reopened = new engine.HwpDocument(bytes);
      assert.deepEqual(readPosition(reopened), { ok: true, exists: true, position: 5, format, dash: false }, `${name} format ${format}`);
      reopened.free();
    }
  }
  doc.free();

  // Start number lives on the section (SectionDef.pageNum); a second section restarts at its own number.
  const two = sampleHwp(engine);
  assert.equal(JSON.parse(two.setPageNumberPosition(0, 5, 0, true)).ok, true);
  assert.equal(JSON.parse(two.splitSection(0, 1, 0)).ok, true);
  const def1 = JSON.parse(two.getSectionDef(1));
  assert.equal(JSON.parse(two.setSectionDef(1, JSON.stringify({ ...def1, pageNum: 3 }))).ok, true);
  assert.equal(JSON.parse(two.setPageNumberPosition(1, 5, 0, true)).ok, true);
  assert.equal(JSON.parse(two.getSectionDef(1)).pageNum, 3);
  assert.ok(svgTexts(two.renderPageSvg(0)).includes("1"));
  assert.ok(svgTexts(two.renderPageSvg(1)).includes("3"));
  for (const [name, bytes] of [["hwp", two.exportHwp()], ["hwpx", two.exportHwpx()]]) {
    const reopened = new engine.HwpDocument(bytes);
    assert.equal(reopened.getSectionCount(), 2, name);
    assert.equal(JSON.parse(reopened.getSectionDef(1)).pageNum, 3, name);
    assert.deepEqual(readPosition(reopened, 1), { ok: true, exists: true, position: 5, format: 0, dash: true }, name);
    assert.ok(svgTexts(reopened.renderPageSvg(1)).includes("3"), `${name} section 2 restarts at 3`);
    reopened.free();
  }
  two.free();
});

test("HWP: damaged start numbers, settings, sections and engine output are refused before writing", async () => {
  const model = await loadTs("page-number-model.ts");
  const { parsePageNumberStart, readPageNumber, writePageNumber, isPageNumberPosition, isPageNumberFormat, isValidPageNumberSetting } = model;
  for (const raw of ["", "  ", "0", "-1", "1.5", "5.9", "1e2", "5abc", "65536", "NaN", "Infinity"]) {
    assert.equal(parsePageNumberStart(raw), null, `refuses ${JSON.stringify(raw)}`);
  }
  assert.equal(parsePageNumberStart("1"), 1);
  assert.equal(parsePageNumberStart(" 7 "), 7);
  assert.equal(parsePageNumberStart(65535), 65535);
  assert.equal(parsePageNumberStart(0), null);
  assert.equal(isPageNumberPosition(1) && isPageNumberPosition(10), true);
  assert.equal(isPageNumberPosition(0) || isPageNumberPosition(11) || isPageNumberPosition(1.5), false);
  assert.equal(isPageNumberFormat(0) && isPageNumberFormat(16), true);
  assert.equal(isPageNumberFormat(-1) || isPageNumberFormat(17) || isPageNumberFormat("3"), false);
  assert.equal(isValidPageNumberSetting({ position: 5, format: 0, dash: false }), true);
  assert.equal(isValidPageNumberSetting({ position: 5, format: 0, dash: "yes" }), false);

  let calls = 0;
  const wasm = {
    doc: {
      getPageNumberPosition: () => JSON.stringify({ ok: true, exists: false }),
      setPageNumberPosition: () => {
        calls += 1;
        return JSON.stringify({ ok: true });
      },
    },
  };
  for (const [section, setting] of [
    [-1, { position: 5, format: 0, dash: false }],
    [1.5, { position: 5, format: 0, dash: false }],
    [0, { position: 11, format: 0, dash: false }],
    [0, { position: 5, format: 17, dash: false }],
    [0, { position: 5, format: 0, dash: "yes" }],
  ]) {
    assert.throws(() => writePageNumber(wasm, section, setting), /쪽 번호 매기기/);
  }
  assert.equal(calls, 0, "a bad setting never reaches the engine");
  wasm.doc.getPageNumberPosition = () => "not json";
  assert.throws(() => readPageNumber(wasm, 0), /쪽 번호/);
  wasm.doc.getPageNumberPosition = () => JSON.stringify({ ok: false });
  assert.throws(() => readPageNumber(wasm, 0), /쪽 번호/);
  for (const bad of [{ ok: true, exists: true, position: 11, format: 0 }, { ok: true, exists: true, position: 5, format: 17 }, { ok: true, exists: true, position: 5, format: 0, dash: "yes" }]) {
    wasm.doc.getPageNumberPosition = () => JSON.stringify(bad);
    assert.throws(() => readPageNumber(wasm, 0), /올바르지 않습니다/, JSON.stringify(bad));
  }
  const pageDialog = readText(path.join(COMMAND_DIR, "page-number.ts"));
  const newNumberDialog = readText(path.join(REPO, "apps/hwp-studio/src/ui/new-number-dialog.ts"));
  assert.match(pageDialog, /parsePageNumberStart\(this\.startInput\.value\)/);
  assert.match(newNumberDialog, /parsePageNumberStart\(this\.numInput\.value\)/);
});

test("DOC/Pages: pageStart reaches printed fallback numbers, copy fields, PAGEREF, TOC and generated page lookups", async () => {
  const h = await createRunHarness([paraSpec("첫 문단"), paraSpec("둘째 문단")]);
  const meta = h.host.__CONSORSOFFICE_SAVE_DOC_META__;
  h.editor.dataset.eoWordMeta = meta.packWordMeta({ pageStart: 5 });
  assert.equal(meta.pageStartOf(h.editor), 5);

  const frame = h.host.__CONSORSOFFICE_DOC_PAGE_FRAME__;
  const footer = h.document.createElement("section");
  footer.dataset.eoHf = "footer";
  footer.innerHTML = '<p>쪽 <span class="eo-page-field" data-eo-field="page"></span>/<span class="eo-page-field" data-eo-field="pages"></span></p>';
  h.editor.appendChild(footer);
  const copy = frame.printCopy("footer", 2, 3);
  assert.equal(copy.textContent, "쪽 6/3", "printed page field starts at 5 while the total stays 3");

  const geo = { width: 794, height: 1123, pitch: 1133, padTop: 100, padBottom: 100, padLeft: 56, padRight: 56, contentTop: 100, contentHeight: 923 };
  const pages = h.host.__CONSORSOFFICE_DOC_PAGE_PRINT__.buildPages({
    document: h.document,
    editor: h.editor,
    plan: { geo, pageCount: 3, units: [] },
    frame: null,
    rules: { classFor: () => "paper-a4" },
    pageClass: "eo-print-page",
  });
  assert.deepEqual(pages.map((page) => page.querySelector(".eo-print-pageno").textContent), ["- 5 -", "- 6 -", "- 7 -"]);

  // PAGEREF and REF \p use the displayed page number of the settings, not the physical sheet index.
  const xref = await createRunHarness([paraSpec("표적 문단")]);
  const target = xref.blocks[0].firstChild;
  const bookmark = xref.document.createElement("span");
  bookmark.dataset.eoBookmarkStart = "표적";
  xref.editor.firstChild.insertBefore(bookmark, target);
  const pageField = xref.document.createElement("span");
  pageField.dataset.eoFieldCode = "PAGEREF 표적 \\h";
  pageField.textContent = "2";
  xref.editor.firstChild.appendChild(pageField);
  xref.editor.dataset.eoWordMeta = meta.packWordMeta({ pageStart: 5 });
  xref.host.__CONSORSOFFICE_DOC_PAGES__ = { pageCount: () => 4, pageOf: () => 2 };
  const fields = xref.host.__CONSORSOFFICE_DOC_WORD_FIELDS__;
  fields.updateFields(xref.editor);
  assert.equal(pageField.textContent, "6");
  xref.host.__CONSORSOFFICE_DOC_PAGES__.pageOf = () => 1;
  xref.host.__CONSORSOFFICE_DOC_PAGES__.pageCount = () => 0;
  fields.updateFields(xref.editor);
  assert.equal(pageField.textContent, "6", "without a layout the saved result is kept");
  xref.host.__CONSORSOFFICE_DOC_PAGES__.pageCount = () => 4;
  pageField.dataset.eoFieldCode = "PAGEREF 없는책갈피 \\h";
  fields.updateFields(xref.editor);
  assert.match(pageField.textContent, /책갈피가 정의되어 있지 않습니다/, "a reference to a missing bookmark is reported, not shown as a page");

  // TOC page numbers and generated-list lookups follow the same start offset.
  const tocHarness = await createRunHarness([{ tag: "h1", children: ["개요"] }, { tag: "h2", children: ["배경"] }]);
  tocHarness.editor.dataset.eoWordMeta = meta.packWordMeta({ pageStart: 4 });
  const headings = [...tocHarness.editor.querySelectorAll("h1, h2")];
  tocHarness.host.__CONSORSOFFICE_DOC_TOC__.applyToc(tocHarness.editor, 3, null, { pages: true });
  tocHarness.host.__CONSORSOFFICE_DOC_PAGES__ = {
    isActive: () => true,
    layoutNow: () => {},
    pageCount: () => 5,
    headingPages: () => headings.map((el, i) => ({ el, level: i + 1, page: i + 1 })),
    pageOf: () => 2,
  };
  tocHarness.host.__CONSORSOFFICE_DOC_TOC__.refreshTocPages(tocHarness.editor);
  const entries = [...tocHarness.editor.querySelectorAll("nav.eo-doc-toc p[data-eo-toc]")].slice(1);
  assert.deepEqual(entries.map((entry) => entry.dataset.eoTocPage), ["4", "5"]);
  const genList = tocHarness.host.__CONSORSOFFICE_DOC_GEN_LIST__;
  assert.equal(genList.pageOf(headings[0]), 5, "generated list lookup adds the start offset");
});

test("Pages: pageStart labels thumbnails with the displayed number while keeping physical order keys", async () => {
  const h = await createRunHarness([paraSpec("첫 문단"), paraSpec("둘째 문단")]);
  h.editor.dataset.eoDocFlavor = "pages";
  h.document.defaultView.__CONSORSOFFICE_ACTIVATE_MODULE__("DOC");
  await flushAsyncTurns(10);
  const meta = h.host.__CONSORSOFFICE_SAVE_DOC_META__;
  h.editor.dataset.eoWordMeta = meta.packWordMeta({ pageStart: 5 });
  const nodes = ["첫 쪽", "둘째 쪽"].map((text) => Object.assign(h.document.createElement("div"), { className: "eo-print-page eo-print-doc-page", textContent: text }));
  h.host.__CONSORSOFFICE_OFFICE_PRINT__.buildPreview = async () => ({
    pages: nodes,
    pageSizesMm: nodes.map(() => ({ width: 210, height: 297 })),
    paperMm: { width: 210, height: 297 },
  });
  Object.assign(h.host.__CONSORSOFFICE_DOC_PAGES__, {
    pageCount: () => 2,
    currentPage: () => 1,
    blockPages: () => h.blocks.map((el, i) => ({ el, page: i + 1, endPage: i + 1 })),
  });
  h.userClick(studioItem(h.document, "view-page-thumbnails"));
  await flushAsyncTurns(10);
  const cards = [...h.document.getElementById("pages-thumbs-list").children];
  assert.deepEqual(cards.map((card) => card.dataset.page), ["1", "2"], "reorder and navigation keep physical page keys");
  assert.deepEqual(cards.map((card) => card.querySelector(".pages-thumb-num").textContent), ["5", "6"]);
  assert.deepEqual(cards.map((card) => card.getAttribute("aria-label")), ["5쪽", "6쪽"]);
});

test("pageStart and slide number settings survive save/open round-trips and damaged values fall back safely", async () => {
  const h = await createRunHarness([paraSpec("본문")]);
  const meta = h.host.__CONSORSOFFICE_SAVE_DOC_META__;
  const packed = meta.packWordMeta({ pageStart: 7 });
  assert.equal(meta.wordMetaPayload(packed).pageStart, 7);
  const opened = meta.wordMetaOfOpen({ pageStart: 7 }, "sample.pages");
  h.editor.dataset.eoWordMeta = opened;
  assert.equal(meta.pageStartOf(h.editor), 7);
  for (const bad of [0, 10000, 5.5, "5", -1, null, NaN]) {
    assert.equal(meta.readWordMeta(JSON.stringify({ pageStart: bad })).pageStart, undefined, String(bad));
    assert.equal(meta.pageStartOf({ dataset: { eoWordMeta: JSON.stringify({ pageStart: bad }) } }), 1, String(bad));
  }
  assert.deepEqual(meta.readWordMeta(JSON.stringify({ pagesNotes: { kind: "evil", format: "lowerRoman", numbering: "chapter" }, pageStart: 99999 })), {});
  assert.equal(meta.packWordMeta({ pageStart: 0 }), "", "an empty or corrupt page meta is not written back");

  // Page setup truth table: header/footer positions must stay inside the body margins and in bounds.
  const setupCore = h.host.__CONSORSOFFICE_DOC_PAGE_SETUP_CORE__;
  assert.notEqual(setupCore.violation({ width: 11906, height: 16838, left: 1440, right: 1440, top: 1000, bottom: 1440, header: 1200, footer: 800 }), null);
  assert.match(setupCore.violation({ width: 11906, height: 16838, left: 1440, right: 1440, top: 1000, bottom: 1440, header: 1200, footer: 800 }), /머리글·바닥글/);
  assert.deepEqual(setupCore.payloadOf("1,2,3"), {}, "a corrupt page setup is refused");

  // Slide start number is a positive integer (1..9999); corrupted wire values are ignored, footer numbers use it.
  const slide = await createWorkspaceHarness({ search: "?module=SLIDE&win=w-pn-contract-slide" });
  await flushAsyncTurns(10);
  const ext = slide.host.__CONSORSOFFICE_SLIDE_EXT__;
  assert.equal(ext.deckFields({ numberStart: 5 }).numberStart, 5);
  for (const bad of [0, 1, 10000, 5.5, "5", null, NaN]) {
    assert.equal(ext.deckFields({ numberStart: bad }).numberStart, undefined, String(bad));
  }
  assert.deepEqual(ext.footerParts({ numberStart: 5, footer: { number: true } }, 0), [["number", "5"]]);
  assert.deepEqual(ext.footerParts({ numberStart: 9999, footer: { number: true } }, 1), [["number", "10000"]]);
  assert.deepEqual(ext.footerParts({ numberStart: 50000, footer: { number: true } }, 2), [["number", "3"]]);
});

test("SHEET: page setup keeps the header/footer margins and rejects corrupted bounds", async () => {
  const h = await createWorkspaceHarness({ search: "?module=SHEET&win=w-pn-contract-sheet" });
  await flushAsyncTurns(10);
  switchModule(h.document, "SHEET");
  await flushAsyncTurns(10);
  const core = h.host.__CONSORSOFFICE_SHEET_PAGE_CORE__;
  const original = { margins: { left: 733, right: 700, top: 750, bottom: 750, header: 250, footer: 350 }, landscape: true };
  const fields = core.toFields(original);
  assert.deepEqual(fields.margins, { top: 19.1, bottom: 19.1, left: 18.6, right: 17.8, header: 6.4, footer: 8.9 });
  const round = core.fromFields(fields, original).page;
  assert.deepEqual(round.margins, original.margins);
  for (const bad of [
    { ...fields, margins: { ...fields.margins, header: -1 } },
    { ...fields, margins: { ...fields.margins, footer: 558.9 } },
    { ...fields, percent: 9 },
    { ...fields, percent: 12.5 },
  ]) {
    assert.ok(core.fromFields(bad, original).error, JSON.stringify(bad));
  }
  assert.deepEqual(core.paperMm({ paper: 8, landscape: true }), { width: 420, height: 297 });
});

test("page number contract evidence and settings cross-reference existing files, rows and policy decisions", () => {
  const parity = Object.fromEntries(["doc", "sheet", "slide", "hwp", "pages"].map((file) => [file, readText(path.join(REPO, `docs/parity/${file}.md`))]));
  const row = (file, prefix) => parity[file].split(/\r?\n/).find((line) => line.startsWith(prefix));
  for (const [file, prefix] of [
    ["hwp", "| 쪽 | 쪽 번호 매기기 |"],
    ["hwp", "| 쪽 | 새 번호로 시작 |"],
    ["doc", "| 삽입 ▸ 머리글/바닥글 | 페이지 번호 |"],
    ["pages", "| 삽입 | 페이지 번호 |"],
    ["sheet", "| 삽입 ▸ 텍스트 | 머리글/바닥글 |"],
    ["slide", "| 삽입 ▸ 텍스트 | 머리글 및 바닥글 |"],
  ]) {
    const line = row(file, prefix);
    assert.ok(line, `${file} parity row: ${prefix}`);
    assert.equal(line.split("|")[4].trim(), "같음", `${file} ${prefix} is implemented`);
    if (file !== "sheet") assert.ok(/PD-\d+/.test(line), `${file} ${prefix} cites a policy decision`);
  }
  for (const rel of [
    "apps/hwp-studio/src/command/page-number.ts",
    "apps/hwp-studio/src/command/page-number-model.ts",
    "apps/hwp-studio/src/ui/new-number-dialog.ts",
    "crates/consorsoffice-app/ui/doc-page-frame.js",
    "crates/consorsoffice-app/ui/doc-page-print.js",
    "crates/consorsoffice-app/ui/doc-page-setup.js",
    "crates/consorsoffice-app/ui/pages-thumbs.js",
    "crates/consorsoffice-app/ui/pages-toc-sidebar.js",
    "crates/consorsoffice-app/ui/slide-page.js",
    "crates/consorsoffice-app/ui/slide-handout.js",
    "crates/consorsoffice-app/ui/sheet-page.js",
    "scripts/test-hwp-page-number.mjs",
    "scripts/test-page-number-contract.mjs",
  ]) {
    assert.ok(fs.existsSync(path.join(REPO, rel)), `referenced source exists: ${rel}`);
  }
  const decisions = readText(path.join(REPO, "docs/policy-decisions.md"));
  assert.match(decisions, /## PD-881:/);
  assert.match(decisions, /page-number-contract/);
  assert.deepEqual(checkParitySummary(REPO), []);
});
