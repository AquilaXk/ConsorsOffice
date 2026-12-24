// Contract tests for the vendor/ directory: tracked inventory, package manifests, license/notice
// metadata, reference closure, and intact files. Per-package license and provenance validators stay
// in verify-licenses.mjs and verify-rhwp-core.mjs; this suite pins the directory boundary and the
// cross-file references.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { resolveGitExecutable } from "./verify-rhwp-upstream.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const GIT = resolveGitExecutable();
const compareCodeUnits = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

const PACKAGES = {
  "vendor/rhwp-core": {
    manifest: "package.json",
    name: "rhwp",
    version: "0.9.3",
    license: "MIT",
    metadata: [
      "LICENSE",
      "PROVENANCE.json",
      "package.json",
      "rhwp.d.ts",
      "rhwp.js",
      "rhwp_bg.wasm",
      "rhwp_bg.wasm.d.ts",
    ],
    note: "PROVENANCE.json",
    rust: false,
  },
  "vendor/subsetter": {
    manifest: "Cargo.toml",
    name: "subsetter",
    version: "0.2.6",
    license: "MIT OR Apache-2.0",
    metadata: ["Cargo.toml", "LICENSE-APACHE", "LICENSE-MIT", "NOTICE", "PATCHES.md"],
    note: "PATCHES.md",
    rust: true,
  },
  "vendor/svg2pdf": {
    manifest: "Cargo.toml",
    name: "svg2pdf",
    version: "0.13.0",
    license: "MIT OR Apache-2.0",
    metadata: ["Cargo.toml", "LICENSE-APACHE", "LICENSE-MIT", "NOTICE", "README.md", "RHWP_PATCHES.md"],
    note: "RHWP_PATCHES.md",
    rust: true,
  },
};
const PACKAGE_DIRS = Object.keys(PACKAGES).sort(compareCodeUnits);
const UI_RELATIVE_VENDOR = ["vendor/mathlive", "vendor/solid-js"];
const REFERENCE_SKIP_EXACT = new Set(["docs/policy-decisions.md"]);
const REFERENCE_SKIP_PREFIXES = [
  "vendor/",
  "third_party/",
  "fixtures/",
  "scripts/test-",
  "scripts/test-support/",
  "scripts/webkit-dom/",
];
const VENDOR_REF_RE = /(?<![A-Za-z0-9_./-])vendor\/[A-Za-z0-9_./-]+/g;

function git(args) {
  const result = spawnSync(GIT, args, { cwd: REPO, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status !== 0) assert.fail(`git ${args.join(" ")} failed (${result.status}): ${result.stderr}`);
  return result;
}

function trackedFiles() {
  return git(["ls-files"]).stdout.split("\n").filter(Boolean).sort(compareCodeUnits);
}

function walkFiles(dir, base = dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(abs, base, out);
    else if (entry.isFile()) out.push(path.relative(base, abs).split(path.sep).join("/"));
  }
  return out;
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function stripTomlComment(raw) {
  let quoted = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '"' && raw[i - 1] !== "\\") quoted = !quoted;
    else if (ch === "#" && !quoted) return raw.slice(0, i);
  }
  return raw;
}

function bracketDelta(value, lineNo, errors) {
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch === '"' && value[i - 1] !== "\\") quoted = !quoted;
    else if (!quoted && (ch === "[" || ch === "{")) depth += 1;
    else if (!quoted && (ch === "]" || ch === "}")) depth -= 1;
  }
  if (quoted) errors.push(`line ${lineNo}: unterminated string`);
  return depth;
}

