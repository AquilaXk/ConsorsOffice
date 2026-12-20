import test from "node:test";
import assert from "node:assert/strict";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";

async function makeHarness() {
  const ctx = await createWorkspaceHarness();
  return { window: ctx.host, document: ctx.document, userClick: ctx.userClick };
}

test("Sheet PD-483: indent, vertical text rotation 255, compound borders, special-select direct, equation gallery, analysis 19 tools", async () => {
  const { window, document, userClick } = await makeHarness();
  const look = window.__CONSORSOFFICE_SHEET_LOOK__;
  assert.ok(look, "sheet look helper loaded");

  // 1. Indent normalization & Fail-Closed bounds (out-of-range rejected to 0)
  assert.equal(look.normIndent(0), 0);
  assert.equal(look.normIndent(5), 5);
  assert.equal(look.normIndent(15), 15);
  assert.equal(look.normIndent(99), 0);
  assert.equal(look.normIndent(-3), 0);
  assert.equal(look.normIndent("bad"), 0);

  // 2. Vertical text rotation 255 normalization & Fail-Closed bounds
  assert.equal(look.normRot(255), 255);
  assert.equal(look.normRot(45), 45);
  assert.equal(look.normRot(-45), -45);
  assert.equal(look.normRot(254), 0);
  assert.equal(look.normRot(999), 0);
  assert.equal(look.normRot(-999), 0);

  // 3. Sheet Analysis dialog contains all 19 Analysis ToolPak tools
  window.__CONSORSOFFICE_ACTIVATE_MODULE__?.("SHEET");
  await flushAsyncTurns(10);
  const analysisBtn = document.querySelector('[data-sheet-act="data-analysis"]');
  assert.ok(analysisBtn, "data-analysis menu item exists");
  userClick(analysisBtn);
  await flushAsyncTurns(6);
  const toolSelect = document.getElementById("sheet-analysis-tool");
  assert.ok(toolSelect, "#sheet-analysis-tool exists");
  const toolValues = Array.from(toolSelect.querySelectorAll("option")).map((o) => o.value);
  assert.equal(toolValues.length, 19, `expected 19 analysis tools, got ${toolValues.length}`);
  for (const needed of [
    "anovaTwoReplication",
    "anovaTwoWithoutReplication",
    "fourier",
    "randomNumber",
    "rankPercentile",
    "sampling",
    "zTest",
  ]) {
    assert.ok(toolValues.includes(needed), `missing analysis tool: ${needed}`);
  }

  // 4. Sheet equation gallery presets (6 presets + ink + new)
  const sheetActs = new Set(Array.from(document.querySelectorAll("[data-sheet-act]")).map((el) => el.dataset.sheetAct));
  for (const act of [
    "insert-equation-preset-circle-area",
    "insert-equation-preset-binomial",
    "insert-equation-preset-fourier",
    "insert-equation-preset-pythagorean",
    "insert-equation-preset-quadratic",
    "insert-equation-preset-taylor",
    "insert-equation-ink",
    "insert-equation",
  ]) {
    assert.ok(sheetActs.has(act), `missing sheet equation action: ${act}`);
  }

  // 5. Sheet find & select direct items
  for (const act of [
    "special-formulas",
    "special-notes",
    "special-condfmt",
    "special-constants",
    "special-validation",
  ]) {
    assert.ok(sheetActs.has(act), `missing special-select action: ${act}`);
  }

  // 6. Sheet direction (6 options) + compound borders (6 presets) + indent buttons
  const lookActs = new Set(Array.from(document.querySelectorAll("[data-sheet-look]")).map((el) => el.dataset.sheetLook));
  for (const act of [
    "rot-ccw", "rot-cw", "rot-vertical", "rot-up", "rot-down",
    "border-thick-outer", "border-bottom-double", "border-bottom-thick",
    "border-top-bottom", "border-top-thick-bottom", "border-top-double-bottom",
    "indent-inc", "indent-dec",
  ]) {
    assert.ok(lookActs.has(act), `missing sheet look action: ${act}`);
  }

  // 7. Toolbar indent icons exist in icon registry (no runtime throw)
  const icons = window.__CONSORSOFFICE_ICONS__;
  assert.ok(icons?.ICONS?.["indent-increase"], "indent-increase icon exists");
  assert.ok(icons?.ICONS?.["indent-decrease"], "indent-decrease icon exists");
});

