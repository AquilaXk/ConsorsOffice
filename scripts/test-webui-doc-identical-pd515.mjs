import test from "node:test";
import assert from "node:assert/strict";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";
import { createRunHarness, p, rangeOf, textNodeOf } from "./test-support/doc-run-harness.mjs";

// PD-515 DOC 참조 1:1 동일화: 레이아웃 설정·위치 프리셋·클립아트·리본 상태·펜 탭·검토 탭·눈금자 기본 숨김.

const openDoc = async (win, html) => {
  const h = await createWorkspaceHarness({ search: `?module=DOC&win=${win}` });
  await flushAsyncTurns(10);
  if (html !== undefined) {
    const editor = h.document.getElementById("doc-editor");
    editor.innerHTML = html;
    editor.dispatchEvent({ type: "input", target: editor });
    await flushAsyncTurns(6);
  }
  return h;
};
const openTab = async (h, tab) => {
  h.userClick(h.document.querySelector(`.eo-ribbon-tab[data-ribbon-tab="${tab}"]`));
  await flushAsyncTurns(8);
};
const ribbon = (document, label) => [...document.querySelectorAll("#eo-ribbon-tab-body .eo-ribbon-btn")]
  .find((btn) => btn.getAttribute("aria-label") === label) || null;
const labels = (document) => [...document.querySelectorAll("#eo-ribbon-tab-body .eo-ribbon-btn")].map((btn) => btn.getAttribute("aria-label"));

test("DOC 삽입 탭: 클립아트·단락의 첫 문자 장식·날짜 및 시간 라벨과 순서·그룹", async () => {
  const h = await openDoc("w-identical-insert", "<p></p>");
  await openTab(h, "insert");
  assert.deepEqual(labels(h.document), [
    "새 페이지", "페이지 나누기", "표", "그림", "클립아트", "도형", "차트",
    "링크", "책갈피", "머리글", "바닥글", "페이지 번호",
    "텍스트 상자", "단락의 첫 문자 장식", "날짜 및 시간", "수식", "기호", "워터마크",
  ]);
  assert.equal(ribbon(h.document, "클립아트").dataset.icon ?? ribbon(h.document, "클립아트").querySelector("[data-icon]").dataset.icon, "clipart");
  assert.equal(ribbon(h.document, "단락의 첫 문자 장식").disabled, true, "빈 문단에서는 단락 첫 문자 장식이 비활성");
  assert.equal(ribbon(h.document, "표").querySelector(".eo-ribbon-btn-caret") !== null, true);
  assert.equal(ribbon(h.document, "클립아트").querySelector(".eo-ribbon-btn-caret"), null);
  const equation = ribbon(h.document, "수식");
  assert.equal(equation.dataset.eoRibbonMenu, "doc.equation-gallery", "수식 caret opens the merged gallery");
  assert.equal(equation.getAttribute("aria-haspopup"), "menu");
  assert.equal(equation.getAttribute("aria-expanded"), "false");
  h.userClick(equation.querySelector(".eo-ribbon-btn-caret"));
  await flushAsyncTurns(4);
  assert.equal(h.document.getElementById("doc-math-gallery").hidden, false);
  assert.equal(ribbon(h.document, "수식").getAttribute("aria-expanded"), "true");
  h.userClick(ribbon(h.document, "수식").querySelector(".eo-ribbon-btn-caret"));
  await flushAsyncTurns(4);
  assert.equal(h.document.getElementById("doc-math-gallery").hidden, true);
  assert.equal(ribbon(h.document, "수식").getAttribute("aria-expanded"), "false");
});

