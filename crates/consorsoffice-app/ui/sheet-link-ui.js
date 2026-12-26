// The hyperlink dialog of the sheet window and what a click on a link cell does (PD-218).
//
// The dialog is the reference editor's hyperlink dialog (표시할 텍스트, 연결 대상 with its tabs, 넣기 / 고치기) with the
// targets of the Korean spreadsheet help: 웹 주소 and 현재 문서 (입력 > 하이퍼링크: 연결 대상 현재 문서 · 웹 주소 ·
// 전자 우편 주소, 넣기), whose 시트 and 셀 참조 follow the help's 이 문서에 배치 (셀 참조, 정의된 이름). A mail address goes
// in the 웹 주소 field, as in the document editor. A link cell opens on a click (the help: one click of the left button
// follows the link, holding the button down selects the cell instead); a cell that is part of a larger selection or
// clicked with a modifier only selects. Applying and removing are one undo step each and go through the cell writer, so
// the protection of the sheet decides (the flag 하이퍼링크 삽입 and the lock of the cell). Ctrl+K opens the dialog (`ribbon-catalog.js` shortcut table).
(function (host) {
  "use strict";

  // Holding the button down this long (ms) or moving the pointer this far (px) selects the cell instead of following it.
  const HOLD_MS = 500;
  const DRAG_PX = 4;
  const MESSAGES = {
    address: "허용되지 않는 주소",
    reference: "셀 참조가 올바르지 않음",
    missing: "연결 대상 없음",
    failed: "열지 못함",
    nothing: "넣을 칸 없음",
    filled: "채운 칸에는 넣을 수 없음",
  };
  // PD-1040: the email tab's 제목(U) field splits from and appends to a mailto target's subject query.
  const MAIL_UNSAFE_RE = /[\s\u007f-\u009f]/;

  function encodeMailSubject(raw) {
    let out = "";
    for (const ch of String(raw ?? "")) {
      const cp = ch.codePointAt(0);
      if (cp >= 0x80 && !MAIL_UNSAFE_RE.test(ch)) out += cp >= 0xd800 && cp <= 0xdfff ? "%EF%BF%BD" : ch;
      else out += encodeURIComponent(ch);
    }
    return out;
  }

  function splitMailto(target) {
    const rest = String(target ?? "").replace(/^mailto:/i, "");
    const cut = rest.indexOf("?");
    if (cut < 0) return { address: rest, subject: "" };
    const address = rest.slice(0, cut);
    let subject = "";
    for (const field of rest.slice(cut + 1).split("&")) {
      const eq = field.indexOf("=");
      if ((eq < 0 ? field : field.slice(0, eq)).toLowerCase() !== "subject") continue;
      const value = eq < 0 ? "" : field.slice(eq + 1);
      try {
        subject = decodeURIComponent(value.replaceAll("+", " "));
      } catch {
        subject = value;
      }
    }
    return { address, subject };
  }

  function createSheetLinkUi(deps) {
    const {
      document, sheetDataStore, getActiveSheetName, getSelection, getRange, selectRange, switchSheet, commitIfEditing,
      focusAnchor, snapshotDomSheetCells, applyCellEdits, gridUtils, sheetStoreHelpers, sheetHistory,
    } = deps;
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(document);
    const links = host.__CONSORSOFFICE_SHEET_LINK__;
    const names = host.__CONSORSOFFICE_SHEET_NAMES__;
    const byId = (id) => document.getElementById(id);
    const state = { ref: "", sheet: "", entry: null, tab: "web" };

    function say(text) {
      const fb = byId("status-command-feedback");
      if (fb) fb.textContent = text;
    }

    const sheetKeys = () => Object.keys(sheetDataStore);
    const sameSheet = (a, b) => names.fold(a) === names.fold(b);

    // ---- following a link ----------------------------------------------------------------------------------

    // Selects `at` ({ r1, c1, r2, c2 }, sheet optional) on its sheet; false when the sheet is not in the workbook.
    async function jump(at, fallbackSheet) {
      const sheet = sheetKeys().find((key) => sameSheet(key, at.sheet ?? fallbackSheet));
      if (!sheet) return false;
      if (host.__CONSORSOFFICE_SHEET_LAYOUT__?.hiddenOf?.(sheet) === true) return false;
      if (sheet !== getActiveSheetName()) await switchSheet(sheet);
      selectRange(at);
      return true;
    }

    // The place an in-workbook target names: `Sheet1!B2:C3`, `B2` (on the sheet the link is on) or a defined name.
    async function followInternal(target, from) {
      const location = links.locationOf(target);
      const qualified = names.parseRange(location);
      if (qualified) return jump(qualified, from);
      const bare = names.parseAddress(location);
      if (bare) return jump(bare, from);
      const def = names.find(location, from);
      const at = def ? names.parseRange(def.refersTo) : null;
      return at ? jump(at, from) : false;
    }

    // Opens an address in the system's browser or mail program through the shell's own command, which applies the
    // same policy again; outside the shell (the preview server) the page opens it.
    async function openExternal(target) {
      const bridge = host.__CONSORSOFFICE_DESKTOP_BRIDGE__;
      if (bridge?.isAvailable?.()) {
        await bridge.openLink(target);
        return true;
      }
      return Boolean(host.open?.(target, "_blank", "noopener,noreferrer"));
    }

    // Follows the link of a cell on `sheet`; says what went wrong on the status line.
    async function follow(link, sheet) {
      const target = links.normalizeTarget(link?.target);
      if (target === null) {
        say(MESSAGES.address);
        return false;
      }
      try {
        const done = links.isInternal(target) ? await followInternal(target, sheet) : await openExternal(target);
        if (!done) say(links.isInternal(target) ? MESSAGES.missing : MESSAGES.failed);
        return done;
      } catch {
        say(MESSAGES.failed);
        return false;
      }
    }

    // Follows the HYPERLINK formula of a cell or spilled child (PD-223, PD-236): the engine evaluates the address, and it goes
    // through the same policy and opening as a cell link.
    async function followFormula(ref, sheet) {
      const map = snapshotDomSheetCells();
      sheetDataStore[sheet] = map;
      const entry = map[ref];
      const anchorRef = entry?.spillOf || ref;
      const anchorEntry = map[anchorRef];
      const formula = anchorEntry?.formula || "";
      if (!links.isHyperlinkFormula(entry) && !(entry?.spillOf && links.isHyperlinkFormula(anchorEntry))) return false;
      try {
        const answer = await sheetStoreHelpers.linkTarget(sheetDataStore, sheet, ref, formula, anchorRef !== ref ? anchorRef : "");
        if (typeof answer?.target === "string") return follow({ target: answer.target }, sheet);
        if (answer?.none !== true) say(MESSAGES.failed);
      } catch {
        say(MESSAGES.failed);
      }
      return false;
    }

    // ---- a click on a link cell ----------------------------------------------------------------------------

    let press = null;

    function onMouseDown(ev) {
      const td = ev.target?.closest?.("#pane-sheet td[data-link]");
      press = td && ev.button === 0 && !ev.shiftKey && !ev.ctrlKey && !ev.metaKey && !ev.altKey
        ? { td, at: ev.timeStamp, x: ev.clientX, y: ev.clientY }
        : null;
    }

    function onClick(ev) {
      const down = press;
      press = null;
      const td = ev.target?.closest?.("#pane-sheet td[data-link]");
      if (!down || down.td !== td || ev.button !== 0 || td.classList.contains("editing")) return;
      if (ev.timeStamp - down.at >= HOLD_MS || Math.hypot(ev.clientX - down.x, ev.clientY - down.y) > DRAG_PX) return;
      const rg = getRange();
      if (rg.r1 !== rg.r2 || rg.c1 !== rg.c2 || gridUtils.refOf(rg.r1, rg.c1) !== td.dataset.cell) return;
      if (td.dataset.link === "formula") void followFormula(td.dataset.cell, getActiveSheetName());
      else void follow(td._link, getActiveSheetName());
    }

    // The AutoCorrect rule for a text typed into a cell (PD-223): an address typed as the whole text becomes a link when the
    // entry is done, as a history step of its own after the entry's, so that one undo takes the link away and keeps the text
    // and a second one takes the entry back. `replace` lets the typed address take the place of the link the cell has; a
    // sheet that does not allow 하이퍼링크 삽입 keeps the text as typed, quietly. It works on the model the entry has just
    // been written to and never waits for the work queue (the entry's recalculation is still in it).
    function autoLink(sheet, ref, replace) {
      const entry = sheetDataStore[sheet]?.[ref];
      const target = !entry || entry.formula || host.__CONSORSOFFICE_SHEET_SPILL__?.isChild(entry) ? null : links.autoTarget(entry.value);
      if (target === null || (entry.link && (!replace || entry.link.target === target))) return false;
      const guard = host.__CONSORSOFFICE_SHEET_PROTECT__;
      const link = links.make(target, "");
      const at = gridUtils.parseRef(ref);
      if (!link || !at || (guard && !(guard.allows(sheet, "insertHyperlinks") && guard.cellEditable(sheet, at.row, at.col, entry.style)))) return false;
      const change = sheetHistory.begin({ sheet, refs: [ref], sync: false });
      const next = { ...entry, link };
      sheetDataStore[sheet][ref] = next;
      sheetHistory.commit(change, { compact: false });
      const td = sheet === getActiveSheetName() ? document.querySelector('#pane-sheet td[data-cell="' + ref + '"]') : null;
      if (td) links.paint(td, link, next);
      return true;
    }

    // ---- the dialog ----------------------------------------------------------------------------------------

    // Every tab has its own 표시할 텍스트 field in the reference; they hold the same text.
    const labelInputs = () => ["sheet-link-text", "sheet-link-current-label", "sheet-link-email-label"].map(byId).filter(Boolean);
    const activeLabel = () =>
      state.tab === "doc" ? byId("sheet-link-current-label") : state.tab === "email" ? byId("sheet-link-email-label") : byId("sheet-link-text");
    function setLabels(value, disabled) {
      for (const el of labelInputs()) {
        el.value = value;
        if (disabled !== undefined) el.disabled = disabled;
      }
    }
    function syncLabels(source) {
      const value = source?.value ?? "";
      for (const el of labelInputs()) if (el !== source) el.value = value;
    }

    // 확인 needs a target depending on the tab; the web globe follows an address it may open.
    function refreshButtons() {
      const address = kit.val("sheet-link-address");
      const email = kit.val("sheet-link-email-address");
      const apply = byId("btn-sheet-link-apply");
      const preview = byId("btn-sheet-link-preview");
      const value = state.tab === "doc" ? kit.val("sheet-link-ref") : state.tab === "email" ? email : address;
      if (apply) apply.disabled = value.trim() === "";
      const target = links.normalizeTarget(email || address);
      if (preview) preview.disabled = state.tab !== "web" || target === null || links.isInternal(target);
    }

    function showTab(tab) {
      state.tab = tab === "doc" || tab === "email" ? tab : "web";
      for (const name of ["web", "doc", "email"]) {
        const on = name === state.tab;
        const button = byId("sheet-link-tab-" + name);
        button?.classList.toggle("active", on);
        button?.setAttribute("aria-selected", on ? "true" : "false");
        button?.setAttribute("tabindex", on ? "0" : "-1");
        const pane = byId("sheet-link-pane-" + name);
        if (pane) pane.hidden = !on;
      }
      refreshButtons();
    }

    function fillSheets(current) {
      const select = byId("sheet-link-sheet");
      if (!select) return;
      select.replaceChildren();
      for (const key of sheetKeys()) {
        const option = document.createElement("option");
        option.value = key;
        option.textContent = key;
        select.appendChild(option);
      }
      kit.setSelect("sheet-link-sheet", current);
      const list = byId("sheet-link-list");
      if (!list) return;
      const items = [];
      for (const key of sheetKeys()) items.push({ kind: "sheet", value: key, label: key, selected: sameSheet(key, current) });
      for (const def of names?.visibleFor?.(state.sheet) || []) items.push({ kind: "name", value: def.name, label: def.name, selected: false });
      list.replaceChildren(
        ...items.map((item) => {
          const li = document.createElement("li");
          li.setAttribute("role", "option");
          li.setAttribute("aria-selected", item.selected ? "true" : "false");
          li.dataset.kind = item.kind;
          li.dataset.value = item.value;
          li.textContent = item.label;
          return li;
        })
      );
    }

    // The 현재 문서 fields for an in-workbook location: the sheet and what follows it (a cell reference or a name).
    function splitLocation(location, own) {
      const at = names.parseRange(location);
      if (at) {
        const sheet = sheetKeys().find((key) => sameSheet(key, at.sheet)) ?? own;
        return { sheet, ref: location.slice(location.lastIndexOf("!") + 1).replaceAll("$", "") };
      }
      return { sheet: own, ref: location };
    }

    // The active cell, read from the live sheet: what a dialog, a removal or a click works on.
    function loadCell() {
      commitIfEditing();
      const sheet = getActiveSheetName();
      const map = snapshotDomSheetCells();
      sheetDataStore[sheet] = map;
      const sel = getSelection();
      const ref = gridUtils.refOf(sel.ar, sel.ac);
      Object.assign(state, { ref, sheet, entry: map[ref] ?? null });
      return state;
    }

    // The dialog for the active cell: empty for a new link, filled for the cell's own.
    function open() {
      const { sheet, ref, entry } = loadCell();
      // A cell an array filled holds a result, not input (PD-217): a link would turn it into input and block the array.
      if (host.__CONSORSOFFICE_SHEET_SPILL__?.isChild(entry)) {
        say(MESSAGES.filled);
        return false;
      }
      const link = links.of(entry);
      const internal = link ? links.isInternal(link.target) : false;
      const mail = Boolean(link && !internal && /^mailto:/i.test(link.target));
      const mailParts = mail ? splitMailto(link.target) : { address: "", subject: "" };
      const place = internal ? splitLocation(links.locationOf(link.target), sheet) : { sheet, ref: "" };
      setLabels(entry ? String(entry.value || "") : "", Boolean(entry?.formula));
      kit.setVal("sheet-link-address", link && !internal && !mail ? link.target : "");
      kit.setVal("sheet-link-email-address", mailParts.address);
      kit.setVal("sheet-link-email-subject", mailParts.subject);
      fillSheets(place.sheet);
      kit.setVal("sheet-link-ref", place.ref);
      showTab(internal ? "doc" : mail ? "email" : "web");
      kit.note("sheet-link-status", "");
      refreshButtons();
      byId("sheet-link-dialog-title").textContent = link ? "하이퍼링크 편집" : "하이퍼링크 삽입";
      byId("btn-sheet-link-apply").textContent = "확인";
      const remove = byId("btn-sheet-link-remove");
      if (remove) remove.hidden = !link;
      kit.openDialog("sheet-link-dialog");
      byId(internal ? "sheet-link-ref" : mail ? "sheet-link-email-address" : "sheet-link-address")?.focus?.();
      return true;
    }

    // The in-workbook target the 현재 문서 fields name, or null: a cell reference on the chosen sheet, or a defined name.
    function internalTargetOf(sheet, text) {
      const typed = String(text ?? "").trim();
      const at = names.parseAddress(typed);
      if (at) return links.internalTarget(sheet, at);
      const def = typed ? names.find(typed, sheet) : null;
      return def ? "#" + def.name : null;
    }

    function mailTargetOf(address, subject) {
      const base = host.__CONSORSOFFICE_DOC_LINK__?.normalizeEmail?.(address) ?? links.normalizeTarget(address);
      if (base === null || !/^mailto:/i.test(base)) return null;
      const parsed = splitMailto(base);
      const typed = String(subject ?? "").trim();
      const chosen = typed !== "" ? typed : parsed.subject;
      return chosen === "" ? "mailto:" + parsed.address : "mailto:" + parsed.address + "?subject=" + encodeMailSubject(chosen);
    }

    // The address the dialog holds, or null with the reason on the status line.
    function chosenTarget() {
      const inside = state.tab === "doc";
      const mailto = state.tab === "email";
      const raw = inside
        ? internalTargetOf(kit.val("sheet-link-sheet") || state.sheet, kit.val("sheet-link-ref"))
        : mailto
          ? mailTargetOf(kit.val("sheet-link-email-address"), kit.val("sheet-link-email-subject"))
          : links.normalizeTarget(kit.val("sheet-link-address"));
      const kept = raw === null ? null : links.normalizeTarget(raw);
      if (kept === null || links.isInternal(kept) !== inside || (mailto && !/^mailto:/i.test(kept))) {
        kit.note("sheet-link-status", inside ? MESSAGES.reference : MESSAGES.address);
        return null;
      }
      return kept;
    }

    function textOf(target) {
      const typed = activeLabel()?.value ?? "";
      if (typed !== "" || state.entry?.formula) return typed;
      return links.isInternal(target) ? links.locationOf(target) : target;
    }

    async function apply() {
      const target = chosenTarget();
      if (target === null) return false;
      const guard = host.__CONSORSOFFICE_SHEET_PROTECT__;
      if (guard && !guard.guardAction(state.sheet, "insertHyperlinks")) return false;
      const link = links.make(target, state.entry?.link?.tip);
      const formula = state.entry?.formula || "";
      const value = formula ? state.entry.value || "" : textOf(target);
      kit.closeDialog("sheet-link-dialog");
      const done = await applyCellEdits([{ ref: state.ref, value, formula, link }], state.entry?.link ? "하이퍼링크 고침" : "하이퍼링크");
      focusAnchor();
      return done;
    }

    async function remove() {
      const guard = host.__CONSORSOFFICE_SHEET_PROTECT__;
      kit.closeDialog("sheet-link-dialog");
      const { sheet, ref, entry } = loadCell();
      if (guard && !guard.guardAction(sheet, "insertHyperlinks")) return false;
      if (!entry?.link) {
        say(MESSAGES.nothing);
        return false;
      }
      const done = await applyCellEdits([{ ref, value: entry.value || "", formula: entry.formula || "", link: null }], "하이퍼링크 제거");
      focusAnchor();
      return done;
    }

    function bind() {
      const viewport = byId("sheet-viewport");
      viewport?.addEventListener("mousedown", onMouseDown, true);
      viewport?.addEventListener("click", onClick);
      const bindDialog = () => {
        byId("btn-sheet-link-apply")?.addEventListener("click", () => void apply());
        byId("btn-sheet-link-remove")?.addEventListener("click", () => void remove());
        for (const tab of ["web", "doc", "email"]) byId("sheet-link-tab-" + tab)?.addEventListener("click", () => showTab(tab));
        byId("btn-sheet-link-preview")?.addEventListener("click", () => {
          const target = links.normalizeTarget(kit.val("sheet-link-address"));
          if (target !== null && !links.isInternal(target)) void follow({ target }, state.sheet);
        });
        byId("sheet-link-list")?.addEventListener("click", (ev) => {
          const li = ev.target?.closest?.("li[data-kind]");
          if (!li) return;
          if (li.dataset.kind === "sheet") {
            kit.setSelect("sheet-link-sheet", li.dataset.value);
            for (const item of byId("sheet-link-list").children) item.setAttribute("aria-selected", item === li ? "true" : "false");
          } else {
            kit.setVal("sheet-link-ref", li.dataset.value);
          }
          refreshButtons();
        });
        for (const id of ["sheet-link-address", "sheet-link-ref", "sheet-link-email-address", "sheet-link-email-subject"]) byId(id)?.addEventListener("input", refreshButtons);
        for (const el of labelInputs()) el.addEventListener("input", () => syncLabels(el));
        for (const id of ["sheet-link-address", "sheet-link-ref", "sheet-link-email-address", "sheet-link-email-subject", "sheet-link-text", "sheet-link-current-label", "sheet-link-email-label"]) {
          byId(id)?.addEventListener("keydown", (ev) => {
            if (ev.key !== "Enter") return;
            ev.preventDefault();
            void apply();
          });
        }
      };
      const lazy = host.__CONSORSOFFICE_DIALOG_LAZY__;
      if (lazy?.onHydrate) lazy.onHydrate("sheet-link-dialog", bindDialog, document);
      else bindDialog();
    }

    return { open, follow, autoLink, apply, remove, bind, actions: { "link-remove": remove } };
  }

  host.__CONSORSOFFICE_CREATE_SHEET_LINK_UI__ = createSheetLinkUi;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
