import test from "node:test";
import assert from "node:assert/strict";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { createMemoryStorage, studioItem } from "./test-support/modules.mjs";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness } from "./webui-dom-harness.mjs";
import { createRunHarness, p } from "./test-support/doc-run-harness.mjs";

// PD-1169: DOC 옵션 ▸ 고급 탭 한국어 실캡처 대조 (11구역·90개 설정),
// 새 고급 항목의 영속화·Fail-Closed·하위 컨트롤/일반·접근성 탭 미러·세로 눈금자·스크롤 막대 배선.

const DOC_OPTIONS_KEY = "consorsoffice.doc-options";
const byId = (h, id) => h.document.getElementById(id);
const run = async (h, cmd) => {
  h.userClick(studioItem(h.document, cmd));
  await flushAsyncTurns(8);
};
const tab = async (h, name) => {
  h.userClick(h.document.querySelector(`#doc-options-dialog [data-opt-tab="${name}"]`));
  await flushAsyncTurns(3);
};
const confirm = async (h) => {
  h.userClick(byId(h, "btn-doc-opt-ok"));
  await flushAsyncTurns(6);
};
const cancel = async (h) => {
  h.userClick(h.document.querySelector("#doc-options-dialog .dialog-footer [data-dialog-close]"));
  await flushAsyncTurns(4);
};
const optionsOf = (h, id) =>
  [...byId(h, id).querySelectorAll("option")].map((o) => [o.value, o.textContent.trim()]);
const change = (h, id, value) => {
  const el = byId(h, id);
  if (typeof value === "boolean") el.checked = value;
  else el.value = value;
  el.dispatchEvent({ type: "change", bubbles: true });
};

const CHECK_LABELS = [
  "입력할 때 선택한 텍스트를 지우고 쓰기",
  "선택 시, 자동으로 단어 전체 선택",
  "텍스트를 끌어서 놓을 수 있음",
  "<Ctrl> 키를 누른 채 클릭하여 하이퍼링크로 이동",
  "도형을 삽입할 때 자동으로 그리기 캔버스 만들기",
  "스마트 단락 선택 사용",
  "스마트 커서 사용",
  "<Insert> 키를 사용하여 겹쳐쓰기 모드 제어",
  "겹쳐쓰기 모드 사용",
  "스타일 업데이트할 때 확인",
  "글머리 기호 또는 번호 매기기 목록에 표준 스타일 사용",
  "서식 변경 내역 표시",
  "서식 일관성 오류 표시",
  "클릭 및 입력 사용",
  "자동 완성 제안 표시",
  "자동으로 하이퍼링크 사용 안 함 스크린샷",
  "[텍스트만 유지] 옵션을 사용하여 텍스트를 붙여 넣을 때 글머리 기호 및 번호 유지",
  "<Insert> 키로 붙여넣기",
  "내용을 붙여 넣을 때 붙여넣기 옵션 단추 표시",
  "잘라내기와 붙여넣기할 때 서식 자동 조정",
  "편집 데이터 취소(C)",
  "파일의 이미지 압축 안 함(N)",
  "속성이 차트 데이터 요소를 반영합니다.(P)",
  "인쇄 모양 보기에 배경색 및 이미지 표시(B)",
  "문서 창 내에 텍스트 줄 바꿈 표시(W)",
  "그림 개체 틀 표시(P)",
  "화면에 그림 및 텍스트 상자 표시(D)",
  "텍스트 애니메이션 표시(N)",
  "책갈피 표시(K)",
  "스마트 태그 표시(A)",
  "텍스트 경계선 표시(X)",
  "절단선 표시(R)",
  "값 대신 필드 코드 표시(E)",
  "기본 보기 및 개요 보기에서 기본 글꼴 사용(D)",
  "프린터에 저장된 글꼴 사용",
  "문서를 열 때 모든 제목 확장",
  "빠르게 액세스할 최근 문서 수:",
  "HTML에 사용하는 픽셀(px) 단위 사용",
  "화면 설명에 바로 가기 키 표시",
  "가로 스크롤 막대 표시",
  "세로 스크롤 막대 표시",
  "인쇄 모양 보기에 세로 눈금자 표시",
  "가독성이 아닌 레이아웃 향상을 위해 문자 위치 최적화",
  "하드웨어 그래픽 가속 사용 안 함",
  "끄는 동안 문서 콘텐츠 업데이트",
  "하위 픽셀 위치 지정을 사용하여 화면에 표시되는 글꼴 매끄럽게 다듬기",
  "초안 품질 사용",
  "배경에서 인쇄",
  "페이지를 역순으로 인쇄",
  "XML 태그 인쇄",
  "필드 값 대신 해당 코드 인쇄",
  "인쇄하기 전에 추적된 변경 내용이 포함된 필드를 업데이트하도록 허용",
  "양면 인쇄를 위해 시트 앞면에 인쇄",
  "양면 인쇄를 위해 시트 뒷면에 인쇄",
  'A4 또는 8.5 x 11" 용지 크기에 맞게 내용 조정',
  "텍스트 위에 포스트스크립트 인쇄",
  "양식의 데이터만 인쇄",
  "기본 서식 파일을 저장하기 전에 확인",
  "백업 파일을 항상 만들기",
  "컴퓨터에 원격으로 저장된 파일을 복사하고 저장 시 원격 파일 업데이트",
  "백그라운드 저장 허용",
  "양식 데이터를 구분된 텍스트 파일로 저장",
  "언어 데이터 포함",
  "작업 완료 후 소리로 알림",
  "작업 완료 후 애니메이션으로 알림",
  "파일을 열 때 형식 변환 확인",
  "문서를 열 때 자동 연결 업데이트",
  "초안 보기에서 문서를 열도록 허용",
  "백그라운드 페이지 다시 매김 사용",
  "추가 기능의 사용자 인터페이스 오류 표시",
  "밑줄에 공백 추가",
  "표의 눈금 높이로 선 높이 조정",
  "SBCS 문자와 DBCS 문자의 균형 조정",
  "백슬래시 문자를 엔화 기호로 변환",
  '"정확한 선 높이" 선 가운데 맞춤 비활성화',
  "SHIFT-RETURN으로 끝나는 줄에서 문자 사이 공백 너비 확장 비활성화",
  "뒤쪽 공백에 밑줄 그리기",
  "줄 바꿈 규칙 사용",
];

