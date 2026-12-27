#!/usr/bin/env node
/**
 * rhwp upstream pin guard (PD-076).
 *
 * rhwp is a read-only upstream submodule at third_party/rhwp. This guard fails closed when:
 *  - config/rhwp-upstream.json is malformed,
 *  - .gitmodules has malformed syntax, duplicate entries/keys, unknown keys, or anything but the
 *    pinned URL / path / shallow entry,
 *  - the recorded gitlink (git ls-files -s) is missing, not a gitlink, not the pinned commit, or
 *    another gitlink is declared elsewhere,
 *  - the submodule path is a file, a symbolic link, or a non-empty directory without a checkout,
 *  - the submodule work tree is checked out and its remote, HEAD, version or toolchain differ,
 *    or it contains any local modification (tracked or untracked),
 *  - the local patch record (config/rhwp-local-patches.json) is missing a diff, a registered diff
 *    has malformed syntax or targets another file, or an unregistered diff sits in patches/rhwp/,
 *  - the vendored WASM package (vendor/rhwp-core, PD-081) is missing, tampered with or unlisted,
 *  - the desktop shell's `rhwp` dependency (PD-142) names another version than the pin, or the
 *    workspace `[patch.crates-io]` does not point rhwp at the checkout: the patch would not
 *    apply and `cargo --locked` would fail.
 * With no checkout (the CI default) only the superproject records are verified.
 * Uses Node built-in modules only.
 */

import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { checkVendorCore } from "./verify-rhwp-core.mjs";
import {
  RHWP_PATCHES_REL,
  checkPatchedTree,
  checkRhwpPatchDirCoverage,
  checkRhwpPatchRecord,
  loadRhwpPatches,
} from "./rhwp-local-patches.mjs";

export const CONFIG_REL = "config/rhwp-upstream.json";
export const SUBMODULE_PATH = "third_party/rhwp";
export const PINNED_URL = "https://github.com/edwardkim/rhwp.git";
export const SHELL_MANIFEST_REL = "crates/consorsoffice-desktop/Cargo.toml";
export const ROOT_MANIFEST_REL = "Cargo.toml";
export const LOCK_REL = "Cargo.lock";
const GITLINK_MODE = "160000";
const SHA_RE = /^[0-9a-f]{40}$/;
const SEMVER_RE = /^\d+\.\d+\.\d+$/;

// Fixed, admin-owned install locations are preferred over a PATH lookup so a writable PATH entry
// cannot substitute another `git`. GIT_EXECUTABLE (absolute path) lets CI or developers pin it.
const FIXED_GIT_CANDIDATES =
  process.platform === "win32"
    ? [
        String.raw`C:\Program Files\Git\cmd\git.exe`,
        String.raw`C:\Program Files\Git\bin\git.exe`,
        String.raw`C:\Program Files (x86)\Git\cmd\git.exe`,
      ]
    : ["/usr/bin/git", "/usr/local/bin/git", "/opt/homebrew/bin/git"];

