#!/usr/bin/env node
/**
 * Release asset names and staging (PD-086, PD-103): the one place that says which Tauri bundle becomes which
 * release asset and which updater platform keys it serves. Asset names carry no version, so
 * `releases/latest/download/<name>` links stay valid from release to release (the README links use exactly
 * these names). A release built with signed updater artifacts also holds the `.sig` file of each updatable
 * package, the macOS updater archive of each architecture (PD-297) and `latest.json`, the manifest the app's updater reads.
 *
 * Usage:
 *   node scripts/release-assets.mjs bundles <platform>            bundle types to pass to `tauri build --bundles`
 *   node scripts/release-assets.mjs stage <platform> <out-dir>    copy the built bundles and their signatures to <out-dir> under their fixed names
 *   node scripts/release-assets.mjs verify-platform <platform> <dir> <version>  verify a staged platform directory
 *   node scripts/release-assets.mjs manifest <dir> <version> <tag>  verify every .sig, write <dir>/latest.json
 *   node scripts/release-assets.mjs verify <dir> <version> <tag>    verify latest.json against its staged artifacts
 *   node scripts/release-assets.mjs checksums <dir>               check <dir> holds exactly the release files, write SHA256SUMS.txt
 * `stage` reads the bundles from the current directory (the repository root, where Cargo's `target/` is).
 *
 * Reference implementation (MIT, Copyright (c) 2025-2026 Edward Kim) of the reference app's desktop
 * release workflow (.github/workflows, copy_release_asset and copy_updater_asset): one bundle per extension
 * is copied to a stable asset name, its `.sig` is copied next to it, an entry per updater platform key
 * (`url`, `signature`) goes into `latest.json` and one checksum file lists the files. Here it is a script
 * with a unit test instead of shell in the workflow; a missing or ambiguous bundle or signature fails the
 * build; every signature is verified with the shipped updater public key before the manifest is written;
 * the URLs name the release tag, each signature must have been made for the release version (the trusted
 * comment `version:`), and the Windows entry must name the NSIS installer.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  decodeUpdaterPublicKey,
  readUpdaterPublicKey,
  verifyMinisignSignature,
  versionOfTrustedComment,
} from "./updater-signatures.mjs";

export const SUMS_FILE = "SHA256SUMS.txt";
export const MANIFEST_FILE = "latest.json";
export const SIGNATURE_SUFFIX = ".sig";
export const DOWNLOAD_BASE_URL = "https://github.com/AquilaXk/ConsorsOffice/releases/latest/download";
/** `latest.json` points at the files of its own release, never at "latest". */
export const RELEASE_DOWNLOAD_BASE_URL = "https://github.com/AquilaXk/ConsorsOffice/releases/download";
const VERSION_PATTERN = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
const SIGNATURE_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

const HOST_BUNDLE_ROOT = "target/release/bundle";

/**
 * One macOS architecture (PD-297): the `.dmg` and the signed updater archive of a build for `triple`. The
 * updater plugin asks for `darwin-<updaterArch>-app` and then `darwin-<updaterArch>`, with the architecture
 * of the running slice, so an app installed from the earlier universal dmg finds the archive of its own
 * architecture under the same keys.
 */
function macosPlatform(name, triple, updaterArch) {
  return {
    tauriBundles: ["app", "dmg"],
    bundleRoot: `target/${triple}/release/bundle`,
    assets: [
      { dir: "dmg", extension: ".dmg", name: `ConsorsOffice-macos-${name}.dmg` },
      {
        dir: "macos",
        extension: ".app.tar.gz",
        name: `ConsorsOffice-macos-${name}.app.tar.gz`,
        signed: true,
        updaterOnly: true,
        updater: [`darwin-${updaterArch}`, `darwin-${updaterArch}-app`],
      },
    ],
  };
}

/**
 * Per platform: the Tauri bundle types to build, where the CLI leaves them, and for each release asset
 * the bundle sub-directory, the extension of the file in it and the fixed asset name. `signed` assets have
 * a `.sig` next to them in a release build and serve the updater platform keys in `updater` (the plugin
 * looks for `<os>-<arch>-<installer>`, then `<os>-<arch>`; the generic keys exist only where the platform
 * has a single installer). `updaterOnly` assets are not download links of the README.
 */
