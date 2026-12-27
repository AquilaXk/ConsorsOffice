import assert from "node:assert/strict";
import test from "node:test";
import {
  applyCopilotEdits,
  COPILOT_MAX_PARAGRAPH_CHARS,
  parseApplyCopilotEditsParams,
  parsePreviewCopilotTextParams,
  previewCopilotText,
  readSelectionStart,
} from "../apps/hwp-studio/src/embed/copilot-bridge.ts";

// The Copilot's 아래에 삽입 and 문서 끝에 추가 on paragraphs that hold an inline control (a table, a picture). The fake editor counts
// offsets the way the real one does: `getParagraphLength` is the text length, while `splitParagraph` takes a cursor offset that
// counts each control as one more place, and a control at or after that offset moves into the new paragraph (found in a real
// WebKit run on a sample whose last paragraph holds a table).

function controlWasm(initial) {
  // A paragraph is `{ text, controls }`: `controls` are the text positions of its controls (a control sits before the character there).
  let paragraphs = initial.map((p) => ({ text: p.text, controls: [...(p.controls ?? [])] }));
  const logicalPositions = (p) => p.controls.map((at, i) => at + i);
  const wasm = {
    pageCount: 1,
    documentGeneration: 1,
    getSectionCount: () => 1,
    getParagraphCount: () => paragraphs.length,
    getParagraphLength: (_s, i) => paragraphs[i].text.length,
    getTextRange: (_s, i, off, cnt) => paragraphs[i].text.slice(off, off + cnt),
    getControlTextPositions: (_s, i) => [...paragraphs[i].controls],
    replaceText: (_s, i, off, len, next) => {
      const p = paragraphs[i];
      p.text = p.text.slice(0, off) + next + p.text.slice(off + len);
      return { ok: true };
    },
    insertText: (_s, i, off, txt) => {
      const p = paragraphs[i];
      p.text = p.text.slice(0, off) + txt + p.text.slice(off);
    },
    deleteText: () => {},
    mergeParagraph: () => {},
    splitParagraph: (_s, i, logicalOffset) => {
      const p = paragraphs[i];
      const logical = logicalPositions(p);
      const staying = logical.filter((pos) => pos < logicalOffset).length;
      const textSplit = Math.min(p.text.length, logicalOffset - staying);
      const tail = { text: p.text.slice(textSplit), controls: p.controls.slice(staying).map((at) => at - textSplit) };
      p.text = p.text.slice(0, textSplit);
      p.controls = p.controls.slice(0, staying);
      paragraphs.splice(i + 1, 0, tail);
    },
  };
  const input = {
    getCursorPosition: () => ({ sectionIndex: 0, paragraphIndex: 0, charOffset: 0 }),
    getSelection: () => null,
    executeOperation: (desc) => {
      const before = structuredClone(paragraphs);
      try {
        desc.operation(wasm);
        wasm.documentGeneration += 1;
      } catch (err) {
        paragraphs = before;
        throw err;
      }
    },
  };
  return { wasm, input, view: () => paragraphs.map((p) => `${p.controls.length > 0 ? "[표]" : ""}${p.text}`) };
}

const edit = (steps) => parseApplyCopilotEditsParams({ steps });

test("아래에 삽입 under a paragraph that ends with a control keeps the control in that paragraph", () => {
  const { wasm, input, view } = controlWasm([{ text: "머리" }, { text: "", controls: [0] }]);
  applyCopilotEdits(wasm, input, edit([{ kind: "insert_after", index: 1, texts: ["표 아래 글"] }]));
  assert.deepEqual(view(), ["머리", "[표]", "표 아래 글"]);
});

test("아래에 삽입 under text followed by a control, and under a control before text, leaves both paragraphs whole", () => {
  const { wasm, input, view } = controlWasm([{ text: "앞글", controls: [2] }, { text: "표 앞 글", controls: [0] }]);
  applyCopilotEdits(wasm, input, edit([{ kind: "insert_after", index: 1, texts: ["둘째 아래"] }, { kind: "insert_after", index: 0, texts: ["첫째 아래\n한 줄 더"] }]));
  assert.deepEqual(view(), ["[표]앞글", "첫째 아래", "한 줄 더", "[표]표 앞 글", "둘째 아래"]);
});

