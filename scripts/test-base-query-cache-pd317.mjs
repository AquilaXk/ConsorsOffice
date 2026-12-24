import assert from "node:assert/strict";
import test from "node:test";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";

const UI = "../crates/consorsoffice-app/ui/";
const MODULES = ["sheet-nav.js", "base-model.js", "base-query-cache.js", "base-virtual.js", "base-grid-window.js", "base-cell-nav.js", "base-clipboard.js", "base-cell-select.js", "base-studio.js"];

function normalizeQuery(q) {
  return {
    totalCount: q.totalCount,
    filteredCount: q.filteredCount,
    numericSums: q.numericSums,
    rows: q.rows.map((r) => ({ id: r.record.id, origIdx: r.origIdx, values: r.values, displays: r.displays })),
    groups: q.groups.map((g) => ({
      key: g.key, label: g.label, count: g.count, collapsed: g.collapsed, numericSums: g.numericSums,
      ids: g.records.map((r) => r.record.id),
    })),
  };
}

async function openBase() {
  const { document, host } = await createWorkspaceHarness();
  for (const name of MODULES) loadUiModule(new URL(UI + name, import.meta.url), host);
  const root = document.createElement("section");
  root.id = "pane-base";
  root.className = "editor-pane base-pane";
  document.querySelector(".canvas-stage").appendChild(root);
  root.hidden = false;
  const studio = host.__CONSORSOFFICE_CREATE_BASE_STUDIO__({
    document, rootEl: root, invokeIpc: () => null, deliverExport: () => ({ ok: true }),
    setFeedback: () => {}, recordUndo: () => {}, captureUndo: () => JSON.stringify(studio.getState()), commitUndo: () => {}, noteActivity: () => {},
  });
  studio.bind();
  return { M: host.__CONSORSOFFICE_BASE_MODEL__, C: host.__CONSORSOFFICE_CREATE_BASE_QUERY_CACHE__, studio, root };
}

