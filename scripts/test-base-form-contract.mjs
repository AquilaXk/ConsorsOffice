import assert from "node:assert/strict";
import test from "node:test";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule } from "./test-support/modules.mjs";

// BASE field/form definition, record submit validation, saved JSON and switch state contract:
// damaged definitions and records fail closed whole, field changes keep existing records valid,
// and transient field/view state never survives a table, view, document or module switch.

const MODEL = new URL("../crates/consorsoffice-app/ui/base-model.js", import.meta.url);

function loadModel() {
  const env = {};
  loadUiModule(MODEL, env);
  return env.__CONSORSOFFICE_BASE_MODEL__;
}

const fields = () => [
  { id: "f1", name: "이름", type: "text", validation: { required: true, maxLength: 20 } },
  { id: "f2", name: "수량", type: "number", validation: { min: 0, max: 100 } },
  { id: "f3", name: "선택", type: "select", options: ["A", "B"] },
  { id: "f4", name: "태그", type: "multiSelect", options: ["x", "y"] },
  { id: "f5", name: "확인", type: "checkbox" },
  { id: "f6", name: "날짜", type: "date" },
  { id: "f7", name: "주소", type: "url" },
  { id: "f8", name: "관계", type: "relation", relationTableId: "tc" },
  { id: "f9", name: "합계", type: "formula", formula: "{수량} * 2" },
];

const validState = (extra = {}) => ({
  version: 1, activeTableId: "t1", nextTableSeq: 2, nextFieldSeq: 10, nextRecordSeq: 2,
  tables: [
    {
      id: "t1", name: "표", view: "grid", fields: fields(),
      records: [{ id: "r1", values: { f1: "가", f2: 5, f3: "A", f4: ["x"], f5: true, f6: "2026-11-02", f7: "https://example.com/a", f8: ["c1"] } }],
      filters: [], filterConjunction: "and", sorts: [], groupByFieldId: "", collapsedGroups: [], ...extra,
    },
    { id: "tc", name: "고객", view: "grid", fields: [{ id: "c1", name: "이름", type: "text" }], records: [{ id: "c1", values: { c1: "가" } }], filters: [], filterConjunction: "and", sorts: [], groupByFieldId: "", collapsedGroups: [] },
  ],
});

