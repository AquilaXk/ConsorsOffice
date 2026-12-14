import assert from "node:assert/strict";

const trackPageErrors = (page) => {
  const errs = [];
  page.on("pageerror", (e) => errs.push(e.message));
  return errs;
};

const docMenu = (page, cmd) => page.evaluate((c) => {
  const el = document.querySelector(`#menu-bar .md-item[data-studio-menu-cmd="${c}"]:not([hidden])`);
  if (!el || el.closest("[hidden]")) throw new Error("missing visible menu item: " + c);
  el.click();
}, cmd);

export const docP0Pd490Steps = [
  ["PD-490 문서·Pages: 옵션(일반 우선·7종 실배선·IME 비간섭·복원), 균등 분할, 상하 맞춤 3종, Pages 용어", async (page) => {
    const errs = trackPageErrors(page);

    // 1. P0-6: DOC #btn-align-distribute visible and labeled 균등 분할
    await page.click("#doc-editor p");
    await page.keyboard.type("첫 문단");
    const distInfo = await page.evaluate(() => {
      const btn = document.getElementById("btn-align-distribute");
      const r = btn?.getBoundingClientRect();
      return {
        hidden: btn?.hidden,
        display: btn ? getComputedStyle(btn).display : null,
        title: btn?.getAttribute("title"),
        aria: btn?.getAttribute("aria-label"),
        w: r?.width || 0,
      };
    });
    assert.equal(distInfo.hidden, false);
    assert.notEqual(distInfo.display, "none");
    assert.ok(distInfo.w > 0);
    assert.equal(distInfo.title, "균등 분할");
    assert.equal(distInfo.aria, "균등 분할");
    await page.click("#btn-align-distribute");
    assert.equal(await page.evaluate(() => document.querySelector("#doc-editor p")?.dataset?.eoAlign), "distribute");

    // 2. P0-3: DOC options dialog opens on 일반 tab first, wires all 7 settings live + IME safety + persistence
    await docMenu(page, "doc-options");
    await page.waitForSelector("#doc-options-dialog[open]");
    const tabState = await page.evaluate(() => {
      const tabs = [...document.querySelectorAll("#doc-options-dialog [data-opt-tab]")];
      return {
        firstTab: tabs[0]?.dataset?.optTab,
        firstSelected: tabs[0]?.getAttribute("aria-selected"),
        generalHidden: document.querySelector('#doc-options-dialog [data-opt-panel="general"]')?.hidden,
        displayHidden: document.querySelector('#doc-options-dialog [data-opt-panel="display"]')?.hidden,
      };
    });
    assert.equal(tabState.firstTab, "general");
    assert.equal(tabState.firstSelected, "true");
    assert.equal(tabState.generalHidden, false);
    assert.equal(tabState.displayHidden, true);

    await page.evaluate(() => {
      document.getElementById("doc-opt-user-name").value = "홍길동";
      document.getElementById("doc-opt-user-initials").value = "HK";
      document.getElementById("doc-opt-mini-toolbar").checked = true;
      document.getElementById("doc-opt-ac-quotes").checked = true;
      document.getElementById("doc-opt-ac-arrows").checked = true;
      document.getElementById("doc-opt-ac-cap").checked = true;
      document.getElementById("doc-opt-save-fmt").value = "odt";
      document.getElementById("doc-opt-autorecover-min").value = "15";
      document.getElementById("doc-opt-ruler-unit").value = "in";
      document.getElementById("doc-opt-drag-edit").checked = false;
      document.getElementById("btn-doc-opt-ok").click();
    });
    await page.waitForSelector("#doc-options-dialog[open]", { state: "hidden" });

    assert.equal(await page.evaluate(() => document.getElementById("ruler-corner")?.textContent?.trim()), "in");
    assert.equal(await page.evaluate(() => window.__EASYOFFICE_WORKSPACE_SESSION_STATE__?.autoRecoverIntervalMs?.()), 15 * 60_000);

    // miniToolbar opens on real text selection and executes bold
    await page.evaluate(() => {
      const p = document.querySelector("#doc-editor p");
      const tn = p.firstChild;
      const r = document.createRange();
      r.setStart(tn, 0);
      r.setEnd(tn, Math.min(2, tn.textContent.length));
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(r);
      document.dispatchEvent(new Event("selectionchange"));
    });
    await page.waitForSelector("#doc-mini-toolbar:not([hidden])");
    const miniBox = await page.evaluate(() => {
      const bar = document.getElementById("doc-mini-toolbar");
      const r = bar.getBoundingClientRect();
      const s = window.getSelection().getRangeAt(0).getBoundingClientRect();
      return {
        w: r.width,
        h: r.height,
        top: r.top,
        left: r.left,
        right: r.right,
        selTop: s.top,
        innerWidth: window.innerWidth,
        pos: getComputedStyle(bar).position,
      };
    });
    assert.equal(miniBox.pos, "absolute");
    assert.ok(miniBox.w > 20 && miniBox.h > 10, JSON.stringify(miniBox));
    assert.ok(miniBox.top < 1050 && Math.abs(miniBox.top - miniBox.selTop) <= 120, JSON.stringify(miniBox));
    assert.ok(miniBox.left >= 0 && miniBox.right <= miniBox.innerWidth, JSON.stringify(miniBox));
    await page.click('#doc-mini-toolbar [data-mini-cmd="bold"]');
    assert.equal(await page.evaluate(() => document.querySelector("#doc-editor strong, #doc-editor span[style*='font-weight']") !== null), true);

    // miniToolbar hidden without status overwrite when protected or modal is open
    const guardCheck = await page.evaluate(() => {
      const ed = document.getElementById("doc-editor");
      const fb = document.getElementById("status-command-feedback");
      const bar = document.getElementById("doc-mini-toolbar");
      const beforeFb = "유지 안내";
      if (fb) fb.textContent = beforeFb;
      ed.dataset.eoProtection = "readOnly";
      document.dispatchEvent(new Event("selectionchange"));
      const hiddenWhenProtected = bar.hidden;
      const fbAfterProtected = fb?.textContent;
      delete ed.dataset.eoProtection;
      const dlg = document.getElementById("doc-font-dialog");
      dlg.showModal();
      document.dispatchEvent(new Event("selectionchange"));
      const hiddenWhenModal = bar.hidden;
      dlg.close();
      return { hiddenWhenProtected, fbAfterProtected, beforeFb, hiddenWhenModal };
    });
    assert.equal(guardCheck.hiddenWhenProtected, true);
    assert.equal(guardCheck.fbAfterProtected, guardCheck.beforeFb);
    assert.equal(guardCheck.hiddenWhenModal, true);

    // userInitials wired into comment metadata
    await page.evaluate(() => window.__EASYOFFICE_DOC_NOTES_API__.addComment("옵션 이니셜 확인"));
    assert.equal(await page.evaluate(() => document.querySelector("#doc-editor article[data-eo-comment-id]")?.dataset?.eoInitials), "HK");

    // dragDropEdit=false cancels dragstart and beforeinput drag edits
    assert.deepEqual(
      await page.evaluate(() => {
        const ed = document.getElementById("doc-editor");
        const ds = ed.dispatchEvent(new Event("dragstart", { bubbles: true, cancelable: true }));
        const b1 = ed.dispatchEvent(new InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertFromDrop" }));
        const b2 = ed.dispatchEvent(new InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "deleteByDrag" }));
        return { ds, b1, b2 };
      }),
      { ds: false, b1: false, b2: false },
    );

    // autoCorrectText applies non-composing typing, leaves IME composing untouched, and never retroactively rewrites earlier tokens
    await page.evaluate(() => {
      const p = document.querySelector("#doc-editor p");
      p.textContent = "기존 --> 1/2 끝 ";
      const tn = p.firstChild;
      const r = document.createRange();
      r.setStart(tn, tn.textContent.length);
      r.setEnd(tn, tn.textContent.length);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(r);
      const ed = document.getElementById("doc-editor");
      ed.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: "x", isComposing: false }));
    });
    assert.equal(await page.evaluate(() => document.querySelector("#doc-editor p").textContent), "기존 --> 1/2 끝 ");

    await page.evaluate(() => {
      const p = document.querySelector("#doc-editor p");
      p.textContent = "hello -->";
      const tn = p.firstChild;
      const r = document.createRange();
      r.setStart(tn, tn.textContent.length);
      r.setEnd(tn, tn.textContent.length);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(r);
      const ed = document.getElementById("doc-editor");
      ed.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: ">", isComposing: true }));
    });
    assert.equal(await page.evaluate(() => document.querySelector("#doc-editor p").textContent), "hello -->");
    await page.evaluate(() => {
      const ed = document.getElementById("doc-editor");
      ed.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: ">", isComposing: false }));
    });
    assert.match(await page.evaluate(() => document.querySelector("#doc-editor p").textContent), /→/);

    // defaultSaveFormat reflected in export dialog
    await page.evaluate(() => document.querySelector('#menu-bar .md-item[data-export-dialog="true"]').click());
    await page.waitForSelector("#export-dialog[open]");
    assert.equal(await page.evaluate(() => document.getElementById("export-format-select")?.value), "odt");
    await page.evaluate(() => document.getElementById("export-dialog").close());

    // Persistence across reload in real WebKit
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector("#doc-editor");
    const restored = await page.evaluate(() => ({
      opts: window.__EASYOFFICE_DOC_OPTIONS__?.getAll?.(),
      corner: document.getElementById("ruler-corner")?.textContent?.trim(),
    }));
    assert.equal(restored.opts?.userInitials, "HK");
    assert.equal(restored.opts?.defaultSaveFormat, "odt");
    assert.equal(restored.opts?.rulerUnit, "in");
    assert.equal(restored.opts?.dragDropEdit, false);
    assert.equal(restored.opts?.autoRecoverMinutes, 15);
    assert.equal(restored.corner, "in");

    // 3. P0-5 DOC & P0-2/P0-5/P0-6 PAGES vertical align 3 + terms + hidden #btn-align-distribute
    for (const cmd of ["doc-obj-align-top", "doc-obj-align-middle", "doc-obj-align-bottom"]) {
      await page.evaluate((c) => {
        const el = document.querySelector(`#menu-bar [data-menu="page"] .md-item[data-kinds="DOC"][data-studio-menu-cmd="${c}"]`);
        if (!el || el.closest("[hidden]")) throw new Error("missing DOC vertical align: " + c);
      }, cmd);
    }

    await page.evaluate(() => {
      document.getElementById("app").dataset.docFlavor = "pages";
      document.getElementById("doc-editor").dataset.eoDocFlavor = "pages";
      window.__EASYOFFICE_ACTIVATE_MODULE__("DOC");
    });
    const pagesCheck = await page.evaluate(() => {
      const visibleLabels = [...document.querySelectorAll("#menu-bar .md-item")]
        .filter((el) => !el.hidden && !el.closest("[hidden]"))
        .map((el) => el.querySelector(".md-label")?.textContent?.trim() || "");
      return {
        distHidden: document.getElementById("btn-align-distribute")?.hidden,
        hasPageFit: visibleLabels.includes("페이지 맞추기"),
        hasWidthFit: visibleLabels.includes("페이지 너비에 맞추기"),
        hasSum: visibleLabels.includes("합계"),
        hasHwpFit1: visibleLabels.includes("쪽 맞춤"),
        hasHwpFit2: visibleLabels.includes("폭 맞춤"),
        hasHwpSum: visibleLabels.includes("블록 합계"),
        hasTop: Boolean(document.querySelector('#menu-bar [data-menu="arrange"] .md-item[data-studio-menu-cmd="doc-obj-align-top"]')),
        hasMiddle: Boolean(document.querySelector('#menu-bar [data-menu="arrange"] .md-item[data-studio-menu-cmd="doc-obj-align-middle"]')),
        hasBottom: Boolean(document.querySelector('#menu-bar [data-menu="arrange"] .md-item[data-studio-menu-cmd="doc-obj-align-bottom"]')),
      };
    });
    assert.equal(pagesCheck.distHidden, true);
    assert.equal(pagesCheck.hasPageFit, true);
    assert.equal(pagesCheck.hasWidthFit, true);
    assert.equal(pagesCheck.hasSum, true);
    assert.equal(pagesCheck.hasHwpFit1, false);
    assert.equal(pagesCheck.hasHwpFit2, false);
    assert.equal(pagesCheck.hasHwpSum, false);
    assert.equal(pagesCheck.hasTop && pagesCheck.hasMiddle && pagesCheck.hasBottom, true);

    assert.deepEqual(errs, [], `pageerror count must be 0: ${errs.join("; ")}`);
  }],
];