test("DOC 삽입 탭: 초기 빈 문서에서도 단락의 첫 문자 장식이 비활성이고 문단 텍스트에 따라 바뀐다", async () => {
  const h = await openDoc("w-identical-insert-initial");
  const editor = h.document.getElementById("doc-editor");
  assert.ok(editor.querySelector("#hwp-manuscript-preview"), "숨김 원고지 안내 문단이 있는 초기 문서");
  await openTab(h, "insert");
  const dropCap = () => ribbon(h.document, "단락의 첫 문자 장식");
  assert.equal(dropCap().disabled, true, "초기 빈 문서에서 비활성");
  assert.equal(dropCap().getAttribute("aria-disabled"), "true");
  const p = editor.querySelector("p:not(#hwp-manuscript-preview)");
  p.textContent = "본문";
  editor.dispatchEvent({ type: "input", target: editor });
  await flushAsyncTurns(8);
  assert.equal(dropCap().disabled, false, "본문 문단에 텍스트가 생기면 활성");
  p.textContent = "";
  editor.dispatchEvent({ type: "input", target: editor });
  await flushAsyncTurns(8);
  assert.equal(dropCap().disabled, true, "텍스트를 지우면 다시 비활성");
});

test("DOC 클립아트 갤러리: 24종 벡터를 보여 주고 고르면 문서에 삽입한다", async () => {
  const h = await openDoc("w-identical-clipart", "<p>본문</p>");
  await openTab(h, "insert");
  h.userClick(ribbon(h.document, "클립아트"));
  await flushAsyncTurns(6);
  const dialog = h.document.getElementById("doc-clipart-dialog");
  assert.equal(dialog.open, true);
  assert.equal(dialog.querySelector(".dialog-title span").textContent, "클립아트");
  const tiles = [...dialog.querySelectorAll("#doc-clipart-grid button[data-clipart-id]")];
  assert.equal(tiles.length, 24);
  assert.ok(tiles.every((tile) => tile.querySelector("svg.eo-clipart-svg path")));
  assert.ok(new Set(tiles.map((tile) => tile.querySelector("svg").dataset.clipartId)).size === 24, "24종 고유");
  h.userClick(tiles[0]);
  await flushAsyncTurns(6);
  assert.equal(dialog.open, false);
  const fig = h.document.querySelector("#doc-editor figure.eo-doc-clipart");
  assert.ok(fig, "클립아트가 문서에 삽입된다");
  assert.equal(fig.dataset.eoClipart, tiles[0].dataset.clipartId);
  assert.ok(fig.querySelector("svg path"));
  assert.equal(h.document.getElementById("status-command-feedback").textContent, "클립아트 삽입 완료: 별");
});

test("DOC 레이아웃 탭: 위치·레이아웃 설정·앞으로 가져오기/뒤로 보내기 라벨, 줄 번호 그룹 이동, 비활성 조건", async () => {
  const h = await openDoc("w-identical-layout", "<p>본문</p>");
  await openTab(h, "layout");
  const expected = [
    "여백", "용지 방향", "크기", "단", "텍스트 방향", "나누기", "줄 번호", "페이지 설정", "레이아웃 설정",
    "위치", "텍스트 줄 바꿈", "앞으로 가져오기", "뒤로 보내기", "맞춤", "그룹", "회전", "선택 창",
  ];
  assert.deepEqual(labels(h.document), expected);
  assert.equal(ribbon(h.document, "단락…"), null);
  for (const label of ["위치", "텍스트 줄 바꿈", "앞으로 가져오기", "뒤로 보내기", "그룹", "회전"]) {
    assert.equal(ribbon(h.document, label).disabled, true, `${label}: 개체 미선택 비활성`);
  }
  for (const label of ["맞춤", "선택 창"]) assert.equal(ribbon(h.document, label).disabled, false, `${label}: 활성`);
  const groups = [...h.document.querySelectorAll("#eo-ribbon-tab-body .eo-ribbon-tab-group")];
  assert.equal(groups.length, 2);
  assert.deepEqual([...groups[0].querySelectorAll(".eo-ribbon-btn")].map((b) => b.getAttribute("aria-label")), expected.slice(0, 9));
  assert.equal(groups[0].querySelector('[data-eo-ribbon-command="줄 번호"]') !== null, true);
  assert.equal(ribbon(h.document, "레이아웃 설정").querySelector("[data-icon]").dataset.icon, "layout-settings");
  assert.equal(ribbon(h.document, "위치").querySelector("[data-icon]").dataset.icon, "layout-position");
});

