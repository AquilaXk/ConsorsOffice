import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const SKIP_DIRS = new Set([
  ".astro",
  ".build",
  ".git",
  ".scratch",
  ".worktrees",
  "coverage",
  "dist",
  "node_modules",
  "release-build",
  "target",
  "third_party",
]);
const SKIP_PATHS = new Set(["crates/consorsoffice-app/ui/hwp-studio"]);
const DEP_FIELDS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];
const ENTRY_FIELDS = ["main", "module", "types", "typings", "browser"];
const JS_EXTENSIONS = new Set([".js", ".mjs", ".cjs"]);
const ENGINE_PROBES = [
  "18.0.0",
  "20.0.0",
  "20.19.0",
  "20.20.0",
  "20.99.99",
  "21.0.0",
  "22.0.0",
  "22.12.0",
  "22.13.0",
  "22.19.0",
  "22.22.1",
  "22.23.3",
  "22.23.4",
  "22.24.0",
  "22.99.99",
  "23.0.0",
  "23.5.0",
  "24.0.0",
  "26.15.0",
];

function compareCodeUnits(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function normalizeRel(rel) {
  return rel.split(path.sep).join("/");
}

function findPackageFiles(root, baseName) {
  const found = [];
  const walk = (dir, relDir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name) || SKIP_PATHS.has(rel)) continue;
        walk(path.join(dir, entry.name), rel);
      } else if (entry.isFile() && entry.name === baseName) {
        found.push(normalizeRel(rel));
      }
    }
  };
  walk(root, "");
  return found.sort(compareCodeUnits);
}

function parseVersion(raw) {
  const match = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:[-+].*)?$/.exec(String(raw).trim());
  if (!match) return null;
  return { major: Number(match[1]), minor: Number(match[2] ?? 0), patch: Number(match[3] ?? 0) };
}

function compareVersions(a, b) {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  return a.patch - b.patch;
}

function comparatorPredicate(token) {
  const cleaned = token.trim();
  if (!cleaned || cleaned === "*" || cleaned === "x" || cleaned === "X") return () => true;
  const operatorMatch = /^(>=|<=|>|<|=|\^|~)?(.+)$/.exec(cleaned);
  if (!operatorMatch) return null;
  const [, operator = "", rawVersion] = operatorMatch;
  if (!/^\d+(?:\.\d+){0,2}$/.test(rawVersion)) return null;
  const parts = rawVersion.split(".").map(Number);
  const base = { major: parts[0], minor: parts[1] ?? 0, patch: parts[2] ?? 0 };
  const given = parts.length;
  if (operator === "^") {
    if (base.major > 0) {
      return (v) => compareVersions(v, base) >= 0 && v.major === base.major;
    }
    if (base.minor > 0 || given === 1) {
      const upper = { major: 0, minor: base.minor + 1, patch: 0 };
      return (v) => compareVersions(v, base) >= 0 && compareVersions(v, upper) < 0;
    }
    const upper = { major: 0, minor: 0, patch: base.patch + 1 };
    return (v) => compareVersions(v, base) >= 0 && compareVersions(v, upper) < 0;
  }
  if (operator === "~") {
    const upper = { major: base.major, minor: base.minor + 1, patch: 0 };
    return (v) => compareVersions(v, base) >= 0 && compareVersions(v, upper) < 0;
  }
  if (operator === ">=") return (v) => compareVersions(v, base) >= 0;
  if (operator === ">") return (v) => compareVersions(v, base) > 0;
  if (operator === "<=") return (v) => compareVersions(v, base) <= 0;
  if (operator === "<") return (v) => compareVersions(v, base) < 0;
  if (operator === "=") return (v) => compareVersions(v, base) === 0;
  if (given === 1) {
    const upper = { major: base.major + 1, minor: 0, patch: 0 };
    return (v) => compareVersions(v, base) >= 0 && compareVersions(v, upper) < 0;
  }
  if (given === 2) {
    const upper = { major: base.major, minor: base.minor + 1, patch: 0 };
    return (v) => compareVersions(v, base) >= 0 && compareVersions(v, upper) < 0;
  }
  return (v) => compareVersions(v, base) === 0;
}

