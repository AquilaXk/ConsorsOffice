// ConsorsOffice 코파일럿 변경 미리 보기 패널(연산 대상 위치·종류 표지·이전/이후 토큰 diff)·문서 덧씌움·적용 전 지문 검사기 (PD-268).
// diff 본문에는 `copilot-diff.js`의 LCS 결과를 얹고, 편집 DOM을 오염시키지 않기 위해 `.doc-scroll-container` 위 오버레이에 그린다.
//
// 덧씌움은 편집 DOM 밖(`.doc-scroll-container`)에 그린다. 편집 DOM에 표시를 넣으면 저장·인쇄·찾기·되돌리기 기록이 그 표시를 문서 글로 읽는다.

(function (host) {
  "use strict";

  // 변경 목록은 페이지당 40건씩 표시해 41건 이상도 개별 검토·전환할 수 있게 한다.
  const PAGE_SIZE = 40;
  const MAX_ENTRIES = PAGE_SIZE;
  const MAX_PREVIEW_ENTRIES = 2000;
  const MAX_ENTRY_CHARS = 600;
  const ELEMENT_LABELS = Object.freeze({ textbox: "텍스트 상자", textBox: "텍스트 상자", shape: "도형", image: "그림", table: "표", chart: "차트" });

  function createCopilotPreview(deps) {
    const { document, win = host, docBlocksOf, slideDeckState, getActiveSlideIndex, sheetDataStore, getActiveSheetName, getSheetController, extOps, pdfOps } = deps;
    const { diffSegments } = host.__CONSORSOFFICE_COPILOT_DIFF__;
    const { clipCodePoints } = host.__CONSORSOFFICE_COPILOT_TEXT__;
    const docHtml = host.__CONSORSOFFICE_COPILOT_DOC_HTML__;
    const sheetOps = host.__CONSORSOFFICE_COPILOT_SHEET_OPS__;
    let overlays = [];
    let shadowPatch = null;
    let sweepController = null;
    let persistentOverlay = null;
    // 덧씌움이 원래 문단보다 길어질 때 뒤 문단을 미는 규칙들. 편집 DOM의 인라인 스타일이 아니라 따로 둔 스타일 시트에 넣는다.
    let pushRules = [];
    let pushSheet = null;

    function getSweepController() {
      if (!sweepController && host.__CONSORSOFFICE_COPILOT_SWEEP__?.createViewportSweep) {
        sweepController = host.__CONSORSOFFICE_COPILOT_SWEEP__.createViewportSweep({
          document,
          win,
          getSheetController,
        });
      }
      return sweepController;
    }

    function applyPushRules() {
      if (typeof win.CSSStyleSheet !== "function" || !("adoptedStyleSheets" in document)) return;
      if (!pushSheet) {
        pushSheet = new win.CSSStyleSheet();
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, pushSheet];
      }
      pushSheet.replaceSync(pushRules.join("\n"));
    }

    const clip = (text) => clipCodePoints(String(text ?? ""), MAX_ENTRY_CHARS);

    function blockText(item) {
      if (docHtml?.plainPreviewTextOfBlock) return docHtml.plainPreviewTextOfBlock(item);
      if (typeof item === "string") return item;
      if (!item || typeof item !== "object") return "";
      if (Array.isArray(item.items)) {
        return item.items.map((e) => (e && typeof e === "object" ? String(e.text ?? "") : String(e ?? ""))).join("\n");
      }
      return String(item.text ?? item.content ?? "");
    }

    function docItems(op) {
      if (Array.isArray(op.blocks)) return op.blocks;
      if (Array.isArray(op.paragraphs)) return op.paragraphs;
      return op.text !== undefined ? [String(op.text)] : [];
    }

    const editorBlocks = () => docBlocksOf(document.getElementById("doc-editor"));

    function change(kind, label, before, after, location, extra = {}) {
      const segments = kind === "replace" || kind === "insert"
        ? diffSegments(clip(before), clip(after))
        : (kind === "format" && String(after || "").trim() && String(after) !== String(before ?? ""))
          ? [{ kind: "equal", text: clip(after) }]
          : [];
      return { kind, label, segments, location, status: "pending", ...extra };
    }

    function docEntries(op, entries) {
      const blocks = editorBlocks();
      const kind = String(op.op || op.type || op.kind || "");
      if (kind === "doc.scrub_pii") {
        entries.push(change("mask", "개인정보 가리기", "", "", { module: "DOC", paragraphIndex: 0 }, { op }));
        return;
      }
      if (kind === "doc.replace_span") {
        const index = Number(op?.index);
        if (!Number.isInteger(index) || index < 0) return;
        const blockEl = index < blocks.length ? blocks[index] : null;
        const before = blockEl
          ? (docHtml?.plainActiveTextOfBlock
              ? docHtml.plainActiveTextOfBlock(blockEl)
              : blockText(docHtml ? docHtml.serializeBlockForContext(blockEl) : (blockEl.textContent || "")))
          : "";
        const search = String(op?.search ?? "");
        const replacePlain = blockText(String(op?.replace ?? ""));
        const at = search ? before.indexOf(search) : -1;
        const after = at >= 0 && before.indexOf(search, at + 1) < 0
          ? before.slice(0, at) + replacePlain + before.slice(at + search.length)
          : replacePlain;
        entries.push(change("replace", "문단 " + (index + 1), before, after, { module: "DOC", paragraphIndex: index }, { docIndex: index, op }));
        return;
      }
      if (kind === "doc.suggest_redline") {
        const index = Number(op?.paragraphIndex ?? op?.index);
        if (!Number.isInteger(index) || index < 0) return;
        const blockEl = index < blocks.length ? blocks[index] : null;
        const before = blockEl
          ? (docHtml?.plainActiveTextOfBlock
              ? docHtml.plainActiveTextOfBlock(blockEl)
              : blockText(docHtml ? docHtml.serializeBlockForContext(blockEl) : (blockEl.textContent || "")))
          : "";
        const targetSpan = String(op?.targetSpan ?? op?.target_span ?? "");
        const replacement = String(op?.replacement ?? "");
        const at = targetSpan ? before.indexOf(targetSpan) : -1;
        const after = at >= 0 && before.indexOf(targetSpan, at + 1) < 0
          ? before.slice(0, at) + replacement + before.slice(at + targetSpan.length)
          : replacement;
        const rationale = String(op?.rationaleComment ?? op?.rationale_comment ?? "").trim();
        const label = rationale ? `문단 ${index + 1} · 변경 제안` : `문단 ${index + 1}`;
        entries.push(change("replace", label, before, after, { module: "DOC", paragraphIndex: index }, { docIndex: index, redline: true, op }));
        return;
      }
      if (kind === "doc.add_comment") {
        const index = Number(op?.paragraphIndex ?? op?.index);
        if (!Number.isInteger(index) || index < 0) return;
        const targetSpan = String(op?.targetSpan ?? op?.target_span ?? "");
        const commentText = String(op?.text ?? "");
        entries.push(change("format", `문단 ${index + 1} 메모`, targetSpan, commentText, { module: "DOC", paragraphIndex: index }, { docIndex: index, op }));
        return;
      }
      if (kind === "doc.table_patch_rows") {
        const index = Number(op?.index);
        if (!Number.isInteger(index) || index < 0) return;
        const rows = Array.isArray(op?.rows) ? op.rows : [];
        const startRow = Math.max(0, Number(op?.startRow) || 0);
        const summary = rows.slice(0, 4).map((r) => (Array.isArray(r) ? r.join(" | ") : "")).join("\n");
        entries.push(change("replace", `표 행 패치 (${rows.length}행, 시작 ${startRow + 1}행)`, "", summary, { module: "DOC", paragraphIndex: index }, { docIndex: index, op }));
        return;
      }
      if (kind === "doc.replace_paragraphs" && Array.isArray(op.replacements)) {
        for (const rep of op.replacements) {
          const index = Number(rep?.index);
          if (!Number.isInteger(index) || index < 0) continue;
          const before = index < blocks.length ? blockText(docHtml ? docHtml.serializeBlockForContext(blocks[index]) : (blocks[index].textContent || "")) : "";
          entries.push(change(index < blocks.length ? "replace" : "insert", "문단 " + (index + 1), before, blockText(rep?.text), { module: "DOC", paragraphIndex: index }, { docIndex: index, op: { ...op, replacements: [rep] } }));
        }
        return;
      }
      const items = docItems(op);
      if (kind === "doc.replace_paragraphs") {
        const start = Number.isInteger(op.startIndex) ? Math.max(0, op.startIndex) : 0;
        const end = Number.isInteger(op.endIndex) ? Math.min(blocks.length - 1, op.endIndex) : blocks.length - 1;
        const before = blocks.slice(start, end + 1).map((b) => blockText(docHtml ? docHtml.serializeBlockForContext(b) : (b.textContent || ""))).join("\n");
        entries.push(change("replace", "문단 " + (start + 1) + (end > start ? "~" + (end + 1) : ""), before, items.map(blockText).join("\n"), { module: "DOC", paragraphIndex: start }, { docIndex: start, docEnd: end, op }));
        return;
      }
      entries.push(change("insert", "문서 끝에 추가", "", items.map(blockText).join("\n"), { module: "DOC", paragraphIndex: Math.max(0, blocks.length - 1) }, { docAppend: true, op }));
    }

    function slideEntries(op, entries) {
      const kind = String(op.op || op.type || op.kind || "");
      const bullets = Array.isArray(op.bullets) ? op.bullets.map((b) => String(b ?? "")).join("\n") : undefined;
      if (kind === "slide.add") {
        entries.push(change("insert", "슬라이드 추가", "", [op.title, bullets ?? op.body ?? op.lower].filter((x) => x).join("\n"), { module: "SLIDE", slideIndex: slideDeckState.length }, { op, slideOpKind: "add" }));
        return;
      }
      if (kind === "slide.add_element") {
        const element = op.element && typeof op.element === "object" ? op.element : op;
        const sIdx = Number.isInteger(op.slideIndex) ? op.slideIndex : Number.isInteger(op.index) ? op.index : 0;
        entries.push(change("format", "개체 추가" + (element.kind ? ` (${ELEMENT_LABELS[element.kind] || element.kind})` : ""), "", String(element.title || element.text || ""), { module: "SLIDE", slideIndex: sIdx }, { op, slideOpKind: "element" }));
        return;
      }
      const index = Number.isInteger(op.index) ? op.index : Number.isInteger(op.slideIndex) ? op.slideIndex : 0;
      const slide = slideDeckState[index] || {};
      const location = { module: "SLIDE", slideIndex: index };
      const bodyKey = Array.isArray(op.bullets) ? "bullets" : op.body !== undefined ? "body" : "lower";
      const fields = [
        ["제목", "title", op.title, slide.title, op.title !== undefined ? { kind: "slide.update", index, title: op.title } : null],
        ["본문", "body", bullets ?? op.body ?? op.lower, slide.lower, (bullets ?? op.body ?? op.lower) !== undefined ? { kind: "slide.update", index, [bodyKey]: op[bodyKey] } : null],
        ["노트", "notes", op.notes, slide.notes, op.notes !== undefined ? { kind: "slide.update", index, notes: op.notes } : null],
      ];
      for (const [name, slideField, next, prev, atomicOp] of fields) {
        if (next !== undefined) entries.push(change(prev ? "replace" : "insert", `슬라이드 ${index + 1} ${name}`, prev || "", next, location, { op: atomicOp, slideField }));
      }
      // 글이 아닌 변경(레이아웃, 전환, 개체 목록 교체)도 목록에 올려 수락 전에 무엇이 바뀌는지 보이게 한다.
      for (const [name, key, next] of [["레이아웃", "layout", op.layout], ["전환", "transition", op.transition], ["개체", "elements", Array.isArray(op.elements) ? op.elements : undefined]]) {
        if (next !== undefined) entries.push(change("format", `슬라이드 ${index + 1} ${name}`, "", "", location, { op: { kind: "slide.update", index, [key]: next }, slideField: key }));
      }
    }

    function sheetEntries(op, entries) {
      const kind = String(op.op || op.type || op.kind || "");
      const sheet = String(op.sheet || getActiveSheetName());
      const store = sheetDataStore[sheet] || {};
      if (kind === "sheet.write") {
        for (const cell of Array.isArray(op.cells) ? op.cells : []) {
          const coord = String(cell?.coord || "").toUpperCase();
          const prev = store[coord];
          const before = prev ? String(prev.formula || prev.value || "") : "";
          const after = String(cell?.raw ?? cell?.formula ?? cell?.value ?? "");
          entries.push(change(before ? "replace" : "insert", coord, before, after, { module: "SHEET", sheet, range: coord }, { op: { ...op, cells: [cell] }, sheetCoord: coord, sheetName: sheet }));
        }
        return;
      }
      if (kind === "sheet.chart") {
        entries.push(change("format", "차트 " + (op.title || op.dataRange || ""), "", "", { module: "SHEET", sheet, range: String(op.dataRange || "") }, { op, sheetRange: String(op.dataRange || ""), sheetName: sheet }));
        return;
      }
      const extEntry = sheetOps?.previewEntryForExtendedSheetOp?.(op, change, getActiveSheetName);
      if (extEntry) {
        extEntry.op = op;
        extEntry.sheetRange = String(op.range || op.sourceRange || op.coord || "");
        extEntry.sheetName = sheet;
        entries.push(extEntry);
        return;
      }
      entries.push(change("format", "서식 " + String(op.range || ""), "", "", { module: "SHEET", sheet, range: String(op.range || "") }, { op, sheetRange: String(op.range || ""), sheetName: sheet }));
    }

    /** 연산이 바꿀 곳의 목록. 40건 단위 페이지네이션으로 41..N건도 개별 검토할 수 있게 유지한다. */
    function buildChanges(mod, operations) {
      const entries = [];
      for (const op of Array.isArray(operations) ? operations : []) {
        if (!op || typeof op !== "object") continue;
        if (mod === "DOC") docEntries(op, entries);
        else if (mod === "HWP") {
          if (extOps?.getEmbedHwpHost?.()) extOps.hwpEntries(op, entries, change);
          else docEntries(op, entries);
        }
        else if (mod === "SLIDE") slideEntries(op, entries);
        else if (mod === "SHEET") sheetEntries(op, entries);
        else if (mod === "BASE") extOps?.baseEntries?.(op, entries, change);
        else if (mod === "BOARD") extOps?.boardEntries?.(op, entries, change);
        else if (mod === "PDF") pdfOps?.entries?.(op, entries, change);
        if (entries.length > MAX_PREVIEW_ENTRIES) break;
      }
      entries.forEach((entry, idx) => {
        entry.id = "item-" + idx;
        if (!entry.status) entry.status = "pending";
      });
      const shown = entries.slice(0, MAX_PREVIEW_ENTRIES);
      const omittedOps = entries.slice(MAX_PREVIEW_ENTRIES).map((e) => e.op).filter(Boolean);
      return {
        entries: shown,
        omitted: Math.max(0, entries.length - MAX_PREVIEW_ENTRIES),
        omittedOps,
        page: 0,
        pageSize: PAGE_SIZE,
      };
    }

    /** 연산이 건드리는 곳의 지금 내용. 미리보기를 본 뒤 그 곳이 바뀌었으면 적용하지 않는다. */
    function fingerprint(mod, operations) {
      const ops = Array.isArray(operations) ? operations : [];
      if (mod === "HWP" && extOps?.getEmbedHwpHost?.()) {
        return extOps.hwpFingerprint();
      }
      if (mod === "DOC" || mod === "HWP") {
        const blocks = editorBlocks();
        const touched = new Set();
        for (const op of ops) {
          const kind = String(op?.op || op?.type || op?.kind || "");
          if (kind === "doc.replace_span" && Number.isInteger(Number(op?.index))) {
            touched.add(Number(op.index));
          }
          if (
            (kind === "doc.suggest_redline" || kind === "doc.add_comment")
            && Number.isInteger(Number(op?.paragraphIndex ?? op?.index))
          ) {
            touched.add(Number(op?.paragraphIndex ?? op?.index));
          }
          for (const rep of Array.isArray(op?.replacements) ? op.replacements : []) touched.add(Number(rep?.index));
          if (kind === "doc.replace_paragraphs" && !Array.isArray(op.replacements)) {
            // 범위 교체(범위를 생략하면 문서 전체)는 범위 안 모든 문단이 바뀌지 않았어야 한다.
            const start = Number.isInteger(op.startIndex) ? Math.max(0, op.startIndex) : 0;
            const end = Number.isInteger(op.endIndex) ? Math.min(blocks.length - 1, op.endIndex) : blocks.length - 1;
            for (let i = start; i <= end; i += 1) touched.add(i);
          }
        }
        return JSON.stringify({
          n: blocks.length,
          t: [...touched].filter(Number.isInteger).sort((a, b) => a - b).map((i) => [
            i,
            blocks[i] ? (docHtml ? docHtml.serializeBlockForContext(blocks[i]) : (blocks[i].textContent ?? null)) : null,
          ]),
        });
      }
      if (mod === "SLIDE") {
        return JSON.stringify({ n: slideDeckState.length, t: ops.map((op) => { const s = slideDeckState[Number.isInteger(op?.index) ? op.index : op?.slideIndex ?? 0]; return s ? [s.title, s.lower, s.notes, s.layout, s.transition, s.elements] : null; }) });
      }
      if (mod === "SHEET") {
        if (sheetOps?.computeSheetFingerprint) {
          return sheetOps.computeSheetFingerprint(ops, { document, sheetDataStore, getActiveSheetName, getSheetController });
        }
        return JSON.stringify(ops.map((op) => {
          const store = sheetDataStore[String(op?.sheet || getActiveSheetName())] || {};
          return (Array.isArray(op?.cells) ? op.cells : []).map((c) => { const e = store[String(c?.coord || "").toUpperCase()]; return e ? [e.formula || "", e.value ?? ""] : null; });
        }));
      }
      if (mod === "BASE") return extOps?.baseFingerprint?.() || "";
      if (mod === "BOARD") return extOps?.boardFingerprint?.() || "";
      if (mod === "PDF") return pdfOps?.fingerprint?.() || "";
      return "";
    }

    function segmentNodes(segments) {
      return segments.map((segment) => {
        const el = document.createElement(segment.kind === "insert" ? "ins" : segment.kind === "delete" ? "del" : "span");
        if (segment.kind === "insert") el.className = "eo-copilot-ins";
        else if (segment.kind === "delete") el.className = "eo-copilot-del";
        el.textContent = segment.text;
        return el;
      });
    }

    const KIND_LABELS = Object.freeze({ replace: "변경", insert: "추가", format: "서식", mask: "가림" });
    const DIFF_PANE_SPECS = Object.freeze([
      { side: "before", title: "이전", tokenKind: "delete", onlyReplace: true },
      { side: "after", title: "이후", tokenKind: "insert", onlyReplace: false },
    ]);

    function makeNode(tag, className, text) {
      const el = document.createElement(tag);
      if (className) el.className = className;
      if (text !== undefined) el.textContent = text;
      return el;
    }

    const STATUS_LABELS = Object.freeze({ accepted: "수락됨", rejected: "거절됨" });

    function compactActionIcon(act) {
      const ns = "http://www.w3.org/2000/svg";
      const make = (tag) => (typeof document.createElementNS === "function" ? document.createElementNS(ns, tag) : document.createElement(tag));
      const svg = make("svg");
      svg.setAttribute("viewBox", "0 0 24 24");
      svg.setAttribute("aria-hidden", "true");
      svg.setAttribute("focusable", "false");
      const path = make("path");
      path.setAttribute("d", act === "accept" ? "M5 12.5 L10 17.5 L19 7" : "M7 7 L17 17 M17 7 L7 17");
      path.setAttribute("fill", "none");
      path.setAttribute("stroke", "currentColor");
      path.setAttribute("stroke-width", "2.4");
      path.setAttribute("stroke-linecap", "round");
      path.setAttribute("stroke-linejoin", "round");
      svg.appendChild(path);
      return svg;
    }

    function makeItemActions(entry, handlers, { compact = false } = {}) {
      if (!entry?.op || (!handlers?.onAcceptItem && !handlers?.onRejectItem)) return null;
      if ((entry.status || "pending") !== "pending") return null;
      const bar = makeNode("div", compact ? "eo-copilot-overlay-actions" : "eo-copilot-change-actions");
      const disabled = Boolean(handlers.isBusy?.());
      for (const [act, label] of [["accept", "수락"], ["reject", "거절"]]) {
        const fn = act === "accept" ? handlers.onAcceptItem : handlers.onRejectItem;
        if (!fn) continue;
        const btn = makeNode("button", "eo-copilot-item-btn eo-copilot-item-btn--" + act, compact ? undefined : label);
        if (compact) btn.appendChild(compactActionIcon(act));
        btn.type = "button";
        btn.disabled = disabled;
        btn.dataset.copilotItemAction = act;
        btn.dataset.entryId = String(entry.id || "");
        btn.title = label;
        btn.setAttribute("aria-label", `${entry.label} ${label}`);
        btn.addEventListener("click", (ev) => {
          ev.stopPropagation?.();
          fn(entry);
        });
        bar.appendChild(btn);
      }
      return bar;
    }

    function renderTemplateFieldsPreview(entry) {
      const wrap = makeNode("div", "eo-copilot-hwp-fields-preview");
      const table = document.createElement("table");
      table.className = "eo-copilot-hwp-fields-table";
      table.setAttribute("aria-label", "양식 필드 변경 미리보기");
      const thead = document.createElement("thead");
      const headTr = document.createElement("tr");
      for (const colTitle of ["필드명", "이전값", "이후값"]) {
        const th = document.createElement("th");
        th.setAttribute("scope", "col");
        th.textContent = colTitle;
        headTr.appendChild(th);
      }
      thead.appendChild(headTr);
      table.appendChild(thead);
      const tbody = document.createElement("tbody");
      for (const row of entry.templateFields) {
        const tr = document.createElement("tr");
        if (row.missing) tr.dataset.missing = "true";
        for (const val of [String(row.name ?? ""), String(row.before ?? ""), String(row.after ?? "")]) {
          const td = document.createElement("td");
          td.textContent = val;
          tr.appendChild(td);
        }
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      wrap.appendChild(table);
      if (Array.isArray(entry.missingFields) && entry.missingFields.length > 0) {
        const warnText = entry.missingWarning || `문서에 없는 필드 ${entry.missingFields.length}건: ${entry.missingFields.join(", ")}`;
        const warn = makeNode("div", "eo-copilot-hwp-fields-warn", warnText);
        warn.setAttribute("role", "status");
        wrap.appendChild(warn);
      }
      return wrap;
    }

    function createChangeCard(entry, onLocate, itemHandlers = null, showItemActions = false) {
      const status = entry.status || "pending";
      const card = makeNode("section", "eo-copilot-change");
      card.dataset.entryId = String(entry.id || "");
      card.dataset.status = status;
      const header = makeNode("div", "eo-copilot-change-head");
      const locateBtn = makeNode("button", "eo-copilot-change-label", entry.label);
      locateBtn.type = "button";
      locateBtn.addEventListener("click", () => onLocate?.(entry.location));
      header.appendChild(locateBtn);

      const meta = makeNode("div", "eo-copilot-change-meta");
      if (status !== "pending" && STATUS_LABELS[status]) {
        const statusEl = makeNode("span", "eo-copilot-change-status", STATUS_LABELS[status]);
        statusEl.dataset.status = status;
        meta.appendChild(statusEl);
      } else {
        meta.appendChild(makeNode("span", "eo-copilot-change-kind", KIND_LABELS[entry.kind] || ""));
        if (showItemActions) {
          const actions = makeItemActions(entry, itemHandlers);
          if (actions) meta.appendChild(actions);
        }
      }
      header.appendChild(meta);
      card.appendChild(header);

      if (status === "pending" && Array.isArray(entry.templateFields) && entry.templateFields.length > 0) {
        card.appendChild(renderTemplateFieldsPreview(entry));
      } else if (entry.segments.length > 0 && status === "pending") {
        for (const spec of DIFF_PANE_SPECS) {
          if (spec.onlyReplace && entry.kind !== "replace") continue;
          const pane = makeNode("div", "eo-copilot-change-side");
          pane.dataset.side = spec.side;
          pane.appendChild(makeNode("div", "eo-copilot-change-caption", spec.title));
          const body = makeNode("div", "eo-copilot-diff");
          for (const node of segmentNodes(entry.segments.filter((s) => s.kind === "equal" || s.kind === spec.tokenKind))) {
            body.appendChild(node);
          }
          pane.appendChild(body);
          card.appendChild(pane);
        }
      }
      return card;
    }

    function renderList(changes, onLocate, itemHandlers = null) {
      const list = makeNode("div", "eo-copilot-changes");
      const allEntries = Array.isArray(changes?.entries) ? changes.entries : [];
      const pageSize = Math.max(1, Number(changes?.pageSize) || PAGE_SIZE);
      const totalItems = allEntries.length + (changes?.omitted || 0);
      const showItemActions = Boolean(itemHandlers && totalItems >= 2);
      const totalPages = Math.max(1, Math.ceil(allEntries.length / pageSize));
      let currentPage = Math.max(0, Math.min(totalPages - 1, Math.floor(Number(changes?.page) || 0)));

      const pageWrap = makeNode("div", "eo-copilot-changes");
      list.appendChild(pageWrap);

      let prevBtn = null;
      let nextBtn = null;
      let pageStatus = null;

      const renderCurrentPage = () => {
        const start = currentPage * pageSize;
        const end = Math.min(allEntries.length, start + pageSize);
        const cards = [];
        for (let i = start; i < end; i += 1) {
          cards.push(createChangeCard(allEntries[i], onLocate, itemHandlers, showItemActions));
        }
        pageWrap.replaceChildren(...cards);
        if (changes && typeof changes === "object") changes.page = currentPage;
        if (prevBtn) prevBtn.disabled = currentPage <= 0;
        if (nextBtn) nextBtn.disabled = currentPage >= totalPages - 1;
        if (pageStatus) {
          pageStatus.textContent = `${start + 1}~${end} / ${allEntries.length}건`;
        }
      };

      if (allEntries.length > pageSize) {
        const nav = makeNode("div", "eo-copilot-change-pagination eo-copilot-change-meta");
        nav.setAttribute("role", "navigation");
        nav.setAttribute("aria-label", "변경 목록 페이지");

        prevBtn = makeNode("button", "eo-copilot-item-btn", `이전 ${pageSize}건`);
        prevBtn.type = "button";
        prevBtn.dataset.copilotPage = "prev";
        prevBtn.style?.setProperty?.("min-height", "var(--control-height-sm)");
        prevBtn.addEventListener("click", (ev) => {
          ev.stopPropagation?.();
          if (currentPage <= 0) return;
          currentPage -= 1;
          renderCurrentPage();
        });

        pageStatus = makeNode("span", "eo-copilot-change-more", "");

        nextBtn = makeNode("button", "eo-copilot-item-btn", `다음 ${pageSize}건`);
        nextBtn.type = "button";
        nextBtn.dataset.copilotPage = "next";
        nextBtn.style?.setProperty?.("min-height", "var(--control-height-sm)");
        nextBtn.addEventListener("click", (ev) => {
          ev.stopPropagation?.();
          if (currentPage >= totalPages - 1) return;
          currentPage += 1;
          renderCurrentPage();
        });

        nav.appendChild(prevBtn);
        nav.appendChild(pageStatus);
        nav.appendChild(nextBtn);
        list.appendChild(nav);
      }

      renderCurrentPage();

      if (changes?.omitted > 0) {
        list.appendChild(makeNode("div", "eo-copilot-change-more", `외 ${changes.omitted}건`));
      }
      return list;
    }

    const toPlain = (r) => ({ left: r.left, top: r.top, width: r.width, height: r.height });
    const screenRectOf = (el) => {
      const zoomApi = host.__CONSORSOFFICE_ZOOM__;
      const raw = typeof zoomApi?.screenRect === "function" ? zoomApi.screenRect(el) : el.getBoundingClientRect();
      return toPlain(raw);
    };
    const visualScaleOf = (el) => {
      const zoomApi = host.__CONSORSOFFICE_ZOOM__;
      if (typeof zoomApi?.visualScale === "function") {
        const k = Number(zoomApi.visualScale(el));
        if (Number.isFinite(k) && k > 0) return k;
      }
      if (typeof zoomApi?.scale === "function") {
        const k = Number(zoomApi.scale());
        if (Number.isFinite(k) && k > 0) return k;
      }
      return 1;
    };
    const toLayoutIn = (screenPx, scaleFactor) => {
      const zoomApi = host.__CONSORSOFFICE_ZOOM__;
      if (Number.isFinite(scaleFactor) && scaleFactor > 0 && scaleFactor !== 1) return screenPx / scaleFactor;
      if (scaleFactor === 1) return screenPx;
      return typeof zoomApi?.toLayout === "function" ? zoomApi.toLayout(screenPx) : screenPx;
    };
    const pendingOnly = (changes) => (Array.isArray(changes?.entries) ? changes.entries.filter((e) => (e.status || "pending") === "pending") : []);

    function attachOverlay(container, el) {
      container.appendChild(el);
      overlays.push(el);
      return el;
    }

    function renderStageCardOverlay(container, entries, handlers, extraClass = "", forceShowPerItem = null) {
      if (!container || entries.length === 0) return;
      const stack = makeNode("div", ("eo-copilot-stage-diff eo-copilot-transient " + extraClass).trim());
      stack.setAttribute("role", "region");
      stack.setAttribute("aria-label", "코파일럿 변경 미리보기");
      const showPerItem = forceShowPerItem !== null ? Boolean(handlers && forceShowPerItem) : Boolean(handlers && entries.length >= 2);
      for (const entry of entries.slice(0, 6)) {
        const item = makeNode("div", "eo-copilot-stage-diff-item");
        const head = makeNode("div", "eo-copilot-stage-diff-head");
        head.appendChild(makeNode("span", "eo-copilot-stage-diff-title", entry.label));
        const actions = showPerItem ? makeItemActions(entry, handlers, { compact: true }) : null;
        if (actions) head.appendChild(actions);
        else head.appendChild(makeNode("span", "eo-copilot-change-kind", KIND_LABELS[entry.kind] || ""));
        item.appendChild(head);
        if (entry.segments.length > 0) {
          const body = makeNode("div", "eo-copilot-stage-diff-body");
          for (const node of segmentNodes(entry.segments)) body.appendChild(node);
          item.appendChild(body);
        }
        stack.appendChild(item);
      }
      if (entries.length > 6) {
        stack.appendChild(makeNode("div", "eo-copilot-change-more", `외 ${entries.length - 6}건`));
      }
      attachOverlay(container, stack);
    }

    /**
     * 문서 위에 바뀔 문단의 삭제·삽입 표시를 그린다. 편집 DOM은 건드리지 않는다.
     * 레이아웃 스래싱을 막기 위해 읽기(getBoundingClientRect/getComputedStyle) → DOM 생성·부착 →
     * 사후 높이 측정 → 단일 `adoptedStyleSheets` 갱신 순으로 분리한다.
     */
    function showDocOverlays(changes, handlers = null) {
      clear();
      const editor = document.getElementById("doc-editor");
      const container = editor?.parentElement;
      if (!editor || !container) return;
      const pending = pendingOnly(changes);
      if (pending.length === 0) return;
      const blocks = docBlocksOf(editor);
      const zoomK = visualScaleOf(container);
      const hostRect = screenRectOf(container);
      const scrollTop = Number(container.scrollTop) || 0;
      const scrollLeft = Number(container.scrollLeft) || 0;
      const showPerItem = Boolean(handlers && pending.length >= 1);
      const STYLE_PROPS = ["font-family", "font-weight", "text-align", "letter-spacing", "padding-top", "padding-bottom", "padding-left", "padding-right"];

      // Phase 1: Pure DOM/style read pass (zero DOM or stylesheet writes).
      const planned = [];
      for (const entry of pending) {
        if (entry.docIndex === undefined && !entry.docAppend) continue;
        const target = entry.docAppend ? blocks.at(-1) : blocks[entry.docIndex];
        if (!target) continue;
        const rect = screenRectOf(target);
        const last = entry.docEnd === undefined ? target : blocks[entry.docEnd] || target;
        const lastRect = last === target ? rect : screenRectOf(last);
        const layoutWidth = toLayoutIn(rect.width, zoomK);
        const layoutHeight = entry.docAppend ? 0 : toLayoutIn(lastRect.top + lastRect.height - rect.top, zoomK);
        const scale = target.offsetWidth ? layoutWidth / target.offsetWidth : 1;
        const style = win.getComputedStyle?.(target);
        const copiedProps = [];
        let fontSizePx = null;
        let lineHeightCss = null;
        if (style) {
          for (const prop of STYLE_PROPS) {
            const value = style.getPropertyValue?.(prop);
            if (value) copiedProps.push([prop, value]);
          }
          const size = Number.parseFloat(style.fontSize);
          if (Number.isFinite(size)) fontSizePx = `${size * scale}px`;
          const line = Number.parseFloat(style.lineHeight);
          lineHeightCss = Number.isFinite(line) ? `${line * scale}px` : "1.5";
        }
        const lastMarginBottom = entry.docAppend ? 0 : (Number.parseFloat(win.getComputedStyle?.(last)?.marginBottom) || 0);
        let directLast = last;
        while (directLast && directLast.parentNode !== editor) directLast = directLast.parentNode;
        const nth = entry.docAppend ? 0 : (Array.prototype.indexOf.call(editor.children, directLast) + 1);
        const topDeltaLayout = toLayoutIn((entry.docAppend ? lastRect.top + lastRect.height : rect.top) - hostRect.top, zoomK);
        planned.push({
          entry,
          layoutWidth,
          copiedProps,
          fontSizePx,
          lineHeightCss,
          lastMarginBottom,
          nth,
          height: layoutHeight,
          baseTopInHost: (entry.docAppend ? topDeltaLayout + 8 : topDeltaLayout) + scrollTop,
          leftInHost: toLayoutIn(rect.left - hostRect.left, zoomK) + scrollLeft,
        });
      }
      if (planned.length === 0) return;

      // Phase 2: Pure DOM write pass (batch construct & mount all overlay boxes with zero layout reads).
      const fragment = typeof document.createDocumentFragment === "function" ? document.createDocumentFragment() : null;
      const mounted = [];
      for (let i = 0; i < planned.length; i += 1) {
        const plan = planned[i];
        const { entry } = plan;
        const box = document.createElement("div");
        box.className = "eo-copilot-diff-block eo-copilot-transient";
        box.dataset.entryId = String(entry.id || "");
        if (!showPerItem) box.setAttribute("aria-hidden", "true");
        box.style.setProperty("left", `${plan.leftInHost}px`);
        box.style.setProperty("top", `${plan.baseTopInHost}px`);
        box.style.setProperty("width", `${plan.layoutWidth}px`);
        box.style.setProperty("min-height", `${plan.height}px`);
        for (const [prop, value] of plan.copiedProps) box.style.setProperty(prop, value);
        if (plan.fontSizePx) box.style.setProperty("font-size", plan.fontSizePx);
        if (plan.lineHeightCss) box.style.setProperty("line-height", plan.lineHeightCss);
        const actions = showPerItem ? makeItemActions(entry, handlers, { compact: true }) : null;
        if (actions) box.appendChild(actions);
        for (const node of segmentNodes(entry.segments)) box.appendChild(node);
        overlays.push(box);
        if (fragment) fragment.appendChild(box);
        else container.appendChild(box);
        mounted.push({ plan, box });
      }
      if (fragment) container.appendChild(fragment);

      // Phase 3: Single post-mount read pass, then single batched style/adoptedStyleSheets write.
      const measuredHeights = mounted.map(({ box }) => Number(box.offsetHeight) || 0);
      let maxOverlayBottomInHost = -Infinity;
      const topAdjustments = [];
      for (let i = 0; i < mounted.length; i += 1) {
        const { plan, box } = mounted[i];
        const measuredH = measuredHeights[i];
        const topInHost = plan.entry.docAppend && Number.isFinite(maxOverlayBottomInHost)
          ? Math.max(plan.baseTopInHost, maxOverlayBottomInHost + 10)
          : plan.baseTopInHost;
        if (topInHost !== plan.baseTopInHost) {
          topAdjustments.push([box, `${topInHost}px`]);
        }
        const boxHeight = Math.max(plan.height, measuredH);
        maxOverlayBottomInHost = Math.max(maxOverlayBottomInHost, topInHost + boxHeight);
        const extra = plan.entry.docAppend ? 0 : measuredH - plan.height;
        if (Number.isFinite(extra) && extra > 1 && plan.nth > 0) {
          pushRules.push(`#doc-editor > :nth-child(${plan.nth}) { margin-bottom: ${plan.lastMarginBottom + extra}px !important; }`);
        }
      }
      for (const [box, topCss] of topAdjustments) {
        box.style.setProperty("top", topCss);
      }
      if (pushRules.length > 0) {
        applyPushRules();
      }
    }

    function showSheetOverlays(changes, handlers = null) {
      clear();
      const pane = document.getElementById("pane-sheet");
      const wrap = pane?.querySelector?.(".sheet-grid-wrap") || document.getElementById("sheet-grid")?.parentElement || pane;
      if (!pane || !wrap) return;
      const pending = pendingOnly(changes);
      if (pending.length === 0) return;
      const activeSheet = getActiveSheetName();
      const zoomK = visualScaleOf(wrap);
      const hostRect = screenRectOf(wrap);
      const scrollTop = Number(wrap.scrollTop) || 0;
      const scrollLeft = Number(wrap.scrollLeft) || 0;
      const showPerItem = Boolean(handlers && pending.length >= 2);
      const unmatched = [];

      for (const entry of pending) {
        if (entry.sheetName && entry.sheetName !== activeSheet) {
          unmatched.push(entry);
          continue;
        }
        if (entry.sheetCoord) {
          const cell = pane.querySelector?.(`td[data-cell="${entry.sheetCoord}"]`);
          if (!cell) {
            unmatched.push(entry);
            continue;
          }
          const r = screenRectOf(cell);
          if (r.width <= 0 || r.height <= 0) {
            unmatched.push(entry);
            continue;
          }
          const box = makeNode("div", "eo-copilot-cell-diff eo-copilot-transient");
          box.dataset.entryId = String(entry.id || "");
          box.dataset.cell = entry.sheetCoord;
          box.title = entry.segments.map((s) => s.text).join("");
          box.style.setProperty("left", `${toLayoutIn(r.left - hostRect.left, zoomK) + scrollLeft}px`);
          box.style.setProperty("top", `${toLayoutIn(r.top - hostRect.top, zoomK) + scrollTop}px`);
          box.style.setProperty("width", `${toLayoutIn(r.width, zoomK)}px`);
          box.style.setProperty("height", `${toLayoutIn(r.height, zoomK)}px`);
          for (const node of segmentNodes(entry.segments)) box.appendChild(node);
          attachOverlay(wrap, box);
          continue;
        }
        const rawRange = String(entry.sheetRange || entry.location?.range || "").trim().toUpperCase();
        const parts = rawRange ? rawRange.split(":") : [];
        const firstCell = parts[0] ? pane.querySelector?.(`td[data-cell="${parts[0]}"]`) : null;
        const lastCell = (parts[1] || parts[0]) ? pane.querySelector?.(`td[data-cell="${parts[1] || parts[0]}"]`) : null;
        if (firstCell && lastCell) {
          const r1 = screenRectOf(firstCell);
          const r2 = screenRectOf(lastCell);
          const left = Math.min(r1.left, r2.left);
          const top = Math.min(r1.top, r2.top);
          const right = Math.max(r1.left + r1.width, r2.left + r2.width);
          const bottom = Math.max(r1.top + r1.height, r2.top + r2.height);
          if (right > left && bottom > top) {
            const rangeTopInHost = toLayoutIn(top - hostRect.top, zoomK) + scrollTop;
            const box = makeNode("div", "eo-copilot-range-diff eo-copilot-transient");
            box.dataset.entryId = String(entry.id || "");
            box.style.setProperty("left", `${toLayoutIn(left - hostRect.left, zoomK) + scrollLeft}px`);
            box.style.setProperty("top", `${rangeTopInHost}px`);
            box.style.setProperty("width", `${toLayoutIn(right - left, zoomK)}px`);
            box.style.setProperty("height", `${toLayoutIn(bottom - top, zoomK)}px`);
            const badge = makeNode("div", rangeTopInHost < 24 ? "eo-copilot-range-diff-badge eo-copilot-range-diff-badge--inside" : "eo-copilot-range-diff-badge");
            badge.appendChild(makeNode("span", undefined, entry.label));
            const actions = showPerItem ? makeItemActions(entry, handlers, { compact: true }) : null;
            if (actions) badge.appendChild(actions);
            box.appendChild(badge);
            attachOverlay(wrap, box);
            continue;
          }
        }
        unmatched.push(entry);
      }
      if (unmatched.length > 0 && overlays.length === 0) {
        renderStageCardOverlay(pane, unmatched, handlers);
      }
    }

    function showSlideOverlays(changes, handlers = null) {
      clear();
      const stage = document.querySelector?.("#pane-slide .slide-stage") || document.getElementById("slide-canvas")?.parentElement || document.getElementById("pane-slide");
      if (!stage) return;
      const pending = pendingOnly(changes);
      if (pending.length === 0) return;
      const zoomK = visualScaleOf(stage);
      const hostRect = screenRectOf(stage);
      const scrollTop = Number(stage.scrollTop) || 0;
      const scrollLeft = Number(stage.scrollLeft) || 0;
      const showPerItem = Boolean(handlers && pending.length >= 2);
      const activeSlideIdx = typeof getActiveSlideIndex === "function" ? getActiveSlideIndex() : 0;
      const stageEntries = [];

      for (const entry of pending) {
        const onActiveSlide = entry.location?.slideIndex === undefined || entry.location.slideIndex === activeSlideIdx;
        const zoneId = onActiveSlide ? (entry.slideField === "title" ? "slide-title-zone" : entry.slideField === "body" ? "slide-lower-zone" : null) : null;
        const zone = zoneId ? document.getElementById(zoneId) : null;
        const r = zone ? screenRectOf(zone) : null;
        if (zone && r && r.width > 0 && r.height > 0 && entry.segments.length > 0) {
          const box = makeNode("div", "eo-copilot-diff-block eo-copilot-slide-diff eo-copilot-transient");
          box.dataset.entryId = String(entry.id || "");
          box.style.setProperty("left", `${toLayoutIn(r.left - hostRect.left, zoomK) + scrollLeft}px`);
          box.style.setProperty("top", `${toLayoutIn(r.top - hostRect.top, zoomK) + scrollTop}px`);
          box.style.setProperty("width", `${toLayoutIn(r.width, zoomK)}px`);
          box.style.setProperty("min-height", `${toLayoutIn(r.height, zoomK)}px`);
          const actions = showPerItem ? makeItemActions(entry, handlers, { compact: true }) : null;
          if (actions) box.appendChild(actions);
          for (const node of segmentNodes(entry.segments)) box.appendChild(node);
          attachOverlay(stage, box);
        } else {
          stageEntries.push(entry);
        }
      }
      if (stageEntries.length > 0) renderStageCardOverlay(stage, stageEntries, handlers, "eo-copilot-slide-stage-diff", showPerItem);
    }

    function showHwpOverlays(changes, handlers = null) {
      if (!extOps?.getEmbedHwpHost?.()) {
        showDocOverlays(changes, handlers);
        return;
      }
      clear();
      const pane = document.getElementById("pane-hwp") || extOps.getHwpFrame?.()?.parentElement;
      if (!pane) return;
      const pending = pendingOnly(changes);
      if (pending.length === 0) return;
      renderStageCardOverlay(pane, pending, handlers, "eo-copilot-hwp-diff");
    }

    function showBaseOverlays(changes, handlers = null) {
      clear();
      const hostEl = document.getElementById("base-viewport") || document.getElementById("pane-base");
      if (!hostEl) return;
      const pending = pendingOnly(changes);
      if (pending.length === 0) return;
      renderStageCardOverlay(hostEl, pending, handlers, "eo-copilot-base-diff");
    }

    function showBoardOverlays(changes, handlers = null) {
      clear();
      const viewport = document.getElementById("board-viewport") || document.getElementById("pane-board");
      if (!viewport) return;
      const pending = pendingOnly(changes);
      if (pending.length === 0) return;
      renderStageCardOverlay(viewport, pending, handlers, "eo-copilot-board-diff");
    }

    function showOverlays(mod, changes, handlers = null) {
      if (mod === "DOC") return showDocOverlays(changes, handlers);
      if (mod === "HWP") return showHwpOverlays(changes, handlers);
      if (mod === "SHEET") return showSheetOverlays(changes, handlers);
      if (mod === "SLIDE") return showSlideOverlays(changes, handlers);
      if (mod === "BASE") return showBaseOverlays(changes, handlers);
      if (mod === "BOARD") return showBoardOverlays(changes, handlers);
      clear();
    }

    function setBusy(busy) {
      const disabled = Boolean(busy);
      for (const box of overlays) {
        box.classList.toggle("eo-copilot-preview-busy", disabled);
        if (typeof box.querySelectorAll !== "function") continue;
        for (const btn of box.querySelectorAll("button[data-copilot-item-action]")) {
          btn.disabled = disabled;
        }
      }
    }

    function deriveFormulaSummary(operations, fallbackSummary = "") {
      if (fallbackSummary) return String(fallbackSummary);
      const NORMALIZER_LABELS = {
        trim_whitespace: "공백 정리",
        collapse_spaces: "중복 공백 정리",
        date_iso: "날짜 정규화",
        number_clean: "숫자 정규화",
        uppercase: "대문자 변환",
        lowercase: "소문자 변환",
        phone_kr: "전화번호 정규화",
      };
      for (const op of Array.isArray(operations) ? operations : []) {
        const kind = String(op?.op || op?.type || op?.kind || "").trim();
        if (kind === "sheet.apply_range_formula" && op.formula) return String(op.formula);
        if (kind === "sheet.normalize_column") return NORMALIZER_LABELS[op.normalizer] || "열 정규화";
        if (kind === "sheet.merge_by_schema") return `시트 병합 (${String(op.targetSheet || "")})`;
        if (kind === "doc.table_patch_rows") return `표 행 패치 (${Array.isArray(op.rows) ? op.rows.length : 0}행)`;
        if (kind === "sheet.write" && Array.isArray(op.cells)) {
          const firstFormula = op.cells.find((c) => String(c?.raw ?? c?.formula ?? "").startsWith("="));
          if (firstFormula) return String(firstFormula.raw ?? firstFormula.formula);
        }
      }
      return "";
    }

    /**
     * 비파괴 Shadow Patch 버퍼를 스테이징한다 (`MAX_ENTRIES = 40` 카드 목록과 완전 분리).
     * 50,000+셀 변경 시에도 전수 DOM을 만들지 않고 가시 행 범위(`[r0..r1]`)만 투영한다.
     */
    function stageShadowPatch(spec = {}) {
      const refsApi = host.__CONSORSOFFICE_SHEET_REFS__;
      const parseRef = refsApi?.parseRef;
      const refOf = refsApi?.refOf;
      const parseBox = sheetOps?.parseRangeBox1;
      const activeSheet = String(spec.sheet || getActiveSheetName?.() || "");
      const warningCells = Array.isArray(spec.warningCells) ? spec.warningCells : [];
      const warningSet = new Set();
      for (const w of warningCells) {
        const coord = String(w?.cell || w?.coord || w || "").trim().toUpperCase();
        if (coord) warningSet.add(coord);
      }
      const deletedRowsSet = new Set();
      const deletedSummary = spec.deletedSummary && typeof spec.deletedSummary === "object"
        ? {
          count: Math.max(0, Number(spec.deletedSummary.count) || 0),
          rows: Array.isArray(spec.deletedSummary.rows) ? spec.deletedSummary.rows.slice(0, 256) : [],
          label: String(spec.deletedSummary.label || ""),
        }
        : null;
      if (deletedSummary) {
        for (const r of deletedSummary.rows) {
          if (Number.isInteger(r) && r >= 1) deletedRowsSet.add(r);
        }
      }

      // Row-bucketed sparse cell index + virtual range boxes for O(visible) lookup on 50k+ rows.
      const rowIndex = new Map();
      const virtualRanges = [];
      let inferredTotal = 0;

      const addCell = (row, col, coord, tone, meta) => {
        let bucket = rowIndex.get(row);
        if (!bucket) {
          bucket = [];
          rowIndex.set(row, bucket);
        }
        bucket.push({ row, col, coord, tone, ...meta });
      };

      const rawEntries = Array.isArray(spec.entries) ? spec.entries : [];
      for (let i = 0; i < rawEntries.length; i += 1) {
        const item = rawEntries[i];
        if (!item) continue;
        if (Number.isInteger(item.row) && Number.isInteger(item.col)) {
          const coord = String(item.coord || item.cell || (refOf ? refOf(item.row, item.col) : "")).toUpperCase();
          const tone = item.tone || (warningSet.has(coord) ? "warning" : deletedRowsSet.has(item.row) ? "deleted" : "planned");
          addCell(item.row, item.col, coord, tone, { before: item.before, after: item.after, raw: item.raw });
          inferredTotal += 1;
          continue;
        }
        const coord = String(item.coord || item.cell || item.sheetCoord || "").trim().toUpperCase();
        if (coord && parseRef) {
          const p = parseRef(coord);
          if (p) {
            const tone = item.tone || (warningSet.has(coord) ? "warning" : deletedRowsSet.has(p.row) ? "deleted" : "planned");
            addCell(p.row, p.col, coord, tone, { before: item.before, after: item.after, raw: item.raw });
            inferredTotal += 1;
          }
        }
      }

      const ops = Array.isArray(spec.operations) ? spec.operations : [];
      if (rawEntries.length === 0 && ops.length > 0) {
        for (const op of ops) {
          if (!op || typeof op !== "object") continue;
          const kind = String(op.op || op.type || op.kind || "").trim();
          const opSheet = String(op.sheet || activeSheet);
          if (opSheet && activeSheet && opSheet !== activeSheet && kind !== "sheet.merge_by_schema") continue;
          if (kind === "sheet.write" && Array.isArray(op.cells) && parseRef) {
            for (const c of op.cells) {
              const coord = String(c?.coord || "").trim().toUpperCase();
              const p = parseRef(coord);
              if (!p) continue;
              const tone = warningSet.has(coord) ? "warning" : deletedRowsSet.has(p.row) ? "deleted" : "planned";
              addCell(p.row, p.col, coord, tone, { raw: String(c?.raw ?? c?.formula ?? c?.value ?? "") });
              inferredTotal += 1;
            }
          } else if ((kind === "sheet.apply_range_formula" || kind === "sheet.normalize_column" || kind === "sheet.format") && op.range && parseBox) {
            const box = parseBox(op.range);
            if (box) {
              virtualRanges.push({ ...box, tone: "planned" });
              inferredTotal += (box.r2 - box.r1 + 1) * (box.c2 - box.c1 + 1);
            }
          } else if (kind === "sheet.structure" && op.action === "delete_rows") {
            const at = Math.max(1, Number(op.at ?? op.index) || 1);
            const count = Math.max(1, Math.min(64, Number(op.count) || 1));
            virtualRanges.push({ r1: at, r2: at + count - 1, c1: 1, c2: 16, tone: "deleted" });
            for (let r = at; r < at + count; r += 1) deletedRowsSet.add(r);
            inferredTotal += count;
          }
        }
      }

      if (spec.affectedBounds && virtualRanges.length === 0 && rowIndex.size === 0) {
        const b = spec.affectedBounds;
        let box = null;
        if (typeof b.range === "string" && b.range.trim() && parseBox) {
          box = parseBox(b.range);
        }
        if (!box && Number.isInteger(b.r1) && Number.isInteger(b.c1)) {
          box = {
            r1: b.r1,
            c1: b.c1,
            r2: Math.max(b.r1, Number.isInteger(b.r2) ? b.r2 : b.r1),
            c2: Math.max(b.c1, Number.isInteger(b.c2) ? b.c2 : b.c1),
          };
        } else if (!box && Number.isInteger(b.row0) && Number.isInteger(b.col0)) {
          const r1 = b.row0 + 1;
          const c1 = b.col0 + 1;
          const r2 = (Number.isInteger(b.row1) ? b.row1 : b.row0) + 1;
          const c2 = (Number.isInteger(b.col1) ? b.col1 : b.col0) + 1;
          box = {
            r1: Math.min(r1, r2),
            c1: Math.min(c1, c2),
            r2: Math.max(r1, r2),
            c2: Math.max(c1, c2),
          };
        }
        if (box) {
          virtualRanges.push({ ...box, tone: "planned" });
        }
      }

      const totalChanged = Number.isFinite(Number(spec.totalChanged)) && Number(spec.totalChanged) >= 0
        ? Math.floor(Number(spec.totalChanged))
        : inferredTotal;

      function getVisibleCells(r0, r1, c0, c1, frozenRows = 0, frozenCols = 0) {
        const out = [];
        const seen = new Set();
        const pushVisible = (row, col, coord, tone) => {
          const key = row * 32768 + col;
          if (seen.has(key)) return;
          seen.add(key);
          out.push({ row, col, coord, tone });
        };
        const rowSpans = [];
        if (frozenRows > 0) rowSpans.push([1, Math.min(frozenRows, r0 - 1)]);
        rowSpans.push([r0, r1]);

        for (const [startR, endR] of rowSpans) {
          if (endR < startR) continue;
          // 1. Sparse indexed cells in visible rows only (O(visible rows)).
          for (let r = startR; r <= endR; r += 1) {
            const bucket = rowIndex.get(r);
            if (!bucket) continue;
            for (let i = 0; i < bucket.length; i += 1) {
              const cell = bucket[i];
              const colVis = (cell.col >= c0 && cell.col <= c1) || (frozenCols > 0 && cell.col <= frozenCols);
              if (colVis) pushVisible(cell.row, cell.col, cell.coord, cell.tone);
            }
          }
          // 2. Virtual range projection strictly clamped to visible viewport bounds (O(visible cells), never 50k!).
          for (let vIdx = 0; vIdx < virtualRanges.length; vIdx += 1) {
            const box = virtualRanges[vIdx];
            const vr0 = Math.max(startR, box.r1);
            const vr1 = Math.min(endR, box.r2);
            if (vr1 < vr0) continue;
            const vc0 = Math.max(c0, box.c1);
            const vc1 = Math.min(c1, box.c2);
            if (vc1 >= vc0) {
              for (let r = vr0; r <= vr1; r += 1) {
                for (let c = vc0; c <= vc1; c += 1) {
                  const coord = refOf ? refOf(r, c) : "";
                  const tone = warningSet.has(coord) ? "warning" : deletedRowsSet.has(r) ? "deleted" : box.tone;
                  pushVisible(r, c, coord, tone);
                }
              }
            }
            if (frozenCols > 0 && box.c1 <= frozenCols) {
              const fc1 = Math.min(frozenCols, box.c2);
              for (let r = vr0; r <= vr1; r += 1) {
                for (let c = Math.max(1, box.c1); c <= fc1; c += 1) {
                  const coord = refOf ? refOf(r, c) : "";
                  const tone = warningSet.has(coord) ? "warning" : deletedRowsSet.has(r) ? "deleted" : box.tone;
                  pushVisible(r, c, coord, tone);
                }
              }
            }
          }
        }
        return out;
      }

      function bindPersistentShadowOverlay(patch, overlayOpt = null) {
        const overlay = overlayOpt || getSheetController?.()?.getCanvasOverlay?.();
        const sweep = getSweepController();
        if (!patch || !overlay || typeof overlay.setPersistentDraw !== "function" || !sweep) return false;
        if (persistentOverlay && persistentOverlay !== overlay) {
          persistentOverlay.setPersistentDraw?.(null);
        }
        persistentOverlay = overlay;
        overlay.setPersistentDraw((ctx, metrics, api) => {
          if (shadowPatch !== patch) return;
          if (patch.sheet && typeof getActiveSheetName === "function" && patch.sheet !== getActiveSheetName()) return;
          sweep.drawStaticSheetShadow(patch, { overlay: api || overlay, ctx, metrics });
        });
        return true;
      }

      shadowPatch = {
        runId: String(spec.runId || ""),
        aiBaseRev: Number.isFinite(Number(spec.aiBaseRev)) ? Number(spec.aiBaseRev) : 0,
        module: String(spec.module || "SHEET"),
        sheet: activeSheet,
        entries: rawEntries,
        rowIndex,
        virtualRanges,
        warningCells,
        warningSet,
        deletedSummary,
        totalChanged,
        formulaSummary: deriveFormulaSummary(ops, spec.formulaSummary),
        affectedBounds: spec.affectedBounds || virtualRanges[0] || null,
        operations: ops,
        getVisibleCells,
      };
      if (shadowPatch.module === "SHEET" && spec.registerPersistent !== false) {
        bindPersistentShadowOverlay(shadowPatch, spec.overlay || null);
      }
      return shadowPatch;
    }

    function clearPersistentShadowOverlay() {
      if (!persistentOverlay) return;
      const overlay = persistentOverlay;
      persistentOverlay = null;
      overlay.setPersistentDraw?.(null);
    }

    function showSheetShadowOverlay(patch = shadowPatch, options = {}) {
      if (!patch) return Promise.resolve({ completed: true, skippedAnimation: true, frames: 0 });
      const overlay = options.overlay || getSheetController?.()?.getCanvasOverlay?.();
      const sweep = getSweepController();
      if (overlay && sweep) {
        const registerPersistent = () => {
          if (typeof overlay.setPersistentDraw !== "function" || shadowPatch !== patch) return;
          bindPersistentShadowOverlay(patch, overlay);
        };
        if (options.animate === false) {
          if (typeof overlay.setPersistentDraw === "function") registerPersistent();
          else sweep.drawStaticSheetShadow(patch, { overlay });
          return Promise.resolve({ completed: true, skippedAnimation: true, frames: 1, totalChanged: patch.totalChanged });
        }
        return sweep.runSheetSweep(patch, { ...options, overlay }).then((res) => {
          if (res?.completed) registerPersistent();
          return res;
        });
      }
      // Canvas overlay unavailable fallback: render bounded visible DOM semantic diff boxes (<= MAX_ENTRIES).
      const pane = document.getElementById("pane-sheet");
      const wrap = pane?.querySelector?.(".sheet-grid-wrap") || document.getElementById("sheet-grid")?.parentElement || pane;
      if (!pane || !wrap) return Promise.resolve({ completed: true, skippedAnimation: true, frames: 0 });
      const hostRect = toPlain(wrap.getBoundingClientRect());
      const scrollTop = Number(wrap.scrollTop) || 0;
      const scrollLeft = Number(wrap.scrollLeft) || 0;
      const visible = patch.getVisibleCells(1, 60, 1, 26, 0, 0).slice(0, MAX_ENTRIES);
      for (const cell of visible) {
        if (!cell.coord) continue;
        const td = pane.querySelector?.(`td[data-cell="${cell.coord}"]`);
        if (!td) continue;
        const r = toPlain(td.getBoundingClientRect());
        if (r.width <= 0 || r.height <= 0) continue;
        const toneCls = cell.tone === "warning"
          ? "eo-copilot-cell-diff--warning"
          : cell.tone === "deleted"
            ? "eo-copilot-cell-diff--deleted"
            : "eo-copilot-cell-diff--planned";
        const box = makeNode("div", `eo-copilot-cell-diff ${toneCls} eo-copilot-transient`);
        box.dataset.cell = cell.coord;
        box.dataset.tone = cell.tone;
        box.style.setProperty("left", `${r.left - hostRect.left + scrollLeft}px`);
        box.style.setProperty("top", `${r.top - hostRect.top + scrollTop}px`);
        box.style.setProperty("width", `${r.width}px`);
        box.style.setProperty("height", `${r.height}px`);
        attachOverlay(wrap, box);
      }
      return Promise.resolve({ completed: true, skippedAnimation: true, frames: 1, totalChanged: patch.totalChanged });
    }

    /** O(1) Shadow Patch 폐기: live `sheetDataStore`·`hwp_session`을 전혀 건드리지 않고 오버레이와 버퍼만 즉시 비운다. */
    function discardShadow() {
      shadowPatch = null;
      clearPersistentShadowOverlay();
      sweepController?.clear?.();
      clear();
      return true;
    }

    function clear() {
      shadowPatch = null;
      clearPersistentShadowOverlay();
      sweepController?.clear?.();
      for (const box of overlays) box.remove();
      overlays = [];
      pushRules = [];
      if (pushSheet) {
        document.adoptedStyleSheets = document.adoptedStyleSheets.filter((sheet) => sheet !== pushSheet);
        pushSheet = null;
      }
    }

    return {
      buildChanges,
      fingerprint,
      renderList,
      showDocOverlays,
      showOverlays,
      setBusy,
      clear,
      blockText,
      MAX_ENTRIES,
      PAGE_SIZE,
      stageShadowPatch,
      getShadowPatch: () => shadowPatch,
      showSheetShadowOverlay,
      discardShadow,
      getSweepController,
    };
  }

  host.__CONSORSOFFICE_CREATE_COPILOT_PREVIEW__ = createCopilotPreview;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