/** Minimal TOML reader for the package manifests under vendor/: sections, scalar assignments, balance. */
function parseCargoManifest(text) {
  const errors = [];
  const sections = new Map();
  let section = null;
  let pending = null;
  text.split(/\r?\n/).forEach((raw, index) => {
    const lineNo = index + 1;
    const line = stripTomlComment(raw).trim();
    if (!line) return;
    if (pending) {
      pending.value += ` ${line}`;
      pending.depth += bracketDelta(line, lineNo, errors);
      if (pending.depth < 0) {
        errors.push(`line ${lineNo}: unbalanced closing bracket`);
        pending.depth = 0;
      }
      if (pending.depth === 0) {
        sections.get(pending.section).set(pending.key, pending.value);
        pending = null;
      }
      return;
    }
    const header = /^\[([A-Za-z0-9_.-]+)\]$/.exec(line);
    if (header) {
      section = header[1];
      if (!sections.has(section)) sections.set(section, new Map());
      return;
    }
    if (line.startsWith("[")) {
      errors.push(`line ${lineNo}: malformed section header`);
      return;
    }
    const eq = line.indexOf("=");
    if (eq <= 0) {
      errors.push(`line ${lineNo}: expected key = value`);
      return;
    }
    if (section === null) {
      errors.push(`line ${lineNo}: assignment outside a section`);
      return;
    }
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim();
    const depth = bracketDelta(value, lineNo, errors);
    if (depth < 0) {
      errors.push(`line ${lineNo}: unbalanced closing bracket`);
      return;
    }
    if (depth > 0) pending = { section, key, value, depth };
    else sections.get(section).set(key, value);
  });
  if (pending) errors.push(`unterminated value for ${pending.key}`);
  return { sections, errors };
}

function tomlValue(sections, section, key) {
  return sections.get(section)?.get(key) ?? null;
}

function tomlString(raw) {
  if (typeof raw !== "string") return null;
  const quoted = /^"((?:[^"\\]|\\.)*)"$/.exec(raw.trim());
  if (!quoted) return null;
  try {
    return JSON.parse(`"${quoted[1]}"`);
  } catch {
    return null;
  }
}

function packageField(sections, key) {
  const raw = tomlValue(sections, "package", key);
  if (raw === null) return null;
  if (/^\{\s*workspace\s*=\s*true\s*\}$/.test(raw)) return tomlValue(sections, "workspace.package", key);
  return raw;
}

function cargoManifestProblems(rel, text) {
  const spec = PACKAGES[rel];
  const errors = [];
  const { sections, errors: syntax } = parseCargoManifest(text);
  errors.push(...syntax.map((error) => `${rel}/${spec.manifest}: ${error}`));
  if (errors.length > 0) return errors;
  const name = tomlString(packageField(sections, "name"));
  const version = tomlString(packageField(sections, "version"));
  const license = tomlString(packageField(sections, "license"));
  if (name !== spec.name) errors.push(`${rel}/${spec.manifest}: package name '${name}' differs from '${spec.name}'`);
  if (version !== spec.version) errors.push(`${rel}/${spec.manifest}: package version '${version}' differs from '${spec.version}'`);
  if (license !== spec.license) errors.push(`${rel}/${spec.manifest}: package license '${license}' differs from '${spec.license}'`);
  const libPath = tomlString(tomlValue(sections, "lib", "path") ?? '"src/lib.rs"');
  if (!libPath || !fs.existsSync(path.join(REPO, rel, libPath))) {
    errors.push(`${rel}/${spec.manifest}: lib path '${libPath}' does not exist`);
  }
  if (rel === "vendor/subsetter") {
    if (tomlValue(sections, "features", "default") !== "[]") errors.push(`${rel}/${spec.manifest}: default feature list must be empty`);
    const variableFeatures = tomlValue(sections, "features", "variable-fonts") ?? "";
    for (const dependency of ["skrifa", "write-fonts", "kurbo"]) {
      if (!variableFeatures.includes(`dep:${dependency}`)) {
        errors.push(`${rel}/${spec.manifest}: variable-fonts feature must keep dep:${dependency}`);
      }
    }
    for (const dependency of ["rustc-hash", "skrifa", "write-fonts", "kurbo"]) {
      if (!sections.get("dependencies")?.has(dependency)) {
        errors.push(`${rel}/${spec.manifest}: dependency '${dependency}' is missing`);
      }
    }
  }
  if (rel === "vendor/svg2pdf") {
    if (!/^"0\.2"/.test(tomlValue(sections, "workspace.dependencies", "subsetter") ?? "")) {
      errors.push(`${rel}/${spec.manifest}: workspace dependency subsetter must stay on 0.2`);
    }
    if (!sections.get("dependencies")?.has("subsetter")) errors.push(`${rel}/${spec.manifest}: subsetter dependency is missing`);
  }
  return errors;
}

