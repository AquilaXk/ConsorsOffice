import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { RUST_TARGETS } from "./quicklook-config.mjs";
import { readText } from "./test-support/read-text.mjs";

const repo = (path) => new URL(`../${path}`, import.meta.url);
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SETUP = "./.github/actions/setup-rust";
const rawVersion = readText(repo(".github/rust-toolchain-version"));
const version = rawVersion.trim();

function listYamlFiles(dirRel) {
  const full = path.join(ROOT, dirRel);
  if (!fs.existsSync(full)) return [];
  const results = [];
  for (const entry of fs.readdirSync(full, { withFileTypes: true })) {
    const rel = path.posix.join(dirRel, entry.name);
    if (entry.isDirectory()) {
      const actionFile = path.posix.join(rel, "action.yml");
      if (fs.existsSync(path.join(ROOT, actionFile))) results.push(actionFile);
    } else if (entry.isFile() && (entry.name.endsWith(".yml") || entry.name.endsWith(".yaml"))) {
      results.push(rel);
    }
  }
  return results.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

const workflows = listYamlFiles(".github/workflows");
const actions = listYamlFiles(".github/actions");
const allYaml = [...workflows, ...actions];

/** Splits a workflow into its jobs: [name, text]. */
function jobsOf(text) {
  const body = text.slice(text.indexOf("\njobs:\n") + 1);
  return body.split(/\n(?=  [a-z][\w-]*:\n)/).slice(1).map((job) => [job.match(/^ {2}([\w-]+):/)[1], job]);
}

function jobNamed(text, name) {
  const found = jobsOf(text).find(([jobName]) => jobName === name);
  assert.ok(found, `job ${name} is missing`);
  return found[1];
}

const rustJobs = (text) =>
  jobsOf(text).filter(([, job]) => /\bcargo\b|build-quicklook-macos|prepare-desktop-build/.test(job));

const PINNED_RUST_WORKFLOWS = [
  ".github/workflows/ci.yml",
  ".github/workflows/ci-full.yml",
  ".github/workflows/release.yml",
  ".github/workflows/dependency-audit.yml",
  ".github/workflows/linux-gui-smoke.yml",
  ".github/workflows/rhwp-upstream-check.yml",
  ".github/workflows/size-probe.yml",
];

function findRustToolchainFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const found = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (
      entry.name === ".git" ||
      entry.name === ".scratch" ||
      entry.name === "coverage" ||
      entry.name === "dist" ||
      entry.name === "node_modules" ||
      entry.name === "target" ||
      entry.name === "third_party" ||
      entry.name === "vendor"
    ) {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) found.push(...findRustToolchainFiles(full));
    else if (/^rust-toolchain(?:\.toml)?$/.test(entry.name)) found.push(full);
  }
  return found;
}

function rustCacheSteps(text) {
  const lines = text.split("\n");
  const blocks = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (!lines[i].includes("Swatinem/rust-cache@")) continue;
    const indent = lines[i].search(/\S/);
    let block = lines[i];
    for (let j = i + 1; j < lines.length; j += 1) {
      if (lines[j].trim() === "") {
        block += "\n";
        continue;
      }
      if (lines[j].search(/\S/) < indent) break;
      block += `\n${lines[j]}`;
    }
    blocks.push(block);
  }
  return blocks;
}

function tomlSection(text, header) {
  const start = text.indexOf(`[${header}]`);
  if (start < 0) return "";
  const rest = text.slice(start + header.length + 2);
  const next = rest.search(/^\[/m);
  return next < 0 ? rest : rest.slice(0, next);
}

const semverParts = (value) => value.split(".").map(Number);

function semverAtLeast(actual, floor) {
  const a = semverParts(actual);
  const b = semverParts(floor);
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff > 0;
  }
  return true;
}

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

test("the pinned version is one exact x.y.z line", () => {
  assert.match(version, /^\d+\.\d+\.\d+$/);
  assert.equal(rawVersion, `${version}\n`, "the version file is one line with no extra content");
});

test("the version is written in one file only", () => {
  const readers = [];
  for (const file of allYaml) {
    const text = readText(repo(file));
    assert.ok(!text.includes(version), `${file} must read the version file, not repeat it`);
    if (text.includes(".github/rust-toolchain-version")) readers.push(file);
  }
  assert.deepEqual(readers, [".github/actions/setup-rust/action.yml"], "only the setup action reads the version file");
  for (const rel of ["", "crates", "apps", "fuzz", ".github", ".cargo"]) {
    const files = findRustToolchainFiles(path.join(ROOT, rel));
    assert.deepEqual(
      files.map((file) => path.relative(ROOT, file).replaceAll("\\", "/")),
      [],
      "no nested rust-toolchain file overrides the local or CI toolchain (PD-147)",
    );
  }
});

