// HWP memo window, memo shape dialog, and memo show/hide (PD-1113).
// Native hwp2x session round-trip, memo shape model, menu/markup contract, and CSS tokens.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stripTypeScriptTypes } from "node:module";
import { readText } from "./test-support/read-text.mjs";
import { loadNativeHwpEngine } from "./test-support/native-hwp-client.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));

async function loadTs(rel) {
  const file = path.join(REPO, rel);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "eo-pd1113-"));
  const out = path.join(dir, path.basename(rel).replace(/\.ts$/, ".mjs"));
  fs.writeFileSync(out, stripTypeScriptTypes(readText(file)));
  return import(pathToFileURL(out).href);
}

const bodyText = (doc, section = 0, para = 0, len = 200) => doc.getTextRange(section, para, 0, len);

test("memo shape model normalizes HWPX values and maps them to card, highlight and guide CSS", async () => {
  const {
    DEFAULT_MEMO_SHAPE,
    HWPUNIT_PER_MM,
    MEMO_LINE_TYPES,
    memoShapeCss,
    normalizeMemoShape,
  } = await loadTs("apps/hwp-studio/src/core/memo-shape.ts");
  assert.deepEqual(MEMO_LINE_TYPES.map(([value]) => value), ["SOLID", "DASH", "DOT", "DASH_DOT", "DASH_DOT_DOT"]);
  assert.deepEqual(DEFAULT_MEMO_SHAPE, {
    id: 1,
    width: 0,
    lineType: "SOLID",
    lineWidthMm: 0.12,
    lineColor: "#000000",
    fillColor: "#FFFF99",
    activeColor: "#FFFF00",
    memoType: "NORMAL",
  });
  const normalized = normalizeMemoShape({
    id: 2,
    width: 11906,
    lineType: "dash",
    lineWidthMm: 0.256,
    lineColor: "#abcdef",
    fillColor: "bad",
    activeColor: "#123456",
    memoType: " normal ",
  });
  assert.equal(normalized.id, 2);
  assert.equal(normalized.lineType, "DASH");
  assert.equal(normalized.lineWidthMm, 0.26);
  assert.equal(normalized.lineColor, "#ABCDEF");
  assert.equal(normalized.fillColor, "#FFFF99", "a bad colour falls back to the default");
  assert.equal(normalized.activeColor, "#123456");
  assert.equal(normalized.memoType, "NORMAL");
  assert.equal(normalizeMemoShape({ id: -1, width: -5, lineType: "UNKNOWN", lineWidthMm: 99 }).width, 0);
  assert.equal(normalizeMemoShape({ lineWidthMm: 99 }).lineWidthMm, 5);
  assert.ok(normalizeMemoShape({ width: 1e12 }).width <= 300 * HWPUNIT_PER_MM);
  const css = memoShapeCss(normalizeMemoShape({
    width: 7620,
    lineType: "DOT",
    lineWidthMm: 0.5,
    lineColor: "#112233",
    fillColor: "#FFEEDD",
    activeColor: "#AABBCC",
  }));
  assert.equal(css["--memo-fill"], "#FFEEDD");
  assert.equal(css["--memo-active"], "#AABBCC");
  assert.equal(css["--memo-line"], "#112233");
  assert.equal(css["--memo-line-style"], "dotted");
  assert.equal(css["--memo-line-width"], "1.9px");
  assert.equal(css["--memo-width"], "102px");
  assert.equal(css["--memo-fill-ink"], "#222222", "light memo fills take dark ink");
  assert.equal(css["--memo-active-ink"], "#222222");
  const darkCss = memoShapeCss(normalizeMemoShape({ fillColor: "#101010", activeColor: "#202020" }));
  assert.equal(darkCss["--memo-fill-ink"], "#FFFFFF", "dark memo fills take white ink");
  assert.equal(darkCss["--memo-active-ink"], "#FFFFFF");
  assert.equal("--memo-width" in memoShapeCss(DEFAULT_MEMO_SHAPE), false, "auto width has no fixed width variable");
});

