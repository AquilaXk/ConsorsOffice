import assert from "node:assert/strict";
import test from "node:test";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";
import { createRunHarness, rangeOf, p } from "./test-support/doc-run-harness.mjs";

// PD-1078: residual labels, bar/decimal tab alignments, style rename and text effects section structure.

const byId = (h, id) => h.document.getElementById(id);
const fire = (el, type = "change") => el.dispatchEvent(new Event(type, { bubbles: true }));
const run = async (h, cmd) => {
  h.userClick(studioItem(h.document, cmd));
  await flushAsyncTurns(10);
};

test("PD-1078 스타일 수정 keeps the reference labels, enables rename and locks the style type", async () => {
  const h = await createRunHarness([p("가나다")]);
  const text = h.blocks[0].firstChild;
  h.selection.addRange(rangeOf(text, 0, text, 2));
  h.document.dispatchEvent(new Event("selectionchange"));
  await flushAsyncTurns(8);
  await run(h, "format-styles");
  h.userClick(byId(h, "btn-doc-styles-new"));
  await flushAsyncTurns(6);
  const edit = byId(h, "doc-style-edit-dialog");
  assert.equal(byId(h, "doc-st-type").disabled, false);
  byId(h, "doc-st-name").value = "원래";
  fire(byId(h, "doc-st-name"), "input");
  h.userClick(byId(h, "btn-doc-st-ok"));
  await flushAsyncTurns(8);
  assert.equal(edit.open, false);

  h.userClick(byId(h, "btn-doc-styles-edit"));
  await flushAsyncTurns(6);
  const label = (id) => edit.querySelector(`label[for="${id}"]`)?.textContent.trim();
  assert.equal(label("doc-st-type"), "스타일 형식:");
  assert.equal(label("doc-st-based-on"), "스타일 기준:");
  assert.equal(byId(h, "doc-st-type").disabled, true);
  assert.equal(byId(h, "doc-st-name").readOnly, false);
  byId(h, "doc-st-name").value = "바뀐";
  fire(byId(h, "doc-st-name"), "input");
  h.userClick(byId(h, "btn-doc-st-ok"));
  await flushAsyncTurns(8);
  assert.equal(edit.open, false);
  const names = h.host.__CONSORSOFFICE_DOC_STYLES__.stylesOf(h.editor).map((s) => s.name);
  assert.ok(names.includes("바뀐"));
  assert.ok(!names.includes("원래"));
  h.userClick(byId(h, "btn-doc-styles-apply"));
  await flushAsyncTurns(8);
  assert.equal(h.blocks[0].dataset.eoStyle, "바뀐");
});

test("PD-1078 탭 offers 소수점 and 세로 막대, stores bar stops and paints vertical rules", async () => {
  const h = await createRunHarness([p("가\t나")]);
  const text = h.blocks[0].firstChild;
  h.selection.addRange(rangeOf(text, 0, text, 1));
  h.document.dispatchEvent(new Event("selectionchange"));
  await flushAsyncTurns(8);
  await run(h, "para-tabs");
  assert.equal(byId(h, "doc-tabs-dialog").open, true);
  assert.deepEqual(Array.from(byId(h, "doc-tab-align-select").querySelectorAll("option"), (o) => o.textContent), ["왼쪽", "가운데", "오른쪽", "소수점", "세로 막대"]);
  assert.equal(byId(h, "doc-tabs-dialog").querySelector('label[for="doc-tab-align-select"]').textContent.trim(), "맞춤:");
  assert.equal(byId(h, "doc-tabs-dialog").querySelector('label[for="doc-tab-leader-select"]').textContent.trim(), "채움 선:");

  byId(h, "doc-tab-pos").value = "20";
  byId(h, "doc-tab-align-select").value = "bar";
  fire(byId(h, "doc-tab-align-select"));
  assert.equal(byId(h, "doc-tab-leader-select").disabled, true);
  const barRadio = Array.from(h.document.querySelectorAll('input[name="doc-tab-align"]')).find((i) => i.value === "bar");
  assert.equal(barRadio.checked, true);
  h.userClick(byId(h, "btn-doc-tab-set"));
  assert.match(byId(h, "doc-tab-list").textContent, /20\.0mm \(세로 막대\)/);

  byId(h, "doc-tab-pos").value = "40";
  byId(h, "doc-tab-align-select").value = "decimal";
  fire(byId(h, "doc-tab-align-select"));
  byId(h, "doc-tab-leader-select").value = "dot";
  fire(byId(h, "doc-tab-leader-select"));
  h.userClick(byId(h, "btn-doc-tab-set"));
  assert.match(byId(h, "doc-tab-list").textContent, /40\.0mm \(소수점, 채움 ·\)/);
  h.userClick(byId(h, "btn-doc-tab-ok"));
  await flushAsyncTurns(8);
  const tabs = h.blocks[0].dataset.eoTabs;
  const clean = h.host.__CONSORSOFFICE_DOC_WORD_BLOCKS__.cleanStyles([{ name: "탭스타일", tabs: [{ pos: 2000, align: "bar", leader: "none" }] }]);
  assert.equal(clean[0].tabs[0].align, "bar");
  const barPos = Math.round(20 * 1440 / 25.4);
  assert.ok(tabs.includes(`${barPos}:bar:none`));
  assert.ok(tabs.includes(`${Math.round(40 * 1440 / 25.4)}:decimal:dot`));
  const para = h.blocks[0];
  assert.equal(para.dataset.eoTabBars, "1");
  assert.match(para.style.backgroundImage, /linear-gradient/);

  await run(h, "para-tabs");
  byId(h, "btn-doc-tab-clear-all").click();
  h.userClick(byId(h, "btn-doc-tab-ok"));
  await flushAsyncTurns(8);
  assert.equal(para.dataset.eoTabBars, undefined);
  assert.equal(para.style.backgroundImage, "");
});

test("PD-1078 텍스트 효과 서식 groups fill/outline, effects and keeps 효과 지우기 first", async () => {
  const h = await createRunHarness([p("가나다")]);
  const text = h.blocks[0].firstChild;
  h.selection.addRange(rangeOf(text, 0, text, 2));
  h.document.dispatchEvent(new Event("selectionchange"));
  await flushAsyncTurns(8);
  await run(h, "format-styles");
  h.userClick(byId(h, "btn-doc-styles-new"));
  await flushAsyncTurns(6);
  byId(h, "btn-doc-st-format").click();
  h.userClick(byId(h, "doc-st-format-menu").querySelector('[data-st-format-action="textfx"]'));
  await flushAsyncTurns(8);
  const dlg = byId(h, "doc-textfx-dialog");
  assert.equal(dlg.open, true);
  assert.deepEqual(Array.from(dlg.querySelectorAll("fieldset.doc-textfx-group legend"), (el) => el.textContent.trim()), ["텍스트 채우기 및 윤곽선", "텍스트 효과"]);
  assert.deepEqual(Array.from(dlg.querySelectorAll(".doc-textfx-checks .dialog-checkbox span"), (el) => el.textContent.trim()), ["그림자", "반사"]);
  assert.equal(dlg.querySelector('label[for="doc-textfx-outline-w"]').textContent.trim(), "너비:");
  assert.deepEqual(Array.from(dlg.querySelectorAll(".dialog-footer .dialog-btn"), (el) => el.textContent.trim()), ["효과 지우기", "취소", "확인"]);
});
