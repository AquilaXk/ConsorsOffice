import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { makeFixtureFile, pickFile } from "./test-support/fixture-files.mjs";
import { switchModule } from "./test-support/modules.mjs";

// Sheet data validation contract: every rule kind and its boundary values, the error/prompt state,
// the save and reopen round trip, state isolation across modules and sheets, and the cross references
// between the product code, tests and docs.

const read = (rel) => fs.readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");
const ui = (rel) => read(`crates/consorsoffice-app/ui/${rel}`);

function field(document, id, value) {
  const el = document.getElementById(id);
  assert.ok(el, id);
  if (typeof value === "boolean") el.checked = value;
  else el.value = value;
  return el;
}

function choose(document, id, value) {
  const el = field(document, id, value);
  el.dispatchEvent({ type: "change", target: el, bubbles: true });
  return el;
}

async function dialogHarness(validateEntry) {
  const harness = await createWorkspaceHarness();
  const { document } = harness;
  const win = document.defaultView;
  const pushed = [];
  const calls = [];
  const rulesUi = win.__CONSORSOFFICE_CREATE_SHEET_RULES_UI__({
    document,
    sheetDataStore: {},
    sheetRowCounts: {},
    getActiveSheetName: () => "Sheet1",
    getRange: () => ({ r1: 2, c1: 2, r2: 5, c2: 3 }),
    isFormulaStr: (text) => String(text).startsWith("="),
    sheetStoreHelpers: {
      validateEntry: async (sheet, cell, text) => {
        calls.push([sheet, cell, text]);
        return validateEntry ? validateEntry(sheet, cell, text) : { ok: true };
      },
      callSheetAction: async () => ({}),
    },
    enqueueWorkspaceHistoryOp: (fn) => fn(),
    drainInFlightSheetWork: async () => {},
    sheetHistory: { begin: () => ({ snapshot: true }), commit: (change) => pushed.push(change) },
    flushFocusedSheetCellBeforeSwitch: async () => {},
    performSwitchSheetTabAsync: async () => {},
    applyCellEdits: async () => true,
    readTdValue: (td) => td.textContent,
  });
  return { ...harness, win, rules: win.__CONSORSOFFICE_SHEET_RULES__, rulesUi, pushed, calls };
}

const pick = (obj, keys) => Object.fromEntries(keys.map((key) => [key, obj[key]]));

