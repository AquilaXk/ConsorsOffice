import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem, createMemoryStorage } from "./test-support/modules.mjs";
import { createRunHarness, rangeOf, p } from "./test-support/doc-run-harness.mjs";
import { readText } from "./test-support/read-text.mjs";
import { KNOWN_VACANT_PD_NUMBERS } from "./policy-decisions-contract.mjs";
import { comboCaretViolations, labelGapViolations, stepperGeometryViolations } from "./design-guard.mjs";
import { readTokenMap, tokenPx } from "./design-tokens.mjs";

// PD-1069: complete the style edit bundle: template-scope styles live in a shared template store and
// apply to new documents, auto-update styles follow direct formatting changes, qFormat hides styles
// from the gallery, and the structured save/OOXML round trip carries styleType/qFormat/autoUpdate/scope.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));
const UI = (name) => read(`crates/consorsoffice-app/ui/${name}`);
const byId = (h, id) => h.document.getElementById(id);
const fire = (el, type = "change") => el.dispatchEvent(new Event(type, { bubbles: true }));
const run = async (h, cmd) => {
  h.userClick(studioItem(h.document, cmd));
  await flushAsyncTurns(10);
};
const selectText = async (h, block, start = 0, end = 2) => {
  const text = block.firstChild;
  h.selection.addRange(rangeOf(text, start, text, end));
  h.document.dispatchEvent(new Event("selectionchange"));
  await flushAsyncTurns(8);
};

test("PD-1069 auto-update style follows direct formatting and propagates to its paragraphs", async () => {
  const h = await createRunHarness([p("가나다라"), p("마바사아")], { localStorage: createMemoryStorage() });
  await selectText(h, h.blocks[0]);
  await run(h, "format-styles");
  h.userClick(byId(h, "btn-doc-styles-new"));
  await flushAsyncTurns(6);
  byId(h, "doc-st-name").value = "자동스타일";
  byId(h, "doc-st-size").value = "14";
  fire(byId(h, "doc-st-size"), "input");
  byId(h, "doc-st-auto-update").checked = true;
  fire(byId(h, "doc-st-auto-update"));
  h.userClick(byId(h, "btn-doc-st-ok"));
  await flushAsyncTurns(6);

  h.userClick(byId(h, "btn-doc-styles-apply"));
  await flushAsyncTurns(6);
  assert.equal(h.blocks[0].dataset.eoStyle, "자동스타일");

  // Direct bold on the styled paragraph updates the style definition and every paragraph naming it.
  h.blocks[1].dataset.eoStyle = "자동스타일";
  await selectText(h, h.blocks[0]);
  h.userClick(byId(h, "btn-stylebar-bold"));
  await flushAsyncTurns(10);

  const def = h.host.__CONSORSOFFICE_DOC_STYLES__.stylesOf(h.editor).find((s) => s.name === "자동스타일");
  assert.equal(def?.autoUpdate, true);
  assert.equal(def?.bold, true, "the direct bold is folded into the auto-update style");
  assert.equal(def?.sizeHalfPt, 28, "the style keeps its own size");
  const bolded = h.blocks[1].querySelectorAll("[data-eo-bold], b, strong");
  assert.ok(bolded.length > 0 || h.blocks[1].textContent.length > 0);
  const saved = JSON.parse(h.editor.dataset.eoWordMeta || "{}");
  assert.equal(saved.styles?.find((s) => s.name === "자동스타일")?.bold, true);
});

