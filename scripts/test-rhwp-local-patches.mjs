// Tests for scripts/rhwp-local-patches.mjs (PD-403): the record, applying the diffs to a work tree, the modified-tree
// check and the update plan, on temporary repositories; the last test checks the real record when rhwp is checked out.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  RHWP_PATCHES_REL,
  applyRhwpPatches,
  blobOid,
  checkPatchedTree,
  checkRhwpPatchDirCoverage,
  checkRhwpPatchRecord,
  loadRhwpPatches,
  planRhwpPatches,
  provenancePatches,
  resetPatchedFiles,
} from "./rhwp-local-patches.mjs";
import { resolveGitExecutable } from "./verify-rhwp-upstream.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FILE = "src/renderer/svg.rs";
const BASE_TEXT = "fn a() {}\nfn b() {}\nfn c() {}\n";
const PATCHED_TEXT = "fn a() {}\nfn b() { 1; }\nfn c() {}\n";

const dirs = [];
test.after(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

function git(cwd, ...args) {
  return execFileSync(resolveGitExecutable(), ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd, encoding: "utf8" });
}

/** A work tree (the clone of rhwp) with the base file committed, and a root with the record and one diff. */
function makeSetup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "eo-rhwp-patches-"));
  dirs.push(root);
  const dir = path.join(root, "third_party/rhwp");
  fs.mkdirSync(path.join(dir, "src/renderer"), { recursive: true });
  git(dir, "init", "-q");
  fs.writeFileSync(path.join(dir, FILE), BASE_TEXT);
  git(dir, "add", FILE);
  git(dir, "commit", "-q", "-m", "base");
  fs.writeFileSync(path.join(dir, FILE), PATCHED_TEXT);
  const diff = git(dir, "diff", "--", FILE);
  git(dir, "checkout", "-q", "--", FILE);
  fs.mkdirSync(path.join(root, "patches/rhwp"), { recursive: true });
  fs.mkdirSync(path.join(root, "config"), { recursive: true });
  fs.writeFileSync(path.join(root, "patches/rhwp/b.patch"), diff);
  const record = {
    schemaVersion: 1,
    files: {
      [FILE]: {
        base: blobOid(Buffer.from(BASE_TEXT)),
        patched: blobOid(Buffer.from(PATCHED_TEXT)),
        patches: [{ id: "PD-403", file: "patches/rhwp/b.patch", summary: "b returns after a statement" }],
      },
    },
  };
  fs.writeFileSync(path.join(root, RHWP_PATCHES_REL), JSON.stringify(record));
  return { root, dir };
}

test("the record is read and its structure is checked", () => {
  const { root } = makeSetup();
  const patches = loadRhwpPatches(root);
  assert.equal(patches.size, 1);
  assert.deepEqual(checkRhwpPatchRecord(root, patches), []);
  assert.equal(loadRhwpPatches(fs.mkdtempSync(path.join(os.tmpdir(), "eo-no-record-"))).size, 0);
  const broken = new Map([[FILE, { ...patches.get(FILE), patches: [{ id: "x", file: "../evil.patch", summary: "s" }] }]]);
  assert.ok(checkRhwpPatchRecord(root, broken).some((e) => e.includes("under patches/rhwp/")));
  const same = new Map([[FILE, { ...patches.get(FILE), patched: patches.get(FILE).base }]]);
  assert.ok(checkRhwpPatchRecord(root, same).some((e) => e.includes("two different")));
  const missing = new Map([[FILE, { ...patches.get(FILE), patches: [{ id: "x", file: "patches/rhwp/none.patch", summary: "s" }] }]]);
  assert.ok(checkRhwpPatchRecord(root, missing).some((e) => e.includes("is missing")));
});

