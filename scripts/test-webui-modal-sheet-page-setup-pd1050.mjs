import assert from "node:assert/strict";
import test from "node:test";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule } from "./test-support/modules.mjs";
import { makeFixtureFile, pickFile } from "./test-support/fixture-files.mjs";
import { demoHtml } from "./test-support/demo-fixtures.mjs";

// PD-1050: even/first page header/footer text, the text format dialog and their printed pages.

class FakeStyleSheet {
  constructor() { this.cssRules = []; }
  insertRule(text, at) {
    this.cssRules.splice(at, 0, { cssText: text, style: { props: {}, setProperty(k, v) { this.props[k] = v; } } });
    return at;
  }
}

async function openPageSetup() {
  const h = await createWorkspaceHarness({
    transformHtml: demoHtml,
    tauriInvoke: async (command, args) => {
      if (command === "get_workspace_bootstrap") return JSON.stringify({ platform: "macOS", shortcutModifier: "⌘", sheetSessions: true, openTabs: [] });
      if (command === "evaluate_sheet") {
        const body = JSON.parse(args.payload);
        return { open: { session: "s1" }, apply: { session: "s1", changed: [], circular: false }, close: { closed: true } }[body.sessionAction] ?? {};
      }
      return { status: "ok" };
    },
  });
  switchModule(h.document, "SHEET");
  await flushAsyncTurns(10);
  const layout = h.host.__CONSORSOFFICE_SHEET_LAYOUT__;
  h.userClick(h.document.querySelector('.md-item[data-sheet-act="page-setup"]'));
  await flushAsyncTurns(20);
  const document = h.document;
  const field = (id) => document.getElementById("sp-" + id);
  const fire = (el, type = "change") => el.dispatchEvent({ type, target: el, bubbles: true });
  const apply = async () => {
    document.getElementById("btn-sheet-page-apply").click();
    await flushAsyncTurns(20);
  };
  return { ...h, layout, field, fire, apply, dialog: document.getElementById("sheet-page-dialog") };
}

test("PD-1050 even and first page header/footer variants save, reopen and preview", async () => {
  const t = await openPageSetup();
  t.document.querySelector('#sheet-page-dialog [data-sp-tab="headerfooter"]').click();
  const evenGroup = t.document.getElementById("sp-hf-even-group");
  const firstGroup = t.document.getElementById("sp-hf-first-group");
  assert.equal(evenGroup.hidden, true);
  assert.equal(firstGroup.hidden, true);
  t.field("hf-odd-even").checked = true;
  t.fire(t.field("hf-odd-even"));
  t.field("hf-first-page").checked = true;
  t.fire(t.field("hf-first-page"));
  assert.equal(evenGroup.hidden, false);
  assert.equal(firstGroup.hidden, false);

  t.document.getElementById("sp-even-header-edit-btn").click();
  let modal = t.document.getElementById("sheet-hf-edit-dialog");
  assert.equal(modal.open, true);
  assert.deepEqual(Array.from(t.document.querySelectorAll("#sp-hf-edit-tabs [data-hf-variant]")).map((b) => b.textContent), ["머리글", "짝수 페이지 머리글", "첫 페이지 머리글"]);
  assert.equal(t.document.querySelector("#sp-hf-edit-tabs .active").textContent, "짝수 페이지 머리글");
  t.document.getElementById("sp-hf-edit-center").value = "짝수 &[페이지]";
  t.document.getElementById("btn-sheet-hf-edit-ok").click();
  assert.equal(modal.open, false);
  assert.equal(t.field("even-header-center").value, "짝수 &[페이지]");
  assert.equal(t.field("even-header-preset").value, "custom");

  t.document.getElementById("sp-header-edit-btn").click();
  modal = t.document.getElementById("sheet-hf-edit-dialog");
  assert.equal(t.document.querySelector("#sp-hf-edit-tabs .active").textContent, "머리글");
  t.document.getElementById("sp-hf-edit-left").value = "홀수";
  t.document.getElementById("btn-sheet-hf-edit-ok").click();

  t.document.getElementById("sp-first-footer-edit-btn").click();
  modal = t.document.getElementById("sheet-hf-edit-dialog");
  assert.equal(t.document.querySelector("#sp-hf-edit-tabs .active").textContent, "첫 페이지 바닥글");
  t.document.getElementById("sp-hf-edit-right").value = "첫 바닥글";
  t.document.getElementById("btn-sheet-hf-edit-ok").click();
  assert.equal(t.field("first-footer-right").value, "첫 바닥글");

  await t.apply();
  const hf = t.layout.pageOf("Sheet1").headerFooter;
  assert.equal(hf.firstPageDifferent, true);
  assert.equal(hf.oddEvenDifferent, true);
  assert.equal(hf.header.left, "홀수");
  assert.equal(hf.evenHeader.center, "짝수 &[페이지]");
  assert.equal(hf.firstFooter.right, "첫 바닥글");
  assert.equal(hf.evenHeaderPreset, "custom");

  t.userClick(t.document.querySelector('.md-item[data-sheet-act="page-setup"]'));
  await flushAsyncTurns(20);
  t.document.querySelector('#sheet-page-dialog [data-sp-tab="headerfooter"]').click();
  assert.equal(t.document.getElementById("sp-hf-even-group").hidden, false);
  assert.equal(t.field("even-header-center").value, "짝수 &[페이지]");
  assert.equal(t.field("first-footer-right").value, "첫 바닥글");
});

