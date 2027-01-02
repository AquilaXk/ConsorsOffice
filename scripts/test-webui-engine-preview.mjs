import test from "node:test";
import assert from "node:assert/strict";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule } from "./test-support/modules.mjs";

const PNG_1X1_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const SAMPLE_DOC_B64 = "UEsDBBQAAAAIAF4AAAA=";
const SAMPLE_SHA256 = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const SAMPLE_SHA256_P2 = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";

test("1. 보기 메뉴 노출 범위 및 IPC 계약(render_engine_page)·쪽 이동·DPI 전환·pixelSha256 표시·복사·Esc 포커스 복원", async () => {
  const ipcCalls = [];
  let copiedText = "";

  const h = await createWorkspaceHarness({
    search: "?module=DOC&win=w-engine-preview",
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
          pageCount: 3,
          widthPt: 595.28,
          heightPt: 841.89,
          dpi: parsed.dpi ?? 96,
          svg: "<svg><script>alert(1)</script></svg>",
          svgSha256: null,
          widthPx: Math.round((595.28 * (parsed.dpi ?? 96)) / 72),
          heightPx: Math.round((841.89 * (parsed.dpi ?? 96)) / 72),
          pngBase64: PNG_1X1_B64,
          pngSha256: SAMPLE_SHA256,
          pixelSha256: parsed.pageIndex === 1 ? SAMPLE_SHA256_P2 : SAMPLE_SHA256,
          layoutLedger: { page_count: 3 },
        };
      }
      if (command === "convert_document_format" && parsed.forSave) {
        return { status: "OK", convertedBase64: SAMPLE_DOC_B64 };
      }
      return { status: "OK" };
    },
  });
  await flushAsyncTurns(10);

  // 클립보드 writeText 목 설치
  h.host.navigator = Object.assign({}, h.host.navigator || {}, {
    clipboard: {
      writeText: async (text) => {
        copiedText = String(text);
      },
    },
  });

  // 보기 메뉴 항목 존재 및 모듈별 표시 검증
  const menuItem = h.document.querySelector('[data-engine-preview-open="true"]');
  assert.ok(menuItem, "보기 > 엔진 일치 미리보기… 메뉴 항목이 존재한다");
  assert.equal(menuItem.querySelector(".md-label")?.textContent, "엔진 일치 미리보기…");
  assert.equal(menuItem.closest("[hidden]"), null, "DOC에서 표시된다");

  for (const mod of ["SHEET", "SLIDE", "HWP"]) {
    switchModule(h.document, mod);
    await flushAsyncTurns(4);
    assert.equal(menuItem.closest("[hidden]"), null, `${mod}에서 표시된다`);
  }
  for (const mod of ["PDF", "BASE", "BOARD"]) {
    switchModule(h.document, mod);
    await flushAsyncTurns(4);
    assert.notEqual(menuItem.closest("[hidden]"), null, `${mod}에서는 숨겨진다`);
  }
  switchModule(h.document, "DOC");
  await flushAsyncTurns(4);

  // 에디터 포커스 상태에서 대화상자 열기
  const editor = h.document.getElementById("doc-editor");
  editor.focus();
  assert.equal(h.document.activeElement?.id, "doc-editor");

  const api = h.host.__CONSORSOFFICE_ENGINE_PREVIEW__;
  assert.ok(api, "__CONSORSOFFICE_ENGINE_PREVIEW__ API 등록됨");

  const openRes = await api.open({
    source: { sourceBase64: SAMPLE_DOC_B64, format: "docx", fileName: "report.docx" },
  });
  await flushAsyncTurns(6);
  assert.equal(openRes.ok, true);

  const dlg = h.document.getElementById("engine-preview-dialog");
  assert.ok(dlg && dlg.open, "#engine-preview-dialog가 열린다");
  assert.equal(dlg.querySelectorAll("p").length, 0, "설명 문단(<p>)이 없다");
  assert.doesNotMatch(dlg.textContent, /(?:하세요|하십시오|해 주세요|클릭해)/);

  // 첫 IPC 요청 계약 검증 (기본 해상도 144 DPI)
  assert.equal(ipcCalls.length, 1);
  assert.deepEqual(ipcCalls[0], {
    action: "render_engine_page",
    sourceBase64: SAMPLE_DOC_B64,
    format: "docx",
    fileName: "report.docx",
    pageIndex: 0,
    dpi: 144,
    includeSvg: false,
    includePng: true,
  });
  assert.equal(api.defaultDpi, 144);
  assert.equal(h.document.getElementById("engine-preview-dpi").value, "144");

  // PNG img 설정 및 비신뢰 SVG 미주입 검증
  const img = h.document.getElementById("engine-preview-img");
  assert.equal(img.getAttribute("alt"), "엔진 일치 페이지 미리보기");
  assert.equal(img.hidden, false);
  assert.equal(img.getAttribute("src"), `data:image/png;base64,${PNG_1X1_B64}`);
  assert.equal(dlg.querySelectorAll("svg").length, 0, "비신뢰 SVG를 DOM에 주입하지 않는다");

  // 쪽 정보 및 버튼 상태 검증
  const pageInfo = h.document.getElementById("engine-preview-page-info");
  const prevBtn = h.document.getElementById("btn-engine-preview-prev");
  const nextBtn = h.document.getElementById("btn-engine-preview-next");
  assert.equal(pageInfo.textContent, "1 / 3");
  assert.equal(prevBtn.disabled, true);
  assert.equal(nextBtn.disabled, false);

  // pixelSha256 앞 12자 + 전체 title + 복사 단추 검증
  const hashEl = h.document.getElementById("engine-preview-hash");
  const copyBtn = h.document.getElementById("btn-engine-preview-copy-hash");
  assert.equal(hashEl.textContent, SAMPLE_SHA256.slice(0, 12));
  assert.equal(hashEl.getAttribute("title"), SAMPLE_SHA256);
  assert.equal(copyBtn.disabled, false);

  h.userClick(copyBtn);
  await flushAsyncTurns(4);
  assert.equal(copiedText, SAMPLE_SHA256, "복사 단추가 전체 64자 pixelSha256을 복사한다");

  // 다음 쪽 이동
  h.userClick(nextBtn);
  await flushAsyncTurns(6);
  assert.equal(ipcCalls.length, 2);
  assert.equal(ipcCalls[1].pageIndex, 1);
  assert.equal(ipcCalls[1].dpi, 144);
  assert.equal(pageInfo.textContent, "2 / 3");
  assert.equal(prevBtn.disabled, false);
  assert.equal(nextBtn.disabled, false);
  assert.equal(hashEl.textContent, SAMPLE_SHA256_P2.slice(0, 12));
  assert.equal(hashEl.getAttribute("title"), SAMPLE_SHA256_P2);

  // 키보드 쪽 넘기기 (ArrowRight/PageDown → 다음, ArrowLeft/PageUp → 이전, select 포커스 시 무시)
  const dpiSel = h.document.getElementById("engine-preview-dpi");
  const stage = h.document.getElementById("engine-preview-stage");
  dlg.dispatchEvent({ type: "keydown", key: "ArrowRight", target: dpiSel, preventDefault() {} });
  await flushAsyncTurns(4);
  assert.equal(ipcCalls.length, 2, "<select> 포커스 중 ArrowRight는 쪽 이동을 방해하지 않음");

  dlg.dispatchEvent({ type: "keydown", key: "ArrowRight", target: stage, preventDefault() {} });
  await flushAsyncTurns(6);
  assert.equal(ipcCalls.length, 3);
  assert.equal(ipcCalls[2].pageIndex, 2);
  assert.equal(pageInfo.textContent, "3 / 3");

  dlg.dispatchEvent({ type: "keydown", key: "PageUp", target: stage, preventDefault() {} });
  await flushAsyncTurns(6);
  assert.equal(ipcCalls.length, 4);
  assert.equal(ipcCalls[3].pageIndex, 1);
  assert.equal(pageInfo.textContent, "2 / 3");

  // 화면 맞춤 ↔ 100% 전환 단추 검증
  const fitBtn = h.document.getElementById("btn-engine-preview-fit");
  assert.ok(fitBtn, "#btn-engine-preview-fit 단추 존재");
  assert.equal(fitBtn.textContent, "맞춤");
  assert.equal(fitBtn.getAttribute("aria-pressed"), "true");
  assert.equal(stage.dataset.fitMode, "fit");

  h.userClick(fitBtn);
  assert.equal(fitBtn.textContent, "100%");
  assert.equal(fitBtn.getAttribute("aria-pressed"), "false");
  assert.equal(stage.dataset.fitMode, "actual");

  h.userClick(fitBtn);
  assert.equal(fitBtn.textContent, "맞춤");
  assert.equal(fitBtn.getAttribute("aria-pressed"), "true");
  assert.equal(stage.dataset.fitMode, "fit");

  // 해상도 전환 (144 -> 96 -> 192 DPI)
  dpiSel.value = "96";
  dpiSel.dispatchEvent({ type: "change", bubbles: true });
  await flushAsyncTurns(6);
  assert.equal(ipcCalls.length, 5);
  assert.equal(ipcCalls[4].pageIndex, 1);
  assert.equal(ipcCalls[4].dpi, 96);

  dpiSel.value = "192";
  dpiSel.dispatchEvent({ type: "change", bubbles: true });
  await flushAsyncTurns(6);
  assert.equal(ipcCalls.length, 6);
  assert.equal(ipcCalls[5].pageIndex, 1);
  assert.equal(ipcCalls[5].dpi, 192);

  // 이전 쪽 이동 (ArrowLeft)
  dlg.dispatchEvent({ type: "keydown", key: "ArrowLeft", target: stage, preventDefault() {} });
  await flushAsyncTurns(6);
  assert.equal(ipcCalls[6].pageIndex, 0);
  assert.equal(pageInfo.textContent, "1 / 3");

  // Esc 닫기 시 포커스 복원
  dlg.dispatchEvent({ type: "keydown", key: "Escape", preventDefault() {}, stopPropagation() {} });
  await flushAsyncTurns(4);
  assert.equal(dlg.open, false);
  assert.equal(h.document.activeElement?.id, "doc-editor", "Esc 닫기 후 이전 포커스 복원");
});

