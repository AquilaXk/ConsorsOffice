// Box-control default and expanded value truncation measurement (PD-991): measures every visible box
// control (combo box, numeric/unit stepper, plain text/time input, textarea, HWP field wrapper) for
// clipping or ellipsis at its default value AND at its expanded value (longest combo choice or domain
// worst-case numeric/unit input). `collectBoxTruncations` runs inside the page (restoring any temporary
// display probe without firing DOM events or mutating application state); `analyzeBoxTruncations` judges
// the collected measurements in Node so the rules are unit-testable without a browser.

export const TRUNCATION_TOLERANCE_PX = 1;
export const INPUT_OVERFLOW_TOLERANCE_PX = 2;
export const OVERLAP_TOLERANCE_PX = 0.5;

/**
 * Runs in the page: `[rootSelector, options]` in, one truncation measurement record per visible box
 * control out.
 *
 * Detection criteria (PD-991):
 * - Default truncation (`defaultTruncated`):
 *   1. Combo `.custom-select-value` (non-icon-only): `scrollWidth > clientWidth + 1` (includes CSS
 *      `text-overflow: ellipsis` truncation), or text range exceeds trigger right inner edge, or
 *      value text overlaps `.custom-select-arrow` by > 0.5px.
 *   2. Stepper/unit wrapper (`.eo-stepper`, `.sb-size-group`, `.hwp-rc-count-field`, `.hwp-zoom-field`,
 *      `.hwp-nn-field`): inner `input.scrollWidth > input.clientWidth + 1`, unit `scrollWidth > clientWidth + 1`,
 *      unit or input overlaps stepper button column by > 0.5px, unit exceeds outer box right inner edge,
 *      or outer box `scrollWidth > clientWidth + 1`.
 *   3. Plain `<input>` / `<textarea>` (outside grid cells): `scrollWidth > clientWidth + 1` on a non-empty
 *      default value (or `scrollWidth > clientWidth + 1` on a single-line input).
 * - Expanded truncation (`expandedTruncated`, when `options.probeExpanded !== false`):
 *   1. Combo: every non-disabled `<option>` of the backing `<select>` is measured directly in
 *      `.custom-select-value` (without dispatching events or changing `select.value`); any option whose
 *      `scrollWidth > clientWidth + 1` or overlaps `.custom-select-arrow` is recorded.
 *   2. Stepper/unit wrapper: domain-bounded expanded value derived from `min`/`max`/`step` attributes
 *      (e.g. `max`, `(max - step)` with step decimals, negative `min`, or `999.9`/`9999` if unbounded)
 *      is probed in the input (restored immediately, no events) and checked with the same geometry rules.
 *   3. Short fixed-width non-stepper `<input>` (e.g. time/decimal/sm/md inputs): domain expanded value
 *      is probed (full-width free-text inputs are exempt from arbitrary expanded overflow because they
 *      scroll horizontally by design).
 */