test("PD-317 incremental query matches stateless queryTableView across edits, paste, sort, filter, group, relations, and floats", async () => {
  const { root, M, studio } = await openBase();
  const fields = [
    { id: "f1", name: "이름", type: "text" },
    { id: "f2", name: "수량", type: "number" },
    { id: "f3", name: "상태", type: "select", options: ["대기", "진행", "완료"] },
    { id: "f4", name: "고객", type: "relation", relationTableId: "tc" },
    { id: "f5", name: "합계", type: "formula", formula: "ROUND({수량} / 3, 4)" },
    { id: "f6", name: "확인", type: "checkbox" },
    { id: "f7", name: "날짜", type: "date" },
  ];
  const records = [
    { id: "r0", values: { f1: "항목 0", f2: 10, f3: "진행", f4: ["c0"], f6: true, f7: "2026-11-01" } },
    { id: "r1", values: { f1: "항목 1", f2: 0.1, f3: "대기", f4: ["c1"], f6: false, f7: "2026-11-02" } },
    { id: "r2", values: { f1: "항목 2", f2: 0.2, f3: "대기", f4: ["c0"], f6: true, f7: "2026-11-03" } },
    { id: "r3", values: { f1: "항목 3", f2: 10, f3: "완료", f4: [], f6: false, f7: "" } },
    { id: "r4", values: { f1: "항목 4", f2: null, f3: "", f4: ["c1"], f6: false, f7: "2026-11-05" } },
  ];
  const tc = { id: "tc", name: "고객", fields: [{ id: "c1", name: "이름", type: "text" }], records: [{ id: "c0", values: { c1: "김" } }, { id: "c1", values: { c1: "이" } }] };
  studio.setState({ version: 1, activeTableId: "t1", tables: [{ id: "t1", name: "표", fields, records }, tc] });

  const check = (label, tblId = "t1") => {
    const snap = studio.getState();
    snap.activeTableId = tblId;
    const expected = normalizeQuery(M.queryTableView(snap, tblId));
    const actual = normalizeQuery(studio.liveQuery());
    assert.deepEqual(actual, expected, label);
    assert.deepEqual(Object.keys(studio.liveQuery()), Object.keys(M.queryTableView(snap, tblId)), label + " keys");
  };

  check("initial");
  studio.updateCell("r1", "f1", "수정 1"); check("default non-numeric edit");
  studio.updateCell("r0", "f2", 25); check("default numeric edit with float sum in col");
  studio.addRecord({ f1: "추가 A", f2: 30, f3: "완료", f6: true }); check("default addRecord");
  studio.deleteRecord("r2"); check("default delete middle row");

  studio.setSorts([{ fieldId: "f2", dir: "asc" }, { fieldId: "f1", dir: "desc" }]); check("multi-sort set");
  studio.updateCell("r0", "f2", 10); check("sort key edit ties with origIdx");
  studio.updateCell("r1", "f2", 0); check("div/non-int formula update");

  studio.setFilters([{ fieldId: "f2", op: "gte", value: "0.1" }, { fieldId: "f6", op: "eq", value: "true" }], "or"); check("OR filter set");
  studio.updateCell("r4", "f2", 15); check("filter miss -> hit");
  studio.updateCell("r4", "f2", null); check("filter hit -> miss");
  studio.updateCells([{ recordId: "r0", fieldId: "f1", value: "배치" }, { recordId: "r3", fieldId: "f2", value: 12 }]); check("batch updateCells");

  studio.setGroupBy("f3"); check("group by select");
  studio.updateCell("r0", "f3", "완료"); check("group bucket move");
  studio.updateCell("r0", "f2", 40); check("in-bucket sum update");
  studio.setGroupBy("f6"); check("group by checkbox");
  studio.deleteRecord("r0"); check("delete inside grouped view");
  studio.setFieldWidth("f1", 220); studio.setRowHeight(32); check("width/rowHeight keep query exact");

  // Edit target relation table `고객` and switch back to `표` to verify external dependency invalidation.
  const st2 = studio.getState(); st2.activeTableId = "tc"; studio.setState(st2);
  check("customer table", "tc");
  studio.updateCell("c1", "c1", "박");
  root.querySelector('[data-table-id="t1"]').click();
  check("relation target rename propagated to 표");

  // Schema mutations invalidate cache cleanly.
  studio.addField({ name: "메모", type: "text" }); check("addField");
  studio.updateField("f5", { name: "몫", type: "formula", formula: "{수량} * 3" }); check("updateField formula");
  studio.deleteField("f7"); check("deleteField");
});

test("PD-317 handles self-cyclic and mutual-cyclic relation tables safely without stale cache (PD-265)", async () => {
  const { root, M, studio } = await openBase();
  studio.setState({
    version: 1,
    activeTableId: "A",
    tables: [
      { id: "A", name: "A", fields: [{ id: "t", name: "제목", type: "formula", formula: "{참조}" }, { id: "r", name: "참조", type: "relation", relationTableId: "B" }], records: [{ id: "ra", values: { r: ["rb"] } }] },
      { id: "B", name: "B", fields: [{ id: "t2", name: "제목", type: "formula", formula: "{참조}" }, { id: "r2", name: "참조", type: "relation", relationTableId: "A" }], records: [{ id: "rb", values: { r2: ["ra"] } }] },
    ],
  });
  assert.equal(studio.liveQuery().rows[0].displays.r, "#CYCLE!");
  studio.updateCell("ra", "r", []);
  assert.deepEqual(normalizeQuery(studio.liveQuery()), normalizeQuery(M.queryTableView(studio.getState(), "A")));
});

