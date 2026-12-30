import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { createMemoryStorage } from "./test-support/modules.mjs";

// PD-1138: HWP 보기 펼침 드롭다운·창 그룹 스플릿 메뉴 1:1 정렬, 번호 열린 창 목록(1..9),
// 8종 드롭다운 아이콘, 구분선, 공통 선형 쉐브론 및 Fail-Closed 검증.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");

test("PD-1138 HWP shell-menu sanitizes openWindows (max 9, Fail-Closed) and validates focus-window payload", async () => {
  const {
    SHELL_COMMANDS,
    sanitizeShellContext,
    payloadForItem,
    renderShellOpenWindows,
  } = await import("../apps/hwp-studio/src/embed/shell-menu.ts");

  assert.ok(SHELL_COMMANDS.includes("focus-window"));
  assert.ok(SHELL_COMMANDS.includes("refresh-open-windows"));

  // Valid + malicious entries in openWindows: invalid IDs, control chars, empty titles dropped, capped at 9.
  const rawList = [
    { id: "win-1", title: "보고서.hwpx:1", active: true },
    { id: "win-2", title: "보고서.hwpx:2", active: false },
    { id: "../evil", title: "탈출 시도", active: false },
    { id: "win-ctrl", title: "제목\u0007제어문자", active: false },
    { id: "win-empty", title: "   ", active: false },
    ...Array.from({ length: 12 }, (_, idx) => ({ id: `win-extra-${idx}`, title: `문서 ${idx + 3}.hwpx`, active: false })),
  ];
  const ctx = sanitizeShellContext({ openWindows: rawList });
  assert.ok(Array.isArray(ctx.openWindows));
  assert.equal(ctx.openWindows.length, 6, "slice(0, 9) before filter drops 3 malformed entries leaving 6 valid");
  assert.equal(ctx.openWindows[0].id, "win-1");
  assert.equal(ctx.openWindows[0].active, true);
  assert.ok(ctx.openWindows.every((w) => !w.id.includes("..")));

  // Pure 12 valid entries cap strictly at 9.
  const capped = sanitizeShellContext({
    openWindows: Array.from({ length: 12 }, (_, i) => ({ id: `w${i + 1}`, title: `문서${i + 1}.hwpx`, active: i === 0 })),
  });
  assert.equal(capped.openWindows.length, 9);

  // payloadForItem enforces ID_PATTERN on focus-window.
  assert.deepEqual(payloadForItem({ dataset: { shellCmd: "focus-window", shellId: "win_2" } }), {
    schemaVersion: 1,
    reason: "shell_command",
    command: "focus-window",
    id: "win_2",
  });
  assert.equal(payloadForItem({ dataset: { shellCmd: "focus-window", shellId: "../bad" } }), null);
  assert.equal(payloadForItem({ dataset: { shellCmd: "focus-window", shellId: "" } }), null);

  // renderShellOpenWindows renders numbered items via DOM API (no innerHTML) and toggles hidden cleanly.
  const makeEl = (tag) => {
    const attrs = new Map();
    const el = {
      tagName: tag.toUpperCase(),
      className: "",
      dataset: {},
      title: "",
      textContent: "",
      hidden: false,
      children: [],
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      append(...nodes) { this.children.push(...nodes); },
      replaceChildren(...nodes) { this.children = [...nodes]; },
    };
    return el;
  };
  const prevDoc = globalThis.document;
  globalThis.document = { createElement: makeEl };
  try {
    const panel = makeEl("div");
    const sep = makeEl("div");
    renderShellOpenWindows(panel, sep, []);
    assert.equal(panel.hidden, true);
    assert.equal(sep.hidden, true);
    assert.equal(panel.children.length, 0);

    renderShellOpenWindows(panel, sep, [
      { id: "w1", title: "첫째.hwpx:1", active: false },
      { id: "w2", title: "첫째.hwpx:2", active: true },
    ]);
    assert.equal(panel.hidden, false);
    assert.equal(sep.hidden, false);
    assert.equal(panel.children.length, 2);
    assert.equal(panel.children[0].children[1].textContent, "1 첫째.hwpx:1");
    assert.equal(panel.children[0].getAttribute("aria-checked"), "false");
    assert.equal(panel.children[0].dataset.shellCmd, "focus-window");
    assert.equal(panel.children[0].dataset.shellId, "w1");
    assert.equal(panel.children[1].children[1].textContent, "2 첫째.hwpx:2");
    assert.equal(panel.children[1].getAttribute("aria-checked"), "true");
    assert.match(panel.children[1].className, /\bactive\b/);
  } finally {
    globalThis.document = prevDoc;
  }
});

