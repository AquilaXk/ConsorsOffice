import assert from "node:assert/strict";

// PD-1152: HWP `[창 목록]` dialog in a real WebKit — opened from the 보기 menu (real wiring), layout
// (이름/경로 columns, bottom-left icon buttons, right 창 전환(W)/닫기, bottom-right ? help), multi-select,
// batch save, selected arrange, single-selection-only switch, help toggle and close.

const READY_MS = 40000;

export const hwpWindowListPd1152Steps = [
  ["PD-1152 HWP 창 목록 대화상자: 보기 메뉴 실행·이름/경로 목록·저장/배열·창 전환(W)·도움말·닫기", async (page) => {
    await page.setViewportSize({ width: 1360, height: 900 });
    await page.waitForFunction(() => Boolean(window.__CONSORSOFFICE_WINDOW_LIST_DIALOG__), undefined, { timeout: READY_MS });

    const menuItem = page.locator('.md-item[data-studio-menu-cmd="view-window-list"]');
    assert.equal(await menuItem.count(), 1, "HWP 보기 메뉴에 창 목록(L)… 항목이 하나 있다");
    assert.equal((await menuItem.locator(".md-label").textContent()).trim(), "창 목록(L)…");
    assert.equal(await menuItem.getAttribute("data-kinds"), "HWP");

    // Real wiring: clicking the HWP 보기 menu item opens the dialog (a single fallback row when the
    // developer-mode shell lists no other window).
    await page.evaluate(() => document.querySelector('.md-item[data-studio-menu-cmd="view-window-list"]').click());
    await page.waitForSelector("#hwp-window-list-dialog", { timeout: 10000 });
    const realRows = await page.locator("#hwp-window-list-dialog [role='option']").count();
    assert.equal(realRows, 1, "개발 모드 셸에서는 현재 창 한 행이 표시된다");
    assert.equal(await page.locator("#hwp-window-list-dialog [data-window-action='switch']").isEnabled(), true, "한 행만 선택돼 창 전환이 활성화된다");
    await page.locator("#hwp-window-list-dialog [data-window-action='close']").click();
    await page.waitForFunction(() => !document.getElementById("hwp-window-list-dialog"), undefined, { timeout: 5000 });

    // Direct open with three windows and recording callbacks.
    await page.evaluate(() => {
      window.__pd1152 = { saves: [], arranges: [], focuses: [], feedback: [], help: [] };
      window.__pd1152.closed = window.__CONSORSOFFICE_WINDOW_LIST_DIALOG__.open(
        document,
        [
          { id: "w1", title: "공문.hwpx:1", active: false, path: "C:\\문서\\공문.hwpx" },
          { id: "w2", title: "공문.hwpx:2", active: true, path: "C:\\문서\\공문.hwpx" },
          { id: "w3", title: "제목 없음", active: false, path: "" },
        ],
        {
          onSave: async (ids) => {
            window.__pd1152.saves.push(ids);
            return [
              { id: "w1", title: "저장됨.hwpx", active: false, path: "C:\\문서\\공문.hwpx" },
              { id: "w2", title: "저장됨.hwpx", active: true, path: "C:\\문서\\공문.hwpx" },
              { id: "w3", title: "제목 없음", active: false, path: "" },
            ];
          },
          onArrange: async (mode, ids) => { window.__pd1152.arranges.push({ mode, ids }); },
          onFocus: async (id) => { window.__pd1152.focuses.push(id); return true; },
          onFeedback: (message) => window.__pd1152.feedback.push(message),
          onHelp: (open) => window.__pd1152.help.push(open),
        },
      );
    });
    await page.waitForSelector("#hwp-window-list-dialog", { timeout: 10000 });
    const dialog = page.locator("#hwp-window-list-dialog");
    assert.equal(await dialog.getAttribute("role"), "dialog");
    assert.equal(await dialog.getAttribute("aria-label"), "창 목록");
    assert.deepEqual(await dialog.locator(".hwp-window-head span").allTextContents(), ["이름", "경로"]);
    assert.deepEqual(await dialog.locator(".hwp-window-row .hwp-window-name").allTextContents(), ["공문.hwpx:1", "공문.hwpx:2", "제목 없음"]);
    assert.deepEqual(await dialog.locator(".hwp-window-row .hwp-window-path").allTextContents(), ["C:\\문서\\공문.hwpx", "C:\\문서\\공문.hwpx", ""]);
    assert.equal(await dialog.locator(".hwp-window-tool-icon svg").count(), 3, "도구 아이콘 3종이 SVG로 적용된다");
    assert.equal(await dialog.locator(".hwp-window-help-icon svg").count(), 1);
    assert.equal(await dialog.locator(".dialog-help svg").count(), 1);

    const geometry = await page.evaluate(() => {
      const dialog = document.getElementById("hwp-window-list-dialog");
      const body = dialog.querySelector(".hwp-window-body");
      const main = dialog.querySelector(".hwp-window-main");
      const scroll = dialog.querySelector(".hwp-window-scroll");
      const tools = dialog.querySelector(".hwp-window-tools");
      const side = dialog.querySelector(".hwp-window-side");
      const head = dialog.querySelector(".hwp-window-head");
      const rows = [...dialog.querySelectorAll(".hwp-window-row")];
      const rect = (el) => el.getBoundingClientRect();
      const boxes = [dialog, body, main, scroll, tools, side, head, ...rows].map(rect);
      return {
        viewport: { w: window.innerWidth, h: window.innerHeight },
        dialog: rect(dialog),
        main: rect(main),
        scroll: rect(scroll),
        tools: rect(tools),
        side: rect(side),
        head: rect(head),
        rowHeights: rows.map((row) => Math.round(rect(row).height)),
        noHorizontalOverflow: dialog.scrollWidth <= dialog.clientWidth + 1 && body.scrollWidth <= body.clientWidth + 1,
        withinViewport: boxes.every((r) => r.left >= -1 && r.top >= -1 && r.right <= window.innerWidth + 1 && r.bottom <= window.innerHeight + 1),
        headInScroll: rect(head).top >= rect(scroll).top - 1 && rect(head).bottom <= rect(scroll).bottom + 1,
      };
    });
    assert.equal(geometry.withinViewport, true, "대화상자와 모든 자식이 뷰포트 안에 있다");
    assert.equal(geometry.noHorizontalOverflow, true, "대화상자·본문에 가로 넘침이 없다");
    assert.equal(geometry.headInScroll, true, "머리글은 목록 스크롤 영역 상단에 있다");
    assert.ok(geometry.dialog.width <= 541, `대화상자 폭은 토큰 상한(540px) 안이다 (actual=${geometry.dialog.width})`);
    assert.ok(geometry.dialog.height <= 361, `대화상자 높이는 토큰 상한(360px) 안이다 (actual=${geometry.dialog.height})`);
    assert.ok(geometry.tools.top >= geometry.scroll.bottom - 1, "도구 버튼은 목록 아래 왼쪽에 있다");
    assert.ok(geometry.side.left >= geometry.main.right - 1, "창 전환/닫기 버튼은 본문 오른쪽 세로 열에 있다");
    assert.ok(geometry.rowHeights.every((h) => h === 32), `행 높이는 --modal-window-list-row-height(32px)다 (actual=${geometry.rowHeights.join(",")})`);

    // Initial selection is the active window; help toggles pressed state and dispatches.
    assert.equal(await dialog.locator(".hwp-window-row").nth(1).getAttribute("aria-selected"), "true");
    await dialog.locator(".dialog-help").click();
    assert.equal(await dialog.locator(".dialog-help").getAttribute("aria-pressed"), "true");
    assert.equal(await dialog.locator(".hwp-window-help").getAttribute("aria-pressed"), "true");
    assert.deepEqual(await page.evaluate(() => window.__pd1152.help), [true]);
    await dialog.locator(".hwp-window-help").click();
    assert.equal(await dialog.locator(".dialog-help").getAttribute("aria-pressed"), "false");
    assert.deepEqual(await page.evaluate(() => window.__pd1152.help), [true, false]);

    // Ctrl-click adds a second row -> 창 전환(W) disabled, save batch active.
    await page.evaluate(() => {
      const row = document.querySelectorAll("#hwp-window-list-dialog .hwp-window-row")[0];
      row.dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true }));
    });
    assert.equal(await dialog.locator(".hwp-window-row").nth(0).getAttribute("aria-selected"), "true");
    assert.equal(await dialog.locator(".hwp-window-row").nth(1).getAttribute("aria-selected"), "true");
    assert.equal(await dialog.locator("[data-window-action='switch']").isDisabled(), true, "두 행 선택 시 창 전환이 비활성화된다");
    assert.equal(await dialog.locator("[data-window-action='save']").isEnabled(), true);

    await dialog.locator("[data-window-action='save']").click();
    await page.waitForFunction(() => window.__pd1152.saves.length === 1, undefined, { timeout: 5000 });
    assert.deepEqual(await page.evaluate(() => window.__pd1152.saves[0]), ["w1", "w2"]);
    assert.equal(await dialog.isVisible(), true, "저장 후 대화상자가 유지된다");
    assert.deepEqual(await dialog.locator(".hwp-window-row .hwp-window-name").allTextContents(), ["저장됨.hwpx", "저장됨.hwpx", "제목 없음"]);
    assert.equal(await dialog.locator(".hwp-window-row").nth(0).getAttribute("aria-selected"), "true", "저장 후 선택이 유지된다");

    // Single click selects one row; 가로로/세로로 배열 pass only that id.
    await dialog.locator(".hwp-window-row").nth(2).click();
    assert.equal(await dialog.locator("[data-window-action='switch']").isEnabled(), true);
    await dialog.locator("[data-window-action='arrange-horizontal']").click();
    await page.waitForFunction(() => window.__pd1152.arranges.length === 1, undefined, { timeout: 5000 });
    await dialog.locator("[data-window-action='arrange-vertical']").click();
    await page.waitForFunction(() => window.__pd1152.arranges.length === 2, undefined, { timeout: 5000 });
    assert.deepEqual(await page.evaluate(() => window.__pd1152.arranges), [
      { mode: "horizontal", ids: ["w3"] },
      { mode: "vertical", ids: ["w3"] },
    ]);

    // 창 전환(W) focuses the one selected window and closes the dialog.
    await dialog.locator(".hwp-window-row").nth(0).click();
    await dialog.locator("[data-window-action='switch']").click();
    await page.waitForFunction(() => !document.getElementById("hwp-window-list-dialog"), undefined, { timeout: 5000 });
    assert.deepEqual(await page.evaluate(() => window.__pd1152.focuses), ["w1"]);
    assert.deepEqual(await page.evaluate(() => window.__pd1152.feedback), []);
  }],
];
