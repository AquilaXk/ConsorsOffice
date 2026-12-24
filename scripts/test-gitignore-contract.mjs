import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  BUILD_OUTPUT_PROBES,
  FORBIDDEN_GIT_PATHS,
  GITIGNORE_FILES,
  LOCAL_ONLY_PROBES,
  SECRET_EXCEPTION_PROBES,
  SECRET_PROBES,
  SEMGREP_IGNORED_PROBES,
  SEMGREP_SCANNED_PROBES,
  checkIgnoreContract,
  gitTrackedIgnoredPaths,
  isExpectedSemgrepIgnoredPath,
  probeGitignorePatterns,
  semgrepTrackedIgnoredPaths,
  validateGitignoreSyntax,
  validateSemgrepIgnoreSyntax,
} from "./ignore-contract.mjs";
import { isSemgrepIgnored, loadSemgrepIgnoreRules } from "./check-security-local.mjs";
import { classifyChangedPaths, selectNodeTests } from "./ci-select-scope.mjs";
import { listTestFiles } from "./shard-node-tests.mjs";
import { resolveGitExecutable } from "./verify-rhwp-upstream.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const readRepoText = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");

test("repository ignore files exist, parse cleanly, and satisfy the full contract", () => {
  for (const rel of [...GITIGNORE_FILES, ".semgrepignore"]) {
    assert.equal(fs.existsSync(path.join(REPO, rel)), true, `${rel} exists`);
    assert.ok(readRepoText(rel).trim().length > 0, `${rel} is not empty`);
  }
  assert.deepEqual(validateGitignoreSyntax(readRepoText(".gitignore")), []);
  assert.deepEqual(validateGitignoreSyntax(readRepoText("docs-site/.gitignore")), []);
  assert.deepEqual(validateGitignoreSyntax(readRepoText("fuzz/.gitignore")), []);
  assert.deepEqual(validateSemgrepIgnoreSyntax(readRepoText(".semgrepignore")), []);
  assert.deepEqual(checkIgnoreContract(REPO), []);
});

test("local-only files, secrets, and build outputs are ignored while .env.example stays visible", () => {
  const probe = probeGitignorePatterns(REPO);
  assert.equal(probe.error, null);
  for (const entry of [...LOCAL_ONLY_PROBES, ...SECRET_PROBES, ...BUILD_OUTPUT_PROBES]) {
    assert.equal(probe.ignored.has(entry), true, `${entry} must be ignored by .gitignore`);
  }
  for (const entry of SECRET_EXCEPTION_PROBES) {
    assert.equal(probe.ignored.has(entry), false, `${entry} must remain trackable`);
  }
  // The local-only contract list and the probes cover the same entries.
  for (const entry of FORBIDDEN_GIT_PATHS) {
    assert.ok(LOCAL_ONLY_PROBES.includes(entry) || LOCAL_ONLY_PROBES.includes(`${entry}probe.txt`), entry);
  }
});

test("tracked files never match .gitignore and .semgrepignore excludes only intended inputs", () => {
  const gitIgnored = gitTrackedIgnoredPaths(REPO);
  assert.equal(gitIgnored.error, null);
  assert.deepEqual(gitIgnored.paths, []);

  const rules = loadSemgrepIgnoreRules(REPO);
  assert.ok(rules.length > 0);
  for (const entry of SEMGREP_IGNORED_PROBES) {
    assert.equal(isSemgrepIgnored(entry, rules), true, `${entry} must be ignored by .semgrepignore`);
  }
  for (const entry of SEMGREP_SCANNED_PROBES) {
    assert.equal(isSemgrepIgnored(entry, rules), false, `${entry} must remain in the static analysis scope`);
  }
  const ignoredTracked = semgrepTrackedIgnoredPaths(REPO, rules);
  assert.equal(ignoredTracked.error, null);
  assert.ok(ignoredTracked.paths.length > 0, "the repository rules still exclude fixture and vendor trees");
  for (const rel of ignoredTracked.paths) {
    assert.equal(isExpectedSemgrepIgnoredPath(rel), true, `${rel} must not be a production source file`);
  }
});

test("ignore file references and documented source paths exist in the repository", () => {
  for (const rel of [
    "scripts/checkout-rhwp.mjs",
    "scripts/build-hwp-studio.mjs",
    "scripts/tauri-cli/package-lock.json",
    "apps/hwp-studio/package-lock.json",
    "fixtures",
    "crates/consorsoffice-formats/tests/fixtures",
    "vendor",
  ]) {
    assert.equal(fs.existsSync(path.join(REPO, rel)), true, `${rel} exists`);
  }
});

test("ignore changes select this contract test in the push gate", () => {
  const allTests = listTestFiles();
  for (const changed of [".gitignore", ".semgrepignore", "scripts/ignore-contract.mjs"]) {
    const selected = selectNodeTests(classifyChangedPaths([changed]), allTests);
    assert.ok(
      selected.includes("test-gitignore-contract.mjs"),
      `${changed} must run test-gitignore-contract.mjs`,
    );
  }
});

test("syntax validators reject malformed patterns and accept supported ones", () => {
  assert.ok(validateGitignoreSyntax("!\n").length > 0);
  assert.ok(validateGitignoreSyntax("foo[\n").length > 0);
  assert.ok(validateGitignoreSyntax(" foo\n").length > 0);
  assert.ok(validateGitignoreSyntax("foo\\\n").length > 0);

  assert.deepEqual(validateGitignoreSyntax("# comment\n\n.env\n!.env.example\n**/docs/agent/\n"), []);
  assert.ok(validateSemgrepIgnoreSyntax("!\n").length > 0);
  assert.ok(validateSemgrepIgnoreSyntax("[ab].js\n").length > 0);
  assert.ok(validateSemgrepIgnoreSyntax(":include .gitignore\n").length > 0);
  assert.ok(validateSemgrepIgnoreSyntax(" foo\n").length > 0);
  assert.deepEqual(validateSemgrepIgnoreSyntax("# comment\n\ntests/\n*.min.js\n"), []);
});

test("the contract checker reports missing protections on a broken synthetic repository", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "eo-ignore-broken-"));
  try {
    spawnSync(resolveGitExecutable(), ["init", "-q"], { cwd: dir });
    for (const rel of GITIGNORE_FILES) {
      const full = path.join(dir, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, "# intentionally empty\n");
    }
    fs.writeFileSync(path.join(dir, ".semgrepignore"), "# intentionally empty\n");
    const problems = checkIgnoreContract(dir);
    assert.ok(problems.some((problem) => problem.startsWith("local-only path is not ignored by .gitignore:")));
    assert.ok(problems.some((problem) => problem.startsWith("secret or credential path is not ignored by .gitignore:")));
    assert.ok(problems.some((problem) => problem.startsWith("build output is not ignored by .gitignore:")));
    assert.ok(problems.some((problem) => problem.startsWith("path is not ignored by .semgrepignore:")));
    assert.ok(problems.some((problem) => problem.includes(".semgrepignore defines no usable patterns")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
