import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  allAssetNames,
  buildManifest,
  bundleArguments,
  DOWNLOAD_BASE_URL,
  MANIFEST_FILE,
  PLATFORMS,
  RELEASE_DOWNLOAD_BASE_URL,
  releaseFileNames,
  signedVersion,
  stageAssets,
  SUMS_FILE,
  verifyManifest,
  verifyReleaseVersions,
  verifyStagedPlatform,
  workspaceVersion,
  writeChecksums,
  writeManifest,
} from "./release-assets.mjs";
import { readText } from "./test-support/read-text.mjs";

const read = (rel) => readText(new URL(`../${rel}`, import.meta.url));
const SCRIPT_PATH = fileURLToPath(new URL("./release-assets.mjs", import.meta.url));
const runCli = (args, { cwd, env } = {}) =>
  spawnSync(process.execPath, [SCRIPT_PATH, ...args], { encoding: "utf8", cwd, env: { ...process.env, ...env } });

const TEST_KEYS = crypto.generateKeyPairSync("ed25519");
const TEST_KEY_ID = Buffer.from("0102030405060708", "hex");
const TEST_PUBLIC_KEY = (() => {
  const raw = TEST_KEYS.publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  const packet = Buffer.concat([Buffer.from("Ed"), TEST_KEY_ID, raw]);
  const text = [
    "untrusted comment: minisign public key: 0102030405060708",
    packet.toString("base64"),
    "",
  ].join("\n");
  return Buffer.from(text).toString("base64");
})();

/** A target directory laid out the way the Tauri CLI leaves it, with one file per asset. */
function fakeBundles(root, platformId, overrides = {}, { signedFor } = {}) {
  const platform = PLATFORMS[platformId];
  for (const asset of platform.assets) {
    const dir = path.join(root, platform.bundleRoot, asset.dir);
    fs.mkdirSync(dir, { recursive: true });
    for (const file of overrides[asset.dir] ?? [`ConsorsOffice_0.1.0_x${asset.extension}`]) {
      const content = Buffer.from(`${platformId}:${asset.dir}:${file}`);
      fs.writeFileSync(path.join(dir, file), content);
      if (signedFor !== undefined && asset.signed) {
        fs.writeFileSync(path.join(dir, `${file}.sig`), fakeSignature(signedFor, file, content));
      }
    }
  }
}

/** A real prehashed minisign `.sig` (base64 text) over `message`, with the trusted comment version. */
function fakeSignature(version, file = "x", message = Buffer.from("x"), { privateKey = TEST_KEYS.privateKey, keyId = TEST_KEY_ID } = {}) {
  const digest = crypto.createHash("blake2b512").update(message).digest();
  const signature = crypto.sign(null, digest, privateKey);
  const packet = Buffer.concat([Buffer.from("ED"), keyId, signature]);
  const trustedComment = `timestamp:1700000000\tfile:${file}${version === null ? "" : `\tversion:${version}`}`;
  const globalSignature = crypto.sign(null, Buffer.concat([signature, Buffer.from(trustedComment, "utf8")]), privateKey);
  const text = [
    "untrusted comment: signature from tauri secret key",
    packet.toString("base64"),
    `trusted comment: ${trustedComment}`,
    globalSignature.toString("base64"),
    "",
  ].join("\n");
  return Buffer.from(text).toString("base64");
}

const manifestOptions = { publicKey: TEST_PUBLIC_KEY };

/** A directory holding every platform's staged, signed files, like the publish job's download. */
function stagedRelease(version = "1.2.3") {
  const dir = tempDir();
  for (const id of Object.keys(PLATFORMS)) {
    const root = tempDir();
    fakeBundles(root, id, {}, { signedFor: version });
    stageAssets(id, root, dir);
  }
  return dir;
}

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "release-assets-"));

test("the seven installers have fixed names with no version in them", () => {
  assert.deepEqual(allAssetNames(), [
    "ConsorsOffice-linux-arm64.deb",
    "ConsorsOffice-linux-x64.AppImage",
    "ConsorsOffice-linux-x64.deb",
    "ConsorsOffice-linux-x64.rpm",
    "ConsorsOffice-macos-arm64.dmg",
    "ConsorsOffice-macos-x64.dmg",
    "ConsorsOffice-windows-x64-setup.exe",
  ]);
  for (const name of allAssetNames()) assert.doesNotMatch(name, /\d+\.\d+/, name);
});

test("a signed release is the installers, the macOS updater archives, a signature per package and latest.json", () => {
  assert.deepEqual(releaseFileNames(), [
    "ConsorsOffice-linux-arm64.deb",
    "ConsorsOffice-linux-arm64.deb.sig",
    "ConsorsOffice-linux-x64.AppImage",
    "ConsorsOffice-linux-x64.AppImage.sig",
    "ConsorsOffice-linux-x64.deb",
    "ConsorsOffice-linux-x64.deb.sig",
    "ConsorsOffice-linux-x64.rpm",
    "ConsorsOffice-linux-x64.rpm.sig",
    "ConsorsOffice-macos-arm64.app.tar.gz",
    "ConsorsOffice-macos-arm64.app.tar.gz.sig",
    "ConsorsOffice-macos-arm64.dmg",
    "ConsorsOffice-macos-x64.app.tar.gz",
    "ConsorsOffice-macos-x64.app.tar.gz.sig",
    "ConsorsOffice-macos-x64.dmg",
    "ConsorsOffice-windows-x64-setup.exe",
    "ConsorsOffice-windows-x64-setup.exe.sig",
    "latest.json",
  ]);
});

test("each platform builds the bundle types its assets come from", () => {
  assert.equal(bundleArguments("macos-arm64"), "app,dmg", "the app bundle is what the updater archive is made from");
  assert.equal(bundleArguments("macos-x64"), "app,dmg");
  assert.throws(() => bundleArguments("macos-universal"), /unknown platform/, "PD-297: no universal build any more");
  assert.equal(bundleArguments("windows-x64"), "nsis");
  assert.equal(bundleArguments("linux-x64"), "appimage,deb,rpm");
  assert.equal(bundleArguments("linux-arm64"), "deb");
  assert.throws(() => bundleArguments("linux-riscv"), /unknown platform/);
});

test("staging copies each bundle and its signature under the fixed names", () => {
  const root = tempDir();
  const out = path.join(root, "dist");
  fakeBundles(root, "linux-x64", { deb: ["ConsorsOffice_0.1.0_amd64.deb"], rpm: ["ConsorsOffice-0.1.0-1.x86_64.rpm"] }, { signedFor: "0.1.0" });
  assert.deepEqual(stageAssets("linux-x64", root, out), [
    "ConsorsOffice-linux-x64.AppImage",
    "ConsorsOffice-linux-x64.AppImage.sig",
    "ConsorsOffice-linux-x64.deb",
    "ConsorsOffice-linux-x64.deb.sig",
    "ConsorsOffice-linux-x64.rpm",
    "ConsorsOffice-linux-x64.rpm.sig",
  ]);
  assert.equal(fs.readFileSync(path.join(out, "ConsorsOffice-linux-x64.deb"), "utf8"), "linux-x64:deb:ConsorsOffice_0.1.0_amd64.deb");
  assert.equal(signedVersion(fs.readFileSync(path.join(out, "ConsorsOffice-linux-x64.deb.sig"), "utf8")), "0.1.0");
});

test("each macOS architecture stages its own dmg and signed updater archive; the dmg itself is not signed", () => {
  for (const arch of ["arm64", "x64"]) {
    const root = tempDir();
    const out = path.join(root, "dist");
    fakeBundles(root, `macos-${arch}`, { macos: ["ConsorsOffice.app.tar.gz"] }, { signedFor: "0.1.0" });
    assert.deepEqual(stageAssets(`macos-${arch}`, root, out), [
      `ConsorsOffice-macos-${arch}.dmg`,
      `ConsorsOffice-macos-${arch}.app.tar.gz`,
      `ConsorsOffice-macos-${arch}.app.tar.gz.sig`,
    ]);
  }
});

