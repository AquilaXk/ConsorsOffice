import assert from "node:assert/strict";
import path from "node:path";
import { askCopilot, beginAcceptPlayback, finishAcceptPlayback, openCopilotPanel, undoLast } from "./copilot.mjs";
import { editorCall, openSampleWithPanel, plainParagraph } from "./hwp.mjs";
import { REPO } from "./support.mjs";

// Copilot cursor display, movement and release on real documents in a real WebKit: the embedded HWP editor bundle,
// a decoded PDF document, and a Pages window. The test records the pointer layer itself, not the shell's expectations.

const CURSOR = "#eo-copilot-cursor-layer";
const TICK = { timeout: 20000 };
const PDF_SAMPLE = path.join(REPO, "fixtures/real-corpus/pdf/pdf-006.pdf");
const PARAGRAPHS = ["첫째 문단입니다", "둘째 문단은 바뀔 범위의 처음입니다", "셋째 문단은 바뀔 범위의 끝입니다", "넷째 문단입니다"];

/** Records the cursor layer's labels, status, pointer positions, selection/caret boxes and visibility until read. */
async function observeCursor(page) {
  await page.evaluate(() => {
    const trace = (window.__eoCursorTrace = { visible: false, labels: [], statuses: [], states: [], positions: [], boxes: [] });
    const scan = (layer) => {
      if (!layer || layer.hidden) return;
      trace.visible = true;
      const label = layer.querySelector(".eo-copilot-label")?.textContent || "";
      if (label && !trace.labels.includes(label)) trace.labels.push(label);
      const status = layer.querySelector(".eo-copilot-status");
      const statusText = status && !status.hidden ? status.textContent || "" : "";
      if (statusText && !trace.statuses.includes(statusText)) trace.statuses.push(statusText);
      const state = layer.dataset.presenceState || "";
      if (state && state !== "idle" && !trace.states.includes(state)) trace.states.push(state);
      const transform = layer.querySelector(".eo-copilot-pointer")?.style.transform || "";
      const match = /translate\(\s*(-?[\d.]+)px,\s*(-?[\d.]+)px\s*\)/.exec(transform);
      if (match) {
        const point = { x: Number(match[1]), y: Number(match[2]) };
        const last = trace.positions.at(-1);
        if (!last || Math.abs(last.x - point.x) > 0.5 || Math.abs(last.y - point.y) > 0.5) {
          if (trace.positions.length < 400) trace.positions.push(point);
        }
      }
      const recordBox = (rect) => {
        if (!(rect.width > 0 && rect.height > 0)) return;
        const key = [rect.left, rect.top, rect.width, rect.height].map((value) => Math.round(value * 10) / 10).join(",");
        if (!trace.boxes.some((box) => box.key === key)) {
          trace.boxes.push({ key, left: rect.left, top: rect.top, width: rect.width, height: rect.height, right: rect.right, bottom: rect.bottom });
        }
      };
      for (const node of layer.querySelectorAll(".eo-copilot-selection")) recordBox(node.getBoundingClientRect());
      for (const node of layer.querySelectorAll(".eo-copilot-text-caret")) {
        if (!node.hidden) recordBox(node.getBoundingClientRect());
      }
    };
    const observer = new MutationObserver(() => {
      scan(document.getElementById("eo-copilot-cursor-layer"));
    });
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["style", "hidden", "data-presence-state"] });
    window.__eoCursorObserver = observer;
  });
}

async function readCursorTrace(page) {
  return page.evaluate(() => {
    window.__eoCursorObserver?.disconnect();
    return window.__eoCursorTrace;
  });
}

function assertShownAndMoved(trace) {
  assert.equal(trace.visible, true, "the cursor layer was shown");
  assert.ok(trace.labels.includes("코파일럿"), `the cursor label is 코파일럿 (${JSON.stringify(trace.labels)})`);
  assert.ok(trace.positions.length >= 2, `the pointer moved through positions (${trace.positions.length})`);
  let spread = 0;
  for (const from of trace.positions) {
    for (const to of trace.positions) spread = Math.max(spread, Math.hypot(to.x - from.x, to.y - from.y));
  }
  assert.ok(spread > 20, `the pointer travelled across the window (${spread.toFixed(1)}px)`);
}

const inside = (box, frame, pad = 2) =>
  box.left >= frame.left - pad && box.top >= frame.top - pad && box.right <= frame.right + pad && box.bottom <= frame.bottom + pad;

const rectOf = (page, selector) => page.$eval(selector, (el) => {
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
});

/** Waits until the window's bootstrap has bound its controls (the title is set by the window bridge after UI binding). */
const waitForAppReady = (page) => page.waitForFunction(() => document.title.includes(" — "), undefined, TICK);

