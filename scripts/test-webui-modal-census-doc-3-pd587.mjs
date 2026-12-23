import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";
import { createRunHarness, rangeOf, p } from "./test-support/doc-run-harness.mjs";
import { readText } from "./test-support/read-text.mjs";

// 모달 전수 매칭 배치 7(PD-587): 날짜 및 시간·각주 및 미주 대화상자를 참조 대화상자의 구조·치수·동작에 맞춘다.
// 상호 참조는 참조 앱 번들에 대응 창( nib·문자열·클래스 )이 없어 손대지 않는다.

const byId = (h, id) => h.document.getElementById(id);
const click = (h, id) => h.userClick(byId(h, id));
const run = async (h, cmd) => {
  h.userClick(studioItem(h.document, cmd));
  await flushAsyncTurns(8);
};
const fire = (el, type = "change") => el.dispatchEvent(new Event(type, { bubbles: true }));
const selectText = async (h) => {
  const text = h.blocks[0].firstChild;
  h.selection.addRange(rangeOf(text, 1, text, 1));
  h.document.dispatchEvent(new Event("selectionchange"));
  await flushAsyncTurns(8);
};
const tokens = readText(fileURLToPath(new URL("../crates/consorsoffice-app/ui/tokens.css", import.meta.url)));
const shellCss = readText(fileURLToPath(new URL("../crates/consorsoffice-app/ui/shell.css", import.meta.url)));

