import assert from "node:assert/strict";
import { analyzeDialog, measureDialog } from "./dialog-layout.mjs";

const trackPageErrors = (page) => {
  const errs = [];
  page.on("pageerror", (e) => errs.push(e?.message || String(e)));
  return errs;
};

export const docP1Pd493Steps = [
  ["PD-493 문서·Pages: 우클릭 메뉴·비모달 도킹 패널 6종·Esc/Ctrl+Z/모듈 전환", async (page) => {
    const errs = trackPageErrors(page);

    await page.evaluate(() => {
      document.getElementById("doc-editor").innerHTML =
        '<p data-p="body">본문 텍스트</p>' +
        '<table><tbody><tr><td data-td="cell">표 셀</td><td>둘</td></tr></tbody></table>' +
        '<p><img class="doc-inline-image" data-img="one" alt="사진" src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==" /></p>' +
        '<p><a data-eo-link="1" data-lnk="one" href="https://example.org/pd493">문서 링크</a></p>' +
        '<nav class="eo-doc-toc" contenteditable="false"><a data-toc="one" href="#eo-h-0">목차 항목</a></nav>';
    });

    const ctxLabels = () => page.evaluate(() => {
      const m = document.getElementById("doc-context-menu");
      const r = m.getBoundingClientRect();
      return {
        hidden: m.hidden,
        inViewport: r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth && r.bottom <= window.innerHeight,
        labels: [...m.querySelectorAll(":scope > .md-item, :scope > .md-sub")]
          .map((el) => el.querySelector(":scope > .md-label")?.textContent?.trim()),
      };
    });

    await page.click('#doc-editor [data-p="body"]', { button: "right" });
    await page.waitForSelector("#doc-context-menu:not([hidden])");
    const bodyCtx = await ctxLabels();
    assert.equal(bodyCtx.hidden, false);
    assert.equal(bodyCtx.inViewport, true);
    assert.ok(bodyCtx.labels.includes("잘라내기"));
    assert.ok(bodyCtx.labels.includes("글꼴…"));
    assert.ok(bodyCtx.labels.includes("하이퍼링크"));

    await page.click('#doc-editor [data-td="cell"]', { button: "right" });
    await page.waitForSelector("#doc-context-menu:not([hidden])");
    const tdCtx = await ctxLabels();
    assert.ok(tdCtx.labels.includes("위에 행 삽입"));
    assert.ok(tdCtx.labels.includes("셀 병합"));

    await page.click('#doc-editor [data-img="one"]', { button: "right" });
    await page.waitForSelector("#doc-context-menu:not([hidden])");
    const imgCtx = await ctxLabels();
    assert.ok(imgCtx.labels.includes("그림 서식/크기…"));
    assert.ok(imgCtx.labels.includes("텍스트 줄 바꿈"));

    await page.click('#doc-editor [data-lnk="one"]', { button: "right" });
    await page.waitForSelector("#doc-context-menu:not([hidden])");
    const linkCtx = await ctxLabels();
    assert.ok(linkCtx.labels.includes("하이퍼링크 편집…"));
    assert.ok(linkCtx.labels.includes("링크 열기"));

    await page.keyboard.press("Escape");
    await page.evaluate(() => {
      window.getSelection()?.removeAllRanges?.();
      const bar = document.getElementById("doc-mini-toolbar");
      if (bar) bar.hidden = true;
    });
    await page.click('#doc-editor [data-toc="one"]', { button: "right" });
    await page.waitForSelector("#doc-context-menu:not([hidden])");
    const tocCtx = await ctxLabels();
    assert.equal(tocCtx.labels.includes("하이퍼링크 제거"), false);
    assert.ok(tocCtx.labels.includes("복사하기"), "the reference DOC context menu labels copy as 복사하기");

    await page.keyboard.press("Escape");
    assert.equal(await page.evaluate(() => document.getElementById("doc-context-menu").hidden), true);

    // Pages context wording
    await page.evaluate(() => {
      document.getElementById("app").dataset.docFlavor = "pages";
      document.getElementById("doc-editor").dataset.eoDocFlavor = "pages";
      window.__CONSORSOFFICE_ACTIVATE_MODULE__("DOC");
    });
    await page.waitForSelector("#pages-inspector:not([hidden])");
    const pagesLayout = await page.evaluate(() => {
      const scroll = document.querySelector(".doc-scroll-container").getBoundingClientRect();
      const editor = document.getElementById("doc-editor").getBoundingClientRect();
      const cell = document.querySelector('#doc-editor [data-td="cell"]');
      const cellBox = cell.getBoundingClientRect();
      return {
        scrollWidth: scroll.width,
        editorWidth: editor.width,
        editorInside: editor.left >= scroll.left - 1 && editor.right <= scroll.right + 1,
        hitCell: document.elementFromPoint(cellBox.left + cellBox.width / 2, cellBox.top + cellBox.height / 2) === cell,
      };
    });
    assert.ok(pagesLayout.scrollWidth >= pagesLayout.editorWidth - 1, `the Pages scroll area keeps the page's width (${pagesLayout.scrollWidth} vs ${pagesLayout.editorWidth})`);
    assert.equal(pagesLayout.editorInside, true, "the page stays inside the Pages scroll area");
    assert.equal(pagesLayout.hitCell, true, "the table cell is hit-testable in the Pages window");

    // The Pages inspector and the review pane share the right side without overlapping, and the page stays inside the scroll area.
    await page.evaluate(() => {
      document.getElementById("doc-editor").dataset.eoTrackChanges = "true";
      window.__CONSORSOFFICE_DOC_NOTES_API__?.syncAll?.();
    });
    await page.waitForSelector("#doc-review-pane:not([hidden])");
    const bothPanes = await page.evaluate(() => {
      const review = document.getElementById("doc-review-pane").getBoundingClientRect();
      const inspector = document.getElementById("pages-inspector").getBoundingClientRect();
      const scroll = document.querySelector(".doc-scroll-container").getBoundingClientRect();
      const editor = document.getElementById("doc-editor").getBoundingClientRect();
      return {
        reviewLeft: review.left, reviewRight: review.right, reviewWidth: review.width,
        inspectorLeft: inspector.left, inspectorRight: inspector.right, inspectorWidth: inspector.width,
        scrollWidth: scroll.width, scrollLeft: scroll.left, editorWidth: editor.width, editorLeft: editor.left, editorRight: editor.right,
        dense: document.documentElement.getAttribute("data-eo-right-dock-dense"),
        sideWidth: getComputedStyle(document.documentElement).getPropertyValue("--doc-side-width").trim(),
        overlap: !(review.right <= inspector.left + 1 || inspector.right <= review.left + 1),
      };
    });
    assert.equal(bothPanes.overlap, false, `review pane and inspector must not overlap: ${JSON.stringify(bothPanes)}`);
    assert.ok(bothPanes.reviewWidth >= 80 && bothPanes.inspectorWidth >= 80, `both side panes keep a usable width: ${JSON.stringify(bothPanes)}`);
    assert.equal(bothPanes.dense, "true");
    assert.ok(parseFloat(bothPanes.sideWidth) >= 80 && parseFloat(bothPanes.sideWidth) <= 220, `side panes shrink to fit the stage: ${bothPanes.sideWidth}`);
    assert.ok(bothPanes.scrollWidth >= bothPanes.editorWidth - 1, `the page keeps its width with both panes open (${bothPanes.scrollWidth} vs ${bothPanes.editorWidth})`);
    assert.ok(bothPanes.editorLeft >= bothPanes.scrollLeft - 1 && bothPanes.editorRight <= bothPanes.scrollLeft + bothPanes.scrollWidth + 1, `the page stays inside the scroll area with both panes open: ${JSON.stringify(bothPanes)}`);
    await page.click("#btn-doc-review-close");
    await page.waitForSelector("#doc-review-pane[hidden]", { state: "attached" });
    assert.equal(await page.evaluate(() => document.documentElement.getAttribute("data-eo-right-dock-dense")), null);
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--doc-side-width").trim()), "260px");

    // PD-531: Format panel + Copilot open simultaneously keep usable widths, aligned headers, 0 clipped controls, and hidden fill rows collapsed.
    await page.click("#btn-copilot-toggle");
    await page.waitForSelector("#eo-copilot-shell:not([hidden])");
    const formatAndCopilot = await page.evaluate(() => {
      const insp = document.getElementById("pages-inspector");
      const copilot = document.getElementById("eo-copilot-shell");
      const ir = insp.getBoundingClientRect();
      const cr = copilot.getBoundingClientRect();
      const iHead = insp.querySelector(".doc-review-head").getBoundingClientRect();
      const cHead = copilot.querySelector(".eo-copilot-head").getBoundingClientRect();
      const grad = document.getElementById("pages-insp-grad-row").getBoundingClientRect();
      const imgFill = document.getElementById("pages-insp-imgfill-row").getBoundingClientRect();
      let clipped = 0;
      for (const el of insp.querySelectorAll("button, input, select, label, span, .custom-select-trigger, .pages-insp-row")) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        if (r.right > ir.right + 1) clipped += 1;
      }
      return {
        inspectorWidth: Math.round(ir.width),
        copilotWidth: Math.round(cr.width),
        overlap: !(ir.right <= cr.left + 1 || cr.right <= ir.left + 1),
        headHeightDelta: Math.abs(iHead.height - cHead.height),
        gradHeight: grad.height,
        imgFillHeight: imgFill.height,
        clipped,
      };
    });
    assert.equal(formatAndCopilot.overlap, false, `Format panel and Copilot must not overlap: ${JSON.stringify(formatAndCopilot)}`);
    assert.ok(formatAndCopilot.inspectorWidth >= 220, `Format panel keeps usable width beside Copilot: ${JSON.stringify(formatAndCopilot)}`);
    assert.ok(formatAndCopilot.copilotWidth >= 260, `Copilot keeps usable width beside Format panel: ${JSON.stringify(formatAndCopilot)}`);
    assert.ok(formatAndCopilot.headHeightDelta <= 1, `Format and Copilot headers align: ${JSON.stringify(formatAndCopilot)}`);
    assert.equal(formatAndCopilot.gradHeight, 0, "hidden gradient row must stay collapsed in solid fill mode");
    assert.equal(formatAndCopilot.imgFillHeight, 0, "hidden image fill row must stay collapsed in solid fill mode");
    assert.equal(formatAndCopilot.clipped, 0, `no controls clip inside Format panel beside Copilot: ${JSON.stringify(formatAndCopilot)}`);

    // PD-531: Document sidebar keeps full button height, 4-col margin grid without clipping, and flush-right section swatch; Image/Table buttons never truncate; resizer drags without dead zone.
    await page.click("#btn-pages-mode-document");
    await page.waitForSelector("#pages-document-sidebar:not([hidden])");
    const docTabCheck = await page.evaluate(() => {
      const insp = document.getElementById("pages-inspector");
      const ir = insp.getBoundingClientRect();
      const setupBtnHeight = Math.round(document.getElementById("btn-pages-insp-setup").getBoundingClientRect().height);
      const topRow = document.getElementById("pages-doc-margin-top").closest(".pages-insp-row");
      const leftRow = document.getElementById("pages-doc-margin-left").closest(".pages-insp-row");
      const topCs = getComputedStyle(topRow);
      const cols = topCs.gridTemplateColumns.trim().split(/\s+/).filter(Boolean);
      const overlaps = [];
      for (const row of [topRow, leftRow]) {
        const kids = Array.from(row.children).map((el) => ({ tag: el.tagName, text: (el.textContent || "").trim(), r: el.getBoundingClientRect() }));
        for (let i = 0; i + 1 < kids.length; i += 1) {
          if (kids[i].r.right > kids[i + 1].r.left + 1) overlaps.push(`${kids[i].text}->${kids[i + 1].tag}`);
        }
      }
      let clipped = 0;
      for (const el of document.querySelectorAll("#pages-doc-sub-doc button, #pages-doc-sub-doc input, #pages-doc-sub-doc select, #pages-doc-sub-doc label, #pages-doc-sub-doc .custom-select-trigger, #pages-doc-sub-doc .eo-stepper")) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        if (r.right > ir.right + 1) clipped += 1;
      }
      return { setupBtnHeight, display: topCs.display, colCount: cols.length, col0: Math.round(parseFloat(cols[0])), col2: Math.round(parseFloat(cols[2])), overlaps, clipped };
    });
    assert.ok(docTabCheck.setupBtnHeight >= 20, `Document setup button keeps full height: ${JSON.stringify(docTabCheck)}`);
    assert.equal(docTabCheck.display, "grid", `Document margin 2-pair row uses 4-col grid: ${JSON.stringify(docTabCheck)}`);
    assert.equal(docTabCheck.colCount, 4, `Document margin 2-pair row keeps 4 grid tracks: ${JSON.stringify(docTabCheck)}`);
    assert.equal(docTabCheck.col0, 36, `Document margin label track 1 stays 36px: ${JSON.stringify(docTabCheck)}`);
    assert.equal(docTabCheck.col2, 36, `Document margin label track 3 stays 36px: ${JSON.stringify(docTabCheck)}`);
    assert.deepEqual(docTabCheck.overlaps, [], `Document margin labels never overlap inputs: ${JSON.stringify(docTabCheck)}`);
    assert.equal(docTabCheck.clipped, 0, `Document sub-tab controls never clip beside Copilot: ${JSON.stringify(docTabCheck)}`);
    await page.click("#btn-pages-doc-tab-sec");
    await page.waitForSelector("#pages-doc-sub-sec:not([hidden])");
    const docSidebarCheck = await page.evaluate(() => {
      const ir = document.getElementById("pages-inspector").getBoundingClientRect();
      const row = document.getElementById("pages-doc-section-label").parentElement;
      const swatch = document.getElementById("pages-doc-section-bg-host").getBoundingClientRect();
      let clipped = 0;
      for (const el of document.querySelectorAll("#pages-doc-sub-sec button, #pages-doc-sub-sec input, #pages-doc-sub-sec label, #pages-doc-sub-sec .eo-stepper")) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        if (r.right > ir.right + 1) clipped += 1;
      }
      return {
        secRowDisplay: getComputedStyle(row).display,
        swatchRightGap: Math.round(row.getBoundingClientRect().right - swatch.right),
        clipped,
      };
    });
    assert.equal(docSidebarCheck.secRowDisplay, "flex", `Section row stays flex (not 4-col grid): ${JSON.stringify(docSidebarCheck)}`);
    assert.ok(docSidebarCheck.swatchRightGap <= 2, `Section swatch aligns flush right: ${JSON.stringify(docSidebarCheck)}`);
    assert.equal(docSidebarCheck.clipped, 0, `Section sub-tab controls never clip beside Copilot: ${JSON.stringify(docSidebarCheck)}`);
    await page.click("#btn-pages-doc-tab-doc");
    await page.click("#btn-pages-mode-format");
    await page.waitForSelector("#pages-format-sidebar:not([hidden])");
    const tabOverflow = await page.evaluate(() => {
      const panes = Array.from(document.querySelectorAll("#pages-format-sidebar .pages-insp-body"));
      const truncated = [];
      for (const tab of ["image", "table"]) {
        for (const p of panes) p.hidden = p.dataset.pagesPane !== tab;
        const pane = document.getElementById(`pages-pane-${tab}`);
        for (const btn of pane.querySelectorAll("button.dialog-btn")) {
          if (btn.scrollWidth > btn.clientWidth + 1) truncated.push(`${tab}:${btn.textContent.trim()}`);
        }
      }
      for (const p of panes) p.hidden = p.dataset.pagesPane !== "style";
      return truncated;
    });
    assert.deepEqual(tabOverflow, [], `Pages inspector buttons must not truncate beside Copilot: ${JSON.stringify(tabOverflow)}`);
    const resizerBox = await page.evaluate(() => {
      const r = document.getElementById("copilot-resizer").getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + 80) };
    });
    await page.mouse.move(resizerBox.x, resizerBox.y);
    await page.mouse.down();
    await page.mouse.move(resizerBox.x - 140, resizerBox.y, { steps: 6 });
    await page.mouse.up();
    const afterDragLeft = await page.evaluate(() => ({
      aria: Number(document.getElementById("copilot-resizer").getAttribute("aria-valuenow")),
      actual: Math.round(document.getElementById("eo-copilot-shell").getBoundingClientRect().width),
      inspW: Math.round(document.getElementById("pages-inspector").getBoundingClientRect().width),
    }));
    assert.ok(Math.abs(afterDragLeft.aria - afterDragLeft.actual) <= 2, `Copilot resizer aria matches rendered width: ${JSON.stringify(afterDragLeft)}`);
    assert.ok(afterDragLeft.inspW >= 220, `Format panel stays usable after Copilot resize: ${JSON.stringify(afterDragLeft)}`);
    const resizerBox2 = await page.evaluate(() => {
      const r = document.getElementById("copilot-resizer").getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + 80) };
    });
    await page.mouse.move(resizerBox2.x, resizerBox2.y);
    await page.mouse.down();
    await page.mouse.move(resizerBox2.x + 40, resizerBox2.y, { steps: 4 });
    await page.mouse.up();
    const afterDragRight = await page.evaluate(() => Math.round(document.getElementById("eo-copilot-shell").getBoundingClientRect().width));
    assert.ok(afterDragRight <= afterDragLeft.actual - 30, `Dragging resizer right shrinks Copilot immediately without dead zone (${afterDragLeft.actual} -> ${afterDragRight})`);
    await page.dblclick("#copilot-resizer");

    await page.click("#btn-copilot-close");
    await page.waitForSelector("#eo-copilot-shell[hidden]", { state: "attached" });
    await page.click('#doc-editor [data-td="cell"]', { button: "right" });
    await page.waitForSelector("#doc-context-menu:not([hidden])");
    const pagesTd = await ctxLabels();
    assert.ok(pagesTd.labels.includes("위에 행 추가"));
    await page.click('#doc-editor [data-img="one"]', { button: "right" });
    await page.waitForSelector("#doc-context-menu:not([hidden])");
    const pagesImg = await ctxLabels();
    assert.ok(pagesImg.labels.includes("마스크 편집"));
    assert.ok(pagesImg.labels.includes("원본 크기"));
    await page.keyboard.press("Escape");

    // Restore DOC flavor & test non-modal docked panels + mutual exclusion + foreground modal Escape + module switch
    await page.evaluate(() => {
      delete document.getElementById("app").dataset.docFlavor;
      delete document.getElementById("doc-editor").dataset.eoDocFlavor;
      window.__CONSORSOFFICE_ACTIVATE_MODULE__("DOC");
    });

    await page.evaluate(() => document.querySelector('#menu-bar .md-item[data-studio-menu-cmd="doc-obj-select-pane"]').click());
    await page.waitForSelector("#doc-select-dialog[open]");
    assert.equal(await page.evaluate(() => document.getElementById("doc-select-dialog").matches(":modal")), false);

    await page.evaluate(() => document.querySelector('#menu-bar .md-item[data-studio-menu-cmd="format-styles"]').click());
    await page.waitForSelector("#doc-styles-dialog[open]");
    assert.equal(await page.evaluate(() => document.getElementById("doc-select-dialog").open), false);
    assert.equal(await page.evaluate(() => document.getElementById("doc-styles-dialog").matches(":modal")), false);

    // Apply style while docked, undo while docked, foreground modal Esc precedence
    await page.evaluate(() => {
      const p = document.querySelector('#doc-editor [data-p="body"]');
      const r = document.createRange();
      r.setStart(p.firstChild, 0);
      r.setEnd(p.firstChild, 2);
      window.getSelection().removeAllRanges();
      window.getSelection().addRange(r);
      document.getElementById("doc-styles-list").value = "제목 1";
      document.getElementById("btn-doc-styles-apply").click();
    });
    assert.equal(await page.evaluate(() => document.getElementById("doc-styles-dialog").open), true);
    assert.equal(await page.evaluate(() => Boolean(document.querySelector("#doc-editor h1"))), true);
    await page.evaluate(() => window.__CONSORSOFFICE_NATIVE_MENU__("edit:undo"));
    await page.waitForFunction(() => !document.querySelector("#doc-editor h1"));

    await page.click("#btn-doc-styles-new");
    await page.waitForSelector("#doc-style-edit-dialog[open]");
    await page.keyboard.press("Escape");
    assert.equal(await page.evaluate(() => document.getElementById("doc-style-edit-dialog").open), false);
    assert.equal(await page.evaluate(() => document.getElementById("doc-styles-dialog").open), true);
    await page.keyboard.press("Escape");
    assert.equal(await page.evaluate(() => document.getElementById("doc-styles-dialog").open), false);

    await page.evaluate(() => document.querySelector('#menu-bar .md-item[data-studio-menu-cmd="view-outline"]').click());
    await page.waitForSelector("#outline-dialog[open]");
    assert.equal(await page.evaluate(() => document.getElementById("outline-dialog").matches(":modal")), false);

    await page.click("#doc-nav-tab-results");
    await page.focus("#doc-nav-search-input");
    await page.keyboard.press("Escape");
    assert.equal(await page.evaluate(() => document.getElementById("outline-dialog").open), false);

    await page.evaluate(() => document.querySelector('#menu-bar .md-item[data-studio-menu-cmd="view-outline"]').click());
    await page.waitForSelector("#outline-dialog[open]");

    await page.evaluate(() => window.__CONSORSOFFICE_ACTIVATE_MODULE__("SHEET"));
    await page.waitForSelector("#pane-sheet:not([hidden])");
    assert.equal(await page.evaluate(() => document.getElementById("outline-dialog").open), false);

    assert.deepEqual(errs, [], `pageerror count must be 0: ${errs.join("; ")}`);
  }],
];

