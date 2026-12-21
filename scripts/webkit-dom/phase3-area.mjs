import assert from "node:assert/strict";

// 3단계 작업 영역(C17~C21) 실제 WebKit 레이아웃 측정. 1302×945 창, 라이트 테마.

const rect = (page, selector) => page.$eval(selector, (el) => {
  const r = el.getBoundingClientRect();
  return { x: +r.x.toFixed(2), y: +r.y.toFixed(2), w: +r.width.toFixed(2), h: +r.height.toFixed(2) };
});
const styleOf = (page, selector, props) => page.$eval(selector, (el, list) => {
  const cs = getComputedStyle(el);
  return Object.fromEntries(list.map((p) => [p, cs.getPropertyValue(p)]));
}, props);

export const sheetPhase3Steps = [
  ["Phase3 SHEET: 격자 22/28/19/72, 초록 선택·머리글 30행, 수식 입력줄 35·탭 바 30, 취소·확인·이름 목록", async (page) => {
    await page.setViewportSize({ width: 1302, height: 945 });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e?.message || String(e)));
    await page.waitForSelector("#pane-sheet td[data-cell]");
    await page.evaluate(() => window.__CONSORSOFFICE_THEME__.setMode("light"));
    await page.waitForFunction(() => document.documentElement.dataset.themeEffective === "light");
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));

    assert.deepEqual(await rect(page, '#pane-sheet tr[data-row="1"]'), { x: 13, y: 205, w: 1179676, h: 22 });
    assert.equal((await rect(page, "#pane-sheet tbody th[data-row='1']")).w, 28, "row header 28");
    assert.equal((await rect(page, '#pane-sheet thead th[data-col="A"]')).h, 19, "column header 19");
    assert.equal((await rect(page, '#pane-sheet thead th[data-col="A"]')).w, 72, "default column 72");
    assert.equal(await page.$eval("#pane-sheet thead th.sheet-corner", (el) => el.textContent), "", "corner is blank");
    assert.equal(await page.$eval('#pane-sheet thead th[data-col="A"]', (el) => el.classList.contains("active-axis")), true);
    const selected = await styleOf(page, '#pane-sheet td[data-cell="A1"]', ["background-color", "outline-color", "outline-width"]);
    assert.equal(selected["background-color"], "rgb(223, 242, 210)", "selected fill is the SHEET green soft token");
    assert.equal(selected["outline-color"], "rgb(63, 139, 42)", "selected border is the SHEET green line token");
    assert.equal(selected["outline-width"], "2px");
    const activeHeader = await styleOf(page, '#pane-sheet thead th[data-col="A"]', ["background-color", "color"]);
    assert.equal(activeHeader["background-color"], "rgb(223, 242, 210)");
    assert.equal(activeHeader.color, "rgb(35, 95, 16)");
    const visibleRows = await page.evaluate(() => [...document.querySelectorAll("#pane-sheet tbody tr[data-row]")].filter((tr) => {
      const r = tr.getBoundingClientRect(), v = document.getElementById("sheet-viewport").getBoundingClientRect();
      return r.top >= v.top && r.bottom <= v.bottom + 1;
    }).length);
    assert.ok(visibleRows >= 30, `visible rows: ${visibleRows}`);

    assert.equal((await rect(page, "#sheet-formula-bar")).h, 35, "formula bar 35");
    for (const id of ["btn-name-box-menu", "btn-formula-cancel", "btn-eval-formula"]) {
      const info = await page.$eval(`#${id}`, (el) => ({ svg: Boolean(el.querySelector("svg.eo-icon")), w: el.getBoundingClientRect().width, h: el.getBoundingClientRect().height, label: el.getAttribute("aria-label") }));
      assert.equal(info.svg, true, `${id} draws an icon`);
      assert.equal(info.w, 22);
      assert.equal(info.h, 22);
      assert.ok(info.label);
    }
    assert.equal(await page.$eval(".sheet-formula-fx", (el) => el.textContent), "fx");
    assert.equal(await page.$eval("#formula-input", (el) => el.getAttribute("placeholder")), "텍스트 또는 함수");

    assert.equal((await rect(page, "#sheet-tab-bar")).h, 30, "tab bar 30");
    const activeTab = await rect(page, ".sheet-tab-btn.active");
    assert.equal(activeTab.w, 68, "active tab width 68");
    assert.equal(activeTab.h, 30);
    const activeTabStyle = await styleOf(page, ".sheet-tab-btn.active", ["color", "background-color"]);
    assert.equal(activeTabStyle.color, "rgb(35, 95, 16)");
    assert.equal(activeTabStyle["background-color"], "rgb(200, 200, 200)");
    const gap = await page.evaluate(() => {
      const v = document.getElementById("sheet-viewport").getBoundingClientRect(), t = document.getElementById("sheet-tab-bar").getBoundingClientRect();
      return t.top - v.bottom;
    });
    assert.ok(gap >= 0, `the scroll bar area stays above the tab bar: ${gap}`);

    // Cell selection, formula bar cancel/confirm and the vertical dots name list work in the real engine.
    await page.click('#pane-sheet td[data-cell="B2"]');
    await page.keyboard.type("5");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.querySelector('#pane-sheet td[data-cell="B2"]')?.textContent === "5");
    await page.click('#pane-sheet td[data-cell="B2"]');
    await page.fill("#formula-input", "=99");
    await page.click("#btn-formula-cancel");
    assert.equal(await page.inputValue("#formula-input"), "5", "cancel restores the cell value");
    assert.equal(await page.textContent('#pane-sheet td[data-cell="B2"]'), "5");
    await page.fill("#formula-input", "7");
    await page.click("#btn-eval-formula");
    await page.waitForFunction(() => document.querySelector('#pane-sheet td[data-cell="B2"]')?.textContent === "7");
    await page.click('#pane-sheet td[data-cell="C3"]');
    await page.click("#btn-name-box-menu");
    assert.equal(await page.$eval("#sheet-name-box-list", (el) => el.hidden), false, "vertical dots opens the name list");
    await page.keyboard.press("Escape");
    assert.equal(await page.$eval("#sheet-name-box-list", (el) => el.hidden), true);

    // Sheet navigation buttons move between sheets and the add button sits before the tabs.
    await page.click("#btn-add-sheet-tab");
    await page.waitForFunction(() => document.querySelector("#sheet-tab-bar .sheet-tab-btn.active")?.dataset.sheetTab === "Sheet2");
    await page.click("#btn-sheet-prev-tab");
    await page.waitForFunction(() => document.querySelector("#sheet-tab-bar .sheet-tab-btn.active")?.dataset.sheetTab === "Sheet1");
    await page.click("#btn-sheet-next-tab");
    await page.waitForFunction(() => document.querySelector("#sheet-tab-bar .sheet-tab-btn.active")?.dataset.sheetTab === "Sheet2");
    await page.click("#btn-sheet-first-tab");
    await page.waitForFunction(() => document.querySelector("#sheet-tab-bar .sheet-tab-btn.active")?.dataset.sheetTab === "Sheet1");
    assert.deepEqual(errors, [], `pageerror: ${errors.join("; ")}`);
  }],
];

