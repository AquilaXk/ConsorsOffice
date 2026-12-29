import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("hwp-host.js whitelists new native large-doc and table property ops", () => {
  const hostSrc = fs.readFileSync(
    path.join(REPO, "crates/consorsoffice-app/ui/hwp-host.js"),
    "utf8",
  );
  for (const op of [
    "readParagraphRangeCursor",
    "readTableRows",
    "getTableProperties",
    "setTableProperties",
    "patchTableRows",
    "createTable",
  ]) {
    assert.ok(
      hostSrc.includes(`"${op}"`),
      `ALLOWED_HWP_SESSION_OPS must whitelist ${op}`,
    );
  }
});

test("copilot-bridge: cursor pagination streams >512 paragraphs and validates generation/bounds", async () => {
  const bridge = await import("../apps/hwp-studio/src/embed/copilot-bridge.ts");
  assert.equal(typeof bridge.readParagraphRangeAsync, "function");

  const total = 650;
  const paragraphs = Array.from({ length: total }, (_, i) => `문단-${i}`);
  let directCalls = 0;
  const wasm = {
    pageCount: 18,
    documentGeneration: 7,
    getSectionCount: () => 1,
    getParagraphCount: () => total,
    getParagraphLength: (_s, p) => paragraphs[p]?.length ?? 0,
    getTextRange: (_s, p, o, c) => (paragraphs[p] ?? "").slice(o, o + c),
    getControlTextPositions: () => [],
    replaceText: () => ({ ok: true }),
    insertText: () => ({ ok: true }),
    deleteText: () => ({ ok: true }),
    splitParagraph: () => ({ ok: true }),
    mergeParagraph: () => ({ ok: true }),
    async readParagraphRangeAsync(params) {
      directCalls += 1;
      if (params.expectedDocumentGeneration !== undefined && params.expectedDocumentGeneration !== 7) {
        throw new Error("documentGeneration mismatch");
      }
      let startIndex = params.startIndex ?? 0;
      if (typeof params.cursor === "string") {
        const m = /^v1:(\d+):(\d+)$/.exec(params.cursor);
        if (!m || Number(m[1]) !== 7) throw new Error("invalid or stale cursor");
        startIndex = Number(m[2]);
      }
      const count = params.count ?? 200;
      const slice = paragraphs.slice(startIndex, startIndex + count);
      const next = startIndex + slice.length;
      const hasMore = next < total;
      return {
        documentGeneration: 7,
        pageCount: 18,
        totalParagraphs: total,
        startIndex,
        nextStartIndex: hasMore ? next : null,
        nextCursor: hasMore ? `v1:7:${next}` : null,
        hasMore,
        truncatedByBytes: false,
        paragraphs: slice.map((text, offset) => ({
          index: startIndex + offset,
          section: 0,
          paragraph: startIndex + offset,
          text,
          hasControls: false,
        })),
      };
    },
  };

  const seen = [];
  let cursor = undefined;
  let pages = 0;
  while (true) {
    const params = bridge.parseReadParagraphRangeParams(
      cursor ? { cursor, count: 200, expectedDocumentGeneration: 7 } : { startIndex: 0, count: 200, expectedDocumentGeneration: 7 },
    );
    const res = await bridge.readParagraphRangeAsync(wasm, null, params);
    pages += 1;
    for (const p of res.paragraphs) seen.push(p.index);
    if (!res.hasMore) break;
    assert.equal(typeof res.nextCursor, "string");
    cursor = res.nextCursor;
    assert.ok(pages <= 10);
  }
  assert.equal(directCalls, 4);
  assert.equal(seen.length, total);
  assert.equal(seen[649], 649);

  // Stale generation fails closed
  await assert.rejects(
    () => bridge.readParagraphRangeAsync(
      wasm,
      null,
      bridge.parseReadParagraphRangeParams({ startIndex: 0, count: 10, expectedDocumentGeneration: 999 }),
    ),
    /documentGeneration/,
  );

  // Oversized maxBytes or invalid cursor fails closed
  assert.throws(() => bridge.parseReadParagraphRangeParams({ startIndex: 0, count: 10, maxBytes: 65537 }));
  assert.throws(() => bridge.parseReadParagraphRangeParams({ cursor: "", count: 10 }));
});