export const PLATFORMS = {
  "macos-arm64": macosPlatform("arm64", "aarch64-apple-darwin", "aarch64"),
  "macos-x64": macosPlatform("x64", "x86_64-apple-darwin", "x86_64"),
  "windows-x64": {
    tauriBundles: ["nsis"],
    bundleRoot: HOST_BUNDLE_ROOT,
    assets: [
      {
        dir: "nsis",
        extension: ".exe",
        name: "ConsorsOffice-windows-x64-setup.exe",
        signed: true,
        updater: ["windows-x86_64", "windows-x86_64-nsis"],
      },
    ],
  },
  "linux-x64": {
    tauriBundles: ["appimage", "deb", "rpm"],
    bundleRoot: HOST_BUNDLE_ROOT,
    assets: [
      { dir: "appimage", extension: ".AppImage", name: "ConsorsOffice-linux-x64.AppImage", signed: true, updater: ["linux-x86_64-appimage"] },
      { dir: "deb", extension: ".deb", name: "ConsorsOffice-linux-x64.deb", signed: true, updater: ["linux-x86_64-deb"] },
      { dir: "rpm", extension: ".rpm", name: "ConsorsOffice-linux-x64.rpm", signed: true, updater: ["linux-x86_64-rpm"] },
    ],
  },
  "linux-arm64": {
    tauriBundles: ["deb"],
    bundleRoot: HOST_BUNDLE_ROOT,
    assets: [{ dir: "deb", extension: ".deb", name: "ConsorsOffice-linux-arm64.deb", signed: true, updater: ["linux-aarch64-deb"] }],
  },
};

function compareNames(a, b) {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

function platformOf(id) {
  const platform = PLATFORMS[id];
  if (!platform) throw new Error(`unknown platform '${id}' (expected one of ${Object.keys(PLATFORMS).join(", ")})`);
  return platform;
}

/** Value for `tauri build --bundles`. */
export function bundleArguments(id) {
  return platformOf(id).tauriBundles.join(",");
}

const everyAsset = () => Object.values(PLATFORMS).flatMap((platform) => platform.assets);

/** The installers a user downloads (the README links), sorted. */
export function allAssetNames() {
  return everyAsset()
    .filter((asset) => !asset.updaterOnly)
    .map((asset) => asset.name)
    .sort(compareNames);
}

/** Every file of a signed release, sorted: the assets, the updater archive, a `.sig` per signed asset and `latest.json`. */
export function releaseFileNames() {
  const assets = everyAsset();
  return [
    ...assets.map((asset) => asset.name),
    ...assets.filter((asset) => asset.signed).map((asset) => asset.name + SIGNATURE_SUFFIX),
    MANIFEST_FILE,
  ].sort(compareNames);
}

function findBundle(root, platform, asset) {
  const dir = path.join(root, platform.bundleRoot, asset.dir);
  const found = fs.existsSync(dir)
    ? fs
        .readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.endsWith(asset.extension))
        .map((entry) => entry.name)
    : [];
  if (found.length !== 1) {
    throw new Error(`expected exactly one ${asset.extension} in ${dir}, found ${found.length}${found.length ? ` (${found.join(", ")})` : ""}`);
  }
  return path.join(dir, found[0]);
}

/** The built bundle file of each release asset of one platform, as `{ asset, file }`. */
export function locateBundles(id, root) {
  const platform = platformOf(id);
  return platform.assets.map((asset) => ({ asset, file: findBundle(root, platform, asset) }));
}

function signatureFile(file, label) {
  const signature = `${file}${SIGNATURE_SUFFIX}`;
  if (!fs.existsSync(signature) || fs.statSync(signature).size === 0) {
    throw new Error(`${label} has no signature (${path.basename(signature)}): build with the updater signing key (createUpdaterArtifacts)`);
  }
  return signature;
}

/**
 * Copies the built bundles of one platform to `outDir` under their fixed names, and the signature of each
 * signed one as `<name>.sig`; returns the names. A signed bundle without a signature fails the stage.
 */
export function stageAssets(id, root, outDir) {
  const bundles = locateBundles(id, root);
  const signatures = new Map(
    bundles.filter(({ asset }) => asset.signed).map(({ asset, file }) => [asset.name, signatureFile(file, asset.name)])
  );
  fs.mkdirSync(outDir, { recursive: true });
  const staged = [];
  for (const { asset, file } of bundles) {
    fs.copyFileSync(file, path.join(outDir, asset.name));
    staged.push(asset.name);
    if (signatures.has(asset.name)) {
      fs.copyFileSync(signatures.get(asset.name), path.join(outDir, asset.name + SIGNATURE_SUFFIX));
      staged.push(asset.name + SIGNATURE_SUFFIX);
    }
  }
  return staged;
}

