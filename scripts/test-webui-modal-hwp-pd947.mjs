// 모달 전수 매칭 배치 18 (PD-947): HWP 편집 용지·구역 설정·계산식 대화상자.
// Override manifest, measured window geometry, reference labels, label-control gap tokens,
// inline unit steppers inside one bordered box, and 취소→확인 footer ordering.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";
import {
  checkManifestStructure,
  checkUpstreamBaseline,
  hasUpstreamCheckout,
  normalizedSha256,
  readManifest,
  UPSTREAM_CHECKOUT_SKIP_REASON,
} from "./hwp-studio-overrides.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI = (name) => readText(path.join(REPO, "apps/hwp-studio/src/ui", name));
const CSS = readText(path.join(REPO, "apps/hwp-studio/src/styles/align-dialogs.css"));
const MODAL_CSS = readText(path.join(REPO, "apps/hwp-studio/src/styles/modal-dialogs.css"));
const STYLE = readText(path.join(REPO, "apps/hwp-studio/src/style.css"));
const CONFIG = JSON.parse(readText(path.join(REPO, "config/rhwp-upstream.json")));

test("PD-947 dialog overrides are pinned to the upstream files and loaded last", () => {
  const manifest = readManifest(REPO);
  assert.deepEqual(checkManifestStructure(REPO, manifest), []);
  assert.deepEqual(checkUpstreamBaseline(REPO, manifest, CONFIG), []);
  for (const id of ["ui/page-setup-dialog", "ui/section-settings-dialog", "ui/formula-dialog"]) {
    assert.ok(manifest.overrides.some((o) => o.id === id && o.strategy === "fork" && o.reason.length > 0), id);
  }
  assert.match(STYLE, /@import "\.\/eo-overrides\.css";\s*(?:@import "\.\/styles\/modal-dialogs\.css";\s*)?@import "\.\/styles\/align-dialogs\.css";/);
});

test("PD-947 upstream counterpart hashes match the sparse checkout", { skip: !hasUpstreamCheckout(REPO, CONFIG) && UPSTREAM_CHECKOUT_SKIP_REASON }, () => {
  const manifest = readManifest(REPO);
  for (const id of ["ui/page-setup-dialog", "ui/section-settings-dialog", "ui/formula-dialog"]) {
    assert.equal(
      manifest.upstream.counterparts[id],
      normalizedSha256(path.join(REPO, `third_party/rhwp/rhwp-studio/src/${id}.ts`)),
      id,
    );
  }
});

