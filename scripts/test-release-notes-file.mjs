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
