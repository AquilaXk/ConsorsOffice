/**
 * Local patches on top of the pinned rhwp checkout (PD-403), kept the way the svg2pdf patches are (PD-101):
 * every patched file is recorded with the git blob id of the upstream file the patch was made against (`base`) and
 * of the patched result (`patched`), and the patches themselves are plain unified diffs in `patches/rhwp/`.
 *
 *  - `scripts/checkout-rhwp.mjs` validates the record and diff syntax, then resets the patched files to the
 *    pinned commit and applies the diffs in order,
 *  - `scripts/verify-rhwp-upstream.mjs` accepts a modified work tree only when the modified files are the recorded
 *    ones and their blob ids are the recorded `patched` ids,
 *  - `scripts/update-rhwp.mjs` refuses a new pin when rhwp changed a patched file (the patch must be merged by hand and
 *    the record updated) and says so before anything is written; an untouched file is patched again by the checkout,
 *  - `vendor/rhwp-core/PROVENANCE.json` records which patches the WebAssembly module was built with.
 *
 * Node built-in modules only.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

/** Git blob object id of `data` (the same as scripts/rhwp-svg2pdf.mjs; not imported, that module needs the verifier). */
export function blobOid(data) {
  const head = Buffer.from(`blob ${data.length}\0`);
  return crypto.createHash("sha1").update(head).update(data).digest("hex");
}

export const RHWP_PATCHES_REL = "config/rhwp-local-patches.json";
export const RHWP_PATCHES_DIR_REL = "patches/rhwp";
const SAFE_REL = /^[A-Za-z0-9_./-]+$/;
const OID = /^[0-9a-f]{40}$/;

function compareCodeUnits(a, b) {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

/** `{ file: { base, patched, patches: [{ id, file, summary }] } }` as a Map; empty when there is no record. */
export function loadRhwpPatches(root) {
  const file = path.join(root, RHWP_PATCHES_REL);
  if (!fs.existsSync(file)) return new Map();
  return new Map(Object.entries(JSON.parse(fs.readFileSync(file, "utf8")).files ?? {}));
}

/**
 * Deduplicates multi-file patches (such as a patch touching four source files) while keeping
 * deterministic manifest order. Returns `[{ file, ids, files: [{ rel, base, patched, summary }] }]`.
 */
export function listUniquePatchEntries(patches) {
  const byFile = new Map();
  for (const [rel, record] of patches) {
    for (const patch of record?.patches ?? []) {
      const patchFile = String(patch?.file ?? "");
      if (!byFile.has(patchFile)) {
        byFile.set(patchFile, { file: patchFile, ids: [], files: [] });
      }
      const entry = byFile.get(patchFile);
      if (patch?.id && !entry.ids.includes(patch.id)) entry.ids.push(patch.id);
      entry.files.push({
        rel,
        base: record.base,
        patched: record.patched,
        summary: patch?.summary ?? "",
      });
    }
  }
  return [...byFile.values()];
}

/** Fails closed when any `*.patch` file on disk under `patches/rhwp/` is missing from `config/rhwp-local-patches.json`. */
export function checkRhwpPatchDirCoverage(root, patches) {
  const errors = [];
  const dir = path.join(root, RHWP_PATCHES_DIR_REL);
  if (!fs.existsSync(dir)) {
    return patches.size > 0 ? [`${RHWP_PATCHES_DIR_REL} directory is missing`] : [];
  }
  const recorded = new Set(listUniquePatchEntries(patches).map((entry) => entry.file));
  const diskFiles = fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".patch"))
    .map((entry) => `${RHWP_PATCHES_DIR_REL}/${entry.name}`)
    .sort(compareCodeUnits);
  for (const rel of diskFiles) {
    if (!recorded.has(rel)) {
      errors.push(`${rel} is present on disk but not registered in ${RHWP_PATCHES_REL}`);
    }
  }
  return errors;
}

