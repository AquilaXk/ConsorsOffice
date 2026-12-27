import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";
import { createRunHarness, p } from "./test-support/doc-run-harness.mjs";
import { readText } from "./test-support/read-text.mjs";
import { styleRules } from "./design-guard.mjs";
import { designDocViolations, readTokenMap, resolveToken, tokenPx } from "./design-tokens.mjs";
import { KNOWN_VACANT_PD_NUMBERS } from "./policy-decisions-contract.mjs";

// 모달 전수 매칭 배치 23 재작업 (PD-1094): DOC WordArt 갤러리·페이지 색·문서 개요(탐색) 대화상자의
// 크기 토큰별 글자 시작 인셋, 내용 종류별 박스 너비, 폐기된 단위·스테퍼 양식 잔재 0, 콤보 단일 쉐브론 계약.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI = (name) => readText(path.join(REPO, "crates/consorsoffice-app/ui", name));
const TOKENS = UI("tokens.css");
const SHELL = UI("shell.css");
const HTML = UI("index.html");
const DESIGN_SYSTEM = readText(path.join(REPO, "docs/design-system.md"));
const POLICY = readText(path.join(REPO, "docs/policy-decisions.md"));
const PARITY = readText(path.join(REPO, "docs/parity/doc.md"));
const WEIGHTS = JSON.parse(readText(path.join(REPO, "scripts/node-test-weights.json")));

const rules = styleRules(SHELL);
const declarations = (selector) => {
  const map = new Map();
  for (const rule of rules.filter((r) => r.selector.split(",").map((part) => part.trim()).includes(selector))) {
    for (const [name, value] of rule.declarations) map.set(name, value);
  }
  return map;
};
const dialogTemplate = (id) => {
  const start = HTML.indexOf(`<dialog id="${id}"`);
  assert.ok(start >= 0, `${id} markup exists`);
  const end = HTML.indexOf("</dialog>", start);
  return HTML.slice(start, end);
};

test("PD-1094 defines one size-token inset per control height and content-kind box width tokens", () => {
  const tokens = readTokenMap(TOKENS);
  assert.equal(tokenPx(tokens, "--control-inset-sm"), 10);
  assert.equal(tokenPx(tokens, "--control-inset-md"), 12);
  assert.equal(tokenPx(tokens, "--control-inset-lg"), 16);
  assert.equal(tokenPx(tokens, "--control-border-width"), 1);
  assert.equal(tokenPx(tokens, "--modal-doc-box-width-sm"), 88);
  assert.equal(tokenPx(tokens, "--modal-doc-box-width-md"), 136);
  assert.equal(tokenPx(tokens, "--modal-doc-box-width-lg"), 200);
  assert.equal(resolveToken(tokens, "--modal-doc-box-width-full"), "100%");
  for (const name of ["--control-inset-sm", "--control-inset-md", "--control-inset-lg", "--modal-doc-box-width-sm", "--modal-doc-box-width-md", "--modal-doc-box-width-lg", "--modal-doc-box-width-full"]) {
    assert.equal([...TOKENS.matchAll(new RegExp(`${name}\\s*:`, "g"))].length, 1, `${name} defined once`);
  }
  assert.match(TOKENS, /PD-1094/);
  assert.match(TOKENS, /PD-1005/);
  assert.deepEqual(designDocViolations(DESIGN_SYSTEM, TOKENS), []);
});

