#!/usr/bin/env node
/**
 * Helpers for the clean-runner release artifact smoke (PD-680): resolves a published release tag to the
 * fixed Windows/Linux x64 asset names and verifies downloaded assets against SHA256SUMS.txt and the
 * version in latest.json. The workflow `.github/workflows/release-artifact-smoke.yml` downloads the assets
 * and runs the existing installer and `--smoke` scenarios; this module only reads metadata and files.
 *
 * Usage:
 *   node scripts/release-artifact-smoke.mjs resolve --repo <owner/repo> [--event-tag <tag>] [--input-tag <tag>] [--github-output <file>]
 *   node scripts/release-artifact-smoke.mjs verify --dir <dir> --version <x.y.z> --file <asset> [--file <asset> ...]
 *   node scripts/release-artifact-smoke.mjs verify-updater --dir <dir> --version <x.y.z> --tag <vX.Y.Z> --platform <id> [--platform <id> ...]
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { PLATFORMS, verifyManifest } from "./release-assets.mjs";
import { escapeWorkflowCommand } from "./workflow-command.mjs";

export const SUMS_FILE = "SHA256SUMS.txt";
export const MANIFEST_FILE = "latest.json";
export const WINDOWS_ASSET_SUFFIX = "-windows-x64-setup.exe";
export const LINUX_ASSET_SUFFIX = "-linux-x64.deb";
const TAG_PATTERN = /^v((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?)$/;
const CHECKSUM_LINE_PATTERN = /^([0-9a-f]{64})  ([A-Za-z0-9._-]+)$/;
const ASSET_NAME_PATTERN = /^[A-Za-z0-9._-]+$/;
const MAX_METADATA_BYTES = 2 * 1024 * 1024;

/** Validates a release tag (`v1.2.3` or `v1.2.3-rc.1`) and returns it with the bare version. */
export function parseReleaseTag(raw) {
  if (typeof raw !== "string") throw new Error("release tag must be a string");
  const trimmed = raw.trim();
  const tag = trimmed.startsWith("v") ? trimmed : `v${trimmed}`;
  const match = TAG_PATTERN.exec(tag);
  if (!match) throw new Error(`release tag '${raw}' must look like v1.2.3 or v1.2.3-rc.1`);
  return { tag, version: match[1] };
}

/**
 * Resolves the published release tag: an explicit release/workflow input wins, otherwise the latest
 * published release is read from the GitHub API. Draft releases are refused; the release must carry
 * exactly one Windows x64 installer and Linux x64 deb asset plus the checksum file and manifest.
 */
export async function resolveReleaseTag({
  eventTag = "",
  inputTag = "",
  repo,
  token = "",
  fetchImpl = fetch,
} = {}) {
  if (typeof repo !== "string" || !/^[^/\s]+\/[^/\s]+$/.test(repo)) {
    throw new Error(`invalid repository '${repo}'`);
  }
  const explicit = (eventTag || inputTag || "").trim();
  const normalized = explicit ? parseReleaseTag(explicit).tag : null;
  const apiBase = `https://api.github.com/repos/${repo}`;
  const url = normalized
    ? `${apiBase}/releases/tags/${encodeURIComponent(normalized)}`
    : `${apiBase}/releases/latest`;
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "consorsoffice-release-artifact-smoke",
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetchImpl(url, { headers });
  if (!response.ok) throw new Error(`release lookup failed with HTTP ${response.status}`);
  const release = await response.json();
  if (!release || typeof release !== "object") throw new Error("release lookup returned no release");
  if (release.draft === true) {
    throw new Error(`release '${release.tag_name}' is a draft; smoke tests run on published releases only`);
  }
  const { tag, version } = parseReleaseTag(release.tag_name);
  if (normalized && tag !== normalized) {
    throw new Error(`release tag '${tag}' does not match requested '${normalized}'`);
  }
  const names = Array.isArray(release.assets)
    ? release.assets.map((asset) => asset?.name).filter((name) => typeof name === "string")
    : [];
  const pick = (suffix, label) => {
    const matches = names.filter((name) => name.endsWith(suffix));
    if (matches.length !== 1) {
      throw new Error(`release ${tag} must have exactly one ${label} asset ending '${suffix}', found ${matches.length}`);
    }
    const name = matches[0];
    if (!ASSET_NAME_PATTERN.test(name)) throw new Error(`release ${tag} has an invalid asset name '${name}'`);
    return name;
  };
  const windowsAsset = pick(WINDOWS_ASSET_SUFFIX, "Windows x64 installer");
  const linuxAsset = pick(LINUX_ASSET_SUFFIX, "Linux x64 deb package");
  for (const required of [SUMS_FILE, MANIFEST_FILE]) {
    if (!names.includes(required)) throw new Error(`release ${tag} is missing ${required}`);
  }
  return { tag, version, windowsAsset, linuxAsset };
}

