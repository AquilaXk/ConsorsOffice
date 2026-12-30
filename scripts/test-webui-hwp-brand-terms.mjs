import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";

// PD-545: everyday UI calls the format HWP and the editor the HWP editor, and no external
// company name or obsolete spec notice remains in UI or license documents.

const read = (rel) => readText(fileURLToPath(new URL(`../${rel}`, import.meta.url)));
const uiDir = new URL("../crates/consorsoffice-app/ui/", import.meta.url);
const DAILY_UI_FILES = [
  ...fs.readdirSync(uiDir).filter((name) => /\.(?:js|html)$/.test(name)).map((name) => `crates/consorsoffice-app/ui/${name}`),
  "apps/hwp-studio/index.html",
  "crates/consorsoffice-desktop/tauri.conf.json",
  "crates/consorsoffice-desktop/src/confirm_dialog.rs",
  "crates/consorsoffice-desktop/src/native_menu/items.rs",
  "crates/consorsoffice-desktop/src/page_screenshot.rs",
  "crates/consorsoffice-desktop/src/save_verify.rs",
  "crates/consorsoffice-app/src/doc_compare_ipc.rs",
  "crates/consorsoffice-app/src/hwp_bundle.rs",
  "crates/consorsoffice-app/src/mcp/tools.rs",
];
const COMPANY_SHORT = String.fromCharCode(0xd55c, 0xcef4);
const COMPANY_FULL = String.fromCharCode(0xd55c, 0xae00, 0xacfc, 0xcef4, 0xd3a8, 0xd130);
const FORBIDDEN_DAILY_UI = [
  /한글\s*문서/,
  /한글\s*편집기/,
  /한글\s*정보/,
  /한글\s*표준/,
  /한글\s*서식/,
  /한글\s*\(\s*HWP/,
  /한글에서\s*열어/,
  /:\s*["']한글["']/,
];

test("everyday UI carries no external product wording (PD-545)", () => {
  for (const rel of DAILY_UI_FILES) {
    const text = read(rel);
    for (const pattern of FORBIDDEN_DAILY_UI) {
      assert.equal(pattern.test(text), false, `${rel} still matches ${pattern}`);
    }
    assert.equal(text.includes(COMPANY_SHORT), false, `${rel} still carries the short company name`);
    assert.equal(text.includes(COMPANY_FULL), false, `${rel} still carries the company name`);
  }
});

test("product info dialog and license documents carry no external company name or obsolete notice", () => {
  for (const rel of [
    "crates/consorsoffice-app/ui/index.html",
    "docs-site/src/content/docs/project/license.md",
    "docs-site/src/content/docs/en/project/license.md",
    "THIRD_PARTY_NOTICES.md",
  ]) {
    const text = read(rel);
    assert.equal(text.includes(COMPANY_FULL), false, `${rel} carries no external company name`);
    assert.equal(text.includes(COMPANY_SHORT), false, `${rel} carries no short company name`);
  }
});

test("the format and editor use neutral HWP wording in the visible UI (PD-545)", () => {
  const home = read("crates/consorsoffice-app/ui/home-screen.js");
  assert.match(home, /title: "HWP 문서"/);
  assert.match(home, /HWP: "HWP 문서"/);
  const index = read("crates/consorsoffice-app/ui/index.html");
  assert.match(index, /<span class="md-label">HWP 문서 \(HWP\/HWPX\)<\/span>/);
  assert.match(index, /id="hwp-fallback-text">HWP 편집기 구성 요소/);
  const exportDialog = read("crates/consorsoffice-app/ui/export-dialog.js");
  assert.match(exportDialog, /ext: "hwpx", label: "HWPX 표준 문서 \(\.hwpx\)"/);
  assert.match(exportDialog, /ext: "hwp", label: "HWP 문서 \(\.hwp\)"/);
  const hwpHost = read("crates/consorsoffice-app/ui/hwp-host.js");
  assert.match(hwpHost, /MSG_LOADING = "HWP 편집기를 불러오는 중입니다…"/);
  const hwpSession = read("crates/consorsoffice-app/ui/hwp-session.js");
  assert.match(hwpSession, /HWPX는 일부 서식이 HWP와 다르게 저장될 수 있습니다/);
  const hwpEditorMenu = read("apps/hwp-studio/index.html");
  assert.match(hwpEditorMenu, /data-shell-cmd="about"[^>]*>.*?<span class="md-label">제품 정보<\/span>/);
  const nativeMenu = read("crates/consorsoffice-desktop/src/native_menu/items.rs");
  assert.match(nativeMenu, /item\(\s*"file:new-hwp",\s*"HWP 문서 \(HWP\/HWPX\)"/);
});
