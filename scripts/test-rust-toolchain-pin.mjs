import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { readText } from "./test-support/read-text.mjs";

const repo = (path) => new URL(`../${path}`, import.meta.url);
const SETUP = "./.github/actions/setup-rust";
const version = readText(repo(".github/rust-toolchain-version")).trim();
const compareCodeUnits = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** Every file under .github as a repo-relative POSIX path. */
function githubFiles(prefix = ".github") {
  const out = [];
  const walk = (dirUrl, rel) => {
    for (const entry of fs.readdirSync(dirUrl, { withFileTypes: true })) {
      const childRel = `${rel}/${entry.name}`;
      if (entry.isDirectory()) walk(new URL(`${entry.name}/`, dirUrl), childRel);
      else out.push(childRel);
    }
  };
  walk(new URL(`../${prefix}/`, import.meta.url), prefix);
  return out.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

const rustWorkflowFiles = githubFiles()
  .filter((file) => file.startsWith(".github/workflows/") && /\.ya?ml$/.test(file))
  .filter((file) => !file.endsWith("/fuzz-smoke.yml"))
  .filter((file) => /\bcargo\b|rustup/.test(readText(repo(file))));

const semver = (text) => text.split(".").map((part) => Number(part));
const gte = (a, b) => {
  const left = semver(a);
  const right = semver(b);
  for (let i = 0; i < 3; i += 1) {
    const l = left[i] ?? 0;
    const r = right[i] ?? 0;
    if (l !== r) return l > r;
  }
  return true;
};


/** Splits a workflow into its jobs: [name, text]. */
function jobsOf(text) {
  const body = text.slice(text.indexOf("\njobs:\n") + 1);
  return body.split(/\n(?=  [a-z][\w-]*:\n)/).slice(1).map((job) => [job.match(/^ {2}([\w-]+):/)[1], job]);
}

const rustJobs = (text) =>
  jobsOf(text).filter(([, job]) => /\bcargo\b|build-quicklook-macos|prepare-desktop-build/.test(job));

/** Lists YAML files under a repository directory, recursively, in code-unit order. */
function listYamlFiles(relDir) {
  const files = [];
  const walk = (rel) => {
    const entries = fs
      .readdirSync(repo(rel), { withFileTypes: true })
      .sort((a, b) => compareCodeUnits(a.name, b.name));
    for (const entry of entries) {
      const child = `${rel}/${entry.name}`;
      if (entry.isDirectory()) walk(child);
      else if (/\.ya?ml$/.test(entry.name)) files.push(child);
    }
  };
  walk(relDir);
  return files;
}

function stripTomlComment(line) {
  let inString = false;
  let escaped = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
    } else if (ch === '"') {
      inString = true;
    } else if (ch === "#") {
      return line.slice(0, i);
    }
  }
  return line;
}

function parseTomlValue(raw, where) {
  const value = raw.trim();
  if (value === "") assert.fail(`${where}: empty TOML value`);
  if (value.startsWith('"')) {
    assert.match(value, /^"(?:[^"\\]|\\.)*"$/, `${where}: malformed TOML string`);
    return JSON.parse(value);
  }
  if (value.startsWith("[")) {
    assert.ok(value.endsWith("]"), `${where}: unclosed TOML array`);
    const inner = value.slice(1, -1).trim();
    if (!inner) return [];
    const parts = [];
    let start = 0;
    let inString = false;
    let escaped = false;
    for (let i = 0; i < inner.length; i += 1) {
      const ch = inner[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') inString = false;
      } else if (ch === '"') {
        inString = true;
      } else if (ch === ",") {
        parts.push(inner.slice(start, i).trim());
        start = i + 1;
      }
    }
    assert.ok(!inString, `${where}: unclosed TOML string in array`);
    parts.push(inner.slice(start).trim());
    assert.ok(parts.every(Boolean), `${where}: empty TOML array element`);
    return parts.map((part) => parseTomlValue(part, where));
  }
  if (value === "true" || value === "false") return value === "true";
  if (/^[+-]?\d+$/.test(value)) return Number(value);
  assert.fail(`${where}: unsupported TOML value '${value}'`);
}

