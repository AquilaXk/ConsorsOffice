import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { verifyBumpWorkflowContract } from "./rhwp-bump-report.mjs";
import { HWP_STUDIO_UPSTREAM_TESTS } from "./ci-select-scope.mjs";
import { PLATFORMS } from "./release-assets.mjs";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function listYamlFiles(dirRel, { recursive = false } = {}) {
  const full = path.join(REPO, dirRel);
  if (!fs.existsSync(full)) return [];
  const results = [];
  const walk = (currentRel) => {
    for (const entry of fs.readdirSync(path.join(REPO, currentRel), { withFileTypes: true })) {
      const rel = path.posix.join(currentRel, entry.name);
      if (entry.isDirectory()) {
        if (recursive) walk(rel);
      } else if (entry.isFile() && (entry.name.endsWith(".yml") || entry.name.endsWith(".yaml"))) {
        results.push(rel);
      }
    }
  };
  walk(dirRel);
  return results.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

const workflows = listYamlFiles(".github/workflows");
const actions = listYamlFiles(".github/actions", { recursive: true });
const allCiYaml = [...workflows, ...actions];

const LOCAL_USE_RE = /^\.\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/;
const EXTERNAL_ACTION_RE =
  /^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*)@([0-9a-f]{40})\s+#\s+(v\d+\.\d+\.\d+)$/;
const DOCKER_ACTION_RE = /^docker:\/\/([^\s@]+)@sha256:([0-9a-f]{64})(?:\s+#\s+(v\d+\.\d+\.\d+))?$/;

function classifyActionUse(rawTarget) {
  const target = rawTarget.trim();
  if (target.startsWith("./")) {
    return LOCAL_USE_RE.test(target) && !target.slice(2).split("/").some((segment) => segment === "." || segment === "..")
      ? { kind: "local", path: target.slice(2) }
      : { kind: "invalid", reason: "local target must stay inside the repository without '.' or '..' segments" };
  }
  if (target.startsWith("docker://")) {
    const match = target.match(DOCKER_ACTION_RE);
    return match
      ? { kind: "docker", image: match[1], digest: match[2], version: match[3] }
      : { kind: "invalid", reason: "docker:// action must pin a lowercase sha256 digest" };
  }
  const match = target.match(EXTERNAL_ACTION_RE);
  return match
    ? { kind: "external", action: match[1], sha: match[2], version: match[3] }
    : { kind: "invalid", reason: "external action must be pinned to a 40-char commit SHA with a # vX.Y.Z comment" };
}

const REPO_PATH_RE =
  /(?<![A-Za-z0-9_./-])((?:scripts|\.github\/(?:workflows|actions)|apps\/[A-Za-z0-9_-]+|crates\/[A-Za-z0-9_-]+)\/[A-Za-z0-9_./@-]+\.(?:mjs|sh|ps1|json|yml|yaml|toml|rs))(?![A-Za-z0-9_/-])/g;

test("every external GitHub Action is pinned to a 40-char commit SHA with a consistent version comment", () => {
  assert.ok(workflows.length >= 2);
  const counts = { local: 0, docker: 0, external: 0 };
  const versionToSha = new Map();
  const shaToVersion = new Map();
  for (const rel of allCiYaml) {
    const lines = readText(path.join(REPO, rel)).split("\n");
    for (let i = 0; i < lines.length; i += 1) {
      const match = lines[i].match(/^\s*(?:-\s*)?uses:\s*(.+?)\s*$/);
      if (!match) continue;
      const target = match[1];
      const parsed = classifyActionUse(target);
      assert.notEqual(parsed.kind, "invalid", `${rel}:${i + 1} action '${target}': ${parsed.reason}`);
      counts[parsed.kind] += 1;
      if (parsed.kind === "local") {
        const localFile =
          parsed.path.endsWith(".yml") || parsed.path.endsWith(".yaml")
            ? path.join(REPO, parsed.path)
            : path.join(REPO, parsed.path, "action.yml");
        assert.ok(fs.existsSync(localFile), `${rel}:${i + 1} local target '${target}' is missing (${localFile})`);
        continue;
      }
      const pinKey = parsed.kind === "docker" ? `docker://${parsed.image}` : parsed.action;
      const pinSha = parsed.kind === "docker" ? parsed.digest : parsed.sha;
      if (parsed.version === undefined) continue;
      const versionKey = `${pinKey}@${parsed.version}`;
      const previousSha = versionToSha.get(versionKey);
      assert.ok(
        previousSha === undefined || previousSha === pinSha,
        `${rel}:${i + 1} '${pinKey}' version comment # ${parsed.version} disagrees with an earlier pin`,
      );
      versionToSha.set(versionKey, pinSha);
      const shaKey = `${pinKey}@${pinSha}`;
      const previousVersion = shaToVersion.get(shaKey);
      assert.ok(
        previousVersion === undefined || previousVersion === parsed.version,
        `${rel}:${i + 1} '${pinKey}' SHA is documented as both # ${previousVersion} and # ${parsed.version}`,
      );
      shaToVersion.set(shaKey, parsed.version);
    }
  }
  assert.ok(counts.local >= 1, "local action references were not scanned");
  assert.ok(counts.external >= 1, "external action references were not scanned");
});

test("action pinning contract rejects floating refs and requires container image digests", () => {
  const sha = "a".repeat(40);
  const digest = "b".repeat(64);
  assert.deepEqual(classifyActionUse("./.github/actions/example"), { kind: "local", path: ".github/actions/example" });
  assert.deepEqual(classifyActionUse(`example/action@${sha} # v1.2.3`), {
    kind: "external",
    action: "example/action",
    sha,
    version: "v1.2.3",
  });
  assert.deepEqual(classifyActionUse(`docker://example/image:1.2@sha256:${digest}`), {
    kind: "docker",
    image: "example/image:1.2",
    digest,
    version: undefined,
  });
  assert.equal(classifyActionUse(`docker://example/image:1.2@sha256:${digest} # v1.2.3`).version, "v1.2.3");
  for (const bad of [
    "example/action@v1.2.3",
    "example/action@main",
    `example/action@${sha}`,
    `example/action@${sha} # main`,
    `example/action@${sha} # v1.2`,
    `example/action@${sha} # v1.2.3-rc.1`,
    "docker://example/image:1.2",
    `docker://example/image@sha256:${digest.slice(0, 63)}`,
    `docker://example/image@sha256:${"B".repeat(64)}`,
    `docker://@sha256:${digest}`,
    "./../outside/action",
    "./.github/./actions/example",
  ]) {
    assert.equal(classifyActionUse(bad).kind, "invalid", `expected invalid uses target: ${bad}`);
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
        const timeout = job.match(/^ {4}timeout-minutes:\s+(\d+)\s*$/m);
        assert.ok(timeout, `${rel} job '${jobName}' must set an explicit integer timeout-minutes`);
        const minutes = Number(timeout[1]);
        assert.ok(minutes >= 1 && minutes <= 360, `${rel} job '${jobName}' timeout ${minutes}m must stay within 1..360 minutes`);
      }
    }
  }
});

function parsePermissionEntries(lines, startIndex, indent, context) {
  const entries = {};
  const prefix = " ".repeat(indent);
  for (let i = startIndex; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trim() === "") continue;
    if (!line.startsWith(prefix) || line[indent] === " ") break;
    const match = line.slice(indent).match(/^([a-z][a-z-]*):\s*(\S+)\s*$/);
    assert.ok(match, `${context}: malformed permissions line '${line}'`);
    entries[match[1]] = match[2];
  }
  return entries;
}

