import assert from "node:assert/strict";
import path from "node:path";
import { REPO, sleep } from "./support.mjs";

// PD-1211: HWP dialog icon buttons draw SVGs of one size per group. The collector runs inside the
// real HWP dialog DOM; the analyzer judges geometry in Node so the zero-spread rule is testable
// without a browser.

export const EXPECTED_ICON_GROUP_COUNTS = {
  "pp-wrap": 5,
  "pp-caption": 9,
  "pp-corner": 3,
  "pp-arc": 3,
  "pp-grad-dir": 6,
  "pp-valign": 3,
  "pp-shadow-type": 10,
  "pp-dir": 8,
  "pp-sync": 2,
  "tcp-preview-and-presets": 8,
  "equation-wrap": 4,
  "pp-preset-reflection": 15,
  "pp-preset-glow": 18,
  "pp-preset-softedge": 6,
};

export const ICON_GROUP_SELECTORS = {
  "pp-wrap": ".pp-pos-detail .pp-wrap-btn",
  "pp-caption": ".pp-caption-btn",
  "pp-corner": ".pp-corner-btn",
  "pp-arc": "button.pp-wrap-btn",
  "pp-grad-dir": ".pp-grad-dir-btn",
  "pp-valign": ".pp-valign-btn",
  "pp-shadow-type": ".pp-shadow-type-btn",
  "pp-dir": ".pp-dir-btn",
  "pp-sync": ".pp-sync-arrow-btn",
  "tcp-preview-and-presets": ".tcp-border-preview-wrap .tcp-dir-btn, .tcp-preset-btn",
  "equation-wrap": ".eq-props-dialog .pp-wrap-btn",
  "pp-preset-reflection": ".pp-reflect-grid .pp-preset-btn",
  "pp-preset-glow": ".pp-glow-grid .pp-preset-btn",
  "pp-preset-softedge": ".pp-softedge-grid .pp-preset-btn",
};

function round(value) {
  return Math.round(value * 100) / 100;
}

/** Judges collected icon button rectangles: every item has one SVG inside its button and each group's SVG size spread is 0. */
export function analyzeIconGroups(groups, expected = EXPECTED_ICON_GROUP_COUNTS) {
  const problems = [];
  let maxSizeSpread = 0;
  let measuredGroups = 0;
  let measuredIcons = 0;
  for (const [name, expectedCount] of Object.entries(expected)) {
    const group = groups?.[name];
    const items = group?.items ?? [];
    if (!items.length) {
      problems.push(`${name}: no visible icon buttons`);
      continue;
    }
    measuredGroups += 1;
    if (items.length !== expectedCount) problems.push(`${name}: expected ${expectedCount} buttons, got ${items.length}`);
    measuredIcons += items.length;
    const widths = [];
    const heights = [];
    for (const item of items) {
      if (!item.hasSvg || !item.svg) {
        problems.push(`${name}: button without SVG (${item.title || item.text || "untitled"})`);
        continue;
      }
      if (item.inside === false) problems.push(`${name}: SVG outside button (${item.title || item.text || "untitled"})`);
      widths.push(item.svg.w);
      heights.push(item.svg.h);
    }
    if (widths.length !== items.length) continue;
    const widthSpread = round(Math.max(...widths) - Math.min(...widths));
    const heightSpread = round(Math.max(...heights) - Math.min(...heights));
    maxSizeSpread = Math.max(maxSizeSpread, widthSpread, heightSpread);
    if (widthSpread > 0.01 || heightSpread > 0.01) problems.push(`${name}: icon size spread ${widthSpread}x${heightSpread}px`);
  }
  return { problems, maxSizeSpread, measuredGroups, measuredIcons };
}

/** Runs in the page: measures every HWP dialog icon group visible in the active dialog. */
export function collectHwpIconGroups(selectors) {
  const round = (n) => Math.round(n * 100) / 100;
  const shown = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 1 && r.height > 1 && s.visibility !== "hidden" && s.display !== "none" && !el.closest("[hidden]");
  };
  const dialog = [...document.querySelectorAll(".modal-overlay .dialog-wrap, .dialog-overlay .dialog-wrap")].reverse().find(shown);
  if (!dialog) return { error: "no dialog" };
  const groups = {};
  for (const [name, selector] of Object.entries(selectors)) {
    let els = [...dialog.querySelectorAll(selector)];
    if (name === "pp-arc") els = els.filter((btn) => ["호(A)", "부채꼴(B)", "활 모양(I)"].includes(btn.title || ""));
    const items = els.filter(shown).map((btn) => {
      const br = btn.getBoundingClientRect();
      const svg = btn.querySelector("svg");
      const sr = svg ? svg.getBoundingClientRect() : null;
      return {
        title: btn.title || btn.getAttribute("aria-label") || "",
        text: (btn.textContent || "").trim().slice(0, 12),
        hasSvg: Boolean(svg),
        inside: Boolean(sr) && sr.x >= br.x - 0.5 && sr.y >= br.y - 0.5 && sr.x + sr.width <= br.x + br.width + 0.5 && sr.y + sr.height <= br.y + br.height + 0.5,
        svg: sr ? { x: round(sr.x), y: round(sr.y), w: round(sr.width), h: round(sr.height) } : null,
      };
    });
    if (items.length) groups[name] = { items };
  }
  return { groups };
}

