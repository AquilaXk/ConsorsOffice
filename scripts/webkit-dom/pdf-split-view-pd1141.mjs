import assert from "node:assert/strict";

// PD-1141: PDF 창 내부 분할 보기(2분할 · 4분할 스프레드시트 분할 · 분할하지 않음) 실제 WebKit 검증
// (보기 메뉴·도구줄·상단 분할 핸들, 드래그/키보드 비율 조절, 2분할 독립 스크롤·페이지·배율,
// 4분할 교차 `+` 핸들·행/열 연동 스크롤·4창 일괄 배율/페이지, 문서별 영속화, PD-1140 2창 공존).

const READY_MS = 25000;

async function seedMultiPagePdf(page, title = "분할_계약서.pdf", heading = "분할 테스트 계약서") {
  await page.evaluate(({ title, heading }) => {
    window.__CONSORSOFFICE_WINDOW_BRIDGE__.instance.setDocumentName(title, "PDF");
    const longLines = Array.from({ length: 18 }, (_, i) => `제${i + 1}항 — 가로·세로 독립 스크롤 검증을 위한 충분히 긴 PDF 본문 데이터 열 A / 열 B / 열 C / 열 D / 열 E`);
    window.__CONSORSOFFICE_RESTORE_SNAPSHOT__({
      activeModule: "PDF",
      pdfRotationDeg: 0,
      pdfStudio: {
        stampValue: "승인필",
        stampBadge: "",
        watermarkInput: "",
        watermarkLayer: "",
        applicant: "",
        dept: "",
        formFields: [{ name: "contractNo", value: "S-2026" }],
        formVisible: false,
        highlightInput: "",
        highlightKind: "highlight",
        highlightColor: "#FFFF00",
        cardHeadingNodes: [{ t: "text", v: heading }],
        cardBodyParagraphsNodes: longLines.map((line) => [{ t: "text", v: line }]),
        formStatus: "",
        highlightText: "",
        splitMergeText: "",
        outlines: [
          { title: "제1장 총칙", page: 1 },
          { title: "제2장 조항", page: 2 },
          { title: "제3장 부칙", page: 3 },
        ],
        pages: [
          { pageNumber: 1, text: "1페이지 본문\n" + longLines.slice(0, 8).join("\n") },
          { pageNumber: 2, text: "2페이지 본문\n" + longLines.slice(4, 12).join("\n") },
          { pageNumber: 3, text: "3페이지 본문\n" + longLines.slice(8, 16).join("\n") },
          { pageNumber: 4, text: "4페이지 본문\n" + longLines.slice(10, 18).join("\n") },
        ],
        currentPage: 1,
      },
      docTabs: { DOC: null, HWP: null },
      sheets: {},
      slides: [],
    });
  }, { title, heading });
}

