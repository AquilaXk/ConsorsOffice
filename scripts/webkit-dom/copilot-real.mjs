import assert from "node:assert/strict";
import { acceptChange, acceptChangeAnimated, acceptChangeReplayed, askCopilot, beginAcceptPlayback, finishAcceptPlayback, finishPlay, undoLast } from "./copilot.mjs";

// The copilot's pointer works the real controls of the app (PD-392): it presses real elements with real events and types a character at a
// time, and the app's own handlers make the change. Every scenario here measures, in a real WebKit with real layout:
//   (1) the coordinate the pointer pressed is inside the target element's rectangle,
//   (2) the press reached the app's handler (the handler's own side effect shows: the focused cell, the open menu, the paragraph's DOM),
//   (3) the text arrives one character at a time (a frame in the middle holds a part of it),
//   (4) the final document equals what the internal path makes of the same answer (a second page with reduced motion runs that path),
//   (5) one undo restores the document,
//   (6) a failure in the middle (an injected one) ends in the internal path with the same final result.

export const TICK = { timeout: 20000 };

const rectOfEl = (page, selector) => page.$eval(selector, (el) => {
  const r = window.__CONSORSOFFICE_ZOOM__?.screenRect?.(el) ?? el.getBoundingClientRect();
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
});

async function setZoom(page, percent) {
  await page.evaluate((p) => window.__CONSORSOFFICE_ZOOM__.apply(p), percent);
  await page.waitForFunction((p) => {
    const app = document.getElementById("app");
    if (app?.dataset.module === "SLIDE") {
      const slide = document.getElementById("slide-stage-box");
      return p === 100 ? !slide.style.getPropertyValue("--slide-scale") : slide.style.getPropertyValue("--slide-scale") === String(p / 100);
    }
    return document.querySelector(".canvas-stage")?.style.zoom === `${p}%`;
  }, percent);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}

async function protoBoxOf(page, selector) {
  const box = await page.locator(selector).first().boundingBox();
  assert.ok(box && box.width > 0 && box.height > 0, `protocol boundingBox exists for ${selector}`);
  return { left: box.x, top: box.y, right: box.x + box.width, bottom: box.y + box.height, width: box.width, height: box.height };
}

/** Waits until one of the pointer's selection boxes sits on the top-left of the target rect. */
async function waitForSelectionAt(page, selector) {
  const rect = await rectOfEl(page, selector);
  await page.waitForFunction((value) => Array.from(document.querySelectorAll("#eo-copilot-cursor-layer .eo-copilot-selection")).some((node) => {
    const r = node.getBoundingClientRect();
    return Math.abs(r.left - value.left) < 3 && Math.abs(r.top - value.top) < 3;
  }), rect, TICK);
}

/** Waits until a selection box or the typing caret is inside the target element's rectangle. */
async function waitForMarkInside(page, selector) {
  const rect = await rectOfEl(page, selector);
  await page.waitForFunction((value) => {
    const marks = [
      ...document.querySelectorAll("#eo-copilot-cursor-layer .eo-copilot-selection"),
      ...Array.from(document.querySelectorAll("#eo-copilot-cursor-layer .eo-copilot-text-caret")).filter((el) => !el.hidden),
    ];
    return marks.some((node) => {
      const r = node.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.left >= value.left - 12 && r.left <= value.right + 12 && r.top >= value.top - 12 && r.top <= value.bottom + 12;
    });
  }, rect, TICK);
}

/** Records the events the pointer sends (they are not trusted): the press coordinates with the target's rectangle, and the typed characters. */
export const probe = (page) => page.evaluate(() => {
  const log = (window.__realLog = []);
  const types = ["pointerdown", "mousedown", "pointerup", "mouseup", "click", "dblclick", "contextmenu", "keydown", "beforeinput", "input", "keyup"];
  for (const type of types) {
    document.addEventListener(type, (event) => {
      // The text of an editable area comes in through the browser's own insert command, whose events are trusted: those two are kept too.
      if (event.isTrusted && type !== "beforeinput" && type !== "input") return;
      const r = typeof event.target?.getBoundingClientRect === "function"
        ? (window.__CONSORSOFFICE_ZOOM__?.screenRect?.(event.target) ?? event.target.getBoundingClientRect())
        : null;
      log.push({ type, x: event.clientX, y: event.clientY, key: event.key ?? null, data: event.data ?? null, tag: event.target?.tagName, cmd: event.target?.closest?.("[data-studio-menu-cmd]")?.dataset.studioMenuCmd || "", act: event.target?.closest?.("[data-sheet-act]")?.dataset.sheetAct || "", numFmt: event.target?.closest?.("[data-sheet-numfmt]")?.dataset.sheetNumfmt || "", ribbon: event.target?.closest?.(".eo-ribbon-btn, .eo-shape-tile")?.getAttribute("aria-label") || "", id: event.target?.closest?.("[id]")?.id || "", rect: r ? { left: r.left, top: r.top, right: r.right, bottom: r.bottom } : null });
    }, true);
  }
});

export const eventLog = (page) => page.evaluate(() => window.__realLog);

/** `page.waitForFunction`, and when it times out the error says why the real run ended as it did (see `why`). */
export const waitPartial = (page, fn, arg) => page.waitForFunction(fn, arg, TICK).catch(async (error) => {
  throw new Error(`${error.message} (${JSON.stringify(await why(page))})`);
});

/** Why the last real run ended as it did: `{ completed, aborted, failure }` (the failure of a step makes the internal path finish the answer). */
export const why = (page) => page.evaluate(() => window.__CONSORSOFFICE_COPILOT_REAL_LAST__ || null);

/** Every mousedown the pointer sent landed inside the rectangle of the element it was sent to. */
export function assertPressesInside(log, minimum = 1) {
  const downs = log.filter((e) => e.type === "mousedown");
  assert.ok(downs.length >= minimum, `${downs.length} mousedown events (wanted ${minimum})`);
  for (const e of downs) {
    assert.ok(e.rect && e.x >= e.rect.left - 0.5 && e.x <= e.rect.right + 0.5 && e.y >= e.rect.top - 0.5 && e.y <= e.rect.bottom + 0.5, `press (${e.x}, ${e.y}) is inside ${JSON.stringify(e.rect)}`);
  }
}

/** The order the events of a key come in: keydown, then beforeinput and input of the text, then keyup. */
export function assertKeyOrder(log) {
  const keys = log.filter((e) => e.type === "keydown");
  assert.ok(keys.length > 0, "keys were pressed");
  const seq = log.map((e) => e.type).join(",");
  assert.match(seq, /keydown(,beforeinput,input)?,keyup/);
  assert.ok(!/keyup,input|input,keydown,keyup,beforeinput/.test(seq));
}

/**
 * The same answer on a fresh page with reduced motion on: the internal path, no pointer. `seed(page)` fills the document, `read(page)` returns what to compare.
 * The page is closed afterwards.
 */
export async function internalResult(page, { seed, prompt, answers, read, settle }) {
  // A context of its own: the pages of one context share the saved workspace, and this one must start from the same blank document as the first did.
  const context = await page.context().browser().newContext({ viewport: { width: 1100, height: 700 }, reducedMotion: "reduce" });
  const other = await context.newPage();
  other.setDefaultTimeout(8000);
  await other.goto(page.url());
  await other.waitForSelector(await page.evaluate(() => ({ SHEET: "#pane-sheet td[data-cell]", HWP: "#hwp-frame", BASE: "#pane-base .base-grid-table", BOARD: "#board-viewport", SLIDE: "#slide-thumb-list .slide-thumb" }[new URLSearchParams(location.search).get("module")] || "#doc-editor")));
  try {
    await seed(other);
    // `prompt` may be a list: one turn each, the answers in order; a draft is kept before the next turn.
    const prompts = [].concat(prompt);
    for (const [turn, text] of prompts.entries()) {
      await askCopilot(other, text, turn === 0 ? structuredClone(answers) : undefined);
      if (await other.$('#copilot-thread button[data-copilot-action="accept"]')) await other.click('#copilot-thread button[data-copilot-action="accept"]');
      if (turn < prompts.length - 1) {
        await settle(other);
        if (await other.$('#copilot-thread button[data-copilot-action="keep"]')) await other.click('#copilot-thread button[data-copilot-action="keep"]');
      }
    }
    await settle(other);
    return await stable(other, read);
  } finally {
    await context.close();
  }
}

