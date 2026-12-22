import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  applyCopilotEdits,
  parseApplyCopilotEditsParams,
  readParagraphRange,
} from "../apps/hwp-studio/src/embed/copilot-bridge.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let enginePromise = null;

async function loadEngine() {
  if (!enginePromise) {
    enginePromise = (async () => {
      globalThis.measureTextWidth = (_font, text) => String(text).length * 10;
      const mod = await import(pathToFileURL(path.join(REPO, "vendor/rhwp-core/rhwp.js")).href);
      mod.initSync({ module: fs.readFileSync(path.join(REPO, "vendor/rhwp-core/rhwp_bg.wasm")) });
      return mod;
    })();
  }
  return enginePromise;
}

function blankDocument(engine) {
  const wasm = engine.HwpDocument.createEmpty();
  wasm.createBlankDocument();
  return wasm;
}

function twoParagraphDocument(engine) {
  const wasm = blankDocument(engine);
  const first = "첫째 문단입니다";
  wasm.insertText(0, 0, 0, first);
  wasm.splitParagraph(0, 0, Array.from(first).length);
  wasm.insertText(0, 1, 0, "둘째 문단입니다");
  return wasm;
}

function harness(wasm) {
  let cursor = { sectionIndex: 0, paragraphIndex: 0, charOffset: 0 };
  let selection = null;
  let snapshots = 0;
  const input = {
    getCursorPosition: () => cursor,
    getSelection: () => selection,
    moveCursorTo: (pos) => {
      cursor = pos;
      selection = null;
      return true;
    },
    executeOperation: (desc) => {
      snapshots += 1;
      desc.operation(wasm);
    },
  };
  const apply = (steps, extra = {}) =>
    applyCopilotEdits(wasm, input, parseApplyCopilotEditsParams({ steps, ...extra }));
  return { input, apply, snapshots: () => snapshots };
}

const charProps = (wasm, sec, para, offset) => JSON.parse(wasm.getCharPropertiesAt(sec, para, offset));
const paraProps = (wasm, sec, para) => JSON.parse(wasm.getParaPropertiesAt(sec, para));
const cellCharProps = (wasm, sec, para, control, cell, cellPara, offset) =>
  JSON.parse(wasm.getCellCharPropertiesAt(sec, para, control, cell, cellPara, offset));
const cellParaProps = (wasm, sec, para, control, cell, cellPara) =>
  JSON.parse(wasm.getCellParaPropertiesAt(sec, para, control, cell, cellPara));
const bodyText = (wasm, para) => wasm.getTextRange(0, para, 0, 120);

function findTableSnapshot(wasm, input, paraIndex) {
  const snap = readParagraphRange(wasm, input, { startIndex: 0, count: 50 });
  const entry = snap.paragraphs.find((p) => p.index === paraIndex);
  return { snap, entry, table: entry?.tables?.[0] || null };
}

test("HWP rich text keeps inline formatting on span replacement and applies explicit char/paragraph formats", async () => {
  const engine = await loadEngine();
  const wasm = twoParagraphDocument(engine);
  const { input, apply } = harness(wasm);

  const span = apply([{ kind: "replace_span", index: 0, search: "문단", replace: "<strong>강조</strong> 구간" }]);
  assert.equal(span.ok, true);
  assert.equal(bodyText(wasm, 0), "첫째 강조 구간입니다");
  assert.equal(charProps(wasm, 0, 0, 3).bold, true, "strong run is bold");
  assert.equal(charProps(wasm, 0, 0, 0).bold, false, "unchanged prefix is not bold");
  assert.equal(charProps(wasm, 0, 0, 7).bold, false, "unchanged suffix is not bold");

  const formatted = apply([{
    kind: "format_span",
    index: 1,
    search: "둘째",
    format: { italic: true, color: "#FF0000", highlight: "#00FF00" },
  }]);
  assert.equal(formatted.ok, true);
  const props = charProps(wasm, 0, 1, 0);
  assert.equal(props.italic, true);
  assert.equal(props.textColor.toLowerCase(), "#ff0000");
  assert.equal(props.shadeColor.toLowerCase(), "#00ff00");
  assert.equal(charProps(wasm, 0, 1, 3).italic, false, "format_span applies only to the matched span");

  const para = apply([{
    kind: "format_paragraph",
    index: 1,
    format: { alignment: "center", lineSpacing: 180, spacingAfter: 400 },
  }]);
  assert.equal(para.ok, true);
  const p = paraProps(wasm, 0, 1);
  assert.equal(p.alignment, "center");
  assert.equal(p.lineSpacing, 180);
  assert.ok(p.spacingAfter > 0, "spacingAfter is applied");

  const replacement = apply([{
    kind: "replace_paragraphs",
    replacements: [{ index: 0, text: "제목 <em>기울임</em> <u>밑줄</u>" }],
  }]);
  assert.equal(replacement.ok, true);
  assert.equal(bodyText(wasm, 0), "제목 기울임 밑줄");
  assert.equal(charProps(wasm, 0, 0, 3).italic, true);
  assert.equal(charProps(wasm, 0, 0, 3).bold, false);
  assert.equal(charProps(wasm, 0, 0, 7).underline, true);
  wasm.free();
});

