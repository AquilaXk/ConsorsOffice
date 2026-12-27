import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";

// The copilot's pointer on a slide and on a range of paragraphs (PD-304), in a real WebKit with real layout. The model's
// answers are a fixture: the page's `run_smart_assistant` calls for `copilot_run` and `copilot_list_models` are answered
// here and every other request goes to the real engine. What is measured is where the pointer's boxes really are.

const PANEL_MODEL = "#btn-copilot-model";
const ACCEPT = '#copilot-thread button[data-copilot-action="accept"]';
const KEEP = '#copilot-thread button[data-copilot-action="keep"]';
const REVIEW_BUTTONS = `${ACCEPT}, ${KEEP}`;
const CURSOR = "#eo-copilot-cursor-layer";
const COPILOT_PREFS_KEY = "consorsoffice.copilot.prefs.v1";
const FULL_RUN_MS = 25000;
const TICK = { timeout: 20000 };

/** Opts WebKit pointer-playback tests into animated mode (`instantApply: false`) while keeping the real product default (`true`). */
async function enablePointerPlayback(page) {
  await page.evaluate((key) => {
    let prefs = {};
    try {
      const raw = window.localStorage?.getItem(key);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) prefs = parsed;
      }
    } catch {}
    prefs.instantApply = false;
    try {
      window.localStorage?.setItem(key, JSON.stringify(prefs));
    } catch {}
  }, COPILOT_PREFS_KEY);
}

/** Answers the copilot's requests from `answers` (one per `copilot_run`, in order). */
async function fakeProvider(page, answers) {
  await page.route("**/api/ipc", async (route) => {
    const body = JSON.parse(route.request().postData() || "{}");
    const payload = body.command === "run_smart_assistant" ? JSON.parse(body.payload || "{}") : {};
    if (payload.action === "copilot_run") return route.fulfill({ json: { status: "ok", mode: "edit", reply: "고쳤습니다", updatedInPlace: true, locations: [], operations: answers.shift() } });
    if (payload.action === "copilot_list_models") return route.fulfill({ json: { status: "ok", models: [{ id: "fixture-model", name: "fixture-model" }] } });
    return route.continue();
  });
}

/** Opens the panel and picks a local provider (no key needed); leaves the panel ready for a prompt. */
export async function openCopilotPanel(page) {
  await enablePointerPlayback(page);
  if (!(await page.isVisible(PANEL_MODEL))) await page.click("#btn-copilot-toggle");
  const configured = await page.$eval(PANEL_MODEL, (el) => !/모델 선택/.test(el.textContent));
  if (!configured) {
    await page.click(PANEL_MODEL);
    await page.click('#copilot-model-menu button[data-quick-kind="ollama"]');
  }
}

/**
 * Opens the panel, picks a local provider (no key needed) and sends `prompt`; resolves when the answer's buttons are on screen:
 * 바꾸기 for an edit of what is there (previewed), 유지 for new content (already typed into the document as a draft, PD-386).
 */
export async function askCopilot(page, prompt, answers) {
  if (answers) await fakeProvider(page, answers);
  await openCopilotPanel(page);
  await page.fill("#copilot-input", prompt);
  await page.click("#btn-copilot-send");
  await page.waitForSelector(REVIEW_BUTTONS);
}

/** The visible preview overlays of every module (the cursor layer is a different element). */
export const PREVIEW_SELECTOR = ".eo-copilot-diff-block, .eo-copilot-cell-diff, .eo-copilot-range-diff, .eo-copilot-stage-diff";

/** 바꾸기 for a previewed edit (replayed by the pointer, then committed); a draft is typed in live with the pointer. */
export async function acceptChange(page) {
  if (await page.$(ACCEPT)) {
    await page.click(ACCEPT);
    await page.waitForSelector(ACCEPT, { state: "detached", timeout: FULL_RUN_MS });
    return;
  }
  await page.waitForSelector(`${CURSOR}:not([hidden]) .eo-copilot-label`);
}