/** Parses a plain unified diff (git diff output) and reports its changed paths and syntax problems. */
export function parseUnifiedDiff(text) {
  const lines = String(text).replace(/\r\n/g, "\n").split("\n");
  const files = [];
  const errors = [];
  if (lines.every((line) => line === "")) return { files, errors: ["empty diff"] };
  let i = 0;
  const fail = (message) => errors.push(`line ${i + 1}: ${message}`);
  const stripPrefix = (value, prefix) => (value.startsWith(prefix) ? value.slice(prefix.length) : null);

  while (i < lines.length) {
    const line = lines[i];
    if (line === "" && i === lines.length - 1) break;
    const header = /^diff --git a\/(.+) b\/(.+)$/.exec(line);
    if (!header) {
      fail("patch is not a unified diff: expected a 'diff --git a/<path> b/<path>' header");
      break;
    }
    const oldPath = header[1];
    const newPath = header[2];
    if (oldPath !== newPath) {
      fail(`header paths differ ('${oldPath}' and '${newPath}')`);
      i += 1;
      continue;
    }
    const file = { path: oldPath, hunks: 0, index: null, hunkStarts: [] };
    files.push(file);
    i += 1;
    while (i < lines.length && /^(?:index |old mode |new mode |similarity index |dissimilarity index )/.test(lines[i])) {
      const indexMatch = /^index ([0-9a-f]+)\.\.([0-9a-f]+)(?: \d+)?$/.exec(lines[i]);
      if (indexMatch && file.index === null) file.index = { base: indexMatch[1], patched: indexMatch[2] };
      i += 1;
    }
    const oldHeader = /^--- (\/dev\/null|a\/.+)$/.exec(lines[i] ?? "");
    if (!oldHeader) {
      fail(`missing '--- a/<path>' header for ${file.path}`);
      break;
    }
    i += 1;
    const newHeader = /^\+\+\+ (\/dev\/null|b\/.+)$/.exec(lines[i] ?? "");
    if (!newHeader) {
      fail(`missing '+++ b/<path>' header for ${file.path}`);
      break;
    }
    i += 1;
    const oldDiffPath = oldHeader[1] === "/dev/null" ? null : stripPrefix(oldHeader[1], "a/");
    const newDiffPath = newHeader[1] === "/dev/null" ? null : stripPrefix(newHeader[1], "b/");
    if (oldDiffPath !== null && oldDiffPath !== file.path) {
      fail(`'---' path '${oldDiffPath}' differs from diff header path '${file.path}'`);
    }
    if (newDiffPath !== null && newDiffPath !== file.path) {
      fail(`'+++' path '${newDiffPath}' differs from diff header path '${file.path}'`);
    }
    while (i < lines.length && lines[i].startsWith("@@")) {
      const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?:.*)$/.exec(lines[i]);
      if (!hunk) {
        fail(`malformed hunk header '${lines[i].slice(0, 40)}'`);
        break;
      }
      const oldStart = Number(hunk[1]);
      const newStart = Number(hunk[3]);
      const previous = file.hunkStarts[file.hunkStarts.length - 1];
      if (previous && (oldStart <= previous.oldStart || newStart <= previous.newStart)) {
        fail(`hunks in '${file.path}' are out of order`);
        break;
      }
      file.hunkStarts.push({ oldStart, newStart });
      let oldRemaining = hunk[2] === undefined ? 1 : Number(hunk[2]);
      let newRemaining = hunk[4] === undefined ? 1 : Number(hunk[4]);
      file.hunks += 1;
      i += 1;
      while (oldRemaining > 0 || newRemaining > 0) {
        if (i >= lines.length || (i === lines.length - 1 && lines[i] === "")) {
          fail(`truncated hunk in ${file.path}`);
          break;
        }
        const body = lines[i];
        if (body.startsWith("\\")) {
          i += 1;
          continue;
        }
        if (body.startsWith(" ")) {
          oldRemaining -= 1;
          newRemaining -= 1;
        } else if (body.startsWith("-")) {
          oldRemaining -= 1;
        } else if (body.startsWith("+")) {
          newRemaining -= 1;
        } else {
          fail(`malformed hunk line in ${file.path}: '${body.slice(0, 40)}'`);
          break;
        }
        if (oldRemaining < 0 || newRemaining < 0) {
          fail(`hunk line counts exceed the header in ${file.path}`);
          break;
        }
        i += 1;
      }
      while (i < lines.length && lines[i].startsWith("\\")) i += 1;
      if (errors.length > 0) break;
    }
    if (errors.length > 0) break;
    if (file.hunks === 0) {
      fail(`no hunk for ${file.path}`);
      break;
    }
  }
  return { files, errors };
}

