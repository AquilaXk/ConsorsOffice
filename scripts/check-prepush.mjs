#!/usr/bin/env node
/**
 * Local pre-push gate for merges into the main line.
 *
 * Runs the checks that caught the integration failures before pushing:
 * repository hygiene, the complete Node test suite, the Quick Look `--locked` metadata check,
 * `cargo check --workspace`, the CI Clippy lint gate, the CI Semgrep ruleset, the WebKit HWP
 * sort step that guards section/column definition paragraphs, and the WebKit regression steps
 * that caught the chart dialog, Pages shortcut, source manager, and right-docked pane failures.
 * Each step reuses the existing repository guard instead of carrying a second copy of its logic.
 *
 * Usage:
 *   node scripts/check-prepush.mjs [-h|--help] [--skip-hygiene] [--skip-node] [--skip-quicklook] [--skip-rust] [--skip-semgrep] [--skip-webkit]
 *
 * Optional one-time hook activation:
 *   git config core.hooksPath .githooks
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const nodeTests = fs
  .readdirSync(path.join(ROOT, "scripts"))
  .filter((name) => /^test-.*\.mjs$/.test(name))
  .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  .map((name) => path.join("scripts", name));

export function buildSteps({ skipHygiene = false, skipNode = false, skipQuicklook = false, skipRust = false, skipSemgrep = false, skipWebkit = false } = {}) {
  const steps = [];
  if (!skipHygiene) steps.push({ name: "repo hygiene", command: process.execPath, args: ["scripts/check-repo-hygiene.mjs"] });
  if (!skipNode) steps.push({ name: "Node tests", command: process.execPath, args: ["--test", ...nodeTests] });
  if (!skipQuicklook) {
    steps.push({
      name: "Quick Look locked metadata",
      command: process.env.CARGO || "cargo",
      args: ["metadata", "--format-version", "1", "--locked", "--manifest-path", "apps/quicklook/rust/Cargo.toml"],
      stdio: ["ignore", "ignore", "inherit"],
    });
  }
  if (!skipRust) {
    steps.push({ name: "Rust check", command: process.env.CARGO || "cargo", args: ["check", "--workspace"] });
    steps.push({
      name: "Rust clippy",
      command: process.env.CARGO || "cargo",
      args: ["clippy", "--workspace", "--exclude", "consorsoffice-desktop", "--all-targets", "--", "-D", "warnings"],
    });
  }
  if (!skipSemgrep) {
    steps.push({
      name: "Semgrep",
      command: process.execPath,
      args: ["scripts/check-security-local.mjs", "--semgrep-only"],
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
  const opts = { skipHygiene: false, skipNode: false, skipQuicklook: false, skipRust: false, skipSemgrep: false, skipWebkit: false, help: false };
  for (const arg of argv) {
    if (arg === "-h" || arg === "--help") opts.help = true;
    else if (arg === "--skip-hygiene") opts.skipHygiene = true;
    else if (arg === "--skip-node") opts.skipNode = true;
    else if (arg === "--skip-quicklook") opts.skipQuicklook = true;
    else if (arg === "--skip-rust") opts.skipRust = true;
    else if (arg === "--skip-semgrep") opts.skipSemgrep = true;
    else if (arg === "--skip-webkit") opts.skipWebkit = true;
    else throw new Error(`unknown option: ${arg}`);
  }
  return opts;
}

const USAGE = "Usage: node scripts/check-prepush.mjs [-h|--help] [--skip-hygiene] [--skip-node] [--skip-quicklook] [--skip-rust] [--skip-semgrep] [--skip-webkit]";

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
