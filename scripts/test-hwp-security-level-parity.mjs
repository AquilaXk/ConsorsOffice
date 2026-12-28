// HWP 보안 ▸ 문서 암호 변경 및 해제 ▸ 보안 수준 표시 parity: the editor session reads the opened
// document's encryption strength (보통 AES-128 / 높음 AES-256), carries it through getSaveProtection,
// lets 문서 암호 변경 및 해제 choose it, and writes the matching encrypted HWP/HWPX bytes.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkParitySummary } from "./parity-summary-rule.mjs";
import { readText } from "./test-support/read-text.mjs";
import { loadNativeHwpEngine } from "./test-support/native-hwp-client.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));

test("the HWP editor session exposes security level reading, selection and encryption strength", async () => {
  const sessionRs = read("crates/consorsoffice-app/src/hwp_session.rs");
  const methods = [
    ...new Set(
      [...sessionRs.matchAll(/^\s*((?:"[A-Za-z0-9_]+"(?:\s*\|\s*"[A-Za-z0-9_]+")*))\s*=>/gm)]
        .flatMap((match) => [...match[1].matchAll(/"([A-Za-z0-9_]+)"/g)].map((m) => m[1])),
    ),
  ];
  assert.deepEqual(
    methods.filter((name) => /password|encrypt|protected/i.test(name)).sort((a, b) => a.localeCompare(b)),
    ["clearSavePassword", "exportHwpProtected", "exportHwpxProtected", "setSavePassword", "verifyProtectedBytes"].sort((a, b) => a.localeCompare(b)),
  );
  const engineSessionRs = read("crates/consorsoffice-formats/src/hwp_engine/session.rs");
  assert.match(engineSessionRs, /pub enum HwpSecurityLevel/);
  assert.match(engineSessionRs, /security_level: Option<HwpSecurityLevel>/);
  const engineMod = read("crates/consorsoffice-formats/src/hwp_engine/mod.rs");
  assert.match(engineMod, /fn detect_hwp_security_level/);

  const engine = await loadNativeHwpEngine();
  const doc = engine.HwpDocument.createBlank();
  try {
    assert.equal(doc.getSaveProtection().securityLevel, "high", "a plain document reports the default 높음");
    const normal = doc.setSavePassword("normal-pass", undefined, "normal");
    assert.equal(normal.securityLevel, "normal");
    assert.equal(doc.getSaveProtection().securityLevel, "normal");
    const normalHwp = doc.exportHwpWithPassword("normal-pass");
    const normalHwpx = doc.exportHwpxWithPassword("normal-pass");
    const normalHwpReopened = engine.HwpDocument.newWithPassword(normalHwp, "normal-pass");
    assert.equal(normalHwpReopened.getSaveProtection().securityLevel, "normal", "the HWP header records AES-128");
    normalHwpReopened.free();
    const normalHwpxReopened = engine.HwpDocument.newWithPassword(normalHwpx, "normal-pass");
    assert.equal(normalHwpxReopened.getSaveProtection().securityLevel, "normal", "the HWPX manifest records AES-128");
    normalHwpxReopened.free();

    const high = doc.setSavePassword("high-pass-1", "normal-pass", "high");
    assert.equal(high.securityLevel, "high");
    const highHwp = doc.exportHwpWithPassword("high-pass-1");
    const highHwpx = doc.exportHwpxWithPassword("high-pass-1");
    assert.notDeepEqual(Buffer.from(normalHwp), Buffer.from(highHwp), "보통 and 높음 write different HWP encryption");
    assert.notDeepEqual(Buffer.from(normalHwpx), Buffer.from(highHwpx), "보통 and 높음 write different HWPX encryption");
    const highHwpReopened = engine.HwpDocument.newWithPassword(highHwp, "high-pass-1");
    assert.equal(highHwpReopened.getSaveProtection().securityLevel, "high", "the HWP header records AES-256");
    highHwpReopened.free();
    const highHwpxReopened = engine.HwpDocument.newWithPassword(highHwpx, "high-pass-1");
    assert.equal(highHwpxReopened.getSaveProtection().securityLevel, "high", "the HWPX manifest records AES-256");
    highHwpxReopened.free();
    assert.throws(() => doc.setSavePassword("other-pass", "wrong-pass", "normal"), undefined, "the current password is checked");
    assert.equal(doc.getSaveProtection().securityLevel, "high", "a refused change keeps the level");
  } finally {
    doc.free();
  }
});

