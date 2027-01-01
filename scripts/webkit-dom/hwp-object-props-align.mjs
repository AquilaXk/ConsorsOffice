// Runtime alignment guard for HWP object-property dialogs (picture, shape, equation, table object).
// `collectHwpDialogAlignment` runs in the page and returns rendered geometry; `analyzeHwpDialogAlignment`
// judges it in Node against the shared label-control gap token. It catches a label and its box split onto
// different lines (the "모두" stepper wrapping left on its own), a label-box gap or centre drift, and a
// box start x that leaves the label column line shared by the other rows.

export const HWP_ALIGN_TOLERANCE_PX = 0.5;
export const HWP_LABEL_GAP_TOLERANCE_PX = 0.5;
export const HWP_COMPOSITE_MAX_GAP_PX = 16;

/** Runs in the page: `[dialogSelector]` in, rendered row alignment geometry of the visible dialog out. */
export function collectHwpDialogAlignment([dialogSelector]) {
  const CONTROL_SELECTOR = [
    "input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=file]):not([type=range])",
    "select",
    "textarea",
    ".custom-select",
    ".pp-sync-arrows",
    ".tcp-all-spinner",
    ".dialog-btn-group",
    "button",
  ].join(", ");
  const shown = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden" && !el.closest("[hidden]") && !el.closest(".visually-hidden");
  };
  const dialogs = [...document.querySelectorAll(dialogSelector)].filter(shown);
  const dialog = dialogs[dialogs.length - 1];
  if (!dialog) return null;
  const panel = [...dialog.querySelectorAll(".dialog-tab-panel, .tcp-tab-content")].find(shown) || dialog;
  const activeTab = dialog.querySelector(".dialog-tab.active")?.dataset?.tab || null;
  const round = (n) => Math.round(n * 100) / 100;
  const boxOf = (el) => {
    const r = el.getBoundingClientRect();
    const left = round(r.left);
    const right = round(r.right);
    const top = round(r.top);
    const bottom = round(r.bottom);
    return {
      left, right, top, bottom,
      width: round(r.width), height: round(r.height),
      centerX: round((left + right) / 2), centerY: round((top + bottom) / 2),
    };
  };
  const nameOf = (el) => {
    const id = el.id ? `#${el.id}` : "";
    const cls = [...el.classList].slice(0, 2).map((c) => `.${c}`).join("");
    return `${el.tagName.toLowerCase()}${id}${cls}`;
  };
  const subSublayoutOf = (el) => {
    let cur = el.parentElement;
    while (cur && cur !== panel && cur !== dialog) {
      if (cur.matches(".pp-fill-sub, .pp-caption-attrs, .pp-effect-attrs, .dialog-margin-grid")) return cur;
      if (cur.matches(".cs-fieldset") && cur.parentElement?.classList.contains("eq-props-two-col")) return cur;
      const plainDiv = cur.tagName === "DIV" && !cur.matches(".dialog-row, .tcp-margin-row, .dialog-tab-panel, .dialog-tab-content, .tcp-tab-content, .cs-fieldset, .dialog-section, .dialog-btn-group, .pp-caption-layout");
      if (plainDiv) {
        const style = getComputedStyle(cur);
        if ((Number.parseFloat(style.marginLeft) || 0) > 1 || (Number.parseFloat(style.paddingLeft) || 0) > 1) return cur;
      }
      cur = cur.parentElement;
    }
    return null;
  };
  const subIds = new Map();
  const subOf = (el) => {
    const sub = subSublayoutOf(el);
    if (!sub) return { subId: -1, subKey: "top" };
    if (!subIds.has(sub)) subIds.set(sub, subIds.size);
    const cls = typeof sub.className === "string" && sub.className.trim() ? sub.className.trim().split(/\s+/)[0] : sub.tagName.toLowerCase();
    return { subId: subIds.get(sub), subKey: cls };
  };
  const rows = [...panel.querySelectorAll(".dialog-row, .tcp-margin-row")].filter(shown);
  const rowIndex = new Map(rows.map((row, index) => [row, index]));
  const rowOf = (el) => {
    const row = el.closest(".dialog-row, .tcp-margin-row");
    return row && rowIndex.has(row) ? { index: rowIndex.get(row), cls: typeof row.className === "string" ? row.className : "" } : { index: -1, cls: "" };
  };
  const controlKindOf = (el) => {
    if (el.matches("textarea")) return "textarea";
    if (el.matches(".pp-sync-arrows")) return "stepper";
    if (el.matches(".tcp-all-spinner")) return "composite";
    if (el.matches(".dialog-btn-group")) return "group";
    if (el.matches("button")) return "button";
    if (el.matches(".custom-select")) return "combo";
    if (el.matches('input[type="color"]')) return "color";
    if (el.matches("select")) return "select";
    return "input";
  };
  const pairs = [];
  for (const label of panel.querySelectorAll(".dialog-label")) {
    if (!shown(label)) continue;
    const labelText = label.textContent.replace(/\s+/g, " ").trim();
    if (!labelText) continue;
    if (label.closest(".tcp-all-spinner")) continue;
    if (label.querySelector("input")) continue;
    let sibling = label.nextElementSibling;
    let control = null;
    while (sibling) {
      if (!shown(sibling)) { sibling = sibling.nextElementSibling; continue; }
      if (sibling.matches(CONTROL_SELECTOR)) { control = sibling; break; }
      if (sibling.matches(".dialog-label, .dialog-unit")) { sibling = sibling.nextElementSibling; continue; }
      if (sibling.matches(".dialog-checkbox") || sibling.querySelector?.('input[type="checkbox"], input[type="radio"]')) break;
      sibling = sibling.nextElementSibling;
    }
    if (!control) continue;
    const labelBox = boxOf(label);
    const controlBox = boxOf(control);
    const { subId, subKey } = subOf(label);
    pairs.push({
      label: labelText,
      labelBox,
      control: { name: nameOf(control), kind: controlKindOf(control), box: controlBox },
      gap: round(controlBox.left - labelBox.right),
      centerDelta: round(controlBox.centerY - labelBox.centerY),
      topDelta: round(controlBox.top - labelBox.top),
      subId,
      subKey,
      row: rowOf(label),
    });
  }
  const allControls = [...panel.querySelectorAll(CONTROL_SELECTOR)].filter((el) => {
    if (!shown(el)) return false;
    const outer = el.parentElement?.closest(CONTROL_SELECTOR);
    return !outer || !panel.contains(outer);
  });
  const controls = allControls.map((el) => ({
    name: nameOf(el),
    kind: controlKindOf(el),
    box: boxOf(el),
    subId: subOf(el).subId,
    row: rowOf(el),
  }));
  const composites = [...panel.querySelectorAll(".tcp-all-spinner")].filter(shown).map((wrap) => {
    const label = wrap.querySelector(".dialog-label");
    const buttons = [...wrap.querySelectorAll(".tcp-all-spinner-btn")].filter(shown);
    const boxes = buttons.map(boxOf);
    const labelBox = label && shown(label) ? boxOf(label) : null;
    return {
      name: nameOf(wrap),
      box: boxOf(wrap),
      labelBox,
      buttons: boxes,
      gap: labelBox && boxes.length ? round(boxes[0].left - labelBox.right) : null,
      centerDelta: labelBox && boxes.length ? round(round((boxes[0].top + boxes[0].bottom) / 2) - labelBox.centerY) : null,
    };
  });
  const rowRecords = rows.map((row, index) => {
    const signature = [...row.children].filter(shown).map((child) => {
      if (child.matches(".dialog-unit")) return `unit:${round(child.getBoundingClientRect().width)}`;
      if (child.matches(".dialog-label")) return "label";
      if (child.matches(".dialog-checkbox")) return "check";
      if (child.matches(CONTROL_SELECTOR)) return `ctrl:${controlKindOf(child)}`;
      if (child.matches(".dialog-btn-group")) return "ctrl:group";
      const cls = typeof child.className === "string" ? child.className.trim().split(/\s+/)[0] : child.tagName.toLowerCase();
      return `box:${cls}`;
    }).join("|");
    const rowControls = controls.filter((c) => c.row.index === index).map((c) => ({ name: c.name, kind: c.kind, left: c.box.left, centerY: c.box.centerY }));
    return { index, cls: typeof row.className === "string" ? row.className : "", signature, subId: subOf(row).subId, controls: rowControls };
  }).filter((row) => row.controls.length > 0);
  return {
    dialog: dialogSelector,
    tab: activeTab,
    dialogBox: boxOf(dialog),
    panelBox: boxOf(panel),
    pairs,
    controls,
    composites,
    rows: rowRecords,
  };
}