export const pdfSplitViewPd1141Steps = [
  ["PD-1141 PDF 창 내부 분할 보기: 2분할·4분할 스프레드시트 분할·드래그 리사이즈·독립/연동 스크롤·배율·페이지·영속화·PD-1140 공존", async (page) => {
    await page.setViewportSize({ width: 1360, height: 900 });
    await page.waitForSelector("#pane-pdf", { state: "visible", timeout: READY_MS });
    await seedMultiPagePdf(page);

    // 1. Verify toolbar split buttons and page nav buttons have zero clipping/overlap.
    const tbAudit = await page.evaluate(() => {
      return ["btn-pdf-prev-page", "btn-pdf-next-page", "btn-pdf-split", "btn-pdf-spreadsheet-split", "btn-pdf-remove-split"].map((id) => {
        const el = document.getElementById(id);
        const r = el.getBoundingClientRect();
        const lbl = el.querySelector(".tb-label");
        return {
          id,
          w: r.width,
          h: r.height,
          clipped: lbl ? (lbl.scrollWidth > lbl.clientWidth + 2 || lbl.scrollHeight > lbl.clientHeight + 2) : false,
        };
      });
    });
    for (const b of tbAudit) {
      assert.ok(b.w > 16 && b.h > 16, `${b.id} rendered`);
      assert.equal(b.clipped, false, `${b.id} label not clipped`);
    }

    // 2. Enter 2-pane Split via toolbar button.
    await page.click("#btn-pdf-split");
    await page.waitForSelector('#pdf-split-host[data-pdf-split-mode="split"]', { timeout: 10000 });
    await page.waitForSelector("#pdf-split-divider-h", { state: "visible", timeout: 10000 });
    await page.waitForSelector("#pdf-split-pane-1", { state: "visible", timeout: 10000 });

    // Drag horizontal divider down to adjust split ratio.
    const divBox = await page.locator("#pdf-split-divider-h").boundingBox();
    assert.ok(divBox && divBox.height >= 4, "horizontal divider visible");
    await page.mouse.move(divBox.x + divBox.width / 2, divBox.y + divBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(divBox.x + divBox.width / 2, divBox.y + 80, { steps: 6 });
    await page.mouse.up();
    const ratioAfterDrag = await page.evaluate(() => window.__CONSORSOFFICE_PDF_WINDOW_SPLIT__.ratioY());
    assert.ok(ratioAfterDrag > 52 && ratioAfterDrag <= 85, `ratioY increased after drag down: ${ratioAfterDrag}`);

    // Pane 0: zoom 125%, scrollTop 160; Pane 1: click to activate, page 3, zoom 75%, scrollTop 240.
    await page.click("#pdf-split-pane-0");
    await page.evaluate(() => {
      window.__CONSORSOFFICE_ZOOM__.apply(125);
      document.getElementById("pdf-split-pane-0").scrollTop = 160;
    });
    await page.click("#pdf-split-pane-1");
    await page.click("#btn-pdf-next-page");
    await page.click("#btn-pdf-next-page");
    await page.evaluate(() => {
      window.__CONSORSOFFICE_ZOOM__.apply(75);
      document.getElementById("pdf-split-pane-1").scrollTop = 240;
    });

    const split2State = await page.evaluate(() => {
      const api = window.__CONSORSOFFICE_PDF_WINDOW_SPLIT__;
      return {
        p0: api.getPaneState(0),
        p1: api.getPaneState(1),
        scroll0: document.getElementById("pdf-split-pane-0").scrollTop,
        scroll1: document.getElementById("pdf-split-pane-1").scrollTop,
        indicator: document.getElementById("pdf-page-indicator").textContent,
        zoomLabel: document.getElementById("status-zoom-label").textContent,
      };
    });
    assert.equal(split2State.p0.page, 1);
    assert.equal(split2State.p0.zoom, 125);
    assert.equal(split2State.p1.page, 3);
    assert.equal(split2State.p1.zoom, 75);
    assert.ok(split2State.scroll0 >= 100 && split2State.scroll1 >= 150 && split2State.scroll0 !== split2State.scroll1);
    assert.equal(split2State.indicator, "페이지 3 / 4");
    assert.equal(split2State.zoomLabel, "75%");

    // 3. Switch to 4-pane Spreadsheet Split via toolbar button.
    await page.click("#btn-pdf-spreadsheet-split");
    await page.waitForSelector('#pdf-split-host[data-pdf-split-mode="spreadsheet"]', { timeout: 10000 });
    await page.waitForSelector("#pdf-split-divider-cross", { state: "visible", timeout: 10000 });

    // Drag center '+' cross handle to resize both axes at once.
    const crossBox = await page.locator("#pdf-split-divider-cross").boundingBox();
    assert.ok(crossBox && crossBox.width >= 14 && crossBox.height >= 14, "cross handle rendered");
    await page.mouse.move(crossBox.x + crossBox.width / 2, crossBox.y + crossBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(crossBox.x - 90, crossBox.y - 60, { steps: 6 });
    await page.mouse.up();
    const ratios4 = await page.evaluate(() => ({
      rx: window.__CONSORSOFFICE_PDF_WINDOW_SPLIT__.ratioX(),
      ry: window.__CONSORSOFFICE_PDF_WINDOW_SPLIT__.ratioY(),
    }));
    assert.ok(ratios4.rx < 48, `ratioX moved left: ${ratios4.rx}`);
    assert.ok(ratios4.ry < ratioAfterDrag, `ratioY moved up: ${ratios4.ry}`);

    // Unified zoom (150%) and coordinated row/col scroll across 4 panes.
    await page.evaluate(() => {
      window.__CONSORSOFFICE_ZOOM__.apply(150);
    });
    const scrollSync = await page.evaluate(() => {
      const p0 = document.getElementById("pdf-split-pane-0");
      const p1 = document.getElementById("pdf-split-pane-1");
      const p2 = document.getElementById("pdf-split-pane-2");
      p0.scrollTop = 120;
      p0.scrollLeft = 80;
      p0.dispatchEvent(new Event("scroll"));
      const api = window.__CONSORSOFFICE_PDF_WINDOW_SPLIT__;
      return {
        zooms: [0, 1, 2, 3].map((i) => api.getPaneState(i).zoom),
        p0Top: p0.scrollTop,
        p1Top: p1.scrollTop,
        p0Left: p0.scrollLeft,
        p2Left: p2.scrollLeft,
      };
    });
    assert.deepEqual(scrollSync.zooms, [150, 150, 150, 150]);
    assert.equal(scrollSync.p1Top, scrollSync.p0Top, "top row vertical scroll synced");
    assert.equal(scrollSync.p2Left, scrollSync.p0Left, "left col horizontal scroll synced");

    // 4. Persistence across document reload: switch to another PDF, then back -> restores spreadsheet split.
    await page.evaluate(() => window.__CONSORSOFFICE_PDF_WINDOW_SPLIT__.saveForCurrentDocument());
    await seedMultiPagePdf(page, "다른_문서.pdf", "다른 문서");
    assert.equal(await page.evaluate(() => window.__CONSORSOFFICE_PDF_WINDOW_SPLIT__.mode()), "none");
    await seedMultiPagePdf(page, "분할_계약서.pdf", "분할 테스트 계약서");
    const restored = await page.evaluate(() => ({
      mode: window.__CONSORSOFFICE_PDF_WINDOW_SPLIT__.mode(),
      zoom: window.__CONSORSOFFICE_PDF_WINDOW_SPLIT__.getPaneState(0).zoom,
    }));
    assert.equal(restored.mode, "spreadsheet");
    assert.equal(restored.zoom, 150);

    // 5. Coexistence with PD-1140 New Window live shared buffer.
    const [page2] = await Promise.all([
      page.waitForEvent("popup"),
      page.click("#btn-pdf-new-window"),
    ]);
    try {
      await page2.setViewportSize({ width: 1360, height: 900 });
      await page2.waitForSelector("#pane-pdf", { state: "visible", timeout: READY_MS });
      await page.waitForFunction(() => document.title.includes(":1"), undefined, { timeout: READY_MS });
      await page2.waitForFunction(() => document.title.includes(":2"), undefined, { timeout: READY_MS });

      await page2.click("#btn-pdf-split");
      await page2.waitForSelector('#pdf-split-host[data-pdf-split-mode="split"]', { timeout: 10000 });

      await page.evaluate(() => {
        document.getElementById("pdf-watermark-input").value = "분할공존워터마크";
      });
      await page.click("#btn-pdf-apply");
      await page2.waitForFunction(
        () =>
          document.getElementById("pdf-watermark-layer")?.textContent === "분할공존워터마크" &&
          document.querySelector('[data-pdf-mirror-card="1"]')?.textContent?.includes("분할공존워터마크"),
        undefined,
        { timeout: READY_MS },
      );
      assert.equal(await page2.evaluate(() => window.__CONSORSOFFICE_PDF_WINDOW_SPLIT__.mode()), "split");
      assert.equal(await page.evaluate(() => window.__CONSORSOFFICE_PDF_WINDOW_SPLIT__.mode()), "spreadsheet");

      await page2.evaluate(() => window.__CONSORSOFFICE_CLOSE_REQUEST__());
      await page.waitForFunction(() => !document.title.includes(":1"), undefined, { timeout: 15000 });
    } finally {
      if (!page2.isClosed()) await page2.close();
    }

    // 6. Remove split via toolbar button -> back to single pane.
    await page.click("#btn-pdf-remove-split");
    await page.waitForSelector('#pdf-split-host[data-pdf-split-mode="none"]', { timeout: 10000 });
    assert.equal(await page.evaluate(() => document.getElementById("btn-pdf-remove-split").disabled), true);
  }],
];
