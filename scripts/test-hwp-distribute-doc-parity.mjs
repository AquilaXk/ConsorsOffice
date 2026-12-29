// HWP 보안 ▸ 배포용 문서로 저장 parity row (PD-1117): the distribution writer is built on the pinned
// engine's Hwp5Distribution serializer format, `exportHwpDistribution` exposes it over session IPC,
// and the security menu, shell and native menu save a distribution copy through `saveAsDistribution`.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkParitySummary } from "./parity-summary-rule.mjs";
import { readText } from "./test-support/read-text.mjs";

import { loadNativeHwpEngine } from "./test-support/native-hwp-client.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));

async function loadEngine() {
  return loadNativeHwpEngine();
}

test("hwp2x exposes password, plain and distribution serializers and the session exports distribution", async () => {
  const sessionRs = read("crates/consorsoffice-app/src/hwp_session.rs");
  const methods = [
    ...new Set(
      [...sessionRs.matchAll(/^\s*((?:"[A-Za-z0-9_]+"(?:\s*\|\s*"[A-Za-z0-9_]+")*))\s*=>/gm)]
        .flatMap((match) => [...match[1].matchAll(/"([A-Za-z0-9_]+)"/g)].map((m) => m[1])),
    ),
  ];
  for (const name of ["exportHwp", "exportHwpProtected", "exportHwpx", "exportHwpxProtected", "convertToEditable"]) {
    assert.ok(methods.includes(name), `${name} is part of the public API`);
  }
  assert.deepEqual(methods.filter((name) => /distribut/i.test(name)), ["exportHwpDistribution"]);
  assert.deepEqual(methods.filter((name) => /^export.*(?:readonly|editable|viewtext|distribut)/i.test(name)), ["exportHwpDistribution"]);
  const formats = read("crates/consorsoffice-formats/src/hwp_engine/mod.rs");
  assert.match(formats, /pub fn serialize_document_to_hwp5_distribution\b/);
  assert.match(formats, /SerializeFormat::Hwp5Distribution/);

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

test("the HWP editor security menu, shell and native menus carry 배포용 문서로 저장", () => {
  const html = read("apps/hwp-studio/index.html");
  const start = html.indexOf('data-menu="security"');
  const end = html.indexOf("<!-- ── 검토 ── -->", start);
  assert.ok(start >= 0 && end > start, "the 보안 menu block exists");
  const security = html.slice(start, end);
  for (const cmd of ["file:set-password", "file:change-password", "file:convert-editable"]) {
    assert.ok(security.includes(`data-cmd="${cmd}"`), `${cmd} is in the security menu`);
  }
  assert.ok(security.includes('data-shell-cmd="save-distribution"'), "save-as-distribution is in the security menu");
  assert.match(security, /배포용\s*문서로\s*저장/);

  const savePassword = read("apps/hwp-studio/src/embed/save-password.ts");
  assert.match(savePassword, /wasm\.exportHwpProtected\(\)/);
  assert.match(savePassword, /wasm\.exportHwpxProtected\(\)/);
  assert.equal(/\b(?:exportHwpProtected|exportHwpxProtected|exportBytes)\b/.test(savePassword), true);
  assert.equal(/distribut|viewtext/i.test(savePassword), false, "password export has no distribution path");

  const convert = read("apps/hwp-studio/src/command/convert-editable.ts");
  assert.match(convert, /doc\.convertToEditable\(\)/);
  assert.equal(/exportHwp|exportHwpx|distribut/i.test(convert.replace(/\/\/.*$/gm, "")), false, "convert-editable only converts the loaded document");

  assert.match(read("apps/hwp-studio/src/main.ts"), /exportHwpDistribution/);
  assert.match(read("apps/hwp-studio/src/embed/distribution-save-dialog.ts"), /배포용 문서로 저장/);
  assert.match(read("apps/hwp-studio/src/embed/distribution-save-dialog.ts"), /인쇄 제한/);
  assert.match(read("apps/hwp-studio/src/embed/distribution-save-dialog.ts"), /복사 제한/);
  assert.match(read("apps/hwp-studio/src/embed/distribution-save-dialog.ts"), /orderDialogFooterCancelFirst\(this\.dialog\)/);
  assert.match(read("crates/consorsoffice-app/ui/hwp-session.js"), /function saveAsDistribution|saveAsDistribution/);
  assert.match(read("crates/consorsoffice-app/ui/shell-chrome.js"), /"file:save-distribution": "hwp-save-distribution"/);
  for (const rel of [
    "crates/consorsoffice-desktop/src/native_menu/items_hwp.rs",
    "crates/consorsoffice-desktop/src/native_menu/layout/hwp.rs",
  ]) {
    assert.match(read(rel), /file:save-distribution/, `${rel} carries the save-distribution item`);
  }
  assert.equal(/file:save-distribution/.test(read("crates/consorsoffice-app/ui/native-menu-hwp.js")), false, "the native item runs the page action, not an editor command");
  assert.match(read("crates/consorsoffice-app/ui/hwp-host.js"), /"exportHwpDistribution"/);
});

test("the distribution flag guard stays for codecs that cannot read ViewText", () => {
  const formats = read("crates/consorsoffice-formats/src/lib.rs");
  assert.match(formats, /pub const HWP5_FLAG_DISTRIBUTION: u32 = 0x04;/);
  const preflight = read("crates/consorsoffice-formats/src/hwp_engine/preflight.rs");
  assert.match(preflight, /is_distribution = \(flags & Ole2SecurityGuard::HWP5_FLAG_DISTRIBUTION\) != 0/);
  assert.equal(/if is_distribution && password\.is_none\(\)/.test(preflight), false, "distribution files need no password");
  const ole2 = read("crates/consorsoffice-formats/src/ole2_codec.rs");
  assert.match(ole2, /Ole2SecurityGuard::HWP5_FLAG_DISTRIBUTION/);
  assert.match(ole2, /ConsorsOfficeError::EncryptedDocumentUnsupported\(/);
  assert.equal(/serialize.*distribution|write.*distribution/i.test(ole2 + preflight), false, "the codec only reads or rejects distribution documents");
});

test("the parity row records the implementation with source evidence and the summary remains consistent", () => {
  const markdown = read("docs/parity/hwp.md");
  const line = markdown.split(/\r?\n/).find((entry) => entry.startsWith("| 보안 | 배포용 문서로 저장 |"));
  assert.ok(line, "the 보안 ▸ 배포용 문서로 저장 row exists");
  const cells = line.slice(1, -1).split("|").map((cell) => cell.trim());
  assert.equal(cells.length, 6);
  assert.deepEqual(cells.slice(0, 4), ["보안", "배포용 문서로 저장", "—", "일부"]);
  for (const token of [
    "PD-1117",
    "apps/hwp-studio/index.html",
    "save-distribution",
    "saveAsDistribution",
    "crates/consorsoffice-app/src/hwp_session.rs",
    "exportHwpDistribution",
    "serialize_document_to_hwp5_distribution",
    "SerializeFormat::Hwp5Distribution",
    "ViewText",
    "ole2_codec.rs",
    "HWP5_FLAG_DISTRIBUTION",
    "비밀번호 없이",
  ]) {
    assert.ok(cells.join(" | ").includes(token), `row names ${token}`);
  }
  assert.deepEqual(checkParitySummary(REPO), []);
});
