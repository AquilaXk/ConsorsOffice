import assert from "node:assert/strict";
import test from "node:test";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule } from "./test-support/modules.mjs";
import { makeFixtureFile, pickFile } from "./test-support/fixture-files.mjs";
import { demoHtml } from "./test-support/demo-fixtures.mjs";

// PD-1046: the sheet page setup's 인쇄 품질, 첫 페이지 번호, header/footer scaling options and the
// header/footer edit modal's picture insert/format reach the layout JSON and the printed pages.

const PNG_1X1 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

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

test("PD-1046 인쇄 품질 and 첫 페이지 번호 are on the 용지 tab, validated and saved", async () => {
  const t = await openPageSetup();
  const quality = t.field("print-quality");
  assert.equal(quality.tagName, "SELECT");
  assert.deepEqual(Array.from(quality.querySelectorAll("option")).map((o) => o.textContent), ["(자동)", "150 dpi", "300 dpi", "600 dpi", "1200 dpi"]);
  quality.value = "600";
  t.fire(quality);
  t.field("first-page-number").value = "3";
  t.fire(t.field("first-page-number"));
  await t.apply();
  assert.equal(t.dialog.open, false);
  assert.equal(t.layout.pageOf("Sheet1").printQuality, 600);
  assert.equal(t.layout.pageOf("Sheet1").firstPageNumber, 3);

  t.userClick(t.document.querySelector('.md-item[data-sheet-act="page-setup"]'));
  await flushAsyncTurns(20);
  assert.equal(t.field("print-quality").value, "600");
  assert.equal(t.field("first-page-number").value, "3");
  t.field("first-page-number").value = "40000";
  t.fire(t.field("first-page-number"));
  await t.apply();
  assert.equal(t.dialog.open, true, "an out-of-range first page number keeps the dialog open");
  assert.equal(t.document.getElementById("sp-status").textContent, "첫 페이지 번호는 1에서 32767 사이여야 합니다");
  t.field("first-page-number").value = "";
  t.fire(t.field("first-page-number"));
  t.field("print-quality").value = "";
  t.fire(t.field("print-quality"));
  await t.apply();
  assert.equal(t.layout.pageOf("Sheet1").firstPageNumber, undefined);
  assert.equal(t.layout.pageOf("Sheet1").printQuality, undefined);

  const core = t.host.__CONSORSOFFICE_SHEET_PAGE_CORE__;
  const base = core.toFields(null);
  assert.equal(core.fromFields({ ...base, firstPage: "0" }, null).error, "첫 페이지 번호는 1에서 32767 사이여야 합니다");
  assert.equal(core.fromFields({ ...base, printQuality: "5000" }, null).error, "인쇄 품질은 1에서 4800 dpi 사이여야 합니다");
  assert.equal(core.fromFields({ ...base, printQuality: "abc" }, null).error, "인쇄 품질은 1에서 4800 dpi 사이여야 합니다");
  const kept = core.fromFields({ ...base, firstPage: "7", printQuality: "1200" }, null).page;
  assert.equal(kept.firstPageNumber, 7);
  assert.equal(kept.printQuality, 1200);
});

test("PD-1046 문서에 맞게 배율 조정 and 페이지 여백에 맞추기 default on and save when off", async () => {
  const t = await openPageSetup();
  t.document.querySelector('#sheet-page-dialog [data-sp-tab="headerfooter"]').click();
  assert.equal(t.field("hf-scale-with-doc").checked, true);
  assert.equal(t.field("hf-align-with-margins").checked, true);
  t.field("hf-scale-with-doc").checked = false;
  t.fire(t.field("hf-scale-with-doc"));
  t.field("hf-align-with-margins").checked = false;
  t.fire(t.field("hf-align-with-margins"));
  t.field("header-preset").value = "custom";
  t.fire(t.field("header-preset"));
  t.field("header-left").value = "머리글";
  t.fire(t.field("header-left"), "input");
  await t.apply();
  const hf = t.layout.pageOf("Sheet1").headerFooter;
  assert.equal(hf.scaleWithDoc, false);
  assert.equal(hf.alignWithMargins, false);
  t.userClick(t.document.querySelector('.md-item[data-sheet-act="page-setup"]'));
  await flushAsyncTurns(20);
  t.document.querySelector('#sheet-page-dialog [data-sp-tab="headerfooter"]').click();
  assert.equal(t.field("hf-scale-with-doc").checked, false);
  assert.equal(t.field("hf-align-with-margins").checked, false);
  assert.equal(t.field("header-left").value, "머리글");
});

