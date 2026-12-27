import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";
import { styleRules } from "./design-guard.mjs";
import { designDocViolations, readTokenMap, tokenPx } from "./design-tokens.mjs";
import { KNOWN_VACANT_PD_NUMBERS } from "./policy-decisions-contract.mjs";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule } from "./test-support/modules.mjs";
import { demoHtml } from "./test-support/demo-fixtures.mjs";

// PD-1003: SHEET page setup dialog (4 tabs, live margin preview, separate header/footer edit modal with
// 7 working token insertion tools, default cell-error wording, 1-box unit steppers, width/inset/label tokens).

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI = (name) => readText(path.join(REPO, "crates/consorsoffice-app/ui", name));
const TOKENS = UI("tokens.css");
const SHELL = UI("shell.css");
const DESIGN_SYSTEM = readText(path.join(REPO, "docs/design-system.md"));
const POLICY = readText(path.join(REPO, "docs/policy-decisions.md"));
const PARITY = readText(path.join(REPO, "docs/parity/sheet.md"));
const WEIGHTS = JSON.parse(readText(path.join(REPO, "scripts/node-test-weights.json")));

const rules = styleRules(SHELL);
const ruleWith = (selector) => rules.filter((r) => r.selector === selector);
const declarations = (selector) => {
  const map = new Map();
  for (const rule of ruleWith(selector)) for (const [name, value] of rule.declarations) map.set(name, value);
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

test("PD-1003 tokens define width/label/stepper values and match docs/design-system.md", () => {
  const tokens = readTokenMap(TOKENS);
  assert.equal(tokenPx(tokens, "--sheet-page-field-inset"), 9);
  assert.equal(tokenPx(tokens, "--sheet-page-stepper-width"), 16);
  assert.equal(tokenPx(tokens, "--sheet-page-stepper-glyph-width"), 6);
  assert.equal(tokenPx(tokens, "--sheet-page-stepper-glyph-height"), 3.5);
  assert.equal(tokenPx(tokens, "--sheet-page-width-sm"), 88);
  assert.equal(tokenPx(tokens, "--sheet-page-width-md"), 136);
  assert.equal(tokenPx(tokens, "--sheet-page-width-lg"), 200);
  assert.equal(tokenPx(tokens, "--sheet-page-label-col"), 125);
  assert.deepEqual(designDocViolations(DESIGN_SYSTEM, TOKENS), []);
});

test("PD-1003 applies the 1-box unit/stepper form and single chevron-down combos to #sheet-page-dialog (and #sheet-hf-picture-dialog, PD-1053)", () => {
  const wrapper = declarations(":is(#sheet-page-dialog, #sheet-hf-picture-dialog) .eo-stepper.eo-stepper");
  assert.equal(wrapper.get("grid-template-columns"), "auto auto minmax(0, 1fr) var(--sheet-page-stepper-width)");
  assert.equal(wrapper.get("padding"), "0 0 0 calc(var(--control-inset-sm) - var(--control-border-width))");
  assert.equal(wrapper.get("text-align"), "left");

  const input = declarations(":is(#sheet-page-dialog, #sheet-hf-picture-dialog) .eo-stepper > input.eo-stepper-input.eo-stepper-input");
  assert.equal(input.get("text-align"), "left");
  assert.equal(input.get("field-sizing"), "content");
  assert.equal(input.get("font-variant-numeric"), "tabular-nums");

  const buttons = declarations(":is(#sheet-page-dialog, #sheet-hf-picture-dialog) .eo-stepper > .eo-stepper-buttons");
  assert.equal(buttons.get("grid-area"), "1 / 4");
  assert.equal(buttons.get("inline-size"), "var(--sheet-page-stepper-width)");
  assert.equal(buttons.get("background"), "transparent");

  const divider = declarations(":is(#sheet-page-dialog, #sheet-hf-picture-dialog) .eo-stepper > .eo-stepper-buttons::after");
  assert.equal(divider.get("content"), "none");
});

test("PD-1003 margin preview updates live for orientation and horizontal/vertical centering", async () => {
  const h = await openSheetPage();
  const { document } = h;
  document.querySelector('#sheet-page-dialog [data-sp-tab="margin"]').click();
  assert.equal(document.getElementById("sp-pane-margin").hidden, false);
  const paper = document.getElementById("sp-mp-paper");
  const table = document.getElementById("sp-mp-table");
  assert.ok(paper && table, "live margin preview SVG exists");
  const portraitW = Number(paper.getAttribute("width"));
  const portraitH = Number(paper.getAttribute("height"));
  assert.ok(portraitH > portraitW, "portrait preview is taller than wide");
  const beforeTransform = table.getAttribute("transform");

  const centerH = document.getElementById("sp-center-h");
  centerH.checked = true;
  centerH.dispatchEvent({ type: "change", target: centerH, bubbles: true });
  const afterH = table.getAttribute("transform");
  assert.notEqual(afterH, beforeTransform, "horizontal centering shifts the miniature sheet preview");

  const centerV = document.getElementById("sp-center-v");
  centerV.checked = true;
  centerV.dispatchEvent({ type: "change", target: centerV, bubbles: true });
  const afterHV = table.getAttribute("transform");
  assert.notEqual(afterHV, afterH, "vertical centering shifts the miniature sheet preview");

  const land = document.getElementById("sp-landscape");
  land.checked = true;
  land.dispatchEvent({ type: "change", target: land, bubbles: true });
  assert.ok(Number(paper.getAttribute("width")) > Number(paper.getAttribute("height")), "landscape flips the margin preview paper");
  document.getElementById("sheet-page-dialog").close();
});

test("PD-1003 separate header/footer edit modal inserts working tokens and expands live previews", async () => {
  const h = await openSheetPage();
  const { document } = h;
  document.querySelector('#sheet-page-dialog [data-sp-tab="headerfooter"]').click();

  document.getElementById("sp-header-edit-btn").click();
  const modal = document.getElementById("sheet-hf-edit-dialog");
  assert.equal(modal.open, true);
  assert.equal(document.getElementById("sheet-hf-edit-title").textContent, "머리글");
  const tools = [...modal.querySelectorAll("[data-hf-token]")];
  assert.equal(tools.length, 7, "the 7 direct token insertion icon buttons are shown (picture insert handles &[그림])");
  assert.deepEqual(
    tools.map((b) => b.dataset.hfToken),
    ["&[페이지]", "&[전체 페이지 수]", "&[날짜]", "&[시간]", "&[경로]&[파일]", "&[파일]", "&[탭]"],
  );
  assert.equal(modal.querySelectorAll(".sheet-hf-toolbar button.dialog-btn").length, 10, "the 10 reference toolbar icon buttons are shown");

  const center = document.getElementById("sp-hf-edit-center");
  center.dispatchEvent({ type: "focus", target: center, bubbles: false });
  tools[0].click();
  tools[6].click();
  assert.equal(center.value, "&[페이지]&[탭]");

  document.getElementById("btn-sheet-hf-edit-ok").click();
  assert.equal(modal.open, false);
  assert.equal(document.getElementById("sp-header-preset").value, "custom");
  assert.equal(document.getElementById("sp-header-center").value, "&[페이지]&[탭]");
  assert.equal(
    document.querySelector('#sp-header-preview-text [data-hf-side="center"]').textContent,
    "1Sheet1",
    "custom tokens expand in the live preview",
  );

  document.getElementById("sp-footer-edit-btn").click();
  assert.equal(modal.open, true);
  assert.equal(document.getElementById("sheet-hf-edit-title").textContent, "바닥글");
  modal.close();
  document.getElementById("sheet-page-dialog").close();
});

test("PD-1003 sheet tab uses 표시된 대로 default, updates page-order arrows, and footer keeps 취소→확인", async () => {
  const h = await openSheetPage();
  const { document } = h;
  const page = document.getElementById("sheet-page-dialog");
  document.querySelector('#sheet-page-dialog [data-sp-tab="sheet"]').click();
  assert.deepEqual(
    [...document.querySelectorAll("#sp-cell-error option")].map((o) => [o.value, o.textContent]),
    [["none", "표시된 대로"], ["blank", "<공백>"], ["dash", "--"], ["na", "#N/A"]],
  );
  assert.equal(document.getElementById("sp-order-arrow-down").hidden, false);
  assert.equal(document.getElementById("sp-order-arrow-over").hidden, true);
  const over = document.getElementById("sp-order-over");
  over.checked = true;
  over.dispatchEvent({ type: "change", target: over, bubbles: true });
  assert.equal(document.getElementById("sp-order-arrow-down").hidden, true);
  assert.equal(document.getElementById("sp-order-arrow-over").hidden, false);

  assert.deepEqual(
    [...page.querySelectorAll(".sheet-page-actions button")].map((b) => b.textContent.trim()),
    ["인쇄(P)...", "인쇄 미리 보기(W)...", "옵션(O)..."],
  );
  assert.deepEqual(
    [...page.querySelectorAll(".dialog-footer button")].map((b) => b.textContent.trim()),
    ["취소", "확인"],
  );
  assert.deepEqual(
    [...document.querySelectorAll("#sheet-hf-edit-dialog .dialog-footer button")].map((b) => b.textContent.trim()),
    ["취소", "확인"],
  );
  page.close();
});

test("PD-1003 policy entry, parity notes, weights and vacant range are registered", () => {
  assert.match(POLICY, /^## PD-1003: /m);
  assert.match(POLICY, /- \*\*Decision \(`PD-1003`\)\*\*/);
  assert.match(POLICY, /scripts\/test-webui-modal-sheet-page-setup-pd1003\.mjs/);
  assert.match(PARITY, /PD-1003/);
  assert.ok(Number.isInteger(WEIGHTS["test-webui-modal-sheet-page-setup-pd1003.mjs"]) && WEIGHTS["test-webui-modal-sheet-page-setup-pd1003.mjs"] >= 1);
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1003), false, "PD-1003 is used, not vacant");
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1002), false, "PD-1002 is used by the merged doc-9 page setup work");
});
