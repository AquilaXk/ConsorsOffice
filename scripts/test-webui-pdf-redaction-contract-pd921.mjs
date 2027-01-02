import test from "node:test";
import assert from "node:assert/strict";
import { createWorkspaceHarness, createWebUiDom, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { makeFixtureFile, pickFile } from "./test-support/fixture-files.mjs";
import { switchModule, studioItem } from "./test-support/modules.mjs";

// PD-921: PDF sensitive-text masking contract.
// The studio has no PDF redaction operation of its own: masking works on the text-model DOM (and its
// search/outline copies) or, when the opened file is edited on its own objects in the shell, only on
// the overlay/form fields that the shell actually receives. Text that cannot reach the original file
// is refused fail-closed instead of leaving the original bytes on disk.

const feedback = (document) => document.getElementById("status-command-feedback").textContent;
const piiResult = (document) => document.getElementById("pii-result-text").textContent;
const pdfModel = (extra = {}) => ({
  format: "pdf",
  title: "계약서",
  blocks: [{ type: "paragraph", runs: [{ text: "제1조 목적" }] }],
  pdfOutlines: [],
  pdfForm: { hasAcroForm: false, fieldCount: 0, applicant: null, department: null, fields: [] },
  ...extra,
});

async function createPdfShell(options = {}) {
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
      if (options.open) return options.open(args);
      return state();
    },
    pdf_edit_apply: (args) => record("pdf_edit_apply", args, state()),
    pdf_edit_split_merge: (args) => record("pdf_edit_split_merge", args, { action: "merged", count: 2, pages: 7, ...state({ pages: 7 }) }),
    pdf_edit_save: (args) => record("pdf_edit_save", args, { status: "saved", name: "계약서-편집.pdf", bytes: 4096, pages: 3 }),
  };
  const harness = await createWorkspaceHarness({
    search: "?module=PDF&win=w-pdf-redaction",
    shellCommands: commands,
    ...options.harness,
  });
  const named = (name) => calls.filter((c) => c.name === name);
  return { ...harness, calls, named };
}

async function createOfflineHarness(scrubOverride) {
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
  const harness = await createWorkspaceHarness({
    search: "?module=PDF&win=w-pdf-redaction-offline",
    testIpc: async (command, payload) => {
      if (command === "scrub_pii" && scrubOverride) return scrubOverride(payload, offline);
      return offline[command](payload);
    },
  });
  return { ...harness, offline, sandbox };
}

const openPdf = (document, model = pdfModel()) => pickFile(document, makeFixtureFile("계약서.pdf", model));

function pdfPagesText(document) {
  const hooks = document.defaultView.__CONSORSOFFICE_MODULE_FIND_HOOKS__;
  return (hooks?.getPdfPages?.() || []).map((p) => String(p?.text ?? "")).join("\n");
}

test("PDF masking refuses body, title and saved index text while the original file is being edited", async () => {
  const h = await createPdfShell();
  await openPdf(
    h.document,
    pdfModel({
      title: "제목 010-1111-2222",
      blocks: [{ type: "paragraph", runs: [{ text: "본문 010-3333-4444" }] }],
      pdfOutlines: [{ title: "개요 sec@example.org", level: 1 }],
      pdfPages: [{ pageNumber: 1, text: "본문 010-3333-4444" }],
    })
  );
  assert.match(feedback(h.document), /원본 PDF 편집 사용/);
  const heading = h.document.querySelector("#pdf-page-card h3");
  const body = h.document.querySelector("#pdf-page-card p:not(#pdf-form-status)");
  const headingBefore = heading.innerHTML;
  const bodyBefore = body.innerHTML;

  h.userClick(h.document.getElementById("btn-scrub-pii"));
  await flushAsyncTurns(10);

  assert.equal(heading.innerHTML, headingBefore, "the heading is not changed when the original file cannot receive it");
  assert.equal(body.innerHTML, bodyBefore, "the body is not changed when the original file cannot receive it");
  assert.match(piiResult(h.document), /^\[요청 거부\] 원본 PDF 편집 중에는 본문 개인정보를 마스킹할 수 없습니다\.$/);
  assert.match(feedback(h.document), /^\[요청 거부\] 원본 PDF 편집 중에는 본문 개인정보를 마스킹할 수 없습니다\.$/);
  assert.match(pdfPagesText(h.document), /010-3333-4444/, "the stored page text is not masked alone");
  assert.equal(h.named("pdf_edit_save").length, 0, "no save is attempted after the refused masking");

  const second = await createPdfShell();
  await openPdf(
    second.document,
    pdfModel({
      pdfOutlines: [{ title: "비밀 010-9999-0000", level: 1 }],
      pdfPages: [{ pageNumber: 1, text: "비밀 010-9999-0000" }],
    })
  );
  const bodyBeforeSecond = second.document.querySelector("#pdf-page-card p:not(#pdf-form-status)").innerHTML;
  second.userClick(second.document.getElementById("btn-scrub-pii"));
  await flushAsyncTurns(10);
  assert.equal(second.document.querySelector("#pdf-page-card p:not(#pdf-form-status)").innerHTML, bodyBeforeSecond);
  assert.match(piiResult(second.document), /^\[요청 거부\] 원본 PDF 편집 중에는 본문 개인정보를 마스킹할 수 없습니다\.$/);
  assert.match(pdfPagesText(second.document), /010-9999-0000/);
  assert.equal(second.named("pdf_edit_save").length, 0);
});

