// Tests for semi-automated rhwp upstream bump checks (scripts/rhwp-bump-check.mjs & scripts/rhwp-bump-report.mjs).
// Uses synthetic local git repositories only; no network, no browser, no tracked-file mutation.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { normalizedSha256Text } from "./hwp-studio-overrides.mjs";
import {
  RHWP_PATCHES_REL,
  blobOid,
  checkRhwpPatchDirCoverage,
  checkRhwpPatchRecord,
  listUniquePatchEntries,
  loadRhwpPatches,
} from "./rhwp-local-patches.mjs";
import { resolveGitExecutable } from "./verify-rhwp-upstream.mjs";
import {
  candidateBranchError,
  candidateWorktreeError,
  compareSemver,
  formatGithubOutputLine,
  parseArgs,
  parseLsRemoteRefs,
  prepareCandidateBranch,
  runProbe,
  selectCandidate,
} from "./rhwp-bump-check.mjs";
import {
  BUMP_GUARDED_SCRIPTS,
  BUMP_WORKFLOW_REL,
  MAX_LOG_BYTES,
  buildBumpReport,
  computeVerdict,
  parseGitApplyErrors,
  parsePatchHunks,
  parseWebkitDomLog,
  verifyBumpNoAutoReflection,
  verifyBumpWorkflowContract,
} from "./rhwp-bump-report.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const CLI = path.join(REPO, "scripts/rhwp-bump-check.mjs");
const SHA_A = "1111111111111111111111111111111111111111";
const SHA_B = "2222222222222222222222222222222222222222";
const SHA_C = "3333333333333333333333333333333333333333";
const SHA_TAG_OBJ = "4444444444444444444444444444444444444444";