test("PD-317 benchmark compares stateless queryTableView vs incremental cache on 10,000 and 100,000 rows", async () => {
  const { M, C, studio } = await openBase();
  const makeState = (n) => ({
    version: 1,
    activeTableId: "t1",
    tables: [
      {
        id: "t1", name: "표",
        fields: [
          { id: "f1", name: "이름", type: "text" }, { id: "f2", name: "수량", type: "number" },
          { id: "f3", name: "상태", type: "select", options: ["대기", "진행", "완료"] },
          { id: "f4", name: "고객", type: "relation", relationTableId: "tc" },
          { id: "f5", name: "합계", type: "formula", formula: "{수량} * 2" },
        ],
        records: Array.from({ length: n }, (_, i) => ({
          id: "r" + i, values: { f1: "항목 " + i, f2: i, f3: ["대기", "진행", "완료"][i % 3], f4: i % 2 === 0 ? ["c" + (i % 20)] : [] },
        })),
      },
      { id: "tc", name: "고객", fields: [{ id: "c1", name: "이름", type: "text" }], records: Array.from({ length: 20 }, (_, i) => ({ id: "c" + i, values: { c1: "고객 " + i } })) },
    ],
  });

  // Track deterministic work via row-object identity preservation (10k studio) and a wrapped model
  // (100k cache) instead of wall-clock ms assertions.
  const st10k = makeState(10000);
  let untouchedReads = 0;
  for (let i = 0; i < 100; i += 1) {
    const raw = st10k.tables[0].records[i].values;
    st10k.tables[0].records[i].values = new Proxy(raw, {
      get(t, p, r) { untouchedReads += 1; return Reflect.get(t, p, r); },
    });
  }
  M.queryTableView(st10k, "t1");
  assert.ok(untouchedReads >= 100, `stateless queryTableView scanned ${untouchedReads} sentinel cells`);

  // Incremental studio.updateCell preserves untouched row references (no full rebuild) while updating r9000.
  studio.setState(makeState(10000));
  studio.updateCell("r9000", "f2", 9001);
  const beforeRows = studio.liveQuery().rows;
  const untouchedRefs = [beforeRows[0], beforeRows[100], beforeRows[5000], beforeRows[9999]];
  const prevDirtyRow = beforeRows[9000];
  for (let i = 0; i < 12; i += 1) {
    studio.updateCell("r9000", "f2", 9100 + i);
  }
  const afterRows = studio.liveQuery().rows;
  assert.equal(afterRows[0], untouchedRefs[0], "incremental studio edit keeps row 0 object identity");
  assert.equal(afterRows[100], untouchedRefs[1], "incremental studio edit keeps row 100 object identity");
  assert.equal(afterRows[5000], untouchedRefs[2], "incremental studio edit keeps row 5000 object identity");
  assert.equal(afterRows[9999], untouchedRefs[3], "incremental studio edit keeps row 9999 object identity");
  assert.notEqual(afterRows[9000], prevDirtyRow, "dirty row r9000 was re-evaluated");
  assert.equal(afterRows[9000].values.f5, (9100 + 11) * 2, "dirty row formula reflects latest edit");

  // 100,000 rows isolated query comparison with wrapped model methods (works even when M is frozen).
  let formulaCalls = 0, formatCalls = 0;
  const trackedM = {
    ...M,
    evaluateFormula(...args) { formulaCalls += 1; return M.evaluateFormula(...args); },
    formatCellDisplay(...args) { formatCalls += 1; return M.formatCellDisplay(...args); },
  };
  const countWork = (fn) => {
    const f0 = formulaCalls, d0 = formatCalls;
    fn();
    return { formulas: formulaCalls - f0, formats: formatCalls - d0 };
  };

  const st100k = makeState(100000);
  const cache = C(trackedM);
  const build100kWork = countWork(() => { cache.query(st100k, "t1"); });
  const inc100kWork = countWork(() => {
    for (let i = 0; i < 10; i += 1) {
      M.updateCell(st100k, "t1", "r95000", "f2", 50000 + i, cache.index(st100k));
      cache.noteUpdate(st100k, "t1", ["r95000"]);
      cache.query(st100k, "t1");
    }
  });

  st100k.tables[0].sorts = [{ fieldId: "f2", dir: "desc" }];
  st100k.tables[0].filters = [{ fieldId: "f2", op: "gte", value: "100" }];
  st100k.tables[0].groupByFieldId = "f3";
  cache.query(st100k, "t1");
  const inc100kGroupedWork = countWork(() => {
    for (let i = 0; i < 10; i += 1) {
      M.updateCell(st100k, "t1", "r95000", "f2", 95000 + i, cache.index(st100k));
      cache.noteUpdate(st100k, "t1", ["r95000"]);
      cache.query(st100k, "t1");
    }
  });

  assert.equal(build100kWork.formulas, 100000, "initial 100k build evaluates every row");
  assert.equal(inc100kWork.formulas, 10, "10 incremental 100k plain edits evaluate 1 dirty row each");
  assert.equal(inc100kGroupedWork.formulas, 10, "10 incremental 100k filter+sort+group edits evaluate 1 dirty row each");
  assert.ok(inc100kWork.formats <= 10 * 10 && inc100kGroupedWork.formats <= 10 * 10,
    `incremental 100k formats: plain=${inc100kWork.formats}, grouped=${inc100kGroupedWork.formats}`);
});

