import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PROPERTIES_FILE = "sonar-project.properties";
const PROPERTY_KEY_RE = /^[A-Za-z][A-Za-z0-9_.-]*$/;
const RULE_KEY_RE = /^[a-z][a-z0-9]*:[A-Za-z]\d+$/;
const PATH_SEGMENT_RE = /^[A-Za-z0-9_.*@+-]+$/;

const REQUIRED_KEYS = [
  "sonar.organization",
  "sonar.projectKey",
  "sonar.sourceEncoding",
  "sonar.sources",
  "sonar.exclusions",
  "sonar.cpd.exclusions",
  "sonar.issue.ignore.multicriteria",
  "sonar.javascript.lcov.reportPaths",
  "sonar.coverage.exclusions",
];

const PATH_LIST_KEY_RE = /^sonar\.(?:sources|tests|inclusions|exclusions|cpd\.exclusions|coverage\.exclusions)$/;

const SEMGREP_BUILTIN_DEFAULTS = new Set([
  "test/",
  "tests/",
  "*_test.go",
  "node_modules/",
  "vendor/",
  "*.min.js",
  "*.min.css",
  ".git/",
  "target/",
]);

function parseProperties(text) {
  const entries = [];
  const seen = new Map();
  const problems = [];
  const lines = text.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const lineNo = index + 1;
    if (line === "" || line.startsWith("#")) continue;
    if (line.trim() === "") {
      problems.push(`line ${lineNo}: whitespace-only line`);
      continue;
    }
    if (/^\s/.test(line)) {
      problems.push(`line ${lineNo}: leading whitespace before key`);
      continue;
    }
    if (/[ \t]$/.test(line)) {
      problems.push(`line ${lineNo}: trailing whitespace`);
      continue;
    }
    const separator = line.indexOf("=");
    if (separator <= 0) {
      problems.push(`line ${lineNo}: expected key=value`);
      continue;
    }
    const key = line.slice(0, separator);
    const value = line.slice(separator + 1);
    if (!PROPERTY_KEY_RE.test(key)) {
      problems.push(`line ${lineNo}: invalid property key '${key}'`);
      continue;
    }
    if (value === "") {
      problems.push(`line ${lineNo}: empty value for ${key}`);
      continue;
    }
    if (seen.has(key)) {
      problems.push(`line ${lineNo}: duplicate key ${key} (first at line ${seen.get(key)})`);
      continue;
    }
    seen.set(key, lineNo);
    entries.push({ line: lineNo, key, value });
  }
  return { entries, problems };
}

function splitList(value, label, problems) {
  const items = value.split(",");
  for (const item of items) {
    if (item === "") problems.push(`${label}: empty list entry`);
    else if (item !== item.trim()) problems.push(`${label}: entry '${item}' has surrounding whitespace`);
  }
  return items.filter(Boolean);
}

function pathPatternProblem(pattern) {
  if (typeof pattern !== "string" || pattern === "") return "empty path";
  if (pattern !== pattern.trim()) return "surrounding whitespace";
  if (pattern.includes("\\")) return "backslash path separator";
  if (pattern.startsWith("/") || /^[A-Za-z]:/.test(pattern) || pattern.startsWith("~")) {
    return "must be repository-relative";
  }
  if (pattern === ".") return null;
  for (const segment of pattern.split("/")) {
    if (segment === "") return "empty path segment";
    if (segment === "." || segment === "..") return `dot segment '${segment}'`;
    if (segment.includes("**")) {
      if (segment !== "**") return `malformed glob segment '${segment}'`;
      continue;
    }
    if (!PATH_SEGMENT_RE.test(segment)) return `invalid path segment '${segment}'`;
  }
  return null;
}

function literalPrefix(pattern) {
  const segments = [];
  for (const segment of pattern.split("/")) {
    if (segment.includes("*")) break;
    segments.push(segment);
  }
  return segments.length > 0 ? segments.join("/") : ".";
}

