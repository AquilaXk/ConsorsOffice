import test from "node:test";
import assert from "node:assert/strict";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { createRunHarness, p, rangeOf } from "./test-support/doc-run-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";

// PD-574: 패리티 잔여 3차 — 문서 편집 ▸ 선택 ▸ 비슷한 서식의 텍스트 선택.

test("DOC 편집 ▸ 선택 carries 모두 선택 and 비슷한 서식의 텍스트 선택", async () => {
  const h = await createRunHarness([p("본문")]);
  const direct = h.document.querySelector('.md-item[data-kinds~="PAGES"][data-studio-menu-cmd="edit-select-all"]');
  const selectSub = h.document.querySelector('#menu-bar .menu-item[data-menu="edit"] .md-sub[data-kinds~="DOC"]');
  const sub = selectSub?.querySelector(':scope > .md-label');
  assert.equal(direct?.querySelector(".md-label")?.textContent, "모두 선택", "Pages keeps the direct 모두 선택 item");
  assert.equal(sub?.textContent, "선택");
  const labels = [...selectSub.querySelectorAll('.md-item')].map((item) => item.querySelector(".md-label").textContent);
  assert.deepEqual(labels, ["모두 선택", "비슷한 서식의 텍스트 선택"]);
  assert.equal(h.host.__CONSORSOFFICE_NATIVE_MENU_DOC__.ACTIONS["edit:doc-select-similar"], "studio-cmd:edit-select-similar");
});

test("비슷한 서식의 텍스트 선택 selects every body run with the caret run's format", async () => {
  const h = await createRunHarness([p("가나다"), p("라마바"), p("사아자")]);
  const apply = (block, start, end, patch) => h.runs.applyFormat(h.editor, rangeOf(block.firstChild, start, block.firstChild, end), patch);
  apply(h.blocks[0], 1, 2, { bold: true, size: 28, color: "FF0000" });
  apply(h.blocks[1], 0, 1, { bold: true, size: 28, color: "FF0000" });
  apply(h.blocks[2], 0, 1, { bold: true, size: 28, color: "FF0000" });
  const bold1 = h.blocks[0].querySelector(".eo-run");
  const bold3 = h.blocks[2].querySelector(".eo-run");
  assert.equal(bold1.textContent, "나");
  assert.equal(bold3.textContent, "사");
  const hf = h.document.createElement("section");
  hf.dataset.eoHf = "header";
  const hfPara = hf.appendChild(h.document.createElement("p"));
  const hfRun = hfPara.appendChild(h.runs.createRun(h.document, h.runs.formatOfText(bold1.firstChild, h.editor)));
  hfRun.appendChild(h.document.createTextNode("머리말"));
  h.editor.appendChild(hf);
  h.selection.removeAllRanges();
  h.selection.addRange(rangeOf(bold1.firstChild, 0, bold1.firstChild, 0));
  h.userClick(studioItem(h.document, "edit-select-similar"));
  await flushAsyncTurns(4);
  assert.equal(h.selection.rangeCount, 1);
  const selected = h.selection.getRangeAt(0);
  assert.equal(selected.startContainer, bold1.firstChild);
  assert.equal(selected.startOffset, 0);
  assert.equal(selected.endContainer, bold3.firstChild);
  assert.equal(selected.endOffset, 1);
  assert.equal(h.document.getElementById("status-command-feedback").textContent, "비슷한 서식의 텍스트 선택 완료");
});