test("every data validation kind keeps its own fields through the dialog and the boundary forms refuse damaged input", async () => {
  const { rulesUi, rules, document, userClick, pushed } = await dialogHarness();
  const apply = async (type, values) => {
    rulesUi.openDataValidationDialog();
    field(document, "sheet-dv-range", "B2:C5");
    choose(document, "sheet-dv-type-select", type);
    if (values.op !== undefined) choose(document, "sheet-dv-cmp-select", values.op);
    if (values.a !== undefined) field(document, "sheet-dv-a", values.a);
    if (values.b !== undefined) field(document, "sheet-dv-b", values.b);
    if (values.list !== undefined) field(document, "sheet-dv-list", values.list);
    if (values.on !== undefined) field(document, "sheet-dv-on", values.on);
    if (values.off !== undefined) field(document, "sheet-dv-off", values.off);
    if (values.drop !== undefined) field(document, "sheet-dv-drop", values.drop);
    if (values.blank !== undefined) field(document, "sheet-dv-blank", values.blank);
    userClick(document.getElementById("btn-sheet-dv-apply"));
    await flushAsyncTurns();
    return rules.get("Sheet1").dv[0];
  };
  const cases = [
    ["whole", { op: "between", a: "1", b: "10" }, { t: "whole", op: "between", a: "1", b: "10" }],
    ["decimal", { op: "notBetween", a: "-0.5", b: "0.5" }, { t: "decimal", op: "notBetween", a: "-0.5", b: "0.5" }],
    ["list", { list: "가, 나", drop: false }, { t: "list", op: "between", a: "가, 나", b: "", drop: false }],
    ["listMultiple", { list: "=Sheet1!$D$1:$D$3" }, { t: "listMultiple", op: "between", a: "=Sheet1!$D$1:$D$3", b: "" }],
    ["checkbox", { on: "완료", off: "미완료" }, { t: "checkbox", op: "between", a: "완료", b: "미완료" }],
    ["date", { op: "between", a: "2026-01-01", b: "2026-12-31" }, { t: "date", op: "between", a: "2026-01-01", b: "2026-12-31" }],
    ["time", { op: "greaterThanOrEqual", a: "09:00", b: "" }, { t: "time", op: "greaterThanOrEqual", a: "09:00", b: "" }],
    ["textLength", { op: "lessThanOrEqual", a: "5", b: "" }, { t: "textLength", op: "lessThanOrEqual", a: "5", b: "" }],
    ["custom", { a: "=AND(B2>0,B2<10)", b: "" }, { t: "custom", a: "AND(B2>0,B2<10)", b: "" }],
  ];
  for (const [type, values, want] of cases) {
    rules.replaceAll({});
    const rule = await apply(type, values);
    assert.deepEqual(pick(rule, Object.keys(want)), want, type);
    assert.equal(rule.r, "B2:C5", type);
    assert.equal(rule.alert, "stop", type);
    assert.equal(rule.showErr, true, type);
    assert.equal(document.getElementById("sheet-dv-dialog").open, false, type);
  }
  assert.equal(pushed.length, cases.length, "one undo step per applied rule");

  // A full rule comes back into the form with all fields.
  rules.replaceAll({});
  const full = {
    r: "B2:C5", t: "checkbox", op: "between", a: "예", b: "아니오", blank: false, drop: false,
    alert: "information", showErr: false, errTitle: "제목", err: "메시지", showPrompt: true, promptTitle: "안내", prompt: "선택",
  };
  rules.set("Sheet1", { cf: [], dv: [full] });
  rulesUi.openDataValidationDialog();
  assert.equal(document.getElementById("sheet-dv-range").value, "B2:C5");
  assert.equal(document.getElementById("sheet-dv-type-select").value, "checkbox");
  assert.deepEqual(
    [
      document.getElementById("sheet-dv-on").value, document.getElementById("sheet-dv-off").value,
      document.getElementById("sheet-dv-blank").checked, document.getElementById("sheet-dv-drop").checked,
      document.getElementById("sheet-dv-alert-select").value, document.getElementById("sheet-dv-show-error").checked,
      document.getElementById("sheet-dv-err-title").value, document.getElementById("sheet-dv-err").value,
      document.getElementById("sheet-dv-show-prompt").checked, document.getElementById("sheet-dv-prompt-title").value,
      document.getElementById("sheet-dv-prompt").value,
    ],
    ["예", "아니오", false, false, "information", false, "제목", "메시지", true, "안내", "선택"],
  );
  userClick(document.getElementById("btn-sheet-dv-apply"));
  await flushAsyncTurns();
  assert.deepEqual(rules.get("Sheet1").dv[0], full);

  // The last cell of the sheet is in range; the cells just past each edge are not.
  rules.set("Sheet1", { cf: [], dv: [{ ...full, r: "XFD1048576" }] });
  assert.ok(rules.validationAt("Sheet1", "XFD1048576"));
  assert.equal(rules.validationAt("Sheet1", "XFE1"), null);
  assert.equal(rules.validationAt("Sheet1", "A1048577"), null);
  assert.equal(rules.parseRanges("XFE1"), null);
  assert.equal(rules.parseRanges("A0"), null);

  // Damaged or empty form input is explained on the setting pane and never stored.
  rules.replaceAll({});
  rulesUi.openDataValidationDialog();
  const refused = async (setValues, pattern) => {
    field(document, "sheet-dv-range", "B2:C5");
    choose(document, "sheet-dv-type-select", "whole");
    field(document, "sheet-dv-cmp-select", "between");
    field(document, "sheet-dv-a", "1");
    field(document, "sheet-dv-b", "10");
    setValues();
    userClick(document.getElementById("btn-sheet-dv-apply"));
    await flushAsyncTurns();
    assert.match(document.getElementById("sheet-dv-status").textContent, pattern);
    assert.equal(rules.hasAny(), false);
    assert.equal(document.getElementById("sheet-dv-dialog").open, true);
    const shown = [...document.querySelectorAll("#sheet-dv-dialog [data-dv-pane]")].filter((p) => !p.hidden).map((p) => p.dataset.dvPane);
    assert.deepEqual(shown, ["setting"]);
  };
  await refused(() => field(document, "sheet-dv-range", "not a range"), /적용 범위/);
  await refused(() => field(document, "sheet-dv-a", ""), /값을 입력하세요/);
  await refused(() => field(document, "sheet-dv-b", ""), /끝 값을 입력하세요/);
  await refused(() => {
    choose(document, "sheet-dv-type-select", "list");
    field(document, "sheet-dv-list", "   ");
  }, /목록 항목/);
  await refused(() => {
    choose(document, "sheet-dv-type-select", "checkbox");
    field(document, "sheet-dv-on", "");
    field(document, "sheet-dv-off", "true");
  }, /선택 값과 해제 값이 같음/);
  await refused(() => {
    choose(document, "sheet-dv-type-select", "checkbox");
    field(document, "sheet-dv-on", "완료");
    field(document, "sheet-dv-off", " 완료 ");
  }, /선택 값과 해제 값이 같음/);
  document.getElementById("sheet-dv-dialog").close?.();
  rules.replaceAll({});
});

