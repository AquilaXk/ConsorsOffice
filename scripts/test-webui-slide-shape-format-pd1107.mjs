import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule } from "./test-support/modules.mjs";
import { readText } from "./test-support/read-text.mjs";
import { KNOWN_DIALOG_VIOLATIONS } from "./webkit-dom/dialog-known.mjs";

// PD-1107: the SLIDE shape format dialog follows the reference app's three-tab structure
// (채우기 및 선 / 효과 / 크기 및 속성), keeps every section inside the dialog with the shared
// label-gap, unit/stepper, box-inset and box-width tokens, and keeps the columns dialog wiring.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI = (name) => readText(path.join(REPO, "crates/consorsoffice-app/ui", name));
const INDEX = UI("index.html");
const SHELL = UI("shell.css");
const TOKENS = UI("tokens.css");
const CONTENT = UI("content.css");
const POLICY = readText(path.join(REPO, "docs/policy-decisions.md"));
const PARITY = readText(path.join(REPO, "docs/parity/slide.md"));
const DESIGN_SYSTEM = readText(path.join(REPO, "docs/design-system.md"));
const WEIGHTS = JSON.parse(readText(path.join(REPO, "scripts/node-test-weights.json")));
const PNG_1X1 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

async function openSlide() {
  const h = await createWorkspaceHarness({ search: "?module=SLIDE&win=w-slide-shape-format-pd1107" });
  await flushAsyncTurns(10);
  switchModule(h.document, "SLIDE");
  await flushAsyncTurns(6);
  return h;
}
const $ = (h, id) => h.document.getElementById(id);
const runAct = (h, name) => h.host.__CONSORSOFFICE_SLIDE_RUN_ACT__(name);
const element = (h, id) => h.host.__CONSORSOFFICE_SLIDE_CANVAS__.getElements().find((e) => e.id === id);
const visible = (el) => !el.hidden && !el.closest("[hidden]");
const undo = async (h) => {
  h.userClick(h.document.querySelector('[data-testid="studio-undo"], #btn-studio-undo, [data-studio-act="undo"]'));
  await flushAsyncTurns(6);
};

function openFor(h, el) {
  const canvas = h.host.__CONSORSOFFICE_SLIDE_CANVAS__;
  canvas.setSelectedIds([el.id]);
  runAct(h, "format-shape");
  assert.equal($(h, "slide-fmt-dialog").open, true);
}

test("shape format dialog has the three reference tabs, one visible pane, unique titles and cancel→ok footer", async () => {
  const h = await openSlide();
  const canvas = h.host.__CONSORSOFFICE_SLIDE_CANVAS__;
  const el = canvas.addElement({ kind: "shape", shapeType: "roundRect", x: 60, y: 60, w: 220, h: 120, text: "도형" });
  openFor(h, el);
  const dialog = $(h, "slide-fmt-dialog");
  const tabs = [...dialog.querySelectorAll("[data-fmt-tab]")];
  assert.deepEqual(tabs.map((t) => t.textContent.trim()), ["채우기 및 선", "효과", "크기 및 속성"]);
  assert.deepEqual(tabs.map((t) => t.getAttribute("aria-selected")), ["true", "false", "false"]);
  assert.deepEqual([...dialog.querySelectorAll(".dialog-footer .dialog-btn")].map((b) => b.textContent.trim()), ["취소", "확인"]);
  assert.equal(visible($(h, "slide-fmt-pane-fill")), true);
  assert.equal(visible($(h, "slide-fmt-pane-effects")), false);
  assert.equal(visible($(h, "slide-fmt-pane-size")), false);

  const checkVisibleTitles = () => {
    const sections = [...dialog.querySelectorAll(".dialog-section")].filter(visible);
    const headings = sections.map((s) => s.querySelector(":scope > .dialog-section-title")?.textContent.trim()).filter(Boolean);
    assert.equal(new Set(headings).size, headings.length, "visible section titles are unique");
    assert.equal(headings.includes($(h, "slide-fmt-dialog-title").textContent.trim()), false, "dialog title is not repeated as a section title");
    for (const section of sections) {
      const head = section.querySelector(":scope > .dialog-section-title")?.textContent.trim();
      for (const label of [...section.querySelectorAll(".dialog-label, .dialog-checkbox")].filter(visible)) {
        assert.notEqual(label.textContent.trim(), head, `duplicate section/label title: ${head}`);
      }
    }
  };
  checkVisibleTitles();
  h.userClick($(h, "slide-fmt-tab-effects"));
  assert.equal(visible($(h, "slide-fmt-pane-fill")), false);
  assert.equal(visible($(h, "slide-fmt-pane-effects")), true);
  assert.equal($(h, "slide-fmt-tab-effects").getAttribute("aria-selected"), "true");
  checkVisibleTitles();
  h.userClick($(h, "slide-fmt-tab-size"));
  assert.equal(visible($(h, "slide-fmt-pane-size")), true);
  checkVisibleTitles();

  // Arrow keys cycle the visible tabs (the doc owner hides the effects tab).
  const key = (target, k) => target.dispatchEvent({ type: "keydown", key: k, target, preventDefault() {} });
  key($(h, "slide-fmt-tab-size"), "ArrowLeft");
  assert.equal($(h, "slide-fmt-tab-effects").getAttribute("aria-selected"), "true");
  key($(h, "slide-fmt-tab-effects"), "ArrowRight");
  assert.equal($(h, "slide-fmt-tab-size").getAttribute("aria-selected"), "true");
  h.userClick(dialog.querySelector("[data-dialog-close]"));
  await flushAsyncTurns(2);
  runAct(h, "format-shape");
  assert.equal($(h, "slide-fmt-tab-fill").getAttribute("aria-selected"), "true", "reopening starts on 채우기 및 선");
});

