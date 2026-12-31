import test from "node:test";
import assert from "node:assert/strict";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { createMemoryStorage, studioItem } from "./test-support/modules.mjs";
import { createRunHarness, p } from "./test-support/doc-run-harness.mjs";

const byId = (h, id) => h.document.getElementById(id);
const run = async (h, cmd) => {
  h.userClick(studioItem(h.document, cmd));
  await flushAsyncTurns(8);
};
const tab = async (h, name) => {
  h.userClick(h.document.querySelector(`#doc-options-dialog [data-opt-tab="${name}"]`));
  await flushAsyncTurns(3);
};
const rowsOf = (h, id) => [...byId(h, id).querySelectorAll(".doc-opt-lang-row")];
const codesOf = (h, id) => rowsOf(h, id).map((row) => row.dataset.langCode);
const textOf = (h, id, code) => {
  const row = byId(h, id).querySelector(`[data-lang-code="${code}"]`);
  return row ? [...row.children].map((child) => child.textContent).filter(Boolean).join(" ") : "";
};
const selectRow = (h, id, code) => h.userClick(byId(h, id).querySelector(`[data-lang-code="${code}"]`));
const confirm = async (h) => {
  h.userClick(byId(h, "btn-doc-opt-ok"));
  await flushAsyncTurns(6);
};

test("PD-1144 language tab shows ConsorsOffice display language and authoring/proofing sections with preferred rows", async () => {
  const h = await createRunHarness([p("본문")]);
  await run(h, "doc-options");
  await tab(h, "language");

  const panel = h.document.querySelector('#doc-options-dialog [data-opt-panel="language"]');
  assert.deepEqual([...panel.querySelectorAll("legend")].map((el) => el.textContent), ["ConsorsOffice 표시 언어", "ConsorsOffice 작성 언어 및 교정"]);
  assert.deepEqual([...panel.querySelectorAll("button")].map((el) => el.textContent), [
    "언어 추가(N)…", "위로 이동(U)", "아래로 이동(O)", "기본으로 설정(S)",
    "언어 추가(A)…", "제거(R)", "기본으로 설정(S)",
  ]);

  assert.deepEqual(codesOf(h, "doc-opt-display-list"), ["system", "ko-KR"]);
  assert.match(textOf(h, "doc-opt-display-list", "system"), /Windows와 동일 \[한국어\] <기본 설정>/);
  assert.match(textOf(h, "doc-opt-display-list", "ko-KR"), /한국어/);
  assert.equal(byId(h, "btn-doc-opt-display-up").disabled, true);
  assert.equal(byId(h, "btn-doc-opt-display-down").disabled, false);
  assert.equal(byId(h, "btn-doc-opt-display-preferred").disabled, true);

  assert.deepEqual(codesOf(h, "doc-opt-authoring-list"), ["ko-KR", "en-US"]);
  assert.match(textOf(h, "doc-opt-authoring-list", "ko-KR"), /한국어 <기본 설정> 교정이 설치됨/);
  assert.match(textOf(h, "doc-opt-authoring-list", "en-US"), /영어\(미국\) 교정이 설치됨/);
  assert.equal(byId(h, "btn-doc-opt-authoring-remove").disabled, true);
  assert.equal(byId(h, "btn-doc-opt-authoring-preferred").disabled, true);
  assert.equal(byId(h, "btn-doc-opt-authoring-add").disabled, false);
});

