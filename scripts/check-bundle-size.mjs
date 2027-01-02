#!/usr/bin/env node
/**
 * Fail-Closed executable and release artifact size ceiling gate (PD-1215, PD-1220, PD-1226).
 *
 * Single source of truth for shipped desktop executable budgets (100 MiB under thin-LTO + strip)
 * and packaged installer/archive ceilings across macOS, Linux, and Windows.
 *
 * Usage:
 *   node scripts/check-bundle-size.mjs --kind desktop-bin <path> [--label <name>]
 *   node scripts/check-bundle-size.mjs --kind desktop-bin-nolto <path> [--label <name>]
 *   node scripts/check-bundle-size.mjs --kind release-asset <path> [--name <asset-name>] [--nolto]
 *   node scripts/check-bundle-size.mjs --kind release-dir <dir> [--nolto]
 *
 * Uses Node.js built-in modules only.
 */

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const MIB = 1024 * 1024;
const KIB = 1024;

/** Shipped desktop executable ceiling (`lto = "thin"`, `strip = "symbols"`, PD-1215/PD-1220). */
export const DESKTOP_EXECUTABLE_MAX_BYTES = 100 * MIB;
/** CI non-LTO (`CARGO_PROFILE_RELEASE_LTO=off`) desktop executable ceiling (`ci-full.yml`). */
export const DESKTOP_EXECUTABLE_NOLTO_MAX_BYTES = 128 * MIB;
/** Minimum plausible desktop executable size (1 MiB) to fail closed on empty/truncated outputs. */
export const DESKTOP_EXECUTABLE_MIN_BYTES = 1 * MIB;

/**
 * Explicit upper bounds per shipped release artifact kind.
 *
 * - macOS single-arch `.dmg` / `.app.tar.gz` bundle `ConsorsOffice` + 2 Quick Look `.appex` plugins.
 * - Linux `.AppImage` bundles GTK/WebKit/GLib runtime libraries (v0.2.1 baseline: 124.9 MB).
 * - Windows NSIS `-setup.exe` and Linux `.deb` / `.rpm` are compressed single-arch packages.
 */
export const RELEASE_ASSET_CEILINGS = Object.freeze({
  dmg: 120 * MIB,
  dmgNoLto: 140 * MIB,
  appTarGz: 120 * MIB,
  nsisSetupExe: 100 * MIB,
  deb: 100 * MIB,
  rpm: 100 * MIB,
  appImage: 180 * MIB,
  signature: 16 * KIB,
  metadata: 2 * MIB,
});

export function formatBytes(bytes) {
  if (bytes >= MIB) return `${(bytes / MIB).toFixed(2)} MiB`;
  if (bytes >= KIB) return `${(bytes / KIB).toFixed(1)} KiB`;
  return `${bytes} B`;
}

/**
 * Returns the fail-closed maximum byte ceiling for a release asset filename.
 * Throws on unknown filenames so newly added artifacts cannot silently skip size checks.
 */
export function maxBytesForReleaseAsset(name, { nolto = false } = {}) {
  const base = path.basename(String(name ?? "").trim());
  if (!base) {
    throw new Error("release asset name is empty");
  }
  if (base.endsWith(".sig")) return RELEASE_ASSET_CEILINGS.signature;
  if (base === "latest.json" || base === "SHA256SUMS.txt") return RELEASE_ASSET_CEILINGS.metadata;
  if (base.endsWith(".app.tar.gz")) return RELEASE_ASSET_CEILINGS.appTarGz;
  if (base.endsWith(".dmg")) {
    return nolto ? RELEASE_ASSET_CEILINGS.dmgNoLto : RELEASE_ASSET_CEILINGS.dmg;
  }
  if (base.endsWith("-setup.exe")) return RELEASE_ASSET_CEILINGS.nsisSetupExe;
  if (base.endsWith(".deb")) return RELEASE_ASSET_CEILINGS.deb;
  if (base.endsWith(".rpm")) return RELEASE_ASSET_CEILINGS.rpm;
  if (base.endsWith(".AppImage")) return RELEASE_ASSET_CEILINGS.appImage;
  throw new Error(`no size ceiling defined for release asset '${base}'`);
}

/**
 * Verifies that `filePath` exists, is a regular file, and satisfies `minBytes <= size <= maxBytes`.
 */
