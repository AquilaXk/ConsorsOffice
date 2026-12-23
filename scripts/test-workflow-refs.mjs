import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { verifyBumpWorkflowContract } from "./rhwp-bump-report.mjs";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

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
  return results.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

const workflows = listYamlFiles(".github/workflows");
const actions = listYamlFiles(".github/actions");
const allCiYaml = [...workflows, ...actions];

const REPO_PATH_RE =
  /(?<![A-Za-z0-9_./-])((?:scripts|\.github\/(?:workflows|actions)|apps\/[A-Za-z0-9_-]+|crates\/[A-Za-z0-9_-]+)\/[A-Za-z0-9_./@-]+\.(?:mjs|sh|ps1|json|yml|yaml|toml|rs))(?![A-Za-z0-9_/-])/g;

test("every external GitHub Action is pinned to a 40-char commit SHA with a version comment", () => {
  assert.ok(workflows.length >= 2);
  for (const rel of allCiYaml) {
    const lines = readText(path.join(REPO, rel)).split("\n");
    for (let i = 0; i < lines.length; i += 1) {
      const match = lines[i].match(/^\s*(?:-\s*)?uses:\s*(.+?)\s*$/);
      if (!match) continue;
      const target = match[1];
      if (target.startsWith("./")) {
        const relTarget = target.slice(2);
        const localFile =
          relTarget.endsWith(".yml") || relTarget.endsWith(".yaml")
            ? path.join(REPO, relTarget)
            : path.join(REPO, relTarget, "action.yml");
        assert.ok(fs.existsSync(localFile), `${rel}:${i + 1} local target '${target}' is missing (${localFile})`);
      } else {
        assert.match(
          target,
          /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*@[0-9a-f]{40}\s+#\s+v\S+/,
          `${rel}:${i + 1} action '${target}' must be pinned to a 40-char hex SHA with a # v... comment`,
        );
      }
    }
  }
});

