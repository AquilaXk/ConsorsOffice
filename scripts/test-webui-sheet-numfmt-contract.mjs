import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createWebUiDom, createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { makeFixtureFile, pickFile } from "./test-support/fixture-files.mjs";
import { switchModule } from "./test-support/modules.mjs";

// Cell number format contracts (PD-945): code bounds, malformed builder/planner inputs, sanitized
// engine answers, style payload bounds, and dialog state isolation across async previews.

const UI = (name) => fileURLToPath(new URL("../crates/consorsoffice-app/ui/" + name, import.meta.url));
const N = loadUiModule(UI("sheet-numfmt.js"), {}).__CONSORSOFFICE_SHEET_NUMFMT__;

test("code bounds match the engine limits for sections, control characters and types", () => {
  assert.equal(N.codeWithinBounds("0.00;[Red]-0.00;0;@"), true);
  assert.equal(N.codeWithinBounds('"a;b;c;d;e"0'), true);
  assert.equal(N.codeWithinBounds("0\\;0"), true, "escaped semicolon is literal");
  assert.equal(N.codeWithinBounds("0;0;0;0;0"), false, "five sections are refused");
  assert.equal(N.codeWithinBounds("0\u00850"), false, "C1 control characters are refused");
  assert.equal(N.codeWithinBounds("0\u007f0"), false, "DEL is refused");
  assert.equal(N.codeWithinBounds("0\u00000"), false, "NUL is refused");
  assert.equal(N.codeWithinBounds(""), false, "an empty code is not a custom format");
  assert.equal(N.codeWithinBounds(null), false);
  assert.equal(N.codeWithinBounds({ toString: () => "0" }), false);
  assert.equal(N.codeWithinBounds("0".repeat(256)), false);
  assert.equal(N.codeWithinBounds("0".repeat(255)), true);
  assert.equal(N.codeWithinBounds("가".repeat(86)), false, "UTF-8 byte length counts Korean text");
  assert.equal(N.codeWithinBounds("가".repeat(85)), true);
  for (const preset of N.PRESETS) assert.equal(N.codeWithinBounds(preset.code), preset.id !== "general", preset.id);
});

test("builder and decimal planner reject damaged values instead of emitting invalid codes", () => {
  assert.equal(N.currencyFormat('"', 2), "");
  assert.equal(N.currencyFormat("$", -1), "");
  assert.equal(N.currencyFormat("$", 2.5), "");
  assert.equal(N.currencyFormat("$", Infinity), "");
  assert.equal(N.currencyFormat("$", 31), "");
  assert.equal(N.buildCode("number", { decimals: NaN }), "");
  assert.equal(N.buildCode("number", { decimals: Infinity }), "");
  assert.equal(N.buildCode("number", { decimals: 31 }), "");
  assert.equal(N.buildCode("number", { decimals: -1 }), "");
  assert.equal(N.buildCode("number", { negative: "evil" }), "");
  assert.equal(N.buildCode("currency", { symbol: '"x"' }), "");
  assert.equal(N.buildCode("number", "bad"), "");
  assert.equal(N.buildCode("unknown", { code: "0.00" }), "");
  assert.equal(N.setPatternDecimal("0.00", NaN), "0.00");
  assert.equal(N.setPatternDecimal("0.00", Infinity), "0.00");
  assert.equal(N.setPatternDecimal(123, 2), "");
  assert.equal(N.decimalsOf(123, 2), 2);
  assert.equal(N.patternKind(123), "general");
  const cells = [{ code: "", raw: "3.14159" }, null, { code: 12, raw: "1" }, { code: "0.00", raw: "2" }];
  assert.deepEqual(N.planDecimalChange(cells, NaN), [undefined, undefined, undefined, undefined]);
  assert.deepEqual(N.planDecimalChange(cells, Infinity), [undefined, undefined, undefined, undefined]);
  assert.deepEqual(N.planDecimalChange("bad", 1), []);
  assert.equal(N.fitNumber("1234", NaN, (t) => t.length * 7), "1234");
  assert.equal(N.fitNumber(1234, 20, (t) => String(t).length * 7), "");
});

