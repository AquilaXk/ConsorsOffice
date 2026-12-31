(function (host) {
  "use strict";

  // The conditional formatting submenu of the 서식 menu (PD-282): the cell highlight and top/bottom rules, which open a small
  // dialog that previews the rule on the sheet while its value or format changes, the data bar, color scale and icon set galleries,
  // which add a rule at once, and the new rule, clear rules and manage rules items. The presets and the rule builders are in
  // sheet-cf-presets.js, the preview of a rule in sheet-cf-preview.js; the rules are stored by sheet-rules.js and the dialog to
  // edit them is in sheet-rules-ui.js. A menu action is one undo step; a dialog that is cancelled leaves nothing behind.

  const PREVIEW_DELAY_MS = 120;
  const LEAVE_DELAY_MS = 48;
  // A gallery panel starts 4px above its row (`.md-sub-panel` `top`) and keeps 8px from the window's edges.
  const PANEL_TOP = -4;
  const PANEL_MARGIN = 8;
  const PERIOD_LABELS = [
    ["yesterday", "어제"],
    ["today", "오늘"],
    ["tomorrow", "내일"],
    ["last7Days", "지난 7일"],
    ["lastWeek", "지난주"],
    ["thisWeek", "이번 주"],
    ["nextWeek", "다음 주"],
    ["lastMonth", "지난달"],
    ["thisMonth", "이번 달"],
    ["nextMonth", "다음 달"],
  ];
  // The inputs of the dialog by field name of a rule kind.
  const FIELD_IDS = { a: "sheet-cfq-a", b: "sheet-cfq-b", text: "sheet-cfq-text", n: "sheet-cfq-n", period: "sheet-cfq-period-select", unique: "sheet-cfq-dup-select" };
  // `기타 규칙…` of each submenu opens the rule manager on a new rule of its first kind.
  const MORE_KINDS = {
    highlight: (range, P) => ({ r: range, t: "cellIs", op: "greaterThan", a: "", b: "", stop: false, bg: P.FORMATS[0].bg, fg: P.FORMATS[0].fg, fl: 0 }),
    top: (range, P) => P.quickRule("top", { n: "10" }, P.FORMATS[0], range).rule,
    bar: (range, P) => P.barRule(range, P.BARS[0]),
    scale: (range, P) => P.scaleRule(range, P.SCALES[0]),
    icons: (range, P) => P.iconRule(range, P.ICON_GROUPS[1].sets[0]),
  };

  function createSheetCfQuickUi(deps) {
    const { document, kit, rules, sheetDataStore, getActiveSheetName, getRange, selectionBoxes, selectionText, tableBox, pivotBox, syncClearMenu, commitRules, beginStep, finishStep, beginPreview, isBlocked, openManager, onHelp } = deps;
    const P = host.__CONSORSOFFICE_SHEET_CF_PRESETS__;
    const PV = host.__CONSORSOFFICE_SHEET_CF_PREVIEW__;
    const { $, val, setVal, setSelect, openDialog, closeDialog, fillOptions } = kit;
    const iconMask = (shape) => rules.iconMask(shape);
    const paint = (el, rule) => PV.paint(el, rule, rules.ICON_SETS, iconMask);
    const REFEDIT_FIELDS = ["sheet-cfq-a", "sheet-cfq-b", "sheet-cfq-text"];

    // Formats a cell reference (e.g. "B2") as an absolute spreadsheet formula reference ("=$B$2").
    function absoluteCellPart(ref) {
      const m = /^([A-Za-z]+)(\d+)$/.exec(String(ref ?? "").trim());
      return m ? `$${m[1].toUpperCase()}$${m[2]}` : "";
    }

    function absoluteCellFormula(ref) {
      const part = absoluteCellPart(ref);
      return part ? `=${part}` : "";
    }

    function absoluteRangeFormula(startRef, endRef) {
      const a = rules.parseCell ? rules.parseCell(startRef) : null;
      const b = rules.parseCell ? rules.parseCell(endRef) : null;
      if (a && b) {
        const r0 = Math.min(a.row, b.row);
        const c0 = Math.min(a.col, b.col);
        const r1 = Math.max(a.row, b.row);
        const c1 = Math.max(a.col, b.col);
        const topLeft = absoluteCellPart(rules.refOf(r0, c0));
        if (r0 === r1 && c0 === c1) return topLeft ? `=${topLeft}` : "";
        const botRight = absoluteCellPart(rules.refOf(r1, c1));
        return topLeft && botRight ? `=${topLeft}:${botRight}` : "";
      }
      const p1 = absoluteCellPart(startRef);
      const p2 = absoluteCellPart(endRef);
      if (!p1) return "";
      return !p2 || p1 === p2 ? `=${p1}` : `=${p1}:${p2}`;
    }

    function activeCellFormula() {
      const r = getRange();
      return absoluteCellFormula(rules.refOf(r.r1 - 1, r.c1 - 1));
    }

    // The text of the active cell, which fills the value of a comparison dialog (a formula's own text is not a value).
    function activeCellText() {
      const r = getRange();
      const entry = sheetDataStore[getActiveSheetName()]?.[rules.refOf(r.r1 - 1, r.c1 - 1)];
      return entry && !entry.formula ? String(entry.value ?? "") : "";
    }

    // ---- the quick dialog -----------------------------------------------------------------------------------------------

    const dialog = { ready: false, session: null, kind: "", refedit: null, helpActive: false, switchingModal: false };

    function formatById(id) {
      return P.FORMATS.find((f) => f.id === id) || P.CUSTOM_FORMAT;
    }

    function readValues() {
      const values = {};
      for (const [field, id] of Object.entries(FIELD_IDS)) values[field] = val(id);
      return values;
    }

    function syncClearButton(inputId) {
      const input = $(inputId);
      const root = $("sheet-cfq-dialog");
      if (!input || !root) return;
      const nonEmpty = String(input.value ?? "") !== "";
      const clearBtn = root.querySelector(`[data-cfq-clear="${inputId}"]`);
      if (clearBtn) clearBtn.hidden = !nonEmpty;
      const fieldWrap = input.closest?.(".sheet-cfq-input-field") || input.parentElement;
      if (fieldWrap?.classList?.contains?.("sheet-cfq-input-field")) {
        if (nonEmpty) fieldWrap.classList.add("has-value");
        else fieldWrap.classList.remove("has-value");
      }
    }

    function syncAllClearButtons() {
      for (const id of REFEDIT_FIELDS) syncClearButton(id);
    }

    function syncEscapeGuard() {
      const root = $("sheet-cfq-dialog");
      if (!root) return;
      if (dialog.refedit || dialog.helpActive) root.setAttribute("data-dialog-escape-guard", "true");
      else root.removeAttribute("data-dialog-escape-guard");
    }

    function setHelpMode(active) {
      const root = $("sheet-cfq-dialog");
      const btn = $("btn-sheet-cfq-help");
      dialog.helpActive = Boolean(active);
      if (root) {
        if (dialog.helpActive) root.dataset.cfqHelpActive = "true";
        else delete root.dataset.cfqHelpActive;
      }
      if (btn) btn.setAttribute("aria-pressed", dialog.helpActive ? "true" : "false");
      syncEscapeGuard();
    }

    function setDialogModalMode(modal) {
      const root = $("sheet-cfq-dialog");
      if (!root || !root.open) return;
      if (modal && typeof root.showModal !== "function") return;
      if (!modal && typeof root.show !== "function") return;
      dialog.switchingModal = true;
      try {
        root.close();
        if (modal) root.showModal();
        else root.show();
      } catch {
        if (!root.open) openDialog("sheet-cfq-dialog");
      } finally {
        dialog.switchingModal = false;
      }
    }

    function exitRefEdit(restorePrevious = false, options = {}) {
      const { restoreModal = true } = options;
      const active = dialog.refedit;
      if (!active) return;
      dialog.refedit = null;
      const root = $("sheet-cfq-dialog");
      if (active.onMouseDown) active.clickTarget?.removeEventListener?.("mousedown", active.onMouseDown, true);
      if (active.onMouseOver) active.clickTarget?.removeEventListener?.("mouseover", active.onMouseOver, true);
      if (active.onMouseUp) document.removeEventListener?.("mouseup", active.onMouseUp, true);
      if (active.onCellClick) active.clickTarget?.removeEventListener?.("click", active.onCellClick, true);
      if (root) delete root.dataset.cfqRefedit;
      if (restoreModal) setDialogModalMode(true);
      const btn = root?.querySelector(`[data-cfq-refedit="${active.inputId}"]`);
      if (btn) {
        btn.setAttribute("aria-pressed", "false");
        btn.setAttribute("aria-label", "셀 범위 선택");
        btn.title = "셀 범위 선택";
        host.__CONSORSOFFICE_ICONS__?.setIcon?.(document, btn, "sheet-refedit");
      }
      if (restorePrevious) {
        setVal(active.inputId, active.previousValue);
        syncClearButton(active.inputId);
        dialog.session?.refresh(true);
      }
      syncEscapeGuard();
      if (restoreModal) $(active.inputId)?.focus?.();
    }

    function toggleRefEdit(inputId) {
      const root = $("sheet-cfq-dialog");
      if (!root) return;
      if (dialog.refedit) {
        const same = dialog.refedit.inputId === inputId;
        if (same) {
          const input = $(inputId);
          if (input && String(input.value ?? "").trim() === "") {
            const ref = activeCellFormula();
            if (ref) {
              setVal(inputId, ref);
              syncClearButton(inputId);
              dialog.session?.refresh(true);
            }
          }
          exitRefEdit(false);
          return;
        }
        exitRefEdit(false);
      }
      setHelpMode(false);
      const previousValue = val(inputId);
      const clickTarget = $("pane-sheet") || document;
      let dragStart = null;
      let dragEnd = null;
      const applyPickedRef = (ref, finish) => {
        if (!ref) return;
        setVal(inputId, ref);
        syncClearButton(inputId);
        dialog.session?.refresh(true);
        if (finish) exitRefEdit(false);
      };
      const cellRefOf = (target) => {
        const td = target?.closest?.("td[data-cell]");
        if (!td || !td.closest?.("#pane-sheet")) return "";
        return String(td.dataset?.cell || td.getAttribute?.("data-cell") || "").trim();
      };
      const onMouseDown = (ev) => {
        if (ev.button) return;
        const cell = cellRefOf(ev.target);
        if (!cell) return;
        ev.preventDefault?.();
        ev.stopPropagation?.();
        ev.stopImmediatePropagation?.();
        dragStart = cell;
        dragEnd = cell;
        applyPickedRef(absoluteCellFormula(cell), false);
      };
      const onMouseOver = (ev) => {
        if (!dragStart) return;
        const cell = cellRefOf(ev.target);
        if (!cell || cell === dragEnd) return;
        dragEnd = cell;
        applyPickedRef(absoluteRangeFormula(dragStart, dragEnd), false);
      };
      const onMouseUp = (ev) => {
        if (!dragStart) return;
        const cell = cellRefOf(ev.target) || dragEnd || dragStart;
        const ref = absoluteRangeFormula(dragStart, cell);
        dragStart = null;
        dragEnd = null;
        ev.preventDefault?.();
        ev.stopPropagation?.();
        // Swallow the synthetic click that browsers fire right after mouseup so grid handlers stay untouched.
        const swallowClick = (clickEv) => {
          clickEv.preventDefault?.();
          clickEv.stopPropagation?.();
          clickEv.stopImmediatePropagation?.();
        };
        clickTarget?.addEventListener?.("click", swallowClick, { capture: true, once: true });
        if (typeof host.setTimeout === "function") host.setTimeout(() => clickTarget?.removeEventListener?.("click", swallowClick, true), 0);
        applyPickedRef(ref, true);
      };
      // Fallback for synthetic DOM or keyboard click events dispatched without a preceding mousedown.
      const onCellClick = (ev) => {
        if (dragStart) return;
        const cell = cellRefOf(ev.target);
        if (!cell) return;
        const ref = absoluteCellFormula(cell);
        if (!ref) return;
        ev.preventDefault?.();
        ev.stopPropagation?.();
        ev.stopImmediatePropagation?.();
        applyPickedRef(ref, true);
      };
      dialog.refedit = { inputId, previousValue, onMouseDown, onMouseOver, onMouseUp, onCellClick, clickTarget };
      root.dataset.cfqRefedit = inputId;
      syncEscapeGuard();
      setDialogModalMode(false);
      const btn = root.querySelector(`[data-cfq-refedit="${inputId}"]`);
      if (btn) {
        btn.setAttribute("aria-pressed", "true");
        btn.setAttribute("aria-label", "대화상자 펼치기");
        btn.title = "대화상자 펼치기";
        host.__CONSORSOFFICE_ICONS__?.setIcon?.(document, btn, "sheet-refedit-expand");
      }
      clickTarget?.addEventListener?.("mousedown", onMouseDown, true);
      clickTarget?.addEventListener?.("mouseover", onMouseOver, true);
      document.addEventListener?.("mouseup", onMouseUp, true);
      clickTarget?.addEventListener?.("click", onCellClick, true);
      $(inputId)?.focus?.();
    }

    // Shows the inputs of the kind and fills them.
    function arrange(kind) {
      const spec = P.QUICK[kind];
      dialog.kind = kind;
      exitRefEdit(false);
      setHelpMode(false);
      const root = $("sheet-cfq-dialog");
      if (root) root.dataset.cfqKind = kind;
      $("sheet-cfq-title").textContent = spec.title;
      const shown = spec.fields[0] ?? "none";
      const condRow = root?.querySelector(".sheet-cfq-cond-row");
      if (condRow) condRow.hidden = shown === "none";
      for (const row of Array.from(document.querySelectorAll("#sheet-cfq-dialog [data-cfq-row]"))) row.hidden = row.dataset.cfqRow !== shown;
      const leadTarget = FIELD_IDS[spec.fields[0]] || "sheet-cfq-format-select";
      for (const lead of Array.from(document.querySelectorAll("#sheet-cfq-dialog [data-cfq-lead]"))) {
        lead.textContent = spec.lead;
        lead.setAttribute?.("for", leadTarget);
      }
      const hasB = spec.fields.includes("b");
      $("sheet-cfq-and").hidden = !hasB;
      $("sheet-cfq-b").hidden = !hasB;
      const bWrap = $("sheet-cfq-b-wrap");
      if (bWrap) bWrap.hidden = !hasB;
      if (spec.unit) {
        $("sheet-cfq-unit").textContent = spec.unit;
        const nInput = $("sheet-cfq-n");
        if (nInput) nInput.max = spec.unit === "%" ? "100" : "1000";
      }
      // PD-1067: the date dialog opens on "어제", the first option as shown in the reference capture.
      const values = { a: "", b: "", text: "", n: P.QUICK_DEFAULTS.n, period: "yesterday", unique: "dup" };
      // Quick analysis entries (빠른 분석) preset 발생 날짜 and 중복/고유 before opening the same dialog.
      const ds = document.documentElement?.dataset;
      const presetPeriod = ds?.eoCfPeriod;
      const presetUnique = ds?.eoCfUnique;
      if (ds) {
        delete ds.eoCfPeriod;
        delete ds.eoCfUnique;
      }
      if (presetPeriod && PERIOD_LABELS.some(([value]) => value === presetPeriod)) values.period = presetPeriod;
      if (presetUnique === "unique" || presetUnique === "dup") values.unique = presetUnique;
      const cell = activeCellText();
      if (spec.fields[0] === "a" && spec.fields.length === 1 && cell !== "" && Number.isFinite(Number(cell))) values.a = cell;
      if (kind === "text") values.text = cell;
      for (const [field, id] of Object.entries(FIELD_IDS)) setVal(id, values[field]);
      syncAllClearButtons();
    }

    // The dialog's controls are filled once, when the page starts.
    function bindDialog() {
      if (dialog.ready) return;
      dialog.ready = true;
      fillOptions("sheet-cfq-period-select", PERIOD_LABELS);
      fillOptions("sheet-cfq-dup-select", [["dup", "중복"], ["unique", "고유"]]);
      // PD-1001: keep format dropdown options on plain neutral combo styling (no per-preset fill/text/border styling).
      fillOptions("sheet-cfq-format-select", [...P.FORMATS, P.CUSTOM_FORMAT].map((f) => [f.id, f.label]));
      const root = $("sheet-cfq-dialog");
      host.__CONSORSOFFICE_ICONS__?.applyIcons?.(document, root);
      for (const id of Object.values(FIELD_IDS)) {
        $(id)?.addEventListener("input", () => {
          syncClearButton(id);
          dialog.session?.refresh(false);
        });
        $(id)?.addEventListener("change", () => {
          syncClearButton(id);
          dialog.session?.refresh(true);
        });
        $(id)?.addEventListener("keydown", (ev) => {
          if (ev.key === "Enter") {
            if (dialog.refedit) {
              ev.preventDefault?.();
              exitRefEdit(false);
            } else if (!$("btn-sheet-cfq-ok").disabled) {
              $("btn-sheet-cfq-ok").click();
            }
          }
        });
      }
      for (const clearBtn of Array.from(root?.querySelectorAll("[data-cfq-clear]") ?? [])) {
        clearBtn.addEventListener("click", () => {
          const targetId = clearBtn.dataset?.cfqClear || clearBtn.getAttribute?.("data-cfq-clear");
          if (!targetId) return;
          setVal(targetId, "");
          syncClearButton(targetId);
          dialog.session?.refresh(true);
          $(targetId)?.focus?.();
        });
      }
      for (const refBtn of Array.from(root?.querySelectorAll("[data-cfq-refedit]") ?? [])) {
        refBtn.addEventListener("click", () => {
          const targetId = refBtn.dataset?.cfqRefedit || refBtn.getAttribute?.("data-cfq-refedit");
          if (targetId) toggleRefEdit(targetId);
        });
      }
      $("btn-sheet-cfq-help")?.addEventListener("click", () => {
        const next = !dialog.helpActive;
        setHelpMode(next);
        if (next) onHelp?.(dialog.kind);
      });
      const handleEscape = (ev) => {
        if (ev.key !== "Escape" || ev.defaultPrevented || !dialog.session) return;
        if (root?.querySelector?.(".custom-select.open")) return;
        if (dialog.refedit) {
          ev.preventDefault?.();
          ev.stopPropagation?.();
          ev.stopImmediatePropagation?.();
          exitRefEdit(true);
        } else if (dialog.helpActive) {
          ev.preventDefault?.();
          ev.stopPropagation?.();
          ev.stopImmediatePropagation?.();
          setHelpMode(false);
        }
      };
      document.addEventListener?.("keydown", handleEscape, true);
      root?.addEventListener("keydown", handleEscape, true);
      root?.addEventListener("cancel", (ev) => {
        if (!dialog.session) return;
        if (root?.querySelector?.(".custom-select.open")) return;
        if (dialog.refedit) {
          ev.preventDefault?.();
          exitRefEdit(true);
        } else if (dialog.helpActive) {
          ev.preventDefault?.();
          setHelpMode(false);
        }
      });
      $("sheet-cfq-format-select")?.addEventListener("change", () => dialog.session?.refresh(true));
      $("btn-sheet-cfq-ok")?.addEventListener("click", () => dialog.session?.accept());
      for (const closer of Array.from(root?.querySelectorAll("[data-dialog-close]") ?? [])) closer.addEventListener("click", () => dialog.session?.cancel());
      root?.addEventListener("close", () => {
        if (dialog.switchingModal || root.open) return;
        dialog.session?.cancel();
      });
    }

    // Opens the dialog of a menu item. The rule shows on the sheet while the inputs are valid; accepting makes the one undo step,
    // anything else that closes the dialog puts the rules back.
    async function openQuick(kind) {
      if (!P.QUICK[kind] || dialog.session || (await isBlocked())) return;
      const step = await beginStep();
      if (!step) return;
      const range = selectionText();
      let shown = "";
      let timer = null;

      const revert = () => {
        if (shown === "") return;
        shown = "";
        rules.set(step.sheet, step.before);
      };
      const syncOkButton = () => {
        const format = formatById(val("sheet-cfq-format-select"));
        const { error } = P.quickRule(kind, readValues(), format, range);
        $("btn-sheet-cfq-ok").disabled = Boolean(error);
      };
      // Puts the rule of the inputs on the sheet, or the sheet as it was while the inputs say nothing.
      function show() {
        timer = null;
        const format = formatById(val("sheet-cfq-format-select"));
        const { rule, error } = P.quickRule(kind, readValues(), format, range);
        $("btn-sheet-cfq-ok").disabled = Boolean(error);
        if (error || format.id === P.CUSTOM_FORMAT.id) return revert();
        const key = JSON.stringify(rule);
        if (key === shown) return;
        shown = key;
        rules.set(step.sheet, { cf: [rule, ...step.before.cf], dv: step.before.dv });
      }
      function end() {
        if (timer !== null) host.clearTimeout?.(timer);
        timer = null;
        exitRefEdit(false, { restoreModal: false });
        setHelpMode(false);
        dialog.session = null;
        closeDialog("sheet-cfq-dialog");
      }
      dialog.session = {
        refresh(now) {
          if (timer !== null) host.clearTimeout?.(timer);
          syncOkButton();
          if (now || typeof host.setTimeout !== "function") show();
          else timer = host.setTimeout(show, PREVIEW_DELAY_MS);
        },
        cancel() {
          if (!dialog.session) return;
          revert();
          end();
        },
        async accept() {
          if (!dialog.session) return;
          if (timer !== null) show();
          const format = formatById(val("sheet-cfq-format-select"));
          const { rule } = P.quickRule(kind, readValues(), format, range);
          if (!rule) return;
          if (format.id === P.CUSTOM_FORMAT.id) {
            revert();
            end();
            openManager(rule);
            return;
          }
          const next = { cf: [rule, ...step.before.cf], dv: step.before.dv };
          end();
          await finishStep(step, next);
        },
      };
      bindDialog();
      arrange(kind);
      setSelect("sheet-cfq-format-select", P.FORMATS[0].id);
      openDialog("sheet-cfq-dialog");
      show();
      const firstField = P.QUICK[kind]?.fields?.[0];
      const firstId = firstField ? FIELD_IDS[firstField] : "";
      if (firstId) {
        const firstEl = $(firstId);
        const focusTarget = firstEl && String(firstEl.tagName || "").toUpperCase() === "SELECT"
          ? $("sheet-cfq-dialog")?.querySelector?.(`.custom-select[data-select-id="${firstId}"] .custom-select-trigger`) || firstEl
          : firstEl;
        focusTarget?.focus?.();
      }
    }

    // ---- galleries ------------------------------------------------------------------------------------------------------

    function element(tag, className, text) {
      const el = document.createElement(tag);
      el.className = className;
      if (text !== undefined) el.textContent = text;
      return el;
    }

    // A tile is a menu item: its preview, and its name for the tooltip and for readers (the label is hidden on screen).
    function tile(action, label, rule) {
      const item = element("button", "md-item cfg-tile");
      item.type = "button";
      item.setAttribute("role", "menuitem");
      item.setAttribute("tabindex", "-1");
      item.title = label;
      item.dataset.sheetCf = action;
      const preview = element("span", "cfp");
      paint(preview, rule);
      item.appendChild(preview);
      item.appendChild(element("span", "md-label cfg-label", label));
      return item;
    }

    // A titled grid of tiles placed before the separator and `기타 규칙…` item the panel starts with.
    function group(panel, title) {
      const tail = panel.querySelector(".md-sep");
      if (title) {
        const heading = element("div", "cfg-title", title);
        heading.setAttribute("role", "presentation");
        panel.insertBefore(heading, tail);
      }
      const grid = element("div", "cfg-grid");
      grid.setAttribute("role", "presentation");
      panel.insertBefore(grid, tail);
      return grid;
    }

    function buildGalleries() {
      const range = "A1";
      const bars = $("sheet-cf-gallery-bar");
      const scales = $("sheet-cf-gallery-scale");
      const icons = $("sheet-cf-gallery-icons");
      if (!bars || !scales || !icons || bars.querySelector(".cfg-grid")) return;
      for (const kind of P.BAR_GROUPS) {
        const grid = group(bars, kind.label);
        for (const bar of P.BARS.filter((b) => b.group === kind.id)) grid.appendChild(tile("bar-" + bar.id, bar.label, { ...P.barRule(range, bar), neg: "" }));
      }
      const scaleGrid = group(scales);
      for (const preset of P.SCALES) scaleGrid.appendChild(tile("scale-" + preset.id, preset.label, P.scaleRule(range, preset)));
      for (const kind of P.ICON_GROUPS) {
        const grid = group(icons, kind.label);
        for (const set of kind.sets) grid.appendChild(tile("icons-" + set.toLowerCase(), rules.ICON_SET_LABELS[set], P.iconRule(range, set)));
      }
    }

    // A gallery that would end below the window moves up as far as it must (never above the top edge); one taller than the
    // window scrolls (the panel's own `max-height`).
    function fitPanel(panel) {
      panel.style.removeProperty("top");
      const rect = panel.getBoundingClientRect();
      const room = host.innerHeight - PANEL_MARGIN;
      if (!(rect.height > 0) || !(rect.bottom > room)) return;
      const lift = Math.min(rect.bottom - room, Math.max(0, rect.top - PANEL_MARGIN));
      panel.style.setProperty("top", `${PANEL_TOP - lift}px`);
    }

    // ---- commands -------------------------------------------------------------------------------------------------------

    const add = (rule) => commitRules((next) => void next.cf.unshift(rule));

    function galleryRule(action, range) {
      const at = String(action || "").indexOf("-");
      if (at < 0) return null;
      const head = action.slice(0, at);
      const rest = action.slice(at + 1);
      if (head === "bar") {
        const preset = P.BARS.find((b) => b.id === rest);
        return preset ? P.barRule(range, preset) : null;
      }
      if (head === "scale") {
        const preset = P.SCALES.find((s) => s.id === rest);
        return preset ? P.scaleRule(range, preset) : null;
      }
      if (head === "icons") {
        const name = rules.ICON_SET_NAMES.find((n) => n.toLowerCase() === rest);
        return name ? P.iconRule(range, name) : null;
      }
      return null;
    }

    // Live preview for gallery tiles while hovered or keyboard-focused (PD-351): creates 0 undo steps until clicked.
    let hover = null;

    function clearLeaveTimer() {
      if (hover?.leaveTimer != null) {
        host.clearTimeout?.(hover.leaveTimer);
        hover.leaveTimer = null;
      }
    }

    function revertHover() {
      clearLeaveTimer();
      if (!hover) return;
      const { step, version } = hover;
      hover = null;
      if (version === undefined || rules.version() === version) rules.set(step.sheet, step.before);
    }

    function previewTile(tile) {
      clearLeaveTimer();
      if (host.__CONSORSOFFICE_OFFICE_OPTIONS__?.sheetLivePreview?.() === false) {
        revertHover();
        return;
      }
      if (dialog.session || tile.getAttribute("aria-disabled") === "true") return;
      const action = tile.dataset.sheetCf || "";
      const sheet = getActiveSheetName();
      if (hover && (hover.step.sheet !== sheet || (hover.version !== undefined && hover.version !== rules.version()))) revertHover();
      const range = hover ? hover.range : selectionText();
      const rule = galleryRule(action, range);
      if (!rule) return revertHover();
      if (!hover) {
        const step = beginPreview?.();
        if (!step) return;
        hover = { step, range, action: "", tile: null, next: null, leaveTimer: null, version: undefined };
      }
      hover.tile = tile;
      if (hover.action === action) return;
      hover.action = action;
      hover.next = { cf: [rule, ...hover.step.before.cf], dv: hover.step.before.dv };
      rules.set(hover.step.sheet, hover.next);
      hover.version = rules.version();
    }

    function takeHover(action) {
      clearLeaveTimer();
      if (hover && hover.action === action && hover.step.sheet === getActiveSheetName() && hover.next && hover.version === rules.version()) {
        const { step, next } = hover;
        hover = null;
        return { step, next };
      }
      revertHover();
      return null;
    }

    function clearBoxes(cuts) {
      if (!cuts || cuts.length === 0) return false;
      return commitRules((next) => {
        const kept = P.clearRange(next.cf, cuts, rules.parseRanges, rules.formatRanges);
        if (kept.length === next.cf.length && JSON.stringify(kept) === JSON.stringify(next.cf)) return false;
        next.cf = kept;
        return true;
      });
    }

    function clearSelection() {
      return clearBoxes(selectionBoxes());
    }

    function clearTable() {
      const box = tableBox?.();
      return box ? clearBoxes([box]) : false;
    }

    function clearPivot() {
      const box = pivotBox?.();
      return box ? clearBoxes([box]) : false;
    }

    function clearSheet() {
      return commitRules((next) => {
        if (next.cf.length === 0) return false;
        next.cf = [];
        return true;
      });
    }

    // A sheet switch cancels a quick dialog that is previewing rules on the sheet it was opened for.
    function onSheetSwitch() {
      dialog.session?.cancel();
      revertHover();
    }

    // Runs the menu item `action` (`data-sheet-cf`).
    async function run(action) {
      revertHover();
      const range = selectionText();
      const rule = galleryRule(action, range);
      if (rule) return void (await add(rule));
      const at = action.indexOf("-");
      const head = at < 0 ? action : action.slice(0, at);
      const rest = at < 0 ? "" : action.slice(at + 1);
      if (head === "quick") return openQuick(rest);
      if (head === "more") return openManager(MORE_KINDS[rest](range, P), "new");
      if (action === "new") return openManager(null, "new");
      if (action === "manage") return openManager(null, "manage");
      if (action === "clear-selection") return void (await clearSelection());
      if (action === "clear-sheet") return void (await clearSheet());
      if (action === "clear-table") return void (await clearTable());
      if (action === "clear-pivot") return void (await clearPivot());
    }

    // Menu items carry `data-sheet-cf="<action>"`.
    function bind() {
      buildGalleries();
      const formatMenu = document.querySelector?.('.menu-item[data-menu="format"]');
      if (formatMenu && syncClearMenu) {
        for (const evName of ["mouseenter", "focusin", "click"]) formatMenu.addEventListener(evName, () => syncClearMenu());
      }
      for (const panel of Array.from(document.querySelectorAll(".cfg-panel"))) {
        for (const event of ["mouseenter", "focusin"]) panel.parentElement.addEventListener(event, () => fitPanel(panel));
        panel.addEventListener("mouseleave", () => revertHover());
      }
      for (const tile of Array.from(document.querySelectorAll(".cfg-tile"))) {
        tile.addEventListener("mouseenter", () => previewTile(tile));
        tile.addEventListener("focusin", () => previewTile(tile));
        tile.addEventListener("mouseleave", (ev) => {
          if (tile.dataset.eoActivating === "1") return;
          const to = ev?.relatedTarget;
          if (to?.closest?.(".cfg-tile")) return;
          const panel = tile.closest?.(".cfg-panel");
          if (panel?.contains?.(to) && typeof host.setTimeout === "function") {
            clearLeaveTimer();
            if (hover) hover.leaveTimer = host.setTimeout(() => revertHover(), LEAVE_DELAY_MS);
          } else {
            revertHover();
          }
        });
        tile.addEventListener("focusout", (ev) => {
          if (tile.dataset.eoActivating === "1" || ev?.relatedTarget?.closest?.(".cfg-tile")) return;
          revertHover();
        });
      }
      if (formatMenu) {
        for (const item of Array.from(formatMenu.querySelectorAll("[data-sheet-cf]:not(.cfg-tile), .md-item:not(.cfg-tile), .md-sub"))) {
          item.addEventListener("mouseenter", () => revertHover());
          item.addEventListener("focusin", (ev) => {
            if (!ev?.target?.closest?.(".cfg-tile")) revertHover();
          });
        }
      }
      host.__CONSORSOFFICE_ON_MENUS_CLOSED__?.(document, () => {
        if (hover?.tile?.dataset.eoActivating !== "1") revertHover();
      });
      for (const el of Array.from(document.querySelectorAll("[data-sheet-cf]"))) {
        el.addEventListener("click", (ev) => {
          ev.stopPropagation?.();
          const disabled = el.getAttribute("aria-disabled") === "true";
          const accepted = !disabled && el.classList.contains("cfg-tile") ? takeHover(el.dataset.sheetCf) : null;
          host.__CONSORSOFFICE_CLOSE_MENUS__?.(document);
          if (disabled) return;
          if (accepted) void finishStep(accepted.step, accepted.next).catch(() => {});
          else void run(el.dataset.sheetCf).catch(() => {});
        });
      }
    }

    return { bind, run, onSheetSwitch };
  }

  host.__CONSORSOFFICE_CREATE_SHEET_CF_QUICK_UI__ = createSheetCfQuickUi;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
