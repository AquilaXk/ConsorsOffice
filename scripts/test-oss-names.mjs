import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { EXEMPT_PREFIXES, MARKDOWN_NAME_HASHES, NAME_HASHES, STANDARD_IDENTIFIERS_B64, ossNameHits, withoutAttributionHeader } from "./oss-names.mjs";

// Open-source project name guard (QA 2026-11-12). The words are built from character codes so this test
// does not contain the names it checks; digests of the same words are compared with the guard's lists.

const word = (...codes) => String.fromCharCode(...codes);
const SPREADSHEET_ENGINE = word(85, 110, 105, 118, 101, 114); // listed in NAME_HASHES
const PDF_CRATE = word(104, 97, 121, 114, 111); // listed in MARKDOWN_NAME_HASHES
const SPREADSHEET_PROGRAM = word(69, 120, 99, 101, 108);
const digest = (w) => createHash("sha256").update(w.toLowerCase()).digest("hex");

test("the guard lists store digests, not words", () => {
  assert.ok(NAME_HASHES.has(digest(SPREADSHEET_ENGINE)));
  assert.ok(MARKDOWN_NAME_HASHES.has(digest(PDF_CRATE)));
  for (const hash of [...NAME_HASHES, ...MARKDOWN_NAME_HASHES]) assert.match(hash, /^[0-9a-f]{64}$/);
});

test("a name is found as a whole word, case-insensitively, also inside a path or a Korean sentence", () => {
  assert.equal(ossNameHits("docs/a.md", `${SPREADSHEET_ENGINE.toUpperCase()} 구현을 참고했습니다.`).length, 1);
  assert.equal(ossNameHits("src/a.rs", `// ${SPREADSHEET_PROGRAM}는 순서를 거부합니다`).length, 1);
  assert.equal(ossNameHits("src/a.rs", `// see ${PDF_CRATE}-write for details`).length, 0, "crate names are rejected in Markdown only");
  assert.equal(ossNameHits("docs/a.md", `${PDF_CRATE}-write 크레이트`).length, 1);
});

test("a longer word that merely contains a name is not a hit", () => {
  assert.equal(ossNameHits("src/a.rs", `// ${SPREADSHEET_ENGINE}sal and ${SPREADSHEET_PROGRAM}lent`).length, 0);
});

test("hits report the line and a digest prefix, never the word", () => {
  const [hit] = ossNameHits("docs/a.md", `첫 줄\n둘째 줄 ${SPREADSHEET_ENGINE}`);
  assert.deepEqual(hit, { line: 2, hash: digest(SPREADSHEET_ENGINE).slice(0, 8) });
});

test("exempt paths and manifests carry names", () => {
  for (const prefix of EXEMPT_PREFIXES) assert.equal(ossNameHits(prefix, SPREADSHEET_ENGINE).length, 0, prefix);
  assert.equal(ossNameHits("crates/x/Cargo.toml", `${PDF_CRATE} = "0.9"`).length, 0);
  assert.equal(ossNameHits("crates/x/src/a.rs", SPREADSHEET_ENGINE).length, 1);
});

test("only the leading comment block of a file that states an adaptation is exempt", () => {
  const header = `//! Reference implementation: ${SPREADSHEET_ENGINE} (MIT).\n//! More.\n\nfn a() {}\n`;
  assert.equal(ossNameHits("src/a.rs", header).length, 0);
  assert.equal(ossNameHits("src/a.rs", `${header}// ${SPREADSHEET_ENGINE} again\n`).length, 1);
  assert.equal(ossNameHits("src/a.rs", `//! ${SPREADSHEET_ENGINE} is mentioned without stating an adaptation\n`).length, 1);
  assert.equal(withoutAttributionHeader(header).split("\n").length, header.split("\n").length, "line numbers stay");
});

test("standard identifiers of a format specification are not hits", () => {
  for (const b64 of STANDARD_IDENTIFIERS_B64) assert.equal(ossNameHits("src/a.rs", `"${Buffer.from(b64, "base64").toString("utf8")}"`).length, 0, b64);
  const company = word(65, 100, 111, 98, 101);
  assert.equal(ossNameHits("src/a.rs", `${company} Reader`).length, 1);
});

