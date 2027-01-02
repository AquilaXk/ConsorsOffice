import assert from "node:assert/strict";

// 5단계(C13·C08·C09·C10·C11·C12·C23) 실제 WebKit 측정·동작.

const rectOf = (page, selector) => page.$eval(selector, (el) => {
  const r = el.getBoundingClientRect();
  return { x: +r.x.toFixed(2), y: +r.y.toFixed(2), w: +r.width.toFixed(2), h: +r.height.toFixed(2) };
});
const centerX = (box) => box.x + box.w / 2;
const shortcut = (key) => (process.platform === "darwin" ? `⌘${key}` : `Ctrl+${key}`);

async function lightMode(page) {
  await page.evaluate(() => window.__CONSORSOFFICE_THEME__.setMode("light"));
  await page.waitForFunction(() => document.documentElement.dataset.themeEffective === "light");
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
}

async function openTab(page, tab) {
  await page.click(`#eo-ribbon-tabs .eo-ribbon-tab[data-ribbon-tab="${tab}"]`);
  await page.waitForFunction((t) => document.getElementById("app")?.dataset.eoRibbonTab === t, tab);
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
}

export const docPhase5Steps = [
  ["Phase5 DOC: 상태바 정보·보기 버튼·저장 상태, 백스테이지 열림/닫힘, 상황 메뉴, 페이지 설정 대화상자", async (page) => {
    await page.setViewportSize({ width: 1302, height: 945 });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e?.message || String(e)));
    await page.waitForSelector("#doc-editor");
    await lightMode(page);
    const bar = await rectOf(page, "#status-bar");
    assert.ok(Math.abs(bar.h - 23) <= 1, `status bar 23px (${bar.h})`);
    for (const text of ["1/1 페이지", "0개 단어", "0자", "한국어", "변경 내용 추적: 해제"]) {
      assert.ok((await page.evaluate(() => document.getElementById("status-bar").innerText)).includes(text), `DOC status ${text}`);
    }
    assert.equal(await page.evaluate(() => [...document.getElementById("status-doc-views").querySelectorAll("button")].length), 4);
    assert.equal(await page.evaluate(() => document.getElementById("status-save-state").textContent), "저장됨");
    const viewBtn = await rectOf(page, "#btn-doc-view-print");
    assert.deepEqual([viewBtn.w, viewBtn.h], [32, 20], "DOC view icon 32×20");
    const zoom = await rectOf(page, "#status-zoom-label");
    assert.deepEqual([zoom.w, zoom.h], [44, 18], "100% button 44×18");

    await page.click('#eo-ribbon-tabs .eo-ribbon-tab[data-ribbon-tab="file"]');
    await page.waitForSelector("#eo-file-backstage:not([hidden])");
    assert.equal(await page.evaluate(() => [...document.querySelectorAll("#eo-file-backstage .file-backstage-nav-item")].map((b) => b.textContent.trim()).join("|")), "새 문서|열기|저장|다른 이름으로 저장|내보내기|인쇄|문서 정보|옵션");
    const side = await rectOf(page, "#eo-file-backstage .file-backstage-side");
    assert.equal(side.w, 215, "backstage side 215px");
    assert.ok(await page.evaluate(() => document.getElementById("app").inert), "background is inert while backstage is open");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.getElementById("eo-file-backstage").hidden);
    assert.equal(await page.evaluate(() => document.getElementById("app").inert), false);

    await page.click("#doc-editor p", { button: "right" });
    await page.waitForSelector("#doc-context-menu:not([hidden])");
    assert.ok(await page.evaluate(() => document.querySelectorAll("#doc-context-menu .md-icon svg").length >= 8), "DOC context icons");
    assert.equal(await page.evaluate(() => document.querySelector('#doc-context-menu .md-item[data-icon]')?.parentElement?.querySelector(".md-shortcut")?.textContent || document.querySelector("#doc-context-menu .md-shortcut")?.textContent), shortcut("X"));
    await page.keyboard.press("Escape");
    assert.equal(await page.evaluate(() => document.getElementById("doc-context-menu").hidden), true);

    await page.evaluate(() => document.querySelector('.md-item[data-studio-menu-cmd="layout-paper"]').click());
    await page.waitForSelector("#doc-page-setup-dialog[open]");
    const dialog = await rectOf(page, "#doc-page-setup-dialog");
    assert.ok(Math.abs(dialog.w - 540) <= 1, `page setup width 540 (${dialog.w})`);
    assert.ok(dialog.h >= 600, `page setup height ~640 (${dialog.h})`);
    const title = await rectOf(page, "#doc-page-setup-dialog .dialog-title > span");
    assert.ok(Math.abs(centerX(title) - centerX(dialog)) <= 2, "page setup title centered");
    const tabs = await page.evaluate(() => [...document.querySelectorAll("#doc-ps-tabs [data-ps-tab]")].map((el) => el.textContent));
    assert.deepEqual(tabs, ["여백", "용지", "레이아웃", "문자 수/줄 수"]);
    const tabBar = await rectOf(page, "#doc-ps-tabs");
    const firstTab = await rectOf(page, "#doc-ps-tab-margins");
    const lastTab = await rectOf(page, "#doc-ps-tab-grid");
    assert.ok(Math.abs((firstTab.x + lastTab.x + lastTab.w) / 2 - centerX(tabBar)) <= 2, "page setup tabs centered");
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll("#doc-page-setup-dialog .dialog-footer .dialog-btn")].map((b) => b.textContent.trim())), ["기본값으로 설정(D)", "취소", "확인"]);
    assert.equal(await page.evaluate(() => document.getElementById("doc-ps-preview-section").hidden), false);
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.getElementById("doc-page-setup-dialog").open);
    assert.deepEqual(errors, [], `pageerror: ${errors.join("; ")}`);
  }],
];