/** Structural problems of the record (schema, unsafe paths, bad ids, diff targets, hunk order, index chain, missing diffs). */
export function checkRhwpPatchRecord(root, patches) {
  const errors = [];
  const recordFile = path.join(root, RHWP_PATCHES_REL);
  if (fs.existsSync(recordFile)) {
    try {
      const document = JSON.parse(fs.readFileSync(recordFile, "utf8"));
      if (document?.schemaVersion !== 1) errors.push(`${RHWP_PATCHES_REL}: schemaVersion must be 1`);
      if (!document?.files || typeof document.files !== "object" || Array.isArray(document.files)) {
        errors.push(`${RHWP_PATCHES_REL}: files must be an object`);
      }
    } catch (err) {
      errors.push(`${RHWP_PATCHES_REL} cannot be parsed: ${err.message}`);
    }
  }
  const recordedFiles = new Set(patches.keys());
  const targetsByPatch = new Map();
  for (const [rel, record] of patches) {
    if (!SAFE_REL.test(rel) || rel.includes("..") || rel.startsWith("/")) errors.push(`${RHWP_PATCHES_REL}: unsafe path '${rel}'`);
    if (!OID.test(String(record?.base)) || !OID.test(String(record?.patched)) || record.base === record.patched) {
      errors.push(`${RHWP_PATCHES_REL}: ${rel} needs two different 40-digit blob ids (base, patched)`);
    }
    if (!Array.isArray(record?.patches) || record.patches.length === 0) errors.push(`${RHWP_PATCHES_REL}: ${rel} lists no patch`);
    const seen = new Set();
    for (const patch of record?.patches ?? []) {
      const patchRel = String(patch?.file);
      if (typeof patch?.file === "string" && seen.has(patch.file)) {
        errors.push(`${RHWP_PATCHES_REL}: ${rel} lists patch '${patch.file}' more than once`);
      }
      if (typeof patch?.file === "string") seen.add(patch.file);
      if (!SAFE_REL.test(patchRel) || patchRel.includes("..") || !patchRel.startsWith("patches/rhwp/")) {
        errors.push(`${RHWP_PATCHES_REL}: ${rel} patch '${patch?.file}' must be a file under patches/rhwp/`);
      } else if (!fs.existsSync(path.join(root, patch.file))) {
        errors.push(`${RHWP_PATCHES_REL}: ${rel} patch '${patch.file}' is missing`);
      } else {
        if (!targetsByPatch.has(patch.file)) targetsByPatch.set(patch.file, new Set());
        targetsByPatch.get(patch.file).add(rel);
      }
      if (typeof patch?.id !== "string" || typeof patch?.summary !== "string" || patch.summary.trim() === "") {
        errors.push(`${RHWP_PATCHES_REL}: ${rel} patch '${patch?.file}' needs an id and a summary`);
      }
    }
  }
  const parsedByPatch = new Map();
  for (const [patchFile, targets] of targetsByPatch) {
    const parsed = parseUnifiedDiff(fs.readFileSync(path.join(root, patchFile), "utf8"));
    parsedByPatch.set(patchFile, parsed);
    for (const message of parsed.errors) errors.push(`${patchFile}: ${message}`);
    if (parsed.errors.length > 0) continue;
    const changed = new Set(parsed.files.map((file) => file.path));
    for (const changedPath of changed) {
      if (!SAFE_REL.test(changedPath) || changedPath.includes("..") || changedPath.startsWith("/")) {
        errors.push(`${patchFile}: unsafe patch target '${changedPath}'`);
      }
      if (!targets.has(changedPath)) {
        errors.push(`${patchFile}: changes '${changedPath}' but ${RHWP_PATCHES_REL} registers it for ${[...targets].join(", ")}`);
        if (!recordedFiles.has(changedPath)) {
          errors.push(`${patchFile}: touches '${changedPath}' which has no record`);
        }
      }
    }
    for (const target of targets) {
      if (!changed.has(target)) {
        errors.push(`${patchFile}: recorded target '${target}' is not changed by the diff`);
        errors.push(`${patchFile}: patch does not apply to ${target}`);
      }
    }
  }
  const comparesIndexPrefix = (prefix, oid) => prefix.length > 0 && oid.startsWith(prefix);
  for (const [rel, record] of patches) {
    let previousIndex = null;
    for (const patch of record?.patches ?? []) {
      const patchFile = String(patch?.file);
      const parsed = parsedByPatch.get(patchFile);
      if (!parsed || parsed.errors.length > 0) continue;
      const section = parsed.files.find((file) => file.path === rel);
      if (!section || !section.index) continue;
      const index = section.index;
      const expected = previousIndex === null ? String(record?.base ?? "") : previousIndex.patched;
      if (
        (previousIndex === null ? OID.test(expected) : expected.length > 0)
        && !comparesIndexPrefix(index.base, expected)
        && !(previousIndex !== null && index.base.startsWith(previousIndex.patched))
      ) {
        errors.push(
          `${patchFile}: ${rel} patch '${patch.file}' index ${index.base}..${index.patched} `
            + `differs from the recorded base/patched ${String(record?.base).slice(0, 10)}..${String(record?.patched).slice(0, 10)}`,
        );
      }
      previousIndex = index;
    }
    if (
      previousIndex !== null
      && OID.test(String(record?.patched))
      && !comparesIndexPrefix(previousIndex.patched, String(record?.patched))
    ) {
      errors.push(
        `${RHWP_PATCHES_REL}: ${rel} index head ${previousIndex.patched} differs from the recorded base/patched `
          + `${String(record?.base).slice(0, 10)}..${String(record?.patched).slice(0, 10)}`,
      );
    }
  }
  return errors;
}

