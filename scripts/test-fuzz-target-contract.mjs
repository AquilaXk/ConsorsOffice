// Contract for the isolated cargo-fuzz package under fuzz/ (PD-815): every declared target has a
// source file with the libFuzzer entry points, the standalone lockfile resolves the engine crate's
// current direct dependencies, and the nightly smoke workflow seeds every target from an existing
// corpus directory with bounded libFuzzer limits.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));

const EXPECTED_TARGETS = [
  "decode_docx",
  "decode_hwp_hwpx",
  "decode_odf",
  "decode_pages",
  "decode_pdf",
  "decode_pptx",
  "decode_xls",
  "decode_xlsx",
];

const EXPECTED_SEEDS = {
  decode_docx: ["fixtures/real-corpus/docx"],
  decode_xlsx: ["fixtures/real-corpus/xlsx"],
  decode_xls: ["fixtures/real-corpus/xls"],
  decode_pptx: ["fixtures/real-corpus/pptx"],
  decode_odf: ["fixtures/real-corpus/odt", "fixtures/real-corpus/ods", "fixtures/real-corpus/odp"],
  decode_pages: ["crates/consorsoffice-formats/tests/fixtures/pages"],
  decode_pdf: ["fixtures/real-corpus/pdf"],
  decode_hwp_hwpx: ["fixtures/real-corpus/hwp", "fixtures/real-corpus/hwpx"],
};

function sortCodeUnits(values) {
  return [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function sectionText(toml, name) {
  const lines = toml.split(/\r?\n/);
  const header = `[${name}]`;
  const start = lines.findIndex((line) => line.trim() === header);
  if (start < 0) return "";
  const body = [];
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^\[/.test(lines[i])) break;
    body.push(lines[i]);
  }
  return body.join("\n");
}

function stringValue(block, key) {
  for (const line of block.split(/\r?\n/)) {
    const match = /^\s*([A-Za-z0-9_-]+)\s*=\s*"([^"]+)"\s*$/.exec(line);
    if (match && match[1] === key) return match[2];
  }
  return null;
}

function booleanValue(block, key) {
  for (const line of block.split(/\r?\n/)) {
    const match = /^\s*([A-Za-z0-9_-]+)\s*=\s*(true|false)\s*$/.exec(line);
    if (match && match[1] === key) return match[2] === "true";
  }
  return null;
}

function parseBins(toml) {
  return toml
    .split(/^\[\[bin\]\]\s*$/m)
    .slice(1)
    .map((chunk) => chunk.split(/^\[/m)[0])
    .map((block) => ({
      name: stringValue(block, "name"),
      path: stringValue(block, "path"),
      test: booleanValue(block, "test"),
      doc: booleanValue(block, "doc"),
      bench: booleanValue(block, "bench"),
    }));
}

function parseDependencyNames(manifest) {
  const names = [];
  for (const rawLine of sectionText(manifest, "dependencies").split("\n")) {
    const match = /^([A-Za-z0-9_-]+)\s*=/.exec(rawLine.trim());
    if (match) names.push(match[1]);
  }
  return names;
}

function parseLockPackages(lock) {
  return lock
    .split(/\r?\n\[\[package\]\]\r?\n/)
    .slice(1)
    .map((block) => ({
      name: stringValue(block, "name"),
      version: stringValue(block, "version"),
      dependencies: [...(/\r?\ndependencies = \[\r?\n([\s\S]*?)\r?\n\]/.exec(block)?.[1] ?? "").matchAll(/"([^"]+)"/g)].map(
        (match) => match[1],
      ),
    }));
}

const fuzzManifest = read("fuzz/Cargo.toml");
const bins = parseBins(fuzzManifest);

