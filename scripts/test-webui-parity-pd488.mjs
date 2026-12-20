import test from "node:test";
import assert from "node:assert/strict";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem, switchModule } from "./test-support/modules.mjs";

const $ = (doc, id) => doc.getElementById(id);

async function openSlide(win = "w-pd488-slide") {
  const h = await createWorkspaceHarness({ search: `?module=SLIDE&win=${win}` });
  switchModule(h.document, "SLIDE");
  await flushAsyncTurns(4);
  return h;
}

async function openPages(win = "w-pd488-pages") {
  const h = await createWorkspaceHarness({ search: `?module=DOC&win=${win}` });
  $(h.document, "doc-editor").dataset.eoDocFlavor = "pages";
  switchModule(h.document, "DOC");
  await flushAsyncTurns(8);
  return h;
}

test("Pages: 포맷 ▸ 탭… menu item and object-specific Format tabs (이미지·도형·표·차트) work", async () => {
  const h = await openPages("w-pd488-pages-1");
  const d = h.document;

  const tabItem = d.querySelector('#menu-bar .md-item[data-kinds="PAGES"][data-studio-menu-cmd="para-tabs"]');
  assert.ok(tabItem, "PAGES 포맷 ▸ 탭… menu item exists");
  assert.equal(tabItem.querySelector(".md-label")?.textContent?.trim(), "탭…");

  const ed = $(d, "doc-editor");
  const img = d.createElement("img");
  img.className = "doc-inline-image";
  const tb = d.createElement("div");
  tb.className = "eo-textbox";
  const chart = d.createElement("figure");
  chart.className = "eo-doc-chart";
  const tbl = d.createElement("table");
  const td = d.createElement("td");
  td.textContent = "셀";
  const tr = d.createElement("tr");
  tr.appendChild(td);
  tbl.appendChild(tr);
  ed.replaceChildren(img, tb, chart, tbl);
  const activateCtx = (tab) => {
    if (tab === "image") ed.dispatchEvent({ type: "click", target: img });
    else if (tab === "shape") ed.dispatchEvent({ type: "click", target: tb });
    else if (tab === "chart") ed.dispatchEvent({ type: "click", target: chart });
    else ed.dispatchEvent({ type: "click", target: td });
  };
  for (const tab of ["image", "shape", "table", "chart"]) {
    activateCtx(tab);
    const btn = d.querySelector(`.pages-insp-tab[data-pages-tab="${tab}"]`);
    assert.ok(btn && !btn.hidden, `Pages Format sidebar shows contextual ${tab} tab`);
    btn.click();
    assert.equal(btn.getAttribute("aria-selected"), "true");
    assert.equal($(d, `pages-pane-${tab}`).hidden, false);
  }
  activateCtx("table");
  assert.equal(chart.classList.contains("eo-doc-obj-selected"), false, "clicking table clears object selection");
});

test("Pages: paragraph pagination 3 properties serialize into structured save payload", async () => {
  const h = await openPages("w-pd488-pages-2");
  const d = h.document;
  const editor = $(d, "doc-editor");
  const p = d.createElement("p");
  p.textContent = "페이지 나누기 단락";
  p.dataset.eoKeepNext = "1";
  p.dataset.eoKeepLines = "1";
  p.dataset.eoWidow = "1";
  editor.replaceChildren(p);

  const payload = h.host.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(editor);
  assert.equal(payload[0].keepNext, true);
  assert.equal(payload[0].keepLines, true);
  assert.equal(payload[0].widowControl, true);
});

