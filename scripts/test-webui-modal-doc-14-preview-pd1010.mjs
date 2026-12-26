import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";
import { createRunHarness, rangeOf, p } from "./test-support/doc-run-harness.mjs";
import { readText } from "./test-support/read-text.mjs";
import { KNOWN_VACANT_PD_NUMBERS } from "./policy-decisions-contract.mjs";
import { comboCaretViolations, labelGapViolations, stepperGeometryViolations } from "./design-guard.mjs";
import { readTokenMap, tokenPx } from "./design-tokens.mjs";

// PD-1010: style edit dialog preview and bottom options aligned to the reference app structure:
//  1) Three-paragraph repeated live preview: muted previous paragraph (`이전 단락` repeated),
//     live-styled sample text (`샘플 텍스트` repeated), muted following paragraph (`다음 단락` repeated).
//  2) Two-row bottom options aligned in a 2-column grid:
//     - Row 1 checkboxes: `스타일 갤러리에 추가(S)` (`doc-st-qformat`, checked by default) and
//       `자동으로 업데이트(U)` (`doc-st-auto-update`, unchecked by default).
//     - Row 2 scope radios: `이 문서만(D)` (`doc-st-scope-doc`, checked by default) and
//       `이 서식 파일을 사용하는 새 문서` (`doc-st-scope-template`).
//  3) Real UI state wiring through `eoWordMeta.styles` (`qFormat`, `autoUpdate`, `scope`) and live summary;
//     engine-level OOXML `w:autoRedefine` and template-file persistence remain unimplemented and are documented.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));
const UI = (name) => read(`crates/consorsoffice-app/ui/${name}`);
const TOKENS = UI("tokens.css");
const SHELL = UI("shell.css");
const byId = (h, id) => h.document.getElementById(id);
const fire = (el, type = "change") => el.dispatchEvent(new Event(type, { bubbles: true }));
const run = async (h, cmd) => {
  h.userClick(studioItem(h.document, cmd));
  await flushAsyncTurns(10);
};

test("PD-1010 style edit preview uses 3 repeated paragraphs and live styling on sample text", async () => {
  const h = await createRunHarness([p("가나다라")]);
  const text = h.blocks[0].firstChild;
  h.selection.addRange(rangeOf(text, 0, text, 2));
  h.document.dispatchEvent(new Event("selectionchange"));
  await flushAsyncTurns(8);
  await run(h, "format-styles");
  h.userClick(byId(h, "btn-doc-styles-new"));
  await flushAsyncTurns(6);

  const dlg = byId(h, "doc-style-edit-dialog");
  assert.equal(dlg.open, true);
  const prev = dlg.querySelector('[data-st-preview-role="previous"]');
  const sample = byId(h, "doc-st-preview");
  const next = dlg.querySelector('[data-st-preview-role="following"]');
  assert.ok(prev && sample && next, "previous, sample and following preview blocks exist");
  assert.ok((prev.textContent.match(/이전 단락/g) ?? []).length >= 10, "previous paragraph repeats");
  assert.ok((sample.textContent.match(/샘플 텍스트/g) ?? []).length >= 10, "sample text repeats");
  assert.ok((next.textContent.match(/다음 단락/g) ?? []).length >= 10, "following paragraph repeats");
  assert.equal(prev.classList.contains("doc-st-preview-muted"), true);
  assert.equal(next.classList.contains("doc-st-preview-muted"), true);

  // Live formatting updates sample text while keeping previous/following muted paragraphs untouched.
  byId(h, "doc-st-bold").checked = true;
  fire(byId(h, "doc-st-bold"));
  byId(h, "doc-st-italic").checked = true;
  fire(byId(h, "doc-st-italic"));
  byId(h, "doc-st-size").value = "16";
  fire(byId(h, "doc-st-size"), "input");
  byId(h, "doc-st-color").value = "#2f5496";
  byId(h, "doc-st-color-on").checked = true;
  fire(byId(h, "doc-st-color-on"));
  dlg.querySelector('[data-st-align="center"]').click();

  assert.equal(sample.style.fontWeight, "700");
  assert.equal(sample.style.fontStyle, "italic");
  assert.equal(sample.style.fontSize, "16px");
  assert.equal(sample.style.textAlign, "center");
  assert.equal(prev.style.fontWeight, "");
  assert.equal(next.style.fontWeight, "");
});

