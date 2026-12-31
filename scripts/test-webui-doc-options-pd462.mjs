import test from "node:test";
import assert from "node:assert/strict";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";
import { createRunHarness, p } from "./test-support/doc-run-harness.mjs";

// 파일 ▸ 옵션 ▸ 표시 (PD-462): 항상 화면에 이러한 서식 표시 and 인쇄 옵션 ▸ 배경색 및 이미지 인쇄.

const byId = (h, id) => h.document.getElementById(id);
const run = async (h, cmd) => {
  h.userClick(studioItem(h.document, cmd));
  await flushAsyncTurns(8);
};
const check = (h, id, value) => {
  byId(h, id).checked = value;
};
const confirm = async (h) => {
  h.userClick(byId(h, "btn-doc-opt-ok"));
  await flushAsyncTurns(6);
};
const printedPage = (h) => {
  const page = h.document.createElement("div");
  h.host.__CONSORSOFFICE_DOC_PAGE_OVERLAYS__.renderPrintOverlays(h.document, h.editor, null, [page]);
  return page;
};

test("옵션 opens the 일반 tab first and switching to 표시 shows its official sections, everything off but 단락 표시", async () => {
  const h = await createRunHarness([p("본문")]);
  h.editor.dataset.showParaMarks = "true";
  await run(h, "doc-options");
  const dialog = byId(h, "doc-options-dialog");
  assert.equal(dialog.open, true);
  assert.equal(dialog.querySelector(".dialog-tab").textContent, "일반");
  assert.equal(dialog.querySelector(".dialog-tab.active")?.dataset?.optTab, "general");
  h.userClick(dialog.querySelector('[data-opt-tab="display"]'));
  assert.deepEqual(
    Array.from(dialog.querySelectorAll("legend")).map((l) =>
      l.textContent.trim()
    ),
    [
      "페이지 표시 옵션",
      "화면에 항상 표시할 서식 기호",
      "인쇄 옵션",
      "사용자 인터페이스 옵션",
      "ConsorsOffice 개인 설정",
      "개인 정보 설정",
      "자동 고침 옵션",
      "ConsorsOffice 프로그램에서 맞춤법 검사",
      "DOC에서 맞춤법 검사 및 문법 검사",
      "문서 저장",
      "문서 관리 서버 파일에 대한 오프라인 편집 옵션",
      "캐시 설정",
      "ConsorsOffice 표시 언어",
      "ConsorsOffice 작성 언어 및 교정",
      "다른 사람이 문서에 액세스할 수 있도록 설정",
      "피드백 옵션",
      "응용 프로그램 표시 옵션",
      "문서 표시 옵션",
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
      "리본 메뉴 사용자 지정",
      "빠른 실행 도구 모음 사용자 지정",
      "문서 관련 설정",
    ],
  );
  assert.equal(byId(h, "doc-opt-show-highlight").checked, true);
  assert.equal(byId(h, "doc-opt-tab-marks").checked, false);
  assert.equal(byId(h, "doc-opt-para-marks").checked, true);
  assert.equal(byId(h, "doc-opt-ctrl-marks").checked, false);
  assert.equal(byId(h, "doc-opt-print-background").checked, false);
});

test("단락 표시 and 모든 서식 표시 press the toolbar's own switches", async () => {
  const h = await createRunHarness([p("본문")]);
  await run(h, "doc-options");
  const before = h.editor.dataset.showCtrlMarks === "true";
  check(h, "doc-opt-ctrl-marks", !before);
  await confirm(h);
  assert.equal(h.editor.dataset.showCtrlMarks === "true", !before);
  await run(h, "doc-options");
  assert.equal(byId(h, "doc-opt-ctrl-marks").checked, !before, "the dialog shows the document's state");
});

test("탭 문자 sets the attribute the style sheet reads and 취소 changes nothing", async () => {
  const h = await createRunHarness([p("본문")]);
  const root = h.document.documentElement;
  await run(h, "doc-options");
  check(h, "doc-opt-tab-marks", true);
  h.userClick(byId(h, "doc-options-dialog").querySelector(".dialog-footer [data-dialog-close]"));
  assert.notEqual(root.dataset.eoShowTabMarks, "true");
  await run(h, "doc-options");
  check(h, "doc-opt-tab-marks", true);
  await confirm(h);
  assert.equal(root.dataset.eoShowTabMarks, "true");
  await run(h, "doc-options");
  check(h, "doc-opt-tab-marks", false);
  await confirm(h);
  assert.equal(root.dataset.eoShowTabMarks, "false");
});

test("형광펜 표시 sets the root attribute the highlight rule reads", async () => {
  const h = await createRunHarness([p("본문")]);
  const root = h.document.documentElement;
  assert.equal(root.dataset.eoShowHighlight, "true");
  await run(h, "doc-options");
  check(h, "doc-opt-show-highlight", false);
  await confirm(h);
  assert.equal(root.dataset.eoShowHighlight, "false");
  assert.equal(h.host.__CONSORSOFFICE_DOC_OPTIONS__.showHighlight(), false);
  await run(h, "doc-options");
  assert.equal(byId(h, "doc-opt-show-highlight").checked, false, "the dialog shows the saved value");
  check(h, "doc-opt-show-highlight", true);
  await confirm(h);
  assert.equal(root.dataset.eoShowHighlight, "true");
});

test("배경색 및 이미지 인쇄 is off by default: no page color on the printed pages and none in the PDF payload", async () => {
  const h = await createRunHarness([p("본문")]);
  h.editor.dataset.eoWordMeta = JSON.stringify({ pageColor: "FFF2CC" });
  assert.equal(printedPage(h).style.backgroundColor, "");
  assert.deepEqual(h.host.__CONSORSOFFICE_DOC_OPTIONS__.savePdfField(), {});
});

test("배경색 및 이미지 인쇄 puts the page color on the printed pages and printBackground in the PDF payload", async () => {
  const h = await createRunHarness([p("본문")]);
  h.editor.dataset.eoWordMeta = JSON.stringify({ pageColor: "FFF2CC" });
  await run(h, "doc-options");
  check(h, "doc-opt-print-background", true);
  await confirm(h);
  assert.equal(printedPage(h).style.backgroundColor, "#FFF2CC");
  assert.deepEqual(h.host.__CONSORSOFFICE_DOC_OPTIONS__.savePdfField(), { pdf: { printBackground: true } });
  delete h.editor.dataset.eoWordMeta;
  assert.equal(printedPage(h).style.backgroundColor, "", "a document without a page color prints none");
  await run(h, "doc-options");
  check(h, "doc-opt-print-background", false);
  await confirm(h);
  assert.deepEqual(h.host.__CONSORSOFFICE_DOC_OPTIONS__.savePdfField(), {});
});
