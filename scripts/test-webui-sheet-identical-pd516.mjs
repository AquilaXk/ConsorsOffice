import test from "node:test";
import assert from "node:assert/strict";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";

// PD-516 SHEET 참조 1:1 동일화: 홈·삽입·레이아웃·수식·데이터·검토·보기·펜·AI 도구 탭, 레이아웃 맞춤·계산 옵션·
// 보기 모드·로컬 번역·데이터 연결·클립아트·셀 서식 대화상자·상황 메뉴·비활성 상태.

const openSheet = async (win) => {
  const h = await createWorkspaceHarness({ search: `?module=SHEET&win=${win}` });
  await flushAsyncTurns(12);
  return h;
};
const openTab = async (h, tab) => {
  h.userClick(h.document.querySelector(`.eo-ribbon-tab[data-ribbon-tab="${tab}"]`));
  await flushAsyncTurns(8);
};
const ribbon = (document, label) => [...document.querySelectorAll("#eo-ribbon-tab-body .eo-ribbon-btn")]
  .find((btn) => btn.getAttribute("aria-label") === label) || null;
const labels = (document) => [...document.querySelectorAll("#eo-ribbon-tab-body .eo-ribbon-btn")].map((btn) => btn.getAttribute("aria-label"));
const menus = (document, selector) => [...document.querySelectorAll(selector)];

test("SHEET 홈: 참조 그룹과 아이콘, 클립보드 화살표·비활성 한자 단추를 둔다", async () => {
  const h = await openSheet("w-sheet-identical-home");
  const d = h.document;
  const clip = d.querySelector("#icon-toolbar .eo-home-clipboard");
  assert.ok(clip, "공통 클립보드 그룹");
  assert.ok(clip.querySelector('[data-studio-cmd="clip-copy"] .eo-ribbon-caret'), "복사 드롭다운 화살표");
  assert.ok(clip.querySelector('[data-sheet-act="format-painter"] .eo-ribbon-caret'), "서식복사 드롭다운 화살표");
  for (const id of [
    "btn-sheet-home-bold", "btn-sheet-home-italic", "btn-sheet-home-underline", "btn-sheet-home-strike",
    "btn-sheet-home-sub", "btn-sheet-home-sup", "btn-sheet-home-clear-format", "btn-sheet-home-border",
    "btn-sheet-home-merge", "btn-sheet-home-cf", "btn-sheet-home-autosum", "btn-sheet-home-sort",
    "btn-sheet-home-flash-fill", "btn-sheet-home-filter",
  ]) assert.ok(d.getElementById(id), id);
  assert.equal(d.getElementById("btn-sheet-home-hanja").disabled, true, "빈 셀에서 한자 변환 비활성");
  assert.deepEqual(
    [...d.querySelectorAll("#icon-toolbar .eo-home-sheet-cells .eo-home-btn-label")].map((n) => n.textContent),
    ["삽입", "삭제", "서식"],
  );
  const align = d.querySelector("#icon-toolbar .eo-home-sheet-align");
  assert.ok(align, "맞춤 2행 그룹");
  assert.ok(align.querySelectorAll(".eo-home-group-row").length === 2);
  assert.equal(d.querySelectorAll("#icon-toolbar .eo-home-sheet-numfmt .eo-home-sheet-icon-btn").length, 5);
  assert.equal(d.getElementById("app").dataset.eoRibbonTab, "home");
});

test("SHEET 삽입 탭: 표·차트 9종·링크·텍스트·기호 순서와 9종 차트 아이콘", async () => {
  const h = await openSheet("w-sheet-identical-insert");
  await openTab(h, "insert");
  const d = h.document;
  assert.deepEqual(labels(d), [
    "피벗 테이블", "표", "선택 영역 그림 삽입", "그림", "클립아트", "도형",
    "세로 막대형", "가로 막대형", "주식형", "표면형", "방사형", "꺾은선형", "영역형", "원형 또는 도넛형", "분산형 또는 거품형",
    "링크", "텍스트 상자", "기호",
  ]);
  assert.deepEqual([...d.querySelectorAll("#eo-ribbon-tab-body > .eo-ribbon-tab-group")].map((g) => g.getAttribute("aria-label")), ["표", "차트", "링크", "텍스트", "기호"]);
  const chartIcons = [...d.querySelectorAll('#eo-ribbon-tab-body .eo-ribbon-btn[data-eo-ribbon-target^="eo-action:sheet-chart:"] [data-icon]')].map((n) => n.dataset.icon);
  assert.deepEqual(chartIcons, ["sheet-chart-column", "sheet-chart-bar", "sheet-chart-stock", "sheet-chart-surface", "sheet-chart-radar", "sheet-chart-line", "sheet-chart-area", "sheet-chart-pie", "sheet-chart-scatter"]);
});