test("PD-1010 style edit dialog wires auto-update checkbox and document/template scope radios to live state", async () => {
  const h = await createRunHarness([p("본문")]);
  const text = h.blocks[0].firstChild;
  h.selection.addRange(rangeOf(text, 0, text, 2));
  h.document.dispatchEvent(new Event("selectionchange"));
  await flushAsyncTurns(8);
  await run(h, "format-styles");
  h.userClick(byId(h, "btn-doc-styles-new"));
  await flushAsyncTurns(6);

  const dlg = byId(h, "doc-style-edit-dialog");
  assert.equal(byId(h, "doc-st-qformat").closest("label").textContent.trim(), "스타일 갤러리에 추가(S)");
  assert.equal(byId(h, "doc-st-auto-update").closest("label").textContent.trim(), "자동으로 업데이트(U)");
  assert.equal(byId(h, "doc-st-scope-doc").closest("label").textContent.trim(), "이 문서만(D)");
  assert.equal(byId(h, "doc-st-scope-template").closest("label").textContent.trim(), "이 서식 파일을 사용하는 새 문서");

  // Default states
  assert.equal(byId(h, "doc-st-qformat").checked, true);
  assert.equal(byId(h, "doc-st-auto-update").checked, false);
  assert.equal(byId(h, "doc-st-scope-doc").checked, true);
  assert.equal(byId(h, "doc-st-scope-template").checked, false);
  assert.match(byId(h, "doc-st-summary").textContent, /적용 범위: 이 문서만/);
  assert.doesNotMatch(byId(h, "doc-st-summary").textContent, /자동으로 업데이트/);

  // Footer preserves Cancel -> OK order with Format(O) on the left
  assert.equal(byId(h, "btn-doc-st-format").textContent.trim(), "서식(O)");
  assert.deepEqual(Array.from(dlg.querySelectorAll(".dialog-footer > .dialog-btn"), (el) => el.textContent.trim()), ["취소", "확인"]);

  // Toggle auto-update and template scope -> summary updates live and state persists across reopen
  byId(h, "doc-st-name").value = "자동갱신스타일";
  byId(h, "doc-st-auto-update").checked = true;
  fire(byId(h, "doc-st-auto-update"));
  byId(h, "doc-st-scope-doc").checked = false;
  byId(h, "doc-st-scope-template").checked = true;
  fire(byId(h, "doc-st-scope-template"));
  const summary = byId(h, "doc-st-summary").textContent;
  assert.match(summary, /자동으로 업데이트/);
  assert.match(summary, /적용 범위: 이 서식 파일을 사용하는 새 문서/);

  h.userClick(byId(h, "btn-doc-st-ok"));
  await flushAsyncTurns(6);
  assert.equal(dlg.open, false);

  const saved = h.host.__CONSORSOFFICE_DOC_STYLES__.stylesOf(h.editor).find((s) => s.name === "자동갱신스타일");
  assert.equal(saved?.autoUpdate, true);
  assert.equal(saved?.scope, "template");

  // Reopen in Modify mode -> both autoUpdate and template scope restore cleanly
  h.userClick(byId(h, "btn-doc-styles-edit"));
  await flushAsyncTurns(6);
  assert.equal(dlg.open, true);
  assert.equal(byId(h, "doc-st-title").textContent, "스타일 수정");
  assert.equal(byId(h, "doc-st-auto-update").checked, true);
  assert.equal(byId(h, "doc-st-scope-doc").checked, false);
  assert.equal(byId(h, "doc-st-scope-template").checked, true);

  // Switch back to document-only and uncheck auto-update -> omitted from cleaned style def
  byId(h, "doc-st-auto-update").checked = false;
  fire(byId(h, "doc-st-auto-update"));
  byId(h, "doc-st-scope-template").checked = false;
  byId(h, "doc-st-scope-doc").checked = true;
  fire(byId(h, "doc-st-scope-doc"));
  h.userClick(byId(h, "btn-doc-st-ok"));
  await flushAsyncTurns(6);
  const updated = h.host.__CONSORSOFFICE_DOC_STYLES__.stylesOf(h.editor).find((s) => s.name === "자동갱신스타일");
  assert.equal(updated?.autoUpdate, undefined);
  assert.equal(updated?.scope, undefined);
});

test("PD-1010 tokens, CSS rules, design guards, policy docs and weights stay cleanly registered", () => {
  const tokens = readTokenMap(TOKENS);
  assert.equal(tokenPx(tokens, "--modal-style-preview-height"), 168);
  assert.match(SHELL, /#doc-style-edit-dialog \.doc-st-preview-box \{[^}]*height: var\(--modal-style-preview-height\);/);
  assert.match(SHELL, /#doc-style-edit-dialog \.doc-st-preview-muted \{[^}]*white-space: normal;/);
  assert.match(SHELL, /#doc-style-edit-dialog \.doc-st-preview \{[^}]*white-space: normal;/);
  assert.match(SHELL, /#doc-style-edit-dialog \.doc-st-bottom-opts \{[^}]*display: grid;/);
  assert.deepEqual(comboCaretViolations(SHELL, "shell.css"), []);
  assert.deepEqual(stepperGeometryViolations(SHELL, "shell.css", TOKENS, { requireRules: false }), []);
  assert.deepEqual(labelGapViolations(SHELL, TOKENS), []);

  const policy = read("docs/policy-decisions.md");
  assert.match(policy, /^## PD-1010: /m);
  assert.match(policy, /- \*\*Decision \(`PD-1010`\)\*\*/);
  const policyText = read("docs/policy-decisions.md");
  for (let n = 1005; n <= 1009; n += 1) {
    const used = new RegExp(`^## PD-${n}: `, "m").test(policyText);
    assert.equal(KNOWN_VACANT_PD_NUMBERS.has(n), !used, `PD-${n} vacancy matches its policy section`);
  }
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1010), false, "PD-1010 is used");
  const weights = JSON.parse(read("scripts/node-test-weights.json"));
  assert.equal(weights["test-webui-modal-doc-14-preview-pd1010.mjs"], 1);
  assert.match(read("docs/design-system.md"), /PD-1010/);
  assert.match(read("docs/parity/doc.md"), /PD-1010/);
  assert.match(read("docs/office-parity.md"), /- PD-1010\(문서\):/);
});
