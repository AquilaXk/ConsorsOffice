// Contract tests asserting that Stage 5B (PD-963) completely removed git submodules and
// `third_party/rhwp`, keeps zero stray `third_party/` tracked or disk entries, and maintains
// exact provenance and attribution for `vendor/hwp2x-core` and ejected MIT UI shell sources.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { resolveGitExecutable } from "./git-utils.mjs";
import { PROVENANCE_REL, checkVendorHwp2xCore } from "./verify-hwp2x-core.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const GIT = resolveGitExecutable();
const NOTICE_REL = "THIRD_PARTY_NOTICES.md";
const HISTORY_REL = "docs/policy-decisions.md";
const THIRD_PARTY_REL = "third_party";
const LEGACY_REF_RE = /third_party\/rhwp(?:\/[A-Za-z0-9_./{}$,*-]+)?/g;
// Historical or synthetic fixture mentions of `third_party/rhwp` allowed only in these files.
const ALLOWED_LEGACY_REF_FILES = new Set([
  HISTORY_REL,
  "docs/performance.md",
  "docs/rhwp-integration-design.md",
  "scripts/ignore-contract.mjs",
  "scripts/test-check-security-local.mjs",
  "scripts/test-third-party-contract.mjs",
  "scripts/test-crates-contract.mjs",
  "scripts/test-cargo-lock-contract.mjs",
  "scripts/test-hwp-studio-boundary-guard.mjs",
  "scripts/test-sort-comparator-rule.mjs",
  "scripts/test-vendor-contract.mjs",
  "scripts/test-root-files-contract.mjs",
  "scripts/test-apps-contract.mjs",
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

function indexEntries() {
  return git(["ls-files", "--stage"])
    .stdout.split("\n")
    .filter(Boolean)
    .map((line) => {
      const match = /^(\d+)\s+([0-9a-f]+)\s+\d+\t(.+)$/.exec(line);
      assert.ok(match, `unparseable index line: ${line}`);
      return { mode: match[1], sha: match[2], path: match[3] };
    });
}

export function thirdPartyAbsenceProblems(entries, diskEntries, hasGitmodules) {
  const errors = [];
  if (hasGitmodules) errors.push(".gitmodules must not exist");
  for (const entry of entries) {
    if (entry.mode === "160000") errors.push(`${entry.path}: unexpected gitlink (160000)`);
    if (entry.path === THIRD_PARTY_REL || entry.path.startsWith(`${THIRD_PARTY_REL}/`)) {
      errors.push(`${entry.path}: unexpected tracked entry under ${THIRD_PARTY_REL}/`);
    }
  }
  for (const name of diskEntries) {
    errors.push(`${THIRD_PARTY_REL}/${name}: unexpected file or directory on disk`);
  }
  return errors;
}

export function legacyReferenceProblems(sources, allowedFiles = ALLOWED_LEGACY_REF_FILES) {
  const errors = [];
  for (const [rel, text] of sources) {
    if (allowedFiles.has(rel)) continue;
    const hits = [...text.matchAll(LEGACY_REF_RE)].map((m) => m[0]);
    if (hits.length > 0) {
      errors.push(`${rel}: stale third_party/rhwp reference (${hits[0]})`);
    }
  }
  return errors;
}

test("repository has zero git submodules, no .gitmodules, and no tracked or disk third_party/ entries", () => {
  const entries = indexEntries();
  const thirdPartyDir = path.join(REPO, THIRD_PARTY_REL);
  const diskEntries = fs.existsSync(thirdPartyDir) ? fs.readdirSync(thirdPartyDir).sort(compareCodeUnits) : [];
  const problems = thirdPartyAbsenceProblems(entries, diskEntries, fs.existsSync(path.join(REPO, ".gitmodules")));
  assert.deepEqual(problems, []);
});

test("no tracked code, script, workflow, or active doc retains a live third_party/rhwp reference", () => {
  const sources = new Map();
  for (const rel of trackedFiles()) {
    const full = path.join(REPO, rel);
    if (!fs.existsSync(full) || !fs.lstatSync(full).isFile()) continue;
    const bytes = fs.readFileSync(full);
    if (bytes.includes(0)) continue;
    sources.set(rel, bytes.toString("utf8"));
  }
  assert.deepEqual(legacyReferenceProblems(sources), []);
});

test("THIRD_PARTY_NOTICES.md matches vendor/hwp2x-core provenance and ejected MIT UI shell attribution", () => {
  assert.deepEqual(checkVendorHwp2xCore(REPO), []);
  const provenance = JSON.parse(fs.readFileSync(path.join(REPO, PROVENANCE_REL), "utf8"));
  const notices = fs.readFileSync(path.join(REPO, NOTICE_REL), "utf8");
  assert.ok(notices.includes("vendor/hwp2x-core"), `${NOTICE_REL} must document vendor/hwp2x-core`);
  assert.ok(notices.includes(provenance.version), `${NOTICE_REL} must state hwp2x version ${provenance.version}`);
  assert.ok(notices.includes(provenance.commit), `${NOTICE_REL} must state hwp2x commit ${provenance.commit}`);
  assert.ok(notices.includes(provenance.source), `${NOTICE_REL} must state hwp2x source ${provenance.source}`);
  assert.ok(notices.includes(provenance.license), `${NOTICE_REL} must record ${provenance.license} for hwp2x`);
  assert.ok(notices.includes("apps/hwp-studio/src/upstream"), `${NOTICE_REL} must attribute ejected MIT UI files`);
});

test("absence and legacy-reference guards reject stray gitlinks, disk entries, and stale references", () => {
  assert.deepEqual(thirdPartyAbsenceProblems([{ mode: "100644", sha: "0".repeat(40), path: "README.md" }], [], false), []);
  assert.ok(
    thirdPartyAbsenceProblems([{ mode: "160000", sha: "0".repeat(40), path: "third_party/rhwp" }], [], false)
      .some((e) => e.includes("gitlink")),
  );
  assert.ok(
    thirdPartyAbsenceProblems([], ["rhwp"], false).some((e) => e.includes("unexpected file or directory on disk")),
  );
  assert.ok(
    thirdPartyAbsenceProblems([], [], true).some((e) => e.includes(".gitmodules")),
  );
  const strayRefs = legacyReferenceProblems(new Map([
    ["scripts/example.mjs", 'const p = "third_party/rhwp/Cargo.toml";\n'],
    [HISTORY_REL, "historical third_party/rhwp mention\n"],
  ]));
  assert.deepEqual(strayRefs, ["scripts/example.mjs: stale third_party/rhwp reference (third_party/rhwp/Cargo.toml)"]);
});