/** Parses the strict TOML subset used by Cargo config files (tables, keys, strings, arrays, bools, ints). */
function parseCargoToml(text, label) {
  const root = {};
  const tables = new Map([["", root]]);
  let current = root;
  const sections = new Set();
  const unsafeKeys = new Set(["__proto__", "constructor", "prototype"]);
  const defineEntry = (target, key, value) => {
    Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
  };
  const lines = text.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const line = stripTomlComment(lines[index]).trim();
    if (!line) continue;
    const where = `${label}:${index + 1}`;
    if (line.startsWith("[")) {
      const header = /^\[\s*([A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*)\s*\]$/.exec(line);
      assert.ok(header, `${where}: malformed TOML table header`);
      assert.ok(!sections.has(header[1]), `${where}: duplicate TOML table [${header[1]}]`);
      sections.add(header[1]);
      let parent = root;
      let pathKey = "";
      for (const part of header[1].split(".")) {
        assert.ok(!unsafeKeys.has(part), `${where}: unsafe TOML table segment ${part}`);
        pathKey = pathKey ? `${pathKey}.${part}` : part;
        let node = tables.get(pathKey);
        if (!node) {
          assert.ok(!Object.hasOwn(parent, part), `${where}: table conflicts with a value`);
          node = {};
          defineEntry(parent, part, node);
          tables.set(pathKey, node);
        }
        assert.ok(node && typeof node === "object" && !Array.isArray(node), `${where}: table conflicts with a value`);
        parent = node;
      }
      current = parent;
      continue;
    }
    const pair = /^([A-Za-z0-9_-]+)\s*=\s*(.+)$/.exec(line);
    assert.ok(pair, `${where}: malformed TOML key/value`);
    assert.ok(!unsafeKeys.has(pair[1]), `${where}: unsafe TOML key ${pair[1]}`);
    assert.ok(!Object.hasOwn(current, pair[1]), `${where}: duplicate TOML key ${pair[1]}`);
    defineEntry(current, pair[1], parseTomlValue(pair[2], where));
  }
  return root;
}

function shellSplit(command) {
  const tokens = [];
  let current = "";
  let quote = null;
  let escaped = false;
  for (const ch of command) {
    if (escaped) {
      current += ch;
      escaped = false;
    } else if (quote) {
      if (ch === quote) quote = null;
      else if (ch === "\\" && quote === '"') escaped = true;
      else current += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current);
        current = "";
      }
    } else {
      current += ch;
    }
  }
  if (current) tokens.push(current);
  return tokens;
}

function workspacePackages() {
  const root = readText(repo("Cargo.toml"));
  const membersBlock = /^members\s*=\s*\[([\s\S]*?)\]/m.exec(root)?.[1] ?? "";
  const members = [...membersBlock.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
  const manifests = [...members.map((member) => `${member}/Cargo.toml`), "apps/quicklook/rust/Cargo.toml"];
  const packages = new Map();
  for (const manifest of manifests) {
    const text = readText(repo(manifest));
    const packageSection = /\[package\]([\s\S]*?)(?=\n\[|$)/.exec(text)?.[1] ?? "";
    const name = /^name\s*=\s*"([^"]+)"$/m.exec(packageSection)?.[1];
    assert.ok(name, `${manifest}: [package] name is missing`);
    const featuresSection = /\[features\]([\s\S]*?)(?=\n\[|$)/.exec(text)?.[1] ?? "";
    const features = new Set([...featuresSection.matchAll(/^([A-Za-z0-9_-]+)\s*=/gm)].map((match) => match[1]));
    packages.set(name, { manifest, features });
  }
  return packages;
}

function compareVersions(a, b) {
  for (let index = 0; index < 3; index += 1) {
    const left = Number(a[index] ?? 0);
    const right = Number(b[index] ?? 0);
    if (left !== right) return left - right;
  }
  return 0;
}

function manifestRustVersion(rel) {
  const text = readText(repo(rel));
  const workspace = /\[workspace\.package\]([\s\S]*?)(?=\n\[|$)/.exec(text)?.[1];
  for (const section of [workspace, text]) {
    if (!section) continue;
    const match = /^rust-version\s*=\s*"([^"]+)"/m.exec(section);
    if (match) return match[1];
  }
  return null;
}