test("the entry gate separates stop, warning, information and silent alerts and checks only changed entries", async () => {
  const verdicts = {
    stop: { ok: false, alert: "stop", title: "제한", message: "안 됩니다", show: true },
    warn: { ok: false, alert: "warning", title: "", message: "", show: true },
    info: { ok: false, alert: "information", title: "안내", message: "참고하세요", show: true },
    infoDefault: { ok: false, alert: "information", title: "", message: "", show: true },
    quiet: { ok: false, alert: "stop", title: "", message: "", show: false },
  };
  const { rulesUi, rules, document, userClick, calls } = await dialogHarness((_sheet, _cell, text) => verdicts[text]);
  rules.set("Sheet1", { cf: [], dv: [{ r: "B2", t: "whole", op: "between", a: "1", b: "2", alert: "stop", showErr: true }] });
  const td = document.createElement("td");
  td.dataset.cell = "B2";
  const st = { sheetName: "Sheet1", userEdited: true, initialText: "1" };
  const ask = (text) => {
    td.textContent = text;
    return rulesUi.gateEntry(td, st);
  };

  const stopped = ask("stop");
  await flushAsyncTurns();
  assert.equal(document.getElementById("sheet-dv-alert-dialog").open, true);
  assert.equal(document.getElementById("sheet-dv-alert-title").textContent, "제한");
  assert.equal(document.getElementById("sheet-dv-alert-message").textContent, "안 됩니다");
  assert.equal(document.getElementById("btn-sheet-dv-alert-cancel").hidden, true);
  userClick(document.getElementById("btn-sheet-dv-alert-ok"));
  assert.equal(await stopped, false);

  const warned = ask("warn");
  await flushAsyncTurns();
  assert.equal(document.getElementById("btn-sheet-dv-alert-cancel").hidden, false);
  assert.match(document.getElementById("sheet-dv-alert-message").textContent, /입력한 값이 이 셀에 설정된 제한.*\n계속하시겠습니까\?/s);
  userClick(document.getElementById("btn-sheet-dv-alert-ok"));
  assert.equal(await warned, true, "continuing after a warning commits");

  const declined = ask("warn");
  await flushAsyncTurns();
  userClick(document.getElementById("btn-sheet-dv-alert-cancel"));
  assert.equal(await declined, false);

  // Information tells the user and lets the entry commit; it has no cancel choice.
  const informed = ask("info");
  await flushAsyncTurns();
  assert.equal(document.getElementById("sheet-dv-alert-title").textContent, "안내");
  assert.equal(document.getElementById("sheet-dv-alert-message").textContent, "참고하세요");
  assert.equal(document.getElementById("btn-sheet-dv-alert-cancel").hidden, true);
  userClick(document.getElementById("btn-sheet-dv-alert-ok"));
  assert.equal(await informed, true);

  const infoDefault = ask("infoDefault");
  await flushAsyncTurns();
  assert.equal(document.getElementById("sheet-dv-alert-title").textContent, "확인");
  assert.match(document.getElementById("sheet-dv-alert-message").textContent, /^입력한 값이 이 셀에 설정된 제한/);
  assert.equal(document.getElementById("btn-sheet-dv-alert-cancel").hidden, true);
  userClick(document.getElementById("btn-sheet-dv-alert-ok"));
  assert.equal(await infoDefault, true);

  assert.equal(await ask("quiet"), true, "showError=false accepts silently");
  assert.equal(document.getElementById("sheet-dv-alert-dialog").open, false);

  // Cells with no check needed never call the engine.
  const before = calls.length;
  td.textContent = "";
  assert.equal(rulesUi.gateEntry(td, st), null);
  td.textContent = "=A1";
  assert.equal(rulesUi.gateEntry(td, st), null);
  td.textContent = "3";
  assert.equal(rulesUi.gateEntry(td, { ...st, userEdited: false, initialText: "3" }), null);
  assert.equal(rulesUi.gateEntry(td, { ...st, sheetName: "Other" }), null);
  td.dataset.cell = "C9";
  assert.equal(rulesUi.gateEntry(td, st), null);
  assert.equal(calls.length, before);
  rules.replaceAll({});
});

