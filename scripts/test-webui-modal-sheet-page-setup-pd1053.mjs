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

// PD-1053: WebKit measurement fixes for the sheet page setup dialogs: the header/footer edit toolbar
// wraps into two rows instead of clipping, the picture format dialog uses the 88px one-box stepper and
// 8px label gap, and the first page number field uses the 88px width token.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI = (name) => readText(path.join(REPO, "crates/consorsoffice-app/ui", name));
const HTML = UI("index.html");
const SHELL = UI("shell.css");
const DESIGN_SYSTEM = readText(path.join(REPO, "docs/design-system.md"));
const POLICY = readText(path.join(REPO, "docs/policy-decisions.md"));
const PARITY = readText(path.join(REPO, "docs/parity/sheet.md"));
const DIALOGS = readText(path.join(REPO, "scripts/webkit-dom/dialogs.mjs"));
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

async function openPageSetup() {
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

test("PD-1053/PD-1090 the header/footer edit toolbar shows the 10 reference icon buttons in one grouped row without clipping", async () => {
  const h = await openPageSetup();
  const { document } = h;
  document.querySelector('#sheet-page-dialog [data-sp-tab="headerfooter"]').click();
  document.getElementById("sp-header-edit-btn").click();
  const modal = document.getElementById("sheet-hf-edit-dialog");
  assert.equal(modal.open, true);
  const toolbar = modal.querySelector(".sheet-hf-toolbar");
  const rows = [...toolbar.querySelectorAll(":scope > .dialog-row.sheet-hf-toolbar-row")];
  assert.equal(rows.length, 1);
  const groups = [...rows[0].querySelectorAll(":scope > .sheet-hf-toolbar-group")];
  assert.equal(groups.length, 5);
  assert.deepEqual(
    groups.map((group) => [...group.querySelectorAll("button.dialog-btn.sheet-hf-icon-btn")].map((b) => b.getAttribute("aria-label"))),
    [
      ["텍스트 서식"],
      ["페이지 번호 삽입", "전체 페이지 수 삽입"],
      ["날짜 삽입", "시간 삽입"],
      ["파일 경로 삽입", "파일 이름 삽입", "시트 이름 삽입"],
      ["그림 삽입", "그림 서식"],
    ],
  );
  assert.equal(toolbar.querySelectorAll("button.dialog-btn.sheet-hf-icon-btn").length, 10);
  assert.equal(modal.querySelector(".dialog-row.sheet-hf-toolbar")?.classList.contains("sheet-hf-toolbar-row") ?? false, false);

  const box = declarations("#sheet-hf-edit-dialog .sheet-hf-toolbar");
  assert.equal(box.get("display"), "flex");
  assert.equal(box.get("flex-direction"), "column");
  const row = declarations("#sheet-hf-edit-dialog .sheet-hf-toolbar-row");
  assert.equal(row.get("gap"), "var(--space-4)");
  assert.equal(row.get("margin-bottom"), "0");
  const button = declarations("#sheet-hf-edit-dialog .sheet-hf-toolbar-row .dialog-btn");
  assert.equal(button.get("flex"), "none");
  assert.ok(HTML.includes('<div class="sheet-hf-toolbar" role="toolbar"'), "the toolbar wrapper is no longer a single .dialog-row");
});

test("PD-1053 the picture format dialog uses the 88px one-box stepper and 8px label gap", async () => {
  const h = await openPageSetup();
  const { document } = h;
  document.querySelector('#sheet-page-dialog [data-sp-tab="headerfooter"]').click();
  document.getElementById("sp-header-edit-btn").click();
  h.host.FileReader = class {
    readAsDataURL() {
      this.result = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
      this.onload?.();
    }
  };
  const input = document.getElementById("sp-hf-picture-file");
  Object.defineProperty(input, "files", { value: [{ name: "logo.png", size: 100 }], configurable: true });
  input.dispatchEvent(new Event("change", { bubbles: true }));
  await flushAsyncTurns(10);
  document.getElementById("sp-hf-picture-format").click();
  assert.equal(document.getElementById("sheet-hf-picture-dialog").open, true);

  const row = declarations("#sheet-hf-picture-dialog .dialog-row");
  assert.equal(row.get("gap"), "var(--label-control-gap)");
  const stepper = declarations("#sheet-hf-picture-dialog .eo-stepper.dialog-input");
  assert.equal(stepper.get("width"), "var(--sheet-page-width-sm)");
  assert.equal(stepper.get("min-width"), "var(--sheet-page-width-sm)");
  assert.equal(SHELL.includes("#sheet-hf-picture-dialog .dialog-input { width: 72px; }"), false, "the 72px literal override is gone");
  assert.ok(SHELL.includes(":is(#sheet-page-dialog, #sheet-hf-picture-dialog) .eo-stepper.eo-stepper {"), "picture format shares the one-box stepper block");
  assert.ok(SHELL.includes(":is(#sheet-page-dialog, #sheet-hf-picture-dialog) .eo-stepper > .eo-stepper-buttons {"), "the chevrons sit inside the box right end");
});

test("PD-1053 the first page number stepper uses the 88px width token", () => {
  const stepper = declarations("#sheet-page-dialog .sheet-page-paper-row .eo-stepper.dialog-input");
  assert.equal(stepper.get("width"), "var(--sheet-page-width-sm)");
  assert.equal(stepper.get("min-width"), "var(--sheet-page-width-sm)");
  assert.equal(stepper.get("flex"), "none");
});

test("PD-1053 policy numbering, docs, weights and dialog registration stay consistent", () => {
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1051), true, "vacant 1051 stays reserved");
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1052), true, "vacant 1052 stays reserved");
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1053), false, "PD-1053 is used, not vacant");
  assert.match(POLICY, /^## PD-1053: /m);
  assert.match(DESIGN_SYSTEM, /PD-1053/);
  assert.match(PARITY, /PD-1053/);
  assert.equal(WEIGHTS["test-webui-modal-sheet-page-setup-pd1053.mjs"], 2);
  for (const id of ["sheet-page-dialog", "sheet-hf-edit-dialog", "sheet-hf-picture-dialog", "sheet-hf-text-format-dialog"]) {
    assert.ok(DIALOGS.includes(`"${id}"`), `dialogs.mjs registers ${id}`);
  }
});
