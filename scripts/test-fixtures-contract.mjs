import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// PD-830: Contract for the fixtures/ tree. The real-corpus manifest byte/hash checks and its
// directory orphan check stay in crates/consorsoffice-formats/tests/format_pages/real_corpus_tests.rs,
// and the rendering-fidelity manifest version/sample contract stays in
// scripts/test-webui-rendering-fidelity-pd528.mjs. This guard covers the gaps between them:
// top-level inventory, empty/broken standalone files, cross-tree orphans, shared list shapes,
// and fixture paths written in code, tests or workflows.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURES = path.join(REPO, "fixtures");
const compareCodeUnits = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function walkFiles(root, skip = new Set()) {
  const out = [];
  const visit = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (skip.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.isFile()) out.push(full);
    }
  };
  visit(root);
  return out;
}

const rel = (full) => path.relative(REPO, full).split(path.sep).join("/");
const fixtureRel = (full) => path.relative(FIXTURES, full).split(path.sep).join("/");
const FIXTURE_FILES = walkFiles(FIXTURES).sort((a, b) => compareCodeUnits(rel(a), rel(b)));

const CONSUMER_ROOTS = ["scripts", "crates", ".github"];
const CONSUMER_EXTENSIONS = /\.(?:mjs|js|rs|ya?ml)$/;
const SKIP_DIRECTORIES = new Set(["node_modules", "target", "target-193", ".git"]);
const CONSUMER_TEXT = CONSUMER_ROOTS.flatMap((root) => walkFiles(path.join(REPO, root), SKIP_DIRECTORIES))
  .filter((file) => CONSUMER_EXTENSIONS.test(file))
  .map((file) => [rel(file), fs.readFileSync(file, "utf8")]);

// A negative probe passed to isSemgrepIgnored, not a repository fixture path.
const NON_REPO_FIXTURE_PROBES = new Set(["fixtures/sample.min.js"]);