/** `read(page)` once two reads 300 ms apart agree (a recalculation or a render that is still on its way is not the result yet). */
export async function stable(page, read) {
  let last = JSON.stringify(await read(page));
  for (let i = 0; i < 20; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 300));
    const now = JSON.stringify(await read(page));
    if (now === last) return JSON.parse(now);
    last = now;
  }
  throw new Error("the page never settled");
}

const PARAGRAPHS = ["첫째 문단입니다", "둘째 문단은 바뀔 글입니다", "셋째 문단입니다"];
const seedParagraphs = (page) => page.evaluate((texts) => { document.getElementById("doc-editor").innerHTML = texts.map((t) => `<p>${t}</p>`).join(""); }, PARAGRAPHS);
// The blocks of the document as markup (the page layer the editor draws its sheets with is left out: its place among the blocks is not content).
const editorHtml = (page) => page.$$eval("#doc-editor > p", (nodes) => nodes.map((p) => p.outerHTML).join(""));
const paragraphs = (page) => page.$$eval("#doc-editor > p", (nodes) => nodes.map((p) => p.textContent));
const REPLACE = { op: "doc.replace_paragraphs", replacements: [{ index: 1, text: "포인터가 한 자씩 친 둘째 문단" }] };

const docSettled = (expected) => (page) => page.waitForFunction((texts) => Array.from(document.querySelectorAll("#doc-editor > p")).map((p) => p.textContent).join("|") === texts.join("|"), expected, TICK);

