import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { acceptChange, askCopilot, beginAcceptPlayback, finishAcceptPlayback, finishPlay } from "./copilot.mjs";
import { pixelsAt } from "./support.mjs";

// The copilot's pointer on a sheet's format, chart and row change, on the datasheet and on the board (PD-387), in a real WebKit with
// real layout. What is measured is where the pointer's selection boxes really are: over the cells, the header, the button and the
// canvas the change is about. A frame in the middle of each performance is kept as a screenshot in the capture directory.

const TICK = { timeout: 20000 };

const shot = (page, name) => page.screenshot({ path: path.join(process.argv[2] || os.tmpdir(), `pointer-${name}.png`) });

const rectOf = (page, selector) => page.$eval(selector, (el) => {
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
});

const near = (a, b, slack, label) => assert.ok(Math.abs(a - b) <= slack, `${label}: ${a} is not within ${slack} of ${b}`);

/** Waits until a selection box matches `kind` against `arg` (the page's policy forbids sending a function, so the kinds live in the page) and returns that box. */
async function waitForSelection(page, kind, arg) {
  const handle = await page.waitForFunction(([name, value]) => {
    const close = (a, b) => Math.abs(a - b) < 3;
    const kinds = {
      // across the cells `value.left` to `value.right` (the drag has reached the far cell)
      across: (b) => close(b.left, value.left) && close(b.right, value.right),
      // a box to the right of `value` (a data range's right edge), big enough to be a chart frame
      right: (b) => b.left > value && b.width > 150,
      // over the rect `value` at its top left corner
      at: (b) => close(b.left, value.left) && close(b.top, value.top),
      // over a header: its corner and not wider than it
      header: (b) => close(b.left, value.left) && close(b.top, value.top) && b.width < value.width + 3,
      // over a row of the same top and wider than a cell
      row: (b) => close(b.top, value.top) && b.width > 100,
    };
    for (const node of document.querySelectorAll("#eo-copilot-cursor-layer .eo-copilot-selection")) {
      const r = node.getBoundingClientRect();
      const box = { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
      if (kinds[name](box)) return box;
    }
    return null;
  }, [kind, arg], TICK);
  return handle.jsonValue();
}

const cellRect = (page, coord) => rectOf(page, `#pane-sheet td[data-cell="${coord}"]`);
const DATA = { op: "sheet.write", cells: [{ coord: "A1", raw: "항목" }, { coord: "B1", raw: "값" }, { coord: "A2", raw: "가" }, { coord: "B2", raw: "10" }, { coord: "A3", raw: "나" }, { coord: "B3", raw: "20" }] };

/** Mounts the page's own copilot pointer layer (the pages shown to a user) and shows it. */
async function mountCursor(page) {
  await page.evaluate(() => {
    const api = window.__CONSORSOFFICE_COPILOT_CURSOR__;
    if (!api) throw new Error("the copilot cursor API is missing");
    window.__zindexCursor = api.createCopilotCursor({ document, win: window });
    window.__zindexCursor.show();
  });
}

/** Places the pointer at a point inside `selector` (fractions of its box) and waits two frames for layout/paint. */
async function placeCursorOn(page, selector, fx = 0.5, fy = 0.5) {
  const point = await page.$eval(selector, (el, [fractionX, fractionY]) => {
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width * fractionX, y: r.top + r.height * fractionY };
  }, [fx, fy]);
  await page.evaluate(({ x, y }) => window.__zindexCursor.place(x, y), point);
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  return point;
}

/** Opens the cell right-click menu on a fresh sheet through the page's own contextmenu handler. */
async function openSheetContextMenu(page) {
  await page.evaluate(() => {
    const cell = document.querySelector('#pane-sheet td[data-cell="B2"]');
    const r = cell.getBoundingClientRect();
    cell.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: r.left + 12, clientY: r.top + 12, button: 2, buttons: 2 }));
  });
  await page.waitForSelector("#sheet-cell-menu:not([hidden])");
}

