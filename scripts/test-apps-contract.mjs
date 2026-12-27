// PD-834: Contract for the apps/ tree. Per-file overlay, font and Quick Look rules stay in
// test-hwp-studio.mjs and test-quicklook-config.mjs; package manifests and desktop config stay in
// their own contracts. This suite pins the directory boundary and the gaps between them:
// tracked/disk inventory, empty or damaged files, syntax of the app configs and plist resources,
// local asset and import references, Quick Look crate lock consistency, and orphan files.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { EXTENSIONS, entitlements, ffiHeader } from "./quicklook-config.mjs";
import { resolveGitExecutable } from "./verify-rhwp-upstream.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HWP = "apps/hwp-studio";
const QUICKLOOK = "apps/quicklook";
const MANIFEST_REL = "config/rhwp-studio-overrides.json";
const IGNORED_APP_DIRS = new Set(["node_modules", "target", ".git"]);
const HWP_ROOT_FILES = [
  `${HWP}/index.html`,
  `${HWP}/package-lock.json`,
  `${HWP}/package.json`,
  `${HWP}/static/print-loading.css`,
  `${HWP}/static/print.css`,
  `${HWP}/static/print.html`,
  `${HWP}/static/storage-shim.js`,
  `${HWP}/tsconfig.json`,
  `${HWP}/vite.candidate.config.ts`,
  `${HWP}/vite.config.ts`,
];
const TEXT_EXTENSIONS = /\.(?:mjs|js|ts|rs|json|ya?ml|toml|md|sh|ps1|html|css|swift|h|plist|entitlements|properties|txt)$/;
const SKIPPED_REFERENCE_PREFIXES = ["scripts/test-", "scripts/test-support/", "scripts/webkit-dom/"];
const APP_PATH_RE = /(?<![A-Za-z0-9_./-])(apps\/(?:hwp-studio|quicklook)\/[A-Za-z0-9_./@-]+)/g;
const REGISTRY_ALIAS = "registry+https://github.com/rust-lang/crates.io-index";

const compareCodeUnits = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const normalizeRel = (value) => value.split(path.sep).join("/");
const read = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");
const exists = (rel) => fs.existsSync(path.join(REPO, rel));

