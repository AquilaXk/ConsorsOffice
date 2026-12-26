import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";
import { readText } from "./test-support/read-text.mjs";
import { KNOWN_VACANT_PD_NUMBERS } from "./policy-decisions-contract.mjs";

// PD-1045: the PD-1041 leftovers that can be implemented in this repository: custom grid spacing
// with char_space calculation, RTL/vertical block flow and grid line rendering in the editor and
// printed pages, and printer tray enumeration through the shell plus macOS paper-feed selection.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI = (name) => readText(path.join(REPO, "crates/consorsoffice-app/ui", name));
const HTML = UI("index.html");
const PAGE_SETUP_JS = UI("doc-page-setup.js");
const WORD_LAYOUT_JS = UI("doc-word-layout.js");
const DOC_PAGES_JS = UI("doc-pages.js");
const DOC_PAGES_CORE_JS = UI("doc-pages-core.js");
const DOC_PAGE_PRINT_JS = UI("doc-page-print.js");
const OFFICE_PRINT_JS = UI("office-print.js");
const DESKTOP_BRIDGE_JS = UI("desktop-bridge.js");
const SAVE_META_JS = UI("save-payload-doc-meta.js");
const CONTENT_CSS = UI("content.css");
const PRINT_SOURCES = readText(path.join(REPO, "crates/consorsoffice-desktop/src/print_sources.rs"));
const APP_COMMANDS = readText(path.join(REPO, "crates/consorsoffice-desktop/src/app_commands.rs"));
const MAIN_RS = readText(path.join(REPO, "crates/consorsoffice-desktop/src/main.rs"));
const SHELL_CALLER = readText(path.join(REPO, "crates/consorsoffice-desktop/src/shell_caller.rs"));
const CAPABILITY = readText(path.join(REPO, "crates/consorsoffice-desktop/capabilities/main-window.json"));
const DESKTOP_CARGO = readText(path.join(REPO, "crates/consorsoffice-desktop/Cargo.toml"));
const JSON_LAYER = readText(path.join(REPO, "crates/consorsoffice-app/src/page_setup_json.rs"));
const PAGE_FRAME = readText(path.join(REPO, "crates/consorsoffice-formats/src/rich_page_frame.rs"));
const READER = readText(path.join(REPO, "crates/consorsoffice-formats/src/rich_read_page_setup.rs"));
const POLICY = readText(path.join(REPO, "docs/policy-decisions.md"));
const OFFICE_PARITY = readText(path.join(REPO, "docs/office-parity.md"));
const DOC_PARITY = readText(path.join(REPO, "docs/parity/doc.md"));
const DESIGN_SYSTEM = readText(path.join(REPO, "docs/design-system.md"));
const WEIGHTS = JSON.parse(readText(path.join(REPO, "scripts/node-test-weights.json")));

class FakeStyleSheet {
  constructor() { this.cssRules = []; }
  insertRule(text, at) {
    this.cssRules.splice(at, 0, { cssText: text, style: { props: {}, setProperty(k, v) { this.props[k] = v; } } });
    return at;
  }
}

const byId = (h, id) => h.document.getElementById(id);
const fire = (el, type = "change") => el.dispatchEvent({ type, target: el, bubbles: true });
const chooseRadio = (dialog, name, value) => {
  const target = dialog.querySelector(`input[name="${name}"][value="${value}"]`);
  for (const input of dialog.querySelectorAll(`input[name="${name}"]`)) input.checked = input === target;
  fire(target);
  return target;
};

function mockBridge(h, handler = () => null) {
  const bridge = h.host.__CONSORSOFFICE_DESKTOP_BRIDGE__;
  const saved = { isAvailable: bridge.isAvailable, windowCommand: bridge.windowCommand };
  const calls = [];
  bridge.isAvailable = () => true;
  bridge.windowCommand = async (key, args) => {
    calls.push([key, args]);
    return handler(key, args);
  };
  return {
    calls,
    restore() {
      bridge.isAvailable = saved.isAvailable;
      bridge.windowCommand = saved.windowCommand;
    },
  };
}

