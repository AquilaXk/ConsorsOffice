import assert from "node:assert/strict";
import test from "node:test";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule } from "./test-support/modules.mjs";

// BASE query, filter, sort, relation, persistence and export contract: hostile query state fails closed,
// damaged saved models are refused whole, exports follow the query view, and transient query UI never
// survives a document, table or module switch.

const MODEL = new URL("../crates/consorsoffice-app/ui/base-model.js", import.meta.url);
const CACHE = new URL("../crates/consorsoffice-app/ui/base-query-cache.js", import.meta.url);

function loadModel() {
  const env = {};
  loadUiModule(MODEL, env);
  return env.__CONSORSOFFICE_BASE_MODEL__;
}

function loadModelAndCache() {
  const env = {};
  loadUiModule(MODEL, env);
  loadUiModule(CACHE, env);
  return { M: env.__CONSORSOFFICE_BASE_MODEL__, C: env.__CONSORSOFFICE_CREATE_BASE_QUERY_CACHE__ };
}

const fields = () => [
  { id: "f1", name: "이름", type: "text" },
  { id: "f2", name: "수량", type: "number" },
  { id: "f3", name: "확인", type: "checkbox" },
  { id: "f4", name: "날짜", type: "date" },
];
const records = () => [
  { id: "r1", values: { f1: "alpha", f2: 5, f3: true, f4: "2026-11-02" } },
  { id: "r2", values: { f1: "beta", f2: 1, f3: false, f4: "2026-11-01" } },
  { id: "r3", values: { f1: "gamma", f2: 20, f3: false, f4: "" } },
  { id: "r4", values: { f1: "delta", f2: -3, f3: true, f4: "2026-11-03" } },
];
const table = (extra = {}) => ({ id: "t1", name: "표", fields: fields(), records: records(), filters: [], filterConjunction: "and", sorts: [], groupByFieldId: "", collapsedGroups: [], ...extra });
const validState = (extra = {}) => ({ version: 1, activeTableId: "t1", nextTableSeq: 2, nextFieldSeq: 5, nextRecordSeq: 5, tables: [table(extra)] });
const clone = (v) => JSON.parse(JSON.stringify(v));
const hydrate = (M, mutate) => {
  const raw = validState();
  mutate(raw.tables[0], raw);
  return M.hydrateBaseState(raw);
};

