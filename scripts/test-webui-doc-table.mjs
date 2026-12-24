import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule, studioItem } from "./test-support/modules.mjs";
import { build, createSelection, p, rangeOf, textNodeOf } from "./test-support/doc-run-harness.mjs";

// 표 만들기 (doc-table.js): the menu command puts a table at the caret, else at the end, also in a blank document.

const cellCounts = (table) => Array.from(table.querySelectorAll("tr"), (tr) => tr.querySelectorAll("td").length);
const tags = (editor) => Array.from(editor.children, (c) => c.tagName).join();

async function makeTable(h) {
  h.userClick(studioItem(h.document, "insert-table"));
  await flushAsyncTurns(10);
}

test("표 만들기 in a blank document ends the document with a 3x3 table and a paragraph to go on in", async () => {
  const h = await createWorkspaceHarness();
  switchModule(h.document, "DOC");
  await flushAsyncTurns(10);
  const editor = h.document.getElementById("doc-editor");
  assert.equal(editor.querySelector("table"), null);
  const before = editor.children.length;
  await makeTable(h);
  const tables = editor.querySelectorAll("table.doc-inline-table");
  assert.equal(tables.length, 1);
  assert.deepEqual(cellCounts(tables[0]), [3, 3, 3]);
  assert.equal(editor.children.length, before + 2, tags(editor));
  assert.equal(editor.children[before].tagName, "TABLE", tags(editor));
  assert.equal(editor.children[before + 1].tagName, "P", tags(editor));
});

test("the table goes after the block the caret is in, and a second one is a second table that the save payload carries", async () => {
  const selection = createSelection();
  const h = await createWorkspaceHarness({ selection });
  switchModule(h.document, "DOC");
  await flushAsyncTurns(10);
  const editor = h.document.getElementById("doc-editor");
  editor.replaceChildren();
  const [first] = [p("가"), p("나")].map((spec) => build(h.document, editor, spec));
  selection.addRange(rangeOf(textNodeOf(first), 1, textNodeOf(first), 1));
  await makeTable(h);
  assert.equal(tags(editor), "P,TABLE,P");
  assert.equal(editor.children[2].textContent, "나");
  await makeTable(h);
  assert.equal(editor.querySelectorAll("table").length, 2);
  const blocks = h.host.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(editor);
  assert.equal(blocks.filter((b) => b.type === "table").length, 2);
});

