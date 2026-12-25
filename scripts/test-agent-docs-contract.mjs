import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { checkPullRequest, LEGACY_TYPES, TYPES } from "./check-commit-messages.mjs";
import { readText } from "./test-support/read-text.mjs";
import { resolveGitExecutable } from "./verify-rhwp-upstream.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HYGIENE = path.join(REPO, "scripts/check-repo-hygiene.mjs");
const IGNORE_CONTRACT = path.join(REPO, "scripts/ignore-contract.mjs");

// Built at runtime so this tracked test does not contain the local-only file names it guards.
const AGENT_DOCS = ["AGENTS", "CLAUDE", "GEMINI", "CURSOR", "COPILOT"].map((stem) => `${stem}.md`);
const AGENT_DIRS = [".agents/", ".claude/", ".codex/", ".gemini/", "docs/agent/"];
const LOCAL_ONLY_PATHS = [...AGENT_DOCS, ...AGENT_DIRS, "TODO.md"];

function forbiddenPathsFromHygiene() {
  const source = readText(IGNORE_CONTRACT);
  const block = /const FORBIDDEN_GIT_PATH_B64 = \[([\s\S]*?)\];/.exec(source);
  assert.ok(block, "ignore contract defines FORBIDDEN_GIT_PATH_B64");
  const hygiene = readText(HYGIENE);
  assert.match(hygiene, /import \{ checkIgnoreContract, FORBIDDEN_GIT_PATHS \} from "\.\/ignore-contract\.mjs"/, "hygiene consumes the ignore contract");
  return [...block[1].matchAll(/"([^"]+)"/g)].map((match) => Buffer.from(match[1], "base64").toString("utf8"));
}

test("hygiene guards every local-only agent document and directory", () => {
  const forbidden = forbiddenPathsFromHygiene();
  for (const localOnly of LOCAL_ONLY_PATHS) {
    assert.ok(forbidden.includes(localOnly), `hygiene must forbid tracked ${localOnly}`);
  }
  assert.equal(forbidden.includes("CONTRIBUTING.md"), false, "CONTRIBUTING.md is the tracked root contract");
});

test("tracked tree keeps local-only agent documents and TODO out of Git", () => {
  const tracked = execFileSync(resolveGitExecutable(), ["ls-files"], { cwd: REPO, encoding: "utf8" })
    .split("\n")
    .filter(Boolean);
  const violations = tracked.filter((rel) =>
    LOCAL_ONLY_PATHS.some((localOnly) => rel === localOnly || rel.startsWith(localOnly) || rel.includes(`/${localOnly}`)),
  );
  assert.deepEqual(violations, []);
  assert.ok(tracked.includes("CONTRIBUTING.md"));
});

test("hygiene rejects a repository that tracks local-only agent documents", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "eo-agent-docs-"));
  try {
    const git = resolveGitExecutable();
    spawnSync(git, ["init", "-q"], { cwd: dir });
    const tracked = [
      `${AGENT_DOCS[0]}`,
      `${AGENT_DIRS[0]}rules/example.md`,
      `${AGENT_DIRS[1]}settings.json`,
      `${AGENT_DIRS[4]}note.md`,
      "TODO.md",
      "CONTRIBUTING.md",
    ];
    for (const rel of tracked) {
      const full = path.join(dir, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, "# local\n");
    }
    spawnSync(git, ["add", ...tracked], { cwd: dir });
    const res = spawnSync(process.execPath, [HYGIENE], { cwd: dir, encoding: "utf8" });
    assert.notEqual(res.status, 0);
    for (const rel of tracked.slice(0, -1)) {
      assert.match(res.stderr, new RegExp(`Forbidden local-only file is tracked by Git: ${rel.replaceAll(".", "\\.")}`));
    }
    assert.doesNotMatch(res.stderr, /Forbidden local-only file is tracked by Git: CONTRIBUTING\.md/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("CONTRIBUTING commit types and legacy prefixes match the commit guard", () => {
  const contributing = readText(path.join(REPO, "CONTRIBUTING.md"));
  const typeLine = /^- type: (.+)$/m.exec(contributing);
  assert.ok(typeLine, "CONTRIBUTING lists commit types");
  const documentedTypes = [...typeLine[1].matchAll(/`([^`]+)`/g)].map((match) => match[1]);
  assert.deepEqual(documentedTypes, [...TYPES]);

  const legacyLine = /^- 전환 기간에는 .+$/m.exec(contributing);
  assert.ok(legacyLine, "CONTRIBUTING documents the transitional prefixes");
  const documentedLegacy = [...legacyLine[0].matchAll(/\[([A-Za-z]+)\]/g)].map((match) => match[1]);
  assert.deepEqual(documentedLegacy, LEGACY_TYPES);

  assert.match(contributing, /72자 이내/);
  for (const type of documentedTypes) {
    const sha = "a".repeat(40);
    assert.deepEqual(checkPullRequest({ commits: [{ sha, message: `${type}: add documented example` }] }), []);
  }
  for (const prefix of documentedLegacy) {
    const sha = "b".repeat(40);
    assert.deepEqual(checkPullRequest({ commits: [{ sha, message: `[${prefix}] 기존 제목` }] }), []);
  }
  const tooLong = `docs: ${"a".repeat(73)}`;
  assert.ok(checkPullRequest({ commits: [{ sha: "c".repeat(40), message: tooLong }] }).some((p) => p.includes("max 72")));
});

test("DEVELOPMENT commit rule follows CONTRIBUTING Conventional Commits", () => {
  const development = readText(path.join(REPO, "docs/DEVELOPMENT.md"));
  const line = development.split("\n").find((entry) => entry.startsWith("- 커밋 메시지는"));
  assert.ok(line, "DEVELOPMENT documents the commit message guard");
  assert.match(line, /check-commit-messages\.mjs/);
  assert.match(line, /Conventional Commits 1\.0\.0/);
  assert.match(line, /CONTRIBUTING\.md/);
  assert.doesNotMatch(development, /제목은 한국어 한 줄/);
  assert.doesNotMatch(development, /줄 수 상한/);
});

test("CONTRIBUTING local markdown links resolve", () => {
  const contributing = readText(path.join(REPO, "CONTRIBUTING.md"));
  const targets = [...contributing.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)].map((match) => match[1]);
  const localTargets = targets.filter((target) => !/^(?:https?:|mailto:|#)/.test(target));
  assert.ok(localTargets.includes("SECURITY.md"));
  for (const target of localTargets) {
    const rel = decodeURIComponent(target.split("#")[0]);
    assert.ok(fs.existsSync(path.resolve(REPO, rel)), `missing local link target: ${target}`);
  }
});

test("root guide node script commands point to existing files", () => {
  for (const rel of ["CONTRIBUTING.md", "docs/DEVELOPMENT.md"]) {
    const text = readText(path.join(REPO, rel));
    for (const match of text.matchAll(/(?:^|[\s`])node (scripts\/[A-Za-z0-9._/-]+\.mjs)(?=$|[\s`])/gm)) {
      assert.ok(fs.existsSync(path.join(REPO, match[1])), `${rel} references missing script ${match[1]}`);
    }
  }
});
