import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";

// Conditional formatting contract: rule priority and duplicate preservation, corrupt rule fallback,
// condition boundaries, save/open round trip, per-sheet state separation, and docs/notice references.

const UI = (name) => fileURLToPath(new URL("../crates/consorsoffice-app/ui/" + name, import.meta.url));
const ROOT = (rel) => fileURLToPath(new URL("../" + rel, import.meta.url));

const env = { atob: globalThis.atob };
for (const name of ["sheet-utils.js", "sheet-look.js", "sheet-cf-presets.js", "sheet-cf-preview.js", "sheet-rules.js"]) {
  loadUiModule(UI(name), env);
}
const P = env.__CONSORSOFFICE_SHEET_CF_PRESETS__;
const PV = env.__CONSORSOFFICE_SHEET_CF_PREVIEW__;
const R = env.__CONSORSOFFICE_SHEET_RULES__;

const ICON_SETS = { "3Arrows": [["down", "#d93025"], ["right", "#f9ab00"], ["up", "#1e8e3e"]] };
const box = (text) => {
  const [a, b = a] = text.split(":");
  const at = (ref) => ({ row: Number(ref.slice(1)) - 1, col: ref.charCodeAt(0) - 65 });
  const p = at(a);
  const q = at(b);
  return { row0: p.row, col0: p.col, row1: q.row, col1: q.col };
};
const packCell = (row, col, bg) => {
  const bytes = Buffer.alloc(12);
  bytes.writeUInt32LE(row, 0);
  bytes.writeUInt32LE(col | (1 << 18), 4);
  bytes.writeUInt32LE(0, 8);
  return { pal: [bg], w: bytes.toString("base64") };
};

// ---- rule order, duplicates and corrupt input ------------------------------------------------------

test("rule priority follows the list order per sheet and duplicate rules stay separate", () => {
  R.replaceAll({});
  const dup = { r: "A1", t: "dup", bg: "#ffc7ce" };
  R.set("Sheet1", { cf: [dup, dup, { ...dup, bg: "#112233" }], dv: [] });
  R.set("Sheet2", { cf: [{ r: "B2", t: "top", n: 3, percent: true, bottom: true }], dv: [] });
  const first = JSON.parse(R.payloadFor("Sheet1"));
  const second = JSON.parse(R.payloadFor("Sheet2"));
  assert.deepEqual(first.cf.map((r) => r.p), [1, 2, 3]);
  assert.deepEqual(first.cf.map((r) => r.bg), ["#ffc7ce", "#ffc7ce", "#112233"]);
  assert.deepEqual(second.cf.map((r) => r.p), [1], "each sheet has its own priority list");

  R.set("Sheet1", { cf: [{ ...dup, p: 99 }, { ...dup, p: 99 }], dv: [] });
  assert.deepEqual(JSON.parse(R.payloadFor("Sheet1")).cf.map((r) => r.p), [1, 2], "the list order overrides stored p values");

  const all = R.getAll();
  all.Sheet1.cf[0].bg = "#000000";
  assert.equal(R.get("Sheet1").cf[0].bg, "#ffc7ce", "getAll answers a copy");
  R.set("Sheet3", { cf: [], dv: [] });
  assert.equal("Sheet3" in R.getAll(), false, "empty rule sets are omitted");
  R.replaceAll({});
});

test("corrupt rule lists normalize to their valid rule objects and never crash payloads", () => {
  R.replaceAll({});
  assert.doesNotThrow(() => R.replaceAll({
    Sheet1: { cf: "bad", dv: null },
    Sheet2: { cf: [null, 7, "x", { r: "A1", t: "dup" }], dv: [undefined, { r: "B2", t: "whole" }] },
  }));
  assert.deepEqual(R.getAll(), { Sheet2: { cf: [{ r: "A1", t: "dup" }], dv: [{ r: "B2", t: "whole" }] } });
  assert.doesNotThrow(() => R.payloadFor("Sheet2"));
  R.set("Sheet1", { cf: null, dv: "bad" });
  assert.deepEqual(R.get("Sheet1"), { cf: [], dv: [] });
  assert.deepEqual(R.decodePacked({ pal: [], w: "%%%" }), [], "a corrupt packed appearance draws nothing");
  assert.equal(R.parseRanges("A1:B2:C3"), null, "a malformed range chain is rejected like the engine parser");
  assert.deepEqual(R.parseRanges("A1:B2 C3"), [box("A1:B2"), box("C3")]);
  R.replaceAll({});
});