test("2. PD-262 Fail-Closed: 비정상 pngBase64 거부·브리지 미연결·원본 데이터 없음", async () => {
  let mockPng = "<script>alert(1)</script>";
  let bridgeConnected = true;

  const h = await createWorkspaceHarness({
    search: "?module=DOC&win=w-engine-preview-failclosed",
  });
  await flushAsyncTurns(8);

  const preview = h.host.__CONSORSOFFICE_CREATE_ENGINE_PREVIEW__({
    document: h.document,
    isBridgeAvailable: () => bridgeConnected,
    invokeIpc: async () => ({
      status: "OK",
      format: "docx",
      pageIndex: 0,
      pageCount: 1,
      pngBase64: mockPng,
      pixelSha256: SAMPLE_SHA256,
    }),
  });

  // 2A. 악의적/비정상 Base64 거부
  for (const bad of ["<script>alert(1)</script>", "data:image/png;base64,AAAA", "AAA", "AA==AA==", "", "A".repeat(32 * 1024 * 1024 + 4)]) {
    assert.equal(preview.isValidBase64Payload(bad), false, `Base64 거부: ${bad.slice(0, 24)}`);
  }
  assert.equal(preview.isValidBase64Payload(PNG_1X1_B64), true);

  mockPng = "!!!not-valid-base64!!!";
  const badRes = await preview.open({
    source: { sourceBase64: SAMPLE_DOC_B64, format: "docx", fileName: "bad.docx" },
  });
  assert.equal(badRes.ok, false);
  assert.equal(badRes.reason, "invalid-png-base64");
  const img = h.document.getElementById("engine-preview-img");
  assert.equal(img.hidden, true, "비정상 Base64 시 이미지 숨김");
  assert.equal(img.getAttribute("src"), null, "비정상 Base64 시 src 미설정");
  assert.equal(h.document.getElementById("engine-preview-status").textContent, "유효하지 않은 이미지 데이터");
  preview.close();

  // 2B. 브리지 미연결 Fail-Closed
  bridgeConnected = false;
  const offRes = await preview.open({
    source: { sourceBase64: SAMPLE_DOC_B64, format: "docx", fileName: "offline.docx" },
  });
  assert.equal(offRes.ok, false);
  assert.equal(offRes.reason, "bridge-unavailable");
  assert.equal(h.document.getElementById("engine-preview-status").textContent, "엔진 브리지 미연결");
  assert.equal(img.hidden, true);
  preview.close();

  // 2C. 원본 소스 바이너리 미보유 Fail-Closed
  bridgeConnected = true;
  const noSourcePreview = h.host.__CONSORSOFFICE_CREATE_ENGINE_PREVIEW__({
    document: h.document,
    isBridgeAvailable: () => true,
    invokeIpc: async () => ({ status: "OK" }),
    resolveSource: async () => null,
  });
  const missingRes = await noSourcePreview.open();
  assert.equal(missingRes.ok, false);
  assert.equal(missingRes.reason, "no-source");
  assert.equal(h.document.getElementById("engine-preview-status").textContent, "원본 문서 데이터 없음");
  noSourcePreview.close();
});