test("문서 끝에 추가 after a last paragraph that holds a control keeps the control where it was", () => {
  const { wasm, input, view } = controlWasm([{ text: "본문" }, { text: "", controls: [0] }]);
  applyCopilotEdits(wasm, input, edit([{ kind: "append", texts: ["끝 문단", "하나 더"] }]));
  assert.deepEqual(view(), ["본문", "[표]", "끝 문단", "하나 더"]);
});

test("a paragraph without controls splits at its text length as before", () => {
  const { wasm, input, view } = controlWasm([{ text: "첫째" }, { text: "둘째" }]);
  applyCopilotEdits(wasm, input, edit([{ kind: "insert_after", index: 0, texts: ["사이 글"] }]));
  assert.deepEqual(view(), ["첫째", "사이 글", "둘째"]);
});

test("an in-place replace of a control paragraph is refused while insert_after keeps it whole", () => {
  const { wasm, input, view } = controlWasm([{ text: "머리" }, { text: "표 앞 글", controls: [0] }]);
  assert.throws(
    () => applyCopilotEdits(wasm, input, edit([{ kind: "replace_paragraphs", replacements: [{ index: 1, text: "덮은 글" }] }])),
    /컨트롤 또는 표·그림/,
  );
  assert.throws(
    () => applyCopilotEdits(wasm, input, edit([{ kind: "replace_span", index: 1, search: "표", replace: "새" }])),
    /컨트롤 또는 표·그림/,
  );
  assert.throws(
    () => applyCopilotEdits(wasm, input, edit([{ kind: "replace_range", startIndex: 1, endIndex: 1, texts: ["덮은 글"] }])),
    /컨트롤 또는 표·그림/,
  );
  assert.deepEqual(view(), ["머리", "[표]표 앞 글"], "the control paragraph is unchanged after the refusals");
  applyCopilotEdits(wasm, input, edit([{ kind: "insert_after", index: 1, texts: ["표 아래 글"] }]));
  assert.deepEqual(view(), ["머리", "[표]표 앞 글", "표 아래 글"]);
});

test("previewCopilotText updates text without undo snapshot, moves cursor, and rejects invalid bounds", () => {
  const { wasm, input, view } = controlWasm([{ text: "원본 문장입니다" }]);
  let undoSnapshots = 0;
  const moved = [];
  const wrappedInput = {
    ...input,
    executeOperation: (desc) => { undoSnapshots += 1; return input.executeOperation(desc); },
    moveCursorTo: (pos) => { moved.push(pos); return true; },
  };
  const params = parsePreviewCopilotTextParams({
    index: 0,
    charOffset: 0,
    deleteCount: 2,
    text: "개정",
    expectedDocumentGeneration: 1,
    render: true,
  });
  const res = previewCopilotText(wasm, wrappedInput, params);
  assert.deepEqual(res, { ok: true, appliedLength: 2, cursorOffset: 2 });
  assert.equal(undoSnapshots, 0, "preview must not create an undo snapshot");
  assert.deepEqual(view(), ["개정 문장입니다"]);
  assert.deepEqual(moved, [{ sectionIndex: 0, paragraphIndex: 0, charOffset: 2 }]);

  // Fail-closed validation checks.
  assert.throws(() => parsePreviewCopilotTextParams({ index: 0, charOffset: 0, deleteCount: 0, text: "a", extra: 1 }), /unknown field/);
  assert.throws(() => parsePreviewCopilotTextParams({ index: 0, charOffset: 0, deleteCount: 0, text: "a".repeat(COPILOT_MAX_PARAGRAPH_CHARS + 1) }));
  assert.throws(() => previewCopilotText(wasm, wrappedInput, parsePreviewCopilotTextParams({ index: 0, charOffset: 99, deleteCount: 0, text: "x" })));
  assert.throws(() => previewCopilotText(wasm, wrappedInput, parsePreviewCopilotTextParams({ index: 0, charOffset: 0, deleteCount: 0, text: "x", expectedDocumentGeneration: 99 })));
});

