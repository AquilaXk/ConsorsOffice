// 참조 구현: microsoft/FreeHand (MIT License, Copyright (c) Microsoft Corporation),
// 커밋 67a968330f376e5b3791e2778caf27cd908c5781, src/freehand/runtime/agent.py:1602-1608, 1746-1752, 1817-1833
// (예산 미터, 문맥 초과 1회 자동 압축 복구, 빈 응답 무오염 재시도).
//
// WebView 주도 경량 멀티턴 읽기·검증 루프 (PD-074 이벤트 권한 불허 및 ipc_commands = 16 준수, PD-360).
// 최대 6턴(MAX_TURNS = 6) 및 누적 요청 바이트 상한(MAX_CUMULATIVE_BYTES)을 엄격히 강제하고,
// 온디맨드 읽기 도구(read_doc_blocks, read_sheet_range, find_sheet_cells, search_pdf_pages, read_base_records, read_slides)와
// 미리보기 제시 전 사후 검증 게이트(SLIDE·DOC layout_lint PD-258, SHEET 수식 오류 신규 발생 점검)를 수행한다.

(function (host) {
  "use strict";

  const UTF8_ENCODER = typeof TextEncoder === "function" ? new TextEncoder() : null;
  const MAX_TURNS = 6;
  const MAX_LINT_RETRIES = 2;
  const MAX_EMPTY_RETRIES = 2;
  const MAX_CUMULATIVE_BYTES = 24 * 1024 * 1024;
  const MAX_TOOL_OUTPUT_CHARS = 12000;
  const MAX_TOOL_OUTPUT_BYTES = 15000;
  const MAX_HISTORY_SEND = 16;
  const MAX_DRY_RUN_EVAL_CELLS = 10000;
  const DEFAULT_A4_CONTENT_W_PT = 481.89;
  const PT_PER_TWIP = 0.05;

  function utf8ByteLength(str) {
    const text = String(str ?? "");
    if (UTF8_ENCODER) return UTF8_ENCODER.encode(text).byteLength;
    return text.length * 3;
  }

  function normalizeIssueSignature(it) {
    const kind = String(it?.kind || "lint");
    const msg = String(it?.message || "").replace(/\(블록 \d+\)/g, "(블록 *)");
    return `${kind}\u0000${msg}`;
  }

  function countIssueSignatures(issues) {
    const counts = new Map();
    for (const it of issues) {
      if (!it || !it.message) continue;
      const sig = normalizeIssueSignature(it);
      counts.set(sig, (counts.get(sig) || 0) + 1);
    }
    return counts;
  }

  function diffNewLintIssues(baseIssues, afterIssues) {
    const baseCounts = countIssueSignatures(baseIssues);
    const seenCounts = new Map();
    const added = [];
    for (const it of afterIssues) {
      if (!it || !it.message) continue;
      const sig = normalizeIssueSignature(it);
      const nextCount = (seenCounts.get(sig) || 0) + 1;
      seenCounts.set(sig, nextCount);
      if (nextCount > (baseCounts.get(sig) || 0)) {
        added.push(String(it.message));
      }
    }
    return added;
  }

  const LINT_BASELINE_CACHE = new WeakMap();

  function lintCacheFor(ctx, fallback) {
    const scope = typeof ctx?.invokeIpc === "function" ? ctx.invokeIpc : fallback;
    if (!scope || (typeof scope !== "object" && typeof scope !== "function")) return null;
    let byKind = LINT_BASELINE_CACHE.get(scope);
    if (!byKind) {
      byKind = new Map();
      LINT_BASELINE_CACHE.set(scope, byKind);
    }
    return byKind;
  }

  function cachedLintBaseline(cache, kind, key, lintApi) {
    const entry = cache?.get(kind);
    return entry && entry.key === key && entry.lintApi === lintApi ? entry.issues : null;
  }

  function storeLintBaseline(cache, kind, key, lintApi, issues) {
    cache?.set(kind, { key, lintApi, issues });
    return issues;
  }

  function slideLintPayload(ctx) {
    const codec = host.__CONSORSOFFICE_SLIDE_CANVAS_CODEC__;
    return codec?.serializeDeckPayload?.(ctx.slideDeckState, ctx.document) || { slides: ctx.slideDeckState };
  }

  async function collectSlideLintIssues(ctx, lintApi, precomputedPayload = null) {
    const merged = [];
    const seen = new Set();
    const pushIssue = (it) => {
      if (!it || !it.message) return;
      const key = `${it.kind || ""}:${it.targetId || ""}:${it.message}`;
      if (seen.has(key)) return;
      seen.add(key);
      merged.push(it);
    };
    for (const it of lintApi?.lintWorkspaceSync?.()?.issues || []) pushIssue(it);
    if (typeof ctx.invokeIpc === "function") {
      try {
        const slidePayload = precomputedPayload || slideLintPayload(ctx);
        const res = await ctx.invokeIpc("convert_document_format", JSON.stringify({
          action: "inspect",
          sourceFormat: "pptx",
          ...slidePayload,
        }));
        for (const it of res?.layoutLint?.issues || []) pushIssue(it);
      } catch {
        // IPC 미구현 모의 환경에서는 로컬 layout_lint 결과만 사용한다.
      }
    }
    return merged;
  }

  function docContentWidthPt(editor) {
    const frame = host.__CONSORSOFFICE_SAVE_PAYLOAD__?.collectPageFrame?.(editor);
    if (frame?.margins) {
      const paperW = frame.orientation === "landscape" ? 841.89 : 595.28;
      return Math.max(36, paperW - (Number(frame.margins.left) + Number(frame.margins.right)) * PT_PER_TWIP);
    }
    return DEFAULT_A4_CONTENT_W_PT;
  }

  function tableExplicitWidthPt(tableEl) {
    const rawTwips = String(tableEl.dataset?.eoColWidths || "").trim();
    if (!rawTwips) return 0;
    const parts = rawTwips.split(",").map((v) => Number(v.trim())).filter((n) => Number.isFinite(n) && n > 0);
    return parts.length > 0 ? parts.reduce((a, b) => a + b, 0) * PT_PER_TWIP : 0;
  }

  async function collectDocContainerLintIssues(container, ctx, lintApi) {
    const merged = [];
    const seen = new Set();
    const pushIssue = (it) => {
      if (!it || !it.message) return;
      const key = `${it.kind || ""}:${it.targetId || ""}:${it.message}`;
      if (seen.has(key)) return;
      seen.add(key);
      merged.push(it);
    };
    const hasToken = lintApi?.containsTemplateToken || ((s) => /\{\{[^}\r\n]{1,64}\}\}/.test(String(s || "")));
    const contentWPt = docContentWidthPt(container);
    const blocks = ctx.docBlocksOf ? ctx.docBlocksOf(container) : Array.from(container.children || []);
    blocks.forEach((el, idx) => {
      const tag = String(el?.tagName || "").toUpperCase();
      const txt = String(el?.textContent || "");
      if (tag === "TABLE") {
        const wPt = tableExplicitWidthPt(el);
        const firstRowCols = el.querySelector?.("tr")?.cells?.length || 0;
        if (wPt > contentWPt + 1) {
          pushIssue({ kind: "overflow", targetId: `table-${idx}`, message: `표(블록 ${idx}) 전체 열 너비(${wPt.toFixed(1)}pt)가 본문 폭(${contentWPt.toFixed(1)}pt)을 초과합니다.` });
        } else if (firstRowCols * 48 > contentWPt + 1) {
          pushIssue({ kind: "overflow", targetId: `table-${idx}`, message: `표(블록 ${idx}) 열 개수(${firstRowCols}열)가 본문 가용 폭(${contentWPt.toFixed(1)}pt)을 초과합니다.` });
        }
        const cells = Array.from(el.querySelectorAll?.("td, th") || []);
        if (cells.length > 0 && cells.every((c) => !String(c.textContent || "").trim())) {
          pushIssue({ kind: "emptyPlaceholder", targetId: `table-${idx}`, message: `표(블록 ${idx})의 모든 셀이 비어 있습니다.` });
        } else if (cells.some((c) => hasToken(c.textContent))) {
          pushIssue({ kind: "emptyPlaceholder", targetId: `table-${idx}`, message: `표(블록 ${idx}) 셀에 치환되지 않은 템플릿 자리표시자가 있습니다.` });
        }
      } else if (/^H[1-6]$/.test(tag) && !txt.trim()) {
        pushIssue({ kind: "emptyPlaceholder", targetId: `block-${idx}`, message: `제목 문단(블록 ${idx})이 비어 있습니다.` });
      } else if (txt.trim() && hasToken(txt)) {
        pushIssue({ kind: "emptyPlaceholder", targetId: `block-${idx}`, message: `문단(블록 ${idx})에 치환되지 않은 템플릿 자리표시자가 있습니다.` });
      }
    });
    const savePayload = host.__CONSORSOFFICE_SAVE_PAYLOAD__;
    if (typeof ctx.invokeIpc === "function" && savePayload?.collectDocBlocks) {
      try {
        const serializedBlocks = savePayload.collectDocBlocks(container);
        const pageFrame = savePayload.collectPageFrame?.(container);
        const pageSetup = host.__CONSORSOFFICE_DOC_PAGE_SETUP_CORE__?.payloadOf?.(container.dataset?.eoPage, container.dataset?.eoWordMeta);
        const res = await ctx.invokeIpc("convert_document_format", JSON.stringify({
          action: "inspect",
          sourceFormat: "docx",
          blocks: serializedBlocks,
          ...(pageFrame || {}),
          ...(pageSetup || {}),
        }));
        for (const it of res?.layoutLint?.issues || []) pushIssue(it);
      } catch {
        // IPC 미구현 모의 환경에서는 로컬 layout_lint 결과만 사용한다.
      }
    }
    return merged;
  }

  function applyDocOpsToClone(clone, operations, ctx) {
    const docHtml = host.__CONSORSOFFICE_COPILOT_DOC_HTML__;
    for (const op of operations) {
      const kind = String(op?.op || op?.type || op?.kind || "").trim();
      if (kind !== "doc.append" && kind !== "doc.replace_paragraphs" && kind !== "doc.replace_span") continue;
      const existing = ctx.docBlocksOf ? ctx.docBlocksOf(clone) : Array.from(clone.children || []);
      if (kind === "doc.replace_span") {
        const idx = Number(op?.index);
        if (!Number.isInteger(idx) || idx < 0 || idx >= existing.length) {
          throw new Error("대상을 찾을 수 없는 문단 인덱스입니다.");
        }
        const targetEl = existing[idx];
        if (docHtml?.replaceSpanWithTrackChanges) {
          docHtml.replaceSpanWithTrackChanges(ctx.document, clone, targetEl, op.search, op.replace);
        } else {
          const cleanSearch = String(op?.search ?? "");
          const cleanReplace = String(op?.replace ?? "");
          const cur = String(targetEl.textContent || "");
          const firstAt = cleanSearch ? cur.indexOf(cleanSearch) : -1;
          if (firstAt < 0 || cur.indexOf(cleanSearch, firstAt + 1) >= 0) {
            throw new Error("부분 치환 대상 문구를 유일하게 찾을 수 없습니다.");
          }
          targetEl.textContent = cur.slice(0, firstAt) + cleanReplace + cur.slice(firstAt + cleanSearch.length);
        }
        continue;
      }
      if (kind === "doc.replace_paragraphs" && Array.isArray(op.replacements)) {
        for (const rep of op.replacements) {
          const idx = Number(rep?.index);
          if (!Number.isInteger(idx) || idx < 0) continue;
          const nextEl = ctx.buildDocBlockElement(ctx.document, String(rep?.text ?? ""));
          if (!nextEl) continue;
          if (idx < existing.length && (existing[idx]?.parentNode === clone || existing[idx]?.parentElement === clone)) {
            clone.insertBefore(nextEl, existing[idx]);
            existing[idx].remove();
          } else {
            clone.appendChild(nextEl);
          }
        }
        continue;
      }
      const items = Array.isArray(op.blocks)
        ? op.blocks
        : Array.isArray(op.paragraphs)
          ? op.paragraphs
          : op.text !== undefined ? [String(op.text)] : [];
      if (kind === "doc.replace_paragraphs") {
        const start = Number.isInteger(op.startIndex) ? Math.max(0, op.startIndex) : 0;
        const end = Number.isInteger(op.endIndex) ? Math.min(existing.length, op.endIndex + 1) : existing.length;
        const anchor = existing[end] || null;
        for (let i = start; i < end; i += 1) existing[i]?.remove();
        for (const item of items) {
          const el = ctx.buildDocBlockElement(ctx.document, item);
          if (el) clone.insertBefore(el, anchor);
        }
      } else {
        if (existing.length === 1 && String(existing[0].textContent || "").trim() === "") {
          existing[0].remove();
        }
        for (const item of items) {
          const el = ctx.buildDocBlockElement(ctx.document, item);
          if (el) clone.appendChild(el);
        }
      }
    }
  }

  async function verifyProposedOperations(mod, operations, ctx) {
    if (!Array.isArray(operations) || operations.length === 0) return { ok: true, issues: [] };
    const lintApi = host.__CONSORSOFFICE_LAYOUT_LINT__;
    const newIssues = [];

    if (mod === "SLIDE") {
      const slidePayload = slideLintPayload(ctx);
      const slideCache = lintCacheFor(ctx, ctx.slideDeckState);
      const slideBaseKey = JSON.stringify(slidePayload);
      let baseIssues = cachedLintBaseline(slideCache, "SLIDE", slideBaseKey, lintApi);
      if (!baseIssues) {
        baseIssues = storeLintBaseline(slideCache, "SLIDE", slideBaseKey, lintApi, await collectSlideLintIssues(ctx, lintApi, slidePayload));
      }
      const savedDeck = JSON.parse(JSON.stringify(ctx.slideDeckState));
      try {
        for (const op of operations) {
          const kind = String(op?.op || op?.type || op?.kind || "").trim();
          if (kind === "slide.add" || kind === "slide.update" || kind === "slide.add_element") {
            ctx.executeSlideOperation(kind, op, []);
          }
        }
        const afterIssues = await collectSlideLintIssues(ctx, lintApi);
        // An empty body alone must not block a layout/transition/element change or a
        // newly added title-only slide; only reject it when an operation clears body text.
        const clearsBody = operations.some((op) => {
          const kind = String(op?.op || op?.type || op?.kind || "").trim();
          return kind === "slide.update"
            && (op.body === "" || op.lower === "" || (Array.isArray(op.bullets) && op.bullets.length === 0));
        });
        const emptyBodyOnly = (issue) => {
          const text = typeof issue === "string" ? issue : String(issue?.message || "");
          const trimmed = text.trim();
          // Element overlap is a design judgement for the preview, not a safety block.
          if (/^슬라이드 \d+ 개체 '.+'(?:와 '.+')?가 .+겹쳤습니다\.$/.test(trimmed)) return true;
          if (clearsBody) return false;
          return /^슬라이드 \d+의? 본문(?: 영역)?이 비어 있습니다\.$/.test(trimmed);
        };
        newIssues.push(...diffNewLintIssues(baseIssues, afterIssues).filter((issue) => !emptyBodyOnly(issue)));
      } catch (err) {
        newIssues.push(String(err?.message || err));
      } finally {
        ctx.slideDeckState.splice(0, ctx.slideDeckState.length, ...savedDeck);
      }
      return { ok: newIssues.length === 0, issues: newIssues };
    }

    if (mod === "HWP") {
      const snap = ctx.getHwpSnapshot?.();
      if (!snap) return { ok: true, issues: [] };
      const total = Number(snap.totalParagraphs || 0);
      const byIndex = snap.byIndex instanceof Map ? snap.byIndex : new Map();
      const ALLOWED_INLINE_TAGS = /^(?:strong|b|em|i|u|s|del|strike|mark|span|font|a|sub|sup|h[1-6]|br)$/i;
      const unsupportedTagIn = (text) => {
        const raw = String(text || "");
        if (!raw.includes("<")) return "";
        const re = /<\/?([a-zA-Z][a-zA-Z0-9]*)\b[^>]*>/g;
        for (const match of raw.matchAll(re)) {
          if (!ALLOWED_INLINE_TAGS.test(match[1])) return match[1];
        }
        return "";
      };
      const CHAR_KEYS = new Set(["bold", "italic", "underline", "strikethrough", "strike", "fontSize", "fontSizePt", "fontName", "fontFamily", "textColor", "color", "shadeColor", "highlight", "backgroundColor", "underlineType", "underlineColor", "strikeColor", "superscript", "subscript", "kerning", "emboss", "engrave", "outlineType", "shadowType", "shadowColor", "shadowOffsetX", "shadowOffsetY", "emphasisDot", "underlineShape", "strikeShape"]);
      const PARA_KEYS = new Set(["alignment", "lineSpacing", "lineSpacingType", "indent", "marginLeft", "marginRight", "spacingBefore", "spacingAfter", "headType", "paraLevel", "numberingId", "widowOrphan", "keepWithNext", "keepLines", "pageBreakBefore", "verticalAlign"]);
      const formatIssue = (format, keys, label) => {
        if (!format || typeof format !== "object" || Array.isArray(format)) return `${label} 형식이 올바르지 않습니다.`;
        const names = Object.keys(format);
        if (names.length === 0) return `${label} 속성이 비어 있습니다.`;
        const bad = names.find((k) => !keys.has(k));
        return bad ? `${label}에 허용되지 않은 속성 '${bad}'가 있습니다.` : "";
      };
      const blockIssue = (item, idx) => {
        if (typeof item === "string") {
          const bad = unsupportedTagIn(item);
          return bad ? `HWP 문단 [${idx}]에 지원하지 않는 태그 <${bad}>가 있습니다.` : "";
        }
        if (!item || typeof item !== "object") return "";
        const table = item.table && typeof item.table === "object" ? item.table : (item.rows !== undefined ? item : null);
        if (table) {
          const rows = Array.isArray(table.rows) ? table.rows : null;
          if (!rows || rows.length === 0 || rows.length > 64) return `HWP 문단 [${idx}] 표 행 개수가 허용 범위를 벗어났습니다.`;
          for (const row of rows) {
            if (!Array.isArray(row) || row.length === 0 || row.length > 32) return `HWP 문단 [${idx}] 표 열 개수가 허용 범위를 벗어났습니다.`;
            for (const cell of row) {
              if (typeof cell !== "string" || cell.length > 8192) return `HWP 문단 [${idx}] 표 셀 글자가 허용 범위를 벗어났습니다.`;
              const bad = unsupportedTagIn(cell);
              if (bad) return `HWP 문단 [${idx}] 표 셀에 지원하지 않는 태그 <${bad}>가 있습니다.`;
            }
          }
          return "";
        }
        const texts = [];
        if (typeof item.text === "string") texts.push(item.text);
        if (Array.isArray(item.items)) for (const entry of item.items) texts.push(typeof entry === "string" ? entry : String(entry?.text ?? entry ?? ""));
        for (const text of texts) {
          const bad = unsupportedTagIn(text);
          if (bad) return `HWP 문단 [${idx}]에 지원하지 않는 태그 <${bad}>가 있습니다.`;
        }
        return "";
      };
      const docTableIssue = (op, entry, idx) => {
        const action = String(op?.action || "");
        const allowed = ["create", "replace_cell", "format_cell", "insert_row", "delete_row", "insert_column", "delete_column", "merge_cells", "split_cell"];
        if (!allowed.includes(action)) return `HWP doc.table(index=${idx}): 지원하지 않는 작업 '${action}'입니다.`;
        if (action === "create") {
          const rows = Number(op?.rows);
          const cols = Number(op?.cols);
          if (!Number.isInteger(rows) || rows < 1 || rows > 64 || !Number.isInteger(cols) || cols < 1 || cols > 32) {
            return `HWP doc.table(index=${idx}): 표 크기가 허용 범위를 벗어났습니다.`;
          }
          if (typeof entry?.text === "string" && entry.text.trim() !== "") {
            return `HWP doc.table(index=${idx}): 표를 만들 문단이 비어 있지 않습니다.`;
          }
          if (Array.isArray(op?.cells)) {
            if (op.cells.length !== rows || op.cells.some((row) => !Array.isArray(row) || row.length !== cols)) {
              return `HWP doc.table(index=${idx}): 표 셀 배열 모양이 ${rows}×${cols}와 다릅니다.`;
            }
            for (const row of op.cells) for (const cell of row) {
              const bad = unsupportedTagIn(cell);
              if (bad) return `HWP doc.table(index=${idx}): 표 셀에 지원하지 않는 태그 <${bad}>가 있습니다.`;
            }
          }
          return "";
        }
        const tables = Array.isArray(entry?.tables) ? entry.tables : null;
        if (tables && tables.length === 0) return `HWP doc.table(index=${idx}): 해당 문단에 표가 없습니다.`;
        if (tables) {
          const control = Number(op?.controlIndex ?? 0);
          const table = tables.find((t) => Number(t?.controlIndex) === control);
          if (!table) return `HWP doc.table(index=${idx}): 표 컨트롤 ${control}을 찾을 수 없습니다.`;
          const rows = Number(table.rowCount) || 0;
          const cols = Number(table.colCount) || 0;
          if (action === "replace_cell" || action === "format_cell") {
            if (op?.cellIndex !== undefined) {
              const cellIndex = Number(op.cellIndex);
              const cellCount = Number.isInteger(Number(table.cellCount)) ? Number(table.cellCount) : rows * cols;
              if (!Number.isInteger(cellIndex) || cellIndex < 0 || cellIndex >= cellCount) {
                return `HWP doc.table(index=${idx}): 셀 번호 ${op.cellIndex}가 표 범위를 벗어났습니다.`;
              }
            } else {
              const r = Number(op?.row);
              const c = Number(op?.col);
              if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || c < 0 || r >= rows || c >= cols) {
                return `HWP doc.table(index=${idx}): 셀 위치 (${op?.row},${op?.col})가 표 범위를 벗어났습니다.`;
              }
            }
          } else if (action === "merge_cells") {
            const sr = Number(op?.startRow), sc = Number(op?.startCol), er = Number(op?.endRow), ec = Number(op?.endCol);
            if (![sr, sc, er, ec].every(Number.isInteger) || sr < 0 || sc < 0 || sr > er || sc > ec || er >= rows || ec >= cols) {
              return `HWP doc.table(index=${idx}): 셀 병합 범위가 표 범위를 벗어났습니다.`;
            }
          } else if (action === "split_cell") {
            const r = Number(op?.row), c = Number(op?.col);
            if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || c < 0 || r >= rows || c >= cols) {
              return `HWP doc.table(index=${idx}): 표 줄/칸 위치가 표 범위를 벗어났습니다.`;
            }
          } else if (action.includes("row")) {
            const r = Number(op?.row);
            if (!Number.isInteger(r) || r < 0 || r >= rows) {
              return `HWP doc.table(index=${idx}): 표 줄 위치가 표 범위를 벗어났습니다.`;
            }
          } else {
            const c = Number(op?.col);
            if (!Number.isInteger(c) || c < 0 || c >= cols) {
              return `HWP doc.table(index=${idx}): 표 칸 위치가 표 범위를 벗어났습니다.`;
            }
          }
        }
        if (action === "replace_cell") {
          const texts = Array.isArray(op?.paragraphs)
            ? op.paragraphs
            : typeof op?.text === "string" ? [op.text] : [];
          for (const text of texts) {
            if (typeof text !== "string") return `HWP doc.table(index=${idx}): 셀 문단이 문자열이 아닙니다.`;
            const bad = unsupportedTagIn(text);
            if (bad) return `HWP doc.table(index=${idx}): 표 셀에 지원하지 않는 태그 <${bad}>가 있습니다.`;
          }
        }
        return "";
      };
      const hasHtmlTag = (text) => /<\/?[a-z][a-z0-9]*\b[^>]*>/i.test(String(text || ""));
      // 아래에 삽입으로 제안을 넘길 수 있으면 개체가 든 문단도 막지 않는다. 제자리 교체는 적용 직전 검사(`forInsertBelow: false`)가 막는다.
      const insertBelowAllowed = ctx.forInsertBelow === true;
      for (const op of operations) {
        const kind = String(op?.op || op?.type || op?.kind || "").trim();
        if (kind === "doc.replace_span") {
          const idx = Number(op?.index);
          if (!Number.isInteger(idx) || idx < 0 || idx >= total) {
            newIssues.push(`HWP 문단 인덱스 ${op?.index}가 범위(0..${total})를 벗어났습니다.`);
            continue;
          }
          const entry = byIndex.get(idx);
          if (entry?.hasControls && !insertBelowAllowed) {
            newIssues.push(`HWP 문단 [${idx}]에는 표·그림 등 개체가 있어 부분 치환할 수 없습니다.`);
            continue;
          }
          const search = String(op?.search ?? "");
          const replace = String(op?.replace ?? "");
          if (!search.trim()) {
            newIssues.push(`HWP doc.replace_span(index=${idx}): search가 비어 있습니다.`);
            continue;
          }
          const badTag = unsupportedTagIn(replace);
          if (badTag) {
            newIssues.push(`HWP doc.replace_span(index=${idx}): 지원하지 않는 태그 <${badTag}>가 있습니다.`);
            continue;
          }
          if (entry && typeof entry.text === "string") {
            const at = entry.text.indexOf(search);
            if (at < 0) {
              newIssues.push(`HWP doc.replace_span(index=${idx}): search='${search.slice(0, 40)}'를 찾지 못했습니다.`);
            } else if (entry.text.indexOf(search, at + 1) >= 0) {
              newIssues.push(`HWP doc.replace_span(index=${idx}): search='${search.slice(0, 40)}'가 여러 번 일치합니다.`);
            }
          }
        } else if (kind === "doc.replace_paragraphs") {
          if (Array.isArray(op.replacements)) {
            for (const rep of op.replacements) {
              const idx = Number(rep?.index);
              if (!Number.isInteger(idx) || idx < 0 || idx >= total) {
                newIssues.push(`HWP doc.replace_paragraphs: 인덱스 ${rep?.index} 범위 초과(0..${total})`);
                continue;
              }
              if (byIndex.get(idx)?.hasControls && !insertBelowAllowed) {
                newIssues.push(`HWP 문단 [${idx}] 개체 포함 문단은 수정할 수 없습니다.`);
              }
              const badTag = unsupportedTagIn(rep?.text);
              if (badTag) newIssues.push(`HWP 문단 [${idx}]에 지원하지 않는 태그 <${badTag}>가 있습니다.`);
            }
          } else {
            const start = Number.isInteger(op.startIndex) ? op.startIndex : 0;
            const end = Number.isInteger(op.endIndex) ? op.endIndex : total - 1;
            if (start < 0 || end < start || end >= total) {
              newIssues.push(`HWP doc.replace_paragraphs: 범위 [${start}..${end}] 오류(0..${total})`);
            } else {
              for (let i = start; i <= end; i += 1) {
                if (byIndex.get(i)?.hasControls && !insertBelowAllowed) {
                  newIssues.push(`HWP 문단 [${i}] 개체 포함 문단은 범위 교체할 수 없습니다.`);
                  break;
                }
              }
            }
            const blocks = Array.isArray(op.blocks) ? op.blocks : [];
            for (const [bIdx, block] of blocks.entries()) {
              const issue = blockIssue(block, bIdx);
              if (issue) newIssues.push(issue);
            }
          }
        } else if (kind === "doc.append") {
          const blocks = Array.isArray(op.blocks) ? op.blocks : Array.isArray(op.paragraphs) ? op.paragraphs : [String(op.text ?? "")];
          for (const [bIdx, block] of blocks.entries()) {
            const issue = blockIssue(block, bIdx);
            if (issue) newIssues.push(issue);
          }
        } else if (kind === "doc.format_span") {
          const idx = Number(op?.index);
          if (!Number.isInteger(idx) || idx < 0 || idx >= total) {
            newIssues.push(`HWP doc.format_span: 문단 인덱스 ${op?.index}가 범위(0..${total})를 벗어났습니다.`);
            continue;
          }
          const formatIssueText = formatIssue(op?.format, CHAR_KEYS, `HWP doc.format_span(index=${idx}) 글자 서식`);
          if (formatIssueText) { newIssues.push(formatIssueText); continue; }
          const hasSearch = op?.search !== undefined;
          const hasRange = op?.start !== undefined || op?.end !== undefined;
          if (hasSearch === hasRange) {
            newIssues.push(`HWP doc.format_span(index=${idx}): search 또는 start/end 하나만 지정해야 합니다.`);
            continue;
          }
          if (hasSearch) {
            const search = String(op.search ?? "");
            if (!search.trim()) { newIssues.push(`HWP doc.format_span(index=${idx}): search가 비어 있습니다.`); continue; }
            const entry = byIndex.get(idx);
            if (entry && typeof entry.text === "string" && !entry.text.includes(search)) {
              newIssues.push(`HWP doc.format_span(index=${idx}): search='${search.slice(0, 40)}'를 찾지 못했습니다.`);
            }
          } else {
            const start = Number(op?.start);
            const end = Number(op?.end);
            if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start) {
              newIssues.push(`HWP doc.format_span(index=${idx}): start/end 범위가 올바르지 않습니다.`);
            }
          }
        } else if (kind === "doc.format_paragraph") {
          const idx = Number(op?.index);
          if (!Number.isInteger(idx) || idx < 0 || idx >= total) {
            newIssues.push(`HWP doc.format_paragraph: 문단 인덱스 ${op?.index}가 범위(0..${total})를 벗어났습니다.`);
            continue;
          }
          const formatIssueText = formatIssue(op?.format, PARA_KEYS, `HWP doc.format_paragraph(index=${idx}) 문단 서식`);
          if (formatIssueText) newIssues.push(formatIssueText);
        } else if (kind === "doc.table") {
          const idx = Number(op?.index);
          if (!Number.isInteger(idx) || idx < 0 || idx >= total) {
            newIssues.push(`HWP doc.table: 문단 인덱스 ${op?.index}가 범위(0..${total})를 벗어났습니다.`);
            continue;
          }
          const entry = byIndex.get(idx);
          const issue = docTableIssue(op, entry, idx);
          if (issue) newIssues.push(issue);
          if (op?.format !== undefined) {
            const fmtIssue = formatIssue(op.format, CHAR_KEYS, `HWP doc.table(index=${idx}) 셀 글자 서식`);
            if (fmtIssue) newIssues.push(fmtIssue);
          }
          if (op?.paragraphFormat !== undefined) {
            const fmtIssue = formatIssue(op.paragraphFormat, PARA_KEYS, `HWP doc.table(index=${idx}) 셀 문단 서식`);
            if (fmtIssue) newIssues.push(fmtIssue);
          }
        } else if (kind === "doc.table_patch_rows") {
          const idx = Number(op?.index);
          if (!Number.isInteger(idx) || idx < 0 || idx >= total) {
            newIssues.push(`HWP doc.table_patch_rows: 문단 인덱스 ${op?.index}가 범위(0..${total})를 벗어났습니다.`);
            continue;
          }
          const rows = Array.isArray(op?.rows) ? op.rows : [];
          if (rows.length === 0 || rows.length > 256) {
            newIssues.push(`HWP doc.table_patch_rows(index=${idx}): 행 수(${rows.length})가 허용 범위(1..256)를 벗어났습니다.`);
            continue;
          }
          let cells = 0;
          for (const row of rows) {
            if (!Array.isArray(row) || row.length === 0) {
              newIssues.push(`HWP doc.table_patch_rows(index=${idx}): 빈 행이 포함되었습니다.`);
              break;
            }
            cells += row.length;
            if (cells > 4096) {
              newIssues.push(`HWP doc.table_patch_rows(index=${idx}): 총 셀 수가 상한(4,096셀)을 초과했습니다.`);
              break;
            }
          }
          if (op?.preserveLayout === false && rows.length >= 15) {
            newIssues.push(`HWP doc.table_patch_rows(index=${idx}): 다중 쪽 표(15행 이상)에서는 preserveLayout=false를 허용하지 않습니다.`);
          }
        }
      }
      return { ok: newIssues.length === 0, issues: newIssues };
    }

    if (mod === "DOC") {
      const liveEditor = ctx.document?.getElementById?.("doc-editor");
      const clone = ctx.document.createElement("div");
      if (liveEditor?.dataset) {
        for (const [k, v] of Object.entries(liveEditor.dataset)) clone.dataset[k] = v;
      }
      const liveBlocks = liveEditor && ctx.docBlocksOf ? ctx.docBlocksOf(liveEditor) : [];
      if (ctx.forInsertBelow !== true) {
        const docHtml = host.__CONSORSOFFICE_COPILOT_DOC_HTML__;
        const hasControls = docHtml?.blockHasControls
          || ((block) => {
            const tag = String(block?.tagName || "").toLowerCase();
            if (tag === "table") return false;
            return Boolean(block?.querySelector?.('img.doc-inline-image, figure.eo-doc-shape, figure.eo-doc-chart, figure[data-eo-ext-img-target], .eo-textbox, .eo-form-ctrl, .eo-math, [contenteditable="false"]'));
          });
        const checkBlock = (index, label) => {
          if (!Number.isInteger(index) || index < 0 || index >= liveBlocks.length) return;
          if (!hasControls(liveBlocks[index])) return;
          const issue = `${label} 문단 [${index}]에는 개체가 있어 제자리에서 바꿀 수 없습니다.`;
          if (!newIssues.includes(issue)) newIssues.push(issue);
        };
        for (const op of operations) {
          const kind = String(op?.op || op?.type || op?.kind || "").trim();
          if (kind === "doc.replace_span") {
            checkBlock(Number(op?.index), "DOC doc.replace_span");
          } else if (kind === "doc.replace_paragraphs") {
            if (Array.isArray(op.replacements)) {
              for (const rep of op.replacements) checkBlock(Number(rep?.index), "DOC doc.replace_paragraphs");
            } else {
              const start = Number.isInteger(op.startIndex) ? Math.max(0, op.startIndex) : 0;
              const end = Number.isInteger(op.endIndex) ? Math.min(liveBlocks.length - 1, op.endIndex) : liveBlocks.length - 1;
              for (let i = start; i <= end; i += 1) checkBlock(i, "DOC doc.replace_paragraphs");
            }
          }
        }
      }

      // Large-DOC O(touched + ±2 neighbors) slicing: avoid cloning entire 200p #doc-editor DOM twice per turn.
      let opsForClone = operations;
      let cacheScopeKey = "full";
      const totalLive = liveBlocks.length;
      if (totalLive > 16) {
        const indexSet = new Set();
        let canSlice = true;
        const addWindow = (idx) => {
          const lo = Math.max(0, idx - 2);
          const hi = Math.min(totalLive - 1, idx + 2);
          for (let i = lo; i <= hi; i += 1) indexSet.add(i);
        };
        for (const op of operations) {
          const kind = String(op?.op || op?.type || op?.kind || "").trim();
          if (kind === "doc.replace_span") {
            const idx = Number(op?.index);
            if (!Number.isInteger(idx) || idx < 0 || idx >= totalLive) {
              newIssues.push("대상을 찾을 수 없는 문단 인덱스입니다.");
              return { ok: false, issues: newIssues };
            }
            addWindow(idx);
          } else if (kind === "doc.replace_paragraphs" && Array.isArray(op.replacements)) {
            for (const rep of op.replacements) {
              const idx = Number(rep?.index);
              if (Number.isInteger(idx) && idx >= 0 && idx < totalLive) addWindow(idx);
            }
          } else if (kind === "doc.replace_paragraphs") {
            const start = Number.isInteger(op.startIndex) ? Math.max(0, op.startIndex) : 0;
            const end = Number.isInteger(op.endIndex) ? Math.min(totalLive - 1, op.endIndex) : totalLive - 1;
            if (end - start > 64) {
              canSlice = false;
              break;
            }
            const lo = Math.max(0, start - 2);
            const hi = Math.min(totalLive - 1, end + 2);
            for (let i = lo; i <= hi; i += 1) indexSet.add(i);
          } else if (kind === "doc.append") {
            if (totalLive > 0) addWindow(totalLive - 1);
          }
        }
        if (canSlice && indexSet.size > 0 && indexSet.size < totalLive) {
          const sortedIndices = Array.from(indexSet).sort((a, b) => a - b);
          const remap = new Map();
          sortedIndices.forEach((origIdx, localIdx) => {
            remap.set(origIdx, localIdx);
            const blk = liveBlocks[origIdx];
            if (typeof blk?.cloneNode === "function") clone.appendChild(blk.cloneNode(true));
          });
          cacheScopeKey = "slice:" + sortedIndices.join(",");
          opsForClone = operations.map((op) => {
            const kind = String(op?.op || op?.type || op?.kind || "").trim();
            if (kind === "doc.replace_span") {
              return { ...op, index: remap.get(Number(op.index)) };
            }
            if (kind === "doc.replace_paragraphs" && Array.isArray(op.replacements)) {
              return {
                ...op,
                replacements: op.replacements.map((rep) => {
                  const idx = Number(rep?.index);
                  return remap.has(idx) ? { ...rep, index: remap.get(idx) } : rep;
                }),
              };
            }
            if (kind === "doc.replace_paragraphs") {
              const start = Number.isInteger(op.startIndex) ? Math.max(0, op.startIndex) : 0;
              const end = Number.isInteger(op.endIndex) ? Math.min(totalLive - 1, op.endIndex) : totalLive - 1;
              return {
                ...op,
                startIndex: remap.get(start) ?? 0,
                endIndex: remap.get(end) ?? (sortedIndices.length - 1),
              };
            }
            return op;
          });
        } else {
          for (const blk of liveBlocks) {
            if (typeof blk.cloneNode === "function") clone.appendChild(blk.cloneNode(true));
          }
        }
      } else {
        for (const blk of liveBlocks) {
          if (typeof blk.cloneNode === "function") clone.appendChild(blk.cloneNode(true));
        }
      }
      try {
        const docCache = lintCacheFor(ctx, ctx.document);
        const cloneDigest = typeof clone.innerHTML === "string"
          ? clone.innerHTML
          : Array.from(clone.children || []).map((c) => `${c.tagName}:${c.textContent || ""}`).join("\u0000");
        const docBaseKey = `${cacheScopeKey}|${cloneDigest}`;
        let baseIssues = cachedLintBaseline(docCache, "DOC", docBaseKey, lintApi);
        if (!baseIssues) {
          baseIssues = storeLintBaseline(docCache, "DOC", docBaseKey, lintApi, await collectDocContainerLintIssues(clone, ctx, lintApi));
        }
        applyDocOpsToClone(clone, opsForClone, ctx);
        const afterIssues = await collectDocContainerLintIssues(clone, ctx, lintApi);
        newIssues.push(...diffNewLintIssues(baseIssues, afterIssues));
      } catch (err) {
        newIssues.push(String(err?.message || err));
      }
      return { ok: newIssues.length === 0, issues: newIssues };
    }

    const sheetOps = ctx.sheetOps;
    if (mod === "SHEET" && sheetOps?.collectSheetFormulaErrors) {
      const needsEval = operations.some((op) => {
        const kind = String(op?.op || op?.type || op?.kind || "").trim();
        if (kind === "sheet.structure" && op?.action !== "freeze" && op?.action !== "unfreeze") return true;
        if (kind === "sheet.table" && (op?.action === "total_row" || ((op?.action || "create") === "create" && op?.totalRow === true))) return true;
        if (kind === "sheet.apply_range_formula" || kind === "sheet.normalize_column" || kind === "sheet.merge_by_schema") return true;
        if (kind === "sheet.write" && Array.isArray(op.cells)) {
          return op.cells.some((c) => String(c?.raw ?? c?.formula ?? "").startsWith("="));
        }
        return false;
      });
      if (!needsEval) return { ok: true, issues: [] };
      const sc = ctx.getSheetController?.();
      const activeName = ctx.getActiveSheetName();
      const sessionStore = sc?.store || ctx.sheetStoreHelpers || null;

      // Wave 1 Rust sheet session `dryRun`: validates 100k+ cells in Rust DAG without cloning `sheetDataStore`.
      if (typeof sessionStore?.runDryRun === "function") {
        const directChanges = [];
        const structures = [];
        const vectorOps = [];
        let canUseSessionDryRun = true;
        for (const op of operations) {
          const kind = String(op?.op || op?.type || op?.kind || "").trim();
          const sh = String(op?.sheet || activeName);
          if (kind === "sheet.write") {
            for (const c of Array.isArray(op.cells) ? op.cells : []) {
              const coord = String(c?.coord || "").trim().toUpperCase();
              if (!coord) continue;
              directChanges.push({ sheet: sh, cell: coord, value: String(c?.raw ?? c?.formula ?? c?.value ?? "") });
            }
          } else if (kind === "sheet.structure" && op?.action !== "freeze" && op?.action !== "unfreeze") {
            const act = String(op.action || "");
            const isRow = act === "insert_rows" || act === "delete_rows";
            const isInsert = act === "insert_rows" || act === "insert_cols";
            structures.push({
              sheet: sh,
              axis: isRow ? "row" : "col",
              op: isInsert ? "insert" : "delete",
              at: Math.max(1, Number(op.at ?? op.index) || 1),
              count: Math.max(1, Math.min(64, Number(op.count) || 1)),
            });
          } else if (kind === "sheet.apply_range_formula" || kind === "sheet.normalize_column" || kind === "sheet.merge_by_schema") {
            vectorOps.push({ ...op, kind, sheet: sh });
          } else if (kind === "sheet.table") {
            canUseSessionDryRun = false;
            break;
          }
        }
        if (canUseSessionDryRun && (directChanges.length > 0 || structures.length > 0 || vectorOps.length > 0)) {
          const liveMap = sc?.snapshotDomSheetCells ? sc.snapshotDomSheetCells() : (ctx.sheetDataStore[activeName] || {});
          const dryPayload = {
            ...(directChanges.length > 0 ? { changes: directChanges } : {}),
            ...(structures.length > 0 ? { structures } : {}),
            ...(vectorOps.length > 0 ? { vectorOps } : {}),
          };
          const dryRes = await sessionStore.runDryRun({ ...ctx.sheetDataStore, [activeName]: liveMap }, dryPayload);
          if (dryRes?.ok && dryRes.answer) {
            const ans = dryRes.answer;
            for (const errItem of Array.isArray(ans.errorSamples) ? ans.errorSamples : []) {
              if (!errItem?.cell || !errItem?.error) continue;
              newIssues.push(`${errItem.sheet || activeName}!${errItem.cell} 셀 수식 오류 ${errItem.error}`);
            }
            if (ans.timedOut === true) {
              newIssues.push("시트 사전 계산 시간 상한을 초과했습니다.");
            }
            return { ok: newIssues.length === 0, issues: newIssues, dryRunReport: ans };
          }
        }
      }

      if (typeof ctx.invokeIpc !== "function") return { ok: true, issues: [] };
      const liveMap = sc?.snapshotDomSheetCells ? sc.snapshotDomSheetCells() : (ctx.sheetDataStore[activeName] || {});
      const candidateStore = JSON.parse(JSON.stringify({ ...ctx.sheetDataStore, [activeName]: liveMap }));
      const candidateRows = { ...ctx.sheetRowCounts };
      const baselineErrs = new Set(sheetOps.collectSheetFormulaErrors(candidateStore).map((e) => e.key));
      try {
        for (const op of operations) {
          const kind = String(op?.op || op?.type || op?.kind || "").trim();
          const sheetName = String(op.sheet || activeName);
          if (!Object.hasOwn(candidateStore, sheetName)) {
            if (sheetName !== activeName) throw new Error("없는 시트입니다: " + sheetName);
            candidateStore[sheetName] = Object.create(null);
          }
          if (kind === "sheet.write") {
            for (const c of Array.isArray(op.cells) ? op.cells : []) {
              const coord = String(c?.coord || "").trim().toUpperCase();
              if (!coord) continue;
              const rawStr = String(c.raw ?? c.formula ?? c.value ?? "");
              const isF = rawStr.startsWith("=");
              candidateStore[sheetName][coord] = { value: isF ? "" : rawStr, formula: isF ? rawStr : "" };
            }
          } else if (kind === "sheet.structure" || kind === "sheet.table") {
            sheetOps.executeExtendedSheetOp(kind, op, {
              sheetName,
              sheetDataStore: candidateStore,
              sheetRowCounts: candidateRows,
              locations: [],
            }, { dryRun: true });
          } else if (sheetOps.VECTOR_SHEET_KINDS?.has(kind)) {
            await sheetOps.executeVectorSheetOp(kind, op, {
              sheetName,
              sheetDataStore: candidateStore,
              sheetRowCounts: candidateRows,
              locations: [],
            }, { dryRun: false });
          }
        }
        const cells = [];
        const targets = [];
        const normNum = host.__CONSORSOFFICE_SHEET_UTILS__?.normalizeFormattedNumericCell || ((v) => String(v ?? ""));
        for (const shName of Object.keys(candidateStore)) {
          const snap = candidateStore[shName] || {};
          for (const ref of Object.keys(snap)) {
            const entry = snap[ref];
            if (!entry) continue;
            const f = String(entry.formula || "");
            if (f.startsWith("=")) targets.push({ sheet: shName, cell: ref });
            if (f || entry.value) {
              const val = f ? f : entry.t === "s" ? String(entry.value) : normNum(entry.value);
              cells.push({ sheet: shName, cell: ref, value: val });
            }
          }
        }
        if (targets.length > 0 && cells.length <= MAX_DRY_RUN_EVAL_CELLS) {
          let rpcRes = null;
          try {
            rpcRes = await ctx.invokeIpc("evaluate_sheet", JSON.stringify({
              sheet: activeName,
              sheets: Object.keys(candidateStore),
              targets,
              cells,
            }));
          } catch {
            rpcRes = null;
          }
          if (rpcRes) {
            const tVals = Array.isArray(rpcRes?.targetValues) ? rpcRes.targetValues : null;
            const bVals = rpcRes?.values && typeof rpcRes.values === "object" ? rpcRes.values : null;
            targets.forEach((t, idx) => {
              const outVal = tVals && idx < tVals.length
                ? tVals[idx]
                : bVals ? (bVals[t.sheet + "!" + t.cell] ?? bVals[t.sheet.toUpperCase() + "!" + t.cell.toUpperCase()])
                  : (targets.length === 1 ? rpcRes?.value : undefined);
              if (outVal !== undefined && candidateStore[t.sheet]?.[t.cell]) {
                candidateStore[t.sheet][t.cell].value = String(outVal);
              }
            });
          }
        }
        for (const e of sheetOps.collectSheetFormulaErrors(candidateStore)) {
          if (!baselineErrs.has(e.key)) {
            newIssues.push(`${e.sheet}!${e.coord} 셀 수식 오류 ${e.error} (${e.formula})`);
          }
        }
      } catch (err) {
        newIssues.push(String(err?.message || err));
      }
    }
    return { ok: newIssues.length === 0, issues: newIssues };
  }

  function createCopilotAgentLoop(deps) {
    const {
      invokeIpc,
      canStreamIpc,
      streamApi,
      copilotActions,
      mcpClient,
    } = deps;
    const { clipCodePoints, clipUtf8Bytes } = host.__CONSORSOFFICE_COPILOT_TEXT__;

    function formatToolArgsSummary(tc) {
      if (!tc || typeof tc !== "object") return "";
      return Object.entries(tc)
        .filter(([k, v]) => k !== "name" && v !== undefined && v !== null && v !== "")
        .slice(0, 4)
        .map(([k, v]) => {
          let text;
          if (typeof v === "string") text = v;
          else if (v && typeof v === "object") {
            try {
              text = JSON.stringify(v);
            } catch {
              text = String(v);
            }
          } else text = String(v);
          return `${k}=${clipCodePoints(text, 48)}`;
        })
        .join(",");
    }

    function isMcpClientCall(tc) {
      return typeof tc?.name === "string" && tc.name.startsWith("mcp__");
    }

    function formatDenseToolResult(name, result) {
      if (!result || typeof result !== "object") return String(result ?? "");
      if (typeof result.tsv === "string" && result.tsv) return result.tsv;
      if (Array.isArray(result.lines)) {
        const hdr = Number.isInteger(result.totalParagraphs)
          ? `[문단 전체 ${result.totalParagraphs}개]`
          : Number.isInteger(result.totalSlides)
            ? `[슬라이드 전체 ${result.totalSlides}장]`
            : result.query ? `[검색: ${result.query}${result.truncated ? ", 일부 생략" : ""}]` : "";
        return [hdr, ...result.lines].filter(Boolean).join("\n");
      }
      if (Array.isArray(result.blocks)) {
        const hdr = Number.isInteger(result.totalParagraphs) ? `[문단 전체 ${result.totalParagraphs}개]` : "";
        const ls = result.blocks.map((b) => `  [${b.index}] ${String(b.text ?? "").replace(/[\r\n]+/g, " ")}`);
        return [hdr, ...ls].filter(Boolean).join("\n");
      }
      if (Array.isArray(result.matches)) {
        return result.matches.map((m) => (m.page ? `[${m.page}쪽] ${m.snippet || ""}` : `${m.sheet || ""}!${m.coord || ""}: ${m.raw ?? m.value ?? ""}`)).join("\n");
      }
      return JSON.stringify(result);
    }

    function buildReadToolTelemetry(mod, tc) {
      const name = String(tc?.name || "");
      const describeToolCall = host.__CONSORSOFFICE_COPILOT_STEP_LABELS__?.describeToolCall;
      const phaseLabel = typeof describeToolCall === "function" ? describeToolCall(tc) : name;
      const ev = {
        kind: "telemetry",
        source: "read_tool",
        tool: name,
        module: mod,
        phaseLabel,
        cursorTarget: "",
        affectedBounds: "",
      };
      if (name === "read_doc_blocks") {
        const startIndex = Math.max(0, Number(tc.startIndex) || 0);
        const endIndex = Number.isInteger(Number(tc.endIndex)) ? Math.max(startIndex, Number(tc.endIndex)) : startIndex;
        ev.paragraphIndex = startIndex;
        ev.startIndex = startIndex;
        ev.endIndex = endIndex;
        ev.cursorTarget = endIndex > startIndex ? `문단 ${startIndex + 1}~${endIndex + 1}` : `문단 ${startIndex + 1}`;
      } else if (name === "read_sheet_range" || name === "read_sheet_cells" || name === "find_sheet_cells") {
        const sheet = typeof tc.sheet === "string" ? tc.sheet : "";
        const range = typeof tc.range === "string" ? tc.range : "";
        ev.sheet = sheet;
        ev.range = range;
        ev.affectedBounds = range;
        ev.cursorTarget = range ? (sheet ? `${sheet}!${range}` : range) : String(tc.query || sheet || "");
      } else if (name === "read_hwp_outline" || name === "read_hwp_table_rows" || name === "read_table_rows" || name.startsWith("read_hwp_")) {
        const idx = Number(tc.index ?? tc.paragraphIndex ?? 0);
        ev.paragraphIndex = Number.isInteger(idx) && idx >= 0 ? idx : 0;
        ev.cursorTarget = name === "read_hwp_outline" ? "HWP 개요" : `문단 ${ev.paragraphIndex + 1}`;
      } else if (name === "read_slides") {
        const start = Math.max(0, Number(tc.start) || 0);
        ev.slideIndex = start;
        ev.cursorTarget = `슬라이드 ${start + 1}`;
      } else if (name === "search_pdf_pages") {
        ev.cursorTarget = String(tc.query || "");
      }
      return ev;
    }

    async function executeToolCalls(mod, toolCalls, compactor, onTelemetry) {
      const chunks = [];
      for (const tc of toolCalls) {
        if (!tc || typeof tc !== "object") continue;
        const name = String(tc.name || "");
        const argStr = formatToolArgsSummary(tc);
        if (!isMcpClientCall(tc) && typeof onTelemetry === "function") {
          onTelemetry(buildReadToolTelemetry(mod, tc));
        }
        try {
          if (isMcpClientCall(tc)) {
            if (typeof mcpClient?.callTool !== "function") {
              throw new Error("로컬 MCP 클라이언트를 사용할 수 없습니다.");
            }
            const result = await mcpClient.callTool(name, tc.arguments || {});
            const body = String(result?.text ?? "");
            chunks.push(`[${name}(${argStr})${result?.isError ? " 도구 오류" : ""}]\n${body}`);
            continue;
          }
          if (compactor) {
            const entry = await compactor.runCachedReadTool(mod, tc, copilotActions.executeReadTool);
            if (entry.cached) {
              chunks.push(`[${name}(${argStr})] ${entry.receipt}`);
            } else {
              const body = formatDenseToolResult(name, entry.result);
              chunks.push(`[${name}(${argStr}) sha256=${entry.sha256.slice(0, 12)}]\n${body}`);
            }
          } else {
            const result = await copilotActions.executeReadTool(mod, name, tc);
            chunks.push(`[${name}(${argStr})]\n${formatDenseToolResult(name, result)}`);
          }
        } catch (err) {
          chunks.push(`[${name}(${argStr}) 오류] ${String(err?.message || err)}`);
        }
      }
      const combined = chunks.join("\n\n");
      const compactApi = host.__CONSORSOFFICE_COPILOT_CONTEXT_COMPACT__;
      if (typeof compactApi?.truncateMiddleUtf8 === "function") {
        return compactApi.truncateMiddleUtf8(combined, MAX_TOOL_OUTPUT_BYTES);
      }
      const capped = clipCodePoints(combined, MAX_TOOL_OUTPUT_CHARS);
      return typeof clipUtf8Bytes === "function" ? clipUtf8Bytes(capped, MAX_TOOL_OUTPUT_BYTES) : capped;
    }

    async function runOverflowCompaction(baseReq, priorHistory, loopSteps, compactApi, newSubRequestId, onToolStep, onActiveRequestId) {
      let nextHistory = [];
      let compactUsage = null;
      if (Array.isArray(priorHistory) && priorHistory.length > 0) {
        const prevSummary = compactApi.extractPreviousSummary(priorHistory);
        const startIdx = prevSummary ? 1 : 0;
        const bodyHistory = priorHistory.slice(startIdx);
        const keepRecent = bodyHistory.length > 2 ? bodyHistory.slice(-2) : [];
        const toSummarize = bodyHistory.length > 2 ? bodyHistory.slice(0, -2) : bodyHistory;
        let summaryText = "";
        if (toSummarize.length > 0 && typeof invokeIpc === "function" && baseReq?.provider) {
          try {
            const compactReqId = newSubRequestId ? newSubRequestId(90) : undefined;
            if (compactReqId) onActiveRequestId?.(compactReqId);
            const compactRes = await invokeIpc(
              "run_smart_assistant",
              JSON.stringify({
                action: "copilot_compact_summary",
                requestId: compactReqId,
                provider: baseReq.provider,
                history: toSummarize,
                previousSummary: prevSummary || undefined,
              }),
            );
            if (compactRes?.usage && typeof compactRes.usage === "object") {
              compactUsage = compactRes.usage;
            }
            if (typeof compactRes?.summary === "string" && compactRes.summary.trim()) {
              summaryText = compactRes.summary.trim();
            }
          } catch {
            // 요약 전용 IPC가 실패하면 결정적 로컬 체크포인트로 폴백한다.
          }
        }
        if (!summaryText) {
          summaryText = compactApi.buildDeterministicFallbackSummary(toSummarize, prevSummary);
        }
        nextHistory = [
          { role: "user", text: compactApi.wrapCompactionSummary(summaryText) },
          ...keepRecent,
        ];
      }
      if (Array.isArray(loopSteps) && loopSteps.length > 0) {
        if (loopSteps.length > 2) {
          const tailPair = loopSteps.slice(-2);
          loopSteps.length = 0;
          loopSteps.push(...tailPair);
        }
        if (typeof compactApi.truncateMiddleUtf8 === "function") {
          for (const step of loopSteps) {
            if (step && typeof step.text === "string" && utf8ByteLength(step.text) > 2048) {
              step.text = compactApi.truncateMiddleUtf8(step.text, 2048);
            }
          }
        }
      }
      onToolStep?.("대화 문맥 자동 압축");
      return { history: nextHistory, usage: compactUsage };
    }

    async function runAgentTurn(params) {
      const {
        baseReq,
        newSubRequestId,
        isCancelled,
        onStreamText,
        onTelemetry,
        onActiveRequestId,
        onToolStep,
        onPresenceState,
        onTickerUpdate,
      } = params;

      const streaming = Boolean(canStreamIpc?.());
      const compactApi = host.__CONSORSOFFICE_COPILOT_CONTEXT_COMPACT__;
      const toolRegistry = copilotActions.getToolRegistry?.()
        || host.__CONSORSOFFICE_COPILOT_TOOL_REGISTRY__?.createDefaultToolRegistry?.()
        || null;
      let lastReview = null;
      let reviewBlocked = false;
      onPresenceState?.("reading");
      let priorHistory = compactApi
        ? compactApi.compactHistory(baseReq.history, MAX_HISTORY_SEND)
        : (Array.isArray(baseReq.history) ? baseReq.history.slice(-MAX_HISTORY_SEND) : []).map((h) => ({
          role: h?.role === "assistant" ? "assistant" : "user",
          text: typeof clipUtf8Bytes === "function"
            ? clipUtf8Bytes(String(h?.text ?? h?.content ?? ""), 16384)
            : String(h?.text ?? h?.content ?? ""),
        }));
      const loopSteps = [];
      const compactor = compactApi ? compactApi.createLoopCompactor() : null;
      let cumulativeBytes = 0;
      let totalDropped = 0;
      let dropRetries = 0;
      let lintRetries = 0;
      let emptyRetries = 0;
      let didOverflowCompact = false;
      let finalRes = null;
      let hasUsage = false;
      let hasCost = false;
      const totalUsage = {
        inputTokens: 0,
        outputTokens: 0,
        cachedTokens: 0,
        cacheWriteTokens: 0,
        reasoningTokens: 0,
        costNanoUsd: 0,
      };

      const recordUsage = (u) => {
        if (!u || typeof u !== "object") return;
        hasUsage = true;
        totalUsage.inputTokens += Number(u.inputTokens) || 0;
        totalUsage.outputTokens += Number(u.outputTokens) || 0;
        totalUsage.cachedTokens += Number(u.cachedTokens) || 0;
        totalUsage.cacheWriteTokens += Number(u.cacheWriteTokens) || 0;
        totalUsage.reasoningTokens += Number(u.reasoningTokens) || 0;
        const nano = Number(u.costNanoUsd);
        if (Number.isFinite(nano) && nano >= 0 && u.costNanoUsd !== undefined && u.costNanoUsd !== null) {
          totalUsage.costNanoUsd += nano;
          hasCost = true;
        }
      };

      for (let turnIdx = 0; turnIdx < MAX_TURNS; turnIdx += 1) {
        if (isCancelled()) return null;
        const reqId = turnIdx === 0 && emptyRetries === 0 && !didOverflowCompact
          ? baseReq.requestId
          : newSubRequestId(turnIdx + emptyRetries * 10 + (didOverflowCompact ? 50 : 0));
        onActiveRequestId?.(reqId);

        const payloadObj = {
          ...baseReq,
          requestId: reqId,
          history: priorHistory,
        };
        if (loopSteps.length > 0) payloadObj.loopSteps = loopSteps;
        if (streaming) payloadObj.stream = true;
        const payloadJson = JSON.stringify(payloadObj);
        const payloadBytes = utf8ByteLength(payloadJson);
        cumulativeBytes += payloadBytes;
        if (cumulativeBytes > MAX_CUMULATIVE_BYTES) {
          throw new Error("멀티턴 코파일럿 누적 요청 크기가 허용 상한(24MiB)을 초과했습니다.");
        }

        const session = streaming
          ? streamApi.createStreamSession({
            requestId: reqId,
            onText: (text) => onStreamText?.(text),
            onTelemetry: (ev) => onTelemetry?.({ ...ev, source: "stream", module: baseReq.module }),
          })
          : null;

        let res;
        try {
          res = await invokeIpc(
            "run_smart_assistant",
            payloadJson,
            session ? { stream: { onPiece: (piece) => session.accept(piece) } } : undefined,
          );
        } catch (err) {
          if (isCancelled()) return null;
          if (
            !didOverflowCompact
            && compactApi?.isContextOverflowError?.(err)
            && (priorHistory.length > 0 || loopSteps.length > 0)
          ) {
            didOverflowCompact = true;
            cumulativeBytes = Math.max(0, cumulativeBytes - payloadBytes);
            const compacted = await runOverflowCompaction(
              baseReq,
              priorHistory,
              loopSteps,
              compactApi,
              newSubRequestId,
              onToolStep,
              onActiveRequestId,
            );
            priorHistory = compacted.history;
            recordUsage(compacted.usage);
            if (isCancelled()) return null;
            turnIdx -= 1;
            continue;
          }
          throw err;
        }
        if (isCancelled()) return null;
        session?.finish();

        totalDropped += Number(res?.droppedOperations) || 0;
        recordUsage(res?.usage);
        finalRes = res;

        const toolCalls = Array.isArray(res?.toolCalls) ? res.toolCalls : [];
        const ops = Array.isArray(res?.operations) ? res.operations : [];

        // 0. Empty-reply 1~2x unpolluted retry (without appending to loopSteps/priorHistory)
        if (
          !res?.truncated
          && !String(res?.reply || "").trim()
          && ops.length === 0
          && toolCalls.length === 0
          && emptyRetries < MAX_EMPTY_RETRIES
          && turnIdx + 1 < MAX_TURNS
        ) {
          emptyRetries += 1;
          continue;
        }

        const budgetMeter = `[예산: 단계 ${turnIdx + 1}/${MAX_TURNS} · 누적 ${Math.round(cumulativeBytes / 1024)}KB/${Math.round(MAX_CUMULATIVE_BYTES / 1024)}KB]`;

        // 1. On-demand read tool execution when the model asked to inspect more context first.
        if (toolCalls.length > 0 && ops.length === 0 && turnIdx + 1 < MAX_TURNS) {
          onPresenceState?.("reading");
          const toolJson = await executeToolCalls(baseReq.module, toolCalls, compactor, onTelemetry);
          if (isCancelled()) return null;
          const describeToolCall = host.__CONSORSOFFICE_COPILOT_STEP_LABELS__.describeToolCall;
          for (const tc of toolCalls) {
            const stepLabel = describeToolCall(tc);
            onToolStep?.(stepLabel);
            onTickerUpdate?.(stepLabel, { completed: false });
          }
          const calledNames = toolCalls
            .map((tc) => `${String(tc?.name || "")}(${formatToolArgsSummary(tc)})`)
            .join(", ");
          const stepAssistant = res?.reply
            ? `${String(res.reply).trim()}\n[조회 호출] ${calledNames}`
            : `[조회 호출] ${calledNames}`;
          const stepUser = `[도구 실행 결과]\n${toolJson}\n위 조회 결과를 바탕으로 최종 답변·연산을 작성하십시오.\n${budgetMeter}`;
          if (compactor) {
            compactor.pushStepPair(loopSteps, stepAssistant, stepUser);
          } else {
            loopSteps.push({ role: "assistant", text: stepAssistant });
            loopSteps.push({ role: "user", text: stepUser });
          }
          continue;
        }

        // 2. Rust droppedOperations feedback retry loop when engine returned droppedReasons.
        if (
          baseReq.mode === "edit"
          && ops.length === 0
          && (Number(res?.droppedOperations) || 0) > 0
          && Array.isArray(res?.droppedReasons)
          && res.droppedReasons.length > 0
          && dropRetries < MAX_LINT_RETRIES
          && !baseReq.command
          && turnIdx + 1 < MAX_TURNS
        ) {
          dropRetries += 1;
          if (compactor?.summarizeDroppedOperations) {
            const pair = compactor.summarizeDroppedOperations(res);
            compactor.pushStepPair(loopSteps, pair.assistantText, pair.userText);
          } else {
            const reasons = res.droppedReasons.slice(0, 8).join("; ");
            loopSteps.push({ role: "assistant", text: String(res?.reply || "연산 검증 재시도") });
            loopSteps.push({ role: "user", text: `[엔진 연산 검증 거부] ${reasons}. 유효한 연산을 다시 작성하십시오.` });
          }
          continue;
        }

        // 3. Pre-apply self-review stage (PD-534): action-unit schema & domain verification before presenting edits.
        if (
          baseReq.mode === "edit"
          && ops.length > 0
          && !baseReq.command
          && (baseReq.module === "DOC" || baseReq.module === "HWP" || baseReq.module === "SLIDE" || baseReq.module === "SHEET" || baseReq.module === "BASE" || baseReq.module === "BOARD" || baseReq.module === "PDF")
        ) {
          onPresenceState?.("reviewing");
          const normalizedOps = copilotActions.normalizeOperations(baseReq.module, ops, params.frozenSelection);
          const reviewEditMode = host.__CONSORSOFFICE_COPILOT_EDIT_MODE__;
          const verifyDomain = (m, list) => (
            m === "DOC" || m === "HWP" || m === "SLIDE" || m === "SHEET"
              ? copilotActions.dryRunVerifyOperations(m, list, invokeIpc, {
                forInsertBelow: (m === "DOC" || m === "HWP") && reviewEditMode?.canInsertBelow?.(m, list) === true,
              })
              : Promise.resolve({ ok: true, issues: [] })
          );
          const gate = toolRegistry?.reviewOperations
            ? await toolRegistry.reviewOperations(baseReq.module, normalizedOps, { verifyDomain })
            : await verifyDomain(baseReq.module, normalizedOps);
          lastReview = gate || { ok: true, stage: "review", checkedCount: normalizedOps.length, issues: [] };
          if (isCancelled()) return null;
          if (gate && !gate.ok) {
            if (gate.issues.length > 0 && lintRetries < MAX_LINT_RETRIES && turnIdx + 1 < MAX_TURNS) {
              lintRetries += 1;
              onToolStep?.("변경 사항 자체 검토");
              onPresenceState?.("reading");
              if (compactor) {
                const pair = compactor.summarizeValidationFailure(res, normalizedOps, gate.issues);
                compactor.pushStepPair(loopSteps, pair.assistantText, pair.userText);
              } else {
                const summary = gate.issues.slice(0, 6).join("; ");
                loopSteps.push({
                  role: "assistant",
                  text: JSON.stringify({ reply: res?.reply || "", operations: normalizedOps }),
                });
                loopSteps.push({
                  role: "user",
                  text: `[자동 검증 게이트 오류] ${summary}. 좌표·크기·수식 참조만 수정해 연산을 다시 생성하십시오.`,
                });
              }
              continue;
            }
            // Fail closed: never return unreviewed operations after retries are exhausted.
            reviewBlocked = true;
            onToolStep?.("변경 사항 자체 검토");
          }
        }

        break;
      }

      if (!finalRes) return null;
      const lastContextTokens = finalRes?.usage && typeof finalRes.usage === "object"
        ? (Number(finalRes.usage.inputTokens) || 0) + (Number(finalRes.usage.outputTokens) || 0)
        : 0;
      const finalUsage = hasUsage
        ? {
          inputTokens: totalUsage.inputTokens,
          outputTokens: totalUsage.outputTokens,
          cachedTokens: totalUsage.cachedTokens,
          cacheWriteTokens: totalUsage.cacheWriteTokens,
          reasoningTokens: totalUsage.reasoningTokens,
          ...(hasCost ? { costNanoUsd: totalUsage.costNanoUsd } : {}),
        }
        : undefined;
      return {
        ...finalRes,
        ...(reviewBlocked ? { operations: [], reviewBlocked: true } : {}),
        droppedOperations: totalDropped,
        ...(lastReview ? { review: lastReview } : {}),
        ...(hasUsage ? { usage: finalUsage, lastContextTokens } : {}),
        ...(didOverflowCompact && priorHistory.length > 0 ? { compactedHistory: priorHistory } : {}),
      };
    }

    return {
      MAX_TURNS,
      MAX_CUMULATIVE_BYTES,
      runAgentTurn,
    };
  }

  host.__CONSORSOFFICE_COPILOT_VERIFY_OPS__ = verifyProposedOperations;
  host.__CONSORSOFFICE_CREATE_COPILOT_AGENT_LOOP__ = createCopilotAgentLoop;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
