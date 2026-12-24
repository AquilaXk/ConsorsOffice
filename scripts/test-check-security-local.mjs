import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  NPM_AUDIT_DIRS,
  NPM_AUDIT_LEVEL,
  SEMGREP_CONFIGS,
  SEMGREP_EXCLUDE_RULES,
  SEMGREP_SEVERITIES,
  SEMGREP_TIMEOUT_SECONDS,
  SEMGREP_TIMEOUT_THRESHOLD,
  buildSemgrepArgs,
  findSemgrepExecutable,
  isSemgrepIgnored,
  loadSemgrepIgnoreRules,
  parseArgs,
  parseSemgrepIgnore,
  resolveCallerPaths,
  resolveChangedTargets,
  resolveNpmCommand,
  runNpmAudits,
  runSemgrep,
} from "./check-security-local.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function readRepoText(rel) {
  return fs.readFileSync(path.join(REPO, rel), "utf8");
}

function compareCodeUnits(a, b) {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

test("check-security-local stays in sync with dependency-audit.yml npm lockfile targets", () => {
  const workflow = readRepoText(".github/workflows/dependency-audit.yml");
  const auditNpmStart = workflow.indexOf("  audit-npm:");
  const auditCargoStart = workflow.indexOf("  audit-cargo:");
  assert.ok(auditNpmStart > 0 && auditCargoStart > auditNpmStart);
  const npmJob = workflow.slice(auditNpmStart, auditCargoStart);

  const ciDirs = [...npmJob.matchAll(/working-directory:\s*(\S+)/g)].map((m) => m[1]);
  assert.deepEqual(
    [...NPM_AUDIT_DIRS].sort(compareCodeUnits),
    [...ciDirs].sort(compareCodeUnits),
    "NPM_AUDIT_DIRS must match every working-directory in dependency-audit.yml audit-npm",
  );
  const ciLevels = [...npmJob.matchAll(/npm audit --audit-level=(\w+)/g)].map((m) => m[1]);
  assert.equal(ciLevels.length, ciDirs.length);
  for (const level of ciLevels) {
    assert.equal(level, NPM_AUDIT_LEVEL);
  }
});

test("dependency-audit npm gate runs on lockfile changes and fails closed without exceptions", () => {
  const workflow = readRepoText(".github/workflows/dependency-audit.yml");
  const jobsStart = workflow.indexOf("\njobs:\n");
  assert.ok(jobsStart > 0);
  const triggers = workflow.slice(0, jobsStart);
  const pullRequestStart = triggers.indexOf("  pull_request:");
  const pushStart = triggers.indexOf("  push:");
  const scheduleStart = triggers.indexOf("  schedule:");
  assert.ok(pullRequestStart > 0 && pushStart > pullRequestStart && scheduleStart > pushStart);
  const pullRequest = triggers.slice(pullRequestStart, pushStart);
  const push = triggers.slice(pushStart, scheduleStart);
  for (const [event, block] of [
    ["pull_request", pullRequest],
    ["push", push],
  ]) {
    assert.match(block, /^\s+-\s+"?\*\*\/package-lock\.json"?\s*$/m, `${event} triggers on package-lock.json changes`);
    assert.match(block, /^\s+-\s+"?\*\*\/package\.json"?\s*$/m, `${event} triggers on package.json changes`);
  }
  assert.match(push, /^\s{4}branches:\s*\n\s{6}-\s+main\s*$/m, "push audit covers main");
  assert.match(triggers, /^\s{2}schedule:\s*\n\s{4}-\s+cron:/m, "scheduled audit stays enabled");
  assert.match(triggers, /^\s{2}workflow_dispatch:\s*$/m, "manual audit stays enabled");

  const npmJob = workflow.slice(workflow.indexOf("  audit-npm:"), workflow.indexOf("  audit-cargo:"));
  assert.doesNotMatch(npmJob, /continue-on-error/, "npm audit steps must not ignore failures");
  assert.doesNotMatch(npmJob, /\|\|\s*true\b/, "npm audit steps must not swallow failures");
  assert.doesNotMatch(npmJob, /\bset\s+\+e\b/, "npm audit shell must keep errexit");
  assert.doesNotMatch(npmJob, /^\s+if:\s*/m, "npm audit steps must not be conditionally skipped");
  const auditRuns = [...npmJob.matchAll(/^\s+run:\s*(.+?)\s*$/gm)].map((m) => m[1]);
  assert.deepEqual(
    auditRuns,
    NPM_AUDIT_DIRS.map(() => "npm audit --audit-level=high"),
    "every npm audit step must run the bare high-level gate command",
  );
  for (const relDir of NPM_AUDIT_DIRS) {
    assert.ok(
      fs.existsSync(path.join(REPO, relDir, "package-lock.json")),
      `${relDir}/package-lock.json must exist for npm audit`,
    );
  }
  for (const rel of [".npmrc", ...NPM_AUDIT_DIRS.map((dir) => `${dir}/.npmrc`)]) {
    if (!fs.existsSync(path.join(REPO, rel))) continue;
    assert.doesNotMatch(readRepoText(rel), /^\s*audit\s*=\s*false\b/m, `${rel} must not disable npm audit`);
  }
});

test("check-security-local stays in sync with security.yml Semgrep configuration", () => {
  const workflow = readRepoText(".github/workflows/security.yml");
  const semgrepIdx = workflow.indexOf("  semgrep:");
  assert.ok(semgrepIdx > 0);
  const semgrepJob = workflow.slice(semgrepIdx);

  const ciConfigs = [...semgrepJob.matchAll(/--config\s+(\S+)/g)].map((m) => m[1]);
  assert.deepEqual(SEMGREP_CONFIGS, ciConfigs, "SEMGREP_CONFIGS must match security.yml");

  const ciSeverities = [...semgrepJob.matchAll(/--severity\s+(\S+)/g)].map((m) => m[1]);
  assert.deepEqual(SEMGREP_SEVERITIES, ciSeverities, "SEMGREP_SEVERITIES must match security.yml");

  const ciExcludes = [...semgrepJob.matchAll(/--exclude-rule\s+(\S+)/g)].map((m) => m[1]);
  assert.deepEqual(SEMGREP_EXCLUDE_RULES, ciExcludes, "SEMGREP_EXCLUDE_RULES must match security.yml");

  const timeoutMatch = /--timeout\s+(\d+)\s+--timeout-threshold\s+(\d+)/.exec(semgrepJob);
  assert.ok(timeoutMatch, "security.yml defines --timeout and --timeout-threshold");
  assert.equal(SEMGREP_TIMEOUT_SECONDS, Number(timeoutMatch[1]));
  assert.equal(SEMGREP_TIMEOUT_THRESHOLD, Number(timeoutMatch[2]));
  assert.match(semgrepJob, /--metrics=off\s+--disable-version-check/);
  assert.match(semgrepJob, /--error/);
});

test("parseArgs accepts valid modes and rejects invalid or conflicting options", () => {
  assert.deepEqual(parseArgs([]), {
    runNpmAudit: true,
    runSemgrep: true,
    changed: false,
    baseRef: "origin/main",
    sarifPath: "",
    targets: [],
    help: false,
  });

  const npmOnly = parseArgs(["--npm-audit-only"]);
  assert.equal(npmOnly.runNpmAudit, true);
  assert.equal(npmOnly.runSemgrep, false);

  const changed = parseArgs(["--semgrep-only", "--changed", "--base", "HEAD~1", "--sarif", "out.sarif"]);
  assert.equal(changed.runNpmAudit, false);
  assert.equal(changed.runSemgrep, true);
  assert.equal(changed.changed, true);
  assert.equal(changed.baseRef, "HEAD~1");
  assert.equal(changed.sarifPath, "out.sarif");

  const explicit = parseArgs(["--semgrep-only", "--", "scripts/foo.mjs", "scripts/bar.mjs"]);
  assert.deepEqual(explicit.targets, ["scripts/foo.mjs", "scripts/bar.mjs"]);

  for (const bad of [
    ["--unknown"],
    ["--npm-audit-only", "--semgrep-only"],
    ["--changed", "scripts/foo.mjs"],
    ["--npm-audit-only", "--changed"],
    ["--npm-audit-only", "--sarif", "out.sarif"],
    ["--base"],
    ["--base", "--changed"],
    ["--sarif"],
  ]) {
    assert.throws(() => parseArgs(bad), undefined, JSON.stringify(bad));
  }
});

test("buildSemgrepArgs includes all CI flags, optional sarif output, and target paths", () => {
  const full = buildSemgrepArgs();
  assert.equal(full[0], "scan");
  assert.ok(full.includes("--metrics=off"));
  assert.ok(full.includes("--disable-version-check"));
  assert.ok(full.includes("--error"));
  assert.equal(full.includes("--sarif-output"), false);
  assert.equal(full.includes("--"), false);

  const scoped = buildSemgrepArgs({ targets: ["scripts/a.mjs"], sarifPath: "tmp/out.sarif" });
  const sarifIdx = scoped.indexOf("--sarif-output");
  assert.ok(sarifIdx > 0 && scoped[sarifIdx + 1] === "tmp/out.sarif");
  assert.deepEqual(scoped.slice(-2), ["--", "scripts/a.mjs"]);
});

test("runNpmAudits fails closed on missing lockfile, missing npm binary, or non-zero exit", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "eo-sec-audit-"));
  try {
    const missing = runNpmAudits({ repoRoot: dir, dirs: ["apps/hwp-studio"] });
    assert.equal(missing.ok, false);
    assert.match(missing.error, /package-lock\.json is missing/);

    fs.mkdirSync(path.join(dir, "apps/hwp-studio"), { recursive: true });
    fs.writeFileSync(path.join(dir, "apps/hwp-studio/package-lock.json"), "{}");

    const enoent = runNpmAudits({
      repoRoot: dir,
      dirs: ["apps/hwp-studio"],
      spawn: () => ({ status: null, error: Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" }) }),
    });
    assert.equal(enoent.ok, false);
    assert.match(enoent.error, /executable was not found/);

    const failed = runNpmAudits({
      repoRoot: dir,
      dirs: ["apps/hwp-studio"],
      spawn: () => ({ status: 1, error: null }),
    });
    assert.equal(failed.ok, false);
    assert.match(failed.error, /exited with code 1/);

    const nullStatus = runNpmAudits({
      repoRoot: dir,
      dirs: ["apps/hwp-studio"],
      spawn: () => ({ status: null, error: null }),
    });
    assert.equal(nullStatus.ok, false);
    assert.match(nullStatus.error, /exited with code null/);

    const signaled = runNpmAudits({
      repoRoot: dir,
      dirs: ["apps/hwp-studio"],
      spawn: () => ({ status: null, signal: "SIGTERM", error: null }),
    });
    assert.equal(signaled.ok, false);
    assert.match(signaled.error, /terminated by signal SIGTERM/);

    const networkError = runNpmAudits({
      repoRoot: dir,
      dirs: ["apps/hwp-studio"],
      spawn: () => ({ status: null, error: Object.assign(new Error("ETIMEDOUT"), { code: "ETIMEDOUT" }) }),
    });
    assert.equal(networkError.ok, false);
    assert.match(networkError.error, /failed to start: ETIMEDOUT/);

    fs.mkdirSync(path.join(dir, "scripts/tauri-cli"), { recursive: true });
    fs.writeFileSync(path.join(dir, "scripts/tauri-cli/package-lock.json"), "{}");
    const failedCalls = [];
    const firstFails = runNpmAudits({
      repoRoot: dir,
      dirs: ["apps/hwp-studio", "scripts/tauri-cli"],
      spawn: () => {
        failedCalls.push(true);
        return { status: 1, error: null };
      },
    });
    assert.equal(firstFails.ok, false);
    assert.equal(failedCalls.length, 1, "a failing lockfile audit stops the run without passing later dirs");

    const calls = [];
    const passed = runNpmAudits({
      repoRoot: dir,
      dirs: ["apps/hwp-studio"],
      npmBin: "/fake/npm",
      spawn: (bin, args, opts) => {
        calls.push({ bin, args, cwd: opts.cwd, shell: opts.shell });
        return { status: 0, error: null };
      },
    });
    assert.equal(passed.ok, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].bin, "/fake/npm");
    assert.deepEqual(calls[0].args, ["audit", "--audit-level=high"]);
    assert.equal(calls[0].shell, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("runSemgrep fails closed on missing binary or findings and post-processes SARIF when present", () => {
  const enoent = runSemgrep({
    repoRoot: REPO,
    spawn: () => ({ status: null, error: Object.assign(new Error("ENOENT"), { code: "ENOENT" }) }),
  });
  assert.equal(enoent.ok, false);
  assert.match(enoent.error, /semgrep executable was not found/);

  const findings = runSemgrep({
    repoRoot: REPO,
    spawn: () => ({ status: 1, error: null }),
  });
  assert.equal(findings.ok, false);
  assert.match(findings.error, /exited with code 1/);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "eo-sec-sg-"));
  try {
    const sarifRel = "out.sarif";
    const calls = [];
    const ok = runSemgrep({
      repoRoot: tmpDir,
      targets: ["scripts/a.mjs"],
      sarifPath: sarifRel,
      semgrepBin: "/fake/semgrep",
      nodeBin: "/fake/node",
      spawn: (bin, args, opts) => {
        calls.push({ bin, args, shell: opts.shell });
        if (bin === "/fake/semgrep") {
          fs.writeFileSync(path.join(tmpDir, sarifRel), '{"runs":[]}');
        }
        return { status: 0, error: null };
      },
    });
    assert.equal(ok.ok, true);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].bin, "/fake/semgrep");
    assert.equal(calls[0].shell, false);
    assert.equal(calls[1].bin, "/fake/node");
    assert.equal(calls[1].args[1], sarifRel);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("resolveChangedTargets uses merge-base, skips deleted/escaping/.semgrepignore paths, and sorts results", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "eo-sec-changed-"));
  try {
    fs.writeFileSync(path.join(dir, ".semgrepignore"), "vendor/\n*.min.js\ncrates/app/ui/gen/\n");
    fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
    fs.mkdirSync(path.join(dir, "vendor/lib"), { recursive: true });
    fs.mkdirSync(path.join(dir, "crates/app/ui/gen"), { recursive: true });
    fs.writeFileSync(path.join(dir, "scripts/b.mjs"), "export {};\n");
    fs.writeFileSync(path.join(dir, "scripts/a.mjs"), "export {};\n");
    fs.writeFileSync(path.join(dir, "scripts/bundle.min.js"), "export {};\n");
    fs.writeFileSync(path.join(dir, "vendor/lib/x.js"), "export {};\n");
    fs.writeFileSync(path.join(dir, "crates/app/ui/gen/index.js"), "export {};\n");

    const diffBases = [];
    const targets = resolveChangedTargets({
      repoRoot: dir,
      baseRef: "origin/main",
      runGit: (_git, args) => {
        if (args[0] === "rev-parse") return "deadbeef\n";
        if (args[0] === "merge-base") return "1111222233334444555566667777888899990000\n";
        if (args.includes("diff")) {
          diffBases.push(args[args.length - 1]);
          return [
            "scripts/b.mjs",
            "scripts/deleted.mjs",
            "../escape.mjs",
            "vendor/lib/x.js",
            "scripts/bundle.min.js",
          ].join("\0");
        }
        if (args.includes("ls-files")) {
          return ["scripts/a.mjs", "scripts/b.mjs", "crates/app/ui/gen/index.js"].join("\0");
        }
        throw new Error(`unexpected git call: ${args.join(" ")}`);
      },
    });
    assert.deepEqual(diffBases, ["1111222233334444555566667777888899990000"]);
    assert.deepEqual(targets, ["scripts/a.mjs", "scripts/b.mjs"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("parseSemgrepIgnore and isSemgrepIgnored enforce repository .semgrepignore rules and negation", () => {
  const repoRules = loadSemgrepIgnoreRules(REPO);
  assert.ok(repoRules.length > 0);
  assert.equal(isSemgrepIgnored("vendor/rhwp-core/rhwp.js", repoRules), true);
  assert.equal(isSemgrepIgnored("third_party/rhwp/src/lib.rs", repoRules), true);
  assert.equal(isSemgrepIgnored("crates/consorsoffice-app/ui/hwp-studio/index.js", repoRules), true);
  assert.equal(isSemgrepIgnored("crates/consorsoffice-formats/tests/fixtures/sample.docx", repoRules), true);
  assert.equal(isSemgrepIgnored("crates/consorsoffice-formats/tests/doc.rs", repoRules), true);
  assert.equal(isSemgrepIgnored("fixtures/sample.min.js", repoRules), true);
  assert.equal(isSemgrepIgnored("apps/foo/bar.min.css", repoRules), true);
  assert.equal(isSemgrepIgnored("scripts/check-security-local.mjs", repoRules), false);
  assert.equal(isSemgrepIgnored("apps/hwp-studio/vite.config.js", repoRules), false);

  const customRules = parseSemgrepIgnore("vendor/\n!vendor/keep.js\n**/gen/*.js\n");
  assert.equal(isSemgrepIgnored("vendor/skip.js", customRules), true);
  assert.equal(isSemgrepIgnored("vendor/keep.js", customRules), false);
  assert.equal(isSemgrepIgnored("a/b/gen/out.js", customRules), true);
  assert.equal(isSemgrepIgnored("a/b/gen/out.ts", customRules), false);
});

test("resolveCallerPaths resolves relative targets and --sarif from subdirectories against caller cwd", () => {
  const sub = path.join(REPO, "apps/hwp-studio");
  const resolved = resolveCallerPaths({
    targets: ["vite.config.js", "../../scripts/check-security-local.mjs"],
    sarifPath: "local.sarif",
    callerCwd: sub,
    repoRoot: REPO,
  });
  assert.deepEqual(resolved.targets, ["apps/hwp-studio/vite.config.js", "scripts/check-security-local.mjs"]);
  assert.equal(resolved.sarifPath, path.join(sub, "local.sarif"));
});

test("findSemgrepExecutable prefers SEMGREP_BIN, then PATH over Homebrew fallback", () => {
  assert.equal(
    findSemgrepExecutable({ env: { SEMGREP_BIN: "/custom/semgrep", PATH: "/venv/bin" }, isExecutableFile: () => true }),
    "/custom/semgrep",
  );
  assert.equal(
    findSemgrepExecutable({
      env: { PATH: `/venv/bin${path.delimiter}/usr/bin` },
      platform: "darwin",
      isExecutableFile: (p) => p === path.join("/venv/bin", "semgrep"),
      existsSync: (p) => p === "/opt/homebrew/bin/semgrep",
    }),
    path.join("/venv/bin", "semgrep"),
  );
  assert.equal(
    findSemgrepExecutable({
      env: { PATH: "/usr/bin" },
      platform: "darwin",
      isExecutableFile: () => false,
      existsSync: (p) => p === "/opt/homebrew/bin/semgrep",
    }),
    "/opt/homebrew/bin/semgrep",
  );
});

test("resolveNpmCommand spawns node with npm-cli.js on Unix and Windows instead of .cmd under shell:false", () => {
  const unix = resolveNpmCommand({
    nodeBin: "/opt/node22/bin/node",
    env: {},
    platform: "darwin",
    existsSync: (p) => p === "/opt/node22/lib/node_modules/npm/bin/npm-cli.js",
  });
  assert.deepEqual(unix, {
    command: "/opt/node22/bin/node",
    prefixArgs: ["/opt/node22/lib/node_modules/npm/bin/npm-cli.js"],
  });

  const win = resolveNpmCommand({
    nodeBin: path.join("/Program Files/nodejs", "node.exe"),
    env: {},
    platform: "win32",
    existsSync: (p) => p === path.join("/Program Files/nodejs", "node_modules/npm/bin/npm-cli.js"),
  });
  assert.deepEqual(win, {
    command: path.join("/Program Files/nodejs", "node.exe"),
    prefixArgs: [path.join("/Program Files/nodejs", "node_modules/npm/bin/npm-cli.js")],
  });
});

test("runSemgrep does not post-process a stale SARIF file when Semgrep fails to spawn", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "eo-sec-stale-"));
  try {
    const sarifRel = "stale.sarif";
    fs.writeFileSync(path.join(tmpDir, sarifRel), '{"runs":[]}');
    const calls = [];
    const res = runSemgrep({
      repoRoot: tmpDir,
      sarifPath: sarifRel,
      spawn: (bin) => {
        calls.push(bin);
        return { status: null, error: Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" }) };
      },
    });
    assert.equal(res.ok, false);
    assert.equal(calls.length, 1, "drop-suppressed-sarif must not run when Semgrep did not spawn");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
