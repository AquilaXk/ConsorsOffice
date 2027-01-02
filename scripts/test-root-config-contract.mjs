import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { resolveGitExecutable } from "./git-utils.mjs";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const GIT = resolveGitExecutable();
const compareCodeUnits = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const ROOT_CONFIG_FILES = [
  ".gitattributes",
  ".gitignore",
  ".editorconfig",
  ".nvmrc",
  ".semgrepignore",
  ".githooks/pre-push",
  ".github/rust-toolchain-version",
  "rust-toolchain.toml",
  "package.json",
  ".cargo/config.toml",
  "clippy.toml",
  "sonar-project.properties",
];

function git(args, { input, allowFailure = false } = {}) {
  const result = spawnSync(GIT, args, { cwd: REPO, encoding: "utf8", input, maxBuffer: 64 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (!allowFailure && result.status !== 0) {
    assert.fail(`git ${args.join(" ")} failed (${result.status}): ${result.stderr}`);
  }
  return result;
}

function parseCheckAttr(output) {
  const byPath = new Map();
  for (const line of output.split("\n")) {
    if (line === "") continue;
    const match = /^(.+): (text|eol): (.*)$/.exec(line);
    assert.ok(match, `unexpected git check-attr line: ${line}`);
    const [, rel, attr, value] = match;
    if (!byPath.has(rel)) byPath.set(rel, {});
    byPath.get(rel)[attr] = value;
  }
  return byPath;
}

function checkAttr(paths) {
  return parseCheckAttr(git(["check-attr", "text", "eol", "--", ...paths]).stdout);
}

test("root configuration files exist and use LF line endings", () => {
  for (const rel of ROOT_CONFIG_FILES) {
    const full = path.join(REPO, rel);
    assert.ok(fs.existsSync(full), `missing root configuration file ${rel}`);
    assert.ok(!fs.readFileSync(full, "utf8").includes("\r"), `${rel} must use LF line endings`);
  }
});

test(".gitattributes rules are well formed and every literal path or prefix exists", () => {
  const lines = readText(path.join(REPO, ".gitattributes")).split("\n");
  let ruleCount = 0;
  for (const [index, raw] of lines.entries()) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const [pattern, ...attrs] = line.split(/\s+/);
    assert.ok(pattern, `.gitattributes:${index + 1} is missing a pattern`);
    assert.ok(attrs.length > 0, `.gitattributes:${index + 1} is missing attributes for ${pattern}`);
    for (const attr of attrs) {
      assert.match(attr, /^(?:-text|text|eol=(?:lf|crlf)|diff(?:=[a-z]+)?|-?whitespace|binary)$/, `.gitattributes:${index + 1} has unexpected attribute ${attr}`);
    }
    ruleCount += 1;
    const wildcard = pattern.search(/[*?[{]/);
    if (wildcard < 0) {
      assert.ok(fs.existsSync(path.join(REPO, pattern)), `.gitattributes:${index + 1} names missing path ${pattern}`);
    } else if (wildcard > 0) {
      const prefix = pattern.slice(0, wildcard);
      const dir = prefix.endsWith("/") ? prefix.slice(0, -1) : path.posix.dirname(prefix);
      assert.ok(fs.existsSync(path.join(REPO, dir)), `.gitattributes:${index + 1} has missing base directory ${dir}`);
    }
  }
  assert.ok(ruleCount >= 15, `expected the full attribute contract, found ${ruleCount} rules`);
});

test(".gitattributes pins LF for root configuration and source files while keeping byte-exact artifacts raw", () => {
  const lfPaths = [
    ...ROOT_CONFIG_FILES,
    "scripts/check-prepush.mjs",
    "Cargo.toml",
    "Cargo.lock",
    "crates/consorsoffice-app/src/lib.rs",
    "crates/consorsoffice-app/ui/sheet-grid.js",
    "crates/consorsoffice-app/ui/shell.css",
    "crates/consorsoffice-app/ui/index.html",
    "crates/consorsoffice-desktop/linux/consorsoffice.desktop",
    "crates/consorsoffice-desktop/linux/com.aquilaxk.consorsoffice.metainfo.xml",
    "crates/consorsoffice-desktop/linux/rpm-post-remove.sh",
    "scripts/check-windows-webview2.ps1",
    "docs-site/src/content.config.ts",
    ".github/workflows/ci.yml",
    "README.md",
  ];
  const attrs = checkAttr(lfPaths);
  for (const rel of lfPaths) {
    assert.equal(attrs.get(rel)?.text, "set", `${rel} must be marked as text`);
    assert.equal(attrs.get(rel)?.eol, "lf", `${rel} must be checked out with LF`);
  }
  const futureShell = checkAttr(["scripts/example.sh"]).get("scripts/example.sh");
  assert.equal(futureShell?.text, "set", "shell scripts must be marked as text");
  assert.equal(futureShell?.eol, "lf", "shell scripts must be checked out with LF");

  const rawPaths = [
    "assets/fonts/PretendardVariable.woff2",
    "assets/fonts/FONTS.md",
    "crates/consorsoffice-app/ui/vendor/mathlive/mathlive.mjs",
    "fixtures/real-corpus/rtf/rtf-001.rtf",
    "fixtures/real-corpus/manifest.json",
  ];
  const rawAttrs = checkAttr(rawPaths);
  for (const rel of rawPaths) {
    assert.equal(rawAttrs.get(rel)?.text, "unset", `${rel} must stay byte-exact`);
  }
});

test("only the declared vendored, font and corpus paths opt out of line ending conversion", () => {
  const tracked = git(["ls-files"]).stdout.split("\n").filter(Boolean);
  const output = git(["check-attr", "--stdin", "text"], { input: `${tracked.join("\n")}\n` }).stdout;
  const allowedPrefixes = ["assets/fonts/", "crates/consorsoffice-app/ui/vendor/", "fixtures/real-corpus/"];
  const unset = [];
  for (const line of output.split("\n")) {
    const match = /^(.+): text: unset$/.exec(line);
    if (match) unset.push(match[1]);
  }
  assert.ok(unset.length > 0, "expected byte-exact paths to opt out of normalization");
  for (const rel of unset) {
    assert.ok(allowedPrefixes.some((prefix) => rel.startsWith(prefix)), `${rel} opts out of LF normalization without a byte-exact contract`);
  }
});

test(".gitignore ignores documented local outputs and keeps tracked files and .env.example visible", () => {
  assert.match(readText(path.join(REPO, ".gitignore")), /^\.scratch\/$/m, "documented .scratch workspace must be ignored by the repository, not only local excludes");
  assert.equal(git(["ls-files", "-ci", "--exclude-standard"]).stdout.trim(), "", "tracked files must not match ignore rules");
  const ignored = [
    ".scratch/brief.md",
    ".scratch/pw/node_modules/pkg/index.js",
    ".worktrees/example/file.md",
    "tmp/file.txt",
    "target/debug/app",
    "target-wasm/debug/app.wasm",
    "crates/example/target/debug/app",
    "build/output.txt",
    "dist/bundle.js",
    "release-build/app",
    "ConsorsOffice.app/Contents/Info.plist",
    "ConsorsOffice-macos-arm64.dmg",
    "crates/consorsoffice-desktop/target/release/bundle/nsis/ConsorsOffice-windows-x64-setup.exe",
    "crates/consorsoffice-desktop/target/release/bundle/deb/ConsorsOffice-linux-x64.deb",
    ".env",
    ".env.local",
    "debug.log",
    "notes.local.md",
    "crates/consorsoffice-desktop/gen/schemas/schema.json",
    "crates/consorsoffice-desktop/permissions/schema.json",
    "apps/hwp-studio/node_modules/pkg/index.js",
    "crates/consorsoffice-app/ui/hwp-studio/index.html",
    "apps/quicklook/rust/target/debug/app",
    "coverage/lcov.info",
    "scripts/tauri-cli/node_modules/pkg/index.js",
    "docs-site/node_modules/pkg/index.js",
    "docs-site/dist/index.html",
    "docs-site/.astro/types.d.ts",
    "fuzz/target/debug/app",
    "fuzz/corpus/sample",
    "fuzz/artifacts/crash",
    "fuzz/coverage/lcov.info",
  ];
  for (const rel of ignored) {
    const result = git(["check-ignore", "--no-index", "-q", "--", rel], { allowFailure: true });
    assert.equal(result.status, 0, `${rel} must be ignored`);
  }
  for (const rel of [".env.example", "README.md", "docs/policy-decisions.md", "vendor/rhwp-core/package.json"]) {
    const result = git(["check-ignore", "--no-index", "-q", "--", rel], { allowFailure: true });
    assert.equal(result.status, 1, `${rel} must not be ignored`);
  }
});

test(".editorconfig declares one LF UTF-8 baseline with matching indentation for Rust and web sources", () => {
  const raw = fs.readFileSync(path.join(REPO, ".editorconfig"), "utf8");
  assert.ok(!raw.includes("\r"), ".editorconfig must use LF line endings");
  const sections = new Map();
  let current = null;
  let rootSeen = false;
  const allowedValues = {
    charset: new Set(["utf-8"]),
    end_of_line: new Set(["lf"]),
    insert_final_newline: new Set(["true"]),
    trim_trailing_whitespace: new Set(["true", "false"]),
    indent_style: new Set(["space", "tab"]),
    indent_size: new Set(["tab", "1", "2", "3", "4", "8"]),
  };
  for (const [index, rawLine] of raw.split("\n").entries()) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#") || line.startsWith(";")) continue;
    const header = /^\[([^\]]+)\]$/.exec(line);
    if (header) {
      current = header[1];
      assert.ok(!sections.has(current), `.editorconfig:${index + 1} duplicates section ${current}`);
      sections.set(current, new Map());
      continue;
    }
    const pair = /^([a-z_]+)\s*=\s*(.+)$/.exec(line);
    assert.ok(pair, `.editorconfig:${index + 1} is malformed: ${rawLine}`);
    const [, key, value] = pair;
    if (current === null) {
      assert.equal(key, "root", `.editorconfig:${index + 1} only root= belongs before the first section`);
      assert.equal(value, "true", ".editorconfig must declare root = true");
      rootSeen = true;
    } else {
      assert.ok(allowedValues[key], `.editorconfig:${index + 1} has unknown key ${key}`);
      assert.ok(allowedValues[key].has(value), `.editorconfig:${index + 1} has invalid ${key} value ${value}`);
      assert.ok(!sections.get(current).has(key), `.editorconfig:${index + 1} repeats ${key} in [${current}]`);
      sections.get(current).set(key, value);
    }
  }
  assert.ok(rootSeen, ".editorconfig must set root = true");
  assert.equal(sections.get("*")?.get("charset"), "utf-8");
  assert.equal(sections.get("*")?.get("end_of_line"), "lf");
  assert.equal(sections.get("*")?.get("insert_final_newline"), "true");
  for (const [name, props] of sections) {
    assert.notEqual(props.get("end_of_line"), "crlf", `[${name}] must not override the repository LF baseline`);
  }
  assert.equal(sections.get("*.rs")?.get("indent_style"), "space");
  assert.equal(sections.get("*.rs")?.get("indent_size"), "4");
  assert.equal(sections.get("*.{js,mjs,ts}")?.get("indent_style"), "space");
  assert.equal(sections.get("*.{js,mjs,ts}")?.get("indent_size"), "2");
  assert.equal(sections.get("*.{json,yml,css,html}")?.get("indent_size"), "2");
});

test(".nvmrc is the single Node pin and every workflow and action uses the same version", () => {
  const raw = fs.readFileSync(path.join(REPO, ".nvmrc"), "utf8");
  assert.ok(!raw.includes("\r"), ".nvmrc must use LF line endings");
  const version = raw.trim();
  assert.match(version, /^\d+(?:\.\d+){0,2}$/, ".nvmrc must hold one Node version");
  assert.ok(!fs.existsSync(path.join(REPO, ".node-version")), "no duplicate .node-version file; .nvmrc is the single Node pin");

  const workflowDir = path.join(REPO, ".github/workflows");
  const workflows = fs
    .readdirSync(workflowDir)
    .filter((name) => name.endsWith(".yml"))
    .sort(compareCodeUnits)
    .map((name) => `.github/workflows/${name}`);
  const actionDir = path.join(REPO, ".github/actions");
  const actions = fs
    .readdirSync(actionDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => `.github/actions/${entry.name}/action.yml`)
    .filter((rel) => fs.existsSync(path.join(REPO, rel)))
    .sort(compareCodeUnits);
  const declared = [];
  for (const rel of [...workflows, ...actions]) {
    for (const [index, line] of readText(path.join(REPO, rel)).split("\n").entries()) {
      const match = /^\s+node-version:\s*(.+?)\s*$/.exec(line);
      if (!match) continue;
      const value = match[1].replace(/^"(.*)"$/, "$1").replace(/^'(.*)'$/, "$1");
      if (value.startsWith("${{")) continue;
      declared.push({ rel, line: index + 1, value });
    }
  }
  assert.ok(declared.length >= 30, `expected literal Node pins in workflows and actions, found ${declared.length}`);
  for (const entry of declared) {
    assert.equal(entry.value, version, `${entry.rel}:${entry.line} pins Node ${entry.value} instead of .nvmrc ${version}`);
  }
  const setupAction = readText(path.join(REPO, ".github/actions/setup-node-ci/action.yml"));
  const defaultMatch = /node-version:\n\s+description:[^\n]*\n\s+required: false\n\s+default:\s*"([^"]+)"/.exec(setupAction);
  assert.ok(defaultMatch, "setup-node-ci must keep a node-version default");
  assert.equal(defaultMatch[1], version, "setup-node-ci default must match .nvmrc");
  assert.ok(readText(path.join(REPO, "README.md")).includes(`\`.nvmrc\`의 \`${version}\``), "README must name the .nvmrc version");
});

test("the pre-push hook stays executable and delegates to the tracked gate script", () => {
  const indexLine = git(["ls-files", "-s", "--", ".githooks/pre-push"]).stdout.trim();
  assert.match(indexLine, /^100755 /, ".githooks/pre-push must stay executable in the index");
  const hook = readText(path.join(REPO, ".githooks/pre-push"));
  assert.match(hook, /exec node scripts\/check-prepush\.mjs/);
  assert.ok(fs.existsSync(path.join(REPO, "scripts/check-prepush.mjs")));
});