test("PD-1046 the header edit modal inserts a picture, inserts its token and formats size, crop and brightness", async () => {
  const t = await openPageSetup();
  t.host.FileReader = class {
    readAsDataURL() {
      this.result = "data:image/png;base64," + PNG_1X1;
      this.onload?.();
    }
  };
  t.document.querySelector('#sheet-page-dialog [data-sp-tab="headerfooter"]').click();
  t.document.getElementById("sp-header-edit-btn").click();
  const modal = t.document.getElementById("sheet-hf-edit-dialog");
  assert.equal(modal.open, true);
  const input = t.document.getElementById("sp-hf-picture-file");
  Object.defineProperty(input, "files", { value: [{ name: "logo.png", size: 100 }], configurable: true });
  t.fire(input);
  await flushAsyncTurns(10);
  assert.match(t.document.getElementById("sp-hf-edit-left").value, /&\[그림\]/);
  assert.equal(t.document.getElementById("sp-hf-picture-status").textContent, "그림: 1 × 1 px");
  t.document.getElementById("sp-hf-picture-format").click();
  const format = t.document.getElementById("sheet-hf-picture-dialog");
  assert.equal(format.open, true);
  t.document.getElementById("sp-hf-pic-width").value = "120";
  t.document.getElementById("sp-hf-pic-height").value = "48";
  t.document.getElementById("sp-hf-pic-crop-left").value = "10";
  t.document.getElementById("sp-hf-pic-crop-top").value = "5";
  t.document.getElementById("sp-hf-pic-crop-right").value = "20";
  t.document.getElementById("sp-hf-pic-crop-bottom").value = "5";
  t.document.getElementById("sp-hf-pic-brightness").value = "25";
  t.document.getElementById("btn-sheet-hf-pic-ok").click();
  assert.equal(format.open, false);
  assert.equal(t.document.getElementById("sp-hf-picture-status").textContent, "그림: 120 × 48 px");
  t.document.getElementById("btn-sheet-hf-edit-ok").click();
  assert.equal(modal.open, false);
  await t.apply();
  const hf = t.layout.pageOf("Sheet1").headerFooter;
  assert.equal(hf.headerPreset, "custom");
  assert.match(hf.header.left, /&\[그림\]/);
  const picture = hf.pictures.header.left;
  assert.equal(picture.mime, "image/png");
  assert.equal(picture.data, PNG_1X1);
  assert.equal(picture.widthPx, 120);
  assert.equal(picture.heightPx, 48);
  assert.equal(picture.brightness, 25);
  assert.deepEqual(picture.crop, { left: 10000, top: 5000, right: 20000, bottom: 5000 });
});

