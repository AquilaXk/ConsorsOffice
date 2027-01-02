import assert from "node:assert/strict";

// 4단계 나머지 리본 탭(C06·C28·C29)과 눈금자 후속(C15·C16) 실제 WebKit 측정·동작.

const rectOf = (page, selector) => page.$eval(selector, (el) => {
  const r = el.getBoundingClientRect();
  return { x: +r.x.toFixed(2), y: +r.y.toFixed(2), w: +r.width.toFixed(2), h: +r.height.toFixed(2) };
});

async function lightMode(page) {
  await page.evaluate(() => window.__CONSORSOFFICE_THEME__.setMode("light"));
  await page.waitForFunction(() => document.documentElement.dataset.themeEffective === "light");
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
}

async function openTab(page, module, tab) {
  await page.click(`#eo-ribbon-tabs .eo-ribbon-tab[data-ribbon-tab="${tab}"]`);
  await page.waitForFunction((t) => document.getElementById("app")?.dataset.eoRibbonTab === t, tab);
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
}

export const docPhase4Steps = [
  ["Phase4 DOC: 보기 탭 그룹·체크박스·눈금자 탭 선택 상자·기본 표시와 숨김", async (page) => {
    await page.setViewportSize({ width: 1302, height: 945 });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e?.message || String(e)));
    await page.waitForSelector("#doc-editor");
    await lightMode(page);
    await openTab(page, "DOC", "view");
    const body = await rectOf(page, "#eo-ribbon-tab-body");
    assert.equal(body.h, 80, "리본 80pt");
    const layout = await page.evaluate(() => {
      const bodyEl = document.getElementById("eo-ribbon-tab-body");
      const labels = [...bodyEl.querySelectorAll(".eo-ribbon-btn")].map((b) => b.getAttribute("aria-label"));
      const checks = [...bodyEl.querySelectorAll("input[data-eo-ribbon-setting]")].map((i) => i.getAttribute("aria-label"));
      return { labels, checks, overflow: bodyEl.scrollWidth - bodyEl.clientWidth };
    });
    for (const label of ["인쇄 모양", "텍스트 재정렬", "여백없이 보기", "읽기 모드", "발표 모드", "확대/축소", "100%", "한 페이지", "두 페이지", "페이지 너비", "눈금자", "눈금선", "편안하게 화면보기"]) {
      assert.ok(layout.labels.includes(label), `DOC 보기 버튼 ${label}`);
    }
    assert.deepEqual(layout.checks, ["탭 문자", "공백", "단락 기호", "개체의 기준 위치"]);
    assert.ok(layout.overflow <= 1, `리본 내용이 넘치지 않는다 (${layout.overflow})`);
    assert.equal(await page.evaluate(() => document.getElementById("app").dataset.docRuler), "hidden", "DOC 눈금자는 기본 숨김");
    assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById("h-ruler")).display), "none");
    const rulerBtn = '#eo-ribbon-tab-body .eo-ribbon-btn[aria-label="눈금자"]';
    await page.click(rulerBtn);
    await page.waitForFunction(() => !document.getElementById("app").dataset.docRuler);
    assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById("h-ruler")).display), "block");
    const tabBox = await rectOf(page, "#ruler-corner .ruler-tab-selector");
    assert.deepEqual(tabBox.w, 17, "탭 선택 상자 17pt");
    assert.deepEqual(tabBox.h, 16, "탭 선택 상자 16pt");
    const vRuler = await rectOf(page, "#v-ruler");
    assert.equal(vRuler.w, 24, "DOC 세로 눈금자 24pt");
    const hRuler = await rectOf(page, "#h-ruler");
    assert.equal(hRuler.h, 20, "DOC 가로 눈금자 20pt");
    await page.click(rulerBtn);
    await page.waitForFunction(() => document.getElementById("app").dataset.docRuler === "hidden");
    assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById("h-ruler")).display), "none");
    await page.click('#eo-ribbon-tab-body input[aria-label="탭 문자"]');
    await page.waitForFunction(() => document.documentElement.dataset.eoShowTabMarks === "true");
    await page.click("#eo-ribbon-tab-body .eo-ribbon-btn[aria-label='인쇄 모양']");
    assert.deepEqual(errors, [], `pageerror: ${errors.join("; ")}`);
  }],
];

