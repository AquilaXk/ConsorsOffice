import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule } from "./test-support/modules.mjs";

// PD-745: the single A1 coordinate codec (`sheet-refs.js`), the lightweight BOARD style update and BASE query
// panel refresh, the allocation-free undo part length, and the workspace fingerprint contract.

const UI = (name) => fileURLToPath(new URL("../crates/consorsoffice-app/ui/" + name, import.meta.url));
const uiSource = (name) => fs.readFileSync(UI(name), "utf8");

function loadAll(names) {
  const env = {};
  loadUiModule(UI("sheet-refs.js"), env);
  for (const name of names) loadUiModule(UI(name), env);
  return env;
}

test("the A1 codec lives only in sheet-refs.js and every caller agrees with it", () => {
  const duplicates = ["sheet-utils.js", "sheet-rules.js", "sheet-spill.js", "sheet-special-cells.js", "copilot-mentions.js", "copilot-session-anchor.js", "doc-mailmerge-data.js", "base-model.js", "sheet-error-check.js"];
  for (const name of duplicates) {
    const source = uiSource(name);
    assert.equal(/charCodeAt\([^)]*\)\s*-\s*64|codePointAt\([^)]*\)\s*-\s*64|function parseRefFast\b/.test(source), false, `${name} keeps a local coordinate codec`);
    if (name !== "sheet-error-check.js") assert.match(source, /__CONSORSOFFICE_SHEET_REFS__/, `${name} reads the shared coordinate codec`);
  }

  const env = loadAll(["sheet-utils.js", "sheet-rules.js", "sheet-spill.js", "sheet-special-cells.js", "copilot-mentions.js", "copilot-session-anchor.js", "doc-mailmerge-data.js", "base-model.js"]);
  const refs = env.__CONSORSOFFICE_SHEET_REFS__;
  const utils = env.__CONSORSOFFICE_SHEET_UTILS__;
  const rules = env.__CONSORSOFFICE_SHEET_RULES__;
  const spill = env.__CONSORSOFFICE_SHEET_SPILL__;
  const mailmerge = env.__CONSORSOFFICE_DOC_MAILMERGE_DATA__;
  const mentions = env.__CONSORSOFFICE_COPILOT_MENTIONS__;

  for (const ref of ["A1", "B2", "Z9", "AA10", "XFD1048576", "a1", " A1 "]) {
    const parsed = refs.parseRef(ref);
    assert.deepEqual(utils.parseCellRefParts(ref), { col: parsed.col - 1, row: parsed.row }, `sheet-utils ${ref}`);
    assert.deepEqual(rules.parseCell(ref), { row: parsed.row - 1, col: parsed.col - 1 }, `sheet-rules ${ref}`);
  }
  assert.deepEqual(utils.parseCellRefParts("$B$2"), { col: 1, row: 2 });
  assert.deepEqual(rules.parseCell("$B$2"), { row: 1, col: 1 });
  for (const bad of ["ZZZZ1", "A0", "A1048577", "XFE1", "", "1A"]) {
    assert.deepEqual(utils.parseCellRefParts(bad), { col: 0, row: 1 }, `sheet-utils ${bad}`);
    assert.equal(rules.parseCell(bad), null, `sheet-rules ${bad}`);
  }
  assert.deepEqual(rules.parseCell("A01"), { row: 0, col: 0 });
  for (const ref of ["A1", "B2", "XFD1048576", "a1"]) assert.deepEqual(spill.parseRef(ref), refs.parseRef(ref.toUpperCase()), `sheet-spill ${ref}`);
  for (const bad of ["$A$1", " A1", "A0", "XFE1"]) assert.equal(spill.parseRef(bad), null, `sheet-spill ${bad}`);
  for (let i = 0; i < 120; i += 1) {
    assert.equal(utils.colIndexToLetters(i), refs.colName(i + 1));
    assert.equal(utils.colLettersToIndex(refs.colName(i + 1).toLowerCase()), i);
    assert.equal(rules.refOf(i % 30, i % 28), refs.refOf((i % 30) + 1, (i % 28) + 1));
    assert.equal(spill.refOf((i % 30) + 1, (i % 28) + 1), refs.refOf((i % 30) + 1, (i % 28) + 1));
  }
  assert.equal(utils.colIndexToLetters(-3), "A");
  assert.equal(utils.colLettersToIndex("A:B"), 0);
  assert.deepEqual(mailmerge.parseA1Ref("B2"), { col: 1, row: 2 });
  assert.equal(mailmerge.parseA1Ref("ZZZZ1"), null);
  assert.deepEqual(mentions.parseCellRef("$b$2"), { row: 2, col: 2 });
  assert.equal(mentions.parseCellRef("ZZZZ1"), null);
  assert.deepEqual(mentions.parseRangeBounds("B2:A1"), { r1: 1, r2: 2, c1: 1, c2: 2 });

  const model = env.__CONSORSOFFICE_BASE_MODEL__;
  const state = model.createInitialBaseState();
  const table = model.getTable(state, state.activeTableId);
  for (let i = 0; i < 26; i += 1) assert.equal(model.addField(state, table.id, { name: "field" + i, type: "text" }).ok, true);
  const refsInPayload = model.toSheetsPayload(state)[0].cells.map((cell) => cell.ref);
  assert.ok(refsInPayload.includes("AA1") && refsInPayload.includes("AD1"), "base-model column letters come from the codec");
});

