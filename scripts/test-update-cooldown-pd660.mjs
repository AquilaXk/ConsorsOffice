// Update cooldown contract (PD-103, PD-660): the daily check is pinned to 86,400 seconds with the
// attempt time stored before any fetch, the running version decides what is newer, and the
// real-device order (v0.2.1 -> v0.2.3 before v0.3.0) is recorded in the docs.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));

test("the cooldown constant and the record file are pinned in the shell source", () => {
  const source = read("crates/consorsoffice-desktop/src/update_check.rs");
  assert.ok(source.includes("const CHECK_INTERVAL_SECS: u64 = 86_400;"));
  assert.ok(source.includes('const RECORD_FILE: &str = "update-check.json";'));
  assert.ok(source.includes("self.last_check > now || now - self.last_check >= CHECK_INTERVAL_SECS"));
  assert.ok(source.includes("let app_version = app.package_info().version.to_string();"));
  assert.equal(source.includes("CARGO_PKG_VERSION"), false, "the running version comes from the app config");

  const recordAt = source.indexOf("record.last_check = now;");
  const fetchAt = source.indexOf("let found = match fetch()?");
  assert.ok(recordAt > 0 && fetchAt > recordAt, "the attempt time is stored before the network fetch");

  const tests = read("crates/consorsoffice-desktop/src/update_check/tests.rs");
  for (const name of [
    "fn a_check_is_due_once_a_day_and_a_future_time_counts_as_due()",
    "fn the_24_hour_cooldown_blocks_v0_2_1_after_a_v0_3_0_check()",
  ]) {
    assert.ok(tests.includes(name), `Rust test ${name} exists`);
  }
});

test("the inspection order and its 24 hour cooldown caution are recorded in the docs", () => {
  const policies = read("docs/policy-decisions.md");
  const start = policies.indexOf("## PD-660:");
  assert.ok(start >= 0, "PD-660 exists");
  const rest = policies.slice(start);
  const next = rest.slice(1).search(/\n## PD-/);
  const section = next < 0 ? rest : rest.slice(0, next + 1);
  for (const token of [
    "CHECK_INTERVAL_SECS = 86_400",
    "update-check.json",
    "v0.2.1 → v0.2.3",
    "v0.3.0을 먼저 실행",
    "v0.2.1을 먼저 실행하고 v0.3.0은 그 뒤에 실행",
    "last_check",
    "24시간",
  ]) {
    assert.ok(section.includes(token), `PD-660 mentions ${token}`);
  }

  const development = read("docs/DEVELOPMENT.md");
  const paragraph = development.split(/\r?\n/).find((line) => line.startsWith("**업데이트.**")) ?? "";
  assert.ok(paragraph.includes("v0.2.1을 먼저 실행하고 v0.3.0은 뒤에 실행합니다"));
  assert.ok(paragraph.includes("CHECK_INTERVAL_SECS = 86_400"));
  assert.ok(paragraph.includes("update-check.json"));
  assert.ok(paragraph.includes("PD-660"));
});
