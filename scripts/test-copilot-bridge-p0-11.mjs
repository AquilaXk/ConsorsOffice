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

function paragraphHarness(paragraphs) {
  const counts = { fieldInfo: 0, fieldList: 0, paragraphLength: 0, paragraphCount: 0 };
  let fieldList = "[]";
  const wasm = {
    pageCount: 1,
    documentGeneration: 1,
    getSectionCount: () => 1,
    getParagraphCount: () => {
      counts.paragraphCount += 1;
      return paragraphs.length;
    },
    getParagraphLength: (_s, p) => {
      counts.paragraphLength += 1;
      return paragraphs[p].length;
    },
    getTextRange: (_s, p, off, cnt) => paragraphs[p].slice(off, off + cnt),
    getControlTextPositions: () => [],
    getFieldInfoAt: () => {
      counts.fieldInfo += 1;
      return { inField: false };
    },
    getFieldList: () => {
      counts.fieldList += 1;
      return fieldList;
    },
    applyParaFormat: () => ({ ok: true }),
    replaceText: (_s, p, off, len, next) => {
      paragraphs[p] = paragraphs[p].slice(0, off) + next + paragraphs[p].slice(off + len);
      return { ok: true };
    },
    insertText: (_s, p, off, text) => {
      paragraphs[p] = paragraphs[p].slice(0, off) + text + paragraphs[p].slice(off);
    },
    deleteText: (_s, p, off, cnt) => {
      paragraphs[p] = paragraphs[p].slice(0, off) + paragraphs[p].slice(off + cnt);
    },
    splitParagraph: (_s, p, off) => {
      const cur = paragraphs[p];
      paragraphs.splice(p, 1, cur.slice(0, off), cur.slice(off));
    },
    mergeParagraph: (_s, p) => {
      if (p > 0 && p < paragraphs.length) {
        paragraphs[p - 1] += paragraphs[p];
        paragraphs.splice(p, 1);
      }
    },
  };
  const input = {
    getCursorPosition: () => ({ sectionIndex: 0, paragraphIndex: 0, charOffset: 0 }),
    getSelection: () => null,
    moveCursorTo: () => true,
    executeOperation: (desc) => { desc.operation(wasm); },
  };
  return {
    wasm,
    input,
    counts,
    setFieldList: (value) => { fieldList = value; },
  };
}

test("field guard uses one getFieldList per step and never probes getFieldInfoAt per character", () => {
  const h = paragraphHarness(Array.from({ length: 128 }, () => "가".repeat(8000)));
  h.setFieldList(JSON.stringify([{ cellField: false, location: { sectionIndex: 0, paraIndex: 7 } }]));
  assert.throws(
    () => applyCopilotEdits(h.wasm, h.input, parseApplyCopilotEditsParams({
      steps: [{
        kind: "replace_paragraphs",
        replacements: Array.from({ length: 128 }, (_, i) => ({ index: i, text: "x" })),
      }],
    })),
    /누름틀·필드가 포함된 문단/,
  );
  assert.equal(h.counts.fieldInfo, 0, "no character-by-character WASM field probing");
  assert.equal(h.counts.fieldList, 1, "one document field list read covers the step");

  const clean = paragraphHarness(["가".repeat(8000), "나".repeat(8000)]);
  clean.setFieldList(JSON.stringify([
    { cellField: true, location: { sectionIndex: 0, paraIndex: 0 } },
    { cellField: false, location: { sectionIndex: 1, paraIndex: 0 } },
  ]));
  const res = applyCopilotEdits(clean.wasm, clean.input, parseApplyCopilotEditsParams({
    steps: [
      { kind: "replace_paragraphs", replacements: [{ index: 0, text: "첫째" }] },
      { kind: "replace_paragraphs", replacements: [{ index: 1, text: "둘째" }] },
    ],
  }));
  assert.equal(res.ok, true);
  assert.deepEqual(clean.wasm.getTextRange(0, 0, 0, 10), "첫째");
  assert.deepEqual(clean.wasm.getTextRange(0, 1, 0, 10), "둘째");
  assert.equal(clean.counts.fieldInfo, 0);
  assert.equal(clean.counts.fieldList, 2, "the field list is read again after a step edits the document");
});

test("malformed field list falls back to the legacy getFieldInfoAt probe", () => {
  const h = paragraphHarness(["가".repeat(64)]);
  h.setFieldList("not json");
  let seen = false;
  h.wasm.getFieldInfoAt = ({ charOffset }) => {
    h.counts.fieldInfo += 1;
    if (charOffset === 7) seen = true;
    return { inField: charOffset === 7 };
  };
  assert.throws(
    () => applyCopilotEdits(h.wasm, h.input, parseApplyCopilotEditsParams({
      steps: [{ kind: "replace_paragraphs", replacements: [{ index: 0, text: "덮어쓰기" }] }],
    })),
    /누름틀·필드가 포함된 문단/,
  );
  assert.equal(seen, true, "fallback still catches a one-character field");
});

