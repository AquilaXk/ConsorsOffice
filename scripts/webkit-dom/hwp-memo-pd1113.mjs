import assert from "node:assert/strict";
import path from "node:path";
import { REPO, sleep } from "./support.mjs";
import { editorCall } from "./hwp.mjs";

// HWP memo window, memo shape dialog, and show/hide (PD-1113) in the real WebKit bundle: the menu entries,
// the modal kit forms, the margin cards, highlights, guides and their runtime geometry.
const SAMPLE = path.join(REPO, "fixtures/real-corpus/hwp/hwp-011.hwp");
const READY_MS = 40000;

async function openSample(page) {
  await page.waitForFunction(() => document.querySelector(".hwp-host-status")?.hidden === true, undefined, { timeout: READY_MS });
  await page.evaluate(() => { window.open = undefined; });
  await page.setInputFiles("#file-open-input", SAMPLE);
  await page.waitForFunction(() => /열기 완료/.test(document.getElementById("status-command-feedback")?.textContent || ""), undefined, { timeout: READY_MS });
  const studio = page.frameLocator("#hwp-frame");
  await studio.locator("canvas.document-page-canvas").first().waitFor({ timeout: READY_MS });
  return studio;
}

async function selectBodyText(page, studio) {
  const target = await editorCall(page, "readParagraphRange", { startIndex: 0, count: 200 });
  const hit = target.paragraphs.find((p) => !p.hasControls && [...p.text].length > 8);
  assert.ok(hit, "the sample has a body paragraph to anchor a memo");
  const length = [...hit.text].length;
  await editorCall(page, "focusTarget", {
    target: { kind: "body_paragraph", section: 0, paragraph: hit.index, charOffset: 0, length },
  });
  await sleep(250);
  return { index: hit.index, text: hit.text };
}

async function waitForDialogFocus(locator, timeoutMs = 5000) {
  // HwpMemoDialog defers initial focus by 30 ms; wait for it so filling the next field cannot be interrupted.
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await locator.evaluate((el) => el.ownerDocument.activeElement === el)) return;
    await sleep(20);
  }
}

async function insertMemo(page, studio, { author, text }) {
  assert.deepEqual(await editorCall(page, "automation.execute", { id: "insert:comment", allowDialog: true }).catch(() => null), { ok: true });
  const dialog = studio.locator(".hwp-memo-dialog");
  await dialog.waitFor({ state: "visible" });
  await waitForDialogFocus(dialog.locator("#hwp-memo-author"));
  await dialog.locator("#hwp-memo-author").fill(author);
  await dialog.locator("#hwp-memo-text").fill(text);
  await dialog.locator(".dialog-btn-primary").click();
  await dialog.waitFor({ state: "detached" });
  await sleep(250);
  // Collapse the paragraph selection so the highlight is measured over unselected paper.
  await page.keyboard.press("ArrowRight");
  await sleep(150);
}

const rect = (box) => ({ left: box.left, top: box.top, right: box.x + box.width, bottom: box.y + box.height, width: box.width, height: box.height });

