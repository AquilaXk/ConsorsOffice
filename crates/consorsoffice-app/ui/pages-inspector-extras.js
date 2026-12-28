(function (host) {
  "use strict";

  const TWIPS_PER_CM = 1440 / 2.54;
  const TWIPS_PER_MM = 1440 / 25.4;
  const HWPUNIT_PER_TWIP = 5;
  const MAX_IMG_FILL_BYTES = 5 * 1024 * 1024;
  const SAFE_HEX_RE = /^#?([0-9a-fA-F]{6})$/;
  const SAFE_IMG_DATA_RE = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
  const PAGES_DEFAULT_SETUP = { width: 11906, height: 16838, top: 1134, bottom: 1134, left: 1134, right: 1134, header: 709, footer: 850, gutter: 0, binding: 0 };
  const DOC_MARGIN_FIELDS = [
    ["pages-doc-margin-top", "top"],
    ["pages-doc-margin-bottom", "bottom"],
    ["pages-doc-margin-left", "left"],
    ["pages-doc-margin-right", "right"],
  ];

  function createPagesInspectorExtras(ctx) {
    const { doc, deps, byId, selectedBlocks, triggerCmd, setBtnState, syncInspectorValues } = ctx;

    function currentPageSetup() {
      const raw = byId("doc-editor")?.dataset?.eoPage || "";
      const core = host.__CONSORSOFFICE_DOC_PAGE_SETUP_CORE__;
      return core?.parse?.(raw) || { ...PAGES_DEFAULT_SETUP };
    }

    function syncMarginSummary() {
      const box = byId("pages-insp-margin-summary");
      const raw = byId("doc-editor")?.dataset?.eoPage || "";
      const core = host.__CONSORSOFFICE_DOC_PAGE_SETUP_CORE__;
      const setup = core?.parse?.(raw);
      const cm = (tw) => (Math.round(((Number(tw) || 0) / TWIPS_PER_CM) * 10) / 10).toFixed(1);
      if (box) {
        box.textContent = setup
          ? `위쪽 ${cm(setup.top)} · 아래쪽 ${cm(setup.bottom)} · 왼쪽 ${cm(setup.left)} · 오른쪽 ${cm(setup.right)} cm`
          : "위쪽 2.0 · 아래쪽 2.0 · 왼쪽 2.0 · 오른쪽 2.0 cm";
      }
      const active = setup || PAGES_DEFAULT_SETUP;
      const paperSel = byId("pages-doc-paper");
      if (paperSel && doc.activeElement !== paperSel) {
        const matched = core?.matchPreset?.(active.width, active.height);
        paperSel.value = matched ? matched[0] : "A4";
        host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(paperSel);
      }
      const landscape = active.width > active.height;
      setBtnState(byId("btn-pages-doc-portrait"), !landscape);
      setBtnState(byId("btn-pages-doc-landscape"), landscape);
      for (const [id, key] of DOC_MARGIN_FIELDS) {
        const input = byId(id);
        if (input && doc.activeElement !== input) input.value = cm(active[key]);
      }
      const editor = byId("doc-editor");
      const hdrChk = byId("pages-doc-header-chk");
      if (hdrChk && editor && doc.activeElement !== hdrChk) {
        hdrChk.checked = bandSections(editor, "header").length > 0;
      }
      const ftrChk = byId("pages-doc-footer-chk");
      if (ftrChk && editor && doc.activeElement !== ftrChk) {
        ftrChk.checked = bandSections(editor, "footer").length > 0;
      }
      const metaApi = host.__CONSORSOFFICE_SAVE_DOC_META__;
      const meta = editor && (metaApi?.peekWordMeta || metaApi?.readWordMeta) ? (metaApi.peekWordMeta || metaApi.readWordMeta)(editor.dataset.eoWordMeta) : {};
      const facingChk = byId("pages-doc-facing-pages");
      if (facingChk && doc.activeElement !== facingChk) facingChk.checked = (active.binding ?? 0) === 1;
      const hyphChk = byId("pages-doc-hyphenation");
      if (hyphChk && editor && doc.activeElement !== hyphChk) {
        hyphChk.checked = Boolean(meta.hyphenation?.auto) || editor.dataset.eoHyphenation === "auto";
      }
      const pn = meta.pagesNotes || {};
      for (const [id, key, def] of [
        ["pages-doc-note-kind", "kind", "footnote"],
        ["pages-doc-note-format", "format", "decimal"],
        ["pages-doc-note-numbering", "numbering", "continuous"],
      ]) {
        const sel = byId(id);
        if (sel && doc.activeElement !== sel) {
          sel.value = pn[key] || def;
          host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(sel);
        }
      }
      const diffFirst = byId("pages-doc-sec-diff-first");
      if (diffFirst && editor && doc.activeElement !== diffFirst) {
        diffFirst.checked = editor.dataset.eoFirstPage === "true";
      }
      const evenOdd = byId("pages-doc-sec-even-odd");
      if (evenOdd && editor && doc.activeElement !== evenOdd) {
        evenOdd.checked = editor.dataset.eoEvenOdd === "true";
      }
      const startEl = byId("pages-doc-sec-page-start");
      if (startEl && doc.activeElement !== startEl) {
        startEl.value = String(Number.isInteger(meta.pageStart) && meta.pageStart > 0 ? meta.pageStart : 0);
      }
    }

    function updateWordMeta(mutator) {
      const editor = byId("doc-editor");
      const metaApi = host.__CONSORSOFFICE_SAVE_DOC_META__;
      const runs = deps.getDocRuns?.();
      if (!editor || !metaApi?.readWordMeta || !metaApi?.packWordMeta) return false;
      if (host.__CONSORSOFFICE_DOC_REVIEW_PANE__?.guardEditing?.(doc, editor)) {
        syncMarginSummary();
        return false;
      }
      const run = () => {
        const meta = metaApi.readWordMeta(editor.dataset.eoWordMeta);
        mutator(meta, editor);
        const packed = metaApi.packWordMeta(meta);
        if (packed) editor.dataset.eoWordMeta = packed;
        else delete editor.dataset.eoWordMeta;
        return { changed: true };
      };
      if (runs?.withUndo) runs.withUndo(run);
      else run();
      syncMarginSummary();
      return true;
    }

    function applyDocSidebarPage(mutator) {
      const editor = byId("doc-editor");
      const core = host.__CONSORSOFFICE_DOC_PAGE_SETUP_CORE__;
      const runs = deps.getDocRuns?.();
      if (!editor || !core) return false;
      if (host.__CONSORSOFFICE_DOC_REVIEW_PANE__?.guardEditing?.(doc, editor)) {
        syncMarginSummary();
        return false;
      }
      const next = { ...currentPageSetup() };
      mutator(next, core);
      next.gutter = next.gutter ?? 0;
      next.header = Math.min(next.header ?? 0, next.top);
      next.footer = Math.min(next.footer ?? 0, next.bottom);
      const err = core.violation(next, "DOC", true);
      if (err) {
        const fb = byId("status-command-feedback");
        if (fb) fb.textContent = err;
        syncMarginSummary();
        return false;
      }
      const run = () => {
        if (core.encode(next) === editor.dataset.eoPage) return { changed: false };
        core.applyToEditor(editor, next);
        return { changed: true };
      };
      if (runs?.withUndo) runs.withUndo(run);
      else run();
      syncMarginSummary();
      return true;
    }

    function bandSections(editor, band) {
      const kinds = band === "header" ? ["header", "firstHeader", "evenHeader"] : ["footer", "firstFooter", "evenFooter"];
      return Array.from(editor?.children || []).filter((el) => el.tagName === "SECTION" && kinds.includes(el.dataset?.eoHf));
    }

    function clearUnusedVariantFlags(editor) {
      if (!editor) return;
      if (bandSections(editor, "header").length + bandSections(editor, "footer").length === 0) {
        delete editor.dataset.eoFirstPage;
        delete editor.dataset.eoEvenOdd;
      }
    }

    function setHeaderFooterEnabled(kind, enabled) {
      const editor = byId("doc-editor");
      const runs = deps.getDocRuns?.();
      if (!editor) return;
      if (host.__CONSORSOFFICE_DOC_REVIEW_PANE__?.guardEditing?.(doc, editor)) {
        syncMarginSummary();
        return;
      }
      const existing = bandSections(editor, kind);
      if (enabled) {
        if (existing.length === 0) triggerCmd(kind === "header" ? "mod-header" : "mod-footer");
      } else if (existing.length > 0) {
        const remove = () => {
          for (const sec of existing) sec.remove();
          clearUnusedVariantFlags(editor);
          return { changed: true };
        };
        if (runs?.withUndo) runs.withUndo(remove);
        else remove();
      }
      syncMarginSummary();
    }

    function selectedRunElements() {
      const editor = byId("doc-editor");
      const runs = deps.getDocRuns?.();
      const docRuns = host.__CONSORSOFFICE_DOC_RUNS__;
      const range = runs?.currentRange?.();
      if (!editor || !docRuns || !range) return [];
      const textLen = (t) => String(t.data ?? t.nodeValue ?? "").length;
      const texts = docRuns.collectTextNodes(editor, editor).filter((t) => {
        if (!range.collapsed) {
          const cmpStart = docRuns.comparePoints(editor, t, textLen(t), range.startContainer, range.startOffset);
          const cmpEnd = docRuns.comparePoints(editor, t, 0, range.endContainer, range.endOffset);
          return cmpStart > 0 && cmpEnd < 0;
        }
        return t === range.startContainer;
      });
      const spans = new Set();
      for (const t of texts) {
        const parent = t.parentElement || t.parentNode;
        const runEl = parent?.classList?.contains?.("eo-run") ? parent : parent?.closest?.(".eo-run");
        if (runEl && editor.contains(runEl)) spans.add(runEl);
      }
      if (spans.size === 0) {
        for (const blk of selectedBlocks()) {
          for (const runEl of blk.querySelectorAll?.(".eo-run") || []) spans.add(runEl);
        }
      }
      return Array.from(spans);
    }

    function syncFillRows(mode) {
      const gradRow = byId("pages-insp-grad-row");
      const imgRow = byId("pages-insp-imgfill-row");
      if (gradRow) gradRow.hidden = mode !== "gradient";
      if (imgRow) imgRow.hidden = mode !== "image";
    }

    function applyTextFillMode(mode, imageDataUrl = null) {
      const runs = deps.getDocRuns?.();
      if (!runs) return false;
      syncFillRows(mode);
      if (mode === "solid") {
        const spans = selectedRunElements();
        runs.withUndo?.(() => {
          for (const span of spans) {
            span.classList.remove("eo-text-grad", "eo-text-img");
            delete span.dataset.eoTgrad;
            delete span.dataset.eoTimg;
            span.style.backgroundImage = "";
          }
          return { changed: spans.length > 0 };
        });
        const color = byId("pages-insp-textcolor")?.value || "#000000";
        runs.setColor?.("color", color);
        syncInspectorValues();
        return true;
      }
      if (mode === "gradient") {
        const m1 = SAFE_HEX_RE.exec(byId("pages-insp-grad-start")?.value || "");
        const m2 = SAFE_HEX_RE.exec(byId("pages-insp-grad-end")?.value || "");
        if (!m1 || !m2) return false;
        const startHex = m1[1].toUpperCase();
        const endHex = m2[1].toUpperCase();
        const rawAngle = Number(byId("pages-insp-grad-angle")?.value);
        const angle = Number.isFinite(rawAngle) ? Math.max(0, Math.min(360, Math.round(rawAngle))) : 90;
        runs.applyPatch?.({ color: startHex, tfill: startHex });
        const spans = selectedRunElements();
        runs.withUndo?.(() => {
          for (const span of spans) {
            span.classList.remove("eo-text-img");
            delete span.dataset.eoTimg;
            span.classList.add("eo-text-grad");
            span.dataset.eoTgrad = `${startHex},${endHex},${angle}`;
            span.style.backgroundImage = `linear-gradient(${angle}deg, #${startHex}, #${endHex})`;
          }
          return { changed: spans.length > 0 };
        });
        syncInspectorValues();
        return true;
      }
      if (mode === "image") {
        if (!imageDataUrl) return false;
        if (imageDataUrl.length > Math.ceil((MAX_IMG_FILL_BYTES * 4) / 3) + 64 || !SAFE_IMG_DATA_RE.test(imageDataUrl)) {
          const fb = byId("status-command-feedback");
          if (fb) fb.textContent = "지원하지 않거나 너무 큰 이미지입니다";
          return false;
        }
        runs.applyPatch?.({ tfill: "000000" });
        const spans = selectedRunElements();
        runs.withUndo?.(() => {
          for (const span of spans) {
            span.classList.remove("eo-text-grad");
            delete span.dataset.eoTgrad;
            span.classList.add("eo-text-img");
            span.dataset.eoTimg = "1";
            span.style.backgroundImage = `url("${imageDataUrl}")`;
          }
          return { changed: spans.length > 0 };
        });
        syncInspectorValues();
        return true;
      }
      return false;
    }

    function syncLayoutExtras(block) {
      const editor = byId("doc-editor");
      const colsMod = host.__CONSORSOFFICE_DOC_WORD_COLUMNS__;
      const colsInput = byId("pages-insp-cols");
      const gapInput = byId("pages-insp-col-gap");
      if (editor && colsInput && doc.activeElement !== colsInput) {
        colsInput.value = String(Math.max(1, Number.parseInt(editor.style.columnCount || "1", 10) || 1));
      }
      if (editor && gapInput && colsMod?.columnsOf && doc.activeElement !== gapInput) {
        const { gap, sep } = colsMod.columnsOf(editor);
        gapInput.value = String(Math.round((gap / TWIPS_PER_CM) * 100) / 100);
        const sepChk = byId("pages-insp-col-sep");
        if (sepChk && doc.activeElement !== sepChk) sepChk.checked = Boolean(sep);
      }
      const tabSummary = byId("pages-insp-tab-summary");
      const blocksMod = host.__CONSORSOFFICE_DOC_WORD_BLOCKS__;
      if (tabSummary && blocksMod?.decodeTabs) {
        const alignLabels = { left: "왼쪽", center: "가운데", right: "오른쪽", decimal: "소수점" };
        const stops = blocksMod.decodeTabs(block?.dataset?.eoTabs || "");
        tabSummary.textContent = stops.length > 0
          ? stops.map((s) => `${(Math.round((s.pos / TWIPS_PER_CM) * 10) / 10).toFixed(1)}cm (${alignLabels[s.align] || "왼쪽"})`).join(", ")
          : "없음";
      }
    }

    function syncMorePane() {
      const runs = deps.getDocRuns?.();
      const editor = byId("doc-editor");
      const state = runs?.getState?.() || {};
      const fxMod = host.__CONSORSOFFICE_DOC_TEXT_FX__;
      const capsSel = byId("pages-insp-caps");
      if (capsSel && fxMod && doc.activeElement !== capsSel) {
        const p = fxMod.parts(Number.isInteger(state.textfx) ? state.textfx : 0);
        capsSel.value = p.allCaps ? "all" : p.smallCaps ? "small" : "none";
        host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(capsSel);
      }
      const ligSel = byId("pages-insp-ligatures");
      if (ligSel && doc.activeElement !== ligSel) {
        const lig = (Number.isInteger(state.opentype) ? state.opentype : 0) & 15;
        ligSel.value = [0, 1, 3, 15].includes(lig) ? String(lig) : "0";
        host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(ligSel);
      }
      const baseEl = byId("pages-insp-baseline");
      if (baseEl && doc.activeElement !== baseEl) {
        const halfPt = Number.isInteger(state.position) ? state.position : 0;
        baseEl.value = String(halfPt / 2);
      }
      const dcMod = host.__CONSORSOFFICE_DOC_DROP_CAP__;
      const pair = editor && runs && dcMod?.pairAt ? dcMod.pairAt({ editor, runs }) : null;
      const foundCap = dcMod?.capOf?.(pair?.cap);
      const dcChk = byId("pages-insp-dropcap");
      if (dcChk && doc.activeElement !== dcChk) dcChk.checked = Boolean(foundCap);
      const dcLines = byId("pages-insp-dropcap-lines");
      if (dcLines && doc.activeElement !== dcLines) dcLines.value = foundCap?.[1] || "3";
      const outChk = byId("pages-insp-outline");
      if (outChk && doc.activeElement !== outChk) outChk.checked = Boolean(state.toutline);
      const outCol = byId("pages-insp-outline-color");
      if (outCol && state.toutline && doc.activeElement !== outCol) outCol.value = `#${state.toutline}`;
      const shChk = byId("pages-insp-shadow");
      if (shChk && doc.activeElement !== shChk) shChk.checked = state.tshadow === true;
      const fillSel = byId("pages-insp-fill-mode");
      if (fillSel && doc.activeElement !== fillSel) {
        const spans = selectedRunElements();
        const mode = spans.some((s) => s.classList.contains("eo-text-img"))
          ? "image"
          : spans.some((s) => s.classList.contains("eo-text-grad"))
            ? "gradient"
            : "solid";
        if (mode !== "solid" || fillSel.value !== "image") {
          fillSel.value = mode;
          host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(fillSel);
          syncFillRows(mode);
        }
      }
    }

    function bindExtras() {
      byId("btn-pages-insp-setup")?.addEventListener("click", () => triggerCmd("layout-paper"));
      byId("btn-pages-insp-header")?.addEventListener("click", () => triggerCmd("mod-header"));
      byId("btn-pages-insp-footer")?.addEventListener("click", () => triggerCmd("mod-footer"));
      byId("pages-insp-fill-mode")?.addEventListener("change", (ev) => {
        const mode = ev.target.value;
        syncFillRows(mode);
        if (mode === "solid" || mode === "gradient") applyTextFillMode(mode);
      });
      for (const id of ["pages-insp-grad-start", "pages-insp-grad-end", "pages-insp-grad-angle"]) {
        byId(id)?.addEventListener("change", () => {
          if (byId("pages-insp-fill-mode")?.value === "gradient") applyTextFillMode("gradient");
        });
      }
      byId("btn-pages-insp-imgfill")?.addEventListener("click", () => byId("pages-insp-imgfill-file")?.click?.());
      byId("btn-pages-insp-imgfill-clear")?.addEventListener("click", () => {
        const sel = byId("pages-insp-fill-mode");
        if (sel) {
          sel.value = "solid";
          host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(sel);
        }
        applyTextFillMode("solid");
      });
      byId("pages-insp-imgfill-file")?.addEventListener("change", (ev) => {
        const file = ev.target.files?.[0];
        ev.target.value = "";
        if (!file) return;
        if (file.size > MAX_IMG_FILL_BYTES || !/^image\/(png|jpeg|webp)$/i.test(file.type || "")) {
          const fb = byId("status-command-feedback");
          if (fb) fb.textContent = "지원하지 않거나 너무 큰 이미지입니다";
          return;
        }
        if (typeof host.FileReader === "function") {
          const reader = new host.FileReader();
          reader.onload = () => {
            if (typeof reader.result === "string") applyTextFillMode("image", reader.result);
          };
          reader.readAsDataURL(file);
        }
      });
      const applyColumnsFromSidebar = () => {
        const editor = byId("doc-editor");
        const runs = deps.getDocRuns?.();
        const colsMod = host.__CONSORSOFFICE_DOC_WORD_COLUMNS__;
        if (!editor || !runs || !colsMod?.setColumns) return;
        const count = Math.max(1, Math.min(12, Math.round(Number(byId("pages-insp-cols")?.value) || 1)));
        const gapCm = Math.max(0, Math.min(8.8, Number(byId("pages-insp-col-gap")?.value) || 0));
        const gap = Math.round(gapCm * TWIPS_PER_CM);
        const cur = colsMod.columnsOf(editor);
        const sepEl = byId("pages-insp-col-sep");
        const sep = count > 1 ? Boolean(sepEl ? sepEl.checked : cur.sep) : false;
        colsMod.setColumns({ document: doc, editor, runs }, { count, gap, sep, narrow: count === 2 ? cur.narrow : "none" });
        syncInspectorValues();
      };
      byId("pages-insp-cols")?.addEventListener("change", applyColumnsFromSidebar);
      byId("pages-insp-col-gap")?.addEventListener("change", applyColumnsFromSidebar);
      byId("pages-insp-col-sep")?.addEventListener("change", applyColumnsFromSidebar);
      byId("btn-pages-insp-cols-dialog")?.addEventListener("click", () => {
        const editor = byId("doc-editor");
        const runs = deps.getDocRuns?.();
        if (editor && runs) host.__CONSORSOFFICE_DOC_WORD_COLUMNS__?.open?.({ document: doc, editor, runs });
      });
      byId("btn-pages-insp-tab-add")?.addEventListener("click", () => {
        const editor = byId("doc-editor");
        if (host.__CONSORSOFFICE_DOC_REVIEW_PANE__?.guardEditing?.(doc, editor)) return;
        const runs = deps.getDocRuns?.();
        const blocksMod = host.__CONSORSOFFICE_DOC_WORD_BLOCKS__;
        const targets = selectedBlocks().filter((b) => /^(P|H[1-6])$/.test(b.tagName));
        if (!editor || !runs || !blocksMod || targets.length === 0) return;
        const pos = Math.round(Number(byId("pages-insp-tab-pos")?.value) * TWIPS_PER_CM);
        if (!(pos >= 0 && pos <= 31680)) return;
        const rawAlign = String(byId("pages-insp-tab-align")?.value || "left");
        const align = ["left", "center", "right", "decimal"].includes(rawAlign) ? rawAlign : "left";
        const rawLeader = String(byId("pages-insp-tab-leader")?.value || "none");
        const leader = ["none", "dot", "hyphen", "underscore"].includes(rawLeader) ? rawLeader : "none";
        runs.withUndo?.(() => {
          for (const p of targets) {
            const cur = blocksMod.decodeTabs(p.dataset.eoTabs || "");
            if (cur.length >= 64 && !cur.some((s) => s.pos === pos)) continue;
            const next = [...cur.filter((s) => s.pos !== pos), { pos, align, leader }];
            p.dataset.eoTabs = blocksMod.encodeTabs(next);
          }
          host.__CONSORSOFFICE_DOC_WORD_TABS__?.refresh?.(editor, targets);
          return { changed: true };
        });
        syncInspectorValues();
      });
      byId("btn-pages-insp-tab-clear")?.addEventListener("click", () => {
        const editor = byId("doc-editor");
        if (host.__CONSORSOFFICE_DOC_REVIEW_PANE__?.guardEditing?.(doc, editor)) return;
        const runs = deps.getDocRuns?.();
        const targets = selectedBlocks().filter((b) => /^(P|H[1-6])$/.test(b.tagName));
        if (!editor || !runs || targets.length === 0) return;
        runs.withUndo?.(() => {
          let changed = false;
          for (const p of targets) {
            if (p.dataset.eoTabs) {
              delete p.dataset.eoTabs;
              changed = true;
            }
          }
          host.__CONSORSOFFICE_DOC_WORD_TABS__?.refresh?.(editor, targets);
          return { changed };
        });
        syncInspectorValues();
      });
      byId("btn-pages-insp-tab-dialog")?.addEventListener("click", () => {
        const editor = byId("doc-editor");
        const runs = deps.getDocRuns?.();
        if (editor && runs) host.__CONSORSOFFICE_DOC_WORD_COMMANDS__?.run?.("para-tabs", { module: "DOC", document: doc, editor, runs });
      });
      byId("pages-insp-caps")?.addEventListener("change", (ev) => {
        const fx = host.__CONSORSOFFICE_DOC_TEXT_FX__;
        const runs = deps.getDocRuns?.();
        if (!fx || !runs) return;
        const v = ev.target.value;
        const spec = v === "all" ? { allCaps: true } : v === "small" ? { smallCaps: true } : {};
        runs.applyPatch?.({ textfx: { mask: fx.maskOf(["smallcaps", "allcaps"]), value: fx.pack(spec) } });
        syncInspectorValues();
      });
      byId("pages-insp-ligatures")?.addEventListener("change", (ev) => {
        const runs = deps.getDocRuns?.();
        const val = Number(ev.target.value);
        if (runs && Number.isInteger(val) && val >= 0 && val <= 15) {
          runs.applyPatch?.({ opentype: { mask: 15, value: val } });
          syncInspectorValues();
        }
      });
      byId("pages-insp-baseline")?.addEventListener("change", (ev) => {
        const runs = deps.getDocRuns?.();
        const pt = Number(ev.target.value);
        if (!runs || !Number.isFinite(pt)) {
          syncMorePane();
          return;
        }
        const clamped = Math.max(-50, Math.min(50, Math.round(pt * 2) / 2));
        ev.target.value = String(clamped);
        runs.applyPatch?.({ position: Math.round(clamped * 2) });
        syncInspectorValues();
      });
      const applyDropCapFromSidebar = () => {
        const editor = byId("doc-editor");
        const runs = deps.getDocRuns?.();
        const dcMod = host.__CONSORSOFFICE_DOC_DROP_CAP__;
        if (!editor || !runs || !dcMod?.setCap) return;
        const on = Boolean(byId("pages-insp-dropcap")?.checked);
        const lines = Math.max(2, Math.min(10, Math.round(Number(byId("pages-insp-dropcap-lines")?.value) || 3)));
        dcMod.setCap({ document: doc, editor, runs }, on ? "drop" : "none", lines);
        syncInspectorValues();
      };
      byId("pages-insp-dropcap")?.addEventListener("change", applyDropCapFromSidebar);
      byId("pages-insp-dropcap-lines")?.addEventListener("change", () => {
        if (byId("pages-insp-dropcap")?.checked) applyDropCapFromSidebar();
      });
      const applyOutlineFromSidebar = () => {
        const runs = deps.getDocRuns?.();
        if (!runs) return;
        const on = Boolean(byId("pages-insp-outline")?.checked);
        const m = SAFE_HEX_RE.exec(byId("pages-insp-outline-color")?.value || "#000000");
        const hex = m ? m[1].toUpperCase() : "000000";
        runs.applyPatch?.({ toutline: on ? hex : null, toutlinew: on ? 4 : null });
        syncInspectorValues();
      };
      byId("pages-insp-outline")?.addEventListener("change", applyOutlineFromSidebar);
      byId("pages-insp-outline-color")?.addEventListener("change", () => {
        if (byId("pages-insp-outline")?.checked) applyOutlineFromSidebar();
      });
      byId("pages-insp-shadow")?.addEventListener("change", (ev) => {
        deps.getDocRuns?.()?.applyPatch?.({ tshadow: ev.target.checked ? true : null });
        syncInspectorValues();
      });
      byId("pages-doc-paper")?.addEventListener("change", (ev) => {
        const name = ev.target.value;
        applyDocSidebarPage((next, core) => {
          const preset = core.PRESETS.find(([n]) => n === name);
          if (!preset) return;
          const w = Math.round(preset[1] / HWPUNIT_PER_TWIP);
          const h = Math.round(preset[2] / HWPUNIT_PER_TWIP);
          const landscape = next.width > next.height;
          next.width = landscape ? h : w;
          next.height = landscape ? w : h;
        });
      });
      for (const btn of doc.querySelectorAll("[data-pages-orient]")) {
        btn.addEventListener("click", () => {
          const wantLandscape = btn.dataset.pagesOrient === "landscape";
          applyDocSidebarPage((next) => {
            const isLand = next.width > next.height;
            if (isLand !== wantLandscape) [next.width, next.height] = [next.height, next.width];
          });
        });
      }
      for (const [id, key] of DOC_MARGIN_FIELDS) {
        byId(id)?.addEventListener("change", (ev) => {
          const valCm = Number(ev.target.value);
          if (!Number.isFinite(valCm) || valCm < 0) {
            syncMarginSummary();
            return;
          }
          applyDocSidebarPage((next) => {
            next[key] = Math.round(valCm * TWIPS_PER_CM);
          });
        });
      }
      byId("pages-doc-header-chk")?.addEventListener("change", (ev) => setHeaderFooterEnabled("header", ev.target.checked));
      byId("pages-doc-footer-chk")?.addEventListener("change", (ev) => setHeaderFooterEnabled("footer", ev.target.checked));
      byId("pages-doc-facing-pages")?.addEventListener("change", (ev) => {
        const on = Boolean(ev.target.checked);
        applyDocSidebarPage((next) => { next.binding = on ? 1 : 0; });
      });
      byId("pages-doc-hyphenation")?.addEventListener("change", (ev) => {
        const on = Boolean(ev.target.checked);
        updateWordMeta((meta, editor) => {
          if (on) {
            const cur = meta.hyphenation || {};
            meta.hyphenation = {
              auto: true,
              caps: cur.caps !== false,
              ...(cur.zoneTwips ? { zoneTwips: cur.zoneTwips } : {}),
              ...(cur.limit ? { limit: cur.limit } : {}),
            };
            editor.dataset.eoHyphenation = "auto";
          } else {
            delete meta.hyphenation;
            delete editor.dataset.eoHyphenation;
          }
        });
        host.__CONSORSOFFICE_DOC_HYPHENATION__?.sync?.(byId("doc-editor"));
        host.__CONSORSOFFICE_DOC_PAGES__?.schedule?.();
      });
      for (const [id, key] of [
        ["pages-doc-note-kind", "kind"],
        ["pages-doc-note-format", "format"],
        ["pages-doc-note-numbering", "numbering"],
      ]) {
        byId(id)?.addEventListener("change", (ev) => {
          updateWordMeta((meta) => {
            const next = { ...(meta.pagesNotes || {}), [key]: ev.target.value };
            const isDefault = (next.kind || "footnote") === "footnote"
              && (next.format || "decimal") === "decimal"
              && (next.numbering || "continuous") === "continuous";
            if (isDefault) delete meta.pagesNotes;
            else meta.pagesNotes = next;
          });
        });
      }
      byId("btn-pages-doc-new-section")?.addEventListener("click", () => triggerCmd("section-break-next-page"));
      byId("pages-doc-sec-diff-first")?.addEventListener("change", (ev) => {
        const editor = byId("doc-editor");
        const runs = deps.getDocRuns?.();
        if (!editor) return;
        if (host.__CONSORSOFFICE_DOC_REVIEW_PANE__?.guardEditing?.(doc, editor)) {
          syncMarginSummary();
          return;
        }
        const on = Boolean(ev.target.checked);
        const run = () => {
          if (on) editor.dataset.eoFirstPage = "true";
          else {
            delete editor.dataset.eoFirstPage;
            for (const el of Array.from(editor.children || [])) {
              if (el.tagName === "SECTION" && (el.dataset?.eoHf === "firstHeader" || el.dataset?.eoHf === "firstFooter")) el.remove();
            }
          }
          return { changed: true };
        };
        if (runs?.withUndo) runs.withUndo(run);
        else run();
        (deps.getPageFrame?.() || host.__CONSORSOFFICE_DOC_PAGE_FRAME__)?.sync?.();
        syncMarginSummary();
      });
      byId("pages-doc-sec-even-odd")?.addEventListener("change", (ev) => {
        const editor = byId("doc-editor");
        const runs = deps.getDocRuns?.();
        if (!editor) return;
        if (host.__CONSORSOFFICE_DOC_REVIEW_PANE__?.guardEditing?.(doc, editor)) {
          syncMarginSummary();
          return;
        }
        const on = Boolean(ev.target.checked);
        const run = () => {
          if (on) editor.dataset.eoEvenOdd = "true";
          else {
            delete editor.dataset.eoEvenOdd;
            for (const el of Array.from(editor.children || [])) {
              if (el.tagName === "SECTION" && (el.dataset?.eoHf === "evenHeader" || el.dataset?.eoHf === "evenFooter")) el.remove();
            }
          }
          return { changed: true };
        };
        if (runs?.withUndo) runs.withUndo(run);
        else run();
        (deps.getPageFrame?.() || host.__CONSORSOFFICE_DOC_PAGE_FRAME__)?.sync?.();
        syncMarginSummary();
      });
      byId("pages-doc-sec-page-start")?.addEventListener("change", (ev) => {
        const raw = Number(ev.target.value);
        const n = Number.isFinite(raw) ? Math.max(0, Math.min(9999, Math.round(raw))) : 0;
        ev.target.value = String(n);
        if (!updateWordMeta((meta) => {
          if (n > 0) meta.pageStart = n;
          else delete meta.pageStart;
        })) return;
        (deps.getPageFrame?.() || host.__CONSORSOFFICE_DOC_PAGE_FRAME__)?.sync?.();
      });
    }

    return {
      syncMarginSummary,
      syncLayoutExtras,
      syncMorePane,
      applyTextFillMode,
      bindExtras,
    };
  }

  host.__CONSORSOFFICE_CREATE_PAGES_INSPECTOR_EXTRAS__ = createPagesInspectorExtras;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