function parseRange(range) {
  if (typeof range !== "string" || !range.trim()) return null;
  const alternatives = [];
  for (const rawAlternative of range.split("||")) {
    const alternative = rawAlternative.trim().replace(/(>=|<=|>|<|=|\^|~)\s+/g, "$1");
    if (!alternative) return null;
    const predicates = [];
    for (const token of alternative.split(/\s+/)) {
      const predicate = comparatorPredicate(token);
      if (!predicate) return null;
      predicates.push(predicate);
    }
    alternatives.push(predicates);
  }
  return alternatives.length > 0 ? alternatives : null;
}

function satisfies(version, range) {
  const parsedVersion = typeof version === "string" ? parseVersion(version) : version;
  const parsedRange = typeof range === "string" ? parseRange(range) : range;
  if (!parsedVersion || !parsedRange) return false;
  return parsedRange.some((predicates) => predicates.every((predicate) => predicate(parsedVersion)));
}

function sortedObject(value) {
  const out = {};
  for (const key of Object.keys(value ?? {}).sort(compareCodeUnits)) out[key] = value[key];
  return out;
}

function sameDeclaration(left, right) {
  return JSON.stringify(sortedObject(left)) === JSON.stringify(sortedObject(right));
}

function checkJsSyntax(fullPath, label, errors) {
  const res = spawnSync(process.execPath, ["--check", fullPath], { encoding: "utf8" });
  if (res.status !== 0) {
    const detail = (res.stderr || res.stdout || "syntax check failed").trim().split(/\r?\n/)[0];
    errors.push(`${label}: JavaScript syntax check failed: ${detail}`);
  }
}

function checkEntryFile(baseDir, relativePath, label, errors) {
  const fullPath = path.resolve(baseDir, relativePath);
  if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
    errors.push(`${label}: referenced file "${relativePath}" is missing`);
    return;
  }
  if (JS_EXTENSIONS.has(path.extname(fullPath))) checkJsSyntax(fullPath, label, errors);
}

function validateEntryFiles(baseDir, manifest, label, errors) {
  for (const field of ENTRY_FIELDS) {
    if (manifest[field] === undefined) continue;
    if (typeof manifest[field] !== "string" || !manifest[field].trim()) {
      errors.push(`${label}: "${field}" must be a non-empty string`);
      continue;
    }
    checkEntryFile(baseDir, manifest[field], `${label} ${field}`, errors);
  }
  if (Array.isArray(manifest.files)) {
    for (const file of manifest.files) {
      if (typeof file !== "string" || !file.trim()) {
        errors.push(`${label}: "files" entries must be non-empty strings`);
      } else if (!/[*?[\]{}]/.test(file) && !fs.existsSync(path.resolve(baseDir, file))) {
        errors.push(`${label}: file listed in "files" is missing: "${file}"`);
      }
    }
  }
  if (manifest.bin !== undefined) {
    const bins = typeof manifest.bin === "string" ? { [manifest.name.split("/").pop()]: manifest.bin } : manifest.bin;
    if (!bins || typeof bins !== "object" || Array.isArray(bins)) {
      errors.push(`${label}: "bin" must be a string or object`);
    } else {
      for (const [name, target] of Object.entries(bins)) {
        if (typeof target !== "string" || !target.trim()) {
          errors.push(`${label}: bin "${name}" must be a non-empty path`);
        } else {
          checkEntryFile(baseDir, target, `${label} bin ${name}`, errors);
        }
      }
    }
  }
}

