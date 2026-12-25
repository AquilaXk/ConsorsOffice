#!/usr/bin/env node
/**
 * Semi-automated rhwp upstream bump checker & candidate staging CLI.
 *
 * Modes:
 *   1. Probe upstream (default):
 *        node scripts/rhwp-bump-check.mjs [--target auto|main|vX.Y.Z|<40-hex-sha>]
 *          [--source <url-or-path>] [--probe-dir <dir>] [--keep-checkout]
 *          [--allow-same-commit] [--fail-on-conflict]
 *          [--json-out <file>] [--markdown-out <file>]
 *          [--github-output <file>] [--github-summary]
 *      Discovers newer upstream releases/commits, performs a shallow sparse checkout in an
 *      isolated directory (never mutating tracked files or third_party/rhwp), probes every
 *      local patch in config/rhwp-local-patches.json sequentially, and inspects override
 *      baseline and vendor/svg2pdf drift.
 *
 *   2. Stage candidate hwp-studio bundle (without touching crates/consorsoffice-app/ui/hwp-studio):
 *        node scripts/rhwp-bump-check.mjs --stage-bundle
 *          --candidate-checkout <dir> --candidate-wasm <dir>
 *          --stage-dir <dir> --candidate-version <x.y.z> [--skip-install]
 *
 *   3. Render final report after WASM rebuild + webkit-dom HWP run:
 *        node scripts/rhwp-bump-check.mjs --report-only --result-json <file>
 *          [--wasm-built true|false] [--bundle-checked true|false]
 *          [--webkit-log <file>] [--webkit-exit <code >]
 *          [--markdown-out <file>] [--json-out <file>] [--github-summary]
 *          [--fail-on-candidate-failure]
 *
 *   4. Prepare an isolated local candidate branch and stop for approval:
 *        node scripts/rhwp-bump-check.mjs --prepare-branch rhwp-bump/vX.Y.Z
 *          --worktree-dir <dir> [--target auto|vX.Y.Z] [--source <url-or-path>]
 *          [--probe-dir <dir>] [--json-out <file>] [--markdown-out <file>]
 *      Creates a worktree branch only when every local patch applies cleanly and the pin plan has no
 *      blockers. Never commits, merges, pushes, or edits the current work tree; conflicts stop with a report.
 *
 *   5. Offline local pre-check:
 *        node scripts/rhwp-bump-check.mjs --verify-workflow-local
 *
 * Policy: Never commits, pushes, or modifies submodule pointers automatically.
 * Node built-in modules only.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  cargoVersion,
  checkConfig,
  readConfig,
  resolveGitExecutable,
  sparseCheckoutPlan,
} from "./verify-rhwp-upstream.mjs";
import {
  LF_GIT_CONFIG,
  blobOid,
  checkRhwpPatchDirCoverage,
  checkRhwpPatchRecord,
  listUniquePatchEntries,
  loadRhwpPatches,
} from "./rhwp-local-patches.mjs";
import { normalizedSha256Text, readManifest, studioFileRel } from "./hwp-studio-overrides.mjs";
import {
  SVG2PDF_DIR,
  applyLocalPatches,
  diffTrees,
  loadLocalPatches,
  localTree,
  patchEntry,
} from "./rhwp-svg2pdf.mjs";
import { ASSET_MANIFEST, checkBundle, listFiles, sha256 } from "./check-hwp-studio-bundle.mjs";
import { applyPlan, planUpdate } from "./update-rhwp.mjs";
import { escapeWorkflowCommand } from "./workflow-command.mjs";
import {
  MAX_RAW_ERROR_BYTES,
  buildBumpReport,
  extractContextExcerpt,
  parseGitApplyErrors,
  parsePatchHunks,
  parseWebkitDomLog,
  verifyBumpWorkflowContract,
} from "./rhwp-bump-report.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const TAG_RE = /^v(\d{1,4})\.(\d{1,4})\.(\d{1,4})$/;
const SEMVER_RE = /^(\d{1,4})\.(\d{1,4})\.(\d{1,4})$/;
const SHA_RE = /^[0-9a-f]{40}$/;
const GIT_TIMEOUT_MS = 180_000;
const MAX_LS_REMOTE_BYTES = 512 * 1024;
const MAX_PATCH_BYTES = 2 * 1024 * 1024;
const MAX_EXCERPTS_PER_PATCH = 3;
const OVERRIDE_TABLES = [
  ["counterparts", "overrides", "override"],
  ["assets", "assets", "asset"],
];

function compareCodeUnits(a, b) {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

/** Compares two x.y.z or vX.Y.Z semver strings numerically. */
export function compareSemver(a, b) {
  const ma = SEMVER_RE.exec(String(a).replace(/^v/, ""));
  const mb = SEMVER_RE.exec(String(b).replace(/^v/, ""));
  if (!ma || !mb) throw new Error(`invalid semver comparison: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
  for (let i = 1; i <= 3; i += 1) {
    const diff = Number(ma[i]) - Number(mb[i]);
    if (diff !== 0) return diff;
  }
  return 0;
}

function validateTarget(raw) {
  if (raw === "auto" || raw === "main" || TAG_RE.test(raw) || SHA_RE.test(raw)) return raw;
  throw new Error(`Invalid --target '${String(raw).slice(0, 60)}' (expected auto, main, vX.Y.Z, or 40-hex SHA)`);
}

function parseBoolArg(flag, raw) {
  if (raw === "true") return true;
  if (raw === "false") return false;
  throw new Error(`${flag} expects 'true' or 'false' (got ${JSON.stringify(raw)})`);
}

export function parseArgs(argv) {
  const opts = {
    mode: "probe",
    target: "auto",
    source: null,
    probeDir: null,
    keepCheckout: false,
    allowSameCommit: false,
    failOnConflict: false,
    failOnCandidateFailure: false,
    jsonOut: null,
    markdownOut: null,
    githubOutput: null,
    githubSummary: false,
    resultJson: null,
    wasmBuilt: false,
    bundleChecked: false,
    webkitLog: null,
    webkitExit: null,
    candidateCheckout: null,
    candidateWasm: null,
    stageDir: null,
    candidateVersion: null,
    skipInstall: false,
    prepareBranch: null,
    worktreeDir: null,
  };
  const take = (i, flag) => {
    const val = argv[i + 1];
    if (val === undefined || val === "") throw new Error(`${flag} requires a value`);
    return val;
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--verify-workflow-local") opts.mode = "verify-workflow-local";
    else if (arg === "--report-only") opts.mode = "report-only";
    else if (arg === "--stage-bundle") opts.mode = "stage-bundle";
    else if (arg === "--prepare-branch") {
      opts.mode = "prepare-branch";
      opts.prepareBranch = take(i++, arg);
    } else if (arg === "--worktree-dir") opts.worktreeDir = take(i++, arg);
    else if (arg === "--target") opts.target = validateTarget(take(i++, arg));
    else if (arg === "--source") opts.source = take(i++, arg);
    else if (arg === "--probe-dir") opts.probeDir = take(i++, arg);
    else if (arg === "--keep-checkout") opts.keepCheckout = true;
    else if (arg === "--allow-same-commit") opts.allowSameCommit = true;
    else if (arg === "--fail-on-conflict") opts.failOnConflict = true;
    else if (arg === "--fail-on-candidate-failure") opts.failOnCandidateFailure = true;
    else if (arg === "--json-out") opts.jsonOut = take(i++, arg);
    else if (arg === "--markdown-out") opts.markdownOut = take(i++, arg);
    else if (arg === "--github-output") opts.githubOutput = take(i++, arg);
    else if (arg === "--github-summary") opts.githubSummary = true;
    else if (arg === "--result-json") opts.resultJson = take(i++, arg);
    else if (arg === "--wasm-built") opts.wasmBuilt = parseBoolArg(arg, take(i++, arg));
    else if (arg === "--bundle-checked") opts.bundleChecked = parseBoolArg(arg, take(i++, arg));
    else if (arg === "--webkit-log") opts.webkitLog = take(i++, arg);
    else if (arg === "--webkit-exit") {
      const code = Number(take(i++, arg));
      if (!Number.isInteger(code)) throw new Error(`--webkit-exit must be an integer`);
      opts.webkitExit = code;
    } else if (arg === "--candidate-checkout") opts.candidateCheckout = take(i++, arg);
    else if (arg === "--candidate-wasm") opts.candidateWasm = take(i++, arg);
    else if (arg === "--stage-dir") opts.stageDir = take(i++, arg);
    else if (arg === "--candidate-version") {
      const ver = take(i++, arg);
      if (!SEMVER_RE.test(ver)) throw new Error(`--candidate-version must be x.y.z`);
      opts.candidateVersion = ver;
    } else if (arg === "--skip-install") opts.skipInstall = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return opts;
}

/** Parses `git ls-remote --heads --tags` output, preferring peeled `^{}` commits for annotated tags. */
export function parseLsRemoteRefs(output) {
  if (Buffer.byteLength(String(output ?? ""), "utf8") > MAX_LS_REMOTE_BYTES) {
    throw new Error(`ls-remote output exceeds ${MAX_LS_REMOTE_BYTES} bytes`);
  }
  const rawTags = new Map();
  const peeledTags = new Map();
  let mainSha = null;

  for (const line of String(output ?? "").replaceAll("\r\n", "\n").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = /^([0-9a-f]{40})\t(refs\/[^\s]+)$/.exec(trimmed);
    if (!match) continue;
    const [, sha, ref] = match;
    if (ref === "refs/heads/main") {
      mainSha = sha;
      continue;
    }
    const peeled = /^refs\/tags\/(v\d{1,4}\.\d{1,4}\.\d{1,4})\^\{\}$/.exec(ref);
    if (peeled) {
      peeledTags.set(peeled[1], sha);
      continue;
    }
    const plain = /^refs\/tags\/(v\d{1,4}\.\d{1,4}\.\d{1,4})$/.exec(ref);
    if (plain) {
      rawTags.set(plain[1], sha);
    }
  }

  const tags = new Map();
  for (const [tag, sha] of rawTags) {
    tags.set(tag, peeledTags.get(tag) ?? sha);
  }
  for (const [tag, sha] of peeledTags) {
    if (!tags.has(tag)) tags.set(tag, sha);
  }
  return { tags, mainSha };
}

/** Selects the candidate commit from parsed remote refs according to `target` and the current pin. */
export function selectCandidate({ config, refs, target = "auto" }) {
  const newerTags = [...refs.tags.entries()]
    .filter(([tag]) => compareSemver(tag, config.version) > 0)
    .sort(([a], [b]) => compareSemver(a, b) || compareCodeUnits(a, b))
    .map(([tag, commit]) => ({ tag, commit }));

  let candidate = null;
  if (target === "auto") {
    if (newerTags.length > 0) {
      const latest = newerTags[newerTags.length - 1];
      candidate = { ref: latest.tag, tag: latest.tag, commit: latest.commit, kind: "tag" };
    } else if (refs.mainSha && refs.mainSha !== config.commit) {
      candidate = { ref: "main", tag: null, commit: refs.mainSha, kind: "branch" };
    } else {
      candidate = { ref: `v${config.version}`, tag: `v${config.version}`, commit: config.commit, kind: "pinned" };
    }
  } else if (target === "main") {
    if (!refs.mainSha) throw new Error("refs/heads/main was not found on the upstream remote");
    candidate = { ref: "main", tag: null, commit: refs.mainSha, kind: "branch" };
  } else if (TAG_RE.test(target)) {
    const sha = refs.tags.get(target);
    if (!sha) throw new Error(`tag ${target} was not found on the upstream remote`);
    candidate = { ref: target, tag: target, commit: sha, kind: "tag" };
  } else if (SHA_RE.test(target)) {
    candidate = { ref: target, tag: null, commit: target, kind: "commit" };
  } else {
    throw new Error(`unsupported target: ${target}`);
  }

  return {
    candidate,
    newerTags,
    mainSha: refs.mainSha,
    hasUpdate: candidate.commit !== config.commit,
  };
}

function defaultGitExec(cwd, args, { input } = {}) {
  const res = spawnSync(resolveGitExecutable(), [...LF_GIT_CONFIG, ...args], {
    cwd,
    encoding: "utf8",
    input,
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, LC_ALL: "C", LANG: "C" },
    stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
  });
  return {
    status: res.status ?? 1,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? (res.error ? String(res.error.message) : ""),
  };
}

function mustGit(cwd, args, runGit = defaultGitExec) {
  const res = runGit(cwd, args);
  if (res.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed (exit ${res.status}): ${(res.stderr || res.stdout).trim()}`);
  }
  return res.stdout;
}

