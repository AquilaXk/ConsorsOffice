import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildSteps } from "./check-prepush.mjs";
import { rustRoot } from "./quicklook-config.mjs";
import { readText } from "./test-support/read-text.mjs";

// Contract for the Clippy configuration: the root `clippy.toml` disallowed-methods list, the
// workspace lint tables inherited by every member crate, and the Clippy commands in CI scripts and
// workflows. The commands pin one engine scope, one desktop scope, and the locked Quick Look crate.
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));
const byCodeUnits = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

const ENGINE_COMMAND = "cargo clippy --workspace --exclude consorsoffice-desktop --all-targets -- -D warnings";
const DESKTOP_COMMAND = "cargo clippy -p consorsoffice-desktop --all-targets -- -D warnings";

const EXPECTED_DISALLOWED = [
  "std::fs::canonicalize",
  "std::path::Path::canonicalize",
  "tempfile::NamedTempFile::keep",
  "tempfile::NamedTempFile::persist",
  "tempfile::NamedTempFile::persist_noclobber",
  "tempfile::TempPath::keep",
  "tempfile::TempPath::persist",
  "tempfile::TempPath::persist_noclobber",
];

const EXPECTED_RUST_LINTS = {
  unsafe_op_in_unsafe_fn: "deny",
  meta_variable_misuse: "warn",
  redundant_lifetimes: "warn",
  unit_bindings: "warn",
  unused_lifetimes: "warn",
  unused_macro_rules: "warn",
};

const EXPECTED_CLIPPY_LINTS = {
  allow_attributes_without_reason: "warn",
  clear_with_drain: "warn",
  collection_is_never_read: "warn",
  dbg_macro: "warn",
  debug_assert_with_mut_call: "warn",
  empty_drop: "warn",
  fallible_impl_from: "warn",
  iter_on_empty_collections: "warn",
  iter_on_single_items: "warn",
  lossy_float_literal: "warn",
  mem_forget: "warn",
  non_send_fields_in_send_ty: "warn",
  path_buf_push_overwrite: "warn",
  rc_mutex: "warn",
  read_zero_byte_vec: "warn",
  set_contains_or_insert: "warn",
  significant_drop_in_scrutinee: "warn",
  string_lit_as_bytes: "warn",
  string_lit_chars_any: "warn",
  todo: "warn",
  trait_duplication_in_bounds: "warn",
  trivial_regex: "warn",
  type_repetition_in_bounds: "warn",
  unimplemented: "warn",
  unnecessary_safety_comment: "warn",
  unnecessary_safety_doc: "warn",
  unused_peekable: "warn",
  unused_result_ok: "warn",
  unused_rounding: "warn",
  verbose_file_reads: "warn",
};

function sectionBody(text, name) {
  const lines = text.split("\n");
  const start = lines.findIndex((line) => line.trim() === `[${name}]`);
  assert.ok(start >= 0, `missing [${name}] section`);
  const body = [];
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^\s*\[/.test(lines[i])) break;
    body.push(lines[i]);
  }
  return body.join("\n");
}

function stringArray(text, key) {
  const lines = text.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const trimmed = lines[index].trimStart();
    if (!trimmed.startsWith(key)) continue;
    const rest = trimmed.slice(key.length).trimStart();
    if (!rest.startsWith("=")) continue;
    const value = rest.slice(1).trimStart();
    if (!value.startsWith("[")) continue;
    let body = value.slice(1);
    let cursor = index;
    while (!body.includes("]")) {
      cursor += 1;
      assert.ok(cursor < lines.length, `missing ${key} array`);
      body += `\n${lines[cursor]}`;
    }
    const inner = body.slice(0, body.indexOf("]"));
    return [...inner.matchAll(/"([^"]+)"/g)].map((entry) => entry[1]);
  }
  assert.fail(`missing ${key} array`);
}