const tempDirs = [];
test.after(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

function mkTmp(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function git(cwd, ...args) {
  return execFileSync(
    resolveGitExecutable(),
    ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "core.autocrlf=false", "-c", "core.eol=lf", ...args],
    { cwd, encoding: "utf8", env: { ...process.env, LC_ALL: "C", LANG: "C" } },
  );
}

test("parseArgs validates targets, booleans, integers, semver, and rejects malformed or unsafe flags", () => {
  assert.equal(parseArgs([]).target, "auto");
  assert.equal(parseArgs(["--target", "v0.9.3"]).target, "v0.9.3");
  assert.equal(parseArgs(["--target", "main"]).target, "main");
  assert.equal(parseArgs(["--target", SHA_A]).target, SHA_A);
  assert.equal(parseArgs(["--verify-workflow-local"]).mode, "verify-workflow-local");
  assert.equal(parseArgs(["--report-only", "--result-json", "r.json", "--wasm-built", "true", "--webkit-exit", "0"]).wasmBuilt, true);
  assert.equal(parseArgs(["--stage-bundle", "--candidate-version", "0.9.3"]).candidateVersion, "0.9.3");

  for (const bad of [
    ["--target", "latest"],
    ["--target", "v0.9"],
    ["--target", "v0.9.3; rm -rf /"],
    ["--target", "HEAD"],
    ["--target", ""],
    ["--wasm-built", "yes"],
    ["--webkit-exit", "abc"],
    ["--candidate-version", "v0.9.3"],
    ["--unknown-flag"],
  ]) {
    assert.throws(() => parseArgs(bad), undefined, `expected rejection for ${JSON.stringify(bad)}`);
  }
});

test("GitHub output lines reject CR/LF values and invalid keys", () => {
  assert.equal(formatGithubOutputLine("candidate_version", "0.9.2"), "candidate_version=0.9.2");
  assert.equal(formatGithubOutputLine("candidate_tag", null), "candidate_tag=");
  for (const bad of ["0.9.2\nforged=1", "0.9.2\r\nforged=1", "0.9.2\rforged=1"]) {
    assert.throws(() => formatGithubOutputLine("candidate_version", bad), /must be a single line/);
  }
  assert.throws(() => formatGithubOutputLine("bad-key", "x"), /invalid GitHub output key/);
});

test("compareSemver and parseLsRemoteRefs handle annotated peeled tags and oversized output fail-closed", () => {
  assert.ok(compareSemver("v0.9.2", "0.9.1") > 0);
  assert.ok(compareSemver("v0.10.0", "v0.9.9") > 0);
  assert.equal(compareSemver("v0.9.1", "0.9.1"), 0);
  assert.ok(compareSemver("0.9.1", "v0.9.3") < 0);

  const output = [
    `${SHA_C}\trefs/heads/main`,
    `${SHA_TAG_OBJ}\trefs/tags/v0.9.2`,
    `${SHA_B}\trefs/tags/v0.9.2^{}`,
    `${SHA_A}\trefs/tags/v0.9.1`,
    `${SHA_C}\trefs/tags/v0.9.3`,
    `${SHA_C}\trefs/tags/v0.9.3-rc.1`,
  ].join("\n");
  const refs = parseLsRemoteRefs(output);
  assert.equal(refs.mainSha, SHA_C);
  assert.equal(refs.tags.get("v0.9.2"), SHA_B, "peeled commit must win over annotated tag object");
  assert.equal(refs.tags.get("v0.9.3"), SHA_C);
  assert.equal(refs.tags.has("v0.9.3-rc.1"), false, "prerelease tags are excluded from release tag map");

  assert.throws(() => parseLsRemoteRefs("a".repeat(512 * 1024 + 1)), /exceeds/);
});

test("selectCandidate prioritizes newest semver tag, falls back to main, and handles up-to-date state", () => {
  const config = { version: "0.9.1", commit: SHA_A };
  const refsWithNewer = {
    mainSha: SHA_C,
    tags: new Map([
      ["v0.9.1", SHA_A],
      ["v0.9.2", SHA_B],
      ["v0.9.3", SHA_C],
    ]),
  };
  const autoTag = selectCandidate({ config, refs: refsWithNewer, target: "auto" });
  assert.equal(autoTag.hasUpdate, true);
  assert.equal(autoTag.candidate.tag, "v0.9.3");
  assert.equal(autoTag.candidate.commit, SHA_C);
  assert.deepEqual(autoTag.newerTags.map((t) => t.tag), ["v0.9.2", "v0.9.3"]);

  const refsMainAhead = { mainSha: SHA_B, tags: new Map([["v0.9.1", SHA_A]]) };
  const autoMain = selectCandidate({ config, refs: refsMainAhead, target: "auto" });
  assert.equal(autoMain.hasUpdate, true);
  assert.equal(autoMain.candidate.ref, "main");
  assert.equal(autoMain.candidate.tag, null);
  assert.equal(autoMain.candidate.commit, SHA_B);

  const refsSame = { mainSha: SHA_A, tags: new Map([["v0.9.1", SHA_A]]) };
  const upToDate = selectCandidate({ config, refs: refsSame, target: "auto" });
  assert.equal(upToDate.hasUpdate, false);

  assert.throws(() => selectCandidate({ config, refs: refsSame, target: "v0.9.9" }), /not found/);
  assert.throws(() => selectCandidate({ config, refs: { mainSha: null, tags: new Map() }, target: "main" }), /not found/);
});

test("parsePatchHunks and parseGitApplyErrors map git apply errors to exact conflicting files and hunk headers", () => {
  const diff = [
    "diff --git a/src/a.rs b/src/a.rs",
    "--- a/src/a.rs",
    "+++ b/src/a.rs",
    "@@ -20,4 +20,5 @@ fn target_fn() {",
    " line20",
    "+added",
    "diff --git a/src/b.rs b/src/b.rs",
    "--- a/src/b.rs",
    "+++ b/src/b.rs",
    "@@ -5,3 +5,4 @@ struct State {",
    " x",
    "+y",
  ].join("\n");
  const hunks = parsePatchHunks(diff);
  assert.equal(hunks.get("src/a.rs").length, 1);
  assert.equal(hunks.get("src/b.rs")[0].context, "struct State {");

  const stderr = [
    "Checking patch src/a.rs...",
    "error: while searching for:",
    "line20",
    "error: patch failed: src/a.rs:20",
    "error: src/a.rs: patch does not apply",
    "Checking patch src/b.rs...",
    "error: src/b.rs: No such file or directory",
  ].join("\n");
  const parsed = parseGitApplyErrors(stderr, hunks);
  assert.deepEqual(parsed.conflictFiles, ["src/a.rs", "src/b.rs"]);
  assert.equal(parsed.failedHunks.length, 1);
  assert.equal(parsed.failedHunks[0].file, "src/a.rs");
  assert.equal(parsed.failedHunks[0].line, 20);
  assert.equal(parsed.failedHunks[0].context, "fn target_fn() {");
  assert.ok(parsed.reasons.some((r) => r.includes("No such file or directory")));
});

test("parseWebkitDomLog counts HWP steps and fails closed on zero steps or oversized logs", () => {
  const okLog = [
    "ok   hwp: step one (1234 ms)",
    "ok   hwp: step two (567 ms)",
  ].join("\n");
  const resOk = parseWebkitDomLog(okLog);
  assert.deepEqual({ total: resOk.total, passed: resOk.passed, failed: resOk.failed, valid: resOk.valid }, {
    total: 2,
    passed: 2,
    failed: 0,
    valid: true,
  });

  const mixedLog = [
    "ok   hwp: step one (100 ms)",
    "FAIL hwp: step two (renderer process crashed)",
  ].join("\n");
  const resMixed = parseWebkitDomLog(mixedLog);
  assert.equal(resMixed.passed, 1);
  assert.equal(resMixed.failed, 1);
  assert.deepEqual(resMixed.failedSteps, ["step two (renderer process crashed)"]);

  const empty = parseWebkitDomLog("no steps executed\n");
  assert.equal(empty.total, 0);
  assert.equal(empty.valid, false, "0 observed HWP steps must fail closed");

  assert.throws(() => parseWebkitDomLog("x".repeat(MAX_LOG_BYTES + 1)), /exceeds/);
});

test("computeVerdict and buildBumpReport distinguish all verdicts and never emit auto-push guidance", () => {
  const baseProbe = {
    schemaVersion: 1,
    status: "patches-clean",
    hasUpdate: true,
    pinned: { version: "0.9.1", commit: SHA_A, rustToolchain: "1.93.1", wasmPackVersion: "0.14.0" },
    candidate: { ref: "v0.9.2", tag: "v0.9.2", commit: SHA_B, version: "0.9.2", rustToolchain: "1.93.1" },
    newerTags: [{ tag: "v0.9.2", commit: SHA_B }],
    mainSha: SHA_B,
    patches: {
      total: 1,
      applied: 1,
      conflicted: 0,
      allClean: true,
      results: [
        {
          file: "patches/rhwp/a.patch",
          ids: ["PD-403"],
          status: "applied",
          upstreamBaseChanged: false,
          exactPatchedMatch: true,
          files: [{ rel: "src/a.rs", base: SHA_A, patched: SHA_B, candidateBlob: SHA_A, upstreamState: "unchanged" }],
          conflictFiles: [],
          failedHunks: [],
          reasons: [],
          rawError: "",
          excerpts: [],
        },
      ],
    },
    overrides: { changed: [], missing: [] },
    svg2pdf: { drift: false, lines: [], conflicts: [] },
  };

  const ready = buildBumpReport({
    probe: baseProbe,
    verification: {
      wasmBuilt: true,
      bundleChecked: true,
      webkitExitCode: 0,
      webkit: { total: 14, passed: 14, failed: 0, passedSteps: [], failedSteps: [], valid: true },
    },
  });
  assert.equal(ready.verdict, "BUMP_CANDIDATE_READY");
  assert.match(ready.markdown, /14\/14 passed/);
  assert.match(ready.markdown, /Fully automatic bump\/push is prohibited/);
  assert.match(ready.markdown, /node scripts\/update-rhwp\.mjs v0\.9\.2/);

  // 0 HWP steps must fail closed even with exit 0.
  assert.equal(
    computeVerdict(baseProbe, {
      wasmBuilt: true,
      bundleChecked: true,
      webkitExitCode: 0,
      webkit: { total: 0, passed: 0, failed: 0, passedSteps: [], failedSteps: [], valid: false },
    }),
    "CANDIDATE_FAILED",
  );

  // Up-to-date probe.
  const same = buildBumpReport({ probe: { ...baseProbe, status: "up-to-date", hasUpdate: false } });
  assert.equal(same.verdict, "UP_TO_DATE");
});

/** Builds a synthetic local upstream git repo + ConsorsOffice superproject fixture for end-to-end runProbe tests. */
function makeEndToEndFixture() {
  const base = mkTmp("eo-bump-e2e-");
  const upstream = path.join(base, "upstream-rhwp");
  const superRoot = path.join(base, "super");
  fs.mkdirSync(path.join(upstream, "src"), { recursive: true });
  fs.mkdirSync(path.join(upstream, "rhwp-studio/src"), { recursive: true });
  fs.mkdirSync(path.join(upstream, "vendor/svg2pdf/src"), { recursive: true });

  git(upstream, "init", "-q", "-b", "main");
  const aBase = "fn alpha() {\n    let x = 1;\n}\n";
  const bBase = "fn beta() {\n    let y = 2;\n}\n";
  const cBase = "fn gamma() {\n    let z = 3;\n}\n";
  const studioMain = "export const studio = 1;\n";
  const svgLib = "pub fn svg() {}\n";

  fs.writeFileSync(path.join(upstream, "Cargo.toml"), '[package]\nname = "rhwp"\nversion = "0.9.1"\n');
  fs.writeFileSync(path.join(upstream, "rust-toolchain.toml"), '[toolchain]\nchannel = "1.93.1"\n');
  fs.writeFileSync(path.join(upstream, "src/a.rs"), aBase);
  fs.writeFileSync(path.join(upstream, "src/b.rs"), bBase);
  fs.writeFileSync(path.join(upstream, "src/c.rs"), cBase);
  fs.writeFileSync(path.join(upstream, "rhwp-studio/src/main.ts"), studioMain);
  fs.writeFileSync(path.join(upstream, "vendor/svg2pdf/Cargo.toml"), '[package]\nname = "svg2pdf"\nversion = "0.13.0"\n');
  fs.writeFileSync(path.join(upstream, "vendor/svg2pdf/src/lib.rs"), svgLib);
  git(upstream, "add", ".");
  git(upstream, "commit", "-q", "-m", "v0.9.1");
  git(upstream, "tag", "v0.9.1");
  const commitV1 = git(upstream, "rev-parse", "HEAD").trim();

  // Generate two real patches: patch 1 touches a.rs + b.rs (multi-file), patch 2 touches c.rs.
  const aPatched = "fn alpha() {\n    let x = 10;\n}\n";
  const bPatched = "fn beta() {\n    let y = 20;\n}\n";
  const cPatched = "fn gamma() {\n    let z = 30;\n}\n";
  fs.writeFileSync(path.join(upstream, "src/a.rs"), aPatched);
  fs.writeFileSync(path.join(upstream, "src/b.rs"), bPatched);
  const patch1 = git(upstream, "diff", "--", "src/a.rs", "src/b.rs");
  git(upstream, "checkout", "-q", "--", "src/a.rs", "src/b.rs");

  fs.writeFileSync(path.join(upstream, "src/c.rs"), cPatched);
  const patch2 = git(upstream, "diff", "--", "src/c.rs");
  git(upstream, "checkout", "-q", "--", "src/c.rs");

  // Commit v0.9.2: upstream changes unrelated lines at the bottom of a.rs -> BOTH patches still apply cleanly!
  fs.writeFileSync(path.join(upstream, "Cargo.toml"), '[package]\nname = "rhwp"\nversion = "0.9.2"\n');
  fs.writeFileSync(path.join(upstream, "src/a.rs"), `${aBase}\n// upstream trailing comment\nfn extra() {}\n`);
  git(upstream, "add", ".");
  git(upstream, "commit", "-q", "-m", "v0.9.2");
  git(upstream, "tag", "v0.9.2");
  const commitV2 = git(upstream, "rev-parse", "HEAD").trim();

  // Commit v0.9.3: upstream rewrites fn alpha() (conflicting patch 1) AND edits rhwp-studio/src/main.ts + svg2pdf,
  // while leaving c.rs clean (patch 2 still applies!).
  fs.writeFileSync(path.join(upstream, "Cargo.toml"), '[package]\nname = "rhwp"\nversion = "0.9.3"\n');
  fs.writeFileSync(path.join(upstream, "src/a.rs"), "fn alpha_renamed(arg: u32) {\n    let replaced = arg + 99;\n}\n");
  fs.writeFileSync(path.join(upstream, "rhwp-studio/src/main.ts"), "export const studio = 2;\n");
  fs.writeFileSync(path.join(upstream, "vendor/svg2pdf/src/lib.rs"), "pub fn svg() { /* v2 */ }\n");
  git(upstream, "add", ".");
  git(upstream, "commit", "-q", "-m", "v0.9.3");
  git(upstream, "tag", "v0.9.3");
  const commitV3 = git(upstream, "rev-parse", "HEAD").trim();

  // Commit v0.9.4: upstream incorporates patch 2 verbatim (alreadyUpstream=true) while keeping patch 1 clean.
  fs.writeFileSync(path.join(upstream, "Cargo.toml"), '[package]\nname = "rhwp"\nversion = "0.9.4"\n');
  fs.writeFileSync(path.join(upstream, "src/a.rs"), aBase);
  fs.writeFileSync(path.join(upstream, "src/c.rs"), cPatched);
  fs.writeFileSync(path.join(upstream, "rhwp-studio/src/main.ts"), studioMain);
  fs.writeFileSync(path.join(upstream, "vendor/svg2pdf/src/lib.rs"), svgLib);
  git(upstream, "add", ".");
  git(upstream, "commit", "-q", "-m", "v0.9.4");
  git(upstream, "tag", "v0.9.4");
  const commitV4 = git(upstream, "rev-parse", "HEAD").trim();

  // Superproject files pinned to v0.9.1.
  fs.mkdirSync(path.join(superRoot, "config"), { recursive: true });
  fs.mkdirSync(path.join(superRoot, "patches/rhwp"), { recursive: true });
  fs.mkdirSync(path.join(superRoot, "vendor/svg2pdf/src"), { recursive: true });
  fs.writeFileSync(path.join(superRoot, "Cargo.toml"), '[workspace]\nmembers = []\n');
  fs.writeFileSync(path.join(superRoot, "vendor/svg2pdf/Cargo.toml"), '[package]\nname = "svg2pdf"\nversion = "0.13.0"\n');
  fs.writeFileSync(path.join(superRoot, "vendor/svg2pdf/src/lib.rs"), svgLib);
  fs.writeFileSync(path.join(superRoot, "patches/rhwp/multi-ab.patch"), patch1);
  fs.writeFileSync(path.join(superRoot, "patches/rhwp/single-c.patch"), patch2);
  fs.writeFileSync(
    path.join(superRoot, "config/rhwp-upstream.json"),
    JSON.stringify({
      name: "rhwp",
      url: "https://github.com/edwardkim/rhwp.git",
      path: "third_party/rhwp",
      commit: commitV1,
      version: "0.9.1",
      rustToolchain: "1.93.1",
      wasmPackVersion: "0.14.0",
      license: "MIT",
      sparse: ["/Cargo.toml", "/rust-toolchain.toml", "/src/", "/rhwp-studio/", "/vendor/svg2pdf/"],
    }),
  );
  fs.writeFileSync(
    path.join(superRoot, RHWP_PATCHES_REL),
    JSON.stringify({
      schemaVersion: 1,
      files: {
        "src/a.rs": {
          base: blobOid(Buffer.from(aBase)),
          patched: blobOid(Buffer.from(aPatched)),
          patches: [{ id: "PD-901", file: "patches/rhwp/multi-ab.patch", summary: "multi-file patch a" }],
        },
        "src/b.rs": {
          base: blobOid(Buffer.from(bBase)),
          patched: blobOid(Buffer.from(bPatched)),
          patches: [{ id: "PD-901", file: "patches/rhwp/multi-ab.patch", summary: "multi-file patch b" }],
        },
        "src/c.rs": {
          base: blobOid(Buffer.from(cBase)),
          patched: blobOid(Buffer.from(cPatched)),
          patches: [{ id: "PD-902", file: "patches/rhwp/single-c.patch", summary: "single-file patch c" }],
        },
      },
    }),
  );
  fs.writeFileSync(
    path.join(superRoot, "config/rhwp-studio-overrides.json"),
    JSON.stringify({
      schemaVersion: 1,
      upstream: {
        version: "0.9.1",
        commit: commitV1,
        counterparts: { main: normalizedSha256Text(studioMain) },
        assets: {},
      },
      overrides: [],
      assetOverrides: [],
    }),
  );
  git(superRoot, "init", "-q", "-b", "main");
  git(superRoot, "add", ".");
  git(superRoot, "commit", "-q", "-m", "fixture pin");
  const superHead = git(superRoot, "rev-parse", "HEAD").trim();

  return { upstream, superRoot, superHead, commitV1, commitV2, commitV3, commitV4 };
}

test("runProbe handles up-to-date, clean multi-file patch apply, and partial conflict diagnostics end-to-end", () => {
  const { upstream, superRoot, commitV1, commitV2, commitV3, commitV4 } = makeEndToEndFixture();

  // 1. Target v0.9.1 (pinned) -> up-to-date without checkout.
  const same = runProbe({ root: superRoot, target: "v0.9.1", source: upstream });
  assert.equal(same.status, "up-to-date");
  assert.equal(same.hasUpdate, false);
  assert.equal(same.candidate.commit, commitV1);

  // 2. Target v0.9.2 -> both deduplicated patches apply cleanly (multi-file patch applied once, not twice).
  const clean = runProbe({ root: superRoot, target: "v0.9.2", source: upstream });
  assert.equal(clean.status, "patches-clean");
  assert.equal(clean.candidate.commit, commitV2);
  assert.equal(clean.candidate.version, "0.9.2");
  assert.equal(clean.patches.total, 2, "multi-file patch must be deduplicated to 2 unique patches");
  assert.equal(clean.patches.applied, 2);
  assert.equal(clean.patches.conflicted, 0);
  assert.equal(clean.patches.allClean, true);
  assert.equal(clean.patches.results[0].upstreamBaseChanged, true);
  assert.equal(clean.patches.results[0].exactPatchedMatch, false);
  assert.equal(clean.patches.results[1].exactPatchedMatch, true);
  assert.deepEqual(clean.overrides.changed, []);
  assert.equal(clean.svg2pdf.drift, false);

  // 3. Target v0.9.3 -> patch 1 conflicts on src/a.rs, patch 2 still runs and succeeds,
  //    plus override & svg2pdf drift are reported!
  const conflict = runProbe({ root: superRoot, target: "v0.9.3", source: upstream });
  assert.equal(conflict.status, "patches-conflict");
  assert.equal(conflict.candidate.tag, "v0.9.3");
  assert.equal(conflict.candidate.commit, commitV3);
  assert.equal(conflict.patches.total, 2);
  assert.equal(conflict.patches.applied, 1, "subsequent clean patches must still be audited after a conflict");
  assert.equal(conflict.patches.conflicted, 1);
  assert.equal(conflict.patches.allClean, false);

  const p1 = conflict.patches.results[0];
  assert.equal(p1.status, "conflict");
  assert.equal(p1.alreadyUpstream, false);
  assert.deepEqual(p1.conflictFiles, ["src/a.rs"]);
  assert.ok(p1.failedHunks.length >= 1);
  assert.equal(p1.failedHunks[0].file, "src/a.rs");
  assert.ok(p1.excerpts.some((ex) => ex.snippet.includes("alpha_renamed")), "conflict report must include candidate context excerpt");

  assert.equal(conflict.patches.results[1].status, "applied");
  assert.deepEqual(conflict.overrides.changed, ["override main"]);
  assert.equal(conflict.svg2pdf.drift, true);
  assert.ok(conflict.svg2pdf.lines.some((line) => line.includes("src/lib.rs")));

  const rendered = buildBumpReport({ probe: conflict });
  assert.equal(rendered.verdict, "PATCH_CONFLICT");
  assert.match(rendered.markdown, /Patch Conflict Details/);
  assert.match(rendered.markdown, /alpha_renamed/);
  assert.match(rendered.markdown, /override main/);

  // 4. Target auto (picks v0.9.4) -> patch 2 already incorporated upstream is diagnosed clearly.
  const absorbed = runProbe({ root: superRoot, target: "auto", source: upstream });
  assert.equal(absorbed.candidate.tag, "v0.9.4");
  assert.equal(absorbed.candidate.commit, commitV4);
  assert.equal(absorbed.patches.results[0].status, "applied");
  assert.equal(absorbed.patches.results[1].status, "conflict");
  assert.equal(absorbed.patches.results[1].alreadyUpstream, true);
  const absorbedReport = buildBumpReport({ probe: absorbed });
  assert.match(absorbedReport.markdown, /already upstream/);
});

test("runProbe rejects a candidate Cargo.toml version that could forge GitHub outputs", () => {
  const { upstream, superRoot } = makeEndToEndFixture();
  fs.writeFileSync(path.join(upstream, "Cargo.toml"), '[package]\nname = "rhwp"\nversion = "0.9.5\nforged_output=yes"\n');
  git(upstream, "add", ".");
  git(upstream, "commit", "-q", "-m", "v0.9.5");
  git(upstream, "tag", "v0.9.5");
  assert.throws(
    () => runProbe({ root: superRoot, target: "v0.9.5", source: upstream }),
    /candidate Cargo\.toml version .* must be x\.y\.z/,
    "an upstream version with a newline fails closed before GITHUB_OUTPUT is written",
  );
});

test("prepareCandidateBranch stops on conflicts and only creates an isolated candidate branch when clean", () => {
  const { upstream, superRoot, superHead, commitV2 } = makeEndToEndFixture();

  // Conflict candidate: no branch or worktree may be created.
  const conflictWorktree = path.join(superRoot, ".worktrees/rhwp-bump-v0.9.3");
  const blocked = prepareCandidateBranch({
    root: superRoot,
    target: "v0.9.3",
    source: upstream,
    branch: "rhwp-bump/v0.9.3",
    worktreeDir: conflictWorktree,
  });
  assert.equal(blocked.prepared, false);
  assert.equal(blocked.status, "patches-conflict");
  assert.equal(fs.existsSync(conflictWorktree), false);
  assert.equal(git(superRoot, "branch", "--list").includes("rhwp-bump/"), false);
  assert.match(blocked.report, /Candidate Branch Preparation/);
  assert.match(blocked.report, /not prepared/);

  // Clean candidate (fake pin plan/apply hooks): branch and worktree are created, never committed or merged.
  const cleanWorktree = path.join(superRoot, ".worktrees/rhwp-bump-v0.9.2");
  const prepared = prepareCandidateBranch({
    root: superRoot,
    target: "v0.9.2",
    source: upstream,
    branch: "rhwp-bump/v0.9.2",
    worktreeDir: cleanWorktree,
    planUpdateFn: () => ({
      tag: "v0.9.2",
      version: "0.9.2",
      commit: commitV2,
      previousCommit: superHead,
      rustToolchain: "1.93.1",
      changedOverrides: [],
      problems: [],
      files: [{ rel: "config/rhwp-upstream.json", before: "old", after: "new" }],
      svg2pdf: null,
    }),
    prepareInWorktree: ({ worktreeDir, plan }) => {
      fs.writeFileSync(path.join(worktreeDir, "config/rhwp-upstream.json"), JSON.stringify({ commit: plan.commit }));
    },
  });
  assert.equal(prepared.prepared, true);
  assert.equal(prepared.status, "prepared");
  assert.equal(prepared.branch, "rhwp-bump/v0.9.2");
  assert.equal(fs.existsSync(path.join(cleanWorktree, "config/rhwp-upstream.json")), true);
  assert.equal(git(superRoot, "rev-parse", "main").trim(), superHead, "main must stay untouched");
  assert.equal(git(cleanWorktree, "rev-parse", "HEAD").trim(), superHead, "candidate branch must stop before committing");
  assert.equal(git(cleanWorktree, "rev-parse", "--abbrev-ref", "HEAD").trim(), "rhwp-bump/v0.9.2");
  assert.equal(git(cleanWorktree, "status", "--porcelain").trim(), "M config/rhwp-upstream.json");
  assert.match(prepared.report, /prepared locally and stopped for approval/);

  git(superRoot, "worktree", "remove", "--force", cleanWorktree);
  git(superRoot, "branch", "-D", "rhwp-bump/v0.9.2");
});

test("candidate branch and worktree validation rejects main and unsafe paths", () => {
  for (const bad of ["main", "master", "refs/heads/main", "rhwp-bump/../x", "rhwp-bump/", "feature/x", "rhwp-bump/x.lock", ""]) {
    assert.ok(candidateBranchError(bad), `expected rejection for ${JSON.stringify(bad)}`);
  }
  assert.equal(candidateBranchError("rhwp-bump/v0.9.3"), null);
  const root = mkTmp("eo-worktree-validate-");
  assert.ok(candidateWorktreeError(root, root));
  assert.ok(candidateWorktreeError(root, path.join(root, ".git/worktree")));
  assert.ok(candidateWorktreeError(root, path.join(root, "../outside")));
  assert.equal(candidateWorktreeError(root, path.join(root, ".worktrees/rhwp-bump")), null);
  assert.throws(
    () => prepareCandidateBranch({ root, target: "auto", branch: "main", worktreeDir: path.join(root, ".worktrees/x") }),
    /rhwp-bump\//,
  );
});

test("real repository registers all 9 patches/rhwp/*.patch files with zero orphan patches", () => {
  const patches = loadRhwpPatches(REPO);
  assert.deepEqual(checkRhwpPatchRecord(REPO, patches), []);
  assert.deepEqual(checkRhwpPatchDirCoverage(REPO, patches), []);
  const unique = listUniquePatchEntries(patches);
  assert.equal(unique.length, 9, "expected 9 unique rhwp local patches registered");

  // Orphan patch detection fails closed.
  const tmpRoot = mkTmp("eo-orphan-patch-");
  fs.mkdirSync(path.join(tmpRoot, "patches/rhwp"), { recursive: true });
  fs.writeFileSync(path.join(tmpRoot, "patches/rhwp/orphan.patch"), "diff --git a/x b/x\n");
  const errs = checkRhwpPatchDirCoverage(tmpRoot, new Map());
  assert.ok(errs.some((e) => e.includes("orphan.patch") && e.includes("not registered")));
});

test("verifyBumpWorkflowContract passes on real repo and fails closed on auto-push or unsafe workflow regressions", () => {
  assert.deepEqual(verifyBumpWorkflowContract(REPO), []);

  const baseWf = fs.readFileSync(path.join(REPO, BUMP_WORKFLOW_REL), "utf8");
  const copyRepoMinimal = (wfContent) => {
    const dir = mkTmp("eo-wf-contract-");
    fs.mkdirSync(path.join(dir, "config"), { recursive: true });
    fs.mkdirSync(path.join(dir, "patches/rhwp"), { recursive: true });
    fs.mkdirSync(path.join(dir, ".github/workflows"), { recursive: true });
    fs.copyFileSync(path.join(REPO, "config/rhwp-upstream.json"), path.join(dir, "config/rhwp-upstream.json"));
    fs.copyFileSync(path.join(REPO, RHWP_PATCHES_REL), path.join(dir, RHWP_PATCHES_REL));
    for (const name of fs.readdirSync(path.join(REPO, "patches/rhwp"))) {
      fs.copyFileSync(path.join(REPO, "patches/rhwp", name), path.join(dir, "patches/rhwp", name));
    }
    for (const rel of BUMP_GUARDED_SCRIPTS) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.copyFileSync(path.join(REPO, rel), path.join(dir, rel));
    }
    fs.writeFileSync(path.join(dir, BUMP_WORKFLOW_REL), wfContent);
    return dir;
  };

  for (const [label, mutated, pattern] of [
    ["write permission", baseWf.replace("contents: read", "contents: write"), /contents: read|contents: write/],
    ["git push", `${baseWf}\n      - run: git push origin HEAD:main\n`, /git push/],
    ["git merge", `${baseWf}\n      - run: git merge main\n`, /git merge/],
    ["main switch", `${baseWf}\n      - run: git switch main\n`, /main branch switch/],
    ["gh pr create", `${baseWf}\n      - run: gh pr create --fill\n`, /gh pr create|pull request/],
    ["inline input interpolation", baseWf.replace("--target \"$TARGET_REF\"", "--target ${{ inputs.target_ref }}"), /env: blocks/],
    ["missing EO_ONLY hwp", baseWf.replace("EO_ONLY: hwp", "EO_ONLY: zoom"), /EO_ONLY: hwp/],
  ]) {
    const dir = copyRepoMinimal(mutated);
    const errs = verifyBumpWorkflowContract(dir);
    assert.ok(errs.some((e) => pattern.test(e)), `${label}: expected ${pattern}, got ${errs.join("; ")}`);
  }

  const scriptMutated = copyRepoMinimal(baseWf);
  const scriptPath = path.join(scriptMutated, "scripts/rhwp-bump-check.mjs");
  fs.writeFileSync(scriptPath, `${fs.readFileSync(scriptPath, "utf8")}\n// git push origin HEAD:main\n`);
  const scriptErrs = verifyBumpWorkflowContract(scriptMutated);
  assert.ok(scriptErrs.some((e) => e.includes("scripts/rhwp-bump-check.mjs") && /git push/.test(e)));

  assert.deepEqual(
    verifyBumpNoAutoReflection({
      workflowText: "permissions:\n  contents: read\n",
      scriptTexts: [{ rel: "scripts/update-rhwp.mjs", text: "git merge origin/main && git push origin main" }],
    }),
    [
      "scripts/update-rhwp.mjs must never perform automatic bump reflection (git push command detected)",
      "scripts/update-rhwp.mjs must never perform automatic bump reflection (git merge command detected)",
    ],
  );
});

