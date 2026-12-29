import test from "node:test";
import assert from "node:assert/strict";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem, createMemoryStorage } from "./test-support/modules.mjs";
import { createRunHarness, p } from "./test-support/doc-run-harness.mjs";

const byId = (h, id) => h.document.getElementById(id);
const run = async (h, cmd) => {
  h.userClick(studioItem(h.document, cmd));
  await flushAsyncTurns(8);
};

test("PD-1118 mail merge data: Ask/Fill-in, Set Bookmark/Ref, Merge Record # and Merge Sequence #", async () => {
  const h = await createRunHarness([p("본문")]);
  const mm = h.host.__CONSORSOFFICE_DOC_MAILMERGE_DATA__;

  assert.equal(mm.formatMergeNumber(7, "000"), "007");
  assert.equal(mm.formatMergeNumber(12, "00"), "12");
  assert.equal(mm.formatMergeNumber(3, ""), "3");

  const template = "{{ASK:메모|메모 입력|기본}} {{REF:메모}} {{FILLIN:비고|없음}} {{SETBOOKMARK:책갈피1|{{성명}}}} {{REF:책갈피1}} {{MERGERC:000}} {{MERGESEQ:00}}";
  const prompts = mm.collectMergePrompts(template);
  assert.deepEqual(prompts.map((x) => [x.id, x.mapKey, x.label, x.defaultValue]), [
    ["ask:메모", "메모", "메모 입력", "기본"],
    ["fillin:비고", "FILLIN:비고", "비고", "없음"],
  ]);
  assert.deepEqual({ ...mm.defaultPromptValues(template) }, { "메모": "기본", "FILLIN:비고": "없음" });

  const bookmarks = Object.create(null);
  const opts = { prompts: { "메모": "긴급", "FILLIN:비고": "확인" }, bookmarks, recordNumber: 7, mergeSeq: 2 };
  const rendered = mm.renderMailMergeText(template, { 성명: "김철수" }, opts);
  assert.equal(rendered, " 긴급 확인 김철수 김철수 007 02");
  assert.equal(bookmarks["책갈피1"], "김철수");

  const rulesBookmarks = Object.create(null);
  const rules = mm.evalMailRules("{{SETBOOKMARK:별칭|고정}} {{REF:별칭}}", {}, { bookmarks: rulesBookmarks });
  assert.equal(rules, "고정 고정");
  assert.equal(rulesBookmarks["별칭"], "고정");
  const nestedBookmarks = Object.create(null);
  assert.equal(mm.renderMailMergeText("{{SETBOOKMARK:별칭|{{성명}}}} {{REF:별칭}}", { 성명: "이영희" }, { bookmarks: nestedBookmarks }), "이영희 이영희");
  assert.equal(mm.evalMailRules("{{REF:없음|대체}}", {}, {}), "대체");
});