export function collectBoxTruncations([rootSelector, options = {}]) {
  const probeExpanded = options?.probeExpanded !== false;
  const WRAPPER_SELECTOR = ".eo-stepper, .sb-size-group, .sb-ls-group, .hwp-rc-count-field, .hwp-zoom-field, .hwp-nn-field, .hwp-unit-field";
  const GRID_SELECTOR = ".base-grid-table, #board-chart-data, .sheet-grid";
  const root = !rootSelector || rootSelector === "body" || rootSelector === "document"
    ? document
    : rootSelector === "__visible_hwp_dialog__"
      ? ([...document.querySelectorAll(".modal-overlay .dialog-wrap, .dialog-overlay .dialog-wrap, .find-dialog")].reverse().find((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden" && !el.closest("[hidden]");
        }) || null)
      : (document.getElementById(rootSelector) || document.querySelector(rootSelector));
  if (!root) return [];

  const shown = (el) => {
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && getComputedStyle(el).visibility !== "hidden" && !el.closest("[hidden]") && !el.closest(".visually-hidden");
  };
  const round = (n) => Math.round(n * 100) / 100;
  const nameOf = (el) => {
    if (!el) return "?";
    const ownId = el.id ? `#${el.id}` : "";
    const dataId = el.dataset?.selectId || el.closest?.(".custom-select")?.dataset?.selectId;
    const childId = !ownId && !dataId ? el.querySelector("input[id], select[id], [id]")?.id : "";
    const id = ownId || (dataId ? `[data-select-id="${dataId}"]` : childId ? `#${childId}` : "");
    const cls = [...el.classList].slice(0, 2).map((c) => `.${c}`).join("");
    return `${el.tagName.toLowerCase()}${id}${cls}`;
  };
  const labelFor = (box, valueEl) => {
    const id = valueEl?.id || box.dataset?.selectId || box.closest?.(".custom-select")?.dataset?.selectId || "";
    if (id) {
      const lbl = document.querySelector(`label[for="${CSS.escape(id)}"]`);
      if (lbl?.textContent?.trim()) return lbl.textContent.replace(/\s+/g, " ").trim();
    }
    const aria = valueEl?.getAttribute?.("aria-label") || box.getAttribute?.("aria-label") || box.title || "";
    if (aria.trim()) return aria.replace(/\s+/g, " ").trim();
    const row = box.closest?.(".dialog-row, .dialog-inline-cell, .find-row, .pages-insp-row");
    const rowLbl = row?.querySelector?.(".dialog-label, .pages-insp-label");
    return rowLbl?.textContent ? rowLbl.textContent.replace(/\s+/g, " ").trim() : "";
  };
  const wrapped = (el) => {
    const wrapper = el.closest(WRAPPER_SELECTOR);
    return wrapper && wrapper !== el ? wrapper : null;
  };
  const nativeInputSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  const setInputSilent = (input, val) => {
    const hadOwn = Object.prototype.hasOwnProperty.call(input, "value");
    if (hadOwn) {
      // number-stepper.js canvas width fallback wraps own `value`; calling it updates width without dispatching events.
      input.value = val;
    } else if (nativeInputSetter) {
      nativeInputSetter.call(input, val);
    } else {
      input.value = val;
    }
  };
  const decimalPlaces = (raw) => {
    const text = String(raw ?? "").trim();
    if (!text || text === "any") return 1;
    const dot = text.indexOf(".");
    return dot < 0 ? 0 : Math.min(4, text.length - dot - 1);
  };
  const numericProbes = (input) => {
    const minAttr = input.getAttribute("min");
    const maxAttr = input.getAttribute("max");
    const stepAttr = input.getAttribute("step");
    const min = minAttr !== null && minAttr !== "" ? Number(minAttr) : Number.NaN;
    const max = maxAttr !== null && maxAttr !== "" ? Number(maxAttr) : Number.NaN;
    const rawStep = stepAttr !== null && stepAttr !== "" && stepAttr !== "any" ? Number(stepAttr) : Number.NaN;
    const step = Number.isFinite(rawStep) && rawStep > 0 ? rawStep : (stepAttr === "any" ? 0.1 : 1);
    const dec = stepAttr === "any" ? 1 : (Number.isFinite(rawStep) ? decimalPlaces(stepAttr) : 0);
    const cands = new Set();
    if (Number.isFinite(max)) {
      cands.add(String(max));
      if (dec > 0 && max - step >= (Number.isFinite(min) ? min : -Infinity)) {
        cands.add((max - step).toFixed(dec));
      }
      if (max >= 100 && dec > 0) cands.add((Math.min(max, 999.9)).toFixed(dec));
    } else {
      cands.add(dec > 0 ? (999.9).toFixed(dec) : "999");
    }
    if (Number.isFinite(min) && min < 0) {
      cands.add(String(min));
      if (dec > 0 && min + step <= (Number.isFinite(max) ? max : Infinity)) {
        cands.add((min + step).toFixed(dec));
      }
    }
    return [...cands].filter((v) => v.length > 0);
  };
  const measureStepperState = (box, input, unit, buttons) => {
    const bRect = box.getBoundingClientRect();
    const bStyle = getComputedStyle(box);
    const innerRight = bRect.right - (Number.parseFloat(bStyle.borderRightWidth) || 0);
    const inputRect = input && shown(input) ? input.getBoundingClientRect() : null;
    const unitRect = unit && shown(unit) ? unit.getBoundingClientRect() : null;
    const btnRect = buttons && shown(buttons) ? buttons.getBoundingClientRect() : null;
    const inputOverflow = input ? Math.max(0, input.scrollWidth - input.clientWidth) : 0;
    const unitOverflow = unit ? Math.max(0, unit.scrollWidth - unit.clientWidth) : 0;
    const boxOverflow = Math.max(0, box.scrollWidth - box.clientWidth);
    const unitBtnOverlap = unitRect && btnRect ? Math.max(0, unitRect.right - btnRect.left) : 0;
    const inputBtnOverlap = !unitRect && inputRect && btnRect ? Math.max(0, inputRect.right - btnRect.left) : 0;
    const unitPastBox = unitRect ? Math.max(0, unitRect.right - innerRight) : 0;
    const inputUnitOverlap = inputRect && unitRect ? Math.max(0, inputRect.right - unitRect.left) : 0;
    const maxOverflow = Math.max(inputOverflow, unitOverflow, boxOverflow, unitBtnOverlap, inputBtnOverlap, unitPastBox, inputUnitOverlap);
    const reasons = [];
    // WebKit native <input> with field-sizing:content carries a 2px internal caret buffer
    // (same tolerance as box-inset.mjs BOX_OVERFLOW_TOLERANCE_PX and unit-stepper.mjs inputOverflow > 2).
    if (inputOverflow > 2) reasons.push(`input scrollWidth(${input.scrollWidth})>clientWidth(${input.clientWidth})`);
    if (unitOverflow > 1) reasons.push(`unit scrollWidth(${unit.scrollWidth})>clientWidth(${unit.clientWidth})`);
    if (boxOverflow > 1) reasons.push(`box scrollWidth(${box.scrollWidth})>clientWidth(${box.clientWidth})`);
    if (unitBtnOverlap > 0.5) reasons.push(`unit overlaps stepper buttons by ${round(unitBtnOverlap)}px`);
    if (inputBtnOverlap > 0.5) reasons.push(`input overlaps stepper buttons by ${round(inputBtnOverlap)}px`);
    if (unitPastBox > 1) reasons.push(`unit extends ${round(unitPastBox)}px past box right`);
    if (inputUnitOverlap > 0.5) reasons.push(`input overlaps unit by ${round(inputUnitOverlap)}px`);
    const effectiveOverflow = Math.max(inputOverflow > 2 ? inputOverflow : 0, unitOverflow, boxOverflow, unitBtnOverlap, inputBtnOverlap, unitPastBox, inputUnitOverlap);
    return {
      overflowPx: round(effectiveOverflow),
      scrollWidth: input ? input.scrollWidth : box.scrollWidth,
      clientWidth: input ? input.clientWidth : box.clientWidth,
      ellipsized: false,
      truncated: reasons.length > 0,
      reasons,
    };
  };
  const measureComboState = (trigger, valueEl, arrow) => {
    const vStyle = getComputedStyle(valueEl);
    const scrollW = valueEl.scrollWidth;
    const clientW = valueEl.clientWidth;
    const overflow = Math.max(0, scrollW - clientW);
    const ellipsized = overflow > 1 && vStyle.textOverflow === "ellipsis";
    const vRect = valueEl.getBoundingClientRect();
    const aRect = arrow && shown(arrow) ? arrow.getBoundingClientRect() : null;
    const arrowOverlap = aRect ? Math.max(0, vRect.right - aRect.left) : 0;
    const tRect = trigger.getBoundingClientRect();
    const tStyle = getComputedStyle(trigger);
    const innerRight = tRect.right - (Number.parseFloat(tStyle.borderRightWidth) || 0);
    const pastBox = Math.max(0, vRect.right - innerRight);
    const reasons = [];
    if (overflow > 1) reasons.push(`scrollWidth(${scrollW})>clientWidth(${clientW})${ellipsized ? " [ellipsis]" : ""}`);
    if (arrowOverlap > 0.5) reasons.push(`value overlaps chevron by ${round(arrowOverlap)}px`);
    if (pastBox > 1) reasons.push(`value extends ${round(pastBox)}px past trigger right`);
    return {
      overflowPx: round(Math.max(overflow, arrowOverlap, pastBox)),
      scrollWidth: scrollW,
      clientWidth: clientW,
      ellipsized,
      truncated: reasons.length > 0,
      reasons,
    };
  };

  const items = [];
  const seen = new Set();

  // 1. Stepper & unit wrappers
  for (const box of root.querySelectorAll(".eo-stepper, .sb-size-group, .hwp-rc-count-field, .hwp-zoom-field, .hwp-nn-field, .hwp-unit-field")) {
    if (seen.has(box) || !shown(box) || box.closest(".sb-color-host") || box.closest(GRID_SELECTOR)) continue;
    seen.add(box);
    const kind = box.classList.contains("eo-stepper") ? "eo-stepper"
      : box.classList.contains("sb-size-group") ? "sb-size-group"
      : box.classList.contains("hwp-rc-count-field") ? "hwp-rc-count-field"
      : box.classList.contains("hwp-zoom-field") ? "hwp-zoom-field"
      : box.classList.contains("hwp-unit-field") ? "hwp-unit-field"
      : "hwp-nn-field";
    const input = kind === "eo-stepper" ? box.querySelector(':scope > input[type="number"], :scope > input')
      : kind === "sb-size-group" ? box.querySelector(":scope > .sb-size-input")
      : kind === "hwp-rc-count-field" ? box.querySelector(".hwp-rc-count")
      : kind === "hwp-zoom-field" ? (box.querySelector(".hwp-zoom-box input") || box.querySelector("input"))
      : kind === "hwp-unit-field" ? (box.querySelector(".hwp-unit-box input") || box.querySelector("input"))
      : box.querySelector("input");
    const unitEl = kind === "eo-stepper" ? box.querySelector(":scope > .dialog-unit")
      : kind === "sb-size-group" ? [...box.children].find((el) => el.classList.contains("sb-size-unit") && !el.hidden)
      : kind === "hwp-zoom-field" ? box.querySelector(".hwp-zoom-unit")
      : kind === "hwp-unit-field" ? box.querySelector(".hwp-unit-box > .dialog-unit")
      : null;
    const unit = unitEl && shown(unitEl) ? unitEl : null;
    const buttons = box.querySelector(":scope > .eo-stepper-buttons, :scope > .sb-stepper-col, :scope > .hwp-stepper");
    const rect = box.getBoundingClientRect();
    const origVal = input ? input.value : "";
    const def = measureStepperState(box, input, unit, buttons);
    let expanded = { probed: false, probeValue: null, truncated: false, overflowPx: 0, scrollWidth: def.scrollWidth, clientWidth: def.clientWidth, ellipsized: false, reasons: [] };
    if (probeExpanded && input && !input.disabled && !input.readOnly) {
      const cands = numericProbes(input);
      let worst = null;
      for (const cand of cands) {
        setInputSilent(input, cand);
        const m = measureStepperState(box, input, unit, buttons);
        if (!worst || m.overflowPx > worst.overflowPx || (m.truncated && !worst.truncated)) {
          worst = { probed: true, probeValue: cand, ...m };
        }
      }
      setInputSilent(input, origVal);
      if (worst) expanded = worst;
    }
    items.push({
      name: nameOf(box),
      kind,
      label: labelFor(box, input),
      width: round(rect.width),
      height: round(rect.height),
      unitText: unit ? unit.textContent.trim() : "",
      defaultValue: origVal,
      default: def,
      expanded,
      optionCount: 0,
      overflowOptions: [],
    });
  }

  // 2. Line-spacing wrapper (`.sb-ls-group`) and custom-select combos (`.custom-select-trigger`)
  const comboTriggers = [];
  for (const box of root.querySelectorAll(".sb-ls-group")) {
    if (seen.has(box) || !shown(box) || box.closest(GRID_SELECTOR)) continue;
    seen.add(box);
    const trigger = box.querySelector(".custom-select-trigger");
    if (trigger) comboTriggers.push({ outerBox: box, trigger, kind: "sb-ls-group" });
  }
  for (const trigger of root.querySelectorAll(".custom-select-trigger")) {
    if (wrapped(trigger) || seen.has(trigger) || !shown(trigger) || trigger.closest(GRID_SELECTOR)) continue;
    seen.add(trigger);
    comboTriggers.push({ outerBox: trigger, trigger, kind: "custom-select" });
  }
  for (const { outerBox, trigger, kind } of comboTriggers) {
    const comboRoot = trigger.closest(".custom-select");
    const valueEl = trigger.querySelector(".custom-select-value") || trigger;
    const arrow = comboRoot?.querySelector(".custom-select-arrow") || null;
    const select = comboRoot?.querySelector("select") || null;
    const iconOnly = Boolean(valueEl.querySelector("svg") && !(valueEl.textContent || "").trim());
    if (iconOnly) continue;
    const rect = outerBox.getBoundingClientRect();
    const origText = valueEl.textContent || "";
    const def = measureComboState(trigger, valueEl, arrow);
    const overflowOptions = [];
    let expanded = { probed: false, probeValue: null, truncated: false, overflowPx: 0, scrollWidth: def.scrollWidth, clientWidth: def.clientWidth, ellipsized: false, reasons: [] };
    const optionTexts = select
      ? [...select.options].filter((o) => !o.disabled).map((o) => (o.textContent || "").trim()).filter(Boolean)
      : [];
    if (probeExpanded && optionTexts.length > 0) {
      let worst = null;
      const seenText = new Set();
      for (const optText of optionTexts) {
        if (seenText.has(optText)) continue;
        seenText.add(optText);
        valueEl.textContent = optText;
        const m = measureComboState(trigger, valueEl, arrow);
        if (m.truncated) {
          overflowOptions.push({ text: optText, overflowPx: m.overflowPx, scrollWidth: m.scrollWidth, clientWidth: m.clientWidth, ellipsized: m.ellipsized });
        }
        if (!worst || m.overflowPx > worst.overflowPx || (m.truncated && !worst.truncated)) {
          worst = { probed: true, probeValue: optText, ...m };
        }
      }
      valueEl.textContent = origText;
      if (worst) expanded = worst;
    }
    items.push({
      name: nameOf(outerBox),
      kind,
      selectId: comboRoot?.dataset?.selectId || select?.id || "",
      label: labelFor(outerBox, select || trigger),
      width: round(rect.width),
      height: round(rect.height),
      unitText: "",
      defaultValue: origText.trim(),
      default: def,
      expanded,
      optionCount: optionTexts.length,
      overflowOptions,
    });
  }

  // 3. Plain inputs (non-wrapped, non-grid)
  const inputSelector = 'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="color"]):not([type="file"]):not([type="range"]):not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="image"])';
  for (const input of root.querySelectorAll(inputSelector)) {
    if (wrapped(input) || seen.has(input) || !shown(input) || input.classList.contains("native-select-hidden") || input.closest(GRID_SELECTOR)) continue;
    seen.add(input);
    const rect = input.getBoundingClientRect();
    const origVal = input.value || "";
    const defOverflow = origVal ? Math.max(0, input.scrollWidth - input.clientWidth) : 0;
    const def = {
      overflowPx: round(defOverflow > 2 ? defOverflow : 0),
      scrollWidth: input.scrollWidth,
      clientWidth: input.clientWidth,
      ellipsized: false,
      truncated: defOverflow > 2,
      reasons: defOverflow > 2 ? [`input scrollWidth(${input.scrollWidth})>clientWidth(${input.clientWidth})`] : [],
    };
    let expanded = { probed: false, probeValue: null, truncated: false, overflowPx: 0, scrollWidth: input.scrollWidth, clientWidth: input.clientWidth, ellipsized: false, reasons: [] };
    const classes = [...input.classList];
    const isNumberInput = input.type === "number";
    const isTime = classes.includes("eo-ribbon-time-input");
    const isPopupNum = classes.includes("eo-ribbon-popup-input");
    const isDecimalText = input.getAttribute("inputmode") === "decimal" || input.id === "doc-paragraph-linevalue" || input.id === "slide-para-line-value";
    const isFixedShort = rect.width <= 140 && !classes.includes("dialog-text-input") && !classes.includes("cmd-input") && !classes.includes("cp-input") && !classes.includes("sb-formula-input") && !classes.includes("sb-name-box") && input.id !== "sheet-tc-other-char";
    if (probeExpanded && !input.disabled && !input.readOnly && (isNumberInput || isTime || isPopupNum || isDecimalText || isFixedShort)) {
      const cands = isNumberInput
        ? numericProbes(input)
        : [isTime ? "999.99" : isPopupNum ? "999.9pt" : isDecimalText ? "999.9pt" : (/\d/.test(origVal) ? "999.9" : null)].filter(Boolean);
      let worst = null;
      for (const probe of cands) {
        setInputSilent(input, probe);
        const ov = Math.max(0, input.scrollWidth - input.clientWidth);
        const m = {
          probed: true,
          probeValue: probe,
          overflowPx: round(ov > 2 ? ov : 0),
          scrollWidth: input.scrollWidth,
          clientWidth: input.clientWidth,
          ellipsized: false,
          truncated: ov > 2,
          reasons: ov > 2 ? [`expanded "${probe}" scrollWidth(${input.scrollWidth})>clientWidth(${input.clientWidth})`] : [],
        };
        if (!worst || m.overflowPx > worst.overflowPx || (m.truncated && !worst.truncated)) worst = m;
      }
      setInputSilent(input, origVal);
      if (worst) expanded = worst;
    }
    items.push({
      name: nameOf(input),
      kind: "input",
      label: labelFor(input, input),
      width: round(rect.width),
      height: round(rect.height),
      unitText: "",
      defaultValue: origVal,
      default: def,
      expanded,
      optionCount: 0,
      overflowOptions: [],
    });
  }

  return items;
}