test("the setup action installs the pinned toolchain and exports it to later steps", () => {
  const action = readText(repo(".github/actions/setup-rust/action.yml"));
  const lines = action.split("\n").map((line) => line.trim());
  assert.ok(lines.includes("VERSION=\"$(tr -d '[:space:]' < .github/rust-toolchain-version)\""));
  assert.ok(lines.includes('test -n "$VERSION"'), "an empty version file fails closed");
  assert.ok(
    lines.includes('rustup toolchain install "$VERSION" --profile minimal --component clippy,rustfmt'),
    "the pinned install uses the exact profile and components the workflows need",
  );
  assert.ok(lines.includes('rustup default "$VERSION"'));
  assert.ok(lines.includes('echo "RUSTUP_TOOLCHAIN=$VERSION" >> "$GITHUB_ENV"'));
  assert.ok(lines.includes("if [ -n \"$TARGETS\" ]; then"));
  assert.ok(lines.includes('rustup target add --toolchain "$VERSION" $TARGETS'));
  assert.ok(lines.includes('echo "version=$VERSION" >> "$GITHUB_OUTPUT"'));
  assert.match(action, /^\s+id:\s+pin\s*$/m);
  assert.match(action, /value:\s*\$\{\{\s*steps\.pin\.outputs\.version\s*\}\}/);
});

for (const file of PINNED_RUST_WORKFLOWS) {
  test(`every Rust job in ${file} sets up the pinned toolchain before running cargo`, () => {
    const jobs = rustJobs(readText(repo(file)));
    assert.ok(jobs.length >= 1);
    for (const [name, job] of jobs) {
      const setup = Math.max(job.indexOf(SETUP), job.indexOf("./.github/actions/prepare-desktop-build"));
      assert.ok(setup >= 0, `${file} job ${name} does not set up the pinned Rust toolchain`);
      if (job.includes("steps.rust.outputs.version")) {
        assert.match(
          job,
          /^\s+id:\s*rust\s*\n(?:\s+[a-zA-Z0-9_-]+:[^\n]*\n)*?\s+uses:\s*\.\/\.github\/actions\/setup-rust\s*$/m,
          `${file} job ${name} keys its cache from steps.rust but does not give the setup step id: rust`,
        );
      }
      const firstUse = job.search(/run:.*\bcargo\b|^\s+cargo\b|build-quicklook-macos/m);
      if (firstUse >= 0) assert.ok(setup < firstUse, `${file} job ${name} runs cargo before the toolchain setup`);
    }
  });
}

test("only the nightly fuzz workflow runs Rust outside the pinned setup", () => {
  const fuzz = readText(repo(".github/workflows/fuzz-smoke.yml"));
  assert.match(fuzz, /rustup toolchain install nightly --profile minimal/);
  assert.match(fuzz, /rustup default nightly/);
  assert.doesNotMatch(fuzz, /setup-rust|prepare-desktop-build/);
  for (const file of workflows) {
    if (file === ".github/workflows/fuzz-smoke.yml" || PINNED_RUST_WORKFLOWS.includes(file)) continue;
    for (const [name, job] of jobsOf(readText(repo(file)))) {
      assert.doesNotMatch(
        job,
        /\bcargo\b|rustup|setup-rust|prepare-desktop-build|build-quicklook-macos/,
        `${file} job ${name} runs Rust without the pinned toolchain contract`,
      );
    }
  }
});

test("the shared release action sets up the pinned toolchain before its cargo steps", () => {
  const action = readText(repo(".github/actions/prepare-desktop-build/action.yml"));
  assert.ok(action.indexOf(SETUP) >= 0);
  assert.ok(action.indexOf(SETUP) < action.indexOf("cargo test"));
  assert.match(action, /^\s+id:\s*rust\s*\n(?:\s+[a-zA-Z0-9_-]+:[^\n]*\n)*?\s+uses:\s*\.\/\.github\/actions\/setup-rust\s*$/m);
});

