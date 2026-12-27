import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";
import { createRunHarness, rangeOf, p } from "./test-support/doc-run-harness.mjs";
import { readText } from "./test-support/read-text.mjs";
import { boxWidthViolations, sizeViolations, styleRules } from "./design-guard.mjs";
import { designDocViolations, readTokenMap } from "./design-tokens.mjs";
import { KNOWN_VACANT_PD_NUMBERS } from "./policy-decisions-contract.mjs";

// PD-1088: DOC columns dialog (#doc-columns-dialog) complete bundle — shared title-bar help ? icon
// asset (dialog-help, 6x10px ratio 0.60, 1px hairline matching the reference capture), help click/F1
// toggle, official 11 access keys (O/W/T/L/R/N/B/C/S/E/A), and section-level reopen persistence.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI = (name) => readText(path.join(REPO, "crates/consorsoffice-app/ui", name));
const TOKENS = UI("tokens.css");
const HOME_CSS = UI("home.css");
const SHELL_CSS = UI("shell.css");
const HTML = UI("index.html");
const ICONS_JS = UI("icons.js");
const DESIGN_SYSTEM = readText(path.join(REPO, "docs/design-system.md"));
const POLICY = readText(path.join(REPO, "docs/policy-decisions.md"));
const PARITY = readText(path.join(REPO, "docs/parity/doc.md"));
const WEIGHTS = JSON.parse(readText(path.join(REPO, "scripts/node-test-weights.json")));

const byId = (h, id) => h.document.getElementById(id);
const fire = (el, type = "change") => el.dispatchEvent(new Event(type, { bubbles: true }));
const setVal = (h, id, value) => {
  const el = byId(h, id);
  el.value = value;
  fire(el, "input");
  fire(el, "change");
};
const run = async (h, cmd) => {
  h.userClick(studioItem(h.document, cmd));
  await flushAsyncTurns(8);
};
const click = async (h, id) => {
  h.userClick(byId(h, id));
  await flushAsyncTurns(8);
};
const caretIn = async (h, block) => {
  const node = block.childNodes.find((n) => n.nodeType === 3) ?? block;
  h.selection.addRange(rangeOf(node, 0, node, 0));
  h.document.dispatchEvent({ type: "selectionchange" });
  await flushAsyncTurns(8);
};