/** Shallow, blob-filtered sparse checkout of `commit` into an isolated `checkoutDir`. */
export function checkoutCandidate({ config, source, commit, checkoutDir, runGit = defaultGitExec }) {
  const plan = sparseCheckoutPlan(config);
  const remote = /^[a-z]+:\/\//i.test(source);
  const sourceOpts = source !== config.url ? ["-c", "uploadpack.allowFilter=true", "-c", "uploadpack.allowAnySHA1InWant=true"] : [];
  const fetchArgs = [...sourceOpts, "fetch", "-q", "--depth", "1", ...(remote ? ["--filter=blob:none"] : []), source, commit];

  fs.rmSync(checkoutDir, { recursive: true, force: true });
  fs.mkdirSync(checkoutDir, { recursive: true });
  mustGit(checkoutDir, ["init", "-q"], runGit);
  mustGit(checkoutDir, ["remote", "add", "origin", config.url], runGit);
  mustGit(checkoutDir, ["sparse-checkout", "init", "--no-cone"], runGit);
  mustGit(checkoutDir, ["sparse-checkout", "set", "--no-cone", ...plan.sparse], runGit);
  mustGit(checkoutDir, fetchArgs, runGit);
  mustGit(checkoutDir, ["checkout", "-q", "--detach", commit], runGit);
  const head = mustGit(checkoutDir, ["rev-parse", "HEAD"], runGit).trim();
  if (head !== commit) throw new Error(`candidate checkout HEAD ${head} differs from expected ${commit}`);
}