test("BASE hydration refuses damaged field definitions and wrong typed record values whole", () => {
  const M = loadModel();
  const ok = M.hydrateBaseState(validState());
  assert.equal(ok.ok, true, ok.error);
  const round = M.hydrateBaseState(JSON.stringify(M.serializeBaseState(ok.state)));
  assert.equal(round.ok, true, round.error);
  assert.deepEqual(round.state.tables[0].fields[0].validation, { required: true, maxLength: 20 });
  assert.deepEqual(round.state.tables[0].fields[1].validation, { min: 0, max: 100 });

  const bad = [];
  const add = (label, mutate) => { const raw = validState(); mutate(raw.tables[0], raw); bad.push([label, raw]); };
  add("validation array", (t) => { t.fields[0].validation = []; });
  add("validation string", (t) => { t.fields[0].validation = "required"; });
  add("required string", (t) => { t.fields[0].validation.required = "true"; });
  add("min string", (t) => { t.fields[1].validation.min = "0"; });
  add("min boolean", (t) => { t.fields[1].validation.min = true; });
  add("min NaN", (t) => { t.fields[1].validation.min = NaN; });
  add("max Infinity", (t) => { t.fields[1].validation.max = Infinity; });
  add("min above max", (t) => { t.fields[1].validation.min = 10; t.fields[1].validation.max = 1; });
  add("maxLength zero", (t) => { t.fields[0].validation.maxLength = 0; });
  add("maxLength fractional", (t) => { t.fields[0].validation.maxLength = 1.5; });
  add("maxLength string", (t) => { t.fields[0].validation.maxLength = "5"; });
  add("maxLength above cap", (t) => { t.fields[0].validation.maxLength = 8193; });
  add("field id number", (t) => { t.fields[0].id = 1; });
  add("field id control", (t) => { t.fields[0].id = "f\u0001"; });
  add("field id long", (t) => { t.fields[0].id = "f".repeat(129); });
  add("field name number", (t) => { t.fields[0].name = 5; });
  add("field name blank", (t) => { t.fields[0].name = "   "; });
  add("field name control", (t) => { t.fields[0].name = "이름\u0000"; });
  add("field name long", (t) => { t.fields[0].name = "가".repeat(129); });
  add("options string", (t) => { t.fields[2].options = "A,B"; });
  add("options numeric item", (t) => { t.fields[2].options = [1]; });
  add("options control", (t) => { t.fields[2].options = ["A\u0001"]; });
  add("options too long item", (t) => { t.fields[2].options = ["a".repeat(257)]; });
  add("options too many", (t) => { t.fields[2].options = Array.from({ length: 257 }, (_, i) => `o${i}`); });
  add("relation target number", (t) => { t.fields[7].relationTableId = 5; });
  add("formula number", (t) => { t.fields[8].formula = 5; });
  add("table id number", (t) => { t.id = 5; });
  add("table id control", (t) => { t.id = "t\u0001"; });
  add("table name number", (t) => { t.name = 5; });
  add("table name control", (t) => { t.name = "표\u0000"; });
  add("duplicate field ids", (t) => { t.fields[1].id = "f1"; });
  add("duplicate record ids", (t) => { t.records.push({ id: "r1", values: {} }); });
  add("missing field id", (t) => { t.records[0].values.ghost = "x"; });
  add("record not object", (t) => { t.records = [7]; });
  add("record values array", (t) => { t.records[0].values = []; });
  add("record id control", (t) => { t.records[0].id = "r\u0001"; });
  add("text value number", (t) => { t.records[0].values.f1 = 5; });
  add("number value string", (t) => { t.records[0].values.f2 = "5"; });
  add("select value number", (t) => { t.records[0].values.f3 = 1; });
  add("multiSelect value string", (t) => { t.records[0].values.f4 = "x"; });
  add("checkbox value string", (t) => { t.records[0].values.f5 = "true"; });
  add("date value number", (t) => { t.records[0].values.f6 = 20261102; });
  add("url value array", (t) => { t.records[0].values.f7 = ["https://example.com/a"]; });
  add("relation value number item", (t) => { t.records[0].values.f8 = [1]; });
  add("text value NUL", (t) => { t.records[0].values.f1 = "a\u0000b"; });
  add("number value Infinity", (t) => { t.records[0].values.f2 = Infinity; });
  add("dead relation record", (t) => { t.records[0].values.f8 = ["ghost"]; });
  add("dead relation table", (t) => { t.fields[7].relationTableId = "missing"; });
  add("duplicate table ids", (_t, raw) => { raw.tables[1].id = "t1"; });

  for (const [label, raw] of bad) {
    const res = M.hydrateBaseState(raw);
    assert.equal(res.ok, false, label + " must be refused");
    assert.equal(typeof res.error, "string", label + " error");
  }
  assert.equal(M.hydrateBaseState({ ...validState(), version: 2 }).ok, false);
  assert.equal(M.hydrateBaseState({ ...validState(), nextRecordSeq: -1 }).ok, false);
  assert.equal(M.hydrateBaseState({ ...validState(), nextFieldSeq: "10" }).ok, false);
  const wrongActive = validState(); wrongActive.activeTableId = "missing";
  assert.equal(M.hydrateBaseState(wrongActive).ok, false);
});

