// Contract tests for the submodule declaration (.gitmodules), its directory in the work tree,
// the repository hygiene list, and the local patch record/apply scripts. Uses temporary git
// repositories for the negative cases; no network access.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  checkGitlinkIndex,
  checkGitmodules,
  checkSubmoduleDirectory,
  parseGitmodulesDetailed,
  resolveGitExecutable,
  verifyUpstream,
  ROOT_MANIFEST_REL,
  SHELL_MANIFEST_REL,
} from "./verify-rhwp-upstream.mjs";
import {
  RHWP_PATCHES_REL,
  blobOid,
  checkRhwpPatchDirCoverage,
  checkRhwpPatchRecord,
  listUniquePatchEntries,
  loadRhwpPatches,
  parseUnifiedDiff,
} from "./rhwp-local-patches.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const CHECKOUT = path.join(HERE, "checkout-rhwp.mjs");
const CONFIG = JSON.parse(fs.readFileSync(path.join(REPO, "config/rhwp-upstream.json"), "utf8"));
const OTHER = "2b87681f944a28e26928e463026b4c4d4e2d4f40";
const compareCodeUnits = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

const dirs = [];
test.after(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function git(cwd, ...args) {
  return execFileSync(resolveGitExecutable(), args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function validGitmodules() {
  return fs.readFileSync(path.join(REPO, ".gitmodules"), "utf8");
}

function makeRepo() {
  const dir = tempDir("eo-gitmodules-");
  git(dir, "init", "-q");
  fs.mkdirSync(path.join(dir, "config"), { recursive: true });
  fs.copyFileSync(path.join(REPO, "config/rhwp-upstream.json"), path.join(dir, "config/rhwp-upstream.json"));
  fs.copyFileSync(path.join(REPO, RHWP_PATCHES_REL), path.join(dir, RHWP_PATCHES_REL));
  fs.cpSync(path.join(REPO, "patches/rhwp"), path.join(dir, "patches/rhwp"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".gitmodules"), validGitmodules());
  git(dir, "update-index", "--add", "--cacheinfo", `160000,${CONFIG.commit},${CONFIG.path}`);
  fs.cpSync(path.join(REPO, "vendor/rhwp-core"), path.join(dir, "vendor/rhwp-core"), { recursive: true });
  for (const rel of [SHELL_MANIFEST_REL, ROOT_MANIFEST_REL]) {
    fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true });
    fs.copyFileSync(path.join(REPO, rel), path.join(dir, rel));
  }
  return dir;
}

test(".gitmodules is valid, LF, tracked, and declares only the pinned entry", () => {
  const text = validGitmodules();
  assert.ok(text.endsWith("\n"), ".gitmodules should end with a newline");
  assert.ok(!text.includes("\r"), ".gitmodules must use LF line endings");
  assert.deepEqual(checkGitmodules(text, CONFIG), []);
  const detailed = parseGitmodulesDetailed(text);
  assert.deepEqual(detailed.errors, []);
  assert.deepEqual([...detailed.entries.keys()], [CONFIG.path]);
  assert.deepEqual(detailed.entries.get(CONFIG.path), {
    path: CONFIG.path,
    url: CONFIG.url,
    shallow: "true",
  });
  const listed = git(REPO, "config", "-f", ".gitmodules", "--list")
    .split("\n")
    .filter(Boolean)
    .sort(compareCodeUnits);
  assert.deepEqual(listed, [
    `submodule.${CONFIG.path}.path=${CONFIG.path}`,
    `submodule.${CONFIG.path}.shallow=true`,
    `submodule.${CONFIG.path}.url=${CONFIG.url}`,
  ].sort(compareCodeUnits));
  const tracked = git(REPO, "ls-files", "-s", "--", ".gitmodules").trim();
  assert.match(tracked, /^100644 [0-9a-f]{40} 0\t\.gitmodules$/);
});

test("the index records exactly one gitlink at the .gitmodules path and pinned commit", () => {
  const index = git(REPO, "ls-files", "-s");
  const links = index
    .split("\n")
    .map((line) => /^(\d+)\s+([0-9a-f]+)\s+\d+\t(.+)$/.exec(line.trim()))
    .filter((match) => match && match[1] === "160000")
    .map((match) => ({ mode: match[1], sha: match[2], file: match[3] }));
  assert.deepEqual(links, [{ mode: "160000", sha: CONFIG.commit, file: CONFIG.path }]);
  assert.deepEqual(checkGitlinkIndex(index, CONFIG), []);
});

test("the real submodule path is safe when present and every local patch is covered and well formed", () => {
  const dir = path.join(REPO, CONFIG.path);
  let stat = null;
  try {
    stat = fs.lstatSync(dir);
  } catch (err) {
    if (err?.code !== "ENOENT") throw err;
  }
  if (stat !== null) {
    assert.equal(stat.isSymbolicLink(), false, `${CONFIG.path} must not be a symbolic link`);
    assert.equal(stat.isDirectory(), true, `${CONFIG.path} must be a directory`);
    if (!fs.existsSync(path.join(dir, ".git"))) {
      assert.deepEqual(fs.readdirSync(dir), [], `${CONFIG.path} without a checkout must stay empty`);
    }
  }
  assert.deepEqual(checkSubmoduleDirectory(REPO, CONFIG), []);
  const patches = loadRhwpPatches(REPO);
  assert.ok(patches.size > 0, "the repository should record local patches");
  assert.deepEqual(checkRhwpPatchRecord(REPO, patches), []);
  assert.deepEqual(checkRhwpPatchDirCoverage(REPO, patches), []);
  const unique = listUniquePatchEntries(patches);
  assert.ok(unique.length > 0);
  const diskPatches = fs
    .readdirSync(path.join(REPO, "patches/rhwp"))
    .filter((name) => name.endsWith(".patch"))
    .map((name) => `patches/rhwp/${name}`)
    .sort(compareCodeUnits);
  assert.deepEqual(unique.map((entry) => entry.file).sort(compareCodeUnits), diskPatches);
  for (const entry of unique) {
    const parsed = parseUnifiedDiff(fs.readFileSync(path.join(REPO, entry.file), "utf8"));
    assert.deepEqual(parsed.errors, [], entry.file);
    assert.ok(parsed.files.length > 0, entry.file);
  }
});

test("hygiene requires the submodule, patch record, patch library, apply script and their tests", () => {
  const source = fs.readFileSync(path.join(REPO, "scripts/check-repo-hygiene.mjs"), "utf8");
  const contractBlock = /const REQUIRED_TRACKED_CONTRACTS = \[([\s\S]*?)\];/.exec(source);
  assert.ok(contractBlock, "REQUIRED_TRACKED_CONTRACTS should be present");
  const contracts = new Set([...contractBlock[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]));
  for (const rel of [
    ".gitmodules",
    "config/rhwp-upstream.json",
    "config/rhwp-local-patches.json",
    "scripts/verify-rhwp-upstream.mjs",
    "scripts/rhwp-local-patches.mjs",
    "scripts/checkout-rhwp.mjs",
    "scripts/test-gitmodules-contract.mjs",
    "scripts/test-rhwp-upstream.mjs",
    "scripts/test-rhwp-local-patches.mjs",
    "scripts/test-rhwp-checkout.mjs",
  ]) {
    assert.ok(contracts.has(rel), `hygiene must require ${rel}`);
  }
  const ignoredBlock = /const IGNORED_ROOT_PATHS = new Set\(\[([\s\S]*?)\]\)/.exec(source);
  assert.ok(ignoredBlock, "IGNORED_ROOT_PATHS should be present");
  assert.ok(ignoredBlock[1].includes(`"${CONFIG.path}"`), "hygiene must ignore only the declared submodule path");
});

test(".gitmodules syntax and keys fail closed on malformed entries, duplicates and extra keys", () => {
  const base = validGitmodules();
  const cases = [
    [base + "\tupdate = !false\n", /unexpected key 'update'/],
    [base + "\tnot a key value line\n", /malformed line/],
    [base + "[core]\n\tpath = x\n", /malformed section header/],
    [base + `[submodule "${CONFIG.path}"]\n\tpath = ${CONFIG.path}\n`, /duplicate submodule/],
    [base.replace(`\tpath = ${CONFIG.path}\n`, `\tpath = ${CONFIG.path}\n\tpath = ${CONFIG.path}\n`), /duplicate key 'path'/],
    [`\tpath = ${CONFIG.path}\n${base}`, /outside a \[submodule/],
  ];
  for (const [text, pattern] of cases) {
    const errors = checkGitmodules(text, CONFIG);
    assert.ok(errors.some((err) => pattern.test(err)), `${pattern} not reported: ${errors.join("; ")}`);
  }
});

test("the submodule path fails closed when it is a file, a symlink, or a non-empty non-checkout directory", () => {
  const dir = makeRepo();
  const full = path.join(dir, CONFIG.path);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, "not a directory\n");
  let errors = verifyUpstream(dir);
  assert.ok(errors.some((err) => err.includes(CONFIG.path) && err.includes("must be a directory")), errors.join("\n"));
  fs.rmSync(full);
  if (process.platform !== "win32") {
    const target = tempDir("eo-gitmodules-link-");
    fs.symlinkSync(target, full, "dir");
    errors = verifyUpstream(dir);
    assert.ok(errors.some((err) => err.includes(CONFIG.path) && err.includes("symbolic link")), errors.join("\n"));
    fs.unlinkSync(full);
  }
  fs.mkdirSync(full, { recursive: true });
  fs.writeFileSync(path.join(full, "stray.md"), "hidden\n");
  errors = verifyUpstream(dir);
  assert.ok(errors.some((err) => err.includes(CONFIG.path) && err.includes("not empty")), errors.join("\n"));
  fs.rmSync(path.join(full, "stray.md"));
  assert.deepEqual(verifyUpstream(dir), [], "an empty placeholder directory is the no-checkout state");
});

test("extra gitlinks and a non-gitlink index entry at the submodule path fail", () => {
  const dir = makeRepo();
  git(dir, "update-index", "--add", "--cacheinfo", `160000,${OTHER},vendor/extra`);
  let errors = verifyUpstream(dir);
  assert.ok(errors.some((err) => err.includes("unexpected gitlink") && err.includes("vendor/extra")), errors.join("\n"));
  git(dir, "update-index", "--force-remove", "vendor/extra");
  const blob = git(dir, "hash-object", "-w", "--stdin").trim();
  git(dir, "update-index", "--force-remove", CONFIG.path);
  git(dir, "update-index", "--add", "--cacheinfo", `100644,${blob},${CONFIG.path}`);
  errors = verifyUpstream(dir);
  assert.ok(errors.some((err) => err.includes("must be a gitlink")), errors.join("\n"));
});

function validDiff(rel) {
  return `diff --git a/${rel} b/${rel}\n--- a/${rel}\n+++ b/${rel}\n@@ -1 +1 @@\n-a\n+b\n`;
}

test("malformed, empty, or mistargeted patch diffs are rejected by the patch record check", () => {
  const root = tempDir("eo-diff-record-");
  fs.mkdirSync(path.join(root, "patches/rhwp"), { recursive: true });
  const patchFile = "patches/rhwp/change.patch";
  const record = {
    schemaVersion: 1,
    files: {
      "src/a.rs": {
        base: blobOid(Buffer.from("a\n")),
        patched: blobOid(Buffer.from("b\n")),
        patches: [{ id: "PD-403", file: patchFile, summary: "change a" }],
      },
    },
  };
  const check = (text) => {
    fs.writeFileSync(path.join(root, patchFile), text);
    return checkRhwpPatchRecord(root, new Map(Object.entries(record.files)));
  };
  assert.deepEqual(check(validDiff("src/a.rs")), []);
  assert.ok(check("").some((err) => err.includes("empty diff")));
  assert.ok(check("diff --git a/src/a.rs b/src/a.rs\n--- a/src/a.rs\n+++ b/src/a.rs\n@@ -1 +1 @@\n").some((err) => err.includes("truncated hunk")));
  assert.ok(check("diff --git a/src/a.rs b/src/a.rs\n--- a/src/b.rs\n+++ b/src/a.rs\n@@ -1 +1 @@\n-a\n+b\n").some((err) => err.includes("differs from diff header")));
  const wrongTarget = check(validDiff("src/b.rs"));
  assert.ok(wrongTarget.some((err) => err.includes("changes 'src/b.rs'")));
  assert.ok(wrongTarget.some((err) => err.includes("recorded target 'src/a.rs'")));
});

test("the guards agree when a recorded patch file goes missing, and checkout refuses unregistered patches first", () => {
  const dir = makeRepo();
  const [first] = listUniquePatchEntries(loadRhwpPatches(dir));
  fs.rmSync(path.join(dir, first.file));
  const errors = verifyUpstream(dir);
  assert.ok(errors.some((err) => err.includes(first.file) && err.includes("is missing")), errors.join("\n"));

  const root = tempDir("eo-checkout-patch-");
  fs.mkdirSync(path.join(root, "config"), { recursive: true });
  fs.mkdirSync(path.join(root, "patches/rhwp"), { recursive: true });
  fs.copyFileSync(path.join(REPO, "config/rhwp-upstream.json"), path.join(root, "config/rhwp-upstream.json"));
  fs.writeFileSync(path.join(root, "patches/rhwp/stray.patch"), validDiff("src/a.rs"));
  const res = spawnSync(process.execPath, [CHECKOUT, "--dry-run"], { cwd: root, encoding: "utf8" });
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /patches\/rhwp\/stray\.patch is present on disk but not registered/);
});
