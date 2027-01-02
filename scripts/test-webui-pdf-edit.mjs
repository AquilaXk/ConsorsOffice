import test from "node:test";
import assert from "node:assert/strict";
import { createWorkspaceHarness, createWebUiDom, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { makeFixtureFile, pickFile } from "./test-support/fixture-files.mjs";
import { studioItem, commandItem } from "./test-support/modules.mjs";

// The PDF studio on the opened file's own objects (PD-170): in the desktop shell the opened PDF is
// handed to the shell once, the rotation, stamp, watermark, merge and save controls then work on it,
// and a file the shell refuses leaves the old text-model behaviour untouched. The shell is a stub
// that records its calls; the Rust side has its own tests (`pdf_edit_*`).

const feedback = (document) => document.getElementById("status-command-feedback").textContent;
const PDF_MODEL = { title: "계약서", blocks: [{ type: "paragraph", runs: [{ text: "제1조 목적" }] }] };

async function createPdfShell({ open, save, splitMerge } = {}) {
  const { sandbox } = await createWebUiDom();
  const cat = sandbox.__CONSORSOFFICE_RIBBON_CATALOG__;
  const offline = sandbox.__CONSORSOFFICE_CREATE_OFFLINE_RPC__({
    getActiveModule: () => "PDF",
    ribbonCategoryTools: cat.RIBBON_CATEGORY_TOOLS,
    ribbonStyleLabels: cat.RIBBON_STYLE_LABELS,
    contextualToolBadges: cat.CONTEXTUAL_TOOL_BADGES,
    moduleSpecs: cat.MODULE_SPECS,
    localRibbonState: cat.createDefaultRibbonState(),
  });
  const calls = [];
  const record = (name, args, answer) => {
    calls.push({ name, args });
    return answer;
  };
  const state = (extra = {}) => ({ pages: 3, sources: 1, turn: 0, stamp: null, watermark: null, ...extra });
  const commands = {
    ipc_dispatch: async (args) => JSON.stringify(await offline[args.command](args.payload)),
    report_menu_state: () => null,
    take_pending_open: () => null,
    report_window_state: () => null,
    save_document_file: (args) => record("save_document_file", args, { status: "saved", name: "텍스트.pdf", bytes: 10 }),
    pdf_edit_open: (args) => {
      calls.push({ name: "pdf_edit_open", args });
      if (open) return open(args);
      return state();
    },
    pdf_edit_apply: (args) => record("pdf_edit_apply", args, state()),
    pdf_edit_split_merge: (args) =>
      record("pdf_edit_split_merge", args, splitMerge ? splitMerge() : { action: "merged", count: 2, pages: 7, ...state({ pages: 7 }) }),
    pdf_edit_save: (args) =>
      record("pdf_edit_save", args, save ? save() : { status: "saved", name: "계약서-편집.pdf", bytes: 4096, pages: 3 }),
  };
  const harness = await createWorkspaceHarness({ search: "?module=PDF&win=w-pdf", shellCommands: commands });
  const named = (name) => calls.filter((c) => c.name === name);
  return { ...harness, calls, named };
}

const open = (document) => pickFile(document, makeFixtureFile("계약서.pdf", PDF_MODEL));

test("an opened PDF is handed to the shell once, as base64 of its own bytes", async () => {
  const { document, named } = await createPdfShell();
  await open(document);
  const calls = named("pdf_edit_open");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].args.fileName, "계약서.pdf");
  const bytes = Buffer.from(calls[0].args.base64, "base64").toString("utf8");
  assert.ok(bytes.startsWith("EOFIXTURE:"), "the bytes the page read");
  assert.match(feedback(document), /원본 PDF 편집 사용 \(3페이지 · 그림·글꼴·배치 보존\)/);
});