test("real engine blocks a field paragraph through getFieldList", async () => {
  const engine = await loadEngine();
  const doc = engine.HwpDocument.createBlank();
  try {
    doc.executeCommandJson(JSON.stringify({ InsertText: { section: 0, paragraph: 0, char_offset: 0, text: "abcd efgh" } }));
    const inserted = JSON.parse(doc.insertDateField(0, 0, 3, "yyyy-MM-dd", "2026-12-27"));
    assert.equal(inserted.ok, true);
    const fields = JSON.parse(doc.fieldListJson());
    assert.equal(fields.length, 1);
    const guarded = {
      pageCount: doc.pageCount(),
      documentGeneration: 1,
      getSectionCount: () => doc.sectionCount(),
      getParagraphCount: (s) => doc.paragraphCount(s),
      getParagraphLength: (s, p) => doc.paragraphLength(s, p),
      getTextRange: (s, p, o, l) => doc.getTextRange(s, p, o, l),
      getControlTextPositions: () => [],
      getFieldInfoAt: () => { throw new Error("getFieldInfoAt must not be called"); },
      getFieldList: () => JSON.stringify(fields.map((code) => ({
        fieldType: code === "%dte" ? "date" : code,
        cellField: false,
        location: { sectionIndex: 0, paraIndex: 0 },
      }))),
      replaceText: () => { throw new Error("replaceText must not run on a field paragraph"); },
    };
    const input = {
      getCursorPosition: () => ({ sectionIndex: 0, paragraphIndex: 0, charOffset: 0 }),
      getSelection: () => null,
      moveCursorTo: () => true,
      executeOperation: (desc) => { desc.operation(guarded); },
    };
    assert.throws(
      () => applyCopilotEdits(guarded, input, parseApplyCopilotEditsParams({
        steps: [{ kind: "replace_paragraphs", replacements: [{ index: 0, text: "덮어쓰기" }] }],
      })),
      /누름틀·필드가 포함된 문단/,
    );
    assert.equal(doc.getTextRange(0, 0, 0, 40), "abc2026-12-27d efgh");
  } finally {
    doc.free();
  }
});

test("format steps do not read paragraph lengths of the whole document", () => {
  const h = paragraphHarness(Array.from({ length: 20000 }, () => "abcd"));
  const res = applyCopilotEdits(h.wasm, h.input, parseApplyCopilotEditsParams({
    steps: Array.from({ length: 64 }, () => ({
      kind: "format_paragraph",
      index: 0,
      format: { alignment: "center" },
    })),
  }));
  assert.equal(res.ok, true);
  assert.equal(res.totalParagraphsAfter, 20000);
  assert.equal(res.focusTarget.globalIndex, 0);
  assert.equal(res.focusTarget.length, 4);
  assert.equal(h.counts.paragraphLength, 65, "only the 64 step results and the final focus target read a length");
  assert.ok(h.counts.paragraphLength < 200, `expected no whole-document length scan, got ${h.counts.paragraphLength}`);
  assert.ok(h.counts.paragraphCount <= 128, `expected section counts only, got ${h.counts.paragraphCount}`);
});

test("clip budgets count UTF-8 bytes without TextEncoder calls and keep exact cut points", () => {
  const korean = "한글가나다라마바사".repeat(888); // 7992 UTF-16 units, 23976 UTF-8 bytes
  const h = paragraphHarness([korean, korean, korean]);
  let encodeCalls = 0;
  const original = TextEncoder.prototype.encode;
  TextEncoder.prototype.encode = function patchedEncode(input) {
    encodeCalls += 1;
    return original.call(this, input);
  };
  try {
    const snap = readParagraphRange(h.wasm, h.input, { startIndex: 0, count: 10 });
    assert.equal(encodeCalls, 0, "clipUtf8 and budget accounting allocate no TextEncoder buffers");
    assert.equal(snap.truncatedByBytes, true);
    assert.deepEqual(snap.paragraphs.map((p) => p.text.length), [7992, 7992, 5861]);
  } finally {
    TextEncoder.prototype.encode = original;
  }

  const emoji = "😀".repeat(4000); // 8000 UTF-16 units, 16000 UTF-8 bytes
  const e = paragraphHarness([emoji, emoji, emoji, emoji, emoji]);
  const esnap = readParagraphRange(e.wasm, e.input, { startIndex: 0, count: 10 });
  assert.equal(esnap.truncatedByBytes, true);
  assert.equal(esnap.paragraphs.length, 5);
  const fifth = esnap.paragraphs[4].text;
  assert.ok(fifth.length % 2 === 0, "a surrogate pair is never split by the byte cut");
  assert.equal(fifth, "😀".repeat(384), "remaining 1536 bytes hold exactly 384 emoji");

  const lone = "\uD800".repeat(8000);
  const s = paragraphHarness([lone, lone, lone]);
  const ssnap = readParagraphRange(s.wasm, s.input, { startIndex: 0, count: 10 });
  assert.equal(ssnap.paragraphs[2].text.length, 5845, "lone surrogates count as three bytes like TextEncoder");
  assert.equal(ssnap.truncatedByBytes, true);

  const validBatch = parseApplyCopilotEditsParams({
    steps: [{ kind: "append", texts: Array.from({ length: 5 }, () => "\uD800".repeat(8000)) }],
  });
  assert.equal(validBatch.steps.length, 1);
  assert.throws(
    () => parseApplyCopilotEditsParams({
      steps: [{ kind: "append", texts: Array.from({ length: 6 }, () => "\uD800".repeat(8000)) }],
    }),
    /batch write text exceeds/,
  );
});