const READY_MS = 40000;
const SHAPE_FIXTURE = "fixtures/real-corpus/hwp/hwp-018.hwp";
const EQUATION_FIXTURE = "fixtures/real-corpus/hwp/hwp-017.hwp";
const PICTURE_FIXTURE = "fixtures/real-corpus/hwp/hwp-015.hwp";

const call = (page, method, params) => page.evaluate(([m, p]) => window.__eoCall(m, p).catch((error) => ({ error: String(error) })), [method, params]);

async function waitForEditor(page) {
  await page.waitForSelector("#hwp-frame", { timeout: READY_MS });
  await page.waitForFunction(() => document.querySelector(".hwp-host-status")?.hidden === true, undefined, { timeout: READY_MS });
  const frame = page.frames().find((f) => f.url().includes("hwp-studio"));
  if (!frame) throw new Error("hwp-studio frame not found");
  return frame;
}

async function loadFixture(page, frame, rel) {
  const fs = await import("node:fs");
  const bytes = Array.from(fs.readFileSync(path.join(REPO, rel)));
  const res = await page.evaluate(async ([data, name]) => window.__eoCall("loadFile", { data: new Uint8Array(data), fileName: name, skipUnsavedGuard: true }).catch((error) => ({ error: String(error) })), [bytes, path.basename(rel)]);
  assert.ok(!res?.error, `load ${rel}: ${res?.error || "failed"}`);
  await sleep(500);
}

async function clickControl(page, frame, type) {
  for (let i = 0; i < 80; i += 1) {
    const info = await frame.evaluate((wanted) => {
      const wasm = window.rhwpStudio?.automation?.options?.dispatcher?.services?.wasm;
      if (!wasm?.sessionId) return null;
      for (let p = 0; p < Math.max(1, wasm.pageCount); p += 1) {
        const item = (wasm.getPageControlLayout(p)?.controls ?? []).find((c) => c.type === wanted);
        if (!item) continue;
        const pageInfo = wasm.getPageInfo(p);
        return { pageIndex: p, x: item.x, y: item.y, w: item.w, h: item.h, pageWidth: pageInfo.width, pageHeight: pageInfo.height };
      }
      return null;
    }, type);
    if (info) {
      let canvas = frame.locator(`canvas.document-page-canvas[data-rhwp-page="${info.pageIndex}"]`);
      if (!(await canvas.count())) canvas = frame.locator(".document-page-canvas").nth(info.pageIndex);
      const box = await canvas.boundingBox();
      assert.ok(box, `HWP canvas for ${type} is visible`);
      await page.mouse.click(box.x + (info.x + info.w / 2) * (box.width / info.pageWidth), box.y + (info.y + info.h / 2) * (box.height / info.pageHeight));
      await sleep(300);
      return;
    }
    await sleep(150);
  }
  throw new Error(`HWP ${type} control not found`);
}

async function waitForDialog(frame, selector) {
  await frame.waitForSelector(selector, { timeout: 8000 });
  await sleep(200);
}

async function closeDialogs(frame) {
  await frame.evaluate(() => {
    for (const overlay of document.querySelectorAll(".modal-overlay, .dialog-overlay")) {
      const close = overlay.querySelector(".dialog-close, .dialog-btn:not(.dialog-btn-primary)");
      if (close) close.click();
    }
  });
  await sleep(180);
}

async function measureCurrent(frame) {
  const raw = await frame.evaluate(collectHwpIconGroups, ICON_GROUP_SELECTORS);
  assert.ok(!raw?.error, raw?.error || "no dialog to measure");
  return raw.groups;
}

async function measureShapeDialogTabs(frame) {
  const tabs = ["basic", "margin", "line", "fill", "textbox", "shadow"];
  const collected = {};
  for (const tab of tabs) {
    const ok = await frame.evaluate((id) => {
      const dialog = [...document.querySelectorAll(".modal-overlay .dialog-wrap, .dialog-overlay .dialog-wrap")].reverse().find((el) => el.getBoundingClientRect().width > 0);
      const btn = dialog?.querySelector(`.dialog-tab[data-tab="${id}"]`);
      if (!btn) return false;
      btn.click();
      return true;
    }, tab);
    assert.ok(ok, `shape dialog tab ${tab} exists`);
    await sleep(120);
    if (tab === "basic") {
      await frame.evaluate(() => {
        const dialog = [...document.querySelectorAll(".modal-overlay .dialog-wrap, .dialog-overlay .dialog-wrap")].reverse().find((el) => el.getBoundingClientRect().width > 0);
        const label = [...(dialog?.querySelectorAll("label.dialog-checkbox") ?? [])].find((el) => (el.textContent || "").includes("글자처럼 취급"));
        const input = label?.querySelector("input[type=checkbox]");
        if (input?.checked) input.click();
      });
      await sleep(140);
    }
    Object.assign(collected, await measureCurrent(frame));
  }
  return collected;
}

