import assert from "node:assert/strict";
import test from "node:test";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { makeFixtureFile, pickFile } from "./test-support/fixture-files.mjs";
import { studioItem } from "./test-support/modules.mjs";
import { open, answer } from "./test-support/copilot-open.mjs";
import { reviewButton } from "./test-support/copilot-accept.mjs";

// PD-573: PDF 주석·페이지 회전 실행 모드. 기존 PDF 편집기가 지원하는 범위(형광펜·밑줄, 결재 스탬프, 워터마크, 문서 전체 회전)만
// 코파일럿 미리보기·수락·거절·실행 취소 흐름에 연결하고, 거절과 실행 취소가 DOM과 저장 결과를 되돌리는지 확인한다.

const PDF_MODEL = { title: "계약서", blocks: [{ type: "paragraph", runs: [{ text: "제1조 목적" }] }] };
const valueOf = (document, id) => document.getElementById(id)?.value ?? "";
const textOf = (document, id) => document.getElementById(id)?.textContent ?? "";

async function openPdfWithShell() {
  const calls = [];
  const state = (extra = {}) => ({ pages: 3, sources: 1, turn: 0, stamp: null, watermark: null, ...extra });
  const shellCommands = {
    report_menu_state: () => null,
    take_pending_open: () => null,
    report_window_state: () => null,
    pdf_edit_open: (args) => {
      calls.push({ name: "pdf_edit_open", args });
      return state();
    },
    pdf_edit_apply: (args) => {
      calls.push({ name: "pdf_edit_apply", args });
      return state();
    },
    pdf_edit_split_merge: () => ({ action: "cancelled", count: 0, ...state() }),
    pdf_edit_save: (args) => {
      calls.push({ name: "pdf_edit_save", args });
      return { status: "saved", name: "계약서-편집.pdf", bytes: 4096, pages: 3 };
    },
  };
  const queue = [];
  const h = await open({
    module: "PDF",
    motion: false,
    shellCommands,
    run: () => answer(queue.shift() || []),
  });
  await pickFile(h.document, makeFixtureFile("계약서.pdf", PDF_MODEL));
  await flushAsyncTurns(12);
  const send = async (operations) => {
    queue.push(operations);
    await h.send("PDF를 편집해 주세요");
  };
  const accept = async () => {
    h.userClick(reviewButton(h.document, "accept"));
    await flushAsyncTurns(14);
  };
  const reject = async () => {
    h.userClick(reviewButton(h.document, "reject"));
    await flushAsyncTurns(10);
  };
  const save = async () => {
    h.userClick(studioItem(h.document, "studio-save"));
    await flushAsyncTurns(14);
  };
  const appliedOps = () => calls.filter((c) => c.name === "pdf_edit_apply").map((c) => c.args.op);
  return { ...h, calls, send, accept, reject, save, appliedOps };
}

