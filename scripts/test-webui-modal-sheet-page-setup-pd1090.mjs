import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";
import {
  KNOWN_VACANT_PD_NUMBERS,
  POLICY_REL,
  checkPolicyDecisions,
  policyDecisionStats,
} from "./policy-decisions-contract.mjs";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule } from "./test-support/modules.mjs";
import { demoHtml } from "./test-support/demo-fixtures.mjs";

// PD-1090: SHEET page setup 1:1 reference bundle — 6 missing icons + full 10-icon header/footer toolbar,
// interactive non-modal RefEdit cell/row/col range picking, titlebar help `?` toggle across all 4 dialogs,
// reference label `시작 페이지 번호:`, and access-key bindings.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));
const HTML = read("crates/consorsoffice-app/ui/index.html");
const ICONS_JS = read("crates/consorsoffice-app/ui/icons.js");
const DESIGN_SYSTEM = read("docs/design-system.md");
const POLICY = read(POLICY_REL);
const PARITY = read("docs/parity/sheet.md");
const WEIGHTS = JSON.parse(read("scripts/node-test-weights.json"));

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

test("PD-1090 defines all 13 sheet page setup icons without mutating existing ribbon icons", () => {
  const host = {};
  const prev = globalThis.__CONSORSOFFICE_HOST_ENV__;
  globalThis.__CONSORSOFFICE_HOST_ENV__ = host;
  try {
    new Function(ICONS_JS)();
  } finally {
    globalThis.__CONSORSOFFICE_HOST_ENV__ = prev;
  }
  const api = host.__CONSORSOFFICE_ICONS__;
  const mk = (tag) => ({
    tagName: tag.toUpperCase(),
    attributes: {},
    children: [],
    setAttribute(k, v) { this.attributes[k] = String(v); },
    appendChild(c) { this.children.push(c); return c; },
  });
  const doc = { createElementNS: (_ns, t) => mk(t), createElement: (t) => mk(t) };

  const required = [
    "dialog-help",
    "sheet-refedit",
    "sheet-refedit-expand",
    "sheet-hf-format-text",
    "sheet-hf-page-number",
    "sheet-hf-total-pages",
    "sheet-hf-date",
    "sheet-hf-time",
    "sheet-hf-file-path",
    "sheet-hf-file-name",
    "sheet-hf-sheet-name",
    "sheet-hf-insert-picture",
    "sheet-hf-picture-format",
  ];
  for (const key of required) {
    const svg = api.createIcon(doc, key);
    assert.equal(svg.attributes.viewBox, "0 0 24 24", key);
    assert.ok(svg.children.length >= 1, `${key} has SVG paths`);
  }
  for (const untouched of ["hash", "total-pages", "calendar", "datetime", "folder-open", "file-name", "table", "image", "font-dialog"]) {
    const svg = api.createIcon(doc, untouched);
    assert.equal(svg.attributes.viewBox, "0 0 24 24", untouched);
    assert.ok(svg.children.length >= 1, `${untouched} remains intact`);
  }
});

test("PD-1090 header/footer edit modal renders all 10 reference icons in 5 groups with working actions", async () => {
  const h = await openSheetPage();
  const { document } = h;
  document.querySelector('#sheet-page-dialog [data-sp-tab="headerfooter"]').click();
  document.getElementById("sp-header-edit-btn").click();
  const modal = document.getElementById("sheet-hf-edit-dialog");
  assert.equal(modal.open, true);

  const buttons = [...modal.querySelectorAll(".sheet-hf-toolbar-row button.sheet-hf-icon-btn")];
  assert.equal(buttons.length, 10);
  assert.deepEqual(
    buttons.map((b) => [b.dataset.icon, b.getAttribute("aria-label")]),
    [
      ["sheet-hf-format-text", "텍스트 서식"],
      ["sheet-hf-page-number", "페이지 번호 삽입"],
      ["sheet-hf-total-pages", "전체 페이지 수 삽입"],
      ["sheet-hf-date", "날짜 삽입"],
      ["sheet-hf-time", "시간 삽입"],
      ["sheet-hf-file-path", "파일 경로 삽입"],
      ["sheet-hf-file-name", "파일 이름 삽입"],
      ["sheet-hf-sheet-name", "시트 이름 삽입"],
      ["sheet-hf-insert-picture", "그림 삽입"],
      ["sheet-hf-picture-format", "그림 서식"],
    ],
  );
  for (const btn of buttons) {
    assert.ok(btn.querySelector("svg.eo-icon"), `${btn.dataset.icon} renders inline SVG`);
  }
  assert.equal(document.getElementById("sp-hf-picture-format").disabled, true);

  const left = document.getElementById("sp-hf-edit-left");
  left.dispatchEvent({ type: "focus", target: left, bubbles: false });
  buttons[3].click(); // date
  buttons[4].click(); // time
  buttons[5].click(); // file-path
  assert.equal(left.value, "&[날짜]&[시간]&[경로]&[파일]");
  modal.close();
  document.getElementById("sheet-page-dialog").close();
});