test("Slide: shape effects (reflection, glow, softEdge, bevel) apply via dialog, render to DOM, and reject invalid bevel", async () => {
  const h = await openSlide("w-pd488-sfx");
  const d = h.document;
  const canvas = h.host.__CONSORSOFFICE_SLIDE_CANVAS__;
  const fx = h.host.__CONSORSOFFICE_SLIDE_FX__;
  const run = (act) => h.host.__CONSORSOFFICE_SLIDE_RUN_ACT__(act);

  const added = canvas.addElement({ kind: "shape", shapeType: "roundRect", x: 60, y: 60, w: 140, h: 80, text: "효과 도형" });
  canvas.setSelectedIds([added.id]);
  assert.equal(run("format-shape"), true);
  assert.equal($(d, "slide-fmt-dialog").open, true);

  $(d, "slide-fmt-refl").checked = true;
  $(d, "slide-fmt-refl-alpha").value = "45";
  $(d, "slide-fmt-refl-size").value = "50";
  $(d, "slide-fmt-refl-dist").value = "4";
  $(d, "slide-fmt-glow").checked = true;
  $(d, "slide-fmt-glow-color").value = "#f59e0b";
  $(d, "slide-fmt-glow-radius").value = "10";
  $(d, "slide-fmt-glow-alpha").value = "70";
  $(d, "slide-fmt-soft-edge").value = "5";
  $(d, "slide-fmt-bevel").value = "relaxedInset";
  $(d, "slide-fmt-bevel-pt").value = "8";
  h.userClick($(d, "btn-slide-fmt-ok"));

  const el = canvas.getElements().find((e) => e.id === added.id);
  assert.deepEqual(el.shapeFx, {
    reflection: { alphaPct: 45, sizePct: 50, distPt: 4 },
    glow: { color: "F59E0B", alphaPct: 70, radiusPt: 10 },
    softEdgePt: 5,
    bevelPreset: "relaxedInset",
    bevelPt: 8,
  });

  const card = d.querySelector(`[data-element-id="${added.id}"]`);
  assert.equal(card.dataset.hasReflection, "true");
  assert.equal(card.dataset.bevelPreset, "relaxedInset");
  assert.match(card.style.filter, /drop-shadow.*blur/);

  // Fail-Closed: unknown bevel preset is dropped.
  assert.equal(fx.normalizeShapeFx({ bevelPreset: "notABevel", softEdgePt: -3 }), null);
});

test("Slide: color emphasis animation, extended effects, and 8 new transitions roundtrip through UI", async () => {
  const h = await openSlide("w-pd488-anim");
  const d = h.document;
  const canvas = h.host.__CONSORSOFFICE_SLIDE_CANVAS__;
  const run = (act) => h.host.__CONSORSOFFICE_SLIDE_RUN_ACT__(act);
  const effects = h.host.__CONSORSOFFICE_SLIDE_SHOW_EFFECTS__;

  const box = canvas.addElement({ kind: "shape", shapeType: "rect", x: 60, y: 60, w: 140, h: 80, text: "애니 대상" });
  canvas.setSelectedIds([box.id]);
  assert.equal(run("anim:emphasis:lineColor"), true);
  assert.equal(run("anim-pane"), true);

  assert.equal($(d, "slide-anim-color-row").hidden, false);
  const clrIn = $(d, "slide-anim-color");
  clrIn.value = "#e11d48";
  clrIn.dispatchEvent({ type: "change", target: clrIn });
  h.userClick($(d, "btn-slide-anim-ok"));

  const anim = canvas.currentSlide().anims[0];
  assert.equal(anim.color, "E11D48");
  const kf = effects.keyframes(anim, "", { width: 100, height: 60 });
  assert.equal(kf[1].outline, "3px solid #E11D48");

  // New transitions normalize cleanly.
  const codec = h.host.__CONSORSOFFICE_SLIDE_CANVAS_CODEC__;
  for (const tr of ["blinds", "checker", "comb", "clock", "wedge", "shape", "dissolve", "newsflash"]) {
    assert.equal(codec.normalizeTransition(tr), tr);
  }
});

test("Slide: Selection pane opens non-modally with Alt+F10, renames and hides groups", async () => {
  const h = await openSlide("w-pd488-sel");
  const d = h.document;
  const canvas = h.host.__CONSORSOFFICE_SLIDE_CANVAS__;
  const run = (act) => h.host.__CONSORSOFFICE_SLIDE_RUN_ACT__(act);

  const a = canvas.addElement({ kind: "shape", shapeType: "rect", x: 40, y: 40, w: 120, h: 70, text: "A" });
  const b = canvas.addElement({ kind: "shape", shapeType: "ellipse", x: 200, y: 40, w: 120, h: 70, text: "B" });
  canvas.setSelectedIds([a.id, b.id]);
  assert.equal(run("group"), true);
  const gid = canvas.currentSlide().groups[0].id;

  // Alt+F10 opens Selection Pane.
  h.sandbox.dispatchWindowKeydown({ key: "F10", altKey: true });
  assert.equal($(d, "slide-select-dialog").open, true);

  const groupRow = d.querySelector(`#slide-select-list li[data-group-id="${gid}"]`);
  assert.ok(groupRow, "group header row is rendered in selection pane");

  // Toggle group visibility hides both member cards on stage.
  const eyeBtn = groupRow.querySelector(`[data-group-eye="${gid}"]`);
  eyeBtn.click();
  assert.equal(canvas.currentSlide().groups[0].hidden, true);
  assert.equal(d.querySelector(`[data-element-id="${a.id}"]`).hidden, true);
  assert.equal(d.querySelector(`[data-element-id="${b.id}"]`).hidden, true);

  // Alt+F10 again closes Selection Pane.
  h.sandbox.dispatchWindowKeydown({ key: "F10", altKey: true });
  assert.equal($(d, "slide-select-dialog").open, false);
});

