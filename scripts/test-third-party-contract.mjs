// Contract test asserting that no git submodules or third_party/ gitlinks remain after Stage 5B
// (self-contained apps/hwp-studio + vendor/hwp2x-core v0.5.3).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { resolveGitExecutable } from "./git-utils.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const GIT = resolveGitExecutable();

function git(args) {
  const result = spawnSync(GIT, args, { cwd: REPO, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status !== 0) assert.fail(`git ${args.join(" ")} failed (${result.status}): ${result.stderr}`);
  return result;
}

test("repository has zero git submodules, no .gitmodules, and no third_party/rhwp entries", () => {
  const stageLines = git(["ls-files", "--stage"]).stdout.split("\n").filter(Boolean);
  const gitlinks = stageLines.filter((line) => line.startsWith("160000 "));
  assert.deepEqual(gitlinks, [], "repository must have zero 160000 gitlink entries");
  assert.equal(fs.existsSync(path.join(REPO, ".gitmodules")), false, ".gitmodules must not exist");
  assert.equal(fs.existsSync(path.join(REPO, "third_party/rhwp")), false, "third_party/rhwp must not exist");
});

test("THIRD_PARTY_NOTICES.md documents vendor/hwp2x-core and ejected MIT UI shell", () => {
  const notices = fs.readFileSync(path.join(REPO, "THIRD_PARTY_NOTICES.md"), "utf8");
  assert.ok(notices.includes("vendor/hwp2x-core"), "THIRD_PARTY_NOTICES.md must document vendor/hwp2x-core");
  assert.ok(notices.includes("Apache-2.0"), "THIRD_PARTY_NOTICES.md must record Apache-2.0 for hwp2x");
  assert.ok(notices.includes("apps/hwp-studio/src/upstream"), "THIRD_PARTY_NOTICES.md must attribute ejected MIT UI files");
});
