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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "eo-hygiene-syntax-"));
  spawnSync(resolveGitExecutable(), ["init", "-q"], { cwd: dir });
  return dir;
}

function write(dir, rel, content) {
  const full = path.join(dir, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

test("hygiene reports syntax failures sorted and deterministically after parallel checks", () => {
  const dir = makeRepo();
  try {
    // Deliberately write the broken files out of sort order and mix extensions/directories.
    const broken = [
      "zeta.mjs",
      "nested/beta.js",
      "alpha.js",
      "scripts/delta.mjs",
      "nested/gamma.js",
    ];
    for (const rel of [...broken].reverse()) {
      write(dir, rel, "const broken = ;\n");
    }
    write(dir, "valid.js", "const ok = 1;\n");
    write(dir, "nested/valid.mjs", "export const ok = 2;\n");

    const first = spawnSync(process.execPath, [HYGIENE], { cwd: dir, encoding: "utf8" });
    const second = spawnSync(process.execPath, [HYGIENE], { cwd: dir, encoding: "utf8" });

    assert.equal(first.status, 1);
    assert.equal(second.status, 1);
    assert.equal(first.stderr, second.stderr);

    const sorted = [...broken].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const failureLines = sorted.map((rel) => `JavaScript syntax check failed in ${rel}:`);
    const positions = failureLines.map((line) => first.stderr.indexOf(line));
    for (let i = 0; i < positions.length; i += 1) {
      assert.ok(positions[i] >= 0, `missing syntax failure for ${sorted[i]}`);
      if (i > 0) assert.ok(positions[i - 1] < positions[i], `syntax failures are not sorted at ${sorted[i]}`);
    }
    assert.doesNotMatch(first.stderr, /valid\.js|valid\.mjs/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("hygiene guard keeps bounded parallel syntax checks and unique gate phrases", () => {
  const source = fs.readFileSync(HYGIENE, "utf8");
  assert.match(source, /const SYNTAX_CHECK_CONCURRENCY = Math\.max\(1, Math\.min\(8, os\.availableParallelism\(\)\)\);/);
  assert.match(source, /spawn\(process\.execPath, \["--check", file\]/);
  assert.doesNotMatch(source, /execFileSync\(process\.execPath, \["--check"/);

  const block = /const FORBIDDEN_UI_GATE_PHRASES = \[([\s\S]*?)\];/.exec(source);
  assert.ok(block, "FORBIDDEN_UI_GATE_PHRASES block exists");
  const phrases = [...block[1].matchAll(/"([^"]*)"/g)].map((match) => match[1]);
  assert.ok(phrases.length > 0);
  assert.equal(new Set(phrases).size, phrases.length, "gate phrase list has duplicates");
});
