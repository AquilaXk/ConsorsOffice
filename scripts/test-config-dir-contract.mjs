// Contract tests for every file under config/: inventory, JSON syntax, schema notation, internal
// path references, and code/script reference closure.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { resolveGitExecutable } from "./git-utils.mjs";
import { loadLocalPatches } from "./rhwp-svg2pdf.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const GIT = resolveGitExecutable();
const compareCodeUnits = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const OID_RE = /^[0-9a-f]{40}$/;
const CONFIG_FILES = {
  "config/svg2pdf-local-patches.json": { schemaVersion: 1 },
};
const REFERENCE_SCAN_EXTENSIONS = [".mjs", ".js", ".ts", ".tsx", ".rs", ".yml", ".yaml", ".toml", ".sh", ".ps1"];
const REFERENCE_SKIP_PREFIXES = ["docs/", "docs-site/", "fixtures/", "vendor/", "assets/"];
const CONFIG_REF_RE = /(?<![A-Za-z0-9_./-])config\/[A-Za-z0-9_.-]+\.(?:json|ya?ml|toml|ini|conf)/g;

function git(args) {
  const result = spawnSync(GIT, args, { cwd: REPO, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status !== 0) assert.fail(`git ${args.join(" ")} failed (${result.status}): ${result.stderr}`);
  return result;
}

function trackedFiles() {
  return git(["ls-files"]).stdout.split("\n").filter(Boolean).sort(compareCodeUnits);
}

function readJson(rel) {
  return JSON.parse(fs.readFileSync(path.join(REPO, rel), "utf8"));
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isReferenceSource(rel) {
  if (REFERENCE_SKIP_PREFIXES.some((prefix) => rel.startsWith(prefix))) return false;
  if (rel.startsWith("scripts/test-") || rel.startsWith("scripts/test-support/") || rel.startsWith("scripts/webkit-dom/")) return false;
  if (rel.includes("/tests/") || rel.endsWith("_tests.rs")) return false;
  return REFERENCE_SCAN_EXTENSIONS.some((ext) => rel.endsWith(ext));
}

function scanConfigReferences(sources) {
  const refs = new Map();
  for (const [rel, text] of sources) {
    for (const match of text.matchAll(CONFIG_REF_RE)) {
      const ref = match[0];
      if (!refs.has(ref)) refs.set(ref, new Set());
      refs.get(ref).add(rel);
    }
  }
  return refs;
}

function configReferenceProblems(refs, knownFiles, exists) {
  const errors = [];
  for (const [ref, files] of [...refs].sort(([a], [b]) => compareCodeUnits(a, b))) {
    const list = [...files].sort(compareCodeUnits).join(", ");
    if (!exists(ref)) errors.push(`${ref} referenced by ${list} does not exist`);
    if (!knownFiles.has(ref)) errors.push(`${ref} referenced by ${list} is not registered in the config directory contract`);
  }
  for (const rel of [...knownFiles].sort(compareCodeUnits)) {
    if (!refs.has(rel)) errors.push(`${rel} is not referenced by any code or script`);
  }
  return errors;
}

function patchRecordProblems(rel, files) {
  const errors = [];
  if (!isPlainObject(files) || Object.keys(files).length === 0) return [`${rel}: files must be a non-empty object`];
  for (const [target, record] of Object.entries(files)) {
    if (!isPlainObject(record)) {
      errors.push(`${rel}: ${target} must be an object`);
      continue;
    }
    if (!OID_RE.test(String(record.base)) || !OID_RE.test(String(record.patched)) || record.base === record.patched) {
      errors.push(`${rel}: ${target} needs two different 40-hex blob ids (base, patched)`);
    }
    if (
      typeof record.id !== "string"
      || record.id.trim() === ""
      || typeof record.summary !== "string"
      || record.summary.trim() === ""
    ) {
      errors.push(`${rel}: ${target} needs an id and a summary`);
    }
  }
  return errors;
}

function schemaProblems(rel, doc) {
  const spec = CONFIG_FILES[rel];
  if (!spec) return [`${rel}: unregistered config file`];
  if (!isPlainObject(doc)) return [`${rel}: top-level JSON value must be an object`];
  const errors = [];
  if (doc.schemaVersion !== spec.schemaVersion) errors.push(`${rel}: schemaVersion must be ${spec.schemaVersion}`);
  if (rel === "config/svg2pdf-local-patches.json") {
    errors.push(...patchRecordProblems(rel, doc.files));
  }
  return errors;
}

test("config directory contains exactly the registered files and every file is valid JSON", () => {
  const tracked = git(["ls-files", "config"]).stdout.split("\n").filter(Boolean).sort(compareCodeUnits);
  assert.deepEqual(tracked, Object.keys(CONFIG_FILES).sort(compareCodeUnits), "config/ inventory differs from the contract");
  for (const rel of tracked) {
    const full = path.join(REPO, rel);
    assert.ok(fs.statSync(full).isFile(), `${rel} must be a regular file`);
    assert.ok(rel.endsWith(".json"), `${rel} must use the JSON config format`);
    assert.doesNotThrow(() => JSON.parse(fs.readFileSync(full, "utf8")), `${rel} must parse as JSON`);
  }
});

test("every config document keeps its schema notation and per-file validators pass", () => {
  for (const rel of Object.keys(CONFIG_FILES).sort(compareCodeUnits)) {
    const problems = schemaProblems(rel, readJson(rel));
    assert.deepEqual(problems, [], `${rel} schema problems: ${problems.join("; ")}`);
  }

  const svg2pdfPatches = loadLocalPatches(REPO);
  assert.ok(svg2pdfPatches.size > 0, "svg2pdf local patch record must not be empty");
  for (const rel of svg2pdfPatches.keys()) {
    assert.ok(fs.existsSync(path.join(REPO, "vendor/svg2pdf", rel)), `config/svg2pdf-local-patches.json references missing vendor/svg2pdf/${rel}`);
  }
});

test("every config path referenced by code or scripts exists and every config file is referenced", () => {
  const files = trackedFiles();
  const sources = new Map();
  for (const rel of files) {
    if (isReferenceSource(rel)) sources.set(rel, fs.readFileSync(path.join(REPO, rel), "utf8"));
  }
  const refs = scanConfigReferences(sources);
  const problems = configReferenceProblems(refs, new Set(Object.keys(CONFIG_FILES)), (rel) => fs.existsSync(path.join(REPO, rel)));
  assert.deepEqual(problems, []);
});

test("schema and reference guards reject drifted or orphan config entries", () => {
  assert.ok(schemaProblems("config/unknown.json", {}).some((e) => e.includes("unregistered")));
  assert.ok(schemaProblems("config/svg2pdf-local-patches.json", { files: {} }).some((e) => e.includes("schemaVersion must be 1")));

  assert.equal(isReferenceSource("scripts/test-example.mjs"), false);
  assert.equal(isReferenceSource("docs/example.md"), false);
  const refs = scanConfigReferences(
    new Map([
      ["scripts/example.mjs", 'const a = "config/svg2pdf-local-patches.json";\nconst b = "config/missing.json";\nconst c = "https://example.invalid/config/2";\n'],
    ]),
  );
  assert.deepEqual([...refs.keys()].sort(compareCodeUnits), ["config/missing.json", "config/svg2pdf-local-patches.json"]);
  const problems = configReferenceProblems(refs, new Set(["config/svg2pdf-local-patches.json", "config/other.json"]), (rel) => rel === "config/svg2pdf-local-patches.json");
  assert.ok(problems.some((e) => e.includes("config/missing.json") && e.includes("does not exist")));
  assert.ok(problems.some((e) => e.includes("config/missing.json") && e.includes("not registered")));
  assert.ok(problems.some((e) => e.includes("config/other.json") && e.includes("not referenced")));
});