test("every workflow declares top-level permissions and job timeouts", () => {
  for (const rel of workflows) {
    const text = readText(path.join(REPO, rel));
    assert.match(text, /^permissions:\s*$/m, `${rel} must declare explicit permissions`);
    const jobsIndex = text.indexOf("\njobs:\n");
    assert.ok(jobsIndex >= 0, `${rel} must define top-level jobs:`);
    const jobsSection = text.slice(jobsIndex + 1);
    const jobs = jobsSection.split(/\n(?= {2}[a-z][\w-]*:\s*(?:#.*)?\n)/).slice(1);
    assert.ok(jobs.length >= 1, `${rel} has no jobs`);
    for (const job of jobs) {
      const jobName = job.match(/^ {2}([\w-]+):/)[1];
      const reusable = job.match(/^\s{4}uses:\s*(\.\/\.github\/workflows\/[^\s]+)\s*$/m);
      if (reusable) {
        assert.ok(
          fs.existsSync(path.join(REPO, reusable[1].slice(2))),
          `${rel} job '${jobName}' references missing reusable workflow '${reusable[1]}'`,
        );
        assert.doesNotMatch(job, /^\s{4}secrets:\s*inherit\b/m, `${rel} job '${jobName}' must pass explicit secrets, not secrets: inherit`);
      } else {
        assert.match(job, /^\s{4}timeout-minutes:\s+\d+/m, `${rel} job '${jobName}' must set timeout-minutes`);
      }
    }
  }
});

function extractStepBlock(lines, lineIndex) {
  let start = lineIndex;
  while (start > 0 && !/^\s*-\s+/.test(lines[start])) {
    start -= 1;
  }
  const baseIndent = lines[start].search(/\S/);
  let end = start + 1;
  while (end < lines.length) {
    const line = lines[end];
    if (line.trim() !== "") {
      const indent = line.search(/\S/);
      if (indent < baseIndent || (/^\s*-\s+/.test(line) && indent <= baseIndent)) break;
    }
    end += 1;
  }
  return lines.slice(start, end).join("\n");
}

test("every actions/checkout step sets persist-credentials: false within its own step", () => {
  for (const rel of allCiYaml) {
    const lines = readText(path.join(REPO, rel)).split("\n");
    for (let i = 0; i < lines.length; i += 1) {
      if (!lines[i].includes("actions/checkout@")) continue;
      const stepBlock = extractStepBlock(lines, i);
      assert.match(
        stepBlock,
        /persist-credentials:\s*false/,
        `${rel}:${i + 1} actions/checkout must set persist-credentials: false`,
      );
    }
  }
});

test("all workflow and composite-action caches keep pull_request runs read-only", () => {
  let rustCacheCount = 0;
  let cacheSaveStepCount = 0;
  for (const rel of allCiYaml) {
    const lines = readText(path.join(REPO, rel)).split("\n");
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (line.includes("Swatinem/rust-cache@")) {
        rustCacheCount += 1;
        const stepBlock = extractStepBlock(lines, i);
        assert.match(
          stepBlock,
          /save-if:\s*\$\{\{\s*github\.event_name\s*!=\s*'pull_request'\s*\}\}/,
          `${rel}:${i + 1} Swatinem/rust-cache must set save-if to keep pull_request runs read-only`,
        );
      } else if (/uses:\s*actions\/cache(?:\/save)?@/.test(line) && !line.includes("actions/cache/restore@")) {
        cacheSaveStepCount += 1;
        const stepBlock = extractStepBlock(lines, i);
        assert.match(
          stepBlock,
          /^\s+if:\s*.*github\.event_name\s*!=\s*'pull_request'/m,
          `${rel}:${i + 1} actions/cache save step must exclude pull_request runs`,
        );
      } else if (line.includes("actions/setup-node@") && rel !== ".github/actions/setup-node-ci/action.yml") {
        const stepBlock = extractStepBlock(lines, i);
        assert.doesNotMatch(
          stepBlock,
          /^\s+cache:/m,
          `${rel}:${i + 1} must use ./.github/actions/setup-node-ci rather than actions/setup-node built-in cache`,
        );
      }
    }
  }
  assert.ok(rustCacheCount >= 6, `expected >= 6 Swatinem/rust-cache steps, found ${rustCacheCount}`);
  assert.ok(cacheSaveStepCount >= 4, `expected >= 4 guarded cache write steps, found ${cacheSaveStepCount}`);
});

test("workflow job dependency and release-guard trigger contracts hold", () => {
  const splitJobs = (text) =>
    text.slice(text.indexOf("\njobs:\n") + 1).split(/\n(?= {2}[a-z][\w-]*:\s*(?:#.*)?\n)/).slice(1);

  // Push gate (ci.yml, PD-536): lightweight tiered workflow with changes, checks, impacted node-tests,
  // rust-clippy, shared hwp-bundle prebuild, representative webkit-dom shard, and HWP webkit job.
  const ci = readText(path.join(REPO, ".github/workflows/ci.yml"));
  const ciJobs = splitJobs(ci);
  const ciJobNames = ciJobs.map((job) => job.match(/^ {2}([\w-]+):/)[1]);
  assert.deepEqual(
    ciJobNames,
    ["changes", "checks", "node-tests", "rust-clippy", "hwp-bundle", "webkit-dom", "webkit-dom-hwp"],
    "ci.yml defines only the lightweight push gate jobs",
  );
  for (const job of ciJobs) {
    const name = job.match(/^ {2}([\w-]+):/)[1];
    if (name === "changes" || name === "checks") {
      assert.doesNotMatch(job, /^\s{4}needs:/m, `ci.yml job '${name}' must start immediately without needs:`);
    } else if (name === "node-tests" || name === "rust-clippy" || name === "hwp-bundle") {
      assert.match(job, /^\s{4}needs:\s*\[changes\]/m, `ci.yml job '${name}' must depend on changes`);
    } else {
      assert.match(job, /^\s{4}needs:\s*\[changes,\s*hwp-bundle\]/m, `ci.yml job '${name}' must reuse prebuilt hwp-bundle`);
    }
  }

  // Full gate (ci-full.yml, PD-536): nightly schedule + workflow_dispatch + pre-release workflow_call,
  // with all 24 original jobs, shared hwp-bundle artifact producer, and notify-failure alert job.
  const ciFull = readText(path.join(REPO, ".github/workflows/ci-full.yml"));
  assert.match(ciFull, /^\s{2}schedule:\n(?:\s+#.*\n)*\s+- cron:/m, "ci-full.yml runs on a nightly schedule");
  assert.match(ciFull, /^\s{2}workflow_dispatch:/m, "ci-full.yml supports manual dispatch");
  assert.match(ciFull, /^\s{2}workflow_call:/m, "ci-full.yml is callable from release.yml");
  const fullJobs = splitJobs(ciFull);
  for (const job of fullJobs) {
    const name = job.match(/^ {2}([\w-]+):/)[1];
    if (name === "sonar") {
      assert.match(job, /^\s{4}needs:\s*\[checks,\s*checks-rust,\s*node-tests\]/m, "ci-full.yml sonar must wait on checks, checks-rust and node-tests");
    } else if (name === "webkit-dom" || name === "webkit-dom-linux") {
      assert.match(job, /^\s{4}needs:\s*\[hwp-bundle\]/m, `ci-full.yml job '${name}' must consume the prebuilt hwp-bundle artifact`);
    } else if (name === "notify-failure") {
      assert.match(job, /^\s{4}if:\s*always\(\)\s*&&\s*\(contains\(needs\.\*\.result,\s*'failure'\)\s*\|\|\s*contains\(needs\.\*\.result,\s*'cancelled'\)\)/m, "notify-failure runs on any failed or cancelled full-gate job");
      assert.match(job, /node scripts\/ci-full-alert\.mjs/, "notify-failure delivers alerts via ci-full-alert.mjs");
      const needsBlock = job.match(/^\s{4}needs:\n((?:\s{6}- [\w-]+\n)+)/m);
      assert.ok(needsBlock, "notify-failure declares an explicit needs list");
      const needed = [...needsBlock[1].matchAll(/^\s{6}- ([\w-]+)$/gm)]
        .map((m) => m[1])
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      const otherJobs = fullJobs
        .map((j) => j.match(/^ {2}([\w-]+):/)[1])
        .filter((n) => n !== "notify-failure")
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      assert.deepEqual(needed, otherJobs, "notify-failure must monitor every other job in ci-full.yml");
    } else {
      assert.doesNotMatch(job, /^\s{4}needs:/m, `ci-full.yml job '${name}' must run in parallel without needs:`);
    }
    if (name !== "notify-failure") {
      assert.match(
        job,
        /uses:\s*\.\/\.github\/actions\/assert-sha[\s\S]*?expected-sha:\s*\$\{\{\s*inputs\.expected_sha\s*\}\}/,
        `ci-full.yml job '${name}' must assert release trigger SHA when called from release.yml`,
      );
    }
  }

  const latestGuard = readText(path.join(REPO, ".github/workflows/latest-guard.yml"));
  assert.match(
    latestGuard,
    /on:\s*\n\s+release:\s*\n\s+types:\s*\[published,\s*edited,\s*released\]/,
    "latest-guard.yml must trigger on release published, edited, and released",
  );

  const release = readText(path.join(REPO, ".github/workflows/release.yml"));
  const releaseJobs = splitJobs(release);
  assert.equal(releaseJobs.length, 7, "release.yml must define prepare, full-gate, and the 5 build/publish/timing jobs");
  for (const job of releaseJobs) {
    const jobName = job.match(/^ {2}([\w-]+):/)[1];
    if (jobName === "full-gate") {
      assert.match(job, /^\s{4}needs:\s*prepare\s*$/m, "release.yml full-gate waits on prepare");
      assert.match(job, /^\s{4}uses:\s*\.\/\.github\/workflows\/ci-full\.yml\s*$/m, "release.yml full-gate runs ci-full.yml");
      assert.match(job, /expected_sha:\s*\$\{\{\s*github\.sha\s*\}\}/, "release.yml full-gate passes the trigger SHA");
      continue;
    }
    if (jobName === "release-macos" || jobName === "build-windows-release" || jobName === "build-linux-release") {
      assert.match(job, /^\s{4}needs:\s*\[prepare,\s*full-gate\]/m, `release.yml ${jobName} must wait for full-gate`);
    }
    assert.match(
      job,
      /uses:\s*\.\/\.github\/actions\/assert-sha[\s\S]*?expected-sha:\s*\$\{\{\s*github\.sha\s*\}\}/,
      `release.yml job '${jobName}' must verify checked-out commit via ./.github/actions/assert-sha`,
    );
    const checkoutIdx = job.indexOf("actions/checkout@");
    const assertShaIdx = job.indexOf("./.github/actions/assert-sha");
    assert.ok(
      checkoutIdx >= 0 && assertShaIdx > checkoutIdx,
      `release.yml job '${jobName}' must run ./.github/actions/assert-sha after actions/checkout`,
    );
  }

  const timingsBlock = release.slice(release.indexOf("\n  release-timings:"));
  assert.match(
    timingsBlock,
    /^\s{4}if:\s*always\(\)\s*&&\s*!cancelled\(\)\s*&&\s*needs\.release-macos\.result\s*!=\s*'skipped'/m,
    "release.yml release-timings must guard against cancelled runs and skipped tag pushes",
  );
  assert.match(
    timingsBlock,
    /^\s{4}permissions:\n(?:\s{6}.*\n)*?\s{6}actions: read\s*$/m,
    "release.yml release-timings reads the run's job timings with actions: read",
  );
  assert.match(timingsBlock, /run: node scripts\/release-timing-report\.mjs/, "release.yml release-timings runs the timing report script");
  assert.match(
    timingsBlock,
    /needs: \[release-macos, build-windows-release, build-linux-release, publish-release\]/,
    "release.yml release-timings waits for both macOS architecture jobs after publish",
  );
});

test("all literal repo paths, working directories, --prefix dirs, and hashFiles lockfiles exist", () => {
  for (const rel of allCiYaml) {
    const text = readText(path.join(REPO, rel));
    for (const match of text.matchAll(REPO_PATH_RE)) {
      const targetRel = match[1];
      if (/[$*{}]/.test(targetRel) || /\/(target|dist)\//.test(targetRel)) continue;
      assert.ok(fs.existsSync(path.join(REPO, targetRel)), `${rel} references missing path '${targetRel}'`);
    }
    for (const match of text.matchAll(/^\s+working-directory:\s*([A-Za-z0-9_./-]+)\s*$/gm)) {
      const dirRel = match[1];
      assert.ok(fs.existsSync(path.join(REPO, dirRel)), `${rel} references missing working-directory '${dirRel}'`);
    }
    for (const match of text.matchAll(/--prefix\s+([A-Za-z0-9_./-]+)/g)) {
      const prefixRel = match[1];
      assert.ok(fs.existsSync(path.join(REPO, prefixRel)), `${rel} references missing --prefix '${prefixRel}'`);
    }
    for (const match of text.matchAll(/hashFiles\(([^)]+)\)/g)) {
      for (const pathMatch of match[1].matchAll(/['"]([^'"]+)['"]/g)) {
        const lockRel = pathMatch[1];
        if (lockRel.includes("*")) continue;
        assert.ok(fs.existsSync(path.join(REPO, lockRel)), `${rel} hashFiles references missing file '${lockRel}'`);
      }
    }
  }
});

test("workflow and job-level env blocks do not reference step-only contexts (runner or steps)", () => {
  for (const rel of workflows) {
    const lines = readText(path.join(REPO, rel)).split("\n");
    let scope = "top";
    let envIndent = -1;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (line.trim() === "" || line.trim().startsWith("#")) continue;
      const indent = line.search(/\S/);
      if (indent === 0 && line.startsWith("jobs:")) {
        scope = "jobs";
        envIndent = -1;
        continue;
      }
      if (envIndent >= 0 && indent <= envIndent) {
        envIndent = -1;
      }
      if (envIndent >= 0) {
        assert.doesNotMatch(
          line,
          /\$\{\{[^}]*\b(?:runner|steps)\./,
          `${rel}:${i + 1} workflow/job env must not reference step-only context`,
        );
        continue;
      }
      if ((scope === "top" && indent === 0 && /^env:\s*$/.test(line)) || (scope === "jobs" && indent === 4 && /^ {4}env:\s*$/.test(line))) {
        envIndent = indent;
      }
    }
  }
});

test("the Node suites run as shards of the whole test glob in ci-full and impacted shards on push (PD-370, PD-536)", () => {
  const ciFull = readText(path.join(REPO, ".github/workflows/ci-full.yml"));
  const jobs = ciFull.slice(ciFull.indexOf("\njobs:\n") + 1).split(/\n(?= {2}[a-z][\w-]*:\s*(?:#.*)?\n)/).slice(1);
  const jobText = (name) => jobs.find((job) => job.startsWith(`  ${name}:`));
  const nodeTests = jobText("node-tests");
  assert.ok(nodeTests, "ci-full.yml defines node-tests");

  const matrix = nodeTests.match(/^\s{8}shard:\s*\[([\d,\s]+)\]/m);
  assert.ok(matrix, "node-tests lists its shard numbers");
  const shards = matrix[1].split(",").map((n) => Number(n.trim()));
  const count = shards.length;
  assert.ok(count >= 2, "the suites are split");
  assert.deepEqual(shards, Array.from({ length: count }, (_, i) => i + 1), "the shards are numbered 1..n");
  assert.match(nodeTests, /^\s{6}fail-fast:\s*false/m, "one failing shard does not hide the result of the others");

  // The shard and its total, the lcov file and the artifact name all follow the matrix value.
  assert.ok(
    nodeTests.includes(`out="$(node scripts/shard-node-tests.mjs "\${MATRIX_SHARD}/${count}")"`),
    "each shard asks the weighted shard script for its files with the matrix size",
  );
  assert.match(nodeTests, /MATRIX_SHARD:\s*\$\{\{\s*matrix\.shard\s*\}\}/, "matrix shard is passed through env");
  assert.match(nodeTests, /^\s+"\$\{files\[@\]\}"$/m, "the shard file list is passed safely as an array to node --test");
  assert.doesNotMatch(nodeTests, /--test-shard=/, "the built-in modulo sharding is replaced by the weighted plan");
  assert.match(nodeTests, /name: node-tests \(\$\{\{ matrix\.shard \}\}\/\d+\)/);
  assert.ok(nodeTests.includes(`name: node-tests (\${{ matrix.shard }}/${count})`), "the job name shows the total");
  assert.match(nodeTests, /--test-reporter=lcov --test-reporter-destination="coverage\/js-\$\{MATRIX_SHARD\}\.lcov"/);
  assert.match(nodeTests, /name: js-coverage-lcov-\$\{\{ matrix\.shard \}\}\n\s+path: coverage\/js-\$\{\{ matrix\.shard \}\}\.lcov/);
  assert.ok(fs.existsSync(path.join(REPO, "scripts/shard-node-tests.mjs")), "the weighted shard script exists");
  assert.ok(fs.existsSync(path.join(REPO, "scripts/node-test-weights.json")), "the weight manifest exists");

  // The push workflow runs impacted shards computed by ci-select-scope.mjs.
  const ci = readText(path.join(REPO, ".github/workflows/ci.yml"));
  assert.match(ci, /node scripts\/ci-select-scope\.mjs --github-output "\$GITHUB_OUTPUT"/);
  assert.match(ci, /shard:\s*\$\{\{\s*fromJSON\(needs\.changes\.outputs\.node_shards\)\s*\}\}/);
  assert.match(ci, /out="\$\(node scripts\/ci-select-scope\.mjs --files\)"/);

  // The job that merges reads one file per shard and nothing else.
  const sonar = jobText("sonar");
  const merge = sonar.match(/node scripts\/merge-lcov\.mjs coverage\/js\.lcov((?: coverage\/js-\d+\.lcov)+)/);
  assert.ok(merge, "sonar merges the shard reports into coverage/js.lcov");
  assert.deepEqual(
    merge[1].trim().split(" "),
    shards.map((n) => `coverage/js-${n}.lcov`),
    "sonar merges exactly the reports of the shards",
  );
  assert.match(sonar, /pattern:\s*js-coverage-lcov-\*\n\s+merge-multiple:\s*true/);
  assert.match(readText(path.join(REPO, "sonar-project.properties")), /^sonar\.javascript\.lcov\.reportPaths=coverage\/js\.lcov$/m);

  // The ten-shard weighted plan projects about 13 min on the slowest observed runner; 25m leaves margin
  // without making the ceiling unbounded.
  const limit = Number(nodeTests.match(/^\s{4}timeout-minutes:\s+(\d+)/m)[1]);
  assert.ok(limit >= 25 && limit <= 30, `node-tests timeout ${limit}m`);
});

test("webkit-dom shares prebuilt hwp-bundle artifacts across balanced shards in ci-full and representative shard on push (PD-469, PD-536)", () => {
  const ciFull = readText(path.join(REPO, ".github/workflows/ci-full.yml"));
  const fullJobs = ciFull.slice(ciFull.indexOf("\njobs:\n") + 1).split(/\n(?= {2}[a-z][\w-]*:\s*(?:#.*)?\n)/).slice(1);
  const fullJobText = (name) => fullJobs.find((job) => job.startsWith(`  ${name}:`));
  const fullHwpBundle = fullJobText("hwp-bundle");
  const webkitDom = fullJobText("webkit-dom");
  assert.ok(fullHwpBundle && webkitDom, "ci-full.yml defines hwp-bundle and webkit-dom");
  assert.match(fullHwpBundle, /node scripts\/build-hwp-studio\.mjs/, "hwp-bundle builds the HWP WASM bundle once");
  assert.match(fullHwpBundle, /name:\s*hwp-studio-bundle/, "hwp-bundle uploads the shared WASM bundle artifact");
  assert.match(fullHwpBundle, /name:\s*consorsoffice-app-debug-linux/, "hwp-bundle uploads the shared debug engine artifact");
  assert.doesNotMatch(webkitDom, /build-hwp-studio\.mjs/, "webkit-dom shards never rebuild HWP WASM per shard");
  assert.doesNotMatch(webkitDom, /cargo build/, "webkit-dom shards reuse the prebuilt engine binary");
  assert.match(webkitDom, /name:\s*hwp-studio-bundle/, "webkit-dom downloads the shared WASM bundle artifact");

  const matrix = webkitDom.match(/^\s{8}shard:\s*\[([\d,\s]+)\]/m);
  assert.ok(matrix, "webkit-dom lists its shard numbers");
  const shards = matrix[1].split(",").map((n) => Number(n.trim()));
  const count = shards.length;
  assert.ok(count >= 2, "webkit-dom is split into multiple shards");
  assert.deepEqual(shards, Array.from({ length: count }, (_, i) => i + 1), "webkit-dom shards are numbered 1..n");
  assert.match(webkitDom, /^\s{6}fail-fast:\s*false/m, "one failing webkit-dom shard does not cancel sibling shards");

  assert.ok(webkitDom.includes(`name: webkit-dom (\${{ matrix.shard }}/${count})`), "webkit-dom job name shows shard/total");
  assert.match(
    webkitDom,
    new RegExp(`EO_SHARD:\\s*\\$\\{\\{\\s*matrix\\.shard\\s*\\}\\}/${count}\\b`),
    "webkit-dom passes EO_SHARD matching matrix size",
  );
  assert.match(
    webkitDom,
    /name:\s*webkit-dom-captures-\$\{\{\s*matrix\.shard\s*\}\}/,
    "webkit-dom failure capture artifacts include shard number to avoid collisions",
  );
  assert.match(
    webkitDom,
    /if:\s*steps\.webkit-cache\.outputs\.cache-hit != 'true' && github\.event_name != 'pull_request' && matrix\.shard == 1/,
    "only shard 1 saves Playwright/WebKit cache on miss to avoid concurrent upload races",
  );

  const limit = Number(webkitDom.match(/^\s{4}timeout-minutes:\s+(\d+)/m)[1]);
  assert.ok(limit >= 30 && limit <= 50, `webkit-dom shard timeout ${limit}m must stay bounded well under 60m`);

  const webkitLinux = fullJobText("webkit-dom-linux");
  assert.ok(webkitLinux, "ci-full.yml defines webkit-dom-linux");
  assert.match(webkitLinux, /^\s+EO_ONLY:\s*zoom\s*$/m, "webkit-dom-linux keeps EO_ONLY: zoom");
  assert.doesNotMatch(webkitLinux, /\bEO_SHARD\b/, "webkit-dom-linux runs the small zoom subset without sharding");
  assert.doesNotMatch(webkitLinux, /build-hwp-studio\.mjs/, "webkit-dom-linux reuses the prebuilt WASM bundle");

  const ci = readText(path.join(REPO, ".github/workflows/ci.yml"));
  const pushJobs = ci.slice(ci.indexOf("\njobs:\n") + 1).split(/\n(?= {2}[a-z][\w-]*:\s*(?:#.*)?\n)/).slice(1);
  const pushJobText = (name) => pushJobs.find((job) => job.startsWith(`  ${name}:`));
  const pushWebkit = pushJobText("webkit-dom");
  const pushWebkitHwp = pushJobText("webkit-dom-hwp");
  assert.ok(pushWebkit && pushWebkitHwp, "ci.yml defines representative webkit-dom and webkit-dom-hwp");
  assert.match(pushWebkit, /^\s+EO_SHARD:\s*1\/4\s*$/m, "push webkit-dom runs representative shard 1/4");
  assert.match(pushWebkitHwp, /^\s+EO_ONLY:\s*hwp\s*$/m, "push webkit-dom-hwp runs all HWP steps");
  assert.doesNotMatch(pushWebkit, /build-hwp-studio\.mjs/, "push webkit-dom reuses prebuilt hwp-bundle");
  assert.doesNotMatch(pushWebkitHwp, /build-hwp-studio\.mjs/, "push webkit-dom-hwp reuses prebuilt hwp-bundle");

  const linuxJobs = [
    ["ci-full webkit-dom", webkitDom, 2],
    ["ci-full webkit-dom-linux", webkitLinux, 2],
    ["ci webkit-dom", pushWebkit, 2],
    ["ci webkit-dom-hwp", pushWebkitHwp, 1],
  ];
  for (const [name, job, expectedKeys] of linuxJobs) {
    const runner = job.match(/^\s{4}runs-on:\s*(ubuntu-[\d.]+)\s*$/m);
    assert.ok(runner, `${name} pins an explicit Ubuntu runner image`);
    assert.equal(runner[1], "ubuntu-22.04", `${name} runs on the Ubuntu image the pinned Playwright supports`);
    const cacheKeys = [...job.matchAll(/^\s+key:\s*(webkit-.+?)\s*$/gm)].map((match) => match[1]);
    assert.equal(cacheKeys.length, expectedKeys, `${name} restores (and saves where configured) one WebKit cache key`);
    for (const key of cacheKeys) {
      assert.ok(key.includes("ubuntu-22.04"), `${name} WebKit cache key includes the runner image to avoid cross-distro browsers`);
    }

    const lines = job.split("\n");
    const installLine = lines.findIndex((line) => /-\s+name:\s*Install the system libraries of the WebKit build/.test(line));
    assert.ok(installLine >= 0, `${name} installs the system libraries of the WebKit build`);
    const installStep = extractStepBlock(lines, installLine);
    assert.doesNotMatch(installStep, /^\s+if:/m, `${name} installs system libraries even when the browser cache hits`);
    assert.doesNotMatch(installStep, /continue-on-error/, `${name} install-deps step must not swallow failures`);
    assert.match(
      installStep,
      /node "\$RUNNER_TEMP\/pw\/node_modules\/playwright-core\/cli\.js" install-deps webkit/,
      `${name} install-deps uses the pinned Playwright CLI that provisioned the browser`,
    );
    assert.match(installStep, /for attempt in 1 2 3; do/, `${name} bounds apt and install-deps retries`);
    assert.match(installStep, /Installing dependencies/, `${name} rejects a silent install-deps no-op`);
    assert.match(installStep, /Cannot install dependencies for/, `${name} rejects an unsupported host platform`);
    assert.match(installStep, /exit 1/, `${name} fails the step when every attempt fails`);
  }
});

test("macOS verify splits Quick Look checks into verify-quicklook and keeps release LTO intact (PD-466)", () => {
  const ci = readText(path.join(REPO, ".github/workflows/ci-full.yml"));
  const jobs = ci.slice(ci.indexOf("\njobs:\n") + 1).split(/\n(?= {2}[a-z][\w-]*:\s*(?:#.*)?\n)/).slice(1);
  const jobText = (name) => jobs.find((job) => job.startsWith(`  ${name}:`));
  const verify = jobText("verify");
  const verifyQl = jobText("verify-quicklook");
  assert.ok(verify && verifyQl, "ci-full.yml defines both verify and verify-quicklook");
  assert.doesNotMatch(verify, /run-quicklook-tests\.mjs/, "verify offloads Quick Look crate checks to verify-quicklook");
  assert.match(verifyQl, /run-quicklook-tests\.mjs/, "verify-quicklook runs Quick Look crate checks");
  assert.match(verifyQl, /build-quicklook-macos\.mjs --universal/, "verify-quicklook verifies universal Quick Look slices");
  assert.match(
    verifyQl.slice(0, verifyQl.indexOf("steps:")),
    /CARGO_PROFILE_RELEASE_LTO:\s*"off"[\s\S]*CARGO_PROFILE_RELEASE_CODEGEN_UNITS:\s*"16"/,
    "verify-quicklook shares release profile flags at job level so universal build reuses test artifacts (PD-262, PD-466)",
  );
  assert.match(verify, /build-quicklook-macos\.mjs --arch arm64/, "verify builds only the host-architecture Quick Look slice");
  assert.match(verify, /CARGO_PROFILE_RELEASE_LTO:\s*"off"/, "CI verify disables thin LTO to avoid runner timeouts");

  const release = readText(path.join(REPO, ".github/workflows/release.yml"));
  assert.doesNotMatch(release, /CARGO_PROFILE_RELEASE_LTO/, "release.yml keeps full Cargo.toml release LTO");
  assert.match(release, /CARGO_PROFILE_DEV_DEBUG:\s*"0"/, "release.yml disables dev debuginfo for faster gate tests");
  assert.match(release, /CARGO_PROFILE_TEST_DEBUG:\s*"0"/, "release.yml disables test debuginfo for faster gate tests");

  const apt = readText(path.join(REPO, ".github/actions/install-linux-deps/action.yml"));
  assert.match(apt, /\/etc\/apt\/apt\.conf\.d\/80-ci-network/, "install-linux-deps persists apt retry and timeout config");
  assert.match(apt, /timeout -k 10 \d+ apt-get update/, "install-linux-deps bounds apt-get update with timeout");
  assert.match(apt, /timeout -k 10 \d+ apt-get install/, "install-linux-deps bounds apt-get install with timeout");

  const security = readText(path.join(REPO, ".github/workflows/security.yml"));
  assert.match(security, /node scripts\/drop-suppressed-sarif\.mjs semgrep\.sarif/, "security.yml strips reviewed suppressions from Semgrep SARIF");

  assert.doesNotMatch(
    ci,
    /echo\s+"key=\$\(node scripts\/cargo-cache-key\.mjs/,
    "ci-full.yml must not embed cargo-cache-key.mjs inside echo (masks non-zero exit codes)",
  );
  const keyMatches = [...ci.matchAll(/id:\s*cargo-key[\s\S]*?echo "key=\$key" >> "\$GITHUB_OUTPUT"/g)];
  assert.equal(keyMatches.length, 2, "ci-full.yml has two guarded cargo-key resolution steps");
  for (const [block] of keyMatches) {
    assert.match(block, /set -euo pipefail/);
    assert.match(block, /key="\$\(node scripts\/cargo-cache-key\.mjs [^)]+\)"/);
    assert.match(block, /test -n "\$key"/);
  }
});

test("macOS jobs pin explicit runner labels, fail-open gate documentation-only diffs and run bundle gates", () => {
  const ci = readText(path.join(REPO, ".github/workflows/ci-full.yml"));
  const release = readText(path.join(REPO, ".github/workflows/release.yml"));
  for (const rel of allCiYaml) {
    const text = readText(path.join(REPO, rel));
    assert.doesNotMatch(text, /\bmacos-latest\b/, `${rel} must not use the moving macos-latest label`);
    for (const match of text.matchAll(/^\s*(?:runs-on|runner):\s*(macos-[^\s#]+)\s*$/gm)) {
      assert.match(match[1], /^macos-\d+(?:-\d+)?(?:-intel)?$/, `${rel} pins an explicit macOS runner version (${match[1]})`);
    }
  }
  assert.doesNotMatch(ci, /macos-latest/, "ci-full.yml must pin explicit macOS runner labels");
  assert.doesNotMatch(release, /macos-latest/, "release.yml must pin explicit macOS runner labels");

  const jobs = ci.slice(ci.indexOf("\njobs:\n") + 1).split(/\n(?= {2}[a-z][\w-]*:\s*(?:#.*)?\n)/).slice(1);
  const jobText = (name) => jobs.find((job) => job.startsWith(`  ${name}:`));
  for (const name of ["verify", "verify-quicklook"]) {
    const job = jobText(name);
    assert.ok(job, `ci-full.yml defines ${name}`);
    assert.match(job, /^ {4}runs-on:\s*macos-15\s*$/m, `${name} pins the macOS runner label`);
    assert.match(job, /^ {4}timeout-minutes:\s+\d+/m, `${name} sets an explicit timeout`);
    assert.match(job, /id:\s*paths/, `${name} computes a path-gated decision`);
    assert.match(job, /EXPECTED_SHA:\s*\$\{\{\s*inputs\.expected_sha\s*\}\}/, `${name} forces unconditional execution when called from release.yml`);
    assert.match(job, /REF_TYPE:\s*\$\{\{\s*github\.ref_type\s*\}\}/, `${name} never skips on tag pushes`);
    assert.match(job, /git diff --name-only/, `${name} uses a git diff for path gating`);
    assert.match(job, /0000000000000000000000000000000000000000/, `${name} treats an unknown base as needing the job`);
    assert.match(job, /docs\/\*\|docs-site\/\*\|/, `${name} skips only documentation-only diffs`);
    const stepStart = job.indexOf("    steps:\n");
    assert.ok(stepStart >= 0, `${name} defines steps`);
    const steps = job
      .slice(stepStart + "    steps:\n".length)
      .split(/\n(?= {6}- )/);
    const gateIndex = steps.findIndex((step) => step.includes("- name: Decide whether macOS verification is needed"));
    assert.ok(gateIndex >= 0, `${name} has the macOS path gate step`);
    assert.ok(steps.length > gateIndex + 1, `${name} has steps after the path gate`);
    for (const step of steps.slice(gateIndex + 1)) {
      assert.match(
        step,
        /^ {8}if: steps\.paths\.outputs\.run == 'true'/m,
        `${name}: every step after the path gate is conditional, not skipped as a job`,
      );
    }
  }

  const verify = jobText("verify");
  const verifyQl = jobText("verify-quicklook");
  assert.match(verify, /verify-macos-bundle\.mjs "\$APP" --arch arm64 --dmg "\$\{DMGS\[0\]\}"/, "verify checks the app and dmg bundle");
  assert.doesNotMatch(verify, /for ext in hwp hwpx docx odt xlsx ods pptx odp pdf/, "verify checks every association from tauri.conf through verify-macos-bundle, not a partial extension list (PD-661)");
  assert.match(verify, /verify-quicklook-runtime\.mjs target\/release\/bundle\/macos\/ConsorsOffice\.app/, "verify registers and renders the extensions");
  assert.match(verify, /--allow-runtime-unavailable/, "hosted verify bounds registration and render attempts instead of hanging");
  assert.match(verify, /field-01\.hwp/);
  assert.match(verify, /form-002\.hwpx/);
  assert.match(verify, /if: steps\.paths\.outputs\.run == 'true' && vars\.MACOS_SMOKE != 'off'/, "the smoke skip variable composes with the path gate");
  assert.match(
    verifyQl,
    /verify-quicklook-bundle\.mjs --plug-ins target\/quicklook\/PlugIns --archs arm64,x86_64/,
    "verify-quicklook routes the staged universal extensions through the shared bundle verifier",
  );
  assert.doesNotMatch(verifyQl, /codesign --verify --strict "\$appex"/, "verify-quicklook has no inline partial verification loop");
  assert.doesNotMatch(verifyQl, /lipo -verify_arch/);
  const quicklookBuildAt = verifyQl.indexOf("build-quicklook-macos.mjs --universal");
  const quicklookGateAt = verifyQl.indexOf("verify-quicklook-runtime.mjs --plug-ins-dir target/quicklook/PlugIns");
  assert.ok(quicklookBuildAt > 0 && quicklookGateAt > quicklookBuildAt, "verify-quicklook runs the runtime hard gate after building the staged extensions");
  assert.match(verifyQl, /field-01\.hwp/);
  assert.match(verifyQl, /form-002\.hwpx/);
  assert.doesNotMatch(verifyQl, /--allow-runtime-unavailable/, "verify-quicklook keeps registration and thumbnail checks as hard failures");
  assert.doesNotMatch(verifyQl, /qlmanage[^\n]*-p\b/, "verify-quicklook never uses the hanging preview mode");
  const pushGate = readText(path.join(REPO, ".github/workflows/ci.yml"));
  assert.doesNotMatch(pushGate, /verify-quicklook|verify-quicklook-runtime\.mjs/, "the macOS Quick Look hard gate stays in the full gate, not the push gate");
  const quicklookVerifier = readText(path.join(REPO, "scripts/verify-quicklook-bundle.mjs"));
  assert.match(quicklookVerifier, /codesign", \["--verify", "--deep", "--strict", appex\]/, "the verifier checks deep strict signatures");
  assert.match(quicklookVerifier, /lipoArchsArgs/, "the verifier checks the architecture list");
  assert.match(quicklookVerifier, /lipoVerifyArchArgs\(executable, arch\)/, "the verifier asserts each expected slice with lipo -verify_arch");
  assert.match(quicklookVerifier, /trueEntitlementKeys/, "the verifier asserts the sandbox entitlement keys");

  assert.match(release, /runner: macos-15\n/);
  assert.match(release, /runner: macos-15-intel\n/);
  const releaseMacos = release.slice(release.indexOf("  release-macos:"), release.indexOf("  build-windows-release:"));
  assert.match(releaseMacos, /verify-macos-bundle\.mjs "\$APP" --arch "\$ARCHS" --dmg "\$\{DMGS\[0\]\}"/, "release checks the app and dmg bundle");
});

test("every macOS runner job pins an explicit label and a timeout, with no duplicated mac PR job (PD-682)", () => {
  const splitJobs = (text) =>
    text.slice(text.indexOf("\njobs:\n") + 1).split(/\n(?= {2}[a-z][\w-]*:\s*(?:#.*)?\n)/).slice(1);
  const macJobs = [];
  for (const rel of workflows) {
    const text = readText(path.join(REPO, rel));
    for (const job of splitJobs(text)) {
      const name = job.match(/^ {2}([\w-]+):/)[1];
      const runsOn = job.match(/^ {4}runs-on:\s*(.+?)\s*$/m)?.[1] ?? "";
      const isMac =
        runsOn.startsWith("macos-") ||
        (runsOn === "${{ matrix.runner }}" && /^\s+runner:\s*macos-/m.test(job));
      if (!isMac) continue;
      macJobs.push(`${rel}:${name}`);
      const timeout = job.match(/^ {4}timeout-minutes:\s*([1-9]\d*)\s*$/m);
      assert.ok(timeout, `${rel}:${name} sets an explicit positive timeout-minutes`);
      if (runsOn.startsWith("macos-")) {
        assert.match(runsOn, /^macos-\d+(?:-\d+)?(?:-intel)?$/, `${rel}:${name} pins a versioned macOS label`);
      }
    }
  }
  assert.deepEqual(
    macJobs.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    [
      ".github/workflows/ci-full.yml:verify",
      ".github/workflows/ci-full.yml:verify-quicklook",
      ".github/workflows/release.yml:release-macos",
    ],
    "macOS runner jobs stay in the full gate and release; there is no macOS PR job to merge or duplicate",
  );
  const ci = readText(path.join(REPO, ".github/workflows/ci.yml"));
  assert.doesNotMatch(ci, /^\s{4}runs-on:\s*macos-/m, "ci.yml stays a Linux push/PR gate with no macOS runner job");

  for (const rel of [".github/workflows/ci-full.yml", ".github/workflows/release.yml"]) {
    const text = readText(path.join(REPO, rel));
    const trigger = text.slice(0, text.indexOf("\nconcurrency:\n"));
    assert.doesNotMatch(
      trigger,
      /^\s{2,}paths(?:-ignore)?:/m,
      `${rel} keeps path gating inside the job so a skipped macOS check still reports instead of staying pending`,
    );
  }
});

function extractMacosGateScript(job, label) {
  const lines = job.split("\n");
  const start = lines.findIndex((line) => /^ {6}- name: Decide whether macOS verification is needed\s*$/.test(line));
  assert.ok(start >= 0, `${label} has the macOS path gate step`);
  let end = start + 1;
  while (end < lines.length && !/^ {6}- /.test(lines[end])) end += 1;
  const step = lines.slice(start, end);
  const runIndex = step.findIndex((line) => /^ {8}run: \|\s*$/.test(line));
  assert.ok(runIndex >= 0, `${label} path gate runs a shell script`);
  const scriptLines = [];
  for (const line of step.slice(runIndex + 1)) {
    if (line.trim() === "") {
      scriptLines.push("");
      continue;
    }
    assert.ok(line.startsWith("          "), `${label} gate script is indented under run: |`);
    scriptLines.push(line.slice(10));
  }
  return `${scriptLines.join("\n").trimEnd()}\n`;
}

test("macOS path gates fail open and skip only documentation-only diffs (PD-682)", () => {
  const ciFull = readText(path.join(REPO, ".github/workflows/ci-full.yml"));
  const jobs = ciFull.slice(ciFull.indexOf("\njobs:\n") + 1).split(/\n(?= {2}[a-z][\w-]*:\s*(?:#.*)?\n)/).slice(1);
  const jobText = (name) => jobs.find((job) => job.startsWith(`  ${name}:`));
  const gates = ["verify", "verify-quicklook"].map((name) => {
    const job = jobText(name);
    assert.ok(job, `ci-full.yml defines ${name}`);
    const header = job.slice(0, job.indexOf("    steps:\n"));
    assert.doesNotMatch(header, /^ {4}if:/m, `${name} must not skip the whole job and leave a required check pending`);
    const script = extractMacosGateScript(job, name);
    assert.match(script, /^run=true$/m, `${name} defaults to running`);
    assert.match(script, /^\s+run=false$/m, `${name} can skip only after a validated diff`);
    assert.match(script, /echo "run=\$run" >> "\$GITHUB_OUTPUT"/, `${name} always reports its decision`);
    assert.match(script, /docs\/\*\|docs-site\/\*\|/, `${name} classifies documentation paths as irrelevant`);
    return [name, script];
  });
  assert.equal(gates[0][1], gates[1][1], "both macOS full-gate jobs share the same fail-open path gate");
  const gateScript = gates[0][1];

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ci-macos-gate-"));
  try {
    const git = (args) => {
      const result = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
      assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
      return result.stdout.trim();
    };
    git(["init", "-q"]);
    git(["config", "user.email", "ci-test@example.invalid"]);
    git(["config", "user.name", "CI Test"]);
    const write = (rel, content) => {
      const full = path.join(dir, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content);
    };
    const commit = (files, message) => {
      git(["add", ...files]);
      git(["commit", "-q", "-m", message]);
      return git(["rev-parse", "HEAD"]);
    };

    write("docs/a.md", "# A\n");
    const base = commit(["docs/a.md"], "docs base");
    write("docs/b.md", "# B\n");
    const docsHead = commit(["docs/b.md"], "docs only");
    write("README.md", "# Root\n");
    const rootDocsHead = commit(["README.md"], "root markdown only");
    write("docs-site/page.md", "# Page\n");
    const docsSiteHead = commit(["docs-site/page.md"], "docs site only");
    write("src/app.js", "export const value = 1;\n");
    const codeHead = commit(["src/app.js"], "code change");
    write("src/app.js", "export const value = 2;\n");
    write("docs/a.md", "# A changed\n");
    const mixedHead = commit(["src/app.js", "docs/a.md"], "docs and code");

    const push = (before, head, extra = {}) => ({
      EVENT_NAME: "push",
      REF_TYPE: "branch",
      EXPECTED_SHA: "",
      PR_BASE_SHA: "",
      PUSH_BEFORE: before,
      HEAD_SHA: head,
      ...extra,
    });
    const pullRequest = (baseSha, head, extra = {}) => ({
      EVENT_NAME: "pull_request",
      REF_TYPE: "branch",
      EXPECTED_SHA: "",
      PR_BASE_SHA: baseSha,
      PUSH_BEFORE: "",
      HEAD_SHA: head,
      ...extra,
    });
    const cases = [
      ["push docs-only skips", push(base, docsHead), false],
      ["push root markdown-only skips", push(base, rootDocsHead), false],
      ["push docs-site-only skips", push(base, docsSiteHead), false],
      ["PR docs-only skips", pullRequest(base, docsHead), false],
      ["push code change runs", push(base, codeHead), true],
      ["PR code change runs", pullRequest(base, codeHead), true],
      ["mixed docs and code runs", push(base, mixedHead), true],
      ["empty diff fails open", push(base, base), true],
      ["unknown base fails open", push("f".repeat(40), docsHead), true],
      ["zero base fails open", push("0".repeat(40), docsHead), true],
      ["malformed base fails open", push("not-a-sha", docsHead), true],
      ["non-ancestor base fails open", push(codeHead, base), true],
      ["unknown head fails open", push(base, "e".repeat(40)), true],
      ["release expected_sha runs unconditionally", push(base, docsHead, { EXPECTED_SHA: "0123456789abcdef0123456789abcdef01234567" }), true],
      ["tag push runs unconditionally", push(base, docsHead, { REF_TYPE: "tag" }), true],
      ["schedule runs unconditionally", push(base, docsHead, { EVENT_NAME: "schedule" }), true],
      ["manual dispatch runs unconditionally", push(base, docsHead, { EVENT_NAME: "workflow_dispatch" }), true],
    ];

    let counter = 0;
    for (const [label, envOverrides, expected] of cases) {
      const outFile = path.join(dir, `github-output-${counter}.txt`);
      counter += 1;
      fs.writeFileSync(outFile, "");
      const result = spawnSync("bash", ["-c", gateScript], {
        cwd: dir,
        encoding: "utf8",
        env: {
          ...process.env,
          GITHUB_OUTPUT: outFile,
          EVENT_NAME: "",
          REF_TYPE: "branch",
          EXPECTED_SHA: "",
          PR_BASE_SHA: "",
          PUSH_BEFORE: "",
          HEAD_SHA: "",
          ...envOverrides,
        },
      });
      assert.equal(result.status, 0, `${label}: gate script failed: ${result.stderr}`);
      const output = fs.readFileSync(outFile, "utf8");
      const match = output.match(/^run=(true|false)$/m);
      assert.ok(match, `${label}: gate wrote run output (${JSON.stringify(output)})`);
      assert.equal(match[1] === "true", expected, `${label}: expected run=${expected}`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Linux artifact jobs pin the oldest runner and verify package contents, GLIBC ceiling and the AppImage smoke (PD-522)", () => {
  const ci = readText(path.join(REPO, ".github/workflows/ci-full.yml"));
  const jobs = ci.slice(ci.indexOf("\njobs:\n") + 1).split(/\n(?= {2}[a-z][\w-]*:\s*(?:#.*)?\n)/).slice(1);
  const jobText = (name) => jobs.find((job) => job.startsWith(`  ${name}:`));
  const verifyLinux = jobText("verify-linux");
  assert.ok(verifyLinux, "ci-full.yml defines verify-linux");
  assert.match(verifyLinux, /^\s{4}runs-on:\s*ubuntu-22\.04\s*$/m, "verify-linux builds shipped packages on the glibc 2.35 baseline");
  assert.match(verifyLinux, /node scripts\/verify-linux-bundles\.mjs linux-x64/);
  assert.match(verifyLinux, /node scripts\/check-linux-glibc\.mjs target\/release\/ConsorsOffice/);
  assert.match(verifyLinux, /expected exactly one \$\{pattern\}/, "verify-linux fails when any artifact type is missing or duplicated");
  assert.match(verifyLinux, /target\/release\/bundle\/appimage\/\*\.AppImage/);
  assert.match(verifyLinux, /target\/release\/bundle\/deb\/\*\.deb/);
  assert.match(verifyLinux, /target\/release\/bundle\/rpm\/\*\.rpm/);
  assert.match(verifyLinux, /APPIMAGE_EXTRACT_AND_RUN=1 timeout -k 5 \d+ xvfb-run -a/);
  assert.match(verifyLinux, /"\$APPIMAGE" --smoke/, "the AppImage smoke runs the headless smoke steps");
  assert.match(verifyLinux, /id:\s*appimage-smoke\s*\n/);
  assert.match(verifyLinux, /name:\s*consorsoffice-linux-appimage-smoke-logs/);
  assert.match(verifyLinux, /if:\s*failure\(\)\s*&&\s*steps\.appimage-smoke\.outcome\s*==\s*'failure'/);

  const apt = readText(path.join(REPO, ".github/actions/install-linux-deps/action.yml"));
  assert.match(apt, /^\s+desktop-file-utils\s*$/m, "install-linux-deps provides desktop-file-validate");

  const release = readText(path.join(REPO, ".github/workflows/release.yml"));
  assert.match(release, /- platform: linux-x64\n\s+runner: ubuntu-22\.04\n/, "linux-x64 release builds on ubuntu-22.04");
  assert.match(release, /- platform: linux-arm64\n\s+runner: ubuntu-22\.04-arm\n/, "linux-arm64 release builds on the arm64 22.04 image");
  assert.doesNotMatch(release, /platform: linux-(?:x64|arm64)\n\s+runner: ubuntu-latest/);
});

test("rhwp-upstream-check workflow stays read-only, scheduled, and pinned to Ubuntu 22.04 WebKit HWP verification", () => {
  assert.deepEqual(verifyBumpWorkflowContract(REPO), []);
  const wf = readText(path.join(REPO, ".github/workflows/rhwp-upstream-check.yml"));
  assert.match(wf, /^ {4}runs-on:\s*ubuntu-22\.04\s*$/m, "rhwp-upstream-check runs on ubuntu-22.04");
  assert.doesNotMatch(wf, /ubuntu-latest/, "rhwp-upstream-check pins explicit Ubuntu runner image");
  assert.match(wf, /key:\s*webkit-\$\{\{\s*runner\.os\s*\}\}-ubuntu-22\.04-\$\{\{\s*runner\.arch\s*\}\}-pw-\$\{\{\s*env\.PLAYWRIGHT_VERSION\s*\}\}/);
  assert.match(wf, /--stage-bundle/, "rhwp-upstream-check stages isolated candidate hwp-studio bundle");
  assert.match(wf, /--report-only/, "rhwp-upstream-check renders final verification report");
  assert.match(wf, /--fail-on-candidate-failure/, "rhwp-upstream-check fails closed on candidate build or HWP test failure");
});

test("cross-platform Rust jobs cover Linux and Windows check, test and Clippy on the full gate", () => {
  const splitJobs = (text) =>
    text.slice(text.indexOf("\njobs:\n") + 1).split(/\n(?= {2}[a-z][\w-]*:\s*(?:#.*)?\n)/).slice(1);
  const ciFull = readText(path.join(REPO, ".github/workflows/ci-full.yml"));
  const jobText = (name) => splitJobs(ciFull).find((job) => job.startsWith(`  ${name}:`));
  const clippyEngine = /cargo clippy --workspace --exclude consorsoffice-desktop --all-targets -- -D warnings/;
  const testEngine = /cargo test --workspace --exclude consorsoffice-desktop/;

  const checksRust = jobText("checks-rust");
  const rustLinux = jobText("rust-linux");
  const rustWindows = jobText("rust-windows");
  assert.ok(checksRust && rustLinux && rustWindows, "ci-full.yml defines the Rust gate jobs");
  for (const [label, job] of [
    ["checks-rust", checksRust],
    ["rust-linux", rustLinux],
    ["rust-windows", rustWindows],
  ]) {
    assert.match(job, /^\s{4}timeout-minutes:\s+\d+/m, `${label} has an explicit timeout`);
  }

  assert.match(checksRust, /^\s{4}runs-on:\s*ubuntu-latest\s*$/m);
  assert.match(checksRust, /cargo fmt --all -- --check/);
  assert.match(checksRust, clippyEngine);
  assert.match(checksRust, testEngine);
  assert.match(checksRust, /cargo run -p consorsoffice-app -- --self-test/);

  assert.match(rustLinux, /^\s{4}runs-on:\s*ubuntu-latest\s*$/m);
  assert.match(rustLinux, clippyEngine, "Linux engine Clippy gate remains enabled");
  assert.match(rustLinux, testEngine, "Linux engine test suite remains enabled");

  assert.match(rustWindows, /^\s{4}runs-on:\s*windows-latest\s*$/m);
  assert.match(rustWindows, /check-windows-webview2\.ps1/);
  assert.match(rustWindows, /cargo check --workspace --all-targets/);
  assert.match(rustWindows, clippyEngine, "Windows engine Clippy gate matches Linux scope");
  assert.match(rustWindows, /cargo test --workspace\n/, "Windows runs the workspace test suite");
  const timeout = Number(rustWindows.match(/^\s{4}timeout-minutes:\s+(\d+)/m)[1]);
  assert.ok(timeout >= 60, `Windows Rust timeout ${timeout}m leaves room for Clippy, check and tests`);

  for (const name of ["verify-linux", "verify-windows"]) {
    const job = jobText(name);
    assert.match(job, /cargo clippy -p consorsoffice-desktop --all-targets -- -D warnings/, `${name} keeps desktop shell Clippy`);
  }

  const ci = readText(path.join(REPO, ".github/workflows/ci.yml"));
  const pushRust = ci.slice(ci.indexOf("\n  rust-clippy:\n"));
  assert.match(pushRust, /^\s{4}runs-on:\s*ubuntu-latest\s*$/m);
  assert.match(pushRust, clippyEngine, "push gate stays a lightweight Linux Clippy job");
});

test("workflow matrix and concurrency hygiene keep parallel jobs bounded and cancellable", () => {
  for (const rel of workflows) {
    const lines = readText(path.join(REPO, rel)).split("\n");
    for (let i = 0; i < lines.length; i += 1) {
      if (!/^ {4}strategy:\s*$/.test(lines[i])) continue;
      const block = [];
      for (let j = i + 1; j < lines.length; j += 1) {
        if (lines[j].trim() !== "" && lines[j].search(/\S/) <= 4) break;
        block.push(lines[j]);
      }
      assert.match(
        block.join("\n"),
        /^ {6}fail-fast:\s*false\s*$/m,
        `${rel}: strategy at line ${i + 1} must set fail-fast: false`,
      );
    }
  }

  const concurrencyBlock = (rel) => {
    const text = readText(path.join(REPO, rel));
    return text.slice(text.indexOf("\nconcurrency:\n") + 1, text.indexOf("\njobs:\n"));
  };
  assert.match(
    concurrencyBlock(".github/workflows/ci.yml"),
    /^\s{2}cancel-in-progress:\s*\$\{\{\s*github\.ref\s*!=\s*'refs\/heads\/main'\s*\}\}\s*$/m,
    "push gate cancels superseded non-main runs",
  );
  assert.match(
    concurrencyBlock(".github/workflows/security.yml"),
    /^\s{2}cancel-in-progress:\s*\$\{\{\s*github\.ref\s*!=\s*'refs\/heads\/main'\s*\}\}\s*$/m,
    "security scan cancels superseded non-main runs",
  );
  assert.match(
    concurrencyBlock(".github/workflows/dependency-audit.yml"),
    /^\s{2}cancel-in-progress:\s*\$\{\{\s*github\.event_name\s*==\s*'pull_request'\s*\}\}\s*$/m,
    "dependency audit cancels only superseded pull request runs",
  );
  assert.match(
    concurrencyBlock(".github/workflows/ci-full.yml"),
    /^\s{2}cancel-in-progress:\s*false\s*$/m,
    "nightly and release full gate runs are never cancelled",
  );
});

test("network retry settings cover every workflow with Cargo, npm or pip network steps", () => {
  const topEnv = (rel) => {
    const text = readText(path.join(REPO, rel));
    return text.slice(0, text.indexOf("\njobs:\n"));
  };
  for (const rel of [
    ".github/workflows/ci.yml",
    ".github/workflows/ci-full.yml",
    ".github/workflows/release.yml",
    ".github/workflows/dependency-audit.yml",
    ".github/workflows/fuzz-smoke.yml",
    ".github/workflows/size-probe.yml",
    ".github/workflows/rhwp-upstream-check.yml",
  ]) {
    assert.match(topEnv(rel), /^ {2}CARGO_NET_RETRY:\s*"10"\s*$/m, `${rel} retries Cargo network fetches`);
  }
  for (const rel of [
    ".github/workflows/ci.yml",
    ".github/workflows/ci-full.yml",
    ".github/workflows/release.yml",
    ".github/workflows/dependency-audit.yml",
    ".github/workflows/size-probe.yml",
    ".github/workflows/rhwp-upstream-check.yml",
    ".github/workflows/deploy-docs.yml",
  ]) {
    assert.match(topEnv(rel), /^ {2}npm_config_fetch_retries:\s*"10"\s*$/m, `${rel} retries npm network fetches`);
  }
  assert.match(
    readText(path.join(REPO, ".github/workflows/security.yml")),
    /pip" install [^\n]*--retries 3 --timeout 30/,
    "security scan bounds pip network retries",
  );
  assert.match(
    readText(path.join(REPO, ".github/actions/install-nextest/action.yml")),
    /curl [^\n]*--retry 3/,
    "nextest download retries transient failures",
  );
});