const fmt = (n) => (Number.isInteger(n) ? String(n) : Number(n).toFixed(1));

/**
 * Documented items that cannot be resolved within the three PD-960 width tokens (`sm 88px`, `md 136px`,
 * `full 100%`) without widening a fixed dialog, breaking a toolbar strip, or stretching a box to an
 * overly wide 399-618px span (PD-991). The list may only shrink as QA decides on options (e.g. a
 * `--control-width-lg` token or dialog layout change).
 */
export const DOCUMENTED_UNRESOLVABLE_TRUNCATIONS = Object.freeze({
  "sheet-cfq-format-select": "already --control-width-full (221px); 460px dialog shares the row with a 125px label and 72px sample preview",
  "sheet-font-family-select": "570px dialog; --control-width-full would stretch to 411px (3.9x text) beside a 136px size combo",
  "export-format-select": "770px dialog; --control-width-full would stretch to 618px (5.7x text)",
  "sheet-shape-kind": "540px dialog; --control-width-full would stretch to 442px (4.0x text)",
  "doc-note-numbering": "fixed 315px absolute-layout dialog (PD-889); max space from x=148 is 149px and full overflows the dialog",
  "slide-fmt-dir": "560px dialog; --control-width-full would stretch to 399px (3.3x text)",
  "base-import-mode": "label-above layout; --control-width-full would stretch to 412px (3.6x text)",
  "board-shape-kind": "horizontal toolbar strip; --control-width-full (100%) is not valid in a toolbar",
});