const packages = workspacePackages();

test("the pinned version is an exact x.y.z", () => {
  assert.match(version, /^\d+\.\d+\.\d+$/);
});

test("the version is written in one file only", () => {
  for (const file of githubFiles()) {
    if (file === ".github/rust-toolchain-version") continue;
    assert.ok(!readText(repo(file)).includes(version), `${file} must read the version file, not repeat it`);
  }
  assert.ok(readText(repo(".github/actions/setup-rust/action.yml")).includes(".github/rust-toolchain-version"));
  for (const rel of [
    "rust-toolchain",
    "rust-toolchain.toml",
    "apps/quicklook/rust/rust-toolchain",
    "apps/quicklook/rust/rust-toolchain.toml",
  ]) {
    assert.ok(!fs.existsSync(repo(rel)), `${rel} must not pin a local toolchain (local development stays free)`);
  }
});

test("the only Cargo config is the Windows x64 static CRT target flag with no alias, build override or source replacement", () => {
  const entries = fs
    .readdirSync(repo(".cargo"), { withFileTypes: true })
    .map((entry) => entry.name)
    .sort(compareCodeUnits);
  assert.deepEqual(entries, ["audit-allowlist.json", "config.toml"], ".cargo holds only config.toml and the audit allowlist (no legacy config or credentials file)");
  assert.ok(!fs.existsSync(repo(".cargo/config")), "a legacy .cargo/config is not allowed next to config.toml");
  const text = readText(repo(".cargo/config.toml"));
  const parsed = parseCargoToml(text, ".cargo/config.toml");
  assert.doesNotMatch(text, /^\[alias(?:\]|\.)|^\[build(?:\]|\.)|^\[source(?:\]|\.)|^\[registries(?:\]|\.)|\breplace-with\b|\brustc\s*=|\brustc-wrapper\b/m);
  assert.deepEqual(parsed, {
    target: {
      "x86_64-pc-windows-msvc": {
        rustflags: ["-C", "target-feature=+crt-static"],
      },
    },
  });
  assert.match(text, /PD-703/);
  assert.match(text, /scripts\/audit-windows-pe-imports\.mjs/);
  assert.ok(fs.existsSync(repo("scripts/audit-windows-pe-imports.mjs")), "the PE audit named by .cargo/config.toml exists");
});

test("the pinned toolchain satisfies every manifest MSRV and the pinned rhwp toolchain", () => {
  const pinned = version.split(".");
  const manifests = [
    "Cargo.toml",
    ...fs
      .readdirSync(repo("crates"), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => `crates/${entry.name}/Cargo.toml`),
    "apps/quicklook/rust/Cargo.toml",
  ];
  let checked = 0;
  for (const manifest of manifests) {
    const required = manifestRustVersion(manifest);
    if (!required) continue;
    assert.match(required, /^\d+\.\d+(?:\.\d+)?$/, `${manifest}: malformed rust-version`);
    assert.ok(compareVersions(required.split("."), pinned) <= 0, `${manifest}: rust-version ${required} exceeds pinned ${version}`);
    checked += 1;
  }
  assert.ok(checked >= 3, "workspace, desktop and Quick Look manifests declare rust-version");
  const upstream = JSON.parse(readText(repo("config/rhwp-upstream.json")));
  const provenance = JSON.parse(readText(repo("vendor/rhwp-core/PROVENANCE.json")));
  assert.equal(upstream.rustToolchain, version, "config/rhwp-upstream.json rustToolchain matches the CI pin");
  assert.equal(provenance.rustToolchain, version, "vendor/rhwp-core/PROVENANCE.json rustToolchain matches the CI pin");
});