test("a corrupt rule preview falls back to nothing or defaults without throwing", async () => {
  assert.equal(PV.previewOf({ t: "scale", stops: "bad" }, ICON_SETS), null);
  assert.equal(PV.previewOf({ t: "scale", stops: [null, { c: "red" }] }, ICON_SETS), null);
  assert.deepEqual(PV.previewOf({ t: "scale", stops: [null, { c: "#ff0000" }] }, ICON_SETS).colors, Array(5).fill("#ff0000"));
  for (const key of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
    assert.equal(PV.previewOf({ t: "icons", set: key }, ICON_SETS), null, key);
  }
  assert.deepEqual(PV.previewOf({ t: "bar", pos: "red", neg: 12, grad: "yes" }, ICON_SETS), { kind: "bar", neg: "#ff0000", pos: "#638ec6", gradient: true });
  assert.deepEqual(PV.previewOf({ t: "cellIs", bg: 12, fg: null, fl: "x" }, ICON_SETS), { kind: "style", text: "123", bg: "", fg: "", flags: 0 });

  const { document } = await createWorkspaceHarness();
  const el = document.createElement("div");
  PV.paint(el, { t: "icons", set: "constructor" }, R.ICON_SETS, () => "");
  assert.equal(el.dataset.kind, "");
  assert.equal(el.children.length, 0);
});

test("range helpers skip corrupt entries and keep leaving untouched rules as the same object", () => {
  const cf = [null, { r: "A1:C3", t: "dup" }, { r: "E1", t: "bar" }];
  assert.deepEqual(P.rulesInScope(cf, "sheet", [], R.parseRanges), [1, 2]);
  const kept = P.clearRange(cf, [box("B2")], R.parseRanges, R.formatRanges);
  assert.deepEqual(kept.map((r) => r.t), ["dup", "bar"]);
  assert.equal(kept[1], cf[2]);
});

// ---- condition boundaries ---------------------------------------------------------------------------

test("quick rule ranks and operands honor their inclusive bounds and reject malformed input", () => {
  const ok = (kind, values) => P.quickRule(kind, values, P.FORMATS[0], "A1");
  for (const kind of ["top", "bottom"]) {
    assert.equal(ok(kind, { n: "1" }).rule.n, 1);
    assert.equal(ok(kind, { n: "1000" }).rule.n, 1000);
    for (const n of ["0", "1001", "2.5", "-1", "", "abc"]) assert.match(ok(kind, { n }).error, /범위 안의/, `${kind} ${n}`);
  }
  for (const kind of ["top-percent", "bottom-percent"]) {
    assert.equal(ok(kind, { n: "1" }).rule.percent, true);
    assert.equal(ok(kind, { n: "100" }).rule.n, 100);
    for (const n of ["0", "101", "2.5", "-1", "", "abc"]) assert.match(ok(kind, { n }).error, /범위 안의/, `${kind} ${n}`);
  }
  assert.match(P.quickRule("between", { a: "1" }, P.FORMATS[0], "A1").error, /입력하세요/);
  assert.match(P.quickRule("text", { text: " " }, P.FORMATS[0], "A1").error, /입력하세요/);
  assert.match(P.quickRule("greater", undefined, P.FORMATS[0], "A1").error, /입력하세요/);
  assert.equal(P.quickRule("toString", {}, P.FORMATS[0], "A1").error, "알 수 없는 규칙입니다.");
  assert.equal(P.quickRule("greater", { a: 10 }, P.FORMATS[0], "A1").rule.a, "10", "numeric operands become text");
  assert.equal(P.quickRule("text", { text: 123 }, P.FORMATS[0], "A1").rule.text, "123");
  assert.equal(P.quickRule("dup", undefined, P.FORMATS[0], "A1").rule.unique, false);
});

// ---- save and open round trip -----------------------------------------------------------------------