test("BASE field and table mutations reject damaged definitions without changing state", () => {
  const M = loadModel();
  const state = M.createInitialBaseState();
  const snap = JSON.stringify(state);
  const deep = "(".repeat(40) + "1" + ")".repeat(40);
  const refusedTables = [
    null, { fields: "bad" }, { name: "x", view: "form" }, { name: "x", calendarMonth: "2026-13" },
    { fields: [{ name: "a", type: "script" }] },
    { fields: [{ name: "a", type: "relation", relationTableId: "missing" }] },
    { fields: [{ name: "a", type: "formula", formula: deep }] },
    { fields: [{ name: "a", type: "formula", formula: "x".repeat(4097) }] },
    { fields: [{ name: "a", type: "select", options: [1] }] },
    { fields: [{ name: "a", type: "select", options: Array.from({ length: 257 }, (_, i) => `o${i}`) }] },
    { fields: [{ name: "a", type: "number", validation: { min: 5, max: 1 } }] },
    { fields: [{ name: "a", type: "text", validation: { required: "yes" } }] },
    { fields: [{ name: "a\u0001", type: "text" }] },
    { fields: [{ name: "a".repeat(129), type: "text" }] },
    { fields: [{ id: "fld-5", name: "a", type: "text" }, { id: "fld-5", name: "b", type: "text" }] },
    { id: "tbl-1", name: "dup" },
    { id: "tbl-2", name: "x", kanbanFieldId: "missing" },
  ];
  for (const spec of refusedTables) {
    const res = M.addTable(state, spec);
    assert.equal(res.ok, false, JSON.stringify(spec));
    assert.equal(JSON.stringify(state), snap, "refused addTable leaves state untouched");
  }
  const refusedFields = [
    null, {}, { name: "", type: "text" }, { name: 5, type: "text" }, { name: "a\u0001", type: "text" },
    { name: "a".repeat(129), type: "text" }, { name: "a", type: "script" }, { id: "fld-1", name: "dup", type: "text" },
    { name: "a", type: "number", validation: { min: "x" } }, { name: "a", type: "number", validation: { maxLength: 0 } },
    { name: "a", type: "select", options: ["a\u0001"] }, { name: "a", type: "relation", relationTableId: "missing" },
    { name: "a", type: "formula", formula: deep },
  ];
  for (const spec of refusedFields) {
    const res = M.addField(state, "tbl-1", spec);
    assert.equal(res.ok, false, JSON.stringify(spec));
    assert.equal(JSON.stringify(state), snap, "refused addField leaves state untouched");
  }
  const refusedPatches = [
    null, { type: "script" }, { name: "" }, { name: "a\u0001" }, { validation: { required: "yes" } },
    { validation: { min: 5, max: 1 } }, { type: "select", options: 5 },
  ];
  for (const patch of refusedPatches) {
    const res = M.updateField(state, "tbl-1", "fld-1", patch);
    assert.equal(res.ok, false, JSON.stringify(patch));
    assert.equal(JSON.stringify(state), snap, "refused updateField leaves state untouched");
  }

  const addedField = M.addField(state, "tbl-1", { id: "fld-6", name: "사용자", type: "text" });
  assert.equal(addedField.ok, true, addedField.error);
  assert.equal(addedField.field.id, "fld-6");
  assert.equal(M.addField(state, "tbl-1", { id: "fld-6", name: "중복", type: "text" }).ok, false);
  assert.equal(M.addField(state, "tbl-1", { name: "다음", type: "text" }).field.id, "fld-7");

  const addedTable = M.addTable(state, { id: "tbl-9", name: "새 표", fields: [{ id: "fld-10", name: "이름", type: "text" }, { id: "fld-11", name: "연결", type: "relation", relationTableId: "tbl-9" }] });
  assert.equal(addedTable.ok, true, addedTable.error);
  assert.equal(M.addTable(state, { id: "tbl-9", name: "중복" }).ok, false);
  assert.equal(state.nextTableSeq, 10);
  assert.equal(state.nextFieldSeq, 12);
  assert.equal(M.hydrateBaseState(state).ok, true, "accepted definitions stay loadable");
});

