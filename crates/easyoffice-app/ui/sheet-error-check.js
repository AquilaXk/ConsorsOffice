(function (host) {
  "use strict";

  // 수식 > 수식 분석 > 오류 검사 (PD-454, PD-489): checks 11 formula error values plus 3 non-error rules
  // (일관성 없는 수식, 텍스트로 저장된 숫자, 인접 셀을 생략하는 수식), with rule options persisted
  // in localStorage and ignored errors synced to workbook sheet layout (`ignoredErrors`, XLSX/ODS roundtrip).

  const MAX_SCANNED_CELLS = 400000;
  const MAX_LISTED = 1000;
  const MAX_IGNORED = 4096;
  const RULES_STORAGE_KEY = "easyoffice.sheet.error-check-rules";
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
      const raw = JSON.parse(host.localStorage?.getItem?.(RULES_STORAGE_KEY) ?? "null");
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

  function coordKey(row, col) {
    return row * 32768 + col;
  }

  function toR1C1Token(rawRef, baseRow, baseCol, parseRef) {
    const m = A1_REF_RE.exec(rawRef);
    if (!m) return null;
    const p = parseRef(m[2].toUpperCase() + m[4]);
    if (!p) return null;
    const rPart = m[3] ? "R" + p.row : "R[" + (p.row - baseRow) + "]";
    const cPart = m[1] ? "C" + p.col : "C[" + (p.col - baseCol) + "]";
    return rPart + cPart;
  }

  function r1c1Signature(formula, baseRow, baseCol, parseRef) {
    const src = String(formula || "").replace(/^=/, "");
    let out = "";
    let i = 0;
    while (i < src.length) {
      const ch = src[i];
      if (ch === '"') {
        let j = i + 1;
        while (j < src.length) {
          if (src[j] === '"' && src[j + 1] === '"') j += 2;
          else if (src[j] === '"') {
            j += 1;
            break;
          } else j += 1;
        }
        out += src.slice(i, j);
        i = j;
        continue;
      }
      if (/\s/.test(ch)) {
        i += 1;
        continue;
      }
      if (/[0-9]/.test(ch) || (ch === "." && i + 1 < src.length && /[0-9]/.test(src[i + 1]))) {
        let j = i;
        while (j < src.length && /[0-9.]/.test(src[j])) j += 1;
        if (j < src.length && (src[j] === "e" || src[j] === "E")) {
          let k = j + 1;
          if (k < src.length && (src[k] === "+" || src[k] === "-")) k += 1;
          if (k < src.length && /[0-9]/.test(src[k])) {
            j = k + 1;
            while (j < src.length && /[0-9]/.test(src[j])) j += 1;
          }
        }
        out += src.slice(i, j);
        i = j;
        continue;
      }
      if (ch === "$" || /[A-Za-z]/.test(ch)) {
        let j = i;
        while (j < src.length && /[$A-Za-z0-9]/.test(src[j])) j += 1;
        const tok = src.slice(i, j);
        const r1c1 = src[j] === "(" ? null : toR1C1Token(tok, baseRow, baseCol, parseRef);
        out += r1c1 || tok.toUpperCase();
        i = j;
        continue;
      }
      out += ch;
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

  function isInconsistentAt(sig, row, col, byCoord, sigOf) {
    const lineConsensus = (dr, dc) => {
      const a = sigOf(byCoord.get(coordKey(row - dr, col - dc)));
      const b = sigOf(byCoord.get(coordKey(row + dr, col + dc)));
      if (a && b && a === b && a !== sig) return true;
      const a2 = sigOf(byCoord.get(coordKey(row - 2 * dr, col - 2 * dc)));
      if (a && a2 && a === a2 && a !== sig) return true;
      const b2 = sigOf(byCoord.get(coordKey(row + 2 * dr, col + 2 * dc)));
      if (b && b2 && b === b2 && b !== sig) return true;
      return false;
    };
    return lineConsensus(1, 0) || lineConsensus(0, 1);
  }

  // Single-pass coordinate indexing + O(1) neighbor checks for error values and 3 non-error rules.
  function scan(map, parseRef, ignored, rulesOpt) {
    const refs = Object.keys(map || {});
    if (refs.length > MAX_SCANNED_CELLS) return { refused: "scan" };
    const rules = cleanRules(rulesOpt);
    const isIgnored = buildIgnoreMatcher(ignored, parseRef);
    const byCoord = new Map();
    const cells = [];
    for (const ref of refs) {
      const entry = map[ref];
      if (!entry) continue;
      const at = parseRef(ref);
      if (!at) continue;
      const item = { ref, row: at.row, col: at.col, entry, sig: undefined };
      cells.push(item);
      byCoord.set(coordKey(at.row, at.col), item);
    }
    cells.sort((a, b) => a.row - b.row || a.col - b.col);
    const numericByRow = new Map();
    const numericByCol = new Map();
    for (const item of cells) {
      if (!isNumericCell(item.entry)) continue;
      let rowCols = numericByRow.get(item.row);
      if (!rowCols) {
        rowCols = [];
        numericByRow.set(item.row, rowCols);
      }
      rowCols.push(item.col);
      let colRows = numericByCol.get(item.col);
      if (!colRows) {
        colRows = [];
        numericByCol.set(item.col, colRows);
      }
      colRows.push(item.row);
    }
    const sigOf = (item) => {
      if (!item || !item.entry?.formula) return null;
      if (item.sig === undefined) item.sig = r1c1Signature(item.entry.formula, item.row, item.col, parseRef);
      return item.sig;
    };

    const errors = [];
    let truncated = false;
    const pushErr = (item, error, flagKey) => {
      if (isIgnored(item.ref, item.row, item.col, flagKey)) return true;
      if (errors.length >= MAX_LISTED) {
        truncated = true;
        return false;
      }
      errors.push({ ref: item.ref, row: item.row, col: item.col, error, flagKey });
      return true;
    };

    for (const item of cells) {
      const entry = item.entry;
      const value = String(entry.value ?? "").trim();
      if (rules.evalError && entry.formula && ERROR_RE.test(value)) {
        if (!pushErr(item, value, "evalError")) break;
      }
      if (rules.inconsistent && entry.formula) {
        const mySig = sigOf(item);
        if (mySig && isInconsistentAt(mySig, item.row, item.col, byCoord, sigOf)) {
          if (!pushErr(item, "일관성 없는 수식", "formula")) break;
        }
      }
      if (rules.numberAsText && !entry.formula && entry.t === "s") {
        if (value !== "" && NUM_LITERAL_RE.test(value) && Number.isFinite(Number(value))) {
          if (!pushErr(item, "텍스트로 저장된 숫자", "numberStoredAsText")) break;
        }
      }
      if (rules.omittedAdjacent && entry.formula) {
        if (hasOmittedNeighbor(entry.formula, item.row, item.col, parseRef, numericByRow, numericByCol)) {
          if (!pushErr(item, "인접 셀을 생략하는 수식", "formulaRange")) break;
        }
      }
    }
    return { errors, truncated };
  }

  function createSheetErrorCheck(deps) {
    const { document, kit, say, grid, getActiveSheetName, getSelection, selectRange, commitIfEditing, snapshotDomSheetCells, openFormulaEval } = deps;
    const $ = (id) => document.getElementById(id);
    const ignoredBySheet = new Map();
    const layoutApi = () => host.__EASYOFFICE_SHEET_LAYOUT__;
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

  host.__EASYOFFICE_SHEET_ERROR_CHECK__ = { MAX_SCANNED_CELLS, MAX_LISTED, MAX_IGNORED, EXPLAIN, MESSAGES, scan, loadRules, saveRules };
  host.__EASYOFFICE_CREATE_SHEET_ERROR_CHECK__ = createSheetErrorCheck;
})(globalThis.__EASYOFFICE_HOST_ENV__ || globalThis);
