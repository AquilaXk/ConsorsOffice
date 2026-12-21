import assert from "node:assert/strict";

export const docReviewPd549Steps = [
  ["DOC review pane reviewer filter, balloon modes, and highlight display option work in WebKit (PD-549)", async (page) => {
    await page.evaluate(() => {
      const paragraph = document.querySelector("#doc-editor p");
      paragraph.textContent = "계약 일정 검토";
      paragraph.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await page.evaluate(() => {
      const paragraph = document.querySelector("#doc-editor p");
      const pointAt = (pos) => {
        const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
        let left = pos;
        let last = null;
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          last = node;
          if (left <= node.data.length) return { node, offset: left };
          left -= node.data.length;
        }
        return last ? { node: last, offset: last.data.length } : null;
      };
      const api = window.__CONSORSOFFICE_DOC_NOTES_API__;
      const selection = getSelection();
      const select = (from, to = from) => {
        const start = pointAt(from), end = pointAt(to);
        const range = document.createRange();
        range.setStart(start.node, start.offset);
        range.setEnd(end.node, end.offset);
        selection.removeAllRanges();
        selection.addRange(range);
      };
      select(0, 2);
      api.addComment("첫 검토자 메모", "김철수", "2026-12-22T09:00:00Z");
      select(3, 5);
      api.addComment("둘째 검토자 메모", "이영희", "2026-12-22T09:10:00Z");
      select(5);
      api.recordInsertion("(확정)", "김철수", "2026-12-22T09:20:00Z");
    });
    await page.waitForSelector("#doc-review-pane:not([hidden])");
    await page.waitForSelector("#doc-reviewer-filter");
    const options = await page.$$eval("#doc-reviewer-filter option", (els) => els.map((el) => el.textContent));
    assert.deepEqual(options, ["모든 검토자", "김철수", "이영희"]);
    assert.equal(await page.$$eval("#doc-review-pane [data-review-comment-id]", (els) => els.length), 2);
    assert.equal(await page.$$eval("#doc-review-pane [data-review-rev-id]", (els) => els.length), 1);
    await page.evaluate(() => {
      const select = document.getElementById("doc-reviewer-filter");
      select.value = "김철수";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await page.waitForFunction(() => document.querySelectorAll("#doc-review-pane [data-review-comment-id]").length === 1);
    assert.equal(await page.$$eval("#doc-editor .eo-review-author-hidden", (els) => els.length), 1);
    assert.match(await page.textContent("#doc-review-summary"), /삽입 1 · 삭제 0 · 메모 1/);
    await page.evaluate(() => document.querySelector('.md-item[data-studio-menu-cmd="doc-balloon-comments"]').click());
    await page.waitForFunction(() => document.getElementById("doc-review-pane").dataset.eoBalloonMode === "comments");
    assert.equal(await page.$$eval("#doc-review-pane [data-review-rev-id]", (els) => els.length), 0);
    assert.equal(await page.$$eval("#doc-review-pane [data-review-comment-id]", (els) => els.length), 1);
    await page.evaluate(() => document.querySelector('.md-item[data-studio-menu-cmd="doc-balloon-all"]').click());
    await page.waitForFunction(() => document.querySelectorAll("#doc-review-pane [data-review-rev-id]").length === 1);
    await page.evaluate(() => document.querySelector('.md-item[data-studio-menu-cmd="doc-options"]').click());
    await page.waitForSelector("#doc-options-dialog[open]");
    await page.click('#doc-options-dialog [data-opt-tab="display"]');
    assert.equal(await page.isChecked("#doc-opt-show-highlight"), true);
    await page.uncheck("#doc-opt-show-highlight");
    await page.click("#btn-doc-opt-ok");
    await page.waitForSelector("#doc-options-dialog[open]", { state: "hidden" });
    assert.equal(await page.evaluate(() => document.documentElement.dataset.eoShowHighlight), "false");
  }],
];
