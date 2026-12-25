#!/usr/bin/env node
/**
 * Release notes file contract (PD-274, PD-297): a hand-written notes file lives at
 * docs/releases/v<version>.md, carries both language sections (`## 변경 사항` and `## Changes`) with
 * content, and ends with the macOS architecture download line in each language so users know which
 * dmg belongs to their Mac. A present file that is empty, lacks a section or omits the macOS asset
 * line fails the release before any build; a missing file still falls back to generated notes.
 *
 * Usage:
 *   node scripts/release-notes.mjs <notes-file> [version]
 */

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const KOREAN_HEADING = "## 변경 사항";
export const ENGLISH_HEADING = "## Changes";
export const MACOS_ARM64_ASSET = "ConsorsOffice-macos-arm64.dmg";
export const MACOS_X64_ASSET = "ConsorsOffice-macos-x64.dmg";
export const KOREAN_MACOS_LINE = `Mac은 Apple Silicon(M1 이후)이면 ${MACOS_ARM64_ASSET}, Intel이면 ${MACOS_X64_ASSET}를 받습니다.`;
export const ENGLISH_MACOS_LINE = `On a Mac, download ${MACOS_ARM64_ASSET} for Apple Silicon (M1 and later) or ${MACOS_X64_ASSET} for Intel.`;

const HEADING_RE = /^#{1,6}\s/;

function sectionBody(lines, heading) {
  const start = lines.findIndex((line) => line.trim() === heading);
  if (start < 0) return null;
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (HEADING_RE.test(lines[index])) {
      end = index;
      break;
    }
  }
  return lines.slice(start + 1, end).join("\n");
}

/** Validates the text of one release notes file; throws with the first contract violation. */
export function validateReleaseNotes(text, { label = "release notes" } = {}) {
  if (typeof text !== "string" || text.trim().length === 0) {
    throw new Error(`${label} is empty`);
  }
  const lines = text.replaceAll("\r\n", "\n").split("\n");
  for (const heading of [KOREAN_HEADING, ENGLISH_HEADING]) {
    const body = sectionBody(lines, heading);
    if (body === null) throw new Error(`${label} is missing the ${heading} section`);
    if (body.trim().length === 0) throw new Error(`${label} has an empty ${heading} section`);
  }
  const requiredLines = [
    ["Korean", KOREAN_MACOS_LINE],
    ["English", ENGLISH_MACOS_LINE],
  ];
  for (const [language, required] of requiredLines) {
    if (!lines.some((line) => line.trim() === required)) {
      throw new Error(
        `${label} is missing the ${language} macOS asset line (${MACOS_ARM64_ASSET}, ${MACOS_X64_ASSET})`,
      );
    }
  }
  return { headings: [KOREAN_HEADING, ENGLISH_HEADING], assets: [MACOS_ARM64_ASSET, MACOS_X64_ASSET] };
}

/** Validates a notes file on disk; an expected version also pins the `v<version>.md` file name. */
export function validateReleaseNotesFile(file, { version } = {}) {
  if (version !== undefined) {
    const expectedName = `v${version}.md`;
    if (path.basename(file) !== expectedName) {
      throw new Error(`${file} does not match release version ${version} (expected ${expectedName})`);
    }
  }
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    throw new Error(`release notes file ${file} is missing`);
  }
  return validateReleaseNotes(fs.readFileSync(file, "utf8"), { label: file });
}

function main(argv) {
  const [file, version] = argv;
  if (!file) {
    console.error("usage: release-notes.mjs <notes-file> [version]");
    process.exit(2);
  }
  try {
    validateReleaseNotesFile(file, version === undefined ? {} : { version });
    console.log(`verified ${file}`);
  } catch (err) {
    console.error(`::error::${err.message}`);
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2));
}