/** Clicks 수락 for a previewed edit and waits until the replayed pointer is on screen with the preview still shown. */
export async function beginAcceptPlayback(page, preview = PREVIEW_SELECTOR) {
  await enablePointerPlayback(page);
  assert.ok(await page.$(ACCEPT), "a previewed change is waiting for 수락");
  await page.click(ACCEPT);
  await page.waitForSelector(`${CURSOR}:not([hidden]) .eo-copilot-label`, { timeout: FULL_RUN_MS });
  assert.equal(await page.textContent(`${CURSOR} .eo-copilot-label`), "코파일럿");
  if (preview) assert.ok((await page.locator(preview).count()) > 0, "the preview stays on screen while the replay runs");
}

/** Waits for the replayed accept to finish: pointer removed, preview cleared, 수락 settled. */
export async function finishAcceptPlayback(page, preview = PREVIEW_SELECTOR) {
  await page.waitForSelector(CURSOR, { state: "detached", timeout: FULL_RUN_MS });
  await page.waitForSelector(ACCEPT, { state: "detached", timeout: FULL_RUN_MS });
  if (preview) assert.equal(await page.locator(preview).count(), 0, "the preview clears after the replay commits");
}

/** Accepts a previewed edit with the pointer replay and checks layer, label, kept preview and final cleanup. */
export async function acceptChangeAnimated(page, preview = PREVIEW_SELECTOR) {
  await beginAcceptPlayback(page, preview);
  await finishAcceptPlayback(page, preview);
}

/** Accepts a previewed edit that may leave the legacy fallback at once, recording the pointer layer with a page observer. */
export async function acceptChangeReplayed(page) {
  await enablePointerPlayback(page);
  await page.evaluate(() => {
    const seen = { attached: false, visible: false, label: "" };
    window.__copilotCursorSeen = seen;
    const scan = (node) => {
      const layer = node?.id === "eo-copilot-cursor-layer" ? node : node?.querySelector?.("#eo-copilot-cursor-layer");
      if (!layer) return;
      seen.attached = true;
      if (!layer.hidden) seen.visible = true;
      const label = layer.querySelector(".eo-copilot-label")?.textContent;
      if (label) seen.label = label;
    };
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === "childList") for (const node of record.addedNodes) if (node.nodeType === 1) scan(node);
        if (record.type === "attributes" && record.target?.id === "eo-copilot-cursor-layer" && !record.target.hidden) {
          seen.attached = true;
          seen.visible = true;
          const label = record.target.querySelector(".eo-copilot-label")?.textContent;
          if (label) seen.label = label;
        }
      }
    });
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden"] });
    window.__copilotCursorObserver = observer;
  });
  await page.click(ACCEPT);
  await page.waitForSelector(ACCEPT, { state: "detached", timeout: FULL_RUN_MS });
  const seen = await page.evaluate(() => {
    window.__copilotCursorObserver?.disconnect();
    return window.__copilotCursorSeen;
  });
  assert.equal(seen?.visible, true, "the copilot pointer layer was shown during the accept replay");
  assert.equal(seen.label, "코파일럿");
  assert.equal(await page.locator(CURSOR).count(), 0, "the pointer layer is gone after the replay");
  assert.equal(await page.locator(PREVIEW_SELECTOR).count(), 0, "the preview clears after commit");
}

export async function finishPlay(page) {
  if (await page.$(CURSOR)) {
    await page.waitForSelector(CURSOR, { state: "detached", timeout: FULL_RUN_MS });
  }
}

/** 실행 취소 of the latest answer (a draft is kept first: the chip comes after the decision). */
export async function undoLast(page) {
  if (await page.$(KEEP)) await page.click(KEEP);
  await page.click("#copilot-thread .eo-copilot-undo-btn >> nth=-1");
}

const boxOf = (page, selector) => page.$eval(selector, (el) => {
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, width: r.width, height: r.height };
});
const near = (a, b, slack, label) => assert.ok(Math.abs(a - b) <= slack, `${label}: ${a} is not within ${slack} of ${b}`);

const textbox = (text, extra = {}) => ({ kind: "textbox", x: 120, y: 160, w: 360, h: 90, text, ...extra });

