import test from "node:test";
import assert from "node:assert/strict";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { createMemoryStorage, studioItem } from "./test-support/modules.mjs";
import { createSelection, rangeOf } from "./test-support/doc-run-harness.mjs";

const openDoc = async (storage, win) => {
  const selection = createSelection();
  const h = await createWorkspaceHarness({ selection, search: `?module=DOC&win=${win}`, localStorage: storage });
  await flushAsyncTurns(10);
  const editor = h.document.getElementById("doc-editor");
  editor.replaceChildren();
  const paragraph = h.document.createElement("p");
  paragraph.textContent = "계약 일정 검토";
  editor.appendChild(paragraph);
  return { h, selection, editor, paragraph };
};

const seedReview = async ({ h, selection, editor, paragraph }) => {
  const api = h.host.__CONSORSOFFICE_DOC_NOTES_API__;
  selection.addRange(rangeOf(paragraph.firstChild, 0, paragraph.firstChild, 2));
  api.addComment("첫 검토자 메모", "김철수", "2026-12-22T09:00:00Z");
  selection.addRange(rangeOf(paragraph.firstChild, 3, paragraph.firstChild, 5));
  api.addComment("둘째 검토자 메모", "이영희", "2026-12-22T09:10:00Z");
  selection.addRange(rangeOf(paragraph.firstChild, 7, paragraph.firstChild, 7));
  api.recordInsertion("(확정)", "김철수", "2026-12-22T09:20:00Z");
  await flushAsyncTurns(4);
  return editor;
};

test("review display preferences save to localStorage and restore in a new window", async () => {
  const storage = createMemoryStorage();
  const first = await openDoc(storage, "w-doc-review-prefs-a");
  await seedReview(first);

  const filter = first.h.document.getElementById("doc-reviewer-filter");
  filter.value = "김철수";
  filter.dispatchEvent({ type: "change", target: filter, bubbles: true });
  await flushAsyncTurns(4);
  first.h.userClick(studioItem(first.h.document, "doc-balloon-comments"));
  first.h.userClick(studioItem(first.h.document, "doc-markup-none"));
  first.h.userClick(studioItem(first.h.document, "doc-review-pane-horizontal"));
  await flushAsyncTurns(4);

  const saved = JSON.parse(storage.getItem("consorsoffice.doc-review"));
  assert.deepEqual(saved, {
    balloonMode: "comments",
    reviewerFilter: "김철수",
    markupMode: "none",
    paneOrient: "horizontal",
  });

  const second = await openDoc(storage, "w-doc-review-prefs-b");
  const { document, host } = second.h;
  const api = host.__CONSORSOFFICE_DOC_NOTES_API__;
  const pane = document.getElementById("doc-review-pane");
  assert.equal(api.balloonMode(), "comments");
  assert.equal(api.reviewerFilter(), "김철수");
  assert.equal(second.editor.dataset.eoMarkupMode, "none");
  assert.equal(pane.dataset.eoReviewOrient, "horizontal");
  assert.equal(studioItem(document, "doc-balloon-comments").getAttribute("aria-checked"), "true");
  assert.equal(studioItem(document, "doc-markup-none").getAttribute("aria-checked"), "true");
  assert.equal(pane.hidden, true, "a restored preference does not open an empty pane by itself");

  second.h.userClick(studioItem(document, "doc-review-pane-toggle"));
  await flushAsyncTurns(4);
  assert.equal(pane.hidden, false);
  assert.equal(pane.dataset.eoReviewOrient, "horizontal", "opening the pane keeps the restored orientation");

  await seedReview(second);
  await flushAsyncTurns(4);
  const restoredFilter = document.getElementById("doc-reviewer-filter");
  assert.equal(restoredFilter.value, "김철수");
  assert.equal(pane.hidden, false);
  assert.equal(pane.querySelectorAll("[data-review-comment-id]").length, 1);
  assert.ok(pane.querySelector("[data-review-comment-id]").textContent.includes("첫 검토자 메모"));
  assert.equal(pane.querySelectorAll("[data-review-rev-id]").length, 0, "comments balloon mode hides revision cards");
  assert.match(document.getElementById("doc-review-summary").textContent, /삽입 1 · 삭제 0 · 메모 1/);
  const hiddenComments = [...second.editor.querySelectorAll("span.eo-comment-range[data-eo-comment-id]")]
    .filter((el) => el.classList.contains("eo-review-author-hidden"));
  assert.equal(hiddenComments.length, 1, "the other reviewer's inline highlight stays hidden after restore");
  assert.equal(hiddenComments[0].dataset.eoCommentId, "2");
});

test("missing reviewer resets the saved filter once other authors exist", async () => {
  const storage = createMemoryStorage({
    "consorsoffice.doc-review": JSON.stringify({ balloonMode: "inline", reviewerFilter: "없는사람", markupMode: "all", paneOrient: "vertical" }),
  });
  const { h, selection, editor, paragraph } = await openDoc(storage, "w-doc-review-prefs-c");
  const api = h.host.__CONSORSOFFICE_DOC_NOTES_API__;
  assert.equal(api.reviewerFilter(), "없는사람", "a saved reviewer survives an empty document");

  selection.addRange(rangeOf(paragraph.firstChild, 0, paragraph.firstChild, 2));
  api.addComment("다른 사람 메모", "김철수", "2026-12-22T09:00:00Z");
  await flushAsyncTurns(4);

  assert.equal(api.reviewerFilter(), "");
  assert.equal(h.document.getElementById("doc-reviewer-filter").value, "");
  assert.equal(JSON.parse(storage.getItem("consorsoffice.doc-review")).reviewerFilter, "");
  assert.equal(api.balloonMode(), "inline");
});

test("invalid stored review preferences fall back to defaults without throwing", async () => {
  const broken = createMemoryStorage({ "consorsoffice.doc-review": "{not json" });
  const first = await openDoc(broken, "w-doc-review-prefs-d");
  assert.equal(first.h.host.__CONSORSOFFICE_DOC_NOTES_API__.balloonMode(), "all");
  assert.equal(first.h.host.__CONSORSOFFICE_DOC_NOTES_API__.reviewerFilter(), "");
  assert.equal(first.editor.dataset.eoMarkupMode, undefined);

  const invalid = createMemoryStorage({
    "consorsoffice.doc-review": JSON.stringify({ balloonMode: "bogus", reviewerFilter: 42, markupMode: "evil", paneOrient: "diagonal" }),
  });
  const second = await openDoc(invalid, "w-doc-review-prefs-e");
  assert.equal(second.h.host.__CONSORSOFFICE_DOC_NOTES_API__.balloonMode(), "all");
  assert.equal(second.h.host.__CONSORSOFFICE_DOC_NOTES_API__.reviewerFilter(), "");
  assert.equal(second.editor.dataset.eoMarkupMode, undefined);
  assert.notEqual(second.h.document.getElementById("doc-review-pane").dataset.eoReviewOrient, "diagonal");
});
