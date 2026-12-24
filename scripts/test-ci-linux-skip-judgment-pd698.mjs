// PD-698 contract: the Linux CI P2 judgment skips a Wayland compile leg, keeps arm64 as a product
// decision with release-only .deb verification, omits package policy linters, per-distro rebuilds,
// separate glibc container runs and proactive WebKitGTK pins, and leaves the paid-runner skip to
// PD-681. The pure checker below is exercised with both the live repository and injected violations.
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

const STANDARD_RUNNER_LABELS = new Set([
  "ubuntu-latest",
  "ubuntu-22.04",
  "ubuntu-22.04-arm",
  "windows-latest",
  "macos-15",
  "macos-15-intel",
]);

const INSTALL_PACKAGES = [
  "appstream",
  "build-essential",
  "curl",
  "desktop-file-utils",
  "file",
  "libayatana-appindicator3-dev",
  "libfuse2",
  "libgtk-3-dev",
  "librsvg2-dev",
  "libssl-dev",
  "libwebkit2gtk-4.1-dev",
  "libxdo-dev",
  "patchelf",
  "pkg-config",
  "rpm",
  "webkit2gtk-driver",
  "wget",
  "xauth",
  "xvfb",
];

function workflowEntriesFromDisk() {
  const files = fs
    .readdirSync(WORKFLOW_DIR)
    .filter((name) => name.endsWith(".yml") || name.endsWith(".yaml"))
    .sort(byCodeUnits);
  return files.map((name) => [`.github/workflows/${name}`, read(`.github/workflows/${name}`)]);
}