function isGitignoredPath(root, rel) {
  const ignoreFile = path.join(root, ".gitignore");
  if (!fs.existsSync(ignoreFile)) return false;
  const normalizedRel = rel.replace(/^\/+|\/+$/g, "");
  for (const raw of readText(ignoreFile).split("\n")) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#") || line.startsWith("!")) continue;
    const entry = line.replace(/^\/+/, "").replace(/\/+$/, "");
    if (entry === "") continue;
    if (normalizedRel === entry || normalizedRel.startsWith(`${entry}/`)) return true;
  }
  return false;
}

function pathPatternExists(root, pattern) {
  if (pattern === ".") return fs.existsSync(root);
  const prefix = literalPrefix(pattern);
  if (fs.existsSync(path.join(root, prefix))) return true;
  return pattern.includes("*") && isGitignoredPath(root, prefix);
}

function validateProperties(root, text) {
  const { entries, problems } = parseProperties(text);
  const byKey = new Map(entries.map((entry) => [entry.key, entry]));
  for (const key of REQUIRED_KEYS) {
    if (!byKey.has(key)) problems.push(`missing required key ${key}`);
  }
  const encoding = byKey.get("sonar.sourceEncoding");
  if (encoding && encoding.value !== "UTF-8") {
    problems.push(`line ${encoding.line}: sonar.sourceEncoding must be UTF-8`);
  }

  for (const entry of entries) {
    if (PATH_LIST_KEY_RE.test(entry.key)) {
      for (const item of splitList(entry.value, `line ${entry.line}: ${entry.key}`, problems)) {
        const patternProblem = pathPatternProblem(item);
        if (patternProblem) {
          problems.push(`line ${entry.line}: ${entry.key} path '${item}' ${patternProblem}`);
        } else if (!pathPatternExists(root, item)) {
          problems.push(`line ${entry.line}: ${entry.key} references missing path '${item}'`);
        }
      }
    }
    if (entry.key === "sonar.javascript.lcov.reportPaths") {
      for (const item of splitList(entry.value, `line ${entry.line}: ${entry.key}`, problems)) {
        const patternProblem = pathPatternProblem(item);
        if (patternProblem) {
          problems.push(`line ${entry.line}: ${entry.key} path '${item}' ${patternProblem}`);
        } else if (!isGitignoredPath(root, item)) {
          problems.push(`line ${entry.line}: ${entry.key} output '${item}' must be inside a gitignored directory`);
        }
      }
    }
  }

  const criteriaKeys = entries.filter((entry) => entry.key.startsWith("sonar.issue.ignore.multicriteria."));
  const listEntry = byKey.get("sonar.issue.ignore.multicriteria");
  if (listEntry) {
    const ids = splitList(listEntry.value, `line ${listEntry.line}: sonar.issue.ignore.multicriteria`, problems);
    if (new Set(ids).size !== ids.length) {
      problems.push(`line ${listEntry.line}: duplicate criteria id in list`);
    }
    const defined = new Map();
    for (const entry of criteriaKeys) {
      const match = /^sonar\.issue\.ignore\.multicriteria\.([^.]+)\.([^.]+)$/.exec(entry.key);
      if (!match) {
        problems.push(`line ${entry.line}: malformed criteria key '${entry.key}'`);
        continue;
      }
      const [, id, prop] = match;
      if (!/^e\d+$/.test(id)) {
        problems.push(`line ${entry.line}: criteria id '${id}' must match e<number>`);
        continue;
      }
      if (prop !== "ruleKey" && prop !== "resourceKey") {
        problems.push(`line ${entry.line}: unknown criteria property '${prop}'`);
        continue;
      }
      const record = defined.get(id) ?? {};
      if (record[prop]) problems.push(`line ${entry.line}: duplicate criteria property ${id}.${prop}`);
      record[prop] = entry;
      defined.set(id, record);
    }
    const definedOrder = [...defined.keys()];
    if (ids.length === definedOrder.length && ids.some((id, index) => id !== definedOrder[index])) {
      problems.push("sonar.issue.ignore.multicriteria list order must match the criteria definitions");
    }
    for (const id of ids) {
      const record = defined.get(id);
      if (!record) {
        problems.push(`criteria ${id} is listed but not defined`);
        continue;
      }
      for (const prop of ["ruleKey", "resourceKey"]) {
        if (!record[prop]) problems.push(`criteria ${id} is missing ${prop}`);
      }
    }
    for (const id of definedOrder) {
      if (!ids.includes(id)) problems.push(`criteria ${id} is defined but not listed`);
    }
    const seenPairs = new Set();
    for (const [id, record] of defined) {
      if (record.ruleKey) {
        const rule = record.ruleKey.value;
        if (!RULE_KEY_RE.test(rule)) {
          problems.push(`line ${record.ruleKey.line}: criteria ${id} invalid ruleKey '${rule}'`);
        }
      }
      if (!record.resourceKey) continue;
      const resource = record.resourceKey.value;
      const patternProblem = pathPatternProblem(resource);
      if (patternProblem) {
        problems.push(`line ${record.resourceKey.line}: criteria ${id} resourceKey '${resource}' ${patternProblem}`);
      } else if (!pathPatternExists(root, resource)) {
        problems.push(`line ${record.resourceKey.line}: criteria ${id} resourceKey references missing path '${resource}'`);
      }
      if (record.ruleKey) {
        const pair = `${record.ruleKey.value}\u0000${resource}`;
        if (seenPairs.has(pair)) problems.push(`criteria ${id} duplicates ${record.ruleKey.value} on ${resource}`);
        seenPairs.add(pair);
      }
    }
  } else if (criteriaKeys.length > 0) {
    problems.push("sonar.issue.ignore.multicriteria definitions exist without the criteria id list");
  }
  return problems;
}

