(function (host) {
  "use strict";

  // Sheet and workbook protection of the sheet window (PD-216): what a protected sheet allows, which cells may be
  // changed, and the guards every edit entry point asks before it changes anything. A sheet's protection is the
  // engine's `protect` JSON in the layout store (`{ on, deny: [flag], pwd, ranges }`); a cell's lock is the
  // `unlocked`, `locked` and `hideFormula` keys of its style (`sheet-look.js`) and the unlocked rows and columns of
  // the layout. The workbook's structure protection is `{ structure, windows, pwd, revisions }` kept here and in the
  // undo snapshots. A password is only ever the engine's digest (`pwd`), never text.
  //
  // Permission flags follow ECMA-376 Part 1 §18.3.1.85 (`sheetProtection`) and §18.2.28
  // (`workbookProtection`) workbook protection attributes with Korean spreadsheet labels.

  const FLAGS = [
    ["selectLockedCells", "잠긴 셀 선택"],
    ["selectUnlockedCells", "잠기지 않은 셀 선택"],
    ["formatCells", "셀 서식"],
    ["formatColumns", "열 서식"],
    ["formatRows", "행 서식"],
    ["insertColumns", "열 삽입"],
    ["insertRows", "행 삽입"],
    ["insertHyperlinks", "하이퍼링크 삽입"],
    ["deleteColumns", "열 삭제"],
    ["deleteRows", "행 삭제"],
    ["sort", "정렬"],
    ["autoFilter", "자동 필터 사용"],
    ["pivotTables", "피벗 테이블 보고서 사용"],
    ["objects", "개체 편집"],
    ["scenarios", "시나리오 편집"],
  ];
  const FLAG_NAMES = FLAGS.map(([name]) => name);
  // A sheet protected from the dialog allows selecting cells and nothing else.
  const DEFAULT_ALLOWED = ["selectLockedCells", "selectUnlockedCells"];
  // The message of the window an edit of a protected sheet opens: the spreadsheet programs' warning, whole. A window that is
  // open already is not opened again.
  const BLOCKED = "변경하려는 셀 또는 차트가 보호된 시트에 있습니다. 변경하려면 시트의 보호를 해제하세요. 암호를 입력해야 할 수도 있습니다.";
  const WORKBOOK_BLOCKED = "통합 문서 보호";
  // Ranges up to this many cells are tested cell by cell.
  const EACH_CELL_LIMIT = 40000;
  const MAX_PROTECTED_RANGES = 1000;
  const MAX_RANGE_AREAS = 256;
  const MAX_PROTECT_TEXT = 1024;
  const CREDENTIAL_KINDS = new Set(["agile", "both", "legacy", "odf"]);

  const layout = () => host.__CONSORSOFFICE_SHEET_LAYOUT__;
  const refs = () => host.__CONSORSOFFICE_SHEET_GRID_UTILS__;

  // A boolean style flag: the model keeps `true` or `""`, so a damaged value counts as set (fail-closed).
  function flagOn(value) {
    if (value === true) return true;
    if (typeof value === "string") return value !== "";
    return value !== undefined && value !== null && value !== false && value !== 0;
  }

  function hasOwn(obj, key) {
    return !!obj && Object.prototype.hasOwnProperty.call(obj, key);
  }

  function validCredential(value) {
    if (!value || typeof value !== "object" || Array.isArray(value) || !CREDENTIAL_KINDS.has(value.kind)) return false;
    if (value.kind === "agile" || value.kind === "both") {
      if (typeof value.alg !== "string" || typeof value.hash !== "string" || typeof value.salt !== "string") return false;
      if (!Number.isInteger(value.spin) || value.spin < 0 || value.spin > 0xffffffff) return false;
      if (value.kind === "both") {
        if (typeof value.key !== "string" || (value.keyAlg !== undefined && typeof value.keyAlg !== "string")) return false;
      }
      return true;
    }
    if (value.kind === "legacy") return typeof value.hash === "string" && /^[0-9a-f]{1,4}$/i.test(value.hash);
    return typeof value.key === "string" && (value.alg === undefined || typeof value.alg === "string");
  }

  // A damaged credential stays present as a digest no password and no save accepts (fail-closed).
  const credentialOrInvalid = (value) => (validCredential(value) ? structuredClone(value) : { kind: "invalid" });

  function normalizeProtect(raw) {
    if (raw === null || raw === undefined) return null;
    if (typeof raw !== "object" || Array.isArray(raw)) return { on: true, deny: [...FLAG_NAMES] };
    const on = raw.on === false ? false : true;
    const denyOk = Array.isArray(raw.deny) && raw.deny.length <= FLAG_NAMES.length && raw.deny.every((name) => typeof name === "string" && FLAG_NAMES.includes(name));
    const deny = denyOk ? FLAG_NAMES.filter((name) => raw.deny.includes(name)) : [...FLAG_NAMES];
    const out = { on, deny };
    if (hasOwn(raw, "pwd") && raw.pwd !== undefined) out.pwd = credentialOrInvalid(raw.pwd);
    if (raw.ranges !== undefined) {
      if (!Array.isArray(raw.ranges) || raw.ranges.length > MAX_PROTECTED_RANGES) {
        out.ranges = [];
      } else {
        out.ranges = [];
        for (const item of raw.ranges) {
          if (!item || typeof item !== "object" || Array.isArray(item)) continue;
          if (typeof item.name !== "string" || [...item.name].length > MAX_PROTECT_TEXT) continue;
          if (!Array.isArray(item.sqref) || item.sqref.length > MAX_RANGE_AREAS) continue;
          const sqref = item.sqref.filter((box) => typeof box === "string" && parseBox(box) !== null);
          const range = { name: item.name, sqref };
          if (hasOwn(item, "pwd") && item.pwd !== undefined) range.pwd = credentialOrInvalid(item.pwd);
          if (typeof item.descriptor === "string" && item.descriptor.length <= MAX_PROTECT_TEXT) range.descriptor = item.descriptor;
          out.ranges.push(range);
        }
      }
    }
    return out;
  }

  function normalizeWorkbook(next) {
    if (next === null || next === undefined) return null;
    if (typeof next !== "object" || Array.isArray(next)) return { structure: true, windows: false };
    const flag = (key) => (hasOwn(next, key) && next[key] !== undefined && next[key] !== null ? next[key] !== false : false);
    const structure = flag("structure");
    const windows = flag("windows");
    const hasPwd = hasOwn(next, "pwd") && next.pwd !== undefined;
    const revisions = [];
    if (Array.isArray(next.revisions) && next.revisions.length <= 16) {
      for (const pair of next.revisions) {
        if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== "string" || typeof pair[1] !== "string") continue;
        if (pair[0].length > 64 || [...pair[1]].length > MAX_PROTECT_TEXT) continue;
        revisions.push([pair[0], pair[1]]);
      }
    }
    if (!structure && !windows && !hasPwd && revisions.length === 0) return null;
    const out = { structure, windows };
    if (hasPwd) out.pwd = credentialOrInvalid(next.pwd);
    if (revisions.length > 0) out.revisions = revisions;
    return out;
  }

  function runHas(runs, i) {
    let lo = 0;
    let hi = runs.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (runs[mid][1] < i) lo = mid + 1;
      else if (runs[mid][0] > i) hi = mid - 1;
      else return true;
    }
    return false;
  }

  // Binary search whether sorted disjoint interval list `runs` wholly covers `[a, b]`.
  function runCovers(runs, a, b) {
    let lo = 0;
    let hi = runs.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const run = runs[mid];
      if (run[1] < a) lo = mid + 1;
      else if (run[0] > a) hi = mid - 1;
      else return run[1] >= b;
    }
    return false;
  }

  // ---- the sheet's protection ------------------------------------------------------------------------
  const protectOf = (sheet) => {
    const p = layout().protectOf(sheet);
    return p && p.on === true ? p : null;
  };
  const isOn = (sheet) => protectOf(sheet) !== null;
  const allows = (sheet, flag) => {
    const p = protectOf(sheet);
    if (!p) return true;
    return Array.isArray(p.deny) && !p.deny.includes(flag);
  };

  // The allowed ranges as boxes, parsed once per protection object. Each keeps its own position so a password
  // unlocks only the range it was typed for, even if a damaged file names two ranges alike.
  const boxCache = new WeakMap();
  function rangesOf(p) {
    let list = boxCache.get(p);
    if (list) return list;
    const raw = Array.isArray(p.ranges) ? p.ranges : [];
    list = raw.map((range, index) => ({
      index,
      name: range?.name,
      open: !(hasOwn(range, "pwd") && range.pwd !== undefined),
      boxes: (Array.isArray(range?.sqref) ? range.sqref : []).map(parseBox).filter(Boolean),
    }));
    boxCache.set(p, list);
    return list;
  }

  function parseBox(text) {
    const [a, b = a] = String(text).split(":");
    const p = refs().parseRef(a);
    const q = refs().parseRef(b);
    return p && q ? { r1: Math.min(p.row, q.row), c1: Math.min(p.col, q.col), r2: Math.max(p.row, q.row), c2: Math.max(p.col, q.col) } : null;
  }

  // Ranges a password opened in this window (not kept in a file or a snapshot).
  const unlockedRanges = new Set();
  const rangeKey = (sheet, range) => sheet + "\u0000" + String(range.index);

  function inOpenRange(sheet, p, row, col) {
    return rangesOf(p).some((range) => (range.open || unlockedRanges.has(rangeKey(sheet, range))) && range.boxes.some((b) => row >= b.r1 && row <= b.r2 && col >= b.c1 && col <= b.c2));
  }

  // The allowed range with a password that holds the cell, or null.
  function lockedRangeAt(sheet, row, col) {
    const p = protectOf(sheet);
    if (!p) return null;
    return rangesOf(p).find((range) => !range.open && !unlockedRanges.has(rangeKey(sheet, range)) && range.boxes.some((b) => row >= b.r1 && row <= b.r2 && col >= b.c1 && col <= b.c2)) || null;
  }

  // The boxes of the allowed ranges that are open now (without a password, or opened by one in this window).
  function openRangeBoxes(sheet) {
    const p = protectOf(sheet);
    if (!p) return [];
    return rangesOf(p)
      .filter((range) => range.open || unlockedRanges.has(rangeKey(sheet, range)))
      .flatMap((range) => range.boxes.map((b) => ({ ...b })));
  }

  // Whether the cell's own format or its row or column unlocks it. Only an exact `true` unlocks; any damaged
  // flag that says otherwise keeps the cell locked.
  function cellUnlocked(sheet, row, col, style) {
    if (flagOn(style?.locked)) return false;
    if (style?.unlocked === true) return true;
    const api = layout();
    return runHas(api.unlockedOf(sheet, "row"), row) || runHas(api.unlockedOf(sheet, "col"), col);
  }

  // Whether the cell may be changed: the sheet is not protected, the cell is unlocked, or an allowed range holds it.
  function cellEditable(sheet, row, col, style) {
    const p = protectOf(sheet);
    return !p || cellUnlocked(sheet, row, col, style) || inOpenRange(sheet, p, row, col);
  }

  // Whether every cell of `rg` may be changed. `styleAt(row, col)` answers a cell's style; a range too large to
  // test cell by cell is editable only when one unlocked row or column run holds it whole.
  function rangeEditable(sheet, rg, styleAt) {
    const p = protectOf(sheet);
    if (!p) return true;
    const area = (rg.r2 - rg.r1 + 1) * (rg.c2 - rg.c1 + 1);
    if (area > EACH_CELL_LIMIT) {
      const api = layout();
      return runCovers(api.unlockedOf(sheet, "col"), rg.c1, rg.c2) || runCovers(api.unlockedOf(sheet, "row"), rg.r1, rg.r2);
    }
    for (let r = rg.r1; r <= rg.r2; r += 1) {
      for (let c = rg.c1; c <= rg.c2; c += 1) if (!cellEditable(sheet, r, c, styleAt(r, c))) return false;
    }
    return true;
  }

  // Whether the cell may be selected (잠긴 셀 선택, 잠기지 않은 셀 선택).
  function canSelect(sheet, row, col, style) {
    const p = protectOf(sheet);
    if (!p) return true;
    return Array.isArray(p.deny) && p.deny.includes(cellUnlocked(sheet, row, col, style) ? "selectUnlockedCells" : "selectLockedCells") === false;
  }

  // Whether a protected sheet hides the formula of the cell.
  const formulaHidden = (sheet, row, col, style) => flagOn(style?.hideFormula) && isOn(sheet);

  // ---- the answers every blocked edit gives ------------------------------------------------------------
  function say(text) {
    const fb = host.document?.getElementById?.("status-command-feedback");
    if (fb) fb.textContent = text;
  }

  // Opens the message window of a refused edit (a single 확인 button, the confirmation dialog's frame); nothing while it is open.
  function alertBlocked() {
    const doc = host.document;
    const dialog = doc?.getElementById?.("sheet-protect-alert-dialog");
    if (!dialog) return say(BLOCKED);
    if (dialog.open) return undefined;
    const message = doc.getElementById("sheet-protect-alert-message");
    if (message) message.textContent = BLOCKED;
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
    doc.getElementById("btn-sheet-protect-alert-ok")?.focus?.();
    return undefined;
  }

  // True when the sheet allows `flag`; else the message window says so.
  function guardAction(sheet, flag) {
    if (allows(sheet, flag)) return true;
    alertBlocked();
    return false;
  }

  // True when every cell of `rg` may be changed.
  function guardCells(sheet, rg, styleAt) {
    if (rangeEditable(sheet, rg, styleAt)) return true;
    alertBlocked();
    return false;
  }

  // True when the sheet is not protected (a change of the protection or of a cell's lock needs that).
  function guardUnprotected(sheet) {
    if (!isOn(sheet)) return true;
    alertBlocked();
    return false;
  }

  // ---- the workbook ----------------------------------------------------------------------------------
  let workbook = null;
  const listeners = [];
  const workbookJson = () => (workbook ? structuredClone(workbook) : null);

  function setWorkbook(next) {
    workbook = normalizeWorkbook(next);
    listeners.forEach((fn) => fn());
  }

  const structureLocked = () => workbook?.structure === true;
  const workbookLocked = () => workbook?.structure === true || workbook?.windows === true;

  // True when the workbook's structure may change (sheets added, moved, renamed, copied, hidden, deleted).
  function guardStructure() {
    if (!structureLocked()) return true;
    say(WORKBOOK_BLOCKED);
    return false;
  }

  // A password the page has no digest for (an unknown algorithm) cannot lift a protection.
  const UNSUPPORTED = {
    algorithm: "지원하지 않는 암호 방식",
    spin: "지원하지 않는 암호 방식",
    encoding: "지원하지 않는 암호 방식",
    long: "암호가 너무 깁니다",
    time: "암호 확인이 오래 걸립니다",
  };

  // The entry without its formula when the protected sheet hides it: what a fill, a copy or a search may see.
  function visibleEntry(sheet, row, col, entry) {
    return entry?.formula && formulaHidden(sheet, row, col, entry.style) ? { ...entry, formula: "" } : entry;
  }

  // ---- what an undo, a redo and a save may do to the protection ----------------------------------------------
  // The protection `current` as it is, its allowed ranges at the place `then` has them (a row or column edit moves them);
  // a range the snapshot lacks stays, and one only the snapshot has is not brought back.
  function withRangesOf(current, then) {
    const out = structuredClone(current);
    const thenRanges = Array.isArray(then?.ranges) ? then.ranges : [];
    const placed = new Map(thenRanges.filter((range) => typeof range?.name === "string" && Array.isArray(range.sqref)).map((range) => [range.name, range.sqref]));
    for (const range of Array.isArray(out.ranges) ? out.ranges : []) if (placed.has(range.name)) range.sqref = structuredClone(placed.get(range.name));
    return out;
  }

  // The layout of `snap` with the protection every sheet has as it is now. `snap.protectionNow` ({ name: protection | null })
  // is the protection of each sheet under the name it takes in the snapshot, read before the step moved the sheets (a
  // renamed sheet, a deleted one): the sheets it lists are kept, the others keep the protection of the snapshot. Without
  // it the sheets in `currentNames` that `snap` knows are kept as the layout has them now.
  function keepProtection(snap, currentNames) {
    const out = structuredClone(snap.sheetLayout);
    const known = new Set(snap.sheetOrder || (snap.sheets ? Object.keys(snap.sheets) : currentNames));
    const layoutNow = layout().getAll();
    const now = snap.protectionNow ?? Object.fromEntries(Object.entries(layoutNow).map(([name, json]) => [name, json.protect ?? null]));
    const kept = snap.protectionNow ? Object.keys(now) : currentNames.filter((n) => known.has(n));
    for (const name of kept) {
      const entry = { ...(out[name] || {}) };
      if (now[name]) entry.protect = withRangesOf(now[name], out[name]?.protect);
      else delete entry.protect;
      if (Object.keys(entry).length > 0) out[name] = entry;
      else delete out[name];
    }
    return out;
  }

  // Whether restoring the whole snapshot `snap` would change a locked cell of a sheet that is protected now. Formula
  // cells compare by their text, because their value follows the cells they read. (The steps of the sheet are compared by
  // `sheet-history.js`.)
  function restoreWouldChange(snap, store) {
    if (!snap.sheets) return false;
    const raw = (e) => e?.formula || e?.value || "";
    for (const name of Object.keys(store)) {
      if (!isOn(name) || !snap.sheets[name]) continue;
      const now = store[name] || {};
      const then = snap.sheets[name];
      for (const ref of new Set([...Object.keys(now), ...Object.keys(then)])) {
        if (raw(now[ref]) === raw(then[ref])) continue;
        const at = refs().parseRef(ref);
        if (at && !cellEditable(name, at.row, at.col, now[ref]?.style)) return true;
      }
    }
    return false;
  }

  host.__CONSORSOFFICE_SHEET_PROTECT_NORMALIZE__ = normalizeProtect;

  host.__CONSORSOFFICE_SHEET_PROTECT__ = {
    visibleEntry,
    keepProtection,
    restoreWouldChange,
    alertBlocked,
    normalizeProtect,
    FLAGS,
    FLAG_NAMES,
    DEFAULT_ALLOWED,
    BLOCKED,
    UNSUPPORTED,
    protectOf,
    isOn,
    allows,
    cellUnlocked,
    cellEditable,
    rangeEditable,
    canSelect,
    formulaHidden,
    lockedRangeAt,
    openRangeBoxes,
    unlockRange: (sheet, name, index) => {
      if (Number.isInteger(index)) {
        unlockedRanges.add(sheet + "\u0000" + String(index));
        return;
      }
      const p = protectOf(sheet);
      const first = p ? rangesOf(p).find((range) => range.name === name) : null;
      if (first) unlockedRanges.add(rangeKey(sheet, first));
    },
    forgetUnlocked: () => unlockedRanges.clear(),
    say,
    guardAction,
    guardCells,
    guardUnprotected,
    guardStructure,
    structureLocked,
    workbookLocked,
    getWorkbook: workbookJson,
    setWorkbook,
    onWorkbookChange: (fn) => listeners.push(fn),
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
