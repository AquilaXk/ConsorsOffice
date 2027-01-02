import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  LINUX_ASSET_SUFFIX,
  MANIFEST_FILE,
  SUMS_FILE,
  WINDOWS_ASSET_SUFFIX,
  parseChecksums,
  parseCliArgs,
  parseReleaseTag,
  resolveReleaseTag,
  verifyDownloadedArtifacts,
  verifyPublishedUpdaterArtifacts,
} from "./release-artifact-smoke.mjs";
import { PLATFORMS, RELEASE_DOWNLOAD_BASE_URL, signedVersion } from "./release-assets.mjs";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));
const sha256 = (text) => crypto.createHash("sha256").update(text).digest("hex");
const WINDOWS_ASSET = "ConsorsOffice-windows-x64-setup.exe";
const LINUX_ASSET = "ConsorsOffice-linux-x64.deb";

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "release-artifact-smoke-"));
}

function writeArtifacts({ version = "0.3.0", manifestVersion = version, tamper = false, omitSums = false } = {}) {
  const dir = tempDir();
  const installer = "installer-bytes";
  const manifest = JSON.stringify({ version: manifestVersion });
  fs.writeFileSync(path.join(dir, WINDOWS_ASSET), tamper ? "tampered-bytes" : installer);
  fs.writeFileSync(path.join(dir, MANIFEST_FILE), manifest);
  if (!omitSums) {
    fs.writeFileSync(
      path.join(dir, SUMS_FILE),
      `${sha256(installer)}  ${WINDOWS_ASSET}\n${sha256(manifest)}  ${MANIFEST_FILE}\n`,
    );
  }
  return dir;
}

test("the release artifact smoke workflow stays on the release, schedule and manual layer", () => {
  const workflow = read(".github/workflows/release-artifact-smoke.yml");
  const trigger = workflow.slice(workflow.indexOf("\non:\n"), workflow.indexOf("\nconcurrency:\n"));
  assert.match(trigger, /^\s{2}release:\s*\n\s{4}types:\s*\[published\]/m, "runs when a release is published");
  assert.match(trigger, /^\s{2}schedule:\s*\n\s{4}- cron:\s*"[^"]+"\s*$/m, "runs on a schedule");
  assert.match(trigger, /^\s{2}workflow_dispatch:/m, "can be run by hand");
  assert.doesNotMatch(trigger, /^\s{2}(?:push|pull_request|workflow_call):/m, "no push, pull_request or release-call trigger");

  for (const gate of [
    ".github/workflows/ci.yml",
    ".github/workflows/ci-full.yml",
    ".github/workflows/release.yml",
  ]) {
    assert.doesNotMatch(read(gate), /release-artifact-smoke/, `${gate} stays free of the clean-runner artifact smoke`);
  }
});

test("clean Windows and Linux runners download published assets, verify them and run smoke scenarios", () => {
  const workflow = read(".github/workflows/release-artifact-smoke.yml");
  assert.match(workflow, /^\s{4}runs-on:\s*windows-latest\s*$/m);
  assert.match(workflow, /^\s{4}runs-on:\s*ubuntu-22\.04\s*$/m);
  assert.match(workflow, /release-artifact-smoke\.mjs resolve/);
  assert.match(workflow, /gh release download "\$TAG" --repo "\$REPO" --dir release-artifacts/);
  assert.match(workflow, /--pattern "\$WINDOWS_ASSET" --pattern SHA256SUMS\.txt --pattern latest\.json/);
  assert.match(workflow, /--pattern "\$LINUX_ASSET" --pattern SHA256SUMS\.txt --pattern latest\.json/);
  assert.match(
    workflow,
    /release-artifact-smoke\.mjs verify --dir release-artifacts --version "\$VERSION" --file "\$WINDOWS_ASSET"/,
  );
  assert.match(
    workflow,
    /release-artifact-smoke\.mjs verify --dir release-artifacts --version "\$VERSION" --file "\$LINUX_ASSET"/,
  );

  const windowsSmoke = workflow.slice(workflow.indexOf("Smoke test the downloaded Windows installer lifecycle"));
  assert.match(windowsSmoke, /smoke-windows-installer\.ps1 -Installer \$installer -ConfigPath "crates\/consorsoffice-desktop\/tauri\.conf\.json" -ExpectedVersion \$env:VERSION/);

  const linuxSmoke = workflow.slice(workflow.indexOf("Verify the deb package version and smoke test the installed app"));
  assert.match(linuxSmoke, /dpkg-deb -f "\$DEB" Package/);
  assert.match(linuxSmoke, /dpkg-deb -f "\$DEB" Version/);
  assert.match(linuxSmoke, /if \[ "\$PACKAGE_VERSION" != "\$VERSION" \]/);
  assert.match(linuxSmoke, /sudo apt-get install -y "\.\/\$DEB"/);
  assert.match(linuxSmoke, /dpkg-query -W -f='\$\{Version\}' "\$PACKAGE"/);
  assert.match(linuxSmoke, /test -x \/usr\/bin\/ConsorsOffice/);
  assert.match(linuxSmoke, /timeout -k 5 150 xvfb-run -a -s "-screen 0 1280x1024x24" \/usr\/bin\/ConsorsOffice --smoke/);
  assert.match(linuxSmoke, /smoke: all steps passed/);
  assert.doesNotMatch(linuxSmoke, /--serve/, "the smoke scenario never starts the developer server");
});

