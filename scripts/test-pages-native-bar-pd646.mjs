// macOS Pages native bar order and reference key accelerators (PD-399, PD-646).
// The implementation is already in the Rust layout/items tables and the web menu and shortcut
// catalog. Real macOS device verification cannot run here, so this source contract pins only what
// the tracked files state: the menu order, the five key items' labels and accelerators, their
// placement, and the matching web shortcuts, keyboard-shortcuts table and parity rows.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkParitySummary } from "./parity-summary-rule.mjs";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));

const KEYS = [
  {
    id: "format:font-dialog",
    menu: "포맷",
    after: "-",
    label: "서체 윈도우",
    palette: true,
    accelerator: "CmdOrCtrl+T",
    mac: "⌘T",
    web: "Ctrl+T",
    action: "pages-font-window",
    pageCmd: "font-dialog",
    pageLabel: "서체 윈도우",
    pageKey: "Ctrl+T",
    desktopOnly: true,
  },
  {
    id: "format:highlight",
    menu: "포맷",
    after: "format:font-dialog",
    label: "하이라이트",
    palette: true,
    accelerator: "CmdOrCtrl+Shift+H",
    mac: "⇧⌘H",
    web: "Ctrl+Shift+H",
    action: "pages-highlight",
    pageCmd: "home-highlight",
    pageLabel: "하이라이트",
    pageKey: "Ctrl+Shift+H",
    desktopOnly: false,
  },
  {
    id: "insert:pages-bookmark",
    menu: "삽입",
    after: "insert:link",
    label: "북마크…",
    palette: true,
    accelerator: "CmdOrCtrl+Alt+B",
    mac: "⌥⌘B",
    web: "Ctrl+Alt+B",
    action: "pages-bookmark",
    pageCmd: "insert-bookmark",
    pageLabel: "북마크…",
    pageKey: "Ctrl+Alt+B",
    desktopOnly: false,
  },
  {
    id: "tool:review-stats",
    menu: "보기",
    after: "view:para-marks",
    label: "단어 수 보기",
    palette: false,
    accelerator: "CmdOrCtrl+Shift+W",
    mac: "⇧⌘W",
    web: "Ctrl+Shift+W",
    action: "pages-word-count",
    pageCmd: "review-stats",
    pageLabel: "단어 수 보기",
    pageKey: "Ctrl+Shift+W",
    desktopOnly: true,
  },
  {
    id: "view:para-marks",
    menu: "보기",
    after: "view:toolbar-labels",
    label: "보이지 않는 요소 보기",
    palette: false,
    accelerator: "CmdOrCtrl+Shift+I",
    mac: "⇧⌘I",
    web: "Ctrl+Shift+I",
    action: "pages-marks",
    pageCmd: "para-marks",
    pageLabel: "보이지 않는 요소 보기",
    pageKey: "Ctrl+Shift+I",
    desktopOnly: true,
  },
];

const PAGES_ORDER = ["ConsorsOffice", "파일", "편집", "삽입", "포맷", "정렬", "보기", "도구", "윈도우", "도움말"];

function pagesLayout() {
  const source = read("crates/consorsoffice-desktop/src/native_menu/layout/pages.rs");
  const menus = new Map();
  for (const match of source.matchAll(/const (\w+): MenuSpec = menu\(\s*"([^"]+)",\s*&\[([\s\S]*?)\n\s*\],?\s*\);/g)) {
    const [, name, title, body] = match;
    const lines = body
      .split("\n")
      .map((line) => line.trim().replace(/,$/, ""))
      .filter(Boolean)
      .map((line) => {
        const quoted = /^"([^"]+)"$/.exec(line);
        if (quoted) return quoted[1];
        return line === "S" ? "-" : line;
      });
    menus.set(name, { title, lines });
  }
  const array = /pub const PAGES: \[&MenuSpec; 10\] = \[([\s\S]*?)\n\];/.exec(source)?.[1] ?? "";
  const order = [...array.matchAll(/&(\w+)/g)].map((match) => {
    const name = match[1];
    if (name === "APP") return "ConsorsOffice";
    if (name === "WINDOW") return "윈도우";
    if (name === "HELP") return "도움말";
    return menus.get(name)?.title;
  });
  return { menus, order };
}