test("engine display answers are sanitized: bad colors and fills are ignored, wrong types stay General", async () => {
  const env = {};
  const D = loadUiModule(UI("sheet-numfmt-display.js"), env).__CONSORSOFFICE_SHEET_NUMFMT_DISPLAY__;
  D.attach({
    call: async (body) => ({
      items: [{
        t: ["1,234.50", "x"],
        c: { 0: "red; background:url(x)", 1: "#00ff00" },
        f: { 0: [999, " "] },
      }],
    }),
  });
  const answer = await D.preview("#,##0.00", ["1234.5", "x"]);
  assert.deepEqual(answer[0], { t: "1,234.50", c: "" }, "an invalid color is dropped and an invalid fill is omitted");
  assert.deepEqual(answer[1], { t: "x", c: "#00ff00" });
  assert.equal(D.shown("#,##0.00", 1234.5), null, "a non-string stored value is not formatted");
  assert.equal(D.shown({ code: "0" }, "1"), null);
  assert.deepEqual(await D.preview("#,##0.00", [7]), [null]);
  const bad = loadUiModule(UI("sheet-numfmt-display.js"), env).__CONSORSOFFICE_SHEET_NUMFMT_DISPLAY__;
  bad.attach({
    call: async () => ({
      items: [{
        t: ["$7.50"],
        c: {},
        f: { 0: [3, " "] },
      }],
    }),
  });
  const [filled] = await bad.preview('_($* #,##0.00_)', ["7.5"]);
  assert.deepEqual(filled, { t: "$7.50", c: "", f: [3, " "] });
});

async function createHarness({ gateFormat = false } = {}) {
  const { sandbox } = await createWebUiDom();
  const cat = sandbox.__CONSORSOFFICE_RIBBON_CATALOG__;
  const offline = sandbox.__CONSORSOFFICE_CREATE_OFFLINE_RPC__({
    getActiveModule: () => "DOC",
    ribbonCategoryTools: cat.RIBBON_CATEGORY_TOOLS,
    ribbonStyleLabels: cat.RIBBON_STYLE_LABELS,
    contextualToolBadges: cat.CONTEXTUAL_TOOL_BADGES,
    moduleSpecs: cat.MODULE_SPECS,
    localRibbonState: cat.createDefaultRibbonState(),
  });
  let releaseFormat = () => {};
  const gate = gateFormat ? new Promise((resolve) => { releaseFormat = resolve; }) : null;
  const harness = await createWorkspaceHarness({
    testIpc: async (command, payload) => {
      const body = typeof payload === "string" && payload.startsWith("{") ? JSON.parse(payload) : null;
      if (gate && command === "evaluate_sheet" && body?.sessionAction === "format") await gate;
      return offline[command](payload);
    },
  });
  switchModule(harness.document, "SHEET");
  await flushAsyncTurns();
  return { ...harness, releaseFormat };
}

const cell = (d, ref) => d.querySelector(`#pane-sheet td[data-cell="${ref}"]`);

