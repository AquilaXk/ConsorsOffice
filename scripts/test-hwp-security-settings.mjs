import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";
import { loadNativeHwpEngine } from "./test-support/native-hwp-client.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));
const stripComments = (source) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

test("the tool menu carries 개인 정보 보호 and 문서 보안 설정 and the registry registers them", () => {
  const html = read("apps/hwp-studio/index.html");
  assert.match(html, /data-cmd="tool:privacy-protection"/);
  assert.match(html, /data-cmd="tool:document-security"/);
  assert.ok(html.indexOf('data-cmd="tool:privacy-protection"') > html.indexOf('data-cmd="tool:skin-settings"'));
  const main = read("apps/hwp-studio/src/main.ts");
  assert.match(main, /import \{ documentSecurityCommand, privacyProtectionCommand \} from '\.\/command\/security-settings\.ts';/);
  assert.match(main, /registry\.registerAll\(\[[^\]]*privacyProtectionCommand[^\]]*documentSecurityCommand[^\]]*\]\);/);
});

test("the security dialogs use the engine scan, redact and sanitize actions and persist the level", () => {
  const source = stripComments(read("apps/hwp-studio/src/command/security-settings.ts"));
  assert.match(source, /export const PRIVACY_PROTECTION_COMMAND_ID = 'tool:privacy-protection';/);
  assert.match(source, /export const DOCUMENT_SECURITY_COMMAND_ID = 'tool:document-security';/);
  assert.match(source, /class PrivacyProtectionDialog extends ModalDialog/);
  assert.match(source, /class DocumentSecurityDialog extends ModalDialog/);
  for (const text of ["개인 정보 보호", "보호 문자", "개인 정보 찾기", "문서 보안 설정", "보안 수준", "높음", "낮음(권장하지 않음)", "문서 검사"]) {
    assert.ok(source.includes(text), `security dialogs have ${text}`);
  }
  for (const unsupported of ["표시 형식 선택", "개인 정보 보호 암호 변경", "선택 글자 보호", "개인 정보 보호 해제"]) {
    assert.equal(source.includes(unsupported), false, `no dummy control for ${unsupported}`);
  }
  assert.match(source, /scanThreats\(\)/);
  assert.match(source, /runHwpctlAction\('RedactPii'/);
  assert.match(source, /runHwpctlAction\('SanitizeDocument'/);
  assert.match(source, /set_id: 'RedactPii'/);
  assert.match(source, /set_id: 'SanitizeDocument'/);
  assert.match(source, /Deep: true/);
  assert.match(source, /userSettings\.setSecurityLevel\(this\.level\)/);
  assert.equal((source.match(/orderDialogFooterCancelFirst\(this\.dialog\)/g) ?? []).length, 2, "both security dialogs enforce 취소→확인 footer order");
  const settings = read("apps/hwp-studio/src/upstream/core/user-settings.ts");
  assert.match(settings, /export type SecurityLevel = 'high' \| 'low';/);
  assert.match(settings, /getSecuritySettings\(\): SecuritySettings/);
  assert.match(settings, /setSecurityLevel\(level: SecurityLevel\)/);
  assert.match(settings, /security: \{\s*level: parsed\.security\?\.level === 'low' \? 'low' : 'high',\s*\}/);
  const bridge = read("apps/hwp-studio/src/core/wasm-bridge.ts");
  assert.match(bridge, /async scanThreats\(\)/);
  assert.match(bridge, /op: 'scanThreats'/);
  assert.match(bridge, /async runHwpctlAction\(action: string, paramsJson\?: string\)/);
  assert.match(bridge, /op: 'runHwpctlAction'/);
});

test("the engine scans PII, redacts it through RedactPii and accepts SanitizeDocument", async () => {
  const engine = await loadNativeHwpEngine();
  const doc = engine.HwpDocument.createBlank();
  try {
    doc.executeCommandJson(JSON.stringify({
      InsertText: { section: 0, paragraph: 0, char_offset: 0, text: "주민번호 800101-1234560, 전화 010-1234-5678" },
    }));
    const before = JSON.parse(doc.scanThreatsJson());
    assert.ok(before.piiMatches.length >= 2, "scan finds the RRN and phone number");
    const redacted = doc.runHwpctlAction('RedactPii', JSON.stringify({
      set_id: 'RedactPii',
      items: { Replacement: '***' },
    }));
    assert.equal(redacted, true);
    const after = JSON.parse(doc.scanThreatsJson());
    assert.equal(after.piiMatches.length, 0, "no PII remains after RedactPii");
    const text = doc.getTextRange(0, 0, 0, 200);
    assert.ok(text.includes('***'));
    assert.equal(text.includes('800101-1234560'), false);
    assert.equal(text.includes('010-1234-5678'), false);
    const sanitized = doc.runHwpctlAction('SanitizeDocument', JSON.stringify({
      set_id: 'SanitizeDocument',
      items: { Deep: true, StripMetadata: true, ClearFields: false, StripHeadersFooters: false },
    }));
    assert.equal(typeof sanitized, "boolean");
  } finally {
    doc.free();
  }
});

test("the parity row records the implemented tool menu items and the unsupported official options", () => {
  const markdown = read("docs/parity/hwp.md");
  const line = markdown.split(/\r?\n/).find((entry) => entry.startsWith("| 보안 | 개인 정보 보호·문서 보안 설정 |"));
  assert.ok(line);
  for (const token of ["일부", "PD-1114", "tool:privacy-protection", "tool:document-security", "scanThreats", "RedactPii", "SanitizeDocument", "표시 형식 선택", "개인 정보 보호 암호", "선택 글자 보호"]) {
    assert.ok(line.includes(token), `row names ${token}`);
  }
});