test("BASE record submission and field changes fail closed on unknown fields, wrong types and stale values", () => {
  const M = loadModel();
  const state = M.createInitialBaseState();
  M.addRecord(state, "tbl-1", { "fld-1": "42", "fld-2": "대기", "fld-4": 5 });
  const beforeRecord = JSON.stringify(state);
  for (const raw of [null, [], "bad", { ghost: "x" }, { "fld-1": 5 }, { "fld-1": "a\u0000b" }, { "fld-4": [5] }]) {
    assert.equal(M.addRecord(state, "tbl-1", raw).ok, false, JSON.stringify(raw));
    assert.equal(JSON.stringify(state), beforeRecord);
  }
  assert.equal(M.updateCells(state, "tbl-1", "bad").ok, false);
  assert.equal(M.updateCells(state, "tbl-1", [null]).ok, false);
  assert.equal(JSON.stringify(state), beforeRecord);
  const mixed = M.updateCells(state, "tbl-1", [null, { recordId: "rec-1", fieldId: "fld-1", value: "42" }]);
  assert.equal(mixed.ok, true);
  assert.equal(mixed.applied, 1);
  assert.equal(mixed.failed, 1);
  assert.equal(M.updateCell(state, "tbl-1", "rec-1", "fld-1", { x: 1 }).ok, false);

  const seqState = M.hydrateBaseState(validState()).state;
  const before = JSON.stringify(seqState);
  assert.equal(M.updateField(seqState, "t1", "f1", { type: "number" }).ok, false, "nonnumeric text cannot become a number");
  assert.equal(JSON.stringify(seqState), before);
  assert.equal(M.updateField(seqState, "t1", "f1", { validation: { maxLength: 0 } }).ok, false);
  assert.equal(M.updateField(seqState, "t1", "f2", { validation: { min: 10 } }).ok, false, "existing 5 is below min");
  assert.equal(M.updateField(seqState, "t1", "f8", { relationTableId: "t1" }).ok, false, "existing relation id would be dead");
  assert.equal(JSON.stringify(seqState), before);
  assert.equal(M.updateField(seqState, "t1", "f3", { options: ["B"] }).ok, true, "an option in use stays in the record but is no longer offered");
  assert.equal(M.updateField(seqState, "t1", "f1", { type: "select", options: ["B"] }).ok, false, "changing text to select keeps existing values valid or fails");

  const numericText = M.hydrateBaseState({ tables: [{ id: "t", name: "t", fields: [{ id: "f", name: "a", type: "text" }], records: [{ id: "r", values: { f: "42" } }] }] }).state;
  const converted = M.updateField(numericText, "t", "f", { type: "number" });
  assert.equal(converted.ok, true, converted.error);
  assert.equal(numericText.tables[0].records[0].values.f, 42);
  assert.equal(M.hydrateBaseState(numericText).ok, true);

  const formulaState = M.hydrateBaseState({ tables: [{ id: "t", name: "t", fields: [{ id: "f", name: "a", type: "text" }, { id: "g", name: "b", type: "text" }], records: [{ id: "r", values: { f: "x", g: "y" } }] }] }).state;
  const toFormula = M.updateField(formulaState, "t", "f", { type: "formula", formula: "{g} & \"!\"" });
  assert.equal(toFormula.ok, true, toFormula.error);
  assert.equal(Object.hasOwn(formulaState.tables[0].records[0].values, "f"), false);
  assert.equal(M.hydrateBaseState(formulaState).ok, true);
});

async function openBase() {
  const { document, host } = await createWorkspaceHarness({ search: "?module=BASE&win=w-base-form-contract" });
  const studio = host.__CONSORSOFFICE_BASE_BOARD_HOST__.getBaseStudio();
  const state = {
    version: 1, activeTableId: "t1", nextTableSeq: 3, nextFieldSeq: 5, nextRecordSeq: 3,
    tables: [
      {
        id: "t1", name: "표1", view: "grid",
        fields: [
          { id: "f1", name: "이름", type: "text" },
          { id: "f2", name: "점수", type: "number", validation: { min: 0, max: 10 } },
          { id: "f3", name: "상태", type: "select", options: ["대기", "완료"] },
        ],
        records: [{ id: "r1", values: { f1: "가", f2: 5, f3: "대기" } }, { id: "r2", values: { f1: "나", f2: 2, f3: "대기" } }],
        filters: [], filterConjunction: "and", sorts: [], groupByFieldId: "", collapsedGroups: [],
      },
      { id: "t2", name: "표2", view: "grid", fields: [{ id: "g1", name: "제목", type: "text" }], records: [], filters: [], filterConjunction: "and", sorts: [], groupByFieldId: "", collapsedGroups: [] },
    ],
  };
  const res = studio.setState(state);
  assert.equal(res.ok, true, res.error);
  await flushAsyncTurns(3);
  return { document, host, studio };
}

