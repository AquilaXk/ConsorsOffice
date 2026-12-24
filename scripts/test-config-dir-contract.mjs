// Contract tests for every file under config/: inventory, JSON syntax, schema notation, internal
// path references, and code/script reference closure. Per-file validators remain the source of
// truth; this suite pins the directory boundary and the cross-file references.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { checkConfig, resolveGitExecutable } from "./verify-rhwp-upstream.mjs";
import { checkRhwpPatchDirCoverage, checkRhwpPatchRecord, loadRhwpPatches } from "./rhwp-local-patches.mjs";
import { loadLocalPatches } from "./rhwp-svg2pdf.mjs";
import { checkManifestStructure, readManifest, verifyOverrides } from "./hwp-studio-overrides.mjs";
import { readKoOverrides } from "./hwp-studio-ko-overrides.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const GIT = resolveGitExecutable();
const compareCodeUnits = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const OID_RE = /^[0-9a-f]{40}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const CONFIG_FILES = {
  "config/rhwp-local-patches.json": { schemaVersion: 1 },
  "config/rhwp-studio-ko-overrides.json": { schemaVersion: null },
  "config/rhwp-studio-overrides.json": { schemaVersion: 1 },
  "config/rhwp-upstream.json": { schemaVersion: null },
  "config/svg2pdf-local-patches.json": { schemaVersion: 1 },
};
const REFERENCE_SCAN_EXTENSIONS = [".mjs", ".js", ".ts", ".tsx", ".rs", ".yml", ".yaml", ".toml", ".sh", ".ps1"];
const REFERENCE_SKIP_PREFIXES = ["docs/", "docs-site/", "fixtures/", "third_party/", "vendor/", "assets/"];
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
  if (rel.startsWith(REFERENCE_SKIP_PREFIXES)) return false;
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