test("the setup action installs the pinned toolchain and exports it to later steps", () => {
  const action = readText(repo(".github/actions/setup-rust/action.yml"));
  assert.match(action, /rustup toolchain install "\$VERSION" --profile minimal --component clippy,rustfmt/);
  assert.match(action, /rustup default "\$VERSION"/);
  assert.match(action, /RUSTUP_TOOLCHAIN=\$VERSION" >> "\$GITHUB_ENV"/);
});

for (const file of rustWorkflowFiles) {
  test(`every Rust job in ${file} sets up the pinned toolchain before running cargo`, () => {
    const jobs = rustJobs(readText(repo(file)));
    assert.ok(jobs.length >= 1);
    for (const [name, job] of jobs) {
      const setup = Math.max(job.indexOf(SETUP), job.indexOf("./.github/actions/prepare-desktop-build"));
      assert.ok(setup >= 0, `${file} job ${name} does not set up the pinned Rust toolchain`);
      const firstUse = job.search(/run:.*\bcargo\b|^\s+cargo\b|build-quicklook-macos|rustup toolchain install/m);
      if (firstUse >= 0) assert.ok(setup < firstUse, `${file} job ${name} runs cargo before the toolchain setup`);
    }
  });
}

test("the shared release action sets up the pinned toolchain before its cargo steps", () => {
  const action = readText(repo(".github/actions/prepare-desktop-build/action.yml"));
  assert.ok(action.indexOf(SETUP) >= 0);
  assert.ok(action.indexOf(SETUP) < action.indexOf("cargo test"));
});

test("no step installs or switches a Rust toolchain on its own", () => {
  const files = rustWorkflowFiles.filter((file) => !file.endsWith("/rhwp-upstream-check.yml"));
  files.push(".github/actions/prepare-desktop-build/action.yml");
  for (const file of files) {
    assert.doesNotMatch(readText(repo(file)), /rustup (toolchain|default|update|target)|dtolnay\/rust-toolchain/, file);
  }
  for (const file of [...listYamlFiles(".github/workflows"), ...listYamlFiles(".github/actions")]) {
    if (
      file === ".github/workflows/fuzz-smoke.yml" ||
      file === ".github/workflows/rhwp-upstream-check.yml" ||
      file === ".github/actions/setup-rust/action.yml"
    ) {
      continue;
    }
    assert.doesNotMatch(
      readText(repo(file)),
      /rustup (toolchain|default|update|target)|dtolnay\/rust-toolchain/,
      `${file} must not install or switch a Rust toolchain on its own`,
    );
  }
});

test("the rhwp candidate check installs only the validated candidate toolchain after the pin", () => {
  const file = ".github/workflows/rhwp-upstream-check.yml";
  const text = readText(repo(file));
  const installs = [...text.matchAll(/rustup toolchain install[^\n]*/g)].map((match) => match[0]);
  assert.deepEqual(installs, ['rustup toolchain install "$CANDIDATE_TOOLCHAIN" --profile minimal --target wasm32-unknown-unknown'], "only the candidate version is installed on demand");
  assert.doesNotMatch(text, /rustup (?:default|update|target)\b|dtolnay\/rust-toolchain/);
  assert.match(text, /Invalid candidate Rust toolchain:/);
  assert.match(text, /PINNED_TOOLCHAIN:\s*\$\{\{\s*steps\.rust\.outputs\.version\s*\}\}/);
});

test("only the fuzz smoke workflow installs an unpinned nightly toolchain", () => {
  for (const file of githubFiles().filter((path) => path.startsWith(".github/workflows/") && /\.ya?ml$/.test(path))) {
    const text = readText(repo(file));
    if (file.endsWith("/fuzz-smoke.yml")) {
      assert.match(text, /rustup toolchain install nightly --profile minimal/);
      assert.match(text, /rustup default nightly/);
      assert.match(text, /cargo \+nightly install cargo-fuzz --locked/);
      assert.match(text, /cargo \+nightly fuzz run/);
    } else {
      assert.doesNotMatch(text, /rustup (?:toolchain install|default) nightly|cargo \+nightly/, file);
    }
  }
});

function cargoCommandsFromYaml(rel) {
  const commands = [];
  const lines = readText(repo(rel)).split("\n");
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    if (/^(?:name|description|uses|id|env|key|path|working-directory|shell|if|needs|runs-on|group|concurrency):/.test(trimmed)) continue;
    const command = trimmed.replace(/^(?:-\s+)?run:\s*/, "");
    const match = /(?:^|&&|\|\||;|\|\s*)(?:\s*(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S+)\s+)*)cargo(?:\s|\+|$)/.exec(command);
    if (!match) continue;
    let tail = command.slice(match.index).replace(/^(?:&&|\|\||;|\|\s*)\s*/, "").trim();
    const stop = tail.search(/\s&&\s|\s\|\s|\s;\s/);
    if (stop >= 0) tail = tail.slice(0, stop).trim();
    commands.push(tail);
  }
  return commands;
}

