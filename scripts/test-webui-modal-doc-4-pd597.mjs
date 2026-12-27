import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";
import { createRunHarness, rangeOf, p } from "./test-support/doc-run-harness.mjs";

// 모달 전수 매칭 12배치(PD-597): DOC 글꼴·단락·탭 설정 대화상자를 참조 대화상자 구조·치수에 맞춘다.

const byId = (h, id) => h.document.getElementById(id);
const fire = (el, type = "change") => el.dispatchEvent(typeof Event === "function" ? new Event(type, { bubbles: true }) : { type, bubbles: true, target: el });
const click = (h, id) => h.userClick(byId(h, id));
const run = async (h, cmd) => {
  h.userClick(studioItem(h.document, cmd));
  await flushAsyncTurns(8);
};
const uiDir = new URL("../crates/consorsoffice-app/ui/", import.meta.url);
const tokens = fs.readFileSync(fileURLToPath(new URL("tokens.css", uiDir)), "utf8");
const shell = fs.readFileSync(fileURLToPath(new URL("shell.css", uiDir)), "utf8");
const html = fs.readFileSync(fileURLToPath(new URL("index.html", uiDir)), "utf8");

async function selectDoc(h) {
  const [blk] = h.blocks;
  const node = blk.childNodes[0].nodeType === 3 ? blk.childNodes[0] : blk.childNodes[0].childNodes[0];
  h.selection.addRange(rangeOf(node, 0, node, 2));
  h.document.dispatchEvent({ type: "selectionchange" });
  await flushAsyncTurns(10);
}
const savedRuns = (h) => h.host.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(h.editor).flatMap((b) => b.runs || []);
const savedBlocks = (h) => h.host.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(h.editor);