function git(args) {
  const result = spawnSync(resolveGitExecutable(), args, { cwd: REPO, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status !== 0) assert.fail(`git ${args.join(" ")} failed (${result.status}): ${result.stderr}`);
  return result.stdout;
}

function trackedUnder(prefix) {
  return git(["ls-files", "--", prefix])
    .split(/\r?\n/)
    .filter(Boolean)
    .map(normalizeRel)
    .sort(compareCodeUnits);
}

function walkAppFiles(dirRel) {
  const collected = [];
  const visit = (relDir) => {
    for (const entry of fs.readdirSync(path.join(REPO, relDir), { withFileTypes: true })) {
      const rel = `${relDir}/${entry.name}`;
      if (entry.isDirectory()) {
        if (!IGNORED_APP_DIRS.has(entry.name)) visit(rel);
      } else {
        collected.push(rel);
      }
    }
  };
  visit(dirRel);
  return collected.sort(compareCodeUnits);
}

const TRACKED_REPO = git(["ls-files"]).split(/\r?\n/).filter(Boolean).map(normalizeRel).sort(compareCodeUnits);
const TRACKED_APPS = TRACKED_REPO.filter((rel) => rel.startsWith("apps/"));
const TRACKED_APP_SET = new Set(TRACKED_APPS);
const EXISTS_TRACKED = (rel) => TRACKED_APP_SET.has(rel);

/** Well-formedness checks for the plist XML documents (declaration, Apple plist doctype, one root). */
export function xmlProblems(text) {
  const problems = [];
  const source = text.trim();
  if (!source.startsWith('<?xml version="1.0" encoding="UTF-8"?>')) problems.push("missing XML declaration");
  if (!source.includes('<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">')) {
    problems.push("missing Apple plist doctype");
  }
  if (!/<plist\s+version="1\.0"\s*>/.test(source)) problems.push('missing <plist version="1.0"> root');
  const body = source
    .replace(/^<\?xml[^?]*\?>/, "")
    .replace(/<!DOCTYPE[^>]*>/, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .trim();
  const stack = [];
  let roots = 0;
  let last = 0;
  for (const match of body.matchAll(/<(\/?)([A-Za-z_][\w.-]*)([^<>]*?)(\/?)>/g)) {
    const between = body.slice(last, match.index);
    if (between.includes("<")) problems.push(`stray '<' near offset ${match.index}`);
    if (between.trim() && stack.length === 0) problems.push("text outside the root element");
    last = match.index + match[0].length;
    const [, closing, name, , selfClosing] = match;
    if (closing) {
      if (selfClosing) problems.push(`malformed closing tag </${name}/>`);
      const open = stack.pop();
      if (open !== name) problems.push(`expected </${open ?? "none"}> before </${name}>`);
    } else {
      if (stack.length === 0) roots += 1;
      if (!selfClosing) stack.push(name);
    }
  }
  if (body.slice(last).includes("<")) problems.push("unterminated tag");
  if (body.slice(last).trim()) problems.push("trailing text outside the root element");
  if (stack.length > 0) problems.push(`unclosed tags: ${stack.join(", ")}`);
  if (roots !== 1) problems.push(`expected one root element, found ${roots}`);
  return problems;
}

/** Missing literal app paths in a set of [file, text] entries; globs and ignored build paths are skipped. */
export function appReferenceProblems(entries, pathExists) {
  const problems = [];
  for (const [file, text] of entries) {
    for (const match of text.matchAll(APP_PATH_RE)) {
      const ref = match[1].replace(/\.+$/u, "");
      if (ref.endsWith("/") || /[*{}$<>\\]/.test(ref)) continue;
      if (ref === `${HWP}/node_modules` || ref.includes("/node_modules/")) continue;
      if (ref.endsWith("/target") || ref.includes("/target/")) continue;
      if (!pathExists(ref)) problems.push(`${file}: ${ref}`);
    }
  }
  return problems;
}

function tomlSection(text, section) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim() === `[${section}]`);
  assert.ok(start >= 0, `missing [${section}] section`);
  const body = [];
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^\s*\[/.test(lines[index])) break;
    body.push(lines[index]);
  }
  return body.join("\n");
}

function tomlAssignments(sectionText) {
  const entries = new Map();
  for (const line of sectionText.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const match = /^([A-Za-z0-9_-]+)\s*=\s*(.+)$/.exec(trimmed);
    if (match) entries.set(match[1], match[2].trim());
  }
  return entries;
}

function tomlStringValue(sectionText, key) {
  const raw = tomlAssignments(sectionText).get(key);
  const match = raw ? /^"([^"]*)"$/.exec(raw) : null;
  assert.ok(match, `missing string value for ${key}`);
  return match[1];
}

function parseCargoLock(text) {
  const packages = [];
  for (const block of text.split("[[package]]").slice(1)) {
    const name = /^name = "([^"]+)"$/m.exec(block)?.[1];
    const version = /^version = "([^"]+)"$/m.exec(block)?.[1];
    assert.ok(name && version, "Cargo.lock package needs a name and version");
    const source = /^source = "([^"]+)"$/m.exec(block)?.[1] ?? null;
    const checksum = /^checksum = "([^"]+)"$/m.exec(block)?.[1] ?? null;
    const depsBlock = /^dependencies = \[([\s\S]*?)^\]/m.exec(block)?.[1] ?? "";
    const dependencies = [...depsBlock.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
    packages.push({ name, version, source, checksum, dependencies });
  }
  return packages;
}

function resolveSourceRef(fromRel, ref) {
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromRel), ref));
  const candidates = [base, `${base}.ts`, `${base}.css`, `${base}.js`, `${base}/index.ts`];
  return candidates.find((candidate) => fs.existsSync(path.join(REPO, candidate))) ?? null;
}