/** The pointer layer's top-layer/label state and the element hit at the pointer tip while `pointer-events` stays none. */
function cursorOverlayState(page, selector) {
  return page.evaluate((targetSelector) => {
    const layer = document.getElementById("eo-copilot-cursor-layer");
    const target = document.querySelector(targetSelector);
    if (!layer || !target) return { ok: false, reason: "missing layer or target" };
    const pointer = layer.querySelector(".eo-copilot-pointer");
    const label = layer.querySelector(".eo-copilot-label");
    const pr = pointer?.getBoundingClientRect();
    const lr = label?.getBoundingClientRect();
    const tr = target.getBoundingClientRect();
    if (!pr || !lr || !tr.width || !tr.height) return { ok: false, reason: "empty rectangle" };
    const x = pr.left + 2;
    const y = pr.top + 2;
    const hit = document.elementFromPoint(x, y);
    const bg = getComputedStyle(label).backgroundColor.match(/\d+/g);
    return {
      ok: true,
      insideTarget: x >= tr.left && x <= tr.right && y >= tr.top && y <= tr.bottom,
      popoverOpen: layer.matches(":popover-open"),
      hidden: layer.hidden,
      pointerEvents: getComputedStyle(layer).pointerEvents,
      labelText: label.textContent,
      labelHidden: label.hidden,
      labelInside: lr.left >= 0 && lr.top >= 0 && lr.right <= innerWidth && lr.bottom <= innerHeight,
      labelBg: bg ? bg.slice(0, 3).map(Number) : null,
      unblockedHit: Boolean(hit && target.contains(hit)),
      targetZIndex: getComputedStyle(target).zIndex,
      vw: innerWidth,
      vh: innerHeight,
      pointer: { left: pr.left, top: pr.top, right: pr.right, bottom: pr.bottom },
      label: { left: lr.left, top: lr.top, right: lr.right, bottom: lr.bottom },
    };
  }, selector);
}

async function assertCursorAbove(page, state, label) {
  assert.equal(state.ok, true, `the cursor layer state is unavailable over ${label}: ${JSON.stringify(state)}`);
  assert.equal(state.popoverOpen, true, `the cursor layer must be in the top layer over ${label}: ${JSON.stringify(state)}`);
  assert.equal(state.hidden, false);
  assert.equal(state.pointerEvents, "none", "the pointer layer must not accept pointer events");
  assert.equal(state.labelHidden, false);
  assert.equal(state.labelText, "코파일럿");
  assert.equal(state.labelInside, true, "the cursor label must stay inside the viewport");
  assert.equal(state.insideTarget, true, "the pointer tip must be over the target");
  assert.equal(state.unblockedHit, true, "clicks must reach the target under the pointer layer");
  // What is painted at the label's background must be the label colour, not the menu or dialog underneath it.
  const midY = Math.floor(state.label.top + (state.label.bottom - state.label.top) / 2);
  const points = {
    labelLeft: [Math.floor(state.label.left + 3), midY],
    labelRight: [Math.floor(state.label.right - 3), midY],
  };
  const painted = await pixelsAt(page, points);
  for (const [name, point] of Object.entries(points)) {
    const rgb = painted[name];
    const wanted = state.labelBg;
    assert.ok(wanted && rgb && rgb.every((channel, i) => Math.abs(channel - wanted[i]) <= 2), `${label}: the cursor label at ${name} ${point} is not painted above it (pixel ${rgb} vs ${wanted})`);
  }
}

async function captureCursorShot(page, captureDir, name, state) {
  if (!captureDir) return;
  await page.screenshot({ path: path.join(captureDir, `${name}.png`) });
  const margin = 44;
  const left = Math.max(0, Math.floor(Math.min(state.pointer.left, state.label.left) - margin));
  const top = Math.max(0, Math.floor(Math.min(state.pointer.top, state.label.top) - margin));
  const right = Math.min(state.vw, Math.ceil(Math.max(state.pointer.right, state.label.right) + margin));
  const bottom = Math.min(state.vh, Math.ceil(Math.max(state.pointer.bottom, state.label.bottom) + margin));
  await page.screenshot({
    path: path.join(captureDir, `${name}-zoom.png`),
    clip: { x: left, y: top, width: Math.max(1, right - left), height: Math.max(1, bottom - top) },
  });
}