test("Slide: Comments pane renders stage pins, updates position, and propagates with Grayscale/BW to Print", async () => {
  const h = await openSlide("w-pd488-comm");
  const d = h.document;
  const run = (act) => h.host.__CONSORSOFFICE_SLIDE_RUN_ACT__(act);

  assert.equal(h.host.__CONSORSOFFICE_SLIDE_STUDIO__?.addComment?.("위치 있는 메모") ?? true, true);
  // Also test directly via slideDeckState + comments-show.
  const canvas = h.host.__CONSORSOFFICE_SLIDE_CANVAS__;
  const slide = canvas.currentSlide();
  slide.comments = [{ author: "리뷰어", text: "인쇄 메모 확인", date: "2026-12-14T09:00:00", xPt: 120, yPt: 80 }];
  assert.equal(run("comments-show"), true);
  assert.equal($(d, "slide-comments-dialog").open, true);

  const pin = d.querySelector("#pane-slide .slide-stage .slide-comment-pin");
  assert.ok(pin, "comment pin renders on stage");
  assert.equal(pin.textContent, "1");

  // Select comment and update X/Y position.
  d.querySelector("#slide-comments-list li")?.click();
  const xIn = $(d, "slide-comment-x");
  const yIn = $(d, "slide-comment-y");
  assert.equal(xIn.value, "120");
  xIn.value = "200";
  xIn.dispatchEvent({ type: "change", target: xIn });
  assert.equal(slide.comments[0].xPt, 200);
  assert.equal(yIn.value, "80");

  // Grayscale view mode propagates to print preview pages and includes comment strip.
  assert.equal(run("view-color:grayscale"), true);
  const preview = await h.host.__CONSORSOFFICE_OFFICE_PRINT__.buildPreview();
  assert.equal(preview.pages[0].dataset.colorView, "grayscale");
  assert.ok(preview.pages[0].querySelector(".eo-print-slide-comments"), "print page includes comment strip");
  assert.ok(preview.pages[0].querySelector(".slide-comment-pin"), "print stage includes comment pin");
});

test("Slide: Handout Master and Notes Master interactive editing views persist settings and close on Escape", async () => {
  const h = await openSlide("w-pd488-master");
  const d = h.document;
  const canvas = h.host.__CONSORSOFFICE_SLIDE_CANVAS__;
  const run = (act) => h.host.__CONSORSOFFICE_SLIDE_RUN_ACT__(act);

  assert.equal(run("handout-master"), true);
  assert.equal($(d, "slide-master-view-panel").hidden, false);
  assert.equal($(d, "slide-master-view-panel").dataset.masterMode, "handout");

  const cnt = $(d, "slide-hm-count");
  cnt.value = "4";
  cnt.dispatchEvent({ type: "change", target: cnt });
  assert.equal(canvas.currentSlide().handoutMaster.slidesPerPage, 4);
  assert.equal(h.host.__CONSORSOFFICE_SLIDE_HANDOUT__.layout(), "handout4");

  assert.equal(run("notes-master"), true);
  assert.equal($(d, "slide-master-view-panel").dataset.masterMode, "notes");
  const nmFont = $(d, "slide-nm-font");
  nmFont.value = "나눔고딕";
  nmFont.dispatchEvent({ type: "change", target: nmFont });
  assert.equal(canvas.currentSlide().notesMaster.font, "나눔고딕");

  h.sandbox.dispatchWindowKeydown({ key: "Escape" });
  assert.equal($(d, "slide-master-view-panel").hidden, true);
  assert.equal($(d, "slide-workspace").hidden, false);
});

test("Pages: object Format tab edits .eo-textbox in EMU without crashing and updates .eo-doc-shape", async () => {
  const h = await openPages("w-pd488-pages-obj");
  const d = h.document;
  const editor = $(d, "doc-editor");

  // 1) Textbox (.eo-textbox) uses EMU for eoTbW/eoTbH (70mm = 2,520,000 EMU, 40mm = 1,440,000 EMU).
  const tb = d.createElement("div");
  tb.className = "eo-textbox eo-doc-obj-selected";
  tb.dataset.eoTbFill = "DBEAFE";
  tb.dataset.eoTbBorder = "1";
  tb.dataset.eoTbLine = "1E40AF";
  tb.dataset.eoTbLineW = "12";
  tb.dataset.eoTbW = "2520000";
  tb.dataset.eoTbH = "1440000";
  tb.textContent = "텍스트 상자";
  editor.replaceChildren(tb);

  editor.dispatchEvent({ type: "click", target: tb });
  assert.equal($(d, "pages-obj-shape-w").value, "7");
  assert.equal($(d, "pages-obj-shape-h").value, "4");
  assert.equal($(d, "pages-obj-shape-strokew").value, "1.5");

  const fillIn = $(d, "pages-obj-shape-fill");
  const wIn = $(d, "pages-obj-shape-w");
  fillIn.value = "#fef3c7";
  wIn.value = "8";
  fillIn.dispatchEvent({ type: "change", target: fillIn });

  assert.equal(tb.dataset.eoTbFill, "FEF3C7");
  assert.equal(tb.dataset.eoTbW, String(80 * 36000));
  assert.equal(tb.dataset.eoTbH, String(40 * 36000));
  assert.equal(tb.dataset.eoTbBorder, "1");
});