test("saving sends the page's rotation and overlay first and writes through the shell, not the text model", async () => {
  const { document, named, userClick, calls } = await createPdfShell();
  await open(document);
  userClick(document.getElementById("btn-pdf-rotate"));
  await flushAsyncTurns(12);
  assert.equal(document.getElementById("pdf-rotation-badge").textContent, "회전: 90°");

  userClick(studioItem(document, "studio-save"));
  await flushAsyncTurns(12);

  assert.deepEqual(named("pdf_edit_apply").map((c) => c.args), [
    { op: { kind: "turn", degrees: 90 } },
    { op: { kind: "overlay", stamp: "", watermark: "" } },
  ]);
  assert.equal(named("pdf_edit_save").length, 1);
  assert.equal(named("save_document_file").length, 0, "the text model is not saved over the original");
  const order = calls.map((c) => c.name).filter((n) => n.startsWith("pdf_edit_"));
  assert.deepEqual(order, ["pdf_edit_open", "pdf_edit_apply", "pdf_edit_apply", "pdf_edit_save"]);
  assert.match(feedback(document), /문서 저장 완료 \(계약서-편집\.pdf · 4096B · 3페이지 · 원본 PDF의 그림·글꼴·배치 보존\)/);
});

test("what the saved file does not keep of the original is shown beside the save result", async () => {
  const warnings = ["지원하지 않는 주석 2개는 저장하지 못했습니다 (Square 2).", "태그 구조 트리(접근성 정보)는 저장하지 않았습니다."];
  const { document, userClick } = await createPdfShell({ save: () => ({ status: "saved", name: "계약서-편집.pdf", bytes: 4096, pages: 3, warnings }) });
  await open(document);
  userClick(studioItem(document, "studio-save"));
  await flushAsyncTurns(12);
  assert.match(feedback(document), /문서 저장 완료 \(계약서-편집\.pdf · 4096B · 3페이지 · 원본 PDF의 그림·글꼴·배치 보존\) · 참고: 지원하지 않는 주석 2개는 저장하지 못했습니다 \(Square 2\)\. 태그 구조 트리\(접근성 정보\)는 저장하지 않았습니다\./);

  const clean = await createPdfShell();
  await open(clean.document);
  clean.userClick(studioItem(clean.document, "studio-save"));
  await flushAsyncTurns(12);
  assert.doesNotMatch(feedback(clean.document), /참고:/, "an answer without warnings adds nothing");
});

test("a split tells what its files do not keep", async () => {
  const { document, userClick } = await createPdfShell({ splitMerge: () => ({ action: "split", count: 2, pages: 2, sources: 1, turn: 0, stamp: null, watermark: null, warnings: ["문서 스크립트는 보안을 위해 저장하지 않았습니다."] }) });
  await open(document);
  userClick(commandItem(document, "pdf-mod-splitmerge"));
  await flushAsyncTurns(12);
  choose(document, "each", "");
  userClick(document.getElementById("btn-pdf-splitmerge-run"));
  await flushAsyncTurns(12);
  assert.match(badgeOf(document), /페이지마다 2개 파일로 나누어 저장했습니다 · 참고: 문서 스크립트는 보안을 위해 저장하지 않았습니다\./);
});

test("the stamp and watermark the apply button put on the card are what the shell lays over the pages", async () => {
  const { document, named, userClick } = await createPdfShell();
  await open(document);
  const select = document.getElementById("pdf-stamp-select");
  select.value = "대외비";
  document.getElementById("pdf-watermark-input").value = "초안 · 검토용";
  userClick(document.getElementById("btn-pdf-apply"));
  await flushAsyncTurns(12);
  assert.match(feedback(document), /저장할 때 원본 PDF 위에 겹쳐 씁니다/);

  userClick(studioItem(document, "studio-save"));
  await flushAsyncTurns(12);
  const ops = named("pdf_edit_apply").map((c) => c.args.op);
  assert.deepEqual(ops.at(-1), { kind: "overlay", stamp: "대외비", watermark: "초안 · 검토용" });
});

test("undoing the rotation before a save sends the undone rotation", async () => {
  const { document, named, userClick } = await createPdfShell();
  await open(document);
  userClick(document.getElementById("btn-pdf-rotate"));
  await flushAsyncTurns(12);
  userClick(studioItem(document, "studio-undo"));
  await flushAsyncTurns(12);
  assert.equal(document.getElementById("pdf-rotation-badge").textContent, "회전: 0°");
  userClick(studioItem(document, "studio-save"));
  await flushAsyncTurns(12);
  assert.deepEqual(named("pdf_edit_apply")[0].args, { op: { kind: "turn", degrees: 0 } });
});