export const copilotSlideSteps = [
  ["the pointer draws a text box over the stage, selects it where it really is, types into it, and one undo removes it", async (page) => {
    const text = "포인터가 그린 글상자에 쓰는 내용";
    await askCopilot(page, "글상자를 넣어 주세요", [[{ op: "slide.add_element", element: textbox(text) }]]);
    assert.equal(await page.locator(ACCEPT).count(), 0, "new content has no 바꾸기: it is typed in as a draft");
    await acceptChange(page);
    assert.equal(await page.textContent(`${CURSOR} .eo-copilot-label`), "코파일럿");
    // The box stands where the answer says, as a share of the stage, and the selection is drawn over exactly that box.
    // (The box the home shape tile makes holds a default text first: wait for a part of the answer's own text.)
    await page.waitForFunction((full) => {
      const t = document.querySelector("#slide-canvas-layer .slide-el-textbox")?.textContent || "";
      return t.length > 0 && t.length < full.length && full.startsWith(t);
    }, text);
    const stage = await boxOf(page, "#slide-stage-box");
    const card = await boxOf(page, "#slide-canvas-layer .slide-el");
    near(card.left, stage.left + (120 / 960) * stage.width, 2, "card left");
    near(card.top, stage.top + (160 / 540) * stage.height, 2, "card top");
    near(card.width, (360 / 960) * stage.width, 2, "card width");
    const selection = await boxOf(page, `${CURSOR} .eo-copilot-selection`);
    near(selection.left, card.left, 2, "selection left");
    near(selection.top, card.top, 2, "selection top");
    near(selection.width, card.width, 2, "selection width");
    await finishPlay(page);
    assert.equal(await page.locator("#slide-canvas-layer .slide-el").count(), 1);
    assert.equal(await page.textContent("#slide-canvas-layer .slide-el-textbox"), text);
    await undoLast(page);
    await page.waitForFunction(() => document.querySelectorAll("#slide-canvas-layer .slide-el").length === 0);
  }],

  ["accepting a previewed object move replays the pointer over the box, keeps the preview and one undo restores it", async (page) => {
    const add = { op: "slide.update", elements: [{ id: "el-1", ...textbox("옮길 글상자", { x: 60, y: 80 }) }] };
    const move = { op: "slide.update", elements: [{ id: "el-1", ...textbox("옮길 글상자", { x: 520, y: 340 }) }] };
    await askCopilot(page, "넣어 주세요", [[add], [move]]);
    await acceptChangeAnimated(page);
    await page.waitForSelector("#slide-canvas-layer .slide-el");
    await askCopilot(page, "오른쪽 아래로 옮겨 주세요");
    const before = await boxOf(page, "#slide-canvas-layer .slide-el");
    await beginAcceptPlayback(page);
    assert.equal(await page.getAttribute(CURSOR, "aria-hidden"), "true", "the pointer layer stays hidden from assistive tech");
    assert.equal(await page.$eval(CURSOR, (el) => getComputedStyle(el).pointerEvents), "none", "the pointer layer accepts no pointer events");
    // The pointer grabs the old box first: its selection box sits on the old rectangle.
    await page.waitForFunction((rect) => Array.from(document.querySelectorAll("#eo-copilot-cursor-layer .eo-copilot-selection")).some((node) => {
      const r = node.getBoundingClientRect();
      return Math.abs(r.left - rect.left) < 3 && Math.abs(r.top - rect.top) < 3 && Math.abs(r.width - rect.width) < 3;
    }), before, TICK);
    await finishAcceptPlayback(page);
    assert.equal(await page.locator(CURSOR).count(), 0, "the pointer layer is gone after the move replay");
    const after = await boxOf(page, "#slide-canvas-layer .slide-el");
    assert.ok(after.left > before.left + 100 && after.top > before.top + 100, "the box is at its new place");
    await undoLast(page);
    await page.waitForFunction((left) => Math.abs(document.querySelector("#slide-canvas-layer .slide-el").getBoundingClientRect().left - left) < 2, before.left);
  }],

  ["SLIDE: ghost text prediction appears in a text box, Esc dismisses it, Tab inserts it, and one undo removes it", async (page) => {
    await page.route("**/api/ipc", async (route) => {
      const body = JSON.parse(route.request().postData() || "{}");
      const payload = body.command === "run_smart_assistant" ? JSON.parse(body.payload || "{}") : {};
      if (payload.action === "copilot_list_models") {
        return route.fulfill({ json: { status: "ok", models: [{ id: "fixture-model", name: "fixture-model" }] } });
      }
      if (payload.action === "copilot_run") {
        if (payload.lightweight) {
          return route.fulfill({ json: { status: "ok", mode: "ask", reply: "이어지는 예측 구절입니다.", operations: [], locations: [] } });
        }
        return route.fulfill({ json: { status: "ok", mode: "ask", reply: "확인", operations: [], locations: [] } });
      }
      return route.continue();
    });
    if (!(await page.isVisible(PANEL_MODEL))) await page.click("#btn-copilot-toggle");
    await page.click(PANEL_MODEL);
    await page.click('#copilot-model-menu button[data-quick-kind="ollama"]');
    await page.click("#btn-copilot-more");
    assert.equal(await page.isVisible("#btn-copilot-ghost"), true, "SLIDE shows the text prediction item");
    await page.click("#btn-copilot-ghost");
    assert.equal(await page.getAttribute("#btn-copilot-ghost", "aria-pressed"), "true");

    await page.evaluate(() => {
      globalThis.__CONSORSOFFICE_SLIDE_CANVAS__.addElement({
        kind: "textbox", x: 120, y: 160, w: 360, h: 90, text: "슬라이드 초안 문장 ",
      });
    });
    const boxSelector = "#slide-canvas-layer .slide-el-textbox";
    await page.dblclick(boxSelector);
    await page.keyboard.press("End");
    await page.keyboard.type("계속 ");
    await page.waitForSelector(".eo-copilot-ghost-overlay");

    const geometry = await page.evaluate(() => {
      const overlay = document.querySelector(".eo-copilot-ghost-overlay");
      const box = document.querySelector("#slide-canvas-layer .slide-el-textbox");
      const card = overlay.parentElement;
      const r = overlay.getBoundingClientRect(), c = card.getBoundingClientRect();
      return {
        insideBox: box.contains(overlay),
        insideCard: r.left >= c.left - 0.5 && r.right <= c.right + 0.5 && r.top >= c.top - 0.5 && r.bottom <= c.bottom + 0.5,
        inStage: Boolean(overlay.closest("#slide-canvas-layer")),
      };
    });
    assert.equal(geometry.insideBox, false, "ghost overlay sits outside the editable text node");
    assert.equal(geometry.insideCard, true, "ghost overlay stays inside the text box card bounds");
    assert.equal(geometry.inStage, true);

    await page.keyboard.press("Escape");
    await page.waitForSelector(".eo-copilot-ghost-overlay", { state: "detached" });
    assert.equal((await page.textContent(boxSelector)).trim(), "슬라이드 초안 문장 계속");

    await page.keyboard.type("더 ");
    await page.waitForSelector(".eo-copilot-ghost-overlay");
    await page.keyboard.press("Tab");
    await page.waitForSelector(".eo-copilot-ghost-overlay", { state: "detached" });
    assert.equal(await page.textContent(boxSelector), "슬라이드 초안 문장 계속 더 이어지는 예측 구절입니다.");

    await page.evaluate(() => document.querySelector('.md-item[data-studio-menu-cmd="studio-undo"]')?.click());
    await page.waitForFunction(() => {
      const text = document.querySelector("#slide-canvas-layer .slide-el-textbox")?.textContent || "";
      return text === "슬라이드 초안 문장 계속 더 ";
    });
  }],

  ["a new slide opens as a blank thumbnail with its layout, its title is typed, and the real slide replaces it", async (page) => {
    const title = "새 슬라이드의 제목";
    await askCopilot(page, "슬라이드를 추가해 주세요", [[{ op: "slide.add", title, bullets: ["첫째", "둘째"], layout: "twoColumn" }]]);
    assert.equal(await page.locator("#slide-thumb-list .slide-thumb").count(), 1);
    await acceptChange(page);
    await page.waitForFunction(() => document.querySelectorAll("#slide-thumb-list .slide-thumb").length === 2);
    assert.equal(await page.$eval("#slide-stage-box", (el) => el.dataset.layout), "twoColumn");
    await page.waitForFunction((full) => {
      const t = document.getElementById("slide-title-zone").textContent.trim();
      return t.length > 0 && t.length < full;
    }, title.length);
    await finishPlay(page);
    assert.equal(await page.locator("#slide-thumb-list .slide-thumb").count(), 2);
    assert.equal((await page.textContent("#slide-title-zone")).trim(), title);
    await undoLast(page);
    await page.waitForFunction(() => document.querySelectorAll("#slide-thumb-list .slide-thumb").length === 1);
  }],
];