const ROW_LABELS = [
  "선택 사항과 일치하도록 스타일 업데이트:",
  "기본 단락 스타일:",
  "같은 문서 내에 붙여넣기:",
  "문서 간 붙여넣기:",
  "스타일 정의가 충돌할 경우 문서 간 붙여넣기:",
  "다른 프로그램에서 붙여넣기(F):",
  "그림 삽입/붙여넣기 형식(O):",
  "기본 해상도(D):",
  "필드 음영(H):",
  "이름(E):",
  "크기(Z):",
  "표시할 최근 문서 수:",
  "표시할 고정되지 않은 최근 폴더 수:",
  "단위 표시:",
  "초안 및 개요 보기의 스타일 영역 창 너비:",
  "기본 용지함:",
  "이 문서를 인쇄할 때:",
  "우편 주소:",
];

test("PD-1169 advanced tab matches the Korean capture sections, labels and defaults", async () => {
  const h = await createRunHarness([p("고급 탭 본문")]);
  await run(h, "doc-options");
  await tab(h, "advanced");
  const panel = h.document.querySelector('#doc-options-dialog [data-opt-panel="advanced"]');
  assert.ok(panel && !panel.hidden, "advanced panel is visible");

  const legends = [...panel.querySelectorAll("legend")].map((l) => l.textContent.trim());
  assert.deepEqual(legends, [
    "편집 옵션",
    "잘라내기, 복사 및 붙여넣기",
    "이미지 크기 및 품질",
    "차트",
    "문서 내용 표시",
    "표시",
    "인쇄",
    "저장",
    "다음 문서를 공유할 때 정확도 유지",
    "일반",
    "다음에 대한 레이아웃 옵션",
  ]);
  const boxLabels = [...panel.querySelectorAll("label.dialog-checkbox span")].map((s) => s.textContent.trim());
  assert.deepEqual(boxLabels, CHECK_LABELS);
  const rowLabels = [...panel.querySelectorAll("label.dialog-label")].map((l) => l.textContent.trim());
  assert.deepEqual(rowLabels, ROW_LABELS);

  assert.deepEqual(optionsOf(h, "doc-opt-adv-update-style-match"), [["keepBullets", "이전 번호 매기기 및 글머리 기호 패턴 유지"]]);
  assert.deepEqual(optionsOf(h, "doc-opt-adv-default-paragraph-style"), [["normal", "일반"]]);
  assert.deepEqual(optionsOf(h, "doc-opt-adv-paste-same-doc"), [["keepSource", "원본 서식 유지(기본값)"]]);
  assert.deepEqual(optionsOf(h, "doc-opt-adv-paste-cross-doc"), [["keepSource", "원본 서식 유지(기본값)"]]);
  assert.deepEqual(optionsOf(h, "doc-opt-adv-paste-style-conflict"), [["useDestination", "대상 스타일 사용(기본값)"]]);
  assert.deepEqual(optionsOf(h, "doc-opt-paste-mode"), [
    ["keep", "원본 서식 유지(기본값)"],
    ["merge", "서식 병합"],
    ["text", "텍스트만 유지"],
  ]);
  assert.deepEqual(optionsOf(h, "doc-opt-adv-picture-format"), [["inline", "텍스트 줄 안"]]);
  assert.deepEqual(optionsOf(h, "doc-opt-adv-image-scope"), [["current", "문서 1"]]);
  assert.deepEqual(optionsOf(h, "doc-opt-adv-image-resolution"), [["220", "220ppi"]]);
  assert.deepEqual(optionsOf(h, "doc-opt-adv-chart-scope"), [["current", "문서 1"]]);
  assert.deepEqual(optionsOf(h, "doc-opt-adv-field-shading"), [["never", "표시 안 함"], ["selected", "선택한 경우"]]);
  assert.deepEqual(optionsOf(h, "doc-opt-adv-draft-font-name"), [["dotum", "돋움"]]);
  assert.deepEqual(optionsOf(h, "doc-opt-adv-draft-font-size"), [["10", "10"]]);
  assert.deepEqual(optionsOf(h, "doc-opt-ruler-unit"), [
    ["in", "인치"],
    ["cm", "센티미터"],
    ["mm", "밀리미터"],
    ["pt", "포인트"],
  ]);
  assert.deepEqual(optionsOf(h, "doc-opt-adv-default-tray"), [["printerSetting", "프린터 설정 사용"]]);
  assert.deepEqual(optionsOf(h, "doc-opt-adv-print-doc-scope"), [["current", "문서 1"]]);
  assert.deepEqual(optionsOf(h, "doc-opt-adv-fidelity-scope"), [["current", "문서 1"]]);
  assert.deepEqual(optionsOf(h, "doc-opt-adv-layout-scope"), [["current", "문서 1"]]);

  assert.equal(byId(h, "btn-doc-opt-adv-format-settings").textContent.trim(), "설정…");
  assert.equal(byId(h, "btn-doc-opt-adv-format-settings").disabled, true);
  assert.equal(byId(h, "btn-doc-opt-adv-font-substitute").textContent.trim(), "글꼴 대체(F)…");
  assert.equal(byId(h, "btn-doc-opt-adv-font-substitute").disabled, true);
  assert.equal(byId(h, "btn-doc-opt-adv-file-locations").textContent.trim(), "파일 위치…");
  assert.equal(byId(h, "btn-doc-opt-adv-file-locations").disabled, true);
  assert.equal(byId(h, "btn-doc-opt-adv-web-options").textContent.trim(), "웹 옵션…");
  assert.equal(byId(h, "btn-doc-opt-adv-web-options").disabled, true);

  const expectedChecked = new Set([
    "doc-opt-adv-typing-replaces", "doc-opt-adv-select-word", "doc-opt-drag-edit", "doc-opt-ctrl-click-link",
    "doc-opt-adv-smart-paragraph", "doc-opt-adv-smart-cursor", "doc-opt-adv-click-and-type", "doc-opt-adv-auto-complete",
    "doc-opt-adv-keep-bullets", "doc-opt-adv-show-paste-options", "doc-opt-adv-auto-adjust-formatting",
    "doc-opt-adv-chart-properties", "doc-opt-adv-show-drawings", "doc-opt-adv-show-text-animation",
    "doc-opt-adv-show-smart-tags", "doc-opt-adv-show-crop-marks", "doc-opt-adv-shortcut-keys",
    "doc-opt-adv-h-scrollbar", "doc-opt-adv-v-scrollbar", "doc-opt-adv-v-ruler", "doc-opt-adv-drag-update",
    "doc-opt-adv-subpixel", "doc-opt-adv-print-background", "doc-opt-adv-print-update-tracked",
    "doc-opt-adv-scale-paper", "doc-opt-adv-background-save", "doc-opt-adv-include-language",
    "doc-opt-adv-notify-animation", "doc-opt-adv-update-links-open", "doc-opt-adv-background-repaginate",
  ]);
  for (const input of panel.querySelectorAll('input[type="checkbox"]')) {
    assert.equal(input.checked, expectedChecked.has(input.id), `${input.id} default`);
  }
  assert.equal(byId(h, "doc-opt-adv-update-style-match").value, "keepBullets");
  assert.equal(byId(h, "doc-opt-adv-default-paragraph-style").value, "normal");
  assert.equal(byId(h, "doc-opt-adv-paste-same-doc").value, "keepSource");
  assert.equal(byId(h, "doc-opt-adv-paste-cross-doc").value, "keepSource");
  assert.equal(byId(h, "doc-opt-adv-paste-style-conflict").value, "useDestination");
  assert.equal(byId(h, "doc-opt-paste-mode").value, "keep");
  assert.equal(byId(h, "doc-opt-adv-picture-format").value, "inline");
  assert.equal(byId(h, "doc-opt-adv-image-scope").value, "current");
  assert.equal(byId(h, "doc-opt-adv-image-resolution").value, "220");
  assert.equal(byId(h, "doc-opt-adv-chart-scope").value, "current");
  assert.equal(byId(h, "doc-opt-adv-field-shading").value, "never");
  assert.equal(byId(h, "doc-opt-adv-draft-font-name").value, "dotum");
  assert.equal(byId(h, "doc-opt-adv-draft-font-size").value, "10");
  assert.equal(byId(h, "doc-opt-adv-recent-docs").value, "25");
  assert.equal(byId(h, "doc-opt-adv-quick-recent-count").value, "4");
  assert.equal(byId(h, "doc-opt-adv-pinned-folders").value, "5");
  assert.equal(byId(h, "doc-opt-adv-style-area-width").value, "0");
  assert.equal(byId(h, "doc-opt-ruler-unit").value, "cm");
  assert.equal(byId(h, "doc-opt-adv-default-tray").value, "printerSetting");
  assert.equal(byId(h, "doc-opt-adv-print-doc-scope").value, "current");
  assert.equal(byId(h, "doc-opt-adv-fidelity-scope").value, "current");
  assert.equal(byId(h, "doc-opt-adv-mail-address").value, "");
  assert.equal(byId(h, "doc-opt-adv-layout-scope").value, "current");
  assert.equal(byId(h, "doc-opt-adv-overtype-mode").disabled, true);
  assert.equal(byId(h, "doc-opt-adv-track-formatting-errors").disabled, true);
  assert.equal(byId(h, "doc-opt-adv-draft-font-name").disabled, true);
  assert.equal(byId(h, "doc-opt-adv-draft-font-size").disabled, true);
  assert.equal(byId(h, "doc-opt-adv-quick-recent-count").disabled, true);
  assert.equal(h.document.querySelectorAll('#doc-options-dialog [data-opt-panel="advanced"] .dialog-note').length, 0, "advanced tab adds no explanatory prose");
  await cancel(h);
});