const blobAt = (dir, rel) => {
  const abs = path.join(dir, rel);
  return fs.existsSync(abs) && fs.statSync(abs).isFile() ? blobOid(fs.readFileSync(abs)) : null;
};

/**
 * Tests every registered local patch sequentially against `checkoutDir`.
 * Applies each clean patch onto `checkoutDir` and records full conflict details for every failing patch
 * without aborting early, so all patches are audited in a single pass.
 */
export function probePatchesOnTree({ root, checkoutDir, patches, runGit = defaultGitExec }) {
  const unique = listUniquePatchEntries(patches);
  const results = [];

  for (const entry of unique) {
    const patchAbs = path.resolve(root, entry.file);
    const stat = fs.statSync(patchAbs);
    if (stat.size > MAX_PATCH_BYTES) {
      throw new Error(`patch ${entry.file} exceeds ${MAX_PATCH_BYTES} bytes`);
    }
    const diffText = fs.readFileSync(patchAbs, "utf8").replaceAll("\r\n", "\n");
    const hunksByFile = parsePatchHunks(diffText);

    const fileStates = entry.files.map((f) => {
      const candidateBlob = blobAt(checkoutDir, f.rel);
      const upstreamState =
        candidateBlob === null
          ? "missing"
          : candidateBlob === f.base
            ? "unchanged"
            : candidateBlob === f.patched
              ? "already_patched"
              : "modified_upstream";
      return { rel: f.rel, base: f.base, patched: f.patched, candidateBlob, upstreamState };
    });
    const upstreamBaseChanged = fileStates.some((f) => f.upstreamState !== "unchanged");

    const check = runGit(checkoutDir, ["apply", "--check", "--verbose", "--whitespace=nowarn"], { input: diffText });
    if (check.status === 0) {
      const apply = runGit(checkoutDir, ["apply", "--whitespace=nowarn"], { input: diffText });
      if (apply.status !== 0) {
        throw new Error(`git apply unexpectedly failed after --check passed for ${entry.file}: ${apply.stderr}`);
      }
      const exactPatchedMatch = fileStates.every((f) => blobAt(checkoutDir, f.rel) === f.patched);
      results.push({
        file: entry.file,
        ids: entry.ids,
        status: "applied",
        alreadyUpstream: false,
        upstreamBaseChanged,
        exactPatchedMatch,
        files: fileStates,
        conflictFiles: [],
        failedHunks: [],
        reasons: [],
        rawError: "",
        excerpts: [],
      });
      continue;
    }

    const reverseCheck = runGit(checkoutDir, ["apply", "--reverse", "--check", "--whitespace=nowarn"], {
      input: diffText,
    });
    const alreadyUpstream =
      reverseCheck.status === 0 || fileStates.every((f) => f.upstreamState === "already_patched");

    const combinedErr = `${check.stderr}\n${check.stdout}`.trim();
    const parsed = parseGitApplyErrors(combinedErr, hunksByFile);
    const excerpts = [];
    for (const hunk of parsed.failedHunks.slice(0, MAX_EXCERPTS_PER_PATCH)) {
      const snippet = extractContextExcerpt(path.join(checkoutDir, hunk.file), hunk.line);
      if (snippet) excerpts.push({ file: hunk.file, line: hunk.line, snippet });
    }
    const rawError =
      Buffer.byteLength(combinedErr, "utf8") > MAX_RAW_ERROR_BYTES
        ? `${combinedErr.slice(0, MAX_RAW_ERROR_BYTES)}\n... (truncated)`
        : combinedErr;

    results.push({
      file: entry.file,
      ids: entry.ids,
      status: "conflict",
      alreadyUpstream,
      upstreamBaseChanged,
      exactPatchedMatch: false,
      files: fileStates,
      conflictFiles: parsed.conflictFiles,
      failedHunks: parsed.failedHunks,
      reasons: parsed.reasons,
      rawError,
      excerpts,
    });
  }

  const applied = results.filter((r) => r.status === "applied").length;
  const conflicted = results.length - applied;
  return {
    total: results.length,
    applied,
    conflicted,
    allClean: results.length > 0 && conflicted === 0,
    results,
  };
}