test("validateEntry forwards the value and treats damaged or expired answers as unknown", async () => {
  const calls = [];
  let validateReply = null;
  const engine = {
    async invokeIpc(command, payload) {
      const body = JSON.parse(payload);
      calls.push({ command, body });
      if (body.sessionAction === "open") return { session: "s1" };
      if (body.sessionAction === "apply") return { session: "s1", changed: [], circular: false };
      if (body.sessionAction === "rules") return { session: "s1", sheet: body.sheet, cf: { pal: [], w: "" } };
      if (body.sessionAction === "validate") {
        if (typeof validateReply === "function") return validateReply(body);
        return validateReply;
      }
      if (body.sessionAction === "close") return { closed: true };
      throw new Error("unexpected " + command);
    },
  };
  const harness = await createWorkspaceHarness();
  const store = harness.document.defaultView.__CONSORSOFFICE_CREATE_SHEET_STORE__({
    invokeIpc: engine.invokeIpc,
    normalizeFormattedNumericCell: (value) => value,
    tokenizeFormulaStringLiterals: () => [],
  });
  store.enableSheetSessions(true);
  const rules = harness.document.defaultView.__CONSORSOFFICE_SHEET_RULES__;
  rules.set("Sheet1", { cf: [], dv: [{ r: "B2", t: "whole", op: "between", a: "1", b: "2" }] });
  await store.evaluateLiveFormulaTargets({ Sheet1: {} }, "Sheet1");
  const rulesCall = calls.find((c) => c.body.sessionAction === "rules");
  assert.ok(rulesCall);
  assert.equal(rulesCall.body.rules.dv[0].t, "whole");
  assert.equal(typeof rulesCall.body.rules.today, "number");

  validateReply = { ok: false, alert: "stop", title: "t", message: "m", show: true };
  assert.deepEqual(await store.validateEntry("Sheet1", "B2", 7), validateReply);
  const last = calls.filter((c) => c.body.sessionAction === "validate").at(-1).body;
  assert.deepEqual(pick(last, ["session", "sheet", "cell", "value"]), { session: "s1", sheet: "Sheet1", cell: "B2", value: "7" });
  for (const damaged of [{ ok: "yes" }, { ok: false, expired: true }, null, {}]) {
    validateReply = damaged;
    assert.equal(await store.validateEntry("Sheet1", "B2", "x"), null, JSON.stringify(damaged));
  }
  validateReply = () => {
    throw new Error("transport");
  };
  assert.equal(await store.validateEntry("Sheet1", "B2", "x"), null);
  rules.replaceAll({});
});

