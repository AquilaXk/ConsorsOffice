import test from "node:test";
import assert from "node:assert/strict";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { makeFixtureFile, pickFile } from "./test-support/fixture-files.mjs";
import { switchModule, studioItem } from "./test-support/modules.mjs";

const byId = (h, id) => h.document.getElementById(id);
const cell = (h, ref) => h.document.querySelector(`#pane-sheet td[data-cell="${ref}"]`);
const act = (h, name) => h.document.querySelector(`[data-sheet-act="${name}"]`);

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

function makeThmxPayload(name, majorFont, minorFont, colors) {
  const xml = `<?xml version="1.0" encoding="UTF-8"?><a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="${name}"><a:themeElements><a:clrScheme name="C">${
    ["dk1", "lt1", "dk2", "lt2", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6", "hlink", "folHlink"]
      .map((s, i) => `<a:${s}><a:srgbClr val="${colors[i]}"/></a:${s}>`)
      .join("")
  }</a:clrScheme><a:fontScheme name="F"><a:majorFont><a:latin typeface="Arial"/><a:font script="Hang" typeface="${majorFont}"/></a:majorFont><a:minorFont><a:latin typeface="Arial"/><a:ea typeface="${minorFont}"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>`;
  const prefix = new TextEncoder().encode("EOTHMX:");
  const body = new TextEncoder().encode(xml);
  const out = new Uint8Array(prefix.length + body.length);
  out.set(prefix, 0);
  out.set(body, prefix.length);
  let bin = "";
  for (const b of out) bin += String.fromCodePoint(b);
  return { u8: out, base64: globalThis.btoa(bin) };
}

const SAMPLE_COLORS = [
  "111827", "F9FAFB", "1F2937", "E5E7EB", "2563EB", "DC2626", "059669", "D97706", "7C3AED", "0D9488", "0284C7", "9333EA",
];

test("PD-489 parse_thmx offline RPC & fail-closed rejection", async () => {
  const h = await createWorkspaceHarness();
  const rpc = h.host.__CONSORSOFFICE_CREATE_OFFLINE_RPC__({ getActiveModule: () => "DOC" });
  const { base64 } = makeThmxPayload("바다 테마", "나눔고딕", "본고딕", SAMPLE_COLORS);
  const ok = await rpc.convert_document_format(JSON.stringify({ action: "parse_thmx", sourceBase64: base64 }));
  assert.equal(ok.status, "ok");
  assert.equal(ok.theme.name, "바다 테마");
  assert.equal(ok.theme.colors.length, 12);
  assert.equal(ok.theme.colors[4], "#2563EB");
  assert.equal(ok.theme.majorFont, "나눔고딕");
  assert.equal(ok.theme.minorFont, "본고딕");

  assert.throws(
    () => rpc.convert_document_format(JSON.stringify({ action: "parse_thmx", sourceBase64: globalThis.btoa("not-a-thmx") })),
  );
});