test("a cancelled save dialog is reported as a cancel and nothing else is written", async () => {
  const { document, named, userClick } = await createPdfShell({ save: () => ({ status: "cancelled", name: null, bytes: 0, pages: 0 }) });
  await open(document);
  userClick(studioItem(document, "studio-save"));
  await flushAsyncTurns(12);
  assert.equal(named("save_document_file").length, 0);
  assert.match(feedback(document), /문서 저장 취소 \(PDF\)/);
});

test("a failed save says why and is not reported as saved", async () => {
  const { document, userClick } = await createPdfShell({
    save: () => {
      throw { status: "error", message: "디스크 공간이 부족합니다." };
    },
  });
  await open(document);
  userClick(studioItem(document, "studio-save"));
  await flushAsyncTurns(12);
  assert.match(feedback(document), /문서 저장 실패 \(PDF\): 디스크 공간이 부족합니다\./);
});

const dialogOf = (document) => document.getElementById("pdf-splitmerge-dialog");
const badgeOf = (document) => document.querySelector("#pdf-page-card .pdf-splitmerge-badge")?.textContent;

function choose(document, mode, ranges = "") {
  const select = document.getElementById("pdf-splitmerge-mode");
  select.value = mode;
  select.dispatchEvent({ type: "change", target: select });
  document.getElementById("pdf-splitmerge-range").value = ranges;
}

test("페이지 분할·병합 opens the tool dialog on the opened file and merging asks the shell", async () => {
  const { document, named, userClick } = await createPdfShell();
  await open(document);
  userClick(commandItem(document, "pdf-mod-splitmerge"));
  await flushAsyncTurns(12);
  const dialog = dialogOf(document);
  assert.equal(dialog.open, true);
  assert.equal(document.getElementById("pdf-splitmerge-title").textContent, "PDF 병합");
  assert.equal(dialog.querySelector('#pdf-splitmerge-mode option[value="range"]').textContent, "페이지 범위로 나누기");
  assert.equal(dialog.querySelector('#pdf-splitmerge-mode option[value="each"]').textContent, "페이지별로 나누기");
  assert.equal(document.getElementById("pdf-splitmerge-range").getAttribute("aria-label"), "페이지 범위");
  assert.equal(dialog.querySelector('label[for="pdf-merge-files"]').textContent, "병합 파일:");
  assert.equal(dialog.querySelector("#pdf-sm-pane-merge").hidden, false);
  assert.equal(dialog.querySelector("#pdf-sm-pane-split").hidden, true);
  assert.equal(document.getElementById("pdf-page-indicator").textContent, "페이지 1 / 1");
  assert.doesNotMatch(dialog.textContent, /쪽/);
  assert.equal(named("pdf_edit_split_merge").length, 0, "nothing is done before the dialog is confirmed");
  assert.equal(document.getElementById("pdf-splitmerge-mode").value, "merge");
  assert.equal(document.getElementById("pdf-splitmerge-range").disabled, true, "the range field waits for 범위 분할");
  assert.equal(document.getElementById("pdf-splitmerge-error").hidden, true, "no note until something is wrong");
  userClick(document.getElementById("btn-pdf-splitmerge-run"));
  await flushAsyncTurns(12);
  assert.equal(dialog.open, false);
  assert.deepEqual(named("pdf_edit_split_merge").map((c) => c.args), [{ mode: "merge", ranges: null }]);
  assert.match(badgeOf(document), /PDF 2개를 이어 붙였습니다 \(총 7페이지 · 실행 취소로 되돌릴 수 없습니다\)/);
});

test("a range split needs a range, sends the text as typed and reports the files written", async () => {
  const { document, named, userClick } = await createPdfShell({ splitMerge: () => ({ action: "split", count: 3, pages: 9, sources: 1, turn: 0, stamp: null, watermark: null }) });
  await open(document);
  userClick(commandItem(document, "pdf-mod-splitmerge"));
  await flushAsyncTurns(12);
  choose(document, "range", "");
  assert.equal(document.getElementById("pdf-splitmerge-range").disabled, false);
  userClick(document.getElementById("btn-pdf-splitmerge-run"));
  await flushAsyncTurns(6);
  assert.equal(dialogOf(document).open, true, "an empty range keeps the dialog open");
  assert.equal(document.getElementById("pdf-splitmerge-error").hidden, false);
  assert.match(document.getElementById("pdf-splitmerge-error").textContent, /페이지 범위를 입력해 주세요/);
  assert.equal(named("pdf_edit_split_merge").length, 0);
  choose(document, "range", " 1-3, 5, 7- ");
  userClick(document.getElementById("btn-pdf-splitmerge-run"));
  await flushAsyncTurns(12);
  assert.deepEqual(named("pdf_edit_split_merge").map((c) => c.args), [{ mode: "range", ranges: "1-3, 5, 7-" }]);
  assert.match(badgeOf(document), /페이지 범위 3개를 파일로 나누어 저장했습니다/);
});

