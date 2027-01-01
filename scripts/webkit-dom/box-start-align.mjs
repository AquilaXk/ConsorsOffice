// Box start alignment measurement: every form label in an open dialog pairs with the control box beside
// it; labels that share one column left edge must start their boxes on one vertical line, and each label's
// vertical center must match its box center. `collectBoxStartAlign` runs in the page and returns plain
// geometry; `analyzeBoxStartAlign` judges it in Node so the rule is testable without a browser.

export const BOX_START_TOLERANCE_PX = 0.5;

/** Visible controls that count as a box: fields, combos, steppers and button groups after a label. */
export const BOX_START_CONTROL_SELECTOR = [
  "input:not([type=checkbox]):not([type=radio]):not([type=hidden]):not([type=range]):not([type=file])",
  "select",
  ".custom-select",
  ".eo-stepper",
  ".hwp-unit-field",
  ".pp-sync-arrows",
  ".tcp-all-spinner",
  ".dialog-btn-group",
  ".tcp-diag-button-grid",
  ".pp-slider",
  "button.pp-wrap-btn",
  "button.dialog-btn",
  ".cs-color-btn",
].join(", ");

/** Runs in the page: `[rootSelector, controlSelector]` in, label/control pairs and unpaired labels out. */
export function collectBoxStartAlign([rootSelector, controlSelector]) {
  const dialog = rootSelector === "__visible_hwp_dialog__"
    ? ([...document.querySelectorAll(".modal-overlay .dialog-wrap, .dialog-overlay .dialog-wrap, .find-dialog")].reverse().find((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden" && !el.closest("[hidden]");
      }) || null)
    : !rootSelector || rootSelector === "body" || rootSelector === "document"
      ? document
      : (document.getElementById(rootSelector) || document.querySelector(rootSelector));
  if (!dialog) return { pairs: [], unpaired: [] };
  const round = (n) => Math.round(n * 100) / 100;
  const shown = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1 && getComputedStyle(el).visibility !== "hidden" && !el.closest("[hidden]") && !el.closest(".visually-hidden");
  };
  const nameOf = (el) => {
    const id = el.id ? `#${el.id}` : "";
    const cls = [...el.classList].slice(0, 2).map((c) => `.${c}`).join("");
    return `${el.tagName.toLowerCase()}${id}${cls}`;
  };
  const textBounds = (el) => {
    const rect = el.getBoundingClientRect();
    let left = rect.left;
    let top = rect.top;
    let right = rect.right;
    let bottom = rect.bottom;
    let found = false;
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const line of range.getClientRects()) {
        if (line.width <= 1 || line.height <= 1) continue;
        if (!found) {
          left = line.left;
          top = line.top;
          right = line.right;
          bottom = line.bottom;
          found = true;
        } else {
          left = Math.min(left, line.left);
          top = Math.min(top, line.top);
          right = Math.max(right, line.right);
          bottom = Math.max(bottom, line.bottom);
        }
      }
    }
    return found ? { left, top, right, bottom, cx: (top + bottom) / 2, cy: (top + bottom) / 2 } : null;
  };
  const selector = controlSelector || BOX_START_CONTROL_SELECTOR;
  const controls = [...dialog.querySelectorAll(selector)]
    .filter((el) => shown(el) && !el.parentElement.closest(selector))
    .map((el) => {
      const r = el.getBoundingClientRect();
      return { el, name: nameOf(el), left: r.left, right: r.right, top: r.top, bottom: r.bottom, height: r.height, cx: (r.top + r.bottom) / 2 };
    });
  const labels = [...dialog.querySelectorAll(".dialog-label")]
    .filter((el) => shown(el) && !el.closest(selector) && !el.querySelector("input[type=checkbox], input[type=radio]"))
    .map((el) => {
      const box = el.getBoundingClientRect();
      const text = textBounds(el);
      const label = el.textContent.replace(/\s+/g, " ").trim();
      return text && label ? {
        el, label, box, text,
        boxLeft: round(box.left), boxRight: round(box.right), boxWidth: round(box.width),
        textLeft: round(text.left), textRight: round(text.right), textCx: round(text.cx),
        rowClass: el.closest(".dialog-row")?.className || "",
        tab: el.closest(".dialog-tab-panel")?.dataset.tab || "",
      } : null;
    })
    .filter(Boolean);
  const pairs = [];
  const unpaired = [];
  for (const item of labels) {
    const sameLine = (c) => Math.abs(item.textCx - c.cx) <= Math.max(8, Math.min(item.text.bottom - item.text.top, c.height) / 2);
    const crossed = (c) => labels.some((other) => other.el !== item.el
      && Math.abs(other.textCx - item.textCx) <= 8
      && other.textLeft >= item.textRight - 1 && other.textRight <= c.left + 1 && other.textRight > item.textRight);
    const candidates = controls
      .filter((c) => sameLine(c) && c.left >= item.textRight - 3 && !crossed(c))
      .map((c) => ({ c, gap: c.left - item.textRight }))
      .filter(({ gap }) => gap <= 240)
      .sort((a, b) => a.gap - b.gap);
    if (!candidates.length) {
      unpaired.push({ label: item.label, labelLeft: item.boxLeft, labelRight: item.boxRight, textRight: item.textRight, textCx: item.textCx, tab: item.tab, rowClass: item.rowClass });
      continue;
    }
    const { c, gap } = candidates[0];
    pairs.push({
      label: item.label,
      labelLeft: item.boxLeft,
      labelRight: item.boxRight,
      labelWidth: item.boxWidth,
      textLeft: item.textLeft,
      textRight: item.textRight,
      textCx: item.textCx,
      control: c.name,
      controlLeft: round(c.left),
      controlRight: round(c.right),
      controlWidth: round(c.right - c.left),
      controlCx: round(c.cx),
      gap: round(gap),
      tab: item.tab,
      rowClass: item.rowClass,
    });
  }
  return { pairs, unpaired };
}

