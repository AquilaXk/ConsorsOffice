import assert from "node:assert/strict";

// 공식 UX 심층 검토 결함 8건 수정의 실제 WebKit 측정·동작.

const rect = (page, selector) => page.$eval(selector, (el) => {
  const r = el.getBoundingClientRect();
  return {
    x: +r.x.toFixed(2), y: +r.y.toFixed(2), w: +r.width.toFixed(2), h: +r.height.toFixed(2),
    right: +r.right.toFixed(2), bottom: +r.bottom.toFixed(2),
  };
});

async function setTheme(page, mode) {
  await page.evaluate((m) => window.__EASYOFFICE_THEME__.setMode(m), mode);
  await page.waitForFunction((m) => document.documentElement.dataset.themeEffective === m, mode);
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
}

async function waitRibbon(page) {
  await page.waitForFunction(() => document.getElementById("app")?.dataset.eoRibbonChrome === "true"
    && document.querySelectorAll("#eo-ribbon-tabs .eo-ribbon-tab").length > 0
    && Boolean(window.__EASYOFFICE_DOC_RUNS_UI__) && Boolean(window.__EASYOFFICE_PAGES_UI__));
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(done)))));
}

async function openTab(page, tab) {
  await page.click(`#eo-ribbon-tabs .eo-ribbon-tab[data-ribbon-tab="${tab}"]`);
  await page.waitForFunction((t) => document.getElementById("app")?.dataset.eoRibbonTab === t, tab);
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
}

const canvasStats = (page, selector) => page.$eval(selector, (canvas) => {
  const ctx = canvas.getContext("2d");
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  let max = 0; let bright = 0;
  for (let i = 0; i < data.length; i += 4) {
    const v = Math.max(data[i], data[i + 1], data[i + 2]);
    if (v > max) max = v;
    if (v > 120) bright += 1;
  }
  return { width: canvas.width, height: canvas.height, max, bright, corner: [data[0], data[1], data[2]] };
});

const fontMetrics = (page, module) => page.evaluate((mod) => {
  const input = document.getElementById(mod === "DOC" ? "doc-font-size-input" : "slide-font-size-input");
  const group = input.closest(".sb-size-group");
  const unit = group.querySelector(".sb-size-unit");
  const step = group.querySelector(".sb-stepper-col");
  const r = (el) => { const b = el.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height, right: b.right }; };
  const unitRect = r(unit);
  return {
    group: r(group), input: r(input), unit: unitRect, stepper: r(step),
    unitText: unit.textContent,
    unitFont: getComputedStyle(unit).fontSize,
    inputFont: getComputedStyle(input).fontSize,
    unitClipped: unitRect.w < 6 || unit.scrollWidth > unit.clientWidth + 1 || unitRect.right > r(step).x + 1,
  };
}, module);

