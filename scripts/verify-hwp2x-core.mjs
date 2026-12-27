#!/usr/bin/env node
/**
 * Vendored hwp2x WASM integrity and provenance guard.
 *
 * vendor/hwp2x-core/ holds the prebuilt Apache-2.0 hwp2x WASM package for apps/hwp-studio.
 * CI never rebuilds it; this guard fails closed when:
 *  - PROVENANCE.json or package.json is missing, malformed, or disagrees on package/version/license,
 *  - any listed artifact is missing, has a mismatched byte size or SHA-256 digest,
 *  - an unlisted file exists in vendor/hwp2x-core/,
 *  - hwp2x_bg.wasm does not begin with a valid WebAssembly v1 header,
 *  - hwp2x.js fails `node --check`.
 * Uses Node built-in modules only.
 */

import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const VENDOR_DIR_REL = "vendor/hwp2x-core";
export const PROVENANCE_REL = `${VENDOR_DIR_REL}/PROVENANCE.json`;
export const PACKAGE_JSON_REL = `${VENDOR_DIR_REL}/package.json`;
export const REQUIRED_VENDOR_FILES = [
  "LICENSE",
  "THIRD_PARTY.md",
  "hwp2x.d.ts",
  "hwp2x.js",
  "hwp2x_bg.wasm",
  "hwp2x_bg.wasm.d.ts",
  "package.json",
];

const SHA256_RE = /^[0-9a-f]{64}$/;
const SHA1_RE = /^[0-9a-f]{40}$/;
const SEMVER_RE = /^\d+\.\d+\.\d+$/;
const SAFE_NAME_RE = /^[A-Za-z0-9_.-]+$/;
const EXPECTED_SOURCE_URL = "https://github.com/AquilaXk/hwp2x";
const WASM_MAGIC_HEX = "0061736d";

export function sha256File(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function checkProvenanceFields(provenance) {
  const errors = [];
  if (provenance.schemaVersion !== 1) errors.push(`${PROVENANCE_REL}: schemaVersion must be 1`);
  if (provenance.package !== "hwp2x") errors.push(`${PROVENANCE_REL}: package must be 'hwp2x'`);
  if (!SEMVER_RE.test(String(provenance.version))) errors.push(`${PROVENANCE_REL}: version must be semver x.y.z`);
  if (provenance.license !== "Apache-2.0") errors.push(`${PROVENANCE_REL}: license must be 'Apache-2.0'`);
  if (provenance.source !== EXPECTED_SOURCE_URL) {
    errors.push(`${PROVENANCE_REL}: source must be '${EXPECTED_SOURCE_URL}'`);
  }
  if (!SHA1_RE.test(String(provenance.commit))) errors.push(`${PROVENANCE_REL}: commit must be 40 lowercase hex`);
  if (!SHA256_RE.test(String(provenance.tarballSha256))) {
    errors.push(`${PROVENANCE_REL}: tarballSha256 must be 64 lowercase hex`);
  }
  return errors;
}

function checkArtifactEntries(artifacts) {
  const errors = [];
  if (!artifacts || typeof artifacts !== "object" || Array.isArray(artifacts)) {
    return [`${PROVENANCE_REL}: artifacts must be an object`];
  }
  for (const name of REQUIRED_VENDOR_FILES) {
    if (!(name in artifacts)) errors.push(`${PROVENANCE_REL}: artifact ${name} is not listed`);
  }
  for (const [name, entry] of Object.entries(artifacts)) {
    if (!SAFE_NAME_RE.test(name)) errors.push(`${PROVENANCE_REL}: unsafe artifact name '${name}'`);
    if (!Number.isInteger(entry?.bytes) || entry.bytes <= 0) {
      errors.push(`${PROVENANCE_REL}: ${name} bytes must be a positive integer`);
    }
    if (!SHA256_RE.test(String(entry?.sha256))) {
      errors.push(`${PROVENANCE_REL}: ${name} sha256 must be 64 lowercase hex`);
    }
  }
  return errors;
}

function checkArtifactFiles(dir, artifacts) {
  const errors = [];
  let dirStat;
  try {
    dirStat = fs.lstatSync(dir);
  } catch {
    return [`${VENDOR_DIR_REL} is missing`];
  }
  if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) {
    return [`${VENDOR_DIR_REL} must be a regular directory (symlinks are refused)`];
  }
  for (const [name, entry] of Object.entries(artifacts)) {
    if (!SAFE_NAME_RE.test(name)) continue;
    const file = path.join(dir, name);
    let stat;
    try {
      stat = fs.lstatSync(file);
    } catch {
      errors.push(`${VENDOR_DIR_REL}/${name} is missing`);
      continue;
    }
    if (stat.isSymbolicLink() || !stat.isFile()) {
      errors.push(`${VENDOR_DIR_REL}/${name} must be a regular file (symlinks are refused)`);
      continue;
    }
    if (stat.size !== entry.bytes) {
      errors.push(`${VENDOR_DIR_REL}/${name} is ${stat.size} bytes, PROVENANCE.json records ${entry.bytes}`);
      continue;
    }
    if (sha256File(file) !== entry.sha256) {
      errors.push(`${VENDOR_DIR_REL}/${name} SHA-256 differs from PROVENANCE.json`);
    }
  }
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) {
      errors.push(`${VENDOR_DIR_REL}/${entry.name} must not be a symbolic link`);
      continue;
    }
    if (entry.name !== "PROVENANCE.json" && !(entry.name in artifacts)) {
      errors.push(`${VENDOR_DIR_REL}/${entry.name} is not listed in PROVENANCE.json`);
    }
  }
  return errors;
}

