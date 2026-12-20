// ConsorsOffice 코파일럿 `@` 컨텍스트 멘션(@문서·@선택·@개요·@표·@시트·@슬라이드·@파일) 및 트리거 매처.
// 허용 라이선스 오픈소스 에디터의 트리거 매칭·타입어헤드·멘션 경계 패턴을 바닐라 DOM 구조로 정리했다.

(function (host) {
  "use strict";

  const MAX_MENTIONS = 4;
  const MAX_ATTACH_FILE_BYTES = 64 * 1024;
  const MAX_MENTION_CONTENT_BYTES = 4096;
  const MAX_MENTION_LABEL_BYTES = 128;
  const ALLOWED_FILE_EXTS = new Set([".txt", ".md", ".csv", ".json", ".xml", ".html", ".htm", ".log", ".tsv"]);

  function clipUtf8(str, maxBytes) {
    const fn = host.__EASYOFFICE_COPILOT_TEXT__?.clipUtf8Bytes;
    if (typeof fn === "function") return fn(String(str ?? ""), maxBytes);
    const text = String(str ?? "");
    return text.length * 3 <= maxBytes ? text : text.slice(0, Math.floor(maxBytes / 3));
  }

  function utf8Len(str) {
    const fn = host.__EASYOFFICE_COPILOT_TEXT__?.utf8ByteLength;
    if (typeof fn === "function") return fn(String(str ?? ""));
    if (typeof host.TextEncoder === "function") return new host.TextEncoder().encode(String(str ?? "")).byteLength;
    return String(str ?? "").length * 3;
  }

  /**
   * 커서 앞 텍스트에서 지정 트리거 문자(`/` 또는 `@`)로 시작하는 활성 질의를 찾는다.
   * 문장 시작·공백·여는 괄호 직후의 트리거만 인정해 URL(`https://`)이나 이메일(`a@b.com`) 오탐을 막는다.
   */
  function findTriggerMatch(textBeforeCaret, triggerChar, { startOfLine = false, maxQueryLen = 40 } = {}) {
    const text = String(textBeforeCaret ?? "");
    if (!text || !triggerChar || triggerChar.length !== 1) return null;
    let idx = text.lastIndexOf(triggerChar);
    if (idx < 0) return null;
    if (startOfLine) {
      const before = text.slice(0, idx);
      if (before.trim().length > 0) return null;
    } else if (idx > 0) {
      const prev = text[idx - 1];
      if (!/[\s(\u00A0]/.test(prev)) return null;
    }
    const query = text.slice(idx + 1);
    if (query.length > maxQueryLen) return null;
    if (/[\s\r\n]/.test(query) || query.includes(triggerChar)) return null;
    return { start: idx, end: text.length, query, raw: text.slice(idx) };
  }

  function fileExtensionOf(name) {
    const clean = String(name || "").trim().toLowerCase();
    const dot = clean.lastIndexOf(".");
    return dot >= 0 ? clean.slice(dot) : "";
  }

  function summarizeDocument(mod, deps) {
    const { document, copilotActions, sheetDataStore, slideDeckState } = deps;
    if (mod === "DOC" || mod === "HWP") {
      const blocks = host.__EASYOFFICE_COPILOT_DOC_HTML__?.docBlocksOf?.(document.getElementById("doc-editor")) || [];
      const lines = [];
      for (let i = 0; i < blocks.length && lines.length < 40; i += 1) {
        const txt = String(blocks[i]?.textContent || "").trim();
        if (txt) lines.push(`[${i + 1}] ${txt}`);
      }
      return clipUtf8(lines.join("\n"), MAX_MENTION_CONTENT_BYTES);
    }
    if (mod === "SHEET" && sheetDataStore) {
      const lines = [];
      for (const tab of Object.keys(sheetDataStore).slice(0, 8)) {
        const cells = sheetDataStore[tab] || {};
        const coords = Object.keys(cells).sort((a, b) => a.localeCompare(b)).slice(0, 12);
        const sample = coords.map((c) => `${c}=${cells[c]?.formula || cells[c]?.value || ""}`).join(", ");
        lines.push(`${tab}: ${sample}`);
      }
      return clipUtf8(lines.join("\n"), MAX_MENTION_CONTENT_BYTES);
    }
    if (mod === "SLIDE" && Array.isArray(slideDeckState)) {
      const lines = slideDeckState.slice(0, 16).map((s, i) => `슬라이드 ${i + 1}: ${String(s?.title || "").trim()}`);
      return clipUtf8(lines.join("\n"), MAX_MENTION_CONTENT_BYTES);
    }
    const extracted = copilotActions?.extractContext?.(mod);
    if (extracted?.context?.pdf?.text) return clipUtf8(extracted.context.pdf.text, MAX_MENTION_CONTENT_BYTES);
    return clipUtf8(JSON.stringify(extracted?.context || {}), MAX_MENTION_CONTENT_BYTES);
  }

  function summarizeSelection(mod, deps) {
    const { document, copilotActions } = deps;
    const label = copilotActions?.getSelectionLabel?.(mod) || "";
    if (mod === "DOC" || mod === "HWP") {
      const sel = host.getSelection?.();
      const editor = document.getElementById("doc-editor");
      if (sel && sel.rangeCount > 0 && !sel.isCollapsed && editor?.contains(sel.getRangeAt(0).commonAncestorContainer)) {
        return { label: label || "선택 텍스트", content: clipUtf8(String(sel.getRangeAt(0).toString?.() || "").trim(), MAX_MENTION_CONTENT_BYTES) };
      }
      const target = copilotActions?.getCommandTarget?.(mod);
      if (target?.selection?.selectedText) {
        return { label: label || "선택 텍스트", content: clipUtf8(target.selection.selectedText, MAX_MENTION_CONTENT_BYTES) };
      }
      return { label: "선택 영역", content: "" };
    }
    if (mod === "SHEET") {
      const extracted = copilotActions?.extractContext?.("SHEET");
      const cells = (extracted?.context?.sheet?.cells || []).slice(0, 32);
      const text = cells.map((c) => `${c.coord}: ${c.raw || c.value}`).join("\n");
      return { label: label || "A1", content: clipUtf8(text, MAX_MENTION_CONTENT_BYTES) };
    }
    if (mod === "SLIDE") {
      const extracted = copilotActions?.extractContext?.("SLIDE");
      const active = extracted?.context?.slide?.slides?.[extracted?.context?.slide?.activeIndex || 0];
      const text = active ? [active.title, ...(active.bullets || [])].filter(Boolean).join("\n") : "";
      return { label: label || "현재 슬라이드", content: clipUtf8(text, MAX_MENTION_CONTENT_BYTES) };
    }
    return { label: label || "선택 영역", content: "" };
  }

  function collectCandidates(mod, deps) {
    const { document, sheetDataStore, slideDeckState } = deps;
    const list = [
      {
        id: "ctx:doc",
        kind: "doc",
        label: "현재 문서",
        icon: "file-doc",
        keywords: ["문서", "현재", "전체", "doc", "document"],
        resolve: () => ({ id: "ctx:doc", kind: "doc", label: "현재 문서", content: summarizeDocument(mod, deps) }),
      },
      {
        id: "ctx:selection",
        kind: "selection",
        label: "선택 영역",
        icon: "text-cursor",
        keywords: ["선택", "범위", "selection"],
        resolve: () => {
          const s = summarizeSelection(mod, deps);
          return { id: "ctx:selection", kind: "selection", label: s.label, content: s.content };
        },
      },
    ];

    if (mod === "DOC") {
      const editor = document.getElementById("doc-editor");
      const headings = Array.from(editor?.querySelectorAll?.("h1, h2, h3, h4") || [])
        .map((h) => String(h.textContent || "").trim())
        .filter(Boolean);
      if (headings.length > 0) {
        list.push({
          id: "ctx:headings",
          kind: "heading",
          label: "문서 개요",
          icon: "list-bullet",
          keywords: ["개요", "제목", "머리글", "heading", "outline"],
          resolve: () => ({ id: "ctx:headings", kind: "heading", label: "문서 개요", content: clipUtf8(headings.join("\n"), MAX_MENTION_CONTENT_BYTES) }),
        });
      }
      const tables = Array.from(editor?.querySelectorAll?.("table") || []);
      if (tables.length > 0) {
        list.push({
          id: "ctx:tables",
          kind: "table",
          label: "문서 표",
          icon: "table",
          keywords: ["표", "테이블", "table"],
          resolve: () => {
            const rows = tables.slice(0, 4).map((t, i) => `표 ${i + 1}: ${String(t.textContent || "").replace(/\s+/g, " ").trim()}`);
            return { id: "ctx:tables", kind: "table", label: "문서 표", content: clipUtf8(rows.join("\n"), MAX_MENTION_CONTENT_BYTES) };
          },
        });
      }
    } else if (mod === "SHEET" && sheetDataStore) {
      for (const tabName of Object.keys(sheetDataStore).slice(0, 6)) {
        list.push({
          id: "ctx:sheet:" + tabName,
          kind: "sheet",
          label: tabName,
          icon: "file-sheet",
          keywords: ["시트", "sheet", tabName.toLowerCase()],
          resolve: () => {
            const cells = sheetDataStore[tabName] || {};
            const lines = Object.keys(cells)
              .sort((a, b) => a.localeCompare(b))
              .slice(0, 40)
              .map((coord) => `${coord}=${cells[coord]?.formula || cells[coord]?.value || ""}`);
            return { id: "ctx:sheet:" + tabName, kind: "sheet", label: tabName, content: clipUtf8(lines.join("\n"), MAX_MENTION_CONTENT_BYTES) };
          },
        });
      }
    } else if (mod === "SLIDE" && Array.isArray(slideDeckState)) {
      slideDeckState.slice(0, 8).forEach((slide, idx) => {
        const title = String(slide?.title || "").trim();
        const label = title ? `슬라이드 ${idx + 1}: ${clipUtf8(title, 48)}` : `슬라이드 ${idx + 1}`;
        list.push({
          id: "ctx:slide:" + idx,
          kind: "slide",
          label,
          icon: "file-slide",
          keywords: ["슬라이드", "slide", String(idx + 1), title.toLowerCase()],
          resolve: () => {
            const text = [title, ...(Array.isArray(slide?.bullets) ? slide.bullets : []), String(slide?.notes || "").trim()].filter(Boolean).join("\n");
            return { id: "ctx:slide:" + idx, kind: "slide", label, content: clipUtf8(text, MAX_MENTION_CONTENT_BYTES) };
          },
        });
      });
    }

    list.push({
      id: "ctx:file",
      kind: "file",
      label: "파일 첨부…",
      icon: "file-plus",
      keywords: ["파일", "첨부", "file", "attach"],
      isFileTrigger: true,
    });
    return list;
  }

  function filterCandidates(candidates, query) {
    const q = String(query || "").trim().toLowerCase();
    if (!q) return candidates;
    return candidates.filter((c) => c.label.toLowerCase().includes(q) || c.keywords.some((k) => k.includes(q)));
  }

  async function readTextFileBounded(file) {
    if (!file) return { ok: false, error: "첨부할 파일이 없습니다." };
    const name = clipUtf8(String(file.name || "파일").trim() || "파일", MAX_MENTION_LABEL_BYTES);
    const ext = fileExtensionOf(name);
    if (ext && !ALLOWED_FILE_EXTS.has(ext)) {
      return { ok: false, error: "지원하지 않는 텍스트 파일 형식입니다." };
    }
    const size = Number(file.size);
    if (Number.isFinite(size) && size > MAX_ATTACH_FILE_BYTES) {
      return { ok: false, error: "첨부 파일 크기 상한(64KB)을 초과했습니다." };
    }
    let raw = "";
    if (typeof file.text === "function") {
      raw = await file.text();
    } else if (typeof file.content === "string") {
      raw = file.content;
    } else {
      return { ok: false, error: "파일 내용을 읽을 수 없습니다." };
    }
    if (utf8Len(raw) > MAX_ATTACH_FILE_BYTES) {
      return { ok: false, error: "첨부 파일 크기 상한(64KB)을 초과했습니다." };
    }
    if (raw.includes("\u0000")) {
      return { ok: false, error: "텍스트 파일만 첨부할 수 있습니다." };
    }
    return { ok: true, mention: { id: "file:" + name, kind: "file", label: name, content: clipUtf8(raw, MAX_MENTION_CONTENT_BYTES) } };
  }

  function createMentionController(deps) {
    const {
      document,
      textarea,
      menuEl,
      chipRowEl,
      fileInputEl,
      getActiveModule,
      onNotify,
      onChange,
    } = deps;
    const icons = host.__EASYOFFICE_ICONS__;
    const popup = host.__EASYOFFICE_COPILOT_POPUP__;
    const view = document.defaultView || host;

    let attached = [];
    let openMatch = null;
    let visibleOptions = [];
    let activeIdx = 0;
    let composing = false;

    function renderChips() {
      if (!chipRowEl) return;
      chipRowEl.hidden = attached.length === 0;
      const nodes = attached.map((item) => {
        const chip = document.createElement("span");
        chip.className = "eo-copilot-mention-chip";
        chip.dataset.mentionId = item.id;
        chip.dataset.mentionKind = item.kind;
        const label = document.createElement("span");
        label.className = "eo-copilot-mention-label";
        label.textContent = "@" + item.label;
        const rm = document.createElement("button");
        rm.type = "button";
        rm.className = "eo-copilot-mention-remove";
        rm.setAttribute("aria-label", item.label + " 제거");
        rm.title = "제거";
        icons?.setIcon?.(document, rm, "close");
        rm.addEventListener("mousedown", (ev) => ev.preventDefault());
        rm.addEventListener("click", () => removeMention(item.id));
        chip.appendChild(label);
        chip.appendChild(rm);
        return chip;
      });
      chipRowEl.replaceChildren(...nodes);
      onChange?.();
    }

    function addMention(item) {
      if (!item || !item.label) return false;
      const id = String(item.id || `${item.kind}:${item.label}`);
      const existing = attached.findIndex((m) => m.id === id);
      const normalized = {
        id,
        kind: String(item.kind || "doc"),
        label: clipUtf8(String(item.label).trim(), MAX_MENTION_LABEL_BYTES),
        content: clipUtf8(String(item.content || ""), MAX_MENTION_CONTENT_BYTES),
      };
      if (existing >= 0) {
        attached[existing] = normalized;
        renderChips();
        return true;
      }
      if (attached.length >= MAX_MENTIONS) {
        onNotify?.(`첨부 문맥은 최대 ${MAX_MENTIONS}개까지 가능합니다`);
        return false;
      }
      attached.push(normalized);
      renderChips();
      return true;
    }

    function removeMention(id) {
      const next = attached.filter((m) => m.id !== id);
      if (next.length === attached.length) return false;
      attached = next;
      renderChips();
      return true;
    }

    function clear() {
      if (attached.length === 0) return;
      attached = [];
      renderChips();
    }

    function closeMenu() {
      if (!menuEl) return;
      openMatch = null;
      visibleOptions = [];
      activeIdx = 0;
      menuEl.hidden = true;
      textarea?.setAttribute?.("aria-expanded", "false");
    }

    function removeTriggerFromTextarea(match) {
      if (!textarea || !match) return;
      const val = String(textarea.value || "");
      const next = val.slice(0, match.start) + val.slice(match.end);
      textarea.value = next;
      if (typeof textarea.setSelectionRange === "function") {
        textarea.setSelectionRange(match.start, match.start);
      }
      textarea.dispatchEvent?.(typeof view.Event === "function" ? new view.Event("input", { bubbles: true }) : { type: "input", target: textarea });
    }

    async function attachFile(file) {
      const res = await readTextFileBounded(file);
      if (!res.ok) {
        onNotify?.(res.error);
        return false;
      }
      return addMention(res.mention);
    }

    function openFilePicker() {
      if (fileInputEl) {
        fileInputEl.value = "";
        fileInputEl.click?.();
        return;
      }
      const picker = document.createElement("input");
      picker.type = "file";
      picker.accept = Array.from(ALLOWED_FILE_EXTS).join(",");
      picker.setAttribute("aria-label", "문맥 파일 첨부");
      picker.addEventListener("change", () => {
        const file = picker.files?.[0];
        if (file) void attachFile(file);
      });
      picker.click?.();
    }

    function chooseOption(option) {
      if (!option) return;
      const match = openMatch;
      closeMenu();
      removeTriggerFromTextarea(match);
      if (option.isFileTrigger) {
        openFilePicker();
        return;
      }
      const resolved = option.resolve?.();
      if (resolved) addMention(resolved);
      textarea?.focus?.();
    }

    function renderMenu() {
      if (!menuEl || !textarea) return;
      if (visibleOptions.length === 0) {
        closeMenu();
        return;
      }
      activeIdx = Math.max(0, Math.min(activeIdx, visibleOptions.length - 1));
      const nodes = visibleOptions.map((opt, idx) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "eo-copilot-popup-item eo-copilot-mention-option";
        btn.setAttribute("role", "option");
        btn.setAttribute("aria-selected", idx === activeIdx ? "true" : "false");
        btn.dataset.mentionOpt = opt.id;
        const icon = document.createElement("span");
        icon.className = "eo-copilot-popup-icon";
        icon.setAttribute("aria-hidden", "true");
        icons?.setIcon?.(document, icon, opt.icon || "file");
        const txt = document.createElement("span");
        txt.textContent = opt.label;
        btn.appendChild(icon);
        btn.appendChild(txt);
        btn.addEventListener("mousedown", (ev) => ev.preventDefault());
        btn.addEventListener("mouseenter", () => {
          activeIdx = idx;
          syncActiveOption();
        });
        btn.addEventListener("click", () => chooseOption(opt));
        return btn;
      });
      menuEl.replaceChildren(...nodes);
      menuEl.hidden = false;
      textarea.setAttribute("aria-expanded", "true");
      const box = textarea.getBoundingClientRect?.();
      if (box && popup?.placeMenu) {
        popup.placeMenu({ view, menu: menuEl, box, preferred: "up", align: "start", gap: 6 });
      }
    }

    function syncActiveOption() {
      if (!menuEl) return;
      const opts = Array.from(menuEl.querySelectorAll('[role="option"]'));
      opts.forEach((el, idx) => el.setAttribute("aria-selected", idx === activeIdx ? "true" : "false"));
    }

    function evaluateTrigger() {
      if (!textarea || !menuEl || composing) return;
      const val = String(textarea.value || "");
      const pos = Number.isInteger(textarea.selectionStart) ? textarea.selectionStart : val.length;
      const match = findTriggerMatch(val.slice(0, pos), "@", { startOfLine: false, maxQueryLen: 32 });
      if (!match) {
        closeMenu();
        return;
      }
      openMatch = match;
      const candidates = collectCandidates(getActiveModule?.() || "DOC", deps);
      visibleOptions = filterCandidates(candidates, match.query);
      activeIdx = 0;
      renderMenu();
    }

    function handleKeydown(ev) {
      if (!menuEl || menuEl.hidden || visibleOptions.length === 0) return false;
      if (ev.isComposing || ev.keyCode === 229 || composing) return false;
      if (ev.key === "ArrowDown") {
        ev.preventDefault();
        activeIdx = (activeIdx + 1) % visibleOptions.length;
        syncActiveOption();
        return true;
      }
      if (ev.key === "ArrowUp") {
        ev.preventDefault();
        activeIdx = (activeIdx - 1 + visibleOptions.length) % visibleOptions.length;
        syncActiveOption();
        return true;
      }
      if (ev.key === "Home") {
        ev.preventDefault();
        activeIdx = 0;
        syncActiveOption();
        return true;
      }
      if (ev.key === "End") {
        ev.preventDefault();
        activeIdx = visibleOptions.length - 1;
        syncActiveOption();
        return true;
      }
      if (ev.key === "Escape") {
        ev.preventDefault();
        closeMenu();
        return true;
      }
      if ((ev.key === "Enter" && !ev.shiftKey) || ev.key === "Tab") {
        ev.preventDefault();
        chooseOption(visibleOptions[activeIdx]);
        return true;
      }
      return false;
    }

    function bind() {
      if (!textarea) return;
      textarea.addEventListener("compositionstart", () => { composing = true; closeMenu(); });
      textarea.addEventListener("compositionend", () => { composing = false; evaluateTrigger(); });
      textarea.addEventListener("input", () => evaluateTrigger());
      textarea.addEventListener("click", () => evaluateTrigger());
      if (!deps.skipKeydownBind) textarea.addEventListener("keydown", (ev) => { handleKeydown(ev); });
      document.addEventListener("mousedown", (ev) => {
        if (!menuEl || menuEl.hidden) return;
        if (!menuEl.contains(ev.target) && !textarea.contains(ev.target)) closeMenu();
      });
      fileInputEl?.addEventListener("change", () => {
        const file = fileInputEl.files?.[0];
        if (file) void attachFile(file);
      });
    }

    return {
      bind,
      getMentions: () => attached.map(({ kind, label, content }) => ({ kind, label, content })),
      addMention,
      removeMention,
      attachFile,
      clear,
      closeMenu,
      isMenuOpen: () => Boolean(menuEl && !menuEl.hidden),
      handleKeydown,
      evaluateTrigger,
    };
  }

  host.__EASYOFFICE_COPILOT_MENTIONS__ = Object.freeze({
    MAX_MENTIONS,
    MAX_ATTACH_FILE_BYTES,
    MAX_MENTION_CONTENT_BYTES,
    findTriggerMatch,
    readTextFileBounded,
    createMentionController,
  });
})(globalThis.__EASYOFFICE_HOST_ENV__ || globalThis);
