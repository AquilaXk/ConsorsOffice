import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import {
  boxInsetViolations,
  boxWidthViolations,
  comboCaretViolations,
  labelGapViolations,
  stepperGeometryViolations,
  unitOutsideBoxViolations,
} from "./design-guard.mjs";
import { KNOWN_VACANT_PD_NUMBERS } from "./policy-decisions-contract.mjs";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";

// PD-1067 contract: the reference capture set covers all 13 quick conditional-formatting dialogs.
// Their Korean titles, leads, between separator ("그리고") and date default ("어제") match the captured
// strings/state; the shared control rules stay intact; every quick rule applies and round-trips through
// save/open; the missing help, RefEdit and clear icons are not invented.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI_DIR = path.join(REPO, "crates/consorsoffice-app/ui");
const uiPath = (name) => path.join(UI_DIR, name);
const ui = (name) => readText(uiPath(name));
const INDEX = ui("index.html");
const TOKENS = ui("tokens.css");
const SHELL = ui("shell.css");
const PRESETS = ui("sheet-cf-presets.js");
const QUICK_UI = ui("sheet-cf-quick-ui.js");
const POLICY = readText(path.join(REPO, "docs/policy-decisions.md"));
const WEIGHTS = JSON.parse(readText(path.join(REPO, "scripts/node-test-weights.json")));

const EXPECTED = {
  greater: { title: "보다 큼", lead: "다음 값보다 큰 셀의 서식 지정:", row: "a", defaultField: "sheet-cfq-a" },
  less: { title: "보다 작음", lead: "다음 값보다 작은 셀의 서식 지정:", row: "a", defaultField: "sheet-cfq-a" },
  between: { title: "해당 범위", lead: "다음 값 사이에 있는 셀 서식 지정:", row: "a", defaultField: "sheet-cfq-a" },
  equal: { title: "같음", lead: "다음 값과 같은 셀의 서식 지정:", row: "a", defaultField: "sheet-cfq-a" },
  text: { title: "텍스트 포함", lead: "다음 텍스트를 포함하는 셀의 서식 지정:", row: "text", defaultField: "sheet-cfq-text" },
  date: { title: "발생 날짜", lead: "다음 발생 날짜를 포함하는 셀의 서식 지정:", row: "period", defaultField: "sheet-cfq-period-select" },
  dup: { title: "중복 값", lead: "다음 값을 포함하는 셀의 서식 지정:", row: "unique", defaultField: "sheet-cfq-dup-select" },
  top: { title: "상위 10개 항목", lead: "다음 상위 순위에 속하는 셀의 서식 지정:", row: "n", defaultField: "sheet-cfq-n" },
  "top-percent": { title: "상위 10%", lead: "다음 상위 순위에 속하는 셀의 서식 지정:", row: "n", defaultField: "sheet-cfq-n" },
  bottom: { title: "하위 10개 항목", lead: "다음 하위 순위에 속하는 셀의 서식 지정:", row: "n", defaultField: "sheet-cfq-n" },
  "bottom-percent": { title: "하위 10%", lead: "다음 하위 순위에 속하는 셀의 서식 지정:", row: "n", defaultField: "sheet-cfq-n" },
  above: { title: "평균 초과", lead: "선택한 범위에서 평균 초과인 셀의 서식 지정:", row: "none", defaultField: "sheet-cfq-format-select" },
  below: { title: "평균 미만", lead: "선택한 범위에서 평균 미만인 셀의 서식 지정:", row: "none", defaultField: "sheet-cfq-format-select" },
};

const FIELD_IDS = {
  a: "sheet-cfq-a",
  b: "sheet-cfq-b",
  text: "sheet-cfq-text",
  n: "sheet-cfq-n",
  period: "sheet-cfq-period-select",
  unique: "sheet-cfq-dup-select",
};

function cfqDialogHtml() {
  const start = INDEX.indexOf('<dialog id="sheet-cfq-dialog"');
  assert.ok(start >= 0, "index.html defines #sheet-cfq-dialog");
  const end = INDEX.indexOf("</dialog>", start);
  assert.ok(end > start);
  return INDEX.slice(start, end + "</dialog>".length);
}

