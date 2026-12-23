import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";
import { createRunHarness, rangeOf, p } from "./test-support/doc-run-harness.mjs";
import { readText } from "./test-support/read-text.mjs";

// 모달 전수 매칭 3배치(PD-582): 캡션·하이퍼링크·표 속성 대화상자를 참조 대화상자의 구조·치수·동작에 맞춘다.

const byId = (h, id) => h.document.getElementById(id);
const click = (h, id) => h.userClick(byId(h, id));
const run = async (h, cmd) => {
  h.userClick(studioItem(h.document, cmd));
  await flushAsyncTurns(8);
};
const fire = (el, type = "change") => el.dispatchEvent(new Event(type, { bubbles: true }));
const selectText = async (h, range) => {
  h.selection.addRange(range);
  h.document.dispatchEvent(new Event("selectionchange"));
  await flushAsyncTurns(8);
};
const saved = (h) => h.host.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(h.editor);
const tokens = readText(fileURLToPath(new URL("../crates/consorsoffice-app/ui/tokens.css", import.meta.url)));
const shellCss = readText(fileURLToPath(new URL("../crates/consorsoffice-app/ui/shell.css", import.meta.url)));

function addTable(h) {
  h.editor.replaceChildren();
  const lead = h.document.createElement("p");
  lead.textContent = "앞";
  h.editor.appendChild(lead);
  const table = h.document.createElement("table");
  table.className = "doc-inline-table";
  const tbody = h.document.createElement("tbody");
  for (const row of [["a", "b"], ["c", "d"]]) {
    const tr = h.document.createElement("tr");
    for (const text of row) {
      const td = h.document.createElement("td");
      td.textContent = text;
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  h.editor.appendChild(table);
  return table;
}

test("the three dialogs carry the reference width tokens and tab geometry rules", () => {
  for (const [token, value] of [
    ["--modal-cap-dialog-width", "406px"],
    ["--modal-cap-new-dialog-width", "385px"],
    ["--modal-cap-action-width", "112px"],
    ["--modal-lnk-dialog-width", "415px"],
    ["--modal-lnk-list-height", "147px"],
    ["--modal-lnk-pane-margin-x", "22px"],
    ["--modal-tp-dialog-width", "484px"],
    ["--modal-tp-pane-min-height", "421px"],
    ["--modal-tp-card-size", "50px"],
    ["--modal-tp-icon-size", "30px"],
  ]) {
    assert.match(tokens, new RegExp(`${token}:\\s*${value};`), token);
  }
  assert.match(shellCss, /#doc-caption-dialog\s*\{\s*width:\s*min\(var\(--modal-cap-dialog-width\)/);
  assert.match(shellCss, /#doc-link-dialog\s*\{\s*width:\s*min\(var\(--modal-lnk-dialog-width\)/);
  assert.match(shellCss, /#doc-table-props-dialog\s*\{\s*width:\s*min\(var\(--modal-tp-dialog-width\)/);
});

test("캡션 uses the reference option line, exclude-label checkbox, format list and label actions", async () => {
  const h = await createRunHarness([p("가나다라")]);
  const text = h.blocks[0].firstChild;
  await selectText(h, rangeOf(text, 0, text, 2));
  await run(h, "insert-caption");
  assert.equal(byId(h, "doc-caption-dialog").open, true);
  assert.equal(byId(h, "doc-caption-title").textContent, "캡션");
  assert.deepEqual(Array.from(h.document.querySelectorAll("#doc-caption-dialog .dialog-section-title"), (el) => el.textContent.trim()), ["옵션"]);
  assert.deepEqual(Array.from(h.document.querySelectorAll("#doc-caption-dialog .dialog-label"), (el) => el.textContent.trim()), ["캡션:", "레이블:", "위치:", "서식:"]);
  assert.equal(h.document.querySelector("#doc-caption-dialog #doc-cap-exclude")?.closest("label")?.textContent.trim(), "캡션에서 레이블 제외");
  assert.deepEqual(Array.from(byId(h, "doc-cap-pos").querySelectorAll("option"), (o) => o.textContent), ["선택한 항목 아래", "선택한 항목 위"]);
  assert.deepEqual(Array.from(byId(h, "doc-cap-label").querySelectorAll("option"), (o) => o.textContent), ["그림", "표", "수식"]);
  assert.deepEqual(Array.from(byId(h, "doc-cap-format").querySelectorAll("option"), (o) => o.textContent), [
    "1, 2, 3, …", "a, b, c, …", "A, B, C, …", "ⅰ, ⅱ, ⅲ, …", "Ⅰ, Ⅱ, Ⅲ, …", "가, 나, 다 …", "ㄱ, ㄴ, ㄷ …",
  ]);
  assert.deepEqual(Array.from(h.document.querySelectorAll("#doc-caption-dialog #btn-doc-cap-new-label, #doc-caption-dialog #btn-doc-cap-delete-label"), (el) => el.textContent.trim()), ["새 레이블…", "레이블 삭제"]);
  assert.deepEqual(Array.from(h.document.querySelectorAll("#doc-caption-dialog .dialog-footer .dialog-btn"), (el) => el.textContent.trim()), ["취소", "확인"]);

  byId(h, "doc-cap-exclude").checked = true;
  fire(byId(h, "doc-cap-exclude"));
  assert.equal(byId(h, "doc-cap-text").value, "1", "exclude label leaves the number only");
  byId(h, "doc-cap-exclude").checked = false;
  fire(byId(h, "doc-cap-exclude"));
  assert.equal(byId(h, "doc-cap-text").value, "그림 1");
  byId(h, "doc-cap-format").value = "lowerLetter";
  fire(byId(h, "doc-cap-format"));
  assert.equal(byId(h, "doc-cap-text").value, "그림 a");
  byId(h, "doc-cap-text").value = "그림 a. 첫 그림";
  click(h, "btn-doc-cap-ok");
  await flushAsyncTurns(6);
  assert.equal(byId(h, "doc-caption-dialog").open, false);
  const caption = saved(h).find((b) => b.caption === true);
  assert.deepEqual(caption.runs.map((r) => [r.text, r.fieldCode]), [["그림 ", undefined], ["a", "SEQ 그림 \\* alphabetic"], [". 첫 그림", undefined]]);
});

test("캡션 number formats and 새 레이블/레이블 삭제 update the label list and caption text", async () => {
  const fields = (h) => h.host.__CONSORSOFFICE_DOC_WORD_FIELDS__;
  const h = await createRunHarness([p("가나다라")]);
  for (const [n, field, expected] of [[1, "ARABIC", "1"], [2, "alphabetic", "b"], [3, "ALPHABETIC", "C"], [4, "roman", "iv"], [5, "ROMAN", "V"], [2, "HANGUL", "나"], [1, "JAMO", "ㄱ"]]) {
    assert.equal(fields(h).formatSeqNumber(n, field), expected, `${n} ${field}`);
  }
  const text = h.blocks[0].firstChild;
  await selectText(h, rangeOf(text, 0, text, 2));
  await run(h, "insert-caption");
  click(h, "btn-doc-cap-new-label");
  assert.equal(byId(h, "doc-caption-label-dialog").open, true);
  byId(h, "doc-cap-new-label").value = "도표";
  click(h, "btn-doc-cap-label-ok");
  await flushAsyncTurns(4);
  assert.deepEqual(Array.from(byId(h, "doc-cap-label").querySelectorAll("option"), (o) => o.textContent), ["그림", "표", "수식", "도표"]);
  assert.equal(byId(h, "doc-cap-label").value, "도표");
  assert.equal(byId(h, "doc-cap-text").value, "도표 1");
  click(h, "btn-doc-cap-delete-label");
  assert.deepEqual(Array.from(byId(h, "doc-cap-label").querySelectorAll("option"), (o) => o.textContent), ["그림", "표", "수식"]);
  assert.equal(byId(h, "doc-cap-label").value, "그림");
  click(h, "btn-doc-cap-delete-label");
  assert.match(byId(h, "doc-cap-status").textContent, /기본 레이블/);
});

test("하이퍼링크 has 웹/현재 문서/전자 메일 tabs with the reference labels and footer order", async () => {
  const h = await createRunHarness([p("본문")]);
  const heading = h.document.createElement("h2");
  heading.textContent = "제목 위치";
  h.editor.appendChild(heading);
  const text = h.blocks[0].firstChild;
  await selectText(h, rangeOf(text, 0, text, 2));
  await run(h, "insert-link");
  assert.equal(byId(h, "doc-link-dialog").open, true);
  assert.equal(byId(h, "doc-link-dialog-title").textContent, "하이퍼링크 삽입");
  assert.deepEqual(Array.from(h.document.querySelectorAll("#doc-link-dialog .dialog-tab"), (el) => el.textContent.trim()), ["기존 파일/웹 페이지", "현재 문서", "전자 메일"]);
  assert.deepEqual(Array.from(h.document.querySelectorAll("#doc-link-dialog .dialog-footer .dialog-btn"), (el) => el.textContent.trim()), ["링크 제거", "취소", "확인"]);
  assert.equal(h.document.querySelector('#doc-link-dialog label[for="doc-link-label"]').textContent, "표시할 텍스트(T)");
  assert.equal(h.document.querySelector('#doc-link-dialog label[for="doc-link-address"]').textContent, "웹 주소 및 파일 위치(E)");
  assert.equal(h.document.querySelectorAll("#doc-link-dialog .doc-link-icon").length, 2);
  assert.equal(byId(h, "doc-link-label").value, "본문");

  click(h, "doc-link-tab-current");
  assert.equal(byId(h, "doc-link-pane-web").hidden, true);
  assert.equal(byId(h, "doc-link-pane-current").hidden, false);
  const list = byId(h, "doc-link-current-list");
  assert.ok(Array.from(list.querySelectorAll("li"), (li) => li.textContent).includes("제목 위치"));
  const headingItem = Array.from(list.querySelectorAll("li")).find((li) => li.textContent === "제목 위치");
  headingItem.dispatchEvent({ type: "click", target: headingItem, bubbles: true });
  byId(h, "doc-link-current-label").value = "제목 링크";
  click(h, "btn-doc-link-apply");
  await flushAsyncTurns(6);
  const anchor = h.editor.querySelector("a[data-eo-link]");
  assert.ok(anchor?.getAttribute("href")?.startsWith("#eo-link-"));
  assert.equal(anchor.textContent, "제목 링크");

  await selectText(h, rangeOf(text, 0, text, 1));
  await run(h, "insert-link");
  click(h, "doc-link-tab-email");
  assert.equal(byId(h, "doc-link-pane-email").hidden, false);
  assert.equal(h.document.querySelector('#doc-link-dialog label[for="doc-link-email-address"]').textContent, "전자 메일 주소:");
  byId(h, "doc-link-email-label").value = "메일";
  byId(h, "doc-link-email-address").value = "me@example.com";
  click(h, "btn-doc-link-apply");
  await flushAsyncTurns(6);
  const mail = Array.from(h.editor.querySelectorAll("a[data-eo-link]")).find((a) => a.textContent === "메일");
  assert.equal(mail?.getAttribute("href"), "mailto:me@example.com");

  const links = h.host.__CONSORSOFFICE_DOC_LINK__;
  assert.equal(links.normalizeAnchor("#책갈피_1"), "#책갈피_1");
  assert.equal(links.normalizeAnchor("#a b"), null);
  assert.equal(links.normalizeEmail("a@b.co"), "mailto:a@b.co");
  assert.equal(links.normalizeEmail("javascript:alert(1)"), null);
});

test("표 속성 has the reference four tabs, sections, 50×50 icon cards, width and margin fields", async () => {
  const h = await createRunHarness([p("본문")]);
  const table = addTable(h);
  const cell = table.querySelector("td");
  await selectText(h, rangeOf(cell.firstChild, 0, cell.firstChild, 0));
  await run(h, "table-cell-props");
  const dlg = byId(h, "doc-table-props-dialog");
  assert.equal(dlg.open, true);
  assert.deepEqual(Array.from(dlg.querySelectorAll(".dialog-tab"), (el) => el.textContent.trim()), ["표", "행 및 열", "셀", "대체 텍스트"]);
  assert.deepEqual(Array.from(dlg.querySelectorAll(".dialog-footer .dialog-btn"), (el) => el.textContent.trim()), ["취소", "확인"]);
  assert.deepEqual(Array.from(dlg.querySelectorAll("#doc-tp-pane-table .dialog-section-title"), (el) => el.textContent.trim()), ["크기", "맞춤", "텍스트 배치", "기본 셀 여백"]);
  assert.deepEqual(Array.from(dlg.querySelectorAll('input[name="doc-tp-align"]'), (el) => el.closest("label").textContent.trim()), ["왼쪽", "가운데", "오른쪽"]);
  assert.deepEqual(Array.from(dlg.querySelectorAll('input[name="doc-tp-wrap"]'), (el) => el.closest("label").textContent.trim()), ["없음", "둘러싸기"]);
  for (const input of dlg.querySelectorAll('input[name="doc-tp-align"], input[name="doc-tp-wrap"], input[name="doc-tp-valign"]')) {
    const svg = input.closest("label").querySelector(".icon-radio-icon svg");
    assert.equal(svg.getAttribute("width"), "30");
    assert.equal(svg.getAttribute("height"), "30");
  }
  assert.equal(dlg.querySelector('input[name="doc-tp-align"]').closest("label").classList.contains("selected"), true);

  click(h, "doc-tp-tab-rows");
  assert.deepEqual(Array.from(dlg.querySelectorAll("#doc-tp-pane-rows .dialog-section-title"), (el) => el.textContent.trim()), ["행", "열"]);
  assert.ok(dlg.querySelector("#doc-tp-row-repeat")?.closest("label")?.textContent.includes("페이지마다 머리글 행 반복(H)"));
  byId(h, "doc-tp-row-repeat").checked = true;
  byId(h, "doc-tp-row-height-on").checked = true;
  fire(byId(h, "doc-tp-row-height-on"));
  byId(h, "doc-tp-row-height").value = "12";
  byId(h, "doc-table-col-width").value = "40";
  click(h, "btn-doc-table-props-ok");
  await flushAsyncTurns(6);
  assert.equal(dlg.open, false);
  assert.equal(table.dataset.eoHeaderRows, "1");
  assert.equal(table.querySelector("tr").dataset.eoRowHeightMm, "12");
  assert.equal(Number(table.querySelector("colgroup col").dataset.eoColTwips), Math.round(40 * (1440 / 25.4)));

  await selectText(h, rangeOf(cell.firstChild, 0, cell.firstChild, 0));
  await run(h, "table-cell-props");
  click(h, "doc-tp-tab-cell");
  assert.deepEqual(Array.from(dlg.querySelectorAll("#doc-tp-pane-cell .dialog-section-title"), (el) => el.textContent.trim()), ["크기", "세로 맞춤", "셀 여백"]);
  assert.deepEqual(Array.from(dlg.querySelectorAll('input[name="doc-tp-valign"]'), (el) => el.closest("label").textContent.trim()), ["위쪽", "가운데", "아래쪽"]);
  const middle = dlg.querySelector('input[name="doc-tp-valign"][value="middle"]');
  middle.checked = true;
  fire(middle);
  byId(h, "doc-tp-cell-margin-top").value = "3";
  click(h, "btn-doc-table-props-ok");
  await flushAsyncTurns(6);
  assert.equal(cell.style.verticalAlign, "middle");
  assert.equal(cell.dataset.eoVAlign, "middle");
  assert.match(cell.style.paddingTop, /px$/);

  await selectText(h, rangeOf(cell.firstChild, 0, cell.firstChild, 0));
  await run(h, "table-cell-props");
  click(h, "doc-tp-tab-alt");
  assert.equal(dlg.querySelector("#doc-tp-pane-alt .doc-tp-subhead")?.textContent, "대체 텍스트");
  byId(h, "doc-tp-alt-title").value = "매출 표";
  byId(h, "doc-tp-alt-desc").value = "분기별 매출";
  click(h, "btn-doc-table-props-ok");
  await flushAsyncTurns(6);
  assert.equal(table.dataset.eoAltTitle, "매출 표");
  assert.equal(table.dataset.eoAltDesc, "분기별 매출");
});

test("표 속성 표 tab applies table width, alignment, indent, wrapping and default cell margins", async () => {
  const h = await createRunHarness([p("본문")]);
  const table = addTable(h);
  const cell = table.querySelector("td");
  await selectText(h, rangeOf(cell.firstChild, 0, cell.firstChild, 0));
  await run(h, "table-cell-props");
  const dlg = byId(h, "doc-table-props-dialog");
  byId(h, "doc-tp-table-width-on").checked = true;
  fire(byId(h, "doc-tp-table-width-on"));
  byId(h, "doc-tp-table-width").value = "80";
  const right = dlg.querySelector('input[name="doc-tp-align"][value="right"]');
  right.checked = true;
  fire(right);
  assert.equal(right.closest("label").classList.contains("selected"), true);
  byId(h, "doc-tp-indent").value = "5";
  const wrap = dlg.querySelector('input[name="doc-tp-wrap"][value="around"]');
  wrap.checked = true;
  fire(wrap);
  byId(h, "doc-tp-margin-top").value = "2";
  click(h, "btn-doc-table-props-ok");
  await flushAsyncTurns(6);
  assert.equal(dlg.open, false);
  assert.equal(table.dataset.eoTableAlign, "right");
  assert.equal(table.style.marginLeft, "auto");
  assert.equal(table.dataset.eoTableWrap, "around");
  assert.equal(table.dataset.eoTableIndentMm, "5");
  const cols = Array.from(table.querySelectorAll("colgroup col"), (col) => Number(col.dataset.eoColTwips));
  assert.ok(Math.abs(cols.reduce((a, b) => a + b, 0) - Math.round(80 * (1440 / 25.4))) <= cols.length);
  const parsed = JSON.parse(table.dataset.eoCellMargins);
  assert.equal(parsed.top, 2);
  assert.match(cell.style.paddingTop, /px$/);
});
