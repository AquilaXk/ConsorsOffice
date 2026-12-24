// macOS embedded WebDriver spike contract (PD-687): the plugin is MIT and key-free, but its published
// dependency graph adds a second glib/GTK stack to the root lockfile (breaking PD-652) and its
// documented packaging path is debug-only with no test bundle route. The skip stays in place: no macOS
// GUI e2e job, no desktop-shell feature or dependency, and no new workflow. This test pins the decision.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { byCodeUnits } from "./quicklook-config.mjs";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));
const WORKFLOW_DIR = path.join(REPO, ".github/workflows");

function workflowFiles() {
  return fs
    .readdirSync(WORKFLOW_DIR)
    .filter((name) => name.endsWith(".yml") || name.endsWith(".yaml"))
    .sort(byCodeUnits);
}

function jobsOf(workflow) {
  const jobsIndex = workflow.indexOf("\njobs:\n");
  assert.ok(jobsIndex >= 0, "workflow has a jobs section");
  return workflow
    .slice(jobsIndex + 1)
    .split(/\n(?= {2}[a-z][\w-]*:\s*(?:#.*)?\n)/)
    .slice(1)
    .map((block) => ({ name: block.match(/^ {2}([\w-]+):/)[1], block }));
}

test("PD-687 records the embedded WebDriver skip, blocking conditions and revisit triggers", () => {
  const policy = read("docs/policy-decisions.md");
  assert.equal([...policy.matchAll(/^## PD-687:/gm)].length, 1, "PD-687 exists once");
  const start = policy.indexOf("## PD-687:");
  const rest = policy.slice(start + 1);
  const next = rest.search(/\n## /);
  const section = next < 0 ? policy.slice(start) : policy.slice(start, start + 1 + next);
  assert.match(section, /\*\*Status\*\* Decided/);
  for (const token of [
    "스킵 유지",
    "embedded WebDriver",
    "MIT",
    "키",
    "WKWebView",
    "PD-679",
    "PD-652",
    "glib 0.18.5",
    "glib 0.21",
    "Tauri 2.12.5",
    "Tauri 2.13",
    "Cargo.lock",
    "패키징",
    "debug",
    "capability",
    "에디터",
    "열기·편집·저장·재열기",
    "미확인",
    "scripts/test-ci-macos-wdio-spike-pd687.mjs",
    "**Revisit when**",
    "스케줄",
    "수동",
  ]) {
    assert.ok(section.includes(token), `PD-687 records ${token}`);
  }
});

test("no macOS GUI e2e workflow or macOS runner job was added for the spike", () => {
  const files = workflowFiles();
  for (const name of files) {
    assert.doesNotMatch(name, /macos.*(?:gui|wdio|webdriver)|(?:gui|wdio|webdriver).*macos/i, `${name} is not a macOS GUI workflow`);
  }
  const macJobs = [];
  for (const name of files) {
    const workflow = read(`.github/workflows/${name}`);
    for (const job of jobsOf(workflow)) {
      if (/^\s{4}runs-on:\s*(?:macos-|\$\{\{\s*matrix\.runner\s*\}\})/m.test(job.block) && /macos-|runner:\s*macos-/.test(job.block)) {
        macJobs.push(`${name}:${job.name}`);
      }
    }
  }
  assert.deepEqual(macJobs.sort(byCodeUnits), [
    "ci-full.yml:verify",
    "ci-full.yml:verify-quicklook",
    "release-artifact-smoke.yml:macos-updater-verify",
    "release.yml:release-macos",
    "release.yml:smoke-macos-intel",
  ]);
  for (const rel of ["ci.yml", "ci-full.yml", "release.yml", "linux-gui-smoke.yml"]) {
    const text = read(`.github/workflows/${rel}`);
    assert.doesNotMatch(text, /scripts\/macos-gui-smoke|scripts\/macos-wdio/i, `${rel} does not run a macOS GUI smoke`);
  }
  assert.equal(fs.existsSync(path.join(REPO, "scripts/macos-gui-smoke")), false, "no macOS GUI smoke script directory exists");
  assert.equal(fs.existsSync(path.join(REPO, "scripts/macos-wdio")), false, "no macOS WebDriver smoke script directory exists");
});

test("the desktop shell keeps automation out of its manifest, entry point and capabilities", () => {
  const manifest = read("crates/consorsoffice-desktop/Cargo.toml");
  assert.doesNotMatch(manifest, /\bwebdriver\b/i, "the desktop manifest does not add an embedded WebDriver dependency or feature");
  assert.doesNotMatch(manifest, /^\[features\]\s*$/m, "the desktop manifest has no test-driver feature table");
  const main = read("crates/consorsoffice-desktop/src/main.rs");
  assert.doesNotMatch(main, /\bwebdriver\b/i, "the desktop entry point does not register an embedded WebDriver plugin");
  assert.match(main, /tauri_plugin_dialog::init\(\)/);
  assert.match(main, /tauri_plugin_updater::Builder::new\(\)\.build\(\)/);
  const capability = read("crates/consorsoffice-desktop/capabilities/main-window.json");
  assert.doesNotMatch(capability, /\bwebdriver\b/i, "the capability file grants no automation permission");
});

test("the PD-687 contract test has a weight and stays out of the push guard list", () => {
  const weights = JSON.parse(read("scripts/node-test-weights.json"));
  assert.ok(Number.isInteger(weights["test-ci-macos-wdio-spike-pd687.mjs"]) && weights["test-ci-macos-wdio-spike-pd687.mjs"] >= 1);
  const scope = read("scripts/ci-select-scope.mjs");
  const guardBlock = /export const GUARD_TESTS = \[([\s\S]*?)\];/.exec(scope)?.[1] ?? "";
  assert.equal(guardBlock.includes("test-ci-macos-wdio-spike-pd687.mjs"), false, "the contract test does not expand the push guard list");
  assert.ok(fs.existsSync(path.join(REPO, "scripts/test-ci-macos-e2e-skip.mjs")), "the PD-679 skip contract test remains");
});