function itemsPages() {
  const source = read("crates/consorsoffice-desktop/src/native_menu/items_pages.rs");
  const labelBody = /pub fn label\(id: &str\) -> Option<&'static str> \{([\s\S]*?)\n\}/.exec(source)?.[1] ?? "";
  const labels = new Map([...labelBody.matchAll(/"([^"]+)" => "([^"]+)"/g)].map((match) => [match[1], match[2]]));
  const pagesBody = /pub const PAGES_ITEMS: &\[MenuItemSpec\] = &\[([\s\S]*?)\n\];/.exec(source)?.[1] ?? "";
  for (const match of pagesBody.matchAll(/sc!\(\s*"([^"]+)",\s*"([^"]+)",\s*"([^"]+)",?\s*\)/g)) {
    if (!labels.has(match[1])) labels.set(match[1], match[2]);
  }
  const accelBody = /pub fn accelerator\(id: &str\) -> Option<&'static str> \{([\s\S]*?)\n\}/.exec(source)?.[1] ?? "";
  const accelerators = new Map([...accelBody.matchAll(/"([^"]+)" => "([^"]+)"/g)].map((match) => [match[1], match[2]]));
  return { labels, accelerators };
}

function macKey(accelerator) {
  const parts = accelerator.split("+");
  const key = parts.pop();
  const modifiers = [["Ctrl", "⌃"], ["Alt", "⌥"], ["Shift", "⇧"], ["CmdOrCtrl", "⌘"]].filter(([name]) => parts.includes(name));
  return modifiers.map(([, glyph]) => glyph).join("") + key;
}

test("the Pages native bar order and the placement of the five key items match the layout source", () => {
  const { menus, order } = pagesLayout();
  assert.deepEqual(order, PAGES_ORDER);
  for (const item of KEYS) {
    const menu = [...menus.values()].find((entry) => entry.title === item.menu);
    assert.ok(menu, `${item.menu} exists`);
    const at = menu.lines.indexOf(item.after);
    assert.ok(at >= 0, `${item.menu} has ${item.after}`);
    assert.equal(menu.lines[at + 1], item.id, `${item.id} follows ${item.after} in ${item.menu}`);
  }
  const menuTitles = [...menus.values()].map((menu) => menu.title);
  assert.equal(menuTitles.includes("표"), false, "no standalone 표 menu");
});

