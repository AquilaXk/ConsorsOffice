#!/usr/bin/env node
/**
 * Local security pre-check mirroring CI Dependency Audit and Security Scan (Semgrep).
 *
 * Usage:
 *   node scripts/check-security-local.mjs [options] [-- <path>...]
 *
 * Options:
 *   --npm-audit-only   Run only npm audit (--audit-level=high) on CI-audited lockfiles.
 *   --semgrep-only     Run only Semgrep with the exact CI ruleset and thresholds.
 *   --changed          Limit Semgrep to files changed against --base (default: origin/main)
 *                      plus untracked non-ignored files.
 *   --base <ref>       Git base ref for --changed (default: origin/main).
 *   --sarif <path>     Write Semgrep SARIF output and strip reviewed nosemgrep suppressions.
 *   -h, --help         Show usage.
 *
 * Fails closed when required tooling (`npm`, `semgrep`) is missing or any blocking finding exists.
 */

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveGitExecutable } from "./verify-rhwp-upstream.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const MAX_DIFF_BYTES = 8 * 1024 * 1024;

/** Lockfile directories audited by `.github/workflows/dependency-audit.yml`. */
export const NPM_AUDIT_DIRS = ["apps/hwp-studio", "scripts/tauri-cli"];
export const NPM_AUDIT_LEVEL = "high";

/** Semgrep configuration mirrored from `.github/workflows/security.yml`. */
export const SEMGREP_CONFIGS = [
  "p/default",
  "p/rust",
  "p/javascript",
  "p/secrets",
  "p/github-actions",
];

export const SEMGREP_SEVERITIES = ["WARNING", "ERROR"];
export const SEMGREP_TIMEOUT_SECONDS = 30;
export const SEMGREP_TIMEOUT_THRESHOLD = 0;

export const SEMGREP_EXCLUDE_RULES = [
  "javascript.express.security.audit.express-ssrf.express-ssrf",
  "javascript.express.security.audit.xss.direct-response-write.direct-response-write",
  "javascript.express.security.express-insecure-template-usage.express-insecure-template-usage",
  "javascript.express.security.require-request.require-request",
  "javascript.express.security.injection.raw-html-format.raw-html-format",
  "javascript.express.security.audit.express-path-join-resolve-traversal.express-path-join-resolve-traversal",
  "javascript.express.security.cors-misconfiguration.cors-misconfiguration",
];

function compareCodeUnits(a, b) {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

export function buildSemgrepArgs({ targets = [], sarifPath = "" } = {}) {
  const args = [
    "scan",
    "--metrics=off",
    "--disable-version-check",
  ];
  for (const cfg of SEMGREP_CONFIGS) {
    args.push("--config", cfg);
  }
  for (const sev of SEMGREP_SEVERITIES) {
    args.push("--severity", sev);
  }
  args.push(
    "--error",
    "--timeout",
    String(SEMGREP_TIMEOUT_SECONDS),
    "--timeout-threshold",
    String(SEMGREP_TIMEOUT_THRESHOLD),
  );
  for (const rule of SEMGREP_EXCLUDE_RULES) {
    args.push("--exclude-rule", rule);
  }
  if (sarifPath) {
    args.push("--sarif-output", sarifPath);
  }
  if (targets.length > 0) {
    args.push("--", ...targets);
  }
  return args;
}

export function parseArgs(argv) {
  const opts = {
    runNpmAudit: true,
    runSemgrep: true,
    changed: false,
    baseRef: "origin/main",
    sarifPath: "",
    targets: [],
    help: false,
  };
  let npmOnly = false;
  let semgrepOnly = false;
  let positionalOnly = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (positionalOnly) {
      opts.targets.push(arg);
      continue;
    }
    if (arg === "--") {
      positionalOnly = true;
    } else if (arg === "-h" || arg === "--help") {
      opts.help = true;
    } else if (arg === "--npm-audit-only") {
      npmOnly = true;
    } else if (arg === "--semgrep-only") {
      semgrepOnly = true;
    } else if (arg === "--changed") {
      opts.changed = true;
    } else if (arg === "--base") {
      const val = argv[++i];
      if (!val || val.startsWith("-")) throw new Error("--base requires a git ref");
      opts.baseRef = val;
    } else if (arg === "--sarif") {
      const val = argv[++i];
      if (!val || val.startsWith("-")) throw new Error("--sarif requires a file path");
      opts.sarifPath = val;
    } else if (arg.startsWith("-")) {
      throw new Error(`unknown option: ${arg}`);
    } else {
      opts.targets.push(arg);
    }
  }

  if (npmOnly && semgrepOnly) {
    throw new Error("--npm-audit-only and --semgrep-only cannot be combined");
  }
  if (npmOnly) opts.runSemgrep = false;
  if (semgrepOnly) opts.runNpmAudit = false;
  if (opts.changed && opts.targets.length > 0) {
    throw new Error("--changed cannot be combined with explicit target paths");
  }
  if (!opts.runSemgrep && (opts.changed || opts.sarifPath || opts.targets.length > 0)) {
    throw new Error("Semgrep options (--changed, --sarif, target paths) cannot be used with --npm-audit-only");
  }
  return opts;
}

