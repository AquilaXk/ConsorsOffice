#!/usr/bin/env node
/**
 * Commit message guard for pull requests: the commit messages in `base..head` and the PR title
 * (the default squash-merge subject) must not carry prohibited tool names, external brand names or
 * attribution trailers (the same list as the repository hygiene guard), and their subjects must
 * follow Conventional Commits 1.0.0 with an English imperative subject. Squash merges copy commit
 * messages into main, so this stops them before they land. The PR body is not checked: it never
 * reaches the repository history, and the hosting integration may append its own footer to it.
 *
 * Transitional allowance: existing `[Feat]`/`[Fix]`/`[Test]`/`[Chore]`/`[Docs]`/`[Refactor]`/
 * `[Perf]`/`[Data]` Korean subjects remain accepted so in-flight branches do not break while the
 * repository migrates. Git-generated merge subjects (`Merge ...`) are skipped because they are
 * not authored subjects and do not survive squash merges.
 *
 * Usage: node scripts/check-commit-messages.mjs <base-sha> <head-sha>
 * The PR title is read from PR_TITLE when set.
 */

import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { PROHIBITED_PATTERNS } from "./prohibited-terms.mjs";

const RECORD_SEPARATOR = "\u001e";
const SHA = /^[0-9a-f]{7,40}$/;
export const TYPES = new Set(["feat", "fix", "docs", "style", "refactor", "perf", "test", "build", "ci", "chore", "revert"]);
export const LEGACY_TYPES = ["Feat", "Fix", "Test", "Chore", "Docs", "Refactor", "Perf", "Data"];
const SCOPE = /^[a-z0-9][a-z0-9._/-]*$/;
const HEADER = /^([A-Za-z]+)(?:\(([^()]*)\))?(!)?: (\S.*)$/;
const LEGACY = new RegExp(`^\\[(?:${LEGACY_TYPES.join("|")})\\] \\S`);
const MERGE = /^Merge /;

/** Problems in one labelled text: one entry per prohibited pattern found. */
export function findProhibited(label, text) {
  return PROHIBITED_PATTERNS.filter((pattern) => pattern.test(text)).map(
    (pattern) => `${label}: prohibited content (${pattern.source.length} chars)`
  );
}

/** Problems in the first line of a message against the Conventional Commits subject rules. */
export function findSubject(label, message) {
  const subjectLine = message.split(/\r?\n/, 1)[0];
  // Transitional allowance for legacy bracketed Korean subjects on in-flight branches.
  if (LEGACY.test(subjectLine)) return [];
  // Git-generated merge subjects are not authored and do not reach main after squash merges.
  if (MERGE.test(subjectLine)) return [];

  const match = HEADER.exec(subjectLine);
  if (!match) return [`${label}: subject must match "type(scope): subject" (Conventional Commits)`];

  const [, type, scope, , subject] = match;
  const problems = [];
  if (!TYPES.has(type)) {
    const reason = TYPES.has(type.toLowerCase())
      ? `type "${type}" must be lowercase`
      : `unknown type "${type}"`;
    problems.push(`${label}: ${reason}`);
  }
  if (scope !== undefined && !SCOPE.test(scope)) {
    problems.push(`${label}: scope "${scope}" must be lowercase module/area`);
  }
  if (!/^[a-z]/.test(subject)) {
    problems.push(`${label}: subject must start with a lowercase English letter`);
  }
  if (/[^\x20-\x7e]/.test(subject)) {
    problems.push(`${label}: subject must be English ASCII`);
  }
  if (subject.endsWith(".")) {
    problems.push(`${label}: subject must not end with a period`);
  }
  if (subject.length > 72) {
    problems.push(`${label}: subject is ${subject.length} chars (max 72)`);
  }
  return problems;
}

/** Commit messages of `base..head`, newest first, as `{ sha, message }`. */
export function commitMessages(base, head, run = execFileSync) {
  if (!SHA.test(base) || !SHA.test(head)) throw new Error("base and head must be commit SHAs");
  const out = run("git", ["log", `--format=%H%n%B${RECORD_SEPARATOR}`, `${base}..${head}`], { encoding: "utf8" });
  return out
    .split(RECORD_SEPARATOR)
    .map((record) => record.trim())
    .filter(Boolean)
    .map((record) => {
      const newline = record.indexOf("\n");
      return newline < 0 ? { sha: record, message: "" } : { sha: record.slice(0, newline), message: record.slice(newline + 1) };
    });
}

export function checkPullRequest({ commits, title = "" }) {
  const problems = commits.flatMap(({ sha, message }) => {
    const label = `commit ${sha.slice(0, 8)}`;
    return [...findProhibited(label, message), ...findSubject(label, message)];
  });
  if (title) problems.push(...findProhibited("PR title", title), ...findSubject("PR title", title));
  return problems;
}

function main() {
  const [base, head] = process.argv.slice(2);
  const problems = checkPullRequest({
    commits: commitMessages(base, head),
    title: process.env.PR_TITLE ?? "",
  });
  if (problems.length > 0) {
    console.error(`Commit message guard failed:\n  - ${problems.join("\n  - ")}`);
    process.exit(1);
  }
  console.log("Commit message guard passed.");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