test("편집 용지 follows the 540×640 reference window with tabs, mm at the left of inline-stepper boxes and 취소→확인", () => {
  const src = UI("page-setup-dialog.ts");
  assert.match(src, /super\(i18nText\('dialog\.pageSetup\.matchesPaperPreset\.title'\), 540\)/);
  assert.match(src, /this\.dialog\.classList\.add\('hwp-page-dialog'\)/);
  assert.match(src, /insertBefore\(cancel, confirm\)/);
  for (const text of [
    "페이지", "레이아웃", "용지 방향:", "세로(V)", "가로(S)", "용지 크기(P):", "너비(W):", "높이(E):",
    "여백", "왼쪽(L):", "오른쪽(R):", "위쪽(T):", "아래쪽(B):", "머리글:", "바닥글:",
    "제본용 여백(G):", "제본용 여백 위치(U):", "미리보기", "적용 대상(Y):", "인쇄 옵션(O)...",
  ]) assert.ok(src.includes(text), text);
  for (const text of [
    "구역", "구역 시작(R):", "머리글 및 바닥글", "짝수와 홀수 페이지를 다르게 지정(O)",
    "첫 페이지를 다르게 지정(P)", "가장자리에서", "머리글(H):", "바닥글(F):", "텍스트 방향",
    "방향:", "가로(Z)", "세로(V)", "단 개수(C):", "테두리...", "줄 번호...",
  ]) assert.ok(src.includes(text), text);
  for (const text of ["화면에 항상 표시할 서식 기호", "단락 기호", "조판 부호", "투명선"]) assert.ok(src.includes(text), text);
  for (const text of ["사용자 지정 크기", "왼쪽", "위쪽", "A5", "A6", "Executive"]) assert.ok(src.includes(text), text);
  assert.match(src, /hwp-unit-inside'[\s\S]*?'mm'/);
  assert.match(src, /hwp-inline-steps/);
  assert.match(src, /hwp-step-up/);
  assert.match(src, /hwp-step-down/);
  assert.match(CSS, /\.hwp-page-dialog \{\s*width: 540px;\s*height: 640px;\s*\}/);
  assert.match(CSS, /\.hwp-pg-tabs \{[^}]*left: 202px;[^}]*top: 10\.5px;[^}]*width: 136px;[^}]*height: var\(--control-height-sm\);/);
  assert.match(CSS, /\.hwp-pg-pane \{[^}]*left: 23px;[^}]*top: 39px;[^}]*width: 494px;[^}]*height: 510px;/);
  assert.match(CSS, /\.hwp-pg-page \{[^}]*left: 8\.5px;[^}]*top: 10\.5px;[^}]*width: 477px;[^}]*height: 489px;/);
  assert.match(CSS, /\.hwp-pg-heading-page \{ left: 14px; top: 5px; \}/);
  assert.match(CSS, /\.hwp-pg-width-field \{ left: 377px; top: 87px; \}/);
  assert.match(CSS, /\.hwp-pg-width-field \.hwp-unit-box \{ width: 88px; \}/);
  assert.match(CSS, /\.hwp-pg-height-field \.hwp-unit-box \{ width: 88px; \}/);
  assert.match(CSS, /\.hwp-pg-right-field \.hwp-unit-box \{ width: 88px; \}/);
  assert.match(CSS, /\.hwp-pg-bottom-field \.hwp-unit-box \{ width: 88px; \}/);
  assert.match(CSS, /\.hwp-pg-footer-field \.hwp-unit-box \{ width: 88px; \}/);
  assert.match(CSS, /\.hwp-pg-left-field \{ left: 135px; top: 214\.5px; \}/);
  assert.match(CSS, /\.hwp-pg-left-field \.hwp-unit-box \{ width: 113px; \}/);
  assert.match(CSS, /\.hwp-pg-top-field \.hwp-unit-box \{ width: 113px; \}/);
  assert.match(CSS, /\.hwp-pg-header-field \.hwp-unit-box \{ width: 113px; \}/);
  assert.match(CSS, /\.hwp-pg-gutter-field \.hwp-unit-box \{ width: 113px; \}/);
  assert.match(CSS, /\.hwp-unit-box \{[^}]*height: var\(--control-height-sm\);/);
  assert.match(CSS, /\.hwp-pg-preview-page \{[^}]*left: 34px;[^}]*top: 331px;[^}]*width: 100px;[^}]*height: 100px;/);
  assert.match(CSS, /\.hwp-pg-scope-select \{[^}]*left: 140px;[^}]*top: 445px;[^}]*width: 179\.5px;[^}]*height: var\(--control-height-sm\);/);
  assert.match(CSS, /\.hwp-pg-print-options \{[^}]*left: 358\.5px;[^}]*top: 445px;[^}]*width: 98\.5px;/);
  assert.match(CSS, /\.hwp-page-dialog \.dialog-footer \{ bottom: 16px; gap: 16px; \}/);
  assert.match(CSS, /\.hwp-page-dialog \.dialog-footer,[\s\S]*?padding: 0 20px;/);
  assert.match(CSS, /\.hwp-page-dialog \.dialog-btn,[\s\S]*?width: 50px;[\s\S]*?height: var\(--control-height-sm\);/);
  assert.match(CSS, /\.hwp-page-dialog \.dialog-btn\.hwp-pg-print-options \{\s*width: 98\.5px;/);
  assert.match(CSS, /\.hwp-page-option-dialog \{\s*width: 278px;\s*height: 222px;\s*\}/);
  assert.match(CSS, /\.hwp-page-option-dialog \.dialog-footer \{ bottom: 16px; gap: 14px; \}/);
  assert.match(CSS, /\.hwp-pg-layout-header-field \{ left: 181\.5px; top: 135px; \}/);
  assert.match(CSS, /\.hwp-pg-layout-header-field \.hwp-unit-box,\s*\.hwp-pg-layout-footer-field \.hwp-unit-box \{ width: 131px; \}/);
  assert.match(CSS, /\.hwp-pg-layout-column-field \{ left: 111\.5px; top: 274px; \}/);
  assert.match(CSS, /\.hwp-pg-layout-column-field \.hwp-unit-box \{ width: 123px; \}/);
  assert.match(CSS, /\.hwp-pg-layout-border \{[^}]*left: 339px;[^}]*top: 451px;[^}]*width: 69\.5px;/);
  assert.match(CSS, /\.hwp-pg-layout-line-number \{[^}]*left: 416\.5px;[^}]*top: 451px;[^}]*width: 73px;/);
  for (const [label, width] of [
    ["width", 108], ["height", 108], ["right", 108], ["bottom", 108], ["footer", 108],
    ["left", 95], ["top", 95], ["header", 95], ["gutter", 95],
  ]) {
    assert.match(CSS, new RegExp(`\\.hwp-pg-${label}-label \\{[^}]*width: ${width}px;[^}]*text-align: right;`), label);
  }
  assert.match(CSS, /\.hwp-pg-gutter-pos-label \{ left: 260px; top: 279px; width: 109px; text-align: right; \}/);
  assert.match(CSS, /\.hwp-pg-scope-label \{ left: 14px; top: 449px; width: 118px; text-align: right; \}/);
  assert.match(CSS, /\.hwp-pg-layout-section-label \{ left: 32px; top: 29px; width: 102px; text-align: right; \}/);
  assert.match(CSS, /\.hwp-pg-layout-header-label \{ left: 109\.5px; top: 139px; width: 64px; text-align: right; \}/);
  assert.match(CSS, /\.hwp-pg-layout-footer-label \{ left: 109\.5px; top: 168px; width: 64px; text-align: right; \}/);
  assert.match(CSS, /\.hwp-pg-layout-direction-label \{ left: 32px; top: 228px; width: 71\.5px; text-align: right; \}/);
  assert.match(CSS, /\.hwp-pg-layout-column-label \{ left: 32px; top: 278px; width: 71\.5px; text-align: right; \}/);
  assert.match(CSS, /\.hwp-pg-layout-scope-label \{ left: 14px; top: 455px; width: 118px; text-align: right; \}/);
});

