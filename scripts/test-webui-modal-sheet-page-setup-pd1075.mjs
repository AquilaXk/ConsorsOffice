import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";
import { readTokenMap, tokenPx } from "./design-tokens.mjs";
import {
  KNOWN_VACANT_PD_NUMBERS,
  POLICY_REL,
  checkPolicyDecisions,
} from "./policy-decisions-contract.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));
const HTML = read("crates/consorsoffice-app/ui/index.html");
const TOKENS = read("crates/consorsoffice-app/ui/tokens.css");
const SHELL = read("crates/consorsoffice-app/ui/shell.css");
const WRITER = read("crates/consorsoffice-formats/src/sheet_engine/xlsx/xlsx_drawings/writer.rs");
const POLICY = read(POLICY_REL);
const PARITY = read("docs/parity/sheet.md");
const WEIGHTS = JSON.parse(read("scripts/node-test-weights.json"));

test("PD-1075 keeps the page setup common rules and text format wording", () => {
  const tokens = readTokenMap(TOKENS);
  assert.equal(tokenPx(tokens, "--sheet-page-field-inset"), 9);
  assert.equal(tokenPx(tokens, "--sheet-page-width-sm"), 88);
  assert.equal(tokenPx(tokens, "--sheet-page-width-md"), 136);
  assert.equal(tokenPx(tokens, "--sheet-page-width-lg"), 200);
  assert.equal(tokenPx(tokens, "--sheet-page-label-col"), 125);

  for (const snippet of [
    "#sheet-page-dialog .dialog-row { margin-bottom: var(--space-3); gap: var(--label-control-gap); }",
    "#sheet-page-dialog .sheet-page-margin-slot { flex-direction: column; align-items: flex-start; gap: var(--label-control-gap-above); margin-bottom: 0; }",
    "#sheet-page-dialog .sheet-hf-group { flex-direction: column; align-items: stretch; gap: var(--label-control-gap-above); margin-bottom: var(--space-3); }",
    "#sheet-hf-edit-dialog .sheet-hf-section { display: flex; flex-direction: column; align-items: stretch; gap: var(--label-control-gap-above); min-width: 0; }",
    "#sheet-hf-picture-dialog .dialog-row { gap: var(--label-control-gap); }",
    "#sheet-hf-picture-dialog .eo-stepper.dialog-input { width: var(--sheet-page-width-sm); min-width: var(--sheet-page-width-sm); flex: none; }",
    "#sheet-hf-text-format-dialog .dialog-row { gap: var(--label-control-gap); margin-bottom: var(--space-3); }",
    "#sheet-hf-text-format-dialog .dialog-label { width: var(--sheet-page-label-col); min-width: var(--sheet-page-label-col); text-align: right; flex: none; }",
    "#sheet-page-dialog .sheet-page-print-row .custom-select.dialog-select { width: var(--sheet-page-width-lg); flex: none; min-width: 0; }",
    ":is(#sheet-page-dialog, #sheet-hf-picture-dialog) .eo-stepper.eo-stepper {",
  ]) {
    assert.ok(SHELL.includes(snippet), snippet);
  }

  assert.match(
    HTML,
    /<span id="sheet-hf-fmt-title">텍스트 서식<\/span>/,
  );
  for (const [label, id] of [["글꼴", "sp-hf-fmt-font"], ["글꼴 스타일", "sp-hf-fmt-style"], ["크기", "sp-hf-fmt-size"]]) {
    assert.match(HTML, new RegExp(`<label class="dialog-label" for="${id}">${label}:</label>`));
  }
  assert.match(
    HTML,
    /<select id="sp-print-quality"[^>]*><option value="">\(자동\)<\/option><option value="150">150 dpi<\/option><option value="300">300 dpi<\/option><option value="600">600 dpi<\/option><option value="1200">1200 dpi<\/option><\/select>/,
  );
  for (const id of ["sheet-page-dialog", "sheet-hf-edit-dialog", "sheet-hf-picture-dialog", "sheet-hf-text-format-dialog"]) {
    const start = HTML.indexOf(`<dialog id="${id}"`);
    const end = HTML.indexOf("</dialog>", start);
    const body = HTML.slice(start, end);
    assert.match(
      body,
      /<div class="dialog-footer">[\s\S]*?<button type="button" class="dialog-btn" data-dialog-close[^>]*>취소<\/button>[\s\S]*?<button [^>]*class="dialog-btn dialog-btn-primary"[^>]*>확인<\/button>\s*<\/div>/,
      id,
    );
  }
});

test("PD-1075 gives VML shape maps collision-free ranges and keeps policy numbering consistent", () => {
  for (const snippet of [
    "let shape_map_id = self.sheets.len().saturating_add(v);",
    "let shape_id_base = shape_map_id.saturating_mul(1024);",
    "spid: shape_id_base.saturating_add(i + 1),",
    "let vml = build_header_footer_vml(shape_map_id, &shapes);",
    "<o:shapelayout v:ext=\\\"edit\\\"><o:idmap v:ext=\\\"edit\\\" data=\\\"{shape_map_id}\\\"/></o:shapelayout>",
  ]) {
    assert.ok(WRITER.includes(snippet), snippet);
  }

  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1075), false);
  for (const n of [1070, 1071]) assert.equal(KNOWN_VACANT_PD_NUMBERS.has(n), false, `PD-${n} is used by the merged work`);
  for (const n of [1072]) assert.equal(KNOWN_VACANT_PD_NUMBERS.has(n), true, `PD-${n} stays registered as vacant`);
  assert.match(POLICY, /^## PD-1075: /m);
  assert.match(PARITY, /PD-1075/);
  assert.equal(WEIGHTS["test-webui-modal-sheet-page-setup-pd1075.mjs"], 2);
  assert.deepEqual(checkPolicyDecisions(REPO), []);
});