/**
 * Analyzes collected truncation items for one dialog or surface scope.
 * Returns `{ rule, key, message }` entries.
 * - `default`: any visible box control truncated/ellipsized at its default value.
 * - `expanded`: any visible box control truncated/ellipsized at its expanded value.
 * Pass `allowUnresolvable: true` (as `dialog-layout.mjs` does) to exempt only the documented PD-991
 * items; audit runs omit it so raw counts stay visible.
 */
export function analyzeBoxTruncations(scopeId, items = [], options = {}) {
  const out = [];
  const checkExpanded = options.checkExpanded !== false;
  const allowSet = options.allowUnresolvable ? new Set(Object.keys(DOCUMENTED_UNRESOLVABLE_TRUNCATIONS)) : new Set();
  const allowDefault = options.allowDefault instanceof Set ? options.allowDefault : new Set(options.allowDefault ?? []);
  const allowExpanded = options.allowExpanded instanceof Set ? options.allowExpanded : new Set(options.allowExpanded ?? []);
  const tol = options.tolerance ?? TRUNCATION_TOLERANCE_PX;
  const push = (rule, item, message) => out.push({
    rule,
    key: `${scopeId} box-truncation-${rule} ${item.name}`,
    message: `#${scopeId} box-truncation-${rule} ${item.name}: ${message}`,
  });
  const isExempt = (item, key, extra) => allowSet.has(item.selectId) || extra.has(key) || extra.has(item.name) || (item.selectId && extra.has(item.selectId));

  for (const item of items) {
    const def = item.default;
    if (def && (def.truncated || def.overflowPx > tol)) {
      const key = `${scopeId} box-truncation-default ${item.name}`;
      if (!isExempt(item, key, allowDefault)) {
        const detail = def.reasons?.length ? def.reasons.join("; ") : `overflow ${fmt(def.overflowPx)}px`;
        push("default", item, `default "${item.defaultValue}" truncated in ${fmt(item.width)}px box (${detail})`);
      }
    }
    const exp = item.expanded;
    if (checkExpanded && exp && exp.probed && (exp.truncated || exp.overflowPx > tol)) {
      const key = `${scopeId} box-truncation-expanded ${item.name}`;
      if (!isExempt(item, key, allowExpanded)) {
        const detail = exp.reasons?.length ? exp.reasons.join("; ") : `overflow ${fmt(exp.overflowPx)}px`;
        push("expanded", item, `expanded "${exp.probeValue}" truncated in ${fmt(item.width)}px box (${detail})`);
      }
    }
  }
  return out;
}