test("PD-317 workspace harness records O(1) base-cells undo delta and round-trips undo/redo on 10,000 rows", async () => {
  const h = await createWorkspaceHarness({ search: "?module=BASE&win=w-base-undo-pd317" });
  const { host, document } = h;
  const studio = host.__CONSORSOFFICE_BASE_BOARD_HOST__.getBaseStudio();
  const H = host.__CONSORSOFFICE_WORKSPACE_HISTORY__;
  studio.setState({
    version: 1,
    activeTableId: "t1",
    tables: [{
      id: "t1",
      name: "표",
      fields: [{ id: "f1", name: "이름", type: "text" }, { id: "f2", name: "수량", type: "number" }],
      records: Array.from({ length: 10000 }, (_, i) => ({ id: "r" + i, values: { f1: "항목 " + i, f2: i + 1 } })),
    }],
  });
  const sumBefore = studio.liveQuery().numericSums.f2;
  const bytesBefore = H.sizes().bytes;
  assert.equal(studio.updateCell("r9000", "f2", 109001).ok, true);
  assert.equal(studio.updateCells([{ recordId: "r1", fieldId: "f1", value: "일괄" }, { recordId: "r2", fieldId: "f2", value: 1002 }]).ok, true);
  const deltaBytes = H.sizes().bytes - bytesBefore;
  assert.ok(deltaBytes > 0 && deltaBytes <= 1024, `expected compact base-cells undo steps, got ${deltaBytes}`);
  assert.equal(studio.liveQuery().numericSums.f2, sumBefore + 100000 + (1002 - 3));

  const undoBtn = document.querySelector('.md-item[data-studio-menu-cmd="studio-undo"]');
  const redoBtn = document.querySelector('.md-item[data-studio-menu-cmd="studio-redo"]');
  h.userClick(undoBtn);
  await flushAsyncTurns(6);
  assert.equal(studio.liveQuery().rows[1].values.f1, "항목 1");
  assert.equal(studio.liveQuery().numericSums.f2, sumBefore + 100000);
  h.userClick(undoBtn);
  await flushAsyncTurns(6);
  assert.equal(studio.liveQuery().rows[9000].values.f2, 9001);
  assert.equal(studio.liveQuery().numericSums.f2, sumBefore);
  h.userClick(redoBtn);
  await flushAsyncTurns(6);
  assert.equal(studio.liveQuery().rows[9000].values.f2, 109001);
  assert.equal(studio.liveQuery().numericSums.f2, sumBefore + 100000);
});

