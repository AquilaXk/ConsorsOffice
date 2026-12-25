// PD-836: Contract for the crates/ tree. Root Cargo workspace metadata (manifest parsing,
// members, dependencies, profiles) stays in the cargo-workspace-metadata contract; JSON and
// JavaScript syntax plus brand rules stay in check-repo-hygiene.mjs; vendor hashes stay in
// verify-ui-vendor.mjs; desktop icon freshness stays in test-generate-desktop-icons.mjs and the
// Pages fixtures stay in the format_pages Rust tests. This suite pins the gaps between them:
// directory inventory, empty or damaged text files, crate layout, the Rust module graph, local
// HTML/CSS/JS references, root crates/ path references in code, scripts and docs, and orphans.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { resolveGitExecutable } from "./verify-rhwp-upstream.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CRATES_DIR = path.join(REPO, "crates");
const UI_ROOT = "crates/consorsoffice-app/ui";
const compareCodeUnits = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const posixRel = (full) => path.relative(REPO, full).split(path.sep).join("/");

const CRATE_LAYOUT = {
  "crates/consorsoffice-app": ["Cargo.toml", "build.rs", "src", "tests", "ui"],
  "crates/consorsoffice-desktop": [
    "Cargo.toml",
    "Info.plist",
    "build.rs",
    "capabilities",
    "icons",
    "linux",
    "src",
    "tauri.conf.json",
    "tests",
  ],
  "crates/consorsoffice-formats": ["Cargo.toml", "src", "tests"],
  "crates/consorsoffice-layout": ["Cargo.toml", "src"],
  "crates/consorsoffice-sheet": ["Cargo.toml", "src", "tests"],
};

// Paths ignored by .gitignore that build tools may leave on disk between local runs.
const IGNORED_DIR_NAMES = new Set(["target", "node_modules", ".git"]);
const IGNORED_PATH_PREFIXES = [
  "crates/consorsoffice-app/ui/hwp-studio",
  "crates/consorsoffice-desktop/gen",
  "crates/consorsoffice-desktop/permissions",
];

const TEXT_EXTENSIONS = new Set([
  ".rs", ".js", ".mjs", ".json", ".toml", ".css", ".html", ".svg", ".md", ".txt",
  ".xml", ".plist", ".desktop", ".yml", ".yaml", ".sh", ".ps1", ".rtf",
]);
const CONSUMER_EXTENSIONS =
  /\.(?:rs|js|mjs|ts|tsx|json|toml|md|html|css|yml|yaml|sh|ps1|txt|xml|plist|desktop)$/;

// Files that describe external or historical layouts rather than this repository tree.
const NON_REPO_DOCS = new Set([
  "docs/policy-decisions.md", // historical decision log; paths moved by the PD-715 test merge
  "THIRD_PARTY_NOTICES.md", // registry package layout crates/<name>/<version>
  "vendor/svg2pdf/README.md", // upstream repository relative path
  "scripts/test-crates-contract.mjs", // this suite's negative probes
]);

// Synthetic paths passed to guards by their own tests rather than repository references.
const NON_REPO_PROBES = new Set([
  "crates/app/ui/gen",
  "crates/app/ui/gen/index.js",
  "crates/consorsoffice-app/src/a.rs",
  "crates/consorsoffice-app/ui/a.js",
  "crates/consorsoffice-app/ui/other.js",
  "crates/consorsoffice-app/ui/vendor/demo",
  "crates/consorsoffice-formats/tests/doc.rs",
  "crates/consorsoffice-formats/tests/fixtures/sample.docx",
  "crates/x.json",
  "crates/x/Cargo.toml",
  "crates/x/src/a.rs",
]);

const CRATES_PATH_RE = /(?<![A-Za-z0-9_./-])crates\/[A-Za-z0-9_./@-]+/g;

