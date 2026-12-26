// 모달 전수 매칭 배치 21 전수 재검토 보류 복귀 재작업(PD-997):
// 1. sheet-link-dialog: 단색 currentColor 폴더 SVG(하드코딩 색 제거), 접근키/콜론 없는 공식 문구 통일,
//    모든 탭 10px 라벨 위 간격 토큰, file: 스킴 거부 정책에 따른 파일 위치 찾기 비활성 유지.
// 2. sheet-series-dialog: 왼쪽 정렬·--control-width-sm(88px)·세로 중심 일치, 구현된 추세(T) 노출.
// 3. sheet-goto-dialog: 제목·라벨 중복 제거, 13px/32px 예외 및 임시 폭 토큰 제거, 공통 토큰 통일.
import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createWebUiDom, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { readText } from "./test-support/read-text.mjs";
import { switchModule } from "./test-support/modules.mjs";
import { openDemoWorkbook } from "./test-support/demo-fixtures.mjs";
import { readTokenMap, tokenPx, designDocViolations } from "./design-tokens.mjs";
import { styleRules } from "./design-guard.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI = (name) => readText(path.join(REPO, "crates/consorsoffice-app/ui", name));
const TOKENS = UI("tokens.css");
const SHELL_CSS = UI("shell.css");
const INDEX_HTML = UI("index.html");
const DIALOG_LAYOUT = readText(path.join(REPO, "scripts/webkit-dom/dialog-layout.mjs"));
const DESIGN = readText(path.join(REPO, "docs/design-system.md"));
const PARITY = readText(path.join(REPO, "docs/parity/sheet.md"));
const POLICY = readText(path.join(REPO, "docs/policy-decisions.md"));
const WEIGHTS = JSON.parse(readText(path.join(REPO, "scripts/node-test-weights.json")));

const rules = styleRules(SHELL_CSS);
const declsFor = (selector) =>
  rules
    .filter((r) => r.selector === selector || r.selector.split(",").map((p) => p.trim()).includes(selector))
    .flatMap((r) => r.declarations);
const lastDecl = (selector, property) => {
  const found = declsFor(selector).filter(([name]) => name === property);
  return found.length ? found.at(-1)[1] : undefined;
};

const byId = (h, id) => h.document.getElementById(id);
async function openSheet() {
  const { sandbox } = await createWebUiDom();
  const cat = sandbox.__CONSORSOFFICE_RIBBON_CATALOG__;
  const offline = sandbox.__CONSORSOFFICE_CREATE_OFFLINE_RPC__({
    getActiveModule: () => "SHEET",
    ribbonCategoryTools: cat.RIBBON_CATEGORY_TOOLS,
    ribbonStyleLabels: cat.RIBBON_STYLE_LABELS,
    contextualToolBadges: cat.CONTEXTUAL_TOOL_BADGES,
    moduleSpecs: cat.MODULE_SPECS,
    localRibbonState: cat.createDefaultRibbonState(),
  });
  const h = await createWebUiDom({
    testIpc: async (command, payload) => offline[command]?.(payload) ?? { status: "ok" },
  });
  await openDemoWorkbook(h.document);
  switchModule(h.document, "SHEET");
  await flushAsyncTurns(8);
  return h;
}
const clickMenu = async (h, selector) => {
  h.userClick(h.document.querySelector(selector));
  await flushAsyncTurns(8);
};

test("PD-997 defines shared control width and label column tokens and removes 13px/32px exceptions", () => {
  const tokens = readTokenMap(TOKENS);
  assert.equal(tokenPx(tokens, "--control-width-sm"), 88);
  assert.equal(tokenPx(tokens, "--control-width-md"), 136);
  assert.equal(tokenPx(tokens, "--control-width-lg"), 200);
  assert.equal(tokens.get("--control-width-full"), "100%");
  assert.equal(tokenPx(tokens, "--dialog-label-col-width"), 125);
  assert.equal(tokenPx(tokens, "--control-inset-sm"), 10);
  assert.equal(tokenPx(tokens, "--dialog-title-height"), 24);
  assert.equal(tokenPx(tokens, "--control-font-size"), 12);
  assert.deepEqual(designDocViolations(DESIGN, TOKENS), []);

  for (const legacy of [
    "--modal-series-title-height",
    "--modal-slink-title-height",
    "--modal-goto-title-height",
    "--modal-series-field-width",
    "--modal-goto-list-width",
    "--modal-goto-list-label-left",
    "--modal-goto-list-label-top",
    "--modal-goto-list-label-width",
    "--modal-slink-remove-left",
    "--modal-slink-cancel-left",
    "--modal-goto-cancel-left",
    "--sheet-box-width-short",
    "--sheet-box-width-medium",
    "--sheet-box-width-full",
  ]) {
    assert.equal(TOKENS.includes(legacy), false, `${legacy} removed from tokens.css`);
    assert.equal(SHELL_CSS.includes(legacy), false, `${legacy} removed from shell.css`);
  }

  assert.equal(DIALOG_LAYOUT.includes("REFERENCE_DIALOG_SIZES"), false, "13px exception map removed from dialog-layout.mjs");
  assert.equal(
    lastDecl("#sheet-series-dialog .dialog-title, #sheet-link-dialog .dialog-title, #sheet-goto-dialog .dialog-title", "height"),
    "var(--dialog-title-height)"
  );
  assert.equal(
    lastDecl("#sheet-series-dialog .dialog-title, #sheet-link-dialog .dialog-title, #sheet-goto-dialog .dialog-title", "font-size"),
    "var(--control-font-size)"
  );
});

