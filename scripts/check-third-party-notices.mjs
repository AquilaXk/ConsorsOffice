/**
 * Automated THIRD_PARTY_NOTICES.md and transitive license policy guard (PD-1220).
 *
 * Runs `cargo metadata --format-version 1 --locked` on both the root workspace (`Cargo.toml`) and
 * the Quick Look workspace (`apps/quicklook/rust/Cargo.toml`), verifies `deny.toml` allows only
 * permissive licenses globally (zero GPL/AGPL/LGPL-only crates across the full transitive closure
 * and zero MPL-2.0 crates outside the documented unmodified desktop-shell exceptions), and ensures
 * every direct permissive engine/format crate is documented in `THIRD_PARTY_NOTICES.md` with its
 * matching major.minor version and SPDX license tokens.
 *
 * Usage: node scripts/check-third-party-notices.mjs
 *
 * Uses Node.js built-in modules only.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { classifySpdx, parseMplNotices, verifyCargoMetadata } from "./verify-licenses.mjs";

const MAX_CARGO_METADATA_BYTES = 64 * 1024 * 1024;
const WORKSPACE_TARGETS = [
  { manifest: "Cargo.toml", allowDesktopMpl: true },
  { manifest: "apps/quicklook/rust/Cargo.toml", allowDesktopMpl: false },
];

export const REQUIRED_DIRECT_CRATES = [
  "rhwp",
  "hayro",
  "hayro-syntax",
  "calamine",
  "ironcalc_base",
  "rust_xlsxwriter",
  "parley",
  "parlance",
  "taffy",
  "pdf-writer",
  "quick-xml",
  "zip",
  "image",
  "encoding_rs",
  "flate2",
  "miniz_oxide",
  "crc32fast",
  "base64",
  "serde",
  "serde_json",
  "svg2pdf",
  "subsetter",
];

const REQUIRED_DENY_ALLOW_LICENSES = [
  "MIT",
  "Apache-2.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "ISC",
  "Zlib",
  "Unicode-3.0",
  "Unicode-DFS-2016",
  "CC0-1.0",
  "OFL-1.1",
  "BSL-1.0",
  "CDLA-Permissive-2.0",
  "OpenSSL",
  "IJG",
  "Unlicense",
  "Apache-2.0 WITH LLVM-exception",
];

const DISALLOWED_GLOBAL_ALLOW_RE = /^(?:[AL]?GPL|MPL|SSPL|EUPL|CDDL|CPAL|OSL|EPL|GFDL)/i;
const CRATE_BOUNDARY_RE = /[\w-]/;
const DIGIT_RE = /\d/;

function compareCodeUnits(a, b) {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

function hasBoundedToken(line, needle, boundaryRe) {
  if (!needle) return false;
  let fromIndex = 0;
  while (fromIndex <= line.length - needle.length) {
    const idx = line.indexOf(needle, fromIndex);
    if (idx < 0) return false;
    const before = idx > 0 ? line[idx - 1] : "";
    const after = idx + needle.length < line.length ? line[idx + needle.length] : "";
    if ((!before || !boundaryRe.test(before)) && (!after || !boundaryRe.test(after))) {
      return true;
    }
    fromIndex = idx + 1;
  }
  return false;
}

/**
 * Extracts `major.minor` from a SemVer string, returning null on invalid versions.
 */
export function majorMinor(version) {
  const match = /^(\d+)\.(\d+)(?:\.\d+(?:[-+][0-9A-Za-z.-]+)?)?$/.exec(String(version ?? "").trim());
  return match ? `${match[1]}.${match[2]}` : null;
}

/**
 * Extracts the distinct SPDX identifier tokens from an expression (ignoring operators and parens).
 */
export function licenseTokens(spdxExpr) {
  const tokens = new Set();
  const normalized = String(spdxExpr ?? "").replaceAll("/", " OR ");
  for (const part of normalized.split(/[\s()]+/)) {
    if (!part || part === "OR" || part === "AND" || part === "WITH") continue;
    tokens.add(part);
  }
  return [...tokens].sort(compareCodeUnits);
}

/**
 * Validates root `deny.toml` license allow-list policy (permissive-only global allow list, no
 * copyleft-only entries).
 */
