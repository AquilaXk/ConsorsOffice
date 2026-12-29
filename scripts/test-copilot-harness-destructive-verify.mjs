import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { createWorkspaceHarness } from "./webui-dom-harness.mjs";

const UI = (name) => fileURLToPath(new URL(`../crates/consorsoffice-app/ui/${name}`, import.meta.url));

function loadVerifyStack(extra = {}) {
  const env = { ...extra };
  for (const name of [
    "sheet-refs.js",
    "sheet-names.js",
    "copilot-text.js",
    "copilot-diff.js",
    "copilot-doc-html.js",
    "copilot-edit-mode.js",
    "copilot-sheet-ops.js",
    "copilot-slide-read.js",
    "copilot-tool-registry.js",
    "copilot-context-compact.js",
    "copilot-stuck-detector.js",
    "copilot-agent-loop.js",
  ]) {
    loadUiModule(UI(name), env);
  }
  return env;
}

test("P1-3: requiresDestructiveApproval catches destructiveHint, deletes, formula-to-literal overwrite, >500 bulk overwrite, and external MCP writes", () => {
  const env = loadVerifyStack();
  const editMode = env.__CONSORSOFFICE_COPILOT_EDIT_MODE__;
  const registry = env.__CONSORSOFFICE_COPILOT_TOOL_REGISTRY__.createDefaultToolRegistry();

  assert.equal(typeof editMode.requiresDestructiveApproval, "function");

  // 1. destructiveHint op (sheet.structure delete_rows / sheet.delete_sheet / doc.scrub_pii)
  const rDelRow = editMode.requiresDestructiveApproval(
    [{ kind: "sheet.structure", sheet: "Sheet1", action: "delete_rows", at: 2, count: 1 }],
    { mod: "SHEET", toolRegistry: registry },
  );
  assert.equal(rDelRow.required, true);
  assert.equal(rDelRow.tier, "destructive");

  const rDelSheet = editMode.requiresDestructiveApproval(
    [{ kind: "sheet.delete_sheet", sheet: "Sheet2" }],
    { mod: "SHEET", toolRegistry: registry },
  );
  assert.equal(rDelSheet.required, true);

  // 2. Formula-to-literal overwrite
  const rFormula = editMode.requiresDestructiveApproval(
    [{ kind: "sheet.write", sheet: "Sheet1", cells: [{ coord: "B2", raw: "100" }] }],
    {
      mod: "SHEET",
      activeSheet: "Sheet1",
      sheetDataStore: { Sheet1: { B2: { value: "100", formula: "=SUM(A1:A5)" } } },
    },
  );
  assert.equal(rFormula.required, true);
  assert.equal(rFormula.impacts.formulaOverwrites, 1);

  // 3. Bulk > 500 cell overwrite
  const bulkCells = Array.from({ length: 505 }, (_, i) => ({ coord: `A${i + 1}`, raw: String(i) }));
  const rBulk = editMode.requiresDestructiveApproval(
    [{ kind: "sheet.write", sheet: "Sheet1", cells: bulkCells }],
    { mod: "SHEET", activeSheet: "Sheet1", sheetDataStore: { Sheet1: {} } },
  );
  assert.equal(rBulk.required, true);
  assert.ok(rBulk.impacts.bulkOverwriteCells > 500);

  // 4. External MCP write call
  const rMcp = editMode.requiresDestructiveApproval(
    [],
    {
      mod: "DOC",
      mcpToolCalls: [{ name: "mcp__0123456789ab__delete_page", approvalTier: "ask", readOnlyHint: false }],
    },
  );
  assert.equal(rMcp.required, true);
  assert.equal(rMcp.impacts.externalMcpWrites.length, 1);

  // 5. Additive/draft op becomes REVIEW (never DRAFT) when destructive approval is required
  assert.equal(
    editMode.classifyEditMode("SHEET", [{ kind: "sheet.write", sheet: "Sheet1", cells: bulkCells }], { isCellFilled: () => false }, { mod: "SHEET" }),
    editMode.REVIEW,
    "bulk >500 cell write forced to REVIEW even when cells are empty (draft override)",
  );

  // 6. Benign single-cell empty write does NOT require destructive approval
  const rSafe = editMode.requiresDestructiveApproval(
    [{ kind: "sheet.write", sheet: "Sheet1", cells: [{ coord: "C1", raw: "메모" }] }],
    { mod: "SHEET", activeSheet: "Sheet1", sheetDataStore: { Sheet1: {} } },
  );
  assert.equal(rSafe.required, false);
});