test("PD-317 in-place grid refresh keeps table and untouched rows while replacing only edited visible row", async () => {
  const { root, studio } = await openBase();
  studio.setState({
    version: 1,
    activeTableId: "t1",
    tables: [{
      id: "t1",
      name: "표",
      fields: [
        { id: "f1", name: "이름", type: "text" },
        { id: "f2", name: "수량", type: "number" },
        { id: "f3", name: "상태", type: "select", options: ["대기", "진행", "완료"] },
      ],
      records: Array.from({ length: 10000 }, (_, i) => ({
        id: "r" + i,
        values: { f1: "항목 " + i, f2: i, f3: ["대기", "진행", "완료"][i % 3] },
      })),
    }],
  });
  studio.setSorts([{ fieldId: "f2", dir: "desc" }]);
  studio.setFilters([{ fieldId: "f2", op: "gte", value: "100" }], "and");
  studio.setGroupBy("f3");

  const tblBefore = root.querySelector("table.base-grid-table");
  const rowsBefore = root.querySelectorAll("tr.base-grid-row");
  const row0Before = rowsBefore[0];
  const row1Before = rowsBefore[1];
  const firstId = row0Before.dataset.recordId;
  const sumBefore = studio.liveQuery().numericSums.f2;

  assert.equal(studio.updateCell("r9000", "f2", 9001).ok, true);
  assert.equal(root.querySelector("table.base-grid-table"), tblBefore);
  assert.equal(root.querySelectorAll("tr.base-grid-row")[0], row0Before);
  assert.equal(root.querySelectorAll("tr.base-grid-row")[1], row1Before);
  assert.equal(studio.liveQuery().numericSums.f2, sumBefore + 1);
  assert.ok(root.querySelectorAll(".base-footer-sum")[1]?.textContent.includes(String(sumBefore + 1)));

  assert.equal(studio.updateCell(firstId, "f1", "새 이름").ok, true);
  assert.equal(root.querySelector("table.base-grid-table"), tblBefore);
  const rowsAfterVisibleEdit = root.querySelectorAll("tr.base-grid-row");
  assert.notEqual(rowsAfterVisibleEdit[0], row0Before);
  assert.equal(rowsAfterVisibleEdit[0].dataset.recordId, firstId);
  assert.equal(rowsAfterVisibleEdit[0].querySelector('td[data-field-id="f1"] input').value, "새 이름");
  assert.equal(rowsAfterVisibleEdit[1], row1Before);
});

// PD-727: natural sort keys are tokenized once per row, relation labels are cached per state index,
// field option sets are cached per options array, dirty batches merge once, and host readers reuse the studio cache.

function referenceNaturalCompare(aStr, bStr) {
  if (aStr === bStr) return 0;
  const collator = typeof Intl !== "undefined" ? new Intl.Collator("ko") : null;
  const isDigit = (c) => c >= 48 && c <= 57;
  const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const MAX_RUNS = 512;
  let ia = 0, ib = 0;
  for (let runs = 0; ia < aStr.length && ib < bStr.length; runs += 1) {
    if (runs >= MAX_RUNS) {
      const ra = aStr.slice(ia), rb = bStr.slice(ib);
      return collator ? collator.compare(ra, rb) : cmp(ra, rb);
    }
    const dA = isDigit(aStr.charCodeAt(ia)), dB = isDigit(bStr.charCodeAt(ib));
    if (dA !== dB) return dA ? 1 : -1;
    if (dA) {
      let ea = ia, eb = ib, za = ia, zb = ib;
      while (ea < aStr.length && isDigit(aStr.charCodeAt(ea))) ea += 1;
      while (eb < bStr.length && isDigit(bStr.charCodeAt(eb))) eb += 1;
      while (za < ea && aStr.charCodeAt(za) === 48) za += 1;
      while (zb < eb && bStr.charCodeAt(zb) === 48) zb += 1;
      if (ea - za !== eb - zb) return ea - za > eb - zb ? 1 : -1;
      for (let k = 0; k < ea - za; k += 1) { const diff = aStr.charCodeAt(za + k) - bStr.charCodeAt(zb + k); if (diff !== 0) return diff > 0 ? 1 : -1; }
      ia = ea; ib = eb;
    } else {
      let ta = ia + 1, tb = ib + 1;
      while (ta < aStr.length && !isDigit(aStr.charCodeAt(ta))) ta += 1;
      while (tb < bStr.length && !isDigit(bStr.charCodeAt(tb))) tb += 1;
      const segA = aStr.slice(ia, ta), segB = bStr.slice(ib, tb);
      if (segA !== segB) { const c = collator ? collator.compare(segA, segB) : cmp(segA, segB); if (c !== 0) return c; }
      ia = ta; ib = tb;
    }
  }
  return ia < aStr.length ? 1 : ib < bStr.length ? -1 : 0;
}