function validateSemgrepIgnore(root, text) {
  const problems = [];
  const lines = text.split("\n");
  const seen = new Set();
  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index];
    const line = raw.trim();
    const lineNo = index + 1;
    if (line === "" || line.startsWith("#")) continue;
    if (raw !== line) problems.push(`line ${lineNo}: surrounding whitespace around ignore rule`);
    if (seen.has(line)) problems.push(`line ${lineNo}: duplicate ignore rule '${line}'`);
    seen.add(line);
    if (SEMGREP_BUILTIN_DEFAULTS.has(line)) continue;
    const negated = line.startsWith("!");
    const pattern = negated ? line.slice(1) : line;
    if (negated) {
      problems.push(`line ${lineNo}: repository ignore rules rely on a built-in negation`);
      continue;
    }
    const directory = pattern.endsWith("/");
    const rel = directory ? pattern.slice(0, -1) : pattern;
    const relProblem = pathPatternProblem(rel);
    if (relProblem) {
      problems.push(`line ${lineNo}: ignore path '${pattern}' ${relProblem}`);
      continue;
    }
    if (directory) {
      if (!fs.existsSync(path.join(root, rel)) && !isGitignoredPath(root, rel)) {
        problems.push(`line ${lineNo}: ignore path '${pattern}' references missing directory`);
      }
    } else if (pattern.includes("*")) {
      if (!pathPatternExists(root, pattern)) {
        problems.push(`line ${lineNo}: ignore pattern '${pattern}' has no live prefix`);
      }
    } else if (!fs.existsSync(path.join(root, pattern))) {
      problems.push(`line ${lineNo}: ignore path '${pattern}' references missing file`);
    }
  }
  return problems;
}