function patchPaths(text, manifestDir) {
  let inPatch = false;
  const paths = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    if (!line) continue;
    if (line.startsWith("[")) {
      inPatch = line === "[patch.crates-io]";
      continue;
    }
    if (!inPatch) continue;
    const match = /\bpath\s*=\s*"([^"]+)"/.exec(line);
    if (match) paths.push(path.posix.normalize(path.posix.join(manifestDir, match[1])));
  }
  return paths;
}

function vendorReferenceProblems(refs, exists, packages = PACKAGE_DIRS) {
  const errors = [];
  for (const [ref, files] of [...refs].sort(([a], [b]) => compareCodeUnits(a, b))) {
    if (!exists(ref)) errors.push(`${ref} referenced by ${[...files].sort(compareCodeUnits).join(", ")} does not exist`);
  }
  for (const pkg of packages) {
    const referenced = [...refs.keys()].some((ref) => ref === pkg || ref.startsWith(`${pkg}/`));
    if (!referenced) errors.push(`${pkg} is not referenced by any code, script, manifest, or active document`);
  }
  return errors;
}

function validateVendorBytes(rel, bytes) {
  if (bytes.length === 0) return `${rel} is empty`;
  if (rel.endsWith(".wasm")) {
    if (bytes.length < 8 || bytes.subarray(0, 4).toString("hex") !== "0061736d" || bytes.readUInt32LE(4) !== 1) {
      return `${rel} is not a WebAssembly module version 1`;
    }
    return null;
  }
  if (rel.endsWith(".icc")) {
    if (bytes.length < 40 || bytes.readUInt32BE(0) !== bytes.length || bytes.toString("latin1", 36, 40) !== "acsp") {
      return `${rel} is not an intact ICC profile`;
    }
    return null;
  }
  if (bytes.includes(0)) return `${rel} contains a NUL byte in a text file`;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return `${rel} is not valid UTF-8`;
  }
  return null;
}

function rustSourceClosure(packageDir) {
  const errors = [];
  const seen = new Set();
  const visit = (rel) => {
    if (seen.has(rel)) return;
    seen.add(rel);
    const full = path.join(REPO, packageDir, rel);
    if (!fs.existsSync(full)) {
      errors.push(`${packageDir}/${rel} is missing`);
      return;
    }
    const text = fs.readFileSync(full, "utf8");
    const dir = path.posix.dirname(rel);
    const base = dir === "." ? "" : `${dir}/`;
    for (const match of text.matchAll(/^\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+([A-Za-z0-9_]+)\s*;/gm)) {
      const rustFile = `${base}${match[1]}.rs`;
      const modFile = `${base}${match[1]}/mod.rs`;
      if (fs.existsSync(path.join(REPO, packageDir, rustFile))) visit(rustFile);
      else if (fs.existsSync(path.join(REPO, packageDir, modFile))) visit(modFile);
      else errors.push(`${packageDir}/${rel} declares missing module '${match[1]}'`);
    }
    for (const match of text.matchAll(/include_(?:bytes|str)!\s*\(\s*"([^"]+)"\s*\)/g)) {
      visit(path.posix.normalize(dir === "." ? match[1] : `${dir}/${match[1]}`));
    }
  };
  visit("src/lib.rs");
  return { seen, errors };
}