test("SHEET 클립아트 갤러리: 24종 클린룸 벡터와 취소를 보여 준다", async () => {
  const h = await openSheet("w-sheet-identical-clipart");
  await openTab(h, "insert");
  h.userClick(ribbon(h.document, "클립아트"));
  await flushAsyncTurns(6);
  const dialog = h.document.getElementById("sheet-clipart-dialog");
  assert.equal(dialog.open, true);
  assert.equal(dialog.querySelector(".dialog-title span").textContent, "클립아트");
  const tiles = [...dialog.querySelectorAll("#sheet-clipart-grid button[data-clipart-id]")];
  assert.equal(tiles.length, 24, "24종 클립아트");
  assert.ok(tiles.every((tile) => tile.querySelector("svg.eo-clipart-svg path")), "각 타일에 SVG path");
  assert.equal(new Set(tiles.map((tile) => tile.dataset.clipartId)).size, 24, "24종 고유");
  h.userClick(dialog.querySelector('[data-dialog-close]'));
  await flushAsyncTurns(4);
  assert.equal(dialog.open, false);
});

test("SHEET 레이아웃 탭: 페이지 설정 6종·맞춤·표시 체크 2종·정렬 그룹 순서와 초기 비활성", async () => {
  const h = await openSheet("w-sheet-identical-layout");
  await openTab(h, "layout");
  const d = h.document;
  assert.deepEqual([...d.querySelectorAll("#eo-ribbon-tab-body > .eo-ribbon-tab-group")].map((g) => g.getAttribute("aria-label")), ["페이지 설정", "페이지 맞춤", "표시", "정렬"]);
  assert.deepEqual(labels(d), [
    "여백", "용지 방향", "크기", "인쇄 영역", "페이지 순서", "페이지 설정",
    "앞으로 가져오기", "뒤로 보내기", "맞춤", "그룹", "회전", "선택 창",
  ]);
  for (const label of ["앞으로 가져오기", "뒤로 보내기", "맞춤", "그룹", "회전"]) {
    assert.equal(ribbon(d, label).disabled, true, `${label}: 개체 미선택 비활성`);
  }
  assert.equal(ribbon(d, "선택 창").disabled, false);
  assert.equal(d.querySelector("#sheet-layout-fit-width") !== null, true, "페이지 너비 콤보");
  assert.equal(d.querySelector("#sheet-layout-fit-height") !== null, true, "페이지 높이 콤보");
  assert.equal(d.querySelector("#sheet-layout-scale") !== null, true, "배율 입력");
  assert.deepEqual([...d.querySelectorAll('#eo-ribbon-tab-body input[data-eo-ribbon-setting^="sheet-"]')].map((i) => i.getAttribute("aria-label")), ["눈금선", "머리글"]);
  for (const label of ["여백", "용지 방향", "크기", "인쇄 영역", "페이지 순서", "페이지 설정", "앞으로 가져오기", "뒤로 보내기", "맞춤", "그룹", "회전"]) {
    assert.ok(ribbon(d, label).querySelector(".eo-ribbon-btn-caret"), `${label} 드롭다운 화살표`);
  }
});

test("SHEET 레이아웃 맞춤·페이지 순서: 너비·높이·배율을 page.scale에 적용하고 순서를 전환한다", async () => {
  const h = await openSheet("w-sheet-identical-scale");
  await openTab(h, "layout");
  const d = h.document;
  const layout = h.host.__CONSORSOFFICE_SHEET_LAYOUT__;
  const fitW = d.getElementById("sheet-layout-fit-width");
  const fitH = d.getElementById("sheet-layout-fit-height");
  const scale = d.getElementById("sheet-layout-scale");
  fitW.value = "1";
  fitW.dispatchEvent(new Event("change", { bubbles: true }));
  await flushAsyncTurns(10);
  assert.deepEqual(layout.pageOf("Sheet1")?.scale, { fitWidth: 1, fitHeight: 0 }, "너비 1페이지 맞춤");
  fitH.value = "2";
  fitH.dispatchEvent(new Event("change", { bubbles: true }));
  await flushAsyncTurns(10);
  assert.deepEqual(layout.pageOf("Sheet1")?.scale, { fitWidth: 1, fitHeight: 2 }, "높이 2페이지 맞춤");
  scale.value = "80";
  scale.dispatchEvent(new Event("change", { bubbles: true }));
  await flushAsyncTurns(10);
  assert.deepEqual(layout.pageOf("Sheet1")?.scale, { percent: 80 }, "배율 80%");
  fitW.value = "0";
  fitH.value = "0";
  fitW.dispatchEvent(new Event("change", { bubbles: true }));
  await flushAsyncTurns(10);
  assert.equal(layout.pageOf("Sheet1")?.scale, undefined, "둘 다 자동이면 기본 배율");
  h.userClick(ribbon(d, "페이지 순서"));
  await flushAsyncTurns(4);
  assert.equal(d.getElementById("app").dataset.sheetPageOrder, "overThenDown");
  assert.equal(d.getElementById("status-command-feedback").textContent, "페이지 순서: 오른쪽 먼저");
  h.userClick(ribbon(d, "페이지 순서"));
  await flushAsyncTurns(4);
  assert.equal(d.getElementById("app").dataset.sheetPageOrder, "downThenOver");
});