test("PDF 주석 추가·수정·삭제 제안은 미리보기 뒤 수락해야 반영되고 저장 시 셸로 전달된다", async () => {
  const h = await openPdfWithShell();
  assert.equal(h.calls.filter((c) => c.name === "pdf_edit_open").length, 1, "opened PDF hands bytes to the shell");

  await h.send([
    { op: "pdf.markup", text: "제1조 목적", style: "underline", color: "#90CAF9" },
    { op: "pdf.stamp", text: "승인필" },
    { op: "pdf.watermark", text: "초안" },
  ]);
  assert.equal(valueOf(h.document, "pdf-highlight-input"), "", "preview does not edit the markup annotation");
  assert.equal(textOf(h.document, "pdf-stamp-badge"), "", "preview does not edit the stamp");
  assert.equal(textOf(h.document, "pdf-watermark-layer"), "", "preview does not edit the watermark");
  assert.equal(h.document.querySelectorAll("#copilot-thread .eo-copilot-change").length, 3, "three changes are listed");
  assert.equal(reviewButton(h.document, "accept")?.textContent.trim(), "모두 수락");
  assert.equal(reviewButton(h.document, "reject")?.textContent.trim(), "모두 거절");
  assert.equal(h.appliedOps().length, 0, "nothing reaches the shell before acceptance");

  await h.accept();
  assert.equal(valueOf(h.document, "pdf-highlight-input"), "제1조 목적");
  assert.equal(valueOf(h.document, "pdf-highlight-kind"), "underline");
  assert.equal(valueOf(h.document, "pdf-highlight-color"), "#90CAF9");
  assert.match(textOf(h.document, "pdf-page-card"), /밑줄: '제1조 목적'/);
  assert.equal(textOf(h.document, "pdf-stamp-badge"), "승인필");
  assert.equal(valueOf(h.document, "pdf-watermark-input"), "초안");
  assert.equal(textOf(h.document, "pdf-watermark-layer"), "초안");

  await h.save();
  assert.deepEqual(h.appliedOps(), [
    { kind: "turn", degrees: 0 },
    { kind: "overlay", stamp: "승인필", watermark: "초안" },
    { kind: "markup", text: "제1조 목적", style: "underline", color: "#90CAF9" },
  ]);

  // 수정: 같은 주석의 문구·종류·색과 스탬프 문구를 바꾼다.
  await h.send([
    { op: "pdf.markup", text: "제2조 범위", style: "highlight", color: "#FFFF00" },
    { op: "pdf.stamp", text: "대외비" },
  ]);
  await h.accept();
  assert.equal(valueOf(h.document, "pdf-highlight-input"), "제2조 범위");
  assert.equal(valueOf(h.document, "pdf-highlight-kind"), "highlight");
  assert.equal(valueOf(h.document, "pdf-highlight-color"), "#FFFF00");
  assert.equal(textOf(h.document, "pdf-stamp-badge"), "대외비");
  await h.save();
  assert.deepEqual(h.appliedOps().slice(3), [
    { kind: "turn", degrees: 0 },
    { kind: "overlay", stamp: "대외비", watermark: "초안" },
    { kind: "markup", text: "제2조 범위", style: "highlight", color: "#FFFF00" },
  ]);

  // 삭제: 빈 문구는 주석·스탬프·워터마크를 지운다.
  await h.send([
    { op: "pdf.markup", text: "" },
    { op: "pdf.stamp", text: "" },
    { op: "pdf.watermark", text: "" },
  ]);
  await h.accept();
  assert.equal(valueOf(h.document, "pdf-highlight-input"), "");
  assert.equal(h.document.querySelector("#pdf-page-card .pdf-highlight-badge"), null);
  assert.equal(textOf(h.document, "pdf-stamp-badge"), "");
  assert.equal(valueOf(h.document, "pdf-watermark-input"), "");
  assert.equal(textOf(h.document, "pdf-watermark-layer"), "");
  await h.save();
  assert.deepEqual(h.appliedOps().slice(6), [
    { kind: "turn", degrees: 0 },
    { kind: "overlay", stamp: "", watermark: "" },
    { kind: "markup", text: "", style: "highlight", color: "#FFFF00" },
  ]);
});

test("PDF 페이지 회전 제안은 수락 시 회전 상태를 바꾸고 저장 시 turn으로 전달된다", async () => {
  const h = await openPdfWithShell();
  await h.send([{ op: "pdf.rotate", degrees: 90 }]);
  assert.equal(textOf(h.document, "pdf-rotation-badge"), "회전: 0°", "preview does not rotate");
  assert.equal(reviewButton(h.document, "accept")?.textContent.trim(), "수락");
  assert.equal(h.appliedOps().length, 0);

  await h.accept();
  assert.equal(textOf(h.document, "pdf-rotation-badge"), "회전: 90°");
  assert.equal(h.document.getElementById("pdf-page-card").dataset.rotatedQuarter, "true");
  await h.save();
  assert.deepEqual(h.appliedOps(), [
    { kind: "turn", degrees: 90 },
    { kind: "overlay", stamp: "", watermark: "" },
  ]);

  await h.send([{ op: "pdf.rotate", degrees: -90 }]);
  await h.accept();
  assert.equal(textOf(h.document, "pdf-rotation-badge"), "회전: 0°");
  assert.equal(h.document.getElementById("pdf-page-card").dataset.rotatedQuarter, "false");
  await h.save();
  assert.deepEqual(h.appliedOps().slice(2), [
    { kind: "turn", degrees: 0 },
    { kind: "overlay", stamp: "", watermark: "" },
  ]);
});