test("PD-1169 advanced settings persist on 확인, restore on reopen, sync sub-controls, mirrors and ruler datasets", async () => {
  const storage = createMemoryStorage();
  const h = await createRunHarness([p("고급 탭 저장 본문")], { localStorage: storage });
  const opts = h.host.__CONSORSOFFICE_DOC_OPTIONS__;
  const root = h.document.documentElement;
  await run(h, "doc-options");
  await tab(h, "advanced");

  change(h, "doc-opt-adv-overtype-control", true);
  assert.equal(byId(h, "doc-opt-adv-overtype-mode").disabled, false, "겹쳐쓰기 제어 체크가 모드 체크를 활성화한다");
  change(h, "doc-opt-adv-track-formatting", true);
  assert.equal(byId(h, "doc-opt-adv-track-formatting-errors").disabled, false);
  change(h, "doc-opt-adv-use-draft-font", true);
  assert.equal(byId(h, "doc-opt-adv-draft-font-name").disabled, false);
  assert.equal(byId(h, "doc-opt-adv-draft-font-size").disabled, false);
  change(h, "doc-opt-adv-quick-recent", true);
  assert.equal(byId(h, "doc-opt-adv-quick-recent-count").disabled, false);
  change(h, "doc-opt-adv-overtype-control", false);
  assert.equal(byId(h, "doc-opt-adv-overtype-mode").disabled, true, "상위 체크 해제가 하위 체크를 다시 비활성화한다");
  change(h, "doc-opt-adv-overtype-control", true);

  change(h, "doc-opt-a11y-expand-headings", true);
  assert.equal(byId(h, "doc-opt-adv-expand-headings").checked, true, "접근성 탭이 고급 탭 미러를 켠다");
  change(h, "doc-opt-adv-expand-headings", false);
  assert.equal(byId(h, "doc-opt-a11y-expand-headings").checked, false, "고급 탭 미러가 접근성 탭을 끈다");
  change(h, "doc-opt-a11y-sound", true);
  assert.equal(byId(h, "doc-opt-adv-notify-sound").checked, true);
  change(h, "doc-opt-adv-notify-sound", false);
  assert.equal(byId(h, "doc-opt-a11y-sound").checked, false);
  change(h, "doc-opt-a11y-animation", false);
  assert.equal(byId(h, "doc-opt-adv-notify-animation").checked, false);
  change(h, "doc-opt-adv-notify-animation", true);
  assert.equal(byId(h, "doc-opt-a11y-animation").checked, true);
  change(h, "doc-opt-a11y-shortcuts", false);
  assert.equal(byId(h, "doc-opt-adv-shortcut-keys").checked, false);
  change(h, "doc-opt-adv-shortcut-keys", true);
  assert.equal(byId(h, "doc-opt-a11y-shortcuts").checked, true);
  change(h, "doc-opt-adv-typing-replaces", false);
  change(h, "doc-opt-adv-overtype-mode", true);
  change(h, "doc-opt-adv-update-style-match", "bogus");
  change(h, "doc-opt-adv-default-paragraph-style", "bogus");
  change(h, "doc-opt-adv-paste-same-doc", "bogus");
  change(h, "doc-opt-adv-paste-cross-doc", "bogus");
  change(h, "doc-opt-adv-paste-style-conflict", "bogus");
  change(h, "doc-opt-paste-mode", "text");
  change(h, "doc-opt-adv-picture-format", "bogus");
  change(h, "doc-opt-adv-image-scope", "bogus");
  change(h, "doc-opt-adv-image-resolution", "bogus");
  change(h, "doc-opt-adv-field-shading", "selected");
  change(h, "doc-opt-adv-draft-font-name", "bogus");
  change(h, "doc-opt-adv-draft-font-size", "bogus");
  change(h, "doc-opt-adv-recent-docs", "99");
  change(h, "doc-opt-adv-quick-recent-count", "-3");
  change(h, "doc-opt-adv-pinned-folders", "7");
  change(h, "doc-opt-adv-style-area-width", "99");
  change(h, "doc-opt-ruler-unit", "mm");
  change(h, "doc-opt-adv-default-tray", "bogus");
  change(h, "doc-opt-adv-print-doc-scope", "bogus");
  change(h, "doc-opt-adv-fidelity-scope", "bogus");
  change(h, "doc-opt-adv-layout-scope", "bogus");
  change(h, "doc-opt-adv-mail-address", "서울시\u0000 1");
  change(h, "doc-opt-adv-v-ruler", false);
  change(h, "doc-opt-adv-v-scrollbar", false);
  change(h, "doc-opt-adv-layout-line-break-rules", true);
  change(h, "doc-opt-adv-expand-headings", true);
  change(h, "doc-opt-adv-allow-open-draft", true);
  await confirm(h);

  assert.equal(opts.advTypingReplaces(), false);
  assert.equal(opts.advOvertypeMode(), true);
  assert.equal(opts.advUpdateStyleMatch(), "keepBullets");
  assert.equal(opts.advDefaultParagraphStyle(), "normal");
  assert.equal(opts.advPasteSameDoc(), "keepSource");
  assert.equal(opts.advPasteCrossDoc(), "keepSource");
  assert.equal(opts.advPasteStyleConflict(), "useDestination");
  assert.equal(opts.defaultPasteMode(), "text");
  assert.equal(opts.advPictureFormat(), "inline");
  assert.equal(opts.advImageScope(), "current");
  assert.equal(opts.advImageResolution(), "220");
  assert.equal(opts.advFieldShading(), "selected");
  assert.equal(opts.advDraftFontName(), "dotum");
  assert.equal(opts.advDraftFontSize(), "10");
  assert.equal(opts.advRecentDocs(), 25);
  assert.equal(opts.advQuickRecentCount(), 4);
  assert.equal(opts.advPinnedFolders(), 7);
  assert.equal(opts.advStyleAreaWidth(), 0);
  assert.equal(opts.rulerUnit(), "mm");
  assert.equal(opts.advDefaultTray(), "printerSetting");
  assert.equal(opts.advPrintDocScope(), "current");
  assert.equal(opts.advFidelityScope(), "current");
  assert.equal(opts.advLayoutScope(), "current");
  assert.equal(opts.advMailAddress(), "서울시 1");
  assert.equal(opts.advVRuler(), false);
  assert.equal(opts.advVScrollbar(), false);
  assert.equal(opts.advLayoutLineBreakRules(), true);
  assert.equal(opts.a11yExpandHeadings(), true);
  assert.equal(opts.advAllowOpenDraft(), true);
  const stored = JSON.parse(storage.getItem(DOC_OPTIONS_KEY));
  assert.equal(stored.advTypingReplaces, false);
  assert.equal(stored.advFieldShading, "selected");
  assert.equal(stored.advRecentDocs, 25);
  assert.equal(stored.advVRuler, false);
  assert.equal(stored.advMailAddress, "서울시 1");
  assert.equal(root.dataset.eoAdvTypingReplaces, "false");
  assert.equal(root.dataset.eoAdvFieldShading, "selected");
  assert.equal(root.dataset.eoAdvVRuler, "false");
  assert.equal(root.dataset.eoAdvVScrollbar, "false");
  assert.equal(root.dataset.eoAdvLayoutLineBreakRules, "true");
  assert.equal(root.dataset.eoRulerUnit, "mm");
  assert.equal(root.dataset.eoExpandHeadings, "true");

  await run(h, "doc-options");
  await tab(h, "advanced");
  assert.equal(byId(h, "doc-opt-adv-typing-replaces").checked, false);
  assert.equal(byId(h, "doc-opt-adv-overtype-control").checked, true);
  assert.equal(byId(h, "doc-opt-adv-overtype-mode").checked, true);
  assert.equal(byId(h, "doc-opt-adv-overtype-mode").disabled, false);
  assert.equal(byId(h, "doc-opt-adv-field-shading").value, "selected");
  assert.equal(byId(h, "doc-opt-adv-recent-docs").value, "25");
  assert.equal(byId(h, "doc-opt-adv-quick-recent").checked, true);
  assert.equal(byId(h, "doc-opt-adv-quick-recent-count").disabled, false);
  assert.equal(byId(h, "doc-opt-adv-quick-recent-count").value, "4");
  assert.equal(byId(h, "doc-opt-adv-pinned-folders").value, "7");
  assert.equal(byId(h, "doc-opt-adv-style-area-width").value, "0");
  assert.equal(byId(h, "doc-opt-ruler-unit").value, "mm");
  assert.equal(byId(h, "doc-opt-adv-mail-address").value, "서울시 1");
  assert.equal(byId(h, "doc-opt-adv-v-ruler").checked, false);
  assert.equal(byId(h, "doc-opt-adv-v-scrollbar").checked, false);
  assert.equal(byId(h, "doc-opt-adv-expand-headings").checked, true);
  assert.equal(byId(h, "doc-opt-a11y-expand-headings").checked, true);
  assert.equal(byId(h, "doc-opt-adv-use-draft-font").disabled === false, true);

  change(h, "doc-opt-adv-typing-replaces", true);
  change(h, "doc-opt-adv-field-shading", "never");
  change(h, "doc-opt-adv-recent-docs", "12");
  change(h, "doc-opt-adv-expand-headings", false);
  await cancel(h);
  assert.equal(opts.advTypingReplaces(), false, "취소는 초안을 버린다");
  assert.equal(opts.advFieldShading(), "selected");
  assert.equal(opts.advRecentDocs(), 25);
  assert.equal(opts.a11yExpandHeadings(), true);
});