test("PD-1144 display language reorder and add dialog persist and mark language packs as installable", async () => {
  const storage = createMemoryStorage();
  const h = await createRunHarness([p("본문")], { localStorage: storage });
  const opts = h.host.__CONSORSOFFICE_DOC_OPTIONS__;
  await run(h, "doc-options");
  await tab(h, "language");

  selectRow(h, "doc-opt-display-list", "ko-KR");
  h.userClick(byId(h, "btn-doc-opt-display-up"));
  assert.deepEqual(codesOf(h, "doc-opt-display-list"), ["ko-KR", "system"]);
  assert.match(textOf(h, "doc-opt-display-list", "ko-KR"), /<기본 설정>/);
  assert.equal(byId(h, "btn-doc-opt-display-up").disabled, true);
  assert.equal(byId(h, "btn-doc-opt-display-down").disabled, false);
  assert.equal(byId(h, "btn-doc-opt-display-preferred").disabled, true);
  h.userClick(byId(h, "btn-doc-opt-display-down"));
  assert.deepEqual(codesOf(h, "doc-opt-display-list"), ["system", "ko-KR"]);

  h.userClick(byId(h, "btn-doc-opt-display-add"));
  await flushAsyncTurns(2);
  assert.equal(byId(h, "doc-opt-display-add-dialog").open, true);
  assert.equal(byId(h, "doc-opt-display-add-title").textContent, "표시 언어 설치");
  assert.equal(byId(h, "doc-opt-display-add-preferred").checked, true);
  assert.deepEqual(
    [...byId(h, "doc-opt-display-add-list").querySelectorAll(".doc-opt-lang-row")].map((el) => el.dataset.langCode),
    [
      "af-ZA", "sq-AL", "am-ET", "ar-SA", "hy-AM", "as-IN", "az-Latn-AZ", "be-BY", "bg-BG", "ca-ES",
      "zh-CN", "zh-TW", "hr-HR", "cs-CZ", "da-DK", "nl-NL", "en-US", "en-GB", "et-EE", "fil-PH",
      "fi-FI", "fr-FR", "gl-ES", "ka-GE", "de-DE", "el-GR", "gu-IN", "he-IL", "hi-IN", "hu-HU",
      "is-IS", "id-ID", "ga-IE", "it-IT", "ja-JP", "kn-IN", "kk-KZ", "km-KH", "sw-KE", "kok-IN",
      "ko-KR", "ky-KG", "lv-LV", "lt-LT", "lb-LU", "mk-MK", "ms-MY",
    ],
  );
  assert.equal(byId(h, "doc-opt-display-add-list").querySelector(".doc-opt-lang-row.active")?.dataset.langCode, "en-US");
  assert.match(textOf(h, "doc-opt-display-add-list", "en-US"), /영어\(미국\) \[English\]/);
  h.userClick(byId(h, "btn-doc-opt-display-add-ok"));
  await flushAsyncTurns(3);
  assert.equal(byId(h, "doc-opt-display-add-dialog").open, false);
  assert.deepEqual(codesOf(h, "doc-opt-display-list"), ["en-US", "system", "ko-KR"]);
  assert.match(textOf(h, "doc-opt-display-list", "en-US"), /영어\(미국\) <기본 설정> 설치 가능/);
  assert.deepEqual(opts.displayLanguages(), ["system", "ko-KR"], "draft changes wait for OK");

  await confirm(h);
  assert.deepEqual(opts.displayLanguages(), ["en-US", "system", "ko-KR"]);
  assert.equal(h.document.documentElement.dataset.eoDisplayLanguages, "en-US system ko-KR");
  const saved = JSON.parse(storage.getItem("consorsoffice.doc-options"));
  assert.deepEqual(saved.displayLanguages, ["en-US", "system", "ko-KR"]);
});

