(function (host) {
  "use strict";

  // 범위 편집 허용 of the sheet window (PD-216, PD-996, PD-1000, PD-1035, PD-1068, PD-1089): the ranges of a sheet that may be edited while the
  // sheet is protected. Follows the reference app's 2-step flow with unified 취소→확인 footer order:
  //   1. 범위 편집 허용 lists ranges by 제목 and 셀 참조 (`=$A$1:$C$5`), with titlebar ? help, 새로 만들기(N)..., 수정(M)..., 삭제(D),
  //      시트 보호(O)..., 취소 (rolls back unapplied edits), 적용(A) (commits without closing), 확인.
  //   2. 새 범위 / 범위 변경 holds 3 fields (제목(T): / 셀 참조(R): + RefEdit range collapse picker / 범위 암호(P):) without the offline-only
  //      permissions button (existing XLSX descriptors stay preserved on edit). When a password is typed, clicking 확인
  //      opens the separate 암호 확인 dialog to re-enter and verify the password before accepting the range.
  // Internal storage keeps ECMA-376 `sqref` (`["A1:C5"]`) in the sheet's `protect` JSON (`sheet_protect_json.rs`).

  const MAX_RANGES = 1000;
  const MAX_TITLE = 255;
  const MAX_PASSWORD = 255;
  const MESSAGES = {
    title: "제목을 입력",
    titleLong: "제목은 255자까지",
    duplicate: "이미 있는 제목",
    cells: "셀 범위가 올바르지 않음",
    limit: "범위는 1,000개까지",
  };

  function cloneRanges(list) {
    return Array.isArray(list) ? list.map((r) => structuredClone(r)) : [];
  }

  function formatCellAbs(ref) {
    const refs = host.__CONSORSOFFICE_SHEET_REFS__;
    if (!refs || typeof ref !== "string") return "";
    const parsed = refs.parseRef(ref.replaceAll("$", ""));
    return parsed ? "$" + refs.colName(parsed.col) + "$" + parsed.row : "";
  }

  // Formats normalized sqref array (`["A1:C5", "E2"]`) as leading-`=` absolute reference (`=$A$1:$C$5,$E$2`).
  function formatRangeFormula(sqref) {
    if (!Array.isArray(sqref) || sqref.length === 0) return "";
    const parts = [];
    for (const token of sqref) {
      if (typeof token !== "string") continue;
      const [a, b] = token.split(":");
      const fa = formatCellAbs(a);
      if (!fa) continue;
      const fb = b ? formatCellAbs(b) : "";
      parts.push(fb && fb !== fa ? fa + ":" + fb : fa);
    }
    return parts.length > 0 ? "=" + parts.join(",") : "";
  }

  // Parses user range input with or without a single leading `=` and optional `$` signs; rejects malformed syntax.
  function parseRangeInput(raw) {
    if (typeof raw !== "string") return null;
    if (/[\u0000-\u001f\u007f]/.test(raw)) return null;
    const trimmed = raw.trim();
    if (trimmed === "") return [];
    const body = trimmed.startsWith("=") ? trimmed.slice(1).trim() : trimmed;
    if (body === "" || body.startsWith("=")) return null;
    return host.__CONSORSOFFICE_SHEET_PAGE_CORE__.parseRanges(body);
  }

  function createSheetProtectRanges(deps) {
    const { document, getActiveSheetName, getRange, ui, grid, onHelp } = deps;
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(document);
    const layoutApi = host.__CONSORSOFFICE_SHEET_LAYOUT__;
    const guard = host.__CONSORSOFFICE_SHEET_PROTECT__;
    const byId = (id) => document.getElementById(id);
    const state = {
      picked: -1,
      editing: -1,
      bound: false,
      draft: [],
      saved: [],
      dirty: false,
      confirming: false,
      rangesHelpActive: false,
      rangesEscHandler: null,
      refedit: null,
      refeditSwitching: false,
    };

    const storedRangesOf = (sheet = getActiveSheetName()) => layoutApi.protectOf(sheet)?.ranges || [];

    function setRefEditIcon(name) {
      const iconHost = byId("btn-sheet-range-edit-refedit")?.querySelector?.("[data-icon]");
      if (!iconHost) return;
      if (host.__CONSORSOFFICE_ICONS__?.setIcon) {
        host.__CONSORSOFFICE_ICONS__.setIcon(document, iconHost, name);
      } else {
        iconHost.setAttribute("data-icon", name);
      }
    }

    function setDialogModalMode(dlg, modal) {
      if (!dlg) return;
      state.refeditSwitching = true;
      try {
        if (dlg.open && typeof dlg.close === "function") dlg.close();
        if (modal) {
          if (typeof dlg.showModal === "function") dlg.showModal();
          else if (typeof dlg.show === "function") dlg.show();
          else dlg.open = true;
        } else if (typeof dlg.show === "function") {
          dlg.show();
        } else {
          dlg.open = true;
        }
      } finally {
        state.refeditSwitching = false;
      }
    }

    function absoluteRangeFromCells(startRef, endRef) {
      const refs = host.__CONSORSOFFICE_SHEET_REFS__;
      if (!refs || !startRef) return "";
      const a = refs.parseRef(String(startRef).replaceAll("$", ""));
      const b = endRef ? refs.parseRef(String(endRef).replaceAll("$", "")) : a;
      if (!a) return "";
      if (!b) return formatRangeFormula([refs.refOf(a.row, a.col)]);
      const r0 = Math.min(a.row, b.row);
      const c0 = Math.min(a.col, b.col);
      const r1 = Math.max(a.row, b.row);
      const c1 = Math.max(a.col, b.col);
      const tl = refs.refOf(r0, c0);
      const br = refs.refOf(r1, c1);
      return formatRangeFormula([tl === br ? tl : tl + ":" + br]);
    }

    function setRangesHelpMode(active) {
      const next = Boolean(active);
      state.rangesHelpActive = next;
      const dlg = byId("sheet-ranges-dialog");
      const btn = byId("btn-sheet-ranges-help");
      if (btn) btn.setAttribute("aria-pressed", String(next));
      if (dlg) {
        if (next) dlg.dataset.rangesHelpActive = "true";
        else delete dlg.dataset.rangesHelpActive;
      }
      if (next && !state.rangesEscHandler) {
        state.rangesEscHandler = (ev) => {
          if (ev.type === "keydown" && ev.key !== "Escape") return;
          if (!state.rangesHelpActive) return;
          const rangesDlg = byId("sheet-ranges-dialog");
          const editDlg = byId("sheet-range-edit-dialog");
          if (!rangesDlg?.open || editDlg?.open) return;
          ev.preventDefault?.();
          ev.stopPropagation?.();
          ev.stopImmediatePropagation?.();
          setRangesHelpMode(false);
        };
        dlg?.querySelector?.(".dialog-wrap")?.addEventListener?.("keydown", state.rangesEscHandler, true);
        dlg?.addEventListener?.("keydown", state.rangesEscHandler, true);
        dlg?.addEventListener?.("cancel", state.rangesEscHandler);
        document.addEventListener?.("keydown", state.rangesEscHandler, true);
      } else if (!next && state.rangesEscHandler) {
        dlg?.querySelector?.(".dialog-wrap")?.removeEventListener?.("keydown", state.rangesEscHandler, true);
        dlg?.removeEventListener?.("keydown", state.rangesEscHandler, true);
        dlg?.removeEventListener?.("cancel", state.rangesEscHandler);
        document.removeEventListener?.("keydown", state.rangesEscHandler, true);
        state.rangesEscHandler = null;
      }
      if (next && typeof onHelp === "function") onHelp("range-allow");
    }

    function exitRefEdit(restorePrevious = false, options = {}) {
      const { restoreEditModal = true } = options;
      const active = state.refedit;
      if (!active) return;
      state.refedit = null;
      if (active.onMouseDown) active.clickTarget?.removeEventListener?.("mousedown", active.onMouseDown, true);
      if (active.onMouseOver) active.clickTarget?.removeEventListener?.("mouseover", active.onMouseOver, true);
      if (active.onMouseUp) {
        active.clickTarget?.removeEventListener?.("mouseup", active.onMouseUp, true);
        document.removeEventListener?.("mouseup", active.onMouseUp, true);
      }
      if (active.onCellClick) active.clickTarget?.removeEventListener?.("click", active.onCellClick, true);
      const editDlg = byId("sheet-range-edit-dialog");
      if (active.onEsc) {
        editDlg?.querySelector?.(".dialog-wrap")?.removeEventListener?.("keydown", active.onEsc, true);
        editDlg?.removeEventListener?.("keydown", active.onEsc, true);
        editDlg?.removeEventListener?.("cancel", active.onEsc);
        document.removeEventListener?.("keydown", active.onEsc, true);
      }
      if (editDlg) delete editDlg.dataset.rangeRefedit;
      const btn = byId("btn-sheet-range-edit-refedit");
      if (btn) btn.setAttribute("aria-pressed", "false");
      setRefEditIcon("sheet-refedit");
      if (active.suspendedRanges) {
        const rangesDlg = byId("sheet-ranges-dialog");
        if (rangesDlg) {
          delete rangesDlg.dataset.rangeRefeditSuspended;
          setDialogModalMode(rangesDlg, true);
        }
      }
      if (restoreEditModal && editDlg) setDialogModalMode(editDlg, true);
      if (restorePrevious) kit.setVal("sheet-range-edit-cells", active.previousValue);
      if (restoreEditModal) byId("sheet-range-edit-cells")?.focus?.();
    }

    function toggleRefEdit() {
      if (state.refedit) {
        if (!kit.val("sheet-range-edit-cells").trim()) {
          const fallback = defaultSelectionFormula();
          if (fallback) kit.setVal("sheet-range-edit-cells", fallback);
        }
        exitRefEdit(false);
        return;
      }
      const editDlg = byId("sheet-range-edit-dialog");
      if (!editDlg?.open) return;
      const previousValue = kit.val("sheet-range-edit-cells");
      const clickTarget = byId("pane-sheet") || document;
      let dragStart = null;
      let dragEnd = null;
      const cellRefOf = (target) => {
        const td = target?.closest?.("td[data-cell]");
        if (!td || !td.closest?.("#pane-sheet")) return "";
        return String(td.dataset?.cell || td.getAttribute?.("data-cell") || "").trim();
      };
      const applyPickedRef = (ref, finish) => {
        if (!ref) return;
        kit.setVal("sheet-range-edit-cells", ref);
        if (finish) exitRefEdit(false);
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
        applyPickedRef(absoluteRangeFromCells(cell, cell), false);
      };
      const onMouseOver = (ev) => {
        if (!dragStart) return;
        const cell = cellRefOf(ev.target);
        if (!cell || cell === dragEnd) return;
        dragEnd = cell;
        applyPickedRef(absoluteRangeFromCells(dragStart, dragEnd), false);
      };
      const onMouseUp = (ev) => {
        if (!dragStart) return;
        const cell = cellRefOf(ev.target) || dragEnd || dragStart;
        const ref = absoluteRangeFromCells(dragStart, cell);
        dragStart = null;
        dragEnd = null;
        ev.preventDefault?.();
        ev.stopPropagation?.();
        const swallowClick = (clickEv) => {
          clickEv.preventDefault?.();
          clickEv.stopPropagation?.();
          clickEv.stopImmediatePropagation?.();
        };
        clickTarget?.addEventListener?.("click", swallowClick, { capture: true, once: true });
        if (typeof host.setTimeout === "function") host.setTimeout(() => clickTarget?.removeEventListener?.("click", swallowClick, true), 0);
        applyPickedRef(ref, true);
      };
      const onCellClick = (ev) => {
        if (dragStart) return;
        const cell = cellRefOf(ev.target);
        if (!cell) return;
        ev.preventDefault?.();
        ev.stopPropagation?.();
        ev.stopImmediatePropagation?.();
        applyPickedRef(absoluteRangeFromCells(cell, cell), true);
      };
      const onEsc = (ev) => {
        if (ev.type === "keydown" && ev.key !== "Escape") return;
        if (!state.refedit) return;
        ev.preventDefault?.();
        ev.stopPropagation?.();
        ev.stopImmediatePropagation?.();
        exitRefEdit(true);
      };
      const rangesDlg = byId("sheet-ranges-dialog");
      let suspendedRanges = false;
      if (rangesDlg?.open) {
        suspendedRanges = true;
        rangesDlg.dataset.rangeRefeditSuspended = "true";
        state.refeditSwitching = true;
        try {
          if (typeof rangesDlg.close === "function") rangesDlg.close();
        } finally {
          state.refeditSwitching = false;
        }
      }
      state.refedit = {
        previousValue,
        clickTarget,
        onMouseDown,
        onMouseOver,
        onMouseUp,
        onCellClick,
        onEsc,
        suspendedRanges,
      };
      editDlg.dataset.rangeRefedit = "true";
      setDialogModalMode(editDlg, false);
      const btn = byId("btn-sheet-range-edit-refedit");
      if (btn) btn.setAttribute("aria-pressed", "true");
      setRefEditIcon("sheet-refedit-expand");
      clickTarget?.addEventListener?.("mousedown", onMouseDown, true);
      clickTarget?.addEventListener?.("mouseover", onMouseOver, true);
      clickTarget?.addEventListener?.("mouseup", onMouseUp, true);
      document.addEventListener?.("mouseup", onMouseUp, true);
      clickTarget?.addEventListener?.("click", onCellClick, true);
      editDlg.querySelector?.(".dialog-wrap")?.addEventListener?.("keydown", onEsc, true);
      editDlg.addEventListener?.("keydown", onEsc, true);
      editDlg.addEventListener?.("cancel", onEsc);
      document.addEventListener?.("keydown", onEsc, true);
      byId("sheet-range-edit-cells")?.focus?.();
    }

    // The sheet's protection with `ranges`: not protected, the file's usual locked actions.
    function withRanges(sheet, ranges) {
      const kept = layoutApi.protectOf(sheet);
      const deny = kept?.deny || guard.FLAG_NAMES.filter((flag) => !guard.DEFAULT_ALLOWED.includes(flag));
      layoutApi.setProtect(sheet, ranges.length > 0 || kept?.on ? { ...(kept || {}), on: kept?.on === true, deny, ranges } : null);
    }

    function syncButtons() {
      const hasPick = state.picked >= 0 && state.picked < state.draft.length;
      const editBtn = byId("btn-sheet-ranges-edit");
      const delBtn = byId("btn-sheet-ranges-delete");
      const applyBtn = byId("btn-sheet-ranges-apply");
      if (editBtn) editBtn.disabled = !hasPick;
      if (delBtn) delBtn.disabled = !hasPick;
      if (applyBtn) applyBtn.disabled = !state.dirty;
    }

    function renderList() {
      const list = byId("sheet-ranges-list");
      if (!list) return;
      list.replaceChildren();
      state.draft.forEach((range, index) => {
        const li = document.createElement("li");
        li.setAttribute("role", "option");
        li.dataset.index = String(index);
        li.setAttribute("aria-selected", String(index === state.picked));
        const a = document.createElement("span");
        a.textContent = range.name;
        const b = document.createElement("span");
        b.textContent = formatRangeFormula(range.sqref);
        li.appendChild(a);
        li.appendChild(b);
        list.appendChild(li);
      });
      syncButtons();
    }

    function defaultSelectionFormula() {
      const rg = typeof getRange === "function" ? getRange() : null;
      const refs = host.__CONSORSOFFICE_SHEET_REFS__;
      if (!rg || !refs || !Number.isInteger(rg.r1) || !Number.isInteger(rg.c1)) return "";
      const a = refs.refOf(rg.r1, rg.c1);
      const b = Number.isInteger(rg.r2) && Number.isInteger(rg.c2) ? refs.refOf(rg.r2, rg.c2) : a;
      return formatRangeFormula([a === b ? a : a + ":" + b]);
    }

    // 범위 편집 허용: a protected sheet keeps its ranges as they are.
    function open() {
      if (!guard.guardUnprotected(getActiveSheetName())) return Promise.resolve(false);
      state.saved = cloneRanges(storedRangesOf());
      state.draft = cloneRanges(state.saved);
      state.dirty = false;
      state.picked = -1;
      renderList();
      kit.openDialog("sheet-ranges-dialog");
      setRangesHelpMode(false);
      byId("btn-sheet-ranges-new")?.focus?.();
      return Promise.resolve(true);
    }

    function commitDraft() {
      if (!state.dirty) return Promise.resolve(false);
      const snapshot = cloneRanges(state.draft);
      return ui.step((sheet) => {
        withRanges(sheet, snapshot);
        state.saved = cloneRanges(snapshot);
        state.dirty = false;
        syncButtons();
        return "범위 편집 허용";
      });
    }

    function rollbackDraft() {
      state.draft = cloneRanges(state.saved);
      state.dirty = false;
      state.picked = -1;
      syncButtons();
    }

    async function confirmList() {
      if (state.dirty) await commitDraft();
      kit.closeDialog("sheet-ranges-dialog");
      return true;
    }

    async function applyList() {
      if (!state.dirty) return false;
      await commitDraft();
      renderList();
      return true;
    }

    async function openProtectSheet() {
      if (state.dirty) await commitDraft();
      kit.closeDialog("sheet-ranges-dialog");
      return ui.actions["sheet-protect"]();
    }

    // The reference app's default title `범위%d`, taking the first number no range uses so a new range never starts duplicate.
    function nextDefaultTitle() {
      const taken = new Set(state.draft.map((range) => range.name));
      let n = 1;
      while (taken.has("범위" + n)) n += 1;
      return "범위" + n;
    }

    function openEdit(index) {
      if (state.refedit) exitRefEdit(false, { restoreEditModal: false });
      const range = index >= 0 ? state.draft[index] : null;
      state.editing = index;
      const heading = byId("sheet-range-edit-dialog-title");
      if (heading) heading.textContent = index >= 0 ? "범위 변경" : "새 범위";
      kit.setVal("sheet-range-edit-title", range ? range.name : nextDefaultTitle());
      kit.setVal("sheet-range-edit-cells", range ? formatRangeFormula(range.sqref) : defaultSelectionFormula());
      kit.setVal("sheet-range-edit-password", "");
      kit.note("sheet-range-edit-status", "");
      kit.openDialog("sheet-range-edit-dialog");
      const refBtn = byId("btn-sheet-range-edit-refedit");
      if (refBtn) refBtn.setAttribute("aria-pressed", "false");
      setRefEditIcon("sheet-refedit");
      byId("sheet-range-edit-title")?.focus?.();
    }

    async function confirmEdit() {
      if (state.confirming) return false;
      const title = kit.val("sheet-range-edit-title").trim();
      const cells = parseRangeInput(kit.val("sheet-range-edit-cells"));
      const others = state.draft.filter((_, i) => i !== state.editing);
      const typed = kit.val("sheet-range-edit-password");
      let message = "";
      if (title === "") message = MESSAGES.title;
      else if ([...title].length > MAX_TITLE) message = MESSAGES.titleLong;
      else if (others.some((r) => r.name === title)) message = MESSAGES.duplicate;
      else if (!cells || cells.length === 0) message = MESSAGES.cells;
      else if (state.editing < 0 && others.length >= MAX_RANGES) message = MESSAGES.limit;
      else if (typed.length > MAX_PASSWORD) message = ui.MESSAGES.long;
      if (message) {
        kit.note("sheet-range-edit-status", message);
        return false;
      }
      let pwd = null;
      if (typed !== "") {
        state.confirming = true;
        let accepted = false;
        try {
          accepted = await ui.askPassword(
            "암호 확인",
            async (retyped) => {
              if (retyped !== typed) return ui.MESSAGES.mismatch;
              let hashed;
              try {
                hashed = await ui.hashPassword(typed);
              } catch {
                return ui.MESSAGES.failed;
              }
              if (hashed.problem === "long") return ui.MESSAGES.long;
              if (hashed.problem === "empty") return ui.MESSAGES.empty;
              if (!hashed.pwd) return ui.MESSAGES.failed;
              pwd = hashed.pwd;
              return "";
            },
            "암호 다시 입력(P):",
          );
        } finally {
          state.confirming = false;
        }
        if (!accepted) {
          byId("sheet-range-edit-password")?.focus?.();
          return false;
        }
      }
      kit.closeDialog("sheet-range-edit-dialog");
      ui.clearFields("sheet-range-edit");
      const index = state.editing;
      const prev = index >= 0 ? state.draft[index] : null;
      // A range edited without a new password keeps the one it has (and any preserved descriptor).
      const range = {
        name: title,
        sqref: cells,
        ...(pwd ? { pwd } : prev?.pwd ? { pwd: structuredClone(prev.pwd) } : {}),
        ...(typeof prev?.descriptor === "string" ? { descriptor: prev.descriptor } : {}),
      };
      if (index >= 0) {
        state.draft[index] = range;
        state.picked = index;
      } else {
        state.draft.push(range);
        state.picked = state.draft.length - 1;
      }
      state.dirty = true;
      renderList();
      return true;
    }

    function remove() {
      const picked = state.draft[state.picked];
      if (!picked) return Promise.resolve(false);
      state.draft = state.draft.filter((_, i) => i !== state.picked);
      state.picked = -1;
      state.dirty = true;
      renderList();
      return Promise.resolve(true);
    }

    // The 범위 잠금 해제 dialog for a cell of a range with a password.
    async function askUnlock(sheet, name, index) {
      const ranges = layoutApi.protectOf(sheet)?.ranges || [];
      const range = Number.isInteger(index) ? ranges[index] : ranges.find((r) => r.name === name);
      if (!range?.pwd) return false;
      const accepted = await ui.askPassword("범위 잠금 해제", (password) => ui.checkPassword(range.pwd, password));
      if (accepted) {
        guard.unlockRange(sheet, range.name, Number.isInteger(index) ? index : ranges.indexOf(range));
        grid.layoutChanged();
        grid.refreshCells();
      }
      return accepted;
    }

    function bind() {
      if (state.bound) return;
      state.bound = true;
      const lazy = host.__CONSORSOFFICE_DIALOG_LAZY__;
      const whenHydrated = (id, fn) => {
        if (lazy?.onHydrate) lazy.onHydrate(id, fn, document);
        else fn();
      };
      whenHydrated("sheet-ranges-dialog", () => {
        byId("btn-sheet-ranges-help")?.addEventListener("click", () => setRangesHelpMode(!state.rangesHelpActive));
        byId("btn-sheet-ranges-new")?.addEventListener("click", () => openEdit(-1));
        byId("btn-sheet-ranges-edit")?.addEventListener("click", () => state.picked >= 0 && openEdit(state.picked));
        byId("btn-sheet-ranges-delete")?.addEventListener("click", () => void remove());
        byId("btn-sheet-ranges-protect")?.addEventListener("click", () => void openProtectSheet());
        byId("btn-sheet-ranges-ok")?.addEventListener("click", () => void confirmList());
        byId("btn-sheet-ranges-apply")?.addEventListener("click", () => void applyList());
        const rangesDlg = byId("sheet-ranges-dialog");
        const onRangesCancel = () => {
          if (state.refeditSwitching || state.refedit?.suspendedRanges || rangesDlg?.open) return;
          setRangesHelpMode(false);
          if (state.dirty) rollbackDraft();
        };
        rangesDlg?.addEventListener("close", onRangesCancel);
        for (const closer of rangesDlg?.querySelectorAll?.("[data-dialog-close]") || []) {
          closer.addEventListener("click", onRangesCancel);
        }
        byId("sheet-ranges-list")?.addEventListener("click", (ev) => {
          const li = ev.target.closest?.("li");
          if (!li) return;
          state.picked = Number(li.dataset.index);
          renderList();
        });
        byId("sheet-ranges-list")?.addEventListener("dblclick", (ev) => {
          const li = ev.target.closest?.("li");
          if (li) openEdit(Number(li.dataset.index));
        });
        byId("sheet-ranges-list")?.addEventListener("keydown", (ev) => {
          const total = state.draft.length;
          if (total === 0) return;
          const move = (next) => {
            ev.preventDefault();
            ev.stopPropagation?.();
            state.picked = Math.max(0, Math.min(total - 1, next));
            renderList();
          };
          if (ev.key === "ArrowDown") move(state.picked < 0 ? 0 : state.picked + 1);
          else if (ev.key === "ArrowUp") move(state.picked < 0 ? total - 1 : state.picked - 1);
          else if (ev.key === "Home") move(0);
          else if (ev.key === "End") move(total - 1);
          else if (ev.key === "Enter" && state.picked >= 0) {
            ev.preventDefault();
            openEdit(state.picked);
          } else if (ev.key === "Delete" && state.picked >= 0) {
            ev.preventDefault();
            void remove();
          }
        });
      });
      whenHydrated("sheet-range-edit-dialog", () => {
        byId("btn-sheet-range-edit-refedit")?.addEventListener("click", () => toggleRefEdit());
        byId("btn-sheet-range-edit-apply")?.addEventListener("click", () => void confirmEdit());
        for (const id of ["sheet-range-edit-title", "sheet-range-edit-cells", "sheet-range-edit-password"]) {
          byId(id)?.addEventListener("keydown", (ev) => {
            if (ev.key !== "Enter") return;
            ev.preventDefault();
            if (state.refedit && id === "sheet-range-edit-cells") {
              exitRefEdit(false);
              return;
            }
            void confirmEdit();
          });
        }
        const editDlg = byId("sheet-range-edit-dialog");
        const onEditClose = () => {
          if (state.refeditSwitching || editDlg?.open) return;
          if (state.refedit) exitRefEdit(false, { restoreEditModal: false });
          ui.clearFields("sheet-range-edit");
        };
        editDlg?.addEventListener("close", onEditClose);
        for (const closer of editDlg?.querySelectorAll?.("[data-dialog-close]") || []) {
          closer.addEventListener("click", onEditClose);
        }
      });
      guard.askRangeUnlock = (sheet, name, index) => void askUnlock(sheet, name, index);
    }

    const actions = { "range-allow": open };
    return { actions, bind, open, askUnlock, state: () => state, formatRangeFormula, parseRangeInput };
  }

  host.__CONSORSOFFICE_SHEET_PROTECT_RANGES_MESSAGES__ = MESSAGES;
  host.__CONSORSOFFICE_SHEET_PROTECT_RANGES_FORMAT__ = { formatRangeFormula, parseRangeInput };
  host.__CONSORSOFFICE_CREATE_SHEET_PROTECT_RANGES__ = createSheetProtectRanges;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
