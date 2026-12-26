import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { createRunHarness, rangeOf, p } from "./test-support/doc-run-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";
import { checkParitySummary } from "./parity-summary-rule.mjs";
import { readText } from "./test-support/read-text.mjs";

// PD-381/PD-626: official Korean help confirms 자동으로 업데이트, the 기호/특수 문자 tabs and 페이지 수, which the document
// window already uses. It does not list the page setup dialog tabs, 용지 크기/너비/높이, the margin preset 보통, the
// word count rows or the special-character item names, so those current words and the existing behavior stay pinned.
// PD-937/PD-1002/PD-1036/PD-1041 keeps the reference page setup tabs (여백/용지/레이아웃/문자 수/줄 수, 용지 크기(R):, 너비(W):/높이(E):, 머리글/바닥글) pinned here.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const byId = (h, id) => h.document.getElementById(id);
const open = async (h, cmd) => {
  h.userClick(studioItem(h.document, cmd));
  await flushAsyncTurns(10);
};

test("page setup dialog wording and the 여백 sets stay as recorded", async () => {
  const h = await createRunHarness([p("가나 다")]);
  await open(h, "layout-paper");
  assert.equal(byId(h, "doc-page-setup-title").textContent, "페이지 설정");
  assert.deepEqual(
    [...byId(h, "doc-ps-tabs").querySelectorAll("[data-ps-tab]")].map((el) => el.textContent),
    ["여백", "용지", "레이아웃", "문자 수/줄 수"],
  );
  assert.equal(byId(h, "doc-ps-paper-title").textContent, "용지 크기(R):");
  assert.deepEqual(
    ["doc-ps-width-label", "doc-ps-height-label"].map((id) => byId(h, id).textContent),
    ["너비(W):", "높이(E):"],
  );
  assert.equal(byId(h, "doc-ps-layout-title").textContent, "머리글/바닥글");
  const close = byId(h, "doc-page-setup-dialog").querySelector("[data-dialog-close]");
  h.userClick(close);
  await flushAsyncTurns(4);

  // 여백 cycles the three sets in order: 보통 (default margins), narrow, wide, then 보통 again. The dialog has no
  // rendered preset-name list; the preset concept is recorded in the policy decision and pinned here by its values.
  const core = h.host.__CONSORSOFFICE_DOC_PAGE_SETUP_CORE__;
  const cycle = async () => {
    h.userClick(studioItem(h.document, "layout-margins"));
    await flushAsyncTurns(8);
    return core.parse(h.editor.dataset.eoPage);
  };
  const narrow = await cycle();
  assert.deepEqual([narrow.top, narrow.bottom, narrow.left, narrow.right], [1134, 1134, 851, 851]);
  const wide = await cycle();
  assert.deepEqual([wide.top, wide.bottom, wide.left, wide.right], [2551, 2268, 2268, 2268]);
  const normal = await cycle();
  assert.deepEqual([normal.top, normal.bottom, normal.left, normal.right], [1701, 1440, 1440, 1440]);
});

test("날짜 및 시간 keeps 자동으로 업데이트 and inserts a field only when it is checked", async () => {
  const h = await createRunHarness([p("앞뒤")]);
  const text = h.blocks[0].firstChild;
  h.selection.addRange(rangeOf(text, 1, text, 1));
  h.document.dispatchEvent({ type: "selectionchange" });
  await flushAsyncTurns(10);
  await open(h, "insert-datetime");
  assert.equal(byId(h, "doc-datetime-title").textContent, "날짜 및 시간");
  const update = byId(h, "doc-dt-update");
  assert.equal(update.parentElement.textContent.trim(), "자동으로 업데이트");
  update.checked = true;
  h.userClick(byId(h, "btn-doc-dt-ok"));
  await flushAsyncTurns(8);
  assert.ok(h.editor.querySelector('[data-eo-field-code^="DATE"]'), "the date is saved as a DATE field");
});

