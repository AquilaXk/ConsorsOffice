import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";
import { readText } from "./test-support/read-text.mjs";
import {
  boxInsetViolations,
  boxWidthViolations,
  comboCaretViolations,
  labelGapViolations,
  stepperGeometryViolations,
  stepperGlyphViolations,
} from "./design-guard.mjs";
import { designDocViolations, readTokenMap, tokenPx } from "./design-tokens.mjs";
import { KNOWN_VACANT_PD_NUMBERS } from "./policy-decisions-contract.mjs";

// PD-1091: DOC page setup complete bundle — shared title-bar dialog-help `?`,
// 문자 수/줄 수 tab 1:1 Korean reference fixes (단 개수(C): enabled, 한 페이지당(R):, 글꼴 설정(F)…,
// section divider rules, Alt access keys), 그리드 설정 sub-dialog with spacing/origin/display/every-N
// persisted through eoWordMeta/pageSetup/DOCX word/settings.xml, vertical preview + inheritance + PDF layout.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI = (name) => readText(path.join(REPO, "crates/consorsoffice-app/ui", name));
const TOKENS = UI("tokens.css");
const SHELL = UI("shell.css");
const HOME = UI("home.css");
const CONTENT = UI("content.css");
const HTML = UI("index.html");
const ICONS = UI("icons.js");
const PAGE_SETUP_JS = UI("doc-page-setup.js");
const SAVE_META_JS = UI("save-payload-doc-meta.js");
const WORD_LAYOUT_JS = UI("doc-word-layout.js");
const DOC_PAGES_JS = UI("doc-pages.js");
const DESIGN_SYSTEM = readText(path.join(REPO, "docs/design-system.md"));
const OFFICE_PARITY = readText(path.join(REPO, "docs/office-parity.md"));
const DOC_PARITY = readText(path.join(REPO, "docs/parity/doc.md"));
const POLICY = readText(path.join(REPO, "docs/policy-decisions.md"));
const WEIGHTS = JSON.parse(readText(path.join(REPO, "scripts/node-test-weights.json")));
const SECTION_MODEL = readText(path.join(REPO, "crates/consorsoffice-formats/src/rich_page_setup.rs"));
const OOXML_FRAME = readText(path.join(REPO, "crates/consorsoffice-formats/src/doc_engine/docx_read_helpers.rs"));
const PAGE_FRAME = readText(path.join(REPO, "crates/consorsoffice-formats/src/rich_page_frame.rs"));
const PDF_DOC = readText(path.join(REPO, "crates/consorsoffice-formats/src/pdf_laid_doc.rs"));
const JSON_LAYER = readText(path.join(REPO, "crates/consorsoffice-app/src/page_setup_json.rs"));

const byId = (h, id) => h.document.getElementById(id);
const fire = (el, type = "change") => el.dispatchEvent({ type, target: el, bubbles: true });
const chooseRadio = (dialog, name, value) => {
  const target = dialog.querySelector(`input[name="${name}"][value="${value}"]`);
  for (const input of dialog.querySelectorAll(`input[name="${name}"]`)) input.checked = input === target;
  fire(target);
  return target;
};

async function openDoc(win, html = "<p>첫 문단</p><p>둘째 문단</p>", extraOpts = {}) {
  const h = await createWorkspaceHarness({ search: `?module=DOC&win=${win}`, ...extraOpts });
  await flushAsyncTurns(8);
  h.editor = byId(h, "doc-editor");
  h.editor.innerHTML = html;
  h.host.__CONSORSOFFICE_DOC_PAGES__.layoutNow();
  return h;
}

