// ConsorsOffice 코파일럿 `@` 컨텍스트 멘션(@문서·@선택·@개요·@표·@시트·@슬라이드·@파일) 및 트리거 매처.
// 허용 라이선스 오픈소스 에디터의 트리거 매칭·타입어헤드·멘션 경계 패턴을 바닐라 DOM 구조로 정리했다.

(function (host) {
  "use strict";

  const UTF8_ENCODER = typeof host.TextEncoder === "function" ? new host.TextEncoder() : null;
  const MAX_MENTIONS = 4;
  const MAX_ATTACH_FILE_BYTES = 64 * 1024;
  const MAX_ATTACH_OFFICE_FILE_BYTES = 8 * 1024 * 1024;
  const MAX_ATTACH_IMAGE_FILE_BYTES = 16 * 1024 * 1024;
  const MAX_MENTION_CONTENT_BYTES = 4096;
  const MAX_MENTION_LABEL_BYTES = 128;
  const ALLOWED_FILE_EXTS = new Set([".txt", ".md", ".csv", ".json", ".xml", ".html", ".htm", ".log", ".tsv"]);
  const ALLOWED_OFFICE_EXTS = new Set([".xlsx", ".docx", ".hwpx", ".hwp", ".pdf", ".pptx"]);
  const ALLOWED_IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);
  const MAX_WORKSPACE_INDEX_FILES = 256;
  const MAX_WORKSPACE_SEARCH_HITS = 20;

  function clipUtf8(str, maxBytes) {
    const fn = host.__CONSORSOFFICE_COPILOT_TEXT__?.clipUtf8Bytes;
    if (typeof fn === "function") return fn(String(str ?? ""), maxBytes);
    const text = String(str ?? "");
    return text.length * 3 <= maxBytes ? text : text.slice(0, Math.floor(maxBytes / 3));
  }

  function utf8Len(str) {
    const fn = host.__CONSORSOFFICE_COPILOT_TEXT__?.utf8ByteLength;
    if (typeof fn === "function") return fn(String(str ?? ""));
    if (UTF8_ENCODER) return UTF8_ENCODER.encode(String(str ?? "")).byteLength;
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

  function sanitizeLabel(raw) {
    return String(raw ?? "").replace(/[\r\n\t\u0000-\u001F\u007F]+/g, " ").replace(/\s+/g, " ").trim();
  }

  function fileExtensionOf(name) {
    const clean = sanitizeLabel(name).toLowerCase();
    const dot = clean.lastIndexOf(".");
    return dot > 0 && dot < clean.length - 1 ? clean.slice(dot) : "";
  }

  const compareCodeUnits = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

  // The smallest `limit` keys in code-unit order without sorting the whole list (binary insertion,
  // O(n log k)). Sheet summaries of 10k cells only need the first 12/40 coordinates.
  function topCoords(coords, limit) {
    if (!(limit > 0)) return [];
    const out = [];
    for (let i = 0; i < coords.length; i += 1) {
      const key = coords[i];
      if (out.length === limit && compareCodeUnits(key, out[limit - 1]) >= 0) continue;
      let lo = 0;
      let hi = out.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (compareCodeUnits(out[mid], key) <= 0) lo = mid + 1;
        else hi = mid;
      }
      out.splice(lo, 0, key);
      if (out.length > limit) out.pop();
    }
    return out;
  }

  function parseCellRef(coord) {
    const clean = String(coord || "").trim().toUpperCase().replace(/\$/g, "");
    return host.__CONSORSOFFICE_SHEET_REFS__.parseRef(clean);
  }

  function parseRangeBounds(rangeStr) {
    const clean = String(rangeStr || "").trim();
    if (!clean) return null;
    const parts = clean.split(":");
    if (parts.length > 2) return null;
    const p1 = parseCellRef(parts[0]);
    const p2 = parts.length === 2 ? parseCellRef(parts[1]) : p1;
    if (!p1 || !p2) return null;
    return {
      r1: Math.min(p1.row, p2.row),
      r2: Math.max(p1.row, p2.row),
      c1: Math.min(p1.col, p2.col),
      c2: Math.max(p1.col, p2.col),
    };
  }

  function summarizeDocument(mod, deps) {
    const { document, copilotActions, sheetDataStore, slideDeckState } = deps;
    if (mod === "DOC") {
      const blocks = host.__CONSORSOFFICE_COPILOT_DOC_HTML__?.docBlocksOf?.(document.getElementById("doc-editor")) || [];
      const lines = [];
      for (let i = 0; i < blocks.length && lines.length < 40; i += 1) {
        const txt = String(blocks[i]?.textContent || "").trim();
        if (txt) lines.push(`[${i + 1}] ${txt}`);
      }
      return clipUtf8(lines.join("\n"), MAX_MENTION_CONTENT_BYTES);
    }
    if (mod === "HWP") {
      const extracted = copilotActions?.extractContext?.("HWP");
      const paras = Array.isArray(extracted?.context?.doc?.paragraphs) ? extracted.context.doc.paragraphs : [];
      const lines = [];
      for (let i = 0; i < paras.length && lines.length < 40; i += 1) {
        const txt = String(paras[i] || "").trim();
        if (txt) lines.push(`[${i + 1}] ${txt}`);
      }
      return clipUtf8(lines.join("\n"), MAX_MENTION_CONTENT_BYTES);
    }
    if (mod === "SHEET" && sheetDataStore) {
      const lines = [];
      for (const tab of Object.keys(sheetDataStore).slice(0, 8)) {
        const cells = sheetDataStore[tab] || {};
        const coords = topCoords(Object.keys(cells), 12);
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
    if (mod === "DOC") {
      const sel = host.getSelection?.();
      const editor = document.getElementById("doc-editor");
      if (sel && sel.rangeCount > 0 && editor?.contains(sel.getRangeAt(0).commonAncestorContainer)) {
        const range = sel.getRangeAt(0);
        if (!sel.isCollapsed) {
          return { label: label || "선택 텍스트", content: clipUtf8(String(range.toString?.() || "").trim(), MAX_MENTION_CONTENT_BYTES) };
        }
        const blocks = host.__CONSORSOFFICE_COPILOT_DOC_HTML__?.docBlocksOf?.(editor) || [];
        let cur = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
        while (cur && cur.parentElement !== editor) cur = cur.parentElement;
        const idx = cur ? blocks.indexOf(cur) : -1;
        if (idx >= 0) {
          const text = String(blocks[idx]?.textContent || "").trim();
          if (text) return { label: `문단 ${idx + 1}`, content: clipUtf8(text, MAX_MENTION_CONTENT_BYTES) };
        }
      }
      const target = copilotActions?.getCommandTarget?.("DOC");
      if (target?.selection?.selectedText) {
        return { label: label || "선택 텍스트", content: clipUtf8(target.selection.selectedText, MAX_MENTION_CONTENT_BYTES) };
      }
      return { label: "선택 영역", content: "" };
    }
    if (mod === "HWP") {
      const target = copilotActions?.getCommandTarget?.("HWP");
      if (target?.selection?.selectedText) {
        return { label: label || "선택 텍스트", content: clipUtf8(target.selection.selectedText, MAX_MENTION_CONTENT_BYTES) };
      }
      const extracted = copilotActions?.extractContext?.("HWP");
      const selText = String(extracted?.context?.doc?.selectedText || "").trim();
      return { label: label || "선택 영역", content: clipUtf8(selText, MAX_MENTION_CONTENT_BYTES) };
    }
    if (mod === "SHEET") {
      const extracted = copilotActions?.extractContext?.("SHEET");
      const allCells = extracted?.context?.sheet?.cells || [];
      const bounds = parseRangeBounds(label || extracted?.selection?.range);
      const filtered = bounds
        ? allCells.filter((c) => {
          const p = parseCellRef(c.coord);
          return p && p.row >= bounds.r1 && p.row <= bounds.r2 && p.col >= bounds.c1 && p.col <= bounds.c2;
        })
        : allCells;
      const cells = (filtered.length > 0 ? filtered : allCells).slice(0, 32);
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
      const collectHeadings = () => Array.from(editor?.querySelectorAll?.("h1, h2, h3, h4") || [])
        .map((h) => String(h.textContent || "").trim())
        .filter(Boolean);
      const collectTables = () => Array.from(editor?.querySelectorAll?.("table") || [])
        .filter((t) => !t.classList?.contains?.("eo-doc-chart-data"));
      // On each keystroke only ask whether a heading/table exists; the full DOM walk waits until
      // the user picks the candidate.
      const hasHeadings = Boolean(editor?.querySelector?.("h1, h2, h3, h4"));
      if (hasHeadings) {
        list.push({
          id: "ctx:headings",
          kind: "heading",
          label: "문서 개요",
          icon: "list-bullet",
          keywords: ["개요", "제목", "머리글", "heading", "outline"],
          resolve: () => ({ id: "ctx:headings", kind: "heading", label: "문서 개요", content: clipUtf8(collectHeadings().join("\n"), MAX_MENTION_CONTENT_BYTES) }),
        });
      }
      const firstTable = editor?.querySelector?.("table");
      const hasTables = Boolean(firstTable && (!firstTable.classList?.contains?.("eo-doc-chart-data") || collectTables().length > 0));
      if (hasTables) {
        list.push({
          id: "ctx:tables",
          kind: "table",
          label: "문서 표",
          icon: "table",
          keywords: ["표", "테이블", "table"],
          resolve: () => {
            const rows = collectTables().slice(0, 4).map((t, i) => `표 ${i + 1}: ${String(t.textContent || "").replace(/\s+/g, " ").trim()}`);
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
            const lines = topCoords(Object.keys(cells), 40)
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

    const openTabs = typeof deps.getOpenTabs === "function"
      ? deps.getOpenTabs()
      : (typeof host.__CONSORSOFFICE_GET_OPEN_TABS__ === "function" ? host.__CONSORSOFFICE_GET_OPEN_TABS__() : []);
    if (Array.isArray(openTabs)) {
      const modIcon = (m) => {
        const key = String(m || "").toUpperCase();
        if (key === "SHEET") return "file-sheet";
        if (key === "SLIDE") return "file-slide";
        return "file-doc";
      };
      for (const tab of openTabs.slice(0, 12)) {
        if (!tab || typeof tab !== "object" || tab.active === true) continue;
        const tabId = sanitizeLabel(tab.id || tab.tabId || tab.title);
        const tabTitle = clipUtf8(sanitizeLabel(tab.title || tab.name || tabId), 64);
        if (!tabId || !tabTitle) continue;
        list.push({
          id: "ctx:tab:" + tabId,
          kind: "doc",
          label: tabTitle,
          icon: modIcon(tab.module),
          keywords: ["문서", "탭", "열린", "tab", "doc", tabTitle.toLowerCase()],
          resolve: () => {
            const raw = typeof tab.summarize === "function" ? tab.summarize() : String(tab.content ?? tab.summary ?? "");
            return {
              id: "ctx:tab:" + tabId,
              kind: "doc",
              label: tabTitle,
              content: clipUtf8(String(raw || ""), MAX_MENTION_CONTENT_BYTES),
            };
          },
        });
      }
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
    const name = clipUtf8(sanitizeLabel(file.name) || "파일", MAX_MENTION_LABEL_BYTES);
    const ext = fileExtensionOf(name);
    if (!ALLOWED_FILE_EXTS.has(ext)) {
      return { ok: false, error: "지원하지 않는 파일 형식입니다." };
    }
    const size = Number(file.size);
    if (Number.isFinite(size) && size > MAX_ATTACH_FILE_BYTES) {
      return { ok: false, error: "64KB 이하의 파일만 첨부할 수 있습니다." };
    }
    let raw = "";
    if (typeof file.slice === "function" && typeof file.text === "function") {
      raw = await file.slice(0, MAX_ATTACH_FILE_BYTES + 1).text();
    } else if (typeof file.text === "function") {
      raw = await file.text();
    } else if (typeof file.content === "string") {
      raw = file.content;
    } else {
      return { ok: false, error: "파일 내용을 읽을 수 없습니다." };
    }
    if (utf8Len(raw) > MAX_ATTACH_FILE_BYTES) {
      return { ok: false, error: "64KB 이하의 파일만 첨부할 수 있습니다." };
    }
    if (raw.includes("\u0000")) {
      return { ok: false, error: "텍스트 파일만 첨부할 수 있습니다." };
    }
    return { ok: true, mention: { id: "file:" + name, kind: "file", label: name, untrusted: true, content: clipUtf8(raw, MAX_MENTION_CONTENT_BYTES) } };
  }

  function isSupportedWorkspaceFile(name) {
    const ext = fileExtensionOf(name);
    return ALLOWED_FILE_EXTS.has(ext) || ALLOWED_OFFICE_EXTS.has(ext);
  }

  function formatWorkspaceCitation(hit) {
    if (hit?.citation && typeof hit.citation === "string") return hit.citation.trim();
    const file = sanitizeLabel(hit?.file || hit?.sourceId || hit?.name || "문서");
    if (hit?.coord) return `${file}!${String(hit.coord).trim().toUpperCase()}`;
    if (Number.isInteger(Number(hit?.page)) && Number(hit.page) > 0) return `${file}#p${Number(hit.page)}`;
    return file;
  }

  let lastWorkspaceIndexId = "";

  async function indexWorkspaceFiles(invokeIpc, files) {
    const rawList = Array.isArray(files) ? files : [];
    const accepted = [];
    for (const f of rawList) {
      if (accepted.length >= MAX_WORKSPACE_INDEX_FILES) break;
      if (!f || typeof f !== "object") continue;
      const name = clipUtf8(sanitizeLabel(f.name || f.file || ""), MAX_MENTION_LABEL_BYTES);
      if (!name || !isSupportedWorkspaceFile(name)) continue;
      const id = clipUtf8(String(f.id || name).trim(), 128);
      const ext = fileExtensionOf(name).replace(/^\./, "") || "txt";
      const rawText = typeof f.text === "string"
        ? f.text
        : (typeof f.content === "string" ? f.content : undefined);
      const clippedText = rawText !== undefined ? clipUtf8(rawText, MAX_ATTACH_FILE_BYTES) : undefined;
      const item = {
        id,
        name,
        format: String(f.format || ext).trim().toLowerCase() || "txt",
        ...(f.path ? { path: String(f.path).slice(0, 512) } : {}),
        ...(clippedText !== undefined ? { text: clippedText, content: clippedText } : {}),
        ...(Array.isArray(f.sections) ? { sections: f.sections } : {}),
        ...(Array.isArray(f.sheets) ? { sheets: f.sheets } : {}),
        ...(f.page !== undefined ? { page: Number(f.page) || 1 } : {}),
        ...(f.coord ? { coord: String(f.coord).trim().toUpperCase() } : {}),
      };
      accepted.push(item);
    }
    if (accepted.length === 0) {
      return { ok: false, indexedCount: 0, error: "색인할 지원 문서가 없습니다." };
    }
    if (typeof invokeIpc === "function") {
      try {
        const raw = await invokeIpc("run_smart_assistant", JSON.stringify({
          action: "copilot_workspace_index",
          files: accepted,
        }));
        const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
        if (parsed && parsed.status !== "error" && parsed.ok !== false) {
          if (typeof parsed.indexId === "string" && parsed.indexId.trim()) {
            lastWorkspaceIndexId = parsed.indexId.trim();
          }
          const indexedCount = Number.isInteger(parsed.indexedFiles)
            ? parsed.indexedFiles
            : (Number.isInteger(parsed.indexedCount) ? parsed.indexedCount : accepted.length);
          return {
            ok: true,
            indexedCount,
            indexedFiles: indexedCount,
            ...(parsed.indexId ? { indexId: parsed.indexId } : {}),
            ...(Number.isInteger(parsed.totalNodes) ? { totalNodes: parsed.totalNodes } : {}),
            offline: false,
          };
        }
      } catch {
        // Offline fallback below
      }
    }
    return { ok: true, indexedCount: accepted.length, indexedFiles: accepted.length, offline: true, docs: accepted };
  }

  function tokenizeQuery(text) {
    return String(text || "")
      .toLowerCase()
      .split(/[\s,.;:!?()[\]{}<>"'/\\|+-]+/)
      .filter((t) => t.length >= 2)
      .slice(0, 16);
  }

  function searchLocalDocsFallback(localDocs, query, limit) {
    const terms = tokenizeQuery(query);
    if (terms.length === 0) return [];
    const scored = [];
    for (const doc of (Array.isArray(localDocs) ? localDocs : []).slice(0, MAX_WORKSPACE_INDEX_FILES)) {
      if (!doc || typeof doc !== "object") continue;
      const text = String(doc.text ?? doc.content ?? doc.snippet ?? "");
      if (!text) continue;
      const low = text.toLowerCase();
      let hits = 0;
      for (const term of terms) {
        if (low.includes(term)) hits += 1;
      }
      if (hits === 0) continue;
      const score = hits / terms.length;
      const file = clipUtf8(sanitizeLabel(doc.file || doc.name || "문서"), MAX_MENTION_LABEL_BYTES);
      scored.push({
        file,
        ...(doc.page !== undefined ? { page: Number(doc.page) } : {}),
        ...(doc.coord ? { coord: String(doc.coord).trim().toUpperCase() } : {}),
        snippet: clipUtf8(text.replace(/\s+/g, " ").trim(), 512),
        citation: formatWorkspaceCitation({ ...doc, file }),
        score,
        untrusted: true,
      });
    }
    scored.sort((a, b) => (b.score - a.score) || compareCodeUnits(a.citation, b.citation));
    return scored.slice(0, Math.min(MAX_WORKSPACE_SEARCH_HITS, Math.max(1, Number(limit) || 5)));
  }

  async function searchWorkspace(invokeIpc, query, { limit = 5, maxResults, indexId, localDocs = [] } = {}) {
    const cleanQuery = String(query || "").trim();
    if (!cleanQuery) return { ok: true, hits: [], offline: typeof invokeIpc !== "function" };
    const cappedLimit = Math.min(MAX_WORKSPACE_SEARCH_HITS, Math.max(1, Number(maxResults ?? limit) || 5));
    const resolvedIndexId = String(indexId || lastWorkspaceIndexId || "").trim();
    if (typeof invokeIpc === "function") {
      try {
        const raw = await invokeIpc("run_smart_assistant", JSON.stringify({
          action: "copilot_workspace_search",
          query: cleanQuery,
          maxResults: cappedLimit,
          limit: cappedLimit,
          ...(resolvedIndexId ? { indexId: resolvedIndexId } : {}),
        }));
        const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
        if (parsed && Array.isArray(parsed.hits)) {
          const hits = parsed.hits.slice(0, cappedLimit).map((h) => ({
            file: clipUtf8(sanitizeLabel(h?.fileName || h?.file || h?.name || "문서"), MAX_MENTION_LABEL_BYTES),
            ...(h?.docId ? { docId: String(h.docId) } : {}),
            ...(h?.page !== undefined ? { page: Number(h.page) } : {}),
            ...(h?.coord ? { coord: String(h.coord).trim().toUpperCase() } : {}),
            ...(Array.isArray(h?.headingPath) ? { headingPath: h.headingPath.map((s) => String(s)) } : {}),
            snippet: clipUtf8(String(h?.snippet ?? h?.text ?? ""), 512),
            citation: formatWorkspaceCitation(h),
            score: Number(h?.score) || 0,
            untrusted: true,
          }));
          return { ok: true, hits, offline: false };
        }
      } catch {
        // Offline fallback below
      }
    }
    return {
      ok: true,
      hits: searchLocalDocsFallback(localDocs, cleanQuery, cappedLimit),
      offline: true,
    };
  }

  function bytesToBase64(bytes) {
    if (typeof Buffer === "function") return Buffer.from(bytes).toString("base64");
    let binary = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return host.btoa(binary);
  }

  async function extractOfficeAttachment(file, opts = {}) {
    if (!file) return { ok: false, error: "첨부할 파일이 없습니다." };
    const name = clipUtf8(sanitizeLabel(file.name) || "파일", MAX_MENTION_LABEL_BYTES);
    const ext = fileExtensionOf(name);
    if (!ALLOWED_OFFICE_EXTS.has(ext)) {
      return { ok: false, error: "지원하지 않는 파일 형식입니다." };
    }
    const declaredSize = Number(file.size);
    if (Number.isFinite(declaredSize) && declaredSize > MAX_ATTACH_OFFICE_FILE_BYTES) {
      return { ok: false, error: "8MB 이하의 오피스 파일만 첨부할 수 있습니다." };
    }
    let bytes = null;
    try {
      if (typeof file.arrayBuffer === "function") {
        const buf = await file.arrayBuffer();
        bytes = new Uint8Array(buf);
      } else if (file.bytes instanceof Uint8Array) {
        bytes = file.bytes;
      }
    } catch {
      return { ok: false, error: "오피스 파일을 읽을 수 없습니다." };
    }
    if (!bytes || bytes.byteLength === 0) {
      return { ok: false, error: "오피스 파일이 비어 있습니다." };
    }
    if (bytes.byteLength > MAX_ATTACH_OFFICE_FILE_BYTES) {
      return { ok: false, error: "8MB 이하의 오피스 파일만 첨부할 수 있습니다." };
    }

    const customExtractor = typeof opts.extractOfficeAttachment === "function"
      ? opts.extractOfficeAttachment
      : (typeof host.__CONSORSOFFICE_COPILOT_EXTRACT_ATTACHMENT__ === "function"
        ? host.__CONSORSOFFICE_COPILOT_EXTRACT_ATTACHMENT__
        : null);
    const invokeIpc = typeof opts.invokeIpc === "function"
      ? opts.invokeIpc
      : (typeof host.__TAURI__?.core?.invoke === "function" ? host.__TAURI__.core.invoke : null);

    let extracted = null;
    try {
      if (customExtractor) {
        extracted = await customExtractor({ fileName: name, ext, bytes, maxOutputBytes: MAX_MENTION_CONTENT_BYTES });
      } else if (invokeIpc) {
        const rawRes = await invokeIpc("run_smart_assistant", JSON.stringify({
          action: "copilot_extract_attachment",
          filename: name,
          base64: bytesToBase64(bytes),
          maxSummaryBytes: MAX_MENTION_CONTENT_BYTES,
        }));
        extracted = typeof rawRes === "string" ? JSON.parse(rawRes) : rawRes;
      } else {
        return { ok: false, error: "오피스 파일 추출 경로를 사용할 수 없습니다." };
      }
    } catch (err) {
      return { ok: false, error: String(err?.message || "오피스 파일 내용을 추출할 수 없습니다.") };
    }

    if (!extracted || extracted.ok === false || extracted.status === "error") {
      return { ok: false, error: String(extracted?.error || extracted?.message || "오피스 파일 내용을 추출할 수 없습니다.") };
    }
    const contentText = typeof extracted === "string"
      ? extracted
      : String(extracted.content ?? extracted.summary ?? extracted.text ?? "");
    if (!contentText.trim()) {
      return { ok: false, error: "오피스 파일에서 추출할 텍스트가 없습니다." };
    }
    return {
      ok: true,
      mention: {
        id: "file:" + name,
        kind: "file",
        label: name,
        content: clipUtf8(contentText, MAX_MENTION_CONTENT_BYTES),
      },
    };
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
      getAnchorBox,
      menuPreferred = "up",
    } = deps;
    const icons = host.__CONSORSOFFICE_ICONS__;
    const popup = host.__CONSORSOFFICE_COPILOT_POPUP__;
    const view = document.defaultView || host;

    let attached = [];
    let openMatch = null;
    let visibleOptions = [];
    let activeIdx = 0;
    let composing = false;
    let activePicker = null;

    function disposeDynamicPicker() {
      if (!activePicker) return;
      activePicker.remove?.();
      activePicker = null;
    }

    function renderChips() {
      if (!chipRowEl) return;
      chipRowEl.hidden = attached.length === 0;
      const nodes = attached.map((item) => {
        const chip = document.createElement("span");
        chip.className = "eo-copilot-mention-chip";
        chip.setAttribute("role", "listitem");
        chip.dataset.mentionId = item.id;
        chip.dataset.mentionKind = item.kind;
        if (item.kind === "image") {
          chip.classList.add("eo-copilot-mention-chip--image");
          chip.title = "이미지";
        }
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
      const cleanLabel = clipUtf8(sanitizeLabel(item?.label), MAX_MENTION_LABEL_BYTES);
      if (!item || !cleanLabel) return false;
      const id = String(item.id || `${item.kind}:${cleanLabel}`);
      const existing = attached.findIndex((m) => m.id === id);
      const kind = String(item.kind || "doc");
      const normalized = kind === "image"
        ? {
          id,
          kind: "image",
          label: cleanLabel,
          mediaType: String(item.mediaType || "image/png"),
          data: String(item.data || ""),
        }
        : {
          id,
          kind,
          label: cleanLabel,
          content: clipUtf8(String(item.content || ""), MAX_MENTION_CONTENT_BYTES),
        };
      if (kind === "image" && !normalized.data) return false;
      if (existing >= 0) {
        attached[existing] = normalized;
        renderChips();
        return true;
      }
      if (attached.length >= MAX_MENTIONS) {
        onNotify?.(`문맥은 ${MAX_MENTIONS}개까지 첨부할 수 있습니다`);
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
      disposeDynamicPicker();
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
      textarea?.removeAttribute?.("aria-activedescendant");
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
      const name = clipUtf8(sanitizeLabel(file?.name) || "파일", MAX_MENTION_LABEL_BYTES);
      const ext = fileExtensionOf(name);
      if (ALLOWED_IMAGE_EXTS.has(ext)) {
        const vision = host.__CONSORSOFFICE_COPILOT_VISION__;
        if (typeof vision?.readImageFileBounded !== "function") {
          onNotify?.("이미지 첨부를 사용할 수 없습니다.");
          return false;
        }
        const imageRes = await vision.readImageFileBounded(file);
        if (!imageRes.ok) {
          onNotify?.(imageRes.error);
          return false;
        }
        const img = imageRes.image;
        return addMention({
          id: "image:" + img.label,
          kind: "image",
          label: img.label,
          mediaType: img.mediaType,
          data: img.data,
        });
      }
      if (ALLOWED_OFFICE_EXTS.has(ext)) {
        const officeRes = await extractOfficeAttachment(file, deps);
        if (!officeRes.ok) {
          onNotify?.(officeRes.error);
          return false;
        }
        return addMention(officeRes.mention);
      }
      const res = await readTextFileBounded(file);
      if (!res.ok) {
        onNotify?.(res.error);
        return false;
      }
      return addMention(res.mention);
    }

    async function attachFiles(fileList) {
      const files = Array.from(fileList || []).filter(Boolean);
      let added = 0;
      for (const file of files) {
        if (attached.length >= MAX_MENTIONS) {
          onNotify?.(`문맥은 ${MAX_MENTIONS}개까지 첨부할 수 있습니다`);
          break;
        }
        const ok = await attachFile(file);
        if (ok) added += 1;
      }
      return added;
    }

    function openFilePicker() {
      const acceptAll = [...ALLOWED_FILE_EXTS, ...ALLOWED_OFFICE_EXTS, ...ALLOWED_IMAGE_EXTS].join(",");
      if (fileInputEl) {
        fileInputEl.multiple = true;
        fileInputEl.accept = acceptAll;
        fileInputEl.value = "";
        fileInputEl.click?.();
        return;
      }
      disposeDynamicPicker();
      const picker = document.createElement("input");
      picker.type = "file";
      picker.multiple = true;
      picker.accept = acceptAll;
      picker.hidden = true;
      picker.tabIndex = -1;
      picker.setAttribute("aria-label", "문맥 파일 첨부");
      const cleanup = () => {
        if (activePicker === picker) activePicker = null;
        picker.remove?.();
      };
      picker.addEventListener("change", () => {
        const files = Array.from(picker.files || []);
        cleanup();
        if (files.length > 0) void attachFiles(files);
      });
      picker.addEventListener("cancel", cleanup);
      activePicker = picker;
      document.body?.appendChild?.(picker);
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
      if (resolved) {
        if (resolved.kind === "selection" && !String(resolved.content || "").trim()) {
          onNotify?.("선택한 영역이 없습니다");
        } else {
          addMention(resolved);
        }
      }
      textarea?.focus?.();
    }

    function renderMenu() {
      if (!menuEl || !textarea) return;
      if (visibleOptions.length === 0) {
        closeMenu();
        return;
      }
      activeIdx = Math.max(0, Math.min(activeIdx, visibleOptions.length - 1));
      const menuId = menuEl.id || "copilot-mention-menu";
      const nodes = visibleOptions.map((opt, idx) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.id = `${menuId}-opt-${idx}`;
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
      if (menuEl.id) textarea.setAttribute("aria-controls", menuEl.id);
      if (nodes[activeIdx]?.id) textarea.setAttribute("aria-activedescendant", nodes[activeIdx].id);
      const box = (getAnchorBox ? getAnchorBox() : null) || textarea.getBoundingClientRect?.();
      if (box && popup?.placeMenu) {
        popup.placeMenu({ view, menu: menuEl, box, preferred: menuPreferred, align: "start", gap: 6 });
      }
    }

    function syncActiveOption() {
      if (!menuEl) return;
      const opts = Array.from(menuEl.querySelectorAll('[role="option"]'));
      opts.forEach((el, idx) => {
        const active = idx === activeIdx;
        el.setAttribute("aria-selected", active ? "true" : "false");
        if (active) {
          if (el.id) textarea?.setAttribute?.("aria-activedescendant", el.id);
          el.scrollIntoView?.({ block: "nearest" });
        }
      });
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
      textarea.addEventListener("keyup", (ev) => {
        if (menuEl && !menuEl.hidden && (ev.key === "ArrowLeft" || ev.key === "ArrowRight" || ev.key === "Home" || ev.key === "End")) {
          evaluateTrigger();
        }
      });
      if (!deps.skipKeydownBind) textarea.addEventListener("keydown", (ev) => { handleKeydown(ev); });
      document.addEventListener("mousedown", (ev) => {
        if (!menuEl || menuEl.hidden) return;
        if (!menuEl.contains(ev.target) && !textarea.contains(ev.target)) closeMenu();
      });
      fileInputEl?.addEventListener("change", () => {
        const files = Array.from(fileInputEl.files || []);
        if (files.length > 0) void attachFiles(files);
      });
    }

    return {
      bind,
      getMentions: () => attached
        .filter((m) => m.kind !== "image")
        .map(({ kind, label, content, untrusted }) => ({ kind, label, content, ...(untrusted ? { untrusted: true } : {}) })),
      getImages: () => attached
        .filter((m) => m.kind === "image")
        .map(({ label, mediaType, data }) => ({ label, mediaType, data })),
      addMention,
      removeMention,
      attachFile,
      attachFiles,
      openFilePicker,
      clear,
      closeMenu,
      isMenuOpen: () => Boolean(menuEl && !menuEl.hidden),
      handleKeydown,
      evaluateTrigger,
    };
  }

  host.__CONSORSOFFICE_COPILOT_MENTIONS__ = Object.freeze({
    MAX_MENTIONS,
    MAX_ATTACH_FILE_BYTES,
    MAX_ATTACH_OFFICE_FILE_BYTES,
    MAX_ATTACH_IMAGE_FILE_BYTES,
    MAX_MENTION_CONTENT_BYTES,
    ALLOWED_FILE_EXTS,
    ALLOWED_OFFICE_EXTS,
    ALLOWED_IMAGE_EXTS,
    findTriggerMatch,
    readTextFileBounded,
    extractOfficeAttachment,
    collectCandidates,
    isSupportedWorkspaceFile,
    indexWorkspaceFiles,
    searchWorkspace,
    createMentionController,
    topCoords,
    parseCellRef,
    parseRangeBounds,
  });
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