test("a split by page sends no range even if one was typed before the mode changed", async () => {
  const { document, named, userClick } = await createPdfShell({ splitMerge: () => ({ action: "split", count: 3, pages: 3, sources: 1, turn: 0, stamp: null, watermark: null }) });
  await open(document);
  userClick(commandItem(document, "pdf-mod-splitmerge"));
  await flushAsyncTurns(12);
  choose(document, "range", "2-3");
  choose(document, "each", "2-3");
  assert.equal(document.getElementById("pdf-splitmerge-range").disabled, true);
  userClick(document.getElementById("btn-pdf-splitmerge-run"));
  await flushAsyncTurns(12);
  assert.deepEqual(named("pdf_edit_split_merge").map((c) => c.args), [{ mode: "each", ranges: null }]);
  assert.match(badgeOf(document), /페이지마다 3개 파일로 나누어 저장했습니다/);
});

test("cancelling the dialog, its close button and Esc do nothing to the file", async () => {
  for (const how of ["cancel", "x", "esc"]) {
    const { document, named, userClick } = await createPdfShell();
    await open(document);
    userClick(commandItem(document, "pdf-mod-splitmerge"));
    await flushAsyncTurns(12);
    const dialog = dialogOf(document);
    assert.equal(dialog.open, true, how);
    if (how === "cancel") userClick(dialog.querySelector(".dialog-footer [data-dialog-close]"));
    else if (how === "x") userClick(dialog.querySelector(".dialog-title [data-dialog-close]"));
    else {
      dialog.close();
      dialog.dispatchEvent({ type: "close", target: dialog });
    }
    await flushAsyncTurns(12);
    assert.equal(dialog.open, false, how);
    assert.equal(named("pdf_edit_split_merge").length, 0, how);
    assert.match(badgeOf(document), /분할·병합을 취소했습니다/, how);
  }
});

test("a merge the shell cancels or refuses is reported, not mistaken for a merge", async () => {
  const cancelled = await createPdfShell({ splitMerge: () => ({ action: "cancelled", count: 0, pages: 3, sources: 1, turn: 0, stamp: null, watermark: null }) });
  await open(cancelled.document);
  cancelled.userClick(commandItem(cancelled.document, "pdf-mod-splitmerge"));
  await flushAsyncTurns(12);
  cancelled.userClick(cancelled.document.getElementById("btn-pdf-splitmerge-run"));
  await flushAsyncTurns(12);
  assert.match(badgeOf(cancelled.document), /분할·병합을 취소했습니다/);

  const refused = await createPdfShell({ splitMerge: () => { throw { status: "error", message: "페이지 범위를 읽을 수 없습니다." }; } });
  await open(refused.document);
  refused.userClick(commandItem(refused.document, "pdf-mod-splitmerge"));
  await flushAsyncTurns(12);
  choose(refused.document, "range", "x");
  refused.userClick(refused.document.getElementById("btn-pdf-splitmerge-run"));
  await flushAsyncTurns(12);
  assert.match(badgeOf(refused.document), /페이지 분할·병합 실패: 페이지 범위를 읽을 수 없습니다\./);
});

test("a PDF the shell refuses keeps the text model path: the reason is shown and saving is the old save", async () => {
  const { document, named, userClick } = await createPdfShell({
    open: () => {
      throw { status: "error", message: "암호화된 PDF는 편집할 수 없습니다. 암호를 해제한 사본을 만든 뒤 다시 열어 주세요." };
    },
  });
  await open(document);
  assert.match(feedback(document), /원본 PDF 편집 불가: 암호화된 PDF는 편집할 수 없습니다/);
  assert.match(feedback(document), /읽어 온 텍스트만 편집합니다/);
  userClick(document.getElementById("btn-pdf-rotate"));
  await flushAsyncTurns(12);
  userClick(studioItem(document, "studio-save"));
  await flushAsyncTurns(12);
  assert.equal(named("pdf_edit_save").length, 0);
  assert.equal(named("pdf_edit_apply").length, 0);
  assert.equal(named("save_document_file").length, 1, "the old path");
});