test("BASE query filters, sorts and relations fail closed on hostile values", () => {
  const { M, C } = loadModelAndCache();
  const st = validState({
    fields: [...fields(), { id: "f6", name: "고객", type: "relation", relationTableId: "tc" }],
    records: [
      { id: "r1", values: { f1: "alpha", f2: NaN, f3: true, f4: "2026-11-02", f6: ["c0", "ghost"] } },
      { id: "r2", values: { f1: "beta", f2: 5, f3: false, f4: "2026-11-01", f6: [] } },
      { id: "r3", values: { f1: "gamma", f2: Infinity, f3: false, f4: "", f6: ["c0"] } },
      { id: "r4", values: { f1: "delta", f2: -3, f3: true, f4: "2026-11-03", f6: [] } },
    ],
  });
  st.tables.push({ id: "tc", name: "고객", fields: [{ id: "c1", name: "이름", type: "text" }], records: [{ id: "c0", values: { c1: "한빛" } }] });
  const q = M.queryTableView(st, "t1");
  assert.equal(q.numericSums.f2, 2, "NaN/Infinity never enter numeric sums");
  assert.ok(Number.isFinite(M.compareFieldValues(NaN, 5, "", "5", { id: "f2", type: "number" })));
  assert.ok(Number.isFinite(M.compareFieldValues(Infinity, -3, "", "-3", { id: "f2", type: "number" })));
  assert.equal(M.matchesFilterRule({ op: "between", value: "1" }, q.rows[0], st.tables[0].fields[1]), false);
  assert.equal(M.matchesFilterRule({ op: "eq", value: "5" }, q.rows.find((r) => r.record.id === "r2"), st.tables[0].fields[1]), true);

  const withFilters = clone(st);
  withFilters.tables[0].filters = [{ fieldId: "f1", op: "weird", value: "alpha" }];
  assert.equal(M.queryTableView(withFilters, "t1").filteredCount, 0, "an unknown filter operator matches nothing");
  withFilters.tables[0].filters = [{ fieldId: "missing", op: "contains", value: "a" }];
  assert.equal(M.queryTableView(withFilters, "t1").filteredCount, 0, "a dead filter field fails closed");
  withFilters.tables[0].filters = "not-an-array";
  assert.equal(M.queryTableView(withFilters, "t1").filteredCount, 0, "a malformed filter list fails closed");
  withFilters.tables[0].filters = [{ fieldId: "f1", op: "contains", value: "a" }];
  withFilters.tables[0].sorts = [{ fieldId: "f2", dir: "asc" }];
  const sorted = M.queryTableView(withFilters, "t1").rows;
  assert.deepEqual(sorted.map((r) => r.record.id), ["r4", "r2", "r1", "r3"], "finite numbers sort first, nonfinite values last");

  const cache = C(M);
  for (const filters of [[{ fieldId: "f1", op: "weird", value: "alpha" }], "not-an-array", [{ fieldId: "missing", op: "contains", value: "a" }]]) {
    const bad = clone(st);
    bad.tables[0].filters = filters;
    const expected = M.queryTableView(bad, "t1");
    const actual = cache.query(bad, "t1");
    assert.equal(actual.filteredCount, expected.filteredCount);
  }

  const relField = st.tables[0].fields.find((f) => f.id === "f6");
  assert.deepEqual(M.resolveRelationItems(st, relField, ["c0", "ghost", "c0"]).map((i) => i.label), ["한빛", "한빛"], "a dead relation id is skipped, not resolved");
  assert.equal(M.queryTableView(st, "t1").rows.find((r) => r.record.id === "r1").displays.f6, "한빛", "only live relation targets are shown");
});

