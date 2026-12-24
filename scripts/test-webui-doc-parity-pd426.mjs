import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";

const byId = (h, id) => h.document.getElementById(id);

test("PD-426: 서식 파일 갤러리, 도형·차트 재편집, 양식 컨트롤 토글·저장, 편지 병합 데이터 원본·미리 보기·일괄 병합", async () => {
  const h = await createWorkspaceHarness({ search: "?module=DOC&win=w-doc-pd426" });
  await flushAsyncTurns(10);

  // 1. Template gallery via native menu file:doc-template-new
  assert.equal(h.host.__CONSORSOFFICE_NATIVE_MENU__("file:doc-template-new"), true);
  const tplDlg = byId(h, "doc-template-dialog");
  assert.equal(tplDlg.open, true);
  h.userClick(tplDlg.querySelector('[data-template-id="minutes"]'));
  h.userClick(byId(h, "btn-doc-template-ok"));
  assert.equal(tplDlg.open, false);
  assert.match(byId(h, "doc-editor").textContent, /회의록/);

  // 2. Insert shape, then double-click to re-edit format and text in-place
  assert.equal(h.host.__CONSORSOFFICE_NATIVE_MENU__("insert:shape"), true);
  await flushAsyncTurns(5);
  const shapeDlg = byId(h, "doc-shape-dialog");
  assert.equal(shapeDlg.open, true);
  byId(h, "doc-shape-type").value = "diamond";
  byId(h, "doc-shape-text").value = "초안 도형";
  byId(h, "doc-shape-stroke-w").value = "3";
  h.userClick(byId(h, "btn-doc-shape-ok"));
  await flushAsyncTurns(5);
  const shapeFig = byId(h, "doc-editor").querySelector("figure.eo-doc-shape");
  assert.ok(shapeFig);
  assert.equal(shapeFig.dataset.eoShape, "diamond");
  assert.equal(shapeFig.querySelector(".eo-doc-shape-text").textContent, "초안 도형");

  // Re-open shape dialog via dblclick on figure and edit
  shapeFig.dispatchEvent({ type: "dblclick", target: shapeFig, bubbles: true });
  assert.equal(shapeDlg.open, true);
  assert.equal(byId(h, "btn-doc-shape-delete").hidden, false);
  byId(h, "doc-shape-type").value = "rightArrow";
  byId(h, "doc-shape-text").value = "수정 도형";
  h.userClick(byId(h, "btn-doc-shape-ok"));
  assert.equal(shapeFig.dataset.eoShape, "rightArrow");
  assert.equal(shapeFig.querySelector(".eo-doc-shape-text").textContent, "수정 도형");

  // Save payload maps shape to RichTextBox
  const payloadWithShape = h.host.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(byId(h, "doc-editor"));
  assert.ok(payloadWithShape.some((b) => Array.isArray(b.textBoxes) && b.textBoxes.length === 1));

  // 3. Insert chart, then double-click to edit title/type/legend in-place
  assert.equal(h.host.__CONSORSOFFICE_NATIVE_MENU__("insert:chart"), true);
  await flushAsyncTurns(5);
  const chartDlg = byId(h, "doc-chart-dialog");
  assert.equal(chartDlg.open, true);
  byId(h, "doc-chart-title-input").value = "1차 차트";
  h.userClick(byId(h, "btn-doc-chart-ok"));
  const chartFig = byId(h, "doc-editor").querySelector("figure.eo-doc-chart");
  assert.ok(chartFig);
  assert.equal(chartFig.querySelector(".eo-doc-chart-title").textContent, "1차 차트");

  chartFig.dispatchEvent({ type: "dblclick", target: chartFig, bubbles: true });
  assert.equal(chartDlg.open, true);
  assert.equal(byId(h, "btn-doc-chart-delete").hidden, false);
  byId(h, "doc-chart-type").value = "line";
  byId(h, "doc-chart-legend").value = "bottom";
  byId(h, "doc-chart-title-input").value = "2차 수정 차트";
  h.userClick(byId(h, "btn-doc-chart-ok"));
  assert.equal(chartFig.dataset.eoChart, "line");
  assert.equal(chartFig.dataset.eoChartLegend, "bottom");
  assert.equal(chartFig.querySelector(".eo-doc-chart-title").textContent, "2차 수정 차트");

  // 4. Form controls via native menu insert:doc-form-control (checkbox toggle + dropdown cycle + save payload)
  assert.equal(h.host.__CONSORSOFFICE_NATIVE_MENU__("insert:doc-form-control"), true);
  const formDlg = byId(h, "doc-form-dialog");
  assert.equal(formDlg.open, true);
  byId(h, "doc-form-kind").value = "checkbox";
  byId(h, "doc-form-label").value = "승인 확인";
  byId(h, "doc-form-checked").checked = false;
  h.userClick(byId(h, "btn-doc-form-ok"));
  const cb = byId(h, "doc-editor").querySelector('.eo-form-ctrl[data-eo-form="checkbox"]');
  assert.ok(cb);
  assert.equal(cb.dataset.eoFormChecked, "false");
  h.userClick(cb);
  assert.equal(cb.dataset.eoFormChecked, "true");
  assert.match(cb.textContent, /☑ 승인 확인/);

  assert.equal(h.host.__CONSORSOFFICE_NATIVE_MENU__("insert:doc-form-control"), true);
  byId(h, "doc-form-kind").value = "dropdown";
  byId(h, "doc-form-options").value = "1안, 2안, 3안";
  h.userClick(byId(h, "btn-doc-form-ok"));
  const dd = byId(h, "doc-editor").querySelector('.eo-form-ctrl[data-eo-form="dropdown"]');
  assert.ok(dd);
  assert.equal(dd.dataset.eoFormSelected, "0");
  h.userClick(dd);
  assert.equal(dd.dataset.eoFormSelected, "1");
  assert.match(dd.textContent, /2안/);

  const blocks = h.host.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(byId(h, "doc-editor"));
  const fcRuns = blocks.flatMap((b) => b.runs || []).filter((r) => r.formControl);
  assert.equal(fcRuns.length, 2);
  assert.equal(fcRuns[0].formControl.kind, "checkbox");
  assert.equal(fcRuns[0].formControl.checked, true);
  assert.equal(fcRuns[1].formControl.kind, "dropdown");
  assert.equal(fcRuns[1].formControl.selected, 1);

  // 5. Mail merge data source CSV + record navigation + live preview + batch merge all records
  const editor = byId(h, "doc-editor");
  const p = h.document.createElement("p");
  p.textContent = "수신: {{성명}} ({{부서}})";
  editor.replaceChildren(p);

  const mmData = h.host.__CONSORSOFFICE_DOC_MAILMERGE_DATA__;
  const parsed = mmData.parseDataSourceText("성명,부서\n김철수,기획팀\n이영희,개발팀\n", "list.csv");
  assert.equal(parsed.records.length, 2);

  assert.equal(h.host.__CONSORSOFFICE_NATIVE_MENU__("insert:mailmerge"), true);
  await flushAsyncTurns(5);
  const mmDlg = byId(h, "doc-mailmerge-dialog");
  assert.equal(mmDlg.open, true);
  // Simulate data load via file input change or direct helper exposed on workspace panels
  const fileInput = byId(h, "doc-mailmerge-file-input");
  Object.defineProperty(fileInput, "files", {
    configurable: true,
    value: [{ name: "list.csv", text: async () => "성명,부서\n김철수,기획팀\n이영희,개발팀\n" }],
  });
  fileInput.dispatchEvent({ type: "change", target: fileInput });
  await flushAsyncTurns(10);
  assert.equal(byId(h, "doc-mailmerge-nav").hidden, false);
  assert.equal(byId(h, "doc-mailmerge-rec-label").textContent, "1 / 2");

  // Toggle live preview and navigate to record 2
  h.userClick(byId(h, "btn-doc-mailmerge-preview"));
  assert.equal(byId(h, "doc-mailmerge-preview").hidden, false);
  assert.match(byId(h, "doc-mailmerge-preview").textContent, /김철수 \(기획팀\)/);
  h.userClick(byId(h, "btn-doc-mailmerge-next"));
  assert.equal(byId(h, "doc-mailmerge-rec-label").textContent, "2 / 2");
  assert.match(byId(h, "doc-mailmerge-preview").textContent, /이영희 \(개발팀\)/);

  // Batch merge all records separated by page break
  h.userClick(byId(h, "btn-doc-mailmerge-all"));
  await flushAsyncTurns(10);
  assert.equal(mmDlg.open, false);
  const ps = editor.querySelectorAll("p");
  assert.equal(ps.length, 2);
  assert.equal(ps[0].textContent, "수신: 김철수 (기획팀)");
  assert.equal(ps[1].textContent, "수신: 이영희 (개발팀)");
  assert.equal(ps[1].dataset.eoBreak, "page");
});