/** The version a minisign signature (the base64 text of a `.sig` file) was made for: its trusted comment's `version:` field. */
export function signedVersion(signature) {
  const lines = Buffer.from(signature, "base64").toString("utf8").split(/\r?\n/);
  const trusted = lines.find((line) => line.startsWith("trusted comment: "));
  const field = trusted?.slice("trusted comment: ".length).split("\t").find((part) => part.startsWith("version:"));
  return field?.slice("version:".length) ?? null;
}

const WINDOWS_NSIS_ASSET = PLATFORMS["windows-x64"].assets.find((asset) => asset.dir === "nsis")?.name;
const WINDOWS_UPDATER_KEYS = ["windows-x86_64", "windows-x86_64-nsis"];

function manifestAssetUrl(version, assetName) {
  return `${RELEASE_DOWNLOAD_BASE_URL}/v${version}/${assetName}`;
}

function decodePublicKey(publicKey) {
  return typeof publicKey === "string" ? decodeUpdaterPublicKey(publicKey) : publicKey;
}

/** Verifies one staged signed asset and its trusted-comment version; returns the signature text. */
function verifySignedAsset(dir, asset, version, key) {
  const signaturePath = path.join(dir, asset.name + SIGNATURE_SUFFIX);
  if (!fs.existsSync(signaturePath)) {
    throw new Error(`the signature of ${asset.name} is missing in ${dir}`);
  }
  const signature = fs.readFileSync(signaturePath, "utf8").replace(/[\r\n]/g, "");
  if (!SIGNATURE_PATTERN.test(signature)) {
    throw new Error(`${path.basename(signaturePath)} is not a base64 signature`);
  }
  const packagePath = path.join(dir, asset.name);
  if (!fs.existsSync(packagePath)) throw new Error(`${asset.name} is missing in ${dir}`);
  const trustedComment = verifyMinisignSignature({
    message: fs.readFileSync(packagePath),
    signature,
    publicKey: key,
  });
  const signed = versionOfTrustedComment(trustedComment);
  if (signed !== version) {
    throw new Error(`${path.basename(signaturePath)} was made for version ${signed ?? "(none)"}, not ${version}`);
  }
  return signature;
}

/** The `[workspace.package]` version of `Cargo.toml`, the version the app is built with by default. */
export function workspaceVersion(cargoPath = "Cargo.toml") {
  const cargo = fs.readFileSync(cargoPath, "utf8");
  const section = cargo.match(/^\[workspace\.package\]\r?\n([\s\S]*?)(?=\r?\n\[|$)/m)?.[1];
  const version = section?.match(/^version\s*=\s*"([^"]+)"/m)?.[1];
  if (!version) throw new Error(`no [workspace.package] version in ${cargoPath}`);
  return version;
}

/**
 * The tag, the app version and the manifest version are one release version: the tag is `v<version>`, the
 * app was built with `<version>` (a manual run overrides the workspace version through `--config`), and
 * `latest.json` declares `<version>`.
 */
export function verifyReleaseVersions({ version, tag, appVersion, allowVersionOverride = false }) {
  if (!tag) throw new Error("the release tag is missing (expected v<version>)");
  if (tag !== `v${version}`) throw new Error(`release tag ${tag} does not match version ${version} (expected v${version})`);
  if (!allowVersionOverride && appVersion !== version) {
    throw new Error(`app version ${appVersion} does not match release version ${version}`);
  }
  return { version, tag, appVersion: allowVersionOverride ? version : appVersion };
}

/**
 * The `latest.json` content for the signatures staged in `dir`: every updater platform key with the URL of
 * its asset in the release `v<version>` and the signature text. Every signed asset must be present, each
 * signature is verified against the updater public key and must carry the release version (an older
 * package cannot be listed under a newer number). The Windows keys must point at the NSIS installer, not
 * an MSI.
 */