test("3. 대화상자·BASE·BOARD 심층 감사 수정 회귀 검증(ARIA·포커스 복원·설명 문구 제거)", async () => {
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

  // BASE 필드 대화상자 Esc 포커스 복원·라벨 일치 및 가져오기 상태 ARIA 검증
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
  assert.equal(h.document.getElementById("base-import-status")?.getAttribute("role"), "status");
  assert.equal(h.document.getElementById("base-import-status")?.getAttribute("aria-live"), "polite");
  importDlg.dispatchEvent({ type: "keydown", key: "Escape", preventDefault() {}, stopPropagation() {} });
  await flushAsyncTurns(4);
  assert.equal(importDlg.open, false);
  assert.equal(h.document.activeElement?.id, "btn-base-import", "BASE 가져오기 대화상자 Esc 닫기 후 포커스 복원");

  // BOARD 차트 대화상자 상태 문구 비설명형 검증
  switchModule(h.document, "BOARD");
  await flushAsyncTurns(8);
  h.userClick(h.document.getElementById("btn-board-add-chart"));
  await flushAsyncTurns(4);
  const chartNode = h.document.querySelector(".board-node--chart");
  chartNode.dispatchEvent({ type: "dblclick", bubbles: true });
  await flushAsyncTurns(4);
  h.document.getElementById("board-chart-categories").value = "";
  h.userClick(h.document.getElementById("btn-board-chart-ok"));
  await flushAsyncTurns(4);
  const boardStatus = h.document.getElementById("board-chart-status");
  assert.equal(boardStatus?.getAttribute("aria-live"), "polite");
  assert.doesNotMatch(boardStatus?.textContent || "", /(?:하세요|하십시오|해 주세요)/);
});