test("단어 수 dialog keeps the six recorded rows", async () => {
  const h = await createRunHarness([p("가나 다")]);
  await open(h, "review-stats");
  assert.equal(byId(h, "doc-stats-title").textContent, "단어 수");
  assert.deepEqual(
    [...h.document.querySelectorAll("#doc-stats-grid dt")].map((el) => el.textContent),
    ["페이지", "단어", "문자(공백 제외)", "문자(공백 포함)", "단락", "줄"],
  );
  assert.equal(byId(h, "doc-stats-notes-row").textContent.trim(), "텍스트 상자, 각주 및 미주 포함");
});

test("기호 dialog has the 두 tabs and the 특수 문자 tab is a glyph grid without item names", async () => {
  const h = await createRunHarness([p("가나 다")]);
  await open(h, "mod-symbol");
  assert.equal(byId(h, "symbol-picker-title").textContent, "기호");
  const tabs = () => [...byId(h, "symbol-picker-tabs").querySelectorAll("[data-sym-cat]")];
  assert.deepEqual(tabs().map((el) => el.textContent.trim()), ["기호", "특수 문자"]);
  h.userClick(tabs().find((el) => el.dataset.symCat === "special"));
  await flushAsyncTurns(8);
  assert.equal(tabs().find((el) => el.dataset.symCat === "special").getAttribute("aria-selected"), "true");
  const cells = [...byId(h, "symbol-picker-grid").querySelectorAll(".symbol-cell")];
  assert.ok(cells.length > 0, "the 특수 문자 tab lists glyphs");
  assert.ok(cells.every((cell) => Array.from(cell.textContent).length === 1), "glyphs carry no item-name label");
});

test("header and footer tools keep 페이지 수 and insert the pages field", async () => {
  const h = await createRunHarness([p("가나 다")]);
  h.userClick(h.document.querySelector('#icon-toolbar [data-studio-cmd="mod-footer"]'));
  await flushAsyncTurns(10);
  const button = h.document.querySelector('[data-hf-action="total-pages"]');
  assert.equal(button.querySelector(".tb-label").textContent, "페이지 수");
  assert.equal(button.getAttribute("title"), "페이지 수 삽입");
  assert.equal(button.getAttribute("aria-label"), "페이지 수 삽입");
  button.click();
  await flushAsyncTurns(8);
  h.host.__CONSORSOFFICE_DOC_PAGE_FRAME__.endEdit();
  await flushAsyncTurns(4);
  const frame = h.host.__CONSORSOFFICE_SAVE_PAYLOAD__.collectPageFrame(h.editor);
  assert.deepEqual(frame.footer[0].runs.map((run) => run.field ?? run.text), ["pages"]);
});

test("the evidence rows, source and PD decision are recorded and the parity summary still adds up", () => {
  const parity = readText(path.join(REPO, "docs/parity/doc.md"));
  const rows = parity.split(/\r?\n/);
  const rowOf = (prefix) => rows.find((line) => line.startsWith(prefix));
  for (const [prefix, needle, decision] of [
    ["| 삽입 ▸ 머리글/바닥글 | 페이지 번호 |", "페이지 수", "PD-626"],
    ["| 삽입 ▸ 텍스트 | 날짜 및 시간 |", "자동으로 업데이트", "PD-889"],
    ["| 삽입 ▸ 기호 | 기호 ▸ 다른 기호 |", "특수 문자", "PD-626"],
    ["| 레이아웃 ▸ 페이지 설정 | 여백 |", "보통", "PD-626"],
    ["| 레이아웃 ▸ 페이지 설정 | 용지 방향 |", "적용 대상", "PD-626"],
    ["| 레이아웃 ▸ 페이지 설정 | 크기 |", "용지 크기", "PD-626"],
    ["| 검토 ▸ 언어 교정 | 단어 수 |", "문자(공백 제외)", "PD-626"],
  ]) {
    const row = rowOf(prefix);
    assert.ok(row, `missing parity row: ${prefix}`);
    assert.ok(row.includes(needle), `${prefix} records ${needle}`);
    assert.ok(row.includes(decision), `${prefix} cites ${decision}`);
  }
  assert.match(parity, /^- 공식 도움말 97\(2026-12-24, PD-626\):/m);
  assert.deepEqual(checkParitySummary(REPO), []);
  assert.match(readText(path.join(REPO, "docs/policy-decisions.md")), /## PD-626: 문서 문구\(PD-381 원문 대조 잔여\)/);
});
