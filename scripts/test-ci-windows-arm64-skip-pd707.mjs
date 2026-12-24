// Windows ARM64 skip contract (PD-707): Windows CI and release stay on the standard x64 hosted runner
// with a single x64 NSIS installer asset. No native ARM64 Windows runner, target, asset or updater key
// is added; Windows jobs keep hard failures without continue-on-error or `|| true`, and the decision
// records when to revisit it. This test pins the decision and the current source wiring.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { byCodeUnits } from "./quicklook-config.mjs";
import { PLATFORMS, allAssetNames, bundleArguments } from "./release-assets.mjs";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));

function listYamlFiles(dirRel) {
  const full = path.join(REPO, dirRel);
  if (!fs.existsSync(full)) return [];
  const results = [];
  for (const entry of fs.readdirSync(full, { withFileTypes: true })) {
    const rel = path.posix.join(dirRel, entry.name);
    if (entry.isDirectory()) {
      const actionFile = path.posix.join(rel, "action.yml");
      if (fs.existsSync(path.join(REPO, actionFile))) results.push(actionFile);
    } else if (entry.isFile() && (entry.name.endsWith(".yml") || entry.name.endsWith(".yaml"))) {
      results.push(rel);
    }
  }
  return results.sort(byCodeUnits);
}

const workflowFiles = listYamlFiles(".github/workflows").map((rel) => rel.replace(/^\.github\/workflows\//, ""));
const actionFiles = listYamlFiles(".github/actions");

function jobsOf(workflow) {
  const jobsIndex = workflow.indexOf("\njobs:\n");
  assert.ok(jobsIndex >= 0, "workflow has a jobs section");
  return workflow
    .slice(jobsIndex + 1)
    .split(/\n(?= {2}[a-z][\w-]*:\s*(?:#.*)?\n)/)
    .slice(1)
    .map((block) => ({ name: block.match(/^ {2}([\w-]+):/)[1], block }));
}

function jobNamed(workflow, name) {
  const job = jobsOf(workflow).find((entry) => entry.name === name);
  assert.ok(job, `job ${name} exists`);
  return job.block;
}

const WINDOWS_ARM_RE = /windows-(?:11-arm|arm|aarch64)|windows[-_]?arm64|aarch64-pc-windows-msvc/i;

test("PD-707 records the Windows ARM64 skip, source evidence, hard-failure rule and revisit triggers", () => {
  const policy = read("docs/policy-decisions.md");
  assert.equal([...policy.matchAll(/^## PD-707:/gm)].length, 1, "PD-707 exists once");
  const start = policy.indexOf("## PD-707:");
  const rest = policy.slice(start + 1);
  const next = rest.search(/\n## /);
  const section = next < 0 ? policy.slice(start) : policy.slice(start, start + 1 + next);
  assert.match(section, /\*\*Status\*\* Decided/);
  for (const token of [
    "ARM64",
    "스킵 유지",
    "windows-latest",
    "windows-x64",
    "ConsorsOffice-windows-x64-setup.exe",
    "nsis",
    "release-assets.mjs",
    "tauri.conf.json",
    "크로스컴파일",
    "네이티브",
    "continue-on-error",
    "|| true",
    "aarch64-pc-windows-msvc",
    "PD-103",
    "미확인",
    "scripts/test-ci-windows-arm64-skip-pd707.mjs",
    "**Revisit when**",
  ]) {
    assert.ok(section.includes(token), `PD-707 records ${token}`);
  }
  const development = read("docs/DEVELOPMENT.md");
  assert.ok(
    development.includes("Windows는 x64만 빌드·검증·배포하고 ARM64 빌드와 네이티브 ARM64 러너는 두지 않습니다(PD-707)"),
    "DEVELOPMENT.md records the Windows x64-only scope",
  );
  const architecture = read("docs/architecture.md");
  assert.ok(architecture.includes("Windows(`build-windows-release`: x64 전용, PD-707)"), "architecture.md records the Windows x64-only scope");
});

test("Windows jobs stay on windows-latest with no ARM64 runner and keep hard failures", () => {
  const windowsJobs = [];
  const windowsJobText = new Map();
  for (const name of workflowFiles) {
    const text = read(`.github/workflows/${name}`);
    assert.doesNotMatch(text, WINDOWS_ARM_RE, `${name} does not select or name a Windows ARM64 runner or target`);
    for (const match of text.matchAll(/^\s+(?:runs-on|runner):\s*(\S.*?)\s*$/gm)) {
      const value = match[1];
      if (!/windows/i.test(value)) continue;
      assert.equal(value, "windows-latest", `${name} Windows runner stays on the standard x64 hosted label`);
    }
    for (const job of jobsOf(text)) {
      if (!/^\s{4}runs-on:\s*windows-latest\s*$/m.test(job.block)) continue;
      const label = `${name}:${job.name}`;
      windowsJobs.push(label);
      windowsJobText.set(label, job.block);
      assert.match(job.block, /^\s{4}timeout-minutes:\s+\d+/m, `${label} has an explicit timeout`);
      assert.doesNotMatch(job.block, /continue-on-error/, `${label} does not soften failures`);
      assert.doesNotMatch(job.block, /\|\|\s*true\b/, `${label} does not swallow errors`);
      assert.doesNotMatch(job.block, /--target(?:\s|$)/, `${label} builds the host x64 target without a cross-compile target`);
      assert.doesNotMatch(job.block, /rust-targets:\s*\S/, `${label} does not install an extra Rust target`);
    }
  }
  for (const rel of actionFiles) {
    assert.doesNotMatch(read(rel), WINDOWS_ARM_RE, `${rel} does not name a Windows ARM64 runner or target`);
  }

  assert.deepEqual(windowsJobs.sort(byCodeUnits), [
    "ci-full.yml:rust-windows",
    "ci-full.yml:verify-windows",
    "release-artifact-smoke.yml:windows-artifact-smoke",
    "release-artifact-smoke.yml:windows-updater-verify",
    "release.yml:build-windows-release",
    "size-probe.yml:probe-windows",
  ]);

  const pushGate = read(".github/workflows/ci.yml");
  for (const job of jobsOf(pushGate)) {
    assert.match(job.block, /^\s{4}runs-on:\s*ubuntu-/m, `ci.yml:${job.name} stays on an Ubuntu hosted runner`);
  }
  assert.equal(windowsJobText.size, 6, "the Windows job set is pinned");
});

test("release assets, bundle config and the release job expose only the Windows x64 NSIS build", () => {
  const windowsPlatforms = Object.keys(PLATFORMS).filter((name) => /windows/i.test(name));
  assert.deepEqual(windowsPlatforms, ["windows-x64"], "only one Windows platform is defined");
  assert.equal(
    Object.keys(PLATFORMS).some((name) => /windows/i.test(name) && /arm|aarch64/i.test(name)),
    false,
    "no Windows ARM64 platform entry exists",
  );
  assert.equal(bundleArguments("windows-x64"), "nsis");
  assert.deepEqual(allAssetNames().filter((name) => /windows/i.test(name)), ["ConsorsOffice-windows-x64-setup.exe"]);

  const windows = PLATFORMS["windows-x64"];
  assert.equal(windows.bundleRoot, "target/release/bundle");
  assert.deepEqual(windows.tauriBundles, ["nsis"]);
  assert.equal(windows.assets.length, 1);
  assert.deepEqual(windows.assets[0], {
    dir: "nsis",
    extension: ".exe",
    name: "ConsorsOffice-windows-x64-setup.exe",
    signed: true,
    updater: ["windows-x86_64", "windows-x86_64-nsis"],
  });
  const releaseAssets = read("scripts/release-assets.mjs");
  assert.doesNotMatch(releaseAssets, WINDOWS_ARM_RE, "release-assets.mjs has no Windows ARM64 target or asset name");

  const conf = JSON.parse(read("crates/consorsoffice-desktop/tauri.conf.json"));
  assert.ok(conf.bundle.targets.includes("nsis"), "NSIS is a configured bundle target");
  assert.deepEqual(Object.keys(conf.bundle.windows), ["nsis"], "Windows bundle config only defines NSIS");
  assert.equal(conf.bundle.windows.nsis.installMode, "currentUser");
  assert.equal(conf.bundle.windows.nsis.arch, undefined);
  assert.equal(conf.bundle.windows.nsis.target, undefined);

  const release = read(".github/workflows/release.yml");
  const build = jobNamed(release, "build-windows-release");
  assert.match(build, /name: Build Windows x64 Installer & Release Artifacts/);
  assert.match(build, /^\s{4}runs-on:\s*windows-latest\s*$/m);
  assert.match(build, /release-assets\.mjs" bundles windows-x64/);
  assert.match(build, /release-assets\.mjs stage windows-x64 dist/);
  assert.match(build, /release-assets\.mjs verify-platform windows-x64 dist "\$VERSION"/);
  assert.match(build, /subject-path: dist\/ConsorsOffice-windows-x64-setup\.exe/);
  assert.match(build, /name: release-windows-x64/);
  assert.doesNotMatch(build, /--target(?:\s|$)|rust-targets:/, "the release job builds the host x64 target only");

  const allWorkflowText = workflowFiles.map((name) => read(`.github/workflows/${name}`)).join("\n");
  assert.doesNotMatch(allWorkflowText, /ConsorsOffice-windows-arm64|windows-arm64|windows-aarch64/i, "no workflow names a Windows ARM64 asset");
  assert.doesNotMatch(release, /release-windows-arm64|windows-arm64/i, "the release workflow uploads no Windows ARM64 artifact");
});

test("the PD-707 contract test has a weight and stays out of the push guard list", () => {
  const name = "test-ci-windows-arm64-skip-pd707.mjs";
  const weights = JSON.parse(read("scripts/node-test-weights.json"));
  assert.ok(Number.isInteger(weights[name]) && weights[name] >= 1, `${name} has a positive weight`);
  const scope = read("scripts/ci-select-scope.mjs");
  const guardBlock = /export const GUARD_TESTS = \[([\s\S]*?)\];/.exec(scope)?.[1] ?? "";
  assert.equal(guardBlock.includes(name), false, "the contract test does not expand the push guard list");
  assert.ok(fs.existsSync(path.join(REPO, "scripts", name)), "the contract test file exists");
});
