(function (host) {
  "use strict";

  // HWP `[창 목록]` dialog (PD-1152): the open document windows in a two-column list (이름/경로),
  // multi-select rows, batch save and selected-window 가로로/세로로 배열 icon buttons, 창 전환(W)
  // (enabled only with exactly one selected row), 닫기 and ? help. Paths shown here come from the
  // shell as display-only text and are never used to open, save or command a file.

  const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
  const DIALOG_ID = "hwp-window-list-dialog";
  const UNTITLED = "제목 없음";

  function cleanRows(rows) {
    if (!Array.isArray(rows)) return [];
    return rows
      .filter((row) => row && ID_PATTERN.test(String(row.id || "")))
      .map((row) => ({
        id: String(row.id),
        title: String(row.title || "").trim() || UNTITLED,
        active: row.active === true,
        path: typeof row.path === "string" ? row.path : "",
      }));
  }

  function openWindowListDialog(document, rows, options = {}) {
    return new Promise((resolve) => {
      let entries = cleanRows(rows);
      const selected = new Set();
      let anchorId = "";
      let busy = false;
      let focusedId = "";

      function element(tag, className, text) {
        const el = document.createElement(tag);
        if (className) el.className = className;
        if (text !== undefined) el.textContent = text;
        return el;
      }
      function button(className, label, text) {
        const el = element("button", className, text);
        el.type = "button";
        if (label) el.setAttribute("aria-label", label);
        return el;
      }
      function add(parent, ...children) {
        for (const child of children) parent.appendChild(child);
      }

      const overlay = element("div", "modal-overlay");
      const dialog = element("div", "dialog-wrap recent-dialog hwp-window-dialog");
      dialog.id = DIALOG_ID;
      dialog.setAttribute("role", "dialog");
      dialog.setAttribute("aria-modal", "true");
      dialog.setAttribute("aria-label", "창 목록");

      const titleBar = element("div", "dialog-title dialog-header");
      const titleText = element("span", "hwp-window-title-text", "창 목록");
      const titleActions = element("div", "dialog-title-actions");
      const titleHelp = button("dialog-help", "도움말");
      titleHelp.dataset.dialogHelp = "window-list";
      titleHelp.dataset.icon = "dialog-help";
      titleHelp.setAttribute("aria-pressed", "false");
      const closeBtn = button("dialog-close", "닫기", "×");
      add(titleActions, titleHelp, closeBtn);
      add(titleBar, titleText, titleActions);

      const body = element("div", "dialog-body hwp-window-body");
      const main = element("div", "hwp-window-main");
      const scroll = element("div", "hwp-window-scroll");
      const head = element("div", "hwp-window-head");
      head.setAttribute("aria-hidden", "true");
      add(head, element("span", "hwp-window-name", "이름"), element("span", "hwp-window-path", "경로"));
      const list = element("div", "hwp-window-rows");
      list.setAttribute("role", "listbox");
      list.setAttribute("aria-multiselectable", "true");
      list.setAttribute("aria-label", "창 목록");
      list.tabIndex = 0;
      add(scroll, head, list);

      const tools = element("div", "hwp-window-tools");
      const saveBtn = button("dialog-btn hwp-window-tool", "저장");
      saveBtn.dataset.windowAction = "save";
      const saveIcon = element("span", "hwp-window-tool-icon");
      saveIcon.dataset.icon = "window-list-save";
      saveBtn.appendChild(saveIcon);
      const horizontalBtn = button("dialog-btn hwp-window-tool", "가로로 배열");
      horizontalBtn.dataset.windowAction = "arrange-horizontal";
      const horizontalIcon = element("span", "hwp-window-tool-icon");
      horizontalIcon.dataset.icon = "window-list-arrange-horizontal";
      horizontalBtn.appendChild(horizontalIcon);
      const verticalBtn = button("dialog-btn hwp-window-tool", "세로로 배열");
      verticalBtn.dataset.windowAction = "arrange-vertical";
      const verticalIcon = element("span", "hwp-window-tool-icon");
      verticalIcon.dataset.icon = "window-list-arrange-vertical";
      verticalBtn.appendChild(verticalIcon);
      add(tools, saveBtn, horizontalBtn, verticalBtn);
      add(main, scroll, tools);

      const side = element("div", "hwp-window-side");
      const switchBtn = button("dialog-btn hwp-window-action", undefined, "창 전환(W)");
      switchBtn.dataset.windowAction = "switch";
      const closeSideBtn = button("dialog-btn hwp-window-action", undefined, "닫기");
      closeSideBtn.dataset.windowAction = "close";
      const sideSpacer = element("div", "hwp-window-side-spacer");
      const helpBtn = button("dialog-btn hwp-window-help", "도움말");
      helpBtn.dataset.dialogHelp = "window-list";
      const helpIcon = element("span", "hwp-window-help-icon");
      helpIcon.dataset.icon = "dialog-help";
      helpBtn.appendChild(helpIcon);
      add(side, switchBtn, closeSideBtn, sideSpacer, helpBtn);
      add(body, main, side);
      add(dialog, titleBar, body);
      add(overlay, dialog);

      let dx = 0;
      let dy = 0;
      let dragging = false;
      let startX = 0;
      let startY = 0;
      function onDragMove(ev) {
        if (!dragging) return;
        dx = (Number(ev.clientX) || 0) - startX;
        dy = (Number(ev.clientY) || 0) - startY;
        dialog.style.transform = `translate(${dx}px, ${dy}px)`;
      }
      function stopDrag() {
        if (!dragging) return;
        dragging = false;
        document.removeEventListener?.("mousemove", onDragMove);
        document.removeEventListener?.("mouseup", stopDrag);
      }
      titleBar.addEventListener("mousedown", (ev) => {
        if (ev.button !== undefined && ev.button !== 0) return;
        if (ev.target?.closest?.(".dialog-close, button, [data-dialog-close]")) return;
        startX = (Number(ev.clientX) || 0) - dx;
        startY = (Number(ev.clientY) || 0) - dy;
        dragging = true;
        document.addEventListener?.("mousemove", onDragMove);
        document.addEventListener?.("mouseup", stopDrag);
        ev.preventDefault?.();
      });

      const opener = document.activeElement;
      const inertRoots = [];
      function makeBackgroundInert() {
        for (const child of Array.from(document.body.children)) {
          if (child === overlay || child.inert) continue;
          child.inert = true;
          inertRoots.push(child);
        }
      }

      let rowEls = [];
      let helpPressed = false;

      function selectedIds() {
        return entries.filter((entry) => selected.has(entry.id)).map((entry) => entry.id);
      }

      function syncButtons() {
        const count = selected.size;
        switchBtn.disabled = busy || count !== 1;
        saveBtn.disabled = busy || count === 0;
        horizontalBtn.disabled = busy || count === 0;
        verticalBtn.disabled = busy || count === 0;
        closeBtn.disabled = false;
        closeSideBtn.disabled = false;
        titleHelp.disabled = false;
        helpBtn.disabled = false;
      }

      function updateHighlight() {
        for (const row of rowEls) {
          const isSelected = selected.has(row.dataset.windowId);
          row.setAttribute("aria-selected", String(isSelected));
          row.tabIndex = isSelected ? 0 : -1;
        }
        syncButtons();
      }

      function renderRows() {
        while (list.firstChild) list.firstChild.remove();
        rowEls = [];
        const rows = entries;
        for (const entry of rows) {
          const row = button("hwp-window-row");
          row.setAttribute("role", "option");
          row.dataset.windowId = entry.id;
          row.setAttribute("data-active", String(entry.active));
          const name = element("span", "hwp-window-name", entry.title);
          name.title = entry.title;
          const path = element("span", "hwp-window-path", entry.path);
          path.title = entry.path;
          add(row, name, path);
          row.addEventListener("click", (ev) => {
            selectRow(entry.id, ev);
          });
          row.addEventListener("dblclick", () => {
            if (busy) return;
            void activateRow(entry.id);
          });
          rowEls.push(row);
          add(list, row);
        }
        if (!selected.size) {
          const initial = entries.find((entry) => entry.active) || entries[0];
          if (initial) {
            selected.add(initial.id);
            anchorId = initial.id;
            focusedId = initial.id;
          }
        } else {
          const valid = new Set(entries.map((entry) => entry.id));
          for (const id of Array.from(selected)) {
            if (!valid.has(id)) selected.delete(id);
          }
          if (!selected.size) {
            const initial = entries.find((entry) => entry.active) || entries[0];
            if (initial) selected.add(initial.id);
          }
        }
        updateHighlight();
      }

      function selectRow(id, ev) {
        if (busy) return;
        const multi = Boolean(ev?.ctrlKey || ev?.metaKey);
        const range = Boolean(ev?.shiftKey);
        if (range && anchorId) {
          const from = entries.findIndex((entry) => entry.id === anchorId);
          const to = entries.findIndex((entry) => entry.id === id);
          if (from >= 0 && to >= 0) {
            if (!multi) selected.clear();
            const [start, end] = from <= to ? [from, to] : [to, from];
            for (let i = start; i <= end; i += 1) selected.add(entries[i].id);
          }
        } else if (multi) {
          if (selected.has(id) && selected.size > 1) selected.delete(id);
          else selected.add(id);
          anchorId = id;
        } else {
          selected.clear();
          selected.add(id);
          anchorId = id;
        }
        focusedId = id;
        updateHighlight();
        rowEls.find((row) => row.dataset.windowId === id)?.focus?.();
      }

      function moveCursor(step) {
        if (busy || entries.length === 0) return;
        const current = Math.max(0, entries.findIndex((entry) => entry.id === (focusedId || selected.values().next().value)));
        const next = Math.max(0, Math.min(entries.length - 1, current + step));
        const id = entries[next].id;
        focusedId = id;
        anchorId = id;
        selected.clear();
        selected.add(id);
        updateHighlight();
        rowEls[next]?.focus?.();
      }

      function close() {
        stopDrag();
        document.removeEventListener("keydown", onKeyDown, true);
        overlay.remove();
        for (const root of inertRoots) root.inert = false;
        opener?.focus?.();
        resolve();
      }

      function trapTab(event) {
        const stops = Array.from(dialog.querySelectorAll("button, [tabindex='0']"))
          .filter((el) => !el.disabled && el.offsetParent !== null);
        if (stops.length === 0) return;
        const first = stops[0];
        const last = stops[stops.length - 1];
        const active = document.activeElement;
        const outside = !dialog.contains(active);
        if (event.shiftKey && (outside || active === first)) {
          event.preventDefault?.();
          last.focus();
        } else if (!event.shiftKey && (outside || active === last)) {
          event.preventDefault?.();
          first.focus();
        }
      }

      function onKeyDown(event) {
        if (event.stopPropagation) event.stopPropagation();
        if (event.key === "Escape") {
          event.preventDefault?.();
          close();
        } else if (event.key === "Tab") {
          trapTab(event);
        } else if (event.key === "Enter" && !busy) {
          event.preventDefault?.();
          if (event.target === list || event.target?.classList?.contains?.("hwp-window-row")) {
            const ids = selectedIds();
            if (ids.length === 1) {
              event.preventDefault?.();
              void activateRow(ids[0]);
            }
          }
        }
      }

      function onListKeyDown(event) {
        if (event.key === "ArrowDown") {
          event.preventDefault?.();
          moveCursor(1);
        } else if (event.key === "ArrowUp") {
          event.preventDefault?.();
          moveCursor(-1);
        } else if (event.key === "Home") {
          event.preventDefault?.();
          if (entries.length) {
            focusedId = entries[0].id;
            anchorId = focusedId;
            selected.clear();
            selected.add(focusedId);
            updateHighlight();
            rowEls[0]?.focus?.();
          }
        } else if (event.key === "End") {
          event.preventDefault?.();
          if (entries.length) {
            const last = entries[entries.length - 1];
            focusedId = last.id;
            anchorId = last.id;
            selected.clear();
            selected.add(last.id);
            updateHighlight();
            rowEls[entries.length - 1]?.focus?.();
          }
        } else if (event.key === " " && !busy && focusedId) {
          event.preventDefault?.();
          if (selected.has(focusedId) && selected.size > 1) selected.delete(focusedId);
          else selected.add(focusedId);
          updateHighlight();
        }
      }
      list.addEventListener("keydown", onListKeyDown);

      function toggleHelp(ev) {
        helpPressed = !helpPressed;
        titleHelp.setAttribute("aria-pressed", String(helpPressed));
        helpBtn.setAttribute("aria-pressed", String(helpPressed));
        const EventCtor = document.defaultView?.CustomEvent || host.CustomEvent;
        try {
          const event = typeof EventCtor === "function"
            ? new EventCtor("eo-dialog-help", { bubbles: true, detail: { dialogId: DIALOG_ID, topic: "window-list", open: helpPressed } })
            : { type: "eo-dialog-help", bubbles: true, detail: { dialogId: DIALOG_ID, topic: "window-list", open: helpPressed } };
          dialog.dispatchEvent(event);
        } catch {
          // A host without CustomEvent keeps the pressed state only.
        }
        if (typeof options.onHelp === "function") {
          try {
            options.onHelp(helpPressed);
          } catch {
            // Help is a side action and never blocks the dialog.
          }
        }
        ev?.preventDefault?.();
      }
      titleHelp.addEventListener("click", toggleHelp);
      helpBtn.addEventListener("click", toggleHelp);

      async function runAction(promise, fallbackMessage) {
        busy = true;
        syncButtons();
        try {
          await promise;
        } catch {
          if (typeof options.onFeedback === "function") options.onFeedback(fallbackMessage);
        } finally {
          busy = false;
          syncButtons();
        }
      }

      function updateRows(nextRows) {
        const refreshed = cleanRows(nextRows);
        if (refreshed.length === 0) return;
        entries = refreshed;
        renderRows();
      }

      saveBtn.addEventListener("click", () => {
        const ids = selectedIds();
        if (ids.length === 0 || busy) return;
        void runAction(
          Promise.resolve(options.onSave?.(ids)).then(updateRows),
          "선택한 창을 저장하지 못했습니다",
        );
      });
      horizontalBtn.addEventListener("click", () => {
        const ids = selectedIds();
        if (ids.length === 0 || busy) return;
        void runAction(options.onArrange?.("horizontal", ids), "가로로 배열하지 못했습니다");
      });
      verticalBtn.addEventListener("click", () => {
        const ids = selectedIds();
        if (ids.length === 0 || busy) return;
        void runAction(options.onArrange?.("vertical", ids), "세로로 배열하지 못했습니다");
      });

      async function activateRow(id) {
        const ids = selectedIds();
        if (ids.length !== 1 || ids[0] !== id || busy) return;
        busy = true;
        syncButtons();
        let ok = false;
        try {
          ok = (await options.onFocus?.(id)) === true;
        } catch {
          ok = false;
        }
        busy = false;
        if (ok) {
          close();
          return;
        }
        syncButtons();
        if (typeof options.onFeedback === "function") options.onFeedback("선택한 창으로 전환하지 못했습니다");
      }

      switchBtn.addEventListener("click", () => {
        const ids = selectedIds();
        if (ids.length !== 1 || busy) return;
        void activateRow(ids[0]);
      });
      closeBtn.addEventListener("click", close);
      closeSideBtn.addEventListener("click", close);
      overlay.addEventListener("click", (event) => {
        if (event.target === overlay) close();
      });

      renderRows();
      host.__CONSORSOFFICE_ICONS__?.applyIcons?.(document, dialog);
      add(document.body, overlay);
      makeBackgroundInert();
      document.addEventListener("keydown", onKeyDown, true);
      if (rowEls.length) {
        const activeRow = rowEls.find((row) => row.getAttribute("aria-selected") === "true") || rowEls[0];
        activeRow.focus?.();
      } else {
        closeSideBtn.focus?.();
      }
    });
  }

  host.__CONSORSOFFICE_WINDOW_LIST_DIALOG__ = { open: openWindowListDialog };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
