import test from "node:test";
import assert from "node:assert/strict";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";
import { createRunHarness, p } from "./test-support/doc-run-harness.mjs";

// DOC 페이지 테두리 실캡처 1:1 대조 재작업 (PD-1102):
// 참조 실캡처 기준 라벨(`테두리 장식하기(R):`, `옵션(O)…`, `적용 대상(L):` 4항목),
// 옵션 창 4종 체크박스(`단락 테두리와 표 모서리를 페이지 테두리에 맞춤(A)`, `항상 앞에 표시(L)`,
// `머리글 둘러싸기(H)`, `바닥글 둘러싸기(F)`), pt 단위 인라인 스테퍼, 미리 보기 및 다쪽 오버레이 적용을 검증한다.

const byId = (h, id) => h.document.getElementById(id);
const run = async (h, cmd) => {
  h.userClick(studioItem(h.document, cmd));
  await flushAsyncTurns(8);
};
const click = (h, id) => h.userClick(byId(h, id));
const clickEach = (h, selector) => h.userClick(h.document.querySelector(selector));
const change = (h, id, value) => {
  const el = byId(h, id);
  el.value = String(value);
  el.dispatchEvent({ type: "change", target: el, bubbles: true });
};
const payload = (h) => h.host.__CONSORSOFFICE_SAVE_DOC_META__.collectDocAnnotations(h.editor);

test("PD-1102: page border tab matches reference labels, 4 apply-to options, preview and footer order", async () => {
  const h = await createRunHarness([p("본문")]);
  await run(h, "layout-page-border");
  const dlg = byId(h, "doc-para-border-dialog");
  assert.equal(dlg.open, true);
  assert.deepEqual(
    [...dlg.querySelectorAll(".dialog-tab")].map((b) => b.textContent.trim()),
    ["테두리(B)", "페이지 테두리(P)", "음영(S)"],
  );
  const pagePane = dlg.querySelector('[data-pb-pane="page"]');
  assert.equal(pagePane.hidden, false);
  assert.equal(pagePane.querySelector('label[for="doc-pg-style"]').textContent.trim(), "스타일(Y):");
  assert.equal(pagePane.querySelector('label[for="doc-pg-width"]').textContent.trim(), "두께(W):");
  assert.equal(pagePane.querySelector('label[for="doc-pg-art"]').textContent.trim(), "테두리 장식하기(R):");
  assert.equal(pagePane.querySelector('label[for="doc-pg-apply-to"]').textContent.trim(), "적용 대상(L):");
  assert.equal(byId(h, "doc-pg-options-toggle").textContent.trim(), "옵션(O)…");
  assert.deepEqual(
    [...byId(h, "doc-pg-apply-to").querySelectorAll("option")].map((o) => [o.value, o.textContent.trim()]),
    [
      ["whole", "문서 전체"],
      ["section", "이 구역"],
      ["firstPage", "이 구역 - 첫 페이지만"],
      ["notFirstPage", "이 구역 - 첫 페이지를 제외한 모두"],
    ],
  );
  assert.ok(pagePane.querySelector("#doc-pg-preview .doc-preview-lines"), "preview renders corner marks and lines");
  assert.deepEqual(
    [...dlg.querySelectorAll(".dialog-footer .dialog-btn")].map((b) => b.textContent.trim()),
    ["취소", "확인"],
  );
  // Shading tab exposes live preview sample.
  assert.ok(byId(h, "doc-pb-shade-sample"), "shading tab has preview box");
});