export const copilotSheetPointerSteps = [
  ["accepting a previewed sheet format replays the pointer over the range and commits it", async (page) => {
    await askCopilot(page, "머리글에 서식을 주세요", [[DATA, { op: "sheet.format", range: "A1:B1", bold: true, fill: "#ffff00" }]]);
    const a1 = await cellRect(page, "A1");
    const b1 = await cellRect(page, "B1");
    await beginAcceptPlayback(page);
    await waitForSelection(page, "across", { left: a1.left, right: b1.right });
    await finishAcceptPlayback(page);
    assert.equal(await page.locator("#eo-copilot-cursor-layer").count(), 0, "the pointer layer is gone after the replay");
    await shot(page, "sheet-format");
    assert.match(await page.$eval('#pane-sheet td[data-cell="A1"]', (el) => el.getAttribute("style") || ""), /font-weight:\s*(600|bold)/);
  }],

  ["accepting a previewed sheet chart replays the pointer over the range and commits it", async (page) => {
    await askCopilot(page, "차트를 넣어 주세요", [[DATA, { op: "sheet.chart", range: "A1:B3", chartType: "column", title: "값" }]]);
    const a1 = await cellRect(page, "A1");
    await beginAcceptPlayback(page);
    await waitForSelection(page, "at", a1);
    await finishAcceptPlayback(page);
    assert.equal(await page.locator("#eo-copilot-cursor-layer").count(), 0, "the pointer layer is gone after the replay");
    await shot(page, "sheet-chart");
    assert.equal(await page.locator("#sheet-chart-layer > *").count(), 1);
  }],

  ["accepting a previewed row insert replays the pointer over the header and commits it", async (page) => {
    await askCopilot(page, "둘째 줄 앞에 줄을 넣어 주세요", [[DATA, { op: "sheet.structure", action: "insert_rows", at: 2, count: 1 }]]);
    const header = await rectOf(page, '#pane-sheet th[data-row="2"]');
    await beginAcceptPlayback(page);
    await waitForSelection(page, "header", header);
    await finishAcceptPlayback(page);
    assert.equal(await page.locator("#eo-copilot-cursor-layer").count(), 0, "the pointer layer is gone after the replay");
    await shot(page, "sheet-row-insert");
    assert.equal(await page.$eval('#pane-sheet td[data-cell="A3"]', (el) => el.textContent), "가", "the row moved down");
  }],

  ["the copilot pointer stays above the sheet right-click menu without blocking its rows", async (page, captureDir) => {
    await mountCursor(page);
    await openSheetContextMenu(page);
    await placeCursorOn(page, '#sheet-cell-menu [data-sheet-ctx="clip-cut"]', 0.55, 0.5);
    const menuState = await cursorOverlayState(page, "#sheet-cell-menu");
    await captureCursorShot(page, captureDir, "cursor-over-sheet-context-menu", menuState);
    assert.equal(menuState.targetZIndex, "20000", "the context menu uses its z-index above ordinary layers");
    await assertCursorAbove(page, menuState, "the sheet context menu");
    await page.evaluate(() => { window.__zindexCursor.destroy(); delete window.__zindexCursor; });
  }],

  ["the copilot pointer stays above the modal sheet format dialog without blocking its controls", async (page, captureDir) => {
    await mountCursor(page);
    await openSheetContextMenu(page);
    const menuPoint = await placeCursorOn(page, '#sheet-cell-menu [data-sheet-ctx="cell-format"]', 0.35, 0.5);
    await page.mouse.click(menuPoint.x, menuPoint.y);
    await page.waitForSelector("#sheet-numfmt-dialog[open]");
    await page.waitForFunction(() => document.getElementById("sheet-numfmt-dialog").matches(":modal"));
    await placeCursorOn(page, "#sheet-numfmt-dialog .sheet-fmt-view-box", 0.5, 0.5);
    const dialogState = await cursorOverlayState(page, "#sheet-numfmt-dialog");
    await captureCursorShot(page, captureDir, "cursor-over-sheet-format-dialog", dialogState);
    await assertCursorAbove(page, dialogState, "the modal sheet format dialog");
    const tabPoint = await placeCursorOn(page, '#sheet-numfmt-dialog [data-fmt-tab="align"]', 0.5, 0.5);
    await page.mouse.click(tabPoint.x, tabPoint.y);
    assert.equal(await page.$eval('#sheet-numfmt-dialog [data-fmt-tab="align"]', (el) => el.getAttribute("aria-selected")), "true", "a click under the pointer layer reaches the dialog tab");
    await page.click("#sheet-numfmt-dialog [data-dialog-close]");
    await page.waitForFunction(() => !document.getElementById("sheet-numfmt-dialog").open);
    const afterClose = await page.evaluate(() => {
      const layer = document.getElementById("eo-copilot-cursor-layer");
      return {
        exists: Boolean(layer),
        hidden: layer?.hidden,
        popoverOpen: layer?.matches(":popover-open") ?? false,
        dialogsOpen: document.querySelectorAll("dialog[open]").length,
        label: layer?.querySelector(".eo-copilot-label")?.textContent || "",
      };
    });
    assert.deepEqual(afterClose, { exists: true, hidden: false, popoverOpen: true, dialogsOpen: 0, label: "코파일럿" }, "closing the dialog leaves the cursor layer in its normal visible state");
    await page.evaluate(() => { window.__zindexCursor.destroy(); delete window.__zindexCursor; });
    assert.deepEqual(await page.evaluate(() => ({
      layer: Boolean(document.getElementById("eo-copilot-cursor-layer")),
      openPopovers: document.querySelectorAll(":popover-open").length,
    })), { layer: false, openPopovers: 0 }, "destroying the cursor leaves no layer or popover behind");
  }],

  ["the copilot pointer stays above a modal sheet dialog opened during draft playback", async (page) => {
    const raw = "대화상자 위에 보이는 커서";
    const op = { op: "sheet.write", cells: [{ coord: "F5", raw, fill: "#ffff00" }] };
    await page.evaluate(() => {
      const showLog = [];
      window.__topLayerShowLog = showLog;
      const originalShow = HTMLElement.prototype.showPopover;
      HTMLElement.prototype.showPopover = function (...args) {
        const result = originalShow.apply(this, args);
        const dialog = document.getElementById("sheet-numfmt-dialog");
        showLog.push({
          id: this.id,
          dialogModal: Boolean(dialog?.open && dialog.matches(":modal")),
          popoverOpen: this.matches(":popover-open"),
          hidden: this.hidden,
          label: this.querySelector?.(".eo-copilot-label")?.textContent || "",
        });
        return result;
      };
      const seen = { dialogOpened: false, pointerInsideDialog: false, popoverOpen: false, label: "", pointerEvents: "" };
      window.__replayCursorSeen = seen;
      let stopped = false;
      let raf = 0;
      const probe = () => {
        if (stopped) return;
        const layer = document.getElementById("eo-copilot-cursor-layer");
        const dialog = document.getElementById("sheet-numfmt-dialog");
        const pointer = layer?.querySelector?.(".eo-copilot-pointer");
        if (layer && !layer.hidden && pointer && dialog?.open && dialog.matches(":modal")) {
          seen.dialogOpened = true;
          const pr = pointer.getBoundingClientRect();
          const dr = dialog.getBoundingClientRect();
          const x = pr.left + 2;
          const y = pr.top + 2;
          if (x >= dr.left && x <= dr.right && y >= dr.top && y <= dr.bottom) {
            seen.pointerInsideDialog = true;
            seen.popoverOpen = layer.matches(":popover-open");
            seen.label = layer.querySelector(".eo-copilot-label")?.textContent || "";
            seen.pointerEvents = getComputedStyle(layer).pointerEvents;
          }
        }
        raf = requestAnimationFrame(probe);
      };
      raf = requestAnimationFrame(probe);
      window.__stopReplayProbe = () => { stopped = true; cancelAnimationFrame(raf); };
    });
    await askCopilot(page, "F5에 색을 채워 써 주세요", [[op]]);
    const hasAccept = Boolean(await page.$('#copilot-thread button[data-copilot-action="accept"]'));
    if (hasAccept) await page.click('#copilot-thread button[data-copilot-action="accept"]');
    await page.waitForSelector(`#eo-copilot-cursor-layer:not([hidden]) .eo-copilot-label`, TICK);
    await page.evaluate(() => document.querySelector('[data-sheet-numfmt="dialog"]').click());
    await page.waitForSelector("#sheet-numfmt-dialog[open]");
    await page.waitForFunction(() => window.__replayCursorSeen?.pointerInsideDialog, undefined, TICK).catch(() => {});
    await finishPlay(page);
    if (hasAccept) await page.waitForSelector('#copilot-thread button[data-copilot-action="accept"]', { state: "detached", timeout: 25000 });
    const replay = await page.evaluate(() => {
      window.__stopReplayProbe?.();
      const dialog = document.getElementById("sheet-numfmt-dialog");
      const dialogOpen = Boolean(dialog?.open);
      if (dialogOpen) dialog.close();
      return {
        seen: window.__replayCursorSeen,
        showLog: window.__topLayerShowLog,
        dialogOpen,
        cell: document.querySelector('#pane-sheet td[data-cell="F5"]')?.textContent || "",
        filled: /--cell-fill:\s*#ffff00/i.test(document.querySelector('#pane-sheet td[data-cell="F5"]')?.getAttribute("style") || ""),
        layer: Boolean(document.getElementById("eo-copilot-cursor-layer")),
        openPopovers: document.querySelectorAll(":popover-open").length,
      };
    });
    assert.equal(replay.dialogOpen, true, "the sheet format dialog stayed open during playback");
    assert.equal(replay.seen.dialogOpened, true, "the pointer was on screen while the sheet format dialog was modal");
    assert.equal(replay.seen.pointerInsideDialog, true, "the pointer moved over the open dialog during playback");
    assert.equal(replay.seen.popoverOpen, true, "the pointer layer stayed in the top layer while over the dialog");
    assert.equal(replay.seen.label, "코파일럿");
    assert.equal(replay.seen.pointerEvents, "none");
    const raised = replay.showLog.find((entry) => entry.id === "eo-copilot-cursor-layer" && entry.dialogModal && entry.popoverOpen && !entry.hidden && entry.label === "코파일럿");
    assert.ok(raised, `the cursor layer must be raised into the top layer after the dialog opens: ${JSON.stringify(replay.showLog)}`);
    assert.equal(replay.cell, raw, "the draft still finished writing the cell behind the dialog");
    assert.equal(replay.filled, true, "the draft still applied the cell fill behind the dialog");
    assert.equal(replay.layer, false, "the playback removes the cursor layer");
    assert.equal(replay.openPopovers, 0, "no cursor popover is left behind");
  }],
];

