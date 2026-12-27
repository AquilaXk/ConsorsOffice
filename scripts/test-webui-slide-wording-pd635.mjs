import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { readText } from "./test-support/read-text.mjs";

// PD-635: the tracked repository files hold no official Korean help wording for the five slide strings left from PD-408:
// the 40 warp names (`아치: 위로` etc.) and 15 WordArt style names, the rehearsal question
// `새 슬라이드 시간을 저장하시겠습니까?`, `유인물: 슬라이드 N개`, and `다음을 클릭할 때 효과 시작`.
// The current wording stays; these tests pin it and the parity notes that record the missing evidence.

const UI = (name) => fileURLToPath(new URL("../crates/consorsoffice-app/ui/" + name, import.meta.url));
const ROOT = new URL("../", import.meta.url);
const read = (rel) => readText(fileURLToPath(new URL(rel, ROOT)));

function load(...parts) {
  const env = {};
  for (const part of parts) loadUiModule(UI(part), env);
  return env;
}

const WARP_LABELS = {
  textPlain: "변환 없음", textStop: "정지", textTriangle: "삼각형", textTriangleInverted: "역삼각형", textChevron: "갈매기형 수장",
  textChevronInverted: "역갈매기형 수장", textRingInside: "링: 안쪽", textRingOutside: "링: 바깥쪽", textArchUp: "아치: 위로",
  textArchDown: "아치: 아래로", textCircle: "원", textButton: "단추", textArchUpPour: "아치 위로: 채우기", textArchDownPour: "아치 아래로: 채우기",
  textCirclePour: "원: 채우기", textButtonPour: "단추: 채우기", textCurveUp: "곡선: 위로", textCurveDown: "곡선: 아래로",
  textCanUp: "원통: 위로", textCanDown: "원통: 아래로", textWave1: "물결 1", textWave2: "물결 2", textDoubleWave1: "이중 물결 1",
  textWave4: "물결 4", textInflate: "부풀리기", textDeflate: "수축", textInflateBottom: "아래쪽 부풀리기", textDeflateBottom: "아래쪽 수축",
  textInflateTop: "위쪽 부풀리기", textDeflateTop: "위쪽 수축", textDeflateInflate: "수축 후 부풀리기",
  textDeflateInflateDeflate: "수축 부풀리기 수축", textFadeRight: "오른쪽으로 페이드", textFadeLeft: "왼쪽으로 페이드",
  textFadeUp: "위로 페이드", textFadeDown: "아래로 페이드", textSlantUp: "위로 기울이기", textSlantDown: "아래로 기울이기",
  textCascadeUp: "위로 계단", textCascadeDown: "아래로 계단",
};

const STYLE_NAMES = [
  "채우기: 검정, 텍스트 색 1, 그림자",
  "채우기: 파랑, 강조 색 1, 그림자",
  "채우기: 주황, 강조 색 2, 윤곽선: 강조 색 2",
  "채우기: 흰색, 윤곽선: 강조 색 1, 그림자",
  "채우기: 금색, 강조 색 4, 부드러운 입체 효과",
  "그라데이션 채우기: 회색",
  "그라데이션 채우기: 파랑, 강조 색 1, 반사",
  "채우기: 금색, 강조 색 4, 윤곽선: 강조 색 4, 그림자",
  "채우기: 흰색, 윤곽선: 파랑, 네온: 파랑",
  "그라데이션 채우기: 회색, 입체 효과",
  "채우기: 검정, 윤곽선: 흰색, 그림자",
  "채우기: 검정, 윤곽선: 흰색, 파랑 그림자",
  "채우기: 파랑, 강조 색 1, 윤곽선: 흰색, 그림자",
  "채우기: 흰색, 윤곽선: 주황, 강조 색 2, 그림자",
  "채우기: 회색, 내부 그림자",
];

const HANDOUT_LABELS = {
  handout1: "유인물: 슬라이드 1개",
  handout2: "유인물: 슬라이드 2개",
  handout3: "유인물: 슬라이드 3개",
  handout4: "유인물: 슬라이드 4개",
  handout6: "유인물: 슬라이드 6개",
  handout9: "유인물: 슬라이드 9개",
};