/** Violations and summary of one collected dialog state. */
export function analyzeBoxStartAlign(scopeId, collected, tolerance = BOX_START_TOLERANCE_PX) {
  const pairs = collected?.pairs ?? [];
  const unpaired = collected?.unpaired ?? [];
  const fmt = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(2));
  const violations = [];
  const push = (rule, key, message) => violations.push({ rule, key: `${scopeId} box-start-${rule} ${key}`, message: `#${scopeId} box-start-${rule} ${key}: ${message}` });
  // Labels sharing a left column edge form one alignment group; boxes after them must start on one line.
  const groups = [];
  for (const pair of pairs) {
    let group = groups.find((g) => Math.abs(g[0].labelLeft - pair.labelLeft) <= 1);
    if (!group) {
      group = [];
      groups.push(group);
    }
    group.push(pair);
  }
  let maxStartSpread = 0;
  let maxCenterDelta = 0;
  for (const group of groups) {
    if (group.length < 2) continue;
    const starts = group.map((p) => p.controlLeft);
    const spread = round(Math.max(...starts) - Math.min(...starts));
    maxStartSpread = Math.max(maxStartSpread, spread);
    if (spread <= tolerance) continue;
    const first = group[0];
    for (const p of group.slice(1)) {
      if (Math.abs(p.controlLeft - first.controlLeft) <= tolerance) continue;
      push("align-start", `${p.label} -> ${p.control}`, `label column at ${fmt(p.labelLeft)}px: box starts ${fmt(p.controlLeft)}px beside ${fmt(first.controlLeft)}px ("${first.label}", spread ${fmt(spread)}px, tab ${p.tab || "-"})`);
    }
  }
  for (const pair of pairs) {
    const delta = round(Math.abs(pair.textCx - pair.controlCx));
    maxCenterDelta = Math.max(maxCenterDelta, delta);
    if (delta <= tolerance) continue;
    push("center-y", `${pair.label} -> ${pair.control}`, `label center ${fmt(pair.textCx)}px differs from box center ${fmt(pair.controlCx)}px by ${fmt(delta)}px (tab ${pair.tab || "-"})`);
  }
  for (const item of unpaired) {
    push("unpaired-label", item.label, `label at ${fmt(item.labelLeft)}px has no same-line control to its right (text right ${fmt(item.textRight)}px, tab ${item.tab || "-"})`);
  }
  return {
    pairCount: pairs.length,
    columnCount: groups.length,
    unpairedCount: unpaired.length,
    maxStartSpread: round(maxStartSpread),
    maxCenterDelta: round(maxCenterDelta),
    violations,
  };
}

const round = (n) => Math.round(n * 100) / 100;
