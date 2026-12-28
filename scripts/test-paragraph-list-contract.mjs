import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { createRunHarness, rangeOf, p, textNodeOf } from "./test-support/doc-run-harness.mjs";
import { switchModule } from "./test-support/modules.mjs";
import { parseApplyCopilotEditsParams, parseCopilotParaFormat } from "../apps/hwp-studio/src/embed/copilot-bridge.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");
const UI = (name) => path.join(REPO, "crates/consorsoffice-app/ui", name);

const select = async (h, first, last = first) => {
  h.selection.addRange(rangeOf(textNodeOf(first), 0, textNodeOf(last), last.textContent.length));
  h.document.dispatchEvent({ type: "selectionchange" });
  await flushAsyncTurns(8);
};
const fireValue = (el, value) => {
  el.value = String(value);
  el.dispatchEvent({ type: "change", target: el, bubbles: true });
};

async function openPages(content) {
  const h = await createRunHarness(content);
  h.editor.dataset.eoDocFlavor = "pages";
  h.document.defaultView.__CONSORSOFFICE_ACTIVATE_MODULE__("DOC");
  await flushAsyncTurns(8);
  return h;
}

async function openSlide() {
  const h = await createWorkspaceHarness({ search: "?module=SLIDE&win=w-paragraph-list-contract" });
  await flushAsyncTurns(8);
  switchModule(h.document, "SLIDE");
  await flushAsyncTurns(6);
  return h;
}

test("DOC alignment, line spacing, indentation, list kinds and save roundtrip stay bounded", async () => {
  const h = await createRunHarness([p("본문"), p("간격"), p("기호"), p("번호")]);
  const [a, b, c, d] = h.blocks;
  const save = h.host.__CONSORSOFFICE_SAVE_PAYLOAD__;
  const menu = (cmd) => h.document.querySelector(`.md-item[data-studio-menu-cmd="${cmd}"]`);

  await select(h, a);
  h.userClick(h.document.getElementById("btn-align-center"));
  assert.equal(a.style.textAlign, "center");
  assert.equal(save.collectDocBlocks(h.editor)[0].align, "center");

  await select(h, b);
  const lineSel = h.document.getElementById("doc-linespacing-select");
  fireValue(lineSel, "exact:300");
  const blockB = save.collectDocBlocks(h.editor)[1];
  assert.deepEqual([blockB.lineSpacingKind, blockB.lineSpacingTwips], ["exact", 300]);
  assert.equal(blockB.lineSpacingPercent, undefined);

  await select(h, c);
  menu("para-bullet").click();
  await flushAsyncTurns(8);
  await select(h, d);
  menu("para-numbering").click();
  await flushAsyncTurns(8);
  const saved = save.collectDocBlocks(h.editor);
  assert.deepEqual(saved.map((blk) => blk.list), [undefined, undefined, "bullet", "ordered"]);
  assert.deepEqual(saved.map((blk) => blk.listLevel), [undefined, undefined, undefined, undefined]);

  const firstLi = h.editor.querySelector("li");
  await select(h, firstLi);
  menu("indent-in").click();
  await flushAsyncTurns(8);
  const indented = save.collectDocBlocks(h.editor)[2];
  assert.ok(indented.leftIndentTwips > 0, "left indent is saved in twips");
  menu("indent-out").click();
  await flushAsyncTurns(8);
  assert.equal(save.collectDocBlocks(h.editor)[2].leftIndentTwips, undefined);

  // An orphan list item is wrapped into a real list before it can be saved.
  const orphan = h.document.createElement("li");
  orphan.appendChild(h.document.createTextNode("고아"));
  h.editor.replaceChildren(orphan);
  await select(h, orphan);
  menu("para-numbering").click();
  await flushAsyncTurns(8);
  assert.equal(h.editor.firstChild.tagName, "OL");
  assert.equal(h.editor.firstChild.firstChild.tagName, "LI");
  assert.equal(save.collectDocBlocks(h.editor)[0].list, "ordered");
});

