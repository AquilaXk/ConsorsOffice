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
      const mod = await import(pathToFileURL(path.join(REPO, "vendor/hwp2x-core/hwp2x.js")).href);
      mod.initSync({ module: fs.readFileSync(path.join(REPO, "vendor/hwp2x-core/hwp2x_bg.wasm")) });
      return mod;
    })();
  }
  return enginePromise;
}

function wrapHwp2xDoc(raw) {
  return {
    raw,
    get pageCount() { return raw.pageCount(); },
    documentGeneration: 1,
    free: () => raw.free(),
    exportHwp: () => raw.exportHwp(),
    exportHwpx: () => raw.exportHwpx(),
    getSectionCount: () => raw.sectionCount(),
    getParagraphCount: (s) => raw.paragraphCount(s),
    getParagraphLength: (s, p) => raw.paragraphLength(s, p),
    getTextRange: (s, p, o, l) => raw.getTextRange(s, p, o, l),
    getControlTextPositions: () => [],
    insertText: (s, p, o, text) => {
      raw.executeCommandJson(JSON.stringify({ InsertText: { section: s, paragraph: p, char_offset: o, text } }));
      return JSON.stringify({ ok: true, charOffset: o + [...text].length });
    },
    deleteText: (s, p, o, len) => {
      raw.executeCommandJson(JSON.stringify({ DeleteText: { section: s, paragraph: p, char_offset: o, char_len: len } }));
      return JSON.stringify({ ok: true });
    },
    replaceText: (s, p, o, len, replacement) => {
      raw.executeCommandJson(JSON.stringify({ ReplaceText: { section: s, paragraph: p, char_offset: o, char_len: len, replacement } }));
      return { ok: true };
    },
    splitParagraph: (s, p, o) => {
      raw.executeCommandJson(JSON.stringify({ SplitParagraph: { section: s, paragraph: p, char_offset: o } }));
      return JSON.stringify({ ok: true });
    },
    mergeParagraph: (s, p) => {
      raw.executeCommandJson(JSON.stringify({ MergeParagraph: { section: s, paragraph: p } }));
      return JSON.stringify({ ok: true });
    },
    applyCharFormat: (s, p, start, end, json) => {
      const props = JSON.parse(json);
      const spec = { section: s, paragraph: p, startChar: start, endChar: end };
      if (typeof props.bold === "boolean") spec.bold = props.bold;
      if (typeof props.italic === "boolean") spec.italic = props.italic;
      if (typeof props.underline === "boolean") spec.underline = props.underline;
      if (typeof props.strikethrough === "boolean") spec.strikeout = props.strikethrough;
      if (typeof props.fontName === "string") spec.fontName = props.fontName;
      if (typeof props.fontSize === "number") spec.fontSizePt = props.fontSize / 100;
      if (typeof props.textColor === "string") spec.colorHex = props.textColor;
      return raw.applyCharFormatJson(JSON.stringify(spec));
    },
    applyParaFormat: (s, p, json) => {
      const props = JSON.parse(json);
      const spec = { section: s, paragraph: p };
      if (typeof props.alignment === "string") spec.alignment = props.alignment;
      if (typeof props.lineSpacing === "number") spec.lineSpacing = props.lineSpacing;
      if (typeof props.spacingAfter === "number") spec.spaceAfterHu = props.spacingAfter;
      if (typeof props.spacingBefore === "number") spec.spaceBeforeHu = props.spacingBefore;
      return raw.applyParaFormatJson(JSON.stringify(spec));
    },
    getParaPropertiesAt: (s, p) => {
      const parsed = JSON.parse(raw.getParaPropertiesJson(s, p));
      return JSON.stringify({
        alignment: String(parsed.alignment ?? "justify").toLowerCase(),
        lineSpacing: parsed.lineSpacing ?? 160,
        spacingAfter: parsed.spaceAfterHu ?? 0,
        spacingBefore: parsed.spaceBeforeHu ?? 0,
      });
    },
    getTableDimensions: (s, p, c) => {
      const cell = JSON.parse(raw.getTableCellJson(s, p, c, 0, 0));
      const rowCount = cell.tableRowCount ?? 0;
      const colCount = cell.tableColCount ?? 0;
      return JSON.stringify({ rowCount, colCount, cellCount: rowCount * colCount });
    },
    createTable: (s, p, _o, rows, cols) => {
      raw.executeCommandJson(JSON.stringify({ InsertTable: { section: s, paragraph_index: p, rows, cols } }));
      return JSON.stringify({ ok: true, paraIdx: p, controlIdx: 0 });
    },
  };
}

function blankDocument(engine) {
  return wrapHwp2xDoc(engine.HwpDocument.createBlank());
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

test("HWP rich text applies span replacement, char/paragraph formats, and br line splits in hwp2x", async () => {
  const engine = await loadEngine();
  const wasm = twoParagraphDocument(engine);
  const { apply } = harness(wasm);

  const span = apply([{ kind: "replace_span", index: 0, search: "문단", replace: "<strong>강조</strong> 구간" }]);
  assert.equal(span.ok, true);
  assert.equal(bodyText(wasm, 0), "첫째 강조 구간입니다");

  const formatted = apply([{
    kind: "format_span",
    index: 1,
    search: "둘째",
    format: { italic: true, color: "#FF0000" },
  }]);
  assert.equal(formatted.ok, true);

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
  wasm.free();
});

test("HWP replace_span with br rich lines splits the paragraph while keeping prefix and suffix", async () => {
  const engine = await loadEngine();
  const wasm = twoParagraphDocument(engine);
  const { apply } = harness(wasm);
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
  wasm.free();
});

test("HWP blocks append rich paragraphs and lists and survive HWP/HWPX save roundtrip", async () => {
  const engine = await loadEngine();
  const wasm = blankDocument(engine);
  const { input, apply } = harness(wasm);
  const res = apply([{
    kind: "append_blocks",
    blocks: [
      { kind: "heading", level: 2, text: "보고서 <em>요약</em>" },
      { kind: "paragraph", text: "본문 <mark>강조</mark> 문장" },
      { kind: "list", listKind: "bullet", items: ["첫 항목", "둘째 항목"] },
    ],
  }]);
  assert.equal(res.ok, true);
  const snap = readParagraphRange(wasm, input, { startIndex: 0, count: 20 });
  const texts = snap.paragraphs.map((p) => p.text);
  assert.equal(texts[0], "보고서 요약");
  assert.equal(texts[1], "본문 강조 문장");
  assert.equal(texts[2], "• 첫 항목");
  assert.equal(texts[3], "• 둘째 항목");

  for (const [name, bytes] of [["hwp", wasm.exportHwp()], ["hwpx", wasm.exportHwpx()]]) {
    const reopened = wrapHwp2xDoc(new engine.HwpDocument(bytes));
    const h2 = harness(reopened);
    const saved = readParagraphRange(reopened, h2.input, { startIndex: 0, count: 20 });
    assert.ok(saved.paragraphs.some((p) => p.text === "보고서 요약"), `${name} paragraph text survives`);
    assert.ok(saved.paragraphs.some((p) => p.text === "본문 강조 문장"), `${name} body text survives`);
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
  assert.throws(() => apply([{ kind: "table_format_cell", index: 0, row: 0, col: 0, format: { bold: true } }]), /표가 아닙니다|범위|찾을 수|지원하지 않/);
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