test("P1-3: 4-stage fuzzy span matcher matches exact, line-trimmed, collapsed-whitespace, and block-anchor uniquely", () => {
  const env = loadVerifyStack();
  const verify = env.__CONSORSOFFICE_COPILOT_VERIFY_OPS__;
  assert.equal(typeof verify.findSpanWithFallback, "function");

  // Stage 1: exact
  const m1 = verify.findSpanWithFallback("매출 합계는 100만원입니다.", "100만원");
  assert.equal(m1.matched, true);
  assert.equal(m1.stage, "exact");

  // Stage 2: line-trimmed
  const m2 = verify.findSpanWithFallback("  첫째 줄  \n  둘째 줄  ", "첫째 줄\n둘째 줄");
  assert.equal(m2.matched, true);
  assert.equal(m2.stage, "line-trimmed");

  // Stage 3: collapsed-whitespace
  const m3 = verify.findSpanWithFallback("매출   합계는\t 100만원 입니다.", "매출 합계는 100만원 입니다.");
  assert.equal(m3.matched, true);
  assert.equal(m3.stage, "collapsed-whitespace");

  // Stage 4: block-anchor (>=3 lines)
  const blockText = "제1조 목적\n이 약관은 서비스 이용 조건과 절차를 규정합니다.\n제2조 정의";
  const blockSearch = "제1조 목적\n이 약관은 서비스 이용 조건과 절차를 정합니다.\n제2조 정의";
  const m4 = verify.findSpanWithFallback(blockText, blockSearch);
  assert.equal(m4.matched, true);
  assert.equal(m4.stage, "block-anchor");

  // Ambiguous duplicate fails closed in both exact and collapsed-whitespace stages
  const dupExact = verify.findSpanWithFallback("중복 문구 와 중복 문구", "중복 문구");
  assert.equal(dupExact.matched, false);
  assert.equal(dupExact.ambiguous, true);
  const dupCollapsed = verify.findSpanWithFallback("중복  문구 와 중복   문구", "중복 문구");
  assert.equal(dupCollapsed.matched, false);
  assert.equal(dupCollapsed.ambiguous, true);
});