test("native memo window round-trip: insert, update, shape, split, snapshot, delete, and reopen preserve HWPX memos", async () => {
  const engine = await loadNativeHwpEngine();
  const doc = engine.HwpDocument.createBlank();
  doc.executeCommandJson(JSON.stringify({ InsertText: { section: 0, paragraph: 0, char_offset: 0, text: "첫째 문단 검토 대상" } }));
  assert.deepEqual(JSON.parse(doc.insertMemo(0, 0, 8, 10, "김검토", "첫째 줄 메모\n둘째 줄 메모", "2026-12-29T01:02:00Z")), { id: 1, ok: true });
  assert.deepEqual(JSON.parse(doc.insertMemo(0, 0, 0, 2, "이작성", "둘째 메모", "2026-12-29T01:03:00Z")), { id: 2, ok: true });
  assert.equal(bodyText(doc), "첫째 문단 검토 대상");
  assert.throws(() => doc.insertMemo(0, 0, 0, 2, "겹침", "겹침"), /이미 메모/);
  assert.throws(() => doc.insertMemo(0, 0, 9, 99, "범위", "초과"), /문단 길이/);
  assert.throws(() => doc.insertMemo(0, 0, 0, 1, "빈", "  "), /메모 내용/);
  assert.deepEqual(doc.getMemos().map((memo) => [memo.id, memo.startCharIdx, memo.endCharIdx, memo.author, memo.text]), [
    [1, 8, 10, "김검토", "첫째 줄 메모\n둘째 줄 메모"],
    [2, 0, 2, "이작성", "둘째 메모"],
  ]);
  assert.equal(JSON.parse(doc.updateMemo(1, "고친 메모\n둘째 줄")).ok, true);
  assert.throws(() => doc.updateMemo(99, "없음"), /찾지 못했습니다/);
  const shape = { id: 1, width: 11906, lineType: "DASH", lineWidthMm: 0.25, lineColor: "#112233", fillColor: "#ffffee", activeColor: "#FFEEAA", memoType: "NORMAL" };
  assert.deepEqual(JSON.parse(doc.updateMemoShape(shape)), {
    ok: true,
    shape: { ...shape, fillColor: "#FFFFEE" },
  });
  assert.throws(() => doc.updateMemoShape({ ...shape, lineColor: "red" }), /#RRGGBB/);
  assert.throws(() => doc.updateMemoShape({ ...shape, lineWidthMm: 9 }), /0~5mm/);

  const bytes = doc.exportHwpx();
  const reopened = new engine.HwpDocument(bytes);
  assert.equal(bodyText(reopened), "첫째 문단 검토 대상");
  const memos = reopened.getMemos();
  assert.deepEqual(memos.find((memo) => memo.id === 1), {
    id: 1,
    index: 1,
    parentId: null,
    author: "김검토",
    date: "2026-12-29T01:02:00Z",
    text: "고친 메모\n둘째 줄",
    page: 0,
    sectionIndex: 0,
    paraIndex: 0,
    startCharIdx: 8,
    endCharIdx: 10,
    path: null,
    editable: true,
    readOnlyReason: null,
    shapeId: 1,
    number: 1,
  });
  assert.equal(reopened.getMemos().find((memo) => memo.id === 2).text, "둘째 메모");
  assert.deepEqual(reopened.getMemoShapes(), [{ ...shape, fillColor: "#FFFFEE" }]);

  // Split moves memo 1's anchor to paragraph 1 and exports/reopens the same ranges.
  reopened.executeCommandJson(JSON.stringify({ SplitParagraph: { section: 0, paragraph: 0, char_offset: 6 } }));
  assert.equal(bodyText(reopened, 0, 0, 50), "첫째 문단 검토 대상".slice(0, 8));
  assert.equal(bodyText(reopened, 0, 1, 50), " 대상");
  const afterSplit = new engine.HwpDocument(reopened.exportHwpx());
  assert.deepEqual(afterSplit.getMemos().map((memo) => [memo.id, memo.paraIndex, memo.startCharIdx, memo.endCharIdx]), [
    [2, 0, 0, 2],
    [1, 1, 0, 2],
  ]);

  // Delete removes the field and preserves its anchored text; a third memo lives on the same paragraph.
  assert.deepEqual(JSON.parse(afterSplit.insertMemo(0, 0, 2, 4, "스냅", "스냅샷 메모", "2026-12-29T02:00:00Z")), { id: 3, ok: true });
  assert.equal(afterSplit.deleteMemo(3).includes('"ok":true'), true);
  assert.deepEqual(JSON.parse(afterSplit.insertMemo(0, 0, 2, 4, "스냅", "스냅샷 메모", "2026-12-29T02:00:00Z")), { id: 4, ok: true }, "memo ids never reuse a deleted id");
  assert.equal(afterSplit.deleteMemo(4).includes('"ok":true'), true);
  assert.deepEqual(JSON.parse(afterSplit.insertMemo(0, 0, 2, 4, "스냅", "스냅샷 메모", "2026-12-29T02:00:00Z")), { id: 5, ok: true });
  const snapshot = afterSplit.saveSnapshot();
  assert.equal(JSON.parse(afterSplit.deleteMemo(5)).ok, true);
  assert.equal(afterSplit.getMemos().some((memo) => memo.id === 5), false);
  assert.equal(afterSplit.restoreSnapshot(snapshot), true);
  assert.equal(afterSplit.getMemos().some((memo) => memo.id === 5), true);
  assert.equal(JSON.parse(afterSplit.deleteMemo(1)).ok, true);
  assert.equal(bodyText(afterSplit, 0, 0, 50), "첫째 문단 검토");
  assert.equal(bodyText(afterSplit, 0, 1, 50), " 대상");
  const afterDelete = new engine.HwpDocument(afterSplit.exportHwpx());
  assert.deepEqual(afterDelete.getMemos().map((memo) => memo.id), [2, 5]);
  assert.equal(afterDelete.getMemos()[0].text, "둘째 메모");
  assert.equal(afterDelete.getMemoShapes()[0].lineType, "DASH");
  afterDelete.free();
  afterSplit.free();
  reopened.free();
  doc.free();
});

test("HWP 5.0 export keeps the body text and session memo metadata; HWPX stores native memo fields", async () => {
  const engine = await loadNativeHwpEngine();
  const doc = engine.HwpDocument.createBlank();
  doc.executeCommandJson(JSON.stringify({ InsertText: { section: 0, paragraph: 0, char_offset: 0, text: "검토 대상 문구입니다" } }));
  doc.insertMemo(0, 0, 0, 4, "김검토", "메모 내용", "2026-12-29T01:02:00Z");
  const hwp = new engine.HwpDocument(doc.exportHwp());
  assert.equal(hwp.getTextRange(0, 0, 0, 50), "검토 대상 문구입니다");
  const hwpMemos = hwp.getMemos();
  assert.equal(hwpMemos.length, 1, "HWP 5.0 memo metadata survives through the session metadata stream");
  assert.equal(hwpMemos[0].text, "메모 내용");
  assert.equal(hwpMemos[0].author, "김검토");
  assert.equal(hwpMemos[0].date, "2026-12-29T01:02:00Z");
  const hwpx = new engine.HwpDocument(doc.exportHwpx());
  assert.equal(hwpx.getMemos()[0].text, "메모 내용");
  hwpx.free();
  hwp.free();
  doc.free();
});

test("HWP menus, memo panel, tokens and native IPC allowlist are wired for PD-1113", () => {
  const html = read("apps/hwp-studio/index.html");
  const inputSection = html.slice(html.indexOf('data-menu="insert"'), html.indexOf('data-menu="format"'));
  assert.match(inputSection, /<span class="md-label">메모<\/span>[\s\S]*?data-cmd="insert:comment"[\s\S]*?data-i18n="command\.insert\.comment\.label">새 메모</);
  assert.match(inputSection, /data-cmd="insert:memo-shape"[\s\S]*?>메모 모양</);
  assert.doesNotMatch(inputSection, /class="md-item disabled" data-cmd="insert:comment"/);
  const viewSection = html.slice(html.indexOf('data-menu="view"'), html.indexOf('data-menu="insert"'));
  assert.match(viewSection, /<span class="md-label" data-i18n="menu\.view\.memo">메모<\/span>/);
  for (const cmd of ["view:memo-visibility", "view:memo-guides", "view:memo-list"]) {
    assert.match(viewSection, new RegExp(`data-cmd="${cmd}"`), cmd);
  }
  assert.match(viewSection, /data-cmd="view:memo-list"[\s\S]*?>메모 내용 보기</);
  const reviewSection = html.slice(html.indexOf('data-menu="review"'), html.indexOf('data-menu="tool"'));
  assert.match(reviewSection, /<span class="md-label">메모<\/span>[\s\S]*?data-cmd="insert:comment"/);
  assert.match(html, /<aside id="memo-margin" class="memo-margin" aria-label="메모" hidden>/);
  assert.match(html, /id="memo-margin-cards"/);

  const settings = read("apps/hwp-studio/src/upstream/core/user-settings.ts");
  assert.match(settings, /memoVisible: boolean;/);
  assert.match(settings, /memoVisible: true/);
  assert.match(settings, /memoVisible: normalizeBoolean\(view\.memoVisible, defaults\.view\.memoVisible\)/);
  assert.match(settings, /setMemoVisible\(value: boolean\)/);

  const bridge = read("apps/hwp-studio/src/core/wasm-bridge.ts");
  assert.doesNotMatch(bridge, /getMemos\(\): MemoInfo\[\] \{ return \[\]; \}/, "memo API is no longer a stub");
  assert.match(bridge, /getMemos\(\): MemoInfo\[\]/);
  for (const op of ["insertMemo", "updateMemo", "deleteMemo", "updateMemoShape"]) {
    assert.match(bridge, new RegExp(`'${op}'`), `bridge uses ${op}`);
  }
  const host = read("crates/consorsoffice-app/ui/hwp-host.js");
  for (const op of ["getMemos", "insertMemo", "updateMemo", "deleteMemo", "updateMemoShape"]) {
    assert.ok(host.includes(`"${op}"`), `allowlist has ${op}`);
  }
  const ios = read("crates/consorsoffice-app/src/hwp_session.rs");
  for (const op of ["insertMemo", "updateMemo", "deleteMemo", "updateMemoShape"]) {
    assert.ok(ios.includes(`"${op}"`), `IPC has ${op}`);
  }

  const css = read("apps/hwp-studio/src/styles/memo.css");
  assert.match(css, /gap: var\(--label-control-gap\);/);
  assert.match(css, /gap: var\(--label-control-gap-above\);/);
  assert.match(css, /--memo-fill-ink/);
  assert.match(css, /height: var\(--control-height-sm\);/);
  assert.match(css, /width: var\(--control-width-md\);/);
  assert.match(css, /\.memo-margin \.memo-card \{[\s\S]*?position: relative;[\s\S]*?inset: auto;/);
  assert.match(css, /\.hwp-memo-shape-row \{[\s\S]*?grid-template-columns: var\(--dialog-label-column\) minmax\(0, 1fr\);[\s\S]*?gap: var\(--label-control-gap\);/);
  assert.doesNotMatch(css, /!important/, "memo styles need no specificity override");
});