export const slidePhase3Steps = [
  ["Phase3 SLIDE: 레일 258·썸네일 204×115·선택 테두리 3px, 스테이지 16:9 985×554와 노트 기본 숨김", async (page) => {
    await page.setViewportSize({ width: 1302, height: 945 });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e?.message || String(e)));
    await page.waitForSelector("#slide-thumb-list .slide-thumb");
    await page.evaluate(() => window.__CONSORSOFFICE_THEME__.setMode("light"));
    await page.waitForFunction(() => document.documentElement.dataset.themeEffective === "light");
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));

    assert.equal((await rect(page, "#slide-thumb-list")).w, 258, "rail 258");
    assert.equal((await rect(page, "#slide-workspace")).h, 772);
    assert.deepEqual(await styleOf(page, "#slide-thumb-list", ["background-color"]), { "background-color": "rgb(245, 245, 245)" });
    assert.deepEqual(await styleOf(page, "#slide-workspace", ["background-color"]), { "background-color": "rgb(224, 224, 224)" });

    const thumb = await rect(page, "#slide-thumb-list .slide-thumb");
    assert.equal(thumb.w, 258);
    const preview = await rect(page, "#slide-thumb-list .slide-thumb-preview");
    assert.equal(preview.w, 204);
    assert.ok(Math.abs(preview.h - 115) <= 0.5, `preview height ${preview.h}`);
    assert.ok(Math.abs(preview.x - 39) <= 1, `preview left ${preview.x}`);
    const previewStyle = await styleOf(page, "#slide-thumb-list .slide-thumb-preview", ["outline-color", "outline-width", "aspect-ratio", "background-color"]);
    assert.equal(previewStyle["outline-color"], "rgb(154, 76, 0)");
    assert.equal(previewStyle["outline-width"], "3px");
    assert.equal(previewStyle["aspect-ratio"], "16 / 9");
    assert.equal(previewStyle["background-color"], "rgb(255, 255, 255)");
    const numStyle = await styleOf(page, "#slide-thumb-list .slide-thumb-num", ["color"]);
    assert.equal(numStyle.color, "rgb(154, 76, 0)");
    assert.equal(await page.$eval("#slide-thumb-list .slide-thumb-preview", (el) => Boolean(el.querySelector(".slide-show-frame"))), true);
    assert.equal(await page.$eval("#slide-thumb-list", (el) => el.querySelectorAll(".slide-thumb-title, .slide-thumb-snippet").length), 0, "no text summary");
    assert.equal(await page.$eval("#slide-thumb-list .slide-thumb", (el) => el.classList.contains("active")), true);

    const stage = await rect(page, "#slide-stage-box");
    assert.equal(stage.x, 293, "stage left 293");
    assert.equal(stage.w, 985, "stage width 985");
    assert.ok(Math.abs(stage.w / stage.h - 16 / 9) < 0.01, `stage ratio ${stage.w / stage.h}`);
    assert.equal(await page.$eval(".slide-notes-box", (el) => el.hidden), true, "notes box is hidden by default");
    const slideCol = await rect(page, ".slide-main-col");
    assert.ok(Math.abs((stage.y + stage.h / 2) - (slideCol.y + slideCol.h / 2)) <= 2, `stage is vertically centered (${stage.y + stage.h / 2} vs ${slideCol.y + slideCol.h / 2})`);
    assert.equal(await page.$eval("#slide-stage-box", (el) => el.dataset.aspect), "16:9");

    await page.click("#btn-add-slide");
    await page.waitForFunction(() => document.querySelectorAll("#slide-thumb-list .slide-thumb").length === 2);
    await page.waitForFunction(() => document.querySelector('#slide-thumb-list .slide-thumb[data-slide-idx="1"]')?.classList.contains("active"));
    assert.equal(await page.$eval('#slide-thumb-list .slide-thumb[data-slide-idx="1"] .slide-thumb-preview', (el) => Boolean(el.querySelector(".slide-show-frame"))), true);
    await page.click('#slide-thumb-list .slide-thumb[data-slide-idx="0"]');
    await page.waitForFunction(() => document.querySelector('#slide-thumb-list .slide-thumb[data-slide-idx="0"]')?.classList.contains("active"));
    assert.deepEqual(errors, [], `pageerror: ${errors.join("; ")}`);
  }],
];