/** Summarizes truncation audit rows across themes, modules and scopes. */
export function summarizeBoxTruncations(rows = []) {
  const defaultHits = [];
  const expandedHits = [];
  let totalControls = 0;
  let totalCombos = 0;
  let totalSteppers = 0;
  let totalInputs = 0;
  for (const row of rows) {
    for (const item of row.items ?? []) {
      totalControls += 1;
      if (item.kind === "custom-select" || item.kind === "sb-ls-group") totalCombos += 1;
      else if (item.kind === "input") totalInputs += 1;
      else totalSteppers += 1;
      const base = {
        theme: row.theme,
        module: row.module,
        screen: row.screen,
        scope: row.dialogId || "surface",
        name: item.name,
        selectId: item.selectId || "",
        kind: item.kind,
        label: item.label,
        width: item.width,
        unitText: item.unitText,
      };
      if (item.default?.truncated) {
        defaultHits.push({
          ...base,
          value: item.defaultValue,
          overflowPx: item.default.overflowPx,
          scrollWidth: item.default.scrollWidth,
          clientWidth: item.default.clientWidth,
          ellipsized: item.default.ellipsized,
          reasons: item.default.reasons,
        });
      }
      if (item.expanded?.probed && item.expanded?.truncated) {
        expandedHits.push({
          ...base,
          defaultValue: item.defaultValue,
          probeValue: item.expanded.probeValue,
          overflowPx: item.expanded.overflowPx,
          scrollWidth: item.expanded.scrollWidth,
          clientWidth: item.expanded.clientWidth,
          ellipsized: item.expanded.ellipsized,
          overflowOptionCount: item.overflowOptions?.length ?? 0,
          overflowOptions: item.overflowOptions ?? [],
          reasons: item.expanded.reasons,
        });
      }
    }
  }
  return {
    stepsMeasured: rows.length,
    totalControls,
    totalCombos,
    totalSteppers,
    totalInputs,
    defaultCount: defaultHits.length,
    expandedCount: expandedHits.length,
    defaultHits,
    expandedHits,
  };
}