test("copilot-bridge: readTableRows reads 200+ row / 1,200-cell tables beyond 64x32 cap", async () => {
  const bridge = await import("../apps/hwp-studio/src/embed/copilot-bridge.ts");
  assert.equal(typeof bridge.parseReadTableRowsParams, "function");
  assert.equal(typeof bridge.readTableRowsAsync, "function");

  const totalRows = 200;
  const cols = 6;
  const wasm = {
    pageCount: 12,
    documentGeneration: 3,
    getSectionCount: () => 1,
    getParagraphCount: () => 1,
    getParagraphLength: () => 0,
    getTextRange: () => "",
    getControlTextPositions: () => [0],
    replaceText: () => ({ ok: true }),
    insertText: () => ({ ok: true }),
    deleteText: () => ({ ok: true }),
    splitParagraph: () => ({ ok: true }),
    mergeParagraph: () => ({ ok: true }),
    async readTableRowsAsync(params) {
      const startRow = params.startRow ?? 0;
      const rowCount = Math.min(params.rowCount ?? 64, totalRows - startRow);
      const cells = [];
      for (let r = startRow; r < startRow + rowCount; r += 1) {
        for (let c = 0; c < cols; c += 1) {
          cells.push({ row: r, col: c, rowSpan: 1, colSpan: 1, isHeader: r === 0, text: `R${r}C${c}` });
        }
      }
      const nextRow = startRow + rowCount;
      const hasMore = nextRow < totalRows;
      return {
        documentGeneration: 3,
        rowCount: totalRows,
        colCount: cols,
        startRow,
        nextRow: hasMore ? nextRow : null,
        nextCursor: hasMore ? `v1:3:${nextRow}` : null,
        hasMore,
        truncatedByBytes: false,
        treatAsChar: false,
        repeatHeader: true,
        pageBreak: "Cell",
        cells,
      };
    },
  };

  const params = bridge.parseReadTableRowsParams({ index: 0, controlIndex: 0, startRow: 150, rowCount: 50 });
  const res = await bridge.readTableRowsAsync(wasm, params);
  assert.equal(res.rowCount, 200);
  assert.equal(res.colCount, 6);
  assert.equal(res.cells.length, 50 * 6);
  assert.equal(res.cells[res.cells.length - 1].text, "R199C5");
  assert.equal(res.treatAsChar, false);
  assert.equal(res.repeatHeader, true);
  assert.equal(res.pageBreak, "Cell");

  // Fail-Closed bounds on readTableRows params
  assert.throws(() => bridge.parseReadTableRowsParams({ index: 0, rowCount: 257 }));
  assert.throws(() => bridge.parseReadTableRowsParams({ index: 0, rowCount: 0 }));
  assert.throws(() => bridge.parseReadTableRowsParams({ index: 0, maxBytes: 256 * 1024 + 1 }));
});