test("날짜 및 시간 and 각주 및 미주 dialogs carry the reference widths and structure tokens", () => {
  for (const [token, value] of [
    ["--modal-dt-dialog-width", "480px"],
    ["--modal-dt-list-width", "219px"],
    ["--modal-dt-list-height", "281px"],
    ["--modal-dt-side-width", "198px"],
    ["--modal-dt-button-width", "70px"],
    ["--modal-nt-dialog-width", "315px"],
    ["--modal-nt-label-col", "111px"],
    ["--modal-nt-control-width", "154px"],
    ["--modal-nt-input-width", "150px"],
    ["--modal-nt-button-width", "64px"],
  ]) {
    assert.match(tokens, new RegExp(`${token}:\\s*${value};`), token);
  }
  assert.match(shellCss, /#doc-datetime-dialog\s*\{\s*width:\s*min\(var\(--modal-dt-dialog-width\)/);
  assert.match(shellCss, /#doc-note-dialog\s*\{\s*width:\s*min\(var\(--modal-nt-dialog-width\)/);
});

test("날짜 및 시간 has the reference format list, language, calendar, auto-update checkbox and footer buttons", async () => {
  const h = await createRunHarness([p("앞뒤")]);
  await selectText(h);
  await run(h, "insert-datetime");
  assert.equal(byId(h, "doc-datetime-dialog").open, true);
  assert.equal(byId(h, "doc-datetime-title").textContent, "날짜 및 시간");
  assert.deepEqual(Array.from(h.document.querySelectorAll("#doc-datetime-dialog .dialog-label"), (el) => el.textContent.trim()), [
    "사용 가능한 형식:",
    "언어:",
    "달력 종류:",
  ]);
  const list = byId(h, "doc-dt-format");
  const items = () => Array.from(list.querySelectorAll("li"));
  assert.equal(items().length, 9);
  assert.equal(items()[0].getAttribute("aria-selected"), "true");
  assert.match(items()[0].textContent, /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(Array.from(byId(h, "doc-dt-language").querySelectorAll("option"), (el) => el.textContent), ["한국어", "영어"]);
  assert.deepEqual(Array.from(byId(h, "doc-dt-calendar").querySelectorAll("option"), (el) => el.textContent), ["서기", "단기"]);
  assert.equal(byId(h, "doc-dt-update").closest("label").textContent.trim(), "자동으로 업데이트");
  assert.deepEqual(Array.from(h.document.querySelectorAll("#doc-datetime-dialog .dialog-footer .dialog-btn"), (el) => el.textContent.trim()), ["취소", "확인", "기본값…"]);
  const api = h.host.__CONSORSOFFICE_DOC_WORD_FIELDS__;
  const at = new Date(2026, 10, 28, 15, 5, 9);
  assert.equal(api.formatPicture("yyyy-MM-dd", at, { language: "en", calendar: "dangi" }), "4359-11-28");
  assert.equal(api.formatPicture("yyyy'년' M'월' d'일' dddd", at, { language: "ko" }), "2026년 11월 28일 토요일");
  assert.equal(api.formatPicture("yyyy. M. d. dddd", at, { language: "en" }), "2026. 11. 28. Saturday");
  assert.equal(api.formatPicture("AM/PM h:mm", at, { language: "en" }), "PM 3:05");
});

test("날짜 및 시간 previews the chosen language and calendar, inserts the field and 기본값 restores the defaults", async () => {
  const h = await createRunHarness([p("앞뒤")]);
  await selectText(h);
  await run(h, "insert-datetime");
  const language = byId(h, "doc-dt-language");
  language.value = "en";
  fire(language);
  const calendar = byId(h, "doc-dt-calendar");
  calendar.value = "dangi";
  fire(calendar);
  const items = Array.from(byId(h, "doc-dt-format").querySelectorAll("li"));
  assert.match(items[0].textContent, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(Number(items[0].textContent.slice(0, 4)) > 4000, "Dangi year is shown in the preview");
  const chosen = items.find((li) => li.dataset.value === "yyyy'년' M'월' d'일'");
  chosen.dispatchEvent({ type: "click", target: chosen, bubbles: true });
  assert.equal(chosen.getAttribute("aria-selected"), "true");
  byId(h, "doc-dt-update").checked = true;
  click(h, "btn-doc-dt-ok");
  await flushAsyncTurns(6);
  const field = h.editor.querySelector("[data-eo-field-code]");
  assert.equal(field.dataset.eoFieldCode, "DATE \\@ \"yyyy'년' M'월' d'일'\"");
  assert.equal(field.dataset.eoDateLanguage, "en");
  assert.equal(field.dataset.eoDateCalendar, "dangi");
  assert.ok(field.textContent.startsWith(String(new Date().getFullYear() + 2333) + "년 "), field.textContent);
  const api = h.host.__CONSORSOFFICE_DOC_WORD_FIELDS__;
  api.updateFields(h.editor, new Date(2026, 10, 28, 15, 5, 9));
  assert.match(field.textContent, /년/);
  await run(h, "insert-datetime");
  const again = byId(h, "doc-dt-language");
  again.value = "en";
  fire(again);
  byId(h, "doc-dt-calendar").value = "dangi";
  fire(byId(h, "doc-dt-calendar"));
  click(h, "btn-doc-dt-default");
  assert.equal(byId(h, "doc-dt-language").value, "ko");
  assert.equal(byId(h, "doc-dt-calendar").value, "ad");
  assert.equal(byId(h, "doc-dt-update").checked, false);
  const first = byId(h, "doc-dt-format").querySelector("li");
  assert.equal(first.getAttribute("aria-selected"), "true");
  assert.equal(first.dataset.value, "yyyy-MM-dd");
});

test("각주 및 미주 has the reference radio group, three fields, number formats and buttons; 삽입 inserts the chosen kind", async () => {
  const h = await createRunHarness([p("가나다라마바사")]);
  await selectText(h);
  await run(h, "mod-footnote");
  assert.equal(byId(h, "doc-note-dialog").open, true);
  assert.equal(byId(h, "doc-note-title").textContent, "각주 및 미주");
  assert.deepEqual(Array.from(h.document.querySelectorAll("#doc-note-dialog .dialog-section-title"), (el) => el.textContent.trim()), ["서식"]);
  assert.deepEqual(Array.from(h.document.querySelectorAll('input[name="doc-note-kind"]'), (el) => el.closest("label").textContent.trim()), ["각주", "미주"]);
  assert.equal(byId(h, "doc-note-kind-footnote").checked, true);
  assert.deepEqual(Array.from(h.document.querySelectorAll("#doc-note-dialog .dialog-label"), (el) => el.textContent.trim()), ["번호 서식:", "시작 번호:", "번호 매기기:"]);
  assert.deepEqual(Array.from(byId(h, "doc-note-format").querySelectorAll("option"), (el) => el.textContent), [
    "1, 2, 3, …",
    "a, b, c, …",
    "A, B, C, …",
    "ⅰ, ⅱ, ⅲ, …",
    "Ⅰ, Ⅱ, Ⅲ, …",
    "*, †, ‡, …",
    "가, 나, 다 …",
    "ㄱ, ㄴ, ㄷ …",
    "일, 이, 삼 …",
    "일, 십, 백 …",
  ]);
  assert.deepEqual(Array.from(byId(h, "doc-note-numbering").querySelectorAll("option"), (el) => el.textContent), [
    "이어서",
    "페이지마다 다시 매기기",
    "구역마다 다시 매기기",
  ]);
  assert.deepEqual(Array.from(h.document.querySelectorAll("#doc-note-dialog .dialog-footer .dialog-btn"), (el) => el.textContent.trim()), ["취소", "삽입", "적용"]);
  const endnote = byId(h, "doc-note-kind-endnote");
  endnote.checked = true;
  fire(endnote);
  byId(h, "doc-note-format").value = "upperRoman";
  fire(byId(h, "doc-note-format"));
  byId(h, "doc-note-start").value = "3";
  click(h, "btn-doc-note-insert");
  await flushAsyncTurns(8);
  assert.equal(byId(h, "doc-note-dialog").open, false);
  const ref = h.editor.querySelector('sup.eo-note-ref[data-eo-note-kind="endnote"]');
  assert.equal(ref?.textContent, "III)");
  assert.equal(h.editor.querySelector('section[data-eo-notes="endnote"] .eo-doc-note-num')?.textContent, "III)");
  assert.equal(h.editor.dataset.eoNoteFormatEndnote, "upperRoman");
  assert.equal(h.editor.dataset.eoNoteStartEndnote, "3");
});

test("각주 및 미주 적용 renumbers existing notes, resets with the next dialog and mod-endnote checks 미주", async () => {
  const h = await createRunHarness([p("첫째 둘째")]);
  const notes = h.host.__CONSORSOFFICE_DOC_NOTES__;
  assert.equal(notes.formatNoteNumber(1, "lowerLetter"), "a");
  assert.equal(notes.formatNoteNumber(27, "upperLetter"), "AA");
  assert.equal(notes.formatNoteNumber(4, "lowerRoman"), "iv");
  assert.equal(notes.formatNoteNumber(3, "symbol"), "‡");
  assert.equal(notes.formatNoteNumber(2, "hangul"), "나");
  assert.equal(notes.formatNoteNumber(12, "korean"), "십이");
  assert.equal(notes.noteLabel(2, "decimal"), "2)");
  assert.equal(notes.noteLabel(2, "symbol"), "†");
  const api = h.host.__CONSORSOFFICE_DOC_NOTES_API__;
  await selectText(h);
  api.insertNote("footnote", "첫째");
  api.insertNote("footnote", "둘째");
  api.insertNote("endnote", "미주");
  await flushAsyncTurns(6);
  await run(h, "mod-footnote");
  byId(h, "doc-note-format").value = "lowerLetter";
  fire(byId(h, "doc-note-format"));
  byId(h, "doc-note-start").value = "2";
  click(h, "btn-doc-note-apply");
  await flushAsyncTurns(6);
  assert.deepEqual(
    Array.from(h.editor.querySelectorAll('sup.eo-note-ref[data-eo-note-kind="footnote"]'), (el) => el.textContent),
    ["b)", "c)"],
  );
  assert.equal(h.editor.dataset.eoNoteFormatFootnote, "lowerLetter");
  assert.equal(h.editor.dataset.eoNoteStartFootnote, "2");
  await run(h, "mod-endnote");
  assert.equal(byId(h, "doc-note-kind-endnote").checked, true);
  assert.equal(byId(h, "doc-note-format").value, "decimal");
  assert.equal(byId(h, "doc-note-start").value, "1");
  click(h, "btn-doc-note-insert");
  await flushAsyncTurns(6);
  assert.deepEqual(
    Array.from(h.editor.querySelectorAll('sup.eo-note-ref[data-eo-note-kind="endnote"]'), (el) => el.textContent),
    ["1)", "2)"],
  );
});
