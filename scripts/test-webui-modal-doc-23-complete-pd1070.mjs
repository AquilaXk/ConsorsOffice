import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";
import { styleRules } from "./design-guard.mjs";
import { readTokenMap, tokenPx } from "./design-tokens.mjs";
import { KNOWN_VACANT_PD_NUMBERS } from "./policy-decisions-contract.mjs";

// 모달 전수 매칭 배치 23 완전 번들 (PD-1070): 페이지 색·색 선택·문서 개요(탐색)·WordArt 갤러리의
// 구조·공통 규칙을 고정하고, 참조 미확인·엔진 기능 부재로 닫은 잔여 항목이 더미 UI 없이 유지되는지 확인한다.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI = (name) => readText(path.join(REPO, "crates/consorsoffice-app/ui", name));
const HTML = UI("index.html");
const TOKENS = UI("tokens.css");
const SHELL = UI("shell.css");
const ICONS = UI("icons.js");
const NAV = UI("doc-nav-pane.js");
const WORDART = UI("doc-wordart.js");
const CHAR_FX = readText(path.join(REPO, "crates/consorsoffice-formats/src/rich_char_fx.rs"));
const SLIDE_FX = readText(path.join(REPO, "crates/consorsoffice-formats/src/rich_slide_ext/text_fx.rs"));
const WORD_BLOCKS = readText(path.join(REPO, "crates/consorsoffice-formats/src/rich_word_blocks.rs"));
const OOXML_BLOCKS = readText(path.join(REPO, "crates/consorsoffice-formats/src/doc_engine/docx_read_helpers.rs"));
const APP_BLOCKS = readText(path.join(REPO, "crates/consorsoffice-app/src/convert_structured_blocks.rs"));
const POLICY = readText(path.join(REPO, "docs/policy-decisions.md"));
const PARITY = readText(path.join(REPO, "docs/parity/doc.md"));
const DESIGN_SYSTEM = readText(path.join(REPO, "docs/design-system.md"));
const WEIGHTS = JSON.parse(readText(path.join(REPO, "scripts/node-test-weights.json")));

const BATCH23_DIALOGS = ["doc-wa-gallery", "doc-page-color-dialog", "doc-color-select-dialog", "outline-dialog"];

function dialogBlock(id) {
  const start = HTML.indexOf(`<dialog id="${id}"`);
  assert.ok(start >= 0, `#${id} markup exists`);
  return HTML.slice(start, HTML.indexOf("</dialog>", start));
}

function footerButtons(id) {
  const block = dialogBlock(id);
  const footerStart = block.indexOf('class="dialog-footer"');
  assert.ok(footerStart >= 0, `#${id} has a footer`);
  return Array.from(block.slice(footerStart).matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g), (m) =>
    m[1].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim()
  );
}

function tabLabels(id) {
  return Array.from(dialogBlock(id).matchAll(/class="dialog-tab(?:\s[^"]*)?"[^>]*>([^<]+)</g), (m) => m[1].trim());
}