test("the 40 warp names and 15 WordArt style names stay as they are without official Korean help evidence", () => {
  const env = load("slide-fx.js", "slide-textwarp-data.js", "slide-textwarp.js", "slide-wordart.js");
  const art = env.__CONSORSOFFICE_SLIDE_WORDART__;
  assert.deepEqual({ ...art.WARP_LABELS }, WARP_LABELS);
  assert.deepEqual(art.STYLES.map((style) => style.name), STYLE_NAMES);
});

test("the handout layout names match across the module, the web menu and the native menu", () => {
  const env = load("slide-handout.js");
  const layouts = env.__CONSORSOFFICE_SLIDE_HANDOUT__.LAYOUTS.filter((layout) => Object.hasOwn(HANDOUT_LABELS, layout.id));
  assert.deepEqual(Object.fromEntries(layouts.map((layout) => [layout.id, layout.label])), HANDOUT_LABELS);

  const html = read("crates/consorsoffice-app/ui/index.html");
  const native = read("crates/consorsoffice-desktop/src/native_menu/items_slide.rs");
  for (const [id, label] of Object.entries(HANDOUT_LABELS)) {
    const count = id.slice("handout".length);
    assert.match(html, new RegExp(`data-slide-act="print-layout:${id}"[^>]*><span class="md-label">${label}</span>`), id);
    assert.ok(native.includes(`slm!("slide:print-handout${count}", "${label}")`), id);
  }
});

test("the rehearsal dialog keeps its current question and buttons", () => {
  const html = read("crates/consorsoffice-app/ui/index.html");
  assert.match(html, /<dialog id="slide-rehearse-dialog"[^>]*>/);
  assert.match(html, /<span id="slide-rehearse-title">예행 연습<\/span>/);
  assert.match(html, /<p id="slide-rehearse-message"[^>]*><\/p>/);
  assert.match(html, /<button id="btn-slide-rehearse-yes"[^>]*>예<\/button>/);
  assert.match(html, /<button id="btn-slide-rehearse-no"[^>]*>아니요<\/button>/);
  const source = read("crates/consorsoffice-app/ui/slide-rehearse.js");
  assert.ok(source.includes('kit.note("slide-rehearse-message", `슬라이드 쇼 총 시간은 ${clock(sum)}입니다. 새 슬라이드 시간을 저장하시겠습니까?`);'));
});

test("the animation trigger keeps its current option wording", () => {
  const source = read("crates/consorsoffice-app/ui/slide-anim.js");
  assert.ok(source.includes('{ id: "", label: "슬라이드의 클릭 순서에 따라" }'));
  assert.ok(source.includes('label: "다음을 클릭할 때 효과 시작: " + targetLabel(e.id)'));
  const html = read("crates/consorsoffice-app/ui/index.html");
  assert.match(html, /<label class="dialog-label" for="slide-anim-trigger">트리거<\/label><select id="slide-anim-trigger"/);
});

test("the parity table records the missing evidence instead of leaving these rows as TODO", () => {
  const parity = read("docs/parity/slide.md");
  const rows = parity.split("\n").filter((line) => line.startsWith("| "));
  const rowOf = (prefix) => rows.find((line) => line.startsWith(prefix));
  const checks = [
    ["| 파일 | 인쇄(인쇄 모양", "근거 없음(PD-635)"],
    ["| 삽입 ▸ 텍스트 | WordArt |", "근거 없음(PD-635)"],
    ["| 애니메이션 ▸ 타이밍 | 시작(", "검색 근거 없음(PD-635)"],
    ["| 슬라이드 쇼 ▸ 설정 | 예행 연습 |", "근거 없음(PD-635)"],
  ];
  for (const [prefix, note] of checks) {
    const row = rowOf(prefix);
    assert.ok(row, `missing parity row: ${prefix}`);
    assert.ok(row.includes(note), `${prefix}: ${note}`);
    assert.doesNotMatch(row, /TODO/, prefix);
  }
});