test("every shape format section keeps its controls and applies together in one undo step", async () => {
  const h = await openSlide();
  const canvas = h.host.__CONSORSOFFICE_SLIDE_CANVAS__;
  const el = canvas.addElement({ kind: "shape", shapeType: "roundRect", x: 60, y: 60, w: 220, h: 120, text: "도형" });
  openFor(h, el);
  $(h, "slide-fmt-fill-mode").value = "gradient";
  $(h, "slide-fmt-grad-from").value = "#112233";
  $(h, "slide-fmt-grad-to").value = "#445566";
  $(h, "slide-fmt-grad-angle").value = "210";
  $(h, "slide-fmt-line-mode").value = "dash";
  $(h, "slide-fmt-line").value = "#778899";
  $(h, "slide-fmt-line-w").value = "3.5";
  $(h, "slide-fmt-shadow").checked = true;
  $(h, "slide-fmt-shadow-color").value = "#010203";
  $(h, "slide-fmt-shadow-alpha").value = "35";
  $(h, "slide-fmt-shadow-blur").value = "6";
  $(h, "slide-fmt-shadow-angle").value = "120";
  $(h, "slide-fmt-shadow-dist").value = "2.5";
  $(h, "slide-fmt-refl").checked = true;
  $(h, "slide-fmt-refl-alpha").value = "55";
  $(h, "slide-fmt-refl-size").value = "30";
  $(h, "slide-fmt-refl-dist").value = "4";
  $(h, "slide-fmt-glow").checked = true;
  $(h, "slide-fmt-glow-color").value = "#f59e0b";
  $(h, "slide-fmt-glow-radius").value = "9";
  $(h, "slide-fmt-glow-alpha").value = "65";
  $(h, "slide-fmt-soft-edge").value = "2.5";
  $(h, "slide-fmt-bevel").value = "softRound";
  $(h, "slide-fmt-bevel-pt").value = "7";
  $(h, "slide-fmt-rot").value = "45";
  $(h, "slide-fmt-flip-h").checked = true;
  $(h, "btn-slide-fmt-textcols-edit").click();
  $(h, "slide-cols-number").value = "2";
  $(h, "slide-cols-spacing").value = "1.5";
  h.userClick($(h, "btn-slide-cols-ok"));
  h.userClick($(h, "btn-slide-fmt-ok"));
  await flushAsyncTurns(6);
  const out = element(h, el.id);
  assert.equal(out.fill, "");
  assert.deepEqual(out.fillExt, { kind: "gradient", from: "112233", to: "445566", angleDeg: 210 });
  assert.deepEqual([out.dash, out.stroke, out.strokeWidthPt], ["dash", "778899", 3.5]);
  assert.deepEqual(out.shadow, { color: "010203", alphaPct: 35, blurPt: 6, angleDeg: 120, distPt: 2.5 });
  assert.deepEqual(out.shapeFx, {
    reflection: { alphaPct: 55, sizePct: 30, distPt: 4 },
    glow: { color: "F59E0B", radiusPt: 9, alphaPct: 65 },
    softEdgePt: 2.5,
    bevelPreset: "softRound",
    bevelPt: 7,
  });
  assert.equal(out.rot, 45);
  assert.equal(out.flipH, true);
  assert.deepEqual(out.textCols, { count: 2, spacingCpt: 4252 });

  runAct(h, "format-shape");
  assert.equal($(h, "slide-fmt-tab-fill").getAttribute("aria-selected"), "true");
  $(h, "slide-fmt-fill-mode").value = "none";
  $(h, "slide-fmt-line-mode").value = "none";
  $(h, "slide-fmt-shadow").checked = false;
  $(h, "slide-fmt-refl").checked = false;
  $(h, "slide-fmt-glow").checked = false;
  $(h, "slide-fmt-soft-edge").value = "0";
  $(h, "slide-fmt-bevel").value = "";
  h.userClick($(h, "btn-slide-fmt-ok"));
  await flushAsyncTurns(6);
  const cleared = element(h, el.id);
  assert.equal(cleared.fill, "");
  assert.equal(cleared.stroke, "");
  assert.equal(cleared.shapeFx, undefined);

  // A picture hides the fill section and the text-columns section.
  const image = canvas.addElement({ kind: "image", x: 40, y: 340, w: 40, h: 40, data: PNG_1X1, alt: "그림" });
  openFor(h, image);
  assert.equal($(h, "slide-fmt-fill-section").hidden, true);
  assert.equal($(h, "slide-fmt-textcols-section").hidden, true);
});

