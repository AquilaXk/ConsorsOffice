import test from "node:test";
import assert from "node:assert/strict";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";
import { createRunHarness, rangeOf, p } from "./test-support/doc-run-harness.mjs";

// DOC style contract: apply/edit/delete and gallery state, theme style sets, and import fields are checked
// fail-closed for corrupt metadata, dead/cyclic references, control characters and out-of-range numbers.

const byId = (h, id) => h.document.getElementById(id);
const blocksOf = (h) => h.host.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(h.editor);
const meta = (h) => h.host.__CONSORSOFFICE_SAVE_DOC_META__.collectDocAnnotations(h.editor);
const blocksApi = (h) => h.host.__CONSORSOFFICE_DOC_WORD_BLOCKS__;
const caretIn = async (h, block) => {
  const node = block.childNodes.find((n) => n.nodeType === 3) ?? block;
  h.selection.addRange(rangeOf(node, 0, node, 0));
  h.document.dispatchEvent({ type: "selectionchange" });
  await flushAsyncTurns(10);
};
const run = async (h, cmd) => {
  h.userClick(studioItem(h.document, cmd));
  await flushAsyncTurns(8);
};
const addOption = (h, select, value) => {
  const option = h.document.createElement("option");
  option.value = value;
  option.textContent = value;
  select.appendChild(option);
};

test("cleanStyles rejects wrong types, controls, dead or cyclic refs and bad line spacing fail-closed", async () => {
  const h = await createRunHarness([p("가")]);
  const api = blocksApi(h);
  const cleaned = api.cleanStyles([
    { name: 7, bold: true },
    { name: "통제\u0001문자" },
    { name: "A", font: "x".repeat(65), color: "1f4e79", align: "evil", sizeHalfPt: Number.NaN, bold: true },
    { name: "a", bold: true },
    { name: "B", basedOn: "없는스타일", nextStyle: "없는스타일" },
    { name: "C", basedOn: "B", nextStyle: "표준" },
    { name: "D", basedOn: "E" },
    { name: "E", basedOn: "D" },
    { name: "F", font: "맑은\u009f고딕", lineSpacingKind: "exact", lineSpacingTwips: 0, lineSpacingPercent: 150 },
    { name: "G", lineSpacingKind: "exact", lineSpacingTwips: 400, lineSpacingPercent: 150 },
    { name: "H", basedOn: "C", nextStyle: "표준", styleType: 7, leftIndentTwips: Number.POSITIVE_INFINITY },
  ]);
  assert.deepEqual(cleaned.map((s) => s.name), ["A", "B", "C", "D", "E", "F", "G", "H"]);
  assert.deepEqual(cleaned[0], { name: "A", color: "1F4E79", bold: true });
  assert.deepEqual(cleaned[1], { name: "B" });
  assert.deepEqual(cleaned[2], { name: "C", basedOn: "B", nextStyle: "표준" });
  assert.equal(cleaned[3].basedOn, undefined, "cycle link removed");
  assert.equal(cleaned[4].basedOn, undefined, "cycle link removed");
  assert.deepEqual(cleaned[5], { name: "F" });
  assert.deepEqual(cleaned[6], { name: "G", lineSpacingKind: "exact", lineSpacingTwips: 400 });
  assert.deepEqual(cleaned[7], { name: "H", basedOn: "C", nextStyle: "표준" });
  assert.deepEqual(api.cleanStyles("not-an-array"), []);
  assert.deepEqual(api.cleanStyles([null, 1, "x", { name: {} }]), []);

  const specBad = api.paragraph({ attrs: {}, data: {}, style: {}, children: [] }, { styleName: "나쁨\u0001" });
  assert.equal(specBad.data.eoStyle, undefined);
  const para = h.document.createElement("p");
  para.dataset.eoStyle = "나쁨\u009f";
  assert.equal(api.paragraphKeys(para).styleName, undefined);
  para.dataset.eoStyle = "정상";
  assert.equal(api.paragraphKeys(para).styleName, "정상");
});