test("HWP replace_span with br rich lines splits the paragraph while keeping prefix, suffix and run formatting", async () => {
  const engine = await loadEngine();
  const wasm = twoParagraphDocument(engine);
  const { input, apply } = harness(wasm);
  const res = apply([{
    kind: "replace_span",
    index: 0,
    search: "문단",
    replace: "<strong>첫 줄</strong><br><em>둘째 줄</em>",
  }]);
  assert.equal(res.ok, true);
  assert.equal(bodyText(wasm, 0), "첫째 첫 줄");
  assert.equal(bodyText(wasm, 1), "둘째 줄입니다");
  assert.equal(bodyText(wasm, 2), "둘째 문단입니다");
  assert.equal(charProps(wasm, 0, 0, 0).bold, false);
  assert.equal(charProps(wasm, 0, 0, 3).bold, true);
  assert.equal(charProps(wasm, 0, 1, 0).italic, true);
  assert.equal(charProps(wasm, 0, 1, 4).italic, false, "suffix formatting is preserved");
  wasm.free();
});

test("HWP table creation, cell editing, cell formatting and row/column operations edit real table controls", async () => {
  const engine = await loadEngine();
  const wasm = twoParagraphDocument(engine);
  const { input, apply } = harness(wasm);

  assert.equal(apply([{ kind: "append", texts: [""] }]).ok, true);
  const created = apply([{
    kind: "table_create",
    index: 2,
    rows: 2,
    cols: 2,
    cells: [["항목", "<em>값</em>"], ["합계", "100"]],
    headerRow: true,
  }]);
  assert.equal(created.ok, true);
  const { table } = findTableSnapshot(wasm, input, 2);
  assert.ok(table, "table is visible to Copilot context reads");
  assert.equal(table.rowCount, 2);
  assert.equal(table.colCount, 2);
  assert.deepEqual(table.cells.map((c) => c.text), ["항목", "값", "합계", "100"]);
  const control = table.controlIndex;
  assert.equal(cellCharProps(wasm, 0, 2, control, 0, 0, 0).bold, true, "header row is bold");
  assert.equal(cellCharProps(wasm, 0, 2, control, 1, 0, 0).italic, true, "cell inline markup applies");
  assert.equal(cellCharProps(wasm, 0, 2, control, 1, 0, 0).bold, true, "header row keeps inline markup");

  assert.equal(apply([{
    kind: "table_replace_cell",
    index: 2,
    row: 1,
    col: 1,
    paragraphs: ["<strong>200</strong>"],
  }]).ok, true);
  assert.equal(wasm.getTextInCell(0, 2, control, 3, 0, 0, 40), "200");
  assert.equal(cellCharProps(wasm, 0, 2, control, 3, 0, 0).bold, true);

  assert.equal(apply([{
    kind: "table_format_cell",
    index: 2,
    row: 0,
    col: 0,
    format: { underline: true, color: "#0000FF" },
    paragraphFormat: { alignment: "right" },
  }]).ok, true);
  assert.equal(cellCharProps(wasm, 0, 2, control, 0, 0, 0).underline, true);
  assert.equal(cellCharProps(wasm, 0, 2, control, 0, 0, 0).textColor.toLowerCase(), "#0000ff");
  assert.equal(cellParaProps(wasm, 0, 2, control, 0, 0).alignment, "right");

  assert.equal(apply([{ kind: "table_structure", index: 2, action: "insert_row", row: 1, below: true }]).ok, true);
  assert.equal(JSON.parse(wasm.getTableDimensions(0, 2, control)).rowCount, 3);
  assert.equal(apply([{ kind: "table_structure", index: 2, action: "insert_column", col: 0, right: true }]).ok, true);
  assert.equal(JSON.parse(wasm.getTableDimensions(0, 2, control)).colCount, 3);
  assert.equal(apply([{ kind: "table_structure", index: 2, action: "delete_row", row: 2 }]).ok, true);
  assert.equal(JSON.parse(wasm.getTableDimensions(0, 2, control)).rowCount, 2);
  assert.equal(apply([{ kind: "table_structure", index: 2, action: "delete_column", col: 2 }]).ok, true);
  assert.equal(JSON.parse(wasm.getTableDimensions(0, 2, control)).colCount, 2);
  assert.equal(apply([{
    kind: "table_structure",
    index: 2,
    action: "merge_cells",
    startRow: 0,
    startCol: 0,
    endRow: 0,
    endCol: 1,
  }]).ok, true);
  assert.equal(JSON.parse(wasm.getTableDimensions(0, 2, control)).cellCount, 3, "two cells merged into one");
  assert.equal(apply([{ kind: "table_structure", index: 2, action: "split_cell", row: 0, col: 0 }]).ok, true);
  assert.equal(JSON.parse(wasm.getTableDimensions(0, 2, control)).cellCount, 4, "merged cell split back");
  wasm.free();
});

