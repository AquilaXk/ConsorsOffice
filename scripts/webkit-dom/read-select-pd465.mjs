import assert from "node:assert/strict";

// PD-465 in a real WebKit with real layout: 읽기 모드 (the columns, the turns, the hidden tools, the read only editor), 읽기용 보기 (the
// show inside the window above the status bar), 열 추가 또는 제거 (the second column the text flows into) and 선택 (the rubber band).

const SEPIA_PAPER = "rgb(244, 236, 216)";
const WORDS = Array.from({ length: 400 }, (_, i) => `단어${i}`).join(" ");
const byText = (x, y) => x.localeCompare(y);
const near = (a, b, what, tol = 2) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} is not near ${b}`);
const slideAct = (page, name) => page.evaluate((a) => window.__CONSORSOFFICE_SLIDE_RUN_ACT__(a), name);

// PD-1101: the body touches both page edges in the reading columns when the editor has no horizontal inset, and long
// unbroken strings/addresses overflow their text box once the editor is read-only or copied to print pages.
const CLIP_EDGE_HTML = [
  "<h1>가장자리 검증용 표본 제목</h1>",
  `<p style="text-align: justify">${"양쪽 정렬에서 긴 문장이 열 경계까지 자연스럽게 채워져야 합니다. 괄호(테스트)와 문장부호, 한글과 Latin 낱말 경계가 함께 이어집니다. ".repeat(12)}</p>`,
  `<p style="margin-left: 48px; text-indent: 24px">들여쓰기 문단입니다. 왼쪽 여백과 첫 줄 들여쓰기가 컨테이너 경계를 넘지 않고 글자가 잘리지 않아야 합니다. ${"경계 확인 문장입니다. ".repeat(10)}</p>`,
  `<p>긴단어경계확인${"가나다라마바사아자차카타파하".repeat(20)} 끝.</p>`,
  `<p>https://example.invalid/${"a".repeat(180)}</p>`,
  `<table class="doc-inline-table"><tbody><tr><th>항목</th><th>내용</th></tr><tr><td>좌측셀</td><td>${"표 안쪽의 긴 문장이 경계에서 잘리지 않아야 합니다. ".repeat(6)}</td></tr></tbody></table>`,
  `<p><img class="doc-inline-image" alt="표본 이미지" src="data:image/svg+xml;utf8,${encodeURIComponent("<svg xmlns='http://www.w3.org/2000/svg' width='900' height='120'><rect width='900' height='120' fill='%23ddeeff'/><text x='20' y='65' font-size='24'>edge image</text></svg>")}" style="width: 900px; height: 120px;" /></p>`,
].join("");

// Runtime bounds of the text lines and block objects in a rendered document box (the reading editor or a print body).
const clipBounds = (page, selector = "#doc-editor") => page.evaluate((sel) => {
  const round = (n) => Math.round(n * 100) / 100;
  const root = document.querySelector(sel);
  const box = root.getBoundingClientRect();
  const cs = getComputedStyle(root);
  const padL = Number.parseFloat(cs.paddingLeft) || 0;
  const padR = Number.parseFloat(cs.paddingRight) || 0;
  const contentL = box.left + padL;
  const contentR = box.right - padR;
  const rects = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.textContent.trim()) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    for (const rect of range.getClientRects()) {
      if (rect.width > 0 && rect.height > 0) rects.push(rect);
    }
  }
  const visible = rects.filter((r) => r.right > box.left + 0.5 && r.left < box.right - 0.5);
  const minL = Math.min(...visible.map((r) => r.left));
  const maxR = Math.max(...visible.map((r) => r.right));
  const clipped = visible.filter((r) => r.left < box.left - 0.01 || r.right > box.right + 0.01).length;
  const obj = (selector) => {
    const el = root.querySelector(selector);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (r.right <= box.left || r.left >= box.right || r.width === 0) return null;
    return { left: round(r.left - box.left), right: round(r.right - box.left), width: round(r.width), overRight: round(r.right - box.right), overLeft: round(box.left - r.left) };
  };
  return {
    wrap: cs.overflowWrap,
    paddingLeft: round(padL), paddingRight: round(padR),
    contentWidth: round(contentR - contentL),
    lines: visible.length,
    leftGap: round(minL - box.left), rightGap: round(box.right - maxR),
    leftGapInContent: round(minL - contentL), rightGapInContent: round(contentR - maxR),
    clipped,
    img: obj("img.doc-inline-image"),
    table: obj("table.doc-inline-table"),
    overflowX: root.scrollWidth - root.clientWidth,
    documentOverflow: document.documentElement.scrollWidth - window.innerWidth,
  };
}, selector);

const checkReadingPage = (b, what) => {
  assert.ok(b.paddingLeft >= 24 && Math.abs(b.paddingLeft - b.paddingRight) <= 0.5, `${what}: equal page insets (${b.paddingLeft} / ${b.paddingRight})`);
  assert.ok(b.lines > 0 || b.img || b.table, `${what}: body lines or objects are present`);
  if (b.lines > 0) {
    assert.ok(b.leftGap >= 24 && b.rightGap >= 24, `${what}: text stays inside the page insets (${b.leftGap} / ${b.rightGap})`);
    assert.ok(b.leftGapInContent >= -1 && b.rightGapInContent >= -5, `${what}: text starts and ends in the column box (${b.leftGapInContent} / ${b.rightGapInContent})`);
  }
  assert.equal(b.clipped, 0, `${what}: no text line crosses the page clip edge`);
  assert.ok(b.documentOverflow <= 1, `${what}: the window does not scroll horizontally`);
};