export const copilotRealDocSteps = [
  ["DOC: a previewed paragraph replacement keeps its inline diff while the pointer re-types it, then commits on 바꾸기 and one undo restores it", async (page) => {
    await seedParagraphs(page);
    await askCopilot(page, "둘째 문단을 다시 써 주세요", [[REPLACE]]);
    await page.waitForSelector(".eo-copilot-diff-block");
    // The user's text selection in another paragraph is remembered and restored after the replay.
    await page.evaluate(() => {
      const first = document.querySelector("#doc-editor > p:nth-child(1)");
      const range = document.createRange();
      range.setStart(first.firstChild, 0);
      range.setEnd(first.firstChild, 2);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
    });
    await beginAcceptPlayback(page, ".eo-copilot-diff-block");
    await waitForMarkInside(page, "#doc-editor > p:nth-child(2)");
    await finishAcceptPlayback(page, ".eo-copilot-diff-block");
    assert.equal(await page.locator("#eo-copilot-cursor-layer").count(), 0, "the pointer layer is removed after the replacement replay");
    assert.equal(await page.locator(".eo-copilot-diff-block").count(), 0, "preview overlay clears after the replay commits");
    assert.equal(await page.evaluate(() => window.getSelection()?.toString()), PARAGRAPHS[0].slice(0, 2), "the user's text selection is restored after the replay");
    const text = REPLACE.replacements[0].text;
    assert.deepEqual(await paragraphs(page), [PARAGRAPHS[0], text, PARAGRAPHS[2]]);
    const internal = await internalResult(page, { seed: seedParagraphs, prompt: "둘째 문단을 다시 써 주세요", answers: [[REPLACE]], read: editorHtml, settle: docSettled([PARAGRAPHS[0], text, PARAGRAPHS[2]]) });
    assert.equal(await editorHtml(page), internal);
    await undoLast(page);
    await docSettled(PARAGRAPHS)(page);
  }],

  ["DOC: a previewed span replacement replays the pointer over the paragraph on 바꾸기 and matches the internal path", async (page) => {
    await seedParagraphs(page);
    const op = { op: "doc.replace_span", index: 1, search: "바뀔 글", replace: "새로 친 글" };
    await askCopilot(page, "둘째 문단의 일부를 고쳐 주세요", [[op]]);
    await page.waitForSelector(".eo-copilot-diff-block");
    await beginAcceptPlayback(page, ".eo-copilot-diff-block");
    await waitForMarkInside(page, "#doc-editor > p:nth-child(2)");
    await finishAcceptPlayback(page, ".eo-copilot-diff-block");
    assert.equal(await page.locator("#eo-copilot-cursor-layer").count(), 0, "the pointer layer is removed after the replacement replay");
    assert.equal(await page.locator(".eo-copilot-diff-block").count(), 0, "preview overlay clears after the replay commits");
    assert.deepEqual(await paragraphs(page), [PARAGRAPHS[0], "둘째 문단은 새로 친 글입니다", PARAGRAPHS[2]]);
    const internal = await internalResult(page, { seed: seedParagraphs, prompt: "둘째 문단의 일부를 고쳐 주세요", answers: [[op]], read: editorHtml, settle: docSettled([PARAGRAPHS[0], "둘째 문단은 새로 친 글입니다", PARAGRAPHS[2]]) });
    assert.equal(await editorHtml(page), internal);
    await undoLast(page);
    await docSettled(PARAGRAPHS)(page);
  }],

  ["DOC: a new paragraph is made with Enter at the end of the last one and typed in as a draft, and SSE reply streams smoothly with inline caret", async (page) => {
    await seedParagraphs(page);
    await probe(page);
    const op = { op: "doc.append", blocks: ["Enter로 만든 새 문단입니다", "그 아래 문단입니다"] };
    const streamedReply = "새 문단 두 개를 문서 끝에 자연스럽게 추가했습니다.";
    await page.route("**/api/ipc", async (route) => {
      const body = JSON.parse(route.request().postData() || "{}");
      const payload = body.command === "run_smart_assistant" ? JSON.parse(body.payload || "{}") : {};
      if (payload.action === "copilot_list_models") {
        return route.fulfill({ json: { status: "ok", models: [{ id: "fixture-model", name: "fixture-model" }] } });
      }
      if (payload.action === "copilot_run") {
        const reqId = payload.requestId || "sse-doc";
        const sse = [
          `event: piece\ndata: ${JSON.stringify({ requestId: reqId, seq: 0, text: streamedReply.slice(0, 12) })}\n\n`,
          `event: piece\ndata: ${JSON.stringify({ requestId: reqId, seq: 1, text: streamedReply.slice(12) })}\n\n`,
          `event: result\ndata: ${JSON.stringify({ status: "ok", mode: "edit", reply: streamedReply, updatedInPlace: true, locations: [], operations: [op] })}\n\n`,
        ].join("");
        return route.fulfill({ status: 200, headers: { "content-type": "text/event-stream; charset=utf-8" }, body: sse });
      }
      return route.continue();
    });
    await page.evaluate(() => {
      const sc = document.querySelector(".doc-scroll-container");
      if (sc) sc.scrollTop = 0;
      window.__docAppendCheck = { maxScrollTop: 0, maxSelHeight: 0, sawCaret: false, sawStreamCaret: false, sawShimmerDuringStream: false };
      const timer = setInterval(() => {
        const scNow = document.querySelector(".doc-scroll-container");
        if (scNow) window.__docAppendCheck.maxScrollTop = Math.max(window.__docAppendCheck.maxScrollTop, scNow.scrollTop);
        for (const s of document.querySelectorAll(".eo-copilot-selection")) {
          window.__docAppendCheck.maxSelHeight = Math.max(window.__docAppendCheck.maxSelHeight, s.getBoundingClientRect().height);
        }
        const caret = document.querySelector(".eo-copilot-text-caret");
        if (caret && !caret.hidden && caret.getBoundingClientRect().height > 0) {
          window.__docAppendCheck.sawCaret = true;
        }
        const streamP = document.querySelector('.eo-copilot-reply[data-streaming="true"] > .eo-copilot-md-p:last-child, .eo-copilot-reply[data-streaming="true"] > p:last-child');
        if (streamP) {
          const cs = getComputedStyle(streamP, "::after");
          if (Number.parseFloat(cs.width) > 0 && Number.parseFloat(cs.height) > 0 && Number.parseFloat(cs.opacity) >= 0.9) {
            window.__docAppendCheck.sawStreamCaret = true;
          }
          if (document.querySelector("#copilot-thread .eo-copilot-loading")) {
            window.__docAppendCheck.sawShimmerDuringStream = true;
          }
        }
      }, 16);
      window.__stopDocAppendCheck = () => clearInterval(timer);
    });
    await askCopilot(page, "문단을 덧붙여 주세요");
    await acceptChange(page);
    await finishPlay(page);
    const check = await page.evaluate(() => {
      window.__stopDocAppendCheck?.();
      return window.__docAppendCheck;
    });
    assert.equal(check.maxScrollTop, 0, `Space typing in DOC must never scroll the page away (saw maxScrollTop=${check.maxScrollTop})`);
    assert.ok(check.maxSelHeight < 200, `DOC typing must never paint a full-page selection overlay (saw maxSelHeight=${check.maxSelHeight})`);
    assert.equal(check.sawCaret, true, "live copilot text caret must be visible while typing into DOC");
    assert.equal(check.sawStreamCaret, true, "copilot panel inline streaming caret must be visibly rendered with opacity >= 0.9");
    assert.equal(check.sawShimmerDuringStream, false, "waiting shimmer must stay hidden while reply text is actively streaming");
    assert.deepEqual(await paragraphs(page), [...PARAGRAPHS, "Enter로 만든 새 문단입니다", "그 아래 문단입니다"]);
    const log = await eventLog(page);
    assert.ok(log.some((e) => e.type === "keydown" && e.key === "Enter"), "Enter was pressed");
    assertKeyOrder(log);
    const internal = await internalResult(page, { seed: seedParagraphs, prompt: "문단을 덧붙여 주세요", answers: [[op]], read: editorHtml, settle: docSettled([...PARAGRAPHS, "Enter로 만든 새 문단입니다", "그 아래 문단입니다"]) });
    assert.equal(await editorHtml(page), internal);
    await undoLast(page);
    await docSettled(PARAGRAPHS)(page);
  }],

  ["DOC: a failure in the middle of draft typing puts the document back and the internal path finishes with the same result", async (page) => {
    await seedParagraphs(page);
    // The editor refuses the fifth character: the real draft run fails and falls back to the internal path.
    await page.evaluate(() => {
      let count = 0;
      document.getElementById("doc-editor").addEventListener("beforeinput", (event) => {
        count += 1;
        if (count === 5) event.preventDefault();
      }, true);
    });
    const op = { op: "doc.append", blocks: ["중간 실패 복구 테스트 문단입니다"] };
    await askCopilot(page, "문단을 추가해 주세요", [[op]]);
    await acceptChange(page);
    await finishPlay(page);
    assert.equal(await page.isVisible('#copilot-thread button[data-copilot-action="keep"]'), true, "a failed draft rollback keeps 유지");
    assert.equal(await page.isVisible('#copilot-thread button[data-copilot-action="discard"]'), true, "a failed draft rollback keeps 되돌리기");
    assert.deepEqual(await paragraphs(page), [...PARAGRAPHS, "중간 실패 복구 테스트 문단입니다"]);
    const internal = await internalResult(page, { seed: seedParagraphs, prompt: "문단을 추가해 주세요", answers: [[op]], read: editorHtml, settle: docSettled([...PARAGRAPHS, "중간 실패 복구 테스트 문단입니다"]) });
    assert.equal(await editorHtml(page), internal);
    await undoLast(page);
    await docSettled(PARAGRAPHS)(page);
  }],

  ["DOC: a user's own press in the middle of a draft stops the pointer and the internal path finishes the answer", async (page) => {
    await seedParagraphs(page);
    const op = { op: "doc.append", blocks: ["손을 대면 내부 경로가 마무리하는 새 문단입니다"] };
    await askCopilot(page, "문단을 추가해 주세요", [[op]]);
    await acceptChange(page);
    await page.waitForFunction(() => (document.querySelectorAll("#doc-editor > p")[3]?.textContent || "").length > 1, undefined, TICK);
    await page.mouse.click(5, 5);
    await finishPlay(page);
    assert.equal(await page.isVisible('#copilot-thread button[data-copilot-action="keep"]'), true, "a hand on the page keeps 유지");
    assert.equal(await page.isVisible('#copilot-thread button[data-copilot-action="discard"]'), true, "a hand on the page keeps 되돌리기");
    await docSettled([...PARAGRAPHS, "손을 대면 내부 경로가 마무리하는 새 문단입니다"])(page);
    await undoLast(page);
    await docSettled(PARAGRAPHS)(page);
  }],

  ["DOC: clicking stop during a multi-op real draft rolls back the in-progress op and keeps 유지 / 되돌리기", async (page) => {
    await seedParagraphs(page);
    const firstOp = { op: "doc.append", blocks: ["첫 완료 문단"] };
    const secondOp = { op: "doc.append", blocks: ["중지 버튼으로 되돌아갈 아주 긴 두 번째 문단입니다 계속 입력됩니다"] };
    await askCopilot(page, "두 문단을 차례로 추가해 주세요", [[firstOp, secondOp]]);
    await acceptChange(page);
    await page.waitForFunction(() => {
      const ps = document.querySelectorAll("#doc-editor > p");
      return ps.length >= 5 && ps[3].textContent === "첫 완료 문단" && ps[4].textContent.length >= 2;
    }, undefined, TICK);
    await page.click("#btn-copilot-send");
    await finishPlay(page);
    assert.equal((await why(page))?.aborted, "stop", "real runner stopped on stop button");
    assert.equal(await page.isVisible('#copilot-thread button[data-copilot-action="keep"]'), true, "stop rollback keeps 유지");
    assert.equal(await page.isVisible('#copilot-thread button[data-copilot-action="discard"]'), true, "stop rollback keeps 되돌리기");
    assert.deepEqual(await paragraphs(page), [...PARAGRAPHS, "첫 완료 문단"]);
    await page.click('#copilot-thread button[data-copilot-action="discard"]');
    await docSettled(PARAGRAPHS)(page);
  }],

  ["DOC: at 150% zoom the pointer presses and types in screen coordinates without falling back", async (page) => {
    await seedParagraphs(page);
    await setZoom(page, 150);
    await probe(page);
    const appendOp = { op: "doc.append", blocks: ["150% 확대 새 문단입니다"] };
    const spanOp = { op: "doc.replace_span", index: 1, search: "바뀔 글", replace: "고친 글" };
    await askCopilot(page, "문단을 추가해 주세요", [[appendOp], [spanOp]]);
    await acceptChange(page);
    await finishPlay(page);
    assert.equal((await why(page))?.failure, null, "DOC 150% draft finished by hand: " + JSON.stringify(await why(page)));
    assert.equal((await why(page))?.completed, 1);
    assert.equal(await page.isVisible('#copilot-thread button[data-copilot-action="keep"]'), true);
    assertPressesInside(await eventLog(page), 1);
    assert.deepEqual(await paragraphs(page), [...PARAGRAPHS, "150% 확대 새 문단입니다"]);
    await page.click('#copilot-thread button[data-copilot-action="keep"]');

    const targetBox = await protoBoxOf(page, "#doc-editor > p:nth-child(2)");
    await askCopilot(page, "둘째 문단 일부를 고쳐 주세요");
    await beginAcceptPlayback(page, ".eo-copilot-diff-block");
    await page.waitForFunction((value) => {
      const marks = [
        ...document.querySelectorAll("#eo-copilot-cursor-layer .eo-copilot-selection"),
        ...Array.from(document.querySelectorAll("#eo-copilot-cursor-layer .eo-copilot-text-caret")).filter((el) => !el.hidden),
      ];
      return marks.some((node) => {
        const r = node.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.left >= value.left - 12 && r.left <= value.right + 12 && r.top >= value.top - 12 && r.top <= value.bottom + 12;
      });
    }, targetBox, TICK);
    await finishAcceptPlayback(page, ".eo-copilot-diff-block");
    assert.equal((await why(page))?.failure, null, "DOC 150% span replace finished by hand: " + JSON.stringify(await why(page)));
    assert.deepEqual(await paragraphs(page), [PARAGRAPHS[0], "둘째 문단은 고친 글입니다", PARAGRAPHS[2], "150% 확대 새 문단입니다"]);
    await undoLast(page);
    await docSettled([...PARAGRAPHS, "150% 확대 새 문단입니다"])(page);
  }],
];

