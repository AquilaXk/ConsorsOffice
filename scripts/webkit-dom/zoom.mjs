import assert from "node:assert/strict";
import { iconButtonGuardStep } from "./icon-buttons.mjs";
import { slideStagePoint } from "./support.mjs";

// The screen zoom (`stage.style.zoom` of the canvas, `card.style.zoom` of the print preview) in a real browser engine.
//
// CSS `zoom` has two behaviors in the wild. Before its standardization (WebKit before 26.4: the build the macOS CI runner
// downloads is WebKit 26.0, and the WebKitGTK of older distributions) `getBoundingClientRect` of a zoomed element answers in the
// unzoomed units of the element; after it (Chromium 128+, WebKit 26.4+) in screen units. Both draw the same pixels and hit-test
// alike. A step here therefore measures what the engine drew and hit-tested: the box of the protocol (`locator.boundingBox`, the
// place a click aims at on both behaviors), the element under a point and what a click or a drag changes. Nothing is read from
// `getBoundingClientRect` of a zoomed element in a check, so a step gives one verdict for either behavior (PD-456).

const EDITOR = "#doc-editor";
const SLIDE = "#slide-stage-box";

const td = (ref) => `#pane-sheet td[data-cell="${ref}"]`;
const th = (col) => `#pane-sheet th[data-col="${col}"]`;
const setZoom = async (page, percent) => {
  await page.evaluate((p) => window.__CONSORSOFFICE_ZOOM__.apply(p), percent);
  // SLIDE scales its stage alone (the rail and notes stay at 100%); DOC and SHEET zoom the canvas stage.
  await page.waitForFunction((p) => {
    const app = document.getElementById("app");
    if (app?.dataset.module === "SLIDE") {
      const slide = document.getElementById("slide-stage-box");
      return p === 100 ? !slide.style.getPropertyValue("--slide-scale") : slide.style.getPropertyValue("--slide-scale") === String(p / 100);
    }
    return document.querySelector(".canvas-stage")?.style.zoom === `${p}%`;
  }, percent);
  // ResizeObserver redraws the virtualized sheet grid on the animation frame after zoom changes; wait two frames so
  // any rebuilt header/cell nodes have finished layout before querying protocol bounding boxes.
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
};
const near = (actual, expected, tolerance, what) => assert.ok(Math.abs(actual - expected) <= tolerance, `${what}: ${actual} is not within ${tolerance} of ${expected}`);
// The box on the screen of the first match, once it is there (a zoom change redraws the grid).
const boxOf = async (page, selector) => {
  const target = page.locator(selector).first();
  for (let attempt = 0; attempt < 10; attempt += 1) {
    await target.waitFor({ state: "visible" });
    const box = await target.boundingBox();
    if (box) return box;
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
  }
  throw new Error(`boundingBox stayed null for ${selector}`);
};
const center = (box) => [box.x + box.width / 2, box.y + box.height / 2];

// For the log of the run: what `getBoundingClientRect` says of a zoomed element next to what the protocol says it is.
const said = async (page, selector) => {
  const rect = await page.evaluate((s) => document.querySelector(s).getBoundingClientRect().width, selector);
  return `getBoundingClientRect says ${Math.round(rect)} of ${Math.round((await boxOf(page, selector)).width)} px`;
};

async function dragBy(page, from, dx, dy = 0) {
  await page.mouse.move(from[0], from[1]);
  await page.mouse.down();
  await page.mouse.move(from[0] + dx, from[1] + dy, { steps: 6 });
  await page.mouse.up();
}

// A real PNG of the given size, made by the page's own canvas, inserted as a picture and selected.
async function insertPicture(page, width, height) {
  await page.click(`${EDITOR} p`);
  await page.evaluate(async ([w, h]) => {
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    canvas.getContext("2d").fillRect(0, 0, w, h);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    window.__CONSORSOFFICE_DOC_IMAGE_API__.insertImageBytes(new Uint8Array(await blob.arrayBuffer()), "표본.png");
  }, [width, height]);
  await page.waitForSelector(`${EDITOR} img.doc-inline-image`);
  await page.click(`${EDITOR} img.doc-inline-image`);
}