export const slideP0Pd490Steps = [
  ["PD-490 슬라이드: 타 앱 누출 7종 차단, 전환 중복 제거, 확장 애니메이션 15종 메뉴·네이티브 브리지 실행", async (page) => {
    const errs = trackPageErrors(page);

    const check = await page.evaluate(() => {
      const shown = (el) => el && !el.hidden && !el.closest("[hidden]");
      const cmds = [...document.querySelectorAll("#menu-bar .md-item")]
        .filter(shown)
        .map((el) => el.dataset.studioMenuCmd || "")
        .filter(Boolean);
      const showLabels = [...document.querySelectorAll('#menu-bar [data-menu="slideshow"] .md-item')]
        .filter(shown)
        .map((el) => el.querySelector(".md-label")?.textContent?.trim() || "");
      const docToolbarVisible = [
        "#btn-toggle-ctrl-marks",
        "#btn-toggle-para-marks",
        "#btn-toggle-doc-grid",
        '#icon-toolbar [data-studio-cmd="home-style"]',
        '#icon-toolbar [data-studio-cmd="para-shape"]',
      ].filter((sel) => shown(document.querySelector(sel)));
      const extAnims = [
        "anim:entrance:blinds", "anim:entrance:checkerboard", "anim:entrance:wedge", "anim:entrance:swivel", "anim:entrance:bounce",
        "anim:emphasis:fillColor", "anim:emphasis:fontColor", "anim:emphasis:transparency", "anim:emphasis:lighten", "anim:emphasis:darken",
        "anim:exit:blinds", "anim:exit:checkerboard", "anim:exit:wedge", "anim:exit:swivel", "anim:exit:bounce",
      ].filter((act) => shown(document.querySelector(`#menu-bar [data-slide-act="${act}"]`)));
      return { cmds, showLabels, docToolbarVisible, extAnimsCount: extAnims.length };
    });

    for (const leak of ["layout-paper", "layout-orientation", "view-split", "view-outline", "home-style", "review-stats", "slide-mod-transition"]) {
      assert.equal(check.cmds.includes(leak), false, `SLIDE leaked ${leak}`);
    }
    assert.deepEqual(check.docToolbarVisible, []);
    assert.equal(check.showLabels.includes("화면 전환…"), true);
    assert.equal(check.showLabels.includes("전환 효과"), false);
    assert.equal(check.extAnimsCount, 15);

    // Apply extended animation via web menu item + via macOS native menu dispatch
    await page.evaluate(() => {
      document.querySelector('#menu-bar [data-slide-act="insert-textbox"]').click();
    });
    await page.evaluate(() => {
      document.querySelector('#menu-bar [data-slide-act="anim:entrance:bounce"]').click();
    });
    assert.equal(await page.evaluate(() => window.__EASYOFFICE_NATIVE_MENU__("slide:anim-emp-fill-color")), true);
    const anims = await page.evaluate(() => window.__EASYOFFICE_SLIDE_CANVAS__.currentSlide().anims || []);
    assert.equal(anims.some((a) => a.class === "entrance" && a.effect === "bounce"), true);
    assert.equal(anims.some((a) => a.class === "emphasis" && a.effect === "fillColor"), true);

    assert.deepEqual(errs, [], `pageerror count must be 0: ${errs.join("; ")}`);
  }],
];