function checkPackageManifest(root, provenance) {
  const errors = [];
  const file = path.join(root, PACKAGE_JSON_REL);
  let stat;
  try {
    stat = fs.lstatSync(file);
  } catch {
    return [`${PACKAGE_JSON_REL} is missing`];
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    return [`${PACKAGE_JSON_REL} must be a regular file (symlinks are refused)`];
  }
  let pkg;
  try {
    pkg = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    return [`${PACKAGE_JSON_REL} cannot be parsed: ${err.message}`];
  }
  if (pkg.name !== "hwp2x") errors.push(`${PACKAGE_JSON_REL}: name must be 'hwp2x'`);
  if (pkg.version !== provenance.version) {
    errors.push(`${PACKAGE_JSON_REL}: version '${pkg.version}' differs from PROVENANCE.json '${provenance.version}'`);
  }
  if (pkg.license !== "Apache-2.0") errors.push(`${PACKAGE_JSON_REL}: license must be 'Apache-2.0'`);
  if (pkg.main !== "hwp2x.js") errors.push(`${PACKAGE_JSON_REL}: main must be 'hwp2x.js'`);
  if (pkg.types !== "hwp2x.d.ts") errors.push(`${PACKAGE_JSON_REL}: types must be 'hwp2x.d.ts'`);
  return errors;
}

function checkWasmAndJs(dir) {
  const errors = [];
  const wasmFile = path.join(dir, "hwp2x_bg.wasm");
  if (fs.existsSync(wasmFile)) {
    const fd = fs.openSync(wasmFile, "r");
    try {
      const header = Buffer.alloc(8);
      const bytesRead = fs.readSync(fd, header, 0, 8, 0);
      if (bytesRead < 8 || header.subarray(0, 4).toString("hex") !== WASM_MAGIC_HEX || header.readUInt32LE(4) !== 1) {
        errors.push(`${VENDOR_DIR_REL}/hwp2x_bg.wasm is not a valid WebAssembly v1 module`);
      }
    } finally {
      fs.closeSync(fd);
    }
  }
  const jsFile = path.join(dir, "hwp2x.js");
  if (fs.existsSync(jsFile)) {
    const check = spawnSync(process.execPath, ["--check", jsFile], { encoding: "utf8" });
    if (check.status !== 0) {
      errors.push(`${VENDOR_DIR_REL}/hwp2x.js failed syntax check: ${(check.stderr || "").trim()}`);
    }
  }
  return errors;
}

/** Returns a list of problems (empty when vendor/hwp2x-core matches its provenance and checks). */
export function checkVendorHwp2xCore(root) {
  const dir = path.join(root, VENDOR_DIR_REL);
  const provenanceFile = path.join(root, PROVENANCE_REL);
  let provStat;
  try {
    provStat = fs.lstatSync(provenanceFile);
  } catch {
    return [`${PROVENANCE_REL} is missing`];
  }
  if (provStat.isSymbolicLink() || !provStat.isFile()) {
    return [`${PROVENANCE_REL} must be a regular file (symlinks are refused)`];
  }
  let provenance;
  try {
    provenance = JSON.parse(fs.readFileSync(provenanceFile, "utf8"));
  } catch (err) {
    return [`${PROVENANCE_REL} cannot be parsed: ${err.message}`];
  }
  const errors = [
    ...checkProvenanceFields(provenance),
    ...checkArtifactEntries(provenance.artifacts),
    ...checkPackageManifest(root, provenance),
  ];
  if (errors.length > 0) return errors;
  return [...checkArtifactFiles(dir, provenance.artifacts), ...checkWasmAndJs(dir)];
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = process.cwd();
  const errors = checkVendorHwp2xCore(root);
  if (errors.length > 0) {
    console.error("hwp2x vendored WASM verification failed:");
    for (const e of errors) console.error(`  - ${e}`);
    process.exit(1);
  }
  console.log(`hwp2x vendored WASM verified (${REQUIRED_VENDOR_FILES.length} files).`);
}