const clipboardMetrics = (page, rootId, currentModule) => page.evaluate(([id, mod]) => {
  const bar = document.getElementById(id);
  const clip = bar.querySelector(".eo-home-clipboard");
  const visible = (el) => {
    if (!el || el.hidden || el.closest("[hidden]")) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  if (!clip || !visible(clip)) return { exists: false };
  const paste = clip.querySelector(".eo-home-clipboard-paste");
  const side = clip.querySelector(".eo-home-clipboard-side");
  const rows = [...clip.querySelectorAll(".eo-home-clipboard-row")].filter(visible);
  const commands = [...clip.querySelectorAll(".eo-home-clipboard-command")].filter(visible).map((btn) => {
    const r = btn.getBoundingClientRect();
    return {
      label: btn.querySelector(".tb-label")?.textContent?.trim(),
      aria: btn.getAttribute("aria-label"),
      x: +r.x.toFixed(2), y: +r.y.toFixed(2), w: +r.width.toFixed(2), h: +r.height.toFixed(2),
    };
  });
  const pasteRect = paste?.getBoundingClientRect();
  return {
    exists: true,
    module: mod,
    clip: (() => { const r = clip.getBoundingClientRect(); return { x: +r.x.toFixed(2), y: +r.y.toFixed(2), w: +r.width.toFixed(2), h: +r.height.toFixed(2) }; })(),
    paste: paste && visible(paste) ? {
      label: paste.querySelector(".tb-label")?.textContent?.trim(),
      x: +pasteRect.x.toFixed(2), y: +pasteRect.y.toFixed(2), w: +pasteRect.width.toFixed(2), h: +pasteRect.height.toFixed(2),
      right: +pasteRect.right.toFixed(2),
    } : null,
    side: side ? (() => { const r = side.getBoundingClientRect(); return { x: +r.x.toFixed(2), y: +r.y.toFixed(2), w: +r.width.toFixed(2), h: +r.height.toFixed(2) }; })() : null,
    rows: rows.length,
    commands,
    formatPainterInside: Boolean(clip.querySelector('[data-sheet-act="format-painter"]') || clip.querySelector('[data-studio-cmd="format-painter"]') || clip.querySelector("#btn-slide-format-painter")),
    separateSheetPainter: [...bar.querySelectorAll('.tb-group [data-sheet-act="format-painter"]')].some((btn) => visible(btn) && !clip.contains(btn)),
  };
}, [rootId, currentModule]);

function assertClipboard(metrics, module) {
  assert.equal(metrics.exists, true, `${module}: common clipboard group exists`);
  assert.ok(metrics.paste, `${module}: large paste button is visible`);
  assert.match(metrics.paste.label, /붙여넣기/, `${module}: paste label`);
  assert.ok(metrics.paste.w >= 36 && metrics.paste.h >= 38, `${module}: paste is the large left button ${JSON.stringify({ paste: metrics.paste, clip: metrics.clip })}`);
  assert.ok(metrics.side && metrics.paste.right <= metrics.side.x + 1, `${module}: paste sits left of the command column`);
  const expected = ["잘라내기", "복사", "서식 복사"];
  assert.deepEqual(metrics.commands.map((c) => c.label), expected, `${module}: clipboard commands are cut, copy and format painter only`);
  assert.equal(metrics.commands.some((c) => c.label === "애니메이션 복사"), false, `${module}: animation copy is not in the home clipboard group`);
  const cut = metrics.commands.find((c) => c.label === "잘라내기");
  const copy = metrics.commands.find((c) => c.label === "복사");
  const painter = metrics.commands.find((c) => c.label === "서식 복사");
  assert.ok(cut && copy && painter, `${module}: cut/copy/format painter present`);
  assert.ok(Math.abs(cut.y - copy.y) <= 1 && copy.x > cut.x, `${module}: cut and copy share the first row`);
  assert.ok(painter.y > cut.y + 4, `${module}: format painter is on the second row`);
  assert.ok(metrics.rows >= 2, `${module}: side column has two rows`);
  assert.equal(metrics.formatPainterInside, true, `${module}: format painter sits in the clipboard group`);
  assert.equal(metrics.separateSheetPainter, false, `${module}: no separate format painter group`);
}

async function narrowMetrics(page, module) {
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.waitForFunction((mod) => {
    const bar = mod === "SLIDE" ? document.getElementById("slide-toolbar") : document.getElementById("icon-toolbar");
    const prev = bar?.querySelector(".tb-scroll-nav-prev");
    return Boolean(prev && !prev.hidden);
  }, module);
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  return page.evaluate((mod) => {
    const bar = mod === "SLIDE" ? document.getElementById("slide-toolbar") : document.getElementById("icon-toolbar");
    const prev = bar.querySelector(".tb-scroll-nav-prev");
    const first = bar.querySelector(".tb-scroll-track > .tb-group, .tb-group");
    const p = prev.getBoundingClientRect();
    const g = first.getBoundingClientRect();
    return {
      navRight: +p.right.toFixed(2),
      firstLeft: +g.x.toFixed(2),
      paddingLeft: getComputedStyle(bar).paddingLeft,
    };
  }, module);
}

function assertNarrow(metrics, module) {
  assert.ok(metrics.navRight <= metrics.firstLeft + 0.5, `${module}: scroll nav (${metrics.navRight}) does not overlap first group (${metrics.firstLeft})`);
  assert.ok(parseFloat(metrics.paddingLeft) >= 28, `${module}: active scroll padding ${metrics.paddingLeft}`);
}

export const docOfficialUxFixSteps = [
  ["공식 UX DOC 홈: 값+pt 한 상자·공통 클립보드 그룹·좁은 창 스크롤 여백", async (page) => {
    await page.setViewportSize({ width: 1302, height: 945 });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e?.message ?? String(e)));
    await page.waitForSelector("#doc-editor");
    await waitRibbon(page);
    await setTheme(page, "light");

    const font = await fontMetrics(page, "DOC");
    assert.match(font.unitText, /^pt$/, "DOC size unit is pt");
    assert.equal(font.unitClipped, false, "DOC size unit is painted inside the box");
    assert.equal(font.unitFont, "12px", "DOC size unit font is the 12px control size");
    assert.equal(font.inputFont, "12px", "DOC size value font is the 12px control size");
    assert.ok(font.unit.right <= font.stepper.x + 1, "unit sits before the stepper");
    assert.ok(font.stepper.right <= font.group.right + 0.5, "stepper stays inside the box");

    const clip = await clipboardMetrics(page, "icon-toolbar", "DOC");
    assertClipboard(clip, "DOC");
    // The shared DOCS/SHEET group keeps the DOC painter visible and hides the SHEET one.
    assert.equal(clip.commands.some((c) => c.aria === "서식 복사"), true);

    await setTheme(page, "dark");
    const darkFont = await fontMetrics(page, "DOC");
    assert.equal(darkFont.unitClipped, false, "DOC dark: unit visible");
    assert.equal((await clipboardMetrics(page, "icon-toolbar", "DOC")).exists, true, "DOC dark: clipboard group exists");

    assertNarrow(await narrowMetrics(page, "DOC"), "DOC");
    assert.deepEqual(errors, [], `pageerror: ${errors.join("; ")}`);
  }],

  ["공식 UX DOC 눈금자: 밝게→어둡게 실시간 전환 뒤 새로 연 어둡게와 같은 배경", async (page) => {
    await page.setViewportSize({ width: 1302, height: 945 });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e?.message ?? String(e)));
    await page.waitForSelector("#doc-editor");
    await waitRibbon(page);
    await setTheme(page, "light");
    await setTheme(page, "dark");
    const live = await page.evaluate(() => {
      const canvas = document.querySelector("#h-ruler canvas");
      const ctx = canvas.getContext("2d");
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let max = 0;
      for (let i = 0; i < data.length; i += 4) max = Math.max(max, data[i], data[i + 1], data[i + 2]);
      return { corner: [data[0], data[1], data[2]], max };
    });
    const fresh = await page.context().newPage();
    try {
      await fresh.setViewportSize({ width: 1302, height: 945 });
      await fresh.goto(page.url());
      await fresh.waitForSelector("#doc-editor");
      await waitRibbon(fresh);
      await fresh.waitForFunction(() => document.documentElement.dataset.themeEffective === "dark");
      await fresh.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      const freshCanvas = await fresh.evaluate(() => {
        const canvas = document.querySelector("#h-ruler canvas");
        const ctx = canvas.getContext("2d");
        const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        let max = 0;
        for (let i = 0; i < data.length; i += 4) max = Math.max(max, data[i], data[i + 1], data[i + 2]);
        return { corner: [data[0], data[1], data[2]], max };
      });
      assert.deepEqual(live.corner, freshCanvas.corner, "DOC live dark ruler background matches a fresh dark window");
      assert.equal(live.max, freshCanvas.max, "DOC live dark ruler tick brightness matches a fresh dark window");
      assert.deepEqual(live.corner, [45, 51, 59], "DOC ruler margin uses the dark --ruler-bg token");
    } finally {
      await fresh.close();
    }
    assert.deepEqual(errors, [], `pageerror: ${errors.join("; ")}`);
  }],

  ["공식 UX DOC 페이지 설정: 640px 높이·입력칸 Enter 기본 실행·레이아웃 텍스트 방향", async (page) => {
    await page.setViewportSize({ width: 1302, height: 945 });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e?.message ?? String(e)));
    await page.waitForSelector("#doc-editor");
    await waitRibbon(page);
    await setTheme(page, "light");

    await page.evaluate(() => document.querySelector('.md-item[data-studio-menu-cmd="layout-paper"]').click());
    await page.waitForSelector("#doc-page-setup-dialog[open]");
    const dialog = await rect(page, "#doc-page-setup-dialog");
    assert.ok(Math.abs(dialog.w - 550) <= 1, `page setup width 550 (${dialog.w})`);
    assert.ok(Math.abs(dialog.h - 640) <= 2, `page setup height 640 (${dialog.h})`);
    const body = await page.$eval("#doc-page-setup-dialog .dialog-body", (el) => ({ client: el.clientHeight, scroll: el.scrollHeight }));
    assert.ok(body.scroll <= body.client + 1, `page setup body fits without scrolling (${body.scroll} <= ${body.client})`);
    await page.focus("#doc-ps-top");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => !document.getElementById("doc-page-setup-dialog").open);
    assert.equal(await page.evaluate(() => document.activeElement?.id === "doc-editor"), true, "Enter in a page setup field confirms and returns focus");

    await openTab(page, "layout");
    const layoutLabels = await page.evaluate(() => [...document.querySelectorAll("#eo-ribbon-tab-body .eo-ribbon-btn")].map((b) => b.getAttribute("aria-label")));
    assert.ok(layoutLabels.includes("텍스트 방향"), "DOC layout has 텍스트 방향");
    await page.evaluate(() => {
      const ed = document.getElementById("doc-editor");
      const p = ed.querySelector("p");
      const r = document.createRange();
      r.setStart(p.firstChild || p, 0);
      r.collapse(true);
      const sel = getSelection();
      sel.removeAllRanges();
      sel.addRange(r);
      ed.focus();
    });
    await page.click('#eo-ribbon-tab-body .eo-ribbon-btn[aria-label="텍스트 방향"]');
    await page.waitForFunction(() => document.querySelector("#doc-editor p")?.getAttribute("dir") === "rtl");
    await page.click('#eo-ribbon-tab-body .eo-ribbon-btn[aria-label="텍스트 방향"]');
    await page.waitForFunction(() => !document.querySelector("#doc-editor p")?.getAttribute("dir"));

    await openTab(page, "review");
    const reviewLabels = await page.evaluate(() => [...document.querySelectorAll("#eo-ribbon-tab-body .eo-ribbon-btn")].map((b) => b.getAttribute("aria-label")));
    assert.equal(reviewLabels.includes("맞춤법 및 문법 검사"), false, "no empty spelling button when that feature is out of scope");
    assert.deepEqual(errors, [], `pageerror: ${errors.join("; ")}`);
  }],
];

