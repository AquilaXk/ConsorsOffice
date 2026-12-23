import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { resolveGitExecutable } from "./verify-rhwp-upstream.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HYGIENE = path.join(REPO, "scripts/check-repo-hygiene.mjs");

function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "eo-json-guard-"));
  spawnSync(resolveGitExecutable(), ["init", "-q"], { cwd: dir });
  return dir;
}

function write(dir, rel, content) {
  const full = path.join(dir, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

test("hygiene fails on malformed JSON manifests and ignores valid JSON", () => {
  const dir = makeRepo();
  try {
    write(dir, "scripts/node-test-weights.json", '{\n  "test-a.mjs": 1,\n  "test-b.mjs": 2\n  "test-c.mjs": 3\n}\n');
    write(dir, "scripts/valid.json", '{"ok":true}\n');
    const res = spawnSync(process.execPath, [HYGIENE], { cwd: dir, encoding: "utf8" });
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /JSON syntax check failed in scripts\/node-test-weights\.json/);
    assert.doesNotMatch(res.stderr, /scripts\/valid\.json/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the repository weight manifest parses and covers the shard guard test", () => {
  const weights = JSON.parse(fs.readFileSync(path.join(REPO, "scripts/node-test-weights.json"), "utf8"));
  assert.ok(Number.isFinite(weights["test-repo-json-guard.mjs"]) && weights["test-repo-json-guard.mjs"] > 0);
  assert.ok(Number.isFinite(weights["test-windows-ci.mjs"]) && weights["test-windows-ci.mjs"] > 0);
});
