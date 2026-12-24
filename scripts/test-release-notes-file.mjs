import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  ENGLISH_MACOS_LINE,
  KOREAN_MACOS_LINE,
  validateReleaseNotes,
  validateReleaseNotesFile,
} from "./release-notes.mjs";
import { workspaceVersion } from "./release-assets.mjs";
import { readText } from "./test-support/read-text.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const workflow = readText(path.join(ROOT, ".github/workflows/release.yml"));
const script = path.join(ROOT, "scripts/release-notes.mjs");
const validNotes = `## 변경 사항\n\n- 기능\n\n${KOREAN_MACOS_LINE}\n\n## Changes\n\n- Feature\n\n${ENGLISH_MACOS_LINE}\n`;

const read = (rel) => readText(path.join(ROOT, rel));

const MAC_KO = "Mac은 Apple Silicon(M1 이후)이면 ConsorsOffice-macos-arm64.dmg, Intel이면 ConsorsOffice-macos-x64.dmg를 받습니다.";
const MAC_EN = "On a Mac, download ConsorsOffice-macos-arm64.dmg for Apple Silicon (M1 and later) or ConsorsOffice-macos-x64.dmg for Intel.";
const FIRST_NOTES_WITH_MAC_LINE = "0.2.3";
const UNRELEASED_HEADING = /^미발행 \(Unreleased\)$/;
const DATED_HEADING = /^(\d{4}-\d{2}-\d{2})(?: \(v([^)]+)\))?$/;
const SEMVER = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

function compareStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function parseVersion(value) {
  const match = SEMVER.exec(value);
  assert.ok(match, `expected semantic version, got '${value}'`);
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]), prerelease: match[4] ?? null };
}

function compareVersions(a, b) {
  const left = parseVersion(a);
  const right = parseVersion(b);
  for (const key of ["major", "minor", "patch"]) {
    if (left[key] !== right[key]) return left[key] < right[key] ? -1 : 1;
  }
  if (left.prerelease === right.prerelease) return 0;
  if (left.prerelease === null) return 1;
  if (right.prerelease === null) return -1;
  if (left.prerelease < right.prerelease) return -1;
  return left.prerelease > right.prerelease ? 1 : 0;
}

function isValidDate(text) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!match) return false;
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1) return false;
  return day <= new Date(Date.UTC(Number(match[1]), month, 0)).getUTCDate();
}

function parseChangelog(markdown, label = "CHANGELOG.md") {
  const lines = markdown.split("\n");
  assert.equal(lines[0], "# 변경 내역", `${label}: first line is the changelog title`);

  const headings = [];
  for (let index = 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.startsWith("## ")) {
      headings.push({ line: index + 1, text: line.slice(3).trim() });
    } else if (/^#{1,6} /.test(line)) {
      assert.fail(`${label}:${index + 1}: unexpected heading '${line}'`);
    }
  }
  assert.ok(headings.length > 0, `${label}: has dated sections`);

  const sections = headings.map((heading, index) => {
    const end = index + 1 < headings.length ? headings[index + 1].line - 1 : lines.length;
    const body = lines.slice(heading.line, end).join("\n");
    let kind;
    let date = null;
    let version = null;
    if (UNRELEASED_HEADING.test(heading.text)) {
      kind = "unreleased";
    } else {
      const match = DATED_HEADING.exec(heading.text);
      assert.ok(match, `${label}:${heading.line}: heading must be 'YYYY-MM-DD (vX.Y.Z)' or '미발행 (Unreleased)'`);
      date = match[1];
      assert.ok(isValidDate(date), `${label}:${heading.line}: invalid date '${date}'`);
      if (match[2] === undefined) {
        kind = "date";
      } else {
        parseVersion(match[2]);
        kind = "version";
        version = match[2];
      }
    }
    assert.ok(body.trim() !== "", `${label}:${heading.line}: section is not empty`);
    assert.match(body, /^\s*- /m, `${label}:${heading.line}: section has a list item`);
    return { line: heading.line, heading: heading.text, kind, date, version, body };
  });

  let unreleased = 0;
  let previousDate = null;
  let previousVersion = null;
  const versions = new Set();
  const unversionedDates = new Set();
  for (const [index, section] of sections.entries()) {
    if (section.kind === "unreleased") {
      unreleased += 1;
      assert.equal(unreleased, 1, `${label}:${section.line}: only one unreleased section`);
      assert.equal(index, 0, `${label}:${section.line}: unreleased section must be first`);
      continue;
    }
    if (previousDate !== null) {
      assert.ok(section.date <= previousDate, `${label}:${section.line}: dates must be newest first`);
    }
    previousDate = section.date;
    if (section.version) {
      assert.ok(!versions.has(section.version), `${label}:${section.line}: duplicate version v${section.version}`);
      versions.add(section.version);
      if (previousVersion !== null) {
        assert.ok(
          compareVersions(section.version, previousVersion) < 0,
          `${label}:${section.line}: versions must be newest first (v${section.version} after v${previousVersion})`,
        );
      }
      previousVersion = section.version;
    } else {
      assert.ok(!unversionedDates.has(section.date), `${label}:${section.line}: duplicate unversioned date ${section.date}`);
      unversionedDates.add(section.date);
    }
  }
  return sections;
}