test("HWP blocks append rich paragraphs, tables and lists and survive HWP/HWPX save roundtrip", async () => {
  const engine = await loadEngine();
  const wasm = blankDocument(engine);
  const { input, apply } = harness(wasm);
  const res = apply([{
    kind: "append_blocks",
    blocks: [
      { kind: "heading", level: 2, text: "보고서 <em>요약</em>" },
      { kind: "paragraph", text: "본문 <mark>강조</mark> 문장" },
      { kind: "table", headerRow: true, rows: [["구분", "값"], ["매출", "100"]] },
      { kind: "list", listKind: "bullet", items: ["첫 항목", "둘째 항목"] },
    ],
  }]);
  assert.equal(res.ok, true);
  const snap = readParagraphRange(wasm, input, { startIndex: 0, count: 20 });
  const texts = snap.paragraphs.map((p) => p.text);
  assert.equal(texts[0], "보고서 요약");
  assert.equal(texts[1], "본문 강조 문장");
  assert.equal(texts[2], "");
  assert.equal(texts[3], "• 첫 항목");
  assert.equal(texts[4], "• 둘째 항목");
  assert.equal(snap.paragraphs[0].hasControls, false);
  assert.equal(snap.paragraphs[2].hasControls, true);
  assert.deepEqual(snap.paragraphs[2].tables[0].cells.map((c) => c.text), ["구분", "값", "매출", "100"]);
  assert.equal(charProps(wasm, 0, 0, 0).bold, true, "heading block is bold");
  assert.equal(charProps(wasm, 0, 1, 3).shadeColor.toLowerCase(), "#ffff00", "mark highlight");
  assert.equal(cellCharProps(wasm, 0, 2, snap.paragraphs[2].tables[0].controlIndex, 0, 0, 0).bold, true);

  for (const [name, bytes] of [["hwp", wasm.exportHwp()], ["hwpx", wasm.exportHwpx()]]) {
    const reopened = new engine.HwpDocument(bytes);
    const h2 = harness(reopened);
    const saved = readParagraphRange(reopened, h2.input, { startIndex: 0, count: 20 });
    assert.ok(saved.paragraphs.some((p) => p.text === "보고서 요약"), `${name} paragraph text survives`);
    const tableEntry = saved.paragraphs.find((p) => p.tables?.length > 0);
    assert.ok(tableEntry, `${name} table survives`);
    assert.deepEqual(tableEntry.tables[0].cells.map((c) => c.text), ["구분", "값", "매출", "100"], `${name} cells survive`);
    reopened.free();
  }
  wasm.free();
});

test("HWP rich/table steps fail closed on invalid input and preserve one snapshot per batch", async () => {
  const engine = await loadEngine();
  const wasm = twoParagraphDocument(engine);
  const { apply, snapshots } = harness(wasm);

  assert.throws(() => parseApplyCopilotEditsParams({ steps: [{ kind: "format_span", index: 0, search: "문단", format: { unknownKey: true } }] }), /unknown field/);
  assert.throws(() => parseApplyCopilotEditsParams({ steps: [{ kind: "table_create", index: 0, rows: 65, cols: 2 }] }), /out of range/);
  assert.throws(() => parseApplyCopilotEditsParams({ steps: [{ kind: "table_create", index: 0, rows: 2, cols: 2, cells: [["only-one-row"]] }] }), /rows/);
  assert.throws(() => parseApplyCopilotEditsParams({ steps: [{ kind: "replace_span", index: 0, search: "문단", replace: "<span style=\"color:javascript\">x</span>" }] }), /color/);

  assert.throws(() => apply([{ kind: "table_create", index: 0, rows: 2, cols: 2 }]), /비어 있어야/);
  assert.throws(() => apply([{ kind: "table_format_cell", index: 0, row: 0, col: 0, format: { bold: true } }]), /표가 아닙니다|범위|찾을 수/);
  assert.throws(() => apply([{ kind: "format_span", index: 0, search: "없는구간", format: { bold: true } }]), /찾을 수 없/);
  assert.throws(() => apply([{ kind: "format_span", index: 0, start: 0, end: 999, format: { bold: true } }]), /벗어났/);
  assert.throws(() => applyCopilotEdits(wasm, harness(wasm).input, parseApplyCopilotEditsParams({ expectedDocumentGeneration: 99, steps: [{ kind: "format_paragraph", index: 0, format: { alignment: "center" } }] })), /변경되어/);

  const before = snapshots();
  const batch = apply([
    { kind: "replace_span", index: 0, search: "문단", replace: "<strong>문단</strong>" },
    { kind: "format_span", index: 0, search: "첫째", format: { italic: true } },
    { kind: "format_paragraph", index: 1, format: { alignment: "justify" } },
  ]);
  assert.equal(batch.ok, true);
  assert.equal(snapshots() - before, 1, "whole rich batch is one editor snapshot");
  wasm.free();
});