function validateCargoCommand(command, label) {
  const tokens = shellSplit(command);
  const cargoIndex = tokens.indexOf("cargo");
  assert.ok(cargoIndex >= 0, `${label}: cargo token missing in '${command}'`);
  let index = cargoIndex + 1;
  while (tokens[index]?.startsWith("+")) index += 1;
  const selected = [];
  const features = [];
  for (; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token === "--") break;
    if (token === "-p" || token === "--package") {
      const value = tokens[++index];
      assert.ok(value, `${label}: ${token} needs a package name`);
      if (!value.includes("$")) {
        assert.ok(packages.has(value), `${label}: unknown Cargo package '${value}'`);
        selected.push(value);
      }
    } else if (token === "--exclude") {
      const value = tokens[++index];
      assert.ok(value, `${label}: --exclude needs a package name`);
      if (!value.includes("$")) assert.ok(packages.has(value), `${label}: unknown excluded Cargo package '${value}'`);
    } else if (token === "--features" || token.startsWith("--features=")) {
      const value = token === "--features" ? tokens[++index] : token.slice("--features=".length);
      assert.ok(value, `${label}: --features needs a feature list`);
      if (!value.includes("$")) features.push(...value.split(",").filter(Boolean));
    } else if (token === "--manifest-path" || token.startsWith("--manifest-path=")) {
      const value = token === "--manifest-path" ? tokens[++index] : token.slice("--manifest-path=".length);
      assert.ok(value, `${label}: --manifest-path needs a path`);
      if (!value.includes("$")) assert.ok(fs.existsSync(repo(value)), `${label}: manifest path '${value}' does not exist`);
    } else if (token === "--target" || token === "--target-dir" || token === "--profile" || token === "--color") {
      index += 1;
    }
  }
  for (const feature of features) {
    const owners = selected.length > 0 ? selected.map((name) => packages.get(name)) : [...packages.values()];
    assert.ok(
      owners.some((pkg) => pkg.features.has(feature)),
      `${label}: unknown Cargo feature '${feature}' for ${selected.join(", ") || "any workspace package"}`,
    );
  }
}

test("every cargo invocation in CI workflows and actions names existing packages, features and manifests", () => {
  let commands = 0;
  for (const rel of [...listYamlFiles(".github/workflows"), ...listYamlFiles(".github/actions")]) {
    for (const command of cargoCommandsFromYaml(rel)) {
      validateCargoCommand(command, rel);
      commands += 1;
    }
  }
  assert.ok(commands >= 25, `expected the CI cargo invocation contract to scan at least 25 commands, saw ${commands}`);
});

