(function (host) {
  "use strict";

  // DOC 리본과 대화상자의 참조 1:1 동작: 위치 프리셋, 레이아웃 설정, 변경 내용 표시 콤보,
  // 맞춤법·문법 검사, 번역, 그리고 선택·문서 상태에 따른 비활성 조건을 한곳에서 맞춘다.
  const document = host.document;
  if (!document) return;

  const byId = (id) => document.getElementById(id);
  const ribbonBody = () => byId("eo-ribbon-tab-body");
  const feedback = (text) => { const el = byId("status-command-feedback"); if (el) el.textContent = text; };
  const envOf = () => ({ document, editor: byId("doc-editor"), runs: host.__CONSORSOFFICE_DOC_RUNS_CONTROLLER__, module: "DOC" });
  const withUndo = (fn) => {
    const runs = host.__CONSORSOFFICE_DOC_RUNS_CONTROLLER__;
    return typeof runs?.withUndo === "function" ? runs.withUndo(fn) : fn();
  };
  const notifyMutated = () => {
    const editor = byId("doc-editor");
    if (editor && typeof host.Event === "function") editor.dispatchEvent(new host.Event("eo-doc-mutated", { bubbles: true }));
  };
  let resyncPending = false;
  let needsStateCache = null;
  let needsStateResetScheduled = false;

  function invalidateNeedsState() {
    needsStateCache = null;
  }

  function scheduleFrame(fn) {
    if (typeof host.requestAnimationFrame === "function") return host.requestAnimationFrame(fn);
    if (typeof host.queueMicrotask === "function") return host.queueMicrotask(fn);
    return host.setTimeout(fn, 0);
  }

  function scheduleResync() {
    invalidateNeedsState();
    if (resyncPending) return;
    resyncPending = true;
    scheduleFrame(() => {
      resyncPending = false;
      host.__CONSORSOFFICE_RIBBON_TABS__?.scheduleSync?.();
    });
  }

  function scheduleNeedsStateReset() {
    if (needsStateResetScheduled) return;
    needsStateResetScheduled = true;
    scheduleFrame(() => {
      needsStateResetScheduled = false;
      needsStateCache = null;
    });
  }

  // ---- 위치 프리셋(텍스트 줄 안 + 페이지 3×3)
  const POSITIONS = Object.freeze([
    ["inline", "텍스트 줄 안"], ["page-left-top", "페이지 왼쪽 위"], ["page-center-top", "페이지 가운데 위"], ["page-right-top", "페이지 오른쪽 위"],
    ["page-left-middle", "페이지 왼쪽 가운데"], ["page-center-middle", "페이지 가운데"], ["page-right-middle", "페이지 오른쪽 가운데"],
    ["page-left-bottom", "페이지 왼쪽 아래"], ["page-center-bottom", "페이지 가운데 아래"], ["page-right-bottom", "페이지 오른쪽 아래"],
  ]);
  const POSITION_LABEL = new Map(POSITIONS);

  function activeObjects() {
    const editor = byId("doc-editor");
    if (!editor) return [];
    try {
      const list = host.__CONSORSOFFICE_DOC_OBJECT_LAYER__?.activeObjects?.(envOf());
      if (Array.isArray(list) && list.length > 0) return list.filter((el) => editor.contains(el));
    } catch {
      // object layer may not be bound yet in a minimal harness
    }
    const out = [];
    const img = host.__CONSORSOFFICE_DOC_IMAGE_API__?.selected?.();
    if (img && editor.contains(img)) out.push(img);
    const marked = editor.querySelector?.(".eo-doc-obj-selected");
    if (marked && !out.includes(marked)) out.push(marked);
    return out;
  }

  function positionPoint(editor, el, id) {
    const [vertical, horizontal] = id.replace(/^page-/, "").split("-");
    const pageW = Math.max(120, Number(editor.clientWidth) || 794);
    const pageH = Math.max(160, Number(editor.clientHeight) || 1050);
    const w = Math.max(24, Number(el.offsetWidth) || Number.parseFloat(el.style?.width) || 120);
    const h = Math.max(16, Number(el.offsetHeight) || Number.parseFloat(el.style?.height) || 80);
    const x = horizontal === "left" ? 0 : horizontal === "center" ? Math.max(0, Math.round((pageW - w) / 2)) : Math.max(0, Math.round(pageW - w));
    const y = vertical === "top" ? 0 : vertical === "middle" ? Math.max(0, Math.round((pageH - h) / 2)) : Math.max(0, Math.round(pageH - h));
    return { x, y };
  }

  function applyPositionPreset(id) {
    const editor = byId("doc-editor");
    const targets = activeObjects();
    if (!editor || targets.length === 0) {
      feedback("위치를 지정할 개체를 선택합니다");
      return false;
    }
    const label = POSITION_LABEL.get(id);
    if (!label) return false;
    const isInline = id === "inline";
    withUndo(() => {
      for (const el of targets) {
        if (el.tagName === "IMG") {
          const model = host.__CONSORSOFFICE_DOC_WORD_MODEL__;
          const layout = model?.imageLayoutOf?.(el);
          if (!layout) continue;
          if (isInline) {
            layout.wrap = "inline";
            delete layout.posXEmu;
            delete layout.posYEmu;
            delete el.dataset.eoPosPreset;
          } else {
            const point = positionPoint(editor, el, id);
            layout.wrap = "front";
            layout.posXEmu = Math.round(point.x * 9525);
            layout.posYEmu = Math.round(point.y * 9525);
            el.dataset.eoPosPreset = id;
          }
          host.__CONSORSOFFICE_DOC_WORD_IMAGE__?.applyLayout?.(el, layout);
          host.__CONSORSOFFICE_DOC_IMAGE_API__?.syncResizer?.();
          continue;
        }
        if (isInline) {
          el.style.marginLeft = "";
          el.style.marginTop = "";
          delete el.dataset.eoPosPreset;
          if (el.classList?.contains?.("eo-textbox")) el.dataset.eoTbWrap = "square";
          continue;
        }
        const point = positionPoint(editor, el, id);
        el.dataset.eoPosPreset = id;
        el.style.marginLeft = Math.round(point.x) + "px";
        el.style.marginTop = Math.round(point.y) + "px";
        if (el.classList?.contains?.("eo-textbox")) el.dataset.eoTbWrap = "front";
      }
      return { changed: true };
    });
    feedback("위치: " + label);
    return true;
  }

  function ensurePositionMenu() {
    let menu = byId("doc-position-menu");
    if (menu) return menu;
    menu = document.createElement("div");
    menu.id = "doc-position-menu";
    menu.className = "menu-dropdown doc-position-menu";
    menu.hidden = true;
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", "위치");
    for (const [id, label] of POSITIONS) {
      const item = document.createElement("button");
      item.type = "button";
      item.className = "md-item";
      item.setAttribute("role", "menuitemradio");
      item.setAttribute("aria-checked", "false");
      item.dataset.pos = id;
      item.tabIndex = -1;
      const text = document.createElement("span");
      text.className = "md-label";
      text.textContent = label;
      item.appendChild(text);
      item.addEventListener("click", (ev) => {
        ev.stopPropagation?.();
        closePositionMenu(false);
        applyPositionPreset(id);
      });
      menu.appendChild(item);
    }
    document.body.appendChild(menu);
    menu.addEventListener("keydown", (ev) => {
      const items = [...menu.querySelectorAll(".md-item")];
      const index = items.indexOf(document.activeElement);
      const step = ev.key === "ArrowDown" ? 1 : ev.key === "ArrowUp" ? -1 : 0;
      if (ev.key === "Escape") {
        ev.preventDefault?.();
        closePositionMenu(true);
      } else if (step) {
        ev.preventDefault?.();
        items[(index + step + items.length) % items.length]?.focus?.();
      } else if (ev.key === "Home" || ev.key === "End") {
        ev.preventDefault?.();
        (ev.key === "Home" ? items[0] : items.at(-1))?.focus?.();
      } else if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault?.();
        document.activeElement?.click?.();
      }
    });
    const outside = (ev) => {
      if (menu.contains(ev.target) || ev.target?.closest?.('[data-eo-command="doc.position"]')) return;
      closePositionMenu(false);
    };
    menu._eoOutside = outside;
    return menu;
  }

  function closePositionMenu(refocus) {
    const menu = byId("doc-position-menu");
    if (!menu || menu.hidden) return;
    menu.hidden = true;
    document.removeEventListener("mousedown", menu._eoOutside, true);
    const trigger = ribbonBody()?.querySelector('.eo-ribbon-btn[data-eo-command="doc.position"]');
    trigger?.setAttribute("aria-expanded", "false");
    if (refocus) trigger?.focus?.();
  }

  function openPositionMenu(button) {
    if (activeObjects().length === 0) {
      feedback("위치를 지정할 개체를 선택합니다");
      return false;
    }
    const menu = ensurePositionMenu();
    const trigger = button || ribbonBody()?.querySelector('.eo-ribbon-btn[data-eo-command="doc.position"]');
    if (!menu.hidden) {
      closePositionMenu(false);
      return true;
    }
    const current = activeObjects().map((el) => el.dataset?.eoPosPreset).find(Boolean) || "";
    for (const item of menu.querySelectorAll(".md-item")) {
      item.setAttribute("aria-checked", String(item.dataset.pos === current));
    }
    menu.hidden = false;
    trigger?.setAttribute("aria-expanded", "true");
    const screenRect = (node) => host.__CONSORSOFFICE_ZOOM__?.screenRect?.(node) ?? node.getBoundingClientRect?.();
    const rect = screenRect(trigger);
    menu.style.position = "fixed";
    menu.style.left = Math.max(0, Math.round(rect?.left || 0)) + "px";
    menu.style.top = Math.round((rect?.bottom || 0) + 2) + "px";
    document.addEventListener("mousedown", menu._eoOutside, true);
    (menu.querySelector('.md-item[aria-checked="true"]') || menu.querySelector(".md-item"))?.focus?.();
    return true;
  }

  // ---- 레이아웃 설정 대화상자(여백·용지 방향·크기·단·줄 번호·텍스트 방향)
  const PAPER_TWIPS = Object.freeze({
    A4: [11906, 16838], A3: [16838, 23811], B4: [14570, 20608],
    B5: [10303, 14570], Letter: [12240, 15840], Legal: [12240, 20160],
  });
  const DEFAULT_SIDE = Object.freeze({ top: 1701, bottom: 1440, left: 1440, right: 1440, header: 851, footer: 992 });

  function readSetup(editor) {
    const core = host.__CONSORSOFFICE_DOC_PAGE_SETUP_CORE__;
    const own = core?.parse?.(editor.dataset?.eoPage);
    if (own) return own;
    return { width: PAPER_TWIPS.A4[0], height: PAPER_TWIPS.A4[1], ...DEFAULT_SIDE, gutter: 0, binding: 0 };
  }

  function currentBlock(editor, range) {
    let node = range?.startContainer ?? null;
    let block = node?.nodeType === 1 ? node : node?.parentElement;
    while (block && block !== editor && !/^(P|H[1-6]|LI|TD|TH|BLOCKQUOTE|DIV)$/.test(block.tagName)) block = block.parentElement;
    if (!block || block === editor) block = editor.querySelector("p, h1, h2, h3, h4, h5, h6, li, td, th") || null;
    return block;
  }

  function layoutDialogElements() {
    const dialog = byId("doc-layout-settings-dialog");
    if (!dialog) return null;
    return {
      dialog,
      orient: byId("doc-ls-orientation"),
      paper: byId("doc-ls-paper"),
      width: byId("doc-ls-width"),
      height: byId("doc-ls-height"),
      top: byId("doc-ls-top"),
      bottom: byId("doc-ls-bottom"),
      left: byId("doc-ls-left"),
      right: byId("doc-ls-right"),
      columns: byId("doc-ls-columns"),
      lineNumbers: byId("doc-ls-line-numbers"),
      textDirection: byId("doc-ls-text-direction"),
      status: byId("doc-layout-settings-status"),
    };
  }

  function populateLayoutDialog(els, editor) {
    const core = host.__CONSORSOFFICE_DOC_PAGE_SETUP_CORE__;
    const setup = readSetup(editor);
    const mm = (v) => (core?.twipsToMm ? core.twipsToMm(v) : Math.round((v / (1440 / 25.4)) * 10) / 10);
    const landscape = setup.width > setup.height;
    const preset = PAPER_TWIPS.A4 && (core?.matchPreset?.(setup.width, setup.height)?.[0] || "custom");
    els.orient.value = landscape ? "landscape" : "portrait";
    els.paper.value = PAPER_TWIPS[preset] ? preset : "custom";
    els.width.value = mm(setup.width).toFixed(1);
    els.height.value = mm(setup.height).toFixed(1);
    els.top.value = mm(setup.top).toFixed(1);
    els.bottom.value = mm(setup.bottom).toFixed(1);
    els.left.value = mm(setup.left).toFixed(1);
    els.right.value = mm(setup.right).toFixed(1);
    const count = Math.max(1, Number.parseInt(editor.style.columnCount || "1", 10) || 1);
    els.columns.value = String(Math.min(3, count));
    const meta = host.__CONSORSOFFICE_SAVE_DOC_META__?.readWordMeta?.(editor.dataset?.eoWordMeta);
    els.lineNumbers.value = meta?.lineNumbers?.restart || "";
    const block = currentBlock(editor, host.__CONSORSOFFICE_DOC_RUNS_CONTROLLER__?.currentRange?.());
    els.textDirection.value = block?.getAttribute?.("dir") === "rtl" ? "rtl" : "ltr";
    els.status.textContent = "";
    for (const select of [els.orient, els.paper, els.columns, els.lineNumbers, els.textDirection]) {
      host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(select);
    }
  }

  function openLayoutSettings() {
    const els = layoutDialogElements();
    const editor = byId("doc-editor");
    if (!els || !editor) return false;
    host.__CONSORSOFFICE_CUSTOM_SELECT__?.enhanceCustomSelects?.(document, els.dialog);
    populateLayoutDialog(els, editor);
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__?.(document);
    if (kit?.openDialog) kit.openDialog("doc-layout-settings-dialog");
    else if (typeof els.dialog.showModal === "function") els.dialog.showModal();
    else els.dialog.open = true;
    return true;
  }

  function applyLayoutSettings() {
    const els = layoutDialogElements();
    const editor = byId("doc-editor");
    if (!els || !editor) return false;
    const core = host.__CONSORSOFFICE_DOC_PAGE_SETUP_CORE__;
    if (!core) return false;
    let width = core.mmToTwips(Number(els.width.value) || 0);
    let height = core.mmToTwips(Number(els.height.value) || 0);
    if ((els.orient.value === "landscape") !== (width > height)) {
      [width, height] = [height, width];
      els.width.value = core.twipsToMm(width).toFixed(1);
      els.height.value = core.twipsToMm(height).toFixed(1);
    }
    const base = readSetup(editor);
    const setup = {
      ...base,
      width,
      height,
      top: core.mmToTwips(Number(els.top.value) || 0),
      bottom: core.mmToTwips(Number(els.bottom.value) || 0),
      left: core.mmToTwips(Number(els.left.value) || 0),
      right: core.mmToTwips(Number(els.right.value) || 0),
      gutter: Number(base.gutter) || 0,
      binding: Number(base.binding) || 0,
    };
    const refusal = core.violation?.(setup, "DOC", false);
    if (refusal) {
      els.status.textContent = refusal;
      return false;
    }
    if (setup.header > setup.top) setup.header = setup.top;
    if (setup.footer > setup.bottom) setup.footer = setup.bottom;
    withUndo(() => {
      core.applyToEditor(editor, setup);
      return { changed: true };
    });
    host.__CONSORSOFFICE_DOC_PAGES__?.schedule?.();
    const env = envOf();
    const wantedColumns = Math.max(1, Number.parseInt(els.columns.value, 10) || 1);
    const haveColumns = Math.max(1, Number.parseInt(editor.style.columnCount || "1", 10) || 1);
    if (wantedColumns !== haveColumns) {
      const columnsApi = host.__CONSORSOFFICE_DOC_WORD_COLUMNS__;
      const prev = columnsApi?.columnsOf?.(editor) || {};
      columnsApi?.setColumns?.(env, { count: wantedColumns, gap: prev.gap ?? 720, sep: wantedColumns > 1 ? Boolean(prev.sep) : false, narrow: "none" });
    }
    const wantedNumbers = els.lineNumbers.value || "";
    const metaNow = host.__CONSORSOFFICE_SAVE_DOC_META__?.readWordMeta?.(editor.dataset?.eoWordMeta);
    const haveNumbers = metaNow?.lineNumbers?.restart || "";
    if (wantedNumbers !== haveNumbers) {
      const cmd = wantedNumbers === "" ? "layout-linenumbers-none"
        : wantedNumbers === "continuous" ? "layout-linenumbers-continuous"
          : wantedNumbers === "newSection" ? "layout-linenumbers-section" : "layout-linenumbers-page";
      host.__CONSORSOFFICE_DOC_WORD_COMMANDS__?.run?.(cmd, env);
    }
    const wantedDir = els.textDirection.value === "rtl" ? "rtl" : "";
    const block = currentBlock(editor, host.__CONSORSOFFICE_DOC_RUNS_CONTROLLER__?.currentRange?.());
    if (block && (block.getAttribute("dir") === "rtl" ? "rtl" : "") !== wantedDir) {
      withUndo(() => {
        if (wantedDir) block.setAttribute("dir", "rtl");
        else block.removeAttribute("dir");
        return { changed: true };
      });
    }
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__?.(document);
    if (kit?.closeDialog) kit.closeDialog("doc-layout-settings-dialog");
    else els.dialog.close?.();
    notifyMutated();
    feedback("레이아웃 설정 적용");
    return true;
  }

  let layoutDialogBound = false;
  function bindLayoutDialogInner() {
    if (layoutDialogBound) return;
    const els = layoutDialogElements();
    if (!els) return;
    layoutDialogBound = true;
    const dlg = byId("doc-layout-settings-dialog");
    dlg?.querySelectorAll?.("[data-dialog-close]")?.forEach((btn) => {
      if (btn.dataset.eoCloseBound === "1") return;
      btn.dataset.eoCloseBound = "1";
      btn.addEventListener("click", () => {
        if (typeof dlg.close === "function") dlg.close();
        else dlg.removeAttribute("open");
      });
    });
    const core = host.__CONSORSOFFICE_DOC_PAGE_SETUP_CORE__;
    const onChange = (select) => host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(select);
    els.orient?.addEventListener("change", () => {
      const w = Number.parseFloat(els.width.value) || 0;
      const h = Number.parseFloat(els.height.value) || 0;
      const wantLandscape = els.orient.value === "landscape";
      if ((w > h) !== wantLandscape) {
        els.width.value = h.toFixed(1);
        els.height.value = w.toFixed(1);
      }
      onChange(els.orient);
    });
    els.paper?.addEventListener("change", () => {
      const dims = PAPER_TWIPS[els.paper.value];
      if (dims) {
        const [pw, ph] = dims;
        const landscape = els.orient?.value === "landscape";
        els.width.value = (core?.twipsToMm ? core.twipsToMm(landscape ? ph : pw) : (landscape ? ph : pw) / (1440 / 25.4)).toFixed(1);
        els.height.value = (core?.twipsToMm ? core.twipsToMm(landscape ? pw : ph) : (landscape ? pw : ph) / (1440 / 25.4)).toFixed(1);
      }
      onChange(els.paper);
    });
    byId("btn-doc-layout-settings-ok")?.addEventListener("click", applyLayoutSettings);
  }

  let layoutDialogScheduled = false;
  function bindLayoutDialog() {
    if (layoutDialogScheduled) return;
    layoutDialogScheduled = true;
    const lazy = host.__CONSORSOFFICE_DIALOG_LAZY__;
    if (lazy?.onHydrate) {
      lazy.onHydrate("doc-layout-settings-dialog", bindLayoutDialogInner, document);
      lazy.onHydrate("doc-clipart-dialog", (dlg) => {
        dlg?.querySelectorAll?.("[data-dialog-close]")?.forEach((btn) => {
          if (btn.dataset.eoCloseBound === "1") return;
          btn.dataset.eoCloseBound = "1";
          btn.addEventListener("click", () => {
            if (typeof dlg.close === "function") dlg.close();
            else dlg.removeAttribute("open");
          });
        });
      }, document);
    } else {
      bindLayoutDialogInner();
    }
  }

  // ---- 검토 탭: 변경 내용 표시 콤보
  const MARKUP_OPTIONS = Object.freeze([
    ["all", "모든 변경 내용"], ["simple", "단순 변경 내용"],
    ["none", "변경 내용 없음"], ["original", "원본"],
  ]);
  const BALLOON_OPTIONS = Object.freeze([
    ["all", "풍선에 변경 내용 표시"], ["comments", "풍선에 메모만 표시"],
    ["inline", "인라인에 모든 변경 내용 표시"],
  ]);

  function applyMarkupMode(mode) {
    const select = byId("doc-ribbon-markup-mode");
    const env = envOf();
    host.__CONSORSOFFICE_DOC_WORD_COMMANDS__?.run?.("doc-markup-" + mode, env);
    if (env.editor) env.editor.dataset.eoMarkupMode = mode;
    if (select) {
      if (select.value !== mode) select.value = mode;
      host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(select);
    }
    const trigger = ribbonBody()?.querySelector('.eo-ribbon-btn[data-eo-command="doc.markup-display"]');
    if (trigger) trigger.setAttribute("aria-expanded", "false");
  }

  function closeMarkupMenu(refocus) {
    const menu = byId("doc-markup-menu");
    if (!menu || menu.hidden) return;
    menu.hidden = true;
    document.removeEventListener("mousedown", menu._eoOutside, true);
    const trigger = ribbonBody()?.querySelector('.eo-ribbon-btn[data-eo-command="doc.markup-display"]');
    trigger?.setAttribute("aria-expanded", "false");
    if (refocus) trigger?.focus?.();
  }

  function openMarkupMenu(button) {
    let menu = byId("doc-markup-menu");
    if (!menu) {
      menu = document.createElement("div");
      menu.id = "doc-markup-menu";
      menu.className = "menu-dropdown doc-position-menu";
      menu.hidden = true;
      menu.setAttribute("role", "menu");
      menu.setAttribute("aria-label", "변경 내용 표시");
      for (const [value, label] of MARKUP_OPTIONS) {
        const item = document.createElement("button");
        item.type = "button";
        item.className = "md-item";
        item.setAttribute("role", "menuitemradio");
        item.setAttribute("aria-checked", "false");
        item.dataset.markup = value;
        item.tabIndex = -1;
        const text = document.createElement("span");
        text.className = "md-label";
        text.textContent = label;
        item.appendChild(text);
        item.addEventListener("click", (ev) => {
          ev.stopPropagation?.();
          closeMarkupMenu(false);
          applyMarkupMode(value);
        });
        menu.appendChild(item);
      }
      const sep = document.createElement("div");
      sep.className = "md-sep";
      sep.setAttribute("role", "separator");
      menu.appendChild(sep);
      for (const [value, label] of BALLOON_OPTIONS) {
        const item = document.createElement("button");
        item.type = "button";
        item.className = "md-item";
        item.setAttribute("role", "menuitemradio");
        item.setAttribute("aria-checked", "false");
        item.dataset.balloon = value;
        item.tabIndex = -1;
        const text = document.createElement("span");
        text.className = "md-label";
        text.textContent = label;
        item.appendChild(text);
        item.addEventListener("click", (ev) => {
          ev.stopPropagation?.();
          closeMarkupMenu(false);
          host.__CONSORSOFFICE_DOC_NOTES_API__?.setBalloonMode?.(value);
        });
        menu.appendChild(item);
      }
      document.body.appendChild(menu);
      menu.addEventListener("keydown", (ev) => {
        const items = [...menu.querySelectorAll(".md-item")];
        const index = items.indexOf(document.activeElement);
        const step = ev.key === "ArrowDown" ? 1 : ev.key === "ArrowUp" ? -1 : 0;
        if (ev.key === "Escape") {
          ev.preventDefault?.();
          closeMarkupMenu(true);
        } else if (step) {
          ev.preventDefault?.();
          items[(index + step + items.length) % items.length]?.focus?.();
        } else if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault?.();
          document.activeElement?.click?.();
        }
      });
      menu._eoOutside = (ev) => {
        if (menu.contains(ev.target) || ev.target?.closest?.('[data-eo-command="doc.markup-display"]')) return;
        closeMarkupMenu(false);
      };
    }
    const trigger = button || ribbonBody()?.querySelector('.eo-ribbon-btn[data-eo-command="doc.markup-display"]');
    if (!menu.hidden) {
      closeMarkupMenu(false);
      return true;
    }
    const editor = byId("doc-editor");
    const current = editor?.dataset?.eoMarkupMode || "simple";
    for (const item of menu.querySelectorAll(".md-item")) {
      if (item.dataset.markup) item.setAttribute("aria-checked", String(item.dataset.markup === current));
    }
    const currentBalloon = host.__CONSORSOFFICE_DOC_NOTES_API__?.balloonMode?.() || "all";
    for (const item of menu.querySelectorAll(".md-item[data-balloon]")) {
      item.setAttribute("aria-checked", String(item.dataset.balloon === currentBalloon));
    }
    menu.hidden = false;
    trigger?.setAttribute("aria-expanded", "true");
    const screenRect = (node) => host.__CONSORSOFFICE_ZOOM__?.screenRect?.(node) ?? node.getBoundingClientRect?.();
    const rect = screenRect(trigger);
    menu.style.position = "fixed";
    menu.style.left = Math.max(0, Math.round(rect?.left || 0)) + "px";
    menu.style.top = Math.round((rect?.bottom || 0) + 2) + "px";
    document.addEventListener("mousedown", menu._eoOutside, true);
    (menu.querySelector('.md-item[data-markup][aria-checked="true"]') || menu.querySelector(".md-item"))?.focus?.();
    return true;
  }

  function decorateReviewTab(body) {
    if (body.querySelector("#doc-ribbon-markup-mode")) return;
    const track = body.querySelector('.eo-ribbon-btn[data-eo-command="doc.markup-display"]')
      || [...body.querySelectorAll(".eo-ribbon-btn")].find((btn) => btn.dataset.eoRibbonCommand === "변경 내용\n표시");
    const row = track?.closest?.(".eo-ribbon-tab-group-row");
    if (!row) return;
    const select = document.createElement("select");
    select.id = "doc-ribbon-markup-mode";
    select.className = "sb-combo eo-ribbon-select";
    select.setAttribute("aria-label", "변경 내용 표시");
    for (const [value, label] of MARKUP_OPTIONS) {
      const opt = document.createElement("option");
      opt.value = value; opt.textContent = label;
      select.appendChild(opt);
    }
    const editor = byId("doc-editor");
    select.value = editor?.dataset?.eoMarkupMode || "simple";
    select.addEventListener("change", () => applyMarkupMode(select.value));
    row.appendChild(select);
    host.__CONSORSOFFICE_CUSTOM_SELECT__?.enhanceCustomSelects?.(document, row);
    const wrap = select.closest?.(".custom-select");
    if (wrap) wrap.id = "doc-ribbon-markup-wrap";
    host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(select);
    if (track && !track.hasAttribute("aria-haspopup")) track.setAttribute("aria-haspopup", "menu");
    if (track && !track.hasAttribute("aria-expanded")) track.setAttribute("aria-expanded", "false");
  }

  function syncMarkupSelect() {
    const select = byId("doc-ribbon-markup-mode");
    const editor = byId("doc-editor");
    if (!select) return;
    const mode = editor?.dataset?.eoMarkupMode || "simple";
    if (select.value !== mode) {
      select.value = mode;
      host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(select);
    }
  }

  // ---- 검토 탭: 맞춤법 및 문법 검사(오프라인 규칙 검사)
  const SPELL_FIXES = Object.freeze([
    ["안됩니다", "안 됩니다"], ["안되", "안 돼"], ["할수", "할 수"],
    ["될수", "될 수"], ["몇일", "며칠"], ["웬지", "왠지"],
  ]);
  const SPACING_PATTERN = /([ \t]{2,}|[ \t]+[.,!?]|([A-Za-z]{2,})[ \t]+\2\b)/;
  const SPACING_PATTERN_NO_REPEAT = /([ \t]{2,}|[ \t]+[.,!?])/;

  function proofOptions() {
    return host.__CONSORSOFFICE_DOC_OPTIONS__?.getAll?.() || {};
  }

  function proofProtectedRanges(text, opts = {}) {
    const ranges = [];
    const add = (re) => {
      for (const m of text.matchAll(re)) ranges.push([m.index, m.index + m[0].length]);
    };
    if (opts.proofIgnoreAddresses !== false) add(/(?:https?:\/\/|www\.|mailto:)\S+|(?:[A-Za-z]:)?[^\s]*[\\/][^\s]*/gi);
    if (opts.proofIgnoreNumbers !== false) add(/\S*\d\S*/g);
    if (opts.proofIgnoreUppercase !== false) add(/\b[A-Z]{2,}\b/g);
    return ranges;
  }

  function proofBlocked(ranges, at, length) {
    return ranges.some(([start, end]) => at < end && at + length > start);
  }

  // These strings also occur inside correct Korean words (할수록, 될수록, 안되다, 안되어).
  function spellReplacementAllowed(from, rest) {
    if (from === "안되") return rest === "" || !/^[가-힣]/.test(rest) || /^(?:요|서)/.test(rest);
    if (from === "할수" || from === "될수") return !rest.startsWith("록");
    return true;
  }

  function replaceSpellRule(text, from, to, opts = {}) {
    const ranges = proofProtectedRanges(text, opts);
    let out = "";
    let cursor = 0;
    for (;;) {
      const at = text.indexOf(from, cursor);
      if (at < 0) return out + text.slice(cursor);
      out += text.slice(cursor, at);
      const rest = text.slice(at + from.length);
      const allowed = spellReplacementAllowed(from, rest) && !proofBlocked(ranges, at, from.length);
      out += allowed ? to : from;
      cursor = at + from.length;
    }
  }

  function applySpellRules(text, onIssue, opts = {}) {
    let changed = String(text ?? "");
    for (const [from, to] of SPELL_FIXES) {
      if (from === to) continue;
      const next = replaceSpellRule(changed, from, to, opts);
      if (next !== changed) {
        onIssue?.(from, to);
        changed = next;
      }
    }
    return changed;
  }

  function applySpacingFixes(text, opts = {}) {
    const value = String(text ?? "");
    const source = (opts.proofFlagRepeated !== false ? SPACING_PATTERN : SPACING_PATTERN_NO_REPEAT).source;
    const ranges = proofProtectedRanges(value, opts);
    const matches = [...value.matchAll(new RegExp(source, "g"))];
    let out = value;
    for (let i = matches.length - 1; i >= 0; i -= 1) {
      const match = matches[i];
      if (proofBlocked(ranges, match.index, match[0].length)) continue;
      const replacement = match[2]
        ? match[2]
        : match[0].replace(/[ \t]+([.,!?])/g, "$1").replace(/[ \t]{2,}/g, " ");
      out = out.slice(0, match.index) + replacement + out.slice(match.index + match[0].length);
    }
    if (opts.proofFlagRepeated !== false) {
      const repeat = /\b([A-Za-z]{2,})[ \t]+\1\b/g;
      out = out.replace(repeat, (full, word, offset) => (proofBlocked(ranges, offset, full.length) ? full : word));
    }
    return out;
  }

  function proofIssues(editor) {
    const opts = proofOptions();
    if (opts.proofHideCurrentDoc === true) return [];
    const issues = [];
    const textNodes = [];
    const collect = (node) => {
      for (const child of Array.from(node?.childNodes || [])) {
        if (child.nodeType === 3) textNodes.push(child);
        else if (child.nodeType === 1 && child.hidden !== true && !child.hasAttribute?.("hidden")) collect(child);
      }
    };
    collect(editor);
    let block = 1;
    const spacingPattern = opts.proofFlagRepeated !== false ? SPACING_PATTERN : SPACING_PATTERN_NO_REPEAT;
    for (const node of textNodes) {
      const text = String(node.nodeValue || "");
      if (!text.trim()) continue;
      const parent = node.parentElement;
      if (parent?.closest?.("footer, section[data-eo-hf], section[data-eo-notes], section[data-eo-comments]")) continue;
      const changed = applySpellRules(text, (from, to) => issues.push({ node, from, to, block }), opts);
      const spaceMatch = spacingPattern.exec(changed);
      if (spaceMatch) {
        const ranges = proofProtectedRanges(changed, opts);
        if (!proofBlocked(ranges, spaceMatch.index, spaceMatch[0].length)) {
          issues.push({ node, from: spaceMatch[0], to: "", block, regex: true });
        }
      }
      block += 1;
    }
    return issues;
  }

  function ensureProofDialog() {
    let dialog = byId("doc-proof-dialog");
    if (dialog) return dialog;
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__?.(document);
    dialog = document.createElement("dialog");
    dialog.id = "doc-proof-dialog"; dialog.className = "tool-dialog";
    dialog.setAttribute("aria-labelledby", "doc-proof-title");
    const wrap = document.createElement("div"); wrap.className = "dialog-wrap";
    const title = document.createElement("div"); title.className = "dialog-title";
    const titleSpan = document.createElement("span");
    titleSpan.id = "doc-proof-title"; titleSpan.textContent = "맞춤법 및 문법 검사";
    const close = document.createElement("button");
    close.type = "button"; close.className = "dialog-close";
    close.setAttribute("data-dialog-close", ""); close.setAttribute("aria-label", "닫기"); close.textContent = "×";
    title.appendChild(titleSpan); title.appendChild(close);
    const body = document.createElement("div"); body.className = "dialog-body";
    const summary = document.createElement("div");
    summary.className = "doc-inspect-summary"; summary.id = "doc-proof-summary";
    summary.setAttribute("role", "status"); summary.setAttribute("aria-live", "polite");
    const list = document.createElement("ul");
    list.className = "dialog-list"; list.id = "doc-proof-list"; list.setAttribute("aria-label", "검사 결과");
    body.appendChild(summary); body.appendChild(list);
    const footer = document.createElement("div"); footer.className = "dialog-footer";
    const apply = document.createElement("button");
    apply.type = "button"; apply.className = "dialog-btn dialog-btn-primary";
    apply.id = "btn-doc-proof-apply"; apply.textContent = "모두 바꾸기";
    const cancel = document.createElement("button");
    cancel.type = "button"; cancel.className = "dialog-btn";
    cancel.setAttribute("data-dialog-close", ""); cancel.textContent = "취소";
    footer.appendChild(cancel);
    footer.appendChild(apply);
    wrap.appendChild(title);
    wrap.appendChild(body);
    wrap.appendChild(footer);
    dialog.appendChild(wrap);
    document.body.appendChild(dialog);
    close.addEventListener("click", () => dialog.close?.());
    cancel.addEventListener("click", () => dialog.close?.());
    apply.addEventListener("click", () => {
      const editor = byId("doc-editor");
      const opts = proofOptions();
      const issues = editor ? proofIssues(editor) : [];
      if (editor && issues.length > 0) {
        withUndo(() => {
          const seenRegex = new Set();
          const seenSpell = new Set();
          for (const issue of issues) {
            if (issue.regex) {
              if (seenRegex.has(issue.node)) continue;
              seenRegex.add(issue.node);
              issue.node.nodeValue = applySpacingFixes(issue.node.nodeValue, opts);
            } else {
              if (seenSpell.has(issue.node)) continue;
              seenSpell.add(issue.node);
              issue.node.nodeValue = applySpellRules(issue.node.nodeValue, null, opts);
            }
          }
          return { changed: true };
        });
        notifyMutated();
      }
      const remaining = editor ? proofIssues(editor) : [];
      summary.textContent = remaining.length === 0 ? "문제가 발견되지 않았습니다." : "남은 항목 " + remaining.length + "개";
      list.replaceChildren();
      dialog.close?.();
    });
    if (kit) kit.bindDialog?.(dialog);
    return dialog;
  }

  function openProofDialog() {
    const dialog = ensureProofDialog();
    const editor = byId("doc-editor");
    const summary = dialog.querySelector("#doc-proof-summary");
    const list = dialog.querySelector("#doc-proof-list");
    const issues = editor ? proofIssues(editor) : [];
    summary.textContent = issues.length === 0 ? "문제가 발견되지 않았습니다." : "검사 항목 " + issues.length + "개";
    list.replaceChildren();
    for (const issue of issues.slice(0, 64)) {
      const li = document.createElement("li");
      li.textContent = issue.regex ? "문장 부호·띄어쓰기: " + issue.from.trim() : issue.from + " / " + issue.to;
      list.appendChild(li);
    }
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__?.(document);
    if (kit?.openDialog) kit.openDialog("doc-proof-dialog");
    else if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.open = true;
    feedback("맞춤법 및 문법 검사");
    return true;
  }

  // ---- 검토 탭: 번역(로컬 사전)
  const TRANSLATE_DICT = Object.freeze({
    ko: { "안녕하세요": "Hello", "감사합니다": "Thank you", "문서": "document", "제목": "title", "본문": "body", "날짜": "date", "시간": "time", "회의": "meeting", "보고서": "report", "오늘": "today", "내일": "tomorrow" },
    ja: { "안녕하세요": "こんにちは", "감사합니다": "ありがとうございます", "문서": "文書", "제목": "タイトル", "본문": "本文", "날짜": "日付", "시간": "時間", "회의": "会議", "보고서": "レポート", "오늘": "今日", "내일": "明日" },
    zh: { "안녕하세요": "你好", "감사합니다": "谢谢", "문서": "文档", "제목": "标题", "본문": "正文", "날짜": "日期", "시간": "时间", "회의": "会议", "보고서": "报告", "오늘": "今天", "내일": "明天" },
  });
  const TARGET_LANG = Object.freeze({ en: "ko", ja: "ja", zh: "zh" });

  function translateText(text, target) {
    const key = TARGET_LANG[target] || TARGET_LANG.en;
    const map = TRANSLATE_DICT[key] || {};
    for (const [from, to] of Object.entries(map)) {
      if (text.trim() === from) return to;
    }
    let out = String(text || "");
    for (const [from, to] of Object.entries(map)) out = out.split(from).join(to);
    return out;
  }

  function ensureTranslateDialog() {
    let dialog = byId("doc-translate-dialog");
    if (dialog) return dialog;
    dialog = document.createElement("dialog");
    dialog.id = "doc-translate-dialog"; dialog.className = "tool-dialog";
    dialog.setAttribute("aria-labelledby", "doc-translate-title");
    const wrap = document.createElement("div"); wrap.className = "dialog-wrap";
    const title = document.createElement("div"); title.className = "dialog-title";
    const span = document.createElement("span");
    span.id = "doc-translate-title"; span.textContent = "번역";
    const close = document.createElement("button");
    close.type = "button"; close.className = "dialog-close";
    close.setAttribute("data-dialog-close", ""); close.setAttribute("aria-label", "닫기"); close.textContent = "×";
    title.appendChild(span); title.appendChild(close);
    const body = document.createElement("div"); body.className = "dialog-body doc-tr-body";
    const langRow = document.createElement("div"); langRow.className = "dialog-row doc-tr-lang-row";
    const langLabel = document.createElement("label");
    langLabel.className = "dialog-label"; langLabel.setAttribute("for", "doc-translate-target"); langLabel.textContent = "대상 언어:";
    const target = document.createElement("select");
    target.id = "doc-translate-target"; target.className = "sb-combo dialog-select"; target.setAttribute("aria-label", "대상 언어");
    for (const [value, label] of [["en", "영어"], ["ja", "일본어"], ["zh", "중국어"]]) {
      const opt = document.createElement("option");
      opt.value = value; opt.textContent = label;
      target.appendChild(opt);
    }
    target.value = "en";
    langRow.appendChild(langLabel); langRow.appendChild(target);
    const columns = document.createElement("div"); columns.className = "doc-tr-columns";
    const sourcePane = document.createElement("div"); sourcePane.className = "doc-tr-pane";
    const sourceLabel = document.createElement("label");
    sourceLabel.className = "dialog-label"; sourceLabel.setAttribute("for", "doc-translate-source"); sourceLabel.textContent = "원문:";
    const src = document.createElement("textarea");
    src.id = "doc-translate-source"; src.className = "dialog-text-input doc-tr-area"; src.rows = 4;
    src.autocomplete = "off"; src.spellcheck = false;
    sourcePane.appendChild(sourceLabel); sourcePane.appendChild(src);
    const resultPane = document.createElement("div"); resultPane.className = "doc-tr-pane";
    const resultLabel = document.createElement("label");
    resultLabel.className = "dialog-label"; resultLabel.setAttribute("for", "doc-translate-result"); resultLabel.textContent = "번역 결과:";
    const result = document.createElement("textarea");
    result.id = "doc-translate-result"; result.className = "dialog-text-input doc-tr-area"; result.rows = 4;
    result.readOnly = true; result.spellcheck = false; result.setAttribute("aria-readonly", "true");
    resultPane.appendChild(resultLabel); resultPane.appendChild(result);
    columns.appendChild(sourcePane); columns.appendChild(resultPane);
    const status = document.createElement("div"); status.className = "dialog-status-row";
    const note = document.createElement("span");
    note.id = "doc-translate-status"; note.className = "dialog-status";
    note.setAttribute("role", "status"); note.setAttribute("aria-live", "polite");
    status.appendChild(note);
    body.appendChild(langRow); body.appendChild(columns); body.appendChild(status);
    const footer = document.createElement("div"); footer.className = "dialog-footer";
    const cancel = document.createElement("button");
    cancel.type = "button"; cancel.className = "dialog-btn";
    cancel.setAttribute("data-dialog-close", ""); cancel.textContent = "취소";
    const ok = document.createElement("button");
    ok.type = "button"; ok.className = "dialog-btn dialog-btn-primary";
    ok.id = "btn-doc-translate-apply"; ok.textContent = "확인";
    footer.appendChild(cancel);
    footer.appendChild(ok);
    wrap.appendChild(title);
    wrap.appendChild(body);
    wrap.appendChild(footer);
    dialog.appendChild(wrap);
    document.body.appendChild(dialog);
    const refresh = () => {
      result.value = translateText(src.value, target.value);
    };
    src.addEventListener("input", refresh);
    target.addEventListener("change", () => {
      refresh();
      host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(target);
    });
    host.__CONSORSOFFICE_CUSTOM_SELECT__?.enhanceCustomSelects?.(document, langRow);
    const closeDialog = () => dialog.close?.();
    close.addEventListener("click", closeDialog);
    cancel.addEventListener("click", closeDialog);
    ok.addEventListener("click", () => {
      const text = result.value || translateText(src.value, target.value);
      const editor = byId("doc-editor");
      const value = src.value.trim();
      if (editor && value) {
        const runs = host.__CONSORSOFFICE_DOC_RUNS_CONTROLLER__;
        const range = runs?.currentRange?.();
        withUndo(() => {
          if (range && editor.contains(range.startContainer)) {
            if (range.startContainer.nodeType === 3) {
              const node = range.startContainer;
              const before = node.nodeValue.slice(0, range.startOffset);
              const after = node.nodeValue.slice(range.endOffset ?? range.startOffset);
              node.nodeValue = before + text + after;
            } else {
              const p = currentBlock(editor, range) || editor;
              p.textContent = String(p.textContent || "").split(value).join(text);
            }
          } else {
            const p = editor.querySelector("p");
            if (p) p.textContent = String(p.textContent || "").split(value).join(text);
          }
          return { changed: true };
        });
        notifyMutated();
      }
      feedback("번역: " + target.value.toUpperCase());
      closeDialog();
    });
    dialog._eoRefresh = refresh;
    return dialog;
  }

  function openTranslateDialog() {
    const dialog = ensureTranslateDialog();
    const editor = byId("doc-editor");
    const src = dialog.querySelector("#doc-translate-source");
    const runs = host.__CONSORSOFFICE_DOC_RUNS_CONTROLLER__;
    const range = runs?.currentRange?.();
    let selected = "";
    if (range && !range.collapsed) {
      const sc = range.startContainer;
      const ec = range.endContainer;
      if (sc === ec) selected = String(sc?.nodeType === 3 ? sc.nodeValue || "" : sc?.textContent || "").slice(range.startOffset, range.endOffset);
      else selected = String(sc?.textContent || "").slice(range.startOffset) + String(ec?.textContent || "").slice(0, range.endOffset);
    }
    if (!selected && editor) {
      const block = currentBlock(editor, range);
      selected = String(block?.textContent || "").trim();
    }
    src.value = selected.slice(0, 2000);
    dialog._eoRefresh?.();
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__?.(document);
    if (kit?.openDialog) kit.openDialog("doc-translate-dialog");
    else if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.open = true;
    feedback("번역");
    return true;
  }

  // ---- decorateTab + 상태 동기화
  function decorateTab(module, key, body) {
    if (module !== "DOC" && module !== "PAGES") return;
    if (key === "review") {
      decorateReviewTab(body);
      const markupBtn = body.querySelector('.eo-ribbon-btn[data-eo-command="doc.markup-display"]');
      if (markupBtn && !markupBtn.hasAttribute("aria-haspopup")) markupBtn.setAttribute("aria-haspopup", "menu");
      if (markupBtn && !markupBtn.hasAttribute("aria-expanded")) markupBtn.setAttribute("aria-expanded", "false");
    }
    if (key === "layout") {
      const btn = body.querySelector('.eo-ribbon-btn[data-eo-command="doc.position"]');
      if (btn && !btn.hasAttribute("aria-haspopup")) btn.setAttribute("aria-haspopup", "menu");
    }
  }

  function needsState() {
    if (needsStateCache) return needsStateCache;
    const editor = byId("doc-editor");
    const doc = document;
    const objects = activeObjects();
    const range = host.__CONSORSOFFICE_DOC_RUNS_CONTROLLER__?.currentRange?.();
    let paragraphHasText = false;
    if (editor) {
      // 숨김 안내 문단(#hwp-manuscript-preview)과 바탕쪽·머리글/바닥글·각주/미주/메모는 본문 문단이 아니다.
      const isBodyParagraph = (el) => Boolean(el) && !el.hidden
        && !el.closest?.("#hwp-manuscript-preview, footer, .doc-page-layer, [hidden], [aria-hidden='true'], section[data-eo-hf], section[data-eo-notes], section[data-eo-comments]");
      const hasText = (el) => isBodyParagraph(el) && Boolean(String(el.textContent || "").replace(/[\s\u00a0]+/g, ""));
      paragraphHasText = hasText(currentBlock(editor, range));
      if (!paragraphHasText) {
        paragraphHasText = Array.from(editor.querySelectorAll?.("p, h1, h2, h3, h4, h5, h6") || []).some(hasText);
      }
    }
    needsStateCache = {
      "doc-object": objects.length > 0,
      "doc-paragraph-text": paragraphHasText,
      "doc-toc": Boolean(editor?.querySelector?.('.eo-doc-toc, [data-eo-toc]')),
      "doc-footnote": Boolean(editor?.querySelector?.('sup.eo-note-ref[data-eo-note-kind="footnote"]')),
      "doc-endnote": Boolean(editor?.querySelector?.('sup.eo-note-ref[data-eo-note-kind="endnote"]')),
      "doc-comment": Boolean(editor?.querySelector?.("[data-eo-comment-id]")),
      "doc-revision": Boolean(editor?.querySelector?.("ins[data-eo-rev-id], del[data-eo-rev-id]")),
      "doc-ink": Boolean(document.querySelector?.("#doc-ink-layer [data-eo-ink-id]")),
    };
    scheduleNeedsStateReset();
    return needsStateCache;
  }

  function syncHomeClipboard(activeModule) {
    const clip = document.querySelector("#icon-toolbar .eo-home-clipboard");
    if (!clip) return;
    const cut = clip.querySelector('[data-studio-cmd="clip-cut"]');
    const copy = clip.querySelector('[data-studio-cmd="clip-copy"]');
    if (activeModule !== "DOC" && activeModule !== "PAGES") {
      for (const btn of [cut, copy]) {
        if (btn?.dataset.eoDocClipDisabled !== "1") continue;
        btn.disabled = false;
        delete btn.dataset.eoDocClipDisabled;
      }
      return;
    }
    const mark = (btn, showCaret) => {
      if (!btn) return;
      if (showCaret && !btn.querySelector(".eo-ribbon-caret")) {
        const caret = document.createElement("span");
        caret.className = "eo-ribbon-caret";
        caret.setAttribute("aria-hidden", "true");
        const chevron = document.createElement("span");
        chevron.className = "eo-chevron";
        caret.appendChild(chevron);
        btn.appendChild(caret);
      }
    };
    mark(copy, true);
    for (const painter of clip.querySelectorAll('[data-studio-cmd="format-painter"], [data-sheet-act="format-painter"]')) mark(painter, true);
    const editor = byId("doc-editor");
    let hasSelection = false;
    try {
      const sel = host.getSelection?.();
      if (sel && sel.rangeCount > 0) {
        const range = sel.getRangeAt(0);
        const node = range.commonAncestorContainer || range.startContainer;
        hasSelection = Boolean(range && !range.collapsed && editor && (node === editor || editor.contains?.(node)));
      }
    } catch {
      hasSelection = false;
    }
    for (const btn of [cut, copy]) {
      if (!btn) continue;
      const disabled = !hasSelection;
      if (btn.disabled !== disabled) btn.disabled = disabled;
      btn.dataset.eoDocClipDisabled = disabled ? "1" : "0";
    }
  }

  function sync(module, tab) {
    const body = ribbonBody();
    const activeModule = module || byId("app")?.dataset?.module || "DOC";
    syncHomeClipboard(activeModule);
    if (activeModule !== "DOC" && activeModule !== "PAGES") return;
    if (!body || body.hidden) return;
    const state = needsState();
    for (const btn of body.querySelectorAll(".eo-ribbon-btn[data-eo-ribbon-needs]")) {
      const need = btn.dataset.eoRibbonNeeds;
      if (!Object.prototype.hasOwnProperty.call(state, need)) continue;
      const disabled = !state[need];
      if (btn.disabled !== disabled) btn.disabled = disabled;
      const marked = btn.getAttribute("aria-disabled") === "true";
      if (disabled && !marked) btn.setAttribute("aria-disabled", "true");
      else if (!disabled && btn.hasAttribute("aria-disabled")) btn.removeAttribute("aria-disabled");
    }
    const posBtn = body.querySelector('.eo-ribbon-btn[data-eo-command="doc.position"]');
    if (posBtn && !posBtn.hasAttribute("aria-expanded")) posBtn.setAttribute("aria-expanded", "false");
    if (tab === "review" || body.querySelector("#doc-ribbon-markup-mode")) syncMarkupSelect();
    const printBtn = body.querySelector('.eo-ribbon-btn[data-eo-ribbon-target="#btn-doc-view-print"]');
    const printTarget = byId("btn-doc-view-print");
    if (printBtn && printTarget) {
      const pressed = printTarget.getAttribute("aria-pressed") || "false";
      if (printBtn.getAttribute("aria-pressed") !== pressed) printBtn.setAttribute("aria-pressed", pressed);
    }
  }

  function closeReviewPaneMenu(refocus) {
    const menu = byId("doc-review-pane-menu");
    if (!menu || menu.hidden) return;
    menu.hidden = true;
    document.removeEventListener("mousedown", menu._eoOutside, true);
    const trigger = ribbonBody()?.querySelector('.eo-ribbon-btn[data-eo-ribbon-menu="doc.review-pane-menu"]');
    trigger?.setAttribute("aria-expanded", "false");
    if (refocus) trigger?.focus?.();
  }

  function openReviewPaneMenu(button) {
    let menu = byId("doc-review-pane-menu");
    if (!menu) {
      menu = document.createElement("div");
      menu.id = "doc-review-pane-menu";
      menu.className = "menu-dropdown doc-position-menu";
      menu.hidden = true;
      menu.setAttribute("role", "menu");
      menu.setAttribute("aria-label", "검토 창");
      for (const [cmd, label] of [["doc-review-pane-toggle", "검토 창(세로)"], ["doc-review-pane-horizontal", "검토 창(가로)"]]) {
        const item = document.createElement("button");
        item.type = "button";
        item.className = "md-item";
        item.setAttribute("role", "menuitem");
        item.dataset.reviewOrientCmd = cmd;
        item.tabIndex = -1;
        const text = document.createElement("span");
        text.className = "md-label";
        text.textContent = label;
        item.appendChild(text);
        item.addEventListener("click", (ev) => {
          ev.stopPropagation?.();
          closeReviewPaneMenu(false);
          document.querySelector(`.md-item[data-studio-menu-cmd="${cmd}"]`)?.click?.();
        });
        menu.appendChild(item);
      }
      document.body.appendChild(menu);
      menu._eoOutside = (ev) => {
        if (menu.contains(ev.target) || ev.target?.closest?.('[data-eo-ribbon-menu="doc.review-pane-menu"]')) return;
        closeReviewPaneMenu(false);
      };
    }
    const trigger = button || ribbonBody()?.querySelector('.eo-ribbon-btn[data-eo-ribbon-menu="doc.review-pane-menu"]');
    if (!menu.hidden) {
      closeReviewPaneMenu(false);
      return true;
    }
    menu.hidden = false;
    trigger?.setAttribute("aria-expanded", "true");
    const screenRect = (node) => host.__CONSORSOFFICE_ZOOM__?.screenRect?.(node) ?? node.getBoundingClientRect?.();
    const rect = screenRect(trigger);
    menu.style.position = "fixed";
    menu.style.left = Math.max(0, Math.round(rect?.left || 0)) + "px";
    menu.style.top = Math.round((rect?.bottom || 0) + 2) + "px";
    document.addEventListener("mousedown", menu._eoOutside, true);
    menu.querySelector(".md-item")?.focus?.();
    return true;
  }

  function bindGlobal() {
    const registry = host.__CONSORSOFFICE_COMMAND_REGISTRY__;
    registry?.register?.("doc.position", (arg) => openPositionMenu(arg?.button || ribbonBody()?.querySelector('.eo-ribbon-btn[data-eo-command="doc.position"]')), { label: "위치" });
    registry?.register?.("doc.layout-settings", () => openLayoutSettings(), { label: "레이아웃 설정" });
    registry?.register?.("doc.markup-display", (arg) => openMarkupMenu(arg?.button), { label: "변경 내용 표시" });
    registry?.register?.("doc.review-pane-menu", (arg) => openReviewPaneMenu(arg?.button), { label: "검토 창" });
    registry?.register?.("doc.spell-check", () => openProofDialog(), { label: "맞춤법 및 문법 검사" });
    host.addEventListener?.("consorsoffice:doc-proof-open", () => openProofDialog());
    registry?.register?.("doc.translate", () => openTranslateDialog(), { label: "번역" });
    bindLayoutDialog();
    const editor = byId("doc-editor");
    const resync = () => scheduleResync();
    editor?.addEventListener?.("click", resync);
    editor?.addEventListener?.("mouseup", resync);
    editor?.addEventListener?.("keyup", resync);
    editor?.addEventListener?.("input", resync);
    document.addEventListener("selectionchange", invalidateNeedsState);
    document.addEventListener("mousedown", (ev) => {
      const menu = byId("doc-position-menu");
      if (!menu || menu.hidden) return;
      if (!menu.contains(ev.target) && !ev.target?.closest?.('[data-eo-command="doc.position"]')) closePositionMenu(false);
    });
    let batchResyncDirty = false;
    let docObserver = null;
    const requestBatchResync = () => {
      invalidateNeedsState();
      if (editor && host.__CONSORSOFFICE_DOC_BATCH__?.isBatchActive?.(editor)) {
        batchResyncDirty = true;
        return;
      }
      scheduleResync();
    };
    if (typeof host.MutationObserver === "function" && editor) {
      docObserver = new host.MutationObserver(() => requestBatchResync());
      docObserver.observe(editor, { subtree: true, childList: true, attributes: true, attributeFilter: ["class", "dir"] });
    }
    if (editor) {
      host.__CONSORSOFFICE_DOC_BATCH__?.onBatchEnd?.(editor, () => {
        const pending = docObserver?.takeRecords?.() || [];
        if (batchResyncDirty || pending.length > 0) {
          batchResyncDirty = false;
          scheduleResync();
        }
      });
    }
    document.addEventListener("eo-doc-mutated", () => requestBatchResync());
    host.__CONSORSOFFICE_DOC_IDENTICAL__ = Object.freeze({ decorateTab, sync, applyPositionPreset, openLayoutSettings, applyLayoutSettings });
  }

  bindGlobal();
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