export const copilotCursorHwpSteps = [
  ["a previewed HWP replacement shows the pointer on the real editor paragraph, moves to it, and releases it", async (page) => {
    const doc = await openSampleWithPanel(page);
    const at = plainParagraph(doc);
    assert.ok(at >= 0, "the sample has a plain paragraph");
    const frame = await rectOf(page, "#hwp-frame");
    await observeCursor(page);
    await askCopilot(page, "다듬어 주세요", [[{ op: "doc.replace_paragraphs", replacements: [{ index: at, text: "커서로 고친 문단" }] }]]);
    await beginAcceptPlayback(page);
    await page.waitForFunction(() => Array.from(document.querySelectorAll("#eo-copilot-cursor-layer .eo-copilot-selection")).some((node) => {
      const r = node.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    }), undefined, TICK);
    await finishAcceptPlayback(page);
    const trace = await readCursorTrace(page);
    assertShownAndMoved(trace);
    const marks = trace.boxes.filter((box) => inside(box, frame));
    assert.ok(marks.length > 0, "a selection box or caret sits inside the editor frame");
    assert.ok(trace.positions.some((point) => point.x >= frame.left && point.x <= frame.right && point.y >= frame.top && point.y <= frame.bottom), "the pointer entered the editor frame");
    assert.equal(await page.locator(CURSOR).count(), 0, "the cursor layer is gone after the replay");
    await page.waitForFunction(async ({ index, expected }) => {
      const read = await window.__eoCall("readParagraphRange", { startIndex: index, count: 1 });
      return read.paragraphs?.[0]?.text === expected;
    }, { index: at, expected: "커서로 고친 문단" }, TICK);
    assert.equal((await editorCall(page, "readParagraphRange", { startIndex: at, count: 1 })).paragraphs[0].text, "커서로 고친 문단");
  }],
];

export const copilotCursorPdfSteps = [
  ["a cited real PDF page shows the pointer on the non-empty page card, moves to the next cited page, and releases it", async (page) => {
    await page.route("**/api/ipc", async (route) => {
      const body = JSON.parse(route.request().postData() || "{}");
      const payload = body.command === "run_smart_assistant" ? JSON.parse(body.payload || "{}") : {};
      if (payload.action === "copilot_list_models") return route.fulfill({ json: { status: "ok", models: [{ id: "fixture-model", name: "fixture-model" }] } });
      if (payload.action === "copilot_run") {
        return route.fulfill({
          json: {
            status: "ok",
            mode: "ask",
            reply: "2쪽과 3쪽에 있습니다",
            updatedInPlace: false,
            operations: [],
            locations: [{ module: "PDF", label: "2쪽", page: 2 }, { module: "PDF", label: "3쪽", page: 3 }],
          },
        });
      }
      return route.continue();
    });
    await waitForAppReady(page);
    await page.evaluate(() => { window.open = undefined; });
    await page.setInputFiles("#file-open-input", PDF_SAMPLE);
    await page.waitForSelector('#pane-pdf[data-empty="false"] #pdf-page-card:not([hidden])', { timeout: 30000 });
    await page.waitForFunction(() => /열기 완료/.test(document.getElementById("status-command-feedback")?.textContent || ""), undefined, { timeout: 30000 });
    const opened = await page.$eval("#pdf-page-card", (el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height, text: el.textContent.trim(), active: el.dataset.activePage || "" };
    });
    assert.ok(opened.width > 100 && opened.height > 100, `the real PDF page card has a non-zero box (${opened.width}x${opened.height})`);
    assert.ok(opened.text.length > 0, "the page card holds the decoded document text");
    assert.equal(opened.active, "1", "the opened PDF starts on page 1");
    await page.evaluate(() => {
      const history = (window.__eoPdfHistory = { pages: [], indicators: [] });
      const card = document.getElementById("pdf-page-card");
      const badge = document.getElementById("pdf-page-indicator");
      const push = () => {
        const page = card?.dataset.activePage || "";
        if (page && history.pages.at(-1) !== page) history.pages.push(page);
        const text = badge && !badge.hidden ? badge.textContent.trim() : "";
        if (text && history.indicators.at(-1) !== text) history.indicators.push(text);
      };
      push();
      const observer = new MutationObserver(push);
      observer.observe(card, { attributes: true });
      if (badge) observer.observe(badge, { attributes: true, childList: true, characterData: true, subtree: true });
      window.__eoPdfObserver = observer;
    });
    await observeCursor(page);
    await openCopilotPanel(page);
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const card = await page.$eval("#pdf-page-card", (el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
    });
    await page.fill("#copilot-input", "2쪽과 3쪽 내용을 알려 주세요");
    await page.click("#btn-copilot-send");
    await page.waitForSelector(`${CURSOR}:not([hidden]) .eo-copilot-label`, TICK);
    await page.waitForFunction(() => document.getElementById("pdf-page-card")?.dataset.activePage === "3"
      && document.querySelectorAll("#eo-copilot-cursor-layer .eo-copilot-selection").length > 0, undefined, TICK);
    await page.waitForSelector(CURSOR, { state: "detached", timeout: 20000 });
    const trace = await readCursorTrace(page);
    assertShownAndMoved(trace);
    assert.ok(trace.states.includes("reading") || trace.statuses.includes("읽는 중"), `the pointer is in its reading state (${JSON.stringify([trace.states, trace.statuses])})`);
    assert.ok(trace.boxes.some((box) => {
      return Math.abs(box.left - (card.left + 6)) <= 1.5 && Math.abs(box.top - (card.top + 6)) <= 1.5
        && Math.abs(box.width - (card.width - 12)) <= 1.5 && Math.abs(box.height - (card.height - 12)) <= 1.5;
    }), `the highlighted page box is the page card inset (boxes ${JSON.stringify(trace.boxes)} card ${JSON.stringify(card)})`);
    const center = { x: card.left + card.width / 2, y: card.top + card.height / 2 };
    assert.ok(trace.positions.some((point) => Math.hypot(point.x - center.x, point.y - center.y) <= 8), "the pointer moved to the middle of the page card");
    const history = await page.evaluate(() => {
      window.__eoPdfObserver?.disconnect();
      return window.__eoPdfHistory;
    });
    assert.ok(history.pages.includes("2") && history.pages.includes("3"), `the viewer visited both cited pages (${JSON.stringify(history.pages)})`);
    assert.ok(history.pages.indexOf("2") < history.pages.indexOf("3"), "page 2 is shown before page 3");
    assert.ok(history.indicators.includes("페이지 2 / 3") && history.indicators.at(-1) === "페이지 3 / 3", `the page indicator follows the cited pages (${JSON.stringify(history.indicators)})`);
    assert.equal(await page.locator(CURSOR).count(), 0, "the cursor layer is gone after the citation playback");
    const after = await page.$eval("#pdf-page-card", (el) => ({ text: el.textContent.trim(), active: el.dataset.activePage || "" }));
    assert.equal(after.text, opened.text, "the answer leaves the PDF text unchanged");
    assert.equal(after.active, "3", "the viewer stays on the last cited page");
  }],
];

