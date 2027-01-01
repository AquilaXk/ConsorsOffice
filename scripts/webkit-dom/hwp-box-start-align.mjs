import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { REPO, sleep } from "./support.mjs";
import { analyzeBoxStartAlign, BOX_START_CONTROL_SELECTOR, collectBoxStartAlign } from "./box-start-align.mjs";

// HWP object property dialogs (picture/shape, table/cell, cell border/background, equation) in the real
// WebKit bundle (PD-1207). Every tab is opened and measured: labels sharing one column must start their
// boxes on one vertical line and keep their text center on the box center.

const READY_MS = 40000;
const FIXTURES = {
  picture: "fixtures/real-corpus/hwp/hwp-015.hwp",
  shape: "fixtures/real-corpus/hwp/hwp-018.hwp",
  equation: "fixtures/real-corpus/hwp/hwp-017.hwp",
};
const DEFAULT_PROPS = {
  width: 2835, height: 2835, originalWidth: 2835, originalHeight: 2835, treatAsChar: false,
  textWrap: "Square", horzRelTo: "Paper", horzAlign: "Left", horzOffset: 0, vertRelTo: "Paper",
  vertAlign: "Top", vertOffset: 0, description: "", sizeProtect: false, restrictInPage: true,
  allowOverlap: false, rotationAngle: 0, horzFlip: false, vertFlip: false, borderColor: 0,
  borderWidth: 0, hasCaption: false, captionDirection: "Bottom", captionVertAlign: "Center",
  captionWidth: 4247, captionSpacing: 850, captionIncludeMargin: false, captionText: "",
  cropLeft: 0, cropTop: 0, cropRight: 0, cropBottom: 0, paddingLeft: 0, paddingTop: 0,
  paddingRight: 0, paddingBottom: 0, effect: "RealPic", brightness: 0, contrast: 0, transparency: 0,
  outerMarginLeft: 0, outerMarginRight: 0, outerMarginTop: 0, outerMarginBottom: 0,
};
const PICTURE_TABS = ["basic", "margin", "line", "picture", "shadow", "reflection", "glow", "softEdge"];
const SHAPE_TABS = ["basic", "margin", "line", "fill", "textbox", "shadow"];
const EQUATION_TABS = ["basic", "margin", "equation"];
const TABLE_OBJECT_TABS = ["basic", "margin", "border", "background", "table", "cell"];
const TABLE_CELL_TABS = ["basic", "margin", "table", "cell"];
const BORDER_BG_TABS = ["border", "background", "diagonal"];

const call = (page, method, params) => page.evaluate(([m, p]) => window.__eoCall(m, p).catch((error) => ({ error: String(error) })), [method, params]);

async function waitForEditor(page) {
  await page.waitForSelector("#hwp-frame", { timeout: READY_MS });
  await page.waitForFunction(() => document.querySelector(".hwp-host-status")?.hidden === true, undefined, { timeout: READY_MS });
  const frame = page.frames().find((f) => f.url().includes("hwp-studio"));
  if (!frame) throw new Error("hwp-studio frame not found");
  return frame;
}

async function loadFixture(page, frame, rel, stubProps) {
  const bytes = Array.from(fs.readFileSync(path.join(REPO, rel)));
  const res = await page.evaluate(async ([data, name]) => window.__eoCall("loadFile", { data: new Uint8Array(data), fileName: name, skipUnsavedGuard: true }).catch((error) => ({ error: String(error) })), [bytes, path.basename(rel)]);
  assert.ok(!res?.error, `load ${rel}: ${res?.error || "failed"}`);
  if (stubProps) {
    await frame.evaluate((props) => {
      const wasm = window.rhwpStudio?.automation?.options?.dispatcher?.services?.wasm;
      if (!wasm) return;
      if (typeof wasm.getPictureProperties === "function" && !wasm.__eoPicturePropsStub) {
        const original = wasm.getPictureProperties.bind(wasm);
        wasm.getPictureProperties = (...args) => original(...args) ?? props;
        wasm.__eoPicturePropsStub = true;
      }
      if (typeof wasm.getShapeProperties === "function" && !wasm.__eoShapePropsStub) {
        const original = wasm.getShapeProperties.bind(wasm);
        wasm.getShapeProperties = (...args) => original(...args) ?? props;
        wasm.__eoShapePropsStub = true;
      }
    }, DEFAULT_PROPS);
  }
  await sleep(700);
}