test("workflow defaults are read-only and write scopes stay pinned to the jobs that need them", () => {
  const splitJobs = (text) =>
    text.slice(text.indexOf("\njobs:\n") + 1).split(/\n(?= {2}[a-z][\w-]*:\s*(?:#.*)?\n)/).slice(1);
  const expectedJobPermissions = {
    ".github/workflows/ci-full.yml": {
      "notify-failure": { contents: "read", issues: "write" },
    },
    ".github/workflows/deploy-docs.yml": {
      build: { contents: "read" },
      deploy: { pages: "write", "id-token": "write" },
    },
    ".github/workflows/release.yml": {
      "full-gate": { contents: "read", issues: "write" },
      "build-windows-release": { contents: "read", "id-token": "write", attestations: "write" },
      "publish-release": { contents: "write", "pull-requests": "read" },
      "release-timings": { contents: "read", actions: "read" },
    },
  };

  for (const rel of workflows) {
    const text = readText(path.join(REPO, rel));
    const lines = text.split("\n");
    const topIndex = lines.findIndex((line) => /^permissions:/.test(line));
    assert.ok(topIndex >= 0, `${rel} must declare top-level permissions`);
    assert.equal(lines[topIndex], "permissions:", `${rel} must use block permissions instead of inline write-all/read-all`);
    assert.deepEqual(
      parsePermissionEntries(lines, topIndex + 1, 2, `${rel}:permissions`),
      { contents: "read" },
      `${rel} must keep top-level permissions read-only`,
    );

    for (const job of splitJobs(text)) {
      const jobName = job.match(/^ {2}([\w-]+):/)[1];
      const key = `${rel}:${jobName}`;
      const jobLines = job.split("\n");
      const permissionIndex = jobLines.findIndex((line) => /^ {4}permissions:/.test(line));
      let actual;
      if (permissionIndex >= 0) {
        assert.equal(
          jobLines[permissionIndex],
          "    permissions:",
          `${key} must declare block permissions instead of inline write-all/read-all`,
        );
        actual = parsePermissionEntries(jobLines, permissionIndex + 1, 6, key);
      }
      assert.deepEqual(
        actual,
        expectedJobPermissions[rel]?.[jobName],
        `${key} has an unexpected job-level permission block`,
      );
    }
  }
});

test("workflows never use privileged untrusted triggers such as pull_request_target or workflow_run", () => {
  for (const rel of allCiYaml) {
    const text = readText(path.join(REPO, rel));
    for (const trigger of ["pull_request_target", "workflow_run", "issue_comment", "repository_dispatch"]) {
      assert.doesNotMatch(text, new RegExp(`^ {0,2}${trigger}:`, "m"), `${rel} must not trigger on ${trigger}`);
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
          /save-if:\s*\$\{\{\s*github\.event_name\s*!=\s*'pull_request'(?:\s*&&\s*(?:\(\s*inputs\.cache-mainline-only\s*!=\s*'true'\s*\|\|\s*)?github\.ref\s*==\s*'refs\/heads\/main'\s*\)?)?\s*\}\}/,
          `${rel}:${i + 1} Swatinem/rust-cache must set save-if to keep pull_request runs read-only (or mainline-only)`,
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

test("workflow caches include lockfile or pinned tool versions and restore compiled artifacts only by exact key", () => {
  const splitJobs = (text) =>
    text.slice(text.indexOf("\njobs:\n") + 1).split(/\n(?= {2}[a-z][\w-]*:\s*(?:#.*)?\n)/).slice(1);
  const jobName = (job) => job.match(/^ {2}([\w-]+):/)[1];
  const stepLines = (job) => job.split("\n");
  const stepBlockById = (job, id) => {
    const lines = stepLines(job);
    const index = lines.findIndex((line) => {
      const match = /^\s*id:\s*(.+?)\s*$/.exec(line);
      return match?.[1] === id;
    });
    assert.ok(index >= 0, `step id '${id}' exists`);
    return extractStepBlock(lines, index);
  };

  const setupNode = readText(path.join(REPO, ".github/actions/setup-node-ci/action.yml"));
  const npmKey =
    "npm-${{ runner.os }}-${{ runner.arch }}-${{ hashFiles('apps/hwp-studio/package-lock.json', 'scripts/tauri-cli/package-lock.json') }}";
  assert.equal(setupNode.split(`key: ${npmKey}`).length - 1, 2, "both npm cache paths key on the installed lockfile hashes");
  const npmRestore =
    "restore-keys: |\n          npm-${{ runner.os }}-${{ runner.arch }}-";
  assert.equal(setupNode.split(npmRestore).length - 1, 2, "both npm cache paths fall back only within the same OS and architecture");
  assert.match(setupNode, /cache_dir="\$\(npm config get cache\)"/, "the npm cache path is resolved from npm itself");
  assert.match(setupNode, /path:\s*\$\{\{\s*steps\.cache-dir\.outputs\.dir\s*\}\}/, "the npm cache stores only the package manager cache directory");
  assert.doesNotMatch(setupNode, /node_modules|target\/|dist\//, "the npm cache never carries installed dependency trees or build output");
  for (const lockRel of ["apps/hwp-studio/package-lock.json", "scripts/tauri-cli/package-lock.json"]) {
    assert.ok(fs.existsSync(path.join(REPO, lockRel)), `${lockRel} exists for the npm cache key`);
  }

  for (const rel of workflows) {
    for (const job of splitJobs(readText(path.join(REPO, rel)))) {
      if (!/npm ci\b|build-hwp-studio\.mjs/.test(job)) continue;
      const name = jobName(job);
      const lines = stepLines(job);
      const setupIndex = lines.findIndex((line) => line.includes("./.github/actions/setup-node-ci"));
      assert.ok(setupIndex >= 0, `${rel}:${name} sets up Node through the shared action`);
      assert.match(
        extractStepBlock(lines, setupIndex),
        /^\s+cache:\s*"true"\s*$/m,
        `${rel}:${name} runs npm ci and must enable the read-only-safe npm cache`,
      );
    }
  }

  const ciFull = readText(path.join(REPO, ".github/workflows/ci-full.yml"));
  const ciFullJobs = Object.fromEntries(splitJobs(ciFull).map((job) => [jobName(job), job]));
  assert.match(
    stepBlockById(ciFullJobs.verify, "cargo-key"),
    /node scripts\/cargo-cache-key\.mjs Cargo\.toml Cargo\.lock apps\/quicklook\/rust\/Cargo\.toml apps\/quicklook\/rust\/Cargo\.lock/,
    "the macOS fallback cache key covers every cached workspace manifest and lockfile",
  );
  assert.match(
    stepBlockById(ciFullJobs["verify-windows"], "cargo-key"),
    /node scripts\/cargo-cache-key\.mjs Cargo\.toml Cargo\.lock/,
    "the Windows fallback cache key covers the workspace manifest and lockfile",
  );
  for (const [name, id, prefix] of [
    ["verify", "macos-rust-fallback", "macos-rust-fallback"],
    ["verify-windows", "win-rust-fallback", "win-rust-fallback"],
  ]) {
    const restore = stepBlockById(ciFullJobs[name], id);
    assert.match(
      restore,
      new RegExp(`key:\\s*${prefix}-\\$\\{\\{\\s*steps\\.rust\\.outputs\\.version\\s*\\}\\}-\\$\\{\\{\\s*steps\\.cargo-key\\.outputs\\.key\\s*\\}\\}`),
      `${name} restores the fallback cache only for the exact lockfile digest`,
    );
    assert.doesNotMatch(restore, /^\s+restore-keys:/m, `${name} must not partially restore compiled Rust artifacts across lockfile changes`);
  }
  for (const rel of allCiYaml) {
    if (rel === ".github/actions/setup-node-ci/action.yml") continue;
    assert.doesNotMatch(
      readText(path.join(REPO, rel)),
      /^\s+restore-keys:/m,
      `${rel} restores an exact cache key instead of partially restoring stale compiled or downloaded outputs`,
    );
  }

  for (const rel of allCiYaml) {
    const lines = readText(path.join(REPO, rel)).split("\n");
    for (let i = 0; i < lines.length; i += 1) {
      if (!lines[i].includes("Swatinem/rust-cache@")) continue;
      const block = extractStepBlock(lines, i);
      assert.doesNotMatch(block, /^\s+add-rust-environment-hash-key:\s*false\s*$/m, `${rel}:${i + 1} keeps the automatic Cargo manifest and lockfile hash`);
      const blockLines = block.split("\n");
      const wsIndex = blockLines.findIndex((line) => /^\s+workspaces:/.test(line));
      if (wsIndex < 0) continue;
      const wsIndent = blockLines[wsIndex].search(/\S/);
      const inline = blockLines[wsIndex].replace(/^\s+workspaces:\s*/, "").trim();
      const entries = [];
      if (inline && inline !== "|" && !inline.includes("${{")) entries.push(inline);
      if (inline === "|") {
        for (let j = wsIndex + 1; j < blockLines.length; j += 1) {
          if (!blockLines[j].trim()) continue;
          if (blockLines[j].search(/\S/) <= wsIndent) break;
          entries.push(blockLines[j].trim());
        }
      }
      for (const entry of entries) {
        const workspace = entry.split("->")[0].trim();
        const dir = workspace === "." ? "" : workspace;
        for (const file of ["Cargo.toml", "Cargo.lock"]) {
          assert.ok(
            fs.existsSync(path.join(REPO, dir, file)),
            `${rel}:${i + 1} Rust cache workspace '${workspace}' has ${file} for the automatic cache key`,
          );
        }
      }
    }
  }

  for (const rel of allCiYaml) {
    const text = readText(path.join(REPO, rel));
    if (text.includes("-${{ env.PLAYWRIGHT_VERSION }}")) {
      assert.match(text, /^\s+PLAYWRIGHT_VERSION:\s*"\d+\.\d+\.\d+"\s*$/m, `${rel} pins the browser driver version used in its cache key`);
      assert.match(text, /playwright-core@\$PLAYWRIGHT_VERSION/, `${rel} installs the same pinned browser driver version`);
    }
    for (const match of text.matchAll(/^\s+key:\s*(webkit-[^\n]+)$/gm)) {
      assert.match(match[1], /runner\.os.*ubuntu-22\.04.*runner\.arch.*env\.PLAYWRIGHT_VERSION/, `${rel} keys the browser cache by runner, architecture and driver version`);
    }
  }

  const audit = readText(path.join(REPO, ".github/workflows/dependency-audit.yml"));
  const auditKeys = [...audit.matchAll(/^\s+key:\s*(cargo-audit-[^\n]+)$/gm)].map((match) => match[1]);
  assert.equal(auditKeys.length, 2, "cargo-audit restore and save use one key family");
  assert.equal(new Set(auditKeys).size, 1);
  assert.match(auditKeys[0], /env\.CARGO_AUDIT_VERSION/);
  assert.match(audit, /cargo install --locked cargo-audit --version "\$CARGO_AUDIT_VERSION"/);

  const rhwp = readText(path.join(REPO, ".github/workflows/rhwp-upstream-check.yml"));
  const wasmPackKeys = [...rhwp.matchAll(/^\s+key:\s*(wasm-pack-[^\n]+)$/gm)].map((match) => match[1]);
  assert.equal(wasmPackKeys.length, 2, "wasm-pack restore and save use one key family");
  assert.equal(new Set(wasmPackKeys).size, 1);
  assert.match(wasmPackKeys[0], /steps\.probe\.outputs\.wasm_pack_version/);
  assert.match(rhwp, /WASM_PACK_VERSION:\s*\$\{\{\s*steps\.probe\.outputs\.wasm_pack_version\s*\}\}/);
  assert.match(rhwp, /cargo install --locked wasm-pack --version "\$WASM_PACK_VERSION"/);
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
  // with all full-gate jobs, shared hwp-bundle artifact producer, and notify-failure alert job.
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
  assert.equal(releaseJobs.length, 8, "release.yml must define prepare, full-gate, the build jobs, the Intel x64 smoke job, publish and timing jobs");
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
    /needs: \[release-macos, smoke-macos-intel, build-windows-release, build-linux-release, publish-release\]/,
    "release.yml release-timings waits for both macOS architecture jobs and the Intel smoke job after publish",
  );
});

test("CI gate tiers keep push lightweight, full nightly/release, and HWP dedicated jobs (PD-536, PD-771)", () => {
  const triggerBlock = (text) => text.slice(text.indexOf("\non:") + 1, text.indexOf("\njobs:\n"));

  const ci = readText(path.join(REPO, ".github/workflows/ci.yml"));
  const ciTrigger = triggerBlock(ci);
  assert.match(ciTrigger, /^\s{2}push:\n\s{4}branches:\n\s{6}- main\s*$/m, "ci.yml push gate runs on main pushes");
  assert.match(ciTrigger, /^\s{2}pull_request:\s*$/m, "ci.yml runs on pull requests");
  assert.match(ciTrigger, /^\s{2}workflow_dispatch:\s*$/m, "ci.yml supports manual dispatch");
  assert.doesNotMatch(ciTrigger, /^\s{2}(?:schedule|workflow_call):/m, "ci.yml stays the fast push/PR tier without schedule or release calls");

  const ciFull = readText(path.join(REPO, ".github/workflows/ci-full.yml"));
  const ciFullTrigger = triggerBlock(ciFull);
  assert.match(ciFullTrigger, /^\s{2}schedule:\n(?:\s+#.*\n)*\s{4}- cron:\s*"0 18 \* \* \*"\s*$/m, "ci-full.yml runs nightly");
  assert.match(ciFullTrigger, /^\s{2}workflow_dispatch:\s*$/m, "ci-full.yml supports manual dispatch");
  assert.match(ciFullTrigger, /^\s{2}workflow_call:\s*$/m, "ci-full.yml is called before releases");
  assert.doesNotMatch(ciFullTrigger, /^\s{2}(?:push|pull_request):/m, "ci-full.yml stays off push/PR triggers");

  const splitJobs = (text) =>
    text.slice(text.indexOf("\njobs:\n") + 1).split(/\n(?= {2}[a-z][\w-]*:\s*(?:#.*)?\n)/).slice(1);
  const jobOf = (text, name) => splitJobs(text).find((job) => job.startsWith(`  ${name}:`));
  const artifacts = (job) => [...job.matchAll(/^\s+name:\s*(hwp-studio-bundle|rhwp-samples|consorsoffice-app-debug-linux)\s*$/gm)].map((m) => m[1]);
  const uploads = (job) => [...job.matchAll(/actions\/upload-artifact@[\s\S]*?^\s+name:\s*(\S+)\s*$/gm)].map((m) => m[1]);
  const downloads = (job) => [...job.matchAll(/actions\/download-artifact@[\s\S]*?^\s+name:\s*(\S+)\s*$/gm)].map((m) => m[1]);
  const shared = ["hwp-studio-bundle", "rhwp-samples", "consorsoffice-app-debug-linux"];

  // HWP-dedicated jobs in the push tier: one artifact producer and one full HWP WebKit job gated on HWP inputs.
  const ciHwpBundle = jobOf(ci, "hwp-bundle");
  assert.match(ciHwpBundle, /^\s{4}if:.*hwp_changed == 'true'.*$/m, "push hwp-bundle runs when HWP inputs change");
  assert.deepEqual(uploads(ciHwpBundle), shared, "push hwp-bundle publishes the shared HWP artifacts once");
  const ciHwpDom = jobOf(ci, "webkit-dom-hwp");
  assert.match(ciHwpDom, /^\s{4}if:\s*needs\.changes\.outputs\.hwp_changed == 'true'\s*$/m, "push webkit-dom-hwp is gated on hwp_changed");
  assert.match(ciHwpDom, /^\s{4}needs:\s*\[changes,\s*hwp-bundle\]\s*$/m, "push webkit-dom-hwp reuses hwp-bundle");
  assert.match(ciHwpDom, /^\s+EO_ONLY:\s*hwp\s*$/m, "push webkit-dom-hwp runs the HWP-only WebKit suite");
  assert.deepEqual(downloads(ciHwpDom), shared, "push webkit-dom-hwp downloads only prebuilt HWP artifacts");

  // Full tier uses the same dedicated producer and feeds all WebKit browser jobs from it.
  const fullHwpBundle = jobOf(ciFull, "hwp-bundle");
  assert.doesNotMatch(fullHwpBundle, /^\s{4}needs:/m, "full hwp-bundle starts independently");
  assert.deepEqual(uploads(fullHwpBundle), shared, "full hwp-bundle publishes the shared HWP artifacts once");
  for (const name of ["webkit-dom", "webkit-dom-linux"]) {
    const job = jobOf(ciFull, name);
    assert.match(job, /^\s{4}needs:\s*\[hwp-bundle\]\s*$/m, `full ${name} waits for hwp-bundle`);
    assert.ok(downloads(job).includes("hwp-studio-bundle"), `full ${name} reuses the prebuilt WASM bundle`);
    assert.ok(downloads(job).includes("consorsoffice-app-debug-linux"), `full ${name} reuses the prebuilt engine binary`);
    assert.doesNotMatch(job, /node scripts\/build-hwp-studio\.mjs/, `full ${name} never rebuilds WASM`);
  }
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
  assert.doesNotMatch(ci, /--experimental-test-coverage/, "push gate runs Node suites without coverage instrumentation");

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

const SENSITIVE_ARTIFACT_PATH_RE =
  /(?:^|\/)(?:\.env(?:\.[^/]*)?|\.npmrc|\.netrc|\.git|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?|credentials|keychain|secrets?)(?:\/|$)|\.(?:pem|key|p12|pfx|jks|keystore|mobileprovision|provisionprofile)$/i;

function parseArtifactWithBlock(stepBlock) {
  const lines = stepBlock.split("\n");
  const withIndex = lines.findIndex((line) => /^\s+with:\s*$/.test(line));
  assert.ok(withIndex >= 0, "artifact action step declares with:");
  const withBase = lines[withIndex].search(/\S/);
  const fields = {};
  let keyIndent = null;
  let current = null;
  for (let i = withIndex + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trim() === "") continue;
    const indent = line.search(/\S/);
    if (indent <= withBase) break;
    if (keyIndent === null) keyIndent = indent;
    if (indent === keyIndent) {
      const match = line.match(/^\s*([A-Za-z0-9_-]+):\s*(.*)$/);
      assert.ok(match, `artifact action with entry parses: ${line}`);
      current = match[1];
      fields[current] = match[2].trim();
    } else {
      assert.ok(current, `indented value follows a with key: ${line}`);
      fields[current] += `\n${line.trim()}`;
    }
  }
  return fields;
}

function extractWorkflowArtifactSteps(rel) {
  const lines = readText(path.join(REPO, rel)).split("\n");
  const uploads = [];
  const downloads = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (!/uses:\s*actions\/(upload|download)-artifact@/.test(lines[i])) continue;
    const kind = lines[i].includes("upload-artifact") ? "uploads" : "downloads";
    const stepBlock = extractStepBlock(lines, i);
    const fields = parseArtifactWithBlock(stepBlock);
    let jobLine = i;
    while (jobLine > 0 && !/^ {2}[a-z][\w-]*:\s*(?:#.*)?$/.test(lines[jobLine])) jobLine -= 1;
    const job = lines[jobLine].match(/^ {2}([a-z][\w-]*):/)?.[1] ?? "";
    let jobEnd = lines.length;
    for (let j = jobLine + 1; j < lines.length; j += 1) {
      if (/^ {2}[a-z][\w-]*:\s*(?:#.*)?$/.test(lines[j])) {
        jobEnd = j;
        break;
      }
    }
    const jobText = lines.slice(jobLine, jobEnd).join("\n");
    const rawPath = fields.path ?? "";
    const paths = /^[|>]/.test(rawPath)
      ? rawPath.split("\n").slice(1).map((line) => line.trim()).filter(Boolean)
      : [rawPath.trim()];
    const entry = { rel, line: i + 1, job, fields, paths, block: stepBlock, jobText };
    if (kind === "uploads") uploads.push(entry);
    else downloads.push(entry);
  }
  return { uploads, downloads, text: lines.join("\n") };
}

function matrixValuesInJob(jobText, name) {
  const strategyIndex = jobText.indexOf("    strategy:");
  if (strategyIndex < 0) return null;
  const stepsIndex = jobText.indexOf("\n    steps:");
  const block = jobText.slice(strategyIndex, stepsIndex < 0 ? undefined : stepsIndex);
  for (const line of block.split("\n")) {
    const match = /^\s+([A-Za-z0-9_-]+):\s*\[([^\]]+)\]\s*$/.exec(line);
    if (match && match[1] === name) {
      return match[2].split(",").map((value) => value.trim().replace(/^['"]|['"]$/g, ""));
    }
  }
  const values = [];
  for (const line of block.split("\n")) {
    const match = /^\s+(?:-\s+)?([A-Za-z0-9_-]+):\s*([^\n#]+?)\s*$/.exec(line);
    if (!match || match[1] !== name) continue;
    const value = match[2].trim().replace(/^['"]|['"]$/g, "");
    if (!value.startsWith("${{")) values.push(value);
  }
  return values.length > 0 ? [...new Set(values)] : null;
}

function expandArtifactName(name, entry) {
  const expressions = [...name.matchAll(/\$\{\{\s*matrix\.(\w+)\s*\}\}/g)].map((match) => match[1]);
  if (expressions.length === 0) {
    assert.ok(!/\$\{\{/.test(name), `${entry.rel}:${entry.line} artifact name uses only resolvable matrix expressions: ${name}`);
    return [name];
  }
  let names = [name];
  for (const variable of [...new Set(expressions)]) {
    const values = matrixValuesInJob(entry.jobText, variable);
    assert.ok(values && values.length > 0, `${entry.rel}:${entry.line} resolves matrix.${variable} for artifact '${name}'`);
    names = names.flatMap((current) =>
      values.map((value) =>
        current.replace(/\$\{\{\s*matrix\.([A-Za-z0-9_]+)\s*\}\}/g, (match, name) =>
          name === variable ? value : match,
        ),
      ),
    );
  }
  return names;
}

function globMatchesArtifact(pattern, value) {
  const parts = pattern.split("*");
  if (parts.length === 1) return value === pattern;
  if (!value.startsWith(parts[0])) return false;
  let cursor = parts[0].length;
  for (let i = 1; i < parts.length; i += 1) {
    const part = parts[i];
    if (i === parts.length - 1) return value.endsWith(part) && value.length - part.length >= cursor;
    const found = value.indexOf(part, cursor);
    if (found < 0) return false;
    cursor = found + part.length;
  }
  return true;
}

test("workflow artifact uploads declare bounded retention, unique names, no overwrite and no sensitive paths (PD-803)", () => {
  const allUploads = [];
  for (const rel of workflows) {
    const { uploads } = extractWorkflowArtifactSteps(rel);
    const expanded = new Map();
    for (const upload of uploads) {
      const name = upload.fields.name ?? "";
      assert.ok(name.length > 0, `${rel}:${upload.line} upload names its artifact`);
      assert.ok(upload.paths.length > 0 && upload.paths.every(Boolean), `${rel}:${upload.line} upload declares a path`);
      const retention = upload.fields["retention-days"] ?? "";
      assert.match(retention, /^\d+$/, `${rel}:${upload.line} upload declares numeric retention-days`);
      const days = Number(retention);
      assert.ok(days >= 1 && days <= 30, `${rel}:${upload.line} retention-days ${days} stays within 1..30 days`);
      if (upload.fields.overwrite !== undefined) {
        assert.equal(upload.fields.overwrite, "false", `${rel}:${upload.line} upload must not overwrite an existing artifact`);
      }
      assert.ok(
        ["error", "warn", "ignore"].includes(upload.fields["if-no-files-found"] ?? ""),
        `${rel}:${upload.line} declares if-no-files-found`,
      );
      assert.doesNotMatch(upload.block, /\bsecrets\.[A-Za-z0-9_]+/, `${rel}:${upload.line} upload step must not read secrets`);
      for (const artifactPath of upload.paths) {
        assert.doesNotMatch(
          artifactPath,
          SENSITIVE_ARTIFACT_PATH_RE,
          `${rel}:${upload.line} upload path must not expose sensitive files: ${artifactPath}`,
        );
        assert.doesNotMatch(
          artifactPath,
          /^\s*\$\{\{\s*(?:github\.workspace|runner\.temp)\s*\}\}\/?\s*$/,
          `${rel}:${upload.line} upload must not archive the whole workspace or temp root`,
        );
        assert.ok(
          !["", ".", "/", "~"].includes(artifactPath),
          `${rel}:${upload.line} upload path stays a bounded file or directory`,
        );
      }
      const concreteNames = expandArtifactName(name, upload);
      for (const concrete of concreteNames) {
        assert.ok(
          !expanded.has(concrete),
          `${rel} artifact name '${concrete}' collides at lines ${expanded.get(concrete)} and ${upload.line}`,
        );
        expanded.set(concrete, upload.line);
      }
      allUploads.push({ ...upload, concreteNames });
    }
  }
  assert.ok(allUploads.length >= 35, `expected the full workflow artifact inventory, found ${allUploads.length}`);

  const releaseUploads = allUploads.filter((upload) => upload.rel === ".github/workflows/release.yml");
  const ciFullNames = new Set(
    allUploads
      .filter((upload) => upload.rel === ".github/workflows/ci-full.yml")
      .flatMap((upload) => upload.concreteNames),
  );
  const releaseNames = releaseUploads.flatMap((upload) => upload.concreteNames);
  for (const name of releaseNames) {
    assert.ok(!ciFullNames.has(name), `release.yml and called ci-full.yml keep artifact '${name}' unique in one run`);
  }

  const distUploads = releaseUploads.filter((upload) => upload.paths.length === 1 && upload.paths[0] === "dist/");
  assert.equal(distUploads.length, 3, "release builds upload only their staged dist/ directory");
  assert.deepEqual(
    distUploads.flatMap((upload) => upload.concreteNames).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    [
      "release-linux-arm64",
      "release-linux-x64",
      "release-macos-arm64",
      "release-macos-x64",
      "release-windows-x64",
    ],
    "release builds publish the five per-platform staging artifacts",
  );
  for (const upload of distUploads) {
    assert.equal(upload.fields["retention-days"], "7", `${upload.rel}:${upload.line} release staging artifact keeps explicit 7-day retention`);
    assert.equal(upload.fields["if-no-files-found"], "error", `${upload.rel}:${upload.line} missing release staging files fail the job`);
    assert.match(upload.jobText, /scripts\/release-assets\.mjs stage [^\n]*\bdist\b/, `${upload.rel}:${upload.line} uploads the staged release directory`);
  }
  const logUploads = releaseUploads.filter((upload) => !distUploads.includes(upload));
  assert.equal(logUploads.length, 2, "release.yml uploads only failure logs besides staged release artifacts");
  for (const upload of logUploads) {
    assert.match(upload.block, /^\s+if:\s*failure\(\)/m, `${upload.rel}:${upload.line} non-release upload is failure-only diagnostics`);
  }
});

test("workflow artifact downloads resolve to workflow uploads and keep aligned paths (PD-803)", () => {
  const byWorkflow = new Map();
  for (const rel of workflows) byWorkflow.set(rel, extractWorkflowArtifactSteps(rel));

  for (const rel of workflows) {
    const { uploads, downloads } = byWorkflow.get(rel);
    if (downloads.length === 0) continue;
    const uploadNames = uploads.flatMap((upload) => expandArtifactName(upload.fields.name, upload));
    for (const download of downloads) {
      const name = download.fields.name ?? "";
      const pattern = download.fields.pattern ?? "";
      assert.ok((name.length > 0) !== (pattern.length > 0), `${rel}:${download.line} download declares either name or pattern`);
      if (name) {
        assert.ok(uploadNames.includes(name), `${rel}:${download.line} download '${name}' names an uploaded artifact`);
      } else {
        const matched = uploadNames.filter((candidate) => globMatchesArtifact(pattern, candidate));
        assert.ok(matched.length > 0, `${rel}:${download.line} pattern '${pattern}' matches uploaded artifacts`);
        assert.equal(download.fields["merge-multiple"], "true", `${rel}:${download.line} patterned download merges into one flat directory`);
      }
      assert.ok(download.paths.length > 0 && download.paths.every(Boolean), `${rel}:${download.line} download declares a target path`);
    }
  }

  const sharedHandoffs = {
    "hwp-studio-bundle": {
      upload: "crates/consorsoffice-app/ui/hwp-studio",
      download: "crates/consorsoffice-app/ui/hwp-studio",
    },
    "rhwp-samples": {
      upload: "third_party/rhwp/rhwp-studio/public/samples",
      download: "third_party/rhwp/rhwp-studio/public/samples",
    },
    "consorsoffice-app-debug-linux": {
      upload: "target/debug/consorsoffice-app",
      download: "target/debug",
    },
  };
  for (const rel of [".github/workflows/ci.yml", ".github/workflows/ci-full.yml"]) {
    const { uploads, downloads } = byWorkflow.get(rel);
    for (const [artifact, paths] of Object.entries(sharedHandoffs)) {
      const upload = uploads.find((entry) => entry.fields.name === artifact);
      assert.ok(upload, `${rel} uploads ${artifact}`);
      assert.equal(upload.paths[0], paths.upload, `${rel} uploads ${artifact} from its build path`);
      assert.equal(upload.fields["retention-days"], "1", `${rel} ${artifact} handoff artifact expires after one day`);
      const matchedDownloads = downloads.filter((entry) => entry.fields.name === artifact);
      assert.ok(matchedDownloads.length > 0, `${rel} downloads ${artifact}`);
      for (const download of matchedDownloads) {
        assert.equal(download.paths[0], paths.download, `${rel}:${download.line} ${artifact} downloads into the job's input path`);
      }
    }
  }

  const ciFull = byWorkflow.get(".github/workflows/ci-full.yml");
  const coverageUpload = ciFull.uploads.find((entry) => entry.fields.name === "js-coverage-lcov-${{ matrix.shard }}");
  assert.ok(coverageUpload, "ci-full uploads one coverage artifact per Node shard");
  assert.equal(coverageUpload.paths[0], "coverage/js-${{ matrix.shard }}.lcov", "coverage upload keeps the shard file name");
  const coverageDownload = ciFull.downloads.find((entry) => entry.fields.pattern === "js-coverage-lcov-*");
  assert.ok(coverageDownload, "sonar downloads the coverage shard artifacts by pattern");
  assert.equal(coverageDownload.paths[0], "coverage", "coverage shards merge into coverage/");
  for (let shard = 1; shard <= 10; shard += 1) {
    assert.match(coverageDownload.jobText, new RegExp(`coverage/js-${shard}\\.lcov\\b`), `sonar merges coverage/js-${shard}.lcov`);
  }

  const release = byWorkflow.get(".github/workflows/release.yml");
  const intelDownload = release.downloads.find((entry) => entry.fields.name === "release-macos-x64");
  assert.ok(intelDownload, "smoke-macos-intel downloads release-macos-x64");
  assert.equal(intelDownload.paths[0], "dist", "smoke-macos-intel extracts the release artifact into dist/");
  assert.match(intelDownload.jobText, /test -f dist\/ConsorsOffice-macos-x64\.dmg/, "smoke-macos-intel reads the extracted dmg from dist/");
  const publishDownload = release.downloads.find((entry) => entry.fields.pattern === "release-*");
  assert.ok(publishDownload, "publish-release downloads all per-platform release artifacts");
  assert.equal(publishDownload.paths[0], "release-assets", "release staging artifacts merge into release-assets/");
  for (const command of [
    "scripts/release-assets.mjs manifest release-assets",
    "scripts/release-assets.mjs verify release-assets",
    "scripts/release-assets.mjs checksums release-assets",
  ]) {
    assert.ok(publishDownload.jobText.includes(command), `publish-release runs '${command}' on release-assets/`);
  }
  assert.doesNotMatch(publishDownload.jobText, /actions\/upload-artifact@/, "publish-release never uploads raw staging artifacts");

  const upstream = byWorkflow.get(".github/workflows/rhwp-upstream-check.yml");
  const upstreamDownload = (artifact) => upstream.downloads.find((entry) => entry.fields.name === artifact);
  const candidateEngine = upstreamDownload("rhwp-candidate-engine");
  assert.ok(candidateEngine, "candidate verification downloads the engine binary");
  assert.equal(candidateEngine.paths[0], "${{ runner.temp }}/candidate-run", "candidate engine downloads into candidate-run/");
  assert.match(candidateEngine.jobText, /chmod \+x "\$RUNNER_TEMP\/candidate-run\/consorsoffice-app"/, "candidate engine is made executable at the downloaded path");
  assert.match(
    candidateEngine.jobText,
    /EO_APP:\s*\$\{\{\s*runner\.temp\s*\}\}\/candidate-run\/consorsoffice-app/,
    "candidate WebKit suite points EO_APP at the downloaded engine",
  );
  const candidateBundle = upstreamDownload("rhwp-candidate-bundle");
  assert.ok(candidateBundle, "candidate verification downloads the hwp-studio bundle");
  assert.equal(candidateBundle.paths[0], "${{ runner.temp }}/candidate-run/ui/hwp-studio", "candidate bundle sits at ui/hwp-studio next to the engine");
  const candidateSamples = upstreamDownload("rhwp-candidate-samples");
  assert.ok(candidateSamples, "candidate verification downloads the HWP sample fixtures");
  assert.equal(candidateSamples.paths[0], "third_party/rhwp/rhwp-studio/public/samples", "candidate samples land at the WebKit sample path");
  const probeReport = upstreamDownload("rhwp-bump-probe-report");
  assert.ok(probeReport, "candidate verification downloads the probe result");
  assert.equal(probeReport.paths[0], "${{ runner.temp }}/probe-report", "probe report extracts into probe-report/");
  assert.match(
    probeReport.jobText,
    /--result-json "\$RUNNER_TEMP\/probe-report\/rhwp-probe-result\.json"/,
    "candidate report reads the probe result from its downloaded path",
  );
});

test("hwp-bundle runs the pinned-upstream and built-bundle hwp-studio Node suites in both gates", () => {
  const splitJobs = (text) =>
    text.slice(text.indexOf("\njobs:\n") + 1).split(/\n(?= {2}[a-z][\w-]*:\s*(?:#.*)?\n)/).slice(1);
  const jobText = (rel, name) => {
    const job = splitJobs(readText(path.join(REPO, rel))).find((entry) => entry.startsWith(`  ${name}:`));
    assert.ok(job, `${rel} defines ${name}`);
    return job;
  };

  for (const rel of [".github/workflows/ci.yml", ".github/workflows/ci-full.yml"]) {
    const job = jobText(rel, "hwp-bundle");
    const checkoutIndex = job.indexOf("node scripts/checkout-rhwp.mjs");
    const buildIndex = job.indexOf("node scripts/build-hwp-studio.mjs");
    const testLine = job.split("\n").find((line) => line.includes("node --test scripts/test-hwp-studio.mjs"));
    assert.ok(checkoutIndex >= 0 && buildIndex > checkoutIndex, `${rel} hwp-bundle checks out upstream before building the bundle`);
    assert.ok(testLine, `${rel} hwp-bundle runs the hwp-studio Node suites`);
    assert.ok(job.indexOf(testLine.trim()) > buildIndex, `${rel} hwp-bundle runs the hwp-studio Node suites after building the bundle`);
    assert.doesNotMatch(job, /continue-on-error/, `${rel} hwp-bundle must not soften the hwp-studio Node suites`);
    for (const suite of HWP_STUDIO_UPSTREAM_TESTS) {
      assert.ok(testLine.includes(`scripts/${suite}`), `${rel} hwp-bundle must run scripts/${suite}`);
    }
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
  assert.doesNotMatch(ci, /macos-latest/, "ci-full.yml must pin explicit macOS runner labels");
  assert.doesNotMatch(readText(path.join(REPO, ".github/workflows/ci.yml")), /macos-latest/, "ci.yml must not use macos-latest");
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
    const gated = job.slice(job.indexOf("name: Decide whether macOS verification is needed"));
    const stepCount = (gated.match(/^\s{6}- name:/gm) ?? []).length;
    const conditional = (gated.match(/^\s{8}if: steps\.paths\.outputs\.run == 'true'/gm) ?? []).length;
    assert.ok(stepCount > 1, `${name} has steps after the path gate`);
    assert.ok(conditional >= stepCount - 1, `${name}: every step after the path gate is conditional, not skipped as a job`);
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
  const quicklookVerifier = readText(path.join(REPO, "scripts/verify-quicklook-bundle.mjs"));
  assert.match(quicklookVerifier, /codesign", \["--verify", "--deep", "--strict", appex\]/, "the verifier checks deep strict signatures");
  assert.match(quicklookVerifier, /lipoArchsArgs/, "the verifier checks the architecture list");
  assert.match(quicklookVerifier, /lipoVerifyArchArgs\(executable, arch\)/, "the verifier asserts each expected slice with lipo -verify_arch");
  assert.match(quicklookVerifier, /trueEntitlementKeys/, "the verifier asserts the sandbox entitlement keys");

  assert.match(release, /runner: macos-15\n/);
  assert.match(release, /runs-on: macos-15-intel\n/, "the native Intel runner is kept for the x64 smoke job (PD-689)");
  const releaseMacos = release.slice(release.indexOf("  release-macos:"), release.indexOf("  build-windows-release:"));
  assert.match(releaseMacos, /verify-macos-bundle\.mjs "\$APP" --arch "\$ARCHS" --dmg "\$\{DMGS\[0\]\}"/, "release checks the app and dmg bundle");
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
  assert.match(verifyLinux, /if \[ "\$\{#matches\[@\]\}" -ne 1 \][\s\S]*?exit 1/, "verify-linux hard-fails unless exactly one artifact matches");
  assert.match(verifyLinux, /target\/release\/bundle\/appimage\/\*\.AppImage/);
  assert.match(verifyLinux, /target\/release\/bundle\/deb\/\*\.deb/);
  assert.match(verifyLinux, /target\/release\/bundle\/rpm\/\*\.rpm/);
  assert.doesNotMatch(verifyLinux, /continue-on-error:/, "verify-linux does not swallow verification failures");
  assert.match(verifyLinux, /expected exactly one AppImage, found/);
  assert.match(
    verifyLinux,
    /node scripts\/verify-linux-appimage-smoke\.mjs "\$\{IMAGES\[0\]\}" --log-dir artifacts\/linux-appimage-smoke/,
    "the AppImage smoke runs through the bounded verification script (PD-695)",
  );
  assert.match(verifyLinux, /id:\s*appimage-smoke\s*\n/);
  assert.match(verifyLinux, /name:\s*consorsoffice-linux-appimage-smoke-logs/);
  assert.match(verifyLinux, /if:\s*failure\(\)\s*&&\s*steps\.appimage-smoke\.outcome\s*==\s*'failure'/);
  const appImageSmoke = readText(path.join(REPO, "scripts/verify-linux-appimage-smoke.mjs"));
  assert.match(appImageSmoke, /APPIMAGE_EXTRACT_AND_RUN/);
  assert.match(appImageSmoke, /xvfb-run/);
  assert.match(appImageSmoke, /--smoke/, "the AppImage smoke reuses the headless smoke steps");
  const verifyLinuxLines = verifyLinux.split("\n");
  const verifyLinuxStep = extractStepBlock(
    verifyLinuxLines,
    verifyLinuxLines.findIndex((line) => line.includes("node scripts/verify-linux-bundles.mjs linux-x64")),
  );
  assert.match(verifyLinuxStep, /node scripts\/verify-linux-bundles\.mjs linux-x64/);
  assert.doesNotMatch(verifyLinuxStep, /continue-on-error:\s*true/, "the desktop/AppStream gate must be a hard failure");
  assert.doesNotMatch(verifyLinuxStep, /\|\|\s*true/, "the desktop/AppStream gate must not swallow failures");

  const apt = readText(path.join(REPO, ".github/actions/install-linux-deps/action.yml"));
  assert.match(apt, /^\s+desktop-file-utils\s*$/m, "install-linux-deps provides desktop-file-validate");
  assert.match(apt, /^\s+appstream\s*$/m, "install-linux-deps provides appstreamcli");
  const verifier = readText(path.join(REPO, "scripts/verify-linux-bundles.mjs"));
  assert.match(verifier, /tools\.spawn\("desktop-file-validate"/, "verify-linux-bundles runs desktop-file-validate");
  assert.match(verifier, /tools\.spawn\("appstreamcli", \["validate", "--no-net"/, "verify-linux-bundles runs appstreamcli validate");

  const release = readText(path.join(REPO, ".github/workflows/release.yml"));
  assert.match(release, /- platform: linux-x64\n\s+runner: ubuntu-22\.04\n/, "linux-x64 release builds on ubuntu-22.04");
  assert.match(release, /- platform: linux-arm64\n\s+runner: ubuntu-22\.04-arm\n/, "linux-arm64 release builds on the arm64 22.04 image");
  assert.doesNotMatch(release, /platform: linux-(?:x64|arm64)\n\s+runner: ubuntu-latest/);
  const releaseLinux = release.slice(release.indexOf("  build-linux-release:"), release.indexOf("  smoke-macos-intel:"));
  assert.match(
    releaseLinux,
    /node scripts\/verify-linux-bundles\.mjs "\$PLATFORM" --signed --version "\$VERSION"/,
    "release Linux packages assert the extracted binary version",
  );
  assert.doesNotMatch(releaseLinux, /continue-on-error:/, "build-linux-release does not swallow verification failures");
  assert.match(releaseLinux, /uses: \.\/\.github\/actions\/install-linux-deps/);
  assert.match(releaseLinux, /node scripts\/verify-linux-bundles\.mjs "\$PLATFORM" --signed/);
  const releaseLines = releaseLinux.split("\n");
  const releaseStep = extractStepBlock(
    releaseLines,
    releaseLines.findIndex((line) => line.includes('node scripts/verify-linux-bundles.mjs "$PLATFORM" --signed')),
  );
  assert.doesNotMatch(releaseStep, /continue-on-error:\s*true/);
  assert.doesNotMatch(releaseStep, /\|\|\s*true/);
});

test("every Linux binary and package job pins Ubuntu 22.04 and hard-gates the GLIBC 2.35 ceiling (PD-693)", () => {
  const splitJobs = (text) =>
    text.slice(text.indexOf("\njobs:\n") + 1).split(/\n(?= {2}[a-z][\w-]*:\s*(?:#.*)?\n)/).slice(1);
  const jobName = (job) => job.match(/^ {2}([\w-]+):/)[1];
  const runnerOf = (job) => job.match(/^\s{4}runs-on:\s*(.+?)\s*$/m)?.[1];

  const allowedFloatingJobs = {
    ".github/workflows/ci.yml": ["changes", "checks", "node-tests", "rust-clippy"],
    ".github/workflows/ci-full.yml": ["checks", "checks-rust", "node-tests", "notify-failure", "sonar"],
    ".github/workflows/dependency-audit.yml": ["audit-cargo", "audit-npm"],
    ".github/workflows/deploy-docs.yml": ["build", "deploy"],
    ".github/workflows/latest-guard.yml": ["verify-latest"],
    ".github/workflows/release-artifact-smoke.yml": ["resolve"],
    ".github/workflows/release.yml": ["prepare", "publish-release", "release-timings"],
    ".github/workflows/security.yml": ["semgrep", "trivy"],
  };
  const actualFloatingJobs = {};
  const linuxBuildJobs = [];
  const linuxBuildPattern = /\bcargo build\b|@tauri-apps\/cli@[^\s]+ build|tauri\.js"\s+build/;
  const uploadsLinuxBinary = (job) => {
    const lines = job.split("\n");
    return lines.some(
      (line, index) =>
        line.includes("actions/upload-artifact@") &&
        /path:[\s\S]*target\/(?:debug|release)\/(?:consorsoffice-app|ConsorsOffice)\b|path:[\s\S]*target\/release\/bundle\//.test(
          extractStepBlock(lines, index),
        ),
    );
  };

  for (const rel of workflows) {
    for (const job of splitJobs(readText(path.join(REPO, rel)))) {
      const name = jobName(job);
      const runner = runnerOf(job);
      if (runner === "ubuntu-latest") {
        (actualFloatingJobs[rel] ??= []).push(name);
        assert.ok(
          !linuxBuildPattern.test(job) && !uploadsLinuxBinary(job),
          `${rel}:${name} stays on ubuntu-latest only because it builds no Linux artifact`,
        );
      }
      if (runner?.startsWith("ubuntu-") && (linuxBuildPattern.test(job) || uploadsLinuxBinary(job))) {
        assert.equal(runner, "ubuntu-22.04", `${rel}:${name} builds a Linux artifact so it pins the glibc 2.35 runner`);
        linuxBuildJobs.push(`${rel}:${name}`);
      }
    }
  }
  const compareCodeUnits = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  for (const names of Object.values(actualFloatingJobs)) names.sort(compareCodeUnits);
  assert.deepEqual(actualFloatingJobs, allowedFloatingJobs, "only non-artifact checks keep the floating Ubuntu label");
  assert.deepEqual(
    linuxBuildJobs.sort(compareCodeUnits),
    [
      ".github/workflows/ci-full.yml:hwp-bundle",
      ".github/workflows/ci-full.yml:verify-linux",
      ".github/workflows/ci.yml:hwp-bundle",
      ".github/workflows/linux-gui-smoke.yml:linux-gui-smoke",
      ".github/workflows/rhwp-upstream-check.yml:probe-and-build",
      ".github/workflows/size-probe.yml:probe-linux",
    ],
    "every Linux runner job that builds or uploads a binary is covered",
  );

  const jobs = new Map();
  for (const rel of workflows) {
    for (const job of splitJobs(readText(path.join(REPO, rel)))) jobs.set(`${rel}:${jobName(job)}`, job);
  }
  const assertHardGlibcGate = (key, binary) => {
    const job = jobs.get(key);
    assert.ok(job, `${key} exists`);
    const lines = job.split("\n");
    const indexes = lines.map((line, index) => (line.includes("scripts/check-linux-glibc.mjs") ? index : -1)).filter((index) => index >= 0);
    assert.ok(indexes.length >= 1, `${key} wires scripts/check-linux-glibc.mjs`);
    assert.ok(
      indexes.some((index) => extractStepBlock(lines, index).includes(`node scripts/check-linux-glibc.mjs ${binary}`)),
      `${key} asserts the GLIBC ceiling of ${binary}`,
    );
    for (const index of indexes) {
      const step = extractStepBlock(lines, index);
      assert.doesNotMatch(step, /^\s+continue-on-error:/m, `${key} must not soften the GLIBC gate with continue-on-error`);
      assert.doesNotMatch(step, /set\s+\+e|\|\|\s*(?:true|exit\s+0)/, `${key} must fail hard on a GLIBC violation`);
    }
  };
  const gatedLinuxJobs = [
    [".github/workflows/ci.yml:hwp-bundle", "target/debug/consorsoffice-app"],
    [".github/workflows/ci-full.yml:hwp-bundle", "target/debug/consorsoffice-app"],
    [".github/workflows/ci-full.yml:verify-linux", "target/release/ConsorsOffice"],
    [".github/workflows/release.yml:build-linux-release", "target/release/ConsorsOffice"],
    [".github/workflows/linux-gui-smoke.yml:linux-gui-smoke", "target/release/ConsorsOffice"],
    [".github/workflows/size-probe.yml:probe-linux", "target/release/ConsorsOffice"],
    [".github/workflows/rhwp-upstream-check.yml:probe-and-build", "target/debug/consorsoffice-app"],
    [".github/workflows/release-artifact-smoke.yml:linux-artifact-smoke", "/usr/bin/ConsorsOffice"],
  ];
  for (const [key, binary] of gatedLinuxJobs) assertHardGlibcGate(key, binary);

  const release = readText(path.join(REPO, ".github/workflows/release.yml"));
  const linuxReleaseMatrix = [...release.matchAll(/- platform: (linux-[\w-]+)\n\s+runner: (\S+)\n/g)].map((match) => [match[1], match[2]]);
  assert.deepEqual(linuxReleaseMatrix, [
    ["linux-x64", "ubuntu-22.04"],
    ["linux-arm64", "ubuntu-22.04-arm"],
  ]);
  assert.match(jobs.get(".github/workflows/release.yml:build-linux-release"), /node scripts\/verify-linux-bundles\.mjs "\$PLATFORM" --signed/);
  assert.match(jobs.get(".github/workflows/release-artifact-smoke.yml:linux-artifact-smoke"), /^\s{4}runs-on:\s*ubuntu-22\.04\s*$/m);

  for (const rel of allCiYaml) {
    assert.doesNotMatch(readText(path.join(REPO, rel)), /^\s*continue-on-error:/m, `${rel} must not add continue-on-error to a gate`);
  }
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
  assert.ok(checksRust && rustWindows, "ci-full.yml defines the Linux and Windows Rust gate jobs");
  assert.equal(rustLinux, undefined, "the duplicate Linux engine job is folded into checks-rust");
  assert.doesNotMatch(ciFull, /^\s{4}rust-linux:\s*$/m, "ci-full.yml keeps one Linux engine gate");
  assert.doesNotMatch(ciFull, /^\s{6}- rust-linux$/m, "notify-failure does not reference the removed duplicate job");
  for (const [label, job] of [
    ["checks-rust", checksRust],
    ["rust-windows", rustWindows],
  ]) {
    assert.match(job, /^\s{4}timeout-minutes:\s+\d+/m, `${label} has an explicit timeout`);
  }

  assert.match(checksRust, /^\s{4}runs-on:\s*ubuntu-latest\s*$/m);
  assert.match(checksRust, /node scripts\/verify-licenses\.mjs/);
  assert.match(checksRust, /cargo fmt --all -- --check/);
  assert.match(checksRust, clippyEngine);
  assert.match(checksRust, testEngine);
  assert.match(checksRust, /cargo run -p consorsoffice-app -- --self-test/);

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
  assert.match(pushRust, /node scripts\/verify-licenses\.mjs/, "push gate runs the dependency license verifier");
  assert.match(pushRust, clippyEngine, "push gate stays a lightweight Linux Clippy job");
});

test("every workflow declares a concurrency group and cancel-in-progress policy by job role", () => {
  const concurrencyBlock = (rel, text) => {
    const start = text.indexOf("\nconcurrency:\n");
    assert.ok(start >= 0, `${rel} must declare top-level concurrency`);
    const rest = text.slice(start + "\nconcurrency:\n".length);
    const nextTopLevel = rest.search(/^\S/m);
    return nextTopLevel < 0 ? rest : rest.slice(0, nextTopLevel);
  };
  const groupOf = (block) => block.match(/^\s{2}group:\s*(.+?)\s*$/m)?.[1];
  const cancelOf = (block) => block.match(/^\s{2}cancel-in-progress:\s*(.+?)\s*$/m)?.[1];
  const policies = {
    // Push/PR gates cancel superseded PR or branch runs but never cancel main.
    ".github/workflows/ci.yml": {
      cancel: "${{ github.ref != 'refs/heads/main' }}",
      group: /github\.event\.pull_request\.number \|\| github\.ref/,
    },
    ".github/workflows/security.yml": {
      cancel: "${{ github.ref != 'refs/heads/main' }}",
      group: /github\.event\.pull_request\.number/,
    },
    ".github/workflows/dependency-audit.yml": {
      cancel: "${{ github.event_name == 'pull_request' }}",
      group: /github\.event\.pull_request\.number \|\| github\.ref/,
    },
    // Release and deploy workflows never cancel in-progress runs.
    ".github/workflows/release.yml": {
      cancel: "false",
      group: /format\('dispatch-\{0\}-\{1\}-\{2\}', inputs\.version, inputs\.publish, inputs\.release_draft\) \|\| github\.ref_name/,
    },
    ".github/workflows/deploy-docs.yml": { cancel: "false", group: /^pages$/ },
    ".github/workflows/ci-full.yml": { cancel: "false", group: /^ci-full-/ },
    ".github/workflows/release-artifact-smoke.yml": { cancel: "false", group: /release-artifact-smoke-/ },
    // Scheduled full-length verification keeps running instead of cancelling itself.
    ".github/workflows/fuzz-smoke.yml": { cancel: "false", group: /^fuzz-smoke-/ },
    ".github/workflows/linux-gui-smoke.yml": { cancel: "false", group: /^linux-gui-smoke-/ },
    ".github/workflows/rhwp-upstream-check.yml": { cancel: "false", group: /^rhwp-upstream-check-/ },
    // Latest-release verification is superseded by the next release event.
    ".github/workflows/latest-guard.yml": { cancel: "true", group: /^latest-guard$/ },
    // Manual size probes are verification only, so a second probe on the same ref supersedes the old one.
    ".github/workflows/size-probe.yml": { cancel: "true", group: /^size-probe-/ },
  };
  assert.deepEqual(
    Object.keys(policies).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    workflows,
    "every workflow has an explicit concurrency cancellation policy",
  );
  for (const rel of workflows) {
    const block = concurrencyBlock(rel, readText(path.join(REPO, rel)));
    const group = groupOf(block);
    const cancel = cancelOf(block);
    assert.ok(group, `${rel} concurrency must declare group`);
    assert.ok(cancel, `${rel} concurrency must declare cancel-in-progress`);
    assert.match(group, policies[rel].group, `${rel} concurrency group matches its job isolation scope`);
    assert.equal(cancel, policies[rel].cancel, `${rel} cancel-in-progress matches its job role`);
  }
  });

test("every strategy matrix is non-empty, unique and aligned with job, artifact and shard labels (PD-805)", () => {
  const splitJobs = (text) =>
    text.slice(text.indexOf("\njobs:\n") + 1).split(/\n(?= {2}[a-z][\w-]*:\s*(?:#.*)?\n)/).slice(1);
  const jobNameOf = (job) => job.match(/^ {2}([\w-]+):/)[1];
  const compareCodeUnits = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const scalar = (raw) => {
    const value = raw.trim();
    const quoted = /^"(.*)"$/.exec(value) ?? /^'(.*)'$/.exec(value);
    return quoted ? quoted[1] : value;
  };
  const parseMappingLine = (line, label) => {
    const match = /^ {1,}(?:- )?([A-Za-z_][\w-]*):\s*(.+?)\s*$/.exec(line);
    assert.ok(match, `${label}: unsupported matrix line '${line.trim()}'`);
    return [match[1], scalar(match[2])];
  };
  const parseMatrix = (rel, jobName, jobText) => {
    const lines = jobText.split("\n");
    const strategyIndex = lines.findIndex((line) => /^ {4}strategy:\s*$/.test(line));
    assert.ok(strategyIndex >= 0, `${rel}:${jobName} declares strategy`);
    const strategyLines = [];
    for (let i = strategyIndex + 1; i < lines.length; i += 1) {
      if (lines[i].trim() !== "" && lines[i].search(/\S/) <= 4) break;
      strategyLines.push(lines[i]);
    }
    assert.match(strategyLines.join("\n"), /^ {6}fail-fast:\s*false\s*$/m, `${rel}:${jobName} sets fail-fast: false`);
    const matrixRel = strategyLines.findIndex((line) => /^ {6}matrix:\s*$/.test(line));
    assert.ok(matrixRel >= 0, `${rel}:${jobName} declares a matrix`);
    const axes = new Map();
    const dynamic = new Map();
    const include = [];
    const exclude = [];
    let section = null;
    let row = null;
    for (let i = matrixRel + 1; i < strategyLines.length; i += 1) {
      const line = strategyLines[i];
      if (line.trim() === "" || line.trim().startsWith("#")) continue;
      const indent = line.search(/\S/);
      if (indent <= 6) break;
      if (indent === 8) {
        if (/^ {8}include:\s*$/.test(line)) {
          section = include;
          row = null;
          continue;
        }
        if (/^ {8}exclude:\s*$/.test(line)) {
          section = exclude;
          row = null;
          continue;
        }
        section = null;
        row = null;
        const [key, value] = parseMappingLine(line, `${rel}:${jobName}`);
        if (/^\$\{\{.*\}\}$/.test(value)) {
          dynamic.set(key, value);
          continue;
        }
        const list = /^\[(.*)\]$/.exec(value);
        assert.ok(list, `${rel}:${jobName} matrix axis '${key}' must be an inline list or expression`);
        const raw = list[1].split(",").map((entry) => scalar(entry));
        assert.ok(raw.length > 0 && raw.every((entry) => entry !== ""), `${rel}:${jobName} matrix axis '${key}' must not be empty`);
        assert.equal(new Set(raw).size, raw.length, `${rel}:${jobName} matrix axis '${key}' repeats a value`);
        axes.set(key, raw);
        continue;
      }
      assert.ok(section, `${rel}:${jobName} matrix line has no include/exclude owner: '${line.trim()}'`);
      if (/^ {10}-\s+/.test(line)) {
        row = {};
        section.push(row);
      }
      assert.ok(row, `${rel}:${jobName} matrix list item has no leading '- key: value'`);
      const [key, value] = parseMappingLine(line, `${rel}:${jobName}`);
      assert.ok(Object.hasOwn(row, key) === false, `${rel}:${jobName} matrix row repeats key '${key}'`);
      row[key] = value;
    }
    assert.ok(axes.size + dynamic.size + include.length > 0, `${rel}:${jobName} matrix is empty`);
    assert.equal(new Set(include.map((entry) => JSON.stringify(entry))).size, include.length, `${rel}:${jobName} include has duplicate rows`);
    for (const entry of [...include, ...exclude]) {
      assert.ok(Object.keys(entry).length > 0, `${rel}:${jobName} matrix row is empty`);
    }
    const dynamicOnly = dynamic.size > 0;
    if (dynamicOnly) {
      assert.equal(axes.size, 0, `${rel}:${jobName} mixes expression and static axes`);
      assert.equal(include.length, 0, `${rel}:${jobName} mixes expression axis and include`);
    }
    let combinations = axes.size > 0 ? [{}] : [];
    if (axes.size > 0) {
      for (const [key, values] of axes) {
        combinations = combinations.flatMap((entry) => values.map((value) => ({ ...entry, [key]: value })));
      }
      for (const entry of exclude) {
        for (const [key, value] of Object.entries(entry)) {
          assert.ok(axes.has(key), `${rel}:${jobName} exclude references unknown axis '${key}'`);
          assert.ok(axes.get(key).includes(String(value)), `${rel}:${jobName} exclude value '${value}' is not in axis '${key}'`);
        }
      }
      combinations = combinations.filter(
        (entry) => !exclude.some((rule) => Object.entries(rule).every(([key, value]) => String(entry[key]) === value)),
      );
    } else {
      assert.equal(exclude.length, 0, `${rel}:${jobName} exclude needs a base axis`);
    }
    if (include.length > 0) {
      const merged = include.flatMap((entry) => combinations.map((base) => ({ ...base, ...entry })));
      combinations = [...combinations, ...merged, ...include];
    }
    if (!dynamicOnly) assert.ok(combinations.length > 0, `${rel}:${jobName} matrix yields no job`);
    return { rel, jobName, jobText, axes, dynamic, include, exclude, combinations };
  };
  const parsed = [];
  for (const rel of workflows) {
    for (const job of splitJobs(readText(path.join(REPO, rel)))) {
      if (!/^ {4}strategy:\s*$/m.test(job)) continue;
      const matrix = parseMatrix(rel, jobNameOf(job), job);
      parsed.push(matrix);
      assert.match(
        matrix.jobText.match(/^ {4}name:\s*(.+)$/m)?.[1] ?? "",
        /\$\{\{\s*matrix\./,
        `${rel}:${matrix.jobName} job name must identify its matrix entry`,
      );
      const declared = matrix.dynamic.size > 0 ? new Set(matrix.dynamic.keys()) : null;
      for (const key of new Set([...matrix.jobText.matchAll(/\bmatrix\.([A-Za-z_][\w-]*)/g)].map((match) => match[1]))) {
        if (declared) {
          assert.ok(declared.has(key), `${rel}:${matrix.jobName} references undeclared matrix key '${key}'`);
        } else {
          assert.ok(
            matrix.combinations.every(
              (entry) => Object.hasOwn(entry, key) && entry[key] !== undefined && entry[key] !== "",
            ),
            `${rel}:${matrix.jobName} uses matrix.${key}, which is missing from at least one matrix entry`,
          );
        }
      }
      const jobLines = matrix.jobText.split("\n");
      for (let i = 0; i < jobLines.length; i += 1) {
        if (!jobLines[i].includes("actions/upload-artifact@")) continue;
        const uploadName = extractStepBlock(jobLines, i).match(/^\s+name:\s*(.+?)\s*$/m)?.[1] ?? "";
        assert.match(
          uploadName,
          /\$\{\{\s*matrix\./,
          `${rel}:${matrix.jobName} matrix upload artifact '${uploadName}' needs a matrix discriminator`,
        );
      }
    }
  }
  assert.ok(parsed.length >= 6, `expected at least six matrix jobs, found ${parsed.length}`);

  // Static shard matrices number 1..n and every "/n" label, env spec and source script uses the same n.
  for (const matrix of parsed.filter((entry) => entry.axes.has("shard"))) {
    const raw = matrix.axes.get("shard");
    assert.ok(raw.every((value) => /^[1-9]\d*$/.test(value)), `${matrix.rel}:${matrix.jobName} shard values must be positive integers`);
    const shards = raw.map(Number);
    assert.deepEqual(shards, Array.from({ length: shards.length }, (_, i) => i + 1), `${matrix.rel}:${matrix.jobName} shards must be 1..n`);
    const totals = new Set([
      ...[...matrix.jobText.matchAll(/\$\{\{\s*matrix\.shard\s*\}\}\s*\/\s*(\d+)/g)].map((match) => Number(match[1])),
      ...[...matrix.jobText.matchAll(/\$\{MATRIX_SHARD\}\s*\/\s*(\d+)/g)].map((match) => Number(match[1])),
    ]);
    assert.ok(totals.size >= 1, `${matrix.rel}:${matrix.jobName} shard total label is missing`);
    for (const total of totals) {
      assert.equal(total, shards.length, `${matrix.rel}:${matrix.jobName} shard total /${total} differs from matrix size ${shards.length}`);
    }
  }

  // The push node-tests matrix comes from changes outputs and has no fallback that could make it empty.
  const pushNode = parsed.find((entry) => entry.rel === ".github/workflows/ci.yml" && entry.jobName === "node-tests");
  assert.ok(pushNode, "ci.yml node-tests is a matrix job");
  assert.deepEqual([...pushNode.dynamic.entries()], [["shard", "${{ fromJSON(needs.changes.outputs.node_shards) }}"]]);
  const ci = readText(path.join(REPO, ".github/workflows/ci.yml"));
  const changes = splitJobs(ci).find((job) => job.startsWith("  changes:"));
  assert.match(changes, /^\s{6}node_shards:\s*\$\{\{\s*steps\.scope\.outputs\.node_shards\s*\}\}\s*$/m, "changes exposes node_shards");
  assert.match(changes, /^\s{6}node_shard_total:\s*\$\{\{\s*steps\.scope\.outputs\.node_shard_total\s*\}\}\s*$/m, "changes exposes node_shard_total");
  assert.match(pushNode.jobText, /^\s{4}needs:\s*\[changes\]\s*$/m, "node-tests waits for the scope outputs");
  assert.match(
    pushNode.jobText.match(/^ {4}name:\s*(.+)$/m)?.[1] ?? "",
    /\$\{\{\s*matrix\.shard\s*\}\}\/\$\{\{\s*needs\.changes\.outputs\.node_shard_total\s*\}\}/,
    "node-tests job name uses the same shard total output",
  );
  assert.match(
    pushNode.jobText,
    /SHARD_SPEC:\s*\$\{\{\s*matrix\.shard\s*\}\}\/\$\{\{\s*needs\.changes\.outputs\.node_shard_total\s*\}\}/,
    "node-tests passes the same shard total output to the selector",
  );
  assert.doesNotMatch(pushNode.jobText, /node_shards[^\n]*\|\|\s*'\[\]'/, "push matrix has no empty-array fallback");

  // fuzz-smoke mirrors the cargo-fuzz binaries and every seed directory exists and is populated.
  const fuzz = parsed.find((entry) => entry.rel === ".github/workflows/fuzz-smoke.yml" && entry.jobName === "fuzz-smoke");
  assert.ok(fuzz, "fuzz-smoke matrix job exists");
  const fuzzTargets = fuzz.include.map((entry) => entry.target);
  assert.equal(new Set(fuzzTargets).size, fuzzTargets.length, "fuzz targets are unique");
  const fuzzFiles = fs
    .readdirSync(path.join(REPO, "fuzz/fuzz_targets"))
    .filter((name) => name.endsWith(".rs"))
    .map((name) => name.slice(0, -3))
    .sort(compareCodeUnits);
  assert.deepEqual([...fuzzTargets].sort(compareCodeUnits), fuzzFiles, "fuzz matrix targets match fuzz/fuzz_targets");
  const fuzzBins = [...readText(path.join(REPO, "fuzz/Cargo.toml")).matchAll(/^\[\[bin\]\]\nname = "([^"]+)"/gm)]
    .map((match) => match[1])
    .sort(compareCodeUnits);
  assert.deepEqual([...fuzzTargets].sort(compareCodeUnits), fuzzBins, "fuzz matrix targets match fuzz/Cargo.toml [[bin]] entries");
  for (const entry of fuzz.include) {
    const seedDirs = entry.seeds.split(/\s+/).filter(Boolean);
    assert.ok(seedDirs.length > 0, `${entry.target} lists seed directories`);
    for (const dir of seedDirs) {
      const full = path.join(REPO, dir);
      assert.ok(fs.existsSync(full) && fs.statSync(full).isDirectory(), `${entry.target} seed directory '${dir}' exists`);
      assert.ok(fs.readdirSync(full).length > 0, `${entry.target} seed directory '${dir}' is not empty`);
    }
  }
  assert.match(fuzz.jobText, /name:\s*fuzz-artifacts-\$\{\{\s*matrix\.target\s*\}\}/, "fuzz crash artifacts are per target");
  assert.match(fuzz.jobText, /key:\s*fuzz-nightly-\$\{\{\s*matrix\.target\s*\}\}/, "fuzz cache key is per target");

  // Release build matrices produce exactly one release-<platform> artifact per known release platform.
  const release = readText(path.join(REPO, ".github/workflows/release.yml"));
  const releaseJobs = splitJobs(release);
  const releaseArtifacts = [];
  for (const matrix of parsed.filter((entry) => entry.rel === ".github/workflows/release.yml" && entry.combinations.some((entry) => entry.platform))) {
    const job = releaseJobs.find((text) => jobNameOf(text) === matrix.jobName);
    assert.match(job, /name:\s*release-\$\{\{\s*matrix\.platform\s*\}\}/, `${matrix.jobName} uploads release-<platform>`);
    for (const { platform } of matrix.combinations) {
      assert.ok(Object.hasOwn(PLATFORMS, platform), `${matrix.jobName} matrix platform '${platform}' is known to release-assets`);
      releaseArtifacts.push(`release-${platform}`);
    }
  }
  const windowsRelease = releaseJobs.find((job) => job.startsWith("  build-windows-release:"));
  assert.match(windowsRelease, /name:\s*release-windows-x64\b/, "Windows uploads release-windows-x64");
  releaseArtifacts.push("release-windows-x64");
  assert.equal(new Set(releaseArtifacts).size, releaseArtifacts.length, "release artifact names are unique across matrix entries");
  assert.deepEqual(
    [...releaseArtifacts].sort(compareCodeUnits),
    Object.keys(PLATFORMS).map((platform) => `release-${platform}`).sort(compareCodeUnits),
    "release matrices cover every release platform exactly once",
  );
  const publish = release.slice(release.indexOf("  publish-release:"));
  assert.match(publish, /pattern:\s*release-\*\n\s+merge-multiple:\s*true/, "publish-release collects every release-* artifact");
  });

test("scheduled workflows keep valid staggered cron triggers, manual dispatch, and bounded read-only jobs (PD-806)", () => {
  const splitJobs = (text) =>
    text.slice(text.indexOf("\njobs:\n") + 1).split(/\n(?= {2}[a-z][\w-]*:\s*(?:#.*)?\n)/).slice(1);
  const jobNameOf = (job) => job.match(/^ {2}([\w-]+):/)[1];
  const triggerOf = (text) => text.slice(text.indexOf("\non:") + 1, text.indexOf("\njobs:\n"));
  const topBlockOf = (text, key) => {
    const start = text.indexOf(`\n${key}:\n`);
    if (start < 0) return null;
    const lines = text.slice(start + 1).split("\n");
    const block = [lines[0]];
    for (let i = 1; i < lines.length; i += 1) {
      const line = lines[i];
      if (line.trim() !== "" && line.search(/\S/) === 0) break;
      block.push(line);
    }
    return block.join("\n");
  };

  const cronRanges = [
    [0, 59],
    [0, 23],
    [1, 31],
    [1, 12],
    [0, 7],
  ];
  const expandCronField = (field, min, max, label) => {
    const values = new Set();
    for (const part of field.split(",")) {
      assert.match(part, /^(?:\*|\d+(?:-\d+)?)(?:\/\d+)?$/, `${label}: invalid cron field '${field}'`);
      const [base, stepText] = part.split("/");
      const step = stepText === undefined ? 1 : Number(stepText);
      assert.ok(Number.isInteger(step) && step > 0, `${label}: cron step must be positive in '${field}'`);
      let start;
      let end;
      if (base === "*") {
        start = min;
        end = max;
      } else if (base.includes("-")) {
        [start, end] = base.split("-").map(Number);
      } else {
        start = Number(base);
        end = stepText === undefined ? start : max;
      }
      assert.ok(start >= min && end <= max && start <= end, `${label}: cron field '${field}' must stay within ${min}-${max}`);
      for (let value = start; value <= end; value += step) values.add(value);
    }
    return values;
  };
  const parseCron = (expression, label) => {
    const fields = expression.trim().split(/\s+/);
    assert.equal(fields.length, 5, `${label}: cron '${expression}' must have 5 fields`);
    const sets = fields.map((field, index) => expandCronField(field, ...cronRanges[index], label));
    if (sets[4].has(7)) {
      sets[4].delete(7);
      sets[4].add(0);
    }
    return {
      minute: sets[0],
      hour: sets[1],
      dom: sets[2],
      month: sets[3],
      dow: sets[4],
      domAny: fields[2] === "*",
      dowAny: fields[4] === "*",
    };
  };
  const cronFires = (cron) => {
    const fires = [];
    for (let offset = 0; offset < 1461; offset += 1) {
      const day = new Date(Date.UTC(2024, 0, 1) + offset * 86400000);
      if (!cron.month.has(day.getUTCMonth() + 1)) continue;
      const domOk = cron.dom.has(day.getUTCDate());
      const dowOk = cron.dow.has(day.getUTCDay());
      const dayOk = !cron.domAny && !cron.dowAny ? domOk || dowOk : domOk && dowOk;
      if (!dayOk) continue;
      const date = day.toISOString().slice(0, 10);
      for (const hour of cron.hour) {
        for (const minute of cron.minute) {
          fires.push(`${date}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}Z`);
        }
      }
    }
    return fires;
  };

  const expectedScheduled = [
    ".github/workflows/ci-full.yml",
    ".github/workflows/dependency-audit.yml",
    ".github/workflows/fuzz-smoke.yml",
    ".github/workflows/latest-guard.yml",
    ".github/workflows/linux-gui-smoke.yml",
    ".github/workflows/release-artifact-smoke.yml",
    ".github/workflows/rhwp-upstream-check.yml",
  ];
  const expectedTargets = {
    ".github/workflows/ci-full.yml": [
      "checks",
      "node-tests",
      "checks-rust",
      "rust-windows",
      "sonar",
      "verify",
      "verify-quicklook",
      "hwp-bundle",
      "webkit-dom",
      "webkit-dom-linux",
      "verify-linux",
      "verify-windows",
      "notify-failure",
    ],
    ".github/workflows/dependency-audit.yml": ["audit-npm", "audit-cargo"],
    ".github/workflows/fuzz-smoke.yml": ["fuzz-smoke"],
    ".github/workflows/latest-guard.yml": ["verify-latest"],
    ".github/workflows/linux-gui-smoke.yml": ["linux-gui-smoke"],
    ".github/workflows/release-artifact-smoke.yml": [
      "resolve",
      "windows-artifact-smoke",
      "linux-artifact-smoke",
      "windows-updater-verify",
      "macos-updater-verify",
    ],
    ".github/workflows/rhwp-upstream-check.yml": ["probe-and-build", "verify-candidate-webkit-hwp"],
  };
  // Only the read-only short latest-guard check supersedes an overlapping run; every other schedule run is serialized or PR-only.
  const expectedScheduleCancel = {
    ".github/workflows/ci-full.yml": false,
    ".github/workflows/dependency-audit.yml": false,
    ".github/workflows/fuzz-smoke.yml": false,
    ".github/workflows/latest-guard.yml": true,
    ".github/workflows/linux-gui-smoke.yml": false,
    ".github/workflows/release-artifact-smoke.yml": false,
    ".github/workflows/rhwp-upstream-check.yml": false,
  };

  const scheduled = [];
  const fires = new Map();
  const groups = new Map();
  for (const rel of workflows) {
    const text = readText(path.join(REPO, rel));
    const trigger = triggerOf(text);
    const triggerLines = trigger.split("\n");
    const scheduleIndex = triggerLines.findIndex((line) => /^ {2}schedule:\s*$/.test(line));
    if (scheduleIndex < 0) continue;
    scheduled.push(rel);
    assert.match(trigger, /^ {2}workflow_dispatch:/m, `${rel} schedule must stay runnable by hand with workflow_dispatch`);

    const crons = [];
    for (let i = scheduleIndex + 1; i < triggerLines.length; i += 1) {
      const line = triggerLines[i];
      if (line.trim() !== "" && line.search(/\S/) <= 2) break;
      const match = line.match(/^ {4}-\s*cron:\s*["']([^"']+)["']\s*$/);
      if (match) crons.push(match[1]);
    }
    assert.ok(crons.length >= 1, `${rel} schedule must declare at least one cron expression`);
    for (const expression of crons) {
      const label = `${rel} cron '${expression}'`;
      const cron = parseCron(expression, label);
      for (const at of cronFires(cron)) {
        const previous = fires.get(at);
        assert.ok(previous === undefined, `schedule collision at ${at}: ${previous} overlaps ${label}`);
        fires.set(at, label);
      }
    }

    const topPermissions = topBlockOf(text.slice(0, text.indexOf("\njobs:\n")), "permissions");
    assert.ok(topPermissions, `${rel} must declare top-level permissions`);
    const topGrants = [...topPermissions.matchAll(/^ {2}([\w-]+):\s*(\S+)\s*$/gm)].map((m) => `${m[1]}: ${m[2]}`);
    assert.deepEqual(topGrants, ["contents: read"], `${rel} scheduled runs keep read-only top-level permissions`);

    const concurrency = topBlockOf(text, "concurrency");
    assert.ok(concurrency, `${rel} scheduled workflow must declare top-level concurrency`);
    const group = concurrency.match(/^ {2}group:\s*(\S.*?)\s*$/m)?.[1];
    assert.ok(group, `${rel} concurrency must declare a group`);
    assert.ok(!groups.has(group), `${rel} concurrency group '${group}' collides with ${groups.get(group)}`);
    groups.set(group, rel);
    const cancel = concurrency.match(/^ {2}cancel-in-progress:\s*(.+?)\s*$/m)?.[1];
    assert.ok(cancel, `${rel} concurrency must declare cancel-in-progress explicitly`);
    let cancelOnSchedule;
    if (cancel === "true") cancelOnSchedule = true;
    else if (cancel === "false" || cancel === "${{ github.event_name == 'pull_request' }}") cancelOnSchedule = false;
    else assert.fail(`${rel} concurrency cancel-in-progress '${cancel}' must resolve explicitly for schedule runs`);
    assert.equal(cancelOnSchedule, expectedScheduleCancel[rel], `${rel} schedule cancel-in-progress policy changed`);

    const jobs = splitJobs(text);
    assert.ok(jobs.length >= 1, `${rel} has a schedule trigger but no target jobs`);
    const jobNames = jobs.map(jobNameOf);
    for (const target of expectedTargets[rel]) {
      assert.ok(jobNames.includes(target), `${rel} schedule target job '${target}' is missing`);
    }
    for (const job of jobs) {
      const name = jobNameOf(job);
      const timeout = job.match(/^ {4}timeout-minutes:\s*(\d+)\s*$/m);
      assert.ok(timeout && Number(timeout[1]) > 0, `${rel} job '${name}' needs a positive timeout-minutes`);
      const header = job.split(/^ {4}steps:/m, 1)[0];
      assert.doesNotMatch(header, /^ {4}if:.*github\.event_name/m, `${rel} job '${name}' must not gate out schedule events`);
      const inlineNeeds = job.match(/^ {4}needs:\s*\[([^\]]*)\]\s*$/m);
      const scalarNeeds = job.match(/^ {4}needs:\s*([\w-]+)\s*$/m);
      const blockNeeds = job.match(/^ {4}needs:\s*\n((?: {6}- [\w-]+\n)+)/m);
      const needs = new Set();
      if (inlineNeeds) for (const value of inlineNeeds[1].split(",")) if (value.trim()) needs.add(value.trim());
      if (scalarNeeds) needs.add(scalarNeeds[1]);
      if (blockNeeds) for (const m of blockNeeds[1].matchAll(/^ {6}- ([\w-]+)$/gm)) needs.add(m[1]);
      for (const needed of needs) {
        assert.ok(jobNames.includes(needed), `${rel} job '${name}' needs missing target job '${needed}'`);
      }
      const jobPermissions = job.match(/^ {4}permissions:\s*\n((?: {6}.*\n)+)/m);
      if (jobPermissions) {
        for (const m of jobPermissions[1].matchAll(/^ {6}([\w-]+):\s*(\S+)\s*$/gm)) {
          const notifier = rel === ".github/workflows/ci-full.yml" && name === "notify-failure";
          assert.ok(
            m[2] === "read" || (notifier && m[1] === "issues" && m[2] === "write"),
            `${rel} job '${name}' must not grant write permission '${m[1]}: ${m[2]}'`,
          );
        }
      }
    }
  }
  assert.deepEqual(scheduled, expectedScheduled, "scheduled workflow set must stay explicit (no stale or orphan schedule triggers)");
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

test("dependency update automation config covers every tracked lockfile with bounded weekly version updates", () => {
  const config = readText(path.join(REPO, ".github/dependabot.yml"));
  assert.match(config, /^version: 2$/m, "dependabot config uses schema version 2");
  assert.match(config, /# This file enables version updates only\./m, "config states it controls version updates");
  assert.match(config, /Security updates are a separate repository security/m, "config documents security updates as a separate setting");
  assert.doesNotMatch(config, /^\s+ignore:/m, "config carries no ignore suppression without a dated policy decision");
  assert.doesNotMatch(config, /^\s+allow:/m, "config carries no allow restriction without a dated policy decision");
  assert.doesNotMatch(config, /^\s+target-branch:/m, "default branch keeps labels and commit-message rules on security updates too");

  const lines = config.split("\n");
  const updatesStart = lines.findIndex((line) => /^updates:\s*$/.test(line));
  assert.ok(updatesStart >= 0, "config defines top-level updates:");
  const entries = [];
  for (let i = updatesStart + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^\S/.test(line) && !line.startsWith("#")) {
      assert.fail(`unexpected top-level dependabot key after updates: ${line}`);
    }
    if (/^  - /.test(line)) {
      entries.push([line.replace(/^  - /, "    ")]);
    } else if (entries.length > 0) {
      entries[entries.length - 1].push(line);
    } else if (line.trim() !== "" && !line.trim().startsWith("#")) {
      assert.fail(`unexpected dependabot config line before first update entry: ${line}`);
    }
  }
  assert.ok(entries.length >= 4, "config lists every package ecosystem and directory");

  const unquote = (value) => value.replace(/^"(.*)"$/, "$1");
  const scalar = (blockLines, indent, key) => {
    const prefix = `${" ".repeat(indent)}${key}:`;
    const line = blockLines.find((entry) => entry.startsWith(prefix));
    return line === undefined ? undefined : unquote(line.slice(prefix.length).trim());
  };
  const block = (blockLines, indent, key) => {
    const header = `${" ".repeat(indent)}${key}:`;
    const index = blockLines.findIndex((line) => line === header);
    if (index < 0) return null;
    const out = [];
    for (let i = index + 1; i < blockLines.length; i += 1) {
      const line = blockLines[i];
      if (line.trim() === "" || line.trim().startsWith("#")) continue;
      if (line.search(/\S/) <= indent) break;
      out.push(line);
    }
    return out;
  };
  const list = (blockLines, indent, key) => {
    if (!blockLines) return null;
    const header = `${" ".repeat(indent)}${key}:`;
    const index = blockLines.findIndex((line) => line === header);
    if (index < 0) return null;
    const items = [];
    for (let i = index + 1; i < blockLines.length; i += 1) {
      const line = blockLines[i];
      if (line.trim() === "" || line.trim().startsWith("#")) continue;
      if (line.search(/\S/) <= indent) break;
      const match = line.match(/^\s+-\s+(.+?)\s*$/);
      assert.ok(match, `expected a list item under ${key}: ${line}`);
      items.push(unquote(match[1]));
    }
    return items;
  };
  const parseGroups = (entry) => {
    const groupLines = block(entry, 4, "groups");
    assert.ok(groupLines && groupLines.length > 0, "each update entry defines groups:");
    const groups = {};
    let active = null;
    for (const line of groupLines) {
      const header = line.match(/^ {6}([a-z][a-z0-9-]*):\s*$/);
      if (header) {
        active = header[1];
        assert.equal(groups[active], undefined, `duplicate group id ${active}`);
        groups[active] = [];
      } else {
        assert.ok(active, `group property before group id: ${line}`);
        groups[active].push(line);
      }
    }
    return Object.fromEntries(
      Object.entries(groups).map(([id, groupEntry]) => [
        id,
        {
          appliesTo: scalar(groupEntry, 8, "applies-to"),
          patterns: list(groupEntry, 8, "patterns"),
          updateTypes: list(groupEntry, 8, "update-types"),
        },
      ]),
    );
  };

  const parsed = entries.map((entry) => {
    const scheduleLines = block(entry, 4, "schedule");
    const commitLines = block(entry, 4, "commit-message");
    assert.ok(scheduleLines, "update entry defines schedule:");
    assert.ok(commitLines, "update entry defines commit-message:");
    return {
      ecosystem: scalar(entry, 4, "package-ecosystem"),
      directory: scalar(entry, 4, "directory"),
      schedule: {
        interval: scalar(scheduleLines, 6, "interval"),
        day: scalar(scheduleLines, 6, "day"),
        time: scalar(scheduleLines, 6, "time"),
        timezone: scalar(scheduleLines, 6, "timezone"),
      },
      limit: Number(scalar(entry, 4, "open-pull-requests-limit")),
      groups: parseGroups(entry),
      labels: list(entry, 4, "labels"),
      commitMessage: {
        prefix: scalar(commitLines, 6, "prefix"),
        prefixDevelopment: scalar(commitLines, 6, "prefix-development"),
        include: scalar(commitLines, 6, "include"),
      },
    };
  });

  const skippedDirs = new Set([".git", ".worktrees", ".scratch", "node_modules", "target", "third_party"]);
  const lockDirs = [];
  const walk = (dir, rel) => {
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      if (item.isDirectory()) {
        if (skippedDirs.has(item.name)) continue;
        walk(path.join(dir, item.name), rel ? `${rel}/${item.name}` : item.name);
      } else if (item.name === "Cargo.lock") {
        lockDirs.push(`cargo:${rel ? `/${rel}` : "/"}`);
      } else if (item.name === "package-lock.json") {
        lockDirs.push(`npm:${rel ? `/${rel}` : "/"}`);
      }
    }
  };
  walk(REPO, "");
  const expectedKeys = [...lockDirs, "github-actions:/"].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const actualKeys = parsed.map((entry) => `${entry.ecosystem}:${entry.directory}`);
  assert.equal(new Set(actualKeys).size, actualKeys.length, "each ecosystem+directory pair appears once");
  assert.deepEqual([...actualKeys].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)), expectedKeys, "every tracked lockfile directory and github-actions has one entry");

  const expectedDay = { "github-actions": "monday", cargo: "tuesday", npm: "wednesday" };
  const expectedLabels = { "github-actions": ["dependencies", "ci"], cargo: ["dependencies", "chore"], npm: ["dependencies", "chore"] };
  const expectedCommit = {
    "github-actions": { prefix: "ci", prefixDevelopment: undefined, include: "scope" },
    cargo: { prefix: "build", prefixDevelopment: undefined, include: "scope" },
    npm: { prefix: "build", prefixDevelopment: "build", include: "scope" },
  };
  const groupIds = new Set();
  for (const item of parsed) {
    const key = `${item.ecosystem}:${item.directory}`;
    assert.ok(["github-actions", "cargo", "npm"].includes(item.ecosystem), `${key} uses a supported ecosystem`);
    assert.match(item.directory, /^\/(?:$|[A-Za-z0-9._/-]+)$/, `${key} uses a repository-relative directory`);
    assert.equal(item.schedule.interval, "weekly", `${key} checks weekly`);
    assert.equal(item.schedule.day, expectedDay[item.ecosystem], `${key} spreads ecosystem checks to its scheduled day`);
    assert.equal(item.schedule.time, "03:00", `${key} checks at 03:00 local time`);
    assert.equal(item.schedule.timezone, "Asia/Seoul", `${key} pins the schedule timezone`);
    assert.ok(Number.isInteger(item.limit) && item.limit >= 1 && item.limit <= 5, `${key} caps open version-update pull requests at 5 or fewer`);
    assert.deepEqual(item.labels, expectedLabels[item.ecosystem], `${key} uses the fixed label set`);
    assert.deepEqual(item.commitMessage, expectedCommit[item.ecosystem], `${key} uses the repository Conventional Commits prefix`);

    const ids = Object.keys(item.groups);
    assert.ok(ids.length >= 1, `${key} defines at least one version-update group`);
    for (const id of ids) {
      assert.match(id, /^[a-z][a-z0-9-]*[a-z]$/, `${key} group id ${id} is a branch-safe lowercase identifier`);
      assert.ok(!groupIds.has(id), `group id ${id} is unique across entries`);
      groupIds.add(id);
      const group = item.groups[id];
      assert.equal(group.appliesTo, "version-updates", `${key} group ${id} applies only to version updates`);
      assert.deepEqual(group.patterns, ["*"], `${key} group ${id} covers every dependency`);
      assert.deepEqual(
        [...group.updateTypes].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
        ["minor", "patch"],
        `${key} group ${id} groups only minor and patch updates`,
      );
    }
  }
});

test("workflow secrets pass only through env or reusable-workflow mappings and never reach logs or env files", () => {
  const secretOfLine = /^\s+([A-Za-z0-9_-]+):\s*\$\{\{\s*secrets\.([A-Z0-9_]+)(?:\s*\|\|\s*'-')?\s*\}\}\s*$/;
  const referenced = new Set();
  for (const rel of allCiYaml) {
    const text = readText(path.join(REPO, rel));
    assert.doesNotMatch(text, /^\s*secrets:\s*inherit\b/m, `${rel} must not use secrets: inherit`);
    assert.doesNotMatch(text, /^\s*set\s+-x\b/m, `${rel} must not enable shell tracing`);
    const mappedEnv = new Set();
    const lines = text.split("\n");
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (line.trim().startsWith("#") || !line.includes("secrets.")) continue;
      const match = line.match(secretOfLine);
      assert.ok(
        match,
        `${rel}:${i + 1} secret must be mapped on its own line in env: or reusable-workflow secrets: (${line.trim()})`,
      );
      referenced.add(match[2]);
      mappedEnv.add(match[1]);
    }
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (line.trim().startsWith("#")) continue;
      const prints = /\b(?:echo|printf|cat|tee|Write-Host|Write-Output)\b/.test(line);
      const writesEnvFile = />>\s*"\$(?:GITHUB_ENV|GITHUB_OUTPUT|GITHUB_PATH)"|\$env:GITHUB_(?:ENV|OUTPUT|PATH)\b/.test(line);
      if (!prints && !writesEnvFile) continue;
      for (const name of mappedEnv) {
        const expansion = new RegExp(`\\$(?:\\{)?${name}\\b`);
        assert.doesNotMatch(line, expansion, `${rel}:${i + 1} must not print or write secret-derived ${name}`);
      }
      assert.doesNotMatch(line, /\$\{\{\s*secrets\./, `${rel}:${i + 1} must not interpolate a secret into a command or file`);
    }
  }
  assert.deepEqual(
    [...referenced].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    [
      "APPLE_API_ISSUER",
      "APPLE_API_KEY",
      "APPLE_API_KEY_ID",
      "APPLE_CERTIFICATE",
      "APPLE_CERTIFICATE_PASSWORD",
      "APPLE_SIGNING_IDENTITY",
      "APPLE_TEAM_ID",
      "CI_ALERT_WEBHOOK_URL",
      "GITHUB_TOKEN",
      "SONAR_TOKEN",
      "TAURI_SIGNING_PRIVATE_KEY",
      "TAURI_SIGNING_PRIVATE_KEY_PASSWORD",
    ],
    "the workflow secret inventory stays fixed",
  );

  const ciFull = readText(path.join(REPO, ".github/workflows/ci-full.yml"));
  const callBlock = ciFull.slice(ciFull.indexOf("\n  workflow_call:"), ciFull.indexOf("\nconcurrency:"));
  const declared = [...callBlock.matchAll(/^ {6}([A-Z0-9_]+):\s*$/gm)].map((m) => m[1]).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const release = readText(path.join(REPO, ".github/workflows/release.yml"));
  const fullGate = release.slice(release.indexOf("\n  full-gate:"), release.indexOf("\n  release-macos:"));
  const forwarded = [...fullGate.matchAll(/^ {6}([A-Z0-9_]+): \$\{\{ secrets\.([A-Z0-9_]+) \}\}$/gm)]
    .map((m) => {
      assert.equal(m[1], m[2], "full-gate forwards each secret under the same name");
      return m[1];
    })
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  assert.deepEqual(declared, forwarded, "release.yml forwards exactly the secrets declared by ci-full.yml");
  assert.equal(declared.length, 9, "ci-full.yml declares its nine input secrets explicitly");
});

test("the documented workflow secret inventory matches every secret reference", () => {
  const development = readText(path.join(REPO, "docs/DEVELOPMENT.md"));
  for (const name of [
    "GITHUB_TOKEN",
    "TAURI_SIGNING_PRIVATE_KEY",
    "TAURI_SIGNING_PRIVATE_KEY_PASSWORD",
    "SONAR_TOKEN",
    "APPLE_SIGNING_IDENTITY",
    "APPLE_CERTIFICATE",
    "APPLE_CERTIFICATE_PASSWORD",
    "APPLE_TEAM_ID",
    "APPLE_API_KEY",
    "APPLE_API_KEY_ID",
    "APPLE_API_ISSUER",
    "CI_ALERT_WEBHOOK_URL",
  ]) {
    assert.ok(development.includes(`\`${name}\``), `docs/DEVELOPMENT.md records the workflow secret ${name}`);
  }
  assert.match(development, /워크플로 환경변수·시크릿 계약/, "docs/DEVELOPMENT.md has the secret contract section");
  assert.match(development, /시크릿 값은 로그·아티팩트·`GITHUB_ENV`·`GITHUB_OUTPUT`·`GITHUB_STEP_SUMMARY`에 쓰지 않으며/);
  assert.match(development, /시크릿을 넣은 실제 호스팅 러너 실행은 미확인/);
});

test("workflow and composite-action env blocks have no duplicate or shadowed names", () => {
  const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  for (const rel of allCiYaml) {
    const isWorkflow = rel.startsWith(".github/workflows/");
    const lines = readText(path.join(REPO, rel)).split("\n");
    const blocks = [];
    let current = null;
    let job = "";
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (line.trim() === "" || line.trim().startsWith("#")) continue;
      const indent = line.search(/\S/);
      if (current && indent <= current.indent) current = null;
      if (isWorkflow && !current && indent === 2 && /^ {2}[a-z][\w-]*:\s*$/.test(line)) {
        job = line.match(/^ {2}([\w-]+):/)[1];
        continue;
      }
      if (/^\s*env:\s*$/.test(line)) {
        const scope = !isWorkflow
          ? `step:${i + 1}`
          : indent === 0
            ? "workflow"
            : indent === 4
              ? `job:${job}`
              : `step:${job}:${i + 1}`;
        current = { indent, scope, start: i + 1, keys: [] };
        blocks.push(current);
        continue;
      }
      if (!current) continue;
      const entry = line.match(/^\s+([A-Za-z_][A-Za-z0-9_]*):/);
      if (entry) current.keys.push({ key: entry[1], line: i + 1 });
    }

    const byScope = new Map();
    for (const block of blocks) {
      const seen = new Map();
      for (const { key, line } of block.keys) {
        assert.ok(!seen.has(key), `${rel}:${line} duplicate env ${key} in ${block.scope} (first at line ${seen.get(key)})`);
        seen.set(key, line);
        assert.doesNotMatch(key, /^(?:GITHUB_|RUNNER_|ACTIONS_|STATE_)/, `${rel}:${line} must not override reserved env ${key}`);
      }
      byScope.set(block.scope, new Map(block.keys.map((entry) => [entry.key, entry.line])));
    }
    if (!isWorkflow) continue;
    const top = byScope.get("workflow") ?? new Map();
    for (const [scope, keys] of byScope) {
      if (scope === "workflow") continue;
      if (scope.startsWith("job:")) {
        for (const [key, line] of keys) {
          assert.ok(!top.has(key), `${rel}:${line} job env ${key} shadows workflow env at line ${top.get(key)}`);
        }
      } else {
        const jobScope = scope.split(":")[1];
        const jobKeys = byScope.get(`job:${jobScope}`) ?? new Map();
        for (const [key, line] of keys) {
          assert.ok(!jobKeys.has(key), `${rel}:${line} step env ${key} shadows job env at line ${jobKeys.get(key)}`);
          assert.ok(!top.has(key), `${rel}:${line} step env ${key} shadows workflow env at line ${top.get(key)}`);
        }
      }
    }
    const scopes = [...byScope.keys()].sort(compare);
    assert.ok(scopes.length >= 1, `${rel} has at least one env block`);
  }
});

test("GITHUB_ENV and GITHUB_OUTPUT writer lines stay single-line and never interpolate expressions", () => {
  const writerLines = [];
  for (const rel of allCiYaml) {
    const lines = readText(path.join(REPO, rel)).split("\n");
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (line.trim().startsWith("#")) continue;
      if (!/(?:>>\s*"?\$(?:GITHUB_ENV|GITHUB_OUTPUT|GITHUB_PATH)"?|\$env:GITHUB_(?:ENV|OUTPUT|PATH)\b|Add-Content[^\n]*GITHUB_ENV)/.test(line)) {
        continue;
      }
      writerLines.push(`${rel}:${i + 1}`);
      assert.doesNotMatch(line, /\$\{\{/, `${rel}:${i + 1} must not interpolate an expression into a GitHub env/output file`);
      assert.doesNotMatch(line, /secrets\./, `${rel}:${i + 1} must not write a secret into a GitHub env/output file`);
      assert.doesNotMatch(line, /\$\(/, `${rel}:${i + 1} must assign a pre-validated value before appending to a GitHub env/output file`);
    }
  }
  assert.ok(writerLines.length >= 10, `expected the workflow env/output writers to be audited, found ${writerLines.length}`);

  const rhwpCheck = readText(path.join(REPO, "scripts/rhwp-bump-check.mjs"));
  assert.match(rhwpCheck, /export function formatGithubOutputLine\(key, value\)/);
  assert.match(rhwpCheck, /if \(\/\[\\r\\n\]\/\.test\(text\)\) throw new Error\(`GitHub output \$\{key\} must be a single line`\)/);
  assert.match(rhwpCheck, /\.map\(\(\[key, value\]\) => formatGithubOutputLine\(key, value\)\)/);
  assert.match(rhwpCheck, /candidateVersion !== null && !SEMVER_RE\.test\(candidateVersion\)/);
  const edgeDriver = readText(path.join(REPO, "scripts/install-msedgedriver.ps1"));
  assert.match(edgeDriver, /if \(\$runtimeVersion -notmatch '\^\\d\+\\\.\\d\+\\\.\\d\+\\\.\\d\+\$'\)/);
  assert.match(edgeDriver, /Add-Content -LiteralPath \$env:GITHUB_ENV -Value "EO_WEBVIEW2_VERSION=\$runtimeVersion"/);
  });

function workflowTriggerBlock(text) {
  const match = text.match(/\non:\n/);
  assert.ok(match, "workflow declares a top-level on: trigger block");
  const lines = text.slice(match.index + 1).split("\n");
  const collected = [lines[0]];
  for (let i = 1; i < lines.length; i += 1) {
    if (/^[A-Za-z_][\w-]*:/.test(lines[i])) break;
    collected.push(lines[i]);
  }
  return collected.join("\n");
}

function triggerEventNames(text) {
  const names = [];
  for (const line of workflowTriggerBlock(text).split("\n")) {
    const match = line.match(/^ {2}([a-z_]+):(.*)$/);
    if (match) names.push(match[1]);
  }
  return names;
}

function triggerEventBlock(text, event) {
  const lines = workflowTriggerBlock(text).split("\n");
  const start = lines.findIndex((line) => line.startsWith(`  ${event}:`));
  assert.ok(start >= 0, `trigger event '${event}' exists`);
  const collected = [lines[start]];
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trim() !== "" && line.search(/\S/) <= 2) break;
    collected.push(line);
  }
  return collected.join("\n");
}

function triggerListBlock(text, event, key) {
  const lines = triggerEventBlock(text, event).split("\n");
  const prefix = `    ${key}:`;
  const start = lines.findIndex((line) => line.startsWith(prefix));
  if (start < 0) return null;
  const rest = lines[start].slice(prefix.length).trim();
  if (rest.startsWith("[") && rest.endsWith("]")) {
    return rest.slice(1, -1).split(",").map((value) => value.trim().replace(/^["']|["']$/g, ""));
  }
  const items = [];
  for (let i = start + 1; i < lines.length; i += 1) {
    const match = lines[i].match(/^ {6}-\s+(.+?)\s*$/);
    if (!match) break;
    items.push(match[1].replace(/^["']|["']$/g, ""));
  }
  return items;
}

function parseTriggerInputs(text, event) {
  const lines = triggerEventBlock(text, event).split("\n");
  const inputsAt = lines.findIndex((line) => /^ {4}inputs:\s*$/.test(line));
  if (inputsAt < 0) return {};
  const inputs = {};
  let current = null;
  for (let i = inputsAt + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trim() === "" || line.trim().startsWith("#")) continue;
    const indent = line.search(/\S/);
    if (indent < 6) break;
    if (indent === 6) {
      const match = line.match(/^ {6}([\w-]+):\s*$/);
      assert.ok(match, `input declaration is well formed: ${line}`);
      current = { type: "string", required: false, default: undefined };
      inputs[match[1]] = current;
    } else if (current && indent === 8) {
      const field = line.match(/^ {8}([\w-]+):\s*(.*)$/);
      assert.ok(field, `input field is well formed: ${line}`);
      const [, key, rawValue] = field;
      if (key === "type") current.type = rawValue.trim();
      else if (key === "required") current.required = rawValue.trim() === "true";
      else if (key === "default") current.default = rawValue.trim();
    }
  }
  return inputs;
}

function inlineInputReferencesInRunScripts(text) {
  const lines = text.split("\n");
  const offenders = [];
  for (let i = 0; i < lines.length; i += 1) {
    const match = lines[i].match(/^(\s*)(?:-\s+)?run:\s*(.*)$/);
    if (!match) continue;
    const indent = match[1].length;
    const rest = match[2].trim();
    const script = [];
    if (rest.startsWith("|") || rest.startsWith(">")) {
      for (let j = i + 1; j < lines.length; j += 1) {
        if (lines[j].trim() === "") continue;
        if (lines[j].search(/\S/) <= indent) break;
        script.push(lines[j]);
      }
    } else {
      script.push(rest);
    }
    const joined = script.join("\n");
    if (/\$\{\{[^}]*(?:\binputs\.|github\.event\.inputs\.)/.test(joined)) {
      offenders.push(`${i + 1}: ${joined.split("\n").find((line) => /inputs\./.test(line)).trim()}`);
    }
  }
  return offenders;
}

function githubGlobMatches(pattern, value) {
  const chars = [...value];
  let states = Array(chars.length + 1).fill(false);
  states[0] = true;
  for (const ch of pattern) {
    const next = Array(chars.length + 1).fill(false);
    if (ch === "*") {
      for (let j = 0; j <= chars.length; j += 1) {
        if (!states[j]) continue;
        next[j] = true;
        for (let k = j; k < chars.length && chars[k] !== "/"; k += 1) next[k + 1] = true;
      }
    } else {
      for (let j = 0; j < chars.length; j += 1) {
        if (states[j] && (ch === "?" ? chars[j] !== "/" : ch === chars[j])) next[j + 1] = true;
      }
    }
    states = next;
  }
  return states[chars.length];
}

test("workflow triggers stay on the explicit event allowlist without pull_request_target, paths-ignore or write defaults (PD-809)", () => {
  const expectedEvents = {
    ".github/workflows/ci-full.yml": ["schedule", "workflow_dispatch", "workflow_call"],
    ".github/workflows/ci.yml": ["push", "pull_request", "workflow_dispatch"],
    ".github/workflows/dependency-audit.yml": ["pull_request", "push", "schedule", "workflow_dispatch"],
    ".github/workflows/deploy-docs.yml": ["push", "workflow_dispatch"],
    ".github/workflows/fuzz-smoke.yml": ["schedule", "workflow_dispatch"],
    ".github/workflows/latest-guard.yml": ["release", "schedule", "workflow_dispatch"],
    ".github/workflows/linux-gui-smoke.yml": ["schedule", "workflow_dispatch"],
    ".github/workflows/release-artifact-smoke.yml": ["release", "schedule", "workflow_dispatch"],
    ".github/workflows/release.yml": ["push", "workflow_dispatch"],
    ".github/workflows/rhwp-upstream-check.yml": ["schedule", "workflow_dispatch"],
    ".github/workflows/security.yml": ["push", "pull_request", "workflow_dispatch"],
    ".github/workflows/size-probe.yml": ["workflow_dispatch"],
  };
  assert.deepEqual(workflows, Object.keys(expectedEvents), "every workflow is covered by the trigger inventory");
  for (const rel of allCiYaml) {
    const text = readText(path.join(REPO, rel));
    assert.doesNotMatch(text, /\bpull_request_target\b/, `${rel} must never use pull_request_target`);
    assert.doesNotMatch(text, /^\s*paths-ignore:/m, `${rel} must not use paths-ignore on any trigger`);
  }
  for (const rel of workflows) {
    const text = readText(path.join(REPO, rel));
    assert.deepEqual(triggerEventNames(text), expectedEvents[rel], `${rel} trigger events stay on the allowlist`);
    assert.match(
      text,
      /^permissions:\n {2}contents: read\n/m,
      `${rel} keeps top-level permissions at contents: read`,
    );
    const topLevel = text.slice(text.indexOf("\npermissions:\n") + 1).split("\n");
    const permissions = [topLevel[0]];
    for (let i = 1; i < topLevel.length; i += 1) {
      if (topLevel[i].trim() === "" || !/^\s/.test(topLevel[i])) break;
      permissions.push(topLevel[i]);
    }
    assert.doesNotMatch(permissions.join("\n"), /\bwrite\b|\ball\b/, `${rel} top-level permissions stay read-only`);
    if (triggerEventNames(text).includes("push")) {
      const push = triggerEventBlock(text, "push");
      assert.doesNotMatch(push, /^\s*paths-ignore:/m, `${rel} push trigger has no paths-ignore`);
      if (rel === ".github/workflows/release.yml") {
        assert.deepEqual(triggerListBlock(text, "push", "tags"), ["v*.*.*"], "release.yml pushes trigger only on release version tags");
        assert.equal(triggerListBlock(text, "push", "branches"), null, "release.yml tag trigger has no branch filter");
        assert.equal(triggerListBlock(text, "push", "paths"), null, "release.yml tag trigger has no path filter");
      } else {
        assert.deepEqual(triggerListBlock(text, "push", "branches"), ["main"], `${rel} push trigger runs on main only`);
        assert.equal(triggerListBlock(text, "push", "tags"), null, `${rel} push trigger is branch based`);
        if (rel === ".github/workflows/ci.yml" || rel === ".github/workflows/security.yml") {
          assert.equal(triggerListBlock(text, "push", "paths"), null, `${rel} push gate runs regardless of changed paths`);
          assert.equal(triggerListBlock(text, "push", "paths-ignore"), null, `${rel} push gate has no path exclusion`);
        }
      }
    }
    if (triggerEventNames(text).includes("pull_request")) {
      assert.equal(triggerListBlock(text, "pull_request", "paths-ignore"), null, `${rel} pull request gate has no path exclusion`);
      assert.equal(triggerListBlock(text, "pull_request", "tags"), null, `${rel} pull request gate is not tag based`);
      if (rel === ".github/workflows/ci.yml" || rel === ".github/workflows/security.yml") {
        assert.deepEqual(
          triggerListBlock(text, "pull_request", "types"),
          ["opened", "synchronize", "reopened", "ready_for_review"],
          `${rel} pull request runs on every reviewable PR update`,
        );
        assert.equal(triggerListBlock(text, "pull_request", "paths"), null, `${rel} pull request gate runs regardless of changed paths`);
        assert.equal(triggerListBlock(text, "pull_request", "branches"), null, `${rel} pull request gate covers every target branch`);
        assert.doesNotMatch(text, /\$\{\{\s*secrets\./, `${rel} pull request workflow uses no secrets`);
      }
    }
  }

  const audit = readText(path.join(REPO, ".github/workflows/dependency-audit.yml"));
  const auditPrPaths = triggerListBlock(audit, "pull_request", "paths");
  assert.deepEqual(triggerListBlock(audit, "push", "paths"), auditPrPaths, "dependency audit push and pull request path filters stay identical");
  assert.deepEqual(
    auditPrPaths,
    [
      "**/package-lock.json",
      "**/package.json",
      "**/Cargo.lock",
      "**/Cargo.toml",
      ".cargo/audit-allowlist.json",
      ".github/workflows/dependency-audit.yml",
      "scripts/cargo-audit-report.mjs",
      "scripts/workflow-command.mjs",
    ],
    "dependency audit watches every manifest, both lockfiles and its own scripts",
  );

  const docs = readText(path.join(REPO, ".github/workflows/deploy-docs.yml"));
  assert.deepEqual(triggerListBlock(docs, "push", "branches"), ["main"], "docs deploy push runs on main");
  assert.deepEqual(
    triggerListBlock(docs, "push", "paths"),
    ["docs-site/**", ".github/workflows/deploy-docs.yml"],
    "docs deploy only runs for docs site changes",
  );
  assert.doesNotMatch(docs, /^\s{2}pull_request:/m, "docs deploy never runs from pull requests");
  assert.match(docs, /\{ test "\$GITHUB_EVENT_NAME" = push \|\| test "\$GITHUB_EVENT_NAME" = workflow_dispatch; \} && test "\$GITHUB_REF" = refs\/heads\/main/, "docs deploy refuses non-main refs");
  assert.match(docs, /ref:\s*\$\{\{\s*github\.sha\s*\}\}/, "docs deploy checks out the trigger commit explicitly");
  assert.match(docs, /persist-credentials:\s*false/, "docs deploy does not persist credentials");
});

test("workflow_dispatch and workflow_call inputs are typed, env-passed and validated before use (PD-809)", () => {
  const expectedInputs = {
    ".github/workflows/ci-full.yml": { workflow_dispatch: {}, workflow_call: { expected_sha: "string" } },
    ".github/workflows/ci.yml": { workflow_dispatch: {} },
    ".github/workflows/dependency-audit.yml": { workflow_dispatch: {} },
    ".github/workflows/deploy-docs.yml": { workflow_dispatch: {} },
    ".github/workflows/fuzz-smoke.yml": { workflow_dispatch: { seconds_per_target: "string" } },
    ".github/workflows/latest-guard.yml": { workflow_dispatch: {} },
    ".github/workflows/linux-gui-smoke.yml": { workflow_dispatch: {} },
    ".github/workflows/release-artifact-smoke.yml": { workflow_dispatch: { tag: "string" } },
    ".github/workflows/release.yml": {
      workflow_dispatch: { version: "string", publish: "boolean", release_draft: "boolean" },
    },
    ".github/workflows/rhwp-upstream-check.yml": {
      workflow_dispatch: { target_ref: "string", allow_same_commit: "boolean" },
    },
    ".github/workflows/security.yml": { workflow_dispatch: {} },
    ".github/workflows/size-probe.yml": { workflow_dispatch: {} },
  };
  for (const rel of workflows) {
    const text = readText(path.join(REPO, rel));
    const declared = {};
    for (const event of ["workflow_dispatch", "workflow_call"]) {
      if (!triggerEventNames(text).includes(event)) continue;
      const inputs = parseTriggerInputs(text, event);
      declared[event] = Object.fromEntries(Object.entries(inputs).map(([name, spec]) => [name, spec.type]));
    }
    assert.deepEqual(declared, expectedInputs[rel], `${rel} declares the expected typed manual/call inputs`);

    const declaredNames = new Set(
      Object.values(declared).flatMap((inputs) => Object.keys(inputs)),
    );
    const referenced = new Set();
    for (const match of text.matchAll(/\binputs\.([A-Za-z0-9_]+)/g)) referenced.add(match[1]);
    for (const match of text.matchAll(/github\.event\.inputs\.([A-Za-z0-9_]+)/g)) referenced.add(match[1]);
    const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
    assert.deepEqual([...referenced].sort(byCodeUnit), [...declaredNames].sort(byCodeUnit), `${rel} references exactly the inputs it declares`);
    assert.deepEqual(inlineInputReferencesInRunScripts(text), [], `${rel} never interpolates inputs directly into run scripts`);
  }

  const fuzz = readText(path.join(REPO, ".github/workflows/fuzz-smoke.yml"));
  assert.match(fuzz, /^\s+FUZZ_SECONDS:\s*\$\{\{\s*inputs\.seconds_per_target \|\| '60'\s*\}\}\s*$/m, "fuzz duration input passes through an env variable that is not a Bash special variable");
  assert.doesNotMatch(fuzz, /^\s+SECONDS:/m, "fuzz duration must not overwrite Bash SECONDS special variable");
  assert.doesNotMatch(fuzz, /"\$SECONDS"/, "fuzz duration must not read Bash SECONDS special variable");
  assert.match(fuzz, /if ! \[\[ "\$FUZZ_SECONDS" =~ \^\[1-9\]\[0-9\]\*\$/m, "fuzz duration rejects zero, negatives and non-numbers");
  assert.match(fuzz, /-max_total_time="\$FUZZ_SECONDS"/, "libFuzzer uses the validated fuzz duration");
  assert.match(fuzz, /exit 1\n\s+fi\n\s+CORPUS_DIR=/, "fuzz duration validation runs before the corpus copy");

  const audit = readText(path.join(REPO, ".github/workflows/dependency-audit.yml"));
  assert.match(audit, /^  workflow_dispatch:\s*$/m, "dependency-audit manual dispatch declares no inputs");
  assert.doesNotMatch(audit, /\bstrict_cargo\b/, "dependency-audit audit gate stays hard-fail without a strict_cargo switch");

  const release = readText(path.join(REPO, ".github/workflows/release.yml"));
  for (const field of ["version", "publish", "release_draft"]) {
    assert.match(
      release,
      new RegExp(`^\\s+INPUT_${field === "version" ? "VERSION" : field === "publish" ? "PUBLISH" : "DRAFT"}:\\s*\\$\\{\\{\\s*inputs\\.${field}\\s*\\}\\}\\s*$`, "m"),
      `release.yml ${field} passes only through env`,
    );
  }
  assert.match(release, /version:\n(?:\s+.*\n)*?\s+required: true/, "manual release version is required");
  assert.match(release, /publish:\n(?:\s+.*\n)*?\s+type: boolean/, "publish is a boolean input");
  assert.match(release, /release_draft:\n(?:\s+.*\n)*?\s+type: boolean/, "release_draft is a boolean input");
  assert.match(release, /if \[\[ ! "\$VERSION" =~ \^\[0-9\]\+\\\.\[0-9\]\+\\\.\[0-9\]\+\(-\)?/, "manual version is validated before any build uses it");
  assert.match(release, /if \[ "\$GITHUB_EVENT_NAME" = workflow_dispatch \] && \[ "\$INPUT_DRAFT" = false \]; then/, "only an explicit dispatch release_draft=false clears the draft default");
  assert.match(release, /if \[ "\$DRAFT" = false \] && \[ "\$INPUT_PUBLISH" = true \] && \[ "\$GITHUB_REF" != refs\/heads\/main \]; then/, "public manual releases are refused outside main");

  const smoke = readText(path.join(REPO, ".github/workflows/release-artifact-smoke.yml"));
  assert.match(smoke, /^\s+INPUT_TAG:\s*\$\{\{\s*github\.event\.inputs\.tag\s*\}\}\s*$/m, "artifact smoke tag input passes through env");
  assert.match(smoke, /--input-tag "\$INPUT_TAG"/, "artifact smoke hands the tag input to the resolver");
  const smokeScript = readText(path.join(REPO, "scripts/release-artifact-smoke.mjs"));
  assert.match(smokeScript, /const explicit = \(eventTag \|\| inputTag \|\| ""\)\.trim\(\);[\s\S]*?parseReleaseTag\(explicit\)/, "resolver validates an explicit tag before the API call");

  const rhwp = readText(path.join(REPO, ".github/workflows/rhwp-upstream-check.yml"));
  assert.match(rhwp, /^\s+TARGET_REF:\s*\$\{\{\s*inputs\.target_ref \|\| 'auto'\s*\}\}\s*$/m, "rhwp target_ref passes through env");
  assert.match(rhwp, /^\s+ALLOW_SAME_COMMIT:\s*\$\{\{\s*inputs\.allow_same_commit\s*\}\}\s*$/m, "rhwp allow_same_commit passes through env");
  assert.match(rhwp, /if \[ "\$\{ALLOW_SAME_COMMIT:-false\}" = "true" \]; then/, "rhwp boolean input is compared literally");
  assert.match(rhwp, /--target "\$TARGET_REF"/, "rhwp target_ref is quoted from env");
  assert.match(rhwp, /node scripts\/rhwp-bump-check\.mjs --verify-workflow-local/, "rhwp workflow verifies its own input contract");
  const rhwpScript = readText(path.join(REPO, "scripts/rhwp-bump-check.mjs"));
  assert.match(rhwpScript, /else if \(arg === "--target"\) opts\.target = validateTarget\(take\(i\+\+, arg\)\);/, "rhwp target_ref is validated by the CLI");
  assert.match(rhwpScript, /if \(raw === "auto" \|\| raw === "main" \|\| TAG_RE\.test\(raw\) \|\| SHA_RE\.test\(raw\)\) return raw;/, "rhwp target_ref accepts only auto, main, version tags and 40-hex SHAs");
});

test("release tag triggers, release events and docs deployment align with version validation (PD-809)", () => {
  const release = readText(path.join(REPO, ".github/workflows/release.yml"));
  assert.deepEqual(triggerEventNames(release), ["push", "workflow_dispatch"], "release.yml runs from version tags and manual dispatch only");
  const tagPatterns = triggerListBlock(release, "push", "tags");
  assert.deepEqual(tagPatterns, ["v*.*.*"], "release.yml tag trigger stays the single version tag glob");
  const tagGlobMatches = (value) => githubGlobMatches(tagPatterns[0], value);
  const prepare = release.slice(release.indexOf("\n  prepare:\n"), release.indexOf("\n  full-gate:\n"));
  const versionMatch = prepare.match(/if \[\[ ! "\$VERSION" =~ (\^[^\s]+) \]\]/);
  assert.ok(versionMatch, "prepare validates the release version with an anchored regex");
  const versionRegex = new RegExp(versionMatch[1]);
  const releaseAssets = readText(path.join(REPO, "scripts/release-assets.mjs"));
  const assetVersionRegex = releaseAssets.match(/const VERSION_PATTERN = \/(.+)\/;/);
  assert.ok(assetVersionRegex, "release-assets defines VERSION_PATTERN");
  assert.equal(
    versionRegex.source.replace(/\[0-9\]/g, "\\d"),
    assetVersionRegex[1],
    "prepare and release-assets validate the same version shape",
  );

  for (const version of ["0.1.0", "1.2.3", "10.20.30", "1.2.3-rc.1", "2.0.0-beta.2"]) {
    assert.ok(tagGlobMatches(`v${version}`), `tag glob triggers for v${version}`);
    assert.ok(versionRegex.test(version), `version validation accepts ${version}`);
  }
  for (const tag of ["1.2.3", "release-1.2.3", "v1.2", "v1.2.3/extra"]) {
    assert.equal(tagGlobMatches(tag), false, `tag glob ignores ${tag}`);
  }
  for (const bad of ["1.2", "1.2.3.4", "v1.2.3", "1.2.3/extra", "1.2.3-", "latest"]) {
    assert.equal(versionRegex.test(bad), false, `version validation rejects ${bad}`);
  }
  assert.match(prepare, /if \[ "\$GITHUB_REF_TYPE" = tag \]; then\s+VERSION="\$\{GITHUB_REF_NAME#v\}"/, "tag pushes derive the version from the tag name");
  assert.match(prepare, /else\s+VERSION="\$\{INPUT_VERSION#v\}"/, "manual runs derive the version from the validated input");
  assert.match(prepare, /if: github\.ref_type == 'tag'/, "tag pushes compare the tag with the workspace version");
  assert.match(prepare, /TAG_VERSION: \$\{\{ steps\.meta\.outputs\.version \}\}/, "tag version check reads the prepared version");
  assert.match(prepare, /CARGO_VERSION="\$\(awk[^\n]*Cargo\.toml\)"/, "tag version check reads the workspace package version");
  assert.match(prepare, /if \[ "\$TAG_VERSION" != "\$CARGO_VERSION" \]; then\s+echo "::error::Tag v\$TAG_VERSION does not match Cargo workspace version \$CARGO_VERSION"\s+exit 1/, "mismatched tags fail before any release build");
  assert.match(prepare, /DRAFT=true\s+if \[ "\$GITHUB_EVENT_NAME" = workflow_dispatch \] && \[ "\$INPUT_DRAFT" = false \]; then\s+DRAFT=false/, "tag pushes and default manual runs always create drafts");
  assert.match(release, /if \[\[ "\$VERSION" == \*-\* \]\]; then\s+FLAGS\+=\(--prerelease\)/, "prerelease versions are flagged as prereleases");
  assert.match(release, /if: needs\.prepare\.outputs\.skip != 'true' && \(github\.event_name != 'workflow_dispatch' \|\| inputs\.publish\)/, "publish-release requires publish=true on manual runs and always runs for tag pushes");

  const latest = readText(path.join(REPO, ".github/workflows/latest-guard.yml"));
  assert.deepEqual(triggerListBlock(latest, "release", "types"), ["published", "edited", "released"], "latest guard reacts to published, edited and released releases");
  assert.equal(triggerEventNames(latest).includes("push"), false, "latest guard is not driven by tag pushes");

  const smoke = readText(path.join(REPO, ".github/workflows/release-artifact-smoke.yml"));
  assert.deepEqual(triggerListBlock(smoke, "release", "types"), ["published"], "artifact smoke runs only on published releases");
  assert.equal(triggerEventNames(smoke).includes("push"), false, "artifact smoke is not driven by tag pushes");
  assert.match(smoke, /tag:\n\s+description:[^\n]+\n\s+required: false\n\s+default: ""/, "artifact smoke tag input defaults to the latest published release");
});

const NODE_PIN_ACTION = ".github/actions/setup-node-ci/action.yml";
const NODE_DOC_FILES = ["README.md", "docs/DEVELOPMENT.md"];

function nodePinContractErrors({ nvmrcText, yamlTexts, docs }) {
  const errors = [];
  const nvmrcLines = nvmrcText.replace(/\r\n/g, "\n").split("\n");
  const nvmrc = (nvmrcLines[0] ?? "").trim();
  if (!/^\d+$/.test(nvmrc)) errors.push(`.nvmrc: expected a Node major, found ${JSON.stringify(nvmrcLines[0] ?? "")}`);
  if (nvmrcLines.length > 2 || (nvmrcLines.length === 2 && nvmrcLines[1] !== "")) {
    errors.push(".nvmrc: expected a single version line");
  }

  let literalPinCount = 0;
  for (const [rel, text] of Object.entries(yamlTexts)) {
    const sourceLines = text.replace(/\r\n/g, "\n").split("\n");
    let sawInputDeclaration = false;
    for (let i = 0; i < sourceLines.length; i += 1) {
      const match = sourceLines[i].match(/^(\s*)node-version:\s*(.*?)\s*$/);
      if (!match) continue;
      const [, indent, value] = match;
      if (value === "") {
        if (rel === NODE_PIN_ACTION && indent === "  ") {
          sawInputDeclaration = true;
          continue;
        }
        errors.push(`${rel}:${i + 1} node-version is empty`);
        continue;
      }
      if (value.startsWith("${{")) {
        if (rel !== NODE_PIN_ACTION || !/^\$\{\{\s*inputs\.node-version\s*\}\}$/.test(value)) {
          errors.push(`${rel}:${i + 1} node-version must be a literal pin or the setup-node-ci input pass-through`);
        }
        continue;
      }
      const quoted = value.match(/^(["'])(\d+(?:\.\d+){0,2})\1$/);
      if (!quoted) {
        errors.push(`${rel}:${i + 1} node-version ${value} must be a quoted version string`);
        continue;
      }
      literalPinCount += 1;
      if (quoted[2] !== nvmrc) errors.push(`${rel}:${i + 1} node-version ${quoted[2]} does not match .nvmrc ${nvmrc}`);
    }

    if (rel === NODE_PIN_ACTION) {
      if (!sawInputDeclaration) errors.push(`${rel}: missing node-version input declaration`);
      const inputIndex = sourceLines.findIndex((line) => /^ {2}node-version:\s*$/.test(line));
      let defaultLine = null;
      if (inputIndex >= 0) {
        for (let i = inputIndex + 1; i < sourceLines.length; i += 1) {
          if (sourceLines[i].trim() !== "" && sourceLines[i].search(/\S/) <= 2) break;
          const def = sourceLines[i].match(/^ {4}default:\s*(.+?)\s*$/);
          if (def) {
            defaultLine = def[1];
            break;
          }
        }
      }
      const defaultMatch = defaultLine?.match(/^(["'])(\d+(?:\.\d+){0,2})\1$/);
      if (!defaultMatch) errors.push(`${rel}: node-version input needs a quoted default`);
      else if (defaultMatch[2] !== nvmrc) errors.push(`${rel}: node-version default ${defaultMatch[2]} does not match .nvmrc ${nvmrc}`);
      if (!/^\s+node-version:\s*\$\{\{\s*inputs\.node-version\s*\}\}\s*$/m.test(text)) {
        errors.push(`${rel}: actions/setup-node must receive inputs.node-version`);
      }
    }
  }
  if (literalPinCount === 0) errors.push("no literal node-version pin found in workflows or actions");

  for (const rel of NODE_DOC_FILES) {
    const text = docs[rel];
    if (typeof text !== "string") {
      errors.push(`${rel}: missing Node version guidance`);
      continue;
    }
    if (!text.includes(".nvmrc")) errors.push(`${rel}: missing .nvmrc reference`);
    const refs = [...text.matchAll(/`?\.nvmrc`?\s*(?:의\s*)?`(\d+(?:\.\d+){0,2})`/g)].map((match) => match[1]);
    if (refs.length === 0) errors.push(`${rel}: missing backticked Node version next to .nvmrc`);
    for (const ref of refs) if (ref !== nvmrc) errors.push(`${rel}: documented Node version ${ref} does not match .nvmrc ${nvmrc}`);
  }
  return errors;
}

test("Node version pins in workflows, composite actions and docs match .nvmrc (PD-824)", () => {
  const nvmrcText = readText(path.join(REPO, ".nvmrc"));
  const yamlTexts = Object.fromEntries(allCiYaml.map((rel) => [rel, readText(path.join(REPO, rel))]));
  const docs = Object.fromEntries(NODE_DOC_FILES.map((rel) => [rel, readText(path.join(REPO, rel))]));
  assert.deepEqual(nodePinContractErrors({ nvmrcText, yamlTexts, docs }), []);
  for (const rel of [".github/workflows/deploy-docs.yml", ".github/actions/prepare-desktop-build/action.yml", NODE_PIN_ACTION]) {
    assert.ok(rel in yamlTexts, `${rel} is part of the Node pin contract`);
  }
});

test("Node version pin validation rejects unquoted, mismatched and undocumented pins", () => {
  const baseYaml = {
    ".github/workflows/sample.yml": [
      "jobs:",
      "  build:",
      "    steps:",
      "      - uses: ./.github/actions/setup-node-ci",
      "        with:",
      '          node-version: "22"',
      "      - run: node scripts/check.mjs",
      "",
    ].join("\n"),
    [NODE_PIN_ACTION]: [
      "inputs:",
      "  node-version:",
      "    description: Node version.",
      "    required: false",
      '    default: "22"',
      "runs:",
      "  using: composite",
      "  steps:",
      "    - uses: actions/setup-node@a0853c24544627f65ddf259abe73b1d18a591444 # v5.0.0",
      "      with:",
      "        node-version: ${{ inputs.node-version }}",
      "",
    ].join("\n"),
  };
  const baseDocs = { "README.md": "Node.js는 `.nvmrc`의 `22`를 씁니다.", "docs/DEVELOPMENT.md": "Node.js는 `.nvmrc`의 `22`를 씁니다." };
  const check = (overrides) =>
    nodePinContractErrors({
      nvmrcText: "22\n",
      yamlTexts: overrides.yamlTexts ?? baseYaml,
      docs: overrides.docs ?? baseDocs,
    });

  assert.deepEqual(check({}), []);
  assert.ok(check({ yamlTexts: { ...baseYaml, ".github/workflows/sample.yml": baseYaml[".github/workflows/sample.yml"].replace('node-version: "22"', "node-version: 22") } }).some((error) => error.includes("quoted")));
  assert.ok(check({ yamlTexts: { ...baseYaml, ".github/workflows/sample.yml": baseYaml[".github/workflows/sample.yml"].replace('node-version: "22"', 'node-version: "24"') } }).some((error) => error.includes("does not match .nvmrc")));
  assert.ok(check({ yamlTexts: { ...baseYaml, [NODE_PIN_ACTION]: baseYaml[NODE_PIN_ACTION].replace('default: "22"', 'default: "24"') } }).some((error) => error.includes("default 24")));
  assert.ok(
    check({
      yamlTexts: {
        ...baseYaml,
        [NODE_PIN_ACTION]: baseYaml[NODE_PIN_ACTION].replace("        node-version: ${{ inputs.node-version }}", '        node-version: "22"'),
      },
    }).some((error) => error.includes("must receive inputs.node-version")),
  );
  assert.ok(check({ docs: { ...baseDocs, "README.md": "Node.js는 `.nvmrc`의 `24`를 씁니다." } }).some((error) => error.includes("documented Node version 24")));
  assert.ok(check({ docs: { ...baseDocs, "docs/DEVELOPMENT.md": "Node.js를 씁니다." } }).some((error) => error.includes("missing .nvmrc")));
});

function nodeCommandLines(lines) {
  const commands = [];
  let inRunBlock = false;
  let runIndent = -1;
  const usesNode = (text) => /(?:^|[\s"'`])(?:node|npm|npx)(?:\s|$)/.test(text);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();
    if (inRunBlock) {
      if (trimmed === "") continue;
      if (line.search(/\S/) <= runIndent) inRunBlock = false;
      else {
        if (!trimmed.startsWith("#") && usesNode(line)) commands.push({ line, index: i });
        continue;
      }
    }
    const runMatch = line.match(/^(\s*)(?:-\s+)?run:\s*(.*)$/);
    if (!runMatch) continue;
    const rest = runMatch[2].trim();
    if (/^[|>]-?$/.test(rest)) {
      inRunBlock = true;
      runIndent = line.search(/\S/);
    } else if (!rest.startsWith("#") && usesNode(rest)) {
      commands.push({ line, index: i });
    }
  }
  return commands;
}

function nodeJobSetupErrors(workflowTexts) {
  const errors = [];
  let nodeJobCount = 0;
  for (const [rel, text] of Object.entries(workflowTexts)) {
    const body = text.slice(text.indexOf("\njobs:\n") + 1);
    const jobs = body.split(/\n(?= {2}[a-z][\w-]*:\s*(?:#.*)?\n)/).slice(1);
    for (const job of jobs) {
      const name = job.match(/^ {2}([\w-]+):/)[1];
      const lines = job.split("\n");
      const nodeCommands = nodeCommandLines(lines);
      if (nodeCommands.length === 0) continue;
      nodeJobCount += 1;
      const setupMatch = lines
        .map((line, index) => ({ line, index }))
        .find(({ line }) => /uses:\s*\.\/\.github\/actions\/(?:setup-node-ci|prepare-desktop-build)\b/.test(line));
      const astroMatch = lines.findIndex((line) => /uses:\s*withastro\/action@/.test(line));
      if (!setupMatch) {
        if (astroMatch < 0) {
          errors.push(`${rel}:${name} runs Node without ./.github/actions/setup-node-ci`);
        }
        continue;
      }
      const firstNode = nodeCommands[0].index;
      if (setupMatch.index > firstNode) {
        errors.push(`${rel}:${name} runs Node before setting up the pinned version`);
      }
    }
  }
  if (nodeJobCount === 0) errors.push("no Node workflow jobs found");
  return { errors, nodeJobCount };
}

test("every workflow job that runs Node sets up the pinned Node version first", () => {
  const workflowTexts = Object.fromEntries(workflows.map((rel) => [rel, readText(path.join(REPO, rel))]));
  const result = nodeJobSetupErrors(workflowTexts);
  assert.deepEqual(result.errors, []);
  assert.ok(result.nodeJobCount >= 20, `expected Node workflow jobs, found ${result.nodeJobCount}`);

  const withoutSetup = nodeJobSetupErrors({
    ".github/workflows/sample.yml": "jobs:\n  build:\n    steps:\n      - run: node scripts/check.mjs\n",
  });
  assert.ok(withoutSetup.errors.some((error) => error.includes("runs Node without")));
  const wrongOrder = nodeJobSetupErrors({
    ".github/workflows/sample.yml": [
      "jobs:",
      "  build:",
      "    steps:",
      "      - run: node scripts/check.mjs",
      "      - uses: ./.github/actions/setup-node-ci",
      "",
    ].join("\n"),
  });
  assert.ok(wrongOrder.errors.some((error) => error.includes("before setting up")));
});