test("PD-1169 corrupt advanced values fail closed to defaults", async () => {
  const storage = createMemoryStorage({
    [DOC_OPTIONS_KEY]: JSON.stringify({
      advTypingReplaces: "no",
      advDrawingCanvas: "yes",
      advOvertypeControl: 1,
      advUpdateStyleMatch: "dropBullets",
      advDefaultParagraphStyle: "heading",
      advPasteSameDoc: "merge",
      advPasteCrossDoc: "text",
      advPasteStyleConflict: "keepSource",
      advPictureFormat: "floating",
      advImageScope: "all",
      advImageResolution: "999",
      advChartScope: "all",
      advFieldShading: "always",
      advDraftFontName: "arial",
      advDraftFontSize: "72",
      advRecentDocs: -5,
      advQuickRecentCount: 999,
      advPinnedFolders: "many",
      advStyleAreaWidth: 42,
      advDefaultTray: "tray2",
      advPrintDocScope: "all",
      advFidelityScope: "all",
      advLayoutScope: "all",
      advMailAddress: "x".repeat(300),
      advVRuler: "hidden",
      advVScrollbar: 0,
      advLayoutLineBreakRules: "true",
      advUseDraftFont: 1,
    }),
  });
  const h = await createRunHarness([p("고급 탭 손상 값 본문")], { localStorage: storage });
  const opts = h.host.__CONSORSOFFICE_DOC_OPTIONS__;
  assert.equal(opts.advTypingReplaces(), true);
  assert.equal(opts.advDrawingCanvas(), false);
  assert.equal(opts.advOvertypeControl(), false);
  assert.equal(opts.advUpdateStyleMatch(), "keepBullets");
  assert.equal(opts.advDefaultParagraphStyle(), "normal");
  assert.equal(opts.advPasteSameDoc(), "keepSource");
  assert.equal(opts.advPasteCrossDoc(), "keepSource");
  assert.equal(opts.advPasteStyleConflict(), "useDestination");
  assert.equal(opts.advPictureFormat(), "inline");
  assert.equal(opts.advImageScope(), "current");
  assert.equal(opts.advImageResolution(), "220");
  assert.equal(opts.advChartScope(), "current");
  assert.equal(opts.advFieldShading(), "never");
  assert.equal(opts.advDraftFontName(), "dotum");
  assert.equal(opts.advDraftFontSize(), "10");
  assert.equal(opts.advRecentDocs(), 25);
  assert.equal(opts.advQuickRecentCount(), 4);
  assert.equal(opts.advPinnedFolders(), 5);
  assert.equal(opts.advStyleAreaWidth(), 0);
  assert.equal(opts.advDefaultTray(), "printerSetting");
  assert.equal(opts.advPrintDocScope(), "current");
  assert.equal(opts.advFidelityScope(), "current");
  assert.equal(opts.advLayoutScope(), "current");
  assert.equal(opts.advMailAddress(), "");
  assert.equal(opts.advVRuler(), true);
  assert.equal(opts.advVScrollbar(), true);
  assert.equal(opts.advLayoutLineBreakRules(), false);
  assert.equal(opts.advUseDraftFont(), false);

  await run(h, "doc-options");
  await tab(h, "advanced");
  byId(h, "doc-opt-adv-recent-docs").value = "51";
  byId(h, "doc-opt-adv-style-area-width").value = "-1";
  change(h, "doc-opt-adv-mail-address", "a".repeat(400));
  await confirm(h);
  assert.equal(opts.advRecentDocs(), 25, "최근 문서 수는 0~50 범위 밖 값을 기본값으로 되돌린다");
  assert.equal(opts.advStyleAreaWidth(), 0, "스타일 영역 너비는 0~10 범위 밖 값을 기본값으로 되돌린다");
  assert.equal(opts.advMailAddress(), "", "우편 주소는 260자 초과 시 기본값으로 되돌린다");
});