function findOnSearchPath(name) {
  const exts = process.platform === "win32" ? [".exe", ".cmd"] : [""];
  for (const dir of (process.env.PATH || "").split(path.delimiter)) {
    if (!dir || !path.isAbsolute(dir)) continue;
    for (const ext of exts) {
      const candidate = path.join(dir, name + ext);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return null;
}

let cachedGitExecutable = null;

/** Absolute path of the git executable: GIT_EXECUTABLE, then fixed install dirs, then search path. */
export function resolveGitExecutable() {
  if (cachedGitExecutable) return cachedGitExecutable;
  const pinned = process.env.GIT_EXECUTABLE;
  const candidates = pinned && path.isAbsolute(pinned) ? [pinned, ...FIXED_GIT_CANDIDATES] : FIXED_GIT_CANDIDATES;
  const found = candidates.find((candidate) => fs.existsSync(candidate)) || findOnSearchPath("git");
  if (!found) throw new Error("git executable not found (set GIT_EXECUTABLE to an absolute path)");
  cachedGitExecutable = found;
  return found;
}

function git(cwd, args) {
  return execFileSync(resolveGitExecutable(), args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

export function readConfig(root) {
  return JSON.parse(fs.readFileSync(path.join(root, CONFIG_REL), "utf8"));
}

export function checkConfig(config) {
  const errors = [];
  if (config.url !== PINNED_URL) errors.push(`${CONFIG_REL}: url must be ${PINNED_URL}`);
  if (config.path !== SUBMODULE_PATH) errors.push(`${CONFIG_REL}: path must be ${SUBMODULE_PATH}`);
  if (!SHA_RE.test(String(config.commit))) errors.push(`${CONFIG_REL}: commit must be a full 40-hex SHA`);
  if (!SEMVER_RE.test(String(config.version))) errors.push(`${CONFIG_REL}: version must be x.y.z`);
  if (!SEMVER_RE.test(String(config.rustToolchain))) errors.push(`${CONFIG_REL}: rustToolchain must be x.y.z`);
  if (!SEMVER_RE.test(String(config.wasmPackVersion))) errors.push(`${CONFIG_REL}: wasmPackVersion must be x.y.z`);
  const sparse = config.sparse;
  if (!Array.isArray(sparse) || sparse.length === 0 || !sparse.every((p) => typeof p === "string" && p.startsWith("/"))) {
    errors.push(`${CONFIG_REL}: sparse must be a non-empty list of root-anchored patterns`);
  }
  return errors;
}

const GITMODULES_KEYS = new Set(["path", "url", "shallow"]);

/** Parses .gitmodules strictly: Map(name -> {key: value}) plus syntax and unknown-key problems. */
export function parseGitmodulesDetailed(text) {
  const entries = new Map();
  const errors = [];
  let current = null;
  let headerName = null;
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const lineNumber = index + 1;
    const line = lines[index].trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    if (line.startsWith("[")) {
      const header = /^\[submodule\s+"([^"]+)"\]$/.exec(line);
      if (!header) {
        errors.push(`.gitmodules:${lineNumber}: malformed section header`);
        current = null;
        headerName = null;
        continue;
      }
      headerName = header[1];
      if (!headerName || headerName.trim() !== headerName) {
        errors.push(`.gitmodules:${lineNumber}: invalid submodule name`);
      }
      if (entries.has(headerName)) {
        errors.push(`.gitmodules:${lineNumber}: duplicate submodule '${headerName}'`);
      }
      current = {};
      entries.set(headerName, current);
      continue;
    }
    const kv = /^([A-Za-z][A-Za-z0-9-]*)\s*=\s*(.*)$/.exec(line);
    if (!current) {
      errors.push(`.gitmodules:${lineNumber}: entry is outside a [submodule "..."] section`);
      continue;
    }
    if (!kv) {
      errors.push(`.gitmodules:${lineNumber}: malformed line (expected key = value)`);
      continue;
    }
    const key = kv[1].toLowerCase();
    if (!GITMODULES_KEYS.has(key)) {
      errors.push(`.gitmodules:${lineNumber}: unexpected key '${key}' (only path, url and shallow are allowed)`);
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(current, key)) {
      errors.push(`.gitmodules:${lineNumber}: duplicate key '${key}' for '${headerName}'`);
      continue;
    }
    current[key] = kv[2].trim();
  }
  return { entries, errors };
}

/** Parses .gitmodules text into Map(name -> {key: value}). */
export function parseGitmodules(text) {
  return parseGitmodulesDetailed(text).entries;
}

export function checkGitmodules(text, config) {
  const errors = [];
  const { entries, errors: syntaxErrors } = parseGitmodulesDetailed(text);
  errors.push(...syntaxErrors);
  for (const name of entries.keys()) {
    if (name !== config.path) errors.push(`.gitmodules: unexpected submodule '${name}' (only ${config.path} is allowed)`);
  }
  const entry = entries.get(config.path);
  if (!entry) {
    errors.push(`.gitmodules: missing entry for ${config.path}`);
    return errors;
  }
  if (entry.path !== config.path) errors.push(`.gitmodules: path must be ${config.path}`);
  if (entry.url !== config.url) errors.push(`.gitmodules: url '${entry.url}' differs from ${config.url}`);
  if (entry.shallow !== "true") errors.push(".gitmodules: shallow = true is required");
  return errors;
}

function parseIndexLines(lsFilesOutput) {
  const entries = [];
  for (const raw of lsFilesOutput.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const m = /^(\d+)\s+([0-9a-f]+)\s+\d+\t(.+)$/.exec(line);
    if (!m) continue;
    entries.push({ mode: m[1], sha: m[2], file: m[3] });
  }
  return entries;
}

export function parseGitlink(lsFilesOutput) {
  return parseIndexLines(lsFilesOutput)[0] ?? null;
}

export function checkGitlink(lsFilesOutput, config) {
  const links = parseIndexLines(lsFilesOutput);
  if (links.length === 0) return [`gitlink ${config.path} is not recorded in the index`];
  const link = links.find((entry) => entry.file === config.path);
  if (!link) return [`gitlink ${config.path} is not recorded in the index`];
  if (link.mode !== GITLINK_MODE) return [`${config.path} must be a gitlink (mode ${GITLINK_MODE}), found ${link.mode}`];
  if (link.sha !== config.commit) {
    return [`gitlink commit ${link.sha} differs from ${CONFIG_REL} commit ${config.commit}`];
  }
  return [];
}

/** Full index check: exactly one gitlink at the pinned path and no undeclared gitlinks elsewhere. */
export function checkGitlinkIndex(lsFilesOutput, config) {
  const index = parseIndexLines(lsFilesOutput);
  const errors = [];
  for (const entry of index) {
    if (entry.mode === GITLINK_MODE && entry.file !== config.path) {
      errors.push(`unexpected gitlink '${entry.file}' in the index (only ${config.path} is allowed)`);
    }
  }
  const atPath = index.filter((entry) => entry.file === config.path);
  if (atPath.length === 0) {
    errors.push(`gitlink ${config.path} is not recorded in the index`);
    return errors;
  }
  for (const link of atPath) {
    if (link.mode !== GITLINK_MODE) errors.push(`${config.path} must be a gitlink (mode ${GITLINK_MODE}), found ${link.mode}`);
    else if (link.sha !== config.commit) errors.push(`gitlink commit ${link.sha} differs from ${CONFIG_REL} commit ${config.commit}`);
  }
  return errors;
}

export function cargoVersion(text) {
  const pkg = /\[package\]([\s\S]*?)(?:\n\[|$)/.exec(text);
  const m = pkg ? /^version\s*=\s*"([^"]+)"/m.exec(pkg[1]) : null;
  return m ? m[1] : null;
}

const SHELL_RHWP_RE = /^(rhwp\s*=\s*\{[^}\n]*\bversion\s*=\s*")([^"\n]+)(")/m;
const LOCK_RHWP_RE = /(\[\[package\]\]\r?\nname = "rhwp"\r?\nversion = ")([^"\n]+)(")/;
const PATCH_RHWP_RE = /^rhwp\s*=\s*\{[^}\n]*\bpath\s*=\s*"([^"\n]+)"/m;