test("copilot-bridge: table_patch_rows validation, native atomic execution, and multi-page layout lint", async () => {
  const bridge = await import("../apps/hwp-studio/src/embed/copilot-bridge.ts");
  assert.equal(typeof bridge.lintMultiPageTableLayout, "function");
  assert.equal(typeof bridge.applyCopilotEditsAsync, "function");

  // Multi-page table layout lint flags treatAsChar=true and pageBreak='None' on >=15 row or >1 page tables
  const badLint = bridge.lintMultiPageTableLayout({
    rowCount: 20,
    colCount: 4,
    treatAsChar: true,
    repeatHeader: false,
    pageBreak: "None",
    hasHeaderRow: true,
  });
  assert.equal(badLint.ok, false);
  assert.equal(badLint.isMultiPageCandidate, true);
  assert.ok(badLint.issues.some((i) => i.code === "treat_as_char_clips_multipage"));
  assert.ok(badLint.issues.some((i) => i.code === "page_break_none_blocks_split"));
  assert.ok(badLint.issues.some((i) => i.code === "missing_repeat_header"));
  assert.deepEqual(badLint.recommendedProperties, {
    treatAsChar: false,
    pageBreak: "Cell",
    repeatHeader: true,
  });

  const goodLint = bridge.lintMultiPageTableLayout({
    rowCount: 20,
    colCount: 4,
    treatAsChar: false,
    repeatHeader: true,
    pageBreak: "Cell",
  });
  assert.equal(goodLint.ok, true);
  assert.equal(goodLint.issues.length, 0);

  // table_patch_rows validation: accepts <=256 rows / <=4096 cells / <=256 KiB and rejects overflows
  const valid = bridge.parseApplyCopilotEditsParams({
    expectedDocumentGeneration: 2,
    steps: [{
      kind: "table_patch_rows",
      index: 0,
      controlIndex: 0,
      preserveMultiPageLayout: true,
      rows: [
        { row: 0, cells: ["항목", "금액"] },
        { row: 15, cells: ["합계", "1000"] },
      ],
    }],
  });
  assert.equal(valid.steps[0].kind, "table_patch_rows");

  assert.throws(() => bridge.parseApplyCopilotEditsParams({
    steps: [{
      kind: "table_patch_rows",
      index: 0,
      rows: Array.from({ length: 257 }, (_, i) => ({ row: i, cells: ["a"] })),
    }],
  }));
  assert.throws(() => bridge.parseApplyCopilotEditsParams({
    steps: [{
      kind: "table_patch_rows",
      index: 0,
      rows: Array.from({ length: 200 }, (_, i) => ({ row: i, cells: Array.from({ length: 21 }, () => "x") })),
    }],
  }));

  // Native patchTableRowsAsync execution path
  let patchPayload = null;
  let currentGen = 2;
  const wasm = {
    pageCount: 3,
    get documentGeneration() { return currentGen; },
    getSectionCount: () => 1,
    getParagraphCount: () => 1,
    getParagraphLength: () => 0,
    getTextRange: () => "",
    getControlTextPositions: () => [0],
    replaceText: () => ({ ok: true }),
    insertText: () => ({ ok: true }),
    deleteText: () => ({ ok: true }),
    splitParagraph: () => ({ ok: true }),
    mergeParagraph: () => ({ ok: true }),
    async patchTableRowsAsync(params) {
      patchPayload = params;
      currentGen = 3;
      return {
        ok: true,
        documentGeneration: 3,
        updatedCells: 4,
        updatedRows: 2,
        treatAsChar: false,
        repeatHeader: true,
        pageBreak: "Cell",
      };
    },
  };
  const input = {
    getCursorPosition: () => ({ sectionIndex: 0, paragraphIndex: 0, charOffset: 0 }),
    getSelection: () => null,
    moveCursorTo: () => true,
    executeOperation: (desc) => desc.operation(wasm),
  };
  const applied = await bridge.applyCopilotEditsAsync(wasm, input, valid);
  assert.equal(applied.ok, true);
  assert.equal(applied.documentGeneration, 3);
  assert.equal(patchPayload.section, 0);
  assert.equal(patchPayload.para, 0);
  assert.equal(patchPayload.tableIndex, 0);
  assert.equal(patchPayload.preserveMultiPageLayout, true);
});

test("rpc-router: routes readTableRows and readParagraphRange cursor params", async () => {
  const { routeEmbedRequest } = await import("../apps/hwp-studio/src/embed/rpc-router.ts");
  let seen = null;
  const handlers = {
    async readTableRows(params) {
      seen = params;
      return { ok: true, rowCount: 100, colCount: 4, cells: [] };
    },
  };
  const res = await routeEmbedRequest("readTableRows", { index: 2, controlIndex: 0, startRow: 10, rowCount: 20 }, handlers);
  assert.equal(res.rowCount, 100);
  assert.equal(seen.index, 2);
  assert.equal(seen.startRow, 10);
  assert.equal(seen.rowCount, 20);
});

