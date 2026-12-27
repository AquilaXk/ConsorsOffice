import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";
import { styleRules } from "./design-guard.mjs";
import { readTokenMap, tokenPx } from "./design-tokens.mjs";
import { KNOWN_VACANT_PD_NUMBERS } from "./policy-decisions-contract.mjs";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule } from "./test-support/modules.mjs";
import { demoHtml } from "./test-support/demo-fixtures.mjs";

// PD-1037: SHEET page setup rework — above-label gap uses the 10px token in the margin/header-footer tabs
// and the edit modal, and the reference print/print-preview buttons act on the committed page setup.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI = (name) => readText(path.join(REPO, "crates/consorsoffice-app/ui", name));
const TOKENS = UI("tokens.css");
const SHELL = UI("shell.css");
const HTML = UI("index.html");
const DESIGN_SYSTEM = readText(path.join(REPO, "docs/design-system.md"));
const POLICY = readText(path.join(REPO, "docs/policy-decisions.md"));
const PARITY = readText(path.join(REPO, "docs/parity/sheet.md"));
const WEIGHTS = JSON.parse(readText(path.join(REPO, "scripts/node-test-weights.json")));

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

test("PD-1037 above-label gaps use --label-control-gap-above in the margin, header/footer and edit-modal groups", () => {
  assert.equal(tokenPx(readTokenMap(TOKENS), "--label-control-gap-above"), 10);
  for (const selector of [
    "#sheet-page-dialog .sheet-page-margin-slot",
    "#sheet-page-dialog .sheet-hf-group",
    "#sheet-hf-edit-dialog .sheet-hf-section",
  ]) {
    assert.equal(declarations(selector).get("gap"), "var(--label-control-gap-above)", selector);
  }
  assert.doesNotMatch(SHELL, /#sheet-page-dialog \.sheet-page-margin-slot \{[^}]*gap: var\(--space-2\)/);
  assert.doesNotMatch(SHELL, /#sheet-page-dialog \.sheet-hf-group \{[^}]*gap: var\(--space-2\)/);
});

test("PD-1037 print and print-preview buttons sit above the cancel/confirm footer", async () => {
  const h = await openSheetPage();
  const { document } = h;
  const dialog = document.getElementById("sheet-page-dialog");
  assert.equal(document.getElementById("btn-sheet-page-print").textContent, "인쇄(P)...");
  assert.equal(document.getElementById("btn-sheet-page-print-preview").textContent, "인쇄 미리 보기(W)...");
  assert.equal(document.getElementById("btn-sheet-page-options").textContent, "옵션(O)...");
  assert.equal(declarations("#sheet-page-dialog .sheet-page-actions").get("justify-content"), "center");
  assert.deepEqual(
    [...dialog.querySelectorAll(".sheet-page-actions button")].map((b) => b.textContent.trim()),
    ["인쇄(P)...", "인쇄 미리 보기(W)...", "옵션(O)..."],
  );
  assert.deepEqual(
    [...dialog.querySelectorAll(".dialog-footer button")].map((b) => b.textContent.trim()),
    ["취소", "확인"],
  );
  assert.ok(HTML.includes("인쇄(P)&#46;&#46;&#46;") && HTML.includes("인쇄 미리 보기(W)&#46;&#46;&#46;"), "entities keep index.html free of raw three-dot ellipses");
  dialog.close();
});

test("PD-1037 인쇄 미리 보기 commits the setup and opens the preview, while 인쇄 runs the print path", async () => {
  const h = await openSheetPage();
  const { document } = h;
  const calls = [];
  h.host.__CONSORSOFFICE_PRINT_PREVIEW__ = { open: () => calls.push("preview") };
  const officePrint = h.host.__CONSORSOFFICE_OFFICE_PRINT__;
  const originalPrint = officePrint.print;
  officePrint.print = () => {
    calls.push("print");
    return Promise.resolve(true);
  };
  try {
    const dialog = document.getElementById("sheet-page-dialog");
    const paper = document.getElementById("sp-paper");
    paper.value = "8";
    paper.dispatchEvent({ type: "change", target: paper, bubbles: true });
    document.getElementById("btn-sheet-page-print-preview").click();
    await flushAsyncTurns(20);
    assert.deepEqual(calls, ["preview"]);
    assert.equal(dialog.open, false);
    assert.equal(h.host.__CONSORSOFFICE_SHEET_LAYOUT__.pageOf("Sheet1").paper, 8, "the setup is committed before the preview opens");

    h.userClick(document.querySelector('.md-item[data-sheet-act="page-setup"]'));
    await flushAsyncTurns(20);
    const top = document.getElementById("sp-top");
    top.value = "25";
    top.dispatchEvent({ type: "change", target: top, bubbles: true });
    document.getElementById("btn-sheet-page-print").click();
    await flushAsyncTurns(20);
    assert.deepEqual(calls, ["preview", "print"]);
    assert.equal(dialog.open, false);
    assert.equal(h.host.__CONSORSOFFICE_SHEET_LAYOUT__.pageOf("Sheet1").margins.top, 984, "25mm is stored as thousandths of an inch before printing");
  } finally {
    officePrint.print = originalPrint;
  }
});

test("PD-1037 a wrong field keeps the dialog open and starts neither print nor preview", async () => {
  const h = await openSheetPage();
  const { document } = h;
  const calls = [];
  h.host.__CONSORSOFFICE_PRINT_PREVIEW__ = { open: () => calls.push("preview") };
  const officePrint = h.host.__CONSORSOFFICE_OFFICE_PRINT__;
  const originalPrint = officePrint.print;
  officePrint.print = () => {
    calls.push("print");
    return Promise.resolve(true);
  };
  try {
    const percent = document.getElementById("sp-percent");
    percent.value = "9";
    percent.dispatchEvent({ type: "change", target: percent, bubbles: true });
    document.getElementById("btn-sheet-page-print").click();
    await flushAsyncTurns(20);
    assert.equal(document.getElementById("sheet-page-dialog").open, true);
    assert.equal(document.getElementById("sp-status").textContent, "배율은 10에서 400 사이여야 합니다");
    assert.deepEqual(calls, []);
  } finally {
    officePrint.print = originalPrint;
    document.getElementById("sheet-page-dialog").close();
  }
});

test("PD-1037 policy entry, parity notes, weights and vacant range are registered", () => {
  assert.match(POLICY, /^## PD-1037: /m);
  assert.match(POLICY, /- \*\*Decision \(`PD-1037`\)\*\*/);
  assert.match(POLICY, /scripts\/test-webui-modal-sheet-page-setup-pd1037\.mjs/);
  assert.match(PARITY, /PD-1037/);
  assert.match(DESIGN_SYSTEM, /PD-1037/);
  assert.ok(Number.isInteger(WEIGHTS["test-webui-modal-sheet-page-setup-pd1037.mjs"]) && WEIGHTS["test-webui-modal-sheet-page-setup-pd1037.mjs"] >= 1);
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1037), false, "PD-1037 is used, not vacant");
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1036), false, "PD-1036 is used by the merged doc-9 page setup work");
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1004), false, "PD-1004 is used by the merged doc-14 work");
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1005), false, "PD-1005 is used by the merged doc-23 work");
});
