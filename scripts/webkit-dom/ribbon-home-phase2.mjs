import assert from "node:assert/strict";

// 2단계 홈 탭 서식 리본(C05·C07)과 테마·전환·애니메이션 갤러리(C28)를 실제 WebKit 레이아웃에서 잰다.
const trackPageErrors = (page) => {
  const errs = [];
  page.on("pageerror", (e) => errs.push(e?.message || String(e)));
  return errs;
};

const styleGalleryMetrics = (page) => page.evaluate(() => {
  const round = (n) => Math.round(n * 100) / 100;
  return [...document.querySelectorAll(".eo-style-tile")].map((tile) => {
    const tr = tile.getBoundingClientRect();
    const cs = getComputedStyle(tile);
    const preview = tile.querySelector(".eo-style-tile-preview");
    const label = tile.querySelector(".eo-style-tile-label");
    const pr = preview.getBoundingClientRect();
    const lr = label.getBoundingClientRect();
    const left = tr.left + parseFloat(cs.borderLeftWidth) + parseFloat(cs.paddingLeft);
    const right = tr.right - parseFloat(cs.borderRightWidth) - parseFloat(cs.paddingRight);
    const top = tr.top + parseFloat(cs.borderTopWidth) + parseFloat(cs.paddingTop);
    const bottom = tr.bottom - parseFloat(cs.borderBottomWidth) - parseFloat(cs.paddingBottom);
    const inside = (r) => r.left >= left - 0.01 && r.right <= right + 0.01 && r.top >= top - 0.01 && r.bottom <= bottom + 0.01;
    return {
      style: tile.dataset.style,
      tile: { w: round(tr.width), h: round(tr.height) },
      scroll: { sw: tile.scrollWidth, sh: tile.scrollHeight, cw: tile.clientWidth, ch: tile.clientHeight },
      preview: {
        font: getComputedStyle(preview).fontSize,
        weight: getComputedStyle(preview).fontWeight,
        style: getComputedStyle(preview).fontStyle,
        w: round(pr.width),
        h: round(pr.height),
        inside: inside(pr),
      },
      label: { font: getComputedStyle(label).fontSize, w: round(lr.width), h: round(lr.height), inside: inside(lr) },
      gap: round(lr.top - pr.bottom),
      overlap: round(Math.max(0, pr.bottom - lr.top)),
    };
  });
});