// The status bar zoom slider measured from its 100% thumb position: the track box, the x that maps to 100%,
// and a left drag in 1px steps that records the preview label, slider box and canvas zoom after each move.
async function dragStatusZoomLeft(page, steps, prepare) {
  await page.evaluate(() => document.getElementById("status-zoom-label").click());
  await page.waitForFunction(() => document.getElementById("status-zoom-label").textContent === "100%");
  const geom = await page.evaluate(() => {
    const slider = document.getElementById("status-zoom-slider");
    const label = document.getElementById("status-zoom-label");
    const group = document.querySelector(".statusbar-zoom-group");
    const s = slider.getBoundingClientRect();
    const l = label.getBoundingClientRect();
    const g = group.getBoundingClientRect();
    return { x: s.x, y: s.y, width: s.width, height: s.height, min: Number(slider.min), max: Number(slider.max), labelWidth: l.width, groupX: g.x };
  });
  const thumbWidth = 5;
  const startX = geom.x + thumbWidth / 2 + ((100 - geom.min) / (geom.max - geom.min)) * (geom.width - thumbWidth);
  const y = geom.y + geom.height / 2;
  if (prepare) await page.evaluate(prepare);
  await page.mouse.move(startX, y);
  await page.mouse.down();
  const trace = [];
  for (let dx = 1; dx <= steps; dx += 1) {
    await page.mouse.move(startX - dx, y);
    await page.waitForTimeout(10);
    trace.push(await page.evaluate(() => {
      const slider = document.getElementById("status-zoom-slider");
      const label = document.getElementById("status-zoom-label");
      const s = slider.getBoundingClientRect();
      return {
        value: Number(slider.value),
        label: label.textContent,
        labelWidth: Number(label.getBoundingClientRect().width.toFixed(2)),
        sliderX: Number(s.x.toFixed(2)),
        groupX: Number(document.querySelector(".statusbar-zoom-group").getBoundingClientRect().x.toFixed(2)),
        zoom: document.querySelector(".canvas-stage")?.style.zoom || "",
      };
    }));
  }
  const mid = await page.evaluate(() => window.__ZOOM_DRAG__ ? { inputs: window.__ZOOM_DRAG__.inputs, commits: window.__ZOOM_DRAG__.commits } : null);
  await page.mouse.up();
  await page.waitForTimeout(80);
  const after = await page.evaluate(() => {
    const slider = document.getElementById("status-zoom-slider");
    const label = document.getElementById("status-zoom-label");
    return {
      value: Number(slider.value),
      label: label.textContent,
      zoom: document.querySelector(".canvas-stage")?.style.zoom || "",
      commits: window.__ZOOM_DRAG__?.commits ?? null,
      inputs: window.__ZOOM_DRAG__?.inputs ?? null,
    };
  });
  return { geom, trace, mid, after };
}

const watchZoomSliderCommits = () => {
  window.__ZOOM_DRAG__ = { inputs: 0, commits: 0 };
  const slider = document.getElementById("status-zoom-slider");
  const stage = document.querySelector(".canvas-stage");
  slider.addEventListener("input", () => { window.__ZOOM_DRAG__.inputs += 1; });
  const observer = new MutationObserver(() => { window.__ZOOM_DRAG__.commits += 1; });
  observer.observe(stage, { attributes: true, attributeFilter: ["style"] });
};

