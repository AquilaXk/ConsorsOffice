import assert from "node:assert/strict";
import test from "node:test";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule } from "./test-support/modules.mjs";
import { openDemoDeck } from "./test-support/demo-fixtures.mjs";

const $ = (document, id) => document.getElementById(id);
const key = (sandbox, k, extra = {}) => sandbox.dispatchWindowKeydown({ key: k, ...extra });
const isShowing = (document) => !$(document, "slide-show-overlay").hidden;

async function openSlideModule() {
  const h = await createWorkspaceHarness();
  await openDemoDeck(h.document);
  switchModule(h.document, "SLIDE");
  await flushAsyncTurns();
  return h;
}

test("presenter view skips hidden slides and follows a repeating show", async () => {
  const { document, sandbox, host, userClick } = await openSlideModule();
  const deck = host.__CONSORSOFFICE_OFFICE_PRINT__.slideDeckState;
  deck[1].hidden = true;
  try {
    userClick($(document, "btn-slide-show"));
    key(sandbox, "p");
    assert.equal($(document, "slide-show-presenter").hidden, false);
    assert.match($(document, "slide-show-next").textContent, /대용량 문서/);
    assert.match($(document, "slide-show-notes").textContent, /핵심 메시지/);
    key(sandbox, "Escape");
  } finally {
    delete deck[1].hidden;
  }

  deck[0].showLoop = true;
  try {
    userClick($(document, "btn-slide-show"));
    key(sandbox, "End");
    key(sandbox, "p");
    assert.equal($(document, "slide-show-counter").textContent, "3 / 3");
    assert.match($(document, "slide-show-next").textContent, /연간 제품 전략/);
    key(sandbox, "ArrowRight");
    assert.equal($(document, "slide-show-counter").textContent, "1 / 3");
    assert.match($(document, "slide-show-title").textContent, /연간 제품 전략/);
    key(sandbox, "Escape");
  } finally {
    delete deck[0].showLoop;
  }
});

test("ending a show clears screen, presenter, chrome and timer state", async () => {
  const { document, sandbox, userClick, advanceTimers } = await openSlideModule();
  userClick($(document, "btn-slide-show"));
  key(sandbox, "p");
  key(sandbox, "b");
  assert.equal($(document, "slide-show-overlay").dataset.screen, "black");
  advanceTimers(5000);
  assert.equal($(document, "slide-show-timer").textContent, "00:05");

  key(sandbox, "Escape");
  const overlay = $(document, "slide-show-overlay");
  assert.equal(isShowing(document), false);
  assert.equal(overlay.dataset.screen, undefined);
  assert.equal(overlay.dataset.view, undefined);
  assert.equal($(document, "slide-show-viewport").children.length, 0);
  assert.equal($(document, "slide-show-presenter").hidden, true);
  assert.equal($(document, "slide-show-notes").textContent, "");
  assert.equal($(document, "slide-show-next").textContent, "");
  assert.equal($(document, "slide-show-timer").textContent, "00:00");
  assert.equal($(document, "slide-show-counter").textContent, "1 / 1");
  advanceTimers(10000);
  assert.equal($(document, "slide-show-timer").textContent, "00:00", "the timer stopped with the show");

  userClick($(document, "btn-slide-show"));
  assert.equal($(document, "slide-show-presenter").hidden, true, "a later show starts without the old presenter state");
  assert.equal($(document, "slide-show-overlay").dataset.screen, undefined);
  key(sandbox, "Escape");
});

test("leaving SLIDE for another module or restoring a snapshot ends the show and reading controls", async () => {
  const { document, sandbox, host, userClick } = await openSlideModule();
  userClick($(document, "btn-slide-show"));
  assert.equal(isShowing(document), true);
  switchModule(document, "DOC");
  await flushAsyncTurns();
  assert.equal(isShowing(document), false);
  assert.equal($(document, "slide-show-viewport").children.length, 0);

  switchModule(document, "SLIDE");
  await flushAsyncTurns();
  const run = (name) => host.__CONSORSOFFICE_SLIDE_RUN_ACT__(name);
  run("view-reading");
  key(sandbox, "p");
  assert.equal(isShowing(document), true);
  assert.equal($(document, "slide-show-overlay").dataset.view, "reading");
  assert.equal($(document, "status-reading-view").hidden, false);
  assert.equal($(document, "slide-show-presenter").hidden, false);

  const toDoc = host.__CONSORSOFFICE_CAPTURE_SNAPSHOT__();
  toDoc.activeModule = "DOC";
  await host.__CONSORSOFFICE_RESTORE_SNAPSHOT__(toDoc, null);
  await flushAsyncTurns();
  assert.equal(isShowing(document), false, "a restored snapshot does not keep the old show on top");
  assert.equal($(document, "slide-show-overlay").dataset.view, undefined);
  assert.equal($(document, "slide-show-overlay").getAttribute("aria-label"), "슬라이드 쇼");
  assert.equal($(document, "status-reading-view").hidden, true);
  assert.equal($(document, "status-reading-menu").hidden, true);
  assert.equal($(document, "slide-show-presenter").hidden, true);

  switchModule(document, "SLIDE");
  await flushAsyncTurns();
  userClick($(document, "btn-slide-show"));
  key(sandbox, "ArrowRight");
  assert.equal($(document, "slide-show-counter").textContent, "2 / 3");
  const replacement = host.__CONSORSOFFICE_CAPTURE_SNAPSHOT__();
  replacement.activeModule = "SLIDE";
  replacement.activeSlideIndex = 0;
  replacement.slides = [{ ...structuredClone(replacement.slides[0]), title: "새 문서 슬라이드", lower: "", notes: "새 노트" }];
  await host.__CONSORSOFFICE_RESTORE_SNAPSHOT__(replacement, null);
  await flushAsyncTurns();
  assert.equal(isShowing(document), false, "loading another presentation in SLIDE ends the old show");
  assert.equal($(document, "slide-show-viewport").children.length, 0);
  assert.match($(document, "slide-title-zone").textContent, /새 문서 슬라이드/);
});

