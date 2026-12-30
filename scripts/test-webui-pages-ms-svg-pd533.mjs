import test from "node:test";
import assert from "node:assert/strict";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { createRunHarness, rangeOf, p } from "./test-support/doc-run-harness.mjs";

const openPages = async (content = [p("첫 문단 본문"), p("둘째 문단 본문")]) => {
  const h = await createRunHarness(content);
  h.editor.dataset.eoDocFlavor = "pages";
  h.document.defaultView.__CONSORSOFFICE_ACTIVATE_MODULE__("DOC");
  await flushAsyncTurns(10);
  return h;
};

const changeVal = (el, val) => {
  el.value = String(val);
  el.dispatchEvent({ type: "change", target: el, bubbles: true });
};

const changeChecked = (el, checked) => {
  el.checked = checked;
  el.dispatchEvent({ type: "change", target: el, bubbles: true });
};

test("Pages ribbon renders 10 reference-style tabs, valid targets/icons, quick access and backstage (PD-533, PD-1097)", async () => {
  const h = await openPages();
  const doc = h.document;
  const byId = (id) => doc.getElementById(id);

  assert.equal(byId("app").dataset.eoRibbonChrome, "true");
  assert.equal(byId("eo-titlebar-file-icon").dataset.icon, "file-pages");
  assert.equal(doc.querySelector('#eo-titlebar [data-eo-quick="redo"]')?.getAttribute("aria-label"), "다시 실행");
  assert.equal(doc.querySelector('#eo-titlebar [data-eo-quick="print"]')?.getAttribute("aria-label"), "인쇄");

  const tabs = [...doc.querySelectorAll("#eo-ribbon-tabs .eo-ribbon-tab")].map((b) => b.dataset.ribbonTab);
  assert.deepEqual(tabs, ["file", "home", "insert", "design", "layout", "reference", "review", "view", "pen", "ai"]);

  const iconsApi = h.host.__CONSORSOFFICE_ICONS__;
  const groupsByTab = h.host.__CONSORSOFFICE_PAGES_COMMANDS__.PAGES_TAB_GROUPS;
  const commands = h.host.__CONSORSOFFICE_COMMAND_REGISTRY__;
  for (const tabKey of ["insert", "design", "layout", "reference", "review", "view", "pen", "ai"]) {
    h.userClick(doc.querySelector(`.eo-ribbon-tab[data-ribbon-tab="${tabKey}"]`));
    await flushAsyncTurns(4);
    assert.equal(byId("app").dataset.eoRibbonTab, tabKey);
    const groups = groupsByTab[tabKey] || [];
    assert.ok(groups.length > 0, `${tabKey} tab has groups`);
    for (const group of groups) {
      const flatItems = group.items.flatMap((entry) => (Array.isArray(entry.stack) ? entry.stack : [entry]));
      for (const item of flatItems) {
        assert.ok(iconsApi.ICONS[item.icon], `icon ${item.icon} exists in ICONS (${tabKey})`);
        if (item.target.startsWith("command:")) {
          const cmdId = item.target.slice("command:".length);
          assert.ok(commands?.has?.(cmdId) || cmdId.startsWith("doc."), `command target ${cmdId} valid`);
        } else if (!item.target.startsWith("eo-action:")) {
          assert.ok(doc.querySelector(item.target), `DOM target ${item.target} exists (${tabKey}:${item.label})`);
        }
      }
    }
  }

  // View tab renders 단락 기호 checkbox matching DOC (no duplicate big ribbon button)
  h.userClick(doc.querySelector('.eo-ribbon-tab[data-ribbon-tab="view"]'));
  await flushAsyncTurns(4);
  const viewButtons = [...doc.querySelectorAll("#eo-ribbon-tab-body .eo-ribbon-btn")].map((b) =>
    (b.textContent || "").replace(/\s+/g, " ").trim()
  );
  assert.equal(viewButtons.includes("단락 표시"), false, "no duplicate 단락 표시 ribbon button");
  const paraCheck = doc.querySelector('#eo-ribbon-tab-body input[data-eo-ribbon-setting="doc-para-marks"]');
  assert.ok(paraCheck, "Pages View tab renders 단락 기호 checkbox");
  assert.equal(paraCheck.getAttribute("aria-label"), "단락 기호");
  changeChecked(paraCheck, false);
  await flushAsyncTurns(4);
  assert.equal(h.editor.dataset.showParaMarks, "false");
  changeChecked(paraCheck, true);
  await flushAsyncTurns(4);
  assert.equal(h.editor.dataset.showParaMarks, "true");

  // File backstage uses Pages filter, template chooser entry, and 인쇄 wording
  h.userClick(doc.querySelector('.eo-ribbon-tab[data-ribbon-tab="file"]'));
  await flushAsyncTurns(4);
  assert.equal(byId("eo-file-backstage").hidden, false);
  assert.equal(doc.querySelector('[data-backstage-action="print"]')?.textContent, "인쇄");
  h.userClick(doc.querySelector('[data-backstage-action="new"]'));
  await flushAsyncTurns(3);
  assert.ok(byId("eo-backstage-content").textContent.includes("템플릿 선택 화면"), "Pages backstage shows template chooser");
  h.userClick(doc.querySelector('[data-backstage-action="print"]'));
  await flushAsyncTurns(3);
  assert.equal(byId("eo-backstage-title").textContent, "인쇄");
  h.userClick(doc.querySelector('.eo-ribbon-tab[data-ribbon-tab="home"]'));
  await flushAsyncTurns(4);

  // Symbols icon uses filled Omega path while preserving the 3-segment array contract
  const symSvg = iconsApi.createIcon(doc, "symbols");
  assert.equal(symSvg.children.length, 1, "symbols renders single crisp filled Omega path");
  assert.ok(iconsApi.ICONS.symbols.length >= 3, "ICONS.symbols preserves 3-segment array contract");
});

