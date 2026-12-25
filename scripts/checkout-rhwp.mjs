#!/usr/bin/env node
/**
 * Materialises the rhwp upstream submodule (third_party/rhwp) as a shallow, blob-filtered,
 * sparse checkout limited to config/rhwp-upstream.json "sparse". The full upstream is about
 * 5.3 GB (docs, PDFs, samples, tools), so a plain `git submodule update --init` must not be used.
 *
 * Usage: node scripts/checkout-rhwp.mjs [--dry-run] [--skip-vendor-check] [--source <url-or-path>]
 *   --dry-run  print the plan only
 *   --skip-vendor-check  do not compare the vendored WASM with the pin (used by scripts/update-rhwp.mjs,
 *              which moves the pin before the WASM is rebuilt)
 *   --source   fetch from another location (mirror or local clone); the work tree origin stays
 *              the pinned URL. Filters are skipped for plain paths.
 * When the network fetch fails (offline), a local main checkout's third_party/rhwp is reused
 * read-only as the fetch source only if its HEAD is the pinned commit and its work tree matches
 * the recorded checkout state (PD-717).
 * Nothing is fetched by CI by default (PD-076).
 */

import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { cargoVersion, readConfig, resolveGitExecutable, sparseCheckoutPlan, verifyUpstream } from "./verify-rhwp-upstream.mjs";
import {
  LF_GIT_CONFIG,
  applyRhwpPatches,
  checkPatchedTree,
  checkRhwpPatchDirCoverage,
  checkRhwpPatchRecord,
  loadRhwpPatches,
  resetPatchedFiles,
} from "./rhwp-local-patches.mjs";