test("BASE hydration refuses damaged query, view, schema and value state whole", () => {
  const M = loadModel();
  const loaded = M.hydrateBaseState(validState({
    filters: [{ fieldId: "f1", op: "contains", value: "a" }], sorts: [{ fieldId: "f1", dir: "desc" }],
    groupByFieldId: "f3", collapsedGroups: ["대기"], filterConjunction: "or", calendarMonth: "2026-11",
  }));
  assert.equal(loaded.ok, true, loaded.error);
  assert.deepEqual(loaded.state.tables[0].filters, [{ fieldId: "f1", op: "contains", value: "a" }]);
  const serialized = M.serializeBaseState(loaded.state);
  assert.equal(serialized.version, 1);
  const again = M.hydrateBaseState(JSON.stringify(serialized));
  assert.equal(again.ok, true, again.error);
  assert.deepEqual(again.state, loaded.state);
  assert.equal(new Set(serialized.tables.map((t) => t.id)).size, 1);

  const bad = [];
  const add = (label, mutate) => { const raw = validState(); mutate(raw.tables[0], raw); bad.push([label, raw]); };
  add("future version", (_t, raw) => { raw.version = 2; });
  for (const value of [NaN, Infinity, 0, -1, 1.5, "2", 1e300]) add(`bad nextRecordSeq ${String(value)}`, (_t, raw) => { raw.nextRecordSeq = value; });
  add("bad nextFieldSeq", (_t, raw) => { raw.nextFieldSeq = -1; });
  add("bad nextTableSeq", (_t, raw) => { raw.nextTableSeq = "3"; });
  add("filters not array", (t) => { t.filters = "bad"; });
  add("filters object", (t) => { t.filters = {}; });
  add("too many filters", (t) => { t.filters = Array.from({ length: 65 }, () => ({ fieldId: "f1", op: "contains", value: "a" })); });
  add("null filter", (t) => { t.filters = [null]; });
  add("dead filter field", (t) => { t.filters = [{ fieldId: "ghost", op: "contains", value: "a" }]; });
  add("unknown filter op", (t) => { t.filters = [{ fieldId: "f1", op: "between", value: "a" }]; });
  add("numeric filter value", (t) => { t.filters = [{ fieldId: "f2", op: "eq", value: 5 }]; });
  add("oversized filter value", (t) => { t.filters = [{ fieldId: "f1", op: "contains", value: "a".repeat(8193) }]; });
  add("control filter value", (t) => { t.filters = [{ fieldId: "f1", op: "contains", value: "a\u0000b" }]; });
  add("bad conjunction", (t) => { t.filterConjunction = "xor"; });
  add("sorts not array", (t) => { t.sorts = "bad"; });
  add("too many sorts", (t) => { t.sorts = Array.from({ length: 17 }, () => ({ fieldId: "f1", dir: "asc" })); });
  add("dead sort field", (t) => { t.sorts = [{ fieldId: "ghost", dir: "asc" }]; });
  add("bad sort direction", (t) => { t.sorts = [{ fieldId: "f1", dir: "up" }]; });
  add("missing sort direction", (t) => { t.sorts = [{ fieldId: "f1" }]; });
  add("dead group field", (t) => { t.groupByFieldId = "ghost"; });
  add("dead kanban field", (t) => { t.kanbanFieldId = "ghost"; });
  add("wrong calendar field type", (t) => { t.calendarFieldId = 7; });
  add("bad calendar month", (t) => { t.calendarMonth = "2026-13"; });
  add("collapsed groups not array", (t) => { t.collapsedGroups = "대기"; });
  add("collapsed group not string", (t) => { t.collapsedGroups = [1]; });
  add("collapsed group NUL", (t) => { t.collapsedGroups = ["a\u0000b"]; });
  add("control table id", (t) => { t.id = "t\u0001"; });
  add("control table name", (t) => { t.name = "표\u0000"; });
  add("long table name", (t) => { t.name = "가".repeat(129); });
  add("control field id", (t) => { t.fields[0].id = "f\u0001"; });
  add("control field name", (t) => { t.fields[0].name = "이름\u0000"; });
  add("long field name", (t) => { t.fields[0].name = "가".repeat(129); });
  add("options not array", (t) => { t.fields.push({ id: "f5", name: "선택", type: "select", options: "a,b" }); });
  add("too many options", (t) => { t.fields.push({ id: "f5", name: "선택", type: "select", options: Array.from({ length: 257 }, (_, i) => `o${i}`) }); });
  add("numeric option", (t) => { t.fields.push({ id: "f5", name: "선택", type: "select", options: [1] }); });
  add("control option", (t) => { t.fields.push({ id: "f5", name: "선택", type: "select", options: ["a\u0000"] }); });
  add("numeric relation target", (t) => { t.fields.push({ id: "f5", name: "관계", type: "relation", relationTableId: 5 }); });
  add("numeric formula", (t) => { t.fields.push({ id: "f5", name: "수식", type: "formula", formula: 5 }); });
  add("duplicate field ids", (t) => { t.fields.push({ id: "f1", name: "중복", type: "text" }); });
  add("duplicate record ids", (t) => { t.records.push({ id: "r1", values: { f1: "dup" } }); });
  add("record not object", (t) => { t.records = [7]; });
  add("control record id", (t) => { t.records[0].id = "r\u0001"; });
  add("record values array", (t) => { t.records[0].values = []; });
  add("dead value field", (t) => { t.records[0].values.ghost = "x"; });
  add("control text value", (t) => { t.records[0].values.f1 = "a\u0000b"; });
  add("other control text value", (t) => { t.records[0].values.f1 = "a\u0007b"; });
  add("nonfinite record number", (t) => { t.records[0].values.f2 = Infinity; });
  add("NaN record number", (t) => { t.records[0].values.f2 = NaN; });
  const deadRelation = validState({
    fields: [...fields(), { id: "f5", name: "관계", type: "relation", relationTableId: "t1" }],
  });
  deadRelation.tables[0].records[0].values.f5 = ["ghost"];
  bad.push(["dead relation record", deadRelation]);
  for (const [label, raw] of bad) {
    const res = M.hydrateBaseState(raw);
    assert.equal(res.ok, false, label + " must be refused");
    assert.equal(typeof res.error, "string", label + " error");
  }
  assert.equal(M.hydrateBaseState({ version: 1, tables: [] }).ok, false);
  assert.equal(M.hydrateBaseState({ version: 1, tables: Array.from({ length: 33 }, (_, i) => ({ id: "t" + i, name: "x", fields: [{ id: "f", name: "A", type: "text" }], records: [] })) }).ok, false);

  const dirty = M.createInitialBaseState();
  dirty.nextTableSeq = -3; dirty.nextFieldSeq = NaN; dirty.nextRecordSeq = Infinity;
  const clean = M.serializeBaseState(dirty);
  assert.deepEqual([clean.nextTableSeq, clean.nextFieldSeq, clean.nextRecordSeq], [2, 1, 1]);
  assert.equal(JSON.stringify(clean).includes("null"), false);
  assert.equal(M.addRecord(M.createInitialBaseState(), "tbl-1", { "fld-1": "탭\t줄\n허용" }).ok, true, "tab and newline text stay allowed");
  assert.equal(M.addRecord(M.createInitialBaseState(), "tbl-1", { "fld-1": "널\u0000금지" }).ok, false);
});

