import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule } from "./test-support/modules.mjs";
import { demoHtml } from "./test-support/demo-fixtures.mjs";
import { loadUiModule } from "./test-support/load-ui-module.mjs";

// SHEET what-if contract (PD-916): scenarios, data tables, goal seek, solver, data analysis and flash fill
// fail closed on damaged input, keep sheet/module switch state isolated, and restore `whatIf` JSON safely.

const ui = (name) => fileURLToPath(new URL("../crates/consorsoffice-app/ui/" + name, import.meta.url));
const goal = loadUiModule(ui("sheet-goal-seek.js"), {}).__CONSORSOFFICE_SHEET_GOAL_SEEK__;
const whatIfEngineFactory = loadUiModule(ui("sheet-whatif-engine.js"), {}).__CONSORSOFFICE_CREATE_SHEET_WHATIF_ENGINE__;

async function openSheet(whatIf = () => ({})) {
  const requests = [];
  const harness = await createWorkspaceHarness({
    transformHtml: demoHtml,
    tauriInvoke: async (command, args) => {
      if (command === "get_workspace_bootstrap") return JSON.stringify({ platform: "macOS", shortcutModifier: "⌘", sheetSessions: true, openTabs: [] });
      if (command === "evaluate_sheet") {
        const body = JSON.parse(args.payload);
        if (body.sessionAction === "whatIf") {
          requests.push(body);
          return whatIf(body);
        }
        if (body.sessionAction === "structure") return { session: "s1", formulas: [], changed: [], circular: false, merges: [], hiddenRows: [], hiddenCols: [], widths: [], rules: {} };
        return { session: "s1", changed: [], circular: false };
      }
      return { status: "ok" };
    },
  });
  switchModule(harness.document, "SHEET");
  await flushAsyncTurns();
  harness.requests = requests;
  return harness;
}

const get = (h, id) => h.document.getElementById(id);
const cellAt = (h, ref) => h.document.querySelector(`#pane-sheet td[data-cell="${ref}"]`);
const act = async (h, name) => {
  h.userClick(h.document.querySelector(`.md-item[data-sheet-act="${name}"]`));
  await flushAsyncTurns(15);
};
const press = async (h, id) => {
  h.userClick(get(h, id));
  await flushAsyncTurns(40);
};
const select = async (h, text) => {
  h.userClick(h.document.querySelector('.md-item[data-sheet-act="goto"]'));
  await flushAsyncTurns(6);
  get(h, "sheet-goto-ref").value = text;
  h.userClick(get(h, "btn-sheet-goto-ok"));
  await flushAsyncTurns(10);
};
async function type(h, ref, text) {
  const td = cellAt(h, ref);
  assert.ok(td, "the cell " + ref + " is in the window");
  td.focus();
  for (const ch of text) {
    const active = h.document.activeElement;
    active.dispatchEvent({ type: "keydown", key: ch, target: active });
    active.dispatchEvent({ type: "beforeinput", inputType: "insertText", data: ch, target: active });
    active.textContent += ch;
    active.dispatchEvent({ type: "input", inputType: "insertText", data: ch, target: active });
  }
  td.dispatchEvent({ type: "keydown", key: "Tab", target: td });
  await flushAsyncTurns(15);
}
async function clearDemo(h) {
  await select(h, "A1:H12");
  await act(h, "clear-all");
  await select(h, "A1");
}
async function addSecondSheet(h) {
  h.userClick(get(h, "btn-add-sheet-tab"));
  await flushAsyncTurns(15);
  return h.document.querySelector(".sheet-tab-btn.active")?.dataset?.sheetTab ?? "Sheet2";
}
async function switchTo(h, sheet) {
  await h.host.__CONSORSOFFICE_SHEET_CONTROLLER__.switchSheetTab(sheet);
  await flushAsyncTurns(20);
}
const scenario = (name, ref = "A1", value = "1") => ({
  name,
  locked: false,
  hidden: false,
  user: "",
  comment: "",
  cells: [{ ref, value }],
});

