import assert from "node:assert/strict";

// PD-1139: BASE·BOARD 보기 ▸ 창 ▸ 새 창 실시간 버퍼 공유 실제 WebKit 2창 검증.

export const baseNewWindowPd1139Steps = [
  ["PD-1139 BASE 새 창 실시간 버퍼 공유: 두 창 동시 편집·독립 테이블/보기/필터/배율·교차 실행 취소·제목(:1/:2)·창 전환·창 닫기", async (page) => {
    await page.setViewportSize({ width: 1360, height: 900 });
    await page.waitForSelector("#btn-base-new-window");

    // Verify 4 window buttons + icons + linear chevron on BASE toolbar
    const tbInfo = await page.evaluate(() => {
      const ids = ["btn-base-new-window", "btn-base-arrange-all", "btn-base-cascade", "btn-base-switch-windows"];
      return ids.map((id) => {
        const el = document.getElementById(id);
        return {
          id,
          icon: el?.querySelector(".tb-icon-svg svg") !== null,
          label: el?.querySelector(".tb-label")?.textContent?.trim() || "",
          chevron: el?.querySelectorAll(".eo-chevron").length || 0,
        };
      });
    });
    assert.deepEqual(
      tbInfo,
      [
        { id: "btn-base-new-window", icon: true, label: "새 창", chevron: 0 },
        { id: "btn-base-arrange-all", icon: true, label: "모두 정렬", chevron: 0 },
        { id: "btn-base-cascade", icon: true, label: "계단식 배열", chevron: 0 },
        { id: "btn-base-switch-windows", icon: true, label: "창 전환", chevron: 1 },
      ],
      "BASE 도구줄 창 그룹 4종이 참조 구조·아이콘·단일 선형 쉐브론으로 렌더된다",
    );

    // Seed initial BASE data with 2 tables in Window 1
    await page.evaluate(() => {
      window.__CONSORSOFFICE_WINDOW_BRIDGE__.instance.setDocumentName("재고현황.eobase", "BASE");
      const studio = window.__CONSORSOFFICE_BASE_BOARD_HOST__.getBaseStudio();
      const tbl1 = studio.getState().tables[0];
      studio.addRecord({ [tbl1.fields[0].id]: "초기 품목 A" });
      studio.addTable({ name: "창고 목록" });
      document.querySelector(`.base-table-tab[data-table-id="${tbl1.id}"]`)?.click();
    });
    await page.waitForFunction(() => document.querySelectorAll(".base-table-tab").length === 2);

    // Open Window 2 via toolbar 새 창 button
    const [page2] = await Promise.all([
      page.waitForEvent("popup"),
      page.click("#btn-base-new-window"),
    ]);
    try {
      await page2.setViewportSize({ width: 1360, height: 900 });
      await page2.waitForSelector("#btn-base-new-window");
      await page.waitForFunction(() => document.title.includes(":1"));
      await page2.waitForFunction(() => document.title.includes(":2"));

      assert.match(await page.title(), /재고현황\.eobase:1 — ConsorsOffice$/);
      assert.match(await page2.title(), /재고현황\.eobase:2 — ConsorsOffice$/);

      // Independent view in Window 2: switch to Table 2 + open Filter panel + zoom 125%
      const table2Id = await page2.evaluate(() => {
        const s = window.__CONSORSOFFICE_BASE_BOARD_HOST__.getBaseStudio();
        const t2 = s.getState().tables[1].id;
        document.querySelector(`.base-table-tab[data-table-id="${t2}"]`)?.click();
        document.getElementById("btn-base-filter")?.click();
        window.__CONSORSOFFICE_ZOOM__.apply(125);
        return t2;
      });

      // Live cell edit in Window 1 -> syncs into Window 2 without disturbing Window 2's view
      await page.evaluate(() => {
        const s = window.__CONSORSOFFICE_BASE_BOARD_HOST__.getBaseStudio();
        const t1 = s.getState().tables[0];
        s.updateCell(t1.records[0].id, t1.fields[0].id, "창1 실시간 수정");
      });
      await page2.waitForFunction(() => {
        const s = window.__CONSORSOFFICE_BASE_BOARD_HOST__.getBaseStudio();
        const t1 = s.getState().tables[0];
        return t1.records[0]?.values?.[t1.fields[0].id] === "창1 실시간 수정";
      });
      const w2View = await page2.evaluate(() => ({
        activeTableId: window.__CONSORSOFFICE_BASE_BOARD_HOST__.getBaseStudio().getState().activeTableId,
        filterVisible: document.getElementById("base-query-bar")?.hidden === false,
        zoom: document.getElementById("status-zoom-label")?.textContent?.trim(),
      }));
      assert.equal(w2View.activeTableId, table2Id, "창 2의 활성 테이블 탭이 독립 유지된다");
      assert.equal(w2View.filterVisible, true, "창 2의 필터 패널이 독립 유지된다");
      assert.equal(w2View.zoom, "125%", "창 2의 배율이 독립 유지된다");

      // Cross-window Undo from Window 2 reverts Window 1
      await page2.evaluate(() => window.__CONSORSOFFICE_NATIVE_MENU__("edit:undo"));
      await page.waitForFunction(() => {
        const s = window.__CONSORSOFFICE_BASE_BOARD_HOST__.getBaseStudio();
        const t1 = s.getState().tables[0];
        return t1.records[0]?.values?.[t1.fields[0].id] === "초기 품목 A";
      });

      // Cross-window Redo from Window 1 restores Window 2
      await page.evaluate(() => window.__CONSORSOFFICE_NATIVE_MENU__("edit:redo"));
      await page2.waitForFunction(() => {
        const s = window.__CONSORSOFFICE_BASE_BOARD_HOST__.getBaseStudio();
        const t1 = s.getState().tables[0];
        return t1.records[0]?.values?.[t1.fields[0].id] === "창1 실시간 수정";
      });

      // Switch Windows menu opens inside viewport with :1 and :2
      await page2.click("#btn-base-switch-windows");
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
      assert.equal(menuCheck.inViewport, true, "BASE 창 전환 메뉴가 뷰포트 안에 들어온다");
      assert.equal(menuCheck.items.length, 2);
      assert.ok(menuCheck.items.some((i) => i.text === "재고현황.eobase:1"));
      assert.ok(menuCheck.items.some((i) => i.text === "재고현황.eobase:2" && i.checked === "true"));

      // Close Window 2 -> drops :1 on surviving Window 1
      await page2.evaluate(() => window.__CONSORSOFFICE_CLOSE_REQUEST__());
      await page.waitForFunction(() => !document.title.includes(":1"));
      assert.match(await page.title(), /재고현황\.eobase — ConsorsOffice$/);
    } finally {
      if (!page2.isClosed()) await page2.close();
    }
  }],
];