test("PD-1090 sheet tab RefEdit collapses non-modally, picks cell/row/col ranges by drag, and restores on Escape", async () => {
  const h = await openSheetPage();
  const { document } = h;
  const dialog = document.getElementById("sheet-page-dialog");
  document.querySelector('#sheet-page-dialog [data-sp-tab="sheet"]').click();

  for (const id of ["sp-print-area", "sp-title-rows", "sp-title-cols"]) {
    const btn = dialog.querySelector(`[data-sp-refedit="${id}"]`);
    assert.ok(btn, `RefEdit button exists for ${id}`);
    assert.equal(btn.dataset.icon, "sheet-refedit");
    assert.ok(btn.querySelector("svg.eo-icon"), `RefEdit SVG rendered for ${id}`);
  }

  // Create synthetic sheet cells inside #sheet-viewport for drag/click picking
  const viewport = document.getElementById("sheet-viewport");
  const makeCell = (ref) => {
    const td = document.createElement("td");
    td.setAttribute("data-cell", ref);
    viewport.appendChild(td);
    return td;
  };
  const cellA1 = makeCell("A1");
  const cellC3 = makeCell("C3");
  const cellB2 = makeCell("B2");
  const cellD5 = makeCell("D5");

  // 1. Print area drag picking: A1..C3 -> $A$1:$C$3
  const areaBtn = document.getElementById("btn-sp-print-area-refedit");
  areaBtn.click();
  assert.equal(dialog.dataset.spRefedit, "sp-print-area");
  assert.equal(areaBtn.getAttribute("aria-pressed"), "true");
  assert.equal(areaBtn.dataset.icon, "sheet-refedit-expand");
  assert.equal(dialog.getAttribute("data-dialog-escape-guard"), "true");
  viewport.dispatchEvent({ type: "mousedown", button: 0, target: cellA1, bubbles: true, preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {} });
  viewport.dispatchEvent({ type: "mouseover", target: cellC3, bubbles: true });
  document.dispatchEvent({ type: "mouseup", target: cellC3, bubbles: true, preventDefault() {}, stopPropagation() {} });
  assert.equal(document.getElementById("sp-print-area").value, "$A$1:$C$3");
  assert.equal(dialog.dataset.spRefedit, undefined);
  assert.equal(areaBtn.dataset.icon, "sheet-refedit");

  // 2. Title rows drag picking: B2..D5 -> $2:$5
  document.getElementById("btn-sp-title-rows-refedit").click();
  assert.equal(dialog.dataset.spRefedit, "sp-title-rows");
  viewport.dispatchEvent({ type: "mousedown", button: 0, target: cellB2, bubbles: true, preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {} });
  viewport.dispatchEvent({ type: "mouseover", target: cellD5, bubbles: true });
  document.dispatchEvent({ type: "mouseup", target: cellD5, bubbles: true, preventDefault() {}, stopPropagation() {} });
  assert.equal(document.getElementById("sp-title-rows").value, "$2:$5");

  // 3. Title cols Escape restores previous value without closing dialog
  const colsInput = document.getElementById("sp-title-cols");
  colsInput.value = "A:A";
  document.getElementById("btn-sp-title-cols-refedit").click();
  assert.equal(dialog.dataset.spRefedit, "sp-title-cols");
  colsInput.value = "$B:$D";
  dialog.dispatchEvent({ type: "keydown", key: "Escape", bubbles: true, preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {} });
  assert.equal(dialog.open, true, "Escape during RefEdit does not close the page setup dialog");
  assert.equal(dialog.dataset.spRefedit, undefined);
  assert.equal(colsInput.value, "A:A", "Escape restores the pre-RefEdit value");

  // 4. Applying commits normalized printArea/titleRows/titleCols
  document.getElementById("btn-sheet-page-apply").click();
  await flushAsyncTurns(20);
  const saved = h.host.__CONSORSOFFICE_SHEET_LAYOUT__.pageOf("Sheet1");
  assert.deepEqual(saved.printArea, ["A1:C3"]);
  assert.deepEqual(saved.titleRows, [2, 5]);
  assert.deepEqual(saved.titleCols, [1, 1]);
});