function git(args) {
  const result = spawnSync(resolveGitExecutable(), args, {
    cwd: REPO,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) assert.fail(`git ${args.join(" ")} failed (${result.status}): ${result.stderr}`);
  return result.stdout;
}

function trackedUnder(prefix) {
  return git(["ls-files", "--", prefix])
    .split(/\r?\n/)
    .filter(Boolean)
    .map((rel) => rel.split(path.sep).join("/"))
    .sort(compareCodeUnits);
}

function isIgnoredCratePath(rel) {
  return IGNORED_PATH_PREFIXES.some((prefix) => rel === prefix || rel.startsWith(`${prefix}/`));
}

function walkCrateFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory() && IGNORED_DIR_NAMES.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    const rel = posixRel(full);
    if (isIgnoredCratePath(rel)) continue;
    if (entry.isDirectory()) walkCrateFiles(full, out);
    else out.push(rel);
  }
  return out.sort(compareCodeUnits);
}

function readText(rel) {
  return fs.readFileSync(path.join(REPO, rel), "utf8");
}

function isTextFile(rel) {
  return TEXT_EXTENSIONS.has(path.extname(rel));
}

function declaredSubmodulePaths() {
  const file = path.join(REPO, ".gitmodules");
  if (!fs.existsSync(file)) return [];
  return [...fs.readFileSync(file, "utf8").matchAll(/^\s*path\s*=\s*(.+?)\s*$/gm)].map((match) => match[1]);
}

export function rustModuleBase(rel) {
  const base = path.posix.basename(rel);
  if (["lib.rs", "main.rs", "mod.rs", "build.rs"].includes(base)) return path.posix.dirname(rel);
  return path.posix.join(path.posix.dirname(rel), base.slice(0, -3));
}

function isRustRoot(rel) {
  const parts = rel.split("/");
  const local = parts.slice(2);
  if (local.length === 1 && local[0] === "build.rs") return true;
  if (local.length === 2 && local[0] === "src" && (local[1] === "lib.rs" || local[1] === "main.rs")) return true;
  if (local[0] === "src" && local[1] === "bin" && local.at(-1)?.endsWith(".rs")) return true;
  for (const root of ["tests", "examples", "benches"]) {
    if (local[0] !== root) continue;
    if (local.length === 2 && local[1].endsWith(".rs")) return true;
    if (local.length === 3 && local[2] === "main.rs") return true;
  }
  return false;
}