// ---- SHEET & SLIDE advanced tabs (PD-1169) ----------------------------------------------------------

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");

async function openMod(mod, extra = {}) {
  const localStorage = extra.localStorage || createMemoryStorage();
  const h = await createWorkspaceHarness({ ...extra, localStorage, search: `?module=${mod}&win=test-${mod.toLowerCase()}-advanced` });
  h.localStorage = localStorage;
  await flushAsyncTurns(10);
  return h;
}

async function openAdvancedSheetSlide(h, mod) {
  const item = h.document.querySelector(`#menu-bar .md-item[data-kinds~="${mod}"][data-studio-menu-cmd="doc-options"]`);
  assert.ok(item, `${mod} options menu item exists`);
  h.userClick(item);
  await flushAsyncTurns(6);
  const dialogId = mod === "SHEET" ? "sheet-options-dialog" : "slide-options-dialog";
  const attr = mod === "SHEET" ? "data-sheet-opt-tab" : "data-slide-opt-tab";
  const tabBtn = h.document.querySelector(`#${dialogId} [${attr}="advanced"]`);
  assert.ok(tabBtn, `${mod} advanced tab exists`);
  h.userClick(tabBtn);
  await flushAsyncTurns(4);
  return byId(h, dialogId);
}

async function confirmOptions(h, btnId) {
  h.userClick(byId(h, btnId));
  await flushAsyncTurns(6);
}

function radioOf(h, name, value) {
  return h.document.querySelector(`input[name="${name}"][value="${value}"]`);
}

