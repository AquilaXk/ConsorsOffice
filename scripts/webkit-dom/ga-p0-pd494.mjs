import assert from "node:assert/strict";
import path from "node:path";
import { analyzeDialog, measureDialog } from "./dialog-layout.mjs";

const trackErrors = (page) => {
  const errors = [];
  page.on("pageerror", (e) => errors.push(e?.message || String(e)));
  return errors;
};

async function setTheme(page, mode) {
  await page.evaluate((m) => window.__CONSORSOFFICE_THEME__?.setMode?.(m), mode);
  await page.waitForFunction((m) => document.documentElement.dataset.themeEffective === m, mode);
}

export const docPd494Steps = [
  ["PD-494 P0-3/P0-4: 단락 2탭 다이얼로그·실행 취소·Pages 창 실행", async (page, captureDir) => {
    const errors = trackErrors(page);
    await page.click("#doc-editor p");
    await page.keyboard.type("PD-494 단락 검사");
    await page.keyboard.press("Shift+Home");

    // PD-515: the layout tab has no 단락… command; the visible paragraph context menu opens the dialog.
    await page.click("#doc-editor p", { button: "right" });
    await page.waitForSelector("#doc-context-menu:not([hidden])");
    await page.locator("#doc-context-menu > .md-item").filter({ hasText: /^단락…$/ }).click();
    await page.waitForSelector("#doc-paragraph-dialog[open]");

    const selectsCount = await page.evaluate(() => document.querySelectorAll("#doc-paragraph-dialog .custom-select").length);
    assert.equal(selectsCount, 4, "맞춤·개요 수준·첫 줄·줄 간격 4개 콤보 모두 custom-select 적용");

    const v1 = analyzeDialog(await measureDialog(page, "doc-paragraph-dialog"));
    assert.deepEqual(v1, [], v1.map((v) => v.message).join("\n"));
    if (captureDir) await page.screenshot({ path: path.join(captureDir, "pd494-paragraph-tab1-light.png") });

    await setTheme(page, "dark");
    if (captureDir) await page.screenshot({ path: path.join(captureDir, "pd494-paragraph-tab1-dark.png") });
    await setTheme(page, "light");

    // PD-597/PD-940 hides .dialog-tabs in single-pane reference mode; switch to the breaks compat pane via DOM click (same as dialogs.mjs).
    await page.evaluate(() => document.getElementById("doc-para-tab-breaks").click());
    const v2 = analyzeDialog(await measureDialog(page, "doc-paragraph-dialog"));
    assert.deepEqual(v2, [], v2.map((v) => v.message).join("\n"));
    if (captureDir) await page.screenshot({ path: path.join(captureDir, "pd494-paragraph-tab2-light.png") });

    await page.check("#doc-paragraph-page-break");
    await page.check("#doc-paragraph-keep-next");
    await page.evaluate(() => document.getElementById("doc-para-tab-spacing").click());
    await page.fill("#doc-paragraph-left", "2.54");
    await page.click("#btn-doc-paragraph-apply");
    await page.waitForFunction(() => !document.getElementById("doc-paragraph-dialog")?.open);

    const applied = await page.evaluate(() => {
      const p = document.getElementById("doc-editor").querySelector("p");
      return { left: p.dataset.eoLeftTwips, brk: p.dataset.eoBreak, next: p.dataset.eoKeepNext };
    });
    assert.deepEqual(applied, { left: "1440", brk: "page", next: "1" });

    // Single undo step restores all attributes.
    await page.evaluate(() => document.querySelector('.md-item[data-studio-menu-cmd="studio-undo"]')?.click());
    await page.waitForFunction(() => document.getElementById("doc-editor")?.querySelector("p")?.dataset?.eoLeftTwips === undefined);
    const undone = await page.evaluate(() => {
      const p = document.getElementById("doc-editor").querySelector("p");
      return { left: p.dataset.eoLeftTwips, brk: p.dataset.eoBreak, next: p.dataset.eoKeepNext };
    });
    assert.deepEqual(undone, { left: undefined, brk: undefined, next: undefined });

    // Verify new Pages window launch URL activates Pages flavor directly.
    const url = new URL(page.url());
    await page.goto(`${url.origin}/?module=DOC&flavor=pages&win=webkit-pages`);
    await page.waitForSelector('#doc-editor[data-eo-doc-flavor="pages"]');
    const pagesTitles = await page.evaluate(() =>
      [...document.querySelectorAll(".studio-menubar > .menu-item")]
        .filter((el) => !el.hidden)
        .map((el) => el.querySelector(".menu-title")?.textContent?.trim())
    );
    assert.deepEqual(pagesTitles, ["파일", "편집", "삽입", "서식", "정렬", "보기", "도구", "도움말"]);
    assert.deepEqual(errors, [], `pageerror: ${errors.join("; ")}`);
  }],
];