export function parseDenyToml(text) {
  const errors = [];
  if (typeof text !== "string" || text.trim() === "") {
    return { errors: ["deny.toml is missing or empty"], allow: [] };
  }
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim() === "[licenses]");
  if (start < 0) {
    return { errors: ["deny.toml is missing a [licenses] section"], allow: [] };
  }
  let end = start + 1;
  while (end < lines.length && !lines[end].trim().startsWith("[")) {
    end += 1;
  }
  const section = lines.slice(start + 1, end).join("\n");
  const allowBlock = /^\s*allow\s*=\s*\[([\s\S]*?)\]/m.exec(section);
  if (!allowBlock) {
    return { errors: ["deny.toml [licenses] section is missing an allow = [...] list"], allow: [] };
  }
  const allow = [...allowBlock[1].matchAll(/"([^"]+)"/g)].map((match) => match[1]);
  if (allow.length === 0) {
    errors.push("deny.toml [licenses] allow list is empty");
  }
  for (const id of allow) {
    if (DISALLOWED_GLOBAL_ALLOW_RE.test(id)) {
      errors.push(`deny.toml [licenses] allow list must not globally allow copyleft license '${id}'`);
    }
  }
  const allowSet = new Set(allow);
  for (const required of REQUIRED_DENY_ALLOW_LICENSES) {
    if (!allowSet.has(required)) {
      errors.push(`deny.toml [licenses] allow list is missing permissive license '${required}'`);
    }
  }
  return { errors, allow };
}

/**
 * Collects the resolved versions and SPDX licenses of required direct (or patched) crates across
 * one or more Cargo metadata graphs.
 */
export function collectDirectAndPatchedCrates(metadataList, requiredNames = REQUIRED_DIRECT_CRATES) {
  const wanted = new Set(requiredNames);
  const found = new Map();
  const record = (pkg) => {
    if (!pkg || !wanted.has(pkg.name)) return;
    if (!found.has(pkg.name)) found.set(pkg.name, new Map());
    const mm = majorMinor(pkg.version);
    const key = `${mm ?? pkg.version}|${pkg.license ?? ""}`;
    if (!found.get(pkg.name).has(key)) {
      found.get(pkg.name).set(key, {
        name: pkg.name,
        version: pkg.version,
        majorMinor: mm,
        license: pkg.license ?? "",
      });
    }
  };

  for (const { metadata } of metadataList) {
    const byId = new Map((metadata.packages ?? []).map((pkg) => [pkg.id, pkg]));
    const nodes = new Map((metadata.resolve?.nodes ?? []).map((node) => [node.id, node]));
    const directIds = new Set();
    for (const memberId of metadata.workspace_members ?? []) {
      const node = nodes.get(memberId);
      for (const dep of node?.deps ?? []) {
        directIds.add(dep.pkg);
      }
    }
    for (const depId of directIds) {
      record(byId.get(depId));
    }
    // Also capture workspace-patched path crates (such as vendored `subsetter`) that are pinned in
    // `[patch.crates-io]` and linked into shipped targets.
    for (const pkg of metadata.packages ?? []) {
      if (wanted.has(pkg.name) && pkg.source === null) {
        record(pkg);
      }
    }
  }
  return found;
}

/**
 * Checks whether a crate name, its resolved major.minor version, and every SPDX token of its
 * license appear together on at least one line of `THIRD_PARTY_NOTICES.md`.
 */
export function noticeLineMatchesCrate(noticesLines, { name, majorMinor: mm, license }) {
  const requiredTokens = licenseTokens(license);
  if (requiredTokens.length === 0) return false;
  return noticesLines.some(
    (line) =>
      hasBoundedToken(line, name, CRATE_BOUNDARY_RE) &&
      hasBoundedToken(line, mm, DIGIT_RE) &&
      requiredTokens.every((token) => line.includes(token)),
  );
}

/**
 * Verifies `deny.toml`, full transitive Cargo metadata license closures, and `THIRD_PARTY_NOTICES.md`
 * coverage for every direct permissive engine/format crate.
 */