function directBins(manifest, lock) {
  const bins = new Map();
  if (!lock?.packages) return bins;
  for (const section of ["dependencies", "devDependencies"]) {
    for (const depName of Object.keys(manifest[section] ?? {})) {
      const entry = lock.packages[`node_modules/${depName}`];
      if (!entry || entry.bin === undefined) continue;
      if (typeof entry.bin === "string") {
        bins.set(depName.split("/").pop(), { dependency: depName, target: entry.bin });
      } else if (entry.bin && typeof entry.bin === "object" && !Array.isArray(entry.bin)) {
        for (const [name, target] of Object.entries(entry.bin)) {
          if (typeof target === "string") bins.set(name, { dependency: depName, target });
        }
      }
    }
  }
  return bins;
}

function validateScripts(baseDir, manifest, lock, label, errors) {
  if (manifest.scripts === undefined) return;
  if (!manifest.scripts || typeof manifest.scripts !== "object" || Array.isArray(manifest.scripts)) {
    errors.push(`${label}: "scripts" must be an object`);
    return;
  }
  const bins = directBins(manifest, lock);
  for (const [name, command] of Object.entries(manifest.scripts)) {
    if (typeof command !== "string" || !command.trim()) {
      errors.push(`${label}: script "${name}" must be a non-empty command`);
      continue;
    }
    const tokens = command
      .trim()
      .split(/\s+/)
      .map((token) => token.replace(/^["']|["']$/g, ""));
    const executable = tokens[0];
    const scriptLabel = `${label} script "${name}"`;
    if (executable === "node") {
      const target = tokens.slice(1).find((token) => !token.startsWith("-"));
      if (!target) {
        errors.push(`${scriptLabel}: node command has no script file`);
      } else {
        checkEntryFile(baseDir, target, scriptLabel, errors);
      }
      continue;
    }
    if (executable.startsWith("./") || executable.startsWith("../") || /\.(?:mjs|cjs|js)$/.test(executable)) {
      checkEntryFile(baseDir, executable, scriptLabel, errors);
      continue;
    }
    const bin = bins.get(executable);
    if (!bin) {
      errors.push(`${scriptLabel}: command "${executable}" is not provided by a declared dependency`);
      continue;
    }
    if (!bin.target.trim() || bin.target.startsWith("/") || bin.target.split("/").includes("..")) {
      errors.push(`${scriptLabel}: dependency "${bin.dependency}" bin target "${bin.target}" must be a package-relative path`);
    }
  }
}

function resolveLockedDependency(packages, fromKey, depName) {
  let base = fromKey;
  while (true) {
    const candidate = `${base ? `${base}/` : ""}node_modules/${depName}`;
    if (packages[candidate]) return candidate;
    if (!base) return null;
    const nested = base.lastIndexOf("/node_modules/");
    base = nested < 0 ? "" : base.slice(0, nested);
  }
}

function validateOverride(manifest, lock, name, spec, errors, label) {
  if (typeof spec !== "string" || !spec.trim()) {
    errors.push(`${label}: override "${name}" must be a non-empty version or alias range`);
    return;
  }
  let alias = null;
  let range = spec;
  if (spec.startsWith("npm:")) {
    const aliasMatch = /^npm:(.+)@(.+)$/.exec(spec);
    if (!aliasMatch) {
      errors.push(`${label}: override "${name}" has malformed alias "${spec}"`);
      return;
    }
    alias = aliasMatch[1];
    range = aliasMatch[2];
  }
  if (!parseRange(range)) {
    errors.push(`${label}: override "${name}" has invalid range "${range}"`);
    return;
  }
  const keys = Object.keys(lock.packages).filter(
    (key) => key === `node_modules/${name}` || key.endsWith(`/node_modules/${name}`)
  );
  if (keys.length === 0) {
    errors.push(`${label}: override "${name}" does not match any locked package`);
    return;
  }
  for (const key of keys) {
    const entry = lock.packages[key];
    if (alias) {
      if (entry.name !== alias) {
        errors.push(`${label}: override "${name}" must resolve to "${alias}", lock has "${entry.name ?? name}"`);
        continue;
      }
    } else if (entry.name && entry.name !== name) {
      errors.push(`${label}: override "${name}" resolved to renamed package "${entry.name}"`);
      continue;
    }
    if (!satisfies(entry.version, range)) {
      errors.push(`${label}: override "${name}" wants ${spec}, lock has ${entry.version}`);
    }
  }
}

function validateLock(manifest, lockRel, lock, label, ciMajor, errors) {
  if (!lock || typeof lock !== "object" || Array.isArray(lock)) {
    errors.push(`${lockRel}: package-lock must be a JSON object`);
    return;
  }
  if (lock.lockfileVersion !== 3) {
    errors.push(`${lockRel}: lockfileVersion must be 3, found ${JSON.stringify(lock.lockfileVersion)}`);
  }
  if (!lock.packages || typeof lock.packages !== "object" || Array.isArray(lock.packages)) {
    errors.push(`${lockRel}: "packages" object is missing`);
    return;
  }
  const packages = lock.packages;
  const root = packages[""];
  if (!root || typeof root !== "object" || Array.isArray(root)) {
    errors.push(`${lockRel}: root package entry is missing`);
    return;
  }
  if (lock.name !== manifest.name || root.name !== manifest.name) {
    errors.push(`${lockRel}: package name must match ${label} (${manifest.name})`);
  }
  if (lock.version !== manifest.version || root.version !== manifest.version) {
    errors.push(`${lockRel}: package version must match ${label} (${manifest.version})`);
  }
  if (root.license !== manifest.license) {
    errors.push(`${lockRel}: root license must match ${label} (${manifest.license ?? "unset"})`);
  }
  if (!sameDeclaration(root.engines, manifest.engines)) {
    errors.push(`${lockRel}: root engines must match ${label} engines`);
  }
  for (const field of DEP_FIELDS) {
    if (!sameDeclaration(root[field], manifest[field])) {
      errors.push(`${lockRel}: root ${field} must match ${label} ${field}`);
    }
  }
  for (const field of DEP_FIELDS) {
    for (const [depName, range] of Object.entries(manifest[field] ?? {})) {
      if (typeof range !== "string" || !parseRange(range)) {
        errors.push(`${label}: ${field} "${depName}" has invalid range ${JSON.stringify(range)}`);
        continue;
      }
      const entry = packages[`node_modules/${depName}`];
      if (!entry) {
        errors.push(`${lockRel}: declared ${field} "${depName}" is missing from the lockfile`);
        continue;
      }
      if (!satisfies(entry.version, range)) {
        errors.push(`${label}: ${field} "${depName}" ${range} is locked at ${entry.version}, which does not satisfy the range`);
      }
      if (field === "dependencies" && entry.dev === true) {
        errors.push(`${lockRel}: runtime dependency "${depName}" is marked dev-only`);
      }
    }
  }
  for (const [name, spec] of Object.entries(manifest.overrides ?? {})) {
    validateOverride(manifest, lock, name, spec, errors, label);
  }
  for (const [key, entry] of Object.entries(packages)) {
    if (key === "") continue;
    if (!key.includes("node_modules/") || key.startsWith("/") || key.split("/").includes("..")) {
      errors.push(`${lockRel}: invalid package path "${key}"`);
      continue;
    }
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      errors.push(`${lockRel}: package entry "${key}" must be an object`);
      continue;
    }
    if (typeof entry.version !== "string" || !parseVersion(entry.version)) {
      errors.push(`${lockRel}: package entry "${key}" has invalid version ${JSON.stringify(entry.version)}`);
    }
    if (entry.link === true) {
      errors.push(`${lockRel}: package entry "${key}" must not be a link`);
    }
    if (typeof entry.resolved !== "string" || !/^https:\/\/[^/\s]+\/\S+\.tgz$/i.test(entry.resolved)) {
      errors.push(`${lockRel}: package entry "${key}" must resolve to an https .tgz archive`);
    }
    if (typeof entry.integrity !== "string" || !/^sha512-[A-Za-z0-9+/]+=*$/.test(entry.integrity)) {
      errors.push(`${lockRel}: package entry "${key}" is missing a sha512 integrity hash`);
    }
    if (entry.bin !== undefined) {
      const bins = typeof entry.bin === "string" ? { [key.split("/").pop()]: entry.bin } : entry.bin;
      if (!bins || typeof bins !== "object" || Array.isArray(bins)) {
        errors.push(`${lockRel}: package entry "${key}" has malformed bin metadata`);
      } else {
        for (const [binName, target] of Object.entries(bins)) {
          if (typeof target !== "string" || !target.trim()) {
            errors.push(`${lockRel}: package entry "${key}" bin "${binName}" has no target`);
          }
        }
      }
    }
  }
  for (const [fromKey, entry] of Object.entries(packages)) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    for (const section of ["dependencies", "optionalDependencies"]) {
      for (const depName of Object.keys(entry[section] ?? {})) {
        if (!resolveLockedDependency(packages, fromKey, depName)) {
          errors.push(`${lockRel}: ${fromKey || "root"} references missing locked dependency "${depName}"`);
        }
      }
    }
  }
  validateEngines(manifest, lock, label, ciMajor, errors);
}

function validateEngines(manifest, lock, label, ciMajor, errors) {
  const range = manifest.engines?.node;
  if (!manifest.engines || typeof manifest.engines !== "object" || Array.isArray(manifest.engines)) {
    errors.push(`${label}: engines.node is required`);
    return;
  }
  if (typeof range !== "string" || !range.trim()) {
    errors.push(`${label}: engines.node must be a non-empty range`);
    return;
  }
  const parsedRange = parseRange(range);
  if (!parsedRange) {
    errors.push(`${label}: engines.node has invalid range "${range}"`);
    return;
  }
  if (ciMajor !== null && !satisfies(`${ciMajor}.99.99`, parsedRange)) {
    errors.push(`${label}: engines.node "${range}" does not accept Node ${ciMajor}.x from .nvmrc`);
  }
  if (!lock?.packages) return;
  const reported = new Set();
  for (const probe of ENGINE_PROBES) {
    if (!satisfies(probe, parsedRange)) continue;
    for (const [key, entry] of Object.entries(lock.packages)) {
      if (key === "" || entry?.optional === true || typeof entry?.engines?.node !== "string") continue;
      if (satisfies(probe, entry.engines.node)) continue;
      const reportKey = `${key}|${entry.engines.node}`;
      if (reported.has(reportKey)) continue;
      reported.add(reportKey);
      errors.push(
        `${label}: engines.node "${range}" accepts Node ${probe}, but locked package "${key}" requires "${entry.engines.node}"`
      );
    }
  }
}

function readCiMajor(root, errors) {
  const rcPath = path.join(root, ".nvmrc");
  if (!fs.existsSync(rcPath)) return null;
  const raw = fs.readFileSync(rcPath, "utf8").trim().split(/\r?\n/, 1)[0].trim();
  const match = /^v?(\d+)(?:\.\d+){0,2}$/.exec(raw);
  if (!match) {
    errors.push(`.nvmrc: expected a Node major or version, found ${JSON.stringify(raw)}`);
    return null;
  }
  return Number(match[1]);
}

export function checkPackageManifests(root) {
  const errors = [];
  const ciMajor = readCiMajor(root, errors);
  const manifests = findPackageFiles(root, "package.json");
  const lockfiles = findPackageFiles(root, "package-lock.json");
  const manifestSet = new Set(manifests);

  for (const rel of manifests) {
    const fullPath = path.join(root, rel);
    let manifest;
    try {
      manifest = JSON.parse(fs.readFileSync(fullPath, "utf8"));
    } catch (err) {
      errors.push(`${rel}: invalid JSON (${err.message})`);
      continue;
    }
    if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
      errors.push(`${rel}: package manifest must be a JSON object`);
      continue;
    }
    const dir = path.dirname(fullPath);
    if (rel.startsWith("vendor/")) {
      validateEntryFiles(dir, manifest, rel, errors);
      continue;
    }
    if (typeof manifest.name !== "string" || !manifest.name.trim()) errors.push(`${rel}: name is required`);
    if (typeof manifest.version !== "string" || !parseVersion(manifest.version)) {
      errors.push(`${rel}: version must be a semantic version`);
    }
    if (manifest.private !== true) errors.push(`${rel}: first-party package must set private: true`);
    validateEntryFiles(dir, manifest, rel, errors);

    const lockRel = normalizeRel(path.join(path.dirname(rel), "package-lock.json"));
    let lock = null;
    if (lockfiles.includes(lockRel)) {
      try {
        lock = JSON.parse(fs.readFileSync(path.join(root, lockRel), "utf8"));
      } catch (err) {
        errors.push(`${lockRel}: invalid JSON (${err.message})`);
      }
    } else if (DEP_FIELDS.some((field) => Object.keys(manifest[field] ?? {}).length > 0)) {
      errors.push(`${rel}: missing ${lockRel} for declared dependencies`);
    }
    validateScripts(dir, manifest, lock, rel, errors);
    if (lock !== null) validateLock(manifest, lockRel, lock, rel, ciMajor, errors);
    else validateEngines(manifest, null, rel, ciMajor, errors);
  }

  for (const lockRel of lockfiles) {
    const manifestRel = normalizeRel(path.join(path.dirname(lockRel), "package.json"));
    if (!manifestSet.has(manifestRel)) {
      errors.push(`${lockRel}: package-lock has no sibling ${manifestRel}`);
    }
  }
  return errors;
}

