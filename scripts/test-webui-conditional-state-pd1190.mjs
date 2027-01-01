import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";
import {
  BASE_DIALOGS, DOC_DIALOGS, PDF_DIALOGS, SHEET_DIALOGS, SLIDE_DIALOGS,
} from "./webkit-dom/dialogs.mjs";
import { KNOWN_DIALOG_VIOLATIONS } from "./webkit-dom/dialog-known.mjs";
import { FULL_WIDTH_ALLOWLIST, analyzeBoxWidths } from "./webkit-dom/box-width.mjs";
import { analyzeButtonWidths } from "./webkit-dom/button-width.mjs";
import { readTokenMap, tokenPx } from "./design-tokens.mjs";
import { KNOWN_VACANT_PD_NUMBERS } from "./policy-decisions-contract.mjs";

// PD-1190: conditional display states (edit state, existing item, check/radio, value choice) of every
// format dialog run in the shared dialog layout steps through state guards, and every button and input
// they reveal takes a shared width token or a documented full-width allowlist entry.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ui = (name) => readText(path.join(REPO, "crates/consorsoffice-app/ui", name));
const HTML = ui("index.html");
const SHELL = ui("shell.css");
const TOKENS = ui("tokens.css");
const BASE_JS = ui("base-studio.js");
const RULES_UI = ui("sheet-rules-ui.js");
const DIALOGS = readText(path.join(REPO, "scripts/webkit-dom/dialogs.mjs"));
const POLICY = readText(path.join(REPO, "docs/policy-decisions.md"));
const DESIGN_SYSTEM = readText(path.join(REPO, "docs/design-system.md"));
const WEIGHTS = JSON.parse(readText(path.join(REPO, "scripts/node-test-weights.json")));

const tagOf = (id) => {
  const at = HTML.indexOf(`id="${id}"`);
  assert.ok(at >= 0, `${id} exists in index.html`);
  const start = HTML.lastIndexOf("<", at);
  const end = HTML.indexOf(">", at);
  assert.ok(start >= 0 && end > start, `${id} exists in index.html`);
  return HTML.slice(start, end + 1);
};
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const stepBlock = (name, dialogId) => {
  const marker = `["${name}", "${dialogId}",`;
  const start = DIALOGS.indexOf(marker);
  assert.ok(start >= 0, `${name} (${dialogId}) step exists`);
  const positions = [];
  for (let at = start; at >= 0; at = DIALOGS.indexOf(marker, at + marker.length)) positions.push(at);
  return positions.map((at) => {
    const next = DIALOGS.indexOf("\n  [\"", at + marker.length);
    return DIALOGS.slice(at, next < 0 ? DIALOGS.length : next);
  });
};