test("a macOS bundle is read from the directory of its own Rust target", () => {
  assert.equal(PLATFORMS["macos-arm64"].bundleRoot, "target/aarch64-apple-darwin/release/bundle");
  assert.equal(PLATFORMS["macos-x64"].bundleRoot, "target/x86_64-apple-darwin/release/bundle");
  const root = tempDir();
  fakeBundles(root, "macos-x64", { macos: ["ConsorsOffice.app.tar.gz"] }, { signedFor: "0.1.0" });
  assert.throws(() => stageAssets("macos-arm64", root, path.join(root, "dist")), /expected exactly one \.dmg in .*aarch64-apple-darwin/, "an x64 build is never staged as arm64");
});

test("staging fails when a signed bundle has no signature or an empty one", () => {
  const unsigned = tempDir();
  fakeBundles(unsigned, "windows-x64");
  assert.throws(() => stageAssets("windows-x64", unsigned, path.join(unsigned, "dist")), /ConsorsOffice-windows-x64-setup\.exe has no signature .*createUpdaterArtifacts/);
  const empty = tempDir();
  fakeBundles(empty, "windows-x64", {}, { signedFor: "0.1.0" });
  const dir = path.join(empty, PLATFORMS["windows-x64"].bundleRoot, "nsis");
  fs.writeFileSync(path.join(dir, "ConsorsOffice_0.1.0_x.exe.sig"), "");
  assert.throws(() => stageAssets("windows-x64", empty, path.join(empty, "dist")), /has no signature/);
  assert.equal(fs.existsSync(path.join(empty, "dist")), false, "nothing is staged from a release that is not fully signed");
  const partial = tempDir();
  fakeBundles(partial, "linux-x64", {}, { signedFor: "0.1.0" });
  fs.rmSync(path.join(partial, PLATFORMS["linux-x64"].bundleRoot, "rpm", "ConsorsOffice_0.1.0_x.rpm.sig"));
  assert.throws(
    () => stageAssets("linux-x64", partial, path.join(partial, "dist")),
    /ConsorsOffice-linux-x64\.rpm has no signature/,
  );
  assert.equal(fs.existsSync(path.join(partial, "dist")), false, "one missing signature stages none of the platform's files");
});

test("staging fails when a bundle is missing or ambiguous", () => {
  const missing = tempDir();
  fakeBundles(missing, "linux-x64", { rpm: [] });
  assert.throws(() => stageAssets("linux-x64", missing, path.join(missing, "dist")), /expected exactly one \.rpm .* found 0/);

  const twice = tempDir();
  fakeBundles(twice, "macos-arm64", { dmg: ["ConsorsOffice_0.1.0_aarch64.dmg", "other.dmg"] });
  assert.throws(() => stageAssets("macos-arm64", twice, path.join(twice, "dist")), /found 2/);
});

test("checksums cover every release file, latest.json included, in one sorted file that sha256sum -c accepts", () => {
  const dir = tempDir();
  for (const name of releaseFileNames()) fs.writeFileSync(path.join(dir, name), `bytes of ${name}`);
  const lines = writeChecksums(dir);
  assert.equal(lines.length, 17);
  const written = fs.readFileSync(path.join(dir, SUMS_FILE), "utf8").trimEnd().split("\n");
  assert.deepEqual(written, lines);
  assert.deepEqual(written.map((l) => l.split("  ")[1]), releaseFileNames());
  assert.ok(written.some((l) => l.endsWith(`  ${MANIFEST_FILE}`)));
  const first = written[0].split("  ");
  assert.equal(first[0], crypto.createHash("sha256").update(`bytes of ${first[1]}`).digest("hex"));
});

test("checksums refuse a release with a missing or unexpected file", () => {
  const dir = tempDir();
  for (const name of releaseFileNames().slice(1)) fs.writeFileSync(path.join(dir, name), "x");
  fs.writeFileSync(path.join(dir, "ConsorsOffice-macos-universal.dmg"), "x");
  assert.throws(
    () => writeChecksums(dir),
    (err) => /missing: ConsorsOffice-linux-arm64\.deb/.test(err.message) && /unexpected: ConsorsOffice-macos-universal\.dmg/.test(err.message)
  );
  const noSignature = tempDir();
  for (const name of releaseFileNames()) {
    if (name !== "ConsorsOffice-linux-x64.rpm.sig") fs.writeFileSync(path.join(noSignature, name), "x");
  }
  assert.throws(() => writeChecksums(noSignature), /missing: ConsorsOffice-linux-x64\.rpm\.sig/);
});

test("the README links every asset through releases/latest/download", () => {
  const text = read("README.md");
  for (const name of allAssetNames()) {
    assert.ok(text.includes(`${DOWNLOAD_BASE_URL}/${name}`), `README.md must link ${name}`);
  }
});

test("latest.json lists every updater platform key with the release's own URL and the signature text", () => {
  const dir = stagedRelease("1.2.3");
  const date = new Date("2026-11-08T01:02:03.456Z");
  const manifest = writeManifest(dir, "1.2.3", date, manifestOptions);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, MANIFEST_FILE), "utf8")), manifest);
  assert.deepEqual(Object.keys(manifest), ["version", "notes", "pub_date", "platforms"]);
  assert.equal(manifest.version, "1.2.3");
  assert.equal(manifest.pub_date, "2026-11-08T01:02:03.456Z");
  assert.deepEqual(Object.keys(manifest.platforms), [
    "darwin-aarch64",
    "darwin-aarch64-app",
    "darwin-x86_64",
    "darwin-x86_64-app",
    "linux-aarch64-deb",
    "linux-x86_64-appimage",
    "linux-x86_64-deb",
    "linux-x86_64-rpm",
    "windows-x86_64",
    "windows-x86_64-nsis",
  ]);
  const files = {
    "darwin-aarch64": "ConsorsOffice-macos-arm64.app.tar.gz",
    "darwin-aarch64-app": "ConsorsOffice-macos-arm64.app.tar.gz",
    "darwin-x86_64": "ConsorsOffice-macos-x64.app.tar.gz",
    "darwin-x86_64-app": "ConsorsOffice-macos-x64.app.tar.gz",
    "windows-x86_64": "ConsorsOffice-windows-x64-setup.exe",
    "windows-x86_64-nsis": "ConsorsOffice-windows-x64-setup.exe",
    "linux-x86_64-appimage": "ConsorsOffice-linux-x64.AppImage",
    "linux-x86_64-deb": "ConsorsOffice-linux-x64.deb",
    "linux-x86_64-rpm": "ConsorsOffice-linux-x64.rpm",
    "linux-aarch64-deb": "ConsorsOffice-linux-arm64.deb",
  };
  for (const [key, file] of Object.entries(files)) {
    const entry = manifest.platforms[key];
    assert.deepEqual(Object.keys(entry), ["url", "signature"], key);
    assert.equal(entry.url, `${RELEASE_DOWNLOAD_BASE_URL}/v1.2.3/${file}`, key);
    assert.equal(entry.signature, fs.readFileSync(path.join(dir, `${file}.sig`), "utf8"), key);
    assert.equal(signedVersion(entry.signature), "1.2.3");
  }
  for (const key of ["windows-x86_64", "windows-x86_64-nsis"]) {
    assert.match(manifest.platforms[key].url, /\/ConsorsOffice-windows-x64-setup\.exe$/, `${key} points at the NSIS installer`);
    assert.doesNotMatch(manifest.platforms[key].url, /\.msi$/, `${key} never points at an MSI`);
  }
  assert.ok(RELEASE_DOWNLOAD_BASE_URL.startsWith("https://github.com/AquilaXk/ConsorsOffice/releases/download"));
  assert.doesNotThrow(() => Date.parse(manifest.pub_date), "an RFC 3339 time the updater parses");
});

test("no updater key is claimed by two assets", () => {
  const keys = Object.values(PLATFORMS).flatMap((platform) => platform.assets.flatMap((asset) => asset.updater ?? []));
  assert.equal(new Set(keys).size, keys.length, "a duplicate key would let the last asset silently replace the first in latest.json");
});