test("goal seek helper fails closed on damaged options and throwing callbacks", async () => {
  for (const bad of [undefined, null, [], {}, { evaluate: "nope", start: 0, goal: 1 }]) {
    const out = await goal.seek(bad);
    assert.equal(out.found, false);
    assert.equal(out.value, null);
    assert.equal(out.iterations, 0);
  }
  for (const spec of [
    { evaluate: (x) => x, start: NaN, goal: 1 },
    { evaluate: (x) => x, start: Infinity, goal: 1 },
    { evaluate: (x) => x, start: "1", goal: 1 },
    { evaluate: (x) => x, start: 0, goal: NaN },
    { evaluate: (x) => x, start: 0, goal: 1, tolerance: -0.1 },
    { evaluate: (x) => x, start: 0, goal: 1, tolerance: NaN },
    { evaluate: (x) => x, start: 0, goal: 1, maxIterations: 1.5 },
    { evaluate: (x) => x, start: 0, goal: 1, maxIterations: -1 },
    { evaluate: (x) => x, start: 0, goal: 1, maxStep: 0 },
    { evaluate: (x) => x, start: 0, goal: 1, maxStep: NaN },
  ]) {
    const out = await goal.seek(spec);
    assert.equal(out.found, false, JSON.stringify(spec));
    assert.equal(out.value, null, JSON.stringify(spec));
    assert.equal(out.iterations, 0, JSON.stringify(spec));
  }
  const syncThrow = await goal.seek({ evaluate: () => { throw new Error("boom"); }, start: 1, goal: 2 });
  assert.deepEqual(syncThrow, { found: false, x: 1, value: null, iterations: 0 });
  const asyncThrow = await goal.seek({ evaluate: async () => { throw new Error("boom"); }, start: 1, goal: 2 });
  assert.deepEqual(asyncThrow, { found: false, x: 1, value: null, iterations: 0 });
  let calls = 0;
  const lateThrow = await goal.seek({
    evaluate: async (x) => {
      calls += 1;
      if (calls === 1) return 0;
      throw new Error("late");
    },
    start: 1,
    goal: 2,
  });
  assert.equal(lateThrow.found, false);
  assert.equal(lateThrow.value, null);
  assert.equal(lateThrow.x, 1);
  assert.equal(lateThrow.iterations, 1);
  assert.equal((await goal.seek({ evaluate: async () => "2", start: 0, goal: 2 })).found, false);
});

test("whatIf engine drops closed dialog errors and changes its stamp on module switch or snapshot failure", async () => {
  const listeners = new Map();
  const dialog = {
    addEventListener(type, fn) { listeners.set(type, fn); },
    removeEventListener(type) { listeners.delete(type); },
  };
  let module = "SHEET";
  let failSnapshot = false;
  let rejectRun = null;
  const document = { getElementById: (id) => (id === "app" ? { dataset: { module } } : id === "wi-dialog" ? dialog : null) };
  const engine = whatIfEngineFactory({
    document,
    sheetDataStore: {},
    getActiveSheetName: () => "Sheet1",
    snapshotDomSheetCells: () => {
      if (failSnapshot) throw new Error("snapshot failed");
      return { A1: { value: "1", formula: "" } };
    },
    sheetStoreHelpers: {
      callSheetAction: async () => ({ cancelled: true }),
      runWhatIf: () => new Promise((resolve, reject) => { rejectRun = { resolve, reject }; }),
    },
  });
  const firstStamp = engine.stamp();
  module = "DOC";
  const secondStamp = engine.stamp();
  assert.notEqual(firstStamp, secondStamp, "module switch changes the stamp");
  failSnapshot = true;
  const errorStampA = engine.stamp();
  const errorStampB = engine.stamp();
  assert.notEqual(errorStampA, errorStampB, "a failed snapshot never matches itself");
  failSnapshot = false;
  const closedRun = engine.run({ op: "scenarioSummary" }, { dialogId: "wi-dialog" });
  listeners.get("close")?.();
  rejectRun.reject(new Error("late IPC failure"));
  assert.equal(await closedRun, null, "a closed dialog drops a late IPC failure");
  const openRun = engine.run({ op: "scenarioSummary" }, { dialogId: "wi-dialog" });
  rejectRun.reject(new Error("refused"));
  await assert.rejects(openRun, /refused/);
});

