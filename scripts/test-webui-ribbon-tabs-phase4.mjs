import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule } from "./test-support/modules.mjs";
import { cssDeclarations } from "./test-support/css-declarations.mjs";
import { readText } from "./test-support/read-text.mjs";

// 4단계 나머지 리본 탭(C06·C28·C29)과 눈금자 후속(C15·C16).

const UI_DIR = new URL("../crates/consorsoffice-app/ui/", import.meta.url);
const readUi = (name) => readText(fileURLToPath(new URL(name, UI_DIR)));

async function openModule(module) {
  const harness = await createWorkspaceHarness({ search: `?module=${module}&win=w-phase4-${module.toLowerCase()}` });
  await flushAsyncTurns(10);
  return harness;
}

function ribbonButton(document, label) {
  return [...document.querySelectorAll("#eo-ribbon-tab-body button")].find((btn) => btn.getAttribute("aria-label") === label || btn.textContent.trim() === label) || null;
}

async function toggleCheck(input) {
  input.checked = !input.checked;
  input.dispatchEvent({ type: "change", target: input, bubbles: true });
  await flushAsyncTurns(6);
}

async function openTab(document, userClick, tab) {
  userClick(document.querySelector(`.eo-ribbon-tab[data-ribbon-tab="${tab}"]`));
  await flushAsyncTurns(6);
}