test("a second PDF replaces the first one's session, and a refused second one leaves no edit active", async () => {
  let refuse = false;
  const { document, named, userClick } = await createPdfShell({
    open: () => {
      if (refuse) throw { status: "error", message: "한도 초과" };
      return { pages: 2, sources: 1, turn: 0, stamp: null, watermark: null };
    },
  });
  await open(document);
  refuse = true;
  await open(document);
  assert.equal(named("pdf_edit_open").length, 2);
  userClick(studioItem(document, "studio-save"));
  await flushAsyncTurns(12);
  assert.equal(named("pdf_edit_save").length, 0, "the first file's session is not used for the second");
});

test("outside the desktop shell nothing changes: no shell call is made and the apply button works as before", async () => {
  const harness = await createWorkspaceHarness({ search: "?module=PDF&win=w-pdf" });
  const { document, userClick } = harness;
  await pickFile(document, makeFixtureFile("계약서.pdf", PDF_MODEL));
  assert.doesNotMatch(feedback(document), /원본 PDF 편집/);
  userClick(document.getElementById("btn-pdf-apply"));
  await flushAsyncTurns(12);
  assert.doesNotMatch(feedback(document), /겹쳐 씁니다/);
});

test("the error line of the split and merge dialog uses the reference note style, not the blue result style", async () => {
  const { document } = await createWorkspaceHarness({ search: "?module=PDF&win=w-pdf" });
  const note = document.getElementById("pdf-splitmerge-error");
  assert.ok(note.classList.contains("dialog-pdf-note"));
  assert.ok(!note.classList.contains("formula-result"));
  assert.equal(document.querySelector("#pdf-highlight-dialog .dialog-body > p"), null, "the highlight dialog has no note line");
});

test("highlight/underline markup and applicant/department form fields sync to the shell before pdf_edit_save and clear cleanly", async () => {
  const { document, named, userClick } = await createPdfShell();
  await open(document);

  userClick(commandItem(document, "pdf-mod-highlight"));
  await flushAsyncTurns(8);
  document.getElementById("pdf-highlight-text").value = "제1조 목적";
  const kindSel = document.getElementById("pdf-highlight-kind-select");
  kindSel.value = "underline";
  kindSel.dispatchEvent({ type: "change", target: kindSel });
  const colorSel = document.getElementById("pdf-highlight-color-select");
  colorSel.value = "#90CAF9";
  colorSel.dispatchEvent({ type: "change", target: colorSel });
  userClick(document.getElementById("btn-pdf-highlight-apply"));
  await flushAsyncTurns(8);

  const extractedBox = document.getElementById("pdf-form-extracted");
  extractedBox.hidden = false;
  const appInp = document.createElement("input");
  appInp.dataset.pdfFormField = "신청인";
  appInp.value = "홍길동";
  const deptInp = document.createElement("input");
  deptInp.dataset.pdfFormField = "부서";
  deptInp.value = "법무지원팀";
  extractedBox.appendChild(appInp);
  extractedBox.appendChild(deptInp);

  userClick(studioItem(document, "studio-save"));
  await flushAsyncTurns(12);

  assert.deepEqual(named("pdf_edit_apply").map((c) => c.args.op), [
    { kind: "turn", degrees: 0 },
    { kind: "overlay", stamp: "", watermark: "" },
    { kind: "markup", text: "제1조 목적", style: "underline", color: "#90CAF9" },
    { kind: "form", applicant: "홍길동", department: "법무지원팀" },
  ]);

  // Clearing both after they were sent transmits one clearing op each, then goes quiet on a third save.
  document.getElementById("pdf-highlight-input").value = "";
  appInp.value = "";
  deptInp.value = "";
  userClick(studioItem(document, "studio-save"));
  await flushAsyncTurns(12);

  assert.deepEqual(named("pdf_edit_apply").slice(4).map((c) => c.args.op), [
    { kind: "turn", degrees: 0 },
    { kind: "overlay", stamp: "", watermark: "" },
    { kind: "markup", text: "", style: "underline", color: "#90CAF9" },
    { kind: "form", applicant: "", department: "" },
  ]);
});