test("BASE field dialog submit fails closed, keeps state, and clears across table, view, document and module switches", async () => {
  const { document, host, studio } = await openBase();
  const root = document.getElementById("pane-base");
  const before = JSON.stringify(studio.getState());

  document.getElementById("btn-base-add-field").click();
  const dlg = document.getElementById("base-field-dialog");
  assert.equal(dlg.open, true);
  document.getElementById("base-field-name").value = "범위";
  document.getElementById("base-field-type").value = "number";
  document.getElementById("base-field-min").value = "10";
  document.getElementById("base-field-max").value = "1";
  document.getElementById("btn-base-field-ok").click();
  assert.equal(dlg.open, true, "invalid validation keeps the dialog open");
  assert.ok(document.getElementById("base-field-dialog-status").textContent.trim().length > 0);
  assert.equal(JSON.stringify(studio.getState()), before, "refused field leaves the model alone");

  document.getElementById("base-field-min").value = "1";
  document.getElementById("base-field-max").value = "10";
  document.getElementById("btn-base-field-ok").click();
  assert.equal(dlg.open, false);
  const added = studio.getState().tables[0].fields.at(-1);
  assert.equal(added.name, "범위");
  assert.deepEqual(added.validation, { min: 1, max: 10 });

  const editBtn = root.querySelector('th[data-field-id="f1"] .base-field-edit-btn');
  editBtn.click();
  assert.equal(document.getElementById("base-field-dialog-title").textContent, "필드 편집");
  document.getElementById("base-field-type").value = "number";
  const beforeEdit = JSON.stringify(studio.getState());
  document.getElementById("btn-base-field-ok").click();
  assert.equal(dlg.open, true, "an edit that would invalidate existing text records is refused");
  assert.ok(document.getElementById("base-field-dialog-status").textContent.includes("변경할 수 없습니다"));
  assert.equal(JSON.stringify(studio.getState()), beforeEdit);
  document.getElementById("btn-base-field-cancel").click();
  assert.equal(dlg.open, false);

  // Invalid grid cell marker is transient and does not survive a view switch.
  const scoreInput = root.querySelector('.base-grid-row[data-record-id="r1"] td[data-field-id="f2"] input');
  scoreInput.value = "99";
  scoreInput.dispatchEvent({ type: "change", target: scoreInput });
  assert.equal(scoreInput.dataset.invalid, "true");
  assert.equal(studio.getState().tables[0].records[0].values.f2, 5);
  root.querySelector('[data-base-view="kanban"]').click();
  await flushAsyncTurns(2);
  root.querySelector('[data-base-view="grid"]').click();
  await flushAsyncTurns(2);
  assert.equal(root.querySelector('td[data-field-id="f2"][data-invalid="true"]'), null);
  assert.equal(root.querySelector('td[data-field-id="f2"] input')?.dataset.invalid, undefined);

  // A cancelled drag leaves no dragged record for the next drop.
  root.querySelector('[data-base-view="kanban"]').click();
  await flushAsyncTurns(2);
  const card = root.querySelector('.base-kanban-card[data-record-id="r1"]');
  card.dispatchEvent({ type: "dragstart", target: card, dataTransfer: { setData: () => {}, getData: () => "" } });
  card.dispatchEvent({ type: "dragend", target: card });
  const target = root.querySelector('.base-kanban-col[data-kanban-value="완료"]');
  target.dispatchEvent({ type: "drop", target, dataTransfer: { getData: () => "" } });
  assert.equal(studio.getState().tables[0].records[0].values.f3, "대기");
  root.querySelector('[data-base-view="grid"]').click();
  await flushAsyncTurns(2);

  // Table switch closes the field dialog.
  document.getElementById("btn-base-add-field").click();
  assert.equal(dlg.open, true);
  document.querySelector('.base-table-tab[data-table-id="t2"]').click();
  await flushAsyncTurns(2);
  assert.equal(dlg.open, false);
  assert.equal(studio.getState().activeTableId, "t2");

  // Document replacement clears the dialog and refuses damaged state without changing the document.
  document.getElementById("btn-base-add-field").click();
  assert.equal(dlg.open, true);
  const current = studio.getState();
  const damaged = structuredClone(current);
  damaged.tables[0].fields[0].validation = { required: "yes" };
  assert.equal(studio.setState(damaged).ok, false);
  assert.equal(studio.getState().activeTableId, "t2", "refused document leaves the open document alone");
  assert.equal(studio.setState(current).ok, true);
  await flushAsyncTurns(2);
  assert.equal(dlg.open, false);

  // Leaving the module closes the field dialog and returning keeps it closed.
  document.getElementById("btn-base-add-field").click();
  assert.equal(dlg.open, true);
  switchModule(document, "DOC");
  await flushAsyncTurns(5);
  assert.equal(dlg.open, false);
  switchModule(document, "BASE");
  await flushAsyncTurns(5);
  assert.equal(dlg.open, false);
  assert.equal(root.querySelectorAll(".base-grid-row").length, 0);
  assert.ok(host.__CONSORSOFFICE_BASE_MODEL__);
});
