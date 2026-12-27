// HWP 보안 ▸ 배포용 문서로 저장 parity row: the pinned engine reads distribution-document ViewText
// streams and can turn one into an editable document, but exposes no API that writes a distribution
// document. The editor security menu only has password save and 배포용 문서 편집. The row stays 없음
// and records the source evidence without faking the feature through another object.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkParitySummary } from "./parity-summary-rule.mjs";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));

async function loadEngine() {
  globalThis.measureTextWidth = (_font, text) => text.length * 10;
  const mod = await import(pathToFileURL(path.join(REPO, "vendor/hwp2x-core/hwp2x.js")).href);
  mod.initSync({ module: fs.readFileSync(path.join(REPO, "vendor/hwp2x-core/hwp2x_bg.wasm")) });
  return mod;
}

test("hwp2x exposes password and plain exports plus convertToEditable but no distribution-document write API", async () => {
  const dts = read("vendor/hwp2x-core/hwp2x.d.ts");
  const methods = [...new Set([...dts.matchAll(/^    ([A-Za-z0-9_]+)\(/gm)].map((match) => match[1]))];
  for (const name of ["exportHwp", "exportHwpWithPassword", "exportHwpx", "exportHwpxWithPassword", "convertToEditable", "isDistribution"]) {
    assert.ok(methods.includes(name), `${name} is part of the public API`);
  }
  // Only the read-only predicate isDistribution exists; no distribution export/write method exists.
  assert.deepEqual(methods.filter((name) => /distribut/i.test(name)), ["isDistribution"]);
  assert.deepEqual(methods.filter((name) => /^export.*(?:readonly|editable|viewtext|distribut)/i.test(name)), []);

  const engine = await loadEngine();
  const doc = engine.HwpDocument.createBlank();
  try {
    for (const name of ["exportHwp", "exportHwpWithPassword", "exportHwpxWithPassword", "convertToEditable", "isDistribution"]) {
      assert.equal(typeof doc[name], "function", `${name} exists in the pinned engine`);
    }
    for (const name of [
      "exportHwpDistribution",
      "exportHwpDistribute",
      "exportDistribution",
      "exportReadOnly",
      "exportViewText",
      "saveDistributionDocument",
    ]) {
      assert.equal(typeof doc[name], "undefined", `${name} must not exist in the pinned engine`);
    }
    assert.equal(doc.isDistribution(), false, "a plain document is not a distribution document");
    assert.equal(doc.convertToEditable(), false, "a plain document is already editable");
  } finally {
    doc.free();
  }
});

test("the HWP editor security menu has no save-as-distribution item and only connects password save and convert-editable", () => {
  const html = read("apps/hwp-studio/index.html");
  const start = html.indexOf('data-menu="security"');
  const end = html.indexOf("<!-- ── 검토 ── -->", start);
  assert.ok(start >= 0 && end > start, "the 보안 menu block exists");
  const security = html.slice(start, end);
  for (const cmd of ["file:set-password", "file:change-password", "file:convert-editable"]) {
    assert.ok(security.includes(`data-cmd="${cmd}"`), `${cmd} is in the security menu`);
  }
  assert.equal(/배포용\s*문서로\s*저장/.test(security), false, "no save-as-distribution item");
  assert.equal(/data-cmd="[^"]*(?:distribut|read-?only|viewtext)[^"]*"/i.test(security), false);

  const savePassword = read("apps/hwp-studio/src/embed/save-password.ts");
  assert.match(savePassword, /wasm\.exportHwpWithPassword\(secret\)/);
  assert.match(savePassword, /wasm\.exportHwpxWithPassword\(secret\)/);
  assert.equal(/\b(?:exportHwpWithPassword|exportHwpxWithPassword|exportBytes)\b/.test(savePassword), true);
  assert.equal(/distribut|viewtext/i.test(savePassword), false, "password export has no distribution path");

  const convert = read("apps/hwp-studio/src/command/convert-editable.ts");
  assert.match(convert, /doc\.convertToEditable\(\)/);
  assert.equal(/exportHwp|exportHwpx|distribut/i.test(convert.replace(/\/\/.*$/gm, "")), false, "convert-editable only converts the loaded document");

  const saveDistribution = /(?:save|export)[^\n]*distribut|distribut[^\n]*(?:save|export)|배포용\s*문서로\s*저장/i;
  for (const rel of ["apps/hwp-studio/src/main.ts", "apps/hwp-studio/src/command/official-shortcuts.ts"]) {
    assert.equal(saveDistribution.test(read(rel)), false, `${rel} has no save-as-distribution command`);
  }
  for (const rel of [
    "crates/consorsoffice-desktop/src/native_menu/items_hwp.rs",
    "crates/consorsoffice-desktop/src/native_menu/layout/hwp.rs",
    "crates/consorsoffice-app/ui/native-menu-hwp.js",
  ]) {
    assert.equal(saveDistribution.test(read(rel)), false, `${rel} has no save-as-distribution entry`);
  }
});

test("other modules keep only the distribution flag guard with no HWP distribution writer", () => {
  const formats = read("crates/consorsoffice-formats/src/lib.rs");
  assert.match(formats, /pub const HWP5_FLAG_DISTRIBUTION: u32 = 0x04;/);
  const preflight = read("crates/consorsoffice-formats/src/hwp_engine/preflight.rs");
  assert.match(preflight, /flags & Ole2SecurityGuard::HWP5_FLAG_DISTRIBUTION\) != 0/);
  assert.match(preflight, /ConsorsOfficeError::EncryptedDocumentUnsupported\(/);
  const ole2 = read("crates/consorsoffice-formats/src/ole2_codec.rs");
  assert.match(ole2, /Ole2SecurityGuard::HWP5_FLAG_DISTRIBUTION/);
  assert.match(ole2, /ConsorsOfficeError::EncryptedDocumentUnsupported\(/);
  assert.equal(/serialize.*distribution|write.*distribution/i.test(ole2 + preflight), false, "the codec only rejects distribution documents");
});

test("the parity row stays 없음 with source evidence and the summary remains consistent", () => {
  const markdown = read("docs/parity/hwp.md");
  const line = markdown.split(/\r?\n/).find((entry) => entry.startsWith("| 보안 | 배포용 문서로 저장 |"));
  assert.ok(line, "the 보안 ▸ 배포용 문서로 저장 row exists");
  const cells = line.slice(1, -1).split("|").map((cell) => cell.trim());
  assert.equal(cells.length, 6);
  assert.deepEqual(cells.slice(0, 4), ["보안", "배포용 문서로 저장", "—", "없음"]);
  for (const token of [
    "PD-396",
    "apps/hwp-studio/index.html",
    "apps/hwp-studio/src/embed/save-password.ts",
    "vendor/hwp2x-core/hwp2x.d.ts",
    "exportHwpWithPassword",
    "exportHwpxWithPassword",
    "convertToEditable",
    "src/serializer/cfb_writer.rs",
    "serialize_hwp_with_password",
    "serialize_hwp_inner_with_storage",
    "header.distribution",
    "ViewText",
    "DISTRIBUTE_DOC_DATA",
    "src/model/document.rs",
    "Document::convert_to_editable",
    "TAG_DISTRIBUTE_DOC_DATA",
    "src/parser/cfb_reader.rs",
    "src/wasm_api.rs",
    "ole2_codec.rs",
    "HWP5_FLAG_DISTRIBUTION",
    "EncryptedDocumentUnsupported",
    "대체물 없이",
  ]) {
    assert.ok(cells.join(" | ").includes(token), `row names ${token}`);
  }
  assert.deepEqual(checkParitySummary(REPO), []);
});
