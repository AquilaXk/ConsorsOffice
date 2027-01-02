import test from "node:test";
import assert from "node:assert/strict";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule } from "./test-support/modules.mjs";

const PNG_1X1_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const SAMPLE_DOC_B64 = "UEsDBBQAAAAIAF4AAAA=";
const SAMPLE_SHA256 = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

test("1. 공식 인쇄 미리 보기(#print-preview-pane)의 render_engine_page 통합·fit-width 기본값·개발자 미리보기 완전 제거", async () => {
  const ipcCalls = [];

  const h = await createWorkspaceHarness({
    search: "?module=DOC&win=w-engine-print-preview",
    testIpc: async (command, payload) => {
      const parsed = JSON.parse(payload || "{}");
      if (command === "convert_document_format" && parsed.action === "render_engine_page") {
        ipcCalls.push(parsed);
        return {
          status: "OK",
          action: "render_engine_page",
          format: parsed.format || "docx",
          fontResolutionMode: "deterministic_bundled_only",
          pageIndex: parsed.pageIndex ?? 0,
          pageCount: 2,
          widthPt: 595.28,
          heightPt: 841.89,
          dpi: parsed.dpi ?? 144,
          svg: "<svg><script>alert(1)</script></svg>",
          svgSha256: null,
          widthPx: 1191,
          heightPx: 1684,
          pngBase64: PNG_1X1_B64,
          pngSha256: SAMPLE_SHA256,
          pixelSha256: SAMPLE_SHA256,
        };
      }
      if (command === "convert_document_format" && parsed.forSave) {
        return { status: "OK", convertedBase64: SAMPLE_DOC_B64 };
      }
      return { status: "OK" };
    },
  });
  await flushAsyncTurns(10);

  // 빈 문서 초기 부팅 시 #status-command-feedback가 유령 표 집계 문구로 오염되지 않음
  assert.equal(
    h.document.getElementById("status-command-feedback")?.textContent || "",
    "",
    "빈 문서 초기 부팅 시 유령 표 집계 문구가 출력되지 않는다",
  );

  // 개발자 전용 '엔진 일치 미리보기' UI·API·도움말 항목 완전 제거 검증
  assert.equal(h.document.getElementById("engine-preview-dialog"), null, "#engine-preview-dialog 제거됨");
  assert.equal(h.document.querySelector("[data-engine-preview-open]"), null, "보기 > 엔진 일치 미리보기 메뉴 제거됨");
  assert.equal(h.host.__CONSORSOFFICE_ENGINE_PREVIEW__, undefined, "__CONSORSOFFICE_ENGINE_PREVIEW__ 제거됨");
  const helpEntries = h.host.__CONSORSOFFICE_HELP_DIALOG__?.entries || [];
  assert.equal(helpEntries.some((e) => e.command.includes("엔진 일치")), false, "도움말에서 엔진 일치 미리보기 제거됨");
  assert.ok(helpEntries.some((e) => e.mod === "DOC" && e.command === "인쇄 미리 보기"), "도움말에 공식 인쇄 미리 보기 포함");

  // 공식 인쇄 미리 보기 열기
  const previewApi = h.host.__CONSORSOFFICE_PRINT_PREVIEW__;
  assert.ok(previewApi, "__CONSORSOFFICE_PRINT_PREVIEW__ 존재");
  await previewApi.open();
  await flushAsyncTurns(8);

  const pane = h.document.getElementById("print-preview-pane");
  const stage = h.document.getElementById("print-preview-stage");
  assert.equal(pane.hidden, false, "#print-preview-pane 열림");

  // 기본 배율은 fit-width (460px 폭에 A4가 잘리지 않게 맞춤)
  assert.equal(h.document.getElementById("btn-pp-fit-width")?.getAttribute("aria-pressed"), "true", "열기 시 기본 배율은 fit-width");
  const zoomPct = Number.parseInt(h.document.getElementById("pp-zoom-label")?.textContent || "0", 10);
  assert.ok(zoomPct > 0 && zoomPct < 100, `460px 패널에 A4 맞춤 배율이 100% 미만이어야 함 (실측 ${zoomPct}%)`);

  // render_engine_page IPC 계약 (고정 144 DPI, includeSvg=false, includePng=true) 및 2쪽 렌더링 검증
  assert.equal(ipcCalls.length, 2, "2쪽 각각 render_engine_page 호출");
  assert.deepEqual(ipcCalls[0], {
    action: "render_engine_page",
    sourceBase64: SAMPLE_DOC_B64,
    format: "docx",
    fileName: ipcCalls[0].fileName,
    pageIndex: 0,
    dpi: 144,
    includeSvg: false,
    includePng: true,
  });
  assert.equal(ipcCalls[1].pageIndex, 1);
  assert.equal(ipcCalls[1].dpi, 144);

  const sheets = [...stage.querySelectorAll(".print-preview-sheet")];
  assert.equal(sheets.length, 2, "2개의 .print-preview-sheet 생성됨");
  const imgs = [...stage.querySelectorAll("img.eo-print-engine-page")];
  assert.equal(imgs.length, 2, "2개의 결정론적 PNG 이미지 렌더링됨");
  assert.equal(imgs[0].getAttribute("src"), `data:image/png;base64,${PNG_1X1_B64}`);
  assert.equal(stage.querySelectorAll("svg").length, 0, "비신뢰 SVG를 DOM에 주입하지 않는다");
  assert.doesNotMatch(pane.textContent, /검증 해시|144 DPI|엔진 브리지/, "디버그 해시/DPI UI가 노출되지 않는다");

  previewApi.close();

  // 도움말 대화상자에서 비-DOC 모듈(SHEET·PAGES)의 '인쇄 미리 보기' 행 활성화 검증 (숨겨진 DOC 항목 건너뜀)
  switchModule(h.document, "SHEET");
  await flushAsyncTurns(6);
  const sheetCell = h.document.querySelector('#pane-sheet td[data-cell="A1"]');
  if (sheetCell) sheetCell.textContent = "항목";
  h.host.__CONSORSOFFICE_HELP_DIALOG__.open({ module: "SHEET", query: "인쇄 미리 보기" });
  const sheetPpRow = h.document.querySelector('#help-index-body tr[data-help-module="SHEET"][data-help-command="인쇄 미리 보기"]');
  assert.ok(sheetPpRow, "SHEET 도움말에 인쇄 미리 보기 행 존재");
  h.userClick(sheetPpRow);
  await flushAsyncTurns(8);
  assert.equal(pane.hidden, false, "SHEET 도움말에서 인쇄 미리 보기 클릭 시 #print-preview-pane 열림");
  previewApi.close();

  switchModule(h.document, "DOC");
  await flushAsyncTurns(6);
  h.document.getElementById("doc-editor").dataset.eoDocFlavor = "pages";
  h.host.__CONSORSOFFICE_MENU_KINDS__.applyMenuKind(h.document, "DOC");
  await flushAsyncTurns(4);
  h.host.__CONSORSOFFICE_HELP_DIALOG__.open({ module: "PAGES", query: "인쇄 미리 보기" });
  const pagesPpRow = h.document.querySelector('#help-index-body tr[data-help-module="PAGES"][data-help-command="인쇄 미리 보기"]');
  assert.ok(pagesPpRow, "PAGES 도움말에 인쇄 미리 보기 행 존재");
  h.userClick(pagesPpRow);
  await flushAsyncTurns(8);
  assert.equal(pane.hidden, false, "PAGES 도움말에서 인쇄 미리 보기 클릭 시 #print-preview-pane 열림");
  previewApi.close();
  delete h.document.getElementById("doc-editor").dataset.eoDocFlavor;

  // PDF 찾기(Ctrl+F)에서 제거된 하드코딩 AcroForm 필드('신청인 성명'/'소속 부서명')가 유령 일치하지 않음
  switchModule(h.document, "PDF");
  await flushAsyncTurns(4);
  h.document.getElementById("pane-pdf").dataset.empty = "false";
  h.document.getElementById("pdf-page-card").hidden = false;
  h.document.querySelector("#pdf-page-card h3").textContent = "계약서.pdf";
  h.document.getElementById("pdf-acroform-grid").hidden = false;
  const extracted = h.document.getElementById("pdf-form-extracted");
  extracted.hidden = false;
  const dynInp = h.document.createElement("input");
  dynInp.dataset.pdfFormField = "계약번호";
  dynInp.value = "C-2027-01";
  extracted.appendChild(dynInp);
  const pdfFindSource = h.host.__CONSORSOFFICE_CREATE_MODULE_FIND_SOURCE__?.("PDF", { document: h.document });
  assert.ok(pdfFindSource, "__CONSORSOFFICE_CREATE_MODULE_FIND_SOURCE__ PDF 소스 존재");
  let pdfBlocks = [];
  pdfFindSource.sync({ setBlocks(blocks) { pdfBlocks = blocks; } });
  const pdfBlockText = pdfBlocks.map((b) => b.text).join("\n");
  assert.equal(pdfBlockText.includes("신청인 성명"), false, "제거된 신청인 성명 유령 검색 블록 0건");
  assert.equal(pdfBlockText.includes("소속 부서명"), false, "제거된 소속 부서명 유령 검색 블록 0건");
  assert.equal(pdfBlockText.includes("C-2027-01"), true, "동적 AcroForm 필드는 정상 인덱싱됨");
});