test("DOC 레이아웃 설정 대화상자: 여백·방향·단·줄 번호·텍스트 방향을 문서에 적용한다", async () => {
  const h = await openDoc("w-identical-layout-dialog", "<p>본문</p>");
  await openTab(h, "layout");
  h.userClick(ribbon(h.document, "레이아웃 설정"));
  await flushAsyncTurns(4);
  const dialog = h.document.getElementById("doc-layout-settings-dialog");
  assert.equal(dialog.open, true);
  assert.equal(dialog.querySelector(".dialog-title span").textContent, "레이아웃 설정");
  const field = (id) => h.document.getElementById(id);
  field("doc-ls-orientation").value = "landscape";
  field("doc-ls-orientation").dispatchEvent(new Event("change", { bubbles: true }));
  field("doc-ls-left").value = "20";
  field("doc-ls-columns").value = "2";
  field("doc-ls-columns").dispatchEvent(new Event("change", { bubbles: true }));
  field("doc-ls-line-numbers").value = "continuous";
  field("doc-ls-line-numbers").dispatchEvent(new Event("change", { bubbles: true }));
  field("doc-ls-text-direction").value = "rtl";
  field("doc-ls-text-direction").dispatchEvent(new Event("change", { bubbles: true }));
  h.userClick(h.document.getElementById("btn-doc-layout-settings-ok"));
  await flushAsyncTurns(12);
  assert.equal(dialog.open, false);
  const editor = h.document.getElementById("doc-editor");
  const setup = h.host.__CONSORSOFFICE_DOC_PAGE_SETUP_CORE__.parse(editor.dataset.eoPage);
  assert.ok(setup.width > setup.height, "가로 방향");
  assert.equal(Math.round(h.host.__CONSORSOFFICE_DOC_PAGE_SETUP_CORE__.twipsToMm(setup.left)), 20);
  assert.equal(editor.style.columnCount, "2");
  assert.equal(h.host.__CONSORSOFFICE_SAVE_DOC_META__.readWordMeta(editor.dataset.eoWordMeta).lineNumbers?.restart, "continuous");
  assert.equal(editor.querySelector("p").getAttribute("dir"), "rtl");
  assert.equal(h.document.getElementById("status-command-feedback").textContent, "레이아웃 설정 적용");
});

test("DOC 위치 프리셋: 개체를 선택해야 활성화되고 고른 위치로 개체를 옮긴다", async () => {
  const h = await createRunHarness([p("본문")]);
  await flushAsyncTurns(8);
  h.userClick(h.document.querySelector('.eo-ribbon-tab[data-ribbon-tab="layout"]'));
  await flushAsyncTurns(6);
  const btn = ribbon(h.document, "위치");
  assert.equal(btn.disabled, true);
  const editor = h.editor;
  const box = h.document.createElement("div");
  box.className = "eo-textbox";
  box.setAttribute("contenteditable", "true");
  box.dataset.eoTbWrap = "square";
  box.style.width = "120px";
  box.style.height = "60px";
  box.appendChild(h.document.createElement("p"));
  editor.appendChild(box);
  h.userClick(box);
  await flushAsyncTurns(8);
  assert.equal(btn.disabled, false, "개체 선택 뒤 위치 활성");
  h.userClick(btn);
  await flushAsyncTurns(4);
  const menu = h.document.getElementById("doc-position-menu");
  assert.equal(menu.hidden, false);
  assert.deepEqual([...menu.querySelectorAll(".md-item .md-label")].map((el) => el.textContent), [
    "텍스트 줄 안", "페이지 왼쪽 위", "페이지 가운데 위", "페이지 오른쪽 위",
    "페이지 왼쪽 가운데", "페이지 가운데", "페이지 오른쪽 가운데",
    "페이지 왼쪽 아래", "페이지 가운데 아래", "페이지 오른쪽 아래",
  ]);
  h.userClick(menu.querySelector(".md-item[data-pos='page-right-bottom']"));
  await flushAsyncTurns(8);
  assert.equal(menu.hidden, true);
  assert.equal(box.dataset.eoPosPreset, "page-right-bottom");
  assert.ok(Number.parseFloat(box.style.marginLeft) > 0 && Number.parseFloat(box.style.marginTop) > 0, "오른쪽 아래로 이동");
  assert.equal(h.document.getElementById("status-command-feedback").textContent, "위치: 페이지 오른쪽 아래");
});

