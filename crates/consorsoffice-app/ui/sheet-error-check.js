(function (host) {
  "use strict";

  // 수식 > 수식 분석 > 오류 검사 (PD-454, PD-489): checks 11 formula error values plus 3 non-error rules
  // (일관성 없는 수식, 텍스트로 저장된 숫자, 인접 셀을 생략하는 수식), with rule options persisted
  // in localStorage and ignored errors synced to workbook sheet layout (`ignoredErrors`, XLSX/ODS roundtrip).

  const MAX_SCANNED_CELLS = 400000;
  const MAX_LISTED = 1000;
  const MAX_IGNORED = 4096;
  const RULES_STORAGE_KEY = "consorsoffice.sheet.error-check-rules";
  const DEFAULT_RULES = Object.freeze({ evalError: true, inconsistent: true, numberAsText: true, omittedAdjacent: true });
  const ERROR_RE = /^#(?:DIV\/0!|N\/A|NAME\?|NULL!|NUM!|REF!|VALUE!|SPILL!|CALC!|BLOCKED!|CONNECT!)$/;
  const NUM_LITERAL_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
  const ADJ_CALL_RE = /\b(?:SUM|AVERAGE|COUNT|MIN|MAX)\s*\(\s*(\$?[A-Za-z]{1,3}\$?[1-9][0-9]*)\s*:\s*(\$?[A-Za-z]{1,3}\$?[1-9][0-9]*)\s*\)/gi;
  const A1_REF_RE = /^(\$?)([A-Za-z]{1,3})(\$?)([1-9][0-9]*)$/;

  const EXPLAIN = {
    "#DIV/0!": "수식이 0이나 빈 셀로 나눕니다.",
    "#N/A": "수식이나 함수에 쓸 수 있는 값이 없습니다.",
    "#NAME?": "수식에 알 수 없는 텍스트가 있습니다.",
    "#NULL!": "서로 겹치지 않는 두 영역의 교차 부분을 지정했습니다.",
    "#NUM!": "수식이나 함수에 올바르지 않은 숫자 값이 있습니다.",
    "#REF!": "셀 참조가 올바르지 않습니다.",
    "#VALUE!": "수식에 데이터 형식이 맞지 않는 셀이 있습니다.",
    "#SPILL!": "수식 결과를 채울 자리가 비어 있지 않습니다.",
    "#CALC!": "수식을 계산하지 못했습니다.",
    "#BLOCKED!": "보안 설정에 따라 수식 계산이 차단되었습니다.",
    "#CONNECT!": "외부 데이터 원본에 연결할 수 없습니다.",
    "일관성 없는 수식": "이 셀의 수식이 같은 행 또는 열의 인접한 수식 구조와 다릅니다.",
    "텍스트로 저장된 숫자": "이 셀의 숫자가 텍스트로 서식이 지정되었거나 아포스트로피가 앞에 있습니다.",
    "인접 셀을 생략하는 수식": "이 수식은 인접한 숫자 셀을 계산 범위에서 누락합니다.",
  };
  const MESSAGES = {
    none: "오류 검사: 오류가 없음",
    scan: "셀이 너무 많아 오류를 검사할 수 없음",
    truncated: "오류가 너무 많아 처음 " + MAX_LISTED + "개만 검사",
  };

  let sessionRules = { ...DEFAULT_RULES };

  function cleanRules(raw) {
    if (!raw || typeof raw !== "object") return { ...DEFAULT_RULES };
    return {
      evalError: raw.evalError !== false,
      inconsistent: raw.inconsistent !== false,
      numberAsText: raw.numberAsText !== false,
      omittedAdjacent: raw.omittedAdjacent !== false,
    };
  }

  function loadRules() {
    try {
      const storage = host.localStorage;
      const mig = host.__CONSORSOFFICE_STORAGE_MIGRATION__;
      const stored = mig?.readStorageItem ? mig.readStorageItem(storage, RULES_STORAGE_KEY) : storage?.getItem?.(RULES_STORAGE_KEY);
      const raw = JSON.parse(stored ?? "null");
      if (raw && typeof raw === "object") {
        sessionRules = cleanRules(raw);
        return sessionRules;
      }
    } catch {
      // Blocked storage falls back to session memory.
    }
    return { ...sessionRules };
  }

  function saveRules(rules) {
    sessionRules = cleanRules(rules);
    try {
      host.localStorage?.setItem?.(RULES_STORAGE_KEY, JSON.stringify(sessionRules));
    } catch {
      // Blocked storage keeps rule state in memory for the window session.
    }
    return sessionRules;
  }

  function parseRefFast(ref, fallback) {
    const n = ref.length;
    if (n < 2 || n > 10) return fallback(ref);
    let i = 0;
    let col = 0;
    while (i < n && i < 3) {
      const c = ref.charCodeAt(i);
      if (c >= 65 && c <= 90) col = col * 26 + (c - 64);
      else if (c >= 97 && c <= 122) col = col * 26 + (c - 96);
      else break;
      i += 1;
    }
    if (i === 0 || i === n || col > 16384) return fallback(ref);
    const firstDigit = ref.charCodeAt(i);
    if (firstDigit < 49 || firstDigit > 57) return fallback(ref);
    let row = firstDigit - 48;
    i += 1;
    while (i < n) {
      const d = ref.charCodeAt(i);
      if (d < 48 || d > 57) return fallback(ref);
      row = row * 10 + (d - 48);
      i += 1;
    }
    return row <= 1048576 ? { row, col } : fallback(ref);
  }

  function toR1C1Token(rawRef, baseRow, baseCol, parseRef) {
    const m = A1_REF_RE.exec(rawRef);
    if (!m) return null;
    const p = parseRefFast(m[2] + m[4], parseRef);
    if (!p) return null;
    const rPart = m[3] ? "R" + p.row : "R[" + (p.row - baseRow) + "]";
    const cPart = m[1] ? "C" + p.col : "C[" + (p.col - baseCol) + "]";
    return rPart + cPart;
  }

  function r1c1Signature(formula, baseRow, baseCol, parseRef) {
    const raw = String(formula || "");
    const src = raw.charCodeAt(0) === 61 ? raw.slice(1) : raw;
    const len = src.length;
    let simple = true;
    for (let i = 0; i < len; i += 1) {
      const c = src.charCodeAt(i);
      if (c <= 32 || c === 34 || c === 36 || (c >= 65 && c <= 90) || (c >= 97 && c <= 122)) {
        simple = false;
        break;
      }
    }
    if (simple) return src;
    let out = "";
    let i = 0;
    while (i < len) {
      const c = src.charCodeAt(i);
      if (c === 34) {
        let j = i + 1;
        while (j < len) {
          if (src.charCodeAt(j) === 34 && src.charCodeAt(j + 1) === 34) j += 2;
          else if (src.charCodeAt(j) === 34) {
            j += 1;
            break;
          } else j += 1;
        }
        out += src.slice(i, j);
        i = j;
        continue;
      }
      if (c <= 32) {
        i += 1;
        continue;
      }
      if ((c >= 48 && c <= 57) || (c === 46 && i + 1 < len && src.charCodeAt(i + 1) >= 48 && src.charCodeAt(i + 1) <= 57)) {
        let j = i;
        while (j < len) {
          const d = src.charCodeAt(j);
          if ((d >= 48 && d <= 57) || d === 46) j += 1;
          else break;
        }
        if (j < len && (src.charCodeAt(j) === 69 || src.charCodeAt(j) === 101)) {
          let k = j + 1;
          if (k < len && (src.charCodeAt(k) === 43 || src.charCodeAt(k) === 45)) k += 1;
          if (k < len && src.charCodeAt(k) >= 48 && src.charCodeAt(k) <= 57) {
            j = k + 1;
            while (j < len && src.charCodeAt(j) >= 48 && src.charCodeAt(j) <= 57) j += 1;
          }
        }
        out += src.slice(i, j);
        i = j;
        continue;
      }
      if (c === 36 || (c >= 65 && c <= 90) || (c >= 97 && c <= 122)) {
        let j = i;
        while (j < len) {
          const d = src.charCodeAt(j);
          if (d === 36 || (d >= 48 && d <= 57) || (d >= 65 && d <= 90) || (d >= 97 && d <= 122)) j += 1;
          else break;
        }
        const tok = src.slice(i, j);
        const r1c1 = src.charCodeAt(j) === 40 ? null : toR1C1Token(tok, baseRow, baseCol, parseRef);
        out += r1c1 || tok.toUpperCase();
        i = j;
        continue;
      }
      out += src[i];
      i += 1;
    }
    return out;
  }

  function buildIgnoreMatcher(ignored, parseRef) {
    if (!ignored) return () => false;
    if (typeof ignored.has === "function" && !Array.isArray(ignored)) {
      return (ref) => ignored.has(ref);
    }
    const entries = Array.isArray(ignored) ? ignored : [];
    const exactByFlag = { evalError: new Set(), formula: new Set(), numberStoredAsText: new Set(), formulaRange: new Set() };
    const rangesByFlag = { evalError: [], formula: [], numberStoredAsText: [], formulaRange: [] };
    for (const item of entries) {
      if (!item || typeof item !== "object") continue;
      const tokens = String(item.sqref || item.ref || "").trim().split(/\s+/).filter(Boolean);
      for (const tok of tokens) {
        const clean = tok.replaceAll("$", "").toUpperCase();
        const colon = clean.indexOf(":");
        if (colon < 0) {
          for (const key of ["evalError", "formula", "numberStoredAsText", "formulaRange"]) {
            if (item[key] === true) exactByFlag[key].add(clean);
          }
        } else {
          const p1 = parseRef(clean.slice(0, colon));
          const p2 = parseRef(clean.slice(colon + 1));
          if (!p1 || !p2) continue;
          const box = { r1: Math.min(p1.row, p2.row), c1: Math.min(p1.col, p2.col), r2: Math.max(p1.row, p2.row), c2: Math.max(p1.col, p2.col) };
          for (const key of ["evalError", "formula", "numberStoredAsText", "formulaRange"]) {
            if (item[key] === true) rangesByFlag[key].push(box);
          }
        }
      }
    }
    return (ref, row, col, flagKey) => {
      const f = flagKey || "evalError";
      if (exactByFlag[f]?.has(ref)) return true;
      const boxes = rangesByFlag[f];
      if (!boxes) return false;
      for (const b of boxes) {
        if (row >= b.r1 && row <= b.r2 && col >= b.c1 && col <= b.c2) return true;
      }
      return false;
    };
  }

  function isNumericCell(entry) {
    if (!entry || entry.t === "s") return false;
    const raw = String(entry.value ?? "").trim();
    return raw !== "" && !ERROR_RE.test(raw) && NUM_LITERAL_RE.test(raw) && Number.isFinite(Number(raw));
  }

  function hasIndexInRange(sorted, lo, hi, exclude) {
    if (!sorted || sorted.length === 0) return false;
    let l = 0;
    let h = sorted.length - 1;
    let hit = sorted.length;
    while (l <= h) {
      const mid = (l + h) >> 1;
      if (sorted[mid] >= lo) {
        hit = mid;
        h = mid - 1;
      } else {
        l = mid + 1;
      }
    }
    for (let i = hit; i < sorted.length && sorted[i] <= hi; i += 1) {
      if (sorted[i] !== exclude) return true;
    }
    return false;
  }

  function hasOmittedNeighbor(formula, row, col, parseRef, numericByRow, numericByCol) {
    const src = String(formula || "");
    ADJ_CALL_RE.lastIndex = 0;
    let m;
    while ((m = ADJ_CALL_RE.exec(src))) {
      const p1 = parseRef(m[1].replaceAll("$", "").toUpperCase());
      const p2 = parseRef(m[2].replaceAll("$", "").toUpperCase());
      if (!p1 || !p2) continue;
      const r1 = Math.min(p1.row, p2.row);
      const r2 = Math.max(p1.row, p2.row);
      const c1 = Math.min(p1.col, p2.col);
      const c2 = Math.max(p1.col, p2.col);
      if (c1 === c2 || r2 > r1) {
        if (r1 > 1 && hasIndexInRange(numericByRow.get(r1 - 1), c1, c2, row === r1 - 1 ? col : -1)) return true;
        if (hasIndexInRange(numericByRow.get(r2 + 1), c1, c2, row === r2 + 1 ? col : -1)) return true;
      }
      if (r1 === r2 || c2 > c1) {
        if (c1 > 1 && hasIndexInRange(numericByCol.get(c1 - 1), r1, r2, col === c1 - 1 ? row : -1)) return true;
        if (hasIndexInRange(numericByCol.get(c2 + 1), r1, r2, col === c2 + 1 ? row : -1)) return true;
      }
    }
    return false;
  }

  function pushBucket(map, key, item) {
    const cur = map.get(key);
    if (cur === undefined) map.set(key, item);
    else if (Array.isArray(cur)) cur.push(item);
    else map.set(key, [cur, item]);
  }

  function ensureSortedAxis(arr, axisKey) {
    for (let i = 1; i < arr.length; i += 1) {
      if (arr[i][axisKey] < arr[i - 1][axisKey]) {
        arr.sort((a, b) => a[axisKey] - b[axisKey]);
        return;
      }
    }
  }

  function ensureSortedNums(arr) {
    for (let i = 1; i < arr.length; i += 1) {
      if (arr[i] < arr[i - 1]) {
        arr.sort((a, b) => a - b);
        return;
      }
    }
  }

  function scanInconsistentAxis(buckets, axisKey, sigOf, marked, emit) {
    for (const bucket of buckets.values()) {
      if (!Array.isArray(bucket) || bucket.length < 3) continue;
      ensureSortedAxis(bucket, axisKey);
      const n = bucket.length;
      for (let i = 0; i < n; i += 1) {
        const item = bucket[i];
        if (marked.has(item)) continue;
        const pos = item[axisKey];
        const prev1 = i > 0 && bucket[i - 1][axisKey] === pos - 1 ? bucket[i - 1] : null;
        const next1 = i + 1 < n && bucket[i + 1][axisKey] === pos + 1 ? bucket[i + 1] : null;
        if (!prev1 && !next1) continue;
        const prev2 = prev1 && i > 1 && bucket[i - 2][axisKey] === pos - 2 ? bucket[i - 2] : null;
        const next2 = next1 && i + 2 < n && bucket[i + 2][axisKey] === pos + 2 ? bucket[i + 2] : null;
        if (!(prev1 && next1) && !(prev1 && prev2) && !(next1 && next2)) continue;
        const sig = sigOf(item);
        if (!sig) continue;
        const a = prev1 ? sigOf(prev1) : null;
        const b = next1 ? sigOf(next1) : null;
        let bad = Boolean(a && b && a === b && a !== sig);
        if (!bad && a && prev2) {
          const a2 = sigOf(prev2);
          bad = Boolean(a2 && a === a2 && a !== sig);
        }
        if (!bad && b && next2) {
          const b2 = sigOf(next2);
          bad = Boolean(b2 && b === b2 && b !== sig);
        }
        if (bad) {
          marked.add(item);
          emit(item);
        }
      }
    }
  }

  // Single-pass cell scan: avoids 400k-cell full sort, builds numeric indices lazily only when
  // aggregate range formulas exist, and scans formula consistency linearly per populated row/col.
  function scan(map, parseRef, ignored, rulesOpt) {
    const refs = Object.keys(map || {});
    if (refs.length > MAX_SCANNED_CELLS) return { refused: "scan" };
    const rules = cleanRules(rulesOpt);
    const isIgnored = buildIgnoreMatcher(ignored, parseRef);
    const formulaByRow = rules.inconsistent ? new Map() : null;
    const formulaByCol = rules.inconsistent ? new Map() : null;
    const adjCandidates = rules.omittedAdjacent ? [] : null;
    const errors = [];
    let truncated = false;
    let cutRow = Infinity;
    let cutCol = Infinity;

    const pushErr = (ref, row, col, error, flagKey, rank) => {
      if (row > cutRow || (row === cutRow && col > cutCol)) {
        truncated = true;
        return;
      }
      if (isIgnored(ref, row, col, flagKey)) return;
      errors.push({ ref, row, col, error, flagKey, _r: rank });
      if (errors.length >= MAX_LISTED * 4) {
        errors.sort((a, b) => a.row - b.row || a.col - b.col || a._r - b._r);
        errors.length = MAX_LISTED;
        truncated = true;
        cutRow = errors[MAX_LISTED - 1].row;
        cutCol = errors[MAX_LISTED - 1].col;
      }
    };

    for (let idx = 0; idx < refs.length; idx += 1) {
      const ref = refs[idx];
      const entry = map[ref];
      if (!entry) continue;
      const formula = entry.formula;
      if (formula) {
        const at = parseRefFast(ref, parseRef);
        if (!at) continue;
        if (rules.evalError) {
          const rawVal = entry.value;
          if (typeof rawVal === "string" && rawVal.length >= 4) {
            const c0 = rawVal.charCodeAt(0);
            if (c0 === 35 || c0 <= 32) {
              const trimmed = c0 === 35 ? rawVal : rawVal.trim();
              if (trimmed.charCodeAt(0) === 35 && ERROR_RE.test(trimmed)) {
                pushErr(ref, at.row, at.col, trimmed, "evalError", 0);
              }
            }
          }
        }
        if (formulaByRow) {
          const item = { ref, row: at.row, col: at.col, formula, sig: undefined };
          pushBucket(formulaByRow, at.row, item);
          pushBucket(formulaByCol, at.col, item);
        }
        if (adjCandidates && formula.indexOf("(") >= 0) {
          ADJ_CALL_RE.lastIndex = 0;
          if (ADJ_CALL_RE.test(formula)) {
            adjCandidates.push({ ref, row: at.row, col: at.col, formula });
          }
        }
      } else if (rules.numberAsText && entry.t === "s") {
        const value = String(entry.value ?? "").trim();
        if (value !== "" && NUM_LITERAL_RE.test(value) && Number.isFinite(Number(value))) {
          const at = parseRefFast(ref, parseRef);
          if (at) pushErr(ref, at.row, at.col, "텍스트로 저장된 숫자", "numberStoredAsText", 2);
        }
      }
    }

    if (formulaByRow) {
      const sigOf = (item) => {
        if (item.sig === undefined) item.sig = r1c1Signature(item.formula, item.row, item.col, parseRef);
        return item.sig;
      };
      const marked = new Set();
      const emitInconsistent = (item) => pushErr(item.ref, item.row, item.col, "일관성 없는 수식", "formula", 1);
      scanInconsistentAxis(formulaByCol, "row", sigOf, marked, emitInconsistent);
      scanInconsistentAxis(formulaByRow, "col", sigOf, marked, emitInconsistent);
    }

    if (adjCandidates && adjCandidates.length > 0) {
      const numericByRow = new Map();
      const numericByCol = new Map();
      for (let idx = 0; idx < refs.length; idx += 1) {
        const ref = refs[idx];
        const entry = map[ref];
        if (!isNumericCell(entry)) continue;
        const at = parseRefFast(ref, parseRef);
        if (!at) continue;
        let rowCols = numericByRow.get(at.row);
        if (!rowCols) {
          rowCols = [];
          numericByRow.set(at.row, rowCols);
        }
        rowCols.push(at.col);
        let colRows = numericByCol.get(at.col);
        if (!colRows) {
          colRows = [];
          numericByCol.set(at.col, colRows);
        }
        colRows.push(at.row);
      }
      for (const arr of numericByRow.values()) ensureSortedNums(arr);
      for (const arr of numericByCol.values()) ensureSortedNums(arr);
      for (const item of adjCandidates) {
        if (hasOmittedNeighbor(item.formula, item.row, item.col, parseRef, numericByRow, numericByCol)) {
          pushErr(item.ref, item.row, item.col, "인접 셀을 생략하는 수식", "formulaRange", 3);
        }
      }
    }

    errors.sort((a, b) => a.row - b.row || a.col - b.col || a._r - b._r);
    if (errors.length > MAX_LISTED) {
      errors.length = MAX_LISTED;
      truncated = true;
    }
    const out = errors.map(({ ref, row, col, error, flagKey }) => ({ ref, row, col, error, flagKey }));
    return { errors: out, truncated };
  }

  function createSheetErrorCheck(deps) {
    const { document, kit, say, grid, getActiveSheetName, getSelection, selectRange, commitIfEditing, snapshotDomSheetCells, openFormulaEval } = deps;
    const $ = (id) => document.getElementById(id);
    const ignoredBySheet = new Map();
    const layoutApi = () => host.__CONSORSOFFICE_SHEET_LAYOUT__;
    let list = [];
    let at = 0;
    let bound = false;

    function getIgnored(sheet) {
      const fromLayout = layoutApi()?.ignoredErrorsOf?.(sheet);
      if (Array.isArray(fromLayout) && fromLayout.length > 0) return fromLayout;
      return ignoredBySheet.get(sheet) ?? new Set();
    }

    function recordIgnored(sheet, item) {
      const api = layoutApi();
      const flag = item.flagKey || "evalError";
      if (api?.setIgnoredErrors) {
        const cur = structuredClone(api.ignoredErrorsOf(sheet) || []);
        const existing = cur.find((e) => e.sqref === item.ref);
        if (existing) existing[flag] = true;
        else if (cur.length < MAX_IGNORED) cur.push({ sqref: item.ref, [flag]: true });
        api.setIgnoredErrors(sheet, cur);
        return;
      }
      const set = ignoredBySheet.get(sheet) ?? new Set();
      set.add(item.ref);
      ignoredBySheet.set(sheet, set);
    }

    function show() {
      const item = list[at];
      kit.note("sheet-errcheck-cell", "셀 " + item.ref);
      kit.note("sheet-errcheck-kind", item.error);
      kit.note("sheet-errcheck-explain", EXPLAIN[item.error] ?? "");
      selectRange({ r1: item.row, c1: item.col, r2: item.row, c2: item.col });
    }

    const go = (step) => {
      at = (at + step + list.length) % list.length;
      show();
    };

    function ignoreCurrent() {
      const sheet = getActiveSheetName();
      recordIgnored(sheet, list[at]);
      list.splice(at, 1);
      if (list.length === 0) {
        kit.closeDialog("sheet-errcheck-dialog");
        say(MESSAGES.none);
        return;
      }
      go(0);
    }

    function syncOptionsDialog(rules) {
      kit.setChecked("sheet-errcheck-opt-eval", rules.evalError);
      kit.setChecked("sheet-errcheck-opt-inconsistent", rules.inconsistent);
      kit.setChecked("sheet-errcheck-opt-number-text", rules.numberAsText);
      kit.setChecked("sheet-errcheck-opt-omitted", rules.omittedAdjacent);
    }

    function refreshList() {
      const result = scan(snapshotDomSheetCells(), grid.parseRef, getIgnored(getActiveSheetName()), loadRules());
      if (result.refused || result.errors.length === 0) {
        list = [];
        kit.closeDialog("sheet-errcheck-dialog");
        say(result.refused ? MESSAGES[result.refused] : MESSAGES.none);
        return false;
      }
      list = result.errors;
      at = Math.min(at, list.length - 1);
      show();
      return true;
    }

    function bind() {
      $("btn-sheet-errcheck-steps")?.addEventListener("click", () => {
        kit.closeDialog("sheet-errcheck-dialog");
        openFormulaEval();
      });
      $("btn-sheet-errcheck-ignore")?.addEventListener("click", ignoreCurrent);
      $("btn-sheet-errcheck-edit")?.addEventListener("click", () => {
        kit.closeDialog("sheet-errcheck-dialog");
        $("formula-input")?.focus();
      });
      $("btn-sheet-errcheck-options")?.addEventListener("click", () => {
        syncOptionsDialog(loadRules());
        kit.openDialog("sheet-errcheck-opts-dialog");
      });
      $("btn-sheet-errcheck-opts-ok")?.addEventListener("click", () => {
        saveRules({
          evalError: kit.checked("sheet-errcheck-opt-eval"),
          inconsistent: kit.checked("sheet-errcheck-opt-inconsistent"),
          numberAsText: kit.checked("sheet-errcheck-opt-number-text"),
          omittedAdjacent: kit.checked("sheet-errcheck-opt-omitted"),
        });
        kit.closeDialog("sheet-errcheck-opts-dialog");
        if ($("sheet-errcheck-dialog")?.open) refreshList();
      });
      $("btn-sheet-errcheck-prev")?.addEventListener("click", () => go(-1));
      $("btn-sheet-errcheck-next")?.addEventListener("click", () => go(1));
      return true;
    }

    function open() {
      commitIfEditing();
      const result = scan(snapshotDomSheetCells(), grid.parseRef, getIgnored(getActiveSheetName()), loadRules());
      if (result.refused) {
        say(MESSAGES[result.refused]);
        return false;
      }
      if (result.errors.length === 0) {
        say(MESSAGES.none);
        return false;
      }
      bound ||= bind();
      list = result.errors;
      const sel = getSelection();
      const first = list.findIndex((e) => e.row > sel.ar || (e.row === sel.ar && e.col >= sel.ac));
      at = Math.max(first, 0);
      show();
      if (result.truncated) say(MESSAGES.truncated);
      kit.openDialog("sheet-errcheck-dialog");
      return true;
    }

    return { open, actions: { "error-check": () => Promise.resolve(open()) } };
  }

  host.__CONSORSOFFICE_SHEET_ERROR_CHECK__ = { MAX_SCANNED_CELLS, MAX_LISTED, MAX_IGNORED, EXPLAIN, MESSAGES, scan, loadRules, saveRules };
  host.__CONSORSOFFICE_CREATE_SHEET_ERROR_CHECK__ = createSheetErrorCheck;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
