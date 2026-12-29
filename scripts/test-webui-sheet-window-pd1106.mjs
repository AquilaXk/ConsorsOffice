import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { readText } from "./test-support/read-text.mjs";

// PD-1106: the SHEET 보기 ▸ 창 rows (새 창, 모두 정렬, 나란히 보기, 창 숨기기) stay out of scope after
// re-auditing the one-document-per-window model, the DOC-only window commands and the sheet menus.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(ROOT, rel));
const ui = (name) => fileURLToPath(new URL("../crates/consorsoffice-app/ui/" + name, import.meta.url));
const STATUSES = new Set(["같음", "일부", "없음", "범위 밖"]);

function rowsOf(markdown) {
  const rows = [];
  for (const line of markdown.split("\n")) {
    if (!line.startsWith("|")) continue;
    const cells = line.split("|").slice(1, -1).map((cell) => cell.trim());
    if (cells.length < 6 || !STATUSES.has(cells[3])) continue;
    rows.push({ group: cells[0], official: cells[1], status: cells[3], evidence: cells[4], memo: cells[5] });
  }
  return rows;
}

test("the sheet window rows stay 범위 밖 and record the PD-1106 re-audit", () => {
  const sheet = rowsOf(read("docs/parity/sheet.md"));
  const windowRow = sheet.find((row) => row.group === "보기 ▸ 창" && row.official.includes("새 창"));
  assert.ok(windowRow, "the sheet new-window row exists");
  assert.equal(windowRow.status, "범위 밖");
  for (const pd of ["PD-454", "PD-562", "PD-1106"]) assert.match(windowRow.evidence, new RegExp(pd));
  assert.match(windowRow.memo, /문서 하나·세션 하나/);
  assert.match(windowRow.memo, /DOC 전용/);
  assert.match(windowRow.memo, /운영체제/);
  assert.match(windowRow.memo, /PD-1106에서 현재 소스로 재확인/);

  const hideRow = sheet.find((row) => row.group === "보기 ▸ 창" && row.official === "숨기기·숨기기 취소(창)");
  assert.ok(hideRow, "the sheet window hide row exists");
  assert.equal(hideRow.status, "범위 밖");
  for (const pd of ["PD-454", "PD-562", "PD-1106"]) assert.match(hideRow.evidence, new RegExp(pd));
  assert.match(hideRow.memo, /운영체제/);
  assert.match(hideRow.memo, /시트 탭의 `숨기기`·`숨기기 취소`\(시트\)는 따로 있다/);
  assert.match(hideRow.memo, /PD-1106 재확인/);

  const summaryLine = read("docs/office-parity.md").split("\n").find((line) => line.startsWith("| 창 관리·화면 설정 |"));
  assert.ok(summaryLine, "the scope-out summary row exists");
  assert.match(summaryLine, /PD-1106/);
  assert.match(read("docs/policy-decisions.md"), /^## PD-1106: SHEET 보기 ▸ 창 범위 밖 확정/m);
});

test("only the document views expose new-window, arrange, side-by-side and window-hide commands", () => {
  const html = read("crates/consorsoffice-app/ui/index.html");
  for (const cmd of ["view-new-window", "view-arrange-all", "view-side-by-side"]) {
    const tag = html.match(new RegExp(`<div class="md-item"[^>]*data-studio-menu-cmd="${cmd}"[^>]*>`));
    assert.ok(tag, `${cmd} menu item exists`);
    const kinds = /data-kinds="([^"]*)"/.exec(tag[0])?.[1]?.split(/\s+/).filter(Boolean) ?? [];
    assert.deepEqual(kinds, ["DOC"], `${cmd} is a DOC-only menu item`);
  }
  assert.equal(html.includes("window-hide"), false);
  assert.equal(html.includes("window-unhide"), false);

  const session = read("crates/consorsoffice-app/ui/workspace-session.js");
  assert.match(session, /"view-new-window": \["DOC"\]/);
  assert.match(session, /"view-arrange-all": \["DOC"\]/);
  assert.match(session, /"view-side-by-side": \["DOC"\]/);

  const sheetItems = read("crates/consorsoffice-desktop/src/native_menu/items_sheet.rs");
  const sheetBars = read("crates/consorsoffice-desktop/src/native_menu/layout/bars.rs");
  const sheetMapping = read("crates/consorsoffice-app/ui/native-menu-sheet.js");
  for (const label of ["새 창", "모두 정렬", "나란히 보기", "창 숨기기", "숨기기 취소(창)"]) {
    assert.equal(sheetItems.includes(`"${label}"`), false, `items_sheet.rs has no ${label}`);
  }
  const viewSheet = sheetBars.slice(
    sheetBars.indexOf("const VIEW_SHEET"),
    sheetBars.indexOf("const VIEW_WORKSPACE", sheetBars.indexOf("const VIEW_SHEET")),
  );
  assert.match(viewSheet, /"view:split"/);
  for (const needle of ["view:doc-new-window", "view:doc-arrange-all", "view:doc-side-by-side", "window-hide", "새 창", "모두 정렬", "나란히 보기", "창 숨기기"]) {
    assert.equal(viewSheet.includes(needle), false, `VIEW_SHEET has no ${needle}`);
    assert.equal(sheetItems.includes(needle), false, `items_sheet.rs has no ${needle}`);
    assert.equal(sheetMapping.includes(needle), false, `native-menu-sheet.js has no ${needle}`);
  }
});