test("sheet rules round-trip through buildSheetStore and buildSheetsPayload with every field and order", () => {
  const roundTripEnv = {};
  for (const name of [
    "sheet-utils.js", "sheet-refs.js", "sheet-look.js", "sheet-hidden-rows.js", "sheet-paste-core.js",
    "file-open.js", "save-payload.js", "sheet-store.js",
  ]) {
    loadUiModule(UI(name), roundTripEnv);
  }
  const { buildSheetStore } = roundTripEnv.__CONSORSOFFICE_FILE_OPEN_UTILS__;
  const { buildSheetsPayload } = roundTripEnv.__CONSORSOFFICE_SAVE_PAYLOAD__;
  const cf = [
    { r: "A1:A9", p: 1, stop: true, t: "cellIs", op: "between", a: "1", b: "9", bg: "#ffc7ce", fg: "#9c0006", fl: 5, bd: { t: "thin:ff0000", r: "thin:ff0000", b: "thin:ff0000", l: "thin:ff0000" } },
    { r: "B1:B9", p: 2, stop: false, t: "scale", stops: [{ k: "min", v: "", c: "#f8696b" }, { k: "percentile", v: "50", c: "#ffeb84" }, { k: "max", v: "", c: "#63be7b" }] },
    { r: "C1:C9", p: 3, stop: false, t: "bar", min: { k: "num", v: "0" }, max: { k: "max", v: "" }, pos: "#638ec6", neg: "#ff0000", grad: false, show: true, dir: "rightToLeft", bdOn: true, bpos: "#112233", bneg: "#445566", axis: "midpoint", axisColor: "#778899" },
    { r: "D1:D9", p: 4, stop: false, t: "icons", set: "3Arrows", th: [{ k: "percent", v: "0", gte: true }, { k: "percent", v: "33", gte: false }, { k: "num", v: "67", gte: true }], rev: true, show: false },
    { r: "A1:A9", p: 5, stop: false, t: "dup", unique: true, bg: "#ffc7ce" },
  ];
  const dv = [{ r: "E1:E9", t: "whole", op: "between", a: "1", b: "9", blank: true, drop: true, alert: "warning", showErr: true, errTitle: "범위", err: "1~9", showPrompt: true, promptTitle: "입력", prompt: "정수" }];
  const sheets = [
    { name: "Sheet1", cells: [{ ref: "A1", raw: "5" }], rules: { cf, dv } },
    { name: "Sheet2", cells: [{ ref: "A1", raw: "10" }], rules: { cf: [{ r: "A1", t: "cellIs", op: "greaterThan", a: "5", b: "", bg: "#c6efce", fl: 0 }], dv: [] } },
  ];
  const { store, rulesBySheet } = buildSheetStore(sheets);
  assert.deepEqual(rulesBySheet, { Sheet1: { cf, dv }, Sheet2: sheets[1].rules });

  R.replaceAll(rulesBySheet);
  const stored = R.getAll();
  const reopenedRules = JSON.parse(JSON.stringify(stored));
  R.replaceAll(reopenedRules);
  assert.deepEqual(R.getAll(), stored, "a JSON save/open snapshot preserves all fields and order");
  assert.deepEqual(JSON.parse(R.payloadFor("Sheet1")).cf.map((r) => r.p), [1, 2, 3, 4, 5]);

  const payload = JSON.parse(JSON.stringify(buildSheetsPayload(["Sheet1", "Sheet2"], store, {}, stored, {})));
  assert.deepEqual(payload[0].rules, stored.Sheet1);
  assert.deepEqual(payload[1].rules, stored.Sheet2);
  assert.deepEqual(buildSheetStore(payload).rulesBySheet, stored);

  const withoutSecond = buildSheetsPayload(["Sheet1", "Sheet2"], store, {}, { Sheet1: stored.Sheet1 }, {});
  assert.equal("rules" in withoutSecond[1], false, "a sheet without rules writes no rules field");
  R.replaceAll({});
});

// ---- per-sheet state and dialogs --------------------------------------------------------------------