test("PD-997 sheet-link-dialog uses monochrome currentColor folder SVG, unified labels and 10px above-control gap across all tabs", async () => {
  const linkMatch = INDEX_HTML.match(/<dialog id="sheet-link-dialog"[\s\S]*?<\/dialog>/);
  assert.ok(linkMatch, "sheet-link-dialog markup present");
  const linkHtml = linkMatch[0];
  assert.doesNotMatch(linkHtml, /#f3852c|#41320a/i, "hardcoded folder SVG colors removed");
  const fileBtnMatch = linkHtml.match(/<button[^>]*id="btn-sheet-link-file-search"[\s\S]*?<\/button>/);
  assert.ok(fileBtnMatch, "file search icon button present");
  assert.doesNotMatch(fileBtnMatch[0], /#[0-9a-f]{3,8}\b/i, "no literal hex color in folder SVG");
  assert.match(fileBtnMatch[0], /stroke="currentColor"/, "folder SVG uses currentColor");
  assert.match(fileBtnMatch[0], /\bdisabled\b/, "file search remains disabled because file: scheme is refused");

  for (const selector of [
    "#sheet-link-pane-web #sheet-link-text",
    "#sheet-link-pane-doc #sheet-link-current-label",
    "#sheet-link-pane-email #sheet-link-email-label",
  ]) {
    assert.equal(lastDecl(selector, "top"), "calc(var(--modal-slink-label-height) + var(--label-control-gap-above))", selector);
  }
  for (const selector of [
    "#sheet-link-pane-web #sheet-link-address",
    "#sheet-link-pane-doc #sheet-link-ref",
    "#sheet-link-pane-email #sheet-link-email-address",
  ]) {
    assert.equal(lastDecl(selector, "top"), "calc(var(--modal-slink-row2-top) + var(--modal-slink-label-height) + var(--label-control-gap-above))", selector);
  }
  assert.equal(lastDecl("#sheet-link-dialog #sheet-link-list", "top"), "calc(var(--modal-slink-row3-top) + var(--modal-slink-label-height) + var(--label-control-gap-above))");
  for (const labelSel of [
    '#sheet-link-pane-web label[for="sheet-link-text"]',
    '#sheet-link-pane-web label[for="sheet-link-address"]',
    '#sheet-link-pane-doc label[for="sheet-link-current-label"]',
    '#sheet-link-pane-doc label[for="sheet-link-ref"]',
    '#sheet-link-pane-doc #sheet-link-list-label',
    '#sheet-link-pane-email label[for="sheet-link-email-label"]',
    '#sheet-link-pane-email label[for="sheet-link-email-address"]',
  ]) {
    assert.equal(lastDecl(labelSel, "height"), "var(--modal-slink-label-height)", labelSel);
    assert.equal(lastDecl(labelSel, "line-height"), "var(--modal-slink-label-height)", labelSel);
  }

  const h = await openSheet();
  await clickMenu(h, '.md-item[data-studio-menu-cmd="insert-link"]');
  const dlg = byId(h, "sheet-link-dialog");
  const labels = [...dlg.querySelectorAll(".dialog-label")].map((el) => el.textContent.trim());
  assert.deepEqual(labels, [
    "표시할 텍스트", "웹 주소 및 파일 위치",
    "표시할 텍스트", "참조할 셀 입력", "이 문서에서 위치 선택",
    "표시할 텍스트", "전자 메일 주소",
  ]);
  for (const text of labels) {
    assert.doesNotMatch(text, /\([A-Z]\)|[:：]$/, `no mixed access key or trailing colon in "${text}"`);
  }
  dlg.close();
});

test("PD-997 sheet-series-dialog left-aligns 88px numeric inputs, aligns label center, and exposes 추세(T)", async () => {
  assert.equal(lastDecl(".sheet-series-step-row .dialog-input, .sheet-series-stop-row .dialog-input", "text-align"), "left");
  assert.equal(lastDecl(".sheet-series-step-row .dialog-input, .sheet-series-stop-row .dialog-input", "width"), "var(--control-width-sm)");
  assert.equal(lastDecl(".sheet-series-step-row .dialog-input, .sheet-series-stop-row .dialog-input", "height"), "var(--control-height-sm)");
  const tokens = readTokenMap(TOKENS);
  assert.equal(tokenPx(tokens, "--modal-series-field-label-top"), tokenPx(tokens, "--modal-series-field-top"));
  assert.equal(tokenPx(tokens, "--modal-series-field-label-height"), tokenPx(tokens, "--control-height-sm"));

  const h = await openSheet();
  await clickMenu(h, '.md-item[data-sheet-act="fill-series"]');
  const dlg = byId(h, "sheet-series-dialog");
  const trend = byId(h, "sheet-series-trend");
  const step = byId(h, "sheet-series-step");
  const stop = byId(h, "sheet-series-stop");
  const trendLabel = trend.closest("label");
  assert.equal(trendLabel.hidden, false, "추세(T) checkbox is exposed");
  assert.equal(trendLabel.textContent.trim(), "추세(T)");
  assert.equal(trend.disabled, false, "추세(T) is enabled for linear type");
  assert.equal(step.disabled, false, "단계 값(S) starts enabled");

  // Checking 추세(T) disables 단계 값(S) and ignores invalid step text during trend fill.
  step.value = "not-a-number";
  trend.checked = true;
  trend.dispatchEvent({ type: "change", target: trend, bubbles: true });
  assert.equal(step.disabled, true, "checking 추세(T) disables 단계 값(S)");
  assert.equal(stop.disabled, false, "종료 값(O) remains available for trend stop bound");
  h.userClick(byId(h, "btn-sheet-series-ok"));
  await flushAsyncTurns(4);
  assert.notEqual(byId(h, "sheet-series-status").textContent, "단계 값은 숫자여야 합니다", "trend ignores step text");

  // Switching to 날짜(D) disables 추세(T) and re-enables 단계 값(S).
  const dateRadio = byId(h, "sheet-series-type-date");
  byId(h, "sheet-series-type-linear").checked = false;
  dateRadio.checked = true;
  dateRadio.dispatchEvent({ type: "change", target: dateRadio, bubbles: true });
  assert.equal(trend.disabled, true, "추세(T) disables for date type");
  assert.equal(step.disabled, false, "단계 값(S) re-enables for date type");
  assert.equal(stop.disabled, false, "종료 값(O) stays enabled for date type");

  // Switching to 자동 채우기(F) disables 추세(T), 단계 값(S), and 종료 값(O).
  const autoRadio = byId(h, "sheet-series-type-auto");
  dateRadio.checked = false;
  autoRadio.checked = true;
  autoRadio.dispatchEvent({ type: "change", target: autoRadio, bubbles: true });
  assert.equal(trend.disabled, true, "추세(T) disables for auto fill");
  assert.equal(step.disabled, true, "단계 값(S) disables for auto fill");
  assert.equal(stop.disabled, true, "종료 값(O) disables for auto fill");
  dlg.close();
});

test("PD-997 sheet-goto-dialog removes title/label duplication and uses shared tokens", async () => {
  assert.equal(lastDecl("#sheet-goto-dialog #sheet-goto-list", "width"), "calc(var(--control-width-full) - 2 * var(--modal-goto-list-left))");
  assert.equal(lastDecl("#sheet-goto-dialog .sheet-goto-ref", "width"), "calc(var(--control-width-full) - 2 * var(--modal-goto-list-left))");
  assert.equal(lastDecl("#sheet-goto-dialog .sheet-goto-status", "width"), "calc(var(--control-width-full) - 2 * var(--modal-goto-list-left))");
  assert.equal(
    lastDecl("#sheet-goto-dialog .sheet-goto-ref", "top"),
    "calc(var(--modal-goto-ref-label-top) + var(--modal-goto-label-height) + var(--label-control-gap-above))"
  );

  const h = await openSheet();
  await clickMenu(h, '.md-item[data-sheet-act="goto"]');
  const dlg = byId(h, "sheet-goto-dialog");
  const title = byId(h, "sheet-goto-title").textContent.trim();
  assert.equal(title, "이동");
  assert.equal(byId(h, "sheet-goto-list-label"), null, "duplicate 이동: label removed");
  assert.equal(byId(h, "sheet-goto-list").getAttribute("aria-labelledby"), "sheet-goto-title");
  const labels = [...dlg.querySelectorAll(".dialog-label")].map((el) => el.textContent.trim());
  assert.deepEqual(labels, ["참조:"]);
  for (const label of labels) {
    assert.notEqual(label.replace(/[:：\s]+$/g, ""), title, `body label "${label}" does not duplicate title "${title}"`);
  }
  dlg.close();
});

test("PD-997 policy, parity, design system and test weights stay in sync", () => {
  assert.match(POLICY, /^## PD-997: /m);
  assert.match(POLICY, /- \*\*Decision \(`PD-997`\)\*\*/);
  assert.match(DESIGN, /PD-997/);
  assert.match(DESIGN, /--control-width-sm/);
  assert.match(DESIGN, /--dialog-label-col-width/);
  assert.ok((PARITY.match(/PD-997/g) ?? []).length >= 3, "all three sheet parity rows cite PD-997");
  assert.ok(WEIGHTS["test-webui-modal-census-sheet-6-pd997.mjs"] >= 1);
});