export const sheetPhase4Steps = [
  ["Phase4 SHEET: 함수 범주 12·함수 삽입·계산 옵션·정렬·보기 체크박스", async (page) => {
    await page.setViewportSize({ width: 1302, height: 945 });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e?.message || String(e)));
    await page.waitForSelector("#pane-sheet td[data-cell]");
    await lightMode(page);
    await openTab(page, "SHEET", "formula");
    const categories = await page.evaluate(() => [...document.querySelectorAll(".eo-ribbon-fn-group .eo-ribbon-btn")].map((b) => b.getAttribute("aria-label")));
    assert.deepEqual(categories, ["자동 합계", "최근 항목", "재무", "논리", "텍스트", "날짜 및 시간", "찾기/참조 영역", "수학/삼각", "통계", "호환성", "공학", "정보"]);
    await page.click('.eo-ribbon-fn-group .eo-ribbon-btn[aria-label="재무"]');
    await page.waitForSelector("#sheet-fn-dialog[open]");
    const dialogWidth = await page.$eval("#sheet-fn-dialog", (el) => {
      const r = el.getBoundingClientRect();
      return { fits: el.scrollWidth <= el.clientWidth + 1, w: Math.round(r.width) };
    });
    assert.ok(dialogWidth.fits, "함수 삽입 대화상자 잘림 없음");
    assert.equal(await page.inputValue("#sheet-fn-category"), "financial");
    await page.click('#sheet-fn-list button[data-fn-name="PMT"]');
    await page.click("#btn-sheet-fn-ok");
    await page.waitForFunction(() => !document.getElementById("sheet-fn-dialog").open);
    assert.equal(await page.inputValue("#formula-input"), "=PMT(");
    await page.click('#eo-ribbon-tab-body .eo-ribbon-btn[aria-label="계산 옵션"]');
    await page.waitForSelector("#sheet-calc-options-menu:not([hidden])");
    await page.click('#sheet-calc-options-menu .md-item[data-calc-option="manual"]');
    await page.waitForFunction(() => document.querySelector('.md-item[data-sheet-act="calc-manual"]')?.getAttribute("aria-checked") === "true");
    assert.equal(await page.evaluate(() => window.__CONSORSOFFICE_SHEET_CALC_OPTIONS__.mode()), "manual");

    // 정렬: A1:A3에 3,1,2를 넣고 오름차순 정렬 단추를 누른다.
    await page.click('#pane-sheet td[data-cell="A1"]');
    for (const value of ["3", "1", "2"]) {
      await page.keyboard.type(value);
      await page.keyboard.press("Enter");
    }
    await page.click('#pane-sheet td[data-cell="A1"]');
    await page.keyboard.down("Shift");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.up("Shift");
    await openTab(page, "SHEET", "data");
    await page.click('#eo-ribbon-tab-body .eo-ribbon-btn[aria-label="오름차순 정렬"]');
    await page.waitForFunction(() => document.querySelector('#pane-sheet td[data-cell="A1"]')?.textContent === "1");
    assert.equal(await page.textContent('#pane-sheet td[data-cell="A3"]'), "3", "내림차순이 아닌 오름차순 정렬");
    await page.click('#eo-ribbon-tab-body .eo-ribbon-btn[aria-label="필터"]');
    await page.waitForFunction(() => document.querySelector('.md-item[data-sheet-act="filter-toggle"]')?.getAttribute("aria-checked") === "true");
    await page.click('#eo-ribbon-tab-body .eo-ribbon-btn[aria-label="필터"]');

    await openTab(page, "SHEET", "view");
    const view = await page.evaluate(() => {
      const body = document.getElementById("eo-ribbon-tab-body");
      return {
        labels: [
          ...[...body.querySelectorAll("button")].map((b) => b.getAttribute("aria-label") || b.textContent.trim()),
          ...[...body.querySelectorAll("input[data-eo-ribbon-setting]")].map((i) => i.getAttribute("aria-label")),
        ],
        overflow: body.scrollWidth - body.clientWidth,
      };
    });
    for (const label of ["기본", "페이지 나누기 미리 보기", "읽기 모드", "발표 모드", "확대/축소", "100%", "선택 영역 확대/축소", "편안하게 화면보기", "틀 고정", "눈금선", "머리글", "선택 셀 행/열 표시", "페이지 나누기", "0 값이 있는 셀에 0 표시"]) {
      assert.ok(view.labels.includes(label), `SHEET 보기 ${label}`);
    }
    assert.ok(view.overflow <= 1, `SHEET 보기 리본 넘침 없음 (${view.overflow})`);
    await page.click('#eo-ribbon-tab-body input[aria-label="눈금선"]');
    await page.waitForFunction(() => document.getElementById("sheet-grid").dataset.gridlines === "off");
    await page.click('#eo-ribbon-tab-body input[aria-label="눈금선"]');
    await page.waitForFunction(() => document.getElementById("sheet-grid").dataset.gridlines === "on");
    await page.click('#eo-ribbon-tab-body input[aria-label="0 값이 있는 셀에 0 표시"]');
    await page.waitForFunction(() => window.__CONSORSOFFICE_OFFICE_OPTIONS__.sheetShowZeros() === false);
    assert.deepEqual(errors, [], `pageerror: ${errors.join("; ")}`);
  }],
];