export const docReadingPd465Steps = [
  ["읽기 모드 hides the editing tools, flows the text into columns, turns a window at a time and Esc gives the editor back", async (page) => {
    await page.evaluate((words) => {
      const editor = document.getElementById("doc-editor");
      editor.innerHTML = Array.from({ length: 24 }, () => `<p>${words}</p>`).join("");
    }, WORDS);
    const state = () => page.evaluate(() => {
      const ed = document.getElementById("doc-editor");
      const shown = (sel) => { const el = document.querySelector(sel); return el ? getComputedStyle(el).display !== "none" : false; };
      return {
        menu: shown("#menu-bar"), toolbar: shown("#icon-toolbar"), style: shown("#doc-style-bar"), bar: shown("#doc-reading-bar"),
        editable: ed.getAttribute("contenteditable"), scrollLeft: ed.scrollLeft, clientWidth: ed.clientWidth, scrollWidth: ed.scrollWidth,
        padLeft: Number.parseFloat(getComputedStyle(ed).paddingLeft) || 0, padRight: Number.parseFloat(getComputedStyle(ed).paddingRight) || 0,
        columns: getComputedStyle(ed).columnWidth, counter: document.getElementById("doc-reading-counter").textContent,
      };
    });
    const before = await state();
    assert.equal(before.menu && before.toolbar && !before.style, true, "the one-band home shows the menu bar and the icon toolbar while the hidden style bar stays out of layout");
    await page.evaluate(() => document.querySelector('[data-studio-menu-cmd="view-reading"]').click());
    await page.waitForFunction(() => document.getElementById("app").dataset.docReading === "columns");
    const open = await state();
    assert.deepEqual([open.menu, open.toolbar, open.style, open.bar], [false, false, false, true], "the editing tools are hidden");
    assert.equal(open.editable, "false");
    assert.ok(open.scrollWidth > open.clientWidth * 2, `the text runs in columns beyond the window (${open.scrollWidth} vs ${open.clientWidth})`);
    const pages = Number(open.counter.split(" / ")[1]);
    assert.ok(pages >= 3, open.counter);
    const gap = 48;
    const turnWidth = open.clientWidth - open.padLeft - open.padRight + gap;
    await page.keyboard.press("ArrowRight");
    near((await state()).scrollLeft, turnWidth, "a turn is the inner window and a gap", 1);
    assert.match((await state()).counter, /^2 \//);
    await page.click("#btn-doc-reading-prev");
    near((await state()).scrollLeft, 0, "back to the first window", 1);
    await page.keyboard.press("End");
    near((await state()).scrollLeft, (pages - 1) * turnWidth, "the last window", 2);
    // The document cannot be changed: typing and a bold shortcut leave it as it is.
    const html = await page.evaluate(() => document.getElementById("doc-editor").innerHTML);
    await page.keyboard.type("가나다");
    await page.keyboard.press("Control+b");
    assert.equal(await page.evaluate(() => document.getElementById("doc-editor").innerHTML), html);
    await page.keyboard.press("Escape");
    const after = await state();
    assert.deepEqual([after.menu, after.toolbar, after.style, after.bar], [true, true, false, false], "the one-band home returns with the hidden style bar still out of layout");
    assert.equal(after.editable, "true");
    assert.equal(after.scrollLeft, 0);
  }],

  ["읽기 모드 with a narrow column width has more windows than a wide one, and the sepia and inverse colors paint the page", async (page) => {
    await page.evaluate((words) => {
      document.getElementById("doc-editor").innerHTML = Array.from({ length: 24 }, () => `<p>${words}</p>`).join("");
    }, WORDS);
    const count = () => page.evaluate(() => Number(document.getElementById("doc-reading-counter").textContent.split(" / ")[1]));
    await page.evaluate(() => document.querySelector('[data-studio-menu-cmd="view-reading"]').click());
    await page.waitForFunction(() => document.getElementById("app").dataset.docReading === "columns");
    await page.evaluate(() => document.querySelector('[data-doc-reading-act="width:wide"]').click());
    const wide = await count();
    await page.evaluate(() => document.querySelector('[data-doc-reading-act="width:narrow"]').click());
    const narrow = await count();
    assert.ok(narrow > wide, `narrow ${narrow} > wide ${wide}`);
    await page.evaluate(() => document.querySelector('[data-doc-reading-act="color:sepia"]').click());
    assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById("doc-editor")).backgroundColor), SEPIA_PAPER);
    await page.evaluate(() => document.querySelector('[data-doc-reading-act="color:inverse"]').click());
    const inverse = await page.evaluate(() => getComputedStyle(document.getElementById("doc-editor")).backgroundColor);
    assert.notEqual(inverse, SEPIA_PAPER);
    await page.evaluate(() => document.querySelector('[data-doc-reading-act="layout:paper"]').click());
    const paper = await page.evaluate(() => {
      const ed = document.getElementById("doc-editor");
      return { overflow: ed.scrollWidth - ed.clientWidth, counter: getComputedStyle(document.getElementById("doc-reading-counter")).display, menu: getComputedStyle(document.getElementById("menu-bar")).display };
    });
    assert.ok(paper.overflow <= 1, "the paper layout is one column of pages");
    assert.equal(paper.counter, "none");
    assert.equal(paper.menu, "none");
    await page.evaluate(() => document.querySelector('[data-doc-reading-act="edit"]').click());
    await page.waitForFunction(() => document.getElementById("app").dataset.docReading === undefined);
  }],

  ["읽기 모드 overrides inline multi-column and asymmetric column styles so 좁게/넓게 and paging still work", async (page) => {
    await page.evaluate((words) => {
      const ed = document.getElementById("doc-editor");
      ed.innerHTML = Array.from({ length: 24 }, () => `<p>${words}</p>`).join("");
      ed.style.columnCount = "2";
      ed.style.columnGap = "12px";
      ed.style.columnRule = "1px solid rgb(0, 0, 0)";
      ed.style.minHeight = "1200px";
      ed.dataset.eoColNarrow = "first";
      ed.style.setProperty("--col-w1", "50fr");
      ed.style.setProperty("--col-w2", "100fr");
    }, WORDS);
    const count = () => page.evaluate(() => Number(document.getElementById("doc-reading-counter").textContent.split(" / ")[1]));
    await page.evaluate(() => document.querySelector('[data-studio-menu-cmd="view-reading"]').click());
    await page.waitForFunction(() => document.getElementById("app").dataset.docReading === "columns");
    const styled = await page.evaluate(() => {
      const ed = document.getElementById("doc-editor");
      const cs = getComputedStyle(ed);
      return {
        display: cs.display,
        columnCount: cs.columnCount,
        columnGap: cs.columnGap,
        columnRuleStyle: cs.columnRuleStyle,
        columnRuleWidth: cs.columnRuleWidth,
        minHeight: cs.minHeight,
        clientWidth: ed.clientWidth,
        paddingLeft: Number.parseFloat(cs.paddingLeft) || 0,
        paddingRight: Number.parseFloat(cs.paddingRight) || 0,
        scrollWidth: ed.scrollWidth,
      };
    });
    assert.equal(styled.display, "block", "asymmetric grid display is overridden in reading columns");
    assert.equal(styled.columnCount, "auto", "inline column-count is overridden");
    assert.equal(styled.columnGap, "48px", "inline column-gap is overridden");
    assert.equal(styled.columnRuleStyle, "solid", "inline column-rule is replaced by the subtle reading rule");
    assert.equal(styled.columnRuleWidth, "1px", "the reading column rule is one pixel wide");
    assert.equal(styled.minHeight, "0px", "inline min-height is overridden");
    assert.ok(styled.scrollWidth > styled.clientWidth * 2, `reading columns paginate horizontally (${styled.scrollWidth} vs ${styled.clientWidth})`);

    await page.evaluate(() => document.querySelector('[data-doc-reading-act="width:wide"]').click());
    const wide = await count();
    await page.evaluate(() => document.querySelector('[data-doc-reading-act="width:narrow"]').click());
    const narrow = await count();
    assert.ok(narrow > wide, `narrow ${narrow} > wide ${wide} even with inline multi-column styles`);

    await page.keyboard.press("ArrowRight");
    const scrolled = await page.evaluate(() => document.getElementById("doc-editor").scrollLeft);
    near(scrolled, styled.clientWidth - styled.paddingLeft - styled.paddingRight + 48, "paging scrolls cleanly by one inner window + gap", 2);

    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.getElementById("app").dataset.docReading === undefined);
    const restored = await page.evaluate(() => {
      const ed = document.getElementById("doc-editor");
      return { count: ed.style.columnCount, gap: ed.style.columnGap, rule: ed.style.columnRule, narrow: ed.dataset.eoColNarrow };
    });
    assert.equal(restored.count, "2");
    assert.equal(restored.gap, "12px");
    assert.match(restored.rule, /solid/);
    assert.equal(restored.narrow, "first");
  }],

  ["읽기 모드 PD-1101: 도구/보기 menus stay open with unclipped submenus, 탐색 창 + 메모 표시 sit side-by-side without overlap, and 도구 > 찾기 is read-only", async (page) => {
    await page.evaluate((words) => {
      const ed = document.getElementById("doc-editor");
      ed.innerHTML = `<h1>제목 하나</h1><p>표본 문장 ${words.slice(0, 320)}</p><h2>제목 둘</h2><p>${words.slice(0, 320)}</p>`;
      const p = ed.querySelector("p");
      const r = document.createRange();
      r.setStart(p.firstChild, 0);
      r.setEnd(p.firstChild, 5);
      window.__CONSORSOFFICE_DOC_NOTES_API__?.addComment?.("웹킷 메모", "검토자", "2026-12-28T10:00:00Z", { range: r, undo: false, feedback: false });
      localStorage.removeItem("consorsoffice.doc.readingMode");
    }, WORDS);
    await page.evaluate(() => document.querySelector('[data-studio-menu-cmd="view-reading"]').click());
    await page.waitForFunction(() => document.getElementById("app").dataset.docReading === "columns");
    // Default reading mode hides comments pane even when document has comments.
    assert.equal(await page.evaluate(() => document.getElementById("doc-review-pane").hidden), true);

    // 보기 menu stays visibly open (regression for menu-keyboard click-outside guard).
    await page.click("#btn-doc-reading-menu");
    const viewOpen = await page.evaluate(() => {
      const dd = document.querySelector("#doc-reading-view-menu > .menu-dropdown");
      const b = dd.getBoundingClientRect();
      return { display: getComputedStyle(dd).display, overflow: getComputedStyle(dd).overflow, w: b.width, h: b.height };
    });
    assert.equal(viewOpen.display, "block");
    assert.equal(viewOpen.overflow, "visible");
    assert.ok(viewOpen.w > 120 && viewOpen.h > 120, JSON.stringify(viewOpen));

    // Open 탐색 창 and 메모 표시 together.
    await page.click('[data-doc-reading-act="nav-pane"]');
    await page.waitForFunction(() => document.getElementById("outline-dialog").open);
    await page.click("#btn-doc-reading-menu");
    await page.click('[data-doc-reading-act="show-comments"]');
    await page.waitForFunction(() => !document.getElementById("doc-review-pane").hidden);

    const layout = await page.evaluate(() => {
      const r = (sel) => document.querySelector(sel).getBoundingClientRect();
      const outline = r("#outline-dialog");
      const review = r("#doc-review-pane");
      const prev = r("#btn-doc-reading-prev");
      const next = r("#btn-doc-reading-next");
      const status = r("#status-bar");
      const actionsDisplay = getComputedStyle(document.querySelector(".doc-review-actions")).display;
      return { outline, review, prev, next, status, actionsDisplay };
    });
    assert.equal(layout.actionsDisplay, "none", "review pane mutating buttons are hidden in reading mode");
    assert.ok(layout.outline.right <= layout.prev.left + 1, `prev button clears left nav pane (${layout.outline.right} <= ${layout.prev.left})`);
    assert.ok(layout.next.right <= layout.review.left + 1, `next button clears right review pane (${layout.next.right} <= ${layout.review.left})`);
    assert.ok(layout.outline.bottom <= layout.status.top + 1, "nav pane stays above status bar");

    // 도구 ▸ 찾기 opens #find-dialog with replace tab disabled and shifted clear of review pane.
    await page.click("#btn-doc-reading-tools");
    const toolsDisplay = await page.evaluate(() => getComputedStyle(document.querySelector("#doc-reading-tools-menu > .menu-dropdown")).display);
    assert.equal(toolsDisplay, "block");
    await page.click('[data-doc-reading-act="find"]');
    await page.waitForFunction(() => document.getElementById("find-dialog").open);
    const findState = await page.evaluate(() => ({
      replacing: document.getElementById("find-dialog").dataset.findReplacing,
      tabReplaceDisabled: document.getElementById("find-tab-replace").disabled,
      findRight: document.getElementById("find-dialog").getBoundingClientRect().right,
      reviewLeft: document.getElementById("doc-review-pane").getBoundingClientRect().left,
    }));
    assert.equal(findState.replacing, "false");
    assert.equal(findState.tabReplaceDisabled, true);
    assert.ok(findState.findRight <= findState.reviewLeft + 1, `find dialog clears review pane (${findState.findRight} <= ${findState.reviewLeft})`);

    // Escape closes #find-dialog first, then #outline-dialog, and keeps reading mode open until panes are closed.
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.getElementById("find-dialog").open);
    assert.equal(await page.evaluate(() => document.getElementById("app").dataset.docReading), "columns");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.getElementById("outline-dialog").open);
    assert.equal(await page.evaluate(() => document.getElementById("app").dataset.docReading), "columns");
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("consorsoffice.doc.readingMode")).navPaneOpen), false);

    await page.evaluate(() => {
      document.querySelector('[data-doc-reading-act="edit"]').click();
      localStorage.removeItem("consorsoffice.doc.readingMode");
    });
    await page.waitForFunction(() => document.getElementById("app").dataset.docReading === undefined);
  }],

  ["읽기 모드 PD-1101: 본문이 좌우 페이지 여백 안에 머물고 첫·중간·마지막 창 모두 잘리지 않는다", async (page) => {
    await page.evaluate((words) => {
      localStorage.removeItem("consorsoffice.doc.readingMode");
      document.getElementById("doc-editor").innerHTML = Array.from({ length: 24 }, (_, i) => `<p>문단 ${i} ${words}</p>`).join("");
    }, WORDS);
    await page.evaluate(() => document.querySelector('[data-studio-menu-cmd="view-reading"]').click());
    await page.waitForFunction(() => document.getElementById("app").dataset.docReading === "columns");
    const counter = () => page.evaluate(() => document.getElementById("doc-reading-counter").textContent);
    for (const width of ["wide", "narrow"]) {
      if (width === "narrow") await page.evaluate(() => document.querySelector('[data-doc-reading-act="width:narrow"]').click());
      await page.keyboard.press("Home");
      const first = await clipBounds(page);
      assert.equal(first.wrap, "anywhere");
      checkReadingPage(first, `${width} first window`);
      assert.ok(Math.abs(first.leftGap - first.rightGap) <= 5, `${width}: left and right page margins match (${first.leftGap} / ${first.rightGap})`);
      const total = Number((await counter()).split(" / ")[1]);
      assert.ok(total >= 2, `${width}: the sample spans several windows (${total})`);
      await page.keyboard.press("ArrowRight");
      assert.match(await counter(), /^2 \/ /);
      checkReadingPage(await clipBounds(page), `${width} second window`);
      await page.keyboard.press("End");
      assert.equal(await counter(), `${total} / ${total}`);
      const last = await clipBounds(page);
      checkReadingPage(last, `${width} last window`);
      await page.keyboard.press("Home");
    }
    await page.evaluate(() => {
      document.querySelector('[data-doc-reading-act="edit"]').click();
      localStorage.removeItem("consorsoffice.doc.readingMode");
    });
    await page.waitForFunction(() => document.getElementById("app").dataset.docReading === undefined);
  }],

  ["읽기 모드 PD-1101: 긴 단어·표·그림이 편집·읽기 열·용지·인쇄 미리 보기의 본문 경계 안에 머문다", async (page) => {
    await page.evaluate((html) => {
      localStorage.removeItem("consorsoffice.doc.readingMode");
      document.getElementById("doc-editor").innerHTML = html;
    }, CLIP_EDGE_HTML);
    const normal = await clipBounds(page);
    assert.equal(normal.wrap, "anywhere");
    assert.ok(normal.leftGapInContent >= -1 && normal.rightGapInContent >= -5, `normal edit: text stays inside the text box (${normal.leftGapInContent} / ${normal.rightGapInContent})`);
    assert.ok(normal.img && normal.img.overLeft <= 1 && normal.img.overRight <= 1, `normal edit: the picture stays inside the text box (${JSON.stringify(normal.img)})`);
    assert.ok(normal.table && normal.table.overLeft <= 1 && normal.table.overRight <= 1, `normal edit: the table stays inside the text box (${JSON.stringify(normal.table)})`);

    await page.evaluate(() => document.querySelector('[data-studio-menu-cmd="view-reading"]').click());
    await page.waitForFunction(() => document.getElementById("app").dataset.docReading === "columns");
    const counter = () => page.evaluate(() => document.getElementById("doc-reading-counter").textContent);
    const checkAllPages = async (label) => {
      await page.evaluate(() => { document.getElementById("doc-editor").scrollLeft = 0; });
      const total = Number((await counter()).split(" / ")[1]);
      let img = null;
      let table = null;
      for (let i = 1; i <= total; i += 1) {
        const bounds = await clipBounds(page);
        assert.equal(bounds.wrap, "anywhere");
        checkReadingPage(bounds, `${label} page ${i}`);
        if (bounds.img) img = bounds.img;
        if (bounds.table) table = bounds.table;
        if (i < total) await page.keyboard.press("ArrowRight");
      }
      return { img, table, total, contentWidth: (await clipBounds(page)).contentWidth };
    };
    const wide = await checkAllPages("edge wide");
    assert.ok(wide.img && wide.img.overLeft <= 1 && wide.img.overRight <= 1, `reading wide: the picture stays on the page (${JSON.stringify(wide.img)})`);
    assert.ok(wide.table && wide.table.overLeft <= 1 && wide.table.overRight <= 1, `reading wide: the table stays on the page (${JSON.stringify(wide.table)})`);

    await page.evaluate(() => document.querySelector('[data-doc-reading-act="width:narrow"]').click());
    const narrow = await checkAllPages("edge narrow");
    assert.ok(narrow.img && narrow.img.width <= narrow.contentWidth / 2, `reading narrow: the picture shrinks to its column (${JSON.stringify(narrow.img)})`);
    assert.ok(narrow.img.overLeft <= 1 && narrow.img.overRight <= 1, `reading narrow: the picture stays on the page (${JSON.stringify(narrow.img)})`);
    assert.ok(narrow.table && narrow.table.overLeft <= 1 && narrow.table.overRight <= 1, `reading narrow: the table stays on the page (${JSON.stringify(narrow.table)})`);

    await page.evaluate(() => document.querySelector('[data-doc-reading-act="layout:paper"]').click());
    await page.waitForTimeout(100);
    const paper = await clipBounds(page);
    assert.equal(paper.wrap, "anywhere");
    assert.ok(paper.leftGapInContent >= -1 && paper.rightGapInContent >= -5, `reading paper: text stays inside the page text box (${paper.leftGapInContent} / ${paper.rightGapInContent})`);
    assert.ok(paper.overflowX <= 1, `reading paper: no horizontal overflow (${paper.overflowX})`);

    await page.evaluate(() => {
      document.querySelector('[data-doc-reading-act="edit"]').click();
      localStorage.removeItem("consorsoffice.doc.readingMode");
    });
    await page.waitForFunction(() => document.getElementById("app").dataset.docReading === undefined);
    await page.evaluate(() => window.__CONSORSOFFICE_PRINT_PREVIEW__.toggle());
    await page.waitForSelector("#print-preview-stage .print-preview-sheet");
    const printed = await clipBounds(page, "#print-preview-stage .print-preview-sheet .eo-print-body, #print-preview-stage .print-preview-sheet .eo-print-flow");
    assert.equal(printed.wrap, "anywhere");
    assert.ok(printed.leftGapInContent >= -1 && printed.rightGapInContent >= -5, `print preview: text stays inside the page body (${printed.leftGapInContent} / ${printed.rightGapInContent})`);
    assert.ok(printed.img && printed.img.overLeft <= 1 && printed.img.overRight <= 1, `print preview: the picture stays inside the page body (${JSON.stringify(printed.img)})`);
    await page.evaluate(() => window.__CONSORSOFFICE_PRINT_PREVIEW__.toggle());
  }],

  ["읽기 모드 PD-1101: 읽기 용지가 창 폭을 채우고 40px 인셋·576px 두 열·48px 간격과 A4 용지 여백·간격을 실측으로 지킨다", async (page) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.evaluate((words) => {
      localStorage.removeItem("consorsoffice.doc.readingMode");
      document.getElementById("doc-editor").innerHTML = Array.from({ length: 24 }, (_, i) => `<p>문단 ${i} ${words}</p>`).join("");
    }, WORDS);
    await page.evaluate(() => document.querySelector('[data-studio-menu-cmd="view-reading"]').click());
    await page.waitForFunction(() => document.getElementById("app").dataset.docReading === "columns");

    const geometry = () => page.evaluate(() => {
      const round = (n) => Math.round(n * 100) / 100;
      const ed = document.getElementById("doc-editor");
      const sc = document.querySelector(".doc-scroll-container");
      const box = ed.getBoundingClientRect();
      const cs = getComputedStyle(ed);
      const scs = getComputedStyle(sc);
      const padL = parseFloat(cs.paddingLeft) || 0;
      const padR = parseFloat(cs.paddingRight) || 0;
      const padT = parseFloat(cs.paddingTop) || 0;
      const padB = parseFloat(cs.paddingBottom) || 0;
      const lines = [];
      const walker = document.createTreeWalker(ed, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.textContent.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const rect of range.getClientRects()) {
          if (rect.width > 0 && rect.height > 0) lines.push({ l: rect.left, r: rect.right, t: rect.top, b: rect.bottom });
        }
      }
      const visible = lines.filter((r) => r.r > box.left + 0.5 && r.l < box.right - 0.5);
      // Lines in each column share a left edge; cluster them within 4px.
      const starts = [];
      for (const r of visible.map((line) => line.l).sort((a, b) => a - b)) {
        if (!starts.length || r - starts.at(-1) > 4) starts.push(r);
      }
      const minL = Math.min(...visible.map((r) => r.l));
      const maxR = Math.max(...visible.map((r) => r.r));
      const clipped = visible.filter((r) => r.l < box.left - 0.01 || r.r > box.right + 0.01).length;
      const verticalOut = visible.filter((r) => r.t < box.top - 0.01 || r.b > box.bottom + 0.01).length;
      const columnRuleStyle = cs.columnRuleStyle;
      const columnRuleWidth = cs.columnRuleWidth;
      const prev = document.getElementById("btn-doc-reading-prev").getBoundingClientRect();
      const next = document.getElementById("btn-doc-reading-next").getBoundingClientRect();
      const sheets = [...ed.querySelectorAll(".doc-page-sheet")].map((sheet) => {
        const b = sheet.getBoundingClientRect();
        return { x: round(b.x), y: round(b.y), w: round(b.width), h: round(b.height), bottom: round(b.bottom) };
      });
      return {
        box: { x: round(box.x), y: round(box.y), w: round(box.width), h: round(box.height), right: round(box.right), bottom: round(box.bottom) },
        pads: { top: round(padT), right: round(padR), bottom: round(padB), left: round(padL) },
        scrollPad: scs.padding,
        scrollBox: { x: round(sc.getBoundingClientRect().x), w: round(sc.getBoundingClientRect().width) },
        bg: { editor: cs.backgroundColor, scroll: scs.backgroundColor },
        gap: parseFloat(cs.columnGap) || 0,
        columnWidth: parseFloat(cs.columnWidth) || 0,
        columnRuleStyle,
        columnRuleWidth,
        lines: visible.length,
        colStarts: starts.map((v) => round(v - box.left)),
        leftGap: round(minL - box.left),
        rightGap: round(box.right - maxR),
        clipped,
        verticalOut,
        overflowX: ed.scrollWidth - ed.clientWidth,
        documentOverflow: document.documentElement.scrollWidth - innerWidth,
        prev: { x: round(prev.x), right: round(prev.right) },
        next: { left: round(next.left), right: round(next.right) },
        sheets,
        counter: document.getElementById("doc-reading-counter").textContent,
      };
    });

    const wide = await geometry();
    assert.equal(wide.box.x, 0, "the reading sheet starts at the window edge");
    assert.equal(wide.box.w, 1280, "the reading sheet fills the window width");
    assert.equal(wide.scrollPad, "0px", "no side gutter around the reading sheet");
    assert.deepEqual(wide.pads, { top: 40, right: 40, bottom: 40, left: 40 }, "one 40px inset token on all sides");
    assert.equal(wide.bg.editor, "rgb(255, 255, 255)");
    assert.equal(wide.bg.scroll, "rgb(255, 255, 255)", "the sheet color reaches both window edges");
    assert.equal(wide.gap, 48);
    assert.equal(wide.columnRuleStyle, "solid");
    assert.equal(wide.columnRuleWidth, "1px");
    assert.deepEqual(wide.colStarts, [40, 664], "two 576px columns with a 48px gap inside the 1200px sheet");
    assert.ok(wide.lines > 0, "the sample has text lines");
    assert.equal(wide.clipped, 0, "no line crosses the left or right page clip edge");
    assert.equal(wide.verticalOut, 0, "no line leaves the page vertically");
    assert.ok(wide.leftGap >= 40 && wide.leftGap <= 42, `left inset ${wide.leftGap}`);
    assert.ok(wide.rightGap >= 24, `right inset ${wide.rightGap}`);
    assert.ok(wide.overflowX >= 0 && wide.documentOverflow <= 1, "the window never scrolls horizontally");
    assert.ok(wide.prev.x >= 0 && wide.prev.right <= 32.5, `previous button sits in the outer margin (${JSON.stringify(wide.prev)})`);
    assert.ok(wide.next.left >= 1247.5 && wide.next.right <= 1280.5, `next button sits in the outer margin (${JSON.stringify(wide.next)})`);
    assert.ok(wide.leftGap - wide.prev.right >= 3, `button clears the text inset (${wide.leftGap} vs ${wide.prev.right})`);
    assert.ok(wide.next.left - (1280 - wide.rightGap) >= 3, `next button clears the text (${wide.next.left} vs ${1280 - wide.rightGap})`);
    assert.ok(Number(wide.counter.split(" / ")[1]) >= 2, `the long sample turns several windows (${wide.counter})`);

    await page.evaluate(() => document.querySelector('[data-doc-reading-act="width:narrow"]').click());
    await page.waitForTimeout(150);
    const narrow = await geometry();
    assert.deepEqual(narrow.colStarts, [40, 248, 456, 664, 872, 1080], "six 160px columns fill the 1200px sheet");
    assert.equal(narrow.clipped, 0);
    assert.equal(narrow.verticalOut, 0);
    assert.ok(narrow.leftGap >= 40 && narrow.leftGap <= 42);
    assert.ok(narrow.documentOverflow <= 1);

    // A narrower window drops the wide setting to one full-sheet column; a wider window keeps two columns.
    await page.setViewportSize({ width: 1100, height: 700 });
    await page.evaluate(() => document.querySelector('[data-doc-reading-act="width:wide"]').click());
    await page.waitForTimeout(180);
    const narrowWindow = await geometry();
    assert.equal(narrowWindow.box.x, 0);
    assert.equal(narrowWindow.box.w, 1100);
    assert.deepEqual(narrowWindow.colStarts, [40], "one column at 1100px");
    assert.equal(narrowWindow.clipped, 0);
    assert.ok(narrowWindow.documentOverflow <= 1);

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.waitForTimeout(180);
    const restored = await geometry();
    assert.deepEqual(restored.colStarts, [40, 664], "two columns return at 1280px");
    assert.equal(restored.clipped, 0);

    // Paper layout keeps the document's A4 sheet (794×1123, ratio 0.707), its page setup margins, and the 10px page gap.
    await page.evaluate(() => document.querySelector('[data-doc-reading-act="layout:paper"]').click());
    await page.waitForTimeout(200);
    const paper = await geometry();
    assert.ok(Math.abs(paper.box.w - 794) <= 0.5, `sheet width ${paper.box.w}`);
    assert.ok(paper.sheets.length >= 2, `the long sample prints several sheets (${paper.sheets.length})`);
    assert.ok(Math.abs(paper.sheets[0].w / paper.sheets[0].h - 794 / 1123) <= 0.002, `A4 sheet ratio ${paper.sheets[0].w / paper.sheets[0].h}`);
    assert.ok(Math.abs(paper.box.x - (1280 - paper.box.w) / 2) <= 1, `sheet centered at ${paper.box.x}`);
    assert.ok(Math.abs(paper.pads.top - 113.4) <= 0.1 && Math.abs(paper.pads.left - 96) <= 0.1 && Math.abs(paper.pads.right - 96) <= 0.1 && Math.abs(paper.pads.bottom - 96) <= 0.1, `page margins ${JSON.stringify(paper.pads)}`);
    for (const sheet of paper.sheets) {
      assert.ok(Math.abs(sheet.w - 794) <= 0.5 && Math.abs(sheet.h - 1123) <= 0.5, `sheet size ${JSON.stringify(sheet)}`);
    }
    for (let i = 1; i < paper.sheets.length; i += 1) {
      near(paper.sheets[i].y - paper.sheets[i - 1].bottom, 10, "page gap", 0.2);
    }
    assert.equal(paper.clipped, 0);
    assert.equal(paper.verticalOut, 0);
    assert.ok(paper.overflowX <= 1, `paper layout has no horizontal overflow (${paper.overflowX})`);

    await page.evaluate(() => {
      document.querySelector('[data-doc-reading-act="edit"]').click();
      localStorage.removeItem("consorsoffice.doc.readingMode");
    });
    await page.waitForFunction(() => document.getElementById("app").dataset.docReading === undefined);
  }],
];