test("a BOARD style edit updates only the selected element and leaves the same DOM as a full render", async () => {
  const h = await createWorkspaceHarness();
  await flushAsyncTurns(10);
  switchModule(h.document, "BOARD");
  await flushAsyncTurns(6);
  const board = h.host.__CONSORSOFFICE_BASE_BOARD_HOST__.getBoardStudio();
  const n1 = board.addNode({ kind: "shape", x: 100, y: 100, w: 140, h: 70, text: "node one" });
  const n2 = board.addNode({ kind: "shape", x: 320, y: 120, w: 140, h: 70, text: "node two" });
  const conn = board.addConnector({ fromId: n1.id, toId: n2.id, label: "flow" });
  const cardOf = (id) => Array.from(h.document.querySelectorAll(".board-node")).find((el) => el.dataset.nodeId === id);
  const connEl = () => Array.from(h.document.querySelectorAll(".board-connector")).find((el) => el.dataset.connectorId === conn.id);

  board.selectNode(n1.id);
  const card1 = cardOf(n1.id), card2 = cardOf(n2.id);
  const fill = h.document.getElementById("board-style-fill");
  fill.value = "#fef08a";
  fill.dispatchEvent({ type: "change", target: fill });
  assert.equal(board.getState().nodes.find((n) => n.id === n1.id).fill, "FEF08A");
  assert.equal(cardOf(n1.id), card1, "the edited card is patched in place");
  assert.equal(cardOf(n2.id), card2, "an unrelated card is not rebuilt");
  const patchedCard = card1.innerHTML;
  board.render();
  assert.equal(cardOf(n1.id).innerHTML, patchedCard, "patched card DOM matches a full render");

  board.selectConnector(conn.id);
  const g = connEl();
  const stroke = h.document.getElementById("board-style-stroke");
  stroke.value = "#123456";
  stroke.dispatchEvent({ type: "change", target: stroke });
  const label = h.document.getElementById("board-style-label");
  label.value = "renamed flow";
  label.dispatchEvent({ type: "change", target: label });
  const state = board.getState().connectors.find((c) => c.id === conn.id);
  assert.equal(state.stroke, "123456");
  assert.equal(state.label, "renamed flow");
  assert.equal(connEl(), g, "the edited connector is patched in place");
  const patchedConnector = g.innerHTML;
  board.render();
  assert.equal(connEl().innerHTML, patchedConnector, "patched connector DOM matches a full render");
});

