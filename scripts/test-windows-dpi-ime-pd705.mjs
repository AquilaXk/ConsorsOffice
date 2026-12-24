// Windows DPI and Korean IME verification boundary contract (PD-705): CI already pins logical
// coordinate scaling, WebKit dppx grid borders, devicePixelRatio canvas backing and DOM IME
// composition guards. Hosted windows-latest cannot vary display scale or drive a real Korean IME,
// so this contract pins the existing CI tests and wiring, records the real-device checklist, and
// keeps new runners, workflows, dependencies and post-hoc error masking out.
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

function jobNamed(workflow, name) {
  const job = jobsOf(workflow).find((entry) => entry.name === name);
  assert.ok(job, `job ${name} exists`);
  return job.block;
}

function stepContaining(job, marker) {
  const markerIndex = job.indexOf(marker);
  assert.ok(markerIndex >= 0, `step containing ${marker} exists`);
  const start = job.lastIndexOf("\n", markerIndex) + 1;
  const rest = job.slice(start);
  const next = rest.slice(1).search(/\n      - name: /);
  return next < 0 ? rest : rest.slice(0, next + 1);
}

function policySection(id) {
  const policy = read("docs/policy-decisions.md");
  assert.equal([...policy.matchAll(new RegExp(`^## ${id}:`, "gm"))].length, 1, `${id} exists once`);
  const start = policy.indexOf(`## ${id}:`);
  const rest = policy.slice(start + 1);
  const next = rest.search(/\n## /);
  return next < 0 ? policy.slice(start) : policy.slice(start, start + 1 + next);
}

const ci = read(".github/workflows/ci-full.yml");
const pushGate = read(".github/workflows/ci.yml");
const release = read(".github/workflows/release.yml");
const artifactSmoke = read(".github/workflows/release-artifact-smoke.yml");
const sizeProbe = read(".github/workflows/size-probe.yml");

test("PD-705 records the CI contract, the real-device split, the skip and revisit conditions", () => {
  const section = policySection("PD-705");
  assert.match(section, /\*\*Status\*\* Decided/);
  for (const token of [
    "DPI",
    "한글 입력기",
    "PD-666",
    "PD-285",
    "PD-294",
    "PD-326",
    "PD-651",
    "logical_work_area",
    "work_area_of",
    "devicePixelRatio",
    "compositionstart",
    "keyCode 229",
    "scripts/test-windows-dpi-ime-pd705.mjs",
    "scripts/node-test-weights.json",
    "docs/DEVELOPMENT.md",
    "계약 시험",
    "실기기",
    "미확인",
    "스킵",
    "새 러너",
    "의존성",
    "continue-on-error",
    "|| true",
    "PD-705",
    "**Revisit when**",
  ]) {
    assert.ok(section.includes(token), `PD-705 records ${token}`);
  }
});

test("no new Windows runner or workflow was added and the push gate has no Windows job", () => {
  const windowsJobs = [];
  for (const name of workflowFiles()) {
    const workflow = read(`.github/workflows/${name}`);
    for (const job of jobsOf(workflow)) {
      if (/^\s{4}runs-on:\s*windows-/m.test(job.block)) windowsJobs.push(`${name}:${job.name}`);
    }
  }
  assert.deepEqual(windowsJobs.sort(byCodeUnits), [
    "ci-full.yml:rust-windows",
    "ci-full.yml:verify-windows",
    "release-artifact-smoke.yml:windows-artifact-smoke",
    "release-artifact-smoke.yml:windows-updater-verify",
    "release.yml:build-windows-release",
    "size-probe.yml:probe-windows",
  ]);
  for (const name of workflowFiles()) {
    assert.doesNotMatch(name, /windows.*(?:dpi|ime|gui)|(?:dpi|ime).*windows/i, `${name} is not a new Windows DPI/IME workflow`);
  }
  assert.doesNotMatch(pushGate, /runs-on:\s*windows-/m, "the push gate stays Linux-only");
  assert.doesNotMatch(pushGate, /windows-gui-smoke|msedgedriver|devicePixelRatio|compositionstart/);
  assert.doesNotMatch(ci, /continue-on-error/);
  assert.doesNotMatch(release, /continue-on-error/);
});

test("Windows engine and desktop tests stay wired as hard gates", () => {
  const verify = jobNamed(ci, "verify-windows");
  for (const command of [
    "cargo test --workspace --exclude consorsoffice-desktop",
    "cargo clippy -p consorsoffice-desktop --all-targets -- -D warnings",
    "cargo test -p consorsoffice-desktop",
  ]) {
    assert.ok(verify.includes(command), `verify-windows runs ${command}`);
  }
  const smokeStep = stepContaining(verify, "Smoke test the desktop shell through the WebView2 driver");
  assert.match(smokeStep, /\$ErrorActionPreference = 'Stop'/);
  assert.match(smokeStep, /if \(\[string\]::IsNullOrWhiteSpace\(\$env:MSEDGEDRIVER_PATH\)[\s\S]*?throw /);
  assert.match(smokeStep, /run-windows-gui-smoke\.ps1/);
  assert.doesNotMatch(smokeStep, /continue-on-error|\|\|\s*true/);
  const uploadStep = stepContaining(verify, "Upload the Windows GUI smoke captures on failure");
  assert.match(uploadStep, /if: failure\(\) && steps\.windows-gui-smoke\.outcome == 'failure'/);

  const runner = read("scripts/run-windows-gui-smoke.ps1");
  assert.match(runner, /^\$ErrorActionPreference = "Stop"$/m);
  assert.match(runner, /if \(\$exitCode -ne 0\)\s*\{\s*throw "Windows GUI smoke failed/);
  assert.doesNotMatch(runner, /continue-on-error|\|\|\s*true/);

  const smoke = read("scripts/windows-gui-smoke.mjs");
  assert.match(smoke, /browserName: "webview2"/);
  assert.doesNotMatch(smoke, /devicePixelRatio|compositionstart|compositionend|isComposing|keyCode === 229/);
});

test("the CI-verifiable DPI contracts stay pinned to current sources and tests", () => {
  const commands = read("crates/consorsoffice-desktop/src/window_commands.rs");
  for (const token of ["fn logical_work_area", "fn work_area_of", "monitor.scale_factor()", "to_logical::<f64>(scale)"]) {
    assert.ok(commands.includes(token), `window_commands.rs contains ${token}`);
  }
  const commandTests = read("crates/consorsoffice-desktop/src/window_commands/tests.rs");
  for (const token of [
    "fn scaled_monitors_and_windows_share_logical_pixels_at_125_and_150_percent()",
    "logical_work_area((0, 0), (1920, 1080), 1.25)",
    "logical_work_area((0, 0), (1920, 1080), 1.5)",
    "clamp_size((1536.0, 864.0), (1280.0, 860.0), min)",
  ]) {
    assert.ok(commandTests.includes(token), `window_commands/tests.rs contains ${token}`);
  }
  assert.ok(read("crates/consorsoffice-desktop/src/window_state.rs").includes("pub fn from_logical"));

  const shellCss = read("crates/consorsoffice-app/ui/shell.css");
  assert.ok(shellCss.includes("@media (resolution: 1.25dppx), (resolution: 1.5dppx), (resolution: 1.75dppx)"));
  assert.ok(shellCss.includes(".sheet-frame > .sheet-viewport { top: 0.015625px; }"));
  const sheetWebkit = read("scripts/webkit-dom/sheet.mjs");
  assert.ok(sheetWebkit.includes("deviceScaleFactor: scale"));
  assert.ok(sheetWebkit.includes("[2, 1.5, 1.25, 1.75, 3]"));
  for (const rel of ["crates/consorsoffice-app/ui/doc-runs-para.js", "crates/consorsoffice-app/ui/slide-guides.js"]) {
    const source = read(rel);
    assert.ok(source.includes("devicePixelRatio"), `${rel} reads devicePixelRatio`);
    assert.ok(source.includes("setTransform(ratio, 0, 0, ratio, 0, 0)"), `${rel} scales the canvas backing store`);
  }
  const zoom = read("crates/consorsoffice-app/ui/zoom-range.js");
  for (const token of ["function screenRect", "const toLayout =", "function visualScale"]) {
    assert.ok(zoom.includes(token), `zoom-range.js contains ${token}`);
  }
});

test("the CI-verifiable Korean IME contracts stay pinned to current sources and tests", () => {
  const anchors = [
    ["crates/consorsoffice-app/ui/doc-ime.js", ["compositionstart", "compositionend", "isComposing"]],
    ["crates/consorsoffice-app/ui/sheet-input.js", ["compositionstart", "keyCode === 229", "isComposing", "latinKeyOf"]],
    ["crates/consorsoffice-app/ui/base-cell-select.js", ["compositionstart", "beforeinput", "keyCode === 229", "isComposing"]],
    ["crates/consorsoffice-app/ui/workspace-session.js", ["function latinKeyOf", "isComposing", "shortcutComboFromEvent"]],
    ["apps/hwp-studio/src/command/shortcut-map.ts", ["isComposing", "physicalLatinKey", "Process"]],
    ["apps/hwp-studio/src/embed/shell-shortcuts.ts", ["physicalLatinKey", "isComposing", "function matchShellShortcut"]],
  ];
  for (const [rel, tokens] of anchors) {
    const source = read(rel);
    for (const token of tokens) assert.ok(source.includes(token), `${rel} contains ${token}`);
  }
  const tests = [
    ["scripts/test-webui-doc-ime.mjs", "compositionstart, many inputs, compositionend"],
    ["scripts/test-webui-base-cell-select-pd294.mjs", "compositionstart and beforeinput open the edit"],
    ["scripts/test-webui-ime-shortcuts-pd326.mjs", "workspace-session latinKeyOf"],
    ["scripts/test-webui-hwp-shortcuts.mjs", "physicalLatinKey and shell shortcuts normalize Korean"],
    ["scripts/test-webui-sheet-editing.mjs", "IME composition: Enter during composition"],
  ];
  const weights = JSON.parse(read("scripts/node-test-weights.json"));
  for (const [rel, marker] of tests) {
    assert.ok(read(rel).includes(marker), `${rel} contains ${marker}`);
    const name = path.basename(rel);
    assert.ok(Number.isInteger(weights[name]) && weights[name] >= 1, `${name} has a positive test weight`);
  }
  assert.ok(Number.isInteger(weights["test-windows-dpi-ime-pd705.mjs"]) && weights["test-windows-dpi-ime-pd705.mjs"] >= 1);
  const scope = read("scripts/ci-select-scope.mjs");
  const guardBlock = /export const GUARD_TESTS = \[([\s\S]*?)\];/.exec(scope)?.[1] ?? "";
  assert.equal(guardBlock.includes("test-windows-dpi-ime-pd705.mjs"), false, "the contract test does not expand the push guard list");
});

test("the Windows real-device checklist and verification boundary record DPI and Korean IME checks", () => {
  const doc = read("docs/DEVELOPMENT.md");
  for (const token of [
    "**DPI·한글 입력기 검증 경계(PD-705).**",
    "혼합 배율의 보조 모니터",
    "시트 격자 테두리",
    "100%·125%·150%",
    "DOC·SHEET·HWP 임베드 창",
    "한글 입력기",
    "keyCode 229",
    "isComposing",
    "window_commands/tests.rs",
    "scripts/webkit-dom/sheet.mjs",
    "doc-runs-para.js",
    "slide-guides.js",
    "doc-ime.js",
    "sheet-input.js",
    "base-cell-select.js",
    "workspace-session.js",
    "apps/hwp-studio",
    "실기기 확인 항목",
  ]) {
    assert.ok(doc.includes(token), `DEVELOPMENT.md records ${token}`);
  }
});