test("R2-P0-03: doc-table selectionchange/input avoid review card rebuilds and pointermove avoids layoutOf churn", async () => {
  const h = await createWorkspaceHarness({ search: "?module=DOC&win=w-r2-p0-03" });
  const { document, host } = h;
  const editor = document.getElementById("doc-editor");

  // Populate a 10x4 table plus comments and revisions.
  const table = document.createElement("table");
  table.className = "doc-inline-table";
  const tbody = document.createElement("tbody");
  let middleCell = null;
  let firstColCell = null;
  for (let r = 0; r < 10; r += 1) {
    const tr = document.createElement("tr");
    for (let c = 0; c < 4; c += 1) {
      const td = document.createElement("td");
      td.textContent = `R${r}C${c}`;
      td.getBoundingClientRect = () => ({ left: 100 + c * 80, right: 180 + c * 80, top: 100 + r * 24, bottom: 124 + r * 24, width: 80, height: 24 });
      if (r === 5 && c === 2) middleCell = td;
      if (r === 5 && c === 0) firstColCell = td;
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  editor.appendChild(table);

  const pBody = document.createElement("p");
  pBody.textContent = "본문";
  const ins = document.createElement("ins");
  ins.dataset.eoRevId = "1";
  ins.textContent = "추가";
  pBody.appendChild(ins);
  editor.appendChild(pBody);

  const commentsSec = document.createElement("section");
  commentsSec.dataset.eoComments = "";
  const art = document.createElement("article");
  art.dataset.eoCommentId = "1";
  art.textContent = "검토 메모";
  commentsSec.appendChild(art);
  editor.appendChild(commentsSec);
  host.__CONSORSOFFICE_DOC_NOTES_API__.syncAll();

  const reviewList = document.getElementById("doc-review-list");
  const initialFirstCard = reviewList.firstChild;
  assert.ok(initialFirstCard, "review cards rendered");

  // Instrument reviewList.replaceChildren and grid.layoutOf.
  const origReplaceChildren = reviewList.replaceChildren.bind(reviewList);
  let reviewRebuilds = 0;
  reviewList.replaceChildren = function (...args) {
    reviewRebuilds += 1;
    return origReplaceChildren(...args);
  };
  const grid = host.__CONSORSOFFICE_DOC_TABLE_GRID__;
  const origLayoutOf = grid.layoutOf;
  let layoutCalls = 0;
  grid.layoutOf = function (...args) {
    layoutCalls += 1;
    return origLayoutOf.apply(this, args);
  };

  // selectionchange in DOC must not destroy/rebuild review cards.
  for (let i = 0; i < 15; i += 1) {
    document.dispatchEvent({ type: "selectionchange" });
  }
  assert.equal(reviewRebuilds, 0, "selectionchange must not rebuild review pane cards");
  assert.equal(reviewList.firstChild, initialFirstCard, "review card DOM node stays stable across selectionchange");

  // Unchanged body input must keep review cards stable via fingerprint.
  for (let i = 0; i < 10; i += 1) {
    editor.dispatchEvent({ type: "input", target: pBody });
  }
  assert.equal(reviewRebuilds, 0, "unchanged comments/revisions input must not rebuild review pane cards");
  assert.equal(reviewList.firstChild, initialFirstCard);

  // Modifying a revision text invalidates the fingerprint and updates the review pane once.
  ins.textContent = "수정됨";
  editor.dispatchEvent({ type: "input", target: pBody });
  assert.equal(reviewRebuilds, 1, "changed revision text updates review pane once");

  // pointermove across interior and right/left interior borders must avoid layoutOf while still toggling col-resize cursor.
  layoutCalls = 0;
  editor.dispatchEvent({ type: "pointermove", target: middleCell, clientX: 300, clientY: 225 });
  assert.equal(editor.style.cursor, "");
  editor.dispatchEvent({ type: "pointermove", target: middleCell, clientX: 338, clientY: 225 });
  assert.equal(editor.style.cursor, "col-resize", "right edge sets col-resize cursor");
  editor.dispatchEvent({ type: "pointermove", target: middleCell, clientX: 262, clientY: 225 });
  assert.equal(editor.style.cursor, "col-resize", "left edge of col>0 cell sets col-resize cursor");
  assert.equal(layoutCalls, 0, "pointermove over interior and non-first-col borders must not call grid.layoutOf");

  // External reset of editor.style.cursor must not leave doc-table-style's lastCursor stale.
  editor.dispatchEvent({ type: "pointermove", target: middleCell, clientX: 338, clientY: 225 });
  assert.equal(editor.style.cursor, "col-resize");
  editor.style.cursor = "";
  editor.dispatchEvent({ type: "pointermove", target: middleCell, clientX: 338, clientY: 225 });
  assert.equal(editor.style.cursor, "col-resize", "pointermove must restore col-resize if editor.style.cursor was reset externally");

  // Left outer border of column 0 stays non-resizable without rebuilding the table layout.
  layoutCalls = 0;
  editor.dispatchEvent({ type: "pointermove", target: firstColCell, clientX: 101, clientY: 225 });
  assert.equal(editor.style.cursor, "", "outer left border of col 0 is not resizable");
  assert.equal(layoutCalls, 0, "pointermove on the outer left border of col 0 must not call grid.layoutOf");

  // A first-in-row cell shifted past column 0 by a rowSpan above is resizable without layoutOf.
  const spanTable = document.createElement("table");
  spanTable.className = "doc-inline-table";
  const spanBody = document.createElement("tbody");
  const spanRowTop = document.createElement("tr");
  const spanAnchor = document.createElement("td");
  spanAnchor.rowSpan = 2;
  spanAnchor.getBoundingClientRect = () => ({ left: 600, right: 680, top: 400, bottom: 448, width: 80, height: 48 });
  spanRowTop.appendChild(spanAnchor);
  const spanRowBottom = document.createElement("tr");
  const shiftedCell = document.createElement("td");
  shiftedCell.getBoundingClientRect = () => ({ left: 680, right: 760, top: 424, bottom: 448, width: 80, height: 24 });
  spanRowBottom.appendChild(shiftedCell);
  spanBody.appendChild(spanRowTop);
  spanBody.appendChild(spanRowBottom);
  spanTable.appendChild(spanBody);
  editor.appendChild(spanTable);
  layoutCalls = 0;
  editor.dispatchEvent({ type: "pointermove", target: shiftedCell, clientX: 681, clientY: 436 });
  assert.equal(editor.style.cursor, "col-resize", "shifted first-in-row cell left edge is resizable");
  assert.equal(layoutCalls, 0, "pointermove on a rowSpan-shifted first-in-row cell must not call grid.layoutOf");
  spanTable.remove();

  // A cell inside a nested plain <table> (without doc-inline-table) inside an inline table must not get col-resize cursor.
  const nestedTable = document.createElement("table");
  const nestedRow = document.createElement("tr");
  const nestedCell = document.createElement("td");
  nestedCell.textContent = "nested";
  nestedCell.getBoundingClientRect = () => ({ left: 120, right: 180, top: 205, bottom: 235, width: 60, height: 30 });
  nestedRow.appendChild(nestedCell);
  nestedTable.appendChild(nestedRow);
  firstColCell.appendChild(nestedTable);
  editor.dispatchEvent({ type: "pointermove", target: nestedCell, clientX: 179, clientY: 220 });
  assert.equal(editor.style.cursor, "", "nested non-inline table cell must not show col-resize cursor");
  nestedTable.remove();

  // Switching to SHEET skips doc-table selectionchange menu scans.
  await switchModule(document, "SHEET");
  let qsaCalls = 0;
  const origQsa = document.querySelectorAll.bind(document);
  document.querySelectorAll = function (sel) {
    if (String(sel).includes("data-studio-menu-cmd")) qsaCalls += 1;
    return origQsa(sel);
  };
  document.dispatchEvent({ type: "selectionchange" });
  assert.equal(qsaCalls, 0, "selectionchange outside DOC/HWP skips doc-table menu scan");

  // Self-healing aria-checked and cleared review list in doc-notes-ui when DOM drifts externally.
  await switchModule(document, "DOC");
  const trackItem = document.querySelector('.md-item[data-studio-menu-cmd="review-track"]');
  const showItem = document.querySelector('.md-item[data-studio-menu-cmd="comment-show"]');
  if (trackItem && showItem) {
    editor.dispatchEvent({ type: "input" });
    const expectedTrack = trackItem.getAttribute("aria-checked");
    const expectedShow = showItem.getAttribute("aria-checked");
    trackItem.setAttribute("aria-checked", expectedTrack === "true" ? "false" : "true");
    showItem.setAttribute("aria-checked", expectedShow === "true" ? "false" : "true");
    editor.dispatchEvent({ type: "input" });
    assert.equal(trackItem.getAttribute("aria-checked"), expectedTrack, "syncTrackMenu self-heals external aria-checked drift");
    assert.equal(showItem.getAttribute("aria-checked"), expectedShow, "syncCommentShowMenu self-heals external aria-checked drift");
  }
  assert.ok(reviewList.children.length > 0, "review list populated initially");
  reviewList.replaceChildren();
  assert.equal(reviewList.children.length, 0);
  editor.dispatchEvent({ type: "input" });
  assert.ok(reviewList.children.length > 0, "renderReviewPane self-heals externally cleared review list");
});

test("table parity rows reference existing source, test, policy and format evidence", () => {
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const policy = fs.readFileSync(path.join(repo, "docs/policy-decisions.md"), "utf8");
  const policies = new Set(Array.from(policy.matchAll(/PD-(\d+)/g), (m) => Number(m[1])));
  const refRe = /(?:ui\/[A-Za-z0-9_.-]+\.js|scripts\/test-[A-Za-z0-9_.-]+\.mjs|crates\/[A-Za-z0-9_./-]+\.rs|apps\/[A-Za-z0-9_./-]+)/g;
  for (const app of ["doc", "sheet", "slide", "hwp", "pages"]) {
    const rel = `docs/parity/${app}.md`;
    const lines = fs.readFileSync(path.join(repo, rel), "utf8").split(/\r?\n/);
    lines.forEach((line, index) => {
      if (!line.trim().startsWith("|") || !/표|table/i.test(line)) return;
      for (const match of line.matchAll(refRe)) {
        const ref = match[0];
        const target = ref.startsWith("ui/") ? path.join(repo, "crates/consorsoffice-app", ref) : path.join(repo, ref);
        assert.ok(fs.existsSync(target), `${rel}:${index + 1} references missing ${ref}`);
      }
      for (const match of line.matchAll(/PD-(\d+)/g)) {
        assert.ok(policies.has(Number(match[1])), `${rel}:${index + 1} references missing PD-${match[1]}`);
      }
    });
  }
  const sheetParity = fs.readFileSync(path.join(repo, "docs/parity/sheet.md"), "utf8");
  assert.match(sheetParity, /ui\/sheet-table-style\.js/);
  assert.match(sheetParity, /ui\/sheet-table-gallery\.js/);
});