export const startPd494Steps = [
  ["PD-494 P0-2/P0-4: 시작 화면 문서 복구 UI·Pages 새 문서 타일·복구 삭제", async (page, captureDir) => {
    const errors = trackErrors(page);
    assert.ok(await page.$('#home-screen [data-window-new="PAGES"]'), "시작 화면 Pages 문서 타일");

    await page.evaluate(() => {
      const now = Date.now();
      const rec = {
        version: 1,
        savedAt: now,
        dirty: true,
        baseline: "0-0",
        titles: { DOC: "임시 회의록.docx" },
        snapshot: {
          activeModule: "DOC",
          docTabs: { DOC: { editorNodes: [{ t: "el", tag: "p", attrs: {}, data: {}, style: {}, children: [{ t: "text", v: "복구 본문" }] }], layoutStyle: {} } },
          sheets: {},
          sheetRowCounts: {},
          slides: [],
        },
      };
      localStorage.setItem("consorsoffice.workspace.autosave.v1.wk-rec-1", JSON.stringify(rec));
      localStorage.setItem(
        "consorsoffice.workspace.recovery.index.v1",
        JSON.stringify([{ id: "wk-rec-1", module: "DOC", title: "임시 회의록.docx", savedAt: now }])
      );
    });
    await page.reload();
    await page.waitForSelector('#home-screen .home-recovery:not([hidden]) [data-recovery-restore="wk-rec-1"]');
    if (captureDir) await page.screenshot({ path: path.join(captureDir, "pd494-start-recovery-light.png") });
    await setTheme(page, "dark");
    if (captureDir) await page.screenshot({ path: path.join(captureDir, "pd494-start-recovery-dark.png") });
    await setTheme(page, "light");

    await page.click('[data-recovery-delete="wk-rec-1"]');
    await page.waitForFunction(() => document.querySelector("#home-screen .home-recovery")?.hidden === true);
    assert.equal(await page.evaluate(() => localStorage.getItem("consorsoffice.workspace.autosave.v1.wk-rec-1")), null);
    assert.deepEqual(errors, [], `pageerror: ${errors.join("; ")}`);
  }],
];

export const pdfPd494Steps = [
  ["PD-494 P0-1: PDF 창 네이티브 cut/copy/paste 핸들러 동작", async (page) => {
    const errors = trackErrors(page);
    await page.click("#btn-copilot-toggle");
    await page.waitForSelector("#copilot-input");
    await page.fill("#copilot-input", "대외비");
    await page.focus("#copilot-input");
    const okEdit = await page.evaluate(() => {
      const el = document.getElementById("copilot-input");
      el.select?.();
      return Boolean(window.__CONSORSOFFICE_NATIVE_MENU__?.("edit:copy") && window.__CONSORSOFFICE_NATIVE_MENU__?.("edit:cut"));
    });
    assert.equal(okEdit, true);
    assert.deepEqual(errors, [], `pageerror: ${errors.join("; ")}`);
  }],
];