const PARAGRAPHS = ["첫째 문단입니다", "둘째 문단은 바뀔 범위의 처음입니다", "셋째 문단은 바뀔 범위의 끝입니다", "넷째 문단입니다"];
const paragraphTexts = (page) => page.$$eval("#doc-editor > p:not(.manuscript-notice):not(.eo-copilot-ghost)", (nodes) => nodes.map((p) => p.textContent));

const buttonLabels = (page) => page.$$eval("#copilot-thread .eo-copilot-review-btn", (nodes) => nodes.map((b) => b.textContent.trim()));
// The panel's button states are kept as screenshots in the capture directory (PD-386).
const shot = (page, name) => page.locator("#eo-copilot-shell").screenshot({ path: path.join(process.argv[2] || os.tmpdir(), `copilot-edit-${name}.png`) });
const seedParagraphs = (page) => page.evaluate((texts) => {
  document.getElementById("doc-editor").innerHTML = texts.map((t) => `<p>${t}</p>`).join("");
}, PARAGRAPHS);

// The panel draws its 24x24 stroke icons at fixed sizes (PD-388, PD-475): message/composer icons 16px, header buttons 14px,
// the chevrons of the model and mode buttons 16px at half opacity. A cropped mask once drew them 14px wide and dark.
const ICON_BOXES = [
  ["#btn-copilot-more .eo-icon", 14], ["#btn-copilot-close .eo-icon", 14], ["#btn-copilot-plus .eo-icon", 16], ["#btn-copilot-send .eo-icon", 16],
  ["#btn-copilot-model .eo-copilot-caret .eo-icon", 16], ["#btn-copilot-mode .eo-copilot-caret .eo-icon", 16],
  ["#copilot-thread .eo-copilot-meta-btn .eo-icon", 16],
];