test("the record rejects schema, duplicate entries, wrong targets, stale index hashes and out-of-order hunks", () => {
  const { root } = makeSetup();
  const patches = loadRhwpPatches(root);
  const record = patches.get(FILE);
  const recordPath = path.join(root, RHWP_PATCHES_REL);
  const original = fs.readFileSync(recordPath, "utf8");

  fs.writeFileSync(recordPath, JSON.stringify({ schemaVersion: 2, files: Object.fromEntries(patches) }));
  assert.ok(checkRhwpPatchRecord(root, loadRhwpPatches(root)).some((e) => e.includes("schemaVersion must be 1")));
  fs.writeFileSync(recordPath, original);

  const duplicated = new Map([[FILE, { ...record, patches: [record.patches[0], record.patches[0]] }]]);
  assert.ok(checkRhwpPatchRecord(root, duplicated).some((e) => e.includes("more than once")));

  const patchFile = path.join(root, "patches/rhwp/b.patch");
  const validDiff = fs.readFileSync(patchFile, "utf8");
  const indexLine = /^index ([0-9a-f]+)\.\.([0-9a-f]+)(.*)$/m.exec(validDiff);
  assert.ok(indexLine, "the generated diff has an index line");
  const oldIndex = `${indexLine[1]}..${indexLine[2]}`;
  fs.writeFileSync(patchFile, validDiff.replace(indexLine[0], `index ${"0".repeat(indexLine[1].length)}..${indexLine[2]}${indexLine[3]}`));
  assert.ok(checkRhwpPatchRecord(root, patches).some((e) => e.includes("differs from the recorded base/patched")));

  fs.writeFileSync(
    patchFile,
    [
      `diff --git a/src/other.rs b/src/other.rs`,
      `index ${oldIndex} 100644`,
      `--- a/src/other.rs`,
      `+++ b/src/other.rs`,
      `@@ -1 +1 @@`,
      `-a`,
      `+b`,
      "",
    ].join("\n"),
  );
  const wrongTarget = checkRhwpPatchRecord(root, patches);
  assert.ok(wrongTarget.some((e) => e.includes("does not apply to")));
  assert.ok(wrongTarget.some((e) => e.includes("touches 'src/other.rs' which has no record")));

  fs.writeFileSync(
    patchFile,
    [
      `diff --git a/${FILE} b/${FILE}`,
      `index ${oldIndex} 100644`,
      `--- a/${FILE}`,
      `+++ b/${FILE}`,
      `@@ -20 +20 @@`,
      `-a`,
      `+b`,
      `@@ -10 +10 @@`,
      `-c`,
      `+d`,
      "",
    ].join("\n"),
  );
  assert.ok(checkRhwpPatchRecord(root, patches).some((e) => e.includes("hunks in 'src/renderer/svg.rs' are out of order")));

  fs.writeFileSync(patchFile, "not a unified diff\n");
  assert.ok(checkRhwpPatchRecord(root, patches).some((e) => e.includes("is not a unified diff")));
  fs.writeFileSync(patchFile, validDiff);
  assert.deepEqual(checkRhwpPatchRecord(root, patches), []);
});

test("patch directory coverage fails closed when the directory is missing or a file is unregistered", () => {
  const emptyRoot = fs.mkdtempSync(path.join(os.tmpdir(), "eo-no-patch-dir-"));
  dirs.push(emptyRoot);
  assert.ok(checkRhwpPatchDirCoverage(emptyRoot, new Map([["x", {}]])).some((e) => e.includes("directory is missing")));
  const { root } = makeSetup();
  fs.writeFileSync(path.join(root, "patches/rhwp/orphan.patch"), "diff --git a/x b/x\n");
  assert.ok(checkRhwpPatchDirCoverage(root, loadRhwpPatches(root)).some((e) => e.includes("orphan.patch")));
});

