import assert from "node:assert/strict";

// 6단계(C27·C30): 실제 키 입력 단축키, 포인터 드래그(열·행 크기, 시트 탭·슬라이드 썸네일 순서, 눈금자 핀,
// 개체 이동·크기), 리본·대화상자·상황 메뉴 포커스, 로컬 저장 상태 문구와 마지막 저장 시각.

const rectOf = (page, selector) => page.$eval(selector, (el) => {
  const r = el.getBoundingClientRect();
  return { x: +r.x.toFixed(2), y: +r.y.toFixed(2), w: +r.width.toFixed(2), h: +r.height.toFixed(2) };
});

const center = (box) => [box.x + box.w / 2, box.y + box.h / 2];
const shortcut = (key) => (process.platform === "darwin" ? `⌘${key}` : `Ctrl+${key}`);

const near = (actual, expected, tolerance, what) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${what}: ${actual} is not within ${tolerance} of ${expected}`);

async function lightMode(page) {
  await page.evaluate(() => window.__CONSORSOFFICE_THEME__.setMode("light"));
  await page.waitForFunction(() => document.documentElement.dataset.themeEffective === "light");
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
}

async function dragBy(page, from, dx, dy = 0, steps = 6) {
  await page.mouse.move(from[0], from[1]);
  await page.mouse.down();
  await page.mouse.move(from[0] + dx, from[1] + dy, { steps });
  await page.mouse.up();
}

const selectDocText = (page, start, end) => page.evaluate(([from, to]) => {
  const ed = document.getElementById("doc-editor");
  const p = ed.querySelector("p");
  const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
  const nodes = [];
  let total = 0;
  while (walker.nextNode()) {
    nodes.push({ node: walker.currentNode, start: total });
    total += walker.currentNode.data.length;
  }
  const locate = (offset) => {
    for (const entry of nodes) {
      if (offset <= entry.start + entry.node.data.length) return { node: entry.node, offset: offset - entry.start };
    }
    const last = nodes.at(-1);
    return { node: last.node, offset: last.node.data.length };
  };
  const a = locate(from);
  const b = locate(to);
  const range = document.createRange();
  range.setStart(a.node, a.offset);
  range.setEnd(b.node, b.offset);
  const selection = getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
  ed.focus();
}, [start, end]);

const saveStateSnapshot = (page) => page.evaluate(() => ({
  title: document.getElementById("eo-titlebar-save-state")?.textContent,
  status: document.getElementById("status-save-state")?.textContent,
  time: document.getElementById("status-save-time")?.textContent,
  timeHidden: document.getElementById("status-save-time")?.hidden,
  savedAt: Number(document.getElementById("status-save-time")?.dataset.savedAt || 0),
  app: document.getElementById("app")?.dataset.saveState,
  visible: `${document.getElementById("eo-titlebar")?.textContent || ""} ${document.getElementById("status-bar")?.textContent || ""}`,
}));

async function assertLocalSaveStatus(page, label) {
  await page.waitForFunction(() => document.getElementById("status-save-state")?.textContent === "저장됨", null, { timeout: 5000 });
  const state = await saveStateSnapshot(page);
  assert.equal(state.title, "- 저장됨", `${label}: title save state`);
  assert.equal(state.status, "저장됨", `${label}: status save state`);
  assert.equal(state.timeHidden, false, `${label}: last saved time is shown`);
  assert.match(state.time, /^\d{4}\.\d{1,2}\.\d{1,2}\. (?:오전|오후) \d{1,2}:\d{2}에 마지막으로 저장되었습니다\.$/, `${label}: local saved time wording`);
  assert.ok(state.savedAt > 0, `${label}: local epoch recorded`);
  assert.doesNotMatch(state.visible, /Drive|클라우드|자동 저장|동기화/, `${label}: no cloud save wording`);
}

export const docPhase6Steps = [
  ["Phase6 DOC C27: ⌘B/I/U·↶/↷·⌘F/⌃H·⌘K·⌘C 실제 키 입력과 상황 메뉴 포커스", async (page) => {
    await page.setViewportSize({ width: 1302, height: 945 });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e?.message || String(e)));
    await page.waitForSelector("#doc-editor");
    await lightMode(page);
    const mod = process.platform === "darwin" ? "Meta" : "Control";
    await page.evaluate(() => { document.getElementById("doc-editor").innerHTML = "<p>가나다라마바사</p>"; });

    await selectDocText(page, 0, 3);
    await page.keyboard.press(`${mod}+b`);
    await page.waitForSelector('#doc-editor [data-eo-bold="true"]');
    assert.match(await page.$eval('#doc-editor [data-eo-bold="true"]', (el) => el.textContent), /가나다/);
    await page.keyboard.press(`${mod}+z`);
    await page.waitForFunction(() => !document.querySelector('#doc-editor [data-eo-bold="true"]'));
    await page.keyboard.press(`${mod}+Shift+z`);
    await page.waitForSelector('#doc-editor [data-eo-bold="true"]');

    await selectDocText(page, 0, 2);
    await page.keyboard.press(`${mod}+i`);
    await page.waitForSelector('#doc-editor [data-eo-italic="true"]');
    await selectDocText(page, 0, 2);
    await page.keyboard.press(`${mod}+u`);
    await page.waitForSelector('#doc-editor [data-eo-underline="true"]');

    await page.keyboard.press(`${mod}+f`);
    await page.waitForSelector("#find-dialog[open]");
    assert.equal(await page.evaluate(() => document.getElementById("find-replace-row").hidden), true, "⌘F opens find only");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.getElementById("find-dialog").open);
    await page.keyboard.press("Control+h");
    await page.waitForSelector("#find-dialog[open]");
    assert.equal(await page.evaluate(() => document.getElementById("find-replace-row").hidden), false, "⌃H opens find and replace");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.getElementById("find-dialog").open);

    await selectDocText(page, 0, 2);
    await page.keyboard.press(`${mod}+k`);
    await page.waitForSelector("#doc-link-dialog[open]");
    assert.equal(await page.evaluate(() => document.getElementById("doc-link-dialog").contains(document.activeElement)), true, "link dialog takes focus");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.getElementById("doc-link-dialog").open);

    await selectDocText(page, 0, 3);
    await page.evaluate(() => {
      window.__copied = null;
      document.addEventListener("copy", (ev) => {
        window.__copied = ev.clipboardData?.getData("text/plain") || getSelection().toString();
      }, { once: true });
    });
    await page.keyboard.press(`${mod}+c`);
    await page.waitForFunction(() => window.__copied !== null);
    assert.match(await page.evaluate(() => window.__copied), /가나다/, "⌘C copies the selected text");
    await page.click("#doc-editor p", { button: "right" });
    await page.waitForSelector("#doc-context-menu:not([hidden])");
    const menu = await page.evaluate(() => {
      const el = document.getElementById("doc-context-menu");
      return {
        focusInside: el.contains(document.activeElement),
        labels: [...el.querySelectorAll(".md-shortcut")].map((s) => s.textContent),
      };
    });
    assert.equal(menu.focusInside, true, "context menu takes focus");
    for (const label of ["X", "C", "V", "K"].map(shortcut)) assert.ok(menu.labels.includes(label), `DOC context ${label}`);
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.getElementById("doc-context-menu").hidden);
    assert.equal(await page.evaluate(() => document.getElementById("doc-context-menu").contains(document.activeElement)), false, "focus leaves the closed menu");
    assert.deepEqual(errors, [], `pageerror: ${errors.join("; ")}`);
  }],

  ["Phase6 DOC C27: 눈금자 핀 드래그·리본 탭 키 이동·페이지 설정 Esc 포커스 복귀·Enter 적용", async (page) => {
    await page.setViewportSize({ width: 1302, height: 945 });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e?.message || String(e)));
    await page.waitForSelector("#doc-editor");
    await lightMode(page);
    await page.evaluate(() => {
      const ed = document.getElementById("doc-editor");
      ed.innerHTML = "<p>들여쓰기 시험 문단</p>";
      ed.focus();
      const p = ed.querySelector("p");
      const r = document.createRange();
      r.setStart(p.firstChild, 1);
      r.collapse(true);
      const s = getSelection();
      s.removeAllRanges();
      s.addRange(r);
    });
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    await page.click('.eo-ribbon-tab[data-ribbon-tab="view"]');
    await page.waitForFunction(() => document.getElementById("app").dataset.eoRibbonTab === "view");
    await page.click('#eo-ribbon-tab-body .eo-ribbon-btn[aria-label="눈금자"]');
    await page.waitForFunction(() => !document.getElementById("app").dataset.docRuler);
    const pin = await rectOf(page, "#ruler-pin-left-margin");
    await dragBy(page, center(pin), 40, 0, 5);
    await page.waitForFunction(() => Number.parseFloat(document.querySelector("#doc-editor p").style.paddingLeft) > 0);
    const paddingLeft = await page.$eval("#doc-editor p", (el) => Number.parseFloat(el.style.paddingLeft));
    near(paddingLeft, 40, 1, "ruler pin drag moves the paragraph indent by the pointer distance");

    const homeTab = page.locator('.eo-ribbon-tab[data-ribbon-tab="home"]');
    await homeTab.focus();
    await page.keyboard.press("ArrowRight");
    await page.waitForFunction(() => document.getElementById("app").dataset.eoRibbonTab === "insert");
    assert.equal(await page.evaluate(() => document.activeElement?.dataset?.ribbonTab), "insert", "arrow key moves focus with the active ribbon tab");
    await page.click('.eo-ribbon-tab[data-ribbon-tab="layout"]');
    await page.waitForFunction(() => document.getElementById("app").dataset.eoRibbonTab === "layout");
    const pageSetup = page.locator('#eo-ribbon-tab-body .eo-ribbon-btn[aria-label="페이지 설정"]');
    await pageSetup.click();
    await page.waitForSelector("#doc-page-setup-dialog[open]");
    const opened = await page.evaluate(() => ({
      inside: document.getElementById("doc-page-setup-dialog").contains(document.activeElement),
      trigger: document.activeElement?.classList?.contains("custom-select-trigger") === true,
      hiddenSelect: document.activeElement?.classList?.contains("native-select-hidden") === true,
    }));
    assert.equal(opened.inside, true, "focus starts in the dialog");
    assert.equal(opened.trigger && !opened.hiddenSelect, true, "the visible paper combo takes focus, not the hidden native select");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.getElementById("doc-page-setup-dialog").open);
    await page.waitForFunction(() => document.activeElement?.getAttribute?.("aria-label") === "페이지 설정");
    assert.equal(await page.evaluate(() => document.activeElement?.closest?.("#eo-ribbon-tab-body") !== null), true, "Escape returns focus to the ribbon opener");

    await pageSetup.click();
    await page.waitForSelector("#doc-page-setup-dialog[open]");
    await page.focus("#btn-doc-ps-apply");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => !document.getElementById("doc-page-setup-dialog").open);
    assert.equal(await page.evaluate(() => document.activeElement?.id === "doc-editor"), true, "확인 closes with Enter and puts focus back in the editor");
    assert.deepEqual(errors, [], `pageerror: ${errors.join("; ")}`);
  }],

  ["Phase6 DOC C30: 저장 상태 문구는 타이틀바와 상태바에서 같고, 편집 중에는 숨기며 ⌘S 뒤 로컬 마지막 저장 시각을 갱신한다", async (page) => {
    await page.setViewportSize({ width: 1302, height: 945 });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e?.message || String(e)));
    await page.waitForSelector("#doc-editor");
    await lightMode(page);
    await assertLocalSaveStatus(page, "DOC initial");
    const initialSavedAt = (await saveStateSnapshot(page)).savedAt;
    assert.equal(await page.evaluate(() => document.getElementById("status-save-time").getBoundingClientRect().width > 0), true, "local saved time is visible at the right of the status bar");
    assert.equal(await page.evaluate(() => document.body.scrollWidth <= window.innerWidth), true, "status bar does not overflow the window");

    await page.click("#doc-editor p");
    await page.keyboard.type("추가");
    await page.waitForFunction(() => document.getElementById("app").dataset.saveState === "saving");
    const saving = await saveStateSnapshot(page);
    assert.equal(saving.title, "- 저장 중");
    assert.equal(saving.status, "저장 중");
    assert.equal(saving.timeHidden, true, "saved time is hidden while saving");
    assert.equal(saving.time, "");

    const mod = process.platform === "darwin" ? "Meta" : "Control";
    await page.keyboard.press(`${mod}+s`);
    await page.waitForFunction(() => document.getElementById("app").dataset.saveState === "saved", null, { timeout: 5000 });
    await assertLocalSaveStatus(page, "DOC after save");
    const saved = await saveStateSnapshot(page);
    assert.ok(saved.savedAt >= initialSavedAt, "⌘S records a new local save time");
    assert.match(await page.evaluate(() => document.getElementById("status-command-feedback").textContent), /문서 저장 완료/, "⌘S runs the save path");
    assert.deepEqual(errors, [], `pageerror: ${errors.join("; ")}`);
  }],
];

export const sheetPhase6Steps = [
  ["Phase6 SHEET C27: ⌘1/⌘K/⌘B·상황 메뉴·열/행 크기·시트 탭 드래그·C30 저장 상태", async (page) => {
    await page.setViewportSize({ width: 1302, height: 945 });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e?.message || String(e)));
    await page.waitForSelector("#pane-sheet td[data-cell]");
    await lightMode(page);
    await assertLocalSaveStatus(page, "SHEET");
    const mod = process.platform === "darwin" ? "Meta" : "Control";

    const b2 = page.locator('#pane-sheet td[data-cell="B2"]');
    await b2.click();
    await page.keyboard.press(`${mod}+b`);
    await page.waitForFunction(() => /font-weight:\s*(600|700|bold)|fontWeight/.test(document.querySelector('#pane-sheet td[data-cell="B2"]')?.getAttribute("style") || ""));
    await page.keyboard.press(`${mod}+1`);
    await page.waitForSelector("#sheet-numfmt-dialog[open]");
    assert.equal(await page.evaluate(() => document.getElementById("sheet-numfmt-dialog").contains(document.activeElement)), true, "⌘1 opens 셀 서식 with focus inside");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.getElementById("sheet-numfmt-dialog").open);
    await page.waitForFunction(() => document.activeElement?.dataset?.cell === "B2");

    await b2.click();
    await page.keyboard.press(`${mod}+a`);
    await page.waitForFunction(() => document.querySelector('#pane-sheet td[data-cell="A1"]')?.classList.contains("selected-cell"));
    assert.equal(await page.evaluate(() => document.querySelector('#pane-sheet td[data-cell="A1"]')?.classList.contains("selected-cell")), true, "⌘A selects the whole sheet and anchors at A1");
    await b2.click();
    await page.keyboard.press(`${mod}+k`);
    await page.waitForSelector("#sheet-link-dialog[open]");
    assert.equal(await page.evaluate(() => document.getElementById("sheet-link-dialog").contains(document.activeElement)), true, "⌘K opens 하이퍼링크 with focus inside");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.getElementById("sheet-link-dialog").open);

    await b2.click({ button: "right" });
    await page.waitForSelector("#sheet-cell-menu:not([hidden])");
    const ctx = await page.evaluate(() => {
      const menu = document.getElementById("sheet-cell-menu");
      return {
        focusInside: menu.contains(document.activeElement),
        format: menu.querySelector('[data-sheet-ctx="cell-format"] .md-shortcut')?.textContent,
        link: menu.querySelector('[data-sheet-ctx="link-edit"] .md-shortcut')?.textContent,
        cut: menu.querySelector('[data-sheet-ctx="clip-cut"] .md-shortcut')?.textContent,
        copy: menu.querySelector('[data-sheet-ctx="clip-copy"] .md-shortcut')?.textContent,
        paste: menu.querySelector('[data-sheet-ctx="clip-paste"] .md-shortcut')?.textContent,
      };
    });
    assert.equal(ctx.focusInside, true, "cell menu takes focus");
    assert.deepEqual([ctx.format, ctx.link, ctx.cut, ctx.copy, ctx.paste], ["1", "H", "X", "C", "V"].map(shortcut));
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.getElementById("sheet-cell-menu").hidden);
    await page.waitForFunction(() => document.activeElement?.dataset?.cell === "B2");

    const colHead = await rectOf(page, '#pane-sheet th[data-col="B"]');
    const colHandle = await rectOf(page, '#pane-sheet th[data-col="B"] .col-resizer');
    await dragBy(page, center(colHandle), 30, 0, 5);
    const colAfter = await rectOf(page, '#pane-sheet th[data-col="B"]');
    near(colAfter.w - colHead.w, 30, 2, "column header drag widens column B by the pointer distance");

    const rowHead = await rectOf(page, '#pane-sheet tr[data-row="3"]');
    const rowHandle = await rectOf(page, '#pane-sheet th[data-row="3"] .row-resizer');
    await dragBy(page, center(rowHandle), 0, 20, 5);
    const rowAfter = await rectOf(page, '#pane-sheet tr[data-row="3"]');
    near(rowAfter.h - rowHead.h, 20, 2, "row header drag makes row 3 taller by the pointer distance");

    await page.click("#btn-add-sheet-tab");
    await page.waitForFunction(() => document.querySelectorAll("#sheet-tab-bar .sheet-tab-btn").length === 2);
    const tabs = await page.$$eval("#sheet-tab-bar .sheet-tab-btn", (els) => els.map((el) => {
      const r = el.getBoundingClientRect();
      return { name: el.dataset.sheetTab, x: r.x, y: r.y, w: r.width, h: r.height };
    }));
    const [first, second] = tabs;
    await page.mouse.move(first.x + first.w / 2, first.y + first.h / 2);
    await page.mouse.down();
    await page.mouse.move(second.x + second.w - 2, second.y + second.h / 2, { steps: 8 });
    await page.mouse.up();
    await page.waitForFunction((firstName) => document.querySelector("#sheet-tab-bar .sheet-tab-btn")?.dataset.sheetTab !== firstName, first.name);
    assert.equal(await page.$eval("#sheet-tab-bar .sheet-tab-btn", (el) => el.dataset.sheetTab), second.name, "dragging a sheet tab moves it after its neighbour");
    await page.waitForFunction(() => !Array.from(document.querySelectorAll("#sheet-tab-bar .sheet-tab-btn")).some((el) => el.classList.contains("dragging")));
    assert.deepEqual(errors, [], `pageerror: ${errors.join("; ")}`);
  }],
];

export const slidePhase6Steps = [
  ["Phase6 SLIDE C27: ⌘B·F5/Esc·개체 이동/크기·썸네일 순서 변경·C30 저장 상태", async (page) => {
    await page.setViewportSize({ width: 1302, height: 945 });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e?.message || String(e)));
    await page.waitForSelector("#slide-thumb-list .slide-thumb");
    await lightMode(page);
    await assertLocalSaveStatus(page, "SLIDE");
    const mod = process.platform === "darwin" ? "Meta" : "Control";

    const id = await page.evaluate(() => window.__CONSORSOFFICE_SLIDE_CANVAS__.addElement({ kind: "textbox", x: 100, y: 100, w: 300, h: 120, text: "개체" })?.id);
    const card = `#slide-canvas-layer [data-element-id="${id}"]`;
    await page.waitForSelector(card);
    await page.click(card);
    await page.keyboard.press(`${mod}+b`);
    await page.waitForFunction((elementId) => window.__CONSORSOFFICE_SLIDE_CANVAS__.getElements().find((e) => e.id === elementId)?.bold === true, id);
    assert.equal(await page.evaluate(() => document.getElementById("btn-slide-style-bold")?.getAttribute("aria-pressed") === "true" || window.__CONSORSOFFICE_SLIDE_CANVAS__.getSelectedElement()?.bold === true), true, "⌘B bolds the selected slide object");

    await page.evaluate((elementId) => window.__CONSORSOFFICE_SLIDE_CANVAS__.selectElement(elementId), id);
    const cardBox = await rectOf(page, card);
    await page.mouse.move(cardBox.x + cardBox.w / 2, cardBox.y + cardBox.h / 2);
    await page.mouse.down();
    await page.mouse.move(cardBox.x + cardBox.w / 2 + 50, cardBox.y + cardBox.h / 2 + 20, { steps: 6 });
    await page.mouse.up();
    const moved = await page.evaluate((elementId) => {
      const e = window.__CONSORSOFFICE_SLIDE_CANVAS__.getElements().find((x) => x.id === elementId);
      return { x: e.x, y: e.y, w: e.w, h: e.h };
    }, id);
    assert.ok(moved.x > 100 && moved.y > 100, `object moved with the pointer (${JSON.stringify(moved)})`);
    const handle = await rectOf(page, `${card} .slide-el-handle[data-dir="se"]`);
    await dragBy(page, center(handle), 40, 25, 6);
    const resized = await page.evaluate((elementId) => {
      const e = window.__CONSORSOFFICE_SLIDE_CANVAS__.getElements().find((x) => x.id === elementId);
      return { x: e.x, y: e.y, w: e.w, h: e.h };
    }, id);
    assert.ok(resized.w > moved.w && resized.h > moved.h, `object resized with the pointer (${JSON.stringify(resized)})`);

    await page.keyboard.press("F5");
    await page.waitForSelector("#slide-show-overlay:not([hidden])");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.getElementById("slide-show-overlay").hidden === true || getComputedStyle(document.getElementById("slide-show-overlay")).display === "none");

    await page.click("#btn-add-slide");
    await page.waitForFunction(() => document.querySelectorAll("#slide-thumb-list .slide-thumb").length === 2);
    const deckBefore = await page.evaluate(() => window.__CONSORSOFFICE_OFFICE_PRINT__.slideDeckState.map((s) => (s.elements || []).length));
    assert.deepEqual(deckBefore, [1, 0], "slide 1 holds the edited object and slide 2 is empty");
    const thumbBoxes = await page.$$eval("#slide-thumb-list .slide-thumb", (els) => els.map((el) => {
      const r = el.getBoundingClientRect();
      return { idx: el.dataset.slideIdx, x: r.x, y: r.y, w: r.width, h: r.height };
    }));
    await page.mouse.move(thumbBoxes[0].x + thumbBoxes[0].w / 2, thumbBoxes[0].y + thumbBoxes[0].h / 2);
    await page.mouse.down();
    await page.mouse.move(thumbBoxes[0].x + thumbBoxes[0].w / 2, thumbBoxes[0].y + thumbBoxes[0].h / 2 + 10, { steps: 3 });
    await page.mouse.move(thumbBoxes[1].x + thumbBoxes[1].w / 2, thumbBoxes[1].y + thumbBoxes[1].h - 5, { steps: 8 });
    await page.mouse.up();
    await page.waitForFunction(() => {
      const deck = window.__CONSORSOFFICE_OFFICE_PRINT__.slideDeckState;
      return deck.length === 2 && (deck[0].elements || []).length === 0 && (deck[1].elements || []).length === 1;
    });
    assert.deepEqual(await page.evaluate(() => window.__CONSORSOFFICE_OFFICE_PRINT__.slideDeckState.map((s) => (s.elements || []).length)), [0, 1], "thumbnail drag moves slide 1 below slide 2");
    assert.deepEqual(errors, [], `pageerror: ${errors.join("; ")}`);
  }],
];