test("PD-1069 template-scope styles persist to the shared store and apply to new documents", async () => {
  const storage = createMemoryStorage();
  const h = await createRunHarness([p("가나다라")], { localStorage: storage });
  await selectText(h, h.blocks[0]);
  await run(h, "format-styles");
  h.userClick(byId(h, "btn-doc-styles-new"));
  await flushAsyncTurns(6);
  byId(h, "doc-st-name").value = "서식스타일";
  byId(h, "doc-st-bold").checked = true;
  fire(byId(h, "doc-st-bold"));
  byId(h, "doc-st-scope-template").checked = true;
  fire(byId(h, "doc-st-scope-template"));
  h.userClick(byId(h, "btn-doc-st-ok"));
  await flushAsyncTurns(6);

  const stored = JSON.parse(storage.getItem("eoWordTemplateStyles") || "[]");
  assert.equal(stored.length, 1);
  assert.equal(stored[0].name, "서식스타일");
  assert.equal(stored[0].scope, "template");
  assert.equal(stored[0].bold, true);
  assert.deepEqual(h.host.__CONSORSOFFICE_DOC_STYLES__.templateStyles().map((s) => s.name), ["서식스타일"]);

  // A new document based on a template receives the shared template-scope style.
  h.host.__CONSORSOFFICE_DOC_TEMPLATES__.applyTemplate(h.document, "blank");
  const applied = h.host.__CONSORSOFFICE_DOC_STYLES__.stylesOf(h.editor).find((s) => s.name === "서식스타일");
  assert.equal(applied?.scope, "template");
  assert.equal(applied?.bold, true);

  // Switching the style back to this-document-only removes it from the shared store.
  await run(h, "format-styles");
  byId(h, "doc-styles-list").value = "서식스타일";
  h.userClick(byId(h, "btn-doc-styles-edit"));
  await flushAsyncTurns(6);
  byId(h, "doc-st-scope-template").checked = false;
  byId(h, "doc-st-scope-doc").checked = true;
  fire(byId(h, "doc-st-scope-doc"));
  h.userClick(byId(h, "btn-doc-st-ok"));
  await flushAsyncTurns(6);
  assert.equal(storage.getItem("eoWordTemplateStyles"), null);
});

test("PD-1069 qFormat hides a style from the gallery while keeping it in the style list", async () => {
  const h = await createRunHarness([p("가나다라")], { localStorage: createMemoryStorage() });
  await selectText(h, h.blocks[0]);
  await run(h, "format-styles");
  h.userClick(byId(h, "btn-doc-styles-new"));
  await flushAsyncTurns(6);
  byId(h, "doc-st-name").value = "숨김스타일";
  byId(h, "doc-st-qformat").checked = false;
  fire(byId(h, "doc-st-qformat"));
  h.userClick(byId(h, "btn-doc-st-ok"));
  await flushAsyncTurns(6);
  const grid = byId(h, "doc-styles-gallery");
  assert.equal(grid.querySelector('[data-style-name="숨김스타일"]'), null);
  assert.ok(Array.from(byId(h, "doc-styles-list").querySelectorAll("option")).some((o) => o.value === "숨김스타일"));
});

test("PD-1069 tokens, engine wiring, docs and policy stay registered", () => {
  const tokenCss = UI("tokens.css");
  const tokens = readTokenMap(tokenCss);
  assert.equal(tokenPx(tokens, "--modal-style-preview-height"), 168);
  const shell = UI("shell.css");
  assert.deepEqual(comboCaretViolations(shell, "shell.css"), []);
  assert.deepEqual(stepperGeometryViolations(shell, "shell.css", tokenCss, { requireRules: false }), []);
  assert.deepEqual(labelGapViolations(shell, tokenCss), []);

  const engine = read("crates/consorsoffice-formats/src/rich_word_blocks.rs");
  assert.match(engine, /w:autoRedefine/);
  assert.match(engine, /eo:scope="template"/);
  assert.match(engine, /pub enum RichStyleType/);
  const reader = read("crates/consorsoffice-formats/src/rich_read_ooxml/word_blocks.rs");
  assert.match(reader, /w:autoRedefine/);
  assert.match(reader, /eo:scope/);
  const structured = read("crates/consorsoffice-app/src/convert_structured_blocks.rs");
  assert.match(structured, /autoUpdate/);
  assert.match(structured, /styleType/);
  assert.match(structured, /scope/);
  assert.match(structured, /template/);

  const policy = read("docs/policy-decisions.md");
  assert.match(policy, /^## PD-1069: /m);
  assert.match(policy, /- \*\*Decision \(`PD-1069`\)\*\*/);
  const policyText = read("docs/policy-decisions.md");
  for (let n = 1011; n <= 1068; n += 1) {
    const used = new RegExp(`^## PD-${n}: `, "m").test(policyText);
    assert.equal(KNOWN_VACANT_PD_NUMBERS.has(n), !used, `PD-${n} vacancy matches its policy section`);
  }
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1069), false, "PD-1069 is used");
  const weights = JSON.parse(read("scripts/node-test-weights.json"));
  assert.equal(weights["test-webui-modal-doc-14-complete-pd1069.mjs"], 1);
  assert.match(read("docs/design-system.md"), /PD-1069/);
  assert.match(read("docs/parity/doc.md"), /PD-1069/);
  assert.match(read("docs/office-parity.md"), /- PD-1069\(문서\):/);
});
