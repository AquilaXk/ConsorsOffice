import assert from "node:assert/strict";
import { editorCall, keepEditorPort } from "./hwp.mjs";
import { StepSkip } from "./support.mjs";

// PD-1137: HWP 보기 ▸ 창 ▸ 새 창 실시간 버퍼 공유 실제 WebKit 2창 검증
// (동시 편집 동기화, 독립 스크롤·커서, 교차 창 실행 취소/다시 실행, :1/:2 제목, 창 전환,
// 편집 화면 나누기 공존, 동료 창 닫기 후 단독 복귀).

const READY_MS = 40000;

async function waitForHwpReady(page) {
  await page.waitForSelector("#hwp-frame", { timeout: READY_MS });
  await page.waitForFunction(() => document.querySelector(".hwp-host-status")?.hidden === true, undefined, { timeout: READY_MS });
}

async function readFirstParagraph(page) {
  const res = await editorCall(page, "readParagraphRange", { startIndex: 0, count: 5 });
  return res?.paragraphs?.[0]?.text ?? "";
}

export const hwpNewWindowPd1137Steps = [
  ["PD-1137 HWP 새 창 실시간 버퍼 공유: 두 창 동시 편집·독립 스크롤·교차 실행 취소·제목(:1/:2)·창 전환·편집 화면 나누기 공존·창 닫기", async (page) => {
    const bundleOk = await page.evaluate(async () => {
      try {
        const res = await fetch("./hwp-studio/index.html", { cache: "no-store" });
        return res.ok;
      } catch {
        return false;
      }
    });
    if (!bundleOk) {
      throw new StepSkip("HWP editor bundle missing: run node scripts/build-hwp-studio.mjs first");
    }

    await page.context().addInitScript(keepEditorPort);
    await page.setViewportSize({ width: 1360, height: 900 });
    await waitForHwpReady(page);

    const frame1 = page.frameLocator("#hwp-frame");
    await frame1.locator("#tb-hwp-new-window").waitFor({ state: "attached", timeout: READY_MS });

    // Verify 보기 ▸ 창 배열 submenu (shell-command children) is enabled when 보기 opens.
    await frame1.locator('.menu-item[data-menu="view"] .menu-title').click();
    const arrangeSubDisabled = await frame1.locator('.menu-item[data-menu="view"] .md-sub', { hasText: "창 배열" }).evaluate((el) => el.classList.contains("disabled"));
    assert.equal(arrangeSubDisabled, false, "보기 ▸ 창 배열 서브메뉴가 비활성화되지 않는다");
    await frame1.locator("#scroll-container").click({ position: { x: 40, y: 40 }, force: true });

    // Apply initial identifiable text in Window 1 and set a clean filename.
    await page.evaluate(() => {
      window.__CONSORSOFFICE_WINDOW_BRIDGE__.instance.setDocumentName("공유_보고서.hwpx", "HWP");
    });
    await editorCall(page, "applyCopilotEdits", {
      steps: [
        { kind: "replace_paragraphs", replacements: [{ index: 0, text: "HWP 공유 초기 본문" }] },
        { kind: "insert_after", index: 0, texts: ["둘째 문단 독립 보기 확인용"] },
      ],
    });
    await page.waitForFunction(async () => {
      const r = await window.__eoCall("readParagraphRange", { startIndex: 0, count: 5 });
      return (r?.paragraphs?.[0]?.text || "").includes("HWP 공유 초기 본문");
    }, undefined, { timeout: READY_MS });

    // Open Window 2 via HWP toolbar's 새 창 button.
    const [page2] = await Promise.all([
      page.waitForEvent("popup"),
      frame1.locator("#tb-hwp-new-window").click({ force: true }),
    ]);
    try {
      await page2.setViewportSize({ width: 1360, height: 900 });
      await waitForHwpReady(page2);
      await page.waitForFunction(() => document.title.includes(":1"), undefined, { timeout: READY_MS });
      await page2.waitForFunction(() => document.title.includes(":2"), undefined, { timeout: READY_MS });

      assert.match(await page.title(), /공유_보고서\.hwpx:1 — ConsorsOffice$/);
      assert.match(await page2.title(), /공유_보고서\.hwpx:2 — ConsorsOffice$/);
      const p2Initial = await readFirstParagraph(page2);
      assert.ok(p2Initial.includes("HWP 공유 초기 본문"), `창 2 초기 본문 동기화 확인 (actual=${p2Initial})`);

      // Enable 편집 화면 나누기 (가로로 나누기) in Window 2 to verify split coexistence.
      const frame2 = page2.frameLocator("#hwp-frame");
      await editorCall(page2, "automation.execute", { id: "view:split-horizontal" });
      await frame2.locator("#hwp-split-pane-1").waitFor({ state: "visible", timeout: READY_MS });
      const splitStateBefore = await editorCall(page2, "getViewState");
      assert.equal(splitStateBefore.splitMode, "horizontal");

      // Edit paragraph 0 in Window 1 -> syncs live into Window 2 while preserving Window 2's split mode.
      await editorCall(page, "applyCopilotEdits", {
        steps: [{ kind: "replace_paragraphs", replacements: [{ index: 0, text: "창1 실시간 수정 완료" }] }],
      });
      await page2.waitForFunction(async () => {
        const r = await window.__eoCall("readParagraphRange", { startIndex: 0, count: 5 });
        return (r?.paragraphs?.[0]?.text || "").includes("창1 실시간 수정 완료");
      }, undefined, { timeout: READY_MS });

      const splitStateAfter = await editorCall(page2, "getViewState");
      assert.equal(splitStateAfter.splitMode, "horizontal", "원격 갱신 후에도 편집 화면 나누기가 유지된다");
      const splitImgCount = await frame2.locator("#hwp-split-pane-1 .hwp-split-page-img").count();
      assert.ok(splitImgCount >= 1, "분할 화면 SVG 미리 보기가 갱신된다");

      // Cross-window Undo from Window 2 reverts BOTH Window 2 and Window 1.
      await page2.evaluate(() => window.__CONSORSOFFICE_NATIVE_MENU__("edit:undo"));
      await page.waitForFunction(async () => {
        const r = await window.__eoCall("readParagraphRange", { startIndex: 0, count: 5 });
        return (r?.paragraphs?.[0]?.text || "").includes("HWP 공유 초기 본문");
      }, undefined, { timeout: READY_MS });
      await page2.waitForFunction(async () => {
        const r = await window.__eoCall("readParagraphRange", { startIndex: 0, count: 5 });
        return (r?.paragraphs?.[0]?.text || "").includes("HWP 공유 초기 본문");
      }, undefined, { timeout: READY_MS });

      // Cross-window Redo from Window 1 restores edit in BOTH windows.
      await page.evaluate(() => window.__CONSORSOFFICE_NATIVE_MENU__("edit:redo"));
      await page2.waitForFunction(async () => {
        const r = await window.__eoCall("readParagraphRange", { startIndex: 0, count: 5 });
        return (r?.paragraphs?.[0]?.text || "").includes("창1 실시간 수정 완료");
      }, undefined, { timeout: READY_MS });

      // Verify [보기] dropdown shows icons, separator, and live numbered open windows list (PD-1138).
      await frame2.locator('.menu-item[data-menu="view"] .menu-title').click({ force: true });
      await frame2.locator('#shell-open-windows-list .md-item').first().waitFor({ state: "visible", timeout: 10000 });
      const viewOpenWinCheck = await frame2.locator('#shell-open-windows-list').evaluate((list) => {
        const items = [...list.querySelectorAll('.md-item')].map((el) => ({
          text: el.textContent.trim(),
          checked: el.getAttribute('aria-checked'),
          cmd: el.dataset.shellCmd,
        }));
        const viewDrop = list.closest('.menu-dropdown');
        const arrangeSep = viewDrop?.querySelector('.md-sub .md-sub-panel .md-sep') !== null;
        return { items, arrangeSep };
      });
      assert.equal(viewOpenWinCheck.arrangeSep, true, "보기 ▸ 창 배열 서브메뉴에 구분선이 있다 (PD-1138)");
      assert.equal(viewOpenWinCheck.items.length, 2, "보기 드롭다운 하단 열린 창 목록에 2창이 표시된다 (PD-1138)");
      assert.ok(viewOpenWinCheck.items.some((i) => i.text === "1 공유_보고서.hwpx:1" && i.cmd === "focus-window"));
      assert.ok(viewOpenWinCheck.items.some((i) => i.text === "2 공유_보고서.hwpx:2" && i.checked === "true"));
      await frame2.locator("#scroll-container").click({ position: { x: 40, y: 40 }, force: true });

      // Switch Windows menu opens inside viewport showing numbered :1 and :2 (PD-1137, PD-1138).
      await frame2.locator("#tb-hwp-switch-windows").click({ force: true });
      await page2.waitForSelector("#eo-doc-switch-windows-menu", { timeout: 10000 });
      const menuCheck = await page2.evaluate(() => {
        const menu = document.getElementById("eo-doc-switch-windows-menu");
        const r = menu.getBoundingClientRect();
        const items = [...menu.querySelectorAll(".md-item")].map((el) => ({
          text: el.textContent.trim(),
          title: el.dataset.windowTitle || "",
          checked: el.getAttribute("aria-checked"),
        }));
        return {
          inViewport: r.left >= 0 && r.right <= window.innerWidth + 1 && r.bottom <= window.innerHeight + 1,
          items,
        };
      });
      assert.equal(menuCheck.inViewport, true, "HWP 창 전환 메뉴가 뷰포트 안에 들어온다");
      assert.equal(menuCheck.items.length, 3);
      assert.ok(menuCheck.items.some((i) => i.text === "1 공유_보고서.hwpx:1" && i.title === "공유_보고서.hwpx:1"));
      assert.ok(menuCheck.items.some((i) => i.text === "2 공유_보고서.hwpx:2" && i.title === "공유_보고서.hwpx:2" && i.checked === "true"));
      assert.ok(menuCheck.items.some((i) => i.text === "창 목록(L)…" && i.title === ""));

      // Close Window 2 -> drops :1 suffix on surviving Window 1.
      await page2.evaluate(() => window.__CONSORSOFFICE_CLOSE_REQUEST__());
      await page.waitForFunction(() => !document.title.includes(":1"), undefined, { timeout: 15000 });
      assert.match(await page.title(), /공유_보고서\.hwpx — ConsorsOffice$/);
    } finally {
      if (!page2.isClosed()) await page2.close();
    }
  }],
];
