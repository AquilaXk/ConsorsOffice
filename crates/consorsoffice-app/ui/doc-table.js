(function (host) {
  "use strict";

  // The tables of the document editor. `표 만들기` puts an empty grid after the block the caret is in, else at
  // the end of the document, so a blank document gets one too. The other table commands (rows and columns,
  // merge and split, block sum, cell formulas) act on the table the caret is in, one undo step each, and Tab
  // moves between cells (`doc-table-tab.js`). The save payload and the file reader use the same
  // `table.doc-inline-table > tbody > tr > td` shape; the structure edits are in `doc-table-grid.js`.

  const TABLE_CLASS = "doc-inline-table";
  const DEFAULT_ROWS = 3;
  const DEFAULT_COLUMNS = 3;

  function emptyBlock(document, tag) {
    const el = document.createElement(tag);
    el.appendChild(document.createElement("br"));
    return el;
  }

  function buildTable(document, rows, columns) {
    const table = document.createElement("table");
    table.className = TABLE_CLASS;
    const body = document.createElement("tbody");
    for (let r = 0; r < rows; r += 1) {
      const tr = document.createElement("tr");
      for (let c = 0; c < columns; c += 1) tr.appendChild(emptyBlock(document, "td"));
      body.appendChild(tr);
    }
    table.appendChild(body);
    return table;
  }

  // The block child of `root` that holds the range; none when there is no caret in the editor.
  function blockOf(root, range) {
    let node = range?.startContainer ?? null;
    if (!node || !root.contains(node)) return null;
    if (node === root) {
      const kids = root.childNodes || [];
      if (kids.length === 0) return null;
      const idx = Math.max(0, Math.min(kids.length - 1, range.startOffset ?? 0));
      return kids[idx] ?? null;
    }
    while (node && node.parentNode !== root) node = node.parentNode;
    return node || null;
  }

  // Puts the table after the caret's block (a paragraph follows it when it ends the document, so the text can
  // go on) and returns the first cell. `root` is `#doc-editor`.
  function insertTable(root, range, rows = DEFAULT_ROWS, columns = DEFAULT_COLUMNS) {
    const document = root.ownerDocument;
    const table = buildTable(document, rows, columns);
    root.insertBefore(table, blockOf(root, range)?.nextSibling ?? null);
    if (!table.nextSibling) root.appendChild(emptyBlock(document, "p"));
    return { changed: true, table, firstCell: table.querySelector("td") };
  }

  // Menu command -> label for HWP (`command.table.*` in ko locale) vs DOC/Pages (Word/Pages Korean terms).
  const HWP_COMMAND_LABELS = {
    "table-row-above": "위쪽에 줄 추가하기",
    "table-add-row": "아래쪽에 줄 추가하기",
    "table-col-left": "왼쪽에 칸 추가하기",
    "table-col-right": "오른쪽에 칸 추가하기",
    "table-row-delete": "줄 지우기",
    "table-col-delete": "칸 지우기",
    "table-split": "셀 나누기",
    "table-merge": "셀 합치기",
    "table-sum": "블록 합계",
  };
  const DOC_COMMAND_LABELS = {
    "table-row-above": "위에 삽입",
    "table-add-row": "아래에 삽입",
    "table-col-left": "왼쪽에 삽입",
    "table-col-right": "오른쪽에 삽입",
    "table-row-delete": "행 삭제",
    "table-col-delete": "열 삭제",
    "table-split": "셀 분할",
    "table-merge": "셀 병합",
    "table-sum": "합계",
  };
  const PAGES_COMMAND_LABELS = {
    "table-row-above": "위에 행 추가",
    "table-add-row": "아래에 행 추가",
    "table-col-left": "앞에 열 추가",
    "table-col-right": "뒤에 열 추가",
    "table-row-delete": "행 삭제",
    "table-col-delete": "열 삭제",
    "table-split": "셀 병합 해제",
    "table-merge": "셀 병합",
    "table-sum": "합계",
  };
  // Items of the table menu that mean something only with the caret in a table.
  const TABLE_ONLY_COMMANDS = new Set([
    ...Object.keys(DOC_COMMAND_LABELS),
    "table-border-bg",
    "table-cell-props",
    "table-col-equal",
    "doc-mod-tableformula",
    "hwp-mod-border",
  ]);
  const MSG_DONE = " 완료";
  const MSG_OUTSIDE = "표 안에서 사용";
  const MSG_NO_FORMULA = "수식 없음";
  const FORMULA_RE = /^=/;
  const MAX_SORT_PARAGRAPHS = 10_000;
  const SORT_BLOCK_RE = /^(P|H[1-6])$/;
  const KO_COLLATOR = new Intl.Collator("ko");

  const cellText = (cell) => String(cell.textContent || "").replaceAll(/\s+/g, " ").trim();
  const parseSortNum = (s) => (/^[-+]?\d[\d,]*(?:\.\d+)?$/.test(s) ? Number(s.replaceAll(",", "")) : NaN);
  function compareSortText(sa, sb, asc) {
    const na = parseSortNum(sa);
    const nb = parseSortNum(sb);
    if (Number.isFinite(na) && Number.isFinite(nb)) return asc ? na - nb : nb - na;
    return asc ? KO_COLLATOR.compare(sa, sb) : KO_COLLATOR.compare(sb, sa);
  }

  function isExcludedSortAncestor(root, node) {
    let cur = node?.nodeType === 1 ? node : node?.parentNode;
    while (cur && cur !== root) {
      if (cur.nodeType === 1) {
        const tag = (cur.tagName || "").toUpperCase();
        if (tag === "SECTION" || tag === "NAV" || tag === "ASIDE" || tag === "HEADER" || tag === "FOOTER") return true;
        if (cur.dataset?.eoNotes !== undefined || cur.dataset?.eoComments !== undefined || cur.dataset?.eoFrameCopy !== undefined) return true;
      }
      cur = cur.parentNode;
    }
    return false;
  }

  function isSortableBlock(root, el) {
    if (!el || el.nodeType !== 1 || el.parentNode !== root) return false;
    if (!SORT_BLOCK_RE.test((el.tagName || "").toUpperCase())) return false;
    if (el.dataset?.eoFrameCopy !== undefined || el.dataset?.eoToc !== undefined) return false;
    return !isExcludedSortAncestor(root, el);
  }

  function listItemOf(root, node) {
    let cur = node?.nodeType === 1 ? node : node?.parentNode;
    while (cur && cur !== root) {
      if (cur.nodeType === 1 && (cur.tagName || "").toUpperCase() === "LI") {
        const parent = cur.parentNode;
        const pTag = (parent?.tagName || "").toUpperCase();
        if ((pTag === "UL" || pTag === "OL") && !isExcludedSortAncestor(root, parent)) return cur;
        return null;
      }
      cur = cur.parentNode;
    }
    return null;
  }

  function isAtBlockStart(block, container) {
    let cur = container;
    while (cur && cur !== block) {
      if (cur.previousSibling) return false;
      cur = cur.parentNode;
    }
    return cur === block;
  }

  function collectSortableParagraphs(root, range) {
    if (!root || !range || !root.contains(range.startContainer)) return null;
    if (range.startContainer === root) {
      const kids = Array.from(root.childNodes || []);
      const startOff = Math.max(0, Math.min(kids.length, range.startOffset ?? 0));
      let endOff;
      if (range.endContainer === root) {
        endOff = Math.max(startOff, Math.min(kids.length, range.endOffset ?? startOff));
      } else {
        if (!range.endContainer || !root.contains(range.endContainer)) return null;
        let top = range.endContainer;
        while (top && top.parentNode !== root) top = top.parentNode;
        const idx = top ? kids.indexOf(top) : -1;
        if (idx < 0) return null;
        const atStart = (range.endOffset ?? 0) === 0 && isAtBlockStart(top, range.endContainer);
        endOff = Math.max(startOff, atStart ? idx : idx + 1);
      }
      const slice = kids.slice(startOff, endOff).filter((n) => n.nodeType === 1);
      if (slice.length === 1) {
        const tag = (slice[0].tagName || "").toUpperCase();
        if ((tag === "UL" || tag === "OL") && !isExcludedSortAncestor(root, slice[0])) {
          const lis = Array.from(slice[0].children || []).filter((c) => (c.tagName || "").toUpperCase() === "LI");
          return lis.length >= 2 ? { parent: slice[0], items: lis } : null;
        }
      }
      if (slice.length < 2 || !slice.every((el) => isSortableBlock(root, el))) return null;
      return { parent: root, items: slice };
    }
    if (isExcludedSortAncestor(root, range.startContainer)) return null;
    const startLi = listItemOf(root, range.startContainer);
    if (startLi) {
      const list = startLi.parentNode;
      const allLis = Array.from(list.children || []).filter((c) => (c.tagName || "").toUpperCase() === "LI");
      if (!range.collapsed) {
        if (!root.contains(range.endContainer)) return null;
        const endLi = listItemOf(root, range.endContainer);
        if (!endLi || endLi.parentNode !== list) return null;
        if (endLi !== startLi) {
          const i0 = allLis.indexOf(startLi);
          const i1 = allLis.indexOf(endLi);
          if (i0 < 0 || i1 < 0) return null;
          let [lo, hi] = i0 <= i1 ? [i0, i1] : [i1, i0];
          if (i0 < i1 && range.endOffset === 0 && isAtBlockStart(endLi, range.endContainer)) hi -= 1;
          return { parent: list, items: allLis.slice(lo, hi + 1) };
        }
      }
      return { parent: list, items: allLis };
    }
    const startBlock = blockOf(root, range);
    if (!isSortableBlock(root, startBlock)) return null;
    const siblings = Array.from(root.children || []);
    const sIdx = siblings.indexOf(startBlock);
    if (sIdx < 0) return null;
    if (!range.collapsed) {
      if (!root.contains(range.endContainer)) return null;
      const endBlock = range.endContainer === root
        ? (root.childNodes || [])[Math.max(0, (range.endOffset ?? 1) - 1)] ?? null
        : blockOf(root, { startContainer: range.endContainer, startOffset: range.endOffset });
      const eIdx = isSortableBlock(root, endBlock) ? siblings.indexOf(endBlock) : -1;
      if (eIdx < 0) return null;
      if (eIdx !== sIdx) {
        let [lo, hi] = sIdx <= eIdx ? [sIdx, eIdx] : [eIdx, sIdx];
        if (sIdx < eIdx && range.endOffset === 0 && isAtBlockStart(endBlock, range.endContainer)) hi -= 1;
        const span = siblings.slice(lo, hi + 1);
        return span.every((el) => isSortableBlock(root, el)) ? { parent: root, items: span } : null;
      }
    }
    let lo = sIdx;
    while (lo > 0 && isSortableBlock(root, siblings[lo - 1])) lo -= 1;
    let hi = sIdx;
    while (hi + 1 < siblings.length && isSortableBlock(root, siblings[hi + 1])) hi += 1;
    return { parent: root, items: siblings.slice(lo, hi + 1) };
  }

  // The text of each slot of the table with the cell's text at its first slot (a covered slot is empty).
  function textGrid(layout) {
    return layout.slots.map((row, r) =>
      Array.from(row, (cell, c) => {
        const pos = layout.at.get(cell);
        return pos && pos.row === r && pos.col === c ? cellText(cell) : "";
      }));
  }

  function createDocTable(deps) {
    const { document, env, getRange, withUndo, setFeedback } = deps;
    const grid = host.__CONSORSOFFICE_DOC_TABLE_GRID__;
    const editor = () => document.getElementById("doc-editor");

    // `{ table, from, to }`: the table the caret (or the selection) is in and the cells at the ends of the selection.
    function selectionAt() {
      const root = editor();
      const range = getRange();
      const table = root && range ? grid.tableAt(root, range.startContainer) : null;
      const from = table ? grid.cellIn(table, range.startContainer, range.startOffset) : null;
      if (!from || !root.contains(table)) return null;
      return { table, from, to: grid.cellIn(table, range.endContainer, range.endOffset) ?? from };
    }

    function placeCaretAt(node, offset) {
      const sel = env.getSelection?.();
      const range = document.createRange?.();
      if (!node || !sel || !range) return;
      range.setStart(node, offset);
      range.setEnd(node, offset);
      sel.removeAllRanges();
      sel.addRange(range);
    }
    const placeCaret = (node) => placeCaretAt(node, 0);

    const rectOf = ({ table, from, to }) => grid.rectOf(grid.layoutOf(table), from, to);

    function calculate({ table }) {
      const layout = grid.layoutOf(table);
      const values = host.__CONSORSOFFICE_SAVE_PAYLOAD__.evaluateDocTableFormulas(textGrid(layout));
      let cell = null;
      layout.slots.forEach((row, r) => row.forEach((slot, c) => {
        const value = values[r]?.[c];
        if (value === null || value === undefined || !FORMULA_RE.test(cellText(slot))) return;
        slot.replaceChildren(document.createTextNode(value));
        cell ??= slot;
      }));
      return cell ? { changed: true, cell } : { changed: false, error: MSG_NO_FORMULA };
    }

    const OPERATIONS = {
      "table-row-above": (sel) => grid.insertRow(sel.table, sel.from, true),
      "table-add-row": (sel) => grid.insertRow(sel.table, sel.from, false),
      "table-col-left": (sel) => grid.insertColumn(sel.table, sel.from, true),
      "table-col-right": (sel) => grid.insertColumn(sel.table, sel.from, false),
      "table-row-delete": (sel) => grid.deleteRows(sel.table, rectOf(sel)),
      "table-col-delete": (sel) => grid.deleteColumns(sel.table, rectOf(sel), grid.layoutOf(sel.table).at.get(sel.from).row),
      "table-split": (sel) => grid.splitCell(sel.table, sel.from),
      "table-merge": (sel) => grid.mergeCells(sel.table, sel.from, sel.to),
      "table-sum": (sel) => grid.blockSum(sel.table, sel.from, sel.to),
    };

    // 표 셀 수식 계산 and 자동 합계 are ribbon commands (the command's own undo step covers them): the same edit, no step of its own.
    function applyAtCaret(operation) {
      const sel = selectionAt();
      const result = sel ? operation(sel) : { changed: false, error: MSG_OUTSIDE };
      if (result.changed) placeCaret(result.cell);
      else setFeedback?.(result.error);
      return result;
    }

    function sortParagraphsAt(asc = true, options = {}) {
      const found = collectSortableParagraphs(editor(), getRange());
      if (!found || found.items.length < 2) {
        setFeedback?.(MSG_OUTSIDE);
        return { changed: false, error: MSG_OUTSIDE };
      }
      if (found.items.length > MAX_SORT_PARAGRAPHS) {
        const error = "정렬할 단락이 너무 많습니다";
        setFeedback?.(error);
        return { changed: false, error };
      }
      const { parent, items } = found;
      const exec = () => {
        const after = items[items.length - 1].nextSibling ?? null;
        const keyed = items.map((el) => ({ el, text: cellText(el) }));
        keyed.sort((a, b) => compareSortText(a.text, b.text, asc));
        const sorted = keyed.map((item) => item.el);
        for (const el of sorted) parent.insertBefore(el, after);
        if (sorted[0]) placeCaret(sorted[0]);
        return { changed: true };
      };
      const res = options.undo === false ? exec() : withUndo(exec);
      if (res?.changed) setFeedback?.(asc ? "단락 오름차순 정렬 완료" : "단락 내림차순 정렬 완료");
      return res;
    }

    function sortTableAt(asc = true, options = {}) {
      const sel = selectionAt();
      const table = sel?.table || null;
      if (!table) return sortParagraphsAt(asc, options);
      const colIdx = grid.layoutOf(table).at.get(sel.from)?.col ?? 0;
      const tbody = table.tBodies?.[0] || table.querySelector("tbody") || table;
      const allRows = Array.from(tbody.children || []).filter((r) => r.tagName === "TR" && r.dataset?.eoPgArtifact === undefined);
      const rowCells = (r) => Array.from(r.children || []).filter((c) => c.tagName === "TD" || c.tagName === "TH");
      const rawHeader = Number(table.dataset?.eoHeaderRows);
      const headRows = table.tHead ? Array.from(table.tHead.children || []).filter((r) => r.tagName === "TR") : [];
      let start = Math.min(allRows.length, Math.max(0, (Number.isInteger(rawHeader) && rawHeader > 0 ? rawHeader : 0) - headRows.length));
      if (!table.tHead) {
        while (start < allRows.length) {
          const cells = rowCells(allRows[start]);
          if (cells.length > 0 && cells.every((c) => c.tagName === "TH")) start += 1;
          else break;
        }
      }
      const sumRow = allRows.find((r) => r.id === "doc-table-sum-row") || null;
      const dataRows = allRows.slice(start).filter((r) => r !== sumRow);
      if (dataRows.length < 2) {
        const error = "정렬할 표 행이 부족합니다";
        setFeedback?.(error);
        return { changed: false, error };
      }
      if (dataRows.some((r) => rowCells(r).some((c) => (c.rowSpan || 1) > 1 || (c.colSpan || 1) > 1))) {
        const error = "병합된 셀이 있는 표는 정렬할 수 없습니다";
        setFeedback?.(error);
        return { changed: false, error };
      }
      const exec = () => {
        const keyed = dataRows.map((row) => {
          const cells = rowCells(row);
          return { row, cells, text: cellText(cells[colIdx] || cells[0] || row) };
        });
        keyed.sort((a, b) => compareSortText(a.text, b.text, asc));
        for (const { row } of keyed) {
          if (sumRow) sumRow.before(row);
          else tbody.appendChild(row);
        }
        const firstCells = keyed[0]?.cells ?? [];
        const firstTarget = firstCells[colIdx] || firstCells[0];
        if (firstTarget) placeCaret(firstTarget);
        return { changed: true };
      };
      const res = options.undo === false ? exec() : withUndo(exec);
      if (res?.changed) setFeedback?.(asc ? "표 오름차순 정렬 완료" : "표 내림차순 정렬 완료");
      return res;
    }

    const recalculate = () => applyAtCaret(calculate);
    const autoSum = () => applyAtCaret(OPERATIONS["table-sum"]);
    const docImage = host.__CONSORSOFFICE_CREATE_DOC_IMAGE__?.(deps) ?? null;
    const docNotes = host.__CONSORSOFFICE_CREATE_DOC_NOTES_UI__?.(deps) ?? null;
    const tableStyle = host.__CONSORSOFFICE_CREATE_DOC_TABLE_STYLE__?.({ ...deps, grid, selectionAt, rectOf, placeCaret }) ?? null;

    const handles = (cmd) => Object.hasOwn(OPERATIONS, cmd) || Boolean(docImage?.handles(cmd)) || Boolean(docNotes?.handles(cmd)) || Boolean(tableStyle?.handles(cmd));

    // Runs a table menu command (or document image / notes / table style command) at the caret.
    function run(cmd) {
      if (docImage?.handles(cmd)) return docImage.run(cmd);
      if (docNotes?.handles(cmd)) return docNotes.run(cmd);
      if (tableStyle?.handles(cmd)) return tableStyle.run(cmd);
      const sel = selectionAt();
      if (!sel) {
        setFeedback?.(MSG_OUTSIDE);
        return { changed: false };
      }
      const result = withUndo(() => OPERATIONS[cmd](sel));
      if (!result.changed) {
        setFeedback?.(result.error ?? "");
        return result;
      }
      placeCaret(result.cell ?? result.target);
      const mod = document.getElementById("app")?.dataset?.module;
      const isPages = mod !== "HWP" && document.getElementById("doc-editor")?.dataset?.eoDocFlavor === "pages";
      const labels = mod === "HWP" ? HWP_COMMAND_LABELS : isPages ? PAGES_COMMAND_LABELS : DOC_COMMAND_LABELS;
      setFeedback?.(labels[cmd] + MSG_DONE);
      return result;
    }

    const tableTab = host.__CONSORSOFFICE_CREATE_DOC_TABLE_TAB__({ grid, withUndo, placeCaretAt });

    // Tab and Shift+Tab move between cells, and Tab in the last cell adds a row (`doc-table-tab.js`).
    function onKeydown(ev) {
      if (ev.key !== "Tab" || ev.ctrlKey || ev.metaKey || ev.altKey || ev.isComposing) return;
      const sel = selectionAt();
      if (!sel) return;
      ev.preventDefault?.();
      tableTab.handleTab(sel, ev.shiftKey);
    }

    let cachedTableMenuItems = null;

    function isDocSurface() {
      const mod = deps.getActiveModule?.() ?? document.getElementById("app")?.dataset?.module;
      return !mod || mod === "DOC" || mod === "HWP";
    }

    function syncTableMenuState() {
      if (!cachedTableMenuItems) {
        cachedTableMenuItems = Array.from(document.querySelectorAll(".md-item[data-studio-menu-cmd]"))
          .filter((item) => TABLE_ONLY_COMMANDS.has(item.dataset.studioMenuCmd));
      }
      const val = selectionAt() !== null ? "false" : "true";
      for (let i = 0; i < cachedTableMenuItems.length; i += 1) {
        const item = cachedTableMenuItems[i];
        if (item.getAttribute("aria-disabled") !== val) item.setAttribute("aria-disabled", val);
      }
      docImage?.syncResizer?.();
    }

    function onDocSelectionChange() {
      if (!isDocSurface()) return;
      syncTableMenuState();
    }

    function syncMenu() {
      syncTableMenuState();
      docNotes?.syncAll?.();
    }

    function splitTableAtCaret() {
      const sel = selectionAt();
      if (!sel) {
        setFeedback?.(MSG_OUTSIDE);
        return { changed: false };
      }
      const { table, from } = sel;
      const tbody = table.querySelector("tbody") || table;
      const rows = Array.from(tbody.children || []).filter((tr) => (tr.tagName || "").toUpperCase() === "TR" && tr.dataset?.eoPgArtifact === undefined);
      const activeRow = from.closest?.("tr") || from.parentNode;
      const rowIdx = rows.indexOf(activeRow);
      if (rowIdx <= 0 || rowIdx >= rows.length) {
        setFeedback?.("표의 두 번째 줄 이상에서 나눌 수 있습니다");
        return { changed: false };
      }
      const res = withUndo(() => {
        const lower = document.createElement("table");
        lower.className = table.className || TABLE_CLASS;
        const lowerBody = document.createElement("tbody");
        for (const row of rows.slice(rowIdx)) lowerBody.appendChild(row);
        lower.appendChild(lowerBody);
        const sep = emptyBlock(document, "p");
        const parent = table.parentNode;
        const afterNode = table.nextSibling ?? null;
        parent.insertBefore(sep, afterNode);
        parent.insertBefore(lower, afterNode);
        grid.clampHeaderRows(table);
        const target = lower.querySelector("td, th");
        if (target) placeCaret(target);
        return { changed: true, table: lower, target };
      });
      if (res?.changed) setFeedback?.("표 나누기 완료");
      return res;
    }

    function runHwpWebCmd(cmd) {
      const runs = host.__CONSORSOFFICE_DOC_RUNS_UI__;
      if (cmd === "hwp-char-shape") {
        const title = document.getElementById("doc-font-dialog-title");
        if (title) title.textContent = "글자 모양";
        host.__CONSORSOFFICE_DOC_FONT_DIALOG__?.open?.(runs, document);
        return true;
      }
      if (cmd === "hwp-para-shape") {
        const title = document.getElementById("doc-paragraph-dialog-title");
        if (title) title.textContent = "문단 모양";
        if (runs) host.__CONSORSOFFICE_DOC_LINE_SPACING__?.openParagraphDialog?.(document, runs);
        return true;
      }
      if (cmd === "hwp-table-split") {
        splitTableAtCaret();
        return true;
      }
      return false;
    }

    function bind() {
      editor()?.addEventListener("keydown", onKeydown);
      document.addEventListener?.("selectionchange", onDocSelectionChange);
      for (const menu of document.querySelectorAll('.menu-item[data-menu="table"], .menu-item[data-menu="table-pages"]')) {
        for (const type of ["mouseenter", "focusin", "click"]) menu.addEventListener(type, syncTableMenuState);
      }
      for (const item of document.querySelectorAll(".md-item[data-hwp-web-cmd]")) {
        item.addEventListener("click", () => {
          runHwpWebCmd(item.dataset.hwpWebCmd);
        });
      }
      docImage?.bind();
      docNotes?.bind();
      tableStyle?.bind();
      syncMenu();
    }

    return { bind, run, runHwpWebCmd, splitTableAtCaret, recalculate, autoSum, sortTableAt, handles, syncMenu, selectionAt };
  }

  host.__CONSORSOFFICE_DOC_TABLE__ = { DEFAULT_ROWS, DEFAULT_COLUMNS, insertTable, buildTable };
  host.__CONSORSOFFICE_CREATE_DOC_TABLE__ = createDocTable;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
