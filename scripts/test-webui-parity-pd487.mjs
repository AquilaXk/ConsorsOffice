import test from "node:test";
import assert from "node:assert/strict";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule } from "./test-support/modules.mjs";
import { createSelection, rangeOf } from "./test-support/doc-run-harness.mjs";

async function openDoc(search = "?module=DOC&win=w-pd487-doc") {
  const selection = createSelection();
  const h = await createWorkspaceHarness({ selection, search });
  await flushAsyncTurns(8);
  h.document.defaultView.__CONSORSOFFICE_ACTIVATE_MODULE__("DOC");
  await flushAsyncTurns(4);
  return { ...h, selection, editor: h.document.getElementById("doc-editor") };
}

async function openSheet(search = "?module=SHEET&win=w-pd487-sheet") {
  const h = await createWorkspaceHarness({ search });
  await flushAsyncTurns(8);
  switchModule(h.document, "SHEET");
  await flushAsyncTurns(6);
  return h;
}

function selectText(selection, doc, el) {
  const node = el.firstChild || el;
  const len = node.nodeType === 3 ? String(node.data ?? "").length : (el.childNodes?.length ?? 0);
  selection.removeAllRanges();
  selection.addRange(rangeOf(node, 0, node, len));
  doc.dispatchEvent({ type: "selectionchange" });
}

test("PD-487 Part 2 JS: doc-compare combine cleans orphaned .eo-doc-notes and sheet orientation error mentions 255", async () => {
  const dh = await openDoc("?module=DOC&win=w-pd487-compare");
  const { document: doc, editor } = dh;
  const p = doc.createElement("p");
  p.appendChild(doc.createTextNode("원본"));
  const sup = doc.createElement("sup");
  sup.className = "eo-note-ref";
  sup.dataset.eoNoteKind = "footnote";
  sup.dataset.eoNoteId = "1";
  sup.textContent = "1)";
  p.appendChild(sup);
  const noteSec = doc.createElement("section");
  noteSec.className = "eo-doc-notes eo-doc-footnote";
  noteSec.dataset.eoNotes = "footnote";
  const noteItem = doc.createElement("div");
  noteItem.className = "eo-doc-note-item";
  noteItem.dataset.eoNoteId = "1";
  noteItem.textContent = "각주 본문";
  noteSec.appendChild(noteItem);
  const hfSec = doc.createElement("section");
  hfSec.dataset.eoHf = "header";
  hfSec.textContent = "머리글 유지";
  editor.replaceChildren(p, noteSec, hfSec);

  const compare = dh.host.__CONSORSOFFICE_DOC_COMPARE__;
  const env = {
    module: "DOC",
    document: doc,
    editor,
    runs: { withUndo: (fn) => fn() },
    invokeIpc: async () =>
      JSON.stringify({
        summary: { added: 1, removed: 1, unchanged: 0 },
        lines: [
          { kind: "removed", text: "원본" },
          { kind: "added", text: "수정본" },
        ],
      }),
  };
  compare.openDialog(env);
  await compare.compareBytes("v2.docx", new Uint8Array([1, 2, 3]), env);
  assert.equal(doc.getElementById("btn-doc-compare-combine").disabled, false);
  assert.equal(compare.combineIntoDocument(env), true);
  assert.equal(editor.querySelector("section.eo-doc-notes"), null, "orphaned .eo-doc-notes removed after combine");
  assert.ok(editor.querySelector('section[data-eo-hf="header"]'), "header preserved after combine");
  assert.ok(editor.querySelector("ins.eo-rev-ins"), "added diff line inserted");
  assert.ok(editor.querySelector("del.eo-rev-del"), "removed diff line inserted");

  // Sheet orientation angle validation error mentions 255(세로) and accepts 255.
  const sh = await openSheet("?module=SHEET&win=w-pd487-rot");
  sh.userClick(sh.document.querySelector('[data-sheet-numfmt="dialog"]'));
  await flushAsyncTurns(4);
  sh.userClick(sh.document.querySelector('[data-fmt-tab="align"]'));
  const rotInput = sh.document.getElementById("sheet-align-rotation");
  rotInput.value = "120";
  rotInput.dispatchEvent({ type: "input", bubbles: true });
  sh.userClick(sh.document.getElementById("btn-sheet-numfmt-apply"));
  await flushAsyncTurns(4);
  const statusText = sh.document.getElementById("sheet-numfmt-status").textContent;
  assert.ok(statusText.includes("255"), `expected orientation error to mention 255, got: ${statusText}`);
  assert.equal(sh.document.getElementById("sheet-numfmt-dialog").open, true);

  rotInput.value = "255";
  rotInput.dispatchEvent({ type: "input", bubbles: true });
  sh.userClick(sh.document.getElementById("btn-sheet-numfmt-apply"));
  await flushAsyncTurns(4);
  assert.equal(sh.document.getElementById("sheet-numfmt-dialog").open, false);
});

