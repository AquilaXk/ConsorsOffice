import assert from "node:assert/strict";

const PANEL_IDS = ["pages-inspector", "doc-review-pane", "print-preview-pane", "eo-copilot-shell"];
const CLIP_ROOT = {
  "pages-inspector": "button, input, select, label, span, .custom-select-trigger, .pages-insp-row",
  "doc-review-pane": "button, span",
  "print-preview-pane": "button, input, select, label, span",
  "eo-copilot-shell": "button, input, select, label, span, .eo-copilot-head, .eo-copilot-composer",
};

async function measureRightPanelState(page, expected) {
  const state = await page.evaluate(({ panelIds, clipRoot }) => {
    const rect = (el) => {
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), right: Math.round(r.right), bottom: Math.round(r.bottom) };
    };
    const panels = [];
    for (const id of panelIds) {
      const el = document.getElementById(id);
      if (!el || el.hidden || el.closest("[hidden]")) continue;
      const r = rect(el);
      if (r.w === 0 || r.h === 0) continue;
      panels.push({ id, ...r });
    }
    const overlaps = [];
    for (let i = 0; i < panels.length; i += 1) {
      for (let j = i + 1; j < panels.length; j += 1) {
        const a = panels[i];
        const b = panels[j];
        const ix = Math.min(a.right, b.right) - Math.max(a.x, b.x);
        const iy = Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y);
        if (ix > 1 && iy > 1) overlaps.push(`${a.id} x ${b.id} (${ix}x${iy})`);
      }
    }
    const offViewport = panels.filter((p) => p.x < -1 || p.y < -1 || p.right > innerWidth + 1 || p.bottom > innerHeight + 1).map((p) => p.id);
    const clip = {};
    for (const id of panelIds) {
      const root = document.getElementById(id);
      if (!root || root.hidden || !root.getBoundingClientRect().width) {
        clip[id] = { clipped: 0, truncated: 0 };
        continue;
      }
      const rr = root.getBoundingClientRect();
      const clippedEls = [];
      const truncatedEls = [];
      for (const el of root.querySelectorAll(clipRoot[id])) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        const label = el.id || el.className || el.tagName;
        if (r.left < rr.left - 1 || r.right > rr.right + 1) clippedEls.push(`${label} (${Math.round(r.left)}..${Math.round(r.right)} vs ${Math.round(rr.left)}..${Math.round(rr.right)})`);
        const cs = getComputedStyle(el);
        const textOverflowsBox = (() => {
          if (!el.classList.contains("pages-insp-tab")) return false;
          const range = document.createRange();
          range.selectNodeContents(el);
          const textW = range.getBoundingClientRect().width;
          const pad = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
          return textW > el.clientWidth - pad + 0.5;
        })();
        if ((cs.textOverflow === "ellipsis" || cs.overflowX === "hidden") && (el.scrollWidth > el.clientWidth + 1 || textOverflowsBox)) {
          truncatedEls.push(`${label} "${(el.textContent || "").trim().slice(0, 24)}" (scroll ${el.scrollWidth} > client ${el.clientWidth})`);
        }
      }
      clip[id] = { clipped: clippedEls.length, truncated: truncatedEls.length, clippedEls, truncatedEls };
    }
    const canvas = document.querySelector(".canvas-stage")?.getBoundingClientRect();
    const scroll = document.querySelector(".doc-scroll-container")?.getBoundingClientRect();
    const rootStyle = getComputedStyle(document.documentElement);
    return {
      panels,
      overlaps,
      offViewport,
      clip,
      sideWidth: parseFloat(rootStyle.getPropertyValue("--doc-side-width")) || 0,
      dockOffset: parseFloat(rootStyle.getPropertyValue("--right-dock-offset")) || 0,
      dense: document.documentElement.getAttribute("data-eo-right-dock-dense"),
      compact: document.documentElement.getAttribute("data-eo-side-compact"),
      tight: document.documentElement.getAttribute("data-eo-side-tight"),
      canvasWidth: Math.round(canvas?.width || 0),
      scrollWidth: Math.round(scroll?.width || 0),
    };
  }, { panelIds: PANEL_IDS, clipRoot: CLIP_ROOT });
  const compareIds = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  assert.deepEqual(state.panels.map((p) => p.id).sort(compareIds), [...expected].sort(compareIds), `visible right panels: ${JSON.stringify(state.panels)}`);
  assert.deepEqual(state.overlaps, [], `right panels must not overlap: ${JSON.stringify(state.panels)}`);
  assert.deepEqual(state.offViewport, [], `right panels must stay inside the viewport: ${JSON.stringify(state.panels)}`);
  const widthsSum = state.panels.reduce((sum, p) => sum + p.w, 0);
  assert.ok(Math.abs(state.dockOffset - widthsSum) <= 2, `--right-dock-offset must equal the summed right panel widths (${state.dockOffset} vs ${widthsSum})`);
  for (const [id, counts] of Object.entries(state.clip)) {
    assert.equal(counts.clipped, 0, `${id} controls must not clip horizontally: ${JSON.stringify(counts.clippedEls || [])}`);
    assert.equal(counts.truncated, 0, `${id} controls must not truncate horizontally: ${JSON.stringify(counts.truncatedEls || [])}`);
  }
  assert.ok(state.scrollWidth >= 100, `the page scroll area keeps usable width: ${state.scrollWidth}`);
  return state;
}