function patchRecordProblems(rel, files, kind) {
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
    if (kind === "rhwp") {
      if (!Array.isArray(record.patches) || record.patches.length === 0) {
        errors.push(`${rel}: ${target} lists no patch`);
        continue;
      }
      for (const patch of record.patches) {
        if (
          !isPlainObject(patch)
          || typeof patch.id !== "string"
          || patch.id.trim() === ""
          || typeof patch.file !== "string"
          || !patch.file.startsWith("patches/rhwp/")
          || typeof patch.summary !== "string"
          || patch.summary.trim() === ""
        ) {
          errors.push(`${rel}: ${target} has a malformed patch entry`);
        }
      }
    } else if (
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

function schemaProblems(rel, doc, upstream) {
  const spec = CONFIG_FILES[rel];
  if (!spec) return [`${rel}: unregistered config file`];
  if (!isPlainObject(doc)) return [`${rel}: top-level JSON value must be an object`];
  const errors = [];
  if (spec.schemaVersion !== null) {
    if (doc.schemaVersion !== spec.schemaVersion) errors.push(`${rel}: schemaVersion must be ${spec.schemaVersion}`);
  } else if (Object.prototype.hasOwnProperty.call(doc, "schemaVersion")) {
    errors.push(`${rel}: must not declare schemaVersion`);
  }
  switch (rel) {
    case "config/rhwp-upstream.json": {
      for (const key of ["name", "url", "path", "commit", "version", "rustToolchain", "wasmPackVersion", "license"]) {
        if (typeof doc[key] !== "string" || doc[key].trim() === "") errors.push(`${rel}: ${key} must be a non-empty string`);
      }
      errors.push(...checkConfig(doc));
      break;
    }
    case "config/rhwp-studio-overrides.json": {
      if (!isPlainObject(doc.upstream)) {
        errors.push(`${rel}: upstream must be an object`);
      } else {
        if (doc.upstream.version !== upstream?.version || doc.upstream.commit !== upstream?.commit) {
          errors.push(`${rel}: upstream version/commit must match config/rhwp-upstream.json`);
        }
        for (const tableName of ["counterparts", "assets"]) {
          const table = doc.upstream[tableName];
          if (!isPlainObject(table) || Object.keys(table).length === 0) {
            errors.push(`${rel}: upstream.${tableName} must be a non-empty object`);
            continue;
          }
          for (const [name, sha] of Object.entries(table)) {
            if (!SHA256_RE.test(String(sha))) errors.push(`${rel}: upstream.${tableName}['${name}'] must be a SHA-256`);
          }
        }
      }
      if (!Array.isArray(doc.overrides)) errors.push(`${rel}: overrides must be an array`);
      if (!Array.isArray(doc.assetOverrides)) errors.push(`${rel}: assetOverrides must be an array`);
      if (doc.verbatimAssets !== undefined && !Array.isArray(doc.verbatimAssets)) errors.push(`${rel}: verbatimAssets must be an array`);
      break;
    }
    case "config/rhwp-studio-ko-overrides.json": {
      for (const [key, value] of Object.entries(doc)) {
        if (key.trim() === "") errors.push(`${rel}: override key must not be empty`);
        if (typeof value !== "string" || value.trim() === "") errors.push(`${rel}: override value for ${key} must be a non-empty string`);
      }
      break;
    }
    case "config/rhwp-local-patches.json":
      errors.push(...patchRecordProblems(rel, doc.files, "rhwp"));
      break;
    case "config/svg2pdf-local-patches.json":
      errors.push(...patchRecordProblems(rel, doc.files, "svg2pdf"));
      break;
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
  const upstream = readJson("config/rhwp-upstream.json");
  for (const rel of Object.keys(CONFIG_FILES).sort(compareCodeUnits)) {
    const problems = schemaProblems(rel, readJson(rel), upstream);
    assert.deepEqual(problems, [], `${rel} schema problems: ${problems.join("; ")}`);
  }

  assert.deepEqual(checkConfig(upstream), []);
  const rhwpPatches = loadRhwpPatches(REPO);
  assert.ok(rhwpPatches.size > 0, "rhwp local patch record must not be empty");
  assert.deepEqual(checkRhwpPatchRecord(REPO, rhwpPatches), []);
  assert.deepEqual(checkRhwpPatchDirCoverage(REPO, rhwpPatches), []);

  const svg2pdfPatches = loadLocalPatches(REPO);
  assert.ok(svg2pdfPatches.size > 0, "svg2pdf local patch record must not be empty");
  for (const rel of svg2pdfPatches.keys()) {
    assert.ok(fs.existsSync(path.join(REPO, "vendor/svg2pdf", rel)), `config/svg2pdf-local-patches.json references missing vendor/svg2pdf/${rel}`);
  }

  assert.deepEqual(checkManifestStructure(REPO, readManifest(REPO)), []);
  assert.deepEqual(verifyOverrides(REPO, upstream), []);
  assert.deepEqual(readKoOverrides(REPO), readJson("config/rhwp-studio-ko-overrides.json"));

  const link = git(["ls-files", "-s", "--", upstream.path]).stdout.trim();
  assert.match(link, new RegExp(`^160000 ${upstream.commit} `), `${upstream.path} must be the gitlink pinned by config/rhwp-upstream.json`);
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
  const upstream = readJson("config/rhwp-upstream.json");
  assert.ok(schemaProblems("config/unknown.json", {}, upstream).some((e) => e.includes("unregistered")));
  assert.ok(schemaProblems("config/rhwp-local-patches.json", { schemaVersion: 2, files: {} }, upstream).some((e) => e.includes("schemaVersion must be 1")));
  assert.ok(schemaProblems("config/svg2pdf-local-patches.json", { files: {} }, upstream).some((e) => e.includes("schemaVersion must be 1")));
  assert.ok(schemaProblems("config/rhwp-upstream.json", { ...upstream, schemaVersion: 1 }, upstream).some((e) => e.includes("must not declare schemaVersion")));
  assert.ok(schemaProblems("config/rhwp-studio-overrides.json", { schemaVersion: 1, upstream: { ...upstream.upstream, commit: "0".repeat(40), counterparts: {}, assets: {} }, overrides: [], assetOverrides: [] }, upstream).length > 0);

  assert.equal(isReferenceSource("scripts/test-example.mjs"), false);
  assert.equal(isReferenceSource("docs/example.md"), false);
  const refs = scanConfigReferences(
    new Map([
      ["scripts/example.mjs", 'const a = "config/rhwp-upstream.json";\nconst b = "config/missing.json";\nconst c = "https://example.invalid/config/2";\n'],
    ]),
  );
  assert.deepEqual([...refs.keys()].sort(compareCodeUnits), ["config/missing.json", "config/rhwp-upstream.json"]);
  const problems = configReferenceProblems(refs, new Set(["config/rhwp-upstream.json", "config/rhwp-local-patches.json"]), (rel) => rel === "config/rhwp-upstream.json");
  assert.ok(problems.some((e) => e.includes("config/missing.json") && e.includes("does not exist")));
  assert.ok(problems.some((e) => e.includes("config/missing.json") && e.includes("not registered")));
  assert.ok(problems.some((e) => e.includes("config/rhwp-local-patches.json") && e.includes("not referenced")));
});