async function waitForControl(frame, type) {
  await frame.waitForFunction((wanted) => {
    const wasm = window.rhwpStudio?.automation?.options?.dispatcher?.services?.wasm;
    if (!wasm?.sessionId) return false;
    for (let p = 0; p < Math.max(1, wasm.pageCount); p += 1) {
      if ((wasm.getPageControlLayout(p)?.controls ?? []).some((c) => c.type === wanted)) return true;
    }
    return false;
  }, type, { timeout: 12000 });
}

async function clickControl(page, frame, type) {
  await waitForControl(frame, type);
  const info = await frame.evaluate((wanted) => {
    const wasm = window.rhwpStudio.automation.options.dispatcher.services.wasm;
    for (let p = 0; p < Math.max(1, wasm.pageCount); p += 1) {
      const item = (wasm.getPageControlLayout(p)?.controls ?? []).find((c) => c.type === wanted);
      if (!item) continue;
      const pageInfo = wasm.getPageInfo(p);
      return { pageIndex: p, x: item.x, y: item.y, w: item.w, h: item.h, pageWidth: pageInfo.width, pageHeight: pageInfo.height };
    }
    return null;
  }, type);
  if (!info) throw new Error(`HWP ${type} control not found`);
  let canvas = frame.locator(`canvas.document-page-canvas[data-rhwp-page="${info.pageIndex}"]`);
  if (!(await canvas.count())) canvas = frame.locator(".document-page-canvas").nth(info.pageIndex);
  const box = await canvas.boundingBox();
  if (!box) throw new Error(`HWP page ${info.pageIndex} canvas not visible`);
  await page.mouse.click(
    box.x + (info.x + info.w / 2) * (box.width / info.pageWidth),
    box.y + (info.y + info.h / 2) * (box.height / info.pageHeight),
  );
  await sleep(280);
}

async function closeDialogs(frame) {
  await frame.evaluate(() => {
    for (const overlay of document.querySelectorAll(".modal-overlay, .dialog-overlay")) {
      const close = overlay.querySelector(".dialog-close, .dialog-btn:not(.dialog-btn-primary)");
      if (close) close.click();
    }
  });
  await sleep(140);
}

async function waitForDialog(frame, selector) {
  await frame.waitForSelector(selector, { timeout: 5000 });
  await sleep(180);
}

async function measureTab(frame, scope, tab) {
  const raw = await frame.evaluate(collectBoxStartAlign, ["__visible_hwp_dialog__", BOX_START_CONTROL_SELECTOR]);
  const summary = analyzeBoxStartAlign(scope, raw);
  assert.deepEqual(summary.violations, [], `${scope}: ${summary.violations.map((v) => v.message).join(" | ")}`);
  assert.ok(summary.pairCount > 0, `${scope}: measured label/control pairs`);
  assert.ok(summary.maxStartSpread <= 0.5, `${scope}: start spread ${summary.maxStartSpread}px`);
  assert.ok(summary.maxCenterDelta <= 0.5, `${scope}: center delta ${summary.maxCenterDelta}px`);
  return { tab, ...summary };
}

async function measureTabs(frame, dialogSelector, tabs, scope) {
  const results = [];
  for (const tab of tabs) {
    const clicked = await frame.evaluate(([selector, id]) => {
      const dialog = [...document.querySelectorAll(selector)].reverse().find((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden";
      });
      const btn = dialog ? [...dialog.querySelectorAll(".dialog-tab")].find((t) => t.dataset.tab === id) : null;
      if (!btn) return false;
      btn.click();
      return true;
    }, [dialogSelector, tab]);
    assert.ok(clicked, `${scope}: tab ${tab} exists`);
    await sleep(120);
    results.push(await measureTab(frame, `${scope}:${tab}`, tab));
  }
  return results;
}

