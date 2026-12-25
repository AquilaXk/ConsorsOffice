import assert from "node:assert/strict";
import test from "node:test";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule } from "./test-support/modules.mjs";

const UI = "../crates/consorsoffice-app/ui/";

async function openBase(extra = {}) {
  const { document, host } = await createWorkspaceHarness();
  loadUiModule(new URL(UI + "base-model.js", import.meta.url), host);
  loadUiModule(new URL(UI + "base-studio.js", import.meta.url), host);
  const root = document.createElement("section");
  root.id = "pane-base";
  root.className = "editor-pane base-pane";
  document.querySelector(".canvas-stage").appendChild(root);
  root.hidden = false;
  const log = { undo: 0, feedback: [] };
  const studio = host.__CONSORSOFFICE_CREATE_BASE_STUDIO__({
    document, rootEl: root, invokeIpc: () => null, deliverExport: () => ({ ok: true }),
    setFeedback: (msg) => log.feedback.push(msg), recordUndo: () => { log.undo += 1; }, noteActivity: () => {},
    ...extra,
  });
  studio.bind();
  return { document, host, root, studio, log, M: host.__CONSORSOFFICE_BASE_MODEL__ };
}

function baseModel() {
  const env = {};
  loadUiModule(new URL(UI + "base-model.js", import.meta.url), env);
  return env.__CONSORSOFFICE_BASE_MODEL__;
}

test("BASE board cards: column create, label/assignee/due badges, list move and delete keep relations valid", async () => {
  const { root, studio, log, M } = await openBase();
  studio.addField({ name: "담당", type: "text" });
  studio.addField({ name: "기한", type: "date" });
  studio.addField({ name: "라벨", type: "multiSelect", options: ["긴급", "검토"] });
  studio.addField({ name: "확인", type: "checkbox" });
  const fields = studio.getState().tables[0].fields;
  const id = (name) => fields.find((f) => f.name === name).id;
  studio.addRecord({ "fld-1": "기획안", "fld-2": "대기", [id("담당")]: "김", [id("기한")]: "2026-12-31", [id("라벨")]: ["긴급", "검토"], [id("확인")]: false });
  root.querySelector('[data-base-view="kanban"]').click();
  const card = () => root.querySelector(".base-kanban-card");
  assert.equal(card().querySelector(".base-kanban-card-title").textContent, "기획안");
  const badges = Array.from(card().querySelectorAll(".base-kanban-badge"), (b) => b.textContent);
  assert.ok(badges.includes("담당: 김"));
  assert.ok(badges.includes("기한: 2026-12-31"));
  assert.ok(badges.includes("라벨: 긴급, 검토"));
  assert.equal(badges.some((b) => b.startsWith("제목:") || b.startsWith("상태:") || b === "확인"), false, "title, board field and unchecked checkbox are not badges");

  // Creating from a column sets the board field to that column's value.
  root.querySelector('.base-kanban-col[data-kanban-value="완료"] .base-kanban-add-btn').click();
  const created = studio.getState().tables[0].records.find((r) => r.values["fld-2"] === "완료");
  assert.ok(created);
  assert.equal(root.querySelector(`.base-kanban-card[data-record-id="${created.id}"]`).closest(".base-kanban-col").dataset.kanbanValue, "완료");

  // Moving through the card's list control changes the record and redraws the column.
  const moveSel = root.querySelector(`.base-kanban-card[data-record-id="${created.id}"] select.base-kanban-move-select`);
  moveSel.value = "진행 중";
  moveSel.dispatchEvent({ type: "change", target: moveSel });
  assert.equal(studio.getState().tables[0].records.find((r) => r.id === created.id).values["fld-2"], "진행 중");
  assert.equal(root.querySelector(`.base-kanban-card[data-record-id="${created.id}"]`).closest(".base-kanban-col").dataset.kanbanValue, "진행 중");

  // A record referenced by another table's relation can be deleted; the reference is cleared, not left dangling.
  const linked = M.createInitialBaseState();
  linked.tables.push({ id: "tc", name: "고객", fields: [{ id: "c1", name: "이름", type: "text" }], records: [{ id: "c0", values: { c1: "한빛" } }, { id: "c1", values: { c1: "푸른" } }] });
  linked.tables[0].fields.push({ id: "rel", name: "고객", type: "relation", relationTableId: "tc" });
  linked.tables[0].records.push({ id: "r0", values: { "fld-1": "주문", rel: ["c0"], "fld-2": "대기" } });
  assert.equal(M.hydrateBaseState(linked).ok, true);
  assert.equal(studio.setState(linked).ok, true);
  root.querySelector('[data-table-id="tc"]').click();
  const before = log.undo;
  root.querySelector('.base-grid-row[data-record-id="c0"] .base-row-delete-btn').click();
  assert.ok(log.undo > before);
  const after = studio.getState();
  assert.deepEqual(after.tables[0].records[0].values.rel, [], "the deleted record id is removed from the relation");
  assert.equal(M.hydrateBaseState(JSON.stringify(after)).ok, true, "saved state stays readable");
  root.querySelector('[data-table-id="tbl-1"]').click();
  assert.equal(studio.liveQuery().rows[0].displays.rel, "", "the query cache reflects the cleared relation");
  const csv = M.toDelimitedText(after, "tbl-1", ",");
  assert.ok(csv.includes("주문,대기,,,") || csv.includes("주문,대기"));
});

