import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem, switchModule } from "./test-support/modules.mjs";
import { readText } from "./test-support/read-text.mjs";
import {
  boxInsetViolations,
  boxWidthViolations,
  comboCaretViolations,
  labelGapViolations,
  stepperGeometryViolations,
  stepperGlyphViolations,
} from "./design-guard.mjs";
import { designDocViolations, readTokenMap, tokenPx } from "./design-tokens.mjs";
import { KNOWN_VACANT_PD_NUMBERS } from "./policy-decisions-contract.mjs";

// PD-1002: DOC page setup 3-tab rework (여백 · 용지 · 레이아웃), duplicate title removal,
// real vertical alignment, real endnote print suppression, real set-as-default persistence,
// section start fix, and 취소→확인 footer order.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI = (name) => readText(path.join(REPO, "crates/consorsoffice-app/ui", name));
const TOKENS = UI("tokens.css");
const SHELL = UI("shell.css");
const HTML = UI("index.html");
const DESIGN_SYSTEM = readText(path.join(REPO, "docs/design-system.md"));
const POLICY = readText(path.join(REPO, "docs/policy-decisions.md"));
const WEIGHTS = JSON.parse(readText(path.join(REPO, "scripts/node-test-weights.json")));

const byId = (h, id) => h.document.getElementById(id);
const fire = (el) => el.dispatchEvent({ type: "change", target: el, bubbles: true });

async function openDoc(win, html = "<p>첫 문단</p><p>둘째 문단</p>", extraOpts = {}) {
  const h = await createWorkspaceHarness({ search: `?module=DOC&win=${win}`, ...extraOpts });
  await flushAsyncTurns(8);
  h.editor = byId(h, "doc-editor");
  h.editor.innerHTML = html;
  h.host.__CONSORSOFFICE_DOC_PAGES__.layoutNow();
  return h;
}