test("appearances, borders and payloads stay isolated across sheet switches", async () => {
  R.replaceAll({});
  R.set("Sheet1", { cf: [{ r: "A1", t: "cellIs", bg: "#111111" }], dv: [{ r: "A1", t: "whole" }] });
  R.set("Sheet2", { cf: [{ r: "A1", t: "cellIs", bg: "#222222" }], dv: [] });
  assert.equal(JSON.parse(R.payloadFor("Sheet1")).dv.length, 1);
  assert.equal(JSON.parse(R.payloadFor("Sheet2")).dv.length, 0);
  R.applyPacked("Sheet1", packCell(0, 0, 0x111111), true);
  R.applyPacked("Sheet2", packCell(0, 0, 0x222222), true);
  assert.equal(R.fxAt("Sheet1", "A1").bg, "#111111");
  assert.equal(R.fxAt("Sheet2", "A1").bg, "#222222");

  const { document } = await createWorkspaceHarness();
  const td = document.createElement("td");
  td.dataset.cell = "A1";
  R.paintTd(td, "Sheet1");
  assert.equal(td.dataset.cf, "1");
  assert.equal(td.style.getPropertyValue("--cf-bg"), "#111111");
  R.paintTd(td, "Sheet2");
  assert.equal(td.dataset.cf, "1");
  assert.equal(td.style.getPropertyValue("--cf-bg"), "#222222");
  R.paintTd(td, "Sheet3");
  assert.equal(td.dataset.cf, undefined, "a sheet without rules clears the painted look");

  R.clearFx("Sheet1");
  assert.equal(R.fxAt("Sheet1", "A1"), undefined);
  assert.equal(R.fxAt("Sheet2", "A1").bg, "#222222", "clearing one sheet keeps the other");
  R.replaceAll({});
});

async function ruleHarness({ initialRules = {}, active = "Sheet1", selection = { r1: 2, c1: 2, r2: 5, c2: 3 } } = {}) {
  const harness = await createWorkspaceHarness();
  const document = harness.document;
  const win = document.defaultView;
  const rules = win.__CONSORSOFFICE_SHEET_RULES__;
  rules.replaceAll(initialRules);
  const pushed = [];
  const state = { active, selection };
  const rulesUi = win.__CONSORSOFFICE_CREATE_SHEET_RULES_UI__({
    document,
    sheetDataStore: { Sheet1: {}, Sheet2: {} },
    sheetRowCounts: {},
    getActiveSheetName: () => state.active,
    getRange: () => state.selection,
    isFormulaStr: (t) => String(t).startsWith("="),
    sheetStoreHelpers: { validateEntry: async () => ({ ok: true }), callSheetAction: async () => ({}) },
    enqueueWorkspaceHistoryOp: (fn) => fn(),
    drainInFlightSheetWork: async () => {},
    sheetHistory: { begin: () => ({ snapshot: true }), commit: (record) => pushed.push(record) },
    flushFocusedSheetCellBeforeSwitch: async () => {},
    performSwitchSheetTabAsync: async () => {},
    applyCellEdits: async () => true,
    readTdValue: (td) => td.textContent,
  });
  return { ...harness, win, rules, rulesUi, pushed, state, doc: document };
}

const field = (document, id, value) => {
  const el = document.getElementById(id);
  assert.ok(el, id);
  if (typeof value === "boolean") el.checked = value;
  else el.value = value;
  el.dispatchEvent({ type: "input", target: el, bubbles: true });
  el.dispatchEvent({ type: "change", target: el, bubbles: true });
  return el;
};

test("a sheet switch closes the rule manager and leaves the other sheet's rules untouched", async () => {
  const { doc, rules, rulesUi, state } = await ruleHarness({
    initialRules: {
      Sheet1: { cf: [{ r: "B2", t: "dup", bg: "#111111" }, { r: "B2", t: "top", n: 5, bg: "#121212" }], dv: [] },
      Sheet2: { cf: [{ r: "B2", t: "dup", bg: "#222222" }], dv: [] },
    },
  });
  rulesUi.openConditionalFormatDialog();
  assert.equal(doc.getElementById("sheet-cf-dialog").open, true);
  doc.querySelector('#sheet-cf-list li[data-index="1"]').click();
  doc.getElementById("btn-sheet-cf-edit").click();
  assert.equal(doc.getElementById("sheet-cf-bg").value, "#121212");
  state.active = "Sheet2";
  rulesUi.onSheetSwitch();
  assert.equal(doc.getElementById("sheet-cf-dialog").open, false);
  assert.deepEqual(rules.get("Sheet1").cf.map((r) => r.bg), ["#111111", "#121212"]);
  assert.deepEqual(rules.get("Sheet2").cf.map((r) => r.bg), ["#222222"]);

  rulesUi.openConditionalFormatDialog();
  assert.equal(doc.querySelectorAll("#sheet-cf-list li").length, 1);
  assert.equal(doc.getElementById("sheet-cf-range").value, "B2:C5");
  assert.equal(doc.getElementById("btn-sheet-cf-edit").disabled, true);
  doc.querySelector('#sheet-cf-list li[data-index="0"]').click();
  doc.getElementById("btn-sheet-cf-edit").click();
  field(doc, "sheet-cf-bg", "#333333");
  doc.getElementById("btn-sheet-cf-apply").click();
  await flushAsyncTurns();
  assert.equal(rules.get("Sheet2").cf[0].bg, "#333333");
  assert.deepEqual(rules.get("Sheet1").cf.map((r) => r.bg), ["#111111", "#121212"]);
  assert.match(fs.readFileSync(UI("sheet-controller.js"), "utf8"), /rulesUi\?\.onSheetSwitch\?\.\(\);/);
});