async function createBlankTable(page, frame) {
  await call(page, "createBlankDocument", { skipUnsavedGuard: true });
  await call(page, "applyCopilotEdits", { steps: [{ kind: "append", texts: ["다람쥐", "가지", "나비"] }] });
  await sleep(140);
  void page.evaluate(() => window.__eoCall("automation.execute", { id: "table:create", allowDialog: true }).catch(() => {}));
  await frame.waitForSelector(".modal-overlay .dialog-wrap .dialog-btn-primary", { timeout: 5000 });
  await frame.locator(".modal-overlay .dialog-wrap .dialog-btn-primary").last().click();
  await sleep(320);
}

async function enterTableObjectSelection(page, frame) {
  const pressEscape = async () => {
    await frame.evaluate(() => {
      const ih = window.rhwpStudio.automation.options.dispatcher.services.getInputHandler();
      ih.handleDocumentNavigationKey(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    await sleep(200);
  };
  for (let attempt = 0; attempt < 3; attempt += 1) {
    let ctx = await call(page, "automation.context", {});
    if (ctx?.inTableObjectSelection) return;
    await clickControl(page, frame, "table");
    await sleep(200);
    ctx = await call(page, "automation.context", {});
    if (ctx?.inTableObjectSelection) return;
    await pressEscape();
    ctx = await call(page, "automation.context", {});
    if (ctx?.inTableObjectSelection) return;
  }
  assert.fail("HWP table object selection did not activate");
}
export const hwpBoxStartAlignSteps = [
  ["object property dialogs keep one label column and one box start line (runtime measurement)", async (page) => {
    const frame = await waitForEditor(page);
    const results = [];
    try {
      // Picture and shape property dialogs: every tab shares one label column.
      await loadFixture(page, frame, FIXTURES.shape, true);
      await clickControl(page, frame, "shape");
      await call(page, "automation.execute", { id: "format:object-properties", allowDialog: true });
      await waitForDialog(frame, ".pp-dialog");
      results.push(...await measureTabs(frame, ".pp-dialog", SHAPE_TABS, "shape"));
      await closeDialogs(frame);

      await loadFixture(page, frame, FIXTURES.picture, true);
      await clickControl(page, frame, "image");
      await call(page, "automation.execute", { id: "insert:picture-props", allowDialog: true });
      await waitForDialog(frame, ".pp-dialog");
      results.push(...await measureTabs(frame, ".pp-dialog", PICTURE_TABS, "picture"));
      await closeDialogs(frame);

      // Equation property dialog.
      await loadFixture(page, frame, FIXTURES.equation, false);
      await clickControl(page, frame, "equation");
      await call(page, "automation.execute", { id: "format:object-properties", allowDialog: true });
      await waitForDialog(frame, ".eq-props-dialog");
      results.push(...await measureTabs(frame, ".eq-props-dialog", EQUATION_TABS, "equation"));
      await closeDialogs(frame);

      // Table/cell property dialog and the cell border/background dialog.
      await createBlankTable(page, frame);
      await call(page, "automation.execute", { id: "table:cell-props", allowDialog: true });
      await waitForDialog(frame, ".tcp-dialog");
      results.push(...await measureTabs(frame, ".tcp-dialog", TABLE_CELL_TABS, "table-cell"));
      await closeDialogs(frame);

      await call(page, "automation.execute", { id: "table:border-each", allowDialog: true });
      await waitForDialog(frame, ".tcp-border-bg-dialog");
      results.push(...await measureTabs(frame, ".tcp-border-bg-dialog", BORDER_BG_TABS, "cell-border"));
      await closeDialogs(frame);

      await createBlankTable(page, frame);
      await enterTableObjectSelection(page, frame);
      await call(page, "automation.execute", { id: "format:object-properties", allowDialog: true });
      await waitForDialog(frame, ".tcp-dialog");
      results.push(...await measureTabs(frame, ".tcp-dialog", TABLE_OBJECT_TABS, "table-object"));
      await closeDialogs(frame);
    } finally {
      await closeDialogs(frame).catch(() => {});
    }
    assert.ok(results.length >= 24, `measured every object property dialog tab (${results.length})`);
    const maxStartSpread = Math.max(...results.map((r) => r.maxStartSpread));
    const maxCenterDelta = Math.max(...results.map((r) => r.maxCenterDelta));
    assert.equal(maxStartSpread, 0, "no label column drifts its box start line");
    assert.equal(maxCenterDelta, 0, "no label center drifts off its box center");
  }],
];