test("no step installs or switches a Rust toolchain on its own", () => {
  for (const file of allYaml) {
    const text = readText(repo(file));
    assert.doesNotMatch(text, /dtolnay\/rust-toolchain/, file);
    const hits = text
      .split("\n")
      .filter((line) => /rustup\s+(?:toolchain|default|update|target|override|set)\b/.test(line))
      .map((line) => line.trim());
    if (file === ".github/actions/setup-rust/action.yml") {
      assert.deepEqual(hits, [
        'rustup toolchain install "$VERSION" --profile minimal --component clippy,rustfmt',
        'rustup default "$VERSION"',
        'rustup target add --toolchain "$VERSION" $TARGETS',
      ]);
    } else if (file === ".github/workflows/fuzz-smoke.yml") {
      assert.deepEqual(hits, ["rustup toolchain install nightly --profile minimal", "rustup default nightly"]);
    } else if (file === ".github/workflows/rhwp-upstream-check.yml") {
      assert.deepEqual(hits, [
        'rustup toolchain install "$CANDIDATE_TOOLCHAIN" --profile minimal --target wasm32-unknown-unknown',
      ]);
    } else {
      assert.deepEqual(hits, [], `${file} must not install or switch a Rust toolchain on its own`);
    }
  }
  const rhwp = readText(repo(".github/workflows/rhwp-upstream-check.yml"));
  assert.ok(
    rhwp.includes(String.raw`if [[ ! "$CANDIDATE_TOOLCHAIN" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then`),
    "the candidate rhwp toolchain must be an exact x.y.z",
  );
  assert.ok(
    rhwp.includes(String.raw`if [ "$CANDIDATE_TOOLCHAIN" != "$PINNED_TOOLCHAIN" ]; then`),
    "rhwp-upstream-check installs a candidate toolchain only when it differs from the pinned one",
  );
});

test("workflows install exactly the extra targets their Rust builds cross-compile to", () => {
  const ciFull = readText(repo(".github/workflows/ci-full.yml"));

  const verify = jobNamed(ciFull, "verify");
  assert.match(verify, /^\s{4}runs-on:\s*macos-15\s*$/m);
  assert.ok(verify.includes(`targets: ${RUST_TARGETS.arm64}`), "verify installs the host arm64 target before building Quick Look");
  assert.match(verify, /build-quicklook-macos\.mjs --arch arm64/);

  const verifyQuicklook = jobNamed(ciFull, "verify-quicklook");
  assert.ok(verifyQuicklook.includes(RUST_TARGETS.arm64));
  assert.ok(verifyQuicklook.includes(RUST_TARGETS.x86_64));
  assert.match(verifyQuicklook, new RegExp(`targets:\\s*${escapeRegExp(RUST_TARGETS.arm64)}\\s+${escapeRegExp(RUST_TARGETS.x86_64)}`));
  assert.match(verifyQuicklook, /build-quicklook-macos\.mjs --universal/);

  const releaseMacos = jobNamed(readText(repo(".github/workflows/release.yml")), "release-macos");
  for (const [arch, target] of [["arm64", RUST_TARGETS.arm64], ["x86_64", RUST_TARGETS.x86_64]]) {
    assert.match(
      releaseMacos,
      new RegExp(`target:\\s*${escapeRegExp(target)}\\s*\\n\\s*archs:\\s*${escapeRegExp(arch)}\\s*\\n`),
      `release-macos pairs ${arch} with ${target}`,
    );
  }
  assert.match(releaseMacos, /rust-targets:\s*\$\{\{\s*matrix\.target\s*\}\}/);
  assert.match(releaseMacos, /build-quicklook-macos\.mjs --arch "\$ARCHS"/);
  assert.match(releaseMacos, /--target "\$TARGET"/);

  const rhwp = jobNamed(readText(repo(".github/workflows/rhwp-upstream-check.yml")), "probe-and-build");
  assert.match(rhwp, /uses:\s*\.\/\.github\/actions\/setup-rust[\s\S]{0,160}?targets:\s*wasm32-unknown-unknown/);
  assert.ok(rhwp.includes("--target wasm32-unknown-unknown"));
});

test("every pinned Rust cache is keyed by the pinned version", () => {
  let pinnedCaches = 0;
  for (const file of allYaml) {
    const steps = rustCacheSteps(readText(repo(file)));
    for (const step of steps) {
      if (file === ".github/workflows/fuzz-smoke.yml") {
        assert.match(step, /key:\s*fuzz-nightly-\$\{\{\s*matrix\.target\s*\}\}/);
        continue;
      }
      const key = /^\s+key:\s*(.+?)\s*$/m.exec(step)?.[1] ?? "";
      assert.ok(
        key.includes("steps.rust.outputs.version"),
        `${file}: Rust cache key '${key}' must include the pinned toolchain version`,
      );
      pinnedCaches += 1;
    }
    const text = readText(repo(file));
    for (const match of text.matchAll(/^\s+key:\s*(\S*rust-fallback\S*)\s*$/gm)) {
      assert.ok(
        match[1].includes("steps.rust.outputs.version"),
        `${file}: Rust fallback cache key '${match[1]}' must include the pinned toolchain version`,
      );
    }
  }
  assert.ok(pinnedCaches >= 12, `expected >= 12 pinned Rust caches, found ${pinnedCaches}`);
});