test("tracked files under apps/ match disk with no untracked, empty or damaged text files", () => {
  assert.ok(TRACKED_APPS.length > 0, "apps/ is not empty");
  assert.deepEqual(walkAppFiles("apps"), TRACKED_APPS, "tracked apps files must match the files on disk");
  const untracked = git(["ls-files", "--others", "--exclude-standard", "--", "apps"]).split(/\r?\n/).filter(Boolean);
  assert.deepEqual(untracked, [], "apps/ must have no untracked files outside ignored build outputs");

  const problems = [];
  for (const rel of TRACKED_APPS) {
    const full = path.join(REPO, rel);
    const stat = fs.lstatSync(full);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      problems.push(`${rel}: not a regular file`);
      continue;
    }
    const buffer = fs.readFileSync(full);
    if (buffer.length === 0) problems.push(`${rel}: empty file`);
    if (buffer.includes(0)) problems.push(`${rel}: NUL byte`);
    if (buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) problems.push(`${rel}: UTF-8 BOM`);
    let text;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    } catch {
      problems.push(`${rel}: invalid UTF-8`);
      continue;
    }
    if (/^(?:<<<<<<<|>>>>>>>)(?: |$)/m.test(text) || /^=======$/m.test(text)) problems.push(`${rel}: conflict marker`);
  }
  assert.deepEqual(problems, []);
});

test("app manifests, TypeScript, scripts and plist resources parse", () => {
  const problems = [];
  for (const rel of TRACKED_APPS) {
    if (rel.endsWith(".json")) {
      try {
        JSON.parse(read(rel));
      } catch (error) {
        problems.push(`${rel}: ${error.message}`);
      }
    } else if (rel.endsWith(".ts")) {
      try {
        const text = read(rel);
        try {
          stripTypeScriptTypes(text, { mode: "transform" });
        } catch (error) {
          const message = String(error.message).split(/\r?\n/, 1)[0];
          if (!/options\.mode.*'strip'/.test(message)) throw error;
          try {
            stripTypeScriptTypes(text, { mode: "strip" });
          } catch (stripError) {
            if (!/not supported in strip-only mode/.test(String(stripError.message))) throw stripError;
          }
        }
      } catch (error) {
        problems.push(`${rel}: ${String(error.message).split(/\r?\n/, 1)[0]}`);
      }
    } else if (rel.endsWith(".js")) {
      const result = spawnSync(process.execPath, ["--check", path.join(REPO, rel)], { encoding: "utf8" });
      if (result.status !== 0) {
        problems.push(`${rel}: ${(result.stderr || "syntax check failed").trim().split(/\r?\n/, 1)[0]}`);
      }
    } else if (rel.endsWith(".plist") || rel.endsWith(".entitlements")) {
      for (const problem of xmlProblems(read(rel))) problems.push(`${rel}: ${problem}`);
    }
  }
  assert.deepEqual(problems, []);
});

