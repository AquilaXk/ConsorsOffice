import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule } from "./test-support/modules.mjs";

// PD-918: SLIDE master, layout and placeholder contract: corrupt/bounded input, deck-wide inheritance,
// theme/background application, slide add/duplicate/delete state, internal JSON round trips and state reset.

const UI = (name) => fileURLToPath(new URL("../crates/consorsoffice-app/ui/" + name, import.meta.url));

function load(...parts) {
  const env = {};
  for (const part of parts) loadUiModule(UI(part), env);
  return env;
}

const $ = (document, id) => document.getElementById(id);
const run = (h, name) => h.host.__CONSORSOFFICE_SLIDE_RUN_ACT__(name);
const thumbs = (document) => Array.from(document.querySelectorAll("#slide-thumb-list .slide-thumb"));
const selectOption = (el, value) => {
  el.value = value;
  el.dispatchEvent(new Event("change", { bubbles: true }));
};

async function openSlide(win, extra = {}) {
  const h = await createWorkspaceHarness({ search: "?module=SLIDE&win=" + win, ...extra });
  await flushAsyncTurns(10);
  switchModule(h.document, "SLIDE");
  await flushAsyncTurns(6);
  return h;
}

test("corrupt master, placeholder, handout/notes and deck fields fail closed within bounds", () => {
  const env = load("slide-fx.js", "slide-ext.js", "slide-parity-ui.js", "slide-colors.js", "slide-themes.js");
  const ext = env.__CONSORSOFFICE_SLIDE_EXT__;
  const parity = env.__CONSORSOFFICE_SLIDE_PARITY__;
  const themes = env.__CONSORSOFFICE_SLIDE_THEMES__;

  for (const bad of [null, undefined, "", true, false, [], [40], {}, "abc", NaN, Infinity, -Infinity, Symbol("x"), 10n]) {
    assert.deepEqual(
      parity.normalizeMasterDefaults({ titleSizePt: bad, bodySizePt: bad, titleColor: "123456" }),
      { titleSizePt: 44, bodySizePt: 28, titleColor: "123456" },
      `master size fallback ${String(bad)}`,
    );
  }
  assert.equal(parity.normalizeMasterDefaults({ titleSizePt: "40", bodySizePt: "24.333" }), null, "numeric strings are rejected by the unified strict master size contract");
  assert.deepEqual(parity.normalizeMasterDefaults({ titleSizePt: 500, bodySizePt: -5 }), { titleSizePt: 144, bodySizePt: 6 });
  assert.deepEqual(parity.normalizeMasterDefaults({ titleColor: ["123456"], bodyColor: 123456 }), null);
  assert.deepEqual(ext.normalizeMasterPlaceholders({ title: "false", text: false, date: true, footer: 1 }), {
    title: true, text: false, date: true, slideNumber: false, footer: false,
  });

  const scheme = ext.normalizeScheme({ name: "Te\u0001st\u0085<", colors: Array(12).fill("#aabbcc") });
  assert.deepEqual(scheme, { name: "Test<", colors: Array(12).fill("AABBCC") });
  assert.equal(ext.normalizeScheme({ name: "x", colors: Array(12).fill(["AABBCC"]) }), null);
  assert.equal(ext.normalizeScheme({ name: "x", colors: Array(11).fill("AABBCC") }), null);
  assert.equal(ext.normalizeScheme({ name: "x", colors: Array(12).fill("GGGGGG") }), null);

  for (const bad of [true, false, [4], [], {}, NaN, Infinity, -Infinity, "abc", 5, 99, Symbol("x")]) {
    const hm = ext.normalizeHandoutMaster({ slidesPerPage: bad, backgroundHex: "123456" });
    assert.equal(hm?.slidesPerPage, 6, `handout count fallback ${String(bad)}`);
    assert.equal(hm?.backgroundHex, "123456");
  }
  for (const [value, want] of [[1, 1], [4, 4], ["9", 9], [" 6 ", 6]]) {
    const hm = ext.normalizeHandoutMaster({ slidesPerPage: value, showHeader: false });
    assert.equal(hm?.slidesPerPage, want, `handout count ${String(value)}`);
  }
  assert.equal(ext.normalizeHandoutMaster({ slidesPerPage: 4, backgroundHex: ["123456"] })?.backgroundHex, undefined);

  for (const bad of [null, undefined, "", true, false, [], [12], {}, NaN, Infinity, 5, 145, "abc", Symbol("x")]) {
    const nm = ext.normalizeNotesMaster({ landscape: true, fontSizePt: bad });
    assert.equal(nm?.fontSizePt, undefined, `notes size fallback ${String(bad)}`);
  }
  const notes = ext.normalizeNotesMaster({ landscape: true, fontSizePt: "12.345", font: "나눔\u0000<>\"&고딕", colorHex: "#aabbcc" });
  assert.deepEqual(notes, { landscape: true, font: "나눔고딕", fontSizePt: 12.35, colorHex: "AABBCC", showHeader: true, showDate: true, showFooter: true, showPageNumber: true });
  assert.equal(ext.normalizeNotesMaster({ landscape: true, fontSizePt: 72, colorHex: ["123456"] })?.colorHex, undefined);

  assert.equal(ext.normalizeHandoutFooter({ pageNumber: "true", header: 12, footer: ["x"], date: { kind: "bogus" } }), null);
  assert.deepEqual(
    ext.normalizeHandoutFooter({ header: " 머리글 ", footer: " 바닥글 ", pageNumber: true, date: { kind: "fixed", text: 123 } }),
    { date: { kind: "auto" }, header: "머리글", footer: "바닥글", pageNumber: true },
  );

  const many = Array.from({ length: 40 }, (_, i) => ({ kind: "textBox", id: "m-" + i, x: 1, y: 2, w: 30, h: 20, text: "t" }));
  const fields = ext.deckFields({
    masterElements: [
      null, "bad", [], { id: "dup", kind: "textbox" }, { id: "dup", kind: "shape" },
      { id: "chart", kind: "chart" }, ...many,
    ],
    masterPlaceholders: { title: false, text: true, date: "yes" },
    masterDefaults: { titleSizePt: null, bodySizePt: true, titleColor: "123456" },
  });
  assert.equal(fields.masterElements.length, 32);
  assert.equal(fields.masterElements[0].id, "dup");
  assert.equal(fields.masterElements[0].kind, "textbox");
  assert.equal(new Set(fields.masterElements.map((e) => e.id)).size, 32);
  assert.ok(fields.masterElements.every((e) => ["textBox", "textbox", "shape", "image"].includes(e.kind)));
  assert.deepEqual(fields.masterPlaceholders, { title: false, text: true, date: false, slideNumber: false, footer: false });
  assert.deepEqual(fields.masterDefaults, { titleSizePt: 44, bodySizePt: 28, titleColor: "123456" });
  assert.equal(ext.deckFields({ masterPlaceholders: { title: true, text: true } }).masterPlaceholders, undefined);
  assert.equal(ext.deckFields({ masterElements: "bad" }).masterElements, undefined);

  // Corrupt themes fail closed and leave the deck untouched; valid themes recolor body and master objects.
  const base = structuredClone(themes.THEMES.find((t) => t.id === "consorsoffice"));
  const deck = [
    { elements: [{ kind: "shape", fill: "4F5BD5", stroke: "7A5AF8" }], masterElements: [{ kind: "shape", fill: "4F5BD5", stroke: "7A5AF8" }], background: { kind: "picture", imageId: "img-1", mime: "image/png" } },
    { elements: [{ kind: "textbox", color: "7A5AF8" }] },
  ];
  const before = structuredClone(deck);
  const corruptThemes = [
    null, [], { ...base, colors: base.colors.slice(0, 11) },
    { ...base, colors: Array(12).fill(1) },
    { ...base, colors: base.colors.map((c, i) => (i === 4 ? "GGGGGG" : c)) },
    { ...base, background: { kind: "bogus" } },
    { ...base, background: { kind: "solid", color: "zzzzzz" } },
    { ...base, background: { kind: "gradient", from: "000000", to: "FFFFFF", angleDeg: Infinity } },
  ];
  for (const bad of corruptThemes) {
    assert.equal(themes.applyThemeToDeck(deck, bad), false, JSON.stringify(bad)?.slice(0, 80));
    assert.deepEqual(deck, before);
  }
  const ion = themes.THEMES.find((t) => t.id === "ion");
  assert.equal(themes.applyThemeToDeck(deck, ion), true);
  assert.deepEqual(deck[0].colorScheme, { name: ion.name, colors: [...ion.colors] });
  assert.deepEqual(deck[1].colorScheme, { name: ion.name, colors: [...ion.colors] });
  assert.equal(deck[0].elements[0].fill, ion.colors[4]);
  assert.equal(deck[0].elements[0].stroke, ion.colors[5]);
  assert.equal(deck[0].masterElements[0].fill, ion.colors[4]);
  assert.equal(deck[0].masterElements[0].stroke, ion.colors[5]);
  assert.equal(deck[1].elements[0].color, ion.colors[5]);
  assert.equal(deck[0].background.kind, "picture");
  assert.deepEqual(deck[1].background, { kind: "gradient", from: ion.background.from, to: ion.background.to, angleDeg: ion.background.angleDeg });
  assert.equal(deck[0].fontScheme.majorEa, ion.fonts.majorEa);
  assert.deepEqual(deck[0].masterDefaults, ion.masterDefaults);

  const keepBg = [{ background: { kind: "solid", color: "112233" }, elements: [{ kind: "shape", fill: "4F5BD5" }] }];
  assert.equal(themes.applyThemeToDeck(keepBg, ion, { applyBackground: false }), true);
  assert.deepEqual(keepBg[0].background, { kind: "solid", color: "112233" });
  assert.equal(keepBg[0].elements[0].fill, ion.colors[4]);
});

