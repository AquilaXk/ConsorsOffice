// Contract for the root Cargo workspace metadata (members, common dependencies, profiles and
// package metadata) and its member crate manifests. The repository has no third-party TOML parser,
// so this file carries a small TOML subset reader that accepts every construct used by the tracked
// manifests and rejects malformed syntax, duplicate keys, missing paths and divergent inheritance.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8").replaceAll("\r\n", "\n");
const compareCodeUnits = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

const DEPENDENCY_KINDS = ["dependencies", "dev-dependencies", "build-dependencies"];
const PROFILE_SCALAR_KEYS = new Set([
  "opt-level",
  "debug",
  "split-debuginfo",
  "rpath",
  "lto",
  "panic",
  "incremental",
  "codegen-units",
  "strip",
  "overflow-checks",
  "inherits",
]);
const LINT_LEVELS = new Set(["allow", "warn", "deny", "forbid"]);
// Two shell dependencies intentionally keep a direct version to match the crate the shell already
// resolves through its SVG renderer (different major/minor line from the engine workspace entry).
const DIRECT_WORKSPACE_EXCEPTIONS = new Map([
  ["crates/consorsoffice-desktop/Cargo.toml:getrandom", "0.3"],
  ["crates/consorsoffice-desktop/Cargo.toml:roxmltree", "0.20"],
]);

function tokenizeToml(text) {
  const tokens = [];
  let index = 0;
  let line = 1;
  let column = 1;
  const push = (token) => tokens.push({ ...token, line, column });

  while (index < text.length) {
    const ch = text[index];
    if (ch === " " || ch === "\t" || ch === "\r") {
      index += 1;
      column += 1;
      continue;
    }
    if (ch === "#") {
      while (index < text.length && text[index] !== "\n") {
        index += 1;
        column += 1;
      }
      continue;
    }
    if (ch === "\n") {
      tokens.push({ type: "newline", line, column });
      index += 1;
      line += 1;
      column = 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      const startLine = line;
      const startColumn = column;
      index += 1;
      column += 1;
      let value = "";
      while (index < text.length && text[index] !== quote) {
        const current = text[index];
        if (current === "\n") throw new Error(`TOML syntax error at ${startLine}:${startColumn}: unterminated string`);
        if (quote === '"' && current === "\\") {
          index += 1;
          column += 1;
          const escape = text[index];
          if (escape === "n") value += "\n";
          else if (escape === "t") value += "\t";
          else if (escape === "r") value += "\r";
          else if (escape === "b") value += "\b";
          else if (escape === "f") value += "\f";
          else if (escape === '"') value += '"';
          else if (escape === "\\") value += "\\";
          else if (escape === "u" || escape === "U") {
            const digits = escape === "u" ? 4 : 8;
            const hex = text.slice(index + 1, index + 1 + digits);
            const validHex = digits === 4 ? /^[0-9A-Fa-f]{4}$/.test(hex) : /^[0-9A-Fa-f]{8}$/.test(hex);
            if (!validHex) throw new Error(`TOML syntax error at ${line}:${column}: invalid unicode escape`);
            value += String.fromCodePoint(Number.parseInt(hex, 16));
            index += digits;
            column += digits;
          } else {
            throw new Error(`TOML syntax error at ${line}:${column}: invalid escape '\\${escape ?? ""}'`);
          }
          index += 1;
          column += 1;
          continue;
        }
        value += current;
        index += 1;
        column += 1;
      }
      if (index >= text.length) throw new Error(`TOML syntax error at ${startLine}:${startColumn}: unterminated string`);
      index += 1;
      column += 1;
      tokens.push({ type: "string", value, line: startLine, column: startColumn });
      continue;
    }
    if ("[]{}=,.".includes(ch)) {
      push({ type: "punct", value: ch });
      index += 1;
      column += 1;
      continue;
    }
    if (/[A-Za-z0-9_-]/.test(ch)) {
      const start = index;
      const startLine = line;
      const startColumn = column;
      while (index < text.length && /[A-Za-z0-9_-]/.test(text[index])) {
        index += 1;
        column += 1;
      }
      tokens.push({ type: "word", value: text.slice(start, index), line: startLine, column: startColumn });
      continue;
    }
    throw new Error(`TOML syntax error at ${line}:${column}: unexpected character ${JSON.stringify(ch)}`);
  }
  tokens.push({ type: "end", line, column });
  return tokens;
}