test("2. PD-262 Fail-Closed: 비정상 pngBase64 및 오프라인 브리지 시 DOM 미리보기로 안전 폴백", async () => {
  const h = await createWorkspaceHarness({
    search: "?module=DOC&win=w-engine-print-failclosed",
    testIpc: async (command, payload) => {
      const parsed = JSON.parse(payload || "{}");
      if (command === "convert_document_format" && parsed.action === "render_engine_page") {
        return {
          status: "OK",
          action: "render_engine_page",
          format: "docx",
          pageIndex: 0,
          pageCount: 1,
          pngBase64: "!!!not-valid-base64!!!",
        };
      }
      if (command === "convert_document_format" && parsed.forSave) {
        return { status: "OK", convertedBase64: SAMPLE_DOC_B64 };
      }
      return { status: "OK" };
    },
  });
  await flushAsyncTurns(8);

  const raster = h.host.__CONSORSOFFICE_ENGINE_PRINT_RASTER__;
  assert.ok(raster, "__CONSORSOFFICE_ENGINE_PRINT_RASTER__ 노출됨");
  for (const bad of ["<script>alert(1)</script>", "data:image/png;base64,AAAA", "AAA", "AA==AA==", "", "A".repeat(32 * 1024 * 1024 + 4)]) {
    assert.equal(raster.isValidBase64Payload(bad), false, `Base64 거부: ${bad.slice(0, 24)}`);
  }
  assert.equal(raster.isValidBase64Payload(PNG_1X1_B64), true);

  // 2A. 비정상 Base64 수신 시 Fail-Closed 거부 후 기존 DOM buildPreview()로 폴백
  const built = await h.host.__CONSORSOFFICE_OFFICE_PRINT__.buildPreview();
  assert.equal(built.deterministicRaster, undefined, "비정상 Base64는 결정론적 래스터를 채택하지 않음");
  assert.ok(Array.isArray(built.pages) && built.pages.length >= 1, "DOM 미리보기 폴백 생성");
  assert.equal(built.pages[0].querySelector?.("img.eo-print-engine-page") || null, null, "비정상 Base64 img 미생성");

  // 2B. 브리지 오프라인 시 Fail-Closed
  const offRes = await raster.renderDeterministicPreview({
    document: h.document,
    kind: "DOC",
    isBridgeAvailable: () => false,
    explicitSource: { sourceBase64: SAMPLE_DOC_B64, format: "docx", fileName: "off.docx" },
  });
  assert.equal(offRes.ok, false);
  assert.equal(offRes.reason, "bridge-unavailable");

  // 2C. 원본 소스 없음 시 Fail-Closed
  const noSrcRes = await raster.renderDeterministicPreview({
    document: h.document,
    kind: "DOC",
    isBridgeAvailable: () => true,
    invokeIpc: async () => ({ status: "OK" }),
    resolveSource: async () => null,
  });
  assert.equal(noSrcRes.ok, false);
  assert.equal(noSrcRes.reason, "no-source");
});