test("release tags accept semantic versions with an optional prerelease and reject anything else", () => {
  assert.deepEqual(parseReleaseTag("v0.3.0"), { tag: "v0.3.0", version: "0.3.0" });
  assert.deepEqual(parseReleaseTag("0.3.0-rc.1"), { tag: "v0.3.0-rc.1", version: "0.3.0-rc.1" });
  for (const invalid of ["", "v0.3", "v0.3.0.1", "v01.2.3", "v0.3.0/../x", "v0.3.0\nforged=1", "v0.3.0\rforged=1", "release-1", null]) {
    assert.throws(() => parseReleaseTag(invalid), /release tag/, `expected rejection for ${JSON.stringify(invalid)}`);
  }
});

test("release resolution picks the latest or explicit published release and its platform assets", async () => {
  const calls = [];
  const assets = [
    { name: "SHA256SUMS.txt" },
    { name: "latest.json" },
    { name: "ConsorsOffice-windows-x64-setup.exe" },
    { name: "ConsorsOffice-linux-x64.deb" },
    { name: "ConsorsOffice-linux-x64.AppImage" },
  ];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (url.endsWith("/releases/latest")) {
      return { ok: true, status: 200, json: async () => ({ tag_name: "v0.3.0", draft: false, assets }) };
    }
    if (url.endsWith("/releases/tags/v0.2.3")) {
      return { ok: true, status: 200, json: async () => ({ tag_name: "v0.2.3", draft: false, assets }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  assert.deepEqual(await resolveReleaseTag({ repo: "owner/repo", token: "read-token", fetchImpl }), {
    tag: "v0.3.0",
    version: "0.3.0",
    windowsAsset: WINDOWS_ASSET,
    linuxAsset: LINUX_ASSET,
  });
  assert.equal(calls[0].url, "https://api.github.com/repos/owner/repo/releases/latest");
  assert.equal(calls[0].init.headers.Authorization, "Bearer read-token");

  assert.deepEqual(
    await resolveReleaseTag({ inputTag: "0.2.3", repo: "owner/repo", fetchImpl }),
    { tag: "v0.2.3", version: "0.2.3", windowsAsset: WINDOWS_ASSET, linuxAsset: LINUX_ASSET },
  );
  assert.equal(calls[1].url, "https://api.github.com/repos/owner/repo/releases/tags/v0.2.3");
});

test("release resolution rejects drafts, missing assets and empty support files", async () => {
  const release = (overrides = {}) => ({
    tag_name: "v0.3.0",
    draft: false,
    assets: [
      { name: "SHA256SUMS.txt" },
      { name: "latest.json" },
      { name: "ConsorsOffice-windows-x64-setup.exe" },
      { name: "ConsorsOffice-linux-x64.deb" },
    ],
    ...overrides,
  });
  const fetchRelease = (payload) => async () => ({ ok: true, status: 200, json: async () => payload });

  await assert.rejects(
    () => resolveReleaseTag({ inputTag: "v0.3.0", repo: "owner/repo", fetchImpl: fetchRelease(release({ draft: true })) }),
    /draft/,
  );
  await assert.rejects(
    () =>
      resolveReleaseTag({
        inputTag: "v0.3.0",
        repo: "owner/repo",
        fetchImpl: fetchRelease(release({ assets: [{ name: "SHA256SUMS.txt" }, { name: "latest.json" }] })),
      }),
    /Windows x64 installer/,
  );
  await assert.rejects(
    () =>
      resolveReleaseTag({
        inputTag: "v0.3.0",
        repo: "owner/repo",
        fetchImpl: fetchRelease(
          release({
            assets: [
              { name: "latest.json" },
              { name: "ConsorsOffice-windows-x64-setup.exe" },
              { name: "ConsorsOffice-linux-x64.deb" },
            ],
          }),
        ),
      }),
    /missing SHA256SUMS\.txt/,
  );
  await assert.rejects(
    () => resolveReleaseTag({ inputTag: "v0.3.0", repo: "owner/repo", fetchImpl: fetchRelease(release({ tag_name: "v0.3.1" })) }),
    /does not match requested/,
  );
});

test("the checksum parser accepts SHA256SUMS lines and rejects malformed, duplicate or path entries", () => {
  const first = sha256("first");
  const second = sha256("second");
  const parsed = parseChecksums(`${first}  ${WINDOWS_ASSET}\n${second}  ${MANIFEST_FILE}\n`);
  assert.equal(parsed.get(WINDOWS_ASSET), first);
  assert.equal(parsed.get(MANIFEST_FILE), second);
  const cases = [
    ["", /empty/],
    ["not-a-hash  file.exe\n", /malformed/],
    [`${"A".repeat(64)}  file.exe\n`, /malformed/],
    [`${first}  dir/file.exe\n`, /malformed/],
    [`${first}  ${WINDOWS_ASSET}\n${first}  ${WINDOWS_ASSET}\n`, /duplicate/],
    [`${first}  file one.exe\n`, /malformed/],
  ];
  for (const [text, pattern] of cases) {
    assert.throws(() => parseChecksums(text), pattern, `expected rejection for ${JSON.stringify(text)}`);
  }
});

test("artifact verification hashes downloaded files and checks the manifest version", async () => {
  const dir = writeArtifacts();
  try {
    const results = await verifyDownloadedArtifacts({ dir, version: "0.3.0", files: [WINDOWS_ASSET] });
    assert.deepEqual(
      results.map((entry) => entry.name),
      [WINDOWS_ASSET, MANIFEST_FILE],
    );
    assert.equal(results[0].sha256, sha256("installer-bytes"));
    assert.equal(results[0].bytes, Buffer.byteLength("installer-bytes"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("artifact verification rejects tampered files, version mismatches, missing sums and unknown names", async () => {
  const tampered = writeArtifacts({ tamper: true });
  try {
    await assert.rejects(
      () => verifyDownloadedArtifacts({ dir: tampered, version: "0.3.0", files: [WINDOWS_ASSET] }),
      /does not match downloaded file/,
    );
  } finally {
    fs.rmSync(tampered, { recursive: true, force: true });
  }

  const wrongVersion = writeArtifacts({ manifestVersion: "0.3.1" });
  try {
    await assert.rejects(
      () => verifyDownloadedArtifacts({ dir: wrongVersion, version: "0.3.0", files: [WINDOWS_ASSET] }),
      /version is '0\.3\.1', expected '0\.3\.0'/,
    );
  } finally {
    fs.rmSync(wrongVersion, { recursive: true, force: true });
  }

  const missingSums = writeArtifacts({ omitSums: true });
  try {
    await assert.rejects(
      () => verifyDownloadedArtifacts({ dir: missingSums, version: "0.3.0", files: [WINDOWS_ASSET] }),
      /SHA256SUMS\.txt was not downloaded/,
    );
  } finally {
    fs.rmSync(missingSums, { recursive: true, force: true });
  }

  const dir = writeArtifacts();
  try {
    await assert.rejects(
      () => verifyDownloadedArtifacts({ dir, version: "0.3.0", files: [LINUX_ASSET] }),
      /has no entry/,
    );
    await assert.rejects(
      () => verifyDownloadedArtifacts({ dir, version: "0.3.0", files: ["../outside"] }),
      /invalid artifact name|has no entry/,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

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
const ARM64_ARCHIVE = "ConsorsOffice-macos-arm64.app.tar.gz";
const X64_ARCHIVE = "ConsorsOffice-macos-x64.app.tar.gz";

function signUpdaterFixture(version, file, message, { privateKey = TEST_KEYS.privateKey, keyId = TEST_KEY_ID } = {}) {
  const digest = crypto.createHash("blake2b512").update(message).digest();
  const signature = crypto.sign(null, digest, privateKey);
  const packet = Buffer.concat([Buffer.from("ED"), keyId, signature]);
  const trustedComment = `timestamp:1700000000\tfile:${file}\tversion:${version}`;
  const globalSignature = crypto.sign(null, Buffer.concat([signature, Buffer.from(trustedComment, "utf8")]), privateKey);
  const text = [
    "untrusted comment: signature from updater key",
    packet.toString("base64"),
    `trusted comment: ${trustedComment}`,
    globalSignature.toString("base64"),
    "",
  ].join("\n");
  return Buffer.from(text).toString("base64");
}

function writeUpdaterFixture({ version = "0.3.0", manifestEdit } = {}) {
  const dir = tempDir();
  const archives = new Map([
    [WINDOWS_ASSET, Buffer.from("windows-installer-bytes")],
    [ARM64_ARCHIVE, Buffer.from("macos-arm64-archive")],
    [X64_ARCHIVE, Buffer.from("macos-x64-archive")],
  ]);
  for (const platform of Object.values(PLATFORMS)) {
    for (const asset of platform.assets) {
      if (asset.signed && !archives.has(asset.name)) archives.set(asset.name, Buffer.from(`${asset.name}-bytes`));
    }
  }
  const signatures = new Map();
  for (const [name, message] of archives) {
    const sig = signUpdaterFixture(version, name, message);
    signatures.set(name, sig);
    fs.writeFileSync(path.join(dir, name), message);
    fs.writeFileSync(path.join(dir, `${name}.sig`), `${sig}\n`);
  }
  const platforms = {};
  for (const platform of Object.values(PLATFORMS)) {
    for (const asset of platform.assets) {
      if (!asset.signed) continue;
      const signature = signatures.get(asset.name);
      for (const key of asset.updater) {
        platforms[key] = { url: `${RELEASE_DOWNLOAD_BASE_URL}/v${version}/${asset.name}`, signature };
      }
    }
  }
  const manifest = {
    version,
    notes: `ConsorsOffice v${version}`,
    pub_date: "2026-12-24T00:00:00.000Z",
    platforms,
  };
  if (manifestEdit) manifestEdit(manifest);
  const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
  fs.writeFileSync(path.join(dir, MANIFEST_FILE), manifestText);
  const lines = [
    ...[...archives.keys()].flatMap((name) => [
      `${sha256(fs.readFileSync(path.join(dir, name)))}  ${name}`,
      `${sha256(fs.readFileSync(path.join(dir, `${name}.sig`)))}  ${name}.sig`,
    ]),
    `${sha256(manifestText)}  ${MANIFEST_FILE}`,
  ];
  fs.writeFileSync(path.join(dir, SUMS_FILE), `${lines.join("\n")}\n`);
  return { dir, archives, signatures };
}

test("the scheduled Windows updater job verifies published minisign signatures and NSIS manifest entries", () => {
  const workflow = read(".github/workflows/release-artifact-smoke.yml");
  const start = workflow.indexOf("  windows-updater-verify:");
  assert.ok(start >= 0, "release-artifact-smoke.yml has the Windows updater job");
  const job = workflow.slice(start, workflow.indexOf("  macos-updater-verify:"));
  assert.match(job, /needs: resolve/);
  assert.match(job, /runs-on: windows-latest/);
  assert.match(job, /timeout-minutes: 20/);
  assert.match(job, /--pattern "\$WINDOWS_ASSET" --pattern "\$WINDOWS_ASSET\.sig"/, "downloads the installer and its signature");
  assert.match(job, /--pattern SHA256SUMS\.txt --pattern latest\.json/);
  assert.match(job, /shell: bash/, "Windows bash steps use the declared shell");
  assert.match(job, /release-artifact-smoke\.mjs verify-updater --dir release-artifacts/);
  assert.match(job, /--version "\$VERSION" --tag "\$TAG"/);
  assert.match(job, /--platform windows-x64/);
  assert.doesNotMatch(job, /continue-on-error/, "a signature or manifest failure fails the job");
  assert.doesNotMatch(job, /\|\|\s*true/, "a signature or manifest failure is never swallowed");
});

test("the scheduled macOS updater job verifies published minisign signatures and manifest entries", () => {
  const workflow = read(".github/workflows/release-artifact-smoke.yml");
  const job = workflow.slice(workflow.indexOf("  macos-updater-verify:"));
  assert.ok(job.length > 0, "release-artifact-smoke.yml has the macOS updater job");
  assert.match(job, /needs: resolve/);
  assert.match(job, /runs-on: macos-15/);
  assert.match(job, /timeout-minutes: 20/);
  for (const pattern of [
    "ConsorsOffice-macos-arm64.app.tar.gz",
    "ConsorsOffice-macos-arm64.app.tar.gz.sig",
    "ConsorsOffice-macos-x64.app.tar.gz",
    "ConsorsOffice-macos-x64.app.tar.gz.sig",
    "SHA256SUMS.txt",
    "latest.json",
  ]) {
    assert.ok(job.includes(`--pattern "${pattern}"`), `downloads ${pattern}`);
  }
  assert.match(job, /release-artifact-smoke\.mjs verify-updater --dir release-artifacts/);
  assert.match(job, /--version "\$VERSION" --tag "\$TAG"/);
  assert.match(job, /--platform macos-arm64 --platform macos-x64/);
  assert.doesNotMatch(job, /continue-on-error/, "a signature or manifest failure fails the job");
});

test("published updater verification checks checksums, manifest fields and minisign signatures", async () => {
  const { dir } = writeUpdaterFixture();
  try {
    const results = await verifyPublishedUpdaterArtifacts({
      dir,
      version: "0.3.0",
      tag: "v0.3.0",
      platformIds: ["macos-arm64", "macos-x64"],
      publicKey: TEST_PUBLIC_KEY,
    });
    const sorted = (values) => [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    assert.deepEqual(
      sorted(results.map((entry) => entry.name)),
      sorted([ARM64_ARCHIVE, `${ARM64_ARCHIVE}.sig`, MANIFEST_FILE, X64_ARCHIVE, `${X64_ARCHIVE}.sig`]),
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("published updater verification rejects tampered packages, signatures and manifest fields", async () => {
  const verify = (dir, overrides = {}) =>
    verifyPublishedUpdaterArtifacts({
      dir,
      version: "0.3.0",
      tag: "v0.3.0",
      platformIds: ["macos-arm64", "macos-x64"],
      publicKey: TEST_PUBLIC_KEY,
      ...overrides,
    });

  const tamperedDigest = writeUpdaterFixture();
  try {
    fs.appendFileSync(path.join(tamperedDigest.dir, ARM64_ARCHIVE), "tampered");
    await assert.rejects(() => verify(tamperedDigest.dir), /does not match downloaded file/);
  } finally {
    fs.rmSync(tamperedDigest.dir, { recursive: true, force: true });
  }

  const tamperedSignature = writeUpdaterFixture();
  try {
    const archive = path.join(tamperedSignature.dir, ARM64_ARCHIVE);
    fs.appendFileSync(archive, "tampered");
    const sumsPath = path.join(tamperedSignature.dir, SUMS_FILE);
    const sums = fs
      .readFileSync(sumsPath, "utf8")
      .replace(`${sha256("macos-arm64-archive")}  ${ARM64_ARCHIVE}`, `${sha256(fs.readFileSync(archive))}  ${ARM64_ARCHIVE}`);
    fs.writeFileSync(sumsPath, sums);
    await assert.rejects(() => verify(tamperedSignature.dir), /signature verification failed/);
  } finally {
    fs.rmSync(tamperedSignature.dir, { recursive: true, force: true });
  }

  const wrongTag = writeUpdaterFixture();
  try {
    await assert.rejects(() => verify(wrongTag.dir, { tag: "v0.3.1", version: "0.3.0" }), /does not match version/);
  } finally {
    fs.rmSync(wrongTag.dir, { recursive: true, force: true });
  }

  const wrongUrl = writeUpdaterFixture({
    manifestEdit: (manifest) => {
      manifest.platforms["darwin-aarch64-app"].url = `${RELEASE_DOWNLOAD_BASE_URL}/v0.3.0/${X64_ARCHIVE}`;
    },
  });
  try {
    await assert.rejects(() => verify(wrongUrl.dir), /platform 'darwin-aarch64-app' url is .*ConsorsOffice-macos-x64/);
  } finally {
    fs.rmSync(wrongUrl.dir, { recursive: true, force: true });
  }

  const missingPlatform = writeUpdaterFixture({
    manifestEdit: (manifest) => {
      delete manifest.platforms["darwin-x86_64"];
    },
  });
  try {
    await assert.rejects(() => verify(missingPlatform.dir), /missing keys: darwin-x86_64/);
  } finally {
    fs.rmSync(missingPlatform.dir, { recursive: true, force: true });
  }

  const wrongSignature = writeUpdaterFixture();
  try {
    const other = crypto.generateKeyPairSync("ed25519");
    const manifestPath = path.join(wrongSignature.dir, MANIFEST_FILE);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    manifest.platforms["darwin-aarch64"].signature = signUpdaterFixture(
      "0.3.0",
      ARM64_ARCHIVE,
      Buffer.from("macos-arm64-archive"),
      { privateKey: other.privateKey, keyId: TEST_KEY_ID },
    );
    const text = `${JSON.stringify(manifest, null, 2)}\n`;
    fs.writeFileSync(manifestPath, text);
    const sumsPath = path.join(wrongSignature.dir, SUMS_FILE);
    const sums = fs.readFileSync(sumsPath, "utf8").split("\n");
    const updated = sums.map((line) => (line.endsWith(`  ${MANIFEST_FILE}`) ? `${sha256(text)}  ${MANIFEST_FILE}` : line));
    fs.writeFileSync(sumsPath, updated.join("\n"));
    await assert.rejects(
      () => verify(wrongSignature.dir),
      /platform 'darwin-aarch64' signature does not match ConsorsOffice-macos-arm64\.app\.tar\.gz\.sig/,
    );
  } finally {
    fs.rmSync(wrongSignature.dir, { recursive: true, force: true });
  }

  const wrongVersion = writeUpdaterFixture({
    manifestEdit: (manifest) => {
      manifest.version = "0.3.1";
    },
  });
  try {
    await assert.rejects(() => verify(wrongVersion.dir), /version is '0\.3\.1', expected '0\.3\.0'/);
  } finally {
    fs.rmSync(wrongVersion.dir, { recursive: true, force: true });
  }
});

test("published Windows updater verification checks the NSIS installer signature and both Windows manifest entries", async () => {
  const { dir, signatures } = writeUpdaterFixture();
  try {
    const results = await verifyPublishedUpdaterArtifacts({
      dir,
      version: "0.3.0",
      tag: "v0.3.0",
      platformIds: ["windows-x64"],
      publicKey: TEST_PUBLIC_KEY,
    });
    const sorted = (values) => [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    assert.deepEqual(
      sorted(results.map((entry) => entry.name)),
      sorted([WINDOWS_ASSET, `${WINDOWS_ASSET}.sig`, MANIFEST_FILE]),
    );
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, MANIFEST_FILE), "utf8"));
    for (const key of ["windows-x86_64", "windows-x86_64-nsis"]) {
      const entry = manifest.platforms[key];
      assert.ok(entry, `${key} entry exists`);
      assert.equal(entry.url, `${RELEASE_DOWNLOAD_BASE_URL}/v0.3.0/${WINDOWS_ASSET}`, `${key} points at the NSIS installer`);
      assert.equal(entry.signature, signatures.get(WINDOWS_ASSET), `${key} carries the installer signature`);
      assert.equal(signedVersion(entry.signature), "0.3.0", `${key} signature targets the release version`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("published Windows updater verification rejects tampered installers, missing signatures and non-NSIS or wrong manifest entries", async () => {
  const verify = (dir, overrides = {}) =>
    verifyPublishedUpdaterArtifacts({
      dir,
      version: "0.3.0",
      tag: "v0.3.0",
      platformIds: ["windows-x64"],
      publicKey: TEST_PUBLIC_KEY,
      ...overrides,
    });

  const tamperedChecksum = writeUpdaterFixture();
  try {
    fs.appendFileSync(path.join(tamperedChecksum.dir, WINDOWS_ASSET), "tampered");
    await assert.rejects(() => verify(tamperedChecksum.dir), /does not match downloaded file/);
  } finally {
    fs.rmSync(tamperedChecksum.dir, { recursive: true, force: true });
  }

  const tamperedSignature = writeUpdaterFixture();
  try {
    const installer = path.join(tamperedSignature.dir, WINDOWS_ASSET);
    fs.appendFileSync(installer, "tampered");
    const sumsPath = path.join(tamperedSignature.dir, SUMS_FILE);
    const sums = fs
      .readFileSync(sumsPath, "utf8")
      .replace(
        `${sha256("windows-installer-bytes")}  ${WINDOWS_ASSET}`,
        `${sha256(fs.readFileSync(installer))}  ${WINDOWS_ASSET}`,
      );
    fs.writeFileSync(sumsPath, sums);
    await assert.rejects(() => verify(tamperedSignature.dir), /signature verification failed/);
  } finally {
    fs.rmSync(tamperedSignature.dir, { recursive: true, force: true });
  }

  const missingSignature = writeUpdaterFixture();
  try {
    fs.rmSync(path.join(missingSignature.dir, `${WINDOWS_ASSET}.sig`));
    await assert.rejects(() => verify(missingSignature.dir), /downloaded artifact is missing/);
  } finally {
    fs.rmSync(missingSignature.dir, { recursive: true, force: true });
  }

  const wrongTag = writeUpdaterFixture();
  try {
    await assert.rejects(() => verify(wrongTag.dir, { tag: "v0.3.1" }), /does not match version/);
  } finally {
    fs.rmSync(wrongTag.dir, { recursive: true, force: true });
  }

  const wrongManifestVersion = writeUpdaterFixture({
    manifestEdit: (manifest) => {
      manifest.version = "0.3.1";
    },
  });
  try {
    await assert.rejects(() => verify(wrongManifestVersion.dir), /version is '0\.3\.1', expected '0\.3\.0'/);
  } finally {
    fs.rmSync(wrongManifestVersion.dir, { recursive: true, force: true });
  }

  for (const key of ["windows-x86_64", "windows-x86_64-nsis"]) {
    const missingEntry = writeUpdaterFixture({
      manifestEdit: (manifest) => {
        delete manifest.platforms[key];
      },
    });
    try {
      await assert.rejects(() => verify(missingEntry.dir), new RegExp(`missing keys: ${key}`));
    } finally {
      fs.rmSync(missingEntry.dir, { recursive: true, force: true });
    }
  }

  const msiUrl = writeUpdaterFixture({
    manifestEdit: (manifest) => {
      manifest.platforms["windows-x86_64"].url = `${RELEASE_DOWNLOAD_BASE_URL}/v0.3.0/ConsorsOffice-windows-x64.msi`;
    },
  });
  try {
    await assert.rejects(
      () => verify(msiUrl.dir),
      /platform 'windows-x86_64' url is .*ConsorsOffice-windows-x64\.msi.*expected .*ConsorsOffice-windows-x64-setup\.exe/,
    );
  } finally {
    fs.rmSync(msiUrl.dir, { recursive: true, force: true });
  }

  const wrongSignedVersion = writeUpdaterFixture({
    manifestEdit: (manifest) => {
      manifest.platforms["windows-x86_64-nsis"].signature = signUpdaterFixture(
        "0.2.9",
        WINDOWS_ASSET,
        Buffer.from("windows-installer-bytes"),
      );
    },
  });
  try {
    await assert.rejects(
      () => verify(wrongSignedVersion.dir),
      /platform 'windows-x86_64-nsis' signature targets '0\.2\.9', expected '0\.3\.0'/,
    );
  } finally {
    fs.rmSync(wrongSignedVersion.dir, { recursive: true, force: true });
  }

  const mismatchedSignature = writeUpdaterFixture();
  try {
    const other = crypto.generateKeyPairSync("ed25519");
    const manifestPath = path.join(mismatchedSignature.dir, MANIFEST_FILE);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    manifest.platforms["windows-x86_64"].signature = signUpdaterFixture(
      "0.3.0",
      WINDOWS_ASSET,
      Buffer.from("windows-installer-bytes"),
      { privateKey: other.privateKey, keyId: TEST_KEY_ID },
    );
    const text = `${JSON.stringify(manifest, null, 2)}\n`;
    fs.writeFileSync(manifestPath, text);
    const sumsPath = path.join(mismatchedSignature.dir, SUMS_FILE);
    const sums = fs.readFileSync(sumsPath, "utf8").split("\n");
    const updated = sums.map((line) => (line.endsWith(`  ${MANIFEST_FILE}`) ? `${sha256(text)}  ${MANIFEST_FILE}` : line));
    fs.writeFileSync(sumsPath, updated.join("\n"));
    await assert.rejects(
      () => verify(mismatchedSignature.dir),
      /platform 'windows-x86_64' signature does not match ConsorsOffice-windows-x64-setup\.exe\.sig/,
    );
  } finally {
    fs.rmSync(mismatchedSignature.dir, { recursive: true, force: true });
  }
});

test("the Windows installer lifecycle smoke accepts an expected version for versionless release asset names", () => {
  const script = read("scripts/smoke-windows-installer.ps1");
  assert.match(script, /\[string\]\$ExpectedVersion = ""/);
  assert.match(script, /if \(-not \[string\]::IsNullOrWhiteSpace\(\$ExpectedVersion\)\)/);
  assert.match(script, /\$expectedVersion = \$ExpectedVersion\.Trim\(\)/);
  assert.match(script, /Assert-True \(\$displayVersion -eq \$expectedVersion\)/);
  assert.match(script, /\$expectedVersion = \$Matches\[1\]/, "the build-time filename version check stays");

  const workflow = read(".github/workflows/release-artifact-smoke.yml");
  assert.match(workflow, /-ExpectedVersion \$env:VERSION/);
});

test("the Windows updater gate decision is recorded as PD-702 with its test weights", () => {
  const policy = read("docs/policy-decisions.md");
  assert.match(policy, /## PD-702: /);
  assert.match(policy, /windows-updater-verify/);
  assert.match(policy, /windows-x86_64-nsis/);
  assert.match(policy, /빌드 provenance 증명/);
  assert.match(policy, /\.github\/workflows\/release-artifact-smoke\.yml/);
  const weights = JSON.parse(read("scripts/node-test-weights.json"));
  for (const file of ["test-release-artifact-smoke.mjs", "test-release-assets.mjs", "test-windows-ci.mjs"]) {
    assert.ok(Number.isInteger(weights[file]) && weights[file] >= 1, `${file} is weighted`);
  }
});

test("the release artifact smoke decision is recorded as PD-680 with its test weight", () => {
  const policy = read("docs/policy-decisions.md");
  assert.match(policy, /## PD-680: /);
  assert.match(policy, /\.github\/workflows\/release-artifact-smoke\.yml/);
  assert.match(policy, /scripts\/release-artifact-smoke\.mjs/);
  const weights = JSON.parse(read("scripts/node-test-weights.json"));
  assert.ok(
    Number.isInteger(weights["test-release-artifact-smoke.mjs"]) && weights["test-release-artifact-smoke.mjs"] >= 1,
  );
});

test("the scheduled Linux updater job verifies published minisign signatures and manifest entries", () => {
  const workflow = read(".github/workflows/release-artifact-smoke.yml");
  const start = workflow.indexOf("  linux-updater-verify:");
  assert.ok(start >= 0, "release-artifact-smoke.yml has the Linux updater job");
  const job = workflow.slice(start, workflow.indexOf("  windows-updater-verify:"));
  assert.match(job, /needs: resolve/);
  assert.match(job, /runs-on: ubuntu-22\.04/);
  assert.match(job, /timeout-minutes: 20/);
  for (const pattern of [
    "ConsorsOffice-linux-x64.AppImage",
    "ConsorsOffice-linux-x64.AppImage.sig",
    "ConsorsOffice-linux-x64.deb",
    "ConsorsOffice-linux-x64.deb.sig",
    "ConsorsOffice-linux-x64.rpm",
    "ConsorsOffice-linux-x64.rpm.sig",
    "ConsorsOffice-linux-arm64.deb",
    "ConsorsOffice-linux-arm64.deb.sig",
    "SHA256SUMS.txt",
    "latest.json",
  ]) {
    assert.ok(job.includes(`--pattern "${pattern}"`), `downloads ${pattern}`);
  }
  assert.match(job, /release-artifact-smoke\.mjs verify-updater --dir release-artifacts/);
  assert.match(job, /--version "\$VERSION" --tag "\$TAG"/);
  assert.match(job, /--platform linux-x64 --platform linux-arm64/);
  assert.doesNotMatch(job, /continue-on-error/, "a signature or manifest failure fails the job");
  assert.doesNotMatch(job, /\|\|\s*true/, "a signature or manifest failure is never swallowed");
});

test("published Linux updater verification checks every Linux package signature and rejects tampering", async () => {
  const { dir } = writeUpdaterFixture();
  const linuxAssets = [
    "ConsorsOffice-linux-x64.AppImage",
    "ConsorsOffice-linux-x64.deb",
    "ConsorsOffice-linux-x64.rpm",
    "ConsorsOffice-linux-arm64.deb",
  ];
  try {
    const results = await verifyPublishedUpdaterArtifacts({
      dir,
      version: "0.3.0",
      tag: "v0.3.0",
      platformIds: ["linux-x64", "linux-arm64"],
      publicKey: TEST_PUBLIC_KEY,
    });
    const sorted = (values) => [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    assert.deepEqual(
      sorted(results.map((entry) => entry.name)),
      sorted([...linuxAssets.flatMap((name) => [name, `${name}.sig`]), MANIFEST_FILE]),
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  const tampered = writeUpdaterFixture();
  try {
    const appimage = path.join(tampered.dir, linuxAssets[0]);
    fs.appendFileSync(appimage, "tampered");
    const sumsPath = path.join(tampered.dir, SUMS_FILE);
    const sums = fs
      .readFileSync(sumsPath, "utf8")
      .replace(
        `${sha256(`${linuxAssets[0]}-bytes`)}  ${linuxAssets[0]}`,
        `${sha256(fs.readFileSync(appimage))}  ${linuxAssets[0]}`,
      );
    fs.writeFileSync(sumsPath, sums);
    await assert.rejects(
      () =>
        verifyPublishedUpdaterArtifacts({
          dir: tampered.dir,
          version: "0.3.0",
          tag: "v0.3.0",
          platformIds: ["linux-x64", "linux-arm64"],
          publicKey: TEST_PUBLIC_KEY,
        }),
      /signature verification failed/,
    );
  } finally {
    fs.rmSync(tampered.dir, { recursive: true, force: true });
  }

  const missingSignature = writeUpdaterFixture();
  try {
    fs.rmSync(path.join(missingSignature.dir, `${linuxAssets[3]}.sig`));
    await assert.rejects(
      () =>
        verifyPublishedUpdaterArtifacts({
          dir: missingSignature.dir,
          version: "0.3.0",
          tag: "v0.3.0",
          platformIds: ["linux-x64", "linux-arm64"],
          publicKey: TEST_PUBLIC_KEY,
        }),
      /downloaded artifact is missing/,
    );
  } finally {
    fs.rmSync(missingSignature.dir, { recursive: true, force: true });
  }

  const wrongUrl = writeUpdaterFixture({
    manifestEdit: (manifest) => {
      manifest.platforms["linux-x86_64-appimage"].url = `${RELEASE_DOWNLOAD_BASE_URL}/v0.3.0/${linuxAssets[1]}`;
    },
  });
  try {
    await assert.rejects(
      () =>
        verifyPublishedUpdaterArtifacts({
          dir: wrongUrl.dir,
          version: "0.3.0",
          tag: "v0.3.0",
          platformIds: ["linux-x64", "linux-arm64"],
          publicKey: TEST_PUBLIC_KEY,
        }),
      /platform 'linux-x86_64-appimage' url is .*ConsorsOffice-linux-x64\.deb.*expected .*ConsorsOffice-linux-x64\.AppImage/,
    );
  } finally {
    fs.rmSync(wrongUrl.dir, { recursive: true, force: true });
  }
});

test("CLI arg parser accepts empty optional --event-tag and --input-tag on scheduled runs and rejects omitted values", () => {
  const parsed = parseCliArgs([
    "--event-tag",
    "",
    "--input-tag",
    "",
    "--repo",
    "owner/repo",
    "--github-output",
    "/tmp/out",
  ]);
  assert.deepEqual(parsed, {
    files: [],
    platforms: [],
    "event-tag": "",
    "input-tag": "",
    repo: "owner/repo",
    "github-output": "/tmp/out",
  });

  for (const bad of [
    ["--event-tag"],
    ["--event-tag", "--repo", "owner/repo"],
    ["--input-tag", "--repo", "owner/repo"],
    ["--repo", ""],
    ["--tag", ""],
    ["--file", ""],
  ]) {
    assert.throws(() => parseCliArgs(bad), /requires a value/, `expected rejection for ${JSON.stringify(bad)}`);
  }

  const cli = spawnSync(
    process.execPath,
    [
      path.join(REPO, "scripts/release-artifact-smoke.mjs"),
      "resolve",
      "--event-tag",
      "",
      "--input-tag",
      "",
      "--repo",
      "invalid-repo-no-slash",
    ],
    { encoding: "utf8", timeout: 15_000 },
  );
  assert.equal(cli.status, 1);
  assert.match(cli.stderr, /invalid repository/, "empty optional tags must pass CLI parsing into resolveReleaseTag");
});
