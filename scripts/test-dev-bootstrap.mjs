import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildPlan, COMMANDS, parseArgs, readPinnedVersions, UI_GUARD_TESTS } from "./dev.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("root package.json exposes one-command bootstrap and verification scripts backed by scripts/dev.mjs", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO, "package.json"), "utf8"));
  assert.equal(pkg.private, true);
  assert.equal(pkg.type, undefined, "root package.json must not force ESM mode on classic browser/CJS .js files");
  for (const name of ["setup", "bootstrap", "dev", "serve", "check", "hygiene", "prepush", "test:fast", "test:ui", "test:node", "selftest"]) {
    assert.equal(typeof pkg.scripts?.[name], "string", `package.json defines script ${name}`);
    assert.match(pkg.scripts[name], /^node scripts\/[a-z0-9-]+\.mjs\b/, `script ${name} delegates to a tracked node script`);
  }
});

test("dev.mjs parseArgs validates commands, flags, and rejects unknown options", () => {
  for (const cmd of COMMANDS) {
    const opts = parseArgs([cmd]);
    assert.equal(opts.command, cmd);
    assert.equal(opts.concurrency, 4);
  }
  assert.equal(parseArgs(["--help"]).help, true);
  assert.equal(parseArgs(["-h"]).help, true);
  assert.equal(parseArgs(["setup", "--with-webkit", "--skip-engine", "--dry-run"]).withWebkit, true);
  assert.equal(parseArgs(["serve", "--port", "9090"]).port, 9090);
  assert.equal(parseArgs(["test-node", "--concurrency", "2"]).concurrency, 2);
  assert.throws(() => parseArgs([]), /missing command/);
  assert.throws(() => parseArgs(["unknown"]), /unknown command/);
  assert.throws(() => parseArgs(["setup", "--bogus"]), /unknown option/);
  assert.throws(() => parseArgs(["serve", "--port", "0"]), /--port requires/);
  assert.throws(() => parseArgs(["test-node", "--concurrency", "0"]), /--concurrency requires/);
});

test("dev.mjs clean-checkout setup and check plans build hwp-studio before Rust and tests", () => {
  const pins = readPinnedVersions(REPO);
  assert.match(pins.rust, /^\d+\.\d+\.\d+$/);
  assert.ok(pins.nodeMajor >= 22);
  assert.match(pins.playwright, /^\d+\.\d+\.\d+$/);

  const setupSteps = buildPlan(parseArgs(["setup"]), { root: REPO, bundlePresent: false });
  assert.deepEqual(
    setupSteps.map((s) => s.name),
    ["verify toolchains", "build hwp-studio bundle", "build engine binary"],
  );

  const setupWebkit = buildPlan(parseArgs(["setup", "--with-webkit"]), { root: REPO, bundlePresent: false });
  assert.deepEqual(
    setupWebkit.map((s) => s.name),
    ["verify toolchains", "build hwp-studio bundle", "build engine binary", "install playwright-core", "install WebKit browser"],
  );

  const checkClean = buildPlan(parseArgs(["check"]), { root: REPO, bundlePresent: false });
  assert.deepEqual(
    checkClean.map((s) => s.name),
    ["verify toolchains", "build hwp-studio bundle", "repo hygiene", "Rust fmt", "build engine binary", "Rust clippy", "Rust unit tests", "Node guard tests"],
  );

  const runClean = buildPlan(parseArgs(["run"]), { root: REPO, bundlePresent: false });
  assert.deepEqual(runClean.map((s) => s.name), ["build hwp-studio bundle", "run desktop shell"]);

  const runWarm = buildPlan(parseArgs(["run"]), { root: REPO, bundlePresent: true });
  assert.deepEqual(runWarm.map((s) => s.name), ["run desktop shell"]);
});

test("dev.mjs test-ui and --dry-run reference existing scripts and exit cleanly", () => {
  for (const rel of UI_GUARD_TESTS) {
    assert.ok(fs.existsSync(path.join(REPO, rel)), `${rel} exists`);
  }
  const res = spawnSync(process.execPath, ["scripts/dev.mjs", "check", "--dry-run"], { cwd: REPO, encoding: "utf8" });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /\[dry-run\] verify toolchains/);
  assert.match(res.stdout, /\[dry-run\] repo hygiene/);

  const fastSteps = buildPlan(parseArgs(["test-fast"]), { root: REPO, changedPaths: ["README.md"] });
  assert.match(fastSteps[0].name, /^Node scoped tests \(\d+ files, /);
  const fastDry = spawnSync(process.execPath, ["scripts/dev.mjs", "test-fast", "--dry-run"], { cwd: REPO, encoding: "utf8" });
  assert.equal(fastDry.status, 0, fastDry.stderr);
  assert.match(fastDry.stdout, /\[dry-run\] Node scoped tests/);
});
