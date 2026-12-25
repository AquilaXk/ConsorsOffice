// Contract tests for the third_party/ directory: the tracked gitlink boundary, the sparse
// checkout manifest, and references into the pinned upstream tree. Submodule syntax and local
// patch records stay in test-gitmodules-contract / test-rhwp-local-patches; license classification
// stays in verify-licenses. This suite pins the directory inventory and cross-file references.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readConfig, resolveGitExecutable, sparseCheckoutPlan } from "./verify-rhwp-upstream.mjs";
import { loadRhwpPatches, listUniquePatchEntries } from "./rhwp-local-patches.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const GIT = resolveGitExecutable();
const CONFIG_REL = "config/rhwp-upstream.json";
const NOTICE_REL = "THIRD_PARTY_NOTICES.md";
const HISTORY_REL = "docs/policy-decisions.md";
const THIRD_PARTY_REL = "third_party";
const PREFIX = "third_party/rhwp";
const REF_RE = /third_party\/rhwp(?:\/[A-Za-z0-9_./{}$,*-]+)?/g;
const REQUIRED_SPARSE_ENTRIES = [
  "/Cargo.toml",
  "/Cargo.lock",
  "/rust-toolchain.toml",
  "/LICENSE",
  "/THIRD_PARTY_LICENSES.md",
  "/build.rs",
];
// Fixture-only paths inside temporary repositories, allowed only in the test that creates them.
const SYNTHETIC_REFERENCES = new Map([
  [`${PREFIX}/.git`, new Set(["scripts/test-hwp-studio.mjs"])],
  [`${PREFIX}/note.md`, new Set(["scripts/test-rhwp-upstream.mjs"])],
  [`${PREFIX}/rhwp-studio/src/a.ts`, new Set(["scripts/test-sort-comparator-rule.mjs"])],
  [`${PREFIX}/file.bin`, new Set(["scripts/test-crates-contract.mjs"])],
]);
const compareCodeUnits = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function git(args) {
  const result = spawnSync(GIT, args, { cwd: REPO, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status !== 0) assert.fail(`git ${args.join(" ")} failed (${result.status}): ${result.stderr}`);
  return result;
}

function trackedFiles() {
  return git(["ls-files"]).stdout.split("\n").filter(Boolean).sort(compareCodeUnits);
}

function indexEntries(prefix) {
  return git(["ls-files", "-s", "--", prefix])
    .stdout.split("\n")
    .filter(Boolean)
    .map((line) => {
      const match = /^(\d+)\s+([0-9a-f]+)\s+\d+\t(.+)$/.exec(line);
      assert.ok(match, `unparseable index line: ${line}`);
      return { mode: match[1], sha: match[2], path: match[3] };
    })
    .sort((a, b) => compareCodeUnits(a.path, b.path));
}

function thirdPartyInventoryProblems(tracked, declared, diskEntries) {
  const errors = [];
  const declaredByPath = new Map(declared.map((entry) => [entry.path, entry]));
  const seen = new Map();
  for (const entry of tracked) {
    const spec = declaredByPath.get(entry.path);
    if (!spec) {
      errors.push(`${entry.path} is tracked under ${THIRD_PARTY_REL}/ but not declared as a submodule`);
      continue;
    }
    if (seen.has(entry.path)) errors.push(`${entry.path} is listed more than once in the index`);
    seen.set(entry.path, entry);
    if (entry.mode !== "160000") errors.push(`${entry.path} must be a gitlink (160000), found mode ${entry.mode}`);
    else if (entry.sha !== spec.commit) errors.push(`${entry.path} gitlink ${entry.sha} differs from ${CONFIG_REL} commit ${spec.commit}`);
  }
  for (const spec of declared) {
    if (!seen.has(spec.path)) errors.push(`declared submodule ${spec.path} is missing from the index`);
  }
  const diskByRel = new Map(diskEntries.map((entry) => [entry.rel, entry]));
  for (const entry of diskEntries) {
    const abs = `${THIRD_PARTY_REL}/${entry.rel}`;
    const allowed = declared.some((spec) => abs === spec.path || abs.startsWith(`${spec.path}/`));
    if (!allowed) errors.push(`${abs} exists on disk under ${THIRD_PARTY_REL}/ but is not a declared submodule`);
  }
  for (const spec of declared) {
    const rel = spec.path.slice(`${THIRD_PARTY_REL}/`.length);
    const entry = diskByRel.get(rel);
    if (!entry) {
      errors.push(`${spec.path} is missing on disk`);
      continue;
    }
    if (entry.symlink) errors.push(`${spec.path} must not be a symbolic link`);
    else if (entry.kind !== "dir") errors.push(`${spec.path} must be a directory placeholder or checkout`);
    else if (!entry.checkout && !entry.empty) {
      errors.push(`${spec.path} exists without a checkout and is not empty (${entry.children.slice(0, 5).join(", ")})`);
    }
  }
  return errors;
}

function readDiskEntries(root, declared) {
  const base = path.join(root, THIRD_PARTY_REL);
  if (!fs.existsSync(base)) return [];
  const out = [];
  for (const name of fs.readdirSync(base).sort(compareCodeUnits)) {
    const abs = path.join(base, name);
    const stat = fs.lstatSync(abs);
    const checkout = stat.isDirectory() && fs.existsSync(path.join(abs, ".git"));
    out.push({
      rel: name,
      kind: stat.isSymbolicLink() ? "symlink" : stat.isDirectory() ? "dir" : "file",
      symlink: stat.isSymbolicLink(),
      checkout,
      empty: stat.isDirectory() ? fs.readdirSync(abs).length === 0 : false,
      children: stat.isDirectory() ? fs.readdirSync(abs).sort(compareCodeUnits) : [],
    });
  }
  return out;
}

function expandBraces(reference) {
  const match = /\{([^{}]+)\}/.exec(reference);
  if (!match) return [reference];
  const out = [];
  for (const alternative of match[1].split(",")) {
    const next = reference.slice(0, match.index) + alternative + reference.slice(match.index + match[0].length);
    out.push(...expandBraces(next));
  }
  return out;
}

function splitCommasOutsideBraces(raw) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch === "{") depth += 1;
    else if (ch === "}") depth = Math.max(0, depth - 1);
    else if (ch === "," && depth === 0) {
      parts.push(raw.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(raw.slice(start));
  return parts;
}

function collectThirdPartyReferences(sources) {
  const refs = new Map();
  for (const [rel, text] of sources) {
    if (rel.startsWith(`${THIRD_PARTY_REL}/`) || rel === HISTORY_REL) continue;
    if (text.includes("\0")) continue;
    for (const match of text.matchAll(REF_RE)) {
      if (match[0].includes("${")) continue;
      for (const part of splitCommasOutsideBraces(match[0])) {
        const cleaned = part.replace(/:\d+$/, "").replace(/[.,;:]+$/, "").replace(/\/+$/, "");
        if (!cleaned || cleaned === PREFIX) continue;
        if (SYNTHETIC_REFERENCES.get(cleaned)?.has(rel)) continue;
        for (const expanded of expandBraces(cleaned)) {
          const ref = expanded.replace(/\/+$/, "");
          if (!refs.has(ref)) refs.set(ref, new Set());
          refs.get(ref).add(rel);
        }
      }
    }
  }
  return refs;
}

function globMatches(pattern, value) {
  let p = 0;
  let v = 0;
  let star = -1;
  let resume = 0;
  while (v < value.length) {
    if (p < pattern.length && pattern[p] === value[v]) {
      p += 1;
      v += 1;
    } else if (p < pattern.length && pattern[p] === "*") {
      star = p;
      resume = v;
      p += 1;
    } else if (star >= 0 && value[v] !== "/") {
      p = star + 1;
      resume += 1;
      v = resume;
    } else {
      return false;
    }
  }
  while (p < pattern.length && pattern[p] === "*") p += 1;
  return p === pattern.length;
}

function sparsePatternProblems(patterns) {
  const errors = [];
  if (!Array.isArray(patterns) || patterns.length === 0) return ["sparse must be a non-empty list"];
  const seen = new Set();
  for (const pattern of patterns) {
    if (typeof pattern !== "string" || !pattern.startsWith("/") || pattern === "/") {
      errors.push(`sparse pattern '${pattern}' must be root-anchored`);
      continue;
    }
    if (pattern.includes("\\") || pattern.includes("..") || pattern.includes("//") || /[^A-Za-z0-9_./*-]/.test(pattern)) {
      errors.push(`sparse pattern '${pattern}' has an unsafe or unsupported character/segment`);
    }
    if (pattern.trim() !== pattern) errors.push(`sparse pattern '${pattern}' has surrounding whitespace`);
    if (seen.has(pattern)) errors.push(`sparse pattern '${pattern}' is duplicated`);
    seen.add(pattern);
  }
  return errors;
}

function sparseMatches(pattern, rel) {
  if (pattern.endsWith("/")) {
    const prefix = pattern.slice(1, -1);
    if (globMatches(prefix, rel)) return true;
    for (let index = 0; index < rel.length; index += 1) {
      if (rel[index] === "/" && globMatches(prefix, rel.slice(0, index))) return true;
    }
    return false;
  }
  return globMatches(pattern.slice(1), rel);
}

function sparseTreeProblems(patterns, treeFiles) {
  const errors = [];
  for (const pattern of patterns) {
    if (!treeFiles.some((rel) => sparseMatches(pattern, rel))) {
      errors.push(`sparse pattern '${pattern}' matches no file in the pinned tree`);
    }
  }
  return errors;
}

function referenceCovered(rel, patterns) {
  const dir = `${rel}/`;
  return patterns.some((pattern) => {
    if (sparseMatches(pattern, rel)) return true;
    if (sparseMatches(pattern, dir)) return true;
    const literal = pattern.slice(1);
    return literal.startsWith(dir);
  });
}

function referenceProblems(refs, patterns, exists) {
  const errors = [];
  for (const [ref, files] of [...refs].sort(([a], [b]) => compareCodeUnits(a, b))) {
    const rel = ref.slice(`${PREFIX}/`.length);
    const list = [...files].sort(compareCodeUnits).join(", ");
    if (exists && !exists(rel)) errors.push(`${ref} referenced by ${list} does not exist`);
    if (!referenceCovered(rel, patterns)) errors.push(`${ref} referenced by ${list} is not covered by the sparse manifest`);
  }
  return errors;
}

function readPinnedTree(config) {
  const dir = path.join(REPO, config.path);
  if (!fs.existsSync(path.join(dir, ".git"))) return null;
  return git(["-C", dir, "ls-tree", "-r", "--name-only", config.commit])
    .stdout.split("\n")
    .filter(Boolean);
}

const config = readConfig(REPO);
const patterns = sparseCheckoutPlan(config).sparse;
const pinnedTree = readPinnedTree(config);
const pinnedTreeSet = pinnedTree === null ? null : new Set(pinnedTree);
const pinnedTreeHasDirectory = pinnedTree === null
  ? null
  : (rel) => pinnedTree.some((entry) => entry.startsWith(`${rel}/`));

test("third_party contains only the declared submodule gitlink and no stray files", () => {
  const tracked = indexEntries(THIRD_PARTY_REL);
  assert.deepEqual(tracked, [{ mode: "160000", sha: config.commit, path: config.path }]);
  const disk = readDiskEntries(REPO, [{ path: config.path, commit: config.commit }]);
  assert.deepEqual(
    thirdPartyInventoryProblems(tracked, [{ path: config.path, commit: config.commit }], disk),
    [],
  );
  assert.deepEqual(disk.map((entry) => entry.rel), [config.path.slice(`${THIRD_PARTY_REL}/`.length)]);

  const root = path.join(REPO, THIRD_PARTY_REL);
  for (const name of fs.readdirSync(root)) {
    const stat = fs.lstatSync(path.join(root, name));
    assert.equal(stat.isSymbolicLink(), false, `${THIRD_PARTY_REL}/${name} must not be a symbolic link`);
  }
});

test("the sparse manifest is well formed and covers every referenced third_party path", () => {
  assert.deepEqual(sparsePatternProblems(patterns), []);
  for (const required of REQUIRED_SPARSE_ENTRIES) {
    assert.ok(patterns.includes(required), `sparse manifest must keep ${required}`);
  }
  const tracked = trackedFiles();
  const sources = new Map();
  for (const rel of tracked) {
    const full = path.join(REPO, rel);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) continue;
    let bytes;
    try {
      bytes = fs.readFileSync(full);
    } catch {
      continue;
    }
    if (bytes.includes(0)) continue;
    sources.set(rel, bytes.toString("utf8"));
  }
  const refs = collectThirdPartyReferences(sources);
  assert.ok(refs.size > 0, "expected references to the pinned submodule");
  assert.deepEqual(referenceProblems(refs, patterns, null), []);
});

test("third-party notices agree with the pinned version, submodule path and patch list", () => {
  const notices = fs.readFileSync(path.join(REPO, NOTICE_REL), "utf8");
  const start = notices.indexOf("## rhwp ");
  assert.ok(start >= 0, `${NOTICE_REL} must have the submodule notice section`);
  const rest = notices.slice(start);
  const next = rest.indexOf("\n## ", 1);
  const section = next < 0 ? rest : rest.slice(0, next);
  assert.ok(section.includes(`\`${config.path}\``), `${NOTICE_REL} must name the submodule path`);
  assert.ok(section.includes(`version ${config.version}`), `${NOTICE_REL} must state version ${config.version}`);
  assert.ok(section.includes(config.url.replace(/\.git$/, "")), `${NOTICE_REL} must record the pinned source`);
  assert.ok(section.includes(config.license), `${NOTICE_REL} must state the pinned license`);
  const patches = listUniquePatchEntries(loadRhwpPatches(REPO));
  assert.ok(patches.length > 0);
  assert.ok(section.includes(`${patches.length} local patches`), `${NOTICE_REL} must state ${patches.length} local patches`);
  for (const entry of patches) {
    assert.ok(section.includes(`\`${entry.file}\``), `${NOTICE_REL} must list ${entry.file}`);
  }
});

test("when the pinned checkout is present, sparse patterns and references match its tree", {
  skip: pinnedTree === null ? "third_party/rhwp is not checked out" : false,
}, () => {
  assert.deepEqual(sparseTreeProblems(patterns, pinnedTree), []);
  const tracked = trackedFiles();
  const sources = new Map();
  for (const rel of tracked) {
    const full = path.join(REPO, rel);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) continue;
    const bytes = fs.readFileSync(full);
    if (bytes.includes(0)) continue;
    sources.set(rel, bytes.toString("utf8"));
  }
  const refs = collectThirdPartyReferences(sources);
  const exists = (rel) => pinnedTreeSet.has(rel) || pinnedTreeHasDirectory(rel);
  assert.deepEqual(referenceProblems(refs, patterns, exists), []);
});

test("inventory, sparse and reference guards reject stray, orphan and uncovered inputs", () => {
  const declared = [{ path: config.path, commit: config.commit }];
  const emptyDisk = [{ rel: "rhwp", kind: "dir", symlink: false, checkout: false, empty: true, children: [] }];
  assert.deepEqual(thirdPartyInventoryProblems([{ mode: "160000", sha: config.commit, path: config.path }], declared, emptyDisk), []);

  const extraTracked = thirdPartyInventoryProblems(
    [
      { mode: "160000", sha: config.commit, path: config.path },
      { mode: "100644", sha: "0".repeat(40), path: `${THIRD_PARTY_REL}/notes.md` },
    ],
    declared,
    emptyDisk,
  );
  assert.ok(extraTracked.some((e) => e.includes("not declared as a submodule")));
  assert.ok(
    thirdPartyInventoryProblems([{ mode: "100644", sha: config.commit, path: config.path }], declared, emptyDisk)
      .some((e) => e.includes("must be a gitlink")),
  );
  assert.ok(
    thirdPartyInventoryProblems([{ mode: "160000", sha: "1".repeat(40), path: config.path }], declared, emptyDisk)
      .some((e) => e.includes("differs from")),
  );
  assert.ok(
    thirdPartyInventoryProblems(
      [{ mode: "160000", sha: config.commit, path: config.path }],
      declared,
      [{ rel: "other", kind: "dir", symlink: false, checkout: false, empty: true, children: [] }],
    ).some((e) => e.includes("not a declared submodule")),
  );
  assert.ok(
    thirdPartyInventoryProblems(
      [{ mode: "160000", sha: config.commit, path: config.path }],
      declared,
      [{ ...emptyDisk[0], empty: false, children: ["stray.md"] }],
    ).some((e) => e.includes("is not empty")),
  );

  assert.ok(sparsePatternProblems([]).length > 0);
  assert.ok(sparsePatternProblems(["/src/", "/src/"]).some((e) => e.includes("duplicated")));
  assert.ok(sparsePatternProblems(["src/"]).some((e) => e.includes("root-anchored")));
  assert.ok(sparsePatternProblems(["/../x/"]).some((e) => e.includes("unsafe")));
  assert.ok(sparsePatternProblems(["/src\\x/"]).some((e) => e.includes("unsafe")));

  assert.ok(sparseTreeProblems(["/missing/"], ["src/lib.rs"]).some((e) => e.includes("matches no file")));
  assert.deepEqual(sparseTreeProblems(["/src/", "/Cargo.toml"], ["src/lib.rs", "Cargo.toml"]), []);

  const refs = new Map([
    [`${PREFIX}/src/lib.rs`, new Set(["scripts/example.mjs"])],
    [`${PREFIX}/other/missing.md`, new Set(["scripts/example.mjs"])],
  ]);
  const problems = referenceProblems(refs, ["/src/"], (rel) => rel === "src/lib.rs");
  assert.ok(problems.some((e) => e.includes("not covered by the sparse manifest")));
  assert.ok(problems.some((e) => e.includes("does not exist")));
  assert.deepEqual(referenceProblems(new Map([[`${PREFIX}/rhwp-studio/src/a.ts`, new Set(["scripts/example.mjs"])]]), ["/rhwp-studio/"], () => true), []);
});