/** Version the desktop shell's manifest requires of rhwp, or null when it has no such line. */
export function shellRhwpVersion(manifestText) {
  return SHELL_RHWP_RE.exec(manifestText)?.[2] ?? null;
}

/** `manifestText` with the shell's rhwp requirement set to `version` (null if there is none). */
export function withShellRhwpVersion(manifestText, version) {
  return SHELL_RHWP_RE.test(manifestText) ? manifestText.replace(SHELL_RHWP_RE, `$1${version}$3`) : null;
}

/** Version of the `rhwp` package recorded in Cargo.lock, or null when there is no such entry. */
export function lockRhwpVersion(lockText) {
  return LOCK_RHWP_RE.exec(lockText)?.[2] ?? null;
}

/** `lockText` with the `rhwp` package's version set to `version` (null if there is no entry). */
export function withLockRhwpVersion(lockText, version) {
  return LOCK_RHWP_RE.test(lockText) ? lockText.replace(LOCK_RHWP_RE, `$1${version}$3`) : null;
}

/** Path the workspace `[patch.crates-io]` gives rhwp, or null when it has no such entry. */
export function patchedRhwpPath(rootManifestText) {
  const section = /^\[patch\.crates-io\]\r?\n((?:(?!\[)[^\n]*\n)*(?:(?!\[)[^\n]+)?)/m.exec(rootManifestText);
  return section ? (PATCH_RHWP_RE.exec(section[1])?.[1] ?? null) : null;
}

/** When the shell declares a Rust rhwp dependency or the workspace patches it, both must match the pin.
 *  After PD-956 the Rust crates use hwp2x and neither manifest references rhwp (only the Studio WASM pin remains). */
export function checkShellDeclaration(root, config) {
  const errors = [];
  const shell = readIfExists(path.join(root, SHELL_MANIFEST_REL));
  const declared = shell === null ? null : shellRhwpVersion(shell);
  const manifest = readIfExists(path.join(root, ROOT_MANIFEST_REL));
  const patched = manifest === null ? null : patchedRhwpPath(manifest);
  if (declared === null && patched === null) {
    return errors;
  }
  if (declared === null) errors.push(`${SHELL_MANIFEST_REL}: no rhwp dependency with a version`);
  else if (declared !== config.version) {
    errors.push(
      `${SHELL_MANIFEST_REL}: rhwp version "${declared}" differs from ${CONFIG_REL} version "${config.version}" `
        + `(the [patch.crates-io] entry would not apply; run scripts/update-rhwp.mjs or set the version)`,
    );
  }
  if (patched !== config.path) {
    errors.push(`${ROOT_MANIFEST_REL}: [patch.crates-io] rhwp must have path "${config.path}" (found ${patched === null ? "none" : `"${patched}"`})`);
  }
  return errors;
}

function readIfExists(file) {
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
}

export function checkSubmoduleDirectory(root, config) {
  const dir = path.join(root, config.path);
  let stat;
  try {
    stat = fs.lstatSync(dir);
  } catch (err) {
    if (err?.code === "ENOENT") return [];
    return [`${config.path} cannot be inspected: ${err.message}`];
  }
  if (stat.isSymbolicLink()) return [`${config.path} must be a directory, not a symbolic link`];
  if (!stat.isDirectory()) return [`${config.path} must be a directory`];
  if (fs.existsSync(path.join(dir, ".git"))) return [];
  const entries = fs.readdirSync(dir);
  if (entries.length > 0) {
    return [`${config.path} exists without a git checkout and is not empty (${entries.slice(0, 5).join(", ")})`];
  }
  return [];
}

export function checkWorktree(root, config, patches = loadRhwpPatches(root)) {
  const dir = path.join(root, config.path);
  const layout = checkSubmoduleDirectory(root, config);
  if (layout.length > 0) return layout;
  if (!fs.existsSync(path.join(dir, ".git"))) return [];
  const errors = [];
  try {
    const head = git(dir, ["rev-parse", "HEAD"]).trim();
    if (head !== config.commit) errors.push(`${config.path} HEAD ${head} differs from pinned ${config.commit}`);
    const porcelain = git(dir, ["status", "--porcelain", "--ignored=no"]).trim();
    // The recorded local patches (config/rhwp-local-patches.json, PD-403) are the only modification allowed.
    const modified = checkPatchedTree(dir, patches, porcelain ? porcelain.split("\n") : []);
    if (modified.length > 0) {
      errors.push(`${config.path} work tree is modified (upstream stays read-only except for the recorded local patches):\n${modified.slice(0, 10).join("\n")}`);
    }
    const remote = git(dir, ["config", "--get", "remote.origin.url"]).trim();
    if (remote !== config.url) errors.push(`${config.path} origin '${remote}' differs from ${config.url}`);
  } catch (err) {
    errors.push(`${config.path} work tree cannot be inspected: ${String(err.stderr || err.message).trim()}`);
  }
  const cargo = readIfExists(path.join(dir, "Cargo.toml"));
  if (cargo !== null && cargoVersion(cargo) !== config.version) {
    errors.push(`${config.path}/Cargo.toml version ${cargoVersion(cargo)} differs from ${CONFIG_REL} version ${config.version}`);
  }
  const toolchain = readIfExists(path.join(dir, "rust-toolchain.toml"));
  const channel = toolchain ? /channel\s*=\s*"([^"]+)"/.exec(toolchain) : null;
  if (toolchain !== null && channel?.[1] !== config.rustToolchain) {
    errors.push(`${config.path}/rust-toolchain.toml channel ${channel?.[1]} differs from ${CONFIG_REL} rustToolchain ${config.rustToolchain}`);
  }
  return errors;
}

