import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  MANIFEST_FILE,
  PLATFORMS,
  RELEASE_DOWNLOAD_BASE_URL,
  SUMS_FILE,
  releaseFileNames,
} from "./release-assets.mjs";
import { TransientVerificationError, expectedReleaseAssetNames } from "./post-release-check.mjs";
import { evaluateLatestState, findExpectedLatestRelease, parseSemverTag, runLatestGuard } from "./latest-guard.mjs";

function makeSig(version) {
  const comment = `trusted comment: timestamp:1700000000\tfile:app\tversion:${version}`;
  return Buffer.from(`untrusted comment: sig\nRWQ=\n${comment}\nAAAA\n`, "utf8").toString("base64");
}

function makeManifest(version) {
  const sig = makeSig(version);
  const platforms = {};
  for (const platform of Object.values(PLATFORMS)) {
    for (const asset of platform.assets) {
      if (!asset.signed) continue;
      for (const key of asset.updater) {
        platforms[key] = { url: `${RELEASE_DOWNLOAD_BASE_URL}/v${version}/${asset.name}`, signature: sig };
      }
    }
  }
  return JSON.stringify({ version, notes: `ConsorsOffice v${version}`, pub_date: "2026-11-26T00:00:00Z", platforms });
}

function makeSums(manifestText) {
  const manifestHash = crypto.createHash("sha256").update(manifestText, "utf8").digest("hex");
  return `${releaseFileNames().map((n) => `${n === MANIFEST_FILE ? manifestHash : "c".repeat(64)}  ${n}`).join("\n")}\n`;
}

function makeRelease(tag, { draft = false, prerelease = false } = {}) {
  return {
    tag_name: tag,
    draft,
    prerelease,
    assets: expectedReleaseAssetNames().map((name, idx) => ({
      name,
      state: "uploaded",
      size: 2048 + idx,
      url: `https://api.github.com/repos/AquilaXk/ConsorsOffice/releases/assets/${idx + 1}`,
    })),
  };
}

test("findExpectedLatestRelease ignores drafts and prereleases and sorts semver numerically", () => {
  const picked = findExpectedLatestRelease([
    makeRelease("v0.2.9"),
    makeRelease("v0.2.10"),
    makeRelease("v0.3.0", { draft: true }),
    makeRelease("v0.3.0-rc.1", { prerelease: true }),
  ]);
  assert.equal(picked.tag_name, "v0.2.10");
});

test("evaluateLatestState passes when /releases/latest matches highest published semver and assets", () => {
  const latest = makeRelease("v0.2.10");
  const releases = [makeRelease("v0.2.9"), latest, makeRelease("v0.3.0", { draft: true })];
  const manifestText = makeManifest("0.2.10");
  const res = evaluateLatestState({
    releases,
    latestRelease: latest,
    manifestText,
    sumsText: makeSums(manifestText),
  });
  assert.equal(res.expectedTag, "v0.2.10");
  assert.equal(res.verification.assetCount, 18);
});

test("evaluateLatestState fails when /releases/latest lags behind a newer published stable release", () => {
  const older = makeRelease("v0.2.2");
  const newer = makeRelease("v0.2.3");
  const manifestText = makeManifest("0.2.2");
  assert.throws(
    () =>
      evaluateLatestState({
        releases: [older, newer],
        latestRelease: older,
        manifestText,
        sumsText: makeSums(manifestText),
      }),
    (err) =>
      err instanceof TransientVerificationError &&
      /points to 'v0\.2\.2', expected highest published stable release 'v0\.2\.3'/.test(err.message),
  );
});