test("PD-1169 SHEET advanced tab matches the Korean captures and persists section options with live effects", async () => {
  const h = await openMod("SHEET");
  const dlg = await openAdvancedSheetSlide(h, "SHEET");
  const d = h.document;
  assert.equal(dlg.open, true);

  const panel = dlg.querySelector('[data-sheet-opt-panel="advanced"]');
  assert.ok(panel && !panel.hidden, "SHEET advanced panel visible");
  assert.deepEqual(
    [...panel.querySelectorAll("legend")].map((el) => el.textContent.trim()),
    ["편집 옵션", "차트", "표시", "이 워크시트의 표시 옵션", "수식", "일반", "Lotus 호환성"],
  );
  for (const text of [
    "<Enter> 키를 누른 후 다음 셀로 이동(M)", "채우기 핸들 및 셀 끌어서 놓기 사용(D)", "빠른 자동 채우기(F)",
    "IntelliMouse로 화면 확대/축소(Z)", "영향 받는 셀 개수(천 단위)(U):", "스크린샷에 하이퍼링크를 자동으로 설정하지 않음(H)",
    "마우스가 위치하면 차트 요소 이름 표시(C)", "마우스가 위치하면 데이터 요소 값 표시(V)",
    "속성이 모든 새 통합 문서의 차트 데이터 요소를 반영합니다.(P)", "속성이 현재 통합 문서의 차트 데이터 요소를 반영합니다.(R)",
    "서로 스크롤 막대 표시(V)", "시트 탭 표시(B)", "자동 필터 메뉴에서 날짜 그룹화(G)", "개체 표시:",
    "페이지 나누기 표시(K)", "1904 날짜 체계 사용",
  ]) assert.ok(panel.textContent.includes(text), text);

  assert.equal(byId(h, "sheet-opt-enter-enabled").checked, true);
  assert.equal(byId(h, "sheet-opt-enter-dir").value, "down");
  assert.equal(byId(h, "sheet-opt-auto-decimal").checked, false);
  assert.equal(byId(h, "sheet-opt-decimal-places").value, "2");
  assert.equal(byId(h, "sheet-opt-decimal-places").disabled, true);
  assert.equal(byId(h, "sheet-opt-fill-handle").checked, true);
  assert.equal(byId(h, "sheet-opt-long-op-cells").value, "33554");
  assert.equal(byId(h, "sheet-opt-decimal-sep").value, ".");
  assert.equal(byId(h, "sheet-opt-thousands-sep").value, ",");
  assert.equal(radioOf(h, "sheet-opt-cursor-move", "logical").checked, true);
  assert.equal(radioOf(h, "sheet-opt-comments-mode", "all").checked, true);
  assert.equal(radioOf(h, "sheet-opt-objects-mode", "all").checked, true);
  assert.equal(byId(h, "sheet-opt-chart-name-hover").checked, true);
  assert.equal(byId(h, "sheet-opt-chart-value-hover").checked, true);
  assert.equal(byId(h, "sheet-opt-chart-props-new").checked, true);
  assert.equal(byId(h, "sheet-opt-chart-props-current").checked, false);
  assert.equal(byId(h, "sheet-opt-ruler-unit").value, "mm");
  assert.equal(byId(h, "sheet-opt-recent-docs").value, "25");
  assert.equal(byId(h, "sheet-opt-quick-recent-count").value, "4");
  assert.equal(byId(h, "sheet-opt-quick-recent-count").disabled, true);
  assert.equal(byId(h, "sheet-opt-recent-folders").value, "20");
  assert.equal(byId(h, "sheet-opt-formula-bar").checked, true);
  assert.equal(byId(h, "sheet-opt-adv-function-screentips").checked, true);
  assert.equal(byId(h, "sheet-opt-scroll-bars").checked, true);
  assert.equal(byId(h, "sheet-opt-sheet-tabs").checked, true);
  assert.equal(byId(h, "sheet-opt-group-dates").checked, true);
  assert.equal(byId(h, "sheet-opt-headings").checked, true);
  assert.equal(byId(h, "sheet-opt-show-formulas").checked, false);
  assert.equal(byId(h, "sheet-opt-gridline-color").value, "auto");
  assert.equal(byId(h, "sheet-opt-calc-threads").value, "6");

  byId(h, "sheet-opt-enter-enabled").checked = false;
  byId(h, "sheet-opt-enter-enabled").dispatchEvent({ type: "change", bubbles: true });
  assert.equal(byId(h, "sheet-opt-enter-dir").disabled, true, "direction disables with Enter movement");
  byId(h, "sheet-opt-auto-decimal").checked = true;
  byId(h, "sheet-opt-auto-decimal").dispatchEvent({ type: "change", bubbles: true });
  assert.equal(byId(h, "sheet-opt-decimal-places").disabled, false, "decimal places enable with auto-decimal");
  byId(h, "sheet-opt-decimal-places").value = "4";
  byId(h, "sheet-opt-fill-handle").checked = false;
  byId(h, "sheet-opt-long-op-cells").value = "5000";
  byId(h, "sheet-opt-decimal-sep").value = ",";
  byId(h, "sheet-opt-thousands-sep").value = ".";
  radioOf(h, "sheet-opt-cursor-move", "logical").checked = false;
  radioOf(h, "sheet-opt-cursor-move", "visible").checked = true;
  byId(h, "sheet-opt-quick-recent").checked = true;
  byId(h, "sheet-opt-quick-recent").dispatchEvent({ type: "change", bubbles: true });
  assert.equal(byId(h, "sheet-opt-quick-recent-count").disabled, false, "quick recent count enables with its checkbox");
  byId(h, "sheet-opt-quick-recent-count").value = "7";
  byId(h, "sheet-opt-ruler-unit").value = "cm";
  byId(h, "sheet-opt-formula-bar").checked = false;
  byId(h, "sheet-opt-show-formulas").checked = true;
  byId(h, "sheet-opt-headings").checked = false;
  byId(h, "sheet-opt-gridline-color").value = "blue";
  byId(h, "sheet-opt-multi-thread-calc").checked = false;
  byId(h, "sheet-opt-calc-threads").value = "12";
  byId(h, "sheet-opt-1904-date").checked = true;
  byId(h, "sheet-opt-lotus-menu-keys").checked = true;
  radioOf(h, "sheet-opt-objects-mode", "all").checked = false;
  radioOf(h, "sheet-opt-objects-mode", "hide").checked = true;
  byId(h, "sheet-opt-chart-props-current").checked = true;
  byId(h, "sheet-opt-sheet-tabs").checked = false;
  byId(h, "sheet-opt-adv-function-screentips").checked = false;
  byId(h, "sheet-opt-adv-function-screentips").dispatchEvent({ type: "change", bubbles: true });
  assert.equal(byId(h, "sheet-opt-a11y-fn-screentips").checked, false, "advanced function screentip mirrors accessibility");
  await confirmOptions(h, "btn-sheet-opt-ok");
  assert.equal(dlg.open, false);

  const stored = JSON.parse(h.localStorage.getItem("consorsoffice.sheet-options"));
  assert.equal(stored.enterMoveEnabled, false);
  assert.equal(stored.autoInsertDecimal, true);
  assert.equal(stored.autoInsertDecimalPlaces, 4);
  assert.equal(stored.fillHandleEnabled, false);
  assert.equal(stored.longOperationCellThreshold, 5000);
  assert.equal(stored.decimalSeparator, ",");
  assert.equal(stored.thousandsSeparator, ".");
  assert.equal(stored.cursorMovement, "visible");
  assert.equal(stored.quickRecentEnabled, true);
  assert.equal(stored.quickRecentCount, 7);
  assert.equal(stored.rulerUnit, "cm");
  assert.equal(stored.showFormulaBar, false);
  assert.equal(stored.showFormulas, true);
  assert.equal(stored.showRowColumnHeaders, false);
  assert.equal(stored.gridlineColor, "blue");
  assert.equal(stored.multiThreadCalc, false);
  assert.equal(stored.calcThreads, 12);
  assert.equal(stored.use1904Date, true);
  assert.equal(stored.lotusMenuKeys, true);
  assert.equal(stored.objectsMode, "hide");
  assert.equal(stored.chartPropsCurrentWorkbook, true);
  assert.equal(stored.showSheetTabs, false);
  assert.equal(stored.showFunctionScreenTips, false);

  const api = h.host.__CONSORSOFFICE_OFFICE_OPTIONS__;
  assert.equal(api.sheetEnterDirection(), "none", "disabled Enter movement reports none");
  assert.equal(api.sheetShowFormulas(), true);
  assert.equal(byId(h, "sheet-formula-bar").hidden, true, "formula bar hides live");
  assert.equal(d.querySelector('.md-item[data-sheet-act="view-formulas"]').getAttribute("aria-checked"), "true");
  assert.equal(d.querySelector('.md-item[data-sheet-act="view-headings"]').getAttribute("aria-checked"), "false");
  assert.equal(d.documentElement.dataset.eoAdvShowFormulas, "true");
  assert.equal(d.documentElement.dataset.eoAdvUse1904Date, "true");

  await openAdvancedSheetSlide(h, "SHEET");
  assert.equal(byId(h, "sheet-opt-enter-enabled").checked, false);
  assert.equal(byId(h, "sheet-opt-decimal-places").value, "4");
  assert.equal(radioOf(h, "sheet-opt-cursor-move", "visible").checked, true);
  assert.equal(byId(h, "sheet-opt-formula-bar").checked, false);
  assert.equal(byId(h, "sheet-opt-show-formulas").checked, true);
  assert.equal(byId(h, "sheet-opt-adv-function-screentips").checked, false);
});

