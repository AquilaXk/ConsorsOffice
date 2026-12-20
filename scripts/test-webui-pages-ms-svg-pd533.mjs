import test from "node:test";
import assert from "node:assert/strict";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { createRunHarness, rangeOf, p } from "./test-support/doc-run-harness.mjs";

const openPages = async (content = [p("첫 문단 본문"), p("둘째 문단 본문")]) => {
  const h = await createRunHarness(content);
  h.editor.dataset.eoDocFlavor = "pages";
  h.document.defaultView.__EASYOFFICE_ACTIVATE_MODULE__("DOC");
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

test("Pages ribbon renders 9 reference-style tabs, valid targets/icons, Pages quick access and backstage", async () => {
  const h = await openPages();
  const doc = h.document;
  const byId = (id) => doc.getElementById(id);

  assert.equal(byId("app").dataset.eoRibbonChrome, "true");
  assert.equal(byId("eo-titlebar-file-icon").dataset.icon, "file-pages");
  assert.equal(doc.querySelector('#eo-titlebar [data-eo-quick="redo"]')?.getAttribute("aria-label"), "실행 복귀");
  assert.equal(doc.querySelector('#eo-titlebar [data-eo-quick="print"]')?.getAttribute("aria-label"), "프린트");

  const tabs = [...doc.querySelectorAll("#eo-ribbon-tabs .eo-ribbon-tab")].map((b) => b.dataset.ribbonTab);
  assert.deepEqual(tabs, ["file", "home", "insert", "layout", "reference", "review", "view", "pen", "ai"]);

  const iconsApi = h.host.__EASYOFFICE_ICONS__;
  const groupsByTab = h.host.__EASYOFFICE_PAGES_COMMANDS__.PAGES_TAB_GROUPS;
  const commands = h.host.__EASYOFFICE_COMMAND_REGISTRY__;
  for (const tabKey of ["insert", "layout", "reference", "review", "view", "pen", "ai"]) {
    h.userClick(doc.querySelector(`.eo-ribbon-tab[data-ribbon-tab="${tabKey}"]`));
    await flushAsyncTurns(4);
    assert.equal(byId("app").dataset.eoRibbonTab, tabKey);
    const groups = groupsByTab[tabKey] || [];
    assert.ok(groups.length > 0, `${tabKey} tab has groups`);
    for (const group of groups) {
      for (const item of group.items) {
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

  // File backstage uses Pages filter, template chooser entry, and 프린트 wording
  h.userClick(doc.querySelector('.eo-ribbon-tab[data-ribbon-tab="file"]'));
  await flushAsyncTurns(4);
  assert.equal(byId("eo-file-backstage").hidden, false);
  assert.equal(doc.querySelector('[data-backstage-action="print"]')?.textContent, "프린트");
  h.userClick(doc.querySelector('[data-backstage-action="new"]'));
  await flushAsyncTurns(3);
  assert.ok(byId("eo-backstage-content").textContent.includes("템플릿 선택 화면"), "Pages backstage shows template chooser");
  h.userClick(doc.querySelector('[data-backstage-action="print"]'));
  await flushAsyncTurns(3);
  assert.equal(byId("eo-backstage-title").textContent, "프린트");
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

  // Facing pages -> binding = 1 in data-eo-page
  changeChecked(byId("pages-doc-facing-pages"), true);
  await flushAsyncTurns(4);
  const setup = h.host.__EASYOFFICE_DOC_PAGE_SETUP_CORE__.parse(h.editor.dataset.eoPage);
  assert.equal(setup.binding, 1, "facing pages writes duplex binding = 1");

  // Hyphenation -> eoWordMeta.hyphenation.auto + data-eo-hyphenation="auto"
  changeChecked(byId("pages-doc-hyphenation"), true);
  await flushAsyncTurns(4);
  const metaApi = h.host.__EASYOFFICE_SAVE_DOC_META__;
  assert.equal(h.editor.dataset.eoHyphenation, "auto");
  assert.equal(metaApi.readWordMeta(h.editor.dataset.eoWordMeta).hyphenation?.auto, true);

  // Notes config -> bounded in eoWordMeta.pagesNotes
  changeVal(byId("pages-doc-note-kind"), "endnote");
  changeVal(byId("pages-doc-note-format"), "lowerRoman");
  changeVal(byId("pages-doc-note-numbering"), "section");
  await flushAsyncTurns(4);
  assert.deepEqual(metaApi.readWordMeta(h.editor.dataset.eoWordMeta).pagesNotes, {
    kind: "endnote",
    format: "lowerRoman",
    numbering: "section",
  });
  // Hostile pagesNotes / pageStart values are stripped fail-closed
  assert.deepEqual(metaApi.readWordMeta(JSON.stringify({ pagesNotes: { kind: "evil", format: "bad" }, pageStart: 99999 })), {});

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
  const frame = h.host.__EASYOFFICE_SAVE_PAYLOAD__.collectPageFrame(h.editor);
  assert.equal(frame.firstPageDifferent, true);
  assert.equal(frame.evenOddDifferent, true);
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
  assert.equal(h.host.__EASYOFFICE_DOC_WORD_COLUMNS__.columnsOf(h.editor).sep, true);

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
  assert.equal(td.style.verticalAlign, "bottom");

  // Chart object tab: show title & labels
  const chart = doc.createElement("figure");
  chart.className = "eo-doc-chart";
  chart.dataset.eoChart = "column";
  const cap = doc.createElement("figcaption");
  cap.className = "eo-doc-chart-title";
  cap.textContent = "차트 제목";
  chart.appendChild(cap);
  h.editor.appendChild(chart);
  chart.dispatchEvent({ type: "click", target: chart, bubbles: true });
  await flushAsyncTurns(4);
  changeChecked(byId("pages-obj-chart-show-title"), false);
  changeChecked(byId("pages-obj-chart-show-labels"), true);
  await flushAsyncTurns(3);
  assert.equal(chart.dataset.eoChartShowTitle, "0");
  assert.equal(cap.hidden, true);
  assert.equal(chart.dataset.eoChartLabels, "1");
});
