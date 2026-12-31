(function (host) {
  "use strict";

  // SHEET 리본·대화상자·상황 메뉴의 참조 1:1 동작: 레이아웃 맞춤·배율, 계산 옵션 메뉴, 페이지 순서,
  // 읽기/발표/편안하게 화면보기, 번역, 메모 이동, 데이터 연결, 클립아트, 선택 영역 그림, 펜 잉크,
  // 그리고 선택·시트 상태에 따른 비활성 조건을 한곳에서 맞춘다.
  const document = host.document;
  if (!document) return;

  const byId = (id) => document.getElementById(id);
  const app = () => byId("app");
  const ribbonBody = () => byId("eo-ribbon-tab-body");
  const layoutApi = () => host.__CONSORSOFFICE_SHEET_LAYOUT__;
  const controller = () => host.__CONSORSOFFICE_SHEET_CONTROLLER__;
  const feedback = (text) => { const el = byId("status-command-feedback"); if (el) el.textContent = text; };
  const activeSheet = () => document.querySelector(".sheet-tab-btn.active")?.dataset?.sheetTab
    || document.querySelector(".sheet-tab-btn[aria-selected='true']")?.dataset?.sheetTab
    || "Sheet1";

  const clickMenu = (selector) => {
    const nodes = [...document.querySelectorAll(selector)];
    const item = nodes.find((node) => !node.hidden && !node.closest("[hidden]")) || nodes[0];
    if (!item || item.disabled || item.getAttribute("aria-disabled") === "true") return false;
    item.click();
    return true;
  };
  const menuChecked = (selector) => {
    const nodes = [...document.querySelectorAll(selector)];
    const item = nodes.find((node) => !node.hidden && !node.closest("[hidden]")) || nodes[0];
    return item?.getAttribute("aria-checked") === "true";
  };

  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  function openDialogNode(dialog) {
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__?.(document);
    if (kit?.openDialog) kit.openDialog(dialog.id);
    else if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.open = true;
  }

  function closeDialogNode(dialog) {
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__?.(document);
    if (kit?.closeDialog) kit.closeDialog(dialog.id);
    else if (typeof dialog.close === "function") dialog.close();
    else dialog.removeAttribute("open");
  }

  // ---- 레이아웃 탭: 페이지 맞춤(너비·높이·배율) ------------------------------------------------
  function syncLayoutScale() {
    const widthSel = byId("sheet-layout-fit-width");
    const heightSel = byId("sheet-layout-fit-height");
    const scaleInput = byId("sheet-layout-scale");
    if (!widthSel && !heightSel && !scaleInput) return;
    const name = activeSheet();
    const page = layoutApi()?.pageOf?.(name) || {};
    const scale = page.scale;
    const fit = scale && "fitWidth" in scale;
    const width = fit ? String(scale.fitWidth ?? 0) : "0";
    const height = fit ? String(scale.fitHeight ?? 0) : "0";
    const percent = scale && !fit && scale.percent ? String(scale.percent) : "100";
    if (widthSel && widthSel.value !== width) {
      widthSel.value = width;
      host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(widthSel);
    }
    if (heightSel && heightSel.value !== height) {
      heightSel.value = height;
      host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(heightSel);
    }
    if (scaleInput && document.activeElement !== scaleInput && scaleInput.value !== percent) scaleInput.value = percent;
  }

  function applyScaleFromRibbon(fitChanged) {
    const width = Number.parseInt(byId("sheet-layout-fit-width")?.value || "0", 10) || 0;
    const height = Number.parseInt(byId("sheet-layout-fit-height")?.value || "0", 10) || 0;
    const percent = Number.parseInt(byId("sheet-layout-scale")?.value || "100", 10) || 100;
    const pageUi = host.__CONSORSOFFICE_SHEET_PAGE_UI__;
    if (!pageUi?.setScale) return false;
    const result = fitChanged
      ? pageUi.setScale({ fit: true, fitWidth: width, fitHeight: height })
      : pageUi.setScale({ fit: false, percent });
    void Promise.resolve(result).then(() => host.__CONSORSOFFICE_RIBBON_TABS__?.scheduleSync?.());
    return true;
  }

  // ---- 계산 옵션 메뉴 --------------------------------------------------------------------------
  const CALC_OPTIONS = Object.freeze([
    ["auto", "자동", "calc-auto"],
    ["autoNoTable", "데이터 테이블을 제외한 자동", "calc-auto-no-table"],
    ["manual", "수동", "calc-manual"],
  ]);

  function closeCalcMenu(refocus) {
    const menu = byId("sheet-calc-options-menu");
    if (!menu || menu.hidden) return;
    menu.hidden = true;
    document.removeEventListener("mousedown", menu._eoOutside, true);
    const trigger = ribbonBody()?.querySelector('[data-eo-command="sheet.calc-options"]');
    trigger?.setAttribute("aria-expanded", "false");
    if (refocus) trigger?.focus?.();
  }

  function openCalcMenu(button) {
    let menu = byId("sheet-calc-options-menu");
    if (!menu) {
      menu = el("div", "menu-dropdown doc-position-menu sheet-calc-options-menu");
      menu.id = "sheet-calc-options-menu";
      menu.hidden = true;
      menu.setAttribute("role", "menu");
      menu.setAttribute("aria-label", "계산 옵션");
      for (const [value, label, act] of CALC_OPTIONS) {
        const item = el("button", "md-item");
        item.type = "button";
        item.setAttribute("role", "menuitemradio");
        item.setAttribute("aria-checked", "false");
        item.dataset.calcOption = value;
        item.tabIndex = -1;
        item.appendChild(el("span", "md-label", label));
        item.addEventListener("click", (ev) => {
          ev.stopPropagation?.();
          closeCalcMenu(false);
          clickMenu(`#menu-bar .md-item[data-sheet-act="${act}"]`);
          setTimeout(() => host.__CONSORSOFFICE_RIBBON_TABS__?.scheduleSync?.(), 0);
        });
        menu.appendChild(item);
      }
      document.body.appendChild(menu);
      menu.addEventListener("keydown", (ev) => {
        const items = [...menu.querySelectorAll(".md-item")];
        const index = items.indexOf(document.activeElement);
        if (ev.key === "Escape") { ev.preventDefault?.(); closeCalcMenu(true); }
        else if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
          ev.preventDefault?.();
          const step = ev.key === "ArrowDown" ? 1 : -1;
          items[(index + step + items.length) % items.length]?.focus?.();
        } else if (ev.key === "Home" || ev.key === "End") {
          ev.preventDefault?.();
          (ev.key === "Home" ? items[0] : items[items.length - 1])?.focus?.();
        } else if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault?.();
          document.activeElement?.click?.();
        }
      });
      menu._eoOutside = (ev) => {
        if (menu.contains(ev.target) || ev.target?.closest?.('[data-eo-command="sheet.calc-options"]')) return;
        closeCalcMenu(false);
      };
    }
    const trigger = button || ribbonBody()?.querySelector('[data-eo-command="sheet.calc-options"]');
    if (!menu.hidden) { closeCalcMenu(false); return true; }
    const mode = menuChecked('#menu-bar .md-item[data-sheet-act="calc-manual"]') ? "manual"
      : menuChecked('#menu-bar .md-item[data-sheet-act="calc-auto-no-table"]') ? "autoNoTable" : "auto";
    for (const item of menu.querySelectorAll(".md-item")) {
      item.setAttribute("aria-checked", String(item.dataset.calcOption === mode));
    }
    menu.hidden = false;
    trigger?.setAttribute("aria-expanded", "true");
    const rect = (host.__CONSORSOFFICE_ZOOM__?.screenRect?.(trigger) ?? trigger?.getBoundingClientRect?.()) || { left: 0, bottom: 0 };
    menu.style.position = "fixed";
    menu.style.left = Math.max(0, Math.round(rect.left || 0)) + "px";
    menu.style.top = Math.round((rect.bottom || 0) + 2) + "px";
    document.addEventListener("mousedown", menu._eoOutside, true);
    (menu.querySelector('[aria-checked="true"]') || menu.querySelector(".md-item"))?.focus?.();
    return true;
  }

  // ---- 보기 모드: 읽기 · 발표 · 편안하게 화면보기 ----------------------------------------------
  let viewModeKeyBound = false;
  function clearSheetViewModes() {
    const node = app();
    if (node) {
      delete node.dataset.sheetViewMode;
      delete node.dataset.sheetComfort;
    }
    const btn = ribbonBody()?.querySelector('[data-eo-ribbon-target="eo-action:sheet-comfort"]');
    btn?.setAttribute("aria-pressed", "false");
  }
  function bindViewModeKeys() {
    if (viewModeKeyBound) return;
    viewModeKeyBound = true;
    document.addEventListener("keydown", (ev) => {
      if (ev.key !== "Escape") return;
      const node = app();
      if (!node?.dataset?.sheetViewMode && node?.dataset?.sheetComfort !== "on") return;
      if (document.querySelector("dialog[open]")) return;
      clearSheetViewModes();
      feedback("기본 보기");
    });
  }
  function runViewAction(action, btn) {
    const node = app();
    if (!node) return;
    bindViewModeKeys();
    if (action === "sheet-reading") {
      if (node.dataset.sheetViewMode === "reading") clearSheetViewModes();
      else { node.dataset.sheetViewMode = "reading"; feedback("읽기 모드"); }
      return;
    }
    if (action === "sheet-present") {
      if (node.dataset.sheetViewMode === "present") clearSheetViewModes();
      else { node.dataset.sheetViewMode = "present"; feedback("발표 모드"); }
      return;
    }
    if (action === "sheet-comfort") {
      if (node.dataset.sheetComfort === "on") {
        delete node.dataset.sheetComfort;
        btn?.setAttribute("aria-pressed", "false");
        feedback("기본 보기");
      } else {
        node.dataset.sheetComfort = "on";
        btn?.setAttribute("aria-pressed", "true");
        feedback("편안하게 화면보기");
      }
    }
  }

  function togglePageOrder() {
    const node = app();
    if (!node) return;
    const next = node.dataset.sheetPageOrder === "overThenDown" ? "downThenOver" : "overThenDown";
    node.dataset.sheetPageOrder = next;
    feedback(next === "overThenDown" ? "페이지 순서: 오른쪽 먼저" : "페이지 순서: 아래쪽 먼저");
  }

  // ---- 번역(로컬 사전): 활성 셀의 글을 번역해 셀에 적용 --------------------------------
  const TRANSLATE_DICT = Object.freeze({
    ko: { "안녕하세요": "Hello", "감사합니다": "Thank you", "문서": "document", "제목": "title", "본문": "body", "날짜": "date", "시간": "time", "회의": "meeting", "보고서": "report", "오늘": "today", "내일": "tomorrow" },
    ja: { "안녕하세요": "こんにちは", "감사합니다": "ありがとうございます", "문서": "文書", "제목": "タイトル", "본문": "本文", "날짜": "日付", "시간": "時間", "회의": "会議", "보고서": "レポート", "오늘": "今日", "내일": "明日" },
    zh: { "안녕하세요": "你好", "감사합니다": "谢谢", "문서": "文档", "제목": "标题", "본문": "正文", "날짜": "日期", "시간": "时间", "회의": "会议", "보고서": "报告", "오늘": "今天", "내일": "明天" },
  });
  const TARGET_LANG = Object.freeze({ en: "ko", ja: "ja", zh: "zh" });
  function translateText(text, target) {
    const map = TRANSLATE_DICT[TARGET_LANG[target] || "ko"] || {};
    const s = String(text || "");
    if (Object.prototype.hasOwnProperty.call(map, s.trim())) return map[s.trim()];
    let out = s;
    for (const [from, to] of Object.entries(map)) out = out.split(from).join(to);
    return out;
  }
  function activeCellInfo() {
    const range = controller()?.getSelectionRange?.();
    const refEl = byId("active-cell-ref");
    const ref = String(refEl?.textContent || "").trim() || host.__CONSORSOFFICE_SHEET_GRID_UTILS__?.refOf?.(range?.ar || range?.r1 || 1, range?.ac || range?.c1 || 1) || "A1";
    const td = document.querySelector(`#pane-sheet td[data-cell="${ref}"]`);
    const value = td?.dataset?.raw !== undefined ? String(td.dataset.raw) : String(td?.textContent || "");
    return { ref, value };
  }
  function ensureTranslateDialog() {
    let dialog = byId("sheet-translate-dialog");
    if (dialog) return dialog;
    dialog = el("dialog", "tool-dialog");
    dialog.id = "sheet-translate-dialog";
    dialog.setAttribute("aria-labelledby", "sheet-translate-title");
    const wrap = el("div", "dialog-wrap");
    const title = el("div", "dialog-title");
    const span = el("span"); span.id = "sheet-translate-title"; span.textContent = "번역";
    const close = el("button", "dialog-close"); close.type = "button"; close.setAttribute("aria-label", "닫기"); close.textContent = "×";
    title.appendChild(span); title.appendChild(close);
    const body = el("div", "dialog-body");
    const row1 = el("div", "dialog-row");
    const label1 = el("label", "dialog-label", "원문"); label1.setAttribute("for", "sheet-translate-source");
    const src = el("input", "dialog-text-input"); src.type = "text"; src.id = "sheet-translate-source"; src.autocomplete = "off"; src.spellcheck = false;
    row1.appendChild(label1); row1.appendChild(src);
    const row2 = el("div", "dialog-row");
    const label2 = el("label", "dialog-label", "대상 언어"); label2.setAttribute("for", "sheet-translate-target");
    const target = el("select", "sb-combo dialog-select"); target.id = "sheet-translate-target"; target.setAttribute("aria-label", "대상 언어");
    for (const [value, label] of [["en", "영어"], ["ja", "일본어"], ["zh", "중국어"]]) {
      const opt = document.createElement("option"); opt.value = value; opt.textContent = label; target.appendChild(opt);
    }
    target.value = "en";
    row2.appendChild(label2); row2.appendChild(target);
    const row3 = el("div", "dialog-row");
    const label3 = el("label", "dialog-label", "번역 결과"); label3.setAttribute("for", "sheet-translate-result");
    const result = el("input", "dialog-text-input"); result.type = "text"; result.id = "sheet-translate-result"; result.readOnly = true;
    row3.appendChild(label3); row3.appendChild(result);
    const status = el("span", "dialog-status"); status.id = "sheet-translate-status"; status.setAttribute("role", "status");
    const statusRow = el("div", "dialog-status-row"); statusRow.appendChild(status);
    body.appendChild(row1); body.appendChild(row2); body.appendChild(row3); body.appendChild(statusRow);
    const footer = el("div", "dialog-footer");
    const ok = el("button", "dialog-btn dialog-btn-primary", "확인"); ok.type = "button"; ok.id = "btn-sheet-translate-apply";
    const cancel = el("button", "dialog-btn", "취소"); cancel.type = "button"; cancel.setAttribute("data-dialog-close", "");
    footer.appendChild(ok); footer.appendChild(cancel);
    wrap.appendChild(title); wrap.appendChild(body); wrap.appendChild(footer);
    dialog.appendChild(wrap);
    document.body.appendChild(dialog);
    const refresh = () => { result.value = translateText(src.value, target.value); };
    src.addEventListener("input", refresh);
    target.addEventListener("change", () => { refresh(); host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(target); });
    host.__CONSORSOFFICE_CUSTOM_SELECT__?.enhanceCustomSelects?.(document, row2);
    close.addEventListener("click", () => closeDialogNode(dialog));
    cancel.addEventListener("click", () => closeDialogNode(dialog));
    ok.addEventListener("click", async () => {
      const text = result.value || translateText(src.value, target.value);
      const info = activeCellInfo();
      if (src.value.trim()) {
        await controller()?.applyCellEdits?.([{ ref: info.ref, value: text, formula: "" }], "번역");
      }
      feedback("번역: " + target.value.toUpperCase());
      closeDialogNode(dialog);
    });
    dialog._eoRefresh = refresh;
    return dialog;
  }
  function openTranslateDialog() {
    const dialog = ensureTranslateDialog();
    const info = activeCellInfo();
    const src = dialog.querySelector("#sheet-translate-source");
    src.value = info.value.slice(0, 2000);
    dialog._eoRefresh?.();
    openDialogNode(dialog);
    feedback("번역");
    return true;
  }

  // ---- 메모 이동 · 삭제 · 모두 표시 -----------------------------------------------------------
  function noteRefsSorted() {
    const sheet = activeSheet();
    const notes = layoutApi()?.notesOf?.(sheet) || [];
    const parsed = notes.map((n) => ({ ref: n.ref, p: host.__CONSORSOFFICE_SHEET_REFS__?.parseRef?.(n.ref) }))
      .filter((n) => n.p)
      .sort((a, b) => a.p.row - b.p.row || a.p.col - b.p.col);
    return parsed.map((n) => n.ref);
  }
  function stepNote(dir) {
    const refs = noteRefsSorted();
    if (refs.length === 0) return false;
    const cur = activeCellInfo().ref;
    let at = refs.indexOf(cur);
    if (at < 0) at = dir > 0 ? -1 : 0;
    const next = refs[(at + dir + refs.length) % refs.length];
    const td = document.querySelector(`#pane-sheet td[data-cell="${next}"]`);
    if (td) td.click?.();
    else feedback("메모: " + next);
    return true;
  }
  function deleteNoteCommand() {
    const noteApi = host.__CONSORSOFFICE_SHEET_NOTE__;
    if (noteApi?.actions?.["note-delete"]) return noteApi.actions["note-delete"]();
    const ref = activeCellInfo().ref;
    const td = document.querySelector(`#pane-sheet td[data-cell="${ref}"]`);
    if (td?.dataset?.note === "true") td.dispatchEvent(new host.MouseEvent("contextmenu", { bubbles: true, clientX: td.getBoundingClientRect?.().left || 0, clientY: td.getBoundingClientRect?.().bottom || 0 }));
    return false;
  }
  function noteShowAll() {
    const noteApi = host.__CONSORSOFFICE_SHEET_NOTE__;
    const sheet = activeSheet();
    const notes = layoutApi()?.notesOf?.(sheet) || [];
    if (notes.length === 0) {
      feedback("메모 모두 표시");
      return true;
    }
    if (notes.some((n) => n.visible !== true)) return noteApi?.actions?.["note-toggle-all"]?.() || false;
    feedback("메모 모두 표시");
    return true;
  }

  // ---- 데이터 연결(화면 세션의 로컬 CSV/TSV 연결) --------------------------------------------
  const connections = new Map();
  let connectionSeq = 0;
  function parseDelimited(text) {
    const lines = String(text || "").replace(/^\uFEFF/, "").split(/\r?\n/).filter((line, idx, all) => line.length > 0 || idx < all.length - 1);
    const delim = lines.some((line) => line.includes("\t")) ? "\t" : lines.some((line) => line.includes(";")) ? ";" : ",";
    return lines.slice(0, 500).map((line) => {
      if (delim === ",") {
        const out = [];
        let cur = "";
        let quoted = false;
        for (let i = 0; i < line.length; i += 1) {
          const ch = line[i];
          if (ch === '"') {
            if (quoted && line[i + 1] === '"') { cur += '"'; i += 1; }
            else quoted = !quoted;
          } else if (ch === "," && !quoted) { out.push(cur); cur = ""; }
          else cur += ch;
        }
        out.push(cur);
        return out.map((cell) => cell.trim());
      }
      return line.split(delim).map((cell) => cell.trim());
    }).filter((row) => row.some((cell) => cell !== ""));
  }
  function connectionEdits(conn) {
    const start = host.__CONSORSOFFICE_SHEET_REFS__?.parseRef?.(conn.startRef || "A1") || { row: 1, col: 1 };
    const edits = [];
    conn.rows.forEach((row, r) => row.forEach((value, c) => {
      edits.push({ ref: host.__CONSORSOFFICE_SHEET_REFS__?.refOf?.(start.row + r, start.col + c) || "A1", value: String(value ?? ""), formula: "" });
    }));
    return edits;
  }
  function ensureConnectionListDialog() {
    let dialog = byId("sheet-data-connections-dialog");
    if (dialog) return dialog;
    dialog = el("dialog", "tool-dialog");
    dialog.id = "sheet-data-connections-dialog";
    dialog.setAttribute("aria-labelledby", "sheet-data-connections-title");
    const wrap = el("div", "dialog-wrap");
    const title = el("div", "dialog-title");
    const span = el("span"); span.id = "sheet-data-connections-title"; span.textContent = "기존 연결";
    const close = el("button", "dialog-close"); close.type = "button"; close.setAttribute("aria-label", "닫기"); close.textContent = "×";
    title.appendChild(span); title.appendChild(close);
    const body = el("div", "dialog-body");
    const list = el("ul", "dialog-list"); list.id = "sheet-data-connections-list"; list.setAttribute("aria-label", "데이터 연결 목록");
    body.appendChild(list);
    const footer = el("div", "dialog-footer");
    const ok = el("button", "dialog-btn dialog-btn-primary", "닫기"); ok.type = "button";
    footer.appendChild(ok);
    wrap.appendChild(title); wrap.appendChild(body); wrap.appendChild(footer);
    dialog.appendChild(wrap);
    document.body.appendChild(dialog);
    close.addEventListener("click", () => closeDialogNode(dialog));
    ok.addEventListener("click", () => closeDialogNode(dialog));
    return dialog;
  }
  function openConnectionList() {
    const dialog = ensureConnectionListDialog();
    const list = dialog.querySelector("#sheet-data-connections-list");
    list.replaceChildren();
    if (connections.size === 0) list.appendChild(el("li", "sheet-data-connection-empty", "연결 없음"));
    else for (const conn of connections.values()) list.appendChild(el("li", "sheet-data-connection-item", `${conn.name} · ${conn.startRef} · ${conn.rows.length}행 ${conn.cols}열`));
    openDialogNode(dialog);
    feedback("기존 연결");
    return true;
  }
  function ensureConnectionNewDialog() {
    let dialog = byId("sheet-data-connection-dialog");
    if (dialog) return dialog;
    dialog = el("dialog", "tool-dialog");
    dialog.id = "sheet-data-connection-dialog";
    dialog.setAttribute("aria-labelledby", "sheet-data-connection-title");
    const wrap = el("div", "dialog-wrap");
    const title = el("div", "dialog-title");
    const span = el("span"); span.id = "sheet-data-connection-title"; span.textContent = "연결";
    const close = el("button", "dialog-close"); close.type = "button"; close.setAttribute("aria-label", "닫기"); close.textContent = "×";
    title.appendChild(span); title.appendChild(close);
    const body = el("div", "dialog-body");
    const row1 = el("div", "dialog-row");
    const l1 = el("label", "dialog-label", "이름"); l1.setAttribute("for", "sheet-data-connection-name");
    const name = el("input", "dialog-text-input"); name.type = "text"; name.id = "sheet-data-connection-name"; name.value = "연결 1"; name.autocomplete = "off";
    row1.appendChild(l1); row1.appendChild(name);
    const row2 = el("div", "dialog-row");
    const l2 = el("label", "dialog-label", "파일"); l2.setAttribute("for", "sheet-data-connection-file");
    const file = el("input", "dialog-text-input"); file.type = "file"; file.id = "sheet-data-connection-file"; file.accept = ".csv,.tsv,.txt,text/csv,text/tab-separated-values";
    row2.appendChild(l2); row2.appendChild(file);
    const row3 = el("div", "dialog-row");
    const l3 = el("label", "dialog-label", "시작 셀"); l3.setAttribute("for", "sheet-data-connection-start");
    const start = el("input", "dialog-text-input"); start.type = "text"; start.id = "sheet-data-connection-start"; start.value = activeCellInfo().ref; start.readOnly = true;
    row3.appendChild(l3); row3.appendChild(start);
    body.appendChild(row1); body.appendChild(row2); body.appendChild(row3);
    const status = el("div", "dialog-status-row"); const statusText = el("span", "dialog-status"); statusText.id = "sheet-data-connection-status"; statusText.setAttribute("role", "status"); status.appendChild(statusText);
    body.appendChild(status);
    const footer = el("div", "dialog-footer");
    const ok = el("button", "dialog-btn dialog-btn-primary", "확인"); ok.type = "button"; ok.id = "btn-sheet-data-connection-apply";
    const cancel = el("button", "dialog-btn", "취소"); cancel.type = "button"; cancel.setAttribute("data-dialog-close", "");
    footer.appendChild(ok); footer.appendChild(cancel);
    wrap.appendChild(title); wrap.appendChild(body); wrap.appendChild(footer);
    dialog.appendChild(wrap);
    document.body.appendChild(dialog);
    close.addEventListener("click", () => closeDialogNode(dialog));
    cancel.addEventListener("click", () => closeDialogNode(dialog));
    ok.addEventListener("click", async () => {
      const picked = file.files?.[0];
      if (!picked) { statusText.textContent = "파일을 선택합니다"; return; }
      try {
        const text = await picked.text();
        const rows = parseDelimited(text);
        if (rows.length === 0) { statusText.textContent = "가져올 내용이 없습니다"; return; }
        const conn = {
          id: "conn-" + (connectionSeq += 1),
          name: String(name.value || "연결 " + connectionSeq).trim(),
          startRef: start.value || "A1",
          rows,
          cols: Math.max(...rows.map((r) => r.length), 0),
          updatedAt: new Date().toISOString(),
        };
        connections.set(conn.id, conn);
        const done = await controller()?.applyCellEdits?.(connectionEdits(conn), "데이터 연결");
        if (done) feedback("데이터 연결: " + rows.length * conn.cols + "칸");
        closeDialogNode(dialog);
      } catch (err) {
        statusText.textContent = "읽지 못했습니다: " + (err?.message || err);
      }
    });
    return dialog;
  }
  function openConnectionNew() {
    const dialog = ensureConnectionNewDialog();
    const start = dialog.querySelector("#sheet-data-connection-start");
    if (start) start.value = activeCellInfo().ref;
    const status = dialog.querySelector("#sheet-data-connection-status");
    if (status) status.textContent = "";
    openDialogNode(dialog);
    feedback("연결");
    return true;
  }
  async function refreshAllConnections() {
    if (connections.size === 0) {
      feedback("모두 새로 고침: 연결 없음");
      return false;
    }
    let cells = 0;
    for (const conn of connections.values()) {
      const edits = connectionEdits(conn);
      const done = await controller()?.applyCellEdits?.(edits, "데이터 다시 고침");
      if (done) cells += edits.length;
      conn.updatedAt = new Date().toISOString();
    }
    feedback("모두 새로 고침: " + connections.size + "개 연결 · " + cells + "칸");
    return true;
  }

  // ---- Choosing a range as a picture & clipart gallery ------------------------------------------
  function cellRectData(range) {
    const cells = [];
    const cols = Math.max(1, range.c2 - range.c1 + 1);
    const rows = Math.max(1, range.r2 - range.r1 + 1);
    const colW = 68;
    const rowH = 20;
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.min(2400, cols * colW));
    canvas.height = Math.max(1, Math.min(2400, rows * rowH));
    const ctx = typeof canvas.getContext === "function" ? canvas.getContext("2d") : null;
    if (!ctx) return { canvas, ctx: null };
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = "#d0d0d0";
    ctx.lineWidth = 1;
    ctx.font = "12px sans-serif";
    ctx.fillStyle = "#111111";
    ctx.textBaseline = "middle";
    for (let r = range.r1; r <= range.r2; r += 1) {
      for (let c = range.c1; c <= range.c2; c += 1) {
        const ref = host.__CONSORSOFFICE_SHEET_GRID_UTILS__?.refOf?.(r, c);
        const td = ref ? document.querySelector(`#pane-sheet td[data-cell="${ref}"]`) : null;
        const x = (c - range.c1) * colW;
        const y = (r - range.r1) * rowH;
        ctx.strokeRect(x + 0.5, y + 0.5, colW, rowH);
        const text = String(td?.textContent || "").slice(0, 16);
        if (text) ctx.fillText(text, x + 4, y + rowH / 2);
        cells.push({ ref, text });
      }
    }
    return { canvas, ctx, cells };
  }
  function canvasToPngBytes(canvas) {
    return new Promise((resolve) => {
      if (typeof canvas.toBlob !== "function") { resolve(null); return; }
      canvas.toBlob((blob) => {
        if (!blob) { resolve(null); return; }
        blob.arrayBuffer().then((buf) => resolve(new Uint8Array(buf)), () => resolve(null));
      }, "image/png");
    });
  }
  async function insertSelectionPicture() {
    const range = controller()?.getSelectionRange?.();
    if (!range) return false;
    const { canvas, ctx } = cellRectData(range);
    if (!ctx) { feedback("선택 영역 그림을 만들 수 없습니다"); return false; }
    const bytes = await canvasToPngBytes(canvas);
    if (!bytes) { feedback("선택 영역 그림을 만들 수 없습니다"); return false; }
    const res = await host.__CONSORSOFFICE_SHEET_MEDIA__?.insertPictureFromBytes?.(bytes, "selection.png");
    if (res?.ok) feedback("선택 영역 그림 삽입");
    return Boolean(res?.ok);
  }

  function clipartData() {
    const docClip = host.__CONSORSOFFICE_DOC_CLIPART__;
    if (docClip?.CLIPART?.length) return { CLIPART: docClip.CLIPART, createSvg: docClip.createSvg };
    return { CLIPART: [], createSvg: null };
  }
  function ensureClipartDialog() {
    let dialog = byId("sheet-clipart-dialog");
    if (dialog) return dialog;
    dialog = el("dialog", "tool-dialog");
    dialog.id = "sheet-clipart-dialog";
    dialog.setAttribute("aria-labelledby", "sheet-clipart-title");
    const wrap = el("div", "dialog-wrap");
    const title = el("div", "dialog-title");
    const span = el("span"); span.id = "sheet-clipart-title"; span.textContent = "클립아트";
    const close = el("button", "dialog-close"); close.type = "button"; close.setAttribute("data-dialog-close", ""); close.setAttribute("aria-label", "닫기"); close.textContent = "×";
    title.appendChild(span); title.appendChild(close);
    const body = el("div", "dialog-body");
    const grid = el("div", "slide-wa-grid"); grid.id = "sheet-clipart-grid"; grid.setAttribute("role", "group"); grid.setAttribute("aria-label", "클립아트");
    body.appendChild(grid);
    const statusRow = el("div", "dialog-status-row"); const status = el("span", "dialog-status"); status.id = "sheet-clipart-status"; status.setAttribute("role", "status"); statusRow.appendChild(status);
    body.appendChild(statusRow);
    const footer = el("div", "dialog-footer");
    const cancel = el("button", "dialog-btn", "취소"); cancel.type = "button"; cancel.setAttribute("data-dialog-close", "");
    footer.appendChild(cancel);
    wrap.appendChild(title); wrap.appendChild(body); wrap.appendChild(footer);
    dialog.appendChild(wrap);
    document.body.appendChild(dialog);
    close.addEventListener("click", () => closeDialogNode(dialog));
    cancel.addEventListener("click", () => closeDialogNode(dialog));
    return dialog;
  }
  function svgToPngBytes(svg) {
    return new Promise((resolve) => {
      try {
        const xml = new host.XMLSerializer().serializeToString(svg);
        const blob = new host.Blob([xml], { type: "image/svg+xml;charset=utf-8" });
        const url = host.URL.createObjectURL(blob);
        const img = new host.Image();
        img.onload = () => {
          try {
            const canvas = document.createElement("canvas");
            canvas.width = 96; canvas.height = 96;
            const ctx = typeof canvas.getContext === "function" ? canvas.getContext("2d") : null;
            if (!ctx) { host.URL.revokeObjectURL(url); resolve(null); return; }
            ctx.drawImage(img, 0, 0, 96, 96);
            canvasToPngBytes(canvas).then((bytes) => { host.URL.revokeObjectURL(url); resolve(bytes); }, () => { host.URL.revokeObjectURL(url); resolve(null); });
          } catch { host.URL.revokeObjectURL(url); resolve(null); }
        };
        img.onerror = () => { host.URL.revokeObjectURL(url); resolve(null); };
        img.src = url;
      } catch { resolve(null); }
    });
  }
  function openClipartGallery() {
    const dialog = ensureClipartDialog();
    const grid = dialog.querySelector("#sheet-clipart-grid");
    const status = dialog.querySelector("#sheet-clipart-status");
    if (status) status.textContent = "";
    const { CLIPART, createSvg } = clipartData();
    if (grid && !dialog._eoClipartReady) {
      dialog._eoClipartReady = true;
      for (const [id, label] of CLIPART) {
        const tile = el("button", "dialog-btn eo-clipart-tile");
        tile.type = "button";
        tile.dataset.clipartId = id;
        tile.setAttribute("aria-label", label);
        tile.title = label;
        if (createSvg) tile.appendChild(createSvg(document, id));
        tile.appendChild(el("span", "eo-clipart-caption", label));
        tile.addEventListener("click", async () => {
          const svg = tile.querySelector("svg");
          if (!svg) return;
          const bytes = await svgToPngBytes(svg);
          if (!bytes) {
            const st = dialog.querySelector("#sheet-clipart-status");
            if (st) st.textContent = "클립트를 넣지 못했습니다";
            return;
          }
          const res = await host.__CONSORSOFFICE_SHEET_MEDIA__?.insertPictureFromBytes?.(bytes, label + ".png");
          if (res?.ok) {
            feedback("클립트 삽입 완료: " + label);
            closeDialogNode(dialog);
          }
        });
        grid.appendChild(tile);
      }
    }
    openDialogNode(dialog);
    feedback("클립아트");
    return true;
  }

  // ---- 펜 탭 잉크 레이어 ----------------------------------------------------------------------
  // The ink layer is an SVG overlay on the sheet viewport, the same screen-layer boundary as the DOC round.
  function sheetPen() {
    return host.__CONSORSOFFICE_SHEET_PEN__;
  }

  // ---- Tab decoration ---------------------------------------------------------------------------
  function ribbonIconSlot(name) {
    const span = el("span", "eo-ribbon-btn-icon");
    span.dataset.icon = name;
    span.setAttribute("aria-hidden", "true");
    return span;
  }
  function ribbonEnhance(root) {
    host.__CONSORSOFFICE_CUSTOM_SELECT__?.enhanceCustomSelects?.(document, root);
    host.__CONSORSOFFICE_NUMBER_STEPPER__?.enhanceNumberFields?.(document, root);
    host.__CONSORSOFFICE_ICONS__?.applyIcons?.(document, root);
  }
  function ribbonScheduleSync() {
    host.__CONSORSOFFICE_RIBBON_TABS__?.scheduleSync?.();
  }
  function ribbonSelect(id, label, pairs, onChange) {
    const select = el("select", "sb-combo eo-ribbon-select");
    select.id = id;
    select.setAttribute("aria-label", label);
    for (const [value, text] of pairs) {
      const opt = el("option", "", text);
      opt.value = value;
      select.appendChild(opt);
    }
    select.addEventListener("change", () => onChange?.(select.value));
    return select;
  }
  function ribbonCheck(label, setting, onChange) {
    const wrap = el("label", "eo-ribbon-check");
    const input = el("input");
    input.type = "checkbox";
    input.dataset.eoRibbonSetting = setting;
    input.setAttribute("aria-label", label);
    input.addEventListener("change", () => onChange?.(input.checked));
    wrap.appendChild(input);
    wrap.appendChild(el("span", "", label));
    return { wrap, input };
  }
  function ribbonCheckGroup(items, columns) {
    const grid = el("div", columns ? "eo-ribbon-check-cols" : "eo-ribbon-check-grid");
    for (const item of items) grid.appendChild(item.wrap);
    return grid;
  }
  function groupByLabel(body, label) {
    return [...body.querySelectorAll(".eo-ribbon-tab-group")].find((g) => g.getAttribute("aria-label") === label);
  }
  function decorateSheetLayout(body) {
    const fitGroup = groupByLabel(body, "페이지 맞춤");
    const fitRow = fitGroup?.querySelector(".eo-ribbon-tab-group-row");
    if (fitRow) {
      const grid = el("div", "eo-layout-fit-grid");
      const fitPairs = [["0", "자동"], ...Array.from({ length: 10 }, (_, i) => [String(i + 1), String(i + 1) + "페이지"])];
      const widthField = el("span", "eo-layout-fit-field");
      widthField.appendChild(ribbonIconSlot("sheet-fit-width-small"));
      widthField.appendChild(ribbonSelect("sheet-layout-fit-width", "페이지 너비 맞춤", fitPairs, () => applyScaleFromRibbon(true)));
      const heightField = el("span", "eo-layout-fit-field");
      heightField.appendChild(ribbonIconSlot("sheet-fit-height-small"));
      heightField.appendChild(ribbonSelect("sheet-layout-fit-height", "페이지 높이 맞춤", fitPairs, () => applyScaleFromRibbon(true)));
      const scaleField = el("span", "eo-layout-fit-field eo-layout-scale-field");
      scaleField.appendChild(ribbonIconSlot("sheet-scale-small"));
      const scale = el("input", "eo-layout-scale-input");
      scale.type = "number";
      scale.id = "sheet-layout-scale";
      scale.min = "10";
      scale.max = "400";
      scale.step = "10";
      scale.value = "100";
      scale.setAttribute("aria-label", "배율");
      scale.addEventListener("change", () => applyScaleFromRibbon(false));
      scaleField.appendChild(scale);
      scaleField.appendChild(el("span", "eo-layout-scale-unit", "%"));
      grid.appendChild(widthField);
      grid.appendChild(heightField);
      grid.appendChild(scaleField);
      fitRow.replaceChildren(grid);
      ribbonEnhance(fitGroup);
    }
    const checksGroup = groupByLabel(body, "표시");
    const checksRow = checksGroup?.querySelector(".eo-ribbon-tab-group-row");
    if (checksRow) {
      const checks = [
        ribbonCheck("눈금선", "sheet-gridlines", () => {
          clickMenu('#menu-bar .md-item[data-sheet-act="view-gridlines"]');
          ribbonScheduleSync();
        }),
        ribbonCheck("머리글", "sheet-headings", () => {
          clickMenu('#menu-bar .md-item[data-sheet-act="view-headings"]');
          ribbonScheduleSync();
        }),
      ];
      checksRow.replaceChildren(ribbonCheckGroup(checks, false));
    }
  }
  function decorateSheetView(body) {
    const checksGroup = groupByLabel(body, "표시");
    const checksRow = checksGroup?.querySelector(".eo-ribbon-tab-group-row");
    if (!checksRow) return;
    const checks = [
      ribbonCheck("눈금선", "sheet-gridlines", () => {
        clickMenu('#menu-bar .md-item[data-sheet-act="view-gridlines"]');
        ribbonScheduleSync();
      }),
      ribbonCheck("수식 입력줄", "sheet-formula-bar", () => {
        clickMenu('#menu-bar .md-item[data-sheet-act="view-formula-bar"]');
        ribbonScheduleSync();
      }),
      ribbonCheck("머리글", "sheet-headings", () => {
        clickMenu('#menu-bar .md-item[data-sheet-act="view-headings"]');
        ribbonScheduleSync();
      }),
      ribbonCheck("선택 셀 행/열 표시", "sheet-axis", (on) => {
        const pane = byId("pane-sheet");
        if (pane) pane.dataset.axisHighlight = on ? "on" : "off";
        ribbonScheduleSync();
      }),
      ribbonCheck("페이지 나누기", "sheet-page-breaks", (on) => {
        clickMenu(`#menu-bar .md-item[data-sheet-act="${on ? "view-page-break-preview" : "view-normal"}"]`);
        ribbonScheduleSync();
      }),
      ribbonCheck("0 값이 있는 셀에 0 표시", "sheet-zeros", (on) => {
        host.__CONSORSOFFICE_OFFICE_OPTIONS__?.setSheetShowZeros?.(on);
        ribbonScheduleSync();
      }),
    ];
    checks.forEach((item, index) => {
      const col = index < 3 ? 1 : 2;
      const rowIndex = index < 3 ? index + 1 : index - 2;
      item.wrap.style.gridColumn = String(col);
      item.wrap.style.gridRow = String(rowIndex);
    });
    checksRow.replaceChildren(ribbonCheckGroup(checks, true));
  }
  function decorateSheetFormula(body) {
    for (const btn of body.querySelectorAll(".eo-ribbon-fn-group .eo-ribbon-btn")) {
      if (btn.getAttribute("aria-label") === "자동 합계") continue;
      if (btn.querySelector(".eo-ribbon-btn-caret")) continue;
      const caret = el("span", "eo-ribbon-btn-caret");
      caret.setAttribute("aria-hidden", "true");
      caret.appendChild(el("span", "eo-chevron"));
      btn.appendChild(caret);
    }
    const btn = body.querySelector('[data-eo-command="sheet.calc-options"]');
    if (btn) btn.setAttribute("aria-expanded", "false");
  }
  function decorateTab(module, key, body) {
    if (module !== "SHEET" || !body) return;
    if (key === "layout") {
      decorateSheetLayout(body);
      syncLayoutScale();
    }
    if (key === "view") decorateSheetView(body);
    if (key === "formula") decorateSheetFormula(body);
  }

  // ---- State needs & sync -----------------------------------------------------------------------
  function needsState() {
    const sheet = activeSheet();
    const notes = layoutApi()?.notesOf?.(sheet) || [];
    const filter = layoutApi()?.filterOf?.(sheet);
    const outline = layoutApi()?.outlineOf?.(sheet);
    const selectedObjects = host.__CONSORSOFFICE_SHEET_OBJECT_ARRANGE__?.getSelectedIds?.() || [];
    const arranged = host.__CONSORSOFFICE_SHEET_LAYOUT__?.objectArrangeOf?.(sheet);
    return {
      "sheet-never": false,
      "sheet-object": selectedObjects.length > 0 || Boolean(host.__CONSORSOFFICE_SHEET_MEDIA__?.getSelectedImageId?.()),
      "sheet-filter": Boolean(filter && ((filter.columns && filter.columns.some((c) => c && (c.value || c.values?.length || c.op || c.criteria))) || (filter.hidden && filter.hidden.length > 0))),
      "sheet-outline": Boolean(outline && ((outline.rows && outline.rows.length > 0) || (outline.cols && outline.cols.length > 0))),
      "sheet-note": notes.length > 0,
      "sheet-ink": Boolean(document.querySelector("#sheet-ink-layer [data-eo-ink-id]")),
    };
  }

  function syncComfortButton() {
    const btn = ribbonBody()?.querySelector('[data-eo-ribbon-target="eo-action:sheet-comfort"]');
    if (!btn) return;
    const on = app()?.dataset?.sheetComfort === "on";
    const pressed = String(on);
    if (btn.getAttribute("aria-pressed") !== pressed) btn.setAttribute("aria-pressed", pressed);
  }

  function ensureSheetClipboardCarets() {
    const clip = document.querySelector("#icon-toolbar .eo-home-clipboard");
    if (!clip) return;
    for (const btn of clip.querySelectorAll('[data-studio-cmd="clip-copy"], [data-sheet-act="format-painter"]')) {
      if (btn.querySelector(".eo-ribbon-caret")) continue;
      const caret = el("span", "eo-ribbon-caret");
      caret.setAttribute("aria-hidden", "true");
      caret.appendChild(el("span", "eo-chevron"));
      btn.appendChild(caret);
    }
  }

  function sync(module, tab) {
    if ((module || app()?.dataset?.module) !== "SHEET") return;
    ensureSheetClipboardCarets();
    const body = ribbonBody();
    if (body && !body.hidden) {
      const state = needsState();
      for (const btn of body.querySelectorAll(".eo-ribbon-btn[data-eo-ribbon-needs]")) {
        const need = btn.dataset.eoRibbonNeeds;
        if (!Object.prototype.hasOwnProperty.call(state, need)) continue;
        const disabled = !state[need];
        if (btn.disabled !== disabled) btn.disabled = disabled;
        const marked = btn.getAttribute("aria-disabled") === "true";
        if (disabled && !marked) btn.setAttribute("aria-disabled", "true");
        else if (!disabled && btn.hasAttribute("aria-disabled")) btn.removeAttribute("aria-disabled");
      }
      syncComfortButton();
      if (tab === "layout") syncLayoutScale();
      if (tab === "formula") {
        const btn = body.querySelector('[data-eo-command="sheet.calc-options"]');
        if (btn && !btn.hasAttribute("aria-expanded")) btn.setAttribute("aria-expanded", "false");
      }
    }
  }

  function bindGlobal() {
    const registry = host.__CONSORSOFFICE_COMMAND_REGISTRY__;
    registry?.register?.("sheet.page-order", () => togglePageOrder(), { label: "페이지 순서" });
    registry?.register?.("sheet.calc-options", (arg) => openCalcMenu(arg?.button), { label: "계산 옵션" });
    registry?.register?.("sheet.translate", () => openTranslateDialog(), { label: "번역" });
    registry?.register?.("sheet.insert-selection-picture", () => insertSelectionPicture(), { label: "선택 영역 그림 삽입" });
    registry?.register?.("sheet.clipart-gallery", () => openClipartGallery(), { label: "클립아트" });
    registry?.register?.("sheet.note-delete", () => deleteNoteCommand(), { label: "메모 삭제" });
    registry?.register?.("sheet.note-prev", () => stepNote(-1), { label: "이전 메모" });
    registry?.register?.("sheet.note-next", () => stepNote(1), { label: "다음 메모" });
    registry?.register?.("sheet.note-toggle-all", () => clickMenu('#menu-bar .md-item[data-kinds~="SHEET"][data-sheet-act="note-toggle-all"]'), { label: "메모 표시/숨기기" });
    registry?.register?.("sheet.note-show-all", () => noteShowAll(), { label: "메모 모두 표시" });
    registry?.register?.("sheet.data.existing", () => openConnectionList(), { label: "기존 연결" });
    registry?.register?.("sheet.data.new", () => openConnectionNew(), { label: "연결" });
    registry?.register?.("sheet.data.refresh-all", () => refreshAllConnections(), { label: "모두 새로 고침" });
    registry?.register?.("sheet.data.props", () => false, { label: "속성" });

    document.addEventListener("keydown", (ev) => {
      if (ev.key !== "Escape") return;
      const menu = byId("sheet-calc-options-menu");
      if (!menu || menu.hidden) return;
      const trigger = ribbonBody()?.querySelector('[data-eo-command="sheet.calc-options"]');
      if (menu.contains(document.activeElement) || document.activeElement === trigger) {
        ev.preventDefault?.();
        closeCalcMenu(true);
      }
    });
    document.addEventListener("mousedown", (ev) => {
      const menu = byId("sheet-calc-options-menu");
      if (!menu || menu.hidden) return;
      if (!menu.contains(ev.target) && !ev.target?.closest?.('[data-eo-command="sheet.calc-options"]')) closeCalcMenu(false);
    });
    host.__CONSORSOFFICE_SHEET_IDENTICAL__ = Object.freeze({
      decorateTab, sync, runAction: (action, btn) => (action === "sheet-page-order" ? togglePageOrder() : runViewAction(action, btn)),
      applyScaleFromRibbon, openCalcMenu, openTranslateDialog, openClipartGallery, openConnectionList, openConnectionNew, refreshAllConnections,
      insertSelectionPicture, toggleBaseline: (kind) => {
        const p = host.__CONSORSOFFICE_SHEET_FONT_API__?.formatRange?.("baseline", kind === "sup" ? "sup" : "sub");
        return p;
      },
      toggleShrink: () => host.__CONSORSOFFICE_SHEET_FONT_API__?.formatRange?.("shrinkToFit"),
      connections: () => connections,
    });
  }

  bindGlobal();
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