test("PD-487 DOC: 다단계 목록 정의, 줄 번호 빠른 항목, 그림 목차/색인 옵션, 텍스트 효과 갤러리, 스타일 갤러리/기준 스타일", async () => {
  const h = await openDoc("?module=DOC&win=w-pd487-doc");
  const { document: doc, editor, selection } = h;
  const dispatch = (cmd) => h.userClick(doc.querySelector(`.md-item[data-studio-menu-cmd="${cmd}"]`));

  // 1) 다단계 목록 정의 (preset + custom start + Fail-Closed invalid start)
  const p1 = doc.createElement("p");
  p1.appendChild(doc.createTextNode("항목 하나"));
  editor.replaceChildren(p1);
  selectText(selection, doc, p1);
  dispatch("para-multilevel-list");
  assert.equal(doc.getElementById("doc-multilevel-dialog").open, true);
  const presetSel = doc.getElementById("doc-ml-preset");
  presetSel.value = "legal";
  presetSel.dispatchEvent({ type: "change", bubbles: true });
  const startIn = doc.getElementById("doc-ml-start");
  startIn.value = "0";
  h.userClick(doc.getElementById("btn-doc-ml-ok"));
  assert.equal(doc.getElementById("doc-multilevel-dialog").open, true, "start=0 rejected Fail-Closed");
  startIn.value = "3";
  startIn.dispatchEvent({ type: "change", bubbles: true });
  h.userClick(doc.getElementById("btn-doc-ml-ok"));
  assert.equal(doc.getElementById("doc-multilevel-dialog").open, false);
  const listEl = editor.querySelector("ol[data-eo-ml-def]");
  assert.ok(listEl, "multilevel OL created with data-eo-ml-def");
  assert.equal(listEl.getAttribute("start"), "3");
  const meta1 = h.host.__CONSORSOFFICE_SAVE_DOC_META__.readWordMeta(editor.dataset.eoWordMeta);
  assert.equal(meta1.multilevelList?.levels?.[0]?.start, 3);

  // 2) 줄 번호 빠른 항목 (연속 / 구역마다 / 없음)
  dispatch("layout-linenumbers-continuous");
  assert.equal(editor.dataset.eoLineNumbers, "continuous");
  assert.equal(doc.querySelector('.md-item[data-studio-menu-cmd="layout-linenumbers-continuous"]').getAttribute("aria-checked"), "true");
  dispatch("layout-linenumbers-section");
  assert.equal(editor.dataset.eoLineNumbers, "newSection");
  dispatch("layout-linenumbers-none");
  assert.equal(editor.dataset.eoLineNumbers, undefined);

  // 3) 그림 목차 옵션 (레이블과 번호 제외·서식·탭 채움선 파선 + 표 업데이트 보존)
  const capP = doc.createElement("p");
  capP.dataset.eoCaption = "1";
  const seqSpan = doc.createElement("span");
  seqSpan.dataset.eoFieldCode = "SEQ 그림 \\* ARABIC";
  seqSpan.textContent = "1";
  capP.appendChild(doc.createTextNode("그림 "));
  capP.appendChild(seqSpan);
  capP.appendChild(doc.createTextNode(" 매출 추이"));
  const bodyP = doc.createElement("p");
  bodyP.appendChild(doc.createTextNode("테스트 본문 테스트"));
  editor.replaceChildren(bodyP, capP);
  selectText(selection, doc, bodyP);
  dispatch("insert-figures");
  assert.equal(doc.getElementById("doc-figures-dialog").open, true);
  doc.getElementById("doc-fig-include-label").checked = false;
  doc.getElementById("doc-fig-format").value = "classic";
  doc.getElementById("doc-fig-fill").value = "hyphen";
  h.userClick(doc.getElementById("btn-doc-fig-ok"));
  assert.equal(doc.getElementById("doc-figures-dialog").open, false);
  const figNav = editor.querySelector('nav.eo-doc-toc[data-eo-toc-source^="captions:"]');
  assert.ok(figNav);
  assert.equal(figNav.dataset.tocIncludeLabel, "false");
  assert.equal(figNav.dataset.tocFormat, "classic");
  assert.equal(figNav.dataset.tocLeader, "hyphen");
  assert.equal(figNav.querySelector("a").textContent, "매출 추이", "caption label and number stripped");
  dispatch("update-figures");
  const figNavAfter = editor.querySelector('nav.eo-doc-toc[data-eo-toc-source^="captions:"]');
  assert.equal(figNavAfter.dataset.tocFormat, "classic");
  assert.equal(figNavAfter.dataset.tocLeader, "hyphen");

  // 4) 색인 옵션 (항목 표시 모두 표시 + 굵게 + 색인 연속 형식·파선 리더·언어)
  selectText(selection, doc, bodyP);
  dispatch("index-mark");
  assert.equal(doc.getElementById("doc-xe-dialog").open, true);
  doc.getElementById("doc-xe-main").value = "테스트";
  doc.getElementById("doc-xe-sub").value = "하위";
  doc.getElementById("doc-xe-bold").checked = true;
  h.userClick(doc.getElementById("btn-doc-xe-mark-all"));
  assert.equal(doc.getElementById("doc-xe-dialog").open, false);
  const xeMarks = editor.querySelectorAll('[data-eo-field-code^="XE"]');
  assert.equal(xeMarks.length, 2, "모두 표시 marked both occurrences of 테스트");
  assert.ok(xeMarks[0].dataset.eoFieldCode.includes("\\b"));

  dispatch("index-insert");
  assert.equal(doc.getElementById("doc-index-dialog").open, true);
  doc.getElementById("doc-idx-type").value = "runin";
  doc.getElementById("doc-idx-leader").value = "hyphen";
  doc.getElementById("doc-idx-format").value = "modern";
  doc.getElementById("doc-idx-lang").value = "en-US";
  h.userClick(doc.getElementById("btn-doc-idx-ok"));
  assert.equal(doc.getElementById("doc-index-dialog").open, false);
  const idxNav = editor.querySelector('nav.eo-doc-toc[data-eo-toc-source^="index:"]');
  assert.ok(idxNav);
  assert.equal(idxNav.dataset.idxType, "runin");
  assert.equal(idxNav.dataset.idxLeader, "hyphen");
  assert.equal(idxNav.dataset.idxFormat, "modern");
  assert.equal(idxNav.dataset.idxLang, "en-US");
  assert.ok(idxNav.textContent.includes("테스트; 하위"), "runin index places sub-entry inline");

  // 5) 텍스트 효과 갤러리 (standalone command + 15 presets + clear + apply)
  selectText(selection, doc, bodyP);
  dispatch("format-text-effects");
  assert.equal(doc.getElementById("doc-textfx-dialog").open, true);
  const fxTiles = doc.querySelectorAll("#doc-textfx-gallery .slide-wa-style");
  assert.ok(fxTiles.length >= 15, `expected >=15 text effect gallery presets, got ${fxTiles.length}`);
  h.userClick(fxTiles[2]);
  assert.equal(doc.getElementById("doc-textfx-fill-on").checked, true);
  h.userClick(doc.getElementById("btn-doc-textfx-clear"));
  assert.equal(doc.getElementById("doc-textfx-fill-on").checked, false);
  h.userClick(fxTiles[1]);
  h.userClick(doc.getElementById("btn-doc-textfx-ok"));
  assert.equal(doc.getElementById("doc-textfx-dialog").open, false);

  // 6) 스타일 갤러리 + 기준 스타일 상속 + 순환 참조 거부
  selectText(selection, doc, bodyP);
  dispatch("format-styles");
  assert.equal(doc.getElementById("doc-styles-dialog").open, true);
  assert.ok(doc.querySelectorAll("#doc-styles-gallery .slide-wa-style").length >= 7);
  h.userClick(doc.getElementById("btn-doc-styles-new"));
  doc.getElementById("doc-st-name").value = "부모강조";
  doc.getElementById("doc-st-bold").checked = true;
  doc.getElementById("doc-st-color-on").checked = true;
  doc.getElementById("doc-st-color").value = "#cc2222";
  h.userClick(doc.getElementById("btn-doc-st-ok"));
  assert.equal(doc.getElementById("doc-style-edit-dialog").open, false);

  h.userClick(doc.getElementById("btn-doc-styles-new"));
  doc.getElementById("doc-st-name").value = "자식강조";
  doc.getElementById("doc-st-based-on").value = "부모강조";
  doc.getElementById("doc-st-next").value = "표준";
  doc.getElementById("doc-st-italic").checked = true;
  h.userClick(doc.getElementById("btn-doc-st-ok"));
  assert.equal(doc.getElementById("doc-style-edit-dialog").open, false);

  const savedStyles = h.host.__CONSORSOFFICE_DOC_STYLES__.stylesOf(editor);
  const childDef = savedStyles.find((s) => s.name === "자식강조");
  const resolved = h.host.__CONSORSOFFICE_DOC_STYLES__.resolveStyleDef(savedStyles, childDef);
  assert.equal(resolved.bold, true, "inherited bold from 부모강조");
  assert.equal(resolved.color, "CC2222", "inherited color from 부모강조");
  assert.equal(resolved.italic, true, "own italic preserved");
  assert.equal(childDef.nextStyle, "표준");

  // Cycle check Fail-Closed: editing 부모강조 to basedOn 자식강조 must be rejected.
  doc.getElementById("doc-styles-list").value = "부모강조";
  h.userClick(doc.getElementById("btn-doc-styles-edit"));
  doc.getElementById("doc-st-based-on").value = "자식강조";
  h.userClick(doc.getElementById("btn-doc-st-ok"));
  assert.equal(doc.getElementById("doc-style-edit-dialog").open, true, "cycle basedOn rejected Fail-Closed");
  assert.ok(doc.getElementById("doc-st-status").textContent.includes("순환"));
});