test("PD-426 mail merge contract: conditional field mapping, blank record values, rejected source reset and save round-trip", async () => {
  const h = await createWorkspaceHarness({ search: "?module=DOC&win=w-doc-mm-contract" });
  await flushAsyncTurns(10);
  const editor = byId(h, "doc-editor");
  const mmDlg = byId(h, "doc-mailmerge-dialog");
  const setDocumentText = (text) => {
    const p = h.document.createElement("p");
    p.textContent = text;
    editor.replaceChildren(p);
    return p;
  };
  const openDialog = async () => {
    assert.equal(h.host.__CONSORSOFFICE_NATIVE_MENU__("insert:mailmerge"), true);
    await flushAsyncTurns(5);
    assert.equal(mmDlg.open, true);
  };
  const loadFile = async (name, text, size) => {
    const input = byId(h, "doc-mailmerge-file-input");
    const file = { name, text: async () => text };
    if (size !== undefined) file.size = size;
    Object.defineProperty(input, "files", { configurable: true, value: [file] });
    input.dispatchEvent({ type: "change", target: input });
    await flushAsyncTurns(10);
  };

  // 1. Rule tokens resolve to their referenced fields so manual single-record merge can supply condition values.
  setDocumentText("{{GREETING:친애하는|성명|님께,|고객님께,}} {{IF:등급|==|VIP|우선|일반}}");
  await openDialog();
  assert.deepEqual(
    Array.from(byId(h, "doc-mailmerge-rows").querySelectorAll(".doc-mm-key"), (el) => el.value),
    ["성명", "등급"],
  );
  for (const row of byId(h, "doc-mailmerge-rows").querySelectorAll(".doc-mailmerge-row")) {
    const key = row.querySelector(".doc-mm-key").value;
    row.querySelector(".doc-mm-val").value = key === "성명" ? "김철수" : "VIP";
  }
  h.userClick(byId(h, "btn-doc-mailmerge-apply"));
  await flushAsyncTurns(10);
  assert.equal(mmDlg.open, false);
  assert.equal(editor.firstChild.textContent, "친애하는 김철수님께, 우선");

  // 2. Loaded record fields with blank values preview and merge as empty text, not as leftover placeholders.
  setDocumentText("수신: {{성명}} ({{부서}}) {{IF:등급|==|VIP|우선|일반}}");
  await openDialog();
  await loadFile("blank.csv", "성명,부서,등급\n김철수,,VIP\n");
  assert.equal(byId(h, "doc-mailmerge-nav").hidden, false);
  assert.equal(byId(h, "doc-mailmerge-rec-label").textContent, "1 / 1");
  h.userClick(byId(h, "btn-doc-mailmerge-preview"));
  assert.equal(byId(h, "doc-mailmerge-preview").textContent, "수신: 김철수 () 우선");
  h.userClick(byId(h, "btn-doc-mailmerge-apply"));
  await flushAsyncTurns(10);
  assert.equal(editor.firstChild.textContent, "수신: 김철수 () 우선");

  // 3. A rejected corrupt or empty replacement clears the stale source instead of allowing its records to merge.
  await openDialog();
  assert.equal(byId(h, "doc-mailmerge-nav").hidden, false);
  await loadFile("corrupt.csv", '성명,부서\n"닫히지않음,개발팀\n');
  assert.match(byId(h, "doc-mailmerge-status").textContent, /따옴표/);
  assert.equal(byId(h, "doc-mailmerge-nav").hidden, true);
  assert.equal(byId(h, "btn-doc-mailmerge-all").hidden, true);
  assert.ok(Array.from(byId(h, "doc-mailmerge-rows").querySelectorAll(".doc-mm-val")).every((el) => el.value === ""));
  h.userClick(byId(h, "btn-doc-mailmerge-all"));
  assert.match(byId(h, "doc-mailmerge-status").textContent, /연결된 데이터 원본이 없습니다/);
  await loadFile("empty.csv", "", 0);
  assert.match(byId(h, "doc-mailmerge-status").textContent, /비어 있습니다/);
  assert.equal(byId(h, "doc-mailmerge-nav").hidden, true);
  h.userClick(mmDlg.querySelector(".dialog-footer [data-dialog-close]"));
  await flushAsyncTurns(5);
  assert.equal(mmDlg.open, false);

  // 4. Save and open round-trip keeps field and rule tokens verbatim.
  const template = "수신: {{성명}} {{IF:등급|==|VIP|우선|일반}} {{GREETING:친애하는|성명|님께,|고객님께,}}";
  setDocumentText(template);
  const blocks = h.host.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(editor);
  const savedText = blocks.flatMap((b) => b.runs || []).map((r) => r.text || "").join("");
  assert.equal(savedText, template);
  const nodes = h.host.__CONSORSOFFICE_FILE_OPEN_UTILS__.buildEditorNodes(blocks);
  const specText = (node) => {
    if (typeof node === "string") return node;
    if (!node) return "";
    if (node.t === "text") return String(node.v ?? "");
    return Array.isArray(node.children) ? node.children.map(specText).join("") : "";
  };
  assert.equal(nodes.map(specText).join(""), template);

  // 5. Batch merge clones direct text-node templates too and preserves them per record.
  await openDialog();
  await loadFile("two.csv", "성명\n김철수\n이영희\n");
  const p = h.document.createElement("p");
  p.textContent = "{{성명}}";
  editor.replaceChildren(h.document.createTextNode("머리 "), p);
  h.userClick(byId(h, "btn-doc-mailmerge-all"));
  await flushAsyncTurns(10);
  assert.equal(mmDlg.open, false);
  assert.equal(editor.querySelectorAll("p").length, 2);
  assert.equal(editor.querySelectorAll("p")[0].textContent, "김철수");
  assert.equal(editor.querySelectorAll("p")[1].textContent, "이영희");
  assert.equal(editor.querySelectorAll("p")[1].dataset.eoBreak, "page");
  assert.deepEqual(
    Array.from(editor.childNodes, (node) => node.nodeType === 3 ? node.nodeValue : node.textContent),
    ["머리 ", "김철수", "머리 ", "이영희"],
  );
});

