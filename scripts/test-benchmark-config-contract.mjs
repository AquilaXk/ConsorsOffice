import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildPushPlan, classifyChangedPaths, GUARD_TESTS } from "./ci-select-scope.mjs";
import { parseArgs as parseWebuiArgs } from "./bench-webui-support.mjs";
import { listTestFiles, loadWeights } from "./shard-node-tests.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const BENCH_SCRIPTS = fs
  .readdirSync(path.join(ROOT, "scripts"))
  .filter((name) => /^bench-[a-z0-9-]+\.mjs$/.test(name))
  .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

/** The leading comment block of a source file (after an optional shebang). */
function leadingComment(source) {
  const lines = source.split("\n");
  let index = lines[0].startsWith("#!") ? 1 : 0;
  const out = [];
  for (; index < lines.length; index += 1) {
    const trimmed = lines[index].trimStart();
    if (!(trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*"))) break;
    out.push(lines[index]);
  }
  return out.join("\n");
}

function quotedFlags(source) {
  const flags = new Set();
  for (const match of source.matchAll(/(?:argv\[i\]|arg)\s*===\s*["']--([a-z][a-z0-9-]*)["']/g)) flags.add(`--${match[1]}`);
  for (const match of source.matchAll(/args\.([a-z][a-z0-9_]*)(?![a-z0-9_])(?!\s*\()/g)) flags.add(`--${match[1]}`);
  for (const match of source.matchAll(/args\[["']([^"']+)["']\]/g)) flags.add(`--${match[1]}`);
  for (const match of source.matchAll(/flag\(["']([^"']+)["']/g)) flags.add(`--${match[1]}`);
  return flags;
}

function profileFlags(source) {
  const match = /const opts = \{([\s\S]*?)\};/.exec(source);
  assert.ok(match, "bench-profile default options object exists");
  return new Set([...match[1].matchAll(/([a-z][A-Za-z0-9]*)\s*:/g)].map((found) => `--${found[1]}`));
}

function functionBody(source, name) {
  const start = source.indexOf(`fn ${name}(`);
  assert.ok(start >= 0, `missing fn ${name}`);
  const end = source.indexOf("\n}", start);
  assert.ok(end > start, `unterminated fn ${name}`);
  return source.slice(start, end + 2);
}

function rustCaseNames(source, functionName) {
  const names = new Set();
  for (const line of functionBody(source, functionName).split("\n")) {
    const arrow = line.indexOf("=>");
    if (arrow < 0) continue;
    for (const match of line.slice(0, arrow).matchAll(/"([a-z_]+)"/g)) names.add(match[1]);
  }
  return names;
}

test("every benchmark script is listed in the performance document and every referenced script exists", () => {
  const performance = read("docs/performance.md");
  assert.ok(BENCH_SCRIPTS.length > 0, "benchmark scripts exist");
  for (const name of BENCH_SCRIPTS) {
    assert.ok(performance.includes(`\`scripts/${name}\``), `docs/performance.md does not list scripts/${name}`);
  }
  const referenced = new Set();
  for (const rel of ["docs/performance.md", "docs/DEVELOPMENT.md", "README.md"]) {
    for (const match of read(rel).matchAll(/scripts\/(bench-[a-z0-9-]+\.mjs)/g)) referenced.add(match[1]);
  }
  assert.ok(referenced.size > 0, "documents reference benchmark scripts");
  for (const name of referenced) {
    assert.ok(fs.existsSync(path.join(ROOT, "scripts", name)), `referenced benchmark script scripts/${name} is missing`);
  }
});

test("benchmark harness files and repository paths referenced by the performance document exist", () => {
  const performance = read("docs/performance.md");
  const paths = new Set([...performance.matchAll(/`((?:scripts|crates|apps)\/[A-Za-z0-9_./-]+\.(?:rs|mjs))`/g)].map((match) => match[1]));
  assert.ok(paths.size > 0, "docs/performance.md references harness paths");
  for (const rel of paths) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `docs/performance.md references missing path ${rel}`);
  }
  for (const rel of [
    "crates/consorsoffice-desktop/src/perf_bench.rs",
    "crates/consorsoffice-app/src/perf_bench.rs",
    "crates/consorsoffice-app/src/perf_bench_ooxml.rs",
    "crates/consorsoffice-app/src/perf_bench_sheet.rs",
    "apps/quicklook/rust/src/bench_tests.rs",
    "scripts/verify-hwp2x-core.mjs",
  ]) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), `benchmark harness path ${rel} is missing`);
  }
  const runnerHeader = leadingComment(read("scripts/bench-run.mjs"));
  for (const name of ["perf_bench.rs", "perf_bench_ooxml.rs", "perf_bench_sheet.rs", "bench_tests.rs"]) {
    assert.ok(runnerHeader.includes(name), `bench-run.mjs header names ${name}`);
  }
});

test("benchmark scripts document every CLI flag they parse, and doc commands use accepted flags", () => {
  for (const name of BENCH_SCRIPTS) {
    const source = read(`scripts/${name}`);
    const header = leadingComment(source);
    if (!header.includes(`scripts/${name}`) || !/\bnode\b/.test(header)) continue;
    const usage = header.slice(header.indexOf(`scripts/${name}`));
    const documented = new Set([...usage.matchAll(/--[a-z][a-z0-9-]*/g)].map((match) => match[0]));
    const used = name === "bench-profile.mjs" ? profileFlags(source) : quotedFlags(source);
    if (name === "bench-webui.mjs") used.add("--profile");
    assert.deepEqual(
      [...used].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
      [...documented].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
      `${name} usage comments and parsed flags differ`
    );
  }

  let commands = 0;
  const profiles = ["desktop", "app", "quicklook"];
  const runnerSuites = ["hwp", "synthetic", "engine", "docpdf", "quicklook", "all"];
  for (const rel of ["docs/performance.md", "docs/DEVELOPMENT.md", "README.md"]) {
    for (const line of read(rel).split("\n")) {
      for (const match of line.matchAll(/node(?:\s+--[a-z-]+)*\s+(scripts\/bench-[a-z0-9-]+\.mjs)([^`\n]*)/g)) {
        const [, scriptRel, tail] = match;
        const name = path.basename(scriptRel);
        assert.ok(fs.existsSync(path.join(ROOT, scriptRel)), `${rel} runs missing ${scriptRel}`);
        const source = read(scriptRel);
        for (const flag of tail.matchAll(/--([a-z][a-z0-9-]*)/g)) {
          assert.ok(new RegExp(`--${flag[1]}\\b`).test(source), `${rel}: ${name} does not accept --${flag[1]}`);
        }
        const suite = /--suite\s+([a-z]+)/.exec(tail);
        if (suite && name === "bench-run.mjs") {
          assert.ok(runnerSuites.includes(suite[1]), `${rel}: bench-run.mjs suite ${suite[1]} is unknown`);
          assert.ok(source.includes("hwp|synthetic|engine|docpdf|quicklook|all"), "bench-run.mjs header lists its suites");
        }
        if (suite && name === "bench-profile.mjs") {
          assert.ok(profiles.includes(suite[1]), `${rel}: bench-profile.mjs suite ${suite[1]} is unknown`);
          assert.ok(source.includes(`${suite[1]}: { cargo:`), `bench-profile.mjs defines suite ${suite[1]}`);
        }
        const only = /--only\s+([a-z,]+)/.exec(tail);
        if (only && name === "bench-webui.mjs") {
          for (const scenario of only[1].split(",")) {
            assert.ok(source.includes(`ONLY.has("${scenario}")`), `bench-webui.mjs handles --only ${scenario}`);
          }
        }
        commands += 1;
      }
    }
  }
  assert.ok(commands >= 8, `expected benchmark command examples in docs, found ${commands}`);
});

test("bench-webui --profile works as a bare flag and with an explicit count", () => {
  assert.deepEqual(parseWebuiArgs(["--profile"], { booleanFlags: ["profile"] }), { profile: true });
  assert.deepEqual(parseWebuiArgs(["--profile", "--only", "sheet"], { booleanFlags: ["profile"] }), { profile: true, only: "sheet" });
  assert.deepEqual(parseWebuiArgs(["--profile", "5"], { booleanFlags: ["profile"] }), { profile: "5" });
  const source = read("scripts/bench-webui.mjs");
  const header = leadingComment(source);
  assert.ok(header.includes("[--profile [count]]"), "bench-webui usage documents the optional profile count");
  assert.ok(header.includes("[--port 18461]"), "bench-webui usage documents the port option");
  assert.ok(source.includes("PROFILE_LIMIT"), "bench-webui turns the profile flag into a limit");
});

test("every benchmark case defined in the Rust harnesses is driven by bench-run", () => {
  const runner = read("scripts/bench-run.mjs");
  const harnesses = [
    ["crates/consorsoffice-desktop/src/perf_bench.rs", ["run_case", "run_reference_case"]],
    ["crates/consorsoffice-app/src/perf_bench.rs", ["run"]],
    ["apps/quicklook/rust/src/bench_tests.rs", ["run"]],
  ];
  let cases = 0;
  for (const [rel, functions] of harnesses) {
    const source = read(rel);
    for (const functionName of functions) {
      for (const name of rustCaseNames(source, functionName)) {
        assert.ok(
          runner.includes(`"${name}"`) || runner.includes(`"ref:${name}"`),
          `bench-run.mjs does not drive ${name} from ${rel}:${functionName}`
        );
        cases += 1;
      }
    }
  }
  assert.ok(cases >= 15, `expected benchmark cases in the Rust harnesses, found ${cases}`);
});

test("benchmark output fields match the documented metrics and console format", () => {
  for (const rel of [
    "crates/consorsoffice-desktop/src/perf_bench.rs",
    "crates/consorsoffice-app/src/perf_bench.rs",
    "apps/quicklook/rust/src/bench_tests.rs",
  ]) {
    assert.match(read(rel), /BENCH [^\n"]*total_ms=[^\n"]*out_bytes=[^\n"]*pages=[^\n"]*phases=/, `${rel} prints the BENCH line fields`);
  }
  const runner = read("scripts/bench-run.mjs");
  for (const field of ["total_ms", "out_bytes", "pages", "phases"]) {
    assert.ok(runner.includes(field), `bench-run.mjs parses ${field}`);
  }
  for (const key of ["medianMs", "cpuMs", "peakRssMb", "outBytes", "phasesMs"]) {
    assert.ok(runner.includes(key), `bench-run.mjs records ${key}`);
  }
  assert.match(runner, /prints the median wall time, CPU time, peak RSS, output bytes and phases/);
  const performance = read("docs/performance.md");
  for (const text of ["`total_ms`", "`phases`", "maximum resident set size", "출력 크기: 결과 바이트", "CPU 시간"]) {
    assert.ok(performance.includes(text), `docs/performance.md documents metric ${text}`);
  }
  const webui = read("scripts/bench-webui.mjs");
  const webuiHeader = leadingComment(webui);
  const recordLine = webui.split("\n").find((line) => line.includes("area.padEnd(6)") && line.includes("console.log"));
  assert.ok(recordLine, "bench-webui console row format exists");
  for (const token of ["wall", "busy", "script", "layout", "style", "nodes", "heap"]) {
    assert.ok(webuiHeader.includes(token), `bench-webui header documents output field ${token}`);
    assert.ok(recordLine.includes(token), `bench-webui console output contains ${token}`);
  }
  for (const token of ["busy", "wall", "script", "layout", "style"]) {
    assert.ok(performance.includes(`\`${token}\``), `docs/performance.md documents output field ${token}`);
  }
});

test("benchmarks stay manual and push CI classifies benchmark script changes", () => {
  const workflowDir = path.join(ROOT, ".github/workflows");
  for (const name of fs.readdirSync(workflowDir).filter((file) => /\.ya?ml$/.test(file))) {
    assert.doesNotMatch(read(`.github/workflows/${name}`), /scripts\/bench-/, `${name} must not run benchmark scripts`);
  }
  assert.ok(read("docs/performance.md").includes("하네스 (빠른 CI에는 넣지 않음)"));
  assert.ok(read("docs/DEVELOPMENT.md").includes("scripts/bench-*.mjs"));

  const classified = classifyChangedPaths(["scripts/bench-run.mjs"]);
  assert.equal(classified.failOpen, false);
  assert.equal(classified.domains.has("all"), false);
  assert.equal(classified.reason, "targeted-tests");
  assert.ok(classified.extraTests.has("test-webui-perf-equivalence.mjs"));
  assert.ok(GUARD_TESTS.includes("test-benchmark-config-contract.mjs"));

  const allTests = listTestFiles();
  const weights = loadWeights();
  assert.ok(weights.has("test-benchmark-config-contract.mjs"));
  const plan = buildPushPlan({ changedPaths: ["scripts/bench-run.mjs"], allTestNames: allTests, weights });
  assert.ok(plan.selectedTests.includes("test-benchmark-config-contract.mjs"));
  assert.ok(plan.selectedTests.includes("test-webui-perf-equivalence.mjs"));
});