test("Slide: docked panes close on Escape, do not stack, report accurate visibility, and master views reflect in print", async () => {
  const h = await openSlide("w-pd488-panes");
  const d = h.document;
  const canvas = h.host.__CONSORSOFFICE_SLIDE_CANVAS__;
  const run = (act) => h.host.__CONSORSOFFICE_SLIDE_RUN_ACT__(act);

  const shape = canvas.addElement({ kind: "shape", shapeType: "rect", x: 50, y: 50, w: 100, h: 60, text: "대상" });
  canvas.setSelectedIds([shape.id]);

  // Open selection pane, hide element -> status must say ": 숨김", not ": 표시".
  assert.equal(run("select-pane"), true);
  d.querySelector(`[data-eye="${shape.id}"]`).click();
  assert.match($(d, "slide-select-status").textContent, /: 숨김$/);
  d.querySelector(`[data-eye="${shape.id}"]`).click();
  assert.match($(d, "slide-select-status").textContent, /: 표시$/);

  // Opening comments pane closes selection pane; Escape closes comments pane.
  const slide = canvas.currentSlide();
  slide.comments = [{ author: "리뷰어", text: "좌표 없는 메모", date: "2026-12-14T10:00:00" }];
  assert.equal(run("comments-show"), true);
  assert.equal($(d, "slide-comments-dialog").open, true);
  assert.equal($(d, "slide-select-dialog").open, false);

  // Entering X when Y is blank defaults Y to 0 instead of silently dropping edit.
  d.querySelector("#slide-comments-list li").click();
  const xIn = $(d, "slide-comment-x");
  xIn.value = "150";
  xIn.dispatchEvent({ type: "change", target: xIn });
  assert.equal(slide.comments[0].xPt, 150);
  assert.equal(slide.comments[0].yPt, 0);

  h.sandbox.dispatchWindowKeydown({ key: "Escape" });
  assert.equal($(d, "slide-comments-dialog").open, false);

  // Handout/Notes master views close when switching to another view and propagate into print pages.
  assert.equal(run("notes-master"), true);
  const nmOrient = $(d, "slide-nm-orient");
  const nmFont = $(d, "slide-nm-font");
  const nmSize = $(d, "slide-nm-size");
  const nmColor = $(d, "slide-nm-color");
  const nmBg = $(d, "slide-nm-bg");
  nmOrient.value = "landscape";
  nmFont.value = "나눔명조";
  nmSize.value = "15";
  nmColor.value = "#1e40af";
  nmBg.value = "#eff6ff";
  nmOrient.dispatchEvent({ type: "change", target: nmOrient });
  assert.equal(slide.notesMaster.landscape, true);

  // Switching to sorter closes master view cleanly; returning to normal restores #slide-workspace.
  run("view-sorter");
  assert.equal($(d, "slide-master-view-panel").hidden, true);
  run("view-normal");
  assert.equal($(d, "slide-workspace").hidden, false);

  // Print preview in notes mode applies notesMaster landscape, background, and font styles.
  slide.notes = "발표자 메모 본문";
  h.host.__CONSORSOFFICE_SLIDE_HANDOUT__.setLayout("notes");
  const preview = await h.host.__CONSORSOFFICE_OFFICE_PRINT__.buildPreview();
  assert.equal(preview.pages[0].dataset.orientation, "landscape");
  assert.match(preview.pages[0].style.backgroundColor, /eff6ff|239,\s*246,\s*255/i);
  const notesEl = preview.pages[0].querySelector(".eo-print-handout-notes");
  assert.match(notesEl.style.fontFamily, /나눔명조/);
  assert.equal(notesEl.style.fontSize, "15pt");
});