test("DOC multilevel list definition bounds, level styling and metadata save/restore", async () => {
  const h = await createRunHarness([p("상위"), p("하위")]);
  const [a, b] = h.blocks;
  const ML = h.host.__CONSORSOFFICE_DOC_MULTILEVEL__;
  const meta = h.host.__CONSORSOFFICE_SAVE_DOC_META__;
  const save = h.host.__CONSORSOFFICE_SAVE_PAYLOAD__;

  const legal = ML.buildPresetLevels("legal");
  assert.equal(legal.length, 9);
  assert.equal(ML.cleanMultilevelDef({ levels: [...legal, { ...legal[0], start: 1 }] }), null, "more than 9 levels is refused");
  assert.equal(ML.cleanMultilevelDef({ levels: [{ ...legal[0], numStyle: "evil" }] }), null, "unknown style is refused");
  assert.equal(ML.cleanMultilevelDef({ levels: [{ ...legal[0], format: 3 }] }), null, "non-string format is refused");
  assert.equal(ML.cleanMultilevelDef({ levels: [{ ...legal[0], start: 0 }] }), null);
  assert.equal(ML.cleanMultilevelDef({ levels: [{ ...legal[0], indentMm: 100.1 }] }), null);
  const cleaned = ML.cleanMultilevelDef({ levels: [{ ...legal[0], start: 3 }] });
  assert.equal(cleaned.levels.length, 9);
  assert.equal(cleaned.levels[0].start, 3);

  await select(h, a, b);
  const env = { document: h.document, editor: h.editor, module: "DOC", runs: h.host.__CONSORSOFFICE_DOC_RUNS_UI__ };
  const applied = ML.applyMultilevelToEditor(env, { preset: "legal", levels: legal.map((lv, i) => (i === 0 ? { ...lv, start: 3 } : lv)) });
  assert.equal(applied.ok, true);
  assert.ok(h.editor.querySelector('ol[data-eo-ml-def][start="3"]'));
  assert.deepEqual(save.collectDocBlocks(h.editor).map((blk) => blk.list), ["ordered", "ordered"]);

  const annotations = meta.collectDocAnnotations(h.editor);
  assert.equal(annotations.multilevelList?.levels?.[0]?.start, 3, "saved annotations carry the definition");
  const reopened = meta.wordMetaOfOpen({ multilevelList: annotations.multilevelList }, "list.docx");
  assert.equal(meta.readWordMeta(reopened).multilevelList?.levels?.[0]?.start, 3);
  assert.equal(meta.wordMetaPayload(reopened).multilevelList?.levels?.[0]?.start, 3);

  // Applying a bullet definition to an existing numbered list converts the container and keeps each item's level.
  const doc = h.document;
  const ol = doc.createElement("ol");
  const li0 = doc.createElement("li");
  li0.appendChild(doc.createTextNode("상위"));
  const li1 = doc.createElement("li");
  li1.dataset.eoListLevel = "1";
  li1.appendChild(doc.createTextNode("하위"));
  ol.appendChild(li0);
  ol.appendChild(li1);
  h.editor.replaceChildren(ol);
  await select(h, li0);
  const bulletDef = {
    levels: [
      { numStyle: "disc", format: "•", start: 1, indentMm: 6 },
      { numStyle: "circle", format: "◦", start: 1, indentMm: 12 },
    ],
  };
  const converted = ML.applyMultilevelToEditor(env, bulletDef);
  assert.equal(converted.ok, true);
  const list = h.editor.firstChild;
  assert.equal(list.tagName, "UL");
  assert.equal(list.dataset.eoMlDef !== undefined, true);
  assert.deepEqual(Array.from(list.children).map((li) => [li.dataset.eoMlLevel, li.dataset.eoMlMarker]), [["0", "•"], ["1", "◦"]]);
  assert.ok(parseFloat(list.children[1].style.paddingLeft) > parseFloat(list.children[0].style.paddingLeft));
  const savedList = save.collectDocBlocks(h.editor);
  assert.deepEqual(savedList.map((blk) => [blk.list, blk.listLevel ?? 0]), [["bullet", 0], ["bullet", 1]]);
});