const CONDITIONAL_STEPS = [
  [SHEET_DIALOGS, "하이퍼링크 편집", "sheet-link-dialog"],
  [SHEET_DIALOGS, "셀 서식 통화", "sheet-numfmt-dialog"],
  [SHEET_DIALOGS, "셀 서식 날짜", "sheet-numfmt-dialog"],
  [SHEET_DIALOGS, "셀 서식 사용자 지정", "sheet-numfmt-dialog"],
  [SHEET_DIALOGS, "조건부 서식 새 규칙", "sheet-cf-dialog"],
  [SHEET_DIALOGS, "조건부 서식 새 규칙 데이터 막대", "sheet-cf-dialog"],
  [SHEET_DIALOGS, "조건부 서식 새 규칙 텍스트", "sheet-cf-dialog"],
  [SHEET_DIALOGS, "조건부 서식 새 규칙 상위", "sheet-cf-dialog"],
  [SHEET_DIALOGS, "조건부 서식 새 규칙 색조", "sheet-cf-dialog"],
  [SHEET_DIALOGS, "조건부 서식 새 규칙 아이콘 집합", "sheet-cf-dialog"],
  [SHEET_DIALOGS, "조건부 서식 새 규칙 수식", "sheet-cf-dialog"],
  [SHEET_DIALOGS, "조건부 서식 새 규칙 평균", "sheet-cf-dialog"],
  [SHEET_DIALOGS, "조건부 서식 새 규칙 중복", "sheet-cf-dialog"],
  [SHEET_DIALOGS, "조건부 서식 새 규칙 빈 셀", "sheet-cf-dialog"],
  [SHEET_DIALOGS, "조건부 서식 새 규칙 날짜", "sheet-cf-dialog"],
  [SHEET_DIALOGS, "빠른 조건부 서식 범위", "sheet-cfq-dialog"],
  [SHEET_DIALOGS, "빠른 조건부 서식 텍스트", "sheet-cfq-dialog"],
  [SHEET_DIALOGS, "빠른 조건부 서식 날짜", "sheet-cfq-dialog"],
  [SHEET_DIALOGS, "빠른 조건부 서식 순위", "sheet-cfq-dialog"],
  [SHEET_DIALOGS, "빠른 조건부 서식 중복", "sheet-cfq-dialog"],
  [SHEET_DIALOGS, "빠른 조건부 서식 입력 지우기", "sheet-cfq-dialog"],
  [SHEET_DIALOGS, "페이지 설정 머리글/바닥글 짝수와 홀수", "sheet-page-dialog"],
  [SHEET_DIALOGS, "페이지 설정 머리글/바닥글 첫 페이지", "sheet-page-dialog"],
  [SHEET_DIALOGS, "새 표 스타일 줄무늬", "sheet-table-style-dialog"],
  [SHEET_DIALOGS, "데이터 분석 난수 생성 패턴", "sheet-analysis-dialog"],
  [SHEET_DIALOGS, "데이터 분석 표본 추출 난수", "sheet-analysis-dialog"],
  [SHEET_DIALOGS, "데이터 분석 회귀", "sheet-analysis-dialog"],
  [SHEET_DIALOGS, "데이터 분석 출력 범위", "sheet-analysis-dialog"],
  [SHEET_DIALOGS, "데이터 유효성 검사 오류 메시지 경고 아이콘", "sheet-dv-dialog"],
  [SHEET_DIALOGS, "메모 편집", "sheet-note-dialog"],
  [SHEET_DIALOGS, "표 크기 조정", "sheet-table-dialog"],
  [SHEET_DIALOGS, "차트 콤보", "sheet-chart-dialog"],
  [SHEET_DIALOGS, "차트 데이터 편집", "sheet-chart-dialog"],
  [SHEET_DIALOGS, "도형 서식 편집", "sheet-shape-dialog"],
  [SHEET_DIALOGS, "페이지 설정 머리글 그림 미리 보기", "sheet-hf-edit-dialog"],
  [SHEET_DIALOGS, "문서 암호화 기존 암호", "office-password-dialog"],
  [DOC_DIALOGS, "하이퍼링크 편집", "doc-link-dialog"],
  [DOC_DIALOGS, "하이퍼링크 편집 현재 문서 탭", "doc-link-dialog"],
  [DOC_DIALOGS, "하이퍼링크 편집 전자 메일 탭", "doc-link-dialog"],
  [DOC_DIALOGS, "편지 병합 데이터 원본", "doc-mailmerge-dialog"],
  [DOC_DIALOGS, "편지 병합 결과 미리 보기", "doc-mailmerge-dialog"],
  [DOC_DIALOGS, "새 스타일 단락 패널", "doc-style-edit-dialog"],
  [DOC_DIALOGS, "양식 컨트롤 편집", "doc-form-dialog"],
  [DOC_DIALOGS, "문서 개요", "outline-dialog"],
  [DOC_DIALOGS, "문서 개요 검색 옵션", "outline-dialog"],
  [DOC_DIALOGS, "문서 개요 페이지 탭", "outline-dialog"],
  [DOC_DIALOGS, "문서 개요 검색 결과 탭", "outline-dialog"],
  [DOC_DIALOGS, "문서 암호화 기존 암호", "office-password-dialog"],
  [DOC_DIALOGS, "편집 제한 보호 중", "doc-restrict-dialog"],
  [DOC_DIALOGS, "필드 코드", "doc-field-dialog"],
  [DOC_DIALOGS, "텍스트를 표로 변환 기타 구분", "doc-table-convert-dialog"],
  [DOC_DIALOGS, "병합 규칙 질문하기", "doc-mail-rules-dialog"],
  [DOC_DIALOGS, "병합 규칙 채우기", "doc-mail-rules-dialog"],
  [DOC_DIALOGS, "병합 규칙 책갈피 설정", "doc-mail-rules-dialog"],
  [DOC_DIALOGS, "병합 규칙 병합 레코드", "doc-mail-rules-dialog"],
  [SLIDE_DIALOGS, "도형 서식 그라데이션", "slide-fmt-dialog"],
  [SLIDE_DIALOGS, "도형 서식 그림", "slide-fmt-dialog"],
  [SLIDE_DIALOGS, "배경 서식 단색", "slide-bg-dialog"],
  [SLIDE_DIALOGS, "배경 서식 그라데이션", "slide-bg-dialog"],
  [SLIDE_DIALOGS, "배경 서식 그림", "slide-bg-dialog"],
  [SLIDE_DIALOGS, "화면 전환 축", "slide-trans-dialog"],
  [SLIDE_DIALOGS, "사용자 지정 쇼 편집", "slide-shows-dialog"],
  [SLIDE_DIALOGS, "실행 설정 슬라이드 번호", "slide-action-dialog"],
  [SLIDE_DIALOGS, "도형 편집", "slide-shape-dialog"],
  [SLIDE_DIALOGS, "표 편집", "slide-table-dialog"],
  [SLIDE_DIALOGS, "차트 편집", "slide-chart-dialog"],
  [PDF_DIALOGS, "페이지 분할·병합 PDF 나누기 오류", "pdf-splitmerge-dialog"],
  [BASE_DIALOGS, "필드 추가 선택 옵션", "base-field-dialog"],
  [BASE_DIALOGS, "필드 추가 숫자 범위", "base-field-dialog"],
  [BASE_DIALOGS, "필드 추가 관계 테이블", "base-field-dialog"],
  [BASE_DIALOGS, "필드 추가 수식", "base-field-dialog"],
];

