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
  parseArgs,
  resolveChangedTargets,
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

test("resolveChangedTargets merges tracked diff and untracked files, ignoring deleted and escaping paths", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "eo-sec-changed-"));
  try {
    fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
    fs.writeFileSync(path.join(dir, "scripts/b.mjs"), "export {};\n");
    fs.writeFileSync(path.join(dir, "scripts/a.mjs"), "export {};\n");

    const targets = resolveChangedTargets({
      repoRoot: dir,
      baseRef: "origin/main",
      runGit: (_git, args) => {
        if (args[0] === "rev-parse") return "deadbeef\n";
        if (args.includes("diff")) return "scripts/b.mjs\0scripts/deleted.mjs\0../escape.mjs\0";
        if (args.includes("ls-files")) return "scripts/a.mjs\0scripts/b.mjs\0";
        throw new Error(`unexpected git call: ${args.join(" ")}`);
      },
    });
    assert.deepEqual(targets, ["scripts/a.mjs", "scripts/b.mjs"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
