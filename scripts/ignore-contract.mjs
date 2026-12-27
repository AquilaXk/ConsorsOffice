import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isSemgrepIgnored, parseSemgrepIgnore } from "./check-security-local.mjs";
import { resolveGitExecutable } from "./verify-rhwp-upstream.mjs";

// Local-only filenames and directories that must never be tracked by Git (Base64 encoded).
// Kept encoded so this shared guard module does not repeat the local-only names it rejects.
export const FORBIDDEN_GIT_PATH_B64 = [
  "QUdFTlRTLm1k",
  "Q0xBVURFLm1k",
  "R0VNSU5JLm1k",
  "Q1VSU09SLm1k",
  "Q09QSUxPVC5tZA==",
  "VE9ETy5tZA==",
  "LmFnZW50cy8=",
  "LmNsYXVkZS8=",
  "LmNvZGV4Lw==",
  "LmdlbWluaS8=",
  "ZG9jcy9hZ2VudC8=",
];

const decode = (b64) => Buffer.from(b64, "base64").toString("utf8");

export const FORBIDDEN_GIT_PATHS = FORBIDDEN_GIT_PATH_B64.map(decode);

export const GITIGNORE_FILES = [".gitignore", "docs-site/.gitignore", "fuzz/.gitignore"];
export const SEMGREP_IGNORE_FILE = ".semgrepignore";

const EXTRA_LOCAL_ONLY_PATHS = [".scratch/", ".worktrees/", ".idea/"];

export const LOCAL_ONLY_PROBES = [
  ...FORBIDDEN_GIT_PATHS.flatMap((entry) =>
    entry.endsWith("/")
      ? [`${entry}probe.txt`, `nested/${entry}probe.txt`]
      : [entry, `nested/${entry}`],
  ),
  ...EXTRA_LOCAL_ONLY_PATHS.map((entry) => `${entry}probe.txt`),
  "notes.local.md",
];

export const SECRET_PROBES = [
  ".env",
  ".env.local",
  ".env.production",
  "certificate.p12",
  "AuthKey_ABC123.p8",
  "private.pem",
  "tls.key",
  "cert.pfx",
  "profile.mobileprovision",
  "profile.provisionprofile",
];

export const SECRET_EXCEPTION_PROBES = [".env.example"];

export const BUILD_OUTPUT_PROBES = [
  "target/debug/probe",
  "target-193/debug/probe",
  "crates/consorsoffice-app/target/debug/probe",
  "build/probe",
  "dist/probe",
  "docs-site/dist/probe",
  "release-build/probe",
  "ConsorsOffice.app/Contents/probe",
  "ConsorsOffice.dmg",
  "ConsorsOffice.pkg",
  "crates/consorsoffice-desktop/gen/probe",
  "crates/consorsoffice-desktop/permissions/probe",
  "crates/consorsoffice-app/ui/hwp-studio/probe",
  "coverage/probe",
  "apps/hwp-studio/node_modules/probe",
  "scripts/tauri-cli/node_modules/probe",
  "docs-site/node_modules/probe",
  "apps/quicklook/rust/target/probe",
  "docs-site/.astro/probe",
  "fuzz/corpus/probe",
  "fuzz/artifacts/probe",
  "fuzz/target/probe",
  "fuzz/coverage/probe",
];

export const SEMGREP_IGNORED_PROBES = [
  ...BUILD_OUTPUT_PROBES,
  ...["test", "tests", "testsuite"].map((dir) => `${dir}/unit/probe.js`),
  "probe_test.go",
  "node_modules/pkg/probe.js",
  ["vendor", "pkg", "probe.js"].join("/"),
  "probe.min.js",
  "probe.min.css",
  ".git/probe",
  ".svn/probe",
  ".hg/probe",
  "_darcs/probe",
  "CVS/probe",
  ".env/probe",
  ".tox/probe",
  ".npm/probe",
  ".yarn/probe",
  ".venv/probe",
  "_opam/probe",
  "_build/probe",
  "_cargo/probe",
  "third_party/rhwp/src/lib.rs",
  "crates/consorsoffice-app/ui/hwp-studio/index.js",
  ["fixtures", "sample.json"].join("/"),
  "crates/consorsoffice-formats/tests/fixtures/sample.docx",
  ".scratch/probe.js",
  ".worktrees/other/probe.js",
  "tmp/probe.js",
];

export const SEMGREP_SCANNED_PROBES = [
  "scripts/check-security-local.mjs",
  "apps/hwp-studio/vite.config.ts",
  "crates/consorsoffice-app/ui/app.js",
  "crates/consorsoffice-formats/src/lib.rs",
  "docs/DEVELOPMENT.md",
];