test("mail merge docs cross-reference existing sources, PD records, and design tokens without orphans", () => {
  const read = (rel) => fs.readFileSync(new URL("../" + rel, import.meta.url), "utf8");
  const doc = read("docs/parity/doc.md");
  const policy = read("docs/policy-decisions.md");
  const design = read("docs/design-system.md");
  const tokens = read("crates/consorsoffice-app/ui/tokens.css");
  const shell = read("crates/consorsoffice-app/ui/shell.css");
  const html = read("crates/consorsoffice-app/ui/index.html");

  const mailRows = doc.split("\n").filter((line) => line.startsWith("|") && /편지 ▸|doc-mailmerge|doc-mailings/.test(line));
  assert.ok(mailRows.length >= 5, "mail merge parity rows exist");
  const files = new Set(mailRows.flatMap((row) => [...row.matchAll(/ui\/([A-Za-z0-9._-]+\.js)/g)].map((m) => m[1])));
  assert.ok(files.has("doc-mailmerge-data.js") && files.has("doc-dialogs-ext.js") && files.has("doc-mailings-ui.js"));
  for (const file of files) {
    assert.equal(fs.existsSync(new URL("../crates/consorsoffice-app/ui/" + file, import.meta.url)), true, `referenced file exists: ${file}`);
  }
  const pds = new Set(mailRows.flatMap((row) => [...row.matchAll(/PD-\d+/g)].map((m) => m[0])));
  assert.ok(pds.size >= 4);
  for (const pd of pds) {
    assert.match(policy, new RegExp("^## " + pd + "\\b", "m"), `referenced decision exists: ${pd}`);
  }
  for (const script of ["doc-mailings-ui.js", "doc-mailmerge-data.js", "doc-dialogs-ext.js"]) {
    assert.ok(html.includes(`src="./${script}"`), `script tag exists: ${script}`);
  }
  for (const id of [
    "doc-mailmerge-dialog", "doc-mailmerge-file-input", "doc-mailmerge-sheet-row", "doc-mailmerge-sheet",
    "doc-mailmerge-rows", "doc-mailmerge-preview", "btn-doc-mailmerge-source", "btn-doc-mailmerge-prev",
    "btn-doc-mailmerge-next", "btn-doc-mailmerge-add", "btn-doc-mailmerge-token", "btn-doc-mailmerge-preview",
    "btn-doc-mailmerge-all", "btn-doc-mailmerge-apply", "doc-mailmerge-status",
  ]) {
    assert.ok(html.includes(`id="${id}"`), `mail merge dialog element exists: ${id}`);
  }

  assert.match(design, /--modal-mm-\*/, "design doc names the mail merge modal token family");
  const mmTokens = [...new Set([...tokens.matchAll(/--modal-mm-[a-z0-9-]+(?=\s*:)/g)].map((m) => m[0]))];
  assert.ok(mmTokens.length >= 5, "mail merge modal tokens are defined in tokens.css");
  const shellTokens = [...new Set([...shell.matchAll(/--modal-mm-[a-z0-9-]+/g)].map((m) => m[0]))];
  for (const token of mmTokens) {
    assert.ok(shell.includes("var(" + token + ")"), `design token used: ${token}`);
  }
  for (const token of shellTokens) {
    assert.ok(mmTokens.includes(token), `shell.css has no orphan token: ${token}`);
  }
});