test("slide master state inherits on add/duplicate/delete and round-trips through internal JSON", async () => {
  const h = await openSlide("w-master-contract-inherit");
  const d = h.document;
  const canvas = h.host.__CONSORSOFFICE_SLIDE_CANVAS__;

  // A corrupt master record in deck state must not drive an unbounded loop or an invalid handout layout.
  canvas.currentSlide().handoutMaster = { slidesPerPage: 100000000, landscape: false, backgroundHex: "zzzz" };
  assert.equal(run(h, "handout-master"), true);
  await flushAsyncTurns(2);
  assert.equal($(d, "slide-hm-count").value, "6");
  h.host.__CONSORSOFFICE_SLIDE_HANDOUT__.setLayout("slides");
  selectOption($(d, "slide-hm-count"), "5");
  await flushAsyncTurns(2);
  assert.equal(h.host.__CONSORSOFFICE_SLIDE_HANDOUT__.layout(), "handout6");
  run(h, "view-sorter");
  await flushAsyncTurns(2);
  assert.equal($(d, "slide-master-view-panel").hidden, true);

  canvas.dialogs.openLayoutDialog();
  await flushAsyncTurns(2);
  $(d, "slide-master-title-sz").value = "38";
  $(d, "slide-master-title-color").value = "#123456";
  $(d, "slide-master-body-sz").value = "22";
  $(d, "slide-master-body-color").value = "#654321";
  $(d, "slide-master-ph-title").checked = true;
  $(d, "slide-master-ph-text").checked = false;
  $(d, "slide-master-ph-date").checked = true;
  $(d, "slide-master-ph-footer").checked = true;
  $(d, "slide-master-el-text").value = "머리글";
  h.userClick($(d, "btn-slide-master-add-text"));
  h.userClick($(d, "btn-slide-master-add-shape"));
  h.userClick($(d, "btn-slide-master-add-text"));
  let ids = canvas.currentSlide().masterElements.map((e) => e.id);
  assert.deepEqual(ids, ["m-tb-1", "m-sh-2", "m-tb-3"]);
  h.userClick(d.querySelector('#slide-master-el-list li[data-index="1"]'));
  h.userClick($(d, "btn-slide-master-del"));
  h.userClick($(d, "btn-slide-master-add-text"));
  ids = canvas.currentSlide().masterElements.map((e) => e.id);
  assert.equal(ids.length, 3);
  assert.equal(new Set(ids).size, 3, "master element ids stay unique after delete and add");
  assert.ok(ids.includes("m-tb-4"));
  h.userClick($(d, "btn-slide-layout-ok"));
  await flushAsyncTurns(4);

  const master = canvas.currentSlide();
  assert.deepEqual(master.masterDefaults, { titleSizePt: 38, bodySizePt: 22, titleColor: "123456", bodyColor: "654321" });
  assert.deepEqual(master.masterPlaceholders, { title: true, text: false, date: true, slideNumber: false, footer: true });
  assert.equal(master.masterElements.length, 3);

  // New slides from a title slide inherit the deck master fields and normalized layout.
  h.userClick($(d, "btn-add-slide"));
  await flushAsyncTurns(4);
  const second = canvas.currentSlide();
  assert.equal(second.layout, "titleAndContent");
  assert.deepEqual(second.masterDefaults, master.masterDefaults);
  assert.deepEqual(second.masterPlaceholders, master.masterPlaceholders);
  assert.deepEqual(second.masterElements.map((e) => e.id), master.masterElements.map((e) => e.id));

  // A non-title layout is inherited, and duplicate carves a copy with the same inherited deck state.
  selectOption($(d, "slide-layout-select"), "sectionHeader");
  await flushAsyncTurns(4);
  h.userClick($(d, "btn-add-slide"));
  await flushAsyncTurns(4);
  assert.equal(canvas.currentSlide().layout, "sectionHeader");
  h.userClick($(d, "btn-slide-duplicate"));
  await flushAsyncTurns(4);
  const copy = canvas.currentSlide();
  assert.deepEqual(copy.masterPlaceholders, master.masterPlaceholders);
  assert.deepEqual(copy.masterDefaults, master.masterDefaults);
  assert.equal(copy.masterElements.length, 3);
  h.userClick($(d, "btn-slide-delete"));
  await flushAsyncTurns(4);

  // Deleting the first slide keeps the deck-wide master state on the remaining slides.
  h.userClick(thumbs(d)[0]);
  await flushAsyncTurns(4);
  h.userClick($(d, "btn-slide-delete"));
  await flushAsyncTurns(4);
  const remaining = canvas.currentSlide();
  assert.deepEqual(remaining.masterDefaults, master.masterDefaults);
  assert.deepEqual(remaining.masterPlaceholders, master.masterPlaceholders);
  assert.equal(remaining.masterElements.length, 3);

  const codec = h.host.__CONSORSOFFICE_SLIDE_CANVAS_CODEC__;
  const payload = codec.serializeDeckPayload([remaining, structuredClone(remaining)], d, null);
  assert.deepEqual(payload.masterDefaults, remaining.masterDefaults);
  assert.deepEqual(payload.masterPlaceholders, remaining.masterPlaceholders);
  assert.equal(payload.masterElements.length, 3);
  const back = codec.hydrateDecodedDeck(JSON.parse(JSON.stringify(payload)), () => ({}));
  for (const slide of back) {
    assert.deepEqual(slide.masterDefaults, remaining.masterDefaults);
    assert.deepEqual(slide.masterPlaceholders, remaining.masterPlaceholders);
    assert.deepEqual(slide.masterElements.map((e) => e.id), remaining.masterElements.map((e) => e.id));
  }

  const hostile = codec.hydrateDecodedDeck(JSON.parse(JSON.stringify({
    aspect: "16:9",
    masterDefaults: { titleSizePt: null, bodySizePt: true, titleColor: ["123456"], bodyColor: "zzzzzz" },
    masterPlaceholders: { title: "false", text: true, date: true, footer: 1 },
    masterElements: [null, "x", { id: "bad", kind: "chart" }, ...Array.from({ length: 40 }, (_, i) => ({ kind: "shape", id: "m-" + i, x: 1, y: 1, w: 20, h: 20 }))],
    slides: [{ title: "x", bullets: [], layout: "bogus", elements: [] }],
  })), () => ({}));
  assert.equal(hostile.length, 1);
  assert.equal(hostile[0].layout, "titleAndContent");
  assert.equal(hostile[0].masterDefaults, undefined);
  assert.equal(hostile[0].masterElements.length, 32);
  assert.equal(new Set(hostile[0].masterElements.map((e) => e.id)).size, 32);
  assert.deepEqual(hostile[0].masterPlaceholders, { title: true, text: true, date: true, slideNumber: false, footer: false });
});