test("PD-1046 the picture format dialog rejects out-of-range values and can delete the picture", async () => {
  const t = await openPageSetup();
  t.host.FileReader = class {
    readAsDataURL() {
      this.result = "data:image/png;base64," + PNG_1X1;
      this.onload?.();
    }
  };
  t.document.querySelector('#sheet-page-dialog [data-sp-tab="headerfooter"]').click();
  t.document.getElementById("sp-header-edit-btn").click();
  const input = t.document.getElementById("sp-hf-picture-file");
  Object.defineProperty(input, "files", { value: [{ name: "logo.png", size: 100 }], configurable: true });
  t.fire(input);
  await flushAsyncTurns(10);
  t.document.getElementById("sp-hf-picture-format").click();
  t.document.getElementById("sp-hf-pic-crop-left").value = "60";
  t.document.getElementById("sp-hf-pic-crop-right").value = "60";
  t.document.getElementById("btn-sheet-hf-pic-ok").click();
  assert.equal(t.document.getElementById("sheet-hf-picture-dialog").open, true);
  assert.match(t.document.getElementById("sp-hf-pic-status").textContent, /99%/);
  t.document.getElementById("sp-hf-pic-crop-left").value = "0";
  t.document.getElementById("sp-hf-pic-crop-right").value = "0";
  t.document.getElementById("sp-hf-pic-brightness").value = "200";
  t.document.getElementById("btn-sheet-hf-pic-ok").click();
  assert.equal(t.document.getElementById("sheet-hf-picture-dialog").open, true);
  assert.match(t.document.getElementById("sp-hf-pic-status").textContent, /밝기/);
  t.document.getElementById("btn-sheet-hf-pic-delete").click();
  assert.equal(t.document.getElementById("sheet-hf-picture-dialog").open, false);
  assert.equal(t.document.getElementById("sp-hf-picture-status").textContent, "삽입된 그림 없음");
  t.document.getElementById("btn-sheet-hf-edit-ok").click();
  await t.apply();
  const hf = t.layout.pageOf("Sheet1").headerFooter;
  assert.equal(hf?.pictures, undefined);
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
  await pickFile(h.document, makeFixtureFile("인쇄.xlsx", { sheets: [{ name: "Sheet1", cells: [{ ref: "A1", raw: "가" }] }] }));
  await flushAsyncTurns(12);
  const layout = h.host.__CONSORSOFFICE_SHEET_LAYOUT__;
  const print = async () => {
    h.document.defaultView.__CONSORSOFFICE_NATIVE_MENU__("file:print");
    await flushAsyncTurns(8);
    return printed.at(-1);
  };
  return { h, layout, print };
}

test("PD-1046 printed pages show the header/footer, first page number, total pages, scaling flags and picture", async () => {
  const t = await openPrint();
  t.layout.setPage("Sheet1", {
    margins: { top: 500, bottom: 500, left: 1000, right: 500, header: 300, footer: 300 },
    firstPageNumber: 3,
    headerFooter: {
      header: { left: "왼쪽", center: "&[페이지] / &[전체 페이지 수]", right: "&[그림]" },
      footer: { left: "", center: "&[탭]", right: "&[날짜]" },
      scaleWithDoc: false,
      alignWithMargins: false,
      picture: { mime: "image/png", data: PNG_1X1, widthPx: 40, heightPx: 20, brightness: 50 },
    },
  });
  const root = await t.print();
  const page = root.querySelector(".eo-print-sheet-page");
  const header = page.querySelector(".eo-print-hf-header");
  const footer = page.querySelector(".eo-print-hf-footer");
  assert.ok(header && footer);
  const spans = [...header.querySelectorAll(":scope > span")].map((s) => s.textContent);
  assert.deepEqual(spans, ["왼쪽", "3 / 1", ""]);
  assert.ok(header.querySelector(".eo-print-hf-picture"), "the &[그림] token shows the picture");
  assert.equal(header.querySelector(".eo-print-hf-picture").style.width, "40px");
  assert.equal(header.querySelector(".eo-print-hf-picture").style.height, "20px");
  assert.equal(header.querySelector(".eo-print-hf-picture").style.filter, "brightness(1.50)");
  assert.equal([...footer.querySelectorAll(":scope > span")].map((s) => s.textContent)[1], "Sheet1");
  assert.equal(header.style.left, "0mm", "alignWithMargins=false starts at the page edge");
  assert.equal(header.style.fontSize, "9.00pt", "scaleWithDoc=false keeps the header at 9pt");
  t.h.sandbox.dispatchWindowEvent("afterprint");

  t.layout.setPage("Sheet1", {
    scale: { percent: 50 },
    margins: { top: 500, bottom: 500, left: 1000, right: 500, header: 300, footer: 300 },
    headerFooter: { header: { left: "A", center: "", right: "" }, scaleWithDoc: true, alignWithMargins: true },
  });
  const scaled = (await t.print()).querySelector(".eo-print-sheet-page");
  const scaledHeader = scaled.querySelector(".eo-print-hf-header");
  assert.equal(scaledHeader.style.left, "25.4mm");
  assert.equal(scaledHeader.style.fontSize, "4.50pt");
});