test("구역 설정 follows the 414×413 reference window with pt at the left of inline-stepper boxes and hidden object numbers", () => {
  const src = UI("section-settings-dialog.ts");
  assert.match(src, /super\(i18nText\('dialog\.sectionSettings\.ptToHwpunit\.title'\), 414\)/);
  assert.match(src, /this\.dialog\.classList\.add\('hwp-section-dialog'\)/);
  assert.match(src, /insertBefore\(cancel, confirm\)/);
  for (const text of [
    "시작 쪽 번호", "종류 :", "기타", "첫 쪽에만 머리글 / 바닥글 감추기", "첫 쪽에만 바탕쪽 감추기",
    "첫 쪽에만 테두리 / 배경 감추기", "빈 줄 감추기", "단 사이의 간격 :", "기본 탭 간격 :", "적용 범위 :",
  ]) assert.ok(src.includes(text), text);
  assert.match(src, /'이 구역'[\s\S]*?'문서 전체'[\s\S]*?'새 구역'/);
  assert.match(src, /hwp-unit-inside', unit/);
  assert.ok(src.includes("this.unitField(this.columnSpacingInput, 'pt'"));
  assert.ok(src.includes("this.unitField(this.defaultTabSpacingInput, 'pt'"));
  assert.match(src, /hwp-sec-legacy/);
  assert.match(src, /legacy\.hidden = true/);
  assert.match(src, /hwp-inline-steps/);
  assert.match(src, /hwp-step-up/);
  assert.match(CSS, /\.hwp-section-dialog \{\s*width: 414px;\s*height: 413px;\s*\}/);
  assert.match(CSS, /\.hwp-sec-heading-start \{ left: 18px; top: 25px; \}/);
  assert.match(CSS, /\.hwp-sec-rule-start \{ left: 91\.5px; top: 32\.5px; width: 314\.5px; \}/);
  assert.match(CSS, /\.hwp-sec-kind-select \{ position: absolute; left: 74px; top: 53px; width: 150px; height: var\(--control-height-sm\); \}/);
  assert.match(CSS, /\.hwp-sec-start-field \{ left: 232px; top: 53px; \}/);
  assert.match(CSS, /\.hwp-sec-start-field \.hwp-unit-box \{ width: 153px; \}/);
  assert.match(CSS, /\.hwp-sec-check-header \{ top: 129px; \}/);
  assert.match(CSS, /\.hwp-sec-column-field \{ left: 126px; top: 229px; \}/);
  assert.match(CSS, /\.hwp-sec-column-field \.hwp-unit-box,\s*\.hwp-sec-tab-field \.hwp-unit-box \{ width: 153px; \}/);
  assert.match(CSS, /\.hwp-sec-tab-field \{ left: 126px; top: 261px; \}/);
  assert.match(CSS, /\.hwp-sec-scope-select \{ position: absolute; left: 84px; top: 301px; width: 150px; height: var\(--control-height-sm\); \}/);
  assert.match(CSS, /\.hwp-section-dialog \.dialog-footer \{ bottom: 16px; gap: 14px; \}/);
  assert.match(CSS, /\.hwp-sec-kind-label \{ left: 34px; top: 57px; width: 32px; text-align: right; \}/);
  assert.match(CSS, /\.hwp-sec-column-label \{ left: 34px; top: 233px; width: 84px; text-align: right; \}/);
  assert.match(CSS, /\.hwp-sec-tab-label \{ left: 34px; top: 265px; width: 84px; text-align: right; \}/);
  assert.match(CSS, /\.hwp-sec-scope-label \{ left: 18px; top: 305px; width: 58px; text-align: right; \}/);
  assert.match(CSS, /\.dialog-wrap\.hwp-section-dialog \.hwp-sec-input::-webkit-inner-spin-button,[\s\S]*?display: none;/);
  assert.doesNotMatch(CSS, /\.hwp-sec-start-field input\.dialog-input \{[^}]*width: 120px/);
  assert.doesNotMatch(CSS, /\.hwp-sec-start-field input\.dialog-input \{[^}]*text-align: right/);
});

test("계산식 follows the 331×268 reference window with four 230px rows and 70×24 buttons", () => {
  const src = UI("formula-dialog.ts");
  assert.match(src, /super\(t\('dialog\.formula\.title'\), 331\)/);
  assert.match(src, /this\.dialog\.classList\.add\('hwp-formula-dialog'\)/);
  assert.match(src, /insertBefore\(cancel, confirm\)/);
  for (const cls of ["formula-row-formula", "formula-row-function", "formula-row-range", "formula-row-format", "formula-row-comma"]) {
    assert.ok(src.includes(cls), cls);
  }
  for (const text of ["계산식:", "함수:", "쉬운 범위:", "형식:", "세 자리마다 쉼표로 자리 구분"]) {
    assert.ok(src.includes(text), text);
  }
  assert.ok(!src.includes("계산식(E):") && !src.includes("세 자리마다 쉼표로 자리 구분(C)"), "reference labels have no mnemonic suffix");
  assert.match(CSS, /\.hwp-formula-dialog \{\s*width: 331px;\s*height: 268px;\s*\}/);
  for (const [row, top] of [["formula", 26], ["function", 57], ["range", 86], ["format", 115], ["comma", 153]]) {
    assert.match(CSS, new RegExp(`\\.formula-row-${row} \\{[^}]*top: ${top}px;`), row);
  }
  assert.match(CSS, /\.hwp-formula-dialog \.formula-input,\s*\.hwp-formula-dialog \.formula-select \{[^}]*left: 81px;[^}]*width: 230px;[^}]*height: var\(--control-height-sm\);/);
  assert.match(CSS, /\.hwp-formula-dialog \.formula-row > label \{[^}]*left: 18px;[^}]*width: 55px;[^}]*text-align: right;/);
  assert.doesNotMatch(CSS, /\.hwp-formula-dialog \.formula-row-(?:formula|function|range|format) > label/);
  assert.match(CSS, /\.hwp-formula-dialog \.dialog-footer \{ bottom: 20px; gap: 12px; \}/);
  assert.match(CSS, /\.hwp-formula-dialog \.dialog-btn \{\s*width: 70px;[\s\S]*?height: var\(--control-height-sm\);/);
});