test("BASE state validation fails closed on damaged board fields, refs, numbers, control chars and limits", () => {
  const M = baseModel();
  const good = () => ({
    version: 1, activeTableId: "t1", nextTableSeq: 2, nextFieldSeq: 3, nextRecordSeq: 2,
    tables: [{
      id: "t1", name: "보드", view: "kanban", kanbanFieldId: "f2", calendarFieldId: "f3", calendarMonth: "2026-12",
      filters: [], filterConjunction: "and", sorts: [], groupByFieldId: "", collapsedGroups: [],
      fields: [{ id: "f1", name: "제목", type: "text" }, { id: "f2", name: "상태", type: "select", options: ["대기", "완료"] }, { id: "f3", name: "기한", type: "date" }],
      records: [{ id: "r1", values: { f1: "카드", f2: "대기", f3: "2026-12-31" } }],
    }],
  });
  assert.equal(M.hydrateBaseState(good()).ok, true, "valid board round trip");
  const bad = {
    "kanban field is not select": (s) => { s.tables[0].kanbanFieldId = "f1"; },
    "kanban field is dead": (s) => { s.tables[0].kanbanFieldId = "nope"; },
    "kanban field wrong type": (s) => { s.tables[0].kanbanFieldId = 2; },
    "calendar field is not date": (s) => { s.tables[0].calendarFieldId = "f1"; },
    "calendar field is dead": (s) => { s.tables[0].calendarFieldId = "nope"; },
    "calendar month is invalid": (s) => { s.tables[0].calendarMonth = "2026-13"; },
    "view mode is unknown": (s) => { s.tables[0].view = "cards"; },
    "version is unknown": (s) => { s.version = 2; },
    "counter is NaN": (s) => { s.nextRecordSeq = NaN; },
    "counter is negative": (s) => { s.nextFieldSeq = 0; },
    "active table is dead": (s) => { s.activeTableId = "missing"; },
    "field name has NUL": (s) => { s.tables[0].fields[0].name = "제\u0000목"; },
    "table name has control": (s) => { s.tables[0].name = "보\u0007드"; },
    "cell text has NUL": (s) => { s.tables[0].records[0].values.f1 = "카\u0000드"; },
    "number cell is NaN": (s) => { s.tables[0].fields.push({ id: "f4", name: "수", type: "number" }); s.tables[0].records[0].values.f4 = NaN; },
    "number cell is Infinity": (s) => { s.tables[0].fields.push({ id: "f4", name: "수", type: "number" }); s.tables[0].records[0].values.f4 = Infinity; },
    "record value key is dead": (s) => { s.tables[0].records[0].values.ghost = "x"; },
    "duplicate table ids": (s) => { s.tables.push({ ...s.tables[0], records: [] }); },
    "duplicate field ids": (s) => { s.tables[0].fields.push({ ...s.tables[0].fields[0] }); },
    "duplicate record ids": (s) => { s.tables[0].records.push({ ...s.tables[0].records[0], values: { ...s.tables[0].records[0].values } }); },
    "dead relation record": (s) => {
      s.tables[0].fields.push({ id: "f4", name: "관계", type: "relation", relationTableId: "t1" });
      s.tables[0].records[0].values.f4 = ["ghost"];
    },
    "dead relation table": (s) => { s.tables[0].fields.push({ id: "f4", name: "관계", type: "relation", relationTableId: "none" }); },
    "filter is not array": (s) => { s.tables[0].filters = {}; },
    "filter dead field": (s) => { s.tables[0].filters = [{ fieldId: "ghost", op: "contains", value: "x" }]; },
    "filter op unknown": (s) => { s.tables[0].filters = [{ fieldId: "f1", op: "script", value: "x" }]; },
    "too many filters": (s) => { s.tables[0].filters = Array.from({ length: 65 }, () => ({ fieldId: "f1", op: "contains", value: "x" })); },
    "sort direction unknown": (s) => { s.tables[0].sorts = [{ fieldId: "f1", dir: "up" }]; },
    "too many sorts": (s) => { s.tables[0].sorts = Array.from({ length: 17 }, () => ({ fieldId: "f1", dir: "asc" })); },
    "group field dead": (s) => { s.tables[0].groupByFieldId = "ghost"; },
    "collapsed group wrong type": (s) => { s.tables[0].collapsedGroups = [7]; },
    "option wrong type": (s) => { s.tables[0].fields[1].options = ["대기", 7]; },
    "too many options": (s) => { s.tables[0].fields[1].options = Array.from({ length: 257 }, (_, i) => "옵" + i); },
    "column width out of range": (s) => { s.tables[0].fields[0].width = 99999; },
    "row height out of range": (s) => { s.tables[0].rowHeight = 1; },
    "too many fields": (s) => { s.tables[0].fields = Array.from({ length: 65 }, (_, i) => ({ id: "f" + i, name: "이름" + i, type: "text" })); },
    "too many records": (s) => { s.tables[0].records = Array.from({ length: 10001 }, (_, i) => ({ id: "r" + i, values: {} })); },
    "too many tables": (s) => { s.tables = Array.from({ length: 33 }, (_, i) => ({ ...good().tables[0], id: "t" + i })); },
  };
  for (const [label, mutate] of Object.entries(bad)) {
    const s = good();
    mutate(s);
    assert.equal(M.hydrateBaseState(s).ok, false, label);
  }
  assert.equal(M.hydrateBaseState(good()).ok, true);
  const fresh = M.createInitialBaseState();
  assert.equal(M.addRecord(fresh, "tbl-1", { "fld-1": { bad: true } }).ok, false, "object text cell is refused");
  assert.equal(M.addRecord(fresh, "tbl-1", { "fld-1": ["a"] }).ok, false, "array text cell is refused");
  assert.equal(M.addRecord(fresh, "tbl-1", null).ok, false, "non-object record values are refused");
  assert.equal(M.addRecord(fresh, "tbl-1", { "fld-4": Infinity }).ok, false, "infinite number cell is refused");
});