test("PD-1070 batch 23 dialogs keep the reference titles, tabs, controls and 취소→확인 footer", () => {
  assert.deepEqual(footerButtons("doc-wa-gallery"), ["취소", "확인"]);
  assert.match(dialogBlock("doc-wa-gallery"), /id="doc-wa-gallery-title">WordArt</);
  assert.match(dialogBlock("doc-wa-gallery"), /id="doc-wa-grid" class="slide-wa-grid"/);
  assert.match(dialogBlock("doc-wa-gallery"), /id="btn-doc-wa-ok"/);

  assert.deepEqual(footerButtons("doc-page-color-dialog"), ["취소", "확인"]);
  assert.match(dialogBlock("doc-page-color-dialog"), /id="doc-pc-title">페이지 색</);
  assert.deepEqual(tabLabels("doc-page-color-dialog"), ["단색", "그림", "그라데이션", "질감", "패턴"]);
  assert.deepEqual(
    Array.from(dialogBlock("doc-page-color-dialog").matchAll(/id="doc-pc-pane-([a-z]+)"/g), (m) => m[1]),
    ["solid", "picture", "gradient", "texture", "pattern"]
  );
  assert.match(dialogBlock("doc-page-color-dialog"), /id="btn-doc-pc-none"[^>]*aria-pressed="false">색 없음</);

  assert.deepEqual(footerButtons("doc-color-select-dialog"), ["취소", "확인"]);
  assert.match(dialogBlock("doc-color-select-dialog"), /id="doc-cs-title">색 선택</);
  assert.deepEqual(
    Array.from(dialogBlock("doc-color-select-dialog").matchAll(/class="dialog-label"[^>]*>([^<]+)</g), (m) => m[1].trim()),
    ["색(H):", "빨강(R):", "녹색(G):", "파랑(B):", "미리 보기:"]
  );

  assert.deepEqual(footerButtons("outline-dialog"), ["취소", "확인"]);
  assert.match(dialogBlock("outline-dialog"), /id="outline-dialog-title">문서 개요</);
  assert.deepEqual(tabLabels("outline-dialog"), ["제목", "페이지", "결과"]);
  const outline = dialogBlock("outline-dialog");
  assert.match(outline, /id="doc-nav-top"[^>]*data-icon="nav-jump-top"/);
  assert.match(outline, /id="doc-nav-search-btn"[^>]*data-icon="nav-search-options"/);
  assert.match(outline, /id="doc-nav-search-prev"[^>]*data-icon="arrow-up"/);
  assert.match(outline, /id="doc-nav-search-next"[^>]*data-icon="arrow-down"/);
  assert.match(HTML, /<div id="doc-nav-menu" class="context-menu" role="menu" aria-label="탐색 메뉴" hidden><\/div>/);
  assert.match(HTML, /<div id="doc-nav-search-options-menu" class="context-menu" role="menu" aria-label="검색 옵션" hidden><\/div>/);
});

