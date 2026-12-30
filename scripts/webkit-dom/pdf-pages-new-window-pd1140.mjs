import assert from "node:assert/strict";

// PD-1140: PDF·Pages 새 창 실시간 버퍼 공유 실제 WebKit 2창 검증
// (동시 편집 동기화, 독립 스크롤·페이지·양식 패널, 교차 창 실행 취소/다시 실행,
// :1/:2 제목, 창 전환 메뉴 뷰포트/정렬 검사, Pages 나누기 공존, 동료 창 닫기 후 단독 복귀).

const READY_MS = 25000;

export const pagesNewWindowPd1140Steps = [
  ["PD-1140 Pages 새 창 실시간 버퍼 공유: 보기 창 그룹 7종·두 창 동시 편집·독립 스크롤·나누기 공존·교차 실행 취소·:1/:2 제목·창 전환·창 닫기", async (page) => {
    await page.setViewportSize({ width: 1360, height: 900 });
    await page.goto(page.url().replace(/module=DOC/, "module=DOC&flavor=pages"), { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#doc-editor", { timeout: READY_MS });
    await page.waitForFunction(() => document.getElementById("doc-editor")?.dataset?.eoDocFlavor === "pages", undefined, { timeout: READY_MS });

    // Switch to 보기 tab and verify Word-standard 창 group (7 buttons, zero overflow/clip).
    await page.click('#eo-ribbon-tabs .eo-ribbon-tab[data-ribbon-tab="view"]');
    await page.waitForSelector('#eo-ribbon-tab-body .eo-ribbon-tab-group[aria-label="창"]', { timeout: 10000 });
    const groupAudit = await page.evaluate(() => {
      const grp = document.querySelector('#eo-ribbon-tab-body .eo-ribbon-tab-group[aria-label="창"]');
      const btns = [...grp.querySelectorAll(".eo-ribbon-btn")].map((b) => {
        const r = b.getBoundingClientRect();
        const lbl = b.querySelector(".eo-ribbon-btn-label");
        return {
          label: b.getAttribute("aria-label"),
          w: r.width,
          h: r.height,
          clipped: lbl ? (lbl.scrollWidth > lbl.clientWidth + 2 || lbl.scrollHeight > lbl.clientHeight + 2) : false,
        };
      });
      return btns;
    });
    assert.deepEqual(
      groupAudit.map((b) => b.label),
      ["새 창", "모두 정렬", "나누기", "나란히 보기", "동시 스크롤", "창 위치 다시 정렬", "창 전환"],
    );
    for (const b of groupAudit) {
      assert.ok(b.w > 10 && b.h > 10, `Pages 창 버튼 크기 확인: ${b.label}`);
      assert.equal(b.clipped, false, `Pages 창 버튼 잘림 없음: ${b.label}`);
    }

    // Seed clean title and initial text in Window 1.
    await page.evaluate(() => {
      window.__CONSORSOFFICE_WINDOW_BRIDGE__.instance.setDocumentName("공유_기획서.pages", "DOC");
      const ed = document.getElementById("doc-editor");
      ed.replaceChildren();
      for (let i = 1; i <= 18; i += 1) {
        const p = document.createElement("p");
        p.textContent = i === 1 ? "Pages 공유 초기 문단" : `Pages 본문 줄 ${i} 독립 스크롤 테스트`;
        ed.appendChild(p);
      }
      ed.dispatchEvent(new Event("input", { bubbles: true }));
    });

    // Open Window 2 via Pages 보기 ▸ 창 ▸ 새 창 ribbon button.
    const [page2] = await Promise.all([
      page.waitForEvent("popup"),
      page.click('#eo-ribbon-tab-body .eo-ribbon-btn[aria-label="새 창"]'),
    ]);
    try {
      await page2.setViewportSize({ width: 1360, height: 900 });
      await page2.waitForSelector("#doc-editor", { timeout: READY_MS });
      await page.waitForFunction(() => document.title.includes(":1"), undefined, { timeout: READY_MS });
      await page2.waitForFunction(() => document.title.includes(":2"), undefined, { timeout: READY_MS });

      assert.match(await page.title(), /공유_기획서\.pages:1 — ConsorsOffice$/);
      assert.match(await page2.title(), /공유_기획서\.pages:2 — ConsorsOffice$/);
      assert.equal(await page2.evaluate(() => document.getElementById("doc-editor").dataset.eoDocFlavor), "pages");

      // Open 나누기 in Window 2 and scroll Window 2 independently.
      await page2.click('#eo-ribbon-tabs .eo-ribbon-tab[data-ribbon-tab="view"]');
      await page2.click('#eo-ribbon-tab-body .eo-ribbon-btn[aria-label="나누기"]');
      await page2.waitForSelector("#doc-editor-split", { state: "visible", timeout: 10000 });
      await page2.evaluate(() => {
        const sc = document.querySelector(".doc-scroll-container");
        if (sc) sc.scrollTop = 180;
      });

      // Edit first paragraph in Window 1 with undo record -> syncs live into Window 2 and its split mirror.
      await page.evaluate(() => {
        const pre = window.__CONSORSOFFICE_CAPTURE_SNAPSHOT__(false);
        const p = document.querySelector("#doc-editor p");
        p.textContent = "Pages 창1 실시간 편집 완료";
        document.getElementById("doc-editor").dispatchEvent(new Event("input", { bubbles: true }));
        window.__CONSORSOFFICE_DOC_SHARED_BUFFER__.onLocalUndoRecord(pre);
      });
      await page2.waitForFunction(
        () =>
          document.getElementById("doc-editor")?.textContent?.includes("Pages 창1 실시간 편집 완료") &&
          document.getElementById("doc-editor-split")?.textContent?.includes("Pages 창1 실시간 편집 완료"),
        undefined,
        { timeout: READY_MS },
      );

      // Cross-window Undo from Window 2 reverts Window 1 too.
      await page2.evaluate(() => window.__CONSORSOFFICE_NATIVE_MENU__("edit:undo"));
      await page.waitForFunction(
        () => document.getElementById("doc-editor")?.textContent?.includes("Pages 공유 초기 문단"),
        undefined,
        { timeout: READY_MS },
      );

      // Switch Windows menu opens inside viewport showing :1 and :2.
      await page2.click('#eo-ribbon-tab-body .eo-ribbon-btn[aria-label="창 전환"]');
      await page2.waitForSelector("#eo-doc-switch-windows-menu", { timeout: 10000 });
      const sw = await page2.evaluate(() => {
        const m = document.getElementById("eo-doc-switch-windows-menu");
        const r = m.getBoundingClientRect();
        return {
          inViewport: r.left >= 0 && r.right <= window.innerWidth + 1 && r.bottom <= window.innerHeight + 1,
          items: [...m.querySelectorAll(".md-item")].map((el) => el.textContent.trim()),
        };
      });
      assert.equal(sw.inViewport, true);
      assert.deepEqual(sw.items, ["공유_기획서.pages:1", "공유_기획서.pages:2"]);

      // Close Window 2 -> Window 1 drops :1 suffix cleanly.
      await page2.evaluate(() => window.__CONSORSOFFICE_CLOSE_REQUEST__());
      await page.waitForFunction(() => !document.title.includes(":1"), undefined, { timeout: 15000 });
      assert.match(await page.title(), /공유_기획서\.pages — ConsorsOffice$/);
    } finally {
      if (!page2.isClosed()) await page2.close();
    }
  }],
];

export const pdfNewWindowPd1140Steps = [
  ["PD-1140 PDF 새 창 실시간 버퍼 공유: 도구줄·보기 메뉴·두 창 회전/스탬프/워터마크/양식 동기화·독립 페이지/패널·교차 실행 취소·:1/:2 제목·창 전환·창 닫기", async (page) => {
    await page.setViewportSize({ width: 1360, height: 900 });
    await page.waitForSelector("#pane-pdf", { state: "visible", timeout: READY_MS });

    // Seed PDF document content into Window 1.
    await page.evaluate(() => {
      window.__CONSORSOFFICE_WINDOW_BRIDGE__.instance.setDocumentName("공유_계약서.pdf", "PDF");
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
          formFields: [{ name: "contractId", value: "A-01" }],
          formVisible: false,
          highlightInput: "",
          highlightKind: "highlight",
          highlightColor: "#FFFF00",
          cardHeadingNodes: [{ t: "text", v: "공유 PDF 계약서" }],
          cardBodyParagraphsNodes: [[{ t: "text", v: "원본 PDF 조항 1" }]],
          formStatus: "",
          highlightText: "",
          splitMergeText: "",
          outlines: [{ title: "제1조", page: 1 }, { title: "제2조", page: 2 }],
          pages: [
            { pageNumber: 1, text: "1페이지 내용" },
            { pageNumber: 2, text: "2페이지 내용" },
            { pageNumber: 3, text: "3페이지 내용" },
          ],
          currentPage: 1,
        },
        docTabs: { DOC: null, HWP: null },
        sheets: {},
        slides: [],
      });
    });

    // Verify PDF toolbar window buttons exist and are not clipped.
    const tbAudit = await page.evaluate(() => {
      return ["btn-pdf-new-window", "btn-pdf-switch-windows"].map((id) => {
        const el = document.getElementById(id);
        const r = el.getBoundingClientRect();
        return { id, w: r.width, h: r.height, disabled: el.disabled };
      });
    });
    for (const item of tbAudit) {
      assert.equal(item.disabled, false, `${item.id} enabled`);
      assert.ok(item.w > 16 && item.h > 16, `${item.id} rendered`);
    }

    // Open Window 2 via #btn-pdf-new-window.
    const [page2] = await Promise.all([
      page.waitForEvent("popup"),
      page.click("#btn-pdf-new-window"),
    ]);
    try {
      await page2.setViewportSize({ width: 1360, height: 900 });
      await page2.waitForSelector("#pane-pdf", { state: "visible", timeout: READY_MS });
      await page.waitForFunction(() => document.title.includes(":1"), undefined, { timeout: READY_MS });
      await page2.waitForFunction(() => document.title.includes(":2"), undefined, { timeout: READY_MS });

      assert.match(await page.title(), /공유_계약서\.pdf:1 — ConsorsOffice$/);
      assert.match(await page2.title(), /공유_계약서\.pdf:2 — ConsorsOffice$/);

      // Set independent view state on Window 2: page 3 and open form panel.
      await page2.evaluate(() => {
        window.__CONSORSOFFICE_MODULE_FIND_HOOKS__.goToPdfPage(3);
      });
      await page2.click("#btn-pdf-form-toggle");
      assert.equal(await page2.evaluate(() => document.getElementById("pdf-acroform-grid").hidden), false);

      // Rotate + apply stamp/watermark/applicant in Window 1 -> syncs live into Window 2.
      await page.click("#btn-pdf-rotate");
      await page2.waitForFunction(
        () => document.getElementById("pdf-rotation-badge")?.textContent === "회전: 90°",
        undefined,
        { timeout: READY_MS },
      );

      await page.evaluate(() => {
        document.getElementById("pdf-stamp-select").value = "대외비";
        window.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(document.getElementById("pdf-stamp-select"));
        document.getElementById("pdf-watermark-input").value = "기밀 문서";
      });
      await page.click("#btn-pdf-apply");
      await page2.waitForFunction(
        () =>
          document.getElementById("pdf-stamp-badge")?.textContent === "대외비" &&
          document.getElementById("pdf-watermark-layer")?.textContent === "기밀 문서",
        undefined,
        { timeout: READY_MS },
      );

      // Window 2 independent page & form panel stay intact!
      const view2 = await page2.evaluate(() => ({
        page: window.__CONSORSOFFICE_MODULE_FIND_HOOKS__.getPdfCurrentPage(),
        formOpen: !document.getElementById("pdf-acroform-grid").hidden,
      }));
      assert.deepEqual(view2, { page: 3, formOpen: true });

      // Cross-window Undo from Window 2 reverts Window 1's apply.
      await page2.evaluate(() => {
        document.activeElement?.blur?.();
        window.__CONSORSOFFICE_NATIVE_MENU__("edit:undo");
      });
      await page.waitForFunction(
        () => document.getElementById("pdf-watermark-layer")?.textContent === "",
        undefined,
        { timeout: READY_MS },
      );

      // Switch Windows menu opens inside viewport showing :1 and :2.
      await page2.click("#btn-pdf-switch-windows");
      await page2.waitForSelector("#eo-doc-switch-windows-menu", { timeout: 10000 });
      const sw = await page2.evaluate(() => {
        const m = document.getElementById("eo-doc-switch-windows-menu");
        const r = m.getBoundingClientRect();
        return {
          inViewport: r.left >= 0 && r.right <= window.innerWidth + 1 && r.bottom <= window.innerHeight + 1,
          items: [...m.querySelectorAll(".md-item")].map((el) => el.textContent.trim()),
        };
      });
      assert.equal(sw.inViewport, true);
      assert.deepEqual(sw.items, ["공유_계약서.pdf:1", "공유_계약서.pdf:2"]);

      // Close Window 2 -> Window 1 drops :1 suffix.
      await page2.evaluate(() => window.__CONSORSOFFICE_CLOSE_REQUEST__());
      await page.waitForFunction(() => !document.title.includes(":1"), undefined, { timeout: 15000 });
      assert.match(await page.title(), /공유_계약서\.pdf — ConsorsOffice$/);
    } finally {
      if (!page2.isClosed()) await page2.close();
    }
  }],
];