/** Checks candidate `rhwp-studio` counterparts & assets against `config/rhwp-studio-overrides.json`. */
export function inspectOverrideDrift({ root, checkoutDir }) {
  const manifest = readManifest(root);
  const upstream = manifest.upstream ?? {};
  const changed = [];
  const missing = [];
  for (const [table, kind, label] of OVERRIDE_TABLES) {
    for (const [id, before] of Object.entries(upstream[table] ?? {})) {
      const rel = `rhwp-studio/${studioFileRel(kind, id)}`;
      const full = path.join(checkoutDir, rel);
      if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
        missing.push(`${label} ${id} (${rel})`);
        continue;
      }
      const after = normalizedSha256Text(fs.readFileSync(full, "utf8"));
      if (after !== before) changed.push(`${label} ${id}`);
    }
  }
  return {
    changed: changed.sort(compareCodeUnits),
    missing: missing.sort(compareCodeUnits),
  };
}

function treeFromDir(baseDir) {
  const tree = new Map();
  if (!fs.existsSync(baseDir)) return tree;
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        tree.set(path.relative(baseDir, full).split(path.sep).join("/"), blobOid(fs.readFileSync(full)));
      }
    }
  };
  walk(baseDir);
  return tree;
}

/** Inspects `vendor/svg2pdf` drift between local repo and candidate checkout (read-only). */
export function inspectSvg2pdfDrift({ root, checkoutDir }) {
  const local = localTree(root);
  const upstream = treeFromDir(path.join(checkoutDir, SVG2PDF_DIR));
  const { diff, conflicts } = applyLocalPatches(
    diffTrees(local, upstream),
    local,
    upstream,
    loadLocalPatches(root),
  );
  const lines = [
    ...diff.changed.map((rel) => `changed ${rel}`),
    ...diff.added.map((rel) => `added ${rel}`),
    ...diff.removed.map((rel) => `removed ${rel}`),
  ];
  const upstreamCargo = path.join(checkoutDir, "Cargo.toml");
  const upstreamPatch = fs.existsSync(upstreamCargo) ? patchEntry(fs.readFileSync(upstreamCargo, "utf8")) : null;
  const localPatch = patchEntry(fs.readFileSync(path.join(root, "Cargo.toml"), "utf8"));
  if (upstreamPatch !== null && upstreamPatch !== localPatch) {
    conflicts.push(`[patch.crates-io] svg2pdf differs ('${localPatch}' vs '${upstreamPatch}')`);
  }
  return {
    drift: lines.length > 0,
    lines,
    conflicts,
  };
}

function parseChannel(toolchainToml) {
  return /^\s*channel\s*=\s*"(\d+\.\d+\.\d+)"/m.exec(toolchainToml ?? "")?.[1] ?? null;
}