test("PD-1118 mailings dialogs: envelope sizes, custom labels, print flow, rule kinds and persisted settings", async () => {
  const storage = createMemoryStorage();
  const h = await createRunHarness([p("본문")], { localStorage: storage });
  const editor = h.editor;
  const mailings = h.host.__CONSORSOFFICE_DOC_MAILINGS__;
  assert.ok(mailings);
  assert.equal(mailings.CUSTOM_LABEL_DEFAULTS.rows, 5);

  // Envelope with a chosen size and omitted sender, page break on the original body.
  const bodyP = editor.querySelector("p");
  await run(h, "doc-envelopes");
  const envDlg = byId(h, "doc-envelope-label-dialog");
  assert.equal(envDlg.open, true);
  byId(h, "doc-env-to").value = "부산시 해운대구";
  byId(h, "doc-env-from").value = "서울시 종로구";
  byId(h, "doc-env-size").value = "kr3";
  byId(h, "doc-env-omit-from").checked = true;
  h.userClick(byId(h, "btn-doc-env-lbl-ok"));
  await flushAsyncTurns(6);
  assert.equal(envDlg.open, false);
  const envelope = editor.querySelector(".eo-envelope-block");
  assert.ok(envelope);
  assert.equal(envelope.dataset.eoEnvelopeSize, "kr3");
  assert.equal(envelope.querySelector(".eo-envelope-from"), null);
  assert.equal(envelope.querySelector(".eo-envelope-to").textContent, "부산시 해운대구");
  assert.equal(bodyP.dataset.eoBreak, "page");
  assert.equal(mailings.readSettings().envelope.size, "kr3");
  assert.equal(mailings.readSettings().envelope.omitFrom, true);

  // Custom label sheet with limits validation, geometry and persisted settings.
  await run(h, "doc-labels");
  assert.equal(envDlg.open, true);
  const preset = byId(h, "doc-lbl-preset");
  preset.value = "custom";
  preset.dispatchEvent({ type: "change", bubbles: true });
  assert.equal(byId(h, "doc-lbl-custom-fields").hidden, false);
  byId(h, "doc-lbl-text").value = "{{성명}}";
  byId(h, "doc-lbl-custom-rows").value = "3";
  byId(h, "doc-lbl-custom-cols").value = "4";
  byId(h, "doc-lbl-custom-width").value = "50";
  byId(h, "doc-lbl-custom-height").value = "25";
  byId(h, "doc-lbl-custom-margin").value = "5";
  h.userClick(byId(h, "btn-doc-env-lbl-ok"));
  await flushAsyncTurns(6);
  const sheet = editor.querySelector(".eo-label-sheet");
  assert.ok(sheet);
  assert.equal(sheet.dataset.eoLabelPreset, "custom");
  assert.equal(sheet.dataset.eoLabelRows, "3");
  assert.equal(sheet.dataset.eoLabelCols, "4");
  assert.equal(sheet.dataset.eoLabelWidthMm, "50");
  assert.equal(sheet.dataset.eoLabelHeightMm, "25");
  assert.equal(sheet.dataset.eoLabelMarginMm, "5");
  assert.equal(sheet.querySelectorAll("td").length, 12);
  assert.equal(sheet.querySelector("col").style.width, "50mm");
  assert.equal(sheet.querySelector("td").style.height, "25mm");
  assert.equal(mailings.readSettings().label.preset, "custom");
  assert.equal(mailings.readSettings().label.custom.cols, 4);

  // Save payload keeps the envelope and label sheet metadata and rebuilds them on open.
  const blocks = h.host.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(editor);
  const opened = h.host.__CONSORSOFFICE_FILE_OPEN_DOC__.buildEditorNodes(blocks);
  const envSpec = opened.find((n) => String(n.attrs?.class || "").includes("eo-envelope-block"));
  assert.ok(envSpec);
  assert.equal(envSpec.data.eoEnvelopeSize, "kr3");
  assert.equal(envSpec.children.length, 1);
  assert.equal(envSpec.children[0].attrs.class, "eo-envelope-to");
  assert.equal(envSpec.children[0].children[0].v, "부산시 해운대구");
  const labelSpec = opened.find((n) => String(n.attrs?.class || "").includes("eo-label-sheet"));
  assert.ok(labelSpec);
  assert.equal(labelSpec.data.eoLabelPreset, "custom");
  assert.equal(labelSpec.data.eoLabelRows, "3");
  assert.equal(labelSpec.data.eoLabelCols, "4");
  assert.equal(labelSpec.data.eoLabelWidthMm, "50");
  assert.equal(labelSpec.data.eoLabelHeightMm, "25");
  assert.equal(labelSpec.data.eoLabelMarginMm, "5");
  assert.equal(labelSpec.style.width, "200mm");
  const labelTbody = labelSpec.children.find((c) => c.tag === "tbody");
  assert.equal(labelTbody.children.length, 3);
  assert.equal(labelTbody.children[0].children.length, 4);
  assert.equal(labelTbody.children[0].children[0].style.height, "25mm");

  // Out-of-range custom values keep the dialog open with a status message.
  await run(h, "doc-labels");
  byId(h, "doc-lbl-preset").value = "custom";
  byId(h, "doc-lbl-preset").dispatchEvent({ type: "change", bubbles: true });
  byId(h, "doc-lbl-custom-rows").value = "99";
  h.userClick(byId(h, "btn-doc-env-lbl-ok"));
  await flushAsyncTurns(6);
  assert.equal(envDlg.open, true);
  assert.match(byId(h, "doc-env-lbl-status").textContent, /범위/);

  h.userClick(envDlg.querySelector(".dialog-footer [data-dialog-close]"));

  // Direct printing sends the built envelope and its paper size to office-print's printFlow.
  const printApi = h.host.__CONSORSOFFICE_OFFICE_PRINT__;
  const originalPrintFlow = printApi.printFlow;
  const calls = [];
  printApi.printFlow = async (nodes, paper) => {
    calls.push({ nodes, paper });
    return true;
  };
  try {
    await run(h, "doc-envelopes");
    byId(h, "doc-env-size").value = "c5";
    h.userClick(byId(h, "btn-doc-env-lbl-print"));
    await flushAsyncTurns(8);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].nodes.length, 1);
    assert.equal(calls[0].nodes[0].className, "eo-envelope-block");
    assert.deepEqual(calls[0].paper, { widthMm: 229, heightMm: 162, marginMm: 10 });
    assert.equal(envDlg.open, false);

    await run(h, "doc-labels");
    byId(h, "doc-lbl-preset").value = "2x7";
    byId(h, "doc-lbl-preset").dispatchEvent({ type: "change", bubbles: true });
    h.userClick(byId(h, "btn-doc-env-lbl-print"));
    await flushAsyncTurns(8);
    assert.equal(calls.length, 2);
    assert.equal(calls[1].nodes[0].className, "eo-label-sheet");
    assert.deepEqual(calls[1].paper, { widthMm: 210, heightMm: 297, marginMm: 10 });
  } finally {
    printApi.printFlow = originalPrintFlow;
  }

  // A failing printFlow reports the failure instead of closing the dialog.
  printApi.printFlow = async () => false;
  try {
    await run(h, "doc-envelopes");
    h.userClick(byId(h, "btn-doc-env-lbl-print"));
    await flushAsyncTurns(8);
    assert.equal(envDlg.open, true);
    assert.match(byId(h, "doc-env-lbl-status").textContent, /인쇄를 시작하지 못했습니다/);
    h.userClick(envDlg.querySelector(".dialog-footer [data-dialog-close]"));
  } finally {
    printApi.printFlow = originalPrintFlow;
  }

  // Address block and greeting keep their settings across dialog opens.
  await run(h, "doc-address-block");
  byId(h, "doc-addr-map-name").value = "이름";
  byId(h, "doc-addr-inc-org").checked = false;
  byId(h, "doc-addr-map-name").dispatchEvent({ type: "input", bubbles: true });
  assert.match(byId(h, "doc-addr-preview").textContent, /\{\{이름\}\}/);
  assert.doesNotMatch(byId(h, "doc-addr-preview").textContent, /기관명/);
  h.userClick(byId(h, "btn-doc-addr-ok"));
  await flushAsyncTurns(6);
  assert.ok(editor.textContent.includes("{{이름}}"));

  await run(h, "doc-greeting-line");
  byId(h, "doc-greet-prefix").value = "안녕하세요,";
  byId(h, "doc-greet-suffix").value = " 귀하";
  h.userClick(byId(h, "btn-doc-greeting-ok"));
  await flushAsyncTurns(6);
  assert.ok(editor.textContent.includes("{{GREETING:안녕하세요,|성명| 귀하|고객님께,}}"));
  assert.equal(mailings.readSettings().greeting.prefix, "안녕하세요,");

  // All eight rule kinds insert the matching token and toggle the right rows.
  const cases = [
    ["if", ["doc-rule-field-row", "doc-rule-op-row", "doc-rule-compare-row", "doc-rule-true-row", "doc-rule-false-row"], "{{IF:"],
    ["next", [], "{{NEXT}}"],
    ["skipif", ["doc-rule-field-row", "doc-rule-op-row", "doc-rule-compare-row"], "{{SKIPIF:"],
    ["ask", ["doc-rule-bookmark-row", "doc-rule-prompt-row", "doc-rule-default-row"], "{{ASK:"],
    ["fill", ["doc-rule-prompt-row", "doc-rule-default-row"], "{{FILLIN:"],
    ["mergerec", ["doc-rule-format-row"], "{{MERGERC:"],
    ["mergeseq", ["doc-rule-format-row"], "{{MERGESEQ:"],
    ["setbookmark", ["doc-rule-bookmark-row", "doc-rule-bookmark-text-row"], "{{SETBOOKMARK:"],
  ];
  for (const [kind, visible, tokenStart] of cases) {
    await run(h, "doc-mail-rules");
    const kindSelect = byId(h, "doc-rule-kind");
    kindSelect.value = kind;
    kindSelect.dispatchEvent({ type: "change", bubbles: true });
    for (const id of [
      "doc-rule-field-row", "doc-rule-op-row", "doc-rule-compare-row", "doc-rule-true-row", "doc-rule-false-row",
      "doc-rule-bookmark-row", "doc-rule-prompt-row", "doc-rule-default-row", "doc-rule-bookmark-text-row", "doc-rule-format-row",
    ]) {
      assert.equal(byId(h, id).hidden, !visible.includes(id), kind + " row " + id);
    }
    if (kind === "ask") {
      byId(h, "doc-rule-bookmark").value = "메모";
      byId(h, "doc-rule-prompt").value = "메모 입력";
      byId(h, "doc-rule-ask-default").value = "기본";
    } else if (kind === "fill") {
      byId(h, "doc-rule-prompt").value = "비고";
      byId(h, "doc-rule-ask-default").value = "없음";
    } else if (kind === "mergerec" || kind === "mergeseq") {
      byId(h, "doc-rule-format").value = "000";
    } else if (kind === "setbookmark") {
      byId(h, "doc-rule-bookmark").value = "책갈피1";
      byId(h, "doc-rule-bookmark-text").value = "{{성명}}";
    }
    h.userClick(byId(h, "btn-doc-mail-rule-ok"));
    await flushAsyncTurns(6);
    assert.ok(editor.textContent.includes(tokenStart), kind + " token");
  }
  assert.equal(mailings.readSettings().rule.kind, "setbookmark");
  assert.equal(storage.getItem(mailings.STORAGE_KEY).includes("setbookmark"), true);

  // Verify 취소→확인 footer order across all mailings and mail-merge dialogs.
  const footerLabels = (id) => Array.from(byId(h, id).querySelectorAll(".dialog-footer .dialog-btn"), (b) => b.textContent.trim());
  assert.deepEqual(footerLabels("doc-envelope-label-dialog"), ["인쇄", "취소", "문서에 추가"]);
  assert.deepEqual(footerLabels("doc-address-block-dialog"), ["취소", "확인"]);
  assert.deepEqual(footerLabels("doc-greeting-dialog"), ["취소", "확인"]);
  assert.deepEqual(footerLabels("doc-mail-rules-dialog"), ["취소", "확인"]);

  // A fresh harness with the same storage restores the saved dialog values.
  const h2 = await createRunHarness([p("본문")], { localStorage: storage });
  await run(h2, "doc-envelopes");
  assert.equal(byId(h2, "doc-env-size").value, "c5");
  assert.equal(byId(h2, "doc-env-omit-from").checked, true);
  byId(h2, "doc-envelope-label-dialog").querySelector(".dialog-footer [data-dialog-close]");
  h2.userClick(byId(h2, "doc-envelope-label-dialog").querySelector(".dialog-footer [data-dialog-close]"));
});