export const boardNewWindowPd1139Steps = [
  ["PD-1139 BOARD 새 창 실시간 버퍼 공유: 두 창 동시 편집·독립 배율/팬/선택·교차 실행 취소·제목(:1/:2)·창 전환·창 닫기", async (page) => {
    await page.setViewportSize({ width: 1360, height: 900 });
    await page.waitForSelector("#btn-board-new-window");

    // Verify 4 window buttons + icons + linear chevron on BOARD toolbar
    const tbInfo = await page.evaluate(() => {
      const ids = ["btn-board-new-window", "btn-board-arrange-all", "btn-board-cascade", "btn-board-switch-windows"];
      return ids.map((id) => {
        const el = document.getElementById(id);
        return {
          id,
          icon: el?.querySelector(".tb-icon-svg svg") !== null,
          label: el?.querySelector(".tb-label")?.textContent?.trim() || "",
          chevron: el?.querySelectorAll(".eo-chevron").length || 0,
        };
      });
    });
    assert.deepEqual(
      tbInfo,
      [
        { id: "btn-board-new-window", icon: true, label: "새 창", chevron: 0 },
        { id: "btn-board-arrange-all", icon: true, label: "모두 정렬", chevron: 0 },
        { id: "btn-board-cascade", icon: true, label: "계단식 배열", chevron: 0 },
        { id: "btn-board-switch-windows", icon: true, label: "창 전환", chevron: 1 },
      ],
      "BOARD 도구줄 창 그룹 4종이 참조 구조·아이콘·단일 선형 쉐브론으로 렌더된다",
    );

    // Seed initial diagram in Window 1
    await page.evaluate(() => {
      window.__CONSORSOFFICE_WINDOW_BRIDGE__.instance.setDocumentName("아키텍처.eoboard", "BOARD");
      const b = window.__CONSORSOFFICE_BASE_BOARD_HOST__.getBoardStudio();
      const a = b.addNode({ kind: "shape", shapeType: "roundRect", x: 100, y: 120, w: 160, h: 84, text: "프런트엔드" });
      const c = b.addNode({ kind: "shape", shapeType: "rect", x: 380, y: 120, w: 160, h: 84, text: "백엔드" });
      b.addConnector({ fromId: a.id, toId: c.id, routing: "orthogonal", label: "RPC" });
    });

    const [page2] = await Promise.all([
      page.waitForEvent("popup"),
      page.click("#btn-board-new-window"),
    ]);
    try {
      await page2.setViewportSize({ width: 1360, height: 900 });
      await page2.waitForSelector("#btn-board-new-window");
      await page.waitForFunction(() => document.title.includes(":1"));
      await page2.waitForFunction(() => document.title.includes(":2"));

      assert.match(await page.title(), /아키텍처\.eoboard:1 — ConsorsOffice$/);
      assert.match(await page2.title(), /아키텍처\.eoboard:2 — ConsorsOffice$/);

      // Independent zoom, pan, and selection in Window 2
      const firstId = await page2.evaluate(() => {
        const b = window.__CONSORSOFFICE_BASE_BOARD_HOST__.getBoardStudio();
        b.setZoom(150);
        b._styleHooks.getMutableState().viewport.panX = 64;
        b._styleHooks.getMutableState().viewport.panY = -28;
        const id = b.getState().nodes[0].id;
        b.selectNode(id);
        return id;
      });

      // Add node in Window 1 -> syncs into Window 2 while preserving Window 2's zoom/pan/selection
      await page.evaluate(() => {
        window.__CONSORSOFFICE_BASE_BOARD_HOST__.getBoardStudio().addNode({
          kind: "text", x: 160, y: 280, w: 200, h: 72, text: "실시간 추가 메모",
        });
      });
      await page2.waitForFunction(() =>
        window.__CONSORSOFFICE_BASE_BOARD_HOST__.getBoardStudio().getState().nodes.length === 3
      );
      const w2Check = await page2.evaluate(() => {
        const b = window.__CONSORSOFFICE_BASE_BOARD_HOST__.getBoardStudio();
        const st = b.getState();
        return {
          zoom: st.viewport.zoom,
          panX: st.viewport.panX,
          panY: st.viewport.panY,
          selId: b._styleHooks.getSelection().node?.id || "",
        };
      });
      assert.equal(w2Check.zoom, 150, "창 2 배율이 독립 유지된다");
      assert.equal(w2Check.panX, 64, "창 2 팬 X가 독립 유지된다");
      assert.equal(w2Check.panY, -28, "창 2 팬 Y가 독립 유지된다");
      assert.equal(w2Check.selId, firstId, "창 2 선택 개체가 유지된다");

      // Cross-window Undo from Window 2 removes added node in BOTH windows while preserving zoom
      await page2.evaluate(() => window.__CONSORSOFFICE_NATIVE_MENU__("edit:undo"));
      await page.waitForFunction(() =>
        window.__CONSORSOFFICE_BASE_BOARD_HOST__.getBoardStudio().getState().nodes.length === 2
      );
      assert.equal(
        await page2.evaluate(() => window.__CONSORSOFFICE_BASE_BOARD_HOST__.getBoardStudio().getState().viewport.zoom),
        150,
        "교차 실행 취소 후에도 창 2 배율이 유지된다",
      );

      // Cross-window Redo from Window 1 restores node in Window 2
      await page.evaluate(() => window.__CONSORSOFFICE_NATIVE_MENU__("edit:redo"));
      await page2.waitForFunction(() =>
        window.__CONSORSOFFICE_BASE_BOARD_HOST__.getBoardStudio().getState().nodes.length === 3
      );

      // Switch Windows menu opens inside viewport with :1 and :2
      await page2.click("#btn-board-switch-windows");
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
      assert.equal(menuCheck.inViewport, true, "BOARD 창 전환 메뉴가 뷰포트 안에 들어온다");
      assert.equal(menuCheck.items.length, 2);
      assert.ok(menuCheck.items.some((i) => i.text === "아키텍처.eoboard:1"));
      assert.ok(menuCheck.items.some((i) => i.text === "아키텍처.eoboard:2" && i.checked === "true"));

      // Close Window 2 -> drops :1 on surviving Window 1
      await page2.evaluate(() => window.__CONSORSOFFICE_CLOSE_REQUEST__());
      await page.waitForFunction(() => !document.title.includes(":1"));
      assert.match(await page.title(), /아키텍처\.eoboard — ConsorsOffice$/);
    } finally {
      if (!page2.isClosed()) await page2.close();
    }
  }],
];