test("SHEET 수식 탭: 함수 범주 12종·계산 옵션 메뉴·지금 계산·시트 계산", async () => {
  const h = await openSheet("w-sheet-identical-formula");
  await openTab(h, "formula");
  const d = h.document;
  assert.deepEqual(
    [...d.querySelectorAll(".eo-ribbon-fn-group .eo-ribbon-btn")].map((btn) => btn.getAttribute("aria-label")),
    ["자동 합계", "최근 항목", "재무", "논리", "텍스트", "날짜 및 시간", "찾기/참조 영역", "수학/삼각", "통계", "호환성", "공학", "정보"],
  );
  assert.equal(d.querySelector(".eo-ribbon-fn-group .eo-ribbon-btn [data-icon]").dataset.icon, "sheet-autosum");
  for (const label of ["계산 옵션", "지금 계산", "시트 계산"]) assert.ok(ribbon(d, label), label);
  h.userClick(ribbon(d, "계산 옵션"));
  await flushAsyncTurns(4);
  const menu = d.getElementById("sheet-calc-options-menu");
  assert.equal(menu.hidden, false);
  assert.deepEqual([...menu.querySelectorAll(".md-label")].map((n) => n.textContent), ["자동", "데이터 테이블을 제외한 자동", "수동"]);
  h.userClick(menu.querySelector('[data-calc-option="manual"]'));
  await flushAsyncTurns(8);
  assert.equal(h.host.__CONSORSOFFICE_SHEET_CALC_OPTIONS__.mode(), "manual");
});

test("SHEET 데이터 탭: 연결 4종·정렬/필터·유효성·윤곽과 초기 비활성(필터·윤곽)", async () => {
  const h = await openSheet("w-sheet-identical-data");
  await openTab(h, "data");
  const d = h.document;
  assert.deepEqual(labels(d), [
    "기존 연결", "모두 새로 고침", "연결", "속성",
    "오름차순 정렬", "내림차순 정렬", "정렬", "필터", "지우기", "다시 적용",
    "데이터 유효성",
    "그룹", "그룹 해제", "하위 수준 표시", "하위 수준 숨기기",
  ]);
  assert.equal(ribbon(d, "속성").disabled, true, "속성은 참조처럼 비활성");
  for (const label of ["기존 연결", "모두 새로 고침", "연결"]) assert.equal(ribbon(d, label).disabled, false, `${label} 활성`);
  for (const label of ["지우기", "다시 적용", "하위 수준 표시", "하위 수준 숨기기"]) assert.equal(ribbon(d, label).disabled, true, `${label}: 초기 비활성`);
  h.userClick(ribbon(d, "기존 연결"));
  await flushAsyncTurns(4);
  const listDialog = d.getElementById("sheet-data-connections-dialog");
  assert.equal(listDialog.open, true);
  assert.equal(listDialog.querySelector("#sheet-data-connections-list").textContent, "연결 없음");
  h.userClick(listDialog.querySelector(".dialog-footer .dialog-btn"));
  await flushAsyncTurns(4);
  h.userClick(ribbon(d, "연결"));
  await flushAsyncTurns(4);
  const newDialog = d.getElementById("sheet-data-connection-dialog");
  assert.equal(newDialog.open, true);
  assert.equal(newDialog.querySelector(".dialog-title span").textContent, "연결");
  h.userClick(newDialog.querySelector("[data-dialog-close]"));
  await flushAsyncTurns(4);
  h.userClick(ribbon(d, "모두 새로 고침"));
  await flushAsyncTurns(4);
  assert.equal(d.getElementById("status-command-feedback").textContent, "모두 새로 고침: 연결 없음");
});