test("BASE exports follow the active query view and leave the model untouched", () => {
  const M = loadModel();
  const st = validState({
    filters: [{ fieldId: "f2", op: "gte", value: "5" }],
    sorts: [{ fieldId: "f2", dir: "desc" }],
  });
  st.tables[0].records[0].values.f1 = "=1+1";
  st.tables.push({ id: "t2", name: "표", fields: [{ id: "g1", name: "제목", type: "text" }], records: [{ id: "s1", values: { g1: "둘째" } }], filters: [], filterConjunction: "and", sorts: [], groupByFieldId: "", collapsedGroups: [] });
  const before = JSON.stringify(M.serializeBaseState(st));
  const sheets = M.toSheetsPayload(st);
  assert.equal(sheets.length, 2);
  assert.deepEqual(sheets.map((s) => s.name), ["표", "표_2"]);
  const one = M.toSheetsPayload(st, { tableId: "t1", single: true });
  assert.equal(one.length, 1);
  assert.equal(one[0].name, "표");
  const refs = new Map(one[0].cells.map((c) => [c.ref, c]));
  assert.equal(refs.has("A4"), false, "filtered-out record r4 is not exported");
  assert.equal(refs.get("A2").raw, "gamma");
  assert.equal(refs.get("B2").raw, "20");
  assert.equal(refs.get("A3").raw, "=1+1");
  assert.equal(refs.get("B3").raw, "5");
  const csv = M.toDelimitedText(st, "t1", ",");
  assert.ok(csv.startsWith("\uFEFF이름,수량,확인,날짜\r\n"));
  const lines = csv.slice(1).split("\r\n");
  assert.equal(lines.length, 3, "header plus the two filtered records");
  assert.ok(lines[1].startsWith("gamma,20,FALSE,"));
  assert.ok(lines[2].startsWith("'=1+1,5,TRUE,2026-11-02"));
  assert.equal(M.toDelimitedText({ tables: [] }, "missing", ","), "");
  assert.deepEqual(M.toSheetsPayload({ tables: [] }), []);
  assert.equal(JSON.stringify(M.serializeBaseState(st)), before, "exports do not mutate the state");
});

function studioState() {
  return {
    version: 1, activeTableId: "t1",
    tables: [
      {
        id: "t1", name: "표1", fields: [{ id: "f1", name: "이름", type: "text" }, { id: "f2", name: "수량", type: "number" }, { id: "f3", name: "상태", type: "select", options: ["대기", "완료"] }],
        records: [{ id: "r1", values: { f1: "가", f2: 1, f3: "대기" } }, { id: "r2", values: { f1: "나", f2: 20, f3: "완료" } }],
        filters: [{ fieldId: "f1", op: "contains", value: "A" }], filterConjunction: "and", sorts: [], groupByFieldId: "", collapsedGroups: [],
      },
      {
        id: "t2", name: "표2", fields: [{ id: "g1", name: "제목", type: "text" }], records: [{ id: "s1", values: { g1: "둘째" } }],
        filters: [{ fieldId: "g1", op: "eq", value: "B" }], filterConjunction: "or", sorts: [], groupByFieldId: "", collapsedGroups: [],
      },
    ],
  };
}