test("previewCopilotText counts Unicode scalar values (non-BMP emoji) matching rhwp WASM char offsets", () => {
  // Simulate rhwp WASM char-indexed storage (Array.from splits by Unicode scalar values, like Rust str::chars).
  let chars = Array.from("📌 일정: 20XX. 1.");
  const moved = [];
  const cpWasm = {
    pageCount: 1,
    documentGeneration: 3,
    getSectionCount: () => 1,
    getParagraphCount: () => 1,
    getParagraphLength: () => chars.length,
    getTextRange: (_s, _p, off, cnt) => chars.slice(off, off + cnt).join(""),
    getControlTextPositions: () => [],
    replaceText: (_s, _p, off, del, next) => {
      const nextChars = Array.from(next);
      chars.splice(off, del, ...nextChars);
      return { ok: true, charOffset: off, newLength: nextChars.length };
    },
    insertText: () => {},
    deleteText: () => {},
    splitParagraph: () => {},
    mergeParagraph: () => {},
  };
  const cpInput = {
    getCursorPosition: () => ({ sectionIndex: 0, paragraphIndex: 0, charOffset: 0 }),
    getSelection: () => null,
    moveCursorTo: (pos) => { moved.push(pos); return true; },
    executeOperation: () => {},
  };
  // Delete "20XX. 1." at code-point offset 6 (after "📌 일정: ").
  const clearRes = previewCopilotText(cpWasm, cpInput, parsePreviewCopilotTextParams({
    index: 0, charOffset: 6, deleteCount: 8, text: "", expectedDocumentGeneration: 3, render: true,
  }));
  assert.deepEqual(clearRes, { ok: true, appliedLength: 0, cursorOffset: 6 });
  assert.equal(chars.join(""), "📌 일정: ");

  // Insert a non-BMP emoji (UTF-16 length 2, Rust char length 1) then ASCII text.
  const r1 = previewCopilotText(cpWasm, cpInput, parsePreviewCopilotTextParams({
    index: 0, charOffset: 6, deleteCount: 0, text: "🎯", expectedDocumentGeneration: 3, render: true,
  }));
  assert.deepEqual(r1, { ok: true, appliedLength: 1, cursorOffset: 7 });
  const r2 = previewCopilotText(cpWasm, cpInput, parsePreviewCopilotTextParams({
    index: 0, charOffset: 7, deleteCount: 0, text: "2026", expectedDocumentGeneration: 3, render: true,
  }));
  assert.deepEqual(r2, { ok: true, appliedLength: 4, cursorOffset: 11 });
  assert.equal(chars.join(""), "📌 일정: 🎯2026");

  // Restore exact original slice using appliedLength sum (1 + 4 = 5 code points).
  const restored = previewCopilotText(cpWasm, cpInput, parsePreviewCopilotTextParams({
    index: 0, charOffset: 6, deleteCount: r1.appliedLength + r2.appliedLength, text: "20XX. 1.", expectedDocumentGeneration: 3, render: false,
  }));
  assert.deepEqual(restored, { ok: true, appliedLength: 8, cursorOffset: 14 });
  assert.equal(chars.join(""), "📌 일정: 20XX. 1.");
  assert.deepEqual(moved.map((m) => m.charOffset), [6, 7, 11]);
});

// 선택 시작 자리 조회(PD-390): the editor reports where a selection starts in document coordinates, or the caret when there is none.
function selectionDoc(sections) {
  const wasm = {
    pageCount: 1,
    documentGeneration: 1,
    getSectionCount: () => sections.length,
    getParagraphCount: (sec) => sections[sec].length,
    getParagraphLength: (sec, para) => sections[sec][para].length,
    getTextRange: (sec, para, off, cnt) => sections[sec][para].slice(off, off + cnt),
    getControlTextPositions: () => [],
  };
  const inputWith = (cursor, selection) => ({
    getCursorPosition: () => cursor,
    getSelection: () => selection,
  });
  return { wasm, inputWith };
}