export const copilotDocSteps = [
  ["the panel's icons are drawn at the sizes of their source: 16px, 14px in the header, half-opacity thin chevrons", async (page) => {
    await seedParagraphs(page);
    await askCopilot(page, "둘째 문단을 다시 써 주세요", [[{ op: "doc.replace_paragraphs", replacements: [{ index: 1, text: "다시 쓴 둘째 문단" }] }]]);
    for (const [selector, size] of ICON_BOXES) {
      const boxes = await page.$$eval(selector, (els) => els.map((el) => { const r = el.getBoundingClientRect(); return { w: r.width, h: r.height }; }));
      assert.ok(boxes.length > 0, `${selector} is on screen`);
      for (const box of boxes) assert.deepEqual(box, { w: size, h: size }, `${selector} is ${size}px`);
    }
    for (const selector of ["#btn-copilot-model .eo-copilot-caret", "#btn-copilot-mode .eo-copilot-caret"]) {
      assert.equal(await page.$eval(selector, (el) => getComputedStyle(el).opacity), "0.5", `${selector} is half opaque`);
    }
    // A thin stroke: the chevron's drawn extent is ~8.7px wide (the path `M5.5 9L12 15.5L18.5 9` of the 24 grid at 16px), not the box.
    const chevron = await page.$eval("#btn-copilot-model .eo-copilot-caret svg path", (path) => { const r = path.getBoundingClientRect(); return r.width; });
    assert.ok(chevron > 7 && chevron < 10, `chevron path ${chevron}px wide`);
  }],

  ["an edit of what is there waits as 수락 / 아래에 삽입 / 거절, and 아래에 삽입 keeps the original paragraph", async (page) => {
    await seedParagraphs(page);
    await askCopilot(page, "둘째 문단을 다시 써 주세요", [[{ op: "doc.replace_paragraphs", replacements: [{ index: 1, text: "다시 쓴 둘째 문단" }] }]]);
    assert.deepEqual(await buttonLabels(page), ["수락", "아래에 삽입", "거절"]);
    assert.deepEqual(await paragraphTexts(page), PARAGRAPHS, "the document is untouched until a button is pressed");
    await shot(page, "review-buttons");
    await page.click('#copilot-thread button[data-copilot-action="insert-below"]');
    await page.waitForFunction((n) => document.querySelectorAll("#doc-editor > p:not(.manuscript-notice)").length === n, PARAGRAPHS.length + 1);
    assert.deepEqual(await paragraphTexts(page), [PARAGRAPHS[0], PARAGRAPHS[1], "다시 쓴 둘째 문단", PARAGRAPHS[2], PARAGRAPHS[3]]);
    await shot(page, "inserted-below");
    await page.click("#copilot-thread .eo-copilot-undo-btn >> nth=-1");
    await page.waitForFunction((n) => document.querySelectorAll("#doc-editor > p:not(.manuscript-notice)").length === n, PARAGRAPHS.length);
    assert.deepEqual(await paragraphTexts(page), PARAGRAPHS);
  }],

  ["new content is typed in as a draft with 유지 / 되돌리기, and 되돌리기 puts the document back", async (page) => {
    await seedParagraphs(page);
    await askCopilot(page, "문단을 추가해 주세요", [[{ op: "doc.append", text: "새로 덧붙인 문단" }]]);
    assert.equal(await page.locator(ACCEPT).count(), 0, "no 수락 and no preview for new content");
    await finishPlay(page);
    assert.deepEqual(await paragraphTexts(page), [...PARAGRAPHS, "새로 덧붙인 문단"]);
    assert.deepEqual(await buttonLabels(page), ["유지", "되돌리기"]);
    await shot(page, "draft-buttons");
    await page.click('#copilot-thread button[data-copilot-action="discard"]');
    await page.waitForFunction((n) => document.querySelectorAll("#doc-editor > p:not(.manuscript-notice)").length === n, PARAGRAPHS.length);
    assert.deepEqual(await paragraphTexts(page), PARAGRAPHS);
    assert.match(await page.textContent("#copilot-thread"), /되돌림/);
    await shot(page, "draft-discarded");
  }],

  ["a previewed range replacement renders an opaque inline diff, replays the pointer while keeping it and commits on 바꾸기", async (page) => {
    await page.evaluate((texts) => {
      document.getElementById("doc-editor").innerHTML = texts.map((t) => `<p>${t}</p>`).join("");
    }, PARAGRAPHS);
    const op = { op: "doc.replace_paragraphs", startIndex: 1, endIndex: 2, blocks: [{ text: "새로 쓴 둘째 문단" }, { text: "새로 쓴 셋째 문단" }] };
    await askCopilot(page, "둘째와 셋째 문단을 바꿔 주세요", [[op]]);
    assert.deepEqual(await paragraphTexts(page), PARAGRAPHS, "the document is untouched before 바꾸기");
    await page.waitForSelector(".eo-copilot-diff-block");
    await beginAcceptPlayback(page, ".eo-copilot-diff-block");
    // The pointer drags over the replaced paragraphs: a selection box or the typing caret is inside the document.
    await page.waitForFunction(() => {
      const editor = document.getElementById("doc-editor")?.getBoundingClientRect();
      if (!editor) return false;
      const marks = [
        ...document.querySelectorAll("#eo-copilot-cursor-layer .eo-copilot-selection"),
        ...Array.from(document.querySelectorAll("#eo-copilot-cursor-layer .eo-copilot-text-caret")).filter((el) => !el.hidden),
      ];
      return marks.some((node) => {
        const r = node.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.left >= editor.left - 2 && r.right <= editor.right + 2 && r.top >= editor.top - 30 && r.bottom <= editor.bottom + 30;
      });
    }, undefined, TICK);
    await finishAcceptPlayback(page, ".eo-copilot-diff-block");
    assert.equal(await page.locator(CURSOR).count(), 0, "the pointer layer is gone after the replacement replay");
    assert.equal(await page.locator(".eo-copilot-diff-block").count(), 0, "preview overlay clears after the replay commits");
    assert.deepEqual(await paragraphTexts(page), [PARAGRAPHS[0], "새로 쓴 둘째 문단", "새로 쓴 셋째 문단", PARAGRAPHS[3]]);
    await undoLast(page);
    await page.waitForFunction((texts) => Array.from(document.querySelectorAll("#doc-editor > p:not(.manuscript-notice)")).map((p) => p.textContent).join("|") === texts.join("|"), PARAGRAPHS);
  }],

  ["text prediction renders outside the editor, dismisses on Escape, accepts on Tab, and chat Markdown renders safe tables", async (page) => {
    await page.route("**/api/ipc", async (route) => {
      const body = JSON.parse(route.request().postData() || "{}");
      const payload = body.command === "run_smart_assistant" ? JSON.parse(body.payload || "{}") : {};
      if (payload.action === "copilot_list_models") {
        return route.fulfill({ json: { status: "ok", models: [{ id: "fixture-model", name: "fixture-model" }] } });
      }
      if (payload.action === "copilot_run") {
        if (payload.selection?.range === "텍스트 예측") {
          return route.fulfill({ json: { status: "ok", mode: "ask", reply: "이어지는 예측 구절입니다.", operations: [], locations: [] } });
        }
        return route.fulfill({
          json: {
            status: "ok",
            mode: "ask",
            reply: "### 검토 결과\n핵심 수식은 `SUM(B2:B5)` 입니다.\n\n| 항목 | 수치 |\n| --- | --- |\n| 매출 | 120 |",
            operations: [],
            locations: [],
          },
        });
      }
      return route.continue();
    });

    if (!(await page.isVisible(PANEL_MODEL))) await page.click("#btn-copilot-toggle");
    await page.click(PANEL_MODEL);
    await page.click('#copilot-model-menu button[data-quick-kind="ollama"]');

    // 텍스트 예측은 ⋮ 메뉴의 켜기/끄기 항목이다(PD-388).
    await page.click("#btn-copilot-more");
    assert.equal((await page.textContent("#btn-copilot-ghost")).trim(), "텍스트 예측");
    await page.click("#btn-copilot-ghost");
    assert.equal(await page.getAttribute("#btn-copilot-ghost", "aria-pressed"), "true");
    assert.equal(await page.getAttribute("#btn-copilot-ghost", "aria-checked"), "true");

    await page.evaluate(() => {
      const ed = document.getElementById("doc-editor");
      ed.innerHTML = "<p><br></p>";
    });
    await page.click("#doc-editor p");
    await page.keyboard.type("초안 문장 ");
    await page.waitForSelector(".eo-copilot-ghost-overlay");
    assert.equal(await page.$eval("#doc-editor", (ed) => Boolean(ed.querySelector(".eo-copilot-ghost-overlay"))), false);

    await page.keyboard.press("Escape");
    await page.waitForSelector(".eo-copilot-ghost-overlay", { state: "detached" });
    assert.deepEqual(await paragraphTexts(page), ["초안 문장 "]);

    await page.keyboard.type("계속 ");
    await page.waitForSelector(".eo-copilot-ghost-overlay");

    // Verify coordinate alignment at 150% zoom and immediate reposition back to 100%
    const zoomDelta = await page.evaluate(() => {
      globalThis.__CONSORSOFFICE_ZOOM__.apply(150);
      const ov = document.querySelector(".eo-copilot-ghost-overlay").getBoundingClientRect();
      const cr = window.getSelection().getRangeAt(0).getBoundingClientRect();
      const dTop = Math.abs(ov.top - cr.top);
      const dLeft = Math.abs(ov.left - cr.left);
      globalThis.__CONSORSOFFICE_ZOOM__.apply(100);
      return { dTop, dLeft };
    });
    assert.ok(zoomDelta.dTop <= 6 && zoomDelta.dLeft <= 12, `zoomed ghost overlay misaligned: ${JSON.stringify(zoomDelta)}`);

    // ArrowLeft dismisses stale prediction, ArrowRight + text re-triggers, Tab accepts cleanly without stray <br>
    await page.keyboard.press("ArrowLeft");
    await page.waitForSelector(".eo-copilot-ghost-overlay", { state: "detached" });
    await page.keyboard.press("ArrowRight");
    await page.keyboard.type("더 ");
    await page.waitForSelector(".eo-copilot-ghost-overlay");
    await page.keyboard.press("Tab");
    await page.waitForSelector(".eo-copilot-ghost-overlay", { state: "detached" });
    assert.deepEqual(await paragraphTexts(page), ["초안 문장 계속 더 이어지는 예측 구절입니다."]);
    assert.equal(await page.$eval("#doc-editor p", (p) => p.querySelectorAll("br").length), 0);

    await page.click("#btn-copilot-mode");
    await page.click('#copilot-mode-menu [data-mode-choice="ask"]');
    await page.fill("#copilot-input", "표로 요약해 주세요");
    await page.click("#btn-copilot-send");
    await page.waitForSelector("#copilot-thread .eo-copilot-md-table-wrap");
    assert.equal(await page.locator("#eo-copilot-shell p").count(), 0);
    assert.equal(await page.getAttribute("#copilot-thread .eo-copilot-md-table-wrap", "role"), "region");
  }],
];