test("PD-1070 batch 23 dialogs use the shared inset, width and label-gap tokens with a single chevron-down", () => {
  const tokens = readTokenMap(TOKENS);
  assert.equal(tokenPx(tokens, "--control-inset-sm"), 10);
  assert.equal(tokenPx(tokens, "--control-inset-md"), 12);
  assert.equal(tokenPx(tokens, "--control-inset-lg"), 16);
  assert.equal(tokenPx(tokens, "--modal-doc-box-width-sm"), 88);
  assert.equal(tokenPx(tokens, "--modal-doc-box-width-md"), 136);
  assert.equal(tokenPx(tokens, "--modal-doc-box-width-lg"), 200);
  assert.equal(tokenPx(tokens, "--modal-pc-label-width"), 64);
  assert.equal(tokenPx(tokens, "--label-control-gap"), 8);
  assert.equal(tokenPx(tokens, "--label-control-gap-above"), 10);
  assert.equal(TOKENS.includes("--modal-doc-box-width-short"), false);
  assert.equal(TOKENS.includes("--modal-doc-box-width-medium"), false);

  const rules = styleRules(SHELL);
  const declarations = (selector) => {
    const map = new Map();
    for (const rule of rules.filter((r) => r.selector.split(",").map((part) => part.trim()).includes(selector))) {
      for (const [name, value] of rule.declarations) map.set(name, value);
    }
    return map;
  };
  const swatch = declarations("#doc-page-color-dialog .dialog-color-host .dialog-swatch");
  assert.equal(swatch.get("width"), "var(--modal-doc-box-width-sm)");
  assert.equal(swatch.get("grid-template-columns"), "minmax(0, 1fr) var(--chevron-slot)");
  assert.equal(swatch.get("padding"), "0 var(--picker-padding-end) 0 calc(var(--control-inset-sm) - var(--control-border-width))");
  assert.equal(declarations("#doc-page-color-dialog .custom-select.dialog-select").get("width"), "var(--modal-doc-box-width-md)");
  assert.equal(declarations("#outline-dialog.doc-outline #doc-nav-search-input").get("width"), "var(--modal-doc-box-width-full)");
  assert.equal(declarations("#doc-page-color-dialog .dialog-label").get("width"), "var(--modal-pc-label-width)");
  assert.match(SHELL, /\.tool-dialog \.dialog-row\s*\{[^}]*gap:\s*var\(--label-control-gap\)/);
  assert.match(SHELL, /\.tool-dialog \.dialog-label\s*\{[^}]*text-align:\s*right/);
  assert.match(SHELL, /#doc-page-color-dialog \.dialog-swatch \.eo-chevron\s*\{\s*justify-self:\s*center/);

  for (const id of BATCH23_DIALOGS) {
    const block = dialogBlock(id);
    assert.equal(/<svg[\s>]/.test(block), false, `#${id} uses icon spans, not inline drawings`);
    assert.equal(/class="eo-stepper"|class="dialog-unit"/.test(block), false, `#${id} has no stepper or unit box`);
  }
  const iconNames = [...new Set(BATCH23_DIALOGS.flatMap((id) => [...dialogBlock(id).matchAll(/data-icon="([^"]+)"/g)].map((m) => m[1])))].sort((a, b) => a.localeCompare(b));
  assert.deepEqual(iconNames, ["arrow-down", "arrow-up", "nav-jump-top", "nav-search-options"]);
});

test("PD-1079 reopens WordArt gradient and text box warp with DOC model, writer and reader", () => {
  assert.match(CHAR_FX, /<w14:textFill><w14:gradFill>/);
  assert.match(CHAR_FX, /TextGradient/);
  assert.match(WORDART, /PD-1079/);
  assert.match(SLIDE_FX, /pub const TEXT_WARP_PRESETS/);
  assert.match(WORD_BLOCKS, /prstTxWarp/);
  assert.match(OOXML_BLOCKS, /prstTxWarp/);
  assert.match(APP_BLOCKS, /"warp"/);
});

test("PD-1079 navigation pane adds print and heading level submenu after the verified nine actions", () => {
  const labels = Array.from(NAV.matchAll(/appendNavMenuItem\(menu, \{ label: "([^"]+)"/g), (m) => m[1]);
  assert.deepEqual(labels, [
    "수준 올리기(M)",
    "수준 내리기(T)",
    "앞에 새 제목 삽입(B)",
    "뒤에 새 제목 삽입(A)",
    "새 부제(U)",
    "삭제(D)",
    "제목 및 내용 선택(S)",
    "제목 및 내용 인쇄(P)",
    "모두 확장(E)",
    "모두 축소(C)",
  ]);
  assert.match(NAV, /label: "제목 수준 표시\(H\)"/);
  assert.match(NAV, /visibleHeadingLevels/);
  assert.match(NAV, /OFFICE_PRINT__\?\.print/);
  const outline = dialogBlock("outline-dialog");
  assert.match(outline, /id="doc-nav-search-btn"[^>]*data-icon="nav-search-options"/);
  assert.match(ICONS, /"nav-search-options":/);
  assert.match(ICONS, /"nav-jump-top":/);
  assert.match(ICONS, /"nav-disclosure-open":/);
  assert.match(ICONS, /"nav-disclosure-closed":/);
  assert.match(ICONS, /"color-wheel-palette":/);
  assert.match(ICONS, /"wordart-style-0":/);
  assert.match(ICONS, /"arrow-up":/);
  assert.match(ICONS, /"arrow-down":/);
});

test("PD-1070 policy entry, weight, vacant numbers and docs are registered", () => {
  assert.match(POLICY, /^## PD-1070:/m);
  assert.match(POLICY, /- \*\*Decision \(`PD-1070`\)\*\*/);
  assert.ok(
    Number.isFinite(WEIGHTS["test-webui-modal-doc-23-complete-pd1070.mjs"]) &&
      WEIGHTS["test-webui-modal-doc-23-complete-pd1070.mjs"] >= 1
  );
  assert.equal((PARITY.match(/PD-1070/g) ?? []).length >= 3, true);
  assert.match(DESIGN_SYSTEM, /PD-1070/);
  for (const n of [1051, 1052, 1054, 1057, 1059, 1062, 1063]) assert.ok(KNOWN_VACANT_PD_NUMBERS.has(n), `PD-${n} is registered vacant`);
  for (const n of [1050, 1053, 1055, 1056, 1058, 1060, 1061, 1064, 1065, 1066, 1067, 1068, 1069]) assert.equal(KNOWN_VACANT_PD_NUMBERS.has(n), false, `PD-${n} is used, not vacant`);
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1070), false, "PD-1070 is used, not vacant");
});