test("PD-1050 the text format dialog writes a font/style/size code for the selection", async () => {
  const t = await openPageSetup();
  t.document.querySelector('#sheet-page-dialog [data-sp-tab="headerfooter"]').click();
  t.document.getElementById("sp-header-edit-btn").click();
  const area = t.document.getElementById("sp-hf-edit-left");
  area.value = "가나다";
  area.selectionStart = 0;
  area.selectionEnd = 2;
  t.document.getElementById("sp-hf-text-format").click();
  const dialog = t.document.getElementById("sheet-hf-text-format-dialog");
  assert.equal(dialog.open, true);
  t.document.getElementById("sp-hf-fmt-font").value = "바탕";
  t.document.getElementById("sp-hf-fmt-style").value = "boldItalic";
  t.document.getElementById("sp-hf-fmt-size").value = "14";
  t.document.getElementById("btn-sheet-hf-fmt-ok").click();
  assert.equal(dialog.open, false);
  assert.equal(area.value, '&"바탕,Bold Italic"&14가나&"맑은 고딕"&9다');
  t.document.getElementById("btn-sheet-hf-edit-ok").click();
  await t.apply();
  assert.equal(t.layout.pageOf("Sheet1").headerFooter.header.left, '&"바탕,Bold Italic"&14가나&"맑은 고딕"&9다');
});

test("PD-1050 the format dialog asks for a selection and the editor keeps the caret range", async () => {
  const t = await openPageSetup();
  t.document.querySelector('#sheet-page-dialog [data-sp-tab="headerfooter"]').click();
  t.document.getElementById("sp-header-edit-btn").click();
  const area = t.document.getElementById("sp-hf-edit-left");
  area.value = "텍스트";
  area.selectionStart = 0;
  area.selectionEnd = 0;
  t.document.getElementById("sp-hf-text-format").click();
  const dialog = t.document.getElementById("sheet-hf-text-format-dialog");
  assert.equal(dialog.open, true);
  assert.equal(t.document.getElementById("sp-hf-fmt-status").textContent, "서식을 적용할 텍스트를 선택하세요.");
  t.document.getElementById("btn-sheet-hf-fmt-ok").click();
  assert.equal(dialog.open, true, "no selection keeps the format dialog open");
  assert.equal(area.value, "텍스트");
  t.document.getElementById("sheet-hf-text-format-dialog").dispatchEvent({ type: "cancel", bubbles: true });
});

async function openPrint() {
  const h = await createWorkspaceHarness();
  const printed = [];
  h.host.CSSStyleSheet = FakeStyleSheet;
  h.host.requestAnimationFrame = (cb) => cb();
  h.host.getComputedStyle = () => ({ getPropertyValue: (p) => (p === "font-size" ? "11pt" : "") });
  h.host.print = () => { printed.push(h.document.getElementById("eo-print-root")); };
  h.document.adoptedStyleSheets = [];
  switchModule(h.document, "SHEET");
  await flushAsyncTurns();
  await pickFile(h.document, makeFixtureFile("인쇄.xlsx", { sheets: [{ name: "Sheet1", cells: [{ ref: "A1", raw: "가" }, { ref: "A2", raw: "나" }, { ref: "A3", raw: "다" }] }] }));
  await flushAsyncTurns(12);
  const layout = h.host.__CONSORSOFFICE_SHEET_LAYOUT__;
  const print = async () => {
    h.document.defaultView.__CONSORSOFFICE_NATIVE_MENU__("file:print");
    await flushAsyncTurns(8);
    return printed.at(-1);
  };
  return { h, layout, print };
}

test("PD-1050 printed pages pick the first, odd and even header/footer and render format runs", async () => {
  const t = await openPrint();
  t.layout.setPage("Sheet1", {
    rowBreaks: [2, 3],
    margins: { top: 500, bottom: 500, left: 1000, right: 500, header: 300, footer: 300 },
    headerFooter: {
      firstPageDifferent: true,
      oddEvenDifferent: true,
      header: { left: "", center: "홀수 &[페이지]", right: "" },
      evenHeader: { left: "", center: "짝수 &[페이지]", right: "" },
      firstHeader: { left: "", center: '&"바탕,Bold Italic"&14첫&"맑은 고딕"&9 머리글', right: "" },
      footer: { left: "바닥글", center: "", right: "" },
      evenFooter: { left: "짝수 바닥글", center: "", right: "" },
      firstFooter: { left: "첫 바닥글", center: "", right: "" },
    },
  });
  const root = await t.print();
  const pages = [...root.querySelectorAll(".eo-print-sheet-page")];
  assert.equal(pages.length, 3);
  const center = (page) => page.querySelector(".eo-print-hf-header").querySelectorAll("span")[1].textContent;
  assert.equal(center(pages[0]), "첫 머리글");
  assert.equal(center(pages[1]), "짝수 2");
  assert.equal(center(pages[2]), "홀수 3");
  assert.equal(pages[0].querySelector(".eo-print-hf-footer > span").textContent, "첫 바닥글");
  assert.equal(pages[1].querySelector(".eo-print-hf-footer > span").textContent, "짝수 바닥글");
  assert.equal(pages[2].querySelector(".eo-print-hf-footer > span").textContent, "바닥글");
  const firstHeader = pages[0].querySelector(".eo-print-hf-header").querySelectorAll("span")[1];
  const run = firstHeader.querySelector("span");
  assert.ok(run, "the formatted run is a span");
  assert.equal(run.textContent, "첫");
  assert.equal(run.style.fontFamily, '"바탕"');
  assert.equal(run.style.fontWeight, "bold");
  assert.equal(run.style.fontStyle, "italic");
  assert.equal(run.style.fontSize, "14.00pt");
  t.h.sandbox.dispatchWindowEvent("afterprint");
});
