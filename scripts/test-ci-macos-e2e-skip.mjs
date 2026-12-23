// macOS GUI e2e skip decision (PD-679): WKWebView has no native WebDriver and macOS GUI automation
// needs a paid driver key, so no macOS runner job drives the GUI. WebUI behavior is covered by the
// Linux Playwright WebKit suite (representative push shard, full nightly shards, HWP-only, zoom) and
// macOS shell checks stop at bundle verification and --smoke. The embedded WebDriver spike stays a
// separate item; this test pins the current state and the policy record, not a runtime claim.
import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { byCodeUnits } from "./quicklook-config.mjs";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));
const ci = read(".github/workflows/ci.yml");
const ciFull = read(".github/workflows/ci-full.yml");
const release = read(".github/workflows/release.yml");
const webkitRun = read("scripts/webkit-dom/run.mjs");

function jobNames(workflow) {
  const jobsSection = workflow.slice(workflow.indexOf("\njobs:\n") + 1);
  return jobsSection
    .split(/\n(?= {2}[a-z][\w-]*:\s*(?:#.*)?\n)/)
    .slice(1)
    .map((job) => job.match(/^ {2}([\w-]+):/)[1]);
}

function jobNamed(workflow, name) {
  const start = workflow.indexOf(`\n  ${name}:\n`);
  assert.ok(start >= 0, `job ${name} exists`);
  const rest = workflow.slice(start + 1);
  const next = rest.slice(1).search(/\n  [a-z][\w-]*:\n/);
  return next < 0 ? rest : rest.slice(0, next + 1);
}

test("no macOS runner job runs a GUI end-to-end or paid-driver suite", () => {
  for (const name of jobNames(ci)) {
    const job = jobNamed(ci, name);
    assert.match(job, /^\s{4}runs-on:\s*ubuntu-/m, `ci.yml job ${name} runs on Linux`);
  }

  const fullMacJobs = jobNames(ciFull).filter((name) => /runs-on:\s*macos-/.test(jobNamed(ciFull, name)));
  assert.deepEqual(fullMacJobs.sort(byCodeUnits), ["verify", "verify-quicklook"]);

  const macRelease = jobNamed(release, "release-macos");
  assert.match(macRelease, /^\s{4}runs-on:\s*\$\{\{\s*matrix\.runner\s*\}\}/m);
  assert.doesNotMatch(macRelease, /macos-15-intel/, "the x64 build cross-compiles on macos-15 (PD-689)");
  assert.match(macRelease, /runner:\s*macos-15\b/);
  const macSmoke = jobNamed(release, "smoke-macos-intel");
  assert.match(macSmoke, /^\s{4}runs-on:\s*macos-15-intel\s*$/m, "the native Intel runner only runs the x64 smoke job (PD-689)");

  for (const [label, job] of [
    ["ci-full verify", jobNamed(ciFull, "verify")],
    ["ci-full verify-quicklook", jobNamed(ciFull, "verify-quicklook")],
    ["release release-macos", macRelease],
    ["release smoke-macos-intel", macSmoke],
  ]) {
    assert.doesNotMatch(job, /scripts\/webkit-dom\/run\.mjs|tauri-driver|wdio|webdriver/i, `${label} does not run GUI e2e`);
  }
});

test("WebKit DOM coverage runs on Linux Playwright WebKit with representative, full, HWP and zoom scopes", () => {
  const pushShard = jobNamed(ci, "webkit-dom");
  assert.match(pushShard, /runs-on:\s*ubuntu-22\.04/);
  assert.match(pushShard, /EO_SHARD:\s*1\/4/);
  assert.match(pushShard, /node scripts\/webkit-dom\/run\.mjs/);

  const pushHwp = jobNamed(ci, "webkit-dom-hwp");
  assert.match(pushHwp, /runs-on:\s*ubuntu-22\.04/);
  assert.match(pushHwp, /EO_ONLY:\s*hwp\b/);
  assert.match(pushHwp, /node scripts\/webkit-dom\/run\.mjs/);

  const fullShards = jobNamed(ciFull, "webkit-dom");
  assert.match(fullShards, /runs-on:\s*ubuntu-22\.04/);
  assert.match(fullShards, /shard:\s*\[1,\s*2,\s*3,\s*4\]/);
  assert.match(fullShards, /EO_SHARD:\s*\$\{\{\s*matrix\.shard\s*\}\}\/4/);
  assert.match(fullShards, /node scripts\/webkit-dom\/run\.mjs/);

  const linuxZoom = jobNamed(ciFull, "webkit-dom-linux");
  assert.match(linuxZoom, /runs-on:\s*ubuntu-22\.04/);
  assert.match(linuxZoom, /EO_ONLY:\s*zoom\b/);
  assert.match(linuxZoom, /node scripts\/webkit-dom\/run\.mjs/);

  for (const moduleName of ["START", "SHEET", "DOC", "HWP", "SLIDE", "BASE", "BOARD", "PDF"]) {
    assert.ok(webkitRun.includes(`{ module: "${moduleName}"`), `webkit-dom run.mjs includes the ${moduleName} module`);
  }
  assert.match(webkitRun, /parseOnlyMode\(process\.env\.EO_ONLY\)/);
  assert.match(webkitRun, /parseShardSpec\(process\.env\.EO_SHARD\)/);
});

test("macOS jobs keep bundle verification and the native smoke test", () => {
  const verify = jobNamed(ciFull, "verify");
  assert.match(verify, /node scripts\/verify-macos-bundle\.mjs/);
  assert.match(verify, /node scripts\/verify-quicklook-bundle\.mjs/);
  assert.match(verify, /node scripts\/verify-quicklook-runtime\.mjs/);
  assert.match(verify, /--smoke &/);

  const quicklook = jobNamed(ciFull, "verify-quicklook");
  assert.match(quicklook, /node scripts\/run-quicklook-tests\.mjs/);
  assert.match(quicklook, /node scripts\/build-quicklook-macos\.mjs --universal/);

  const macRelease = jobNamed(release, "release-macos");
  assert.match(macRelease, /node scripts\/verify-macos-bundle\.mjs/);
  assert.match(macRelease, /--smoke &/);
  assert.match(jobNamed(release, "smoke-macos-intel"), /--smoke &/);
});

test("the skip decision, substitute coverage and revisit conditions are recorded in PD-679", () => {
  const markdown = read("docs/policy-decisions.md");
  const section = markdown.split(/\r?\n(?=## PD-)/).find((block) => block.startsWith("## PD-679:")) ?? "";
  assert.ok(section.length > 0, "PD-679 exists");
  for (const token of [
    "macOS GUI e2e 스킵 유지",
    "WKWebView",
    "WebDriver",
    "유료",
    "webkit-dom",
    "1/4",
    "EO_ONLY=hwp",
    "EO_ONLY=zoom",
    "verify-quicklook",
    "release-macos",
    "--smoke",
    "스파이크",
    "수동 QA",
    "scripts/test-ci-macos-e2e-skip.mjs",
    "미확인",
    "**Revisit when**",
  ]) {
    assert.ok(section.includes(token), `PD-679 records ${token}`);
  }
});

test("the contract test has a shard weight and is not added to the push guard list", () => {
  const weights = JSON.parse(read("scripts/node-test-weights.json"));
  assert.ok(Number.isInteger(weights["test-ci-macos-e2e-skip.mjs"]) && weights["test-ci-macos-e2e-skip.mjs"] >= 1);
  const scope = read("scripts/ci-select-scope.mjs");
  const guardBlock = /export const GUARD_TESTS = \[([\s\S]*?)\];/.exec(scope)?.[1] ?? "";
  assert.equal(guardBlock.includes("test-ci-macos-e2e-skip.mjs"), false, "the contract test does not expand the push guard list");
});