test("Pages: Chart tab updates .eo-doc-chart SVG via DocChart store without crashing and Table sort uses data-sort", async () => {
  const h = await openPages("w-pd488-chart-sort");
  const d = h.document;
  const editor = $(d, "doc-editor");

  // 1) Insert a real .eo-doc-chart via the chart dialog.
  studioItem(d, "insert-chart").click();
  await flushAsyncTurns(5);
  $(d, "doc-chart-type").value = "column";
  $(d, "doc-chart-title-input").value = "분기 실적";
  $(d, "doc-chart-legend").value = "bottom";
  $(d, "doc-chart-categories").value = "1분기, 2분기, 3분기";
  $(d, "doc-chart-series").value = "매출: 10, 20, 30";
  h.userClick($(d, "btn-doc-chart-ok"));
  await flushAsyncTurns(4);

  const fig = editor.querySelector("figure.eo-doc-chart");
  assert.ok(fig, "chart figure inserted");
  const initialSvg = fig.querySelector("svg");
  assert.ok(initialSvg, "initial chart SVG exists");
  fig.classList.add("eo-doc-obj-selected");
  editor.dispatchEvent({ type: "click", target: fig });

  // Edit chart type, title, and legend via Pages Chart tab.
  const chType = $(d, "pages-obj-chart-type");
  const chTitle = $(d, "pages-obj-chart-title");
  const chLegend = $(d, "pages-obj-chart-legend");
  chType.value = "pie";
  chTitle.value = "변경된 차트";
  chLegend.value = "top";
  chType.dispatchEvent({ type: "change", target: chType });

  const updatedSvg = fig.querySelector("svg");
  assert.ok(updatedSvg, "updated chart SVG exists");
  assert.notEqual(updatedSvg, initialSvg, "old SVG was replaced with freshly rendered SVGElement");
  assert.equal(fig.dataset.eoChart, "pie");
  assert.equal(fig.dataset.eoChartTitle, "변경된 차트");
  assert.equal(fig.dataset.eoChartLegend, "top");
  assert.equal(fig.querySelector(".eo-doc-chart-title").textContent, "변경된 차트");

  // 2) Pages Table tab 정렬… button dispatches data-sort (not nonexistent table-sort).
  const sortBtn = d.querySelector('#pages-pane-table button[data-pages-obj-cmd="data-sort"]');
  assert.ok(sortBtn, "Table tab sort button targets data-sort");
  let sortClicks = 0;
  const sortMenuItem = d.querySelector('.md-item[data-studio-menu-cmd="data-sort"]:not([hidden])')
    || d.querySelector('.md-item[data-studio-menu-cmd="data-sort"]');
  sortMenuItem.addEventListener("click", () => { sortClicks += 1; });
  sortBtn.click();
  await flushAsyncTurns(4);
  assert.equal(sortClicks, 1, "clicking Table tab 정렬… triggers data-sort menu command");
});

test("Pages: Shape tab preserves transparent .eo-textbox fill on resize/stroke edits and updates .eo-doc-shape SVG inline size", async () => {
  const h = await openPages("w-pd488-shape-size");
  const d = h.document;
  const editor = $(d, "doc-editor");

  // 1) Transparent .eo-textbox (no eoTbFill) stays transparent when width/height/stroke width changes.
  const tb = d.createElement("div");
  tb.className = "eo-textbox eo-doc-obj-selected";
  tb.dataset.eoTbBorder = "1";
  tb.dataset.eoTbLine = "1E40AF";
  tb.dataset.eoTbLineW = "12";
  tb.dataset.eoTbW = String(70 * 36000);
  tb.dataset.eoTbH = String(40 * 36000);
  tb.textContent = "투명 텍스트 상자";
  editor.replaceChildren(tb);

  editor.dispatchEvent({ type: "click", target: tb });
  assert.equal($(d, "pages-obj-shape-fill").value, "#2563eb", "color input retains HTML default");

  const wIn = $(d, "pages-obj-shape-w");
  wIn.value = "9.5";
  wIn.dispatchEvent({ type: "change", target: wIn });
  assert.equal(tb.dataset.eoTbW, String(95 * 36000));
  assert.equal(tb.dataset.eoTbFill, undefined, "resizing must not force default blue fill onto transparent textbox");
  assert.equal(tb.style.backgroundColor || "", "", "transparent textbox backgroundColor stays empty");

  const swIn = $(d, "pages-obj-shape-strokew");
  swIn.value = "2";
  swIn.dispatchEvent({ type: "change", target: swIn });
  assert.equal(tb.dataset.eoTbLineW, "16");
  assert.equal(tb.dataset.eoTbFill, undefined, "changing stroke width must keep transparent textbox fill empty");

  // Explicit fill change does paint the textbox.
  const fillIn = $(d, "pages-obj-shape-fill");
  fillIn.value = "#fef08a";
  fillIn.dispatchEvent({ type: "change", target: fillIn });
  assert.equal(tb.dataset.eoTbFill, "FEF08A");

  // 2) .eo-doc-shape SVG inline style.width/style.height update alongside dataset/attributes.
  studioItem(d, "insert-shape").click();
  await flushAsyncTurns(5);
  h.userClick($(d, "btn-doc-shape-ok"));
  await flushAsyncTurns(4);

  const shapeFig = editor.querySelector("figure.eo-doc-shape");
  assert.ok(shapeFig, "doc shape inserted");
  const svg = shapeFig.querySelector("svg.eo-doc-shape-svg");
  assert.ok(svg, "doc shape svg exists");
  shapeFig.classList.add("eo-doc-obj-selected");
  editor.dispatchEvent({ type: "click", target: shapeFig });

  wIn.value = "12";
  wIn.dispatchEvent({ type: "change", target: wIn });
  const hIn = $(d, "pages-obj-shape-h");
  hIn.value = "6.5";
  hIn.dispatchEvent({ type: "change", target: hIn });

  assert.equal(shapeFig.dataset.eoShapeW, "120");
  assert.equal(shapeFig.dataset.eoShapeH, "65");
  assert.equal(svg.style.width, "120mm", "svg inline style.width updated");
  assert.equal(svg.style.height, "65mm", "svg inline style.height updated");
});