test("a document opened with its password keeps it in the session for the current-password check and clears it after change", async () => {
  const engine = await loadNativeHwpEngine();
  const source = engine.HwpDocument.createBlank();
  source.setSavePassword("opened-pass", undefined, "normal");
  const bytes = source.exportHwpWithPassword("opened-pass");
  source.free();
  const opened = engine.HwpDocument.newWithPassword(bytes, "opened-pass");
  try {
    assert.equal(opened.getSaveProtection().securityLevel, "normal");
    assert.throws(() => opened.setSavePassword("next-pass-1", "wrong-pass", "high"), undefined, "a wrong current password is refused");
    const changed = opened.setSavePassword("next-pass-1", undefined, "high");
    assert.equal(changed.securityLevel, "high");
    const next = opened.exportHwpWithPassword("next-pass-1");
    assert.throws(() => engine.HwpDocument.newWithPassword(next, "opened-pass"), undefined, "the opened password is replaced");
    const reopened = engine.HwpDocument.newWithPassword(next, "next-pass-1");
    assert.equal(reopened.getSaveProtection().securityLevel, "high");
    reopened.free();
    assert.throws(() => opened.clearSavePassword("wrong-pass"), undefined, "clear checks a supplied current password");
    opened.clearSavePassword("next-pass-1");
    assert.equal(opened.getSaveProtection().passwordSet, false);
    opened.clearSavePassword();
    assert.equal(opened.getSaveProtection().passwordSet, false);
  } finally {
    opened.free();
  }
});

test("the password change dialog shows 보안 수준 보통·높음 and the bridge carries the level to the session", () => {
  const changeDialog = read("apps/hwp-studio/src/embed/password-change-dialog.ts");
  for (const label of ["현재 암호", "새 암호", "암호 확인", "암호 변경", "암호 해제", "보안 수준", "보통", "높음"]) {
    assert.ok(changeDialog.includes(label), `the change dialog has ${label}`);
  }
  assert.match(changeDialog, /dialog-select/);
  const savePassword = read("apps/hwp-studio/src/embed/save-password.ts");
  assert.match(savePassword, /securityLevel/);
  assert.match(savePassword, /setSavePassword\(candidate\.next, candidate\.current \?\? undefined, candidate\.securityLevel \?\? securityLevel\)/);
  const bridge = read("apps/hwp-studio/src/core/wasm-bridge.ts");
  assert.match(bridge, /async getSaveProtection\(\): Promise<\{[^}]*securityLevel/);
  assert.match(bridge, /async setSavePassword\(\s*password: string,\s*currentPassword\?: string,\s*securityLevel\?: 'normal' \| 'high'/);
  const router = read("apps/hwp-studio/src/embed/rpc-router.ts");
  assert.match(router, /getSaveProtection\(\): Promise<\{[^}]*securityLevel/);
  assert.match(read("crates/consorsoffice-app/src/hwp_session.rs"), /"securityLevel": p\.security_level\.as_str\(\)/);
});

test("the parity rows and summary reflect the implemented security level and opened-password check", () => {
  const markdown = read("docs/parity/hwp.md");
  const line = markdown.split(/\r?\n/).find((entry) => entry.startsWith("| 보안 | 문서 암호 변경 및 해제 ▸ 보안 수준 표시 |"));
  assert.ok(line, "the 보안 ▸ 문서 암호 변경 및 해제 ▸ 보안 수준 표시 row exists");
  const cells = line.slice(1, -1).split("|").map((cell) => cell.trim());
  assert.equal(cells.length, 6);
  assert.equal(cells[3], "일부");
  for (const token of ["PD-1115", "password-change-dialog.ts", "save-password.ts", "wasm-bridge.ts", "HwpSecurityLevel", "AES-128", "AES-256", "보안 수준 보통", "보안 수준 높음"]) {
    assert.ok(cells.join(" | ").includes(token), `row names ${token}`);
  }
  const opened = markdown.split(/\r?\n/).find((entry) => entry.startsWith("| 보안 | 문서 암호 변경 및 해제 ▸ 열 때 입력한 현재 암호 확인 |"));
  assert.ok(opened, "the opened-password row exists");
  const openedCells = opened.slice(1, -1).split("|").map((cell) => cell.trim());
  assert.equal(openedCells[3], "같음");
  assert.ok(openedCells.join(" | ").includes("PD-1115"));
  assert.deepEqual(checkParitySummary(REPO), []);
});
