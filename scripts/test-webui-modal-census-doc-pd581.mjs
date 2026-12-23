import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";
import { createRunHarness, rangeOf, p } from "./test-support/doc-run-harness.mjs";
import { readText } from "./test-support/read-text.mjs";

// 모달 전수 매칭 1배치(PD-581): 책갈피·줄 번호·단락의 첫 문자 장식 대화상자를 참조 대화상자의 구조·치수·동작에 맞춘다.

const byId = (h, id) => h.document.getElementById(id);
const click = (h, id) => h.userClick(byId(h, id));
const run = async (h, cmd) => {
  h.userClick(studioItem(h.document, cmd));
  await flushAsyncTurns(8);
};
const fire = (el, type = "change") => el.dispatchEvent(new Event(type, { bubbles: true }));
const choose = (h, name, value) => {
  for (const el of h.document.querySelectorAll(`input[name="${name}"]`)) {
    el.checked = el.value === value;
    fire(el);
  }
};
const payload = (h) => h.host.__CONSORSOFFICE_SAVE_DOC_META__.collectDocAnnotations(h.editor);
const tokens = readText(fileURLToPath(new URL("../crates/consorsoffice-app/ui/tokens.css", import.meta.url)));
const shellCss = readText(fileURLToPath(new URL("../crates/consorsoffice-app/ui/shell.css", import.meta.url)));

function bookmarkMarkers(h, names) {
  const p = h.document.createElement("p");
  names.forEach((name, index) => {
    const start = h.document.createElement("span");
    start.dataset.eoBookmarkStart = name;
    p.appendChild(start);
    p.appendChild(h.document.createTextNode(name + " "));
    const end = h.document.createElement("span");
    end.dataset.eoBookmarkEnd = name;
    p.appendChild(end);
    if (index === names.length - 1) h.editor.appendChild(p);
  });
}