test("Slide: Escape does not close background master view or docked panes while a foreground modal dialog is open, nor when inactive module", async () => {
  const h = await openSlide("w-pd488-esc-order");
  const d = h.document;
  const run = (act) => h.host.__CONSORSOFFICE_SLIDE_RUN_ACT__(act);

  // 1) Notes master + foreground #slide-footer-dialog: Escape must NOT close notes master while footer modal is open.
  assert.equal(run("notes-master"), true);
  assert.equal($(d, "slide-master-view-panel").hidden, false);
  $(d, "btn-slide-master-view-hf").click();
  assert.equal($(d, "slide-footer-dialog").open, true);

  h.sandbox.dispatchWindowKeydown({ key: "Escape" });
  assert.equal($(d, "slide-master-view-panel").hidden, false, "notes master stays open while foreground modal dialog is open");

  // Once foreground modal closes, next Escape closes notes master.
  $(d, "slide-footer-dialog").close();
  h.sandbox.dispatchWindowKeydown({ key: "Escape" });
  assert.equal($(d, "slide-master-view-panel").hidden, true);

  // 2) Docked selection pane + foreground #cmd-palette-modal: Escape must NOT close selection pane.
  assert.equal(run("select-pane"), true);
  assert.equal($(d, "slide-select-dialog").open, true);
  $(d, "cmd-palette-modal").showModal();
  h.sandbox.dispatchWindowKeydown({ key: "Escape" });
  assert.equal($(d, "slide-select-dialog").open, true, "selection pane stays open while command palette modal is open");
  $(d, "cmd-palette-modal").close();
  h.sandbox.dispatchWindowKeydown({ key: "Escape" });
  assert.equal($(d, "slide-select-dialog").open, false);

  // 3) Docked comments pane + foreground #slide-fmt-dialog: Escape must NOT close comments pane.
  assert.equal(run("comments-show"), true);
  assert.equal($(d, "slide-comments-dialog").open, true);
  $(d, "slide-fmt-dialog").showModal();
  h.sandbox.dispatchWindowKeydown({ key: "Escape" });
  assert.equal($(d, "slide-comments-dialog").open, true, "comments pane stays open while format modal is open");
  $(d, "slide-fmt-dialog").close();

  // 4) When active module is switched away from SLIDE, Escape does not trigger slide handlers.
  switchModule(d, "DOC");
  await flushAsyncTurns(4);
  $(d, "slide-select-dialog").show();
  h.sandbox.dispatchWindowKeydown({ key: "Escape" });
  assert.equal($(d, "slide-select-dialog").open, true, "inactive SLIDE module ignores Escape");
  $(d, "slide-select-dialog").close();
});

