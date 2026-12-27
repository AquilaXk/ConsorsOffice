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
const HWP2X_DTS = READ("vendor/hwp2x-core/hwp2x.d.ts");
const WASM_BRIDGE = READ("apps/hwp-studio/src/core/wasm-bridge.ts");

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
    "rhwp",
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

test("PD-1058 HWP engine transition: hwp2x replaces legacy rhwp while section def and format_doc roundtrips remain wired", () => {
  assert.ok(HWP2X_DTS.includes("setSectionDefJson(section_index: number, spec_json: string): string;"));
  assert.ok(WASM_BRIDGE.includes("raw.setSectionDefJson(sectionIndex, JSON.stringify(def))"));
  assert.ok(WASM_BRIDGE.includes("function defaultSectionDef(): SectionDef"));
  const pageSetup = READ("crates/consorsoffice-formats/tests/format_doc/page_setup.rs");
  assert.ok(pageSetup.includes("text_direction_and_doc_grid_round_trip_in_hwpx"));
});