const BUTTON_TOKENS = [
  ["btn-sheet-link-remove", "md"],
  ["btn-doc-link-remove", "md"],
  ["btn-doc-mailmerge-recipients-all", "md"],
  ["btn-doc-mailmerge-recipients-none", "md"],
  ["btn-doc-mailmerge-finish-edit", "xl"],
  ["btn-doc-mailmerge-finish-print", "lg"],
  ["btn-doc-mailmerge-all", "md"],
  ["btn-office-pwd-clear", "md"],
  ["btn-doc-restrict-stop", "md"],
  ["sp-even-header-edit-btn", "xl"],
  ["sp-even-footer-edit-btn", "xl"],
  ["sp-first-header-edit-btn", "xl"],
  ["sp-first-footer-edit-btn", "xl"],
  ["btn-slide-shape-delete", "md"],
  ["btn-slide-table-delete", "md"],
  ["btn-slide-chart-delete", "md"],
  ["btn-sheet-note-delete", "md"],
];
const INPUT_TOKENS = [
  ["sheet-cf-text", "lg"],
  ["sheet-cf-a", "sm"],
  ["sheet-cf-b", "sm"],
  ["sheet-cf-bar-min-val", "sm"],
  ["sheet-cf-bar-max-val", "sm"],
  ["sheet-cf-stop0-val", "sm"],
  ["sheet-cf-stop1-val", "sm"],
  ["sheet-cf-stop2-val", "sm"],
  ["doc-tc-other", "sm"],
  ["doc-rule-bookmark", "md"],
  ["doc-rule-format", "md"],
  ["slide-shows-name", "xl"],
  ["doc-nav-search-input", "lg"],
];
const FULL_ALLOWED = [
  ["#base-field-formula", "수식"],
  ["#base-field-options", "선택 옵션 목록(긴 텍스트)"],
  ["#doc-fld-code", "필드 코드(수식)"],
  ["#doc-rule-ask-default", "여러 줄 긴 텍스트"],
  ["#doc-rule-bookmark-text", "여러 줄 긴 텍스트"],
  ["#doc-rule-prompt", "여러 줄 긴 텍스트"],
  ["#sheet-cf-formula", "조건부 서식 수식"],
  ["#sheet-cf-range", "적용 범위(셀 참조·범위)"],
  ["#sheet-numfmt-code", "셀 서식 코드(수식)"],
];