/** Runs the full upstream probe (discovery + isolated checkout + 10-patch check + drift advisory). */
export function runProbe({
  root = REPO,
  target = "auto",
  source = null,
  probeDir = null,
  keepCheckout = false,
  allowSameCommit = false,
  runGit = defaultGitExec,
}) {
  const config = readConfig(root);
  const configErrors = checkConfig(config);
  if (configErrors.length > 0) throw new Error(`invalid config/rhwp-upstream.json:\n${configErrors.join("\n")}`);

  const patches = loadRhwpPatches(root);
  const patchErrors = [...checkRhwpPatchRecord(root, patches), ...checkRhwpPatchDirCoverage(root, patches)];
  if (patchErrors.length > 0) throw new Error(`invalid rhwp patch manifest:\n${patchErrors.join("\n")}`);

  const remoteSource = source ?? config.url;
  const lsOut = mustGit(root, ["ls-remote", "--heads", "--tags", remoteSource], runGit);
  const refs = parseLsRemoteRefs(lsOut);
  const selection = selectCandidate({ config, refs, target });

  const pinned = {
    version: config.version,
    commit: config.commit,
    rustToolchain: config.rustToolchain,
    wasmPackVersion: config.wasmPackVersion,
  };

  if (!selection.hasUpdate && !allowSameCommit) {
    return {
      schemaVersion: 1,
      status: "up-to-date",
      hasUpdate: false,
      pinned,
      candidate: { ...selection.candidate, version: config.version, rustToolchain: config.rustToolchain },
      newerTags: selection.newerTags,
      mainSha: selection.mainSha,
      patches: null,
      overrides: null,
      svg2pdf: null,
      checkoutDir: null,
    };
  }

  const ownedTemp = !probeDir;
  const workDir = probeDir ? path.resolve(probeDir) : fs.mkdtempSync(path.join(os.tmpdir(), "eo-rhwp-bump-"));
  const checkoutDir = path.join(workDir, "rhwp");
  try {
    checkoutCandidate({ config, source: remoteSource, commit: selection.candidate.commit, checkoutDir, runGit });
    const cargoText = fs.existsSync(path.join(checkoutDir, "Cargo.toml"))
      ? fs.readFileSync(path.join(checkoutDir, "Cargo.toml"), "utf8")
      : "";
    const toolchainText = fs.existsSync(path.join(checkoutDir, "rust-toolchain.toml"))
      ? fs.readFileSync(path.join(checkoutDir, "rust-toolchain.toml"), "utf8")
      : "";
    const candidateVersion = cargoVersion(cargoText);
    if (candidateVersion !== null && !SEMVER_RE.test(candidateVersion)) {
      throw new Error(`candidate Cargo.toml version ${JSON.stringify(candidateVersion)} must be x.y.z`);
    }
    const candidateToolchain = parseChannel(toolchainText);

    const patchSummary = probePatchesOnTree({ root, checkoutDir, patches, runGit });
    const overrides = inspectOverrideDrift({ root, checkoutDir });
    const svg2pdf = inspectSvg2pdfDrift({ root, checkoutDir });
    const status = patchSummary.allClean ? "patches-clean" : "patches-conflict";

    return {
      schemaVersion: 1,
      status,
      hasUpdate: selection.hasUpdate,
      pinned,
      candidate: {
        ...selection.candidate,
        version: candidateVersion,
        rustToolchain: candidateToolchain ?? config.rustToolchain,
      },
      newerTags: selection.newerTags,
      mainSha: selection.mainSha,
      patches: patchSummary,
      overrides,
      svg2pdf,
      checkoutDir: keepCheckout ? checkoutDir : null,
    };
  } finally {
    if (!keepCheckout) {
      fs.rmSync(ownedTemp ? workDir : checkoutDir, { recursive: true, force: true });
    }
  }
}

const CANDIDATE_BRANCH_RE = /^rhwp-bump\/[A-Za-z0-9][A-Za-z0-9._/-]*$/;

/** Returns a reason the branch name is unsafe, or null when it is an isolated candidate branch. */
export function candidateBranchError(branch) {
  if (typeof branch !== "string" || branch.length === 0 || branch !== branch.trim()) {
    return "candidate branch name is empty or has surrounding whitespace";
  }
  if (branch === "main" || branch === "master" || branch.startsWith("refs/")) {
    return "candidate branch must be a new local branch under rhwp-bump/";
  }
  if (!CANDIDATE_BRANCH_RE.test(branch)) return "candidate branch must match rhwp-bump/<name> with safe characters";
  if (branch.includes("..") || branch.includes("//") || branch.includes("/.") || branch.includes("@{") || branch.endsWith("/") || branch.endsWith(".lock")) {
    return "candidate branch name is not a valid git branch name";
  }
  return null;
}

/** Returns a reason the worktree path cannot be used, or null when it is a fresh path inside the repository. */
export function candidateWorktreeError(root, worktreeDir) {
  if (typeof worktreeDir !== "string" || worktreeDir.trim() === "") return "worktree directory is required";
  const resolved = path.resolve(root, worktreeDir);
  const rel = path.relative(root, resolved);
  if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) return "worktree directory must be inside the repository and not the repository root";
  if (rel.split(path.sep).includes(".git")) return "worktree directory must not be under .git";
  if (fs.existsSync(resolved)) return `worktree directory already exists: ${worktreeDir}`;
  return null;
}

function gitShowAt(checkoutDir, commit, rel) {
  const res = spawnSync(resolveGitExecutable(), [...LF_GIT_CONFIG, "show", `${commit}:${rel}`], {
    cwd: checkoutDir,
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: 16 * 1024 * 1024,
  });
  return res.status === 0 ? res.stdout : null;
}