test("a sheet switch cancels a quick preview on its original sheet without an undo step", async () => {
  const { doc, rules, rulesUi, pushed, state } = await ruleHarness({
    initialRules: {
      Sheet1: { cf: [{ r: "B2", t: "dup", bg: "#111111" }], dv: [] },
      Sheet2: { cf: [{ r: "B2", t: "dup", bg: "#222222" }], dv: [] },
    },
  });
  await rulesUi.runCfAction("quick-above");
  assert.equal(doc.getElementById("sheet-cfq-dialog").open, true);
  assert.deepEqual(rules.get("Sheet1").cf.map((r) => r.t), ["average", "dup"]);
  state.active = "Sheet2";
  rulesUi.onSheetSwitch();
  assert.equal(doc.getElementById("sheet-cfq-dialog").open, false);
  assert.deepEqual(rules.get("Sheet1").cf.map((r) => r.t), ["dup"]);
  assert.deepEqual(rules.get("Sheet2").cf.map((r) => r.t), ["dup"]);
  assert.equal(pushed.length, 0);
});

test("the rule manager renders and opens corrupt rules without throwing", async () => {
  const corrupt = [
    { r: "B2", t: "scale", stops: "bad" },
    { r: "B2", t: "bar" },
    { r: "B2", t: "icons", set: "constructor", th: "bad" },
    { r: "B2", t: "cellIs", op: "constructor", a: "1", b: "" },
    { r: "B2", t: "top", n: "x", percent: true },
  ];
  const { doc, rules, rulesUi } = await ruleHarness({ initialRules: { Sheet1: { cf: corrupt, dv: [] } } });
  assert.doesNotThrow(() => rulesUi.openConditionalFormatDialog());
  assert.equal(doc.querySelectorAll("#sheet-cf-list li").length, 5);
  for (let i = 0; i < corrupt.length; i += 1) {
    assert.doesNotThrow(() => doc.querySelector(`#sheet-cf-list li[data-index="${i}"]`).click(), `rule ${i}`);
  }
  assert.doesNotMatch(doc.getElementById("sheet-cf-list").textContent, /function|native code/);
  rulesUi.onSheetSwitch();
  rules.replaceAll({});
});

