// HWP · PDF · BASE · BOARD 코파일럿 통합 실행기, 미리보기·지문·위치 이동 및 온디맨드 읽기 도구 (PD-360).

(function (host) {
  "use strict";

  const MAX_CONTEXT_PARAGRAPHS = 200;
  const MAX_CONTEXT_TEXT_CHARS = 24000;
  const MAX_PDF_SEARCH_HITS = 20;
  const HWP_SURROUNDING_WINDOW = 16;
  // Dynamic paragraph indexing bounded by document totalParagraphs with a fail-closed sanity cap and per-batch cap.
  const MAX_HWP_PARAGRAPH_SANITY_CAP = 100000;
  const MAX_HWP_RANGE_BATCH = 2048;
  const MAX_HWP_ITEMS = 2048;
  const MAX_HWP_OPERATIONS = 64;
  const MAX_HWP_OUTLINE_SUMMARY_BYTES = 1536;
  const MAX_HWP_TABLE_PATCH_ROWS = 256;
  const MAX_HWP_TABLE_PATCH_CELLS = 4096;
  const MAX_HWP_TABLE_PATCH_BYTES = 256 * 1024;
  const MAX_HWP_TEMPLATE_FIELDS = 128;
  const MAX_HWP_TEMPLATE_KEY_BYTES = 128;
  const MAX_HWP_TEMPLATE_VAL_BYTES = 8 * 1024;
  const MAX_HWP_TEMPLATE_BYTES = 128 * 1024;
  const MAX_HWP_HIGHLIGHT_LABEL_BYTES = 64;
  const MAX_HWP_AUTHOR_BYTES = 256;
  const MAX_HWP_COMMENT_BYTES = 8 * 1024;
  const HWP_CHANGE_DEBOUNCE_MS = 350;
  const FORBIDDEN_FIELD_KEYS = new Set(["__proto__", "constructor", "prototype"]);
  const FIELD_CONTROL_RE = /[\u0000-\u001F\u007F-\u009F\uFFFE\uFFFF]/;
  const FIELD_VALUE_CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\uFFFE\uFFFF]/;
  const UTF8_ENC = typeof TextEncoder === "function" ? new TextEncoder() : null;
  const utf8Bytes = (text) => (UTF8_ENC ? UTF8_ENC.encode(String(text ?? "")).byteLength : String(text ?? "").length * 3);
  const clipUtf8 = (text, maxBytes) => {
    const fn = host.__CONSORSOFFICE_COPILOT_TEXT__?.clipUtf8Bytes;
    if (typeof fn === "function") return fn(String(text ?? ""), maxBytes);
    let s = String(text ?? "");
    while (s.length > 0 && utf8Bytes(s) > maxBytes) {
      s = s.slice(0, Math.max(0, s.length - Math.max(1, Math.ceil((utf8Bytes(s) - maxBytes) / 3))));
    }
    return s;
  };

  function maxHwpParagraphIndex(totalParagraphs) {
    const total = Number(totalParagraphs);
    if (Number.isInteger(total) && total > 0) {
      return Math.min(total - 1, MAX_HWP_PARAGRAPH_SANITY_CAP - 1);
    }
    return MAX_HWP_PARAGRAPH_SANITY_CAP - 1;
  }

  function makeUnsupportedBridgeError(method, cause) {
    const err = new Error(`HWP 편집기 브리지가 해당 기능(${method})을 지원하지 않습니다.`);
    err.code = "HWP_BRIDGE_UNSUPPORTED_METHOD";
    err.method = method;
    if (cause) err.cause = cause;
    return err;
  }

  function isUnsupportedBridgeError(err) {
    const msg = String(err?.message || err || "").toLowerCase();
    return msg.includes("unknown method") || msg.includes("unsupported") || msg.includes("not supported") || msg.includes("not implemented") || msg.includes("method not found");
  }

  function normalizeTemplateFields(rawFields) {
    const out = Object.create(null);
    let count = 0;
    let totalBytes = 0;
    const addEntry = (rawKey, rawVal) => {
      const name = String(rawKey ?? "").trim();
      if (!name || FORBIDDEN_FIELD_KEYS.has(name) || FIELD_CONTROL_RE.test(name)) {
        throw new Error(`HWP 양식 필드 이름이 올바르지 않습니다: ${name}`);
      }
      if (Object.hasOwn(out, name)) {
        throw new Error(`HWP 양식 필드 이름이 중복되었습니다: ${name}`);
      }
      const keyBytes = utf8Bytes(name);
      if (keyBytes > MAX_HWP_TEMPLATE_KEY_BYTES) {
        throw new Error(`HWP 양식 필드 이름이 허용 상한(${MAX_HWP_TEMPLATE_KEY_BYTES}B)을 초과했습니다.`);
      }
      const value = String(rawVal ?? "");
      if (FIELD_VALUE_CONTROL_RE.test(value)) {
        throw new Error(`HWP 양식 필드 값에 허용되지 않는 제어문자가 포함되어 있습니다: ${name}`);
      }
      const valBytes = utf8Bytes(value);
      if (valBytes > MAX_HWP_TEMPLATE_VAL_BYTES) {
        throw new Error(`HWP 양식 필드 값이 허용 상한(${MAX_HWP_TEMPLATE_VAL_BYTES}B)을 초과했습니다.`);
      }
      count += 1;
      if (count > MAX_HWP_TEMPLATE_FIELDS) {
        throw new Error(`HWP 양식 필드 개수가 허용 상한(1~${MAX_HWP_TEMPLATE_FIELDS}건)을 벗어났습니다.`);
      }
      totalBytes += keyBytes + valBytes;
      if (totalBytes > MAX_HWP_TEMPLATE_BYTES) {
        throw new Error("HWP 양식 필드 데이터가 허용 상한(128KiB)을 초과했습니다.");
      }
      out[name] = value;
    };

    if (Array.isArray(rawFields)) {
      for (const item of rawFields) {
        if (!item || typeof item !== "object" || Array.isArray(item)) continue;
        addEntry(item.name ?? item.field ?? item.key, item.value ?? item.text);
      }
    } else if (rawFields && typeof rawFields === "object") {
      for (const key of Object.keys(rawFields)) {
        addEntry(key, rawFields[key]);
      }
    }
    if (count === 0) {
      throw new Error(`HWP 양식 필드 개수가 허용 상한(1~${MAX_HWP_TEMPLATE_FIELDS}건)을 벗어났습니다.`);
    }
    return out;
  }

  function plainTextFromDocItem(item) {
    const docHtml = host.__CONSORSOFFICE_COPILOT_DOC_HTML__;
    if (docHtml?.plainPreviewTextOfBlock) return docHtml.plainPreviewTextOfBlock(item);
    if (typeof item === "string") return item.replace(/<[^>]+>/g, "");
    if (!item || typeof item !== "object") return "";
    const rawRows = Array.isArray(item.rows) ? item.rows : Array.isArray(item.table?.rows) ? item.table.rows : null;
    if (rawRows) return rawRows.map((r) => (Array.isArray(r) ? r.join("\t") : "")).join("\n");
    if (Array.isArray(item.items)) return item.items.map((entry) => (typeof entry === "string" ? entry : String(entry?.text ?? entry ?? ""))).join("\n");
    return String(item.text ?? item.content ?? "").replace(/<[^>]+>/g, "");
  }

  // HWP keeps the model's inline formatting tags (the embedded bridge validates and applies them) and maps
  // structural blocks (tables, lists, headings) to bridge block specs.
  function hwpRichTextFromDocItem(item) {
    if (typeof item === "string") return item;
    if (!item || typeof item !== "object") return "";
    if (Array.isArray(item.rows)) return item.rows.map((r) => (Array.isArray(r) ? r.join("\t") : "")).join("\n");
    return String(item.text ?? item.content ?? "");
  }

  function hwpBlockSpecOf(item) {
    if (typeof item === "string") return { kind: "paragraph", text: item };
    if (!item || typeof item !== "object") return { kind: "paragraph", text: "" };
    const table = item.table && typeof item.table === "object" ? item.table : null;
    if (table || Array.isArray(item.rows) || String(item.kind || item.tag || "").toLowerCase() === "table") {
      const rawRows = Array.isArray(table?.rows) ? table.rows : Array.isArray(item.rows) ? item.rows : [];
      const rows = rawRows
        .slice(0, 64)
        .map((row) => (Array.isArray(row) ? row.slice(0, 32).map((cell) => String(cell ?? "")) : []))
        .filter((row) => row.length > 0);
      const headerRow = table?.headerRow !== undefined ? Boolean(table.headerRow) : item.headerRow !== undefined ? Boolean(item.headerRow) : true;
      return { kind: "table", rows, headerRow };
    }
    if (item.list !== undefined || Array.isArray(item.items)) {
      const listKind = item.list === "ordered" ? "ordered" : item.list === "task" ? "task" : "bullet";
      const items = (Array.isArray(item.items) ? item.items : []).slice(0, 128).map((entry) => (typeof entry === "string" ? entry : String(entry?.text ?? entry ?? "")));
      return { kind: "list", listKind, items };
    }
    if (Number.isInteger(item.heading) && item.heading > 0) {
      return { kind: "heading", level: Math.min(6, Math.max(1, item.heading)), text: String(item.text ?? "") };
    }
    return { kind: "paragraph", text: hwpRichTextFromDocItem(item) };
  }

  function hwpHasStructuralBlock(item) {
    if (!item || typeof item === "object") {
      if (item?.table !== undefined || Array.isArray(item?.rows) || item?.list !== undefined || Array.isArray(item?.items) || (Number.isInteger(item?.heading) && item.heading > 0)) return true;
    }
    if (typeof item === "string") return /^<(?:table|ul|ol|h[1-6]|blockquote)\b/i.test(item.trim());
    return false;
  }

  function hwpTableSummary(entry) {
    const tables = Array.isArray(entry?.tables) ? entry.tables : [];
    if (tables.length === 0) return "";
    const parts = [];
    for (const table of tables.slice(0, 4)) {
      const rows = Number(table?.rowCount) || 0;
      const cols = Number(table?.colCount) || 0;
      const cells = Array.isArray(table?.cells) ? table.cells : [];
      const preview = cells.slice(0, 12).map((cell) => `(${Number(cell?.row) || 0},${Number(cell?.col) || 0}) ${String(cell?.text ?? "").replace(/\s+/g, " ").trim()}`).join(" | ");
      parts.push(`[표 ${rows}×${cols}${table?.controlIndex !== undefined ? ` #${Number(table.controlIndex)}` : ""}] ${preview}`);
    }
    return parts.join("\n");
  }

  function hwpEntryText(entry) {
    const text = String(entry?.text ?? "");
    const tableText = hwpTableSummary(entry);
    return tableText ? (text ? `${text}\n${tableText}` : tableText) : text;
  }

  function summarizeHwpCharFormat(format) {
    if (!format || typeof format !== "object") return "";
    const parts = [];
    const flag = (key, onLabel, offLabel) => {
      if (typeof format[key] === "boolean") parts.push(format[key] ? onLabel : offLabel);
    };
    flag("bold", "굵게", "굵게 해제");
    flag("italic", "기울임", "기울임 해제");
    if (typeof format.underlineType === "string") {
      if (format.underlineType === "Top") parts.push("윗줄");
      else if (format.underlineType === "Bottom") parts.push("밑줄");
      else if (format.underlineType === "None") parts.push("밑줄 없음");
    } else {
      flag("underline", "밑줄", "밑줄 해제");
    }
    flag("strikethrough", "취소선", "취소선 해제");
    if (typeof format.fontName === "string" && format.fontName.trim()) parts.push(format.fontName.trim());
    if (typeof format.fontSize === "number" && Number.isFinite(format.fontSize)) parts.push(`${+(format.fontSize / 100).toFixed(1)}pt`);
    if (typeof format.textColor === "string" && format.textColor.trim()) parts.push(format.textColor.trim());
    if (typeof format.shadeColor === "string" && format.shadeColor.trim()) parts.push(`음영 ${format.shadeColor.trim()}`);
    if (typeof format.underlineColor === "string" && format.underlineColor.trim()) parts.push(`밑줄색 ${format.underlineColor.trim()}`);
    if (typeof format.strikeColor === "string" && format.strikeColor.trim()) parts.push(`취소선색 ${format.strikeColor.trim()}`);
    flag("superscript", "위 첨자", "위 첨자 해제");
    flag("subscript", "아래 첨자", "아래 첨자 해제");
    flag("kerning", "커닝", "커닝 해제");
    flag("emboss", "양각", "양각 해제");
    flag("engrave", "음각", "음각 해제");
    if (typeof format.outlineType === "number" && format.outlineType > 0) parts.push(`외곽선 ${format.outlineType}`);
    if (typeof format.shadowType === "number" && format.shadowType > 0) parts.push(`그림자 ${format.shadowType}`);
    if (typeof format.emphasisDot === "number" && format.emphasisDot > 0) parts.push(`강조점 ${format.emphasisDot}`);
    return parts.join(", ");
  }

  function summarizeHwpParaFormat(format) {
    if (!format || typeof format !== "object") return "";
    const parts = [];
    const alignMap = {
      left: "왼쪽 정렬",
      center: "가운데 정렬",
      right: "오른쪽 정렬",
      justify: "양쪽 정렬",
      distribute: "배분 정렬",
      split: "나눔 정렬",
      division: "나눔 정렬",
    };
    if (typeof format.alignment === "string" && alignMap[format.alignment]) parts.push(alignMap[format.alignment]);
    if (typeof format.lineSpacing === "number" && Number.isFinite(format.lineSpacing)) {
      if (format.lineSpacingType === "Fixed") parts.push(`줄 간격 고정 ${+(format.lineSpacing / 100).toFixed(1)}pt`);
      else if (format.lineSpacingType === "SpaceOnly") parts.push(`줄 여백 ${format.lineSpacing}`);
      else if (format.lineSpacingType === "Minimum") parts.push(`줄 간격 최소 ${format.lineSpacing}`);
      else parts.push(`줄 간격 ${format.lineSpacing}%`);
    }
    if (typeof format.indent === "number" && Number.isFinite(format.indent)) parts.push(`들여쓰기 ${format.indent}`);
    if (typeof format.marginLeft === "number" && Number.isFinite(format.marginLeft)) parts.push(`왼쪽 여백 ${format.marginLeft}`);
    if (typeof format.marginRight === "number" && Number.isFinite(format.marginRight)) parts.push(`오른쪽 여백 ${format.marginRight}`);
    if (typeof format.spacingBefore === "number" && Number.isFinite(format.spacingBefore)) parts.push(`위 간격 ${format.spacingBefore}`);
    if (typeof format.spacingAfter === "number" && Number.isFinite(format.spacingAfter)) parts.push(`아래 간격 ${format.spacingAfter}`);
    const headMap = { None: "문단 번호 없음", Outline: "개요", Number: "번호", Bullet: "글머리표" };
    if (typeof format.headType === "string" && headMap[format.headType]) parts.push(headMap[format.headType]);
    if (typeof format.paraLevel === "number" && Number.isInteger(format.paraLevel)) parts.push(`수준 ${format.paraLevel + 1}`);
    if (typeof format.widowOrphan === "boolean") parts.push(format.widowOrphan ? "외톨이줄 보호" : "외톨이줄 보호 해제");
    if (typeof format.keepWithNext === "boolean") parts.push(format.keepWithNext ? "다음 문단과 함께" : "다음 문단과 함께 해제");
    if (typeof format.keepLines === "boolean") parts.push(format.keepLines ? "문단 보호" : "문단 보호 해제");
    if (typeof format.pageBreakBefore === "boolean") parts.push(format.pageBreakBefore ? "앞에서 쪽 나누기" : "앞에서 쪽 나누기 해제");
    const vAlignMap = { 0: "기준선", 1: "위", 2: "가운데", 3: "아래" };
    if (typeof format.verticalAlign === "number" && vAlignMap[format.verticalAlign]) parts.push(`세로 정렬 ${vAlignMap[format.verticalAlign]}`);
    return parts.join(", ");
  }

  function summarizeHwpTableAction(action, op) {
    if (action === "format_cell") {
      const target = op?.cellIndex !== undefined && Number.isInteger(Number(op.cellIndex))
        ? `셀 ${Number(op.cellIndex) + 1}`
        : `(${Number(op?.row ?? 0)},${Number(op?.col ?? 0)}) 셀`;
      const details = [summarizeHwpCharFormat(op?.format), summarizeHwpParaFormat(op?.paragraphFormat)].filter(Boolean).join(" / ");
      return details ? `${target}: ${details}` : target;
    }
    if (action === "insert_row") return `${Number(op?.row ?? 0) + 1}행 ${op?.below === false ? "위" : "아래"} 줄 추가`;
    if (action === "delete_row") return `${Number(op?.row ?? 0) + 1}행 줄 삭제`;
    if (action === "insert_column") return `${Number(op?.col ?? 0) + 1}열 ${op?.right === false ? "왼쪽" : "오른쪽"} 칸 추가`;
    if (action === "delete_column") return `${Number(op?.col ?? 0) + 1}열 칸 삭제`;
    if (action === "merge_cells") return `(${Number(op?.startRow ?? 0)},${Number(op?.startCol ?? 0)})~(${Number(op?.endRow ?? 0)},${Number(op?.endCol ?? 0)}) 셀 합치기`;
    if (action === "split_cell") return `(${Number(op?.row ?? 0)},${Number(op?.col ?? 0)}) 셀 나누기`;
    return "";
  }

  function hwpTableStep(op, index) {
    const action = String(op?.action || "create").trim();
    const controlIndex = Number.isInteger(Number(op?.controlIndex)) && Number(op.controlIndex) >= 0 ? Number(op.controlIndex) : 0;
    if (action === "create") {
      return {
        step: {
          kind: "table_create",
          index,
          rows: Number(op?.rows ?? (Array.isArray(op?.cells) ? op.cells.length : 0)),
          cols: Number(op?.cols ?? (Array.isArray(op?.cells?.[0]) ? op.cells[0].length : 0)),
          ...(Array.isArray(op?.cells) ? { cells: op.cells.map((row) => (Array.isArray(row) ? row.map((cell) => String(cell ?? "")) : [])) } : {}),
          headerRow: Boolean(op?.headerRow),
          inline: Boolean(op?.inline),
        },
      };
    }
    if (action === "replace_cell") {
      const target = op?.cellIndex !== undefined && Number.isInteger(Number(op.cellIndex))
        ? { cellIndex: Number(op.cellIndex) }
        : { row: Number(op?.row ?? 0), col: Number(op?.col ?? 0) };
      const paragraphs = Array.isArray(op?.paragraphs)
        ? op.paragraphs.map((item) => hwpRichTextFromDocItem(item)).slice(0, 128)
        : undefined;
      const body = paragraphs !== undefined
        ? { paragraphs }
        : { text: hwpRichTextFromDocItem(op?.text ?? "") };
      return {
        step: {
          kind: "table_replace_cell",
          index,
          controlIndex,
          ...target,
          ...body,
          ...(op?.paragraphFormat ? { paragraphFormat: op.paragraphFormat } : {}),
        },
      };
    }
    if (action === "format_cell") {
      const target = op?.cellIndex !== undefined && Number.isInteger(Number(op.cellIndex))
        ? { cellIndex: Number(op.cellIndex) }
        : { row: Number(op?.row ?? 0), col: Number(op?.col ?? 0) };
      return {
        step: {
          kind: "table_format_cell",
          index,
          controlIndex,
          ...target,
          ...(op?.format ? { format: op.format } : {}),
          ...(op?.paragraphFormat ? { paragraphFormat: op.paragraphFormat } : {}),
        },
      };
    }
    if (["insert_row", "delete_row", "insert_column", "delete_column", "merge_cells", "split_cell"].includes(action)) {
      const step = { kind: "table_structure", index, controlIndex, action };
      if (action === "merge_cells") {
        Object.assign(step, {
          startRow: Number(op?.startRow ?? 0),
          startCol: Number(op?.startCol ?? 0),
          endRow: Number(op?.endRow ?? 0),
          endCol: Number(op?.endCol ?? 0),
        });
      } else if (action.includes("row")) {
        step.row = Number(op?.row ?? 0);
        if (action === "insert_row") step.below = op?.below === undefined ? true : Boolean(op.below);
      } else if (action === "split_cell") {
        step.row = Number(op?.row ?? 0);
        step.col = Number(op?.col ?? 0);
      } else {
        step.col = Number(op?.col ?? 0);
        if (action === "insert_column") step.right = op?.right === undefined ? true : Boolean(op.right);
      }
      return { step };
    }
    throw new Error("HWP 표 편집 작업이 올바르지 않습니다: " + action);
  }

  function codePointLength(value) {
    const str = String(value ?? "");
    let count = 0;
    for (let i = 0; i < str.length; i += 1) {
      const first = str.charCodeAt(i);
      if (first >= 0xd800 && first <= 0xdbff && i + 1 < str.length) {
        const second = str.charCodeAt(i + 1);
        if (second >= 0xdc00 && second <= 0xdfff) i += 1;
      }
      count += 1;
    }
    return count;
  }

  function createCopilotExtOps(deps) {
    const {
      document,
      getHwpHost,
      getPdfEdit,
      extractEditableDocumentText,
      getActiveModule,
      activatePane,
      sheetDataStore,
      getActiveSheetName,
      getSheetController,
      getWorkspacePanels,
      slideDeckState,
    } = deps;
    const { clipCodePoints } = host.__CONSORSOFFICE_COPILOT_TEXT__;

    const scheduleTimeout = typeof deps.setTimeout === "function"
      ? deps.setTimeout
      : (typeof host.setTimeout === "function" ? host.setTimeout.bind(host) : setTimeout);
    const cancelTimeout = typeof deps.clearTimeout === "function"
      ? deps.clearTimeout
      : (typeof host.clearTimeout === "function" ? host.clearTimeout.bind(host) : clearTimeout);
    const changeDebounceMs = Number.isFinite(Number(deps.hwpChangeDebounceMs))
      ? Math.max(0, Number(deps.hwpChangeDebounceMs))
      : HWP_CHANGE_DEBOUNCE_MS;

    // Most recent HWP read snapshot for synchronous selection badge, preview diff, and fingerprint checks.
    let cachedHwpSnapshot = null;
    let boundHwpHost = null;
    let pendingChangeTimer = null;
    let inflightSnapshotRefresh = null;
    const inflightParagraphFetches = new Map();

    function clearPendingChangeRefresh() {
      if (pendingChangeTimer === null) return;
      cancelTimeout(pendingChangeTimer);
      pendingChangeTimer = null;
    }

    function scheduleDebouncedHwpRefresh() {
      clearPendingChangeRefresh();
      pendingChangeTimer = scheduleTimeout(() => {
        pendingChangeTimer = null;
        void refreshHwpSnapshot().catch(() => {});
      }, changeDebounceMs);
    }

    function ensureHwpHostListeners(h) {
      if (!h || h === boundHwpHost) return;
      boundHwpHost = h;
      h.onChange?.((ev) => {
        const gen = Number(ev?.payload?.documentGeneration);
        if (cachedHwpSnapshot && Number.isFinite(gen) && gen >= 0) {
          cachedHwpSnapshot.documentGeneration = gen;
        } else if (cachedHwpSnapshot && ev?.payload?.reason !== "dirty_changed") {
          cachedHwpSnapshot.documentGeneration += 1;
        }
        // Debounce snapshot reads so typing never fires a 64 KiB readParagraphRange(0, 200) per keystroke.
        scheduleDebouncedHwpRefresh();
      });
      h.onStatus?.((status) => {
        clearPendingChangeRefresh();
        if (status === "ready") void refreshHwpSnapshot().catch(() => {});
        else cachedHwpSnapshot = null;
      });
    }

    function getEmbedHwpHost() {
      const h = getHwpHost?.();
      ensureHwpHostListeners(h);
      if (!h || h.usesLegacy?.() || h.getStatus?.() !== "ready") return null;
      return h;
    }
    ensureHwpHostListeners(getHwpHost?.());

    async function refreshHwpSnapshot(span = null) {
      clearPendingChangeRefresh();
      const hwp = getEmbedHwpHost();
      if (!hwp) {
        cachedHwpSnapshot = null;
        return null;
      }
      const prevSnap = cachedHwpSnapshot;
      const work = (async () => {
        const head = await hwp.call("readParagraphRange", { startIndex: 0, count: MAX_CONTEXT_PARAGRAPHS });
        const nextGen = Number(head?.documentGeneration || 0);
        const byIndex = new Map();
        if (prevSnap && prevSnap.documentGeneration === nextGen && prevSnap.byIndex) {
          for (const [k, v] of prevSnap.byIndex) {
            if (byIndex.size >= MAX_HWP_ITEMS) break;
            byIndex.set(k, v);
          }
        }
        for (const p of head?.paragraphs || []) {
          byIndex.set(p.index, p);
        }
        const sel = head?.selection || { hasSelection: false, text: "", startParagraphIndex: 0, endParagraphIndex: 0 };
        const targetStart = span ? span.start : (sel.hasSelection ? sel.startParagraphIndex : -1);
        const targetEnd = span ? span.end : (sel.hasSelection ? sel.endParagraphIndex : -1);
        const missingTarget = targetStart >= 0 && (!byIndex.has(targetStart) || (targetEnd >= targetStart && !byIndex.has(targetEnd)));

        if ((targetEnd >= MAX_CONTEXT_PARAGRAPHS || (head?.truncatedByBytes && missingTarget)) && head?.totalParagraphs > 0) {
          const winStart = Math.max(0, targetStart - HWP_SURROUNDING_WINDOW);
          const winEnd = Math.min(head.totalParagraphs - 1, targetEnd + HWP_SURROUNDING_WINDOW);
          const count = Math.min(MAX_CONTEXT_PARAGRAPHS, Math.max(1, winEnd - winStart + 1));
          const extra = await hwp.call("readParagraphRange", { startIndex: winStart, count });
          for (const p of extra?.paragraphs || []) {
            byIndex.set(p.index, p);
          }
          for (let attempt = 0; attempt < 4 && targetStart >= 0; attempt += 1) {
            let firstMissing = -1;
            for (let idx = targetStart; idx <= Math.max(targetStart, targetEnd); idx += 1) {
              if (!byIndex.has(idx)) {
                firstMissing = idx;
                break;
              }
            }
            if (firstMissing < 0) break;
            const fallbackCount = Math.min(MAX_CONTEXT_PARAGRAPHS, Math.max(1, winEnd - firstMissing + 1));
            const direct = await hwp.call("readParagraphRange", { startIndex: firstMissing, count: fallbackCount });
            const fetched = direct?.paragraphs || [];
            if (fetched.length === 0) break;
            for (const p of fetched) {
              byIndex.set(p.index, p);
            }
            if (!byIndex.has(firstMissing)) break;
          }
        }

        cachedHwpSnapshot = {
          documentGeneration: nextGen,
          pageCount: Number(head?.pageCount || 1),
          totalParagraphs: Number(head?.totalParagraphs || 0),
          truncatedByBytes: Boolean(head?.truncatedByBytes),
          selection: sel,
          byIndex,
        };
        return cachedHwpSnapshot;
      })();
      inflightSnapshotRefresh = work;
      try {
        return await work;
      } finally {
        if (inflightSnapshotRefresh === work) inflightSnapshotRefresh = null;
      }
    }

    function buildHwpContextFromSnapshot(snap, target) {
      if (!snap) return { selection: {}, context: { doc: { paragraphs: [], selectedText: "", omittedParagraphs: 0 } } };
      const sel = target?.selection;
      const hasSel = sel
        ? true
        : Boolean(snap.selection?.hasSelection && snap.selection.text);
      const spanStart = sel ? sel.paragraphIndex : (hasSel ? snap.selection.startParagraphIndex : -1);
      const spanEnd = sel ? sel.paragraphEnd : (hasSel ? snap.selection.endParagraphIndex : -1);
      const winEnd = spanEnd >= 0 ? Math.min(snap.totalParagraphs - 1, spanEnd + HWP_SURROUNDING_WINDOW) : -1;
      const lastSent = Math.min(maxHwpParagraphIndex(snap.totalParagraphs), Math.max(MAX_CONTEXT_PARAGRAPHS - 1, winEnd));
      const count = Math.min(snap.totalParagraphs, lastSent + 1);
      const winStart = spanStart >= 0 ? Math.max(0, spanStart - HWP_SURROUNDING_WINDOW) : count;

      const paragraphs = [];
      for (let i = 0; i < count; i += 1) {
        const entry = snap.byIndex.get(i);
        const keep = i < MAX_CONTEXT_PARAGRAPHS || (i >= winStart && i <= winEnd);
        paragraphs.push(keep && snap.byIndex.has(i) ? clipCodePoints(hwpEntryText(entry), MAX_CONTEXT_TEXT_CHARS) : null);
      }
      let trimmedTail = 0;
      while (paragraphs.length > 0 && paragraphs[paragraphs.length - 1] === null) {
        paragraphs.pop();
        trimmedTail += 1;
      }

      const selectedText = sel?.selectedText
        ? String(sel.selectedText)
        : (snap.selection?.hasSelection ? clipCodePoints(snap.selection.text || "", MAX_CONTEXT_TEXT_CHARS) : "");
      const selectionPayload = sel
        ? { range: sel.range, paragraphIndex: sel.paragraphIndex, paragraphEnd: sel.paragraphEnd }
        : hasSel
          ? {
            range: "선택 텍스트 " + Math.min(Array.from(selectedText.trim()).length, 999) + "자",
            paragraphIndex: snap.selection.startParagraphIndex,
            paragraphEnd: snap.selection.endParagraphIndex,
          }
          : {};

      return {
        selection: selectionPayload,
        context: {
          doc: {
            paragraphs,
            selectedText,
            omittedParagraphs: Math.max(0, snap.totalParagraphs - count) + trimmedTail,
          },
        },
      };
    }

    function buildCompactHwpOutlineSummary(outline, styles) {
      if (!outline || typeof outline !== "object") return "";
      const clipBytes = host.__CONSORSOFFICE_COPILOT_TEXT__?.clipUtf8Bytes
        || ((t, maxB) => {
          let s = String(t || "");
          while (s.length > 0 && utf8Bytes(s) > maxB) s = s.slice(0, Math.max(0, s.length - 16));
          return s;
        });
      const lines = [];
      const total = Number(outline.totalParagraphs || 0);
      const pages = Number(outline.pageCount || 1);
      lines.push(`[HWP 개요] 문단 ${total} · 쪽 ${pages}`);
      if (Array.isArray(styles) && styles.length > 0) {
        const styleNames = styles.slice(0, 12).map((s) => (typeof s === "string" ? s : String(s?.name || s?.localName || ""))).filter(Boolean);
        if (styleNames.length > 0) lines.push(`스타일: ${styleNames.join(", ")}`);
      }
      const items = Array.isArray(outline.items) ? outline.items : [];
      for (const item of items.slice(0, 48)) {
        if (!item) continue;
        const idx = Number(item.index ?? item.paragraphIndex ?? 0);
        if (item.kind === "table" || item.rowCount !== undefined) {
          lines.push(`  [${idx}] 표 ${Number(item.rowCount) || 0}x${Number(item.colCount) || 0}`);
        } else {
          const lv = Number(item.level || 1);
          const txt = String(item.text || "").replace(/\s+/g, " ").trim().slice(0, 64);
          lines.push(`  [${idx}] H${lv} ${txt}`);
        }
        if (utf8Bytes(lines.join("\n")) >= MAX_HWP_OUTLINE_SUMMARY_BYTES - 96) break;
      }
      return clipBytes(lines.join("\n"), MAX_HWP_OUTLINE_SUMMARY_BYTES);
    }

    async function fetchHwpOutlineAndStyles(hwp) {
      if (!hwp) return { outline: null, styles: null, outlineSummary: "" };
      let outline = null;
      let styles = null;
      try {
        outline = await hwp.call("readDocumentOutline", {});
      } catch {
        outline = null;
      }
      try {
        const styleRes = await hwp.call("getStyleList", {});
        styles = Array.isArray(styleRes) ? styleRes : Array.isArray(styleRes?.styles) ? styleRes.styles : null;
      } catch {
        styles = null;
      }
      return { outline, styles, outlineSummary: buildCompactHwpOutlineSummary(outline, styles) };
    }

    async function extractHwpContextAsync(target) {
      const hwp = getEmbedHwpHost();
      const span = target?.selection
        ? { start: target.selection.paragraphIndex, end: target.selection.paragraphEnd }
        : null;
      const { outline, outlineSummary } = await fetchHwpOutlineAndStyles(hwp);
      const totalFromOutline = Number(outline?.totalParagraphs || 0);
      // Large HWP docs (> MAX_CONTEXT_PARAGRAPHS): avoid dumping 200 raw paragraphs upfront when compact outline (<1.5KB) is available.
      if (hwp && outlineSummary && totalFromOutline > MAX_CONTEXT_PARAGRAPHS && !span) {
        const headProbe = await hwp.call("readParagraphRange", { startIndex: 0, count: 1 });
        const sel = headProbe?.selection || { hasSelection: false, text: "", startParagraphIndex: 0, endParagraphIndex: 0 };
        const byIndex = new Map();
        for (const p of headProbe?.paragraphs || []) byIndex.set(p.index, p);
        if (sel.hasSelection) {
          const winStart = Math.max(0, Number(sel.startParagraphIndex || 0) - HWP_SURROUNDING_WINDOW);
          const winEnd = Math.min(totalFromOutline - 1, Number(sel.endParagraphIndex || 0) + HWP_SURROUNDING_WINDOW);
          const winRes = await hwp.call("readParagraphRange", { startIndex: winStart, count: Math.min(MAX_CONTEXT_PARAGRAPHS, Math.max(1, winEnd - winStart + 1)) });
          for (const p of winRes?.paragraphs || []) byIndex.set(p.index, p);
        }
        cachedHwpSnapshot = {
          documentGeneration: Number(headProbe?.documentGeneration ?? outline?.documentGeneration ?? 0),
          pageCount: Number(headProbe?.pageCount ?? outline?.pageCount ?? 1),
          totalParagraphs: Number(headProbe?.totalParagraphs ?? totalFromOutline),
          truncatedByBytes: false,
          selection: sel,
          byIndex,
          outlineSummary,
        };
        const selectedText = sel.hasSelection ? clipCodePoints(sel.text || "", MAX_CONTEXT_TEXT_CHARS) : "";
        return {
          selection: sel.hasSelection
            ? {
              range: "선택 텍스트 " + Math.min(Array.from(selectedText.trim()).length, 999) + "자",
              paragraphIndex: sel.startParagraphIndex,
              paragraphEnd: sel.endParagraphIndex,
            }
            : {},
          context: {
            doc: {
              paragraphs: [],
              outlineSummary,
              selectedText,
              omittedParagraphs: cachedHwpSnapshot.totalParagraphs,
            },
          },
        };
      }
      const snap = await refreshHwpSnapshot(span);
      const ctx = buildHwpContextFromSnapshot(snap, target);
      if (outlineSummary && ctx?.context?.doc) {
        ctx.context.doc.outlineSummary = outlineSummary;
      }
      return ctx;
    }

    function getHwpSelectionLabel() {
      const sel = cachedHwpSnapshot?.selection;
      if (!sel?.hasSelection || !sel.text) return "";
      const len = Array.from(String(sel.text).trim()).length;
      return len > 0 ? "선택 텍스트 " + Math.min(len, 999) + "자" : "";
    }

    function getHwpCommandTarget() {
      const sel = cachedHwpSnapshot?.selection;
      const maxIdx = maxHwpParagraphIndex(cachedHwpSnapshot?.totalParagraphs);
      if (!sel?.hasSelection || !sel.text || sel.endParagraphIndex < 0 || sel.endParagraphIndex > maxIdx) return null;
      const len = Array.from(String(sel.text).trim()).length;
      if (len === 0) return null;
      return {
        selection: {
          range: "선택 텍스트 " + Math.min(len, 999) + "자",
          paragraphIndex: sel.startParagraphIndex,
          paragraphEnd: sel.endParagraphIndex,
          selectedText: sel.text,
        },
      };
    }

    // The paragraphs a range replacement covers, held inside the document the snapshot read with dynamic totalParagraphs
    // and fail-closed sanity + per-batch caps so an oversized `endIndex` cannot spin unboundedly.
    function hwpRange(op, total) {
      const last = maxHwpParagraphIndex(total);
      const start = Number.isInteger(op.startIndex) ? Math.min(last, Math.max(0, op.startIndex)) : 0;
      const rawEnd = Number.isInteger(op.endIndex) ? Math.min(last, Math.max(start, op.endIndex)) : (total > 0 ? last : start);
      const end = Math.min(rawEnd, start + MAX_HWP_RANGE_BATCH - 1);
      return { start, end };
    }

    async function ensureHwpParagraphsCached(rawIndices) {
      const hwp = getEmbedHwpHost();
      if (!hwp) return cachedHwpSnapshot;
      if (inflightSnapshotRefresh) {
        try { await inflightSnapshotRefresh; } catch { /* ignore */ }
      }
      if (!cachedHwpSnapshot) await refreshHwpSnapshot();
      const snap = cachedHwpSnapshot;
      if (!snap) return null;
      const maxIdx = maxHwpParagraphIndex(snap.totalParagraphs);
      const missing = [];
      const seen = new Set();
      for (const raw of Array.isArray(rawIndices) ? rawIndices : []) {
        const idx = Number(raw);
        if (!Number.isInteger(idx) || idx < 0 || idx > maxIdx) continue;
        if (snap.byIndex.has(idx) || seen.has(idx)) continue;
        seen.add(idx);
        missing.push(idx);
        if (missing.length >= MAX_HWP_ITEMS) break;
      }
      if (missing.length === 0) return snap;
      missing.sort((a, b) => a - b);

      let cursor = 0;
      while (cursor < missing.length) {
        const startIndex = missing[cursor];
        let endIndex = startIndex;
        while (cursor + 1 < missing.length && missing[cursor + 1] - startIndex < MAX_CONTEXT_PARAGRAPHS) {
          cursor += 1;
          endIndex = missing[cursor];
        }
        cursor += 1;
        const count = Math.min(MAX_CONTEXT_PARAGRAPHS, Math.max(1, endIndex - startIndex + 1));
        const key = `${startIndex}:${count}`;
        let promise = inflightParagraphFetches.get(key);
        if (!promise) {
          promise = Promise.resolve(hwp.call("readParagraphRange", { startIndex, count })).finally(() => {
            inflightParagraphFetches.delete(key);
          });
          inflightParagraphFetches.set(key, promise);
        }
        const res = await promise;
        for (const p of res?.paragraphs || []) {
          snap.byIndex.set(p.index, p);
        }
      }
      return snap;
    }

    function collectHwpTargetIndices(operations) {
      const total = cachedHwpSnapshot?.totalParagraphs || 0;
      const indices = [];
      for (const op of Array.isArray(operations) ? operations : []) {
        if (!op || typeof op !== "object") continue;
        const kind = String(op.op || op.type || op.kind || "").trim();
        if (kind === "doc.replace_span" || kind === "doc.format_span" || kind === "doc.format_paragraph" || kind === "doc.table" || kind === "doc.table_patch_rows") {
          const idx = Number(op.index);
          if (Number.isInteger(idx) && idx >= 0) indices.push(idx);
        } else if (kind === "doc.suggest_redline" || kind === "doc.add_comment") {
          const idx = Number(op.paragraphIndex ?? op.index);
          if (Number.isInteger(idx) && idx >= 0) indices.push(idx);
        } else if (kind === "doc.replace_paragraphs" && Array.isArray(op.replacements)) {
          for (const rep of op.replacements.slice(0, MAX_HWP_ITEMS)) {
            const idx = Number(rep?.index);
            if (Number.isInteger(idx) && idx >= 0) indices.push(idx);
          }
        } else if (kind === "doc.replace_paragraphs") {
          const { start, end } = hwpRange(op, total);
          for (let i = start; i <= end; i += 1) indices.push(i);
        }
      }
      return indices;
    }

    async function prefetchHwpBeforeForOps(operations) {
      const indices = collectHwpTargetIndices(operations);
      if (indices.length === 0) return cachedHwpSnapshot;
      return ensureHwpParagraphsCached(indices);
    }

    function hydrateMissingHwpBeforeAsync(indices, entry, computeUpdated) {
      if (!getEmbedHwpHost() || !cachedHwpSnapshot) return;
      const missing = indices.filter((idx) => Number.isInteger(idx) && idx >= 0 && !cachedHwpSnapshot.byIndex.has(idx));
      if (missing.length === 0) return;
      void ensureHwpParagraphsCached(missing)
        .then((snap) => {
          if (!snap) return;
          const updated = computeUpdated(snap.byIndex);
          if (!updated) return;
          entry.before = updated.before;
          if (updated.after !== undefined) entry.after = updated.after;
          const diffFn = host.__CONSORSOFFICE_COPILOT_DIFF__?.diffSegments;
          if (typeof diffFn === "function" && (entry.kind === "replace" || entry.kind === "insert")) {
            entry.segments = diffFn(clipCodePoints(String(entry.before ?? ""), 600), clipCodePoints(String(entry.after ?? ""), 600));
          }
          entry.onBeforeHydrated?.(entry);
          deps.onHwpDiffHydrated?.(entry);
        })
        .catch(() => {});
    }

    function hwpEntries(op, entries, change) {
      const kind = String(op.op || op.type || op.kind || "");
      const byIndex = cachedHwpSnapshot?.byIndex || new Map();
      const total = cachedHwpSnapshot?.totalParagraphs || 0;
      if (kind === "doc.replace_span") {
        const idx = Number(op?.index);
        if (!Number.isInteger(idx) || idx < 0) return;
        const before = byIndex.get(idx)?.text ?? "";
        const search = String(op?.search ?? "");
        const replace = plainTextFromDocItem(String(op?.replace ?? ""));
        const at = search ? before.indexOf(search) : -1;
        const after = at >= 0 ? before.slice(0, at) + replace + before.slice(at + search.length) : replace;
        const entry = change(idx < total ? "replace" : "insert", "문단 " + (idx + 1), before, after, { module: "HWP", paragraphIndex: idx }, { op, hwpIndex: idx });
        entries.push(entry);
        if (!byIndex.has(idx)) {
          hydrateMissingHwpBeforeAsync([idx], entry, (map) => {
            const nextBefore = map.get(idx)?.text ?? "";
            const pos = search ? nextBefore.indexOf(search) : -1;
            const nextAfter = pos >= 0 ? nextBefore.slice(0, pos) + replace + nextBefore.slice(pos + search.length) : replace;
            return { before: nextBefore, after: nextAfter };
          });
        }
        return;
      }
      if (kind === "doc.suggest_redline") {
        const idx = Number(op?.paragraphIndex ?? op?.index);
        if (!Number.isInteger(idx) || idx < 0) return;
        const before = byIndex.get(idx)?.text ?? "";
        const targetSpan = String(op?.targetSpan ?? op?.target_span ?? "");
        const replacement = plainTextFromDocItem(String(op?.replacement ?? ""));
        const at = targetSpan ? before.indexOf(targetSpan) : -1;
        const after = at >= 0 ? before.slice(0, at) + replacement + before.slice(at + targetSpan.length) : replacement;
        const rationale = String(op?.rationaleComment ?? op?.rationale_comment ?? "").trim();
        const label = rationale ? `문단 ${idx + 1} · 변경 제안` : `문단 ${idx + 1}`;
        const entry = change("replace", label, before, after, { module: "HWP", paragraphIndex: idx }, { op, hwpIndex: idx, redline: true });
        entries.push(entry);
        if (!byIndex.has(idx)) {
          hydrateMissingHwpBeforeAsync([idx], entry, (map) => {
            const nextBefore = map.get(idx)?.text ?? "";
            const pos = targetSpan ? nextBefore.indexOf(targetSpan) : -1;
            const nextAfter = pos >= 0 ? nextBefore.slice(0, pos) + replacement + nextBefore.slice(pos + targetSpan.length) : replacement;
            return { before: nextBefore, after: nextAfter };
          });
        }
        return;
      }
      if (kind === "doc.add_comment") {
        const idx = Number(op?.paragraphIndex ?? op?.index);
        if (!Number.isInteger(idx) || idx < 0) return;
        const targetSpan = String(op?.targetSpan ?? op?.target_span ?? "");
        const commentText = String(op?.text ?? op?.comment ?? "");
        entries.push(change("format", `문단 ${idx + 1} 메모`, targetSpan, commentText, { module: "HWP", paragraphIndex: idx }, { op, hwpIndex: idx }));
        return;
      }
      if (kind === "doc.update_header_footer") {
        const slot = String(op?.part || op?.target || "header").trim().toLowerCase() === "footer" ? "바닥글" : "머리글";
        entries.push(change("replace", `HWP ${slot}`, "", String(op?.text ?? ""), { module: "HWP", paragraphIndex: 0 }, { op, hwpIndex: 0 }));
        return;
      }
      if (kind === "doc.add_footnote") {
        const idx = Number(op?.paragraphIndex ?? op?.index ?? 0);
        if (!Number.isInteger(idx) || idx < 0) return;
        entries.push(change("insert", `문단 ${idx + 1} 각주`, "", String(op?.text ?? ""), { module: "HWP", paragraphIndex: idx }, { op, hwpIndex: idx }));
        return;
      }
      if (kind === "hwp.fill_template_fields") {
        const rawFields = Array.isArray(op?.fields)
          ? op.fields
          : (op?.fields && typeof op.fields === "object"
            ? Object.entries(op.fields).map(([name, value]) => ({ name, value }))
            : []);
        const buildFieldPreviewState = (fieldMap, hasKnownFields) => {
          const rows = rawFields.map((f) => {
            const name = String(f?.name ?? f?.field ?? f?.key ?? "").trim();
            const after = String(f?.value ?? f?.text ?? "");
            const known = hasKnownFields && fieldMap && Object.hasOwn(fieldMap, name);
            const before = known ? String(fieldMap[name] ?? "") : "";
            const missing = Boolean(hasKnownFields && name && !known);
            return { name, before, after, missing };
          });
          const missingFields = rows.filter((r) => r.missing).map((r) => r.name);
          const beforeText = rows.slice(0, 8).map((r) => `${r.name}: ${r.before}`).join("\n");
          const afterText = rows.slice(0, 8).map((r) => `${r.name}: ${r.after}`).join("\n");
          const missingWarning = missingFields.length > 0
            ? `문서에 없는 필드 ${missingFields.length}건: ${missingFields.join(", ")}`
            : "";
          return { rows, missingFields, beforeText, afterText, missingWarning };
        };
        const hasCached = Boolean(
          cachedHwpFields
          && (!cachedHwpSnapshot || cachedHwpFields.documentGeneration === cachedHwpSnapshot.documentGeneration || cachedHwpFields.fields.length > 0),
        );
        const initial = buildFieldPreviewState(cachedHwpFields?.fieldMap || null, hasCached);
        const entry = change(
          "replace",
          `양식 필드 채우기 (${rawFields.length}건)`,
          initial.beforeText,
          initial.afterText,
          { module: "HWP", paragraphIndex: 0 },
          {
            op,
            hwpIndex: 0,
            before: initial.beforeText,
            after: initial.afterText,
            templateFields: initial.rows,
            missingFields: initial.missingFields,
            missingWarning: initial.missingWarning,
          },
        );
        entries.push(entry);
        if (!hasCached && getEmbedHwpHost()) {
          void readHwpFieldsTool()
            .then((res) => {
              if (!res || !res.fieldMap) return;
              const hydrated = buildFieldPreviewState(res.fieldMap, true);
              entry.before = hydrated.beforeText;
              entry.after = hydrated.afterText;
              entry.templateFields = hydrated.rows;
              entry.missingFields = hydrated.missingFields;
              entry.missingWarning = hydrated.missingWarning;
              const diffFn = host.__CONSORSOFFICE_COPILOT_DIFF__?.diffSegments;
              if (typeof diffFn === "function") {
                entry.segments = diffFn(clipCodePoints(hydrated.beforeText, 600), clipCodePoints(hydrated.afterText, 600));
              }
              entry.onBeforeHydrated?.(entry);
              deps.onHwpDiffHydrated?.(entry);
            })
            .catch(() => {});
        }
        return;
      }
      if (kind === "doc.format_span" || kind === "doc.format_paragraph") {
        const idx = Number(op?.index);
        if (!Number.isInteger(idx) || idx < 0) return;
        const before = byIndex.get(idx)?.text ?? "";
        const isChar = kind === "doc.format_span";
        const label = isChar ? "문단 " + (idx + 1) + " 글자 서식" : "문단 " + (idx + 1) + " 문단 서식";
        const summary = isChar
          ? summarizeHwpCharFormat(op?.format)
          : summarizeHwpParaFormat(op?.format || op?.paragraphFormat);
        const entry = change("format", label, before, summary || before, { module: "HWP", paragraphIndex: idx }, { op, hwpIndex: idx });
        entries.push(entry);
        if (!byIndex.has(idx)) {
          hydrateMissingHwpBeforeAsync([idx], entry, (map) => {
            const nextBefore = map.get(idx)?.text ?? "";
            return { before: nextBefore, after: summary || nextBefore };
          });
        }
        return;
      }
      if (kind === "doc.table") {
        const idx = Number(op?.index);
        if (!Number.isInteger(idx) || idx < 0) return;
        const action = String(op?.action || "create");
        const entry = byIndex.get(idx);
        const tables = Array.isArray(entry?.tables) ? entry.tables : [];
        const control = Number(op?.controlIndex ?? 0);
        const table = tables.find((t) => Number(t?.controlIndex) === control) || tables[0] || null;
        const labelAction = {
          create: "표 만들기",
          replace_cell: "표 셀 편집",
          format_cell: "표 셀 서식",
          insert_row: "표 줄 추가",
          delete_row: "표 줄 삭제",
          insert_column: "표 칸 추가",
          delete_column: "표 칸 삭제",
          merge_cells: "셀 합치기",
          split_cell: "셀 나누기",
        }[action] || "표 편집";
        const label = "문단 " + (idx + 1) + " " + labelAction;
        if (action === "replace_cell") {
          const cell = Array.isArray(table?.cells)
            ? table.cells.find((c) => (op.cellIndex !== undefined ? Number(c.cellIndex) === Number(op.cellIndex) : Number(c.row) === Number(op.row) && Number(c.col) === Number(op.col)))
            : null;
          const before = String(cell?.text ?? "");
          const after = Array.isArray(op?.paragraphs)
            ? op.paragraphs.map((item) => plainTextFromDocItem(item)).join("\n")
            : plainTextFromDocItem(String(op?.text ?? ""));
          entries.push(change(before ? "replace" : "insert", label, before, after, { module: "HWP", paragraphIndex: idx }, { op, hwpIndex: idx }));
          return;
        }
        if (action === "create") {
          const rows = Array.isArray(op?.cells) ? op.cells : [];
          const summary = rows.slice(0, 4).map((row) => (Array.isArray(row) ? row.map((cell) => plainTextFromDocItem(String(cell ?? ""))).join(" | ") : "")).join("\n");
          entries.push(change("insert", label, "", summary, { module: "HWP", paragraphIndex: idx }, { op, hwpIndex: idx }));
          return;
        }
        entries.push(change("format", label, "", summarizeHwpTableAction(action, op), { module: "HWP", paragraphIndex: idx }, { op, hwpIndex: idx }));
        return;
      }
      if (kind === "doc.table_patch_rows") {
        const idx = Number(op?.index);
        if (!Number.isInteger(idx) || idx < 0) return;
        const controlIndex = Math.max(0, Number(op?.controlIndex ?? op?.tableIndex ?? 0) || 0);
        const rows = Array.isArray(op?.rows) ? op.rows : [];
        const startRow = Math.max(0, Number(op?.startRow) || 0);
        const formatRowLine = (rowNum, cells) => `[행 ${rowNum + 1}] ${(Array.isArray(cells) ? cells : []).map((c) => plainTextFromDocItem(String(c ?? ""))).join(" | ")}`;
        const afterSummary = rows.slice(0, 8).map((r, offset) => formatRowLine(startRow + offset, r)).join("\n");
        const entry = change(
          "replace",
          `문단 ${idx + 1} 표 행 패치 (${rows.length}행, 시작 ${startRow + 1}행)`,
          "",
          afterSummary,
          { module: "HWP", paragraphIndex: idx },
          { op, hwpIndex: idx, before: "", after: afterSummary },
        );
        entries.push(entry);
        if (getEmbedHwpHost() && rows.length > 0) {
          void readHwpTableRowsTool({
            index: idx,
            controlIndex,
            startRow,
            rowCount: Math.max(1, Math.min(8, rows.length)),
          })
            .then((res) => {
              const existingRows = Array.isArray(res?.rows) ? res.rows : [];
              if (existingRows.length === 0) return;
              const byRow = new Map();
              for (const r of existingRows) {
                const rn = Number(r?.row);
                if (Number.isInteger(rn) && rn >= 0) byRow.set(rn, Array.isArray(r?.cells) ? r.cells : []);
              }
              const beforeSummary = rows.slice(0, 8).map((_r, offset) => {
                const rn = startRow + offset;
                return formatRowLine(rn, byRow.get(rn) || []);
              }).join("\n");
              entry.before = beforeSummary;
              const diffFn = host.__CONSORSOFFICE_COPILOT_DIFF__?.diffSegments;
              if (typeof diffFn === "function") {
                entry.segments = diffFn(clipCodePoints(beforeSummary, 600), clipCodePoints(afterSummary, 600));
              }
              entry.onBeforeHydrated?.(entry);
              deps.onHwpDiffHydrated?.(entry);
            })
            .catch(() => {});
        }
        return;
      }
      if (kind === "doc.replace_paragraphs" && Array.isArray(op.replacements)) {
        for (const rep of op.replacements.slice(0, MAX_HWP_ITEMS)) {
          const idx = Number(rep?.index);
          if (!Number.isInteger(idx) || idx < 0) continue;
          const before = byIndex.get(idx)?.text ?? "";
          const after = plainTextFromDocItem(String(rep?.text ?? ""));
          const entry = change(idx < total ? "replace" : "insert", "문단 " + (idx + 1), before, after, { module: "HWP", paragraphIndex: idx }, { op: { ...op, replacements: [rep] }, hwpIndex: idx });
          entries.push(entry);
          if (!byIndex.has(idx)) {
            hydrateMissingHwpBeforeAsync([idx], entry, (map) => ({ before: map.get(idx)?.text ?? "", after }));
          }
        }
        return;
      }
      const items = Array.isArray(op.blocks) ? op.blocks : Array.isArray(op.paragraphs) ? op.paragraphs : op.text !== undefined ? [String(op.text)] : [];
      const afterText = items.slice(0, MAX_HWP_ITEMS).map(plainTextFromDocItem).join("\n");
      if (kind === "doc.replace_paragraphs") {
        const { start, end } = hwpRange(op, total);
        const beforeParts = [];
        const rangeIndices = [];
        for (let i = start; i <= end; i += 1) {
          beforeParts.push(byIndex.get(i)?.text ?? "");
          rangeIndices.push(i);
        }
        const entry = change("replace", "문단 " + (start + 1) + (end > start ? "~" + (end + 1) : ""), beforeParts.join("\n"), afterText, { module: "HWP", paragraphIndex: start }, { op, hwpIndex: start, hwpEnd: end });
        entries.push(entry);
        if (rangeIndices.some((i) => !byIndex.has(i))) {
          hydrateMissingHwpBeforeAsync(rangeIndices, entry, (map) => ({
            before: rangeIndices.map((i) => map.get(i)?.text ?? "").join("\n"),
            after: afterText,
          }));
        }
        return;
      }
      entries.push(change("insert", "문서 끝에 추가", "", afterText, { module: "HWP", paragraphIndex: Math.max(0, total - 1) }, { op, hwpAppend: true }));
    }

    function hwpFingerprint() {
      if (!cachedHwpSnapshot) return "hwp:unloaded";
      return `hwp:${cachedHwpSnapshot.documentGeneration}:${cachedHwpSnapshot.totalParagraphs}`;
    }

    async function verifyHwpFingerprintAsync(expectedFp) {
      const hwp = getEmbedHwpHost();
      if (!hwp) return false;
      const state = await hwp.call("readParagraphRange", { startIndex: 0, count: 1 });
      const actual = `hwp:${Number(state?.documentGeneration || 0)}:${Number(state?.totalParagraphs || 0)}`;
      return actual === expectedFp;
    }

    async function callHwpBridgeMethod(hwp, method, params) {
      if (typeof hwp?.supportsMethod === "function" && !hwp.supportsMethod(method)) {
        throw makeUnsupportedBridgeError(method);
      }
      try {
        return await hwp.call(method, params);
      } catch (err) {
        if (err?.code === "HWP_BRIDGE_UNSUPPORTED_METHOD") throw err;
        if (isUnsupportedBridgeError(err)) throw makeUnsupportedBridgeError(method, err);
        throw err;
      }
    }

    async function applyHwpOperations(operations) {
      const hwp = getEmbedHwpHost();
      if (!hwp) throw new Error("HWP 편집기가 아직 준비되지 않았습니다.");
      if (!Array.isArray(operations) || operations.length > MAX_HWP_OPERATIONS) {
        throw new Error("코파일럿 작업 개수가 허용 상한(" + MAX_HWP_OPERATIONS + "개)을 초과했습니다.");
      }
      const maxIdx = maxHwpParagraphIndex(cachedHwpSnapshot?.totalParagraphs);
      const steps = [];
      const directCalls = [];
      const locations = [];

      for (const op of operations) {
        const kind = String(op?.op || op?.type || op?.kind || "").trim();
        const listed = Array.isArray(op?.replacements) ? op.replacements : Array.isArray(op?.blocks) ? op.blocks : Array.isArray(op?.paragraphs) ? op.paragraphs : [];
        if (listed.length > MAX_HWP_ITEMS) {
          throw new Error("코파일럿 문단 개수가 허용 상한(" + MAX_HWP_ITEMS + "개)을 초과했습니다.");
        }
        if (kind === "doc.replace_span") {
          const idx = Number(op?.index);
          if (!Number.isInteger(idx) || idx < 0 || idx > maxIdx) throw new Error("HWP 부분 교체 대상 문단 번호가 올바르지 않습니다.");
          const search = plainTextFromDocItem(String(op?.search ?? ""));
          const replace = hwpRichTextFromDocItem(String(op?.replace ?? ""));
          steps.push({ kind: "replace_span", index: idx, search, replace });
          locations.push({ module: "HWP", label: "문단 " + (idx + 1), paragraphIndex: idx });
        } else if (kind === "doc.suggest_redline") {
          const idx = Number(op?.paragraphIndex ?? op?.index);
          if (!Number.isInteger(idx) || idx < 0 || idx > maxIdx) throw new Error("HWP 변경 제안 대상 문단 번호가 올바르지 않습니다.");
          const targetSpan = plainTextFromDocItem(String(op?.targetSpan ?? op?.target_span ?? ""));
          if (!targetSpan.trim()) throw new Error("HWP 변경 제안 대상 문구(targetSpan)는 비어 있을 수 없습니다.");
          const replacement = hwpRichTextFromDocItem(String(op?.replacement ?? ""));
          const rationaleComment = clipUtf8(String(op?.rationaleComment ?? op?.rationale_comment ?? "").trim(), MAX_HWP_COMMENT_BYTES);
          const author = op?.author ? clipUtf8(String(op.author).trim(), MAX_HWP_AUTHOR_BYTES) : undefined;
          directCalls.push({
            method: "suggestRedline",
            params: {
              paragraphIndex: idx,
              targetSpan,
              replacement,
              ...(rationaleComment ? { rationaleComment } : {}),
              ...(author ? { author } : {}),
            },
          });
          locations.push({ module: "HWP", label: "문단 " + (idx + 1), paragraphIndex: idx });
        } else if (kind === "doc.add_comment") {
          const idx = Number(op?.paragraphIndex ?? op?.index);
          if (!Number.isInteger(idx) || idx < 0 || idx > maxIdx) throw new Error("HWP 메모 대상 문단 번호가 올바르지 않습니다.");
          const targetSpan = plainTextFromDocItem(String(op?.targetSpan ?? op?.target_span ?? ""));
          const text = clipUtf8(String(op?.text ?? op?.comment ?? "").trim(), MAX_HWP_COMMENT_BYTES);
          if (!targetSpan.trim()) throw new Error("HWP 메모 대상 문구(targetSpan)는 비어 있을 수 없습니다.");
          if (!text) throw new Error("HWP 메모 본문(text)은 비어 있을 수 없습니다.");
          const author = op?.author ? clipUtf8(String(op.author).trim(), MAX_HWP_AUTHOR_BYTES) : undefined;
          directCalls.push({
            method: "addComment",
            params: {
              paragraphIndex: idx,
              targetSpan,
              text,
              ...(author ? { author } : {}),
            },
          });
          locations.push({ module: "HWP", label: "문단 " + (idx + 1) + " 메모", paragraphIndex: idx });
        } else if (kind === "hwp.fill_template_fields") {
          const fields = normalizeTemplateFields(op?.fields);
          const fieldCount = Object.keys(fields).length;
          directCalls.push({
            method: "fillTemplateFields",
            params: { fields },
          });
          locations.push({ module: "HWP", label: `양식 필드 채우기 (${fieldCount}건)`, paragraphIndex: 0 });
        } else if (kind === "doc.update_header_footer") {
          const target = String(op?.part || op?.target || "header").trim().toLowerCase() === "footer" ? "footer" : "header";
          const text = clipUtf8(String(op?.text ?? ""), MAX_HWP_COMMENT_BYTES);
          directCalls.push({ method: "updateHeaderFooter", params: { target, part: target, text } });
          locations.push({ module: "HWP", label: target === "footer" ? "바닥글" : "머리글", paragraphIndex: 0 });
        } else if (kind === "doc.add_footnote") {
          const idx = Number(op?.paragraphIndex ?? op?.index ?? 0);
          if (!Number.isInteger(idx) || idx < 0 || idx > maxIdx) throw new Error("HWP 각주 대상 문단 번호가 올바르지 않습니다.");
          const text = clipUtf8(String(op?.text ?? "").trim(), MAX_HWP_COMMENT_BYTES);
          if (!text) throw new Error("HWP 각주 본문(text)은 비어 있을 수 없습니다.");
          directCalls.push({ method: "addFootnote", params: { paragraphIndex: idx, text } });
          locations.push({ module: "HWP", label: `문단 ${idx + 1} 각주`, paragraphIndex: idx });
        } else if (kind === "doc.replace_paragraphs" && Array.isArray(op.replacements)) {
          if (op.replacements.length > MAX_HWP_ITEMS) {
            throw new Error("코파일럿 문단 개수가 허용 상한(" + MAX_HWP_ITEMS + "개)을 초과했습니다.");
          }
          const replacements = op.replacements.map((r) => {
            const idx = Number(r?.index);
            if (!Number.isInteger(idx) || idx < 0 || idx > maxIdx) {
              throw new Error("HWP 문단 교체 대상 문단 번호가 올바르지 않습니다.");
            }
            locations.push({ module: "HWP", label: "문단 " + (idx + 1), paragraphIndex: idx });
            return { index: idx, text: hwpRichTextFromDocItem(r?.text) };
          });
          steps.push({ kind: "replace_paragraphs", replacements });
        } else if (kind === "doc.replace_paragraphs") {
          const items = Array.isArray(op.blocks) ? op.blocks : Array.isArray(op.paragraphs) ? op.paragraphs : [String(op.text ?? "")];
          const { start: startIndex, end: endIndex } = hwpRange(op, cachedHwpSnapshot?.totalParagraphs || 0);
          if (items.some(hwpHasStructuralBlock)) {
            steps.push({ kind: "replace_blocks", startIndex, endIndex, blocks: items.map(hwpBlockSpecOf) });
          } else {
            steps.push({ kind: "replace_range", startIndex, endIndex, texts: items.map(hwpRichTextFromDocItem) });
          }
          locations.push({ module: "HWP", label: "문단 " + (startIndex + 1) + (endIndex > startIndex ? "~" + (endIndex + 1) : ""), paragraphIndex: startIndex });
        } else if (kind === "doc.append") {
          const items = Array.isArray(op.blocks) ? op.blocks : Array.isArray(op.paragraphs) ? op.paragraphs : [String(op.text ?? "")];
          if (items.some(hwpHasStructuralBlock)) {
            steps.push({ kind: "append_blocks", blocks: items.map(hwpBlockSpecOf) });
          } else {
            steps.push({ kind: "append", texts: items.map(hwpRichTextFromDocItem) });
          }
        } else if (kind === "doc.insert_below" && Array.isArray(op.inserts)) {
          // 아래에 삽입: 문단마다 한 단계. 번호가 큰 문단부터 넣어 앞 번호가 밀리지 않게 한다. 같은 문단 아래 글은 순서대로 모은다.
          const byAnchor = new Map();
          for (const entry of op.inserts) {
            const texts = byAnchor.get(entry.after) || [];
            for (const item of entry.blocks) texts.push(entry.plain ? String(item) : hwpRichTextFromDocItem(item));
            byAnchor.set(entry.after, texts);
          }
          for (const [index, texts] of [...byAnchor].sort((a, b) => b[0] - a[0])) {
            steps.push({ kind: "insert_after", index, texts });
            locations.push({ module: "HWP", label: "문단 " + (index + 2), paragraphIndex: index + 1 });
          }
        } else if (kind === "doc.format_span") {
          const idx = Number(op?.index);
          if (!Number.isInteger(idx) || idx < 0 || idx > maxIdx) throw new Error("HWP 글자 서식 대상 문단 번호가 올바르지 않습니다.");
          if (!op?.format || typeof op.format !== "object" || Array.isArray(op.format)) {
            throw new Error("HWP 글자 서식 속성이 올바르지 않습니다.");
          }
          const step = { kind: "format_span", index: idx, format: op.format };
          if (op.search !== undefined) {
            step.search = plainTextFromDocItem(String(op.search));
            if (op.occurrence !== undefined) step.occurrence = Number(op.occurrence);
          } else {
            step.start = Number(op.start);
            step.end = Number(op.end);
          }
          steps.push(step);
          locations.push({ module: "HWP", label: "문단 " + (idx + 1), paragraphIndex: idx });
        } else if (kind === "doc.format_paragraph") {
          const idx = Number(op?.index);
          if (!Number.isInteger(idx) || idx < 0 || idx > maxIdx) throw new Error("HWP 문단 서식 대상 문단 번호가 올바르지 않습니다.");
          if (!op?.format || typeof op.format !== "object" || Array.isArray(op.format)) {
            throw new Error("HWP 문단 서식 속성이 올바르지 않습니다.");
          }
          steps.push({ kind: "format_paragraph", index: idx, format: op.format });
          locations.push({ module: "HWP", label: "문단 " + (idx + 1), paragraphIndex: idx });
        } else if (kind === "doc.table") {
          const idx = Number(op?.index);
          if (!Number.isInteger(idx) || idx < 0 || idx > maxIdx) throw new Error("HWP 표 편집 대상 문단 번호가 올바르지 않습니다.");
          const { step } = hwpTableStep(op, idx);
          steps.push(step);
          const action = String(op?.action || "create").trim();
          const label = action === "create" ? "표 만들기" : "표 편집";
          locations.push({ module: "HWP", label: `${label} (문단 ${idx + 1})`, paragraphIndex: idx });
        } else if (kind === "doc.table_patch_rows") {
          const idx = Number(op?.index);
          if (!Number.isInteger(idx) || idx < 0 || idx > maxIdx) throw new Error("HWP 표 행 패치 대상 문단 번호가 올바르지 않습니다.");
          const rawRows = Array.isArray(op?.rows) ? op.rows : [];
          if (rawRows.length === 0 || rawRows.length > MAX_HWP_TABLE_PATCH_ROWS) {
            throw new Error("HWP 표 행 패치 행 수가 허용 상한(1~256행)을 벗어났습니다.");
          }
          const controlIndex = Number.isInteger(Number(op?.controlIndex)) && Number(op.controlIndex) >= 0 ? Number(op.controlIndex) : 0;
          const startRow = Number.isInteger(Number(op?.startRow)) && Number(op.startRow) >= 0 ? Number(op.startRow) : 0;
          let cellCount = 0;
          let totalBytes = 0;
          const rowSpecs = rawRows.map((rowArr, offset) => {
            if (!Array.isArray(rowArr) || rowArr.length === 0) {
              throw new Error("HWP 표 행 패치의 각 행은 비어 있지 않은 문자열 배열이어야 합니다.");
            }
            const cells = rowArr.map((cell) => {
              const s = plainTextFromDocItem(String(cell ?? ""));
              cellCount += 1;
              if (cellCount > MAX_HWP_TABLE_PATCH_CELLS) {
                throw new Error("HWP 표 행 패치 셀 수가 허용 상한(4,096셀)을 초과했습니다.");
              }
              totalBytes += utf8Bytes(s);
              if (totalBytes > MAX_HWP_TABLE_PATCH_BYTES) {
                throw new Error("HWP 표 행 패치 바이트가 허용 상한(256KiB)을 초과했습니다.");
              }
              return s;
            });
            return { row: startRow + offset, cells };
          });
          // Multi-page layout preservation lint: enforce treatAsChar=false, repeatHeader=true, pageBreak='cell' when preserveLayout !== false.
          const preserveMultiPageLayout = op?.preserveLayout !== false;
          steps.push({
            kind: "table_patch_rows",
            index: idx,
            controlIndex,
            rows: rowSpecs,
            preserveMultiPageLayout,
          });
          locations.push({ module: "HWP", label: `표 행 패치 (문단 ${idx + 1}, ${rowSpecs.length}행)`, paragraphIndex: idx });
        } else {
          throw new Error("HWP 편집기에서 지원하지 않는 코파일럿 작업입니다: " + kind);
        }
      }

      let expectedDocumentGeneration = cachedHwpSnapshot ? cachedHwpSnapshot.documentGeneration : undefined;
      let lastRes = null;
      let undoSteps = 0;
      if (steps.length > 0) {
        lastRes = await hwp.call("applyCopilotEdits", {
          ...(expectedDocumentGeneration !== undefined ? { expectedDocumentGeneration } : {}),
          steps,
        });
        undoSteps += 1;
        if (Number.isFinite(Number(lastRes?.documentGeneration))) {
          expectedDocumentGeneration = Number(lastRes.documentGeneration);
        }
      }
      for (const item of directCalls) {
        lastRes = await callHwpBridgeMethod(hwp, item.method, {
          ...(expectedDocumentGeneration !== undefined ? { expectedDocumentGeneration } : {}),
          ...item.params,
        });
        undoSteps += 1;
        if (Number.isFinite(Number(lastRes?.documentGeneration))) {
          expectedDocumentGeneration = Number(lastRes.documentGeneration);
        }
      }
      await refreshHwpSnapshot();
      if (locations.length === 0 && lastRes?.focusTarget) {
        const gIdx = Number(lastRes.focusTarget.globalIndex || 0);
        locations.push({ module: "HWP", label: "문단 " + (gIdx + 1), paragraphIndex: gIdx });
      }
      return {
        applied: true,
        locations,
        undoSteps: Math.max(1, undoSteps),
        afterDocumentGeneration: Number(lastRes?.documentGeneration || cachedHwpSnapshot?.documentGeneration || 0),
      };
    }

    function canUndoHwpSync(expectedAfterGeneration) {
      if (!getEmbedHwpHost() || !cachedHwpSnapshot) return false;
      return cachedHwpSnapshot.documentGeneration === expectedAfterGeneration;
    }

    async function canUndoHwpTurnAsync(expectedAfterGeneration) {
      const hwp = getEmbedHwpHost();
      if (!hwp) return false;
      const state = await hwp.call("readParagraphRange", { startIndex: 0, count: 1 });
      return Number(state?.documentGeneration || -1) === expectedAfterGeneration;
    }

    async function undoHwpTurn(expectedAfterGeneration, undoSteps = 1) {
      const hwp = getEmbedHwpHost();
      if (!hwp) return false;
      const steps = Number.isInteger(undoSteps) && undoSteps > 0 ? Math.min(undoSteps, MAX_HWP_OPERATIONS) : 1;
      if (!(await canUndoHwpTurnAsync(expectedAfterGeneration))) return false;
      for (let i = 0; i < steps; i += 1) {
        await hwp.call("automation.execute", { id: "edit:undo" });
      }
      await refreshHwpSnapshot();
      return true;
    }

    // Resolves to the editor's `{ focused, page }`: the editor refuses (`focused: false`) a paragraph it has no caret place for.
    const focusHwpParagraph = (hwp, entry) => hwp.call("focusTarget", {
      target: {
        kind: "body_paragraph",
        section: entry.section,
        paragraph: entry.paragraph,
        charOffset: 0,
        length: Array.from(entry.text || "").length,
      },
    });

    async function locateHwpTarget(loc) {
      const hwp = getEmbedHwpHost();
      if (!hwp) return false;
      let idx = Number.isInteger(loc.paragraphIndex) ? loc.paragraphIndex : 0;
      const snap = cachedHwpSnapshot || (await refreshHwpSnapshot({ start: idx, end: idx }));
      if (Number.isInteger(loc.tableIndex) && loc.tableIndex >= 0 && snap?.byIndex) {
        let seen = 0;
        const keys = Array.from(snap.byIndex.keys()).sort((a, b) => a - b);
        for (const k of keys) {
          const item = snap.byIndex.get(k);
          const count = Array.isArray(item?.tables) ? item.tables.length : 0;
          if (count > 0) {
            if (loc.tableIndex < seen + count) {
              idx = k;
              break;
            }
            seen += count;
          }
        }
      }
      let entry = snap?.byIndex?.get(idx);
      if (!entry) {
        const single = await hwp.call("readParagraphRange", { startIndex: idx, count: 1 });
        entry = single?.paragraphs?.[0];
      }
      if (!entry) return false;
      await focusHwpParagraph(hwp, entry);
      return true;
    }

    // 연출(PD-387)이 쓰는 HWP 쪽 도움: 편집기 iframe 요소와, 대상 문단의 셸 화면 사각형(`index`는 문단 번호 또는 `"end"`).
    // 편집기를 그 문단으로 옮긴 뒤(`focusTarget`이 이미 문단 선택 띠를 그린다) 읽기 전용 `getCaretRect`로 캐럿 상자를 받고 iframe 위치를 더한다.
    // 문단이 읽어 둔 범위 밖이거나 편집기가 조회를 모르면 `null`이고, 연출은 편집기 가운데를 가리킨다.
    // rhwp의 문단 선택 띠와 겹치는 우측 320px 이중 파란 띠를 피하기 위해 캐럿 폭 자체만 돌려준다.
    const getHwpFrame = () => getEmbedHwpHost()?.getFrame?.() ?? null;
    const hwpEntryAt = (index) => cachedHwpSnapshot?.byIndex?.get(index === "end" ? (cachedHwpSnapshot.totalParagraphs || 0) - 1 : index) || null;
    const frameCaretRect = (frame, caret) => {
      if (!caret?.visible) return null;
      const origin = frame.getBoundingClientRect();
      const left = origin.left + caret.left;
      const width = Math.max(2, Math.min(Math.round(Number(caret.width) || 2), Math.max(2, origin.right - left - 2)));
      return { left, top: origin.top + caret.top, width, height: caret.height };
    };

    async function hwpParagraphRect(index) {
      const hwp = getEmbedHwpHost(), frame = getHwpFrame(), entry = hwpEntryAt(index);
      if (!hwp || !frame || !entry) return null;
      // A refused jump leaves the caret where it was: that is not this paragraph's place.
      if ((await focusHwpParagraph(hwp, entry))?.focused !== true) return null;
      return frameCaretRect(frame, await hwp.call("getCaretRect", {}));
    }

    const hwpParagraphInfo = (index) => {
      const entry = hwpEntryAt(index);
      return entry ? { index: entry.index, text: String(entry.text ?? ""), generation: cachedHwpSnapshot.documentGeneration } : null;
    };

    async function previewHwpText(params) {
      const hwp = getEmbedHwpHost(), frame = getHwpFrame();
      if (!hwp || !frame) return null;
      const res = await hwp.call("previewCopilotText", params);
      return res?.ok ? { appliedLength: res.appliedLength, cursorOffset: res.cursorOffset, caret: frameCaretRect(frame, res.caret) } : null;
    }

    async function highlightHwpTarget(specOrIdx = {}, maybeOpts = null) {
      const hwp = getEmbedHwpHost();
      if (!hwp) return false;
      const spec = typeof specOrIdx === "number"
        ? { ...(maybeOpts && typeof maybeOpts === "object" ? maybeOpts : {}), paragraphIndex: specOrIdx }
        : (specOrIdx && typeof specOrIdx === "object" ? specOrIdx : {});
      const idx = typeof spec.paragraphIndex === "number" && Number.isInteger(spec.paragraphIndex) && spec.paragraphIndex >= 0
        ? spec.paragraphIndex
        : (typeof spec.paragraphIndex === "string" && /^\d+$/.test(spec.paragraphIndex.trim()) ? Number(spec.paragraphIndex.trim()) : 0);
      const hasStartOffset = typeof spec.startOffset === "number" && Number.isInteger(spec.startOffset) && spec.startOffset >= 0;
      const hasEndOffset = typeof spec.endOffset === "number" && Number.isInteger(spec.endOffset) && spec.endOffset >= 0;
      const label = spec.label ? clipUtf8(String(spec.label).trim(), MAX_HWP_HIGHLIGHT_LABEL_BYTES) : "";
      const payload = {
        paragraphIndex: idx,
        ...(hasStartOffset ? { startOffset: spec.startOffset } : {}),
        ...(hasEndOffset ? { endOffset: spec.endOffset } : {}),
        ...(label ? { label } : {}),
        ...(typeof spec.kind === "string" && spec.kind.trim() ? { kind: spec.kind.trim() } : {}),
        ...(typeof spec.autoScroll === "boolean" ? { autoScroll: spec.autoScroll } : {}),
      };
      try {
        await hwp.call("highlightTarget", payload);
        return true;
      } catch {
        return false;
      }
    }

    async function clearHwpHighlight() {
      const hwp = getEmbedHwpHost();
      if (!hwp) return false;
      try {
        await hwp.call("clearHighlight", {});
        return true;
      } catch {
        return false;
      }
    }

    async function readDocBlocksTool(mod, args, docBlocksOf) {
      const startIndex = Math.max(0, Number(args.startIndex) || 0);
      const rawSpan = Number.isInteger(args.endIndex) ? (args.endIndex - startIndex + 1) : (Number(args.count) || 50);
      const count = Math.max(1, Math.min(200, rawSpan));
      if (mod === "HWP" && getEmbedHwpHost()) {
        const callParams = { startIndex, count };
        if (typeof args.cursor === "string" && args.cursor.trim()) callParams.cursor = args.cursor.trim();
        if (Number.isInteger(args.maxBytes) && args.maxBytes > 0) callParams.maxBytes = args.maxBytes;
        const res = await getEmbedHwpHost().call("readParagraphRange", callParams);
        return {
          totalParagraphs: res?.totalParagraphs || 0,
          nextCursor: typeof res?.nextCursor === "string" ? res.nextCursor : null,
          lines: (res?.paragraphs || []).map((p) => {
            const lines = [`  [${p.index}] ${String(p.text ?? "").replace(/[\r\n]+/g, " ")}`];
            const summary = hwpTableSummary(p);
            if (summary) for (const line of summary.split("\n")) lines.push(`      ${line}`);
            return lines.join("\n");
          }),
        };
      }
      const docHtml = host.__CONSORSOFFICE_COPILOT_DOC_HTML__;
      const editor = document.getElementById("doc-editor");
      const blocks = docBlocksOf(editor);
      const slice = blocks.slice(startIndex, startIndex + count).map((el, offset) => {
        const txt = docHtml ? docHtml.serializeBlockForContext(el) : String(el.textContent || "").trim();
        return `  [${startIndex + offset}] ${txt.replace(/[\r\n]+/g, " ")}`;
      });
      return { totalParagraphs: blocks.length, lines: slice };
    }

    async function readHwpOutlineTool(_args = {}) {
      const hwp = getEmbedHwpHost();
      if (!hwp) return { outlineSummary: "", totalParagraphs: 0, items: [] };
      const { outline, styles, outlineSummary } = await fetchHwpOutlineAndStyles(hwp);
      return {
        totalParagraphs: Number(outline?.totalParagraphs || 0),
        pageCount: Number(outline?.pageCount || 1),
        documentGeneration: Number(outline?.documentGeneration || 0),
        outlineSummary,
        items: Array.isArray(outline?.items) ? outline.items : [],
        styles: Array.isArray(styles) ? styles : [],
      };
    }

    let cachedHwpFields = null;

    async function readHwpFieldsTool(args = {}) {
      const hwp = getEmbedHwpHost();
      if (!hwp) return { fields: [], fieldMap: Object.create(null), count: 0, lines: [], documentGeneration: 0 };
      const reqParams = {};
      const maxFields = Number(args?.maxFields);
      if (Number.isInteger(maxFields) && maxFields >= 1 && maxFields <= 256) {
        reqParams.maxFields = maxFields;
      }
      const res = await callHwpBridgeMethod(hwp, "listTemplateFields", reqParams);
      const rawList = Array.isArray(res?.fields)
        ? res.fields
        : (res?.fields && typeof res.fields === "object"
          ? Object.entries(res.fields).map(([name, value]) => ({ name, value }))
          : []);
      const fields = [];
      const fieldMap = Object.create(null);
      for (const item of rawList.slice(0, MAX_HWP_TEMPLATE_FIELDS)) {
        if (!item || typeof item !== "object") continue;
        const name = String(item.name ?? item.field ?? item.key ?? "").trim();
        if (!name || FORBIDDEN_FIELD_KEYS.has(name)) continue;
        const value = String(item.currentValue ?? item.value ?? item.text ?? "");
        const rec = {
          name,
          value,
          currentValue: value,
          ...(Number.isInteger(Number(item.paragraphIndex)) ? { paragraphIndex: Number(item.paragraphIndex) } : {}),
          ...(typeof item.matchKind === "string" ? { matchKind: item.matchKind } : {}),
        };
        fields.push(rec);
        fieldMap[name] = value;
      }
      const lines = fields.map((f) => `  ${f.name}: ${f.value}`);
      const out = {
        fields,
        fieldMap,
        count: fields.length,
        truncated: Boolean(res?.truncated),
        lines,
        documentGeneration: Number(res?.documentGeneration || cachedHwpSnapshot?.documentGeneration || 0),
      };
      cachedHwpFields = out;
      return out;
    }

    const DOC_UNIT_SCALE = Object.freeze({
      "억원": 1e8,
      "억": 1e8,
      "천만원": 1e7,
      "백만원": 1e6,
      "만원": 1e4,
      "천원": 1e3,
      "원": 1,
    });
    const TOTAL_LABEL_RE = /^(?:합계|총계|소계|총액|총합|계|합|total|sum|subtotal)$/i;
    const BODY_TOTAL_HINT_RE = /(?:합계|총계|총액|소계|총합|총\s*[가-힣A-Za-z]{1,12}|전체)/;

    function detectUnitScaleFromText(text) {
      const s = String(text || "");
      const m = /(?:단위\s*[:：]?\s*|[\(\[]\s*)(억원|천만원|백만원|만원|천원|원)\s*[\)\]]?/.exec(s);
      if (m && Object.hasOwn(DOC_UNIT_SCALE, m[1])) return { unit: m[1], scale: DOC_UNIT_SCALE[m[1]] };
      return { unit: "", scale: 1 };
    }

    function parseTableNumericCell(rawText) {
      let s = String(rawText ?? "").trim();
      if (!s) return null;
      let neg = false;
      const paren = /^\(([^()]+)\)$/.exec(s);
      if (paren) {
        neg = true;
        s = paren[1].trim();
      }
      let unit = "";
      let scale = 1;
      for (const u of Object.keys(DOC_UNIT_SCALE)) {
        if (s.endsWith(u)) {
          unit = u;
          scale = DOC_UNIT_SCALE[u];
          s = s.slice(0, -u.length).trim();
          break;
        }
      }
      s = s.replace(/[₩$€£¥,\s%명건개]/g, "");
      if (!s || !/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(s)) return null;
      const num = Number(s);
      if (!Number.isFinite(num)) return null;
      const rawValue = neg ? -Math.abs(num) : num;
      return { rawValue, scaledValue: rawValue * scale, unit, scale };
    }

    function extractBodyNumbers(text) {
      const s = String(text || "");
      const out = [];
      const re = /(?:\(\s*)?[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?(?:\s*\))?(?:억원|천만원|백만원|만원|천원|억|원|%|명|건)?|(?:\(\s*)?[+-]?\d+(?:\.\d+)?(?:\s*\))?(?:억원|천만원|백만원|만원|천원|억|원|%|명|건)?/g;
      let m;
      while ((m = re.exec(s)) !== null) {
        const token = m[0];
        const idx = m.index;
        const after = s.slice(idx + token.length, idx + token.length + 3);
        const before = s.slice(Math.max(0, idx - 3), idx);
        // Skip calendar years/dates, phone numbers, section markers (제1장, 1., 2026년, 2026-12-29)
        if (/^(?:년|월|일|장|절|조|항|호|쪽)/.test(after)) continue;
        if (/^[-./]\d/.test(after) || /\d[-./]$/.test(before)) continue;
        if (/제$/.test(before) && !/[원억만천%]/.test(token)) continue;
        const parsed = parseTableNumericCell(token);
        if (!parsed) continue;
        const ctxStart = Math.max(0, idx - 24);
        const ctxEnd = Math.min(s.length, idx + token.length + 24);
        out.push({ ...parsed, token, context: s.slice(ctxStart, ctxEnd).replace(/\s+/g, " ").trim() });
      }
      return out;
    }

    function numbersMatchWithScale(aRaw, aScale, bRaw, bScale) {
      const tol = (x, y) => Math.abs(x - y) <= Math.max(1e-6, Math.max(Math.abs(x), Math.abs(y)) * 1e-6);
      if (tol(aRaw * aScale, bRaw * bScale)) return true;
      if (tol(aRaw, bRaw)) return true;
      return false;
    }

    function addTableNumberIndexEntry(indexMap, value, entry) {
      if (!Number.isFinite(value)) return;
      const abs = Math.abs(value);
      if (abs <= 2e-6) {
        let zBucket = indexMap.get("z");
        if (!zBucket) {
          zBucket = [];
          indexMap.set("z", zBucket);
        }
        zBucket.push(entry);
      }
      if (abs > 1e-6) {
        const exp = Math.floor(Math.log2(abs));
        const step = Math.pow(2, exp - 16);
        const q = Math.floor(value / step);
        const key = `${exp}:${q}`;
        let bucket = indexMap.get(key);
        if (!bucket) {
          bucket = [];
          indexMap.set(key, bucket);
        }
        bucket.push(entry);
      }
    }

    function tableNumberIndexLookupKeys(value) {
      if (!Number.isFinite(value)) return [];
      const abs = Math.abs(value);
      if (abs <= 1e-6) return ["z"];
      const exp = Math.floor(Math.log2(abs));
      const step = Math.pow(2, exp - 16);
      const q = Math.floor(value / step);
      const keys = [`${exp}:${q}`, `${exp}:${q - 1}`, `${exp}:${q + 1}`];
      if (abs <= 2e-6) keys.push("z");
      if (q === 65536) keys.push(`${exp - 1}:131071`);
      else if (q === 131071) keys.push(`${exp + 1}:65536`);
      else if (q === -65536 || q === -65537) keys.push(`${exp - 1}:-131072`);
      else if (q === -131072) keys.push(`${exp + 1}:-65536`, `${exp + 1}:-65537`);
      return keys;
    }

    async function verifyDocNumbersTool(mod, args = {}, docBlocksOf = null) {
      const MAX_VERIFY_PARAGRAPHS = 200;
      const rawStart = args?.startIndex;
      const startIndex = typeof rawStart === "number" && Number.isInteger(rawStart) && rawStart >= 0
        ? rawStart
        : (typeof rawStart === "string" && /^\d+$/.test(rawStart.trim()) ? Number(rawStart.trim()) : 0);
      const rawEnd = args?.endIndex;
      const hasEnd = typeof rawEnd === "number"
        ? Number.isInteger(rawEnd)
        : (typeof rawEnd === "string" && /^\d+$/.test(rawEnd.trim()));
      const requestedEnd = hasEnd ? Math.max(startIndex, Number(rawEnd)) : (startIndex + MAX_VERIFY_PARAGRAPHS - 1);
      const cappedEnd = Math.min(requestedEnd, startIndex + MAX_VERIFY_PARAGRAPHS - 1);
      const filterTableIdx = args?.tableIndex !== undefined && args?.tableIndex !== null && Number.isInteger(Number(args.tableIndex))
        ? Math.max(0, Number(args.tableIndex))
        : null;

      const tables = [];
      const bodyParas = [];

      if (mod === "HWP" && getEmbedHwpHost()) {
        const snap = cachedHwpSnapshot || (await refreshHwpSnapshot());
        const total = Number(snap?.totalParagraphs || 0);
        const hi = Math.min(total - 1, cappedEnd);
        let tOrdinal = 0;
        for (let i = startIndex; i <= hi; i += 1) {
          const entry = snap?.byIndex?.get(i);
          if (!entry) continue;
          const pText = String(entry.text || "").trim();
          if (pText) bodyParas.push({ paragraphIndex: i, text: pText });
          for (const tbl of Array.isArray(entry.tables) ? entry.tables : []) {
            const curTableIdx = tOrdinal++;
            if (filterTableIdx !== null && curTableIdx !== filterTableIdx) continue;
            const rowCount = Number(tbl.rowCount) || 0;
            const colCount = Number(tbl.colCount) || 0;
            const grid = Array.from({ length: rowCount }, () => Array.from({ length: colCount }, () => ""));
            for (const c of Array.isArray(tbl.cells) ? tbl.cells : []) {
              if (c.row >= 0 && c.row < rowCount && c.col >= 0 && c.col < colCount) {
                grid[c.row][c.col] = String(c.text ?? "").trim();
              }
            }
            if (grid.length > 0) tables.push({ tableIndex: curTableIdx, paragraphIndex: i, rows: grid });
          }
        }
      } else {
        const editor = document.getElementById("doc-editor");
        const blocks = typeof docBlocksOf === "function"
          ? docBlocksOf(editor)
          : Array.from(editor?.children || []);
        const hi = Math.min(blocks.length - 1, cappedEnd);
        let tOrdinal = 0;
        for (let i = startIndex; i <= hi; i += 1) {
          const el = blocks[i];
          if (!el) continue;
          const tag = String(el.tagName || "").toUpperCase();
          if (tag === "TABLE" && !el.classList?.contains?.("eo-doc-chart-data")) {
            const curTableIdx = tOrdinal++;
            if (filterTableIdx !== null && curTableIdx !== filterTableIdx) continue;
            const trs = Array.from(el.querySelectorAll?.("tr") || []);
            const rows = trs.map((tr) =>
              Array.from(tr.querySelectorAll?.("th, td") || []).map((td) => String(td.textContent || "").trim()),
            ).filter((r) => r.length > 0);
            if (rows.length > 0) tables.push({ tableIndex: curTableIdx, paragraphIndex: i, rows });
          } else {
            const txt = String(el.textContent || "").trim();
            if (txt) bodyParas.push({ paragraphIndex: i, text: txt });
          }
        }
      }

      const tableSums = [];
      const matched = [];
      const mismatched = [];
      const bodyParaByIndex = new Map();
      for (const p of bodyParas) {
        bodyParaByIndex.set(p.paragraphIndex, p);
      }

      for (const tbl of tables) {
        const rows = tbl.rows;
        const colCount = rows.reduce((m, r) => Math.max(m, r.length), 0);
        const headerRow = rows[0] || [];
        const prevPara = bodyParaByIndex.get(tbl.paragraphIndex - 1);
        const tableUnit = detectUnitScaleFromText(headerRow.join(" ") + " " + (prevPara?.text || ""));

        const totalRowIndices = new Set();
        for (let r = 1; r < rows.length; r += 1) {
          if (TOTAL_LABEL_RE.test(String(rows[r][0] || "").trim())) totalRowIndices.add(r);
        }
        const totalColIndices = new Set();
        for (let c = 1; c < colCount; c += 1) {
          if (TOTAL_LABEL_RE.test(String(headerRow[c] || "").trim())) totalColIndices.add(c);
        }

        // Column sums
        for (let c = 0; c < colCount; c += 1) {
          const colHeader = String(headerRow[c] || `열 ${c + 1}`).trim();
          const colUnit = detectUnitScaleFromText(colHeader).scale !== 1 ? detectUnitScaleFromText(colHeader) : tableUnit;
          let sum = 0;
          let numCount = 0;
          for (let r = 1; r < rows.length; r += 1) {
            if (totalRowIndices.has(r)) continue;
            const parsed = parseTableNumericCell(rows[r][c]);
            if (parsed) {
              sum += parsed.rawValue;
              numCount += 1;
            }
          }
          if (numCount < 2) continue;
          let statedTotal = null;
          for (const trIdx of totalRowIndices) {
            const st = parseTableNumericCell(rows[trIdx]?.[c]);
            if (st) {
              statedTotal = st.rawValue;
              if (numbersMatchWithScale(sum, colUnit.scale, st.rawValue, st.scale === 1 ? colUnit.scale : st.scale)) {
                matched.push({ kind: "table_column_total", tableIndex: tbl.tableIndex, label: colHeader, expected: sum, actual: st.rawValue });
              } else {
                mismatched.push({
                  kind: "table_column_total",
                  tableIndex: tbl.tableIndex,
                  label: colHeader,
                  expected: sum,
                  actual: st.rawValue,
                  delta: st.rawValue - sum,
                });
              }
              break;
            }
          }
          tableSums.push({
            tableIndex: tbl.tableIndex,
            paragraphIndex: tbl.paragraphIndex,
            kind: "column",
            label: colHeader,
            sum,
            scale: colUnit.scale,
            unit: colUnit.unit,
            ...(statedTotal !== null ? { statedTotal } : {}),
          });
        }

        // Row sums (when a row has >= 2 numeric data columns and/or a total column)
        for (let r = 1; r < rows.length; r += 1) {
          if (totalRowIndices.has(r)) continue;
          const rowLabel = String(rows[r][0] || `행 ${r + 1}`).trim();
          let sum = 0;
          let numCount = 0;
          for (let c = 1; c < colCount; c += 1) {
            if (totalColIndices.has(c)) continue;
            const parsed = parseTableNumericCell(rows[r][c]);
            if (parsed) {
              sum += parsed.rawValue;
              numCount += 1;
            }
          }
          if (numCount < 2) continue;
          for (const tcIdx of totalColIndices) {
            const st = parseTableNumericCell(rows[r][tcIdx]);
            if (st) {
              if (numbersMatchWithScale(sum, tableUnit.scale, st.rawValue, st.scale === 1 ? tableUnit.scale : st.scale)) {
                matched.push({ kind: "table_row_total", tableIndex: tbl.tableIndex, label: rowLabel, expected: sum, actual: st.rawValue });
              } else {
                mismatched.push({
                  kind: "table_row_total",
                  tableIndex: tbl.tableIndex,
                  label: rowLabel,
                  expected: sum,
                  actual: st.rawValue,
                  delta: st.rawValue - sum,
                });
              }
              break;
            }
          }
          tableSums.push({
            tableIndex: tbl.tableIndex,
            paragraphIndex: tbl.paragraphIndex,
            kind: "row",
            label: rowLabel,
            sum,
            scale: tableUnit.scale,
            unit: tableUnit.unit,
          });
        }
      }

      // Build O(T) table-sum indices: paragraph proximity map + quantized numeric Map indices (scaled & raw)
      // so body-vs-table cross-checking runs in O(P*N + T) instead of nested O(P*N*T) scans.
      const sumsByParaIdx = new Map();
      const scaledNumberIndex = new Map();
      const rawNumberIndex = new Map();
      for (let ord = 0; ord < tableSums.length; ord += 1) {
        const ts = tableSums[ord];
        const cleanLbl = ts.label.replace(/\([^)]*\)/g, "").trim();
        const entry = { ord, ts, cleanLbl };
        let paraList = sumsByParaIdx.get(ts.paragraphIndex);
        if (!paraList) {
          paraList = [];
          sumsByParaIdx.set(ts.paragraphIndex, paraList);
        }
        paraList.push(entry);
        addTableNumberIndexEntry(scaledNumberIndex, ts.sum * ts.scale, entry);
        addTableNumberIndexEntry(rawNumberIndex, ts.sum, entry);
      }

      let candidateChecks = 0;
      let indexLookups = 0;

      // Cross-check surrounding body paragraphs against computed table sums using Map indices
      for (const para of bodyParas) {
        const cited = extractBodyNumbers(para.text);
        if (cited.length === 0) continue;

        let firstNear = null;
        let firstLabelMatch = null;
        let labelMatchedOrds = null;
        const pMin = para.paragraphIndex - 12;
        const pMax = para.paragraphIndex + 12;
        for (let pIdx = pMin; pIdx <= pMax; pIdx += 1) {
          const list = sumsByParaIdx.get(pIdx);
          if (!list) continue;
          for (let i = 0; i < list.length; i += 1) {
            const entry = list[i];
            if (!firstNear || entry.ord < firstNear.ord) firstNear = entry;
            if (entry.cleanLbl.length >= 2 && para.text.includes(entry.cleanLbl)) {
              if (!labelMatchedOrds) labelMatchedOrds = new Set();
              labelMatchedOrds.add(entry.ord);
              if (!firstLabelMatch || entry.ord < firstLabelMatch.ord) firstLabelMatch = entry;
            }
          }
        }
        if (!firstNear) continue;

        const hasTotalHint = BODY_TOTAL_HINT_RE.test(para.text);
        const hasLabelMatch = labelMatchedOrds !== null;
        if (!hasLabelMatch && !hasTotalHint) continue;
        const fallbackRef = hasLabelMatch ? firstLabelMatch.ts : firstNear.ts;

        for (const num of cited) {
          let bestHit = null;
          const inspectBuckets = (indexMap, keys) => {
            for (let k = 0; k < keys.length; k += 1) {
              indexLookups += 1;
              const bucket = indexMap.get(keys[k]);
              if (!bucket) continue;
              for (let b = 0; b < bucket.length; b += 1) {
                const entry = bucket[b];
                if (bestHit && entry.ord >= bestHit.ord) break;
                if (Math.abs(entry.ts.paragraphIndex - para.paragraphIndex) > 12) continue;
                if (hasLabelMatch && !labelMatchedOrds.has(entry.ord)) continue;
                candidateChecks += 1;
                if (numbersMatchWithScale(entry.ts.sum, entry.ts.scale, num.rawValue, num.scale)) {
                  bestHit = entry;
                  break;
                }
              }
            }
          };
          inspectBuckets(scaledNumberIndex, tableNumberIndexLookupKeys(num.rawValue * num.scale));
          inspectBuckets(rawNumberIndex, tableNumberIndexLookupKeys(num.rawValue));

          if (bestHit) {
            matched.push({
              kind: "body_vs_table_sum",
              tableIndex: bestHit.ts.tableIndex,
              label: bestHit.ts.label,
              expected: bestHit.ts.sum,
              actual: num.rawValue,
              paragraphIndex: para.paragraphIndex,
              snippet: num.context,
            });
          } else if (hasTotalHint) {
            mismatched.push({
              kind: "body_vs_table_sum",
              tableIndex: fallbackRef.tableIndex,
              label: fallbackRef.label,
              expected: fallbackRef.sum,
              actual: num.rawValue,
              delta: num.rawValue - fallbackRef.sum,
              paragraphIndex: para.paragraphIndex,
              snippet: num.context,
            });
          }
        }
      }

      const lines = [`[본문·표 수치 검증] 표 ${tables.length}개 · 문단 ${bodyParas.length}개 · 일치 ${matched.length}건 · 불일치 ${mismatched.length}건`];
      for (const m of mismatched.slice(0, 16)) {
        const locTxt = Number.isInteger(m.paragraphIndex) ? `문단 ${m.paragraphIndex + 1}` : `표 ${m.tableIndex + 1}`;
        lines.push(`  [불일치] ${locTxt} '${m.label}': 표 합계=${m.expected}, 본문/기재=${m.actual} (차이 ${m.delta})`);
      }
      for (const m of matched.slice(0, 8)) {
        const locTxt = Number.isInteger(m.paragraphIndex) ? `문단 ${m.paragraphIndex + 1}` : `표 ${m.tableIndex + 1}`;
        lines.push(`  [일치] ${locTxt} '${m.label}': ${m.expected}`);
      }
      return {
        ok: mismatched.length === 0,
        tablesChecked: tables.length,
        paragraphsScanned: bodyParas.length,
        tableSums,
        matched,
        mismatched,
        scanStats: { candidateChecks, indexLookups },
        lines,
      };
    }

    async function readHwpTableRowsTool(args = {}) {
      const hwp = getEmbedHwpHost();
      if (!hwp) throw new Error("HWP 편집기가 아직 준비되지 않았습니다.");
      const params = {
        index: Math.max(0, Number(args.index) || 0),
        controlIndex: Math.max(0, Number(args.controlIndex ?? args.tableIndex ?? 0) || 0),
        startRow: Math.max(0, Number(args.startRow) || 0),
        rowCount: Math.max(1, Math.min(MAX_HWP_TABLE_PATCH_ROWS, Number(args.rowCount) || 64)),
      };
      if (typeof args.cursor === "string" && args.cursor.trim()) params.cursor = args.cursor.trim();
      if (Number.isInteger(args.maxBytes) && args.maxBytes > 0) {
        params.maxBytes = Math.min(MAX_HWP_TABLE_PATCH_BYTES, args.maxBytes);
      }
      const res = await hwp.call("readTableRows", params);
      const rows = Array.isArray(res?.rows) ? res.rows : [];
      const lines = rows.map((r) => `  [행 ${Number(r?.row ?? 0) + 1}] ${(Array.isArray(r?.cells) ? r.cells : []).join("\t")}`);
      return {
        totalRows: Number(res?.totalRows || rows.length),
        totalCols: Number(res?.totalCols || 0),
        nextCursor: typeof res?.nextCursor === "string" ? res.nextCursor : null,
        documentGeneration: Number(res?.documentGeneration || 0),
        rows,
        lines,
      };
    }

    // ---- PDF context, page search & page locate ----------------------------------------------------

    function currentPdfActivePage(hooks) {
      const rawCard = Number(document.getElementById("pdf-page-card")?.dataset?.activePage);
      const rawHook = Number(hooks?.getPdfCurrentPage?.());
      const cardActive = Number.isFinite(rawCard) && rawCard >= 1 ? Math.trunc(rawCard) : 0;
      const hookActive = Number.isFinite(rawHook) && rawHook >= 1 ? Math.trunc(rawHook) : 0;
      return cardActive || hookActive || 1;
    }

    function extractPdfContext() {
      const hooks = host.__CONSORSOFFICE_MODULE_FIND_HOOKS__;
      const pages = hooks?.getPdfPages?.() || [];
      const activePage = currentPdfActivePage(hooks);
      if (Array.isArray(pages) && pages.length > 0) {
        const pageCount = pages.length;
        const entries = pages
          .map((p, idx) => {
            const pageNo = Math.max(1, Math.trunc(Number(p?.page) || Number(p?.pageNumber) || idx + 1));
            const txt = typeof p === "string" ? p : String(p?.text ?? "");
            return { pageNo, formatted: `[${pageNo}쪽] ${txt.trim()}` };
          })
          .sort((a, b) => a.pageNo - b.pageNo);
        const clampedActive = Math.min(activePage, pageCount);
        let activeIdx = entries.findIndex((e) => e.pageNo === activePage);
        if (activeIdx < 0) activeIdx = entries.findIndex((e) => e.pageNo === clampedActive);
        if (activeIdx < 0) activeIdx = Math.max(0, Math.min(entries.length - 1, clampedActive - 1));

        const lengths = entries.map((e) => codePointLength(e.formatted));
        const sepLen = 2; // "\n\n"
        const frontNotice = (loIdx) => (loIdx > 0 ? `[${entries[0].pageNo}..${entries[loIdx - 1].pageNo}쪽 생략]` : "");
        const frontCost = (loIdx) => (loIdx > 0 ? codePointLength(frontNotice(loIdx)) + sepLen : 0);

        if (frontCost(activeIdx) + lengths[activeIdx] > MAX_CONTEXT_TEXT_CHARS) {
          const header = frontNotice(activeIdx);
          const room = Math.max(0, MAX_CONTEXT_TEXT_CHARS - (header ? codePointLength(header) + sepLen : 0));
          const clipped = clipCodePoints(entries[activeIdx].formatted, room);
          return {
            text: header ? `${header}\n\n${clipped}` : clipped,
            pageCount,
            activePage: entries[activeIdx].pageNo,
          };
        }

        let lo = activeIdx;
        let hi = activeIdx;
        let bodyChars = lengths[activeIdx];
        while (lo > 0 || hi + 1 < entries.length) {
          const canPrev = lo > 0 && frontCost(lo - 1) + bodyChars + sepLen + lengths[lo - 1] <= MAX_CONTEXT_TEXT_CHARS;
          const canNext = hi + 1 < entries.length && frontCost(lo) + bodyChars + sepLen + lengths[hi + 1] <= MAX_CONTEXT_TEXT_CHARS;
          if (!canPrev && !canNext) break;
          const preferPrev = activeIdx - lo <= hi - activeIdx;
          if (canPrev && (!canNext || preferPrev)) {
            lo -= 1;
            bodyChars += sepLen + lengths[lo];
          } else {
            hi += 1;
            bodyChars += sepLen + lengths[hi];
          }
        }

        const slice = entries.slice(lo, hi + 1).map((e) => e.formatted);
        const header = frontNotice(lo);
        const text = clipCodePoints(header ? [header, ...slice].join("\n\n") : slice.join("\n\n"), MAX_CONTEXT_TEXT_CHARS);
        return { text, pageCount, activePage: entries[activeIdx].pageNo };
      }
      const pageCount = Math.max(1, Number(getPdfEdit?.()?.pageCount?.() || pages.length || 1) || 1);
      const currentPage = Math.min(activePage, pageCount);
      const prefix = `[${currentPage}쪽] `;
      const raw = String(extractEditableDocumentText?.("PDF") || document.getElementById("pdf-page-card")?.textContent || "").trim();
      const rawText = clipCodePoints(raw, Math.max(0, MAX_CONTEXT_TEXT_CHARS - codePointLength(prefix)));
      return { text: rawText ? `${prefix}${rawText}` : "", pageCount, activePage: currentPage };
    }

    function searchPdfPagesTool(args) {
      const query = String(args?.query || "").trim();
      if (!query) return { query: "", matches: [] };
      const qLower = query.toLowerCase();
      const hooks = host.__CONSORSOFFICE_MODULE_FIND_HOOKS__;
      const pages = hooks?.getPdfPages?.() || [];
      const fallbackCount = Math.max(1, Number(getPdfEdit?.()?.pageCount?.() || 1) || 1);
      const fallbackPage = Math.min(currentPdfActivePage(hooks), fallbackCount);
      const sourcePages = Array.isArray(pages) && pages.length > 0
        ? pages.map((p, i) => ({ page: Math.max(1, Math.trunc(Number(p?.page) || Number(p?.pageNumber) || i + 1)), text: typeof p === "string" ? p : String(p?.text ?? "") }))
        : [{ page: fallbackPage, text: String(extractEditableDocumentText?.("PDF") || document.getElementById("pdf-page-card")?.textContent || "") }];

      const matches = [];
      for (const entry of sourcePages) {
        const lower = entry.text.toLowerCase();
        const pos = lower.indexOf(qLower);
        if (pos < 0) continue;
        const start = Math.max(0, pos - 60);
        const end = Math.min(entry.text.length, pos + query.length + 100);
        matches.push({
          page: entry.page,
          snippet: entry.text.slice(start, end).replaceAll(/\s+/g, " ").trim(),
        });
        if (matches.length >= MAX_PDF_SEARCH_HITS) break;
      }
      return { query, totalPages: sourcePages.length, matches };
    }

    function locatePdfTarget(loc) {
      const pageNum = Number.isInteger(loc.page)
        ? loc.page
        : Number.parseInt(String(loc.label || "").replace(/\D+/g, ""), 10) || 1;
      const hooks = host.__CONSORSOFFICE_MODULE_FIND_HOOKS__;
      if (typeof hooks?.goToPdfPage === "function") {
        hooks.goToPdfPage(pageNum);
      } else {
        const card = document.getElementById("pdf-page-card");
        if (card) card.dataset.activePage = String(pageNum);
      }
      document.getElementById("pdf-page-card")?.focus?.();
      return true;
    }

    // ---- BASE operations, preview & fingerprint ----------------------------------------------------

    function coerceBaseFieldRawValue(field, rawStr) {
      if (field.type === "checkbox") {
        const low = String(rawStr).trim().toLowerCase();
        return low === "true" || low === "1" || low === "yes" || low === "예" || low === "o";
      }
      if (field.type === "multiSelect") {
        return String(rawStr)
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
      }
      return String(rawStr);
    }

    function applyBaseOperationsBatch(operations, locations) {
      const bb = host.__CONSORSOFFICE_BASE_BOARD_HOST__;
      const baseStudio = bb?.getBaseStudio?.();
      const M = host.__CONSORSOFFICE_BASE_MODEL__;
      if (!baseStudio || !M) throw new Error("데이터베이스 모듈을 사용할 수 없습니다.");

      const working = structuredClone(baseStudio.getState());
      const table = M.getTable(working, working.activeTableId) || working.tables?.[0];
      if (!table) throw new Error("활성 테이블을 찾을 수 없습니다.");

      for (const op of operations) {
        const kind = String(op.op || op.type || op.kind || "").trim();
        if (kind === "base.add_field") {
          const spec = {
            name: String(op.name || "").trim(),
            type: String(op.fieldType || "text").trim(),
            ...(Array.isArray(op.options) && op.options.length > 0
              ? { options: op.options.map((o) => String(o).trim()).filter(Boolean) }
              : {}),
          };
          const res = M.addField(working, table.id, spec);
          if (!res.ok) throw new Error(res.error);
          locations.push({ module: "BASE", label: `${table.name} · ${res.field.name}`, range: table.name });
        } else if (kind === "base.add_records") {
          const records = Array.isArray(op.records) ? op.records : [];
          for (const recObj of records) {
            if (!recObj || typeof recObj !== "object") continue;
            const byIdValues = {};
            for (const [fName, rawVal] of Object.entries(recObj)) {
              const fld = table.fields.find((f) => f.name === fName || f.name.toLowerCase() === fName.toLowerCase());
              if (!fld || fld.type === "formula") continue;
              if ((fld.type === "select" || fld.type === "multiSelect") && Array.isArray(fld.options)) {
                const tokens = fld.type === "multiSelect" ? coerceBaseFieldRawValue(fld, rawVal) : [String(rawVal).trim()];
                for (const tok of tokens) {
                  if (tok && !fld.options.includes(tok)) {
                    fld.options.push(tok);
                  }
                }
              }
              byIdValues[fld.id] = coerceBaseFieldRawValue(fld, rawVal);
            }
            const res = M.addRecord(working, table.id, byIdValues);
            if (!res.ok) throw new Error(res.error);
          }
          locations.push({ module: "BASE", label: `${table.name} (+${records.length}건)`, range: table.name });
        } else if (kind === "base.update_records") {
          const q = M.queryTableView(working, table.id);
          const edits = [];
          for (const item of Array.isArray(op.updates) ? op.updates : []) {
            const rowIdx = Number(item?.rowIndex);
            const targetRow = q.rows[rowIdx] || table.records[rowIdx];
            if (!targetRow) throw new Error(`레코드 행(${rowIdx + 1})을 찾을 수 없습니다.`);
            const recId = targetRow.record ? targetRow.record.id : targetRow.id;
            for (const [fName, rawVal] of Object.entries(item?.values || {})) {
              const fld = table.fields.find((f) => f.name === fName || f.name.toLowerCase() === fName.toLowerCase());
              if (!fld || fld.type === "formula") continue;
              edits.push({ recordId: recId, fieldId: fld.id, value: coerceBaseFieldRawValue(fld, rawVal) });
            }
          }
          if (edits.length > 0) {
            const res = M.updateCells(working, table.id, edits);
            if (!res.ok) throw new Error(res.error);
          }
          locations.push({ module: "BASE", label: table.name, range: table.name });
        } else if (kind === "base.delete_records") {
          const rawIndices = Array.isArray(op.rowIndices) ? op.rowIndices : [];
          if (rawIndices.length === 0 || rawIndices.length > 1000) {
            throw new Error("삭제할 레코드 개수가 허용 범위(1~1,000건)를 벗어났습니다.");
          }
          const targetTable = op.table
            ? (working.tables || []).find((t) => t.name === op.table || t.id === op.table) || table
            : table;
          const q = M.queryTableView(working, targetTable.id);
          const uniqueDesc = [...new Set(rawIndices.map(Number))]
            .sort((a, b) => b - a);
          for (const rowIdx of uniqueDesc) {
            if (!Number.isInteger(rowIdx) || rowIdx < 0) {
              throw new Error(`유효하지 않은 레코드 행 번호입니다: ${rowIdx}`);
            }
            const targetRow = q.rows[rowIdx] || targetTable.records[rowIdx];
            if (!targetRow) throw new Error(`삭제할 레코드 행(${rowIdx + 1})을 찾을 수 없습니다.`);
            const recId = targetRow.record ? targetRow.record.id : targetRow.id;
            const res = M.deleteRecord(working, targetTable.id, recId);
            if (!res.ok) throw new Error(res.error);
          }
          locations.push({ module: "BASE", label: `${targetTable.name} (-${uniqueDesc.length}건)`, range: targetTable.name });
        } else if (kind === "base.set_view") {
          if (op.view && M.VIEW_MODES.has(op.view)) table.view = op.view;
          const groupKey = op.groupField ?? op.groupBy;
          if (groupKey !== undefined) {
            const gf = table.fields.find((f) => f.name === groupKey || f.name.toLowerCase() === String(groupKey).toLowerCase());
            table.groupByFieldId = gf ? gf.id : "";
            if (table.view === "kanban" && gf && (gf.type === "select" || gf.type === "multiSelect")) {
              table.kanbanFieldId = gf.id;
            }
          }
          if (op.sortField) {
            const sf = table.fields.find((f) => f.name === op.sortField || f.name.toLowerCase() === String(op.sortField).toLowerCase());
            if (sf) table.sorts = [{ fieldId: sf.id, dir: op.sortDir === "desc" ? "desc" : "asc" }];
          }
          if (op.filterField && op.filterOp) {
            const ff = table.fields.find((f) => f.name === op.filterField || f.name.toLowerCase() === String(op.filterField).toLowerCase());
            if (ff) {
              const normOp = op.filterOp === "not_empty" ? "notEmpty" : String(op.filterOp);
              table.filters = [{ fieldId: ff.id, op: normOp, value: String(op.filterValue ?? "") }];
            }
          }
          locations.push({ module: "BASE", label: `${table.name} 보기 설정`, range: table.name });
        } else {
          throw new Error("지원하지 않는 데이터베이스 작업입니다: " + kind);
        }
      }

      const hydrated = M.hydrateBaseState(working);
      if (!hydrated.ok) throw new Error(hydrated.error);
      baseStudio.setState(hydrated.state);
      return true;
    }

    const BASE_VIEW_LABELS = Object.freeze({
      grid: "데이터시트 보기",
      kanban: "보드",
      calendar: "일정",
    });

    const formatBaseRecordPreview = (rec) => (rec && typeof rec === "object"
      ? Object.entries(rec).filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== "").map(([k, v]) => `${k}: ${String(v)}`).join(" · ")
      : String(rec ?? ""));

    function baseEntries(op, entries, change) {
      const kind = String(op.op || op.type || op.kind || ""), loc = { module: "BASE", label: "현재 테이블" };
      const fieldLabels = host.__CONSORSOFFICE_BASE_MODEL__?.FIELD_TYPE_LABELS || {};
      if (kind === "base.add_field") {
        const fType = String(op.fieldType || "text");
        entries.push(change("insert", `필드 추가: ${op.name || ""}`, "", fieldLabels[fType] || fType, loc, { op }));
      } else if (kind === "base.add_records") {
        const count = Array.isArray(op.records) ? op.records.length : 0;
        entries.push(change("insert", `레코드 ${count}건 추가`, "", (op.records || []).slice(0, 3).map(formatBaseRecordPreview).filter(Boolean).join("\n"), loc, { op }));
      } else if (kind === "base.update_records") {
        const count = Array.isArray(op.updates) ? op.updates.length : 0;
        const preview = (op.updates || []).slice(0, 3).map((u) => [Number.isInteger(u?.rowIndex) ? `${u.rowIndex + 1}행` : "", formatBaseRecordPreview(u?.values)].filter(Boolean).join(" · ")).filter(Boolean).join("\n");
        entries.push(change("replace", `레코드 ${count}건 수정`, "", preview, loc, { op }));
      } else if (kind === "base.delete_records") {
        const count = Array.isArray(op.rowIndices) ? op.rowIndices.length : 0;
        entries.push(change("replace", `레코드 ${count}건 삭제`, `${count}건`, "", loc, { op }));
      } else if (kind === "base.set_view") {
        const detail = [op.view ? (BASE_VIEW_LABELS[op.view] || op.view) : "", op.groupField ?? op.groupBy, op.sortField, op.filterField].filter(Boolean).join(" · ");
        entries.push(change("format", detail ? `보기 설정 (${detail})` : "보기·정렬·필터 변경", "", "", loc, { op }));
      }
    }

    function baseFingerprint() {
      const st = host.__CONSORSOFFICE_BASE_BOARD_HOST__?.getBaseStudio?.()?.getState?.();
      return st ? JSON.stringify(st) : "";
    }

    // ---- BOARD graph layout + orthogonal router (PD-260) -------------------------------------------

    function computeLayeredGraphCoordinates(specNodes, specEdges, existingNodes, direction = "LR") {
      const router = host.__CONSORSOFFICE_BOARD_ROUTER__;
      const analysis = router?.analyzeBoard ? router.analyzeBoard({ nodes: existingNodes, connectors: [] }) : null;
      const baseX = analysis?.bounds ? Math.round(analysis.bounds.minX) : 80;
      const baseY = analysis?.bounds && existingNodes.length > 0 ? Math.round(analysis.bounds.maxY + 96) : 80;

      const idToIdx = new Map();
      specNodes.forEach((n, idx) => idToIdx.set(String(n.id), idx));
      const inDeg = new Int32Array(specNodes.length);
      const adj = Array.from({ length: specNodes.length }, () => []);

      for (const e of specEdges) {
        const u = idToIdx.get(String(e.from));
        const v = idToIdx.get(String(e.to));
        if (u !== undefined && v !== undefined && u !== v) {
          adj[u].push(v);
          inDeg[v] += 1;
        }
      }

      // BFS longest-path rank assignment with cycle guard.
      const rank = new Int32Array(specNodes.length);
      const queue = [];
      for (let i = 0; i < specNodes.length; i += 1) {
        if (inDeg[i] === 0) queue.push(i);
      }
      if (queue.length === 0 && specNodes.length > 0) queue.push(0);

      const visited = new Uint8Array(specNodes.length);
      let head = 0;
      while (head < queue.length) {
        const u = queue[head++];
        visited[u] = 1;
        for (const v of adj[u]) {
          if (!visited[v]) {
            rank[v] = Math.min(specNodes.length - 1, Math.max(rank[v], rank[u] + 1));
          }
          inDeg[v] -= 1;
          if (inDeg[v] <= 0 && !visited[v]) {
            visited[v] = 1;
            queue.push(v);
          }
        }
      }
      for (let i = 0; i < specNodes.length; i += 1) {
        if (!visited[i]) rank[i] = 0;
      }

      const layers = new Map();
      for (let i = 0; i < specNodes.length; i += 1) {
        const r = rank[i];
        if (!layers.has(r)) layers.set(r, []);
        layers.get(r).push(i);
      }

      const NODE_W = 164;
      const NODE_H = 84;
      const COL_STEP = 236;
      const ROW_STEP = 132;
      const isTopBottom = String(direction || "LR").toUpperCase() === "TB";
      const coords = new Array(specNodes.length);
      const sortedRanks = [...layers.keys()].sort((a, b) => a - b);
      sortedRanks.forEach((r, rankIdx) => {
        const indices = layers.get(r);
        indices.forEach((nodeIdx, crossIdx) => {
          coords[nodeIdx] = {
            x: baseX + (isTopBottom ? crossIdx : rankIdx) * COL_STEP,
            y: baseY + (isTopBottom ? rankIdx : crossIdx) * ROW_STEP,
            w: NODE_W,
            h: NODE_H,
          };
        });
      });
      return coords;
    }

    function applyBoardOperationsBatch(operations, locations) {
      const bb = host.__CONSORSOFFICE_BASE_BOARD_HOST__;
      const boardStudio = bb?.getBoardStudio?.();
      const codec = host.__CONSORSOFFICE_BOARD_CODEC__;
      const router = host.__CONSORSOFFICE_BOARD_ROUTER__;
      if (!boardStudio || !codec) throw new Error("보드 모듈을 사용할 수 없습니다.");

      const cur = boardStudio.getState();
      const allNodes = cur.nodes.map((n) => ({ ...n }));
      const allConns = cur.connectors.map((c) => ({ ...c }));
      const takenIds = new Set(allNodes.map((n) => n.id));
      const takenConnIds = new Set(allConns.map((c) => c.id));
      let addedCount = 0;

      for (const op of operations) {
        const kind = String(op.op || op.type || op.kind || "").trim();
        if (kind === "board.update_node") {
          const nodeId = String(op.nodeId || "").trim();
          const idx = allNodes.findIndex((n) => n.id === nodeId);
          if (idx < 0) throw new Error("수정할 보드 노드를 찾을 수 없습니다: " + nodeId);
          const curNode = allNodes[idx];
          const updated = codec.normalizeBoardNode({
            ...curNode,
            ...(op.text !== undefined ? { text: String(op.text) } : {}),
            ...(op.x !== undefined && Number.isFinite(Number(op.x)) ? { x: Number(op.x) } : {}),
            ...(op.y !== undefined && Number.isFinite(Number(op.y)) ? { y: Number(op.y) } : {}),
            ...(op.w !== undefined && Number.isFinite(Number(op.w)) && Number(op.w) > 0 ? { w: Number(op.w) } : {}),
            ...(op.h !== undefined && Number.isFinite(Number(op.h)) && Number(op.h) > 0 ? { h: Number(op.h) } : {}),
          }, curNode.id);
          allNodes[idx] = updated;
          addedCount += 1;
          continue;
        }
        if (kind === "board.delete_node") {
          const nodeId = String(op.nodeId || "").trim();
          const idx = allNodes.findIndex((n) => n.id === nodeId);
          if (idx < 0) throw new Error("삭제할 보드 노드를 찾을 수 없습니다: " + nodeId);
          allNodes.splice(idx, 1);
          for (let ci = allConns.length - 1; ci >= 0; ci -= 1) {
            if (allConns[ci].fromId === nodeId || allConns[ci].toId === nodeId) {
              allConns.splice(ci, 1);
            }
          }
          takenIds.delete(nodeId);
          addedCount += 1;
          continue;
        }
        if (kind !== "board.add_graph") throw new Error("지원하지 않는 보드 작업입니다: " + kind);
        const specNodes = Array.isArray(op.nodes) ? op.nodes : [];
        const specEdges = Array.isArray(op.edges) ? op.edges : [];
        const coords = computeLayeredGraphCoordinates(specNodes, specEdges, allNodes, op.direction);
        const idRemap = new Map();

        specNodes.forEach((sn, idx) => {
          const rawId = String(sn.id || `g-${idx + 1}`).trim();
          let finalId = rawId;
          let suffix = 1;
          while (takenIds.has(finalId)) {
            suffix += 1;
            finalId = `${rawId}-${suffix}`;
          }
          takenIds.add(finalId);
          idRemap.set(rawId, finalId);
          const box = coords[idx];
          const shapeMap = { roundedRect: "rect", roundRect: "rect" };
          const shapeType = shapeMap[sn.shape] || sn.shape || "rect";
          const normalized = codec.normalizeBoardNode({
            id: finalId,
            kind: sn.kind === "text" ? "text" : "shape",
            shapeType,
            x: box.x,
            y: box.y,
            w: box.w,
            h: box.h,
            text: String(sn.text || sn.label || finalId),
            ...(sn.fill ? { fill: sn.fill } : {}),
          }, finalId);
          allNodes.push(normalized);
          addedCount += 1;
        });

        const nodeMap = new Map(allNodes.map((n) => [n.id, n]));
        specEdges.forEach((se, eIdx) => {
          const fromId = idRemap.get(String(se.from)) || String(se.from);
          const toId = idRemap.get(String(se.to)) || String(se.to);
          if (!nodeMap.has(fromId) || !nodeMap.has(toId) || fromId === toId) return;
          let cid = `gc-${allConns.length + eIdx + 1}`;
          while (takenConnIds.has(cid)) cid += "x";
          takenConnIds.add(cid);
          const ports = router?.resolveAnchorPorts
            ? router.resolveAnchorPorts(nodeMap.get(fromId), nodeMap.get(toId), "auto", "auto")
            : { fromPort: "auto", toPort: "auto" };
          allConns.push({
            id: cid,
            fromId,
            toId,
            fromPort: ports.fromPort || "auto",
            toPort: ports.toPort || "auto",
            routing: se.style === "curved" || se.kind === "curved" ? "curved" : "orthogonal",
            label: String(se.label || ""),
          });
        });
      }

      const checked = codec.normalizeBoardState({
        nodes: allNodes,
        connectors: allConns,
        viewport: cur.viewport,
      }, true);
      boardStudio.replaceState(checked);
      boardStudio.fitAll?.();
      locations.push({ module: "BOARD", label: `다이어그램 요소 ${addedCount}개`, range: `요소 ${checked.nodes.length}개` });
      return true;
    }

    // 연출(PD-387)이 쓰는 보드 쪽 도움: 있는 노드의 틀들과, 이 그래프 연산이 놓을 노드의 틀들(적용과 같은 배치 함수, 앞 그래프의 틀은 `existing`에 넣어 받는다).
    const boardExistingFrames = () => {
      const state = host.__CONSORSOFFICE_BASE_BOARD_HOST__?.getBoardStudio?.()?.getState?.();
      return (state?.nodes || []).map(({ x, y, w, h }) => ({ x, y, w, h }));
    };
    const boardNewFrames = (op, existing) => computeLayeredGraphCoordinates(
      Array.isArray(op.nodes) ? op.nodes : [],
      Array.isArray(op.edges) ? op.edges : [],
      existing,
      op.direction,
    );

    function boardEntries(op, entries, change) {
      const kind = String(op.op || op.type || op.kind || "").trim();
      if (kind === "board.update_node") {
        entries.push(change("replace", `노드 수정 (${op.nodeId || ""})`, "", String(op.text ?? ""), { module: "BOARD", label: "보드 캔버스" }, { op }));
        return;
      }
      if (kind === "board.delete_node") {
        entries.push(change("replace", `노드 삭제 (${op.nodeId || ""})`, String(op.nodeId || ""), "", { module: "BOARD", label: "보드 캔버스" }, { op }));
        return;
      }
      const nodes = Array.isArray(op.nodes) ? op.nodes : [];
      const edges = Array.isArray(op.edges) ? op.edges : [];
      const summary = nodes.slice(0, 6).map((n) => n.text || n.label || n.id).join(" · ");
      entries.push(change("insert", `다이어그램 추가 (노드 ${nodes.length}개 · 연결선 ${edges.length}개)`, "", summary, { module: "BOARD", label: "보드 캔버스" }, { op }));
    }

    function boardFingerprint() {
      const st = host.__CONSORSOFFICE_BASE_BOARD_HOST__?.getBoardStudio?.()?.getState?.();
      return st ? JSON.stringify({ n: st.nodes?.length || 0, c: st.connectors?.length || 0, ids: (st.nodes || []).map((x) => [x.id, x.text]) }) : "";
    }

    async function locateTarget(loc, { docBlocksOf }) {
      if (!loc || typeof loc !== "object") return false;
      const mod = String(loc.module || getActiveModule()).toUpperCase();
      if (mod !== getActiveModule() && typeof activatePane === "function") {
        await activatePane(mod);
      }
      if (mod === "HWP" && getEmbedHwpHost()) return locateHwpTarget(loc);
      if (mod === "PDF") return locatePdfTarget(loc);
      if (mod === "SHEET") {
        const sc = getSheetController();
        const sheetName = String(loc.sheet || getActiveSheetName());
        if (sheetName && sheetName !== getActiveSheetName() && sheetDataStore?.[sheetName]) {
          await sc?.switchSheetTab?.(sheetName);
        }
        const rangeText = String(loc.range || loc.label || "").trim().toUpperCase();
        const names = host.__CONSORSOFFICE_SHEET_NAMES__;
        const nameBox = document.getElementById("active-cell-ref");
        if (rangeText && names?.parseAddress(rangeText) && nameBox) {
          nameBox.textContent = rangeText;
          const ev = typeof host.KeyboardEvent === "function"
            ? new host.KeyboardEvent("keydown", { key: "Enter", bubbles: true })
            : { type: "keydown", key: "Enter", target: nameBox };
          nameBox.dispatchEvent(ev);
          return true;
        }
        return false;
      }
      if (mod === "DOC" || mod === "HWP") {
        const editor = document.getElementById("doc-editor");
        let target = null;
        if (Number.isInteger(loc.tableIndex) && loc.tableIndex >= 0 && editor) {
          const docTables = Array.from(editor.querySelectorAll?.("table") || [])
            .filter((t) => !t.classList?.contains?.("eo-doc-chart-data"));
          target = docTables[Math.min(docTables.length - 1, loc.tableIndex)] || null;
        }
        if (!target) {
          const blocks = docBlocksOf(editor);
          const idx = Number.isInteger(loc.paragraphIndex) ? loc.paragraphIndex : 0;
          target = blocks[Math.max(0, Math.min(blocks.length - 1, idx))];
        }
        if (!target) return false;
        target.scrollIntoView?.({ block: "center" });
        editor.focus?.();
        const sel = host.getSelection?.();
        if (sel && document.createRange) {
          const range = document.createRange();
          range.setStart(target, 0);
          range.setEnd(target, 0);
          sel.removeAllRanges?.();
          sel.addRange?.(range);
        }
        return true;
      }
      if (mod === "SLIDE") {
        const idx = Number.isInteger(loc.slideIndex)
          ? loc.slideIndex
          : Math.max(0, (Number.parseInt(String(loc.label || "").replace(/\D+/g, ""), 10) || 1) - 1);
        if (idx < 0 || idx >= (slideDeckState?.length || 0)) return false;
        getWorkspacePanels()?.renderSlideDeck?.(idx);
        document.getElementById("slide-thumb-list")?.querySelector(`[data-slide-idx="${idx}"]`)?.focus?.();
        return true;
      }
      return mod === "BASE" || mod === "BOARD";
    }

    return {
      getEmbedHwpHost,
      getHwpSnapshot: () => cachedHwpSnapshot,
      refreshHwpSnapshot,
      ensureHwpParagraphsCached,
      prefetchHwpBeforeForOps,
      maxHwpParagraphIndex,
      extractHwpContextAsync,
      getHwpSelectionLabel,
      getHwpCommandTarget,
      hwpEntries,
      hwpFingerprint,
      verifyHwpFingerprintAsync,
      applyHwpOperations,
      canUndoHwpSync,
      canUndoHwpTurnAsync,
      undoHwpTurn,
      locateHwpTarget,
      readDocBlocksTool,
      readHwpOutlineTool,
      readHwpFieldsTool,
      readHwpTableRowsTool,
      verifyDocNumbersTool,
      readBaseRecordsTool: (args) => host.__CONSORSOFFICE_BASE_BOARD_HOST__?.readBaseRecordsTool?.(args) || "테이블이 비어 있습니다.",
      extractPdfContext,
      searchPdfPagesTool,
      locatePdfTarget,
      locateTarget,
      applyBaseOperationsBatch,
      baseEntries,
      baseFingerprint,
      applyBoardOperationsBatch,
      boardEntries,
      boardFingerprint,
      getHwpFrame,
      hwpParagraphRect,
      hwpParagraphInfo,
      previewHwpText,
      highlightHwpTarget,
      clearHwpHighlight,
      boardExistingFrames,
      boardNewFrames,
    };
  }

  host.__CONSORSOFFICE_CREATE_COPILOT_EXT_OPS__ = createCopilotExtOps;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
