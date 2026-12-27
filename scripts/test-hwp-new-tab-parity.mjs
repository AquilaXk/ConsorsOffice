// HWP 파일 ▸ 새 탭 패리티 행: 데스크톱 셸은 창 하나에 문서 하나이고(PD-088), 한글 편집기는
// 단일 iframe과 WASM 문서 핸들 하나로 현재 문서를 바꿔치기하며 탭·다중 문서 API가 없다.
// 이 시험은 패리티 행이 그 판정과 근거를 유지하는지, 새 탭 명령이 편집기·셸·네이티브 메뉴에
// 들어오지 않았는지, 요약 표가 행 수와 어긋나지 않는지 확인한다.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkParitySummary } from "./parity-summary-rule.mjs";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));

function hwpRow(command) {
  const md = read("docs/parity/hwp.md");
  for (const line of md.split(/\r?\n/)) {
    if (!line.startsWith("| ")) continue;
    const cells = line.slice(2, -2).split("|").map((cell) => cell.trim());
    if (cells.length === 6 && cells[0] === "파일" && cells[1] === command) {
      return { ours: cells[2], status: cells[3], evidence: cells[4], memo: cells[5] };
    }
  }
  return null;
}

test("한글 파일 ▸ 새 탭 행은 없음과 창 하나·문서 하나 근거를 유지한다", () => {
  const row = hwpRow("새 탭");
  assert.ok(row, "파일 ▸ 새 탭 row exists");
  assert.equal(row.ours, "—");
  assert.equal(row.status, "없음");
  for (const token of [
    "apps/hwp-studio/index.html",
    "apps/hwp-studio/src/embed/rpc-router.ts",
    "crates/consorsoffice-app/src/hwp_session.rs",
    "crates/consorsoffice-desktop/src/windows.rs",
    "PD-088",
    "openDocumentWindow",
    "create_new_window",
    "createBlankDocument",
    "createNewDocument",
    "wasm.createNewDocument()",
    "sheet-tab-bar",
  ]) {
    assert.ok(`${row.evidence} ${row.memo}`.includes(token), `row names ${token}`);
  }
  assert.match(row.memo, /새 문서/);
  assert.match(row.memo, /탭·다중 문서 세션 API가 없고/);
});

test("HWP 편집기와 셸의 새 문서 경로는 새 창을 열고 새 탭 명령이 없다", () => {
  const html = read("apps/hwp-studio/index.html");
  const fileStart = html.indexOf('<div class="menu-item" data-menu="file">');
  const fileEnd = html.indexOf("<!-- ── 편집 ── -->", fileStart);
  assert.ok(fileStart >= 0 && fileEnd > fileStart, "the 파일 menu block exists");
  const fileMenu = html.slice(fileStart, fileEnd);
  assert.ok(fileMenu.includes('data-shell-cmd="new"'));
  assert.equal(/새 탭|new-tab|file:new-tab/.test(fileMenu), false, "no new-tab item in the 파일 menu");
  assert.equal(/role="tablist"|doc-tab|tab-strip|tab-bar/.test(html), false, "the editor page has no document tab strip");

  const shellMenu = read("apps/hwp-studio/src/embed/shell-menu.ts");
  const commands = /export const SHELL_COMMANDS = \[([\s\S]*?)\] as const;/.exec(shellMenu)?.[1] ?? "";
  assert.ok(commands.includes("'new'"));
  assert.equal(commands.includes("new-tab"), false);

  const host = read("crates/consorsoffice-app/ui/hwp-host.js");
  assert.match(host, /el\.id = "hwp-frame";/);
  assert.equal(host.includes("new-tab"), false, "the shell command whitelist has no new-tab");
  assert.match(read("crates/consorsoffice-app/ui/shell-chrome.js"), /case "new": return report\(actions\.newDocument\?\.\(\)\);/);
  assert.match(read("crates/consorsoffice-app/ui/app.js"), /newDocument: \(\) => windowBridge\.newDocument\("HWP"\)/);
  const bridge = read("crates/consorsoffice-app/ui/window-bridge.js");
  const newDocument = /async function newDocument\(kind, recoverId\) \{([\s\S]*?)\n    \}/.exec(bridge)?.[1] ?? "";
  assert.ok(newDocument.includes('shell("openDocumentWindow"'), "newDocument opens a desktop window");
  assert.ok(newDocument.includes("openPopup(wanted"), "the serve mode falls back to a popup window");
});

