import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildSteps, parseArgs } from "./check-prepush.mjs";
import { listTestFiles } from "./shard-node-tests.mjs";
import { parseOnlyMode } from "./webkit-dom/support.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const readText = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");

test("check-prepush runs the Quick Look locked metadata check and the WebKit guard steps by default", () => {
  const steps = buildSteps();
  const quicklook = steps.find((step) => step.name === "Quick Look locked metadata");
  assert.ok(quicklook, "Quick Look locked metadata step is present");
  assert.match(quicklook.args.join(" "), /--locked/);
  assert.match(quicklook.args.join(" "), /apps\/quicklook\/rust\/Cargo\.toml/);

  const webkit = steps.find((step) => step.name === "WebKit HWP sort");
  assert.ok(webkit, "WebKit HWP sort step is present");
  assert.deepEqual(webkit.args, ["scripts/webkit-dom/run.mjs"]);
  assert.equal(webkit.env.EO_ONLY, "hwp-sort");

  const regression = steps.find((step) => step.name === "WebKit CI regression");
  assert.ok(regression, "WebKit CI regression step is present");
  assert.deepEqual(regression.args, ["scripts/webkit-dom/run.mjs"]);
  assert.equal(regression.env.EO_ONLY, "prepush");
});

test("check-prepush runs cargo fmt and the CI clippy workspace gate before Node tests", () => {
  const steps = buildSteps();
  const fmt = steps.find((step) => step.name === "Rust fmt");
  const buildEngine = steps.find((step) => step.name === "Rust build engine");
  const clippy = steps.find((step) => step.name === "Rust clippy");
  assert.ok(fmt, "Rust fmt step is present");
  assert.deepEqual(fmt.args, ["fmt", "--all", "--", "--check"]);
  assert.ok(buildEngine, "Rust build engine step is present");
  assert.deepEqual(buildEngine.args, ["build", "-p", "consorsoffice-app"]);
  assert.ok(clippy, "Rust clippy step is present");
  assert.deepEqual(clippy.args, [
    "clippy",
    "--workspace",
    "--exclude",
    "consorsoffice-desktop",
    "--all-targets",
    "--",
    "-D",
    "warnings",
  ]);
  assert.ok(
    steps.indexOf(buildEngine) < steps.findIndex((step) => step.name === "Node tests"),
    "engine binary is built before Node tests that invoke consorsoffice-app",
  );
});

test("check-prepush skip flags, scope flags and parseArgs validation behave as documented", () => {
  const names = buildSteps({
    skipHygiene: true,
    skipNode: true,
    skipQuicklook: true,
    skipRust: true,
    skipSemgrep: true,
    skipWebkit: true,
  }).map((step) => step.name);
  assert.deepEqual(names, []);
  const opts = parseArgs(["--skip-node", "--skip-quicklook", "--skip-webkit", "--changed", "--full-semgrep", "--base", "main", "--concurrency", "2"]);
  assert.equal(opts.skipNode, true);
  assert.equal(opts.skipQuicklook, true);
  assert.equal(opts.skipWebkit, true);
  assert.equal(opts.changed, true);
  assert.equal(opts.fullSemgrep, true);
  assert.equal(opts.baseRef, "main");
  assert.equal(opts.concurrency, 2);
  assert.throws(() => parseArgs(["--skip-unknown"]), /unknown option/);
  assert.throws(() => parseArgs(["--concurrency", "0"]), /--concurrency requires/);
  assert.throws(() => parseArgs(["--base"]), /--base requires/);

  const scoped = buildSteps({ changed: true, concurrency: 2 }, { changedPaths: ["README.md"] });
  const scopedNode = scoped.find((step) => step.name === "Node tests");
  assert.equal(scopedNode.args[1], "--test-concurrency=2");
  assert.ok(scopedNode.args.length < listTestFiles().length, "--changed narrows Node tests to impacted suites");

  const fullSemgrep = buildSteps({ fullSemgrep: true }).find((step) => step.name === "Semgrep");
  assert.deepEqual(fullSemgrep.args, ["scripts/check-security-local.mjs", "--semgrep-only"]);
});

test("check-prepush default steps exist, cover every Node suite with bounded concurrency, and use valid WebKit modes", () => {
  const steps = buildSteps();
  assert.deepEqual(
    steps.map((step) => step.name),
    [
      "repo hygiene",
      "Quick Look locked metadata",
      "Rust fmt",
      "Rust build engine",
      "Rust check",
      "Rust clippy",
      "Node tests",
      "Semgrep",
      "WebKit HWP sort",
      "WebKit CI regression",
    ],
  );

  const nodeTests = steps.find((step) => step.name === "Node tests");
  assert.equal(nodeTests.command, process.execPath);
  assert.equal(nodeTests.args[0], "--test");
  assert.equal(nodeTests.args[1], "--test-concurrency=4");
  assert.deepEqual(
    nodeTests.args.slice(2),
    listTestFiles().map((name) => `scripts/${name}`),
  );

  for (const step of steps) {
    if (step.command === process.execPath) {
      const scripts = step.args.filter((arg) => /^scripts\/.+\.mjs$/.test(arg));
      assert.ok(scripts.length > 0, `${step.name} invokes a repository script`);
      for (const rel of scripts) {
        assert.ok(fs.existsSync(path.join(REPO, rel)), `${step.name} references missing script ${rel}`);
      }
    }
    if (step.command === process.env.CARGO || step.command === "cargo") {
      const manifestIndex = step.args.indexOf("--manifest-path");
      if (manifestIndex >= 0) {
        const manifest = step.args[manifestIndex + 1];
        assert.ok(fs.existsSync(path.join(REPO, manifest)), `${step.name} references missing manifest ${manifest}`);
      }
    }
    if (step.env?.EO_ONLY) {
      assert.equal(parseOnlyMode(step.env.EO_ONLY), step.env.EO_ONLY);
      assert.ok(
        readText("scripts/webkit-dom/run.mjs").includes(`onlyMode === "${step.env.EO_ONLY}"`),
        `webkit-dom/run.mjs handles EO_ONLY=${step.env.EO_ONLY}`,
      );
    }
  }
});