test("selection start is the caret when there is no selection", () => {
  const { wasm, inputWith } = selectionDoc([["첫 문단", "둘째 문단"], ["셋째 문단"]]);
  const cursor = { sectionIndex: 1, paragraphIndex: 0, charOffset: 2 };
  assert.deepEqual(readSelectionStart(wasm, inputWith(cursor, null)), cursor);
});

test("selection start is the earlier end for a forward selection", () => {
  const { wasm, inputWith } = selectionDoc([["첫 문단", "둘째 문단"]]);
  const start = { sectionIndex: 0, paragraphIndex: 0, charOffset: 2 };
  const end = { sectionIndex: 0, paragraphIndex: 1, charOffset: 3 };
  assert.deepEqual(readSelectionStart(wasm, inputWith(end, { start, end })), start);
});

test("selection start is the earlier end for a reverse selection", () => {
  const { wasm, inputWith } = selectionDoc([["첫 문단", "둘째 문단"]]);
  const anchor = { sectionIndex: 0, paragraphIndex: 1, charOffset: 3 };
  const focus = { sectionIndex: 0, paragraphIndex: 0, charOffset: 2 };
  assert.deepEqual(readSelectionStart(wasm, inputWith(focus, { start: anchor, end: focus })), focus);
  assert.deepEqual(readSelectionStart(wasm, inputWith(anchor, { start: focus, end: anchor })), focus);
});

test("selection start clamps to the document boundaries", () => {
  const { wasm, inputWith } = selectionDoc([["첫 문단", "둘째 문단"], ["셋째 문단"]]);
  const first = { sectionIndex: 0, paragraphIndex: 0, charOffset: 0 };
  const last = { sectionIndex: 1, paragraphIndex: 0, charOffset: 5 };
  assert.deepEqual(readSelectionStart(wasm, inputWith(first, null)), first, "document start");
  assert.deepEqual(readSelectionStart(wasm, inputWith(last, null)), last, "document end");
  assert.deepEqual(
    readSelectionStart(wasm, inputWith({ sectionIndex: -1, paragraphIndex: -1, charOffset: -3 }, null)),
    first,
    "before the document start clamps to the first paragraph start",
  );
  assert.deepEqual(
    readSelectionStart(wasm, inputWith({ sectionIndex: 9, paragraphIndex: 9, charOffset: 99 }, null)),
    { sectionIndex: 1, paragraphIndex: 0, charOffset: 5 },
    "past the document end clamps to the last paragraph end",
  );
  assert.deepEqual(
    readSelectionStart(wasm, inputWith(last, { start: { sectionIndex: 0, paragraphIndex: 0, charOffset: 99 }, end: { sectionIndex: 0, paragraphIndex: 1, charOffset: 99 } })),
    { sectionIndex: 0, paragraphIndex: 0, charOffset: 4 },
    "an offset past the paragraph clamps to its length",
  );
});

test("the selection start query takes no parameters and the editor advertises selection-start-v1", async () => {
  const fs = await import("node:fs");
  const read = (rel) => fs.readFileSync(new URL("../apps/hwp-studio/src/" + rel, import.meta.url), "utf8");
  assert.match(
    read("embed/rpc-router.ts"),
    /case 'getSelectionStart':\s+assertEmptyParams\(params, 'getSelectionStart params'\);\s+return handlers\.getSelectionStart\(\);/,
  );
  assert.match(
    read("main.ts"),
    /async getSelectionStart\(\) \{\s+await initPromise;(?:\s+await wasm\.flushPendingOps\(\);)?\s+return readSelectionStart\(wasm, toCopilotInputBridge\(inputHandler\)\);/,
  );
  const { EMBED_CAPABILITIES } = await import("../apps/hwp-studio/src/embed/protocol.ts");
  assert.ok(EMBED_CAPABILITIES.includes("selection-start-v1"));
});
