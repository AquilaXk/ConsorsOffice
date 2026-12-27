/**
 * Shared git executable locator for repository scripts and tests.
 * Prefers fixed admin-owned install locations over PATH so a writable PATH entry
 * cannot substitute another `git`. Set `GIT_EXECUTABLE` (absolute path) to override.
 */

import fs from "node:fs";
import path from "node:path";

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