test("every tracked .githooks hook is an executable LF shell script whose scripts exist", () => {
  const hooksDir = path.join(REPO, ".githooks");
  const hooks = fs
    .readdirSync(hooksDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.name.startsWith("."))
    .map((entry) => entry.name)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  assert.ok(hooks.includes("pre-push"), "pre-push hook is present");

  for (const name of hooks) {
    const full = path.join(hooksDir, name);
    assert.notEqual(fs.statSync(full).mode & 0o111, 0, `.githooks/${name} must be executable`);
    const text = fs.readFileSync(full, "utf8");
    assert.ok(!text.includes("\r"), `.githooks/${name} must use LF line endings`);
    assert.match(text, /^#!\/bin\/sh\n/, `.githooks/${name} must use the sh shebang`);
    const syntax = spawnSync("sh", ["-n", full], { encoding: "utf8" });
    assert.equal(syntax.status, 0, `.githooks/${name} shell syntax: ${syntax.stderr}`);
    for (const match of text.matchAll(/scripts\/[A-Za-z0-9_./-]+\.mjs\b/g)) {
      assert.ok(fs.existsSync(path.join(REPO, match[0])), `.githooks/${name} references missing ${match[0]}`);
    }
  }

  assert.equal(readText(".githooks/pre-push"), "#!/bin/sh\nset -eu\nexec node scripts/check-prepush.mjs\n");
  const attrs = spawnSync("git", ["check-attr", "eol", "--", ".githooks/pre-push"], { cwd: REPO, encoding: "utf8" });
  assert.equal(attrs.status, 0, attrs.stderr);
  assert.match(attrs.stdout.trim(), /: eol: lf$/, ".githooks/pre-push must stay LF on every checkout");
});

test("documentation wires core.hooksPath and describes every check-prepush step", () => {
  const dev = readText("docs/DEVELOPMENT.md");
  const prepush = readText("scripts/check-prepush.mjs");
  for (const [name, text] of [["docs/DEVELOPMENT.md", dev], ["scripts/check-prepush.mjs", prepush]]) {
    assert.match(text, /git config core\.hooksPath \.githooks\b/, `${name} documents core.hooksPath .githooks`);
  }

  const guideLine = dev.split("\n").find((line) => line.includes("node scripts/check-prepush.mjs"));
  assert.ok(guideLine, "docs/DEVELOPMENT.md lists node scripts/check-prepush.mjs");
  for (const token of [
    "위생 가드",
    "Quick Look --locked",
    "cargo fmt --all -- --check",
    "엔진 빌드",
    "cargo check --workspace",
    "cargo clippy",
    "전체 Node 시험",
    "Semgrep",
    "WebKit HWP 정렬",
    "WebKit CI 회귀",
  ]) {
    assert.ok(guideLine.includes(token), `check-prepush guide line mentions ${token}`);
  }
  assert.match(dev, /check-commit-messages\.mjs[\s\S]*Conventional Commits/);
});

test("check-prepush shared gates stay aligned with the CI workflow definitions", () => {
  const ci = readText(".github/workflows/ci.yml");
  const ciFull = readText(".github/workflows/ci-full.yml");
  const steps = buildSteps();
  const fmtStep = steps.find((step) => step.name === "Rust fmt");
  const fmtCommand = `cargo ${fmtStep.args.join(" ")}`;
  const clippyStep = steps.find((step) => step.name === "Rust clippy");
  const clippyCommand = `cargo ${clippyStep.args.join(" ")}`;

  for (const [name, workflow] of [["ci.yml", ci], ["ci-full.yml", ciFull]]) {
    assert.ok(workflow.includes("node scripts/check-repo-hygiene.mjs"), `${name} runs the repository hygiene guard`);
    assert.ok(workflow.includes(fmtCommand), `${name} runs the same fmt command as check-prepush`);
    assert.ok(workflow.includes(clippyCommand), `${name} runs the same clippy command as check-prepush`);
  }
  assert.match(ci, /node scripts\/check-commit-messages\.mjs/);
  assert.ok(ci.includes("node --test scripts/test-design-guard.mjs"), "ci.yml runs the design guard");

  const semgrepStep = steps.find((step) => step.name === "Semgrep");
  assert.deepEqual(semgrepStep.args, ["scripts/check-security-local.mjs", "--semgrep-only", "--changed"]);
  assert.match(readText(".github/workflows/security.yml"), /semgrep"\s+scan/);
});