export const copilotCursorPagesSteps = [
  ["a Pages window replays the pointer over a replaced paragraph range, moves to it, and releases it", async (page) => {
    await page.evaluate(() => {
      document.getElementById("doc-editor").dataset.eoDocFlavor = "pages";
      window.__CONSORSOFFICE_ACTIVATE_MODULE__("DOC");
    });
    await page.waitForSelector('#app[data-doc-flavor="pages"]', TICK);
    await page.evaluate((texts) => {
      document.getElementById("doc-editor").replaceChildren(...texts.map((text) => {
        const p = document.createElement("p");
        p.textContent = text;
        return p;
      }));
    }, PARAGRAPHS);
    const editor = await rectOf(page, "#doc-editor");
    await observeCursor(page);
    const op = { op: "doc.replace_paragraphs", startIndex: 1, endIndex: 2, blocks: [{ text: "Pages에서 고친 둘째 문단" }, { text: "Pages에서 고친 셋째 문단" }] };
    await askCopilot(page, "둘째와 셋째 문단을 바꿔 주세요", [[op]]);
    assert.equal(await page.locator("#eo-copilot-cursor-layer").count(), 0, "no cursor is drawn while the preview waits for 바꾸기");
    await beginAcceptPlayback(page, ".eo-copilot-diff-block");
    await page.waitForFunction(() => {
      const box = document.getElementById("doc-editor")?.getBoundingClientRect();
      if (!box) return false;
      return Array.from(document.querySelectorAll("#eo-copilot-cursor-layer .eo-copilot-selection")).some((node) => {
        const r = node.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.left >= box.left - 2 && r.right <= box.right + 2 && r.top >= box.top - 30 && r.bottom <= box.bottom + 30;
      });
    }, undefined, TICK);
    await finishAcceptPlayback(page, ".eo-copilot-diff-block");
    const trace = await readCursorTrace(page);
    assertShownAndMoved(trace);
    assert.ok(trace.boxes.some((box) => inside(box, editor)), "a selection box sits inside the Pages document");
    assert.ok(trace.positions.some((point) => point.x >= editor.left && point.x <= editor.right && point.y >= editor.top && point.y <= editor.bottom), "the pointer entered the Pages document");
    assert.equal(await page.locator(CURSOR).count(), 0, "the cursor layer is gone after the Pages replay");
    assert.equal(await page.$eval("#app", (el) => el.dataset.docFlavor), "pages", "the window keeps its Pages flavor");
    const texts = await page.$$eval("#doc-editor > p:not(.manuscript-notice):not(.eo-copilot-ghost)", (nodes) => nodes.map((p) => p.textContent));
    assert.deepEqual(texts, [PARAGRAPHS[0], "Pages에서 고친 둘째 문단", "Pages에서 고친 셋째 문단", PARAGRAPHS[3]]);
    await undoLast(page);
    await page.waitForFunction((expected) => Array.from(document.querySelectorAll("#doc-editor > p:not(.manuscript-notice)")).map((p) => p.textContent).join("|") === expected.join("|"), PARAGRAPHS, TICK);
  }],
];
