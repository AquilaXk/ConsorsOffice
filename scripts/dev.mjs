#!/usr/bin/env node
/**
 * One-command developer bootstrap, run, and verification entry point for ConsorsOffice (PD-1228).
 *
 * Keeps clean-checkout setup, desktop launch, and fast local verification behind one cross-platform
 * command (`npm run setup`, `npm run check`, `npm run dev`, or `node scripts/dev.mjs <command>`).
 *
 * Usage:
 *   node scripts/dev.mjs [-h|--help] <setup|run|serve|check|test-fast|test-ui|test-node|selftest> [--with-webkit] [--skip-engine] [--skip-rust] [--port <port>] [--base <ref>] [--concurrency <n>] [--dry-run]
 */

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildPushPlan, GUARD_TESTS } from "./ci-select-scope.mjs";
import { resolveGitExecutable } from "./git-utils.mjs";
import { listTestFiles, loadWeights } from "./shard-node-tests.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_CONCURRENCY = 4;
const DEFAULT_SERVE_PORT = 8787;

export const COMMANDS = ["setup", "run", "serve", "check", "test-fast", "test-ui", "test-node", "selftest"];
export const UI_GUARD_TESTS = [
  "scripts/test-design-guard.mjs",
  "scripts/test-webui-theme.mjs",
  "scripts/test-webui-no-explanations.mjs",
  "scripts/test-slop-wording-guard.mjs",
  "scripts/test-webui-footer-order.mjs",
];

const USAGE =
  "Usage: node scripts/dev.mjs [-h|--help] <setup|run|serve|check|test-fast|test-ui|test-node|selftest> [--with-webkit] [--skip-engine] [--skip-rust] [--port <port>] [--base <ref>] [--concurrency <n>] [--dry-run]";

function cargoBin() {
  return process.env.CARGO || "cargo";
}

function readTrimmed(root, rel) {
  return fs.readFileSync(path.join(root, rel), "utf8").trim();
}

export function readPinnedVersions(root = ROOT) {
  const rust = readTrimmed(root, ".github/rust-toolchain-version");
  const nodeMajor = Number(readTrimmed(root, ".nvmrc").split(".")[0]);
  const ciText = fs.readFileSync(path.join(root, ".github/workflows/ci.yml"), "utf8");
  const playwright = /PLAYWRIGHT_VERSION:\s*["']?([0-9]+\.[0-9]+\.[0-9]+)["']?/.exec(ciText)?.[1] ?? "1.56.1";
  return { rust, nodeMajor, playwright };
}

export function hasHwpStudioBundle(root = ROOT) {
  const dir = path.join(root, "crates/consorsoffice-app/ui/hwp-studio");
  return fs.existsSync(path.join(dir, "index.html")) && fs.existsSync(path.join(dir, "asset-manifest.json"));
}

export function parseArgs(argv) {
  const opts = {
    command: "",
    withWebkit: false,
    skipEngine: false,
    skipRust: false,
    port: DEFAULT_SERVE_PORT,
    baseRef: "origin/main",
    concurrency: DEFAULT_CONCURRENCY,
    dryRun: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      opts.help = true;
    } else if (arg === "--with-webkit") {
      opts.withWebkit = true;
    } else if (arg === "--skip-engine") {
      opts.skipEngine = true;
    } else if (arg === "--skip-rust") {
      opts.skipRust = true;
    } else if (arg === "--dry-run") {
      opts.dryRun = true;
    } else if (arg === "--port") {
      const raw = argv[++i];
      const port = Number(raw);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error(`--port requires an integer in 1..65535 (got ${raw ?? ""})`);
      }
      opts.port = port;
    } else if (arg === "--base") {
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
    } else if (arg.startsWith("-")) {
      throw new Error(`unknown option: ${arg}`);
    } else if (!opts.command) {
      if (!COMMANDS.includes(arg)) {
        throw new Error(`unknown command: ${arg} (expected one of ${COMMANDS.join(", ")})`);
      }
      opts.command = arg;
    } else {
      throw new Error(`unexpected extra argument: ${arg}`);
    }
  }
  if (!opts.help && !opts.command) {
    throw new Error(`missing command (expected one of ${COMMANDS.join(", ")})`);
  }
  return opts;
}

