import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem, switchModule } from "./test-support/modules.mjs";
import { readText } from "./test-support/read-text.mjs";
import { KNOWN_VACANT_PD_NUMBERS } from "./policy-decisions-contract.mjs";

// PD-1036: Korean reference wording for DOC page setup (용지 크기(R):, 인쇄 옵션(T)…) pinned.
// PD-1041 now implements the three reference-only controls this test used to prove absent
// (paper source, section direction and the 문자 수/줄 수 tab); its dedicated test pins their behavior.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI = (name) => readText(path.join(REPO, "crates/consorsoffice-app/ui", name));
const SHELL = UI("shell.css");
const HTML = UI("index.html");
const PAGE_SETUP_JS = UI("doc-page-setup.js");
const DESIGN_SYSTEM = readText(path.join(REPO, "docs/design-system.md"));
const OFFICE_PARITY = readText(path.join(REPO, "docs/office-parity.md"));
const DOC_PARITY = readText(path.join(REPO, "docs/parity/doc.md"));
const POLICY = readText(path.join(REPO, "docs/policy-decisions.md"));
const WEIGHTS = JSON.parse(readText(path.join(REPO, "scripts/node-test-weights.json")));
const SECTION_MODEL = readText(path.join(REPO, "crates/consorsoffice-formats/src/rich_page_setup.rs"));
const OOXML_READER = readText(path.join(REPO, "crates/consorsoffice-formats/src/doc_engine/docx_read_helpers.rs"));
const OOXML_WRITER = readText(path.join(REPO, "crates/consorsoffice-formats/src/rich_page_frame.rs"));
const PRINT_WEBVIEW = readText(path.join(REPO, "crates/consorsoffice-desktop/src/print_webview.rs"));

const byId = (h, id) => h.document.getElementById(id);

test("PD-1036 static contract: Korean reference wording, widened title row and no dummy controls", () => {
  assert.match(PAGE_SETUP_JS, /setTxt\("doc-ps-paper-title", hwp \? "용지 종류" : doc \? "용지 크기\(R\):" : "용지 크기"\)/);
  assert.match(HTML, /<button id="btn-doc-ps-view-options"[^>]*>인쇄 옵션\(T\)…<\/button>/);
  assert.match(SHELL, /#doc-ps-paper-title \{ left: 14px; top: 3px; width: 70px; \}/);
  assert.match(SHELL, /#doc-ps-rule-paper \{ left: 90px; top: 10px; width: 404px; \}/);
  assert.match(POLICY, /## PD-1036:/);
  assert.match(DESIGN_SYSTEM, /PD-1036/);
  assert.match(OFFICE_PARITY, /PD-1036/);
  assert.match(DOC_PARITY, /PD-1036/);
  assert.equal(WEIGHTS["test-webui-modal-doc-9-page-setup-pd1036.mjs"], 1);
  assert.ok(!KNOWN_VACANT_PD_NUMBERS.has(1002), "PD-1002 is a real section");
  assert.ok(!KNOWN_VACANT_PD_NUMBERS.has(1036), "PD-1036 is a real section");
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1003), false, "PD-1003 is used by the merged sheet page setup work");
});

test("PD-1036 engine evidence: PD-1041 adds the paper source, section direction and character grid model and DOCX round-trip", () => {
  const struct = /pub struct RichSectionSetup \{([\s\S]*?)\n\}/.exec(SECTION_MODEL);
  assert.ok(struct, "RichSectionSetup model found");
  for (const field of ["paper_source", "direction", "doc_grid", "text_direction"]) {
    assert.equal(struct[1].includes(field), true, `RichSectionSetup has ${field}`);
  }
  for (const [local, wire] of [
    ["paperSrc", "w:paperSrc"],
    ["bidi", "w:bidi"],
    ["docGrid", "w:docGrid"],
    ["textDirection", "w:textDirection"],
  ]) {
    assert.ok(OOXML_READER.includes(`"${local}"`), `DOCX reader reads ${wire}`);
    assert.ok(OOXML_WRITER.includes(wire) || OOXML_WRITER.includes("w:docGrid"), `DOCX writer emits ${wire}`);
  }
  assert.match(PRINT_WEBVIEW, /pub fn print_webview\(_caller: ShellCaller, window: WebviewWindow\)/);
});

test("PD-1036: DOC paper tab shows Korean reference labels, keeps 취소→확인 footer, HWP keeps its wording", async () => {
  const h = await createWorkspaceHarness({ search: "?module=DOC&win=w-pd1036-ko" });
  await flushAsyncTurns(8);
  h.userClick(studioItem(h.document, "layout-paper"));
  await flushAsyncTurns(6);
  const dialog = byId(h, "doc-page-setup-dialog");
  assert.equal(dialog.open, true);
  assert.equal(dialog.dataset.psFlavor, "doc");
  assert.deepEqual([...dialog.querySelectorAll("#doc-ps-tabs [data-ps-tab]")].map((el) => el.textContent.trim()), ["여백", "용지", "레이아웃", "문자 수/줄 수"]);
  assert.equal(byId(h, "doc-ps-paper-title").textContent, "용지 크기(R):");
  assert.deepEqual(
    [...dialog.querySelectorAll(".dialog-footer .dialog-btn")].map((el) => el.textContent.trim()),
    ["기본값으로 설정(D)", "취소", "확인"],
  );

  h.userClick(byId(h, "doc-ps-tab-paper"));
  assert.equal(byId(h, "btn-doc-ps-view-options").hidden, false);
  assert.equal(byId(h, "btn-doc-ps-view-options").textContent.trim(), "인쇄 옵션(T)…");
  assert.equal(byId(h, "doc-ps-supply-title").textContent.trim(), "용지 공급");
  assert.equal(byId(h, "doc-ps-source-first-label").textContent.trim(), "첫 페이지(F):");
  assert.equal(byId(h, "doc-ps-source-other-label").textContent.trim(), "다른 페이지(O):");
  dialog.close();

  switchModule(h.document, "HWP");
  await flushAsyncTurns(8);
  h.userClick(studioItem(h.document, "layout-paper"));
  await flushAsyncTurns(6);
  assert.equal(byId(h, "doc-ps-paper-title").textContent, "용지 종류", "HWP keeps its 편집 용지 wording");
  byId(h, "doc-page-setup-dialog").close();
});
