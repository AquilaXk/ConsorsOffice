// PD-1111: ODP sections, hidden objects, and transition sound names — verifies the ODP loext/eo
// extensions, the hidden-object warning and namespace-tolerant read, the Rust/IPC tests, and docs.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkParitySummary } from "./parity-summary-rule.mjs";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));

test("ODP sections, hidden objects and sound names use the documented extensions and warnings", () => {
  const parity = read("crates/consorsoffice-formats/src/slide_engine/odp/parity_ext.rs");
  assert.match(parity, /pub\(crate\) fn loext_sections_xml\(/);
  assert.match(parity, /EoSections/);
  assert.match(parity, /EoSoundNames/);
  assert.match(parity, /fn parse_sections\(raw: &str, slide_count: usize\)/);
  assert.match(parity, /finish_sections\(sections, slide_count\)/);
  assert.match(parity, /fn apply_sound_names\(raw: &str, slides: &mut \[RichSlide\]\)/);
  assert.match(parity, /SlideAnimSound::checked_name\(name\)/);

  const rich = read("crates/consorsoffice-formats/src/slide_engine/odp/rich.rs");
  assert.match(rich, /loext_sections_xml\(/);
  assert.match(rich, /draw:display=\\"none\\"/);

  const reader = read("crates/consorsoffice-formats/src/slide_engine/odp/rich_read.rs");
  assert.match(reader, /fn odp_hidden\(attrs: &Attrs<'_>\) -> bool/);
  assert.match(reader, /name\.rsplit\(':'\)\.next\(\) == Some\("display"\)/);
  assert.match(reader, /raw_loext_sections/);
  assert.match(reader, /read_odp_settings_xml\(&entries, &mut settings, &mut slides\)/);

  const warnings = read("crates/consorsoffice-formats/src/rich_slide_ext/text_fx.rs");
  assert.match(warnings, /숨긴 개체 \{\}개는 ODP 표준에 숨김 속성이 없어 draw:display=/);
  assert.match(warnings, /다른 프로그램에서는 보일 수 있습니다\./);
  assert.doesNotMatch(warnings, /구역 \{\}개는 ODP에 저장하는 표준 방법이 없어/);
});

test("PD-1111 Rust and IPC tests are wired", () => {
  const rust = read("crates/consorsoffice-formats/tests/format_slide/slide_odp_section_sound_pd1111.rs");
  for (const name of [
    "odp_sections_round_trip_in_loext_and_eo_extensions_pd1111",
    "odp_section_reader_drops_bad_lines_and_refuses_past_the_limit_pd1111",
    "odp_transition_sound_name_round_trips_and_falls_back_to_part_name_pd1111",
    "odp_sound_name_reader_ignores_hostile_or_stale_names_pd1111",
    "odp_hidden_objects_keep_draw_display_read_namespace_rewrite_and_warn_pd1111",
    "odp_hidden_groups_also_warn_and_round_trip_pd1111",
  ]) {
    assert.ok(rust.includes(`fn ${name}()`), `missing Rust test ${name}`);
  }
  const main = read("crates/consorsoffice-formats/tests/format_slide/main.rs");
  assert.match(main, /mod slide_odp_section_sound_pd1111;/);
  const ipc445 = read("crates/consorsoffice-app/tests/app_doc/slide_batch_ipc_pd445.rs");
  assert.match(ipc445, /fn custom_shows_and_sections_round_trip_in_pptx_and_odp\(\)/);
  assert.match(ipc445, /let sections = field\(&odp, "sections"\)/);
  const ipc443 = read("crates/consorsoffice-app/tests/app_doc/slide_format_ipc_pd443.rs");
  assert.match(ipc443, /assert_eq!\(field\(&snd, "name"\)\.as_str\(\), Some\("ding"\), "\{target\}"\);/);
});

test("PD-1111 parity rows, docs, policy, and weights are consistent", () => {
  const parity = read("docs/parity/slide.md");
  const sectionRow = parity.split(/\r?\n/).find((line) => line.startsWith("| 홈 ▸ 슬라이드 | 구역 |"));
  assert.ok(sectionRow && sectionRow.includes("PD-1111"), "section row references PD-1111");
  assert.ok(sectionRow.includes("loext:section-list") && sectionRow.includes("EoSections"));
  const selectRow = parity.split(/\r?\n/).find((line) => line.startsWith("| 홈 ▸ 그리기 | 정렬 ▸ 선택 창 |"));
  assert.ok(selectRow && selectRow.includes("PD-1111"), "selection row references PD-1111");
  assert.ok(selectRow.includes("다른 프로그램은 무시할 수 있다"));
  const soundRow = parity.split(/\r?\n/).find((line) => line.startsWith("| 전환 ▸ 타이밍 | 소리 |"));
  assert.ok(soundRow && soundRow.includes("PD-1111"), "sound row references PD-1111");
  assert.ok(soundRow.includes("EoSoundNames"));
  const support = read("docs/format-support.md");
  assert.ok(support.includes("PD-1111") && support.includes("EoSoundNames"));
  assert.ok(read("docs/office-parity.md").includes("PD-1111(슬라이드 ODP 구역"));
  assert.match(read("docs/policy-decisions.md"), /^## PD-1111: SLIDE ODP 구역·숨긴 개체·전환 소리 이름 잔여 완전 번들$/m);
  const weights = JSON.parse(read("scripts/node-test-weights.json"));
  assert.equal(weights["test-webui-slide-odp-section-sound-pd1111.mjs"], 1);
  assert.deepEqual(checkParitySummary(REPO), []);
});