test("the window actions refuse non-document modules such as SHEET", async () => {
  const env = {};
  loadUiModule(ui("doc-window-actions.js"), env);
  const factory = env.__CONSORSOFFICE_CREATE_DOC_WINDOW_ACTIONS__;
  assert.equal(typeof factory, "function");
  for (const mod of ["SHEET", "SLIDE", "HWP", "PDF", "BASE", "BOARD"]) {
    const calls = [];
    const actions = factory({
      windowBridge: {
        canSpawnWindows: () => true,
        desktopAvailable: () => true,
        duplicateDocument: async () => {
          calls.push("duplicate");
          return true;
        },
        arrangeDocumentWindows: async (mode) => {
          calls.push(mode);
          return 2;
        },
      },
      getActiveModule: () => mod,
      duplicateRecord: () => {
        calls.push("record");
        return {};
      },
      setStatusFeedback: () => {
        calls.push("feedback");
      },
    });
    for (const cmd of ["view-new-window", "view-arrange-all", "view-side-by-side"]) {
      assert.equal(actions.run(cmd), true, `${mod} knows ${cmd}`);
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    assert.deepEqual(calls, [], `${mod} runs no window command`);
  }
  assert.equal(factory({ windowBridge: null, getActiveModule: () => "DOC" }).run("no-such-command"), false);
});

test("the shell keeps one document per window and has no window-hide command", () => {
  const windows = read("crates/consorsoffice-desktop/src/windows.rs");
  assert.match(windows, /one window per document/);
  assert.match(windows, /pub fn window_url\(kind: WindowKind, label: &str\)/);
  assert.match(windows, /window_url\(WindowKind::Sheet, &label\)/);

  const bridge = read("crates/consorsoffice-app/ui/window-bridge.js");
  assert.match(bridge, /Every window hosts exactly one document/);
  const commands = read("crates/consorsoffice-desktop/src/window_commands.rs");
  const openFn = commands.slice(commands.indexOf("pub async fn open_document_window"), commands.indexOf("pub async fn arrange_document_windows"));
  assert.match(openFn, /recover: Option<String>/);
  assert.match(openFn, /create_new_window_with_options\(/);
  assert.match(openFn, /create_new_window\(&app, kind\)/);
  assert.equal(/attach|session/i.test(openFn), false, "there is no attach-to-running-window path");
  const optionsFn = commands.slice(commands.indexOf("fn create_new_window_with_options"), commands.indexOf("fn remembered_geometry"));
  assert.match(optionsFn, /\(Some\(group\), Some\(src\)\) if kind == WindowKind::Doc =>/);
  assert.match(optionsFn, /if kind == WindowKind::Doc \{\s*locked\(&state\.files\)\.clone_to\(src, &label\);/);

  const appCommands = read("crates/consorsoffice-desktop/src/app_commands.rs");
  assert.match(appCommands, /"open_document_window"/);
  assert.match(appCommands, /"arrange_document_windows"/);
  const sources = [
    ["app_commands.rs", appCommands],
    ["window_commands.rs", commands],
    ["desktop bridge", read("crates/consorsoffice-app/ui/desktop-bridge.js")],
    ["capability", read("crates/consorsoffice-desktop/capabilities/main-window.json")],
  ];
  for (const [name, source] of sources) {
    for (const needle of ["hide_current_window", "unhide_current_window", "window-hide", "window_unhide", "windowHide"]) {
      assert.equal(source.includes(needle), false, `${name} has no ${needle}`);
    }
  }
});