test("PDF masking masks stamp, watermark and form fields on the original file and sends only masked values", async () => {
  const h = await createPdfShell();
  await openPdf(
    h.document,
    pdfModel({
      title: "신청서",
      blocks: [{ type: "paragraph", runs: [{ text: "제1조 목적" }] }],
      pdfPages: [{ pageNumber: 1, text: "제1조 목적" }],
      pdfForm: {
        hasAcroForm: true,
        fieldCount: 2,
        applicant: "홍길동",
        department: "법무 010-5555-6666",
        fields: [{ name: "연락처", value: "010-6666-7777" }],
      },
    })
  );
  const stampBadge = h.document.getElementById("pdf-stamp-badge");
  const stampSelect = h.document.getElementById("pdf-stamp-select");
  stampBadge.textContent = "승인 010-8888-9999";
  stampSelect.value = "";
  const wmInput = h.document.getElementById("pdf-watermark-input");
  wmInput.value = "대외비 audit@example.org";
  h.userClick(h.document.getElementById("btn-pdf-apply"));
  await flushAsyncTurns(8);
  // applyPdfStudioFormState writes the badge from the select; put the custom stamp back after it.
  stampBadge.textContent = "승인 010-8888-9999";
  stampSelect.value = "";

  h.userClick(h.document.getElementById("btn-scrub-pii"));
  await flushAsyncTurns(10);

  assert.doesNotMatch(piiResult(h.document), /\[요청 거부\]/);
  assert.match(piiResult(h.document), /건 마스킹 완료 \(PDF\)/);
  assert.equal(stampBadge.textContent, "승인 010-****-****");
  assert.doesNotMatch(wmInput.value, /audit@example\.org/);
  assert.doesNotMatch(h.document.getElementById("pdf-watermark-layer").textContent, /audit@example\.org/);
  assert.doesNotMatch(h.document.querySelector('#pdf-form-extracted input[data-pdf-form-field="부서"]').value, /010-5555-6666/);
  assert.doesNotMatch(h.document.querySelector('#pdf-form-extracted input[data-pdf-form-field="연락처"]').value, /010-6666-7777/);

  h.userClick(studioItem(h.document, "studio-save"));
  await flushAsyncTurns(12);
  assert.equal(h.named("pdf_edit_save").length, 1);
  const ops = h.named("pdf_edit_apply").map((c) => c.args.op);
  const serialized = JSON.stringify(ops);
  assert.doesNotMatch(serialized, /010-8888-9999|010-5555-6666|010-6666-7777|audit@example\.org/);
  assert.ok(ops.some((op) => op.kind === "overlay" && op.stamp === "승인 010-****-****"), serialized);
  assert.ok(ops.some((op) => op.kind === "overlay" && op.watermark === "대외비 ***@***"), serialized);
  assert.ok(
    ops.some((op) => op.kind === "form" && op.department === "법무 010-****-****" && op.fields?.[0]?.value === "010-****-****"),
    serialized
  );
});

test("text-model PDF masking clears body, stamp, page index and outline copies", async () => {
  const { document, userClick } = await createWorkspaceHarness({ search: "?module=PDF&win=w-pdf-text-mask" });
  await pickFile(
    document,
    makeFixtureFile("계약서.pdf", pdfModel({
      title: "제목 010-1111-2222",
      blocks: [{ type: "paragraph", runs: [{ text: "본문 010-3333-4444" }] }],
      pdfOutlines: [{ title: "개요 sec@example.org", level: 1 }],
      pdfPages: [{ pageNumber: 1, text: "본문 010-3333-4444" }],
    }))
  );
  await flushAsyncTurns(10);
  const stampBadge = document.getElementById("pdf-stamp-badge");
  stampBadge.textContent = "승인 010-7777-8888";

  userClick(document.getElementById("btn-scrub-pii"));
  await flushAsyncTurns(10);

  assert.match(piiResult(document), /마스킹 완료 \(PDF\)/);
  assert.doesNotMatch(document.querySelector("#pdf-page-card h3").textContent, /010-1111-2222/);
  assert.doesNotMatch(document.querySelector("#pdf-page-card").textContent, /010-3333-4444|sec@example\.org|010-7777-8888/);
  assert.equal(stampBadge.textContent, "승인 010-****-****");
  assert.doesNotMatch(pdfPagesText(document), /010-3333-4444|sec@example\.org/);

  userClick(studioItem(document, "view-outline"));
  await flushAsyncTurns(4);
  const outlineText = document.getElementById("outline-list").textContent;
  assert.doesNotMatch(outlineText, /sec@example\.org/);
  assert.match(outlineText, /개요 \*\*\*@\*\*\*/);
  document.getElementById("outline-dialog").close();
});

