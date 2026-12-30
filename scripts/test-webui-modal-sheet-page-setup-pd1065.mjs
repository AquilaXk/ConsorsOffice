import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  KNOWN_VACANT_PD_NUMBERS,
  POLICY_REL,
  checkPolicyDecisions,
} from "./policy-decisions-contract.mjs";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));
const HTML = read("crates/consorsoffice-app/ui/index.html");
const POLICY = read(POLICY_REL);
const PARITY = read("docs/parity/sheet.md");
const WEIGHTS = JSON.parse(read("scripts/node-test-weights.json"));

test("PD-1065 keeps the provisional print quality choices and the text format wording", () => {
  assert.match(
    HTML,
    /<select id="sp-print-quality"[^>]*><option value="">\(자동\)<\/option><option value="150">150 dpi<\/option><option value="300">300 dpi<\/option><option value="600">600 dpi<\/option><option value="1200">1200 dpi<\/option><\/select>/,
  );
  assert.match(HTML, /<span id="sheet-hf-fmt-title">텍스트 서식<\/span>/);
  for (const [label, id] of [["글꼴", "sp-hf-fmt-font"], ["글꼴 스타일", "sp-hf-fmt-style"], ["크기", "sp-hf-fmt-size"]]) {
    assert.match(HTML, new RegExp(`<label class="dialog-label" for="${id}">${label}:</label>`));
  }
  assert.match(HTML, /<div class="dialog-footer">\s*<button type="button" class="dialog-btn" data-dialog-close[^>]*>취소<\/button>\s*<button id="btn-sheet-hf-fmt-ok"/);
});

test("PD-1065 policy numbering, reservations and weights stay consistent", () => {
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1061), false);
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1062), true);
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1063), true);
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1064), false);
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1065), false);
  assert.match(POLICY, /^## PD-1065: /m);
  assert.match(PARITY, /PD-1065/);
  assert.equal(WEIGHTS["test-webui-modal-sheet-page-setup-pd1065.mjs"], 2);
  assert.deepEqual(checkPolicyDecisions(REPO), []);
});