const KEEP = '#copilot-thread button[data-copilot-action="keep"]';
const DATA = { op: "sheet.write", cells: [{ coord: "A1", raw: "항목" }, { coord: "B1", raw: "값" }, { coord: "A2", raw: "가" }, { coord: "B2", raw: "10" }, { coord: "A3", raw: "나" }, { coord: "B3", raw: "20" }, { coord: "B4", raw: "=SUM(B2:B3)" }] };
const PLAIN = { op: "sheet.write", cells: DATA.cells.slice(0, 6) };
// What the sheet holds, as the cells show it: coordinate, text, formula, and whether the cell is bold.
const sheetState = (page) => page.$$eval("#pane-sheet td[data-cell]", (tds) => tds
  .filter((td) => td.textContent || td.dataset.formula)
  .map((td) => [td.dataset.cell, td.textContent, td.dataset.formula || "", /font-weight:\s*(600|700|bold)/.test(td.getAttribute("style") || "")]));
const sheetSettled = (expectedCoords) => (page) => page.waitForFunction((coords) => coords.every((c) => document.querySelector(`#pane-sheet td[data-cell="${c}"]`)?.textContent), expectedCoords, TICK);
const FILLED = ["A1", "B1", "A2", "B2", "A3", "B3", "B4"];

export const copilotRealSheetSteps = [
  ["SHEET: the pointer presses each cell, types its text a character at a time, confirms with Enter, and one undo empties the cells", async (page) => {
    await probe(page);
    await page.evaluate(() => {
      window.__sheetSawCaret = false;
      const timer = setInterval(() => {
        const caret = document.querySelector(".eo-copilot-text-caret");
        if (caret && !caret.hidden && caret.getBoundingClientRect().height > 0) window.__sheetSawCaret = true;
      }, 25);
      window.__stopSheetCaretCheck = () => clearInterval(timer);
    });
    await askCopilot(page, "표를 채워 주세요", [[DATA]]);
    await acceptChange(page);
    // (3) a frame in the middle holds a part of a cell's text
    await page.waitForFunction(() => {
      const t = document.querySelector('#pane-sheet td[data-cell="B4"]')?.textContent || "";
      return t.length > 1 && t.length < "=SUM(B2:B3)".length;
    }, undefined, { timeout: 30000 }).catch(() => {});
    await finishPlay(page);
    const sawSheetCaret = await page.evaluate(() => {
      window.__stopSheetCaretCheck?.();
      return window.__sheetSawCaret;
    });
    assert.equal(sawSheetCaret, true, "live copilot text caret must be visible while typing into SHEET cell input");
    const log = await eventLog(page);
    // (1) the presses are inside the cells and reached the sheet's handler: the cell they pressed was the focused one when typing began
    assertPressesInside(log, DATA.cells.length);
    const downs = log.filter((e) => e.type === "mousedown");
    assert.equal(downs.every((e) => e.tag === "TD"), true, "every press hit a cell");
    assert.equal(log.filter((e) => e.type === "keydown" && e.key === "Enter").length, DATA.cells.length, "one Enter per cell");
    assertKeyOrder(log);
    const state = await stable(page, sheetState);
    assert.deepEqual(state.map((s) => s[0]), ["A1", "B1", "A2", "B2", "A3", "B3", "B4"]);
    assert.equal(state.find((s) => s[0] === "B4")[2], "=SUM(B2:B3)");
    // (4) the same as the internal path
    const internal = await internalResult(page, { seed: async () => {}, prompt: "표를 채워 주세요", answers: [[DATA]], read: sheetState, settle: sheetSettled(FILLED) });
    assert.equal(JSON.stringify(state), JSON.stringify(internal));
    // (5) one undo
    await undoLast(page);
    await page.waitForFunction(() => !document.querySelector('#pane-sheet td[data-cell="A1"]')?.textContent, undefined, TICK);
    assert.deepEqual(await sheetState(page), []);
  }],

  ["SHEET: accepting a previewed bold format replays the pointer over the range and one undo restores it", async (page) => {
    const format = { op: "sheet.format", range: "A1:B1", bold: true };
    await askCopilot(page, "머리글을 굵게 해 주세요", [[DATA, format]]);
    await beginAcceptPlayback(page);
    await waitForSelectionAt(page, '#pane-sheet td[data-cell="A1"]');
    await finishAcceptPlayback(page);
    assert.equal(await page.locator("#eo-copilot-cursor-layer").count(), 0, "the pointer layer is gone after the replay");
    const state = await stable(page, sheetState);
    assert.equal(state.find((s) => s[0] === "A1")[3], true);
    assert.equal(state.find((s) => s[0] === "B1")[3], true);
    assert.equal(state.find((s) => s[0] === "A2")[3], false);
    const internal = await internalResult(page, { seed: async () => {}, prompt: "머리글을 굵게 해 주세요", answers: [[DATA, format]], read: sheetState, settle: sheetSettled(FILLED) });
    assert.equal(JSON.stringify(state), JSON.stringify(internal));
    await undoLast(page);
    await page.waitForFunction(() => !document.querySelector('#pane-sheet td[data-cell="A1"]')?.textContent, undefined, TICK);
  }],

  ["SHEET: accepting a previewed fill format replays the pointer over the range and commits it", async (page) => {
    const format = { op: "sheet.format", range: "A1:B1", fill: "#ffff00" };
    await askCopilot(page, "머리글에 채우기 색을 주세요", [[DATA, format]]);
    await beginAcceptPlayback(page);
    await waitForSelectionAt(page, '#pane-sheet td[data-cell="A1"]');
    await finishAcceptPlayback(page);
    assert.equal(await page.locator("#eo-copilot-cursor-layer").count(), 0, "the pointer layer is gone after the replay");
    assert.equal((await why(page))?.failure, null, "the pointer finished the whole answer by hand");
    assert.match(await page.$eval('#pane-sheet td[data-cell="A1"]', (el) => el.getAttribute("style") || ""), /--cell-fill:\s*#ffff00/i);
    assert.match(await page.$eval('#pane-sheet td[data-cell="B1"]', (el) => el.getAttribute("style") || ""), /--cell-fill:\s*#ffff00/i);
    await undoLast(page);
    await page.waitForFunction(() => !document.querySelector('#pane-sheet td[data-cell="A1"]')?.textContent, undefined, TICK);
  }],

  ["SHEET: accepting a previewed plain number numFmt (0) replays the pointer and one undo restores it", async (page) => {
    const nums = { op: "sheet.write", cells: [{ coord: "A1", raw: "항목" }, { coord: "B1", raw: "금액" }, { coord: "A2", raw: "가" }, { coord: "B2", raw: "1234.6" }, { coord: "A3", raw: "나" }, { coord: "B3", raw: "5678.2" }] };
    const fmt = { op: "sheet.format", range: "B2:B3", numFmt: "0" };
    await askCopilot(page, "표를 채워 주세요", [[nums], [fmt]]);
    await acceptChange(page);
    await finishPlay(page);
    await sheetSettled(["A1", "B1", "A2", "B2", "A3", "B3"])(page);
    await page.click(KEEP);
    await askCopilot(page, "금액에 정수 서식을 넣어 주세요");
    await beginAcceptPlayback(page);
    await waitForSelectionAt(page, '#pane-sheet td[data-cell="B2"]');
    await finishAcceptPlayback(page);
    assert.equal(await page.locator("#eo-copilot-cursor-layer").count(), 0, "the pointer layer is gone after the replay");
    await page.waitForFunction(() => document.querySelector('#pane-sheet td[data-cell="B2"]')?.textContent === "1235" && document.querySelector('#pane-sheet td[data-cell="B3"]')?.textContent === "5678", undefined, TICK);
    assert.deepEqual(
      await page.evaluate(() => [
        document.querySelector('#pane-sheet td[data-cell="B2"]')?.["_nf"] || "",
        document.querySelector('#pane-sheet td[data-cell="B3"]')?.["_nf"] || "",
      ]),
      ["0", "0"],
    );
    await undoLast(page);
    await page.waitForFunction(() => document.querySelector('#pane-sheet td[data-cell="B2"]')?.textContent === "1234.6" && !document.querySelector('#pane-sheet td[data-cell="B2"]')?.["_nf"], undefined, TICK);
  }],

  ["SHEET: accepting a previewed comma numFmt (#,##0) replays the pointer and preserves thousands separators with one undo", async (page) => {
    const nums = { op: "sheet.write", cells: [{ coord: "A1", raw: "항목" }, { coord: "B1", raw: "금액" }, { coord: "A2", raw: "가" }, { coord: "B2", raw: "1234.6" }, { coord: "A3", raw: "나" }, { coord: "B3", raw: "5678.2" }] };
    const fmt = { op: "sheet.format", range: "B2:B3", numFmt: "#,##0" };
    await askCopilot(page, "표를 채워 주세요", [[nums], [fmt]]);
    await acceptChange(page);
    await finishPlay(page);
    await sheetSettled(["A1", "B1", "A2", "B2", "A3", "B3"])(page);
    await page.click(KEEP);
    await askCopilot(page, "금액에 천 단위 쉼표 서식을 넣어 주세요");
    await beginAcceptPlayback(page);
    await waitForSelectionAt(page, '#pane-sheet td[data-cell="B2"]');
    await finishAcceptPlayback(page);
    assert.equal(await page.locator("#eo-copilot-cursor-layer").count(), 0, "the pointer layer is gone after the replay");
    await page.waitForFunction(() => document.querySelector('#pane-sheet td[data-cell="B2"]')?.textContent === "1,235" && document.querySelector('#pane-sheet td[data-cell="B3"]')?.textContent === "5,678", undefined, TICK);
    assert.deepEqual(
      await page.evaluate(() => [
        document.querySelector('#pane-sheet td[data-cell="B2"]')?.["_nf"] || "",
        document.querySelector('#pane-sheet td[data-cell="B3"]')?.["_nf"] || "",
      ]),
      ["#,##0", "#,##0"],
    );
    await undoLast(page);
    await page.waitForFunction(() => document.querySelector('#pane-sheet td[data-cell="B2"]')?.textContent === "1234.6" && !document.querySelector('#pane-sheet td[data-cell="B2"]')?.["_nf"], undefined, TICK);
  }],

  ["SHEET: accepting a previewed row insert replays the pointer over the header, shifts rows and formulas cleanly, and one undo restores it", async (page) => {
    const insert = { op: "sheet.structure", action: "insert_rows", at: 2, count: 1 };
    // The data goes in with a first answer (kept), the row with a second one.
    await askCopilot(page, "표를 채워 주세요", [[PLAIN], [insert]]);
    await acceptChange(page);
    await finishPlay(page);
    await sheetSettled(FILLED.slice(0, 6))(page);
    await page.click(KEEP);
    await askCopilot(page, "둘째 줄 앞에 줄을 넣어 주세요");
    await beginAcceptPlayback(page);
    await waitForSelectionAt(page, '#pane-sheet th[data-row="2"]');
    await finishAcceptPlayback(page);
    assert.equal(await page.locator("#eo-copilot-cursor-layer").count(), 0, "the pointer layer is gone after the replay");
    assert.equal(await page.$eval('#pane-sheet td[data-cell="A3"]', (el) => el.textContent), "가", "the row moved down");
    const state = await stable(page, sheetState);
    const internal = await internalResult(page, { seed: async () => {}, prompt: ["표를 채워 주세요", "둘째 줄 앞에 줄을 넣어 주세요"], answers: [[PLAIN], [insert]], read: sheetState, settle: sheetSettled(["A3"]) });
    assert.equal(JSON.stringify(state), JSON.stringify(internal));
    const expected = ["A1=항목=", "B1=값=", "A3=가=", "B3=10=", "A4=나=", "B4=20="];
    assert.deepEqual(state.map((s) => s.slice(0, 3).join("=")), expected);
    assert.deepEqual(internal.map((s) => s.slice(0, 3).join("=")), expected);
    const withFormula = { op: "sheet.write", cells: [{ coord: "A1", raw: "1" }, { coord: "A2", raw: "2" }, { coord: "A3", raw: "=SUM(A1:A2)" }] };
    const shifted = await internalResult(page, { seed: async () => {}, prompt: ["합계를 넣어 주세요", "둘째 줄 앞에 줄을 넣어 주세요"], answers: [[withFormula], [insert]], read: sheetState, settle: sheetSettled(["A3"]) });
    assert.deepEqual(shifted.map((s) => s.slice(0, 3).join("=")), ["A1=1=", "A3=2=", "A4=3==SUM(A1:A3)"]);
    await undoLast(page);
    await page.waitForFunction(() => document.querySelector('#pane-sheet td[data-cell="A2"]')?.textContent === "가", undefined, TICK);
  }],

  ["SHEET: a failure in the middle of a cell's typing puts the cell back and the internal path finishes with the same sheet", async (page) => {
    await page.evaluate(() => {
      let count = 0;
      document.getElementById("pane-sheet").addEventListener("beforeinput", (event) => {
        count += 1;
        if (count === 3) event.preventDefault();
      }, true);
    });
    await askCopilot(page, "표를 채워 주세요", [[DATA]]);
    await acceptChange(page);
    await finishPlay(page);
    const state = await stable(page, sheetState);
    assert.deepEqual(state.map((s) => s[0]), FILLED);
    const internal = await internalResult(page, { seed: async () => {}, prompt: "표를 채워 주세요", answers: [[DATA]], read: sheetState, settle: sheetSettled(FILLED) });
    assert.equal(JSON.stringify(state), JSON.stringify(internal));
    await undoLast(page);
    await page.waitForFunction(() => !document.querySelector('#pane-sheet td[data-cell="A1"]')?.textContent, undefined, TICK);
  }],

  ["SHEET: accepting previewed conditional formatting, filter, clear filter, and pivot table replays the pointer for each and commits", async (page) => {
    const seed = { op: "sheet.write", cells: [{ coord: "A1", raw: "지역" }, { coord: "B1", raw: "품목" }, { coord: "C1", raw: "금액" }, { coord: "A2", raw: "서울" }, { coord: "B2", raw: "사과" }, { coord: "C2", raw: "100" }, { coord: "A3", raw: "부산" }, { coord: "B3", raw: "배" }, { coord: "C3", raw: "250" }] };
    const cf = { op: "sheet.cond_format", range: "C2:C3", preset: "greaterThan", value1: "150", fill: "#ffc7ce", color: "#9c0006" };
    const flt = { op: "sheet.sort_filter", action: "filter", range: "A1:C3", colOffset: 1, query: "사과" };
    const clr = { op: "sheet.sort_filter", action: "clear_filter", range: "A1:C3" };
    const pv = { op: "sheet.pivot", sourceRange: "A1:C3", rowFields: ["지역", "품목"], agg: "sum" };
    await askCopilot(page, "표를 채워 주세요", [[seed], [cf], [flt], [clr], [pv]]);
    await acceptChange(page);
    await finishPlay(page);
    if (await page.$(KEEP)) await page.click(KEEP);

    await askCopilot(page, "150 초과 조건부 서식");
    await acceptChangeReplayed(page);
    assert.equal(await page.evaluate(() => window.__CONSORSOFFICE_SHEET_RULES__?.get?.("Sheet1")?.cf?.length || 0), 1);

    await askCopilot(page, "사과 필터");
    await acceptChangeReplayed(page);
    assert.equal(await page.evaluate(() => window.__CONSORSOFFICE_SHEET_LAYOUT__?.filterOf?.("Sheet1")?.columns?.length || 0), 1);

    await askCopilot(page, "필터 해제");
    await acceptChangeReplayed(page);
    assert.equal(await page.evaluate(() => window.__CONSORSOFFICE_SHEET_LAYOUT__?.filterOf?.("Sheet1")), null);

    await askCopilot(page, "피벗 만들기");
    await acceptChangeReplayed(page);
    assert.deepEqual(await page.evaluate(() => window.__CONSORSOFFICE_SHEET_LAYOUT__?.pivotsOf?.("Sheet1")?.[0]?.rowFields), [0, 1]);
  }],

  ["SHEET: at 150% zoom the pointer presses zoomed cells in screen coordinates, drags ranges, and completes by hand", async (page) => {
    await setZoom(page, 150);
    await probe(page);
    const cellBoxes = {};
    for (const coord of ["A1", "B1", "B2"]) cellBoxes[coord] = await protoBoxOf(page, `#pane-sheet td[data-cell="${coord}"]`);
    const write = { op: "sheet.write", cells: [{ coord: "A1", raw: "항목" }, { coord: "B1", raw: "10" }, { coord: "B2", raw: "=B1*2" }] };
    const format = { op: "sheet.format", range: "A1:B1", bold: true };
    await askCopilot(page, "표를 채워 주세요", [[write], [format]]);
    await acceptChange(page);
    await finishPlay(page);
    assert.equal((await why(page))?.failure, null, "SHEET 150% draft finished by hand: " + JSON.stringify(await why(page)));
    assert.equal((await why(page))?.completed, 1, "SHEET 150% draft completed without fallback");
    assert.equal(await page.isVisible(KEEP), true, "SHEET 150% draft keeps 유지");
    const log = await eventLog(page);
    assertPressesInside(log, write.cells.length);
    const tdDowns = log.filter((e) => e.type === "mousedown" && e.tag === "TD");
    assert.equal(tdDowns.length, write.cells.length);
    for (const [idx, cell] of write.cells.entries()) {
      const box = cellBoxes[cell.coord];
      const ev = tdDowns[idx];
      assert.ok(ev.x >= box.left - 1 && ev.x <= box.right + 1 && ev.y >= box.top - 1 && ev.y <= box.bottom + 1, `press (${ev.x}, ${ev.y}) inside protocol box of ${cell.coord} ${JSON.stringify(box)}`);
    }
    const state = await stable(page, sheetState);
    assert.deepEqual(state.map((s) => s.slice(0, 3)), [["A1", "항목", ""], ["B1", "10", ""], ["B2", "20", "=B1*2"]]);
    await page.click(KEEP);

    await askCopilot(page, "머리글을 굵게 해 주세요");
    await beginAcceptPlayback(page);
    await finishAcceptPlayback(page);
    assert.equal((await why(page))?.failure, null, "SHEET 150% range format finished by hand: " + JSON.stringify(await why(page)));
    const formatted = await stable(page, sheetState);
    assert.equal(formatted.find((s) => s[0] === "A1")[3], true);
    assert.equal(formatted.find((s) => s[0] === "B1")[3], true);
    await undoLast(page);
    await page.waitForFunction(() => !/font-weight:\s*(600|700|bold)/.test(document.querySelector('#pane-sheet td[data-cell="A1"]')?.getAttribute("style") || ""), undefined, TICK);
  }],
];
// The objects of the slide as the stage shows them (position and size in stage units of a 960 x 540 stage) and the zones' text.
const slideState = (page) => page.evaluate(() => {
  const stage = document.getElementById("slide-stage-box").getBoundingClientRect();
  const unit = (v) => Math.round((v / stage.width) * 960);
  return {
    slides: document.querySelectorAll("#slide-thumb-list .slide-thumb").length,
    title: document.getElementById("slide-title-zone").textContent.trim(),
    lower: document.getElementById("slide-lower-zone").textContent.trim(),
    cards: Array.from(document.querySelectorAll("#slide-canvas-layer .slide-el")).map((card) => {
      const r = card.getBoundingClientRect();
      return { x: unit(r.left - stage.left), y: unit(r.top - stage.top), w: unit(r.width), h: unit(r.height), text: card.querySelector(".slide-el-textbox")?.textContent ?? "" };
    }),
  };
});
// A box dragged by the pointer lands within two or three stage units (about one screen pixel) of where the internal path puts it: the text and everything else is exactly the same.
function closeEnough(a, b) {
  assert.deepEqual({ ...a, cards: a.cards.map((c) => c.text) }, { ...b, cards: b.cards.map((c) => c.text) });
  a.cards.forEach((card, i) => {
    for (const key of ["x", "y", "w", "h"]) assert.ok(Math.abs(card[key] - b.cards[i][key]) <= 3, `${key} ${card[key]} is within 3 of ${b.cards[i][key]}`);
  });
}
const BOX = { kind: "textbox", x: 120, y: 160, w: 360, h: 90, text: "포인터가 만든 글상자" };

export const copilotRealSlideSteps = [
  ["SLIDE: the pointer presses the home ribbon shape gallery's 텍스트 상자, drags the box and its corner to the place and types into it, and one undo removes it", async (page) => {
    await probe(page);
    const op = { op: "slide.add_element", element: BOX };
    await askCopilot(page, "글상자를 넣어 주세요", [[op]]);
    await acceptChange(page);
    // (3) the box's text arrives in pieces (the shape tile put "텍스트" there first, the typing replaces it)
    await waitPartial(page, (full) => {
      const t = document.querySelector("#slide-canvas-layer .slide-el-textbox")?.textContent || "";
      return t.length > 0 && t.length < full.length && full.startsWith(t);
    }, BOX.text);
    await finishPlay(page);
    const log = await eventLog(page);
    const item = log.find((e) => e.type === "click" && (e.ribbon === "텍스트 상자" || e.tag === "SPAN" || e.tag === "DIV"));
    assert.ok(item, "a menu item was pressed: " + JSON.stringify(await why(page)));
    assert.ok(log.some((e) => e.type === "click" && e.ribbon === "텍스트 상자"), "the visible home ribbon shape tile was pressed");
    assertPressesInside(log, 3);
    assert.equal((await why(page)).failure, null, "the pointer finished the whole answer by hand");
    assert.equal(await page.isVisible('#copilot-thread button[data-copilot-action="keep"]'), true, "the draft keeps 유지 after the pointer finishes");
    const state = await slideState(page);
    assert.equal(state.cards.length, 1);
    const internal = await internalResult(page, { seed: async () => {}, prompt: "글상자를 넣어 주세요", answers: [[op]], read: slideState, settle: (other) => other.waitForSelector("#slide-canvas-layer .slide-el") });
    closeEnough(state, internal);
    await undoLast(page);
    await page.waitForFunction(() => document.querySelectorAll("#slide-canvas-layer .slide-el").length === 0, undefined, TICK);
  }],

  ["SLIDE: the pointer presses 새 슬라이드 and types the title and the body into their zones", async (page) => {
    await probe(page);
    const op = { op: "slide.add", title: "새 슬라이드의 제목", body: "본문 한 줄" };
    await askCopilot(page, "슬라이드를 추가해 주세요", [[op]]);
    await acceptChange(page);
    await waitPartial(page, (full) => {
      const t = document.getElementById("slide-title-zone").textContent.trim();
      return t.length > 0 && t.length < full;
    }, op.title.length);
    await finishPlay(page);
    const log = await eventLog(page);
    assert.ok(log.some((e) => e.type === "click" && e.id === "btn-add-slide"), "the new slide button was pressed: " + JSON.stringify(await why(page)));
    assertPressesInside(log, 3);
    assert.equal((await why(page)).failure, null, "the pointer finished the whole answer by hand");
    const state = await slideState(page);
    assert.equal(state.slides, 2);
    const internal = await internalResult(page, { seed: async () => {}, prompt: "슬라이드를 추가해 주세요", answers: [[op]], read: slideState, settle: (other) => other.waitForFunction(() => document.querySelectorAll("#slide-thumb-list .slide-thumb").length === 2, undefined, TICK) });
    closeEnough(state, internal);
    await undoLast(page);
    await page.waitForFunction(() => document.querySelectorAll("#slide-thumb-list .slide-thumb").length === 1, undefined, TICK);
  }],

  ["SLIDE: a failure while the box's text is typed puts the slide back and the internal path adds the box", async (page) => {
    await page.evaluate(() => {
      let count = 0;
      document.getElementById("pane-slide").addEventListener("beforeinput", (event) => {
        count += 1;
        if (count === 3) event.preventDefault();
      }, true);
    });
    const op = { op: "slide.add_element", element: BOX };
    await askCopilot(page, "글상자를 넣어 주세요", [[op]]);
    await acceptChange(page);
    await finishPlay(page);
    assert.ok((await why(page))?.failure, "the real run failed: " + JSON.stringify(await why(page)));
    assert.equal(await page.isVisible('#copilot-thread button[data-copilot-action="keep"]'), true, "a failed slide draft keeps 유지");
    assert.equal(await page.isVisible('#copilot-thread button[data-copilot-action="discard"]'), true, "a failed slide draft keeps 되돌리기");
    const state = await slideState(page);
    assert.equal(state.cards.length, 1);
    assert.equal(state.cards[0].text, BOX.text);
    const internal = await internalResult(page, { seed: async () => {}, prompt: "글상자를 넣어 주세요", answers: [[op]], read: slideState, settle: (other) => other.waitForSelector("#slide-canvas-layer .slide-el") });
    closeEnough(state, internal);
  }],

  ["SLIDE: accepting a previewed object move replays the pointer over the old box, keeps the preview and commits it", async (page) => {
    const add = { op: "slide.update", elements: [{ id: "el-1", kind: "textbox", x: 40, y: 60, w: 220, h: 70, text: "옮길 글상자" }] };
    const move = { op: "slide.update", elements: [{ id: "el-1", kind: "textbox", x: 520, y: 340, w: 220, h: 70, text: "옮길 글상자" }] };
    await askCopilot(page, "글상자를 넣어 주세요", [[add], [move]]);
    await acceptChangeAnimated(page);
    await page.waitForSelector("#slide-canvas-layer .slide-el");
    await askCopilot(page, "오른쪽 아래로 옮겨 주세요");
    const before = await page.$eval("#slide-canvas-layer .slide-el", (el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, top: r.top, width: r.width, height: r.height };
    });
    await beginAcceptPlayback(page);
    await page.waitForFunction((rect) => Array.from(document.querySelectorAll("#eo-copilot-cursor-layer .eo-copilot-selection")).some((node) => {
      const r = node.getBoundingClientRect();
      return Math.abs(r.left - rect.left) < 3 && Math.abs(r.top - rect.top) < 3 && Math.abs(r.width - rect.width) < 3;
    }), before, TICK);
    await finishAcceptPlayback(page);
    assert.equal(await page.locator("#eo-copilot-cursor-layer").count(), 0, "the pointer layer is gone after the move replay");
    const after = await page.$eval("#slide-canvas-layer .slide-el", (el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, top: r.top };
    });
    assert.ok(after.left > before.left + 100 && after.top > before.top + 100, "the box is at its new place");
    await undoLast(page);
    await page.waitForFunction((left) => Math.abs(document.querySelector("#slide-canvas-layer .slide-el").getBoundingClientRect().left - left) < 2, before.left, TICK);
  }],

  ["SLIDE: at 150% zoom the pointer presses the ribbon tile, drags and types into the textbox in screen coordinates", async (page) => {
    await setZoom(page, 150);
    await probe(page);
    const op = { op: "slide.add_element", element: BOX };
    await askCopilot(page, "글상자를 넣어 주세요", [[op]]);
    await acceptChange(page);
    await finishPlay(page);
    assert.equal((await why(page))?.failure, null, "SLIDE 150% draft finished by hand: " + JSON.stringify(await why(page)));
    assert.equal((await why(page))?.completed, 1);
    assert.equal(await page.isVisible(KEEP), true, "SLIDE 150% draft keeps 유지");
    const log = await eventLog(page);
    assert.ok(log.some((e) => e.type === "click" && e.ribbon === "텍스트 상자"), "ribbon shape tile was pressed at 150% zoom");
    assertPressesInside(log, 3);
    const state = await slideState(page);
    assert.equal(state.cards.length, 1);
    assert.equal(state.cards[0].text, BOX.text);
    for (const [key, want] of [["x", BOX.x], ["y", BOX.y], ["w", BOX.w], ["h", BOX.h]]) {
      assert.ok(Math.abs(state.cards[0][key] - want) <= 4, `SLIDE 150% ${key} ${state.cards[0][key]} near ${want}`);
    }
    await undoLast(page);
    await page.waitForFunction(() => document.querySelectorAll("#slide-canvas-layer .slide-el").length === 0, undefined, TICK);
  }],
];
const TABLE = { version: 1, activeTableId: "t1", tables: [{ id: "t1", name: "표", fields: [{ id: "f1", name: "이름", type: "text" }, { id: "f2", name: "수량", type: "number" }], records: [{ id: "r1", values: { f1: "첫째", f2: 1 } }, { id: "r2", values: { f1: "둘째", f2: 2 } }] }] };
const seedBase = (page) => page.evaluate((state) => window.__CONSORSOFFICE_BASE_STUDIO__.setState(state).ok, TABLE).then((ok) => assert.equal(ok, true));
// The records' values by field name (their ids are the pages' own).
const baseState = (page) => page.evaluate(() => window.__CONSORSOFFICE_BASE_STUDIO__.getState().tables[0].records.map((r) => [String(r.values.f1 ?? ""), String(r.values.f2 ?? "")]));
const baseCount = (n) => (page) => page.waitForFunction((count) => window.__CONSORSOFFICE_BASE_STUDIO__.getState().tables[0].records.length === count, n, TICK);