test("style dialog rejects dead references, tampered edit names and case duplicates; gallery and delete stay consistent", async () => {
  const h = await createRunHarness([p("본문")]);
  await caretIn(h, h.editor.firstChild);
  await run(h, "format-styles");
  assert.equal(byId(h, "doc-styles-dialog").open, true);

  // New parent and child styles with a valid basedOn/nextStyle pair.
  h.userClick(byId(h, "btn-doc-styles-new"));
  byId(h, "doc-st-name").value = "부모";
  byId(h, "doc-st-bold").checked = true;
  h.userClick(byId(h, "btn-doc-st-ok"));
  assert.equal(byId(h, "doc-style-edit-dialog").open, false);

  h.userClick(byId(h, "btn-doc-styles-new"));
  byId(h, "doc-st-name").value = "자식";
  byId(h, "doc-st-based-on").value = "부모";
  byId(h, "doc-st-next").value = "표준";
  h.userClick(byId(h, "btn-doc-st-ok"));
  assert.equal(byId(h, "doc-style-edit-dialog").open, false);
  const saved = h.host.__CONSORSOFFICE_DOC_STYLES__.stylesOf(h.editor);
  assert.equal(saved.find((s) => s.name === "자식")?.basedOn, "부모");

  // A dead basedOn is refused instead of stored.
  h.userClick(byId(h, "btn-doc-styles-new"));
  addOption(h, byId(h, "doc-st-based-on"), "없는스타일");
  byId(h, "doc-st-name").value = "죽은참조";
  byId(h, "doc-st-based-on").value = "없는스타일";
  h.userClick(byId(h, "btn-doc-st-ok"));
  assert.equal(byId(h, "doc-style-edit-dialog").open, true);
  assert.match(byId(h, "doc-st-status").textContent, /기준 스타일/);
  byId(h, "doc-st-based-on").value = "";
  addOption(h, byId(h, "doc-st-next"), "없는스타일");
  byId(h, "doc-st-next").value = "없는스타일";
  h.userClick(byId(h, "btn-doc-st-ok"));
  assert.equal(byId(h, "doc-style-edit-dialog").open, true);
  assert.match(byId(h, "doc-st-status").textContent, /다음 단락 스타일/);
  byId(h, "doc-style-edit-dialog").close();

  // Editing the name renames the style and moves references in one undo step (PD-1078).
  byId(h, "doc-styles-list").value = "부모";
  h.userClick(byId(h, "btn-doc-styles-edit"));
  assert.equal(byId(h, "doc-st-name").readOnly, false);
  byId(h, "doc-st-name").value = "다른이름";
  h.userClick(byId(h, "btn-doc-st-ok"));
  assert.equal(byId(h, "doc-style-edit-dialog").open, false);
  const renamed = h.host.__CONSORSOFFICE_DOC_STYLES__.stylesOf(h.editor);
  assert.equal(renamed.some((s) => s.name === "부모"), false);
  assert.equal(renamed.some((s) => s.name === "다른이름"), true);
  assert.equal(renamed.find((s) => s.name === "자식")?.basedOn, "다른이름");

  // Duplicate names differ only by ASCII case are refused.
  h.userClick(byId(h, "btn-doc-styles-new"));
  byId(h, "doc-st-name").value = "alpha";
  h.userClick(byId(h, "btn-doc-st-ok"));
  assert.equal(byId(h, "doc-style-edit-dialog").open, false);
  h.userClick(byId(h, "btn-doc-styles-new"));
  byId(h, "doc-st-name").value = "ALPHA";
  h.userClick(byId(h, "btn-doc-st-ok"));
  assert.equal(byId(h, "doc-style-edit-dialog").open, true);
  assert.match(byId(h, "doc-st-status").textContent, /같은 이름/);
  byId(h, "doc-style-edit-dialog").close();

  // A paragraph naming a missing style opens on a valid built-in selection and gallery tile.
  h.editor.firstChild.dataset.eoStyle = "없는스타일";
  byId(h, "doc-styles-dialog").close();
  await run(h, "format-styles");
  assert.equal(byId(h, "doc-styles-list").value, "표준");
  assert.equal(h.document.querySelector('#doc-styles-gallery [data-style-name="표준"]').getAttribute("aria-pressed"), "true");

  // Deleting the parent removes the dangling basedOn from the child.
  byId(h, "doc-styles-list").value = "다른이름";
  h.userClick(byId(h, "btn-doc-styles-delete"));
  const afterDelete = h.host.__CONSORSOFFICE_DOC_STYLES__.stylesOf(h.editor);
  assert.equal(afterDelete.some((s) => s.name === "다른이름"), false);
  assert.equal(afterDelete.find((s) => s.name === "자식")?.basedOn, undefined);
});