test("conditional dialog states run in the shared layout steps behind state guards", () => {
  for (const [list, name, dialogId] of CONDITIONAL_STEPS) {
    assert.ok(list.some(([stepName, id]) => stepName === name && id === dialogId), `${name} (${dialogId}) is registered`);
    assert.equal(KNOWN_DIALOG_VIOLATIONS[name], undefined, `${name} has no baseline allowance`);
    for (const block of stepBlock(name, dialogId)) {
      assert.match(block, /shown\("|chooseShown\("|selected\("/, `${name} waits until the conditional element is shown or selected`);
    }
  }
  assert.match(DIALOGS, /const shown = \(dialogId, selector\) => async \(page\) => \{/);
  assert.match(DIALOGS, /if \(!el \|\| !el\.closest\(`#\$\{id\}`\) \|\| el\.hidden \|\| el\.closest\("\[hidden\]"\)\) return false;/);
  assert.match(DIALOGS, /rect\.width > 0 && rect\.height > 0 && getComputedStyle\(el\)\.visibility !== "hidden"/);
  assert.match(DIALOGS, /const selected = \(dialogId, selector\) => async \(page\) => \{/);
  assert.match(DIALOGS, /el\.getAttribute\("aria-selected"\) === "true"/);
  assert.match(DIALOGS, /const chooseShown = \(dialogId, selector, value, revealed\) => async \(page\) => \{/);
  assert.match(DIALOGS, /if \(revealed\) await shown\(dialogId, revealed\)\(page\);/);
  assert.match(DIALOGS, /const wait = \(selector, options\) => \(page\) => page\.waitForSelector\(selector, options\)/);
});

test("conditional buttons and inputs take shared width tokens", () => {
  for (const [id, width] of BUTTON_TOKENS) {
    assert.match(tagOf(id), new RegExp(`data-button-width="${width}"`), `${id} declares ${width}`);
  }
  for (const [id, token] of INPUT_TOKENS) {
    assert.match(tagOf(id), new RegExp(`data-width-token="${token}"`), `${id} declares ${token}`);
  }
  const tokens = readTokenMap(TOKENS);
  assert.equal(tokenPx(tokens, "--modal-slink-remove-width"), 88, "hyperlink remove follows --button-width-md");
  assert.equal(tokenPx(tokens, "--modal-pwd-button-width"), 88, "password clear follows --button-width-md");
  assert.equal(tokenPx(tokens, "--modal-fld-props-col"), 204, "field property column fits the lg format combo");
  assert.equal(tokenPx(tokens, "--button-width-md"), 88);
  assert.equal(tokenPx(tokens, "--button-width-lg"), 120);
  assert.equal(tokenPx(tokens, "--button-width-xl"), 152);
});

test("conditional rows keep their label column, full-width action row and combo widths", () => {
  assert.match(SHELL, /#sheet-cf-dialog \.sheet-cf-style-check,\s*\n#sheet-cf-dialog \.sheet-cf-group-label \{[^}]*display: inline-flex;[^}]*width: var\(--dialog-label-column\);[^}]*justify-content: flex-end;/);
  assert.match(SHELL, /#doc-restrict-dialog \.doc-restrict-next-row \{[^}]*flex-direction: column;[^}]*align-items: stretch; \}/);
  assert.match(SHELL, /#doc-restrict-dialog #btn-doc-restrict-next-region \{ width: var\(--button-width-full\); \}/);
  assert.match(SHELL, /#outline-dialog\.doc-outline \.doc-nav-search-field \{[^}]*flex: 0 0 auto; width: var\(--control-width-lg\);/);
  assert.match(SHELL, /#outline-dialog\.doc-outline #doc-nav-search-input \{ flex: none; width: var\(--control-width-lg\); \}/);
  for (const id of ["sp-even-header-preset", "sp-even-footer-preset", "sp-first-header-preset", "sp-first-footer-preset"]) {
    const selector = `dialog#sheet-page-dialog\\[open\\] \\.dialog-wrap \\.custom-select\\[data-select-id="${id}"\\]`;
    assert.match(SHELL, new RegExp(selector), `${id} follows the shared combo width`);
  }
  assert.match(SHELL, /dialog#base-field-dialog\[open\] \.dialog-wrap \.custom-select\[data-select-id="base-field-relation-table"\]/);
  assert.match(RULES_UI, /input\.dataset\.widthToken = "sm";/, "generated icon threshold inputs take the sm token");
  assert.match(RULES_UI, /if \(icon\.dataset\.dvAlertIcon !== alert\) icon\.setAttribute\("hidden", ""\);\s*\n\s*else icon\.removeAttribute\("hidden"\);/, "SVG alert icons toggle the hidden attribute");
  assert.match(BASE_JS, /mkBtn\("dialog-btn", "취소", \(\) => closeDialog\(dlg\), "btn-base-field-cancel"\),\s*\n\s*mkBtn\("dialog-btn dialog-btn-primary", "확인", \(\) => applyFieldDialog\(\), "btn-base-field-ok"\)/);
});

test("conditional full-width fields are allowlisted with their reasons", () => {
  const allow = new Map(FULL_WIDTH_ALLOWLIST.map((entry) => [entry.id, entry.reason]));
  for (const [id, reason] of FULL_ALLOWED) {
    assert.equal(allow.get(id), reason, `${id} is allowlisted with its reason`);
  }
  for (const [id] of BUTTON_TOKENS) assert.equal(allow.has(`#${id}`), false, `#${id} takes a button token`);
  for (const [id] of INPUT_TOKENS) assert.equal(allow.has(`#${id}`), false, `#${id} takes a box token`);
  assert.equal(new Set(FULL_WIDTH_ALLOWLIST.map((entry) => entry.id)).size, FULL_WIDTH_ALLOWLIST.length, "allowlist ids are unique");
});

test("runtime analyzers reject unlisted full rows and undersized conditional buttons", () => {
  const widthTokens = { sm: 88, md: 136, lg: 200, xl: 248, full: "100%" };
  const box = (overrides = {}) => ({
    name: "input.dialog-text-input", kind: "input", classes: ["dialog-text-input"],
    box: { left: 0, right: 255, top: 0, bottom: 24, width: 255, height: 24 }, fillGap: 0, leftInset: 0,
    trailing: false, inGrid: false, iconOnly: false, leadingIcon: null, colorChip: false, ...overrides,
  });
  const route = box({ name: "input#doc-tc-other.dialog-text-input", controlId: "#doc-tc-other", expectedToken: "sm", box: { left: 0, right: 88, top: 0, bottom: 24, width: 88, height: 24 }, fillGap: 167, contentWidth: 350 });
  assert.deepEqual(analyzeBoxWidths("dialog", [route], widthTokens), [], "doc-tc-other at sm passes");
  const fullRoute = box({ name: "input#doc-tc-other.dialog-text-input", controlId: "#doc-tc-other", box: { left: 0, right: 356, top: 0, bottom: 24, width: 356, height: 24 }, fillGap: 0, contentWidth: 356 });
  assert.ok(analyzeBoxWidths("dialog", [fullRoute], widthTokens).some((v) => v.rule === "full-abuse"), "an unlisted one-line separator stays full-abuse");
  const allowed = box({ name: "input#sheet-cf-range.dialog-text-input", controlId: "#sheet-cf-range", box: { left: 0, right: 399, top: 0, bottom: 24, width: 399, height: 24 }, fillGap: 0, contentWidth: 399 });
  assert.deepEqual(analyzeBoxWidths("dialog", [allowed], widthTokens), [], "allowlisted range full width passes");

  const button = (overrides = {}) => ({
    name: "button.dialog-btn", classes: ["dialog-btn"], text: "링크 제거", iconOnly: false, inGrid: false, findLayout: null, fillsRow: false,
    parentClasses: ["dialog-footer"], parentKey: "div.dialog-footer",
    box: { left: 0, right: 88, top: 0, bottom: 24, width: 88, height: 24 },
    contentBox: { left: 12, right: 70.9, top: 4, bottom: 20 },
    overflow: 0, clippedText: false, computed: { textOverflow: "clip" }, ...overrides,
  });
  const buttonTokens = { sm: 64, md: 88, lg: 120, xl: 152, paddingX: 12, borderWidth: 1 };
  assert.deepEqual(analyzeButtonWidths("sheet-link-dialog", [button()], buttonTokens), [], "링크 제거 at md 88 passes");
  const old = button({ box: { ...button().box, width: 73, right: 73 } });
  assert.ok(analyzeButtonWidths("sheet-link-dialog", [old], buttonTokens).some((v) => v.rule === "token"), "링크 제거 at 73px is a token violation");
});

test("PD-1190 policy, design note and test weight are registered", () => {
  assert.match(POLICY, /^## PD-1190: .*조건부 표시 상태/m);
  assert.match(POLICY, /- \*\*Decision \(`PD-1190`\)\*\*/);
  assert.match(POLICY, /scripts\/test-webui-conditional-state-pd1190\.mjs/);
  assert.match(DESIGN_SYSTEM, /PD-1190/);
  assert.ok(Number.isFinite(WEIGHTS["test-webui-conditional-state-pd1190.mjs"]) && WEIGHTS["test-webui-conditional-state-pd1190.mjs"] >= 1);
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1190), false, "PD-1190 is used, not vacant");
});
