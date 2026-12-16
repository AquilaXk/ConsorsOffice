import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { createRunHarness, p, rangeOf, textNodeOf, fireChange } from "./test-support/doc-run-harness.mjs";
import { switchModule } from "./test-support/modules.mjs";
import { readText } from "./test-support/read-text.mjs";
import { styleRules } from "./design-guard.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI = (name) => path.join(REPO, "crates/easyoffice-app/ui", name);
const toolbarCss = readText(UI("toolbar.css"));
const stylesCss = readText(UI("styles.css"));
const indexHtml = readText(UI("index.html"));

const declarationsOf = (css, selector) => {
  const rule = styleRules(css).find((entry) => entry.selector === selector);
  assert.ok(rule, `missing CSS rule: ${selector}`);
  return new Map(rule.declarations);
};
const isDividerBorder = ([name, value]) =>
  /^border(?:-|$)/.test(name) && !/\b0(?:px)?\b/.test(value) && !/\bnone\b/.test(value);

function visibleUnit(group) {
  const children = Array.from(group.children);
  return children.find((el) => el.classList?.contains("sb-size-unit") && !el.hidden) ?? null;
}

test("DOC and SLIDE size controls put the value and unit in one box without a divider between them", () => {
  const group = declarationsOf(toolbarCss, ".sb-size-group");
  assert.equal(group.get("border"), "var(--control-border-width) solid var(--color-border-input)");
  assert.equal(group.get("border-radius"), "var(--control-radius)");

  const unit = declarationsOf(toolbarCss, ".sb-size-group .sb-size-unit:not([hidden])");
  assert.equal(unit.get("display"), "inline-flex");
  assert.equal([...unit].some(isDividerBorder), false, "the unit must not draw its own box or left divider");
  assert.equal(unit.get("margin-inline-start"), "var(--space-2)");

  const input = declarationsOf(stylesCss, ".sb-size-input");
  assert.equal(input.get("border-width"), "0");
  assert.equal(input.get("background"), "transparent");
  assert.match(stylesCss, /@supports \(field-sizing: content\)\s*\{[^}]*\.sb-size-input\s*\{[^}]*field-sizing:\s*content;[^}]*width:\s*auto;/s);

  for (const id of ["doc-font-size-input", "slide-font-size-input"]) {
    const at = indexHtml.indexOf(`id="${id}"`);
    assert.ok(at > 0, `missing ${id}`);
    const before = indexHtml.slice(Math.max(0, at - 120), at);
    assert.match(before, /<div class="sb-size-group">\s*<input\s+$/, `${id} sits inside a .sb-size-group`);
    const after = indexHtml.slice(at, at + 360);
    assert.match(after, /<span class="sb-size-unit">pt<\/span>\s*(?:<span id="doc-style-size-badge"[^>]*hidden>[^<]+<\/span>\s*)?<span class="sb-stepper-col">/, `${id} has its unit as the inline suffix before the stepper`);
  }
});

test("DOC size box keeps 10.0 with its pt suffix in one box, parses a value with a unit, and steps up and down", async () => {
  const h = await createRunHarness([p("글자 크기 시험")]);
  const doc = h.document;
  const input = doc.getElementById("doc-font-size-input");
  const group = input.parentElement;
  const unit = visibleUnit(group);
  const badge = doc.getElementById("doc-style-size-badge");

  assert.ok(group.classList.contains("sb-size-group"));
  assert.equal(input.value, "10.0");
  assert.equal(unit?.textContent, "pt");
  assert.equal(unit.hidden, false);
  assert.deepEqual(Array.from(group.children).slice(0, 2), [input, unit]);
  assert.ok(group.querySelector(".sb-stepper-col"));
  assert.equal(badge.hidden, true);
  assert.equal(badge.textContent, "10.0 pt");

  const [first] = h.blocks;
  h.selection.addRange(rangeOf(textNodeOf(first), 0, textNodeOf(first), 2));
  h.userClick(doc.getElementById("btn-size-up"));
  await flushAsyncTurns(30);
  assert.equal(input.value, "11.0");
  assert.equal(badge.textContent, "11.0 pt");
  h.userClick(doc.getElementById("btn-size-down"));
  await flushAsyncTurns(30);
  assert.equal(input.value, "10.0");
  assert.equal(badge.textContent, "10.0 pt");

  fireChange(doc, "doc-font-size-input", "12.5 pt");
  await flushAsyncTurns(30);
  assert.equal(input.value, "12.5", "the unit is ignored when parsing the typed value");
  assert.equal(badge.textContent, "12.5 pt");
  assert.equal(h.editor.querySelector(".eo-run")?.dataset.eoSize, "25");
});

test("SLIDE size box keeps 18 with its pt suffix in one box, parses a value with a unit, and steps up", async () => {
  const h = await createWorkspaceHarness({ search: "?module=SLIDE&win=font-size-pt-slide" });
  await flushAsyncTurns(6);
  const doc = h.document;
  const input = doc.getElementById("slide-font-size-input");
  const group = input.parentElement;
  const unit = visibleUnit(group);
  assert.ok(group.classList.contains("sb-size-group"));
  assert.equal(input.value, "18");
  assert.equal(unit?.textContent, "pt");
  assert.equal(unit.hidden, false);
  assert.deepEqual(Array.from(group.children).slice(0, 2), [input, unit]);
  assert.ok(group.querySelector(".sb-stepper-col"));

  const canvas = h.host.__EASYOFFICE_SLIDE_CANVAS__;
  canvas.addElement({ kind: "textbox", x: 60, y: 60, w: 280, h: 100, text: "크기", fontSizePt: 24 });
  await flushAsyncTurns(4);
  assert.equal(input.value, "24");

  input.value = "20 pt";
  input.dispatchEvent({ type: "keydown", key: "Enter", target: input, preventDefault() {} });
  input.dispatchEvent({ type: "change", target: input });
  await flushAsyncTurns(6);
  assert.equal(canvas.getSelectedElement().fontSizePt, 20, "the unit is ignored when parsing the typed value");
  assert.equal(input.value, "20");

  h.userClick(doc.getElementById("btn-slide-size-up"));
  await flushAsyncTurns(6);
  assert.equal(input.value, "24");
  assert.equal(canvas.getSelectedElement().fontSizePt, 24);

  switchModule(doc, "DOC");
  await flushAsyncTurns(4);
  const docGroup = doc.getElementById("doc-font-size-input").parentElement;
  assert.ok(docGroup.querySelector(".sb-size-unit"));
});
