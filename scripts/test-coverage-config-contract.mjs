import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PROPERTIES_FILE = "sonar-project.properties";
const CODE_FILE_RE = /\.(?:js|mjs|cjs|jsx|ts|tsx|mts|cts)$/;

function globTokens(pattern) {
  const tokens = [];
  for (let index = 0; index < pattern.length; index += 1) {
    if (pattern.startsWith("**/", index)) {
      tokens.push({ kind: "globstarSlash" });
      index += 2;
    } else if (pattern.startsWith("**", index)) {
      tokens.push({ kind: "globstar" });
      index += 1;
    } else if (pattern[index] === "*") {
      tokens.push({ kind: "star" });
    } else if (pattern[index] === "?") {
      tokens.push({ kind: "any" });
    } else {
      tokens.push({ kind: "literal", char: pattern[index] });
    }
  }
  return tokens;
}

function globMatch(pattern, file) {
  const tokens = globTokens(pattern);
  const memo = new Map();
  const match = (ti, si) => {
    const key = `${ti},${si}`;
    if (memo.has(key)) return memo.get(key);
    let result = false;
    if (ti === tokens.length) {
      result = si === file.length;
    } else {
      const token = tokens[ti];
      if (token.kind === "literal") {
        result = si < file.length && file[si] === token.char && match(ti + 1, si + 1);
      } else if (token.kind === "any") {
        result = si < file.length && file[si] !== "/" && match(ti + 1, si + 1);
      } else if (token.kind === "star") {
        result = match(ti + 1, si) || (si < file.length && file[si] !== "/" && match(ti, si + 1));
      } else if (token.kind === "globstar") {
        result = match(ti + 1, si) || (si < file.length && match(ti, si + 1));
      } else {
        result = match(ti + 1, si);
        for (let end = si; !result && end < file.length; end += 1) {
          if (file[end] === "/") result = match(ti + 1, end + 1);
        }
      }
    }
    memo.set(key, result);
    return result;
  };
  return match(0, 0);
}

function matchesAny(file, patterns) {
  return patterns.some((pattern) => globMatch(pattern, file));
}

function splitCommaList(value) {
  return String(value ?? "")
    .split(",")
    .map((item) => item.trim());
}

function parseProperties(text) {
  const entries = new Map();
  for (const line of text.split("\n")) {
    if (line === "" || line.startsWith("#")) continue;
    const separator = line.indexOf("=");
    if (separator > 0) entries.set(line.slice(0, separator), line.slice(separator + 1));
  }
  return entries;
}

