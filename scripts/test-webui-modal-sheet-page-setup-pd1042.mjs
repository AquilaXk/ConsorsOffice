import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";
import { styleRules } from "./design-guard.mjs";
import { KNOWN_VACANT_PD_NUMBERS } from "./policy-decisions-contract.mjs";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule } from "./test-support/modules.mjs";
import { demoHtml } from "./test-support/demo-fixtures.mjs";

// PD-1042: the sheet page setup dialog's 프린터 옵션(O)... button opens the OS printer options through
// the shell's printer_options command without closing the page setup dialog or committing its fields.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI = (name) => readText(path.join(REPO, "crates/consorsoffice-app/ui", name));
const HTML = UI("index.html");
const BRIDGE = UI("desktop-bridge.js");
const PAGE = UI("sheet-page.js");
const SHELL = UI("shell.css");
const DESIGN_SYSTEM = readText(path.join(REPO, "docs/design-system.md"));
const POLICY = readText(path.join(REPO, "docs/policy-decisions.md"));
const PARITY = readText(path.join(REPO, "docs/parity/sheet.md"));
const WEIGHTS = JSON.parse(readText(path.join(REPO, "scripts/node-test-weights.json")));
const RUST = readText(path.join(REPO, "crates/consorsoffice-desktop/src/printer_options.rs"));
const APP_COMMANDS = readText(path.join(REPO, "crates/consorsoffice-desktop/src/app_commands.rs"));
const CAPABILITY = readText(path.join(REPO, "crates/consorsoffice-desktop/capabilities/main-window.json"));
const MAIN = readText(path.join(REPO, "crates/consorsoffice-desktop/src/main.rs"));

const rules = styleRules(SHELL);
const declarations = (selector) => {
  const map = new Map();
  for (const rule of rules) {
    if (!rule.selector.split(",").map((p) => p.trim()).includes(selector)) continue;
    for (const [name, value] of rule.declarations) map.set(name, value);
  }
  return map;
};

async function openSheetPage() {
  const h = await createWorkspaceHarness({
    transformHtml: demoHtml,
    tauriInvoke: async (command, args) => {
      if (command === "get_workspace_bootstrap") return JSON.stringify({ platform: "macOS", shortcutModifier: "⌘", sheetSessions: true, openTabs: [] });
      if (command === "evaluate_sheet") {
        const body = JSON.parse(args.payload);
        return { open: { session: "s1" }, apply: { session: "s1", changed: [], circular: false }, close: { closed: true } }[body.sessionAction] ?? {};
      }
      return { status: "ok" };
    },
  });
  switchModule(h.document, "SHEET");
  await flushAsyncTurns(10);
  h.userClick(h.document.querySelector('.md-item[data-sheet-act="page-setup"]'));
  await flushAsyncTurns(20);
  return h;
}

test("PD-1042 옵션(O)... sits after 인쇄 미리 보기 in the page setup action row", async () => {
  const h = await openSheetPage();
  const { document } = h;
  const dialog = document.getElementById("sheet-page-dialog");
  const options = document.getElementById("btn-sheet-page-options");
  assert.equal(options.textContent, "옵션(O)...");
  assert.deepEqual(
    [...dialog.querySelectorAll(".sheet-page-actions button")].map((b) => b.textContent.trim()),
    ["인쇄(P)...", "인쇄 미리 보기(W)...", "옵션(O)..."],
  );
  assert.equal(declarations("#sheet-page-dialog .sheet-page-actions").get("justify-content"), "center");
  assert.ok(HTML.includes("옵션(O)&#46;&#46;&#46;"), "entities keep index.html free of raw three-dot ellipses");
  dialog.close();
});

test("PD-1042 옵션(O)... asks the shell for printer options and keeps the page setup dialog open", async () => {
  const h = await openSheetPage();
  const { document } = h;
  const calls = [];
  const bridge = h.host.__CONSORSOFFICE_DESKTOP_BRIDGE__;
  const original = bridge.windowCommand;
  bridge.windowCommand = (key, args) => {
    calls.push([key, args]);
    return Promise.resolve();
  };
  try {
    const dialog = document.getElementById("sheet-page-dialog");
    const paper = document.getElementById("sp-paper");
    paper.value = "8";
    paper.dispatchEvent({ type: "change", target: paper, bubbles: true });
    document.getElementById("btn-sheet-page-options").click();
    await flushAsyncTurns(20);
    assert.deepEqual(calls, [["printerOptions", undefined]]);
    assert.equal(dialog.open, true, "printer options do not close the page setup dialog");
    assert.equal(h.host.__CONSORSOFFICE_SHEET_LAYOUT__.pageOf("Sheet1")?.paper ?? 9, 9, "the uncommitted field is not applied by the options button");
  } finally {
    bridge.windowCommand = original;
    document.getElementById("sheet-page-dialog").close();
  }
});

test("PD-1042 a shell error is shown in the dialog status and keeps it open", async () => {
  const h = await openSheetPage();
  const { document } = h;
  const bridge = h.host.__CONSORSOFFICE_DESKTOP_BRIDGE__;
  const original = bridge.windowCommand;
  bridge.windowCommand = () => Promise.reject(new Error("프린터 옵션을 열지 못했습니다."));
  try {
    document.getElementById("btn-sheet-page-options").click();
    await flushAsyncTurns(20);
    assert.equal(document.getElementById("sheet-page-dialog").open, true);
    assert.equal(document.getElementById("sp-status").textContent, "프린터 옵션을 열지 못했습니다.");
  } finally {
    bridge.windowCommand = original;
    document.getElementById("sheet-page-dialog").close();
  }
});

test("PD-1042 bridge, shell command, capability and native printer options are wired", () => {
  assert.match(BRIDGE, /printerOptions: "printer_options"/);
  assert.match(PAGE, /bridge\.windowCommand\("printerOptions"\)/);
  assert.match(APP_COMMANDS, /"printer_options"/);
  assert.match(CAPABILITY, /"allow-printer-options"/);
  assert.match(MAIN, /mod printer_options;/);
  assert.match(MAIN, /printer_options::printer_options/);
  assert.match(MAIN, /printer_options::restore\(app\.handle\(\)\)/);
  assert.match(RUST, /NSPrintPanel::printPanel/);
  assert.match(RUST, /printer-options\.bin/);
  assert.match(RUST, /DocumentPropertiesW/);
  assert.match(RUST, /SetPrinterW/);
});

test("PD-1042 policy entry, parity notes, weights and vacant range are registered", () => {
  assert.match(POLICY, /^## PD-1042: /m);
  assert.match(POLICY, /- \*\*Decision \(`PD-1042`\)\*\*/);
  assert.match(POLICY, /scripts\/test-webui-modal-sheet-page-setup-pd1042\.mjs/);
  assert.match(PARITY, /PD-1042/);
  assert.match(DESIGN_SYSTEM, /PD-1042/);
  assert.ok(Number.isInteger(WEIGHTS["test-webui-modal-sheet-page-setup-pd1042.mjs"]) && WEIGHTS["test-webui-modal-sheet-page-setup-pd1042.mjs"] >= 1);
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1042), false, "PD-1042 is used, not vacant");
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1041), false, "PD-1041 is used by the merged doc-9 page setup work");
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1038), false, "PD-1038 is used by the merged doc-23 work");
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1039), true, "reserved gap 1039 stays registered");
});
