(function (host) {
  "use strict";

  // Bounded RFC-4180 CSV/TSV & JSON data-source parser + batch-merge helper for DOC mail merge (`PD-426`).
  const MAX_SOURCE_BYTES = 2 * 1024 * 1024;
  const STR_COLLATOR = typeof Intl !== "undefined" && typeof Intl.Collator === "function" ? new Intl.Collator() : null;
  const MAX_RECORDS = 500;
  const MAX_COLS = 64;
  const MAX_BATCH_MERGE_RECORDS = 100;

  const MAX_COLS_ERROR = "열 수가 상한(" + MAX_COLS + "열)을 초과했습니다.";

  function parseDelimited(text, delim) {
    const rows = [];
    let row = [];
    let cell = "";
    let inQuotes = false;
    let afterQuote = false;
    let error = "";
    const pushCell = () => {
      if (row.length >= MAX_COLS) {
        error = MAX_COLS_ERROR;
        return false;
      }
      row.push(cell.trim());
      cell = "";
      afterQuote = false;
      return true;
    };
    const finishRow = () => {
      if (!pushCell()) return false;
      if (row.some((v) => v !== "")) rows.push(row);
      row = [];
      return true;
    };
    for (let i = 0; i < text.length; i += 1) {
      const ch = text[i];
      if (inQuotes) {
        if (ch === '"' && text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else if (ch === '"') {
          inQuotes = false;
          afterQuote = true;
        } else {
          cell += ch;
        }
      } else if (afterQuote) {
        if (ch === delim) {
          if (!pushCell()) break;
        } else if (ch === "\r" || ch === "\n") {
          if (ch === "\r" && text[i + 1] === "\n") i += 1;
          if (!finishRow()) break;
          if (rows.length > MAX_RECORDS + 1) break;
        } else if (ch !== " " && ch !== "\t") {
          error = "따옴표 표기가 올바르지 않습니다.";
          break;
        }
      } else if (ch === '"') {
        if (cell.trim() === "") {
          cell = "";
          inQuotes = true;
        } else {
          error = "따옴표 표기가 올바르지 않습니다.";
          break;
        }
      } else if (ch === delim) {
        if (!pushCell()) break;
      } else if (ch === "\r" || ch === "\n") {
        if (ch === "\r" && text[i + 1] === "\n") i += 1;
        if (!finishRow()) break;
        if (rows.length > MAX_RECORDS + 1) break;
      } else {
        cell += ch;
      }
    }
    if (!error && inQuotes) error = "따옴표가 닫히지 않았습니다.";
    if (!error && (cell !== "" || row.length > 0 || afterQuote)) {
      if (!finishRow()) error = error || MAX_COLS_ERROR;
    }
    return { rows, error };
  }

  function utf8BytesExceed(text, limit) {
    if (text.length > limit) return true;
    if (text.length * 3 <= limit) return false;
    let bytes = 0;
    for (let i = 0; i < text.length; i += 1) {
      const c = text.charCodeAt(i);
      if (c < 0x80) bytes += 1;
      else if (c < 0x800) bytes += 2;
      else if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length) {
        const next = text.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          bytes += 4;
          i += 1;
        } else {
          bytes += 3;
        }
      } else {
        bytes += 3;
      }
      if (bytes > limit) return true;
    }
    return false;
  }

  function parseDataSourceText(rawText, fileName) {
    const text = String(rawText ?? "").replace(/^\uFEFF/, "");
    if (!text.trim()) return { error: "데이터 원본이 비어 있습니다." };
    if (utf8BytesExceed(text, MAX_SOURCE_BYTES)) return { error: "데이터 원본 크기가 2 MiB 한도를 초과했습니다." };
    const lower = String(fileName || "").toLowerCase();
    if (lower.endsWith(".json") || text.trim().startsWith("[")) {
      try {
        const parsed = JSON.parse(text);
        if (!Array.isArray(parsed) || parsed.length === 0) return { error: "JSON 배열 레코드가 비어 있습니다." };
        if (parsed.length > MAX_RECORDS) return { error: "레코드 수가 상한(" + MAX_RECORDS + "건)을 초과했습니다." };
        const fieldSet = new Set();
        const records = [];
        for (const item of parsed) {
          if (!item || typeof item !== "object" || Array.isArray(item)) {
            return { error: "JSON 레코드는 객체여야 합니다." };
          }
          if (Object.keys(item).length > MAX_COLS) return { error: MAX_COLS_ERROR };
          const rec = Object.create(null);
          for (const k of Object.keys(item)) {
            const key = String(k).trim();
            if (!key) continue;
            const value = item[k];
            if (value !== null && typeof value === "object") {
              return { error: "JSON 필드 값은 문자열·숫자·불리언·null만 지원합니다." };
            }
            fieldSet.add(key);
            if (fieldSet.size > MAX_COLS) return { error: MAX_COLS_ERROR };
            rec[key] = value === null || value === undefined ? "" : String(value);
          }
          if (Object.keys(rec).length === 0) return { error: "필드가 없는 JSON 레코드가 있습니다." };
          records.push(rec);
        }
        return records.length > 0 ? { fields: [...fieldSet], records } : { error: "유효한 레코드가 없습니다." };
      } catch {
        return { error: "JSON 형식이 올바르지 않습니다." };
      }
    }
    const firstLine = text.split(/\r?\n/, 1)[0] || "";
    const delim = lower.endsWith(".tsv") || (firstLine.includes("\t") && !firstLine.includes(",")) ? "\t" : ",";
    const parsedRows = parseDelimited(text, delim);
    if (parsedRows.error) return { error: parsedRows.error };
    const rows = parsedRows.rows;
    if (rows.length < 2) return { error: "머리글 행과 1건 이상의 데이터 행이 필요합니다." };
    if (rows.length - 1 > MAX_RECORDS) return { error: "레코드 수가 상한(" + MAX_RECORDS + "건)을 초과했습니다." };
    const fields = rows[0].map((h, i) => h || "열" + (i + 1));
    const records = [];
    for (const r of rows.slice(1)) {
      for (let i = fields.length; i < r.length; i += 1) {
        if (r[i] !== "") return { error: "데이터 행의 열 수가 머리글 열 수를 초과했습니다." };
      }
      const rec = Object.create(null);
      for (let i = 0; i < fields.length; i += 1) rec[fields[i]] = r[i] ?? "";
      records.push(rec);
    }
    return { fields, records };
  }

  function evalRuleCond(actual, op, expected) {
    const a = String(actual ?? "").trim();
    const b = String(expected ?? "").trim();
    if (op === "==") return a === b;
    if (op === "!=") return a !== b;
    if (op === "empty") return a === "";
    if (op === "notEmpty") return a !== "";
    if (op === "contains") return b !== "" && a.includes(b);
    if (op === "<" || op === ">" || op === "<=" || op === ">=") {
      const na = Number(a);
      const nb = Number(b);
      const bothNum = a !== "" && b !== "" && Number.isFinite(na) && Number.isFinite(nb);
      const cmp = bothNum ? (na - nb) : (STR_COLLATOR ? STR_COLLATOR.compare(a, b) : (a < b ? -1 : a > b ? 1 : 0));
      if (op === "<") return cmp < 0;
      if (op === ">") return cmp > 0;
      if (op === "<=") return cmp <= 0;
      return cmp >= 0;
    }
    return false;
  }

  function normalizeOptions(options) {
    const opts = options && typeof options === "object" ? options : {};
    return {
      prompts: opts.prompts && typeof opts.prompts === "object" ? opts.prompts : null,
      bookmarks: opts.bookmarks && typeof opts.bookmarks === "object" ? opts.bookmarks : null,
      recordNumber: Number.isFinite(Number(opts.recordNumber)) ? Number(opts.recordNumber) : undefined,
      mergeSeq: Number.isFinite(Number(opts.mergeSeq)) ? Number(opts.mergeSeq) : undefined,
    };
  }

  function formatMergeNumber(value, pattern) {
    const n = Math.max(0, Math.trunc(Number(value) || 0));
    const raw = String(pattern ?? "");
    return /^0+$/.test(raw) ? String(n).padStart(raw.length, "0") : String(n);
  }

  function fieldValue(map, key, opts) {
    const name = String(key || "").trim();
    if (!name) return undefined;
    if (Object.hasOwn(map, name)) return map[name];
    if (opts.prompts && Object.hasOwn(opts.prompts, name)) return opts.prompts[name];
    return undefined;
  }

  function renderTokens(text, record, substituteFields, options) {
    const map = record || {};
    const opts = normalizeOptions(options);
    return String(text || "").replace(/\{\{((?:[^{}]|\{\{[^{}]*\}\})*)\}\}/g, (full, rawInner) => {
      const inner = String(rawInner || "").trim();
      if (inner.startsWith("GREETING:")) {
        const parts = inner.slice("GREETING:".length).split("|");
        if (parts.length < 4) return full;
        const pre = parts[0];
        const fld = parts[1];
        const suf = parts[2];
        const fallback = parts.slice(3).join("|");
        const val = String(fieldValue(map, fld, opts) ?? "").trim();
        if (!val) return String(fallback || "");
        return [pre, val + suf].filter((s) => String(s || "").trim() !== "").join(" ");
      }
      if (inner.startsWith("IF:")) {
        const parts = inner.slice("IF:".length).split("|");
        if (parts.length < 5) return full;
        const fld = parts[0];
        const op = parts[1];
        const exp = parts[2];
        const tTxt = parts[3];
        const fTxt = parts.slice(4).join("|");
        const actual = fieldValue(map, fld, opts) ?? "";
        const chosen = evalRuleCond(actual, String(op || "").trim(), exp) ? tTxt : fTxt;
        return String(chosen || "").includes("{{") ? renderTokens(chosen, map, substituteFields, opts) : String(chosen || "");
      }
      if (inner.startsWith("SKIPIF:") || inner.startsWith("NEXTIF:") || inner === "NEXT") return "";
      if (inner.startsWith("ASK:")) {
        const parts = inner.slice("ASK:".length).split("|");
        const key = String(parts[0] || "").trim();
        if (!key) return "";
        const once = parts.length >= 4 && parts[parts.length - 1] === "once";
        const fallback = (once ? parts.slice(2, -1) : parts.slice(2)).join("|");
        if (opts.prompts && !Object.hasOwn(opts.prompts, key) && fallback !== "") opts.prompts[key] = fallback;
        return "";
      }
      if (inner.startsWith("FILLIN:")) {
        const parts = inner.slice("FILLIN:".length).split("|");
        const prompt = String(parts[0] || "").trim();
        const once = parts.length >= 3 && parts[parts.length - 1] === "once";
        const fallback = (once ? parts.slice(1, -1) : parts.slice(1)).join("|");
        const key = "FILLIN:" + prompt;
        if (opts.prompts && Object.hasOwn(opts.prompts, key)) return String(opts.prompts[key] ?? "");
        return fallback;
      }
      if (inner.startsWith("SETBOOKMARK:")) {
        const parts = inner.slice("SETBOOKMARK:".length).split("|");
        const name = String(parts[0] || "").trim();
        const rawValue = parts.slice(1).join("|");
        const value = rawValue.includes("{{") ? renderTokens(rawValue, map, substituteFields, opts) : rawValue;
        if (name && opts.bookmarks) opts.bookmarks[name] = value;
        return value;
      }
      if (inner.startsWith("REF:")) {
        const parts = inner.slice("REF:".length).split("|");
        const name = String(parts[0] || "").trim();
        const fallback = parts.slice(1).join("|");
        if (opts.bookmarks && Object.hasOwn(opts.bookmarks, name)) return String(opts.bookmarks[name] ?? "");
        if (opts.prompts && Object.hasOwn(opts.prompts, name)) return String(opts.prompts[name] ?? "");
        return fallback;
      }
      const numberMatch = /^(MERGERC|MERGEREC|MERGESEQ)(?::(.*))?$/.exec(inner);
      if (numberMatch) {
        const value = numberMatch[1] === "MERGESEQ" ? opts.mergeSeq : opts.recordNumber;
        if (value === undefined) return full;
        return formatMergeNumber(value, numberMatch[2]);
      }
      if (substituteFields) {
        const key = inner;
        const value = fieldValue(map, key, opts);
        if (value !== undefined) return String(value ?? "");
      }
      return full;
    });
  }

  // Rules and field tokens are evaluated in one left-to-right pass: record values that contain
  // `{{...}}` are emitted literally instead of being expanded again by a later pass.
  function renderMailMergeText(text, record, options) {
    return renderTokens(text, record, true, options);
  }

  function evalMailRules(text, record, options) {
    return renderTokens(text, record, false, options);
  }

  function collectMergePrompts(text) {
    const prompts = [];
    const seen = new Set();
    for (const m of String(text || "").matchAll(/\{\{([^}]+)\}\}/g)) {
      const inner = String(m[1] || "").trim();
      if (inner.startsWith("ASK:")) {
        const parts = inner.slice("ASK:".length).split("|");
        const key = String(parts[0] || "").trim();
        if (!key) continue;
        const id = "ask:" + key;
        if (seen.has(id)) continue;
        seen.add(id);
        const askOnce = parts.length >= 4 && parts[parts.length - 1] === "once";
        prompts.push({
          id,
          kind: "ask",
          key,
          mapKey: key,
          label: String(parts[1] || "").trim() || key,
          defaultValue: (askOnce ? parts.slice(2, -1) : parts.slice(2)).join("|"),
          askOnce,
        });
      } else if (inner.startsWith("FILLIN:")) {
        const parts = inner.slice("FILLIN:".length).split("|");
        const label = String(parts[0] || "").trim();
        if (!label) continue;
        const id = "fillin:" + label;
        if (seen.has(id)) continue;
        seen.add(id);
        const askOnce = parts.length >= 3 && parts[parts.length - 1] === "once";
        prompts.push({
          id,
          kind: "fillin",
          key: label,
          mapKey: "FILLIN:" + label,
          label,
          defaultValue: (askOnce ? parts.slice(1, -1) : parts.slice(1)).join("|"),
          askOnce,
        });
      }
    }
    return prompts;
  }

  function defaultPromptValues(text) {
    const out = Object.create(null);
    for (const prompt of collectMergePrompts(text)) out[prompt.mapKey] = prompt.defaultValue;
    return out;
  }

  function shouldSkipRecord(docText, record) {
    const map = record || {};
    const re = /\{\{SKIPIF:([^|}]*)\|([^|}]*)\|([^}]*)\}\}/g;
    for (const m of String(docText || "").matchAll(re)) {
      const actual = map[String(m[1] || "").trim()] ?? "";
      if (evalRuleCond(actual, String(m[2] || "").trim(), m[3])) return true;
    }
    return false;
  }

  function formatRecordPreview(docText, record, replaceFn, options) {
    const sample = String(docText || "").trim().slice(0, 600);
    const map = record || {};
    return typeof replaceFn === "function" ? replaceFn(sample, map, options) : renderMailMergeText(sample, map, options);
  }

  function parseA1Ref(ref) {
    const m = /^([A-Za-z]{1,3})([1-9][0-9]*)$/.exec(String(ref || "").trim());
    if (!m) return null;
    const parsed = host.__CONSORSOFFICE_SHEET_REFS__.parseRef(m[1] + m[2]);
    return parsed ? { col: parsed.col - 1, row: parsed.row } : null;
  }

  function cellText(cell) {
    for (const key of ["display", "value", "raw"]) {
      const v = cell[key];
      if (v !== undefined && v !== null) {
        const s = String(v).trim();
        if (s !== "") return s;
      }
    }
    return "";
  }

  function extractSheetRows(sheet) {
    const cells = Array.isArray(sheet?.cells) ? sheet.cells : [];
    const rowMap = new Map();
    let maxCol = 0;
    let colOverflow = false;
    for (const cell of cells) {
      if (!cell || typeof cell !== "object") continue;
      const pos = parseA1Ref(cell.ref);
      if (!pos) continue;
      const val = cellText(cell);
      if (val === "") continue;
      if (pos.col >= MAX_COLS) {
        colOverflow = true;
        continue;
      }
      let arr = rowMap.get(pos.row);
      if (!arr) {
        arr = [];
        rowMap.set(pos.row, arr);
      }
      arr[pos.col] = val;
      if (pos.col + 1 > maxCol) maxCol = pos.col + 1;
    }
    const rowNums = Array.from(rowMap.keys()).sort((a, b) => a - b);
    return { rowMap, rowNums, maxCol, colOverflow };
  }

  function parseWorkbookSheets(sheets, requestedSheet) {
    if (!Array.isArray(sheets) || sheets.length === 0) return { error: "워크북에 시트가 없습니다." };
    const sheetNames = sheets.map((s, idx) => String(s?.name || ("Sheet" + (idx + 1))));
    let idx = 0;
    if (requestedSheet) {
      const found = sheetNames.indexOf(String(requestedSheet));
      if (found < 0) return { error: "선택한 시트를 찾을 수 없습니다.", sheetNames, activeSheet: sheetNames[0] };
      idx = found;
    }
    let parsed = extractSheetRows(sheets[idx]);
    if (!requestedSheet && parsed.rowNums.length < 2 && sheets.length > 1) {
      for (let i = 1; i < sheets.length; i += 1) {
        const cand = extractSheetRows(sheets[i]);
        if (cand.rowNums.length >= 2) {
          idx = i;
          parsed = cand;
          break;
        }
      }
    }
    const { rowMap, rowNums, maxCol, colOverflow } = parsed;
    if (colOverflow) {
      return { error: "열 수가 상한(" + MAX_COLS + "열)을 초과했습니다.", sheetNames, activeSheet: sheetNames[idx] };
    }
    if (rowNums.length < 2) {
      return { error: "머리글 행과 1건 이상의 데이터 행이 필요합니다.", sheetNames, activeSheet: sheetNames[idx] };
    }
    if (rowNums.length - 1 > MAX_RECORDS) {
      return { error: "레코드 수가 상한(" + MAX_RECORDS + "건)을 초과했습니다.", sheetNames, activeSheet: sheetNames[idx] };
    }
    const hdrRow = rowMap.get(rowNums[0]) || [];
    const colCount = Math.min(MAX_COLS, Math.max(maxCol, hdrRow.length));
    const fields = [];
    for (let c = 0; c < colCount; c += 1) fields.push(String(hdrRow[c] || "").trim() || ("열" + (c + 1)));
    const records = rowNums.slice(1).map((rNum) => {
      const src = rowMap.get(rNum) || [];
      const rec = Object.create(null);
      for (let c = 0; c < fields.length; c += 1) rec[fields[c]] = src[c] ?? "";
      return rec;
    });
    return { fields, records, sheetNames, activeSheet: sheetNames[idx] };
  }

  async function decodeXlsxForMailMerge(bytes, fileName, invoke, b64Fn, btoaFn) {
    const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
    if (data.length === 0) return { error: "데이터 원본이 비어 있습니다." };
    if (data.length > MAX_SOURCE_BYTES) return { error: "데이터 원본 크기가 2 MiB 한도를 초과했습니다." };
    if (typeof invoke !== "function" || typeof b64Fn !== "function") {
      return { error: "통합 문서 디코더를 사용할 수 없습니다." };
    }
    try {
      const sourceBase64 = b64Fn(data, btoaFn);
      const req = {
        action: "decode",
        fileName: String(fileName || "recipients.xlsx"),
        sourceBase64,
        maxRows: MAX_RECORDS + 2,
        maxCols: MAX_COLS,
        strictGridLimits: true,
      };
      const res = await invoke("convert_document_format", JSON.stringify(req));
      if (res?.status !== "OK" || res?.module !== "SHEET" || !Array.isArray(res.sheets)) {
        return { error: res?.error || "통합 문서를 읽지 못했습니다." };
      }
      const truncated = Array.isArray(res.warnings)
        && res.warnings.some((w) => /편집기 격자.*가져오지 않았습니다/.test(String(w)));
      if (truncated) {
        return { error: "데이터 원본이 허용 한도(" + MAX_RECORDS + "건 / " + MAX_COLS + "열)를 초과했습니다." };
      }
      return { sheets: res.sheets };
    } catch (err) {
      return { error: "통합 문서를 읽지 못했습니다" + (err?.message ? ": " + err.message : ".") };
    }
  }

  host.__CONSORSOFFICE_DOC_MAILMERGE_DATA__ = {
    MAX_SOURCE_BYTES,
    MAX_RECORDS,
    MAX_COLS,
    MAX_BATCH_MERGE_RECORDS,
    parseDataSourceText,
    parseWorkbookSheets,
    decodeXlsxForMailMerge,
    parseA1Ref,
    renderMailMergeText,
    evalMailRules,
    shouldSkipRecord,
    formatRecordPreview,
    collectMergePrompts,
    defaultPromptValues,
    formatMergeNumber,
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
