import assert from "node:assert/strict";
import test from "node:test";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule } from "./test-support/modules.mjs";
import { makeFixtureFile, pickFile } from "./test-support/fixture-files.mjs";
import { demoHtml } from "./test-support/demo-fixtures.mjs";

// PD-1055: header/footer pictures are kept per section (left/center/right of each header/footer
// variant), formatted and deleted per active section, and printed from the matching section picture.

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

test("PD-1055 header/footer pictures are kept per variant and side with per-side format and delete", async () => {
  const t = await openPageSetup();
  t.host.FileReader = class {
    readAsDataURL() {
      this.result = "data:image/png;base64," + PNG_1X1;
      this.onload?.();
    }
  };
  t.document.querySelector('#sheet-page-dialog [data-sp-tab="headerfooter"]').click();
  t.field("hf-odd-even").checked = true;
  t.fire(t.field("hf-odd-even"));
  t.field("hf-first-page").checked = true;
  t.fire(t.field("hf-first-page"));
  t.document.getElementById("sp-header-edit-btn").click();
  const modal = t.document.getElementById("sheet-hf-edit-dialog");
  const area = (side) => t.document.getElementById("sp-hf-edit-" + side);
  const status = () => t.document.getElementById("sp-hf-picture-status").textContent;
  const insert = async (side) => {
    area(side).focus();
    const input = t.document.getElementById("sp-hf-picture-file");
    Object.defineProperty(input, "files", { value: [{ name: side + ".png", size: 100 }], configurable: true });
    t.fire(input);
    await flushAsyncTurns(10);
  };
  const format = (width, height, brightness) => {
    t.document.getElementById("sp-hf-picture-format").click();
    t.document.getElementById("sp-hf-pic-width").value = String(width);
    t.document.getElementById("sp-hf-pic-height").value = String(height);
    t.document.getElementById("sp-hf-pic-brightness").value = String(brightness);
    t.document.getElementById("btn-sheet-hf-pic-ok").click();
  };

  assert.equal(status(), "삽입된 그림 없음");
  await insert("left");
  assert.match(area("left").value, /&\[그림\]/);
  assert.equal(status(), "그림: 1 × 1 px");
  format(120, 48, 25);
  assert.equal(status(), "그림: 120 × 48 px");

  area("center").focus();
  assert.equal(status(), "삽입된 그림 없음", "the center section starts without a picture");
  assert.equal(area("center").value, "");
  await insert("center");
  assert.match(area("center").value, /&\[그림\]/);
  format(64, 32, -10);
  assert.equal(status(), "그림: 64 × 32 px");

  t.document.querySelector('#sp-hf-edit-tabs [data-hf-variant="evenHeader"]').click();
  assert.equal(status(), "삽입된 그림 없음", "pictures are kept per variant");
  assert.equal(area("left").value, "");
  await insert("left");
  format(20, 20, 0);
  assert.equal(status(), "그림: 20 × 20 px");

  t.document.querySelector('#sp-hf-edit-tabs [data-hf-variant="firstHeader"]').click();
  area("center").focus();
  await insert("center");
  format(30, 15, 5);
  assert.equal(status(), "그림: 30 × 15 px");

  t.document.getElementById("btn-sheet-hf-edit-ok").click();
  assert.equal(modal.open, false);
  await t.apply();
  const hf = t.layout.pageOf("Sheet1").headerFooter;
  assert.equal(hf.header.left, "&[그림]");
  assert.equal(hf.header.center, "&[그림]");
  assert.equal(hf.pictures.header.left.widthPx, 120);
  assert.equal(hf.pictures.header.left.heightPx, 48);
  assert.equal(hf.pictures.header.left.brightness, 25);
  assert.equal(hf.pictures.header.center.widthPx, 64);
  assert.equal(hf.pictures.header.center.heightPx, 32);
  assert.equal(hf.pictures.header.center.brightness, -10);
  assert.equal(hf.pictures.header.right, undefined);
  assert.equal(hf.pictures.evenHeader.left.widthPx, 20);
  assert.equal(hf.pictures.firstHeader.center.widthPx, 30);
  assert.equal(hf.pictures.footer, undefined);

  t.userClick(t.document.querySelector('.md-item[data-sheet-act="page-setup"]'));
  await flushAsyncTurns(20);
  t.document.querySelector('#sheet-page-dialog [data-sp-tab="headerfooter"]').click();
  t.document.getElementById("sp-header-edit-btn").click();
  area("left").focus();
  assert.equal(status(), "그림: 120 × 48 px");
  area("center").focus();
  assert.equal(status(), "그림: 64 × 32 px");
  t.document.getElementById("sp-hf-picture-format").click();
  assert.equal(t.document.getElementById("sp-hf-pic-width").value, "64");
  assert.equal(t.document.getElementById("sp-hf-pic-height").value, "32");
  assert.equal(t.document.getElementById("sp-hf-pic-brightness").value, "-10");
  t.document.getElementById("btn-sheet-hf-pic-delete").click();
  assert.equal(status(), "삽입된 그림 없음");
  area("left").focus();
  assert.equal(status(), "그림: 120 × 48 px", "deleting the center picture keeps the left one");
  t.document.getElementById("btn-sheet-hf-edit-ok").click();
  await t.apply();
  const after = t.layout.pageOf("Sheet1").headerFooter;
  assert.equal(after.pictures.header.left.widthPx, 120);
  assert.equal(after.pictures.header.center, undefined);
  assert.equal(after.pictures.evenHeader.left.widthPx, 20);
});