test("PD-487 SHEET: 붙여넣기 옵션 갤러리, 회계 표시 형식, 표 서식 갤러리, 테두리 그리기, 피벗 차트 필드 필터, 페이지 레이아웃 제자리 머리글/바닥글·눈금자", async () => {
  const h = await openSheet("?module=SHEET&win=w-pd487-sheet");
  const doc = h.document;

  // 1) 붙여넣기 옵션 갤러리 items wired
  for (const kind of ["all", "formulas", "values", "formats", "transpose", "widths"]) {
    assert.ok(doc.querySelector(`.md-item[data-sheet-paste="${kind}"]`), `paste option ${kind} exists`);
  }
  assert.equal(typeof h.host.__CONSORSOFFICE_SHEET_PASTE_UI__?.pasteQuick, "function");

  // 2) 회계 표시 형식 (toolbar button + currency symbols + accounting-more dialog)
  assert.ok(doc.querySelector('#icon-toolbar button[data-sheet-numfmt="accounting"]'), "accounting toolbar button exists");
  const a1 = doc.querySelector('#pane-sheet td[data-cell="A1"]');
  a1.focus();
  a1.textContent = "1234.5";
  a1.dispatchEvent({ type: "input", bubbles: true });
  a1.dispatchEvent({ type: "blur", bubbles: true });
  await flushAsyncTurns(6);
  a1.focus();
  await flushAsyncTurns(2);
  h.userClick(doc.querySelector('.md-item[data-sheet-numfmt="accounting-usd"]'));
  await flushAsyncTurns(10);
  h.userClick(doc.querySelector('.md-item[data-sheet-numfmt="dialog"]'));
  await flushAsyncTurns(6);
  assert.equal(doc.getElementById("sheet-numfmt-kind-select").value, "accounting");
  assert.ok(doc.getElementById("sheet-numfmt-code").value.includes("$"), `accounting:$ code applied, got ${doc.getElementById("sheet-numfmt-code").value}`);
  doc.getElementById("sheet-numfmt-dialog").close();

  h.userClick(doc.querySelector('.md-item[data-sheet-numfmt="accounting-more"]'));
  await flushAsyncTurns(4);
  assert.equal(doc.getElementById("sheet-numfmt-dialog").open, true);
  assert.equal(doc.getElementById("sheet-numfmt-kind-select").value, "accounting");
  doc.getElementById("sheet-numfmt-dialog").close();

  // 3) 표 서식 갤러리 (opens 60 built-in swatches, picking one outside table opens 표 만들기 with style preselected)
  h.userClick(doc.querySelector('.md-item[data-sheet-act="table-format-gallery"]'));
  await flushAsyncTurns(4);
  assert.equal(doc.getElementById("sheet-table-format-dialog").open, true);
  const swatches = doc.querySelectorAll("#sheet-tformat-grid .sheet-table-swatch");
  assert.equal(swatches.length, 60, "60 built-in table styles rendered in gallery");
  const darkSwatch = doc.querySelector('#sheet-tformat-grid .sheet-table-swatch[data-table-style="TableStyleDark3"]');
  assert.ok(darkSwatch);
  h.userClick(darkSwatch);
  await flushAsyncTurns(4);
  assert.equal(doc.getElementById("sheet-table-format-dialog").open, false);
  assert.equal(doc.getElementById("sheet-table-dialog").open, true, "opens table creation dialog with picked style");
  doc.getElementById("sheet-table-dialog").close();

  // 4) 테두리 그리기 (draw-outer -> mouseup applies border -> Escape exits)
  const lookOps = h.host.__CONSORSOFFICE_SHEET_LOOK_OPS__;
  a1.focus();
  await flushAsyncTurns(2);
  h.userClick(doc.querySelector('.md-item[data-sheet-look="draw-outer"]'));
  await flushAsyncTurns(4);
  assert.equal(lookOps.getDrawMode(), "outer");
  assert.equal(doc.getElementById("sheet-viewport").dataset.borderDrawMode, "outer");
  doc.getElementById("sheet-grid").dispatchEvent({ type: "mouseup", bubbles: true });
  await flushAsyncTurns(10);
  const a1Shadow = a1.style.getPropertyValue("--lk-shadow");
  assert.ok(
    Boolean(a1Shadow) || a1.style.borderBottomStyle === "solid" || a1.style.borderRightStyle === "solid",
    `border drawn on mouseup (shadow=${a1Shadow}, bottom=${a1.style.borderBottomStyle}, right=${a1.style.borderRightStyle})`
  );
  doc.getElementById("pane-sheet").dispatchEvent({ type: "keydown", key: "Escape", bubbles: true });
  assert.equal(lookOps.getDrawMode(), "");
  assert.equal(doc.getElementById("sheet-viewport").dataset.borderDrawMode, undefined);

  // 5) 피벗 차트 필드 필터 (renderFieldButtons + openFieldFilterDialog + empty selection Fail-Closed)
  const setCell = (ref, val) => {
    const td = doc.querySelector(`#pane-sheet td[data-cell="${ref}"]`);
    td.textContent = val;
    td.dispatchEvent({ type: "input", bubbles: true });
    td.dispatchEvent({ type: "blur", bubbles: true });
  };
  setCell("A1", "부서");
  setCell("B1", "매출");
  setCell("A2", "영업");
  setCell("B2", "100");
  setCell("A3", "개발");
  setCell("B3", "200");
  await flushAsyncTurns(6);
  const activeSheet = doc.querySelector("#sheet-tabs .sheet-tab.active")?.dataset?.sheet || "Sheet1";
  const layout = h.host.__CONSORSOFFICE_SHEET_LAYOUT__;
  layout.setPivots(activeSheet, [
    {
      name: "Pivot1",
      cacheId: 1,
      sourceSheet: activeSheet,
      sourceRange: "A1:B3",
      hasHeader: true,
      location: "D1:E4",
      fieldNames: ["부서", "매출"],
      rowFields: [0],
      colFields: [],
      filterFields: [],
      valueFields: [{ col: 1, agg: "sum", label: "합계: 매출" }],
      filters: [],
      slicers: [],
    },
  ]);
  const pchartApi = h.host.__CONSORSOFFICE_SHEET_PIVOT_CHART__;
  const card = doc.createElement("div");
  pchartApi.renderFieldButtons(card, { id: "c1", pivotSource: "Pivot1" });
  const fBtn = card.querySelector('button[data-pchart-field="0"]');
  assert.ok(fBtn, "pivot chart field filter button rendered");
  assert.equal(fBtn.textContent, "부서");
  assert.equal(pchartApi.openFieldFilterDialog(activeSheet, "Pivot1", 0), true);
  assert.equal(doc.getElementById("sheet-pchart-filter-dialog").open, true);
  const cbs = [...doc.querySelectorAll("#sheet-pchart-filter-list input[data-pchart-filter-val]")];
  assert.equal(cbs.length, 2, "two unique department values listed");
  for (const cb of cbs) cb.checked = false;
  h.userClick(doc.getElementById("btn-sheet-pchart-filter-ok"));
  await flushAsyncTurns(4);
  assert.equal(doc.getElementById("sheet-pchart-filter-dialog").open, true);
  assert.ok(doc.getElementById("sheet-pchart-filter-status").textContent.includes("최소 하나"));
  cbs[0].checked = true;
  h.userClick(doc.getElementById("btn-sheet-pchart-filter-ok"));
  await flushAsyncTurns(6);
  assert.equal(doc.getElementById("sheet-pchart-filter-dialog").open, false);

  // 6) 페이지 레이아웃 보기 제자리 머리글/바닥글 편집·눈금자
  h.userClick(doc.querySelector('.md-item[data-sheet-act="view-page-layout"]'));
  await flushAsyncTurns(4);
  assert.equal(doc.getElementById("sheet-pl-ruler-h").hidden, false);
  assert.equal(doc.getElementById("sheet-pl-ruler-v").hidden, false);
  assert.equal(doc.getElementById("sheet-pl-header-strip").hidden, false);
  assert.equal(doc.getElementById("sheet-pl-footer-strip").hidden, false);
  assert.ok(doc.getElementById("sheet-pl-ruler-h").children.length >= 21, "horizontal cm ticks rendered");
  const hdrCenter = doc.getElementById("sheet-pl-hdr-center");
  hdrCenter.value = "분기 보고서";
  hdrCenter.dispatchEvent({ type: "change", bubbles: true });
  await flushAsyncTurns(4);
  const ftrRight = doc.getElementById("sheet-pl-ftr-right");
  ftrRight.value = "&P / &N";
  ftrRight.dispatchEvent({ type: "change", bubbles: true });
  await flushAsyncTurns(4);
  const pageState = layout.pageOf(activeSheet);
  assert.equal(pageState.header?.center, "분기 보고서");
  assert.equal(pageState.footer?.right, "&P / &N");
  assert.ok(doc.getElementById("sheet-page-layout-info").textContent.includes("분기 보고서"));
  // Fail-Closed >255 chars rejected
  hdrCenter.value = "가".repeat(300);
  hdrCenter.dispatchEvent({ type: "change", bubbles: true });
  await flushAsyncTurns(4);
  assert.equal(layout.pageOf(activeSheet).header?.center, "분기 보고서", "over-255 header rejected Fail-Closed");
  // Undo reverts footer edit
  h.sandbox.dispatchWindowKeydown({ key: "z", ctrlKey: true });
  await flushAsyncTurns(6);
  assert.equal(layout.pageOf(activeSheet).footer?.right || "", "", "Ctrl+Z reverts inline footer edit");
  h.userClick(doc.querySelector('.md-item[data-sheet-act="view-normal"]'));
  await flushAsyncTurns(4);
  assert.equal(doc.getElementById("sheet-pl-ruler-h").hidden, true);
  assert.equal(doc.getElementById("sheet-pl-header-strip").hidden, true);
});

