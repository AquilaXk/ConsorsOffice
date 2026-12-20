import assert from "node:assert/strict";
import { analyzeDialog, measureDialog } from "./dialog-layout.mjs";

const trackPageErrors = (page) => {
  const errs = [];
  page.on("pageerror", (e) => errs.push(e.message));
  return errs;
};

async function verifyColorPopover(page, hostSel, openBefore = null, closeAfter = null) {
  if (openBefore) await openBefore();
  const state = await page.evaluate((sel) => {
    const host = document.querySelector(sel);
    if (!host) throw new Error("missing color host: " + sel);
    const input = host.querySelector('input[type="color"]');
    const toggle = host.querySelector("[data-color-toggle]");
    const panel = host.querySelector(".sb-hl-palette");
    return {
      hasEoClass: input?.classList?.contains("eo-color-input"),
      ariaHidden: input?.getAttribute("aria-hidden"),
      tabIndex: input?.tabIndex,
      hasToggle: Boolean(toggle),
      hasPanel: Boolean(panel),
    };
  }, hostSel);
  assert.equal(state.hasEoClass, true, `${hostSel} eo-color-input`);
  assert.equal(state.ariaHidden, "true", `${hostSel} aria-hidden`);
  assert.equal(state.tabIndex, -1, `${hostSel} tabIndex`);
  assert.equal(state.hasToggle && state.hasPanel, true, `${hostSel} toggle+panel`);

  await page.click(`${hostSel} [data-color-toggle]`);
  await page.waitForSelector(`${hostSel} .sb-hl-palette:not([hidden])`);
  const popupInfo = await page.evaluate((sel) => {
    const panel = document.querySelector(`${sel} .sb-hl-palette`);
    const r = panel.getBoundingClientRect();
    return {
      hidden: panel.hidden,
      w: r.width,
      h: r.height,
      left: r.left,
      top: r.top,
      right: r.right,
      bottom: r.bottom,
      iw: window.innerWidth,
      ih: window.innerHeight,
    };
  }, hostSel);
  assert.equal(popupInfo.hidden, false);
  assert.ok(popupInfo.w > 80 && popupInfo.h > 80, `${hostSel} popup size: ${JSON.stringify(popupInfo)}`);
  assert.ok(popupInfo.left >= 0 && popupInfo.top >= 0 && popupInfo.right <= popupInfo.iw && popupInfo.bottom <= popupInfo.ih, JSON.stringify(popupInfo));

  await page.click(`${hostSel} .sb-hl-swatch[aria-label="#ff0000"]`);
  await page.waitForSelector(`${hostSel} .sb-hl-palette[hidden]`, { state: "attached" });
  const chosen = await page.evaluate((sel) => {
    const host = document.querySelector(sel);
    const input = host.querySelector('input[type="color"]');
    const chip = host.querySelector(".dialog-swatch-chip");
    return {
      val: input?.value?.toLowerCase(),
      swatch: chip?.style?.getPropertyValue("--dialog-swatch")?.toLowerCase(),
      hidden: host.querySelector(".sb-hl-palette")?.hidden,
    };
  }, hostSel);
  assert.equal(chosen.val, "#ff0000");
  assert.equal(chosen.swatch, "#ff0000");
  assert.equal(chosen.hidden, true);
  if (closeAfter) await closeAfter();
}