test("script cargo invocations resolve packages, manifests and features", () => {
  const scripts = [
    "scripts/check-prepush.mjs",
    "scripts/run-quicklook-tests.mjs",
    "scripts/build-quicklook-macos.mjs",
    "scripts/bench-profile.mjs",
    "scripts/bench-run.mjs",
  ];
  let packageRefs = 0;
  let manifestRefs = 0;
  for (const rel of scripts) {
    const text = readText(repo(rel));
    for (const match of text.matchAll(/["'](?:-p|--package|--exclude)["']\s*,\s*["']([^"']+)["']/g)) {
      assert.ok(packages.has(match[1]), `${rel}: unknown Cargo package '${match[1]}'`);
      packageRefs += 1;
    }
    for (const match of text.matchAll(/["']--features["']\s*,\s*["']([^"']+)["']/g)) {
      for (const feature of match[1].split(",")) {
        assert.ok([...packages.values()].some((pkg) => pkg.features.has(feature)), `${rel}: unknown Cargo feature '${feature}'`);
      }
    }
    for (const match of text.matchAll(/["']--manifest-path["']\s*,\s*["']([^"']+)["']/g)) {
      assert.ok(fs.existsSync(repo(match[1])), `${rel}: manifest path '${match[1]}' does not exist`);
      manifestRefs += 1;
    }
  }
  assert.ok(packageRefs >= 6, `expected at least 6 script package references, saw ${packageRefs}`);
  assert.ok(manifestRefs >= 2, `expected at least 2 script manifest-path references, saw ${manifestRefs}`);
  const licenseScript = readText(repo("scripts/verify-licenses.mjs"));
  const metadataManifests = [...licenseScript.matchAll(/manifest:\s*"([^"]+)"/g)].map((match) => match[1]);
  assert.ok(metadataManifests.length >= 2, "verify-licenses.mjs lists the workspace and Quick Look manifests");
  for (const manifest of metadataManifests) {
    assert.ok(fs.existsSync(repo(manifest)), `scripts/verify-licenses.mjs manifest '${manifest}' does not exist`);
  }
  assert.ok(fs.existsSync(repo("apps/quicklook/rust/Cargo.toml")));
});

test("the fuzz smoke matrix names cargo-fuzz targets and seed directories that exist", () => {
  const fuzzManifest = readText(repo("fuzz/Cargo.toml"));
  const targets = fuzzManifest.split("[[bin]]").slice(1).map((block) => {
    const name = /^name\s*=\s*"([^"]+)"/m.exec(block)?.[1];
    const targetPath = /^path\s*=\s*"([^"]+)"/m.exec(block)?.[1];
    assert.ok(name && targetPath, "fuzz/Cargo.toml [[bin]] has a name and path");
    return { name, path: targetPath };
  });
  assert.ok(targets.length >= 8);
  for (const target of targets) {
    assert.ok(fs.existsSync(repo(`fuzz/${target.path}`)), `fuzz target source '${target.path}' exists`);
  }
  const workflow = readText(repo(".github/workflows/fuzz-smoke.yml"));
  const entries = [...workflow.matchAll(/^\s+- target: (\S+)\n\s+seeds: (.+)$/gm)].map((match) => ({
    target: match[1],
    seeds: match[2].trim().split(/\s+/),
  }));
  assert.deepEqual(
    entries.map((entry) => entry.target).sort(compareCodeUnits),
    targets.map((target) => target.name).sort(compareCodeUnits),
    "the fuzz smoke matrix covers every fuzz target and names no missing target",
  );
  for (const entry of entries) {
    for (const seed of entry.seeds) {
      const stat = fs.statSync(repo(seed), { throwIfNoEntry: false });
      assert.ok(stat?.isDirectory(), `seed directory '${seed}' for ${entry.target} exists`);
    }
  }
});

test("CI Rust caches are keyed by the pinned version", () => {
  const combined = `${readText(repo(".github/workflows/ci.yml"))}\n${readText(repo(".github/workflows/ci-full.yml"))}`;
  const caches = combined.match(/Swatinem\/rust-cache@[^\n]*\n(?: {8}with:\n(?: {10}[^\n]*\n)+)?/g) ?? [];
  assert.ok(caches.length >= 4);
  for (const cache of caches) assert.match(cache, /key: rust-\$\{\{ steps\.rust\.outputs\.version \}\}/);
});
