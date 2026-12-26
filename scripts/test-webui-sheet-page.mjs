import assert from "node:assert/strict";
import test from "node:test";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule, studioItem } from "./test-support/modules.mjs";
import { demoHtml } from "./test-support/demo-fixtures.mjs";

// The sheet's page setup (PD-213): the 쪽 설정 dialog with its 용지 and 시트 tabs, the print area commands, the limits of
// each field, one undo step each, and the setup kept in the layout store (and so in the save payload).

async function open() {
  const harness = await createWorkspaceHarness({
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
  switchModule(harness.document, "SHEET");
  await flushAsyncTurns();
  const { document, userClick, host } = harness;
  const viewport = document.getElementById("sheet-viewport");
  viewport.clientHeight = 520;
  viewport.clientWidth = 960;
  const act = async (name) => {
    userClick(document.querySelector(`.md-item[data-sheet-act="${name}"]`));
    await flushAsyncTurns(20);
  };
  const field = (id) => document.getElementById("sp-" + id);
  const fire = (el) => el.dispatchEvent({ type: "change", target: el, bubbles: true });
  const type = (id, value) => {
    field(id).value = String(value);
    fire(field(id));
  };
  const core = host.__CONSORSOFFICE_SHEET_PAGE_CORE__;
  const layout = host.__CONSORSOFFICE_SHEET_LAYOUT__;
  const dialog = document.getElementById("sheet-page-dialog");
  const apply = async () => {
    document.getElementById("btn-sheet-page-apply").click();
    await flushAsyncTurns(20);
  };
  return { ...harness, act, field, fire, type, core, layout, dialog, apply, status: () => document.getElementById("sp-status").textContent };
}

test("쪽 설정 opens on the 용지 tab with a sheet's defaults: A4, portrait, the usual margins and 100%", async () => {
  const t = await open();
  await t.act("page-setup");
  assert.equal(t.dialog.open, true);
  assert.equal(t.field("paper").value, "9");
  assert.equal(t.field("portrait").checked, true);
  assert.deepEqual(["top", "bottom", "left", "right", "header", "footer"].map((k) => t.field(k).value), ["19.1", "19.1", "17.8", "17.8", "7.6", "7.6"]);
  assert.equal(t.field("scale-percent").checked, true);
  assert.equal(t.field("percent").value, "100");
  assert.equal(t.field("fit-width").disabled, true, "the fit fields wait for their choice");
  assert.equal(t.document.getElementById("sp-pane-paper").hidden, false);
  assert.equal(t.document.getElementById("sp-pane-sheet").hidden, true);
});

test("확인 stores the setup in the layout as one undo step, and undo brings the default back", async () => {
  const t = await open();
  await t.act("page-setup");
  t.type("paper", 8);
  t.field("landscape").checked = true;
  t.fire(t.field("landscape"));
  t.type("left", 10);
  t.field("scale-fit").checked = true;
  t.fire(t.field("scale-fit"));
  t.type("fit-width", 1);
  t.type("fit-height", 0);
  t.field("center-h").checked = true;
  t.document.querySelector('#sheet-page-dialog [data-sp-tab="sheet"]').click();
  t.type("print-area", "a1:d10, f15");
  t.type("title-rows", "1:2");
  t.type("title-cols", "A");
  t.field("grid").checked = true;
  t.field("headings").checked = true;
  await t.apply();
  assert.equal(t.dialog.open, false);
  assert.deepEqual(t.layout.pageOf("Sheet1"), {
    landscape: true, paper: 8, margins: { top: 750, bottom: 750, left: 394, right: 700, header: 300, footer: 300 },
    scale: { fitWidth: 1, fitHeight: 0 }, centerH: true, grid: true, headings: true, printArea: ["A1:D10", "F15"], titleRows: [1, 2], titleCols: [1, 1],
  });
  assert.deepEqual(t.layout.getAll().Sheet1.page, t.layout.pageOf("Sheet1"), "the layout JSON of the save payload carries it");
  assert.equal(t.document.getElementById("status-command-feedback").textContent, "페이지 설정 적용");
  t.userClick(studioItem(t.document, "studio-undo"));
  await flushAsyncTurns(20);
  assert.equal(t.layout.pageOf("Sheet1"), null);
});

test("a field that is wrong keeps the dialog open with its reason and changes nothing", async () => {
  const t = await open();
  for (const [id, value, message] of [
    ["percent", 9, "배율은 10에서 400 사이여야 합니다"],
    ["percent", 401, "배율은 10에서 400 사이여야 합니다"],
    ["percent", 12.5, "배율은 10에서 400 사이여야 합니다"],
    ["left", 600, "여백은 558.8mm 이하여야 합니다"],
    ["top", -1, "여백은 558.8mm 이하여야 합니다"],
  ]) {
    await t.act("page-setup");
    t.field(id).value = String(value);
    await t.apply();
    assert.equal(t.dialog.open, true, `${id} ${value}`);
    assert.equal(t.status(), message, `${id} ${value}`);
    t.dialog.close();
  }
  for (const [id, value, message] of [
    ["print-area", "A1:", "인쇄 영역이 올바르지 않습니다 (예: A1:D10, F15)"],
    ["print-area", "B2:A1:C3", "인쇄 영역이 올바르지 않습니다 (예: A1:D10, F15)"],
    ["print-area", Array.from({ length: 65 }, (_, i) => "A" + (i + 1)).join(","), "인쇄 영역이 올바르지 않습니다 (예: A1:D10, F15)"],
    ["title-rows", "3:2", "반복할 행이 올바르지 않습니다 (예: 1:2)"],
    ["title-rows", "1:257", "반복할 행이 올바르지 않습니다 (예: 1:2)"],
    ["title-rows", "1:5000", "반복할 행이 올바르지 않습니다 (예: 1:2)"],
    ["title-cols", "A:BM", "반복할 열이 올바르지 않습니다 (예: A:B)"],
    ["title-cols", "1", "반복할 열이 올바르지 않습니다 (예: A:B)"],
  ]) {
    await t.act("page-setup");
    t.field(id).value = value;
    await t.apply();
    assert.equal(t.dialog.open, true, `${id} ${value}`);
    assert.equal(t.status(), message, `${id} ${value}`);
    t.dialog.close();
  }
  await t.act("page-setup");
  t.field("scale-fit").checked = true;
  t.fire(t.field("scale-fit"));
  t.type("fit-width", 1001);
  await t.apply();
  assert.equal(t.status(), "맞출 페이지 수는 1000 이하여야 합니다");
  assert.equal(t.layout.pageOf("Sheet1"), null, "nothing was applied");
});

test("the limits sit exactly at the engine's bounds: 64 areas, 256 repeated rows, 64 repeated columns, 10 to 400 percent", async () => {
  const t = await open();
  const { core } = t;
  const sixtyFour = Array.from({ length: 64 }, (_, i) => "A" + (i + 1)).join(", ");
  assert.equal(core.parseRanges(sixtyFour).length, 64);
  assert.equal(core.parseRanges(sixtyFour + ", B1"), null);
  assert.deepEqual(core.parseLines("1:256", "row"), [1, 256]);
  assert.equal(core.parseLines("1:257", "row"), null);
  assert.deepEqual(core.parseLines("A:BL", "col"), [1, 64]);
  assert.equal(core.parseLines("A:BM", "col"), null);
  assert.deepEqual(core.parseRanges("$A$1:$B$2 ; c3"), ["A1:B2", "C3"]);
  assert.equal(core.parseRanges("A1:XFE5"), null);
  assert.equal(core.parseRanges("A0"), null);
  assert.deepEqual(core.parseLines("", "row"), []);
  assert.equal(core.fromFields({ ...core.toFields(null), percent: 400 }, null).page.scale.percent, 400);
  assert.equal(core.fromFields({ ...core.toFields(null), percent: 10 }, null).page.scale.percent, 10);
});

test("margins left as shown keep their exact thousandths of an inch; only an edited one changes", async () => {
  const t = await open();
  const { core } = t;
  const original = { margins: { left: 733, right: 700, top: 750, bottom: 750, header: 300, footer: 300 }, landscape: true };
  const same = core.fromFields(core.toFields(original), original).page;
  assert.deepEqual(same.margins, original.margins, "an untouched dialog does not round a file's margins");
  const edited = core.fromFields({ ...core.toFields(original), margins: { ...core.toFields(original).margins, top: 20 } }, original).page;
  assert.equal(edited.margins.left, 733);
  assert.equal(edited.margins.top, core.mmToMils(20));
  assert.equal(core.fromFields(core.toFields(null), null).page.margins, undefined, "the default margins are not written");
  assert.deepEqual(core.fromFields({ ...core.toFields(null), paper: 118 }, null).page.paper, 118, "a paper code of a file stays");
});

test("인쇄 영역 설정 makes the selection the print area and 해제 takes it away, each as one undo step", async () => {
  const t = await open();
  await t.act("print-area-set");
  const ref = t.layout.pageOf("Sheet1")?.printArea?.[0];
  assert.match(ref, /^[A-Z]+\d+(:[A-Z]+\d+)?$/);
  assert.equal(t.document.getElementById("status-command-feedback").textContent, "인쇄 영역 설정 " + ref);
  await t.act("print-area-clear");
  assert.equal(t.layout.pageOf("Sheet1"), null, "nothing else was set, so the setup is the default again");
  t.userClick(studioItem(t.document, "studio-undo"));
  await flushAsyncTurns(20);
  assert.deepEqual(t.layout.pageOf("Sheet1")?.printArea, [ref], "undo brings the area back");
  await t.act("print-area-clear");
  await t.act("print-area-clear");
  assert.equal(t.layout.pageOf("Sheet1"), null, "clearing without an area changes nothing");
});

test("the paper's size for printing follows the list and the orientation, A4 for a code it does not have", async () => {
  const { core } = await open();
  assert.deepEqual(core.paperMm(null), { width: 210, height: 297 });
  assert.deepEqual(core.paperMm({ paper: 8, landscape: true }), { width: 420, height: 297 });
  assert.deepEqual(core.paperMm({ paper: 1 }), { width: 215.9, height: 279.4 });
  assert.deepEqual(core.paperMm({ paper: 118 }), { width: 210, height: 297 });
});

test("the sheet's paper, orientation and margin commands are the page setup: no menu items of their own, one command search entry", async () => {
  const t = await open();
  const labels = [...t.document.querySelectorAll(".md-item[data-studio-menu-cmd]")].filter((el) => !el.closest("[hidden]")).map((el) => el.querySelector(".md-label").textContent);
  assert.equal(labels.includes("용지 방향") || labels.includes("여백") || labels.includes("용지 방향 전환") || labels.includes("여백 전환"), false);
  const items = t.host.__CONSORSOFFICE_NATIVE_MENU_TABLE__.sheetMenuPaletteItems(t.document).map((i) => i.title);
  assert.ok(items.includes("페이지 설정…") && items.includes("인쇄 영역 설정") && items.includes("인쇄 영역 해제"));
});

test("페이지 설정 has the four reference tabs and the header/footer pane controls", async () => {
  const t = await open();
  await t.act("page-setup");
  const page = t.dialog;
  assert.deepEqual([...page.querySelectorAll(".dialog-tab")].map((b) => b.textContent), ["페이지", "여백", "머리글/바닥글", "시트"]);
  assert.equal(t.document.getElementById("btn-sheet-page-print").textContent, "인쇄(P)...");
  assert.equal(t.document.getElementById("btn-sheet-page-print-preview").textContent, "인쇄 미리 보기(W)...");
  assert.equal(t.document.getElementById("btn-sheet-page-options").textContent, "옵션(O)...");
  assert.deepEqual(
    [...page.querySelectorAll(".dialog-footer button")].map((b) => b.textContent.trim()),
    ["취소", "확인"],
    "the reference action buttons sit above the footer and the footer keeps 취소→확인",
  );
  page.querySelector('[data-sp-tab="headerfooter"]').click();
  assert.equal(page.querySelector("#sp-pane-headerfooter").hidden, false);
  assert.equal(page.querySelector("#sp-pane-paper").hidden, true);
  assert.deepEqual(
    [...page.querySelectorAll("#sp-pane-headerfooter .sheet-hf-switches .dialog-checkbox")].map((l) => l.textContent.trim()),
    ["짝수와 홀수 페이지를 다르게 지정", "첫 페이지를 다르게 지정", "문서에 맞게 배율 조정", "페이지 여백에 맞추기"],
  );
  assert.equal(page.querySelector("#sp-header-edit-btn").textContent, "머리글 편집…");
  assert.equal(page.querySelector("#sp-footer-edit-btn").textContent, "바닥글 편집…");
  assert.deepEqual(
    [...page.querySelectorAll("#sp-header-preset option")].map((o) => o.textContent),
    ["(없음)", "페이지 번호", "페이지 번호/전체 페이지 수", "날짜", "시간", "문서 이름", "시트 이름", "사용자 지정"],
  );
  t.field("header-preset").value = "page";
  t.fire(t.field("header-preset"));
  const headerText = (side) => page.querySelector(`#sp-header-preview-text [data-hf-side="${side}"]`).textContent;
  assert.equal(headerText("center"), "1");
  page.querySelector("#sp-header-edit-btn").click();
  const hfModal = t.document.getElementById("sheet-hf-edit-dialog");
  assert.equal(hfModal.open, true);
  assert.equal(t.document.getElementById("sheet-hf-edit-title").textContent, "머리글");
  for (const [side, value] of [["left", "왼쪽"], ["center", "가운데"], ["right", "오른쪽"]]) {
    t.document.getElementById("sp-hf-edit-" + side).value = value;
  }
  t.document.getElementById("btn-sheet-hf-edit-ok").click();
  assert.equal(hfModal.open, false);
  assert.equal(t.field("header-preset").value, "custom");
  assert.deepEqual([headerText("left"), headerText("center"), headerText("right")], ["왼쪽", "가운데", "오른쪽"]);
  page.close();
});

test("the sheet print options, page order and header/footer setup are stored in the page setup", async () => {
  const t = await open();
  await t.act("page-setup");
  t.document.querySelector('#sheet-page-dialog [data-sp-tab="sheet"]').click();
  for (const id of ["black-white", "simple-print", "grid", "headings"]) {
    t.field(id).checked = true;
    t.fire(t.field(id));
  }
  t.field("memo").value = "sheetEnd";
  t.fire(t.field("memo"));
  t.field("cell-error").value = "dash";
  t.fire(t.field("cell-error"));
  t.field("order-over").checked = true;
  t.fire(t.field("order-over"));
  assert.deepEqual([1, 2, 3, 4].map((n) => t.document.getElementById("sp-order-n" + n).textContent), ["1", "3", "2", "4"]);
  t.document.querySelector('#sheet-page-dialog [data-sp-tab="headerfooter"]').click();
  t.field("hf-first-page").checked = true;
  t.fire(t.field("hf-first-page"));
  t.field("hf-odd-even").checked = true;
  t.fire(t.field("hf-odd-even"));
  t.field("footer-preset").value = "custom";
  t.fire(t.field("footer-preset"));
  for (const [side, value] of [["left", "왼쪽"], ["center", "가운데"], ["right", "오른쪽"]]) {
    const el = t.field("footer-" + side);
    el.value = value;
    el.dispatchEvent({ type: "input", target: el, bubbles: true });
  }
  await t.apply();
  assert.equal(t.dialog.open, false);
  assert.deepEqual(
    {
      blackWhite: t.layout.pageOf("Sheet1").blackWhite,
      simplePrint: t.layout.pageOf("Sheet1").simplePrint,
      memo: t.layout.pageOf("Sheet1").memo,
      cellError: t.layout.pageOf("Sheet1").cellError,
      pageOrder: t.layout.pageOf("Sheet1").pageOrder,
      headerFooter: t.layout.pageOf("Sheet1").headerFooter,
    },
    {
      blackWhite: true,
      simplePrint: true,
      memo: "sheetEnd",
      cellError: "dash",
      pageOrder: "overThenDown",
      headerFooter: {
        firstPageDifferent: true,
        oddEvenDifferent: true,
        footerPreset: "custom",
        footer: { left: "왼쪽", center: "가운데", right: "오른쪽" },
      },
    },
  );
  t.userClick(studioItem(t.document, "studio-undo"));
  await flushAsyncTurns(20);
  assert.equal(t.layout.pageOf("Sheet1"), null);
});

test("the sheet header/footer core validates 255-character text, strips control characters and drops stale preset text", async () => {
  const t = await open();
  const { core } = t;
  const base = core.toFields(null);
  const long = "가".repeat(256);
  for (const [which, value] of [["header", { left: "", center: long, right: "" }], ["footer", { left: long, center: "", right: "" }]]) {
    const res = core.fromFields({ ...base, headerPreset: "custom", footerPreset: "custom", [which]: value }, null);
    assert.equal(res.error, "머리글/바닥글은 255자 이하여야 합니다.", which);
  }
  const cleaned = core.fromFields({
    ...base,
    headerPreset: "custom",
    header: { left: "a\u0000b", center: "", right: "" },
    footerPreset: "none",
    footer: { left: "stale", center: "", right: "" },
  }, null).page;
  assert.equal(cleaned.headerFooter.header.left, "ab");
  assert.equal(cleaned.header.left, "ab", "the inline page-layout view shares the custom header");
  assert.equal("footer" in cleaned.headerFooter, false, "stale footer text is not kept for the none preset");
  assert.equal("footerPreset" in cleaned.headerFooter, false);
  assert.equal("footer" in cleaned, false);
  const preset = core.fromFields({ ...base, headerPreset: "page", header: { left: "stale", center: "", right: "" }, footerPreset: "evil", footer: base.footer }, null).page;
  assert.deepEqual(preset.headerFooter, { headerPreset: "page" }, "a non-custom preset keeps the preset and drops side text; an unknown preset falls back to none");
  const legacyFields = core.toFields({ header: { left: "A", center: "", right: "" }, footer: { left: "", center: "", right: "B" } });
  assert.equal(legacyFields.headerPreset, "custom", "legacy header text reads as custom");
  assert.equal(legacyFields.footerPreset, "custom", "legacy footer text reads as custom");
  const all = core.fromFields(legacyFields, null).page;
  assert.equal(all.headerFooter.headerPreset, "custom");
  assert.equal(all.headerFooter.footerPreset, "custom");
  assert.equal(all.headerFooter.header.left, "A");
  assert.equal(all.headerFooter.footer.right, "B");
});

test("the page setup dialog and the page layout inline editor share one header/footer setup in both directions", async () => {
  const t = await open();
  await t.act("page-setup");
  t.document.querySelector('#sheet-page-dialog [data-sp-tab="headerfooter"]').click();
  t.field("header-preset").value = "custom";
  t.fire(t.field("header-preset"));
  const input = (id, value) => {
    const el = t.field(id);
    el.value = value;
    el.dispatchEvent({ type: "input", target: el, bubbles: true });
  };
  input("header-center", "분기 보고서");
  t.field("hf-first-page").checked = true;
  t.fire(t.field("hf-first-page"));
  await t.apply();
  assert.equal(t.layout.pageOf("Sheet1").header.center, "분기 보고서", "the legacy view key is kept");
  assert.equal(t.layout.pageOf("Sheet1").headerFooter.header.center, "분기 보고서", "the dialog key carries the same header");
  await t.act("view-page-layout");
  await flushAsyncTurns(4);
  assert.equal(t.document.getElementById("sheet-pl-hdr-center").value, "분기 보고서", "the inline strip reads the dialog header");
  const footerRight = t.document.getElementById("sheet-pl-ftr-right");
  footerRight.value = "&P / &N";
  footerRight.dispatchEvent({ type: "change", target: footerRight, bubbles: true });
  await flushAsyncTurns(4);
  assert.equal(t.layout.pageOf("Sheet1").headerFooter.footer.right, "&P / &N");
  assert.equal(t.layout.pageOf("Sheet1").headerFooter.footerPreset, "custom");
  assert.equal(t.layout.pageOf("Sheet1").headerFooter.firstPageDifferent, true, "an inline edit keeps the other header/footer settings");
  await t.act("page-setup");
  assert.equal(t.field("footer-preset").value, "custom");
  assert.equal(t.field("footer-right").value, "&P / &N");
  assert.equal(t.field("hf-first-page").checked, true);
  t.dialog.close();
});

test("each sheet keeps its own header/footer setup", async () => {
  const t = await open();
  const { core, layout } = t;
  const base = core.toFields(null);
  const page = (left) => core.fromFields({ ...base, headerPreset: "custom", header: { left, center: "", right: "" } }, null).page;
  layout.setPage("Sheet1", page("첫 시트"));
  layout.setPage("Sheet2", page("둘째 시트"));
  assert.equal(layout.pageOf("Sheet1").headerFooter.header.left, "첫 시트");
  assert.equal(layout.pageOf("Sheet2").headerFooter.header.left, "둘째 시트");
});