function splitJobs(text) {
  const start = text.indexOf("\njobs:\n");
  assert.ok(start >= 0, "workflow defines jobs:");
  return text
    .slice(start + 1)
    .split(/\n(?= {2}[a-z][\w-]*:\s*(?:#.*)?\n)/)
    .slice(1);
}

function jobOf(text, name) {
  const job = splitJobs(text).find((candidate) => candidate.startsWith(`  ${name}:`));
  assert.ok(job, `workflow defines job ${name}`);
  return job;
}

function stepBlocks(job) {
  const lines = job.split("\n");
  const starts = [];
  for (let index = 0; index < lines.length; index += 1) {
    if (/^\s+- /.test(lines[index])) starts.push(index);
  }
  return starts.map((start, index) => lines.slice(start, index + 1 < starts.length ? starts[index + 1] : lines.length).join("\n"));
}

function listTrackedFiles() {
  return execFileSync("git", ["ls-files", "-z"], { cwd: REPO })
    .toString("utf8")
    .split("\0")
    .filter(Boolean);
}

function coverageConfiguration() {
  const workflow = readText(path.join(REPO, ".github/workflows/ci-full.yml"));
  const nodeTests = jobOf(workflow, "node-tests");
  const properties = parseProperties(readText(path.join(REPO, PROPERTIES_FILE)));
  const matrix = nodeTests.match(/^\s{8}shard:\s*\[([\d,\s]+)\]/m);
  assert.ok(matrix, "node-tests lists its shard numbers");
  return {
    workflow,
    nodeTests,
    sonar: jobOf(workflow, "sonar"),
    properties,
    propertiesText: readText(path.join(REPO, PROPERTIES_FILE)),
    shards: matrix[1].split(",").map((value) => Number(value.trim())),
    includes: [...nodeTests.matchAll(/--test-coverage-include="([^"]+)"/g)].map((match) => match[1]),
    excludes: [...nodeTests.matchAll(/--test-coverage-exclude="([^"]+)"/g)].map((match) => match[1]),
  };
}

function validateCoverageContract({ trackedFiles, includes, excludes, coverageExclusions, scanExclusions }) {
  const problems = [];
  const checkPatternList = (label, patterns) => {
    if (patterns.length === 0) problems.push(`${label} is empty`);
    if (new Set(patterns).size !== patterns.length) problems.push(`${label} has duplicate entries`);
    for (const pattern of patterns) {
      if (pattern === "" || pattern.includes("\\") || pattern.startsWith("/")) {
        problems.push(`${label} has invalid pattern '${pattern}'`);
      } else if (!trackedFiles.some((file) => globMatch(pattern, file))) {
        problems.push(`${label} pattern '${pattern}' matches no tracked file`);
      }
    }
  };

  checkPatternList("coverage include", includes);
  checkPatternList("coverage exclude", excludes);
  checkPatternList("coverage exclusions", coverageExclusions);

  const instrumented = trackedFiles.filter((file) => matchesAny(file, includes) && !matchesAny(file, excludes));
  for (const pattern of includes) {
    if (!instrumented.some((file) => globMatch(pattern, file))) {
      problems.push(`coverage include '${pattern}' has no instrumented file after excludes`);
    }
  }
  for (const file of instrumented) {
    if (/^test-.*\.mjs$/.test(path.posix.basename(file))) {
      problems.push(`test file '${file}' is in the coverage instrumentation set`);
    }
  }

  const coverageExcluded = trackedFiles.filter((file) => matchesAny(file, coverageExclusions));
  for (const file of coverageExcluded) {
    if (instrumented.includes(file)) problems.push(`coverage exclusion overlaps instrumentation on '${file}'`);
    if (matchesAny(file, scanExclusions)) problems.push(`coverage exclusion is already outside analysis scope: '${file}'`);
  }

  for (const file of trackedFiles) {
    if (!CODE_FILE_RE.test(file) || matchesAny(file, scanExclusions)) continue;
    if (!instrumented.includes(file) && !coverageExcluded.includes(file)) {
      problems.push(`code file '${file}' is neither instrumented nor in coverage exclusions`);
    }
  }

  const productPatterns = ["crates/consorsoffice-app/ui/*.js", "apps/hwp-studio/src/**/*.ts"];
  for (const file of trackedFiles) {
    if (!matchesAny(file, productPatterns)) continue;
    if (!instrumented.includes(file)) problems.push(`product file '${file}' is not instrumented`);
    if (coverageExcluded.includes(file)) problems.push(`product file '${file}' is excluded from coverage`);
  }
  return problems;
}

test("coverage exclusions are live, disjoint from instrumentation, and cover every uninstrumented code path", () => {
  const config = coverageConfiguration();
  assert.deepEqual(config.includes, [
    "crates/consorsoffice-app/ui/*.js",
    "apps/hwp-studio/src/**/*.ts",
    "scripts/*.mjs",
  ]);
  assert.deepEqual(config.excludes, ["scripts/test-*.mjs"]);
  assert.equal(config.properties.get("sonar.javascript.lcov.reportPaths"), "coverage/js.lcov");

  const coverageExclusions = splitCommaList(config.properties.get("sonar.coverage.exclusions"));
  const scanExclusions = splitCommaList(config.properties.get("sonar.exclusions"));
  assert.ok(
    coverageExclusions.includes("crates/consorsoffice-app/ui/vendor/**"),
    "vendored browser builds stay out of the coverage denominator",
  );
  assert.ok(
    coverageExclusions.includes("scripts/linux-gui-smoke/**"),
    "scheduled GUI smoke harness stays out of the coverage denominator",
  );
  assert.ok(
    coverageExclusions.includes("apps/hwp-studio/vite.candidate.config.ts"),
    "candidate Vite build config stays out of the coverage denominator",
  );
  assert.deepEqual(
    validateCoverageContract({
      trackedFiles: listTrackedFiles(),
      includes: config.includes,
      excludes: config.excludes,
      coverageExclusions,
      scanExclusions,
    }),
    [],
  );
});

test("coverage contract validation rejects stale patterns, overlaps, product exclusions, and missing paths", () => {
  const base = {
    trackedFiles: [
      "scripts/keep.mjs",
      "scripts/test-a.mjs",
      "scripts/nested/helper.mjs",
      "apps/hwp-studio/src/product.ts",
      "apps/hwp-studio/src/config.js",
      "generated/bundle.js",
    ],
    includes: ["apps/hwp-studio/src/**/*.ts", "scripts/*.mjs"],
    excludes: ["scripts/test-*.mjs"],
    scanExclusions: ["generated/**"],
  };
  const validExclusions = ["scripts/test-*.mjs", "scripts/nested/**", "apps/hwp-studio/src/config.js"];
  assert.deepEqual(
    validateCoverageContract({ ...base, coverageExclusions: validExclusions }),
    [],
  );

  const stale = validateCoverageContract({
    ...base,
    coverageExclusions: [...validExclusions, "scripts/gone/**"],
  });
  assert.ok(stale.some((problem) => problem.includes("scripts/gone/**") && problem.includes("matches no tracked file")));

  const overlap = validateCoverageContract({
    ...base,
    coverageExclusions: [...validExclusions, "apps/hwp-studio/src/product.ts"],
  });
  assert.ok(overlap.some((problem) => problem.includes("overlaps instrumentation on 'apps/hwp-studio/src/product.ts'")));
  assert.ok(overlap.some((problem) => problem.includes("product file 'apps/hwp-studio/src/product.ts' is excluded from coverage")));

  const missing = validateCoverageContract({
    ...base,
    coverageExclusions: ["scripts/test-*.mjs", "apps/hwp-studio/src/config.js"],
  });
  assert.ok(
    missing.some((problem) => problem.includes("scripts/nested/helper.mjs") && problem.includes("neither instrumented nor in coverage exclusions")),
  );

  const outsideScope = validateCoverageContract({
    ...base,
    coverageExclusions: [...validExclusions, "generated/**"],
  });
  assert.ok(outsideScope.some((problem) => problem.includes("already outside analysis scope: 'generated/bundle.js'")));
});

test("CI shard upload, merge, report path, and static analysis guard stay wired without a local threshold", () => {
  const config = coverageConfiguration();
  const reportPath = config.properties.get("sonar.javascript.lcov.reportPaths");
  const reportDir = path.posix.dirname(reportPath);
  const shardCount = config.shards.length;

  assert.deepEqual(
    config.shards,
    Array.from({ length: shardCount }, (_, index) => index + 1),
    "shards are numbered 1..n",
  );
  assert.match(
    config.nodeTests,
    /name:\s*js-coverage-lcov-\$\{\{\s*matrix\.shard\s*\}\}\n\s+path:\s*coverage\/js-\$\{\{\s*matrix\.shard\s*\}\}\.lcov\n\s+retention-days:\s*\d+\n\s+if-no-files-found:\s*error/,
    "each shard artifact fails when its lcov report is missing",
  );

  const steps = stepBlocks(config.sonar);
  const download = steps.find((step) => step.includes("actions/download-artifact@"));
  assert.ok(download, "sonar downloads the shard artifacts");
  assert.match(download, /if:\s*env\.SONAR_TOKEN != ''/);
  assert.match(download, /pattern:\s*js-coverage-lcov-\*/);
  assert.match(download, /merge-multiple:\s*true/);
  const downloadPath = /^\s+path:\s*(\S+)\s*$/m.exec(download)?.[1];
  assert.equal(downloadPath, reportDir, "downloaded reports land in the declared report directory");

  const merge = steps.find((step) => /run:\s*node scripts\/merge-lcov\.mjs/.test(step));
  assert.ok(merge, "sonar merges the shard reports");
  assert.match(merge, /if:\s*env\.SONAR_TOKEN != ''/);
  const mergeArgs = merge.match(/node scripts\/merge-lcov\.mjs\s+(\S+)((?:\s+\S+)+)/);
  assert.ok(mergeArgs, "merge command names an output and inputs");
  assert.equal(mergeArgs[1], reportPath, "merge output matches the declared report path");
  assert.deepEqual(
    mergeArgs[2].trim().split(/\s+/),
    config.shards.map((shard) => path.posix.join(reportDir, `js-${shard}.lcov`)),
    "merge reads exactly one report per shard",
  );

  assert.match(readText(path.join(REPO, ".gitignore")), /^\/coverage\/$/m, "coverage output directory is gitignored");
  const analysisKeys = [...config.properties.keys()].filter((key) => /qualitygate|threshold/i.test(key));
  assert.deepEqual(analysisKeys, [], "coverage gate thresholds stay in the hosted analysis settings");
  const scan = steps.find((step) => step.includes("name: Run the static analysis scan"));
  assert.ok(scan);
  assert.doesNotMatch(scan, /qualitygate/i, "scan does not wait for a quality gate verdict");
});

test("coverage shard count matches the property comment and development guide", () => {
  const config = coverageConfiguration();
  const shardCount = config.shards.length;
  const commentLine = config.propertiesText.split("\n").find((line) => line.startsWith("# CI의 Node 시험이 만드는 lcov 보고서."));
  assert.ok(commentLine, "properties explain the lcov report source");
  assert.ok(commentLine.includes(`node-tests 작업 ${shardCount}개`), "lcov comment explains the shard artifact count");
  assert.ok(commentLine.includes("scripts/merge-lcov.mjs"), "lcov comment names the merge script");

  const development = readText(path.join(REPO, "docs/DEVELOPMENT.md"));
  const fullGateLine = development.split("\n").find((line) => line.includes("ci-full.yml` (야간·릴리스 전 전체 게이트"));
  assert.ok(fullGateLine, "development guide describes the full gate");
  assert.ok(fullGateLine.includes(`${shardCount}샤드 \`node-tests\`+\`sonar\` 커버리지 병합`), "guide matches the CI shard count");
});
