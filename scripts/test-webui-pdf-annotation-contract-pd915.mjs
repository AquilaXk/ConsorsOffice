import test from "node:test";
import assert from "node:assert/strict";
import { createWorkspaceHarness, createWebUiDom, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { makeFixtureFile, pickFile } from "./test-support/fixture-files.mjs";
import { commandItem, studioItem } from "./test-support/modules.mjs";

// PDF studio annotations (PD-915): damaged input fails closed before it reaches the hidden state,
// opening another PDF does not carry the previous file's annotation or page state, and the
// copilot operation path rejects wrong types, control characters and excessive text.

const PDF_MODEL = { title: "계약서", blocks: [{ type: "paragraph", runs: [{ text: "제1조 목적" }] }] };

async function createPdfShell() {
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
  const state = (pages = 3) => ({ pages, sources: 1, turn: 0, stamp: null, watermark: null });
  const commands = {
    ipc_dispatch: async (args) => JSON.stringify(await offline[args.command](args.payload)),
    report_menu_state: () => null,
    take_pending_open: () => null,
    report_window_state: () => null,
    confirm_dialog: () => true,
    save_document_file: () => ({ status: "saved", name: "텍스트.pdf", bytes: 10 }),
    pdf_edit_open: (args) => {
      calls.push({ name: "pdf_edit_open", args });
      return state(Number(args?.pages) || 3);
    },
    pdf_edit_apply: (args) => {
      calls.push({ name: "pdf_edit_apply", args });
      return state();
    },
    pdf_edit_split_merge: () => {
      calls.push({ name: "pdf_edit_split_merge", args: null });
      return { action: "merged", count: 2, pages: 7, ...state(7) };
    },
    pdf_edit_save: (args) => {
      calls.push({ name: "pdf_edit_save", args });
      return { status: "saved", name: "계약서-편집.pdf", bytes: 4096, pages: 3 };
    },
  };
  const harness = await createWorkspaceHarness({ search: "?module=PDF&win=w-pdf", shellCommands: commands, confirm: async () => true });
  const named = (name) => calls.filter((c) => c.name === name);
  return { ...harness, calls, named };
}

const valueOf = (document, id) => document.getElementById(id)?.value ?? "";
const textOf = (document, id) => document.getElementById(id)?.textContent ?? "";

async function confirmHighlight(document, userClick, text, kind = "highlight", color = "#FFFF00") {
  userClick(commandItem(document, "pdf-mod-highlight"));
  await flushAsyncTurns(8);
  document.getElementById("pdf-highlight-text").value = text;
  document.getElementById("pdf-highlight-kind-select").value = kind;
  document.getElementById("pdf-highlight-color-select").value = color;
  userClick(document.getElementById("btn-pdf-highlight-apply"));
  await flushAsyncTurns(10);
}

test("opening another PDF clears the previous annotation, badges and current page", async () => {
  const h = await createPdfShell();
  const first = makeFixtureFile("첫문서.pdf", {
    ...PDF_MODEL,
    title: "첫문서",
    pdfPages: [{ pageNumber: 1, text: "첫 쪽" }, { pageNumber: 2, text: "둘째 쪽" }],
  });
  await pickFile(h.document, first);
  await confirmHighlight(h.document, h.userClick, "제1조 목적", "underline", "#90CAF9");
  h.userClick(commandItem(h.document, "pdf-mod-splitmerge"));
  await flushAsyncTurns(8);
  h.userClick(h.document.getElementById("btn-pdf-splitmerge-run"));
  await flushAsyncTurns(12);
  assert.ok(h.document.querySelector("#pdf-page-card .pdf-splitmerge-badge"), "split badge from the first PDF");

  const hooks = h.host.__CONSORSOFFICE_MODULE_FIND_HOOKS__;
  hooks.goToPdfPage(2);
  assert.equal(hooks.getPdfCurrentPage(), 2);
  assert.equal(textOf(h.document, "pdf-page-indicator"), "페이지 2 / 2");

  await pickFile(
    h.document,
    makeFixtureFile("둘째문서.pdf", {
      ...PDF_MODEL,
      title: "둘째문서",
      pdfPages: [{ pageNumber: 1, text: "1" }, { pageNumber: 2, text: "2" }, { pageNumber: 3, text: "3" }],
    }),
  );

  assert.equal(valueOf(h.document, "pdf-highlight-input"), "");
  assert.equal(valueOf(h.document, "pdf-highlight-kind"), "highlight");
  assert.equal(valueOf(h.document, "pdf-highlight-color"), "#FFFF00");
  assert.equal(h.document.querySelector("#pdf-page-card .pdf-highlight-badge"), null);
  assert.equal(h.document.querySelector("#pdf-page-card .pdf-splitmerge-badge"), null);
  assert.equal(hooks.getPdfCurrentPage(), 1, "the new file starts on page 1");
  assert.equal(textOf(h.document, "pdf-page-indicator"), "페이지 1 / 3");

  h.userClick(studioItem(h.document, "studio-save"));
  await flushAsyncTurns(12);
  const ops = h.named("pdf_edit_apply").map((c) => c.args.op);
  assert.ok(!ops.some((op) => op.kind === "markup"), "the previous file's annotation is not sent with the new file");
});

test("a damaged highlight phrase is refused and leaves the previous annotation in place", async () => {
  const h = await createPdfShell();
  await pickFile(h.document, makeFixtureFile("계약서.pdf", PDF_MODEL));
  await confirmHighlight(h.document, h.userClick, "안전한 문구", "highlight", "#FFFF00");
  assert.equal(valueOf(h.document, "pdf-highlight-input"), "안전한 문구");

  for (const bad of ["가".repeat(201), "제1조\n제2조", "제1조\u0000제2조"]) {
    await confirmHighlight(h.document, h.userClick, bad);
    assert.equal(valueOf(h.document, "pdf-highlight-input"), "안전한 문구");
    assert.match(textOf(h.document, "pdf-page-card"), /형광펜: '안전한 문구'/);
  }
});

test("copilot PDF annotation operations reject wrong types, control characters and non-integers", async () => {
  const { document, host } = await createWebUiDom();
  let applied = 0;
  const ops = host.__CONSORSOFFICE_COPILOT_PDF_OPS__.createPdfOps({
    document,
    getWorkspacePanels: () => ({ applyPdfHighlight: () => { applied += 1; } }),
    getPdfRotationDeg: () => 0,
    applyPdfRotationDom: () => {},
  });
  assert.throws(() => ops.applyOperation("pdf.markup", { text: 42 }, []), /200자/);
  assert.throws(() => ops.applyOperation("pdf.markup", { text: "제1조\n제2조" }, []), /200자/);
  assert.throws(() => ops.applyOperation("pdf.markup", { text: "제1조", style: 1 }, []), /지원하지 않는/);
  assert.throws(() => ops.applyOperation("pdf.markup", { text: "제1조", color: 123 }, []), /지원하지 않는/);
  assert.throws(() => ops.applyOperation("pdf.stamp", { text: { value: "승인필" } }, []), /100자/);
  assert.throws(() => ops.applyOperation("pdf.stamp", { text: "가".repeat(101) }, []), /100자/);
  assert.throws(() => ops.applyOperation("pdf.rotate", { degrees: "90" }, []), /90의 배수/);
  assert.throws(() => ops.applyOperation("pdf.rotate", { degrees: 45 }, []), /90의 배수/);
  assert.equal(applied, 0, "damaged markup never reaches the studio state");
  assert.equal(ops.applyOperation("pdf.markup", { text: "제1조 목적", style: "underline", color: "#90CAF9" }, []), true);
  assert.equal(applied, 1);
});

test("copilot review rejects PDF markup and overlay text beyond the limits before acceptance", async () => {
  const h = await createPdfShell();
  const registry = h.host.__CONSORSOFFICE_COPILOT_TOOL_REGISTRY__.createDefaultToolRegistry();
  const bad = await registry.reviewOperations("PDF", [
    { op: "pdf.markup", text: "가".repeat(201) },
    { op: "pdf.markup", text: "제1조\n제2조" },
    { op: "pdf.stamp", text: "가".repeat(101) },
    { op: "pdf.watermark", text: "초안\u0000" },
    { op: "pdf.rotate", degrees: 45 },
  ]);
  assert.equal(bad.ok, false);
  const summary = bad.issues.join(" ");
  assert.match(summary, /200자 이내/);
  assert.match(summary, /100자 이내/);
  assert.match(summary, /90의 배수/);
  const good = await registry.reviewOperations("PDF", [
    { op: "pdf.markup", text: "제1조 목적", style: "underline", color: "#90CAF9" },
    { op: "pdf.stamp", text: "승인필" },
    { op: "pdf.watermark", text: "초안" },
    { op: "pdf.rotate", degrees: 90 },
  ]);
  assert.equal(good.ok, true, good.issues.join(" "));
});