function splitNullOrLines(raw) {
  const entries = raw.includes("\0") ? raw.split("\0") : raw.split(/\r?\n/);
  return entries.map((s) => s.trim().replaceAll("\\", "/")).filter(Boolean);
}

/**
 * Returns sorted repo-relative paths of existing files changed against `baseRef` plus
 * untracked non-ignored files. Fails closed if `baseRef` does not resolve.
 */
export function resolveChangedTargets({ repoRoot = REPO, baseRef = "origin/main", runGit = execFileSync } = {}) {
  const git = resolveGitExecutable();
  const gitOpts = {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: MAX_DIFF_BYTES,
    stdio: ["ignore", "pipe", "pipe"],
  };
  runGit(git, ["rev-parse", "--verify", "--quiet", `${baseRef}^{commit}`], gitOpts);
  const trackedDiff = runGit(
    git,
    ["-c", "core.quotepath=false", "diff", "--name-only", "--diff-filter=ACMR", "-z", baseRef],
    gitOpts,
  );
  const untracked = runGit(
    git,
    ["-c", "core.quotepath=false", "ls-files", "--others", "--exclude-standard", "-z"],
    gitOpts,
  );
  const unique = new Set([...splitNullOrLines(trackedDiff), ...splitNullOrLines(untracked)]);
  const existing = [];
  for (const rel of unique) {
    const full = path.resolve(repoRoot, rel);
    if (!full.startsWith(`${path.resolve(repoRoot)}${path.sep}`)) continue;
    try {
      if (fs.statSync(full).isFile()) existing.push(rel);
    } catch {
      // deleted or unreadable entry
    }
  }
  return existing.sort(compareCodeUnits);
}

function findNpmExecutable() {
  const nodeDir = path.dirname(process.execPath);
  const candidates = [
    path.join(nodeDir, process.platform === "win32" ? "npm.cmd" : "npm"),
    "npm",
  ];
  for (const candidate of candidates) {
    if (path.isAbsolute(candidate) && fs.existsSync(candidate)) return candidate;
  }
  return "npm";
}

function findSemgrepExecutable() {
  const envBin = process.env.SEMGREP_BIN;
  if (envBin) return envBin;
  const known = ["/opt/homebrew/bin/semgrep", "/usr/local/bin/semgrep"];
  for (const candidate of known) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return "semgrep";
}

function formatSpawnFailure(tool, res, installHint) {
  if (res.error) {
    if (res.error.code === "ENOENT") {
      return `${tool} executable was not found (${installHint})`;
    }
    return `${tool} failed to start: ${res.error.message}`;
  }
  if (res.signal) {
    return `${tool} terminated by signal ${res.signal}`;
  }
  return `${tool} exited with code ${res.status}`;
}

