(function (host) {
  "use strict";

  // Pages TOC sidebar (`보기 ▸ 목차 보기`), Format sidebar `목차` tab, `삽입 ▸ 목차 ▸ 문서 / 섹션 / 다음 항목으로 이동`,
  // and Document sidebar `섹션 배경` color control (PD-453 · PD-459 · PD-477).
  // Reuse (구현 원칙 3단계): (1) no external library; (2) reuses `doc-toc.js` (`collectHeadings`, `applyToc`, `optionsOf`),
  // `doc-word-layout.js` (`updateMeta`), `save-payload-doc-meta.js` (`sectionIndexOfCaret`), `pages-thumbs.js`;
  // (3) adds sidebar and section-background UI bindings only.

  const SAFE_HEX_RE = /^#?([0-9a-fA-F]{6})$/;
  let bound = false;
  let editOpen = false;
  let sidebarLevels = new Set([1, 2, 3]);
  let formatTocOpts = { scope: "document", pages: true };

  const byId = (doc, id) => doc?.getElementById?.(id) || null;
  const feedback = (doc, text) => {
    const el = byId(doc, "status-command-feedback");
    if (el) el.textContent = text;
  };

  function selectedIncludeLevels() {
    const sorted = Array.from(sidebarLevels).sort((a, b) => a - b);
    return sorted.length > 0 ? sorted : [1, 2, 3];
  }

  function currentTocElement(doc) {
    const editor = byId(doc, "doc-editor");
    if (!editor) return null;
    const sel = doc.defaultView?.getSelection?.() ?? host.getSelection?.();
    const anchor = sel?.rangeCount > 0 ? sel.getRangeAt(0).startContainer : null;
    const el = anchor?.nodeType === 3 ? anchor.parentNode : anchor;
    const hit = el?.closest?.("nav.eo-doc-toc:not([data-eo-toc-source])");
    return hit && editor.contains(hit) ? hit : editor.querySelector("nav.eo-doc-toc:not([data-eo-toc-source])");
  }

  function headingPagesMap(editor) {
    const api = host.__CONSORSOFFICE_DOC_PAGES__;
    if (!api?.isActive?.()) return new Map();
    const list = api.headingPages?.() || [];
    const pageStart = host.__CONSORSOFFICE_SAVE_DOC_META__?.pageStartOf?.(editor) ?? 1;
    return new Map(list.map((h) => [h.el, h.page + pageStart - 1]));
  }

  function jumpToHeading(doc, headingEl) {
    if (!headingEl) return;
    headingEl.scrollIntoView?.({ block: "start" });
    const sel = doc.defaultView?.getSelection?.() ?? host.getSelection?.();
    const range = doc.createRange?.();
    if (sel && range) {
      range.setStart(headingEl, 0);
      range.setEnd(headingEl, 0);
      sel.removeAllRanges();
      sel.addRange(range);
    }
  }

  function refreshSidebar(doc) {
    const editor = byId(doc, "doc-editor");
    const list = byId(doc, "pages-toc-list");
    const tocApi = host.__CONSORSOFFICE_DOC_TOC__;
    if (!editor || !list || !tocApi) return;
    const levels = selectedIncludeLevels();
    const maxLevel = Math.max(...levels);
    const collected = tocApi.collectHeadings(editor, maxLevel, "document", null, levels);
    list.replaceChildren();
    if (collected.error) {
      const empty = doc.createElement("div");
      empty.className = "pages-thumbs-note";
      empty.textContent = collected.error;
      list.appendChild(empty);
      return;
    }
    const pages = headingPagesMap(editor);
    for (const item of collected.headings) {
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "pages-toc-item";
      btn.dataset.level = String(item.level);
      const label = doc.createElement("span");
      label.className = "pages-toc-text";
      label.textContent = item.text;
      const pg = doc.createElement("span");
      pg.className = "pages-toc-page";
      const pageNo = pages.get(item.el);
      pg.textContent = pageNo ? String(pageNo) : "";
      btn.appendChild(label);
      btn.appendChild(pg);
      btn.addEventListener("click", () => jumpToHeading(doc, item.el));
      list.appendChild(btn);
    }
  }

  function insertScopedToc(env, scope) {
    const doc = env.document;
    const editor = env.editor || byId(doc, "doc-editor");
    const tocApi = host.__CONSORSOFFICE_DOC_TOC__;
    if (!editor || !tocApi) return false;
    if (editor.dataset?.eoDocFlavor !== "pages") {
      feedback(doc, "이 목차 명령은 Pages 창에서만 사용할 수 있습니다");
      return false;
    }
    const levels = selectedIncludeLevels();
    const maxLevel = Math.max(...levels);
    const range = env.runs?.currentRange?.() || null;
    const run = () => tocApi.applyToc(editor, maxLevel, range, {
      pages: formatTocOpts.pages !== false,
      dots: true,
      scope,
      includeLevels: levels,
      replaceExisting: scope === "document",
    });
    let result;
    if (typeof env.runs?.withUndo === "function") {
      env.runs.withUndo(() => {
        result = run();
        return result;
      });
    } else {
      result = run();
    }
    const label = scope === "section" ? "섹션 목차" : scope === "next" ? "다음 항목 목차" : "목차";
    feedback(doc, result?.error ? result.error : label + " " + (result?.count ?? 0) + "항목");
    syncFormatTocPane(doc);
    refreshSidebar(doc);
    return Boolean(result?.changed);
  }

  function syncFormatTocPane(doc) {
    const tocApi = host.__CONSORSOFFICE_DOC_TOC__;
    const nav = currentTocElement(doc);
    const navOpts = nav && tocApi?.optionsOf ? tocApi.optionsOf(nav) : null;
    if (navOpts) {
      formatTocOpts = { scope: navOpts.scope || "document", pages: navOpts.pages !== false };
    }
    const opts = navOpts
      || { pages: formatTocOpts.pages !== false, dots: true, scope: formatTocOpts.scope || "document", includeLevels: selectedIncludeLevels() };
    const scopeSel = byId(doc, "pages-toc-scope");
    if (scopeSel && doc.activeElement !== scopeSel) {
      scopeSel.value = opts.scope || "document";
      host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(scopeSel);
    }
    const pageChk = byId(doc, "pages-toc-show-pages");
    if (pageChk && doc.activeElement !== pageChk) pageChk.checked = opts.pages !== false;
    const included = new Set(opts.includeLevels || selectedIncludeLevels());
    for (const lvl of [1, 2, 3]) {
      const cb = byId(doc, "pages-toc-fmt-h" + lvl);
      if (cb && doc.activeElement !== cb) cb.checked = included.has(lvl);
      const sb = byId(doc, "pages-toc-sb-h" + lvl);
      if (sb && doc.activeElement !== sb) sb.checked = sidebarLevels.has(lvl);
    }
  }

  function applyFormatTocChange(doc) {
    const editor = byId(doc, "doc-editor");
    const tocApi = host.__CONSORSOFFICE_DOC_TOC__;
    if (!editor || !tocApi) return;
    const nav = currentTocElement(doc);
    const scope = byId(doc, "pages-toc-scope")?.value || "document";
    const pages = byId(doc, "pages-toc-show-pages")?.checked !== false;
    const levels = [1, 2, 3].filter((lvl) => byId(doc, "pages-toc-fmt-h" + lvl)?.checked);
    const useLevels = levels.length > 0 ? levels : [1, 2, 3];
    formatTocOpts = { scope, pages };
    sidebarLevels = new Set(useLevels);
    for (const lvl of [1, 2, 3]) {
      const sb = byId(doc, "pages-toc-sb-h" + lvl);
      if (sb && doc.activeElement !== sb) sb.checked = sidebarLevels.has(lvl);
    }
    if (!nav) {
      refreshSidebar(doc);
      return;
    }
    const runs = host.__CONSORSOFFICE_DOC_RUNS_CONTROLLER__ || null;
    const currentDots = tocApi.optionsOf(nav).dots !== false;
    const apply = () => tocApi.applyToc(editor, Math.max(...useLevels), runs?.currentRange?.() || null, {
      pages,
      dots: currentDots,
      scope,
      includeLevels: useLevels,
      targetToc: nav,
      replaceExisting: true,
    });
    let result;
    if (typeof runs?.withUndo === "function") {
      runs.withUndo(() => {
        result = apply();
        return result;
      });
    } else {
      result = apply();
    }
    feedback(doc, result?.error ? result.error : "목차 " + (result?.count ?? 0) + "항목");
    refreshSidebar(doc);
  }

  function syncSectionBgControl(doc) {
    const editor = byId(doc, "doc-editor");
    const input = byId(doc, "pages-doc-section-bg");
    const metaApi = host.__CONSORSOFFICE_SAVE_DOC_META__;
    if (!editor || !input || !metaApi) return;
    const secIdx = metaApi.sectionIndexOfCaret(editor);
    const settings = (metaApi.peekWordMeta || metaApi.readWordMeta)(editor.dataset?.eoWordMeta);
    const entry = settings.sectionSetups?.[secIdx];
    const hex = entry && Object.hasOwn(entry, "backgroundColor")
      ? (entry.backgroundColor || "")
      : (settings.pageColor || "");
    if (doc.activeElement !== input) input.value = hex ? "#" + hex.toLowerCase() : "#ffffff";
    const badge = byId(doc, "pages-doc-section-label");
    if (badge) badge.textContent = "섹션 " + (secIdx + 1);
  }

  function setSectionBgColor(doc, rawHex) {
    const editor = byId(doc, "doc-editor");
    const metaApi = host.__CONSORSOFFICE_SAVE_DOC_META__;
    const layoutMod = host.__CONSORSOFFICE_DOC_WORD_LAYOUT__;
    const runs = host.__CONSORSOFFICE_DOC_RUNS_CONTROLLER__ || null;
    if (!editor || !metaApi || !layoutMod?.updateMeta) return false;
    const m = rawHex ? SAFE_HEX_RE.exec(String(rawHex)) : null;
    if (rawHex && !m) return false;
    const hex = m ? m[1].toUpperCase() : "";
    const secIdx = metaApi.sectionIndexOfCaret(editor);
    const env = { document: doc, editor, runs: runs || { withUndo: (fn) => fn() } };
    layoutMod.updateMeta(env, (settings) => {
      const count = Math.max(metaApi.sectionCountOf?.(editor) ?? 1, secIdx + 1);
      const setups = Array.isArray(settings.sectionSetups) ? settings.sectionSetups.map((s) => ({ ...s })) : [];
      while (setups.length < count) setups.push({});
      const prevBg = settings.pageColor || null;
      for (let k = 0; k < setups.length; k += 1) {
        if (k !== secIdx && !Object.hasOwn(setups[k], "backgroundColor")) {
          setups[k].backgroundColor = prevBg;
        }
      }
      setups[secIdx] = { ...(setups[secIdx] || {}), backgroundColor: hex || null };
      const allCleared = setups.every((s) => Object.hasOwn(s, "backgroundColor") && s.backgroundColor === null);
      if (allCleared) {
        delete settings.pageColor;
        const stripped = setups.map((s) => {
          const next = { ...s };
          delete next.backgroundColor;
          return next;
        });
        if (stripped.some((s) => Object.keys(s).length > 0)) settings.sectionSetups = stripped;
        else delete settings.sectionSetups;
      } else {
        settings.sectionSetups = setups;
      }
    });
    host.__CONSORSOFFICE_DOC_PAGES__?.layoutNow?.();
    host.__CONSORSOFFICE_PAGES_THUMBS__?.refresh?.();
    syncSectionBgControl(doc);
    feedback(doc, hex ? "섹션 " + (secIdx + 1) + " 배경색 적용 완료" : "섹션 " + (secIdx + 1) + " 배경색을 지웠습니다");
    return true;
  }

  const PAGINATION_CONTROLS = [
    ["pages-insp-page-before", "eoBreak", "page", (b, on) => { b.style.breakBefore = on ? "page" : ""; }],
    ["pages-insp-keep-next", "eoKeepNext", "1", (b, on) => { b.style.breakAfter = on ? "avoid" : ""; }],
    ["pages-insp-keep-lines", "eoKeepLines", "1", (b, on) => { b.style.breakInside = on ? "avoid" : ""; }],
    ["pages-insp-widow", "eoWidow", "1", (b, on) => { b.style.orphans = on ? "2" : ""; b.style.widows = on ? "2" : ""; }],
  ];

  function currentPagesBlocks(doc) {
    const editor = byId(doc, "doc-editor");
    const runs = host.__CONSORSOFFICE_DOC_RUNS_CONTROLLER__ || host.__CONSORSOFFICE_DOC_RUNS_UI__;
    const R = host.__CONSORSOFFICE_DOC_RUNS__;
    if (!editor) return [];
    const range = runs?.currentRange?.();
    const list = range && R?.blocksInRange ? R.blocksInRange(editor, range) : [];
    if (list.length > 0) return list;
    const first = Array.from(editor.children || []).find((el) => /^(P|H[1-6]|LI)$/.test(String(el.tagName || "").toUpperCase()));
    return first ? [first] : [];
  }

  function syncPagesStyleAndMore(doc) {
    const editor = byId(doc, "doc-editor");
    if (!editor) return;
    const sel = byId(doc, "pages-insp-style");
    const custom = host.__CONSORSOFFICE_DOC_STYLES__?.stylesOf?.(editor) || [];
    const blk = currentPagesBlocks(doc)[0];
    if (sel) {
      const allOpts = Array.from(sel.options || sel.children || []).filter((o) => String(o.tagName || "").toUpperCase() === "OPTION");
      const baseValues = new Set();
      const existingCustom = [];
      for (const opt of allOpts) {
        if (opt.dataset?.eoCustomStyle === "1") existingCustom.push(opt);
        else baseValues.add(opt.value);
      }
      const wantCustom = [];
      const seenCustom = new Set();
      for (const st of custom) {
        if (!baseValues.has(st.name) && !seenCustom.has(st.name)) {
          seenCustom.add(st.name);
          wantCustom.push(st.name);
        }
      }
      const sameCustom =
        existingCustom.length === wantCustom.length
        && existingCustom.every((opt, i) => opt.value === wantCustom[i] && opt.textContent === wantCustom[i]);
      if (!sameCustom) {
        for (const opt of existingCustom) opt.remove();
        for (const name of wantCustom) {
          const opt = doc.createElement("option");
          opt.value = name;
          opt.textContent = name;
          opt.dataset.eoCustomStyle = "1";
          sel.appendChild(opt);
        }
      }
      const wantValue = blk?.dataset?.eoStyle && custom.some((s) => s.name === blk.dataset.eoStyle)
        ? blk.dataset.eoStyle
        : byId(doc, "doc-style-select")?.value;
      if (doc.activeElement !== sel && wantValue !== undefined && sel.value !== wantValue) {
        sel.value = wantValue;
      }
      host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(sel, { rebuild: !sameCustom });
    }
    for (const [id, dataKey, val] of PAGINATION_CONTROLS) {
      const chk = byId(doc, id);
      if (chk && doc.activeElement !== chk) chk.checked = Boolean(blk && blk.dataset?.[dataKey] === val);
    }
  }

  function applyCustomStyleFromSidebar(doc, name) {
    const editor = byId(doc, "doc-editor");
    const runs = host.__CONSORSOFFICE_DOC_RUNS_CONTROLLER__ || host.__CONSORSOFFICE_DOC_RUNS_UI__;
    const stApi = host.__CONSORSOFFICE_DOC_STYLES__;
    if (!editor || !runs || !stApi?.apply || !name) return false;
    if (host.__CONSORSOFFICE_DOC_REVIEW_PANE__?.guardEditing?.(doc, editor)) return false;
    const targets = currentPagesBlocks(doc).filter((b) => /^(P|LI)$/.test(String(b.tagName || "").toUpperCase()));
    return Boolean(stApi.apply({ document: doc, editor, runs }, name, targets));
  }

  function setPaginationFlag(doc, dataKey, val, styleFn, on) {
    const editor = byId(doc, "doc-editor");
    const runs = host.__CONSORSOFFICE_DOC_RUNS_CONTROLLER__ || host.__CONSORSOFFICE_DOC_RUNS_UI__;
    if (!editor) return false;
    if (host.__CONSORSOFFICE_DOC_REVIEW_PANE__?.guardEditing?.(doc, editor)) return false;
    const targets = currentPagesBlocks(doc).filter((b) => /^(P|H[1-6]|LI)$/.test(String(b.tagName || "").toUpperCase()));
    if (targets.length === 0) return false;
    const mutate = () => {
      for (const b of targets) {
        if (on) b.dataset[dataKey] = val;
        else delete b.dataset[dataKey];
        styleFn(b, on);
      }
      return { changed: true };
    };
    if (typeof runs?.withUndo === "function") runs.withUndo(mutate);
    else mutate();
    host.__CONSORSOFFICE_DOC_PAGES__?.schedule?.();
    return true;
  }

  function bind(doc) {
    if (bound || !doc) return;
    bound = true;
    byId(doc, "btn-pages-toc-edit")?.addEventListener("click", () => {
      editOpen = !editOpen;
      const box = byId(doc, "pages-toc-edit-levels");
      if (box) box.hidden = !editOpen;
      const btn = byId(doc, "btn-pages-toc-edit");
      if (btn) btn.setAttribute("aria-pressed", editOpen ? "true" : "false");
      host.__CONSORSOFFICE_PAGES_UI__?.syncInspectorValues?.();
    });
    for (const lvl of [1, 2, 3]) {
      byId(doc, "pages-toc-sb-h" + lvl)?.addEventListener("change", (ev) => {
        if (ev.target.checked) sidebarLevels.add(lvl);
        else sidebarLevels.delete(lvl);
        refreshSidebar(doc);
      });
      byId(doc, "pages-toc-fmt-h" + lvl)?.addEventListener("change", () => applyFormatTocChange(doc));
    }
    byId(doc, "btn-pages-toc-insert")?.addEventListener("click", () => {
      const editor = byId(doc, "doc-editor");
      const runs = host.__CONSORSOFFICE_DOC_RUNS_CONTROLLER__ || null;
      insertScopedToc({ document: doc, editor, runs }, formatTocOpts.scope || "document");
    });
    byId(doc, "pages-toc-scope")?.addEventListener("change", () => applyFormatTocChange(doc));
    byId(doc, "pages-toc-show-pages")?.addEventListener("change", () => applyFormatTocChange(doc));
    byId(doc, "pages-doc-section-bg")?.addEventListener("change", (ev) => setSectionBgColor(doc, ev.target.value));
    byId(doc, "btn-pages-doc-section-bg-clear")?.addEventListener("click", () => setSectionBgColor(doc, ""));
    byId(doc, "btn-pages-insp-styles-manage")?.addEventListener("click", () => {
      const editor = byId(doc, "doc-editor");
      const runs = host.__CONSORSOFFICE_DOC_RUNS_CONTROLLER__ || host.__CONSORSOFFICE_DOC_RUNS_UI__;
      if (editor && runs) host.__CONSORSOFFICE_DOC_WORD_COMMANDS__?.run?.("format-styles", { module: "DOC", document: doc, editor, runs });
    });
    byId(doc, "btn-pages-insp-para-border")?.addEventListener("click", () => {
      const editor = byId(doc, "doc-editor");
      const runs = host.__CONSORSOFFICE_DOC_RUNS_CONTROLLER__ || host.__CONSORSOFFICE_DOC_RUNS_UI__;
      if (editor && runs) host.__CONSORSOFFICE_DOC_WORD_COMMANDS__?.run?.("format-borders", { module: "DOC", document: doc, editor, runs });
    });
    for (const [id, dataKey, val, styleFn] of PAGINATION_CONTROLS) {
      byId(doc, id)?.addEventListener("change", (ev) => {
        setPaginationFlag(doc, dataKey, val, styleFn, Boolean(ev.target.checked));
        syncPagesStyleAndMore(doc);
      });
    }
  }

  host.__CONSORSOFFICE_DOC_WORD_COMMANDS__?.register?.("pages-toc-doc", (env) => {
    bind(env.document);
    insertScopedToc(env, "document");
  });
  host.__CONSORSOFFICE_DOC_WORD_COMMANDS__?.register?.("pages-toc-section", (env) => {
    bind(env.document);
    insertScopedToc(env, "section");
  });
  host.__CONSORSOFFICE_DOC_WORD_COMMANDS__?.register?.("pages-toc-next", (env) => {
    bind(env.document);
    insertScopedToc(env, "next");
  });

  if (host.document) {
    if (host.document.readyState === "loading") {
      host.document.addEventListener?.("DOMContentLoaded", () => bind(host.document));
    } else {
      bind(host.document);
    }
  }

  host.__CONSORSOFFICE_PAGES_TOC_SIDEBAR__ = {
    bind,
    isTocEditing: () => editOpen,
    refreshSidebar,
    syncFormatTocPane,
    syncSectionBgControl,
    setSectionBgColor,
    insertScopedToc,
    syncPagesStyleAndMore,
    applyCustomStyleFromSidebar,
    setPaginationFlag,
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