function hasUnbalancedBracket(pattern) {
  let open = false;
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === "\\") {
      i += 1;
      continue;
    }
    if (ch === "[") {
      if (open) return true;
      open = true;
    } else if (ch === "]") {
      if (!open) return true;
      open = false;
    }
  }
  return open;
}

function commonLineProblems(raw, lineNumber, errors) {
  if (raw.includes("\0")) errors.push(`line ${lineNumber}: NUL byte`);
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith("#")) return null;
  if (raw !== trimmed) errors.push(`line ${lineNumber}: leading or trailing whitespace`);
  let pattern = trimmed;
  if (pattern.startsWith("!")) {
    pattern = pattern.slice(1);
    if (!pattern) errors.push(`line ${lineNumber}: empty negation`);
  }
  if (!pattern || pattern === "/") {
    errors.push(`line ${lineNumber}: empty pattern`);
    return null;
  }
  if (/(?:^|[^\\])\\$/.test(pattern)) errors.push(`line ${lineNumber}: dangling escape`);
  if (hasUnbalancedBracket(pattern)) errors.push(`line ${lineNumber}: unbalanced character class`);
  return pattern;
}

/** Problems in a `.gitignore` file's pattern syntax. */
export function validateGitignoreSyntax(content) {
  const errors = [];
  const seen = new Set();
  const lines = String(content ?? "").split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const pattern = commonLineProblems(lines[index], index + 1, errors);
    if (pattern === null) continue;
    if (seen.has(pattern)) errors.push(`line ${index + 1}: duplicate pattern '${pattern}'`);
    seen.add(pattern);
  }
  return errors;
}

/** Problems in a `.semgrepignore` file's pattern syntax. */
export function validateSemgrepIgnoreSyntax(content) {
  const errors = [];
  const seen = new Set();
  const lines = String(content ?? "").split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index];
    const pattern = commonLineProblems(raw, index + 1, errors);
    if (pattern === null) continue;
    if (seen.has(pattern)) errors.push(`line ${index + 1}: duplicate pattern '${pattern}'`);
    seen.add(pattern);
    if (pattern.startsWith(":")) errors.push(`line ${index + 1}: unsupported directive`);
    if (/[\[\]]/.test(pattern.replace(/\\./g, ""))) {
      errors.push(`line ${index + 1}: character ranges are not supported`);
    }
    if (parseSemgrepIgnore(raw).length !== 1) {
      errors.push(`line ${index + 1}: pattern is ignored by the ignore parser`);
    }
  }
  return errors;
}

function gitCommand(args, { cwd, input, maxBuffer = 64 * 1024 * 1024 } = {}) {
  return spawnSync(resolveGitExecutable(), args, {
    cwd,
    input,
    encoding: "utf8",
    maxBuffer,
    stdio: ["pipe", "pipe", "pipe"],
  });
}

function errorText(result) {
  if (result.error) return String(result.error.message ?? result.error);
  return String(result.stderr ?? "").trim() || `exit ${result.status}`;
}