export function checkFileSize({ filePath, maxBytes, minBytes = 1, label = "" }) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
    throw new Error(`invalid maxBytes ceiling: ${maxBytes}`);
  }
  if (!Number.isSafeInteger(minBytes) || minBytes < 1 || minBytes > maxBytes) {
    throw new Error(`invalid minBytes floor: ${minBytes}`);
  }
  if (!filePath || !fs.existsSync(filePath)) {
    throw new Error(`${label || filePath || "(empty path)"} does not exist`);
  }
  const stat = fs.statSync(filePath);
  if (!stat.isFile()) {
    throw new Error(`${label || filePath} is not a regular file`);
  }
  const bytes = stat.size;
  const display = label || path.basename(filePath);
  if (bytes < minBytes) {
    throw new Error(
      `${display} (${bytes} B / ${formatBytes(bytes)}) is below minimum floor (${minBytes} B / ${formatBytes(minBytes)})`,
    );
  }
  if (bytes > maxBytes) {
    const over = bytes - maxBytes;
    throw new Error(
      `${display} (${bytes} B / ${formatBytes(bytes)}) exceeds size ceiling (${maxBytes} B / ${formatBytes(maxBytes)}) by ${over} B (${formatBytes(over)})`,
    );
  }
  return {
    label: display,
    filePath,
    bytes,
    maxBytes,
    headroomBytes: maxBytes - bytes,
  };
}

/**
 * Verifies every regular file inside a staged release artifact directory against its explicit ceiling.
 */
export function checkReleaseDir(dir, { nolto = false } = {}) {
  if (!dir || !fs.existsSync(dir)) {
    throw new Error(`release artifact directory '${dir}' does not exist`);
  }
  const entries = fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  if (entries.length === 0) {
    throw new Error(`release artifact directory '${dir}' contains no files`);
  }
  return entries.map((name) => {
    const maxBytes = maxBytesForReleaseAsset(name, { nolto });
    const minBytes = name.endsWith(".sig") || name === "latest.json" || name === "SHA256SUMS.txt" ? 1 : 1024;
    return checkFileSize({
      filePath: path.join(dir, name),
      maxBytes,
      minBytes,
      label: name,
    });
  });
}

export function parseCliArgs(argv) {
  let kind = "";
  let target = "";
  let name = "";
  let label = "";
  let nolto = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--kind" && argv[i + 1]) {
      kind = argv[++i];
    } else if (arg === "--name" && argv[i + 1]) {
      name = argv[++i];
    } else if (arg === "--label" && argv[i + 1]) {
      label = argv[++i];
    } else if (arg === "--nolto") {
      nolto = true;
    } else if (!arg.startsWith("--") && !target) {
      target = arg;
    } else {
      throw new Error(`unknown or incomplete argument '${arg}'`);
    }
  }
  if (!kind || !target) {
    throw new Error(
      "usage: check-bundle-size.mjs --kind <desktop-bin|desktop-bin-nolto|release-asset|release-dir> <path> [--name <asset-name>] [--label <label>] [--nolto]",
    );
  }
  return { kind, target, name, label, nolto };
}

export function runCli(argv, { log = console.log } = {}) {
  const { kind, target, name, label, nolto } = parseCliArgs(argv);
  let results;
  if (kind === "desktop-bin") {
    results = [
      checkFileSize({
        filePath: target,
        maxBytes: DESKTOP_EXECUTABLE_MAX_BYTES,
        minBytes: DESKTOP_EXECUTABLE_MIN_BYTES,
        label: label || path.basename(target),
      }),
    ];
  } else if (kind === "desktop-bin-nolto") {
    results = [
      checkFileSize({
        filePath: target,
        maxBytes: DESKTOP_EXECUTABLE_NOLTO_MAX_BYTES,
        minBytes: DESKTOP_EXECUTABLE_MIN_BYTES,
        label: label || `${path.basename(target)} (non-LTO CI)`,
      }),
    ];
  } else if (kind === "release-asset") {
    const assetName = name || path.basename(target);
    const maxBytes = maxBytesForReleaseAsset(assetName, { nolto });
    const minBytes = assetName.endsWith(".sig") || assetName === "latest.json" || assetName === "SHA256SUMS.txt" ? 1 : 1024;
    results = [
      checkFileSize({
        filePath: target,
        maxBytes,
        minBytes,
        label: label || assetName,
      }),
    ];
  } else if (kind === "release-dir") {
    results = checkReleaseDir(target, { nolto });
  } else {
    throw new Error(`unknown --kind '${kind}'`);
  }

  for (const r of results) {
    log(
      `Size check passed: ${r.label} = ${formatBytes(r.bytes)} (${r.bytes} B) <= ${formatBytes(r.maxBytes)} (${r.maxBytes} B), headroom ${formatBytes(r.headroomBytes)}.`,
    );
  }
  return results;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    runCli(process.argv.slice(2));
  } catch (err) {
    console.error(`::error::${err?.message ?? err}`);
    process.exit(1);
  }
}
