// Tests for the offline local-checkout reuse of scripts/checkout-rhwp.mjs (PD-717).
// Uses temporary git repositories only; no network access.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { findLocalRhwpReuse } from "./checkout-rhwp.mjs";
import { RHWP_PATCHES_REL, blobOid } from "./rhwp-local-patches.mjs";
import { ROOT_MANIFEST_REL, SHELL_MANIFEST_REL, resolveGitExecutable } from "./verify-rhwp-upstream.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const SCRIPT = path.join(HERE, "checkout-rhwp.mjs");
const PIN = JSON.parse(fs.readFileSync(path.join(REPO, "config/rhwp-upstream.json"), "utf8"));
const OTHER = "2b87681f944a28e26928e463026b4c4d4e2d4f40";

const dirs = [];
test.after(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

function git(cwd, ...args) {
  return execFileSync(resolveGitExecutable(), ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function makeTemp(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function makeLocalCheckout(dir, version = PIN.version) {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q");
  fs.writeFileSync(path.join(dir, "Cargo.toml"), `[package]\nname = "rhwp"\nversion = "${version}"\n`);
  git(dir, "add", "Cargo.toml");
  git(dir, "commit", "-q", "-m", "pin");
  return git(dir, "rev-parse", "HEAD").trim();
}

test("a strict local checkout at the pin is selected from an ancestor path", () => {
  const base = makeTemp("eo-rhwp-reuse-");
  const local = path.join(base, "main", "third_party/rhwp");
  const head = makeLocalCheckout(local);
  const worktree = path.join(base, "main", ".worktrees/wt");
  fs.mkdirSync(worktree, { recursive: true });
  const config = { ...PIN, commit: head };
  const found = findLocalRhwpReuse(worktree, config);
  assert.equal(found.path, local);
  assert.equal(found.head, head);
});

test("a local checkout at another commit is rejected", () => {
  const base = makeTemp("eo-rhwp-reuse-");
  const local = path.join(base, "main", "third_party/rhwp");
  makeLocalCheckout(local);
  const worktree = path.join(base, "main", ".worktrees/wt");
  fs.mkdirSync(worktree, { recursive: true });
  const found = findLocalRhwpReuse(worktree, { ...PIN, commit: OTHER });
  assert.equal(found.path, null);
  assert.ok(found.rejected.some((entry) => entry.path === local && /HEAD .* differs from pinned/.test(entry.reason)));
});

test("a dirty local checkout or a version mismatch is rejected", () => {
  const base = makeTemp("eo-rhwp-reuse-");
  const local = path.join(base, "main", "third_party/rhwp");
  const head = makeLocalCheckout(local);
  const worktree = path.join(base, "main", ".worktrees/wt");
  fs.mkdirSync(worktree, { recursive: true });
  fs.writeFileSync(path.join(local, "stray.txt"), "untracked\n");
  let found = findLocalRhwpReuse(worktree, { ...PIN, commit: head });
  assert.equal(found.path, null);
  assert.ok(found.rejected.some((entry) => entry.path === local && /work tree is modified/.test(entry.reason)));
  fs.rmSync(path.join(local, "stray.txt"));
  const cargo = path.join(local, "Cargo.toml");
  const baseBytes = fs.readFileSync(cargo);
  fs.appendFileSync(cargo, "# local edit\n");
  found = findLocalRhwpReuse(worktree, { ...PIN, commit: head });
  assert.equal(found.path, null);
  assert.ok(found.rejected.some((entry) => entry.path === local && /work tree is modified/.test(entry.reason)));
  // A checkout carrying exactly the recorded local patch state is accepted as the normal materialised tree.
  fs.mkdirSync(path.join(worktree, "config"), { recursive: true });
  fs.writeFileSync(
    path.join(worktree, RHWP_PATCHES_REL),
    JSON.stringify({
      files: {
        "Cargo.toml": {
          base: blobOid(baseBytes),
          patched: blobOid(Buffer.concat([baseBytes, Buffer.from("# local edit\n")])),
          patches: [{ id: "PD-717", file: "patches/rhwp/x.patch", summary: "test patch" }],
        },
      },
    }),
  );
  found = findLocalRhwpReuse(worktree, { ...PIN, commit: head });
  assert.equal(found.path, local);
  assert.equal(found.head, head);
  fs.writeFileSync(cargo, baseBytes);

  const other = path.join(base, "other-main", "third_party/rhwp");
  const otherHead = makeLocalCheckout(other, "0.0.1");
  const otherWorktree = path.join(base, "other-main", ".worktrees/wt");
  fs.mkdirSync(otherWorktree, { recursive: true });
  found = findLocalRhwpReuse(otherWorktree, { ...PIN, commit: otherHead });
  assert.equal(found.path, null);
  assert.ok(found.rejected.some((entry) => entry.path === other && /Cargo\.toml version 0\.0\.1/.test(entry.reason)));
});

test("a missing local checkout reports no candidate", () => {
  const base = makeTemp("eo-rhwp-reuse-");
  const worktree = path.join(base, "main", ".worktrees/wt");
  fs.mkdirSync(worktree, { recursive: true });
  const found = findLocalRhwpReuse(worktree, { ...PIN, commit: OTHER });
  assert.equal(found.path, null);
  assert.equal(found.head, null);
  assert.ok(found.rejected.every((entry) => /path is missing/.test(entry.reason)));
});

function makeRoot(commit) {
  const base = makeTemp("eo-rhwp-offline-");
  const main = path.join(base, "main");
  const root = path.join(main, ".worktrees/wt");
  fs.mkdirSync(path.join(root, "config"), { recursive: true });
  const cfg = { ...PIN, commit };
  fs.writeFileSync(path.join(root, "config/rhwp-upstream.json"), JSON.stringify(cfg));
  fs.copyFileSync(path.join(REPO, ".gitmodules"), path.join(root, ".gitmodules"));
  for (const rel of [SHELL_MANIFEST_REL, ROOT_MANIFEST_REL]) {
    fs.mkdirSync(path.join(root, path.dirname(rel)), { recursive: true });
    fs.copyFileSync(path.join(REPO, rel), path.join(root, rel));
  }
  git(root, "init", "-q");
  git(root, "update-index", "--add", "config/rhwp-upstream.json", ".gitmodules", SHELL_MANIFEST_REL, ROOT_MANIFEST_REL);
  git(root, "update-index", "--add", "--cacheinfo", `160000,${commit},third_party/rhwp`);
  git(root, "commit", "-q", "-m", "root");
  return { base, main, root };
}

test("offline fetch reuses the local checkout and keeps it untouched", () => {
  const setup = makeRoot(OTHER);
  const mainLocal = path.join(setup.main, "third_party/rhwp");
  const head = makeLocalCheckout(mainLocal);
  // Re-point the root pin at the temporary local checkout through a new commit.
  const cfgText = fs.readFileSync(path.join(setup.root, "config/rhwp-upstream.json"), "utf8").replace(OTHER, head);
  fs.writeFileSync(path.join(setup.root, "config/rhwp-upstream.json"), cfgText);
  git(setup.root, "add", "config/rhwp-upstream.json");
  git(setup.root, "update-index", "--add", "--cacheinfo", `160000,${head},third_party/rhwp`);
  git(setup.root, "commit", "-q", "-m", "pin to local");
  const statusBefore = execFileSync(resolveGitExecutable(), ["--no-optional-locks", "status", "--porcelain"], {
    cwd: mainLocal,
    encoding: "utf8",
  });
  const missingSource = path.join(setup.base, "no-such-source");
  const res = spawnSync(process.execPath, [SCRIPT, "--skip-vendor-check", "--source", missingSource], {
    cwd: setup.root,
    encoding: "utf8",
  });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, new RegExp(`reusing local checkout ${fs.realpathSync(mainLocal).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} at ${head}`));
  const target = path.join(setup.root, "third_party/rhwp");
  assert.equal(git(target, "rev-parse", "HEAD").trim(), head);
  assert.equal(git(mainLocal, "rev-parse", "HEAD").trim(), head);
  const statusAfter = execFileSync(resolveGitExecutable(), ["--no-optional-locks", "status", "--porcelain"], {
    cwd: mainLocal,
    encoding: "utf8",
  });
  assert.equal(statusAfter, statusBefore);
  assert.equal(fs.existsSync(path.join(mainLocal, "stray.txt")), false);
});

test("offline fetch fails as before when no matching local checkout exists", () => {
  const setup = makeRoot(OTHER);
  const missingSource = path.join(setup.base, "no-such-source");
  const res = spawnSync(process.execPath, [SCRIPT, "--skip-vendor-check", "--source", missingSource], {
    cwd: setup.root,
    encoding: "utf8",
  });
  assert.notEqual(res.status, 0);
  assert.doesNotMatch(res.stdout, /reusing local checkout/);
});