test("PD-1002 static contract: 3-tab tokens, guards, policy and weights pass with zero violations", () => {
  const tokens = readTokenMap(TOKENS);
  assert.equal(tokenPx(tokens, "--page-setup-tabs-width"), 272);
  assert.equal(tokenPx(tokens, "--page-setup-tab-width"), 68);
  assert.equal(tokenPx(tokens, "--page-setup-col2-label-width"), 110);
  assert.equal(tokenPx(tokens, "--modal-doc-label-col-width"), 125);
  assert.equal(tokenPx(tokens, "--control-width-sm"), 88);
  assert.equal(tokenPx(tokens, "--control-width-md"), 136);
  assert.equal(HTML.includes("doc-ps-page-title"), false, "duplicate 페이지 title removed");
  assert.equal(HTML.includes("doc-ps-cols"), false, "non-reference column count removed from layout tab");
  assert.equal(HTML.includes("doc-ps-textdir-title"), false, "non-reference text direction removed from layout tab");
  assert.deepEqual(designDocViolations(DESIGN_SYSTEM, TOKENS), []);
  assert.deepEqual(boxWidthViolations(SHELL, "shell.css", TOKENS), []);
  assert.deepEqual(boxInsetViolations(SHELL, "shell.css", TOKENS), []);
  assert.deepEqual(comboCaretViolations(SHELL, "shell.css"), []);
  assert.deepEqual(stepperGlyphViolations(SHELL, "shell.css"), []);
  assert.deepEqual(labelGapViolations(SHELL, TOKENS), []);
  assert.deepEqual(stepperGeometryViolations(SHELL, "shell.css", TOKENS, { requireRules: false }), []);
  assert.match(POLICY, /## PD-1002:/);
  assert.match(DESIGN_SYSTEM, /PD-1002/);
  assert.equal(WEIGHTS["test-webui-modal-doc-9-page-setup-pd1002.mjs"], 1);
  assert.ok(!KNOWN_VACANT_PD_NUMBERS.has(1002), "PD-1002 is a real section");
});

test("PD-1002: 3-tab switching, conditional buttons, preview updates and 취소→확인 footer order", async () => {
  const h = await openDoc("w-pd1002-tabs");
  h.userClick(studioItem(h.document, "layout-paper"));
  await flushAsyncTurns(6);
  const dialog = byId(h, "doc-page-setup-dialog");
  assert.equal(dialog.open, true);
  assert.equal(dialog.dataset.psFlavor, "doc");

  const tabs = [...h.document.querySelectorAll("#doc-ps-tabs [data-ps-tab]")];
  assert.deepEqual(tabs.map((t) => t.textContent.trim()), ["여백", "용지", "레이아웃", "문자 수/줄 수"]);
  assert.equal(byId(h, "doc-ps-tab-margins").getAttribute("aria-selected"), "true");
  assert.equal(byId(h, "btn-doc-ps-view-options").hidden, true);
  assert.equal(byId(h, "btn-doc-ps-linenum").hidden, true);
  assert.equal(byId(h, "btn-doc-ps-border").hidden, true);
  assert.equal(byId(h, "btn-doc-ps-gridlines").hidden, true);
  assert.equal(byId(h, "btn-doc-ps-gridfont").hidden, true);
  assert.equal(byId(h, "btn-doc-ps-default").hidden, false);
  assert.deepEqual(
    [...dialog.querySelectorAll(".dialog-footer .dialog-btn")].map((b) => b.textContent.trim()),
    ["기본값으로 설정(D)", "취소", "확인"],
  );

  // Paper tab shows 인쇄 옵션… only
  h.userClick(byId(h, "doc-ps-tab-paper"));
  assert.equal(byId(h, "doc-ps-tab-paper").getAttribute("aria-selected"), "true");
  assert.equal(byId(h, "btn-doc-ps-view-options").hidden, false);
  assert.equal(byId(h, "btn-doc-ps-linenum").hidden, true);
  assert.equal(byId(h, "btn-doc-ps-border").hidden, true);
  assert.equal(byId(h, "btn-doc-ps-gridlines").hidden, true);

  // Layout tab shows 줄 번호(N)… then 테두리(B)…
  h.userClick(byId(h, "doc-ps-tab-layout"));
  assert.equal(byId(h, "doc-ps-tab-layout").getAttribute("aria-selected"), "true");
  assert.equal(byId(h, "btn-doc-ps-view-options").hidden, true);
  assert.equal(byId(h, "btn-doc-ps-linenum").hidden, false);
  assert.equal(byId(h, "btn-doc-ps-border").hidden, false);
  assert.equal(byId(h, "btn-doc-ps-gridlines").hidden, true);
  assert.equal(byId(h, "btn-doc-ps-gridfont").hidden, true);

  // Grid tab shows 눈금 그리기(W)… and 글꼴 설정(E)…
  h.userClick(byId(h, "doc-ps-tab-grid"));
  assert.equal(byId(h, "doc-ps-tab-grid").getAttribute("aria-selected"), "true");
  assert.equal(byId(h, "btn-doc-ps-linenum").hidden, true);
  assert.equal(byId(h, "btn-doc-ps-border").hidden, true);
  assert.equal(byId(h, "btn-doc-ps-gridlines").hidden, false);
  assert.equal(byId(h, "btn-doc-ps-gridfont").hidden, false);
  h.userClick(byId(h, "doc-ps-tab-layout"));
  assert.deepEqual(
    [...byId(h, "doc-ps-valign").querySelectorAll("option")].map((o) => o.textContent),
    ["위쪽", "가운데", "양쪽", "아래쪽"],
  );

  // Preview SVG updates live on orientation and vertical alignment change
  const sheet = byId(h, "doc-ps-preview-sheet");
  const firstLine = byId(h, "doc-ps-preview-lines").querySelector("line");
  const topYBefore = Number(firstLine.getAttribute("y1"));
  byId(h, "doc-ps-valign").value = "bottom";
  fire(byId(h, "doc-ps-valign"));
  assert.ok(Number(firstLine.getAttribute("y1")) > topYBefore, "bottom vertical alignment shifts preview lines down");
  h.userClick(byId(h, "doc-ps-tab-margins"));
  byId(h, "doc-ps-landscape").checked = true;
  fire(byId(h, "doc-ps-landscape"));
  assert.ok(Number(sheet.getAttribute("width")) > Number(sheet.getAttribute("height")), "landscape turns preview sheet wide");
  dialog.close();
});

test("PD-1002: 세로 맞춤(V) drives real page pagination arithmetic and undo", async () => {
  const h = await openDoc("w-pd1002-valign");
  const pagesCore = h.host.__CONSORSOFFICE_DOC_PAGES_CORE__;
  const baseGeo = pagesCore.pageGeometry({ paper: "A4", padding: { top: 100, bottom: 100, left: 96, right: 96 } });
  const units = [
    { h: 40, gap: 0, lines: false, lh: 20, brk: false, keep: false, keepMin: 0 },
    { h: 40, gap: 10, lines: false, lh: 20, brk: false, keep: false, keepMin: 0 },
  ];
  const topPlan = pagesCore.paginate(units, { ...baseGeo, verticalAlign: "top" });
  const centerPlan = pagesCore.paginate(units, { ...baseGeo, verticalAlign: "center" });
  const bottomPlan = pagesCore.paginate(units, { ...baseGeo, verticalAlign: "bottom" });
  const bothPlan = pagesCore.paginate(units, { ...baseGeo, verticalAlign: "both" });
  assert.equal(topPlan.top[0], 100);
  assert.ok(centerPlan.top[0] > topPlan.top[0] + 350, "center moves blocks to vertical midpoint");
  assert.ok(Math.abs(bottomPlan.bottom[1] - baseGeo.contentBottom) <= 0.5, "bottom aligns last block to content bottom");
  assert.equal(bothPlan.top[0], 100, "both keeps first block at top");
  assert.ok(Math.abs(bothPlan.bottom[1] - baseGeo.contentBottom) <= 0.5, "both spreads last block to content bottom");

  h.userClick(studioItem(h.document, "layout-paper"));
  await flushAsyncTurns(6);
  h.userClick(byId(h, "doc-ps-tab-layout"));
  byId(h, "doc-ps-valign").value = "center";
  fire(byId(h, "doc-ps-valign"));
  h.userClick(byId(h, "btn-doc-ps-apply"));
  await flushAsyncTurns(6);
  assert.equal(h.editor.dataset.eoVerticalAlign, "center");
  h.userClick(studioItem(h.document, "studio-undo"));
  await flushAsyncTurns(6);
  assert.equal(h.editor.dataset.eoVerticalAlign, undefined, "undo clears vertical alignment");
});

test("PD-1002: 미주 인쇄 안 함(U) suppresses endnote section in print pages and restores on undo", async () => {
  const h = await openDoc(
    "w-pd1002-endnote",
    '<p>본문</p><section data-eo-notes="endnote"><div class="eo-doc-note-item">미주 본문</div></section>',
  );
  h.userClick(studioItem(h.document, "layout-paper"));
  await flushAsyncTurns(6);
  h.userClick(byId(h, "doc-ps-tab-layout"));
  byId(h, "doc-ps-suppress-endnotes").checked = true;
  h.userClick(byId(h, "btn-doc-ps-apply"));
  await flushAsyncTurns(6);
  assert.equal(h.editor.dataset.eoSuppressEndnotes, "true");

  const printApi = h.host.__CONSORSOFFICE_DOC_PAGE_PRINT__;
  const geo = h.host.__CONSORSOFFICE_DOC_PAGES_CORE__.pageGeometry({ paper: "A4", padding: { top: 96, bottom: 96, left: 96, right: 96 } });
  const bodyP = h.editor.querySelector("p");
  const endnoteSec = h.editor.querySelector('section[data-eo-notes="endnote"]');
  const fakePlan = {
    geo,
    pageCount: 1,
    units: [
      { el: bodyP, page: 0, endPage: 0, top: 96, bottom: 120 },
      { el: endnoteSec, page: 0, endPage: 0, top: 130, bottom: 160 },
    ],
  };
  const rules = { classFor: () => "eo-paper-a4" };
  const suppressedPages = printApi.buildPages({ document: h.document, editor: h.editor, plan: fakePlan, frame: null, rules, pageClass: "eo-print-page" });
  assert.equal(suppressedPages[0].querySelector('[data-eo-notes="endnote"]'), null, "suppressed endnote is omitted from print page");

  h.userClick(studioItem(h.document, "studio-undo"));
  await flushAsyncTurns(6);
  assert.equal(h.editor.dataset.eoSuppressEndnotes, undefined);
  const normalPages = printApi.buildPages({ document: h.document, editor: h.editor, plan: fakePlan, frame: null, rules, pageClass: "eo-print-page" });
  assert.ok(normalPages[0].querySelector('[data-eo-notes="endnote"]'), "restored endnote renders in print page");
});

test("PD-1002: 기본값으로 설정(D) persists validated defaults to localStorage and refuses invalid margins", async () => {
  const store = new Map();
  const storage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
  };
  const h = await openDoc("w-pd1002-default", "<p>첫 문단</p><p>둘째 문단</p>", { localStorage: storage });
  const core = h.host.__CONSORSOFFICE_DOC_PAGE_SETUP_CORE__;
  h.host.localStorage?.removeItem?.(core.DEFAULT_STORAGE_KEY);

  h.userClick(studioItem(h.document, "layout-paper"));
  await flushAsyncTurns(6);
  // Fail-closed on impossible margins
  byId(h, "doc-ps-left").value = "120";
  byId(h, "doc-ps-right").value = "120";
  h.userClick(byId(h, "btn-doc-ps-default"));
  assert.equal(byId(h, "doc-page-setup-dialog").open, true, "invalid default stays open");
  assert.equal(core.loadStoredDocDefault(h.host), null, "invalid default is never stored");

  // Valid custom default persists and loads on a clean document
  byId(h, "doc-ps-left").value = "20.0";
  byId(h, "doc-ps-right").value = "20.0";
  h.userClick(byId(h, "doc-ps-tab-layout"));
  byId(h, "doc-ps-valign").value = "center";
  byId(h, "doc-ps-suppress-endnotes").checked = true;
  h.userClick(byId(h, "btn-doc-ps-default"));
  await flushAsyncTurns(6);
  assert.equal(byId(h, "doc-page-setup-dialog").open, false);

  const stored = core.loadStoredDocDefault(h.host);
  assert.ok(stored, "default page setup persisted");
  assert.equal(core.twipsToMm(stored.setup.left), 20);
  assert.equal(stored.verticalAlign, "center");
  assert.equal(stored.suppressEndnotes, true);

  // Clean document inherits stored default when opened in the dialog
  delete h.editor.dataset.eoPage;
  delete h.editor.dataset.eoVerticalAlign;
  delete h.editor.dataset.eoSuppressEndnotes;
  h.editor.style.padding = "";
  h.userClick(studioItem(h.document, "layout-paper"));
  await flushAsyncTurns(6);
  assert.equal(byId(h, "doc-ps-left").value, "20.0");
  assert.equal(byId(h, "doc-ps-valign").value, "center");
  assert.equal(byId(h, "doc-ps-suppress-endnotes").checked, true);
  byId(h, "doc-page-setup-dialog").close();
  h.host.localStorage?.removeItem?.(core.DEFAULT_STORAGE_KEY);
});

