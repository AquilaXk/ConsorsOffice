import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule } from "./test-support/modules.mjs";
import { readText } from "./test-support/read-text.mjs";

// PD-643: slide wording audited against tracked Korean evidence (docs/parity/slide.md, PD-382/440/443/519).
// Items without confirmed Korean wording keep their current text and are pinned here so a later edit does not invent names.

const ROOT = new URL("../", import.meta.url);
const read = (rel) => readText(fileURLToPath(new URL(rel, ROOT)));

const EXPECTED_TRANSITIONS = {
  none: "없음", dissolve: "자르기", fade: "밝기 변화", push: "밀어내기", wipe: "닦아내기", split: "나누기", zoom: "나타내기",
  blinds: "실선 무늬", shape: "도형", pull: "당기기", cover: "덮기", newsflash: "깜빡이기", flip: "넘어지기", gallery: "늘어뜨리기", doors: "커튼",
  randomBar: "무작위 선", checker: "체커보드", comb: "빗", clock: "시계", wedge: "쐐기", cube: "상자", rotate: "회전",
  window: "창", vortex: "소용돌이", ripple: "물결", honeycomb: "벌집", flash: "밝기 변화",
  cut: "자르기(즉시)", random: "임의", reveal: "표시", switch: "스위치", ferris: "대관람차", conveyor: "컨베이어",
  pan: "팬", orbit: "궤도", glitter: "반짝이", shred: "파쇄", flythrough: "통과하기", warp: "왜곡", wheelReverse: "반시계 바퀴",
  fallOver: "쓰러지기", drape: "휘장", curtains: "커튼(입체)", wind: "바람", prestige: "고급", fracture: "파열",
  crush: "구겨짐", peelOff: "벗겨내기", pageCurl: "페이지 컬", airplane: "비행기", origami: "종이접기", morph: "모핑",
};
const GALLERY_LABELS = Object.values(EXPECTED_TRANSITIONS);
const LAYOUT_LABELS = ["제목 슬라이드", "제목 및 내용", "구역 머리글", "콘텐츠 2개", "비교", "제목만", "빈 화면", "캡션 있는 콘텐츠", "캡션 있는 그림"];
const START_LABELS = ["클릭할 때", "이전 효과와 함께", "이전 효과 다음에"];
const SPACING_LABELS = ["매우 좁게", "좁게", "표준", "넓게", "매우 넓게", "기타 간격…"];

async function openSlide() {
  const h = await createWorkspaceHarness({ search: "?module=SLIDE&win=w-slide-pd643" });
  await flushAsyncTurns(10);
  switchModule(h.document, "SLIDE");
  await flushAsyncTurns(6);
  return h;
}

const label = (root, selector) => root.querySelector(selector)?.querySelector(".md-label")?.textContent;
const optionTexts = (select) => [...select.querySelectorAll("option")].map((o) => o.textContent);

test("object delete, thumbnail move, layout and rotation keep their current wording", async () => {
  const h = await openSlide();
  const doc = h.document;
  assert.equal(label(doc, '#menu-bar [data-slide-act="delete-element"]'), "개체 삭제");
  assert.equal(label(doc, '#slide-context-menu [data-slide-action="up"]'), "위로 이동");
  assert.equal(label(doc, '#slide-context-menu [data-slide-action="down"]'), "아래로 이동");
  assert.equal(doc.getElementById("btn-slide-move-up").getAttribute("aria-label"), "슬라이드 위로 이동");
  assert.equal(doc.getElementById("btn-slide-move-down").getAttribute("aria-label"), "슬라이드 아래로 이동");
  assert.match(doc.getElementById("btn-slide-move-up").getAttribute("title"), /^위로 이동/);
  assert.match(doc.getElementById("btn-slide-move-down").getAttribute("title"), /^아래로 이동/);

  assert.deepEqual(optionTexts(doc.getElementById("slide-layout-select")), LAYOUT_LABELS);
  const codec = h.host.__CONSORSOFFICE_SLIDE_CANVAS_CODEC__;
  assert.deepEqual(Object.values(codec.LAYOUT_LABELS), LAYOUT_LABELS);

  assert.equal(label(doc, '#menu-bar [data-slide-act="rotate-right"]'), "오른쪽으로 90° 회전");
  assert.equal(label(doc, '#menu-bar [data-slide-act="rotate-left"]'), "왼쪽으로 90° 회전");
  assert.doesNotMatch(label(doc, '#menu-bar [data-slide-act="rotate-right"]'), /90도/);
});

test("transition gallery uses the 15 reference names and the dialog, ribbon and canvas agree", async () => {
  const h = await openSlide();
  const doc = h.document;
  const codec = h.host.__CONSORSOFFICE_SLIDE_CANVAS_CODEC__;
  assert.deepEqual({ ...codec.TRANSITION_LABELS }, EXPECTED_TRANSITIONS);
  assert.deepEqual(optionTexts(doc.getElementById("slide-transition-select")), GALLERY_LABELS);
  assert.deepEqual(optionTexts(doc.getElementById("slide-trans-effect")), GALLERY_LABELS);

  h.userClick(doc.querySelector('.eo-ribbon-tab[data-ribbon-tab="transition"]'));
  await flushAsyncTurns(6);
  const tiles = [...doc.querySelectorAll(".eo-ribbon-transition-gallery .eo-ribbon-gallery-tile")];
  assert.deepEqual(tiles.map((tile) => tile.querySelector(".eo-ribbon-gallery-caption").textContent), GALLERY_LABELS);
  assert.deepEqual(tiles.map((tile) => tile.dataset.transition), Object.keys(codec.TRANSITION_LABELS));
});