export const slidePhase4Steps = [
  ["Phase4 SLIDE: 스테이지 바깥 눈금자(20/25, 0 중심)·전환/애니메이션/슬라이드 쇼/보기 리본 동작", async (page) => {
    await page.setViewportSize({ width: 1302, height: 945 });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e?.message || String(e)));
    await page.waitForSelector("#slide-thumb-list .slide-thumb");
    await lightMode(page);
    await openTab(page, "SLIDE", "view");
    const hRuler = await rectOf(page, "#slide-ruler-h");
    const vRuler = await rectOf(page, "#slide-ruler-v");
    const stage = await rectOf(page, "#slide-stage-box");
    assert.equal(hRuler.x, stage.x, "가로 눈금자는 스테이지 왼쪽에 맞춘다");
    assert.equal(hRuler.w, stage.w, "가로 눈금자는 스테이지 폭에 맞춘다");
    assert.equal(hRuler.y, 150, "가로 눈금자는 작업 영역 맨 위");
    assert.equal(hRuler.h, 20, "가로 눈금자 높이 20pt");
    assert.equal(vRuler.w, 25, "세로 눈금자 폭 25pt");
    assert.ok(Math.abs(vRuler.y - stage.y) <= 1 && Math.abs(vRuler.h - stage.h) <= 1, "세로 눈금자는 스테이지 높이에 맞춘다");
    assert.ok(vRuler.x + vRuler.w <= stage.x, "세로 눈금자는 스테이지 바깥 왼쪽");
    const ink = await page.evaluate(() => {
      const canvas = document.querySelector("#slide-ruler-h .ruler-canvas");
      const ctx = canvas.getContext("2d");
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let count = 0;
      for (let i = 3; i < data.length; i += 4) if (data[i] > 0) count += 1;
      return count;
    });
    assert.ok(ink > 100, `눈금자 캔버스가 그려진다 (${ink})`);
    const viewBox = await page.evaluate(() => {
      const body = document.getElementById("eo-ribbon-tab-body");
      return {
        labels: [...body.querySelectorAll("button")].map((b) => b.getAttribute("aria-label") || b.textContent.trim()),
        checks: [...body.querySelectorAll("input[data-eo-ribbon-setting]")].map((i) => i.getAttribute("aria-label")),
        overflow: body.scrollWidth - body.clientWidth,
      };
    });
    assert.ok(viewBox.overflow <= 1, `SLIDE 보기 리본 넘침 없음 (${viewBox.overflow})`);
    for (const label of ["기본", "개요 모드", "여러 슬라이드", "읽기 모드", "확대/축소", "100%", "창에 맞춤", "슬라이드 마스터", "유인물 마스터", "슬라이드 노트 마스터", "슬라이드 노트"]) {
      assert.ok(viewBox.labels.includes(label), `SLIDE 보기 ${label}`);
    }
    assert.deepEqual(viewBox.checks, ["눈금자", "눈금선", "안내선", "도형 맞춤 시 스마트 가이드 표시"]);
    await page.click('#eo-ribbon-tab-body input[aria-label="눈금자"]');
    await page.waitForFunction(() => document.getElementById("slide-ruler-h").hidden === true);
    await page.click('#eo-ribbon-tab-body input[aria-label="눈금자"]');
    await page.waitForFunction(() => document.getElementById("slide-ruler-h").hidden === false);
    await page.click('#eo-ribbon-tab-body input[aria-label="도형 맞춤 시 스마트 가이드 표시"]');
    await page.waitForFunction(() => window.__CONSORSOFFICE_SLIDE_CANVAS__.isSnapEnabled() === false);

    await openTab(page, "SLIDE", "transition");
    await page.evaluate(() => document.getElementById("btn-add-slide").click());
    await page.waitForFunction(() => document.querySelectorAll("#slide-thumb-list .slide-thumb").length === 2);
    await page.click('.eo-ribbon-transition-gallery .eo-ribbon-gallery-tile[data-transition="fade"]');
    await page.fill("#slide-ribbon-transition-duration", "1.5");
    await page.evaluate(() => document.getElementById("slide-ribbon-transition-duration").dispatchEvent(new Event("change", { bubbles: true })));
    await page.click('.eo-ribbon-text-btn[aria-label="모두 적용"]');
    await page.waitForFunction(() => {
      const deck = window.__CONSORSOFFICE_OFFICE_PRINT__?.slideDeckState || [];
      return deck.length === 2 && deck.every((s) => s.transition === "fade" && s.transitionMs === 1500);
    });
    await page.click('.eo-ribbon-gallery-tile[data-transition="fade"]');

    await openTab(page, "SLIDE", "animation");
    await page.evaluate(() => {
      window.__CONSORSOFFICE_SLIDE_CANVAS__.addElement({ kind: "textbox", x: 40, y: 40, w: 200, h: 60, text: "애니메이션" });
    });
    await page.click('.eo-ribbon-animation-gallery .eo-ribbon-gallery-tile[data-effect="fade"]');
    await page.waitForFunction(() => (window.__CONSORSOFFICE_SLIDE_CANVAS__.currentSlide().anims || []).length === 1);
    await page.evaluate(() => {
      const sel = document.getElementById("slide-ribbon-anim-start");
      sel.value = "afterPrevious";
      sel.dispatchEvent(new Event("change", { bubbles: true }));
      const dur = document.getElementById("slide-ribbon-anim-duration");
      dur.value = "1.25";
      dur.dispatchEvent(new Event("change", { bubbles: true }));
      const del = document.getElementById("slide-ribbon-anim-delay");
      del.value = "0.5";
      del.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await page.waitForFunction(() => {
      const a = (window.__CONSORSOFFICE_SLIDE_CANVAS__.currentSlide().anims || []).at(-1);
      return a?.start === "afterPrevious" && a.durationMs === 1250 && a.delayMs === 500;
    });
    await page.click('.eo-ribbon-animation-gallery .eo-ribbon-gallery-tile[data-effect="none"]');
    await page.waitForFunction(() => (window.__CONSORSOFFICE_SLIDE_CANVAS__.currentSlide().anims || []).length === 0);

    await openTab(page, "SLIDE", "slideshow");
    assert.deepEqual(await page.evaluate(() => [...document.getElementById("slide-ribbon-monitor").querySelectorAll("option")].map((o) => o.textContent)), ["자동", "주 모니터", "보조 모니터"]);
    assert.deepEqual(await page.evaluate(() => [...document.getElementById("slide-ribbon-resolution").querySelectorAll("option")].map((o) => o.textContent)), ["현재 해상도 사용", "1920×1080", "1280×720", "1024×768"]);
    await page.click('#eo-ribbon-tab-body input[aria-label="이전 슬라이드 이동 시 효과 생략"]');
    await page.waitForFunction(() => window.__CONSORSOFFICE_OFFICE_OPTIONS__.slideSkipTransitionOnBack() === true);
    await page.click('.eo-ribbon-btn[aria-label="현재 슬라이드 숨기기"]');
    await page.waitForFunction(() => window.__CONSORSOFFICE_SLIDE_CANVAS__.currentSlide().hidden === true);
    assert.deepEqual(errors, [], `pageerror: ${errors.join("; ")}`);
  }],
];