const ROUND_RULES = {
  표1: {
    cf: [],
    dv: [
      { r: "B2:B9", t: "whole", op: "between", a: "1", b: "10", blank: false, drop: true, alert: "warning", showErr: true, errTitle: "범위", err: "1~10", showPrompt: true, promptTitle: "정수", prompt: "1~10 사이" },
      { r: "C2:C9", t: "decimal", op: "greaterThan", a: "0", b: "", blank: true, drop: true, alert: "information", showErr: false, errTitle: "", err: "", showPrompt: false, promptTitle: "", prompt: "" },
      { r: "D2:D9", t: "list", op: "between", a: "가,나,다", b: "", blank: true, drop: false, alert: "stop", showErr: true, errTitle: "", err: "", showPrompt: false, promptTitle: "", prompt: "" },
      { r: "E2:E9", t: "listMultiple", op: "between", a: "사과,배", b: "", blank: true, drop: true, alert: "stop", showErr: true, errTitle: "", err: "", showPrompt: false, promptTitle: "", prompt: "" },
      { r: "F2", t: "checkbox", op: "between", a: "완료", b: "미완료", blank: true, drop: true, alert: "stop", showErr: true, errTitle: "", err: "", showPrompt: false, promptTitle: "", prompt: "" },
      { r: "G2", t: "date", op: "between", a: "2026-01-01", b: "2026-12-31", blank: true, drop: true, alert: "stop", showErr: true, errTitle: "", err: "", showPrompt: false, promptTitle: "", prompt: "" },
      { r: "H2", t: "time", op: "between", a: "09:00", b: "18:00", blank: true, drop: true, alert: "stop", showErr: true, errTitle: "", err: "", showPrompt: false, promptTitle: "", prompt: "" },
      { r: "I2", t: "textLength", op: "lessThanOrEqual", a: "5", b: "", blank: true, drop: true, alert: "stop", showErr: true, errTitle: "", err: "", showPrompt: false, promptTitle: "", prompt: "" },
      { r: "J2", t: "custom", op: "between", a: "AND(J2>0,J2<10)", b: "", blank: true, drop: true, alert: "stop", showErr: true, errTitle: "", err: "", showPrompt: false, promptTitle: "", prompt: "" },
    ],
  },
  표2: {
    cf: [],
    dv: [{ r: "A1", t: "whole", op: "equal", a: "1", b: "", blank: true, drop: true, alert: "stop", showErr: true, errTitle: "", err: "", showPrompt: false, promptTitle: "", prompt: "" }],
  },
};

const MODEL = {
  sheets: [
    { name: "표1", cells: [{ ref: "A1", raw: "1" }], rules: ROUND_RULES["표1"] },
    { name: "표2", cells: [{ ref: "A1", raw: "1" }], rules: ROUND_RULES["표2"] },
  ],
};

async function sheetHarness() {
  const harness = await createWorkspaceHarness();
  switchModule(harness.document, "SHEET");
  await flushAsyncTurns();
  await pickFile(harness.document, makeFixtureFile("검사.xlsx", MODEL));
  await flushAsyncTurns(10);
  return { ...harness, rules: harness.host.__CONSORSOFFICE_SHEET_RULES__ };
}

test("rules survive the save payload and reopen per sheet with every field, and empty sheets omit rules", async () => {
  const h = await sheetHarness();
  const rules = h.rules;
  assert.deepEqual(rules.getAll(), ROUND_RULES);
  assert.deepEqual(rules.get("표1").dv.map((d) => [d.r, d.t]), ROUND_RULES["표1"].dv.map((d) => [d.r, d.t]));
  assert.equal(rules.validationAt("표2", "A1").t, "whole");
  assert.equal(rules.validationAt("표2", "B1"), null);
  const payloadFor1 = JSON.parse(rules.payloadFor("표1"));
  assert.deepEqual(payloadFor1.dv, ROUND_RULES["표1"].dv);
  assert.equal(Array.isArray(JSON.parse(rules.payloadFor("표2")).dv), true);
  assert.equal(JSON.parse(rules.payloadFor("표2")).dv.length, 1);

  const saveApi = h.host.__CONSORSOFFICE_SAVE_PAYLOAD__;
  const saved = saveApi.buildSheetsPayload(["표1", "표2", "빈"], { 표1: {}, 표2: {}, 빈: {} }, {}, rules.getAll(), {});
  assert.equal(saved[0].rules.dv.length, ROUND_RULES["표1"].dv.length);
  assert.deepEqual(saved[0].rules, ROUND_RULES["표1"]);
  assert.deepEqual(saved[1].rules, ROUND_RULES["표2"]);
  assert.equal(saved[2].rules, undefined);

  // Save output is the same shape the open pipeline reads, so reopening it restores the rules.
  await pickFile(h.document, makeFixtureFile("다시.xlsx", { sheets: saved }), 60);
  await flushAsyncTurns(10);
  assert.deepEqual(rules.getAll(), ROUND_RULES);
  rules.replaceAll({});
  assert.deepEqual(rules.getAll(), {});
});

