import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));

test("the 도구 menu opens the skin settings dialog and the registry carries the command", () => {
  const html = read("apps/hwp-studio/index.html");
  assert.match(html, /data-cmd="tool:skin-settings"/);
  assert.ok(html.indexOf('data-cmd="tool:skin-settings"') > html.indexOf('data-cmd="tool:options"'));
  const main = read("apps/hwp-studio/src/main.ts");
  assert.match(main, /import \{ skinSettingsCommand \} from '\.\/command\/skin-settings\.ts';/);
  assert.match(main, /registry\.registerAll\(\[[^\]]*skinSettingsCommand[^\]]*\]\);/);
});

test("the skin dialog offers only the modes and skins the theme system supports and persists the choice", () => {
  const source = read("apps/hwp-studio/src/command/skin-settings.ts").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
  assert.match(source, /export const SKIN_SETTINGS_COMMAND_ID = 'tool:skin-settings';/);
  assert.match(source, /class SkinSettingsDialog extends ModalDialog/);
  assert.match(source, /super\('스킨 설정', 340\)/);
  assert.match(source, /dialog-section-title/);
  for (const text of ["모드 선택", "스킨", "라이트", "다크", "시스템 설정", "클래식", "모던", "올드스쿨"]) {
    assert.ok(source.includes(text), `dialog has ${text}`);
  }
  for (const unsupported of ["색상형", "사용자 정의 스킨", "스킨 그림", "찾아보기"]) {
    assert.equal(source.includes(unsupported), false, `no dummy control for ${unsupported}`);
  }
  assert.match(source, /setThemeMode\(mode\)/);
  assert.match(source, /setThemeSkin\(skin\)/);
  assert.match(source, /syncThemeMenu\(mode, skin\)/);
  assert.match(source, /this\.services\.eventBus\.emit\('theme-changed'/);
  assert.match(source, /this\.services\.eventBus\.emit\('document-view-changed'\)/);
  assert.match(source, /if \(!this\.confirmed\) this\.apply\(this\.initialMode, this\.initialSkin, false\)/);
  assert.match(source, /onConfirm\(\): void \{[\s\S]*this\.confirmed = true;/);
  assert.match(source, /orderDialogFooterCancelFirst\(this\.dialog\)/, "skin settings dialog enforces 취소→확인 footer order");
});

test("the user settings normalize and persist the skin and theme mode", () => {
  const settings = read("apps/hwp-studio/src/upstream/core/user-settings.ts");
  assert.match(settings, /export const THEME_SKINS: readonly ThemeSkin\[\] = \['default', 'flat', 'oldschool'\];/);
  assert.match(settings, /setThemeMode\(mode: ThemeMode\)/);
  assert.match(settings, /setThemeSkin\(skin: ThemeSkin\)/);
  const theme = read("apps/hwp-studio/src/upstream/core/theme.ts");
  assert.match(theme, /root\.dataset\.themeSkin = skin/);
  assert.match(theme, /export function setThemeSkin/);
});

test("the parity row records the implemented modes and the unsupported official parts", () => {
  const markdown = read("docs/parity/hwp.md");
  const line = markdown.split(/\r?\n/).find((entry) => entry.startsWith("| 도구 | 도구 상자·모양(스킨) |"));
  assert.ok(line);
  for (const token of ["일부", "tool:skin-settings", "PD-1114", "라이트", "다크", "시스템 설정", "클래식", "모던", "올드스쿨", "색상형", "사용자 정의 스킨", "스킨 그림"]) {
    assert.ok(line.includes(token), `row names ${token}`);
  }
});