/** Arguments and sparse patterns used by scripts/checkout-rhwp.mjs. */
export function sparseCheckoutPlan(config) {
  return {
    submoduleArgs: ["--depth", "1", "--filter=blob:none"],
    sparse: [...config.sparse],
  };
}

/** `skipVendor` is for scripts/update-rhwp.mjs only: the vendored WASM is refreshed after a pin change. */
export function verifyUpstream(root, { skipVendor = false } = {}) {
  let config;
  try {
    config = readConfig(root);
  } catch (err) {
    return [`${CONFIG_REL} cannot be read: ${err.message}`];
  }
  const errors = checkConfig(config);
  if (errors.length > 0) return errors;
  const modules = readIfExists(path.join(root, ".gitmodules"));
  if (modules === null) errors.push(".gitmodules is missing");
  else errors.push(...checkGitmodules(modules, config));
  try {
    errors.push(...checkGitlinkIndex(git(root, ["ls-files", "-s"]), config));
  } catch (err) {
    errors.push(`git ls-files failed: ${String(err.stderr || err.message).trim()}`);
  }
  let patches = null;
  try {
    patches = loadRhwpPatches(root);
    errors.push(...checkRhwpPatchRecord(root, patches));
    errors.push(...checkRhwpPatchDirCoverage(root, patches));
  } catch (err) {
    errors.push(`${RHWP_PATCHES_REL} cannot be read: ${err.message}`);
  }
  errors.push(...checkWorktree(root, config, patches ?? new Map()));
  errors.push(...checkShellDeclaration(root, config));
  if (!skipVendor) errors.push(...checkVendorCore(root, config));
  return errors;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const errors = verifyUpstream(process.cwd());
  if (errors.length > 0) {
    console.error("rhwp upstream verification failed:");
    for (const e of errors) console.error(`  - ${e}`);
    process.exit(1);
  }
  const cfg = readConfig(process.cwd());
  const checked = fs.existsSync(path.join(process.cwd(), cfg.path, ".git")) ? "work tree checked out" : "no checkout";
  console.log(`rhwp upstream verified (${cfg.version} @ ${cfg.commit.slice(0, 8)}, ${checked}).`);
}
