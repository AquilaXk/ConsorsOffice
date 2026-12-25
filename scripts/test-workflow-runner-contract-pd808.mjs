// PD-808 contract: every workflow job resolves to a valid hosted runner label (or a matrix entry
// with a runner), deprecated images, self-hosted labels and floating macOS labels stay out,
// container images are digest-pinned when present, and release runners match their build targets.
// The pure checker below is exercised with the live repository and injected violations.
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
const ACTION_DIR = path.join(REPO, ".github/actions");

const STANDARD_RUNNER_LABELS = new Set([
  "ubuntu-latest",
  "ubuntu-22.04",
  "ubuntu-22.04-arm",
  "windows-latest",
  "macos-15",
  "macos-15-intel",
]);

const DEPRECATED_RUNNER_LABEL_RE = /^(?:ubuntu-(?:16|18|20)\.04|windows-2019|macos-(?:11|12|13|14))$/;
const DIGEST_PINNED_IMAGE_RE = /^(?:docker:\/\/)?[^\s@]+@sha256:[0-9a-f]{64}$/;
const MATRIX_RUNNER_EXPR = "${{ matrix.runner }}";

const EXPECTED_RUNNERS = {
  ".github/workflows/ci-full.yml:checks": "ubuntu-latest",
  ".github/workflows/ci-full.yml:node-tests": "ubuntu-latest",
  ".github/workflows/ci-full.yml:checks-rust": "ubuntu-latest",
  ".github/workflows/ci-full.yml:rust-windows": "windows-latest",
  ".github/workflows/ci-full.yml:sonar": "ubuntu-latest",
  ".github/workflows/ci-full.yml:verify": "macos-15",
  ".github/workflows/ci-full.yml:verify-quicklook": "macos-15",
  ".github/workflows/ci-full.yml:hwp-bundle": "ubuntu-22.04",
  ".github/workflows/ci-full.yml:webkit-dom": "ubuntu-22.04",
  ".github/workflows/ci-full.yml:webkit-dom-linux": "ubuntu-22.04",
  ".github/workflows/ci-full.yml:verify-linux": "ubuntu-22.04",
  ".github/workflows/ci-full.yml:verify-windows": "windows-latest",
  ".github/workflows/ci-full.yml:notify-failure": "ubuntu-latest",
  ".github/workflows/ci.yml:changes": "ubuntu-latest",
  ".github/workflows/ci.yml:checks": "ubuntu-latest",
  ".github/workflows/ci.yml:node-tests": "ubuntu-latest",
  ".github/workflows/ci.yml:rust-clippy": "ubuntu-latest",
  ".github/workflows/ci.yml:hwp-bundle": "ubuntu-22.04",
  ".github/workflows/ci.yml:webkit-dom": "ubuntu-22.04",
  ".github/workflows/ci.yml:webkit-dom-hwp": "ubuntu-22.04",
  ".github/workflows/dependency-audit.yml:audit-npm": "ubuntu-latest",
  ".github/workflows/dependency-audit.yml:audit-cargo": "ubuntu-latest",
  ".github/workflows/deploy-docs.yml:build": "ubuntu-latest",
  ".github/workflows/deploy-docs.yml:deploy": "ubuntu-latest",
  ".github/workflows/fuzz-smoke.yml:fuzz-smoke": "ubuntu-22.04",
  ".github/workflows/latest-guard.yml:verify-latest": "ubuntu-latest",
  ".github/workflows/linux-gui-smoke.yml:linux-gui-smoke": "ubuntu-22.04",
  ".github/workflows/release-artifact-smoke.yml:resolve": "ubuntu-latest",
  ".github/workflows/release-artifact-smoke.yml:windows-artifact-smoke": "windows-latest",
  ".github/workflows/release-artifact-smoke.yml:linux-artifact-smoke": "ubuntu-22.04",
  ".github/workflows/release-artifact-smoke.yml:linux-updater-verify": "ubuntu-22.04",
  ".github/workflows/release-artifact-smoke.yml:windows-updater-verify": "windows-latest",
  ".github/workflows/release-artifact-smoke.yml:macos-updater-verify": "macos-15",
  ".github/workflows/release.yml:prepare": "ubuntu-latest",
  ".github/workflows/release.yml:full-gate": "REUSABLE",
  ".github/workflows/release.yml:release-macos": MATRIX_RUNNER_EXPR,
  ".github/workflows/release.yml:build-windows-release": "windows-latest",
  ".github/workflows/release.yml:build-linux-release": MATRIX_RUNNER_EXPR,
  ".github/workflows/release.yml:smoke-macos-intel": "macos-15-intel",
  ".github/workflows/release.yml:publish-release": "ubuntu-latest",
  ".github/workflows/release.yml:release-timings": "ubuntu-latest",
  ".github/workflows/rhwp-upstream-check.yml:probe-and-build": "ubuntu-22.04",
  ".github/workflows/rhwp-upstream-check.yml:verify-candidate-webkit-hwp": "ubuntu-22.04",
  ".github/workflows/security.yml:trivy": "ubuntu-latest",
  ".github/workflows/security.yml:semgrep": "ubuntu-latest",
  ".github/workflows/size-probe.yml:probe-linux": "ubuntu-22.04",
  ".github/workflows/size-probe.yml:probe-windows": "windows-latest",
};

