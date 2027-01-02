import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  DESKTOP_EXECUTABLE_MAX_BYTES,
  DESKTOP_EXECUTABLE_NOLTO_MAX_BYTES,
  RELEASE_ASSET_CEILINGS,
  checkFileSize,
  checkReleaseDir,
  maxBytesForReleaseAsset,
  runCli,
} from "./check-bundle-size.mjs";
import { expectedReleaseAssetNames } from "./post-release-check.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("every expected GitHub Release asset has an explicit fail-closed size ceiling", () => {
  for (const assetName of expectedReleaseAssetNames()) {
    const ceiling = maxBytesForReleaseAsset(assetName);
    assert.ok(Number.isSafeInteger(ceiling) && ceiling > 0, `${assetName} has positive ceiling`);
  }
  assert.equal(DESKTOP_EXECUTABLE_MAX_BYTES, 100 * 1024 * 1024);
  assert.equal(DESKTOP_EXECUTABLE_NOLTO_MAX_BYTES, 128 * 1024 * 1024);
  assert.equal(maxBytesForReleaseAsset("ConsorsOffice-macos-arm64.dmg"), RELEASE_ASSET_CEILINGS.dmg);
  assert.equal(maxBytesForReleaseAsset("ConsorsOffice-macos-arm64.dmg", { nolto: true }), RELEASE_ASSET_CEILINGS.dmgNoLto);
  assert.equal(maxBytesForReleaseAsset("ConsorsOffice-macos-arm64.app.tar.gz"), RELEASE_ASSET_CEILINGS.appTarGz);
  assert.equal(maxBytesForReleaseAsset("ConsorsOffice-windows-x64-setup.exe"), RELEASE_ASSET_CEILINGS.nsisSetupExe);
  assert.equal(maxBytesForReleaseAsset("ConsorsOffice-linux-x64.AppImage"), RELEASE_ASSET_CEILINGS.appImage);
  assert.equal(maxBytesForReleaseAsset("ConsorsOffice-linux-x64.deb"), RELEASE_ASSET_CEILINGS.deb);
  assert.equal(maxBytesForReleaseAsset("ConsorsOffice-linux-x64.rpm"), RELEASE_ASSET_CEILINGS.rpm);
  assert.equal(maxBytesForReleaseAsset("ConsorsOffice-linux-x64.deb.sig"), RELEASE_ASSET_CEILINGS.signature);
  assert.equal(maxBytesForReleaseAsset("latest.json"), RELEASE_ASSET_CEILINGS.metadata);
  assert.equal(maxBytesForReleaseAsset("SHA256SUMS.txt"), RELEASE_ASSET_CEILINGS.metadata);

  assert.throws(() => maxBytesForReleaseAsset("unknown-artifact.zip"), /no size ceiling defined/);
  assert.throws(() => maxBytesForReleaseAsset(""), /release asset name is empty/);
});

test("checkFileSize and checkReleaseDir pass within bounds and fail closed on missing, empty, or oversized files", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bundle-size-test-"));
  try {
    const okBin = path.join(dir, "ConsorsOffice");
    fs.writeFileSync(okBin, Buffer.alloc(4096, 1));
    const res = checkFileSize({ filePath: okBin, maxBytes: 8192, minBytes: 1024, label: "test-bin" });
    assert.equal(res.bytes, 4096);
    assert.equal(res.headroomBytes, 4096);

    assert.throws(
      () => checkFileSize({ filePath: okBin, maxBytes: 2048, minBytes: 1024, label: "test-bin" }),
      /exceeds size ceiling/,
    );
    assert.throws(
      () => checkFileSize({ filePath: okBin, maxBytes: 8192, minBytes: 8000, label: "test-bin" }),
      /below minimum floor/,
    );
    assert.throws(
      () => checkFileSize({ filePath: path.join(dir, "missing"), maxBytes: 8192 }),
      /does not exist/,
    );

    const staged = path.join(dir, "dist");
    fs.mkdirSync(staged);
    fs.writeFileSync(path.join(staged, "ConsorsOffice-linux-x64.deb"), Buffer.alloc(2048, 2));
    fs.writeFileSync(path.join(staged, "ConsorsOffice-linux-x64.deb.sig"), "sig-bytes\n");
    const checked = checkReleaseDir(staged);
    assert.equal(checked.length, 2);

    const logs = [];
    runCli(["--kind", "release-dir", staged], { log: (m) => logs.push(m) });
    assert.equal(logs.length, 2);
    assert.match(logs[0], /Size check passed:/);

    fs.writeFileSync(path.join(staged, "ConsorsOffice-linux-x64.deb.sig"), Buffer.alloc(RELEASE_ASSET_CEILINGS.signature + 1, 3));
    assert.throws(() => checkReleaseDir(staged), /exceeds size ceiling/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("size-probe, ci-full, and release workflows wire scripts/check-bundle-size.mjs across macOS, Linux, and Windows", () => {
  const sizeProbe = fs.readFileSync(path.join(REPO, ".github/workflows/size-probe.yml"), "utf8");
  assert.match(sizeProbe, /^  probe-macos:\s*$/m, "size-probe.yml includes macOS arm64 probe");
  assert.match(sizeProbe, /^  probe-linux:\s*$/m, "size-probe.yml includes Linux x64 probe");
  assert.match(sizeProbe, /^  probe-windows:\s*$/m, "size-probe.yml includes Windows x64 probe");
  assert.equal(
    (sizeProbe.match(/node scripts\/check-bundle-size\.mjs --kind desktop-bin\b/g) ?? []).length,
    3,
    "all three size-probe OS jobs enforce the desktop binary ceiling via check-bundle-size.mjs",
  );

  const ciFull = fs.readFileSync(path.join(REPO, ".github/workflows/ci-full.yml"), "utf8");
  assert.equal(
    (ciFull.match(/node scripts\/check-bundle-size\.mjs --kind desktop-bin-nolto\b/g) ?? []).length,
    3,
    "ci-full.yml enforces non-LTO desktop binary ceiling on macOS, Linux, and Windows",
  );
  assert.ok(
    (ciFull.match(/node scripts\/check-bundle-size\.mjs --kind release-asset\b/g) ?? []).length >= 3,
    "ci-full.yml enforces packaged installer ceilings across all three OSes",
  );

  const release = fs.readFileSync(path.join(REPO, ".github/workflows/release.yml"), "utf8");
  assert.equal(
    (release.match(/node scripts\/check-bundle-size\.mjs --kind desktop-bin\b/g) ?? []).length,
    3,
    "release.yml enforces strict 100 MiB desktop binary ceiling on macOS, Windows, and Linux",
  );
  assert.equal(
    (release.match(/node scripts\/check-bundle-size\.mjs --kind release-dir dist\b/g) ?? []).length,
    3,
    "release.yml enforces staged release artifact ceilings before upload on macOS, Windows, and Linux",
  );
});
