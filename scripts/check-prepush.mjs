#!/usr/bin/env node
/**
 * Local pre-push gate for merges into the main line.
 *
 * Runs the checks that caught the 2026-12-23 integration failure before pushing:
 * repository hygiene, the complete Node test suite, `cargo check --workspace`, and the CI Semgrep ruleset.
 * Each step reuses the existing repository guard instead of carrying a second copy of its logic.
 *
 * Usage:
 *   node scripts/check-prepush.mjs [--skip-hygiene] [--skip-node] [--skip-rust] [--skip-semgrep]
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

export function buildSteps({ skipHygiene = false, skipNode = false, skipRust = false, skipSemgrep = false } = {}) {
  const steps = [];
  if (!skipHygiene) steps.push({ name: "repo hygiene", command: process.execPath, args: ["scripts/check-repo-hygiene.mjs"] });
  if (!skipNode) steps.push({ name: "Node tests", command: process.execPath, args: ["--test", ...nodeTests] });
  if (!skipRust) steps.push({ name: "Rust check", command: process.env.CARGO || "cargo", args: ["check", "--workspace"] });
  if (!skipSemgrep) {
    steps.push({
      name: "Semgrep",
      command: process.execPath,
      args: ["scripts/check-security-local.mjs", "--semgrep-only"],
    });
  }
  return steps;
}

export function parseArgs(argv) {
  const opts = { skipHygiene: false, skipNode: false, skipRust: false, skipSemgrep: false, help: false };
  for (const arg of argv) {
    if (arg === "-h" || arg === "--help") opts.help = true;
    else if (arg === "--skip-hygiene") opts.skipHygiene = true;
    else if (arg === "--skip-node") opts.skipNode = true;
    else if (arg === "--skip-rust") opts.skipRust = true;
    else if (arg === "--skip-semgrep") opts.skipSemgrep = true;
    else throw new Error(`unknown option: ${arg}`);
  }
  return opts;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log("Usage: node scripts/check-prepush.mjs [--skip-hygiene] [--skip-node] [--skip-rust] [--skip-semgrep]");
    return;
  }
  const steps = buildSteps(opts);
  for (const step of steps) {
    console.log(`\n> pre-push: ${step.name} (${step.command} ${step.args.slice(0, 2).join(" ")}${step.args.length > 2 ? " …" : ""})`);
    const result = spawnSync(step.command, step.args, { cwd: ROOT, stdio: "inherit" });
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