export const sheetPhase5Steps = [
  ["Phase5 SHEET: 준비 상태바·보기 아이콘 3, 셀 서식 570×500·5탭 가운데 정렬·하단 버튼, 상황 메뉴 아이콘·단축키", async (page) => {
    await page.setViewportSize({ width: 1302, height: 945 });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e?.message || String(e)));
    await page.waitForSelector("#pane-sheet td[data-cell]");
    await lightMode(page);
    assert.equal(await page.evaluate(() => document.getElementById("status-sheet-ready").textContent), "준비");
    assert.equal(await page.evaluate(() => document.getElementById("status-sheet-views").querySelectorAll("button").length), 3);
    await page.waitForFunction(() => document.getElementById("status-save-state")?.textContent === "저장됨", null, { timeout: 5000 });

    await page.click('#pane-sheet td[data-cell="B2"]', { button: "right" });
    await page.waitForSelector("#sheet-cell-menu:not([hidden])");
    assert.equal(await page.evaluate(() => document.querySelector('#sheet-cell-menu [data-sheet-ctx="cell-format"] .md-shortcut').textContent), shortcut("1"));
    assert.equal(await page.evaluate(() => document.querySelector('#sheet-cell-menu [data-sheet-ctx="link-edit"] .md-shortcut').textContent), shortcut("H"));
    assert.ok(await page.evaluate(() => document.querySelectorAll("#sheet-cell-menu .md-icon svg").length >= 8), "SHEET context icons");
    await page.keyboard.press("Escape");

    await page.evaluate(() => document.querySelector('[data-sheet-numfmt="dialog"]').click());
    await page.waitForSelector("#sheet-numfmt-dialog[open]");
    const dialog = await rectOf(page, "#sheet-numfmt-dialog");
    assert.ok(Math.abs(dialog.w - 570) <= 1, `numfmt width 570 (${dialog.w})`);
    assert.ok(Math.abs(dialog.h - 500) <= 2, `numfmt height 500 (${dialog.h})`);
    const title = await rectOf(page, "#sheet-numfmt-dialog .dialog-title > span");
    assert.ok(Math.abs(centerX(title) - centerX(dialog)) <= 2, "numfmt title centered");
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll("#sheet-numfmt-dialog [data-fmt-tab]")].map((el) => el.textContent)), ["표시 형식", "맞춤", "글꼴", "테두리 및 채우기", "보호"]);
    const tabsBox = await rectOf(page, "#sheet-numfmt-dialog .dialog-tabs");
    const firstTab = await rectOf(page, "#sheet-fmt-tab-numfmt");
    const lastTab = await rectOf(page, "#sheet-fmt-tab-protect");
    assert.ok(Math.abs((firstTab.x + lastTab.x + lastTab.w) / 2 - centerX(tabsBox)) <= 2, "numfmt tabs centered");
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll("#sheet-numfmt-dialog .dialog-footer .dialog-btn")].map((b) => b.textContent.trim())), ["취소", "확인"]);
    await page.click('#sheet-numfmt-dialog [data-fmt-tab="border"]');
    assert.equal(await page.evaluate(() => document.getElementById("sheet-fmt-pane-fill").hidden), false, "border and fill share one tab");
    await page.click('#sheet-numfmt-dialog [data-fmt-tab="align"]');
    const control = await page.$eval("#sheet-align-indent", (el) => {
      const r = el.closest(".eo-stepper").getBoundingClientRect();
      return +r.height.toFixed(2);
    });
    assert.equal(control, 24, "dialog control height stays 24px");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.getElementById("sheet-numfmt-dialog").open);
    assert.deepEqual(errors, [], `pageerror: ${errors.join("; ")}`);
  }],
];