export const sheetOfficialUxFixSteps = [
  ["공식 UX SHEET 홈: 공통 클립보드 그룹(큰 붙여넣기+두 줄)·서식 복사 통합·좁은 창 스크롤 여백", async (page) => {
    await page.setViewportSize({ width: 1302, height: 945 });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e?.message ?? String(e)));
    await page.waitForSelector("#pane-sheet td[data-cell]");
    await waitRibbon(page);
    await setTheme(page, "light");

    const clip = await clipboardMetrics(page, "icon-toolbar", "SHEET");
    assertClipboard(clip, "SHEET");
    await setTheme(page, "dark");
    assert.equal((await clipboardMetrics(page, "icon-toolbar", "SHEET")).exists, true, "SHEET dark: clipboard group exists");
    assertNarrow(await narrowMetrics(page, "SHEET"), "SHEET");
    assert.deepEqual(errors, [], `pageerror: ${errors.join("; ")}`);
  }],
];

export const slideOfficialUxFixSteps = [
  ["공식 UX SLIDE 홈·기본 화면: 노트 기본 숨김·스테이지 세로 가운데·클립보드 명령 복원·좁은 창 스크롤 여백", async (page) => {
    await page.setViewportSize({ width: 1302, height: 945 });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e?.message ?? String(e)));
    await page.waitForSelector("#slide-thumb-list .slide-thumb");
    await waitRibbon(page);
    await setTheme(page, "light");

    assert.equal(await page.$eval(".slide-notes-box", (el) => el.hidden), true, "SLIDE notes box is hidden by default");
    const stage = await rect(page, "#slide-stage-box");
    const col = await rect(page, ".slide-main-col");
    assert.ok(Math.abs((stage.y + stage.h / 2) - (col.y + col.h / 2)) <= 2, `SLIDE stage is vertically centered (${stage.y + stage.h / 2} vs ${col.y + col.h / 2})`);
    const font = await fontMetrics(page, "SLIDE");
    assert.equal(font.unitClipped, false, "SLIDE size unit is painted inside the box");
    assert.match(font.unitText, /^pt$/, "SLIDE size unit is pt");
    assert.equal(font.unitFont, "12px", "SLIDE size unit font is the 12px control size");
    assert.equal(font.inputFont, "12px", "SLIDE size value font is the 12px control size");

    const clip = await clipboardMetrics(page, "slide-toolbar", "SLIDE");
    assertClipboard(clip, "SLIDE");
    await page.click("#slide-toolbar .eo-home-clipboard-paste");
    await page.waitForFunction(() => document.getElementById("status-command-feedback")?.textContent?.includes("붙여넣을 슬라이드 개체"));
    await page.click("#slide-toolbar .eo-home-clipboard [aria-label='잘라내기']");
    await page.waitForFunction(() => document.getElementById("status-command-feedback")?.textContent?.includes("잘라낼 슬라이드 개체"));
    assert.equal(await page.evaluate(() => Boolean(document.getElementById("btn-slide-anim-painter")?.closest("[hidden]"))), true, "SLIDE animation copy button stays off the home toolbar");

    await openTab(page, "animation");
    const animCopy = await page.evaluate(() => {
      const btn = document.getElementById("btn-slide-anim-painter");
      const body = document.getElementById("eo-ribbon-tab-body");
      const group = btn?.closest(".eo-ribbon-tab-group");
      const r = btn?.getBoundingClientRect();
      return {
        exists: Boolean(btn),
        visible: Boolean(btn && !btn.hidden && !btn.closest("[hidden]") && r.width > 0 && r.height > 0),
        inTabBody: Boolean(btn && body?.contains(btn)),
        groupLabel: group?.getAttribute("aria-label") || null,
        label: btn?.getAttribute("aria-label") || null,
        hasIcon: Boolean(btn?.querySelector(".eo-ribbon-btn-icon svg.eo-icon")),
      };
    });
    assert.equal(animCopy.exists, true, "SLIDE animation tab has the animation copy button");
    assert.equal(animCopy.visible, true, "SLIDE animation copy button is visible in the animation tab");
    assert.equal(animCopy.inTabBody, true, "SLIDE animation copy button lives in the ribbon tab body");
    assert.equal(animCopy.groupLabel, "애니메이션", "SLIDE animation copy sits in the animation ribbon group");
    assert.equal(animCopy.label, "애니메이션 복사");
    assert.equal(animCopy.hasIcon, true, "SLIDE animation copy button draws its SVG icon");
    await page.click("#eo-ribbon-tab-body #btn-slide-anim-painter");
    await page.waitForFunction(() => document.getElementById("status-command-feedback")?.textContent?.includes("애니메이션을 복사할 개체"));
    await openTab(page, "home");
    assertClipboard(await clipboardMetrics(page, "slide-toolbar", "SLIDE"), "SLIDE");

    await openTab(page, "view");
    const notesBtn = page.locator('#eo-ribbon-tab-body .eo-ribbon-btn[aria-label="슬라이드 노트"]');
    await notesBtn.click();
    await page.waitForFunction(() => document.querySelector(".slide-notes-box").hidden === false);
    assert.equal(await notesBtn.getAttribute("aria-pressed"), "true", "슬라이드 노트 button pressed when notes shown");
    await notesBtn.click();
    await page.waitForFunction(() => document.querySelector(".slide-notes-box").hidden === true);
    await openTab(page, "home");

    await setTheme(page, "dark");
    const darkFont = await fontMetrics(page, "SLIDE");
    assert.equal(darkFont.unitClipped, false, "SLIDE dark: unit visible");
    assert.equal((await clipboardMetrics(page, "slide-toolbar", "SLIDE")).exists, true, "SLIDE dark: clipboard group exists");
    assertNarrow(await narrowMetrics(page, "SLIDE"), "SLIDE");
    assert.deepEqual(errors, [], `pageerror: ${errors.join("; ")}`);
  }],

  ["공식 UX SLIDE 눈금자: 밝게→어둡게 실시간 전환 뒤 새로 연 어둡게와 같은 밝기", async (page) => {
    await page.setViewportSize({ width: 1302, height: 945 });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e?.message ?? String(e)));
    await page.waitForSelector("#slide-thumb-list .slide-thumb");
    await waitRibbon(page);
    await setTheme(page, "light");
    await setTheme(page, "dark");
    const liveH = await canvasStats(page, "#slide-ruler-h canvas");
    const liveV = await canvasStats(page, "#slide-ruler-v canvas");
    const fresh = await page.context().newPage();
    try {
      await fresh.setViewportSize({ width: 1302, height: 945 });
      await fresh.goto(page.url());
      await fresh.waitForSelector("#slide-thumb-list .slide-thumb");
      await waitRibbon(fresh);
      await fresh.waitForFunction(() => document.documentElement.dataset.themeEffective === "dark");
      await fresh.evaluate(() => window.dispatchEvent(new Event("resize")));
      await fresh.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      const freshStats = await fresh.evaluate(() => {
        const stats = (canvas) => { const ctx = canvas.getContext("2d"); const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data; let max = 0; let bright = 0; for (let i = 0; i < data.length; i += 4) { const v = Math.max(data[i], data[i + 1], data[i + 2]); if (v > max) max = v; if (v > 120) bright += 1; } return { width: canvas.width, height: canvas.height, max, bright }; };
        return { h: stats(document.querySelector("#slide-ruler-h canvas")), v: stats(document.querySelector("#slide-ruler-v canvas")) };
      });
      assert.equal(liveH.width, freshStats.h.width, "SLIDE live dark horizontal ruler canvas width matches fresh dark");
      assert.equal(liveH.height, freshStats.h.height, "SLIDE live dark horizontal ruler canvas height matches fresh dark");
      assert.equal(liveV.width, freshStats.v.width, "SLIDE live dark vertical ruler canvas width matches fresh dark");
      assert.equal(liveV.height, freshStats.v.height, "SLIDE live dark vertical ruler canvas height matches fresh dark");
      assert.equal(liveH.max, freshStats.h.max, "SLIDE live dark horizontal ruler max brightness matches fresh dark");
      assert.equal(liveV.max, freshStats.v.max, "SLIDE live dark vertical ruler max brightness matches fresh dark");
      assert.equal(liveH.bright, freshStats.h.bright, `SLIDE live dark horizontal bright pixel count matches fresh dark (${liveH.bright} vs ${freshStats.h.bright})`);
      assert.equal(liveV.bright, freshStats.v.bright, `SLIDE live dark vertical bright pixel count matches fresh dark (${liveV.bright} vs ${freshStats.v.bright})`);
      assert.ok(liveH.max >= 250, `SLIDE live dark horizontal ruler max brightness is visible (${liveH.max})`);
      assert.ok(liveV.max >= 250, `SLIDE live dark vertical ruler max brightness is visible (${liveV.max})`);
    } finally {
      await fresh.close();
    }
    assert.deepEqual(errors, [], `pageerror: ${errors.join("; ")}`);
  }],
];
