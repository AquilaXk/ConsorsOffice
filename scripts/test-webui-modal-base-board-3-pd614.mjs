import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { createRunHarness, p } from "./test-support/doc-run-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";
import { readText } from "./test-support/read-text.mjs";

// 모달 전수 매칭 배치 26(PD-614): 기호·문서 검사·최근 문서 공통 대화상자를 참조/기준 구조와 치수에 맞춘다.

const byId = (h, id) => h.document.getElementById(id);
const tokens = readText(fileURLToPath(new URL("../crates/consorsoffice-app/ui/tokens.css", import.meta.url)));
const shellCss = readText(fileURLToPath(new URL("../crates/consorsoffice-app/ui/shell.css", import.meta.url)));
const homeCss = readText(fileURLToPath(new URL("../crates/consorsoffice-app/ui/home.css", import.meta.url)));

test("the three common dialogs carry the reference and baseline dimension tokens", () => {
  for (const [token, value] of [
    ["--modal-symbol-dialog-width", "648px"],
    ["--modal-symbol-dialog-height", "414px"],
    ["--modal-symbol-grid-width", "570px"],
    ["--modal-symbol-grid-height", "138px"],
    ["--modal-symbol-recent-height", "36px"],
    ["--modal-symbol-cell-size", "34px"],
    ["--modal-symbol-button-width", "64.5px"],
    ["--modal-inspect-dialog-width", "420px"],
    ["--modal-inspect-dialog-height", "480px"],
    ["--modal-inspect-button-width", "72px"],
    ["--modal-recent-dialog-width", "480px"],
    ["--modal-recent-dialog-height", "420px"],
    ["--modal-recent-row-height", "32px"],
    ["--modal-recent-button-width", "72px"],
  ]) {
    assert.match(tokens, new RegExp(`${token}:\\s*${value};`), token);
  }
  assert.match(shellCss, /#symbol-picker-dialog\s*\{\s*width:\s*min\(var\(--modal-symbol-dialog-width\)/);
  assert.match(shellCss, /#symbol-picker-dialog \.dialog-wrap\s*\{[^}]*height:\s*var\(--modal-symbol-dialog-height\)/);
  assert.match(shellCss, /#doc-inspect-dialog\s*\{\s*width:\s*min\(var\(--modal-inspect-dialog-width\)/);
  assert.match(shellCss, /#doc-inspect-dialog \.dialog-wrap\s*\{[^}]*height:\s*min\(var\(--modal-inspect-dialog-height\)/);
  assert.match(homeCss, /\.recent-documents-dialog\s*\{[^}]*width:\s*min\(var\(--modal-recent-dialog-width\)/);
  assert.match(homeCss, /\.recent-documents-dialog\s*\{[^}]*height:\s*min\(var\(--modal-recent-dialog-height\)/);
});

test("기호 uses the reference labels, order, recent symbols and footer order across formats", async () => {
  const h = await createRunHarness([p("앞")]);
  h.userClick(studioItem(h.document, "mod-symbol"));
  await flushAsyncTurns(8);
  const dlg = byId(h, "symbol-picker-dialog");
  assert.equal(dlg.open, true);
  assert.equal(byId(h, "symbol-picker-title").textContent, "기호");
  assert.deepEqual(Array.from(dlg.querySelectorAll(".symbol-top-label"), (el) => el.textContent.trim()), ["글꼴:", "하위 집합:"]);
  assert.deepEqual(Array.from(dlg.querySelectorAll("#symbol-picker-tabs [data-sym-cat]"), (el) => el.textContent.trim()), ["기호", "특수 문자"]);
  assert.equal(dlg.querySelector(".symbol-recent-head").textContent, "최근에 사용한 기호");
  assert.deepEqual([byId(h, "symbol-picker-preview-code").textContent, dlg.querySelector(".symbol-code-label").textContent, dlg.querySelector(".symbol-standard-label").textContent], ["U+203B", "문자 코드:", "기준:"]);
  assert.deepEqual(Array.from(dlg.querySelectorAll("#symbol-standard-select option"), (el) => el.textContent.trim()), ["유니코드"]);
  assert.deepEqual(Array.from(dlg.querySelectorAll(".dialog-footer .dialog-btn"), (el) => el.textContent.trim()), ["취소", "넣기"]);
  assert.equal(dlg.querySelector(".dialog-btn-primary").id, "btn-symbol-insert");
  assert.equal(byId(h, "symbol-picker-preview-char").closest("[hidden]") !== null, true, "the reference has no separate preview character");

  const fontSel = byId(h, "symbol-font-select");
  fontSel.value = "Georgia";
  fontSel.dispatchEvent({ type: "change", target: fontSel, bubbles: true });
  assert.match(byId(h, "symbol-picker-grid").style.fontFamily, /Georgia/);
  h.userClick(byId(h, "btn-symbol-insert"));
  await flushAsyncTurns(6);
  assert.equal(dlg.open, false);

  h.userClick(studioItem(h.document, "mod-symbol"));
  await flushAsyncTurns(8);
  assert.equal(dlg.open, true);
  const recent = Array.from(dlg.querySelectorAll("#symbol-picker-recent .symbol-cell"), (el) => el.textContent);
  assert.ok(recent.includes("※"), "the inserted symbol is listed under 최근에 사용한 기호");
});

test("문서 검사 has the baseline checklist, filters results, and keeps the privacy removals", async () => {
  const h = await createWorkspaceHarness({ search: "?module=DOC&win=w-pd614-inspect" });
  await flushAsyncTurns(10);
  const editor = byId(h, "doc-editor");
  const meta = h.host.__CONSORSOFFICE_SAVE_DOC_META__;
  const heading = h.document.createElement("h1");
  const token = h.document.createElement("p");
  token.textContent = "수신: {{수신자}} 귀하";
  const img = h.document.createElement("img");
  img.setAttribute("alt", "폭 넓은 그림");
  img.setAttribute("width", "920");
  img.setAttribute("height", "120");
  const wide = h.document.createElement("p");
  wide.appendChild(img);
  editor.replaceChildren(heading, token, wide);
  editor.dataset.eoWordMeta = meta.packWordMeta({ props: { title: "기밀", author: "홍길동" }, watermark: "대외비" });

  h.userClick(h.document.querySelector('[data-verify-act="doc-inspect"]'));
  await flushAsyncTurns(16);
  const dlg = byId(h, "doc-inspect-dialog");
  assert.equal(dlg.open, true);
  assert.equal(byId(h, "doc-inspect-title").textContent, "문서 검사");
  assert.deepEqual(Array.from(dlg.querySelectorAll(".doc-inspect-checks .dialog-checkbox"), (el) => el.textContent.trim()), [
    "메모 및 변경 내용",
    "문서 속성 및 개인 정보",
    "머리글, 바닥글 및 워터마크",
    "개체 넘침 및 겹침",
    "빈 자리표시자",
  ]);
  assert.equal(Array.from(dlg.querySelectorAll(".doc-inspect-checks input"), (el) => el.hasAttribute("checked")).filter(Boolean).length, 5);
  assert.ok(h.document.querySelectorAll("#doc-inspect-list .doc-inspect-item").length >= 2);
  assert.deepEqual(Array.from(dlg.querySelectorAll(".dialog-footer .dialog-btn"), (el) => el.textContent.trim()), ["다시 검사", "닫기"]);
  assert.equal(dlg.querySelector(".dialog-btn-primary").id, "btn-doc-inspect-close");
  assert.deepEqual(Array.from(dlg.querySelectorAll("#doc-inspect-privacy-list .doc-inspect-item"), (el) => el.dataset.privacyKind), ["props", "review", "hfWatermark"]);
  assert.equal(byId(h, "doc-inspect-privacy-section").hidden, false);

  const layout = byId(h, "doc-inspect-check-layout");
  layout.checked = false;
  layout.dispatchEvent(new Event("change", { bubbles: true }));
  h.userClick(byId(h, "btn-doc-inspect-rerun"));
  await flushAsyncTurns(12);
  const afterLayout = Array.from(h.document.querySelectorAll("#doc-inspect-list .doc-inspect-item"), (el) => el.dataset.kind);
  assert.ok(afterLayout.length > 0 && afterLayout.every((kind) => kind === "emptyPlaceholder"), "only placeholder issues remain after unchecking overflow and overlap");
  assert.match(byId(h, "doc-inspect-summary").textContent, /개체 넘침 0 · 개체 겹침 0/);

  const props = byId(h, "doc-inspect-check-props");
  props.checked = false;
  props.dispatchEvent(new Event("change", { bubbles: true }));
  h.userClick(byId(h, "btn-doc-inspect-rerun"));
  await flushAsyncTurns(12);
  assert.deepEqual(Array.from(dlg.querySelectorAll("#doc-inspect-privacy-list .doc-inspect-item"), (el) => el.dataset.privacyKind), ["review", "hfWatermark"]);

  h.userClick(byId(h, "btn-doc-inspect-close"));
  await flushAsyncTurns(4);
  assert.equal(dlg.open, false);
});

test("최근 문서 uses the recent list headers and 취소→열기 footer order", async () => {
  const h = await createWorkspaceHarness({ search: "?module=DOC&win=w-pd614-recent" });
  await flushAsyncTurns(10);
  const entries = [
    { id: "a1", name: "예산.xlsx", kind: "SHEET" },
    { id: "b2", name: "계획.hwpx", kind: "HWP" },
  ];
  const pending = h.host.__CONSORSOFFICE_RECENT_DIALOG__.open(h.document, entries, {});
  await flushAsyncTurns(6);
  const dlg = h.document.querySelector(".recent-documents-dialog");
  assert.ok(dlg);
  assert.equal(dlg.querySelector(".dialog-title").textContent.replace(/\s*×\s*$/, "").trim(), "최근 문서");
  assert.deepEqual(Array.from(dlg.querySelectorAll(".recent-documents-head span"), (el) => el.textContent.trim()), ["이름", "종류"]);
  assert.deepEqual(Array.from(dlg.querySelectorAll(".recent-documents-item"), (el) => el.textContent.trim()), ["예산.xlsx스프레드시트", "계획.hwpxHWP 문서"]);
  assert.deepEqual(Array.from(dlg.querySelectorAll(".dialog-footer .dialog-btn"), (el) => el.textContent.trim()), ["목록 비우기", "취소", "열기"]);
  assert.equal(dlg.querySelector(".dialog-footer .dialog-btn-primary").textContent, "열기");
  const cancel = Array.from(dlg.querySelectorAll(".dialog-footer .dialog-btn")).find((btn) => btn.textContent === "취소");
  h.userClick(cancel);
  await flushAsyncTurns(4);
  assert.equal(await pending, null);
  assert.equal(h.document.querySelector(".recent-documents-dialog"), null);
});