/** Evaluates the repository `.gitignore` files in an isolated temporary repository. */
export function probeGitignorePatterns(repoRoot) {
  const missing = GITIGNORE_FILES.filter((rel) => !fs.existsSync(path.join(repoRoot, rel)));
  if (missing.length > 0) return { ignored: new Set(), error: `missing ${missing.join(", ")}` };
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "eo-ignore-contract-"));
  try {
    for (const rel of GITIGNORE_FILES) {
      const dest = path.join(temp, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(path.join(repoRoot, rel), dest);
    }
    const init = gitCommand(["-c", "core.excludesFile=/dev/null", "init", "-q"], { cwd: temp });
    if (init.status !== 0) return { ignored: new Set(), error: errorText(init) };
    const probes = [
      ...new Set([
        ...LOCAL_ONLY_PROBES,
        ...SECRET_PROBES,
        ...SECRET_EXCEPTION_PROBES,
        ...BUILD_OUTPUT_PROBES,
      ]),
    ];
    const result = gitCommand(
      ["-c", "core.excludesFile=/dev/null", "check-ignore", "--no-index", "-z", "--stdin"],
      { cwd: temp, input: probes.map((entry) => `${entry}\0`).join("") },
    );
    if (result.status !== 0 && result.status !== 1) {
      return { ignored: new Set(), error: errorText(result) };
    }
    return {
      ignored: new Set(String(result.stdout ?? "").split("\0").filter(Boolean)),
      error: null,
    };
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

/** Tracked paths that match the repository `.gitignore` rules. */
export function gitTrackedIgnoredPaths(repoRoot) {
  const result = gitCommand(
    ["-c", "core.quotepath=false", "ls-files", "-z", "--cached", "--ignored", "--exclude-standard"],
    { cwd: repoRoot },
  );
  if (result.error || result.status !== 0) return { paths: [], error: errorText(result) };
  return { paths: String(result.stdout ?? "").split("\0").filter(Boolean), error: null };
}

/** Tracked paths that match the `.semgrepignore` rules. */
export function semgrepTrackedIgnoredPaths(repoRoot, rules) {
  const result = gitCommand(["ls-files", "-z"], { cwd: repoRoot });
  if (result.error || result.status !== 0) return { paths: [], error: errorText(result) };
  const tracked = String(result.stdout ?? "").split("\0").filter(Boolean);
  return { paths: tracked.filter((rel) => isSemgrepIgnored(rel, rules)), error: null };
}

/** Whether a path may be excluded from static analysis by the repository rules. */
export function isExpectedSemgrepIgnoredPath(rel) {
  const segments = String(rel).split("/");
  return (
    segments.some((segment) => ["test", "tests", "testsuite", "fixtures", "vendor"].includes(segment)) ||
    segments[0] === "third_party" ||
    /\.min\.(?:js|css)$/.test(rel) ||
    rel.startsWith("crates/consorsoffice-app/ui/hwp-studio/") ||
    (rel.startsWith("crates/consorsoffice-app/ui/chunks/") && rel.endsWith(".bundle.js"))
  );
}

/** All ignore-contract problems for `repoRoot`; an empty list means the contract holds. */
export function checkIgnoreContract(repoRoot) {
  const errors = [];
  const gitignoreContents = new Map();
  for (const rel of GITIGNORE_FILES) {
    const full = path.join(repoRoot, rel);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
      errors.push(`missing ignore file: ${rel}`);
      continue;
    }
    const content = fs.readFileSync(full, "utf8");
    if (!content.trim()) errors.push(`empty ignore file: ${rel}`);
    for (const problem of validateGitignoreSyntax(content)) {
      errors.push(`invalid .gitignore syntax in ${rel} (${problem})`);
    }
    gitignoreContents.set(rel, content);
  }

  if (gitignoreContents.size === GITIGNORE_FILES.length) {
    const probe = probeGitignorePatterns(repoRoot);
    if (probe.error) {
      errors.push(`cannot evaluate .gitignore patterns: ${probe.error}`);
    } else {
      for (const entry of LOCAL_ONLY_PROBES) {
        if (!probe.ignored.has(entry)) errors.push(`local-only path is not ignored by .gitignore: ${entry}`);
      }
      for (const entry of SECRET_PROBES) {
        if (!probe.ignored.has(entry)) errors.push(`secret or credential path is not ignored by .gitignore: ${entry}`);
      }
      for (const entry of SECRET_EXCEPTION_PROBES) {
        if (probe.ignored.has(entry)) errors.push(`ignore exception is wrongly ignored by .gitignore: ${entry}`);
      }
      for (const entry of BUILD_OUTPUT_PROBES) {
        if (!probe.ignored.has(entry)) errors.push(`build output is not ignored by .gitignore: ${entry}`);
      }
    }
    const tracked = gitTrackedIgnoredPaths(repoRoot);
    if (tracked.error) errors.push(`cannot inspect tracked files against .gitignore: ${tracked.error}`);
    for (const rel of tracked.paths) errors.push(`tracked file matches .gitignore: ${rel}`);
  }

  const semgrepFull = path.join(repoRoot, SEMGREP_IGNORE_FILE);
  if (!fs.existsSync(semgrepFull) || !fs.statSync(semgrepFull).isFile()) {
    errors.push(`missing ignore file: ${SEMGREP_IGNORE_FILE}`);
  } else {
    const content = fs.readFileSync(semgrepFull, "utf8");
    if (!content.trim()) errors.push(`empty ignore file: ${SEMGREP_IGNORE_FILE}`);
    for (const problem of validateSemgrepIgnoreSyntax(content)) {
      errors.push(`invalid .semgrepignore syntax (${problem})`);
    }
    const rules = parseSemgrepIgnore(content);
    if (rules.length === 0) errors.push(`.semgrepignore defines no usable patterns`);
    for (const entry of SEMGREP_IGNORED_PROBES) {
      if (!isSemgrepIgnored(entry, rules)) errors.push(`path is not ignored by .semgrepignore: ${entry}`);
    }
    for (const entry of SEMGREP_SCANNED_PROBES) {
      if (isSemgrepIgnored(entry, rules)) errors.push(`source path is wrongly ignored by .semgrepignore: ${entry}`);
    }
    const tracked = semgrepTrackedIgnoredPaths(repoRoot, rules);
    if (tracked.error) errors.push(`cannot inspect tracked files against .semgrepignore: ${tracked.error}`);
    for (const rel of tracked.paths) {
      if (!isExpectedSemgrepIgnoredPath(rel)) {
        errors.push(`tracked source file is excluded by .semgrepignore: ${rel}`);
      }
    }
  }
  return errors;
}