test("hwp-studio source imports, HTML assets and build inputs resolve", () => {
  const problems = [];
  for (const rel of TRACKED_APPS.filter((file) => file.startsWith(`${HWP}/`) && file.endsWith(".ts"))) {
    const text = read(rel);
    for (const match of text.matchAll(/(?:\bfrom\s+|\bimport\s*\(\s*|\bimport\s+)["'](\.{1,2}\/[^"']+)["']/g)) {
      const ref = match[1];
      if (!resolveSourceRef(rel, ref)) problems.push(`${rel}: unresolved relative import ${ref}`);
    }
  }
  for (const rel of TRACKED_APPS.filter((file) => file.startsWith(`${HWP}/`) && file.endsWith(".css"))) {
    const text = read(rel);
    for (const match of text.matchAll(/@import\s+(?:url\(\s*)?["']([^"']+)["']/g)) {
      const ref = match[1];
      if (!ref.startsWith(".")) continue;
      if (!resolveSourceRef(rel, ref)) problems.push(`${rel}: unresolved @import ${ref}`);
    }
  }

  const manifest = JSON.parse(read(MANIFEST_REL));
  const staticFiles = new Set(
    TRACKED_APPS.filter((rel) => rel.startsWith(`${HWP}/static/`)).map((rel) => path.posix.basename(rel)),
  );
  const verbatimFiles = new Set(manifest.verbatimAssets.map((asset) => asset.replace(/^public\//, "")));
  const emittedRootFiles = new Set([...staticFiles, ...verbatimFiles]);

  const indexHtml = read(`${HWP}/index.html`);
  for (const match of indexHtml.matchAll(/\b(?:src|href)\s*=\s*"([^"]+)"/g)) {
    const ref = match[1];
    if (/^(?:data:|#|https?:)/.test(ref)) continue;
    if (ref.startsWith("/src/")) {
      const target = `${HWP}/${ref.slice(1)}`;
      if (!EXISTS_TRACKED(target)) problems.push(`${HWP}/index.html: missing ${ref}`);
      continue;
    }
    if (ref.startsWith("./")) {
      if (!emittedRootFiles.has(ref.slice(2))) problems.push(`${HWP}/index.html: ${ref} is not emitted from static/ or verbatimAssets`);
      continue;
    }
    problems.push(`${HWP}/index.html: unsupported reference ${ref}`);
  }

  for (const rel of TRACKED_APPS.filter((file) => file.startsWith(`${HWP}/static/`) && file.endsWith(".html"))) {
    for (const match of read(rel).matchAll(/\b(?:src|href)\s*=\s*"([^"]+)"/g)) {
      const ref = match[1];
      if (/^(?:data:|#|https?:)/.test(ref)) continue;
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(rel), ref.split(/[?#]/)[0]));
      if (!EXISTS_TRACKED(target)) problems.push(`${rel}: missing ${ref}`);
    }
  }

  const printPages = read(`${HWP}/src/command/print-pages.ts`);
  assert.match(printPages, /link\.href = 'print\.css'/);
  if (!EXISTS_TRACKED(`${HWP}/static/print.css`)) problems.push(`${HWP}/static/print.css is missing for the print surface`);

  const vite = read(`${HWP}/vite.config.ts`);
  const upstream = JSON.parse(read("config/rhwp-upstream.json"));
  for (const token of ["config/rhwp-upstream.json", "assets/fonts", "vendor/rhwp-core/rhwp.js"]) {
    assert.ok(vite.includes(token), `${HWP}/vite.config.ts must reference ${token}`);
    if (!fs.existsSync(path.join(REPO, token))) problems.push(`${HWP}/vite.config.ts: missing ${token}`);
  }
  if (!fs.existsSync(path.join(REPO, upstream.path))) problems.push(`${HWP}/vite.config.ts: missing upstream path ${upstream.path}`);
  assert.deepEqual(problems, []);
});

test("every hwp-studio file is registered by the overlay manifest or the app skeleton", () => {
  const manifest = JSON.parse(read(MANIFEST_REL));
  const registry = new Map();
  for (const { id } of manifest.overrides) registry.set(`${HWP}/src/${id}.ts`, "override");
  for (const { path: assetPath } of manifest.assetOverrides) registry.set(`${HWP}/${assetPath}`, "asset override");
  const source = read("scripts/hwp-studio-overrides.mjs");
  const block = /const OVERLAY_NON_OVERRIDE = new Set\(\[([\s\S]*?)\]\);/.exec(source)?.[1];
  assert.ok(block, "scripts/hwp-studio-overrides.mjs lists the overlay-only files");
  for (const match of block.matchAll(/"([^"]+)"/g)) registry.set(`${HWP}/${match[1]}`, "overlay-only");

  const trackedHwp = new Set(TRACKED_APPS.filter((rel) => rel.startsWith(`${HWP}/`)));
  const problems = [];
  for (const rel of registry.keys()) {
    if (!EXISTS_TRACKED(rel)) problems.push(`registered overlay path does not exist: ${rel}`);
  }
  const known = new Set([...registry.keys(), ...HWP_ROOT_FILES]);
  for (const rel of HWP_ROOT_FILES) {
    if (!trackedHwp.has(rel)) problems.push(`expected app skeleton file is missing: ${rel}`);
  }
  for (const rel of trackedHwp) {
    if (!known.has(rel)) problems.push(`tracked hwp-studio file is not registered: ${rel}`);
  }
  assert.deepEqual(problems, []);
  const trackedNonSource = [...trackedHwp].filter((rel) => !rel.startsWith(`${HWP}/src/`)).sort(compareCodeUnits);
  assert.deepEqual(trackedNonSource, [...HWP_ROOT_FILES].sort(compareCodeUnits));
});

test("Quick Look inventory, Rust modules, local paths and lockfile stay consistent", () => {
  const qlTracked = TRACKED_APPS.filter((rel) => rel.startsWith(`${QUICKLOOK}/`));
  const registered = new Set();
  const addRegistered = (rel) => registered.add(normalizeRel(rel));
  for (const ext of EXTENSIONS) {
    addRegistered(path.relative(REPO, ext.infoPlist));
    for (const source of ext.sources) addRegistered(path.relative(REPO, source));
  }
  addRegistered(path.relative(REPO, ffiHeader));
  addRegistered(path.relative(REPO, entitlements));
  addRegistered(`${QUICKLOOK}/rust/Cargo.toml`);
  addRegistered(`${QUICKLOOK}/rust/Cargo.lock`);
  addRegistered(`${QUICKLOOK}/rust/src/lib.rs`);

  const libSource = read(`${QUICKLOOK}/rust/src/lib.rs`);
  const modules = [...libSource.matchAll(/^\s*(?:pub\s+)?mod\s+([a-z0-9_]+)\s*;/gm)].map((match) => match[1]);
  for (const moduleName of modules) addRegistered(`${QUICKLOOK}/rust/src/${moduleName}.rs`);
  const rustSources = qlTracked
    .filter((rel) => rel.startsWith(`${QUICKLOOK}/rust/src/`) && rel.endsWith(".rs"))
    .map((rel) => path.posix.basename(rel, ".rs"));
  const undeclared = rustSources.filter((name) => name !== "lib" && !modules.includes(name));
  assert.deepEqual(undeclared, [], "every Quick Look Rust source is declared by lib.rs");
  assert.deepEqual([...registered].sort(compareCodeUnits), [...qlTracked].sort(compareCodeUnits));

  const manifestRel = `${QUICKLOOK}/rust/Cargo.toml`;
  const manifest = read(manifestRel);
  const dependencies = new Set([
    ...tomlAssignments(tomlSection(manifest, "dependencies")).keys(),
    ...tomlAssignments(tomlSection(manifest, "dev-dependencies")).keys(),
  ]);
  const patchSection = tomlSection(manifest, "patch.crates-io");
  const localPaths = [];
  for (const section of ["dependencies", "dev-dependencies", "patch.crates-io"]) {
    for (const [name, raw] of tomlAssignments(tomlSection(manifest, section))) {
      const pathMatch = /path\s*=\s*"([^"]+)"/.exec(raw);
      if (pathMatch) localPaths.push({ name, rawPath: pathMatch[1] });
    }
  }
  const upstream = JSON.parse(read("config/rhwp-upstream.json"));
  for (const { name, rawPath } of localPaths) {
    const target = path.resolve(path.dirname(path.join(REPO, manifestRel)), rawPath);
    const rel = normalizeRel(path.relative(REPO, target));
    assert.ok(fs.existsSync(target) && fs.statSync(target).isDirectory(), `${name}: path ${rawPath} is missing`);
    if (!fs.existsSync(path.join(target, "Cargo.toml"))) {
      assert.equal(rel, upstream.path, `${name}: only the pinned submodule path may omit Cargo.toml before checkout`);
    }
  }
  assert.ok(tomlAssignments(patchSection).has("svg2pdf"));
  assert.ok(tomlAssignments(patchSection).has("subsetter"));

  const lock = parseCargoLock(read(`${QUICKLOOK}/rust/Cargo.lock`));
  const keys = new Set(lock.map((pkg) => `${pkg.name} ${pkg.version}`));
  assert.equal(keys.size, lock.length, "Cargo.lock has duplicate package versions");
  const byName = new Map();
  for (const pkg of lock) {
    if (!byName.has(pkg.name)) byName.set(pkg.name, []);
    byName.get(pkg.name).push(pkg);
  }
  const lockProblems = [];
  for (const pkg of lock) {
    if (pkg.source === null) {
      const allowedLocal =
        pkg.name === "consorsoffice-quicklook-ffi" ||
        pkg.name === "consorsoffice-formats" ||
        pkg.name === "rhwp" ||
        pkg.name.startsWith("rhwp-") ||
        pkg.name === "svg2pdf" ||
        pkg.name === "subsetter";
      if (!allowedLocal) lockProblems.push(`${pkg.name} ${pkg.version}: unexpected local package without source`);
    } else if (/^git\+https:\/\/github\.com\/AquilaXk\/(?:pgx2|pptx5|docx4|xlsx6|hwp2x)(?:\.git)?\?rev=[0-9a-f]{40}#[0-9a-f]{40}$/.test(pkg.source)) {
      // PD-954..PD-956: pinned full-SHA git dependencies for pure-Rust core engines pending crates.io publication (Cargo omits checksum for git sources).
    } else {
      if (pkg.source !== REGISTRY_ALIAS) lockProblems.push(`${pkg.name} ${pkg.version}: unexpected source ${pkg.source}`);
      if (!/^[0-9a-f]{64}$/.test(pkg.checksum ?? "")) lockProblems.push(`${pkg.name} ${pkg.version}: missing crates.io checksum`);
    }
    for (const dependency of pkg.dependencies) {
      const parts = dependency.split(" ");
      const name = parts[0];
      const version = parts[1];
      const candidates = byName.get(name) ?? [];
      const resolved = version ? candidates.some((candidate) => candidate.version === version) : candidates.length > 0;
      if (!resolved) lockProblems.push(`${pkg.name} ${pkg.version}: unresolved dependency ${dependency}`);
    }
  }
  assert.deepEqual(lockProblems, []);

  const singleLockPackage = (name) => {
    const matches = byName.get(name) ?? [];
    assert.equal(matches.length, 1, `Cargo.lock must have one ${name} package`);
    return matches[0];
  };
  const rootLock = singleLockPackage("consorsoffice-quicklook-ffi");
  const rootManifestVersion = tomlStringValue(tomlSection(manifest, "package"), "version");
  assert.equal(rootLock.version, rootManifestVersion);
  assert.deepEqual(
    rootLock.dependencies.map((dependency) => dependency.split(" ")[0]).sort(compareCodeUnits),
    [...dependencies].sort(compareCodeUnits),
  );
  const rootWorkspaceVersion = tomlStringValue(tomlSection(read("Cargo.toml"), "workspace.package"), "version");
  assert.equal(singleLockPackage("consorsoffice-formats").version, rootWorkspaceVersion);
  assert.equal(byName.has("rhwp"), false, "Quick Look Cargo.lock must not depend on rhwp after PD-956");
  assert.equal(singleLockPackage("hwp2x").version, "0.5.2");
  assert.equal(
    singleLockPackage("svg2pdf").version,
    tomlStringValue(tomlSection(read("vendor/svg2pdf/Cargo.toml"), "workspace.package"), "version"),
  );
  assert.equal(
    singleLockPackage("subsetter").version,
    tomlStringValue(tomlSection(read("vendor/subsetter/Cargo.toml"), "package"), "version"),
  );
});

test("literal app paths in tracked code, scripts, workflows and docs exist", () => {
  const entries = TRACKED_REPO.filter(
    (rel) => TEXT_EXTENSIONS.test(rel) && !SKIPPED_REFERENCE_PREFIXES.some((prefix) => rel.startsWith(prefix)),
  ).map((rel) => [rel, read(rel)]);
  assert.deepEqual(appReferenceProblems(entries, exists), []);
});

test("contract helpers report malformed XML and missing app paths", () => {
  assert.deepEqual(xmlProblems('<plist version="1.0"><dict></dict></plist>'), ["missing XML declaration", "missing Apple plist doctype"]);
  const broken = '<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>x</key></plist>';
  assert.ok(xmlProblems(broken).some((problem) => problem.includes("expected </dict>")));
  const problems = appReferenceProblems(
    [["sample.md", "`apps/quicklook/missing/file.swift` `apps/quicklook/**` `apps/quicklook/rust/target`"]],
    exists,
  );
  assert.deepEqual(problems, ["sample.md: apps/quicklook/missing/file.swift"]);
});