test("opening and closing the BASE filter panel keeps the datasheet table and selection DOM", async () => {
  const h = await createWorkspaceHarness();
  await flushAsyncTurns(10);
  switchModule(h.document, "BASE");
  await flushAsyncTurns(6);
  const table = h.document.querySelector("#pane-base table.base-grid-table");
  assert.ok(table);
  const btnFilter = h.document.getElementById("btn-base-filter");
  h.userClick(btnFilter);
  await flushAsyncTurns(3);
  assert.ok(h.document.getElementById("base-filter-panel"));
  assert.equal(h.document.querySelector("#pane-base table.base-grid-table"), table, "opening the panel does not redraw the grid");
  assert.equal(btnFilter.getAttribute("aria-pressed"), "true");
  h.userClick(h.document.getElementById("btn-base-query-close"));
  await flushAsyncTurns(3);
  assert.equal(h.document.getElementById("base-filter-panel"), null);
  assert.equal(h.document.getElementById("base-query-bar").hidden, true);
  assert.equal(h.document.querySelector("#pane-base table.base-grid-table"), table, "closing the panel does not redraw the grid");
  assert.equal(btnFilter.getAttribute("aria-pressed"), "false");
});

test("the undo part length equals the JSON byte estimate for every plain value shape", () => {
  const env = loadAll(["sheet-delta.js", "sheet-history.js"]);
  let rules = { Sheet1: [] };
  const pushed = [];
  const history = env.__CONSORSOFFICE_CREATE_SHEET_HISTORY__({
    sheetDataStore: {}, sheetRowCounts: {}, getActiveModule: () => "SHEET", getActiveSheetName: () => "Sheet1",
    getActiveSheetCellRef: () => "A1", getController: () => ({ getSheetRules: () => rules }),
    push: (record) => pushed.push(record), retract: () => {},
  });
  const samples = [
    { Sheet1: [{ sqref: "A1:B2", text: 'quote " backslash \\ tab \t line \n emoji 😀 lone \ud800 control \u0001' }] },
    { Sheet1: [{ flags: [true, false, null, 0, 1.5, -0, NaN, Infinity, "", undefined], nested: { a: [], b: {}, c: [1, "가"] } }] },
    { Sheet1: [{ holes: Object.assign([, "x", ,], { length: 4 }), fn: () => 1 }] },
  ];
  for (const sample of samples) {
    rules = sample;
    const pending = history.begin({ parts: ["sheetRules"], sync: false });
    rules = { Sheet1: [{ marker: pushed.length }] };
    const record = history.commit(pending, { compact: false });
    assert.equal(record.parts.sheetRules, sample);
    assert.equal(record.bytes, 256 + JSON.stringify({ sheetRules: sample }).length * 2, "part bytes match JSON.stringify length x 2");
  }
});

// ---- workspace fingerprint reference (the previous canonical-copy algorithm) -------------------------------

const compareCodeUnits = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const DERIVED = new Set(["docNum", "docAvg", "docCount"]);