// An app installed from the old universal dmg updates through the same two keys as before (PD-297): the
// updater plugin names the key from the architecture of the running slice (`updater_arch`, a compile-time
// cfg), looks for `darwin-<arch>-app` first (the `.app` bundle type) and then `darwin-<arch>`
// (tauri-plugin-updater 2.14 `get_urls`). The minisign key is the one of the universal release, so the
// signature check passes for either archive.
test("an installed universal app finds the archive of its own architecture, with that archive's signature", () => {
  const dist = stagedRelease("1.2.3");
  for (const arch of ["arm64", "x64"]) {
    const bundles = tempDir();
    fakeBundles(bundles, `macos-${arch}`, { macos: [`built-for-${arch}.app.tar.gz`] }, { signedFor: "1.2.3" });
    stageAssets(`macos-${arch}`, bundles, dist);
  }
  const { platforms } = buildManifest(dist, "1.2.3", undefined, manifestOptions);
  for (const [updaterArch, assetArch] of [["aarch64", "arm64"], ["x86_64", "x64"]]) {
    const archive = `ConsorsOffice-macos-${assetArch}.app.tar.gz`;
    const signature = fs.readFileSync(path.join(dist, `${archive}.sig`), "utf8");
    assert.match(Buffer.from(signature, "base64").toString("utf8"), new RegExp(`file:built-for-${assetArch}\\.app\\.tar\\.gz`), "the signature was made for this architecture's archive");
    for (const key of [`darwin-${updaterArch}-app`, `darwin-${updaterArch}`]) {
      const entry = platforms[key];
      assert.ok(entry, `${key} stays in latest.json for the installed universal app`);
      assert.equal(entry.url, `${RELEASE_DOWNLOAD_BASE_URL}/v1.2.3/${archive}`, `${key} points at its own architecture's archive`);
      assert.equal(entry.signature, signature, `${key} carries that archive's signature`);
    }
  }
  assert.notEqual(platforms["darwin-aarch64"].url, platforms["darwin-x86_64"].url, "the two architectures no longer share one archive");
  assert.notEqual(platforms["darwin-aarch64"].signature, platforms["darwin-x86_64"].signature);
  assert.doesNotMatch(JSON.stringify(platforms), /universal/, "no universal archive is offered any more (PD-297)");
});

// PD-297: the installed app trusts only packages under its download prefix (update_install.rs) and
// reads the manifest and checks signatures through the endpoint and key in tauri.conf.json. The release
// generator must keep producing exactly that URL and verify with that same shipped key.
test("the desktop updater settings, accepted package prefix and manifest generator share one release URL", () => {
  const config = JSON.parse(read("crates/consorsoffice-desktop/tauri.conf.json"));
  const updater = config.plugins.updater;
  assert.deepEqual(updater.endpoints, [`${DOWNLOAD_BASE_URL}/${MANIFEST_FILE}`], "the app reads the manifest the release generator names");
  assert.equal(updater.requireSignedVersion, true);
  const rust = read("crates/consorsoffice-desktop/src/update_install.rs");
  const prefix = rust.match(/pub const DOWNLOAD_URL_PREFIX: &str =\s*"([^"]+)";/)?.[1];
  assert.equal(prefix, `${RELEASE_DOWNLOAD_BASE_URL}/`, "the app accepts every package URL latest.json emits");
  const dir = stagedRelease("1.2.3");
  assert.throws(
    () => buildManifest(dir, "1.2.3", undefined, { tag: "v1.2.3" }),
    /does not match updater public key/,
    "the generator verifies signatures with the public key from the desktop configuration",
  );
});

test("the manifest and the checksums complete the release the publish job uploads", () => {
  const dir = stagedRelease("1.2.3");
  writeManifest(dir, "1.2.3", undefined, manifestOptions);
  assert.equal(writeChecksums(dir).length, 17);
  const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  assert.deepEqual(fs.readdirSync(dir).sort(byName), [...releaseFileNames(), SUMS_FILE].sort(byName));
});

test("latest.json is refused for a version the signatures were not made for (no update loop, no old package under a new number or new package under an old number)", () => {
  const dir = stagedRelease("1.2.3");
  assert.throws(() => buildManifest(dir, "1.2.4", undefined, manifestOptions), /was made for version 1\.2\.3, not 1\.2\.4/);
  assert.throws(() => buildManifest(dir, "1.2.2", undefined, manifestOptions), /was made for version 1\.2\.3, not 1\.2\.2/);
  assert.throws(() => buildManifest(dir, "v1.2.3", undefined, manifestOptions), /not a release version/);
  assert.throws(() => buildManifest(dir, "1.2", undefined, manifestOptions), /not a release version/);
  const unversioned = stagedRelease(null);
  assert.throws(() => buildManifest(unversioned, "1.2.3", undefined, manifestOptions), /\(none\)/);
});

test("latest.json is refused when a signature is missing or not a base64 signature", () => {
  const missing = stagedRelease("1.2.3");
  fs.rmSync(path.join(missing, "ConsorsOffice-linux-x64.rpm.sig"));
  assert.throws(() => buildManifest(missing, "1.2.3", undefined, manifestOptions), /signature of ConsorsOffice-linux-x64\.rpm is missing/);
  const broken = stagedRelease("1.2.3");
  fs.writeFileSync(path.join(broken, "ConsorsOffice-linux-x64.deb.sig"), "not base64!\n");
  assert.throws(() => buildManifest(broken, "1.2.3", undefined, manifestOptions), /not a base64 signature/);
});

test("latest.json is refused when a package changes, the key differs, or the trusted comment is edited", () => {
  const changed = stagedRelease("1.2.3");
  fs.appendFileSync(path.join(changed, "ConsorsOffice-linux-x64.rpm"), "tampered");
  assert.throws(
    () => buildManifest(changed, "1.2.3", undefined, manifestOptions),
    /signature verification failed/,
    "a package that no longer matches its signature is rejected",
  );

  const otherKeys = crypto.generateKeyPairSync("ed25519");
  const wrongKey = stagedRelease("1.2.3");
  const rpm = "ConsorsOffice-linux-x64.rpm";
  fs.writeFileSync(
    path.join(wrongKey, `${rpm}.sig`),
    fakeSignature("1.2.3", "x", fs.readFileSync(path.join(wrongKey, rpm)), {
      privateKey: otherKeys.privateKey,
      keyId: TEST_KEY_ID,
    }),
  );
  assert.throws(
    () => buildManifest(wrongKey, "1.2.3", undefined, manifestOptions),
    /signature verification failed/,
    "a signature from another key with the same key id is rejected",
  );

  const wrongKeyId = stagedRelease("1.2.3");
  fs.writeFileSync(
    path.join(wrongKeyId, `${rpm}.sig`),
    fakeSignature("1.2.3", "x", fs.readFileSync(path.join(wrongKeyId, rpm)), {
      privateKey: otherKeys.privateKey,
      keyId: Buffer.from("1112131415161718", "hex"),
    }),
  );
  assert.throws(
    () => buildManifest(wrongKeyId, "1.2.3", undefined, manifestOptions),
    /does not match updater public key/,
  );

  const editedComment = stagedRelease("1.2.3");
  const sigPath = path.join(editedComment, `${rpm}.sig`);
  const text = Buffer.from(fs.readFileSync(sigPath, "utf8"), "base64").toString("utf8");
  const tamperedText = text.replace("version:1.2.3", "version:1.2.4");
  fs.writeFileSync(sigPath, Buffer.from(tamperedText).toString("base64"));
  assert.throws(
    () => buildManifest(editedComment, "1.2.3", undefined, manifestOptions),
    /trusted comment signature verification failed/,
    "editing the trusted comment breaks the global signature",
  );
});

test("the tag, the workspace app version and the manifest version agree", () => {
  const dir = stagedRelease("1.2.3");
  assert.doesNotThrow(() => buildManifest(dir, "1.2.3", undefined, { ...manifestOptions, tag: "v1.2.3" }));
  assert.throws(
    () => buildManifest(dir, "1.2.3", undefined, { ...manifestOptions, tag: "v1.2.4" }),
    /release tag v1\.2\.4 does not match version 1\.2\.3/,
  );
  assert.deepEqual(verifyReleaseVersions({ version: "1.2.3", tag: "v1.2.3", appVersion: "1.2.3" }), {
    version: "1.2.3",
    tag: "v1.2.3",
    appVersion: "1.2.3",
  });
  assert.throws(
    () => verifyReleaseVersions({ version: "1.2.3", tag: "v1.2.3", appVersion: "1.2.2" }),
    /app version 1\.2\.2 does not match release version 1\.2\.3/,
  );
  assert.throws(() => verifyReleaseVersions({ version: "1.2.3", tag: "v1.2.3", appVersion: "" }), /the release tag is missing|app version/);
  assert.deepEqual(
    verifyReleaseVersions({ version: "0.1.0", tag: "v0.1.0", appVersion: "0.3.0", allowVersionOverride: true }),
    { version: "0.1.0", tag: "v0.1.0", appVersion: "0.1.0" },
    "a manual build overrides the workspace version through the build config",
  );
  assert.match(workspaceVersion(), /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);
});