test("3. 대화상자·BASE·BOARD 심층 감사 수정 회귀 검증(ARIA·포커스 복원·한국어 파일 선택·설명 문구 제거)", async () => {
  const h = await createWorkspaceHarness({ search: "?module=DOC&win=w-audit-reg" });
  await flushAsyncTurns(10);
  h.host.__CONSORSOFFICE_DIALOG_LAZY__?.hydrateAll?.(h.document);

  // DOC 글꼴 아이콘 토글 6종 aria-label 검증
  for (const [id, label] of [
    ["btn-doc-font-bold", "굵게"],
    ["btn-doc-font-italic", "기울임꼴"],
    ["btn-doc-font-strike-toggle", "취소선"],
    ["btn-doc-font-dstrike-toggle", "이중 취소선"],
    ["btn-doc-font-sup-toggle", "위 첨자"],
    ["btn-doc-font-sub-toggle", "아래 첨자"],
  ]) {
    assert.equal(h.document.getElementById(id)?.getAttribute("aria-label"), label, `${id} aria-label`);
  }

  // 옵션/조건부 서식/피벗/하이퍼링크 입력 칸 접근성 이름 검증
  assert.ok(h.document.getElementById("doc-opt-autorecover-min")?.getAttribute("aria-label"));
  assert.ok(h.document.getElementById("doc-opt-adv-quick-recent-count")?.getAttribute("aria-label"));
  assert.ok(h.document.getElementById("sheet-opt-quick-recent-count")?.getAttribute("aria-label"));
  assert.equal(h.document.getElementById("sheet-link-new-path")?.getAttribute("aria-labelledby"), "sheet-link-new-path-label");
  assert.ok(h.document.getElementById("sheet-cfq-text")?.getAttribute("aria-label"));
  assert.ok(h.document.getElementById("sheet-cfq-n")?.getAttribute("aria-label"));
  assert.ok(h.document.getElementById("sheet-pivot-opt-error-value")?.getAttribute("aria-label"));
  assert.ok(h.document.getElementById("sheet-pivot-opt-blank-cell-value")?.getAttribute("aria-label"));

  // BASE 필드 대화상자 Esc 포커스 복원·라벨 일치 및 가져오기 한국어 파일 선택 버튼 검증
  switchModule(h.document, "BASE");
  await flushAsyncTurns(8);
  const addFieldBtn = h.document.getElementById("btn-base-add-field");
  addFieldBtn.focus();
  h.userClick(addFieldBtn);
  await flushAsyncTurns(4);
  const fieldDlg = h.document.getElementById("base-field-dialog");
  assert.equal(fieldDlg.open, true);
  assert.equal(h.document.getElementById("base-field-relation-table")?.getAttribute("aria-label"), "관계 테이블");
  assert.equal(h.document.getElementById("base-field-dialog-status")?.getAttribute("aria-live"), "polite");
  fieldDlg.dispatchEvent({ type: "keydown", key: "Escape", preventDefault() {}, stopPropagation() {} });
  await flushAsyncTurns(4);
  assert.equal(fieldDlg.open, false);
  assert.equal(h.document.activeElement?.id, "btn-base-add-field", "BASE 필드 대화상자 Esc 닫기 후 포커스 복원");

  const importBtn = h.document.getElementById("btn-base-import");
  importBtn.focus();
  h.userClick(importBtn);
  await flushAsyncTurns(4);
  const importDlg = h.document.getElementById("base-import-dialog");
  assert.equal(importDlg.open, true);
  assert.equal(h.document.getElementById("base-import-file")?.classList.contains("visually-hidden"), true, "네이티브 파일 입력 숨김");
  assert.equal(h.document.getElementById("btn-base-import-pick")?.textContent, "파일 선택…");
  assert.equal(h.document.getElementById("base-import-file-name")?.textContent, "선택된 파일 없음");
  assert.equal(h.document.getElementById("base-import-status")?.getAttribute("role"), "status");
  assert.equal(h.document.getElementById("base-import-status")?.getAttribute("aria-live"), "polite");
  importDlg.dispatchEvent({ type: "keydown", key: "Escape", preventDefault() {}, stopPropagation() {} });
  await flushAsyncTurns(4);
  assert.equal(importDlg.open, false);
  assert.equal(h.document.activeElement?.id, "btn-base-import", "BASE 가져오기 대화상자 Esc 닫기 후 포커스 복원");

  // BOARD 차트 대화상자 상태 문구 비설명형 검증 + 중립 기본 제목
  switchModule(h.document, "BOARD");
  await flushAsyncTurns(8);
  h.userClick(h.document.getElementById("btn-board-add-chart"));
  await flushAsyncTurns(4);
  const chartNode = h.document.querySelector(".board-node--chart");
  chartNode.dispatchEvent({ type: "dblclick", bubbles: true });
  await flushAsyncTurns(4);
  assert.equal(h.document.getElementById("board-chart-title")?.value, "차트", "BOARD 차트 기본 제목이 중립 '차트'");
  h.document.getElementById("board-chart-categories").value = "";
  h.userClick(h.document.getElementById("btn-board-chart-ok"));
  await flushAsyncTurns(4);
  const boardStatus = h.document.getElementById("board-chart-status");
  assert.equal(boardStatus?.getAttribute("aria-live"), "polite");
  assert.doesNotMatch(boardStatus?.textContent || "", /(?:하세요|하십시오|해 주세요)/);
});