test("PD-1118 mail merge wizard: document type, recipients, prompts, bookmarks and finish merge/print", async () => {
  const h = await createRunHarness([p("수신: {{성명}} [{{MERGERC:000}}/{{MERGESEQ:00}}] {{SETBOOKMARK:책갈피1|{{성명}}}} {{REF:책갈피1}} {{FILLIN:비고|기본}} {{ASK:메모|메모 입력|기본메모}}")]);
  const editor = h.editor;
  const mmDlg = byId(h, "doc-mailmerge-dialog");
  const inputDlg = byId(h, "doc-mailmerge-input-dialog");
  const loadFile = async (name, text) => {
    const input = byId(h, "doc-mailmerge-file-input");
    Object.defineProperty(input, "files", { configurable: true, value: [{ name, text: async () => text }] });
    input.dispatchEvent({ type: "change", target: input });
    await flushAsyncTurns(10);
  };
  const answerPrompts = async (values) => {
    assert.equal(inputDlg.open, true);
    for (const input of byId(h, "doc-mailmerge-input-rows").querySelectorAll("[data-mm-prompt-key]")) {
      const key = input.dataset.mmPromptKey;
      input.value = values[key] ?? input.value;
    }
    h.userClick(byId(h, "btn-doc-mailmerge-input-ok"));
    await flushAsyncTurns(10);
    assert.equal(inputDlg.open, false);
  };

  await run(h, "doc-mod-mailmerge");
  assert.equal(mmDlg.open, true);
  assert.equal(byId(h, "doc-mailmerge-type").value, "letter");

  // Wizard step buttons mark the current step and the document type is persisted.
  h.userClick(mmDlg.querySelector('[data-mm-step="2"]'));
  assert.equal(mmDlg.querySelector('[data-mm-step="2"]').getAttribute("aria-current"), "step");
  assert.equal(mmDlg.querySelector('[data-mm-step="2"]').classList.contains("dialog-btn-primary"), true);
  assert.equal(mmDlg.querySelector('[data-mm-step="1"]').getAttribute("aria-current"), "false");
  const typeSelect = byId(h, "doc-mailmerge-type");
  typeSelect.value = "envelope";
  typeSelect.dispatchEvent({ type: "change", bubbles: true });
  assert.equal(h.host.__CONSORSOFFICE_DOC_MAILINGS__.readSettings().mailMerge.documentType, "envelope");

  await loadFile("people.csv", "성명,부서\n김철수,기획팀\n이영희,개발팀\n박민수,총무팀\n");
  assert.equal(byId(h, "doc-mailmerge-recipients").hidden, false);
  assert.equal(byId(h, "doc-mailmerge-recipients-count").textContent, "3 / 3 선택");
  assert.equal(byId(h, "doc-mm-finish-row").hidden, false);
  assert.equal(byId(h, "btn-doc-mailmerge-all").hidden, false);

  // Exclude the second recipient, then cycle through the remaining two.
  const boxes = Array.from(byId(h, "doc-mailmerge-recipients-list").querySelectorAll("input")).filter((el) => el.type === "checkbox");
  assert.equal(boxes.length, 3);
  boxes[1].checked = false;
  byId(h, "doc-mailmerge-recipients-list").dispatchEvent({ type: "change", target: boxes[1] });
  assert.equal(byId(h, "doc-mailmerge-recipients-count").textContent, "2 / 3 선택");
  assert.equal(byId(h, "doc-mailmerge-rec-label").textContent, "1 / 2");
  h.userClick(byId(h, "btn-doc-mailmerge-next"));
  assert.equal(byId(h, "doc-mailmerge-rec-label").textContent, "2 / 2");
  assert.equal(byId(h, "doc-mailmerge-rows").querySelector(".doc-mm-val").value, "박민수");
  h.userClick(byId(h, "btn-doc-mailmerge-next"));
  assert.equal(byId(h, "doc-mailmerge-rec-label").textContent, "1 / 2");
  h.userClick(byId(h, "btn-doc-mailmerge-recipients-none"));
  assert.equal(byId(h, "doc-mailmerge-recipients-count").textContent, "0 / 3 선택");
  assert.equal(byId(h, "doc-mailmerge-nav").hidden, true);
  h.userClick(byId(h, "btn-doc-mailmerge-recipients-all"));
  assert.equal(byId(h, "doc-mailmerge-recipients-count").textContent, "3 / 3 선택");
  assert.equal(byId(h, "doc-mailmerge-nav").hidden, false);

  // Preview shows Merge Record #, Fill-in default and Set Bookmark/Ref per record.
  h.userClick(byId(h, "btn-doc-mailmerge-preview"));
  assert.equal(byId(h, "doc-mailmerge-preview").hidden, false);
  assert.equal(byId(h, "doc-mailmerge-preview").textContent, "수신: 김철수 [001/01] 김철수 김철수 기본 ");

  // Single-record merge asks for the Ask/Fill-in prompts, then writes a bookmark and resolves REF.
  h.userClick(byId(h, "btn-doc-mailmerge-apply"));
  await flushAsyncTurns(6);
  assert.deepEqual(
    Array.from(inputDlg.querySelectorAll(".dialog-footer .dialog-btn"), (b) => b.textContent.trim()),
    ["취소", "확인"],
  );
  await answerPrompts({ "메모": "긴급", "FILLIN:비고": "확인" });
  assert.equal(mmDlg.open, false);
  assert.equal(editor.querySelectorAll(".eo-bookmark-start").length, 1);
  assert.equal(editor.querySelector(".eo-bookmark-start").dataset.eoBookmarkStart, "책갈피1");
  assert.equal(editor.querySelector(".eo-bookmark-end").dataset.eoBookmarkEnd, "책갈피1");
  assert.equal(editor.textContent, "수신: 김철수 [001/01] 김철수 김철수 확인 ");

  // Bookmark markers produced by SETBOOKMARK round-trip through save payload and open builder.
  const bmBlocks = h.host.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(editor);
  const bmOpened = h.host.__CONSORSOFFICE_FILE_OPEN_DOC__.buildEditorNodes(bmBlocks);
  const bmStarts = bmOpened.flatMap((n) => n.children || []).filter((c) => c.data?.eoBookmarkStart === "책갈피1");
  const bmEnds = bmOpened.flatMap((n) => n.children || []).filter((c) => c.data?.eoBookmarkEnd === "책갈피1");
  assert.equal(bmStarts.length, 1);
  assert.equal(bmEnds.length, 1);

  // Batch merge for all recipients skips the excluded record, paginates and answers prompts once.
  editor.replaceChildren(h.document.createElement("p"));
  editor.firstChild.textContent = "수신: {{성명}} [{{MERGERC:000}}/{{MERGESEQ:00}}] {{SETBOOKMARK:책갈피1|{{성명}}}} {{REF:책갈피1}} {{FILLIN:비고|기본}}";
  await run(h, "doc-mod-mailmerge");
  const boxes2 = Array.from(byId(h, "doc-mailmerge-recipients-list").querySelectorAll("input")).filter((el) => el.type === "checkbox");
  assert.equal(boxes2.length, 3);
  boxes2[1].checked = false;
  byId(h, "doc-mailmerge-recipients-list").dispatchEvent({ type: "change", target: boxes2[1] });
  h.userClick(byId(h, "btn-doc-mailmerge-finish-edit"));
  await flushAsyncTurns(6);
  await answerPrompts({ "FILLIN:비고": "확인" });
  assert.equal(mmDlg.open, false);
  const ps = editor.querySelectorAll("p");
  assert.equal(ps.length, 2);
  assert.equal(ps[0].textContent, "수신: 김철수 [001/01] 김철수 김철수 확인");
  assert.equal(ps[1].textContent, "수신: 박민수 [003/02] 박민수 박민수 확인");
  assert.equal(ps[1].dataset.eoBreak, "page");
  assert.equal(ps[0].querySelectorAll(".eo-bookmark-start").length, 1);
  assert.equal(ps[1].querySelector(".eo-bookmark-start").dataset.eoBookmarkStart, "책갈피1");

  // Print finish runs the office print job after the merge.
  const printApi = h.host.__CONSORSOFFICE_OFFICE_PRINT__;
  const originalPrint = printApi.print;
  let printed = 0;
  printApi.print = async () => { printed += 1; return true; };
  try {
    editor.replaceChildren(h.document.createElement("p"));
    editor.firstChild.textContent = "수신: {{성명}}";
    await run(h, "doc-mod-mailmerge");
    h.userClick(byId(h, "btn-doc-mailmerge-finish-print"));
    await flushAsyncTurns(8);
    assert.equal(printed, 1);
    assert.equal(mmDlg.open, false);
    assert.match(byId(h, "status-command-feedback").textContent, /전체 레코드 병합 완료 \(2건\)/);
  } finally {
    printApi.print = originalPrint;
  }

  // Rule-only document merges without requiring data-source field values.
  const hRuleOnly = await createRunHarness([p("{{ASK:안건|안건 입력|정기}}안건={{REF:안건}} / {{FILLIN:장소|본관}} / #{{MERGERC:00}} / {{SETBOOKMARK:요약|완료}}({{REF:요약}})")]);
  await run(hRuleOnly, "doc-mod-mailmerge");
  hRuleOnly.userClick(byId(hRuleOnly, "btn-doc-mailmerge-apply"));
  await flushAsyncTurns(6);
  const roInputDlg = byId(hRuleOnly, "doc-mailmerge-input-dialog");
  assert.equal(roInputDlg.open, true);
  for (const input of byId(hRuleOnly, "doc-mailmerge-input-rows").querySelectorAll("[data-mm-prompt-key]")) {
    if (input.dataset.mmPromptKey === "안건") input.value = "예산";
    if (input.dataset.mmPromptKey === "FILLIN:장소") input.value = "대회의실";
  }
  hRuleOnly.userClick(byId(hRuleOnly, "btn-doc-mailmerge-input-ok"));
  await flushAsyncTurns(10);
  assert.equal(roInputDlg.open, false);
  assert.equal(hRuleOnly.editor.textContent, "안건=예산 / 대회의실 / #01 / 완료(완료)");
});
