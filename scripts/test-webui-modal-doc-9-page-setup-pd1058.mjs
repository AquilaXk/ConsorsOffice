import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { KNOWN_VACANT_PD_NUMBERS, parsePolicyDecisions } from "./policy-decisions-contract.mjs";
import { readText } from "./test-support/read-text.mjs";

// PD-1058: residual validation for the DOC page setup work: the full Node suite ran under the
// load threshold while WebKit stayed deferred, cross-compilation failed for lack of MSVC/Linux
// cross toolchains, and the pinned rhwp engine still lacks section-level vertical writing and
// general line/char grid layout.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const READ = (rel) => readText(path.join(REPO, rel));
const POLICY = READ("docs/policy-decisions.md");
const OFFICE_PARITY = READ("docs/office-parity.md");
const DOC_PARITY = READ("docs/parity/doc.md");
const DESIGN_SYSTEM = READ("docs/design-system.md");
const WEIGHTS = JSON.parse(READ("scripts/node-test-weights.json"));
const RHWP = (rel) => READ(`third_party/rhwp/${rel}`);

test("PD-1058 static contract: full Node run, deferred WebKit suite, cross-compile limits and rhwp residual are recorded", () => {
  const { sections } = parsePolicyDecisions(POLICY);
  const section = sections.find((entry) => entry.number === 1058);
  assert.ok(section, "PD-1058 section exists");
  assert.match(section.title, /^DOC 페이지 설정 잔여 검증/);
  const body = section.lines.map((line) => line.text).join("\n");
  for (const token of [
    "611",
    "16802",
    "705",
    "x86_64-pc-windows-msvc",
    "x86_64-unknown-linux-gnu",
    "ml64.exe",
    "cairo-sys-rs",
    "pango-sys",
    "blake3",
    "third_party/rhwp",
    "unimplemented §2.12",
    "PD-1056",
  ]) {
    assert.ok(body.includes(token), `PD-1058 policy records ${token}`);
  }
  assert.match(POLICY, /## PD-1058: DOC 페이지 설정 잔여 검증/);
  assert.match(OFFICE_PARITY, /PD-1058/);
  assert.match(DOC_PARITY, /PD-1058/);
  assert.match(DESIGN_SYSTEM, /PD-1058/);
  assert.equal(WEIGHTS["test-webui-modal-doc-9-page-setup-pd1058.mjs"], 1);
  assert.ok(!KNOWN_VACANT_PD_NUMBERS.has(1058), "PD-1058 is a real section");
});

test("PD-1058 rhwp evidence: section vertical writing and general grid pitch stay unimplemented", () => {
  const frame = RHWP("src/renderer/layout_frame.rs");
  assert.ok(frame.includes("`SectionDef::char_grid` and the paragraph `snapToGrid` gate remain the"));
  assert.ok(frame.includes("unimplemented §2.12 builder/fill pitches"));

  const layout = RHWP("src/renderer/layout.rs");
  assert.match(layout, /pub struct CellPathEntry \{[\s\S]*?pub text_direction: u8,/);
  assert.ok(layout.includes("pub fn text_direction(&self) -> Option<u8>"));
  assert.ok(layout.includes("self.innermost().map(|e| e.text_direction)"));

  const cellGrid = RHWP("src/renderer/cell_grid.rs");
  assert.ok(cellGrid.includes("원고지 칸 조판"));
  assert.ok(cellGrid.includes("wonggojiFormat"));

  const document = RHWP("src/model/document.rs");
  for (const token of [
    "pub line_grid: HwpUnit16",
    "pub char_grid: HwpUnit16",
    "pub text_direction: u8",
    "pub fn cell_grid(&self)",
    "self.wonggoji_format() && self.line_grid > 0 && self.char_grid > 0",
  ]) {
    assert.ok(document.includes(token), `document.rs has ${token}`);
  }

  const rendering = RHWP("src/document_core/queries/rendering.rs");
  for (const token of [
    "get_section_def_native",
    "apply_section_def_json",
    "lineGrid",
    "charGrid",
    "wonggojiFormat",
  ]) {
    assert.ok(rendering.includes(token), `rendering.rs has ${token}`);
  }

  const bidi = RHWP("src/renderer/text_direction.rs");
  assert.ok(bidi.includes("bidi_class"));
  assert.ok(bidi.includes("VisualTextPositions"));
  assert.ok(!bidi.includes("vertical-rl"), "text_direction.rs resolves bidi runs, not vertical writing");
});
