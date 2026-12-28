// HWP 파일 ▸ 새 탭 패리티 행: 편집기 파일 메뉴의 `file:new-tab`(Ctrl+T)과 문서 탭 줄이
// 한 편집기 창 안의 문서 탭을 만든다. 셸의 `새 문서`는 여전히 새 창을 열고, 탭은 메모리에만
// 보관한다. 이 시험은 패리티 행·편집기·셸·네이티브 메뉴·요약 표가 그 사실과 맞는지 확인한다.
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

test("한글 파일 ▸ 새 탭 행은 구현과 탭 메모리 보관 한계를 기록한다", () => {
  const row = hwpRow("새 탭");
  assert.ok(row, "파일 ▸ 새 탭 row exists");
  assert.equal(row.ours, "새 탭");
  assert.equal(row.status, "일부");
  for (const token of [
    "apps/hwp-studio/index.html",
    "apps/hwp-studio/src/command/missing-bundle.ts",
    "crates/consorsoffice-desktop/src/native_menu/layout/hwp.rs",
    "crates/consorsoffice-desktop/src/native_menu/items_hwp.rs",
    "crates/consorsoffice-app/ui/native-menu-hwp.js",
    "PD-1116",
  ]) {
    assert.ok(`${row.evidence} ${row.memo}`.includes(token), `row names ${token}`);
  }
  assert.match(row.memo, /file:new-tab/);
  assert.match(row.memo, /#document-tab-bar/);
  assert.match(row.memo, /메모리에 보관/);
  assert.match(row.memo, /다시 열면 복원되지 않고/);
});

test("HWP 편집기 파일 메뉴와 문서 탭 줄은 편집기 명령으로 새 탭을 연다", () => {
  const html = read("apps/hwp-studio/index.html");
  const fileStart = html.indexOf('<div class="menu-item" data-menu="file">');
  const fileEnd = html.indexOf("<!-- ── 편집 ── -->", fileStart);
  assert.ok(fileStart >= 0 && fileEnd > fileStart, "the 파일 menu block exists");
  const fileMenu = html.slice(fileStart, fileEnd);
  assert.ok(fileMenu.includes('data-shell-cmd="new"'));
  assert.ok(fileMenu.includes('data-cmd="file:new-tab"'), "새 탭 is an editor command");
  assert.ok(fileMenu.includes('data-cmd="file:document-madang"'), "문서마당 is an editor command");
  assert.match(fileMenu, /<span class="md-label">새 탭<\/span><span class="md-shortcut">Ctrl\+T<\/span>/);
  assert.match(html, /<div id="document-tab-bar"[^>]*role="tablist"/);
  assert.match(html, /<div id="document-tab-list" class="doc-tab-strip"><\/div>/);

  const bundle = read("apps/hwp-studio/src/command/missing-bundle.ts");
  for (const token of [
    "export const newTabCommand",
    "async function newTab(",
    "async function switchTab(",
    "async function closeTab(",
    "async function storeActiveTab(",
    "services.wasm.exportHwp()",
    "create-new-document:done",
    "open-document-bytes:done",
  ]) {
    assert.ok(bundle.includes(token), `missing-bundle has ${token}`);
  }
  const pipeline = read("apps/hwp-studio/src/embed/open-pipeline.ts");
  assert.match(pipeline, /eventBus\.emit\('create-new-document:done'/);
  const main = read("apps/hwp-studio/src/main.ts");
  assert.ok(main.includes("newTabCommand"));
  assert.ok(main.includes("templateGalleryCommand"));

  const shellMenu = read("apps/hwp-studio/src/embed/shell-menu.ts");
  const commands = /export const SHELL_COMMANDS = \[([\s\S]*?)\] as const;/.exec(shellMenu)?.[1] ?? "";
  assert.ok(commands.includes("'new'"));
  assert.equal(commands.includes("new-tab"), false, "the shell command whitelist stays unchanged");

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

test("셸과 네이티브 메뉴는 새 탭을 한글 창 메뉴에만 둔다", () => {
  const windows = read("crates/consorsoffice-desktop/src/windows.rs");
  assert.match(windows, /one window per document/);
  assert.match(windows, /PD-088/);
  const windowCommands = read("crates/consorsoffice-desktop/src/window_commands.rs");
  assert.match(windowCommands, /pub fn create_new_window\(/);
  assert.match(windowCommands, /pub async fn open_document_window\(/);

  const hwpLayout = read("crates/consorsoffice-desktop/src/native_menu/layout/hwp.rs");
  const fileMenu = /const FILE_HWP: MenuSpec = menu\(([\s\S]*?)\n\);/.exec(hwpLayout)?.[1] ?? "";
  assert.ok(fileMenu.includes('"file:new"'), "the Hangul native 파일 menu has 새 문서");
  assert.ok(fileMenu.includes('"file:new-tab"'), "the Hangul native 파일 menu has 새 탭");
  assert.ok(fileMenu.includes('"file:document-madang"'), "the Hangul native 파일 menu has 문서마당");
  assert.match(read("crates/consorsoffice-desktop/src/native_menu/items_hwp.rs"), /editor\("file:new-tab", "새 탭"\)/);
  assert.match(read("crates/consorsoffice-app/ui/native-menu-hwp.js"), /"file:new-tab": "file:new-tab"/);
  assert.equal(/file:new-tab|new-tab|"새 탭"/.test(read("crates/consorsoffice-app/ui/shell-chrome.js")), false, "the shared shell table has no new-tab entry");
  const policy = read("docs/policy-decisions.md");
  assert.match(policy, /PD-1116/);
  assert.match(policy, /문서 탭/);
});

test("HWP 편집기는 단일 WASM 문서 핸들이며 탭 상태는 편집기 명령 계층에 있다", () => {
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
  const createNew = /async function createNewDocument\(([^)]*)\): Promise<boolean> \{([\s\S]*?)\n  \}/.exec(pipeline)?.[0] ?? "";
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