test("셸과 네이티브 메뉴는 한 창에 문서 하나이며 새 탭 항목이 없다", () => {
  const windows = read("crates/consorsoffice-desktop/src/windows.rs");
  assert.match(windows, /one window per document/);
  assert.match(windows, /PD-088/);
  const windowCommands = read("crates/consorsoffice-desktop/src/window_commands.rs");
  assert.match(windowCommands, /pub fn create_new_window\(/);
  assert.match(windowCommands, /pub async fn open_document_window\(/);

  const hwpLayout = read("crates/consorsoffice-desktop/src/native_menu/layout/hwp.rs");
  const fileMenu = /const FILE_HWP: MenuSpec = menu\(([\s\S]*?)\n\);/.exec(hwpLayout)?.[1] ?? "";
  assert.ok(fileMenu.includes('"file:new"'), "the Hangul native 파일 menu has 새 문서");
  for (const rel of [
    "crates/consorsoffice-desktop/src/native_menu/layout/hwp.rs",
    "crates/consorsoffice-desktop/src/native_menu/items_hwp.rs",
    "crates/consorsoffice-desktop/src/native_menu/items.rs",
    "crates/consorsoffice-app/ui/native-menu-hwp.js",
    "crates/consorsoffice-app/ui/shell-chrome.js",
  ]) {
    const source = read(rel);
    assert.equal(/file:new-tab|new-tab|"새 탭"/.test(source), false, `${rel} has no new-tab entry`);
  }
  const policy = read("docs/policy-decisions.md");
  assert.match(policy, /한 창 안의 문서 탭 줄/);
  assert.match(policy, /문서마다 개별 창/);
});

test("HWP 편집기는 단일 WASM 문서 핸들이며 탭·다중 문서 API가 없다", () => {
  const router = read("apps/hwp-studio/src/embed/rpc-router.ts");
  assert.match(router, /createBlankDocument\(skipUnsavedGuard: boolean\): Promise<\{ pageCount: number \}>;/);
  assert.match(router, /loadFile\(/);
  assert.equal(/\b(?:openTab|closeTab|switchTab|createTab|listTabs|activeTab|listDocuments)\b/.test(router), false);

  const main = read("apps/hwp-studio/src/main.ts");
  assert.match(main, /const wasm = new WasmBridge\(shellHwpRpcBridge\);/);
  const rpc = /async createBlankDocument\(skipUnsavedGuard\) \{([\s\S]*?)\n    \},/.exec(main)?.[1] ?? "";
  assert.match(rpc, /canReplaceCurrentDocument\(skipUnsavedGuard\)/);
  assert.match(rpc, /await createNewDocument\(\);/);
  assert.match(rpc, /return \{ pageCount: wasm\.pageCount \};/);
  assert.equal(/\b(?:openTab|switchTab|createTab|activeTab)\s*\(/.test(main), false);

  const pipeline = read("apps/hwp-studio/src/embed/open-pipeline.ts");
  const createNew = /async function createNewDocument\(\): Promise<void> \{([\s\S]*?)\n  \}/.exec(pipeline)?.[1] ?? "";
  assert.match(createNew, /wasm\.createNewDocument\(\)/);

  const sessionRs = read("crates/consorsoffice-app/src/hwp_session.rs");
  const methods = [...sessionRs.matchAll(/^\s*"([A-Za-z][A-Za-z0-9_]*)"\s*=>/gm)].map((match) => match[1]);
  assert.ok(methods.includes("createBlank"), "hwp_session createBlank op is present");
  assert.equal(methods.some((name) => /^(?:openTab|closeTab|switchTab|createTab|listTabs|listDocuments|activeDocument)$/i.test(name)), false);

  const session = read("crates/consorsoffice-app/ui/hwp-session.js");
  assert.match(session, /One autosave record per window/);
  assert.match(session, /if \(windowId\) return "hwp-" \+ windowId;/);
  const ui = read("crates/consorsoffice-app/ui/index.html");
  assert.ok(ui.includes('id="sheet-tab-bar"'), "the sheet tab bar belongs to the workbook");
  assert.equal(/id="doc-tab-bar"|doc-tab-strip|document-tab-bar/.test(ui), false, "the shell has no document tab bar");
});

test("패리티 요약 표가 한글 행과 일치한다", () => {
  assert.deepEqual(checkParitySummary(REPO), []);
});