function installedPackages(action) {
  const block = /packages=\(\n([\s\S]*?)\n\s*\)/.exec(action)?.[1] ?? "";
  return block
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

function jobBlock(workflow, name) {
  const start = workflow.indexOf(`\n  ${name}:\n`);
  if (start < 0) return "";
  const rest = workflow.slice(start + 1);
  const next = rest.slice(1).search(/\n  [a-z][\w-]*:\n/);
  return next < 0 ? rest : rest.slice(0, next + 1);
}

function linuxReleaseMatrix(release) {
  const job = jobBlock(release, "build-linux-release");
  return [...job.matchAll(/- platform: (\S+)\n\s+runner: (\S+)/g)].map(([, platform, runner]) => ({ platform, runner }));
}

export function linuxSkipContractProblems(input) {
  const { workflows, installAction, desktopManifest, ci, ciFull, release } = input;
  const problems = [];

  for (const [rel, text] of workflows) {
    if (/\bwayland\b/i.test(text)) problems.push(`${rel} must not add a Wayland compile leg`);
    if (/^\s*container:\s*/m.test(text)) problems.push(`${rel} must not run a job in a container image`);
    if (/\bself-hosted\b/i.test(text)) problems.push(`${rel} must not select a self-hosted runner`);
    for (const match of text.matchAll(/^\s*runs-on:\s*(.+?)\s*$/gm)) {
      const label = match[1];
      if (label === "${{ matrix.runner }}") continue;
      if (!STANDARD_RUNNER_LABELS.has(label)) problems.push(`${rel} uses non-standard runner label ${JSON.stringify(label)}`);
    }
    for (const match of text.matchAll(/^\s+runner:\s*(\S+)\s*$/gm)) {
      if (!STANDARD_RUNNER_LABELS.has(match[1])) problems.push(`${rel} uses non-standard matrix runner ${JSON.stringify(match[1])}`);
    }
  }
  if (/\bwayland\b/i.test(desktopManifest)) problems.push("crates/consorsoffice-desktop/Cargo.toml must not add a Wayland-only dependency or feature");

  const packages = installedPackages(installAction);
  if (JSON.stringify(packages) !== JSON.stringify(INSTALL_PACKAGES)) {
    problems.push(`install-linux-deps package list changed: ${JSON.stringify(packages)}`);
  }
  for (const token of packages) {
    if (/^(?:libwebkit2gtk-4\.1(?:-dev)?|webkit2gtk-driver)[=:]/.test(token) || /(?:\blibwebkit2gtk|webkit2gtk-driver).*=/.test(token)) {
      problems.push(`install-linux-deps pins a WebKitGTK apt package version: ${token}`);
    }
  }

  const matrix = linuxReleaseMatrix(release);
  if (JSON.stringify(matrix) !== JSON.stringify([
    { platform: "linux-x64", runner: "ubuntu-22.04" },
    { platform: "linux-arm64", runner: "ubuntu-22.04-arm" },
  ])) {
    problems.push(`Linux release matrix changed: ${JSON.stringify(matrix)}`);
  }
  if (!/node scripts\/verify-linux-bundles\.mjs "\$PLATFORM" --signed/.test(release)) {
    problems.push("release.yml must keep signed structural verification of Linux release bundles");
  }
  for (const [rel, text] of [
    ["ci.yml", ci],
    ["ci-full.yml", ciFull],
  ]) {
    if (text.includes("ubuntu-22.04-arm")) problems.push(`${rel} must not add an arm64 Linux CI job`);
    if (/platform:\s*linux-arm64/.test(text)) problems.push(`${rel} must not add a linux-arm64 job entry`);
  }

  return problems;
}

function currentInputs() {
  return {
    workflows: workflowEntriesFromDisk(),
    installAction: read(".github/actions/install-linux-deps/action.yml"),
    desktopManifest: read("crates/consorsoffice-desktop/Cargo.toml"),
    ci: read(".github/workflows/ci.yml"),
    ciFull: read(".github/workflows/ci-full.yml"),
    release: read(".github/workflows/release.yml"),
  };
}

function setRelease(input, text) {
  input.release = text;
  input.workflows = input.workflows.map(([rel, current]) =>
    rel === ".github/workflows/release.yml" ? [rel, text] : [rel, current],
  );
}

function withMutation(mutate) {
  const input = currentInputs();
  mutate(input);
  return linuxSkipContractProblems(input);
}

test("current Linux workflows satisfy the PD-698 skip judgment", () => {
  assert.deepEqual(linuxSkipContractProblems(currentInputs()), []);
});

test("the checker rejects each injected regression path", () => {
  const cases = [
    [
      "Wayland compile leg",
      /Wayland compile leg/,
      (input) => input.workflows.push([".github/workflows/wayland.yml", "jobs:\n  build:\n    runs-on: ubuntu-22.04\n    steps:\n      - run: cargo build --features wayland\n"]),
    ],
    [
      "Wayland-only desktop feature",
      /Wayland-only dependency or feature/,
      (input) => {
        input.desktopManifest += "\nwayland = []\n";
      },
    ],
    [
      "container job",
      /container image/,
      (input) => {
        input.workflows.push([".github/workflows/legacy-glibc.yml", "jobs:\n  build:\n    runs-on: ubuntu-22.04\n    container: ubuntu:22.04\n    steps:\n      - run: true\n"]);
      },
    ],
    [
      "paid or self-hosted runner",
      /self-hosted runner/,
      (input) => {
        input.workflows.push([".github/workflows/paid.yml", "jobs:\n  build:\n    runs-on: self-hosted-large\n    steps:\n      - run: true\n"]);
      },
    ],
    [
      "unexpected package policy linter",
      /package list changed/,
      (input) => {
        input.installAction = input.installAction.replace("          xvfb\n", "          xvfb\n          package-policy-linter\n");
      },
    ],
    [
      "proactive WebKitGTK pin",
      /pins a WebKitGTK apt package version/,
      (input) => {
        input.installAction = input.installAction.replace("          libwebkit2gtk-4.1-dev\n", "          libwebkit2gtk-4.1-dev=2.44.0-1ubuntu0.1\n");
      },
    ],
    [
      "arm64 job added to the push gate",
      /ci\.yml must not add an arm64 Linux CI job/,
      (input) => {
        input.ci += "\n  arm64-build:\n    runs-on: ubuntu-22.04-arm\n    timeout-minutes: 10\n    steps:\n      - run: true\n";
      },
    ],
    [
      "arm64 job added to the full gate",
      /ci-full\.yml must not add an arm64 Linux CI job/,
      (input) => {
        input.ciFull += "\n  linux-arm64-verify:\n    runs-on: ubuntu-22.04-arm\n    timeout-minutes: 10\n    steps:\n      - run: true\n";
      },
    ],
    [
      "missing linux-arm64 release row",
      /Linux release matrix changed/,
      (input) => {
        setRelease(input, input.release.replace("          - platform: linux-arm64\n            runner: ubuntu-22.04-arm\n", ""));
      },
    ],
    [
      "per-distro rebuild runner",
      /non-standard matrix runner/,
      (input) => {
        setRelease(input, input.release.replace("            runner: ubuntu-22.04-arm\n", "            runner: ubuntu-24.04\n"));
      },
    ],
  ];
  for (const [label, expected, mutate] of cases) {
    const problems = withMutation(mutate);
    assert.ok(problems.length > 0, `${label} must be rejected`);
    if (expected instanceof RegExp) {
      assert.ok(problems.some((problem) => expected.test(problem)), `${label} problem ${JSON.stringify(problems)} matches ${expected}`);
    } else {
      assert.ok(problems.some((problem) => problem.includes(expected)), `${label} problem ${JSON.stringify(problems)} includes ${expected}`);
    }
  }
});

test("PD-698 records the skip judgment, evidence and revisit triggers once", () => {
  const policy = read("docs/policy-decisions.md");
  assert.equal([...policy.matchAll(/^## PD-698:/gm)].length, 1, "PD-698 exists once");
  const section = policy.split(/\r?\n(?=## PD-)/).find((block) => block.startsWith("## PD-698:")) ?? "";
  assert.ok(section.length > 0, "PD-698 section exists");
  assert.match(section, /\*\*Status\*\* Decided/);
  for (const token of [
    "Wayland",
    "컴파일 레그",
    "linux-arm64",
    "제품 결정",
    "PD-086",
    "PD-103",
    "PD-522",
    "PD-681",
    "패키지 정책 린트",
    "배포판별 재빌드",
    "컨테이너",
    "WebKitGTK",
    "선제 핀",
    "유료 러너",
    "ubuntu-22.04-arm",
    "verify-linux",
    "미확인",
    "**Revisit when**",
    "scripts/test-ci-linux-skip-judgment-pd698.mjs",
  ]) {
    assert.ok(section.includes(token), `PD-698 records ${token}`);
  }
});

test("the PD-698 contract test has a weight and stays out of the push guard list", () => {
  const weights = JSON.parse(read("scripts/node-test-weights.json"));
  const weight = weights["test-ci-linux-skip-judgment-pd698.mjs"];
  assert.ok(Number.isInteger(weight) && weight >= 1, "the contract test has a positive weight");
  const scope = read("scripts/ci-select-scope.mjs");
  const guardBlock = /export const GUARD_TESTS = \[([\s\S]*?)\];/.exec(scope)?.[1] ?? "";
  assert.equal(guardBlock.includes("test-ci-linux-skip-judgment-pd698.mjs"), false, "the contract test does not expand the push guard list");
});