test("the Pages item table gives the five reference labels and accelerators", () => {
  const { labels, accelerators } = itemsPages();
  for (const item of KEYS) {
    assert.equal(labels.get(item.id), item.label, `${item.id} label`);
    assert.equal(accelerators.get(item.id), item.accelerator, `${item.id} accelerator`);
    assert.equal(macKey(item.accelerator), item.mac, `${item.id} macOS notation`);
  }
  const nativeMenu = read("crates/consorsoffice-desktop/src/native_menu.rs");
  assert.match(nativeMenu, /else if kind == MenuKind::Pages \{\s*if let Some\(label\) = items_pages::label\(spec\.id\) \{/);
  assert.match(nativeMenu, /if kind == MenuKind::Pages \{[\s\S]*?if let Some\(accelerator\) = items_pages::accelerator\(spec\.id\) \{/);
});

test("the web menu, shortcut catalog and native action map use the same five labels and keys", () => {
  const html = read("crates/consorsoffice-app/ui/index.html");
  for (const item of KEYS) {
    const line = html
      .split(/\r?\n/)
      .find((entry) => entry.includes('data-kinds="PAGES"') && entry.includes(`data-studio-menu-cmd="${item.pageCmd}"`));
    assert.ok(line, `index.html has the Pages ${item.pageCmd} item`);
    assert.ok(line.includes(`<span class="md-label">${item.pageLabel}</span>`), item.pageCmd);
    assert.ok(line.includes(`<span class="md-shortcut">${item.pageKey}</span>`), item.pageCmd);
  }

  const catalog = read("crates/consorsoffice-app/ui/ribbon-catalog.js");
  for (const item of KEYS) {
    const line = catalog
      .split(/\r?\n/)
      .find((entry) => entry.includes(`action: "${item.action}"`) && entry.includes('flavor: "pages"'));
    assert.ok(line, `ribbon-catalog.js binds ${item.action}`);
    assert.ok(line.includes(`keys: "${item.web}"`), `${item.action} keys`);
    assert.ok(line.includes('module: "DOC"'), `${item.action} module`);
    assert.equal(line.includes("desktopOnly: true"), item.desktopOnly, `${item.action} desktopOnly`);
  }

  const commands = read("crates/consorsoffice-app/ui/pages-commands.js");
  const shortcutItems = /const SHORTCUT_ITEMS = Object\.freeze\(\{([\s\S]*?)\n  \}\)/.exec(commands)?.[1] ?? "";
  const palette = /const PALETTE_EXTRA = Object\.freeze\(\[([\s\S]*?)\n  \]\)/.exec(commands)?.[1] ?? "";
  for (const item of KEYS) {
    assert.match(shortcutItems, new RegExp(`"${item.action}":\\s*"${item.id}"`), `${item.action} runs ${item.id}`);
    if (!item.palette) continue;
    const entry = palette
      .split(/\r?\n/)
      .find((line) => line.includes(`id: "${item.id}"`));
    assert.ok(entry, `PALETTE_EXTRA has ${item.id}`);
    assert.ok(entry.includes(`title: "${item.label}"`), `${item.id} title`);
    assert.ok(entry.includes(`keys: "${item.mac}"`), `${item.id} mac key`);
  }
  assert.match(commands, /const PALETTE_TITLES = Object\.freeze\(\{[\s\S]*?"review-stats": "단어 수 보기"/);
  assert.match(commands, /const PALETTE_KEYS = Object\.freeze\(\{ "review-stats": "⇧⌘W"/);

  const shell = read("crates/consorsoffice-app/ui/shell-chrome.js");
  for (const item of KEYS) {
    assert.match(shell, new RegExp(`"${item.id}": "studio-cmd:${item.pageCmd}"`), `native action for ${item.id}`);
  }
});

test("keyboard-shortcuts and the parity rows record the same five keys with real device still unverified", () => {
  const doc = read("docs/keyboard-shortcuts.md");
  const section = doc.slice(doc.indexOf("## Pages 창"), doc.indexOf("## 찾기·바꾸기 대화상자"));
  const label = (item) => (item.id === "view:para-marks" ? "보이지 않는 요소 보기(서식 기호)" : item.label);
  for (const item of KEYS) {
    const row = section.split(/\r?\n/).find((line) => line.startsWith(`| ${label(item)} |`));
    assert.ok(row, `keyboard-shortcuts row for ${label(item)}`);
    const cells = row.slice(1, -1).split("|").map((cell) => cell.trim());
    assert.equal(cells[1], item.mac, `${item.id} macOS column`);
    assert.equal(cells[2], item.web, `${item.id} Windows/Linux column`);
    assert.equal(cells[3].includes("데스크톱 앱만"), item.desktopOnly, `${item.id} desktop-only note`);
  }

  const parity = read("docs/parity/pages.md");
  for (const [group, command] of [
    ["삽입", "북마크"],
    ["포맷 ▸ 글꼴", "서체 윈도우"],
    ["포맷 ▸ 글꼴", "하이라이트"],
    ["보기", "보이지 않는 요소 보기"],
    ["보기", "단어 수 보기"],
  ]) {
    const row = parity.split(/\r?\n/).find((line) => line.startsWith(`| ${group} | ${command} |`));
    assert.ok(row, `${group} ${command} row`);
    const cells = row.slice(1, -1).split("|").map((cell) => cell.trim());
    assert.equal(cells[3], "같음");
    for (const token of [
      "PD-399",
      "PD-646",
      "native_menu/layout/pages.rs",
      "native_menu/items_pages.rs",
      "scripts/test-pages-native-bar-pd646.mjs",
      "실기기",
    ]) {
      assert.ok(cells.join(" | ").includes(token), `${group} ${command} names ${token}`);
    }
  }
  assert.deepEqual(checkParitySummary(REPO), []);
});