const field = (document, id, value) => {
  const el = document.getElementById(id);
  assert.ok(el, id);
  el.value = value;
  el.dispatchEvent({ type: "input", target: el, bubbles: true });
  el.dispatchEvent({ type: "change", target: el, bubbles: true });
  return el;
};

async function quickHarness() {
  const { document } = await createWorkspaceHarness({ module: "SHEET" });
  const win = document.defaultView;
  const rules = win.__CONSORSOFFICE_SHEET_RULES__;
  const createQuick = win.__CONSORSOFFICE_CREATE_SHEET_CF_QUICK_UI__;
  const kit = win.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(document);
  const pushed = [];
  const state = { sheet: "Sheet1", range: "B2:C5", cells: { Sheet1: { B2: { value: "42", formula: "" } } } };
  rules.replaceAll({ Sheet1: { cf: [], dv: [] } });
  const uiCtl = createQuick({
    document,
    kit,
    rules,
    sheetDataStore: state.cells,
    getActiveSheetName: () => state.sheet,
    getRange: () => ({ r1: 2, c1: 2, r2: 5, c2: 3 }),
    selectionBoxes: () => [{ row0: 1, col0: 1, row1: 4, col1: 2 }],
    selectionText: () => state.range,
    commitRules: async () => true,
    beginStep: async () => ({ sheet: state.sheet, before: rules.get(state.sheet) }),
    finishStep: async (step, next) => {
      pushed.push({ step, next });
      rules.set(step.sheet, next);
    },
    isBlocked: async () => false,
    openManager: () => {},
  });
  return { document, win, rules, uiCtl, pushed, state };
}

