(function (host) {
  "use strict";

  // General cell right-click context menu and cell insert/delete shift dialog (PD-356).
  // Link/note-only cells retain `#sheet-header-menu` for compatibility with link/note invariants,
  // while ordinary cells open `#sheet-cell-menu` matching `.context-menu` tokens.
  const MENU_MARGIN = 2;

  function createContextMenu(deps) {
    const {
      document,
      kit,
      grid,
      sheetDataStore,
      getActiveSheetName,
      getRange,
      getRanges,
      getSelection,
      selectRange,
      clearExtras,
      commitIfEditing,
      focusAnchor,
      snapshotDomSheetCells,
      applyCellEdits,
      runStructureAct,
      editAxis,
      runClipboardCommand,
      openPasteSpecial,
      openFormatDialog,
      clearSelectionContents,
      filter,
      quickSort,
      pickList,
      say,
    } = deps;
    const multiApi = host.__CONSORSOFFICE_SHEET_MULTI_RANGE__;
    const { $, openDialog, closeDialog, note } = kit;
    const menuEl = () => $("sheet-cell-menu");
    let shiftMode = "insert";
    let shiftBound = false;

    const isMacPlatform = () => /Mac|iPhone|iPad|iPod/i.test(String(host.navigator?.platform || host.navigator?.userAgent || ""));

    const COPILOT_RECIPES = Object.freeze([
      { ctx: "copilot-formula", command: "sheet_formula", label: "수식 생성", prompt: "선택한 범위에 맞는 수식을 생성해 줘" },
      { ctx: "copilot-unmerge-fill", command: "sheet_unmerge_fill", label: "병합셀 채우기", prompt: "선택한 범위의 병합된 셀을 해제하고 위 값으로 채워 줘" },
      { ctx: "copilot-normalize", command: "sheet_normalize", label: "열 정리", prompt: "선택한 열의 날짜·숫자·공백 형식을 정리해 줘" },
      { ctx: "copilot-explain-error", command: "sheet_explain_error", label: "오류 설명", prompt: "선택한 범위의 수식 오류 원인과 해결 방법을 설명해 줘" },
    ]);

    function formatRangeA1(rg) {
      if (!rg || !Number.isInteger(rg.r1) || !Number.isInteger(rg.c1)) return "A1";
      const start = grid.refOf(rg.r1, rg.c1);
      const end = grid.refOf(rg.r2 ?? rg.r1, rg.c2 ?? rg.c1);
      return start === end ? start : `${start}:${end}`;
    }

    function dispatchCopilotContextAction(spec) {
      const detail = {
        module: "SHEET",
        sheet: getActiveSheetName(),
        range: formatRangeA1(getRange()),
        ...spec,
        handled: false,
      };
      deps.onCopilotAction?.(detail);
      const ev = typeof host.CustomEvent === "function"
        ? new host.CustomEvent("consorsoffice:copilot-context-action", { bubbles: true, cancelable: true, detail })
        : { type: "consorsoffice:copilot-context-action", detail, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
      document.dispatchEvent?.(ev);
      if (detail.action === "copilot-inline" && !ev.defaultPrevented && !detail.handled && typeof host.__CONSORSOFFICE_COPILOT_UI__?.openInlineEdit === "function") {
        host.__CONSORSOFFICE_COPILOT_UI__.openInlineEdit({ target: { selection: { range: detail.range } } });
      }
    }

    function ensureCopilotMenuItems(el) {
      if (!el || el.querySelector?.('[data-sheet-ctx="copilot-inline"]')) return;
      const sep = document.createElement("div");
      sep.className = "md-sep";
      sep.setAttribute("role", "separator");

      const inlineItem = document.createElement("div");
      inlineItem.className = "md-item";
      inlineItem.dataset.sheetCtx = "copilot-inline";
      inlineItem.setAttribute("role", "menuitem");
      inlineItem.setAttribute("tabindex", "-1");
      inlineItem.tabIndex = -1;
      const iconEl = document.createElement("span");
      iconEl.className = "md-icon";
      iconEl.dataset.icon = "message-square";
      iconEl.setAttribute("aria-hidden", "true");
      const labelEl = document.createElement("span");
      labelEl.className = "md-label";
      labelEl.textContent = "코파일럿 편집…";
      const scEl = document.createElement("span");
      scEl.className = "md-shortcut";
      scEl.textContent = isMacPlatform() ? "⌥⌘K" : "Ctrl+Alt+K";
      inlineItem.appendChild(iconEl);
      inlineItem.appendChild(labelEl);
      inlineItem.appendChild(scEl);

      const sub = document.createElement("div");
      sub.className = "md-sub";
      sub.setAttribute("role", "menuitem");
      sub.setAttribute("aria-haspopup", "menu");
      sub.setAttribute("tabindex", "-1");
      sub.tabIndex = -1;
      const subIcon = document.createElement("span");
      subIcon.className = "md-icon";
      subIcon.dataset.icon = "message-square";
      subIcon.setAttribute("aria-hidden", "true");
      const subLabel = document.createElement("span");
      subLabel.className = "md-label";
      subLabel.textContent = "코파일럿";
      const arrow = document.createElement("span");
      arrow.className = "md-arrow md-caret";
      arrow.dataset.icon = "chevron-right";
      const panel = document.createElement("div");
      panel.className = "md-sub-panel menu-dropdown md-submenu";
      panel.setAttribute("role", "menu");
      panel.setAttribute("aria-label", "코파일럿");
      for (const rec of COPILOT_RECIPES) {
        const row = document.createElement("div");
        row.className = "md-item";
        row.dataset.sheetCtx = rec.ctx;
        row.setAttribute("role", "menuitem");
        row.setAttribute("tabindex", "-1");
        row.tabIndex = -1;
        const lbl = document.createElement("span");
        lbl.className = "md-label";
        lbl.textContent = rec.label;
        row.appendChild(lbl);
        panel.appendChild(row);
      }
      sub.appendChild(subIcon);
      sub.appendChild(subLabel);
      sub.appendChild(arrow);
      sub.appendChild(panel);
      sub.addEventListener("click", (ev) => {
        ev.stopPropagation?.();
        sub.classList.toggle("open");
      });

      el.appendChild(sep);
      el.appendChild(inlineItem);
      el.appendChild(sub);
      host.__CONSORSOFFICE_ICONS__?.apply?.(el);
    }

    // The lines of the menu itself; the items of a submenu are reached through its line (ArrowRight).
    const visibleItems = () => Array.from(menuEl()?.querySelectorAll(":scope > .md-item, :scope > .md-sub") || []).filter((el) => !el.hidden && el.getAttribute("aria-disabled") !== "true");
    const subItems = (sub) => Array.from(sub.querySelectorAll(".md-sub-panel .md-item")).filter((el) => el.getAttribute("aria-disabled") !== "true");

    function close(refocus) {
      const el = menuEl();
      if (!el || el.hidden) return;
      el.hidden = true;
      for (const sub of el.querySelectorAll(".md-sub.open")) sub.classList.remove("open");
      if (refocus) focusAnchor();
    }

    function place(el, x, y) {
      el.style.maxHeight = "";
      el.style.left = "0px";
      el.style.top = "0px";
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      const vw = host.innerWidth || document.documentElement.clientWidth;
      const vh = host.innerHeight || document.documentElement.clientHeight;
      if (h > vh - MENU_MARGIN) el.style.maxHeight = vh - MENU_MARGIN + "px";
      const height = Math.min(h, vh - MENU_MARGIN);
      el.style.left = Math.max(0, Math.min(x, vw - w - MENU_MARGIN)) + "px";
      el.style.top = Math.max(0, Math.min(y, vh - height - MENU_MARGIN)) + "px";
    }

    function openAt(x, y) {
      const el = menuEl();
      if (!el) return false;
      host.__CONSORSOFFICE_CLOSE_MENUS__?.(document);
      syncSortLabels();
      host.__CONSORSOFFICE_ICONS__?.applyIcons?.(document, el);
      el.hidden = false;
      place(el, x, y);
      visibleItems()[0]?.focus();
      return true;
    }

    function onCellContextMenu(ev) {
      const td = ev.target?.closest?.("#pane-sheet td[data-cell]");
      if (!td) return false;
      const hasLink = Boolean(td.dataset?.link && td._link);
      const hasNote = td.dataset?.note === "true";
      if (hasLink || hasNote) return false;
      ev.preventDefault();
      commitIfEditing();
      const row = td._row || grid.parseRef(td.dataset.cell)?.row || 1;
      const col = td._col || grid.parseRef(td.dataset.cell)?.col || 1;
      const ranges = getRanges();
      const inside = multiApi ? multiApi.anyContainsCoord(ranges, row, col) : (row >= ranges[0].r1 && row <= ranges[0].r2 && col >= ranges[0].c1 && col <= ranges[0].c2);
      if (!inside) {
        clearExtras();
        selectRange({ r1: row, c1: col, r2: row, c2: col });
      }
      return openAt(ev.clientX, ev.clientY);
    }

    function onKeydownViewport(ev) {
      const sel = getSelection();
      if (sel.axis) return;
      if (!(ev.key === "ContextMenu" || (ev.key === "F10" && ev.shiftKey))) return;
      const ae = document.activeElement;
      if (ae?.closest?.("input, textarea, select") || (ae?.dataset?.cell && ae.dataset?.editMode)) return;
      ev.preventDefault();
      const td = grid.getTdAt?.(sel.ar, sel.ac) || document.querySelector('#pane-sheet td[data-cell="' + grid.refOf(sel.ar, sel.ac) + '"]');
      const screenRect = (node) => host.__CONSORSOFFICE_ZOOM__?.screenRect(node) ?? node.getBoundingClientRect();
      const box = td?.getBoundingClientRect ? screenRect(td) : undefined;
      openAt(box ? box.left + 8 : 20, box ? box.bottom : 20);
    }

    // Inside a submenu the arrows walk its items, Left and Escape go back to its line.
    function onSubKeydown(ev, sub) {
      const items = subItems(sub);
      const index = items.indexOf(document.activeElement);
      const move = (to) => {
        ev.preventDefault();
        items[(to + items.length) % items.length]?.focus();
      };
      if (ev.key === "ArrowDown") move(index + 1);
      else if (ev.key === "ArrowUp") move(index - 1);
      else if (ev.key === "Home") move(0);
      else if (ev.key === "End") move(-1);
      else if (ev.key === "ArrowLeft" || ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation?.();
        sub.classList.remove("open");
        sub.focus?.();
      } else if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        document.activeElement?.click?.();
      }
    }

    function onMenuKeydown(ev) {
      const inSub = document.activeElement?.closest?.(".md-sub");
      if (inSub && document.activeElement !== inSub && menuEl()?.contains(inSub)) {
        onSubKeydown(ev, inSub);
        return;
      }
      const items = visibleItems();
      if (items.length === 0) return;
      const index = items.indexOf(document.activeElement);
      const line = document.activeElement;
      if (line?.classList?.contains("md-sub") && (ev.key === "ArrowRight" || ev.key === "Enter" || ev.key === " ")) {
        ev.preventDefault();
        line.classList.add("open");
        subItems(line)[0]?.focus();
        return;
      }
      const move = (to) => {
        ev.preventDefault();
        items[(to + items.length) % items.length]?.focus();
      };
      if (ev.key === "ArrowDown") move(index + 1);
      else if (ev.key === "ArrowUp") move(index - 1);
      else if (ev.key === "Home") move(0);
      else if (ev.key === "End") move(-1);
      else if (ev.key === "Escape") {
        ev.preventDefault();
        close(true);
      } else if (ev.key === "Tab") {
        ev.preventDefault();
        close(true);
      } else if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        document.activeElement?.click?.();
      }
    }

    function openShiftDialog(nextMode) {
      ensureShiftBound();
      shiftMode = nextMode;
      const isIns = nextMode === "insert";
      const title = $("sheet-cell-shift-dialog-title");
      const hLabel = $("sheet-shift-horiz-label");
      const vLabel = $("sheet-shift-vert-label");
      const vRadio = $("sheet-shift-vert");
      if (title) title.textContent = isIns ? "삽입" : "삭제";
      if (hLabel) hLabel.textContent = isIns ? "셀을 오른쪽으로 밀기" : "셀을 왼쪽으로 밀기";
      if (vLabel) vLabel.textContent = isIns ? "셀을 아래로 밀기" : "셀을 위로 밀기";
      if (vRadio) vRadio.checked = true;
      note("sheet-cell-shift-status", "");
      openDialog("sheet-cell-shift-dialog");
    }

    function submitShiftDialog() {
      const checked = Array.from(document.querySelectorAll('input[name="sheet-cell-shift-kind"]')).find((el) => el.checked)?.value || "vert";
      const rg = getRange();
      const isIns = shiftMode === "insert";
      closeDialog("sheet-cell-shift-dialog");
      if (checked === "row") {
        void editAxis("row", isIns ? "insert" : "delete", rg.r1, rg.r2 - rg.r1 + 1);
      } else if (checked === "col") {
        void editAxis("col", isIns ? "insert" : "delete", rg.c1, rg.c2 - rg.c1 + 1);
      } else if (checked === "vert") {
        void editAxis("row", isIns ? "insert" : "delete", rg.r1, rg.r2 - rg.r1 + 1, null, [rg.c1, rg.c2]);
      } else {
        void editAxis("col", isIns ? "insert" : "delete", rg.c1, rg.c2 - rg.c1 + 1, null, [rg.r1, rg.r2]);
      }
    }

    function ensureShiftBound() {
      if (shiftBound) return;
      shiftBound = true;
      $("btn-sheet-cell-shift-ok")?.addEventListener("click", submitShiftDialog);
    }

    // 필터 > 선택한 셀의 값, 색, 글꼴 색, 서식 아이콘으로 필터링: the filter turns on for the region around the cell when it is off,
    // and the column of the active cell keeps the rows that look like it.
    async function filterBy(kind) {
      commitIfEditing();
      const sel = getSelection();
      const sheet = getActiveSheetName();
      const map = snapshotDomSheetCells();
      const ref = grid.refOf(sel.ar, sel.ac);
      const entry = map[ref];
      if (kind === "icon") {
        const rulesApi = host.__CONSORSOFFICE_SHEET_RULES__;
        const filterCore = host.__CONSORSOFFICE_SHEET_FILTER_CORE__;
        if (!rulesApi || !filterCore?.filterByIconSet) return false;
        const wanted = (rulesApi.fxAtCoord ? rulesApi.fxAtCoord(sheet, sel.ar, sel.ac) : rulesApi.fxAt(sheet, ref))?.icon ?? null;
        if (!filter.current() && !(await filter.run("filter-toggle"))) return false;
        const cur = filter.current();
        if (!cur?.range) return false;
        const hidden = filterCore.filterByIconSet(
          cur.range,
          sel.ac,
          (r, c) => (rulesApi.fxAtCoord ? rulesApi.fxAtCoord(sheet, r, c) : rulesApi.fxAt(sheet, grid.refOf(r, c)))?.icon ?? null,
          wanted
        );
        return filter.showOnly(cur.range, hidden);
      }
      const text = String(entry?.value ?? "");
      const rgb = String(entry?.style?.[kind === "font" ? "fontColor" : "fill"] ?? "").replace(/^#/, "").toLowerCase();
      const criteria =
        kind === "value"
          ? text === "" ? { blank: true, values: [] } : { values: [text] }
          : { color: { ...(kind === "font" ? { font: true } : {}), ...(rgb ? { rgb } : {}) } };
      if (!filter.current() && !(await filter.run("filter-toggle"))) return false;
      return filter.setCriteria(sel.ac, criteria);
    }

    // 정렬 > 선택한 셀 색 / 글꼴 색을 맨 위에 놓기 (PD-428): stable partition putting matching cells first.
    async function sortByCellColor(mode) {
      commitIfEditing();
      const sel = getSelection();
      const sheet = getActiveSheetName();
      const map = snapshotDomSheetCells();
      const sortCore = host.__CONSORSOFFICE_SHEET_SORT_CORE__;
      const filterCore = host.__CONSORSOFFICE_SHEET_FILTER_CORE__;
      if (!sortCore?.sortByColor || !filterCore?.regionFrom) return false;
      const rg = getRange();
      const extent = { rows: grid.MAX_ROWS, cols: grid.MAX_COLS };
      const single = rg.r1 === rg.r2 && rg.c1 === rg.c2;
      const has = (r, c) => {
        const cell = map[grid.refOf(r, c)];
        return Boolean(cell && (cell.value || cell.formula));
      };
      const full = single ? filterCore.regionFrom(rg, has, extent) : rg;
      const hasHeader = sortCore.detectHeader(map, full, grid.refOf, sortCore.numberOf);
      const dataRange = { ...full, r1: full.r1 + (hasHeader ? 1 : 0) };
      if (dataRange.r2 <= dataRange.r1) return false;
      const entry = map[grid.refOf(sel.ar, sel.ac)];
      const rgb = String(entry?.style?.[mode === "font" ? "fontColor" : "fill"] ?? "").replace(/^#/, "").toLowerCase();
      const layoutApi = host.__CONSORSOFFICE_SHEET_LAYOUT__;
      const res = sortCore.sortByColor(map, dataRange, sel.ac, mode, rgb, grid.refOf, 1, (r) => Boolean(layoutApi?.rowHidden?.(sheet, r)));
      if (res.moved === 0) {
        say("이미 정렬되어 있음");
        return true;
      }
      const edits = [];
      for (let i = 0; i < res.rows.length; i += 1) {
        if (res.order[i] === i) continue;
        const srcRow = res.rows[res.order[i]];
        const dstRow = res.rows[i];
        for (let c = dataRange.c1; c <= dataRange.c2; c += 1) {
          const src = map[grid.refOf(srcRow, c)];
          edits.push({
            ref: grid.refOf(dstRow, c),
            value: src?.formula ? "" : String(src?.value ?? ""),
            formula: src?.formula ?? "",
            style: src?.style ?? null,
            link: src?.link ?? null,
            ...(src?.t && !src?.formula ? { t: src.t } : {}),
          });
        }
      }
      const label = mode === "font" ? "글꼴 색 기준 정렬" : "셀 색 기준 정렬";
      const ok = await applyCellEdits(edits, label);
      if (ok) say(label + ": " + res.moved + "행 이동");
      return ok;
    }

    // A column of numbers sorts "smallest to largest"; any other, as text.
    function syncSortLabels() {
      const sel = getSelection();
      const entry = sheetDataStore[getActiveSheetName()]?.[grid.refOf(sel.ar, sel.ac)];
      const numeric =Boolean(entry) && !entry.formula && String(entry.value ?? "").trim() !== "" && Number.isFinite(Number(String(entry.value).replaceAll(",", "")));
      const labels = numeric ? ["가장 작은 값에서 가장 큰 값으로 정렬", "가장 큰 값에서 가장 작은 값으로 정렬"] : ["텍스트 오름차순 정렬", "텍스트 내림차순 정렬"];
      for (const [id, text] of [["sheet-ctx-sort-asc", labels[0]], ["sheet-ctx-sort-desc", labels[1]]]) {
        const el = $(id);
        if (el) el.textContent = text;
      }
    }

    const ACTIONS = {
      "filter-clear": () => void runStructureAct("filter-clear"),
      "filter-reapply": () => void runStructureAct("filter-reapply"),
      "filter-by-value": () => void filterBy("value"),
      "filter-by-fill": () => void filterBy("fill"),
      "filter-by-font": () => void filterBy("font"),
      "filter-by-icon": () => void filterBy("icon"),
      "sort-asc": () => void quickSort(true),
      "sort-desc": () => void quickSort(false),
      "sort-fill-top": () => void sortByCellColor("fill"),
      "sort-font-top": () => void sortByCellColor("font"),
      "sort-custom": () => void runStructureAct("sort-dialog"),
      "pick-list": () => void pickList.open(),
      "clip-cut": () => void runClipboardCommand("clip-cut"),
      "clip-copy": () => void runClipboardCommand("clip-copy"),
      "clip-paste": () => void runClipboardCommand("clip-paste"),
      "paste-special": () => void openPasteSpecial(),
      "cell-insert": () => openShiftDialog("insert"),
      "cell-delete": () => openShiftDialog("delete"),
      "clear-contents": () => void clearSelectionContents(),
      "cell-format": () => void openFormatDialog(),
      "note-insert": () => void runStructureAct("note-insert"),
      "link-edit": () => void runStructureAct("link-edit"),
      "copilot-inline": () => dispatchCopilotContextAction({ action: "copilot-inline" }),
      ...Object.fromEntries(COPILOT_RECIPES.map((rec) => [
        rec.ctx,
        () => dispatchCopilotContextAction({ action: rec.ctx, command: rec.command, prompt: rec.prompt, label: rec.label }),
      ])),
    };

    function bind() {
      const el = menuEl();
      ensureCopilotMenuItems(el);
      const viewport = $("sheet-viewport");
      viewport?.addEventListener("keydown", onKeydownViewport);
      viewport?.addEventListener("scroll", () => close(false));
      el?.addEventListener("keydown", onMenuKeydown);
      el?.addEventListener("contextmenu", (ev) => ev.preventDefault?.());
      for (const item of el?.querySelectorAll(".md-item[data-sheet-ctx]") || []) {
        item.addEventListener("click", (ev) => {
          ev.stopPropagation?.();
          close(true);
          if (item.getAttribute("aria-disabled") === "true") return;
          ACTIONS[item.dataset.sheetCtx]?.();
        });
      }
      for (const item of el?.querySelectorAll(".md-item[data-sheet-paste]") || []) {
        item.addEventListener("click", () => close(false));
      }
      document.addEventListener("mousedown", (ev) => {
        const cur = menuEl();
        if (cur && !cur.hidden && !cur.contains(ev.target)) close(false);
      });
      document.addEventListener("keydown", (ev) => {
        if (ev.key === "Escape" && !menuEl()?.hidden) {
          ev.preventDefault?.();
          ev.stopPropagation?.();
          close(true);
        }
      });
      host.__CONSORSOFFICE_ON_MENUS_CLOSED__?.(document, () => close(false));
      host.addEventListener?.("resize", () => close(false));
      host.addEventListener?.("blur", () => close(false));
    }

    return { bind, close, onCellContextMenu, openAt, openShiftDialog };
  }

  host.__CONSORSOFFICE_CREATE_SHEET_CONTEXT_MENU__ = createContextMenu;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