export const docRibbonHomePhase2Steps = [
  ["Phase2 DOC·Pages 홈: 스타일 갤러리 6타일 65×62·미리보기 11px가 셀 안에 넘침·잘림·겹침 없이 들어간다", async (page) => {
    const errs = trackPageErrors(page);
    for (const pages of [false, true]) {
      if (pages) {
        await page.evaluate(() => {
          document.getElementById("doc-editor").dataset.eoDocFlavor = "pages";
          window.__CONSORSOFFICE_ACTIVATE_MODULE__("DOC");
        });
        await page.waitForFunction(() => document.getElementById("eo-titlebar-file-icon")?.dataset.icon === "file-pages"
          && document.querySelectorAll(".eo-style-tile").length === 6);
      }
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      const tiles = await styleGalleryMetrics(page);
      assert.deepEqual(tiles.map((t) => t.style), ["표준", "간격 없음", "제목 1", "제목 2", "제목 3", "제목 4"], `${pages ? "Pages" : "DOC"}: 타일 6개`);
      for (const tile of tiles) {
        const where = `${pages ? "Pages" : "DOC"} ${tile.style}`;
        assert.deepEqual(tile.tile, { w: 65, h: 62 }, `${where}: 타일 65×62`);
        assert.equal(tile.preview.font, "11px", `${where}: 미리보기 11px`);
        assert.equal(tile.label.font, "11px", `${where}: 라벨 11px`);
        assert.equal(tile.preview.inside, true, `${where}: 미리보기 글자가 안쪽 여백 안에 든다`);
        assert.equal(tile.label.inside, true, `${where}: 라벨 글자가 안쪽 여백 안에 든다`);
        assert.equal(tile.scroll.sw <= tile.scroll.cw && tile.scroll.sh <= tile.scroll.ch, true, `${where}: 가로·세로 넘침 없음`);
        assert.equal(tile.overlap, 0, `${where}: 미리보기와 라벨 겹침 없음`);
        assert.ok(tile.gap >= 0, `${where}: 미리보기 아래 라벨`);
      }
    }
    assert.deepEqual(errs, [], `pageerror: ${errs.join("; ")}`);
  }],

  ["Phase2 DOC 홈: 글꼴 136×24·크기 88×24·스타일 갤러리·크기 목록 8~72", async (page) => {
    const errs = trackPageErrors(page);
    const metrics = await page.evaluate(() => {
      const rect = (el) => {
        const r = el.getBoundingClientRect();
        return { w: Math.round(r.width * 100) / 100, h: Math.round(r.height * 100) / 100 };
      };
      const fontWrap = document.getElementById("doc-font-select").closest(".custom-select");
      const sizeGroup = document.getElementById("doc-font-size-input").closest(".sb-size-group");
      return {
        font: rect(fontWrap.querySelector(".custom-select-trigger")),
        size: rect(sizeGroup),
        tiles: [...document.querySelectorAll(".eo-style-tile")].map((t) => t.dataset.style),
        iconRow: rect(document.getElementById("icon-toolbar")),
        styleRow: rect(document.getElementById("doc-style-bar")),
      };
    });
    assert.deepEqual(metrics.font, { w: 136, h: 24 }, "글꼴 상자 136×24 (--control-width-md, PD-1093)");
    assert.deepEqual(metrics.size, { w: 88, h: 24 }, "크기 상자 88×24 (--control-width-sm, PD-1093)");
    assert.deepEqual(metrics.tiles, ["표준", "간격 없음", "제목 1", "제목 2", "제목 3", "제목 4"]);
    assert.equal(metrics.iconRow.h, 80, "홈 리본 한 밴드 80pt");
    assert.equal(metrics.styleRow.h, 0, "둘째 도구줄 밴드가 없다");

    await page.click("#doc-font-size-input");
    await page.waitForSelector(".eo-size-menu:not([hidden])");
    const sizes = await page.evaluate(() => [...document.querySelectorAll(".eo-size-menu .eo-size-option")].map((b) => Number(b.dataset.size)));
    assert.deepEqual(sizes, [8, 9, 10, 11, 12, 14, 16, 18, 20, 22, 24, 26, 28, 36, 48, 72]);
    const menuBox = await page.evaluate(() => {
      const r = document.querySelector(".eo-size-menu").getBoundingClientRect();
      return { h: Math.round(r.height), bottom: r.bottom, vh: window.innerHeight };
    });
    assert.ok(menuBox.h > 280 && menuBox.bottom <= menuBox.vh, "크기 목록이 화면 안에 펼쳐진다");
    await page.click('.eo-size-option[data-size="14"]');
    assert.equal(Number(await page.evaluate(() => document.getElementById("doc-font-size-input").value)), 14);
    assert.equal(await page.evaluate(() => document.querySelector(".eo-size-menu").hidden), true);
    assert.deepEqual(errs, [], `pageerror: ${errs.join("; ")}`);
  }],
];

export const sheetRibbonHomePhase2Steps = [
  ["Phase2 SHEET 홈: 글꼴 136·크기 136·표시 형식 136×24와 12종 목록·굵게 적용", async (page) => {
    const errs = trackPageErrors(page);
    const metrics = await page.evaluate(() => {
      const rect = (el) => {
        const r = el.getBoundingClientRect();
        return { w: Math.round(r.width * 100) / 100, h: Math.round(r.height * 100) / 100 };
      };
      return {
        font: rect(document.querySelector('#icon-toolbar .custom-select[data-select-id="sheet-font-select"] .custom-select-trigger')),
        size: rect(document.querySelector('#icon-toolbar .custom-select[data-select-id="sheet-font-size-input"] .custom-select-trigger')),
        format: rect(document.querySelector('.custom-select[data-select-id="sheet-numfmt-combo"] .custom-select-trigger')),
        fontValue: document.getElementById("sheet-font-select").value,
        sizeValue: document.getElementById("sheet-font-size-input").value,
        formatOptions: [...document.getElementById("sheet-numfmt-combo").querySelectorAll("option")].map((o) => o.textContent),
        hasFillBar: Boolean(document.getElementById("sheet-fill-host").closest(".eo-home-sheet-font")),
        merge: Boolean(document.getElementById("btn-sheet-home-merge")),
        cf: Boolean(document.getElementById("btn-sheet-home-cf")),
        sort: Boolean(document.getElementById("btn-sheet-home-sort")),
      };
    });
    assert.deepEqual(metrics.font, { w: 136, h: 24 }, "SHEET 글꼴 136×24 (--control-width-md, PD-1093)");
    assert.deepEqual(metrics.size, { w: 136, h: 24 }, "SHEET 크기 136×24 (--control-width-md, PD-1093)");
    assert.deepEqual(metrics.format, { w: 136, h: 24 }, "SHEET 표시 형식 136×24 (--control-width-md, PD-1093)");
    assert.equal(metrics.fontValue, "맑은 고딕");
    assert.equal(metrics.sizeValue, "11");
    assert.deepEqual(metrics.formatOptions, ["일반", "숫자", "통화", "회계", "간단한 날짜", "자세한 날짜", "시간", "백분율", "분수", "지수", "텍스트", "사용자 지정…"]);
    assert.equal(metrics.hasFillBar && metrics.merge && metrics.cf && metrics.sort, true);

    await page.click('.custom-select[data-select-id="sheet-numfmt-combo"] .custom-select-trigger');
    await page.waitForSelector('.custom-select[data-select-id="sheet-numfmt-combo"].open');
    const visibleRows = await page.evaluate(() => {
      const menu = document.querySelector('.custom-select[data-select-id="sheet-numfmt-combo"] .custom-select-menu');
      const rows = [...menu.querySelectorAll(".custom-select-option")];
      const mr = menu.getBoundingClientRect();
      return { total: rows.length, visible: rows.filter((r) => r.getBoundingClientRect().bottom <= mr.bottom + 1).length };
    });
    assert.equal(visibleRows.total, 12);
    assert.equal(visibleRows.visible, 12, "표시 형식 12종이 스크롤 없이 보인다");
    await page.keyboard.press("Escape");

    await page.click('#pane-sheet td[data-cell="B2"]');
    await page.click("#btn-sheet-home-bold");
    await page.waitForFunction(() => document.querySelector('#pane-sheet td[data-cell="B2"]').style.fontWeight === "600");
    assert.equal(await page.evaluate(() => document.getElementById("btn-sheet-home-bold").getAttribute("aria-pressed")), "true");
    assert.deepEqual(errs, [], `pageerror: ${errs.join("; ")}`);
  }],
];