test("the three DOC dialogs carry the measured reference dimensions and geometry rules", () => {
  for (const [token, value] of [
    ["--modal-doc-font-dialog-width", "419px"],
    ["--modal-doc-font-dialog-height", "516px"],
    ["--modal-doc-font-pane-width", "373px"],
    ["--modal-doc-font-pane-height", "390px"],
    ["--modal-doc-font-preview-width", "341px"],
    ["--modal-doc-font-preview-height", "96px"],
    ["--modal-doc-font-button-width", "50px"],
    ["--modal-doc-font-button-height", "24px"],
    ["--modal-doc-font-size", "12px"],
    ["--modal-doc-para-field-width", "88px"],
    ["--modal-doc-para-dialog-width", "406px"],
    ["--modal-doc-para-dialog-height", "488px"],
    ["--modal-doc-title-height", "32px"],
    ["--modal-doc-para-input-width", "60px"],
    ["--modal-doc-para-button-width", "50px"],
    ["--modal-doc-tabs-dialog-width", "348px"],
    ["--modal-doc-tabs-default-width", "157px"],
    ["--modal-doc-tabs-dialog-height", "352px"],
    ["--modal-doc-tabs-list-width", "150px"],
    ["--modal-doc-tabs-list-height", "98px"],
    ["--modal-doc-tabs-action-width", "75px"],
  ]) {
    assert.match(tokens, new RegExp(`${token}:\\s*${value};`), token);
  }
  assert.match(shell, /#doc-font-dialog\s*\{\s*width:\s*min\(var\(--modal-doc-font-dialog-width\)/);
  assert.match(shell, /#doc-paragraph-dialog\s*\{\s*width:\s*min\(var\(--modal-doc-para-dialog-width\)/);
  assert.match(shell, /#doc-tabs-dialog\s*\{\s*width:\s*min\(var\(--modal-doc-tabs-dialog-width\)/);
  assert.match(shell, /#doc-paragraph-dialog \.dialog-tabs \{ display: none; \}/);
  assert.ok(/\.eo-stepper > input\[type="number"\]\.eo-stepper-input\.eo-stepper-input \{[^}]*text-align:\s*left;[^}]*font-variant-numeric:\s*tabular-nums;/.test(shell), "shared stepper number boxes align left with tabular digits");
  assert.ok(/#doc-paragraph-dialog #doc-paragraph-linevalue\.eo-stepper-input \{[^}]*text-align:\s*left;[^}]*font-variant-numeric:\s*tabular-nums;[^}]*field-sizing:\s*content;/.test(shell), "PD-953 paragraph line value uses the left value+unit form with tabular digits");
  assert.ok(/#doc-tabs-dialog #doc-tab-pos \{[^}]*padding: 0 var\(--control-padding-x\);[^}]*text-align: left; font-variant-numeric: tabular-nums; \}/.test(shell), "PD-953 tab position starts at the shared field inset, left aligned");
  assert.equal(shell.includes("#doc-font-pane-advanced .dialog-unit { display: none; }"), false, "font advanced pt units stay inside the value boxes");
  assert.equal(/id="doc-paragraph-left"[^>]*data-unit-inside/.test(html), false, "no per-screen unit-inside flag on paragraph fields");
  assert.match(shell, /#doc-paragraph-dialog \.dialog-label\[for="doc-paragraph-align"\] \{ left: 34px; top: 54px; width: calc\(266px - 34px - var\(--label-control-gap\)\); \}/, "paragraph align label right-aligns to the icon group with the shared gap token");
  assert.match(shell, /#doc-paragraph-dialog \.dialog-label\[for="doc-paragraph-outline"\] \{ left: 34px; top: 82px; width: calc\(386px - var\(--control-width-md\) - 34px - var\(--label-control-gap\)\); \}/, "paragraph outline label right-aligns to the combo with the shared gap token");
  assert.match(shell, /#doc-paragraph-dialog \.dialog-label\[for="doc-paragraph-left"\] \{ left: 33px; top: 144px; width: calc\(114px - 33px - var\(--label-control-gap\)\); \}/, "paragraph field labels right-align to their controls with the shared gap token");
  assert.match(shell, /#doc-paragraph-dialog #doc-para-pane-spacing > \.dialog-label \{[^}]*text-align: right;/);
  assert.match(shell, /\.eo-stepper\.eo-stepper \{[^}]*border: var\(--control-border-width\) solid var\(--color-border-input\);/, "PD-953 doc stepper fields use one shared bordered box");
});

test("글꼴 has the reference two tabs, label order, effect switches, preview and cancel→confirm footer", async () => {
  const h = await createRunHarness([p("가나다")]);
  await selectDoc(h);
  await run(h, "font-dialog");
  assert.equal(byId(h, "doc-font-dialog").open, true);
  assert.deepEqual([...h.document.querySelectorAll("#doc-font-dialog [data-font-tab]")].map((t) => t.textContent), ["글꼴", "고급"]);
  assert.equal(byId(h, "doc-font-dialog").querySelector(".doc-font-wrap").dataset.fontActive, "font");
  const visibleLabels = [...h.document.querySelectorAll("#doc-font-pane-font > label.dialog-label")].map((l) => l.textContent.trim());
  assert.deepEqual(visibleLabels, ["영어 글꼴:", "한글 글꼴:", "크기:", "글꼴 색:", "밑줄 스타일:", "밑줄 색:", "강조점:"]);
  assert.deepEqual([...idOrder(h, ["doc-font-latin", "doc-font-family", "doc-font-size", "doc-font-color", "doc-font-underline-style", "doc-font-underline-color", "doc-font-emphasis"])], [
    "doc-font-latin", "doc-font-family", "doc-font-size", "doc-font-color", "doc-font-underline-style", "doc-font-underline-color", "doc-font-emphasis",
  ]);
  assert.deepEqual([...h.document.querySelectorAll("#doc-font-dialog .doc-font-pane[data-font-pane='font'] .doc-font-glyph-option")].map((b) => b.getAttribute("title")), ["굵게", "기울임꼴", "취소선", "이중 취소선", "위 첨자", "아래 첨자"]);
  for (const svg of h.document.querySelectorAll("#doc-font-dialog .doc-font-pane[data-font-pane='font'] .doc-font-glyph-option svg")) {
    assert.equal(svg.getAttribute("viewBox"), "0 0 40 40");
    assert.ok(svg.querySelector("path").getAttribute("d").length > 40);
  }
  assert.deepEqual([...h.document.querySelectorAll("#doc-font-dialog .dialog-footer .dialog-btn")].map((b) => b.textContent.trim()).slice(-2), ["취소", "확인"]);
  assert.deepEqual([...h.document.querySelectorAll("#doc-font-dialog legend")].map((l) => l.textContent), ["효과", "문자 간격", "OpenType 기능", "미리보기"]);
  click(h, "btn-doc-font-bold");
  assert.equal(byId(h, "btn-doc-font-bold").getAttribute("aria-pressed"), "true");
  click(h, "btn-doc-font-italic");
  assert.equal(byId(h, "doc-font-style").value, "굵게 기울임꼴");
  click(h, "btn-doc-font-strike-toggle");
  assert.equal(byId(h, "doc-font-strike").checked, true);
  click(h, "btn-doc-font-strike-toggle");
  assert.equal(byId(h, "doc-font-strike").checked, false);
  click(h, "btn-doc-font-strike-toggle");
  click(h, "btn-doc-font-sup-toggle");
  h.userClick(byId(h, "btn-doc-font-apply"));
  await flushAsyncTurns(6);
  const run0 = savedRuns(h).find((r) => r.bold);
  assert.equal(run0.italic, true);
  assert.equal(run0.strike, true);
  assert.equal(run0.script, "superscript");
});

test("글꼴 > 고급 shows 장평·간격·위치 in the reference layout and keeps the OpenType holders", async () => {
  const h = await createRunHarness([p("가나다")]);
  await selectDoc(h);
  await run(h, "font-dialog");
  click(h, "doc-font-tab-advanced");
  assert.equal(byId(h, "doc-font-dialog").querySelector(".doc-font-wrap").dataset.fontActive, "advanced");
  assert.equal(byId(h, "doc-font-pane-advanced").hidden, false);
  assert.deepEqual([...h.document.querySelectorAll("#doc-font-pane-advanced .doc-font-adv-group > label.dialog-label")].map((l) => l.textContent.trim()), ["장평:", "간격:", "값:", "위치:", "값:"]);
  assert.equal(byId(h, "doc-font-scale").closest(".eo-stepper") !== null, true);
  assert.equal(byId(h, "doc-font-spacing-kind").closest(".custom-select") !== null, true);
  assert.equal(h.document.querySelector("#doc-font-pane-advanced fieldset.visually-hidden legend")?.textContent, "OpenType 기능");
});

test("단락 has the reference single panel: 일반·들여쓰기·간격·한글 입력 체계 and align icons", async () => {
  const h = await createRunHarness([p("가나다")]);
  await selectDoc(h);
  await run(h, "para-dialog");
  assert.equal(byId(h, "doc-paragraph-dialog").open, true);
  assert.deepEqual([...h.document.querySelectorAll("#doc-para-pane-spacing > .doc-para-title")].map((t) => t.textContent), ["일반", "들여쓰기", "간격", "한글 입력 체계"]);
  assert.deepEqual([...h.document.querySelectorAll("#doc-para-pane-spacing .doc-para-align-glyph")].map((b) => b.dataset.paraAlign), ["left", "center", "right", "justify", "distribute"]);
  assert.deepEqual([...byId(h, "doc-paragraph-outline").querySelectorAll("option")].map((o) => o.textContent), ["본문 텍스트", "수준 1", "수준 2", "수준 3", "수준 4", "수준 5", "수준 6", "수준 7", "수준 8", "수준 9"]);
  assert.deepEqual([...h.document.querySelectorAll("#doc-para-pane-spacing .doc-para-asian span")].map((s) => s.textContent), ["금칙 처리", "한글 단어 잘림 허용", "문장 부호 끌어 맞춤"]);
  assert.deepEqual([...h.document.querySelectorAll("#doc-paragraph-dialog .dialog-footer .dialog-btn")].map((b) => b.textContent.trim()), ["취소", "확인"]);
  assert.deepEqual([...byId(h, "doc-paragraph-linekind").querySelectorAll("option")].map((o) => o.textContent), ["1줄", "1.5줄", "2줄", "최소", "고정", "배수"]);

  assert.deepEqual([...h.document.querySelectorAll("#doc-para-pane-spacing > .dialog-label")].map((l) => l.textContent.trim()), [
    "맞춤:", "개요 수준:", "왼쪽:", "오른쪽:", "첫 줄:", "값:", "단락 앞:", "단락 뒤:", "줄 간격:", "값:",
  ]);
  for (const id of ["doc-paragraph-left", "doc-paragraph-right", "doc-paragraph-firstvalue"]) {
    const box = byId(h, id).closest(".eo-stepper");
    assert.equal(box.querySelector(".dialog-unit").textContent, "cm");
    assert.equal(byId(h, id).hasAttribute("data-unit-inside"), false, "PD-779 absorbs the adjacent unit without a per-screen flag");
  }
  for (const id of ["doc-paragraph-before", "doc-paragraph-after"]) {
    assert.equal(byId(h, id).closest(".eo-stepper").querySelector(".dialog-unit").textContent, "pt");
  }
  assert.ok(byId(h, "doc-paragraph-linevalue").closest(".eo-stepper"), "줄 간격 값 sits in a stepper box beside its field");
  for (const btn of h.document.querySelectorAll("#doc-para-pane-spacing .doc-para-align-glyph")) {
    const svg = btn.querySelector("svg");
    assert.equal(svg.getAttribute("viewBox"), "0 0 32 32");
    if (btn.dataset.paraAlign === "distribute") assert.ok(svg.querySelector(".doc-para-align-arrow"));
    const parts = svg.querySelector("path").getAttribute("d").split("z").length - 1;
    assert.ok(btn.dataset.paraAlign === "distribute" ? parts > 5 : parts === 5, `${btn.dataset.paraAlign}: ${parts} bars`);
  }

  h.userClick(h.document.querySelector('#doc-para-pane-spacing [data-para-align="center"]'));
  assert.equal(byId(h, "doc-paragraph-align").value, "center");
  assert.equal(h.document.querySelector('#doc-para-pane-spacing [data-para-align="center"]').getAttribute("aria-pressed"), "true");
  byId(h, "doc-paragraph-outline").value = "3";
  fire(byId(h, "doc-paragraph-outline"));
  byId(h, "doc-paragraph-asian-rule").checked = true;
  byId(h, "doc-paragraph-asian-latin").checked = true;
  byId(h, "doc-paragraph-asian-hanging").checked = true;
  click(h, "btn-doc-paragraph-apply");
  await flushAsyncTurns(6);
  const [blk] = savedBlocks(h);
  assert.equal(blk.align, "center");
  assert.equal(h.editor.firstChild.dataset.eoOutline, "3");
  assert.equal(h.editor.firstChild.dataset.eoAsianRule, "1");
  assert.equal(h.editor.firstChild.dataset.eoAsianLatin, "1");
  assert.equal(h.editor.firstChild.dataset.eoAsianHanging, "1");
});

test("탭 uses visible 맞춤·채움 선 popups synced with the compatible radio state", async () => {
  const h = await createRunHarness([p("가\t나")]);
  await selectDoc(h);
  await run(h, "para-tabs");
  assert.equal(byId(h, "doc-tabs-dialog").open, true);
  assert.deepEqual([...h.document.querySelectorAll("#doc-tabs-dialog .doc-tabset-wrap > .dialog-label:not(.visually-hidden)")].map((l) => l.textContent.trim()), ["탭 위치:", "기본 탭:", "맞춤:", "채움 선:"]);
  assert.deepEqual(["btn-doc-tab-set", "btn-doc-tab-clear", "btn-doc-tab-clear-all"].map((id) => byId(h, id).textContent.trim()), ["설정", "지우기", "모두 지우기"]);
  assert.deepEqual([...byId(h, "doc-tab-align-select").querySelectorAll("option")].map((o) => o.textContent), ["왼쪽", "가운데", "오른쪽", "소수점", "세로 막대"]);
  assert.deepEqual([...byId(h, "doc-tab-leader-select").querySelectorAll("option")].map((o) => o.textContent), ["없음", "·········", "---------", "_________"]);
  byId(h, "doc-tab-pos").value = "50";
  byId(h, "doc-tab-align-select").value = "right";
  fire(byId(h, "doc-tab-align-select"));
  byId(h, "doc-tab-leader-select").value = "dot";
  fire(byId(h, "doc-tab-leader-select"));
  assert.equal([...h.document.querySelectorAll('input[name="doc-tab-align"]')].find((i) => i.checked)?.value, "right");
  assert.equal([...h.document.querySelectorAll('input[name="doc-tab-leader"]')].find((i) => i.checked)?.value, "dot");
  click(h, "btn-doc-tab-set");
  assert.match(byId(h, "doc-tab-list").textContent, /50\.0mm \(오른쪽, 채움 ·\)/);
  click(h, "btn-doc-tab-ok");
  await flushAsyncTurns(8);
  assert.equal(h.editor.firstChild.dataset.eoTabs, "2835:right:dot");
  assert.deepEqual([...h.document.querySelectorAll("#doc-tabs-dialog .dialog-footer .dialog-btn")].map((b) => b.textContent.trim()), ["취소", "확인"]);
});

function idOrder(h, ids) {
  const set = new Set(ids);
  return [...h.document.querySelectorAll("select, input, .sb-color-host")].filter((el) => set.has(el.id)).map((el) => el.id);
}