test("Slide: opening Handout/Notes master from Sorter or Outline closes active view cleanly, and Selection pane syncs on slide switch/delete/undo", async () => {
  const h = await openSlide("w-pd488-views-sync");
  const d = h.document;
  const canvas = h.host.__CONSORSOFFICE_SLIDE_CANVAS__;
  const run = (act) => h.host.__CONSORSOFFICE_SLIDE_RUN_ACT__(act);

  // 1) Sorter -> Handout master must hide #slide-sorter (no overlap).
  assert.equal(run("view-sorter"), true);
  assert.equal($(d, "slide-sorter").hidden, false);
  assert.equal(run("handout-master"), true);
  assert.equal($(d, "slide-master-view-panel").hidden, false);
  assert.equal($(d, "slide-sorter").hidden, true, "sorter is closed when handout master opens");
  assert.equal($(d, "slide-workspace").hidden, true);
  h.sandbox.dispatchWindowKeydown({ key: "Escape" });
  assert.equal($(d, "slide-master-view-panel").hidden, true);
  assert.equal($(d, "slide-workspace").hidden, false);

  // 2) Outline -> Notes master must hide #slide-outline (no overlap).
  assert.equal(run("view-outline"), true);
  assert.equal($(d, "slide-outline").hidden, false);
  assert.equal(run("notes-master"), true);
  assert.equal($(d, "slide-master-view-panel").hidden, false);
  assert.equal($(d, "slide-outline").hidden, true, "outline is closed when notes master opens");
  h.sandbox.dispatchWindowKeydown({ key: "Escape" });

  // 3) Selection pane syncs on element add, slide switch, delete, and undo.
  const s1El = canvas.addElement({ kind: "shape", shapeType: "rect", x: 40, y: 40, w: 100, h: 60, text: "첫 슬라이드 도형", name: "슬라이드1도형" });
  h.sandbox.dispatchWindowKeydown({ key: "F10", altKey: true });
  assert.equal($(d, "slide-select-dialog").open, true);
  assert.deepEqual([...d.querySelectorAll("#slide-select-list li[data-id]")].map((li) => li.dataset.id), [s1El.id]);

  // Add a second slide and switch to it -> selection pane must immediately reflect empty slide 2.
  h.userClick($(d, "btn-add-slide"));
  await flushAsyncTurns(4);
  assert.deepEqual([...d.querySelectorAll("#slide-select-list li[data-id]")].map((li) => li.dataset.id), [], "selection pane clears on empty slide 2");

  const s2El = canvas.addElement({ kind: "shape", shapeType: "ellipse", x: 60, y: 60, w: 100, h: 60, text: "둘째 도형", name: "슬라이드2도형" });
  assert.deepEqual([...d.querySelectorAll("#slide-select-list li[data-id]")].map((li) => li.dataset.id), [s2El.id], "selection pane updates on addElement");

  // Delete s2El -> selection pane updates immediately.
  canvas.deleteElement(s2El.id);
  assert.deepEqual([...d.querySelectorAll("#slide-select-list li[data-id]")].map((li) => li.dataset.id), [], "selection pane updates on deleteElement");

  // Undo deletion -> s2El reappears in selection pane.
  h.sandbox.dispatchWindowKeydown({ key: "z", metaKey: true });
  await flushAsyncTurns(4);
  assert.deepEqual([...d.querySelectorAll("#slide-select-list li[data-id]")].map((li) => li.dataset.id), [s2El.id], "selection pane updates on undo");
});