test("PD-1169 SHEET advanced options fail closed for malformed stored values", async () => {
  const storage = createMemoryStorage({
    "consorsoffice.sheet-options": JSON.stringify({
      enterMoveEnabled: "no",
      autoInsertDecimalPlaces: 99,
      longOperationCellThreshold: 0,
      decimalSeparator: "....",
      thousandsSeparator: "",
      cursorMovement: "diagonal",
      recentDocsShown: -1,
      quickRecentCount: 51,
      recentFoldersShown: true,
      rulerUnit: "px",
      commentsMode: "maybe",
      objectsMode: "some",
      gridlineColor: "pink",
      calcThreads: 65,
      chartScope: "other",
    }),
  });
  const h = await openMod("SHEET", { localStorage: storage });
  const o = h.host.__CONSORSOFFICE_OFFICE_OPTIONS__.getSheetOptions();
  assert.equal(o.enterMoveEnabled, true);
  assert.equal(o.autoInsertDecimalPlaces, 2);
  assert.equal(o.longOperationCellThreshold, 33554);
  assert.equal(o.decimalSeparator, ".");
  assert.equal(o.thousandsSeparator, ",");
  assert.equal(o.cursorMovement, "logical");
  assert.equal(o.recentDocsShown, 25);
  assert.equal(o.quickRecentCount, 4);
  assert.equal(o.recentFoldersShown, 20);
  assert.equal(o.rulerUnit, "mm");
  assert.equal(o.commentsMode, "all");
  assert.equal(o.objectsMode, "all");
  assert.equal(o.gridlineColor, "auto");
  assert.equal(o.calcThreads, 6);
  assert.equal(o.chartScope, "current");
});

test("PD-1169 SLIDE advanced tab matches the Korean captures and persists section options", async () => {
  const h = await openMod("SLIDE");
  const dlg = await openAdvancedSheetSlide(h, "SLIDE");
  const d = h.document;
  assert.equal(dlg.open, true);

  const panel = dlg.querySelector('[data-slide-opt-panel="advanced"]');
  assert.ok(panel && !panel.hidden, "SLIDE advanced panel visible");
  assert.deepEqual(
    [...panel.querySelectorAll("legend")].map((el) => el.textContent.trim()),
    ["편집 옵션", "잘라내기, 복사, 붙여넣기", "파일 열기 기본 설정", "펜", "이미지 크기 및 품질", "차트", "표시", "슬라이드 쇼", "인쇄"],
  );
  for (const text of [
    "선택 시, 자동으로 단어 전체 선택(W)", "실행 취소 최대 횟수(X):", "파일의 이미지 압축 안 함(N)",
    "기본 해상도(D):", "속성이 모든 새 프레젠테이션의 차트 데이터 요소 알려줌(B)", "화면 설명에 바로 가기 키 표시(H)",
    "다른 작업하면서 인쇄(B)", "투명 그래픽을 프린터 해상도에 맞춤(A)", "종료 화면 표시(E)",
  ]) assert.ok(panel.textContent.includes(text), text);

  assert.equal(byId(h, "slide-opt-select-word").checked, true);
  assert.equal(byId(h, "slide-opt-drag-drop").checked, true);
  assert.equal(byId(h, "slide-opt-max-undo").value, "100");
  assert.equal(byId(h, "slide-opt-snap").checked, true);
  assert.equal(byId(h, "slide-opt-paste-format").checked, true);
  assert.equal(byId(h, "slide-opt-paste-options").checked, true);
  assert.equal(byId(h, "slide-opt-slide-paste").value, "targetTheme");
  assert.equal(byId(h, "slide-opt-open-with").value, "desktop");
  assert.equal(byId(h, "slide-opt-pen-select").checked, false);
  assert.equal(byId(h, "slide-opt-ink-gesture").checked, true);
  assert.equal(byId(h, "slide-opt-image-quality").value, "presentation");
  assert.equal(byId(h, "slide-opt-no-compress").checked, false);
  assert.equal(byId(h, "slide-opt-image-resolution").value, "high");
  assert.equal(byId(h, "slide-opt-discard-edit").checked, false);
  assert.equal(byId(h, "slide-opt-chart-props-new").checked, true);
  assert.equal(byId(h, "slide-opt-chart-props-current").checked, true);
  assert.equal(byId(h, "slide-opt-adv-shortcut-keys").checked, true);
  assert.equal(byId(h, "slide-opt-show-vertical-ruler").checked, false);
  assert.equal(byId(h, "slide-opt-auto-extend-display").checked, true);
  assert.equal(byId(h, "slide-opt-open-view").value, "saved");
  assert.equal(byId(h, "slide-opt-show-right-click-menu").checked, true);
  assert.equal(byId(h, "slide-opt-show-popup-toolbar").checked, true);
  assert.equal(byId(h, "slide-opt-prompt-keep-ink").checked, true);
  assert.equal(byId(h, "slide-opt-end-black").checked, false);
  assert.equal(byId(h, "slide-opt-print-while-working").checked, true);
  assert.equal(byId(h, "slide-opt-print-high-quality").checked, false);

  byId(h, "slide-opt-drag-drop").checked = false;
  byId(h, "slide-opt-max-undo").value = "25";
  byId(h, "slide-opt-paste-format").checked = false;
  byId(h, "slide-opt-slide-paste").value = "textOnly";
  byId(h, "slide-opt-open-with").value = "browser";
  byId(h, "slide-opt-image-quality").value = "print";
  byId(h, "slide-opt-no-compress").checked = true;
  byId(h, "slide-opt-discard-edit").checked = true;
  byId(h, "slide-opt-chart-props-current").checked = false;
  byId(h, "slide-opt-show-vertical-ruler").checked = true;
  byId(h, "slide-opt-open-view").value = "notes";
  byId(h, "slide-opt-show-popup-toolbar").checked = false;
  byId(h, "slide-opt-prompt-keep-ink").checked = false;
  byId(h, "slide-opt-end-black").checked = true;
  byId(h, "slide-opt-print-high-quality").checked = true;
  byId(h, "slide-opt-print-transparent").checked = true;
  byId(h, "slide-opt-a11y-shortcuts").checked = false;
  byId(h, "slide-opt-a11y-shortcuts").dispatchEvent({ type: "change", bubbles: true });
  assert.equal(byId(h, "slide-opt-adv-shortcut-keys").checked, false, "accessibility shortcut mirror syncs to advanced");
  await confirmOptions(h, "btn-slide-opt-ok");
  assert.equal(dlg.open, false);

  const stored = JSON.parse(h.localStorage.getItem("consorsoffice.slide-options"));
  assert.equal(stored.allowTextDragDrop, false);
  assert.equal(stored.maxUndoSteps, 25);
  assert.equal(stored.pasteAdjustFormat, false);
  assert.equal(stored.slidePasteOption, "textOnly");
  assert.equal(stored.openWith, "browser");
  assert.equal(stored.imageQuality, "print");
  assert.equal(stored.noCompressImages, true);
  assert.equal(stored.discardEditingData, true);
  assert.equal(stored.chartPropsCurrentPresentation, false);
  assert.equal(stored.showVerticalRuler, true);
  assert.equal(stored.openView, "notes");
  assert.equal(stored.showPopupToolbar, false);
  assert.equal(stored.promptKeepInk, false);
  assert.equal(stored.endWithBlackSlide, true);
  assert.equal(stored.printHighQuality, true);
  assert.equal(stored.printTransparentGraphics, true);
  assert.equal(stored.a11yScreenTipShortcuts, false);

  const api = h.host.__CONSORSOFFICE_OFFICE_OPTIONS__;
  assert.equal(api.slideShowPopupToolbar(), false);
  assert.equal(api.slidePromptKeepInk(), false);
  assert.equal(api.slideEndWithBlackSlide(), true);
  assert.equal(api.slidePrintHighQuality(), true);
  assert.equal(d.documentElement.dataset.eoAdvShowPopupToolbar, "false");
  assert.equal(d.documentElement.dataset.eoAdvImageQuality, "print");

  await openAdvancedSheetSlide(h, "SLIDE");
  assert.equal(byId(h, "slide-opt-drag-drop").checked, false);
  assert.equal(byId(h, "slide-opt-max-undo").value, "25");
  assert.equal(byId(h, "slide-opt-slide-paste").value, "textOnly");
  assert.equal(byId(h, "slide-opt-image-quality").value, "print");
  assert.equal(byId(h, "slide-opt-adv-shortcut-keys").checked, false);
  assert.equal(byId(h, "slide-opt-end-black").checked, true);
});