test("fuzz package declares eight isolated targets whose source files exist with the libFuzzer entry macro", () => {
  assert.match(read("Cargo.toml"), /^exclude = \["fuzz"\]$/m, "root workspace excludes the isolated fuzz package");
  assert.equal(stringValue(sectionText(fuzzManifest, "package"), "name"), "consorsoffice-fuzz");
  assert.equal(booleanValue(sectionText(fuzzManifest, "package"), "publish"), false);
  assert.equal(booleanValue(sectionText(fuzzManifest, "package.metadata"), "cargo-fuzz"), true);
  assert.match(fuzzManifest, /^\[workspace\]\s*$/m, "fuzz package has its own workspace root");
  assert.match(
    sectionText(fuzzManifest, "dependencies"),
    /^libfuzzer-sys = "0\.4"$/m,
    "fuzz package depends on libfuzzer-sys 0.4",
  );
  const formatsPath = /^consorsoffice-formats\s*=\s*\{\s*path\s*=\s*"([^"]+)"\s*\}$/m.exec(
    sectionText(fuzzManifest, "dependencies"),
  )?.[1];
  assert.equal(formatsPath, "../crates/consorsoffice-formats");
  assert.ok(fs.existsSync(path.resolve(REPO, "fuzz", formatsPath, "Cargo.toml")), "engine path dependency exists");

  assert.equal(bins.length, 8, "fuzz/Cargo.toml declares eight [[bin]] targets");
  assert.deepEqual(sortCodeUnits(bins.map((bin) => bin.name)), EXPECTED_TARGETS);
  assert.equal(new Set(bins.map((bin) => bin.name)).size, bins.length, "target names are unique");
  assert.equal(new Set(bins.map((bin) => bin.path)).size, bins.length, "target paths are unique");

  const targetDir = path.join(REPO, "fuzz", "fuzz_targets");
  const sourceFiles = fs
    .readdirSync(targetDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".rs"))
    .map((entry) => entry.name);
  assert.deepEqual(sortCodeUnits(sourceFiles), sortCodeUnits(bins.map((bin) => `${bin.name}.rs`)));

  for (const bin of bins) {
    const relPath = `fuzz/${bin.path}`;
    assert.equal(bin.path, `fuzz_targets/${bin.name}.rs`, `${bin.name} maps to its own source file`);
    assert.equal(bin.test, false, `${bin.name} disables cargo test`);
    assert.equal(bin.doc, false, `${bin.name} disables cargo doc`);
    assert.equal(bin.bench, false, `${bin.name} disables cargo bench`);
    const source = read(relPath);
    assert.match(source, /^\s*#!\[no_main\]/, `${relPath} declares no_main`);
    assert.match(source, /^\s*use libfuzzer_sys::fuzz_target;$/m, `${relPath} imports fuzz_target`);
    assert.equal((source.match(/\bfuzz_target!\(/g) ?? []).length, 1, `${relPath} defines one fuzz_target!`);
    assert.match(source, /data\.len\(\) > 2 \* 1024 \* 1024/, `${relPath} bounds input size before decoding`);
  }
});

test("fuzz lockfile resolves the engine crate's current direct dependencies and workspace version", () => {
  const lock = read("fuzz/Cargo.lock");
  assert.match(lock, /^version = 4$/m, "fuzz lockfile uses lock format 4");
  const packages = parseLockPackages(lock);
  const fuzzyFuzz = packages.filter((pkg) => pkg.name === "consorsoffice-fuzz");
  assert.equal(fuzzyFuzz.length, 1);
  assert.equal(fuzzyFuzz[0].version, "0.0.0");
  assert.deepEqual(sortCodeUnits(fuzzyFuzz[0].dependencies), ["consorsoffice-formats", "libfuzzer-sys"]);

  const formatsLock = packages.filter((pkg) => pkg.name === "consorsoffice-formats");
  assert.equal(formatsLock.length, 1, "fuzz lockfile has one engine crate package");
  const workspaceVersion = /^\[workspace\.package\]\s*\n(?:.*\n)*?^version = "([^"]+)"$/m.exec(read("Cargo.toml"))?.[1];
  assert.ok(workspaceVersion, "root Cargo.toml declares the workspace version");
  assert.equal(formatsLock[0].version, workspaceVersion, "fuzz lockfile tracks the workspace version");

  const manifestDeps = parseDependencyNames(read("crates/consorsoffice-formats/Cargo.toml"));
  assert.ok(manifestDeps.length > 0);
  const lockDeps = sortCodeUnits(formatsLock[0].dependencies.map((dependency) => dependency.split(/\s+/)[0]));
  assert.deepEqual(
    lockDeps,
    sortCodeUnits(manifestDeps),
    "fuzz/Cargo.lock lists every current engine dependency and no removed one",
  );
  const packageNames = new Set(packages.map((pkg) => pkg.name));
  for (const dependency of lockDeps) {
    assert.ok(packageNames.has(dependency), `fuzz/Cargo.lock resolves ${dependency}`);
  }
});