test("documented toolchain requirements and MSRV match the manifests and pinned version", () => {
  const rootToml = readText(repo("Cargo.toml"));
  const workspaceMsrv = /^rust-version\s*=\s*"([^"]+)"/m.exec(tomlSection(rootToml, "workspace.package"))?.[1];
  assert.match(workspaceMsrv ?? "", /^\d+\.\d+$/, "Cargo.toml [workspace.package] declares the workspace MSRV");
  const desktopToml = readText(repo("crates/consorsoffice-desktop/Cargo.toml"));
  const desktopFloor = /^rust-version\s*=\s*"([^"]+)"/m.exec(desktopToml)?.[1];
  assert.match(desktopFloor ?? "", /^\d+\.\d+$/, "the desktop shell declares its own rust-version");
  const quicklookToml = readText(repo("apps/quicklook/rust/Cargo.toml"));
  const quicklookFloor = /^rust-version\s*=\s*"([^"]+)"/m.exec(quicklookToml)?.[1];
  assert.match(quicklookFloor ?? "", /^\d+\.\d+$/, "the Quick Look crate declares its own rust-version");

  assert.ok(semverAtLeast(version, workspaceMsrv), `pinned ${version} must satisfy workspace MSRV ${workspaceMsrv}`);
  assert.ok(semverAtLeast(version, desktopFloor), `pinned ${version} must satisfy desktop floor ${desktopFloor}`);
  assert.ok(semverAtLeast(version, quicklookFloor), `pinned ${version} must satisfy Quick Look floor ${quicklookFloor}`);
  assert.ok(semverAtLeast(desktopFloor, workspaceMsrv), "the desktop floor must not go below the workspace MSRV");
  assert.ok(semverAtLeast(quicklookFloor, workspaceMsrv), "the Quick Look floor must not go below the workspace MSRV");

  const readme = readText(repo("README.md"));
  const readmeVersion = /Rust는 `\.github\/rust-toolchain-version`의 `([^`]+)`/.exec(readme)?.[1];
  assert.equal(readmeVersion, version, "README names the pinned version from the version file");

  const development = readText(repo("docs/DEVELOPMENT.md"));
  assert.ok(development.includes(`Rust ${workspaceMsrv}+(워크스페이스 MSRV`), "DEVELOPMENT documents the workspace MSRV");
  assert.ok(development.includes(`데스크톱 셸 크레이트는 ${desktopFloor}이 필요`), "DEVELOPMENT documents the desktop floor");
  assert.ok(
    development.includes(`CI는 ${version}로 고정합니다(\`.github/rust-toolchain-version\`)`),
    "DEVELOPMENT names the pinned CI version from the version file",
  );
  assert.ok(development.includes(`정확한 버전(지금 ${version})`), "DEVELOPMENT explains the exact pinned version");
  const documentedPlus = [...development.matchAll(/Rust (\d+\.\d+)\+/g)].map((match) => match[1]);
  assert.ok(documentedPlus.includes(workspaceMsrv), "DEVELOPMENT's Rust X.Y+ requirements include the workspace MSRV");
  for (const floor of documentedPlus) {
    if (floor !== workspaceMsrv) assert.equal(floor, desktopFloor, `DEVELOPMENT's Rust ${floor}+ must match a manifest floor`);
  }
  const action = readText(repo(".github/actions/setup-rust/action.yml"));
  const components = /--profile minimal --component (\S+)/.exec(action)?.[1];
  assert.ok(components, "the setup action names the installed components");
  assert.ok(
    development.includes(`--profile minimal --component ${components}`),
    "DEVELOPMENT's local setup command installs the same components as the setup action",
  );

  const performance = readText(repo("docs/performance.md"));
  assert.ok(
    performance.includes(`| Rust | ${version} (\`.github/rust-toolchain-version\`, CI와 같은 버전) |`),
    "performance.md names the pinned version from the version file",
  );
});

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

