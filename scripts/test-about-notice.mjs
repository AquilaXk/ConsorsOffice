import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { MIME_EXCEPTIONS, NOTICE_EXCEPTIONS, PROHIBITED_PATTERNS, UTI_EXCEPTIONS, allowedMimeTokens, allowedNotices, allowedUtiTokens, prohibitedPatternsIn } from "./prohibited-terms.mjs";
import { readText } from "./test-support/read-text.mjs";

// About dialog license table and strict prohibited-terms contract:
// #about-dialog lists active core engines (calamine, ironcalc_base, rust_xlsxwriter, rhwp, pgx2)
// backed by THIRD_PARTY_NOTICES.md, carries no obsolete spec notice, and external company names
// receive zero notice exceptions anywhere in the repository.

const read = (rel) => readText(fileURLToPath(new URL(`../${rel}`, import.meta.url)));
const INDEX = "crates/consorsoffice-app/ui/index.html";
const DOCS_LICENSE = "docs-site/src/content/docs/project/license.md";
const DOCS_LICENSE_EN = "docs-site/src/content/docs/en/project/license.md";
const HWP_KO_LOCALE = "apps/hwp-studio/src/upstream/i18n/locales/ko.ts";
const HWP_EN_LOCALE = "apps/hwp-studio/src/upstream/i18n/locales/en.ts";
const NOTICES = "THIRD_PARTY_NOTICES.md";
const COMPANY = PROHIBITED_PATTERNS.at(-1).source;
const index = read(INDEX);

test("the About dialog carries no obsolete spec notice or external company name", () => {
  const aboutStart = index.indexOf('<dialog id="about-dialog"');
  const aboutEnd = index.indexOf("</dialog>", aboutStart);
  assert.ok(aboutStart >= 0 && aboutEnd > aboutStart, "#about-dialog must exist");
  const about = index.slice(aboutStart, aboutEnd);
  assert.equal(about.includes("about-notice"), false, "#about-dialog must not render an obsolete notice paragraph");
  assert.equal(index.includes(COMPANY), false, "index.html must not mention the external company name");
  assert.equal(prohibitedPatternsIn(INDEX, index).length, 0, "index.html passes prohibited-terms check");
});

test("license pages, THIRD_PARTY_NOTICES.md, and locales pass prohibited-terms with zero notice exceptions", () => {
  assert.deepEqual(NOTICE_EXCEPTIONS, []);
  for (const rel of [INDEX, DOCS_LICENSE, DOCS_LICENSE_EN, NOTICES, HWP_KO_LOCALE, HWP_EN_LOCALE]) {
    const text = read(rel);
    assert.deepEqual(allowedNotices(rel), [], `${rel} carries no notice exception`);
    assert.equal(text.includes(COMPANY), false, `${rel} must not contain the external company name`);
    assert.equal(prohibitedPatternsIn(rel, text).length, 0, `${rel} passes prohibited-terms check`);
  }
});

const licenseTokens = (text) => new Set(text.split(/[\s()/]+/).filter((t) => t && t !== "OR" && t !== "AND"));

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const sortedTokens = (text) => [...licenseTokens(text)].sort((a, b) => a.localeCompare(b));

test("every license row of the About dialog lists the active engines and is backed by THIRD_PARTY_NOTICES.md", () => {
  const notices = read(NOTICES);
  const wasmTable = new Map([...notices.matchAll(/^\| ([\w-]+) \| [\d.]+ \| (.+?) \|$/gm)].map((m) => [m[1], m[2]]));
  const lines = notices.split("\n");
  const aboutStart = index.indexOf('<dialog id="about-dialog"');
  const aboutEnd = index.indexOf("</dialog>", aboutStart);
  const about = index.slice(aboutStart, aboutEnd);
  const rows = [...about.matchAll(/<tr><td>([^<]+)<\/td><td>([^<]+)<\/td><\/tr>/g)];
  assert.ok(rows.length >= 10, "the license table is present");
  const listedNames = new Set(rows.flatMap(([, names]) => names.split(" / ")));
  for (const engine of ["calamine", "ironcalc_base", "rust_xlsxwriter", "rhwp", "pgx2"]) {
    assert.ok(listedNames.has(engine), `#about-dialog lists active engine ${engine}`);
  }
  assert.equal(listedNames.has("pptx5"), false, "#about-dialog does not list removed legacy pptx5 crate");
  assert.equal(listedNames.has("docx4"), false, "#about-dialog does not list removed legacy docx4 crate");
  assert.equal(listedNames.has("xlsx6"), false, "#about-dialog does not list removed legacy xlsx6 crate");
  assert.equal(listedNames.has("hwp2x"), false, "#about-dialog does not list removed legacy hwp2x crate");
  for (const [, names, license] of rows) {
    for (const name of names.split(" / ")) {
      if (wasmTable.has(name)) {
        assert.deepEqual(sortedTokens(wasmTable.get(name)), sortedTokens(license), name);
        continue;
      }
      const named = new RegExp(`(?<![\\w-])${escapeRegExp(name)}(?![\\w-])`);
      const backed = lines.some((line) => named.test(line) && [...licenseTokens(license)].every((token) => line.includes(token)));
      assert.ok(backed, `${name} (${license}) has a line in THIRD_PARTY_NOTICES.md with its name and license`);
    }
  }
});

