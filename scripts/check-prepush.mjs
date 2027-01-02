#!/usr/bin/env node
/**
 * Local pre-push gate for merges into the main line (PD-1228).
 *
 * Runs the checks that caught integration failures before pushing, ordered so clean checkouts
 * compile the engine binary before Node suites that invoke it:
 * repository hygiene, Quick Look `--locked` metadata, `cargo fmt --all -- --check`,
 * `cargo build -p consorsoffice-app`, `cargo check --workspace`, the CI Clippy lint gate,
 * Node tests (bounded with `--test-concurrency=4`, optionally scoped with `--changed`),
 * the CI Semgrep ruleset (`--changed` by default, `--full-semgrep` for full scan),
 * and the WebKit HWP sort & CI regression steps.
 * Each step reuses the existing repository guard instead of carrying a second copy of its logic.
 *
 * Usage:
 *   node scripts/check-prepush.mjs [-h|--help] [--skip-hygiene] [--skip-node] [--skip-quicklook] [--skip-rust] [--skip-semgrep] [--skip-webkit] [--changed] [--full-semgrep] [--base <ref>] [--concurrency <n>]
 *
 * Optional one-time hook activation:
 *   git config core.hooksPath .githooks
 */

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildPushPlan } from "./ci-select-scope.mjs";
import { resolveGitExecutable } from "./git-utils.mjs";
import { listTestFiles, loadWeights } from "./shard-node-tests.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_CONCURRENCY = 4;
const nodeTests = fs
  .readdirSync(path.join(ROOT, "scripts"))
  .filter((name) => /^test-.*\.mjs$/.test(name))
  .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  .map((name) => path.join("scripts", name));

function detectChangedPaths(baseRef) {
  const git = resolveGitExecutable();
  const changed = new Set();
  const runGit = (args) => {
    try {
      const raw = execFileSync(git, args, {
        cwd: ROOT,
        encoding: "utf8",
        maxBuffer: 8 * 1024 * 1024,
        stdio: ["ignore", "pipe", "ignore"],
      });
      for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (trimmed) changed.add(trimmed);
      }
    } catch {
      // Fail open when baseRef is missing.
    }
  };
  runGit(["diff", "--name-only", `${baseRef}...HEAD`]);
  runGit(["diff", "--name-only"]);
  runGit(["diff", "--name-only", "--cached"]);
  runGit(["ls-files", "--others", "--exclude-standard"]);
  return [...changed].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export function buildSteps(
  {
    skipHygiene = false,
    skipNode = false,
    skipQuicklook = false,
    skipRust = false,
    skipSemgrep = false,
    skipWebkit = false,
    changed = false,
    fullSemgrep = false,
    baseRef = "origin/main",
    concurrency = DEFAULT_CONCURRENCY,
  } = {},
  { changedPaths = null } = {},
) {
  const cargo = process.env.CARGO || "cargo";
  const steps = [];
  if (!skipHygiene) steps.push({ name: "repo hygiene", command: process.execPath, args: ["scripts/check-repo-hygiene.mjs"] });
  if (!skipQuicklook) {
    steps.push({
      name: "Quick Look locked metadata",
      command: cargo,
      args: ["metadata", "--format-version", "1", "--locked", "--manifest-path", "apps/quicklook/rust/Cargo.toml"],
      stdio: ["ignore", "ignore", "inherit"],
    });
  }
  if (!skipRust) {
    steps.push({ name: "Rust fmt", command: cargo, args: ["fmt", "--all", "--", "--check"] });
    steps.push({ name: "Rust build engine", command: cargo, args: ["build", "-p", "consorsoffice-app"] });
    steps.push({ name: "Rust check", command: cargo, args: ["check", "--workspace"] });
    steps.push({
      name: "Rust clippy",
      command: cargo,
      args: ["clippy", "--workspace", "--exclude", "consorsoffice-desktop", "--all-targets", "--", "-D", "warnings"],
    });
  }
  if (!skipNode) {
    let selectedTests = nodeTests;
    if (changed) {
      const paths = changedPaths ?? detectChangedPaths(baseRef);
      const plan = buildPushPlan({ changedPaths: paths, allTestNames: listTestFiles(), weights: loadWeights() });
      selectedTests = plan.selectedTests.map((name) => path.join("scripts", name));
    }
    steps.push({
      name: "Node tests",
      command: process.execPath,
      args: ["--test", `--test-concurrency=${concurrency}`, ...selectedTests],
    });
  }
  if (!skipSemgrep) {
    const semgrepArgs = ["scripts/check-security-local.mjs", "--semgrep-only"];
    if (!fullSemgrep) {
      semgrepArgs.push("--changed");
      if (baseRef && baseRef !== "origin/main") semgrepArgs.push("--base", baseRef);
    }
    steps.push({
      name: "Semgrep",
      command: process.execPath,
      args: semgrepArgs,
    });
  }
  if (!skipWebkit) {
    steps.push({
      name: "WebKit HWP sort",
      command: process.execPath,
      args: ["scripts/webkit-dom/run.mjs"],
      env: { ...process.env, EO_ONLY: "hwp-sort" },
    });
    steps.push({
      name: "WebKit CI regression",
      command: process.execPath,
      args: ["scripts/webkit-dom/run.mjs"],
      env: { ...process.env, EO_ONLY: "prepush" },
    });
  }
  return steps;
}

