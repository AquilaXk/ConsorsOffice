// Contract for the three tracked npm lock files (apps/hwp-studio, docs-site, scripts/tauri-cli):
// tracked inventory, lockfileVersion 3 top-level and entry schema, registry archive identity and
// sha512 integrity, dependency and peer resolution with semver range checks (override-aware),
// reachability (no orphan entries), and dev/optional flags derived from the locked graph. Manifest
// declarations, engines and override syntax stay in the package manifest contract, audit gating in
// the security gate suite, and license classification in the license suite.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");

const LOCK_FILES = [
  "apps/hwp-studio/package-lock.json",
  "docs-site/package-lock.json",
  "scripts/tauri-cli/package-lock.json",
];
const TOP_LEVEL_FIELDS = new Set(["name", "version", "lockfileVersion", "requires", "packages"]);
const DEPENDENCY_FIELDS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];
const PACKAGE_SEGMENT = "(?:@[^/\\s]+/)?[^/@\\s][^/\\s]*";
const PACKAGE_KEY_RE = new RegExp(`^node_modules/${PACKAGE_SEGMENT}(?:/node_modules/${PACKAGE_SEGMENT})*$`);
const PACKAGE_NAME_RE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i;
const INTEGRITY_RE = /^sha512-[A-Za-z0-9+/]{86}==$/;
const BOOLEAN_FLAGS = ["dev", "optional", "hasInstallScript", "inBundle", "extraneous"];