test("the staged platform gate verifies each updater signature and the manifest entries it will publish", () => {
  const root = tempDir();
  const out = path.join(root, "dist");
  fakeBundles(root, "macos-arm64", { macos: ["ConsorsOffice.app.tar.gz"] }, { signedFor: "1.2.3" });
  stageAssets("macos-arm64", root, out);
  const entries = verifyStagedPlatform("macos-arm64", out, "1.2.3", { publicKey: TEST_PUBLIC_KEY });
  assert.deepEqual(entries, [
    {
      asset: "ConsorsOffice-macos-arm64.app.tar.gz",
      url: `${RELEASE_DOWNLOAD_BASE_URL}/v1.2.3/ConsorsOffice-macos-arm64.app.tar.gz`,
      keys: ["darwin-aarch64", "darwin-aarch64-app"],
      signature: fs.readFileSync(path.join(out, "ConsorsOffice-macos-arm64.app.tar.gz.sig"), "utf8"),
    },
  ]);
});

test("the staged platform gate rejects a tampered, unsigned, wrong-version or missing package", () => {
  const tampered = tempDir();
  fakeBundles(tampered, "macos-x64", { macos: ["ConsorsOffice.app.tar.gz"] }, { signedFor: "1.2.3" });
  stageAssets("macos-x64", tampered, path.join(tampered, "dist"));
  fs.appendFileSync(path.join(tampered, "dist", "ConsorsOffice-macos-x64.app.tar.gz"), "tampered");
  assert.throws(
    () => verifyStagedPlatform("macos-x64", path.join(tampered, "dist"), "1.2.3", { publicKey: TEST_PUBLIC_KEY }),
    /signature verification failed/,
  );

  const unsigned = tempDir();
  fakeBundles(unsigned, "macos-arm64", { macos: ["ConsorsOffice.app.tar.gz"] }, { signedFor: "1.2.3" });
  stageAssets("macos-arm64", unsigned, path.join(unsigned, "dist"));
  fs.rmSync(path.join(unsigned, "dist", "ConsorsOffice-macos-arm64.app.tar.gz.sig"));
  assert.throws(
    () => verifyStagedPlatform("macos-arm64", path.join(unsigned, "dist"), "1.2.3", { publicKey: TEST_PUBLIC_KEY }),
    /the signature of ConsorsOffice-macos-arm64\.app\.tar\.gz is missing/,
  );

  const wrongVersion = tempDir();
  fakeBundles(wrongVersion, "macos-arm64", { macos: ["ConsorsOffice.app.tar.gz"] }, { signedFor: "1.2.2" });
  stageAssets("macos-arm64", wrongVersion, path.join(wrongVersion, "dist"));
  assert.throws(
    () => verifyStagedPlatform("macos-arm64", path.join(wrongVersion, "dist"), "1.2.3", { publicKey: TEST_PUBLIC_KEY }),
    /was made for version 1\.2\.2, not 1\.2\.3/,
  );

  const missing = tempDir();
  fakeBundles(missing, "macos-arm64", { macos: ["ConsorsOffice.app.tar.gz"] }, { signedFor: "1.2.3" });
  stageAssets("macos-arm64", missing, path.join(missing, "dist"));
  fs.rmSync(path.join(missing, "dist", "ConsorsOffice-macos-arm64.dmg"));
  assert.throws(
    () => verifyStagedPlatform("macos-arm64", path.join(missing, "dist"), "1.2.3", { publicKey: TEST_PUBLIC_KEY }),
    /ConsorsOffice-macos-arm64\.dmg is missing/,
  );
});

test("the staged Windows gate verifies the NSIS installer signature and both updater entries", () => {
  const root = tempDir();
  const out = path.join(root, "dist");
  fakeBundles(root, "windows-x64", { nsis: ["ConsorsOffice_1.2.3_x64-setup.exe"] }, { signedFor: "1.2.3" });
  stageAssets("windows-x64", root, out);
  const entries = verifyStagedPlatform("windows-x64", out, "1.2.3", { publicKey: TEST_PUBLIC_KEY });
  assert.deepEqual(entries, [
    {
      asset: "ConsorsOffice-windows-x64-setup.exe",
      url: `${RELEASE_DOWNLOAD_BASE_URL}/v1.2.3/ConsorsOffice-windows-x64-setup.exe`,
      keys: ["windows-x86_64", "windows-x86_64-nsis"],
      signature: fs.readFileSync(path.join(out, "ConsorsOffice-windows-x64-setup.exe.sig"), "utf8"),
    },
  ]);

  const tampered = tempDir();
  fakeBundles(tampered, "windows-x64", { nsis: ["ConsorsOffice_1.2.3_x64-setup.exe"] }, { signedFor: "1.2.3" });
  stageAssets("windows-x64", tampered, path.join(tampered, "dist"));
  fs.appendFileSync(path.join(tampered, "dist", "ConsorsOffice-windows-x64-setup.exe"), "tampered");
  assert.throws(
    () => verifyStagedPlatform("windows-x64", path.join(tampered, "dist"), "1.2.3", { publicKey: TEST_PUBLIC_KEY }),
    /signature verification failed/,
  );

  const unsigned = tempDir();
  fakeBundles(unsigned, "windows-x64", { nsis: ["ConsorsOffice_1.2.3_x64-setup.exe"] }, { signedFor: "1.2.3" });
  stageAssets("windows-x64", unsigned, path.join(unsigned, "dist"));
  fs.rmSync(path.join(unsigned, "dist", "ConsorsOffice-windows-x64-setup.exe.sig"));
  assert.throws(
    () => verifyStagedPlatform("windows-x64", path.join(unsigned, "dist"), "1.2.3", { publicKey: TEST_PUBLIC_KEY }),
    /the signature of ConsorsOffice-windows-x64-setup\.exe is missing/,
  );

  const wrongVersion = tempDir();
  fakeBundles(wrongVersion, "windows-x64", { nsis: ["ConsorsOffice_1.2.2_x64-setup.exe"] }, { signedFor: "1.2.2" });
  stageAssets("windows-x64", wrongVersion, path.join(wrongVersion, "dist"));
  assert.throws(
    () => verifyStagedPlatform("windows-x64", path.join(wrongVersion, "dist"), "1.2.3", { publicKey: TEST_PUBLIC_KEY }),
    /was made for version 1\.2\.2, not 1\.2\.3/,
  );
});

test("the written manifest gate verifies version, platforms, URLs, signatures and package bytes", () => {
  const dir = stagedRelease("1.2.3");
  writeManifest(dir, "1.2.3", new Date("2026-12-24T00:00:00.000Z"), manifestOptions);
  const manifest = verifyManifest(dir, "1.2.3", "v1.2.3", { publicKey: TEST_PUBLIC_KEY });
  assert.equal(manifest.version, "1.2.3");
  assert.equal(Object.keys(manifest.platforms).length, 10);
  assert.doesNotThrow(() =>
    verifyManifest(dir, "1.2.3", "v1.2.3", { publicKey: TEST_PUBLIC_KEY, platformIds: ["macos-arm64", "macos-x64"] }),
  );
});