export const slideRibbonHomePhase2Steps = [
  ["Phase2 SLIDE 홈: 글꼴 136·크기 88·도형 갤러리 39종 3줄·전환/애니메이션/테마 갤러리", async (page) => {
    const errs = trackPageErrors(page);
    const metrics = await page.evaluate(() => {
      const rect = (el) => {
        const r = el.getBoundingClientRect();
        return { w: Math.round(r.width * 100) / 100, h: Math.round(r.height * 100) / 100 };
      };
      const tiles = [...document.querySelectorAll(".eo-shape-tile")];
      return {
        font: rect(document.querySelector('#slide-style-bar .custom-select[data-select-id="slide-font-select"] .custom-select-trigger')),
        size: rect(document.getElementById("slide-font-size-input").closest(".sb-size-group")),
        count: tiles.length,
        rows: new Set(tiles.map((t) => Math.round(t.getBoundingClientRect().top))).size,
        top: Boolean(document.getElementById("btn-slide-home-strike")),
        name: document.getElementById("slide-font-select").value,
      };
    });
    assert.deepEqual(metrics.font, { w: 136, h: 24 }, "SLIDE 글꼴 136×24 (--control-width-md, PD-1093)");
    assert.deepEqual(metrics.size, { w: 88, h: 24 }, "SLIDE 크기 88×24 (--control-width-sm, PD-1093)");
    assert.equal(metrics.count, 39);
    assert.equal(metrics.rows, 3, "도형 갤러리는 세 줄");
    assert.equal(metrics.top, true);
    assert.equal(metrics.name, "맑은 고딕");

    await page.click('.eo-shape-tile[data-shape="ellipse"]');
    await page.waitForFunction(() => window.__CONSORSOFFICE_SLIDE_CANVAS__.getElements().length === 1);
    assert.equal(await page.evaluate(() => window.__CONSORSOFFICE_SLIDE_CANVAS__.getElements()[0].shapeType), "ellipse");
    await page.click('.eo-ribbon-tab[data-ribbon-tab="transition"]');
    await page.waitForSelector(".eo-ribbon-transition-gallery .eo-ribbon-gallery-tile");
    assert.equal(await page.evaluate(() => document.querySelectorAll(".eo-ribbon-transition-gallery .eo-ribbon-gallery-tile").length), 52, "전환 갤러리 52종 (PD-1104)");
    await page.evaluate(() => {
      const tile = [...document.querySelectorAll(".eo-ribbon-transition-gallery .eo-ribbon-gallery-tile")].find((t) => t.dataset.transition === "fade");
      tile.click();
    });
    assert.equal(await page.evaluate(() => document.getElementById("slide-transition-select").value), "fade");
    await page.click('.eo-ribbon-tab[data-ribbon-tab="animation"]');
    await page.waitForSelector(".eo-ribbon-animation-gallery .eo-ribbon-gallery-tile");
    assert.ok((await page.evaluate(() => document.querySelectorAll(".eo-ribbon-animation-gallery .eo-ribbon-gallery-tile").length)) >= 8);
    await page.click('.eo-ribbon-tab[data-ribbon-tab="design"]');
    await page.waitForSelector(".eo-ribbon-theme-tile");
    assert.ok((await page.evaluate(() => document.querySelectorAll(".eo-ribbon-theme-tile").length)) >= 8);
    assert.deepEqual(errs, [], `pageerror: ${errs.join("; ")}`);
  }],
];