test("PD-1088 shared dialog-help icon asset keeps 24x24 bare question-mark paths and token-only CSS", () => {
  assert.match(ICONS_JS, /"dialog-help":\s*\[/);
  assert.match(ICONS_JS, /"circle-help":\s*\[/, "existing circle-help icon for copilot stays intact");

  const makeEl = (tag) => ({
    tagName: tag.toUpperCase(),
    tag,
    attributes: {},
    children: [],
    setAttribute(k, v) { this.attributes[k] = String(v); },
    appendChild(c) { this.children.push(c); return c; },
  });
  const fakeDoc = { createElementNS: (_ns, tag) => makeEl(tag), createElement: (tag) => makeEl(tag) };
  const host = {};
  const prev = globalThis.__CONSORSOFFICE_HOST_ENV__;
  globalThis.__CONSORSOFFICE_HOST_ENV__ = host;
  let api;
  try {
    new Function(ICONS_JS)();
    api = host.__CONSORSOFFICE_ICONS__;
  } finally {
    globalThis.__CONSORSOFFICE_HOST_ENV__ = prev;
  }
  const svg = api.createIcon(fakeDoc, "dialog-help");
  assert.equal(svg.attributes.viewBox, "0 0 24 24");
  assert.equal(svg.attributes.stroke, "currentColor");
  assert.equal(svg.attributes["stroke-width"], "1.75");
  assert.equal(svg.attributes.fill, "none");
  assert.equal(svg.children.length, 2, "bare ? uses 2 paths (hook+stem and dot), no outer circle");
  assert.equal(svg.children[0].attributes.d.includes("a9.5"), false, "no surrounding circle arc");

  // Shared .dialog-help styles in home.css and placement in shell.css use tokens only.
  const homeRules = styleRules(HOME_CSS);
  const declsFor = (selector) => {
    const map = new Map();
    for (const rule of homeRules) {
      if (!rule.selector.split(",").map((s) => s.trim()).includes(selector)) continue;
      for (const [p, v] of rule.declarations) map.set(p, v);
    }
    return map;
  };
  const helpDecls = declsFor(".dialog-help");
  assert.ok(helpDecls.size > 0, "home.css defines shared .dialog-help");
  assert.equal(helpDecls.get("width"), "var(--control-height-sm)");
  assert.equal(helpDecls.get("height"), "var(--control-height-sm)");
  assert.equal(helpDecls.get("color"), "var(--color-text-muted)");
  const helpIconDecls = declsFor(".dialog-help .eo-icon");
  assert.ok(helpIconDecls.size > 0, "home.css sizes .dialog-help .eo-icon with --chevron-glyph-sm");
  assert.equal(helpIconDecls.get("width"), "var(--chevron-glyph-sm)");
  assert.equal(helpIconDecls.get("height"), "var(--chevron-glyph-sm)");
  assert.equal(helpIconDecls.get("stroke-width"), "2.25");

  const shellRules = styleRules(SHELL_CSS);
  const colHelpRule = shellRules.find((r) => r.selector.trim() === "#doc-columns-dialog .dialog-title .dialog-help");
  assert.ok(colHelpRule, "shell.css places #doc-columns-dialog .dialog-help beside .dialog-close");
  assert.ok(colHelpRule.declarations.some(([p, v]) => p === "right" && v.includes("var(--control-height-sm)")));

  assert.equal(sizeViolations(HOME_CSS).some((v) => v.selector.includes("dialog-help")), false);
  assert.equal(sizeViolations(SHELL_CSS).some((v) => v.selector.includes("dialog-help")), false);
  assert.deepEqual(boxWidthViolations(SHELL_CSS, "shell.css", TOKENS), []);
  assert.deepEqual(designDocViolations(DESIGN_SYSTEM, TOKENS), []);

  // Audit all dialogs in index.html: only verified dialogs (PD-1086/1088/1089/1090/1091) carry .dialog-help.
  const dialogsWithHelp = [...HTML.matchAll(/<dialog\b[^>]*id="([^"]+)"[^>]*>([\s\S]*?)<\/dialog>/g)]
    .filter(([, , body]) => body.includes("dialog-help"))
    .map(([, id]) => id);
  assert.deepEqual(dialogsWithHelp, [
    "doc-columns-dialog",
    "doc-page-setup-dialog",
    "doc-drawing-grid-dialog",
    "sheet-page-dialog",
    "sheet-hf-edit-dialog",
    "sheet-hf-picture-dialog",
    "sheet-hf-text-format-dialog",
    "sheet-cfq-dialog",
    "sheet-password-dialog",
    "sheet-ranges-dialog",
  ]);
});

test("PD-1088 help ? button hydrates, toggles concise non-instructional status on click/F1, and preserves Tab order", async () => {
  const h = await createRunHarness([p("첫째"), p("둘째")]);
  await run(h, "layout-columns");
  const dlg = byId(h, "doc-columns-dialog");
  const titleBar = dlg.querySelector(".dialog-title");
  const buttons = Array.from(titleBar.querySelectorAll("button"));
  assert.equal(buttons.length, 2);
  assert.equal(buttons[0].classList.contains("dialog-close"), true, "close stays first in DOM for PD-999 Tab wrap");
  assert.equal(buttons[1].id, "btn-doc-col-help");
  assert.equal(buttons[1].classList.contains("dialog-help"), true);
  assert.equal(buttons[1].getAttribute("aria-label"), "도움말");
  assert.equal(buttons[1].getAttribute("title"), "도움말");
  assert.equal(buttons[1].getAttribute("aria-pressed"), "false");
  assert.ok(buttons[1].querySelector("svg.eo-icon"), "dialog-help SVG icon is hydrated into #btn-doc-col-help");
  assert.equal(buttons[1].querySelectorAll("svg.eo-icon path").length, 2);

  let helpEvent = null;
  dlg.addEventListener("eo-dialog-help", (ev) => { helpEvent = ev.detail; });

  await click(h, "btn-doc-col-help");
  assert.equal(buttons[1].getAttribute("aria-pressed"), "true");
  const note = byId(h, "doc-col-status").textContent;
  assert.match(note, /^단 설정 도움말:/);
  assert.doesNotMatch(note, /(?:하세요|하십시오|해 주세요|눌러|클릭해|예:)/, "no instructional prose");
  assert.deepEqual(helpEvent, { dialogId: "doc-columns-dialog", topic: "columns" });

  // Second click toggles help off.
  await click(h, "btn-doc-col-help");
  assert.equal(buttons[1].getAttribute("aria-pressed"), "false");
  assert.equal(byId(h, "doc-col-status").textContent, "");

  // F1 key toggles help on, and editing a preset clears help state.
  const f1Result = dlg.dispatchEvent({ type: "keydown", key: "F1", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false });
  assert.equal(f1Result, false, "F1 keydown is prevented by dialog help handler");
  assert.equal(buttons[1].getAttribute("aria-pressed"), "true");
  assert.match(byId(h, "doc-col-status").textContent, /^단 설정 도움말:/);

  byId(h, "doc-col-preset-two").checked = true;
  fire(byId(h, "doc-col-preset-two"));
  assert.equal(buttons[1].getAttribute("aria-pressed"), "false");
  assert.equal(byId(h, "doc-col-status").textContent, "");

  // Editing separator, apply-to, or start-new-column also clears help state, and dialog close clears aria-pressed.
  await click(h, "btn-doc-col-help");
  assert.equal(buttons[1].getAttribute("aria-pressed"), "true");
  byId(h, "doc-col-sep").checked = true;
  fire(byId(h, "doc-col-sep"));
  assert.equal(buttons[1].getAttribute("aria-pressed"), "false");
  assert.equal(byId(h, "doc-col-status").textContent, "");

  await click(h, "btn-doc-col-help");
  byId(h, "doc-col-apply-to").value = "point";
  fire(byId(h, "doc-col-apply-to"));
  assert.equal(buttons[1].getAttribute("aria-pressed"), "false");
  assert.equal(byId(h, "doc-col-status").textContent, "");

  await click(h, "btn-doc-col-help");
  byId(h, "doc-col-start-new").checked = true;
  fire(byId(h, "doc-col-start-new"));
  assert.equal(buttons[1].getAttribute("aria-pressed"), "false");
  assert.equal(byId(h, "doc-col-status").textContent, "");

  await click(h, "btn-doc-col-help");
  assert.equal(buttons[1].getAttribute("aria-pressed"), "true");
  // Stale async close event arriving while dialog is open must not clobber active help state.
  dlg.dispatchEvent(new Event("close"));
  assert.equal(buttons[1].getAttribute("aria-pressed"), "true");
  dlg.open = false;
  dlg.dispatchEvent(new Event("close"));
  assert.equal(buttons[1].getAttribute("aria-pressed"), "false");
});

test("PD-1088 official access keys (O/W/T/L/R/N/B/C/S/E/A) resolve and activate controls in #doc-columns-dialog", async () => {
  const h = await createRunHarness([p("가"), p("나")]);
  await run(h, "layout-columns");
  const dlg = byId(h, "doc-columns-dialog");
  const lazy = h.host.__CONSORSOFFICE_DIALOG_LAZY__;

  const expectedTargets = [
    ["o", "doc-col-preset-one"],
    ["w", "doc-col-preset-two"],
    ["t", "doc-col-preset-three"],
    ["l", "doc-col-preset-left"],
    ["r", "doc-col-preset-right"],
    ["n", "doc-col-count"],
    ["b", "doc-col-sep"],
    ["c", "doc-col-ws-width-1"],
    ["s", "doc-col-ws-spacing-1"],
    ["e", "doc-col-equal-width"],
  ];
  for (const [key, id] of expectedTargets) {
    const hit = lazy.resolveAccessKey(dlg, key);
    assert.equal(hit?.target?.id, id, `Alt+${key.toUpperCase()} resolves to #${id}`);
  }
  const applyHit = lazy.resolveAccessKey(dlg, "a");
  assert.ok(applyHit?.target?.classList?.contains("custom-select-trigger") || applyHit?.target?.id === "doc-col-apply-to", "Alt+A resolves to apply-to combo");

  const pressAlt = (letter) => {
    const ev = {
      type: "keydown",
      key: letter,
      code: "Key" + letter.toUpperCase(),
      altKey: true,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
    };
    return lazy.handleAccessKey(ev, dlg);
  };

  assert.equal(pressAlt("w"), true);
  assert.equal(byId(h, "doc-col-count").value, "2");
  let sepClicked = false;
  byId(h, "doc-col-sep").addEventListener("click", () => { sepClicked = true; });
  assert.equal(pressAlt("b"), true);
  assert.equal(h.document.activeElement?.id, "doc-col-sep");
  assert.equal(sepClicked, true, "Alt+B clicks #doc-col-sep");
  assert.equal(pressAlt("n"), true);
  assert.equal(h.document.activeElement?.id, "doc-col-count");
  assert.equal(pressAlt("c"), true);
  assert.equal(h.document.activeElement?.id, "doc-col-ws-width-1");
  assert.equal(pressAlt("s"), true);
  assert.equal(h.document.activeElement?.id, "doc-col-ws-spacing-1");
  let equalClicked = false;
  byId(h, "doc-col-equal-width").addEventListener("click", () => { equalClicked = true; });
  assert.equal(pressAlt("e"), true);
  assert.equal(h.document.activeElement?.id, "doc-col-equal-width");
  assert.equal(equalClicked, true, "Alt+E clicks #doc-col-equal-width");
  assert.equal(pressAlt("a"), true);
  assert.equal(h.document.activeElement?.closest?.(".custom-select")?.dataset?.selectId, "doc-col-apply-to");
});

test("PD-1088 reopening the dialog inside a section restores section columns, gaps, separator and scope", async () => {
  const h = await createRunHarness([p("앞 구역"), p("둘째 구역 1"), p("둘째 구역 2"), p("셋째 구역")]);
  const [p1, p2, p3, p4] = h.editor.children;
  p1.dataset.eoSectionBreak = "continuous";
  p3.dataset.eoSectionBreak = "nextPage";

  // Apply 3-column unequal layout + separator to section 2 (p2..p3).
  await caretIn(h, p2);
  await run(h, "layout-columns");
  setVal(h, "doc-col-count", "3");
  byId(h, "doc-col-equal-width").checked = false;
  fire(byId(h, "doc-col-equal-width"));
  setVal(h, "doc-col-ws-width-1", "40");
  setVal(h, "doc-col-ws-width-2", "60");
  setVal(h, "doc-col-ws-width-3", "50");
  setVal(h, "doc-col-ws-spacing-1", "6");
  setVal(h, "doc-col-ws-spacing-2", "10");
  byId(h, "doc-col-sep").checked = true;
  fire(byId(h, "doc-col-sep"));
  byId(h, "doc-col-apply-to").value = "section";
  fire(byId(h, "doc-col-apply-to"));
  await click(h, "btn-doc-col-ok");

  // Reopen with caret inside wrapped section 2 -> restores 3 cols, unequal widths/gaps, separator, applyTo=section.
  await caretIn(h, p2);
  await run(h, "layout-columns");
  assert.equal(byId(h, "doc-col-count").value, "3");
  assert.equal(byId(h, "doc-col-equal-width").checked, false);
  assert.equal(byId(h, "doc-col-sep").checked, true);
  assert.equal(byId(h, "doc-col-ws-width-1").value, "40");
  assert.equal(byId(h, "doc-col-ws-width-2").value, "60");
  assert.equal(byId(h, "doc-col-ws-width-3").value, "50");
  assert.equal(byId(h, "doc-col-ws-spacing-1").value, "6");
  assert.equal(byId(h, "doc-col-ws-spacing-2").value, "10");
  assert.equal(byId(h, "doc-col-apply-to").value, "section");
  await click(h, "btn-doc-col-cancel");

  // Reopen with caret in section 1 (no data-eo-cols) -> falls back to document 1 column, whole document.
  await caretIn(h, p1);
  await run(h, "layout-columns");
  assert.equal(byId(h, "doc-col-count").value, "1");
  assert.equal(byId(h, "doc-col-sep").checked, false);
  assert.equal(byId(h, "doc-col-apply-to").value, "whole");
  await click(h, "btn-doc-col-cancel");

  // Edge case: 2-column asymmetric section with custom widths (42mm / 108mm, gap 9mm + sep) persists and restores exact values,
  // even when browser selection is cleared while modal inputs take focus (real WebKit behavior).
  await caretIn(h, p4);
  await run(h, "layout-columns");
  h.selection.removeAllRanges?.();
  byId(h, "doc-col-preset-left").checked = true;
  fire(byId(h, "doc-col-preset-left"));
  setVal(h, "doc-col-ws-width-1", "42");
  setVal(h, "doc-col-ws-width-2", "108");
  setVal(h, "doc-col-ws-spacing-1", "9");
  byId(h, "doc-col-sep").checked = true;
  fire(byId(h, "doc-col-sep"));
  byId(h, "doc-col-apply-to").value = "section";
  fire(byId(h, "doc-col-apply-to"));
  await click(h, "btn-doc-col-ok");

  const twips = (mm) => Math.round((mm * 1440) / 25.4);
  assert.equal(p1.dataset.eoCols, undefined, "section 1 stays untouched when modal clears selection");
  assert.equal(p4.dataset.eoColWidths, `${twips(42)},${twips(108)}`);
  assert.equal(p4.dataset.eoColGaps, `${twips(9)},0`);

  await caretIn(h, p4);
  await run(h, "layout-columns");
  assert.equal(byId(h, "doc-col-count").value, "2");
  assert.equal(byId(h, "doc-col-preset-left").checked, true);
  assert.equal(byId(h, "doc-col-equal-width").checked, false);
  assert.equal(byId(h, "doc-col-ws-width-1").value, "42");
  assert.equal(byId(h, "doc-col-ws-width-2").value, "108");
  assert.equal(byId(h, "doc-col-ws-spacing-1").value, "9");
  assert.equal(byId(h, "doc-col-sep").checked, true);
  assert.equal(byId(h, "doc-col-apply-to").value, "section");
  await click(h, "btn-doc-col-cancel");

  // Boundary paragraph with eoSectionBreak (p3 inside wrapped section 2) still restores section 2, not section 3.
  await caretIn(h, p3);
  await run(h, "layout-columns");
  assert.equal(byId(h, "doc-col-count").value, "3");
  assert.equal(byId(h, "doc-col-ws-width-1").value, "40");
  assert.equal(byId(h, "doc-col-ws-width-2").value, "60");
  assert.equal(byId(h, "doc-col-ws-width-3").value, "50");
  assert.equal(byId(h, "doc-col-apply-to").value, "section");
  await click(h, "btn-doc-col-cancel");

  // Opened DOCX 2-column unequal section without data-eo-col-look derives narrow + restores exact widths/spacing.
  delete p4.dataset.eoColLook;
  p4.dataset.eoCols = "2,0,300";
  p4.dataset.eoColWidths = "1000,2000";
  p4.dataset.eoColGaps = "300,0";
  await caretIn(h, p4);
  await run(h, "layout-columns");
  assert.equal(byId(h, "doc-col-count").value, "2");
  assert.equal(byId(h, "doc-col-preset-left").checked, true);
  assert.equal(byId(h, "doc-col-equal-width").checked, false);
  assert.equal(byId(h, "doc-col-ws-width-1").value, "17.6");
  assert.equal(byId(h, "doc-col-ws-width-2").value, "35.3");
  assert.equal(byId(h, "doc-col-ws-spacing-1").value, "5.3");
  assert.equal(byId(h, "doc-col-apply-to").value, "section");

  // Switching the 2-column unequal section back to equal width clears data-eo-col-widths/gaps.
  byId(h, "doc-col-equal-width").checked = true;
  fire(byId(h, "doc-col-equal-width"));
  await click(h, "btn-doc-col-ok");
  assert.equal(p4.dataset.eoColWidths, undefined);
  assert.equal(p4.dataset.eoColGaps, undefined);
});

test("PD-1088 policy entry, design-system, parity doc, weights and vacant numbers are registered", () => {
  assert.match(POLICY, /^## PD-1088: /m);
  assert.match(POLICY, /- \*\*Decision \(`PD-1088`\)\*\*/);
  assert.match(POLICY, /scripts\/test-webui-modal-doc-15-perfect-pd1088\.mjs/);
  assert.match(DESIGN_SYSTEM, /\.dialog-help/);
  assert.match(DESIGN_SYSTEM, /PD-1088/);
  assert.match(PARITY, /PD-1088/);
  assert.ok(Number.isFinite(WEIGHTS["test-webui-modal-doc-15-perfect-pd1088.mjs"]) && WEIGHTS["test-webui-modal-doc-15-perfect-pd1088.mjs"] >= 1);
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1072), true, "vacant number 1072 stays reserved");
  for (const used of [1085, 1086, 1087, 1088]) {
    assert.equal(KNOWN_VACANT_PD_NUMBERS.has(used), false, `PD-${used} is used, not vacant`);
  }
});