test("vendor directory matches Git and every package has its declared metadata files", () => {
  const tracked = trackedFiles().filter((rel) => rel.startsWith("vendor/"));
  const disk = walkFiles(path.join(REPO, "vendor")).map((rel) => `vendor/${rel}`).sort(compareCodeUnits);
  assert.deepEqual(tracked, disk, "vendor/ tracked files differ from the files on disk");

  const vendorEntries = fs.readdirSync(path.join(REPO, "vendor"), { withFileTypes: true });
  assert.deepEqual(
    vendorEntries.filter((entry) => entry.isDirectory()).map((entry) => `vendor/${entry.name}`).sort(compareCodeUnits),
    PACKAGE_DIRS,
    "vendor/ package directories differ from the contract",
  );
  assert.deepEqual(
    vendorEntries.filter((entry) => !entry.isDirectory()).map((entry) => entry.name),
    [],
    "vendor/ root must not contain loose files",
  );

  for (const [rel, spec] of Object.entries(PACKAGES)) {
    const entries = fs.readdirSync(path.join(REPO, rel), { withFileTypes: true });
    const allowed = new Set([...spec.metadata, ...(spec.rust ? ["src"] : [])]);
    for (const entry of entries) {
      assert.ok(allowed.has(entry.name), `${rel}/${entry.name} is not registered in the vendor contract`);
      if (entry.name === "src") assert.equal(entry.isDirectory(), true, `${rel}/src must be a directory`);
      else assert.equal(entry.isFile(), true, `${rel}/${entry.name} must be a regular file`);
    }
    for (const name of spec.metadata) {
      const full = path.join(REPO, rel, name);
      assert.equal(fs.existsSync(full), true, `${rel}/${name} must exist`);
      assert.ok(fs.statSync(full).size > 0, `${rel}/${name} must not be empty`);
    }
    assert.equal(fs.existsSync(path.join(REPO, rel, spec.note)), true, `${rel}/${spec.note} must exist`);
  }
});