test("the rule manager enforces rank and average boundaries before storing a rule", async () => {
  const { doc, rules, rulesUi } = await ruleHarness();
  const apply = async () => {
    doc.getElementById("btn-sheet-cf-apply").click();
    await flushAsyncTurns();
  };
  const newRule = (type) => {
    doc.getElementById("btn-sheet-cf-new").click();
    field(doc, "sheet-cf-range", "A1:A9");
    field(doc, "sheet-cf-type-select", type);
  };
  rulesUi.openConditionalFormatDialog();
  newRule("top");
  for (const n of ["0", "1000001", "2.5", "abc"]) {
    field(doc, "sheet-cf-n", n);
    await apply();
    assert.match(doc.getElementById("sheet-cf-status").textContent, /정수/, n);
    assert.equal(rules.get("Sheet1").cf.length, 0);
  }
  field(doc, "sheet-cf-n", "1000000");
  await apply();
  assert.deepEqual([rules.get("Sheet1").cf[0].n, rules.get("Sheet1").cf[0].percent], [1000000, false]);

  newRule("top");
  field(doc, "sheet-cf-percent", true);
  field(doc, "sheet-cf-n", "101");
  await apply();
  assert.match(doc.getElementById("sheet-cf-status").textContent, /정수/);
  assert.equal(rules.get("Sheet1").cf.length, 1);
  field(doc, "sheet-cf-n", "100");
  await apply();
  assert.deepEqual([rules.get("Sheet1").cf[0].n, rules.get("Sheet1").cf[0].percent], [100, true]);

  newRule("average");
  field(doc, "sheet-cf-std", "-5");
  await apply();
  assert.equal(rules.get("Sheet1").cf[0].std, 0);
  newRule("average");
  field(doc, "sheet-cf-std", "9");
  field(doc, "sheet-cf-avg-select", "belowEqual");
  await apply();
  assert.deepEqual([rules.get("Sheet1").cf[0].std, rules.get("Sheet1").cf[0].above, rules.get("Sheet1").cf[0].equal], [3, false, true]);

  newRule("cellIs");
  field(doc, "sheet-cf-cmp-select", "between");
  field(doc, "sheet-cf-a", "1");
  field(doc, "sheet-cf-b", "");
  await apply();
  assert.match(doc.getElementById("sheet-cf-status").textContent, /값/);
  field(doc, "sheet-cf-b", "2");
  await apply();
  assert.deepEqual([rules.get("Sheet1").cf[0].op, rules.get("Sheet1").cf[0].a, rules.get("Sheet1").cf[0].b], ["between", "1", "2"]);
  rulesUi.onSheetSwitch();
  rules.replaceAll({});
});

// ---- sheet copy rewrites every conditional formatting formula --------------------------------------

test("copying a sheet rewrites formula thresholds of icon rules as well as stops and bars", async () => {
  const tabEnv = {};
  tabEnv.__CONSORSOFFICE_SHEET_TAB_NAMES__ = {
    MAX_SHEETS: 256,
    labelOf: (name) => name,
    checkName: () => "",
    copyName: (label) => `${label} (2)`,
    nextDefault: () => "Sheet3",
  };
  tabEnv.__CONSORSOFFICE_SHEET_TAB_STRIP__ = {
    reconcile: (keys) => keys,
    visibleOf: (keys) => keys,
    syncSelection: () => {},
    isGrouped: () => false,
    getGroup: () => [],
    clearGroup: () => {},
    render: () => {},
  };
  tabEnv.__CONSORSOFFICE_SHEET_LAYOUT__ = {
    hiddenOf: () => false,
    veryHiddenOf: () => false,
    copiedTables: (tables) => tables.map((t) => ({ ...t, name: `${t.name}_2` })),
  };
  tabEnv.__CONSORSOFFICE_SHEET_VIEW_STATE__ = {
    copy: () => {},
    remove: () => {},
    set: () => {},
    fromLive: () => ({}),
    toLive: () => ({}),
    get: () => ({}),
    gridShown: () => true,
    viewMode: () => "normal",
  };
  tabEnv.__CONSORSOFFICE_SHEET_NAMES__ = { copiedFor: () => [] };
  tabEnv.__CONSORSOFFICE_SHEET_RULES__ = R;
  loadUiModule(UI("sheet-tabs.js"), tabEnv);

  const baseRule = (extra) => ({ r: "A1:A9", stop: false, ...extra });
  let state = {
    activeSheetName: "Sheet1",
    activeSheetCellRef: "A1",
    sheets: { Sheet1: {} },
    sheetRowCounts: {},
    sheetColumnWidths: {},
    sheetRules: {
      Sheet1: {
        cf: [
          baseRule({ t: "icons", set: "3Arrows", th: [{ k: "percent", v: "0" }, { k: "formula", v: "=Sales[Qty]" }, { k: "percent", v: "67" }], rev: false, show: true }),
          baseRule({ t: "bar", min: { k: "formula", v: "=Sales[Min]" }, max: { k: "max", v: "" }, pos: "#638ec6", neg: "#ff0000" }),
          baseRule({ t: "scale", stops: [{ k: "formula", v: "=Sales[Low]", c: "#f8696b" }, { k: "max", v: "", c: "#63be7b" }] }),
        ],
        dv: [{ r: "A1", t: "list", a: "=Sales[Qty]" }],
      },
    },
    sheetLayout: { Sheet1: { tables: [{ name: "Sales", range: "A1:B9", columns: ["Qty", "Min"] }] } },
    sheetOrder: ["Sheet1"],
    definedNames: [],
  };
  const calls = [];
  const tabs = tabEnv.__CONSORSOFFICE_CREATE_SHEET_TABS__({
    document: { getElementById: () => null, activeElement: null },
    sheetDataStore: state.sheets,
    sheetStoreHelpers: {
      callSheetAction: async (body) => {
        calls.push(body);
        const texts = body.texts || [];
        const textRewrites = [];
        texts.forEach((text, idx) => {
          const next = text.replaceAll("Sales", "Sales_2");
          if (next !== text) textRewrites.push([idx, next]);
        });
        return { rewrites: [], names: null, ...(textRewrites.length ? { textRewrites } : {}) };
      },
    },
    getActiveSheetName: () => state.activeSheetName,
    commitIfEditing: () => {},
    focusAnchor: () => {},
    snapshotDomSheetCells: () => ({}),
    recalculateActiveSheetFormulas: async () => {},
    refreshChrome: () => {},
    enqueueWorkspaceHistoryOp: (fn) => fn(),
    drainInFlightSheetWork: async () => {},
    sheetHistory: {
      begin: () => ({ snapshot: true }),
      current: () => state,
      commit: () => {},
    },
    restoreWorkspaceSnapshot: async (next) => {
      state = next;
    },
    viewLive: { capture: () => {}, restore: () => {}, switchTo: async () => {} },
    ui: {},
  });
  assert.equal(await tabs.moveOrCopy("Sheet1", null, true), true);
  const batch = calls.find((c) => c.op === "renameBatch");
  assert.ok(batch, "the copy asks the engine to rewrite table references");
  assert.deepEqual(batch.texts, ["=Sales[Qty]", "=Sales[Min]", "=Sales[Low]", "=Sales[Qty]"]);
  const cloned = state.sheetRules["Sheet1 (2)"];
  assert.equal(cloned.cf[0].th[1].v, "=Sales_2[Qty]", "the icon threshold formula follows the table rename");
  assert.equal(cloned.cf[1].min.v, "=Sales_2[Min]");
  assert.equal(cloned.cf[2].stops[0].v, "=Sales_2[Low]");
  assert.equal(cloned.dv[0].a, "=Sales_2[Qty]");
  assert.equal(state.sheetRules.Sheet1.cf[0].th[1].v, "=Sales[Qty]", "the source sheet keeps its reference");
});