test("PD-727 natural sort keys keep the reference order across numbers, Korean text, and the 512-run cap", async () => {
  const env = {};
  loadUiModule(new URL(UI + "base-model.js", import.meta.url), env);
  loadUiModule(new URL(UI + "base-query-cache.js", import.meta.url), env);
  const M = env.__CONSORSOFFICE_BASE_MODEL__, C = env.__CONSORSOFFICE_CREATE_BASE_QUERY_CACHE__;
  const manyRunsA = Array.from({ length: 530 }, (_, i) => (i % 2 ? String(i % 10) : ["가", "나", "다"][i % 3])).join("");
  const manyRunsB = manyRunsA.slice(0, -1) + "9";
  const samples = [
    "항목 1", "항목 2", "항목 10", "항목 02", "항목 002", "A-1", "A-01", "a-2",
    "가나다 3", "가나 10", "가\u1100\u1161", "ㄱㄴㄷ", "", "0", "00", "1e3", " 2", "2 ",
    "x1y2z3", "x01y002z0003", manyRunsA, manyRunsB, "가".repeat(40) + "1", "가".repeat(40) + "2",
  ];
  const field = { id: "f1", name: "이름", type: "text" };
  for (const a of samples) for (const b of samples) {
    const got = M.compareFieldValues(a, b, a, b, field);
    const want = referenceNaturalCompare(a, b);
    assert.equal(got === 0 ? 0 : got < 0 ? -1 : 1, want === 0 ? 0 : want < 0 ? -1 : 1, `pair ${JSON.stringify(a)} / ${JSON.stringify(b)}`);
  }
  const labels = ["항목 10", "항목 2", "항목 02", ...samples.filter((s) => s && s.length < 200), manyRunsA, manyRunsB];
  const state = {
    version: 1, activeTableId: "t1",
    tables: [{
      id: "t1", name: "표", fields: [field],
      records: labels.map((value, i) => ({ id: "r" + i, values: { f1: value } })),
      sorts: [{ fieldId: "f1", dir: "asc" }],
    }],
  };
  const q = M.queryTableView(state, "t1");
  const expected = labels.slice().sort((a, b) => referenceNaturalCompare(a, b));
  assert.deepEqual(q.rows.map((r) => r.values.f1), expected);
  for (const row of q.rows) assert.deepEqual(Object.keys(row), ["record", "values", "displays", "origIdx"], "row enumeration keys stay unchanged");

  const cache = C(M);
  const qc = cache.query(state, "t1");
  assert.deepEqual(qc.rows.map((r) => r.values.f1), expected);
  M.updateCell(state, "t1", "r0", "f1", "항목 0", cache.index(state));
  cache.noteUpdate(state, "t1", ["r0"]);
  const after = cache.query(state, "t1");
  assert.deepEqual(after.rows.map((r) => r.values.f1), M.queryTableView(state, "t1").rows.map((r) => r.values.f1));
});