/** Adds the files a Rust source declares through `mod`, `#[path]` and `include*!`. */
export function collectRustReferences(rel, text, add) {
  const modPattern =
    /(?:^|\n)[ \t]*(?:#\[path\s*=\s*"([^"]+)"\][ \t]*\r?\n[ \t]*)?(?:pub(?:\([^)]*\))?\s+)?mod\s+([A-Za-z_][A-Za-z0-9_]*)\s*;/g;
  for (const match of text.matchAll(modPattern)) {
    const [, pathAttr, name] = match;
    if (pathAttr) {
      add(path.posix.normalize(path.posix.join(path.posix.dirname(rel), pathAttr)));
    } else {
      const base = rustModuleBase(rel);
      add(path.posix.join(base, `${name}.rs`));
      add(path.posix.join(base, name, "mod.rs"));
    }
  }
  for (const match of text.matchAll(/\binclude(?:_str|_bytes)?!\s*\(\s*"([^"]+)"/g)) {
    add(path.posix.normalize(path.posix.join(path.posix.dirname(rel), match[1])));
  }
}

/** Missing module/include targets and orphan Rust files across a set of `.rs` sources. */
export function rustReferenceProblems(entries, exists, submodules = []) {
  const problems = [];
  const roots = new Set();
  const referenced = new Set();
  for (const [rel, text] of entries) {
    if (!rel.endsWith(".rs")) continue;
    if (isRustRoot(rel)) roots.add(rel);
    const targets = new Set();
    collectRustReferences(rel, text, (target) => targets.add(target));
    for (const target of targets) referenced.add(target);
    for (const match of text.matchAll(/(?:^|\n)[ \t]*(?:#\[path\s*=\s*"([^"]+)"\][ \t]*\r?\n[ \t]*)?(?:pub(?:\([^)]*\))?\s+)?mod\s+([A-Za-z_][A-Za-z0-9_]*)\s*;/g)) {
      const [, pathAttr, name] = match;
      const candidates = pathAttr
        ? [path.posix.normalize(path.posix.join(path.posix.dirname(rel), pathAttr))]
        : [
            path.posix.join(rustModuleBase(rel), `${name}.rs`),
            path.posix.join(rustModuleBase(rel), name, "mod.rs"),
          ];
      if (!candidates.some((candidate) => exists(candidate))) {
        problems.push(`${rel}: mod ${name} has no file (${candidates.join(" or ")})`);
      }
    }
    for (const match of text.matchAll(/\binclude(?:_str|_bytes)?!\s*\(\s*"([^"]+)"/g)) {
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(rel), match[1]));
      const inSubmodule = submodules.some((prefix) => target === prefix || target.startsWith(`${prefix}/`));
      if (!exists(target) && !inSubmodule) problems.push(`${rel}: include ${match[1]} -> ${target} does not exist`);
    }
  }
  for (const [rel] of entries) {
    if (!rel.endsWith(".rs") || roots.has(rel) || referenced.has(rel)) continue;
    problems.push(`${rel}: Rust file is not declared from a crate or test root`);
  }
  return problems;
}

function resolveUiRef(fromRel, rawRef, baseRoot = UI_ROOT) {
  const cleaned = rawRef.split(/[?#]/)[0];
  if (cleaned.startsWith("/")) return path.posix.normalize(path.posix.join(baseRoot, cleaned.slice(1)));
  return path.posix.normalize(path.posix.join(path.posix.dirname(fromRel), cleaned));
}

/** Adds local references made by an HTML, CSS, JS or PROVENANCE file under crates/. */
export function collectUiReferences(rel, text, add) {
  if (rel.endsWith(".html")) {
    for (const match of text.matchAll(/\b(?:src|href)\s*=\s*["']([^"']+)["']/g)) {
      const ref = match[1];
      if (/^(?:[a-z][a-z0-9+.-]*:|#)/i.test(ref)) continue;
      add(resolveUiRef(rel, ref));
    }
  } else if (rel.endsWith(".css")) {
    for (const match of text.matchAll(/@import\s+(?:url\(\s*)?["']([^"']+)["']/g)) {
      if (/^[a-z][a-z0-9+.-]*:/i.test(match[1])) continue;
      add(resolveUiRef(rel, match[1]));
    }
    for (const match of text.matchAll(/url\(\s*["']?([^"')]+?)["']?\s*\)/g)) {
      const ref = match[1].trim();
      if (/^(?:[a-z][a-z0-9+.-]*:|#|data:)/i.test(ref)) continue;
      add(resolveUiRef(rel, ref));
    }
  } else if (rel.endsWith(".js") || rel.endsWith(".mjs")) {
    for (const match of text.matchAll(/(?:^|\n)[ \t]*(?:import|export)\s+(?:[^"']*?\s+from\s+)?["'](\.{1,2}\/[^"']+)["']/g)) {
      add(path.posix.normalize(path.posix.join(path.posix.dirname(rel), match[1])));
    }
    for (const match of text.matchAll(/\bimport\s*\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)/g)) {
      add(path.posix.normalize(path.posix.join(path.posix.dirname(rel), match[1])));
    }
  } else if (path.posix.basename(rel) === "PROVENANCE.json") {
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      return;
    }
    for (const name of Object.keys(parsed?.files ?? {})) {
      add(path.posix.join(path.posix.dirname(rel), name));
    }
  }
}

/** Missing local HTML/CSS/JS/PROVENANCE targets. Generated bundle paths are skipped. */
export function uiReferenceProblems(entries, exists) {
  const problems = [];
  for (const [rel, text] of entries) {
    if (!rel.endsWith(".html") && !rel.endsWith(".css") && !rel.endsWith(".js") && !rel.endsWith(".mjs") && path.posix.basename(rel) !== "PROVENANCE.json") {
      continue;
    }
    const refs = new Set();
    collectUiReferences(rel, text, (target) => refs.add(target));
    for (const target of refs) {
      if (isIgnoredCratePath(target)) continue;
      if (!exists(target)) problems.push(`${rel}: local reference ${target} does not exist`);
    }
  }
  return problems;
}

/** Missing literal `crates/...` paths in tracked text files. */
export function crateReferenceProblems(entries, exists) {
  const problems = [];
  for (const [rel, text] of entries) {
    if (NON_REPO_DOCS.has(rel) || /^scripts\/test-/.test(rel)) continue;
    for (const match of text.matchAll(CRATES_PATH_RE)) {
      const raw = match[0];
      const next = text[match.index + raw.length] ?? "";
      if (/[*{}$<>?]/.test(raw) || /[*{}$<>?]/.test(next)) continue;
      const token = raw.replace(/[.,;:)]+$/u, "").replace(/\/+$/u, "");
      if (!token || token === "crates") continue;
      if (/(?:^|\/)(?:target|node_modules|dist|\.astro)\//.test(token)) continue;
      if (NON_REPO_PROBES.has(token) || isIgnoredCratePath(token)) continue;
      if (!exists(token)) problems.push(`${rel}: crates path ${token} does not exist`);
    }
  }
  return problems.sort(compareCodeUnits);
}

function isConsumerSource(rel) {
  if (NON_REPO_DOCS.has(rel)) return false;
  if (rel.startsWith("scripts/test-support/") || rel.startsWith("scripts/webkit-dom/")) return false;
  return CONSUMER_EXTENSIONS.test(rel);
}

function consumerEntries() {
  const files = trackedUnder(".")
    .filter(isConsumerSource);
  return files.map((rel) => [rel, readText(rel)]);
}

/** Tracked crate files with no manifest, module, local UI or textual reference. */
export function crateOrphanProblems(crateFiles, sources) {
  const referenced = new Set();
  const roots = new Set();
  for (const rel of crateFiles) {
    if (rel.endsWith("/Cargo.toml") || (rel.endsWith(".rs") && isRustRoot(rel))) {
      roots.add(rel);
      referenced.add(rel);
    }
  }
  for (const [rel, text] of sources) {
    if (!rel.startsWith("crates/")) continue;
    if (rel.endsWith(".rs")) collectRustReferences(rel, text, (target) => referenced.add(target));
    collectUiReferences(rel, text, (target) => referenced.add(target));
  }
  const orphans = [];
  for (const rel of crateFiles) {
    if (referenced.has(rel)) continue;
    if (rel.endsWith(".rs")) {
      orphans.push(rel);
      continue;
    }
    const base = path.posix.basename(rel);
    const mentioned = sources.some(
      ([other, text]) => other !== rel && (text.includes(rel) || text.includes(base)),
    );
    if (!mentioned) orphans.push(rel);
  }
  return orphans.sort(compareCodeUnits);
}

const TRACKED_CRATES = trackedUnder("crates");
const TRACKED_SET = new Set(TRACKED_CRATES);
const TRACKED_REPO_SET = new Set(trackedUnder("."));
const CONSUMER_ENTRIES = consumerEntries();
const CRATE_ENTRIES = TRACKED_CRATES.map((rel) => [rel, readText(rel)]);
const SUBMODULES = declaredSubmodulePaths();

test("crates/ inventory matches tracked files and disk with the expected crate layout", () => {
  assert.ok(TRACKED_CRATES.length > 0, "crates/ is not empty");

  const topEntries = fs.readdirSync(CRATES_DIR, { withFileTypes: true }).sort((a, b) => compareCodeUnits(a.name, b.name));
  assert.deepEqual(
    topEntries.filter((entry) => entry.isDirectory()).map((entry) => entry.name),
    Object.keys(CRATE_LAYOUT).map((dir) => dir.slice("crates/".length)),
    "crates/ contains exactly the workspace crate directories",
  );
  assert.deepEqual(
    topEntries.filter((entry) => !entry.isDirectory()).map((entry) => entry.name),
    [],
    "crates/ has no loose top-level files",
  );
  for (const [crateDir, expected] of Object.entries(CRATE_LAYOUT).sort(([a], [b]) => compareCodeUnits(a, b))) {
    const actual = fs.readdirSync(path.join(REPO, crateDir), { withFileTypes: true })
      .map((entry) => entry.name)
      .sort(compareCodeUnits);
    assert.deepEqual(actual, [...expected].sort(compareCodeUnits), `${crateDir} top-level layout differs`);
  }

  const disk = walkCrateFiles(CRATES_DIR);
  assert.deepEqual(disk, TRACKED_CRATES, "tracked crates files must match the files on disk");
  const untracked = git(["ls-files", "--others", "--exclude-standard", "--", "crates"])
    .split(/\r?\n/)
    .filter(Boolean);
  assert.deepEqual(untracked, [], "crates/ must have no untracked files outside ignored build outputs");

  const problems = [];
  for (const rel of TRACKED_CRATES) {
    const full = path.join(REPO, rel);
    const stat = fs.lstatSync(full);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      problems.push(`${rel}: not a regular file`);
      continue;
    }
    if (stat.size === 0) {
      problems.push(`${rel}: empty file`);
      continue;
    }
    if (!isTextFile(rel)) continue;
    const buffer = fs.readFileSync(full);
    if (buffer.includes(0)) problems.push(`${rel}: NUL byte`);
    if (buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) problems.push(`${rel}: UTF-8 BOM`);
    let text;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    } catch {
      problems.push(`${rel}: invalid UTF-8`);
      continue;
    }
    if (/^(?:<<<<<<<|>>>>>>>)(?: |$)/m.test(text) || /^=======$/m.test(text)) {
      problems.push(`${rel}: conflict marker`);
    }
  }
  assert.deepEqual(problems, []);
});

test("every Rust module declaration resolves and every crate Rust file is reachable", () => {
  const rustEntries = CRATE_ENTRIES.filter(([rel]) => rel.endsWith(".rs"));
  assert.ok(rustEntries.length > 1000, "crate Rust sources are discovered");
  const problems = rustReferenceProblems(rustEntries, (rel) => TRACKED_REPO_SET.has(rel), SUBMODULES);
  assert.deepEqual(problems, []);
});

test("local HTML, CSS, JavaScript and vendor manifest references resolve", () => {
  const entries = CRATE_ENTRIES.filter(
    ([rel]) => rel.endsWith(".html") || rel.endsWith(".css") || rel.endsWith(".js")
      || rel.endsWith(".mjs") || path.posix.basename(rel) === "PROVENANCE.json",
  );
  assert.ok(entries.length > 400, "crate UI sources are discovered");
  assert.deepEqual(uiReferenceProblems(entries, (rel) => TRACKED_SET.has(rel)), []);
});

test("every crates/ path in production code, scripts and docs exists", () => {
  assert.ok(CONSUMER_ENTRIES.length > 1000, "consumer sources are discovered");
  assert.deepEqual(crateReferenceProblems(CONSUMER_ENTRIES, (rel) => fs.existsSync(path.join(REPO, rel))), []);
});

test("every tracked crate file is a manifest, entry point, reachable module or referenced file", () => {
  const orphanCandidates = crateOrphanProblems(TRACKED_CRATES, CONSUMER_ENTRIES);
  assert.deepEqual(orphanCandidates, []);
});

test("module, reference and orphan helpers reject missing, stale and unreferenced entries", () => {
  const rustEntries = [
    ["crates/x/src/lib.rs", "mod present;\n#[path = \"listed.rs\"]\nmod alias;\ninclude_str!(\"../data/table.txt\");\n"],
    ["crates/x/src/present.rs", ""],
    ["crates/x/src/listed.rs", ""],
    ["crates/x/src/orphan.rs", ""],
  ];
  const exists = (rel) => rustEntries.some(([name]) => name === rel) || rel === "crates/x/data/table.txt";
  assert.deepEqual(rustReferenceProblems(rustEntries, exists), [
    "crates/x/src/orphan.rs: Rust file is not declared from a crate or test root",
  ]);
  assert.ok(
    rustReferenceProblems([["crates/x/src/lib.rs", "mod missing;\ninclude_str!(\"../missing.txt\");\n"]], () => false)
      .some((problem) => problem.includes("mod missing has no file")),
  );
  assert.ok(
    rustReferenceProblems([["crates/x/src/lib.rs", "include_str!(\"../missing.txt\");\n"]], () => false)
      .some((problem) => problem.includes("missing.txt does not exist")),
  );
  assert.deepEqual(
    rustReferenceProblems(
      [["crates/x/src/lib.rs", "include_bytes!(\"../../../third_party/rhwp/file.bin\");\n"]],
      () => false,
      ["third_party/rhwp"],
    ),
    [],
  );

  const uiEntries = [
    ["crates/consorsoffice-app/ui/index.html", '<script src="./app.js"></script><link rel="stylesheet" href="./app.css">'],
    ["crates/consorsoffice-app/ui/app.js", 'import { x } from "./helper.js";\n'],
    ["crates/consorsoffice-app/ui/helper.js", "export const x = 1;\n"],
    ["crates/consorsoffice-app/ui/app.css", '.x { background: url("./image.svg"); }\n'],
    ["crates/consorsoffice-app/ui/image.svg", "<svg/>"],
  ];
  const uiExists = (rel) => uiEntries.some(([name]) => name === rel);
  assert.deepEqual(uiReferenceProblems(uiEntries, uiExists), []);
  assert.deepEqual(
    uiReferenceProblems(
      [
        ["crates/consorsoffice-app/ui/index.html", '<script src="./missing.js"></script>'],
        ["crates/consorsoffice-app/ui/app.js", 'import "./absent.js";\n'],
        ["crates/consorsoffice-app/ui/app.css", '.x { background: url("/hwp-studio/images/generated.svg"); }\n'],
      ],
      () => false,
    ),
    [
      "crates/consorsoffice-app/ui/index.html: local reference crates/consorsoffice-app/ui/missing.js does not exist",
      "crates/consorsoffice-app/ui/app.js: local reference crates/consorsoffice-app/ui/absent.js does not exist",
    ],
  );

  assert.deepEqual(
    crateReferenceProblems(
      [[
        "docs/example.md",
        "`crates/consorsoffice-app/src/missing.rs`, `crates/consorsoffice-app/src/benchmark*.rs`, "
          + "`crates/consorsoffice-app/ui/hwp-studio/index.html`, `crates/x/Cargo.toml`",
      ]],
      () => false,
    ),
    ["docs/example.md: crates path crates/consorsoffice-app/src/missing.rs does not exist"],
  );

  const orphans = crateOrphanProblems(
    [
      "crates/x/Cargo.toml",
      "crates/x/src/lib.rs",
      "crates/x/src/orphan.rs",
      "crates/x/data/orphan.bin",
      "crates/x/data/used.bin",
    ],
    [
      ["crates/x/Cargo.toml", "[package]\n"],
      ["crates/x/src/lib.rs", "mod used;\n"],
      ["crates/x/src/used.rs", ""],
      ["scripts/tool.mjs", 'const fixture = "crates/x/data/used.bin";\n'],
    ].concat([["crates/x/src/orphan.rs", ""], ["docs/notes.md", "mentions crates/x/data/used.bin only"]]),
  );
  assert.deepEqual(orphans, ["crates/x/data/orphan.bin", "crates/x/src/orphan.rs"]);
});