/** Parses SHA256SUMS.txt strictly: lowercase hex digests, two-space separator, no paths or duplicates. */
export function parseChecksums(rawText) {
  if (typeof rawText !== "string" || rawText.trim().length === 0) {
    throw new Error(`${SUMS_FILE} is empty`);
  }
  if (Buffer.byteLength(rawText, "utf8") > MAX_METADATA_BYTES) {
    throw new Error(`${SUMS_FILE} exceeds ${MAX_METADATA_BYTES} bytes`);
  }
  const lines = rawText.replace(/\r\n/g, "\n").trimEnd().split("\n");
  const checksums = new Map();
  for (const line of lines) {
    const match = CHECKSUM_LINE_PATTERN.exec(line);
    if (!match) throw new Error(`${SUMS_FILE} contains malformed checksum line: '${line}'`);
    const [, digest, name] = match;
    if (checksums.has(name)) throw new Error(`${SUMS_FILE} lists duplicate entry for '${name}'`);
    checksums.set(name, digest);
  }
  return checksums;
}

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = fs.createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

/**
 * Verifies `latest.json` and every named downloaded file against SHA256SUMS.txt, and checks that the
 * manifest declares the release version.
 */
export async function verifyDownloadedArtifacts({ dir, version, files }) {
  if (typeof dir !== "string" || !dir) throw new Error("artifact directory is required");
  if (typeof version !== "string" || !version) throw new Error("version is required");
  if (!Array.isArray(files) || files.length === 0) throw new Error("at least one downloaded artifact must be named");
  const sumsPath = path.join(dir, SUMS_FILE);
  if (!fs.existsSync(sumsPath)) throw new Error(`${SUMS_FILE} was not downloaded into ${dir}`);
  const sumsText = fs.readFileSync(sumsPath, "utf8");
  if (Buffer.byteLength(sumsText, "utf8") > MAX_METADATA_BYTES) {
    throw new Error(`${SUMS_FILE} exceeds ${MAX_METADATA_BYTES} bytes`);
  }
  const checksums = parseChecksums(sumsText);

  const manifestTarget = path.join(dir, MANIFEST_FILE);
  if (!fs.existsSync(manifestTarget)) throw new Error(`${MANIFEST_FILE} was not downloaded into ${dir}`);
  const manifestText = fs.readFileSync(manifestTarget, "utf8");
  if (Buffer.byteLength(manifestText, "utf8") > MAX_METADATA_BYTES) {
    throw new Error(`${MANIFEST_FILE} exceeds ${MAX_METADATA_BYTES} bytes`);
  }
  let manifest;
  try {
    manifest = JSON.parse(manifestText);
  } catch (err) {
    throw new Error(`${MANIFEST_FILE} is invalid JSON: ${err.message}`);
  }
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    throw new Error(`${MANIFEST_FILE} must be a JSON object`);
  }
  if (manifest.version !== version) {
    throw new Error(`${MANIFEST_FILE} version is '${manifest.version}', expected '${version}'`);
  }

  const names = [...new Set([...files, MANIFEST_FILE])];
  const results = [];
  for (const name of names) {
    if (typeof name !== "string" || !ASSET_NAME_PATTERN.test(name)) {
      throw new Error(`invalid artifact name '${name}'`);
    }
    const expected = checksums.get(name);
    if (!expected) throw new Error(`${SUMS_FILE} has no entry for '${name}'`);
    const target = path.join(dir, name);
    if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
      throw new Error(`downloaded artifact is missing: ${target}`);
    }
    const actual = await sha256File(target);
    if (actual !== expected) {
      throw new Error(`${SUMS_FILE} digest for ${name} (${expected}) does not match downloaded file (${actual})`);
    }
    results.push({ name, sha256: actual, bytes: fs.statSync(target).size });
  }
  return results;
}

/**
 * Verifies downloaded updater packages of `platformIds` against SHA256SUMS.txt, `latest.json` fields
 * (version, platform keys, URLs, signature text and signed version) and the shipped minisign public key
 * over the exact package bytes. Used by the scheduled/release-published macOS updater check.
 */
