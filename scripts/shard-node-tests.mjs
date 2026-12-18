// Splits the Node test files (scripts/test-*.mjs) into CI shards of about equal running time.
//
// `node --test --test-shard=i/N` takes every N-th file of the sorted list. The files differ in cost by
// two orders of magnitude (a guard script takes a second, a WebUI suite several minutes), and one
// new file shifts every later file onto another shard, so the slowest shard drifted between 8 and 20
// minutes on identical commits. This script balances by measured cost instead:
//
//   node scripts/shard-node-tests.mjs <index>/<total>   prints the files of one shard, one per line
//
// The cost of a file is its seconds in scripts/node-test-weights.json (the summed test durations of one
// CI run); a file missing from the manifest counts as DEFAULT_WEIGHT, so a new suite lands as a heavy
// one until its time is recorded. The plan is a greedy longest-first assignment with fixed tie breaks,
// so every shard job computes the same split from the same checkout. A malformed spec or manifest, or
// a shard without files, stops with a non-zero exit instead of running a smaller set.
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const MAX_SHARDS = 64;
export const DEFAULT_WEIGHT = 30;
const MAX_MANIFEST_BYTES = 1 << 20;
const SCRIPTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const WEIGHTS_FILE = path.join(SCRIPTS_DIR, "node-test-weights.json");
const TEST_FILE = /^test-.*\.mjs$/;
const SHARD_SPEC = /^([1-9]\d{0,2})\/([1-9]\d{0,2})$/;

function compareCodeUnits(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/** Parses "<index>/<total>" (1-based, no padding or signs) and rejects everything else. */
export function parseShardSpec(raw) {
  const match = typeof raw === "string" ? SHARD_SPEC.exec(raw) : null;
  const index = match ? Number(match[1]) : 0;
  const total = match ? Number(match[2]) : 0;
  if (!match || index > total || total > MAX_SHARDS) {
    throw new Error(`shard spec must be <index>/<total> with 1 <= index <= total <= ${MAX_SHARDS}: ${JSON.stringify(raw)}`);
  }
  return { index, total };
}

/** Sorted base names of the test files directly inside `dir`. */
export function listTestFiles(dir = SCRIPTS_DIR) {
  return readdirSync(dir).filter((name) => TEST_FILE.test(name)).sort(compareCodeUnits);
}

/** Reads the weight manifest as a Map of file name to seconds; any other shape throws. */
export function loadWeights(file = WEIGHTS_FILE) {
  if (statSync(file).size > MAX_MANIFEST_BYTES) throw new Error(`weight manifest over ${MAX_MANIFEST_BYTES} bytes: ${file}`);
  const parsed = JSON.parse(readFileSync(file, "utf8"));
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`weight manifest must be an object of file name to seconds: ${file}`);
  }
  const weights = new Map();
  for (const [name, seconds] of Object.entries(parsed)) {
    if (!TEST_FILE.test(name) || typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) {
      throw new Error(`weight manifest entry ${JSON.stringify(name)} must be a positive number of seconds`);
    }
    weights.set(name, seconds);
  }
  return weights;
}

/** Greedy longest-first split into `total` shards; each shard lists its heaviest files first. */
export function planShards(names, weights, total) {
  const weightOf = (name) => weights.get(name) ?? DEFAULT_WEIGHT;
  const ranked = [...new Set(names)].sort((a, b) => weightOf(b) - weightOf(a) || compareCodeUnits(a, b));
  const shards = Array.from({ length: total }, () => ({ load: 0, files: [] }));
  for (const name of ranked) {
    let target = shards[0];
    for (const shard of shards) if (shard.load < target.load) target = shard;
    target.load += weightOf(name);
    target.files.push(name);
  }
  return shards.map((shard) => shard.files);
}

/** The files of shard `spec` ("<index>/<total>"); an empty shard throws. */
export function selectShard(names, weights, spec) {
  const { index, total } = parseShardSpec(spec);
  const files = planShards(names, weights, total)[index - 1];
  if (files.length === 0) throw new Error(`shard ${spec} has no test files (${names.length} files for ${total} shards)`);
  return files;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const files = selectShard(listTestFiles(), loadWeights(), process.argv[2]);
    process.stdout.write(`${files.map((name) => `scripts/${name}`).join("\n")}\n`);
  } catch (error) {
    process.stderr.write(`shard-node-tests: ${error.message}\n`);
    process.exitCode = 1;
  }
}