test("PD-727 relation labels are cached inside a query and refreshed through the query cache", () => {
  const env = {};
  loadUiModule(new URL(UI + "base-model.js", import.meta.url), env);
  loadUiModule(new URL(UI + "base-query-cache.js", import.meta.url), env);
  const M = env.__CONSORSOFFICE_BASE_MODEL__, C = env.__CONSORSOFFICE_CREATE_BASE_QUERY_CACHE__;
  let reads = 0;
  const customers = {
    id: "tc", name: "고객",
    fields: [{ id: "title", name: "제목", type: "formula", formula: "{이름}" }, { id: "cname", name: "이름", type: "text" }],
    records: Array.from({ length: 20 }, (_, i) => {
      const values = { cname: "고객 " + i };
      return { id: "c" + i, values: new Proxy(values, { get(t, p, r) { if (p === "cname") reads += 1; return Reflect.get(t, p, r); } }) };
    }),
  };
  const orders = {
    id: "to", name: "주문",
    fields: [{ id: "o1", name: "번호", type: "text" }, { id: "o2", name: "고객", type: "relation", relationTableId: "tc" }],
    records: Array.from({ length: 500 }, (_, i) => ({ id: "o" + i, values: { o1: "주문 " + i, o2: ["c" + (i % 20)] } })),
  };
  const state = { version: 1, activeTableId: "to", tables: [customers, orders] };
  const cache = C(M);
  const q = cache.query(state, "to");
  assert.equal(q.rows.length, 500);
  assert.equal(q.rows[0].displays.o2, "고객 0");
  assert.equal(reads, 20, "the 500 rows read each of the 20 target labels once");
  assert.equal(q.index.relationLabelCache.size, 20);
  M.updateCell(state, "tc", "c0", "cname", "새 고객", cache.index(state));
  cache.noteUpdate(state, "tc", ["c0"]);
  const q2 = cache.query(state, "to");
  assert.equal(q2.rows.find((r) => r.record.id === "o0").displays.o2, "새 고객");
  assert.equal(q2.rows.find((r) => r.record.id === "o20").displays.o2, "새 고객");
  assert.equal(reads, 40, "the cache is cleared on target edits and rebuilt once for the next query");
});

test("PD-727 field option sets are built once per options array and refresh with the field options", () => {
  const env = {};
  loadUiModule(new URL(UI + "base-model.js", import.meta.url), env);
  const M = env.__CONSORSOFFICE_BASE_MODEL__;
  const state = M.createInitialBaseState();
  const options = Array.from({ length: 128 }, (_, i) => "옵션 " + i);
  let reads = 0;
  const proxyOptions = new Proxy(options, { get(t, p, r) { if (typeof p === "string" && /^\d+$/.test(p)) reads += 1; return Reflect.get(t, p, r); } });
  const multi = { id: "m", name: "분류", type: "multiSelect", options: proxyOptions, validation: {} };
  const select = { id: "s", name: "상태", type: "select", options: proxyOptions, validation: {} };
  for (let i = 0; i < 500; i += 1) {
    assert.equal(M.validateCellValue(multi, ["옵션 0", "옵션 " + (i % 128)], state).ok, true);
    assert.equal(M.validateCellValue(select, "옵션 " + (i % 128), state).ok, true);
  }
  assert.ok(reads > 0 && reads <= options.length, `the option set iterated the options once (${reads})`);
  assert.equal(M.validateCellValue(select, "없는 옵션", state).ok, false);
  assert.equal(M.updateField(state, "tbl-1", "fld-2", { options: ["새 대기", "완료"] }).ok, true);
  const updated = state.tables[0].fields.find((f) => f.id === "fld-2");
  assert.equal(M.validateCellValue(updated, "대기", state).ok, false);
  assert.equal(M.validateCellValue(updated, "새 대기", state).ok, true);
});

