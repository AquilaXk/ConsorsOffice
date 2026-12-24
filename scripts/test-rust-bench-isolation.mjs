import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const BENCH_CFG = '#[cfg(any(test, feature = "bench"))]';

function tomlSection(text, name) {
  const start = text.indexOf(`[${name}]`);
  assert.ok(start >= 0, `[${name}] is missing`);
  const bodyStart = start + name.length + 2;
  const next = text.slice(bodyStart).search(/^\[/m);
  return text.slice(bodyStart, next < 0 ? undefined : bodyStart + next);
}

/** The line directly above `needle` in `text` must carry the bench cfg attribute. */
function assertBenchCfgBefore(text, needle) {
  const at = text.indexOf(needle);
  assert.ok(at >= 0, `missing: ${needle}`);
  const before = text.slice(0, at).trimEnd().split("\n");
  assert.equal(before[before.length - 1].trim(), BENCH_CFG, `${needle} is not gated on cfg(any(test, feature = "bench"))`);
}

test("benchmark modules and the diagnostic dispatch arm are gated behind the bench feature", () => {
  const lib = read("crates/consorsoffice-app/src/lib.rs");
  for (const declaration of [
    "pub mod benchmark;",
    "mod benchmark_baselines;",
    "pub mod benchmark_large;",
    "pub mod benchmark_real;",
    "pub use benchmark::*;",
    '"run_engine_benchmark" =>',
    "fn handle_run_engine_benchmark(payload: &str)",
  ]) {
    assertBenchCfgBefore(lib, declaration);
  }
  const selfTest = read("crates/consorsoffice-app/src/self_test.rs");
  assert.match(
    selfTest,
    /#\[cfg\(any\(test, feature = "bench"\)\)\]\s*\{\s*let mut bench_report = run_deterministic_benchmarks\(5\);/,
    "the self-test benchmark block is gated on the bench feature"
  );
});

test("the six baseline helpers are gated and CsvCodec::parse_scalar_baseline stays available", () => {
  assertBenchCfgBefore(read("crates/consorsoffice-formats/src/lib.rs"), "pub fn escape_scalar_baseline(text: &str) -> String");
  assertBenchCfgBefore(read("crates/consorsoffice-formats/src/lib.rs"), "pub use rtf_xml_helpers::unescape_xml_five_pass_baseline;");
  assertBenchCfgBefore(
    read("crates/consorsoffice-formats/src/lib.rs"),
    "pub use utf16_swar::{decode_utf16le_vec_baseline, encode_utf16le_scalar_baseline};"
  );
  assertBenchCfgBefore(read("crates/consorsoffice-formats/src/rtf_xml_helpers.rs"), "pub fn unescape_xml_five_pass_baseline");
  const utf16 = read("crates/consorsoffice-formats/src/utf16_swar.rs");
  assertBenchCfgBefore(utf16, "pub fn decode_utf16le_vec_baseline");
  assertBenchCfgBefore(utf16, "pub fn encode_utf16le_scalar_baseline");
  assertBenchCfgBefore(read("crates/consorsoffice-formats/src/xml_decl_scan.rs"), "pub fn validate_safe_xml_scalar_baseline");
  assertBenchCfgBefore(read("crates/consorsoffice-sheet/src/coercion.rs"), "pub fn wildcard_match_alloc_baseline");

  const csv = read("crates/consorsoffice-formats/src/csv_markdown_codecs.rs");
  const at = csv.indexOf("pub fn parse_scalar_baseline(");
  assert.ok(at > 0, "CsvCodec::parse_scalar_baseline stays in the production parser");
  assert.notEqual(csv.slice(0, at).split("\n").pop().trim(), BENCH_CFG);
  assert.doesNotMatch(csv.slice(Math.max(0, at - 240), at), /feature = "bench"/);
});

test("the bench feature is on for the CLI default build and off for the desktop shell", () => {
  for (const manifest of ["crates/consorsoffice-formats/Cargo.toml", "crates/consorsoffice-sheet/Cargo.toml"]) {
    assert.match(tomlSection(read(manifest), "features"), /^bench\s*=\s*\[\]$/m, `${manifest} exposes the bench feature`);
  }
  const appFeatures = tomlSection(read("crates/consorsoffice-app/Cargo.toml"), "features");
  assert.match(appFeatures, /^default\s*=\s*\["embed-webui", "bench"\]$/m);
  assert.match(
    appFeatures,
    /^bench\s*=\s*\["consorsoffice-formats\/bench", "consorsoffice-sheet\/bench"\]$/m
  );
  const desktopDeps = read("crates/consorsoffice-desktop/Cargo.toml");
  const appLine = desktopDeps.split("\n").find((line) => line.startsWith("consorsoffice-app = "));
  assert.ok(appLine?.includes("default-features = false"), "the desktop shell keeps default features off");
  assert.doesNotMatch(appLine, /bench/, "the desktop shell excludes the benchmark feature");
  assert.match(
    read("crates/consorsoffice-formats/Cargo.toml"),
    /consorsoffice-formats = \{ path = "\.", features = \["bench"\] \}/,
    "formats integration tests enable the bench feature"
  );
  assert.match(
    read("crates/consorsoffice-app/Cargo.toml"),
    /\[dev-dependencies\][\s\S]*consorsoffice-formats = \{ path = "\.\.\/consorsoffice-formats", features = \["bench"\] \}/,
    "app unit tests enable the formats baseline helpers"
  );
});