export function buildManifest(dir, version, pubDate = new Date(), { publicKey = readUpdaterPublicKey(), tag } = {}) {
  if (!VERSION_PATTERN.test(version)) throw new Error(`'${version}' is not a release version like 1.2.3`);
  if (tag !== undefined) verifyReleaseVersions({ version, tag, appVersion: version });
  const key = decodePublicKey(publicKey);
  const platforms = {};
  for (const asset of everyAsset().filter((candidate) => candidate.signed)) {
    const signature = verifySignedAsset(dir, asset, version, key);
    for (const keyName of asset.updater) {
      platforms[keyName] = { url: manifestAssetUrl(version, asset.name), signature };
    }
  }
  for (const keyName of WINDOWS_UPDATER_KEYS) {
    const entry = platforms[keyName];
    if (!entry) throw new Error(`latest.json has no ${keyName} updater entry`);
    const expected = manifestAssetUrl(version, WINDOWS_NSIS_ASSET);
    if (entry.url !== expected || !entry.url.endsWith(".exe")) {
      throw new Error(`${keyName} must point at the NSIS installer ${WINDOWS_NSIS_ASSET}, found ${entry.url}`);
    }
  }
  return {
    version,
    notes: `ConsorsOffice v${version}`,
    pub_date: pubDate.toISOString(),
    platforms: Object.fromEntries(Object.entries(platforms).sort(([a], [b]) => compareNames(a, b))),
  };
}

/**
 * Verifies a staged platform's files (including the signed updater archive and its `.sig`) against the
 * shipped updater public key, the release version and the manifest URL the release will publish.
 * Returns the verified updater entries in the shape `latest.json` will carry.
 */
export function verifyStagedPlatform(id, dir, version, { publicKey = readUpdaterPublicKey() } = {}) {
  if (!VERSION_PATTERN.test(version)) throw new Error(`'${version}' is not a release version like 1.2.3`);
  const key = decodePublicKey(publicKey);
  const platform = platformOf(id);
  const verified = [];
  for (const asset of platform.assets) {
    const packagePath = path.join(dir, asset.name);
    if (!fs.existsSync(packagePath) || !fs.statSync(packagePath).isFile()) {
      throw new Error(`${asset.name} is missing in ${dir}`);
    }
    if (!asset.signed) continue;
    const signature = verifySignedAsset(dir, asset, version, key);
    verified.push({
      asset: asset.name,
      url: manifestAssetUrl(version, asset.name),
      keys: [...asset.updater],
      signature,
    });
  }
  return verified;
}

/**
 * Verifies an already written `latest.json` and the downloaded packages/signatures of `platformIds`
 * (all platforms by default): version, exact platform key set, every URL, every signature field and its
 * signed version, and each local `.sig` against its package bytes with the shipped updater public key.
 */
export function verifyManifest(
  dir,
  version,
  tag,
  { publicKey = readUpdaterPublicKey(), platformIds = Object.keys(PLATFORMS) } = {},
) {
  if (!VERSION_PATTERN.test(version)) throw new Error(`'${version}' is not a release version like 1.2.3`);
  if (tag !== undefined) verifyReleaseVersions({ version, tag, appVersion: version });
  const key = decodePublicKey(publicKey);
  const manifestPath = path.join(dir, MANIFEST_FILE);
  if (!fs.existsSync(manifestPath)) throw new Error(`${MANIFEST_FILE} is missing in ${dir}`);
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  } catch (err) {
    throw new Error(`${MANIFEST_FILE} is invalid JSON: ${err.message}`);
  }
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    throw new Error(`${MANIFEST_FILE} must be a JSON object`);
  }
  if (manifest.version !== version) {
    throw new Error(`${MANIFEST_FILE} version is '${manifest.version}', expected '${version}'`);
  }
  if (typeof manifest.pub_date !== "string" || Number.isNaN(Date.parse(manifest.pub_date))) {
    throw new Error(`${MANIFEST_FILE} has invalid pub_date '${manifest.pub_date}'`);
  }
  if (!manifest.platforms || typeof manifest.platforms !== "object" || Array.isArray(manifest.platforms)) {
    throw new Error(`${MANIFEST_FILE} is missing platforms map`);
  }

  const signedAssets = everyAsset().filter((asset) => asset.signed);
  const expectedKeys = signedAssets.flatMap((asset) => asset.updater).sort(compareNames);
  const actualKeys = Object.keys(manifest.platforms).sort(compareNames);
  const missingKeys = expectedKeys.filter((keyName) => !actualKeys.includes(keyName));
  const extraKeys = actualKeys.filter((keyName) => !expectedKeys.includes(keyName));
  if (missingKeys.length || extraKeys.length) {
    const details = [];
    if (missingKeys.length) details.push(`missing keys: ${missingKeys.join(", ")}`);
    if (extraKeys.length) details.push(`unexpected keys: ${extraKeys.join(", ")}`);
    throw new Error(`${MANIFEST_FILE} platform keys mismatch (${details.join("; ")})`);
  }

  for (const asset of signedAssets) {
    const expectedUrl = manifestAssetUrl(version, asset.name);
    for (const keyName of asset.updater) {
      const entry = manifest.platforms[keyName];
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        throw new Error(`${MANIFEST_FILE} platform '${keyName}' entry is invalid`);
      }
      if (entry.url !== expectedUrl) {
        throw new Error(`${MANIFEST_FILE} platform '${keyName}' url is '${entry.url}', expected '${expectedUrl}'`);
      }
      if (typeof entry.signature !== "string" || entry.signature.length === 0 || !SIGNATURE_PATTERN.test(entry.signature)) {
        throw new Error(`${MANIFEST_FILE} platform '${keyName}' has malformed base64 signature`);
      }
      const sigVersion = signedVersion(entry.signature);
      if (sigVersion !== version) {
        throw new Error(`${MANIFEST_FILE} platform '${keyName}' signature targets '${sigVersion ?? "(none)"}', expected '${version}'`);
      }
    }
  }

  if (!Array.isArray(platformIds)) throw new Error("platformIds must be an array of platform names");
  for (const id of platformIds) {
    const platform = platformOf(id);
    for (const asset of platform.assets.filter((candidate) => candidate.signed)) {
      const signature = verifySignedAsset(dir, asset, version, key);
      for (const keyName of asset.updater) {
        if (manifest.platforms[keyName].signature !== signature) {
          throw new Error(
            `${MANIFEST_FILE} platform '${keyName}' signature does not match ${asset.name}${SIGNATURE_SUFFIX}`,
          );
        }
      }
    }
  }
  return manifest;
}