export const sheetP1Pd493Steps = [
  ["PD-493 시트: 비모달 도킹 선택 창·파일 ▸ 옵션 4탭·Enter/0숨김/R1C1/저장", async (page) => {
    const errs = trackPageErrors(page);

    await page.evaluate(() => document.querySelector('[data-sheet-act="select-pane"]').click());
    await page.waitForSelector("#sheet-select-dialog[open]");
    assert.equal(await page.evaluate(() => document.getElementById("sheet-select-dialog").matches(":modal")), false);

    await page.evaluate(() => document.querySelector('[data-sheet-act="watch-window"]').click());
    await page.waitForSelector("#sheet-watch-dialog[open]");
    assert.equal(await page.evaluate(() => document.getElementById("sheet-select-dialog").open), false);
    await page.keyboard.press("Escape");
    assert.equal(await page.evaluate(() => document.getElementById("sheet-watch-dialog").open), false);

    await page.evaluate(() => {
      document.querySelector('#menu-bar .md-item[data-kinds~="SHEET"][data-studio-menu-cmd="doc-options"]').click();
    });
    await page.waitForSelector("#sheet-options-dialog[open]");
    for (const tab of ["general", "formulas", "advanced", "save"]) {
      if (tab !== "general") await page.click(`#sheet-options-dialog [data-sheet-opt-tab="${tab}"]`);
      const violations = analyzeDialog(await measureDialog(page, "sheet-options-dialog"));
      assert.deepEqual(violations.map((v) => v.message), [], `sheet-options-dialog (${tab}) layout guard`);
    }

    await page.evaluate(() => {
      document.getElementById("sheet-opt-font-size").value = "9999";
      document.getElementById("sheet-opt-sheet-count").value = "99";
      document.getElementById("sheet-opt-r1c1").checked = true;
      document.getElementById("sheet-opt-enter-dir").value = "right";
      document.getElementById("sheet-opt-gridlines").checked = false;
      document.getElementById("sheet-opt-show-zeros").checked = false;
      document.getElementById("sheet-opt-autorecover-min").value = "500";
      document.getElementById("sheet-opt-save-fmt").value = "ods";
      document.getElementById("btn-sheet-opt-ok").click();
    });
    await page.waitForSelector("#sheet-options-dialog[open]", { state: "hidden" });

    const state = await page.evaluate(() => ({
      stored: JSON.parse(localStorage.getItem("consorsoffice.sheet-options")),
      activeRef: document.getElementById("active-cell-ref").textContent.trim(),
      col2: document.querySelector("#sheet-grid thead th[data-col='B']").textContent.trim(),
      gridlines: document.getElementById("sheet-grid").dataset.gridlines,
    }));
    assert.equal(state.stored.defaultFontSizePt, 11);
    assert.equal(state.stored.newSheetCount, 1);
    assert.equal(state.stored.autoRecoverMinutes, 10);
    assert.equal(state.activeRef, "R1C1");
    assert.equal(state.col2, "2");
    assert.equal(state.gridlines, "off");

    await page.click('#pane-sheet td[data-cell="A1"]');
    await page.keyboard.type("0");
    await page.keyboard.press("Enter");
    assert.equal(await page.evaluate(() => document.getElementById("active-cell-ref").textContent.trim()), "R1C2");
    assert.equal(await page.evaluate(() => document.querySelector('#pane-sheet td[data-cell="A1"]').textContent), "");
    assert.equal(await page.evaluate(() => document.querySelector('#pane-sheet td[data-cell="A1"]').dataset.raw), "0");

    assert.deepEqual(errs, [], `pageerror count must be 0: ${errs.join("; ")}`);
  }],
];