test("Pages sidebar alignment, spacing, indentation and list kinds add and clear through save", async () => {
  const h = await openPages([p("첫째"), p("둘째")]);
  const byId = (id) => h.document.getElementById(id);
  const save = h.host.__CONSORSOFFICE_SAVE_PAYLOAD__;
  const para = h.editor.querySelector("p");

  await select(h, para);
  h.userClick(byId("btn-align-right"));
  assert.equal(para.style.textAlign, "right");
  assert.equal(save.collectDocBlocks(h.editor)[0].align, "right");

  fireValue(byId("pages-insp-linekind"), "exact");
  assert.equal(para.dataset.eoLineKind, "exact");
  const amount = byId("pages-insp-lineamount");
  fireValue(amount, "18");
  const exact = savedLayout(h);
  assert.deepEqual([exact.lineSpacingKind, exact.lineSpacingTwips, exact.lineSpacingPercent], ["exact", 360, undefined]);
  fireValue(amount, "99999");
  assert.equal(savedLayout(h).lineSpacingTwips, 360, "out of range keeps the paragraph's value");

  fireValue(byId("pages-insp-indent-left"), "1");
  fireValue(byId("pages-insp-indent-right"), "0.5");
  fireValue(byId("pages-insp-indent-first"), "-0.5");
  const indented = save.collectDocBlocks(h.editor)[0];
  assert.deepEqual([indented.leftIndentTwips, indented.rightIndentTwips, indented.firstLineIndentTwips], [570, 285, -285]);

  const listSel = byId("pages-insp-list");
  fireValue(listSel, "bullet");
  await flushAsyncTurns(6);
  assert.equal(h.editor.firstChild.tagName, "UL");
  assert.equal(save.collectDocBlocks(h.editor)[0].list, "bullet");

  fireValue(listSel, "ordered");
  await flushAsyncTurns(6);
  assert.equal(h.editor.firstChild.tagName, "OL");
  assert.equal(save.collectDocBlocks(h.editor)[0].list, "ordered");

  fireValue(listSel, "");
  await flushAsyncTurns(6);
  assert.equal(h.editor.firstChild.tagName, "P", "없음 clears the list kind");
  assert.equal(save.collectDocBlocks(h.editor)[0].list, undefined);

  fireValue(listSel, "task");
  await flushAsyncTurns(6);
  assert.equal(h.editor.firstChild.tagName, "UL");
  assert.equal(h.editor.firstChild.dataset.eoList, "task");
  const taskBlock = save.collectDocBlocks(h.editor)[0];
  assert.deepEqual([taskBlock.list, taskBlock.checked], ["task", false]);
});

function savedLayout(h) {
  return h.host.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(h.editor)[0];
}

test("SLIDE paragraph dialog switches bullet and numbering exclusively and keeps per-paragraph formatting", async () => {
  const h = await openSlide();
  const canvas = h.host.__CONSORSOFFICE_SLIDE_CANVAS__;
  const runAct = h.host.__CONSORSOFFICE_SLIDE_RUN_ACT__;
  const parity = h.host.__CONSORSOFFICE_SLIDE_PARITY__;
  const $ = (id) => h.document.getElementById(id);

  const box = canvas.addElement({ kind: "textbox", x: 40, y: 40, w: 300, h: 90, text: "첫 줄\n둘째 줄" });
  canvas.selectElement(box.id);
  runAct("format-para");
  assert.equal($("slide-para-dialog").open, true);
  h.userClick(h.document.querySelector('#slide-para-dialog [data-para-align="center"]'));
  fireValue($("slide-para-line-mode"), "1.5");
  fireValue($("slide-para-before"), "7");
  fireValue($("slide-para-after"), "9");
  fireValue($("slide-para-bullet"), "•");
  assert.equal($("slide-para-number").value, "", "choosing a bullet clears numbering");
  h.userClick($("btn-slide-para-ok"));
  assert.equal(box.align, "center");
  assert.deepEqual(box.para.bullet, { kind: "char", char: "•" });
  assert.deepEqual([box.para.lineSpacingPct, box.para.spaceBeforePt, box.para.spaceAfterPt], [150, 7, 9]);

  runAct("format-para");
  assert.equal($("slide-para-bullet").value, "•");
  fireValue($("slide-para-number"), "arabicPeriod");
  assert.equal($("slide-para-bullet").value, "", "choosing numbering clears the bullet");
  h.userClick($("btn-slide-para-ok"));
  assert.deepEqual(box.para.bullet, { kind: "number", style: "arabicPeriod" });

  // A rich paragraph is read and updated at its own level/alignment/para without touching its neighbours.
  const rich = canvas.addElement({ kind: "textbox", x: 40, y: 170, w: 300, h: 90, text: "앞\n뒤" });
  const paragraphs = [
    { level: 0, align: "left", runs: [{ text: "앞" }] },
    { level: 2, align: "right", para: { bullet: { kind: "char", char: "–" }, lineSpacingPct: 150 }, runs: [{ text: "뒤" }] },
  ];
  canvas.updateElement(rich.id, { paragraphs }, { recordUndo: false });
  const current = canvas.getElements().find((e) => e.id === rich.id);
  current._eoParaIdx = 1;
  runAct("format-para");
  assert.equal($("slide-para-align").value, "right");
  assert.equal($("slide-para-level").value, "2");
  assert.equal($("slide-para-bullet").value, "–");
  assert.equal($("slide-para-line").value, "1.5");
  h.userClick(h.document.querySelector('#slide-para-dialog [data-para-align="left"]'));
  h.userClick($("btn-slide-para-ok"));
  const updated = canvas.getElements().find((e) => e.id === rich.id).paragraphs;
  assert.deepEqual(updated.map((p) => [p.level, p.align, p.para?.bullet?.char ?? null]), [[0, "left", null], [2, "left", "–"]]);
  assert.equal(updated[1].para.lineSpacingPct, 150);

  const hostile = parity.normalizeParagraphs([
    { level: 99, align: "justify", para: { lineSpacingPct: 9999, spaceBeforePt: -5, bullet: { kind: "char", char: "ab" } }, runs: [{ text: "a" }] },
    { level: -3, para: "broken", runs: [{ text: "b" }] },
  ]);
  assert.equal(hostile[0].level, 4);
  assert.equal(hostile[0].align, undefined);
  assert.deepEqual(hostile[0].para, { lineSpacingPct: 500 });
  assert.equal(hostile[1].level, 0);
  assert.equal(hostile[1].para, undefined);
});

