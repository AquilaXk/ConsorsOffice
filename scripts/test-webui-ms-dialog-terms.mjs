import assert from "node:assert/strict";
import test from "node:test";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule } from "./test-support/modules.mjs";
import { demoHtml } from "./test-support/demo-fixtures.mjs";

// Reference app Korean dialog terms for DOC table borders/shading, SHEET page setup and shapes, SLIDE paragraph.

test("DOC table borders and shading use the Korean office dialog terms", async () => {
  const h = await createWorkspaceHarness({ search: "?module=DOC&win=w-ms-dialog-doc" });
  await flushAsyncTurns(10);
  const dlg = h.document.getElementById("doc-cell-border-dialog");
  assert.equal(dlg.querySelector("#doc-cell-border-title")?.textContent, "테두리 및 음영");
  assert.equal(dlg.querySelector(".dialog-tabs")?.getAttribute("aria-label"), "테두리 및 음영");
  assert.deepEqual([...dlg.querySelectorAll(".dialog-tab")].map((b) => b.textContent), ["테두리", "음영"]);
  assert.deepEqual(
    [...dlg.querySelectorAll("#doc-cb-pane-bg .doc-table-shade .doc-hidden-control .dialog-checkbox")].map((l) => l.textContent.trim()),
    ["채우기 없음", "채우기"],
  );
  assert.deepEqual(
    [...dlg.querySelectorAll("#doc-cb-pane-bg .doc-table-shade .doc-shade-title")].map((s) => s.textContent),
    ["채우기", "무늬"],
  );
  assert.equal(h.document.getElementById("doc-table-props-title")?.textContent, "표 속성");
});

test("SHEET page setup and shape dialogs use the Korean spreadsheet dialog terms", async () => {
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
  h.userClick(h.document.querySelector('.md-item[data-sheet-act="page-setup"]'));
  await flushAsyncTurns(20);
  const page = h.document.getElementById("sheet-page-dialog");
  assert.equal(page.open, true);
  assert.deepEqual([...page.querySelectorAll("#sp-pane-paper .dialog-section-title")].map((s) => s.textContent), ["용지 방향", "배율"]);
  assert.equal(page.querySelector('label[for="sp-paper"]')?.textContent, "용지 크기:");
  assert.equal(page.querySelector("#sp-scale-percent")?.closest("label")?.textContent.trim(), "확대/축소 배율:");
  assert.equal(page.querySelector("#sp-scale-fit")?.closest("label")?.textContent.trim(), "자동 맞춤:");
  assert.equal(page.querySelector('label[for="sp-fit-width"]')?.textContent, "용지 너비");
  assert.equal(page.querySelector('label[for="sp-fit-height"]')?.textContent, "용지 높이");
  assert.deepEqual([...page.querySelectorAll("#sp-pane-paper .dialog-unit")].map((u) => u.textContent), ["%"]);
  assert.deepEqual([...page.querySelectorAll("#sp-pane-margin .dialog-section-title")].map((s) => s.textContent), ["페이지 가운데 맞춤"]);
  assert.equal(page.querySelector('#sp-cell-error option[value="none"]')?.textContent, "표시된 대로");
  assert.deepEqual([...page.querySelectorAll("#sheet-page-dialog .dialog-tab")].map((t) => t.textContent), ["페이지", "여백", "머리글/바닥글", "시트"]);
  assert.deepEqual(
    [...page.querySelectorAll("#sheet-page-dialog .sheet-page-actions button")].map((b) => b.textContent.trim()),
    ["인쇄(P)...", "인쇄 미리 보기(W)...", "옵션(O)..."],
  );
  assert.deepEqual(
    [...page.querySelectorAll("#sheet-page-dialog .dialog-footer button")].map((b) => b.textContent.trim()),
    ["취소", "확인"],
  );
  page.close();

  assert.equal(h.host.__CONSORSOFFICE_NATIVE_MENU__("insert:shape"), true);
  await flushAsyncTurns(5);
  assert.equal(h.document.getElementById("sheet-shape-dialog").open, true);
  assert.deepEqual(
    [...h.document.querySelectorAll("#sheet-shape-kind option")]
      .filter((o) => o.value === "roundRect" || o.value === "callout")
      .map((o) => [o.value, o.textContent]),
    [["roundRect", "모서리가 둥근 직사각형"], ["callout", "설명선"]],
  );
});

test("SLIDE paragraph dialog uses the Korean presentation alignment terms", async () => {
  const h = await createWorkspaceHarness({ search: "?module=SLIDE&win=w-ms-dialog-slide" });
  await flushAsyncTurns(10);
  switchModule(h.document, "SLIDE");
  await flushAsyncTurns(6);
  const canvas = h.host.__CONSORSOFFICE_SLIDE_CANVAS__;
  canvas.addElement({ kind: "shape", x: 60, y: 80, w: 240, h: 100, text: "첫 줄\n둘째 줄" });
  h.host.__CONSORSOFFICE_SLIDE_RUN_ACT__("format-para");
  await flushAsyncTurns(4);
  const dlg = h.document.getElementById("slide-para-dialog");
  assert.equal(dlg.open, true);
  assert.equal(dlg.querySelector('label[for="slide-para-align"]')?.textContent, "맞춤");
  assert.deepEqual(
    [...dlg.querySelectorAll("#slide-para-align option")].map((o) => [o.value, o.textContent]),
    [["left", "왼쪽"], ["center", "가운데"], ["right", "오른쪽"], ["justify", "양쪽"]],
  );
});