export const sheetP1Pd492Steps = [
  ["PD-492 시트: Sheet1 초기 탭, 색 팝오버 위젯 및 확정 문구", async (page) => {
    const errs = trackPageErrors(page);

    const sheetInfo = await page.evaluate(() => {
      const bareColor = [...document.querySelectorAll('input[type="color"]')].filter((inp) => {
        if (inp.id === "sheet-tab-color-input") return false;
        const h = inp.closest(".sb-color-host");
        return !(h && h.querySelector("[data-color-toggle]") && h.querySelector(".sb-hl-palette"));
      });
      const tab = document.querySelector("#sheet-tab-bar .sheet-tab-btn[data-sheet-tab='Sheet1']");
      return {
        bareIds: bareColor.map((el) => el.id),
        tabText: tab?.textContent?.trim(),
        rotVertical: document.querySelector('[data-sheet-look="rot-vertical"] .md-label')?.textContent?.trim(),
        insertEq: document.querySelector('[data-sheet-act="insert-equation"] .md-label')?.textContent?.trim(),
        linkTitle: document.getElementById("sheet-link-dialog-title")?.textContent?.trim(),
        filterMenu: document.querySelector('[data-filter-act="custom"] .md-label')?.textContent?.trim(),
        filterTitle: document.getElementById("sheet-filter-dialog-title")?.textContent?.trim(),
        cfQuickTitle: document.getElementById("sheet-cfq-title")?.textContent?.trim(),
      };
    });
    assert.deepEqual(sheetInfo.bareIds, []);
    assert.equal(sheetInfo.tabText, "Sheet1");
    assert.equal(sheetInfo.rotVertical, "세로 쓰기");
    assert.equal(sheetInfo.insertEq, "새 수식 삽입…");
    assert.equal(sheetInfo.linkTitle, "하이퍼링크 삽입");
    assert.equal(sheetInfo.filterMenu, "사용자 지정 자동 필터…");
    assert.equal(sheetInfo.filterTitle, "사용자 지정 자동 필터");
    assert.equal(sheetInfo.cfQuickTitle, "새 서식 규칙");

    // Conditional formatting title switching (새 서식 규칙 vs 조건부 서식 규칙 관리자)
    await page.evaluate(() => document.querySelector('[data-sheet-cf="new"]').click());
    await page.waitForSelector("#sheet-cf-dialog[open]");
    assert.equal(await page.evaluate(() => document.getElementById("sheet-cf-dialog-title")?.textContent?.trim()), "새 서식 규칙");
    await page.evaluate(() => document.getElementById("sheet-cf-dialog").close());
    await page.evaluate(() => document.querySelector('[data-sheet-cf="manage"]').click());
    await page.waitForSelector("#sheet-cf-dialog[open]");
    assert.equal(await page.evaluate(() => document.getElementById("sheet-cf-dialog-title")?.textContent?.trim()), "조건부 서식 규칙 관리자");
    await page.evaluate(() => document.getElementById("sheet-cf-dialog").close());

    // Sheet shape color picker popover inside modal dialog
    await verifyColorPopover(
      page,
      "#sheet-shape-fill-host",
      async () => {
        await page.evaluate(() => {
          const item = [...document.querySelectorAll('#menu-bar .md-item[data-studio-menu-cmd="insert-shape"]')]
            .find((el) => !el.hidden && !el.closest("[hidden]"));
          item.click();
        });
        await page.waitForSelector("#sheet-shape-dialog[open]");
      },
      async () => {
        const violations = analyzeDialog(await measureDialog(page, "sheet-shape-dialog"));
        assert.deepEqual(violations.map((v) => v.message), [], "sheet-shape-dialog layout guard");
        await page.evaluate(() => document.getElementById("sheet-shape-dialog").close());
      },
    );

    assert.deepEqual(errs, [], `pageerror count must be 0: ${errs.join("; ")}`);
  }],
];