export function runNpmAudits({
  repoRoot = REPO,
  dirs = NPM_AUDIT_DIRS,
  npmBin = findNpmExecutable(),
  spawn = spawnSync,
} = {}) {
  const results = [];
  for (const relDir of dirs) {
    const cwd = path.join(repoRoot, relDir);
    if (!fs.existsSync(path.join(cwd, "package-lock.json"))) {
      return {
        ok: false,
        error: `${relDir}/package-lock.json is missing`,
        results,
      };
    }
    console.log(`> [npm audit] ${relDir} (--audit-level=${NPM_AUDIT_LEVEL})`);
    const res = spawn(npmBin, ["audit", `--audit-level=${NPM_AUDIT_LEVEL}`], {
      cwd,
      stdio: "inherit",
      shell: false,
    });
    results.push({ dir: relDir, status: res.status ?? null, error: res.error ?? null });
    if (res.error || res.status !== 0) {
      return {
        ok: false,
        error: `npm audit failed in ${relDir}: ${formatSpawnFailure("npm", res, "install Node.js 22 / npm")}`,
        results,
      };
    }
  }
  return { ok: true, results };
}

export function runSemgrep({
  repoRoot = REPO,
  targets = [],
  sarifPath = "",
  semgrepBin = findSemgrepExecutable(),
  nodeBin = process.execPath,
  spawn = spawnSync,
} = {}) {
  const args = buildSemgrepArgs({ targets, sarifPath });
  const scope = targets.length > 0 ? `${targets.length} target(s)` : "full repository";
  console.log(`> [semgrep] scanning ${scope} (${SEMGREP_CONFIGS.join(", ")})`);
  const res = spawn(semgrepBin, args, {
    cwd: repoRoot,
    stdio: "inherit",
    shell: false,
  });
  if (sarifPath && fs.existsSync(path.resolve(repoRoot, sarifPath))) {
    const dropScript = path.join(repoRoot, "scripts/drop-suppressed-sarif.mjs");
    const dropRes = spawn(nodeBin, [dropScript, sarifPath], {
      cwd: repoRoot,
      stdio: "inherit",
      shell: false,
    });
    if ((dropRes.error || dropRes.status !== 0) && !res.error && res.status === 0) {
      return {
        ok: false,
        error: `SARIF post-processing failed: ${formatSpawnFailure("drop-suppressed-sarif.mjs", dropRes, "verify scripts/drop-suppressed-sarif.mjs")}`,
        status: dropRes.status ?? null,
      };
    }
  }
  if (res.error || res.status !== 0) {
    return {
      ok: false,
      error: `Semgrep failed: ${formatSpawnFailure("semgrep", res, "install semgrep (e.g. brew install semgrep or pip install semgrep)")}`,
      status: res.status ?? null,
    };
  }
  return { ok: true, status: 0 };
}

function printUsage() {
  console.log([
    "Usage: node scripts/check-security-local.mjs [options] [-- <path>...]",
    "",
    "Options:",
    "  --npm-audit-only   Run only npm audit (--audit-level=high) on CI-audited lockfiles.",
    "  --semgrep-only     Run only Semgrep with the exact CI ruleset and thresholds.",
    "  --changed          Limit Semgrep to files changed against --base (default: origin/main).",
    "  --base <ref>       Git base ref for --changed (default: origin/main).",
    "  --sarif <path>     Write Semgrep SARIF output and strip reviewed nosemgrep suppressions.",
    "  -h, --help         Show this help message.",
  ].join("\n"));
}

function main(argv) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    console.error(`check-security-local: ${err instanceof Error ? err.message : String(err)}`);
    return 2;
  }
  if (opts.help) {
    printUsage();
    return 0;
  }

  if (opts.runNpmAudit) {
    const audit = runNpmAudits({ repoRoot: REPO });
    if (!audit.ok) {
      console.error(`check-security-local: ${audit.error}`);
      return 1;
    }
  }

  if (opts.runSemgrep) {
    let targets = opts.targets;
    if (opts.changed) {
      try {
        targets = resolveChangedTargets({ repoRoot: REPO, baseRef: opts.baseRef });
      } catch (err) {
        console.error(`check-security-local: failed to resolve changed files against ${opts.baseRef}: ${err instanceof Error ? err.message : String(err)}`);
        return 1;
      }
      if (targets.length === 0) {
        console.log(`> [semgrep] no changed files against ${opts.baseRef}; skipping scan.`);
        console.log("Local security check passed.");
        return 0;
      }
    }
    const sg = runSemgrep({ repoRoot: REPO, targets, sarifPath: opts.sarifPath });
    if (!sg.ok) {
      console.error(`check-security-local: ${sg.error}`);
      return 1;
    }
  }

  console.log("Local security check passed.");
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
