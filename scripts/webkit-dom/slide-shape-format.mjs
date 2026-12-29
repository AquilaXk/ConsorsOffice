import assert from "node:assert/strict";
import { analyzeDialog, measureDialog } from "./dialog-layout.mjs";

// PD-1107: deep layout guard for the SLIDE shape format dialog in a real WebKit. Besides the shared
// dialog-layout analyzer (clip, label-gap, unit/stepper, box inset/width, truncation) it measures every
// visible element against the dialog wrap, the vertical center of each label against its control, the
// footer order, visible tab/pane state, unique visible section titles and single combo chevrons in every
// tab and fill mode (solid, gradient, picture). Light and dark are both measured.

const TABS = ["fill", "effects", "size"];

function collectShapeFormatMetrics([dialogId, controlSelector]) {
  const dialog = document.getElementById(dialogId);
  if (!dialog) return null;
  const shown = (el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden" && !el.closest("[hidden]") && !el.closest(".visually-hidden");
  };
  const round = (n) => Math.round(n * 100) / 100;
  const wrap = dialog.querySelector(".dialog-wrap");
  const wr = wrap.getBoundingClientRect();
  const overflows = [];
  for (const el of [...dialog.querySelectorAll("*")].filter(shown)) {
    if (el.closest(".custom-select-menu") || el.closest(".sb-hl-palette")) continue;
    const r = el.getBoundingClientRect();
    if (r.right > wr.right + 1 || r.left < wr.left - 1 || r.bottom > wr.bottom + 1 || r.top < wr.top - 1) {
      overflows.push(`${el.tagName.toLowerCase()}${el.id ? "#" + el.id : ""}${el.classList[0] ? "." + el.classList[0] : ""}`);
    }
  }
  const controls = [...dialog.querySelectorAll(controlSelector)].filter((el) => shown(el) && !el.matches("button") && !el.parentElement.closest(controlSelector));
  const labelCenters = [];
  for (const lb of [...dialog.querySelectorAll(".dialog-label")].filter(shown)) {
    const walker = document.createTreeWalker(lb, NodeFilter.SHOW_TEXT);
    let top = Infinity; let bottom = -Infinity; let left = Infinity; let right = -Infinity;
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!n.textContent.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      for (const rc of range.getClientRects()) {
        if (rc.width <= 1 || rc.height <= 1) continue;
        top = Math.min(top, rc.top); bottom = Math.max(bottom, rc.bottom);
        left = Math.min(left, rc.left); right = Math.max(right, rc.right);
      }
    }
    if (!Number.isFinite(top)) continue;
    const lc = (top + bottom) / 2;
    let best = null;
    for (const c of controls) {
      const cr = c.getBoundingClientRect();
      const cc = (cr.top + cr.bottom) / 2;
      if (Math.abs(lc - cc) <= 14 && cr.left >= right - 3) {
        const gap = cr.left - right;
        if (!best || gap < best.gap) best = { c, cc, gap };
      }
    }
    if (best && best.gap <= 120) {
      labelCenters.push({
        label: lb.textContent.trim(),
        control: `${best.c.tagName.toLowerCase()}${best.c.id ? "#" + best.c.id : ""}`,
        gap: round(best.gap),
        dy: round(lc - best.cc),
      });
    }
  }
  const dupTitles = [];
  const dTitle = dialog.querySelector(".dialog-title span")?.textContent.trim() || "";
  for (const tab of [...dialog.querySelectorAll(".dialog-tab")].filter(shown)) {
    if (tab.textContent.trim() === dTitle) dupTitles.push(`dialog-tab:${dTitle}`);
  }
  const sections = [...dialog.querySelectorAll(".dialog-section")].filter(shown);
  const sectionTitles = sections.map((sec) => sec.querySelector(":scope > .dialog-section-title")?.textContent.trim() || "");
  for (let i = 0; i < sectionTitles.length; i += 1) {
    if (sectionTitles[i] && sectionTitles.indexOf(sectionTitles[i]) !== i) dupTitles.push(`section:${sectionTitles[i]}`);
  }
  for (const sec of sections) {
    const head = sec.querySelector(":scope > .dialog-section-title")?.textContent.trim();
    if (!head) continue;
    for (const lbl of [...sec.querySelectorAll(".dialog-label, .dialog-checkbox")].filter(shown)) {
      if (lbl.textContent.trim() === head) dupTitles.push(`${head}=${lbl.textContent.trim()}`);
    }
  }
  const dr = dialog.getBoundingClientRect();
  const body = dialog.querySelector(".dialog-body");
  return {
    dialog: { top: round(dr.top), bottom: round(dr.bottom), left: round(dr.left), right: round(dr.right), width: round(dr.width), height: round(dr.height) },
    viewport: { width: innerWidth, height: innerHeight },
    wrap: { top: round(wr.top), bottom: round(wr.bottom), left: round(wr.left), right: round(wr.right) },
    bodyScroll: body ? { scrollHeight: body.scrollHeight, clientHeight: body.clientHeight } : null,
    overflows,
    labelCenters,
    maxCenterDy: labelCenters.reduce((m, x) => Math.max(m, Math.abs(x.dy)), 0),
    maxLabelGap: labelCenters.reduce((m, x) => Math.max(m, x.gap), 0),
    dupTitles,
    footer: [...dialog.querySelectorAll(".dialog-footer .dialog-btn")].filter(shown).map((b) => b.textContent.trim()),
    visiblePanes: [...dialog.querySelectorAll("[data-fmt-pane]")].filter(shown).map((p) => p.dataset.fmtPane),
    tabs: [...dialog.querySelectorAll('[role="tab"]')].filter(shown).map((t) => ({ text: t.textContent.trim(), selected: t.getAttribute("aria-selected") === "true", controls: t.getAttribute("aria-controls") })),
    combos: [...dialog.querySelectorAll(".custom-select")].filter(shown).map((c) => ({ arrows: c.querySelectorAll(".custom-select-arrow").length, up: c.querySelectorAll(".eo-chevron-up").length })),
  };
}