test("PD-487 review regressions (DOC): mixed textfx preserves colors, XE uses eo-field-code, char style & >16 cycle, multilevel level-error & empty selection", async () => {
  const h = await openDoc("?module=DOC&win=w-pd487-doc-reg");
  const { document: doc, editor, selection } = h;
  const dispatch = (cmd) => h.userClick(doc.querySelector(`.md-item[data-studio-menu-cmd="${cmd}"]`));

  // 1) Standalone text effects on mixed selection must NOT overwrite untouched tfill/toutline/tglow with #000000.
  const pMix = doc.createElement("p");
  pMix.appendChild(doc.createTextNode("가나다라"));
  editor.replaceChildren(pMix);
  const runsApi = h.host.__CONSORSOFFICE_DOC_RUNS__;
  runsApi.applyFormat(editor, { startContainer: pMix.childNodes[0], startOffset: 0, endContainer: pMix.childNodes[0], endOffset: 2 }, {
    tfill: "FF0000", toutline: "00FF00", tglow: "0000FF",
  });
  const restText = [...pMix.childNodes].find((n) => n.nodeType === 3);
  runsApi.applyFormat(editor, { startContainer: restText, startOffset: 0, endContainer: restText, endOffset: restText.textContent.length }, {
    tfill: "112233", toutline: "445566", tglow: "778899",
  });
  const spansBefore = [...pMix.querySelectorAll(".eo-run")];
  assert.equal(spansBefore.length, 2);
  selection.removeAllRanges();
  selection.addRange(rangeOf(spansBefore[0].childNodes[0], 0, spansBefore[1].childNodes[0], spansBefore[1].childNodes[0].textContent.length));
  doc.dispatchEvent({ type: "selectionchange" });
  await flushAsyncTurns(6);

  dispatch("format-text-effects");
  assert.equal(doc.getElementById("doc-textfx-dialog").open, true);
  assert.equal(doc.getElementById("doc-textfx-fill-on").checked, false, "mixed fill starts unchecked");
  assert.notEqual(doc.getElementById("doc-textfx-fill").value.toLowerCase(), "#mixed");
  const shadowCb = doc.getElementById("doc-textfx-shadow");
  shadowCb.checked = true;
  shadowCb.dispatchEvent({ type: "change", bubbles: true });
  h.userClick(doc.getElementById("btn-doc-textfx-ok"));
  assert.equal(doc.getElementById("doc-textfx-dialog").open, false);

  const spansAfter = [...pMix.querySelectorAll(".eo-run")];
  assert.ok(spansAfter.length >= 2, "both runs remain");
  const firstRun = spansAfter.find((el) => el.textContent.includes("가나"));
  const secondRun = spansAfter.find((el) => el.textContent.includes("다라"));
  assert.equal(firstRun.dataset.eoTshadow, "true", "shadow applied to first run");
  assert.equal(secondRun.dataset.eoTshadow, "true", "shadow applied to second run");
  assert.equal(firstRun.dataset.eoTfill, "FF0000", "first run tfill preserved");
  assert.equal(secondRun.dataset.eoTfill, "112233", "second run tfill preserved");
  assert.equal(firstRun.dataset.eoToutline, "00FF00", "first run toutline preserved");
  assert.equal(secondRun.dataset.eoToutline, "445566", "second run toutline preserved");
  assert.equal(firstRun.dataset.eoTglow, "0000FF", "first run tglow preserved");
  assert.equal(secondRun.dataset.eoTglow, "778899", "second run tglow preserved");

  // 1b) Picking a color on mixed fill auto-checks fill-on instead of wiping existing fills to null.
  selection.removeAllRanges();
  selection.addRange(rangeOf(firstRun.childNodes[0], 0, secondRun.childNodes[0], secondRun.childNodes[0].textContent.length));
  doc.dispatchEvent({ type: "selectionchange" });
  await flushAsyncTurns(4);
  dispatch("format-text-effects");
  const fillIn = doc.getElementById("doc-textfx-fill");
  fillIn.value = "#00aa88";
  fillIn.dispatchEvent({ type: "input", bubbles: true });
  assert.equal(doc.getElementById("doc-textfx-fill-on").checked, true, "editing fill color auto-enables fill-on");
  h.userClick(doc.getElementById("btn-doc-textfx-ok"));
  const afterFillPick = [...pMix.querySelectorAll(".eo-run")];
  assert.ok(afterFillPick.every((el) => el.dataset.eoTfill === "00AA88"), "picked fill color applied instead of cleared");

  // 1c) Changing outline color alone preserves mixed toutlinew, and changing outline width alone preserves mixed toutline.
  const pOut = doc.createElement("p");
  pOut.appendChild(doc.createTextNode("가나다라"));
  editor.replaceChildren(pOut);
  runsApi.applyFormat(editor, { startContainer: pOut.childNodes[0], startOffset: 0, endContainer: pOut.childNodes[0], endOffset: 2 }, {
    toutline: "00FF00", toutlinew: 4,
  });
  const restOut = [...pOut.childNodes].find((n) => n.nodeType === 3);
  runsApi.applyFormat(editor, { startContainer: restOut, startOffset: 0, endContainer: restOut, endOffset: restOut.textContent.length }, {
    toutline: "00FF00", toutlinew: 12,
  });
  const outSpans = [...pOut.querySelectorAll(".eo-run")];
  selection.removeAllRanges();
  selection.addRange(rangeOf(outSpans[0].childNodes[0], 0, outSpans[1].childNodes[0], outSpans[1].childNodes[0].textContent.length));
  doc.dispatchEvent({ type: "selectionchange" });
  await flushAsyncTurns(4);
  dispatch("format-text-effects");
  const outColorIn = doc.getElementById("doc-textfx-outline");
  outColorIn.value = "#aa00ff";
  outColorIn.dispatchEvent({ type: "input", bubbles: true });
  h.userClick(doc.getElementById("btn-doc-textfx-ok"));
  const outAfterColor = [...pOut.querySelectorAll(".eo-run")];
  assert.equal(outAfterColor.length, 2, "runs stay split because mixed outline widths are preserved");
  assert.equal(outAfterColor[0].dataset.eoToutline, "AA00FF");
  assert.equal(outAfterColor[1].dataset.eoToutline, "AA00FF");
  assert.equal(outAfterColor[0].dataset.eoToutlinew, "4", "first run toutlinew preserved");
  assert.equal(outAfterColor[1].dataset.eoToutlinew, "12", "second run toutlinew preserved");

  // 1d) font-dialog -> textfx-dialog -> shadow only preserves mixed tfill/toutline/tglow.
  const pFont = doc.createElement("p");
  pFont.appendChild(doc.createTextNode("가나다라"));
  editor.replaceChildren(pFont);
  runsApi.applyFormat(editor, { startContainer: pFont.childNodes[0], startOffset: 0, endContainer: pFont.childNodes[0], endOffset: 2 }, {
    tfill: "FF0000", toutline: "00FF00", tglow: "0000FF",
  });
  const restFont = [...pFont.childNodes].find((n) => n.nodeType === 3);
  runsApi.applyFormat(editor, { startContainer: restFont, startOffset: 0, endContainer: restFont, endOffset: restFont.textContent.length }, {
    tfill: "112233", toutline: "445566", tglow: "778899",
  });
  const fontSpans = [...pFont.querySelectorAll(".eo-run")];
  selection.removeAllRanges();
  selection.addRange(rangeOf(fontSpans[0].childNodes[0], 0, fontSpans[1].childNodes[0], fontSpans[1].childNodes[0].textContent.length));
  doc.dispatchEvent({ type: "selectionchange" });
  await flushAsyncTurns(4);
  dispatch("font-dialog");
  h.userClick(doc.getElementById("btn-doc-font-effects"));
  const sh2 = doc.getElementById("doc-textfx-shadow");
  sh2.checked = true;
  sh2.dispatchEvent({ type: "change", bubbles: true });
  h.userClick(doc.getElementById("btn-doc-textfx-ok"));
  h.userClick(doc.getElementById("btn-doc-font-apply"));
  const fontAfter = [...pFont.querySelectorAll(".eo-run")];
  assert.equal(fontAfter.length, 2);
  assert.equal(fontAfter[0].dataset.eoTshadow, "true");
  assert.equal(fontAfter[1].dataset.eoTshadow, "true");
  assert.equal(fontAfter[0].dataset.eoTfill, "FF0000");
  assert.equal(fontAfter[1].dataset.eoTfill, "112233");
  assert.equal(fontAfter[0].dataset.eoToutline, "00FF00");
  assert.equal(fontAfter[1].dataset.eoToutline, "445566");
  assert.equal(fontAfter[0].dataset.eoTglow, "0000FF");
  assert.equal(fontAfter[1].dataset.eoTglow, "778899");

  // 2) XE markAllOccurrences must use class "eo-field-code" (matching doc-word-model.js FIELD_CLASS).
  const pXe = doc.createElement("p");
  pXe.appendChild(doc.createTextNode("색인어 본문 색인어"));
  editor.replaceChildren(pXe);
  selectText(selection, doc, pXe);
  dispatch("index-mark");
  doc.getElementById("doc-xe-main").value = "색인어";
  h.userClick(doc.getElementById("btn-doc-xe-mark-all"));
  const xeSpans = [...editor.querySelectorAll('[data-eo-field-code^="XE"]')];
  assert.equal(xeSpans.length, 2);
  for (const sp of xeSpans) {
    assert.equal(sp.className, "eo-field-code", "XE mark span uses eo-field-code");
  }

  // 3) doc-styles.js: character style checks applyPatch result, and basedOn cycle check catches chains > 16.
  const metaApi = h.host.__CONSORSOFFICE_SAVE_DOC_META__;
  const chainStyles = [{ name: "문자강조", styleType: "character", bold: true }];
  for (let i = 0; i < 18; i += 1) {
    chainStyles.push({ name: `S${i}`, ...(i > 0 ? { basedOn: `S${i - 1}` } : {}) });
  }
  const stSettings = metaApi.readWordMeta(editor.dataset.eoWordMeta);
  stSettings.styles = chainStyles;
  editor.dataset.eoWordMeta = metaApi.packWordMeta(stSettings);

  // Character style with no selection must return false and NOT report applied.
  selection.removeAllRanges();
  doc.dispatchEvent({ type: "selectionchange" });
  const stylesApi = h.host.__CONSORSOFFICE_DOC_STYLES__;
  const charRes = stylesApi.apply(
    { document: doc, editor, runs: { applyPatch: () => ({ mode: "none", changed: false }) } },
    "문자강조",
    [],
  );
  assert.equal(charRes, false, "character style returns false when applyPatch made no change and is not pending");
  const pendingRes = stylesApi.apply(
    { document: doc, editor, runs: { applyPatch: () => ({ mode: "pending", changed: false }) } },
    "문자강조",
    [],
  );
  assert.equal(pendingRes, true, "character style returns true when applyPatch enters pending mode");

  // Long cycle (> MAX_STYLE_CHAIN = 16): editing S0 to basedOn S17 forms an 18-node cycle and must be rejected.
  selectText(selection, doc, pXe);
  dispatch("format-styles");
  doc.getElementById("doc-styles-list").value = "S0";
  h.userClick(doc.getElementById("btn-doc-styles-edit"));
  doc.getElementById("doc-st-based-on").value = "S17";
  h.userClick(doc.getElementById("btn-doc-st-ok"));
  assert.equal(doc.getElementById("doc-style-edit-dialog").open, true, "18-node cycle rejected Fail-Closed");
  assert.ok(doc.getElementById("doc-st-status").textContent.includes("순환"));
  doc.getElementById("doc-style-edit-dialog").close();
  doc.getElementById("doc-styles-dialog").close();

  // 4) doc-multilevel-list.js: level change preserves invalid input on error & empty selection blocks apply.
  delete editor.dataset.eoWordMeta;
  selectText(selection, doc, pXe);
  dispatch("para-multilevel-list");
  const startIn = doc.getElementById("doc-ml-start");
  const levelSel = doc.getElementById("doc-ml-level");
  startIn.value = "0";
  levelSel.value = "2";
  levelSel.dispatchEvent({ type: "change", bubbles: true });
  assert.equal(levelSel.value, "1", "level stays at 1 when commitLevelFields errors");
  assert.equal(startIn.value, "0", "invalid input is not overwritten on failed level switch");
  assert.ok(doc.getElementById("doc-ml-status").textContent.includes("시작 번호"));
  doc.getElementById("doc-multilevel-dialog").close();

  // Empty selection (blocks.length === 0) must not save metadata or report success.
  const emptyRes = h.host.__CONSORSOFFICE_DOC_MULTILEVEL__.applyMultilevelToEditor(
    { document: doc, editor, runs: { currentRange: () => null, withUndo: (fn) => fn() } },
    { preset: "legal", levels: h.host.__CONSORSOFFICE_DOC_MULTILEVEL__.buildPresetLevels("legal") },
  );
  assert.equal(emptyRes.ok, false, "empty selection rejected Fail-Closed");
  assert.equal(metaApi.readWordMeta(editor.dataset.eoWordMeta).multilevelList, undefined, "no metadata saved when blocks is empty");
});