test("layout whatIf JSON drops damaged scenarios and tables, keeps bounds and round-trips valid data", async () => {
  const h = await createWorkspaceHarness();
  const layout = h.host.__CONSORSOFFICE_SHEET_LAYOUT__;
  const valid = {
    scenarios: [{ ...scenario("기준"), comment: "c" }],
    dataTables: [{ top: 0, left: 0, bottom: 2, right: 1, rowInput: "", colInput: "A1" }],
  };
  layout.setWhatIf("S", valid);
  assert.deepEqual(layout.whatIfOf("S"), valid);
  assert.deepEqual(layout.getAll().S.whatIf, valid);

  const tooManyCells = Array.from({ length: 33 }, (_, i) => ({ ref: "A" + (i + 1), value: "1" }));
  const damaged = {
    scenarios: [
      scenario("좋음"),
      { ...scenario("이름없음"), name: "" },
      { ...scenario("이름타입"), name: 5 },
      { ...scenario("셀타입"), cells: "nope" },
      { ...scenario("셀과다"), cells: tooManyCells },
      { ...scenario("참조밖"), cells: [{ ref: "XFE1", value: "1" }] },
      { ...scenario("참조형식"), cells: [{ ref: "??", value: "1" }] },
      { ...scenario("값타입"), cells: [{ ref: "A1", value: 7 }] },
      { ...scenario("플래그타입"), locked: "true" },
      { ...scenario("널문자"), comment: "a\u0000b" },
      null,
      "x",
    ],
    dataTables: [
      { top: 0, left: 0, bottom: 2, right: 1, colInput: "$a$1" },
      { top: 0.5, left: 0, bottom: 2, right: 1, colInput: "A1" },
      { top: 2, left: 0, bottom: 1, right: 1, colInput: "A1" },
      { top: 0, left: 0, bottom: 2, right: 16384, colInput: "A1" },
      { top: 0, left: 0, bottom: 200, right: 200, colInput: "A1" },
      { top: 0, left: 0, bottom: 2, right: 1, rowInput: 5, colInput: "A1" },
      { top: 0, left: 0, bottom: 2, right: 1, rowInput: "", colInput: "" },
      { top: 0, left: 0, bottom: 2, right: 1, colInput: "XFE1" },
      { top: 0, left: 0, bottom: 2, right: 1, colInput: "B2" },
      null,
    ],
  };
  layout.replaceAll({ S: { whatIf: damaged } });
  assert.deepEqual(layout.whatIfOf("S"), {
    scenarios: [scenario("좋음")],
    dataTables: [{ top: 0, left: 0, bottom: 2, right: 1, rowInput: "", colInput: "A1" }],
  });
  assert.equal(layout.getAll().S.whatIf.scenarios.length, 1);

  layout.replaceAll({ S: { whatIf: { scenarios: "bad", dataTables: [] } } });
  assert.equal(layout.whatIfOf("S"), null);
  layout.replaceAll({ S: { whatIf: { scenarios: [], dataTables: [{ top: 0, left: 0, bottom: 0, right: 1, colInput: "A1" }] } } });
  assert.equal(layout.whatIfOf("S"), null);
  layout.setWhatIf("S", { scenarios: [], dataTables: [] });
  assert.equal(layout.whatIfOf("S"), null);

  const many = Array.from({ length: 260 }, (_, i) => scenario("s" + i));
  layout.replaceAll({ S: { whatIf: { scenarios: many, dataTables: [] } } });
  assert.equal(layout.whatIfOf("S").scenarios.length, 256);
  const tables = Array.from({ length: 2 }, (_, i) => ({ top: i * 100, left: 0, bottom: i * 100 + 10, right: 1500, colInput: "A1" }));
  layout.replaceAll({ S: { whatIf: { scenarios: [], dataTables: tables } } });
  assert.equal(layout.whatIfOf("S").dataTables.length, 1, "sheet total of result cells drops later tables");
});

