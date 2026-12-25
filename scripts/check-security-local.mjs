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
export const NPM_AUDIT_DIRS = ["apps/hwp-studio", "scripts/tauri-cli", "docs-site"];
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

function matchGlobSegment(pattern, text) {
  let pi = 0;
  let ti = 0;
  let starPi = -1;
  let starTi = 0;
  while (ti < text.length) {
    if (pi < pattern.length && (pattern[pi] === "?" || pattern[pi] === text[ti])) {
      pi += 1;
      ti += 1;
    } else if (pi < pattern.length && pattern[pi] === "*") {
      starPi = pi;
      starTi = ti;
      pi += 1;
    } else if (starPi !== -1) {
      pi = starPi + 1;
      starTi += 1;
      ti = starTi;
    } else {
      return false;
    }
  }
  while (pi < pattern.length && pattern[pi] === "*") pi += 1;
  return pi === pattern.length;
}

function matchGlobSegments(patSegs, pathSegs) {
  let pi = 0;
  let ti = 0;
  let starPi = -1;
  let starTi = 0;
  while (ti < pathSegs.length) {
    if (pi < patSegs.length && patSegs[pi] === "**") {
      starPi = pi;
      starTi = ti;
      pi += 1;
    } else if (pi < patSegs.length && matchGlobSegment(patSegs[pi], pathSegs[ti])) {
      pi += 1;
      ti += 1;
    } else if (starPi !== -1) {
      pi = starPi + 1;
      starTi += 1;
      ti = starTi;
    } else {
      return false;
    }
  }
  while (pi < patSegs.length && patSegs[pi] === "**") pi += 1;
  return pi === patSegs.length;
}

export function parseSemgrepIgnore(content) {
  const rules = [];
  for (const rawLine of String(content || "").split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const negated = trimmed.startsWith("!");
    let pattern = negated ? trimmed.slice(1) : trimmed;
    if (!pattern) continue;
    const dirOnly = pattern.endsWith("/");
    if (dirOnly) pattern = pattern.replace(/\/+$/, "");
    const anchored = pattern.startsWith("/") || pattern.includes("/");
    if (pattern.startsWith("/")) pattern = pattern.replace(/^\/+/, "");
    const segments = pattern.split("/").filter(Boolean);
    if (segments.length === 0) continue;
    rules.push({ negated, dirOnly, anchored, segments });
  }
  return rules;
}

function ruleMatchesFile(rule, fileSegments) {
  const maxLen = rule.dirOnly ? fileSegments.length - 1 : fileSegments.length;
  if (maxLen <= 0) return false;
  if (rule.anchored) {
    for (let len = 1; len <= maxLen; len += 1) {
      if (matchGlobSegments(rule.segments, fileSegments.slice(0, len))) return true;
    }
    return false;
  }
  const pat = rule.segments[0];
  for (let i = 0; i < maxLen; i += 1) {
    if (matchGlobSegment(pat, fileSegments[i])) return true;
  }
  return false;
}

