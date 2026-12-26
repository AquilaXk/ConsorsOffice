import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { flushAsyncTurns, createWorkspaceHarness } from "./webui-dom-harness.mjs";
import { KNOWN_VACANT_PD_NUMBERS, parsePolicyDecisions } from "./policy-decisions-contract.mjs";
import { readText } from "./test-support/read-text.mjs";

// PD-1061: resolve the five remaining Node failures from PD-1058 and run the full WebKit suite.
// The five fixes are the HWP editor bundle build, the tab-position number stepper, the HWP gradient
// colour pickers, the document grid CSS tokens and the page setup direction label/radiogroup markup.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const READ = (rel) => readText(path.join(REPO, rel));
const POLICY = READ("docs/policy-decisions.md");
const OFFICE_PARITY = READ("docs/office-parity.md");
const DOC_PARITY = READ("docs/parity/doc.md");
const DESIGN_SYSTEM = READ("docs/design-system.md");
const WEIGHTS = JSON.parse(READ("scripts/node-test-weights.json"));
const INDEX = READ("crates/consorsoffice-app/ui/index.html");
const SHELL_CSS = READ("crates/consorsoffice-app/ui/shell.css");
const CONTENT_CSS = READ("crates/consorsoffice-app/ui/content.css");
const DOC_PAGES_JS = READ("crates/consorsoffice-app/ui/doc-pages.js");
const DOC_PAGE_PRINT_JS = READ("crates/consorsoffice-app/ui/doc-page-print.js");
const DOC_TABLE_STYLE_JS = READ("crates/consorsoffice-app/ui/doc-table-style.js");