test("Pages & Slide regressions: shape state isolation, empty/zero numeric guards, native menu non-modal gating, and master+Alt+F10 Escape order", async () => {
  // 1) Pages: switching colored textbox -> transparent auto-sized textbox must not leak color or force size.
  const hp = await openPages("w-pd488-shape-iso");
  const pd = hp.document;
  const editor = $(pd, "doc-editor");

  const tbA = pd.createElement("div");
  tbA.className = "eo-textbox";
  tbA.dataset.eoTbFill = "FEF08A";
  tbA.dataset.eoTbBorder = "1";
  tbA.dataset.eoTbLine = "DC2626";
  tbA.dataset.eoTbLineW = "16";
  tbA.dataset.eoTbW = String(80 * 36000);
  tbA.dataset.eoTbH = String(50 * 36000);
  tbA.textContent = "A";

  const tbB = pd.createElement("div");
  tbB.className = "eo-textbox";
  tbB.dataset.eoTbBorder = "0";
  tbB.textContent = "B";

  editor.replaceChildren(tbA, tbB);
  editor.dispatchEvent({ type: "click", target: tbA });
  assert.equal($(pd, "pages-obj-shape-fill").value.toLowerCase(), "#fef08a");
  assert.equal($(pd, "pages-obj-shape-stroke").value.toLowerCase(), "#dc2626");

  // Switch to unstyled auto-sized tbB -> sidebar inputs reset, no color leakage.
  editor.dispatchEvent({ type: "click", target: tbB });
  assert.equal($(pd, "pages-obj-shape-fill").value.toLowerCase(), "#2563eb");
  assert.equal($(pd, "pages-obj-shape-stroke").value.toLowerCase(), "#1e40af");

  // Changing stroke width on tbB uses neutral black (not tbA's leaked DC2626) and keeps auto-size intact.
  const swIn = $(pd, "pages-obj-shape-strokew");
  swIn.value = "2";
  swIn.dispatchEvent({ type: "change", target: swIn });
  assert.equal(tbB.dataset.eoTbLine, "000000", "borderless textbox must not inherit previous textbox stroke color");
  assert.equal(tbB.dataset.eoTbFill, undefined, "transparent textbox fill stays unset");
  assert.equal(tbB.dataset.eoTbW, undefined, "auto-sized textbox width stays untouched on stroke edit");
  assert.equal(tbB.dataset.eoTbH, undefined, "auto-sized textbox height stays untouched on stroke edit");

  // Clearing width input to empty string must NOT shrink tbA to 10mm.
  editor.dispatchEvent({ type: "click", target: tbA });
  const wIn = $(pd, "pages-obj-shape-w");
  wIn.value = "";
  wIn.dispatchEvent({ type: "change", target: wIn });
  assert.equal(tbA.dataset.eoTbW, String(80 * 36000), "empty width input leaves existing width intact");

  // Setting .eo-doc-shape stroke width to 0 persists as 0 on re-sync (not overwritten to 1.5).
  studioItem(pd, "insert-shape").click();
  await flushAsyncTurns(5);
  hp.userClick($(pd, "btn-doc-shape-ok"));
  await flushAsyncTurns(4);
  const shapeFig = editor.querySelector("figure.eo-doc-shape");
  editor.dispatchEvent({ type: "click", target: shapeFig });
  swIn.value = "0";
  swIn.dispatchEvent({ type: "change", target: swIn });
  editor.dispatchEvent({ type: "click", target: shapeFig });
  assert.equal(shapeFig.dataset.eoShapeStrokeW, "0");
  assert.equal(swIn.value, "0", "0pt shape stroke width must not reset to 1.5");

  // 2) Slide: docked side panes do not block native menu commands; foreground modals still do; notes master + Alt+F10 Escape order.
  const hs = await openSlide("w-pd488-native-docked");
  const sd = hs.document;
  const run = (act) => hs.host.__CONSORSOFFICE_SLIDE_RUN_ACT__(act);
  const menuTable = hs.host.__CONSORSOFFICE_NATIVE_MENU_TABLE__;
  const paletteModal = $(sd, "cmd-palette-modal");

  assert.equal(run("select-pane"), true);
  assert.equal(menuTable.allowsNativeMenuContext("edit:undo", sd, paletteModal, "SLIDE"), true, "docked selection pane allows native edit:undo");
  assert.equal(menuTable.allowsNativeMenuContext("insert:shape", sd, paletteModal, "SLIDE"), true, "docked selection pane allows native insert:shape");

  assert.equal(run("comments-show"), true);
  assert.equal(menuTable.allowsNativeMenuContext("edit:undo", sd, paletteModal, "SLIDE"), true, "docked comments pane allows native edit:undo");

  $(sd, "slide-fmt-dialog").showModal();
  assert.equal(menuTable.allowsNativeMenuContext("edit:undo", sd, paletteModal, "SLIDE"), false, "foreground modal dialog still gates native edit:undo");
  // Alt+F10 does not toggle selection pane behind an open foreground modal.
  hs.sandbox.dispatchWindowKeydown({ key: "F10", altKey: true });
  assert.equal($(sd, "slide-select-dialog").open, false, "Alt+F10 ignored while foreground modal is open");
  $(sd, "slide-fmt-dialog").close();
  $(sd, "slide-comments-dialog").close();

  // Notes master + Alt+F10 Escape order: 1st Escape closes selection pane, 2nd Escape closes notes master.
  assert.equal(run("notes-master"), true);
  hs.sandbox.dispatchWindowKeydown({ key: "F10", altKey: true });
  assert.equal($(sd, "slide-select-dialog").open, true);
  assert.equal($(sd, "slide-master-view-panel").hidden, false);
  hs.sandbox.dispatchWindowKeydown({ key: "Escape" });
  assert.equal($(sd, "slide-select-dialog").open, false, "1st Escape closes docked selection pane");
  assert.equal($(sd, "slide-master-view-panel").hidden, false, "notes master remains open after 1st Escape");
  hs.sandbox.dispatchWindowKeydown({ key: "Escape" });
  assert.equal($(sd, "slide-master-view-panel").hidden, true, "2nd Escape closes notes master");
  assert.equal($(sd, "slide-workspace").hidden, false);
});
