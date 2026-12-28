// PD-1109: ODP residual bundle contract — motion paths, triggers, WordArt text effects and equations
// round-trip through ODP, remaining loss warnings only cover sections and WordArt fill/extrusion.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkParitySummary } from "./parity-summary-rule.mjs";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));

test("PD-1109 ODP writer and reader carry motion paths, triggers, text effects and equations", () => {
  const write = read("crates/consorsoffice-formats/src/slide_engine/odp/ext_write.rs");
  for (const token of [
    "anim:animateMotion",
    "svg:path",
    "presentation:preset-class",
    "interactive-sequence",
    ".click+0s",
  ]) {
    assert.ok(write.includes(token), `odp_ext_write.rs names ${token}`);
  }
  const edit = read("crates/consorsoffice-formats/src/slide_engine/odp/ext_read.rs");
  for (const token of [
    "canonical_motion_path",
    "animateMotion",
    "svg:path",
    "smil:path",
    "interactive-sequence",
    ".click",
    "trigger_spid",
  ]) {
    assert.ok(edit.includes(token), `odp_ext_read.rs names ${token}`);
  }
  const textFx = read("crates/consorsoffice-formats/src/slide_engine/odp/text_fx.rs");
  for (const token of [
    "drawooo:fontwork-outline",
    "drawooo:fontwork-shadow-color",
    "loext:glow-text-radius",
    "eo:text-reflection-opacity",
    "eo:text-outline-width",
    "eo:text-shadow-blur",
    "eo:omml",
    "eo:omml-fallback",
  ]) {
    assert.ok(textFx.includes(token), `odp/text_fx.rs names ${token}`);
  }
  const rich = read("crates/consorsoffice-formats/src/slide_engine/odp/rich.rs");
  assert.ok(rich.includes("xmlns:eo=") && rich.includes("urn:consorsoffice:odf-extension:1"), "ODP content declares eo");
  assert.ok(rich.includes("xmlns:drawooo=") && rich.includes("http://openoffice.org/2010/draw"), "ODP content declares drawooo");
  assert.ok(rich.includes("math_attrs(fx, self.media)"), "ODP frames carry equation attributes");
  assert.ok(rich.includes("wordart_graphic_attrs(fx)"), "ODP styles carry WordArt effects");
});

test("PD-1109 remaining ODP loss warnings are narrowed and Rust/npm tests exist", () => {
  const model = read("crates/consorsoffice-formats/src/rich_slide_ext/text_fx.rs");
  assert.ok(model.includes("워드아트 글자 채우기·3D 돌출 {}개는 ODP에 저장하지 못해"), "fill/extrusion warning");
  assert.equal(model.includes("애니메이션 이동 경로 {}개는"), false, "motion path warning removed");
  assert.equal(model.includes("애니메이션 트리거 {}개는"), false, "trigger warning removed");
  assert.equal(model.includes("수식 {}개는 ODP에 수식으로"), false, "equation warning removed");
  const tests = read("crates/consorsoffice-formats/tests/format_slide/slide_odp_residual_pd1109.rs");
  for (const name of [
    "odp_round_trips_motion_paths_and_triggers",
    "odp_round_trips_equations_and_drops_hostile_omml_or_fallbacks",
    "odp_round_trips_wordart_effects_and_keeps_shape_fx_apart",
    "odp_warnings_report_only_sections_and_wordart_fill_or_extrusion",
  ]) {
    assert.ok(tests.includes(`fn ${name}()`), `missing Rust test ${name}`);
  }
  const support = read("docs/format-support.md");
  const odpRow = support.split(/\r?\n/).find((line) => line.startsWith("| ODP |"));
  assert.ok(odpRow && odpRow.includes("PD-1109"), "ODP support row names PD-1109");
  assert.match(odpRow, /anim:animateMotion/);
  assert.match(odpRow, /interactive-sequence/);
  assert.match(odpRow, /eo:omml/);
  assert.equal(odpRow.includes("이동 경로·트리거·워드아트·수식은 ODP에 쓰지 않고"), false);
  const parity = read("docs/parity/slide.md");
  for (const prefix of [
    "| 삽입 ▸ 텍스트 | WordArt |",
    "| 삽입 ▸ 기호 | 수식 |",
    "| 애니메이션 ▸ 애니메이션 | 이동 경로 |",
    "| 애니메이션 ▸ 고급 애니메이션 | 트리거 |",
  ]) {
    const row = parity.split(/\r?\n/).find((line) => line.startsWith(prefix));
    assert.ok(row && row.includes("PD-1109"), `${prefix} records PD-1109`);
  }
  assert.match(read("docs/policy-decisions.md"), /^## PD-1109: /m);
  assert.deepEqual(checkParitySummary(REPO), []);
});