async function openDoc(win, html = "<p>첫 문단</p><p>둘째 문단</p>") {
  const h = await createWorkspaceHarness({ search: `?module=DOC&win=${win}` });
  await flushAsyncTurns(8);
  h.editor = byId(h, "doc-editor");
  h.editor.innerHTML = html;
  h.host.__CONSORSOFFICE_DOC_PAGES__.layoutNow();
  return h;
}

async function openPageSetup(h) {
  h.userClick(studioItem(h.document, "layout-paper"));
  await flushAsyncTurns(6);
  return byId(h, "doc-page-setup-dialog");
}

test("PD-1045 static contract: spacing, direction rendering, grid lines and shell tray APIs", () => {
  for (const token of [
    "gridPitchPx",
    "charsForCharInterval",
    "linesForLineInterval",
    "MAX_GRID_LINE_PITCH",
    "MAX_GRID_CHAR_SPACE",
  ]) {
    assert.ok(DOC_PAGES_CORE_JS.includes(token), `doc-pages-core has ${token}`);
  }
  for (const token of ["cleanGrid", "payloadDocGrid", "onCharIntervalInput", "onLineIntervalInput", "refreshPaperSources", "listPaperSources"]) {
    assert.ok(PAGE_SETUP_JS.includes(token), `doc-page-setup has ${token}`);
  }
  for (const token of ["syncSectionFlow", "eoDocGridLinePitch", "eoDocGridCharSpace"]) {
    assert.ok(WORD_LAYOUT_JS.includes(token), `doc-word-layout has ${token}`);
  }
  for (const token of ["applyGridMetrics", "gridPitchPx", "--doc-grid-line-pitch", "data-eo-text-direction"]) {
    assert.ok(DOC_PAGES_JS.includes(token), `doc-pages has ${token}`);
  }
  for (const token of ["--doc-grid-line-pitch", "--doc-grid-char-pitch", "eoDocGridLinePitch", "eoDocGridLines"]) {
    assert.ok(DOC_PAGE_PRINT_JS.includes(token), `doc-page-print has ${token}`);
  }
  assert.match(OFFICE_PRINT_JS, /printWebviewWith/);
  assert.match(OFFICE_PRINT_JS, /printSelected/);
  assert.ok(DESKTOP_BRIDGE_JS.includes('printWebviewWith: "print_webview_with"'));
  assert.ok(DESKTOP_BRIDGE_JS.includes('listPaperSources: "list_paper_sources"'));
  for (const token of ["MAX_GRID_LINE_PITCH", "MAX_GRID_CHAR_SPACE", "linePitch", "charSpace"]) {
    assert.ok(SAVE_META_JS.includes(token), `save payload has ${token}`);
  }
  for (const token of ["writing-mode: vertical-rl", "text-align: right", "--doc-grid-line-pitch", "--doc-grid-char-pitch", '.eo-print-body[dir="rtl"]', 'data-eo-text-direction="vertical"']) {
    assert.ok(CONTENT_CSS.includes(token), `content.css has ${token}`);
  }
  for (const token of [
    "list_paper_sources",
    "print_webview_with",
    "GetDefaultPrinterW",
    "OpenPrinterW",
    "GetPrinterW",
    "DeviceCapabilitiesW",
    "DC_BINS",
    "DC_BINNAMES",
    "dmDefaultSource",
    "NSPrinter::printerNames",
    "NSPrintInfo",
    "lpoptions",
    "InputSlot",
    "PMPrimaryPaperFeed",
    "PMPrintSettingsSetValue",
    "PM_PRIMARY_PAPER_FEED",
    "GTK",
    "linux",
  ]) {
    assert.ok(PRINT_SOURCES.includes(token), `print_sources.rs has ${token}`);
  }
  for (const command of ["print_webview_with", "list_paper_sources"]) {
    assert.ok(APP_COMMANDS.includes(`"${command}"`), `app_commands lists ${command}`);
    assert.ok(MAIN_RS.includes(`print_sources::${command}`), `main registers ${command}`);
    assert.ok(CAPABILITY.includes(`"allow-${command.replaceAll("_", "-")}"`), `capability grants ${command}`);
  }
  assert.ok(SHELL_CALLER.includes('include_str!("print_sources.rs")'));
  assert.ok(DESKTOP_CARGO.includes('"Win32_Graphics_Gdi"'));
  assert.ok(DESKTOP_CARGO.includes('"Win32_Graphics_Printing"'));
  assert.ok(DESKTOP_CARGO.includes('"Win32_Storage_Xps"'));
  assert.ok(DESKTOP_CARGO.includes('"NSPrintInfo"'));
  assert.ok(DESKTOP_CARGO.includes('"NSPrinter"'));

  for (const token of ['"linePitch"', '"charSpace"', "line_pitch", "char_space", "opt_bounded(obj, \"linePitch\""]) {
    assert.ok(JSON_LAYER.includes(token), `page_setup_json has ${token}`);
  }
  assert.ok(PAGE_FRAME.includes("A custom line pitch wins"), "DOCX writer prefers a custom line pitch");
  assert.ok(READER.includes("chars_per_line == 0 && grid.char_space > 0"), "reader derives the character count from char_space");
  assert.match(POLICY, /## PD-1045:/);
  assert.match(OFFICE_PARITY, /PD-1045/);
  assert.match(DOC_PARITY, /PD-1045/);
  assert.match(DESIGN_SYSTEM, /PD-1045/);
  assert.equal(WEIGHTS["test-webui-modal-doc-9-page-setup-pd1045.mjs"], 1);
  assert.ok(!KNOWN_VACANT_PD_NUMBERS.has(1045), "PD-1045 is a real section");
});

test("PD-1045: custom spacing recalculates counts, persists linePitch/charSpace and drives grid pitch and lines", async () => {
  const h = await openDoc("w-pd1045-spacing");
  const dialog = await openPageSetup(h);
  h.userClick(byId(h, "doc-ps-tab-grid"));
  chooseRadio(dialog, "doc-ps-grid-kind", "linesAndChars");
  byId(h, "doc-ps-grid-chars").value = "30";
  fire(byId(h, "doc-ps-grid-chars"), "input");
  byId(h, "doc-ps-grid-lines").value = "20";
  fire(byId(h, "doc-ps-grid-lines"), "input");
  assert.equal(byId(h, "doc-ps-grid-char-interval").disabled, true, "default spacing keeps the intervals read-only");
  const spacing = byId(h, "doc-ps-grid-default-spacing");
  assert.equal(spacing.disabled, false);
  spacing.checked = false;
  fire(spacing);
  assert.equal(byId(h, "doc-ps-grid-char-interval").disabled, false);
  assert.equal(byId(h, "doc-ps-grid-line-interval").disabled, false);

  const charBase = byId(h, "doc-ps-grid-char-interval").value;
  const lineBase = byId(h, "doc-ps-grid-line-interval").value;
  byId(h, "doc-ps-grid-char-interval").value = "13.5";
  fire(byId(h, "doc-ps-grid-char-interval"), "input");
  byId(h, "doc-ps-grid-line-interval").value = "24";
  fire(byId(h, "doc-ps-grid-line-interval"), "input");
  const core = h.host.__CONSORSOFFICE_DOC_PAGE_SETUP_CORE__;
  const pagesCore = h.host.__CONSORSOFFICE_DOC_PAGES_CORE__;
  const editor = h.editor;
  assert.notEqual(charBase, "");
  assert.notEqual(lineBase, "");

  h.userClick(byId(h, "btn-doc-ps-apply"));
  await flushAsyncTurns(6);
  const setup = core.parse(editor.dataset.eoPage);
  const bodyW = setup.width - setup.left - setup.right;
  const bodyH = setup.height - setup.top - setup.bottom;
  assert.equal(byId(h, "doc-ps-grid-chars").value, String(pagesCore.charsForCharInterval(bodyW, 13.5)));
  assert.equal(byId(h, "doc-ps-grid-lines").value, String(pagesCore.linesForLineInterval(bodyH, 24)));
  const docMeta = h.host.__CONSORSOFFICE_SAVE_DOC_META__;
  const meta = docMeta.readWordMeta(editor.dataset.eoWordMeta);
  assert.equal(meta.docGrid.type, "linesAndChars");
  assert.equal(meta.docGrid.linePitch, 480);
  assert.equal(meta.docGrid.charSpace, 270);
  assert.equal(meta.docGrid.charsPerLine, pagesCore.charsForCharInterval(bodyW, 13.5));
  assert.equal(meta.docGrid.linesPerPage, pagesCore.linesForLineInterval(bodyH, 24));
  assert.equal(editor.dataset.eoDocGridLinePitch, "480");
  assert.equal(editor.dataset.eoDocGridCharSpace, "270");

  const payload = core.payloadOf(editor.dataset.eoPage, editor.dataset.eoWordMeta);
  assert.deepEqual(payload.pageSetup.docGrid, {
    type: "linesAndChars",
    charsPerLine: meta.docGrid.charsPerLine,
    linesPerPage: meta.docGrid.linesPerPage,
    linePitch: 480,
    charSpace: 270,
  });

  const bodyWpx = bodyW / 15;
  const bodyHpx = bodyH / 15;
  const customPitch = pagesCore.gridPitchPx(bodyWpx, bodyHpx, meta.docGrid);
  assert.equal(customPitch.linePitch, 32, "custom linePitch 480 twips = 32 px");
  assert.equal(customPitch.charPitch, 18, "custom charSpace 270 twips = 18 px");
  const defaultPitch = pagesCore.gridPitchPx(bodyWpx, bodyHpx, { charsPerLine: 30, linesPerPage: 20 });
  assert.ok(Math.abs(defaultPitch.linePitch - bodyHpx / 20) < 0.001, "default line pitch divides the body height");
  assert.ok(Math.abs(defaultPitch.charPitch - bodyWpx / 30) < 0.001, "default char pitch divides the body width");
  editor.dataset.eoDocGridLines = "true";
  assert.ok(editor.dataset.eoDocGridLines);
});

test("PD-1045: RTL and vertical flow apply per section block and travel to printed pages", async () => {
  const h = await openDoc("w-pd1045-flow", '<p>첫 구역</p><div data-eo-section-break="nextPage"></div><p>둘째 구역</p>');
  const docMeta = h.host.__CONSORSOFFICE_SAVE_DOC_META__;
  const editor = h.editor;
  editor.dataset.eoWordMeta = docMeta.packWordMeta({
    direction: "ltr",
    textDirection: "vertical",
    sectionSetups: [{ direction: "ltr" }, { direction: "rtl", textDirection: "horizontal" }],
  });
  h.host.__CONSORSOFFICE_DOC_WORD_LAYOUT__.syncPageExtras(editor, editor.dataset.eoWordMeta);
  const blocks = [...editor.children].filter((el) => !el.classList?.contains("doc-page-layer") && el.dataset?.eoHf === undefined);
  assert.equal(blocks[0].getAttribute("dir"), null);
  assert.equal(blocks[0].dataset.eoTextDirection, "vertical");
  assert.equal(blocks[1].getAttribute("dir"), null, "the section break div keeps its own flow");
  assert.equal(blocks[2].getAttribute("dir"), "rtl");
  assert.equal(blocks[2].dataset.eoTextDirection, undefined);
  assert.equal(editor.dataset.eoTextDirection, "vertical");

  editor.dataset.eoSectionDirection = "rtl";
  editor.dataset.eoDocGridKind = "lines";
  editor.dataset.eoDocGridChars = "35";
  editor.dataset.eoDocGridLinesPerPage = "25";
  editor.dataset.eoDocGridLines = "true";
  const pagesCore = h.host.__CONSORSOFFICE_DOC_PAGES_CORE__;
  const pitch = pagesCore.gridPitchPx(600, 900, { charsPerLine: 35, linesPerPage: 25 });
  assert.equal(pitch.linePitch, 36, "grid line pitch follows body height / lines");

  const topBlocks = [...editor.children].filter((el) => !el.classList?.contains("doc-page-layer") && el.dataset?.eoHf === undefined);
  const geo = { width: 794, height: 1123, pitch: 1133, padLeft: 96, padRight: 96, padTop: 113, contentTop: 113, contentHeight: 900 };
  const plan = {
    pageCount: 1,
    geo,
    units: topBlocks.map((el, index) => ({ el, page: 0, endPage: 0, top: 120 + index * 24 })),
  };
  const pages = h.host.__CONSORSOFFICE_DOC_PAGE_PRINT__.buildPages({
    document: h.document,
    editor,
    plan,
    frame: null,
    rules: { classFor: () => "eo-paper-a4" },
    pageClass: "doc-page",
  });
  const body = pages[0].querySelector(".eo-print-body");
  assert.equal(body.getAttribute("dir"), "rtl");
  assert.equal(body.dataset.eoTextDirection, "vertical");
  assert.equal(body.dataset.eoDocGridKind, "lines");
  assert.equal(body.dataset.eoDocGridLines, "true");
  const printed = [...pages[0].querySelectorAll(".eo-print-unit > *")];
  assert.ok(printed.some((el) => el.getAttribute("dir") === "rtl"), "printed section retains dir=rtl");
  assert.ok(printed.some((el) => el.dataset.eoTextDirection === "vertical"), "printed block retains vertical text direction");
});

test("PD-1045: paper source list comes from the shell, keeps stored bins, and printing passes the bins to print_webview_with", async () => {
  const h = await openDoc("w-pd1045-source");
  const editor = h.editor;
  const bridge = mockBridge(h, (key) => {
    if (key === "listPaperSources") {
      return {
        platform: "windows",
        supported: true,
        reason: "",
        printer: "Office Printer",
        trays: [
          { id: 2, name: "Tray 2", default: true },
          { id: 3, name: "Tray 3", default: false },
        ],
      };
    }
    return undefined;
  });
  try {
    const dialog = await openPageSetup(h);
    await flushAsyncTurns(4);
    h.userClick(byId(h, "doc-ps-tab-paper"));
    const first = byId(h, "doc-ps-source-first");
    const other = byId(h, "doc-ps-source-other");
    assert.deepEqual([...first.querySelectorAll("option")].map((o) => [o.value, o.textContent]), [
      ["0", "기본 용지함"],
      ["2", "Tray 2"],
      ["3", "Tray 3"],
    ]);
    assert.equal([...first.querySelectorAll("option")].find((o) => o.value === "2").dataset.eoDefault, "true");
    first.value = "2";
    fire(first);
    other.value = "3";
    fire(other);
    h.userClick(byId(h, "btn-doc-ps-apply"));
    await flushAsyncTurns(6);
    const docMeta = h.host.__CONSORSOFFICE_SAVE_DOC_META__;
    const meta = docMeta.readWordMeta(editor.dataset.eoWordMeta);
    assert.deepEqual(meta.paperSource, { first: 2, other: 3 });
    const payload = h.host.__CONSORSOFFICE_DOC_PAGE_SETUP_CORE__.payloadOf(editor.dataset.eoPage, editor.dataset.eoWordMeta);
    assert.deepEqual(payload.pageSetup.paperSource, { first: 2, other: 3 });

    h.host.CSSStyleSheet = FakeStyleSheet;
    h.host.requestAnimationFrame = (cb) => cb();
    h.host.getComputedStyle = () => ({ getPropertyValue: (p) => (p === "font-size" ? "11pt" : "") });
    h.document.adoptedStyleSheets = [];
    bridge.calls.length = 0;
    h.document.defaultView.__CONSORSOFFICE_NATIVE_MENU__("file:print");
    await flushAsyncTurns(8);
    const prints = bridge.calls.filter(([key]) => key.startsWith("printWebview"));
    assert.deepEqual(prints, [["printWebviewWith", { first: 2, other: 3 }]]);
  } finally {
    bridge.restore();
  }

  const h2 = await openDoc("w-pd1045-source-fallback");
  const docMeta2 = h2.host.__CONSORSOFFICE_SAVE_DOC_META__;
  h2.editor.dataset.eoWordMeta = docMeta2.packWordMeta({ paperSource: { first: 9, other: 0 } });
  const bridge2 = mockBridge(h2, (key) => key === "listPaperSources" ? { platform: "linux", supported: false, reason: "GTK", printer: null, trays: [] } : undefined);
  try {
    await openPageSetup(h2);
    await flushAsyncTurns(4);
    h2.userClick(byId(h2, "doc-ps-tab-paper"));
    const first = byId(h2, "doc-ps-source-first");
    assert.equal(first.value, "9", "a stored bin not listed by the printer remains selected");
    assert.equal([...first.querySelectorAll("option")].find((o) => o.value === "9").textContent, "용지함 9");
    assert.equal(first.title, "GTK");
  } finally {
    bridge2.restore();
  }
});
