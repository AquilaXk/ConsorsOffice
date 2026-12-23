import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { readText } from "./test-support/read-text.mjs";
import { switchModule } from "./test-support/modules.mjs";

// 모달 전수 매칭 배치 6(PD-586): SLIDE 단락(397×456)·마스터 레이아웃(295×243)·실행 설정(421×220).

const UI = (name) => readText(fileURLToPath(new URL("../crates/consorsoffice-app/ui/" + name, import.meta.url)));
const TOKENS = UI("tokens.css");
const SHELL_CSS = UI("shell.css");
const INDEX_HTML = UI("index.html");

const byId = (h, id) => h.document.getElementById(id);
const fire = (el, type = "change") => el.dispatchEvent(new Event(type, { bubbles: true }));
const slideHarness = async (win) => {
  const h = await createWorkspaceHarness({ search: `?module=SLIDE&win=${win}` });
  await flushAsyncTurns(10);
  switchModule(h.document, "SLIDE");
  await flushAsyncTurns(6);
  return h;
};

test("PD-586 dialogs keep the reference window sizes in tokens and shell rules", () => {
  for (const [token, value] of [
    ["--modal-para-dialog-width", "397px"],
    ["--modal-para-dialog-height", "456px"],
    ["--modal-layout-dialog-width", "295px"],
    ["--modal-layout-dialog-height", "243px"],
    ["--modal-action-dialog-width", "421px"],
    ["--modal-action-dialog-height", "220px"],
  ]) {
    assert.match(TOKENS, new RegExp(`${token}:\\s*${value};`), token);
  }
  assert.match(SHELL_CSS, /#slide-para-dialog\s*\{\s*width:\s*min\(var\(--modal-para-dialog-width\)/);
  assert.match(SHELL_CSS, /#slide-layout-dialog\s*\{\s*width:\s*min\(var\(--modal-layout-dialog-width\)/);
  assert.match(SHELL_CSS, /#slide-action-dialog\s*\{\s*width:\s*min\(var\(--modal-action-dialog-width\)/);
});

test("단락 dialog follows the reference sections, alignment icons and spacing fields", async () => {
  const h = await slideHarness("w-pd586-para");
  const canvas = h.host.__CONSORSOFFICE_SLIDE_CANVAS__;
  const el = canvas.addElement({ kind: "textbox", x: 60, y: 80, w: 260, h: 90, text: "첫 줄\n둘째 줄" });
  canvas.selectElement(el.id);
  assert.equal(h.host.__CONSORSOFFICE_SLIDE_RUN_ACT__("format-para"), true);
  await flushAsyncTurns(3);
  const dlg = byId(h, "slide-para-dialog");
  assert.equal(dlg.open, true);
  assert.equal(byId(h, "slide-para-dialog-title").textContent, "단락");
  assert.deepEqual(Array.from(dlg.querySelectorAll(".slide-para-body > .dialog-section-title"), (n) => n.textContent.trim()), ["일반", "들여쓰기", "간격", "한글 입력 체계"]);
  assert.deepEqual(Array.from(dlg.querySelectorAll(".slide-para-align-group .dialog-btn"), (n) => [n.dataset.paraAlign, n.getAttribute("aria-label")]), [
    ["left", "왼쪽"], ["center", "가운데"], ["right", "오른쪽"], ["justify", "양쪽"],
  ]);
  assert.deepEqual(Array.from(dlg.querySelectorAll(".slide-para-footer .dialog-btn"), (n) => n.textContent.trim()), ["취소", "확인"]);
  assert.deepEqual(Array.from(dlg.querySelectorAll(".slide-para-body .dialog-label"), (n) => n.textContent.trim()), [
    "맞춤", "개요 수준:", "왼쪽:", "오른쪽:", "첫 줄:", "값:", "단락 앞:", "단락 뒤:", "줄 간격:", "값:", "적용 대상", "글머리 기호", "번호 매기기",
  ]);
  assert.equal(dlg.querySelector('label[for="slide-para-align"]').textContent, "맞춤");
  assert.equal(byId(h, "slide-para-indent-left").disabled, true);
  assert.equal(byId(h, "slide-para-first-line").disabled, true);
  assert.equal(byId(h, "slide-para-prohibit").disabled, true);
  const centerBtn = dlg.querySelector('[data-para-align="center"]');
  h.userClick(centerBtn);
  assert.equal(byId(h, "slide-para-align").value, "center");
  assert.equal(centerBtn.getAttribute("aria-pressed"), "true");
  byId(h, "slide-para-line-mode").value = "1.5";
  fire(byId(h, "slide-para-line-mode"));
  assert.equal(byId(h, "slide-para-line").value, "1.5");
  byId(h, "slide-para-before").value = "7";
  byId(h, "slide-para-after").value = "9";
  h.userClick(byId(h, "btn-slide-para-ok"));
  await flushAsyncTurns(4);
  assert.equal(el.align, "center");
  assert.equal(el.para?.lineSpacingPct, 150);
  assert.equal(el.para?.spaceBeforePt, 7);
  assert.equal(el.para?.spaceAfterPt, 9);
  assert.equal(dlg.open, false);
});

test("마스터 레이아웃 dialog shows the reference object placeholders and keeps the compatibility fields hidden", async () => {
  const h = await slideHarness("w-pd586-layout");
  h.host.__CONSORSOFFICE_SLIDE_CANVAS__.dialogs.openLayoutDialog();
  await flushAsyncTurns(3);
  const dlg = byId(h, "slide-layout-dialog");
  assert.equal(dlg.open, true);
  assert.equal(byId(h, "slide-layout-dialog-title").textContent, "마스터 레이아웃");
  assert.equal(dlg.querySelector(".slide-layout-heading").textContent.trim(), "개체 틀");
  assert.deepEqual(Array.from(dlg.querySelectorAll(".slide-layout-body > .slide-layout-check"), (n) => n.textContent.trim()), ["제목", "텍스트", "날짜", "슬라이드 번호", "바닥글"]);
  assert.deepEqual(Array.from(dlg.querySelectorAll(".slide-layout-footer .dialog-btn"), (n) => n.textContent.trim()), ["취소", "확인"]);
  assert.equal(dlg.querySelector(".slide-layout-extra").hidden, true);
  assert.equal(byId(h, "slide-master-ph-title").checked, true);
  assert.equal(byId(h, "slide-master-ph-text").checked, true);
  assert.equal(byId(h, "slide-master-ph-date").checked, false);
  assert.equal(byId(h, "slide-master-ph-slide-number").checked, false);
  assert.equal(byId(h, "slide-master-ph-footer").checked, false);
  byId(h, "slide-master-ph-text").checked = false;
  byId(h, "slide-master-ph-date").checked = true;
  h.userClick(byId(h, "btn-slide-layout-ok"));
  await flushAsyncTurns(5);
  const slide = h.host.__CONSORSOFFICE_SLIDE_CANVAS__.currentSlide();
  assert.deepEqual(slide.masterPlaceholders, { title: true, text: false, date: true, slideNumber: false, footer: false });
  assert.equal(byId(h, "slide-stage-box").dataset.masterPhText, "false");
  assert.equal(byId(h, "slide-stage-box").dataset.masterPhDate, "true");
  h.userClick(h.document.querySelector('[data-studio-menu-cmd="studio-undo"]'));
  await flushAsyncTurns(6);
  assert.equal(h.host.__CONSORSOFFICE_SLIDE_CANVAS__.currentSlide().masterPlaceholders, undefined);
  assert.equal(INDEX_HTML.includes('id="slide-layout-dialog-select"'), true);
});

test("실행 설정 dialog follows the reference tabs, radios and hyperlink list and applies the choice", async () => {
  const h = await slideHarness("w-pd586-action");
  h.userClick(byId(h, "btn-add-slide"));
  h.userClick(byId(h, "btn-add-slide"));
  await flushAsyncTurns(4);
  const canvas = h.host.__CONSORSOFFICE_SLIDE_CANVAS__;
  const el = canvas.addElement({ kind: "textbox", x: 60, y: 80, w: 240, h: 80, text: "동작" });
  canvas.selectElement(el.id);
  assert.equal(h.host.__CONSORSOFFICE_SLIDE_RUN_ACT__("action-dialog"), true);
  await flushAsyncTurns(3);
  const dlg = byId(h, "slide-action-dialog");
  assert.equal(dlg.open, true);
  assert.equal(byId(h, "slide-action-dialog-title").textContent, "실행 설정");
  assert.deepEqual(Array.from(dlg.querySelectorAll("[data-sa-tab]"), (n) => n.textContent.trim()), ["마우스를 클릭할 때", "마우스를 위에 놓았을 때"]);
  for (const tab of ["click", "hover"]) {
    assert.deepEqual(Array.from(dlg.querySelectorAll(`[data-sa-pane="${tab}"] .dialog-checkbox`), (n) => n.textContent.trim()), ["없음(N)", "하이퍼링크(H)", "개체 실행(A)"]);
    assert.equal(byId(h, `sa-${tab}-object`).disabled, true);
    assert.deepEqual(Array.from(byId(h, `sa-link-${tab}`).querySelectorAll("option"), (o) => [o.value, o.textContent, o.disabled]), [
      ["next", "다음 슬라이드", false],
      ["previous", "이전 슬라이드", false],
      ["first", "첫째 슬라이드", false],
      ["last", "마지막 슬라이드", false],
      ["slide", "슬라이드 번호...", false],
      ["url", "URL...", true],
    ]);
  }
  assert.deepEqual(Array.from(dlg.querySelectorAll(".sa-footer .dialog-btn"), (n) => n.textContent.trim()), ["취소", "확인"]);
  assert.equal(dlg.querySelector(".sa-extra").hidden, true);
  assert.equal(byId(h, "sa-click-none").checked, true);
  h.userClick(byId(h, "sa-click-jump"));
  fire(byId(h, "sa-click-jump"));
  byId(h, "sa-link-click").value = "last";
  fire(byId(h, "sa-link-click"));
  h.userClick(dlg.querySelector('[data-sa-tab="hover"]'));
  h.userClick(byId(h, "sa-hover-jump"));
  fire(byId(h, "sa-hover-jump"));
  byId(h, "sa-link-hover").value = "slide";
  fire(byId(h, "sa-link-hover"));
  assert.equal(dlg.querySelector('[data-sa-pane="hover"] .sa-slide-number').hidden, false);
  byId(h, "sa-slide-hover").value = "2";
  fire(byId(h, "sa-slide-hover"));
  h.userClick(byId(h, "btn-slide-action-ok"));
  await flushAsyncTurns(4);
  assert.equal(el.actionClick, "last");
  assert.equal(el.actionHover, "slide:2");
  assert.equal(dlg.open, false);
});
