import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { resolveGitExecutable } from "./git-utils.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPTS = "scripts";
const BINARY_RE = /\.(?:png|jpe?g|webp|gif|ico|icns|wasm|woff2?|ttf|otf|mp4|webm|pdf|zip)$/i;
const utf8 = new TextDecoder("utf-8", { fatal: true });

function compareCodeUnits(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function git(args) {
  return execFileSync(resolveGitExecutable(), args, { cwd: REPO, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function splitNul(text) {
  return text.split("\0").filter(Boolean);
}

function trackedFiles() {
  return splitNul(git(["ls-files", "-z"]));
}

function trackedScripts() {
  return splitNul(git(["ls-files", "-z", "--", SCRIPTS])).sort(compareCodeUnits);
}

function escapeRegExp(text) {
  return text.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
}

test("tracked scripts match the working tree and contain no empty or corrupt text files", () => {
  const tracked = trackedScripts();
  assert.ok(tracked.length > 0, "scripts/ tracks at least one file");
  assert.deepEqual(splitNul(git(["ls-files", "--deleted", "-z", "--", SCRIPTS])), [], "no tracked script is missing on disk");
  assert.deepEqual(
    splitNul(git(["ls-files", "--others", "--exclude-standard", "-z", "--", SCRIPTS])),
    [],
    "no untracked non-ignored file is left in scripts/",
  );
  for (const rel of tracked) {
    const full = path.join(REPO, rel);
    assert.ok(fs.existsSync(full), `${rel} is tracked but missing on disk`);
    const bytes = fs.readFileSync(full);
    assert.ok(bytes.length > 0, `${rel} is empty`);
    assert.equal(bytes.includes(0), false, `${rel} contains NUL bytes`);
    let text;
    try {
      text = utf8.decode(bytes);
    } catch (error) {
      assert.fail(`${rel} is not valid UTF-8: ${error.message}`);
    }
    assert.ok(text.trim().length > 0, `${rel} has no content`);
  }
});

test("executable bits and shebangs agree for every tracked script", () => {
  const entries = splitNul(git(["ls-files", "-s", "-z", "--", SCRIPTS]));
  assert.ok(entries.length > 0);
  const problems = [];
  for (const entry of entries) {
    const match = /^(\d{6}) [0-9a-f]{40} [0-9]+\t(.+)$/.exec(entry);
    assert.ok(match, `unexpected git ls-files entry: ${entry}`);
    const [, mode, rel] = match;
    if (mode !== "100644" && mode !== "100755") {
      problems.push(`${rel}: unexpected mode ${mode}`);
      continue;
    }
    const firstLine = fs.readFileSync(path.join(REPO, rel), "utf8").split(/\r?\n/, 1)[0];
    const hasShebang = firstLine.startsWith("#!");
    const executable = mode === "100755";
    if (hasShebang !== executable) {
      problems.push(`${rel}: mode ${mode} ${executable ? "has" : "lacks"} an executable bit but ${hasShebang ? "has" : "lacks"} a shebang`);
    }
    if (hasShebang && firstLine !== "#!/usr/bin/env node") {
      problems.push(`${rel}: unexpected shebang ${JSON.stringify(firstLine)}`);
    }
  }
  assert.deepEqual(problems, []);
});

test("the Node test weight manifest matches the test file set", () => {
  const tests = trackedScripts()
    .filter((rel) => /^scripts\/test-[^/]+\.mjs$/.test(rel))
    .map((rel) => path.posix.basename(rel))
    .sort(compareCodeUnits);
  const manifest = JSON.parse(fs.readFileSync(path.join(REPO, "scripts/node-test-weights.json"), "utf8"));
  assert.ok(manifest && typeof manifest === "object" && !Array.isArray(manifest), "weight manifest is an object");
  assert.deepEqual(Object.keys(manifest).sort(compareCodeUnits), tests, "weights must list every test file and no stale entry");
  for (const name of tests) {
    const weight = manifest[name];
    assert.ok(typeof weight === "number" && Number.isFinite(weight) && weight > 0, `${name} has a positive weight`);
  }
});

test("the Tauri CLI manifest and lockfile agree at the root", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(REPO, "scripts/tauri-cli/package.json"), "utf8"));
  const lock = JSON.parse(fs.readFileSync(path.join(REPO, "scripts/tauri-cli/package-lock.json"), "utf8"));
  assert.equal(lock.lockfileVersion, 3);
  assert.equal(lock.name, manifest.name);
  assert.equal(lock.version, manifest.version);
  const root = lock.packages?.[""];
  assert.ok(root && typeof root === "object" && !Array.isArray(root), "lockfile has a root package entry");
  assert.equal(root.name, manifest.name);
  assert.equal(root.version, manifest.version);
  assert.deepEqual(root.dependencies, manifest.dependencies);
});

test("relative module imports in scripts resolve to tracked files", () => {
  const tracked = new Set(trackedFiles());
  const problems = [];
  for (const rel of trackedScripts().filter((file) => /\.(?:mjs|js)$/.test(file))) {
    const text = fs.readFileSync(path.join(REPO, rel), "utf8");
    const specs = new Set();
    for (const match of text.matchAll(/^\s*(?:import|export)\b[^;]*?\bfrom\s*["'](\.[^"']+)["']/gm)) specs.add(match[1]);
    for (const match of text.matchAll(/^\s*import\s*["'](\.[^"']+)["']/gm)) specs.add(match[1]);
    for (const match of text.matchAll(/\bimport\s*\(\s*["'](\.[^"']+)["']\s*\)/g)) specs.add(match[1]);
    for (const spec of specs) {
      const clean = spec.split(/[?#]/, 1)[0];
      const base = path.posix.normalize(path.posix.join(path.posix.dirname(rel), clean));
      const candidates = [base, `${base}.mjs`, `${base}.js`, `${base}.json`];
      if (!candidates.some((candidate) => tracked.has(candidate))) problems.push(`${rel}: missing ${spec}`);
    }
  }
  assert.deepEqual(problems, []);
});

test("script paths named in docs and package manifests exist, and script globs match", () => {
  const tracked = trackedFiles();
  const trackedSet = new Set(tracked);
  const sources = tracked.filter(
    (rel) =>
      /(?:^|\/)package\.json$/.test(rel) ||
      (rel.endsWith(".md") &&
        rel !== "docs/policy-decisions.md" &&
        rel !== "THIRD_PARTY_NOTICES.md" &&
        !rel.startsWith("vendor/")),
  );
  const problems = [];
  for (const rel of sources) {
    const text = fs.readFileSync(path.join(REPO, rel), "utf8");
    for (const match of text.matchAll(/scripts\/[A-Za-z0-9_.@*/~-]+/g)) {
      const token = match[0].replace(/[.,;:)\]]+$/, "").replace(/\/+$/, "");
      if (!token) continue;
      if (token.includes("*")) {
        const pattern = new RegExp(`^${escapeRegExp(token).replaceAll("*", "[^/]*")}$`);
        if (!tracked.some((file) => pattern.test(file))) problems.push(`${rel}: script glob ${token} matches nothing`);
      } else if (!trackedSet.has(token) && !fs.existsSync(path.join(REPO, token))) {
        problems.push(`${rel}: missing ${token}`);
      }
    }
  }
  assert.deepEqual(problems, []);
});

test("every tracked script is referenced by another tracked file or auto-discovered test", () => {
  const tracked = trackedFiles();
  const trackedSet = new Set(tracked);
  const referenced = new Set();
  const add = (source, target) => {
    if (target !== source && trackedSet.has(target)) referenced.add(target);
  };
  for (const source of tracked.filter((rel) => !BINARY_RE.test(rel))) {
    let text;
    try {
      text = utf8.decode(fs.readFileSync(path.join(REPO, source)));
    } catch {
      continue;
    }
    for (const match of text.matchAll(/scripts\/[A-Za-z0-9_.@*/~-]+/g)) {
      const token = match[0].replace(/[.,;:)\]]+$/, "").replace(/\/+$/, "");
      if (!token) continue;
      if (token.includes("*")) {
        const pattern = new RegExp(`^${escapeRegExp(token).replaceAll("*", "[^/]*")}$`);
        for (const file of tracked) if (pattern.test(file)) add(source, file);
        continue;
      }
      if (trackedSet.has(token)) {
        add(source, token);
        continue;
      }
      const full = path.join(REPO, token);
      if (fs.existsSync(full) && fs.statSync(full).isDirectory()) {
        for (const file of tracked) if (file.startsWith(`${token}/`)) add(source, file);
      }
    }
    if (source.startsWith("scripts/")) {
      for (const match of text.matchAll(/["'`](\.{1,2}\/[^"'`\n]+?\.(?:mjs|js|json|html))["'`]/g)) {
        add(source, path.posix.normalize(path.posix.join(path.posix.dirname(source), match[1])));
      }
    }
  }
  const autoDiscovered = new Set(tracked.filter((rel) => /^scripts\/test-[^/]+\.mjs$/.test(rel)));
  const orphans = trackedScripts().filter((rel) => !autoDiscovered.has(rel) && !referenced.has(rel));
  assert.deepEqual(orphans, [], "unreferenced scripts remain");
});