test("runLatestGuard paginates releases and verifies assets without modifying state", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "latest-guard-test-"));
  const summaryFile = path.join(tmpDir, "summary.md");
  try {
    const older = makeRelease("v0.2.2");
    const latest = makeRelease("v0.2.3");
    const manifest = makeManifest("0.2.3");
    const sums = makeSums(manifest);

    const mockFetch = async (url, init = {}) => {
      if (init.method && init.method !== "GET") throw new Error(`unexpected mutating method ${init.method}`);
      if (url.endsWith("/releases?per_page=100")) {
        return new Response(JSON.stringify([older]), {
          status: 200,
          headers: { link: '<https://api.github.com/repos/AquilaXk/ConsorsOffice/releases?per_page=100&page=2>; rel="next"' },
        });
      }
      if (url.endsWith("/releases?per_page=100&page=2")) {
        return new Response(JSON.stringify([latest]), { status: 200 });
      }
      if (url.endsWith("/releases/latest")) return new Response(JSON.stringify(latest), { status: 200 });
      if (url.includes("/releases/assets/")) {
        const idx = Number(url.split("/").pop()) - 1;
        const name = latest.assets[idx].name;
        if (name === MANIFEST_FILE) return new Response(manifest, { status: 200 });
        if (name === SUMS_FILE) return new Response(sums, { status: 200 });
      }
      return new Response("not found", { status: 404 });
    };

    const res = await runLatestGuard({
      repo: "AquilaXk/ConsorsOffice",
      token: "tok",
      summaryPath: summaryFile,
      fetchImpl: mockFetch,
    });
    assert.equal(res.expectedTag, "v0.2.3");
    assert.match(fs.readFileSync(summaryFile, "utf8"), /Latest Release Guard \(v0\.2\.3\)/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("runLatestGuard retries TransientVerificationError when /releases/latest lags or returns 404/503", async () => {
  const older = makeRelease("v0.2.2");
  const latest = makeRelease("v0.2.3");
  const manifest = makeManifest("0.2.3");
  const sums = makeSums(manifest);

  let lagCalls = 0;
  const lagSleeps = [];
  const lagRes = await runLatestGuard({
    repo: "AquilaXk/ConsorsOffice",
    token: "tok",
    summaryPath: "",
    retryDelayMs: 25,
    sleepImpl: async (ms) => {
      lagSleeps.push(ms);
    },
    fetchImpl: async (url) => {
      if (url.endsWith("/releases?per_page=100")) {
        return new Response(JSON.stringify([older, latest]), { status: 200 });
      }
      if (url.endsWith("/releases/latest")) {
        lagCalls += 1;
        return new Response(JSON.stringify(lagCalls === 1 ? older : latest), { status: 200 });
      }
      if (url.includes("/releases/assets/")) {
        const idx = Number(url.split("/").pop()) - 1;
        const name = latest.assets[idx].name;
        if (name === MANIFEST_FILE) return new Response(manifest, { status: 200 });
        if (name === SUMS_FILE) return new Response(sums, { status: 200 });
      }
      return new Response("not found", { status: 404 });
    },
  });
  assert.equal(lagRes.expectedTag, "v0.2.3");
  assert.equal(lagCalls, 2);
  assert.deepEqual(lagSleeps, [25]);

  let apiCalls = 0;
  const apiSleeps = [];
  const apiRes = await runLatestGuard({
    repo: "AquilaXk/ConsorsOffice",
    token: "tok",
    summaryPath: "",
    maxAttempts: 4,
    retryDelayMs: 10,
    sleepImpl: async (ms) => {
      apiSleeps.push(ms);
    },
    fetchImpl: async (url) => {
      if (url.endsWith("/releases?per_page=100")) {
        return new Response(JSON.stringify([latest]), { status: 200 });
      }
      if (url.endsWith("/releases/latest")) {
        apiCalls += 1;
        if (apiCalls === 1) return new Response("Not Found", { status: 404 });
        if (apiCalls === 2) return new Response("Service Unavailable", { status: 503 });
        return new Response(JSON.stringify(latest), { status: 200 });
      }
      if (url.includes("/releases/assets/")) {
        const idx = Number(url.split("/").pop()) - 1;
        const name = latest.assets[idx].name;
        if (name === MANIFEST_FILE) return new Response(manifest, { status: 200 });
        if (name === SUMS_FILE) return new Response(sums, { status: 200 });
      }
      return new Response("not found", { status: 404 });
    },
  });
  assert.equal(apiRes.expectedTag, "v0.2.3");
  assert.equal(apiCalls, 3);
  assert.deepEqual(apiSleeps, [10, 20]);

  let listLagCalls = 0;
  const listLagSleeps = [];
  const listLagRes = await runLatestGuard({
    repo: "AquilaXk/ConsorsOffice",
    token: "tok",
    summaryPath: "",
    maxAttempts: 3,
    retryDelayMs: 20,
    sleepImpl: async (ms) => {
      listLagSleeps.push(ms);
    },
    fetchImpl: async (url) => {
      if (url.endsWith("/releases?per_page=100")) {
        listLagCalls += 1;
        return new Response(JSON.stringify(listLagCalls === 1 ? [] : [latest]), { status: 200 });
      }
      if (url.endsWith("/releases/latest")) {
        return new Response(JSON.stringify(latest), { status: 200 });
      }
      if (url.includes("/releases/assets/")) {
        const idx = Number(url.split("/").pop()) - 1;
        const name = latest.assets[idx].name;
        if (name === MANIFEST_FILE) return new Response(manifest, { status: 200 });
        if (name === SUMS_FILE) return new Response(sums, { status: 200 });
      }
      return new Response("not found", { status: 404 });
    },
  });
  assert.equal(listLagRes.expectedTag, "v0.2.3");
  assert.equal(listLagCalls, 2);
  assert.deepEqual(listLagSleeps, [20]);
});

test("runLatestGuard fails closed after exhausting retries on persistent lag and does not retry non-transient errors", async () => {
  const older = makeRelease("v0.2.2");
  const latest = makeRelease("v0.2.3");

  let persistentCalls = 0;
  const persistentSleeps = [];
  await assert.rejects(
    () =>
      runLatestGuard({
        repo: "AquilaXk/ConsorsOffice",
        token: "tok",
        summaryPath: "",
        maxAttempts: 3,
        retryDelayMs: 15,
        sleepImpl: async (ms) => {
          persistentSleeps.push(ms);
        },
        fetchImpl: async (url) => {
          if (url.endsWith("/releases?per_page=100")) {
            return new Response(JSON.stringify([older, latest]), { status: 200 });
          }
          if (url.endsWith("/releases/latest")) {
            persistentCalls += 1;
            return new Response(JSON.stringify(older), { status: 200 });
          }
          return new Response("unexpected", { status: 404 });
        },
      }),
    /points to 'v0\.2\.2', expected highest published stable release 'v0\.2\.3'/,
  );
  assert.equal(persistentCalls, 3);
  assert.deepEqual(persistentSleeps, [15, 30]);

  let forbiddenCalls = 0;
  const forbiddenSleeps = [];
  await assert.rejects(
    () =>
      runLatestGuard({
        repo: "AquilaXk/ConsorsOffice",
        token: "tok",
        summaryPath: "",
        maxAttempts: 3,
        retryDelayMs: 15,
        sleepImpl: async (ms) => {
          forbiddenSleeps.push(ms);
        },
        fetchImpl: async (url) => {
          if (url.endsWith("/releases?per_page=100")) {
            return new Response(JSON.stringify([latest]), { status: 200 });
          }
          if (url.endsWith("/releases/latest")) {
            forbiddenCalls += 1;
            return new Response("Forbidden", { status: 403 });
          }
          return new Response("unexpected", { status: 404 });
        },
      }),
    /failed \(403\)/,
  );
  assert.equal(forbiddenCalls, 1);
  assert.deepEqual(forbiddenSleeps, []);

  let nonSemverCalls = 0;
  const nonSemverSleeps = [];
  await assert.rejects(
    () =>
      runLatestGuard({
        repo: "AquilaXk/ConsorsOffice",
        token: "tok",
        summaryPath: "",
        maxAttempts: 3,
        retryDelayMs: 15,
        sleepImpl: async (ms) => {
          nonSemverSleeps.push(ms);
        },
        fetchImpl: async (url) => {
          if (url.endsWith("/releases?per_page=100")) {
            return new Response(JSON.stringify([older]), { status: 200 });
          }
          if (url.endsWith("/releases/latest")) {
            nonSemverCalls += 1;
            return new Response(JSON.stringify(makeRelease("v0.2.3-rc.1")), { status: 200 });
          }
          return new Response("unexpected", { status: 404 });
        },
      }),
    /not a stable semver tag/,
  );
  assert.equal(nonSemverCalls, 1);
  assert.deepEqual(nonSemverSleeps, []);

  const starterAssetRelease = makeRelease("v0.2.3");
  starterAssetRelease.assets[0].state = "starter";
  let assetFetchCalled = false;
  await assert.rejects(
    () =>
      runLatestGuard({
        repo: "AquilaXk/ConsorsOffice",
        token: "tok",
        summaryPath: "",
        maxAttempts: 3,
        retryDelayMs: 0,
        fetchImpl: async (url) => {
          if (url.endsWith("/releases?per_page=100")) return new Response(JSON.stringify([latest]), { status: 200 });
          if (url.endsWith("/releases/latest")) return new Response(JSON.stringify(starterAssetRelease), { status: 200 });
          assetFetchCalled = true;
          return new Response("unexpected", { status: 404 });
        },
      }),
    /incomplete \(state=starter\)/,
  );
  assert.equal(assetFetchCalled, false);
});

test("latest-guard CLI escapes %, CR, and LF in ::error:: output", () => {
  const scriptPath = fileURLToPath(new URL("./latest-guard.mjs", import.meta.url));
  const res = spawnSync(process.execPath, [scriptPath], {
    encoding: "utf8",
    env: {
      ...process.env,
      GITHUB_REPOSITORY: "AquilaXk/bad%repo\r\n::warning::injected",
    },
  });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /^::error::invalid repository 'AquilaXk\/bad%25repo%0D%0A::warning::injected'\r?\n$/);
});

const LEGACY_DOWNLOAD_BASE_URL = "https://github.com/AquilaXk/easyoffice/releases/download";

function toLegacyName(name) {
  return name.startsWith("ConsorsOffice-") ? `EasyOffice-${name.slice("ConsorsOffice-".length)}` : name;
}

function makeLegacyManifest(version) {
  const sig = makeSig(version);
  const platforms = {};
  for (const platform of Object.values(PLATFORMS)) {
    for (const asset of platform.assets) {
      if (!asset.signed) continue;
      for (const key of asset.updater) {
        platforms[key] = {
          url: `${LEGACY_DOWNLOAD_BASE_URL}/v${version}/${toLegacyName(asset.name)}`,
          signature: sig,
        };
      }
    }
  }
  return JSON.stringify({ version, notes: `EasyOffice v${version}`, pub_date: "2026-11-22T08:55:04.595Z", platforms });
}

function makeLegacySums(manifestText) {
  const manifestHash = crypto.createHash("sha256").update(manifestText, "utf8").digest("hex");
  return `${releaseFileNames()
    .map(toLegacyName)
    .map((n) => `${n === MANIFEST_FILE ? manifestHash : "c".repeat(64)}  ${n}`)
    .join("\n")}\n`;
}

function makeLegacyRelease(tag) {
  return {
    tag_name: tag,
    draft: false,
    prerelease: false,
    assets: expectedReleaseAssetNames()
      .map(toLegacyName)
      .map((name, idx) => ({
        name,
        state: "uploaded",
        size: 2048 + idx,
        url: `https://api.github.com/repos/AquilaXk/ConsorsOffice/releases/assets/${idx + 1}`,
      })),
  };
}

test("evaluateLatestState and runLatestGuard accept immutable legacy EasyOffice-* assets for <= v0.2.x (PD-283, PD-486)", async () => {
  const legacyLatest = makeLegacyRelease("v0.2.3");
  const manifestText = makeLegacyManifest("0.2.3");
  const sumsText = makeLegacySums(manifestText);
  const evaluated = evaluateLatestState({
    releases: [makeLegacyRelease("v0.2.2"), legacyLatest],
    latestRelease: legacyLatest,
    manifestText,
    sumsText,
  });
  assert.equal(evaluated.expectedTag, "v0.2.3");
  assert.equal(evaluated.verification.assetCount, 18);
  assert.equal(evaluated.verification.brand, "EasyOffice");

  const runRes = await runLatestGuard({
    repo: "AquilaXk/ConsorsOffice",
    token: "tok",
    summaryPath: "",
    fetchImpl: async (url) => {
      if (url.endsWith("/releases?per_page=100")) return new Response(JSON.stringify([legacyLatest]), { status: 200 });
      if (url.endsWith("/releases/latest")) return new Response(JSON.stringify(legacyLatest), { status: 200 });
      if (url.includes("/releases/assets/")) {
        const idx = Number(url.split("/").pop()) - 1;
        const name = legacyLatest.assets[idx].name;
        if (name === MANIFEST_FILE) return new Response(manifestText, { status: 200 });
        if (name === SUMS_FILE) return new Response(sumsText, { status: 200 });
      }
      return new Response("not found", { status: 404 });
    },
  });
  assert.equal(runRes.expectedTag, "v0.2.3");
  assert.equal(runRes.verification.brand, "EasyOffice");
});

test("evaluateLatestState fails closed on mixed EasyOffice/ConsorsOffice assets, mismatched manifest/checksums, and legacy assets on >= v0.3.0", () => {
  // 1) Mixed prefixes inside v0.2.3 release assets
  const mixed = makeLegacyRelease("v0.2.3");
  mixed.assets[0].name = "ConsorsOffice-linux-arm64.deb";
  const legacyManifest = makeLegacyManifest("0.2.3");
  assert.throws(
    () =>
      evaluateLatestState({
        releases: [mixed],
        latestRelease: mixed,
        manifestText: legacyManifest,
        sumsText: makeLegacySums(legacyManifest),
      }),
    /mixes ConsorsOffice-\* and EasyOffice-\*/,
  );

  // 2) Legacy EasyOffice-* release paired with ConsorsOffice manifest URLs
  const legacy = makeLegacyRelease("v0.2.3");
  const currentManifest = makeManifest("0.2.3");
  assert.throws(
    () =>
      evaluateLatestState({
        releases: [legacy],
        latestRelease: legacy,
        manifestText: currentManifest,
        sumsText: makeLegacySums(currentManifest),
      }),
    /url is/,
  );

  // 3) Legacy EasyOffice-* release paired with ConsorsOffice SHA256SUMS entries
  assert.throws(
    () =>
      evaluateLatestState({
        releases: [legacy],
        latestRelease: legacy,
        manifestText: legacyManifest,
        sumsText: makeSums(legacyManifest),
      }),
    /SHA256SUMS\.txt does not match expected release files/,
  );

  // 4) >= v0.3.0 strictly requires ConsorsOffice-* and rejects EasyOffice-*
  for (const tag of ["v0.3.0", "v1.0.0"]) {
    const ver = tag.slice(1);
    const badLegacy = makeLegacyRelease(tag);
    const badManifest = makeLegacyManifest(ver);
    assert.throws(
      () =>
        evaluateLatestState({
          releases: [badLegacy],
          latestRelease: badLegacy,
          manifestText: badManifest,
          sumsText: makeLegacySums(badManifest),
        }),
      /requires ConsorsOffice-\*/,
    );
  }

  // 5) >= v0.3.0 with ConsorsOffice-* passes
  const v030 = makeRelease("v0.3.0");
  const v030Manifest = makeManifest("0.3.0");
  const ok = evaluateLatestState({
    releases: [legacy, v030],
    latestRelease: v030,
    manifestText: v030Manifest,
    sumsText: makeSums(v030Manifest),
  });
  assert.equal(ok.expectedTag, "v0.3.0");
  assert.equal(ok.verification.brand, "ConsorsOffice");
});

test("parseSemverTag and evaluateLatestState reject leading-zero version tags", () => {
  for (const bad of ["v00.02.3", "v0.02.3", "v0.2.03", "v01.0.0"]) {
    assert.equal(parseSemverTag(bad), null, `expected ${bad} to be rejected`);
  }
  assert.deepEqual(parseSemverTag("v0.2.3"), [0, 2, 3]);
  assert.deepEqual(parseSemverTag("v1.0.0"), [1, 0, 0]);

  const good = makeRelease("v0.2.3");
  const badZero = makeRelease("v00.02.9");
  assert.equal(findExpectedLatestRelease([good, badZero]).tag_name, "v0.2.3");

  const manifest = makeManifest("0.2.3");
  assert.throws(
    () =>
      evaluateLatestState({
        releases: [badZero],
        latestRelease: badZero,
        manifestText: manifest,
        sumsText: makeSums(manifest),
      }),
    /not a stable semver tag/,
  );
});
