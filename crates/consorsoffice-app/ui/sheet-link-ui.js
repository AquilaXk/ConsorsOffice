// The hyperlink dialog of the sheet window and what a click on a link cell does (PD-218).
//
// The dialog is the reference editor's hyperlink dialog (표시할 텍스트, 연결 대상 with its tabs, 넣기 / 고치기) with the
// targets of the Korean spreadsheet help: 웹 주소 and 현재 문서 (입력 > 하이퍼링크: 연결 대상 현재 문서 · 웹 주소 ·
// 전자 우편 주소, 넣기), whose 시트 and 셀 참조 follow the help's 이 문서에 배치 (셀 참조, 정의된 이름). A mail address goes
// in the 웹 주소 field, as in the document editor. A new document (새 문서 만들기, PD-1071, PD-1085) is created as a blank
// document of the requested supported format (defaulting to XLSX when no extension is typed) in a location the user picks
// in the shell and linked with its `file:///` address. A link cell opens on a click (the help: one
// click of the left button follows the link, holding the button down selects the cell instead); a cell that is part of a
// larger selection or clicked with a modifier only selects. Applying and removing are one undo step each and go through
// the cell writer, so the protection of the sheet decides (the flag 하이퍼링크 삽입 and the lock of the cell). Ctrl+K
// opens the dialog (`ribbon-catalog.js` shortcut table).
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
    newName: "새 문서 이름을 입력하세요",
    create: "새 문서를 만들지 못했습니다",
    pickFile: "파일을 선택할 수 없습니다",
  };
  // PD-1040: the email tab's 제목(U) field splits from and appends to a mailto target's subject query.
  const MAIL_UNSAFE_RE = /[\s\u007f-\u009f]/;
  // PD-1071, PD-1085: align the dialog's 최근 lists with the reference app's caps (25 typed email/web URLs, 50 recent files).
  const RECENT_LIMITS = Object.freeze({
    emails: 25,
    pages: 25,
    files: 50,
  });
  const recentLimitOf = (kind) => RECENT_LIMITS[kind] ?? 25;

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
    const state = { ref: "", sheet: "", entry: null, tab: "web", tip: "", newFolder: "", place: "folder", lookin: "" };
    const bookmarkBound = new WeakSet();
    const RECENT = {
      emails: { key: "consorsoffice.sheet.recentLinkEmails", accepts: (target) => /^mailto:/i.test(target) },
      pages: { key: "consorsoffice.sheet.recentLinkPages", accepts: (target) => /^https?:\/\//i.test(target) },
      files: { key: "consorsoffice.sheet.recentLinkFiles", accepts: (target) => links.isFileTarget(target) },
    };
    const sessionRecent = { emails: [], pages: [], files: [] };

    function say(text) {
      const fb = byId("status-command-feedback");
      if (fb) fb.textContent = text;
    }

    function recentKind(target) {
      if (typeof target !== "string") return "";
      if (/^mailto:/i.test(target)) return "emails";
      if (links.isFileTarget(target)) return "files";
      if (/^https?:\/\//i.test(target)) return "pages";
      return "";
    }

    // A recent entry is a normalized target of its list's kind; anything else (and duplicates) is dropped.
    function cleanRecent(kind, items) {
      const rule = RECENT[kind];
      if (!rule || !Array.isArray(items)) return [];
      const limit = recentLimitOf(kind);
      const out = [];
      for (const item of items) {
        if (typeof item !== "string") continue;
        const kept = links.normalizeTarget(item.trim());
        if (kept !== null && rule.accepts(kept) && !out.includes(kept)) out.push(kept);
        if (out.length >= limit) break;
      }
      return out;
    }

    function readRecent(kind) {
      const session = sessionRecent[kind];
      try {
        const storage = host.localStorage;
        if (!storage) return session.slice();
        const raw = storage.getItem(RECENT[kind].key);
        return raw === null ? session.slice() : cleanRecent(kind, JSON.parse(raw));
      } catch {
        return session.slice();
      }
    }

    function storeRecent(kind, next) {
      sessionRecent[kind] = next;
      try {
        host.localStorage?.setItem(RECENT[kind].key, JSON.stringify(next));
      } catch {
        // 저장소가 막히면 이번 창에서만 기억한다.
      }
      return next;
    }

    function rememberRecent(target) {
      const kind = recentKind(target);
      if (!kind) return;
      const clean = cleanRecent(kind, [target])[0];
      if (!clean) return;
      storeRecent(kind, [clean, ...readRecent(kind).filter((item) => item !== clean)].slice(0, recentLimitOf(kind)));
    }

    function forgetRecent(kind, target) {
      return storeRecent(kind, readRecent(kind).filter((item) => item !== target));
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
    // same policy again; a local `file:` link of a new document opens in its own document window through the shell.
    // Outside the shell (the preview server) the page opens a web or mail address and has no opener for a local file.
    async function openExternal(target) {
      const bridge = host.__CONSORSOFFICE_DESKTOP_BRIDGE__;
      if (bridge?.isAvailable?.()) {
        if (links.isFileTarget(target)) {
          if (typeof bridge.openFileLink !== "function") return false;
          await bridge.openFileLink(target);
        } else {
          await bridge.openLink(target);
        }
        return true;
      }
      if (links.isFileTarget(target)) return false;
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
        if (done) rememberRecent(target);
        else say(links.isInternal(target) ? MESSAGES.missing : MESSAGES.failed);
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
    const labelInputs = () => ["sheet-link-text", "sheet-link-current-label", "sheet-link-new-label", "sheet-link-email-label"].map(byId).filter(Boolean);
    const activeLabel = () =>
      state.tab === "doc"
        ? byId("sheet-link-current-label")
        : state.tab === "new"
          ? byId("sheet-link-new-label")
          : state.tab === "email"
            ? byId("sheet-link-email-label")
            : byId("sheet-link-text");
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
      const newName = kit.val("sheet-link-new-name");
      const apply = byId("btn-sheet-link-apply");
      const preview = byId("btn-sheet-link-preview");
      const value =
        state.tab === "doc"
          ? kit.val("sheet-link-ref")
          : state.tab === "new"
            ? newName
            : state.tab === "email"
              ? email
              : address;
      if (apply) apply.disabled = value.trim() === "";
      const target = links.normalizeTarget(email || address);
      if (preview) preview.disabled = state.tab !== "web" || target === null || links.isInternal(target) || links.isFileTarget(target);
    }

    function showTab(tab) {
      state.tab = tab === "doc" || tab === "new" || tab === "email" ? tab : "web";
      for (const name of ["web", "doc", "new", "email"]) {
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
      const items = [{ kind: "group", label: "셀 참조" }];
      for (const key of sheetKeys()) items.push({ kind: "sheet", value: key, label: key, selected: sameSheet(key, current) });
      const defined = names?.visibleFor?.(state.sheet) || [];
      if (defined.length > 0) {
        items.push({ kind: "group", label: "정의된 이름" });
        for (const def of defined) items.push({ kind: "name", value: def.name, label: def.name, selected: false });
      }
      list.replaceChildren(
        ...items.map((item) => {
          const li = document.createElement("li");
          if (item.kind === "group") {
            li.className = "sheet-link-group";
            li.setAttribute("role", "presentation");
            li.textContent = item.label;
            return li;
          }
          li.setAttribute("role", "option");
          li.setAttribute("aria-selected", item.selected ? "true" : "false");
          li.dataset.kind = item.kind;
          li.dataset.value = item.value;
          li.textContent = item.label;
          return li;
        })
      );
    }

    // The folder part of a plain local `file:` target (`Users/me` of `file:///Users/me/Report.xlsx`).
    function folderOf(target) {
      if (!links.isFileTarget(target)) return "";
      const rest = String(target).slice(8);
      const cut = rest.lastIndexOf("/");
      return cut > 0 ? rest.slice(0, cut) : "";
    }

    // The combo shows the shortest tail of the folder path that no other offered folder shares
    // (`보고서` instead of `/Users/aquila/Documents/보고서`), so a folder name fits without an ellipsis.
    function folderLabel(folder, folders = [folder]) {
      if (folder === "") return "현재 폴더";
      let decoded = folder;
      try {
        decoded = folder.split("/").map((part) => decodeURIComponent(part)).join("/");
      } catch {
        decoded = folder;
      }
      const parts = decoded.split("/").filter(Boolean);
      if (parts.length === 0) return "/";
      const label = (count) => parts.slice(-count).join("/");
      for (let count = 1; count <= parts.length; count += 1) {
        const candidate = label(count);
        if (!folders.some((other) => other !== folder && folderTail(other, count) === candidate)) return candidate;
      }
      return decoded;
    }

    function folderTail(folder, count) {
      let decoded = folder;
      try {
        decoded = folder.split("/").map((part) => decodeURIComponent(part)).join("/");
      } catch {
        decoded = folder;
      }
      return decoded.split("/").filter(Boolean).slice(-count).join("/");
    }

    function recentFolders(files) {
      const out = [];
      for (const target of files) {
        const folder = folderOf(target);
        if (!out.includes(folder)) out.push(folder);
      }
      return out;
    }

    // The recent lists: the stored targets of each kind, newest first. The web tab shows them in the
    // places tree of 찾는 위치: 현재 폴더 (files of the chosen folder), 열어 본 웹 페이지, 최근에 사용한 파일.
    const RECENT_LISTS = [["sheet-link-email-recent", "emails"]];

    function fillRecent() {
      for (const [id, kind] of RECENT_LISTS) {
        const list = byId(id);
        if (!list) continue;
        list.replaceChildren(
          ...readRecent(kind).map((target) => {
            const li = document.createElement("li");
            li.setAttribute("role", "option");
            li.setAttribute("aria-selected", "false");
            li.dataset.value = target;
            li.textContent = target;
            return li;
          })
        );
      }
      fillLookin();
      fillPlaces();
    }

    function fillLookin() {
      const select = byId("sheet-link-lookin");
      if (!select) return;
      const folders = recentFolders(readRecent("files"));
      if (state.lookin !== "" && !folders.includes(state.lookin)) folders.unshift(state.lookin);
      select.replaceChildren();
      if (folders.length === 0) {
        const option = document.createElement("option");
        option.value = "";
        option.textContent = "현재 폴더";
        select.appendChild(option);
        state.lookin = "";
      } else {
        for (const folder of folders) {
          const option = document.createElement("option");
          option.value = folder;
          option.textContent = folderLabel(folder, folders);
          select.appendChild(option);
        }
        if (!folders.includes(state.lookin)) state.lookin = folders[0];
      }
      kit.setSelect("sheet-link-lookin", state.lookin);
    }

    function placeEntries() {
      if (state.place === "pages") return readRecent("pages");
      if (state.place === "files") return readRecent("files");
      return readRecent("files").filter((target) => folderOf(target) === state.lookin);
    }

    function fillPlaces() {
      const cats = byId("sheet-link-web-places");
      if (cats) {
        for (const button of cats.querySelectorAll(".sheet-link-place-cat")) {
          const on = button.dataset.place === state.place;
          button.classList.toggle("active", on);
          button.setAttribute("aria-selected", on ? "true" : "false");
          button.setAttribute("tabindex", on ? "0" : "-1");
        }
      }
      const list = byId("sheet-link-web-entries");
      if (!list) return;
      list.replaceChildren(
        ...placeEntries().map((target) => {
          const li = document.createElement("li");
          li.setAttribute("role", "option");
          li.setAttribute("aria-selected", "false");
          li.dataset.value = target;
          li.textContent = target;
          return li;
        })
      );
    }

    function showPlace(place) {
      state.place = place === "pages" || place === "files" ? place : "folder";
      fillPlaces();
    }

    function optionsOf(list) {
      return Array.from(list?.children || []).filter(
        (item) => item.nodeType === 1 && (item.hasAttribute?.("data-kind") || item.hasAttribute?.("data-value"))
      );
    }

    function selectOption(list, chosen) {
      for (const item of list.children) item.setAttribute("aria-selected", item === chosen ? "true" : "false");
    }

    // Arrow keys, Home/End, Enter/Space and Delete/Backspace of a listbox: the selection follows the keyboard and a chosen
    // option fills the dialog's fields at once; a recent list also forgets its selected entry on Delete or Backspace.
    function bindListKeys(list, { pick, remove }) {
      if (!list) return;
      list.addEventListener("keydown", (ev) => {
        const items = optionsOf(list);
        if (items.length === 0) return;
        const key = ev.key;
        if (key === "ArrowDown" || key === "ArrowUp" || key === "Home" || key === "End") {
          const at = items.findIndex((item) => item.getAttribute("aria-selected") === "true");
          const step = key === "ArrowDown" ? 1 : key === "ArrowUp" ? -1 : 0;
          const index = key === "Home" ? 0 : key === "End" ? items.length - 1 : at < 0 ? (step > 0 ? 0 : items.length - 1) : Math.min(items.length - 1, Math.max(0, at + step));
          ev.preventDefault?.();
          selectOption(list, items[index]);
          items[index].scrollIntoView?.({ block: "nearest" });
          items[index].focus?.();
          pick?.(items[index]);
          return;
        }
        if (key === "Enter" || key === " ") {
          const current = items.find((item) => item.getAttribute("aria-selected") === "true");
          if (!current) return;
          ev.preventDefault?.();
          pick?.(current);
          return;
        }
        if ((key === "Delete" || key === "Backspace") && remove) {
          const current = items.find((item) => item.getAttribute("aria-selected") === "true");
          if (!current) return;
          ev.preventDefault?.();
          remove(current);
        }
      });
    }

    function removeRecentOption(list, kind, li) {
      const items = optionsOf(list);
      const at = items.indexOf(li);
      forgetRecent(kind, li.dataset.value);
      fillRecent();
      const left = optionsOf(list);
      if (left.length === 0) return;
      const next = left[Math.min(Math.max(at, 0), left.length - 1)];
      selectOption(list, next);
      next.focus?.();
    }

    // Delete or Backspace of a recent entry in the places tree: 현재 폴더 entries are kept, the two
    // recent categories forget the chosen target and keep a neighbour selected.
    function removePlaceEntry(list, li) {
      const kind = state.place === "pages" ? "pages" : state.place === "files" ? "files" : null;
      if (!kind) return;
      const items = optionsOf(list);
      const at = items.indexOf(li);
      forgetRecent(kind, li.dataset.value);
      if (kind === "files") fillLookin();
      fillPlaces();
      const left = optionsOf(list);
      if (left.length === 0) return;
      const next = left[Math.min(Math.max(at, 0), left.length - 1)];
      selectOption(list, next);
      next.focus?.();
    }

    // 책갈피(O)…: the small dialog that lists the workbook's defined names for the web tab's address
    // (`#Name`); confirming puts that in-workbook target into 주소(E) and 확인 links it.
    function openBookmark() {
      const valueOf = () => {
        const list = byId("sheet-link-bookmark-list");
        if (!list) return null;
        const items = optionsOf(list);
        return (items.find((li) => li.getAttribute("aria-selected") === "true") || items[0])?.dataset.value ?? null;
      };
      void kit.modal("sheet-link-bookmark-dialog", "btn-sheet-link-bookmark-ok", valueOf, null, () => {
        const list = byId("sheet-link-bookmark-list");
        if (!list) return;
        const defined = names?.visibleFor?.(state.sheet) || [];
        list.replaceChildren(
          ...defined.map((def) => {
            const li = document.createElement("li");
            li.setAttribute("role", "option");
            li.setAttribute("aria-selected", "false");
            li.dataset.value = def.name;
            li.textContent = def.name;
            return li;
          })
        );
        const note = byId("sheet-link-bookmark-note");
        if (note) note.hidden = defined.length > 0;
        const ok = byId("btn-sheet-link-bookmark-ok");
        if (ok) ok.disabled = defined.length === 0;
        if (!bookmarkBound.has(list)) {
          bookmarkBound.add(list);
          list.addEventListener("click", (ev) => {
            const li = ev.target?.closest?.("li[data-value]");
            if (li) selectOption(list, li);
          });
          bindListKeys(list, { pick: (li) => selectOption(list, li) });
        }
        const first = optionsOf(list)[0];
        if (first) {
          first.setAttribute("aria-selected", "true");
          first.focus?.();
        } else list.focus?.();
      }).then((name) => {
        if (!name) return;
        kit.setVal("sheet-link-address", "#" + String(name));
        refreshButtons();
        byId("sheet-link-address")?.focus?.();
      });
    }

    // 한 수준 위로: moves 찾는 위치 to the parent of the chosen folder when it has one.
    function upFolder() {
      const cut = String(state.lookin).lastIndexOf("/");
      if (cut <= 0) return;
      state.lookin = state.lookin.slice(0, cut);
      fillLookin();
      fillPlaces();
    }

    // 파일 위치 찾기: the shell picks an existing local file and answers its `file:` link target and name;
    // 주소(E) takes the target and an empty 표시할 텍스트(T) takes the file name.
    async function pickExistingFile() {
      const bridge = host.__CONSORSOFFICE_DESKTOP_BRIDGE__;
      if (!bridge?.isAvailable?.() || typeof bridge.pickFileLink !== "function") {
        kit.note("sheet-link-status", MESSAGES.pickFile);
        return;
      }
      let picked;
      try {
        picked = await bridge.pickFileLink();
      } catch {
        picked = null;
      }
      if (!picked || picked.status === "cancelled") return;
      if (picked.status !== "chosen" || typeof picked.target !== "string") {
        kit.note("sheet-link-status", MESSAGES.failed);
        return;
      }
      const target = links.normalizeTarget(picked.target);
      if (target === null || !links.isFileTarget(target)) {
        kit.note("sheet-link-status", MESSAGES.address);
        return;
      }
      kit.setVal("sheet-link-address", target);
      state.lookin = folderOf(target);
      state.place = "folder";
      fillRecent();
      const label = activeLabel();
      if (label && String(label.value ?? "").trim() === "") {
        label.value = typeof picked.name === "string" ? picked.name : "";
        syncLabels(label);
      }
      refreshButtons();
      kit.note("sheet-link-status", "");
      byId("sheet-link-address")?.focus?.();
    }

    // 화면 설명(P)…: the small dialog that edits the link's screen tip (255 characters at most).
    function openTip() {
      void kit.modal("sheet-link-tip-dialog", "btn-sheet-link-tip-ok", () => kit.val("sheet-link-tip-text"), null, () => {
        const input = byId("sheet-link-tip-text");
        if (!input) return;
        input.value = state.tip;
        input.focus?.();
        input.select?.();
      }).then((value) => {
        if (value === null || value === undefined) return;
        state.tip = String(value);
      });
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
      state.tip = link?.tip ?? "";
      state.newFolder = "";
      const external = link && !internal && !mail ? link.target : "";
      state.lookin = links.isFileTarget(external) ? folderOf(external) : "";
      state.place = /^https?:\/\//i.test(external) ? "pages" : "folder";
      setLabels(entry ? String(entry.value || "") : "", Boolean(entry?.formula));
      fillRecent();
      kit.setVal("sheet-link-address", link && !internal && !mail ? link.target : "");
      kit.setVal("sheet-link-email-address", mailParts.address);
      kit.setVal("sheet-link-email-subject", mailParts.subject);
      kit.setVal("sheet-link-new-name", "");
      kit.setVal("sheet-link-new-path", "");
      const editLater = byId("sheet-link-new-edit-later");
      const editNow = byId("sheet-link-new-edit-now");
      if (editLater) editLater.checked = true;
      if (editNow) editNow.checked = false;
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
      const valid = kept !== null && (inside ? links.isInternal(kept) : mailto ? /^mailto:/i.test(kept) : true);
      if (!valid) {
        kit.note("sheet-link-status", inside ? MESSAGES.reference : MESSAGES.address);
        return null;
      }
      return kept;
    }

    function textOf(target, fallbackText) {
      const typed = activeLabel()?.value ?? "";
      if (typed !== "" || state.entry?.formula) return typed;
      if (typeof fallbackText === "string" && fallbackText !== "") return fallbackText;
      return links.isInternal(target) ? links.locationOf(target) : target;
    }

    // 새 문서 만들기: shows the folder dialog when no folder is chosen yet (or when the name changed, so the path
    // shown matches the file), then asks the shell to create the empty XLSX there. Returns `{ target, name }` or
    // null with the reason on the status line.
    async function newDocumentTarget() {
      const bridge = host.__CONSORSOFFICE_DESKTOP_BRIDGE__;
      if (!bridge?.isAvailable?.() || typeof bridge.createNewDocumentLink !== "function") {
        kit.note("sheet-link-status", MESSAGES.create);
        return null;
      }
      let name = String(kit.val("sheet-link-new-name") ?? "").trim();
      if (name === "") {
        kit.note("sheet-link-status", MESSAGES.newName);
        return null;
      }
      if (state.newFolder === "") {
        if (typeof bridge.pickNewDocumentPath !== "function") {
          kit.note("sheet-link-status", MESSAGES.create);
          return null;
        }
        let picked;
        try {
          picked = await bridge.pickNewDocumentPath(name);
        } catch {
          picked = null;
        }
        if (!picked || picked.status === "cancelled") return null;
        if (picked.status !== "chosen" || typeof picked.folder !== "string") {
          kit.note("sheet-link-status", MESSAGES.create);
          return null;
        }
        state.newFolder = picked.folder;
        kit.setVal("sheet-link-new-path", picked.folder);
        if (typeof picked.name === "string" && picked.name !== "") {
          name = picked.name;
          kit.setVal("sheet-link-new-name", name);
        }
      }
      const editNow = byId("sheet-link-new-edit-now")?.checked === true;
      let created;
      try {
        created = await bridge.createNewDocumentLink(name, editNow);
      } catch {
        created = null;
      }
      if (!created || created.status !== "created" || typeof created.target !== "string") {
        kit.note("sheet-link-status", MESSAGES.create);
        return null;
      }
      state.newFolder = "";
      const kept = links.normalizeTarget(created.target);
      if (kept === null || !links.isFileTarget(kept)) {
        kit.note("sheet-link-status", MESSAGES.address);
        return null;
      }
      return { target: kept, name: typeof created.name === "string" && created.name !== "" ? created.name : name };
    }

    // 변경…: shows the folder dialog and keeps the chosen folder for the next 확인. A cancelled dialog leaves the
    // previous choice; the name shown with the chosen extension replaces the name box.
    async function pickNewDocumentFolder() {
      const bridge = host.__CONSORSOFFICE_DESKTOP_BRIDGE__;
      if (!bridge?.isAvailable?.() || typeof bridge.pickNewDocumentPath !== "function") {
        kit.note("sheet-link-status", MESSAGES.create);
        return false;
      }
      const name = String(kit.val("sheet-link-new-name") ?? "").trim();
      let picked;
      try {
        picked = await bridge.pickNewDocumentPath(name);
      } catch {
        picked = null;
      }
      if (!picked || picked.status === "cancelled") return false;
      if (picked.status !== "chosen" || typeof picked.folder !== "string") {
        kit.note("sheet-link-status", MESSAGES.create);
        return false;
      }
      state.newFolder = picked.folder;
      kit.setVal("sheet-link-new-path", picked.folder);
      if (typeof picked.name === "string" && picked.name !== "") kit.setVal("sheet-link-new-name", picked.name);
      kit.note("sheet-link-status", "");
      refreshButtons();
      return true;
    }

    async function apply() {
      let target;
      let fallbackText = null;
      if (state.tab === "new") {
        const guard = host.__CONSORSOFFICE_SHEET_PROTECT__;
        if (guard && !guard.guardAction(state.sheet, "insertHyperlinks")) return false;
        const made = await newDocumentTarget();
        if (made === null) return false;
        target = made.target;
        fallbackText = made.name;
      } else {
        target = chosenTarget();
        if (target === null) return false;
        const guard = host.__CONSORSOFFICE_SHEET_PROTECT__;
        if (guard && !guard.guardAction(state.sheet, "insertHyperlinks")) return false;
      }
      const link = links.make(target, state.tip);
      if (!link) {
        kit.note("sheet-link-status", MESSAGES.address);
        return false;
      }
      const formula = state.entry?.formula || "";
      const value = formula ? state.entry.value || "" : textOf(target, fallbackText);
      kit.closeDialog("sheet-link-dialog");
      const done = await applyCellEdits([{ ref: state.ref, value, formula, link }], state.entry?.link ? "하이퍼링크 고침" : "하이퍼링크");
      if (done) rememberRecent(target);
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
        for (const tab of ["web", "doc", "new", "email"]) byId("sheet-link-tab-" + tab)?.addEventListener("click", () => showTab(tab));
        byId("btn-sheet-link-preview")?.addEventListener("click", () => {
          const target = links.normalizeTarget(kit.val("sheet-link-address"));
          if (target !== null && !links.isInternal(target) && !links.isFileTarget(target)) void follow({ target }, state.sheet);
        });
        byId("btn-sheet-link-up")?.addEventListener("click", upFolder);
        byId("btn-sheet-link-file-search")?.addEventListener("click", () => void pickExistingFile());
        byId("btn-sheet-link-bookmark")?.addEventListener("click", openBookmark);
        byId("sheet-link-lookin")?.addEventListener("change", () => {
          state.lookin = byId("sheet-link-lookin")?.value ?? "";
          fillPlaces();
        });
        for (const button of document.querySelectorAll("#sheet-link-web-places .sheet-link-place-cat")) {
          button.addEventListener("click", () => showPlace(button.dataset.place));
        }
        const entries = byId("sheet-link-web-entries");
        if (entries) {
          const pickEntry = (li) => {
            kit.setVal("sheet-link-address", li.dataset.value);
            selectOption(entries, li);
            refreshButtons();
          };
          entries.addEventListener("click", (ev) => {
            const li = ev.target?.closest?.("li[data-value]");
            if (li) pickEntry(li);
          });
          bindListKeys(entries, {
            pick: pickEntry,
            remove: (li) => removePlaceEntry(entries, li),
          });
        }
        byId("btn-sheet-link-new-change")?.addEventListener("click", () => void pickNewDocumentFolder());
        const docList = byId("sheet-link-list");
        const pickDoc = (li) => {
          if (li.dataset.kind === "sheet") {
            kit.setSelect("sheet-link-sheet", li.dataset.value);
            selectOption(docList, li);
          } else {
            kit.setVal("sheet-link-ref", li.dataset.value);
          }
          refreshButtons();
        };
        docList?.addEventListener("click", (ev) => {
          const li = ev.target?.closest?.("li[data-kind]");
          if (li) pickDoc(li);
        });
        bindListKeys(docList, { pick: pickDoc });
        for (const id of ["btn-sheet-link-tip-web", "btn-sheet-link-tip-doc", "btn-sheet-link-tip-new", "btn-sheet-link-tip-email"]) byId(id)?.addEventListener("click", openTip);
        const pickRecent = (list, kind, li) => {
          if (kind === "emails") {
            const parts = splitMailto(li.dataset.value);
            kit.setVal("sheet-link-email-address", parts.address);
            kit.setVal("sheet-link-email-subject", parts.subject);
          } else {
            kit.setVal("sheet-link-address", li.dataset.value);
          }
          selectOption(list, li);
          refreshButtons();
        };
        for (const [id, kind] of RECENT_LISTS) {
          const list = byId(id);
          if (!list) continue;
          list.addEventListener("click", (ev) => {
            const li = ev.target?.closest?.("li[data-value]");
            if (li) pickRecent(list, kind, li);
          });
          bindListKeys(list, {
            pick: (li) => pickRecent(list, kind, li),
            remove: (li) => removeRecentOption(list, kind, li),
          });
        }
        for (const id of ["sheet-link-address", "sheet-link-ref", "sheet-link-new-name", "sheet-link-email-address", "sheet-link-email-subject"]) byId(id)?.addEventListener("input", refreshButtons);
        for (const el of labelInputs()) el.addEventListener("input", () => syncLabels(el));
        for (const id of ["sheet-link-address", "sheet-link-ref", "sheet-link-new-name", "sheet-link-email-address", "sheet-link-email-subject", "sheet-link-text", "sheet-link-current-label", "sheet-link-new-label", "sheet-link-email-label"]) {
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