test("BASE field type changes keep board and calendar refs alive and damaged edits leave state unchanged", async () => {
  const { studio } = await openBase();
  const M = studio.getState();
  assert.equal(M.tables[0].kanbanFieldId, "fld-2");
  assert.equal(M.tables[0].calendarFieldId, "fld-3");
  studio.addRecord({ "fld-1": "작업", "fld-2": "대기", "fld-3": "2026-11-20" });
  const refused = studio.updateField("fld-1", { name: "제목", type: "number" });
  assert.equal(refused.ok, false, "text records cannot turn into number field");
  assert.equal(studio.getState().tables[0].fields[0].type, "text");
  assert.equal(studio.getState().tables[0].records[0].values["fld-1"], "작업");
  assert.equal(studio.updateField("fld-2", { name: "상태", type: "text" }).ok, true);
  assert.equal(studio.getState().tables[0].kanbanFieldId, "", "lost select field clears the board ref");
  assert.equal(studio.updateField("fld-3", { name: "마감일", type: "text" }).ok, true);
  assert.equal(studio.getState().tables[0].calendarFieldId, "", "lost date field clears the calendar ref");
  assert.equal(studio.addField({ name: "라벨", type: "multiSelect", options: ["A", "B"] }).ok, true);
  const tagId = studio.getState().tables[0].fields.at(-1).id;
  assert.equal(studio.getState().tables[0].kanbanFieldId, tagId, "a multi-select field can drive the board");
  assert.equal(studio.deleteField("fld-2").ok, true);
  assert.equal(studio.deleteField(tagId).ok, true);
  assert.equal(studio.getState().tables[0].kanbanFieldId, "");
  assert.equal(studio.addTable({ name: "잘못", kanbanFieldId: "missing" }).ok, false);
  assert.equal(studio.addTable({ name: "잘못", calendarFieldId: "missing" }).ok, false);
  assert.equal(studio.addTable({ name: "보드", fields: [{ name: "상태", type: "select", options: ["A"] }, { name: "태그", type: "multiSelect", options: ["B"] }] }).ok, true);
  const added = studio.getState().tables.at(-1);
  assert.equal(added.kanbanFieldId, added.fields[0].id);
});