export const slidePhase5Steps = [
  ["Phase5 SLIDE: 슬라이드 위치·언어 상태바, 보기 토글 5개, 썸네일 상황 메뉴 항목·아이콘·단축키", async (page) => {
    await page.setViewportSize({ width: 1302, height: 945 });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e?.message || String(e)));
    await page.waitForSelector("#slide-thumb-list .slide-thumb");
    await lightMode(page);
    assert.equal(await page.evaluate(() => document.getElementById("status-slide-pos").textContent), "슬라이드 1/1");
    assert.equal(await page.evaluate(() => document.getElementById("status-slide-language").textContent), "한국어");
    assert.equal(await page.evaluate(() => document.getElementById("status-slide-views").querySelectorAll("button").length), 5);
    const viewBtn = await rectOf(page, "#btn-slide-view-normal");
    assert.deepEqual([viewBtn.w, viewBtn.h], [32, 20], "SLIDE view icon 32×20");
    await page.click("#slide-thumb-list .slide-thumb", { button: "right" });
    await page.waitForSelector("#slide-context-menu:not([hidden])");
    const actions = await page.evaluate(() => [...document.querySelectorAll("#slide-context-menu #slide-ctx-thumb-group [data-slide-action]")].map((b) => b.dataset.slideAction));
    for (const act of ["cut", "copy", "paste", "new", "duplicate", "delete", "section-add", "background", "hide"]) assert.ok(actions.includes(act), act);
    assert.equal(await page.evaluate(() => document.querySelector('#slide-context-menu [data-slide-action="copy"] .md-shortcut').textContent), shortcut("C"));
    assert.equal(await page.evaluate(() => document.querySelectorAll("#slide-context-menu #slide-ctx-thumb-group .md-icon, #slide-context-menu #slide-ctx-thumb-group .md-icon svg").length), 0, "SLIDE context icons: the reference thumbnail menu has none");
    await page.keyboard.press("Escape");
    assert.equal(await page.evaluate(() => document.getElementById("slide-context-menu").hidden), true);
    assert.deepEqual(errors, [], `pageerror: ${errors.join("; ")}`);
  }],
];
