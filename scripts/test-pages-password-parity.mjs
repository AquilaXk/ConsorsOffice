// Pages 파일 ▸ 암호 설정 parity row: the Pages package writer emits only a plain Stored ZIP and IWA
// streams, the reader rejects encrypted packages fail-closed with no decryption API, the shared open-password
// layer supports OOXML and PDF only, and no Pages menu or UI command connects a password dialog. The row
// stays 없음 with this source evidence; no fallback container or flag-only mock is added.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkParitySummary } from "./parity-summary-rule.mjs";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));

test("the Pages package writer emits plain IWA and Properties.plist with no password or encryption path", () => {
  const writeDir = path.join(REPO, "crates/consorsoffice-formats/src/pages_write");
  const files = fs.readdirSync(writeDir).filter((name) => name.endsWith(".rs")).sort((a, b) => a.localeCompare(b));
  assert.ok(files.includes("mod.rs") && files.includes("package.rs") && files.includes("identity.rs"));
  for (const name of files) {
    const source = read(`crates/consorsoffice-formats/src/pages_write/${name}`);
    assert.equal(/password|encrypt|decrypt|cipher/i.test(source), false, `pages_write/${name} has no password/encryption path`);
  }

  const mod = read("crates/consorsoffice-formats/src/pages_write/mod.rs");
  assert.match(mod, /pub fn pack_pages\(doc: &RichDocument\) -> Result<Vec<u8>, ConsorsOfficeError>/);
  assert.deepEqual(mod.match(/pub fn pack_pages\([^)]*\)/g), ["pub fn pack_pages(doc: &RichDocument)"], "pack_pages takes no password argument");

  const pkgSource = read("crates/consorsoffice-formats/src/pages_write/package.rs");
  assert.match(pkgSource, /\/\/ Pages packages expect uncompressed \(Stored\) ZIP entries\./);
  assert.match(pkgSource, /ZipArchiveCodec::pack\(&zip_entries\)/);
  assert.ok(pkgSource.includes('"Metadata/Properties.plist"'));
  assert.equal(/password|encrypt|decrypt|cipher|aes|pbkdf/i.test(pkgSource), false);

  const identity = read("crates/consorsoffice-formats/src/pages_write/identity.rs");
  const properties = /pub\(super\) fn properties\(\)[\s\S]*?\n\}/.exec(identity)?.[0] ?? "";
  assert.ok(properties.includes("BplistWriter::encode_dict(&["), "the writer emits the Properties.plist keys");
  const keys = [...properties.matchAll(/\("([A-Za-z0-9]+)", PlistValue::/g)].map((match) => match[1]);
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

test("the Pages package reader refuses encrypted packages fail-closed and exposes no decryption API", () => {
  const source = read("crates/consorsoffice-formats/src/pages_package.rs");
  assert.match(source, /const ENCRYPTED_ENTRY_SUFFIXES: \[&str; 2\] = \["\.iwph", "\.iwpv2"\];/);
  assert.match(source, /const ENCRYPTED_PLIST_KEYS: \[&str; 2\] = \["isEncrypted", "documentEncrypted"\];/);
  assert.match(source, /pub fn load_package_with_policy\(/);
  assert.match(source, /if encrypted_entry \|\| encrypted_plist \{/);
  assert.match(source, /EncryptedDocumentUnsupported\(DocumentFormat::Pages\)/);
  assert.match(source, /if file\.encrypted\(\) \{/);
  assert.equal(/pub(?:\([^)]*\))?\s+fn\s+\w*(?:decrypt|encrypt|password)/i.test(source), false, "no Pages decryption or password entry point");
  assert.equal(/\.openPassword|savePassword|password:\s*&str/i.test(source), false, "the Pages loader takes no password");

  const richRead = read("crates/consorsoffice-formats/src/rich_read_pages.rs");
  assert.match(richRead, /XML and encrypted packages are refused by \[`crate::pages_package::load_package`\]\./);
  assert.equal(/\.openPassword|savePassword|decryptPages|encryptPages/i.test(richRead), false);
  assert.match(read("docs/format-support.md"), /구형 `index\.xml`과 암호화 문서는 거부/);
});

test("the shared open-password layer and Pages UI/native menus exclude Pages", () => {
  const convert = read("crates/consorsoffice-app/src/convert_password.rs");
  const supports = /pub\(crate\) fn format_supports_open_password\(format: DocumentFormat\) -> bool \{([\s\S]*?)\n\}/.exec(convert)?.[1] ?? "";
  assert.ok(supports.includes("DocumentFormat::Docx"));
  assert.ok(supports.includes("DocumentFormat::Xlsx"));
  assert.ok(supports.includes("DocumentFormat::Pptx"));
  assert.ok(supports.includes("DocumentFormat::Ppsx"));
  assert.ok(supports.includes("DocumentFormat::Pdf"));
  assert.equal(supports.includes("Pages"), false, "Pages is not an open-password format");
  const encrypt = /pub\(crate\) fn encrypt_for_format\(([\s\S]*?)\n\}/.exec(convert)?.[0] ?? "";
  assert.ok(encrypt.includes("DocumentFormat::Pdf") && encrypt.includes("encrypt_ooxml_agile"));
  assert.equal(encrypt.includes("Pages"), false, "Pages is not wrapped as OOXML or PDF");
  assert.equal(convert.includes("decrypt_for_format"), false, "the unused post-encryption helper stays removed");
  const decode = /pub\(crate\) fn decode_source_with_password\(([\s\S]*?)\n\}/.exec(convert)?.[0] ?? "";
  assert.ok(decode.includes("is_pdf_encrypted") && decode.includes("decrypt_pdf"));
  assert.ok(decode.includes("decode_rich_full_with_password"));
  assert.equal(decode.includes("Pages"), false, "Pages has no shared open-password decode path");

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
    "docs/format-support.md",
    "crates/consorsoffice-formats/src/pages_package.rs",
    "crates/consorsoffice-formats/src/pages_write/package.rs",
    "crates/consorsoffice-formats/src/pages_write/mod.rs",
    "crates/consorsoffice-app/src/convert_password.rs",
    "crates/consorsoffice-app/ui/office-password.js",
    "crates/consorsoffice-app/ui/index.html",
    "crates/consorsoffice-desktop/src/native_menu/layout/pages.rs",
    "pack_pages(doc)",
    "Stored ZIP",
    "Metadata/Properties.plist",
    "load_package",
    ".iwph",
    ".iwpv2",
    "isEncrypted",
    "documentEncrypted",
    "EncryptedDocumentUnsupported(DocumentFormat::Pages)",
    "format_supports_open_password",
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