test("PD-1061 static contract: policy, docs, weights and the five Node failure fixes are recorded", () => {
  const { sections } = parsePolicyDecisions(POLICY);
  const section = sections.find((entry) => entry.number === 1061);
  assert.ok(section, "PD-1061 section exists");
  assert.match(section.title, /^DOC 페이지 설정 잔여 정리/);
  const body = section.lines.map((line) => line.text).join("\n");
  for (const token of [
    "PD-1058",
    "hwp-studio",
    "doc-tab-pos",
    "doc-hwp-grad-start",
    "16.4px",
    "--doc-grid-line-pitch",
    "방향:",
    "WebKit",
    "1059",
    "1060",
  ]) {
    assert.ok(body.includes(token), `PD-1061 policy records ${token}`);
  }
  assert.match(POLICY, /## PD-1061: DOC 페이지 설정 잔여 정리/);
  assert.match(OFFICE_PARITY, /PD-1061/);
  assert.match(DOC_PARITY, /PD-1061/);
  assert.match(DESIGN_SYSTEM, /PD-1061/);
  assert.equal(WEIGHTS["test-webui-modal-doc-9-followup-pd1061.mjs"], 1);
  assert.ok(!KNOWN_VACANT_PD_NUMBERS.has(1061), "PD-1061 is a real section");
});

test("PD-1061 UI/CSS static contract: stepper, gradient palettes, grid tokens and direction markup", () => {
  assert.ok(!INDEX.includes("data-native-number"), "doc-tab-pos no longer opts out of the shared stepper");
  assert.match(SHELL_CSS, /#doc-tabs-dialog \.eo-stepper:has\(#doc-tab-pos\)\s*\{[^}]*position:\s*absolute[^}]*width:\s*var\(--modal-doc-tabs-position-width\)/);
  assert.match(SHELL_CSS, /\.hwp-gradient-fields \{[^}]*gap:\s*var\(--space-2\) var\(--label-control-gap\)/);
  assert.match(SHELL_CSS, /\.hwp-gradient-fields \.dialog-label \{[^}]*text-align:\s*right/);

  assert.ok(!CONTENT_CSS.includes("--eo-"), "content.css uses no removed --eo- variable");
  for (const token of ["--doc-grid-image", "--doc-grid-line-pitch", "--doc-grid-char-pitch"]) {
    assert.ok(CONTENT_CSS.includes(token), `content.css has ${token}`);
  }
  assert.ok(DOC_PAGES_JS.includes('set("--doc-grid-line-pitch", linePitch)'));
  assert.ok(DOC_PAGES_JS.includes('set("--doc-grid-char-pitch", charPitch)'));
  assert.ok(DOC_PAGE_PRINT_JS.includes('"--doc-grid-line-pitch"'));
  assert.ok(DOC_PAGE_PRINT_JS.includes('"--doc-grid-char-pitch"'));

  for (const id of ["doc-hwp-grad-start-palette", "doc-hwp-grad-end-palette"]) {
    assert.ok(INDEX.includes(`id="${id}" class="sb-hl-palette" hidden`), `${id} palette exists`);
  }
  assert.ok(DOC_TABLE_STYLE_JS.includes("picker.setupColorPicker(el, (picked) =>"));
  assert.ok(DOC_TABLE_STYLE_JS.includes("paintSwatch(hostId, rgb)"));
  assert.ok(DOC_TABLE_STYLE_JS.includes('input.addEventListener("input", onGrad)'));
  assert.ok(DOC_TABLE_STYLE_JS.includes('input.addEventListener("change", onGrad)'));

  assert.ok(INDEX.includes('<span id="doc-ps-grid-direction-label" class="dialog-label doc-ps-doc-only" hidden>방향:</span>'));
  assert.match(INDEX, /<div id="doc-ps-grid-direction-radios"[^>]*role="radiogroup"[^>]*aria-labelledby="doc-ps-grid-direction-label"/);
  assert.equal(/<label[^>]*id="doc-ps-grid-direction-label"/.test(INDEX), false, "direction label is not an orphan label");
});

test("PD-1061 HWP gradient colour pickers open their palettes and sync input, chip and touch state", async () => {
  const h = await createWorkspaceHarness({ search: "?module=DOC&win=w-grad-pd1061" });
  h.host.__CONSORSOFFICE_DIALOG_LAZY__?.hydrateAll?.(h.document);
  const dlg = h.document.getElementById("doc-cell-border-dialog");
  dlg.showModal();
  h.document.getElementById("doc-cb-tab-bg")?.click();
  dlg.querySelector('[data-hwp-bg-type="gradient"]')?.click();
  await flushAsyncTurns(2);
  for (const id of ["doc-hwp-grad-start", "doc-hwp-grad-end"]) {
    const input = h.document.getElementById(id);
    const host = h.document.getElementById(`${id}-host`);
    const toggle = host.querySelector("[data-color-toggle]");
    const panel = host.querySelector(".sb-hl-palette");
    assert.equal(panel.hidden, true, `${id} palette starts closed`);
    assert.ok(panel.querySelectorAll(".sb-hl-swatch").length >= 49, `${id} palette has swatches`);
    assert.equal(input.getAttribute("aria-hidden"), "true");
    assert.equal(input.getAttribute("tabindex"), "-1");
    h.userClick(toggle);
    assert.equal(toggle.getAttribute("aria-expanded"), "true", `${id} toggle expands`);
    assert.equal(panel.hidden, false, `${id} palette opens`);
    const red = [...panel.querySelectorAll(".sb-hl-swatch")].find((swatch) => swatch.getAttribute("aria-label") === "#ff0000");
    assert.ok(red, `${id} palette has #ff0000`);
    h.userClick(red);
    assert.equal(input.value.toLowerCase(), "#ff0000");
    assert.equal(host.querySelector(".dialog-swatch-chip").style.getPropertyValue("--dialog-swatch").toLowerCase(), "#ff0000");
    assert.equal(panel.hidden, true, `${id} palette closes after a choice`);
    input.value = "#00ff00";
    input.dispatchEvent(new Event("change", { bubbles: true }));
    assert.equal(host.querySelector(".dialog-swatch-chip").style.getPropertyValue("--dialog-swatch").toLowerCase(), "#00ff00");
  }
});