async function twoSheetHarness() {
  const harness = await createWorkspaceHarness();
  switchModule(harness.document, "SHEET");
  await flushAsyncTurns();
  await pickFile(
    harness.document,
    makeFixtureFile("전환.xlsx", {
      sheets: [
        { name: "표1", cells: [{ ref: "A1", raw: "1" }, { ref: "C2", raw: "가" }, { ref: "D2", raw: "1" }, { ref: "E2", raw: "가" }] },
        { name: "표2", cells: [{ ref: "A1", raw: "2" }, { ref: "C2", raw: "X" }] },
      ],
    }),
  );
  await flushAsyncTurns(10);
  const rules = harness.host.__CONSORSOFFICE_SHEET_RULES__;
  rules.set("표1", {
    cf: [],
    dv: [
      { r: "C2:C4", t: "listMultiple", a: "가,나,다", drop: true, showPrompt: true, promptTitle: "분류", prompt: "고르세요" },
      { r: "D2:D4", t: "whole", op: "between", a: "1", b: "2", showPrompt: true, promptTitle: "수", prompt: "1~2" },
      { r: "E2:E4", t: "list", a: "가,나", drop: false, showPrompt: true, promptTitle: "", prompt: "숨김 목록" },
    ],
  });
  rules.set("표2", { cf: [], dv: [{ r: "C2:C4", t: "listMultiple", a: "라,마,바", drop: true }] });
  await flushAsyncTurns(12);
  return { ...harness, rules };
}

const cellOf = (document, ref) => document.querySelector(`#pane-sheet td[data-cell="${ref}"]`);
const feedback = (document) => document.getElementById("status-command-feedback").textContent;

test("prompts follow every rule with a prompt, and moving to a cell without one clears the prompt", async () => {
  const h = await twoSheetHarness();
  const d = h.document;
  const button = () => d.getElementById("sheet-dv-dropdown-btn");
  cellOf(d, "C2").getBoundingClientRect = () => ({ left: 0, right: 100, top: 0, bottom: 24, width: 100, height: 24 });
  cellOf(d, "C2").focus();
  await flushAsyncTurns(8);
  assert.equal(feedback(d), "분류: 고르세요");
  assert.equal(button().hidden, false);

  // Non-list and no-dropdown rules still show their prompt, with no arrow.
  cellOf(d, "D2").focus();
  await flushAsyncTurns(6);
  assert.equal(feedback(d), "수: 1~2");
  assert.equal(button().hidden, true);

  cellOf(d, "E2").focus();
  await flushAsyncTurns(6);
  assert.equal(feedback(d), "숨김 목록");
  assert.equal(button().hidden, true);

  cellOf(d, "A1").focus();
  await flushAsyncTurns(6);
  assert.equal(feedback(d), "", "a cell outside every rule clears the rule prompt");
  assert.equal(button().hidden, true);
  h.rules.replaceAll({});
});