function compareCodeUnits(a, b) {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseVersion(raw) {
  const match = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(
    String(raw).trim(),
  );
  if (!match) return null;
  const prerelease = match[4] ? match[4].split(".") : [];
  return {
    major: Number(match[1]),
    minor: Number(match[2] ?? 0),
    patch: Number(match[3] ?? 0),
    prerelease,
  };
}

function compareIdentifiers(a, b) {
  const aNumeric = /^\d+$/.test(a);
  const bNumeric = /^\d+$/.test(b);
  if (aNumeric && bNumeric) return Number(a) - Number(b);
  if (aNumeric) return -1;
  if (bNumeric) return 1;
  return compareCodeUnits(a, b);
}

function compareVersions(a, b) {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  if (a.patch !== b.patch) return a.patch - b.patch;
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0;
  if (a.prerelease.length === 0) return 1;
  if (b.prerelease.length === 0) return -1;
  const length = Math.max(a.prerelease.length, b.prerelease.length);
  for (let index = 0; index < length; index += 1) {
    if (a.prerelease[index] === undefined) return -1;
    if (b.prerelease[index] === undefined) return 1;
    const order = compareIdentifiers(a.prerelease[index], b.prerelease[index]);
    if (order !== 0) return order;
  }
  return 0;
}

function comparatorPredicate(token) {
  const cleaned = token.trim();
  if (!cleaned || cleaned === "*" || cleaned === "x" || cleaned === "X") return () => true;
  const operatorMatch = /^(>=|<=|>|<|=|\^|~)?(.+)$/.exec(cleaned);
  if (!operatorMatch) return null;
  const [, operator = "", rawVersion] = operatorMatch;
  if (!/^\d+(?:\.\d+){0,2}(?:-[0-9A-Za-z.-]+)?$/.test(rawVersion)) return null;
  const [core, prereleaseText] = rawVersion.split("-");
  const parts = core.split(".").map(Number);
  const base = {
    major: parts[0],
    minor: parts[1] ?? 0,
    patch: parts[2] ?? 0,
    prerelease: prereleaseText ? prereleaseText.split(".") : [],
  };
  const given = core.split(".").length;
  if (operator === "^") {
    if (base.major > 0) {
      return (v) => compareVersions(v, base) >= 0 && v.major === base.major;
    }
    if (base.minor > 0 || given === 1) {
      const upper = { major: 0, minor: base.minor + 1, patch: 0, prerelease: [] };
      return (v) => compareVersions(v, base) >= 0 && compareVersions(v, upper) < 0;
    }
    const upper = { major: 0, minor: 0, patch: base.patch + 1, prerelease: [] };
    return (v) => compareVersions(v, base) >= 0 && compareVersions(v, upper) < 0;
  }
  if (operator === "~") {
    const upper = { major: base.major, minor: base.minor + 1, patch: 0, prerelease: [] };
    return (v) => compareVersions(v, base) >= 0 && compareVersions(v, upper) < 0;
  }
  if (operator === ">=") return (v) => compareVersions(v, base) >= 0;
  if (operator === ">") return (v) => compareVersions(v, base) > 0;
  if (operator === "<=") return (v) => compareVersions(v, base) <= 0;
  if (operator === "<") return (v) => compareVersions(v, base) < 0;
  if (operator === "=") return (v) => compareVersions(v, base) === 0;
  if (given === 1) {
    const upper = { major: base.major + 1, minor: 0, patch: 0, prerelease: [] };
    return (v) => compareVersions(v, base) >= 0 && compareVersions(v, upper) < 0;
  }
  if (given === 2) {
    const upper = { major: base.major, minor: base.minor + 1, patch: 0, prerelease: [] };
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

function parseAliasSpec(spec) {
  if (typeof spec !== "string" || !spec.startsWith("npm:")) return null;
  const match = /^npm:(.+)@(.+)$/.exec(spec);
  if (!match) return null;
  return { name: match[1], range: match[2] };
}

function packageNameFromKey(key) {
  return key.slice(key.lastIndexOf("node_modules/") + "node_modules/".length);
}

function effectivePackageName(key, entry) {
  if (typeof entry?.name === "string" && entry.name.trim()) return entry.name;
  return packageNameFromKey(key);
}

function resolveLockedDependency(packages, fromKey, depName) {
  let base = fromKey;
  while (true) {
    const candidate = `${base ? `${base}/` : ""}node_modules/${depName}`;
    if (Object.prototype.hasOwnProperty.call(packages, candidate)) return candidate;
    if (!base) return null;
    const nested = base.lastIndexOf("/node_modules/");
    base = nested < 0 ? "" : base.slice(0, nested);
  }
}

function validateDeclarationFields(relPath, label, entry, errors) {
  for (const field of DEPENDENCY_FIELDS) {
    if (entry[field] === undefined) continue;
    if (!isPlainObject(entry[field])) {
      errors.push(`${relPath}: ${label} ${field} must be an object`);
      continue;
    }
    for (const [depName, range] of Object.entries(entry[field])) {
      if (typeof range !== "string" || !range.trim()) {
        errors.push(`${relPath}: ${label} ${field} "${depName}" must be a non-empty string`);
      }
    }
  }
}

function validateObjectMetadata(relPath, key, entry, errors) {
  for (const flag of BOOLEAN_FLAGS) {
    if (entry[flag] !== undefined && typeof entry[flag] !== "boolean") {
      errors.push(`${relPath}: package entry "${key}" ${flag} must be a boolean`);
    }
  }
  for (const field of ["os", "cpu", "libc"]) {
    if (entry[field] === undefined) continue;
    if (!Array.isArray(entry[field]) || entry[field].some((value) => typeof value !== "string" || !value)) {
      errors.push(`${relPath}: package entry "${key}" ${field} must be a string array`);
    }
  }
  if (entry.engines !== undefined) {
    if (!isPlainObject(entry.engines) || Object.values(entry.engines).some((value) => typeof value !== "string" || !value)) {
      errors.push(`${relPath}: package entry "${key}" engines must map names to strings`);
    }
  }
  if (entry.bin !== undefined) {
    if (typeof entry.bin === "string") {
      if (!entry.bin.trim()) errors.push(`${relPath}: package entry "${key}" bin must not be empty`);
    } else if (
      !isPlainObject(entry.bin) ||
      Object.values(entry.bin).some((target) => typeof target !== "string" || !target.trim())
    ) {
      errors.push(`${relPath}: package entry "${key}" bin must be a path or name-to-path object`);
    }
  }
  if (entry.peerDependenciesMeta !== undefined) {
    if (!isPlainObject(entry.peerDependenciesMeta)) {
      errors.push(`${relPath}: package entry "${key}" peerDependenciesMeta must be an object`);
    } else {
      for (const [depName, meta] of Object.entries(entry.peerDependenciesMeta)) {
        if (!isPlainObject(meta) || (meta.optional !== undefined && typeof meta.optional !== "boolean")) {
          errors.push(`${relPath}: package entry "${key}" peerDependenciesMeta "${depName}" must be an object with a boolean optional`);
        }
      }
    }
  }
}

function validateArchive(relPath, key, entry, hostnames, errors) {
  if (typeof entry.version !== "string" || !parseVersion(entry.version)) {
    errors.push(`${relPath}: package entry "${key}" has invalid version ${JSON.stringify(entry.version)}`);
  }
  if (entry.link === true) {
    errors.push(`${relPath}: package entry "${key}" must not be a link`);
  }
  if (entry.name !== undefined && (typeof entry.name !== "string" || !PACKAGE_NAME_RE.test(entry.name))) {
    errors.push(`${relPath}: package entry "${key}" has invalid alias name ${JSON.stringify(entry.name)}`);
  }
  if (typeof entry.integrity !== "string" || !INTEGRITY_RE.test(entry.integrity)) {
    errors.push(`${relPath}: package entry "${key}" must carry a sha512 base64 integrity hash`);
  } else if (Buffer.from(entry.integrity.slice("sha512-".length), "base64").length !== 64) {
    errors.push(`${relPath}: package entry "${key}" integrity hash must decode to 64 bytes`);
  }
  if (typeof entry.resolved !== "string" || !entry.resolved) {
    errors.push(`${relPath}: package entry "${key}" must carry a resolved archive URL`);
    return;
  }
  let url;
  try {
    url = new URL(entry.resolved);
  } catch {
    errors.push(`${relPath}: package entry "${key}" resolved URL is invalid`);
    return;
  }
  if (url.protocol !== "https:" || !url.hostname || url.username || url.password || url.search || url.hash) {
    errors.push(`${relPath}: package entry "${key}" must resolve to a plain https archive URL`);
    return;
  }
  hostnames.add(url.hostname);
  const name = typeof entry.name === "string" && entry.name ? entry.name : packageNameFromKey(key);
  const archiveName = name.includes("/") ? name.slice(name.indexOf("/") + 1) : name;
  const expectedPath = `/${name}/-/${archiveName}-${entry.version}.tgz`;
  if (url.pathname !== expectedPath) {
    errors.push(`${relPath}: package entry "${key}" resolved archive path must be ${expectedPath}, found ${url.pathname}`);
  }
}

function validateLockStructure(relPath, rawText) {
  const errors = [];
  if (typeof rawText !== "string" || rawText.trim() === "") {
    errors.push(`${relPath}: package-lock must not be empty`);
    return { lock: null, errors };
  }
  let lock;
  try {
    lock = JSON.parse(rawText);
  } catch (err) {
    errors.push(`${relPath}: invalid JSON (${err.message})`);
    return { lock: null, errors };
  }
  if (!isPlainObject(lock)) {
    errors.push(`${relPath}: package-lock must be a JSON object`);
    return { lock: null, errors };
  }
  for (const key of Object.keys(lock)) {
    if (!TOP_LEVEL_FIELDS.has(key)) errors.push(`${relPath}: unexpected top-level field "${key}"`);
  }
  if (lock.lockfileVersion !== 3) {
    errors.push(`${relPath}: lockfileVersion must be 3, found ${JSON.stringify(lock.lockfileVersion)}`);
  }
  if (lock.requires !== true) errors.push(`${relPath}: requires must be true`);
  if (typeof lock.name !== "string" || !lock.name.trim()) errors.push(`${relPath}: top-level name is required`);
  if (typeof lock.version !== "string" || !parseVersion(lock.version)) {
    errors.push(`${relPath}: top-level version must be a semantic version`);
  }
  if (!isPlainObject(lock.packages)) {
    errors.push(`${relPath}: "packages" object is missing`);
    return { lock: null, errors };
  }
  const packages = lock.packages;
  const root = packages[""];
  if (!isPlainObject(root)) {
    errors.push(`${relPath}: root package entry is missing`);
  } else {
    if (root.name !== lock.name) errors.push(`${relPath}: root package name must match top-level name`);
    if (root.version !== lock.version) errors.push(`${relPath}: root package version must match top-level version`);
    validateDeclarationFields(relPath, "root", root, errors);
    validateObjectMetadata(relPath, "root", root, errors);
    if (root.license !== undefined && typeof root.license !== "string") {
      errors.push(`${relPath}: root license must be a string when present`);
    }
  }

  const hostnames = new Set();
  for (const [key, entry] of Object.entries(packages)) {
    if (key === "") continue;
    if (!PACKAGE_KEY_RE.test(key)) {
      errors.push(`${relPath}: invalid package path "${key}"`);
      continue;
    }
    if (!isPlainObject(entry)) {
      errors.push(`${relPath}: package entry "${key}" must be an object`);
      continue;
    }
    validateArchive(relPath, key, entry, hostnames, errors);
    validateObjectMetadata(relPath, key, entry, errors);
    validateDeclarationFields(relPath, `package entry "${key}"`, entry, errors);
  }
  if (hostnames.size > 1) {
    errors.push(
      `${relPath}: resolved archives must share one host, found ${[...hostnames].sort(compareCodeUnits).join(", ")}`,
    );
  }
  return { lock, errors };
}

function validateOverride(relPath, depName, targetKey, target, override, errors) {
  if (override === undefined) return false;
  if (typeof override !== "string" || !override.trim()) {
    errors.push(`${relPath}: override "${depName}" must be a non-empty string`);
    return true;
  }
  if (override.startsWith("npm:")) {
    const alias = parseAliasSpec(override);
    if (!alias) {
      errors.push(`${relPath}: override "${depName}" has malformed alias "${override}"`);
      return true;
    }
    const actualName = effectivePackageName(targetKey, target);
    if (actualName !== alias.name) {
      errors.push(`${relPath}: override for "${depName}" expects alias "${alias.name}", but ${targetKey} is "${actualName}"`);
    } else if (!parseRange(alias.range)) {
      errors.push(`${relPath}: override "${depName}" has invalid alias range "${alias.range}"`);
    } else if (typeof target.version !== "string" || !satisfies(target.version, alias.range)) {
      errors.push(`${relPath}: override for "${depName}" wants ${alias.name}@${alias.range}, lock has ${target.version}`);
    }
    return true;
  }
  if (!parseRange(override)) {
    errors.push(`${relPath}: override "${depName}" has invalid range "${override}"`);
  } else if (typeof target.version !== "string" || !satisfies(target.version, override)) {
    errors.push(`${relPath}: override for "${depName}" wants ${override}, lock has ${target.version}`);
  }
  return true;
}

function validateEdge(relPath, packages, overrides, fromKey, field, depName, requested, optionalPeer, errors) {
  const label = fromKey === "" ? "root" : fromKey;
  const targetKey = resolveLockedDependency(packages, fromKey, depName);
  if (!targetKey) {
    if (!optionalPeer) {
      errors.push(`${relPath}: ${label} ${field} "${depName}" references missing locked dependency`);
    }
    return;
  }
  const target = packages[targetKey];
  if (!isPlainObject(target)) return;
  if (validateOverride(relPath, depName, targetKey, target, overrides[depName], errors)) {
    return;
  }
  if (typeof requested !== "string" || !requested.trim()) return;
  if (requested.startsWith("npm:")) {
    const alias = parseAliasSpec(requested);
    if (!alias) {
      errors.push(`${relPath}: ${label} ${field} "${depName}" has malformed alias range "${requested}"`);
      return;
    }
    const actualName = effectivePackageName(targetKey, target);
    if (actualName !== alias.name) {
      errors.push(`${relPath}: ${label} ${field} "${depName}" wants alias "${alias.name}", but ${targetKey} is "${actualName}"`);
    } else if (!parseRange(alias.range) || !satisfies(target.version, alias.range)) {
      errors.push(`${relPath}: ${label} ${field} "${depName}"@${alias.range} resolves to ${targetKey}@${target.version}`);
    }
    return;
  }
  if (!parseRange(requested)) {
    errors.push(`${relPath}: ${label} ${field} "${depName}" has invalid range ${JSON.stringify(requested)}`);
    return;
  }
  if (typeof target.version !== "string" || !satisfies(target.version, requested)) {
    errors.push(`${relPath}: ${label} ${field} "${depName}"@${requested} resolves to ${targetKey}@${target.version}`);
  }
}

function validateLockGraph(relPath, lock, { overrides = {} } = {}) {
  const errors = [];
  if (!isPlainObject(lock?.packages) || !isPlainObject(lock.packages[""])) return errors;
  const packages = lock.packages;
  const root = packages[""];
  for (const field of DEPENDENCY_FIELDS) {
    for (const [depName, range] of Object.entries(root[field] ?? {})) {
      validateEdge(relPath, packages, overrides, "", field, depName, range, false, errors);
    }
  }
  for (const [key, entry] of Object.entries(packages)) {
    if (key === "" || !PACKAGE_KEY_RE.test(key) || !isPlainObject(entry)) continue;
    for (const field of ["dependencies", "optionalDependencies"]) {
      for (const [depName, range] of Object.entries(entry[field] ?? {})) {
        validateEdge(relPath, packages, overrides, key, field, depName, range, false, errors);
      }
    }
    for (const [depName, range] of Object.entries(entry.peerDependencies ?? {})) {
      const optionalPeer = entry.peerDependenciesMeta?.[depName]?.optional === true;
      validateEdge(relPath, packages, overrides, key, "peerDependencies", depName, range, optionalPeer, errors);
    }
  }
  return errors;
}

function reachablePackageKeys(packages, rootFields, includeOptional, includeRequiredPeers) {
  const out = new Set();
  const queue = [];
  const root = packages[""];
  for (const field of rootFields) {
    for (const depName of Object.keys(root?.[field] ?? {})) {
      const target = resolveLockedDependency(packages, "", depName);
      if (target) queue.push(target);
    }
  }
  while (queue.length > 0) {
    const key = queue.shift();
    if (out.has(key)) continue;
    out.add(key);
    const entry = packages[key];
    if (!isPlainObject(entry)) continue;
    const dependencies = Object.keys(entry.dependencies ?? {});
    if (includeOptional) dependencies.push(...Object.keys(entry.optionalDependencies ?? {}));
    if (includeRequiredPeers) {
      for (const depName of Object.keys(entry.peerDependencies ?? {})) {
        if (entry.peerDependenciesMeta?.[depName]?.optional !== true) dependencies.push(depName);
      }
    }
    for (const depName of dependencies) {
      const target = resolveLockedDependency(packages, key, depName);
      if (target) queue.push(target);
    }
  }
  return out;
}

function validateLockFlags(relPath, lock) {
  const errors = [];
  if (!isPlainObject(lock?.packages) || !isPlainObject(lock.packages[""])) return errors;
  const packages = lock.packages;
  const reachableAll = reachablePackageKeys(
    packages,
    ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"],
    true,
    true,
  );
  const requiredReach = reachablePackageKeys(packages, ["dependencies", "devDependencies"], false, true);
  const prodReach = reachablePackageKeys(packages, ["dependencies", "optionalDependencies"], true, true);
  for (const [key, entry] of Object.entries(packages)) {
    if (key === "" || !PACKAGE_KEY_RE.test(key) || !isPlainObject(entry)) continue;
    if (!reachableAll.has(key)) {
      errors.push(`${relPath}: orphan package entry "${key}" is not reachable from root dependencies`);
      continue;
    }
    const expectedOptional = !requiredReach.has(key);
    if ((entry.optional === true) !== expectedOptional) {
      errors.push(
        `${relPath}: package entry "${key}" optional flag must be ${expectedOptional} for the locked graph`,
      );
    }
    const expectedDev = !prodReach.has(key);
    if ((entry.dev === true) !== expectedDev) {
      errors.push(`${relPath}: package entry "${key}" dev flag must be ${expectedDev} for the locked graph`);
    }
  }
  return errors;
}

function checkPackageLock(relPath, rawText, options = {}) {
  const { lock, errors } = validateLockStructure(relPath, rawText);
  if (!lock) return errors;
  return [...errors, ...validateLockGraph(relPath, lock, options), ...validateLockFlags(relPath, lock)];
}

function actualInputs() {
  return LOCK_FILES.map((relPath) => {
    const manifestRel = relPath.replace(/package-lock\.json$/, "package.json");
    const manifest = JSON.parse(read(manifestRel));
    return { relPath, manifestRel, manifest, rawText: read(relPath) };
  });
}

const VALID_INTEGRITY = `sha512-${Buffer.alloc(64, 7).toString("base64")}`;

function baseFixture() {
  const lock = {
    name: "fixture-package",
    version: "1.0.0",
    lockfileVersion: 3,
    requires: true,
    packages: {
      "": {
        name: "fixture-package",
        version: "1.0.0",
        dependencies: { a: "^1.0.0" },
        devDependencies: { b: "^1.0.0" },
      },
      "node_modules/a": {
        version: "1.2.0",
        resolved: "https://packages.example/a/-/a-1.2.0.tgz",
        integrity: VALID_INTEGRITY,
        license: "MIT",
        dependencies: { c: "^2.0.0" },
        peerDependencies: { p: "^1.0.0" },
      },
      "node_modules/b": {
        version: "1.1.0",
        resolved: "https://packages.example/b/-/b-1.1.0.tgz",
        integrity: VALID_INTEGRITY,
        license: "MIT",
        dev: true,
        optionalDependencies: { o: "^1.0.0" },
      },
      "node_modules/c": {
        version: "2.3.0",
        resolved: "https://packages.example/c/-/c-2.3.0.tgz",
        integrity: VALID_INTEGRITY,
        license: "MIT",
      },
      "node_modules/o": {
        version: "1.4.0",
        resolved: "https://packages.example/o/-/o-1.4.0.tgz",
        integrity: VALID_INTEGRITY,
        license: "MIT",
        dev: true,
        optional: true,
      },
      "node_modules/p": {
        version: "1.0.0",
        resolved: "https://packages.example/p/-/p-1.0.0.tgz",
        integrity: VALID_INTEGRITY,
        license: "MIT",
      },
    },
  };
  return { lock, overrides: {} };
}

function lockText(lock) {
  return `${JSON.stringify(lock, null, 2)}\n`;
}

function fixtureErrors(edit, overrides = {}) {
  const fixture = baseFixture();
  edit?.(fixture.lock);
  return checkPackageLock("fixture/package-lock.json", lockText(fixture.lock), { overrides });
}

function expectFixtureError(edit, expected, overrides = {}) {
  const errors = fixtureErrors(edit, overrides);
  assert.ok(
    errors.some((error) => expected.test(error)),
    `expected ${expected} in errors:\n${errors.join("\n") || "(none)"}`,
  );
}

test("all tracked npm lock files are covered, non-empty and paired with package manifests", () => {
  const tracked = execFileSync("git", ["ls-files"], { cwd: REPO, encoding: "utf8" }).split("\n").filter(Boolean);
  const trackedLocks = tracked
    .filter((rel) => /(?:^|\/)package-lock\.json$/.test(rel))
    .sort(compareCodeUnits);
  assert.deepEqual(trackedLocks, [...LOCK_FILES].sort(compareCodeUnits));
  for (const { relPath, manifestRel, rawText } of actualInputs()) {
    assert.ok(fs.statSync(path.join(REPO, relPath)).size > 0, `${relPath} must not be empty`);
    assert.ok(rawText.trim().length > 0, `${relPath} must contain text`);
    assert.ok(fs.existsSync(path.join(REPO, manifestRel)), `${relPath} has sibling ${manifestRel}`);
  }
});

test("tracked lock files satisfy the v3 schema, archive identity, integrity and root identity", () => {
  for (const { relPath, manifest, rawText } of actualInputs()) {
    const { lock, errors } = validateLockStructure(relPath, rawText);
    assert.deepEqual(errors, [], `${relPath} schema errors`);
    assert.equal(lock.name, manifest.name, `${relPath} name follows ${manifest.name}`);
    assert.equal(lock.version, manifest.version, `${relPath} version follows ${manifest.version}`);
  }
});

test("every locked dependency, optional dependency and peer resolves to a compatible version", () => {
  for (const { relPath, rawText } of actualInputs()) {
    const { lock } = validateLockStructure(relPath, rawText);
    const manifest = JSON.parse(read(relPath.replace(/package-lock\.json$/, "package.json")));
    const errors = validateLockGraph(relPath, lock, { overrides: manifest.overrides ?? {} });
    assert.deepEqual(errors, [], `${relPath} graph errors`);
  }
});

test("every locked package is reachable and carries the dev and optional flags implied by the graph", () => {
  for (const { relPath, rawText } of actualInputs()) {
    const { lock } = validateLockStructure(relPath, rawText);
    const errors = validateLockFlags(relPath, lock);
    assert.deepEqual(errors, [], `${relPath} reachability errors`);
  }
});

test("lock parser rejects empty, corrupt, truncated, wrong-version and malformed documents", () => {
  const valid = lockText(baseFixture().lock);
  const directCases = [
    ["empty", "", /must not be empty/],
    ["whitespace", " \n\t", /must not be empty/],
    ["corrupt", "{", /invalid JSON/],
    ["truncated", valid.slice(0, Math.floor(valid.length / 2)), /invalid JSON/],
    ["array", "[]", /must be a JSON object/],
  ];
  for (const [label, raw, expected] of directCases) {
    const errors = checkPackageLock("fixture/package-lock.json", raw);
    assert.ok(errors.some((error) => expected.test(error)), `${label}: ${errors.join("\n") || "(none)"}`);
  }

  expectFixtureError((lock) => {
    lock.lockfileVersion = 2;
  }, /lockfileVersion must be 3/);
  expectFixtureError((lock) => {
    lock.requires = false;
  }, /requires must be true/);
  expectFixtureError((lock) => {
    lock.extra = true;
  }, /unexpected top-level field "extra"/);
  expectFixtureError((lock) => {
    delete lock.packages[""];
  }, /root package entry is missing/);
  expectFixtureError((lock) => {
    lock.packages["../escape"] = { version: "1.0.0" };
  }, /invalid package path "\.\.\/escape"/);
  expectFixtureError((lock) => {
    lock.packages["node_modules/c"].version = "not-semver";
  }, /invalid version/);
  expectFixtureError((lock) => {
    lock.packages["node_modules/c"].resolved = "https://packages.example/c/-/c-9.9.9.tgz";
  }, /resolved archive path must be/);
  expectFixtureError((lock) => {
    lock.packages["node_modules/c"].resolved = "http://packages.example/c/-/c-2.3.0.tgz";
  }, /plain https archive URL/);
  expectFixtureError((lock) => {
    lock.packages["node_modules/c"].integrity = "sha512-abc";
  }, /sha512 base64 integrity hash/);
  expectFixtureError((lock) => {
    lock.packages["node_modules/c"].link = true;
  }, /must not be a link/);
  expectFixtureError((lock) => {
    lock.packages["node_modules/c"].os = "linux";
  }, /os must be a string array/);
  expectFixtureError((lock) => {
    lock.packages["node_modules/c"].peerDependenciesMeta = { ghost: { optional: "yes" } };
  }, /peerDependenciesMeta "ghost" must be an object with a boolean optional/);
});

test("lock graph rejects missing, unsatisfied, malformed and peer references and orphan entries", () => {
  expectFixtureError((lock) => {
    lock.packages["node_modules/a"].dependencies.missing = "^1.0.0";
  }, /references missing locked dependency/);
  expectFixtureError((lock) => {
    lock.packages["node_modules/a"].dependencies.c = "^2.4.0";
  }, /dependencies "c"@\^2\.4\.0 resolves to node_modules\/c@2\.3\.0/);
  expectFixtureError((lock) => {
    lock.packages["node_modules/a"].dependencies.c = "not-a-range";
  }, /has invalid range/);
  expectFixtureError((lock) => {
    lock.packages["node_modules/a"].peerDependencies.p = "^2.0.0";
  }, /peerDependencies "p"@\^2\.0\.0 resolves to node_modules\/p@1\.0\.0/);
  expectFixtureError((lock) => {
    lock.packages["node_modules/a"].peerDependencies.missing = "^1.0.0";
  }, /peerDependencies "missing" references missing locked dependency/);
  expectFixtureError((lock) => {
    lock.packages["node_modules/orphan"] = {
      version: "1.0.0",
      resolved: "https://packages.example/orphan/-/orphan-1.0.0.tgz",
      integrity: VALID_INTEGRITY,
      license: "MIT",
      dev: true,
      optional: true,
    };
  }, /orphan package entry "node_modules\/orphan" is not reachable/);
  expectFixtureError((lock) => {
    lock.packages["node_modules/c"].optional = true;
  }, /optional flag must be false/);
  expectFixtureError((lock) => {
    lock.packages["node_modules/b"].dev = false;
  }, /dev flag must be true/);
  expectFixtureError((lock) => {
    lock.packages["node_modules/a"].optionalDependencies = { missing: "^1.0.0" };
  }, /optionalDependencies "missing" references missing locked dependency/);
});

test("optional peers may be absent and overrides govern alias or downgraded locked versions", () => {
  assert.deepEqual(
    fixtureErrors((lock) => {
      lock.packages["node_modules/a"].peerDependencies.extra = "^1.0.0";
      lock.packages["node_modules/a"].peerDependenciesMeta = { extra: { optional: true } };
    }),
    [],
  );

  const aliasFixture = baseFixture();
  aliasFixture.lock.packages[""].dependencies.sharp = "^0.35.4";
  aliasFixture.lock.packages["node_modules/sharp"] = {
    name: "colour",
    version: "1.2.0",
    resolved: "https://packages.example/colour/-/colour-1.2.0.tgz",
    integrity: VALID_INTEGRITY,
    license: "MIT",
  };
  assert.deepEqual(
    checkPackageLock("fixture/package-lock.json", lockText(aliasFixture.lock), {
      overrides: { sharp: "npm:colour@^1.0.0" },
    }),
    [],
  );
  const aliasErrors = checkPackageLock("fixture/package-lock.json", lockText(aliasFixture.lock), {
    overrides: { sharp: "npm:other@^1.0.0" },
  });
  assert.ok(aliasErrors.some((error) => /override for "sharp" expects alias "other"/.test(error)), aliasErrors.join("\n"));

  const overrideFixture = baseFixture();
  overrideFixture.lock.packages["node_modules/a"].dependencies.c = "^2.4.0";
  assert.deepEqual(
    checkPackageLock("fixture/package-lock.json", lockText(overrideFixture.lock), {
      overrides: { c: "2.3.0" },
    }),
    [],
  );
  const downgradeErrors = checkPackageLock("fixture/package-lock.json", lockText(overrideFixture.lock));
  assert.ok(downgradeErrors.some((error) => /resolves to node_modules\/c@2\.3\.0/.test(error)), downgradeErrors.join("\n"));
});