test("patches listed on one file are applied in record order, and reversing the order is refused", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "eo-rhwp-order-"));
  dirs.push(root);
  const dir = path.join(root, "third_party/rhwp");
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  git(dir, "init", "-q");
  const base = "fn a() {}\nfn b() {}\nfn c() {}\n";
  const middle = "fn a() {}\nfn b() { 1; }\nfn c() {}\n";
  const final = "fn a() {}\nfn b() { 2; }\nfn c() {}\n";
  fs.writeFileSync(path.join(dir, "src/x.rs"), base);
  git(dir, "add", "src/x.rs");
  git(dir, "commit", "-q", "-m", "base");
  const baseCommit = git(dir, "rev-parse", "HEAD").trim();
  fs.writeFileSync(path.join(dir, "src/x.rs"), middle);
  git(dir, "add", "src/x.rs");
  git(dir, "commit", "-q", "-m", "middle");
  const first = git(dir, "diff", `${baseCommit}`, "HEAD", "--", "src/x.rs");
  fs.writeFileSync(path.join(dir, "src/x.rs"), final);
  const second = git(dir, "diff", "--", "src/x.rs");
  git(dir, "reset", "-q", "--hard", baseCommit);
  fs.mkdirSync(path.join(root, "patches/rhwp"), { recursive: true });
  const firstRel = "patches/rhwp/1-first.patch";
  const secondRel = "patches/rhwp/2-second.patch";
  fs.writeFileSync(path.join(root, firstRel), first);
  fs.writeFileSync(path.join(root, secondRel), second);
  const patchEntries = [
    { id: "PD-1", file: firstRel, summary: "first step" },
    { id: "PD-2", file: secondRel, summary: "second step" },
  ];
  const record = (entries) => new Map([["src/x.rs", { base: blobOid(Buffer.from(base)), patched: blobOid(Buffer.from(final)), patches: entries }]]);
  const patches = record(patchEntries);
  fs.mkdirSync(path.join(root, "config"), { recursive: true });
  fs.writeFileSync(path.join(root, RHWP_PATCHES_REL), JSON.stringify({ schemaVersion: 1, files: Object.fromEntries(patches) }));
  assert.deepEqual(checkRhwpPatchRecord(root, patches), []);
  applyRhwpPatches(root, dir, patches);
  assert.equal(fs.readFileSync(path.join(dir, "src/x.rs"), "utf8"), final);
  git(dir, "reset", "-q", "--hard", baseCommit);
  assert.throws(() => applyRhwpPatches(root, dir, record([patchEntries[1], patchEntries[0]])), /git apply|patch failed|error:/i);
});

test("a diff whose line ends became CRLF (Windows checkout) still applies to the recorded result", () => {
  const { root, dir } = makeSetup();
  const diffFile = path.join(root, "patches/rhwp/b.patch");
  fs.writeFileSync(diffFile, fs.readFileSync(diffFile, "utf8").replace(/\n/g, "\r\n"));
  applyRhwpPatches(root, dir, loadRhwpPatches(root));
  assert.equal(fs.readFileSync(path.join(dir, FILE), "utf8"), PATCHED_TEXT);
});

test("a work tree whose git config converts line ends to CRLF (Windows autocrlf) still gets the recorded result", () => {
  const { root, dir } = makeSetup();
  git(dir, "config", "core.autocrlf", "true");
  const patches = loadRhwpPatches(root);
  resetPatchedFiles(dir, patches);
  applyRhwpPatches(root, dir, patches);
  assert.equal(fs.readFileSync(path.join(dir, FILE), "utf8"), PATCHED_TEXT);
  resetPatchedFiles(dir, patches);
  assert.equal(fs.readFileSync(path.join(dir, FILE), "utf8"), BASE_TEXT);
});

test("the diffs are applied to the upstream file, again after a reset, and the result must be the recorded one", () => {
  const { root, dir } = makeSetup();
  const patches = loadRhwpPatches(root);
  applyRhwpPatches(root, dir, patches);
  assert.equal(fs.readFileSync(path.join(dir, FILE), "utf8"), PATCHED_TEXT);
  applyRhwpPatches(root, dir, patches); // already patched: nothing to do
  resetPatchedFiles(dir, patches);
  assert.equal(fs.readFileSync(path.join(dir, FILE), "utf8"), BASE_TEXT);
  applyRhwpPatches(root, dir, patches);
  assert.equal(fs.readFileSync(path.join(dir, FILE), "utf8"), PATCHED_TEXT);
});