test("vendor manifests, provenance record, patch notes, and notices agree", () => {
  const config = JSON.parse(fs.readFileSync(path.join(REPO, "config/rhwp-upstream.json"), "utf8"));
  const notices = fs.readFileSync(path.join(REPO, "THIRD_PARTY_NOTICES.md"), "utf8");

  const pkg = JSON.parse(fs.readFileSync(path.join(REPO, "vendor/rhwp-core/package.json"), "utf8"));
  assert.equal(pkg.name, PACKAGES["vendor/rhwp-core"].name);
  assert.equal(pkg.version, config.version);
  assert.equal(pkg.license, config.license);
  assert.equal(pkg.repository?.url, String(config.url).replace(/\.git$/, ""));
  assert.equal(pkg.main, "rhwp.js");
  assert.equal(pkg.types, "rhwp.d.ts");
  assert.deepEqual([...pkg.files].sort(compareCodeUnits), ["rhwp.d.ts", "rhwp.js", "rhwp_bg.wasm"]);
  for (const file of [pkg.main, pkg.types, ...pkg.files]) {
    assert.equal(fs.existsSync(path.join(REPO, "vendor/rhwp-core", file)), true, `vendor/rhwp-core/${file} must exist`);
  }

  const provenance = JSON.parse(fs.readFileSync(path.join(REPO, "vendor/rhwp-core/PROVENANCE.json"), "utf8"));
  assert.equal(provenance.schemaVersion, 1);
  for (const key of ["source", "version", "commit", "rustToolchain", "wasmPackVersion", "wasmOptVersion"]) {
    assert.equal(typeof provenance[key], "string", `PROVENANCE.json ${key} must be a string`);
    assert.ok(provenance[key].length > 0, `PROVENANCE.json ${key} must not be empty`);
  }
  assert.equal(provenance.version, config.version);
  assert.equal(provenance.commit, config.commit);
  assert.ok(Array.isArray(provenance.localPatches), "PROVENANCE.json localPatches must be an array");
  assert.deepEqual(
    Object.keys(provenance.artifacts).sort(compareCodeUnits),
    PACKAGES["vendor/rhwp-core"].metadata.filter((name) => name !== "PROVENANCE.json").sort(compareCodeUnits),
  );
  for (const [name, entry] of Object.entries(provenance.artifacts)) {
    assert.ok(isPlainObject(entry) && Number.isInteger(entry.bytes) && entry.bytes > 0, `${name} bytes must be a positive integer`);
    assert.match(String(entry.sha256), /^[0-9a-f]{64}$/, `${name} sha256 must be 64 lowercase hex`);
  }

  for (const rel of ["vendor/subsetter", "vendor/svg2pdf"]) {
    const manifest = fs.readFileSync(path.join(REPO, rel, "Cargo.toml"), "utf8");
    assert.deepEqual(cargoManifestProblems(rel, manifest), []);
  }
  const subsetterPatchNotes = fs.readFileSync(path.join(REPO, "vendor/subsetter/PATCHES.md"), "utf8");
  for (const token of ["0.2.6", "Cargo.toml", "default", "variable-fonts", "patch.crates-io"]) {
    assert.ok(subsetterPatchNotes.includes(token), `vendor/subsetter/PATCHES.md must record ${token}`);
  }
  const svg2pdfPatchNotes = fs.readFileSync(path.join(REPO, "vendor/svg2pdf/RHWP_PATCHES.md"), "utf8");
  assert.ok(svg2pdfPatchNotes.includes("compression_level"), "vendor/svg2pdf/RHWP_PATCHES.md must record the local patch");
  assert.ok(svg2pdfPatchNotes.includes("svg2pdf"), "vendor/svg2pdf/RHWP_PATCHES.md must name the source package");

  for (const [rel, spec] of Object.entries(PACKAGES)) {
    assert.ok(notices.includes(rel), `THIRD_PARTY_NOTICES.md must mention ${rel}`);
    assert.ok(notices.includes(spec.license), `THIRD_PARTY_NOTICES.md must include license '${spec.license}' for ${rel}`);
    if (rel !== "vendor/rhwp-core") {
      assert.ok(new RegExp(`\\b${spec.name}\\b`).test(notices), `THIRD_PARTY_NOTICES.md must name ${spec.name}`);
    }
  }
});

test("vendor files are intact and every Rust source file is reachable from its package root", () => {
  const tracked = trackedFiles().filter((rel) => rel.startsWith("vendor/"));
  for (const rel of tracked) {
    const bytes = fs.readFileSync(path.join(REPO, rel));
    const problem = validateVendorBytes(rel, bytes);
    assert.equal(problem, null, problem ?? "");
  }
  const jsCheck = spawnSync(process.execPath, ["--check", path.join(REPO, "vendor/rhwp-core/rhwp.js")], { encoding: "utf8" });
  assert.equal(jsCheck.status, 0, `vendor/rhwp-core/rhwp.js failed node --check: ${jsCheck.stderr}`);

  for (const [rel, spec] of Object.entries(PACKAGES)) {
    if (!spec.rust) continue;
    const { seen, errors } = rustSourceClosure(rel);
    assert.deepEqual(errors, [], `broken Rust module references under ${rel}`);
    const sourceFiles = tracked
      .filter((file) => file.startsWith(`${rel}/src/`))
      .map((file) => file.slice(`${rel}/`.length))
      .sort(compareCodeUnits);
    assert.deepEqual([...seen].sort(compareCodeUnits), sourceFiles, `${rel}/src has unreferenced or missing files`);
  }
});