test("the three dialogs carry the reference widths and structure tokens", () => {
  for (const [token, value] of [
    ["--modal-bm-dialog-width", "333px"],
    ["--modal-bm-list-width", "200px"],
    ["--modal-bm-list-height", "206px"],
    ["--modal-bm-action-width", "82px"],
    ["--modal-ln-dialog-width", "339px"],
    ["--modal-ln-control-width", "120px"],
    ["--modal-dc-dialog-width", "395px"],
    ["--modal-dc-section-width", "311px"],
    ["--modal-dc-choice-size", "50px"],
    ["--modal-dc-icon-width", "32px"],
    ["--modal-dc-icon-height", "42px"],
  ]) {
    assert.match(tokens, new RegExp(`${token}:\\s*${value};`), token);
  }
  assert.match(shellCss, /#doc-bookmark-dialog\s*\{\s*width:\s*min\(var\(--modal-bm-dialog-width\)/);
  assert.match(shellCss, /#doc-linenumbers-dialog\s*\{\s*width:\s*min\(var\(--modal-ln-dialog-width\)/);
  assert.match(shellCss, /#doc-dropcap-dialog\s*\{\s*width:\s*min\(var\(--modal-dc-dialog-width\)/);
});

test("책갈피 splits the name row, list rows, sort radios and hidden-bookmark check; the list filters and sorts", async () => {
  const h = await createRunHarness([p("본문")]);
  bookmarkMarkers(h, ["나", "가", "_숨김"]);
  const textNode = h.editor.querySelector("p").childNodes.find((node) => node.nodeType === 3);
  h.selection.addRange(rangeOf(textNode, 0, textNode, 1));
  h.document.dispatchEvent(new Event("selectionchange"));
  await flushAsyncTurns(8);
  await run(h, "insert-bookmark");
  assert.equal(byId(h, "doc-bookmark-dialog").open, true);
  assert.equal(h.document.querySelector("#doc-bookmark-dialog select"), null, "no sort combo box");
  assert.deepEqual(Array.from(h.document.querySelectorAll("#doc-bookmark-dialog .dialog-footer .dialog-btn"), (el) => el.textContent.trim()), ["취소"]);
  const list = byId(h, "doc-bm-list");
  const labels = () => Array.from(list.querySelectorAll("li"), (el) => el.textContent);
  assert.deepEqual(labels(), ["가", "나"], "name order by default, hidden bookmark left out");
  choose(h, "doc-bm-sort", "position");
  assert.deepEqual(labels(), ["나", "가"], "position order");
  byId(h, "doc-bm-hidden").checked = true;
  fire(byId(h, "doc-bm-hidden"));
  assert.ok(labels().includes("_숨김"), "hidden bookmark shown on demand");
  choose(h, "doc-bm-sort", "name");
  assert.equal(byId(h, "doc-bm-sort-name").checked, true);
  const input = byId(h, "doc-bm-name");
  input.value = "새책갈피";
  input.dispatchEvent({ type: "keydown", key: "Enter", bubbles: true, preventDefault() {} });
  await flushAsyncTurns(6);
  assert.equal(byId(h, "doc-bookmark-dialog").open, false, "Enter adds and closes");
  assert.ok(h.host.__CONSORSOFFICE_DOC_WORD_FIELDS__.visibleBookmarks(h.editor).some((b) => b.name === "새책갈피"));
});

test("줄 번호 uses the reference labels and radio group, disables fields while off and saves the chosen restart", async () => {
  const h = await createRunHarness([p("본문")]);
  await run(h, "layout-linenumbers");
  assert.equal(h.document.querySelector("#doc-linenumbers-dialog select"), null, "restart is a radio group");
  assert.deepEqual(Array.from(h.document.querySelectorAll('input[name="doc-ln-restart"]'), (el) => el.closest("label").textContent.trim()), [
    "페이지마다 다시 매기기(R)",
    "구역마다 다시 매기기(E)",
    "이어서 매기기(C)",
  ]);
  assert.equal(byId(h, "doc-ln-restart-newPage").checked, true);
  assert.equal(byId(h, "doc-ln-start").disabled, true, "fields are disabled before 줄 번호 추가 is checked");
  assert.equal(byId(h, "doc-ln-restart-newPage").disabled, true);
  byId(h, "doc-ln-on").checked = true;
  fire(byId(h, "doc-ln-on"));
  assert.equal(byId(h, "doc-ln-start").disabled, false);
  assert.equal(byId(h, "doc-ln-distance").disabled, false);
  assert.equal(byId(h, "doc-ln-restart-newPage").disabled, false);
  byId(h, "doc-ln-start").value = "2";
  byId(h, "doc-ln-by").value = "3";
  byId(h, "doc-ln-distance").value = "4";
  choose(h, "doc-ln-restart", "continuous");
  click(h, "btn-doc-ln-ok");
  await flushAsyncTurns(6);
  assert.deepEqual(payload(h).lineNumbers, { start: 2, countBy: 3, distance: 227, restart: "continuous" });
  await run(h, "layout-linenumbers");
  assert.equal(byId(h, "doc-ln-restart-continuous").checked, true);
  assert.equal(byId(h, "doc-ln-start").disabled, false);
  const labels = Array.from(h.document.querySelectorAll("#doc-linenumbers-dialog .dialog-label"), (el) => el.textContent.trim());
  for (const label of ["시작 번호(S):", "텍스트와의 간격(F):", "번호 간격(B):", "번호 매기기"]) assert.ok(labels.includes(label), label);
});

test("단락의 첫 문자 장식 has the reference title, section lines, three 32×42 SVG icon choices and option labels", async () => {
  const h = await createRunHarness([p("가나다라")]);
  const text = h.blocks[0].firstChild;
  h.selection.addRange(rangeOf(text, 0, text, 1));
  h.document.dispatchEvent(new Event("selectionchange"));
  await flushAsyncTurns(8);
  await run(h, "insert-dropcap-options");
  assert.equal(byId(h, "doc-dc-title").textContent, "단락의 첫 문자 장식");
  assert.deepEqual(Array.from(h.document.querySelectorAll("#doc-dropcap-dialog .dialog-section-title"), (el) => el.textContent.trim()), ["위치", "옵션"]);
  const choices = Array.from(h.document.querySelectorAll('input[name="doc-dc-pos"]'));
  assert.deepEqual(choices.map((el) => el.closest("label").textContent.trim()), ["없음(N)", "본문(D)", "여백(M)"]);
  for (const input of choices) {
    const svg = input.closest("label").querySelector(".icon-radio-icon svg");
    assert.equal(svg.getAttribute("width"), "32");
    assert.equal(svg.getAttribute("height"), "42");
  }
  assert.equal(choices[0].closest("label").classList.contains("selected"), true);
  choices[0].checked = false;
  choices[1].checked = true;
  fire(choices[1]);
  assert.equal(choices[1].checked, true);
  assert.equal(choices[1].closest("label").classList.contains("selected"), true);
  assert.equal(choices[0].closest("label").classList.contains("selected"), false);
  assert.deepEqual(Array.from(h.document.querySelectorAll("#doc-dropcap-dialog .dialog-label"), (el) => el.textContent.trim()), [
    "글꼴(E)",
    "장식 문자 높이(줄 수)(L):",
    "텍스트와의 간격(X):",
  ]);
  assert.deepEqual(Array.from(h.document.querySelectorAll("#doc-dropcap-dialog .dialog-footer .dialog-btn"), (el) => el.textContent.trim()), ["취소", "확인"]);
  byId(h, "doc-dc-distance").value = "9";
  click(h, "btn-doc-dc-ok");
  assert.match(byId(h, "doc-dc-status").textContent, /텍스트와의 간격은 0에서 5\.1cm/);
});