export const copilotRealBaseSteps = [
  ["BASE: the pointer presses 새 레코드, then each cell of the new row, types into the cell's input a character at a time, and one undo removes the rows", async (page) => {
    await seedBase(page);
    await probe(page);
    const op = { op: "base.add_records", records: [{ 이름: "셋째 레코드 이름", 수량: 30 }, { 이름: "넷째", 수량: 4 }] };
    await askCopilot(page, "레코드를 추가해 주세요", [[op]]);
    await acceptChange(page);
    // (3) the text of a cell arrives in pieces
    await page.waitForFunction(() => Array.from(document.querySelectorAll("input.base-cell-input")).some((i) => i.value.length > 0 && i.value.length < "셋째 레코드 이름".length && "셋째 레코드 이름".startsWith(i.value)), undefined, TICK);
    await finishPlay(page);
    const log = await eventLog(page);
    // (1) (2) the add button was pressed inside its rectangle and its handler added the row; the cells were pressed too
    const add = log.find((e) => e.type === "click" && e.tag === "BUTTON");
    assert.ok(add && add.x >= add.rect.left && add.x <= add.rect.right && add.y >= add.rect.top && add.y <= add.rect.bottom, "the add button was pressed: " + JSON.stringify(await why(page)));
    assert.equal((await why(page)).failure, null, "the pointer finished the whole answer by hand");
    assertPressesInside(log, 5);
    const state = await baseState(page);
    assert.deepEqual(state, [["첫째", "1"], ["둘째", "2"], ["셋째 레코드 이름", "30"], ["넷째", "4"]]);
    const internal = await internalResult(page, { seed: seedBase, prompt: "레코드를 추가해 주세요", answers: [[op]], read: baseState, settle: baseCount(4) });
    assert.deepEqual(state, internal);
    await undoLast(page);
    await baseCount(2)(page);
    assert.deepEqual(await baseState(page), [["첫째", "1"], ["둘째", "2"]]);
  }],

  ["BASE: accepting a previewed record update replays the pointer over the cell and one undo restores it", async (page) => {
    await seedBase(page);
    const op = { op: "base.update_records", updates: [{ rowIndex: 1, values: { 이름: "둘째를 고침", 수량: 20 } }] };
    await askCopilot(page, "둘째 레코드를 고쳐 주세요", [[op]]);
    await beginAcceptPlayback(page);
    await waitForSelectionAt(page, '#pane-base tr.base-grid-row[data-record-id="r2"] td[data-field-id="f1"]');
    await finishAcceptPlayback(page);
    assert.equal(await page.locator("#eo-copilot-cursor-layer").count(), 0, "the pointer layer is gone after the replay");
    const state = await baseState(page);
    assert.deepEqual(state, [["첫째", "1"], ["둘째를 고침", "20"]]);
    const internal = await internalResult(page, { seed: seedBase, prompt: "둘째 레코드를 고쳐 주세요", answers: [[op]], read: baseState, settle: async (other) => other.waitForFunction(() => window.__CONSORSOFFICE_BASE_STUDIO__.getState().tables[0].records[1].values.f2 == 20, undefined, TICK) });
    assert.deepEqual(state, internal);
    await undoLast(page);
    await page.waitForFunction(() => window.__CONSORSOFFICE_BASE_STUDIO__.getState().tables[0].records[1].values.f1 === "둘째", undefined, TICK);
  }],

  ["BASE: a failure while a cell is typed puts the table back and the internal path adds the rows with the same result", async (page) => {
    await seedBase(page);
    await page.evaluate(() => {
      let count = 0;
      document.getElementById("pane-base").addEventListener("beforeinput", (event) => {
        count += 1;
        if (count === 2) event.preventDefault();
      }, true);
    });
    const op = { op: "base.add_records", records: [{ 이름: "셋째 레코드 이름", 수량: 30 }] };
    await askCopilot(page, "레코드를 추가해 주세요", [[op]]);
    await acceptChange(page);
    await finishPlay(page);
    const state = await baseState(page);
    assert.deepEqual(state, [["첫째", "1"], ["둘째", "2"], ["셋째 레코드 이름", "30"]]);
    assert.ok((await why(page))?.failure, "the real run failed: " + JSON.stringify(await why(page)));
    const internal = await internalResult(page, { seed: seedBase, prompt: "레코드를 추가해 주세요", answers: [[op]], read: baseState, settle: baseCount(3) });
    assert.deepEqual(state, internal);
  }],
];
const boardNodes = (page) => page.evaluate(() => window.__CONSORSOFFICE_BOARD_STUDIO__.getState().nodes.map((n) => ({ kind: n.kind, shapeType: n.shapeType, x: n.x, y: n.y, w: n.w, h: n.h, text: n.text })));
// Nodes the pointer dragged are within a screen pixel or two of the internal path's frames (world units); their kind, shape and text are exactly the same.
function sameNodes(real, internal) {
  assert.deepEqual(real.map((n) => [n.kind, n.shapeType, n.text]), internal.map((n) => [n.kind, n.shapeType, n.text]));
  real.forEach((n, i) => {
    for (const key of ["x", "y", "w", "h"]) assert.ok(Math.abs(n[key] - internal[i][key]) <= 4, `${key} ${n[key]} is within 4 of ${internal[i][key]}`);
  });
}
const GRAPH = { op: "board.add_graph", nodes: [{ id: "a", text: "접수" }, { id: "b", text: "검토 단계" }] };

