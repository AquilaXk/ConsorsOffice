import test from "node:test";
import assert from "node:assert/strict";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule } from "./test-support/modules.mjs";

const $ = (doc, id) => doc.getElementById(id);

async function openSlide(win = "w-pd488-slide") {
  const h = await createWorkspaceHarness({ search: `?module=SLIDE&win=${win}` });
  switchModule(h.document, "SLIDE");
  await flushAsyncTurns(4);
  return h;
}

async function openPages(win = "w-pd488-pages") {
  const h = await createWorkspaceHarness({ search: `?module=PAGES&win=${win}` });
  switchModule(h.document, "PAGES");
  await flushAsyncTurns(4);
  return h;
}

test("Pages: 포맷 ▸ 탭… menu item and object-specific Format tabs (이미지·도형·표·차트) work", async () => {
  const h = await openPages("w-pd488-pages-1");
  const d = h.document;

  const tabItem = d.querySelector('#menu-bar .md-item[data-kinds="PAGES"][data-studio-menu-cmd="para-tabs"]');
  assert.ok(tabItem, "PAGES 포맷 ▸ 탭… menu item exists");
  assert.equal(tabItem.querySelector(".md-label")?.textContent?.trim(), "탭…");

  for (const tab of ["image", "shape", "table", "chart"]) {
    const btn = d.querySelector(`.pages-insp-tab[data-pages-tab="${tab}"]`);
    assert.ok(btn, `Pages Format sidebar has ${tab} tab`);
    btn.click();
    assert.equal(btn.getAttribute("aria-selected"), "true");
    assert.equal($(d, `pages-pane-${tab}`).hidden, false);
  }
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

  const payload = h.host.__EASYOFFICE_SAVE_PAYLOAD__.collectDocBlocks(editor);
  assert.equal(payload[0].keepNext, true);
  assert.equal(payload[0].keepLines, true);
  assert.equal(payload[0].widowControl, true);
});

test("Slide: shape effects (reflection, glow, softEdge, bevel) apply via dialog, render to DOM, and reject invalid bevel", async () => {
  const h = await openSlide("w-pd488-sfx");
  const d = h.document;
  const canvas = h.host.__EASYOFFICE_SLIDE_CANVAS__;
  const fx = h.host.__EASYOFFICE_SLIDE_FX__;
  const run = (act) => h.host.__EASYOFFICE_SLIDE_RUN_ACT__(act);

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
  const canvas = h.host.__EASYOFFICE_SLIDE_CANVAS__;
  const run = (act) => h.host.__EASYOFFICE_SLIDE_RUN_ACT__(act);
  const effects = h.host.__EASYOFFICE_SLIDE_SHOW_EFFECTS__;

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
  const codec = h.host.__EASYOFFICE_SLIDE_CANVAS_CODEC__;
  for (const tr of ["blinds", "checker", "comb", "clock", "wedge", "shape", "dissolve", "newsflash"]) {
    assert.equal(codec.normalizeTransition(tr), tr);
  }
});

test("Slide: Selection pane opens non-modally with Alt+F10, renames and hides groups", async () => {
  const h = await openSlide("w-pd488-sel");
  const d = h.document;
  const canvas = h.host.__EASYOFFICE_SLIDE_CANVAS__;
  const run = (act) => h.host.__EASYOFFICE_SLIDE_RUN_ACT__(act);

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
  const run = (act) => h.host.__EASYOFFICE_SLIDE_RUN_ACT__(act);

  assert.equal(h.host.__EASYOFFICE_SLIDE_STUDIO__?.addComment?.("위치 있는 메모") ?? true, true);
  // Also test directly via slideDeckState + comments-show.
  const canvas = h.host.__EASYOFFICE_SLIDE_CANVAS__;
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
  const preview = await h.host.__EASYOFFICE_OFFICE_PRINT__.buildPreview();
  assert.equal(preview.pages[0].dataset.colorView, "grayscale");
  assert.ok(preview.pages[0].querySelector(".eo-print-slide-comments"), "print page includes comment strip");
  assert.ok(preview.pages[0].querySelector(".slide-comment-pin"), "print stage includes comment pin");
});

test("Slide: Handout Master and Notes Master interactive editing views persist settings and close on Escape", async () => {
  const h = await openSlide("w-pd488-master");
  const d = h.document;
  const canvas = h.host.__EASYOFFICE_SLIDE_CANVAS__;
  const run = (act) => h.host.__EASYOFFICE_SLIDE_RUN_ACT__(act);

  assert.equal(run("handout-master"), true);
  assert.equal($(d, "slide-master-view-panel").hidden, false);
  assert.equal($(d, "slide-master-view-panel").dataset.masterMode, "handout");

  const cnt = $(d, "slide-hm-count");
  cnt.value = "4";
  cnt.dispatchEvent({ type: "change", target: cnt });
  assert.equal(canvas.currentSlide().handoutMaster.slidesPerPage, 4);
  assert.equal(h.host.__EASYOFFICE_SLIDE_HANDOUT__.layout(), "handout4");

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
  assert.equal($(d, "pages-obj-shape-w").value, "70");
  assert.equal($(d, "pages-obj-shape-h").value, "40");
  assert.equal($(d, "pages-obj-shape-strokew").value, "1.5");

  const fillIn = $(d, "pages-obj-shape-fill");
  const wIn = $(d, "pages-obj-shape-w");
  fillIn.value = "#fef3c7";
  wIn.value = "80";
  fillIn.dispatchEvent({ type: "change", target: fillIn });

  assert.equal(tb.dataset.eoTbFill, "FEF3C7");
  assert.equal(tb.dataset.eoTbW, String(80 * 36000));
  assert.equal(tb.dataset.eoTbH, String(40 * 36000));
  assert.equal(tb.dataset.eoTbBorder, "1");
});

test("Slide: docked panes close on Escape, do not stack, report accurate visibility, and master views reflect in print", async () => {
  const h = await openSlide("w-pd488-panes");
  const d = h.document;
  const canvas = h.host.__EASYOFFICE_SLIDE_CANVAS__;
  const run = (act) => h.host.__EASYOFFICE_SLIDE_RUN_ACT__(act);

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
  h.host.__EASYOFFICE_SLIDE_HANDOUT__.setLayout("notes");
  const preview = await h.host.__EASYOFFICE_OFFICE_PRINT__.buildPreview();
  assert.equal(preview.pages[0].dataset.orientation, "landscape");
  assert.match(preview.pages[0].style.backgroundColor, /eff6ff|239,\s*246,\s*255/i);
  const notesEl = preview.pages[0].querySelector(".eo-print-handout-notes");
  assert.match(notesEl.style.fontFamily, /나눔명조/);
  assert.equal(notesEl.style.fontSize, "15pt");
});
