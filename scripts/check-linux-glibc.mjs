#!/usr/bin/env node
/**
 * GLIBC symbol-version ceiling of a built Linux binary (PD-521).
 *
 * The shipped Linux packages are built on the Ubuntu 22.04 runner image, which fixes their minimum GLIBC
 * at 2.35 (the webview library version ties the build distribution). A build that silently moved to a newer
 * runner image would require newer symbol versions and stop starting on the supported baseline, so the
 * required `GLIBC_x.y` versions are read from the binary (`readelf --version-info`, with `objdump -T` as a
 * fallback) and any version above the ceiling fails the check. Finding no GLIBC versions is also a failure
 * so a missing or unreadable binary cannot pass silently.
 *
 * Usage: node scripts/check-linux-glibc.mjs [--ceiling <version>] <binary> [...]
 */

import { spawnSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const MAX_GLIBC = "2.35";
const GLIBC_VERSION_TOKEN = /GLIBC_(\d+(?:\.\d+)+)/g;
const MAX_TOOL_OUTPUT = 16 * 1024 * 1024;

/** Unique `x.y[.z]` GLIBC symbol versions named in tool output, sorted ascending. */
export function parseGlibcVersions(text) {
  const versions = new Set();
  for (const match of String(text).matchAll(GLIBC_VERSION_TOKEN)) versions.add(match[1]);
  return [...versions].sort(compareGlibcVersions);
}

export function compareGlibcVersions(a, b) {
  const left = String(a).split(".").map(Number);
  const right = String(b).split(".").map(Number);
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference < 0 ? -1 : 1;
  }
  return 0;
}

/** Problems for the GLIBC versions found: empty when at least one exists (unless allowed) and none exceeds `ceiling`. */
export function glibcCeilingProblems(versions, ceiling = MAX_GLIBC, { label = "artifact", allowEmpty = false } = {}) {
  const unique = [...new Set(versions)].sort(compareGlibcVersions);
  if (unique.length === 0) return allowEmpty ? [] : [`no GLIBC symbol versions found in ${label}`];
  return unique
    .filter((version) => compareGlibcVersions(version, ceiling) > 0)
    .map((version) => `${label} requires GLIBC_${version}, above the ${ceiling} ceiling`);
}

function toolOutput(result) {
  return `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
}

function firstLine(result) {
  return toolOutput(result).trim().split(/\r?\n/)[0] ?? "";
}

/** Problems of one binary against the ceiling; missing tools and missing symbols both fail. */
export function binaryGlibcProblems(binary, { ceiling = MAX_GLIBC, spawn = spawnSync } = {}) {
  const readelf = spawn("readelf", ["--version-info", binary], { encoding: "utf8", maxBuffer: MAX_TOOL_OUTPUT });
  let versions = readelf.error ? [] : parseGlibcVersions(toolOutput(readelf));
  if (versions.length === 0) {
    const objdump = spawn("objdump", ["-T", binary], { encoding: "utf8", maxBuffer: MAX_TOOL_OUTPUT });
    if (objdump.error) {
      if (readelf.error) {
        return [`readelf and objdump could not inspect ${binary}: readelf: ${readelf.error.message}; objdump: ${objdump.error.message}`];
      }
      if (readelf.status !== 0) {
        const detail = firstLine(readelf);
        return [`readelf and objdump could not inspect ${binary}${detail ? `: ${detail}` : ""}`];
      }
      return [`readelf produced no GLIBC symbol versions and objdump could not inspect ${binary}: ${objdump.error.message}`];
    }
    versions = parseGlibcVersions(toolOutput(objdump));
    if (versions.length === 0 && (readelf.error || readelf.status !== 0 || objdump.status !== 0)) {
      const detail = readelf.error ? readelf.error.message : firstLine(readelf);
      return [`readelf and objdump failed on ${binary}${detail ? `: ${detail}` : ""}`];
    }
  }
  return glibcCeilingProblems(versions, ceiling, { label: path.basename(binary) });
}

/** Runs the CLI over `args`; returns 0 on success and 1 on any violation or usage error (fail closed). */
export function runCli(args, { checkBinary = binaryGlibcProblems, log = console.log, error = console.error } = {}) {
  try {
    let ceiling = MAX_GLIBC;
    const binaries = [];
    for (let index = 0; index < args.length; index += 1) {
      if (args[index] === "--ceiling") {
        ceiling = args[index + 1] ?? "";
        index += 1;
      } else if (args[index].startsWith("--")) {
        throw new Error(`unknown option '${args[index]}'`);
      } else {
        binaries.push(args[index]);
      }
    }
    if (!/^\d+(?:\.\d+)+$/.test(ceiling)) throw new Error(`ceiling must be a dotted version like ${MAX_GLIBC}`);
    if (binaries.length === 0) throw new Error("usage: check-linux-glibc.mjs [--ceiling <version>] <binary> [...]");
    const problems = binaries.flatMap((binary) => checkBinary(binary, { ceiling }));
    if (problems.length) {
      for (const problem of problems) error(`::error::${problem}`);
      return 1;
    }
    for (const binary of binaries) log(`${binary}: GLIBC <= ${ceiling} ok`);
    return 0;
  } catch (err) {
    error(`::error::${err.message}`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(runCli(process.argv.slice(2)));
}