test("PD-1067 static markup, CSS and presets match the captured Korean quick dialogs and shared rules", () => {
  const html = cfqDialogHtml();
  assert.match(html, /data-cfq-lead>다음 값보다 큰 셀의 서식 지정:<\/label>/);
  assert.match(html, /for="sheet-cfq-format-select">적용할 서식:<\/label>/);
  assert.match(html, /id="sheet-cfq-and"[^>]*hidden>그리고<\/span>/, "between joins values with 그리고");
  assert.match(html, /id="sheet-cfq-period-select"[^>]*aria-label="발생 날짜"/);
  assert.match(html, /id="sheet-cfq-dup-select"[^>]*aria-label="중복 또는 고유"/);
  assert.doesNotMatch(html, /sheet-cfq-sample/, "no sample box in quick dialog");
  assert.match(html, /id="btn-sheet-cfq-help"[^>]*data-icon="dialog-help"/, "PD-1086 adds reusable titlebar help icon");
  assert.match(html, /data-cfq-refedit="sheet-cfq-a"[^>]*data-icon="sheet-refedit"/, "PD-1086 adds RefEdit range-picker icon");
  assert.match(html, /data-cfq-clear="sheet-cfq-a"[^>]*data-icon="input-clear"/, "PD-1086 adds input clear icon");
  assert.doesNotMatch(html, /class="cfp"/, "no 123 preview box in the quick dialog");
  const footerMatch = html.match(/<div class="dialog-footer">([\s\S]*?)<\/div>/);
  assert.ok(footerMatch);
  assert.ok(footerMatch[1].indexOf("취소") >= 0 && footerMatch[1].indexOf("확인") > footerMatch[1].indexOf("취소"), "footer keeps 취소 -> 확인");
  assert.deepEqual(unitOutsideBoxViolations(html), [], "unit suffix sits inside the stepper box");

  assert.match(SHELL, /#sheet-cfq-dialog \{ width: min\(524px, calc\(100vw - 32px\)\); \}/);
  assert.match(SHELL, /#sheet-cfq-dialog \{ overflow: visible; \}/);
  assert.match(SHELL, /#sheet-cfq-dialog \.dialog-body > \.dialog-label\[data-cfq-lead\] \{[^}]*margin-bottom: var\(--label-control-gap-above\);/);
  assert.match(TOKENS, /--label-control-gap-above: var\(--space-5\);/);
  assert.match(SHELL, /#sheet-cfq-dialog\[data-cfq-kind="between"\] \{ width: min\(708px, calc\(100vw - 32px\)\); \}/);
  assert.match(SHELL, /#sheet-cfq-dialog \.sheet-cfq-fmt-row \.custom-select\.dialog-select \{ flex: 1 1 var\(--control-width-lg\); width: var\(--control-width-full\); min-width: var\(--control-width-lg\); \}/);
  assert.doesNotMatch(SHELL, /#sheet-cfq-dialog[^\n]*sheet-cfq-format-select[^\n]*custom-select-option/);
  assert.doesNotMatch(SHELL, /--cfq-(?:opt|bg|fg|bd)-/);
  assert.doesNotMatch(QUICK_UI, /--cfq-(?:bg|fg|bd)-/);

  assert.deepEqual(boxWidthViolations(SHELL, "shell.css", TOKENS), []);
  assert.deepEqual(boxInsetViolations(SHELL, "shell.css", TOKENS, { requireRules: false }), []);
  assert.deepEqual(labelGapViolations(SHELL, TOKENS), []);
  assert.deepEqual(stepperGeometryViolations(SHELL, "shell.css", TOKENS, { requireRules: false }), []);
  assert.deepEqual(comboCaretViolations(SHELL, "shell.css"), []);

  assert.match(PRESETS, /PD-1067/);
  assert.match(PRESETS, /between: cell\("between", "해당 범위", "다음 값 사이에 있는 셀 서식 지정:", \["a", "b"\]\)/);
  for (const [kind, expected] of Object.entries(EXPECTED)) {
    assert.notEqual(expected.title, expected.lead, `${kind} title is not duplicated in its lead`);
  }
});

test("PD-1067 every quick dialog opens with captured wording, defaults, label focus and footer", async () => {
  const { document, rules, uiCtl, pushed } = await quickHarness();
  const dlg = document.getElementById("sheet-cfq-dialog");
  const title = document.getElementById("sheet-cfq-title");
  const lead = document.getElementById("sheet-cfq-lead");
  const fmtLabel = dlg.querySelector('label[for="sheet-cfq-format-select"]');
  const fmtSel = document.getElementById("sheet-cfq-format-select");
  const beforeSnap = JSON.stringify(rules.get("Sheet1"));

  for (const [kind, expected] of Object.entries(EXPECTED)) {
    await uiCtl.run(`quick-${kind}`);
    assert.equal(dlg.open, true, `${kind} opens`);
    assert.equal(dlg.dataset.cfqKind, kind);
    assert.equal(title.textContent, expected.title, `${kind} title`);
    assert.equal(lead.textContent, expected.lead, `${kind} lead`);
    assert.equal(lead.getAttribute("for"), expected.defaultField, `${kind} lead focus target`);
    assert.equal(fmtLabel.textContent, "적용할 서식:", `${kind} format label`);
    assert.deepEqual(Array.from(dlg.querySelectorAll(".dialog-footer button"), (b) => b.textContent.trim()), ["취소", "확인"]);
    assert.equal(fmtSel.value, "red-fill-dark-red", `${kind} format default`);
    assert.deepEqual(Array.from(fmtSel.querySelectorAll("option"), (o) => o.value), [
      "red-fill-dark-red",
      "yellow-fill-dark-yellow",
      "green-fill-dark-green",
      "red-fill",
      "red-text",
      "red-border",
      "custom",
    ]);

    const condRow = dlg.querySelector(".sheet-cfq-cond-row");
    if (expected.row === "none") assert.equal(condRow.hidden, true, `${kind} hides the input row`);
    else {
      assert.equal(condRow.hidden, false, `${kind} shows the input row`);
      const visible = Array.from(dlg.querySelectorAll("[data-cfq-row]")).filter((row) => !row.hidden && !row.closest("[hidden]"));
      assert.deepEqual(visible.map((row) => row.dataset.cfqRow), [expected.row], `${kind} visible input row`);
    }

    if (kind === "between") {
      assert.equal(document.getElementById("sheet-cfq-and").textContent, "그리고");
      assert.equal(document.getElementById("sheet-cfq-and").hidden, false);
      assert.equal(document.getElementById("sheet-cfq-b").hidden, false);
    }
    if (kind === "date") {
      const periodSelect = document.getElementById("sheet-cfq-period-select");
      assert.equal(periodSelect.value, "yesterday", "date default is 어제");
      assert.equal(Array.from(periodSelect.querySelectorAll("option")).find((o) => o.value === periodSelect.value)?.textContent, "어제");
    }
    if (kind === "dup") {
      assert.equal(document.getElementById("sheet-cfq-dup-select").value, "dup", "duplicate default is 중복");
      assert.deepEqual(Array.from(document.getElementById("sheet-cfq-dup-select").querySelectorAll("option"), (o) => o.textContent), ["중복", "고유"]);
    }
    if (expected.row === "n") {
      assert.equal(document.getElementById("sheet-cfq-n").value, "10");
      assert.equal(document.getElementById("sheet-cfq-unit").textContent, kind.endsWith("percent") ? "%" : "개");
      assert.equal(document.getElementById("sheet-cfq-n").max, kind.endsWith("percent") ? "100" : "1000");
    }
    if (kind === "text") assert.equal(document.getElementById("sheet-cfq-text").value, "42", "text dialog takes the active cell text");
    if (["greater", "less", "equal"].includes(kind)) assert.equal(document.getElementById("sheet-cfq-a").value, "42", `${kind} takes the numeric active cell`);

    dlg.querySelector(".dialog-footer [data-dialog-close]").click();
    assert.equal(dlg.open, false);
  }
  assert.equal(JSON.stringify(rules.get("Sheet1")), beforeSnap, "cancel leaves rules unchanged");
  assert.equal(pushed.length, 0);
});

test("PD-1067 every quick rule applies with its fields and round-trips through the save/open payload", async () => {
  const { document, rules, uiCtl, pushed } = await quickHarness();
  const dlg = document.getElementById("sheet-cfq-dialog");
  const dlgOk = document.getElementById("btn-sheet-cfq-ok");
  const inputs = {
    greater: [["sheet-cfq-a", "10"]],
    less: [["sheet-cfq-a", "5"]],
    between: [["sheet-cfq-a", "1"], ["sheet-cfq-b", "9"]],
    equal: [["sheet-cfq-a", "7"]],
    text: [["sheet-cfq-text", "abc"]],
    date: [["sheet-cfq-period-select", "nextMonth"]],
    dup: [["sheet-cfq-dup-select", "unique"]],
    top: [["sheet-cfq-n", "3"]],
    "top-percent": [["sheet-cfq-n", "20"]],
    bottom: [["sheet-cfq-n", "4"]],
    "bottom-percent": [["sheet-cfq-n", "25"]],
    above: [],
    below: [],
  };
  const expected = {
    greater: { t: "cellIs", op: "greaterThan", a: "10", b: "" },
    less: { t: "cellIs", op: "lessThan", a: "5", b: "" },
    between: { t: "cellIs", op: "between", a: "1", b: "9" },
    equal: { t: "cellIs", op: "equal", a: "7", b: "" },
    text: { t: "text", op: "contains", text: "abc" },
    date: { t: "period", period: "nextMonth" },
    dup: { t: "dup", unique: true },
    top: { t: "top", n: 3, percent: false, bottom: false },
    "top-percent": { t: "top", n: 20, percent: true, bottom: false },
    bottom: { t: "top", n: 4, percent: false, bottom: true },
    "bottom-percent": { t: "top", n: 25, percent: true, bottom: true },
    above: { t: "average", above: true, equal: false, std: 0 },
    below: { t: "average", above: false, equal: false, std: 0 },
  };

  for (const kind of Object.keys(EXPECTED)) {
    rules.set("Sheet1", { cf: [], dv: [] });
    pushed.length = 0;
    await uiCtl.run(`quick-${kind}`);
    for (const [id, value] of inputs[kind]) field(document, id, value);
    assert.equal(dlgOk.disabled, false, `${kind} is valid`);
    dlgOk.click();
    await flushAsyncTurns();
    assert.equal(dlg.open, false, `${kind} closes after 확인`);
    assert.equal(pushed.length, 1, `${kind} makes one undo step`);
    const [rule] = rules.get("Sheet1").cf;
    assert.equal(rule.r, "B2:C5");
    for (const [key, value] of Object.entries(expected[kind])) {
      assert.deepEqual(rule[key], value, `${kind}.${key}`);
    }
    assert.equal(rule.bg, "#ffc7ce");
    assert.equal(rule.fg, "#9c0006");
    assert.equal(rule.stop, false);
    assert.equal(rule.fl, 0);
  }

  // Save/open round trip: collect all 13 rules in one sheet and carry them through payload builders.
  rules.set("Sheet1", { cf: [], dv: [] });
  pushed.length = 0;
  const allKinds = Object.keys(EXPECTED);
  // Each accepted rule is inserted at the front of the sheet's cf list, so apply in reverse to keep the map order.
  for (const kind of [...allKinds].reverse()) {
    await uiCtl.run(`quick-${kind}`);
    for (const [id, value] of inputs[kind]) field(document, id, value);
    dlgOk.click();
    await flushAsyncTurns();
  }
  assert.equal(pushed.length, allKinds.length);
  const stored = rules.getAll();
  assert.equal(stored.Sheet1.cf.length, allKinds.length);
  for (let i = 0; i < allKinds.length; i += 1) {
    const kind = allKinds[i];
    for (const [key, value] of Object.entries(expected[kind])) {
      assert.deepEqual(stored.Sheet1.cf[i][key], value, `stored ${kind}.${key}`);
    }
  }
  const payload = JSON.parse(rules.payloadFor("Sheet1"));
  assert.equal(payload.cf.length, allKinds.length);
  assert.deepEqual(payload.cf.map((r) => r.p), Array.from({ length: allKinds.length }, (_, i) => i + 1));

  const roundTripEnv = {};
  for (const name of [
    "sheet-utils.js", "sheet-refs.js", "sheet-look.js", "sheet-hidden-rows.js", "sheet-paste-core.js",
    "file-open.js", "save-payload.js", "sheet-store.js",
  ]) {
    loadUiModule(uiPath(name), roundTripEnv);
  }
  const { buildSheetStore } = roundTripEnv.__CONSORSOFFICE_FILE_OPEN_UTILS__;
  const { buildSheetsPayload } = roundTripEnv.__CONSORSOFFICE_SAVE_PAYLOAD__;
  const { store, rulesBySheet } = buildSheetStore([{ name: "Sheet1", cells: [{ ref: "A1", raw: "1" }], rules: stored.Sheet1 }]);
  assert.deepEqual(rulesBySheet.Sheet1, stored.Sheet1);
  const saved = JSON.parse(JSON.stringify(buildSheetsPayload(["Sheet1"], store, {}, stored, {})));
  assert.deepEqual(saved[0].rules, stored.Sheet1);
  assert.deepEqual(buildSheetStore(saved).rulesBySheet, stored);
});

test("PD-1067 policy decision, weights, and vacant PD numbers 1035~1066 are registered", () => {
  assert.match(POLICY, /^## PD-1067: /m);
  assert.match(POLICY, /- \*\*Decision \(`PD-1067`\)\*\*/);
  assert.match(POLICY, /scripts\/test-webui-sheet-cfq-pd1067\.mjs/);
  assert.ok(Number.isFinite(WEIGHTS["test-webui-sheet-cfq-pd1067.mjs"]) && WEIGHTS["test-webui-sheet-cfq-pd1067.mjs"] >= 1);
  for (let n = 1035; n <= 1066; n += 1) {
    const used = new RegExp(`^## PD-${n}: `, "m").test(POLICY);
    assert.equal(KNOWN_VACANT_PD_NUMBERS.has(n), !used, `PD-${n} vacancy matches its policy section`);
  }
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1035), false, "PD-1035 is used, not vacant");
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1067), false, "PD-1067 is used, not vacant");
});