test("module switch resets master dialog and slide clipboard state, and opening another deck closes master view", async () => {
  const h = await openSlide("w-master-contract-state");
  const d = h.document;
  const canvas = h.host.__CONSORSOFFICE_SLIDE_CANVAS__;

  canvas.currentSlide().masterElements = [{ id: "m-sh-1", kind: "shape", x: 10, y: 10, w: 80, h: 30, shapeType: "rect", fill: "4F5BD5", stroke: "7A5AF8", text: "" }];
  canvas.dialogs.openLayoutDialog();
  await flushAsyncTurns(2);
  h.userClick(d.querySelector('#slide-master-el-list li[data-index="0"]'));
  assert.equal(d.querySelector("#slide-master-el-list li").getAttribute("aria-selected"), "true");
  h.userClick($(d, "slide-layout-dialog").querySelector("[data-dialog-close]"));

  // Theme application recolors the master element together with slide objects.
  assert.equal(run(h, "theme-gallery"), true);
  const ion = h.host.__CONSORSOFFICE_SLIDE_THEMES__.THEMES.find((t) => t.id === "ion");
  h.userClick($(d, "eo-theme-popup").querySelector('.eo-theme-tile[data-theme-id="ion"]'));
  assert.equal(canvas.currentSlide().masterElements[0].fill, ion.colors[4]);
  assert.equal(canvas.currentSlide().masterElements[0].stroke, ion.colors[5]);

  // Copy a slide, leave the module, come back: the stale slide clipboard is gone.
  const openMenu = () => thumbs(d)[0].dispatchEvent({ type: "contextmenu", clientX: 20, clientY: 20, target: thumbs(d)[0], preventDefault() {}, bubbles: true });
  openMenu();
  h.userClick(d.querySelector('#slide-context-menu [data-slide-action="copy"]'));
  assert.equal(thumbs(d).length, 1);
  switchModule(d, "DOC");
  await flushAsyncTurns(4);
  switchModule(d, "SLIDE");
  await flushAsyncTurns(4);
  openMenu();
  h.userClick(d.querySelector('#slide-context-menu [data-slide-action="paste"]'));
  await flushAsyncTurns(4);
  assert.equal(thumbs(d).length, 1, "clipboard does not leak across module switch");
  assert.match($(d, "status-command-feedback").textContent, /붙여넣을 슬라이드가 없습니다/);

  // Reopening the layout dialog starts with no selected master object.
  canvas.dialogs.openLayoutDialog();
  await flushAsyncTurns(2);
  assert.equal(d.querySelector('#slide-master-el-list li[aria-selected="true"]'), null);
  assert.equal($(d, "btn-slide-master-del").disabled, true);
  h.userClick($(d, "slide-layout-dialog").querySelector("[data-dialog-close]"));

  // A module switch also closes the handout master view and restores the workspace.
  assert.equal(run(h, "handout-master"), true);
  await flushAsyncTurns(2);
  assert.equal($(d, "slide-master-view-panel").hidden, false);
  switchModule(d, "DOC");
  await flushAsyncTurns(4);
  assert.equal($(d, "slide-master-view-panel").hidden, true);
  assert.equal($(d, "slide-workspace").hidden, false);
});