test("PD-1090 titlebar help ? toggles via click/F1 and exits on Escape before closing, and 시작 페이지 번호 + access keys match reference", async () => {
  const h = await openSheetPage();
  const { document } = h;
  const dialog = document.getElementById("sheet-page-dialog");
  assert.equal(dialog.querySelector('label[for="sp-first-page-number"]')?.textContent, "시작 페이지 번호:");
  assert.equal(document.getElementById("sp-first-page-number")?.getAttribute("aria-label"), "시작 페이지 번호");
  assert.equal(document.getElementById("sp-first-page-number")?.dataset.accesskey, "r");
  assert.equal(document.getElementById("sp-print-quality")?.dataset.accesskey, "q");
  assert.equal(document.getElementById("sp-paper")?.dataset.accesskey, "z");

  const helpBtn = document.getElementById("btn-sheet-page-help");
  assert.ok(helpBtn && helpBtn.dataset.icon === "dialog-help");
  assert.ok(helpBtn.querySelector("svg.eo-icon"));
  assert.equal(helpBtn.getAttribute("aria-pressed"), "false");

  helpBtn.click();
  assert.equal(helpBtn.getAttribute("aria-pressed"), "true");
  assert.equal(dialog.getAttribute("data-dialog-escape-guard"), "true");

  dialog.dispatchEvent({ type: "keydown", key: "Escape", bubbles: true, preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {} });
  assert.equal(dialog.open, true, "first Escape exits help mode rather than closing");
  assert.equal(helpBtn.getAttribute("aria-pressed"), "false");

  dialog.dispatchEvent({ type: "keydown", key: "F1", bubbles: true, preventDefault() {}, stopPropagation() {} });
  assert.equal(helpBtn.getAttribute("aria-pressed"), "true");

  for (const id of ["btn-sheet-hf-edit-help", "btn-sheet-hf-pic-help", "btn-sheet-hf-fmt-help"]) {
    assert.ok(HTML.includes(`id="${id}"`), `${id} present in index.html`);
  }
  dialog.close();
});

test("PD-1090 policy entry, design-system kit classes, parity notes, weights and vacant range are registered", () => {
  assert.match(POLICY, /^## PD-1090: /m);
  assert.match(POLICY, /- \*\*Decision \(`PD-1090`\)\*\*/);
  assert.match(PARITY, /PD-1090/);
  assert.match(DESIGN_SYSTEM, /PD-1090/);
  for (const cls of [".dialog-title-actions", ".dialog-help", ".sheet-page-refedit-field", ".dialog-refedit-btn", ".sheet-hf-icon-btn"]) {
    assert.ok(DESIGN_SYSTEM.includes(cls), `design-system.md registers ${cls}`);
  }
  assert.equal(WEIGHTS["test-webui-modal-sheet-page-setup-pd1090.mjs"], 2);
  for (const n of [1085, 1086, 1087, 1088, 1089]) {
    assert.equal(KNOWN_VACANT_PD_NUMBERS.has(n), true, `PD-${n} stays reserved vacant`);
  }
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1090), false);
  const stats = policyDecisionStats(REPO);
  assert.equal(stats.max, 1090);
  assert.deepEqual(checkPolicyDecisions(REPO), []);
});