test("the fixtures tree keeps the expected top-level entries and no empty or malformed standalone file", () => {
  assert.deepEqual(fs.readdirSync(FIXTURES).sort(compareCodeUnits), [
    "copilot-eval",
    "design-controls",
    "engine-oracle",
    "pii-scrub-vectors.json",
    "real-corpus",
    "rendering-fidelity",
    "sheet-coercion-parity.json",
    "sheet-name-rules.json",
  ]);

  assert.ok(FIXTURE_FILES.length > 0, "fixtures directory is not empty");
  const empty = FIXTURE_FILES.filter((file) => fs.statSync(file).size === 0).map(rel);
  assert.deepEqual(empty, [], "fixture files must not be empty");

  const brokenJson = [];
  for (const file of FIXTURE_FILES.filter((candidate) => candidate.endsWith(".json"))) {
    try {
      JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (error) {
      brokenJson.push(`${rel(file)}: ${error.message}`);
    }
  }
  assert.deepEqual(brokenJson, [], "fixture JSON files must parse");

  const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  for (const file of FIXTURE_FILES.filter((candidate) => candidate.endsWith(".png"))) {
    assert.ok(fs.readFileSync(file).subarray(0, 8).equals(PNG_SIGNATURE), `${rel(file)} must keep its PNG signature`);
  }
});

test("rendering-fidelity and design-controls directories contain no orphan files", () => {
  const renderingDir = path.join(FIXTURES, "rendering-fidelity");
  const manifest = JSON.parse(fs.readFileSync(path.join(renderingDir, "manifest.json"), "utf8"));
  const listed = Object.values(manifest.fixtures).map((name) => `rendering-fidelity/${name}`).sort(compareCodeUnits);
  const onDisk = walkFiles(renderingDir)
    .map(fixtureRel)
    .filter((name) => name !== "rendering-fidelity/manifest.json")
    .sort(compareCodeUnits);
  assert.deepEqual(onDisk, listed, "rendering-fidelity files must match the manifest list");

  const designNames = walkFiles(path.join(FIXTURES, "design-controls")).map(fixtureRel).sort(compareCodeUnits);
  assert.ok(designNames.length > 0, "design-controls baselines exist");
  for (const name of designNames) {
    const base = path.posix.basename(name);
    assert.ok(
      CONSUMER_TEXT.some(([, text]) => text.includes(base)),
      `${name} must be referenced by consumer code`,
    );
  }
});

test("shared fixture tables keep unique ids and the fields the engines read", () => {
  const vectors = JSON.parse(fs.readFileSync(path.join(FIXTURES, "pii-scrub-vectors.json"), "utf8"));
  assert.ok(Array.isArray(vectors) && vectors.length > 0, "PII vectors are a non-empty array");
  const vectorIds = new Set();
  for (const vector of vectors) {
    assert.equal(typeof vector.id, "string");
    assert.ok(vector.id.length > 0, "PII vector id is non-empty");
    assert.equal(vectorIds.has(vector.id), false, `duplicate PII vector id ${vector.id}`);
    vectorIds.add(vector.id);
    assert.equal(typeof vector.input, "string");
    assert.ok(Number.isInteger(vector.expectedCount) && vector.expectedCount >= 0, `expectedCount on ${vector.id}`);
    assert.equal(typeof vector.expectedRustJsMasked, "string");
    assert.ok(
      Array.isArray(vector.forbiddenSubstrings) && vector.forbiddenSubstrings.every((item) => typeof item === "string"),
      `forbiddenSubstrings on ${vector.id}`,
    );
  }

  const coercion = JSON.parse(fs.readFileSync(path.join(FIXTURES, "sheet-coercion-parity.json"), "utf8"));
  assert.ok(Array.isArray(coercion) && coercion.length > 0, "coercion parity entries are a non-empty array");
  const coercionIds = new Set();
  const valueTypes = new Set(["empty", "number", "text", "boolean", "error"]);
  for (const entry of coercion) {
    assert.equal(typeof entry.id, "string");
    assert.ok(entry.id.length > 0, "coercion parity id is non-empty");
    assert.equal(coercionIds.has(entry.id), false, `duplicate coercion parity id ${entry.id}`);
    coercionIds.add(entry.id);
    assert.ok(entry.cells && typeof entry.cells === "object" && !Array.isArray(entry.cells), `cells on ${entry.id}`);
    assert.ok(Object.values(entry.cells).every((value) => typeof value === "string"), `cell strings on ${entry.id}`);
    assert.equal(typeof entry.target, "string");
    assert.ok(valueTypes.has(entry.expectedType), `expectedType on ${entry.id}`);
    assert.equal(typeof entry.expectedDisplay, "string");
  }

  const rules = JSON.parse(fs.readFileSync(path.join(FIXTURES, "sheet-name-rules.json"), "utf8"));
  assert.ok(Array.isArray(rules) && rules.length > 0, "sheet name rules are a non-empty array");
  const names = new Set();
  const problems = new Set([null, "empty", "too-long", "apostrophe", "reserved", "forbidden"]);
  for (const entry of rules) {
    assert.equal(typeof entry.name, "string");
    assert.equal(names.has(entry.name), false, `duplicate sheet name rule ${JSON.stringify(entry.name)}`);
    names.add(entry.name);
    assert.ok(problems.has(entry.problem), `known problem code on ${JSON.stringify(entry.name)}`);
  }
});

test("every literal fixture path in code, tests and workflows exists", () => {
  const referencePattern = /(?<![\w/-])fixtures\/[A-Za-z0-9_./-]+/g;
  const missing = [];
  for (const [file, text] of CONSUMER_TEXT) {
    for (const match of text.matchAll(referencePattern)) {
      const token = match[0].replace(/[.,;:]+$/u, "");
      if (token === "fixtures/" || token.endsWith("/")) continue;
      if (NON_REPO_FIXTURE_PROBES.has(token)) continue;
      if (!fs.existsSync(path.join(REPO, token))) missing.push(`${file}: ${token}`);
    }
  }
  assert.deepEqual(missing, [], "fixture paths referenced by code, tests or workflows must exist");
});

test("every fixture file is referenced by a manifest or by consumer code", () => {
  const corpusManifest = JSON.parse(fs.readFileSync(path.join(FIXTURES, "real-corpus/manifest.json"), "utf8"));
  const corpusPaths = new Set(corpusManifest.documents.map((entry) => `fixtures/real-corpus/${entry.path}`));
  const oracleManifest = JSON.parse(fs.readFileSync(path.join(FIXTURES, "engine-oracle/manifest.json"), "utf8"));
  const oraclePaths = new Set(oracleManifest.documents.map((entry) => entry.path));
  const renderingManifest = JSON.parse(fs.readFileSync(path.join(FIXTURES, "rendering-fidelity/manifest.json"), "utf8"));
  const renderingPaths = new Set(
    Object.values(renderingManifest.fixtures).map((name) => `fixtures/rendering-fidelity/${name}`),
  );
  const manifests = new Set([
    "fixtures/engine-oracle/manifest.json",
    "fixtures/real-corpus/manifest.json",
    "fixtures/rendering-fidelity/manifest.json",
  ]);
  const consumers = CONSUMER_TEXT.map(([, text]) => text);

  const orphans = [];
  for (const file of FIXTURE_FILES) {
    const relPath = rel(file);
    if (corpusPaths.has(relPath) || oraclePaths.has(relPath) || renderingPaths.has(relPath)) continue;
    if (relPath.startsWith("fixtures/real-corpus/") && relPath !== "fixtures/real-corpus/manifest.json") {
      orphans.push(relPath);
      continue;
    }
    const base = path.posix.basename(relPath);
    const referenced = consumers.some(
      (text) => text.includes(relPath) || (!manifests.has(relPath) && text.includes(base)),
    );
    if (!referenced) orphans.push(relPath);
  }
  assert.deepEqual(orphans, [], "fixture files must be referenced by a manifest or consumer code");
});