export const docP1Pd492Steps = [
  ["PD-492 문서·Pages: 단일 1줄 맥락 tablist, 색 팝오버, 11pt/2.0cm/cm단위, 상태바·문구", async (page) => {
    const errs = trackPageErrors(page);

    // 1. DOC shortcuts, status bar, zoom-fit tooltips, confirmed wording
    const docCheck = await page.evaluate(() => ({
      zoomLabel: document.querySelector('#menu-bar .md-item[data-studio-menu-cmd="zoom-in"] .md-shortcut')?.textContent?.trim(),
      statusPos: document.getElementById("status-studio-pos")?.textContent?.trim(),
      statusFile: document.getElementById("status-doc-filename")?.textContent?.trim(),
      fitWidthTitle: document.getElementById("btn-zoom-fit-width")?.getAttribute("title"),
      fitPageTitle: document.getElementById("btn-zoom-fit-page")?.getAttribute("title"),
      fnTitle: document.getElementById("doc-fn-title")?.textContent?.trim(),
      linkTitle: document.getElementById("doc-link-dialog-title")?.textContent?.trim(),
    }));
    assert.ok(docCheck.zoomLabel === "⌘+" || docCheck.zoomLabel === "Ctrl++", docCheck.zoomLabel);
    assert.match(docCheck.statusPos, /페이지$/);
    assert.match(docCheck.statusFile, /페이지$/);
    assert.equal(docCheck.fitWidthTitle, "페이지 너비");
    assert.equal(docCheck.fitPageTitle, "한 페이지");
    assert.equal(docCheck.fnTitle, "수식");
    assert.equal(docCheck.linkTitle, "하이퍼링크 삽입");

    // 2. Dialog color picker popover in DOC Borders & Shading
    await verifyColorPopover(
      page,
      "#doc-pb-color-host",
      async () => {
        await page.click("#doc-editor p");
        await page.evaluate(() => document.querySelector('#menu-bar .md-item[data-studio-menu-cmd="format-borders"]')?.click());
        await page.waitForSelector("#doc-para-border-dialog[open]");
      },
      async () => {
        for (const tab of ["border", "shade", "page"]) {
          if (tab !== "border") await page.click(`#doc-para-border-dialog [data-pb-tab="${tab}"]`);
          const violations = analyzeDialog(await measureDialog(page, "doc-para-border-dialog"));
          assert.deepEqual(violations.map((v) => v.message), [], `doc-para-border-dialog (${tab}) layout guard`);
        }
        await page.evaluate(() => document.getElementById("doc-para-border-dialog").close());
      },
    );

    // Measure doc-style-edit-dialog, doc-textfx-dialog, and doc-shape-dialog layout guard
    await page.evaluate(() => document.querySelector('#menu-bar .md-item[data-studio-menu-cmd="format-styles"]')?.click());
    await page.waitForSelector("#doc-styles-dialog[open]");
    await page.click("#btn-doc-styles-new");
    await page.waitForSelector("#doc-style-edit-dialog[open]");
    assert.deepEqual(analyzeDialog(await measureDialog(page, "doc-style-edit-dialog")).map((v) => v.message), [], "doc-style-edit-dialog layout guard");
    await page.evaluate(() => {
      document.getElementById("doc-style-edit-dialog").close();
      document.getElementById("doc-styles-dialog").close();
    });

    await page.evaluate(() => document.querySelector('#menu-bar .md-item[data-studio-menu-cmd="format-text-effects"]')?.click());
    await page.waitForSelector("#doc-textfx-dialog[open]");
    assert.deepEqual(analyzeDialog(await measureDialog(page, "doc-textfx-dialog")).map((v) => v.message), [], "doc-textfx-dialog layout guard");
    await page.evaluate(() => document.getElementById("doc-textfx-dialog").close());

    await page.evaluate(() => {
      const item = [...document.querySelectorAll('#menu-bar .md-item[data-studio-menu-cmd="insert-shape"]')]
        .find((el) => !el.hidden && !el.closest("[hidden]"));
      item.click();
    });
    await page.waitForSelector("#doc-shape-dialog[open]");
    assert.deepEqual(analyzeDialog(await measureDialog(page, "doc-shape-dialog")).map((v) => v.message), [], "doc-shape-dialog layout guard");
    await page.evaluate(() => document.getElementById("doc-shape-dialog").close());

    // 3. Switch to Pages flavor and verify single 1-row contextual tablist & defaults
    await page.evaluate(() => {
      document.getElementById("app").dataset.docFlavor = "pages";
      document.getElementById("doc-editor").dataset.eoDocFlavor = "pages";
      window.__CONSORSOFFICE_ACTIVATE_MODULE__("DOC");
    });
    await page.waitForSelector("#pages-format-sidebar:not([hidden])");

    const plainInfo = await page.evaluate(() => {
      const tablists = [...document.querySelectorAll('#pages-format-sidebar [role="tablist"]')];
      const tabs = [...document.querySelectorAll('#pages-format-sidebar [role="tablist"] .pages-insp-tab[role="tab"]')]
        .filter((b) => !b.hidden);
      const rects = tabs.map((b) => b.getBoundingClientRect());
      const sameRow = rects.every((r) => Math.abs(r.top - rects[0].top) <= 4 && r.height > 0);
      return {
        tablistCount: tablists.length,
        labels: tabs.map((b) => b.textContent.trim()),
        sameRow,
        sizeVal: document.getElementById("pages-insp-size")?.value,
        barSizeVal: document.getElementById("doc-font-size-input")?.value,
        marginSummary: document.getElementById("pages-insp-margin-summary")?.textContent?.trim(),
        listOptions: [...document.querySelectorAll("#pages-insp-list option")].map((o) => o.textContent.trim()),
        fitWidthTitle: document.getElementById("btn-zoom-fit-width")?.getAttribute("title"),
        fitPageTitle: document.getElementById("btn-zoom-fit-page")?.getAttribute("title"),
      };
    });
    assert.equal(plainInfo.tablistCount, 1);
    assert.deepEqual(plainInfo.labels, ["스타일", "레이아웃", "추가"]);
    assert.equal(plainInfo.sameRow, true, "visible tabs stay on a single row");
    assert.equal(plainInfo.sizeVal, "11.0");
    assert.equal(plainInfo.barSizeVal, "11.0");
    assert.equal(plainInfo.marginSummary, "상단 2.0 · 하단 2.0 · 왼쪽 2.0 · 오른쪽 2.0 cm");
    assert.deepEqual(plainInfo.listOptions, ["없음", "텍스트 구분점", "숫자", "체크리스트"]);
    assert.equal(plainInfo.fitWidthTitle, "페이지 너비에 맞추기");
    assert.equal(plainInfo.fitPageTitle, "페이지 맞추기");

    // Color picker inside #pages-inspector sidebar
    await verifyColorPopover(page, "#pages-insp-textcolor-host");

    // Contextual TOC + Image + Shape + Table transitions with real clicks (zero manual class clearing)
    await page.evaluate(() => {
      const ed = document.getElementById("doc-editor");
      const plain = document.createElement("p");
      plain.dataset.pd492 = "plain";
      plain.textContent = "일반 복귀 문단";

      const nav = document.createElement("nav");
      nav.className = "eo-doc-toc";
      const tp = document.createElement("p");
      tp.dataset.pd492 = "toc-p";
      tp.textContent = "목차 제목";
      nav.appendChild(tp);

      const img = document.createElement("img");
      img.className = "doc-inline-image";
      img.dataset.pd492 = "img";
      img.alt = "샘플";
      img.src = "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='48' height='24'><rect width='48' height='24' fill='%233b82f6'/></svg>";
      img.style.width = "48px";
      img.style.height = "24px";

      const tb = document.createElement("div");
      tb.className = "eo-textbox";
      tb.dataset.pd492 = "tb";
      tb.dataset.eoTbW = String(70 * 36000);
      tb.dataset.eoTbH = String(40 * 36000);
      tb.textContent = "상자";

      const tbl = document.createElement("table");
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.dataset.pd492 = "td";
      td.textContent = "표 셀";
      tr.appendChild(td);
      tbl.appendChild(tr);

      ed.append(plain, nav, img, tb, tbl);
    });

    const visibleTabState = () =>
      page.evaluate(() => ({
        tabs: [...document.querySelectorAll('#pages-format-sidebar .pages-insp-tab[role="tab"]')]
          .filter((b) => !b.hidden)
          .map((b) => b.textContent.trim()),
        selectedCount: document.querySelectorAll("#doc-editor .eo-doc-obj-selected").length,
        shapeW: document.getElementById("pages-obj-shape-w")?.value,
      }));

    // img -> <p>
    await page.click('#doc-editor [data-pd492="img"]');
    assert.deepEqual(await visibleTabState(), { tabs: ["이미지", "스타일"], selectedCount: 1, shapeW: "7" });
    await page.click('#doc-editor [data-pd492="plain"]');
    assert.deepEqual((await visibleTabState()).tabs, ["스타일", "레이아웃", "추가"]);
    assert.equal((await visibleTabState()).selectedCount, 0);

    // img -> <td>
    await page.click('#doc-editor [data-pd492="img"]');
    assert.deepEqual((await visibleTabState()).tabs, ["이미지", "스타일"]);
    await page.click('#doc-editor [data-pd492="td"]');
    assert.deepEqual((await visibleTabState()).tabs, ["표", "스타일", "레이아웃"]);
    assert.equal((await visibleTabState()).selectedCount, 0);

    // img -> .eo-doc-toc
    await page.click('#doc-editor [data-pd492="img"]');
    assert.deepEqual((await visibleTabState()).tabs, ["이미지", "스타일"]);
    await page.click('#doc-editor [data-pd492="toc-p"]');
    assert.deepEqual((await visibleTabState()).tabs, ["스타일", "레이아웃", "추가", "목차"]);
    assert.equal((await visibleTabState()).selectedCount, 0);

    // shape -> <p>
    await page.click('#doc-editor [data-pd492="tb"]');
    const shapeState = await visibleTabState();
    assert.deepEqual(shapeState.tabs, ["도형", "스타일", "레이아웃"]);
    assert.equal(shapeState.shapeW, "7");
    assert.equal(shapeState.selectedCount, 1);
    await page.click('#doc-editor [data-pd492="plain"]');
    assert.deepEqual((await visibleTabState()).tabs, ["스타일", "레이아웃", "추가"]);
    assert.equal((await visibleTabState()).selectedCount, 0);

    // Back to table via real click
    await page.click('#doc-editor [data-pd492="td"]');
    assert.deepEqual((await visibleTabState()).tabs, ["표", "스타일", "레이아웃"]);

    assert.deepEqual(errs, [], `pageerror count must be 0: ${errs.join("; ")}`);
  }],
];