test("P1-3: cross-module dry-run validates DOC (redline/comment/table_patch/format/fuzzy), PAGES lossy constructs, SHEET formula overwrite & coercionWarnings, SLIDE overlap/new ops, BASE/BOARD/PDF, and HWP multi-page table lint", async () => {
  const env = loadVerifyStack();
  const verify = env.__CONSORSOFFICE_COPILOT_VERIFY_OPS__;

  // Simple mock DOM element helper
  function mkEl(tag, text = "", dataset = {}) {
    const el = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      dataset: { ...dataset },
      style: {},
      className: "",
      classList: { contains: (c) => el.className.split(/\s+/).includes(c), add: (c) => { el.className = (el.className + " " + c).trim(); } },
      childNodes: [],
      get children() { return this.childNodes.filter((n) => n.nodeType === 1); },
      get firstChild() { return this.childNodes[0] || null; },
      parentElement: null,
      get parentNode() { return this.parentElement; },
      get textContent() { return this.childNodes.map((c) => (c.nodeType === 3 ? c.data : c.textContent)).join(""); },
      set textContent(v) { this.childNodes = v ? [{ nodeType: 3, data: String(v), parentElement: this, cloneNode() { return { ...this }; } }] : []; },
      get innerHTML() { return this.textContent; },
      appendChild(ch) { ch.parentElement = this; this.childNodes.push(ch); return ch; },
      insertBefore(ch, ref) { ch.parentElement = this; const idx = ref ? this.childNodes.indexOf(ref) : -1; if (idx >= 0) this.childNodes.splice(idx, 0, ch); else this.childNodes.push(ch); return ch; },
      removeChild(ch) { const i = this.childNodes.indexOf(ch); if (i >= 0) this.childNodes.splice(i, 1); ch.parentElement = null; },
      replaceChildren(...ns) { this.childNodes = []; for (const n of ns) this.appendChild(n); },
      remove() { this.parentElement?.removeChild(this); },
      querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
      querySelectorAll(sel) {
        const out = [];
        const walk = (n) => {
          for (const c of n.children || []) {
            if (sel.split(",").some((s) => {
              const t = s.trim();
              if (t === c.tagName.toLowerCase()) return true;
              if (t === "[data-eo-comment-id]" && c.dataset?.eoCommentId !== undefined) return true;
              if (t === "[data-eo-rev-id]" && c.dataset?.eoRevId !== undefined) return true;
              return false;
            })) out.push(c);
            walk(c);
          }
        };
        walk(this);
        return out;
      },
      cloneNode(deep) {
        const c = mkEl(this.tagName, "", { ...this.dataset });
        c.className = this.className;
        if (deep) {
          for (const ch of this.childNodes) c.appendChild(ch.cloneNode(true));
        }
        return c;
      },
    };
    if (text) el.textContent = text;
    return el;
  }

  // 1. DOC dry-run supports redline, comment, format_span, format_paragraph, and fuzzy replace_span + PAGES lossy check
  const p0 = mkEl("p", "매출   합계는 100만원입니다.");
  const editor = mkEl("div", "", { eoDocFlavor: "pages" });
  editor.appendChild(p0);
  const mockDoc = {
    getElementById: (id) => (id === "doc-editor" ? editor : null),
    createElement: (tag) => mkEl(tag),
    createTextNode: (t) => ({ nodeType: 3, data: String(t), cloneNode() { return { ...this }; } }),
  };

  // Fuzzy whitespace span match succeeds on DOC
  editor.dataset.eoDocFlavor = "";
  const docFuzzyOk = await verify("DOC", [{ kind: "doc.replace_span", index: 0, search: "매출 합계는 100만원입니다.", replace: "매출 합계는 120만원입니다." }], {
    document: mockDoc,
    docBlocksOf: (ed) => ed.children,
    buildDocBlockElement: (d, item) => mkEl("p", String(item?.text ?? item ?? "")),
  });
  assert.equal(docFuzzyOk.ok, true, "DOC dry-run accepts fuzzy whitespace replace_span");

  // Missing target span in doc.suggest_redline fails DOC dry-run
  const docRedlineBad = await verify("DOC", [{ kind: "doc.suggest_redline", paragraphIndex: 0, targetSpan: "존재하지않는문구", replacement: "교체" }], {
    document: mockDoc,
    docBlocksOf: (ed) => ed.children,
    buildDocBlockElement: (d, item) => mkEl("p", String(item?.text ?? item ?? "")),
  });
  assert.equal(docRedlineBad.ok, false, "DOC dry-run catches invalid suggest_redline target");

  // PAGES flavor flags newly introduced lossy construct (doc.add_comment / doc.suggest_redline)
  editor.dataset.eoDocFlavor = "pages";
  const pagesLossy = await verify("DOC", [{ kind: "doc.add_comment", paragraphIndex: 0, targetSpan: "100만원", text: "검토 메모" }], {
    document: mockDoc,
    docBlocksOf: (ed) => ed.children,
    buildDocBlockElement: (d, item) => mkEl("p", String(item?.text ?? item ?? "")),
  });
  assert.equal(pagesLossy.ok, false, "PAGES pre-apply dry-run flags lossy comment construct");
  assert.ok(pagesLossy.issues.some((m) => m.includes(".pages") || m.includes("메모")));

  // 2. SHEET dry-run detects formula-to-literal overwrite & propagates coercionWarnings
  const sheetStore = {
    Sheet1: {
      A1: { value: "10", formula: "" },
      B1: { value: "10", formula: "=A1*1" },
    },
  };
  const sheetOverwrite = await verify(
    "SHEET",
    [{ kind: "sheet.write", sheet: "Sheet1", cells: [{ coord: "B1", raw: "10" }] }],
    {
      sheetOps: env.__CONSORSOFFICE_COPILOT_SHEET_OPS__,
      sheetDataStore: sheetStore,
      sheetRowCounts: { Sheet1: 12 },
      getActiveSheetName: () => "Sheet1",
    },
  );
  assert.equal(sheetOverwrite.ok, false, "SHEET dry-run detects accidental formula-to-literal overwrite");
  assert.ok(sheetOverwrite.issues.some((m) => m.includes("수식") && m.includes("B1")));

  // 3. SLIDE dry-run validates delete/reorder/update_element & catches severe >=25% text/chart overlap
  const deck = [
    { title: "1장", lower: "본문", elements: [{ id: "el-1", kind: "textbox", x: 100, y: 100, w: 300, h: 150, text: "기존 텍스트" }] },
    { title: "2장", lower: "본문2", elements: [] },
  ];
  const slideOverlap = await verify(
    "SLIDE",
    [{ kind: "slide.add_element", index: 0, element: { id: "el-2", kind: "chart", x: 110, y: 110, w: 300, h: 150, title: "겹친 차트" } }],
    {
      slideDeckState: deck,
      document: mockDoc,
      executeSlideOperation: (kind, op) => {
        if (kind === "slide.add_element") deck[op.index].elements.push(op.element);
      },
    },
  );
  assert.equal(slideOverlap.ok, false, "SLIDE dry-run surfaces severe text-chart overlap");
  assert.ok(slideOverlap.issues.some((m) => m.includes("겹")));

  const slideDelLast = await verify("SLIDE", [{ kind: "slide.delete", index: 0 }], {
    slideDeckState: [{ title: "유일한 장", lower: "", elements: [] }],
    document: mockDoc,
    executeSlideOperation: () => {},
  });
  assert.equal(slideDelLast.ok, false, "SLIDE dry-run refuses deleting the last slide");

  // 4. BASE, BOARD, PDF dry-run replace blanket { ok: true }
  env.__CONSORSOFFICE_BASE_BOARD_HOST__ = {
    getBaseStudio: () => ({
      getState: () => ({
        activeTableId: "t1",
        tables: [{ id: "t1", name: "고객", fields: [{ id: "f1", name: "이름", type: "text" }], records: [{ id: "r1", cells: { f1: "홍길동" } }] }],
      }),
    }),
    getBoardStudio: () => ({
      getState: () => ({
        nodes: [{ id: "n1", text: "시작", x: 0, y: 0, w: 120, h: 60 }],
        connectors: [],
      }),
    }),
  };

  const baseBad = await verify("BASE", [{ kind: "base.delete_records", rowIndices: [5] }], {});
  assert.equal(baseBad.ok, false, "BASE dry-run catches out-of-bounds delete_records index");

  const boardBad = await verify("BOARD", [{ kind: "board.delete_node", nodeId: "missing-node" }], {});
  assert.equal(boardBad.ok, false, "BOARD dry-run catches missing nodeId");

  const boardBadEdge = await verify("BOARD", [{ kind: "board.add_graph", nodes: [{ id: "a", text: "A" }], edges: [{ from: "a", to: "ghost" }] }], {});
  assert.equal(boardBadEdge.ok, false, "BOARD dry-run catches dangling edge target");

  const pdfBad = await verify("PDF", [{ kind: "pdf.rotate", degrees: 45 }], {});
  assert.equal(pdfBad.ok, false, "PDF dry-run catches non-90-multiple rotation");

  // 5. HWP multi-page table layout lint check
  const hwpBadTable = await verify(
    "HWP",
    [{ kind: "doc.table", action: "create", index: 0, rows: 20, cols: 3, inline: true }],
    {
      getHwpSnapshot: () => ({
        totalParagraphs: 1,
        byIndex: new Map([[0, { index: 0, text: "", tables: [] }]]),
      }),
    },
  );
  assert.equal(hwpBadTable.ok, false, "HWP dry-run catches inline=true on multi-page table (>=15 rows)");
  assert.ok(hwpBadTable.issues.some((m) => m.includes("글자처럼 취급") || m.includes("다중")));
});

