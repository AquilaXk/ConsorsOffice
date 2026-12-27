import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem, switchModule } from "./test-support/modules.mjs";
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

// PD-1041: DOC page setup reference-only controls become real: paper source (용지 공급),
// section direction (구역 방향) and the 문자 수/줄 수 tab (text direction, character grid),
// persisted in eoWordMeta/pageSetup and round-tripped through the engine model and DOCX.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI = (name) => readText(path.join(REPO, "crates/consorsoffice-app/ui", name));
const TOKENS = UI("tokens.css");
const SHELL = UI("shell.css");
const HTML = UI("index.html");
const PAGE_SETUP_JS = UI("doc-page-setup.js");
const SAVE_META_JS = UI("save-payload-doc-meta.js");
const WORD_LAYOUT_JS = UI("doc-word-layout.js");
const WORKSPACE_PANELS_JS = UI("workspace-panels.js");
const DESIGN_SYSTEM = readText(path.join(REPO, "docs/design-system.md"));
const OFFICE_PARITY = readText(path.join(REPO, "docs/office-parity.md"));
const DOC_PARITY = readText(path.join(REPO, "docs/parity/doc.md"));
const POLICY = readText(path.join(REPO, "docs/policy-decisions.md"));
const WEIGHTS = JSON.parse(readText(path.join(REPO, "scripts/node-test-weights.json")));
const SECTION_MODEL = readText(path.join(REPO, "crates/consorsoffice-formats/src/rich_page_setup.rs"));
const PAGE_FRAME = readText(path.join(REPO, "crates/consorsoffice-formats/src/rich_document.rs"));
const READER = readText(path.join(REPO, "crates/consorsoffice-formats/src/rich_page_setup.rs"));
const OOXML_READER = readText(path.join(REPO, "crates/consorsoffice-formats/src/doc_engine/docx_read_helpers.rs"));
const WRITER = readText(path.join(REPO, "crates/consorsoffice-formats/src/rich_page_frame.rs"));
const JSON_LAYER = readText(path.join(REPO, "crates/consorsoffice-app/src/page_setup_json.rs"));
const CONVERT = readText(path.join(REPO, "crates/consorsoffice-app/src/convert_structured.rs"));

const byId = (h, id) => h.document.getElementById(id);
const fire = (el) => el.dispatchEvent({ type: "change", target: el, bubbles: true });
const chooseRadio = (dialog, name, value) => {
  const target = dialog.querySelector(`input[name="${name}"][value="${value}"]`);
  for (const input of dialog.querySelectorAll(`input[name="${name}"]`)) input.checked = input === target;
  fire(target);
  return target;
};

async function openDoc(win, html = "<p>첫 문단</p><p>둘째 문단</p>") {
  const h = await createWorkspaceHarness({ search: `?module=DOC&win=${win}` });
  await flushAsyncTurns(8);
  h.editor = byId(h, "doc-editor");
  h.editor.innerHTML = html;
  h.host.__CONSORSOFFICE_DOC_PAGES__.layoutNow();
  return h;
}