test("open style payloads drop out-of-bounds format references and named styles sanitize invalid codes", async () => {
  const h = await createHarness();
  const codec = h.host.__CONSORSOFFICE_SHEET_STYLE_CODEC__;
  const withFill = (payload, codes) => codec.styleFromPayload({ fill: "ff0000", ...payload }, codes, []);
  assert.equal(withFill({ nf: 1 }, ["0;0;0;0;0"]).numFmt, undefined);
  assert.equal(withFill({ nf: 1 }, ["0\u0085"]).numFmt, undefined);
  assert.equal(withFill({ nf: 1 }, [""]).numFmt, undefined);
  assert.equal(withFill({ nf: 2 }, ["0"]).numFmt, undefined, "an out-of-range index is dropped");
  assert.equal(withFill({ nf: 1 }, ["#,##0"]).numFmt, "#,##0");
  assert.equal(withFill({ nf: 1 }, new Array(513).fill("0")).numFmt, undefined, "too many codes are refused");
  assert.equal(codec.styleFromPayload({ nf: 1 }, ["0;0;0;0;0"], []), null, "an invalid-only style becomes no style");
  const list = h.host.__CONSORSOFFICE_SHEET_CELL_STYLE_LIST__;
  list.hydrate({
    cellStyles: [
      { name: "좋은 서식", parts: 63, style: { nf: "#,##0", bold: true } },
      { name: "나쁜 서식", parts: 1, style: { nf: "0;0;0;0;0" } },
      { name: "제어 문자", parts: 1, style: { nf: "0\u00070" } },
      { name: "빈 서식", parts: 1, style: { nf: "" } },
    ],
  });
  assert.equal(list.get("좋은 서식").style.nf, "#,##0");
  for (const name of ["나쁜 서식", "제어 문자", "빈 서식"]) {
    assert.equal(list.get(name).style.nf, undefined, name);
  }
});

test("closing the cell format dialog while a preview is pending drops the late apply", async () => {
  const h = await createHarness({ gateFormat: true });
  await pickFile(h.document, makeFixtureFile("서식.xlsx", {
    sheets: [{ name: "표", cells: [{ ref: "A1", raw: "1234.5" }, { ref: "A2", raw: "9" }] }],
  }));
  await flushAsyncTurns(8);
  const a1 = cell(h.document, "A1");
  a1.focus();
  await flushAsyncTurns(2);
  h.userClick(h.document.querySelector('[data-sheet-numfmt="dialog"]'));
  await flushAsyncTurns(6);
  const code = h.document.getElementById("sheet-numfmt-code");
  code.value = "#,##0";
  code.dispatchEvent({ type: "input", target: code });
  await flushAsyncTurns(2);
  const apply = h.document.getElementById("btn-sheet-numfmt-apply");
  h.userClick(apply);
  h.userClick(apply);
  await flushAsyncTurns(2);
  const dialog = h.document.getElementById("sheet-numfmt-dialog");
  assert.equal(dialog.open, true);
  dialog.close();
  await flushAsyncTurns(2);
  h.releaseFormat();
  await flushAsyncTurns(16);
  assert.equal(cell(h.document, "A1").textContent, "1234.5", "a late preview answer does not apply a closed dialog");
  assert.equal(cell(h.document, "A1").dataset.raw, undefined);
  assert.equal(dialog.open, false);
});

test("a second dialog opened before the first result settles applies only its own format", async () => {
  const h = await createHarness();
  await pickFile(h.document, makeFixtureFile("서식.xlsx", {
    sheets: [{ name: "표", cells: [{ ref: "A1", raw: "1234.5" }] }],
  }));
  await flushAsyncTurns(8);
  const a1 = cell(h.document, "A1");
  a1.focus();
  await flushAsyncTurns(2);
  h.userClick(h.document.querySelector('[data-sheet-numfmt="dialog"]'));
  await flushAsyncTurns(6);
  const dialog = h.document.getElementById("sheet-numfmt-dialog");
  dialog.close();
  await flushAsyncTurns(2);
  h.userClick(h.document.querySelector('[data-sheet-numfmt="dialog"]'));
  await flushAsyncTurns(6);
  const code = h.document.getElementById("sheet-numfmt-code");
  code.value = "0.00";
  code.dispatchEvent({ type: "input", target: code });
  await flushAsyncTurns(6);
  h.userClick(h.document.getElementById("btn-sheet-numfmt-apply"));
  await flushAsyncTurns(16);
  assert.equal(cell(h.document, "A1").textContent, "1234.50");
  assert.equal(dialog.open, false);
});