test("BASE board/list/view/table/module switches clear transient UI and view refs are not edited during render", async () => {
  const { document, host } = await createWorkspaceHarness({ search: "?module=BASE&win=w-board-ui" });
  await flushAsyncTurns(8);
  const studio = host.__CONSORSOFFICE_BASE_BOARD_HOST__.getBaseStudio();
  const root = document.getElementById("pane-base");
  studio.addRecord({ "fld-1": "작업", "fld-2": "대기" });
  const recId = studio.getState().tables[0].records[0].id;
  const dateInput = root.querySelector(`.base-grid-row[data-record-id="${recId}"] td[data-field-id="fld-3"] input`);
  dateInput.value = "2026-02-30";
  dateInput.dispatchEvent({ type: "change", target: dateInput });
  assert.equal(dateInput.dataset.invalid, "true");
  root.querySelector('[data-base-view="kanban"]').click();
  assert.ok(root.querySelector(".base-kanban-card[data-record-id=\"" + recId + "\"]"));
  assert.equal(studio.getState().tables[0].kanbanFieldId, "fld-2", "render keeps the saved board field");
  root.querySelector('[data-base-view="grid"]').click();
  assert.equal(root.querySelectorAll("td[data-invalid='true']").length, 0, "a refused cell state does not follow the view switch");
  assert.equal(studio.getState().tables[0].kanbanFieldId, "fld-2");

  const second = studio.addTable({ name: "둘째" }).table;
  root.querySelector('[data-table-id="tbl-1"]').click();
  document.getElementById("btn-base-add-field").click();
  assert.equal(document.getElementById("base-field-dialog").open, true);
  document.getElementById("btn-base-filter").click();
  assert.ok(document.getElementById("base-filter-panel"));
  root.querySelector(`.base-table-tab[data-table-id="${second.id}"]`).click();
  assert.equal(document.getElementById("base-field-dialog").open, false, "table switch closes the field dialog");
  assert.equal(document.getElementById("base-query-bar").hidden, true, "table switch closes the filter panel");

  root.querySelector('[data-table-id="tbl-1"]').click();
  document.getElementById("btn-base-add-field").click();
  document.getElementById("btn-base-filter").click();
  switchModule(document, "DOC");
  await flushAsyncTurns(4);
  switchModule(document, "BASE");
  await flushAsyncTurns(4);
  assert.equal(document.getElementById("base-field-dialog").open, false, "module switch closes the field dialog");
  assert.equal(document.getElementById("base-query-bar").hidden, true, "module switch closes the filter panel");
});