function run(cwd, args) {
  return execFileSync(resolveGitExecutable(), [...LF_GIT_CONFIG, ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
}

function gitReadOnly(cwd, args) {
  return execFileSync(resolveGitExecutable(), ["--no-optional-locks", ...LF_GIT_CONFIG, ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/** Local `third_party/rhwp` locations to consider when the network fetch fails (main worktree first, then ancestors). */
export function localReuseCandidates(root, config) {
  const absRoot = path.resolve(root);
  const own = path.resolve(absRoot, config.path);
  const candidates = [];
  const add = (candidate) => {
    const resolved = path.resolve(candidate);
    if (resolved !== own && !candidates.includes(resolved)) candidates.push(resolved);
  };
  try {
    const raw = gitReadOnly(absRoot, ["rev-parse", "--git-common-dir"]).trim();
    const common = path.resolve(absRoot, raw);
    if (path.basename(common) === ".git") add(path.join(path.dirname(common), config.path));
  } catch {
    // Not a git work tree: fall back to walking the ancestors.
  }
  let current = absRoot;
  for (;;) {
    add(path.join(current, config.path));
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return candidates;
}

/** Validates a candidate checkout without modifying it. Returns `{ ok, path, head, reason }`. */
export function inspectLocalReuse(candidate, config, root) {
  const dir = path.resolve(candidate);
  const reject = (reason) => ({ ok: false, path: dir, head: null, reason });
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return reject("path is missing");
  if (!fs.existsSync(path.join(dir, ".git"))) return reject("not a git checkout");
  let head;
  try {
    head = gitReadOnly(dir, ["rev-parse", "HEAD"]).trim();
  } catch (err) {
    return reject(`cannot read HEAD: ${String(err.stderr || err.message).trim()}`);
  }
  if (head !== config.commit) return reject(`HEAD ${head} differs from pinned ${config.commit}`);
  try {
    const porcelain = gitReadOnly(dir, ["status", "--porcelain", "--ignored=no"]).trim();
    if (porcelain) {
      const modified = checkPatchedTree(dir, loadRhwpPatches(root), porcelain.split("\n"));
      if (modified.length > 0) return reject(`work tree is modified:\n${modified.slice(0, 10).join("\n")}`);
    }
  } catch (err) {
    return reject(`cannot inspect work tree: ${String(err.stderr || err.message).trim()}`);
  }
  const cargoFile = path.join(dir, "Cargo.toml");
  if (!fs.existsSync(cargoFile)) return reject("Cargo.toml is missing");
  const version = cargoVersion(fs.readFileSync(cargoFile, "utf8"));
  if (version !== config.version) return reject(`Cargo.toml version ${version} differs from pinned ${config.version}`);
  return { ok: true, path: dir, head, reason: null };
}

/** First strictly matching local checkout, or null. Rejected candidates are reported in `rejected`. */
export function findLocalRhwpReuse(root, config) {
  const rejected = [];
  for (const candidate of localReuseCandidates(root, config)) {
    const result = inspectLocalReuse(candidate, config, root);
    if (result.ok) return { path: result.path, head: result.head, rejected };
    rejected.push({ path: result.path, reason: result.reason });
  }
  return { path: null, head: null, rejected };
}

function parseArgs(argv) {
  const opts = { dryRun: false, skipVendorCheck: false, source: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--dry-run") opts.dryRun = true;
    else if (argv[i] === "--skip-vendor-check") opts.skipVendorCheck = true;
    else if (argv[i] === "--source" && argv[i + 1]) opts.source = argv[++i];
    else throw new Error(`Unknown argument: ${argv[i]}`);
  }
  return opts;
}

export function main(argv = process.argv.slice(2), root = process.cwd()) {
  const opts = parseArgs(argv);
  const config = readConfig(root);
  const patches = loadRhwpPatches(root);
  const record = [
    ...checkRhwpPatchRecord(root, patches),
    ...checkRhwpPatchDirCoverage(root, patches),
  ];
  if (record.length > 0) throw new Error(`invalid rhwp patch record:\n${record.join("\n")}`);
  const plan = sparseCheckoutPlan(config);
  const dir = path.join(root, config.path);
  const source = opts.source ?? config.url;
  const remote = /^[a-z]+:\/\//i.test(source);
  // A custom source (mirror or local clone) may not advertise filtering or fetch-by-SHA by default.
  const sourceOpts = opts.source ? ["-c", "uploadpack.allowFilter=true", "-c", "uploadpack.allowAnySHA1InWant=true"] : [];
  const fetchArgs = [...sourceOpts, "fetch", "--depth", "1", ...(remote ? [plan.submoduleArgs[2]] : []), source, config.commit];

  console.log(`rhwp ${config.version} @ ${config.commit}`);
  console.log(`sparse patterns:\n${plan.sparse.map((p) => "  " + p).join("\n")}`);
  if (opts.dryRun) {
    console.log(`would run: git ${fetchArgs.join(" ")} (in ${config.path})`);
    return;
  }

  run(root, ["submodule", "init", "--", config.path]);
  fs.mkdirSync(dir, { recursive: true });
  if (!fs.existsSync(path.join(dir, ".git"))) {
    run(dir, ["init", "-q"]);
    run(dir, ["remote", "add", "origin", config.url]);
  }
  run(dir, ["config", "remote.origin.url", config.url]);
  run(dir, ["sparse-checkout", "init", "--no-cone"]);
  run(dir, ["sparse-checkout", "set", "--no-cone", ...plan.sparse]);
  let reused = null;
  try {
    run(dir, fetchArgs);
  } catch (fetchErr) {
    // Offline fallback (PD-717): read objects from a strictly matching local checkout, never modify it.
    const local = findLocalRhwpReuse(root, config);
    if (!local.path) throw fetchErr;
    console.log(`fetch failed; reusing local checkout ${local.path} at ${local.head}`);
    reused = local;
    try {
      run(dir, [...sourceOpts, "fetch", "--depth", "1", local.path, config.commit]);
    } catch {
      throw fetchErr;
    }
  }
  // The local patches (PD-403) are taken off before the pin is checked out and put on again after it, so a patched
  // file never blocks the checkout and a pin move always starts from the upstream file.
  resetPatchedFiles(dir, patches);
  run(dir, ["checkout", "-q", "--detach", config.commit]);
  const head = run(dir, ["rev-parse", "HEAD"]).trim();
  if (head !== config.commit) throw new Error(`checked out ${head}, expected ${config.commit}`);
  applyRhwpPatches(root, dir, patches);

  const errors = verifyUpstream(root, { skipVendor: opts.skipVendorCheck });
  if (errors.length > 0) throw new Error(`verification failed:\n${errors.join("\n")}`);
  const reuseNote = reused ? `, reused local ${reused.path} at ${reused.head}` : "";
  console.log(`checked out ${config.path} at ${head.slice(0, 8)} (sparse, shallow${reuseNote}).`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