test("PD-1055 legacy single picture fields expand to token slots and the new pictures map wins", async () => {
  const t = await openPageSetup();
  const core = t.host.__CONSORSOFFICE_SHEET_PAGE_CORE__;
  const base = core.toFields(null);
  const legacy = core.fromFields({
    ...base,
    header: { left: "&[그림]", center: "", right: "" },
    footer: { left: "", center: "&[그림]", right: "" },
    headerPreset: "custom",
    footerPreset: "custom",
    hfPicture: { mime: "image/png", data: PNG_1X1, widthPx: 30, heightPx: 15 },
  }, null);
  assert.equal(legacy.error, undefined);
  assert.equal(legacy.page.headerFooter.pictures.header.left.widthPx, 30);
  assert.equal(legacy.page.headerFooter.pictures.footer.center.widthPx, 30);

  const fields = core.toFields({
    headerFooter: {
      header: { left: "&[그림]" },
      picture: { mime: "image/png", data: PNG_1X1, widthPx: 30, heightPx: 15 },
    },
  });
  assert.equal(fields.hfPictures["header.left"].widthPx, 30);
  assert.equal(fields.hfPictures["footer.center"], undefined);

  const both = core.fromFields({
    ...base,
    header: { left: "&[그림]", center: "", right: "" },
    headerPreset: "custom",
    hfPictures: { "header.left": { mime: "image/png", data: PNG_1X1, widthPx: 10, heightPx: 10 } },
    hfPicture: { mime: "image/png", data: PNG_1X1, widthPx: 99, heightPx: 99 },
  }, null);
  assert.equal(both.page.headerFooter.pictures.header.left.widthPx, 10, "the pictures map wins over the legacy picture");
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

test("PD-1055 printed pages render each side's own picture across variants", async () => {
  const t = await openPrint();
  const pic = (widthPx, heightPx, brightness) => ({ mime: "image/png", data: PNG_1X1, widthPx, heightPx, brightness });
  t.layout.setPage("Sheet1", {
    rowBreaks: [2, 3],
    margins: { top: 500, bottom: 500, left: 1000, right: 500, header: 300, footer: 300 },
    headerFooter: {
      firstPageDifferent: true,
      oddEvenDifferent: true,
      header: { left: "&[그림]", center: "", right: "&[그림]" },
      footer: { left: "", center: "&[그림]", right: "" },
      evenHeader: { left: "&[그림]", center: "", right: "" },
      firstHeader: { left: "&[그림]", center: "", right: "" },
      firstFooter: { left: "", center: "", right: "&[그림]" },
      pictures: {
        header: { left: pic(40, 20, 50), right: pic(24, 12, 0) },
        footer: { center: pic(16, 8, -20) },
        evenHeader: { left: pic(10, 10, 0) },
        firstHeader: { left: pic(12, 6, 0) },
        firstFooter: { right: pic(8, 8, 10) },
      },
    },
  });
  const root = await t.print();
  const pages = [...root.querySelectorAll(".eo-print-sheet-page")];
  assert.equal(pages.length, 3);
  const headerSpans = (page) => page.querySelector(".eo-print-hf-header").querySelectorAll(":scope > span");
  const footerSpans = (page) => page.querySelector(".eo-print-hf-footer").querySelectorAll(":scope > span");

  const firstHeaderImg = headerSpans(pages[0])[0].querySelector(".eo-print-hf-picture");
  assert.ok(firstHeaderImg);
  assert.equal(firstHeaderImg.style.width, "12px");
  assert.equal(firstHeaderImg.style.height, "6px");
  const firstFooterImg = footerSpans(pages[0])[2].querySelector(".eo-print-hf-picture");
  assert.ok(firstFooterImg);
  assert.equal(firstFooterImg.style.width, "8px");
  assert.equal(firstFooterImg.style.height, "8px");
  assert.equal(firstFooterImg.style.filter, "brightness(1.10)");

  const evenHeaderImg = headerSpans(pages[1])[0].querySelector(".eo-print-hf-picture");
  assert.ok(evenHeaderImg);
  assert.equal(evenHeaderImg.style.width, "10px");
  assert.equal(pages[1].querySelector(".eo-print-hf-footer"), null, "the even page has no even footer");

  const oddLeft = headerSpans(pages[2])[0].querySelector(".eo-print-hf-picture");
  const oddRight = headerSpans(pages[2])[2].querySelector(".eo-print-hf-picture");
  const oddFooter = footerSpans(pages[2])[1].querySelector(".eo-print-hf-picture");
  assert.equal(oddLeft.style.width, "40px");
  assert.equal(oddLeft.style.height, "20px");
  assert.equal(oddLeft.style.filter, "brightness(1.50)");
  assert.equal(oddRight.style.width, "24px");
  assert.equal(oddRight.style.height, "12px");
  assert.equal(oddRight.style.filter, "");
  assert.equal(oddFooter.style.width, "16px");
  assert.equal(oddFooter.style.height, "8px");
  assert.equal(oddFooter.style.filter, "brightness(0.80)");
  t.h.sandbox.dispatchWindowEvent("afterprint");
});