test("PD-1002: 구역 시작(R) persists valid section break kinds and HWP keeps non-tabbed layout", async () => {
  const h = await openDoc("w-pd1002-section", '<p>1구역</p><div data-eo-section-break="nextPage"></div><p>2구역</p>');
  const docMeta = h.host.__CONSORSOFFICE_SAVE_DOC_META__;
  const origIdx = docMeta.sectionIndexOfCaret;
  docMeta.sectionIndexOfCaret = () => 1;
  try {
    h.userClick(studioItem(h.document, "layout-paper"));
    await flushAsyncTurns(6);
    h.userClick(byId(h, "doc-ps-tab-layout"));
    assert.equal(byId(h, "doc-ps-section-start").value, "nextPage");
    byId(h, "doc-ps-section-start").value = "oddPage";
    h.userClick(byId(h, "btn-doc-ps-apply"));
    await flushAsyncTurns(6);
    assert.equal(h.editor.querySelector("[data-eo-section-break]").dataset.eoSectionBreak, "oddPage");
  } finally {
    docMeta.sectionIndexOfCaret = origIdx;
  }

  switchModule(h.document, "HWP");
  await flushAsyncTurns(8);
  h.userClick(studioItem(h.document, "layout-paper"));
  await flushAsyncTurns(6);
  assert.equal(byId(h, "doc-page-setup-dialog").dataset.psFlavor, "hwp");
  assert.equal(byId(h, "doc-ps-tabs").hidden, true);
  assert.equal(byId(h, "btn-doc-ps-default").hidden, true);
  byId(h, "doc-page-setup-dialog").close();
});
