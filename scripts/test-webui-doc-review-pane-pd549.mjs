import test from "node:test";
import assert from "node:assert/strict";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";
import { createSelection, rangeOf, p } from "./test-support/doc-run-harness.mjs";

const openDoc = async (win) => {
  const selection = createSelection();
  const h = await createWorkspaceHarness({ selection, search: `?module=DOC&win=${win}` });
  await flushAsyncTurns(10);
  const editor = h.document.getElementById("doc-editor");
  editor.replaceChildren();
  const paragraph = h.document.createElement("p");
  paragraph.textContent = "계약 일정 검토";
  editor.appendChild(paragraph);
  return { h, selection, editor, paragraph };
};

test("review pane filters cards and inline markup by reviewer and switches balloon display modes", async () => {
  const { h, selection, editor, paragraph } = await openDoc("w-doc-review-pd549");
  const { document, host } = h;
  const api = host.__CONSORSOFFICE_DOC_NOTES_API__;
  const pane = document.getElementById("doc-review-pane");

  selection.addRange(rangeOf(paragraph.firstChild, 0, paragraph.firstChild, 2));
  api.addComment("첫 검토자 메모", "김철수", "2026-12-22T09:00:00Z");
  selection.addRange(rangeOf(paragraph.firstChild, 3, paragraph.firstChild, 5));
  api.addComment("둘째 검토자 메모", "이영희", "2026-12-22T09:10:00Z");
  selection.addRange(rangeOf(paragraph.firstChild, 7, paragraph.firstChild, 7));
  api.recordInsertion("(확정)", "김철수", "2026-12-22T09:20:00Z");
  await flushAsyncTurns(4);

  const filter = document.getElementById("doc-reviewer-filter");
  assert.ok(filter, "pane has reviewer filter");
  assert.deepEqual([...filter.children].map((o) => o.textContent), ["모든 검토자", "김철수", "이영희"]);
  assert.equal(filter.value, "");
  assert.equal(pane.querySelectorAll("[data-review-comment-id]").length, 2);
  assert.equal(pane.querySelectorAll("[data-review-rev-id]").length, 1);

  filter.value = "김철수";
  filter.dispatchEvent({ type: "change", target: filter, bubbles: true });
  await flushAsyncTurns(4);
  assert.equal(api.reviewerFilter(), "김철수");
  assert.equal(pane.querySelectorAll("[data-review-comment-id]").length, 1);
  assert.ok(pane.querySelector("[data-review-comment-id]").textContent.includes("첫 검토자 메모"));
  assert.equal(pane.querySelectorAll("[data-review-rev-id]").length, 1, "김철수 revision stays in all mode");
  assert.match(document.getElementById("doc-review-summary").textContent, /삽입 1 · 삭제 0 · 메모 1/);
  const isHidden = (el) => el.classList.contains("eo-review-author-hidden");
  const hiddenComments = [...editor.querySelectorAll("span.eo-comment-range[data-eo-comment-id]")].filter(isHidden);
  assert.equal(hiddenComments.length, 1, "only the other reviewer's comment highlight is hidden");
  assert.equal(hiddenComments[0].dataset.eoCommentId, "2");

  filter.value = "";
  filter.dispatchEvent({ type: "change", target: filter, bubbles: true });
  await flushAsyncTurns(4);
  assert.equal(editor.querySelectorAll(".eo-review-author-hidden").length, 0);

  h.userClick(studioItem(document, "doc-balloon-comments"));
  await flushAsyncTurns(4);
  assert.equal(api.balloonMode(), "comments");
  assert.equal(pane.dataset.eoBalloonMode, "comments");
  assert.equal(studioItem(document, "doc-balloon-comments").getAttribute("aria-checked"), "true");
  assert.equal(pane.querySelectorAll("[data-review-comment-id]").length, 2, "comments stay in balloons");
  assert.equal(pane.querySelectorAll("[data-review-rev-id]").length, 0, "revisions move inline only");

  h.userClick(studioItem(document, "doc-balloon-inline"));
  await flushAsyncTurns(4);
  assert.equal(api.balloonMode(), "inline");
  assert.equal(studioItem(document, "doc-balloon-inline").getAttribute("aria-checked"), "true");
  assert.equal(pane.querySelectorAll("[data-review-rev-id]").length, 0);

  h.userClick(studioItem(document, "doc-balloon-all"));
  await flushAsyncTurns(4);
  assert.equal(api.balloonMode(), "all");
  assert.equal(studioItem(document, "doc-balloon-all").getAttribute("aria-checked"), "true");
  assert.equal(pane.querySelectorAll("[data-review-rev-id]").length, 1);

  const balloonLabels = [...document.querySelectorAll('.md-item[data-studio-menu-cmd^="doc-balloon-"] .md-label')].map((el) => el.textContent);
  assert.deepEqual(balloonLabels, ["풍선에 변경 내용 표시", "풍선에 메모만 표시", "인라인에 모든 변경 내용 표시"]);
});