export const slideP1Pd492Steps = [
  ["PD-492 슬라이드: 마스터 색 팝오버·#slide-nm-font 커스텀 콤보·() 툴팁 구분자·단축키 유일화", async (page) => {
    const errs = trackPageErrors(page);

    const slideInfo = await page.evaluate(() => {
      const visibleShortcuts = [...document.querySelectorAll("#menu-bar .md-item")]
        .filter((el) => !el.hidden && !el.closest("[hidden]"))
        .map((el) => el.querySelector(".md-shortcut")?.textContent?.trim())
        .filter(Boolean);
      const dupes = visibleShortcuts.filter((s, i) => visibleShortcuts.indexOf(s) !== i);
      const nmFont = document.getElementById("slide-nm-font");
      return {
        dupes,
        nmFontTag: nmFont?.tagName,
        nmFontWrapper: nmFont?.parentElement?.dataset?.selectId,
        moveUpTitle: document.getElementById("btn-slide-move-up")?.getAttribute("title"),
        animPainterTitle: document.getElementById("btn-slide-anim-painter")?.getAttribute("title"),
        copilotGhostTitle: document.getElementById("btn-copilot-ghost")?.getAttribute("title"),
      };
    });
    assert.deepEqual(slideInfo.dupes, []);
    assert.equal(slideInfo.nmFontTag, "SELECT");
    assert.equal(slideInfo.nmFontWrapper, "slide-nm-font");
    assert.ok(slideInfo.moveUpTitle === "위로 이동 (Alt+↑)" || slideInfo.moveUpTitle === "위로 이동 (⌥↑)", slideInfo.moveUpTitle);
    assert.equal(slideInfo.animPainterTitle, "애니메이션 복사");
    assert.equal(slideInfo.copilotGhostTitle, "텍스트 예측 (Tab)");

    // Handout master color picker popover in real WebKit
    await verifyColorPopover(
      page,
      "#slide-hm-bg-host",
      async () => {
        await page.evaluate(() => document.querySelector('#menu-bar [data-slide-act="handout-master"]').click());
        await page.waitForSelector("#slide-master-view-panel:not([hidden])");
      },
      async () => {
        await page.click("#btn-slide-master-view-close");
        await page.waitForSelector("#slide-master-view-panel[hidden]", { state: "attached" });
      },
    );

    assert.deepEqual(errs, [], `pageerror count must be 0: ${errs.join("; ")}`);
  }],
];