test("malformed show sequences are refused and duplicate places stay legal", async () => {
  const { host } = await openSlideModule();
  const rules = host.__CONSORSOFFICE_SLIDE_SHOW_RULES__;
  assert.equal(rules.MAX_SHOW_SLIDES, 2000);
  assert.deepEqual(rules.normalizeShowSequence([2, 0, 2], 3), [2, 0, 2], "a slide may repeat in a custom show");
  for (const bad of [
    null,
    undefined,
    {},
    "0",
    [],
    [NaN],
    [Infinity],
    [-1],
    ["0"],
    [0.5],
    [true],
    [0, 3],
    Array(2),
    Array(rules.MAX_SHOW_SLIDES + 1).fill(0),
  ]) {
    assert.equal(rules.normalizeShowSequence(bad, 3), null, JSON.stringify(bad)?.slice(0, 32) || String(bad));
  }
  const timing = host.__CONSORSOFFICE_SHOW_TIMING__.waitFor;
  const state = { manual: false, loop: false, isLast: false };
  for (const bad of [true, "1000", [1000], {}, null, undefined, "", NaN, Infinity, -1]) {
    assert.equal(timing({ advanceAfterMs: bad }, state), 0, String(bad));
  }
  assert.equal(timing({ advanceAfterMs: 2500 }, state), 2500);
  assert.equal(timing({ advanceAfterMs: 9e15 }, state), 86_400_000);
});

test("show settings, notes and custom shows cross the wire; damaged timing types are dropped", async () => {
  const { document, host } = await openSlideModule();
  const ext = host.__CONSORSOFFICE_SLIDE_EXT__;
  const lists = host.__CONSORSOFFICE_SLIDE_LISTS__;
  const codec = host.__CONSORSOFFICE_SLIDE_CANVAS_CODEC__;
  const deck = host.__CONSORSOFFICE_OFFICE_PRINT__.slideDeckState;

  assert.deepEqual(ext.normalize({ advanceAfterMs: true }, new Set()), {});
  assert.deepEqual(ext.normalize({ advanceAfterMs: "3000" }, new Set()), {});
  assert.deepEqual(ext.normalize({ advanceAfterMs: [2500] }, new Set()), {});
  assert.deepEqual(ext.normalize({ advanceAfterMs: NaN }, new Set()), {});
  assert.deepEqual(ext.normalize({ advanceAfterMs: Infinity }, new Set()), {});
  assert.deepEqual(ext.normalize({ advanceAfterMs: -1 }, new Set()), {});
  assert.deepEqual(ext.normalize({ advanceAfterMs: 9e15 }, new Set()), { advanceAfterMs: 86400000 });
  assert.deepEqual(ext.normalize({ advanceAfterMs: 2500 }, new Set()), { advanceAfterMs: 2500 });

  lists.ensureUids(deck);
  deck[0].showLoop = true;
  deck[0].manualAdvance = true;
  deck[0].advanceAfterMs = 2500;
  deck[0].notes = "발표 노트";
  lists.setShows(deck, [{ name: "\u0000반복", uids: [deck[2].uid, deck[0].uid, deck[2].uid, "ghost"] }]);
  const wire = codec.serializeDeckPayload(deck, document, null);
  assert.equal(wire.showLoop, true);
  assert.equal(wire.manualAdvance, true);
  assert.equal(wire.slides[0].advanceAfterMs, 2500);
  assert.equal(wire.slides[0].notes, "발표 노트");
  assert.deepEqual(wire.customShows, [{ name: "반복", slides: [2, 0, 2] }]);
  assert.equal(JSON.stringify(wire).includes("uid"), false);

  const back = codec.hydrateDecodedDeck({
    showLoop: true,
    manualAdvance: "yes",
    aspect: "16:9",
    customShows: [{ name: "A", slides: [1, 99, "0", 1.5, -1, 1] }],
    slides: [
      { title: "1", bullets: [], notes: "n1", advanceAfterMs: "500" },
      { title: "2", bullets: [], advanceAfterMs: 1200 },
    ],
  }, () => ({}));
  assert.equal(back[0].showLoop, true);
  assert.equal(back[0].manualAdvance, undefined);
  assert.equal(back[0].advanceAfterMs, undefined);
  assert.equal(back[1].advanceAfterMs, 1200);
  assert.equal(back[0].notes, "n1");
  assert.deepEqual(lists.listsWire(back).customShows, [{ name: "A", slides: [1, 1] }]);
});