function detectChangedPaths(root, baseRef) {
  const git = resolveGitExecutable();
  const changed = new Set();
  const runGit = (args) => {
    try {
      const raw = execFileSync(git, args, {
        cwd: root,
        encoding: "utf8",
        maxBuffer: 8 * 1024 * 1024,
        stdio: ["ignore", "pipe", "ignore"],
      });
      for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (trimmed) changed.add(trimmed);
      }
    } catch {
      // Fall back to fail-open if git baseRef does not resolve.
    }
  };
  runGit(["diff", "--name-only", `${baseRef}...HEAD`]);
  runGit(["diff", "--name-only"]);
  runGit(["diff", "--name-only", "--cached"]);
  runGit(["ls-files", "--others", "--exclude-standard"]);
  return [...changed].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export function buildPlan(opts, { root = ROOT, bundlePresent = hasHwpStudioBundle(root), changedPaths = null } = {}) {
  const cargo = cargoBin();
  const pins = readPinnedVersions(root);
  const steps = [];

  if (opts.command === "setup") {
    steps.push({ name: "verify toolchains", kind: "verify-toolchains", pins });
    steps.push({ name: "build hwp-studio bundle", command: process.execPath, args: ["scripts/build-hwp-studio.mjs"] });
    if (!opts.skipEngine) {
      steps.push({ name: "build engine binary", command: cargo, args: ["build", "--locked", "-p", "consorsoffice-app"] });
    }
    if (opts.withWebkit) {
      const npmBin = process.platform === "win32" ? "npm.cmd" : "npm";
      steps.push({
        name: "install playwright-core",
        command: npmBin,
        args: [
          "install",
          "--prefix",
          ".scratch/pw",
          "--no-save",
          "--no-audit",
          "--no-fund",
          "--ignore-scripts",
          `playwright-core@${pins.playwright}`,
        ],
        ensureDir: path.join(root, ".scratch/pw"),
      });
      steps.push({
        name: "install WebKit browser",
        command: process.execPath,
        args: [".scratch/pw/node_modules/playwright-core/cli.js", "install", "webkit"],
      });
    }
    return steps;
  }

  if (opts.command === "run") {
    if (!bundlePresent) {
      steps.push({ name: "build hwp-studio bundle", command: process.execPath, args: ["scripts/build-hwp-studio.mjs"] });
    }
    steps.push({ name: "run desktop shell", command: cargo, args: ["run", "-p", "consorsoffice-desktop"] });
    return steps;
  }

  if (opts.command === "serve") {
    if (!bundlePresent) {
      steps.push({ name: "build hwp-studio bundle", command: process.execPath, args: ["scripts/build-hwp-studio.mjs"] });
    }
    steps.push({
      name: "serve local WebUI",
      command: cargo,
      args: ["run", "-p", "consorsoffice-app", "--", "--serve", String(opts.port)],
    });
    return steps;
  }

  if (opts.command === "check") {
    steps.push({ name: "verify toolchains", kind: "verify-toolchains", pins });
    if (!bundlePresent) {
      steps.push({ name: "build hwp-studio bundle", command: process.execPath, args: ["scripts/build-hwp-studio.mjs"] });
    }
    steps.push({ name: "repo hygiene", command: process.execPath, args: ["scripts/check-repo-hygiene.mjs"] });
    if (!opts.skipRust) {
      steps.push({ name: "Rust fmt", command: cargo, args: ["fmt", "--all", "--", "--check"] });
      steps.push({ name: "build engine binary", command: cargo, args: ["build", "--locked", "-p", "consorsoffice-app"] });
      steps.push({
        name: "Rust clippy",
        command: cargo,
        args: ["clippy", "--workspace", "--exclude", "consorsoffice-desktop", "--all-targets", "--", "-D", "warnings"],
      });
      steps.push({
        name: "Rust unit tests",
        command: cargo,
        args: ["test", "--workspace", "--exclude", "consorsoffice-desktop", "--lib"],
      });
    }
    steps.push({
      name: "Node guard tests",
      command: process.execPath,
      args: ["--test", `--test-concurrency=${opts.concurrency}`, ...GUARD_TESTS.map((name) => `scripts/${name}`)],
    });
    return steps;
  }

  if (opts.command === "test-ui") {
    steps.push({
      name: "UI core guards",
      command: process.execPath,
      args: ["--test", `--test-concurrency=${opts.concurrency}`, ...UI_GUARD_TESTS],
    });
    return steps;
  }

  if (opts.command === "test-fast") {
    const paths = changedPaths ?? detectChangedPaths(root, opts.baseRef);
    const plan = buildPushPlan({ changedPaths: paths, allTestNames: listTestFiles(), weights: loadWeights() });
    steps.push({
      name: `Node scoped tests (${plan.selectedTests.length} files, ${plan.classification.reason})`,
      command: process.execPath,
      args: ["--test", `--test-concurrency=${opts.concurrency}`, ...plan.selectedTests.map((name) => `scripts/${name}`)],
    });
    if (!opts.skipRust) {
      steps.push({
        name: "Rust unit tests",
        command: cargo,
        args: ["test", "--workspace", "--exclude", "consorsoffice-desktop", "--lib"],
      });
    }
    return steps;
  }

  if (opts.command === "test-node") {
    const allTests = listTestFiles().map((name) => `scripts/${name}`);
    steps.push({
      name: `Node all tests (${allTests.length} files)`,
      command: process.execPath,
      args: ["--test", `--test-concurrency=${opts.concurrency}`, ...allTests],
    });
    return steps;
  }

  if (opts.command === "selftest") {
    steps.push({
      name: "Rust self-test",
      command: cargo,
      args: ["run", "--locked", "-p", "consorsoffice-app", "--", "--self-test"],
    });
    return steps;
  }

  throw new Error(`unsupported command: ${opts.command}`);
}