test("PD-1102: page border options wire all 4 checkboxes, pt units, live preview and round-trip into payload", async () => {
  const h = await createRunHarness([p("본문")]);
  await run(h, "layout-page-border");
  clickEach(h, '[data-pg-preset="box"]');
  change(h, "doc-pg-apply-to", "firstPage");
  click(h, "doc-pg-options-toggle");
  await flushAsyncTurns(6);
  const optDlg = byId(h, "doc-page-border-option-dialog");
  assert.equal(optDlg.open, true);
  // Every margin input carries an adjacent pt unit wrapped into `.eo-stepper`.
  const units = [...optDlg.querySelectorAll(".doc-option-fields .dialog-unit")].map((u) => u.textContent.trim());
  assert.deepEqual(units, ["pt", "pt", "pt", "pt"]);
  assert.ok(byId(h, "doc-pgo-preview"), "option dialog shows live preview");
  // Edge of page mode: always-in-front is enabled & checked; text-only options are disabled.
  assert.equal(byId(h, "doc-pgo-front").disabled, false);
  assert.equal(byId(h, "doc-pgo-front").checked, true);
  assert.equal(byId(h, "doc-pgo-align").disabled, true);
  assert.equal(byId(h, "doc-pgo-header").disabled, true);
  assert.equal(byId(h, "doc-pgo-footer").disabled, true);
  // Switch to text mode: all 4 checkboxes become enabled.
  change(h, "doc-pgo-from", "text");
  assert.equal(byId(h, "doc-pgo-align").disabled, false);
  assert.equal(byId(h, "doc-pgo-front").disabled, false);
  assert.equal(byId(h, "doc-pgo-header").disabled, false);
  assert.equal(byId(h, "doc-pgo-footer").disabled, false);
  byId(h, "doc-pgo-align").checked = true;
  byId(h, "doc-pgo-front").checked = false;
  byId(h, "doc-pgo-header").checked = false;
  byId(h, "doc-pgo-footer").checked = true;
  click(h, "doc-pgo-ok");
  click(h, "btn-doc-pb-ok");
  await flushAsyncTurns(6);
  const saved = payload(h).pageBorder;
  assert.equal(saved.fromText, true);
  assert.equal(saved.display, "firstPage");
  assert.equal(saved.alwaysInFront, false);
  assert.equal(saved.alignBordersAndEdges, true);
  assert.equal(saved.surroundHeader, false);
  assert.equal(saved.surroundFooter, undefined);
  // Reopen restores all options and apply-to selection.
  await run(h, "layout-page-border");
  assert.equal(byId(h, "doc-pg-apply-to").value, "firstPage");
  click(h, "doc-pg-options-toggle");
  await flushAsyncTurns(6);
  assert.equal(byId(h, "doc-pgo-align").checked, true);
  assert.equal(byId(h, "doc-pgo-front").checked, false);
  assert.equal(byId(h, "doc-pgo-header").checked, false);
  assert.equal(byId(h, "doc-pgo-footer").checked, true);
});

test("PD-1102: display scope (firstPage / notFirstPage) and z-order render onto page sheets accurately", async () => {
  const h = await createRunHarness([p("첫 쪽"), p("둘째 쪽")]);
  const overlays = h.host.__CONSORSOFFICE_DOC_PAGE_OVERLAYS__;
  const look = h.host.__CONSORSOFFICE_DOC_PAGE_LOOK__;
  const side = { style: "single", eighths: 8, space: 12 };
  const geo = { padTop: 96, padRight: 96, padBottom: 96, padLeft: 96 };

  // First page only + back z-order + align edges.
  h.editor.dataset.eoWordMeta = JSON.stringify({
    pageBorder: {
      top: side, right: side, bottom: side, left: side,
      fromText: true, effect: "none", display: "firstPage", alwaysInFront: false, alignBordersAndEdges: true,
    },
  });
  const layer1 = h.document.createElement("div");
  const s1a = h.document.createElement("div");
  const s1b = h.document.createElement("div");
  layer1.appendChild(s1a);
  layer1.appendChild(s1b);
  overlays.renderSheetOverlays(h.editor, layer1, { geo });
  const box1 = s1a.querySelector(".eo-page-border");
  assert.ok(box1, "firstPage renders border on page 1");
  assert.equal(box1.dataset.eoZOrder, "back");
  assert.equal(box1.dataset.eoAlignEdges, "1");
  assert.equal(s1b.querySelector(".eo-page-border"), null, "firstPage omits border on page 2");

  // Not first page + front z-order.
  h.editor.dataset.eoWordMeta = JSON.stringify({
    pageBorder: {
      top: side, right: side, bottom: side, left: side,
      fromText: false, effect: "none", display: "notFirstPage", alwaysInFront: true,
    },
  });
  const layer2 = h.document.createElement("div");
  const s2a = h.document.createElement("div");
  const s2b = h.document.createElement("div");
  layer2.appendChild(s2a);
  layer2.appendChild(s2b);
  overlays.renderSheetOverlays(h.editor, layer2, { geo });
  assert.equal(s2a.querySelector(".eo-page-border"), null, "notFirstPage omits border on page 1");
  const box2 = s2b.querySelector(".eo-page-border");
  assert.ok(box2, "notFirstPage renders border on page 2");
  assert.equal(box2.dataset.eoZOrder, "front");

  // Malicious wire values are sanitized to safe defaults.
  const cleaned = h.host.__CONSORSOFFICE_SAVE_DOC_META__.readWordMeta(
    JSON.stringify({
      pageBorder: { top: side, display: "invalidScope", alwaysInFront: "no", alignBordersAndEdges: "yes" },
    }),
  ).pageBorder;
  assert.equal(cleaned.display, "allPages");
  assert.equal(cleaned.alwaysInFront, true);
  assert.equal(cleaned.alignBordersAndEdges, false);
  assert.ok(look.BORDER_CLASS);
});