// ---- docs and notices cross references --------------------------------------------------------------

test("conditional formatting docs point at live UI files, policy entries and the current notice state", () => {
  const policy = fs.readFileSync(ROOT("docs/policy-decisions.md"), "utf8");
  const parity = fs.readFileSync(ROOT("docs/parity/sheet.md"), "utf8");
  const support = fs.readFileSync(ROOT("docs/format-support.md"), "utf8");
  const rows = parity.split("\n").filter((line) => line.includes("조건부 서식"));
  assert.ok(rows.length >= 4, "the parity sheet has conditional formatting rows");
  for (const row of rows) {
    for (const [, file] of row.matchAll(/ui\/([\w.-]+\.js)/g)) assert.ok(fs.existsSync(UI(file)), file);
    for (const [, pd] of row.matchAll(/PD-(\d+)/g)) assert.match(policy, new RegExp(`^## PD-${pd}\\b`, "m"), `PD-${pd}`);
  }
  for (const line of support.split("\n")) {
    if (/^\| (XLSX|ODS) \|/.test(line)) assert.match(line, /조건부 서식/);
  }
  const section = (num) => {
    const start = policy.indexOf(`## PD-${num}`);
    assert.ok(start >= 0, `PD-${num}`);
    const next = policy.indexOf("\n## ", start + 1);
    return policy.slice(start, next < 0 ? policy.length : next);
  };
  for (const num of [171, 204, 282, 284]) {
    const body = section(num);
    assert.match(body, /PD-414/, `PD-${num} points at the clean-room rewrite`);
    assert.doesNotMatch(body, /THIRD_PARTY_NOTICES\.md/, `PD-${num} has no stale notice reference`);
  }
  assert.match(policy, /^## PD-898:/m);
});