test("scenario manager closes on sheet and module switches and does not act on the newly active sheet", async () => {
  const h = await openSheet(() => ({ current: ["1"], scenarios: [["2"]] }));
  const layout = h.host.__CONSORSOFFICE_SHEET_LAYOUT__;
  const second = await addSecondSheet(h);
  layout.setWhatIf("Sheet1", { scenarios: [scenario("첫시트", "A1", "10")], dataTables: [] });
  layout.setWhatIf(second, { scenarios: [scenario("둘째시트", "A1", "20")], dataTables: [] });
  await switchTo(h, second);
  await type(h, "A1", "20");
  await switchTo(h, "Sheet1");
  await act(h, "scenario-manager");
  const list = get(h, "sheet-scenario-list");
  assert.equal(list.querySelectorAll("li").length, 1);
  list.querySelector("li").click();
  await switchTo(h, second);
  assert.equal(get(h, "sheet-scenario-dialog").open, false, "manager closes on sheet switch");
  get(h, "btn-sheet-scenario-show").click();
  await flushAsyncTurns(20);
  assert.equal(layout.whatIfOf(second).scenarios[0].name, "둘째시트");
  assert.equal(cellAt(h, "A1").textContent, "20", "a stale manager action never writes the other sheet");

  await switchTo(h, "Sheet1");
  await act(h, "scenario-manager");
  await press(h, "btn-sheet-scenario-merge");
  assert.equal(get(h, "sheet-scenario-merge-dialog").open, true);
  await switchTo(h, second);
  assert.equal(get(h, "sheet-scenario-merge-dialog").open, false, "merge closes on sheet switch");
  get(h, "btn-sheet-scenario-merge-ok").click();
  await flushAsyncTurns(15);
  assert.deepEqual(layout.whatIfOf(second).scenarios.map((s) => s.name), ["둘째시트"], "stale merge did not merge into the new sheet");

  await act(h, "scenario-manager");
  assert.equal(get(h, "sheet-scenario-dialog").open, true);
  switchModule(h.document, "DOC");
  await flushAsyncTurns(15);
  assert.equal(get(h, "sheet-scenario-dialog").open, false, "manager closes on module switch");
  switchModule(h.document, "SHEET");
  await flushAsyncTurns(10);
});

test("data table dialog drops broken input/answers and closes on sheet switch without writing", async () => {
  const h = await openSheet((body) => {
    if (body.op !== "dataTable") return {};
    if (body.colInput === "A2") return { top: 1, left: 1, rows: 2, cols: 1, values: ["10"] };
    if (body.colInput === "A3") return { top: 1, left: 1, rows: 2, cols: 1, values: [10, 14] };
    return { top: 1, left: 1, rows: 2, cols: 1, values: ["10", "14"] };
  });
  await clearDemo(h);
  await type(h, "A1", "1");
  await type(h, "A2", "5");
  await type(h, "A3", "7");
  await select(h, "A1:B3");
  await act(h, "data-table");
  const before = h.requests.length;
  get(h, "sheet-datatable-col").value = "??";
  await press(h, "btn-sheet-datatable-ok");
  assert.equal(h.requests.length, before, "broken input cell never reaches the engine");
  assert.match(get(h, "sheet-datatable-status").textContent, /올바르지/);
  get(h, "sheet-datatable-col").value = "B2";
  await press(h, "btn-sheet-datatable-ok");
  assert.equal(get(h, "sheet-datatable-status").textContent, "데이터 테이블: 입력 셀이 결과 칸 안에 있습니다.");
  get(h, "sheet-datatable-col").value = "A3";
  await press(h, "btn-sheet-datatable-ok");
  assert.equal(get(h, "sheet-datatable-dialog").open, true, "a malformed answer leaves the dialog open");
  assert.equal(get(h, "sheet-datatable-status").textContent, "계산하지 못했습니다");
  assert.equal(cellAt(h, "B2").textContent, "", "malformed answer writes nothing");
  get(h, "sheet-datatable-col").value = "A1";
  await press(h, "btn-sheet-datatable-ok");
  assert.equal(get(h, "sheet-datatable-dialog").open, false);
  assert.equal(cellAt(h, "B2").textContent, "10");
  assert.equal(cellAt(h, "B3").textContent, "14");
  const second = await addSecondSheet(h);
  await switchTo(h, "Sheet1");
  await select(h, "A1:B3");
  await act(h, "data-table");
  assert.equal(get(h, "sheet-datatable-dialog").open, true);
  await switchTo(h, second);
  assert.equal(get(h, "sheet-datatable-dialog").open, false, "data table dialog closes on sheet switch");
});