test("theme style sets fail closed in metadata, local storage and DOM display", async () => {
  const colors = ["000000", "FFFFFF", "1C1F2E", "EEF0F6", "4F5BD5", "7A5AF8", "2E9E6B", "D98E04", "C2410C", "0E7490", "2563EB", "7C3AED"];
  const valid = { name: "패싯", colors, majorFont: "Noto Sans KR", minorFont: "맑은 고딕", styleSet: "modern", paraSpacing: "tight", effect: "moderate" };
  const readWordMeta = (h, raw) => h.host.__CONSORSOFFICE_SAVE_DOC_META__.readWordMeta(JSON.stringify({ docTheme: raw })).docTheme;
  let stored = JSON.stringify({ ...valid, styleSet: "evil" });
  const h = await createRunHarness([p("본문")], {
    localStorage: {
      getItem: () => stored,
      setItem: (_key, value) => { stored = value; },
    },
  });
  assert.equal(readWordMeta(h, valid)?.styleSet, "modern");
  for (const bad of [
    { ...valid, styleSet: "evil" },
    { ...valid, paraSpacing: 7 },
    { ...valid, effect: "nope" },
    { ...valid, name: "나쁨\u0001이름" },
    { ...valid, majorFont: 3 },
    { ...valid, colors: colors.map((c, i) => (i === 4 ? 123456 : c)) },
  ]) {
    assert.equal(readWordMeta(h, bad), undefined, JSON.stringify(bad));
  }
  const design = h.host.__CONSORSOFFICE_DOC_DESIGN__;
  assert.equal(design.loadDefaultTheme(), null, "corrupt stored default theme is ignored");
  stored = JSON.stringify({ ...valid, colors: colors.map((c) => c.toLowerCase()) });
  const loaded = design.loadDefaultTheme();
  assert.equal(loaded?.styleSet, "modern");
  assert.equal(loaded?.colors?.[4], "4F5BD5");

  const h1 = h.document.createElement("h1");
  h1.textContent = "제목";
  h.editor.appendChild(h1);
  assert.equal(design.applyThemeVisualToEditor(h.editor, { ...valid, styleSet: "evil" }), false);
  assert.equal(h.editor.dataset.eoThemeName, undefined);
  assert.equal(h.editor.style.fontFamily, "");
  assert.equal(h1.style.fontFamily, "");
  assert.equal(design.applyThemeVisualToEditor(h.editor, valid), true);
  assert.equal(h.editor.dataset.eoThemeName, "패싯");
  assert.equal(h1.style.fontSize, "22pt");

  h.userClick(studioItem(h.document, "doc-design"));
  await flushAsyncTurns(6);
  h.userClick(h.document.querySelector("#eo-theme-popup .eo-theme-popup-options"));
  await flushAsyncTurns(6);
  const dlg = byId(h, "doc-design-dialog");
  assert.equal(dlg.open, true);
  const styleSet = byId(h, "doc-design-style-set");
  addOption(h, styleSet, "evil");
  styleSet.value = "evil";
  h.userClick(byId(h, "btn-doc-design-ok"));
  await flushAsyncTurns(4);
  assert.equal(dlg.open, true, "invalid style set keeps the dialog open");
  assert.equal(h.host.__CONSORSOFFICE_SAVE_DOC_META__.wordMetaPayload(h.editor.dataset.eoWordMeta).docTheme, undefined);
  dlg.close();
});

test("font style variants drop out-of-range weights and widths and C1 control characters", async () => {
  const h = await createRunHarness([p("가")]);
  const variants = [
    { face: "X-Regular", fullName: "X Regular", style: "보통", weight: 400, width: 100, italic: false },
    { face: "X-Heavy", fullName: "X Heavy", style: "굵게", weight: 1001, width: 100, italic: false },
    { face: "X-Zero", fullName: "X Zero", style: "보통", weight: 0, width: 100, italic: false },
    { face: "X-Wide", fullName: "X Wide", style: "넓게", weight: 400, width: 500, italic: false },
    { face: "X-BadText", fullName: "X Bad", style: "보통\u0085", weight: 400, width: 100, italic: false },
    { face: "X-BadFull", fullName: "X\u009fBad", style: "보통", weight: 400, width: 100, italic: false },
  ];
  const api = h.host.__CONSORSOFFICE_CREATE_DOC_FONT_STYLES__({
    systemFonts: { styles: async () => ({ family: "X", styles: variants }) },
  });
  const group = await api.groupOf("X");
  assert.deepEqual(group.styles.map((s) => s.face), ["X-Regular"]);
});

test("the saved style metadata keeps trims and rejects overlarge style lists fail-closed", async () => {
  const h = await createRunHarness([p("본문")]);
  h.editor.dataset.eoWordMeta = JSON.stringify({
    styles: Array.from({ length: 80 }, (_, i) => ({ name: `스타일${i}`, sizeHalfPt: i === 0 ? Number.NaN : 20 })),
  });
  const out = meta(h);
  assert.equal(out.styles.length, 64);
  assert.deepEqual(out.styles[0], { name: "스타일0" });
  assert.equal(blocksOf(h)[0].styleName, undefined);
});