test("the word processor text box keeps 텍스트 방향/변환 in the size tab and hides the effects tab", async () => {
  const h = await createWorkspaceHarness({ search: "?module=DOC&win=w-doc-shape-format-pd1107" });
  await flushAsyncTurns(10);
  switchModule(h.document, "DOC");
  await flushAsyncTurns(6);
  const dialog = $(h, "slide-fmt-dialog");
  dialog.dataset.eoOwner = "doc";
  const kit = h.host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(h.document);
  kit.openDialog("slide-fmt-dialog");
  await flushAsyncTurns(2);
  assert.equal($(h, "slide-fmt-tab-fill").textContent.trim(), "채우기 및 선");
  h.userClick($(h, "slide-fmt-tab-size"));
  assert.equal($(h, "slide-fmt-pane-size").hidden, false);
  assert.equal($(h, "slide-fmt-dir-section").hidden, false);
  assert.match($(h, "slide-fmt-warp").value, /^$/);
  dialog.close();
});

test("shape format layout uses the shared tokens and every WebKit layout pane has zero known violations", () => {
  assert.match(TOKENS, /--modal-slide-fmt-dialog-width:\s*472px;/);
  assert.match(SHELL, /#slide-fmt-dialog\s*\{[^}]*width:\s*min\(var\(--modal-slide-fmt-dialog-width\),/);
  assert.match(SHELL, /#slide-fmt-dialog \.dialog-label\.slide-label-col2\s*\{[^}]*width:\s*var\(--dialog-label-min-width\)/);
  assert.match(SHELL, /#slide-fmt-dialog \.slide-fmt-check-row\s*\{[^}]*padding-inline-start:\s*calc\(var\(--dialog-label-column\) \+ var\(--label-control-gap\)\)/);
  assert.match(CONTENT, /#slide-fmt-dialog\[data-eo-owner="doc"\][^{]*#slide-fmt-tab-effects[^{]*\{[^}]*display:\s*none/);
  const source = UI("slide-format.js");
  assert.match(source, /function showFmtTab\(tab\)/);
  assert.match(source, /data-fmt-tab/);
  assert.match(source, /showFmtTab\("fill"\)/);
  // The doc text-box dialog opens the same component and resets to the fill tab.
  assert.match(UI("doc-text-box-format.js"), /slide-fmt-tab-fill/);
  for (const id of ["slide-fmt-pane-fill", "slide-fmt-pane-effects", "slide-fmt-pane-size"]) {
    assert.ok(INDEX.includes(`id="${id}"`), `${id} exists`);
  }
  // Every slide shape format pane is measured by the WebKit dialog layout steps.
  const dialogs = readText(path.join(REPO, "scripts/webkit-dom/dialogs.mjs"));
  assert.match(dialogs, /도형 서식 효과/);
  assert.match(dialogs, /도형 서식 크기 및 속성/);
  assert.deepEqual(KNOWN_DIALOG_VIOLATIONS["도형 서식"], undefined);
  assert.deepEqual(KNOWN_DIALOG_VIOLATIONS["도형 서식 효과"], undefined);
  assert.deepEqual(KNOWN_DIALOG_VIOLATIONS["도형 서식 크기 및 속성"], undefined);
});

test("PD-1107 policy, parity, design-system and weights record the shape format rework", () => {
  assert.match(POLICY, /^## PD-1107: SLIDE 도형 서식/m);
  assert.match(POLICY, /3탭|채우기 및 선/);
  assert.match(PARITY, /PD-1107/);
  assert.match(DESIGN_SYSTEM, /modal-slide-fmt-dialog-width/);
  assert.ok(Number.isFinite(WEIGHTS["test-webui-slide-shape-format-pd1107.mjs"]) && WEIGHTS["test-webui-slide-shape-format-pd1107.mjs"] >= 1);
  assert.match(fs.readFileSync(path.join(REPO, "scripts/webkit-dom/slide-shape-format.mjs"), "utf8"), /maxCenterDy/);
});