/** Blob ids are recorded over LF bytes, so no line-end conversion (Windows `core.autocrlf=true`) may touch the work tree. */
export const LF_GIT_CONFIG = ["-c", "core.autocrlf=false", "-c", "core.eol=lf"];

function git(cwd, args, input) {
  return execFileSync("git", [...LF_GIT_CONFIG, ...args], { cwd, encoding: "utf8", input, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"] });
}

const blobOf = (dir, rel) => (fs.existsSync(path.join(dir, rel)) ? blobOid(fs.readFileSync(path.join(dir, rel))) : null);

/** Puts every patched file back to the pinned commit's version (the work tree is a clone of rhwp, not of this repository). */
export function resetPatchedFiles(dir, patches) {
  for (const rel of patches.keys()) {
    if (blobOf(dir, rel) !== null) git(dir, ["checkout", "-q", "--", rel]);
  }
}

/** Applies the recorded diffs to a work tree whose patched files are at their upstream version; checks the result. */
export function applyRhwpPatches(root, dir, patches) {
  for (const [rel, record] of patches) {
    const before = blobOf(dir, rel);
    if (before === record.patched) continue;
    if (before !== record.base) {
      throw new Error(`${rel} is neither the version the patches were made against (${record.base.slice(0, 10)}) nor the patched one; it is ${String(before).slice(0, 10)}`);
    }
    for (const patch of record.patches) {
      // A Windows checkout may have turned the diff into CRLF; `git apply` rejects that, so feed it LF-only on stdin.
      const diff = fs.readFileSync(path.resolve(root, patch.file), "utf8").replace(/\r\n/g, "\n");
      git(dir, ["apply", "--whitespace=nowarn"], diff);
    }
    const after = blobOf(dir, rel);
    if (after !== record.patched) {
      throw new Error(`${rel} after its patches is ${String(after).slice(0, 10)}, the record says ${record.patched.slice(0, 10)}; update ${RHWP_PATCHES_REL}`);
    }
  }
}

/**
 * Judges the lines of `git status --porcelain` of the rhwp work tree: a modified file is allowed only when it is a
 * recorded one with its recorded `patched` blob. Returns the problems (empty when the tree is clean or patched as recorded).
 */
export function checkPatchedTree(dir, patches, porcelainLines) {
  const errors = [];
  // Every recorded patch that is checked out must be on disk in its patched state, even when git
  // status is silent because the file was left at the upstream base (for example after a pin move
  // or a new patch entry was pulled without running the checkout script).
  for (const [rel, record] of patches) {
    const current = blobOf(dir, rel);
    if (current !== null && current !== record.patched) {
      errors.push(`${rel} differs from the recorded patched version ${record.patched.slice(0, 10)} (run node scripts/checkout-rhwp.mjs)`);
    }
  }
  for (const line of porcelainLines) {
    // "XY path": the status may have lost its leading blank to a trim of the whole output.
    const [, status = "", rel = ""] = /^\s*(\S+)\s+(.*)$/.exec(line) ?? [];
    const record = patches.get(rel);
    if (!record || status !== "M") {
      errors.push(`${line.trim()} (not a recorded local patch)`);
    }
  }
  return errors;
}

/**
 * Update plan check: rhwp's own version of each patched file at the new commit must still be the one the patches were
 * made against. A changed file is a conflict: merge the patch by hand and update the record.
 */
export function planRhwpPatches({ root, remote, url, commit }) {
  const problems = [];
  for (const [rel, record] of loadRhwpPatches(root)) {
    let upstream;
    try {
      upstream = remote.readBlobAt(url, commit, rel);
    } catch {
      problems.push(`${rel} carries local patches (${record.patches.map((p) => p.id).join(", ")}) but is missing at the new rhwp commit; remove or move the patch and update ${RHWP_PATCHES_REL}`);
      continue;
    }
    const id = blobOid(upstream);
    if (id !== record.base) {
      problems.push(
        `${rel} carries local patches (${record.patches.map((p) => p.id).join(", ")}) but rhwp changed it (${record.base.slice(0, 10)} -> ${id.slice(0, 10)}); `
          + `merge the patches by hand (or drop them when rhwp made the same change) and update ${RHWP_PATCHES_REL}`,
      );
    }
  }
  return problems;
}

/** What the vendored module's PROVENANCE.json records of the patches it was built with. */
export function provenancePatches(patches) {
  return [...patches].map(([file, record]) => ({ file, patched: record.patched, patches: record.patches.map((p) => p.id) }));
}