test("Pages Document & Section sub-tabs wire facing pages, hyphenation, notes, header/footer flags, and page start", async () => {
  const h = await openPages();
  const doc = h.document;
  const byId = (id) => doc.getElementById(id);

  // Switch to Document sidebar via mode switch bar
  h.userClick(byId("btn-pages-mode-document"));
  await flushAsyncTurns(4);
  assert.equal(byId("pages-inspector").hidden, false);
  assert.equal(byId("pages-inspector").dataset.pagesSidebar, "document");
  assert.equal(byId("pages-document-sidebar").hidden, false);

  // Facing pages -> binding = 1 in data-eo-page while preserving existing gutter
  const core = h.host.__CONSORSOFFICE_DOC_PAGE_SETUP_CORE__;
  const baseWithGutter = { width: 11906, height: 16838, top: 1134, bottom: 1134, left: 1134, right: 1134, header: 709, footer: 850, gutter: 284, binding: 0 };
  core.applyToEditor(h.editor, baseWithGutter);
  changeChecked(byId("pages-doc-facing-pages"), true);
  await flushAsyncTurns(4);
  const setup = core.parse(h.editor.dataset.eoPage);
  assert.equal(setup.binding, 1, "facing pages writes duplex binding = 1");
  assert.equal(setup.gutter, 284, "facing pages preserves existing gutter instead of zeroing it");

  // Hyphenation -> eoWordMeta.hyphenation.auto + data-eo-hyphenation="auto"
  changeChecked(byId("pages-doc-hyphenation"), true);
  await flushAsyncTurns(4);
  const metaApi = h.host.__CONSORSOFFICE_SAVE_DOC_META__;
  assert.equal(h.editor.dataset.eoHyphenation, "auto");
  assert.equal(metaApi.readWordMeta(h.editor.dataset.eoWordMeta).hyphenation?.auto, true);

  // Notes config -> bounded in eoWordMeta.pagesNotes (matching index.html options) and serialized in wordMetaPayload/wordMetaOfOpen
  changeVal(byId("pages-doc-note-kind"), "section-endnote");
  changeVal(byId("pages-doc-note-format"), "roman");
  changeVal(byId("pages-doc-note-numbering"), "section");
  await flushAsyncTurns(4);
  assert.deepEqual(metaApi.readWordMeta(h.editor.dataset.eoWordMeta).pagesNotes, {
    kind: "section-endnote",
    format: "roman",
    numbering: "section",
  });
  // Hostile pagesNotes / pageStart values are stripped fail-closed
  assert.deepEqual(metaApi.readWordMeta(JSON.stringify({ pagesNotes: { kind: "evil", format: "lowerRoman" }, pageStart: 99999 })), {});

  // Section sub-tab: diff-first, even-odd, page start
  h.userClick(byId("btn-pages-doc-tab-sec"));
  await flushAsyncTurns(3);
  assert.equal(byId("pages-doc-sub-sec").hidden, false);
  assert.equal(byId("pages-doc-sub-doc").hidden, true);

  changeChecked(byId("pages-doc-sec-diff-first"), true);
  changeChecked(byId("pages-doc-sec-even-odd"), true);
  changeVal(byId("pages-doc-sec-page-start"), "5");
  await flushAsyncTurns(4);
  assert.equal(h.editor.dataset.eoFirstPage, "true");
  assert.equal(h.editor.dataset.eoEvenOdd, "true");
  assert.equal(metaApi.readWordMeta(h.editor.dataset.eoWordMeta).pageStart, 5);
  const saveMeta = metaApi.wordMetaPayload(h.editor.dataset.eoWordMeta);
  assert.deepEqual(saveMeta.pagesNotes, { kind: "section-endnote", format: "roman", numbering: "section" });
  assert.equal(saveMeta.pageStart, 5);
  const reopenedMeta = metaApi.wordMetaOfOpen({ pagesNotes: saveMeta.pagesNotes, pageStart: saveMeta.pageStart }, "sample.pages");
  assert.deepEqual(metaApi.readWordMeta(reopenedMeta), {
    pagesNotes: { kind: "section-endnote", format: "roman", numbering: "section" },
    pageStart: 5,
  });
  h.editor.dataset.eoWordMeta = reopenedMeta;
  h.host.__CONSORSOFFICE_PAGES_UI__.syncInspectorValues();
  assert.equal(byId("pages-doc-note-kind").value, "section-endnote");
  assert.equal(byId("pages-doc-note-format").value, "roman");
  assert.equal(byId("pages-doc-note-numbering").value, "section");
  assert.equal(byId("pages-doc-sec-page-start").value, "5");
  const frame = h.host.__CONSORSOFFICE_SAVE_PAYLOAD__.collectPageFrame(h.editor);
  assert.equal(frame.firstPageDifferent, true);
  assert.equal(frame.evenOddDifferent, true);
  const pf = h.host.__CONSORSOFFICE_CREATE_DOC_PAGE_FRAME__?.({ document: doc, env: h.host, getActiveModule: () => "DOC" });
  if (pf) {
    pf.attach(h.editor, null);
    const ftr = doc.createElement("section");
    ftr.className = "eo-page-frame";
    ftr.dataset.eoHf = "firstFooter";
    const fp = doc.createElement("p");
    const fld = doc.createElement("span");
    fld.className = "eo-page-field";
    fld.dataset.eoField = "page";
    fp.appendChild(fld);
    ftr.appendChild(fp);
    h.editor.appendChild(ftr);
    const printed = pf.printCopy("footer", 1, 3);
    assert.equal(printed?.textContent?.trim(), "5", "pageStart=5 offsets printed page number 1 to 5");
    // Ensure page layer counter-reset reacts to Undo / applyDocLayoutStyle restoration of eoWordMeta
    let layer = h.editor.querySelector(":scope > footer.doc-page-layer");
    if (!layer) {
      layer = doc.createElement("footer");
      layer.className = "doc-page-layer";
      layer.appendChild(doc.createElement("div"));
      h.editor.appendChild(layer);
    }
    pf.sync();
    assert.match(layer.style.getPropertyValue("counter-reset"), /eo-page 4\b/);
    // Resetting all three pagesNotes dropdowns back to defaults clears pagesNotes from eoWordMeta
    h.userClick(byId("btn-pages-doc-tab-doc"));
    await flushAsyncTurns(3);
    changeVal(byId("pages-doc-note-kind"), "footnote");
    changeVal(byId("pages-doc-note-format"), "decimal");
    changeVal(byId("pages-doc-note-numbering"), "continuous");
    await flushAsyncTurns(4);
    assert.equal(metaApi.readWordMeta(h.editor.dataset.eoWordMeta).pagesNotes, undefined, "resetting pagesNotes to defaults clears stale metadata");
    // Clearing pageStart to 0 syncs page-frame counter-reset back to eo-page 0
    h.userClick(byId("btn-pages-doc-tab-sec"));
    await flushAsyncTurns(3);
    changeVal(byId("pages-doc-sec-page-start"), "0");
    await flushAsyncTurns(4);
    assert.equal(metaApi.readWordMeta(h.editor.dataset.eoWordMeta).pageStart, undefined);
    assert.match(layer.style.getPropertyValue("counter-reset"), /eo-page 0\b/);
    // Edit-restricted document blocks Document/Section sidebar changes and reverts inputs
    h.host.__CONSORSOFFICE_DOC_REVIEW_PANE__?.applyProtectionToEditor?.(doc, h.editor, { edit: "readOnly", enforcement: true });
    changeVal(byId("pages-doc-sec-page-start"), "9");
    changeChecked(byId("pages-doc-sec-diff-first"), false);
    await flushAsyncTurns(4);
    assert.equal(metaApi.readWordMeta(h.editor.dataset.eoWordMeta).pageStart, undefined, "readOnly protection blocks pageStart edit");
    assert.equal(byId("pages-doc-sec-page-start").value, "0", "blocked pageStart input reverts to 0");
    assert.equal(h.editor.dataset.eoFirstPage, "true", "readOnly protection blocks diff-first toggle");
    h.host.__CONSORSOFFICE_DOC_REVIEW_PANE__?.applyProtectionToEditor?.(doc, h.editor, null);
  }
});

