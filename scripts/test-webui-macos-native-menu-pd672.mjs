import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { readText } from "./test-support/read-text.mjs";

// v0.3.0 macOS source contracts (PD-481, PD-119, PD-396): Pages 붙여넣기 및 스타일 일치 (⌥⇧⌘V),
// 삭제, 모두 선택, and the Hangul editor's Cmd+Z/X/C/V/A and Cmd+F wiring. The source audit found the
// behavior already in place; these tests pin the parts that had no contract check.

const REPO = new URL("../", import.meta.url);
const read = (rel) => readText(fileURLToPath(new URL(rel, REPO)));

test("Pages 편집 ▸ 붙여넣기 및 스타일 일치 shows ⌥⇧⌘V and keeps 삭제·모두 선택 in the Pages menu", async () => {
  const h = await createWorkspaceHarness({ platform: "MacIntel", search: "?module=DOC&win=w-v030-pages" });
  await flushAsyncTurns(10);
  h.document.defaultView.__CONSORSOFFICE_ACTIVATE_MODULE__("DOC");
  const editor = h.document.getElementById("doc-editor");
  editor.dataset.eoDocFlavor = "pages";
  await flushAsyncTurns(4);

  const item = (cmd) => h.document.querySelector(`.md-item[data-kinds~="PAGES"][data-studio-menu-cmd="${cmd}"]`);
  const paste = item("paste-text-only");
  const del = item("edit-delete");
  const selectAll = item("edit-select-all");
  assert.equal(paste?.querySelector(".md-label")?.textContent, "붙여넣기 및 스타일 일치");
  assert.equal(del?.querySelector(".md-label")?.textContent, "삭제");
  assert.equal(selectAll?.querySelector(".md-label")?.textContent, "모두 선택");
  assert.equal(paste?.querySelector(".md-shortcut")?.textContent, "⌥⇧⌘V");
  assert.equal(selectAll?.querySelector(".md-shortcut")?.textContent, "⌘A");
  assert.equal(del?.querySelector(".md-shortcut") ?? null, null, "삭제 has no key");

  const bindings = h.host.__CONSORSOFFICE_RIBBON_CATALOG__.WORKSPACE_SHORTCUT_BINDINGS;
  const match = bindings.find((b) => b.keys === "Ctrl+Alt+Shift+V");
  assert.deepEqual(
    { keys: match?.keys, action: match?.action, module: match?.module, flavor: match?.flavor },
    { keys: "Ctrl+Alt+Shift+V", action: "pages-paste-match", module: "DOC", flavor: "pages" }
  );
  const pages = h.host.__CONSORSOFFICE_PAGES_COMMANDS__;
  assert.ok(pages.PALETTE_EXTRA.some((c) => c.id === "edit:pages-paste-match" && c.keys === "⌥⇧⌘V"));
  assert.ok(pages.PALETTE_EXTRA.some((c) => c.id === "edit:pages-delete" && c.title === "삭제"));

  const docMenu = read("crates/consorsoffice-app/ui/native-menu-doc.js");
  for (const [id, action] of [
    ["edit:pages-paste-match", "studio-cmd:paste-text-only"],
    ["edit:pages-delete", "studio-cmd:edit-delete"],
    ["edit:select-all", "studio-cmd:edit-select-all"],
  ]) {
    assert.ok(docMenu.includes(`"${id}": "${action}"`), id);
  }
});

test("the Hangul editor's native edit menu routes Cmd+Z/X/C/F to the editor and keeps paste/select all as system items", () => {
  const env = { setTimeout, clearTimeout };
  loadUiModule(new URL("crates/consorsoffice-app/ui/native-menu-hwp.js", REPO), env);
  loadUiModule(new URL("crates/consorsoffice-app/ui/shell-chrome.js", REPO), env);
  const table = env.__CONSORSOFFICE_NATIVE_MENU_TABLE__;
  for (const id of ["edit:undo", "edit:redo", "edit:cut", "edit:copy", "edit:find"]) {
    assert.equal(table.EMBED_EDITOR_COMMANDS[id], id, `${id} is an editor command`);
    assert.ok(Object.hasOwn(table.NATIVE_MENU_ACTIONS, id), `${id} is in the page action table`);
  }
  for (const id of ["edit:paste", "edit:select-all"]) {
    assert.equal(Object.hasOwn(table.EMBED_EDITOR_COMMANDS, id), false, `${id} stays a system item`);
  }

  const menu = read("crates/consorsoffice-desktop/src/native_menu.rs");
  const systemIds = menu.slice(menu.indexOf("const MACOS_SYSTEM_IDS"), menu.indexOf("];", menu.indexOf("const MACOS_SYSTEM_IDS")));
  assert.ok(systemIds.includes('"edit:paste"') && systemIds.includes('"edit:select-all"'));
  const build = read("crates/consorsoffice-desktop/src/native_menu/build.rs");
  assert.match(build, /PASTE => builder\.item\(&PredefinedMenuItem::paste\(/);
  assert.match(build, /SELECT_ALL => builder\.item\(&PredefinedMenuItem::select_all\(app, Some\("모두 선택"\)\)\?\)/);

  const app = read("crates/consorsoffice-app/ui/app.js");
  assert.match(app, /Object\.hasOwn\(EMBED_EDITOR_COMMANDS, id\) && editorCommand\(id\)/);
  assert.match(app, /hwpHost\.call\("automation\.execute", \{ id: EMBED_EDITOR_COMMANDS\[menuId\], allowDialog: true \}\)/);
  assert.match(app, /activeModule === "HWP" && hwpHost\.isEmbedActive\(\)/);
  assert.match(app, /id: mode === "find" \? "edit:find" : "edit:find-replace"/);

  const field = read("apps/hwp-studio/src/embed/text-field-edit.ts");
  for (const [id, command] of [["edit:undo", "undo"], ["edit:redo", "redo"], ["edit:cut", "cut"], ["edit:copy", "copy"]]) {
    assert.ok(field.includes(`'${id}': '${command}'`), id);
  }
  assert.ok(field.includes("EDITOR_INPUT_LABEL = '문서 편집 입력'"), "the editor's hidden typing target runs the document command");
  const main = read("apps/hwp-studio/src/main.ts");
  assert.match(main, /runEditCommand\(\s*id,\s*document\.activeElement,/);
  assert.match(main, /\(\) => automation\.execute\(id, params, options\)/);
});