/** Read-only update-plan remote backed by the candidate checkout's committed upstream files (not applied patches). */
function checkoutRemote(checkoutDir, tag, commit) {
  return {
    lsRemote(_url, wantedTag) {
      return wantedTag === tag ? `${commit}\trefs/tags/${tag}\n` : "";
    },
    readFileAt(_url, _commit, rel) {
      const data = gitShowAt(checkoutDir, commit, rel);
      return data === null ? null : data.toString("utf8");
    },
    readBlobAt(_url, _commit, rel) {
      const data = gitShowAt(checkoutDir, commit, rel);
      if (data === null) throw new Error(`candidate commit ${commit} has no file ${rel}`);
      return data;
    },
    listTreeAt(_url, _commit, dir) {
      const res = spawnSync(resolveGitExecutable(), [...LF_GIT_CONFIG, "ls-tree", "-r", commit, "--", `${dir}/`], {
        cwd: checkoutDir,
        encoding: "utf8",
        timeout: GIT_TIMEOUT_MS,
        maxBuffer: 16 * 1024 * 1024,
      });
      if (res.status !== 0) throw new Error(`git ls-tree failed for ${dir}: ${(res.stderr || "").trim()}`);
      const tree = new Map();
      for (const line of String(res.stdout ?? "").split("\n")) {
        const match = /^\d+ blob ([0-9a-f]{40})\t(.+)$/.exec(line);
        if (match) tree.set(match[2].slice(dir.length + 1), match[1]);
      }
      return tree;
    },
  };
}

/**
 * Prepares an isolated local candidate branch and worktree from HEAD, stopping for approval.
 * Nothing is committed, merged, or pushed. When any patch conflicts or the pin plan has blockers,
 * no branch or worktree is created.
 */
export function prepareCandidateBranch({
  root = REPO,
  target = "auto",
  source = null,
  probeDir = null,
  branch,
  worktreeDir,
  runGit = defaultGitExec,
  planUpdateFn = planUpdate,
  applyPlanFn = applyPlan,
  prepareInWorktree = null,
  log = () => {},
}) {
  const branchProblem = candidateBranchError(branch);
  if (branchProblem) throw new Error(branchProblem);
  const worktreeProblem = candidateWorktreeError(root, worktreeDir);
  if (worktreeProblem) throw new Error(worktreeProblem);
  const resolvedWorktree = path.resolve(root, worktreeDir);
  const probe = runProbe({ root, target, source, probeDir, keepCheckout: true });
  const cleanupProbe = () => {
    if (!probeDir && probe.checkoutDir) fs.rmSync(path.dirname(probe.checkoutDir), { recursive: true, force: true });
  };

  const finishBlocked = (reason, blockers = []) => {
    const preparation = { prepared: false, status: reason, reason, branch, worktreeDir: resolvedWorktree, blockers };
    return {
      ...preparation,
      probe,
      report: buildBumpReport({ probe, preparation }).markdown,
    };
  };

  try {
    if (probe.status === "up-to-date") return finishBlocked("up-to-date");
    if (probe.status !== "patches-clean" || !probe.patches?.allClean) {
      const blockers = (probe.patches?.results ?? [])
        .filter((result) => result.status !== "applied")
        .map((result) => `${result.file} (${result.ids.join(", ")}): ${result.conflictFiles.join(", ") || "conflict"}`);
      return finishBlocked("patches-conflict", blockers);
    }
    if (!probe.candidate?.tag) {
      return finishBlocked("plan-blocked", ["candidate is not a release tag; pin updates require an explicit vX.Y.Z tag"]);
    }
    if (!probe.checkoutDir) throw new Error("probe did not retain its candidate checkout for branch preparation");
    const remote = checkoutRemote(probe.checkoutDir, probe.candidate.tag, probe.candidate.commit);
    const plan = planUpdateFn({
      root,
      tag: probe.candidate.tag,
      acceptOverrides: false,
      syncSvg2pdf: false,
      remote,
    });
    const blockers = [...(plan?.problems ?? [])];
    if (blockers.length > 0) return finishBlocked("plan-blocked", blockers);

    const existing = runGit(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]);
    if (existing.status === 0) return finishBlocked("plan-blocked", [`branch ${branch} already exists`]);

    const added = runGit(root, ["worktree", "add", "-q", "-b", branch, resolvedWorktree, "HEAD"]);
    if (added.status !== 0) throw new Error(`git worktree add failed: ${(added.stderr || added.stdout).trim()}`);
    try {
      if (prepareInWorktree) {
        prepareInWorktree({ worktreeDir: resolvedWorktree, plan, probe, runGit });
      } else {
        const env = {
          root: resolvedWorktree,
          remote,
          log,
          setGitlink(sha) {
            const res = runGit(resolvedWorktree, [
              "update-index", "--add", "--cacheinfo", `160000,${sha},third_party/rhwp`,
            ]);
            if (res.status !== 0) throw new Error(`git update-index failed: ${(res.stderr || res.stdout).trim()}`);
          },
          checkout() {
            const res = spawnSync(
              process.execPath,
              [path.join(resolvedWorktree, "scripts/checkout-rhwp.mjs"), "--skip-vendor-check"],
              { cwd: resolvedWorktree, stdio: "inherit" },
            );
            if (res.status !== 0) throw new Error(`candidate checkout failed (exit ${res.status ?? 1})`);
          },
        };
        applyPlanFn(resolvedWorktree, plan, env);
      }
    } catch (err) {
      runGit(root, ["worktree", "remove", "--force", resolvedWorktree]);
      runGit(root, ["branch", "-D", branch]);
      throw err;
    }

    const preparation = {
      prepared: true,
      status: "prepared",
      reason: "prepared",
      branch,
      worktreeDir: resolvedWorktree,
      note: "Review the prepared branch and local patches, then get approval before any merge or push.",
    };
    return {
      ...preparation,
      plan: {
        tag: plan.tag,
        version: plan.version,
        commit: plan.commit,
        files: (plan.files ?? []).map((file) => file.rel),
        changedOverrides: plan.changedOverrides ?? [],
      },
      probe,
      report: buildBumpReport({ probe, preparation }).markdown,
    };
  } finally {
    cleanupProbe();
  }
}