test("SHEET cell paragraph look and line wrapping stay validated through save/open", async () => {
  const h = await createRunHarness([p("본문")]);
  const codec = h.host.__CONSORSOFFICE_SHEET_STYLE_CODEC__;
  const look = h.host.__CONSORSOFFICE_SHEET_LOOK__;
  const style = codec.styleFromPayload({
    ha: "center", va: "top", wrap: true, ind: 3, rot: 90,
    bd: { t: "thin:112233" },
  }, [], []);
  assert.equal(style.textAlign, "center");
  assert.equal(style.verticalAlign, "top");
  assert.equal(style.wrap, true);
  assert.equal(style.indent, 3);
  assert.deepEqual(codec.styleToPayload(style, null, null, null), {
    ha: "center", va: "top", wrap: true, rot: 90, ind: 3, bd: { t: "thin:112233" },
  });
  assert.equal(codec.styleFromPayload({ ha: "bogus", ind: 16, wrap: "yes", rot: 300 }, [], []), null);
  for (const [value, expected] of [[0, 0], [15, 15], [16, 0], [-1, 0], [1.5, 0], ["3", 0]]) {
    assert.equal(look.normIndent(value), expected, `indent ${String(value)}`);
  }

  const env = loadUiModule(UI("sheet-row-fit.js"), { __CONSORSOFFICE_SHEET_LOOK__: look });
  const countLines = env.__CONSORSOFFICE_SHEET_LINE_COUNT__;
  const widthOf = (text) => [...text].length * 10;
  assert.equal(countLines("가\n나\n", 100, widthOf), 3, "a trailing line break keeps its line");
  assert.equal(countLines("가나다라", 25, widthOf), 2, "a wide word wraps by character");
  assert.equal(countLines("", 25, widthOf), 1);
});