function jobsOf(text) {
  const start = text.indexOf("\njobs:\n");
  assert.ok(start >= 0, "workflow defines jobs:");
  return text
    .slice(start + 1)
    .split(/\n(?= {2}[a-z][\w-]*:\s*(?:#.*)?\n)/)
    .slice(1);
}

function jobOf(text, name) {
  const job = jobsOf(text).find((candidate) => candidate.startsWith(`  ${name}:`));
  assert.ok(job, `workflow defines job ${name}`);
  return job;
}

function stepBlocks(job, indent = 6) {
  const lines = job.split("\n");
  const marker = new RegExp(`^ {${indent}}- `);
  const starts = [];
  for (let index = 0; index < lines.length; index += 1) {
    if (marker.test(lines[index])) starts.push(index);
  }
  return starts.map((start, index) => {
    const end = index + 1 < starts.length ? starts[index + 1] : lines.length;
    return lines.slice(start, end).join("\n");
  });
}

function triggerBlock(text) {
  const start = text.indexOf("\non:");
  const end = text.indexOf("\njobs:\n");
  assert.ok(start >= 0 && end > start, "workflow defines on: and jobs:");
  return text.slice(start + 1, end);
}

test("static analysis properties parse cleanly and declare UTF-8 source encoding", () => {
  const { entries, problems } = parseProperties(readText(path.join(REPO, PROPERTIES_FILE)));
  assert.deepEqual(problems, []);
  const byKey = new Map(entries.map((entry) => [entry.key, entry.value]));
  assert.equal(byKey.get("sonar.sourceEncoding"), "UTF-8");
  assert.deepEqual(validateProperties(REPO, readText(path.join(REPO, PROPERTIES_FILE))), []);
});

test("static analysis exclusions and ignore criteria reference only live or generated paths", () => {
  const text = readText(path.join(REPO, PROPERTIES_FILE));
  assert.deepEqual(validateProperties(REPO, text), []);
  assert.equal(
    text.includes("crates/consorsoffice-formats/assets"),
    false,
    "deleted legacy binary asset directory must not remain in exclusions",
  );
  assert.deepEqual(validateSemgrepIgnore(REPO, readText(path.join(REPO, ".semgrepignore"))), []);
  const gitignore = readText(path.join(REPO, ".gitignore"));
  assert.match(gitignore, /^crates\/consorsoffice-app\/ui\/hwp-studio\/$/m, "generated editor bundle stays ignored");
  assert.match(gitignore, /^\/target\*\/$/m, "Cargo output stays ignored");
});

test("static analysis property validation rejects deleted paths, malformed globs, and mismatched criteria", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "eo-static-config-"));
  try {
    fs.writeFileSync(path.join(dir, ".gitignore"), "build/\ncoverage/\n");
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
    fs.writeFileSync(path.join(dir, "src/keep.rs"), "");
    fs.writeFileSync(path.join(dir, "src/a.js"), "");
    fs.writeFileSync(path.join(dir, "scripts/test-a.mjs"), "");

    const valid = [
      "sonar.organization=example",
      "sonar.projectKey=Example_Project",
      "sonar.sourceEncoding=UTF-8",
      "sonar.sources=.",
      "sonar.exclusions=build/**",
      "sonar.cpd.exclusions=src/keep.rs",
      "sonar.issue.ignore.multicriteria=e1",
      "sonar.issue.ignore.multicriteria.e1.ruleKey=javascript:S1234",
      "sonar.issue.ignore.multicriteria.e1.resourceKey=src/a.js",
      "sonar.javascript.lcov.reportPaths=coverage/js.lcov",
      "sonar.coverage.exclusions=scripts/test-*.mjs",
    ].join("\n");
    assert.deepEqual(validateProperties(dir, valid), []);

    const missingEncoding = valid.replace("sonar.sourceEncoding=UTF-8\n", "");
    assert.ok(
      validateProperties(dir, missingEncoding).some((problem) => problem.includes("missing required key sonar.sourceEncoding")),
    );
    const wrongEncoding = valid.replace("sonar.sourceEncoding=UTF-8", "sonar.sourceEncoding=EUC-KR");
    assert.ok(validateProperties(dir, wrongEncoding).some((problem) => problem.includes("must be UTF-8")));
    const staleExclusion = valid.replace("sonar.exclusions=build/**", "sonar.exclusions=build/**,crates/missing/assets/**");
    assert.ok(
      validateProperties(dir, staleExclusion).some((problem) => problem.includes("references missing path 'crates/missing/assets/**'")),
    );
    const escapingPath = valid.replace("sonar.exclusions=build/**", "sonar.exclusions=../outside/**");
    assert.ok(
      validateProperties(dir, escapingPath).some((problem) => /repository-relative|dot segment/.test(problem)),
    );
    const missingRuleKey = valid.replace("sonar.issue.ignore.multicriteria.e1.ruleKey=javascript:S1234\n", "");
    assert.ok(
      validateProperties(dir, missingRuleKey).some((problem) => problem.includes("criteria e1 is missing ruleKey")),
    );
    const mismatch = valid
      .replace("sonar.issue.ignore.multicriteria=e1", "sonar.issue.ignore.multicriteria=e1,e2")
      .concat(
        "\nsonar.issue.ignore.multicriteria.e2.ruleKey=javascript:S1234",
        "\nsonar.issue.ignore.multicriteria.e2.resourceKey=src/a.js",
      );
    assert.ok(validateProperties(dir, mismatch).some((problem) => problem.includes("duplicates javascript:S1234")));
    const badRule = valid.replace("javascript:S1234", "not-a-rule");
    assert.ok(validateProperties(dir, badRule).some((problem) => problem.includes("invalid ruleKey")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("CI full workflow wires the merged coverage report into the guarded static analysis scan", () => {
  const workflow = readText(path.join(REPO, ".github/workflows/ci-full.yml"));
  const sonar = jobOf(workflow, "sonar");
  const propertiesText = readText(path.join(REPO, PROPERTIES_FILE));
  const { entries } = parseProperties(propertiesText);
  const lcovPath = entries.find((entry) => entry.key === "sonar.javascript.lcov.reportPaths")?.value;
  assert.ok(lcovPath, "properties declare the coverage report path");

  assert.match(sonar, /^\s{4}env:\n(?:\s{6}.*\n)*?\s{6}SONAR_TOKEN:\s*\$\{\{\s*secrets\.SONAR_TOKEN\s*\}\}/m);
  assert.match(sonar, /fetch-depth:\s*0/);
  assert.match(sonar, /persist-credentials:\s*false/);
  assert.match(sonar, /pattern:\s*js-coverage-lcov-\*/);
  assert.match(sonar, /merge-multiple:\s*true/);
  const downloadPath = /^\s{10}path:\s*(\S+)\s*$/m.exec(sonar)?.[1];
  assert.equal(downloadPath, path.posix.dirname(lcovPath), "downloaded shard reports land beside the declared lcov path");

  const merge = sonar.match(/node scripts\/merge-lcov\.mjs\s+(\S+)/);
  assert.ok(merge, "sonar job merges the shard reports");
  assert.equal(merge[1], lcovPath, "merge output matches the declared coverage report path");

  const steps = stepBlocks(sonar);
  assert.ok(steps.length >= 5, "sonar job declares checkout, setup, download, merge, and scan steps");
  for (const step of steps) {
    assert.match(step, /^\s+if:\s*env\.SONAR_TOKEN != ''/m, "every sonar step stays behind the token guard");
  }
  const scanStep = steps.find((step) => step.includes("name: Run the static analysis scan"));
  assert.ok(scanStep, "sonar job runs the static analysis scan");
  assert.match(
    scanStep,
    /uses:\s*[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+@[0-9a-f]{40}\s+#\s+v\S+/,
    "scan action is pinned to a commit SHA",
  );
  assert.doesNotMatch(scanStep, /qualitygate/i, "scan waits for no quality gate verdict");
  assert.doesNotMatch(propertiesText, /qualitygate/i, "properties do not request a quality gate verdict");
});

test("security workflow keeps both scans read-only, artifact-only, and pinned", () => {
  const workflow = readText(path.join(REPO, ".github/workflows/security.yml"));
  const trigger = triggerBlock(workflow);
  assert.match(trigger, /^ {2}push:\n {4}branches:\n {6}- main[ \t]*$/m);
  const pullRequestTypes = /^ {2}pull_request:\n(?: {4}.*\n)*? {4}types:\s*\[([^\]]+)\]/m.exec(trigger);
  assert.ok(pullRequestTypes, "security workflow listens to pull_request types");
  assert.deepEqual(
    pullRequestTypes[1].split(",").map((item) => item.trim()),
    ["opened", "synchronize", "reopened", "ready_for_review"],
  );
  assert.match(trigger, /^ {2}workflow_dispatch:[ \t]*$/m);
  assert.doesNotMatch(trigger, /^ {2}(?:schedule|workflow_call):/m);

  assert.match(workflow, /^permissions:\n {2}contents: read[ \t]*$/m);
  assert.doesNotMatch(workflow, /^[ \t]+\w+:[ \t]*write[ \t]*$/m);
  assert.doesNotMatch(workflow, /\bsecrets\./);
  assert.doesNotMatch(workflow, /upload-sarif/);

  const securityJobs = jobsOf(workflow).map((job) => job.match(/^ {2}([\w-]+):/)[1]);
  assert.deepEqual(securityJobs, ["trivy", "semgrep"]);
  assert.equal((workflow.match(/^[ \t]+submodules:[ \t]*false[ \t]*$/gm) ?? []).length, 2, "both jobs skip submodule checkout");

  const trivy = jobOf(workflow, "trivy");
  assert.match(trivy, /version:\s*v\d+\.\d+\.\d+/);
  assert.match(trivy, /scan-type:\s*fs/);
  assert.match(trivy, /scan-ref:\s*\./);
  assert.match(trivy, /scanners:\s*vuln,secret,misconfig/);
  assert.match(trivy, /severity:\s*CRITICAL,HIGH/);
  assert.match(trivy, /ignore-unfixed:\s*true/);
  assert.match(trivy, /exit-code:\s*"1"/);
  assert.match(trivy, /format:\s*sarif/);
  assert.match(trivy, /output:\s*trivy\.sarif/);
  assert.match(trivy, /skip-dirs:.*\*\*\/target.*\*\*\/node_modules/);
  assert.match(trivy, /name:\s*trivy-sarif\n[ \t]+path:\s*trivy\.sarif/);

  const semgrep = jobOf(workflow, "semgrep");
  assert.match(semgrep, /SEMGREP_VERSION:\s*"\d+\.\d+\.\d+"/);
  assert.ok(
    semgrep.includes(
      '"$RUNNER_TEMP/semgrep-venv/bin/pip" install --quiet --disable-pip-version-check --retries 3 --timeout 30 "semgrep==$SEMGREP_VERSION"',
    ),
    "Semgrep is installed at the pinned version",
  );
  assert.ok(semgrep.includes('"$RUNNER_TEMP/semgrep-venv/bin/semgrep" scan'));
  assert.match(semgrep, /--sarif-output\s+semgrep\.sarif/);
  assert.match(semgrep, /--error/);
  assert.match(semgrep, /uses:\s*\.\/\.github\/actions\/setup-node-ci/);
  assert.match(semgrep, /if: always\(\) && !cancelled\(\)[\s\S]*node scripts\/drop-suppressed-sarif\.mjs semgrep\.sarif/);
  assert.match(semgrep, /name:\s*semgrep-sarif\n[ \t]+path:\s*semgrep\.sarif\n[ \t]+if-no-files-found:\s*ignore/);
  assert.match(trivy, /^\s+skip-dirs:\s+"\*\*\/target,\*\*\/node_modules"\s*$/m);
  assert.match(trivy, /^\s+output:\s+trivy\.sarif\s*$/m);
  assert.match(trivy, /^\s+exit-code:\s+"1"\s*$/m);
  assert.match(trivy, /name:\s*trivy-sarif\n[ \t]+path:\s*trivy\.sarif\n[ \t]+if-no-files-found:\s*ignore/);
  assert.equal((semgrep.match(/^[ \t]+if:\s*always\(\)\s*&&\s*!cancelled\(\)[ \t]*$/gm) ?? []).length, 2);
  assert.equal((semgrep.match(/^[ \t]+if:\s*always\(\)[ \t]*$/gm) ?? []).length, 1);
});
