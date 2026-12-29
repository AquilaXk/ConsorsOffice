import assert from "node:assert/strict";

export const copilotPd528Steps = [
  ["PD-528: 코파일럿 인라인 빠른 편집(플로팅 바·Ctrl+Alt+K)·슬래시·멘션·Pages 인식 실DOM 검증", async (page) => {
    const errors = [];
    page.on("pageerror", (err) => errors.push(err?.message || String(err)));

    // 1. Selection floating bar (#doc-mini-toolbar) -> #btn-mini-copilot -> #copilot-inline-bar
    await page.evaluate(() => {
      const ed = document.getElementById("doc-editor");
      ed.replaceChildren();
      const p = document.createElement("p");
      p.textContent = "코파일럿 인라인 편집과 슬래시 명령 검증 문단입니다.";
      ed.appendChild(p);
      ed.focus();
      const range = document.createRange();
      range.setStart(p.firstChild, 0);
      range.setEnd(p.firstChild, 12);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
    });
    await page.waitForSelector("#doc-mini-toolbar:not([hidden])");
    await page.waitForSelector("#btn-mini-copilot");
    await page.click("#btn-mini-copilot");
    await page.waitForSelector("#copilot-inline-bar:not([hidden])");

    const inlineBox = await page.evaluate(() => {
      const bar = document.getElementById("copilot-inline-bar").getBoundingClientRect();
      const sel = window.getSelection();
      const selRect = sel && sel.rangeCount > 0 ? sel.getRangeAt(0).getBoundingClientRect() : null;
      const chipCount = document.querySelectorAll("#copilot-inline-chips button").length;
      return {
        visible: bar.width > 120 && bar.height > 40,
        inside: bar.left >= 0 && bar.right <= window.innerWidth + 1 && bar.top >= 0 && bar.bottom <= window.innerHeight + 1,
        doesNotCoverSelection: !selRect || bar.top >= selRect.bottom - 1 || bar.bottom <= selRect.top + 1,
        chipCount,
      };
    });
    assert.equal(inlineBox.visible, true, "inline quick-edit bar renders with layout");
    assert.equal(inlineBox.inside, true, "inline quick-edit bar stays within viewport");
    assert.equal(inlineBox.doesNotCoverSelection, true, "inline quick-edit bar does not cover selected text");
    assert.ok(inlineBox.chipCount >= 6, "inline quick-edit bar shows selection command chips");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.getElementById("copilot-inline-bar").hidden === true);

    // 2. `/` slash command menu in #doc-editor
    await page.evaluate(() => {
      const ed = document.getElementById("doc-editor");
      const p = document.createElement("p");
      p.textContent = "/요";
      ed.appendChild(p);
      ed.focus();
      const range = document.createRange();
      range.setStart(p.firstChild, 2);
      range.setEnd(p.firstChild, 2);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      ed.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await page.waitForSelector("#copilot-slash-menu:not([hidden])");
    const slashCount = await page.locator('#copilot-slash-menu [role="option"]').count();
    assert.equal(slashCount, 1, "slash menu filters /요 to 요약");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.getElementById("copilot-slash-menu").hidden === true);

    // 3. `@` context mentions in Copilot composer
    await page.click("#btn-copilot-toggle");
    await page.waitForSelector("#copilot-panel:not([hidden])");
    await page.fill("#copilot-input", "@문서");
    await page.waitForSelector("#copilot-mention-menu:not([hidden])");
    await page.locator('#copilot-mention-menu [role="option"]').first().click();
    await page.waitForSelector('#copilot-mention-row:not([hidden]) .eo-copilot-mention-chip[role="listitem"]');
    const mentionText = await page.locator("#copilot-mention-row .eo-copilot-mention-label").first().textContent();
    assert.equal(mentionText, "@현재 문서");

    // 3b. `/` slash commands in the composer input: candidate list, keyboard move, prompt insertion
    // Move pointer onto the composer input so the upward slash popup does not open under the stale mention-click cursor.
    await page.click("#copilot-input");
    await page.fill("#copilot-input", "/");
    await page.waitForSelector("#copilot-composer-slash-menu:not([hidden])");
    assert.equal(await page.locator('#copilot-composer-slash-menu [role="option"]').count(), 9, "bare / lists every slash command in the composer");
    await page.focus("#copilot-input");
    await page.keyboard.press("ArrowDown");
    assert.equal(await page.locator('#copilot-composer-slash-menu [aria-selected="true"]').getAttribute("data-slash-id"), "rewrite");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.getElementById("copilot-composer-slash-menu").hidden === true);
    await page.fill("#copilot-input", "/요");
    await page.waitForSelector("#copilot-composer-slash-menu:not([hidden])");
    assert.equal(await page.locator('#copilot-composer-slash-menu [role="option"]').count(), 1, "composer /요 filters to 요약");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.getElementById("copilot-composer-slash-menu").hidden === true);
    assert.equal(await page.inputValue("#copilot-input"), "내용을 요약해 줘", "selecting a slash command inserts its prompt without sending");
    await page.fill("#copilot-input", "");

    // 4. Pages mode awareness: pages-ui sync updates Pages badge & real save-loss attributes directly
    await page.evaluate(() => {
      const ed = document.getElementById("doc-editor");
      ed.dataset.eoDocFlavor = "pages";
      const p = ed.querySelector("p");
      if (p) {
        p.dataset.eoBorder = JSON.stringify({ box: true });
        const ins = document.createElement("ins");
        ins.dataset.eoRevId = "1";
        ins.textContent = "수정";
        p.appendChild(ins);
      }
      window.__CONSORSOFFICE_PAGES_UI__?.sync?.("DOC");
    });
    await page.waitForSelector("#copilot-pages-row:not([hidden])");
    const pagesBadge = await page.locator("#copilot-pages-badge").textContent();
    const pagesLoss = await page.locator("#copilot-pages-loss").textContent();
    assert.equal(pagesBadge, "Pages");
    assert.match(pagesLoss || "", /저장 제외 2종/);

    assert.deepEqual(errors, [], `unexpected pageerror: ${errors.join("; ")}`);
  }],
];
