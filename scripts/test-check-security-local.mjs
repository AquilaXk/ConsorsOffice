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

test("dependency-audit npm gate includes docs-site and runs on lockfile changes without swallowing failures", () => {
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

  assert.ok(NPM_AUDIT_DIRS.includes("docs-site"), "docs-site lockfile must be in the npm audit scope");
  const npmJob = workflow.slice(workflow.indexOf("  audit-npm:"), workflow.indexOf("  audit-cargo:"));
  assert.doesNotMatch(npmJob, /continue-on-error/, "npm audit steps must not ignore failures");
  assert.doesNotMatch(npmJob, /\|\|\s*true\b/, "npm audit steps must not swallow failures");
  assert.doesNotMatch(npmJob, /\bset\s+\+e\b/, "npm audit shell must keep errexit");
  assert.doesNotMatch(npmJob, /^\s+if:\s*/m, "npm audit steps must not be conditionally skipped");
  const auditRuns = [...npmJob.matchAll(/^\s+run:\s*(.+?)\s*$/gm)].map((m) => m[1]);
  assert.deepEqual(
    auditRuns,
    NPM_AUDIT_DIRS.map(() => `npm audit --audit-level=${NPM_AUDIT_LEVEL}`),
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
test("security.yml pins the Semgrep install, SARIF post-processing, and Trivy output", () => {
  const workflow = readRepoText(".github/workflows/security.yml");
  const trivyIdx = workflow.indexOf("  trivy:");
  const semgrepIdx = workflow.indexOf("  semgrep:");
  assert.ok(trivyIdx > 0 && semgrepIdx > trivyIdx, "security.yml defines trivy then semgrep");
  const trivyJob = workflow.slice(trivyIdx, semgrepIdx);
  const semgrepJob = workflow.slice(semgrepIdx);

  assert.match(workflow, /^permissions:\n  contents: read$/m, "security.yml stays read-only");
  assert.doesNotMatch(semgrepJob, /continue-on-error|\|\|\s*true/, "Semgrep failures are never softened");
  assert.doesNotMatch(trivyJob, /continue-on-error|\|\|\s*true/, "Trivy failures are never softened");
  assert.match(semgrepJob, /^\s+SEMGREP_VERSION:\s+"\d+\.\d+\.\d+"\s*$/m, "SEMGREP_VERSION is a full pinned version");
  assert.ok(
    semgrepJob.includes(
      '"$RUNNER_TEMP/semgrep-venv/bin/pip" install --quiet --disable-pip-version-check --retries 3 --timeout 30 "semgrep==$SEMGREP_VERSION"',
    ),
    "Semgrep is installed at the pinned version",
  );
  assert.ok(semgrepJob.includes('"$RUNNER_TEMP/semgrep-venv/bin/semgrep" scan'));
  assert.match(semgrepJob, /--sarif-output semgrep\.sarif/);
  assert.match(semgrepJob, /if: always\(\) && !cancelled\(\)[\s\S]*node scripts\/drop-suppressed-sarif\.mjs semgrep\.sarif/);
  assert.match(semgrepJob, /name: semgrep-sarif\n\s+path: semgrep\.sarif\n\s+if-no-files-found: ignore/);

  assert.match(trivyJob, /^\s+skip-dirs:\s+"\*\*\/target,\*\*\/node_modules"\s*$/m);
  assert.match(trivyJob, /^\s+output:\s+trivy\.sarif\s*$/m);
  assert.match(trivyJob, /name: trivy-sarif\n\s+path: trivy\.sarif\n\s+if-no-files-found: ignore/);
  assert.match(trivyJob, /^\s+exit-code:\s+"1"\s*$/m);
});

test("repository .semgrepignore rules are unique and point at existing or generated paths", () => {
  const raw = readRepoText(".semgrepignore");
  const builtInDefaults = new Set([
    "test/",
    "tests/",
    "*_test.go",
    "node_modules/",
    "vendor/",
    "*.min.js",
    "*.min.css",
    ".git/",
  ]);
  const generatedPaths = new Set(["crates/consorsoffice-app/ui/hwp-studio/", "target/"]);
  const entries = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    assert.equal(line, line.trim(), ".semgrepignore rules have no surrounding whitespace");
    assert.equal(entries.includes(line), false, `duplicate .semgrepignore rule: ${line}`);
    entries.push(line);
  }
  const rules = parseSemgrepIgnore(raw);
  assert.equal(rules.length, entries.length, "every .semgrepignore rule parses");
  for (const entry of entries) {
    if (builtInDefaults.has(entry) || generatedPaths.has(entry)) continue;
    assert.equal(entry.includes("*"), false, `unclassified .semgrepignore glob: ${entry}`);
    assert.equal(entry.startsWith("!"), false, `unclassified .semgrepignore negation: ${entry}`);
    const rel = entry.replace(/^\/+/, "").replace(/\/+$/, "");
    assert.ok(fs.existsSync(path.join(REPO, rel)), `.semgrepignore entry lacks an existing path: ${entry}`);
  }
  assert.match(readRepoText(".gitignore"), /^crates\/consorsoffice-app\/ui\/hwp-studio\/$/m, "generated editor bundle stays ignored");
  assert.match(readRepoText(".gitignore"), /^\/target\*\/$/m, "Cargo output stays ignored");
});

function parseProperties(text) {
  const entries = new Map();
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    assert.ok(eq > 0, `sonar-project.properties:${i + 1} must be key=value`);
    const key = line.slice(0, eq);
    const value = line.slice(eq + 1);
    assert.match(key, /^[A-Za-z0-9_.-]+$/, `sonar-project.properties:${i + 1} key`);
    assert.ok(value.length > 0, `sonar-project.properties:${i + 1} value is empty`);
    assert.equal(entries.has(key), false, `duplicate sonar property: ${key}`);
    entries.set(key, value);
  }
  return entries;
}

function globBasePath(glob) {
  const base = [];
  for (const segment of glob.split("/")) {
    if (segment.includes("*")) break;
    base.push(segment);
  }
  return base.join("/");
}

test("sonar-project.properties paths, exclusions, and multicriteria all resolve", () => {
  const props = parseProperties(readRepoText("sonar-project.properties"));
  assert.equal(props.get("sonar.sources"), ".");
  assert.equal(props.get("sonar.javascript.lcov.reportPaths"), "coverage/js.lcov");

  const generatedGlobs = new Set(["crates/consorsoffice-app/ui/hwp-studio/**", "**/node_modules/**"]);
  for (const key of ["sonar.exclusions", "sonar.cpd.exclusions", "sonar.coverage.exclusions"]) {
    const value = props.get(key);
    assert.ok(value, `${key} is present`);
    const globs = value.split(",").map((item) => item.trim());
    assert.equal(new Set(globs).size, globs.length, `${key} has no duplicate entries`);
    for (const glob of globs) {
      assert.ok(glob.length > 0, `${key} has no empty entry`);
      assert.equal(glob.startsWith("/"), false, `${key} uses repo-relative globs: ${glob}`);
      assert.equal(glob.split("/").includes(".."), false, `${key} stays inside the repo: ${glob}`);
      if (generatedGlobs.has(glob)) continue;
      const base = globBasePath(glob);
      assert.ok(base.length > 0, `${key} has unclassified leading wildcard: ${glob}`);
      assert.ok(fs.existsSync(path.join(REPO, base)), `${key} entry lacks an existing path: ${glob}`);
    }
  }

  const ids = props.get("sonar.issue.ignore.multicriteria").split(",");
  assert.equal(new Set(ids).size, ids.length, "multicriteria ids are unique");
  const criteria = new Map();
  for (const [key, value] of props) {
    if (!key.startsWith("sonar.issue.ignore.multicriteria.")) continue;
    const match = /^sonar\.issue\.ignore\.multicriteria\.(e\d+)\.(ruleKey|resourceKey)$/.exec(key);
    assert.ok(match, `unexpected multicriteria property: ${key}`);
    const entry = criteria.get(match[1]) ?? {};
    entry[match[2]] = value;
    criteria.set(match[1], entry);
  }
  assert.deepEqual([...criteria.keys()].sort(compareCodeUnits), [...ids].sort(compareCodeUnits));
  const pairs = new Set();
  for (const id of ids) {
    const entry = criteria.get(id);
    assert.match(entry.ruleKey, /^(?:javascript|jssecurity|rust):S\d+$/, `${id} ruleKey`);
    const resource = entry.resourceKey;
    assert.equal(resource.startsWith("/"), false, `${id} resourceKey stays repo-relative`);
    assert.equal(resource.split("/").includes(".."), false, `${id} resourceKey stays inside the repo`);
    if (resource.includes("*")) {
      const base = globBasePath(resource);
      assert.ok(base.length > 0 && fs.existsSync(path.join(REPO, base)), `${id} wildcard lacks an existing base: ${resource}`);
    } else {
      assert.ok(fs.statSync(path.join(REPO, resource), { throwIfNoEntry: false })?.isFile(), `${id} resourceKey lacks a file: ${resource}`);
    }
    const pair = `${entry.ruleKey}\u0000${resource}`;
    assert.equal(pairs.has(pair), false, `duplicate multicriteria pair: ${id}`);
    pairs.add(pair);
  }
});

test("security.yml hard-fails both scans and never masks failures", () => {
  const workflow = readRepoText(".github/workflows/security.yml");
  const executable = workflow
    .split("\n")
    .filter((line) => !/^\s*#/.test(line))
    .join("\n");
  assert.doesNotMatch(executable, /^\s*continue-on-error:/m, "security.yml must not soften a scan step with continue-on-error");
  assert.doesNotMatch(executable, /\|\|\s*(?:true|:|exit\s+0)\b/, "security.yml must not swallow command failures with ||");
  assert.doesNotMatch(executable, /\bset\s+\+e\b/, "security.yml must keep shell errexit");
  assert.match(workflow, /^permissions:\n {2}contents:\s*read\s*$/m, "security.yml keeps read-only contents permission");
  assert.doesNotMatch(workflow, /security-events\s*:|upload-sarif|codeql-action/, "SARIF stays a workflow artifact, not a code scanning upload");
  assert.doesNotMatch(workflow, /\bsecrets\./, "security scans use no secrets");

  const jobs = workflow.slice(workflow.indexOf("\njobs:\n") + 1);
  const trivyStart = jobs.indexOf("  trivy:");
  const semgrepStart = jobs.indexOf("  semgrep:");
  assert.ok(trivyStart >= 0 && semgrepStart > trivyStart, "security.yml defines trivy and semgrep jobs");
  const trivy = jobs.slice(trivyStart, semgrepStart);
  const semgrep = jobs.slice(semgrepStart);

  assert.match(trivy, /uses:\s*aquasecurity\/trivy-action@[0-9a-f]{40}\s+#\s+v\S+/, "Trivy action stays pinned to a commit SHA");
  assert.match(trivy, /^\s+version:\s*v\d+\.\d+\.\d+\s*$/m, "Trivy CLI version is pinned");
  assert.match(trivy, /^\s+scan-type:\s*fs\s*$/m);
  assert.match(trivy, /^\s+scan-ref:\s*\.\s*$/m);
  assert.match(trivy, /^\s+scanners:\s*vuln,secret,misconfig\s*$/m);
  assert.match(trivy, /^\s+severity:\s*CRITICAL,HIGH\s*$/m);
  assert.match(trivy, /^\s+ignore-unfixed:\s*true\s*$/m);
  assert.match(trivy, /^\s+exit-code:\s*"1"\s*$/m, "Trivy exits non-zero on blocking findings");
  assert.match(trivy, /^\s+format:\s*sarif\s*$/m);
  assert.match(trivy, /^\s+output:\s*trivy\.sarif\s*$/m);
  assert.match(trivy, /^\s+skip-dirs:\s*"\*\*\/target,\*\*\/node_modules"\s*$/m, "Trivy skips only build output directories");
  assert.match(
    trivy,
    /name:\s*Upload the Trivy report\n\s+if:\s*always\(\)\n\s+uses:\s*actions\/upload-artifact@[0-9a-f]{40}[\s\S]*?^\s+name:\s*trivy-sarif\s*$\n\s+path:\s*trivy\.sarif\s*$/m,
    "Trivy SARIF is uploaded even when the scan fails",
  );

  assert.match(semgrep, /^\s+SEMGREP_VERSION:\s*"\d+\.\d+\.\d+"\s*$/m, "Semgrep version is pinned");
  assert.match(semgrep, /"semgrep==\$SEMGREP_VERSION"/, "Semgrep installs the pinned version");
  assert.match(semgrep, /\s--error\s/, "Semgrep fails the step on blocking findings");
  assert.doesNotMatch(semgrep, /--no-error\b/, "Semgrep must not disable its failure exit");
  assert.match(semgrep, /--metrics=off\s+--disable-version-check/);
  assert.match(semgrep, /--timeout\s+30\s+--timeout-threshold\s+0/, "Semgrep reports timeouts instead of dropping rule runs");
  assert.match(semgrep, /--sarif-output\s+semgrep\.sarif/);
  assert.match(
    semgrep,
    /name:\s*Drop reviewed nosemgrep suppressions from SARIF report\n\s+if:\s*always\(\)\s*&&\s*!cancelled\(\)\n\s+run:\s*\|\n\s+if \[ -f semgrep\.sarif \]; then\n\s+node scripts\/drop-suppressed-sarif\.mjs semgrep\.sarif\n\s+fi/,
    "Semgrep SARIF is post-processed before upload",
  );
  assert.match(
    semgrep,
    /name:\s*Upload the Semgrep report\n\s+if:\s*always\(\)\n\s+uses:\s*actions\/upload-artifact@[0-9a-f]{40}[\s\S]*?^\s+name:\s*semgrep-sarif\s*$\n\s+path:\s*semgrep\.sarif\s*$/m,
    "Semgrep SARIF is uploaded even when the scan fails",
  );
});

test("security scan triggers and weekly dependency audit cover core sources", () => {
  const workflow = readRepoText(".github/workflows/security.yml");
  const triggers = workflow.slice(workflow.indexOf("\non:") + 1, workflow.indexOf("\njobs:\n"));
  assert.match(triggers, /^ {2}push:\n {4}branches:\n {6}- main\s*$/m, "security scan runs on pushes to main");
  assert.match(
    triggers,
    /^ {2}pull_request:\n {4}types:\s*\[opened,\s*synchronize,\s*reopened,\s*ready_for_review\]\s*$/m,
    "security scan runs on pull request updates including ready_for_review",
  );
  assert.match(triggers, /^ {2}workflow_dispatch:\s*$/m, "security scan supports manual dispatch");
  assert.doesNotMatch(triggers, /^\s+(?:paths|paths-ignore):/m, "security scan has no path filter that could skip core sources");

  const rules = loadSemgrepIgnoreRules(REPO);
  for (const rel of [
    "Cargo.lock",
    "crates/consorsoffice-formats/src/lib.rs",
    "crates/consorsoffice-sheet/src/lib.rs",
    "crates/consorsoffice-app/src/lib.rs",
    "crates/consorsoffice-app/src/security_ipc.rs",
    "crates/consorsoffice-desktop/src/app_commands.rs",
    "apps/hwp-studio/src/main.ts",
    "scripts/check-security-local.mjs",
    ".github/workflows/security.yml",
  ]) {
    assert.equal(isSemgrepIgnored(rel, rules), false, `${rel} stays in static analysis scope`);
  }

  const audit = readRepoText(".github/workflows/dependency-audit.yml");
  assert.match(audit, /^ {2}schedule:\n {4}- cron:\s*"\d+ \d+ \* \* \d+"\s*$/m, "dependency audit keeps its weekly schedule");
  const auditTriggers = audit.slice(audit.indexOf("\non:") + 1, audit.indexOf("\nconcurrency:\n"));
  for (const pattern of [
    '"**/Cargo.lock"',
    '"**/package-lock.json"',
    ".github/workflows/dependency-audit.yml",
    "scripts/cargo-audit-report.mjs",
  ]) {
    const occurrences = auditTriggers.split(pattern).length - 1;
    assert.ok(occurrences >= 2, `dependency audit push and pull_request paths include ${pattern}`);
  }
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

test("runNpmAudits audits every configured lockfile including docs-site in order", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "eo-sec-audit-order-"));
  try {
    for (const relDir of NPM_AUDIT_DIRS) {
      fs.mkdirSync(path.join(dir, relDir), { recursive: true });
      fs.writeFileSync(path.join(dir, relDir, "package-lock.json"), "{}");
    }
    const calls = [];
    const passed = runNpmAudits({
      repoRoot: dir,
      npmCommand: { command: "/fake/node", prefixArgs: ["/fake/npm-cli.js"] },
      spawn: (bin, args, opts) => {
        calls.push({ bin, args, cwd: opts.cwd, shell: opts.shell });
        return { status: 0, error: null };
      },
    });
    assert.equal(passed.ok, true);
    assert.deepEqual(
      calls.map((call) => path.relative(dir, call.cwd)),
      NPM_AUDIT_DIRS,
      "every lockfile directory must be audited in configured order",
    );
    assert.ok(calls.some((call) => path.relative(dir, call.cwd) === "docs-site"));
    for (const call of calls) {
      assert.equal(call.bin, "/fake/node");
      assert.deepEqual(call.args, ["/fake/npm-cli.js", "audit", "--audit-level=high"]);
      assert.equal(call.shell, false);
    }

    fs.rmSync(path.join(dir, "docs-site/package-lock.json"));
    const missingDocs = runNpmAudits({
      repoRoot: dir,
      spawn: () => ({ status: 0, error: null }),
    });
    assert.equal(missingDocs.ok, false);
    assert.match(missingDocs.error, /docs-site\/package-lock\.json is missing/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("runNpmAudits treats network errors, signals, and null exits as hard failures and stops on first failure", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "eo-sec-audit-net-"));
  try {
    fs.mkdirSync(path.join(dir, "apps/hwp-studio"), { recursive: true });
    fs.writeFileSync(path.join(dir, "apps/hwp-studio/package-lock.json"), "{}");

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
      spawn: () => ({ status: null, error: Object.assign(new Error("connect ETIMEDOUT"), { code: "ETIMEDOUT" }) }),
    });
    assert.equal(networkError.ok, false);
    assert.match(networkError.error, /failed to start: connect ETIMEDOUT/);

    for (const relDir of ["scripts/tauri-cli", "docs-site"]) {
      fs.mkdirSync(path.join(dir, relDir), { recursive: true });
      fs.writeFileSync(path.join(dir, relDir, "package-lock.json"), "{}");
    }
    let failedCalls = 0;
    const firstFails = runNpmAudits({
      repoRoot: dir,
      dirs: ["apps/hwp-studio", "scripts/tauri-cli", "docs-site"],
      spawn: () => {
        failedCalls += 1;
        return { status: 1, error: null };
      },
    });
    assert.equal(firstFails.ok, false);
    assert.equal(failedCalls, 1, "a failing lockfile audit stops the run without passing later dirs");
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