test("a Rust symbol path in a Markdown profile table is not prose", () => {
  assert.equal(ossNameHits("docs/a.md", `\`${PDF_CRATE}::render::page\``).length, 0);
  assert.equal(ossNameHits("docs/a.md", `${PDF_CRATE} 렌더`).length, 1);
});

test("PD-485 added open-source project and crate digests are enforced", () => {
  const globalNames = [
    word(115, 112, 101, 99, 116, 114, 117, 109),
    word(108, 117, 99, 105, 100, 101),
    word(102, 101, 97, 116, 104, 101, 114),
    word(114, 101, 118, 101, 97, 108, 46, 106, 115),
    word(101, 120, 99, 97, 108, 105, 100, 114, 97, 119),
    word(112, 114, 111, 115, 101, 109, 105, 114, 114, 111, 114),
    word(97, 115, 115, 105, 115, 116, 97, 110, 116, 45, 117, 105),
    word(108, 105, 98, 114, 101, 99, 104, 97, 116),
    word(111, 112, 101, 110, 112, 121, 120, 108),
    word(101, 99, 104, 97, 114, 116, 115),
    word(116, 97, 105, 108, 119, 105, 110, 100),
    word(111, 110, 101, 100, 114, 105, 118, 101),
    word(115, 111, 110, 97, 114, 99, 108, 111, 117, 100),
  ];
  for (const name of globalNames) {
    assert.ok(NAME_HASHES.has(digest(name)), `missing NAME_HASHES digest ${digest(name).slice(0, 8)}`);
    assert.equal(ossNameHits("crates/consorsoffice-app/ui/a.js", `// ${name} style`).length, 1);
    assert.equal(ossNameHits("patches/rhwp/a.patch", `+// ${name} note`).length, 1);
  }
  const mdOnlyNames = [
    word(107, 97, 116, 101, 120),
    word(109, 97, 116, 104, 108, 105, 118, 101),
    word(115, 115, 101, 45, 99, 111, 114, 101),
  ];
  for (const name of mdOnlyNames) {
    assert.ok(MARKDOWN_NAME_HASHES.has(digest(name)), `missing MARKDOWN_NAME_HASHES digest ${digest(name).slice(0, 8)}`);
    assert.equal(ossNameHits("docs/a.md", `${name} 사용`).length, 1);
    assert.equal(ossNameHits("crates/consorsoffice-app/src/a.rs", `use ${name};`).length, 0);
  }
});

test("multiline CSS attribution header is exempt while body comments are still scanned", () => {
  const uiName = word(108, 105, 98, 114, 101, 99, 104, 97, 116);
  const css = [
    `/* 참조 구현: ${uiName} (MIT, see THIRD_PARTY_NOTICES.md)`,
    ` * 세부 경로: ${uiName} DropdownPopup`,
    ` */`,
    ``,
    `.box { color: inherit; }`,
    `/* 본문 주석의 ${uiName} 언급은 차단된다 */`,
  ].join("\n");
  const hits = ossNameHits("crates/consorsoffice-app/ui/copilot.css", css);
  assert.deepEqual(hits, [{ line: 6, hash: digest(uiName).slice(0, 8) }]);
});

test("repository hygiene guard scans .patch files", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const guardSource = fs.readFileSync(path.join(here, "check-repo-hygiene.mjs"), "utf8");
  const block = /const TEXT_EXTENSIONS = new Set\(\[([\s\S]*?)\]\);/.exec(guardSource);
  assert.ok(block, "TEXT_EXTENSIONS block exists");
  assert.match(block[1], /"\.patch"/, ".patch must be in TEXT_EXTENSIONS");
});

test("Tier-2 oracle workflow apt package tokens are scoped strictly to engine-oracle.yml", () => {
  const pkg = `${word(112, 111, 112, 112, 108, 101, 114)}-utils`;
  assert.equal(ossNameHits(".github/workflows/engine-oracle.yml", `apt-get install -y ${pkg}\n`).length, 0);
  assert.equal(ossNameHits(".github/workflows/ci.yml", `apt-get install -y ${pkg}\n`).length, 1);
  assert.equal(ossNameHits("docs/a.md", `${pkg}\n`).length, 1);
});