/** PD-572: 사용자 지정 지시문·더보기 메뉴의 다음 질문 예측·+ 메뉴 확장. */
export const copilotAdvPd553Steps = [[
  "코파일럿 사용자 지정 지시문·더보기 통합·+ 메뉴(PD-572)",
  async (page) => {
    await page.route("**/api/ipc", async (route) => {
      const body = JSON.parse(route.request().postData() || "{}");
      const payload = body.command === "run_smart_assistant" ? JSON.parse(body.payload || "{}") : {};
      if (payload.action === "copilot_list_models") {
        return route.fulfill({ json: { status: "ok", models: [{ id: "fixture-model", name: "fixture-model" }] } });
      }
      return route.continue();
    });
    await page.goto(new URL("/?module=DOC&win=w-pd553", page.url()).href);
    await openCopilotPanel(page);

    await page.click("#btn-copilot-more");
    const toggle = page.locator("#copilot-next-question-toggle");
    assert.equal(await toggle.getAttribute("role"), "menuitemcheckbox");
    assert.equal(await toggle.getAttribute("aria-checked"), "false");
    assert.equal(await page.locator("#copilot-model-dialog #copilot-next-question-toggle").count(), 0);
    await toggle.click();
    assert.equal(await toggle.getAttribute("aria-checked"), "true");

    await page.click("#btn-copilot-more");
    await page.click("#btn-copilot-settings");
    await page.waitForSelector("#copilot-model-dialog[open]", TICK);
    await page.evaluate(() => {
      const preset = document.getElementById("copilot-instruction-preset");
      preset.value = "formal";
      preset.dispatchEvent(new Event("change", { bubbles: true }));
      const custom = document.getElementById("copilot-custom-instruction");
      custom.value = "숫자는 쉼표로 구분";
      custom.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await page.click("#btn-copilot-model-ok");
    await page.waitForFunction(() => !document.getElementById("copilot-model-dialog").open, null, TICK);
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("consorsoffice.copilot.instructions.v1")));
    assert.deepEqual(saved, { preset: "formal", custom: "숫자는 쉼표로 구분" });

    await page.click("#btn-copilot-plus");
    await page.waitForSelector("#copilot-plus-menu:not([hidden])", TICK);
    const labels = await page.$$eval("#copilot-plus-menu button", (els) => els.map((el) => el.textContent.trim()));
    assert.ok(labels.includes("파일 첨부…"));
    assert.ok(labels.includes("외부 AI 앱 연동 (MCP)"));
    await page.click('#copilot-plus-menu [data-plus-action="attach"]');
    await page.waitForSelector('input[type="file"][aria-label="문맥 파일 첨부"]', { state: "attached", timeout: TICK.timeout });
    await page.click("#btn-copilot-plus");
    await page.click('#copilot-plus-menu [data-plus-action="mcp"]');
    await page.waitForSelector("#copilot-mcp-dialog[open]", TICK);
  },
]];