test("PDF 주석·회전 제안을 거절하면 화면과 문서가 그대로이고 거절됨으로 표시된다", async () => {
  const h = await openPdfWithShell();
  await h.send([
    { op: "pdf.markup", text: "기존 문구", style: "highlight", color: "#FFFF00" },
    { op: "pdf.rotate", degrees: 90 },
  ]);
  await h.accept();
  assert.equal(valueOf(h.document, "pdf-highlight-input"), "기존 문구");
  assert.equal(textOf(h.document, "pdf-rotation-badge"), "회전: 90°");

  await h.send([
    { op: "pdf.markup", text: "새 문구", style: "underline", color: "#90CAF9" },
    { op: "pdf.stamp", text: "승인필" },
    { op: "pdf.rotate", degrees: -90 },
  ]);
  await h.reject();
  assert.equal(valueOf(h.document, "pdf-highlight-input"), "기존 문구");
  assert.equal(textOf(h.document, "pdf-stamp-badge"), "");
  assert.equal(textOf(h.document, "pdf-rotation-badge"), "회전: 90°");
  assert.match(h.assistants().at(-1).textContent, /거절됨/);
  assert.equal(h.appliedOps().length, 0);
});

test("PDF 제안을 본 뒤 화면 상태가 바뀌면 수락하지 않고 오래된 제안으로 표시한다", async () => {
  const h = await openPdfWithShell();
  await h.send([{ op: "pdf.rotate", degrees: 90 }]);
  h.document.getElementById("btn-pdf-rotate").click();
  await flushAsyncTurns(10);
  assert.equal(textOf(h.document, "pdf-rotation-badge"), "회전: 90°", "manual rotation before acceptance");

  await h.accept();
  assert.equal(textOf(h.document, "pdf-rotation-badge"), "회전: 90°", "stale proposal is not applied on top");
  assert.match(textOf(h.document, "status-command-feedback"), /문서가 바뀌어 적용할 수 없습니다/);
  assert.equal(h.appliedOps().length, 0);
});

test("PDF 주석·스탬프·워터마크·회전 실행 취소는 화면을 되돌리고 다음 저장도 원래 상태를 보낸다", async () => {
  const h = await openPdfWithShell();
  await h.send([
    { op: "pdf.markup", text: "제1조 목적", style: "underline", color: "#90CAF9" },
    { op: "pdf.stamp", text: "승인필" },
    { op: "pdf.watermark", text: "초안" },
    { op: "pdf.rotate", degrees: 90 },
  ]);
  await h.accept();
  assert.equal(valueOf(h.document, "pdf-highlight-input"), "제1조 목적");
  assert.equal(textOf(h.document, "pdf-stamp-badge"), "승인필");
  assert.equal(textOf(h.document, "pdf-watermark-layer"), "초안");
  assert.equal(textOf(h.document, "pdf-rotation-badge"), "회전: 90°");

  const undo = h.assistants().at(-1).querySelector(".eo-copilot-undo-btn");
  assert.ok(undo, "undo chip is shown after acceptance");
  h.userClick(undo);
  await flushAsyncTurns(14);
  assert.equal(valueOf(h.document, "pdf-highlight-input"), "");
  assert.equal(h.document.querySelector("#pdf-page-card .pdf-highlight-badge"), null);
  assert.equal(textOf(h.document, "pdf-stamp-badge"), "");
  assert.equal(valueOf(h.document, "pdf-watermark-input"), "");
  assert.equal(textOf(h.document, "pdf-watermark-layer"), "");
  assert.equal(textOf(h.document, "pdf-rotation-badge"), "회전: 0°");
  assert.match(textOf(h.document, "status-command-feedback"), /실행 취소/);

  await h.save();
  assert.deepEqual(h.appliedOps(), [
    { kind: "turn", degrees: 0 },
    { kind: "overlay", stamp: "", watermark: "" },
  ]);
});