function findNpmCli() {
  const nodeDir = path.dirname(process.execPath);
  let resolvedSiblingNpm = null;
  const siblingNpm = path.join(nodeDir, "npm");
  if (fs.existsSync(siblingNpm)) {
    try {
      const real = fs.realpathSync(siblingNpm);
      if (real.endsWith(".js")) resolvedSiblingNpm = real;
    } catch {
      resolvedSiblingNpm = null;
    }
  }
  const candidates = [
    process.env.npm_execpath && path.extname(process.env.npm_execpath) === ".js" ? process.env.npm_execpath : null,
    resolvedSiblingNpm,
    path.join(nodeDir, "node_modules/npm/bin/npm-cli.js"),
    path.join(nodeDir, "../lib/node_modules/npm/bin/npm-cli.js"),
  ].filter(Boolean);
  const found = candidates.find((candidate) => path.isAbsolute(candidate) && fs.existsSync(candidate));
  if (!found) throw new Error("npm-cli.js not found next to the node executable");
  return found;
}

/** Builds and statically checks an isolated candidate `hwp-studio` bundle in `<stageDir>/ui/hwp-studio`. */
export function stageCandidateBundle({
  root = REPO,
  candidateCheckout,
  candidateWasm,
  stageDir,
  candidateVersion,
  skipInstall = false,
}) {
  if (!candidateCheckout || !candidateWasm || !stageDir || !candidateVersion) {
    throw new Error("--stage-bundle requires --candidate-checkout, --candidate-wasm, --stage-dir, and --candidate-version");
  }
  const appDir = path.join(root, "apps/hwp-studio");
  const upstreamStudio = path.resolve(candidateCheckout, "rhwp-studio");
  const wasmDir = path.resolve(candidateWasm);
  const bundleDir = path.resolve(stageDir, "ui/hwp-studio");
  fs.mkdirSync(bundleDir, { recursive: true });

  const env = {
    ...process.env,
    npm_config_audit: "false",
    npm_config_fund: "false",
    EO_RHWP_CANDIDATE_UPSTREAM_DIR: upstreamStudio,
    EO_RHWP_CANDIDATE_WASM_DIR: wasmDir,
    EO_RHWP_CANDIDATE_OUT_DIR: bundleDir,
    EO_RHWP_CANDIDATE_VERSION: candidateVersion,
  };
  if (!skipInstall) {
    const install = spawnSync(process.execPath, [findNpmCli(), "ci", "--ignore-scripts"], {
      cwd: appDir,
      stdio: "inherit",
      env,
    });
    if (install.status !== 0) throw new Error(`npm ci --ignore-scripts failed (exit ${install.status})`);
  }
  const vite = spawnSync(
    process.execPath,
    [path.join(appDir, "node_modules/vite/bin/vite.js"), "build", "--config", "vite.candidate.config.ts"],
    { cwd: appDir, stdio: "inherit", env },
  );
  if (vite.status !== 0) throw new Error(`candidate vite build failed (exit ${vite.status})`);

  const files = listFiles(bundleDir)
    .filter((rel) => rel !== ASSET_MANIFEST)
    .map((rel) => {
      const data = fs.readFileSync(path.join(bundleDir, rel));
      return { path: rel, bytes: data.length, sha256: sha256(data) };
    });
  fs.writeFileSync(path.join(bundleDir, ASSET_MANIFEST), `${JSON.stringify({ schemaVersion: 1, files }, null, 2)}\n`);

  const { errors, stats } = checkBundle(bundleDir, { vendorWasm: path.join(wasmDir, "rhwp_bg.wasm") });
  if (errors.length > 0) {
    throw new Error(`candidate bundle check failed:\n${errors.map((e) => `  - ${e}`).join("\n")}`);
  }
  return { bundleDir, stats };
}

/** Formats one GITHUB_OUTPUT line; CR/LF in a value is rejected so it cannot forge extra outputs. */
export function formatGithubOutputLine(key, value) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new Error(`invalid GitHub output key: ${key}`);
  const text = String(value ?? "");
  if (/[\r\n]/.test(text)) throw new Error(`GitHub output ${key} must be a single line`);
  return `${key}=${text}`;
}

function writeOutputs(filePath, probe) {
  const lines = [
    ["status", probe.status],
    ["has_update", probe.hasUpdate],
    ["candidate_ref", probe.candidate?.ref ?? ""],
    ["candidate_tag", probe.candidate?.tag ?? ""],
    ["candidate_commit", probe.candidate?.commit ?? ""],
    ["candidate_version", probe.candidate?.version ?? ""],
    ["candidate_rust_toolchain", probe.candidate?.rustToolchain ?? probe.pinned.rustToolchain],
    ["wasm_pack_version", probe.pinned.wasmPackVersion],
    ["patches_total", probe.patches?.total ?? 0],
    ["patches_applied", probe.patches?.applied ?? 0],
    ["patches_conflicted", probe.patches?.conflicted ?? 0],
    ["all_patches_clean", probe.patches?.allClean ?? false],
    ["override_drift_count", (probe.overrides?.changed.length ?? 0) + (probe.overrides?.missing.length ?? 0)],
    ["svg2pdf_drift", probe.svg2pdf?.drift ?? false],
    ["checkout_dir", probe.checkoutDir ?? ""],
  ].map(([key, value]) => formatGithubOutputLine(key, value));
  fs.appendFileSync(filePath, `${lines.join("\n")}\n`);
}