const TABLE = { version: 1, activeTableId: "t1", tables: [{ id: "t1", name: "표", fields: [{ id: "f1", name: "이름", type: "text" }, { id: "f2", name: "수량", type: "number" }], records: [{ id: "r1", values: { f1: "첫째", f2: 1 } }, { id: "r2", values: { f1: "둘째", f2: 2 } }] }] };
const seedBase = (page) => page.evaluate((state) => window.__CONSORSOFFICE_BASE_STUDIO__.setState(state).ok, TABLE).then((ok) => assert.equal(ok, true));
const recordCount = (page) => page.evaluate(() => window.__CONSORSOFFICE_BASE_STUDIO__.getState().tables[0].records.length);

export const copilotBasePointerSteps = [
  ["the pointer presses the new record button and a row is added", async (page) => {
    await seedBase(page);
    await askCopilot(page, "레코드를 추가해 주세요", [[{ op: "base.add_records", records: [{ 이름: "셋째", 수량: 3 }] }]]);
    await acceptChange(page);
    const button = await rectOf(page, ".base-new-record-row .base-inline-add-btn");
    const box = await waitForSelection(page, "at", button);
    near(box.width, button.width, 3, "button width");
    await shot(page, "base-record");
    await finishPlay(page);
    assert.equal(await recordCount(page), 3);
  }],

  ["accepting a previewed BASE record edit replays the pointer over the cell and commits it", async (page) => {
    await seedBase(page);
    await askCopilot(page, "둘째 수량을 고쳐 주세요", [[{ op: "base.update_records", updates: [{ rowIndex: 1, values: { 수량: 20 } }] }]]);
    // An edit of what is there is previewed first, then replayed and committed on 바꾸기.
    const cell = await rectOf(page, '#pane-base tr.base-grid-row[data-record-id="r2"] td[data-field-id="f2"]');
    await beginAcceptPlayback(page);
    await waitForSelection(page, "at", cell);
    await finishAcceptPlayback(page);
    assert.equal(await page.locator("#eo-copilot-cursor-layer").count(), 0, "the pointer layer is gone after the replay");
    await shot(page, "base-row");
    assert.equal(await page.evaluate(() => window.__CONSORSOFFICE_BASE_STUDIO__.getState().tables[0].records[1].values.f2), 20);
  }],
];

