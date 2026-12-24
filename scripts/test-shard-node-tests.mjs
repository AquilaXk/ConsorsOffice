import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_WEIGHT,
  MAX_SHARDS,
  listTestFiles,
  loadWeights,
  parseShardSpec,
  planShards,
  selectShard,
} from "./shard-node-tests.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = path.join(REPO, "scripts/shard-node-tests.mjs");

function withTempDir(callback) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "shard-node-tests-"));
  try {
    return callback(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("parseShardSpec accepts valid 1-based specs up to MAX_SHARDS", () => {
  assert.equal(MAX_SHARDS, 64);
  assert.deepEqual(parseShardSpec("1/1"), { index: 1, total: 1 });
  assert.deepEqual(parseShardSpec("1/8"), { index: 1, total: 8 });
  assert.deepEqual(parseShardSpec("10/10"), { index: 10, total: 10 });
  assert.deepEqual(parseShardSpec(`${MAX_SHARDS}/${MAX_SHARDS}`), { index: MAX_SHARDS, total: MAX_SHARDS });
});

test("parseShardSpec fails closed on out-of-range, malformed, or padded values", () => {
  const invalid = [
    "",
    " ",
    " 1/8",
    "1/8 ",
    "1 / 8",
    "0/8",
    "9/8",
    "1/0",
    "0/0",
    "-1/8",
    "+1/8",
    "1/-8",
    "01/8",
    "1/08",
    "1/65",
    "65/65",
    "1",
    "1/2/3",
    "a/b",
    "1.5/8",
    "NaN/8",
    "1/999999999999999999999",
    123,
    null,
    undefined,
  ];
  for (const raw of invalid) {
    assert.throws(() => parseShardSpec(raw), /shard spec/, `expected rejection for ${JSON.stringify(raw)}`);
  }
});

test("listTestFiles returns sorted direct test-*.mjs files only", () => {
  withTempDir((dir) => {
    fs.writeFileSync(path.join(dir, "test-b.mjs"), "");
    fs.writeFileSync(path.join(dir, "test-a.mjs"), "");
    fs.writeFileSync(path.join(dir, "helper.mjs"), "");
    fs.writeFileSync(path.join(dir, "test-notes.txt"), "");
    fs.mkdirSync(path.join(dir, "nested"));
    fs.writeFileSync(path.join(dir, "nested", "test-c.mjs"), "");
    assert.deepEqual(listTestFiles(dir), ["test-a.mjs", "test-b.mjs"]);
  });
});

test("loadWeights reads a name-to-seconds object and rejects every other shape", () => {
  withTempDir((dir) => {
    const good = path.join(dir, "good.json");
    fs.writeFileSync(good, JSON.stringify({ "test-a.mjs": 1, "test-b.mjs": 2.5 }));
    assert.deepEqual(loadWeights(good), new Map([["test-a.mjs", 1], ["test-b.mjs", 2.5]]));

    const badShapes = [
      "[]",
      "null",
      '"text"',
      "42",
      '{"helper.mjs": 1}',
      '{"test-a.mjs": 0}',
      '{"test-a.mjs": -1}',
      '{"test-a.mjs": "1"}',
      '{"test-a.mjs": null}',
    ];
    for (const content of badShapes) {
      const file = path.join(dir, "bad.json");
      fs.writeFileSync(file, content);
      assert.throws(() => loadWeights(file), /weight manifest/, `expected rejection for ${content}`);
    }

    const malformed = path.join(dir, "malformed.json");
    fs.writeFileSync(malformed, "{");
    assert.throws(() => loadWeights(malformed));

    const big = path.join(dir, "big.json");
    fs.writeFileSync(big, "x".repeat((1 << 20) + 1));
    assert.throws(() => loadWeights(big), /weight manifest over/);
  });
});

test("planShards balances by weight, puts heavier files first, dedupes, and breaks ties by name", () => {
  const names = ["test-a.mjs", "test-b.mjs", "test-c.mjs", "test-d.mjs"];
  const weights = new Map([
    ["test-a.mjs", 100],
    ["test-b.mjs", 60],
    ["test-c.mjs", 30],
    ["test-d.mjs", 10],
  ]);
  assert.deepEqual(planShards(names, weights, 3), [
    ["test-a.mjs"],
    ["test-b.mjs"],
    ["test-c.mjs", "test-d.mjs"],
  ]);
  assert.deepEqual(planShards(["test-b.mjs", "test-a.mjs"], new Map(), 1), [["test-a.mjs", "test-b.mjs"]]);
  assert.deepEqual(planShards(["test-a.mjs", "test-a.mjs"], new Map([["test-a.mjs", 50]]), 2), [["test-a.mjs"], []]);
  assert.equal(DEFAULT_WEIGHT, 30);
});

test("selectShard fails closed on empty shards and invalid specs", () => {
  const weights = new Map([["test-a.mjs", 50]]);
  assert.deepEqual(selectShard(["test-a.mjs"], weights, "1/1"), ["test-a.mjs"]);
  assert.throws(() => selectShard(["test-a.mjs"], weights, "2/2"), /no test files/);
  assert.throws(() => selectShard([], weights, "1/1"), /no test files/);
  assert.throws(() => selectShard(["test-a.mjs"], weights, "0/1"), /shard spec/);
  assert.throws(() => selectShard(["test-a.mjs"], weights, "1/65"), /shard spec/);
});

test("the repository weights cover every test file and split ten shards evenly", () => {
  const names = listTestFiles();
  const weights = loadWeights();
  assert.ok(names.length > 10);
  for (const name of names) assert.ok(weights.has(name), `missing weight for ${name}`);
  const nameSet = new Set(names);
  assert.deepEqual([...weights.keys()].filter((name) => !nameSet.has(name)), [], "weight manifest must not name missing test files");
  const plan = planShards(names, weights, 10);
  assert.equal(plan.length, 10);
  for (const files of plan) assert.ok(files.length > 0);
  const flat = plan.flat();
  assert.equal(flat.length, names.length);
  assert.deepEqual(new Set(flat), new Set(names));
  const weightOf = (name) => weights.get(name) ?? DEFAULT_WEIGHT;
  const loads = plan.map((files) => files.reduce((sum, name) => sum + weightOf(name), 0));
  const mean = loads.reduce((sum, load) => sum + load, 0) / loads.length;
  assert.ok(Math.max(...loads) <= mean * 1.05, `shard loads ${loads.join(",")} are not balanced`);
});

test("the repository weights name only test files that exist", () => {
  const names = new Set(listTestFiles());
  const weights = loadWeights();
  for (const name of weights.keys()) assert.ok(names.has(name), `orphan weight for missing file ${name}`);
});

test("the CLI prints one scripts/ path per line and exits non-zero on a bad spec", () => {
  const names = listTestFiles();
  const weights = loadWeights();
  const ok = spawnSync(process.execPath, [SCRIPT, "1/10"], { encoding: "utf8" });
  assert.equal(ok.status, 0, ok.stderr);
  const lines = ok.stdout.trim().split("\n");
  assert.ok(lines.length > 0);
  for (const line of lines) assert.match(line, /^scripts\/test-.+\.mjs$/);
  assert.equal(new Set(lines).size, lines.length);
  assert.deepEqual(
    lines,
    selectShard(names, weights, "1/10").map((name) => `scripts/${name}`),
  );

  for (const spec of ["0/10", "11/10", "1/65", "1", ""]) {
    const bad = spawnSync(process.execPath, [SCRIPT, spec], { encoding: "utf8" });
    assert.equal(bad.status, 1, `expected failure for ${JSON.stringify(spec)}`);
    assert.match(bad.stderr, /shard-node-tests: shard spec/);
  }
});