export const copilotRealBoardSteps = [
  ["BOARD: the pointer presses the shape tool for each node, drags the node and its corner to the frame, and types its label", async (page) => {
    await probe(page);
    await askCopilot(page, "흐름도를 그려 주세요", [[GRAPH]]);
    await acceptChange(page);
    await waitPartial(page, () => document.querySelectorAll("#board-node-layer .board-node").length >= 1);
    await finishPlay(page);
    const log = await eventLog(page);
    assert.equal((await why(page)).failure, null, "the pointer finished the whole answer by hand: " + JSON.stringify(await why(page)));
    const tool = log.filter((e) => e.type === "click" && e.id === "btn-board-add-shape");
    assert.equal(tool.length, 2, "the shape tool was pressed once per node");
    for (const e of tool) assert.ok(e.x >= e.rect.left && e.x <= e.rect.right && e.y >= e.rect.top && e.y <= e.rect.bottom, "inside the tool button");
    assertPressesInside(log, 4);
    const nodes = await boardNodes(page);
    assert.equal(nodes.length, 2);
    const internal = await internalResult(page, { seed: async () => {}, prompt: "흐름도를 그려 주세요", answers: [[GRAPH]], read: boardNodes, settle: (other) => other.waitForFunction(() => window.__CONSORSOFFICE_BOARD_STUDIO__.getState().nodes.length === 2, undefined, TICK) });
    sameNodes(nodes, internal);
    await undoLast(page);
    await page.waitForFunction(() => window.__CONSORSOFFICE_BOARD_STUDIO__.getState().nodes.length === 0, undefined, TICK);
  }],

  ["BOARD: a failure while a node's label is typed puts the board back and the internal path draws the graph", async (page) => {
    await page.evaluate(() => {
      let count = 0;
      document.getElementById("pane-board").addEventListener("beforeinput", (event) => {
        count += 1;
        if (count === 2) event.preventDefault();
      }, true);
    });
    await askCopilot(page, "흐름도를 그려 주세요", [[GRAPH]]);
    await acceptChange(page);
    await finishPlay(page);
    assert.ok((await why(page))?.failure, "the real run failed: " + JSON.stringify(await why(page)));
    const nodes = await boardNodes(page);
    assert.equal(nodes.length, 2);
    const internal = await internalResult(page, { seed: async () => {}, prompt: "흐름도를 그려 주세요", answers: [[GRAPH]], read: boardNodes, settle: (other) => other.waitForFunction(() => window.__CONSORSOFFICE_BOARD_STUDIO__.getState().nodes.length === 2, undefined, TICK) });
    sameNodes(nodes, internal);
  }],
];