test("the About dialog points to THIRD_PARTY_NOTICES.md as a label and carries no diagnostics line", () => {
  assert.match(index, /<div class="about-license-note">전체 목록: THIRD_PARTY_NOTICES\.md<\/div>/);
  const about = index.slice(index.indexOf('<dialog id="about-dialog"'), index.indexOf("</dialog>", index.indexOf('<dialog id="about-dialog"')));
  assert.doesNotMatch(about, /about-diagnostics|platform-pill|status-module|status-format-spec|ime-badge|status-engine/);
});

test("the external company name stays prohibited in every file and in commit messages", () => {
  assert.ok(prohibitedPatternsIn("docs/other.md", COMPANY).length > 0, "company name rejected in docs");
  assert.ok(prohibitedPatternsIn(INDEX, `${COMPANY}의 소식`).length > 0, "company name rejected in index.html");
  assert.ok(prohibitedPatternsIn(NOTICES, COMPANY).length > 0, "company name rejected in THIRD_PARTY_NOTICES.md");
  assert.ok(PROHIBITED_PATTERNS.some((pattern) => pattern.test(COMPANY)), "commit messages reject the company name");
});

test("a reverse-domain identifier of another company is rejected, this app's own is not", () => {
  const foreign = ["com.", "han", "com", ".hwp"].join("");
  assert.ok(prohibitedPatternsIn("crates/x.json", `"${foreign}"`).length > 0);
  assert.equal(prohibitedPatternsIn("crates/x.json", '"com.aquilaxk.consorsoffice.hwp"').length, 0);
});

test("only the two exact UTI tokens pass, only in the files that list them, and never in commit messages", () => {
  const [{ files }] = UTI_EXCEPTIONS;
  const shortName = ["han", "com"].join("");
  const [hwp, hwpx] = allowedUtiTokens(files[0]);
  assert.equal(hwp, `com.${shortName}.hwp`);
  assert.equal(hwpx, `com.${shortName}.hwpx`);
  assert.deepEqual(allowedUtiTokens("docs/other.md"), []);
  for (const rel of files) {
    assert.equal(prohibitedPatternsIn(rel, `<string>${hwp}</string><string>${hwpx}</string>`).length, 0, rel);
    for (const text of [`${hwp}x2`, `${hwp}z`, `${hwpx}.bak`, `com.${shortName}.hwpml`, `com.${shortName}.other`, `${hwp} ${shortName}`]) {
      assert.ok(prohibitedPatternsIn(rel, text).length > 0, `in an allowed file: ${text}`);
    }
  }
  for (const text of [hwp, hwpx]) {
    assert.ok(prohibitedPatternsIn("docs/other.md", text).length > 0, `in another file: ${text}`);
    assert.ok(prohibitedPatternsIn("scripts/test-about-notice.mjs", text).length > 0, `in the test: ${text}`);
    assert.ok(PROHIBITED_PATTERNS.some((pattern) => pattern.test(text)), "commit messages get no exception");
  }
});

test("the short company name in English is rejected in prose, the registered MIME token passes only where it is used", () => {
  const shortName = ["han", "com"].join("");
  const [{ files }] = MIME_EXCEPTIONS;
  const mime = allowedMimeTokens(files[0])[0];
  assert.equal(mime, `application/vnd.${shortName}.hwpx`);
  assert.deepEqual(allowedMimeTokens("docs/other.md"), []);
  for (const rel of files) assert.equal(prohibitedPatternsIn(rel, `"mimeType": "${mime}"`).length, 0, rel);
  for (const text of [shortName, `the ${shortName.toUpperCase()} families`, `${mime} ${shortName}`]) {
    assert.ok(prohibitedPatternsIn(files[0], text).length > 0, `in an allowed file: ${text}`);
    assert.ok(prohibitedPatternsIn("docs/other.md", text).length > 0, text);
  }
  assert.ok(prohibitedPatternsIn("docs/other.md", mime).length > 0, "the token in another file");
  assert.ok(PROHIBITED_PATTERNS.some((pattern) => pattern.test(mime)), "commit messages get no exception");
  assert.ok(prohibitedPatternsIn("crates/x.json", `"com.${shortName}.hwp"`).length > 0, "reverse-domain id");
});

test("the short company name is rejected with a particle attached, in every file and in commit messages", () => {
  const shortName = Buffer.from("7ZWc7Lu0", "base64").toString("utf8");
  for (const text of [shortName, `${shortName}의 소식`, `이${shortName}이`]) {
    assert.ok(prohibitedPatternsIn("docs/other.md", text).length > 0, text);
    assert.ok(prohibitedPatternsIn(INDEX, text).length > 0, `no notice exception: ${text}`);
    assert.ok(PROHIBITED_PATTERNS.some((pattern) => pattern.test(text)), text);
  }
});