function collectCiNodeVersions(root) {
  const githubRoot = path.join(root, ".github");
  if (!fs.existsSync(githubRoot)) return [];
  const versions = [];
  const walk = (dir, relDir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(path.join(dir, entry.name), rel);
      } else if (entry.isFile() && /\.ya?ml$/.test(entry.name)) {
        const text = fs.readFileSync(path.join(dir, entry.name), "utf8");
        for (const match of text.matchAll(/^\s*node-version:\s*["']?(\d+(?:\.\d+){0,2})["']?\s*$/gm)) {
          versions.push({ file: rel, value: match[1] });
        }
      }
    }
  };
  walk(githubRoot, ".github");
  return versions;
}

function withTempRepo(callback) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "eo-package-contract-"));
  try {
    return callback(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function writeFile(root, rel, content) {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

function baseFixture() {
  const manifest = {
    name: "fixture-package",
    version: "1.0.0",
    private: true,
    type: "module",
    engines: { node: ">=22.23.4" },
    scripts: { build: "tool build", check: "node scripts/check.mjs" },
    dependencies: { "dep-a": "^1.2.0" },
    devDependencies: { tool: "^2.0.0" },
    overrides: { "alias-key": "npm:alias-pkg@^3.1.0" },
  };
  const lock = {
    name: manifest.name,
    version: manifest.version,
    lockfileVersion: 3,
    requires: true,
    packages: {
      "": {
        name: manifest.name,
        version: manifest.version,
        engines: { ...manifest.engines },
        dependencies: { ...manifest.dependencies },
        devDependencies: { ...manifest.devDependencies },
      },
      "node_modules/alias-key": {
        name: "alias-pkg",
        version: "3.2.0",
        resolved: "https://packages.example/alias-pkg/-/alias-pkg-3.2.0.tgz",
        integrity: "sha512-AAAAAAAAAAAAAAAAAAAAAA==",
        dev: true,
        engines: { node: ">=20.19.0" },
      },
      "node_modules/dep-a": {
        version: "1.2.3",
        resolved: "https://packages.example/dep-a/-/dep-a-1.2.3.tgz",
        integrity: "sha512-AAAAAAAAAAAAAAAAAAAAAA==",
        engines: { node: ">=20.19.0" },
      },
      "node_modules/tool": {
        version: "2.1.0",
        resolved: "https://packages.example/tool/-/tool-2.1.0.tgz",
        integrity: "sha512-AAAAAAAAAAAAAAAAAAAAAA==",
        dev: true,
        bin: { tool: "bin/tool.js" },
        engines: { node: ">=22.23.4" },
        dependencies: { "dep-a": "^1.2.0" },
      },
    },
  };
  return {
    manifest,
    lock,
    files: { "app/scripts/check.mjs": "export const ok = true;\n" },
  };
}

function writeFixture(root, fixture) {
  writeFile(root, ".nvmrc", "22\n");
  writeFile(root, "app/package.json", `${JSON.stringify(fixture.manifest, null, 2)}\n`);
  if (fixture.rawLock !== undefined) writeFile(root, "app/package-lock.json", fixture.rawLock);
  else if (fixture.lock !== null) writeFile(root, "app/package-lock.json", `${JSON.stringify(fixture.lock, null, 2)}\n`);
  for (const [rel, content] of Object.entries(fixture.files)) writeFile(root, rel, content);
}

function assertFixtureFailure(edit, expected) {
  withTempRepo((dir) => {
    const fixture = baseFixture();
    edit?.(fixture);
    writeFixture(dir, fixture);
    const errors = checkPackageManifests(dir);
    assert.ok(
      errors.some((error) => expected.test(error)),
      `expected ${expected} in errors:\n${errors.join("\n") || "(none)"}`
    );
  });
}

test("repository package manifests, engines, scripts and lockfiles satisfy the contract", () => {
  for (const rel of [
    "docs-site/package.json",
    "docs-site/package-lock.json",
    "apps/hwp-studio/package.json",
    "apps/hwp-studio/package-lock.json",
    "scripts/tauri-cli/package.json",
    "scripts/tauri-cli/package-lock.json",
    "vendor/hwp2x-core/package.json",
    ".nvmrc",
  ]) {
    assert.ok(fs.existsSync(path.join(REPO, rel)), `${rel} exists`);
  }
  assert.deepEqual(checkPackageManifests(REPO), []);
});

test(".nvmrc and literal CI node-version values share one Node major", () => {
  const nvmrc = fs.readFileSync(path.join(REPO, ".nvmrc"), "utf8").trim().split(/\r?\n/, 1)[0].trim();
  assert.match(nvmrc, /^\d+$/, ".nvmrc holds a Node major");
  const versions = collectCiNodeVersions(REPO);
  assert.ok(versions.length > 0, "CI workflows or actions declare node-version");
  for (const { file, value } of versions) {
    assert.equal(value.split(".")[0], nvmrc, `${file} node-version ${value} follows .nvmrc ${nvmrc}`);
  }
});

test("a complete fixture passes the contract", () => {
  withTempRepo((dir) => {
    writeFixture(dir, baseFixture());
    assert.deepEqual(checkPackageManifests(dir), []);
  });
});

test("missing engines and engines wider than locked packages fail", () => {
  assertFixtureFailure((fixture) => {
    delete fixture.manifest.engines;
    delete fixture.lock.packages[""].engines;
  }, /engines\.node is required/);
  assertFixtureFailure((fixture) => {
    fixture.manifest.engines = { node: ">=22" };
    fixture.lock.packages[""].engines = { node: ">=22" };
  }, /accepts Node 22\.0\.0, but locked package "node_modules\/tool" requires ">=22\.23\.4"/);
  assertFixtureFailure((fixture) => {
    fixture.manifest.engines = { node: "^20.19.0" };
    fixture.lock.packages[""].engines = { node: "^20.19.0" };
  }, /does not accept Node 22\.x from \.nvmrc/);
});

test("scripts must reference existing local files, valid syntax, or declared dependency bins", () => {
  assertFixtureFailure((fixture) => {
    fixture.manifest.scripts.check = "node scripts/missing.mjs";
  }, /script "check": referenced file "scripts\/missing\.mjs" is missing/);
  assertFixtureFailure((fixture) => {
    fixture.files["app/scripts/check.mjs"] = "export const ok = ;\n";
  }, /script "check": JavaScript syntax check failed/);
  assertFixtureFailure((fixture) => {
    fixture.manifest.scripts.lint = "unknown-cli --check";
  }, /script "lint": command "unknown-cli" is not provided by a declared dependency/);
});

test("lock metadata, dependency versions, overrides, integrity, and graph stay in sync", () => {
  assertFixtureFailure((fixture) => {
    fixture.lock.packages["node_modules/dep-a"].version = "1.1.0";
  }, /dependencies "dep-a" \^1\.2\.0 is locked at 1\.1\.0, which does not satisfy the range/);
  assertFixtureFailure((fixture) => {
    fixture.lock.packages[""].devDependencies.tool = "^1.0.0";
  }, /root devDependencies must match app\/package\.json devDependencies/);
  assertFixtureFailure((fixture) => {
    fixture.lock.packages[""].engines = { node: ">=22" };
  }, /root engines must match app\/package\.json engines/);
  assertFixtureFailure((fixture) => {
    fixture.manifest.overrides["alias-key"] = "npm:alias-pkg@^3.3.0";
  }, /override "alias-key" wants npm:alias-pkg@\^3\.3\.0, lock has 3\.2\.0/);
  assertFixtureFailure((fixture) => {
    delete fixture.lock.packages["node_modules/dep-a"].integrity;
  }, /package entry "node_modules\/dep-a" is missing a sha512 integrity hash/);
  assertFixtureFailure((fixture) => {
    fixture.lock.packages["node_modules/dep-a"].resolved = "file:../dep-a-1.2.3.tgz";
  }, /package entry "node_modules\/dep-a" must resolve to an https \.tgz archive/);
  assertFixtureFailure((fixture) => {
    fixture.lock.packages["node_modules/tool"].dependencies["dep-b"] = "^1.0.0";
  }, /node_modules\/tool references missing locked dependency "dep-b"/);
  assertFixtureFailure((fixture) => {
    fixture.rawLock = "{";
  }, /app\/package-lock\.json: invalid JSON/);
  assertFixtureFailure((fixture) => {
    fixture.lock = null;
  }, /app\/package\.json: missing app\/package-lock\.json for declared dependencies/);
});

test("entry fields and vendored manifests point at existing files with valid syntax", () => {
  assertFixtureFailure((fixture) => {
    fixture.manifest.main = "dist/missing.js";
  }, /app\/package\.json main: referenced file "dist\/missing\.js" is missing/);
  withTempRepo((dir) => {
    writeFile(dir, "vendor/sample/package.json", `${JSON.stringify({ name: "sample", main: "missing.js" }, null, 2)}\n`);
    const errors = checkPackageManifests(dir);
    assert.ok(errors.some((error) => /vendor\/sample\/package\.json main: referenced file "missing\.js" is missing/.test(error)));
  });
  withTempRepo((dir) => {
    writeFile(
      dir,
      "vendor/sample/package.json",
      `${JSON.stringify({ name: "sample", main: "index.js", types: "index.d.ts", files: ["index.js", "index.d.ts"] }, null, 2)}\n`
    );
    writeFile(dir, "vendor/sample/index.js", "export default 1;\n");
    writeFile(dir, "vendor/sample/index.d.ts", "export default number;\n");
    assert.deepEqual(checkPackageManifests(dir), []);
  });
});