test("PD-1091 static contract: dialog-help asset, grid tab wording/rules, drawing grid model/OOXML/PDF and guards", () => {
  const tokens = readTokenMap(TOKENS);
  assert.equal(tokenPx(tokens, "--modal-drawing-grid-dialog-width"), 348);
  assert.ok(ICONS.includes('"dialog-help":'), "shared dialog-help icon registered");
  assert.match(HOME, /\.dialog-help[\s,{]/, "shared .dialog-help styles present");
  assert.ok(HOME.includes("stroke-width: 2.25;"), "calibrated stroke weight matches reference capture");
  for (const marker of [
    'id="btn-doc-ps-help"',
    'id="doc-drawing-grid-dialog"',
    'id="btn-doc-dg-help"',
    'id="doc-dg-h-spacing"',
    'id="doc-dg-v-spacing"',
    'id="doc-dg-use-margins"',
    'id="doc-dg-h-origin"',
    'id="doc-dg-v-origin"',
    'id="doc-dg-display"',
    'id="doc-dg-v-every"',
    'id="doc-dg-h-every"',
    'id="doc-ps-rule-grid-rule"',
    'id="doc-ps-rule-grid-chars"',
    'id="doc-ps-rule-grid-lines"',
    "단 개수(C):",
    "한 페이지당(R):",
    "글꼴 설정(F)…",
  ]) {
    assert.ok(HTML.includes(marker), `index.html has ${marker}`);
  }
  assert.equal(HTML.includes("단 계수"), false, "typo 단 계수 removed");
  assert.equal(HTML.includes("한 페이지당(B):"), false, "wrong access key (B) removed");
  assert.equal(HTML.includes("글꼴 설정(E)…"), false, "wrong access key (E) removed");
  assert.ok(CONTENT.includes("data-eo-drawing-grid-display"), "content.css draws drawing grid overlay");
  assert.ok(CONTENT.includes("data-eo-mixed-text-direction"), "content.css inherits vertical flow cleanly");
  for (const token of ["RichDrawingGrid", "DEFAULT_DRAWING_GRID_SPACING_TWIPS", "MAX_DRAWING_GRID_EVERY"]) {
    assert.ok(SECTION_MODEL.includes(token), `rich_page_setup.rs has ${token}`);
  }
  for (const token of [
    "w:drawingGridHorizontalSpacing",
    "w:drawingGridVerticalSpacing",
    "w:displayHorizontalDrawingGridEvery",
    "w:displayVerticalDrawingGridEvery",
    "w:doNotUseMarginsForDrawingGridOrigin",
    "w:drawingGridHorizontalOrigin",
    "w:drawingGridVerticalOrigin",
  ]) {
    assert.ok(PAGE_FRAME.includes(token), `DOCX writer emits ${token}`);
    assert.ok(OOXML_FRAME.includes(token.replace(/^w:/, "")), `DOCX reader parses ${token}`);
  }
  assert.ok(PDF_DOC.includes("vertical_columns"), "PDF writer lays out vertical columns");
  assert.ok(PDF_DOC.includes("doc_line_pitch_pt"), "PDF writer respects docGrid line pitch");
  assert.ok(JSON_LAYER.includes("DrawingGridOut"), "JSON layer serializes drawingGrid");
  assert.ok(SAVE_META_JS.includes("cleanDrawingGrid"), "save meta cleans drawingGrid");
  assert.ok(WORD_LAYOUT_JS.includes("eoDrawingGridDisplay"), "doc-word-layout syncs drawingGrid datasets");
  assert.ok(DOC_PAGES_JS.includes("--doc-draw-grid-x"), "doc-pages computes drawing grid CSS vars");
  assert.ok(PAGE_SETUP_JS.includes("openDrawingGrid"), "doc-page-setup wires drawing grid sub-dialog");

  assert.deepEqual(designDocViolations(DESIGN_SYSTEM, TOKENS), []);
  assert.deepEqual(boxWidthViolations(SHELL, "shell.css", TOKENS), []);
  assert.deepEqual(boxInsetViolations(SHELL, "shell.css", TOKENS), []);
  assert.deepEqual(comboCaretViolations(SHELL, "shell.css"), []);
  assert.deepEqual(stepperGlyphViolations(SHELL, "shell.css"), []);
  assert.deepEqual(labelGapViolations(SHELL, TOKENS), []);
  assert.deepEqual(stepperGeometryViolations(SHELL, "shell.css", TOKENS, { requireRules: false }), []);
  assert.match(POLICY, /## PD-1091:/);
  assert.match(DESIGN_SYSTEM, /PD-1091/);
  assert.match(OFFICE_PARITY, /PD-1091/);
  assert.match(DOC_PARITY, /PD-1091/);
  assert.equal(WEIGHTS["test-webui-modal-doc-9-perfect-pd1091.mjs"], 1);
  assert.ok(!KNOWN_VACANT_PD_NUMBERS.has(1091), "PD-1091 is a real section");
});

test("PD-1091: title-bar help button, F1/Escape handling, vertical preview, enabled columns and reference labels work", async () => {
  const h = await openDoc("w-pd1091-ui");
  h.userClick(studioItem(h.document, "layout-paper"));
  await flushAsyncTurns(6);
  const dialog = byId(h, "doc-page-setup-dialog");
  const helpBtn = byId(h, "btn-doc-ps-help");
  const status = byId(h, "doc-page-setup-status");
  assert.equal(helpBtn.hidden, false);
  assert.equal(helpBtn.getAttribute("aria-pressed"), "false");

  // Help click and F1 toggle contextual help per tab
  h.userClick(helpBtn);
  assert.equal(helpBtn.getAttribute("aria-pressed"), "true");
  assert.match(status.textContent, /여백/);
  // Escape clears help mode without closing the dialog
  const escAllowed = dialog.dispatchEvent({ type: "keydown", key: "Escape", bubbles: true });
  assert.equal(escAllowed, false);
  assert.equal(helpBtn.getAttribute("aria-pressed"), "false");
  assert.equal(status.textContent, "");
  assert.equal(dialog.open, true);

  // Grid tab reference labels, enabled column count, vertical preview
  h.userClick(byId(h, "doc-ps-tab-grid"));
  assert.equal(byId(h, "doc-ps-grid-columns-label").textContent.trim(), "단 개수(C):");
  assert.equal(byId(h, "doc-ps-grid-lines-label").textContent.trim(), "한 페이지당(R):");
  assert.equal(byId(h, "btn-doc-ps-gridfont").textContent.trim(), "글꼴 설정(F)…");
  assert.equal(byId(h, "doc-ps-grid-columns").disabled, false);

  dialog.dispatchEvent({ type: "keydown", key: "F1", preventDefault() {}, bubbles: true });
  assert.equal(helpBtn.getAttribute("aria-pressed"), "true");
  assert.match(status.textContent, /텍스트 방향/);

  chooseRadio(dialog, "doc-ps-text-direction", "vertical");
  const previewLines = [...byId(h, "doc-ps-preview-lines").querySelectorAll("line")];
  assert.equal(previewLines[0].getAttribute("x1"), previewLines[0].getAttribute("x2"), "vertical text draws vertical preview lines");
  assert.ok(Number(previewLines[0].getAttribute("x1")) > Number(previewLines[1].getAttribute("x1")), "vertical preview columns flow right-to-left");

  byId(h, "doc-ps-grid-columns").value = "3";
  fire(byId(h, "doc-ps-grid-columns"));
  h.userClick(byId(h, "btn-doc-ps-apply"));
  await flushAsyncTurns(6);
  assert.equal(h.editor.style.columnCount, "3", "단 개수(C) applies to editor");
  assert.equal(h.editor.dataset.eoTextDirection, "vertical");

  // Reopen preserves column count and vertical text direction
  h.userClick(studioItem(h.document, "layout-paper"));
  await flushAsyncTurns(6);
  assert.equal(byId(h, "doc-ps-grid-columns").value, "3");
  assert.equal(dialog.querySelector('input[name="doc-ps-text-direction"][value="vertical"]').checked, true);
  dialog.close();
});

test("PD-1091: 그리드 설정 sub-dialog validates fail-closed, persists drawingGrid to eoWordMeta/pageSetup and syncs datasets", async () => {
  const h = await openDoc("w-pd1091-grid");
  h.userClick(studioItem(h.document, "layout-paper"));
  await flushAsyncTurns(6);
  h.userClick(byId(h, "doc-ps-tab-grid"));
  h.userClick(byId(h, "btn-doc-ps-gridlines"));
  const dg = byId(h, "doc-drawing-grid-dialog");
  assert.equal(dg.open, true);
  assert.equal(byId(h, "doc-dg-h-origin").disabled, true, "useMargins disables origin inputs");
  assert.equal(byId(h, "doc-dg-v-every").disabled, true, "display unchecked disables every-N inputs");

  // Fail-closed refusal on invalid spacing
  byId(h, "doc-dg-h-spacing").value = "0";
  h.userClick(byId(h, "btn-doc-dg-apply"));
  assert.equal(dg.open, true, "invalid spacing keeps sub-dialog open");
  assert.match(byId(h, "doc-dg-status").textContent, /눈금 간격/);

  // Valid custom drawing grid settings
  byId(h, "doc-dg-h-spacing").value = "5.0";
  byId(h, "doc-dg-v-spacing").value = "6.0";
  byId(h, "doc-dg-use-margins").checked = false;
  fire(byId(h, "doc-dg-use-margins"));
  assert.equal(byId(h, "doc-dg-h-origin").disabled, false);
  byId(h, "doc-dg-h-origin").value = "10.0";
  byId(h, "doc-dg-v-origin").value = "12.0";
  byId(h, "doc-dg-display").checked = true;
  fire(byId(h, "doc-dg-display"));
  assert.equal(byId(h, "doc-dg-v-every").disabled, false);
  byId(h, "doc-dg-v-every").value = "2";
  byId(h, "doc-dg-h-every").value = "3";

  h.userClick(byId(h, "btn-doc-dg-apply"));
  await flushAsyncTurns(6);
  assert.equal(dg.open, false);

  const docMeta = h.host.__CONSORSOFFICE_SAVE_DOC_META__;
  const meta = docMeta.readWordMeta(h.editor.dataset.eoWordMeta);
  assert.ok(meta.drawingGrid, "drawingGrid saved in eoWordMeta");
  assert.equal(meta.drawingGrid.useMargins, false);
  assert.equal(meta.drawingGrid.display, true);
  assert.equal(meta.drawingGrid.verticalEvery, 2);
  assert.equal(meta.drawingGrid.horizontalEvery, 3);
  assert.equal(h.editor.dataset.eoDrawingGridDisplay, "true");
  assert.equal(h.editor.dataset.eoDrawingGridUseMargins, "false");
  assert.equal(h.editor.dataset.eoDrawingGridEveryV, "2");
  assert.equal(h.editor.dataset.eoDrawingGridEveryH, "3");

  const core = h.host.__CONSORSOFFICE_DOC_PAGE_SETUP_CORE__;
  const payload = core.payloadOf(h.editor.dataset.eoPage, h.editor.dataset.eoWordMeta);
  assert.deepEqual(payload.pageSetup.drawingGrid, meta.drawingGrid);

  // Reopen via wordMetaOfOpen round-trip preserves drawingGrid
  const reopenedMeta = docMeta.readWordMeta(docMeta.wordMetaOfOpen({ pageSetup: payload.pageSetup }, "test.docx"));
  assert.deepEqual(reopenedMeta.drawingGrid, meta.drawingGrid);
  byId(h, "doc-page-setup-dialog").close();
});