test("copilot-bridge: readDocumentOutlineAsync exposes table layout metadata, headerSummary, and styles", async () => {
  const bridge = await import("../apps/hwp-studio/src/embed/copilot-bridge.ts");
  const wasm = {
    pageCount: 6,
    documentGeneration: 4,
    getSectionCount: () => 1,
    getParagraphCount: () => 700,
    getParagraphLength: () => 0,
    getTextRange: () => "",
    getControlTextPositions: () => [],
    replaceText: () => ({ ok: true }),
    insertText: () => ({ ok: true }),
    deleteText: () => ({ ok: true }),
    splitParagraph: () => ({ ok: true }),
    mergeParagraph: () => ({ ok: true }),
    async readDocumentOutlineAsync() {
      return {
        documentGeneration: 4,
        pageCount: 6,
        sectionCount: 1,
        totalParagraphs: 700,
        sections: [{ section: 0, startParagraphIndex: 0, paragraphCount: 700 }],
        items: [
          { kind: "heading", index: 0, section: 0, paragraph: 0, level: 1, text: "제1장 사업 개요" },
          {
            kind: "table",
            index: 610,
            section: 0,
            paragraph: 610,
            controlIndex: 0,
            rowCount: 45,
            colCount: 5,
            treatAsChar: false,
            repeatHeader: true,
            pageBreak: "Cell",
            headerSummary: "연번 | 항목 | 단가 | 수량 | 합계",
          },
        ],
        styles: [
          { id: 0, name: "바탕글", englishName: "Normal" },
          { id: 1, name: "개요 1", englishName: "Outline 1" },
        ],
        truncated: false,
      };
    },
  };

  const outline = await bridge.readDocumentOutlineAsync(wasm);
  assert.equal(outline.totalParagraphs, 700);
  assert.equal(outline.items.length, 2);
  assert.equal(outline.items[1].kind, "table");
  assert.equal(outline.items[1].rowCount, 45);
  assert.equal(outline.items[1].treatAsChar, false);
  assert.equal(outline.items[1].repeatHeader, true);
  assert.equal(outline.items[1].pageBreak, "Cell");
  assert.equal(outline.items[1].headerSummary, "연번 | 항목 | 단가 | 수량 | 합계");
  assert.equal(outline.styles.length, 2);
  assert.equal(outline.styles[0].name, "바탕글");
});

test("copilot-bridge: sync table_patch_rows fallback preserves multi-page layout on >=15 row tables", async () => {
  const bridge = await import("../apps/hwp-studio/src/embed/copilot-bridge.ts");
  const cells = new Map();
  for (let r = 0; r < 18; r += 1) {
    for (let c = 0; c < 2; c += 1) {
      cells.set(r * 2 + c, { row: r, col: c, text: "" });
    }
  }
  let appliedProps = null;
  const wasm = {
    pageCount: 2,
    documentGeneration: 1,
    getSectionCount: () => 1,
    getParagraphCount: () => 1,
    getParagraphLength: () => 0,
    getTextRange: () => "",
    getControlTextPositions: () => [0],
    replaceText: () => ({ ok: true }),
    insertText: () => ({ ok: true }),
    deleteText: () => ({ ok: true }),
    splitParagraph: () => ({ ok: true }),
    mergeParagraph: () => ({ ok: true }),
    getTableDimensions: () => ({ rowCount: 18, colCount: 2, cellCount: 36 }),
    getCellInfo: (_s, _p, _c, idx) => ({ row: Math.floor(idx / 2), col: idx % 2, rowSpan: 1, colSpan: 1 }),
    getCellParagraphCount: () => 1,
    getCellParagraphLength: (_s, _p, _c, idx) => cells.get(idx)?.text.length ?? 0,
    getTextInCell: (_s, _p, _c, idx) => cells.get(idx)?.text ?? "",
    deleteTextInCell: (_s, _p, _c, idx) => { cells.get(idx).text = ""; return { ok: true }; },
    insertTextInCell: (_s, _p, _c, idx, _cp, _off, txt) => { cells.get(idx).text += txt; return { ok: true }; },
    splitParagraphInCell: () => ({ ok: true }),
    mergeParagraphInCell: () => ({ ok: true }),
    setTableProperties: (_s, _p, _c, props) => { appliedProps = props; return { ok: true }; },
  };
  const input = {
    getCursorPosition: () => ({ sectionIndex: 0, paragraphIndex: 0, charOffset: 0 }),
    getSelection: () => null,
    moveCursorTo: () => true,
    executeOperation: (desc) => desc.operation(wasm),
  };

  const res = bridge.applyCopilotEdits(
    wasm,
    input,
    bridge.parseApplyCopilotEditsParams({
      steps: [{
        kind: "table_patch_rows",
        index: 0,
        controlIndex: 0,
        rows: [
          { row: 0, cells: ["제목", "값"] },
          { row: 17, cells: ["끝", "100"] },
        ],
      }],
    }),
  );
  assert.equal(res.ok, true);
  assert.equal(cells.get(0).text, "제목");
  assert.equal(cells.get(35).text, "100");
  assert.deepEqual(appliedProps, { treatAsChar: false, pageBreak: "Cell", repeatHeader: true });
});

