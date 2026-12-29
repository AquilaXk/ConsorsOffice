import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadUiModule } from "./test-support/load-ui-module.mjs";

const UI = (name) => fileURLToPath(new URL("../crates/consorsoffice-app/ui/" + name, import.meta.url));

function createUiEnv(...modules) {
  const env = {};
  loadUiModule(UI("copilot-text.js"), env);
  for (const name of modules) loadUiModule(UI(name), env);
  return env;
}

function makeHwpSnapshot() {
  return {
    documentGeneration: 5,
    pageCount: 1,
    totalParagraphs: 3,
    truncatedByBytes: false,
    selection: { hasSelection: false, text: "", startParagraphIndex: 0, endParagraphIndex: 0 },
    paragraphs: [
      { index: 0, section: 0, paragraph: 0, text: "첫째 문단입니다", hasControls: false, tables: [] },
      {
        index: 1,
        section: 0,
        paragraph: 1,
        text: "",
        hasControls: true,
        tables: [{
          controlIndex: 1,
          rowCount: 2,
          colCount: 2,
          cellCount: 4,
          cells: [
            { cellIndex: 0, row: 0, col: 0, rowSpan: 1, colSpan: 1, text: "항목" },
            { cellIndex: 1, row: 0, col: 1, rowSpan: 1, colSpan: 1, text: "값" },
            { cellIndex: 2, row: 1, col: 0, rowSpan: 1, colSpan: 1, text: "합계" },
            { cellIndex: 3, row: 1, col: 1, rowSpan: 1, colSpan: 1, text: "100" },
          ],
        }],
      },
      { index: 2, section: 0, paragraph: 2, text: "", hasControls: false, tables: [] },
    ],
  };
}

function createHwpHost() {
  const snapshot = makeHwpSnapshot();
  const calls = [];
  return {
    snapshot,
    calls,
    host: {
      usesLegacy: () => false,
      getStatus: () => "ready",
      onChange: () => {},
      onStatus: () => {},
      call: async (method, params) => {
        calls.push({ method, params });
        if (method === "readParagraphRange") {
          const start = Number(params?.startIndex) || 0;
          const count = Number(params?.count) || 200;
          return {
            ...snapshot,
            paragraphs: snapshot.paragraphs.filter((p) => p.index >= start && p.index < start + count),
          };
        }
        if (method === "applyCopilotEdits") {
          snapshot.documentGeneration += 1;
          return { ok: true, documentGeneration: snapshot.documentGeneration };
        }
        return { ok: true };
      },
    },
  };
}

