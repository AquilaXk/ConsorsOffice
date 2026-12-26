// Pages 파일 ▸ 암호 설정 parity row: the Pages package writer (`pages_engine/write.rs`) emits only a
// plain Stored ZIP with plaintext IWA streams and `Metadata/Properties.plist` (no password-setting write
// path or UI command). Reading unlocks `.iwpv2` password decryption via `pgx2` under PD-262 limits while
// unauthenticated encrypted packages still fail closed as `EncryptedDocumentUnsupported(DocumentFormat::Pages)`.
// Because no Pages password-setting dialog or write menu exists, the `파일 ▸ 암호 설정` row stays 없음.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkParitySummary } from "./parity-summary-rule.mjs";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));

test("the Pages package writer emits plain IWA and Properties.plist with no password or encryption write path", () => {
  const writeSource = read("crates/consorsoffice-formats/src/pages_engine/write.rs");
  assert.equal(/password|encrypt|decrypt|cipher|pbkdf/i.test(writeSource), false, "pages_engine/write.rs has no password/encryption write path");
  assert.match(writeSource, /pub fn pack_pages\(doc: &RichDocument\) -> Result<Vec<u8>, ConsorsOfficeError>/);
  assert.deepEqual(writeSource.match(/pub fn pack_pages\([^)]*\)/g), ["pub fn pack_pages(doc: &RichDocument)"], "pack_pages takes no password argument");
  assert.ok(writeSource.includes('"Metadata/Properties.plist"'));

  const properties = /fn encode_properties_plist[\s\S]*?\n\}/.exec(writeSource)?.[0] ?? "";
  assert.ok(properties.includes("encode_bplist00_dict(&["), "the writer emits the Properties.plist keys");
  const keys = [...properties.matchAll(/\("([A-Za-z0-9]+)", PlistVal::/g)].map((match) => match[1]);
  assert.deepEqual(keys, [
    "documentUUID",
    "shareUUID",
    "stableDocumentUUID",
    "privateUUID",
    "versionUUID",
    "revision",
    "fileFormatVersion",
    "isMultiPage",
    "hasExternalReferenceOrMissingData",
    "hasUnmaterializedRemoteData",
  ]);
  assert.equal(keys.includes("isEncrypted"), false);
  assert.equal(keys.includes("documentEncrypted"), false);
});

test("the Pages package reader decrypts .iwpv2 under PD-262 limits and fails closed without a password", () => {
  const modSource = read("crates/consorsoffice-formats/src/pages_engine/mod.rs");
  assert.match(modSource, /pub const MAX_PAGES_PBKDF2_ITERATIONS: u32 = 1_000_000;/);
  assert.match(modSource, /pub const MAX_PAGES_ZIP_ENTRIES: usize = 4_096;/);
  assert.match(modSource, /EncryptedDocumentUnsupported\(DocumentFormat::Pages\)/);
  assert.match(modSource, /pub fn is_encrypted_pages\(/);
  assert.match(modSource, /pub\(crate\) fn open_pages_package\(/);
  assert.match(read("docs/format-support.md"), /\.iwpv2/);
});

test("the Pages encryption UI/native menus exclude Pages password-setting commands", () => {
  const convert = read("crates/consorsoffice-app/src/convert_password.rs");
  const encrypt = /pub\(crate\) fn encrypt_for_format\(([\s\S]*?)\n\}/.exec(convert)?.[0] ?? "";
  assert.ok(encrypt.includes("DocumentFormat::Pdf") && encrypt.includes("encrypt_ooxml_agile"));
  assert.equal(encrypt.includes("Pages"), false, "Pages is not wrapped as OOXML or PDF");
  assert.equal(convert.includes("decrypt_for_format"), false, "the unused post-encryption helper stays removed");
  const decode = /pub\(crate\) fn decode_source_with_password\(([\s\S]*?)\n\}/.exec(convert)?.[0] ?? "";
  assert.ok(decode.includes("is_pdf_encrypted") && decode.includes("decrypt_pdf"));
  assert.ok(decode.includes("decode_rich_full_with_password"));

  const pwdUi = read("crates/consorsoffice-app/ui/office-password.js");
  assert.match(pwdUi, /const SUPPORTED_MODULES = new Set\(\["DOC", "SHEET", "SLIDE", "PDF"\]\);/);
  assert.match(pwdUi, /if \(mod === "DOC" && env\.editor\?\.dataset\?\.eoDocFlavor === "pages"\) return false;/);

  const html = read("crates/consorsoffice-app/ui/index.html");
  const encryptItem = html.split(/\r?\n/).find((line) => line.includes('data-studio-menu-cmd="doc-encrypt"'));
  assert.ok(encryptItem, "the shared 암호로 암호화… item exists");
  assert.match(encryptItem, /data-kinds="DOC SHEET SLIDE PDF"/);
  assert.equal(/PAGES/.test(encryptItem), false, "the web encrypt item is not shown for Pages");
  assert.match(read("crates/consorsoffice-app/ui/workspace-session.js"), /"doc-encrypt": \["DOC", "SHEET", "SLIDE", "PDF"\]/);
  assert.match(read("crates/consorsoffice-app/ui/doc-word-commands.js"), /if \(cmd === "doc-encrypt" && \(env\?\.module === "DOC" \|\| env\?\.module === "SHEET" \|\| env\?\.module === "SLIDE" \|\| env\?\.module === "PDF"\)\)/);

  for (const rel of [
    "crates/consorsoffice-desktop/src/native_menu/layout/pages.rs",
    "crates/consorsoffice-desktop/src/native_menu/items_pages.rs",
  ]) {
    const source = read(rel);
    assert.equal(/file:doc-encrypt|doc-encrypt|암호로 암호화|암호 설정/.test(source), false, `${rel} has no Pages password item`);
  }
  assert.match(read("crates/consorsoffice-desktop/src/native_menu/layout/doc.rs"), /"file:doc-encrypt"/);
});

test("the parity row stays 없음 with source evidence and the summary remains consistent", () => {
  const markdown = read("docs/parity/pages.md");
  const line = markdown.split(/\r?\n/).find((entry) => entry.startsWith("| 파일 | 암호 설정 |"));
  assert.ok(line, "the 파일 ▸ 암호 설정 row exists");
  const cells = line.slice(1, -1).split("|").map((cell) => cell.trim());
  assert.equal(cells.length, 6);
  assert.deepEqual(cells.slice(0, 4), ["파일", "암호 설정", "—", "없음"]);
  for (const token of [
    "PD-399",
    "PD-416",
    "PD-616",
    "PD-954",
    "docs/format-support.md",
    "crates/consorsoffice-formats/src/pages_engine/mod.rs",
    "crates/consorsoffice-formats/src/pages_engine/write.rs",
    "crates/consorsoffice-app/src/convert_password.rs",
    "crates/consorsoffice-app/ui/office-password.js",
    "crates/consorsoffice-app/ui/index.html",
    "crates/consorsoffice-desktop/src/native_menu/layout/pages.rs",
    "pack_pages(doc)",
    "Stored ZIP",
    "Metadata/Properties.plist",
    ".iwpv2",
    "EncryptedDocumentUnsupported(DocumentFormat::Pages)",
    "encrypt_for_format",
    "decode_source_with_password",
    "decrypt_pdf",
    "SUPPORTED_MODULES",
    "openEncryptDialog",
    "doc-encrypt",
    "file:doc-encrypt",
    "대체물",
  ]) {
    assert.ok(cells.join(" | ").includes(token), `row names ${token}`);
  }
  assert.deepEqual(checkParitySummary(REPO), []);
});