test("WasmBridge: tracks _rustRevision strictly, rejects stale expectedDocumentGeneration, and ignores local layout refreshes", async () => {
  const { registerHooks } = await import("node:module");
  const { fileURLToPath, pathToFileURL } = await import("node:url");
  const hwpSrcRoot = path.join(REPO, "apps/hwp-studio/src");
  const hwpUpstreamRoot = path.join(hwpSrcRoot, "upstream");
  const resolveCandidate = (baseDir, rel) => {
    const clean = rel.replace(/\.(?:ts|js)$/, "");
    for (const cand of [
      path.join(baseDir, rel),
      path.join(baseDir, `${clean}.ts`),
      path.join(baseDir, clean, "index.ts"),
    ]) {
      if (fs.existsSync(cand) && fs.statSync(cand).isFile()) return cand;
    }
    return null;
  };
  const aliasHook = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier.startsWith("@/")) {
        const rel = specifier.slice(2);
        const hit = resolveCandidate(hwpSrcRoot, rel) || resolveCandidate(hwpUpstreamRoot, rel);
        if (hit) return nextResolve(pathToFileURL(hit).href, context);
      }
      if ((specifier.startsWith("./") || specifier.startsWith("../")) && context.parentURL?.startsWith("file://")) {
        const parentDir = path.dirname(fileURLToPath(context.parentURL));
        const direct = resolveCandidate(parentDir, specifier);
        if (direct) return nextResolve(pathToFileURL(direct).href, context);
        if (parentDir.startsWith(hwpUpstreamRoot)) {
          const relFromUpstream = path.relative(hwpUpstreamRoot, path.resolve(parentDir, specifier));
          const overlayHit = resolveCandidate(hwpSrcRoot, relFromUpstream);
          if (overlayHit) return nextResolve(pathToFileURL(overlayHit).href, context);
        }
      }
      return nextResolve(specifier, context);
    },
  });
  let WasmBridge;
  try {
    ({ WasmBridge } = await import("../apps/hwp-studio/src/core/wasm-bridge.ts"));
  } finally {
    aliasHook.deregister();
  }
  let rustRev = 0;
  const sentPayloads = [];
  const bridge = new WasmBridge({
    async invoke(payload) {
      sentPayloads.push(payload);
      if (payload.op === "createBlank") {
        rustRev = 0;
        return {
          response: {
            ok: true,
            sessionId: "hwp-s1",
            snapshot: {
              revision: rustRev,
              sectionCount: 1,
              pageCount: 1,
              paraCounts: [1],
              sourceFormat: "blank",
              pageInfos: [],
              editorCache: { sections: [{ totalParagraphs: 1, paragraphs: [{ text: "", controls: [] }] }] },
            },
          },
        };
      }
      if (payload.op === "readParagraphRangeCursor" || payload.op === "readTableRows") {
        if (payload.expectedDocumentGeneration !== undefined && payload.expectedDocumentGeneration !== rustRev) {
          return { response: { ok: false, error: `documentGeneration mismatch: expected ${payload.expectedDocumentGeneration}, actual ${rustRev}` } };
        }
        return {
          response: {
            ok: true,
            documentGeneration: rustRev,
            pageCount: 1,
            totalParagraphs: 1,
            startIndex: 0,
            hasMore: false,
            truncatedByBytes: false,
            paragraphs: [{ index: 0, section: 0, paragraph: 0, text: "hello", hasControls: false }],
            cells: [],
            rowCount: 1,
            colCount: 1,
            startRow: 0,
          },
        };
      }
      if (payload.op === "patchTableRows" || payload.op === "setTableProperties" || payload.op === "executeCommand") {
        if (payload.expectedDocumentGeneration !== undefined && payload.expectedDocumentGeneration !== rustRev) {
          return { response: { ok: false, error: `documentGeneration mismatch: expected ${payload.expectedDocumentGeneration}, actual ${rustRev}` } };
        }
        rustRev += 1;
        return {
          response: {
            ok: true,
            revision: rustRev,
            pageCount: 1,
            sectionCount: 1,
            canUndo: true,
            canRedo: false,
            result: { updatedCells: 1, updatedRows: 1, treatAsChar: false, repeatHeader: true, pageBreak: "Cell" },
          },
        };
      }
      return { response: { ok: true } };
    },
  });

  await bridge.createNewDocument();
  const initialGen = bridge.documentGeneration;
  assert.equal(initialGen, 1);
  assert.equal(bridge.rustRevision, 0);

  // Local UI-only layout/font refreshes must NEVER bump _rustRevision or documentGeneration.
  bridge.invalidateCanvasMetrics();
  bridge.invalidateCanvasMetricFonts();
  bridge.releaseCanvasFontResources();
  bridge.refreshLayout();
  assert.equal(bridge.rustRevision, 0);
  assert.equal(bridge.documentGeneration, initialGen);

  // Guarded read passes authoritative _rustRevision (0), NOT locally bumped _revision -> succeeds!
  const readOk = await bridge.readParagraphRangeAsync({
    startIndex: 0,
    count: 10,
    expectedDocumentGeneration: initialGen,
  });
  assert.equal(readOk.documentGeneration, initialGen);
  assert.equal(readOk.revision, 0);
  assert.equal(sentPayloads.at(-1).expectedDocumentGeneration, 0);

  // Mutating edit advances Rust revision 0 -> 1 and bumps documentGeneration 1 -> 2.
  const patchOk = await bridge.patchTableRowsAsync({
    section: 0,
    para: 0,
    tableIndex: 0,
    rows: [{ row: 0, cells: ["updated"] }],
    expectedDocumentGeneration: initialGen,
  });
  assert.equal(patchOk.revision, 1);
  assert.equal(patchOk.documentGeneration, initialGen + 1);
  assert.equal(bridge.rustRevision, 1);
  assert.equal(bridge.documentGeneration, initialGen + 1);

  // Stale expectedDocumentGeneration (initialGen = 1) MUST fail closed BEFORE invoking RPC!
  const countBeforeStale = sentPayloads.length;
  await assert.rejects(
    () => bridge.patchTableRowsAsync({
      section: 0,
      para: 0,
      tableIndex: 0,
      rows: [{ row: 0, cells: ["stale"] }],
      expectedDocumentGeneration: initialGen,
    }),
    /documentGeneration mismatch/,
  );
  await assert.rejects(
    () => bridge.readParagraphRangeAsync({ startIndex: 0, count: 10, expectedDocumentGeneration: initialGen }),
    /documentGeneration mismatch/,
  );
  await assert.rejects(
    () => bridge.readTableRowsAsync({ section: 0, para: 0, tableIndex: 0, expectedDocumentGeneration: initialGen }),
    /documentGeneration mismatch/,
  );
  await assert.rejects(
    () => bridge.setTablePropertiesAsync(0, 0, 0, { treatAsChar: false }, initialGen),
    /documentGeneration mismatch/,
  );
  assert.equal(sentPayloads.length, countBeforeStale, "stale guards must reject locally without overwriting expectedDocumentGeneration");

  // Fresh generation succeeds and sends authoritative _rustRevision (1).
  const setOk = await bridge.setTablePropertiesAsync(0, 0, 0, { treatAsChar: false }, bridge.documentGeneration);
  assert.equal(sentPayloads.at(-1).expectedDocumentGeneration, 1);
  assert.equal(setOk.revision, 2);
  assert.equal(setOk.documentGeneration, initialGen + 2);

  // Ephemeral cosmetic preview via runWithoutDocumentGenerationBump keeps documentGeneration stable
  // while advancing _rustRevision so subsequent applyCopilotEdits does not false-fail on generation mismatch.
  const genBeforePreview = bridge.documentGeneration;
  await bridge.runWithoutDocumentGenerationBump(async () => {
    bridge.replaceText(0, 0, 0, 0, "미리보기");
    await bridge.flushPendingOps();
  });
  assert.equal(bridge.documentGeneration, genBeforePreview, "cosmetic preview must not bump documentGeneration");
});