test("SHEET 검토 탭: 번역·메모 4종·메모 표시 2종·보호 3종과 초기 비활성", async () => {
  const h = await openSheet("w-sheet-identical-review");
  await openTab(h, "review");
  const d = h.document;
  assert.deepEqual(labels(d), [
    "번역", "새 메모", "삭제", "이전", "다음", "메모 표시/숨기기", "메모 모두 표시",
    "시트 보호", "통합 문서 보호", "범위 편집 허용",
  ]);
  for (const label of ["삭제", "이전", "다음", "메모 표시/숨기기"]) assert.equal(ribbon(d, label).disabled, true, `${label}: 메모 없음 비활성`);
  for (const label of ["번역", "새 메모", "메모 모두 표시", "시트 보호", "통합 문서 보호", "범위 편집 허용"]) {
    assert.equal(ribbon(d, label).disabled, false, `${label} 활성`);
  }
  assert.equal(ribbon(d, "통합 문서 통계"), null, "참조에 없는 통합 문서 통계는 검토 탭에서 뺀다");
  h.userClick(ribbon(d, "번역"));
  await flushAsyncTurns(4);
  const dialog = d.getElementById("sheet-translate-dialog");
  assert.equal(dialog.open, true);
  assert.equal(dialog.querySelector(".dialog-title span").textContent, "번역");
  d.getElementById("sheet-translate-source").value = "안녕하세요";
  d.getElementById("sheet-translate-source").dispatchEvent(new Event("input", { bubbles: true }));
  assert.equal(d.getElementById("sheet-translate-result").value, "Hello");
  h.userClick(d.querySelector("#sheet-translate-dialog #btn-sheet-translate-apply"));
  await flushAsyncTurns(4);
  assert.equal(dialog.open, false);
});

test("SHEET 보기 탭: 읽기·발표·편안하게 화면보기 토글, 체크 6종 두 열, 틀 고정", async () => {
  const h = await openSheet("w-sheet-identical-view");
  await openTab(h, "view");
  const d = h.document;
  assert.deepEqual(labels(d), [
    "기본", "페이지 나누기 미리 보기", "읽기 모드", "발표 모드",
    "확대/축소", "100%", "선택 영역 확대/축소", "편안하게 화면보기", "틀 고정",
    "새 창", "모두 정렬", "나누기", "나란히 보기", "동시 스크롤", "창 위치 다시 정렬", "창 전환",
  ]);
  const app = d.getElementById("app");
  h.userClick(ribbon(d, "읽기 모드"));
  await flushAsyncTurns(4);
  assert.equal(app.dataset.sheetViewMode, "reading");
  h.userClick(ribbon(d, "읽기 모드"));
  await flushAsyncTurns(4);
  assert.equal(app.dataset.sheetViewMode, undefined);
  h.userClick(ribbon(d, "발표 모드"));
  await flushAsyncTurns(4);
  assert.equal(app.dataset.sheetViewMode, "present");
  h.userClick(ribbon(d, "발표 모드"));
  await flushAsyncTurns(4);
  h.userClick(ribbon(d, "편안하게 화면보기"));
  await flushAsyncTurns(4);
  assert.equal(app.dataset.sheetComfort, "on");
  assert.equal(ribbon(d, "편안하게 화면보기").getAttribute("aria-pressed"), "true");
  h.userClick(ribbon(d, "편안하게 화면보기"));
  await flushAsyncTurns(4);
  assert.equal(app.dataset.sheetComfort, undefined);
  assert.deepEqual(
    [...d.querySelectorAll('#eo-ribbon-tab-body input[data-eo-ribbon-setting^="sheet-"]')].map((i) => i.getAttribute("aria-label")),
    ["눈금선", "수식 입력줄", "머리글", "선택 셀 행/열 표시", "페이지 나누기", "0 값이 있는 셀에 0 표시"],
  );
});