test("the unit sits with the value at the left of one bordered box and the chevrons sit inside its right edge", () => {
  const pageSrc = UI("page-setup-dialog.ts");
  const sectionSrc = UI("section-settings-dialog.ts");
  const src = pageSrc + sectionSrc;
  assert.match(pageSrc, /const box = el\('div', 'hwp-unit-box'\);\s*box\.appendChild\(input\);\s*box\.appendChild\(el\('span', 'hwp-unit-inside', 'mm'\)\);\s*box\.appendChild\(this\.createStepper\(input\)\);\s*field\.appendChild\(box\);/);
  assert.match(sectionSrc, /const box = el\('div', 'hwp-unit-box'\);\s*box\.appendChild\(input\);\s*box\.appendChild\(el\('span', 'hwp-unit-inside', unit\)\);\s*box\.appendChild\(this\.createStepper\(input\)\);\s*field\.appendChild\(box\);/);
  assert.match(src, /const wrap = el\('span', 'hwp-inline-steps'\);/);
  assert.match(src, /--hwp-value-width/);
  assert.equal(src.includes("hwp-stepper"), false, "no separate stepper box in the dialog markup");
  assert.match(CSS, /\.hwp-num-field \{[^}]*display: flex;[^}]*align-items: flex-start;/);
  assert.doesNotMatch(CSS, /\.hwp-num-field \{[^}]*gap:/);
  assert.doesNotMatch(CSS, /\.hwp-pg-layout \.hwp-num-field \{[^}]*gap:/);
  // The border belongs to .hwp-unit-box so the input, unit and inline chevrons are all inside it.
  assert.match(CSS, /\.hwp-unit-box \{[^}]*position: relative;[^}]*display: flex;[^}]*align-items: center;[^}]*height: var\(--control-height-sm\);[^}]*box-sizing: border-box;[^}]*padding: 0 15px 0 4px;[^}]*border: 1px solid var\(--color-border\);/);
  assert.match(CSS, /\.hwp-page-dialog,\s*\.hwp-page-option-dialog,\s*\.hwp-section-dialog,\s*\.hwp-formula-dialog \{[^}]*border: 0;[^}]*box-shadow: inset 0 0 0 1px/);
  assert.match(CSS, /\.hwp-page-dialog,\s*\.hwp-page-option-dialog,\s*\.hwp-section-dialog,\s*\.hwp-formula-dialog \{[^}]*font-size: 13px;/);
  assert.match(CSS, /\.hwp-unit-box input\.dialog-input \{[^}]*flex: 0 0 auto;[^}]*width: var\(--hwp-value-width, 3ch\) !important;[^}]*height: 100% !important;[^}]*border: 0 !important;[^}]*font-size: 13px;[^}]*text-align: left;[^}]*font-variant-numeric: tabular-nums;/);
  assert.match(CSS, /\.hwp-unit-inside \{[^}]*flex: none;[^}]*padding-left: 0;[^}]*font-size: 13px;[^}]*color: var\(--color-text\);/);
  assert.match(CSS, /\.hwp-inline-steps \{[^}]*position: absolute;[^}]*right: 0;[^}]*top: 0;[^}]*bottom: 0;[^}]*display: flex;[^}]*flex-direction: column;[^}]*width: 14px;/);
  assert.match(CSS, /\.hwp-inline-steps \.hwp-step \{[^}]*flex: 1 1 50%;[^}]*width: 100%;/);
  assert.match(CSS, /\.hwp-value-sizer \{[^}]*visibility: hidden;[^}]*font-size: 13px;[^}]*font-variant-numeric: tabular-nums;/);
  assert.doesNotMatch(CSS, /field-sizing:/);
  assert.doesNotMatch(CSS, /\.hwp-unit-inside \{[^}]*position:\s*absolute/);
  assert.doesNotMatch(CSS, /\.hwp-stepper\s*\{/);
  assert.doesNotMatch(CSS, /\.hwp-stepper::after/);
  assert.doesNotMatch(CSS, /\.hwp-step::before/);
  // The shared unit/stepper layer (PD-946) now supplies the one-box tokens without a divider.
  assert.match(MODAL_CSS, /\.hwp-stepper \{[^}]*width: var\(--stepper-width\);[^}]*height: var\(--control-height-sm\);/);
  assert.doesNotMatch(MODAL_CSS, /\.hwp-stepper::after/);
  assert.match(MODAL_CSS, /\.hwp-step::before \{[^}]*width: var\(--stepper-glyph-width\);[^}]*height: var\(--stepper-glyph-height\);[^}]*mask: var\(--stepper-down-mask\)/);
  // Every unit field pins its single box width; the old box + gap + stepper footprint plus 8px room for the 13px unit.
  for (const [field, width] of [
    ["hwp-pg-width-field", 88], ["hwp-pg-height-field", 88],
    ["hwp-pg-left-field", 113], ["hwp-pg-right-field", 88],
    ["hwp-pg-top-field", 113], ["hwp-pg-bottom-field", 88],
    ["hwp-pg-header-field", 113], ["hwp-pg-footer-field", 88],
    ["hwp-pg-gutter-field", 113],
  ]) {
    assert.ok(CSS.includes(`.${field} .hwp-unit-box { width: ${width}px; }`), field);
  }
  assert.doesNotMatch(CSS, /\.hwp-pg-(?:width|height|left|right|top|bottom|header|footer|gutter)-field \.hwp-unit-box \{[^}]*height:/);
  assert.match(CSS, /\.hwp-page-dialog \.custom-select,[\s\S]*?font-size: var\(--font-size-md\);/);
  assert.doesNotMatch(CSS, /\.hwp-page-dialog \.custom-select,[\s\S]*?height: 24px;/);
  assert.ok(CSS.includes(".hwp-pg-layout-column-field .hwp-unit-box { width: 123px; }"));
  assert.match(src, /fitValueWidth/);
});