test("goal seek result is dropped when the sheet changes while the search runs", async () => {
  let release;
  let hold = false;
  const h = await createWorkspaceHarness({
    transformHtml: demoHtml,
    tauriInvoke: async (command, args) => {
      if (command === "get_workspace_bootstrap") return JSON.stringify({ platform: "macOS", shortcutModifier: "⌘", sheetSessions: false, openTabs: [] });
      if (command === "evaluate_sheet") {
        const body = JSON.parse(args.payload);
        const b1 = Number(body.cells?.find((c) => c.cell === "B1")?.value ?? 0);
        const answer = () => ({ targetValues: (body.targets || []).map((t) => (t.cell === "A1" ? String(b1 * 3 + 2) : "")) });
        if (!hold || !(body.targets || []).some((t) => t.cell === "A1")) return answer();
        return new Promise((resolve) => { release = () => resolve(answer()); });
      }
      return { status: "ok" };
    },
  });
  switchModule(h.document, "SHEET");
  await flushAsyncTurns();
  await clearDemo(h);
  await type(h, "A1", "=B1*3+2");
  await type(h, "B1", "1");
  await select(h, "A1");
  const second = await addSecondSheet(h);
  await switchTo(h, "Sheet1");
  await select(h, "A1");
  await act(h, "goal-seek");
  get(h, "sheet-goalseek-goal").value = "5";
  get(h, "sheet-goalseek-changing").value = "B1";
  hold = true;
  h.userClick(get(h, "btn-sheet-goalseek-ok"));
  await flushAsyncTurns(5);
  assert.ok(release, "the search is waiting on its evaluation");
  hold = false;
  await switchTo(h, second);
  assert.equal(get(h, "sheet-goalseek-dialog").open, false, "goal seek dialog closes on sheet switch");
  release?.();
  await flushAsyncTurns(30);
  assert.equal(get(h, "sheet-goalseek-result-dialog").open, false, "no result dialog after leaving the sheet");
  assert.equal(cellAt(h, "B1").textContent, "", "the other sheet is never written");
});

test("solver closes on sheet switch and refuses a malformed answer without saving names", async () => {
  const h = await openSheet((body) => {
    if (body.op === "solve") return { status: "optimal", values: "bad", cells: ["A1"] };
    return {};
  });
  await clearDemo(h);
  await select(h, "B1");
  await act(h, "solver");
  get(h, "sheet-solver-objective").value = "B1";
  get(h, "sheet-solver-vars").value = "A1";
  await press(h, "btn-sheet-solver-ok");
  assert.equal(get(h, "sheet-solver-result-dialog").open, false);
  assert.equal(get(h, "sheet-solver-status").textContent, "계산하지 못했습니다");
  assert.equal(cellAt(h, "A1").textContent, "");
  assert.equal(h.host.__CONSORSOFFICE_SHEET_NAMES__.getAll().some((d) => d.name.startsWith("solver_")), false);

  const second = await addSecondSheet(h);
  await switchTo(h, "Sheet1");
  await select(h, "B1");
  await act(h, "solver");
  assert.equal(get(h, "sheet-solver-dialog").open, true);
  await switchTo(h, second);
  assert.equal(get(h, "sheet-solver-dialog").open, false, "solver closes on sheet switch");
  const before = h.requests.length;
  get(h, "btn-sheet-solver-ok").click();
  await flushAsyncTurns(15);
  assert.equal(h.requests.length, before, "a stale solver dialog sends no request");
  assert.equal(h.host.__CONSORSOFFICE_SHEET_NAMES__.getAll().some((d) => d.name.startsWith("solver_")), false);

  await switchTo(h, "Sheet1");
  await act(h, "solver");
  switchModule(h.document, "DOC");
  await flushAsyncTurns(15);
  assert.equal(get(h, "sheet-solver-dialog").open, false, "solver closes on module switch");
  switchModule(h.document, "SHEET");
  await flushAsyncTurns(10);
});