test("generic AcroForm fields render editable and their changes sync to the shell, then go quiet after save", async () => {
  const { document, named, userClick } = await createPdfShell();
  await pickFile(
    document,
    makeFixtureFile("계약서.pdf", {
      format: "pdf",
      title: "계약서",
      blocks: [{ type: "paragraph", runs: [{ text: "제1조 목적" }] }],
      pdfOutlines: [],
      pdfForm: {
        hasAcroForm: true,
        fieldCount: 2,
        applicant: null,
        department: null,
        fields: [
          { name: "계약 번호", value: "2026-042" },
          { name: "동의", value: "Yes" },
        ],
      },
    })
  );
  await flushAsyncTurns(12);
  const fieldInputs = [...document.querySelectorAll("#pdf-form-extracted input[data-pdf-form-field]")];
  assert.deepEqual(fieldInputs.map((input) => [input.dataset.pdfFormField, input.value]), [
    ["계약 번호", "2026-042"],
    ["동의", "Yes"],
  ]);

  fieldInputs[0].value = "2026-043";
  fieldInputs[0].dispatchEvent({ type: "input", bubbles: true });
  fieldInputs[1].value = "";
  fieldInputs[1].dispatchEvent({ type: "input", bubbles: true });
  userClick(studioItem(document, "studio-save"));
  await flushAsyncTurns(12);
  assert.deepEqual(named("pdf_edit_apply").map((c) => c.args.op), [
    { kind: "turn", degrees: 0 },
    { kind: "overlay", stamp: "", watermark: "" },
    {
      kind: "form",
      applicant: "",
      department: "",
      fields: [
        { name: "계약 번호", value: "2026-043" },
        { name: "동의", value: "" },
      ],
    },
  ]);

  userClick(studioItem(document, "studio-save"));
  await flushAsyncTurns(12);
  assert.deepEqual(named("pdf_edit_apply").slice(3).map((c) => c.args.op), [
    { kind: "turn", degrees: 0 },
    { kind: "overlay", stamp: "", watermark: "" },
  ]);

  // Applying the form summarizes generic extracted fields without printing hardcoded applicant/department labels.
  userClick(document.getElementById("btn-pdf-apply"));
  await flushAsyncTurns(8);
  assert.equal(document.getElementById("pdf-form-status").textContent, "양식 반영 완료 · 양식 필드 2개 / 회전: 0°");
  assert.equal(document.getElementById("pdf-form-applicant"), null, "hardcoded applicant field absent");
  assert.equal(document.getElementById("pdf-form-dept"), null, "hardcoded dept field absent");
});

