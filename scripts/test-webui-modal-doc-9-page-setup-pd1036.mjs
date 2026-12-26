import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem, switchModule } from "./test-support/modules.mjs";
import { readText } from "./test-support/read-text.mjs";
import { KNOWN_VACANT_PD_NUMBERS } from "./policy-decisions-contract.mjs";

// PD-1036: Korean reference wording for DOC page setup (용지 크기(R):, 인쇄 옵션(T)…) and
// evidence that reference-only controls (급지 방법, 구역 방향, 문자 수/줄 수) stay out until
// the engine and persistence model support them.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI = (name) => readText(path.join(REPO, "crates/consorsoffice-app/ui", name));
const SHELL = UI("shell.css");
const HTML = UI("index.html");
const PAGE_SETUP_JS = UI("doc-page-setup.js");
const OFFICE_PRINT_JS = UI("office-print.js");
const DESIGN_SYSTEM = readText(path.join(REPO, "docs/design-system.md"));
const OFFICE_PARITY = readText(path.join(REPO, "docs/office-parity.md"));
const DOC_PARITY = readText(path.join(REPO, "docs/parity/doc.md"));
const POLICY = readText(path.join(REPO, "docs/policy-decisions.md"));
const WEIGHTS = JSON.parse(readText(path.join(REPO, "scripts/node-test-weights.json")));
const SECTION_MODEL = readText(path.join(REPO, "crates/consorsoffice-formats/src/rich_page_setup.rs"));
const PRINT_WEBVIEW = readText(path.join(REPO, "crates/consorsoffice-desktop/src/print_webview.rs"));

const byId = (h, id) => h.document.getElementById(id);

test("PD-1036 static contract: Korean reference wording, widened title row and no dummy controls", () => {
  assert.match(PAGE_SETUP_JS, /setTxt\("doc-ps-paper-title", hwp \? "용지 종류" : doc \? "용지 크기\(R\):" : "용지 크기"\)/);
  assert.match(HTML, /<button id="btn-doc-ps-view-options"[^>]*>인쇄 옵션\(T\)…<\/button>/);
  assert.match(SHELL, /#doc-ps-paper-title \{ left: 14px; top: 3px; width: 70px; \}/);
  assert.match(SHELL, /#doc-ps-rule-paper \{ left: 90px; top: 10px; width: 404px; \}/);
  assert.doesNotMatch(HTML, /doc-ps-paper-source|구역 방향|문자 수\/줄 수/);
  assert.match(POLICY, /## PD-1036:/);
  assert.match(DESIGN_SYSTEM, /PD-1036/);
  assert.match(OFFICE_PARITY, /PD-1036/);
  assert.match(DOC_PARITY, /PD-1036/);
  assert.equal(WEIGHTS["test-webui-modal-doc-9-page-setup-pd1036.mjs"], 1);
  assert.ok(!KNOWN_VACANT_PD_NUMBERS.has(1002), "PD-1002 is a real section");
  assert.ok(!KNOWN_VACANT_PD_NUMBERS.has(1036), "PD-1036 is a real section");
  assert.ok(KNOWN_VACANT_PD_NUMBERS.has(1003), "gap 1003 registered");
});

test("PD-1036 engine evidence: paper source, section direction and character grid are not persisted or applied", () => {
  const struct = /pub struct RichSectionSetup \{([\s\S]*?)\n\}/.exec(SECTION_MODEL);
  assert.ok(struct, "RichSectionSetup model found");
  for (const field of ["paper_src", "bidi", "doc_grid", "text_direction"]) {
    assert.equal(struct[1].includes(field), false, `RichSectionSetup has no ${field}`);
  }
  assert.match(PRINT_WEBVIEW, /pub fn print_webview\(_caller: ShellCaller, window: WebviewWindow\)/);
  assert.doesNotMatch(OFFICE_PRINT_JS, /paperSource|printerTray|getPrinters/);
});

test("PD-1036: DOC paper tab shows Korean reference labels, keeps 3 tabs and 취소→확인 footer, HWP keeps its wording", async () => {
  const h = await createWorkspaceHarness({ search: "?module=DOC&win=w-pd1036-ko" });
  await flushAsyncTurns(8);
  h.userClick(studioItem(h.document, "layout-paper"));
  await flushAsyncTurns(6);
  const dialog = byId(h, "doc-page-setup-dialog");
  assert.equal(dialog.open, true);
  assert.equal(dialog.dataset.psFlavor, "doc");
  assert.deepEqual([...dialog.querySelectorAll("#doc-ps-tabs [data-ps-tab]")].map((el) => el.textContent.trim()), ["여백", "용지", "레이아웃"]);
  assert.equal(byId(h, "doc-ps-paper-title").textContent, "용지 크기(R):");
  assert.deepEqual(
    [...dialog.querySelectorAll(".dialog-footer .dialog-btn")].map((el) => el.textContent.trim()),
    ["기본값으로 설정(D)", "취소", "확인"],
  );

  h.userClick(byId(h, "doc-ps-tab-paper"));
  assert.equal(byId(h, "btn-doc-ps-view-options").hidden, false);
  assert.equal(byId(h, "btn-doc-ps-view-options").textContent.trim(), "인쇄 옵션(T)…");
  const text = dialog.textContent.replace(/\s+/g, " ");
  for (const absent of ["급지 방법", "용지 공급", "구역 방향", "문자 수", "단계 수", "눈금 그리기", "글꼴 설정"]) {
    assert.equal(text.includes(absent), false, `no reference-only control: ${absent}`);
  }
  dialog.close();

  switchModule(h.document, "HWP");
  await flushAsyncTurns(8);
  h.userClick(studioItem(h.document, "layout-paper"));
  await flushAsyncTurns(6);
  assert.equal(byId(h, "doc-ps-paper-title").textContent, "용지 종류", "HWP keeps its 편집 용지 wording");
  byId(h, "doc-page-setup-dialog").close();
});