test("Doc PD-483: xref paragraph numbers, image flip/free-rotate, compare combine, document inspector privacy removal", async () => {
  const { window, document } = await makeHarness();
  const editor = document.getElementById("doc-editor");
  assert.ok(editor, "#doc-editor exists");

  // 1. Cross-reference paragraph numbers on nested <ol><li>
  const fields = window.__CONSORSOFFICE_DOC_WORD_FIELDS__;
  assert.ok(fields?.computeNumberedItems, "computeNumberedItems exported");
  editor.replaceChildren();
  const ol = document.createElement("ol");
  const li1 = document.createElement("li");
  li1.appendChild(document.createTextNode("첫째 항목"));
  const subOl = document.createElement("ol");
  const li11 = document.createElement("li");
  li11.appendChild(document.createTextNode("하위 항목"));
  subOl.appendChild(li11);
  li1.appendChild(subOl);
  const li2 = document.createElement("li");
  li2.appendChild(document.createTextNode("둘째 항목"));
  ol.appendChild(li1);
  ol.appendChild(li2);
  editor.appendChild(ol);

  const numbered = fields.computeNumberedItems(editor);
  assert.deepEqual(
    numbered.items.map((x) => [x.number, x.text]),
    [["1.", "첫째 항목"], ["1.1.", "하위 항목"], ["2.", "둘째 항목"]],
  );
  assert.ok(fields.xrefTypes(editor).some((t) => t.value === "numbered"));
  assert.deepEqual(fields.xrefKinds("numbered"), ["단락 번호", "단락 텍스트", "페이지 번호", "위/아래"]);

  // Bookmark on li11 + REF \r field updates live when item order changes
  const bmStart = document.createElement("span");
  bmStart.dataset.eoBookmarkStart = "_RefNum1";
  const bmEnd = document.createElement("span");
  bmEnd.dataset.eoBookmarkEnd = "_RefNum1";
  li11.insertBefore(bmStart, li11.firstChild);
  li11.appendChild(bmEnd);
  const refField = document.createElement("span");
  refField.className = "eo-field-code";
  refField.dataset.eoFieldCode = "REF _RefNum1 \\r \\h";
  refField.textContent = "old";
  const p = document.createElement("p");
  p.appendChild(refField);
  editor.appendChild(p);
  assert.equal(fields.updateFields(editor), 1);
  assert.equal(refField.textContent, "1.1.");

  // 2. Image flipH / flipV + arbitrary rotation in doc-word-model
  const model = window.__CONSORSOFFICE_DOC_WORD_MODEL__;
  const img = document.createElement("img");
  img.className = "doc-inline-image";
  img.dataset.eoImageRotation = "37";
  img.dataset.eoImageFlipH = "1";
  img.dataset.eoImageFlipV = "1";
  const layout = model.imageLayoutOf(img);
  assert.equal(layout.rotation, 37);
  assert.equal(layout.flipH, true);
  assert.equal(layout.flipV, true);
  assert.equal(model.imageVisual(layout).transform, "rotate(37deg) scaleX(-1) scaleY(-1)");
  const flags = model.imageFlags(img);
  assert.equal(flags.rotation, 37);
  assert.equal(flags.flipH, true);
  assert.equal(flags.flipV, true);

  // 3. Compare Combine applies diff lines as tracked <ins>/<del> revisions while keeping meta sections
  const compare = window.__CONSORSOFFICE_DOC_COMPARE__;
  assert.ok(compare?.combineIntoDocument, "combineIntoDocument exported");
  editor.replaceChildren();
  const p0 = document.createElement("p");
  p0.textContent = "원본 문단";
  const hf = document.createElement("section");
  hf.dataset.eoHf = "header";
  hf.textContent = "머리글";
  editor.appendChild(p0);
  editor.appendChild(hf);
  const env = {
    module: "DOC",
    document,
    editor,
    runs: { withUndo: (fn) => fn() },
    invokeIpc: async () =>
      JSON.stringify({
        summary: { added: 1, removed: 1, unchanged: 1 },
        lines: [
          { kind: "unchanged", text: "동일 문단" },
          { kind: "removed", text: "삭제 문단" },
          { kind: "added", text: "추가 문단" },
        ],
      }),
  };
  compare.openDialog(env);
  // Seed lastResult via compareBytes and combine
  return compare.compareBytes("v2.docx", new Uint8Array([1, 2, 3]), env).then((parsed) => {
    assert.ok(parsed);
    assert.equal(document.getElementById("btn-doc-compare-combine")?.disabled, false);
    assert.equal(compare.combineIntoDocument(env), true);
    assert.equal(editor.querySelectorAll("ins[data-eo-rev-id]").length, 1);
    assert.equal(editor.querySelectorAll("del[data-eo-rev-id]").length, 1);
    assert.equal(editor.querySelectorAll("section[data-eo-hf]").length, 1, "header preserved after combine");

    // 4. Document Inspector detects & removes hidden props, comments/revisions, header/footer/watermark
    const lint = window.__CONSORSOFFICE_LAYOUT_LINT__;
    const meta = window.__CONSORSOFFICE_SAVE_DOC_META__;
    editor.dataset.eoWordMeta = meta.packWordMeta({
      props: { title: "기밀", author: "홍길동" },
      watermark: "대외비",
    });
    editor.dataset.eoWatermarkText = "대외비";
    const cSec = document.createElement("section");
    cSec.dataset.eoComments = "";
    const art = document.createElement("article");
    art.textContent = "검토 메모";
    cSec.appendChild(art);
    editor.appendChild(cSec);

    const beforePrivacy = lint.inspectDocPrivacy(editor);
    assert.equal(beforePrivacy.find((x) => x.key === "props").count, 2);
    assert.equal(beforePrivacy.find((x) => x.key === "review").count, 3); // 1 comment + 2 rev IDs
    assert.equal(beforePrivacy.find((x) => x.key === "hfWatermark").count, 2); // 1 hf + 1 watermark

    assert.equal(lint.removeDocPrivacy("props", editor), true);
    assert.equal(lint.removeDocPrivacy("review", editor), true);
    assert.equal(lint.removeDocPrivacy("hfWatermark", editor), true);

    const afterPrivacy = lint.inspectDocPrivacy(editor);
    assert.deepEqual(afterPrivacy.map((x) => x.count), [0, 0, 0]);
    assert.equal(editor.querySelectorAll("section[data-eo-hf]").length, 0);
    assert.equal(editor.querySelectorAll("section[data-eo-comments]").length, 0);
    assert.equal(editor.querySelectorAll("ins[data-eo-rev-id], del[data-eo-rev-id]").length, 0);
  });
});