test("pdfEdit.addRedactionRegion and pdfEdit.setFormFieldValue sync to Rust backend and fail closed on invalid bounds", async () => {
  const { document, host, named, userClick } = await createPdfShell();
  await open(document);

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
    getPdfEdit: () => {
      const bridge = host.__CONSORSOFFICE_DESKTOP_BRIDGE__;
      return host.__CONSORSOFFICE_CREATE_PDF_EDIT__({
        document,
        desktopBridge: bridge,
        getPdfRotationDeg: () => 0,
      });
    },
    activatePane: async () => {},
    captureWorkspaceSnapshot: () => ({}),
    restoreWorkspaceSnapshot: async () => {},
    commitDeferredUndoSnapshot: () => {},
    performWorkspaceUndo: async () => {},
    getHistoryMutationEpoch: () => 1,
    beginHistoryGroup: () => {},
    endHistoryGroup: () => {},
    noteActivity: () => {},
    extractEditableDocumentText: () => "",
  });

  // Directly exercise real pdfEdit instance with active shell session.
  const realPdfEdit = host.__CONSORSOFFICE_CREATE_PDF_EDIT__({
    document,
    desktopBridge: host.__CONSORSOFFICE_DESKTOP_BRIDGE__,
    getPdfRotationDeg: () => 0,
  });
  // Before open(): fail-closed on redaction and unknown form field.
  assert.throws(
    () => realPdfEdit.addRedactionRegion({ page: 1, x: 10, y: 20, width: 80, height: 24 }),
    /원본 PDF 편집 세션이 활성화되어 있지 않아 영구 가리기를 적용할 수 없습니다\./,
  );
  assert.throws(
    () => realPdfEdit.setFormFieldValue("unmatched_field", "val"),
    /원본 PDF 편집 세션이 활성화되어 있지 않아 양식 필드를 채울 수 없습니다\./,
  );

  await realPdfEdit.open("계약서.pdf", new Uint8Array([37, 80, 68, 70, 45, 49, 46, 52]));
  assert.equal(realPdfEdit.isActive(), true);
  assert.equal(realPdfEdit.pageCount(), 3);

  // Invalid redaction bounds fail closed.
  for (const bad of [
    { page: 0, x: 10, y: 20, width: 50, height: 20 },
    { page: 4, x: 10, y: 20, width: 50, height: 20 },
    { page: 1, x: Number.NaN, y: 20, width: 50, height: 20 },
    { page: 1, x: 10, y: 20, width: 0, height: 20 },
    { page: 1, x: 10, y: 20, width: 50, height: -5 },
    { page: 1, x: 200000, y: 20, width: 50, height: 20 },
  ]) {
    assert.throws(() => realPdfEdit.addRedactionRegion(bad));
  }
  // Invalid form field names/values fail closed.
  assert.throws(() => realPdfEdit.setFormFieldValue("", "x"));
  assert.throws(() => realPdfEdit.setFormFieldValue("bad\nname", "x"));
  assert.throws(() => realPdfEdit.setFormFieldValue("ok", "a".repeat(201)));

  // Valid copilot operations through copilot-actions wired to realPdfEdit.
  const wired = host.__CONSORSOFFICE_CREATE_COPILOT_ACTIONS__({
    document,
    sheetDataStore: {},
    sheetRowCounts: {},
    slideDeckState: [],
    getActiveModule: () => "PDF",
    getActiveSheetName: () => "Sheet1",
    getActiveSlideIndex: () => 0,
    getSheetController: () => null,
    getWorkspacePanels: () => ({}),
    getPdfEdit: () => realPdfEdit,
    activatePane: async () => {},
    captureWorkspaceSnapshot: () => ({}),
    restoreWorkspaceSnapshot: async () => {},
    commitDeferredUndoSnapshot: () => {},
    performWorkspaceUndo: async () => {},
    getHistoryMutationEpoch: () => 1,
    beginHistoryGroup: () => {},
    endHistoryGroup: () => {},
    noteActivity: () => {},
    extractEditableDocumentText: () => "",
  });
  const res = await wired.applyOperations("PDF", "edit", [
    { kind: "pdf.redact_region", page: 2, x: 40, y: 600, width: 140, height: 22, verifyZeroResidual: true },
    { kind: "pdf.fill_form_field", fieldName: "agree_terms", value: "true" },
    { kind: "pdf.fill_form_field", fieldName: "region_code", value: "대한민국" },
  ], "t-pdf-real-bridge");
  assert.equal(res.applied, true);
  assert.equal(realPdfEdit.getRedactionRegions().length, 1);

  await realPdfEdit.save("계약서-편집.pdf");
  const ops = named("pdf_edit_apply").map((c) => c.args.op);
  assert.ok(
    ops.some(
      (op) =>
        op.kind === "form" &&
        Array.isArray(op.fields) &&
        op.fields.some((f) => f.name === "agree_terms" && f.value === "true") &&
        op.fields.some((f) => f.name === "region_code" && f.value === "대한민국"),
    ),
    JSON.stringify(ops),
  );
  assert.ok(
    ops.some(
      (op) =>
        op.kind === "redact" &&
        Array.isArray(op.regions) &&
        op.regions.length === 1 &&
        op.regions[0].page === 2 &&
        op.regions[0].x === 40 &&
        op.regions[0].y === 600 &&
        op.regions[0].width === 140 &&
        op.regions[0].height === 22 &&
        op.regions[0].verifyZeroResidual === true,
    ),
    JSON.stringify(ops),
  );
  // Keep unused variables clean.
  assert.ok(actions && userClick);
});
