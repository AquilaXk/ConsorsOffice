import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";
import { styleRules } from "./design-guard.mjs";

// Regression guards for the print preview toolbar: a `[hidden]` layout group (DOC/HWP) stays hidden, and
// the 24px icon controls win over home.css's `.dialog-btn` min-width and horizontal padding.

const css = readText(fileURLToPath(new URL("../crates/consorsoffice-app/ui/shell.css", import.meta.url)));
const declaration = (selector, property) => {
  const rules = styleRules(css).filter((rule) => rule.selector.split(",").map((part) => part.trim()).includes(selector));
  for (const rule of rules) {
    const found = rule.declarations.find(([name]) => name === property);
    if (found) return found[1];
  }
  return undefined;
};

test("print preview hides [hidden] groups and keeps icon buttons at 24px against .dialog-btn", () => {
  assert.equal(declaration(".print-preview-group[hidden]", "display"), "none");
  assert.equal(declaration(".print-preview-actions[hidden]", "display"), "none");
  assert.equal(declaration(".print-preview-pane .dialog-btn.print-preview-btn", "min-width"), "var(--control-height-sm)");
  assert.equal(declaration(".print-preview-pane .dialog-btn.print-preview-btn", "padding"), "0 var(--control-padding-x)");
  for (const id of ["#btn-pp-zoom-out", "#btn-pp-zoom-in", "#btn-pp-prev", "#btn-pp-next"]) {
    assert.equal(declaration(id, "padding"), "0", `${id} has no side padding so the 24px box is square`);
  }
});