function readReleaseNotes() {
  const dir = path.join(ROOT, "docs/releases");
  const names = fs.readdirSync(dir).filter((name) => name.endsWith(".md")).sort(compareStrings);
  const notes = new Map();
  for (const name of names) {
    const match = /^v(.+)\.md$/.exec(name);
    assert.ok(match, `docs/releases/${name}: file name must be v<version>.md`);
    const version = match[1];
    parseVersion(version);
    const rel = `docs/releases/${name}`;
    const text = read(rel);
    const lines = text.split("\n");
    const headings = lines.filter((line) => /^#{1,6} /.test(line));
    assert.deepEqual(headings, ["## 변경 사항", "## Changes"], `${rel}: must have only the Korean and English note headings`);
    const koStart = lines.indexOf("## 변경 사항");
    const enStart = lines.indexOf("## Changes");
    const koBody = lines.slice(koStart + 1, enStart).join("\n").trim();
    const enBody = lines.slice(enStart + 1).join("\n").trim();
    assert.match(koBody, /^- .+/m, `${rel}: Korean notes have a list item`);
    assert.match(enBody, /^- .+/m, `${rel}: English notes have a list item`);
    assert.doesNotMatch(`${koBody}\n${enBody}`, /\bPD-\d+/, `${rel}: release notes do not carry PD numbers`);
    assert.doesNotMatch(`${koBody}\n${enBody}`, /(?:^|\s)#\d+\b/, `${rel}: release notes do not carry issue or PR numbers`);
    if (compareVersions(version, FIRST_NOTES_WITH_MAC_LINE) >= 0) {
      assert.ok(koBody.endsWith(MAC_KO), `${rel}: Korean notes end with the macOS download line`);
      assert.ok(enBody.endsWith(MAC_EN), `${rel}: English notes end with the macOS download line`);
    }
    notes.set(version, { rel, text, koBody, enBody });
  }
  return notes;
}


test("the release workflow prefers docs/releases/v<version>.md over generated notes", () => {
  assert.match(workflow, /NOTES_FILE="docs\/releases\/v\$\{VERSION\}\.md"/);
  assert.match(workflow, /--notes-file "\$NOTES_FILE"/);
  assert.match(workflow, /FLAGS\+=\(--generate-notes\)/);
  assert.doesNotMatch(workflow, /--title "ConsorsOffice v\$\{VERSION\}"[^\n]*--generate-notes/);
});

test("a rerun on a draft re-applies the notes file and a published release keeps its body", () => {
  const draftEdit = workflow.match(/EDIT_FLAGS=\([^\n]*\n[\s\S]*?gh_logged release edit "\$TAG" "\$\{EDIT_FLAGS\[@\]\}"/);
  assert.ok(draftEdit, "draft rerun builds its edit flags");
  assert.match(draftEdit[0], /--notes-file "\$NOTES_FILE"/);
  assert.doesNotMatch(workflow, /gh release edit "\$TAG"[^\n]*--draft=false[^\n]*--notes/);
});

test("a tag that does not match the workspace version fails before the notes check", () => {
  const compare = workflow.match(/if \[ "\$TAG_VERSION" != "\$CARGO_VERSION" \]; then[\s\S]*?fi/);
  assert.ok(compare, "prepare compares the tag version with the Cargo workspace version");
  assert.match(compare[0], /exit 1/);
  assert.ok(
    workflow.indexOf("Compare the tag version with the workspace package version") <
      workflow.indexOf("Validate the hand-written release notes file"),
  );
});

test("the workflow validates a present notes file in prepare before building and keeps generated notes as fallback", () => {
  const guard = workflow.match(
    /NOTES_FILE="docs\/releases\/v\$\{VERSION\}\.md"\n\s+if \[ -f "\$NOTES_FILE" \]; then\n\s+node scripts\/release-notes\.mjs "\$NOTES_FILE" "\$VERSION"\n\s+fi/,
  );
  assert.ok(guard, "prepare validates the notes file only when it exists");
  const validateAt = workflow.indexOf("Validate the hand-written release notes file");
  const buildAt = workflow.indexOf("\n  release-macos:");
  assert.ok(validateAt > 0 && buildAt > validateAt, "notes validation runs in prepare before the build jobs");
});

test("empty, section-less or asset-line-less notes files fail validation", () => {
  assert.throws(() => validateReleaseNotes(""), /release notes is empty/);
  assert.throws(() => validateReleaseNotes(" \n\t\n"), /release notes is empty/);
  assert.throws(
    () => validateReleaseNotes(validNotes.replace("## Changes", "## Other")),
    /missing the ## Changes section/,
  );
  assert.throws(
    () => validateReleaseNotes(`## 변경 사항\n\n## Changes\n\n- Feature\n\n${ENGLISH_MACOS_LINE}\n`),
    /empty ## 변경 사항 section/,
  );
  assert.throws(
    () => validateReleaseNotes(validNotes.replace(`${KOREAN_MACOS_LINE}\n`, "")),
    /missing the Korean macOS asset line/,
  );
  assert.throws(
    () => validateReleaseNotes(validNotes.replace(KOREAN_MACOS_LINE, "Mac은 ConsorsOffice-macos-arm64.dmg만 받습니다.")),
    /missing the Korean macOS asset line/,
  );
  assert.throws(
    () => validateReleaseNotes(validNotes.replace(ENGLISH_MACOS_LINE, "")),
    /missing the English macOS asset line/,
  );
  assert.doesNotThrow(() => validateReleaseNotes(validNotes));
});

test("the current release notes file passes the contract and the version pins its file name", () => {
  const version = workspaceVersion(path.join(ROOT, "Cargo.toml"));
  const notesPath = path.join(ROOT, "docs", "releases", `v${version}.md`);
  assert.deepEqual(validateReleaseNotesFile(notesPath, { version }), {
    headings: ["## 변경 사항", "## Changes"],
    assets: ["ConsorsOffice-macos-arm64.dmg", "ConsorsOffice-macos-x64.dmg"],
  });
  assert.throws(
    () => validateReleaseNotesFile(notesPath, { version: "9.9.9" }),
    /does not match release version 9\.9\.9/,
  );
});

test("the validation CLI exits non-zero on an empty notes file and zero on a valid one", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "release-notes-"));
  try {
    const notes = path.join(dir, "v1.2.3.md");
    fs.writeFileSync(notes, "");
    const failed = spawnSync(process.execPath, [script, notes, "1.2.3"], { encoding: "utf8" });
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, /::error::.* is empty/);

    fs.writeFileSync(notes, validNotes);
    const passed = spawnSync(process.execPath, [script, notes, "1.2.3"], { encoding: "utf8" });
    assert.equal(passed.status, 0);
    assert.match(passed.stdout, /verified /);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("CHANGELOG.md keeps unique, newest-first sections with valid dates and an optional leading unreleased section", () => {
  const sections = parseChangelog(read("CHANGELOG.md"));
  const versioned = sections.filter((section) => section.version);
  assert.ok(versioned.length > 0, "CHANGELOG.md has at least one versioned section");
  const current = workspaceVersion(path.join(ROOT, "Cargo.toml"));
  assert.equal(versioned[0].version, current, "the newest CHANGELOG version matches the Cargo workspace version");
  assert.equal(versioned.filter((section) => section.version === current).length, 1, "the workspace version appears once");
});

test("the changelog parser rejects bad dates, duplicate versions, and misplaced unreleased sections", () => {
  assert.throws(
    () => parseChangelog("# 변경 내역\n\n## 2026-02-30 (v0.1.0)\n\n- item\n", "sample"),
    /invalid date/,
  );
  assert.throws(
    () => parseChangelog("# 변경 내역\n\n## 2026-01-02 (v0.2.0)\n\n- a\n\n## 2026-01-01 (v0.2.0)\n\n- b\n", "sample"),
    /duplicate version/,
  );
  assert.throws(
    () => parseChangelog("# 변경 내역\n\n## 2026-01-02 (v0.2.0)\n\n- a\n\n## 미발행 \(Unreleased\)\n\n- b\n", "sample"),
    /unreleased section must be first/,
  );
});

test("tracked package manifests match their lockfiles and Cargo.toml stays the app version source", () => {
  const version = workspaceVersion(path.join(ROOT, "Cargo.toml"));
  const rootPackage = path.join(ROOT, "package.json");
  assert.ok(
    !fs.existsSync(rootPackage) || JSON.parse(read("package.json")).version === version,
    "a root package.json must not carry a different app version",
  );
  for (const [manifestRel, lockRel] of [
    ["docs-site/package.json", "docs-site/package-lock.json"],
    ["apps/hwp-studio/package.json", "apps/hwp-studio/package-lock.json"],
    ["scripts/tauri-cli/package.json", "scripts/tauri-cli/package-lock.json"],
  ]) {
    const manifest = JSON.parse(read(manifestRel));
    const lock = JSON.parse(read(lockRel));
    assert.equal(manifest.private, true, `${manifestRel} is private build tooling`);
    parseVersion(manifest.version);
    assert.equal(lock.name, manifest.name, `${lockRel} package name matches`);
    assert.equal(lock.version, manifest.version, `${lockRel} root version matches`);
    assert.equal(lock.packages?.[""]?.name, manifest.name, `${lockRel} root entry name matches`);
    assert.equal(lock.packages?.[""]?.version, manifest.version, `${lockRel} root entry version matches`);
  }
  const vendor = JSON.parse(read("vendor/rhwp-core/package.json"));
  const upstream = JSON.parse(read("config/rhwp-upstream.json"));
  assert.equal(vendor.version, upstream.version, "vendored package version matches the pinned upstream version");
});

test("hand-written release notes exist for every versioned CHANGELOG section and follow the two-language contract", () => {
  const sections = parseChangelog(read("CHANGELOG.md"));
  const versions = sections.filter((section) => section.version).map((section) => section.version);
  const notes = readReleaseNotes();
  assert.deepEqual(
    [...notes.keys()].map((version) => `v${version}`).sort(compareStrings),
    versions.map((version) => `v${version}`).sort(compareStrings),
    "docs/releases has exactly one v<version>.md per versioned CHANGELOG section",
  );
  const current = workspaceVersion(path.join(ROOT, "Cargo.toml"));
  assert.ok(notes.has(current), `docs/releases/v${current}.md exists for the Cargo workspace version`);
  const development = read("docs/DEVELOPMENT.md");
  assert.ok(development.includes(MAC_KO), "DEVELOPMENT.md documents the Korean macOS download line");
  assert.ok(development.includes(MAC_EN), "DEVELOPMENT.md documents the English macOS download line");
});

test("the current CHANGELOG section and release notes agree with the pinned rhwp version and transition count", () => {
  const current = workspaceVersion(path.join(ROOT, "Cargo.toml"));
  const section = parseChangelog(read("CHANGELOG.md")).find((item) => item.version === current);
  const notes = readReleaseNotes().get(current);
  assert.ok(section && notes, `current release v${current} has both a CHANGELOG section and a notes file`);
  const pinned = JSON.parse(read("config/rhwp-upstream.json")).version;
  for (const [label, text] of [["CHANGELOG.md", section.body], [notes.rel, notes.text]]) {
    for (const match of text.matchAll(/rhwp\s+(\d+\.\d+\.\d+)/g)) {
      assert.equal(match[1], pinned, `${label} pins rhwp ${pinned}`);
    }
  }
  const koreanCounts = [section.body, notes.text].map((text) => [...text.matchAll(/전환\s+(\d+)종/g)].map((match) => match[1]));
  if (koreanCounts[1].length > 0) {
    assert.deepEqual(koreanCounts[0], koreanCounts[1], "CHANGELOG.md and release notes state the same transition count");
  }
});