async function measurePictureDialogTabs(frame) {
  const tabs = ["reflection", "glow", "softEdge"];
  const collected = {};
  for (const tab of tabs) {
    const ok = await frame.evaluate((id) => {
      const dialog = [...document.querySelectorAll(".modal-overlay .dialog-wrap, .dialog-overlay .dialog-wrap")].reverse().find((el) => el.getBoundingClientRect().width > 0);
      const btn = dialog?.querySelector(`.dialog-tab[data-tab="${id}"]`);
      if (!btn) return false;
      btn.click();
      return true;
    }, tab);
    assert.ok(ok, `picture dialog tab ${tab} exists`);
    await sleep(120);
    Object.assign(collected, await measureCurrent(frame));
  }
  return collected;
}

async function createBlankTable(page, frame) {
  await call(page, "createBlankDocument", { skipUnsavedGuard: true });
  await sleep(200);
  void page.evaluate(() => window.__eoCall("automation.execute", { id: "table:create", allowDialog: true }).catch(() => {}));
  await frame.waitForSelector(".modal-overlay .dialog-wrap .dialog-btn-primary", { timeout: 5000 });
  await frame.locator(".modal-overlay .dialog-wrap .dialog-btn-primary").last().click();
  await sleep(320);
}

export const hwpIconSizePd1211Steps = [
  ["HWP dialog icon groups render equal-size SVGs with zero size spread (runtime measurement)", async (page) => {
    const frame = await waitForEditor(page);
    try {
      // Shape properties dialog covers wrap, caption, corner, arc, gradient, valign, shadow and direction groups.
      await loadFixture(page, frame, SHAPE_FIXTURE);
      await clickControl(page, frame, "shape");
      await call(page, "automation.execute", { id: "format:object-properties", allowDialog: true });
      await waitForDialog(frame, ".pp-dialog");
      const shapeGroups = await measureShapeDialogTabs(frame);
      await closeDialogs(frame);
      const shapeSummary = analyzeIconGroups(shapeGroups, {
        "pp-wrap": 5,
        "pp-caption": 9,
        "pp-corner": 3,
        "pp-arc": 3,
        "pp-grad-dir": 6,
        "pp-valign": 3,
        "pp-shadow-type": 10,
        "pp-dir": 8,
        "pp-sync": 2,
      });
      assert.deepEqual(shapeSummary.problems, [], `shape dialog icon groups: ${shapeSummary.problems.join(" | ")}`);
      assert.equal(shapeSummary.maxSizeSpread, 0, "shape dialog icon size spread is 0px");

      // Equation properties dialog wrap buttons.
      await loadFixture(page, frame, EQUATION_FIXTURE);
      await clickControl(page, frame, "equation");
      await call(page, "automation.execute", { id: "format:object-properties", allowDialog: true });
      await waitForDialog(frame, ".eq-props-dialog");
      const equationGroups = await measureCurrent(frame);
      await closeDialogs(frame);
      const equationSummary = analyzeIconGroups(equationGroups, { "equation-wrap": 4 });
      assert.deepEqual(equationSummary.problems, [], `equation dialog icon groups: ${equationSummary.problems.join(" | ")}`);
      assert.equal(equationSummary.maxSizeSpread, 0, "equation dialog icon size spread is 0px");

      // Cell border/background dialog: preview direction icons and preset icons share one SVG size.
      await createBlankTable(page, frame);
      await call(page, "automation.execute", { id: "table:border-each", allowDialog: true });
      await waitForDialog(frame, ".tcp-border-bg-dialog");
      const borderGroups = await measureCurrent(frame);
      await closeDialogs(frame);
      const borderSummary = analyzeIconGroups(borderGroups, { "tcp-preview-and-presets": 8 });
      assert.deepEqual(borderSummary.problems, [], `cell border dialog icon groups: ${borderSummary.problems.join(" | ")}`);
      assert.equal(borderSummary.maxSizeSpread, 0, "cell border dialog icon size spread is 0px");

      // Picture properties dialog: reflection, glow and soft edge preset grids use one SVG size per grid.
      await loadFixture(page, frame, PICTURE_FIXTURE);
      await clickControl(page, frame, "image");
      await call(page, "automation.execute", { id: "insert:picture-props", allowDialog: true });
      await waitForDialog(frame, ".pp-dialog");
      const pictureGroups = await measurePictureDialogTabs(frame);
      await closeDialogs(frame);
      const pictureSummary = analyzeIconGroups(pictureGroups, {
        "pp-preset-reflection": 15,
        "pp-preset-glow": 18,
        "pp-preset-softedge": 6,
      });
      assert.deepEqual(pictureSummary.problems, [], `picture dialog icon groups: ${pictureSummary.problems.join(" | ")}`);
      assert.equal(pictureSummary.maxSizeSpread, 0, "picture dialog icon size spread is 0px");
    } finally {
      await closeDialogs(frame).catch(() => {});
    }
  }],
];