const round = (n) => Math.round(n * 100) / 100;
const fmt = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(2));

/** Judges one collected dialog: wrapped pairs, label-box gap/centre drift and box start x spread. */
export function analyzeHwpDialogAlignment(measurement, tokens = {}) {
  const tol = tokens.tolerance ?? HWP_ALIGN_TOLERANCE_PX;
  const gapTol = tokens.gapTolerance ?? HWP_LABEL_GAP_TOLERANCE_PX;
  const labelGap = tokens.labelGap ?? 8;
  const scope = `${measurement?.dialog ?? "dialog"}${measurement?.tab ? `[${measurement.tab}]` : ""}`;
  const violations = [];
  const push = (rule, key, message) => violations.push({ rule, key: `${scope} ${rule} ${key}`, message: `${scope} ${rule} ${key}: ${message}` });
  if (!measurement) {
    push("missing", "dialog", "no visible dialog was measured");
    return { violations, stats: null };
  }
  let maxGapDelta = 0;
  let maxCenterDelta = 0;
  let maxColumnStartSpread = 0;
  let maxRowStartSpread = 0;
  let maxCanonicalDeviation = 0;

  for (const pair of measurement.pairs ?? []) {
    const label = pair.label;
    const gapDelta = round(pair.gap - labelGap);
    maxGapDelta = Math.max(maxGapDelta, Math.abs(gapDelta));
    if (Math.abs(gapDelta) > gapTol) {
      const wrapped = pair.centerDelta > 8 || pair.control.box.left < pair.labelBox.left;
      if (wrapped || Math.abs(pair.centerDelta) > tol) {
        push("wrapped-control", `${label} -> ${pair.control.name}`, `label x ${fmt(pair.labelBox.left)}..${fmt(pair.labelBox.right)} cy ${fmt(pair.labelBox.centerY)}, control x ${fmt(pair.control.box.left)}..${fmt(pair.control.box.right)} cy ${fmt(pair.control.box.centerY)} (gap ${fmt(pair.gap)}px, centre delta ${fmt(pair.centerDelta)}px)`);
      } else {
        push("label-gap", `${label} -> ${pair.control.name}`, `label frame right ${fmt(pair.labelBox.right)}px to control start ${fmt(pair.control.box.left)}px is ${fmt(pair.gap)}px (token ${fmt(labelGap)}px)`);
      }
    }
    if (pair.control.kind === "textarea") {
      if (Math.abs(pair.topDelta) > 1) {
        push("textarea-top", `${label} -> ${pair.control.name}`, `label top ${fmt(pair.labelBox.top)}px and textarea top ${fmt(pair.control.box.top)}px differ by ${fmt(pair.topDelta)}px`);
      }
      continue;
    }
    maxCenterDelta = Math.max(maxCenterDelta, Math.abs(pair.centerDelta));
    if (Math.abs(pair.centerDelta) > tol) {
      push("label-center", `${label} -> ${pair.control.name}`, `label centre y ${fmt(pair.labelBox.centerY)}px vs control centre y ${fmt(pair.control.box.centerY)}px (delta ${fmt(pair.centerDelta)}px)`);
    }
  }

  // Boxes in the same label column (same container and label left edge) must share one start line.
  const columns = new Map();
  for (const pair of measurement.pairs ?? []) {
    if (!pair.labelBox) continue;
    const key = `${pair.subId}|${round(pair.labelBox.left)}`;
    columns.set(key, [...(columns.get(key) ?? []), pair]);
  }
  let alignedColumns = 0;
  for (const [key, list] of columns) {
    if (list.length < 2) continue;
    alignedColumns += 1;
    const lefts = list.map((pair) => pair.control.box.left);
    const spread = round(Math.max(...lefts) - Math.min(...lefts));
    maxColumnStartSpread = Math.max(maxColumnStartSpread, spread);
    if (spread > tol) {
      const first = list[0];
      for (const pair of list.slice(1)) {
        if (Math.abs(pair.control.box.left - first.control.box.left) <= tol) continue;
        push("column-start", `${pair.label} -> ${pair.control.name}`, `box start ${fmt(pair.control.box.left)}px differs from ${first.label} -> ${first.control.name} start ${fmt(first.control.box.left)}px (spread ${fmt(spread)}px in ${key})`);
      }
    }
  }

  // Rows outside the deliberate sub-layouts share one first-column label column and box start line.
  const topRows = new Map();
  for (const pair of measurement.pairs ?? []) {
    if (pair.subId !== -1 || pair.row.index < 0) continue;
    const current = topRows.get(pair.row.index);
    if (!current || pair.labelBox.left < current.labelBox.left) topRows.set(pair.row.index, pair);
  }
  const firstPairs = [...topRows.values()];
  if (firstPairs.length >= 2) {
    const modeOf = (values) => {
      const counts = new Map();
      for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
      return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
    };
    const labelLine = modeOf(firstPairs.map((pair) => round(pair.labelBox.left)));
    const boxLine = modeOf(firstPairs.map((pair) => round(pair.control.box.left)));
    for (const pair of firstPairs) {
      const labelDev = Math.abs(pair.labelBox.left - labelLine);
      const boxDev = Math.abs(pair.control.box.left - boxLine);
      maxCanonicalDeviation = Math.max(maxCanonicalDeviation, labelDev, boxDev);
      if (labelDev > tol || boxDev > tol) {
        push("start-line", `${pair.label} -> ${pair.control.name}`, `label starts ${fmt(pair.labelBox.left)}px box starts ${fmt(pair.control.box.left)}px, first column line is label ${fmt(labelLine)}px box ${fmt(boxLine)}px`);
      }
    }
  }

  // Repeated rows with the same structure must put each control on the same start x.
  const patternGroups = new Map();
  for (const row of measurement.rows ?? []) {
    const key = `${row.subId}|${row.signature}`;
    patternGroups.set(key, [...(patternGroups.get(key) ?? []), row]);
  }
  for (const list of patternGroups.values()) {
    if (list.length < 2) continue;
    const count = Math.min(...list.map((row) => row.controls.length));
    for (let i = 0; i < count; i += 1) {
      const lefts = list.map((row) => row.controls[i].left);
      const spread = round(Math.max(...lefts) - Math.min(...lefts));
      maxRowStartSpread = Math.max(maxRowStartSpread, spread);
      if (spread > tol) {
        const first = list[0];
        for (const row of list.slice(1)) {
          if (Math.abs(row.controls[i].left - first.controls[i].left) <= tol) continue;
          push("row-start", `${row.cls || `row ${row.index}`} control ${i + 1}`, `box start ${fmt(row.controls[i].left)}px differs from row ${first.index} start ${fmt(first.controls[i].left)}px (spread ${fmt(spread)}px)`);
        }
      }
    }
  }

  for (const composite of measurement.composites ?? []) {
    if (!composite.labelBox || !composite.buttons.length) continue;
    if (composite.centerDelta !== null && Math.abs(composite.centerDelta) > tol) {
      push("composite-center", composite.name, `label centre is ${fmt(composite.centerDelta)}px off the stepper buttons`);
    }
    if (composite.gap !== null && (composite.gap < 0 || composite.gap > HWP_COMPOSITE_MAX_GAP_PX)) {
      push("composite-gap", composite.name, `label to button gap is ${fmt(composite.gap)}px (0..${HWP_COMPOSITE_MAX_GAP_PX}px)`);
    }
  }

  return {
    violations,
    stats: {
      pairs: measurement.pairs.length,
      rows: measurement.rows.length,
      composites: measurement.composites.length,
      columns: alignedColumns,
      maxGapDelta: round(maxGapDelta),
      maxCenterDelta: round(maxCenterDelta),
      maxColumnStartSpread: round(maxColumnStartSpread),
      maxRowStartSpread: round(maxRowStartSpread),
      maxCanonicalDeviation: round(maxCanonicalDeviation),
      maxStartSpread: round(Math.max(maxColumnStartSpread, maxRowStartSpread, maxCanonicalDeviation)),
    },
  };
}
