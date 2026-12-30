import assert from "node:assert/strict";

// PD-1135: SHEET·SLIDE 보기 ▸ 창 ▸ 새 창 실시간 버퍼 공유 실제 WebKit 2창 검증.

export const sheetNewWindowPd1135Steps = [
  ["PD-1135 SHEET 새 창 실시간 버퍼 공유: 두 창 동시 편집·서식·시트 독립 전환·실행 취소·제목(:1/:2)·창 전환·분할 공존·창 닫기", async (page) => {
    await page.setViewportSize({ width: 1360, height: 900 });
    await page.waitForSelector('#pane-sheet td[data-cell="A1"]');
    await page.evaluate(async () => {
      window.__CONSORSOFFICE_WINDOW_BRIDGE__.instance.setDocumentName("분기_예산.xlsx", "SHEET");
      await window.__CONSORSOFFICE_SHEET_CONTROLLER__.applyCellEdits([
        { ref: "A1", value: "100", formula: "" },
        { ref: "B1", value: "200", formula: "" },
      ]);
      document.getElementById("btn-add-sheet-tab")?.click();
    });
    await page.waitForFunction(() => document.querySelectorAll(".sheet-tab-btn[data-sheet-tab]").length >= 2);
    await page.click('.sheet-tab-btn[data-sheet-tab="Sheet1"]');
    await page.click('.eo-ribbon-tab[data-ribbon-tab="view"]');
    await page.waitForSelector('#eo-ribbon-tab-body .eo-ribbon-btn[aria-label="새 창"]');

    const [page2] = await Promise.all([
      page.waitForEvent("popup"),
      page.click('#eo-ribbon-tab-body .eo-ribbon-btn[aria-label="새 창"]'),
    ]);
    try {
      await page2.setViewportSize({ width: 1360, height: 900 });
      await page2.waitForSelector('#pane-sheet td[data-cell="A1"]');
      await page.waitForFunction(() => document.title.includes(":1"));
      await page2.waitForFunction(() => document.title.includes(":2"));

      assert.match(await page.title(), /분기_예산\.xlsx:1 — ConsorsOffice$/);
      assert.match(await page2.title(), /분기_예산\.xlsx:2 — ConsorsOffice$/);
      assert.equal(await page.textContent("#eo-titlebar-filename"), "분기_예산.xlsx:1");
      assert.equal(await page2.textContent("#eo-titlebar-filename"), "분기_예산.xlsx:2");
      assert.equal(await page2.textContent('#pane-sheet td[data-cell="A1"]'), "100");

      // Independent sheet tab & selection in page2 while page1 edits Sheet1!A1.
      await page2.click('.sheet-tab-btn[data-sheet-tab="Sheet2"]');
      await page2.waitForFunction(() => document.querySelector('.sheet-tab-btn.active')?.dataset?.sheetTab === "Sheet2");
      await page2.evaluate(() => window.__CONSORSOFFICE_SHEET_CONTROLLER__.updateSheetSelectionAndAggregates("C3"));

      await page.evaluate(async () => {
        await window.__CONSORSOFFICE_SHEET_CONTROLLER__.applyCellEdits([{ ref: "A1", value: "777", formula: "" }]);
      });
      await page2.waitForFunction(() =>
        window.__CONSORSOFFICE_CAPTURE_SNAPSHOT__(false).sheets.Sheet1.A1?.value === "777"
      );
      assert.equal(await page2.evaluate(() => document.querySelector('.sheet-tab-btn.active')?.dataset?.sheetTab), "Sheet2");

      // Switch page2 back to Sheet1, apply Bold, verify sync to page1, then Undo from page1.
      await page2.click('.sheet-tab-btn[data-sheet-tab="Sheet1"]');
      await page2.waitForFunction(() => document.querySelector('#pane-sheet td[data-cell="A1"]')?.textContent === "777");
      await page2.evaluate(() => {
        window.__CONSORSOFFICE_SHEET_CONTROLLER__.updateSheetSelectionAndAggregates("A1");
        document.querySelector('.md-item[data-kinds*="SHEET"][data-studio-menu-cmd="home-bold"]')?.click();
      });
      await page.waitForFunction(() =>
        document.querySelector('#pane-sheet td[data-cell="A1"]')?.style.fontWeight === "600"
      );
      await page.evaluate(() => window.__CONSORSOFFICE_NATIVE_MENU__("edit:undo"));
      await page2.waitForFunction(() =>
        document.querySelector('#pane-sheet td[data-cell="A1"]')?.style.fontWeight !== "600"
      );

      // Switch Windows menu opens inside viewport with :1 and :2.
      await page2.click('.eo-ribbon-tab[data-ribbon-tab="view"]');
      await page2.click('#eo-ribbon-tab-body .eo-ribbon-btn[aria-label="창 전환"]');
      await page2.waitForSelector("#eo-doc-switch-windows-menu");
      const menuCheck = await page2.evaluate(() => {
        const menu = document.getElementById("eo-doc-switch-windows-menu");
        const r = menu.getBoundingClientRect();
        const items = [...menu.querySelectorAll(".md-item")].map((el) => ({
          text: el.textContent.trim(),
          checked: el.getAttribute("aria-checked"),
        }));
        return { inViewport: r.left >= 0 && r.right <= window.innerWidth + 1 && r.bottom <= window.innerHeight + 1, items };
      });
      assert.equal(menuCheck.inViewport, true, "창 전환 메뉴가 뷰포트 안에 들어온다");
      assert.equal(menuCheck.items.length, 2);
      assert.ok(menuCheck.items.some((i) => i.text === "분기_예산.xlsx:1"));
      assert.ok(menuCheck.items.some((i) => i.text === "분기_예산.xlsx:2" && i.checked === "true"));

      // PD-1142 real SHEET split & view-split compare coexistence in page2.
      await page2.click('#eo-ribbon-tab-body .eo-ribbon-btn[aria-label="나누기"]');
      await page2.waitForSelector('#sheet-frame[data-sheet-split="true"]');
      await page2.evaluate(() => document.querySelector('.md-item[data-kinds*="SHEET"][data-studio-menu-cmd="view-split"]')?.click());
      await page2.waitForSelector(".split-compare-pane");
      await page.evaluate(async () => {
        await window.__CONSORSOFFICE_SHEET_CONTROLLER__.applyCellEdits([{ ref: "B1", value: "999", formula: "" }]);
      });
      await page2.waitForFunction(() =>
        (document.querySelector(".split-compare-pane")?.textContent || "").includes("999") &&
        document.querySelector('#sheet-split-pane-tr td[data-split-cell="B1"], #sheet-viewport td[data-cell="B1"]')?.textContent === "999"
      );

      // Closing page2 drops `:1` on surviving page1.
      await page2.evaluate(() => window.__CONSORSOFFICE_CLOSE_REQUEST__());
      await page.waitForFunction(() => !document.title.includes(":1"));
      assert.equal(await page.textContent("#eo-titlebar-filename"), "분기_예산.xlsx");
    } finally {
      if (!page2.isClosed()) await page2.close();
    }
  }],
];