export const copilotBoardPointerSteps = [
  ["the pointer draws each node of a graph as a dragged box inside the canvas", async (page) => {
    const graph = { op: "board.add_graph", nodes: [{ id: "a", text: "접수" }, { id: "b", text: "검토" }, { id: "c", text: "승인" }], edges: [{ from: "a", to: "b" }, { from: "b", to: "c" }] };
    await askCopilot(page, "흐름도를 그려 주세요", [[graph]]);
    await acceptChange(page);
    const canvas = await rectOf(page, "#board-viewport");
    const boxes = await page.waitForFunction(() => {
      const nodes = Array.from(document.querySelectorAll("#eo-copilot-cursor-layer .eo-copilot-selection"));
      return nodes.length >= 2 ? nodes.map((n) => n.getBoundingClientRect().toJSON()) : null;
    }, undefined, TICK).then((h) => h.jsonValue());
    for (const box of boxes) assert.ok(box.left >= canvas.left - 1 && box.right <= canvas.right + 1 && box.top >= canvas.top - 1 && box.bottom <= canvas.bottom + 1, "a drawn box is inside the canvas");
    await shot(page, "board-graph");
    await finishPlay(page);
    assert.equal(await page.evaluate(() => window.__CONSORSOFFICE_BOARD_STUDIO__.getState().nodes.length), 3);
  }],
];
