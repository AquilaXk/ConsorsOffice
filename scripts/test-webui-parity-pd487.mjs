import test from "node:test";
import assert from "node:assert/strict";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule } from "./test-support/modules.mjs";
import { createSelection, rangeOf } from "./test-support/doc-run-harness.mjs";

async function openDoc(search = "?module=DOC&win=w-pd487-doc") {
  const selection = createSelection();
  const h = await createWorkspaceHarness({ selection, search });
  await flushAsyncTurns(8);
  h.document.defaultView.__EASYOFFICE_ACTIVATE_MODULE__("DOC");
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

  const compare = dh.host.__EASYOFFICE_DOC_COMPARE__;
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
  const meta1 = h.host.__EASYOFFICE_SAVE_DOC_META__.readWordMeta(editor.dataset.eoWordMeta);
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

  const savedStyles = h.host.__EASYOFFICE_DOC_STYLES__.stylesOf(editor);
  const childDef = savedStyles.find((s) => s.name === "자식강조");
  const resolved = h.host.__EASYOFFICE_DOC_STYLES__.resolveStyleDef(savedStyles, childDef);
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
  assert.equal(typeof h.host.__EASYOFFICE_SHEET_PASTE_UI__?.pasteQuick, "function");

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
  const lookOps = h.host.__EASYOFFICE_SHEET_LOOK_OPS__;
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
  const layout = h.host.__EASYOFFICE_SHEET_LAYOUT__;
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
  const pchartApi = h.host.__EASYOFFICE_SHEET_PIVOT_CHART__;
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