test("sheet and module switches close the list menu and keep each sheet's items and arrow state separate", async () => {
  const h = await twoSheetHarness();
  const d = h.document;
  const button = () => d.getElementById("sheet-dv-dropdown-btn");
  const menu = () => d.getElementById("sheet-dv-dropdown-menu");
  const items = () => [...menu().querySelectorAll("li")].map((li) => li.dataset.value);
  const focusCell = async (ref) => {
    cellOf(d, ref).getBoundingClientRect = () => ({ left: 0, right: 100, top: 0, bottom: 24, width: 100, height: 24 });
    cellOf(d, ref).focus();
    await flushAsyncTurns(8);
  };
  await focusCell("C2");
  assert.equal(button().hidden, false);
  assert.equal(menu().hidden, true);
  button().getBoundingClientRect = () => ({ left: 80, right: 98, top: 3, bottom: 21 });
  h.userClick(button());
  assert.equal(menu().hidden, false);
  assert.deepEqual(items(), ["가", "나", "다"]);

  // Switching sheets closes the old sheet's menu; reopening shows the new sheet's items.
  const tab2 = d.querySelector('#sheet-tab-bar .sheet-tab-btn[data-sheet-tab="표2"]');
  assert.ok(tab2);
  h.userClick(tab2);
  await flushAsyncTurns(20);
  assert.equal(d.querySelector("#sheet-tab-bar .sheet-tab-btn.active").dataset.sheetTab, "표2");
  assert.equal(menu().hidden, true, "the old sheet's menu closes on a sheet switch");
  assert.equal(button().hidden, false, "the new sheet's list rule still has its arrow");
  h.userClick(button());
  assert.equal(menu().hidden, false);
  assert.deepEqual(items(), ["라", "마", "바"]);

  // Leaving the sheet module hides the arrow and the menu; coming back restores the arrow closed.
  switchModule(d, "DOC");
  await flushAsyncTurns(10);
  assert.equal(button().hidden, true);
  assert.equal(menu().hidden, true);
  switchModule(d, "SHEET");
  await flushAsyncTurns(10);
  assert.equal(button().hidden, false);
  assert.equal(menu().hidden, true);

  // Switching away from the sheet keeps the rules of every sheet intact.
  assert.equal(h.rules.getAll().표1.dv.length, 3);
  assert.equal(h.rules.getAll().표2.dv.length, 1);
  h.rules.replaceAll({});
});

test("damaged rule ranges stay isolated and never throw while lookup or payload runs", async () => {
  const h = await sheetHarness();
  const rules = h.rules;
  rules.replaceAll({});
  rules.set("Sheet1", { cf: [], dv: [{ r: "not a range", t: "whole", a: "1" }, { r: "B2", t: "list", a: "=Broken!A1:A2" }] });
  assert.equal(rules.validationAt("Sheet1", "B2").t, "list");
  assert.equal(rules.validationAt("Sheet1", "C3"), null);
  assert.deepEqual(rules.listItems("Sheet1", { r: "not a range", t: "list", a: "=A1:A2" }), []);
  const payload = JSON.parse(rules.payloadFor("Sheet1"));
  assert.equal(payload.dv.length, 2);
  assert.equal(rules.getAll().Sheet1.dv[0].r, "not a range");
  assert.deepEqual(rules.getAll(), { Sheet1: rules.getAll().Sheet1 });
  rules.set("Sheet1", { cf: null, dv: null });
  assert.equal(rules.hasAny(), false);
  rules.replaceAll({ Sheet1: { cf: null, dv: [] }, Sheet2: { cf: [], dv: [] } });
  assert.equal(rules.hasAny(), false);
  assert.deepEqual(rules.getAll(), {});
});