test("the written manifest gate rejects wrong version, tag, platform keys, URLs and signature fields", () => {
  const fresh = () => {
    const dir = stagedRelease("1.2.3");
    writeManifest(dir, "1.2.3", new Date("2026-12-24T00:00:00.000Z"), manifestOptions);
    return dir;
  };
  const editManifest = (dir, edit) => {
    const file = path.join(dir, MANIFEST_FILE);
    const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
    edit(manifest);
    fs.writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
  };

  const wrongVersion = fresh();
  assert.throws(
    () => verifyManifest(wrongVersion, "1.2.4", "v1.2.4", { publicKey: TEST_PUBLIC_KEY }),
    /latest\.json version is '1\.2\.3', expected '1\.2\.4'/,
  );
  const wrongTag = fresh();
  assert.throws(
    () => verifyManifest(wrongTag, "1.2.3", "v1.2.4", { publicKey: TEST_PUBLIC_KEY }),
    /release tag v1\.2\.4 does not match version 1\.2\.3/,
  );

  const missingKey = fresh();
  editManifest(missingKey, (manifest) => delete manifest.platforms["darwin-aarch64-app"]);
  assert.throws(
    () => verifyManifest(missingKey, "1.2.3", "v1.2.3", { publicKey: TEST_PUBLIC_KEY }),
    /platform keys mismatch \(missing keys: darwin-aarch64-app\)/,
  );

  const extraKey = fresh();
  editManifest(extraKey, (manifest) => {
    manifest.platforms["windows-x86_64-msi"] = { ...manifest.platforms["windows-x86_64"] };
  });
  assert.throws(
    () => verifyManifest(extraKey, "1.2.3", "v1.2.3", { publicKey: TEST_PUBLIC_KEY }),
    /platform keys mismatch \(unexpected keys: windows-x86_64-msi\)/,
  );

  const wrongUrl = fresh();
  editManifest(wrongUrl, (manifest) => {
    manifest.platforms["darwin-aarch64-app"].url = `${RELEASE_DOWNLOAD_BASE_URL}/v1.2.3/ConsorsOffice-macos-x64.app.tar.gz`;
  });
  assert.throws(
    () => verifyManifest(wrongUrl, "1.2.3", "v1.2.3", { publicKey: TEST_PUBLIC_KEY }),
    /platform 'darwin-aarch64-app' url is .*ConsorsOffice-macos-x64.*expected .*ConsorsOffice-macos-arm64/,
  );

  const staleUrl = fresh();
  editManifest(staleUrl, (manifest) => {
    manifest.platforms["darwin-aarch64-app"].url = `${RELEASE_DOWNLOAD_BASE_URL}/v1.2.2/ConsorsOffice-macos-arm64.app.tar.gz`;
  });
  assert.throws(
    () => verifyManifest(staleUrl, "1.2.3", "v1.2.3", { publicKey: TEST_PUBLIC_KEY }),
    /platform 'darwin-aarch64-app' url is .*\/v1\.2\.2\/.*expected .*\/v1\.2\.3\//,
  );

  const malformed = fresh();
  editManifest(malformed, (manifest) => {
    manifest.platforms["darwin-x86_64-app"].signature = "not base64!";
  });
  assert.throws(
    () => verifyManifest(malformed, "1.2.3", "v1.2.3", { publicKey: TEST_PUBLIC_KEY }),
    /platform 'darwin-x86_64-app' has malformed base64 signature/,
  );

  const wrongSignedVersion = fresh();
  editManifest(wrongSignedVersion, (manifest) => {
    manifest.platforms["darwin-x86_64-app"].signature = fakeSignature(
      "1.2.2",
      "ConsorsOffice-macos-x64.app.tar.gz",
      fs.readFileSync(path.join(wrongSignedVersion, "ConsorsOffice-macos-x64.app.tar.gz")),
    );
  });
  assert.throws(
    () => verifyManifest(wrongSignedVersion, "1.2.3", "v1.2.3", { publicKey: TEST_PUBLIC_KEY }),
    /platform 'darwin-x86_64-app' signature targets '1\.2\.2', expected '1\.2\.3'/,
  );

  const wrongSignature = fresh();
  editManifest(wrongSignature, (manifest) => {
    manifest.platforms["darwin-aarch64"].signature = fakeSignature(
      "1.2.3",
      "ConsorsOffice-macos-arm64.app.tar.gz",
      fs.readFileSync(path.join(wrongSignature, "ConsorsOffice-macos-arm64.app.tar.gz")),
    );
  });
  assert.throws(
    () =>
      verifyManifest(wrongSignature, "1.2.3", "v1.2.3", {
        publicKey: TEST_PUBLIC_KEY,
        platformIds: ["macos-arm64"],
      }),
    /platform 'darwin-aarch64' signature does not match ConsorsOffice-macos-arm64\.app\.tar\.gz\.sig/,
  );

  const tampered = fresh();
  fs.appendFileSync(path.join(tampered, "ConsorsOffice-macos-x64.app.tar.gz"), "tampered");
  assert.throws(
    () =>
      verifyManifest(tampered, "1.2.3", "v1.2.3", {
        publicKey: TEST_PUBLIC_KEY,
        platformIds: ["macos-x64"],
      }),
    /signature verification failed/,
  );

  const missingSignature = fresh();
  fs.rmSync(path.join(missingSignature, "ConsorsOffice-linux-x64.rpm.sig"));
  assert.throws(
    () =>
      verifyManifest(missingSignature, "1.2.3", "v1.2.3", {
        publicKey: TEST_PUBLIC_KEY,
        platformIds: ["linux-x64"],
      }),
    /the signature of ConsorsOffice-linux-x64\.rpm is missing/,
  );
});

test("the written manifest gate asserts the Windows NSIS entries and their installer signature", () => {
  const fresh = () => {
    const dir = stagedRelease("1.2.3");
    writeManifest(dir, "1.2.3", new Date("2026-12-24T00:00:00.000Z"), manifestOptions);
    return dir;
  };
  const editManifest = (dir, edit) => {
    const file = path.join(dir, MANIFEST_FILE);
    const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
    edit(manifest);
    fs.writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
  };
  const windowsAsset = "ConsorsOffice-windows-x64-setup.exe";

  for (const key of ["windows-x86_64", "windows-x86_64-nsis"]) {
    const missing = fresh();
    editManifest(missing, (manifest) => delete manifest.platforms[key]);
    assert.throws(
      () => verifyManifest(missing, "1.2.3", "v1.2.3", { publicKey: TEST_PUBLIC_KEY }),
      new RegExp(`missing keys: ${key}`),
      `${key} must be present in latest.json`,
    );
  }

  const nonNsis = fresh();
  editManifest(nonNsis, (manifest) => {
    manifest.platforms["windows-x86_64"].url = `${RELEASE_DOWNLOAD_BASE_URL}/v1.2.3/ConsorsOffice-windows-x64.msi`;
  });
  assert.throws(
    () => verifyManifest(nonNsis, "1.2.3", "v1.2.3", { publicKey: TEST_PUBLIC_KEY }),
    /platform 'windows-x86_64' url is .*ConsorsOffice-windows-x64\.msi.*expected .*ConsorsOffice-windows-x64-setup\.exe/,
    "Windows updater entries must point at the NSIS .exe installer",
  );

  const wrongSignedVersion = fresh();
  editManifest(wrongSignedVersion, (manifest) => {
    manifest.platforms["windows-x86_64-nsis"].signature = fakeSignature(
      "1.2.2",
      windowsAsset,
      fs.readFileSync(path.join(wrongSignedVersion, windowsAsset)),
    );
  });
  assert.throws(
    () => verifyManifest(wrongSignedVersion, "1.2.3", "v1.2.3", { publicKey: TEST_PUBLIC_KEY }),
    /platform 'windows-x86_64-nsis' signature targets '1\.2\.2', expected '1\.2\.3'/,
  );

  const otherKeys = crypto.generateKeyPairSync("ed25519");
  const mismatched = fresh();
  editManifest(mismatched, (manifest) => {
    manifest.platforms["windows-x86_64"].signature = fakeSignature(
      "1.2.3",
      windowsAsset,
      fs.readFileSync(path.join(mismatched, windowsAsset)),
      { privateKey: otherKeys.privateKey },
    );
  });
  assert.throws(
    () =>
      verifyManifest(mismatched, "1.2.3", "v1.2.3", {
        publicKey: TEST_PUBLIC_KEY,
        platformIds: ["windows-x64"],
      }),
    /platform 'windows-x86_64' signature does not match ConsorsOffice-windows-x64-setup\.exe\.sig/,
  );

  const tampered = fresh();
  fs.appendFileSync(path.join(tampered, windowsAsset), "tampered");
  assert.throws(
    () =>
      verifyManifest(tampered, "1.2.3", "v1.2.3", {
        publicKey: TEST_PUBLIC_KEY,
        platformIds: ["windows-x64"],
      }),
    /signature verification failed/,
  );
});