test("PD-1169 SLIDE advanced options fail closed for malformed stored values", async () => {
  const storage = createMemoryStorage({
    "consorsoffice.slide-options": JSON.stringify({
      maxUndoSteps: 151,
      slidePasteOption: "bogus",
      openWith: "cloud",
      imageQuality: "ultra",
      imageResolution: "4k",
      openView: "weird",
      selectWordOnSelect: "yes",
      endWithBlackSlide: "true",
      chartScope: "other",
      printTransparentGraphics: "yes",
    }),
  });
  const h = await openMod("SLIDE", { localStorage: storage });
  const o = h.host.__CONSORSOFFICE_OFFICE_OPTIONS__.getSlideOptions();
  assert.equal(o.maxUndoSteps, 100, "out-of-range max undo fails closed to the default");
  assert.equal(o.slidePasteOption, "targetTheme");
  assert.equal(o.openWith, "desktop");
  assert.equal(o.imageQuality, "presentation");
  assert.equal(o.imageResolution, "high");
  assert.equal(o.openView, "saved");
  assert.equal(o.selectWordOnSelect, true);
  assert.equal(o.endWithBlackSlide, false);
  assert.equal(o.chartScope, "current");
  assert.equal(o.printTransparentGraphics, false);
});

test("PD-1169 advanced options keep sections, tokens and live view bridge wired", () => {
  const html = read("crates/consorsoffice-app/ui/index.html");
  const css = read("crates/consorsoffice-app/ui/shell.css");
  const tokens = read("crates/consorsoffice-app/ui/tokens.css");
  const options = read("crates/consorsoffice-app/ui/office-options.js");
  const view = read("crates/consorsoffice-app/ui/sheet-view-options.js");
  for (const text of [
    "<legend>편집 옵션</legend>", "<legend>차트</legend>", "<legend>표시</legend>", "<legend>이 워크시트의 표시 옵션</legend>",
    "<legend>수식</legend>", "<legend>일반</legend>", "<legend>Lotus 호환성</legend>",
    "<legend>잘라내기, 복사, 붙여넣기</legend>", "<legend>파일 열기 기본 설정</legend>",
    "<legend>펜</legend>", "<legend>이미지 크기 및 품질</legend>", "<legend>슬라이드 쇼</legend>", "<legend>인쇄</legend>",
    'id="sheet-opt-enter-enabled"', 'id="sheet-opt-auto-decimal"', 'id="sheet-opt-show-formulas"',
    'id="sheet-opt-gridline-color"', 'id="sheet-opt-calc-threads"', 'id="sheet-opt-1904-date"',
    'id="sheet-opt-chart-name-hover"', 'id="sheet-opt-scroll-bars"', 'name="sheet-opt-objects-mode"',
    'id="slide-opt-select-word"', 'id="slide-opt-slide-paste"', 'id="slide-opt-open-with"',
    'id="slide-opt-image-quality"', 'id="slide-opt-image-resolution"', 'id="slide-opt-open-view"',
    'id="slide-opt-chart-props-new"', 'id="slide-opt-show-popup-toolbar"', 'id="slide-opt-print-while-working"',
  ]) assert.ok(html.includes(text), text);
  for (const token of ["--options-adv-label-width: 240px;", "--options-adv-sub-indent: 21px;", "--options-adv-mail-height: 72px;"]) {
    assert.ok(tokens.includes(token), token);
  }
  assert.equal(tokens.includes("--options-adv-number-width"), false, "number fields use the shared sm token");
  assert.ok(css.includes('[data-sheet-opt-panel="advanced"]'));
  assert.ok(css.includes('[data-slide-opt-panel="advanced"]'));
  assert.ok(css.includes("var(--options-adv-label-width)"));
  assert.ok(css.includes("var(--control-width-xl)"));
  assert.ok(options.includes("normalizeSheetAdvanced"));
  assert.ok(options.includes("normalizeSlideAdvanced"));
  assert.ok(options.includes("SHEET_ADV_DEFAULTS"));
  assert.ok(options.includes("SLIDE_ADV_DEFAULTS"));
  assert.ok(view.includes("__CONSORSOFFICE_SHEET_VIEW_OPTIONS_LIVE__"));
  assert.ok(view.includes("setFormulasShown"));
  assert.ok(view.includes("setHeadingsShown"));
  assert.ok(view.includes("setFormulaBarShown"));
});