test("SHEET 펜 탭: 잉크 레이어·도구·색·두께·표시·올가미·모두 지우기", async () => {
  const h = await openSheet("w-sheet-identical-pen");
  await openTab(h, "pen");
  const d = h.document;
  assert.deepEqual(labels(d), ["형광펜", "펜", "자펜", "지우개", "모두 지우기", "색", "두께", "잉크 표시", "올가미"]);
  assert.equal(ribbon(d, "모두 지우기").disabled, true);
  h.userClick(ribbon(d, "펜"));
  await flushAsyncTurns(4);
  const api = h.host.__CONSORSOFFICE_SHEET_PEN__;
  assert.equal(api.state.tool, "felt");
  const layer = d.getElementById("sheet-ink-layer");
  assert.ok(layer, "시트 잉크 레이어");
  const path = api.addStroke([[4, 6], [24, 26], [44, 36]], "felt");
  assert.ok(path && path.dataset.eoInkId);
  await flushAsyncTurns(4);
  assert.equal(ribbon(d, "모두 지우기").disabled, false, "잉크가 생기면 모두 지우기 활성");
  h.userClick(ribbon(d, "색"));
  await flushAsyncTurns(4);
  const colorMenu = d.getElementById("sheet-pen-color-menu");
  assert.equal(colorMenu.hidden, false);
  h.userClick([...colorMenu.querySelectorAll(".md-item")].find((b) => b.textContent === "파랑"));
  await flushAsyncTurns(4);
  assert.equal(api.state.color, "#357bff");
  h.userClick(ribbon(d, "두께"));
  await flushAsyncTurns(4);
  const widthMenu = d.getElementById("sheet-pen-width-menu");
  h.userClick([...widthMenu.querySelectorAll(".md-item")].find((b) => b.dataset.value === "8"));
  await flushAsyncTurns(4);
  assert.equal(api.state.width, 8);
  const second = api.addStroke([[10, 10], [20, 20]], "highlighter");
  assert.equal(second.getAttribute("stroke-width"), "24");
  assert.equal(second.getAttribute("opacity"), "0.45");
  h.userClick(ribbon(d, "잉크 표시"));
  await flushAsyncTurns(4);
  assert.equal(api.state.visible, false);
  assert.equal(layer.style.display, "none");
  h.userClick(ribbon(d, "잉크 표시"));
  h.userClick(ribbon(d, "모두 지우기"));
  await flushAsyncTurns(4);
  assert.equal(d.querySelectorAll("#sheet-ink-layer [data-eo-ink-id]").length, 0);
  assert.equal(ribbon(d, "모두 지우기").disabled, true);
  h.userClick(ribbon(d, "올가미"));
  await flushAsyncTurns(4);
  assert.equal(api.state.tool, "lasso");
});

test("SHEET AI 도구 탭: 번역만 두고 로컬 사전으로 활성 셀을 바꾼다", async () => {
  const h = await openSheet("w-sheet-identical-ai");
  const d = h.document;
  await h.host.__CONSORSOFFICE_SHEET_CONTROLLER__.applyCellEdits([{ ref: "A1", value: "안녕하세요", formula: "" }], "test");
  await flushAsyncTurns(8);
  await openTab(h, "ai");
  assert.deepEqual(labels(d), ["번역"]);
  h.userClick(ribbon(d, "번역"));
  await flushAsyncTurns(4);
  const dialog = d.getElementById("sheet-translate-dialog");
  assert.equal(dialog.open, true);
  assert.equal(d.getElementById("sheet-translate-source").value, "안녕하세요");
  assert.equal(d.getElementById("sheet-translate-result").value, "Hello");
  h.userClick(d.querySelector("#sheet-translate-dialog #btn-sheet-translate-apply"));
  await flushAsyncTurns(10);
  assert.equal(d.querySelector('#pane-sheet td[data-cell="A1"]')?.textContent, "Hello");
  assert.equal(d.getElementById("status-command-feedback").textContent, "번역: EN");
});