const shapeFormatMetricsStep = ["도형 서식 전 탭: 넘침·인셋·너비·말줄임·라벨 중심 0", async (page) => {
  await page.setViewportSize({ width: 1100, height: 700 });
  await page.evaluate(() => {
    const canvas = window.__CONSORSOFFICE_SLIDE_CANVAS__;
    const el = canvas.addElement({ kind: "shape", shapeType: "roundRect", x: 100, y: 100, w: 240, h: 120, text: "도형" });
    canvas.setSelectedIds([el.id]);
    window.__CONSORSOFFICE_SLIDE_RUN_ACT__("format-shape");
  });
  await page.waitForSelector("#slide-fmt-dialog[open]");
  const states = [
    { name: "fill", run: async () => {} },
    { name: "fill-gradient", run: async (page) => { await page.selectOption("#slide-fmt-fill-mode", "gradient"); } },
    { name: "fill-picture", run: async (page) => { await page.selectOption("#slide-fmt-fill-mode", "picture"); } },
  ];
  const measure = async (page, label) => {
    const raw = await measureDialog(page, "slide-fmt-dialog");
    const issues = analyzeDialog(raw);
    assert.deepEqual(issues, [], `${label} layout violations: ${issues.map((i) => i.message).join("; ")}`);
    const m = await page.evaluate(collectShapeFormatMetrics, ["slide-fmt-dialog", ".dialog-input, select, .custom-select, .eo-stepper, .sb-color-host, .dialog-swatch, button.dialog-btn"]);
    assert.deepEqual(m.overflows, [], `${label} elements outside dialog wrap: ${m.overflows.join(", ")}`);
    assert.ok(m.maxCenterDy <= 1, `${label} label vertical center deviation ${m.maxCenterDy}px > 1px`);
    assert.ok(m.maxLabelGap <= 8.5, `${label} label gap ${m.maxLabelGap}px > 8px`);
    assert.deepEqual(m.dupTitles, [], `${label} duplicate titles`);
    assert.deepEqual(m.footer, ["취소", "확인"], `${label} footer order`);
    assert.equal(m.visiblePanes.length, 1, `${label} visible panes`);
    for (const combo of m.combos) {
      assert.equal(combo.arrows, 1, `${label} combo chevron count`);
      assert.equal(combo.up, 0, `${label} combo has no stacked chevron-up`);
    }
    assert.ok(m.bodyScroll.scrollHeight <= m.bodyScroll.clientHeight + 1, `${label} dialog body clips: ${JSON.stringify(m.bodyScroll)}`);
    assert.ok(m.dialog.top >= 0 && m.dialog.bottom <= m.viewport.height + 0.5 && m.dialog.left >= 0 && m.dialog.right <= m.viewport.width + 0.5, `${label} dialog outside viewport: ${JSON.stringify(m.dialog)}`);
    return m;
  };
  for (const theme of ["light", "dark"]) {
    await page.evaluate((t) => {
      document.documentElement.dataset.themeEffective = t;
      document.documentElement.dataset.theme = t;
    }, theme);
    for (const state of states) {
      await state.run(page);
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const m = await measure(page, `${theme} ${state.name}`);
      assert.equal(m.tabs.find((t) => t.selected).text, "채우기 및 선");
    }
    await page.selectOption("#slide-fmt-fill-mode", "solid");
    for (const tab of ["effects", "size"]) {
      await page.click(`#slide-fmt-dialog [data-fmt-tab="${tab}"]`);
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const m = await measure(page, `${theme} ${tab}`);
      assert.equal(m.visiblePanes[0], tab);
      assert.equal(m.tabs.find((t) => t.selected).controls, `slide-fmt-pane-${tab}`);
    }
    await page.click('#slide-fmt-dialog [data-fmt-tab="fill"]');
  }
}];

export const slideShapeFormatSteps = [shapeFormatMetricsStep];