test("Wave 3 regressions: DOC format_paragraph percent lineSpacing, format_span rich preservation & hasControls, hidden em/rem, HWP buildChanges, MCP --serve skip, and compaction", async () => {
  const harness = await createWorkspaceHarness({});
  const env = harness.sandbox;
  const document = harness.document;
  if (typeof env.__CONSORSOFFICE_COPILOT_VERIFY_OPS__ !== "function") {
    loadUiModule(UI("chunks/copilot.bundle.js"), env);
  }

  const verify = env.__CONSORSOFFICE_COPILOT_VERIFY_OPS__;
  const editor = document.getElementById("doc-editor");
  editor.replaceChildren();

  const p0 = document.createElement("p");
  const strongEl = document.createElement("strong");
  strongEl.textContent = "중요 ";
  const linkEl = document.createElement("a");
  linkEl.href = "https://example.org";
  linkEl.textContent = "링크";
  p0.appendChild(strongEl);
  p0.appendChild(document.createTextNode("본문 텍스트 "));
  p0.appendChild(linkEl);
  editor.appendChild(p0);

  const pImg = document.createElement("p");
  const img = document.createElement("img");
  img.className = "doc-inline-image";
  pImg.appendChild(img);
  pImg.appendChild(document.createTextNode("캡션"));
  editor.appendChild(pImg);

  const pHidden = document.createElement("p");
  const visibleEm = document.createElement("span");
  visibleEm.style.fontSize = "0.85em";
  visibleEm.textContent = "보이는 주석";
  const hiddenPx = document.createElement("span");
  hiddenPx.style.fontSize = "0.5px";
  hiddenPx.textContent = "숨김 인젝션";
  pHidden.appendChild(visibleEm);
  pHidden.appendChild(hiddenPx);
  editor.appendChild(pHidden);

  const docBlocksOf = (el) => Array.from(el.children);
  const dryBadLs = await verify(
    "DOC",
    [{ kind: "doc.format_paragraph", index: 0, format: { lineSpacing: 15 } }],
    { document, liveEditor: editor, docBlocksOf, buildDocBlockElement: () => document.createElement("p") },
  );
  assert.equal(dryBadLs.ok, false, "DOC dry-run rejects out-of-range lineSpacing (15)");

  const dryGoodLs = await verify(
    "DOC",
    [{ kind: "doc.format_paragraph", index: 0, format: { lineSpacing: 150, alignment: "center" } }],
    { document, liveEditor: editor, docBlocksOf, buildDocBlockElement: () => document.createElement("p") },
  );
  assert.equal(dryGoodLs.ok, true, "DOC dry-run accepts Rust integer percent lineSpacing (150)");

  const dryControlsSpan = await verify(
    "DOC",
    [{ kind: "doc.format_span", index: 1, search: "캡션", format: { bold: true } }],
    { document, liveEditor: editor, docBlocksOf, buildDocBlockElement: () => document.createElement("p") },
  );
  assert.equal(dryControlsSpan.ok, false, "DOC dry-run rejects doc.format_span on paragraph with inline controls");

  const actions = env.__CONSORSOFFICE_CREATE_COPILOT_ACTIONS__({
    document,
    getActiveModule: () => "DOC",
    getHwpHost: () => ({ usesLegacy: () => false, getStatus: () => "ready", onChange: () => () => {} }),
    getWorkspacePanels: () => ({}),
    captureWorkspaceSnapshot: () => ({}),
    restoreWorkspaceSnapshot: async () => {},
    commitDeferredUndoSnapshot: () => {},
    getHistoryMutationEpoch: () => 1,
    recordCommittedAiTurn: () => {},
    noteActivity: () => {},
  });

  // Apply doc.format_paragraph with percent lineSpacing=150 -> CSS lineHeight="1.5"
  await actions.applyOperations("DOC", "edit", [
    { op: "doc.format_paragraph", index: 0, format: { lineSpacing: 150, alignment: "center" } },
  ], "t-ls");
  assert.equal(p0.style.lineHeight, "1.5");
  assert.equal(p0.style.textAlign, "center");

  // Apply doc.format_span on rich paragraph -> preserves sibling <strong> and <a> nodes!
  await actions.applyOperations("DOC", "edit", [
    { op: "doc.format_span", index: 0, search: "본문", format: { bold: true } },
  ], "t-span");
  assert.ok(p0.querySelector("strong"), "sibling <strong> must survive doc.format_span");
  assert.ok(p0.querySelector("a"), "sibling <a> must survive doc.format_span");
  assert.equal(p0.querySelector("span.eo-run")?.textContent, "본문");
  assert.equal(p0.textContent, "중요 본문 텍스트 링크");

  // Apply doc.format_span on control paragraph fails closed
  await assert.rejects(
    () => actions.applyOperations("DOC", "edit", [
      { op: "doc.format_span", index: 1, search: "캡션", format: { bold: true } },
    ], "t-ctrl"),
    /개체/,
  );

  // 2. isHiddenInlineElement keeps 0.85em while stripping 0.5px
  const ctx = actions.extractContext("DOC");
  assert.ok(ctx.context.doc.paragraphs[2].includes("보이는 주석"), "0.85em span must remain visible in DOC context");
  assert.ok(!ctx.context.doc.paragraphs[2].includes("숨김 인젝션"), "0.5px span must be stripped from DOC context");

  // 3. HWP buildChanges delegates to preview -> Korean summary + hwpIndex
  const hwpChanges = actions.buildChanges("HWP", [
    { op: "doc.format_span", index: 0, search: "제목", format: { bold: true } },
    { op: "doc.format_paragraph", index: 0, format: { alignment: "center" } },
  ]);
  const hwpEntries = Array.isArray(hwpChanges?.entries) ? hwpChanges.entries : [];
  assert.ok(
    hwpEntries.some((c) => JSON.stringify(c).includes("굵게")),
    "HWP doc.format_span buildChanges must produce Korean 굵게 summary",
  );
  assert.ok(
    hwpEntries.some((c) => JSON.stringify(c).includes("가운데 정렬")),
    "HWP doc.format_paragraph buildChanges must produce Korean 가운데 정렬 summary",
  );

  // 4. copilot-mcp-ui skips copilot_mcp_list_tools in non-desktop (--serve) mode
  let serveIpcCalls = 0;
  env.__CONSORSOFFICE_DESKTOP_BRIDGE__ = { isAvailable: () => false };
  const serveMcp = env.__CONSORSOFFICE_COPILOT_MCP_UI__.createCopilotMcpClient({
    invokeIpc: async () => { serveIpcCalls += 1; throw new Error("400"); },
  });
  const serveTools = await serveMcp.refresh({ force: true });
  assert.deepEqual(serveTools, []);
  assert.equal(serveIpcCalls, 0, "--serve mode must not invoke copilot_mcp_list_tools");

  // 5. pushStepPair compacts step.toolResults[].output on budget overflow
  const compactor = env.__CONSORSOFFICE_COPILOT_CONTEXT_COMPACT__.createLoopCompactor({ maxLoopBytes: 400 });
  const steps = [];
  const bigOut = "가".repeat(400);
  compactor.pushStepPair(steps, "조회 1", "결과 1", {
    toolCalls: [{ id: "c1", name: "read_doc_blocks", arguments: {} }],
    toolResults: [{ toolCallId: "c1", name: "read_doc_blocks", output: bigOut }],
  });
  compactor.pushStepPair(steps, "조회 2", "결과 2", {
    toolCalls: [{ id: "c2", name: "read_doc_blocks", arguments: {} }],
    toolResults: [{ toolCallId: "c2", name: "read_doc_blocks", output: "짧은 결과" }],
  });
  assert.ok(
    steps[1].toolResults[0].output.includes("[단계 영수증]"),
    "pushStepPair must compact step.toolResults[].output on budget overflow",
  );
});
