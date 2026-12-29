import assert from "node:assert/strict";
import { paste } from "./support.mjs";

const docMenu = (page, cmd) => page.evaluate((c) => {
  const el = document.querySelector(`.md-item[data-studio-menu-cmd="${c}"]`);
  if (!el) throw new Error("missing menu item: " + c);
  el.click();
}, cmd);

export const docPagesPd471Steps = [
  ["DOC: design theme, reviewing pane, restrict editing, envelopes/labels and 5-tab options work in WebKit (PD-471)", async (page) => {
    await page.click("#doc-editor p");
    await page.keyboard.type("단계4 본문");

    // Theme command opens the reference popup gallery and applies a theme on click & updates word meta
    await docMenu(page, "doc-design");
    await page.waitForSelector("#eo-theme-popup:not([hidden])");
    const docThemePopup = await page.evaluate(() => {
      const r = (sel) => document.querySelector(sel).getBoundingClientRect();
      const pop = r("#eo-theme-popup");
      const grid = r(".eo-theme-popup-grid");
      const tile = r(".eo-theme-popup-grid .eo-theme-tile");
      const tiles = [...document.querySelectorAll(".eo-theme-popup-grid .eo-theme-tile")].length;
      const over = [...document.querySelectorAll("#eo-theme-popup *")].filter((e) => { const cs = getComputedStyle(e); return (cs.overflowX === "visible" && cs.overflowY === "visible") && (e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1); }).length;
      return { w: pop.width, h: pop.height, gw: grid.width, gh: grid.height, tw: tile.width, th: tile.height, tiles, over };
    });
    assert.deepEqual(docThemePopup, { w: 396, h: 152, gw: 396, gh: 132, tw: 66, th: 66, tiles: 12, over: 0 });
    await page.click("#eo-theme-popup .eo-theme-tile[data-theme-id='ion']");
    await page.waitForFunction(() => document.getElementById("eo-theme-popup").hidden);
    const themeName = await page.evaluate(() => JSON.parse(document.getElementById("doc-editor").dataset.eoWordMeta || "{}").docTheme?.name);
    assert.equal(themeName, "이온");

    // Reviewing pane toggles and switches orientation
    await docMenu(page, "doc-review-pane-toggle");
    assert.equal(await page.evaluate(() => document.getElementById("doc-review-pane").hidden), false);
    await docMenu(page, "doc-markup-simple");
    assert.equal(await page.evaluate(() => document.getElementById("doc-editor").dataset.eoMarkupMode), "simple");

    // Restrict editing locks contenteditable and stops cleanly
    await docMenu(page, "doc-restrict-editing");
    await page.waitForSelector("#doc-restrict-dialog[open]");
    await page.evaluate(() => {
      document.getElementById("doc-restrict-enable").checked = true;
      document.getElementById("doc-restrict-edit").value = "readOnly";
      document.getElementById("btn-doc-restrict-start").click();
    });
    await page.waitForSelector("#doc-restrict-dialog[open]", { state: "hidden" });
    assert.equal(await page.evaluate(() => document.getElementById("doc-editor").getAttribute("contenteditable")), "false");
    await docMenu(page, "doc-restrict-editing");
    await page.waitForSelector("#doc-restrict-dialog[open]");
    await page.click("#btn-doc-restrict-stop");
    await page.waitForSelector("#doc-restrict-dialog[open]", { state: "hidden" });
    assert.equal(await page.evaluate(() => document.getElementById("doc-editor").getAttribute("contenteditable")), "true");

    // Envelope insertion
    await docMenu(page, "doc-envelopes");
    await page.waitForSelector("#doc-envelope-label-dialog[open]");
    await page.fill("#doc-env-to", "수신인 주소");
    await page.click("#btn-doc-env-lbl-ok");
    await page.waitForSelector("#doc-envelope-label-dialog[open]", { state: "hidden" });
    assert.equal(await page.evaluate(() => Boolean(document.querySelector("#doc-editor .eo-envelope-block"))), true);

    // Options 5-tab navigation
    await docMenu(page, "doc-options");
    await page.waitForSelector("#doc-options-dialog[open]");
    await page.click('#doc-options-dialog [data-opt-tab="advanced"]');
    assert.equal(await page.evaluate(() => document.querySelector('#doc-options-dialog [data-opt-panel="advanced"]').hidden), false);
    await page.click("#btn-doc-opt-ok");
    await page.waitForSelector("#doc-options-dialog[open]", { state: "hidden" });
  }],

  ["Pages: textbox, mask with shape, object selection pane and layout view work in WebKit (PD-471)", async (page) => {
    await page.evaluate(() => {
      document.getElementById("app").dataset.docFlavor = "pages";
      document.getElementById("doc-editor").dataset.eoDocFlavor = "pages";
    });
    await page.click("#doc-editor p");
    await page.keyboard.type("Pages 문단");

    // Insert text box in Pages window
    await docMenu(page, "insert-textbox");
    assert.equal(await page.evaluate(() => Boolean(document.querySelector("#doc-editor .eo-textbox"))), true);

    // Paste image and apply shape mask
    const gif1x1 = "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
    await paste(page, { "text/html": `<p><img src="data:image/gif;base64,${gif1x1}"></p>`, "text/plain": "" });
    await page.waitForSelector("#doc-editor img.doc-inline-image");
    await page.click("#doc-editor img.doc-inline-image");
    await docMenu(page, "image-mask-shape");
    await page.waitForSelector("#doc-mask-shape-dialog[open]");
    await page.evaluate(() => {
      document.getElementById("doc-mask-shape-select").value = "ellipse";
      document.getElementById("btn-doc-mask-shape-ok").click();
    });
    await page.waitForSelector("#doc-mask-shape-dialog[open]", { state: "hidden" });
    const clip = await page.evaluate(() => getComputedStyle(document.querySelector("#doc-editor img.doc-inline-image")).clipPath);
    assert.match(clip, /ellipse\(/);

    // Selection pane shows both textbox and picture
    await docMenu(page, "doc-obj-select-pane");
    await page.waitForSelector("#doc-select-dialog[open]");
    assert.ok((await page.evaluate(() => document.getElementById("doc-select-list").children.length)) >= 2);
    await page.keyboard.press("Escape");
    await page.waitForSelector("#doc-select-dialog[open]", { state: "hidden" });

    // Layout view toggles dashed guide outline
    await docMenu(page, "pages-layout-view");
    assert.equal(await page.evaluate(() => document.getElementById("doc-editor").dataset.eoLayoutGuides), "true");
    const outlineStyle = await page.evaluate(() => getComputedStyle(document.getElementById("doc-editor")).outlineStyle);
    assert.equal(outlineStyle, "dashed");
  }],

  ["DOC: forms restriction allows real WebKit typing only in text form control, and real shape maskWithSelection preserves shape kind (PD-471)", async (page) => {
    await page.click("#doc-editor p");
    await page.keyboard.type("양식 테스트 ");

    // Insert a text box and a text form control
    await docMenu(page, "insert-textbox");
    await page.waitForSelector("#doc-editor .eo-textbox");
    await docMenu(page, "insert-form-control");
    await page.waitForSelector("#doc-form-dialog[open]");
    await page.evaluate(() => {
      const kind = document.getElementById("doc-form-kind");
      kind.value = "text";
      kind.dispatchEvent(new Event("change", { bubbles: true }));
      document.getElementById("doc-form-default").value = "초기값";
      document.getElementById("btn-doc-form-ok").click();
    });
    await page.waitForSelector("#doc-form-dialog[open]", { state: "hidden" });
    await page.waitForSelector('#doc-editor .eo-form-ctrl[data-eo-form="text"]');

    // Enable forms editing restriction
    await docMenu(page, "doc-restrict-editing");
    await page.waitForSelector("#doc-restrict-dialog[open]");
    await page.evaluate(() => {
      document.getElementById("doc-restrict-enable").checked = true;
      document.getElementById("doc-restrict-edit").value = "forms";
      document.getElementById("btn-doc-restrict-start").click();
    });
    await page.waitForSelector("#doc-restrict-dialog[open]", { state: "hidden" });

    // Real keyboard typing into textbox must be blocked
    const tbBefore = await page.locator("#doc-editor .eo-textbox").innerText();
    await page.click("#doc-editor .eo-textbox");
    await page.keyboard.type("금지입력");
    assert.equal(await page.locator("#doc-editor .eo-textbox").innerText(), tbBefore);

    // Real keyboard typing into text form control must succeed
    await page.click('#doc-editor .eo-form-ctrl[data-eo-form="text"]');
    await page.keyboard.type("허용입력");
    const formAfter = await page.locator('#doc-editor .eo-form-ctrl[data-eo-form="text"]').innerText();
    assert.ok(formAfter.includes("허용입력"), "expected text form control to accept typing, got: " + formAfter);

    // Unlock protection, click editor body, paste image, create real diamond shape via dialog, and mask with selection
    await docMenu(page, "doc-restrict-editing");
    await page.waitForSelector("#doc-restrict-dialog[open]");
    await page.click("#btn-doc-restrict-stop");
    await page.waitForSelector("#doc-restrict-dialog[open]", { state: "hidden" });

    await page.click("#doc-editor p");
    const gif1x1 = "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
    await paste(page, { "text/html": `<p><img src="data:image/gif;base64,${gif1x1}"></p>`, "text/plain": "" });
    await page.waitForSelector("#doc-editor img.doc-inline-image");

    await page.evaluate(() => {
      window.__CONSORSOFFICE_DOC_OBJECT_LAYER__ && document.querySelector('#doc-shape-dialog');
    });
    await docMenu(page, "insert-shape");
    await page.waitForSelector("#doc-shape-dialog[open]");
    await page.evaluate(() => {
      const sel = document.getElementById("doc-shape-type");
      sel.value = "diamond";
      sel.dispatchEvent(new Event("change", { bubbles: true }));
      document.getElementById("btn-doc-shape-ok").click();
    });
    await page.waitForSelector("#doc-shape-dialog[open]", { state: "hidden" });
    await page.waitForSelector("#doc-editor figure.eo-doc-shape");

    await page.evaluate(() => {
      document.getElementById("app").dataset.docFlavor = "pages";
      document.getElementById("doc-editor").dataset.eoDocFlavor = "pages";
      const img = document.querySelector("#doc-editor img.doc-inline-image");
      const fig = document.querySelector("#doc-editor figure.eo-doc-shape");
      window.__CONSORSOFFICE_DOC_OBJECT_LAYER__.setMultiSelection([img, fig], document.getElementById("doc-editor"));
    });
    await docMenu(page, "image-mask-selection");
    const maskKind = await page.evaluate(() => document.querySelector("#doc-editor img.doc-inline-image")?.dataset?.eoImageMask);
    assert.equal(maskKind, "diamond");
    assert.equal(await page.evaluate(() => document.querySelector("#doc-editor figure.eo-doc-shape")), null);
  }],
  ["PD-1128 DOC 창 나누기: 상하 독립 스크롤·구분선 드래그·하단 편집/서식 동기화·더블클릭 해제", async (page) => {
    await page.setViewportSize({ width: 1360, height: 900 });
    await page.waitForSelector("#doc-editor");
    await page.evaluate(() => {
      const ed = document.getElementById("doc-editor");
      ed.replaceChildren();
      for (let i = 1; i <= 40; i += 1) {
        const p = document.createElement("p");
        p.textContent = `분할 테스트 문단 ${i} — 동일 문서 상하 독립 스크롤 확인용 본문입니다.`;
        ed.appendChild(p);
      }
      ed.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await page.click('.eo-ribbon-tab[data-ribbon-tab="view"]');
    await page.waitForSelector('#eo-ribbon-tab-body .eo-ribbon-btn[aria-label="나누기"]');
    await page.click('#eo-ribbon-tab-body .eo-ribbon-btn[aria-label="나누기"]');
    await page.waitForSelector('.doc-studio-grid[data-doc-split="true"] #doc-split-divider:not([hidden])');
    await page.waitForSelector('#doc-split-pane-bottom:not([hidden]) #doc-editor-split p');

    // Independent scrolling of top and bottom panes.
    const scrollCheck = await page.evaluate(() => {
      const top = document.querySelector(".doc-scroll-container");
      const bot = document.getElementById("doc-split-pane-bottom");
      top.scrollTop = 0;
      bot.scrollTop = 520;
      return {
        topScroll: top.scrollTop,
        botScroll: bot.scrollTop,
        topCount: document.querySelectorAll("#doc-editor p").length,
        botCount: document.querySelectorAll("#doc-editor-split p").length,
        btnLabel: document.querySelector('#eo-ribbon-tab-body .eo-ribbon-btn[data-eo-ribbon-target*="view-doc-split"]')?.getAttribute("aria-label"),
      };
    });
    assert.equal(scrollCheck.topScroll, 0);
    assert.ok(scrollCheck.botScroll >= 400, `하단 분할이 독립 스크롤된다 (${scrollCheck.botScroll})`);
    assert.equal(scrollCheck.botCount, scrollCheck.topCount);
    assert.equal(scrollCheck.btnLabel, "나누기 제거");

    // Drag horizontal divider bar up and verify top pane shrinks while bottom grows.
    const beforeH = await page.evaluate(() => ({
      top: document.querySelector(".doc-scroll-container").getBoundingClientRect().height,
      div: document.getElementById("doc-split-divider").getBoundingClientRect(),
    }));
    await page.mouse.move(beforeH.div.left + beforeH.div.width / 2, beforeH.div.top + beforeH.div.height / 2);
    await page.mouse.down();
    await page.mouse.move(beforeH.div.left + beforeH.div.width / 2, beforeH.div.top - 90, { steps: 6 });
    await page.mouse.up();
    const afterH = await page.evaluate(() => ({
      top: document.querySelector(".doc-scroll-container").getBoundingClientRect().height,
      val: Number(document.getElementById("doc-split-divider").getAttribute("aria-valuenow")),
    }));
    assert.ok(afterH.top < beforeH.top - 40, `구분선 드래그로 상단 비율이 줄어든다 (${beforeH.top} -> ${afterH.top})`);
    assert.ok(afterH.val < 45, `aria-valuenow가 갱신된다 (${afterH.val})`);

    // Edit in bottom pane and verify live reflection in top canonical editor.
    await page.evaluate(() => {
      const botP = document.querySelectorAll("#doc-editor-split p")[0];
      botP.focus();
      const text = botP.firstChild;
      const r = document.createRange();
      r.setStart(text, 0);
      r.setEnd(text, 5);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(r);
      document.dispatchEvent(new Event("selectionchange"));
      window.__CONSORSOFFICE_DOC_RUNS_CONTROLLER__.toggle("bold");
    });
    const boldSynced = await page.evaluate(() => ({
      topBold: document.querySelector('#doc-editor p span.eo-run[data-eo-bold="true"]')?.textContent || "",
      botBold: document.querySelector('#doc-editor-split p span.eo-run[data-eo-bold="true"]')?.textContent || "",
    }));
    assert.equal(boldSynced.topBold, "분할 테스");
    assert.equal(boldSynced.botBold, "분할 테스");

    // Double-click divider removes split cleanly.
    const divNow = await page.evaluate(() => document.getElementById("doc-split-divider").getBoundingClientRect());
    await page.mouse.dblclick(divNow.left + divNow.width / 2, divNow.top + divNow.height / 2);
    await page.waitForFunction(() => !document.querySelector('.doc-studio-grid[data-doc-split="true"]'));
    const resetLabel = await page.evaluate(() =>
      document.querySelector('#eo-ribbon-tab-body .eo-ribbon-btn[data-eo-ribbon-target*="view-doc-split"]')?.getAttribute("aria-label")
    );
    assert.equal(resetLabel, "나누기");
  }],
  ["PD-1130 DOC 새 창 실시간 버퍼 공유: 두 창 동시 편집·서식·실행 취소·제목(:1/:2)·분할 창 공존·창 닫기", async (page) => {
    await page.setViewportSize({ width: 1360, height: 900 });
    await page.waitForSelector("#doc-editor");
    await page.evaluate(() => {
      const ed = document.getElementById("doc-editor");
      ed.replaceChildren();
      for (let i = 1; i <= 25; i += 1) {
        const p = document.createElement("p");
        p.textContent = `공유 문서 문단 ${i} — 두 창 실시간 동기화 검증 본문입니다.`;
        ed.appendChild(p);
      }
      ed.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await page.click('.eo-ribbon-tab[data-ribbon-tab="view"]');
    await page.waitForSelector('#eo-ribbon-tab-body .eo-ribbon-btn[aria-label="새 창"]');

    // Click 새 창 to spawn a real second WebKit window on the same shared buffer.
    const [page2] = await Promise.all([
      page.waitForEvent("popup"),
      page.click('#eo-ribbon-tab-body .eo-ribbon-btn[aria-label="새 창"]'),
    ]);
    try {
      await page2.setViewportSize({ width: 1360, height: 900 });
      await page2.waitForSelector("#doc-editor p");
      await page.waitForFunction(() => document.title.includes(":1"));
      await page2.waitForFunction(() => document.title.includes(":2"));

      const titles = {
        t1: await page.title(),
        t2: await page2.title(),
        bar1: await page.textContent("#eo-titlebar-filename"),
        bar2: await page2.textContent("#eo-titlebar-filename"),
      };
      assert.match(titles.t1, /:1 — ConsorsOffice$/);
      assert.match(titles.t2, /:2 — ConsorsOffice$/);
      assert.match(titles.bar1, /:1$/);
      assert.match(titles.bar2, /:2$/);

      // Independent scroll in page2 (with sync-scroll off); live edit in page1 keeps page2 scrollTop.
      await page.evaluate(() => window.__CONSORSOFFICE_DOC_WINDOW_ACTIONS__?.setSyncScroll?.(false));
      await page2.evaluate(() => {
        window.__CONSORSOFFICE_DOC_WINDOW_ACTIONS__?.setSyncScroll?.(false);
        document.querySelector(".doc-scroll-container").scrollTop = 420;
      });
      await page.evaluate(() => {
        const p0 = document.querySelector("#doc-editor p");
        p0.textContent = "첫 창 실시간 편집 반영 완료";
        document.getElementById("doc-editor").dispatchEvent(new Event("input", { bubbles: true }));
      });
      await page2.waitForFunction(() =>
        document.querySelector("#doc-editor p")?.textContent === "첫 창 실시간 편집 반영 완료"
      );
      const scrollAfter1 = await page2.evaluate(() => document.querySelector(".doc-scroll-container").scrollTop);
      assert.ok(scrollAfter1 >= 350, `창 2 스크롤 유지 (${scrollAfter1})`);

      // Apply Bold in page2 -> syncs live to page1, and Undo in page1 reverts BOTH windows.
      await page2.evaluate(() => {
        const p0 = document.querySelector("#doc-editor p");
        const t = p0.firstChild;
        const r = document.createRange();
        r.setStart(t, 0);
        r.setEnd(t, 5);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(r);
        document.dispatchEvent(new Event("selectionchange"));
        window.__CONSORSOFFICE_DOC_RUNS_CONTROLLER__.toggle("bold");
      });
      await page.waitForFunction(() =>
        document.querySelector('#doc-editor p span.eo-run[data-eo-bold="true"]')?.textContent === "첫 창 실"
      );
      await page.evaluate(() => window.__CONSORSOFFICE_NATIVE_MENU__("edit:undo"));
      await page2.waitForFunction(() =>
        !document.querySelector('#doc-editor p span.eo-run[data-eo-bold="true"]')
      );

      // Coexistence with PD-1128 vertical split in page2 while editing in page1.
      await page2.click('.eo-ribbon-tab[data-ribbon-tab="view"]');
      await page2.click('#eo-ribbon-tab-body .eo-ribbon-btn[aria-label="나누기"]');
      await page2.waitForSelector('#doc-split-pane-bottom:not([hidden]) #doc-editor-split p');
      await page.evaluate(() => {
        const p0 = document.querySelector("#doc-editor p");
        p0.textContent = "분할 창 공존 실시간 반영";
        document.getElementById("doc-editor").dispatchEvent(new Event("input", { bubbles: true }));
      });
      await page2.waitForFunction(() =>
        document.querySelector("#doc-editor-split p")?.textContent === "분할 창 공존 실시간 반영"
      );

      // Closing page2 drops `:1` suffix on surviving page1 without save prompt.
      await page2.evaluate(() => window.__CONSORSOFFICE_CLOSE_REQUEST__());
      await page.waitForFunction(() => !document.title.includes(":1"));
      assert.doesNotMatch(await page.textContent("#eo-titlebar-filename"), /:1$/);
    } finally {
      if (!page2.isClosed()) await page2.close();
    }
  }],
];