test("HWP paragraph/list format and block inputs reject corrupt values and keep bounds", () => {
  const ok = parseCopilotParaFormat({
    alignment: "distribute", lineSpacing: 180, lineSpacingType: "Percent",
    indent: 120, marginLeft: -40, spacingBefore: 80, headType: "Bullet",
    paraLevel: 6, numberingId: 65535, widowOrphan: true, keepWithNext: false,
  });
  assert.deepEqual(ok, {
    alignment: "distribute", lineSpacing: 180, lineSpacingType: "Percent",
    indent: 120, marginLeft: -40, spacingBefore: 80, headType: "Bullet",
    paraLevel: 6, numberingId: 65535, widowOrphan: true, keepWithNext: false,
  });
  for (const bad of [
    null, [], { bold: true }, { alignment: "top" }, { lineSpacingType: "Exact" },
    { headType: "Square" }, { lineSpacing: 49 }, { lineSpacing: 1001 }, { lineSpacing: "180" },
    { paraLevel: -1 }, { paraLevel: 7 }, { numberingId: -1 }, { numberingId: 65536 },
    { verticalAlign: 3 }, { widowOrphan: "yes" }, { indent: "120" }, { marginLeft: 100001 },
  ]) {
    assert.throws(() => parseCopilotParaFormat(bad), JSON.stringify(bad));
  }

  const parsed = parseApplyCopilotEditsParams({
    steps: [{
      kind: "append_blocks",
      blocks: [
        { kind: "paragraph", text: "본문" },
        { kind: "heading", level: 2, text: "제목" },
        { kind: "list", listKind: "ordered", items: ["첫째", "둘째"] },
        { list: "task", items: ["할 일"] },
      ],
    }],
  });
  assert.deepEqual(parsed.steps[0].blocks.map((b) => [b.kind, b.level ?? null, b.listKind ?? null]), [
    ["paragraph", null, null], ["heading", 2, null], ["list", null, "ordered"], ["list", null, "task"],
  ]);
  for (const badSteps of [
    [{ kind: "append_blocks", blocks: [] }],
    [{ kind: "append_blocks", blocks: Array.from({ length: 129 }, () => ({ kind: "paragraph", text: "x" })) }],
    [{ kind: "append_blocks", blocks: [{ kind: "list", listKind: "square", items: ["x"] }] }],
    [{ kind: "append_blocks", blocks: [{ kind: "list", listKind: "bullet", items: [] }] }],
    [{ kind: "append_blocks", blocks: [{ kind: "list", listKind: "bullet", items: [1] }] }],
    [{ kind: "append_blocks", blocks: [{ kind: "heading", level: 7, text: "x" }] }],
    [{ kind: "append_blocks", blocks: [{ kind: "paragraph", text: "x", extra: 1 }] }],
    [{ kind: "append_blocks", blocks: [{ kind: "paragraph", text: "x".repeat(8001) }] }],
    [{ kind: "append_blocks", blocks: [{ kind: "quote", text: "x" }] }],
  ]) {
    assert.throws(() => parseApplyCopilotEditsParams({ steps: badSteps }), JSON.stringify(badSteps).slice(0, 80));
  }
});

test("empty files and corrupt decoded paragraph/list payloads are rejected without replacing the document", async () => {
  let decoded = {
    status: "OK", action: "decode", fileName: "list.docx", format: "docx", module: "DOC",
    kind: "document", title: "목록", sourceBytes: 3, specification: "OOXML", itemCount: 3, warnings: [],
    blocks: [
      { type: "paragraph", list: "ordered", listLevel: 99, listNumber: "bogus:style", runs: [{ text: "잘못된 지정" }] },
      { type: "paragraph", list: "ordered", listNumber: "hangul:paren", runs: [{ text: "가나다" }] },
      { type: "paragraph", list: "unknown", listLevel: 2, listNumber: "upperRoman:rparen", runs: [{ text: "목록 아님" }] },
    ],
  };
  const testIpc = async (command, rawPayload) => {
    const body = typeof rawPayload === "string" && rawPayload.trimStart().startsWith("{") ? JSON.parse(rawPayload) : null;
    if (command === "convert_document_format" && body?.action === "decode") return decoded;
    return { status: "OK" };
  };
  const h = await createWorkspaceHarness({ search: "?module=DOC&win=w-paragraph-list-open", testIpc });
  await flushAsyncTurns(6);
  const api = h.host.__CONSORSOFFICE_WORKSPACE_API__;
  const edit = h.document.getElementById("doc-editor");
  const save = h.host.__CONSORSOFFICE_SAVE_PAYLOAD__;

  const empty = await api.openDocumentFromBytes("empty.docx", new Uint8Array(0));
  assert.equal(empty.ok, false);
  assert.match(empty.error, /빈 파일은 열 수 없습니다/);

  const opened = await api.openDocumentFromBytes("list.docx", Uint8Array.from([1, 2, 3]));
  assert.equal(opened.ok, true);
  await flushAsyncTurns(8);
  const blocks = save.collectDocBlocks(edit);
  assert.deepEqual(blocks.map((b) => [b.list, b.listLevel, b.listNumber]), [
    ["ordered", undefined, undefined],
    ["ordered", undefined, "hangul:paren"],
    [undefined, undefined, undefined],
  ]);
  const before = edit.innerHTML;

  decoded = {
    status: "OK", action: "decode", fileName: "bad.docx", format: "docx", module: "DOC",
    kind: "document", title: "손상", sourceBytes: 3, specification: "OOXML", itemCount: 1, warnings: [],
    blocks: [null],
  };
  const corrupt = await api.openDocumentFromBytes("bad.docx", Uint8Array.from([1, 2, 3]));
  await flushAsyncTurns(6);
  assert.equal(corrupt.ok, false);
  assert.match(corrupt.error, /파일 열기 실패|손상|Cannot read|undefined/);
  assert.equal(edit.innerHTML, before, "a corrupt response leaves the open document intact");
});