test("PD-489 Sheet·Slide·Doc external .thmx import UI + swatch tiles + 1-step undo", async () => {
  const h = await createWorkspaceHarness();
  const thmx = makeThmxPayload("외부테마", "나눔고딕", "바탕", SAMPLE_COLORS);

  // Sheet theme dialog has swatch gallery & browse button and imports .thmx in 1 undo step
  switchModule(h.document, "SHEET");
  await flushAsyncTurns(4);
  h.userClick(act(h, "sheet-theme"));
  await flushAsyncTurns(4);
  const sheetPopup = byId(h, "eo-theme-popup");
  assert.equal(sheetPopup.hidden, false);
  assert.equal(sheetPopup.querySelectorAll(".eo-theme-tile").length >= 8, true, "visual swatch tiles rendered");
  const sheetDots = [...sheetPopup.querySelectorAll(".eo-theme-dot")];
  assert.ok(sheetDots.length >= 48 && sheetDots.every((dot) => /^#[0-9A-F]{6}$/i.test(dot.style.getPropertyValue("--dialog-swatch"))), "sheet theme dots carry their swatch colours");
  h.host.__CONSORSOFFICE_SHEET_THEME__.openOptions();
  await flushAsyncTurns(4);
  assert.ok(byId(h, "btn-sheet-theme-browse"), "sheet theme browse button exists");
  await h.host.__CONSORSOFFICE_SHEET_THEME__.importThmxBytes(thmx.u8);
  await flushAsyncTurns(4);
  assert.deepEqual(
    h.host.__CONSORSOFFICE_SHEET_TABLE_STYLE__.getTheme(),
    ["f9fafb", "111827", "e5e7eb", "1f2937", "2563eb", "dc2626", "059669", "d97706", "7c3aed", "0d9488", "0284c7", "9333ea"],
  );
  assert.equal(h.host.__CONSORSOFFICE_SHEET_DEFAULT_FONT__.get()?.name, "바탕");
  h.document.querySelector('[data-studio-menu-cmd="studio-undo"]').click();
  await flushAsyncTurns(6);
  assert.equal(h.host.__CONSORSOFFICE_SHEET_TABLE_STYLE__.getTheme(), null);

  // Slide theme dialog has swatch gallery & browse button and imports .thmx in 1 undo step
  switchModule(h.document, "SLIDE");
  await flushAsyncTurns(4);
  const slideCanvas = h.host.__CONSORSOFFICE_SLIDE_CANVAS__;
  const box = slideCanvas.addElement({ kind: "shape", x: 50, y: 50, w: 120, h: 80, fill: "4F5BD5" });
  await h.host.__CONSORSOFFICE_SLIDE_RUN_ACT__("theme-gallery");
  await flushAsyncTurns(4);
  const slidePopup = byId(h, "eo-theme-popup");
  assert.equal(slidePopup.hidden, false);
  assert.equal(slidePopup.querySelectorAll(".eo-theme-tile").length >= 8, true, "slide visual swatch tiles rendered");
  const slideDots = [...slidePopup.querySelectorAll(".eo-theme-dot")];
  assert.ok(slideDots.length >= 48 && slideDots.every((dot) => /^#[0-9A-F]{6}$/i.test(dot.style.getPropertyValue("--dialog-swatch"))), "slide theme dots carry their swatch colours");
  h.host.__CONSORSOFFICE_SLIDE_THEMES_UI__.openOptions();
  await flushAsyncTurns(4);
  assert.ok(byId(h, "btn-slide-theme-browse"), "slide theme browse button exists");
  await h.host.__CONSORSOFFICE_SLIDE_THEMES_UI__.importThmxBytes(thmx.u8);
  await flushAsyncTurns(4);
  assert.equal(slideCanvas.currentSlide().colorScheme?.name, "외부테마");
  assert.equal(slideCanvas.currentSlide().fontScheme?.majorEa, "나눔고딕");
  assert.equal(slideCanvas.getElements().find((e) => e.id === box.id).fill, "2563EB");
  h.document.querySelector('[data-studio-menu-cmd="studio-undo"]').click();
  await flushAsyncTurns(6);
  assert.equal(slideCanvas.currentSlide().colorScheme, undefined);

  // Doc design dialog has swatch gallery & browse button and imports .thmx in 1 undo step
  switchModule(h.document, "DOC");
  await flushAsyncTurns(4);
  const h1 = h.document.createElement("h1");
  h1.textContent = "제목";
  byId(h, "doc-editor").appendChild(h1);
  h.userClick(studioItem(h.document, "doc-design"));
  await flushAsyncTurns(4);
  const docPopup = byId(h, "eo-theme-popup");
  assert.equal(docPopup.hidden, false, "doc theme command opens the reference popup");
  assert.ok(docPopup.querySelectorAll(".eo-theme-tile").length >= 8, "doc visual swatch tiles rendered");
  const docDots = [...docPopup.querySelectorAll(".eo-theme-dot")];
  assert.ok(docDots.length >= 48 && docDots.every((dot) => /^#[0-9A-F]{6}$/i.test(dot.style.getPropertyValue("--dialog-swatch"))), "doc theme dots carry their swatch colours");
  h.host.__CONSORSOFFICE_DOC_DESIGN__.openOptions();
  await flushAsyncTurns(4);
  assert.ok(byId(h, "btn-doc-design-browse"), "doc theme browse button exists");
  await h.host.__CONSORSOFFICE_DOC_DESIGN__.importThmxBytes(thmx.u8);
  await flushAsyncTurns(4);
  const wordMeta = h.host.__CONSORSOFFICE_SAVE_DOC_META__.wordMetaPayload(byId(h, "doc-editor").dataset.eoWordMeta);
  assert.equal(wordMeta.docTheme?.name, "외부테마");
  assert.equal(wordMeta.docTheme?.majorFont, "나눔고딕");
  assert.equal(wordMeta.docTheme?.minorFont, "바탕");
  h.document.querySelector('[data-studio-menu-cmd="studio-undo"]').click();
  await flushAsyncTurns(6);
  const afterUndo = h.host.__CONSORSOFFICE_SAVE_DOC_META__.wordMetaPayload(byId(h, "doc-editor").dataset.eoWordMeta);
  assert.equal(afterUndo.docTheme, undefined);
});

test("PD-489 Sheet Error Check 3 non-error rules + options persistence + save roundtrip", async () => {
  const storage = memoryStorage();
  const h = await createWorkspaceHarness({ localStorage: storage });
  switchModule(h.document, "SHEET");
  await flushAsyncTurns(6);
  await pickFile(h.document, makeFixtureFile("err.xlsx", {
    sheets: [{
      name: "Sheet1",
      cells: [
        { ref: "A1", raw: "10" }, { ref: "B1", raw: "20" }, { ref: "C1", raw: "=SUM(A1:B1)" },
        { ref: "A2", raw: "15" }, { ref: "B2", raw: "25" }, { ref: "C2", raw: "=A2*B2" }, // inconsistent formula
        { ref: "A3", raw: "30" }, { ref: "B3", raw: "40" }, { ref: "C3", raw: "=SUM(A3:B3)" },
        { ref: "D1", raw: "123", t: "s" }, // number stored as text
        { ref: "E1", raw: "5" }, { ref: "E2", raw: "6" }, { ref: "E3", raw: "7" },
        { ref: "E4", raw: "=SUM(E1:E2)" }, // omits adjacent E3
      ],
    }],
  }));
  await flushAsyncTurns(10);

  cell(h, "A1").focus();
  h.userClick(act(h, "error-check"));
  await flushAsyncTurns(6);
  const seenKinds = [];
  for (let i = 0; i < 6; i += 1) {
    seenKinds.push(byId(h, "sheet-errcheck-kind").textContent);
    h.userClick(byId(h, "btn-sheet-errcheck-next"));
  }
  assert.ok(seenKinds.some((k) => k.includes("일관성 없는 수식")), seenKinds.join(","));
  assert.ok(seenKinds.some((k) => k.includes("텍스트로 저장된 숫자")), seenKinds.join(","));
  assert.ok(seenKinds.some((k) => k.includes("인접 셀을 생략하는 수식")), seenKinds.join(","));

  // Options toggle persists in localStorage
  h.userClick(byId(h, "btn-sheet-errcheck-options"));
  assert.equal(byId(h, "sheet-errcheck-opts-dialog").open, true);
  byId(h, "sheet-errcheck-opt-number-text").checked = false;
  h.userClick(byId(h, "btn-sheet-errcheck-opts-ok"));
  assert.ok(storage.getItem("consorsoffice.sheet.error-check-rules"));
  h.userClick(byId(h, "btn-sheet-errcheck-options"));
  byId(h, "sheet-errcheck-opt-number-text").checked = true;
  h.userClick(byId(h, "btn-sheet-errcheck-opts-ok"));

  // Ignore current and verify layout retains ignoredErrors
  h.userClick(byId(h, "btn-sheet-errcheck-ignore"));
  const layout = h.host.__CONSORSOFFICE_SHEET_LAYOUT__.getAll();
  assert.ok(Array.isArray(layout.Sheet1?.ignoredErrors) && layout.Sheet1.ignoredErrors.length >= 1);
});

test("PD-489 Formula Eval underlines next part, italicizes previous result, summarizes arrays up to 8", async () => {
  const h = await createWorkspaceHarness();
  switchModule(h.document, "SHEET");
  await flushAsyncTurns(6);
  await pickFile(h.document, makeFixtureFile("eval.xlsx", {
    sheets: [{
      name: "Sheet1",
      cells: [
        { ref: "A1", raw: "2" },
        { ref: "A2", raw: "3" },
        { ref: "B1", raw: "=A1+A2" },
        { ref: "C1", raw: "=B1*4" },
      ],
    }],
  }));
  await flushAsyncTurns(10);
  cell(h, "C1").focus();
  h.userClick(act(h, "formula-eval"));
  await flushAsyncTurns(4);
  assert.equal(byId(h, "sheet-evalformula-box").querySelector("u").textContent, "B1");
  assert.equal(byId(h, "sheet-evalformula-box").querySelector("em"), null);
  h.userClick(byId(h, "btn-sheet-evalformula-step"));
  await flushAsyncTurns(8);
  assert.equal(byId(h, "sheet-evalformula-box").querySelector("u").textContent, "5*4");
  assert.equal(byId(h, "sheet-evalformula-box").querySelector("em").textContent, "5");
  h.userClick(byId(h, "btn-sheet-evalformula-step"));
  await flushAsyncTurns(8);
  assert.equal(byId(h, "sheet-evalformula-box").querySelector("em").textContent, "20");

  // Direct array formatting contract check (2x2 and >8 ellipsis)
  const stepsApi = h.host.__CONSORSOFFICE_SHEET_FORMULA_STEPS__;
  assert.equal(stepsApi.formatArraySummary(2, 2, ["1", "2", "3", "4"]), "{1,2;3,4}");
  assert.equal(
    stepsApi.formatArraySummary(1, 10, ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"]),
    "{1,2,3,4,5,6,7,8,…}",
  );
});

test("PD-489 Watch Window right docking toggle, non-modal Ctrl+Z/Escape, persistence", async () => {
  const h = await createWorkspaceHarness();
  switchModule(h.document, "SHEET");
  await flushAsyncTurns(6);
  await pickFile(h.document, makeFixtureFile("watch.xlsx", {
    sheets: [{ name: "Sheet1", cells: [{ ref: "A1", raw: "10" }] }],
    watchList: [{ sheet: "Sheet1", ref: "A1" }],
  }));
  await flushAsyncTurns(10);

  h.userClick(act(h, "watch-window"));
  const dlg = byId(h, "sheet-watch-dialog");
  assert.equal(dlg.open, true);
  assert.equal(byId(h, "sheet-watch-list").children.length, 1, "hydrated watchList from file");
  assert.deepEqual(h.host.__CONSORSOFFICE_SHEET_WATCH_INSTANCE__.saveField(), { watchList: [{ sheet: "Sheet1", ref: "A1" }] });

  // Toggle right docking
  h.userClick(byId(h, "btn-sheet-watch-dock"));
  assert.equal(dlg.classList.contains("sheet-watch-docked"), true);

  // Foreground modal present -> Escape does NOT close watch window; without modal -> Escape closes watch window
  h.userClick(byId(h, "btn-sheet-watch-add"));
  assert.equal(byId(h, "sheet-watch-add-dialog").open, true);
  h.sandbox.dispatchWindowKeydown({ key: "Escape" });
  assert.equal(dlg.open, true, "foreground modal prevents watch window Escape close");
  byId(h, "sheet-watch-add-dialog").close();

  // Ctrl+Z & native menu unblocked while docked watch window is open
  assert.equal(h.host.__CONSORSOFFICE_NATIVE_MENU__("edit:undo"), true);
  h.sandbox.dispatchWindowKeydown({ key: "Escape" });
  assert.equal(dlg.open, false, "Escape closes non-modal docked watch window");
});

test("PD-489 Solver UI exposes Evolutionary method and AllDifferent relation + Slide Compare object partial merge", async () => {
  const h = await createWorkspaceHarness();
  switchModule(h.document, "SHEET");
  await flushAsyncTurns(4);
  h.userClick(act(h, "solver"));
  const methodOpts = [...byId(h, "sheet-solver-method").querySelectorAll("option")];
  const relOpts = [...byId(h, "sheet-solver-c-rel").querySelectorAll("option")];
  assert.ok(methodOpts.some((o) => o.value === "evolutionary" && o.textContent.includes("진화")));
  assert.ok(relOpts.some((o) => o.value === "dif" && o.textContent.includes("차이값")));
  byId(h, "sheet-solver-dialog").close();

  // Slide Compare object-level partial merge
  switchModule(h.document, "SLIDE");
  await flushAsyncTurns(4);
  await pickFile(h.document, makeFixtureFile("cur.pptx", {
    slides: [
      {
        title: "1장",
        elements: [
          { id: "sh1", kind: "shape", x: 10, y: 10, w: 100, h: 50, text: "유지" },
          { id: "sh2", kind: "textbox", x: 10, y: 100, w: 100, h: 50, text: "이전" },
        ],
      },
    ],
  }));
  await flushAsyncTurns(6);
  const sc = h.host.__CONSORSOFFICE_SLIDE_CANVAS__;
  const tgtSlide = {
    title: "1장",
    elements: [
      { id: "sh1", kind: "shape", x: 10, y: 10, w: 100, h: 50, text: "유지" },
      { id: "sh2", kind: "textbox", x: 10, y: 100, w: 100, h: 50, text: "새내용" },
      { id: "sh3", kind: "shape", x: 200, y: 10, w: 80, h: 80, text: "추가개체" },
    ],
  };
  const cmpBytes = new TextEncoder().encode("EOFIXTURE:" + JSON.stringify({ slides: [tgtSlide] }));
  h.host.__CONSORSOFFICE_SLIDE_RUN_ACT__("slide-compare");
  const cmp = h.host.__CONSORSOFFICE_SLIDE_COMPARE__;
  const diff = await cmp.compareBytes("other.pptx", cmpBytes);
  assert.equal(diff.entries[0].kind, "modified");
  assert.ok(diff.entries[0].objectDiffs.length >= 2);
  // Deselect sh2 modification, keep only sh3 addition checked, then merge in 1 undo step
  const cbs = [...h.document.querySelectorAll('#slide-compare-list input[data-slide-obj-key]')];
  assert.ok(cbs.length >= 2);
  const modCb = cbs.find((c) => c.dataset.slideObjKey.includes("sh2") || c.parentElement.textContent.includes("이전"));
  assert.ok(modCb);
  modCb.checked = false;
  modCb.dispatchEvent({ type: "change", bubbles: true });
  byId(h, "btn-slide-compare-merge").click();
  await flushAsyncTurns(4);
  const mergedEls = sc.currentSlide().elements;
  assert.equal(mergedEls.find((e) => e.id === "sh2").text, "이전", "unchecked object change was not merged");
  assert.ok(mergedEls.find((e) => e.id === "sh3" || e.text === "추가개체"), "checked addition was merged");
  h.document.querySelector('[data-studio-menu-cmd="studio-undo"]').click();
  await flushAsyncTurns(4);
  assert.equal(sc.currentSlide().elements.length, 2, "object partial merge reverts in 1 undo step");

  // Object matching without id: index + kind fallback merges only selected objects
  const fallbackDiff = cmp.diffDecks(
    [{ title: "T", elements: [{ kind: "shape", text: "A" }, { kind: "textbox", text: "B" }] }],
    [{ title: "T", elements: [{ kind: "shape", text: "A2" }, { kind: "textbox", text: "B2" }] }],
  );
  assert.equal(fallbackDiff.entries[0].objectDiffs.length, 2);
  const partialOnlyB = cmp.mergeSelectedEntries(
    [{ title: "T", elements: [{ kind: "shape", text: "A" }, { kind: "textbox", text: "B" }] }],
    fallbackDiff.entries,
    new Set([0]),
    new Map([[0, new Set([fallbackDiff.entries[0].objectDiffs[1].key])]]),
  );
  assert.equal(partialOnlyB[0].elements[0].text, "A", "unselected fallback-matched shape kept");
  assert.equal(partialOnlyB[0].elements[1].text, "B2", "selected fallback-matched textbox merged");

  // Malicious / invalid .thmx rejected fail-closed in UI helper without mutating theme
  await assert.rejects(() => h.host.__CONSORSOFFICE_DOC_DESIGN__.importThmxBytes(new Uint8Array([1, 2, 3])));
});

test("PD-489 regressions: slide partial-merge Set identity, watch rename/delete/undo/escape/leave, ignoredErrors remap, sparse SUM, scientific notation, custom .thmx reopen", async () => {
  // 1a & 1b. Slide partial merge Set identity across slide uncheck/recheck cycles
  const h1 = await createWorkspaceHarness();
  switchModule(h1.document, "SLIDE");
  await flushAsyncTurns(4);
  await pickFile(h1.document, makeFixtureFile("cmp-set.pptx", {
    slides: [
      {
        title: "1장",
        elements: [
          { id: "sh2", kind: "textbox", x: 10, y: 100, w: 100, h: 50, text: "이전" },
        ],
      },
    ],
  }));
  await flushAsyncTurns(6);
  const sc = h1.host.__CONSORSOFFICE_SLIDE_CANVAS__;
  const cmp = h1.host.__CONSORSOFFICE_SLIDE_COMPARE__;
  const tgtBytes = new TextEncoder().encode("EOFIXTURE:" + JSON.stringify({
    slides: [{
      title: "1장",
      elements: [
        { id: "sh2", kind: "textbox", x: 10, y: 100, w: 100, h: 50, text: "새내용" },
        { id: "sh3", kind: "shape", x: 200, y: 10, w: 80, h: 80, text: "추가개체" },
      ],
    }],
  }));
  h1.host.__CONSORSOFFICE_SLIDE_RUN_ACT__("slide-compare");
  await cmp.compareBytes("tgt.pptx", tgtBytes);
  const slideCb1 = h1.document.querySelector('#slide-compare-list input[data-slide-merge-idx="0"]');
  assert.ok(slideCb1);
  // Scenario (1): uncheck slide -> recheck ONLY sh3 -> partial merge merges ONLY sh3
  slideCb1.checked = false;
  slideCb1.dispatchEvent({ type: "change", bubbles: true });
  const addCb1 = [...h1.document.querySelectorAll('#slide-compare-list input[data-slide-obj-key]')]
    .find((c) => c.parentElement.textContent.includes("추가개체"));
  assert.ok(addCb1);
  addCb1.checked = true;
  addCb1.dispatchEvent({ type: "change", bubbles: true });
  assert.equal(slideCb1.checked, true);
  assert.equal(slideCb1.indeterminate, true);
  byId(h1, "btn-slide-compare-merge").click();
  await flushAsyncTurns(4);
  assert.equal(sc.currentSlide().elements.find((e) => e.id === "sh2").text, "이전");
  assert.ok(sc.currentSlide().elements.some((e) => e.text === "추가개체"));
  h1.document.querySelector('[data-studio-menu-cmd="studio-undo"]').click();
  await flushAsyncTurns(4);
  assert.equal(sc.currentSlide().elements.length, 1);

  // Scenario (2): uncheck slide -> recheck slide -> uncheck ALL objects -> nothing merged
  h1.host.__CONSORSOFFICE_SLIDE_RUN_ACT__("slide-compare");
  await cmp.compareBytes("tgt.pptx", tgtBytes);
  const slideCb2 = h1.document.querySelector('#slide-compare-list input[data-slide-merge-idx="0"]');
  slideCb2.checked = false;
  slideCb2.dispatchEvent({ type: "change", bubbles: true });
  slideCb2.checked = true;
  slideCb2.dispatchEvent({ type: "change", bubbles: true });
  for (const ocb of h1.document.querySelectorAll('#slide-compare-list input[data-slide-obj-key]')) {
    ocb.checked = false;
    ocb.dispatchEvent({ type: "change", bubbles: true });
  }
  assert.equal(slideCb2.checked, false);
  assert.equal(byId(h1, "btn-slide-compare-merge").disabled, true);
  assert.equal(sc.currentSlide().elements.length, 1);
  assert.equal(sc.currentSlide().elements[0].text, "이전");
  byId(h1, "slide-compare-dialog").close();

  // #3 & #4. Watch Window rename/undo/redo/delete save roundtrip + cell-edit Escape + module-leave timer cleanup
  const saves = [];
  const { sandbox: offlineBox } = await createWorkspaceHarness();
  const cat = offlineBox.__CONSORSOFFICE_RIBBON_CATALOG__;
  const offlineRpc = offlineBox.__CONSORSOFFICE_CREATE_OFFLINE_RPC__({
    getActiveModule: () => "SHEET",
    ribbonCategoryTools: cat.RIBBON_CATEGORY_TOOLS,
    ribbonStyleLabels: cat.RIBBON_STYLE_LABELS,
    contextualToolBadges: cat.CONTEXTUAL_TOOL_BADGES,
    moduleSpecs: cat.MODULE_SPECS,
    localRibbonState: cat.createDefaultRibbonState(),
  });
  const h2 = await createWorkspaceHarness({
    testIpc(cmd, payloadStr) {
      if (cmd === "convert_document_format") {
        const body = JSON.parse(payloadStr);
        if (body.targetFormat === "xlsx" && Array.isArray(body.sheets)) saves.push(body);
      }
      return offlineRpc[cmd](payloadStr);
    },
  });
  switchModule(h2.document, "SHEET");
  await flushAsyncTurns(6);
  await pickFile(h2.document, makeFixtureFile("watch-sync.xlsx", {
    sheets: [
      { name: "Sheet1", cells: [{ ref: "A1", raw: "10" }] },
      { name: "Sheet2", cells: [{ ref: "B2", raw: "20" }] },
    ],
    watchList: [{ sheet: "Sheet1", ref: "A1" }, { sheet: "Sheet2", ref: "B2" }],
  }));
  await flushAsyncTurns(10);

  const watchInst = h2.host.__CONSORSOFFICE_SHEET_WATCH_INSTANCE__;
  const tab1 = h2.document.querySelector('#sheet-tab-bar .sheet-tab-btn[data-sheet-tab="Sheet1"]');
  tab1.dispatchEvent({ type: "dblclick", target: tab1 });
  const tabInput = h2.document.querySelector("#sheet-tab-bar .sheet-tab-edit");
  tabInput.value = "매출";
  tabInput.dispatchEvent({ type: "keydown", key: "Enter", target: tabInput });
  await flushAsyncTurns(20);
  assert.deepEqual(watchInst.saveField(), { watchList: [{ sheet: "매출", ref: "A1" }, { sheet: "Sheet2", ref: "B2" }] });

  // Undo sheet rename -> watch reverts to Sheet1
  h2.userClick(studioItem(h2.document, "studio-undo"));
  await flushAsyncTurns(20);
  assert.deepEqual(watchInst.saveField(), { watchList: [{ sheet: "Sheet1", ref: "A1" }, { sheet: "Sheet2", ref: "B2" }] });

  // Redo sheet rename -> watch moves back to 매출
  h2.userClick(studioItem(h2.document, "studio-redo"));
  await flushAsyncTurns(20);
  assert.deepEqual(watchInst.saveField(), { watchList: [{ sheet: "매출", ref: "A1" }, { sheet: "Sheet2", ref: "B2" }] });

  // Delete Sheet2 -> watch drops Sheet2 item and workbook save payload only holds live sheets
  const tab2 = h2.document.querySelector('#sheet-tab-bar .sheet-tab-btn[data-sheet-tab="Sheet2"]');
  tab2.dispatchEvent({ type: "contextmenu", target: tab2, clientX: 40, clientY: 700 });
  h2.userClick(h2.document.querySelector('#sheet-tab-menu [data-tab-act="delete"]'));
  await flushAsyncTurns(10);
  h2.userClick(byId(h2, "btn-sheet-tab-delete-ok"));
  await flushAsyncTurns(20);
  assert.deepEqual(watchInst.saveField(), { watchList: [{ sheet: "매출", ref: "A1" }] });
  h2.userClick(studioItem(h2.document, "studio-save"));
  await flushAsyncTurns(20);
  assert.deepEqual(saves.at(-1).watchList, [{ sheet: "매출", ref: "A1" }]);

  // Cell edit Escape stops propagation / prevents Watch Window close; module leave closes Watch Window & clears timers
  let guardPrevent = false;
  h2.host.addEventListener("keydown", (e) => {
    if (guardPrevent && e.key === "Escape") e.preventDefault();
  });
  let clearCount = 0;
  const origClear = h2.host.clearTimeout;
  h2.host.clearTimeout = (id) => {
    if (id !== null && id !== undefined) clearCount += 1;
    return origClear(id);
  };
  let bubbledCellEsc = false;
  h2.document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") bubbledCellEsc = true;
  });

  h2.userClick(act(h2, "watch-window"));
  await flushAsyncTurns(4);
  const watchDlg = byId(h2, "sheet-watch-dialog");
  assert.equal(watchDlg.open, true);
  const a1 = cell(h2, "A1");
  a1.focus();
  a1.dispatchEvent({ type: "keydown", key: "F2", target: a1 });
  const cellEscNotDefaulted = a1.dispatchEvent({ type: "keydown", key: "Escape", target: a1, bubbles: true });
  assert.equal(cellEscNotDefaulted, false, "cell edit Escape calls preventDefault");
  assert.equal(bubbledCellEsc, false, "cell edit Escape stops propagation before document/window");
  guardPrevent = true;
  h2.sandbox.dispatchWindowKeydown({ key: "Escape" });
  assert.equal(watchDlg.open, true, "defaultPrevented Escape does not close Watch Window");
  guardPrevent = false;
  const beforeClearCount = clearCount;
  switchModule(h2.document, "DOC");
  await flushAsyncTurns(4);
  assert.equal(watchDlg.open, false, "leaving SHEET closes Watch Window");
  assert.ok(clearCount > beforeClearCount, "leaving SHEET clears pending Watch Window refresh timer");
  h2.host.clearTimeout = origClear;

  // #5. sheet-layout applyEdit remaps and deletes ignoredErrors sqref cleanly
  const layoutApi = h2.host.__CONSORSOFFICE_SHEET_LAYOUT__;
  layoutApi.setIgnoredErrors("매출", [
    { sqref: "A2 B2:B4 D10", evalError: true, numberStoredAsText: true },
    { sqref: "A1", formula: true },
  ]);
  layoutApi.applyEdit("매출", { axis: "row", op: "insert", at: 2, count: 2 });
  assert.deepEqual(layoutApi.ignoredErrorsOf("매출").map((e) => e.sqref), ["A4 B4:B6 D12", "A1"]);
  layoutApi.applyEdit("매출", { axis: "row", op: "delete", at: 4, count: 1 });
  assert.deepEqual(layoutApi.ignoredErrorsOf("매출").map((e) => e.sqref), ["B4:B5 D11", "A1"]);
  layoutApi.applyEdit("매출", { axis: "col", op: "delete", at: 1, count: 1 });
  assert.deepEqual(layoutApi.ignoredErrorsOf("매출").map((e) => e.sqref), ["A4:A5 C11"]);

  // #6. Sparse omittedNeighbor (=SUM(A1:A1000000)) & scientific notation consistency (1E5, 2.5e-3)
  const errCheck = h2.host.__CONSORSOFFICE_SHEET_ERROR_CHECK__;
  const sparseScan = errCheck.scan(
    {
      A1: { value: "10" },
      A1000001: { value: "20" },
      B1: { value: "10", formula: "=SUM(A1:A1000000)" },
      C1: { value: "100010", formula: "=1E5+A1" },
      C2: { value: "100000", formula: "=1E5+A2" },
      C3: { value: "100000", formula: "=1E5+A3" },
      D1: { value: "10.0025", formula: "=2.5e-3+A1" },
      D2: { value: "0.0025", formula: "=2.5e-3+A2" },
      D3: { value: "0.0025", formula: "=2.5e-3+A3" },
    },
    (ref) => {
      const m = /^([A-Za-z]+)(\d+)$/.exec(String(ref || "").toUpperCase());
      if (!m) return null;
      let col = 0;
      for (const ch of m[1]) col = col * 26 + (ch.charCodeAt(0) - 64);
      return { row: Number(m[2]), col };
    },
    [],
  );
  assert.deepEqual(sparseScan.errors, [{ ref: "B1", row: 1, col: 2, error: "인접 셀을 생략하는 수식", flagKey: "formulaRange" }]);

  // #7. Doc Design & Sheet Theme dialogs retain custom imported .thmx on reopen & OK re-apply
  const thmx = makeThmxPayload("커스텀테마", "나눔고딕", "바탕", SAMPLE_COLORS);
  switchModule(h2.document, "DOC");
  await flushAsyncTurns(4);
  h2.userClick(studioItem(h2.document, "doc-design"));
  await flushAsyncTurns(4);
  await h2.host.__CONSORSOFFICE_DOC_DESIGN__.importThmxBytes(thmx.u8);
  await flushAsyncTurns(4);
  h2.userClick(studioItem(h2.document, "doc-design"));
  await flushAsyncTurns(4);
  assert.equal(byId(h2, "eo-theme-popup").querySelector('.eo-theme-tile[aria-pressed="true"]')?.dataset.themeId, "custom");
  h2.host.__CONSORSOFFICE_DOC_DESIGN__.openOptions();
  await flushAsyncTurns(4);
  assert.equal(byId(h2, "doc-design-theme").value, "custom");
  assert.equal(byId(h2, "doc-design-colors").value, "custom");
  h2.userClick(byId(h2, "btn-doc-design-ok"));
  await flushAsyncTurns(4);
  const wordAfterReopen = h2.host.__CONSORSOFFICE_SAVE_DOC_META__.wordMetaPayload(byId(h2, "doc-editor").dataset.eoWordMeta);
  assert.equal(wordAfterReopen.docTheme?.name, "커스텀테마");
  assert.equal(wordAfterReopen.docTheme?.colors?.[4], "2563EB");

  switchModule(h2.document, "SHEET");
  await flushAsyncTurns(4);
  h2.userClick(act(h2, "sheet-theme"));
  await flushAsyncTurns(4);
  await h2.host.__CONSORSOFFICE_SHEET_THEME__.importThmxBytes(thmx.u8);
  await flushAsyncTurns(4);
  h2.userClick(act(h2, "sheet-theme"));
  await flushAsyncTurns(4);
  assert.equal(byId(h2, "eo-theme-popup").querySelector('.eo-theme-tile[aria-pressed="true"]')?.dataset.themeId, "custom");
  h2.host.__CONSORSOFFICE_SHEET_THEME__.openOptions();
  await flushAsyncTurns(4);
  assert.equal(byId(h2, "sheet-theme-preset").value, "custom");
  assert.equal(byId(h2, "sheet-theme-colors").value, "custom");
  h2.userClick(byId(h2, "btn-sheet-theme-ok"));
  await flushAsyncTurns(4);
  assert.equal(h2.host.__CONSORSOFFICE_SHEET_TABLE_STYLE__.getTheme()?.[4], "2563eb");
});