export const zoomSteps = {
  doc: [
    ["screen zoom 100% to 150%: the page is drawn 1.5 times as wide and high, and a click on a paragraph puts the caret in it", async (page) => {
      await page.evaluate(() => {
        document.getElementById("doc-editor").replaceChildren(
          ...["첫 문단", "둘째 문단", "셋째 문단"].map((text) => Object.assign(document.createElement("p"), { textContent: text }))
        );
      });
      const before = await boxOf(page, EDITOR);
      await setZoom(page, 150);
      const after = await boxOf(page, EDITOR);
      near(after.width / before.width, 1.5, 0.02, "the width of the page");
      near(after.height / before.height, 1.5, 0.02, "the height of the page");
      console.log(`     engine: page at 150%, ${await said(page, EDITOR)}`);
      const [x, y] = center(await boxOf(page, `${EDITOR} p:nth-child(2)`));
      const under = await page.evaluate(([px, py]) => document.elementFromPoint(px, py)?.closest("p")?.textContent, [x, y]);
      assert.equal(under, "둘째 문단", "the element under the point is the paragraph drawn there");
      await page.mouse.click(x, y);
      const caret = await page.evaluate(() => document.getSelection().anchorNode?.parentElement?.closest("p")?.textContent);
      assert.equal(caret, "둘째 문단", "the caret is in the paragraph that was clicked");
      await setZoom(page, 100);
      near((await boxOf(page, EDITOR)).width, before.width, 1, "back at 100% the page has its first width");
    }],

    ["print preview zoom steps up to 150%: a page card is drawn as many times larger as the zoom grew", async (page) => {
      await page.evaluate(() => document.querySelector('[data-studio-menu-cmd="view-multipage"]').click());
      await page.waitForSelector("#print-preview-pane:not([hidden]) .print-preview-sheet");
      const card = "#print-preview-stage .print-preview-sheet";
      const label = async () => Number.parseInt(await page.textContent("#pp-zoom-label"), 10);
      await page.waitForFunction(() => /^\d+%$/.test(document.getElementById("pp-zoom-label").textContent));
      const first = await label();
      assert.ok(first < 150, `the preview opens below 150% (${first}%)`);
      const base = await boxOf(page, card);
      while ((await label()) < 150) await page.click("#btn-pp-zoom-in");
      assert.equal(await label(), 150, "the steps of the preview stop at 150%");
      const grown = await boxOf(page, card);
      console.log(`     engine: card ${Math.round(base.width)}x${Math.round(base.height)} at ${first}%, ${Math.round(grown.width)}x${Math.round(grown.height)} at 150%, ${await said(page, card)}`);
      near(grown.width / base.width, 150 / first, 0.03, "the width of the card follows the zoom");
      near(grown.height / base.height, 150 / first, 0.03, "the height of the card follows the zoom");
    }],

    ["screen zoom 150%: the frame of a selected picture sits on it, and its east handle grows it by what the pointer moved", async (page) => {
      await insertPicture(page, 120, 80);
      await setZoom(page, 150);
      const frame = "#doc-image-resizer";
      const picture = `${EDITOR} img.doc-inline-image`;
      await page.click(picture);
      await page.waitForSelector(`${frame}:not([hidden])`);
      const on = await boxOf(page, picture);
      const around = await boxOf(page, frame);
      near(around.x, on.x, 3, "the frame starts where the picture starts");
      near(around.y, on.y, 3, "the frame starts at the top of the picture");
      near(around.width, on.width, 3, "the frame is as wide as the picture");
      const handle = await boxOf(page, `${frame} [data-resize-dir="e"]`);
      await dragBy(page, center(handle), 30);
      const after = await boxOf(page, picture);
      near(after.width - on.width, 30, 3, "the picture grew by the 30 screen px the pointer moved");
    }],

    ["status bar zoom slider drag: value label previews at once, canvas commits are throttled, release flushes, and the slider stays under the pointer across 100%", async (page) => {
      const { geom, trace, mid, after } = await dragStatusZoomLeft(page, 12, watchZoomSliderCommits);
      assert.equal(trace.length, 12);
      for (const [i, t] of trace.entries()) {
        assert.equal(t.label, `${t.value}%`, `preview label follows the dragged value at step ${i + 1}`);
        near(t.sliderX, geom.x, 0.5, `slider x at step ${i + 1}`);
        near(t.groupX, geom.groupX, 0.5, `zoom group x at step ${i + 1}`);
        near(t.labelWidth, geom.labelWidth, 0.5, `label width at step ${i + 1}`);
      }
      for (let i = 1; i < trace.length; i += 1) assert.ok(trace[i].value <= trace[i - 1].value, `values descend while dragging left: ${trace.map((t) => t.value).join(",")}`);
      assert.ok(trace[trace.length - 1].value < 100, `the drag crossed 100% (${trace.map((t) => t.value).join(",")})`);
      assert.ok(mid && mid.inputs >= 4, `the drag sent input events (${JSON.stringify(mid)})`);
      assert.ok(mid.commits >= 1 && mid.commits < mid.inputs, `canvas commits were throttled (${JSON.stringify(mid)})`);
      assert.equal(after.label, `${after.value}%`);
      assert.equal(after.zoom, `${after.value}%`, "release flushed the last dragged value to the canvas");
      const settledCommits = after.commits;
      await page.waitForTimeout(80);
      assert.equal(await page.evaluate(() => window.__ZOOM_DRAG__.commits), settledCommits, "no delayed commit follows the release");
      console.log(`     engine: doc zoom drag inputs=${mid.inputs}, canvas commits while dragging=${mid.commits}, final=${after.value}%`);
    }],

    iconButtonGuardStep("DOC"),
  ],

  sheet: [
    ["screen zoom 100% to 150%: a cell is drawn 1.5 times as large, a click and a drag select the cells drawn under the pointer", async (page) => {
      const before = await boxOf(page, td("B3"));
      await setZoom(page, 150);
      const after = await boxOf(page, td("B3"));
      near(after.width / before.width, 1.5, 0.03, "the width of a cell");
      near(after.height / before.height, 1.5, 0.03, "the height of a cell");
      console.log(`     engine: cell at 150%, ${await said(page, td("B3"))}`);
      const from = center(after);
      assert.equal(await page.evaluate(([px, py]) => document.elementFromPoint(px, py)?.dataset.cell, from), "B3");
      await page.mouse.click(from[0], from[1]);
      assert.equal(await page.textContent("#active-cell-ref"), "B3");
      const to = center(await boxOf(page, td("C4")));
      await page.mouse.move(from[0], from[1]);
      await page.mouse.down();
      await page.mouse.move(to[0], to[1], { steps: 6 });
      await page.mouse.up();
      const picked = await page.$$eval("#pane-sheet td.in-range, #pane-sheet td.selected-cell", (cells) => cells.map((c) => c.dataset.cell).sort((a, b) => a.localeCompare(b)));
      assert.deepEqual(picked, ["B3", "B4", "C3", "C4"], "the drag from B3 to C4 selects the four cells it crossed");
    }],

    ["screen zoom 150%: a drag of a column header edge widens the column by what the pointer moved on the screen", async (page) => {
      await setZoom(page, 150);
      await page.waitForSelector(th("B"), { state: "visible" });
      const header = await boxOf(page, th("B"));
      await dragBy(page, [header.x + header.width - 2, header.y + header.height / 2], 30);
      near((await boxOf(page, th("B"))).width - header.width, 30, 3, "the column grew by the 30 screen px the pointer moved");
    }],

    ["screen zoom 150%: a drag of a row header edge makes the row taller by what the pointer moved on the screen", async (page) => {
      await setZoom(page, 150);
      const row = '#pane-sheet th[data-row="3"]';
      await page.waitForSelector(row, { state: "visible" });
      const header = await boxOf(page, row);
      const edge = await boxOf(page, `${row} .row-resizer`);
      await dragBy(page, center(edge), 0, 30);
      near((await boxOf(page, row)).height - header.height, 30, 4, "the row grew by the 30 screen px the pointer moved");
    }],

    ["screen zoom 150%: Shift+F10 cell menu aligns with the zoomed cell box on screen", async (page) => {
      await setZoom(page, 150);
      const cell = await boxOf(page, td("B2"));
      const [cx, cy] = center(cell);
      await page.mouse.click(cx, cy);
      await page.keyboard.press("Shift+F10");
      await page.waitForSelector("#sheet-cell-menu:not([hidden])");
      const menu = await boxOf(page, "#sheet-cell-menu");
      const vh = await page.evaluate(() => window.innerHeight);
      near(menu.x, cell.x + 8, 6, "cell menu opens horizontally aligned with zoomed B2");
      near(menu.y, cell.y + cell.height, 6, "cell menu opens directly below zoomed B2");
      assert.ok(menu.y + menu.height <= vh, "cell menu stays inside the viewport");
      await page.keyboard.press("Escape");
    }],

    ["status bar zoom slider drag left in SHEET across 100%: the slider and percent label stay put and the value descends without a jump", async (page) => {
      const { geom, trace, after } = await dragStatusZoomLeft(page, 10, null);
      assert.equal(trace.length, 10);
      for (const [i, t] of trace.entries()) {
        assert.equal(t.label, `${t.value}%`, `preview label follows the dragged value at step ${i + 1}`);
        near(t.sliderX, geom.x, 0.5, `slider x at step ${i + 1}`);
        near(t.groupX, geom.groupX, 0.5, `zoom group x at step ${i + 1}`);
        near(t.labelWidth, geom.labelWidth, 0.5, `label width at step ${i + 1}`);
      }
      for (let i = 1; i < trace.length; i += 1) {
        const drop = trace[i - 1].value - trace[i].value;
        assert.ok(drop >= 0 && drop <= 15, `no jump while crossing 100% at step ${i + 1} (${trace.map((t) => t.value).join(",")})`);
      }
      assert.ok(trace[trace.length - 1].value < 100, `the drag crossed 100% (${trace.map((t) => t.value).join(",")})`);
      assert.equal(after.zoom, `${after.value}%`);
      console.log(`     engine: sheet zoom drag left ${trace.map((t) => t.value).join(",")}, slider x ${geom.x.toFixed(2)}`);
    }],

    iconButtonGuardStep("SHEET"),
  ],

  slide: [
    ["screen zoom 100% to 150%: the slide is not drawn smaller and keeps its ratio", async (page) => {
      const before = await boxOf(page, SLIDE);
      const mainBefore = await boxOf(page, ".slide-main-col");
      const railBefore = await boxOf(page, "#slide-thumb-list");
      const scrollBefore = await page.$eval(".slide-main-col", (el) => ({ left: el.scrollLeft, top: el.scrollTop }));
      await setZoom(page, 150);
      await page.waitForTimeout(200);
      const after = await boxOf(page, SLIDE);
      const mainAfter = await boxOf(page, ".slide-main-col");
      const railAfter = await boxOf(page, "#slide-thumb-list");
      const scrollAfter = await page.$eval(".slide-main-col", (el) => ({ left: el.scrollLeft, top: el.scrollTop }));
      const zoomed = await page.evaluate(() => {
        const slide = document.getElementById("slide-stage-box");
        return {
          scale: slide.style.getPropertyValue("--slide-scale"),
          transform: slide.style.transform,
          canvas: document.querySelector(".canvas-stage").style.zoom,
          railWidth: document.querySelector("#slide-thumb-list").getBoundingClientRect().width,
        };
      });
      console.log(`     engine: slide ${Math.round(before.width)}x${Math.round(before.height)} at 100%, ${Math.round(after.width)}x${Math.round(after.height)} at 150%, ${await said(page, SLIDE)}`);
      assert.ok(after.width >= before.width - 1, `the slide at 150% (${Math.round(after.width)}) is narrower than at 100% (${Math.round(before.width)})`);
      near(after.width / before.width, 1.5, 0.05, "the slide stage is drawn at the applied zoom");
      near(after.height / before.height, 1.5, 0.05, "the slide height follows the applied zoom");
      near(after.width / after.height, before.width / before.height, 0.02, "the ratio of the slide");
      assert.equal(zoomed.scale, "1.5", "the slide stage alone takes the zoom");
      assert.equal(zoomed.transform, "scale(1.5)", "the slide stage is scaled around its corner");
      assert.equal(zoomed.canvas, "", "the canvas outside the stage is not zoomed");
      near(railAfter.width, railBefore.width, 0.5, "the slide rail width stays 258 px");
      near(railAfter.width, 258, 0.5, "the slide rail keeps its token width");
      near(after.x, before.x, 1, "the zoomed stage starts at the place the view showed");
      near(after.y, before.y, 1, "the zoomed stage stays at the top it had");
      assert.ok(before.y >= mainBefore.y - 0.5, `the stage starts inside its column at 100% (${before.y} >= ${mainBefore.y})`);
      assert.ok(after.y >= mainAfter.y - 0.5, `the stage stays inside its column at 150% (${after.y} >= ${mainAfter.y})`);
      assert.deepEqual(scrollAfter, scrollBefore, "the scroll anchor of the slide column is kept");
    }],

    ["screen zoom 150%: an object follows a drag of the pointer by the same screen distance", async (page) => {
      await setZoom(page, 150);
      await page.waitForTimeout(200);
      const id = await page.evaluate(() => window.__CONSORSOFFICE_SLIDE_CANVAS__.addElement({ kind: "textbox", x: 100, y: 100, w: 400, h: 120, text: "끌기" })?.id);
      const card = `#slide-canvas-layer [data-element-id="${id}"]`;
      await page.waitForSelector(card);
      const box = await boxOf(page, card);
      const stage = await boxOf(page, SLIDE);
      const slideWidth = await page.evaluate(() => window.__CONSORSOFFICE_SLIDE_CANVAS__.stageSize().w);
      await dragBy(page, center(box), 60);
      const moved = await page.evaluate((i) => window.__CONSORSOFFICE_SLIDE_CANVAS__.getElements().find((e) => e.id === i).x, id);
      const expected = 100 + 60 * (slideWidth / stage.width);
      near(moved, expected, 4, `the object moved by 60 screen px: x = ${moved}, expected ${expected.toFixed(1)}`);
      near((await boxOf(page, card)).x - box.x, 60, 3, "and it is drawn 60 screen px further");
    }],

    ["screen zoom 150%: the rotate handle turns an object to the side the pointer went", async (page) => {
      await setZoom(page, 150);
      await page.waitForTimeout(200);
      const id = await page.evaluate(() => window.__CONSORSOFFICE_SLIDE_CANVAS__.addElement({ kind: "textbox", x: 100, y: 100, w: 400, h: 120, text: "돌리기" })?.id);
      const card = `#slide-canvas-layer [data-element-id="${id}"]`;
      await page.waitForSelector(card);
      await page.evaluate((i) => window.__CONSORSOFFICE_SLIDE_CANVAS__.selectElement(i), id);
      await page.waitForSelector(`${card} .slide-el-rotate`);
      const [cx, cy] = center(await boxOf(page, card));
      const grip = center(await boxOf(page, `${card} .slide-el-rotate`));
      await page.mouse.move(grip[0], grip[1]);
      await page.mouse.down();
      await page.mouse.move(cx + 200, cy, { steps: 6 });
      await page.mouse.up();
      const turned = await page.evaluate((i) => window.__CONSORSOFFICE_SLIDE_CANVAS__.getElements().find((e) => e.id === i).rot, id);
      near(turned, 90, 12, "the handle went from above the center to its right");
    }],

    ["screen zoom 150%: 개체 선택 rubber-band selects only the object enclosed on screen", async (page) => {
      await setZoom(page, 150);
      await page.waitForTimeout(200);
      const [a, b] = await page.evaluate(() => {
        const c = window.__CONSORSOFFICE_SLIDE_CANVAS__;
        const first = c.addElement({ kind: "textbox", x: 40, y: 30, w: 120, h: 50, text: "가" })?.id;
        const second = c.addElement({ kind: "textbox", x: 340, y: 200, w: 120, h: 50, text: "나" })?.id;
        c.setSelectedIds([]);
        window.__CONSORSOFFICE_SLIDE_RUN_ACT__("select-objects");
        return [first, second];
      });
      const firstBox = await boxOf(page, `#slide-canvas-layer [data-element-id="${a}"]`);
      const stageBox = await boxOf(page, SLIDE);
      const mainBox = await boxOf(page, ".slide-main-col");
      assert.ok(stageBox.y >= mainBox.y - 0.5, `the zoomed stage top is not clipped by the slide column (${stageBox.y} >= ${mainBox.y})`);
      // Start from the stage model's own corner (10,10), checked against the visible clip instead of the stage box origin.
      const start = await slideStagePoint(page, 10, 10);
      assert.ok(start.inside, `marquee start (${start.x.toFixed(1)}, ${start.y.toFixed(1)}) is inside the visible stage ${JSON.stringify(start.visible)}`);
      assert.equal(start.hitInsideStage, true, "the marquee starts on the stage itself, not on a toolbar covering it");
      await page.mouse.move(start.x, start.y);
      await page.mouse.down();
      await page.mouse.move(firstBox.x + firstBox.width + 6, firstBox.y + firstBox.height + 6, { steps: 4 });
      await page.mouse.up();
      const selected = await page.evaluate(() => window.__CONSORSOFFICE_SLIDE_CANVAS__.getSelectedIds());
      assert.deepEqual(selected, [a], `zoomed marquee selected [${selected}] instead of only [${a}] (excluding ${b})`);
      await page.keyboard.press("Escape");
    }],

    iconButtonGuardStep("SLIDE"),
  ],
};