test("SHEET 셀 서식 대화상자: 표시 형식 범주·보기·설명과 맞춤 탭 구성", async () => {
  const h = await openSheet("w-sheet-identical-dialog");
  const d = h.document;
  h.userClick(d.querySelector('[data-sheet-numfmt="dialog"]'));
  await flushAsyncTurns(6);
  const dialog = d.getElementById("sheet-numfmt-dialog");
  assert.equal(dialog.open, true);
  assert.equal(dialog.querySelector(".dialog-title span").textContent, "셀 서식");
  assert.deepEqual([...dialog.querySelectorAll(".dialog-tab")].map((tab) => tab.textContent), ["표시 형식", "맞춤", "글꼴", "테두리 및 채우기", "보호"]);
  const kinds = [...dialog.querySelectorAll("#sheet-numfmt-kind-list .sheet-fmt-kind-item")];
  assert.deepEqual(kinds.map((item) => item.textContent), ["일반", "숫자", "통화", "회계", "날짜", "시간", "백분율", "분수", "지수", "텍스트", "기타", "사용자 지정"]);
  assert.equal(kinds[0].getAttribute("aria-selected"), "true");
  assert.equal(d.getElementById("sheet-numfmt-desc").textContent, "일반 셀 서식에서는 특정 서식을 지원하지 않습니다.");
  assert.equal(d.getElementById("sheet-fmt-numfmt-advanced").hidden, true, "일반에서는 세부 필드를 숨긴다");
  h.userClick(kinds[1]);
  await flushAsyncTurns(6);
  assert.equal(d.getElementById("sheet-fmt-numfmt-advanced").hidden, false, "숫자 범주에서는 세부 필드 표시");
  assert.equal(d.getElementById("sheet-numfmt-kind-select").value, "number");
  h.userClick(d.getElementById("sheet-fmt-tab-align"));
  await flushAsyncTurns(4);
  assert.equal(d.getElementById("sheet-fmt-pane-align").hidden, false);
  assert.deepEqual([...d.querySelectorAll("#sheet-fmt-pane-align .dialog-section-title")].map((n) => n.textContent), ["텍스트 맞춤", "텍스트 조정"]);
  assert.deepEqual([...d.querySelectorAll("#sheet-fmt-pane-align .dialog-checkbox")].map((n) => n.textContent.trim()), ["셀에 맞춤", "텍스트 줄 바꿈", "셀 병합"]);
  assert.ok(d.getElementById("sheet-align-h-select"));
  assert.ok(d.getElementById("sheet-align-v-select"));
  assert.ok(d.getElementById("sheet-align-indent"));
  assert.equal(d.getElementById("sheet-align-rotation").closest(".sheet-fmt-rot-row").hidden, true, "참조에 없는 방향 줄은 숨긴다");
  h.userClick(dialog.querySelector(".dialog-close"));
  await flushAsyncTurns(4);
  assert.equal(dialog.open, false);
});

test("SHEET 상황 메뉴·파일 메뉴: 참조 배열과 로컬 전용 백스테이지", async () => {
  const h = await openSheet("w-sheet-identical-menu");
  const d = h.document;
  const td = d.querySelector('#pane-sheet td[data-cell="A2"]');
  td.dispatchEvent({ type: "contextmenu", target: td, button: 2, clientX: 40, clientY: 80, bubbles: true });
  const menu = d.getElementById("sheet-cell-menu");
  await flushAsyncTurns(4);
  assert.equal(menu.hidden, false);
  assert.deepEqual(
    [...menu.children].filter((node) => !node.classList.contains("md-sep")).map((node) => node.querySelector(":scope > .md-label").textContent),
    ["잘라내기", "복사하기", "붙여넣기", "붙여넣기 옵션", "삽입…", "삭제…", "내용 지우기", "정렬", "메모 삽입", "셀 서식…", "하이퍼링크", "자동 완성", "코파일럿 편집…", "코파일럿"],
  );
  const pasteSub = [...menu.querySelectorAll(":scope > .md-sub")].find((sub) => sub.querySelector(":scope > .md-label").textContent === "붙여넣기 옵션");
  assert.ok(pasteSub, "붙여넣기 옵션 하위 메뉴");
  assert.deepEqual([...pasteSub.querySelectorAll(".md-sub-panel .md-item .md-label")].map((n) => n.textContent),
    ["붙여넣기", "수식", "값", "서식", "행/열 바꿈", "열 너비 유지", "선택하여 붙여넣기…"]);
  const allLabels = [...menu.querySelectorAll(".md-label")].map((n) => n.textContent);
  assert.equal(allLabels.some((text) => /AI|번역|QR|이미지 생성/.test(text)), false, "생성형 AI·외부 번역·QR 항목 없음");
  h.userClick(d.querySelector('.eo-ribbon-tab[data-ribbon-tab="file"]'));
  await flushAsyncTurns(8);
  const backstage = d.getElementById("eo-file-backstage");
  assert.equal(backstage.hidden, false);
  const nav = [...backstage.querySelectorAll(".file-backstage-nav-item")].map((n) => n.textContent.trim());
  assert.deepEqual(nav, ["새 문서", "열기", "저장", "다른 이름으로 저장", "내보내기", "인쇄", "문서 정보", "옵션"]);
  assert.equal(nav.includes("전자 메일 공유"), false);
  assert.equal(backstage.querySelector(".file-backstage-filter")?.textContent.trim(), "스프레드시트만 보기");
});
