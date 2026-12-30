// Label-to-control gap measurement (PD-912, PD-1033): every `.dialog-label` in an open dialog is paired with the
// control beside it (label text right edge to control left edge) or above it (label text bottom to control
// top), using the rendered text bounds rather than the label box, so trailing space in a wide label column
// cannot hide a gap. Table header cells (`th`) are paired with the control in the same column of the rows
// below so width/spacing table labels are measured too (PD-1033). `collectLabelGaps` runs in the page;
// `analyzeLabelGaps` judges in Node with the `--label-control-gap` and `--label-control-gap-above` tokens of tokens.css.

export const LABEL_GAP_TOLERANCE_PX = 0.5;

/** Runs in the page: `[dialogId, controlSelector]` in, one `{ relation, gap, ... }` entry per label/control pair out. */
export function collectLabelGaps([dialogId, controlSelector]) {
  const dialog = dialogId === "__visible_hwp_dialog__"
    ? ([...document.querySelectorAll(".modal-overlay .dialog-wrap, .dialog-overlay .dialog-wrap, .find-dialog")].reverse().find((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden" && !el.closest("[hidden]");
      }) || null)
    : (document.getElementById(dialogId) || document.querySelector(dialogId));
  if (!dialog) return [];
  const shown = (el) => {
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && getComputedStyle(el).visibility !== "hidden" && !el.closest("[hidden]") && !el.closest(".visually-hidden");
  };
  const name = (el) => {
    const cls = [...el.classList].slice(0, 2).map((c) => `.${c}`).join("");
    return `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ""}${cls}`;
  };
  const textBounds = (el) => {
    const rect = el.getBoundingClientRect();
    let left = rect.left;
    let top = rect.top;
    let right = rect.right;
    let bottom = rect.bottom;
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let found = false;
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
    return { left, top, right, bottom, width: right - left, height: bottom - top, elementRight: rect.right, found };
  };
  const labels = [...dialog.querySelectorAll(".dialog-label, .hwp-nn-label, .pages-insp-sublabel, .pages-insp-label, table th")].filter(shown);  const labelBounds = labels.map((el) => ({ el, bounds: textBounds(el) })).filter((item) => item.bounds.found);
  const toControl = (el) => {
    const rect = el.getBoundingClientRect();
    return { el, left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height, name: name(el) };
  };
  const controls = [...dialog.querySelectorAll(controlSelector)]
    .filter((el) => shown(el) && !el.matches("button") && !el.parentElement.closest(controlSelector))
    .map(toControl);
  const round = (n) => Math.round(n * 100) / 100;
  const pairs = [];
  for (const { el: label, bounds: t } of labelBounds) {
    const labelCenter = (t.top + t.bottom) / 2;
    let beside = null;
    let above = null;
    const labelTable = label.tagName === "TH" ? label.closest("table") : null;
    for (const c of controls) {
      if (labelTable && !labelTable.contains(c.el)) continue;
      const controlCenter = (c.top + c.bottom) / 2;
      const sameLine = Math.abs(labelCenter - controlCenter) <= Math.max(8, Math.min(t.height, c.height) / 2);
      if (sameLine && c.left >= t.right - 3) {
        const gap = c.left - t.right;
        const crossed = labelBounds.some((other) => other.el !== label && Math.abs((other.bounds.top + other.bounds.bottom) / 2 - labelCenter) <= 8 && other.bounds.left >= t.right - 1 && other.bounds.right <= c.left + 1 && other.bounds.right > t.right);
        if (!crossed && gap <= 240 && (!beside || Math.abs(gap) < Math.abs(beside.gap))) {
          beside = { relation: "beside", gap, elementGap: c.left - t.elementRight, control: c };
        }
      }
      const verticalGap = c.top - t.bottom;
      const horizontalOverlap = Math.min(c.right, t.right) - Math.max(c.left, t.left);
      if (c.el.parentElement === label.parentElement && verticalGap >= -3 && verticalGap <= 20 && (horizontalOverlap >= -12 || (Math.abs(c.left - t.left) <= 12))) {
        if (!above || verticalGap < above.gap) {
          above = { relation: "above", gap: verticalGap, elementGap: verticalGap, control: c };
        }
      }
    }
    // Table header cells sit above controls in another row/parent; pair by column with a wider search window
    // so an oversized gap is still measured instead of silently skipped (PD-1033).
    if (label.tagName === "TH") {
      const table = label.closest("table");
      const headerRow = label.closest("tr");
      const column = label.cellIndex;
      if (table && column >= 0) {
        for (const row of table.querySelectorAll("tr")) {
          if (row === headerRow || row.closest("thead") || row.closest("tfoot")) continue;
          const cell = row.cells[column];
          if (!cell) continue;
          for (const el of cell.querySelectorAll(controlSelector)) {
            if (!shown(el) || el.matches("button") || el.parentElement.closest(controlSelector)) continue;
            const c = toControl(el);
            const verticalGap = c.top - t.bottom;
            const horizontalOverlap = Math.min(c.right, t.right) - Math.max(c.left, t.left);
            if (verticalGap >= -3 && verticalGap <= 80 && (horizontalOverlap >= -12 || Math.abs(c.left - t.left) <= 12)) {
              if (!above || verticalGap < above.gap) {
                above = { relation: "above", gap: verticalGap, elementGap: verticalGap, control: c };
              }
            }
          }
        }
      }
    }
    const best = beside ?? above;
    if (!best) continue;
    pairs.push({
      label: name(label),
      labelText: label.textContent.replace(/\s+/g, " ").trim(),
      control: best.control.name,
      relation: best.relation,
      gap: round(best.gap),
      elementGap: round(best.elementGap),
      labelLeft: round(t.left),
      labelRight: round(t.right),
      controlLeft: round(best.control.left),
      controlTop: round(best.control.top),
    });
  }
  return pairs;
}

/** Violations of a dialog's measured pairs: `{ key, message }`, keyed by dialog, rule and named elements. */
export function analyzeLabelGaps(dialogId, pairs, tokens) {
  const out = [];
  const near = (a, b) => Math.abs(a - b) <= LABEL_GAP_TOLERANCE_PX;
  const fmt = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
  for (const p of pairs ?? []) {
    const max = p.relation === "above" ? tokens.above : tokens.beside;
    if (!Number.isFinite(max)) continue;
    if (p.gap <= max + LABEL_GAP_TOLERANCE_PX) continue;
    if (p.relation === "above") {
      if (near(p.gap, max)) continue;
      const rule = "label-gap-above";
      out.push({
        key: `${dialogId} ${rule} ${p.label} -> ${p.control}`,
        message: `#${dialogId} ${rule} ${p.label} -> ${p.control}: ${fmt(p.gap)}px above the control ("${p.labelText}", at most ${fmt(max)}px)`,
      });
    } else {
      const rule = "label-gap";
      out.push({
        key: `${dialogId} ${rule} ${p.label} -> ${p.control}`,
        message: `#${dialogId} ${rule} ${p.label} -> ${p.control}: ${fmt(p.gap)}px from the label text to the control ("${p.labelText}", at most ${fmt(max)}px)`,
      });
    }
  }
  return out;
}
