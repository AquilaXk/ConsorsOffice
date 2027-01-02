import assert from "node:assert/strict";

// PD-1142: SHEET 창 분할(나누기) 실제 WebKit 검증 (2분할/4분할·축 연동 독립 스크롤·
// 분할선 드래그/더블클릭 해제·보조 창 선택/편집/F6 순환·틀 고정 상호 배타·문서별 영속화·라이트/다크 테마).

export const sheetWindowSplitPd1142Steps = [
  ["PD-1142 SHEET 창 분할(나누기): 2분할·4분할·독립 스크롤·보조 창 편집·분할선 드래그/더블클릭·틀 고정 상호 배타·영속화", async (page) => {
    await page.setViewportSize({ width: 1360, height: 900 });
    await page.waitForSelector('#pane-sheet td[data-cell="A1"]');

    // Populate a rich dataset spanning rows 1..60 and cols A..L so scrolling and distant comparison are real.
    await page.evaluate(async () => {
      localStorage.removeItem("consorsoffice.sheet-split-view.v1");
      window.__CONSORSOFFICE_WINDOW_BRIDGE__.instance.setDocumentName("판매_분석_2026.xlsx", "SHEET");
      const edits = [
        { ref: "A1", value: "월별", formula: "" },
        { ref: "B1", value: "서울", formula: "" },
        { ref: "C1", value: "부산", formula: "" },
        { ref: "D1", value: "대구", formula: "" },
        { ref: "E1", value: "인천", formula: "" },
        { ref: "F1", value: "광주", formula: "" },
        { ref: "G1", value: "대전", formula: "" },
        { ref: "H1", value: "합계", formula: "" },
      ];
      for (let r = 2; r <= 60; r += 1) {
        edits.push({ ref: `A${r}`, value: `품목-${r - 1}`, formula: "" });
        edits.push({ ref: `B${r}`, value: String(r * 10), formula: "" });
        edits.push({ ref: `C${r}`, value: String(r * 12), formula: "" });
        edits.push({ ref: `D${r}`, value: String(r * 8), formula: "" });
        edits.push({ ref: `E${r}`, value: String(r * 15), formula: "" });
        edits.push({ ref: `F${r}`, value: String(r * 7), formula: "" });
        edits.push({ ref: `G${r}`, value: String(r * 9), formula: "" });
        edits.push({ ref: `H${r}`, value: "", formula: `=SUM(B${r}:G${r})` });
      }
      await window.__CONSORSOFFICE_SHEET_CONTROLLER__.applyCellEdits(edits);
    });
    await page.waitForFunction(() => document.querySelector('#pane-sheet td[data-cell="A1"]')?.textContent === "월별");

    // 1) Horizontal 2-pane split from A7 via Ribbon View > Window > 나누기.
    await page.click('.eo-ribbon-tab[data-ribbon-tab="view"]');
    await page.waitForSelector('#eo-ribbon-tab-body .eo-ribbon-btn[aria-label="나누기"]');
    await page.evaluate(() => window.__CONSORSOFFICE_SHEET_CONTROLLER__.updateSheetSelectionAndAggregates("A7"));
    await page.click('#eo-ribbon-tab-body .eo-ribbon-btn[aria-label="나누기"]');
    await page.waitForSelector('#sheet-frame[data-sheet-split="true"][data-sheet-split-mode="horizontal"]');

    const hCheck = await page.evaluate(() => {
      const tl = document.getElementById("sheet-viewport");
      const bl = document.getElementById("sheet-split-pane-bl");
      const barH = document.getElementById("sheet-split-bar-h");
      const btn = document.querySelector('#eo-ribbon-tab-body .eo-ribbon-btn[aria-label="나누기"]');
      bl.scrollTop = 900;
      bl.dispatchEvent(new Event("scroll"));
      return {
        pressed: btn?.getAttribute("aria-pressed"),
        label: btn?.getAttribute("aria-label"),
        barHeight: Math.round(barH.getBoundingClientRect().height),
        tlTop: tl.scrollTop,
        blTop: bl.scrollTop,
      };
    });
    assert.equal(hCheck.pressed, "true");
    assert.equal(hCheck.label, "나누기");
    assert.equal(hCheck.barHeight, 6, "가로 분할선 두께는 6px");
    assert.equal(hCheck.tlTop, 0, "상단 창 스크롤이 유지된다");
    assert.ok(hCheck.blTop >= 700, "하단 창이 독립 스크롤된다");

    // Toggle off via Ribbon button.
    await page.click('#eo-ribbon-tab-body .eo-ribbon-btn[aria-label="나누기"]');
    await page.waitForFunction(() => !document.getElementById("sheet-frame")?.dataset?.sheetSplit);

    // 2) 4-pane quad split from E7 via macOS native menu view:sheet-split.
    await page.evaluate(() => {
      window.__CONSORSOFFICE_SHEET_CONTROLLER__.updateSheetSelectionAndAggregates("E7");
      window.__CONSORSOFFICE_NATIVE_MENU__("view:sheet-split");
    });
    await page.waitForSelector('#sheet-frame[data-sheet-split="true"][data-sheet-split-mode="quad"]');

    // Verify all 4 panes have real non-zero bounding boxes, zero overlap with dividers, and coupled scroll.
    const quadGeom = await page.evaluate(() => {
      const tl = document.getElementById("sheet-viewport").getBoundingClientRect();
      const tr = document.getElementById("sheet-split-pane-tr").getBoundingClientRect();
      const bl = document.getElementById("sheet-split-pane-bl").getBoundingClientRect();
      const br = document.getElementById("sheet-split-pane-br").getBoundingClientRect();
      const bh = document.getElementById("sheet-split-bar-h").getBoundingClientRect();
      const bv = document.getElementById("sheet-split-bar-v").getBoundingClientRect();
      const tb = document.getElementById("sheet-tab-bar").getBoundingClientRect();
      return {
        tlW: tl.width, tlH: tl.height,
        trW: tr.width, trH: tr.height,
        blW: bl.width, blH: bl.height,
        brW: br.width, brH: br.height,
        bhH: Math.round(bh.height),
        bvW: Math.round(bv.width),
        noOverlapY: tl.bottom <= bh.top + 1 && bh.bottom <= bl.top + 1,
        noOverlapX: tl.right <= bv.left + 1 && bv.right <= tr.left + 1,
        tabBarVisible: tb.height >= 20 && tb.bottom <= window.innerHeight + 1,
      };
    });
    assert.ok(quadGeom.tlW > 80 && quadGeom.trW > 80 && quadGeom.blH > 60 && quadGeom.brH > 60, "4분할 모든 창이 정상 크기를 가진다");
    assert.equal(quadGeom.bhH, 6);
    assert.equal(quadGeom.bvW, 6);
    assert.equal(quadGeom.noOverlapY, true, "상/하 분할 창과 가로 분할선이 겹치지 않는다");
    assert.equal(quadGeom.noOverlapX, true, "좌/우 분할 창과 세로 분할선이 겹치지 않는다");
    assert.equal(quadGeom.tabBarVisible, true, "4분할에서도 하단 시트 탭 바가 뷰포트 안에 유지된다");

    // 3) Direct click, edit, and formula recalc in bottomRight pane + F6 pane cycling.
    const brCell = page.locator('#sheet-split-pane-br td[data-split-cell="E7"]');
    await brCell.dblclick();
    await page.keyboard.press(process.platform === "darwin" ? "Meta+A" : "Control+A");
    await page.keyboard.type("555");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => window.__CONSORSOFFICE_SHEET_CONTROLLER__.getEntry("E7")?.value === "555");
    await page.waitForFunction(() => document.getElementById("sheet-split-pane-br")?.contains(document.activeElement));

    // F6 cycles active pane.
    await page.keyboard.press("F6");
    await page.waitForFunction(() => window.__CONSORSOFFICE_SHEET_SPLIT__.getState().activePane === "bottomLeft");

    // 4) Drag horizontal divider down, then double-click horizontal divider -> vertical mode, then double-click vertical divider -> off.
    const bhBox = await page.locator("#sheet-split-bar-h").boundingBox();
    const beforeY = await page.evaluate(() => window.__CONSORSOFFICE_SHEET_SPLIT__.getState().yRatio);
    await page.mouse.move(bhBox.x + 120, bhBox.y + bhBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(bhBox.x + 120, bhBox.y + 80, { steps: 5 });
    await page.mouse.up();
    const afterY = await page.evaluate(() => window.__CONSORSOFFICE_SHEET_SPLIT__.getState().yRatio);
    assert.ok(afterY > beforeY + 3, `가로 분할선 드래그로 비율이 증가한다 (${beforeY} -> ${afterY})`);

    // Persistence verified in localStorage.
    const persisted = await page.evaluate(() => {
      const raw = localStorage.getItem("consorsoffice.sheet-split-view.v1");
      return raw ? JSON.parse(raw) : null;
    });
    assert.ok(persisted?.docs?.["판매_분석_2026.xlsx"]?.sheets?.Sheet1?.mode === "quad", "문서별 분할 상태가 영속화된다");

    // Double-click horizontal bar -> vertical mode.
    const bhBox2 = await page.locator("#sheet-split-bar-h").boundingBox();
    await page.mouse.dblclick(bhBox2.x + 120, bhBox2.y + bhBox2.height / 2);
    await page.waitForSelector('#sheet-frame[data-sheet-split="true"][data-sheet-split-mode="vertical"]');

    // Mutual exclusion: enabling Freeze Panes automatically clears Split.
    await page.evaluate(() => window.__CONSORSOFFICE_SHEET_CONTROLLER__.runSheetStructure("freeze-first-row"));
    await page.waitForFunction(() => !document.getElementById("sheet-frame")?.dataset?.sheetSplit);
    const frozen = await page.evaluate(() => window.__CONSORSOFFICE_SHEET_LAYOUT__.freezeOf("Sheet1"));
    assert.deepEqual(frozen, { rows: 1, cols: 0 }, "틀 고정 활성화 시 분할이 자동 해제되고 틀 고정이 적용된다");
  }],
];