const addBox = (page, spec) => page.evaluate((s) => window.__CONSORSOFFICE_SLIDE_CANVAS__.addElement({ kind: "textbox", x: 40, y: 40, w: 300, h: 80, text: "글", fontSizePt: 18, ...s })?.id, spec);
const select = (page, ids) => page.evaluate((list) => window.__CONSORSOFFICE_SLIDE_CANVAS__.setSelectedIds(list), ids);

export const slidePd465Steps = [
  ["열 추가 또는 제거 flows the text of a box into a second column in the browser's layout, keeps column-fill: auto and box containment, and 한 열 takes it back", async (page) => {
    const id = await addBox(page, { x: 40, y: 180, w: 480, h: 180, fontSizePt: 12, text: WORDS.slice(0, 560) });
    await select(page, [id]);
    const geometry = (targetId = id) => page.evaluate((i) => {
      const card = document.querySelector(`#slide-canvas-layer [data-element-id="${i}"]`);
      const node = card.querySelector(".slide-el-textbox, .slide-el-shape-text");
      const range = document.createRange();
      range.selectNodeContents(node);
      const box = node.getBoundingClientRect();
      const cardBox = card.getBoundingClientRect();
      const rects = [...range.getClientRects()];
      return {
        box: { l: box.left, r: box.right, b: box.bottom, w: box.width },
        card: { b: cardBox.bottom },
        right: Math.max(...rects.map((r) => r.right)),
        farLeft: Math.max(...rects.map((r) => r.left)),
        columnCount: getComputedStyle(node).columnCount,
        overflowY: node.scrollHeight - node.clientHeight,
      };
    }, targetId);
    const one = await geometry();
    assert.ok(one.farLeft < one.box.l + one.box.w / 2, "one column: every line starts in the left half");
    await slideAct(page, "text-cols:two");
    const two = await geometry();
    assert.equal(two.columnCount, "2");
    assert.ok(two.farLeft > two.box.l + two.box.w / 2 - 2, `two columns: a line starts in the right column (${two.farLeft} vs ${two.box.l + two.box.w / 2})`);
    assert.ok(two.right <= two.box.r + 1, `the text stays inside the box horizontally (${two.right} > ${two.box.r + 1})`);
    assert.ok(two.box.b <= two.card.b + 1, "the text box stays inside its card vertically");
    await slideAct(page, "text-cols:three");
    const three = await geometry();
    assert.equal(three.columnCount, "3");
    assert.ok(three.farLeft > two.box.l + two.box.w / 2, "three columns: the lines run on past the middle");
    await slideAct(page, "text-cols:one");
    const back = await geometry();
    assert.ok(back.farLeft < back.box.l + back.box.w / 2);

    // Short text with two columns stays in column 1 (`column-fill: auto`, never balanced across columns),
    // and overflowing text in a multi-column shape stays clipped inside the shape card vertically.
    const shortId = await addBox(page, { x: 40, y: 20, w: 300, h: 150, fontSizePt: 12, text: "첫줄\n둘째줄" });
    const shapeId = await page.evaluate((text) => window.__CONSORSOFFICE_SLIDE_CANVAS__.addElement({ kind: "shape", shapeType: "rect", x: 400, y: 40, w: 220, h: 100, fontSizePt: 12, text })?.id, WORDS.slice(0, 600));
    await select(page, [shortId, shapeId]);
    await slideAct(page, "text-cols:two");
    const shortBox = await geometry(shortId);
    assert.ok(shortBox.farLeft < shortBox.box.l + shortBox.box.w / 2, `short 2-line text stays in column 1 (${shortBox.farLeft} vs ${shortBox.box.l + shortBox.box.w / 2})`);
    const shapeBox = await geometry(shapeId);
    assert.ok(shapeBox.box.b <= shapeBox.card.b + 1, `overflowing multi-column shape text stays inside the shape (${shapeBox.box.b} <= ${shapeBox.card.b})`);
  }],

  ["읽기용 보기 plays inside the window above the status bar, with the controls in the status bar and Esc to leave", async (page) => {
    await page.evaluate(() => document.getElementById("btn-add-slide")?.click());
    await page.evaluate(() => document.querySelector('#slide-thumb-list .slide-thumb[data-slide-idx="0"]').click());
    await slideAct(page, "view-reading");
    await page.waitForSelector("#slide-show-overlay:not([hidden])");
    const rects = await page.evaluate(() => {
      const r = (sel) => { const b = document.querySelector(sel).getBoundingClientRect(); return { l: b.left, t: b.top, r: b.right, b: b.bottom, w: b.width, h: b.height }; };
      return { overlay: r("#slide-show-overlay"), status: r("#status-bar"), view: r("#slide-show-viewport"), reading: r("#status-reading-view"), menu: r("#btn-status-reading-menu"), fullscreen: document.fullscreenElement !== null, vh: window.innerHeight, vw: window.innerWidth };
    });
    assert.equal(rects.fullscreen, false);
    near(rects.overlay.b, rects.status.t, "the view ends where the status bar starts");
    near(rects.overlay.t, 0, "the view starts at the top of the window");
    assert.ok(rects.reading.w > 40 && rects.reading.h > 10, "the controls are in the status bar");
    assert.ok(rects.reading.t >= rects.status.t - 1 && rects.reading.b <= rects.status.b + 1, "inside the status bar");
    assert.ok(rects.view.b <= rects.overlay.b + 1 && rects.view.w > 100);
    assert.match(await page.textContent("#status-reading-counter"), /^1 \/ 2$/);
    await page.click("#btn-status-reading-next");
    assert.match(await page.textContent("#status-reading-counter"), /^2 \/ 2$/);
    await page.click("#btn-status-reading-menu");
    const menu = await page.evaluate(() => { const b = document.getElementById("status-reading-menu").getBoundingClientRect(); const s = document.getElementById("status-bar").getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, b: b.bottom, w: b.width, h: b.height, status: s.top, vw: window.innerWidth }; });
    assert.ok(menu.w > 60 && menu.h > 40 && menu.b <= menu.status + 1 && menu.r <= menu.vw + 1 && menu.t >= 0, JSON.stringify(menu));
    await page.click('[data-reading-act="exit"]');
    assert.equal(await page.evaluate(() => document.getElementById("slide-show-overlay").hidden), true);
    assert.equal(await page.evaluate(() => document.getElementById("status-reading-view").hidden), true);
  }],

  ["선택: 모두 선택 takes every object, and 개체 선택 draws a band that takes the objects it encloses", async (page) => {
    const a = await addBox(page, { x: 30, y: 20, w: 100, h: 40, text: "가" });
    const b = await addBox(page, { x: 300, y: 200, w: 100, h: 40, text: "나" });
    const selected = () => page.evaluate(() => window.__CONSORSOFFICE_SLIDE_CANVAS__.getSelectedIds());
    await select(page, []);
    await slideAct(page, "select-all");
    const all = await selected();
    assert.ok(all.includes(a) && all.includes(b));
    await select(page, []);
    await slideAct(page, "select-objects");
    const rect = (sel) => page.evaluate((s) => { const r = document.querySelector(s).getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom }; }, sel);
    const stage = await rect("#slide-stage-box");
    const first = await rect(`#slide-canvas-layer [data-element-id="${a}"]`);
    const second = await rect(`#slide-canvas-layer [data-element-id="${b}"]`);
    // A band around the first box only.
    await page.mouse.move(stage.l + 2, stage.t + 2);
    await page.mouse.down();
    await page.mouse.move(first.r + 6, first.b + 6, { steps: 4 });
    assert.equal(await page.evaluate(() => document.querySelectorAll(".slide-marquee").length), 1, "the band is drawn while the button is down");
    await page.mouse.up();
    assert.equal(await page.evaluate(() => document.querySelectorAll(".slide-marquee").length), 0);
    assert.deepEqual(await selected(), [a]);
    // A band that cuts the second box takes nothing of it.
    await page.mouse.move(stage.l + 2, stage.t + 2);
    await page.mouse.down();
    await page.mouse.move((second.l + second.r) / 2, second.b + 6, { steps: 4 });
    await page.mouse.up();
    assert.deepEqual(await selected(), [a]);
    // A band around both.
    await page.mouse.move(stage.l + 2, stage.t + 2);
    await page.mouse.down();
    await page.mouse.move(second.r + 6, second.b + 6, { steps: 4 });
    await page.mouse.up();
    assert.deepEqual((await selected()).sort(byText), [a, b].sort(byText));
    assert.equal(await page.evaluate(() => document.getElementById("slide-stage-box").dataset.selectMode), "objects", "the mode stays on");
    await page.keyboard.press("Escape");
    assert.equal(await page.evaluate(() => document.getElementById("slide-stage-box").dataset.selectMode ?? ""), "");
  }],
];