test("CLI --verify-workflow-local passes and --report-only --fail-on-candidate-failure fails closed on 0 HWP steps", () => {
  const localCheck = spawnSync(process.execPath, [CLI, "--verify-workflow-local"], { cwd: REPO, encoding: "utf8" });
  assert.equal(localCheck.status, 0, localCheck.stderr);
  assert.match(localCheck.stdout, /9 registered patches/);

  const dir = mkTmp("eo-cli-report-");
  const probeJson = path.join(dir, "probe.json");
  const emptyLog = path.join(dir, "webkit.log");
  fs.writeFileSync(
    probeJson,
    JSON.stringify({
      schemaVersion: 1,
      status: "patches-clean",
      hasUpdate: true,
      pinned: { version: "0.9.1", commit: SHA_A, rustToolchain: "1.93.1", wasmPackVersion: "0.14.0" },
      candidate: { ref: "v0.9.2", tag: "v0.9.2", commit: SHA_B, version: "0.9.2", rustToolchain: "1.93.1" },
      newerTags: [{ tag: "v0.9.2", commit: SHA_B }],
      mainSha: SHA_B,
      patches: { total: 10, applied: 10, conflicted: 0, allClean: true, results: [] },
      overrides: { changed: [], missing: [] },
      svg2pdf: { drift: false, lines: [], conflicts: [] },
    }),
  );
  fs.writeFileSync(emptyLog, "webkit-dom started but ran 0 steps\n");

  const failedReport = spawnSync(
    process.execPath,
    [
      CLI,
      "--report-only",
      "--result-json",
      probeJson,
      "--wasm-built",
      "true",
      "--bundle-checked",
      "true",
      "--webkit-log",
      emptyLog,
      "--webkit-exit",
      "0",
      "--fail-on-candidate-failure",
    ],
    { cwd: REPO, encoding: "utf8" },
  );
  assert.equal(failedReport.status, 1, "0 observed HWP steps must fail closed with exit 1");
  assert.match(failedReport.stdout, /CANDIDATE_FAILED/);
  assert.match(failedReport.stdout, /0 HWP steps/);
});