export const slideP1Pd493Steps = [
  ["PD-493 슬라이드: 서식 도구줄·색 팝오버·비모달 애니메이션 창·파일 ▸ 옵션 3탭", async (page) => {
    const errs = trackPageErrors(page);

    assert.equal(await page.evaluate(() => {
      const bar = document.getElementById("slide-style-bar");
      const inp = document.getElementById("slide-textcolor-input");
      return {
        visible: Boolean(bar) && bar.getBoundingClientRect().height > 0,
        customSelect: Boolean(document.getElementById("slide-font-select")?.closest(".custom-select")),
        hiddenNativeColor: Boolean(inp) && inp.classList.contains("eo-color-input") && inp.getAttribute("aria-hidden") === "true",
      };
    }).then((x) => x.visible && x.customSelect && x.hiddenNativeColor), true);

    await page.evaluate(() => {
      window.__CONSORSOFFICE_SLIDE_CANVAS__.addElement({
        kind: "textbox", x: 100, y: 100, w: 300, h: 100,
        text: "서식 테스트", font: "Pretendard", fontSizePt: 24, bold: true, align: "center", color: "2563EB",
      });
    });
    assert.equal(await page.evaluate(() => document.getElementById("slide-font-select").value), "Pretendard");
    assert.equal(await page.evaluate(() => document.getElementById("slide-font-size-input").value), "24");
    assert.equal(await page.evaluate(() => document.getElementById("btn-slide-style-bold").getAttribute("aria-pressed")), "true");

    await page.click("#btn-slide-style-italic");
    await page.click("#btn-slide-bullet");
    await page.click("#slide-textcolor-host [data-color-toggle]");
    await page.waitForSelector("#slide-textcolor-palette:not([hidden])");
    await page.click('#slide-textcolor-palette .sb-hl-swatch[aria-label="#ff0000"]');

    const mutated = await page.evaluate(() => window.__CONSORSOFFICE_SLIDE_CANVAS__.getSelectedElement());
    assert.equal(mutated.italic, true);
    assert.ok(mutated.para?.bullet);
    assert.equal(mutated.color, "FF0000");
    await page.evaluate(() => window.__CONSORSOFFICE_NATIVE_MENU__("edit:undo"));
    assert.notEqual(await page.evaluate(() => window.__CONSORSOFFICE_SLIDE_CANVAS__.getSelectedElement().color), "FF0000");

    // Non-modal slide-anim-dialog vs slide-select-dialog
    await page.evaluate(() => window.__CONSORSOFFICE_SLIDE_RUN_ACT__("anim-pane"));
    await page.waitForSelector("#slide-anim-dialog[open]");
    assert.equal(await page.evaluate(() => document.getElementById("slide-anim-dialog").matches(":modal")), false);
    await page.evaluate(() => window.__CONSORSOFFICE_SLIDE_RUN_ACT__("select-pane"));
    await page.waitForSelector("#slide-select-dialog[open]");
    assert.equal(await page.evaluate(() => document.getElementById("slide-anim-dialog").open), false);
    await page.keyboard.press("Escape");
    assert.equal(await page.evaluate(() => document.getElementById("slide-select-dialog").open), false);

    // Slide options dialog 3 tabs + layout guard + end-black screen
    await page.evaluate(() => {
      document.querySelector('#menu-bar .md-item[data-kinds~="SLIDE"][data-studio-menu-cmd="doc-options"]').click();
    });
    await page.waitForSelector("#slide-options-dialog[open]");
    for (const tab of ["general", "save", "advanced"]) {
      if (tab !== "general") await page.click(`#slide-options-dialog [data-slide-opt-tab="${tab}"]`);
      const violations = analyzeDialog(await measureDialog(page, "slide-options-dialog"));
      assert.deepEqual(violations.map((v) => v.message), [], `slide-options-dialog (${tab}) layout guard`);
    }

    await page.evaluate(() => {
      document.getElementById("slide-opt-user-name").value = "이순신";
      document.getElementById("slide-opt-end-black").checked = true;
      document.getElementById("slide-opt-max-undo").value = "20";
      document.getElementById("slide-opt-snap").checked = false;
      document.getElementById("btn-slide-opt-ok").click();
    });
    await page.waitForSelector("#slide-options-dialog[open]", { state: "hidden" });
    assert.equal(await page.evaluate(() => window.__CONSORSOFFICE_SLIDE_CANVAS__.isSnapEnabled()), false);

    await page.click("#btn-slide-show");
    await page.waitForSelector("#slide-show-overlay:not([hidden])");
    await page.keyboard.press("ArrowRight");
    assert.equal(await page.evaluate(() => document.getElementById("slide-show-overlay").dataset.screen), "end-black");
    await page.keyboard.press("ArrowRight");
    await page.waitForSelector("#slide-show-overlay[hidden]", { state: "attached" });

    assert.deepEqual(errs, [], `pageerror count must be 0: ${errs.join("; ")}`);
  }],
];