test("paragraph/list documentation, settings labels and cited files or PD records resolve", () => {
  const policy = read("docs/policy-decisions.md");
  const specs = [
    ["docs/parity/doc.md", "| 홈 ▸ 단락 | 다단계 목록 |", ["ui/doc-multilevel-list.js", "ui/save-payload-doc-meta.js", "PD-487"]],
    ["docs/parity/doc.md", "| 홈 ▸ 단락 | 글머리 기호 |", ["ui/doc-runs.js"]],
    ["docs/parity/doc.md", "| 홈 ▸ 단락 | 번호 매기기 |", ["ui/doc-runs.js"]],
    ["docs/parity/doc.md", "| 홈 ▸ 단락 | 단락 대화상자 |", ["ui/doc-runs-ui.js", "ui/doc-paragraph-dialog.js", "PD-494"]],
    ["docs/parity/pages.md", "| 포맷 ▸ 텍스트 | 글머리 기호 및 목록 |", ["ui/doc-runs.js", "ui/pages-ui.js", "PD-492"]],
    ["docs/parity/pages.md", "| 포맷 ▸ 텍스트 | 간격(줄 간격·단락 앞뒤 간격) |", ["ui/doc-line-spacing.js"]],
    ["docs/parity/slide.md", "| 홈 ▸ 단락 | 글머리 기호·번호 매기기 |", ["ui/slide-format.js", "PD-428"]],
    ["docs/parity/slide.md", "| 홈 ▸ 단락 | 목록 수준 줄임·늘림 |", ["ui/slide-outline.js"]],
    ["docs/parity/sheet.md", "| 홈 ▸ 맞춤 | 내어쓰기·들여쓰기 |", ["ui/sheet-look-ops.js", "ui/sheet-look.js", "PD-484"]],
    ["docs/parity/sheet.md", "| 홈 ▸ 맞춤 | 텍스트 줄 바꿈 |", ["ui/sheet-look-ui.js"]],
    ["docs/parity/hwp.md", "| 서식 | 글머리표 적용/해제 |", ["format:toggle-bullet", "PD-461"]],
    ["docs/parity/hwp.md", "| 서식 | 문단 번호 모양 |", ["apps/hwp-studio/index.html", "PD-571"]],
  ];
  for (const [docRel, prefix, tokens] of specs) {
    const row = read(docRel).split(/\r?\n/).find((line) => line.startsWith(prefix));
    assert.ok(row, `${docRel} has ${prefix}`);
    for (const token of tokens) {
      assert.ok(row.includes(token), `${prefix} cites ${token}`);
      if (/^(?:ui|apps)\//.test(token)) {
        const candidates = [token, path.join("crates/consorsoffice-app", token)];
        assert.ok(candidates.some((rel) => fs.existsSync(path.join(REPO, rel))), `${token} exists`);
      }
      if (/^PD-\d+$/.test(token)) {
        assert.match(policy, new RegExp(`^## ${token}(?:[:\\s—]|$)`, "m"), `${token} has a policy record`);
      }
    }
  }

  const html = read("crates/consorsoffice-app/ui/index.html");
  const listOptions = /<select id="pages-insp-list"[^>]*>(.*?)<\/select>/.exec(html)?.[1] || "";
  assert.deepEqual(Array.from(listOptions.matchAll(/<option[^>]*>([^<]+)<\/option>/g), (m) => m[1]), ["없음", "글머리 기호", "번호 매기기", "체크리스트"]);
  assert.ok(/id="doc-multilevel-dialog"/.test(html));
  assert.ok(/id="slide-para-bullet"/.test(html) && /id="slide-para-number"/.test(html));
  assert.ok(/data-sheet-look="indent-inc"/.test(html) && /data-sheet-look="indent-dec"/.test(html));
});