test("fuzz workflow matrix covers every target and every seed directory matches the pinned corpus", () => {
  const workflow = read(".github/workflows/fuzz-smoke.yml");
  assert.match(workflow, /^on:\s*\n\s+schedule:\s*\n\s+- cron:\s*["']0 19 \* \* \*["']\s*$/m);
  assert.match(workflow, /^ {2}workflow_dispatch:\s*$/m);
  assert.match(workflow, /description:\s*"libFuzzer max_total_time per target in seconds"/);
  assert.match(workflow, /^\s+default:\s*"60"\s*$/m);
  assert.match(workflow, /^permissions:\s*\n\s+contents:\s*read\s*$/m);
  assert.match(workflow, /^\s+fail-fast:\s*false\s*$/m);
  const timeoutMatch = /^\s+timeout-minutes:\s+(\d+)\s*$/m.exec(workflow);
  assert.ok(timeoutMatch, "fuzz workflow declares timeout-minutes");
  assert.ok(
    Number(timeoutMatch[1]) >= 45,
    `fuzz workflow timeout-minutes (${timeoutMatch[1]}) must allow cold nightly sanitizer builds (>= 45)`,
  );
  assert.match(workflow, /^\s+CARGO_INCREMENTAL:\s*"0"\s*$/m);
  assert.match(workflow, /^\s+CARGO_PROFILE_RELEASE_DEBUG:\s*"1"\s*$/m);
  assert.match(workflow, /^\s+CARGO_PROFILE_RELEASE_LTO:\s*"off"\s*$/m);
  assert.match(workflow, /^\s+CARGO_PROFILE_RELEASE_CODEGEN_UNITS:\s*"16"\s*$/m);

  const matrixBlock = workflow.slice(workflow.indexOf("matrix:"), workflow.indexOf("steps:"));
  const lines = matrixBlock.split("\n");
  const matrix = [];
  for (let i = 0; i < lines.length; i += 1) {
    const target = /^\s*-\s+target:\s*(\S+)\s*$/.exec(lines[i])?.[1];
    if (!target) continue;
    const seeds = /^\s+seeds:\s*(.+?)\s*$/.exec(lines[i + 1] ?? "")?.[1];
    assert.ok(seeds, `matrix target ${target} declares seeds`);
    matrix.push({ target, seeds: seeds.split(/\s+/).filter(Boolean) });
  }
  assert.deepEqual(sortCodeUnits(matrix.map((entry) => entry.target)), EXPECTED_TARGETS);
  assert.equal(new Set(matrix.map((entry) => entry.target)).size, matrix.length);

  const manifest = JSON.parse(read("fixtures/real-corpus/manifest.json"));
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.documents.length, manifest.totalDocuments);
  assert.equal(
    Object.values(manifest.countsByFormat).reduce((sum, count) => sum + count, 0),
    manifest.totalDocuments,
  );

  for (const { target, seeds } of matrix) {
    assert.deepEqual(seeds, EXPECTED_SEEDS[target], `${target} seeds the expected corpus directories`);
    for (const seedRel of seeds) {
      const dir = path.join(REPO, seedRel);
      assert.ok(fs.existsSync(dir), `${target} seed directory ${seedRel} exists`);
      assert.ok(fs.statSync(dir).isDirectory(), `${seedRel} is a directory`);
      const files = fs.readdirSync(dir, { withFileTypes: true });
      assert.equal(files.filter((entry) => entry.isDirectory()).length, 0, `${seedRel} has no subdirectories`);
      const seedFiles = files.filter((entry) => entry.isFile()).map((entry) => entry.name);
      assert.ok(seedFiles.length > 0, `${seedRel} contains seed files`);

      if (target === "decode_pages") {
        assert.equal(seedRel, "crates/consorsoffice-formats/tests/fixtures/pages");
        assert.equal(seedFiles.length, 5, "Pages target keeps five checked-in seeds");
        assert.ok(seedFiles.every((name) => name.endsWith(".pages")), "Pages seeds use the .pages extension");
      } else {
        const format = path.posix.basename(seedRel);
        assert.equal(seedRel, `fixtures/real-corpus/${format}`);
        assert.equal(seedFiles.length, manifest.countsByFormat[format], `${seedRel} count matches manifest`);
        assert.ok(seedFiles.every((name) => path.posix.extname(name) === `.${format}`), `${seedRel} extensions match`);
        const manifestEntries = manifest.documents.filter((entry) => entry.format === format);
        assert.equal(manifestEntries.length, seedFiles.length);
        for (const entry of manifestEntries) {
          assert.ok(seedFiles.includes(path.posix.basename(entry.path)), `${entry.path} is present in ${seedRel}`);
        }
      }
    }
  }
});

test("fuzz workflow runs bounded nightly libFuzzer over temporary seeds and ignores fuzz outputs", () => {
  const workflow = read(".github/workflows/fuzz-smoke.yml");
  assert.match(workflow, /rustup toolchain install nightly --profile minimal/);
  assert.match(workflow, /cargo \+nightly install cargo-fuzz --locked/);
  assert.match(workflow, /workspaces:\s*fuzz -> target/);
  assert.match(workflow, /key:\s*fuzz-nightly-\$\{\{\s*matrix\.target\s*\}\}/);
  assert.match(workflow, /save-if:\s*\$\{\{\s*github\.event_name\s*!=\s*'pull_request'\s*\}\}/);
  assert.match(workflow, /TARGET:\s*\$\{\{\s*matrix\.target\s*\}\}/);
  assert.match(workflow, /SEED_DIRS:\s*\$\{\{\s*matrix\.seeds\s*\}\}/);
  assert.match(workflow, /FUZZ_SECONDS:\s*\$\{\{\s*inputs\.seconds_per_target \|\| '60'\s*\}\}/);
  assert.ok(workflow.includes('if ! [[ "$FUZZ_SECONDS" =~ ^[1-9][0-9]*$ ]]; then'), "seconds input rejects non-positive integers");
  assert.match(workflow, /CORPUS_DIR="\$RUNNER_TEMP\/fuzz-corpus-\$TARGET"/);
  assert.match(workflow, /for dir in \$SEED_DIRS; do/);
  assert.match(workflow, /cp -f "\$dir"\/\* "\$CORPUS_DIR\/"/);
  assert.match(workflow, /cargo \+nightly fuzz run "\$TARGET" "\$CORPUS_DIR" --/);
  assert.match(workflow, /-max_total_time="\$FUZZ_SECONDS"/);
  assert.match(workflow, /-timeout=15/);
  assert.match(workflow, /-rss_limit_mb=2048/);
  assert.match(workflow, /if:\s*failure\(\)/);
  assert.match(workflow, /path:\s*fuzz\/artifacts\/\$\{\{\s*matrix\.target\s*\}\}/);

  const ignore = read("fuzz/.gitignore").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  assert.deepEqual(sortCodeUnits(ignore), ["artifacts", "corpus", "coverage", "target"]);
});

test("deterministic mutation smoke covers every declared fuzz target", () => {
  const source = read("crates/consorsoffice-formats/tests/format_pages/real_corpus_tests.rs");
  const start = source.indexOf("fn real_corpus_fuzz_mutation_smoke_all_eight_targets()");
  assert.ok(start >= 0, "deterministic mutation smoke exists");
  const block = source.slice(start);
  for (const target of EXPECTED_TARGETS) {
    assert.ok(block.includes(`decode_${target.slice("decode_".length)}`), `mutation smoke names ${target}`);
  }
});