/** Writes `latest.json` into `dir`; returns its content. */
export function writeManifest(dir, version, pubDate, options = {}) {
  const manifest = buildManifest(dir, version, pubDate, options);
  fs.writeFileSync(path.join(dir, MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

/** Writes SHA256SUMS.txt for exactly the release files in `dir` (`latest.json` included); returns its lines. */
export function writeChecksums(dir) {
  const expected = releaseFileNames();
  const present = fs.readdirSync(dir).filter((name) => name !== SUMS_FILE).sort(compareNames);
  const missing = expected.filter((name) => !present.includes(name));
  const unexpected = present.filter((name) => !expected.includes(name));
  if (missing.length || unexpected.length) {
    const parts = [];
    if (missing.length) parts.push(`missing: ${missing.join(", ")}`);
    if (unexpected.length) parts.push(`unexpected: ${unexpected.join(", ")}`);
    throw new Error(`release assets in ${dir} are not the expected set (${parts.join("; ")})`);
  }
  const lines = expected.map((name) => {
    const digest = crypto.createHash("sha256").update(fs.readFileSync(path.join(dir, name))).digest("hex");
    return `${digest}  ${name}`;
  });
  fs.writeFileSync(path.join(dir, SUMS_FILE), `${lines.join("\n")}\n`);
  return lines;
}

function main(argv) {
  const [command, first, second, third] = argv;
  if (command === "bundles" && first) {
    console.log(bundleArguments(first));
  } else if (command === "stage" && first && second) {
    for (const name of stageAssets(first, process.cwd(), second)) console.log(`staged ${name}`);
  } else if (command === "verify-platform" && first && second && third) {
    for (const entry of verifyStagedPlatform(first, second, third)) {
      console.log(`verified ${entry.asset} for ${entry.keys.join(", ")}`);
    }
  } else if (command === "manifest" && first && second && third) {
    const version = second;
    const tag = third;
    const appVersion = workspaceVersion("Cargo.toml");
    verifyReleaseVersions({
      version,
      tag,
      appVersion,
      allowVersionOverride: process.env.GITHUB_EVENT_NAME === "workflow_dispatch",
    });
    const manifest = writeManifest(first, version, undefined, { tag });
    console.log(`wrote ${MANIFEST_FILE} for ${manifest.version} (${tag}): ${Object.keys(manifest.platforms).join(", ")}`);
  } else if (command === "verify" && first && second && third) {
    const manifest = verifyManifest(first, second, third);
    console.log(
      `verified ${MANIFEST_FILE} for ${manifest.version}: ${Object.keys(manifest.platforms).length} updater keys`,
    );
  } else if (command === "checksums" && first) {
    for (const line of writeChecksums(first)) console.log(line);
  } else {
    console.error(
      "usage: release-assets.mjs bundles <platform> | stage <platform> <out-dir> | verify-platform <platform> <dir> <version> | manifest <dir> <version> <tag> | verify <dir> <version> <tag> | checksums <dir>",
    );
    process.exit(2);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main(process.argv.slice(2));
  } catch (err) {
    console.error(`::error::${err.message}`);
    process.exit(1);
  }
}