test("animation start keeps the three official Korean names in the dialog and the ribbon", async () => {
  const h = await openSlide();
  const doc = h.document;
  const dialogStart = doc.getElementById("slide-anim-start");
  assert.deepEqual(optionTexts(dialogStart), START_LABELS);
  assert.deepEqual([...dialogStart.querySelectorAll("option")].map((o) => o.value), ["onClick", "withPrevious", "afterPrevious"]);

  h.userClick(doc.querySelector('.eo-ribbon-tab[data-ribbon-tab="animation"]'));
  await flushAsyncTurns(6);
  const ribbonStart = doc.getElementById("slide-ribbon-anim-start");
  assert.ok(ribbonStart, "the animation ribbon has its start select");
  assert.deepEqual(optionTexts(ribbonStart), START_LABELS);
  assert.deepEqual([...ribbonStart.querySelectorAll("option")].map((o) => o.value), ["onClick", "withPrevious", "afterPrevious"]);
});

test("font size keeps 크게·작게 and character spacing pins its names and point values", async () => {
  const h = await openSlide();
  const doc = h.document;
  assert.equal(label(doc, '#menu-bar [data-slide-act="font-grow"]'), "글꼴 크기 크게");
  assert.equal(label(doc, '#menu-bar [data-slide-act="font-shrink"]'), "글꼴 크기 작게");
  assert.equal(doc.getElementById("btn-slide-size-up").getAttribute("title"), "글꼴 크기 크게");
  assert.equal(doc.getElementById("btn-slide-size-down").getAttribute("title"), "글꼴 크기 작게");
  assert.equal(doc.getElementById("btn-slide-size-up").getAttribute("aria-label"), "글꼴 크기 크게");
  assert.equal(doc.getElementById("btn-slide-size-down").getAttribute("aria-label"), "글꼴 크기 작게");
  assert.match(label(doc, '#menu-bar [data-slide-act="font-grow"]') ?? "", /크게/);
  assert.doesNotMatch(label(doc, '#menu-bar [data-slide-act="font-grow"]') ?? "", /늘리기/);

  assert.deepEqual([...doc.querySelectorAll('#menu-bar [data-slide-act^="char-spacing"] .md-label')].map((el) => el.textContent), SPACING_LABELS);
  const steps = h.host.__CONSORSOFFICE_SLIDE_FONT_STEPS__;
  assert.deepEqual({ ...steps.SPACING_PRESETS }, { "very-tight": -300, tight: -150, normal: 0, loose: 300, "very-loose": 600 });
  assert.deepEqual(
    Object.fromEntries(Object.entries(steps.SPACING_PRESETS).map(([name, cpt]) => [name, cpt / 100])),
    { "very-tight": -3, tight: -1.5, normal: 0, loose: 3, "very-loose": 6 },
  );

  const canvas = h.host.__CONSORSOFFICE_SLIDE_CANVAS__;
  canvas.addElement({ kind: "textbox", x: 40, y: 40, w: 300, h: 60, text: "가나다라", fontSizePt: 18 });
  canvas.selectElement(canvas.getElements()[0].id);
  h.userClick(doc.querySelector('#menu-bar [data-slide-act="char-spacing-dialog"]'));
  await flushAsyncTurns(4);
  assert.equal(doc.getElementById("slide-spacing-dialog").open, true);
  assert.deepEqual(optionTexts(doc.getElementById("slide-spacing-kind")), ["표준", "넓게", "좁게"]);
  assert.equal(doc.getElementById("slide-spacing-value").getAttribute("min"), "0.1");
  assert.equal(doc.getElementById("slide-spacing-value").getAttribute("max"), "1584");
});

test("the parity table records the audit results without stale PD-382 placeholders", () => {
  const slide = read("docs/parity/slide.md");
  assert.ok(slide.includes("공식 근거 없음, PD-443·PD-643"));
  assert.ok(slide.includes("근거 없음. 현재 이름과 값(-3·-1.5·0·3·6pt)"));
  assert.ok(slide.includes("기존 15종은 PD-519 참조 화면 라벨"));
  assert.ok(!slide.includes("TODO(PD-382)"));
  assert.match(slide, /\| 애니메이션 ▸ 타이밍 \| 시작\(클릭할 때·이전 효과와 함께·이전 효과 다음에\) \| 클릭할 때·이전 효과와 함께·이전 효과 다음에 \| 같음 \|/);
});

test("the native slide menu keeps the same confirmed and unverified wording", () => {
  const native = read("crates/consorsoffice-desktop/src/native_menu/items_slide.rs");
  for (const line of [
    'sl!("slide:delete-element", "개체 삭제", "delete-element")',
    'slm!("slide:layout-two-column", "콘텐츠 2개")',
    'sl!("slide:rotate-right", "오른쪽으로 90° 회전", "rotate-right")',
    'sl!("slide:rotate-left", "왼쪽으로 90° 회전", "rotate-left")',
    'sl!("slide:font-grow", "글꼴 크기 크게", "font-grow")',
    'sl!("slide:font-shrink", "글꼴 크기 작게", "font-shrink")',
    'slm!("slide:char-spacing-very-tight", "매우 좁게")',
    'slm!("slide:char-spacing-tight", "좁게")',
    'slm!("slide:char-spacing-normal", "표준")',
    'slm!("slide:char-spacing-loose", "넓게")',
    'slm!("slide:char-spacing-very-loose", "매우 넓게")',
  ]) {
    assert.ok(native.includes(line), line);
  }
  assert.match(native, /sl!\(\s*"slide:char-spacing-dialog",\s*"기타 간격…",\s*"char-spacing-dialog"\s*\)/);
});