test("PD-1138 hwp-host sanitizeShellCommand validates focus-window and refresh-open-windows", () => {
  const env = {
    location: { origin: "http://127.0.0.1" },
    setTimeout,
    clearTimeout,
    ArrayBuffer,
  };
  loadUiModule(path.join(REPO, "crates/consorsoffice-app/ui/hwp-host.js"), env);
  const { SHELL_COMMANDS, sanitizeShellCommand } = env.__CONSORSOFFICE_HWP_HOST_CONSTANTS__;
  assert.ok(SHELL_COMMANDS.includes("focus-window"));
  assert.ok(SHELL_COMMANDS.includes("refresh-open-windows"));
  assert.deepEqual(sanitizeShellCommand({ command: "focus-window", id: "win-42" }), { command: "focus-window", id: "win-42" });
  assert.equal(sanitizeShellCommand({ command: "focus-window", id: "bad/id" }), null);
  assert.equal(sanitizeShellCommand({ command: "focus-window" }), null);
  assert.deepEqual(sanitizeShellCommand({ command: "refresh-open-windows" }), { command: "refresh-open-windows" });
});

test("PD-1138 doc-window-actions numbers HWP 창 전환 dropdown items 1..9 and preserves DOC/SHEET/SLIDE labels", async () => {
  const makeNode = (tag) => {
    const attrs = new Map();
    const listeners = new Map();
    const node = {
      tagName: tag.toUpperCase(),
      id: "",
      className: "",
      dataset: {},
      style: {},
      textContent: "",
      children: [],
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      appendChild(child) { this.children.push(child); return child; },
      addEventListener(type, fn) { listeners.set(type, fn); },
      getBoundingClientRect: () => ({ left: 100, top: 80, width: 220, height: 64, bottom: 144 }),
      contains: () => false,
      remove() {
        const i = body.children.indexOf(this);
        if (i >= 0) body.children.splice(i, 1);
      },
      click() { listeners.get("click")?.(); },
    };
    return node;
  };
  const body = makeNode("body");
  const doc = {
    body,
    documentElement: { clientWidth: 1280, clientHeight: 860 },
    createElement: makeNode,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const env = {
    document: doc,
    localStorage: createMemoryStorage(),
    innerWidth: 1280,
    innerHeight: 860,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  loadUiModule(path.join(REPO, "crates/consorsoffice-app/ui/doc-window-actions.js"), env);
  let activeModule = "HWP";
  const focused = [];
  const actions = env.__CONSORSOFFICE_CREATE_DOC_WINDOW_ACTIONS__({
    getActiveModule: () => activeModule,
    windowBridge: {
      listDocumentWindows: async () => [
        { id: "w1", title: "공문.hwpx:1", active: false },
        { id: "w2", title: "공문.hwpx:2", active: true },
      ],
      focusDocumentWindow: async (id) => { focused.push(id); return true; },
      getDocumentName: () => "공문.hwpx",
    },
    setStatusFeedback: () => {},
  });

  await actions.openSwitchWindowsMenu(null, { x: 400, y: 80 });
  const hwpMenu = body.children.find((n) => n.id === "eo-doc-switch-windows-menu");
  assert.ok(hwpMenu, "HWP 창 전환 메뉴가 생성된다");
  assert.equal(hwpMenu.children.length, 4);
  assert.equal(hwpMenu.children[0].children[1].textContent, "1 공문.hwpx:1");
  assert.equal(hwpMenu.children[0].dataset.windowTitle, "공문.hwpx:1");
  assert.equal(hwpMenu.children[1].children[1].textContent, "2 공문.hwpx:2");
  assert.equal(hwpMenu.children[1].getAttribute("aria-checked"), "true");
  assert.equal(hwpMenu.children[2].className, "md-sep");
  assert.equal(hwpMenu.children[3].children[1].textContent, "창 목록(L)…");
  assert.equal(hwpMenu.children[3].dataset.windowListOpen, "true");
  hwpMenu.children[0].click();
  assert.deepEqual(focused, ["w1"]);

  // DOC keeps unnumbered titles.
  activeModule = "DOC";
  await actions.openSwitchWindowsMenu(null, { x: 400, y: 80 });
  const docMenu = body.children.find((n) => n.id === "eo-doc-switch-windows-menu");
  assert.equal(docMenu.children[0].children[1].textContent, "공문.hwpx:1");
});

test("PD-1138 HWP 보기 드롭다운·도구줄·네이티브 메뉴 구조·아이콘·구분선·쉐브론이 실캡처와 1:1 일치한다", () => {
  const html = read("apps/hwp-studio/index.html");
  const css = read("apps/hwp-studio/src/eo-overrides.css");
  const rustLayout = read("crates/consorsoffice-desktop/src/native_menu/layout/hwp.rs");

  // 1. 보기 menu has icons for split-view 4, arrange-windows 4, switch-windows, new-window,
  //    separator before 모두 아이콘으로, separator before 창 전환, and open-windows container.
  assert.match(html, /icon-split-view[\s\S]*?icon-split-none[\s\S]*?icon-split-horizontal[\s\S]*?icon-split-vertical[\s\S]*?icon-split-quad/);
  assert.match(html, /icon-arrange-horizontal[\s\S]*?icon-arrange-vertical[\s\S]*?icon-arrange-cascade[\s\S]*?<div class="md-sep"><\/div>[\s\S]*?icon-arrange-minimize/);
  assert.match(html, /icon-switch-windows[\s\S]*?icon-new-window[\s\S]*?id="shell-open-windows-sep"[\s\S]*?id="shell-open-windows-list"/);

  // 2. Toolbar 창 group split menus have icons, separator before 모두 아이콘으로, and zero literal ▾ caret.
  const winGroup = html.slice(html.indexOf('aria-label="창"'), html.indexOf("<!-- 머리말/꼬리말 편집 모드"));
  assert.ok(!winGroup.includes("▾"), "HWP 창 그룹 도구줄은 문자 글리프 ▾ 대신 공통 선형 쉐브론 마스크를 사용한다");
  assert.match(winGroup, /tb-split-icon icon-split-none[\s\S]*?tb-split-icon icon-split-quad/);
  assert.match(winGroup, /tb-split-icon icon-arrange-cascade[\s\S]*?class="tb-split-sep"[\s\S]*?tb-split-icon icon-arrange-minimize/);

  // 3. eo-overrides.css renders .tb-arrow-inline via --chevron-down-mask, unclips open split menus, and styles checked items with tokens.
  assert.match(css, /\.tb-arrow-inline::before[\s\S]*?var\(--chevron-down-mask\)/);
  assert.match(css, /#icon-toolbar > #icon-toolbar-viewport:has\(\.tb-split\.open\)\s*\{\s*clip-path:\s*none;/);
  assert.match(css, /\.tb-split-item\[aria-checked="true"\],[\s\S]*?background:\s*var\(--ui-selected\)/);

  // 3b. toolbar-wiring keeps split menu open during mousedown inside .tb-split so item clicks fire reliably.
  const wiring = read("apps/hwp-studio/src/ui/toolbar-wiring.ts");
  assert.match(wiring, /target\.closest\('\.tb-split'\)/);

  // 4. Rust macOS native menu HWP_ARRANGE_WINDOWS keeps SEPARATOR before view:hwp-arrange-minimize.
  assert.match(rustLayout, /"view:hwp-arrange-cascade",\s*SEPARATOR,\s*"view:hwp-arrange-minimize"/);
  assert.match(rustLayout, /HWP_SPLIT_VIEW,\s*HWP_ARRANGE_WINDOWS,\s*S,\s*"view:doc-switch-windows",\s*"view:doc-new-window"/);
});