test("PD-1041 static contract: engine model, DOCX/JSON round-trip, UI controls and guards", () => {
  const tokens = readTokenMap(TOKENS);
  assert.equal(tokenPx(tokens, "--page-setup-tabs-width"), 272);
  for (const marker of [
    'id="doc-ps-tab-grid"',
    'id="doc-ps-supply-section"',
    'id="doc-ps-source-first"',
    'id="doc-ps-source-other"',
    'id="doc-ps-direction"',
    'name="doc-ps-grid-kind"',
    'id="doc-ps-grid-chars"',
    'id="doc-ps-grid-lines"',
    'id="btn-doc-ps-gridlines"',
    'id="btn-doc-ps-gridfont"',
  ]) {
    assert.ok(HTML.includes(marker), `index.html has ${marker}`);
  }
  assert.match(SHELL, /#doc-ps-supply-title \{ left: 14px; top: 126px; width: 52px; \}/);
  assert.match(SHELL, /#doc-ps-rule-supply \{ left: 70px; top: 133px; width: 424px; \}/);
  assert.equal(HTML.match(/doc-ps-unitless/g)?.length, 3, "the three unitless count steppers carry the marker");
  assert.match(SHELL, /#doc-ps-grid-chars-row \{ left: 0; top: 194px; width: 100%; \}/);
  assert.match(SHELL, /#doc-ps-grid-lines-row \{ left: 0; top: 266px; width: 100%; \}/);
  assert.match(SHELL, /#doc-ps-grid-title \{ left: 14px; top: 3px; width: 70px; \}/);
  assert.match(SHELL, /#btn-doc-ps-gridlines \{ position: absolute; left: 292px; top: 451px;/);
  assert.match(SHELL, /#btn-doc-ps-gridfont \{ position: absolute; left: 404px; top: 451px;/);
  assert.match(SHELL, /\[data-ps-active-pane="grid"\] #doc-ps-preview-title \{ top: 302px; \}/);

  for (const field of ["paper_source", "direction", "doc_grid", "text_direction"]) {
    assert.ok(SECTION_MODEL.includes(field), `RichSectionSetup has ${field}`);
    assert.ok(PAGE_FRAME.includes(field), `RichPageFrame has ${field}`);
  }
  assert.ok(PAGE_FRAME.includes("effective_section_flow"));
  for (const [local, wire] of [
    ["paperSrc", "w:paperSrc"],
    ["bidi", "w:bidi"],
    ["docGrid", "w:docGrid"],
    ["textDirection", "w:textDirection"],
  ]) {
    assert.ok(READER.includes(wire) || OOXML_READER.includes(`"${local}"`), `DOCX reader reads ${wire}`);
    assert.ok(WRITER.includes(wire), `DOCX writer emits ${wire}`);
  }
  for (const token of ["paperSource", "docGrid", "textDirection", "paper_source", "doc_grid", "text_direction"]) {
    assert.ok(JSON_LAYER.includes(token), `page_setup_json has ${token}`);
  }
  for (const token of ["paper_source", "direction", "doc_grid", "text_direction"]) {
    assert.ok(CONVERT.includes(token), `convert_structured carries ${token}`);
  }
  for (const token of ["cleanPaperSource", "cleanDocGrid", "DOC_GRID_TYPES", "MAX_GRID_CHARS", "MAX_GRID_LINES"]) {
    assert.ok(SAVE_META_JS.includes(token), `save payload keeps ${token}`);
  }
  for (const token of ["syncPageExtras", "eoSectionDirection", "eoTextDirection", "eoDocGridKind"]) {
    assert.ok(WORD_LAYOUT_JS.includes(token), `doc-word-layout has ${token}`);
    assert.ok(WORKSPACE_PANELS_JS.includes(token), `workspace panels snapshot has ${token}`);
  }
  for (const token of ["GRID_TYPES", "DIRECTIONS", "TEXT_DIRECTIONS", "DEFAULT_GRID", "payloadExtrasOf"]) {
    assert.ok(PAGE_SETUP_JS.includes(token), `doc-page-setup exports ${token}`);
  }

  assert.deepEqual(designDocViolations(DESIGN_SYSTEM, TOKENS), []);
  assert.deepEqual(boxWidthViolations(SHELL, "shell.css", TOKENS), []);
  assert.deepEqual(boxInsetViolations(SHELL, "shell.css", TOKENS), []);
  assert.deepEqual(comboCaretViolations(SHELL, "shell.css"), []);
  assert.deepEqual(stepperGlyphViolations(SHELL, "shell.css"), []);
  assert.deepEqual(labelGapViolations(SHELL, TOKENS), []);
  assert.deepEqual(stepperGeometryViolations(SHELL, "shell.css", TOKENS, { requireRules: false }), []);
  assert.match(POLICY, /## PD-1041:/);
  assert.match(DESIGN_SYSTEM, /PD-1041/);
  assert.match(OFFICE_PARITY, /PD-1041/);
  assert.match(DOC_PARITY, /PD-1041/);
  assert.equal(WEIGHTS["test-webui-modal-doc-9-page-setup-pd1041.mjs"], 1);
  assert.ok(!KNOWN_VACANT_PD_NUMBERS.has(1041), "PD-1041 is a real section");
  assert.ok(!KNOWN_VACANT_PD_NUMBERS.has(1038) && KNOWN_VACANT_PD_NUMBERS.has(1039) && !KNOWN_VACANT_PD_NUMBERS.has(1040), "only gap 1039 stays vacant after the merged doc-23 and sheet work");
});

test("PD-1041: paper source, direction and character grid apply to eoWordMeta, sync editor datasets and travel in pageSetup", async () => {
  const h = await openDoc("w-pd1041-apply");
  h.userClick(studioItem(h.document, "layout-paper"));
  await flushAsyncTurns(6);
  const dialog = byId(h, "doc-page-setup-dialog");
  assert.deepEqual([...dialog.querySelectorAll("#doc-ps-tabs [data-ps-tab]")].map((el) => el.textContent.trim()), ["여백", "용지", "레이아웃", "문자 수/줄 수"]);
  assert.equal(byId(h, "doc-ps-tab-grid").hidden, false);
  assert.equal(dialog.querySelector('[data-ps-pane="paper"]').hidden, true);

  h.userClick(byId(h, "doc-ps-tab-paper"));
  assert.equal(dialog.querySelector('[data-ps-pane="paper"]').hidden, false);
  assert.equal(byId(h, "doc-ps-source-first").querySelectorAll("option")[0].textContent, "기본 용지함");
  assert.equal(byId(h, "doc-ps-source-first").value, "0");

  h.userClick(byId(h, "doc-ps-tab-layout"));
  assert.equal(byId(h, "doc-ps-direction-row").hidden, false);
  assert.equal(byId(h, "doc-ps-direction").value, "ltr");
  byId(h, "doc-ps-direction").value = "rtl";
  fire(byId(h, "doc-ps-direction"));

  h.userClick(byId(h, "doc-ps-tab-grid"));
  assert.equal(byId(h, "doc-ps-grid-direction-radios").hidden, false);
  assert.equal(byId(h, "doc-ps-grid-chars").disabled, true);
  assert.equal(byId(h, "doc-ps-grid-lines").disabled, true);
  const kinds = [...dialog.querySelectorAll('input[name="doc-ps-grid-kind"]')].map((el) => el.value);
  assert.deepEqual(kinds, ["default", "lines", "linesAndChars", "snapToChars"]);
  const directions = [...dialog.querySelectorAll('input[name="doc-ps-text-direction"]')].map((el) => el.value);
  assert.deepEqual(directions, ["horizontal", "vertical"]);
  chooseRadio(dialog, "doc-ps-grid-kind", "linesAndChars");
  assert.equal(byId(h, "doc-ps-grid-chars").disabled, false);
  assert.equal(byId(h, "doc-ps-grid-lines").disabled, false);
  byId(h, "doc-ps-grid-chars").value = "40";
  fire(byId(h, "doc-ps-grid-chars"));
  byId(h, "doc-ps-grid-lines").value = "30";
  fire(byId(h, "doc-ps-grid-lines"));
  chooseRadio(dialog, "doc-ps-text-direction", "vertical");
  assert.ok(byId(h, "doc-ps-grid-char-interval").value.length > 0, "interval follows the grid counts");
  assert.ok(byId(h, "doc-ps-grid-line-interval").value.length > 0, "line interval follows the grid counts");

  h.userClick(byId(h, "btn-doc-ps-apply"));
  await flushAsyncTurns(6);
  const docMeta = h.host.__CONSORSOFFICE_SAVE_DOC_META__;
  const meta = docMeta.readWordMeta(h.editor.dataset.eoWordMeta);
  assert.equal(meta.direction, "rtl");
  assert.deepEqual(meta.docGrid, { type: "linesAndChars", charsPerLine: 40, linesPerPage: 30 });
  assert.equal(meta.textDirection, "vertical");
  assert.equal(meta.paperSource, undefined, "default trays stay unset");
  assert.equal(h.editor.dataset.eoSectionDirection, "rtl");
  assert.equal(h.editor.dataset.eoTextDirection, "vertical");
  assert.equal(h.editor.dataset.eoDocGridKind, "linesAndChars");
  assert.equal(h.editor.dataset.eoDocGridChars, "40");
  assert.equal(h.editor.dataset.eoDocGridLinesPerPage, "30");

  const core = h.host.__CONSORSOFFICE_DOC_PAGE_SETUP_CORE__;
  const payload = core.payloadOf(h.editor.dataset.eoPage, h.editor.dataset.eoWordMeta);
  assert.equal(payload.pageSetup.direction, "rtl");
  assert.deepEqual(payload.pageSetup.docGrid, { type: "linesAndChars", charsPerLine: 40, linesPerPage: 30 });
  assert.equal(payload.pageSetup.textDirection, "vertical");
  assert.equal("paperSource" in payload.pageSetup, false);

  h.userClick(studioItem(h.document, "layout-paper"));
  await flushAsyncTurns(6);
  h.userClick(byId(h, "doc-ps-tab-layout"));
  assert.equal(byId(h, "doc-ps-direction").value, "rtl");
  h.userClick(byId(h, "doc-ps-tab-grid"));
  assert.equal(byId(h, "doc-ps-grid-chars").value, "40");
  assert.equal(byId(h, "doc-ps-grid-lines").value, "30");
  assert.equal(dialog.querySelector('input[name="doc-ps-text-direction"][value="vertical"]').checked, true);
  assert.equal(dialog.querySelector('input[name="doc-ps-grid-kind"][value="linesAndChars"]').checked, true);
  dialog.close();
});

test("PD-1041: a stored paper source populates the lists and survives section-scoped apply", async () => {
  const h = await openDoc("w-pd1041-section", '<p>1구역</p><div data-eo-section-break="nextPage"></div><p>2구역</p>');
  const docMeta = h.host.__CONSORSOFFICE_SAVE_DOC_META__;
  h.editor.dataset.eoWordMeta = docMeta.packWordMeta({ paperSource: { first: 2, other: 3 }, direction: "rtl", docGrid: { type: "lines", charsPerLine: 35, linesPerPage: 25 }, textDirection: "vertical" });
  const origIdx = docMeta.sectionIndexOfCaret;
  docMeta.sectionIndexOfCaret = () => 1;
  try {
    h.userClick(studioItem(h.document, "layout-paper"));
    await flushAsyncTurns(6);
    h.userClick(byId(h, "doc-ps-tab-paper"));
    assert.equal(byId(h, "doc-ps-source-first").value, "2");
    assert.equal(byId(h, "doc-ps-source-other").value, "3");
    const firstOptions = [...byId(h, "doc-ps-source-first").querySelectorAll("option")];
    const otherOptions = [...byId(h, "doc-ps-source-other").querySelectorAll("option")];
    assert.equal(firstOptions[1].textContent, "용지함 2");
    assert.equal(otherOptions[1].textContent, "용지함 3");
    assert.equal(byId(h, "doc-ps-apply-to").value, "section");
    h.userClick(byId(h, "doc-ps-tab-grid"));
    chooseRadio(h.document.getElementById("doc-page-setup-dialog"), "doc-ps-grid-kind", "snapToChars");
    byId(h, "doc-ps-grid-chars").value = "32";
    byId(h, "doc-ps-grid-lines").value = "20";
    h.userClick(byId(h, "btn-doc-ps-apply"));
    await flushAsyncTurns(6);
    const meta = docMeta.readWordMeta(h.editor.dataset.eoWordMeta);
    assert.equal(meta.sectionSetups.length, 2);
    const sec = meta.sectionSetups[1];
    assert.deepEqual(sec.paperSource, { first: 2, other: 3 });
    assert.equal(sec.direction, "rtl");
    assert.deepEqual(sec.docGrid, { type: "snapToChars", charsPerLine: 32, linesPerPage: 20 });
    assert.equal(sec.textDirection, "vertical");
    const payload = h.host.__CONSORSOFFICE_DOC_PAGE_SETUP_CORE__.payloadOf(h.editor.dataset.eoPage, h.editor.dataset.eoWordMeta);
    assert.deepEqual(payload.pageSetup.paperSource, { first: 2, other: 3 });
  } finally {
    docMeta.sectionIndexOfCaret = origIdx;
  }
});

test("PD-1041: gridlines dialog, grid font hand-off and HWP hides the DOC-only tab and controls", async () => {
  const h = await openDoc("w-pd1041-tools");
  h.userClick(studioItem(h.document, "layout-paper"));
  await flushAsyncTurns(6);
  h.userClick(byId(h, "doc-ps-tab-grid"));
  h.userClick(byId(h, "btn-doc-ps-gridlines"));
  const dg = byId(h, "doc-drawing-grid-dialog");
  assert.equal(dg.open, true, "PD-1091: 눈금 그리기 opens the 그리드 설정 sub-dialog");
  byId(h, "doc-dg-display").checked = true;
  fire(byId(h, "doc-dg-display"));
  h.userClick(byId(h, "btn-doc-dg-apply"));
  assert.equal(dg.open, false);
  assert.equal(h.editor.dataset.eoDocGridLines, "true");
  assert.equal(h.editor.dataset.eoDrawingGridDisplay, "true");
  h.userClick(byId(h, "btn-doc-ps-gridlines"));
  byId(h, "doc-dg-display").checked = false;
  fire(byId(h, "doc-dg-display"));
  h.userClick(byId(h, "btn-doc-dg-apply"));
  assert.equal(h.editor.dataset.eoDocGridLines, undefined);
  assert.equal(h.editor.dataset.eoDrawingGridDisplay, undefined);
  assert.equal(byId(h, "btn-doc-ps-gridfont").textContent.trim(), "글꼴 설정(F)…");
  byId(h, "doc-page-setup-dialog").close();

  switchModule(h.document, "HWP");
  await flushAsyncTurns(8);
  h.userClick(studioItem(h.document, "layout-paper"));
  await flushAsyncTurns(6);
  assert.equal(byId(h, "doc-page-setup-dialog").dataset.psFlavor, "hwp");
  assert.equal(byId(h, "doc-ps-tabs").hidden, true);
  assert.equal(byId(h, "doc-ps-supply-section").hidden, true);
  assert.equal(byId(h, "doc-ps-direction-row").hidden, true);
  assert.equal(h.document.querySelector('[data-ps-pane="grid"]').hidden, true);
  byId(h, "doc-page-setup-dialog").close();
});