test("PD-1094 screen rules use the inset and width tokens with no per-screen padding literal or combo redraw", () => {
  const blockStart = SHELL.indexOf("/* 모달 전수 매칭 배치 23 참조 앱 기준 재작업(PD-611, PD-950, PD-1094, PD-1005, PD-1038)");
  const boundary = SHELL.indexOf("/* 공통 규칙: 배치 23 이후 합류한 대화상자·스테퍼 스타일. */", blockStart);
  const nextBlock = SHELL.indexOf("/* 모달 전수 매칭 배치24(PD-612)", blockStart);
  const candidates = [boundary, nextBlock].filter((n) => n > blockStart);
  const blockEnd = candidates.length ? Math.min(...candidates) : SHELL.length;
  assert.ok(blockStart >= 0 && blockEnd > blockStart, "batch 23 screen block exists");
  const block = SHELL.slice(blockStart, blockEnd);
  assert.match(block, /PD-1094/);
  assert.match(block, /PD-1005/);
  assert.match(block, /946/);
  assert.match(block, /952/);
  assert.match(block, /960/);

  const swatch = declarations("#doc-page-color-dialog .dialog-color-host .dialog-swatch");
  assert.equal(swatch.get("width"), "var(--modal-doc-box-width-sm)");
  assert.equal(swatch.get("padding"), "0 var(--picker-padding-end) 0 calc(var(--control-inset-sm) - var(--control-border-width))");
  assert.equal(swatch.get("box-sizing"), "border-box");
  const search = declarations("#outline-dialog.doc-outline #doc-nav-search-input");
  assert.equal(search.get("width"), "var(--modal-doc-box-width-full)");
  assert.equal(search.get("padding"), "0 var(--control-padding-x) 0 calc(var(--control-inset-sm) - var(--control-border-width))");
  assert.equal(search.get("box-sizing"), "border-box");

  const blockRules = styleRules(block);
  for (const rule of blockRules) {
    assert.equal(/\.custom-select-arrow/.test(rule.selector), false, `batch 23 does not redraw the combo caret: ${rule.selector}`);
    assert.equal(/\.eo-stepper|\.dialog-unit/.test(rule.selector), false, `batch 23 keeps no legacy stepper/unit screen rule: ${rule.selector}`);
    for (const [name, value] of rule.declarations) {
      if (name === "padding-left" || name === "padding") {
        assert.equal(/(?:^|\s)\d+(?:\.\d+)?px/.test(value), false, `no padding literal in ${rule.selector}: ${name}: ${value}`);
      }
    }
  }
  const label = declarations("#doc-page-color-dialog .dialog-label");
  assert.equal(label.get("width"), "var(--modal-pc-label-width)");
  assert.equal(label.get("min-width"), "var(--modal-pc-label-width)");
  assert.match(SHELL, /\.tool-dialog \.dialog-row\s*\{[^}]*gap:\s*var\(--label-control-gap\)/);
  assert.match(SHELL, /\.tool-dialog \.dialog-label\s*\{[^}]*text-align:\s*right/);
  assert.match(SHELL, /#doc-page-color-dialog \.dialog-swatch \.eo-chevron\s*\{\s*justify-self:\s*center/);
});

test("PD-1094 target dialogs have no unit, stepper or combo controls and keep one chevron-down on the page colour button", async () => {
  for (const id of ["doc-wa-gallery", "doc-page-color-dialog", "outline-dialog"]) {
    const template = dialogTemplate(id);
    assert.equal(/class="[^"]*\b(?:eo-stepper|dialog-unit|custom-select)\b/.test(template), false, `${id} has no unit/stepper/combo markup`);
    assert.equal(/class="[^"]*\bcustom-select-arrow\b/.test(template), false, `${id} has no double-chevron combo caret`);
  }
  const h = await createRunHarness([{ tag: "h1", children: ["1장 개요"] }, p("본문 첫째 문단입니다.")]);
  assert.equal(h.host.__CONSORSOFFICE_NATIVE_MENU__("page:doc-page-color"), true);
  await flushAsyncTurns(4);
  const pageColor = h.document.getElementById("doc-page-color-dialog");
  assert.equal(pageColor.querySelectorAll(".eo-stepper, .dialog-unit").length, 0);
  const combos = pageColor.querySelectorAll(".custom-select");
  assert.equal(combos.length, 2, "PD-1049 adds the gradient style and pattern combos");
  assert.equal(pageColor.querySelectorAll(".custom-select-arrow").length, 2);
  for (const combo of combos) {
    assert.equal(combo.querySelectorAll(".custom-select-arrow").length, 1, "one chevron-down caret per combo");
    assert.equal(combo.querySelector(".eo-chevron"), null, "no extra chevron beside the combo caret");
  }
  const swatch = pageColor.querySelector("#doc-pc-color-host .dialog-swatch");
  assert.equal(swatch.querySelectorAll(".eo-chevron").length, 1);
  assert.equal(swatch.querySelector(".eo-chevron-up"), null);
  h.userClick(pageColor.querySelector(".dialog-footer [data-dialog-close]"));
  await flushAsyncTurns(2);

  h.userClick(studioItem(h.document, "view-outline"));
  await flushAsyncTurns(4);
  const outline = h.document.getElementById("outline-dialog");
  assert.equal(outline.querySelectorAll(".eo-stepper, .dialog-unit, .custom-select, .custom-select-arrow").length, 0);
  h.userClick(h.document.getElementById("doc-nav-tab-results"));
  await flushAsyncTurns(2);
  const search = h.document.getElementById("doc-nav-search-input");
  assert.ok(search);
  assert.equal(search.classList.contains("dialog-text-input"), true);
  assert.equal(search.tagName, "INPUT");
  assert.equal(search.getAttribute("type"), "text");
});

test("PD-1094 policy entry, weights, vacant numbers and the three doc parity rows are registered", () => {
  assert.match(POLICY, /^## PD-1094: .*인셋.*너비/m);
  assert.match(POLICY, /- \*\*Decision \(`PD-1094`\)\*\*/);
  assert.match(POLICY, /scripts\/test-webui-modal-doc-23-unit-stepper-pd1094\.mjs/);
  assert.ok(Number.isFinite(WEIGHTS["test-webui-modal-doc-23-unit-stepper-pd1094.mjs"]) && WEIGHTS["test-webui-modal-doc-23-unit-stepper-pd1094.mjs"] >= 1);
  for (const reserved of [948, 966]) {
    assert.ok(KNOWN_VACANT_PD_NUMBERS.has(reserved), `PD-${reserved} remains reserved vacant`);
  }
  for (const used of [946, 947, 949, 950, 952, 953, 954, 955, 956, 957, 958, 959, 960, 961, 962, 963, 964, 1094]) assert.equal(KNOWN_VACANT_PD_NUMBERS.has(used), false, `PD-${used} is used, not vacant`);
  assert.equal((PARITY.match(/PD-1094/g) ?? []).length >= 3, true, "WordArt, page colour and outline rows record PD-1094");
  assert.match(DESIGN_SYSTEM, /배치 23.*PD-1094/);
});