export function parseArgs(argv) {
  const opts = {
    skipHygiene: false,
    skipNode: false,
    skipQuicklook: false,
    skipRust: false,
    skipSemgrep: false,
    skipWebkit: false,
    changed: false,
    fullSemgrep: false,
    baseRef: "origin/main",
    concurrency: DEFAULT_CONCURRENCY,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") opts.help = true;
    else if (arg === "--skip-hygiene") opts.skipHygiene = true;
    else if (arg === "--skip-node") opts.skipNode = true;
    else if (arg === "--skip-quicklook") opts.skipQuicklook = true;
    else if (arg === "--skip-rust") opts.skipRust = true;
    else if (arg === "--skip-semgrep") opts.skipSemgrep = true;
    else if (arg === "--skip-webkit") opts.skipWebkit = true;
    else if (arg === "--changed") opts.changed = true;
    else if (arg === "--full-semgrep") opts.fullSemgrep = true;
    else if (arg === "--base") {
      const val = argv[++i];
      if (!val || val.startsWith("-")) throw new Error("--base requires a git ref");
      opts.baseRef = val;
    } else if (arg === "--concurrency") {
      const raw = argv[++i];
      const value = Number(raw);
      if (!Number.isInteger(value) || value < 1 || value > 64) {
        throw new Error(`--concurrency requires an integer in 1..64 (got ${raw ?? ""})`);
      }
      opts.concurrency = value;
    } else throw new Error(`unknown option: ${arg}`);
  }
  return opts;
}

const USAGE =
  "Usage: node scripts/check-prepush.mjs [-h|--help] [--skip-hygiene] [--skip-node] [--skip-quicklook] [--skip-rust] [--skip-semgrep] [--skip-webkit] [--changed] [--full-semgrep] [--base <ref>] [--concurrency <n>]";

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`pre-push: ${err instanceof Error ? err.message : String(err)}`);
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  if (opts.help) {
    console.log(USAGE);
    return;
  }
  const steps = buildSteps(opts);
  for (const step of steps) {
    console.log(`\n> pre-push: ${step.name} (${step.command} ${step.args.slice(0, 2).join(" ")}${step.args.length > 2 ? " …" : ""})`);
    const result = spawnSync(step.command, step.args, {
      cwd: ROOT,
      stdio: step.stdio ?? "inherit",
      env: step.env ?? process.env,
    });
    if (result.error) {
      console.error(`pre-push: ${step.name} failed to start: ${result.error.message}`);
      process.exit(1);
    }
    if (result.status !== 0) {
      console.error(`\npre-push: ${step.name} failed (exit ${result.status ?? "signal"})`);
      process.exit(result.status ?? 1);
    }
  }
  console.log(`\npre-push gate passed (${steps.map((step) => step.name).join(", ")}).`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