export async function verifyPublishedUpdaterArtifacts({
  dir,
  version,
  tag,
  platformIds,
  publicKey,
} = {}) {
  if (typeof dir !== "string" || !dir) throw new Error("artifact directory is required");
  if (typeof version !== "string" || !version) throw new Error("version is required");
  const parsed = parseReleaseTag(tag);
  if (parsed.tag !== `v${version}` || parsed.version !== version) {
    throw new Error(`release tag '${tag}' does not match version '${version}'`);
  }
  if (!Array.isArray(platformIds) || platformIds.length === 0) {
    throw new Error("at least one updater platform must be named");
  }
  const files = [];
  for (const id of platformIds) {
    const platform = PLATFORMS[id];
    if (!platform) throw new Error(`unknown platform '${id}'`);
    for (const asset of platform.assets.filter((candidate) => candidate.signed)) {
      files.push(asset.name, `${asset.name}.sig`);
    }
  }
  if (files.length === 0) throw new Error("no signed updater assets selected");
  const results = await verifyDownloadedArtifacts({ dir, version, files });
  verifyManifest(dir, version, parsed.tag, {
    platformIds,
    ...(publicKey === undefined ? {} : { publicKey }),
  });
  return results;
}

export function parseCliArgs(argv) {
  const options = { files: [], platforms: [] };
  const optionalTagKeys = new Set(["event-tag", "input-tag"]);
  const requiredValueKeys = new Set(["repo", "github-output", "dir", "version", "tag"]);
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg.startsWith("--")) continue;
    const key = arg.slice(2);
    const next = index + 1 < argv.length ? argv[index + 1] : undefined;
    if (key === "file") {
      if (!next || next.startsWith("--")) throw new Error("--file requires a value");
      options.files.push(argv[(index += 1)]);
    } else if (key === "platform") {
      if (!next || next.startsWith("--")) throw new Error("--platform requires a value");
      options.platforms.push(argv[(index += 1)]);
    } else if (optionalTagKeys.has(key)) {
      if (next === undefined || next.startsWith("--")) throw new Error(`--${key} requires a value`);
      options[key] = argv[(index += 1)];
    } else if (requiredValueKeys.has(key)) {
      if (!next || next.startsWith("--")) throw new Error(`--${key} requires a value`);
      options[key] = argv[(index += 1)];
    } else {
      throw new Error(`unknown option '${arg}'`);
    }
  }
  return options;
}

async function main(argv) {
  const [command, ...rest] = argv;
  const options = parseCliArgs(rest);
  if (command === "resolve") {
    const result = await resolveReleaseTag({
      eventTag: options["event-tag"] ?? "",
      inputTag: options["input-tag"] ?? "",
      repo: options.repo ?? process.env.GITHUB_REPOSITORY ?? "",
      token: process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN ?? "",
    });
    if (options["github-output"]) {
      const lines = [
        `tag=${result.tag}`,
        `version=${result.version}`,
        `windows_asset=${result.windowsAsset}`,
        `linux_asset=${result.linuxAsset}`,
      ];
      fs.appendFileSync(options["github-output"], `${lines.join("\n")}\n`);
    }
    console.log(`Resolved ${result.tag}: ${result.windowsAsset}, ${result.linuxAsset}`);
    return;
  }
  if (command === "verify") {
    const results = await verifyDownloadedArtifacts({
      dir: options.dir,
      version: options.version,
      files: options.files,
    });
    for (const result of results) {
      console.log(`verified ${result.name} sha256=${result.sha256} bytes=${result.bytes}`);
    }
    return;
  }
  if (command === "verify-updater") {
    if (!options.tag) throw new Error("--tag is required");
    const results = await verifyPublishedUpdaterArtifacts({
      dir: options.dir,
      version: options.version,
      tag: options.tag,
      platformIds: options.platforms,
    });
    for (const result of results) {
      console.log(`verified ${result.name} sha256=${result.sha256} bytes=${result.bytes}`);
    }
    console.log(`verified updater signatures and ${MANIFEST_FILE} for ${options.platforms.join(", ")}`);
    return;
  }
  throw new Error("usage: release-artifact-smoke.mjs resolve ... | verify ... | verify-updater ...");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((err) => {
    console.error(`::error::${escapeWorkflowCommand(err?.message ?? String(err))}`);
    process.exit(1);
  });
}
