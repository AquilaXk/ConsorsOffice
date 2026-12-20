import assert from "node:assert/strict";
import test from "node:test";
import { createWorkspaceHarness } from "./webui-dom-harness.mjs";
import { scannedWork } from "./test-support/scanned-work.mjs";

// PD-262: the page's template-token check walks the text once, like the engine's
// `contains_template_token`, so a text of many unclosed "{{" openers does not cost O(n^2).

test("containsTemplateToken keeps its meaning and scans unclosed openers in linear time", async () => {
  const { host } = await createWorkspaceHarness({ search: "?module=DOC&win=w-pd262-token" });
  const has = host.__CONSORSOFFICE_LAYOUT_LINT__.containsTemplateToken;
  assert.equal(typeof has, "function");

  assert.equal(has("앞 {{날짜}} 뒤"), true);
  assert.equal(has("{{{{x}}"), true);
  assert.equal(has("{{ }} {{ a b }}"), true);
  assert.equal(has("{{a\nb}}"), false);
  assert.equal(has("{{" + "a".repeat(65) + "}}"), false);
  assert.equal(has("{{" + "a".repeat(64) + "}}"), true);
  assert.equal(has("{{ 열림만"), false);
  assert.equal(has(null), false);

  const hostile = "{{".repeat(800_000) + "}}";
  const { result, scanned } = scannedWork(() => has(hostile));
  assert.equal(result, false);
  assert.ok(scanned <= 4 * hostile.length, `scanned ${scanned} characters of ${hostile.length}`);
});