test("PD-727 flushDirty merges a dirty batch once and evaluates only the changed rows", async () => {
  const env = {};
  loadUiModule(new URL(UI + "base-model.js", import.meta.url), env);
  loadUiModule(new URL(UI + "base-query-cache.js", import.meta.url), env);
  const M = env.__CONSORSOFFICE_BASE_MODEL__, C = env.__CONSORSOFFICE_CREATE_BASE_QUERY_CACHE__;
  const t1 = {
    id: "t1", name: "표",
    fields: [
      { id: "f1", name: "이름", type: "text" }, { id: "f2", name: "수량", type: "number" },
      { id: "f3", name: "상태", type: "select", options: ["대기", "진행", "완료"] },
      { id: "f4", name: "합계", type: "formula", formula: "{수량} * 2" },
    ],
    records: Array.from({ length: 400 }, (_, i) => ({ id: "r" + i, values: { f1: "항목 " + i, f2: i % 60, f3: ["대기", "진행", "완료"][i % 3] } })),
    filters: [{ fieldId: "f2", op: "gte", value: "10" }],
    sorts: [{ fieldId: "f2", dir: "asc" }, { fieldId: "f1", dir: "desc" }],
    groupByFieldId: "f3",
  };
  const state = { version: 1, activeTableId: "t1", tables: [t1] };
  let formulas = 0;
  const trackedM = { ...M, evaluateFormula(...args) { formulas += 1; return M.evaluateFormula(...args); } };
  const cache = C(trackedM);
  const before = cache.query(state, "t1");
  const untouched = before.rows.find((r) => r.record.id === "r350");
  const edits = [];
  for (let k = 0; k < 40; k += 1) {
    const id = "r" + (k * 9 + 3);
    edits.push({ recordId: id, fieldId: "f2", value: k % 4 === 0 ? 5 : 70 + k });
    if (k % 3 === 0) edits.push({ recordId: id, fieldId: "f3", value: ["대기", "진행", "완료"][(k + 1) % 3] });
  }
  const f0 = formulas;
  const res = M.updateCells(state, "t1", edits, cache.index(state));
  assert.equal(res.ok, true);
  cache.noteUpdate(state, "t1", res.dirtyIds);
  const after = cache.query(state, "t1");
  assert.equal(formulas - f0, res.dirtyIds.length, "only the dirty rows are evaluated");
  assert.deepEqual(normalizeQuery(after), normalizeQuery(M.queryTableView(state, "t1")));
  assert.equal(after.rows.find((r) => r.record.id === "r350"), untouched, "untouched row objects keep identity");
});

test("PD-727 base-board-host readers go through the studio query cache", async () => {
  const h = await createWorkspaceHarness({ search: "?module=BASE&win=w-base-p0-13" });
  const { host } = h;
  const api = host.__CONSORSOFFICE_BASE_BOARD_HOST__, studio = api.getBaseStudio(), M = host.__CONSORSOFFICE_BASE_MODEL__;
  const state = {
    version: 1, activeTableId: "t1",
    tables: [{
      id: "t1", name: "표",
      fields: [{ id: "f1", name: "이름", type: "text" }, { id: "f2", name: "수량", type: "number" }],
      records: Array.from({ length: 120 }, (_, i) => ({ id: "r" + i, values: { f1: "항목 " + i, f2: i } })),
    }, {
      id: "t2", name: "둘째",
      fields: [{ id: "g1", name: "제목", type: "text" }],
      records: [{ id: "x1", values: { g1: "둘째 항목" } }],
    }],
  };
  studio.setState(state);
  let routed = 0;
  const origQueryTable = studio.queryTable;
  studio.queryTable = (id) => { routed += 1; return origQueryTable(id); };
  const plain = api.extractPlainText("BASE");
  const ctx = api.extractCopilotContext("BASE");
  const tool = api.readBaseRecordsTool({ offset: 0, limit: 5 });
  assert.ok(routed >= 4, "two table queries for plain text, one for context, one for the tool");
  assert.match(plain, /항목 0/);
  assert.equal(ctx.context.base.totalRecords, 120);
  assert.match(tool, /일치 120건/);
  const origStateless = M.queryTableView;
  M.queryTableView = () => { throw new Error("stateless queryTableView must not be called"); };
  try {
    assert.equal(api.extractPlainText("BASE"), plain);
    assert.deepEqual(api.extractCopilotContext("BASE"), ctx);
    assert.equal(api.readBaseRecordsTool({ offset: 0, limit: 5 }), tool);
  } finally {
    M.queryTableView = origStateless;
  }
});