function parseClippyToml(text) {
  const cleaned = text
    .split("\n")
    .filter((line) => !/^\s*#/.test(line))
    .join("\n")
    .trim();
  const match = /^disallowed-methods\s*=\s*\[([\s\S]*)\]$/.exec(cleaned);
  assert.ok(match, "clippy.toml must contain a single disallowed-methods array");
  const body = match[1];
  const entryPattern = /\{([^{}]*)\}/g;
  const fieldPattern = /\s*(path|reason)\s*=\s*("(?:[^"\\]|\\.)*")\s*/y;
  const entries = [];
  let cursor = 0;
  let entryMatch;
  while ((entryMatch = entryPattern.exec(body))) {
    const gap = body.slice(cursor, entryMatch.index);
    assert.match(gap, entries.length === 0 ? /^\s*$/ : /^\s*,\s*$/, `unexpected clippy.toml separator: ${JSON.stringify(gap)}`);
    const entryText = entryMatch[1];
    const fields = {};
    let fieldCursor = 0;
    while (fieldCursor < entryText.length) {
      fieldPattern.lastIndex = fieldCursor;
      const field = fieldPattern.exec(entryText);
      if (!field) break;
      assert.equal(fields[field[1]], undefined, `duplicate ${field[1]} field in clippy.toml entry`);
      fields[field[1]] = JSON.parse(field[2]);
      fieldCursor = fieldPattern.lastIndex;
      while (fieldCursor < entryText.length && /[\s,]/.test(entryText[fieldCursor])) fieldCursor += 1;
    }
    assert.equal(fieldCursor, entryText.length, `unparsed clippy.toml entry fields: ${JSON.stringify(entryText.slice(fieldCursor))}`);
    assert.deepEqual(Object.keys(fields).sort(byCodeUnits), ["path", "reason"], "clippy.toml entries carry only path and reason");
    entries.push(fields);
    cursor = entryPattern.lastIndex;
  }
  assert.match(body.slice(cursor), /^\s*,?\s*$/, "unexpected trailing text in clippy.toml");
  return entries;
}

function parseLintTable(text, name) {
  const entries = new Map();
  for (const rawLine of sectionBody(text, name).split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^([a-z0-9_]+)\s*=\s*"([a-z]+)"$/.exec(line);
    assert.ok(match, `[${name}] has an unexpected line: ${JSON.stringify(line)}`);
    assert.ok(!entries.has(match[1]), `[${name}] declares ${match[1]} twice`);
    assert.ok(["allow", "warn", "deny", "forbid"].includes(match[2]), `[${name}] has an invalid lint level for ${match[1]}`);
    entries.set(match[1], match[2]);
  }
  return Object.fromEntries(entries);
}