test("Pages & Slide PD-483: Pages custom styles + pagination/border controls; Slide shape in/out, text shadow, variants 4-axis", async () => {
  const { window, document } = await makeHarness();

  // 1. Pages: format-styles and para-border allowed in Pages mode, pagination controls exist & toggle attributes
  const editor = document.getElementById("doc-editor");
  editor.dataset.eoDocFlavor = "pages";
  editor.replaceChildren();
  const p = document.createElement("p");
  p.textContent = "페이지스 문단";
  editor.appendChild(p);
  assert.ok(document.getElementById("btn-pages-insp-styles-manage"), "Pages style manage button exists");
  assert.ok(document.getElementById("btn-pages-insp-para-border"), "Pages para border button exists");
  for (const id of ["pages-insp-page-before", "pages-insp-keep-next", "pages-insp-keep-lines", "pages-insp-widow"]) {
    assert.ok(document.getElementById(id), `Pages pagination checkbox ${id} exists`);
  }
  const tocSb = window.__CONSORSOFFICE_PAGES_TOC_SIDEBAR__;
  assert.equal(tocSb.setPaginationFlag(document, "eoBreak", "page", (b, on) => { b.style.breakBefore = on ? "page" : ""; }, true), true);
  assert.equal(p.dataset.eoBreak, "page");
  assert.equal(tocSb.setPaginationFlag(document, "eoKeepNext", "1", (b, on) => { b.style.breakAfter = on ? "avoid" : ""; }, true), true);
  assert.equal(p.dataset.eoKeepNext, "1");

  // 2. Slide shape animation inward vs outward keyframes & normalize
  const ext = window.__CONSORSOFFICE_SLIDE_EXT__;
  const fx = window.__CONSORSOFFICE_SLIDE_SHOW_EFFECTS__;
  const normOut = ext.normalize(
    { anims: [{ target: "t1", class: "entrance", effect: "shape", option: 0, direction: "out", start: "onClick", durationMs: 500, delayMs: 0 }] },
    new Set(["t1"]),
  );
  assert.equal(normOut.anims[0].direction, "out");
  // Transition direction still rejects "out" Fail-Closed
  const normBadTr = ext.normalize({ transitionDir: "out" }, new Set());
  assert.equal(normBadTr.transitionDir, undefined);

  const kfIn = fx.keyframes({ class: "entrance", effect: "shape", option: 0, direction: "in" }, "", { width: 100, height: 100 });
  const kfOut = fx.keyframes({ class: "entrance", effect: "shape", option: 0, direction: "out" }, "", { width: 100, height: 100 });
  assert.notDeepEqual(kfIn, kfOut, "inward and outward shape keyframes differ");
  assert.match(kfIn[8].maskImage, /transparent/);
  assert.match(kfOut[8].maskImage, /#000.*transparent/);

  // 3. Slide text shadow quick toggle exists in menu & WordArt controller
  assert.ok(document.querySelector('[data-slide-act="text-shadow"]'), "Slide text-shadow menu item exists");
  let updatedPatch = null;
  const fakeCanvas = {
    getSelectedElement: () => ({ id: "tb1", kind: "textbox", text: "제목" }),
    updateElement: (_id, patch) => { updatedPatch = patch; },
    getElements: () => [],
  };
  const waCtrl = window.__CONSORSOFFICE_CREATE_SLIDE_WORDART__({ document, pushUndoSnapshot: () => {} }, fakeCanvas);
  assert.equal(waCtrl.run("text-shadow"), true);
  assert.ok(updatedPatch?.wordArt?.shadow, "text-shadow toggle enabled shadow");

  // 4. Slide variants dialog has all 4 controls (color, font, effect, background style) & applies them
  assert.ok(document.getElementById("slide-colors-effects"), "variant effects select exists");
  assert.ok(document.getElementById("slide-colors-bg"), "variant background style select exists");
  const colorsMath = window.__CONSORSOFFICE_SLIDE_COLORS_MATH__;
  assert.equal(colorsMath.EFFECT_PRESETS.length, 5);
  assert.equal(colorsMath.BG_STYLE_PRESETS.length, 9);
  const slide = { elements: [{ id: "s1", kind: "shape", outline: { color: "000000", widthPt: 1 } }] };
  colorsMath.applyEffectPresetToSlide(slide, colorsMath.EFFECT_PRESETS[4]);
  assert.equal(slide.elements[0].outline.widthPt, 2.25);
  assert.ok(slide.elements[0].shadow, "intense effect applied shadow to shape");
});