test("HWP UI maps rich text, formatting and table operations to bridge steps, previews plain text and exposes table context", async () => {
  const env = createUiEnv("copilot-ext-ops.js");
  const { host: hwpHost, calls } = createHwpHost();
  const ops = env.__CONSORSOFFICE_CREATE_COPILOT_EXT_OPS__({
    document: {},
    getHwpHost: () => hwpHost,
    sheetDataStore: {},
  });
  await ops.refreshHwpSnapshot();
  assert.equal(ops.getHwpSnapshot().totalParagraphs, 3);

  const result = await ops.applyHwpOperations([
    { op: "doc.replace_span", index: 0, search: "문단", replace: "<strong>강조</strong> 문단" },
    { op: "doc.format_span", index: 0, search: "강조", format: { italic: true } },
    { op: "doc.format_paragraph", index: 2, format: { alignment: "center" } },
    {
      op: "doc.append",
      blocks: [
        { heading: 2, text: "<em>제목</em>" },
        { table: { rows: [["항목", "값"]], headerRow: true } },
        { list: "bullet", items: ["<strong>가</strong>", "나"] },
      ],
    },
    {
      op: "doc.table",
      index: 2,
      action: "create",
      rows: 2,
      cols: 2,
      cells: [["a", "<em>b</em>"], ["c", "d"]],
      headerRow: true,
    },
    {
      op: "doc.table",
      index: 1,
      action: "replace_cell",
      controlIndex: 1,
      row: 0,
      col: 1,
      paragraphs: ["<strong>바뀜</strong>"],
    },
    {
      op: "doc.table",
      index: 1,
      action: "format_cell",
      controlIndex: 1,
      cellIndex: 2,
      format: { underline: true },
      paragraphFormat: { alignment: "right" },
    },
    { op: "doc.table", index: 1, action: "insert_row", controlIndex: 1, row: 0, below: false },
    { op: "doc.table", index: 1, action: "insert_column", controlIndex: 1, col: 0, right: false },
    { op: "doc.table", index: 1, action: "merge_cells", controlIndex: 1, startRow: 0, startCol: 0, endRow: 0, endCol: 1 },
    { op: "doc.table", index: 1, action: "split_cell", controlIndex: 1, row: 1, col: 1 },
  ]);
  assert.equal(result.applied, true);
  assert.equal(result.afterDocumentGeneration, 6);
  assert.equal(result.locations.length, 10);
  const editCall = calls.find((c) => c.method === "applyCopilotEdits");
  assert.ok(editCall);
  assert.equal(editCall.params.expectedDocumentGeneration, 5);
  assert.deepEqual(editCall.params.steps, [
    { kind: "replace_span", index: 0, search: "문단", replace: "<strong>강조</strong> 문단" },
    { kind: "format_span", index: 0, search: "강조", format: { italic: true } },
    { kind: "format_paragraph", index: 2, format: { alignment: "center" } },
    {
      kind: "append_blocks",
      blocks: [
        { kind: "heading", level: 2, text: "<em>제목</em>" },
        { kind: "table", rows: [["항목", "값"]], headerRow: true },
        { kind: "list", listKind: "bullet", items: ["<strong>가</strong>", "나"] },
      ],
    },
    {
      kind: "table_create",
      index: 2,
      rows: 2,
      cols: 2,
      cells: [["a", "<em>b</em>"], ["c", "d"]],
      headerRow: true,
      inline: false,
    },
    {
      kind: "table_replace_cell",
      index: 1,
      controlIndex: 1,
      row: 0,
      col: 1,
      paragraphs: ["<strong>바뀜</strong>"],
    },
    {
      kind: "table_format_cell",
      index: 1,
      controlIndex: 1,
      cellIndex: 2,
      format: { underline: true },
      paragraphFormat: { alignment: "right" },
    },
    { kind: "table_structure", index: 1, controlIndex: 1, action: "insert_row", row: 0, below: false },
    { kind: "table_structure", index: 1, controlIndex: 1, action: "insert_column", col: 0, right: false },
    { kind: "table_structure", index: 1, controlIndex: 1, action: "merge_cells", startRow: 0, startCol: 0, endRow: 0, endCol: 1 },
    { kind: "table_structure", index: 1, controlIndex: 1, action: "split_cell", row: 1, col: 1 },
  ]);

  const entries = [];
  const change = (kind, label, before, after, location, extra) => ({ kind, label, before, after, location, ...extra });
  ops.hwpEntries(
    { op: "doc.replace_span", index: 0, search: "문단", replace: "<strong>강조</strong> 문단" },
    entries,
    change,
  );
  ops.hwpEntries(
    { op: "doc.table", index: 1, action: "replace_cell", controlIndex: 1, row: 0, col: 1, text: "<em>새 값</em>" },
    entries,
    change,
  );
  ops.hwpEntries(
    { op: "doc.table", index: 2, action: "create", cells: [["<em>제목</em>", "값"]], headerRow: true },
    entries,
    change,
  );
  ops.hwpEntries({ op: "doc.format_span", index: 0, search: "문단", format: { bold: true } }, entries, change);
  ops.hwpEntries({ op: "doc.format_paragraph", index: 2, format: { alignment: "center" } }, entries, change);
  assert.equal(entries[0].before, "첫째 문단입니다");
  assert.equal(entries[0].after, "첫째 강조 문단입니다");
  assert.equal(entries[1].before, "값");
  assert.equal(entries[1].after, "새 값");
  assert.equal(entries[2].after, "제목 | 값");
  assert.match(entries[3].label, /글자 서식/);
  assert.match(entries[4].label, /문단 서식/);

  const read = await ops.readDocBlocksTool("HWP", { startIndex: 1, count: 1 }, () => []);
  const readText = read.lines.join("\n");
  assert.match(readText, /\[표 2×2 #1\]/);
  assert.match(readText, /\(0,0\) 항목/);
  assert.match(readText, /\(1,1\) 100/);
});

test("HWP UI validation accepts rich/table operations and rejects malformed or unsafe ones", async () => {
  const env = createUiEnv("copilot-agent-loop.js", "copilot-tool-registry.js");
  const verify = env.__CONSORSOFFICE_COPILOT_VERIFY_OPS__;
  const snapshot = makeHwpSnapshot();
  snapshot.byIndex = new Map(snapshot.paragraphs.map((p) => [p.index, p]));
  const ctx = { getHwpSnapshot: () => snapshot };

  const validOps = [
    { kind: "doc.replace_span", index: 0, search: "문단", replace: "<strong>강조</strong> 문단" },
    { kind: "doc.replace_paragraphs", replacements: [{ index: 0, text: "<em>기울임</em>" }] },
    {
      kind: "doc.replace_paragraphs",
      startIndex: 2,
      endIndex: 2,
      blocks: [
        { heading: 2, text: "<mark>제목</mark>" },
        { table: { rows: [["가", "<strong>나</strong>"]] } },
        { list: "ordered", items: ["하나", "둘"] },
      ],
    },
    { kind: "doc.append", blocks: [{ table: { rows: [["ㄱ", "ㄴ"]] } }] },
    { kind: "doc.format_span", index: 0, search: "문단", format: { bold: true } },
    { kind: "doc.format_span", index: 0, start: 0, end: 2, format: { color: "#FF0000" } },
    { kind: "doc.format_paragraph", index: 2, format: { alignment: "center" } },
    { kind: "doc.table", index: 1, action: "replace_cell", controlIndex: 1, row: 0, col: 1, text: "<strong>값</strong>" },
    { kind: "doc.table", index: 1, action: "replace_cell", controlIndex: 1, cellIndex: 2, paragraphs: ["<em>a</em>", "b"] },
    {
      kind: "doc.table",
      index: 1,
      action: "format_cell",
      controlIndex: 1,
      cellIndex: 3,
      format: { bold: true },
      paragraphFormat: { alignment: "right" },
    },
    { kind: "doc.table", index: 1, action: "insert_row", controlIndex: 1, row: 0, below: false },
    { kind: "doc.table", index: 1, action: "delete_row", controlIndex: 1, row: 1 },
    { kind: "doc.table", index: 1, action: "insert_column", controlIndex: 1, col: 0, right: false },
    { kind: "doc.table", index: 1, action: "delete_column", controlIndex: 1, col: 1 },
    { kind: "doc.table", index: 1, action: "merge_cells", controlIndex: 1, startRow: 0, startCol: 0, endRow: 0, endCol: 1 },
    { kind: "doc.table", index: 1, action: "split_cell", controlIndex: 1, row: 1, col: 1 },
    { kind: "doc.table", index: 2, action: "create", rows: 2, cols: 2, cells: [["a", "<em>b</em>"], ["c", "d"]], headerRow: true },
  ];
  const valid = await verify("HWP", validOps, ctx);
  assert.equal(valid.ok, true, valid.issues.join("\n"));

  const invalidCases = [
    [
      { kind: "doc.replace_span", index: 0, search: "문단", replace: "<script>x</script>" },
      /지원하지 않는 태그/,
    ],
    [
      { kind: "doc.replace_paragraphs", replacements: [{ index: 0, text: "<iframe src=x></iframe>" }] },
      /지원하지 않는 태그/,
    ],
    [
      { kind: "doc.append", blocks: [{ table: { rows: [["ok", "<img src=x>"]] } }] },
      /표 셀에 지원하지 않는 태그/,
    ],
    [
      { kind: "doc.format_span", index: 0, search: "문단", format: { bogus: true } },
      /허용되지 않은 속성/,
    ],
    [
      { kind: "doc.format_span", index: 0, search: "문단", start: 0, end: 1, format: { bold: true } },
      /하나만 지정/,
    ],
    [
      { kind: "doc.format_span", index: 0, search: "없는말", format: { bold: true } },
      /찾지 못했습니다/,
    ],
    [
      { kind: "doc.format_paragraph", index: 0, format: { marginMiddle: 10 } },
      /허용되지 않은 속성/,
    ],
    [
      { kind: "doc.format_paragraph", index: 0, format: {} },
      /속성이 비어/,
    ],
    [
      { kind: "doc.table", index: 0, action: "create", rows: 2, cols: 2 },
      /비어 있지 않습니다/,
    ],
    [
      { kind: "doc.table", index: 2, action: "create", rows: 2, cols: 2, cells: [["a"]] },
      /모양/,
    ],
    [
      { kind: "doc.table", index: 1, action: "insert_column", controlIndex: 1 },
      /표 칸 위치/,
    ],
    [
      { kind: "doc.table", index: 1, action: "delete_row", controlIndex: 1, row: 5 },
      /표 줄 위치/,
    ],
    [
      { kind: "doc.table", index: 1, action: "split_cell", controlIndex: 1, row: 1, col: 5 },
      /표 줄\/칸 위치/,
    ],
    [
      { kind: "doc.table", index: 1, action: "replace_cell", controlIndex: 1, cellIndex: 9, text: "x" },
      /셀 번호/,
    ],
    [
      { kind: "doc.table", index: 1, action: "replace_cell", controlIndex: 1, row: 0, col: 1, text: "<script>x</script>" },
      /지원하지 않는 태그/,
    ],
    [
      { kind: "doc.table", index: 1, action: "format_cell", controlIndex: 1, row: 0, col: 1, format: { unknown: 1 } },
      /허용되지 않은 속성/,
    ],
  ];
  for (const [op, pattern] of invalidCases) {
    const res = await verify("HWP", [op], ctx);
    assert.equal(res.ok, false, `expected rejection for ${JSON.stringify(op)}`);
    assert.ok(res.issues.some((issue) => pattern.test(issue)), `${pattern} not in ${JSON.stringify(res.issues)}`);
  }

  const registry = env.__CONSORSOFFICE_COPILOT_TOOL_REGISTRY__.createDefaultToolRegistry();
  for (const name of ["doc.format_span", "doc.format_paragraph", "doc.table"]) {
    const tool = registry.getTool(name);
    assert.ok(tool, `${name} must be registered`);
    assert.deepEqual(tool.modules, name === "doc.table" ? ["HWP"] : ["DOC", "HWP"]);
    assert.equal(tool.category, "edit");
  }
  const review = await registry.reviewOperations("HWP", validOps);
  assert.equal(review.ok, true, review.issues.join("\n"));
  const rejected = await registry.reviewOperations("HWP", [{ kind: "doc.table", index: 0 }]);
  assert.equal(rejected.ok, false, "doc.table requires action and index");
});

test("HWP planner and performer support rich/table operations and strip markup from typing previews", async () => {
  const env = createUiEnv("copilot-tool-registry.js", "copilot-real-turn.js", "copilot-perform-hwp.js");
  const applied = [];
  const planner = env.__CONSORSOFFICE_COPILOT_REAL_TURN__.createEmbedHwpPlanner({
    hwpApi: {
      frame: () => ({ getBoundingClientRect: () => ({ left: 0, top: 0, width: 600, height: 400 }) }),
      paragraphInfo: (index) => ({ index: Number.isInteger(index) ? index : 0, text: index === "end" ? "기존 본문" : "첫째 문단", generation: 1 }),
      paragraphRect: async (index) => ({ left: 10, top: 10 + Number(index || 0) * 20, width: 120, height: 20 }),
      previewText: async (params) => ({ ok: true, appliedLength: Array.from(params?.text || "").length, cursorOffset: 1, caret: {} }),
    },
    applyHwpOperations: async (ops) => {
      applied.push(ops);
      return { applied: true };
    },
  });

  assert.equal(planner.supports({ kind: "doc.format_span", index: 0, format: { bold: true } }), 1);
  assert.equal(planner.supports({ kind: "doc.format_paragraph", index: 0, format: { alignment: "center" } }), 1);
  assert.equal(planner.supports({ kind: "doc.table", index: 1, action: "insert_row", row: 0 }), 1);
  assert.equal(planner.supports({ kind: "doc.replace_span", index: 0, search: "a", replace: "b" }), 1);
  assert.equal(planner.supports({ kind: "doc.unknown" }), 0);

  const tablePlan = planner.plan({ kind: "doc.table", index: 1, action: "insert_row", row: 0 });
  assert.equal(tablePlan.steps[0].act, "hwp");
  assert.equal(tablePlan.steps[0].index, 1);
  assert.equal(tablePlan.steps[0].label, "문단 2");
  assert.equal(tablePlan.steps[0].structural, true);
  await tablePlan.steps[0].run();
  assert.equal(applied.length, 1);
  assert.equal(applied[0][0].kind, "doc.table");

  const paragraphPlan = planner.plan({ kind: "doc.format_paragraph", index: 2, format: { alignment: "center" } });
  assert.equal(paragraphPlan.steps[0].index, 2);
  assert.equal(paragraphPlan.steps[0].label, "문단 3");
  assert.equal(paragraphPlan.steps[0].structural, false);
  assert.equal(paragraphPlan.steps[0].typing, null);

  const appendPlan = planner.plan({ kind: "doc.append", blocks: [{ heading: 2, text: "<em>제목</em>" }] });
  assert.equal(appendPlan.steps[0].structural, true);
  assert.equal(appendPlan.steps[0].typingQueue[0].text, " 제목");

  const spanPlan = planner.plan({ kind: "doc.replace_span", index: 0, search: "문단", replace: "<strong>강조</strong>" });
  assert.equal(spanPlan.steps[0].structural, false);
  assert.equal(spanPlan.steps[0].typingQueue[0].text, "강조");
  assert.equal(spanPlan.steps[0].typingQueue[0].deleteCount, 2);
  assert.equal(spanPlan.steps[0].typingQueue[0].charOffset, 3);

  const richPlan = planner.plan({ kind: "doc.replace_paragraphs", replacements: [{ index: 0, text: "<em>새 글</em>" }] });
  assert.equal(richPlan.steps[0].typingQueue[0].text, "새 글");

  const multilineSpan = planner.plan({ kind: "doc.replace_span", index: 0, search: "문단", replace: "<strong>첫 줄</strong><br>둘째 줄" });
  assert.equal(multilineSpan.steps[0].typingQueue.length, 0, "multi-line rich spans skip character typing preview");

  const blockPlan = planner.plan({
    kind: "doc.replace_paragraphs",
    startIndex: 0,
    endIndex: 0,
    blocks: [{ table: { rows: [["a", "b"]] } }],
  });
  assert.equal(blockPlan.steps[0].structural, true);

  const performer = env.__CONSORSOFFICE_COPILOT_PERFORM_HWP__.createHwpPerformance({ hwpApi: {} });
  for (const [kind, op, index] of [
    ["doc.format_span", { op: "doc.format_span", index: 3, format: { bold: true } }, 3],
    ["doc.format_paragraph", { op: "doc.format_paragraph", index: 1, format: { alignment: "center" } }, 1],
    ["doc.table", { op: "doc.table", index: 2, action: "create" }, 2],
  ]) {
    assert.deepEqual(performer.collect(op, 0, kind), [
      { owner: "hwp", opIndex: 0, kind: "hwp-paragraph", entry: 0, text: "", index },
    ]);
  }
});

test("HWP preview entries show concise Korean summaries for format and table actions", async () => {
  const env = createUiEnv("copilot-ext-ops.js");
  const { host: hwpHost } = createHwpHost();
  const ops = env.__CONSORSOFFICE_CREATE_COPILOT_EXT_OPS__({
    document: {},
    getHwpHost: () => hwpHost,
    sheetDataStore: {},
  });
  await ops.refreshHwpSnapshot();
  const entries = [];
  const change = (kind, label, before, after, location, extra) => ({ kind, label, before, after, location, ...extra });

  ops.hwpEntries(
    { op: "doc.format_span", index: 0, search: "문단", format: { bold: true, italic: true, textColor: "#FF0000" } },
    entries,
    change,
  );
  ops.hwpEntries(
    { op: "doc.format_paragraph", index: 2, format: { alignment: "center", lineSpacing: 180 } },
    entries,
    change,
  );
  ops.hwpEntries(
    { op: "doc.table", index: 1, action: "format_cell", row: 0, col: 1, format: { underline: true }, paragraphFormat: { alignment: "right" } },
    entries,
    change,
  );
  ops.hwpEntries({ op: "doc.table", index: 1, action: "insert_row", row: 0, below: true }, entries, change);
  ops.hwpEntries({ op: "doc.table", index: 1, action: "delete_row", row: 1 }, entries, change);
  ops.hwpEntries({ op: "doc.table", index: 1, action: "insert_column", col: 0, right: false }, entries, change);
  ops.hwpEntries({ op: "doc.table", index: 1, action: "delete_column", col: 1 }, entries, change);
  ops.hwpEntries({ op: "doc.table", index: 1, action: "merge_cells", startRow: 0, startCol: 0, endRow: 0, endCol: 1 }, entries, change);
  ops.hwpEntries({ op: "doc.table", index: 1, action: "split_cell", row: 1, col: 1 }, entries, change);

  assert.equal(entries[0].after, "굵게, 기울임, #FF0000");
  assert.equal(entries[1].after, "가운데 정렬, 줄 간격 180%");
  assert.equal(entries[2].after, "(0,1) 셀: 밑줄 / 오른쪽 정렬");
  assert.equal(entries[3].after, "1행 아래 줄 추가");
  assert.equal(entries[4].after, "2행 줄 삭제");
  assert.equal(entries[5].after, "1열 왼쪽 칸 추가");
  assert.equal(entries[6].after, "2열 칸 삭제");
  assert.equal(entries[7].after, "(0,0)~(0,1) 셀 합치기");
  assert.equal(entries[8].after, "(1,1) 셀 나누기");
});

test("HWP documentGeneration change detection blocks stale undo after manual edit and supports multi-op undo", async () => {
  const env = createUiEnv("copilot-ext-ops.js", "copilot-real-turn.js");
  const snapshot = makeHwpSnapshot();
  const changeListeners = new Set();
  const undoCalls = [];
  const hwpHost = {
    usesLegacy: () => false,
    getStatus: () => "ready",
    onChange: (fn) => { changeListeners.add(fn); },
    onStatus: () => {},
    call: async (method, params) => {
      if (method === "readParagraphRange") {
        const start = Number(params?.startIndex) || 0;
        const count = Number(params?.count) || 200;
        return {
          ...snapshot,
          paragraphs: snapshot.paragraphs.filter((p) => p.index >= start && p.index < start + count),
        };
      }
      if (method === "applyCopilotEdits") {
        snapshot.documentGeneration += 1;
        return { ok: true, documentGeneration: snapshot.documentGeneration };
      }
      if (method === "automation.execute" && params?.id === "edit:undo") {
        undoCalls.push(params.id);
        snapshot.documentGeneration += 1;
        return { ok: true };
      }
      return { ok: true };
    },
  };

  const extOps = env.__CONSORSOFFICE_CREATE_COPILOT_EXT_OPS__({
    document: {},
    getHwpHost: () => hwpHost,
    sheetDataStore: {},
  });
  await extOps.refreshHwpSnapshot();

  // Multi-op turn under instantApply=false tracks hwpUndoSteps = 3.
  let committedMeta = null;
  const turn = env.__CONSORSOFFICE_COPILOT_REAL_TURN__.createRealTurn({
    real: {
      run: (_mod, ops) => ({
        done: (async () => {
          for (const op of ops) await extOps.applyHwpOperations([op]);
          return { completed: ops.length, locations: [], rest: [], aborted: null, failure: null };
        })(),
        stop() {},
        discard() {},
      }),
    },
    performer: { perform: () => ({ active: false, done: Promise.resolve({ operations: [] }) }) },
    applyOperations: async (_mod, _mode, ops) => extOps.applyHwpOperations(ops),
    restoreSnapshot: async () => {},
    beginGroup: () => {},
    endGroup: () => {},
    commit: (_snap, _turnId, _mod, _locs, meta) => { committedMeta = meta; },
    afterReal: () => {},
    setActiveRun: () => {},
    endRun: () => {},
    isInstantApply: () => false,
    isEmbedHwp: () => true,
  });

  const opList = [
    { op: "doc.format_paragraph", index: 0, format: { alignment: "center" } },
    { op: "doc.format_paragraph", index: 2, format: { alignment: "right" } },
    { op: "doc.format_span", index: 0, search: "문단", format: { bold: true } },
  ];
  const res = await turn.apply("HWP", "edit", opList, "t-multi", [{ real: true, ops: opList }], undefined, { instantApply: false });
  assert.equal(res.applied, true);
  assert.equal(committedMeta.hwpUndoSteps, 3);
  const afterGen = extOps.getHwpSnapshot().documentGeneration;
  assert.equal(afterGen, 8);
  assert.equal(extOps.canUndoHwpSync(afterGen), true);

  // Undo runs 3 edit:undo steps when generation matches.
  assert.equal(await extOps.undoHwpTurn(afterGen, committedMeta.hwpUndoSteps), true);
  assert.equal(undoCalls.length, 3);

  // Simulate manual edit emitting `edited` with bumped documentGeneration: blocks stale undo.
  const genBeforeManual = extOps.getHwpSnapshot().documentGeneration;
  snapshot.documentGeneration += 1;
  for (const fn of changeListeners) {
    fn({ payload: { reason: "edited", documentGeneration: snapshot.documentGeneration } });
  }
  assert.equal(extOps.canUndoHwpSync(genBeforeManual), false);
  assert.equal(await extOps.undoHwpTurn(genBeforeManual, 2), false);
  assert.equal(undoCalls.length, 3, "stale undo must not invoke edit:undo");
});

test("HWP tool registry includes synced redline, comment, and template field tools", () => {
  const env = createUiEnv("copilot-tool-registry.js");
  const registry = env.__CONSORSOFFICE_COPILOT_TOOL_REGISTRY__.createDefaultToolRegistry();
  assert.deepEqual(registry.getTool("doc.suggest_redline").modules, ["DOC", "HWP"]);
  assert.deepEqual(registry.getTool("doc.add_comment").modules, ["DOC", "HWP"]);
  assert.deepEqual(registry.getTool("hwp.fill_template_fields").modules, ["HWP"]);
});