test("a signature with a trailing newline is stored without it", () => {
  const dir = stagedRelease("1.2.3");
  const file = path.join(dir, "ConsorsOffice-linux-x64.deb.sig");
  fs.writeFileSync(file, `${fs.readFileSync(file, "utf8")}\r\n`);
  assert.equal(buildManifest(dir, "1.2.3", undefined, manifestOptions).platforms["linux-x86_64-deb"].signature.includes("\n"), false);
});

test("the CLI exits non-zero on a missing signature, a signature mismatch or an incomplete checksum set", () => {
  const unsigned = tempDir();
  fakeBundles(unsigned, "windows-x64");
  const stage = runCli(["stage", "windows-x64", path.join(unsigned, "dist")], { cwd: unsigned });
  assert.equal(stage.status, 1);
  assert.match(stage.stderr, /^::error::ConsorsOffice-windows-x64-setup\.exe has no signature/m);
  assert.equal(fs.existsSync(path.join(unsigned, "dist")), false);

  const staged = tempDir();
  const out = path.join(staged, "dist");
  fakeBundles(staged, "linux-x64", {}, { signedFor: "1.2.3" });
  stageAssets("linux-x64", staged, out);
  fs.rmSync(path.join(out, "ConsorsOffice-linux-x64.AppImage.sig"));
  const missingSignature = runCli(["verify-platform", "linux-x64", out, "1.2.3"]);
  assert.equal(missingSignature.status, 1);
  assert.match(missingSignature.stderr, /^::error::the signature of ConsorsOffice-linux-x64\.AppImage is missing/m);

  const tampered = tempDir();
  fakeBundles(tampered, "windows-x64", { nsis: ["ConsorsOffice_1.2.3_x64-setup.exe"] }, { signedFor: "1.2.3" });
  stageAssets("windows-x64", tampered, path.join(tampered, "dist"));
  fs.appendFileSync(path.join(tampered, "dist", "ConsorsOffice-windows-x64-setup.exe"), "tampered");
  const mismatch = runCli(["verify-platform", "windows-x64", path.join(tampered, "dist"), "1.2.3"]);
  assert.equal(mismatch.status, 1);
  assert.match(mismatch.stderr, /^::error::.*(?:signature verification failed|does not match updater public key)/m);

  const empty = tempDir();
  const manifest = runCli(["manifest", empty, "1.2.3", "v1.2.3"], { env: { GITHUB_EVENT_NAME: "workflow_dispatch" } });
  assert.equal(manifest.status, 1);
  assert.match(manifest.stderr, /^::error::the signature of .* is missing/m);

  const verifyMissing = runCli(["verify", empty, "1.2.3", "v1.2.3"]);
  assert.equal(verifyMissing.status, 1);
  assert.match(verifyMissing.stderr, /^::error::latest\.json is missing/m);

  const written = stagedRelease("1.2.3");
  writeManifest(written, "1.2.3", new Date("2026-12-24T00:00:00.000Z"), manifestOptions);
  const manifestFile = path.join(written, MANIFEST_FILE);
  const edited = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
  edited.platforms["darwin-aarch64-app"].signature = "not base64!";
  fs.writeFileSync(manifestFile, `${JSON.stringify(edited, null, 2)}\n`);
  const malformed = runCli(["verify", written, "1.2.3", "v1.2.3"]);
  assert.equal(malformed.status, 1);
  assert.match(malformed.stderr, /^::error::latest\.json platform 'darwin-aarch64-app' has malformed base64 signature/m);

  const incomplete = tempDir();
  for (const name of releaseFileNames()) {
    if (name !== "ConsorsOffice-windows-x64-setup.exe.sig") fs.writeFileSync(path.join(incomplete, name), "x");
  }
  const checksums = runCli(["checksums", incomplete]);
  assert.equal(checksums.status, 1);
  assert.match(
    checksums.stderr,
    /^::error::release assets in .* are not the expected set \(missing: ConsorsOffice-windows-x64-setup\.exe\.sig\)/m,
  );
});

const workflow = read(".github/workflows/release.yml");

function workflowJob(name) {
  const start = workflow.indexOf(`\n  ${name}:\n`);
  assert.ok(start >= 0, `job ${name} exists`);
  const rest = workflow.slice(start + 1);
  const next = rest.slice(1).search(/\n  [a-z][\w-]*:\n/);
  return next < 0 ? rest : rest.slice(0, next + 1);
}

test("every build job signs: the updater artifacts are switched on with the release version and the keys come from secrets", () => {
  const builds = workflow.split(/\n(?=  [a-z-]+:\n)/).filter((job) => job.includes("@tauri-apps/cli"));
  assert.equal(builds.length, 3, "macOS, Windows and Linux build with the Tauri CLI");
  for (const job of builds) {
    assert.match(job, /\\"bundle\\":\{\\"createUpdaterArtifacts\\":true\}/, "createUpdaterArtifacts is on in the release build");
    assert.match(job, /\\"version\\":\\"\$\{VERSION\}\\"/, "the release version overrides the bundle version");
    assert.match(job, /TAURI_SIGNING_PRIVATE_KEY: \$\{\{ secrets\.TAURI_SIGNING_PRIVATE_KEY \}\}/);
    assert.match(job, /TAURI_SIGNING_PRIVATE_KEY_PASSWORD: \$\{\{ secrets\.TAURI_SIGNING_PRIVATE_KEY_PASSWORD \}\}/);
  }
  assert.doesNotMatch(workflow.replaceAll(/\$\{\{ secrets\.TAURI_SIGNING_PRIVATE_KEY(_PASSWORD)? \}\}/g, ""), /PRIVATE_KEY[^\n]*(echo|printf|cat)/, "a key is never echoed");
});

// The CLI that holds the signing key is the one the committed lockfile pins, installed without scripts; the
// release never fetches a package by name in a step that has the key.
test("the release builds run the lockfile's Tauri CLI, not a package fetched by name", () => {
  assert.doesNotMatch(workflow, /\bnpx\b/);
  const action = read(".github/actions/prepare-desktop-build/action.yml");
  assert.match(action, /npm ci --ignore-scripts [^\n]*--prefix scripts\/tauri-cli/);
  const manifest = JSON.parse(read("scripts/tauri-cli/package.json"));
  assert.match(manifest.dependencies["@tauri-apps/cli"], /^\d+\.\d+\.\d+$/, "an exact version");
  const lock = JSON.parse(read("scripts/tauri-cli/package-lock.json"));
  const cli = lock.packages["node_modules/@tauri-apps/cli"];
  assert.equal(cli.version, manifest.dependencies["@tauri-apps/cli"]);
  for (const [name, entry] of Object.entries(lock.packages)) {
    if (name) assert.match(entry.integrity ?? "", /^sha512-/, `${name} has an integrity hash`);
  }
});