export const hwpMemoPd1113Steps = [
  ["입력·보기·검토 ▸ 메모: menu entries, memo dialog, margin card, highlight, guide, list edit and memo shape dialog work on the native session (PD-1113)", async (page) => {
    const studio = await openSample(page);
    const input = studio.locator('#menu-bar .menu-item[data-menu="insert"]');
    const inputMemo = input.locator(".md-sub").filter({ has: studio.locator(".md-label", { hasText: /^메모$/ }) });
    assert.equal(await inputMemo.count(), 1, "입력 ▸ 메모 submenu");
    assert.deepEqual(await inputMemo.locator(".md-item .md-label").allTextContents(), ["새 메모", "메모 모양"]);
    assert.equal(await inputMemo.locator('.md-item.disabled[data-cmd="insert:comment"]').count(), 0, "새 메모 is enabled");
    const view = studio.locator('#menu-bar .menu-item[data-menu="view"]');
    const viewMemo = view.locator(".md-sub").filter({ has: studio.locator(".md-label", { hasText: /^메모$/ }) });
    assert.equal(await viewMemo.count(), 1, "보기 ▸ 메모 submenu");
    assert.deepEqual(await viewMemo.locator(".md-item .md-label").allTextContents(), ["메모 보이기/숨기기", "메모 안내선 표시", "메모 내용 보기"]);
    const review = studio.locator('#menu-bar .menu-item[data-menu="review"]');
    const reviewMemo = review.locator(".md-sub").filter({ has: studio.locator(".md-label", { hasText: /^메모$/ }) });
    assert.equal(await reviewMemo.count(), 1, "검토 ▸ 메모 submenu");
    assert.deepEqual(await reviewMemo.locator(".md-item .md-label").allTextContents(), ["새 메모"]);

    await selectBodyText(page, studio);
    await editorCall(page, "automation.execute", { id: "insert:comment", allowDialog: true }).catch(() => null);
    const dialog = studio.locator(".hwp-memo-dialog");
    await dialog.waitFor({ state: "visible" });
    assert.equal(await dialog.locator(".dialog-title").evaluate((node) => (node.firstChild?.textContent ?? "").trim()), "메모");
    assert.equal(await dialog.locator(".dialog-close").getAttribute("aria-label"), "닫기");
    assert.deepEqual(await dialog.locator(".dialog-footer .dialog-btn").allTextContents(), ["취소", "확인"], "footer order is 취소 → 확인");
    assert.deepEqual(await dialog.locator(".hwp-memo-label").allTextContents(), ["작성자", "메모 내용"]);
    assert.deepEqual(await dialog.locator(".hwp-memo-action").allTextContents(), ["메모 위치로 이동", "메모 지우기"]);
    const fieldGaps = await dialog.locator(".hwp-memo-field").evaluateAll((fields) => fields.map((field) => {
      const label = field.querySelector(".hwp-memo-label").getBoundingClientRect();
      const control = field.querySelector("input, textarea").getBoundingClientRect();
      return { gap: control.top - label.bottom, left: control.left - label.left };
    }));
    assert.ok(fieldGaps.every((gap) => Math.abs(gap.gap - 10) < 0.5 && Math.abs(gap.left) < 0.5), `form label gap 10px above, left aligned: ${JSON.stringify(fieldGaps)}`);
    await dialog.locator("#hwp-memo-author").fill("김검토");
    await dialog.locator("#hwp-memo-text").fill("첫째 줄 메모\n둘째 줄 메모입니다.");
    await dialog.locator(".dialog-btn-primary").click();
    await dialog.waitFor({ state: "detached" });
    await sleep(250);
    await page.keyboard.press("ArrowRight");
    await sleep(200);

    const panel = studio.locator("#memo-margin");
    assert.equal(await panel.evaluate((node) => node.hidden), false, "the memo margin window opens with a memo");
    const cards = studio.locator(".memo-card");
    assert.equal(await cards.count(), 1);
    const cardText = await cards.first().textContent();
    assert.match(cardText, /김검토/);
    assert.match(cardText, /첫째 줄 메모/);
    assert.deepEqual(await cards.first().locator(".memo-card-actions button").allTextContents(), ["편집", "메모 지우기"]);
    const panelBox = await panel.boundingBox();
    const cardBox = await cards.first().boundingBox();
    const cardMetrics = await cards.first().evaluate((node) => ({ sw: node.scrollWidth, cw: node.clientWidth, sh: node.scrollHeight, ch: node.clientHeight }));
    assert.ok(panelBox && cardBox, "card and panel have boxes");
    assert.ok(cardBox.x >= panelBox.x && cardBox.x + cardBox.width <= panelBox.x + panelBox.width + 0.5, "card stays inside the margin panel");
    assert.ok(cardBox.y >= panelBox.y && cardBox.y + cardBox.height <= panelBox.y + panelBox.height + 0.5, "card stays inside the margin panel vertically");
    assert.ok(cardMetrics.sw <= cardMetrics.cw + 1 && cardMetrics.sh <= cardMetrics.ch + 1, `card text is not clipped: ${JSON.stringify(cardMetrics)}`);
    const highlights = studio.locator("#memo-highlight-layer span");
    assert.equal(await highlights.count(), 1, "one highlight over the memo anchor");
    const highlightBox = await highlights.first().boundingBox();
    const canvasBox = await studio.locator('canvas.document-page-canvas[data-rhwp-page="0"]').boundingBox();
    assert.ok(highlightBox && canvasBox, "highlight and page have boxes");
    assert.ok(highlightBox.x >= canvasBox.x && highlightBox.x + highlightBox.width <= canvasBox.x + canvasBox.width + 1, "highlight stays inside the page");
    assert.ok(highlightBox.y >= canvasBox.y && highlightBox.y + highlightBox.height <= canvasBox.y + canvasBox.height + 1, "highlight stays inside the page vertically");
    assert.ok(highlightBox.width > 20 && highlightBox.height > 8, "highlight covers the anchored text");
    assert.equal(await studio.locator(".memo-margin-guides polyline").count(), 1, "one leader guide");
    const guide = await studio.locator(".memo-margin-guides polyline").first().evaluate((node) => {
      const style = getComputedStyle(node);
      return { points: node.getAttribute("points"), stroke: style.stroke, dashed: style.strokeDasharray };
    });
    assert.match(guide.points, /^[\d.]+,[\d.]+ [\d.]+,[\d.]+$/);
    assert.notEqual(guide.stroke, "none");

    // Guide toggle off/on and menu check state.
    await editorCall(page, "automation.execute", { id: "view:memo-guides" });
    await sleep(200);
    assert.equal(await studio.locator(".memo-margin-guides polyline").count(), 0, "guides hide");
    assert.equal(await viewMemo.locator('[data-cmd="view:memo-guides"]').getAttribute("aria-checked"), "false");
    await editorCall(page, "automation.execute", { id: "view:memo-guides" });
    await sleep(200);
    assert.equal(await studio.locator(".memo-margin-guides polyline").count(), 1, "guides come back");
    assert.equal(await viewMemo.locator('[data-cmd="view:memo-guides"]').getAttribute("aria-checked"), "true");

    // Visibility toggle off/on, menu check state and persisted view setting.
    await editorCall(page, "automation.execute", { id: "view:memo-visibility" });
    await sleep(200);
    assert.equal(await panel.evaluate((node) => node.hidden), true, "hiding memos hides the margin window");
    assert.equal(await highlights.count(), 0, "hiding memos clears highlights");
    assert.equal(await viewMemo.locator('[data-cmd="view:memo-visibility"]').getAttribute("aria-checked"), "false");
    assert.equal(await studio.locator("html").evaluate(() => JSON.parse(localStorage.getItem("rhwp-settings") || "{}")?.view?.memoVisible), false);
    await editorCall(page, "automation.execute", { id: "view:memo-visibility" });
    await sleep(200);
    assert.equal(await panel.evaluate((node) => node.hidden), false, "showing memos restores the margin window");
    assert.equal(await highlights.count(), 1, "highlights come back");
    assert.equal(await viewMemo.locator('[data-cmd="view:memo-visibility"]').getAttribute("aria-checked"), "true");
    assert.equal(await studio.locator("html").evaluate(() => JSON.parse(localStorage.getItem("rhwp-settings") || "{}")?.view?.memoVisible), true);

    // 메모 내용 보기: the existing memo is selected and editable; the location button moves the editor.
    await editorCall(page, "automation.execute", { id: "view:memo-list", allowDialog: true }).catch(() => null);
    await dialog.waitFor({ state: "visible" });
    assert.equal(await dialog.locator('.hwp-memo-option[aria-selected="true"]').getAttribute("data-memo-choice"), "1", "the first memo is selected in the list dialog");
    assert.equal(await dialog.locator("#hwp-memo-text").inputValue(), "첫째 줄 메모\n둘째 줄 메모입니다.");
    await dialog.locator("#hwp-memo-text").fill("고친 메모\n둘째 줄");
    await dialog.locator(".dialog-btn-primary").click();
    await dialog.waitFor({ state: "detached" });
    await sleep(200);
    assert.match(await cards.first().textContent(), /고친 메모/);
    await editorCall(page, "automation.execute", { id: "view:memo-list", allowDialog: true }).catch(() => null);
    await dialog.waitFor({ state: "visible" });
    assert.equal(await dialog.locator("#hwp-memo-text").inputValue(), "고친 메모\n둘째 줄");
    await dialog.locator(".hwp-memo-action").first().click();
    await dialog.waitFor({ state: "detached" });
    assert.equal(await studio.locator(".hwp-memo-dialog").count(), 0, "메모 위치로 이동 closes the dialog");

    // 메모 모양: measured modal kit layout and saved shape values.
    await editorCall(page, "automation.execute", { id: "insert:memo-shape", allowDialog: true }).catch(() => null);
    const shape = studio.locator(".hwp-memo-shape-dialog");
    await shape.waitFor({ state: "visible" });
    assert.equal(await shape.locator(".dialog-title").evaluate((node) => (node.firstChild?.textContent ?? "").trim()), "메모 모양");
    assert.deepEqual(await shape.locator(".dialog-footer .dialog-btn").allTextContents(), ["취소", "확인"]);
    assert.deepEqual(await shape.locator(".hwp-memo-shape-row > .dialog-label").allTextContents(), ["너비", "선 종류", "선 굵기", "선 색", "채우기 색", "활성 색"]);
    const rows = await shape.locator(".hwp-memo-shape-row").evaluateAll((items) => items.map((row) => {
      const label = row.querySelector(".dialog-label").getBoundingClientRect();
      const control = row.querySelector(".hwp-unit-field, .dialog-select, .hwp-memo-color-input").getBoundingClientRect();
      return {
        label: row.querySelector(".dialog-label").textContent,
        gap: control.left - label.right,
        centerDelta: Math.abs((label.top + label.height / 2) - (control.top + control.height / 2)),
        width: control.width,
        labelAlign: getComputedStyle(row.querySelector(".dialog-label")).textAlign,
      };
    }));
    assert.deepEqual(rows.map((row) => row.label), ["너비", "선 종류", "선 굵기", "선 색", "채우기 색", "활성 색"]);
    assert.ok(rows.every((row) => Math.abs(row.gap - 8) < 0.5), `side label gap is 8px: ${JSON.stringify(rows)}`);
    assert.ok(rows.every((row) => row.centerDelta < 1), `labels share the control vertical centre: ${JSON.stringify(rows)}`);
    assert.ok(rows.every((row) => row.labelAlign === "right"));
    assert.deepEqual(rows.map((row) => Math.round(row.width)), [88, 136, 88, 58, 58, 58]);
    assert.deepEqual(await shape.locator(".hwp-unit-field .hwp-unit-box .dialog-unit").allTextContents(), ["mm", "mm"]);
    assert.equal(await shape.locator(".hwp-unit-field .hwp-unit-box input").count(), 2);
    assert.equal(await shape.locator(".hwp-stepper .hwp-step").count(), 4, "two unit fields with two stepper chevrons");
    assert.equal(await shape.locator("select.dialog-select option").count(), 5);
    const selectText = await shape.locator("select.dialog-select").evaluate((select) => ({ sw: select.scrollWidth, cw: select.clientWidth, value: select.selectedOptions[0]?.textContent }));
    assert.equal(selectText.value, "실선");
    assert.ok(selectText.sw <= selectText.cw + 1, "combo value is not truncated");
    await shape.locator("#memo-shape-width").fill("20");
    await shape.locator("#memo-shape-line-type").selectOption("DASH");
    await shape.locator("#memo-shape-line-width").fill("0.25");
    for (const [id, value] of [["#memo-shape-line-color", "#112233"], ["#memo-shape-fill-color", "#FFEEAA"], ["#memo-shape-active-color", "#FFDD00"]]) {
      await shape.locator(id).evaluate((input, next) => {
        input.value = next;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
      }, value);
    }
    await shape.locator(".dialog-btn-primary").click();
    await shape.waitFor({ state: "detached" });
    await sleep(200);
    const applied = await studio.locator("html").evaluate(() => {
      const panel = document.getElementById("memo-margin");
      const card = document.querySelector(".memo-card");
      const guide = document.querySelector(".memo-margin-guides polyline");
      return {
        fill: getComputedStyle(panel).getPropertyValue("--memo-fill").trim(),
        active: getComputedStyle(panel).getPropertyValue("--memo-active").trim(),
        line: getComputedStyle(panel).getPropertyValue("--memo-line").trim(),
        card: getComputedStyle(card).backgroundColor,
        stroke: guide ? getComputedStyle(guide).stroke : "",
      };
    });
    assert.equal(applied.fill, "#FFEEAA");
    assert.equal(applied.active, "#FFDD00");
    assert.equal(applied.line, "#112233");
    assert.equal(applied.card, "rgb(255, 221, 0)");
    assert.equal(applied.stroke, "rgb(17, 34, 51)");
    await editorCall(page, "automation.execute", { id: "insert:memo-shape", allowDialog: true }).catch(() => null);
    await shape.waitFor({ state: "visible" });
    assert.equal(await shape.locator("#memo-shape-width").inputValue(), "20");
    assert.equal(await shape.locator("#memo-shape-line-type").inputValue(), "DASH");
    assert.equal(await shape.locator("#memo-shape-line-width").inputValue(), "0.25");
    assert.equal((await shape.locator("#memo-shape-line-color").inputValue()).toLowerCase(), "#112233");
    assert.equal((await shape.locator("#memo-shape-fill-color").inputValue()).toLowerCase(), "#ffeeaa");
    assert.equal((await shape.locator("#memo-shape-active-color").inputValue()).toLowerCase(), "#ffdd00");
    await shape.locator(".dialog-close").click();
    await shape.waitFor({ state: "detached" });
  }],

  ["memo card edit and delete, panel close, and text preservation stay consistent with the engine (PD-1113)", async (page) => {
    const studio = await openSample(page);
    const target = await selectBodyText(page, studio);
    await insertMemo(page, studio, { author: "박검토", text: "카드에서 고칠 메모" });
    const cards = studio.locator(".memo-card");
    await cards.first().waitFor();
    // Card edit button opens the memo dialog on the existing memo.
    await cards.first().locator("button", { hasText: "편집" }).click();
    const dialog = studio.locator(".hwp-memo-dialog");
    await dialog.waitFor({ state: "visible" });
    await waitForDialogFocus(dialog.locator("#hwp-memo-text"));
    assert.equal(await dialog.locator('.hwp-memo-option[aria-selected="true"]').getAttribute("data-memo-choice"), "1");
    assert.equal(await dialog.locator("#hwp-memo-author").inputValue(), "박검토");
    assert.equal(await dialog.locator("#hwp-memo-author").isDisabled(), true, "an existing memo keeps its author");
    assert.equal(await dialog.locator("#hwp-memo-text").inputValue(), "카드에서 고칠 메모");
    await dialog.locator("#hwp-memo-text").fill("카드에서 고친 메모");
    await dialog.locator(".dialog-btn-primary").click();
    await dialog.waitFor({ state: "detached" });
    await sleep(200);
    assert.match(await cards.first().textContent(), /카드에서 고친 메모/);
    const afterEdit = await editorCall(page, "readParagraphRange", { startIndex: target.index, count: 1 });
    assert.equal(afterEdit.paragraphs[0].text, target.text, "the anchored paragraph text is unchanged");
    // Save to HWPX through the bridge and open the bytes again: the edited memo survives in the real bundle.
    const roundtrip = await page.evaluate(async () => {
      const bytes = new Uint8Array(await window.__eoCall("exportHwpx", {}));
      const opened = await window.__eoCall("loadFile", {
        data: bytes, fileName: "memo-pd1113.hwpx", skipUnsavedGuard: true, suppressDialogs: true,
      });
      return { length: bytes.length, pageCount: opened.pageCount };
    });
    assert.ok(roundtrip.length > 1000 && roundtrip.pageCount > 0, `exported HWPX bytes: ${JSON.stringify(roundtrip)}`);
    await sleep(500);
    assert.equal(await studio.locator(".memo-card").count(), 1, "the reopened HWPX shows the memo card");
    assert.match(await studio.locator(".memo-card").first().textContent(), /카드에서 고친 메모/);
    assert.equal(await studio.locator("#memo-highlight-layer span").count(), 1, "the reopened HWPX restores the anchor highlight");
    // Card delete removes the memo and its highlight/guide while the body stays intact.
    await cards.first().locator("button", { hasText: "메모 지우기" }).click();
    await sleep(250);
    assert.equal(await studio.locator(".memo-card").count(), 0);
    assert.equal(await studio.locator("#memo-margin").evaluate((node) => node.hidden), true);
    assert.equal(await studio.locator("#memo-highlight-layer span").count(), 0);
    assert.equal(await studio.locator(".memo-margin-guides polyline").count(), 0);
    const afterDelete = await editorCall(page, "readParagraphRange", { startIndex: target.index, count: 1 });
    assert.equal(afterDelete.paragraphs[0].text, target.text, "deleting a memo keeps its anchored text");
    // The panel close button hides memos through the same persisted view setting.
    await insertMemo(page, studio, { author: "박검토", text: "닫기 시험 메모" });
    await cards.first().waitFor();
    await studio.locator("#memo-margin-close").click();
    await sleep(200);
    assert.equal(await studio.locator("#memo-margin").evaluate((node) => node.hidden), true);
    assert.equal(await studio.locator("#memo-highlight-layer span").count(), 0);
    assert.equal(await studio.locator("html").evaluate(() => JSON.parse(localStorage.getItem("rhwp-settings") || "{}")?.view?.memoVisible), false);
    await editorCall(page, "automation.execute", { id: "view:memo-visibility" });
    await sleep(200);
    assert.equal(await studio.locator("#memo-margin").evaluate((node) => node.hidden), false, "the visibility menu turns the margin back on");
    assert.match(await studio.locator(".memo-card").first().textContent(), /닫기 시험 메모/);
  }],
];