function referenceCanonicalizeObject(value, key) {
  const out = {};
  for (const k of Object.keys(value).sort(compareCodeUnits)) {
    if (key === "data" && DERIVED.has(k)) continue;
    const c = referenceCanonicalizeContent(value[k], k);
    if (c !== undefined) out[k] = c;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function referenceCanonicalizeContent(value, key) {
  if (Array.isArray(value)) return value.length > 0 ? value.map((item) => referenceCanonicalizeContent(item, "") ?? null) : undefined;
  if (value && typeof value === "object") return referenceCanonicalizeObject(value, key);
  return value === "" || value === null || value === false ? undefined : value;
}

function referenceHash(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.codePointAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return text.length.toString(36) + "-" + h.toString(36);
}

function referenceFnvStep(h, text) {
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h;
}

const REF_NULL_STYLE = referenceFnvStep(0x811c9dc5, "null") >>> 0;
const referenceStyleHash = (style) => referenceFnvStep(0x811c9dc5, JSON.stringify(referenceCanonicalizeContent(style, "style") ?? null)) >>> 0;
const isBlank = (v) => v === undefined || v === null || v === "" || v === false;

function referenceCellDigest(ref, entry, seed) {
  if (!entry || typeof entry !== "object") return 0;
  const { value, formula, style } = entry;
  const plain = Object.keys(entry).length <= 3 && entry.link === undefined && (value === undefined || typeof value === "string") &&
    (formula === undefined || typeof formula === "string") && (style === undefined || (style && typeof style === "object"));
  let h = referenceFnvStep(seed, ref);
  if (plain) {
    const styleHash = style ? referenceStyleHash(style) : REF_NULL_STYLE;
    if (isBlank(value) && isBlank(formula) && styleHash === REF_NULL_STYLE) return 0;
    h = referenceFnvStep(referenceFnvStep(h, "\u0000" + (value ?? "")), "\u0001" + (formula ?? ""));
    h = Math.imul(h ^ styleHash, 0x01000193);
  } else {
    const canonical = referenceCanonicalizeContent(entry, ref);
    if (canonical === undefined) return 0;
    h = referenceFnvStep(h, "\u0003" + JSON.stringify(canonical));
  }
  return h >>> 0;
}

function referenceSheetDigest(sheets) {
  let lo = 0, hi = 0;
  for (const name of Object.keys(sheets || {})) {
    const map = sheets[name];
    if (!map || typeof map !== "object") continue;
    const seed = referenceFnvStep(0x811c9dc5, name + "\u0004");
    for (const ref in map) {
      const h = referenceCellDigest(ref, map[ref], seed);
      lo = (lo + h) >>> 0;
      hi = (hi + (Math.imul(h ^ (h >>> 16), 0x85ebca6b) ^ (h >>> 13))) >>> 0;
    }
  }
  return lo.toString(36) + "." + hi.toString(36);
}

function referenceContentFingerprint(snap, protect) {
  const pdf = (s) => (s && typeof s === "object" ? (({ formVisible: _fv, currentPage: _cp, ...rest }) => rest)(s) : s);
  const parts = [
    snap.docTabs, snap.sheetRowCounts, snap.sheetColumnWidths, snap.sheetRules, snap.sheetLayout, snap.workbookTheme, snap.customTableStyles, snap.cellStyles, snap.definedNames,
    snap.sheetFrozen, snap.sheetOrder, snap.calcOptions, snap.workbookProps, snap.slides, pdf(snap.pdfStudio), snap.pdfRotationDeg,
    snap.baseState, snap.boardState?.nodes, snap.boardState?.connectors,
  ];
  if (protect) parts.push(protect);
  return referenceHash(JSON.stringify(referenceCanonicalizeContent(parts, ""))) + "-" + referenceSheetDigest(snap.sheets);
}

function referenceModuleFingerprint(snap, mod) {
  if (mod === "SHEET") {
    const rest = [snap.sheetRowCounts, snap.sheetColumnWidths, snap.sheetRules, snap.sheetLayout, snap.workbookTheme, snap.customTableStyles, snap.cellStyles, snap.definedNames, snap.sheetFrozen, snap.sheetOrder, snap.calcOptions, snap.workbookProps];
    return referenceHash(JSON.stringify(referenceCanonicalizeContent(rest, ""))) + "-" + referenceSheetDigest(snap.sheets);
  }
  const pdf = (s) => (s && typeof s === "object" ? (({ formVisible: _fv, currentPage: _cp, ...rest }) => rest)(s) : s);
  const parts = {
    DOC: [snap.docTabs?.DOC], HWP: [snap.docTabs?.HWP], SLIDE: [snap.slides], BASE: [snap.baseState],
    BOARD: [snap.boardState?.nodes, snap.boardState?.connectors], PDF: [pdf(snap.pdfStudio), snap.pdfRotationDeg],
  }[mod] || [];
  return referenceHash(JSON.stringify(referenceCanonicalizeContent(parts, "")));
}

test("the workspace fingerprint gives the exact canonical string for canonical and odd inputs", () => {
  const env = loadAll(["workspace-session.js"]);
  const { contentFingerprint, moduleFingerprint } = env.__CONSORSOFFICE_WORKSPACE_SESSION_UTILS__;
  const holey = Object.assign([], { length: 3 });
  holey[1] = "kept";
  const makeSnap = (variant) => ({
    docTabs: { DOC: { p: "본문 \"" + variant, data: { docNum: 7, kept: [1, "", false, null, "x"] }, nested: { empty: "", list: [] } }, HWP: null },
    sheets: {
      Sheet1: {
        A1: { value: "1", formula: "", style: { bold: true, extra: variant } },
        B2: { value: "가\n나", formula: "=A1+1", link: { target: "https://example.com/" + variant } },
        C3: { value: "", formula: "" },
        D4: { flag: true, nested: { a: "😀", lone: "\ud800", ctrl: "\u0001" }, holes: holey },
        E5: { value: "0", formula: "", style: Object.freeze({ size: variant }) },
      },
    },
    sheetRowCounts: { Sheet1: 12 }, sheetColumnWidths: { Sheet1: { A: 72 } }, sheetRules: { Sheet1: { cf: [] } },
    sheetLayout: { Sheet1: { merges: ["A1:B2"], page: { orientation: "landscape" } } }, workbookTheme: null,
    customTableStyles: {}, cellStyles: [], definedNames: {}, sheetFrozen: { Sheet1: { rows: 1 } }, sheetOrder: ["Sheet1"],
    calcOptions: { mode: "auto" }, workbookProps: { title: "제목" }, defaultFont: null,
    slides: [{ title: "슬라이드", bullets: ["", "하나"] }], pdfStudio: { formVisible: false, currentPage: 1, page: 1 }, pdfRotationDeg: 0,
    baseState: { tables: [], data: { docAvg: 1, keep: true } }, boardState: { nodes: [{ id: "n1", x: 1 }], connectors: [] },
  });
  for (const variant of ["a", "b", "한글", "\ud83d\ude00"]) {
    const snap = makeSnap(variant);
    assert.equal(contentFingerprint(snap, null), referenceContentFingerprint(snap, null), `content ${variant}`);
    assert.equal(contentFingerprint(snap, { lock: true }), referenceContentFingerprint(snap, { lock: true }), `protect ${variant}`);
    for (const mod of ["SHEET", "DOC", "HWP", "SLIDE", "BASE", "BOARD", "PDF"]) {
      assert.equal(moduleFingerprint(snap, mod), referenceModuleFingerprint(snap, mod), `${mod} ${variant}`);
    }
  }
  const empty = makeSnap("empty");
  empty.docTabs = {}; empty.sheets = {}; empty.slides = []; empty.baseState = null; empty.boardState = null; empty.pdfStudio = null; empty.pdfRotationDeg = 0;
  assert.equal(contentFingerprint(empty, null), referenceContentFingerprint(empty, null));
});

test("the sheet cell digest avoids per-cell key arrays and prefix string allocations", () => {
  const source = uiSource("workspace-session.js");
  const body = source.match(/function cellDigest\(ref, entry, seed\) \{[\s\S]*?\n  \}/);
  assert.ok(body, "cellDigest definition exists");
  assert.doesNotMatch(body[0], /Object\.keys\(/);
  assert.doesNotMatch(body[0], /"\u0000"\s*\+|"\u0001"\s*\+|"\u0003"\s*\+/);
  assert.match(body[0], /fnvStepCode\(h, 0, value \?\? ""\)/);
  assert.match(body[0], /fnvStepCode\(h, 1, formula \?\? ""\)/);
  assert.match(body[0], /fnvStepCode\(h, 3, JSON\.stringify\(canonical\)\)/);
});