export const slideNewWindowPd1135Steps = [
  ["PD-1135 SLIDE 새 창 실시간 버퍼 공유: 두 창 동시 편집·개체·슬라이드 독립 보기·실행 취소·제목(:1/:2)·창 전환·창 닫기", async (page) => {
    await page.setViewportSize({ width: 1360, height: 900 });
    await page.waitForSelector("#slide-thumb-list .slide-thumb");
    await page.evaluate(() => {
      window.__CONSORSOFFICE_WINDOW_BRIDGE__.instance.setDocumentName("제품_발표.pptx", "SLIDE");
      const t = document.getElementById("slide-title-zone");
      t.textContent = "슬라이드 1 표지";
      t.dispatchEvent(new Event("input", { bubbles: true }));
      document.getElementById("btn-add-slide")?.click();
    });
    await page.waitForFunction(() => document.querySelectorAll("#slide-thumb-list .slide-thumb").length === 2);
    await page.evaluate(() => {
      const t = document.getElementById("slide-title-zone");
      t.textContent = "슬라이드 2 본문";
      t.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await page.click('#slide-thumb-list .slide-thumb[data-slide-idx="0"]');
    await page.click('.eo-ribbon-tab[data-ribbon-tab="view"]');
    await page.waitForSelector('#eo-ribbon-tab-body .eo-ribbon-btn[aria-label="새 창"]');

    const [page2] = await Promise.all([
      page.waitForEvent("popup"),
      page.click('#eo-ribbon-tab-body .eo-ribbon-btn[aria-label="새 창"]'),
    ]);
    try {
      await page2.setViewportSize({ width: 1360, height: 900 });
      await page2.waitForSelector("#slide-thumb-list .slide-thumb");
      await page.waitForFunction(() => document.title.includes(":1"));
      await page2.waitForFunction(() => document.title.includes(":2"));

      assert.match(await page.title(), /제품_발표\.pptx:1 — ConsorsOffice$/);
      assert.match(await page2.title(), /제품_발표\.pptx:2 — ConsorsOffice$/);
      assert.equal(await page.textContent("#eo-titlebar-filename"), "제품_발표.pptx:1");
      assert.equal(await page2.textContent("#eo-titlebar-filename"), "제품_발표.pptx:2");

      // Independent active slides: page1 stays on Slide 1, page2 switches to Slide 2.
      await page2.click('#slide-thumb-list .slide-thumb[data-slide-idx="1"]');
      await page2.waitForFunction(() => document.getElementById("slide-title-zone")?.textContent === "슬라이드 2 본문");

      // Edit Slide 1 title & insert a shape in page1 -> syncs into page2 while page2 stays on Slide 2.
      await page.evaluate(() => {
        const t = document.getElementById("slide-title-zone");
        t.textContent = "실시간 동기화 표지";
        t.dispatchEvent(new Event("input", { bubbles: true }));
        window.__CONSORSOFFICE_SLIDE_CANVAS__.addElement({ kind: "shape", shape: "rect", x: 60, y: 60, w: 150, h: 70, text: "공유 개체" });
      });
      await page2.waitForFunction(() => {
        const slides = window.__CONSORSOFFICE_CAPTURE_SNAPSHOT__(false).slides;
        return slides[0]?.title === "실시간 동기화 표지" && slides[0]?.elements?.some((e) => e.text === "공유 개체");
      });
      assert.equal(await page2.textContent("#slide-title-zone"), "슬라이드 2 본문", "원격 편집 시 창 2의 활성 슬라이드가 유지된다");

      // Undo in page2 reverts the inserted shape in BOTH windows.
      await page2.evaluate(() => window.__CONSORSOFFICE_NATIVE_MENU__("edit:undo"));
      await page.waitForFunction(() =>
        !window.__CONSORSOFFICE_CAPTURE_SNAPSHOT__(false).slides[0]?.elements?.some((e) => e.text === "공유 개체")
      );

      // Switch Windows dropdown opens cleanly inside viewport.
      await page2.click('.eo-ribbon-tab[data-ribbon-tab="view"]');
      await page2.click('#eo-ribbon-tab-body .eo-ribbon-btn[aria-label="창 전환"]');
      await page2.waitForSelector("#eo-doc-switch-windows-menu");
      const menuCheck = await page2.evaluate(() => {
        const menu = document.getElementById("eo-doc-switch-windows-menu");
        const r = menu.getBoundingClientRect();
        const items = [...menu.querySelectorAll(".md-item")].map((el) => ({
          text: el.textContent.trim(),
          checked: el.getAttribute("aria-checked"),
        }));
        return { inViewport: r.left >= 0 && r.right <= window.innerWidth + 1 && r.bottom <= window.innerHeight + 1, items };
      });
      assert.equal(menuCheck.inViewport, true, "SLIDE 창 전환 메뉴가 뷰포트 안에 들어온다");
      assert.equal(menuCheck.items.length, 2);
      assert.ok(menuCheck.items.some((i) => i.text === "제품_발표.pptx:1"));
      assert.ok(menuCheck.items.some((i) => i.text === "제품_발표.pptx:2" && i.checked === "true"));

      // Closing page2 drops `:1` on surviving page1.
      await page2.evaluate(() => window.__CONSORSOFFICE_CLOSE_REQUEST__());
      await page.waitForFunction(() => !document.title.includes(":1"));
      assert.equal(await page.textContent("#eo-titlebar-filename"), "제품_발표.pptx");
    } finally {
      if (!page2.isClosed()) await page2.close();
    }
  }],
];