async function exerciseRightPanelCombos(page, width, height, { docked = false } = {}) {
  await page.setViewportSize({ width, height });
  await page.goto(`${new URL(page.url()).origin}/?module=DOC&win=pd548-${width}`);
  await page.waitForSelector("#doc-editor");
  await page.evaluate(() => {
    document.getElementById("app").dataset.docFlavor = "pages";
    document.getElementById("doc-editor").dataset.eoDocFlavor = "pages";
    window.__CONSORSOFFICE_ACTIVATE_MODULE__("DOC");
  });
  await page.waitForSelector("#pages-inspector:not([hidden])");
  await measureRightPanelState(page, ["pages-inspector"]);

  await page.evaluate(() => {
    document.getElementById("doc-editor").dataset.eoTrackChanges = "true";
    window.__CONSORSOFFICE_DOC_NOTES_API__.syncAll();
  });
  await page.waitForSelector("#doc-review-pane:not([hidden])");
  const reviewOnly = await measureRightPanelState(page, ["pages-inspector", "doc-review-pane"]);
  assert.equal(reviewOnly.compact, "true", `review and inspector share a compact side track at ${width}px`);

  await page.evaluate(() => window.__CONSORSOFFICE_PRINT_PREVIEW__.open());
  await page.waitForSelector("#print-preview-pane:not([hidden]) .print-preview-sheet");
  const reviewPrint = await measureRightPanelState(page, ["pages-inspector", "doc-review-pane", "print-preview-pane"]);
  assert.equal(reviewPrint.tight, "true");

  await page.click("#btn-copilot-toggle");
  await page.waitForSelector("#eo-copilot-shell:not([hidden])");
  const allFour = await measureRightPanelState(page, PANEL_IDS);
  assert.equal(allFour.dense, "true");
  assert.equal(allFour.tight, "true");
  assert.ok(allFour.panels.find((p) => p.id === "print-preview-pane").w >= 220, "print preview keeps its dense minimum width");
  assert.ok(allFour.panels.find((p) => p.id === "eo-copilot-shell").w >= 260, "copilot keeps its dense minimum width");

  if (docked) {
    await page.evaluate(() => window.__CONSORSOFFICE_DOCKED_PANELS__.openDocked("doc-styles-dialog"));
    await page.waitForSelector("#doc-styles-dialog[open]");
    const dockedState = await page.evaluate(() => {
      const dlg = document.getElementById("doc-styles-dialog");
      const dr = dlg.getBoundingClientRect();
      const rightPanels = ["pages-inspector", "doc-review-pane", "print-preview-pane", "eo-copilot-shell"]
        .map((id) => document.getElementById(id).getBoundingClientRect());
      let clipped = 0;
      let truncated = 0;
      for (const el of dlg.querySelectorAll("button, input, select, label, span")) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        if (r.left < dr.left - 1 || r.right > dr.right + 1) clipped += 1;
        const cs = getComputedStyle(el);
        if ((cs.textOverflow === "ellipsis" || cs.overflowX === "hidden") && el.scrollWidth > el.clientWidth + 1) truncated += 1;
      }
      const overlaps = rightPanels.filter((pr) => Math.min(dr.right, pr.right) - Math.max(dr.left, pr.left) > 1 && Math.min(dr.bottom, pr.bottom) - Math.max(dr.top, pr.top) > 1).length;
      return { clipped, truncated, overlaps, scrollOverflow: dlg.scrollWidth > dlg.clientWidth + 1 };
    });
    assert.deepEqual(
      { clipped: dockedState.clipped, truncated: dockedState.truncated, overlaps: dockedState.overlaps, scrollOverflow: dockedState.scrollOverflow },
      { clipped: 0, truncated: 0, overlaps: 0, scrollOverflow: false },
      `a docked dialog clears all four right panels without clipping: ${JSON.stringify(dockedState)}`,
    );
    await page.evaluate(() => window.__CONSORSOFFICE_DOCKED_PANELS__.closeAllDocked());
    await page.waitForSelector("#doc-styles-dialog[open]", { state: "hidden" });
  }

  await page.evaluate(() => window.__CONSORSOFFICE_PRINT_PREVIEW__.close());
  await page.waitForSelector("#print-preview-pane[hidden]", { state: "attached" });
  await measureRightPanelState(page, ["pages-inspector", "doc-review-pane", "eo-copilot-shell"]);

  await page.click("#btn-doc-review-close");
  await page.waitForSelector("#doc-review-pane[hidden]", { state: "attached" });
  await measureRightPanelState(page, ["pages-inspector", "eo-copilot-shell"]);

  await page.evaluate(() => window.__CONSORSOFFICE_PRINT_PREVIEW__.open());
  await page.waitForSelector("#print-preview-pane:not([hidden]) .print-preview-sheet");
  await measureRightPanelState(page, ["pages-inspector", "eo-copilot-shell", "print-preview-pane"]);

  await page.click("#btn-copilot-close");
  await page.waitForSelector("#eo-copilot-shell[hidden]", { state: "attached" });
  await measureRightPanelState(page, ["pages-inspector", "print-preview-pane"]);
}

export const docRightPanelPd548Steps = [
  ["PD-548: right-docked Pages, review, print preview and Copilot panes open together without overlap or clipping at 1100px", async (page) => {
    await exerciseRightPanelCombos(page, 1100, 700, { docked: true });
  }],
  ["PD-548: right-docked panes keep usable width and alignment at the 960px minimum window", async (page) => {
    await exerciseRightPanelCombos(page, 960, 720);
  }],
];