function parseToml(text) {
  const tokens = tokenizeToml(text);
  let index = 0;
  const root = {};
  const explicitTables = new WeakSet();
  let current = root;

  const peek = () => tokens[index];
  const next = () => tokens[index++];
  const isPunct = (token, value) => token.type === "punct" && token.value === value;
  const error = (token, message) => {
    throw new Error(`TOML syntax error at ${token.line}:${token.column}: ${message}`);
  };
  const expectPunct = (value) => {
    const token = peek();
    if (!isPunct(token, value)) error(token, `expected '${value}'`);
    return next();
  };
  const skipNewlines = () => {
    while (peek().type === "newline") next();
  };

  function parseKeyToken() {
    const token = next();
    if (token.type === "string" && token.value.length > 0) return token.value;
    if (token.type === "word" && /^[A-Za-z0-9_-]+$/.test(token.value)) return token.value;
    error(token, "expected a key");
  }

  function parseKeyPath() {
    const parts = [parseKeyToken()];
    while (isPunct(peek(), ".")) {
      next();
      parts.push(parseKeyToken());
    }
    return parts;
  }

  function setDotted(target, parts, value, token) {
    let container = target;
    for (let part = 0; part < parts.length - 1; part += 1) {
      const key = parts[part];
      if (!Object.hasOwn(container, key)) container[key] = {};
      const nextContainer = container[key];
      if (nextContainer === null || typeof nextContainer !== "object" || Array.isArray(nextContainer)) {
        error(token, `key '${parts.slice(0, part + 1).join(".")}' conflicts with a previous value`);
      }
      container = nextContainer;
    }
    const leaf = parts[parts.length - 1];
    if (Object.hasOwn(container, leaf)) error(token, `duplicate key '${parts.join(".")}'`);
    container[leaf] = value;
  }

  function parseValue() {
    const token = peek();
    if (token.type === "string") {
      next();
      return token.value;
    }
    if (isPunct(token, "[")) return parseArray();
    if (isPunct(token, "{")) return parseInlineTable();
    if (token.type === "word") {
      next();
      if (token.value === "true") return true;
      if (token.value === "false") return false;
      if (/^[+-]?\d+$/.test(token.value)) return Number.parseInt(token.value, 10);
      error(token, `invalid value '${token.value}'`);
    }
    error(token, "expected a value");
  }

  function parseArray() {
    expectPunct("[");
    const values = [];
    skipNewlines();
    while (!isPunct(peek(), "]")) {
      if (peek().type === "end") error(peek(), "unterminated array");
      values.push(parseValue());
      skipNewlines();
      if (isPunct(peek(), ",")) {
        next();
        skipNewlines();
        continue;
      }
      if (!isPunct(peek(), "]")) error(peek(), "expected ',' or ']' in array");
    }
    next();
    return values;
  }

  function parseInlineTable() {
    expectPunct("{");
    const table = {};
    skipNewlines();
    while (!isPunct(peek(), "}")) {
      if (peek().type === "end") error(peek(), "unterminated inline table");
      const keyToken = peek();
      const keyPath = parseKeyPath();
      expectPunct("=");
      setDotted(table, keyPath, parseValue(), keyToken);
      skipNewlines();
      if (isPunct(peek(), ",")) {
        next();
        skipNewlines();
        continue;
      }
      if (!isPunct(peek(), "}")) error(peek(), "expected ',' or '}' in inline table");
    }
    next();
    return table;
  }

  function openTable(keyPath, isArrayTable, token) {
    let container = root;
    for (let part = 0; part < keyPath.length - 1; part += 1) {
      const key = keyPath[part];
      if (!Object.hasOwn(container, key)) container[key] = {};
      const nextContainer = container[key];
      if (nextContainer === null || typeof nextContainer !== "object" || Array.isArray(nextContainer)) {
        error(token, `table '${keyPath.join(".")}' conflicts with a previous value`);
      }
      container = nextContainer;
    }
    const leaf = keyPath[keyPath.length - 1];
    if (isArrayTable) {
      if (!Object.hasOwn(container, leaf)) container[leaf] = [];
      if (!Array.isArray(container[leaf])) error(token, `table '${keyPath.join(".")}' conflicts with a previous value`);
      const entry = {};
      container[leaf].push(entry);
      return entry;
    }
    if (!Object.hasOwn(container, leaf)) container[leaf] = {};
    const table = container[leaf];
    if (table === null || typeof table !== "object" || Array.isArray(table)) {
      error(token, `table '${keyPath.join(".")}' conflicts with a previous value`);
    }
    if (explicitTables.has(table)) error(token, `duplicate table '${keyPath.join(".")}'`);
    explicitTables.add(table);
    return table;
  }

  while (peek().type !== "end") {
    if (peek().type === "newline") {
      next();
      continue;
    }
    if (isPunct(peek(), "[")) {
      const headerToken = next();
      let isArrayTable = false;
      if (isPunct(peek(), "[")) {
        isArrayTable = true;
        next();
      }
      const keyPath = parseKeyPath();
      expectPunct("]");
      if (isArrayTable) expectPunct("]");
      current = openTable(keyPath, isArrayTable, headerToken);
      const after = peek();
      if (after.type !== "newline" && after.type !== "end") error(after, "expected newline after table header");
      continue;
    }
    const keyToken = peek();
    const keyPath = parseKeyPath();
    expectPunct("=");
    const value = parseValue();
    setDotted(current, keyPath, value, keyToken);
    const after = peek();
    if (after.type !== "newline" && after.type !== "end") error(after, "expected newline after value");
  }
  return root;
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function assertTable(value, label) {
  assert.ok(isPlainObject(value), `${label} is a table`);
}

function isWorkspaceInherited(value) {
  if (!isPlainObject(value)) return false;
  const keys = Object.keys(value);
  return keys.length === 1 && value.workspace === true;
}

function submodulePaths() {
  const file = path.join(REPO, ".gitmodules");
  if (!fs.existsSync(file)) return new Set();
  const paths = new Set();
  for (const line of read(".gitmodules").split("\n")) {
    const match = /^\s*path\s*=\s*(.+?)\s*$/.exec(line);
    if (match) paths.add(match[1]);
  }
  return paths;
}

const SUBMODULES = submodulePaths();
const CRATE_DIRS = fs
  .readdirSync(path.join(REPO, "crates"), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => `crates/${entry.name}`)
  .sort(compareCodeUnits);
const MANIFEST_PATHS = [
  "Cargo.toml",
  ...CRATE_DIRS.map((dir) => `${dir}/Cargo.toml`),
  "apps/quicklook/rust/Cargo.toml",
  "fuzz/Cargo.toml",
  "vendor/subsetter/Cargo.toml",
  "vendor/svg2pdf/Cargo.toml",
];
const manifestCache = new Map();

function loadManifest(rel) {
  if (!manifestCache.has(rel)) {
    const full = path.join(REPO, rel);
    assert.ok(fs.existsSync(full), `${rel} exists`);
    manifestCache.set(rel, parseToml(read(rel)));
  }
  return manifestCache.get(rel);
}

function dependencyTables(manifest, manifestRel) {
  const tables = [];
  for (const kind of DEPENDENCY_KINDS) {
    if (manifest[kind] === undefined) continue;
    assertTable(manifest[kind], `${manifestRel} [${kind}]`);
    tables.push({ kind, platform: null, table: manifest[kind] });
  }
  if (manifest.target !== undefined) {
    assertTable(manifest.target, `${manifestRel} [target]`);
    for (const [platform, target] of Object.entries(manifest.target)) {
      assertTable(target, `${manifestRel} [target.'${platform}']`);
      for (const kind of DEPENDENCY_KINDS) {
        if (target[kind] === undefined) continue;
        assertTable(target[kind], `${manifestRel} [target.'${platform}'.${kind}]`);
        tables.push({ kind, platform, table: target[kind] });
      }
    }
  }
  return tables;
}

function assertValidRequirement(version, label) {
  assert.equal(typeof version, "string", `${label} is a version string`);
  assert.ok(version.trim().length > 0, `${label} is not empty`);
}

function assertValidDependencySpec(spec, label) {
  if (typeof spec === "string") {
    assertValidRequirement(spec, label);
    return;
  }
  assertTable(spec, label);
  if (Object.hasOwn(spec, "workspace")) {
    assert.equal(spec.workspace, true, `${label} workspace flag is true`);
    assert.equal(Object.hasOwn(spec, "version"), false, `${label} has no version beside workspace`);
    assert.equal(Object.hasOwn(spec, "path"), false, `${label} has no path beside workspace`);
  } else if (typeof spec.path === "string") {
    assert.ok(spec.path.trim().length > 0, `${label} path is not empty`);
  } else if (typeof spec.version === "string") {
    assertValidRequirement(spec.version, `${label} version`);
  } else if (typeof spec.git === "string") {
    assert.ok(spec.git.trim().length > 0, `${label} git URL is not empty`);
  } else {
    assert.fail(`${label} declares workspace, path, version or git`);
  }
  if (Object.hasOwn(spec, "features")) {
    assert.ok(Array.isArray(spec.features), `${label} features is an array`);
    for (const feature of spec.features) assert.equal(typeof feature, "string", `${label} feature is a string`);
  }
  if (Object.hasOwn(spec, "default-features")) {
    assert.equal(typeof spec["default-features"], "boolean", `${label} default-features is a boolean`);
  }
  if (Object.hasOwn(spec, "optional")) {
    assert.equal(typeof spec.optional, "boolean", `${label} optional is a boolean`);
  }
}

function assertPathDependency(manifestRel, name, specPath, label) {
  const manifestDir = path.dirname(path.join(REPO, manifestRel));
  const targetDir = path.resolve(manifestDir, specPath);
  assert.ok(fs.existsSync(targetDir) && fs.statSync(targetDir).isDirectory(), `${label} path '${specPath}' exists`);
  const targetManifest = path.join(targetDir, "Cargo.toml");
  if (fs.existsSync(targetManifest)) {
    const target = parseToml(fs.readFileSync(targetManifest, "utf8").replaceAll("\r\n", "\n"));
    assertTable(target.package, `${label} path target package table`);
    assert.equal(target.package.name, name, `${label} path target package name matches dependency key`);
  } else {
    const rel = path.relative(REPO, targetDir).replaceAll("\\", "/");
    assert.ok(SUBMODULES.has(rel), `${label} path '${specPath}' without Cargo.toml is a declared submodule`);
  }
}

function assertValidSemver(version, label) {
  assert.match(version, /^\d+\.\d+\.\d+$/, `${label} is a three-part version`);
}

function parseMinorVersion(version, label) {
  const match = /^(\d+)\.(\d+)(?:\.\d+)?$/.exec(version);
  assert.ok(match, `${label} is a numeric Rust version`);
  return [Number(match[1]), Number(match[2])];
}

function assertProfileObject(profile, label) {
  assertTable(profile, label);
  for (const [key, value] of Object.entries(profile)) {
    if (key === "package") {
      assertTable(value, `${label}.package`);
      for (const [name, override] of Object.entries(value)) {
        assertProfileObject(override, `${label}.package.${name}`);
      }
      continue;
    }
    if (key === "build-override") {
      assertProfileObject(value, `${label}.build-override`);
      continue;
    }
    assert.ok(PROFILE_SCALAR_KEYS.has(key), `${label}: unknown profile key '${key}'`);
    if (key === "opt-level") {
      assert.ok(
        (Number.isInteger(value) && value >= 0 && value <= 3) || value === "s" || value === "z",
        `${label}.opt-level is 0..=3, 's' or 'z'`,
      );
    } else if (key === "debug") {
      assert.ok(
        typeof value === "boolean" ||
          (Number.isInteger(value) && value >= 0 && value <= 2) ||
          ["none", "limited", "full", "line-tables-only", "line-directory-only"].includes(value),
        `${label}.debug is a valid debug setting`,
      );
    } else if (key === "strip") {
      assert.ok(
        typeof value === "boolean" || ["none", "debuginfo", "symbols"].includes(value),
        `${label}.strip is a valid strip setting`,
      );
    } else if (key === "lto") {
      assert.ok(
        typeof value === "boolean" || ["off", "thin", "fat"].includes(value),
        `${label}.lto is a valid LTO setting`,
      );
    } else if (key === "panic") {
      assert.ok(["unwind", "abort"].includes(value), `${label}.panic is unwind or abort`);
    } else if (key === "codegen-units") {
      assert.ok(Number.isInteger(value) && value >= 1, `${label}.codegen-units is a positive integer`);
    } else if (["rpath", "incremental", "overflow-checks"].includes(key)) {
      assert.equal(typeof value, "boolean", `${label}.${key} is a boolean`);
    } else if (key === "split-debuginfo") {
      assert.ok(["off", "packed", "unpacked"].includes(value), `${label}.split-debuginfo is valid`);
    } else if (key === "inherits") {
      assert.equal(typeof value, "string", `${label}.inherits is a string`);
    }
  }
}

test("the TOML reader accepts manifest constructs and rejects malformed syntax", () => {
  const parsed = parseToml(
    [
      "# comment",
      "[workspace]",
      'resolver = "2"',
      "",
      "[workspace.package]",
      'version = "1.2.3"',
      "",
      "[[bin]]",
      'name = "first"',
      "test = false",
      "",
      "[[bin]]",
      'name = "second"',
      "",
      "[target.'cfg(unix)'.dependencies]",
      'libc = { version = "0.2", features = ["extra"] }',
      "",
    ].join("\n"),
  );
  assert.equal(parsed.workspace.resolver, "2");
  assert.equal(parsed.workspace.package.version, "1.2.3");
  assert.deepEqual(parsed.bin.map((entry) => entry.name), ["first", "second"]);
  assert.equal(parsed.bin[0].test, false);
  assert.deepEqual(parsed.target["cfg(unix)"].dependencies.libc, { version: "0.2", features: ["extra"] });

  assert.throws(() => parseToml("[a]\nx = 1\nx = 2\n"), /duplicate key/);
  assert.throws(() => parseToml("[a]\nx = 1\n[a]\ny = 2\n"), /duplicate table/);
  assert.throws(() => parseToml("[a]\nx = [1, 2\n"), /expected ',' or '\]'|unterminated array/);
  assert.throws(() => parseToml("[a\nx = 1\n"), /expected '\]'/);
  assert.throws(() => parseToml("[a]\nx = unknown\n"), /invalid value/);
  assert.throws(() => parseToml("[a]\nx = \"unterminated\n"), /unterminated string/);
});

test("every tracked Cargo manifest parses and workspace members cover every crate directory", () => {
  for (const rel of MANIFEST_PATHS) loadManifest(rel);

  const root = loadManifest("Cargo.toml");
  assertTable(root.workspace, "Cargo.toml [workspace]");
  assert.equal(root.workspace.resolver, "2");
  assert.ok(Array.isArray(root.workspace.members), "Cargo.toml [workspace].members is an array");
  const members = root.workspace.members;
  assert.ok(members.every((member) => typeof member === "string"), "workspace members are strings");
  assert.equal(new Set(members).size, members.length, "workspace members have no duplicates");
  assert.deepEqual([...members].sort(compareCodeUnits), CRATE_DIRS, "workspace members are exactly the crate directories");
  for (const member of members) {
    const memberDir = path.join(REPO, member);
    assert.ok(fs.existsSync(memberDir) && fs.statSync(memberDir).isDirectory(), `${member} directory exists`);
    assert.ok(fs.existsSync(path.join(memberDir, "Cargo.toml")), `${member}/Cargo.toml exists`);
  }

  assert.ok(Array.isArray(root.workspace["default-members"]), "Cargo.toml [workspace].default-members is an array");
  const defaultMembers = root.workspace["default-members"];
  assert.equal(new Set(defaultMembers).size, defaultMembers.length, "default-members have no duplicates");
  for (const member of defaultMembers) assert.ok(members.includes(member), `default member ${member} is a workspace member`);
  assert.equal(defaultMembers.includes("crates/consorsoffice-desktop"), false, "the desktop shell is not a default member");
  assert.deepEqual(
    [...defaultMembers].sort(compareCodeUnits),
    members.filter((member) => member !== "crates/consorsoffice-desktop").sort(compareCodeUnits),
    "default-members is every engine crate",
  );

  assert.ok(Array.isArray(root.workspace.exclude), "Cargo.toml [workspace].exclude is an array");
  assert.ok(root.workspace.exclude.includes("fuzz"), "fuzz stays outside the root workspace");
  const fuzz = loadManifest("fuzz/Cargo.toml");
  assertTable(fuzz.workspace, "fuzz/Cargo.toml [workspace]");
  assertTable(fuzz.package, "fuzz/Cargo.toml [package]");
  assert.ok(fs.existsSync(path.join(REPO, "fuzz/Cargo.lock")), "fuzz keeps its own lock file");

  const quicklook = loadManifest("apps/quicklook/rust/Cargo.toml");
  assertTable(quicklook.workspace, "apps/quicklook/rust/Cargo.toml [workspace]");
  assertTable(quicklook.package, "apps/quicklook/rust/Cargo.toml [package]");
  assert.equal(members.includes("apps/quicklook/rust"), false, "the Quick Look crate stays outside the root workspace");
  assert.ok(fs.existsSync(path.join(REPO, "apps/quicklook/rust/Cargo.lock")), "the Quick Look crate keeps its own lock file");

  const svg2pdf = loadManifest("vendor/svg2pdf/Cargo.toml");
  assertTable(svg2pdf.workspace, "vendor/svg2pdf/Cargo.toml [workspace]");
  assert.deepEqual(svg2pdf.workspace.members, [], "the vendored SVG writer lists no extra members");
  assert.deepEqual(svg2pdf.workspace["default-members"], ["."], "the vendored SVG writer defaults to itself");
});

test("workspace package metadata and member manifest inheritance agree", () => {
  const root = loadManifest("Cargo.toml");
  const metadata = root.workspace.package;
  assertTable(metadata, "Cargo.toml [workspace.package]");
  assertValidSemver(metadata.version, "workspace package version");
  assert.equal(metadata.edition, "2021");
  assert.ok(typeof metadata.license === "string" && metadata.license.trim().length > 0, "workspace license is set");
  const workspaceRust = parseMinorVersion(metadata["rust-version"], "workspace rust-version");
  assert.ok(workspaceRust[0] === 1 && workspaceRust[1] >= 88, "workspace rust-version is at least 1.88");

  const toolchain = read(".github/rust-toolchain-version").trim();
  const pinnedRust = parseMinorVersion(toolchain, "pinned Rust toolchain");
  assert.ok(
    workspaceRust[0] < pinnedRust[0] || (workspaceRust[0] === pinnedRust[0] && workspaceRust[1] <= pinnedRust[1]),
    "workspace rust-version does not exceed the pinned toolchain",
  );

  assertTable(root.workspace.lints, "Cargo.toml [workspace.lints]");
  for (const group of ["rust", "clippy"]) {
    const lints = root.workspace.lints[group];
    assertTable(lints, `Cargo.toml [workspace.lints.${group}]`);
    assert.ok(Object.keys(lints).length > 0, `workspace ${group} lints are defined`);
    for (const [name, level] of Object.entries(lints)) {
      assert.ok(LINT_LEVELS.has(level), `workspace lint ${group}.${name} has a valid level`);
    }
  }

  for (const member of root.workspace.members) {
    const rel = `${member}/Cargo.toml`;
    const manifest = loadManifest(rel);
    assertTable(manifest.package, `${rel} [package]`);
    assert.equal(manifest.package.name, path.posix.basename(member), `${rel} package name matches its directory`);
    for (const field of ["version", "edition", "license"]) {
      assert.ok(isWorkspaceInherited(manifest.package[field]), `${rel} inherits package.${field} from the workspace`);
    }
    if (member === "crates/consorsoffice-desktop") {
      const shellRust = parseMinorVersion(manifest.package["rust-version"], `${rel} rust-version`);
      assert.ok(
        shellRust[0] > workspaceRust[0] || (shellRust[0] === workspaceRust[0] && shellRust[1] >= workspaceRust[1]),
        `${rel} rust-version is not below the workspace MSRV`,
      );
      assert.ok(
        shellRust[0] < pinnedRust[0] || (shellRust[0] === pinnedRust[0] && shellRust[1] <= pinnedRust[1]),
        `${rel} rust-version does not exceed the pinned toolchain`,
      );
    } else {
      assert.ok(
        isWorkspaceInherited(manifest.package["rust-version"]),
        `${rel} inherits package.rust-version from the workspace`,
      );
    }
    assertTable(manifest.lints, `${rel} [lints]`);
    assert.equal(manifest.lints.workspace, true, `${rel} inherits the workspace lints`);
  }
});

test("workspace dependencies resolve to the root table and path dependencies exist", () => {
  const root = loadManifest("Cargo.toml");
  const workspaceDeps = root.workspace.dependencies;
  assertTable(workspaceDeps, "Cargo.toml [workspace.dependencies]");
  assert.ok(Object.keys(workspaceDeps).length > 0, "workspace dependencies are declared");
  for (const [name, spec] of Object.entries(workspaceDeps)) {
    assert.match(name, /^[A-Za-z0-9_-]+$/, `workspace dependency name ${name} is valid`);
    assertValidDependencySpec(spec, `Cargo.toml [workspace.dependencies].${name}`);
  }

  const usedWorkspaceDeps = new Set();
  const seenExceptions = new Set();

  const recordDirectOverride = (manifestRel, name, version, label) => {
    const key = `${manifestRel}:${name}`;
    assert.ok(
      DIRECT_WORKSPACE_EXCEPTIONS.has(key),
      `${label} duplicates a root workspace dependency; use workspace = true or record an exception`,
    );
    assert.equal(version, DIRECT_WORKSPACE_EXCEPTIONS.get(key), `${label} matches its recorded direct version`);
    seenExceptions.add(key);
  };

  for (const member of root.workspace.members) {
    const manifestRel = `${member}/Cargo.toml`;
    const manifest = loadManifest(manifestRel);
    for (const { kind, platform, table } of dependencyTables(manifest, manifestRel)) {
      for (const [name, spec] of Object.entries(table)) {
        assert.match(name, /^[A-Za-z0-9_-]+$/, `${manifestRel} dependency name ${name} is valid`);
        const label = `${manifestRel} ${platform ? `[target.'${platform}'.${kind}].` : `[${kind}].`}${name}`;
        assertValidDependencySpec(spec, label);
        if (typeof spec === "string") {
          if (workspaceDeps[name] !== undefined) recordDirectOverride(manifestRel, name, spec, label);
          continue;
        }
        if (spec.workspace === true) {
          assert.ok(Object.hasOwn(workspaceDeps, name), `${label} references a declared root workspace dependency`);
          usedWorkspaceDeps.add(name);
          continue;
        }
        if (typeof spec.path === "string") {
          assertPathDependency(manifestRel, name, spec.path, label);
          continue;
        }
        if (typeof spec.version === "string" && Object.hasOwn(workspaceDeps, name)) {
          recordDirectOverride(manifestRel, name, spec.version, label);
        }
      }
    }
  }

  for (const name of Object.keys(workspaceDeps)) {
    assert.ok(usedWorkspaceDeps.has(name), `root workspace dependency '${name}' is used by a member crate`);
  }
  assert.deepEqual(
    [...seenExceptions].sort(compareCodeUnits),
    [...DIRECT_WORKSPACE_EXCEPTIONS.keys()].sort(compareCodeUnits),
    "every recorded direct-version exception is still present",
  );

  for (const manifestRel of MANIFEST_PATHS) {
    if (manifestRel === "Cargo.toml" || root.workspace.members.some((member) => `${member}/Cargo.toml` === manifestRel)) continue;
    const manifest = loadManifest(manifestRel);
    if (!isPlainObject(manifest.package)) continue;
    const ownDeps = isPlainObject(manifest.workspace?.dependencies) ? manifest.workspace.dependencies : null;
    for (const { kind, platform, table } of dependencyTables(manifest, manifestRel)) {
      for (const [name, spec] of Object.entries(table)) {
        const label = `${manifestRel} ${platform ? `[target.'${platform}'.${kind}].` : `[${kind}].`}${name}`;
        assertValidDependencySpec(spec, label);
        if (isPlainObject(spec) && spec.workspace === true) {
          assert.ok(ownDeps !== null && Object.hasOwn(ownDeps, name), `${label} references a declared workspace dependency`);
        }
        if (isPlainObject(spec) && typeof spec.path === "string") {
          assertPathDependency(manifestRel, name, spec.path, label);
        }
      }
    }
  }
});

test("manifest library, binary and example paths exist", () => {
  for (const manifestRel of MANIFEST_PATHS) {
    const manifest = loadManifest(manifestRel);
    if (!isPlainObject(manifest.package)) continue;
    const manifestDir = path.dirname(path.join(REPO, manifestRel));
    const assertFile = (relative, label) => {
      const full = path.resolve(manifestDir, relative);
      assert.ok(fs.existsSync(full) && fs.statSync(full).isFile(), `${label} file '${relative}' exists`);
    };
    if (manifest.lib !== undefined) {
      assertTable(manifest.lib, `${manifestRel} [lib]`);
      if (manifest.lib.path !== undefined) assertFile(manifest.lib.path, `${manifestRel} [lib].path`);
    }
    for (const section of ["bin", "example", "test", "bench"]) {
      if (manifest[section] === undefined) continue;
      assert.ok(Array.isArray(manifest[section]), `${manifestRel} [[${section}]] is an array of tables`);
      for (const target of manifest[section]) {
        assertTable(target, `${manifestRel} [[${section}]] entry`);
        if (target.path !== undefined) assertFile(target.path, `${manifestRel} [[${section}]].path`);
      }
    }
    if (typeof manifest.package.build === "string") {
      assertFile(manifest.package.build, `${manifestRel} package.build`);
    }
    const hasLibrary = manifest.lib !== undefined || fs.existsSync(path.join(manifestDir, "src/lib.rs"));
    const hasBinary = (Array.isArray(manifest.bin) && manifest.bin.length > 0) || fs.existsSync(path.join(manifestDir, "src/main.rs"));
    assert.ok(hasLibrary || hasBinary, `${manifestRel} declares or ships a library or binary source`);
  }
});

test("root profiles and package overrides are valid and name real dependencies", () => {
  const root = loadManifest("Cargo.toml");
  assertTable(root.profile, "Cargo.toml [profile]");
  assertTable(root.profile.release, "Cargo.toml [profile.release]");
  assertTable(root.profile.dev, "Cargo.toml [profile.dev]");
  for (const [name, profile] of Object.entries(root.profile)) {
    assertProfileObject(profile, `Cargo.toml [profile.${name}]`);
  }

  const dependencyNames = new Set(Object.keys(root.workspace.dependencies));
  for (const member of root.workspace.members) {
    const manifest = loadManifest(`${member}/Cargo.toml`);
    for (const { table } of dependencyTables(manifest, `${member}/Cargo.toml`)) {
      for (const name of Object.keys(table)) dependencyNames.add(name);
    }
  }
  assertTable(root.profile.dev.package, "Cargo.toml [profile.dev.package]");
  assert.ok(Object.keys(root.profile.dev.package).length > 0, "root profile.dev.package has entries");
  for (const name of Object.keys(root.profile.dev.package)) {
    assert.ok(dependencyNames.has(name), `profile.dev.package.${name} names a dependency of the workspace`);
  }

  for (const manifestRel of MANIFEST_PATHS) {
    const manifest = loadManifest(manifestRel);
    if (manifest.profile === undefined) continue;
    assertTable(manifest.profile, `${manifestRel} [profile]`);
    for (const [name, profile] of Object.entries(manifest.profile)) {
      assertProfileObject(profile, `${manifestRel} [profile.${name}]`);
    }
  }
});

test("workspace and crate patch entries point at existing package directories", () => {
  for (const manifestRel of ["Cargo.toml", "apps/quicklook/rust/Cargo.toml"]) {
    const manifest = loadManifest(manifestRel);
    assertTable(manifest.patch, `${manifestRel} [patch]`);
    const patches = manifest.patch["crates-io"];
    assertTable(patches, `${manifestRel} [patch.crates-io]`);
    for (const [crateName, spec] of Object.entries(patches)) {
      const label = `${manifestRel} [patch.crates-io].${crateName}`;
      assertValidDependencySpec(spec, label);
      assert.equal(typeof spec.path, "string", `${label} uses a path source`);
      const targetDir = path.resolve(path.dirname(path.join(REPO, manifestRel)), spec.path);
      assert.ok(fs.existsSync(targetDir) && fs.statSync(targetDir).isDirectory(), `${label} path '${spec.path}' exists`);
      const targetManifest = path.join(targetDir, "Cargo.toml");
      if (fs.existsSync(targetManifest)) {
        const target = parseToml(fs.readFileSync(targetManifest, "utf8").replaceAll("\r\n", "\n"));
        assertTable(target.package, `${label} target package table`);
        assert.equal(target.package.name, crateName, `${label} target package name matches the patch key`);
      } else {
        const rel = path.relative(REPO, targetDir).replaceAll("\\", "/");
        assert.ok(SUBMODULES.has(rel), `${label} path without Cargo.toml is a declared submodule`);
      }
    }
  }
});