test("Pages Format sidebar style update propagates formatting and object tabs edit image/shape/table/chart properties", async () => {
  const h = await openPages([p("첫 문단"), p("둘째 문단")]);
  const doc = h.document;
  const byId = (id) => doc.getElementById(id);

  // Format first paragraph centered + bold, then click 업데이트 to propagate to second paragraph
  const firstP = h.editor.querySelectorAll("p")[0];
  const secondP = h.editor.querySelectorAll("p")[1];
  const r = rangeOf(firstP.firstChild, 0, firstP.firstChild, firstP.textContent.length);
  h.selection.addRange(r);
  doc.dispatchEvent({ type: "selectionchange" });
  await flushAsyncTurns(4);
  firstP.style.textAlign = "center";
  h.userClick(doc.querySelector('[data-pages-style-btn="bold"]'));
  await flushAsyncTurns(4);
  h.userClick(byId("btn-pages-insp-style-update"));
  await flushAsyncTurns(4);
  assert.equal(secondP.style.textAlign, "center", "style update propagates alignment to matching paragraphs");
  assert.ok(secondP.querySelector("strong") || secondP.innerHTML.includes("font-weight"), "style update propagates bold");

  // Column separator checkbox in 레이아웃 tab
  h.userClick(byId("btn-pages-tab-layout"));
  await flushAsyncTurns(3);
  changeVal(byId("pages-insp-cols"), "2");
  changeChecked(byId("pages-insp-col-sep"), true);
  await flushAsyncTurns(4);
  assert.equal(h.host.__CONSORSOFFICE_DOC_WORD_COLUMNS__.columnsOf(h.editor).sep, true);

  // Image object tab adjustments + reset
  const img = doc.createElement("img");
  img.className = "doc-inline-image";
  img.setAttribute("src", "data:image/png;base64,iVBORw0KGgo=");
  h.editor.appendChild(img);
  img.dispatchEvent({ type: "click", target: img, bubbles: true });
  await flushAsyncTurns(4);
  changeVal(byId("pages-obj-img-opacity"), "80");
  changeVal(byId("pages-obj-img-brightness"), "120");
  changeChecked(byId("pages-obj-img-shadow"), true);
  await flushAsyncTurns(3);
  assert.equal(img.dataset.eoOpacity, "80");
  assert.equal(img.dataset.eoImgBrightness, "120");
  assert.equal(img.dataset.eoImgShadow, "1");
  h.userClick(byId("btn-pages-obj-img-reset"));
  await flushAsyncTurns(3);
  assert.equal(img.dataset.eoOpacity, "100");
  assert.equal(img.dataset.eoImgShadow, "0");

  // Shape object tab: opacity & rotate
  const shape = doc.createElement("figure");
  shape.className = "eo-doc-shape";
  h.editor.appendChild(shape);
  shape.dispatchEvent({ type: "click", target: shape, bubbles: true });
  await flushAsyncTurns(4);
  changeVal(byId("pages-obj-shape-opacity"), "65");
  changeVal(byId("pages-obj-shape-rotate"), "45");
  await flushAsyncTurns(3);
  assert.equal(shape.dataset.eoOpacity, "65");
  assert.equal(shape.dataset.eoShapeRotate, "45");
  assert.equal(shape.style.transform, "rotate(45deg)");

  // Table object tab: striped, repeat header, valign
  const table = doc.createElement("table");
  const tr = doc.createElement("tr");
  const td = doc.createElement("td");
  td.textContent = "셀";
  tr.appendChild(td);
  table.appendChild(tr);
  h.editor.appendChild(table);
  td.dispatchEvent({ type: "click", target: td, bubbles: true });
  await flushAsyncTurns(4);
  changeChecked(byId("pages-obj-table-striped"), true);
  changeChecked(byId("pages-obj-table-repeat-hdr"), true);
  h.userClick(doc.querySelector('[data-pages-table-valign="bottom"]'));
  await flushAsyncTurns(3);
  assert.equal(table.dataset.eoTableStriped, "1");
  assert.equal(table.dataset.eoTableRepeatHdr, "1");
  assert.equal(table.dataset.eoHeaderRows, "1", "repeat header syncs real eoHeaderRows for save payload");
  assert.equal(td.style.verticalAlign, "bottom");

  // Chart object tab: show title & labels re-render SVG with real data labels and title toggle
  const chart = doc.createElement("figure");
  chart.className = "eo-doc-chart";
  chart.dataset.eoChart = "column";
  chart.dataset.eoChartTitle = "차트 제목";
  chart.dataset.eoChartJson = JSON.stringify({
    categories: ["1분기", "2분기"],
    series: [{ name: "실적", values: [120, 185] }],
  });
  const cap = doc.createElement("figcaption");
  cap.className = "eo-doc-chart-title";
  cap.textContent = "차트 제목";
  const placeholderSvg = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
  chart.appendChild(cap);
  chart.appendChild(placeholderSvg);
  h.editor.appendChild(chart);
  chart.dispatchEvent({ type: "click", target: chart, bubbles: true });
  await flushAsyncTurns(4);
  changeChecked(byId("pages-obj-chart-show-title"), false);
  changeChecked(byId("pages-obj-chart-show-labels"), true);
  await flushAsyncTurns(3);
  assert.equal(chart.dataset.eoChartShowTitle, "0");
  assert.equal(cap.hidden, true);
  assert.equal(chart.dataset.eoChartLabels, "1");
  assert.ok(chart.querySelector("svg .eo-chart-data-label"), "showDataLabels renders actual SVG data label elements");
  assert.equal(chart.querySelector("svg .eo-chart-title"), null, "unchecking showTitle omits title from re-rendered SVG");
});