function verifyToolchains(pins) {
  const actualNodeMajor = Number(process.versions.node.split(".")[0]);
  if (!Number.isFinite(actualNodeMajor) || actualNodeMajor < pins.nodeMajor) {
    console.error(`dev: Node.js ${process.versions.node} is below .nvmrc ${pins.nodeMajor}.`);
    process.exit(1);
  }
  const cargo = cargoBin();
  const res = spawnSync(cargo, ["--version"], { cwd: ROOT, encoding: "utf8" });
  if (res.error || res.status !== 0) {
    console.error(`dev: cargo is unavailable (${res.error?.message ?? res.stderr?.trim() ?? "exit " + res.status}).`);
    console.error(`dev: install rustup and Rust ${pins.rust}: rustup toolchain install ${pins.rust} --profile minimal --component clippy,rustfmt`);
    process.exit(1);
  }
  const rustc = cargo === "cargo" ? "rustc" : path.join(path.dirname(cargo), process.platform === "win32" ? "rustc.exe" : "rustc");
  const rustcRes = spawnSync(rustc, ["--version"], { cwd: ROOT, encoding: "utf8" });
  if (rustcRes.error || rustcRes.status !== 0) {
    console.error(`dev: rustc is unavailable (${rustcRes.error?.message ?? rustcRes.stderr?.trim() ?? "exit " + rustcRes.status}).`);
    process.exit(1);
  }
  const actualRust = /rustc\s+(\d+\.\d+\.\d+)/.exec(rustcRes.stdout)?.[1] ?? "";
  if (actualRust !== pins.rust) {
    console.error(`dev: rustc ${actualRust || rustcRes.stdout.trim()} does not match pinned rust-toolchain.toml / .github/rust-toolchain-version (${pins.rust}).`);
    console.error(`dev: install or activate via rustup: rustup toolchain install ${pins.rust} --profile minimal --component clippy,rustfmt`);
    process.exit(1);
  }
  console.log(`toolchains ok: node ${process.versions.node}, rustc ${actualRust}`);
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`dev: ${err instanceof Error ? err.message : String(err)}`);
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  if (opts.help) {
    console.log(USAGE);
    return;
  }
  const steps = buildPlan(opts);
  if (opts.dryRun) {
    for (const step of steps) {
      if (step.kind === "verify-toolchains") {
        console.log(`[dry-run] ${step.name} (node >= ${step.pins.nodeMajor}, rustc == ${step.pins.rust})`);
      } else {
        console.log(`[dry-run] ${step.name}: ${step.command} ${step.args.slice(0, 4).join(" ")}${step.args.length > 4 ? " …" : ""}`);
      }
    }
    return;
  }
  for (const step of steps) {
    if (step.kind === "verify-toolchains") {
      console.log(`\n> dev: ${step.name}`);
      verifyToolchains(step.pins);
      continue;
    }
    if (step.ensureDir) fs.mkdirSync(step.ensureDir, { recursive: true });
    console.log(`\n> dev: ${step.name} (${step.command} ${step.args.slice(0, 3).join(" ")}${step.args.length > 3 ? " …" : ""})`);
    const result = spawnSync(step.command, step.args, { cwd: ROOT, stdio: "inherit" });
    if (result.error) {
      console.error(`dev: ${step.name} failed to start: ${result.error.message}`);
      process.exit(1);
    }
    if (result.status !== 0) {
      console.error(`\ndev: ${step.name} failed (exit ${result.status ?? "signal"})`);
      process.exit(result.status ?? 1);
    }
  }
  console.log(`\ndev: ${opts.command} completed (${steps.map((s) => s.name).join(" -> ")}).`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