test("malformed scrub responses fail closed without changing PDF DOM or saved copies", async () => {
  let corrupt = () => null;
  const h = await createOfflineHarness((payload) => corrupt(String(payload)));
  await openPdf(
    h.document,
    pdfModel({
      title: "제목 010-1111-2222",
      blocks: [{ type: "paragraph", runs: [{ text: "본문 010-3333-4444" }] }],
      pdfPages: [{ pageNumber: 1, text: "본문 010-3333-4444" }],
    })
  );
  const heading = h.document.querySelector("#pdf-page-card h3");
  const body = h.document.querySelector("#pdf-page-card p:not(#pdf-form-status)");
  const beforeHeading = heading.innerHTML;
  const beforeBody = body.innerHTML;
  const beforePages = pdfPagesText(h.document);
  const masking = (text) => ({
    scrubbedText: text.replaceAll("010-1111-2222", "010-****-****").replaceAll("010-3333-4444", "010-****-****"),
    totalMasked: 1,
  });
  const corruptions = [
    (text) => ({ ...masking(text), totalMasked: -1 }),
    (text) => ({ ...masking(text), totalMasked: 1.5 }),
    (text) => ({ ...masking(text), totalMasked: Number.NaN }),
    (text) => ({ ...masking(text), totalMasked: 0 }),
    (text) => ({ scrubbedText: text, totalMasked: 1 }),
    (text) => ({ scrubbedText: "x", totalMasked: 999 }),
    () => null,
  ];
  for (const fn of corruptions) {
    corrupt = fn;
    h.userClick(h.document.getElementById("btn-scrub-pii"));
    await flushAsyncTurns(8);
    assert.equal(heading.innerHTML, beforeHeading);
    assert.equal(body.innerHTML, beforeBody);
    assert.equal(pdfPagesText(h.document), beforePages);
    assert.match(piiResult(h.document), /^\[요청 거부\] 개인정보 마스킹 응답 검증에 실패했습니다\.$/);
    assert.match(feedback(h.document), /^\[요청 거부\] 개인정보 마스킹 응답 검증에 실패했습니다\.$/);
  }
  assert.equal(h.downloads.length, 0);
});

test("unordered scrub spans fall back to the scrubbed text without corrupting PDF paragraphs", async () => {
  let reverseSpans = false;
  const h = await createOfflineHarness((payload, offline) => {
    const res = offline.scrub_pii(String(payload));
    if (reverseSpans && Array.isArray(res.spans) && res.spans.length > 1) {
      res.spans = res.spans.slice().reverse();
    }
    return res;
  });
  await openPdf(
    h.document,
    pdfModel({
      blocks: [{ type: "paragraph", runs: [{ text: "연락처 010-1234-5678 이메일 a@b.kr" }] }],
    })
  );
  await flushAsyncTurns(4);
  reverseSpans = true;
  h.userClick(h.document.getElementById("btn-scrub-pii"));
  await flushAsyncTurns(10);
  const body = h.document.querySelector("#pdf-page-card p:not(#pdf-form-status)");
  assert.equal(body.textContent, "연락처 010-****-**** 이메일 ***@***");
});

test("leaving the PDF module or opening another document drops the original-file session", async () => {
  const h = await createPdfShell();
  await openPdf(h.document, pdfModel());
  assert.equal(h.named("pdf_edit_open").length, 1);
  assert.match(feedback(h.document), /원본 PDF 편집 사용/);

  switchModule(h.document, "DOC");
  await flushAsyncTurns(6);
  switchModule(h.document, "PDF");
  await flushAsyncTurns(6);
  h.userClick(studioItem(h.document, "studio-save"));
  await flushAsyncTurns(12);
  assert.equal(h.named("pdf_edit_save").length, 0, "a stale shell session is not saved after a module switch");
  assert.equal(h.named("save_document_file").length, 1, "the document is written through the text-model path");

  const second = await createPdfShell();
  await openPdf(second.document, pdfModel());
  await pickFile(
    second.document,
    makeFixtureFile("보고서.docx", { format: "docx", title: "보고서", blocks: [{ type: "paragraph", runs: [{ text: "본문" }] }] })
  );
  await flushAsyncTurns(10);
  switchModule(second.document, "PDF");
  await flushAsyncTurns(4);
  second.userClick(studioItem(second.document, "studio-save"));
  await flushAsyncTurns(12);
  assert.equal(second.named("pdf_edit_save").length, 0, "opening another document does not keep the old PDF session");
  assert.equal(second.named("save_document_file").length, 1);
});