test("Pages custom style update propagates color & cleared bold with single Undo, and Review/Format/Backstage commands execute", async () => {
  const h = await openPages([p("첫 스타일 문단"), p("둘째 스타일 문단")]);
  const doc = h.document;
  const byId = (id) => doc.getElementById(id);
  const metaApi = h.host.__CONSORSOFFICE_SAVE_DOC_META__;
  const runs = h.host.__CONSORSOFFICE_DOC_RUNS_CONTROLLER__;

  // Seed a bold blue custom style applied to both paragraphs
  h.editor.dataset.eoWordMeta = metaApi.packWordMeta({
    styles: [{ name: "강조 본문", bold: true, color: "224488" }],
  });
  const [p1, p2] = h.editor.querySelectorAll("p");
  for (const para of [p1, p2]) {
    para.dataset.eoStyle = "강조 본문";
    const r = rangeOf(para.firstChild, 0, para.firstChild, para.textContent.length);
    h.host.__CONSORSOFFICE_DOC_RUNS__.applyFormat(h.editor, r, { bold: true, color: "224488" });
  }
  h.host.__CONSORSOFFICE_PAGES_UI__.syncInspectorValues();
  await flushAsyncTurns(4);

  // On p1, clear bold and change color to #CC0000, then click 업데이트
  const r1 = rangeOf(p1.firstChild, 0, p1.firstChild, p1.textContent.length);
  h.selection.removeAllRanges();
  h.selection.addRange(r1);
  doc.dispatchEvent({ type: "selectionchange" });
  await flushAsyncTurns(4);
  runs.applyPatch({ bold: false, color: "CC0000" });
  await flushAsyncTurns(4);
  byId("pages-insp-style").value = "강조 본문";
  h.userClick(byId("btn-pages-insp-style-update"));
  await flushAsyncTurns(4);

  const afterStyle = metaApi.readWordMeta(h.editor.dataset.eoWordMeta).styles.find((s) => s.name === "강조 본문");
  assert.equal(afterStyle.color, "CC0000", "style update saves hex color from queryFormat");
  assert.equal(afterStyle.bold, undefined, "style update clears bold in custom style definition");
  const p2Run = h.editor.querySelectorAll("p")[1].querySelector(".eo-run");
  assert.equal(p2Run?.dataset?.eoColor, "CC0000", "style update propagates color to other paragraphs");
  assert.equal(p2Run?.dataset?.eoBold, undefined, "style update clears bold on other paragraphs");

  // Single Undo restores BOTH custom style definition and p2 formatting
  h.userClick(byId("eo-quick-undo"));
  await flushAsyncTurns(6);
  const undoneStyle = metaApi.readWordMeta(h.editor.dataset.eoWordMeta).styles.find((s) => s.name === "강조 본문");
  assert.equal(undoneStyle.bold, true, "single Undo restores custom style bold");
  assert.equal(undoneStyle.color, "224488", "single Undo restores custom style color");
  const p2UndoneRun = h.editor.querySelectorAll("p")[1].querySelector(".eo-run");
  assert.equal(p2UndoneRun?.dataset?.eoBold, "true", "single Undo restores target paragraph bold");
  assert.equal(p2UndoneRun?.dataset?.eoColor, "224488", "single Undo restores target paragraph color");

  // Pages Review tab renders #doc-ribbon-markup-mode combo and applies doc-markup-all
  h.userClick(doc.querySelector('.eo-ribbon-tab[data-ribbon-tab="review"]'));
  await flushAsyncTurns(4);
  const markupSel = byId("doc-ribbon-markup-mode");
  assert.ok(markupSel, "Pages Review tab renders markup display combo");
  changeVal(markupSel, "all");
  await flushAsyncTurns(4);
  assert.equal(h.editor.dataset.eoMarkupMode, "all");

  // Format > 추가 > 단락 테두리 및 규칙 opens #doc-para-border-dialog in Pages mode
  const liveP = h.editor.querySelector("p");
  const liveRange = rangeOf(liveP.firstChild, 0, liveP.firstChild, liveP.textContent.length);
  h.selection.removeAllRanges();
  h.selection.addRange(liveRange);
  doc.dispatchEvent({ type: "selectionchange" });
  await flushAsyncTurns(4);
  h.userClick(byId("btn-pages-insp-para-border"));
  await flushAsyncTurns(4);
  assert.equal(byId("doc-para-border-dialog").open, true, "format-borders opens paragraph border dialog in Pages");
  byId("doc-para-border-dialog").close?.();
  byId("doc-para-border-dialog").open = false;

  // Pages File Backstage hides Word-only properties (PD-399) and opens options dialog
  h.userClick(doc.querySelector('.eo-ribbon-tab[data-ribbon-tab="file"]'));
  await flushAsyncTurns(4);
  assert.equal(doc.querySelector('[data-backstage-action="properties"]')?.hidden, true, "Pages backstage hides Word-only properties item (PD-399)");
  h.userClick(doc.querySelector('[data-backstage-action="options"]'));
  await flushAsyncTurns(4);
  assert.equal(byId("doc-options-dialog").open, true, "Pages backstage opens options dialog");
  byId("doc-options-dialog").close?.();
  byId("doc-options-dialog").open = false;
});