test("every vendor reference in code, scripts, manifests, and active docs exists", () => {
  const tracked = trackedFiles();
  const refs = new Map();
  for (const rel of tracked) {
    if (REFERENCE_SKIP_EXACT.has(rel)) continue;
    if (REFERENCE_SKIP_PREFIXES.some((prefix) => rel.startsWith(prefix))) continue;
    const bytes = fs.readFileSync(path.join(REPO, rel));
    if (bytes.includes(0)) continue;
    let text;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      continue;
    }
    for (const match of text.matchAll(VENDOR_REF_RE)) {
      let ref = match[0].replace(/[.,;:]+$/, "").replace(/\/+$/, "");
      if (!ref) continue;
      if (UI_RELATIVE_VENDOR.some((prefix) => ref === prefix || ref.startsWith(`${prefix}/`))) continue;
      if (!refs.has(ref)) refs.set(ref, new Set());
      refs.get(ref).add(rel);
    }
  }
  const problems = vendorReferenceProblems(refs, (ref) => fs.existsSync(path.join(REPO, ref)));
  assert.deepEqual(problems, []);

  for (const [manifestRel, manifestDir] of [
    ["Cargo.toml", "."],
    ["apps/quicklook/rust/Cargo.toml", "apps/quicklook/rust"],
  ]) {
    const manifest = fs.readFileSync(path.join(REPO, manifestRel), "utf8");
    const paths = patchPaths(manifest, manifestDir);
    for (const rel of paths) assert.equal(fs.existsSync(path.join(REPO, rel)), true, `${manifestRel} patches missing path ${rel}`);
    const vendorPatches = paths.filter((rel) => rel.startsWith("vendor/")).sort(compareCodeUnits);
    const rustPackages = PACKAGE_DIRS.filter((rel) => PACKAGES[rel].rust);
    assert.deepEqual(vendorPatches, rustPackages, `${manifestRel} must patch exactly the vendored Rust crates`);
  }
});

test("manifest, reference, and byte guards reject drifted, orphan, and corrupt inputs", () => {
  const baseManifest = fs.readFileSync(path.join(REPO, "vendor/subsetter/Cargo.toml"), "utf8");
  assert.ok(parseCargoManifest('[package\nname = "x"\n').errors.length > 0, "malformed section header is rejected");
  assert.ok(parseCargoManifest('[package]\nname = "x\n').errors.length > 0, "unterminated string is rejected");
  assert.ok(parseCargoManifest('[package]\nname = ["x"\n').errors.length > 0, "unterminated array is rejected");
  assert.ok(cargoManifestProblems("vendor/subsetter", baseManifest.replace('version = "0.2.6"', 'version = "0.2.7"')).some((e) => e.includes("version")));
  assert.ok(cargoManifestProblems("vendor/subsetter", baseManifest.replace("default = []", 'default = ["variable-fonts"]')).some((e) => e.includes("default feature")));
  assert.ok(cargoManifestProblems("vendor/svg2pdf", fs.readFileSync(path.join(REPO, "vendor/svg2pdf/Cargo.toml"), "utf8").replace('license = { workspace = true }', 'license = "GPL-3.0-only"')).some((e) => e.includes("license")));

  const refs = new Map([
    ["vendor/svg2pdf", new Set(["scripts/example.mjs"])],
    ["vendor/missing", new Set(["scripts/example.mjs"])],
  ]);
  const problems = vendorReferenceProblems(refs, (ref) => ref === "vendor/svg2pdf");
  assert.ok(problems.some((e) => e.includes("vendor/missing") && e.includes("does not exist")));
  assert.ok(problems.some((e) => e.includes("vendor/subsetter") && e.includes("not referenced")));

  assert.match(validateVendorBytes("vendor/x/a.wasm", Buffer.from("bad")), /WebAssembly/);
  assert.match(validateVendorBytes("vendor/x/a.icc", Buffer.from("bad")), /ICC/);
  assert.match(validateVendorBytes("vendor/x/a.md", Buffer.alloc(0)), /empty/);
  assert.match(validateVendorBytes("vendor/x/a.md", Buffer.from("a\0b")), /NUL/);
  assert.match(validateVendorBytes("vendor/x/a.md", Buffer.from([0xff, 0xfe])), /UTF-8/);
  assert.equal(validateVendorBytes("vendor/x/a.md", Buffer.from("ok\n")), null);
});