async function openBase(win = "w-base-contract") {
  const { document, host, userClick } = await createWorkspaceHarness({ search: `?module=BASE&win=${win}` });
  const studio = host.__CONSORSOFFICE_BASE_BOARD_HOST__.getBaseStudio();
  const res = studio.setState(studioState());
  assert.equal(res.ok, true, res.error);
  await flushAsyncTurns(4);
  return { document, host, studio, userClick };
}

test("BASE studio query setters fail closed, cap conditions, and clear transient UI on table, document and module switches", async () => {
  const { document, host, studio, userClick } = await openBase();
  assert.equal(studio.setFilters([{ fieldId: "f2", op: "gte", value: "10" }], "and").ok, true);
  assert.equal(studio.setSorts([{ fieldId: "f1", dir: "desc" }]).ok, true);
  assert.equal(studio.setGroupBy("f3").ok, true);
  assert.equal(studio.liveQuery().filteredCount, 1);
  const snap = JSON.stringify(studio.getState());
  const rejects = [
    () => studio.setFilters(null),
    () => studio.setFilters("bad"),
    () => studio.setFilters(Array.from({ length: 65 }, () => ({ fieldId: "f2", op: "eq", value: "1" }))),
    () => studio.setFilters([null]),
    () => studio.setFilters([{ fieldId: "missing", op: "eq", value: "1" }]),
    () => studio.setFilters([{ fieldId: "f2", op: "between", value: "1" }]),
    () => studio.setFilters([{ fieldId: "f2", op: "eq", value: 5 }]),
    () => studio.setFilters([{ fieldId: "f2", op: "eq", value: "a\u0000b" }]),
    () => studio.setFilters([{ fieldId: "f2", op: "eq", value: "x".repeat(8193) }]),
    () => studio.setFilters([{ fieldId: "f2", op: "eq", value: "1" }], "xor"),
    () => studio.setSorts(null),
    () => studio.setSorts(Array.from({ length: 17 }, () => ({ fieldId: "f1", dir: "asc" }))),
    () => studio.setSorts([{ fieldId: "missing", dir: "asc" }]),
    () => studio.setSorts([{ fieldId: "f1", dir: "up" }]),
    () => studio.setSorts([{ fieldId: "f1" }]),
    () => studio.setGroupBy("missing"),
    () => studio.setGroupBy({ id: "f1" }),
  ];
  for (const call of rejects) {
    const res = call();
    assert.equal(res.ok, false);
    assert.equal(typeof res.error, "string");
  }
  assert.equal(JSON.stringify(studio.getState()), snap, "refused query changes leave the state untouched");

  // Filter panel draft caps at 64 and sort panel draft caps at 16.
  studio.setFilters([], "and");
  studio.setSorts([]);
  await flushAsyncTurns(2);
  userClick(document.getElementById("btn-base-filter"));
  await flushAsyncTurns(2);
  for (let i = 0; i < 65; i += 1) document.getElementById("btn-base-filter-add").click();
  assert.equal(document.querySelectorAll("#base-filter-panel .base-query-row").length, 64);
  document.getElementById("btn-base-filter-apply").click();
  await flushAsyncTurns(2);
  assert.equal(studio.getState().tables[0].filters.length, 64);
  studio.setFilters([], "and");
  studio.setSorts([]);
  await flushAsyncTurns(2);
  userClick(document.getElementById("btn-base-sort"));
  await flushAsyncTurns(2);
  for (let i = 0; i < 17; i += 1) document.getElementById("btn-base-sort-add").click();
  assert.equal(document.querySelectorAll("#base-sort-panel .base-query-row").length, 16);
  document.getElementById("btn-base-sort-apply").click();
  await flushAsyncTurns(2);
  assert.equal(studio.getState().tables[0].sorts.length, 16);
  document.getElementById("btn-base-query-close").click();
  await flushAsyncTurns(2);
  studio.setSorts([]);
  studio.setFilters([{ fieldId: "f1", op: "contains", value: "A" }], "and");
  await flushAsyncTurns(2);

  // Opening the panel, adding an unapplied draft and loading another document clears the panel and draft.
  userClick(document.getElementById("btn-base-filter"));
  await flushAsyncTurns(2);
  assert.equal(document.querySelectorAll("#base-filter-panel .base-query-row").length, 1);
  document.getElementById("btn-base-filter-add").click();
  assert.equal(document.querySelectorAll("#base-filter-panel .base-query-row").length, 2);
  const next = studioState();
  next.tables[0].filters = [{ fieldId: "f1", op: "eq", value: "B" }];
  assert.equal(studio.setState(next).ok, true);
  await flushAsyncTurns(3);
  assert.equal(document.getElementById("base-query-bar").hidden, true);
  assert.equal(document.getElementById("base-filter-panel"), null);
  userClick(document.getElementById("btn-base-filter"));
  await flushAsyncTurns(2);
  assert.equal(document.querySelectorAll("#base-filter-panel .base-query-row").length, 1);
  assert.equal(document.querySelector("#base-filter-panel .base-query-val").value, "B", "the new document's filter is shown, not the old draft");

  // Switching tables closes the panel and reloads the new table's filters.
  document.getElementById("btn-base-query-close").click();
  await flushAsyncTurns(2);
  userClick(document.querySelector('.base-table-tab[data-table-id="t2"]'));
  await flushAsyncTurns(3);
  userClick(document.getElementById("btn-base-filter"));
  await flushAsyncTurns(2);
  const t2Filter = document.querySelector("#base-filter-panel .base-query-val");
  assert.equal(document.querySelectorAll("#base-filter-panel .base-query-row").length, 1);
  assert.equal(t2Filter.value, "B");
  document.getElementById("btn-base-filter-add").click();
  document.getElementById("btn-base-query-close").click();
  await flushAsyncTurns(2);
  userClick(document.querySelector('.base-table-tab[data-table-id="t1"]'));
  await flushAsyncTurns(3);

  // Leaving the module closes the query panel and field dialog; returning keeps them closed.
  userClick(document.getElementById("btn-base-filter"));
  await flushAsyncTurns(2);
  assert.ok(document.getElementById("base-filter-panel"));
  document.getElementById("btn-base-add-field").click();
  assert.equal(document.getElementById("base-field-dialog").open, true);
  switchModule(document, "DOC");
  await flushAsyncTurns(6);
  assert.equal(document.getElementById("base-query-bar").hidden, true);
  assert.equal(document.getElementById("base-filter-panel"), null);
  assert.equal(document.getElementById("base-field-dialog").open, false);
  switchModule(document, "BASE");
  await flushAsyncTurns(6);
  assert.equal(document.getElementById("base-query-bar").hidden, true);

  // Blank reset clears any open draft as well.
  userClick(document.getElementById("btn-base-filter"));
  await flushAsyncTurns(2);
  document.getElementById("btn-base-filter-add").click();
  studio.resetBlank();
  await flushAsyncTurns(3);
  assert.equal(document.getElementById("base-query-bar").hidden, true);
  userClick(document.getElementById("btn-base-filter"));
  await flushAsyncTurns(2);
  assert.equal(document.querySelectorAll("#base-filter-panel .base-query-row").length, 0);

  // Replacing a table through import resets the old filter conjunction and query configuration.
  const orState = studioState();
  orState.tables[0].filterConjunction = "or";
  assert.equal(studio.setState(orState).ok, true);
  await flushAsyncTurns(3);
  const importer = host.__CONSORSOFFICE_BASE_IMPORT__;
  assert.ok(importer, "base import module is loaded");
  const imported = studio.runStateMutation((st) => importer.applyImportToState(st, { ok: true, fields: [{ name: "제목", type: "text" }], rows: [["가"], ["나"]] }, { mode: "replace" }));
  assert.equal(imported.ok, true, imported.error);
  const replaced = studio.getState().tables[0];
  assert.equal(replaced.filterConjunction, "and");
  assert.deepEqual(replaced.filters, []);
  assert.deepEqual(replaced.sorts, []);
});