test("opening another presentation closes an active master view and resets deck state", async () => {
  const h = await openSlide("w-master-contract-open", {
    tauriInvoke: async (cmd, args) => {
      if (cmd === "get_workspace_bootstrap") {
        return JSON.stringify({ platform: "macOS", shortcutModifier: "⌘", sheetSessions: false, openTabs: [] });
      }
      if (cmd === "convert_document_format") {
        const req = JSON.parse(args.payload);
        if (req.action === "decode") {
          return JSON.stringify({
            status: "OK", module: "SLIDE", format: "pptx", kind: "slides", itemCount: 1, warnings: [],
            aspect: "16:9", orientation: "landscape",
            slides: [{ title: "새 문서 슬라이드", bullets: ["항목"], notes: "", layout: "titleAndContent", transition: "none", elements: [] }],
          });
        }
      }
      return JSON.stringify({ status: "ok" });
    },
  });
  const d = h.document;
  assert.equal(run(h, "handout-master"), true);
  await flushAsyncTurns(2);
  assert.equal($(d, "slide-master-view-panel").hidden, false);
  const opened = await h.sandbox.__CONSORSOFFICE_WORKSPACE_API__.openDocumentFromBytes("other.pptx", new TextEncoder().encode("pptx"));
  await flushAsyncTurns(30);
  assert.equal(opened.ok, true);
  assert.equal($(d, "slide-master-view-panel").hidden, true);
  assert.equal($(d, "slide-workspace").hidden, false);
  assert.equal(h.host.__CONSORSOFFICE_SLIDE_CANVAS__.currentSlide().title, "새 문서 슬라이드");
});