test("BOARD canvas rejects damaged models and resets transient mode, selection and dialogs on module switch", async () => {
  const { document, host } = await createWorkspaceHarness({ search: "?module=BOARD&win=w-board-contract" });
  await flushAsyncTurns(6);
  const codec = host.__CONSORSOFFICE_BOARD_CODEC__;
  const studio = host.__CONSORSOFFICE_BASE_BOARD_HOST__.getBoardStudio();
  const textNode = (id, extra = {}) => ({ id, kind: "text", x: 0, y: 0, w: 100, h: 40, text: id, ...extra });
  assert.equal(codec.normalizeBoardState({ nodes: [textNode("n1")], connectors: [], viewport: { panX: 0, panY: 0, zoom: 100 } }, true).nodes.length, 1);
  const badModels = {
    "not an object": null,
    "nodes wrong type": { nodes: {} },
    "connectors wrong type": { nodes: [textNode("n1")], connectors: "x" },
    "viewport wrong type": { nodes: [], viewport: [] },
    "node primitive": { nodes: [7] },
    "node kind wrong type": { nodes: [{ id: "n1", kind: 7, x: 0, y: 0 }] },
    "id has control char": { nodes: [textNode("n\u0000")] },
    "x is string": { nodes: [textNode("n1", { x: "10" })] },
    "x is NaN": { nodes: [textNode("n1", { x: NaN })] },
    "x is Infinity": { nodes: [textNode("n1", { x: Infinity })] },
    "x out of range": { nodes: [textNode("n1", { x: 100001 })] },
    "width out of range": { nodes: [textNode("n1", { w: 99999 })] },
    "text is not string": { nodes: [textNode("n1", { text: 7 })] },
    "text has NUL": { nodes: [textNode("n1", { text: "가\u0000나" })] },
    "text too long": { nodes: [textNode("n1", { text: "가".repeat(16385) })] },
    "shape color invalid": { nodes: [{ id: "s1", kind: "shape", x: 0, y: 0, w: 100, h: 60, fill: "not-color" }] },
    "shape font size out of range": { nodes: [{ id: "s1", kind: "shape", x: 0, y: 0, w: 100, h: 60, fontSizePt: 200 }] },
    "chart categories not array": { nodes: [{ id: "c1", kind: "chart", x: 0, y: 0, w: 100, h: 60, categories: "x" }] },
    "chart value is NaN": { nodes: [{ id: "c1", kind: "chart", x: 0, y: 0, w: 100, h: 60, categories: ["A"], series: [{ name: "S", values: [NaN] }] }] },
    "chart series too many": { nodes: [{ id: "c1", kind: "chart", x: 0, y: 0, w: 100, h: 60, categories: ["A"], series: Array.from({ length: 17 }, () => ({ name: "S", values: [1] })) }] },
    "image mime invalid": { nodes: [{ id: "i1", kind: "image", x: 0, y: 0, w: 50, h: 50, imageId: "img", mime: "image/gif" }] },
    "duplicate node ids": { nodes: [textNode("n1"), textNode("n1")] },
    "connector targets missing": { nodes: [textNode("n1")], connectors: [{ id: "c1", fromId: "n1", toId: "ghost" }] },
    "connector self loop": { nodes: [textNode("n1")], connectors: [{ id: "c1", fromId: "n1", toId: "n1" }] },
    "duplicate connector ids": { nodes: [textNode("n1"), textNode("n2")], connectors: [{ id: "c1", fromId: "n1", toId: "n2" }, { id: "c1", fromId: "n2", toId: "n1" }] },
    "connector port invalid": { nodes: [textNode("n1"), textNode("n2")], connectors: [{ id: "c1", fromId: "n1", toId: "n2", fromPort: "north" }] },
    "connector routing invalid": { nodes: [textNode("n1"), textNode("n2")], connectors: [{ id: "c1", fromId: "n1", toId: "n2", routing: "zigzag" }] },
    "connector label has control char": { nodes: [textNode("n1"), textNode("n2")], connectors: [{ id: "c1", fromId: "n1", toId: "n2", label: "가\u0007" }] },
    "viewport pan is Infinity": { nodes: [], viewport: { panX: Infinity, panY: 0, zoom: 100 } },
    "viewport zoom is boolean": { nodes: [], viewport: { panX: 0, panY: 0, zoom: true } },
    "viewport zoom out of range": { nodes: [], viewport: { panX: 0, panY: 0, zoom: 500 } },
    "too many nodes": { nodes: Array.from({ length: 513 }, (_, i) => textNode("n" + i)) },
    "too many connectors": { nodes: [textNode("n1"), textNode("n2")], connectors: Array.from({ length: 1025 }, (_, i) => ({ id: "c" + i, fromId: "n1", toId: "n2" })) },
  };
  for (const [label, model] of Object.entries(badModels)) {
    assert.throws(() => codec.normalizeBoardState(model, true), label);
  }
  const kept = studio.addNode({ kind: "shape", x: 10, y: 10, w: 120, h: 60, text: "남김" });
  const outcome = studio.replaceState({ nodes: [kept, textNode("bad", { x: NaN }), textNode("bad2", { text: "가\u0000" })], connectors: [{ id: "c", fromId: kept.id, toId: "missing" }], viewport: { panX: Infinity, panY: 0, zoom: true } });
  assert.equal(studio.getState().nodes.length, 1);
  assert.equal(outcome.dropped, 3);
  assert.equal(studio.addConnector({ id: "dup", fromId: kept.id, toId: kept.id }), null);
  const second = studio.addNode({ kind: "text", x: 200, y: 20, w: 100, h: 40, text: "둘" });
  const conn = studio.addConnector({ id: "c1", fromId: kept.id, toId: second.id });
  assert.ok(conn);
  assert.equal(studio.addConnector({ id: "c1", fromId: kept.id, toId: second.id }), null, "duplicate connector id is refused");
  assert.equal(studio.addConnector({ fromId: kept.id, toId: second.id, label: "가\u0000" }), null, "control char label is refused");
  assert.throws(() => studio.addNode({ kind: "text", x: 10, y: 10, w: NaN, text: "x" }), /크기/);

  // Module switch closes the chart dialog, cancels connect mode and clears selection.
  studio.selectNode(kept.id);
  document.getElementById("btn-board-connect-curved").click();
  studio.openChartDialog(studio.addNode({ kind: "chart", x: 10, y: 200, w: 300, h: 180, title: "차트" }));
  assert.equal(document.getElementById("board-chart-dialog").open, true);
  switchModule(document, "DOC");
  await flushAsyncTurns(4);
  switchModule(document, "BOARD");
  await flushAsyncTurns(4);
  assert.equal(document.getElementById("board-chart-dialog").open, false);
  assert.equal(document.getElementById("btn-board-select").getAttribute("aria-pressed"), "true");
  assert.equal(studio._styleHooks.getSelection().node, null);
  assert.equal(studio._styleHooks.getSelection().connector, null);

  // Replacing the document state also drops a connect mode, selection and an open chart dialog.
  studio.selectNode(kept.id);
  document.getElementById("btn-board-connect-ortho").click();
  studio.openChartDialog(studio.getState().nodes.find((n) => n.kind === "chart"));
  assert.equal(document.getElementById("board-chart-dialog").open, true);
  studio.replaceState(studio.getState());
  assert.equal(document.getElementById("board-chart-dialog").open, false);
  assert.equal(document.getElementById("btn-board-select").getAttribute("aria-pressed"), "true");
  assert.equal(studio._styleHooks.getSelection().node, null);

  // Opening a package with a damaged board model leaves the open board alone.
  const before = studio.getState();
  const payload = Buffer.from(JSON.stringify({ kind: "board", model: JSON.stringify({ nodes: [textNode("n1", { text: "가\u0000" })] }), media: [] })).toString("base64");
  const opened = await host.__CONSORSOFFICE_WORKSPACE_API__.openDocumentFromBytes("damaged.eoboard", Uint8Array.from(Buffer.from(payload, "base64")));
  assert.equal(opened.ok, false);
  assert.deepEqual(studio.getState(), before);
});
