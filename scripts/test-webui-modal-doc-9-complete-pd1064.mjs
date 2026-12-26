import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { KNOWN_VACANT_PD_NUMBERS, parsePolicyDecisions } from "./policy-decisions-contract.mjs";
import { readText } from "./test-support/read-text.mjs";

// PD-1064 closes the DOC page setup residual: the WebKit failures are classified with the
// page setup width settled at 540, the rhwp renderer gap is recorded from its source, the
// cross-compile attempt is logged, and the public reference captures are recorded.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const READ = (rel) => readText(path.join(REPO, rel));
const POLICY = READ("docs/policy-decisions.md");
const OFFICE_PARITY = READ("docs/office-parity.md");
const DOC_PARITY = READ("docs/parity/doc.md");
const DESIGN_SYSTEM = READ("docs/design-system.md");
const WEIGHTS = JSON.parse(READ("scripts/node-test-weights.json"));
const INDEX = READ("crates/consorsoffice-app/ui/index.html");
const TOKENS = READ("crates/consorsoffice-app/ui/tokens.css");
const SHELL = READ("crates/consorsoffice-app/ui/shell.css");
const RHWP = (rel) => READ(`third_party/rhwp/${rel}`);

test("PD-1064 static contract: policy, docs, weights, vacancy and the 540 page setup width are recorded", () => {
  const { sections } = parsePolicyDecisions(POLICY);
  const section = sections.find((entry) => entry.number === 1064);
  assert.ok(section, "PD-1064 section exists");
  assert.match(section.title, /^DOC 페이지 설정 잔여 종결/);
  const body = section.lines.map((line) => line.text).join("\n");
  for (const token of [
    "PD-1061",
    "540",
    "550",
    "PD-912",
    "PD-937",
    "참조 앱",
    "third_party/rhwp",
    "unimplemented §2.12",
    "x86_64-pc-windows-msvc",
    "x86_64-unknown-linux-gnu",
    "ml64.exe",
    "openssl-sys",
    "pkg-config",
    "1062",
    "1063",
    "1065",
  ]) {
    assert.ok(body.includes(token), `PD-1064 policy records ${token}`);
  }
  assert.match(POLICY, /## PD-1064: DOC 페이지 설정 잔여 종결/);
  assert.match(OFFICE_PARITY, /PD-1064/);
  assert.match(DOC_PARITY, /PD-1064/);
  assert.match(DESIGN_SYSTEM, /PD-1064/);
  assert.equal(WEIGHTS["test-webui-modal-doc-9-complete-pd1064.mjs"], 1);
  assert.ok(!KNOWN_VACANT_PD_NUMBERS.has(1064), "PD-1064 is a real section");
  for (const vacant of [1062, 1063, 1065]) {
    assert.ok(KNOWN_VACANT_PD_NUMBERS.has(vacant), `PD-${vacant} stays vacant`);
  }
});

test("PD-1064 page setup width and reference labels match the settled measurements", () => {
  assert.match(TOKENS, /--page-setup-dialog-width:\s*540px;/);
  assert.match(TOKENS, /--page-setup-dialog-height:\s*640px;/);
  for (const file of ["scripts/webkit-dom/phase5-surfaces.mjs", "scripts/webkit-dom/official-ux-fix.mjs"]) {
    const source = READ(file);
    assert.ok(source.includes("Math.abs(dialog.w - 540) <= 1"), `${file} expects the 540px reference width`);
    assert.equal(source.includes("Math.abs(dialog.w - 550) <= 1"), false, `${file} drops the old 550px width`);
  }
  assert.ok(DESIGN_SYSTEM.includes("`#doc-page-setup-dialog` 540×640px"));
  assert.equal(DESIGN_SYSTEM.includes("`#doc-page-setup-dialog` 550×640px"), false);
  for (const [id, label] of [
    ["doc-hwp-grad-center-x", "가로 중심:"],
    ["doc-hwp-grad-center-y", "세로 중심:"],
    ["doc-hwp-grad-blur-level", "번짐 정도:"],
    ["doc-hwp-grad-blur-center", "번짐 중심:"],
  ]) {
    assert.ok(INDEX.includes(`for="${id}">${label}</label>`), `${id} uses the reference spacing`);
  }
  for (const old of ["가로중심:", "세로중심:", "번짐정도:", "번짐중심:"]) {
    assert.equal(INDEX.includes(old), false, `old label ${old} is gone`);
  }
  assert.match(SHELL, /\.hwp-gradient-fields \{[^}]*grid-template-columns:\s*max-content var\(--control-width-sm\) max-content var\(--control-width-sm\)/);
  assert.match(SHELL, /\.hwp-gradient-fields \.dialog-input \{[^}]*width:\s*var\(--control-width-sm\)/);
  assert.match(SHELL, /#doc-cell-border-dialog \.hwp-shade-gradient \.eo-stepper\.eo-stepper,[^{]*\{[^}]*width:\s*var\(--control-width-sm\)/);
  assert.match(SHELL, /#doc-cell-border-dialog \.hwp-shade-gradient \.eo-stepper > \.eo-stepper-buttons::after,[^{]*\{\s*content:\s*none;/);
  assert.match(SHELL, /#doc-cell-border-dialog \.hwp-shade-gradient \.eo-stepper-button \.eo-chevron,[^{]*\{[^}]*inline-size:\s*var\(--modal-doc-stepper-glyph-width\)/);
});

test("PD-1064 rhwp source keeps section vertical writing and general grid layout unimplemented", () => {
  const frame = RHWP("src/renderer/layout_frame.rs");
  assert.ok(frame.includes("`SectionDef::char_grid` and the paragraph `snapToGrid` gate remain the"));
  assert.ok(frame.includes("unimplemented §2.12 builder/fill pitches"));
  const document = RHWP("src/model/document.rs");
  assert.ok(document.includes("pub fn cell_grid(&self)"));
  assert.ok(document.includes("self.wonggoji_format() && self.line_grid > 0 && self.char_grid > 0"));
  const cellGrid = RHWP("src/renderer/cell_grid.rs");
  assert.ok(cellGrid.includes("원고지 칸 조판"));
  assert.ok(cellGrid.includes("wonggojiFormat"));
  const layout = RHWP("src/renderer/layout.rs");
  assert.match(layout, /pub struct CellPathEntry \{[\s\S]*?pub text_direction: u8,/);
  assert.ok(layout.includes("self.innermost().map(|e| e.text_direction)"));
  const bidi = RHWP("src/renderer/text_direction.rs");
  assert.ok(bidi.includes("bidi_class"));
  assert.ok(bidi.includes("VisualTextPositions"));
  const pageSetup = READ("crates/consorsoffice-formats/tests/format_doc/page_setup.rs");
  for (const token of [
    "paper_source_direction_doc_grid_and_text_direction_round_trip_in_docx",
    "text_direction_and_doc_grid_round_trip_in_hwpx",
  ]) {
    assert.ok(pageSetup.includes(token), `format_doc roundtrip test ${token} exists`);
  }
});


test("PD-1064 HWP gradient fields step inside the one-box stepper with the 50 value", async () => {
  const { createWorkspaceHarness, flushAsyncTurns } = await import("./webui-dom-harness.mjs");
  const h = await createWorkspaceHarness({ search: "?module=HWP&win=w-hwp-grad-pd1064" });
  await flushAsyncTurns(10);
  h.host.__CONSORSOFFICE_DIALOG_LAZY__?.hydrateDialog?.("doc-cell-border-dialog", h.document);
  await flushAsyncTurns(4);
  const dlg = h.document.getElementById("doc-cell-border-dialog");
  h.userClick(h.document.getElementById("doc-cb-tab-bg"));
  dlg.querySelector('[data-hwp-bg-type="gradient"]')?.click();
  await flushAsyncTurns(2);
  for (const [id, initial, stepped] of [
    ["doc-hwp-grad-center-x", "50", "51"],
    ["doc-hwp-grad-center-y", "50", "51"],
    ["doc-hwp-grad-tilt", "0", "1"],
    ["doc-hwp-grad-blur-level", "0", "1"],
    ["doc-hwp-grad-blur-center", "0", "1"],
  ]) {
    const input = h.document.getElementById(id);
    const frame = input.closest(".eo-stepper");
    assert.ok(frame, `${id} is in a stepper box`);
    assert.ok(frame.classList.contains("dialog-input"), `${id} stepper takes the dialog-input class`);
    const buttons = frame.querySelectorAll(".eo-stepper-button");
    assert.equal(buttons.length, 2, `${id} has two stepper buttons`);
    assert.equal(input.value, initial, `${id} starts at ${initial}`);
    h.userClick(buttons[0]);
    assert.equal(input.value, stepped, `${id} steps up`);
    h.userClick(buttons[1]);
    assert.equal(input.value, initial, `${id} steps back`);
  }
});