test("DOC 참조·검토 탭: 화면 문구·비활성·변경 내용 표시 콤보와 검토 도구", async () => {
  const h = await openDoc("w-identical-review", "<p>본문</p>");
  await openTab(h, "reference");
  assert.deepEqual(labels(h.document), [
    "목차", "목차 업데이트", "각주 표시", "미주 표시", "각주 삽입", "이전 각주", "다음 각주",
    "미주 삽입", "이전 미주", "다음 미주", "캡션 삽입",
  ]);
  assert.equal(ribbon(h.document, "목차 업데이트").disabled, true);
  assert.equal(ribbon(h.document, "이전 각주").disabled, true);
  await openTab(h, "review");
  assert.ok(labels(h.document).includes("맞춤법 및 문법 검사"));
  assert.ok(labels(h.document).includes("번역"));
  assert.ok(labels(h.document).includes("변경 내용 추적"));
  assert.ok(labels(h.document).includes("변경 내용 표시"));
  assert.ok(labels(h.document).includes("적용"));
  assert.ok(labels(h.document).includes("취소"));
  assert.ok(h.document.getElementById("doc-ribbon-markup-mode"), "변경 내용 표시 콤보");
  assert.equal(h.document.getElementById("doc-ribbon-markup-mode").value, "simple");
  h.userClick(ribbon(h.document, "변경 내용 표시"));
  await flushAsyncTurns(4);
  const markupMenu = h.document.getElementById("doc-markup-menu");
  assert.equal(markupMenu.hidden, false, "변경 내용 표시 메뉴");
  h.userClick([...markupMenu.querySelectorAll(".md-item")].find((b) => b.textContent === "원본"));
  await flushAsyncTurns(6);
  assert.equal(markupMenu.hidden, true);
  assert.equal(h.document.getElementById("doc-ribbon-markup-mode").value, "original");
  assert.equal(h.document.getElementById("doc-editor").dataset.eoMarkupMode, "original");
  h.userClick(ribbon(h.document, "맞춤법 및 문법 검사"));
  await flushAsyncTurns(4);
  assert.equal(h.document.getElementById("doc-proof-dialog").open, true);
  h.userClick(h.document.querySelector("#btn-doc-proof-apply"));
  await flushAsyncTurns(4);
  h.userClick(ribbon(h.document, "번역"));
  await flushAsyncTurns(4);
  assert.equal(h.document.getElementById("doc-translate-dialog").open, true);
  h.document.getElementById("doc-translate-source").value = "안녕하세요";
  h.document.getElementById("doc-translate-source").dispatchEvent(new Event("input", { bubbles: true }));
  assert.equal(h.document.getElementById("doc-translate-result").value, "Hello");
  h.document.getElementById("doc-translate-dialog").close();
});

test("DOC 보기 탭: 눈금자 기본 숨김·버튼 토글, 체크박스 4종 순서", async () => {
  const h = await openDoc("w-identical-view", "<p>본문</p>");
  assert.equal(h.document.getElementById("app").dataset.docRuler, "hidden", "눈금자 기본 숨김");
  assert.equal(h.document.getElementById("btn-doc-status-ruler").getAttribute("aria-pressed"), "false");
  await openTab(h, "view");
  assert.deepEqual([...h.document.querySelectorAll("#eo-ribbon-tab-body input[data-eo-ribbon-setting]")].map((i) => i.getAttribute("aria-label")), [
    "탭 문자", "공백", "단락 기호", "개체의 기준 위치",
  ]);
  const ruler = ribbon(h.document, "눈금자");
  assert.ok(ruler);
  assert.equal(ruler.getAttribute("aria-pressed"), "false");
  h.userClick(ruler);
  await flushAsyncTurns(4);
  assert.equal(h.document.getElementById("app").dataset.docRuler, undefined);
  assert.equal(ribbon(h.document, "눈금자").getAttribute("aria-pressed"), "true");
  assert.equal(h.document.getElementById("btn-doc-status-ruler").getAttribute("aria-pressed"), "true");
});