test("PDF 질문 모드는 편집 연산을 적용하지 않는다", async () => {
  const h = await openPdfWithShell();
  h.userClick(h.document.getElementById("btn-copilot-mode"));
  await flushAsyncTurns(4);
  h.userClick(h.document.querySelector('#copilot-mode-menu [data-mode-choice="ask"]'));
  await flushAsyncTurns(4);
  assert.equal(h.document.getElementById("copilot-mode-btn-text").textContent.trim(), "질문");
  await h.send([{ op: "pdf.markup", text: "제1조 목적" }]);
  assert.equal(h.document.querySelector("#copilot-thread .eo-copilot-change"), null);
  assert.equal(valueOf(h.document, "pdf-highlight-input"), "");
  assert.equal(h.appliedOps().length, 0);
});

test("pdf.redact_region과 pdf.fill_form_field는 편집기 메서드가 없으면 Fail-Closed 거부하고 목업 메서드가 있으면 동작한다", async () => {
  const { createWorkspaceHarness } = await import("./webui-dom-harness.mjs");
  const { document, host } = await createWorkspaceHarness({ search: "?module=PDF&win=w-pdf-fail-closed" });
  const makeActions = (pdfEdit) => {
    const restored = [];
    const actions = host.__CONSORSOFFICE_CREATE_COPILOT_ACTIONS__({
      document,
      sheetDataStore: {},
      sheetRowCounts: {},
      slideDeckState: [],
      getActiveModule: () => "PDF",
      getActiveSheetName: () => "Sheet1",
      getActiveSlideIndex: () => 0,
      getSheetController: () => null,
      getWorkspacePanels: () => ({}),
      getPdfEdit: () => pdfEdit,
      activatePane: async () => {},
      captureWorkspaceSnapshot: () => ({ mark: "orig" }),
      restoreWorkspaceSnapshot: async (snap) => { restored.push(snap); },
      commitDeferredUndoSnapshot: () => {},
      performWorkspaceUndo: async () => {},
      getHistoryMutationEpoch: () => 1,
      beginHistoryGroup: () => {},
      endHistoryGroup: () => {},
      noteActivity: () => {},
      extractEditableDocumentText: () => "",
    });
    return { actions, restored };
  };

  // Production reality: pdfEdit lacks addRedactionRegion and setFormFieldValue.
  const prod = makeActions({ pageCount: () => 2, isActive: () => true });
  await assert.rejects(
    () => prod.actions.applyOperations("PDF", "edit", [
      { kind: "pdf.redact_region", page: 1, x: 10, y: 20, width: 100, height: 30 },
    ], "t-redact-fail"),
    /PDF 영구 가리기 기능은 현재 지원하지 않습니다\./,
  );
  assert.equal(prod.restored.length, 1, "rollback runs on Fail-Closed redact error");

  const prodForm = makeActions({});
  await assert.rejects(
    () => prodForm.actions.applyOperations("PDF", "edit", [
      { kind: "pdf.fill_form_field", fieldName: "applicant", value: "홍길동" },
    ], "t-form-fail"),
    /PDF 양식 필드 채우기 기능은 현재 지원하지 않습니다\./,
  );
  assert.equal(prodForm.restored.length, 1, "rollback runs on Fail-Closed form error");

  const prodNull = makeActions(null);
  await assert.rejects(
    () => prodNull.actions.applyOperations("PDF", "edit", [
      { kind: "pdf.redact_region", page: 2, x: 0, y: 0, width: 50, height: 20 },
    ], "t-redact-null"),
    /PDF 영구 가리기 기능은 현재 지원하지 않습니다\./,
  );

  // Unit-test mock path: when methods exist, both operations run and emit locations.
  const redactions = [];
  const fields = [];
  const mocked = makeActions({
    addRedactionRegion: (payload) => redactions.push(payload),
    setFormFieldValue: (name, value) => fields.push({ name, value }),
  });
  const res = await mocked.actions.applyOperations("PDF", "edit", [
    { kind: "pdf.redact_region", page: 2, x: 5, y: 10, width: 80, height: 24 },
    { kind: "pdf.fill_form_field", fieldName: "dept", value: "총무과" },
  ], "t-mock-ok");
  assert.equal(res.applied, true);
  assert.equal(redactions.length, 1);
  assert.equal(redactions[0].page, 2);
  assert.deepEqual(fields, [{ name: "dept", value: "총무과" }]);
  assert.deepEqual(res.locations, [
    { module: "PDF", page: 2, label: "2쪽 영구 가리기" },
    { module: "PDF", label: "양식 필드: dept" },
  ]);
});
