import assert from "node:assert/strict";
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
  parseReleaseTag,
  resolveReleaseTag,
  verifyDownloadedArtifacts,
} from "./release-artifact-smoke.mjs";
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
  for (const invalid of ["", "v0.3", "v0.3.0.1", "v01.2.3", "v0.3.0/../x", "release-1", null]) {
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
