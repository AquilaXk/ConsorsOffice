(function (host) {
  "use strict";

  // The protection commands of the sheet window (PD-216, PD-589): 시트 보호 and 통합 문서 보호 with their password dialogs, in
  // the 도구 menu. The dialogs follow the reference frames and Korean labels (시트 보호: 잠긴 셀의 내용과 워크시트 보호,
  // 시트 보호 해제 암호, 암호 확인 and 워크시트에서 허용할 내용; 구조 및 창 보호: 보호할 대상, 구조, 창 and 암호(옵션);
  // the dialog that asks the password again is 암호). The same menu item protects and lifts the protection. A password is
  // optional, goes to the engine (`protectHash`, `protectVerify`) and only the digest it answers is kept: in the layout
  // store, the undo snapshots and the file. A change cannot be undone.

  const MESSAGES = {
    empty: "암호를 입력",
    mismatch: "새 암호와 암호 확인이 일치하지 않습니다.",
    long: "암호는 255자까지",
    wrong: "암호가 일치하지 않습니다. 다시 입력하세요.",
    failed: "암호를 확인하지 못함",
  };
  const MAX_PASSWORD = 255;
  const ACCESS_KEY_RE = /\(([A-Za-z])\)/g;
  const T_SHEET = "시트 보호";
  const T_SHEET_OFF = "시트 보호 해제";
  const T_BOOK = "통합 문서 보호";
  const T_BOOK_OFF = "통합 문서 보호 해제";

  // Writes a dialog label such as `암호 다시 입력(P):` with the access-key letter underlined, keeping its text exact.
  function setAccessLabel(document, el, text) {
    if (!el) return;
    const value = String(text);
    const nodes = [];
    let last = 0;
    for (const match of value.matchAll(ACCESS_KEY_RE)) {
      if (match.index > last) nodes.push(document.createTextNode(value.slice(last, match.index)));
      const key = document.createElement("span");
      key.className = "dialog-key";
      key.textContent = match[1];
      nodes.push(document.createTextNode("("), key, document.createTextNode(")"));
      last = match.index + match[0].length;
    }
    if (last < value.length) nodes.push(document.createTextNode(value.slice(last)));
    el.replaceChildren(...nodes);
  }

  function createSheetProtectUi(deps) {
    const { document, grid, getActiveSheetName, sheetStoreHelpers, commitIfEditing, enqueueWorkspaceHistoryOp, drainInFlightSheetWork, refreshChrome, recalculateActiveSheetFormulas, onHelp } = deps;
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(document);
    const layoutApi = host.__CONSORSOFFICE_SHEET_LAYOUT__;
    const guard = host.__CONSORSOFFICE_SHEET_PROTECT__;
    const byId = (id) => document.getElementById(id);
    const say = (text) => guard.say(text);
    const state = { bound: false, pending: null, passwordHelpActive: false, passwordEscHandler: null };

    function setPasswordHelpMode(active) {
      const next = Boolean(active);
      state.passwordHelpActive = next;
      const dlg = byId("sheet-password-dialog");
      const btn = byId("btn-sheet-password-help");
      if (btn) btn.setAttribute("aria-pressed", String(next));
      if (dlg) {
        if (next) dlg.dataset.passwordHelpActive = "true";
        else delete dlg.dataset.passwordHelpActive;
      }
      if (next && !state.passwordEscHandler) {
        state.passwordEscHandler = (ev) => {
          if (ev.type === "keydown" && ev.key !== "Escape") return;
          if (!state.passwordHelpActive) return;
          if (!byId("sheet-password-dialog")?.open) return;
          ev.preventDefault?.();
          ev.stopPropagation?.();
          ev.stopImmediatePropagation?.();
          setPasswordHelpMode(false);
        };
        dlg?.querySelector?.(".dialog-wrap")?.addEventListener?.("keydown", state.passwordEscHandler, true);
        dlg?.addEventListener?.("keydown", state.passwordEscHandler, true);
        dlg?.addEventListener?.("cancel", state.passwordEscHandler);
        document.addEventListener?.("keydown", state.passwordEscHandler, true);
      } else if (!next && state.passwordEscHandler) {
        dlg?.querySelector?.(".dialog-wrap")?.removeEventListener?.("keydown", state.passwordEscHandler, true);
        dlg?.removeEventListener?.("keydown", state.passwordEscHandler, true);
        dlg?.removeEventListener?.("cancel", state.passwordEscHandler);
        document.removeEventListener?.("keydown", state.passwordEscHandler, true);
        state.passwordEscHandler = null;
      }
      if (next && typeof onHelp === "function") onHelp("sheet-password");
    }

    // ---- the engine -----------------------------------------------------------------------------------
    // The digest of `password` (an XLSX digest and an ODS key; the file keeps its own), or `{ problem }`.
    async function hashPassword(password) {
      const res = await sheetStoreHelpers.callSheetAction({ sessionAction: "protectHash", password, kind: "both" });
      return res && typeof res === "object" ? res : { problem: "failed" };
    }

    // `""` when `password` opens `pwd`, else the message to show.
    async function checkPassword(pwd, password) {
      let res;
      try {
        res = await sheetStoreHelpers.callSheetAction({ sessionAction: "protectVerify", pwd, password });
      } catch {
        return MESSAGES.failed;
      }
      if (res?.ok === true) return "";
      if (res?.ok === false) return MESSAGES.wrong;
      return guard.UNSUPPORTED[res?.unsupported] || MESSAGES.failed;
    }

    // A change of the protection: `change(name)` returns the status text, or null to leave everything as it is. It
    // cannot be undone, and it ends the record of undo steps (the spreadsheet programs do the same), so no earlier
    // step brings back an edit of a cell the protection locks or the state of a password.
    function step(change) {
      return enqueueWorkspaceHistoryOp(async () => {
        await drainInFlightSheetWork();
        commitIfEditing();
        const name = getActiveSheetName();
        const text = change(name);
        if (text === null) return false;
        host.__CONSORSOFFICE_WORKSPACE_HISTORY__.clear();
        grid.layoutChanged();
        // The cells already on the page take the lock of the new state (their rows are kept by a redraw).
        grid.refreshCells();
        refreshChrome();
        refreshMenu();
        say(text);
        // The arrays of the sheet are placed again over the cells the new state lets them have (PD-217).
        await recalculateActiveSheetFormulas?.();
        return true;
      });
    }

    // ---- the password dialog (시트 보호 해제, 통합 문서 보호 해제, 범위 잠금 해제, 암호 확인) -----------------------------------
    // Asks for a password; `check(password)` answers "" to accept or the message to show. Resolves whether it was accepted.
    function askPassword(title, check, label = "암호(P):") {
      return new Promise((resolve) => {
        state.pending?.(false);
        const input = byId("sheet-password-input");
        byId("sheet-password-dialog-title").textContent = title;
        setAccessLabel(document, byId("sheet-password-label"), label);
        input.value = "";
        kit.note("sheet-password-status", "");
        state.pending = (accepted) => {
          state.pending = null;
          input.value = "";
          kit.closeDialog("sheet-password-dialog");
          resolve(accepted);
        };
        state.check = check;
        kit.openDialog("sheet-password-dialog");
        setPasswordHelpMode(false);
        input.focus?.();
      });
    }

    async function confirmPassword() {
      const input = byId("sheet-password-input");
      const message = await state.check(input.value);
      if (message) {
        kit.note("sheet-password-status", message);
        return;
      }
      state.pending?.(true);
    }

    // ---- the sheet ------------------------------------------------------------------------------------
    const flagBox = (name) => "sheet-protect-allow-" + name;

    function openProtect(name) {
      const existing = layoutApi.protectOf(name);
      const allowed = existing ? guard.FLAG_NAMES.filter((flag) => !existing.deny.includes(flag)) : guard.DEFAULT_ALLOWED;
      kit.setChecked("sheet-protect-use-password", true);
      kit.setVal("sheet-protect-password", "");
      kit.setVal("sheet-protect-confirm", "");
      for (const flag of guard.FLAG_NAMES) kit.setChecked(flagBox(flag), allowed.includes(flag));
      syncPasswordFields("sheet-protect");
      kit.note("sheet-protect-status", "");
      kit.openDialog("sheet-protect-dialog");
      return true;
    }

    // The protection check box of the sheet dialog turns its password fields and allowed actions on.
    function syncPasswordFields(prefix) {
      if (prefix !== "sheet-protect") return;
      const use = kit.checked("sheet-protect-use-password");
      for (const id of ["sheet-protect-password", "sheet-protect-confirm"]) {
        const el = byId(id);
        if (el) el.disabled = !use;
      }
      for (const flag of guard.FLAG_NAMES) {
        const el = byId(flagBox(flag));
        if (el) el.disabled = !use;
      }
      const apply = byId("btn-sheet-protect-apply");
      if (apply) apply.disabled = !use;
    }

    // The digest the fields ask for: `{ pwd }` (absent when no password is used) or `{ message }`.
    async function readPassword(prefix, use) {
      if (!use) return {};
      const password = kit.val(prefix + "-password");
      const confirm = kit.val(prefix + "-confirm");
      if (password === "" && confirm === "") return {};
      if (password === "") return { message: MESSAGES.empty };
      if (confirm === "" || password !== confirm) return { message: MESSAGES.mismatch };
      // The engine bounds a password to 255 UTF-16 code units (what the spreadsheet programs count).
      if (password.length > MAX_PASSWORD) return { message: MESSAGES.long };
      let hashed;
      try {
        hashed = await hashPassword(password);
      } catch {
        return { message: MESSAGES.failed };
      }
      if (hashed.problem === "long") return { message: MESSAGES.long };
      if (hashed.problem === "empty") return { message: MESSAGES.empty };
      return hashed.pwd ? { pwd: hashed.pwd } : { message: MESSAGES.failed };
    }

    function clearFields(prefix) {
      kit.setVal(prefix + "-password", "");
      kit.setVal(prefix + "-confirm", "");
    }

    async function applyProtect() {
      const name = getActiveSheetName();
      if (!kit.checked("sheet-protect-use-password")) return false;
      const result = await readPassword("sheet-protect", true);
      if (result.message) {
        kit.note("sheet-protect-status", result.message);
        return false;
      }
      kit.closeDialog("sheet-protect-dialog");
      clearFields("sheet-protect");
      const deny = guard.FLAG_NAMES.filter((flag) => !kit.checked(flagBox(flag)));
      return step((sheet) => {
        const next = { on: true, deny, ranges: layoutApi.protectOf(sheet)?.ranges || [] };
        if (result.pwd) next.pwd = result.pwd;
        layoutApi.setProtect(sheet, next);
        return T_SHEET;
      });
    }

    // Lifts the protection of the sheet: its password is the one thing asked; the allowed ranges stay.
    function liftProtect() {
      return step((sheet) => {
        const kept = layoutApi.protectOf(sheet);
        layoutApi.setProtect(sheet, kept?.ranges?.length ? { on: false, deny: kept.deny, ranges: kept.ranges } : null);
        guard.forgetUnlocked();
        return T_SHEET_OFF;
      });
    }

    async function toggleSheet() {
      const name = getActiveSheetName();
      const p = layoutApi.protectOf(name);
      if (!p || p.on !== true) return openProtect(name);
      if (p.pwd && !(await askPassword(T_SHEET_OFF, (password) => checkPassword(p.pwd, password)))) return false;
      return liftProtect();
    }

    // ---- the workbook ---------------------------------------------------------------------------------
    function openWorkbook() {
      kit.setChecked("sheet-wb-protect-structure", true);
      kit.setChecked("sheet-wb-protect-windows", false);
      clearFields("sheet-wb-protect");
      kit.note("sheet-wb-protect-status", "");
      kit.openDialog("sheet-wb-protect-dialog");
      byId("sheet-wb-protect-password")?.focus?.();
      return true;
    }

    async function applyWorkbook() {
      const structure = kit.checked("sheet-wb-protect-structure");
      const windows = kit.checked("sheet-wb-protect-windows");
      if (!structure && !windows) {
        kit.note("sheet-wb-protect-status", "보호할 대상을 선택");
        return false;
      }
      const use = kit.val("sheet-wb-protect-password") !== "" || kit.val("sheet-wb-protect-confirm") !== "";
      const result = await readPassword("sheet-wb-protect", use);
      if (result.message) {
        kit.note("sheet-wb-protect-status", result.message);
        return false;
      }
      kit.closeDialog("sheet-wb-protect-dialog");
      clearFields("sheet-wb-protect");
      return step(() => {
        guard.setWorkbook({ structure, windows, ...(result.pwd ? { pwd: result.pwd } : {}) });
        return T_BOOK;
      });
    }

    async function toggleWorkbook() {
      const book = guard.getWorkbook();
      if (!book?.structure && !book?.windows) return openWorkbook();
      if (book.pwd && !(await askPassword(T_BOOK_OFF, (password) => checkPassword(book.pwd, password)))) return false;
      return step(() => {
        guard.setWorkbook(null);
        return T_BOOK_OFF;
      });
    }

    // The menu items say which of the two things they do now.
    function refreshMenu() {
      const sheetOn = layoutApi.protectOf(getActiveSheetName())?.on === true;
      for (const [act, on, off, onText] of [["sheet-protect", sheetOn, T_SHEET, T_SHEET_OFF], ["workbook-protect", guard.workbookLocked?.() ?? guard.structureLocked(), T_BOOK, T_BOOK_OFF]]) {
        for (const label of document.querySelectorAll('[data-sheet-act="' + act + '"] .md-label')) label.textContent = on ? onText : off;
      }
    }

    function bind() {
      if (state.bound) return;
      state.bound = true;
      const lazy = host.__CONSORSOFFICE_DIALOG_LAZY__;
      const whenHydrated = (id, fn) => {
        if (lazy?.onHydrate) lazy.onHydrate(id, fn, document);
        else fn();
      };
      const bindEnter = (id, run) => {
        byId(id)?.addEventListener("keydown", (ev) => {
          if (ev.key !== "Enter") return;
          ev.preventDefault();
          void run();
        });
      };
      whenHydrated("sheet-protect-dialog", () => {
        byId("btn-sheet-protect-apply")?.addEventListener("click", () => void applyProtect());
        byId("sheet-protect-use-password")?.addEventListener("change", () => syncPasswordFields("sheet-protect"));
        bindEnter("sheet-protect-confirm", applyProtect);
        byId("sheet-protect-dialog")?.addEventListener("close", () => {
          clearFields("sheet-protect");
          state.pending?.(false);
        });
      });
      whenHydrated("sheet-wb-protect-dialog", () => {
        byId("btn-sheet-wb-protect-apply")?.addEventListener("click", () => void applyWorkbook());
        bindEnter("sheet-wb-protect-confirm", applyWorkbook);
        byId("sheet-wb-protect-dialog")?.addEventListener("close", () => {
          clearFields("sheet-wb-protect");
          state.pending?.(false);
        });
      });
      whenHydrated("sheet-password-dialog", () => {
        byId("btn-sheet-password-help")?.addEventListener("click", () => setPasswordHelpMode(!state.passwordHelpActive));
        byId("btn-sheet-password-apply")?.addEventListener("click", () => void confirmPassword());
        bindEnter("sheet-password-input", confirmPassword);
        const pwdDlg = byId("sheet-password-dialog");
        const onPwdClose = () => {
          setPasswordHelpMode(false);
          kit.setVal("sheet-password-input", "");
          state.pending?.(false);
        };
        pwdDlg?.addEventListener("close", onPwdClose);
        for (const closer of pwdDlg?.querySelectorAll?.("[data-dialog-close]") || []) {
          closer.addEventListener("click", onPwdClose);
        }
      });
      layoutApi.onChange(["protect"], refreshMenu);
      guard.onWorkbookChange(refreshMenu);
      refreshMenu();
    }

    const actions = {
      "sheet-protect": toggleSheet,
      "workbook-protect": toggleWorkbook,
    };
    return { actions, bind, refreshMenu, askPassword, checkPassword, hashPassword, step, readPassword, syncPasswordFields, clearFields, MESSAGES };
  }

  host.__CONSORSOFFICE_CREATE_SHEET_PROTECT_UI__ = createSheetProtectUi;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
