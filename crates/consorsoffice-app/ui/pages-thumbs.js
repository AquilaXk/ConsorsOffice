(function (host) {
  "use strict";

  // 보기 > 페이지 썸네일 of the Pages window (PD-453 · PD-477):
  // - Left column with shrunk real page renders (`transform: scale()`), current page marker, and click-to-scroll.
  // - Section background color tint & `data-section` marker per card (`doc-page-overlays.js` + `eoWordMeta.sectionSetups`).
  // - Drag-and-drop (`draggable="true"`) and keyboard (`Alt+ArrowUp`/`Alt+ArrowDown`) page reordering in one undo step,
  //   refusing when a block on the moved page spans multiple pages.
  // - Shared left-sidebar tab strip switching between `페이지 썸네일` and `목차` (`pages-toc-sidebar.js`).
  // Reuse (구현 원칙 3단계): (1) no external library; (2) reuses `office-print.js` `buildPreview`, `doc-page-overlays.js`
  // `sectionIndicesByPage`, `save-payload-doc-meta.js`, and `doc-pages.js`; (3) adds reorder & section tint wiring only.

  const MAX_THUMBS = 500;
  const REFRESH_MS = 400;
  const THUMB_WIDTH_PX = 112;
  const PX_PER_MM = 96 / 25.4;
  const NON_MOVABLE_TAGS = new Set(["FOOTER"]);
  const PAGE_SECTION_BREAKS = new Set(["nextPage", "evenPage", "oddPage"]);
  const feedback = (document, text) => {
    const el = document.getElementById("status-command-feedback");
    if (el) el.textContent = text;
  };

  function firstBlocks(pages, count) {
    const out = new Array(count).fill(null);
    for (const { el, page, endPage } of pages.blockPages()) {
      for (let k = page; k <= Math.min(endPage, count); k += 1) out[k - 1] ??= el;
    }
    return out;
  }

  function isMovableBodyBlock(editor, el) {
    if (!el || el.parentNode !== editor) return false;
    if (NON_MOVABLE_TAGS.has(String(el.tagName || "").toUpperCase())) return false;
    if (el.id === "hwp-manuscript-preview") return false;
    if (el.dataset && (el.dataset.eoHf !== undefined || el.dataset.eoNotes !== undefined || el.dataset.eoComments !== undefined)) {
      return false;
    }
    return true;
  }

  // Reorders top-level body blocks of 1-based `fromPage` to 1-based `toPage` in one undo step.
  // Refuses without modifying DOM if a block on `fromPage` spans multiple pages or no movable blocks exist.
  function reorderPageBlocks(editor, layout, runs, fromPage, toPage) {
    if (!editor || !layout || !Number.isInteger(fromPage) || !Number.isInteger(toPage)) {
      return { ok: false, error: "쪽 이동 정보를 확인할 수 없습니다" };
    }
    if (fromPage < 1 || toPage < 1 || fromPage === toPage) {
      return { ok: false, error: "" };
    }
    const entries = layout.blockPages?.() || [];
    const fromEntries = [];
    const toEntries = [];
    for (const item of entries) {
      if (!isMovableBodyBlock(editor, item.el)) continue;
      if (item.page <= fromPage && item.endPage >= fromPage) fromEntries.push(item);
      if (item.page <= toPage && item.endPage >= toPage) toEntries.push(item);
    }
    if (fromEntries.length === 0 || toEntries.length === 0) {
      return { ok: false, error: "이동할 쪽 본문이 없습니다" };
    }
    if (fromEntries.some((item) => item.page !== item.endPage) || toEntries.some((item) => item.page !== item.endPage)) {
      return { ok: false, error: "여러 쪽에 걸친 블록은 쪽 이동할 수 없습니다" };
    }
    const lo = Math.min(fromPage, toPage);
    const hi = Math.max(fromPage, toPage);
    const movedEls = fromEntries.map((item) => item.el);
    const movedSet = new Set(movedEls);
    const targetEls = toEntries.map((item) => item.el).filter((el) => !movedSet.has(el));
    if (targetEls.length === 0) {
      return { ok: false, error: "이동할 위치가 같습니다" };
    }
    const kids = host.__CONSORSOFFICE_DOC_WORD_COLUMNS__?.flowBlocks?.(editor) ?? Array.from(editor.children || []);
    const spanIdxs = [...movedEls, ...targetEls].map((el) => kids.indexOf(el)).filter((i) => i >= 0);
    const minDomIdx = spanIdxs.length ? Math.min(...spanIdxs) : -1;
    const maxDomIdx = spanIdxs.length ? Math.max(...spanIdxs) : -1;
    const touchesSectionBreak = entries.some((item) => (
      isMovableBodyBlock(editor, item.el)
      && item.page <= hi
      && item.endPage >= lo
      && Boolean(item.el?.dataset?.eoSectionBreak)
    )) || (minDomIdx >= 0 && kids.slice(minDomIdx, maxDomIdx + 1).some((el) => Boolean(el?.dataset?.eoSectionBreak)));
    if (touchesSectionBreak) {
      return { ok: false, error: "구역 나누기가 포함된 쪽은 이동할 수 없습니다" };
    }
    const anchor = fromPage > toPage ? targetEls[0] : targetEls[targetEls.length - 1].nextSibling;
    const fromFirst = movedEls[0];
    const targetFirst = targetEls[0];
    const prevBlockOf = (el) => {
      const idx = kids.indexOf(el);
      return idx > 0 ? kids[idx - 1] : null;
    };
    const fromStartsSection = fromPage === 1 || PAGE_SECTION_BREAKS.has(prevBlockOf(fromFirst)?.dataset?.eoSectionBreak);
    const targetStartsSection = toPage === 1 || PAGE_SECTION_BREAKS.has(prevBlockOf(targetFirst)?.dataset?.eoSectionBreak);
    let nextAfterFrom = movedEls[movedEls.length - 1].nextSibling;
    while (nextAfterFrom && !isMovableBodyBlock(editor, nextAfterFrom)) {
      nextAfterFrom = nextAfterFrom.nextSibling;
    }
    const move = () => {
      const fromHadPageBreak = fromFirst.dataset?.eoBreak === "page";
      const nextHadPageBreak = nextAfterFrom?.dataset?.eoBreak === "page";
      for (const el of movedEls) editor.insertBefore(el, anchor || null);
      if (targetStartsSection && fromHadPageBreak) {
        delete fromFirst.dataset.eoBreak;
        if (!targetFirst.dataset?.eoBreak) targetFirst.dataset.eoBreak = "page";
      } else if (fromStartsSection && nextHadPageBreak) {
        delete nextAfterFrom.dataset.eoBreak;
        if (!fromFirst.dataset?.eoBreak) fromFirst.dataset.eoBreak = "page";
      }
      return { changed: true };
    };
    if (typeof runs?.withUndo === "function") runs.withUndo(move);
    else move();
    layout.layoutNow?.();
    return { ok: true, fromPage, toPage, movedCount: movedEls.length };
  }

  function sectionInfoByPage(editor, layout, count) {
    const meta = host.__CONSORSOFFICE_SAVE_DOC_META__?.readWordMeta?.(editor?.dataset?.eoWordMeta) || {};
    const setups = Array.isArray(meta.sectionSetups) ? meta.sectionSetups : [];
    const pageColor = meta.pageColor || "";
    const pageImage = host.__CONSORSOFFICE_DOC_PAGE_OVERLAYS__?.pageImageUrl?.(meta.pageImage) || "";
    const bgFor = host.__CONSORSOFFICE_DOC_PAGE_OVERLAYS__?.backgroundForPage
      || ((pc, ss, idx) => {
        const entry = ss?.[idx];
        if (entry && Object.hasOwn(entry, "backgroundColor")) return entry.backgroundColor || "";
        return pc || "";
      });
    const out = Array.from({ length: count }, () => ({ section: 0, bg: bgFor(pageColor, setups, 0), image: pageImage }));
    const entries = layout?.blockPages?.() || [];
    const assigned = new Array(count).fill(false);
    let sec = 0;
    for (const item of entries) {
      const p0 = Math.max(0, Math.min(count - 1, (Number(item.page) || 1) - 1));
      const p1 = Math.max(p0, Math.min(count - 1, (Number(item.endPage ?? item.page) || 1) - 1));
      for (let k = p0; k <= p1; k += 1) {
        if (!assigned[k]) {
          out[k] = { section: sec, bg: bgFor(pageColor, setups, sec), image: pageImage };
          assigned[k] = true;
        }
      }
      if (item.el?.dataset?.eoSectionBreak) sec += 1;
    }
    for (let k = 1; k < count; k += 1) {
      if (!assigned[k]) out[k] = { ...out[k - 1] };
    }
    return out;
  }

  function createCard(document, number, pageNode, sizeMm, secInfo, pageStart = 1) {
    const card = document.createElement("div");
    card.className = "pages-thumb";
    card.dataset.page = String(number);
    card.dataset.section = String(secInfo?.section ?? 0);
    card.setAttribute("draggable", "true");
    card.setAttribute("role", "listitem");
    card.setAttribute("tabindex", "0");
    const shownNumber = number + pageStart - 1;
    card.setAttribute("aria-label", shownNumber + "쪽");
    const sheet = document.createElement("div");
    sheet.className = "pages-thumb-sheet";
    if (secInfo?.bg) {
      sheet.style.backgroundColor = "#" + secInfo.bg;
      card.dataset.sectionBg = secInfo.bg;
    }
    if (secInfo?.image) {
      sheet.style.backgroundImage = 'url("' + secInfo.image + '")';
      sheet.style.backgroundSize = "100% 100%";
      sheet.style.backgroundRepeat = "no-repeat";
      sheet.style.backgroundPosition = "center";
    }
    const width = Math.round(sizeMm.width * PX_PER_MM);
    const height = Math.round(sizeMm.height * PX_PER_MM);
    const scale = THUMB_WIDTH_PX / width;
    sheet.style.width = THUMB_WIDTH_PX + "px";
    sheet.style.height = Math.round(height * scale) + "px";
    const paper = document.createElement("div");
    paper.className = "pages-thumb-page";
    paper.style.width = width + "px";
    paper.style.height = height + "px";
    paper.style.transform = "scale(" + scale + ")";
    pageNode.setAttribute("inert", "");
    pageNode.setAttribute("aria-hidden", "true");
    paper.appendChild(pageNode);
    sheet.appendChild(paper);
    const num = document.createElement("span");
    num.className = "pages-thumb-num";
    num.textContent = secInfo && secInfo.section > 0 ? shownNumber + " · 구역 " + (secInfo.section + 1) : String(shownNumber);
    card.appendChild(sheet);
    card.appendChild(num);
    return card;
  }

  function bind(document) {
    const pane = document.getElementById("pages-thumbs");
    const list = document.getElementById("pages-thumbs-list");
    const note = document.getElementById("pages-thumbs-note");
    if (!pane || !list || !note) return null;
    let firsts = [];
    let shownTotal = 0;
    let timer = null;
    let seq = 0;
    let activeTab = "thumbs";
    let dragFromPage = 0;

    const markCurrent = (current) => {
      for (const card of Array.from(list.children)) {
        if (Number(card.dataset.page) === current) card.setAttribute("aria-current", "page");
        else card.removeAttribute("aria-current");
      }
    };

    const showNote = (text) => {
      note.textContent = text;
      note.hidden = text === "";
    };

    function setLeftTab(tab) {
      activeTab = tab === "toc" ? "toc" : "thumbs";
      pane.dataset.pagesLeftTab = activeTab;
      const title = document.getElementById("pages-thumbs-title");
      if (title) title.textContent = activeTab === "toc" ? "목차" : "페이지 썸네일";
      for (const btn of document.querySelectorAll("[data-pages-left-tab]")) {
        const on = btn.dataset.pagesLeftTab === activeTab;
        btn.classList[on ? "add" : "remove"]("active");
        btn.setAttribute("aria-selected", on ? "true" : "false");
      }
      const thumbsPane = document.getElementById("pages-left-pane-thumbs");
      const tocPane = document.getElementById("pages-left-pane-toc");
      if (thumbsPane) thumbsPane.hidden = activeTab !== "thumbs";
      if (tocPane) tocPane.hidden = activeTab !== "toc";
      if (activeTab === "toc") host.__CONSORSOFFICE_PAGES_TOC_SIDEBAR__?.refreshSidebar?.(document);
    }

    async function refresh() {
      timer = null;
      const layout = host.__CONSORSOFFICE_DOC_PAGES__;
      const print = host.__CONSORSOFFICE_OFFICE_PRINT__;
      const editor = document.getElementById("doc-editor");
      if (pane.hidden || !layout || !print?.buildPreview) return;
      if (activeTab === "toc") {
        host.__CONSORSOFFICE_PAGES_TOC_SIDEBAR__?.refreshSidebar?.(document);
        return;
      }
      const mine = ++seq;
      let built;
      try {
        built = await print.buildPreview();
      } catch (err) {
        if (mine !== seq) return;
        list.replaceChildren();
        showNote(err?.message || "페이지 썸네일을 만들 수 없습니다");
        return;
      }
      if (mine !== seq || pane.hidden) return false;
      const total = built.pages.length;
      shownTotal = total;
      const shown = Math.min(total, MAX_THUMBS);
      firsts = firstBlocks(layout, shown);
      const secInfos = sectionInfoByPage(editor, layout, shown);
      const pageStart = host.__CONSORSOFFICE_SAVE_DOC_META__?.pageStartOf?.(editor) ?? 1;
      list.replaceChildren(...built.pages.slice(0, shown).map((page, i) =>
        createCard(document, i + 1, page, built.pageSizesMm[i] ?? built.paperMm, secInfos[i], pageStart),
      ));
      showNote(total > shown ? "처음 " + shown + "쪽만 표시합니다 (전체 " + total + "쪽)" : "");
      markCurrent(layout.currentPage());
      return true;
    }

    const schedule = () => {
      if (pane.hidden) return;
      if (timer !== null) host.clearTimeout(timer);
      timer = host.setTimeout(refresh, REFRESH_MS);
    };

    function runReorder(fromPage, toPage, restoreFocus = false) {
      const editor = document.getElementById("doc-editor");
      const layout = host.__CONSORSOFFICE_DOC_PAGES__;
      const runs = host.__CONSORSOFFICE_DOC_RUNS_CONTROLLER__ || null;
      const res = reorderPageBlocks(editor, layout, runs, fromPage, toPage);
      if (res.ok) {
        feedback(document, fromPage + "쪽을 " + toPage + "쪽 자리로 옮겼습니다");
        void refresh().then((rendered) => {
          if (!rendered || !restoreFocus || pane.hidden) return;
          const card = Array.from(list.children).find((c) => Number(c.dataset?.page) === toPage);
          card?.focus?.();
        });
      } else if (res.error) {
        feedback(document, res.error);
      }
    }

    const goTo = (card) => firsts[Number(card?.dataset.page) - 1]?.scrollIntoView?.({ block: "start" });
    list.addEventListener("click", (ev) => goTo(ev.target?.closest?.(".pages-thumb")));
    list.addEventListener("keydown", (ev) => {
      const card = ev.target?.closest?.(".pages-thumb");
      if (!card) return;
      const page = Number(card.dataset.page);
      if (ev.altKey && (ev.key === "ArrowUp" || ev.key === "ArrowDown")) {
        ev.preventDefault?.();
        const delta = ev.key === "ArrowUp" ? -1 : 1;
        const target = page + delta;
        if (target >= 1 && target <= shownTotal) runReorder(page, target, true);
        return;
      }
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault?.();
        goTo(card);
      }
    });

    list.addEventListener("dragstart", (ev) => {
      const card = ev.target?.closest?.(".pages-thumb");
      if (!card) return;
      dragFromPage = Number(card.dataset.page) || 0;
      card.classList.add("dragging");
      ev.dataTransfer?.setData?.("text/plain", String(dragFromPage));
      if (ev.dataTransfer) ev.dataTransfer.effectAllowed = "move";
    });
    list.addEventListener("dragover", (ev) => {
      const card = ev.target?.closest?.(".pages-thumb");
      if (!card || !dragFromPage) return;
      ev.preventDefault?.();
      for (const c of Array.from(list.children)) c.classList.toggle("drag-over", c === card && Number(c.dataset.page) !== dragFromPage);
    });
    list.addEventListener("dragleave", (ev) => {
      const card = ev.target?.closest?.(".pages-thumb");
      card?.classList?.remove?.("drag-over");
    });
    list.addEventListener("drop", (ev) => {
      const card = ev.target?.closest?.(".pages-thumb");
      const from = dragFromPage;
      dragFromPage = 0;
      for (const c of Array.from(list.children)) c.classList.remove("dragging", "drag-over");
      if (!card || !from) return;
      ev.preventDefault?.();
      const to = Number(card.dataset.page) || 0;
      if (to && to !== from) runReorder(from, to);
    });
    list.addEventListener("dragend", () => {
      dragFromPage = 0;
      for (const c of Array.from(list.children)) c.classList.remove("dragging", "drag-over");
    });

    for (const btn of document.querySelectorAll("[data-pages-left-tab]")) {
      btn.addEventListener("click", () => {
        setLeftTab(btn.dataset.pagesLeftTab);
        if (activeTab === "thumbs") void refresh();
      });
    }

    document.getElementById("btn-pages-thumbs-close")?.addEventListener("click", () => {
      pane.hidden = true;
      seq += 1;
      list.replaceChildren();
    });
    host.__CONSORSOFFICE_DOC_PAGES__?.onChange((state) => {
      if (activeTab === "toc") {
        host.__CONSORSOFFICE_PAGES_TOC_SIDEBAR__?.refreshSidebar?.(document);
        return;
      }
      if (list.children.length === 0 || state.pageCount !== shownTotal) schedule();
      else markCurrent(state.currentPage);
    });
    document.getElementById("doc-editor")?.addEventListener("input", schedule);

    return {
      async toggle(tab = "thumbs") {
        const want = tab === "toc" ? "toc" : "thumbs";
        if (!pane.hidden && activeTab === want) {
          pane.hidden = true;
          seq += 1;
          list.replaceChildren();
          return false;
        }
        pane.hidden = false;
        setLeftTab(want);
        await refresh();
        return true;
      },
      refresh,
      setLeftTab,
    };
  }

  let view = null;
  function ensureView(document) {
    view ??= bind(document);
    return view;
  }

  host.__CONSORSOFFICE_DOC_WORD_COMMANDS__?.register("view-page-thumbnails", async (env) => {
    if (env.editor?.dataset?.eoDocFlavor !== "pages") return feedback(env.document, "페이지 썸네일은 이 창에서 쓸 수 없습니다");
    const v = ensureView(env.document);
    if (!v) return feedback(env.document, "페이지 썸네일을 쓸 수 없습니다");
    feedback(env.document, (await v.toggle("thumbs")) ? "페이지 썸네일 보기" : "페이지 썸네일을 닫았습니다");
  });

  host.__CONSORSOFFICE_DOC_WORD_COMMANDS__?.register("view-pages-toc", async (env) => {
    if (env.editor?.dataset?.eoDocFlavor !== "pages") return feedback(env.document, "목차 보기는 이 창에서 쓸 수 없습니다");
    const v = ensureView(env.document);
    if (!v) return feedback(env.document, "목차 보기를 쓸 수 없습니다");
    feedback(env.document, (await v.toggle("toc")) ? "목차 보기" : "목차를 닫았습니다");
  });

  host.__CONSORSOFFICE_PAGES_THUMBS__ = { MAX_THUMBS, reorderPageBlocks, sectionInfoByPage, refresh: () => view?.refresh?.() };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