function writeReportFiles({ opts, payload, markdown, verdict }) {
  if (opts.jsonOut) {
    fs.mkdirSync(path.dirname(path.resolve(opts.jsonOut)), { recursive: true });
    fs.writeFileSync(opts.jsonOut, `${JSON.stringify(payload, null, 2)}\n`);
  }
  if (opts.markdownOut) {
    fs.mkdirSync(path.dirname(path.resolve(opts.markdownOut)), { recursive: true });
    fs.writeFileSync(opts.markdownOut, `${markdown}\n`);
  }
  if (opts.githubSummary && process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
  }
  const summaryLine = `rhwp upstream bump check verdict: ${verdict}`;
  if (verdict === "PATCH_CONFLICT" || verdict === "CANDIDATE_FAILED") {
    console.log(`::warning::${escapeWorkflowCommand(summaryLine)}`);
  } else {
    console.log(`::notice::${escapeWorkflowCommand(summaryLine)}`);
  }
}

function main() {
  const opts = parseArgs(process.argv.slice(2));

  if (opts.mode === "verify-workflow-local") {
    const errors = verifyBumpWorkflowContract(REPO);
    if (errors.length > 0) {
      console.error("rhwp bump workflow local pre-check failed:");
      for (const err of errors) console.error(`  - ${err}`);
      process.exitCode = 1;
      return;
    }
    const patches = listUniquePatchEntries(loadRhwpPatches(REPO));
    console.log(`rhwp bump workflow contract verified (${patches.length} registered patches, read-only workflow guards intact).`);
    return;
  }

  if (opts.mode === "stage-bundle") {
    const { bundleDir, stats } = stageCandidateBundle({
      root: REPO,
      candidateCheckout: opts.candidateCheckout,
      candidateWasm: opts.candidateWasm,
      stageDir: opts.stageDir,
      candidateVersion: opts.candidateVersion,
      skipInstall: opts.skipInstall,
    });
    console.log(
      `staged candidate hwp-studio bundle in ${bundleDir} (${stats.files} files, ${(stats.nonFontBytes / 1048576).toFixed(2)} MiB non-font).`,
    );
    return;
  }

  if (opts.mode === "prepare-branch") {
    if (!opts.worktreeDir) throw new Error("--prepare-branch requires --worktree-dir <dir>");
    const result = prepareCandidateBranch({
      root: REPO,
      target: opts.target,
      source: opts.source,
      probeDir: opts.probeDir,
      branch: opts.prepareBranch,
      worktreeDir: opts.worktreeDir,
      log: (message) => console.error(message),
    });
    const verdict = result.prepared
      ? "CANDIDATE_PREPARED"
      : result.status === "up-to-date"
        ? "UP_TO_DATE"
        : result.status === "patches-conflict"
          ? "PATCH_CONFLICT"
          : "CANDIDATE_BLOCKED";
    const payload = { ...result, verdict, probe: { ...result.probe, checkoutDir: null } };
    writeReportFiles({ opts, payload, markdown: result.report, verdict });
    console.log(result.report);
    if (!result.prepared && result.status !== "up-to-date") process.exitCode = 1;
    return;
  }

  if (opts.mode === "report-only") {
    if (!opts.resultJson) throw new Error("--report-only requires --result-json <file>");
    const probe = JSON.parse(fs.readFileSync(opts.resultJson, "utf8"));
    let webkit = null;
    if (opts.webkitLog && fs.existsSync(opts.webkitLog)) {
      webkit = parseWebkitDomLog(fs.readFileSync(opts.webkitLog, "utf8"));
    }
    const verification =
      probe.status === "patches-clean"
        ? {
            wasmBuilt: opts.wasmBuilt,
            bundleChecked: opts.bundleChecked,
            webkitExitCode: opts.webkitExit ?? (webkit && webkit.valid && webkit.failed === 0 ? 0 : 1),
            webkit,
          }
        : null;
    const { verdict, markdown } = buildBumpReport({ probe, verification });
    writeReportFiles({ opts, payload: { ...probe, verdict, verification }, markdown, verdict });
    console.log(markdown);
    if (opts.failOnCandidateFailure && verdict === "CANDIDATE_FAILED") {
      process.exitCode = 1;
    }
    return;
  }

  const probe = runProbe({
    root: REPO,
    target: opts.target,
    source: opts.source,
    probeDir: opts.probeDir,
    keepCheckout: opts.keepCheckout,
    allowSameCommit: opts.allowSameCommit,
  });
  const { verdict, markdown } = buildBumpReport({ probe });
  if (opts.githubOutput) writeOutputs(opts.githubOutput, probe);
  writeReportFiles({ opts, payload: { ...probe, verdict }, markdown, verdict });
  console.log(markdown);
  if (opts.failOnConflict && verdict === "PATCH_CONFLICT") {
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (err) {
    console.error(`rhwp-bump-check: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  }
}