test("a file that is neither the base nor the patched version, or a diff that gives another result, is refused", () => {
  const { root, dir } = makeSetup();
  const patches = loadRhwpPatches(root);
  fs.writeFileSync(path.join(dir, FILE), "fn other() {}\n");
  assert.throws(() => applyRhwpPatches(root, dir, patches), /neither the version/);
  resetPatchedFiles(dir, patches);
  const wrong = new Map([[FILE, { ...patches.get(FILE), patched: blobOid(Buffer.from("something else\n")) }]]);
  assert.throws(() => applyRhwpPatches(root, dir, wrong), /record says/);
});

test("a modified work tree passes only when the modified files are the recorded ones in their recorded state", () => {
  const { root, dir } = makeSetup();
  const patches = loadRhwpPatches(root);
  assert.ok(checkPatchedTree(dir, patches, []).some((e) => e.includes("differs from the recorded patched version")), "a recorded patch left at the base is refused even when git status is clean");
  applyRhwpPatches(root, dir, patches);
  assert.deepEqual(checkPatchedTree(dir, patches, []), []);
  assert.deepEqual(checkPatchedTree(dir, patches, [` M ${FILE}`]), []);
  fs.appendFileSync(path.join(dir, FILE), "// edit\n");
  assert.ok(checkPatchedTree(dir, patches, [` M ${FILE}`]).some((e) => e.includes("differs from the recorded patched version")));
  assert.ok(checkPatchedTree(dir, patches, [" M src/other.rs"]).some((e) => e.includes("not a recorded local patch")));
  assert.ok(checkPatchedTree(dir, patches, ["?? stray.txt"]).some((e) => e.includes("not a recorded local patch")));
});

test("an update is refused when rhwp changed a patched file, and passes when the file is the one the patches were made against", () => {
  const { root } = makeSetup();
  const remote = (text) => ({ readBlobAt: (_url, _commit, rel) => (rel === FILE && text !== null ? Buffer.from(text) : (() => { throw new Error("missing"); })()) });
  assert.deepEqual(planRhwpPatches({ root, remote: remote(BASE_TEXT), url: "u", commit: "c" }), []);
  const changed = planRhwpPatches({ root, remote: remote("fn a() {}\nfn b() {}\nfn c() { 2; }\n"), url: "u", commit: "c" });
  assert.equal(changed.length, 1);
  assert.match(changed[0], /rhwp changed it/);
  assert.match(changed[0], /PD-403/);
  const gone = planRhwpPatches({ root, remote: remote(null), url: "u", commit: "c" });
  assert.match(gone[0], /missing at the new rhwp commit/);
});

test("the module's PROVENANCE entry lists each patched file with its patched blob id", () => {
  const { root } = makeSetup();
  const [entry] = provenancePatches(loadRhwpPatches(root));
  assert.deepEqual(entry, { file: FILE, patched: blobOid(Buffer.from(PATCHED_TEXT)), patches: ["PD-403"] });
});

test("the real record is well formed and its diffs give the recorded blobs when rhwp is checked out", () => {
  const patches = loadRhwpPatches(REPO);
  assert.deepEqual(checkRhwpPatchRecord(REPO, patches), []);
  const config = JSON.parse(fs.readFileSync(path.join(REPO, "config/rhwp-upstream.json"), "utf8"));
  const dir = path.join(REPO, config.path);
  if (!fs.existsSync(path.join(dir, ".git"))) return;
  for (const [rel, record] of patches) {
    const current = blobOid(fs.readFileSync(path.join(dir, rel)));
    assert.ok([record.base, record.patched].includes(current), `${rel} is neither the base nor the patched version`);
  }
});