test("DOC AI 도구 탭: 남아 있는 번역 기능은 로컬 번역 대화상자로 동작한다", async () => {
  const h = await openDoc("w-identical-ai", "<p>안녕하세요</p>");
  await openTab(h, "ai");
  assert.deepEqual(labels(h.document), ["번역"]);
  h.userClick(ribbon(h.document, "번역"));
  await flushAsyncTurns(6);
  assert.equal(h.document.getElementById("doc-translate-dialog").open, true);
});

test("DOC 펜 탭: 도구 선택·필기·지우개·모두 지우기·색·두께·잉크 표시·올가미", async () => {
  const h = await openDoc("w-identical-pen", "<p>본문</p>");
  await openTab(h, "pen");
  assert.deepEqual(labels(h.document), [
    "형광펜", "펜", "자펜", "지우개", "모두 지우기", "색", "두께", "잉크 표시", "올가미",
  ]);
  assert.equal(ribbon(h.document, "모두 지우기").disabled, true);
  h.userClick(ribbon(h.document, "펜"));
  await flushAsyncTurns(4);
  const api = h.host.__CONSORSOFFICE_DOC_PEN__;
  assert.equal(api.state.tool, "felt");
  const metric = h.document.getElementById("doc-ink-layer");
  assert.ok(metric, "잉크 레이어");
  const path = api.addStroke([[4, 6], [24, 26], [44, 36]], "felt");
  assert.ok(path && path.dataset.eoInkId);
  assert.equal(path.getAttribute("stroke-width"), "2");
  await flushAsyncTurns(4);
  assert.equal(ribbon(h.document, "모두 지우기").disabled, false, "잉크가 생기면 모두 지우기 활성");
  h.userClick(ribbon(h.document, "색"));
  await flushAsyncTurns(4);
  const colorMenu = h.document.getElementById("doc-pen-color-menu");
  assert.equal(colorMenu.hidden, false);
  h.userClick([...colorMenu.querySelectorAll(".md-item")].find((b) => b.textContent === "파랑"));
  await flushAsyncTurns(4);
  assert.equal(api.state.color, "#357bff");
  h.userClick(ribbon(h.document, "두께"));
  await flushAsyncTurns(4);
  const widthMenu = h.document.getElementById("doc-pen-width-menu");
  h.userClick([...widthMenu.querySelectorAll(".md-item")].find((b) => b.dataset.value === "8"));
  await flushAsyncTurns(4);
  assert.equal(api.state.width, 8);
  const second = api.addStroke([[10, 10], [20, 20]], "highlighter");
  assert.equal(second.getAttribute("stroke-width"), "24");
  assert.equal(second.getAttribute("opacity"), "0.45");
  h.userClick(ribbon(h.document, "잉크 표시"));
  await flushAsyncTurns(4);
  assert.equal(api.state.visible, false);
  assert.equal(h.document.getElementById("doc-ink-layer").style.display, "none");
  h.userClick(ribbon(h.document, "잉크 표시"));
  h.userClick(ribbon(h.document, "모두 지우기"));
  await flushAsyncTurns(4);
  assert.equal(h.document.querySelectorAll("#doc-ink-layer [data-eo-ink-id]").length, 0);
  assert.equal(ribbon(h.document, "모두 지우기").disabled, true);
  h.userClick(ribbon(h.document, "올가미"));
  await flushAsyncTurns(4);
  assert.equal(api.state.tool, "lasso");
});