function workflowFilesFromDisk() {
  return fs
    .readdirSync(WORKFLOW_DIR)
    .filter((name) => name.endsWith(".yml") || name.endsWith(".yaml"))
    .sort(byCodeUnits)
    .map((name) => `.github/workflows/${name}`);
}

function actionFilesFromDisk() {
  if (!fs.existsSync(ACTION_DIR)) return [];
  return fs
    .readdirSync(ACTION_DIR)
    .filter((name) => fs.existsSync(path.join(ACTION_DIR, name, "action.yml")))
    .sort(byCodeUnits)
    .map((name) => `.github/actions/${name}/action.yml`);
}

function workflowEntriesFromDisk() {
  return [...workflowFilesFromDisk(), ...actionFilesFromDisk()].map((rel) => [rel, read(rel)]);
}

function splitJobs(text) {
  const jobsIndex = text.startsWith("jobs:\n") ? 0 : text.indexOf("\njobs:\n") + 1;
  if (jobsIndex <= 0 && !text.startsWith("jobs:\n")) return [];
  return text
    .slice(jobsIndex)
    .split(/\n(?= {2}[a-z][\w-]*:\s*(?:#.*)?\n)/)
    .slice(1)
    .map((block) => ({ name: block.match(/^ {2}([\w-]+):/)[1], block }));
}

function matrixIncludeRows(block) {
  const lines = block.split("\n");
  const includeIndex = lines.findIndex((line) => /^\s+include:\s*$/.test(line));
  if (includeIndex < 0) return null;
  const includeIndent = lines[includeIndex].search(/\S/);
  const rows = [];
  let current = null;
  for (let i = includeIndex + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const indent = line.search(/\S/);
    if (indent <= includeIndent) break;
    if (/^\s*-\s+/.test(line) && indent >= includeIndent + 2) {
      if (current) rows.push(current.join("\n"));
      current = [line];
    } else if (current) {
      current.push(line);
    }
  }
  if (current) rows.push(current.join("\n"));
  return rows;
}

function runnerLabelProblem(label) {
  if (/self-hosted/i.test(label)) return `self-hosted runner label ${JSON.stringify(label)} is forbidden`;
  if (DEPRECATED_RUNNER_LABEL_RE.test(label)) return `deprecated runner image ${JSON.stringify(label)}`;
  if (!STANDARD_RUNNER_LABELS.has(label)) return `non-standard runner label ${JSON.stringify(label)}`;
  return null;
}

function containerImageProblems(rel, text) {
  const problems = [];
  const refs = [];
  for (const match of text.matchAll(/^\s*container:\s*(.+?)\s*$/gm)) refs.push(match[1]);
  for (const match of text.matchAll(/^\s*image:\s*(.+?)\s*$/gm)) refs.push(match[1]);
  for (const match of text.matchAll(/docker:\/\/(\S+)/g)) refs.push(`docker://${match[1]}`);
  for (const raw of refs) {
    const ref = raw.replace(/^['"]|['"]$/g, "");
    if (ref === "") continue;
    if (!DIGEST_PINNED_IMAGE_RE.test(ref)) {
      problems.push(`${rel} uses unpinned container image ${JSON.stringify(ref)}`);
    }
  }
  return problems;
}

function targetAlignmentProblems(jobsByKey) {
  const problems = [];
  const releaseMacos = jobsByKey.get(".github/workflows/release.yml:release-macos");
  const linux = jobsByKey.get(".github/workflows/release.yml:build-linux-release");
  const windows = jobsByKey.get(".github/workflows/release.yml:build-windows-release");
  const intelSmoke = jobsByKey.get(".github/workflows/release.yml:smoke-macos-intel");
  if (!releaseMacos || !linux || !windows || !intelSmoke) return ["release runner jobs are missing"];

  const macRows = matrixIncludeRows(releaseMacos) ?? [];
  const macEntries = macRows.map((row) => ({
    platform: row.match(/^\s*-\s+platform:\s*(\S+)\s*$/m)?.[1],
    runner: row.match(/^\s*runner:\s*(\S+)\s*$/m)?.[1],
    target: row.match(/^\s*target:\s*(\S+)\s*$/m)?.[1],
    archs: row.match(/^\s*archs:\s*(\S+)\s*$/m)?.[1],
  }));
  const expectedMac = [
    { platform: "macos-arm64", runner: "macos-15", target: "aarch64-apple-darwin", archs: "arm64" },
    { platform: "macos-x64", runner: "macos-15", target: "x86_64-apple-darwin", archs: "x86_64" },
  ];
  if (JSON.stringify(macEntries) !== JSON.stringify(expectedMac)) {
    problems.push(`macOS release runner/target matrix changed: ${JSON.stringify(macEntries)}`);
  }

  const linuxEntries = (matrixIncludeRows(linux) ?? []).map((row) => ({
    platform: row.match(/^\s*-\s+platform:\s*(\S+)\s*$/m)?.[1],
    runner: row.match(/^\s*runner:\s*(\S+)\s*$/m)?.[1],
  }));
  const expectedLinux = [
    { platform: "linux-x64", runner: "ubuntu-22.04" },
    { platform: "linux-arm64", runner: "ubuntu-22.04-arm" },
  ];
  if (JSON.stringify(linuxEntries) !== JSON.stringify(expectedLinux)) {
    problems.push(`Linux release runner/target matrix changed: ${JSON.stringify(linuxEntries)}`);
  }
  if (/--target(?:\s|$)|rust-targets:\s*\S/.test(windows)) {
    problems.push("Windows release job must build the host x64 target without a cross-compile target");
  }
  if (!/^\s{4}runs-on:\s*macos-15-intel\s*$/m.test(intelSmoke) || !/release-macos-x64/.test(intelSmoke)) {
    problems.push("Intel smoke job must run on macos-15-intel against the macos-x64 artifact");
  }
  return problems;
}

export function runnerContractProblems(input) {
  const { workflows, expected } = input;
  const problems = [];
  const found = {};
  const jobsByKey = new Map();

  for (const [rel, text] of workflows) {
    if (/\bself-hosted\b/i.test(text)) problems.push(`${rel} must not select a self-hosted runner`);
    problems.push(...containerImageProblems(rel, text));
    for (const job of splitJobs(text)) {
      const key = `${rel}:${job.name}`;
      const runsOn = [...job.block.matchAll(/^ {4}runs-on:\s*(.+?)\s*$/gm)].map((match) => match[1]);
      const reusable = /^ {4}uses:\s*\.\/\.github\/workflows\/\S+\s*$/m.test(job.block);
      if (reusable) {
        if (runsOn.length > 0) problems.push(`${key} is a reusable workflow job and must not set runs-on`);
        found[key] = "REUSABLE";
        continue;
      }
      if (runsOn.length !== 1) {
        problems.push(`${key} must set exactly one runs-on label, found ${runsOn.length}`);
        continue;
      }
      const runner = runsOn[0];
      found[key] = runner;
      jobsByKey.set(key, job.block);
      if (runner === MATRIX_RUNNER_EXPR) {
        if (!/^\s{4}strategy:\s*$/m.test(job.block)) problems.push(`${key} uses matrix.runner without strategy`);
        const includeRows = matrixIncludeRows(job.block);
        if (!includeRows || includeRows.length === 0) {
          problems.push(`${key} uses matrix.runner without matrix include rows`);
          continue;
        }
        for (const row of includeRows) {
          const label = row.match(/^\s*runner:\s*(\S+)\s*$/m)?.[1];
          if (!label) {
            problems.push(`${key} matrix row missing runner: ${JSON.stringify(row.trim().split("\n")[0])}`);
            continue;
          }
          const problem = runnerLabelProblem(label);
          if (problem) problems.push(`${rel} ${key}: ${problem}`);
        }
      } else {
        const problem = runnerLabelProblem(runner);
        if (problem) problems.push(`${rel} ${key}: ${problem}`);
      }
    }
  }

  if (expected) {
    const actualKeys = Object.keys(found).sort(byCodeUnits);
    const expectedKeys = Object.keys(expected).sort(byCodeUnits);
    if (JSON.stringify(actualKeys) !== JSON.stringify(expectedKeys)) {
      problems.push(`workflow job runner inventory changed: ${JSON.stringify(actualKeys)}`);
    }
    for (const key of expectedKeys) {
      if (key in found && found[key] !== expected[key]) {
        problems.push(`${key} must stay on runner ${expected[key]} (found ${found[key]})`);
      }
    }
  }

  if (expected) problems.push(...targetAlignmentProblems(jobsByKey));
  return problems;
}

function currentInputs() {
  return { workflows: workflowEntriesFromDisk(), expected: EXPECTED_RUNNERS };
}

function withMutation(mutate) {
  const input = currentInputs();
  mutate(input);
  return runnerContractProblems(input);
}

test("current workflows satisfy the complete runner label, container image and target alignment contract", () => {
  assert.deepEqual(runnerContractProblems(currentInputs()), []);
  const workflowRunsOn = workflowFilesFromDisk().reduce(
    (count, rel) => count + [...read(rel).matchAll(/^\s+runs-on:\s*/gm)].length,
    0,
  );
  assert.equal(workflowRunsOn, 46, "all 46 workflow runs-on declarations are covered");
  assert.equal(Object.values(EXPECTED_RUNNERS).filter((runner) => runner !== "REUSABLE").length, 46);
});

test("the contract rejects each injected runner and container regression", () => {
  const cases = [
    [
      "self-hosted runner",
      /self-hosted/,
      (input) => {
        input.workflows.push([
          ".github/workflows/injected.yml",
          "jobs:\n  build:\n    runs-on: self-hosted\n    timeout-minutes: 5\n    steps:\n      - run: true\n",
        ]);
      },
    ],
    [
      "deprecated runner image",
      /deprecated runner image/,
      (input) => {
        input.workflows.push([
          ".github/workflows/injected.yml",
          "jobs:\n  build:\n    runs-on: ubuntu-20.04\n    timeout-minutes: 5\n    steps:\n      - run: true\n",
        ]);
      },
    ],
    [
      "floating macOS label",
      /non-standard runner label/,
      (input) => {
        input.workflows.push([
          ".github/workflows/injected.yml",
          "jobs:\n  build:\n    runs-on: macos-latest\n    timeout-minutes: 5\n    steps:\n      - run: true\n",
        ]);
      },
    ],
    [
      "unpinned container image",
      /unpinned container image/,
      (input) => {
        input.workflows.push([
          ".github/workflows/injected.yml",
          "jobs:\n  build:\n    runs-on: ubuntu-22.04\n    container: ubuntu:22.04\n    timeout-minutes: 5\n    steps:\n      - run: true\n",
        ]);
      },
    ],
    [
      "matrix runner row missing runner",
      /matrix row missing runner/,
      (input) => {
        input.workflows.push([
          ".github/workflows/injected.yml",
          "jobs:\n  build:\n    runs-on: ${{ matrix.runner }}\n    strategy:\n      matrix:\n        include:\n          - platform: linux-x64\n    timeout-minutes: 5\n    steps:\n      - run: true\n",
        ]);
      },
    ],
    [
      "Linux release runner mismatch",
      /Linux release runner\/target matrix changed/,
      (input) => {
        input.workflows = input.workflows.map(([rel, text]) =>
          rel === ".github/workflows/release.yml"
            ? [rel, text.replace("runner: ubuntu-22.04-arm", "runner: ubuntu-22.04")]
            : [rel, text],
        );
      },
    ],
  ];
  for (const [label, expected, mutate] of cases) {
    const problems = withMutation(mutate);
    assert.ok(problems.length > 0, `${label} must be rejected`);
    assert.ok(
      problems.some((problem) => expected.test(problem)),
      `${label} problem ${JSON.stringify(problems)} matches ${expected}`,
    );
  }
});

test("a digest-pinned container reference is accepted by the pinning rule", () => {
  const digest = "a".repeat(64);
  const input = {
    workflows: [
      [
        ".github/workflows/injected.yml",
        `jobs:\n  build:\n    runs-on: ubuntu-22.04\n    container: ubuntu:22.04@sha256:${digest}\n    timeout-minutes: 5\n    steps:\n      - run: true\n`,
      ],
    ],
    expected: null,
  };
  assert.deepEqual(runnerContractProblems(input), []);
});

test("PD-808 records the runner contract, evidence and limits once", () => {
  const policy = read("docs/policy-decisions.md");
  const sections = policy.split(/\r?\n(?=## PD-)/).filter((block) => block.startsWith("## PD-808:"));
  assert.equal(sections.length, 1, "PD-808 exists once");
  const section = sections[0];
  for (const token of [
    "PD-808",
    "runs-on",
    "호스팅 러너",
    "ubuntu-22.04-arm",
    "macos-15-intel",
    "self-hosted",
    "컨테이너",
    "다이제스트",
    "폐기",
    "scripts/test-workflow-runner-contract-pd808.mjs",
    "미확인",
    "Revisit when",
  ]) {
    assert.ok(section.includes(token), `PD-808 records ${token}`);
  }
  const weights = JSON.parse(read("scripts/node-test-weights.json"));
  const name = "test-workflow-runner-contract-pd808.mjs";
  assert.ok(Number.isInteger(weights[name]) && weights[name] >= 1, "the contract test has a positive shard weight");
  const scope = read("scripts/ci-select-scope.mjs");
  const guardBlock = /export const GUARD_TESTS = \[([\s\S]*?)\];/.exec(scope)?.[1] ?? "";
  assert.equal(guardBlock.includes(name), false, "the contract test does not expand the push guard list");
});