test("the macOS job builds one architecture per matrix entry, both cross-compiled on macos-15 (PD-297, PD-689)", () => {
  const job = workflow.slice(workflow.indexOf("  release-macos:"), workflow.indexOf("  build-windows-release:"));
  const entries = [...job.matchAll(/- platform: (\S+)\n\s+runner: (\S+)\n\s+target: (\S+)\n\s+archs: (\S+)/g)].map(
    ([, platform, runner, target, archs]) => ({ platform, runner, target, archs })
  );
  assert.deepEqual(entries, [
    { platform: "macos-arm64", runner: "macos-15", target: "aarch64-apple-darwin", archs: "arm64" },
    { platform: "macos-x64", runner: "macos-15", target: "x86_64-apple-darwin", archs: "x86_64" },
  ]);
  for (const { platform, target } of entries) {
    assert.equal(PLATFORMS[platform].bundleRoot, `target/${target}/release/bundle`, `${platform} is read from where its target builds`);
  }
  assert.match(job, /runs-on: \$\{\{ matrix\.runner \}\}/);
  const steps = job.slice(job.indexOf("    steps:"));
  assert.doesNotMatch(steps, /macos-1[56](?:-intel)?/, "steps take target and arch from the matrix, so the build steps stay independent of the runner label (PD-297, PD-655, PD-689)");
  assert.match(job, /PLATFORM: \$\{\{ matrix\.platform \}\}/);
  assert.match(job, /TARGET: \$\{\{ matrix\.target \}\}/);
  assert.match(job, /ARCHS: \$\{\{ matrix\.archs \}\}/);
  assert.match(job, /rust-targets: \$\{\{ matrix\.target \}\}/, "each architecture installs the Rust target it builds for");
  assert.match(job, /fail-fast: false/, "one architecture failing does not cancel the other build");
  assert.match(job, /timeout-minutes: 120/);
  assert.match(job, /release-assets\.mjs" bundles "\$PLATFORM"/);
  assert.match(job, /tauri\.js" build --ci --target "\$TARGET" --bundles/);
  assert.match(job, /build-quicklook-macos\.mjs --arch "\$ARCHS"/, "the extensions get only this architecture");
  assert.match(job, /verify-quicklook-bundle\.mjs "target\/\$TARGET\/release\/bundle\/macos\/ConsorsOffice\.app" --archs "\$ARCHS"/);
  assert.match(job, /verify-macos-bundle\.mjs "\$APP" --arch "\$ARCHS" --dmg "\$\{DMGS\[0\]\}"/, "the release checks signature, entitlements, architecture and the dmg");
  assert.match(job, /"target\/\$TARGET\/release\/bundle\/macos\/ConsorsOffice\.app\/Contents\/MacOS\/ConsorsOffice" --smoke &/, "the smoke test starts the binary built for this target");
  assert.match(job, /release-assets\.mjs stage "\$PLATFORM" dist/);
  assert.match(job, /name: release-\$\{\{ matrix\.platform \}\}/, "the publish job's release-* pattern collects both");
  assert.doesNotMatch(job, /universal-apple-darwin|--universal|macos-universal/, "no universal build is left in the release");
});

// PD-301: the macos-x64 release build skips the Rust suite, and the skip is only sound while the same
// commit runs the suite elsewhere (macos-arm64 on the same macos-15 runner since PD-689, Linux x64 and
// Windows). This test pins that, so removing the other runs or widening the skip fails here.
test("only the Intel macOS job skips the Rust suite, and the suite still runs on the same commit elsewhere (PD-301)", () => {
  const jobs = Object.fromEntries(
    workflow
      .slice(workflow.indexOf("\njobs:\n"))
      .split(/\n(?=  [a-z][\w-]*:\n)/)
      .slice(1)
      .map((text) => [text.match(/^ {2}([\w-]+):/)[1], text])
  );
  const entries = [...jobs["release-macos"].matchAll(/- platform: (\S+)\n(?:.*\n)*?\s+rust-tests: "(\w+)"/g)].map(([, platform, flag]) => [platform, flag]);
  assert.deepEqual(entries, [["macos-arm64", "true"], ["macos-x64", "false"]]);
  assert.match(jobs["release-macos"], /rust-tests: \$\{\{ matrix\.rust-tests \}\}/);
  for (const name of ["build-windows-release", "build-linux-release"]) {
    assert.match(jobs[name], /uses: \.\/\.github\/actions\/prepare-desktop-build\n/, `${name} runs the shared gate`);
    assert.doesNotMatch(jobs[name], /rust-tests:/, `${name} keeps the full Rust suite`);
  }
  assert.match(jobs["build-linux-release"], /- platform: linux-x64\n\s+runner: ubuntu-22\.04\n/, "an x86_64 job runs the suite");
  assert.match(jobs["build-windows-release"], /runs-on: windows-latest/);

  const action = read(".github/actions/prepare-desktop-build/action.yml");
  assert.match(action, /targets: \$\{\{ inputs\.rust-targets \}\}/, "the shared gate installs the architecture targets a job asks for");
  assert.match(action, /rust-tests:\n(?:.*\n)*?\s+default: "true"/, "the suite runs unless a job opts out");
  assert.match(action, /- name: Run Rust workspace test suite\n\s+if: inputs\.rust-tests != 'false'\n\s+shell: bash\n\s+run: cargo test --workspace --locked\n/);
  const selfTest = action.match(/- name: Run the engine self-test\n((?:\s{6,}.*\n)+)/);
  assert.ok(selfTest, "the self-test is its own step");
  assert.doesNotMatch(selfTest[1], /\bif:/, "the self-test runs on every architecture");
  assert.match(selfTest[1], /cargo run --locked -p consorsoffice-app -- --self-test/);
  assert.equal(action.match(/^\s+if:/gm).length, 1, "the hygiene guard, node suites and editor bundle are never skipped");

  // The full CI gate (called before every release and nightly) runs the suite on x86_64 Linux and Windows as well.
  const ciFull = read(".github/workflows/ci-full.yml");
  assert.match(ciFull, /cargo test --workspace --exclude consorsoffice-desktop/);
  assert.match(ciFull, /runs-on: ubuntu-latest/);
  assert.match(ciFull, /runs-on: windows-latest/);
  assert.match(jobs["full-gate"], /uses:\s*\.\/\.github\/workflows\/ci-full\.yml/);
  // The x64 build product is still started: the desktop smoke test and the self-test stay in the job.
  assert.match(jobs["release-macos"], /--smoke &/);
});

test("publishing is serialized by version across tag pushes and manual runs", () => {
  const publish = workflow.slice(workflow.indexOf("  publish-release:"));
  assert.match(publish, /concurrency:\s+group: release-publish-\$\{\{ needs\.prepare\.outputs\.version \}\}\s+cancel-in-progress: false/);
});

test("a run without the signing key fails before any build, publishing or not", () => {
  const prepare = workflow.slice(workflow.indexOf("  prepare:"), workflow.indexOf("  release-macos:"));
  assert.match(prepare, /TAURI_SIGNING_PRIVATE_KEY: \$\{\{ secrets\.TAURI_SIGNING_PRIVATE_KEY \}\}/);
  assert.match(prepare, /-z "\$\{TAURI_SIGNING_PRIVATE_KEY:-\}"/);
  assert.match(prepare, /TAURI_SIGNING_PRIVATE_KEY is required/);
  assert.match(prepare, /TAURI_SIGNING_PRIVATE_KEY_PASSWORD: \$\{\{ secrets\.TAURI_SIGNING_PRIVATE_KEY_PASSWORD \}\}/);
  assert.match(prepare, /-z "\$\{TAURI_SIGNING_PRIVATE_KEY_PASSWORD:-\}"/);
  assert.match(prepare, /TAURI_SIGNING_PRIVATE_KEY_PASSWORD is required/);
  const jobs = workflow.slice(workflow.indexOf("  release-macos:"));
  assert.equal(jobs.split("needs: prepare").length - 1 + jobs.split("needs: [prepare,").length - 1, 5, "every other job waits for prepare");
});

test("the publish job writes latest.json before the checksums and uploads everything in release-assets", () => {
  const publish = workflow.slice(workflow.indexOf("  publish-release:"));
  const manifest = publish.indexOf("release-assets.mjs manifest release-assets");
  const verify = publish.indexOf("release-assets.mjs verify release-assets");
  const checksums = publish.indexOf("release-assets.mjs checksums release-assets");
  const upload = publish.indexOf("FILES=(release-assets/*)");
  assert.ok(manifest > 0 && manifest < verify && verify < checksums && checksums < upload);
  assert.match(publish, /manifest release-assets "\$VERSION" "\$TAG"/);
  assert.match(publish, /verify release-assets "\$VERSION" "\$TAG"/);
});

test("every release build verifies its staged updater signature and manifest entry before upload", () => {
  for (const [jobName, platform] of [
    ["release-macos", '"$PLATFORM"'],
    ["build-windows-release", "windows-x64"],
    ["build-linux-release", '"$PLATFORM"'],
  ]) {
    const job = workflowJob(jobName);
    const stage = job.indexOf("release-assets.mjs stage");
    const verifyStep = `release-assets.mjs verify-platform ${platform} dist "$VERSION"`;
    const verify = job.indexOf(verifyStep);
    const upload = job.indexOf("- name: Upload ", verify);
    assert.ok(stage > 0, `${jobName} stages its release files`);
    assert.ok(verify > stage, `${jobName} verifies the staged updater signature after staging`);
    assert.ok(upload > verify, `${jobName} verifies before uploading the artifacts`);
  }
  const macos = workflow.slice(workflow.indexOf("  release-macos:"), workflow.indexOf("  build-windows-release:"));
  const verifyStep = macos.slice(macos.indexOf("Verify the staged macOS updater signature and manifest entry"));
  assert.match(verifyStep, /VERSION: \$\{\{ needs\.prepare\.outputs\.version \}\}/);
  assert.match(verifyStep, /run: node scripts\/release-assets\.mjs verify-platform "\$PLATFORM" dist "\$VERSION"/);
  const windows = workflow.slice(workflow.indexOf("  build-windows-release:"), workflow.indexOf("  build-linux-release:"));
  const windowsVerifyStep = windows.slice(windows.indexOf("Verify the staged Windows updater signature and manifest entry"));
  assert.match(windowsVerifyStep, /VERSION: \$\{\{ needs\.prepare\.outputs\.version \}\}/);
  assert.match(windowsVerifyStep, /run: node scripts\/release-assets\.mjs verify-platform windows-x64 dist "\$VERSION"/);
  assert.doesNotMatch(windowsVerifyStep, /continue-on-error|\|\|\s*true/, "the Windows staging signature gate fails hard");
});

test("the release workflow hard-fails signature and checksum gates and uploads only after them", () => {
  assert.doesNotMatch(workflow, /continue-on-error/, "no release step ignores a failure");
  const guarded = (label, text) => {
    assert.doesNotMatch(text, /continue-on-error/, `${label} is not continue-on-error`);
    assert.doesNotMatch(text, /\|\|\s*(?:true|:)/, `${label} never swallows a failure`);
    assert.doesNotMatch(text, /(?:^|\n)\s+if:\s/, `${label} is unconditional`);
  };
  const stepBlock = (job, marker) => {
    const at = job.indexOf(marker);
    assert.ok(at >= 0, `step marker "${marker}" exists`);
    const start = job.lastIndexOf("- name:", at);
    const rest = job.slice(start);
    const next = rest.slice(1).search(/\n\s{6}- name:/);
    return next < 0 ? rest : rest.slice(0, next + 1);
  };
  const uploadBlocks = (job) => [...job.matchAll(/uses: actions\/upload-artifact@[^\n]*\n(?:[ \t]+[^\n]*\n){0,8}/g)];

  for (const [jobName, marker] of [
    ["release-macos", 'release-assets.mjs verify-platform "$PLATFORM" dist "$VERSION"'],
    ["build-windows-release", 'release-assets.mjs verify-platform windows-x64 dist "$VERSION"'],
    ["build-linux-release", 'release-assets.mjs verify-platform "$PLATFORM" dist "$VERSION"'],
  ]) {
    const job = workflowJob(jobName);
    const stage = job.indexOf("release-assets.mjs stage");
    const verify = job.indexOf(marker);
    assert.ok(stage > 0 && verify > stage, `${jobName} stages then verifies its signed packages`);
    guarded(`${jobName} stage step`, stepBlock(job, "release-assets.mjs stage"));
    guarded(`${jobName} verify-platform step`, stepBlock(job, marker));
    const distUploads = uploadBlocks(job).filter((match) => /^\s+path: dist\/$/m.test(match[0]));
    assert.equal(distUploads.length, 1, `${jobName} uploads its staged dist once`);
    assert.ok(distUploads[0].index > verify, `${jobName} uploads dist only after verify-platform`);
  }

  const publish = workflowJob("publish-release");
  const markers = [
    "release-assets.mjs manifest release-assets",
    "release-assets.mjs verify release-assets",
    "release-assets.mjs checksums release-assets",
    "FILES=(release-assets/*)",
    "node scripts/post-release-check.mjs",
  ];
  const indices = markers.map((marker) => publish.indexOf(marker));
  assert.ok(
    indices.every((index, i) => index > 0 && (i === 0 || index > indices[i - 1])),
    "manifest, manifest verification, checksums, upload and post-release verification run in order",
  );
  for (const marker of [...markers.slice(0, 3), markers[4]]) {
    guarded(`publish step "${marker}"`, stepBlock(publish, marker));
  }
  assert.match(
    stepBlock(publish, markers[0]),
    /run: node scripts\/release-assets\.mjs manifest release-assets "\$VERSION" "\$TAG"/,
  );
  assert.match(
    stepBlock(publish, markers[1]),
    /run: node scripts\/release-assets\.mjs verify release-assets "\$VERSION" "\$TAG"/,
  );
  assert.match(stepBlock(publish, markers[2]), /run: node scripts\/release-assets\.mjs checksums release-assets/);
  assert.match(
    stepBlock(publish, markers[4]),
    /node scripts\/post-release-check\.mjs --repo "\$GITHUB_REPOSITORY" --tag "\$TAG" --draft "\$DRAFT"/,
  );
  const uploadStep = stepBlock(publish, markers[3]);
  assert.doesNotMatch(uploadStep, /continue-on-error|(?:^|\n)\s+if:\s/, "the publish write step runs unconditionally");
  assert.match(uploadStep, /set -euo pipefail/);
  assert.doesNotMatch(uploadStep, /gh release (?:create|upload|edit)[^\n]*\|\|/, "publish write failures are not swallowed");
});

test("the tag, the app version and latest.json agree, so an updated app finds nothing newer", () => {
  assert.match(workflow, /Tag v\$TAG_VERSION does not match Cargo workspace version \$CARGO_VERSION/);
  assert.match(workflow, /--target "\$TARGET_SHA"/);
  assert.match(workflow, /VERSION: \$\{\{ needs\.prepare\.outputs\.version \}\}/);
  assert.match(workflow, /--prerelease/, "a pre-release version is flagged so /releases/latest never serves its latest.json");
});

test("a rerun moves a draft's target commit with its assets and refuses a published release before any write (PD-146, PD-283)", () => {
  const publish = workflow.slice(workflow.indexOf("  publish-release:"));
  const refuse = publish.indexOf('if [ "$IS_DRAFT" != true ]');
  const edit = publish.indexOf('gh_logged release edit "$TAG" "${EDIT_FLAGS[@]}"');
  const prune = publish.indexOf("gh release delete-asset");
  const upload = publish.indexOf('gh release upload "$TAG"');
  assert.ok(refuse > 0 && refuse < edit && edit < prune && prune < upload, "a published release is refused first, a draft gets the new target, then loses stale files");
  assert.match(publish, /EDIT_FLAGS=\(--target "\$TARGET_SHA"/, "the draft edit moves the target commit");
  assert.match(publish, /\.isDraft/);
  assert.match(publish, /its assets are never replaced/);
  assert.match(publish, /exit 1/);
});

test("the release records architecture dmg sizes and job times and documents the Intel runner fallback (PD-655)", () => {
  const publish = workflow.slice(workflow.indexOf("  publish-release:"));
  assert.match(
    publish,
    /node scripts\/post-release-check\.mjs --repo "\$GITHUB_REPOSITORY" --tag "\$TAG" --draft "\$DRAFT"/,
    "the publish job records the uploaded asset sizes through the post-release check summary",
  );
  const timings = workflow.slice(workflow.indexOf("  release-timings:"));
  assert.match(timings, /permissions:\n(?: {6}.*\n)*? {6}actions: read/m, "release-timings reads job timings of the run");
  assert.match(timings, /run: node scripts\/release-timing-report\.mjs/, "release-timings runs the timing report script");
  const performance = read("docs/performance.md");
  for (const name of ["ConsorsOffice-macos-arm64.dmg", "ConsorsOffice-macos-x64.dmg"]) {
    assert.ok(performance.includes(name), `performance.md records ${name} size status`);
  }
  assert.match(performance, /미확인/, "unmeasured sizes and job times stay marked unconfirmed");
  const policy = read("docs/policy-decisions.md");
  assert.match(policy, /^## PD-655:/m);
  assert.match(policy, /macos-15-intel[\s\S]*?Rosetta/);
});