test("C06 DOC 삽입·레이아웃·참조·검토 탭에 명령 그룹이 재배치되고 기존 명령을 호출한다", async () => {
  const { document, userClick } = await openModule("DOC");
  await openTab(document, userClick, "insert");
  for (const label of ["새 페이지", "페이지 나누기", "표", "그림", "클립아트", "도형", "차트", "텍스트 상자", "단락의 첫 문자 장식", "날짜 및 시간", "워터마크", "링크", "책갈피", "머리글", "바닥글", "페이지 번호", "수식", "기호"]) {
    assert.ok(ribbonButton(document, label), `DOC 삽입: ${label}`);
  }
  let calls = 0;
  const chart = document.querySelector('.md-item[data-studio-menu-cmd="insert-chart"]');
  const orig = chart.click;
  chart.click = () => { calls += 1; };
  try {
    userClick(ribbonButton(document, "차트"));
    assert.equal(calls, 1, "차트 버튼이 기존 차트 명령을 호출한다");
  } finally {
    chart.click = orig;
  }
  await openTab(document, userClick, "layout");
  for (const label of ["여백", "용지 방향", "크기", "단", "텍스트 방향", "나누기", "줄 번호", "페이지 설정", "레이아웃 설정", "위치", "텍스트 줄 바꿈", "앞으로 가져오기", "뒤로 보내기", "맞춤", "그룹", "회전", "선택 창"]) {
    assert.ok(ribbonButton(document, label), `DOC 레이아웃: ${label}`);
  }
  assert.equal(ribbonButton(document, "단락…"), null, "DOC 레이아웃 탭에는 단락 단추가 없다");
  const layoutIcons = {
    "여백": "layout-margins", "용지 방향": "layout-orientation", "크기": "layout-size", "단": "layout-columns",
    "나누기": "layout-breaks", "페이지 설정": "layout-page-setup", "레이아웃 설정": "layout-settings",
    "위치": "layout-position", "텍스트 줄 바꿈": "layout-wrap",
    "앞으로 가져오기": "layout-forward", "뒤로 보내기": "layout-backward", "맞춤": "layout-align", "그룹": "layout-group",
    "회전": "layout-rotate", "선택 창": "layout-select-pane", "줄 번호": "layout-line-numbers",
  };
  const icons = document.defaultView.__CONSORSOFFICE_ICONS__.ICONS;
  const used = [];
  const layoutPaints = [];
  for (const [label, name] of Object.entries(layoutIcons)) {
    const btn = ribbonButton(document, label);
    const host = btn?.querySelector("[data-icon]");
    assert.equal(host?.dataset.icon, name, `DOC 레이아웃 ${label} 아이콘`);
    assert.ok(btn.querySelector("svg.eo-icon"), `DOC 레이아웃 ${label} draws an SVG`);
    if (name === "layout-orientation") {
      assert.equal(icons[name]?.layers?.length, 1, "layout-orientation is the single 24px source path");
      assert.match(icons[name].layers[0].d, /^M6\.75 4C6\.33579 4/);
    } else {
      assert.ok(icons[name]?.layers?.length >= 2, `${name} has reference colour layers`);
    }
    const paints = icons[name].layers.flatMap((layer) => [layer.fill, layer.stroke]).filter((paint) => paint && paint !== "none");
    assert.ok(paints.some((paint) => /^#[0-9a-fA-F]{6}$/.test(paint) || paint === "var(--ui-text)" || paint === "var(--ui-text-muted)"), `${name} uses a source palette colour or a theme text token`);
    layoutPaints.push(...paints);
    used.push(host.dataset.icon);
  }
  assert.ok(layoutPaints.some((paint) => /^#[0-9a-fA-F]{6}$/.test(paint)), "DOC 레이아웃 아이콘은 소스 강조색 레이어를 SVG 안에 둔다");
  assert.ok(layoutPaints.includes("#C43E1C") && layoutPaints.includes("#2B303A"), "슬라이드 계열 소스 강조색과 잉크가 있다");
  assert.equal(new Set(used).size, used.length, "DOC 레이아웃 명령마다 고유한 아이콘을 쓴다");
  await openTab(document, userClick, "reference");
  for (const label of ["목차", "목차 업데이트", "각주 표시", "미주 표시", "각주 삽입", "이전 각주", "다음 각주", "미주 삽입", "이전 미주", "다음 미주", "캡션 삽입"]) {
    assert.ok(ribbonButton(document, label), `DOC 참조: ${label}`);
  }
  await openTab(document, userClick, "review");
  for (const label of ["단어 수", "맞춤법 및 문법 검사", "번역", "새 메모", "삭제", "메모 표시", "변경 내용 추적", "변경 내용 표시", "적용", "취소", "이전", "다음"]) {
    assert.ok(ribbonButton(document, label), `DOC 검토: ${label}`);
  }
});

test("C28 SHEET 수식 탭은 함수 범주 12개를 함수 삽입 대화상자와 연결하고 계산 옵션을 제공한다", async () => {
  const { document, userClick, host } = await openModule("SHEET");
  await openTab(document, userClick, "formula");
  const labels = [...document.querySelectorAll(".eo-ribbon-fn-group .eo-ribbon-btn")].map((btn) => btn.getAttribute("aria-label"));
  assert.deepEqual(labels, ["자동 합계", "최근 항목", "재무", "논리", "텍스트", "날짜 및 시간", "찾기/참조 영역", "수학/삼각", "통계", "호환성", "공학", "정보"]);
  assert.ok(document.querySelector(".eo-ribbon-fn-group .eo-ribbon-btn .eo-icon"), "범주 아이콘은 선 SVG다");
  userClick(ribbonButton(document, "재무"));
  await flushAsyncTurns(4);
  assert.equal(document.getElementById("sheet-fn-dialog").open, true, "범주 버튼이 함수 삽입 대화상자를 연다");
  assert.equal(document.getElementById("sheet-fn-category").value, "financial");
  const fnButtons = [...document.querySelectorAll("#sheet-fn-list button[data-fn-name]")];
  assert.ok(fnButtons.some((b) => b.dataset.fnName === "PMT"));
  userClick(fnButtons.find((b) => b.dataset.fnName === "PMT"));
  userClick(document.getElementById("btn-sheet-fn-ok"));
  await flushAsyncTurns(4);
  assert.equal(document.getElementById("sheet-fn-dialog").open, false);
  assert.equal(document.getElementById("formula-input").value, "=PMT(");
  assert.equal(document.getElementById("status-command-feedback").textContent, "함수 삽입: PMT");
  userClick(ribbonButton(document, "계산 옵션"));
  await flushAsyncTurns(2);
  const calcMenu = document.getElementById("sheet-calc-options-menu");
  assert.ok(calcMenu && !calcMenu.hidden, "계산 옵션 메뉴가 열린다");
  assert.deepEqual([...calcMenu.querySelectorAll(".md-item")].map((o) => o.dataset.calcOption), ["auto", "autoNoTable", "manual"]);
  userClick(calcMenu.querySelector('[data-calc-option="manual"]'));
  await flushAsyncTurns(8);
  assert.equal(host.__CONSORSOFFICE_SHEET_CALC_OPTIONS__.mode(), "manual", "계산 옵션 메뉴가 수동 계산으로 바꾼다");
  assert.equal(document.querySelector('.md-item[data-sheet-act="calc-manual"]').getAttribute("aria-checked"), "true");
  const insertMenu = document.querySelector('[data-studio-menu-cmd="data-fn-browser"]');
  assert.ok(insertMenu, "함수 삽입 메뉴도 남아 있다");
});

test("C28·C06 SHEET 데이터 탭은 정렬·필터·유효성·그룹/하위 수준을 아이콘 큰 버튼으로 노출한다", async () => {
  const { document, userClick, host } = await openModule("SHEET");
  await openTab(document, userClick, "data");
  for (const label of ["기존 연결", "모두 새로 고침", "연결", "속성", "오름차순 정렬", "내림차순 정렬", "정렬", "필터", "지우기", "다시 적용", "데이터 유효성", "그룹", "그룹 해제", "하위 수준 표시", "하위 수준 숨기기"]) {
    assert.ok(ribbonButton(document, label), `SHEET 데이터: ${label}`);
  }
  const calls = [];
  const controller = host.__CONSORSOFFICE_SHEET_CONTROLLER__;
  assert.ok(controller, "시트 컨트롤러 노출");
  const orig = controller.runSheetStructure;
  controller.runSheetStructure = (act) => { calls.push(act); return Promise.resolve(true); };
  try {
    userClick(ribbonButton(document, "오름차순 정렬"));
    userClick(ribbonButton(document, "내림차순 정렬"));
    assert.deepEqual(calls, ["sort-quick-asc", "sort-quick-desc"], "정렬 버튼이 빠른 정렬을 실행한다");
  } finally {
    controller.runSheetStructure = orig;
  }
  let validationCalls = 0;
  const validation = document.querySelector('.md-item[data-studio-menu-cmd="data-validation"]');
  const origClick = validation.click;
  validation.click = () => { validationCalls += 1; };
  try {
    userClick(ribbonButton(document, "데이터 유효성"));
    assert.equal(validationCalls, 1, "데이터 유효성 버튼이 기존 명령을 호출한다");
  } finally {
    validation.click = origClick;
  }
});

test("C06 SHEET 삽입 탭은 차트 9종과 피벗·표·선택 영역 그림·그림·클립아트·도형·텍스트·링크·기호를 둔다", async () => {
  const { document, userClick, host } = await openModule("SHEET");
  await openTab(document, userClick, "insert");
  const chartButtons = [...document.querySelectorAll("#eo-ribbon-tab-body .eo-ribbon-btn")]
    .filter((btn) => String(btn.dataset.eoRibbonTarget || "").startsWith("eo-action:sheet-chart:"));
  assert.equal(chartButtons.length, 9);
  assert.deepEqual(chartButtons.map((tile) => tile.getAttribute("aria-label")), [
    "세로 막대형", "가로 막대형", "주식형", "표면형", "방사형", "꺾은선형", "영역형", "원형 또는 도넛형", "분산형 또는 거품형",
  ]);
  const calls = [];
  const controller = host.__CONSORSOFFICE_SHEET_CONTROLLER__;
  const orig = controller.openChartDialog;
  controller.openChartDialog = (id, type) => { calls.push([id, type]); };
  try {
    userClick(chartButtons[0]);
    assert.deepEqual(calls, [[null, "column"]]);
  } finally {
    controller.openChartDialog = orig;
  }
  for (const label of ["피벗 테이블", "표", "선택 영역 그림 삽입", "그림", "클립아트", "도형", "텍스트 상자", "링크", "기호"]) {
    assert.ok(ribbonButton(document, label), `SHEET 삽입: ${label}`);
  }
});

test("C29 SHEET 보기 탭은 보기 모드·확대와 체크박스를 상태바·설정과 공유한다", async () => {
  const { document, userClick, host } = await openModule("SHEET");
  await openTab(document, userClick, "view");
  for (const label of ["기본", "페이지 나누기 미리 보기", "읽기 모드", "발표 모드", "확대/축소", "100%", "선택 영역 확대/축소", "편안하게 화면보기", "틀 고정"]) {
    assert.ok(ribbonButton(document, label), `SHEET 보기: ${label}`);
  }
  for (const label of ["읽기 모드", "발표 모드", "편안하게 화면보기"]) assert.equal(ribbonButton(document, label).disabled, false, `${label}: 구현`);
  const grid = document.getElementById("sheet-grid");
  const gridlines = document.querySelector('#eo-ribbon-tab-body input[data-eo-ribbon-setting="sheet-gridlines"]');
  const formulaBar = document.querySelector('#eo-ribbon-tab-body input[data-eo-ribbon-setting="sheet-formula-bar"]');
  const headings = document.querySelector('#eo-ribbon-tab-body input[data-eo-ribbon-setting="sheet-headings"]');
  const axis = document.querySelector('#eo-ribbon-tab-body input[data-eo-ribbon-setting="sheet-axis"]');
  const zeros = document.querySelector('#eo-ribbon-tab-body input[data-eo-ribbon-setting="sheet-zeros"]');
  const breaks = document.querySelector('#eo-ribbon-tab-body input[data-eo-ribbon-setting="sheet-page-breaks"]');
  assert.equal(gridlines.checked, true);
  assert.equal(formulaBar.checked, true);
  assert.equal(headings.checked, true);
  assert.equal(axis.checked, true);
  assert.equal(zeros.checked, true);
  await toggleCheck(gridlines);
  assert.equal(grid.dataset.gridlines, "off");
  await toggleCheck(gridlines);
  assert.equal(grid.dataset.gridlines, "on");
  await toggleCheck(formulaBar);
  assert.equal(document.getElementById("sheet-formula-bar").hidden, true, "SHEET 보기 수식 입력줄이 입력줄을 숨긴다");
  assert.equal(document.querySelector('.md-item[data-sheet-act="view-formula-bar"]').getAttribute("aria-checked"), "false");
  await toggleCheck(formulaBar);
  assert.equal(document.getElementById("sheet-formula-bar").hidden, false);
  await toggleCheck(headings);
  assert.equal(grid.dataset.headings, "off");
  await toggleCheck(headings);
  await toggleCheck(axis);
  assert.equal(document.getElementById("pane-sheet").dataset.axisHighlight, "off");
  await toggleCheck(axis);
  await toggleCheck(breaks);
  assert.equal(document.getElementById("pane-sheet").dataset.pageBreakPreview, "on");
  await toggleCheck(breaks);
  assert.equal(document.getElementById("pane-sheet").dataset.pageBreakPreview, "");
  await toggleCheck(zeros);
  assert.equal(host.__CONSORSOFFICE_OFFICE_OPTIONS__.sheetShowZeros(), false);
  assert.ok(document.querySelector("#btn-sheet-view-normal").getAttribute("aria-pressed") === "true");
  const app = document.getElementById("app");
  userClick(ribbonButton(document, "읽기 모드"));
  assert.equal(app.dataset.sheetViewMode, "reading");
  userClick(ribbonButton(document, "읽기 모드"));
  assert.equal(app.dataset.sheetViewMode, undefined);
  userClick(ribbonButton(document, "발표 모드"));
  assert.equal(app.dataset.sheetViewMode, "present");
  userClick(ribbonButton(document, "발표 모드"));
  assert.equal(app.dataset.sheetViewMode, undefined);
  userClick(ribbonButton(document, "편안하게 화면보기"));
  assert.equal(app.dataset.sheetComfort, "on");
  userClick(ribbonButton(document, "편안하게 화면보기"));
  assert.equal(app.dataset.sheetComfort, undefined);
});

test("C29·C15 DOC 보기 탭과 눈금자 토글, 탭·단락 표시 체크박스가 있다", async () => {
  const { document, userClick, host } = await openModule("DOC");
  await openTab(document, userClick, "view");
  for (const label of ["인쇄 모양", "텍스트 재정렬", "여백없이 보기", "읽기 모드", "발표 모드", "확대/축소", "100%", "한 페이지", "두 페이지", "페이지 너비", "눈금자", "눈금선", "편안하게 화면보기"]) {
    assert.ok(ribbonButton(document, label), `DOC 보기: ${label}`);
  }
  for (const label of ["탭 문자", "공백", "단락 기호", "개체의 기준 위치"]) {
    assert.ok(document.querySelector(`#eo-ribbon-tab-body input[aria-label="${label}"]`), `DOC 보기 체크: ${label}`);
  }
  assert.equal(document.querySelector('#eo-ribbon-tab-body input[aria-label="눈금자"]'), null, "눈금자는 체크박스가 아니라 표시 그룹 단추다");
  const ruler = ribbonButton(document, "눈금자");
  const tabMarks = document.querySelector('#eo-ribbon-tab-body input[data-eo-ribbon-setting="doc-tab-marks"]');
  const paraMarks = document.querySelector('#eo-ribbon-tab-body input[data-eo-ribbon-setting="doc-para-marks"]');
  assert.equal(document.getElementById("app").dataset.docRuler, "hidden", "눈금자는 기본 숨김");
  assert.equal(ruler.getAttribute("aria-pressed"), "false");
  assert.equal(tabMarks.checked, false);
  assert.equal(paraMarks.checked, true);
  userClick(ruler);
  assert.equal(document.getElementById("app").dataset.docRuler, undefined);
  userClick(ruler);
  assert.equal(document.getElementById("app").dataset.docRuler, "hidden");
  await toggleCheck(tabMarks);
  assert.equal(host.__CONSORSOFFICE_DOC_OPTIONS__.tabMarks(), true);
  assert.equal(document.documentElement.dataset.eoShowTabMarks, "true");
  await toggleCheck(paraMarks);
  assert.equal(document.getElementById("doc-editor").dataset.showParaMarks, "false");
  await toggleCheck(paraMarks);
  assert.equal(document.getElementById("doc-editor").dataset.showParaMarks, "true");
  assert.ok(document.querySelector("#ruler-corner .ruler-tab-selector"), "눈금자 왼쪽 위 탭 선택 상자");
  const tokens = new Map(cssDeclarations(readUi("tokens.css")));
  assert.equal(tokens.get("--ruler-v-size"), "24px");
  assert.equal(tokens.get("--ruler-tab-width"), "17px");
  assert.equal(tokens.get("--ruler-tab-height"), "16px");
  assert.match(readUi("styles.css"), /\.ruler-tab-selector \{[^}]*width: var\(--ruler-tab-width\);[^}]*height: var\(--ruler-tab-height\);/);
});

test("C28 SLIDE 화면 전환·애니메이션 탭과 모두 적용·시작 입력이 동작한다", async () => {
  const { document, userClick, host } = await openModule("SLIDE");
  await openTab(document, userClick, "transition");
  const transitionTiles = [...document.querySelectorAll(".eo-ribbon-transition-gallery .eo-ribbon-gallery-tile")];
  assert.equal(transitionTiles.length, 52);
  assert.ok(ribbonButton(document, "미리보기"));
  userClick(document.getElementById("btn-add-slide"));
  await flushAsyncTurns(8);
  userClick(transitionTiles.find((t) => t.dataset.transition === "fade"));
  assert.equal(document.getElementById("slide-transition-select").value, "fade");
  const duration = document.getElementById("slide-ribbon-transition-duration");
  duration.value = "1.5";
  duration.dispatchEvent(new Event("change", { bubbles: true }));
  userClick(ribbonButton(document, "모두 적용"));
  await flushAsyncTurns(6);
  const canvas = host.__CONSORSOFFICE_SLIDE_CANVAS__;
  const deck = host.__CONSORSOFFICE_OFFICE_PRINT__.slideDeckState;
  assert.equal(deck.length, 2);
  assert.ok(deck.every((slide) => slide.transition === "fade" && slide.transitionMs === 1500), "모두 적용이 모든 슬라이드에 적용된다");
  await openTab(document, userClick, "animation");
  const tiles = [...document.querySelectorAll(".eo-ribbon-animation-gallery .eo-ribbon-gallery-tile")];
  assert.ok(tiles.length >= 8);
  assert.equal(tiles[0].dataset.effect, "none");
  for (const label of ["미리보기", "효과 옵션", "애니메이션 추가", "애니메이션 창"]) assert.ok(ribbonButton(document, label), label);
  canvas.addElement({ kind: "textbox", x: 40, y: 40, w: 200, h: 60, text: "테스트" });
  await flushAsyncTurns(4);
  userClick(tiles.find((t) => t.dataset.effect === "fade"));
  await flushAsyncTurns(4);
  assert.equal(canvas.currentSlide().anims.length, 1);
  const start = document.getElementById("slide-ribbon-anim-start");
  start.value = "afterPrevious";
  start.dispatchEvent(new Event("change", { bubbles: true }));
  const dur = document.getElementById("slide-ribbon-anim-duration");
  const delay = document.getElementById("slide-ribbon-anim-delay");
  dur.value = "1.25";
  dur.dispatchEvent(new Event("change", { bubbles: true }));
  delay.value = "0.5";
  delay.dispatchEvent(new Event("change", { bubbles: true }));
  await flushAsyncTurns(4);
  const last = canvas.currentSlide().anims.at(-1);
  assert.equal(last.start, "afterPrevious");
  assert.equal(last.durationMs, 1250);
  assert.equal(last.delayMs, 500);
  userClick(tiles.find((t) => t.dataset.effect === "none"));
  await flushAsyncTurns(4);
  assert.equal(canvas.currentSlide().anims.length, 0, "없음 타일이 애니메이션을 비운다");
});

test("C28 SLIDE 슬라이드 쇼 탭과 C29 SLIDE 보기 탭이 발표자 도구·숨기기·체크박스를 제공한다", async () => {
  const { document, userClick, host } = await openModule("SLIDE");
  await openTab(document, userClick, "slideshow");
  for (const label of ["처음부터", "현재 슬라이드부터", "발표자 도구", "현재 슬라이드 숨기기"]) {
    assert.ok(ribbonButton(document, label), `SLIDE 슬라이드 쇼: ${label}`);
  }
  const monitor = document.getElementById("slide-ribbon-monitor");
  assert.deepEqual([...monitor.querySelectorAll("option")].map((o) => o.textContent), ["자동", "주 모니터", "보조 모니터"]);
  const resolution = document.getElementById("slide-ribbon-resolution");
  assert.deepEqual([...resolution.querySelectorAll("option")].map((o) => o.textContent), ["현재 해상도 사용", "1920×1080", "1280×720", "1024×768"]);
  const skip = document.querySelector('#eo-ribbon-tab-body input[data-eo-ribbon-setting="slide-skip-back"]');
  assert.equal(skip.checked, false);
  await toggleCheck(skip);
  assert.equal(host.__CONSORSOFFICE_OFFICE_OPTIONS__.slideSkipTransitionOnBack(), true);
  assert.equal(host.__CONSORSOFFICE_OFFICE_OPTIONS__.getSlideOptions().skipTransitionOnBack, true);
  userClick(ribbonButton(document, "현재 슬라이드 숨기기"));
  await flushAsyncTurns(4);
  assert.equal(host.__CONSORSOFFICE_SLIDE_CANVAS__.currentSlide().hidden, true);
  await openTab(document, userClick, "view");
  for (const label of ["기본", "개요 모드", "여러 슬라이드", "읽기 모드", "확대/축소", "100%", "창에 맞춤", "슬라이드 마스터", "유인물 마스터", "슬라이드 노트 마스터", "슬라이드 노트"]) {
    assert.ok(ribbonButton(document, label), `SLIDE 보기: ${label}`);
  }
  const ruler = document.querySelector('#eo-ribbon-tab-body input[data-eo-ribbon-setting="slide-ruler"]');
  const grid = document.querySelector('#eo-ribbon-tab-body input[data-eo-ribbon-setting="slide-grid"]');
  const smart = document.querySelector('#eo-ribbon-tab-body input[data-eo-ribbon-setting="slide-smart"]');
  assert.equal(ruler.checked, true, "SLIDE 눈금자는 기본 표시");
  assert.equal(grid.checked, false);
  assert.equal(smart.checked, true);
  await toggleCheck(ruler);
  assert.equal(document.getElementById("slide-ruler-h").hidden, true);
  assert.equal(ruler.checked, false);
  await toggleCheck(ruler);
  assert.equal(document.getElementById("slide-ruler-h").hidden, false);
  await toggleCheck(smart);
  assert.equal(host.__CONSORSOFFICE_SLIDE_CANVAS__.isSnapEnabled(), false);
  const notes = document.querySelector(".slide-notes-box");
  assert.equal(notes.hidden, true, "노트 상자는 기본 숨김");
  userClick(ribbonButton(document, "슬라이드 노트"));
  assert.equal(notes.hidden, false, "보기 탭 단추로 노트 상자를 켠다");
  userClick(ribbonButton(document, "슬라이드 노트"));
  assert.equal(notes.hidden, true);
});

test("C16 SLIDE 눈금자는 스테이지 바깥 20/25pt이며 기본 표시·0 중심이고 DOC 눈금자 세로 폭은 24pt다", async () => {
  const tokens = new Map(cssDeclarations(readUi("tokens.css")));
  assert.equal(tokens.get("--slide-ruler-h-height"), "20px");
  assert.equal(tokens.get("--slide-ruler-v-width"), "25px");
  const { document, userClick } = await openModule("SLIDE");
  const hRuler = document.getElementById("slide-ruler-h");
  const vRuler = document.getElementById("slide-ruler-v");
  const stage = document.getElementById("slide-stage-box");
  assert.ok(hRuler && vRuler);
  assert.equal(hRuler.hidden, false);
  assert.equal(vRuler.hidden, false);
  assert.equal(stage.contains(hRuler), false);
  assert.equal(stage.contains(vRuler), false);
  assert.ok(hRuler.querySelector("canvas") && vRuler.querySelector("canvas"));
  assert.equal(hRuler.closest(".slide-main-col") !== null, true, "가로 눈금자는 작업 영역 여백에 있다");
  assert.equal(vRuler.closest(".slide-stage-frame") !== null, true, "세로 눈금자는 스테이지 옆에 있다");
  const guides = readUi("slide-guides.js");
  assert.match(guides, /const state = \{ ruler: true, grid: false \};/);
  assert.match(guides, /const centrePx = lengthLimit \/ 2;/);
  assert.match(cssDeclarations(readUi("styles.css")).length ? readUi("shell.css") : "", /\.slide-ruler-h \{[^}]*height: var\(--slide-ruler-h-height\);/);
  assert.match(readUi("shell.css"), /\.slide-ruler-v \{[^}]*width: var\(--slide-ruler-v-width\);/);
  userClick(document.querySelector('.eo-ribbon-tab[data-ribbon-tab="home"]'));
});