test("data analysis rejects damaged specs before IPC, catches engine failure and closes on switch", async () => {
  let fail = false;
  const h = await openSheet((body) => {
    if (body.op !== "dataAnalysis") return {};
    if (fail) throw new Error("analysis failed");
    return { title: "기술 통계법", rows: [[{ h: "요약" }, { h: "값" }], [{ t: "평균" }, { n: 1 }]] };
  });
  const api = h.host.__CONSORSOFFICE_SHEET_ANALYSIS__;
  const badSpecs = [
    null,
    [],
    { tool: "nope", inputRange: "A1:A4" },
    { tool: "anovaSingle", inputRange: "A1:B4", alpha: "0" },
    { tool: "anovaSingle", inputRange: "A1:B4", alpha: "1" },
    { tool: "anovaSingle", inputRange: "A1:B4", alpha: "0.5", labels: "yes" },
    { tool: "descriptive", inputRange: "A1:A4", confidence: "100" },
    { tool: "movingAverage", inputRange: "A1:A4", interval: "1.5" },
    { tool: "movingAverage", inputRange: "A1:A4", interval: "0" },
    { tool: "exponentialSmoothing", inputRange: "A1:A4", damping: "-0.1" },
    { tool: "exponentialSmoothing", inputRange: "A1:A4", damping: "1.1" },
    { tool: "anovaSingle", inputRange: 5, alpha: "0.05" },
    { tool: "anovaSingle", inputRange: "A1:B4", alpha: "0.05", groupedBy: "up" },
    { tool: "anovaSingle", inputRange: "A1:B4", alpha: "0.05", outputMode: "bogus" },
    { tool: "anovaSingle", inputRange: "A1:B4", alpha: "0.05", chartOutput: "true" },
    { tool: "randomNumber", inputRange: "", randDist: "bogus", randVars: "1", randCount: "2" },
    { tool: "randomNumber", inputRange: "", randDist: "uniform", randVars: "1.5", randCount: "2" },
    { tool: "randomNumber", inputRange: "", randDist: "uniform", randVars: "1", randCount: "2", randSeed: "1.5" },
  ];
  for (const spec of badSpecs) {
    const res = await api.runAnalysis(spec);
    assert.equal(res.ok, false, JSON.stringify(spec));
  }
  assert.equal(h.requests.length, 0, "damaged specs send no IPC request");
  fail = true;
  const failed = await api.runAnalysis({ tool: "descriptive", inputRange: "A1:A4", confidence: "95" });
  assert.equal(failed.ok, false);
  assert.match(failed.error, /analysis failed/);
  fail = false;
  const second = await addSecondSheet(h);
  await switchTo(h, "Sheet1");
  await act(h, "data-analysis");
  assert.equal(get(h, "sheet-analysis-dialog").open, true);
  await switchTo(h, second);
  assert.equal(get(h, "sheet-analysis-dialog").open, false, "data analysis closes on sheet switch");
  await act(h, "data-analysis");
  switchModule(h.document, "DOC");
  await flushAsyncTurns(15);
  assert.equal(get(h, "sheet-analysis-dialog").open, false, "data analysis closes on module switch");
  switchModule(h.document, "SHEET");
  await flushAsyncTurns(10);
});

test("flash fill refuses a malformed answer and writes nothing", async () => {
  const h = await openSheet((body) => {
    if (body.op === "flashFill") return { values: ["Jisoo", 42] };
    return {};
  });
  await clearDemo(h);
  await type(h, "A1", "Kim Minsu");
  await type(h, "A2", "Lee Jisoo");
  await type(h, "A3", "x");
  await type(h, "B1", "Minsu");
  await select(h, "B2");
  await act(h, "flash-fill");
  assert.equal(cellAt(h, "B2").textContent, "", "malformed values are not written");
  assert.equal(cellAt(h, "B3").textContent, "");
  assert.match(h.document.getElementById("status-command-feedback").textContent, /계산하지 못했습니다/);
});