function workflowJobs(workflow) {
  const jobsIndex = workflow.indexOf("\njobs:\n");
  assert.ok(jobsIndex >= 0, "workflow has a jobs section");
  return workflow
    .slice(jobsIndex + 1)
    .split(/\n(?= {2}[a-z][\w-]*:\s*(?:#.*)?\n)/)
    .slice(1)
    .map((block) => ({ name: block.match(/^ {2}([\w-]+):/)[1], block }));
}

test("clippy.toml keeps the audited disallowed methods and their helper references exist", () => {
  const entries = parseClippyToml(read("clippy.toml"));
  const paths = entries.map((entry) => entry.path);
  assert.equal(new Set(paths).size, paths.length, "clippy.toml paths are unique");
  assert.deepEqual([...paths].sort(byCodeUnits), [...EXPECTED_DISALLOWED].sort(byCodeUnits));
  for (const entry of entries) {
    assert.ok(entry.reason.length > 0, `${entry.path} documents a reason`);
  }

  const windows = read("crates/consorsoffice-desktop/src/windows.rs");
  assert.match(windows, /pub fn strip_windows_verbatim\(/, "clippy.toml reason helper strip_windows_verbatim exists");
  assert.match(windows, /pub fn path_key\(/, "clippy.toml reason helper path_key exists");
  const saveFile = read("crates/consorsoffice-desktop/src/save_file.rs");
  assert.match(saveFile, /pub fn write_document_bytes\(/, "clippy.toml reason helper write_document_bytes exists");
  assert.match(read("crates/consorsoffice-desktop/Cargo.toml"), /^tempfile = "3"$/m, "tempfile dependency backs the disallowed methods");
});

test("workspace lint tables stay complete and every member inherits them", () => {
  const cargo = read("Cargo.toml");
  assert.deepEqual(parseLintTable(cargo, "workspace.lints.rust"), EXPECTED_RUST_LINTS);
  assert.deepEqual(parseLintTable(cargo, "workspace.lints.clippy"), EXPECTED_CLIPPY_LINTS);

  const members = stringArray(sectionBody(cargo, "workspace"), "members");
  const defaultMembers = stringArray(sectionBody(cargo, "workspace"), "default-members");
  assert.ok(members.length >= 5, "workspace lists all member crates");
  for (const member of defaultMembers) assert.ok(members.includes(member), `default member ${member} is a workspace member`);

  const packageNames = [];
  for (const member of members) {
    const manifestRel = `${member}/Cargo.toml`;
    assert.ok(fs.existsSync(path.join(REPO, manifestRel)), `${manifestRel} exists`);
    const manifest = read(manifestRel);
    const name = /^name\s*=\s*"([^"]+)"/m.exec(manifest)?.[1];
    assert.ok(name, `${manifestRel} declares a package name`);
    packageNames.push(name);
    assert.equal(sectionBody(manifest, "lints").trim(), "workspace = true", `${manifestRel} inherits workspace lints`);
    assert.doesNotMatch(manifest, /^\[lints\./m, `${manifestRel} does not override inherited lints`);
  }
  assert.ok(packageNames.includes("consorsoffice-desktop"), "CI excludes an existing workspace package");
  assert.ok(packageNames.includes("consorsoffice-app"), "engine Clippy scope contains the engine packages");

  const quicklook = read("apps/quicklook/rust/Cargo.toml");
  assert.match(quicklook, /^\[workspace\]\s*$/m, "Quick Look is a separate workspace");
  assert.match(quicklook, /^name = "consorsoffice-quicklook-ffi"$/m);
  assert.ok(!members.includes("apps/quicklook/rust"), "Quick Look stays outside the root workspace");
});

test("CI, pre-push, Quick Look and documented Clippy commands keep one scope and flags", () => {
  const actual = [];
  for (const name of fs.readdirSync(path.join(REPO, ".github/workflows")).filter((file) => /\.ya?ml$/.test(file)).sort(byCodeUnits)) {
    const workflow = read(`.github/workflows/${name}`);
    for (const job of workflowJobs(workflow)) {
      for (const line of job.block.split("\n")) {
        const match = /cargo clippy [^\n]+/.exec(line);
        if (!match) continue;
        const command = match[0].trim();
        assert.match(command, /--all-targets/, `${name}:${job.name} lints every target`);
        assert.match(command, / -- -D warnings$/, `${name}:${job.name} denies warnings`);
        actual.push(`${name}:${job.name}:${command}`);
      }
    }
  }
  const expected = [
    `ci.yml:rust-clippy:${ENGINE_COMMAND}`,
    `ci-full.yml:checks-rust:${ENGINE_COMMAND}`,
    `ci-full.yml:rust-windows:${ENGINE_COMMAND}`,
    `ci-full.yml:verify:${DESKTOP_COMMAND}`,
    `ci-full.yml:verify-linux:${DESKTOP_COMMAND}`,
    `ci-full.yml:verify-windows:${DESKTOP_COMMAND}`,
  ];
  assert.deepEqual(actual.sort(byCodeUnits), expected.sort(byCodeUnits));

  const prepush = buildSteps().find((step) => step.name === "Rust clippy");
  assert.ok(prepush, "check-prepush defines the Rust clippy step");
  assert.equal(`cargo ${prepush.args.join(" ")}`, ENGINE_COMMAND, "pre-push Clippy matches the CI push gate");

  const quicklookScript = read("scripts/run-quicklook-tests.mjs");
  assert.match(
    quicklookScript,
    /run\("cargo", \["clippy", "--manifest-path", manifest, "--locked", "--all-targets", "--", "-D", "warnings"\]\)/,
    "Quick Look Clippy keeps the locked all-targets deny-warnings invocation",
  );
  assert.equal(path.relative(REPO, path.join(rustRoot, "Cargo.toml")), "apps/quicklook/rust/Cargo.toml");
  assert.ok(fs.existsSync(path.join(rustRoot, "Cargo.toml")), "Quick Look manifest exists");

  const development = read("docs/DEVELOPMENT.md");
  assert.ok(development.includes(ENGINE_COMMAND), "DEVELOPMENT documents the CI engine Clippy command");
  assert.ok(development.includes(DESKTOP_COMMAND), "DEVELOPMENT documents the desktop shell Clippy command");
});
