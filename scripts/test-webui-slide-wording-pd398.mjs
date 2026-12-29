import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { readText } from "./test-support/read-text.mjs";

// PD-398 / PD-638: slide transition names. The visible 15 follow the reference UI labels recorded in PD-519;
// the file-only randomBar label and the effect option axis labels (세로·가로) have no official Korean evidence
// in tracked files, so they stay as they are and are recorded as unverified in the parity table.

const REPO = new URL("../", import.meta.url);
const read = (rel) => readText(fileURLToPath(new URL(rel, REPO)));
const SLIDE_SEARCH = "?module=SLIDE&win=w-slide-wording-pd398";

const GALLERY_LABELS = [
  "없음", "자르기", "밝기 변화", "밀어내기", "닦아내기", "나누기", "나타내기", "실선 무늬",
  "도형", "당기기", "덮기", "깜빡이기", "넘어지기", "늘어뜨리기", "커튼",
  "무작위 선", "체커보드", "빗", "시계", "쐐기", "상자", "회전", "창", "소용돌이", "물결", "벌집", "밝기 변화",
  "자르기(즉시)", "임의", "표시", "스위치", "대관람차", "컨베이어", "팬", "궤도", "반짝이", "파쇄",
  "통과하기", "왜곡", "반시계 바퀴", "쓰러지기", "휘장", "커튼(입체)", "바람", "고급", "파열", "구겨짐",
  "벗겨내기", "페이지 컬", "비행기", "종이접기", "모핑",
];
const EXTRA_LABELS = {
  randomBar: "무작위 선", checker: "체커보드", comb: "빗", clock: "시계", wedge: "쐐기",
  cube: "상자", rotate: "회전", window: "창", vortex: "소용돌이", ripple: "물결",
  honeycomb: "벌집", flash: "밝기 변화",
};

async function openSlide() {
  const h = await createWorkspaceHarness({ search: SLIDE_SEARCH });
  await flushAsyncTurns(10);
  return h;
}

test("the transition gallery, ribbon combo and dialog use the 15 reference labels without the old guessed names", async () => {
  const h = await openSlide();
  const { document, userClick, host } = h;
  const codec = host.__CONSORSOFFICE_SLIDE_CANVAS_CODEC__;
  const select = document.getElementById("slide-transition-select");
  const dialogSelect = document.getElementById("slide-trans-effect");
  const labelsOf = (el) => [...el.querySelectorAll("option")].map((option) => option.textContent.trim());

  assert.deepEqual(labelsOf(select), GALLERY_LABELS);
  assert.deepEqual(labelsOf(dialogSelect), GALLERY_LABELS);
  for (const value of Object.keys(EXTRA_LABELS)) {
    assert.equal(typeof codec.TRANSITION_LABELS[value], "string", `${value} keeps a status label`);
  }
  assert.deepEqual(
    Object.fromEntries(Object.keys(EXTRA_LABELS).map((value) => [value, codec.TRANSITION_LABELS[value]])),
    EXTRA_LABELS,
  );
  assert.equal(codec.TRANSITION_LABELS.randomBar, "무작위 선", "the file-only random bar label stays and is recorded as unverified");
  assert.ok(!Object.values(codec.TRANSITION_LABELS).includes("벗기기"));
  assert.ok(!Object.values(codec.TRANSITION_LABELS).includes("확대/축소"));

  userClick(document.querySelector('.eo-ribbon-tab[data-ribbon-tab="transition"]'));
  await flushAsyncTurns(6);
  const tiles = [...document.querySelectorAll(".eo-ribbon-transition-gallery .eo-ribbon-gallery-tile")];
  assert.deepEqual(tiles.map((tile) => tile.getAttribute("aria-label")), GALLERY_LABELS);
});

test("the transition effect options keep the current direction and axis labels and the dialog labels them 효과 옵션", async () => {
  const h = await openSlide();
  const { document } = h;
  const textsOf = (id) => [...document.getElementById(id).querySelectorAll("option")].map((option) => option.textContent.trim());
  assert.equal(document.querySelector('label[for="slide-trans-dir"]').textContent.trim(), "효과 옵션");
  assert.deepEqual(textsOf("slide-trans-dir"), ["오른쪽에서", "왼쪽에서", "아래에서", "위에서"]);
  assert.equal(document.getElementById("slide-trans-axis").getAttribute("aria-label"), "효과 옵션");
  assert.deepEqual(textsOf("slide-trans-axis"), ["세로", "가로"]);
  const axis = document.getElementById("slide-trans-axis");
  assert.deepEqual([...axis.querySelectorAll("option")].map((option) => option.value), ["left", "top"]);
});

test("the parity table and policy record the current transition labels and the unverified names", () => {
  const slideDoc = read("docs/parity/slide.md");
  const rows = slideDoc.split(/\r?\n/).filter((line) => line.startsWith("| 전환 ▸ 슬라이드 전환 |"));
  const gallery = rows.find((line) => line.includes("| 갤러리("));
  const options = rows.find((line) => line.includes("| 효과 옵션(방향) |"));
  assert.ok(gallery, "the transition gallery row exists");
  assert.ok(options, "the transition effect option row exists");
  const cells = (line) => line.trim().slice(1, -1).split("|").map((cell) => cell.trim());
  const [, , galleryOurs, , , galleryMemo] = cells(gallery);
  const [, , optionsOurs, , , optionsMemo] = cells(options);
  for (const name of GALLERY_LABELS) assert.ok(galleryOurs.includes(name), `our gallery labels include ${name}`);
  for (const name of Object.values(EXTRA_LABELS)) assert.ok(galleryOurs.includes(name), `our gallery labels include ${name}`);
  assert.equal(galleryOurs.includes("벗기기"), false, "the old guessed name is not recorded as our label");
  assert.equal(galleryMemo.includes("TODO(PD-398)"), false, "the name TODO is closed");
  assert.match(galleryMemo, /근거 없음.*PD-638/);
  assert.ok(galleryMemo.includes("PD-519"), "the reference UI label record is cited");
  assert.equal(optionsOurs, "효과 옵션", "the option row uses the actual dialog label");
  assert.ok(optionsMemo.includes("오른쪽에서"));
  assert.ok(optionsMemo.includes("가로·세로"));
  assert.match(optionsMemo, /근거 없음/);
  assert.equal(optionsMemo.includes("TODO"), false, "the option TODO is closed");

  const decisions = read("docs/policy-decisions.md");
  assert.match(decisions, /^## PD-638: /m);
  assert.ok(decisions.includes("`무작위 선`"), "the unverified random bar label is recorded");
  assert.ok(decisions.includes("`세로`·`가로`"), "the unverified axis labels are recorded");
});