test("PD-1144 authoring preferred language applies to the document, status bar and save roundtrip", async () => {
  const storage = createMemoryStorage();
  const h = await createRunHarness([p("본문")], { localStorage: storage });
  const opts = h.host.__CONSORSOFFICE_DOC_OPTIONS__;
  h.host.__CONSORSOFFICE_DOC_STATUS_TEXT__.render({ document: h.document, module: "DOC", current: 1, total: 1, insertMode: "삽입" });
  assert.equal(byId(h, "status-doc-language").textContent, "한국어");

  await run(h, "doc-options");
  await tab(h, "language");
  selectRow(h, "doc-opt-authoring-list", "en-US");
  assert.equal(byId(h, "btn-doc-opt-authoring-preferred").disabled, false);
  h.userClick(byId(h, "btn-doc-opt-authoring-preferred"));
  assert.deepEqual(codesOf(h, "doc-opt-authoring-list"), ["en-US", "ko-KR"]);
  assert.match(textOf(h, "doc-opt-authoring-list", "en-US"), /영어\(미국\) <기본 설정> 교정이 설치됨/);
  assert.equal(byId(h, "btn-doc-opt-authoring-remove").disabled, true);

  await confirm(h);
  assert.equal(opts.defaultLanguage(), "en-US");
  assert.deepEqual(opts.authoringLanguages(), ["en-US", "ko-KR"]);
  assert.equal(h.document.documentElement.dataset.eoDefaultLanguage, "en-US");
  assert.equal(h.document.documentElement.dataset.eoAuthoringLanguages, "en-US ko-KR");
  assert.equal(byId(h, "status-doc-language").textContent, "영어(미국)");
  const meta = h.host.__CONSORSOFFICE_SAVE_DOC_META__.readWordMeta(h.editor.dataset.eoWordMeta);
  assert.equal(meta.language, "en-US");

  await run(h, "doc-options");
  await tab(h, "language");
  assert.deepEqual(codesOf(h, "doc-opt-authoring-list"), ["en-US", "ko-KR"]);
  assert.equal(byId(h, "doc-opt-authoring-list").querySelector(".doc-opt-lang-row.active")?.dataset.langCode, "en-US");
});

test("PD-1144 authoring add/remove keeps one language and cancel discards drafts", async () => {
  const storage = createMemoryStorage();
  const h = await createRunHarness([p("본문")], { localStorage: storage });
  const opts = h.host.__CONSORSOFFICE_DOC_OPTIONS__;
  await run(h, "doc-options");
  await tab(h, "language");

  h.userClick(byId(h, "btn-doc-opt-authoring-add"));
  await flushAsyncTurns(2);
  assert.equal(byId(h, "doc-opt-authoring-add-dialog").open, true);
  assert.deepEqual(codesOf(h, "doc-opt-authoring-add-list"), ["en-GB", "ja-JP", "zh-CN", "zh-TW"]);
  selectRow(h, "doc-opt-authoring-add-list", "ja-JP");
  h.userClick(byId(h, "btn-doc-opt-authoring-add-ok"));
  await flushAsyncTurns(3);
  assert.deepEqual(codesOf(h, "doc-opt-authoring-list"), ["ko-KR", "en-US", "ja-JP"]);
  h.userClick(byId(h, "btn-doc-opt-authoring-remove"));
  assert.deepEqual(codesOf(h, "doc-opt-authoring-list"), ["ko-KR", "en-US"]);
  selectRow(h, "doc-opt-authoring-list", "en-US");
  h.userClick(byId(h, "btn-doc-opt-authoring-preferred"));
  assert.deepEqual(codesOf(h, "doc-opt-authoring-list"), ["en-US", "ko-KR"]);
  assert.equal(byId(h, "btn-doc-opt-authoring-remove").disabled, true, "the preferred language cannot be removed");
  selectRow(h, "doc-opt-authoring-list", "ko-KR");
  h.userClick(byId(h, "btn-doc-opt-authoring-remove"));
  assert.deepEqual(codesOf(h, "doc-opt-authoring-list"), ["en-US"]);
  assert.equal(byId(h, "btn-doc-opt-authoring-remove").disabled, true);
  assert.deepEqual(opts.authoringLanguages(), ["ko-KR", "en-US"], "draft changes wait for OK");

  h.userClick(h.document.querySelector("#doc-options-dialog [data-dialog-close]"));
  await flushAsyncTurns(4);
  assert.deepEqual(opts.authoringLanguages(), ["ko-KR", "en-US"]);
  assert.equal(storage.getItem("consorsoffice.doc-options"), null);
});