export function isSemgrepIgnored(relPath, rules) {
  if (!Array.isArray(rules) || rules.length === 0) return false;
  const normalized = String(relPath || "").replaceAll("\\", "/").replace(/^\.\//, "").replace(/^\/+/, "");
  const segments = normalized.split("/").filter(Boolean);
  if (segments.length === 0) return false;
  let ignored = false;
  for (const rule of rules) {
    if (ruleMatchesFile(rule, segments)) {
      ignored = !rule.negated;
    }
  }
  return ignored;
}

export function loadSemgrepIgnoreRules(repoRoot = REPO) {
  const ignorePath = path.join(repoRoot, ".semgrepignore");
  if (!fs.existsSync(ignorePath)) return [];
  return parseSemgrepIgnore(fs.readFileSync(ignorePath, "utf8"));
}

/**
 * Resolves caller-provided explicit targets and `--sarif` path against `callerCwd` so
 * running this script from a subdirectory behaves identically to running from the repo root.
 */
export function resolveCallerPaths({
  targets = [],
  sarifPath = "",
  callerCwd = process.cwd(),
  repoRoot = REPO,
} = {}) {
  const resolvedRoot = path.resolve(repoRoot);
  const rootPrefix = `${resolvedRoot}${path.sep}`;
  const resolvedTargets = targets.map((raw) => {
    const abs = path.resolve(callerCwd, raw);
    if (abs === resolvedRoot) return ".";
    if (abs.startsWith(rootPrefix)) {
      return path.relative(resolvedRoot, abs).replaceAll("\\", "/");
    }
    return abs;
  });
  const resolvedSarif = sarifPath ? path.resolve(callerCwd, sarifPath) : "";
  return { targets: resolvedTargets, sarifPath: resolvedSarif };
}

/**
 * Returns sorted repo-relative paths of existing non-ignored files changed since the merge-base
 * with `baseRef` plus untracked non-ignored files. Fails closed if `baseRef` does not resolve.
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
  const mergeBase = String(runGit(git, ["merge-base", baseRef, "HEAD"], gitOpts)).trim();
  const diffBase = mergeBase || baseRef;
  const trackedDiff = runGit(
    git,
    ["-c", "core.quotepath=false", "diff", "--name-only", "--diff-filter=ACMR", "-z", diffBase],
    gitOpts,
  );
  const untracked = runGit(
    git,
    ["-c", "core.quotepath=false", "ls-files", "--others", "--exclude-standard", "-z"],
    gitOpts,
  );
  const ignoreRules = loadSemgrepIgnoreRules(repoRoot);
  const unique = new Set([...splitNullOrLines(trackedDiff), ...splitNullOrLines(untracked)]);
  const resolvedRoot = path.resolve(repoRoot);
  const rootPrefix = `${resolvedRoot}${path.sep}`;
  const existing = [];
  for (const rel of unique) {
    if (isSemgrepIgnored(rel, ignoreRules)) continue;
    const full = path.resolve(resolvedRoot, rel);
    if (!full.startsWith(rootPrefix)) continue;
    try {
      if (fs.statSync(full).isFile()) existing.push(rel);
    } catch {
      // deleted or unreadable entry
    }
  }
  return existing.sort(compareCodeUnits);
}

function isRegularExecutableFile(filePath) {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    if (process.platform === "win32") return true;
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function resolveNpmCommand({
  nodeBin = process.execPath,
  env = process.env,
  platform = process.platform,
  existsSync = fs.existsSync,
} = {}) {
  const nodeDir = path.dirname(nodeBin);
  const cliCandidates = [
    env.npm_execpath && path.extname(env.npm_execpath) === ".js" ? env.npm_execpath : null,
    path.join(nodeDir, "node_modules/npm/bin/npm-cli.js"),
    path.join(nodeDir, "../lib/node_modules/npm/bin/npm-cli.js"),
  ].filter(Boolean);
  for (const candidate of cliCandidates) {
    if (path.isAbsolute(candidate) && existsSync(candidate)) {
      return { command: nodeBin, prefixArgs: [candidate] };
    }
  }
  if (platform !== "win32") {
    const siblingNpm = path.join(nodeDir, "npm");
    if (path.isAbsolute(siblingNpm) && existsSync(siblingNpm)) {
      return { command: siblingNpm, prefixArgs: [] };
    }
  }
  return { command: "npm", prefixArgs: [] };
}

export function findSemgrepExecutable({
  env = process.env,
  platform = process.platform,
  existsSync = fs.existsSync,
  isExecutableFile = isRegularExecutableFile,
} = {}) {
  const envBin = String(env.SEMGREP_BIN || "").trim();
  if (envBin) return envBin;

  const exeName = platform === "win32" ? "semgrep.exe" : "semgrep";
  const pathDirs = String(env.PATH || "").split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    const candidate = path.join(dir, exeName);
    if (isExecutableFile(candidate)) return candidate;
  }

  const fallback = platform === "win32" ? [] : ["/opt/homebrew/bin/semgrep", "/usr/local/bin/semgrep"];
  for (const candidate of fallback) {
    if (existsSync(candidate)) return candidate;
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
  npmBin = "",
  npmCommand = npmBin ? { command: npmBin, prefixArgs: [] } : resolveNpmCommand(),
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
    const res = spawn(npmCommand.command, [...npmCommand.prefixArgs, "audit", `--audit-level=${NPM_AUDIT_LEVEL}`], {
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
  const resolvedSarif = sarifPath ? path.resolve(repoRoot, sarifPath) : "";
  if (!res.error && resolvedSarif && fs.existsSync(resolvedSarif)) {
    const dropScript = path.join(repoRoot, "scripts/drop-suppressed-sarif.mjs");
    const dropRes = spawn(nodeBin, [dropScript, sarifPath], {
      cwd: repoRoot,
      stdio: "inherit",
      shell: false,
    });
    if ((dropRes.error || dropRes.status !== 0) && res.status === 0) {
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
    "  --changed          Limit Semgrep to non-ignored files changed since merge-base with --base.",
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
    const resolvedCaller = resolveCallerPaths({
      targets: opts.targets,
      sarifPath: opts.sarifPath,
      callerCwd: process.cwd(),
      repoRoot: REPO,
    });
    let targets = resolvedCaller.targets;
    if (opts.changed) {
      try {
        targets = resolveChangedTargets({ repoRoot: REPO, baseRef: opts.baseRef });
      } catch (err) {
        console.error(`check-security-local: failed to resolve changed files against ${opts.baseRef}: ${err instanceof Error ? err.message : String(err)}`);
        return 1;
      }
      if (targets.length === 0) {
        console.log(`> [semgrep] no scannable changed files against ${opts.baseRef}; skipping scan.`);
        console.log("Local security check passed.");
        return 0;
      }
    }
    const sg = runSemgrep({ repoRoot: REPO, targets, sarifPath: resolvedCaller.sarifPath });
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