export function verifyThirdPartyNotices({
  metadataList,
  noticesText,
  denyTomlText,
  repoRoot,
  requiredCrates = REQUIRED_DIRECT_CRATES,
}) {
  const errors = [];
  if (typeof noticesText !== "string" || noticesText.trim() === "") {
    return {
      errors: ["THIRD_PARTY_NOTICES.md is missing or empty"],
      stats: null,
    };
  }

  const denyCheck = parseDenyToml(denyTomlText);
  errors.push(...denyCheck.errors);

  const mplNotices = parseMplNotices(noticesText);
  const uniquePackages = new Set();
  const desktopMplCrates = new Set();
  let totalPackages = 0;
  let disallowedCopyleft = 0;

  for (const { label, metadata, allowDesktopMpl } of metadataList) {
    errors.push(...verifyCargoMetadata(metadata, mplNotices, { repoRoot, label, allowDesktopMpl }));
    for (const pkg of metadata?.packages ?? []) {
      totalPackages += 1;
      uniquePackages.add(`${pkg.name}@${pkg.version}`);
      const verdict = classifySpdx(pkg.license);
      if (verdict.kind === "rejected") {
        disallowedCopyleft += 1;
      } else if (verdict.kind === "mpl") {
        if (allowDesktopMpl) desktopMplCrates.add(`${pkg.name}@${pkg.version}`);
        else disallowedCopyleft += 1;
      }
    }
  }

  const noticesLines = noticesText.split(/\r?\n/);
  const resolvedDirect = collectDirectAndPatchedCrates(metadataList, requiredCrates);
  let directEntriesChecked = 0;

  for (const crateName of requiredCrates) {
    const entries = resolvedDirect.get(crateName);
    if (!entries || entries.size === 0) {
      errors.push(`required direct/patched crate '${crateName}' was not resolved in Cargo metadata`);
      continue;
    }
    for (const entry of entries.values()) {
      directEntriesChecked += 1;
      if (!entry.majorMinor) {
        errors.push(`${crateName}: invalid resolved version '${entry.version}'`);
        continue;
      }
      const verdict = classifySpdx(entry.license);
      if (verdict.kind !== "permissive") {
        errors.push(
          `${crateName}@${entry.version}: direct engine/format crate must have a permissive license (found '${entry.license || "NONE"}')`,
        );
        continue;
      }
      if (!noticeLineMatchesCrate(noticesLines, entry)) {
        errors.push(
          `THIRD_PARTY_NOTICES.md is missing an entry naming '${crateName}' with major.minor '${entry.majorMinor}' and license '${entry.license}'`,
        );
      }
    }
  }

  return {
    errors,
    stats: {
      workspaces: metadataList.length,
      totalPackages,
      uniquePackages: uniquePackages.size,
      directCratesChecked: requiredCrates.length,
      directEntriesChecked,
      disallowedCopyleft,
      desktopMplCrates: desktopMplCrates.size,
    },
  };
}

function readCargoMetadata(repoRoot, manifestRel, cargoBin) {
  const raw = execFileSync(
    cargoBin,
    ["metadata", "--format-version", "1", "--locked", "--manifest-path", manifestRel],
    { cwd: repoRoot, maxBuffer: MAX_CARGO_METADATA_BYTES, encoding: "utf8" },
  );
  return JSON.parse(raw);
}

/**
 * Executes the full repository third-party notice and transitive license verification.
 */
export function checkRepositoryThirdPartyNotices(repoRoot, { cargoBin = "cargo" } = {}) {
  const noticesPath = path.join(repoRoot, "THIRD_PARTY_NOTICES.md");
  const denyPath = path.join(repoRoot, "deny.toml");
  const noticesText = fs.existsSync(noticesPath) ? fs.readFileSync(noticesPath, "utf8") : "";
  const denyTomlText = fs.existsSync(denyPath) ? fs.readFileSync(denyPath, "utf8") : "";

  const metadataList = [];
  for (const target of WORKSPACE_TARGETS) {
    try {
      const metadata = readCargoMetadata(repoRoot, target.manifest, cargoBin);
      metadataList.push({ label: target.manifest, metadata, allowDesktopMpl: target.allowDesktopMpl });
    } catch (err) {
      return {
        errors: [`${target.manifest}: cargo metadata failed (${err.message})`],
        stats: null,
      };
    }
  }

  return verifyThirdPartyNotices({ metadataList, noticesText, denyTomlText, repoRoot });
}

function canonicalPath(filePath) {
  try {
    return fs.realpathSync(filePath);
  } catch {
    return path.resolve(filePath);
  }
}

const isEntrypoint =
  process.argv[1] && canonicalPath(process.argv[1]) === canonicalPath(fileURLToPath(import.meta.url));
if (isEntrypoint) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const { errors, stats } = checkRepositoryThirdPartyNotices(root);
  if (errors.length > 0) {
    console.error(["Third-party notice & license check failed:", ...errors.map((e) => `  - ${e}`)].join("\n"));
    process.exitCode = 1;
  } else {
    console.log(
      `Third-party notice & license check passed (workspaces=${stats.workspaces}, total_packages=${stats.totalPackages}, unique_packages=${stats.uniquePackages}, direct_crates=${stats.directCratesChecked}, direct_entries=${stats.directEntriesChecked}, disallowed_copyleft=${stats.disallowedCopyleft}, desktop_mpl=${stats.desktopMplCrates}).`,
    );
  }
}