test("data validation kinds, alert names and docs cross references match the engine and source", () => {
  const rustRules = read("crates/consorsoffice-formats/src/sheet_rules.rs");
  const namesBlock = rustRules.slice(rustRules.indexOf("const NAMES: [(DvKind"), rustRules.indexOf("];", rustRules.indexOf("const NAMES: [(DvKind")));
  const rustKinds = [...namesBlock.matchAll(/\(DvKind::\w+, "([^"]+)"\)/g)].map((m) => m[1]);
  const html = ui("index.html");
  const typeSelect = html.slice(html.indexOf('id="sheet-dv-type-select"'), html.indexOf("</select>", html.indexOf('id="sheet-dv-type-select"')));
  const uiKinds = [...typeSelect.matchAll(/<option value="([^"]+)"/g)].map((m) => m[1]);
  const order = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  assert.deepEqual([...uiKinds].sort(order), [...rustKinds].sort(order), "the dialog can edit every engine rule kind once");
  assert.equal(new Set(uiKinds).size, uiKinds.length);

  const alertSelect = html.slice(html.indexOf('id="sheet-dv-alert-select"'), html.indexOf("</select>", html.indexOf('id="sheet-dv-alert-select"')));
  const uiAlerts = [...alertSelect.matchAll(/<option value="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(uiAlerts, ["stop", "warning", "information"]);
  for (const alert of uiAlerts) {
    assert.ok(html.includes(`data-dv-alert-icon="${alert}"`), alert);
  }

  const parity = read("docs/parity/sheet.md");
  const dvRow = parity.split("\n").find((line) => line.startsWith("| 데이터 ▸ 데이터 도구 | 데이터 유효성 검사"));
  assert.ok(dvRow, "the parity table has the data validation command row");
  for (const file of ["ui/sheet-rules-ui.js", "ui/sheet-dv-widgets.js"]) {
    assert.ok(dvRow.includes(file), file);
    assert.ok(fs.existsSync(new URL(`../crates/consorsoffice-app/${file}`, import.meta.url)), file);
  }

  const support = read("docs/format-support.md").split("\n");
  const xlsxRow = support.find((line) => line.startsWith("| XLSX |"));
  const xlsRow = support.find((line) => line.startsWith("| XLS |"));
  const odsRow = support.find((line) => line.startsWith("| ODS |"));
  assert.match(xlsxRow, /조건부 서식·유효성/);
  assert.match(xlsxRow, /확인란·다중 선택 목록/);
  assert.match(xlsRow, /조건부 서식/);
  assert.match(xlsRow, /데이터 유효성/);
  assert.match(xlsRow, /저장하지 않았다고 알림/);
  assert.match(odsRow, /데이터 유효성/);
  assert.match(odsRow, /확인란·다중 선택 목록/);
  const xlsSource = read("crates/consorsoffice-app/src/convert_structured_encode.rs");
  assert.ok(xlsSource.includes("조건부 서식 {cf_rules}개는 XLS에 저장하지 않았습니다."));
  assert.ok(xlsSource.includes("데이터 유효성 규칙 {dv_rules}개는 XLS에 저장하지 않았습니다."));

  const policy = read("docs/policy-decisions.md");
  for (const heading of ["## PD-171.", "## PD-204.", "## PD-382 ", "## PD-594:", "## PD-895:"]) {
    assert.equal(policy.split(heading).length - 1, 1, heading);
  }
  const pd204 = policy.split(/\r?\n(?=## PD-)/).find((block) => block.startsWith("## PD-204."));
  assert.match(pd204, /두 값이 같으면 대화상자가 거부합니다/);
  const pd780 = policy.slice(policy.lastIndexOf("## PD-895:"));
  for (const token of [
    "ui/sheet-dv-widgets.js", "ui/sheet-rules-ui.js", "ui/ribbon-history.js", "ui/sheet-controller.js",
    "ui/sheet-tabs.js", "scripts/test-webui-sheet-data-validation-contract.mjs",
  ]) {
    assert.ok(pd780.includes(token), token);
  }
  const pd780Section = policy.slice(policy.lastIndexOf("## PD-895:"));
  for (const file of [
    "crates/consorsoffice-app/ui/sheet-dv-widgets.js",
    "crates/consorsoffice-app/ui/sheet-rules-ui.js",
    "crates/consorsoffice-app/ui/sheet-controller.js",
    "crates/consorsoffice-app/ui/ribbon-history.js",
    "crates/consorsoffice-app/ui/sheet-tabs.js",
    "scripts/test-webui-sheet-data-validation-contract.mjs",
  ]) {
    assert.ok(pd780Section.includes(file), file);
  }
  assert.doesNotMatch(ui("sheet-tabs.js"), /listNoArrow/);
});