test("PD-487 review regressions (SHEET): custom table style gallery, pivot chart field bar order, sparse full-col/blank/truncated/protected pivot filter", async () => {
  const h = await openSheet("?module=SHEET&win=w-pd487-sheet-reg");
  const doc = h.document;
  const activeSheet = doc.querySelector("#sheet-tabs .sheet-tab.active")?.dataset?.sheet || "Sheet1";
  const layout = h.host.__CONSORSOFFICE_SHEET_LAYOUT__;
  const styleApi = h.host.__CONSORSOFFICE_SHEET_TABLE_STYLE__;

  // 1) Custom table styles appear in openTableFormatGallery and pass styleDef on create & apply.
  const goldDef = { header: { fill: "FFD700", color: "000000", bold: true }, stripe1: { fill: "FFF8DC" } };
  const mintDef = { header: { fill: "2E8B57", color: "FFFFFF", bold: true } };
  styleApi.putCustomStyle("CustomGold", goldDef);
  styleApi.putCustomStyle("CustomMint", mintDef);
  const a1 = doc.querySelector('#pane-sheet td[data-cell="A1"]');
  a1.focus();
  await flushAsyncTurns(2);
  h.userClick(doc.querySelector('.md-item[data-sheet-act="table-format-gallery"]'));
  await flushAsyncTurns(4);
  const goldSwatch = doc.querySelector('#sheet-tformat-grid .sheet-table-swatch[data-table-style="CustomGold"]');
  assert.ok(goldSwatch, "custom style swatch rendered in table format gallery");
  h.userClick(goldSwatch);
  await flushAsyncTurns(4);
  assert.equal(doc.getElementById("sheet-table-dialog").open, true);
  doc.getElementById("sheet-table-range").value = "$A$1:$B$3";
  doc.getElementById("sheet-table-header").checked = true;
  h.userClick(doc.getElementById("btn-sheet-table-ok"));
  await flushAsyncTurns(20);
  const createdTable = layout.tablesOf(activeSheet)[0];
  assert.equal(createdTable?.style, "CustomGold", `status=${doc.getElementById("sheet-table-status").textContent}`);
  assert.equal(createdTable?.styleDef?.header?.fill, "FFD700", "custom styleDef preserved on table create");

  // Applying another custom style to existing table passes styleDef too.
  h.userClick(doc.querySelector('.md-item[data-sheet-act="table-format-gallery"]'));
  await flushAsyncTurns(4);
  const mintSwatch = doc.querySelector('#sheet-tformat-grid .sheet-table-swatch[data-table-style="CustomMint"]');
  assert.ok(mintSwatch);
  h.userClick(mintSwatch);
  await flushAsyncTurns(8);
  const updatedTable = layout.tablesOf(activeSheet)[0];
  assert.equal(updatedTable?.style, "CustomMint");
  assert.equal(updatedTable?.styleDef?.header?.fill, "2E8B57", "custom styleDef preserved on setStyle");

  // 2) Pivot chart card renders .sheet-pchart-field-bar AFTER .sheet-chart-head.
  const store = h.host.__CONSORSOFFICE_SHEET_STORE__ || null;
  const setCell = (ref, val) => {
    const td = doc.querySelector(`#pane-sheet td[data-cell="${ref}"]`);
    if (td) {
      td.textContent = val;
      td.dispatchEvent({ type: "input", bubbles: true });
      td.dispatchEvent({ type: "blur", bubbles: true });
    }
  };
  setCell("A1", "부서");
  setCell("B1", "매출");
  setCell("A2", "__BLANK__");
  setCell("B2", "100");
  setCell("A3", "");
  setCell("B3", "200");
  await flushAsyncTurns(6);
  layout.setPivots(activeSheet, [
    {
      name: "PivotFull",
      cacheId: 2,
      sourceSheet: activeSheet,
      sourceRange: "A1:B1048576",
      hasHeader: true,
      location: "D1:E4",
      fieldNames: ["부서", "매출"],
      rowFields: [0],
      colFields: [],
      filterFields: [],
      valueFields: [{ col: 1, agg: "sum", label: "합계: 매출" }],
      filters: [],
      slicers: [],
    },
  ]);
  layout.setCharts(activeSheet, [
    {
      id: "chart-pivot-1",
      chartType: "column",
      title: "피벗 차트",
      dataRange: `${activeSheet}!$D$1:$E$3`,
      pivotSource: "PivotFull",
      anchor: { col: 1, row: 5, width: 320, height: 220 },
    },
  ]);
  await flushAsyncTurns(8);
  const chartCard = doc.querySelector('#sheet-chart-layer .sheet-chart-card[data-chart-id="chart-pivot-1"]');
  assert.ok(chartCard, "pivot chart card rendered in chart layer");
  const cardChildren = [...chartCard.children];
  const headIdx = cardChildren.findIndex((c) => c.className.includes("sheet-chart-head"));
  const barIdx = cardChildren.findIndex((c) => c.className.includes("sheet-pchart-field-bar"));
  const bodyIdx = cardChildren.findIndex((c) => c.className.includes("sheet-chart-body"));
  assert.ok(headIdx >= 0 && barIdx >= 0 && bodyIdx >= 0, `expected head/bar/body in card, got ${headIdx}/${barIdx}/${bodyIdx}`);
  assert.ok(headIdx < barIdx && barIdx < bodyIdx, `expected head(${headIdx}) < bar(${barIdx}) < body(${bodyIdx})`);

  // 3) Full-column sourceRange (A1:B1048576) + literal "__BLANK__" separated from actual blank cell.
  const pchartApi = h.host.__CONSORSOFFICE_SHEET_PIVOT_CHART__;
  const pivotApi = h.host.__CONSORSOFFICE_SHEET_PIVOT__;
  const applied = [];
  const origApply = pivotApi.applySlicerFilter;
  pivotApi.applySlicerFilter = async (s, p, col, criteria) => {
    applied.push({ s, p, col, criteria });
    return true;
  };
  try {
    assert.equal(pchartApi.openFieldFilterDialog(activeSheet, "PivotFull", 0), true);
    const literalCb = doc.querySelector('#sheet-pchart-filter-list input[data-pchart-filter-val="__BLANK__"]');
    const blankCb = doc.querySelector('#sheet-pchart-filter-list input[data-pchart-blank="1"]');
    assert.ok(literalCb, 'literal "__BLANK__" value has its own checkbox');
    assert.ok(blankCb, "blank cell uses separate data-pchart-blank checkbox");
    blankCb.checked = false;
    h.userClick(doc.getElementById("btn-sheet-pchart-filter-ok"));
    await flushAsyncTurns(4);
    assert.deepEqual(applied.at(-1)?.criteria, { values: ["__BLANK__"], blank: false });

    // 4) Full-column deterministic scan count (Proxy) & truncated (>1000 unique values) must NOT clear filter to null.
    const sparseRaw = {
      A1: { value: "키" },
      B1: { value: "값" },
      A2: { value: "alpha" },
      B2: { value: "1" },
      B3: { value: "2" },
    };
    let getCount = 0;
    const trackedSparse = new Proxy(sparseRaw, {
      get(target, prop, recv) {
        if (typeof prop === "string") getCount += 1;
        return Reflect.get(target, prop, recv);
      },
    });
    const bigRaw = { A1: { value: "키" }, B1: { value: "값" } };
    for (let i = 1; i <= 1005; i += 1) {
      bigRaw[`A${i + 1}`] = { value: `K${i}` };
      bigRaw[`B${i + 1}`] = { value: String(i) };
    }
    const gapRaw = {
      A1: { value: "키" },
      B1: { value: "값" },
      A2: { value: "alpha" },
      B2: { value: "1" },
      A4: { value: "beta" },
      B4: { value: "2" },
    };
    const isoStore = { SparseSrc: trackedSparse, BigSrc: bigRaw, GapSrc: gapRaw };
    layout.setPivots("GapSrc", [
      {
        name: "PivotGap",
        cacheId: 5,
        sourceSheet: "GapSrc",
        sourceRange: "A1:B1048576",
        hasHeader: true,
        location: "D1:E4",
        fieldNames: ["키", "값"],
        rowFields: [0],
        colFields: [],
        filterFields: [],
        valueFields: [{ col: 1, agg: "sum", label: "합계: 값" }],
        filters: [],
        slicers: [],
      },
    ]);
    layout.setPivots("SparseSrc", [
      {
        name: "PivotSparse",
        cacheId: 3,
        sourceSheet: "SparseSrc",
        sourceRange: "A1:B1048576",
        hasHeader: true,
        location: "D1:E4",
        fieldNames: ["키", "값"],
        rowFields: [0],
        colFields: [],
        filterFields: [],
        valueFields: [{ col: 1, agg: "sum", label: "합계: 값" }],
        filters: [],
        slicers: [],
      },
    ]);
    layout.setPivots("BigSrc", [
      {
        name: "PivotBig",
        cacheId: 4,
        sourceSheet: "BigSrc",
        sourceRange: "A1:B1006",
        hasHeader: true,
        location: "D1:E4",
        fieldNames: ["키", "값"],
        rowFields: [0],
        colFields: [],
        filterFields: [],
        valueFields: [{ col: 1, agg: "sum", label: "합계: 값" }],
        filters: [],
        slicers: [],
      },
    ]);
    const kit = h.host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(doc);
    const isoPchart = h.host.__CONSORSOFFICE_CREATE_SHEET_PIVOT_CHART_UI__({
      document: doc,
      grid: { layoutChanged: () => {} },
      sheetDataStore: isoStore,
      getActiveSheetName: () => activeSheet,
      commitIfEditing: () => {},
      focusAnchor: () => {},
      snapshotDomSheetCells: () => {},
      enqueueWorkspaceHistoryOp: (fn) => fn(),
      drainInFlightSheetWork: async () => {},
      sheetHistory: { begin: () => ({}), commit: () => {} },
      kit,
      say: (txt) => {
        const fb = doc.getElementById("status-command-feedback");
        if (fb) fb.textContent = txt;
      },
    });
    assert.equal(isoPchart.openFieldFilterDialog("SparseSrc", "PivotSparse", 0), true);
    assert.ok(getCount < 50, `full-column range must not scan 1M rows (got ${getCount} reads)`);
    assert.ok(doc.querySelector('#sheet-pchart-filter-list input[data-pchart-blank="1"]'), "sparse blank detected");
    doc.getElementById("sheet-pchart-filter-dialog").close();

    // Completely empty gap row (row 3) between data rows must NOT create a bogus blank item.
    assert.equal(isoPchart.openFieldFilterDialog("GapSrc", "PivotGap", 0), true);
    assert.equal(doc.querySelector('#sheet-pchart-filter-list input[data-pchart-blank="1"]'), null, "empty gap row does not trigger spurious blank item");
    assert.equal(doc.querySelectorAll("#sheet-pchart-filter-list input[data-pchart-filter-val]").length, 2);
    doc.getElementById("sheet-pchart-filter-dialog").close();

    // Truncated (>1000 unique values): all 1000 displayed items checked must produce explicit criteria (not null).
    applied.length = 0;
    assert.equal(isoPchart.openFieldFilterDialog("BigSrc", "PivotBig", 0), true);
    assert.ok(doc.getElementById("sheet-pchart-filter-status").textContent.includes("1000"));
    assert.equal(doc.querySelectorAll("#sheet-pchart-filter-list input[data-pchart-filter-val]").length, 1000);
    h.userClick(doc.getElementById("btn-sheet-pchart-filter-ok"));
    await flushAsyncTurns(4);
    assert.ok(applied.length >= 1, "applySlicerFilter invoked");
    assert.notEqual(applied.at(-1).criteria, null, "truncated all-checked must NOT clear filter to null");
    assert.equal(applied.at(-1).criteria.values.length, 1000);

    // 5) Protected sheet shows filter-specific warning (not insert warning).
    const protect = h.host.__CONSORSOFFICE_SHEET_PROTECT__;
    const origIsOn = protect.isOn;
    protect.isOn = () => true;
    try {
      assert.equal(pchartApi.openFieldFilterDialog(activeSheet, "PivotFull", 0), false);
      const msg = doc.getElementById("status-command-feedback").textContent;
      assert.ok(msg.includes("필터"), `expected filter warning on protected sheet, got: ${msg}`);
      assert.ok(!msg.includes("삽입"), `must not say 삽입 on filter block, got: ${msg}`);
    } finally {
      protect.isOn = origIsOn;
    }
  } finally {
    pivotApi.applySlicerFilter = origApply;
  }
});
