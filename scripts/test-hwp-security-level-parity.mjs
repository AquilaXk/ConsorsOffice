// HWP 보안 ▸ 문서 암호 변경 및 해제 ▸ 보안 수준 표시 parity row: the official dialog shows the
// document's security level (`보안 종류`) and offers 보안 수준 보통·높음, but the pinned engine
// exposes only fixed password exports (HWP5 EncryptVersion 4 and HWPX ODF AES-256-CBC) with no
// level argument, reader or method, and the editor dialogs and shell carry only the password and a
// boolean. The row stays 없음 and records the source evidence without faking a level.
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
  const mod = await import(pathToFileURL(path.join(REPO, "vendor/rhwp-core/rhwp.js")).href);
  mod.initSync({ module: fs.readFileSync(path.join(REPO, "vendor/rhwp-core/rhwp_bg.wasm")) });
  return mod;
}

test("rhwp exposes fixed password exports and openWithPassword but no security-level API", async () => {
  const dts = read("vendor/rhwp-core/rhwp.d.ts");
  const methods = [...new Set([...dts.matchAll(/^    (?:static )?([A-Za-z0-9_]+)\(/gm)].map((match) => match[1]))];
  assert.deepEqual(
    methods.filter((name) => /password|encrypt/i.test(name)).sort((a, b) => a.localeCompare(b)),
    [
      "exportHwpWithPassword",
      "exportHwpWithPasswordAndReport",
      "exportHwpxWithPassword",
      "exportHwpxWithPasswordAndReport",
      "openWithPassword",
    ].sort((a, b) => a.localeCompare(b)),
  );
  assert.deepEqual(methods.filter((name) => /security|encryptversion|encryptionlevel/i.test(name)), []);
  assert.match(dts, /문서를 HWP5 EncryptVersion 4 비밀번호 문서로 내보낸다\./);
  assert.match(dts, /문서를 ODF AES-256-CBC\/PBKDF2 비밀번호 보호 HWPX로 내보낸다\./);
  assert.match(dts, /HWP5 EncryptVersion 4, 압축 HWP3와 ODF AES-256-CBC HWPX를 지원한다\./);
  assert.match(dts, /exportHwpWithPassword\(password: string\): Uint8Array;/);
  assert.match(dts, /exportHwpxWithPassword\(password: string\): Uint8Array;/);
  assert.match(dts, /static openWithPassword\(data: Uint8Array, password: string\): HwpDocument;/);

  const engine = await loadEngine();
  const doc = engine.HwpDocument.createEmpty();
  doc.createBlankDocument();
  try {
    for (const name of [
      "exportHwpWithPassword",
      "exportHwpWithPasswordAndReport",
      "exportHwpxWithPassword",
      "exportHwpxWithPasswordAndReport",
    ]) {
      assert.equal(typeof doc[name], "function", `${name} exists in the pinned engine`);
      assert.equal(doc[name].length, 1, `${name} takes only the password`);
    }
    assert.equal(typeof engine.HwpDocument.openWithPassword, "function");
    assert.equal(engine.HwpDocument.openWithPassword.length, 2, "openWithPassword takes data and password only");
    for (const name of [
      "getSecurityLevel",
      "setSecurityLevel",
      "securityLevel",
      "encryptVersion",
      "getEncryptVersion",
      "setEncryptVersion",
      "exportHwpWithPasswordAndLevel",
      "exportWithSecurityLevel",
    ]) {
      assert.equal(typeof doc[name], "undefined", `${name} must not exist in the pinned engine`);
    }
  } finally {
    doc.free();
  }
});

test("the HWP editor security menu, password dialogs and shell carry only a password and a boolean", () => {
  const html = read("apps/hwp-studio/index.html");
  const start = html.indexOf('data-menu="security"');
  const end = html.indexOf("<!-- ── 검토 ── -->", start);
  assert.ok(start >= 0 && end > start, "the 보안 menu block exists");
  const security = html.slice(start, end);
  for (const cmd of ["file:set-password", "file:change-password", "file:convert-editable"]) {
    assert.ok(security.includes(`data-cmd="${cmd}"`), `${cmd} is in the security menu`);
  }
  assert.equal(/보안\s*수준|보안\s*종류|security[-_ ]?level|encrypt[-_]?version/i.test(security), false);
  assert.equal(/data-cmd="[^"]*(?:security[-_]?level|encrypt[-_]?version)[^"]*"/i.test(security), false);

  const changeDialog = read("apps/hwp-studio/src/embed/password-change-dialog.ts");
  for (const label of ["현재 암호", "새 암호", "암호 확인", "암호 변경", "암호 해제"]) {
    assert.ok(changeDialog.includes(label), `the change dialog has ${label}`);
  }
  assert.equal(/보안\s*수준|보안\s*종류|security\s*level|securityLevel|\b보통\b|\b높음\b/i.test(changeDialog), false);

  const savePassword = read("apps/hwp-studio/src/embed/save-password.ts");
  assert.equal(/보안\s*수준|보안\s*종류|security\s*level|securityLevel|\blevel\b/i.test(savePassword), false);
  assert.match(savePassword, /wasm\.exportHwpWithPassword\(secret\)/);
  assert.match(savePassword, /wasm\.exportHwpxWithPassword\(secret\)/);
  assert.equal(/export(?:Hwp|Hwpx)WithPassword\([^)]*,/.test(savePassword), false, "no level argument is passed");

  const main = read("apps/hwp-studio/src/main.ts");
  assert.match(main, /return \{ passwordProtected: wasm\.requiresPasswordForSave, passwordSet: savePassword\.isSet\(wasm\) \};/);
  assert.equal(/보안\s*수준|보안\s*종류|security\s*level|securityLevel/i.test(main), false);
  const router = read("apps/hwp-studio/src/embed/rpc-router.ts");
  assert.match(router, /getSaveProtection\(\): Promise<\{ passwordProtected: boolean; passwordSet: boolean \}>;/);
  assert.equal(/보안\s*수준|보안\s*종류|security\s*level|securityLevel/i.test(router), false);

  const session = read("crates/consorsoffice-app/ui/hwp-session.js");
  assert.match(session, /return \{ opened: state\.passwordProtected, set \};/);
  assert.equal(/보안\s*수준|보안\s*종류|security\s*level|securityLevel/i.test(session), false);
  const host = read("crates/consorsoffice-app/ui/hwp-host.js");
  assert.match(host, /const method = \(format === "hwpx" \? "exportHwpx" : "exportHwp"\) \+ \(protectedBytes \? "Protected" : ""\);/);
  assert.equal(/보안\s*수준|보안\s*종류|security\s*level|securityLevel/i.test(host), false);

  const layout = read("crates/consorsoffice-desktop/src/native_menu/layout/hwp.rs");
  assert.match(layout, /const SECURITY_HWP: MenuSpec = menu\([\s\S]*?"file:set-password",[\s\S]*?"file:change-password",[\s\S]*?"file:convert-editable",[\s\S]*?\);/);
  assert.equal(/보안\s*수준|보안\s*종류|security[-_]?level|encrypt[-_]?version/i.test(layout), false);
  const items = read("crates/consorsoffice-desktop/src/native_menu/items_hwp.rs");
  assert.equal(/보안\s*수준|보안\s*종류|security[-_]?level|encrypt[-_]?version/i.test(items), false);
  const native = read("crates/consorsoffice-app/ui/native-menu-hwp.js");
  assert.equal(/보안\s*수준|보안\s*종류|security[-_]?level|encrypt[-_]?version/i.test(native), false);
});

test("the parity row stays 없음 with source evidence and the summary remains consistent", () => {
  const markdown = read("docs/parity/hwp.md");
  const line = markdown.split(/\r?\n/).find((entry) => entry.startsWith("| 보안 | 문서 암호 변경 및 해제 ▸ 보안 수준 표시 |"));
  assert.ok(line, "the 보안 ▸ 문서 암호 변경 및 해제 ▸ 보안 수준 표시 row exists");
  const cells = line.slice(1, -1).split("|").map((cell) => cell.trim());
  assert.equal(cells.length, 6);
  assert.deepEqual(cells.slice(0, 4), ["보안", "문서 암호 변경 및 해제 ▸ 보안 수준 표시", "—", "없음"]);
  for (const token of [
    "PD-432",
    "PD-566",
    "apps/hwp-studio/src/embed/password-change-dialog.ts",
    "apps/hwp-studio/src/embed/save-password.ts",
    "apps/hwp-studio/src/embed/rpc-router.ts",
    "apps/hwp-studio/src/main.ts",
    "crates/consorsoffice-app/ui/hwp-session.js",
    "vendor/rhwp-core/rhwp.d.ts",
    "exportHwpWithPassword",
    "exportHwpxWithPassword",
    "EncryptVersion 4",
    "ODF AES-256-CBC",
    "openWithPassword",
    "PasswordChange",
    "getSaveProtection",
    "passwordSet",
    "보안 수준 보통",
    "보안 수준 높음",
    "한/글 2007",
    "대체물 없이",
  ]) {
    assert.ok(cells.join(" | ").includes(token), `row names ${token}`);
  }
  assert.match(markdown, /자세한 정보의 `보안 종류`는 현재 문서에 설정된 보안 수준을 표시하고 `보안 수준 보통`·`보안 수준 높음`을 고르며/);
  assert.deepEqual(checkParitySummary(REPO), []);
});
