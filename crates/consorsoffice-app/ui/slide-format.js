(function (host) {
  "use strict";

  // Object formatting of the slide editor (PD-394): group and ungroup, rotate and flip, the "도형 서식"
  // dialog (fill, line, shadow, rotation) and the "단락" dialog (alignment, bullets and numbers, line and
  // paragraph spacing). Menu items reach it through `run(act)`; the layout follows the Korean office
  // suite's menus and dialogs, the controls come from the dialog kit.
  const groupApi = () => host.__CONSORSOFFICE_SLIDE_GROUP__;
  const FORMAT_KINDS = new Set(["textbox", "shape", "image"]);
  const TEXT_KINDS = new Set(["textbox", "shape"]);
  const ROTATE_STEP = 90;
  const MAX_FILL_PICTURE_BYTES = 32 * 1024 * 1024;

  function createSlideFormat(deps, canvas) {
    const { document, pushUndoSnapshot, getActiveSlideIndex } = deps;
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(document);
    const codec = host.__CONSORSOFFICE_SLIDE_CANVAS_CODEC__;
    const num = (id, fallback) => {
      const v = Number(kit.val(id));
      return Number.isFinite(v) && kit.val(id) !== "" ? v : fallback;
    };
    const say = (msg) => {
      const fb = document.getElementById("status-command-feedback");
      if (fb) fb.textContent = msg;
    };
    const selected = (kinds = FORMAT_KINDS) => canvas.getElements().filter((e) => canvas.getSelectedIds().includes(e.id) && kinds.has(e.kind));

    // ---- group, rotate, flip ---------------------------------------------------------------------

    function groupSelection() {
      const slide = canvas.currentSlide();
      const ids = canvas.getSelectedIds();
      if (ids.length < 2) return say("그룹으로 묶을 개체를 둘 이상 선택하세요");
      let gid = null;
      canvas.mutateWithUndo(() => {
        gid = groupApi().group(slide, ids);
        return gid !== null;
      });
      if (gid) canvas.setSelectedIds(groupApi().leavesOf(slide, gid));
      return gid;
    }

    // The groups the last 그룹 해제 dissolved, for 다시 그룹: the index of the slide (an undo step replaces the slide objects) and the
    // members of each group.
    let lastUngrouped = { slideIdx: -1, groups: [] };

    function ungroupSelection() {
      const slide = canvas.currentSlide();
      const ids = canvas.getSelectedIds();
      const dissolved = groupApi().dissolvable(slide, ids);
      let freed = [];
      canvas.mutateWithUndo(() => {
        freed = groupApi().ungroup(slide, ids);
        return freed.length > 0;
      });
      if (freed.length > 0) {
        lastUngrouped = { slideIdx: getActiveSlideIndex(), groups: dissolved };
        canvas.setSelectedIds(freed);
      }
      return freed;
    }

    // 다시 그룹: ties again the groups of the last 그룹 해제 that have an object in the selection.
    function regroupSelection() {
      const slide = canvas.currentSlide();
      const api = groupApi();
      const selectedIds = new Set(canvas.getSelectedIds());
      const pending = lastUngrouped.slideIdx === getActiveSlideIndex()
        ? lastUngrouped.groups.filter((units) => units.some((u) => api.leavesOf(slide, u).some((leaf) => selectedIds.has(leaf))))
        : [];
      const made = [];
      canvas.mutateWithUndo(() => {
        for (const units of pending) {
          const gid = api.regroup(slide, units);
          if (gid) made.push(gid);
        }
        return made.length > 0;
      });
      if (made.length === 0) return say("다시 그룹할 개체를 선택하세요");
      canvas.setSelectedIds(made.flatMap((gid) => api.leavesOf(slide, gid)));
      return made;
    }

    // Turns or flips everything selected about its common center, as one change.
    function transformSelection(change) {
      const els = selected();
      if (els.length === 0) return say("개체를 먼저 선택하세요");
      return canvas.mutateWithUndo(() => groupApi().transform(els, change));
    }

    // ---- 도형 서식 -------------------------------------------------------------------------------

    let pendingFillPicture = null;
    // PD-1107: the columns section applies with the shape dialog's own 확인, like the fill picture: the 열 dialog edits this pending copy.
    let pendingTextCols = null;
    let fmtTab = "fill";

    // PD-1107: the shape dialog follows the reference tabs (채우기 및 선 / 효과 / 크기 및 속성). The word processor opens the same dialog
    // for its text box and has no effects.
    function showFmtTab(tab) {
      const owner = document.getElementById("slide-fmt-dialog")?.dataset?.eoOwner;
      fmtTab = tab === "size" ? "size" : (tab === "effects" && owner !== "doc") ? "effects" : "fill";
      for (const btn of document.querySelectorAll("#slide-fmt-dialog [data-fmt-tab]")) {
        const active = btn.dataset.fmtTab === fmtTab;
        btn.classList.toggle("active", active);
        btn.setAttribute("aria-selected", active ? "true" : "false");
        btn.tabIndex = active ? 0 : -1;
      }
      for (const pane of document.querySelectorAll("#slide-fmt-dialog [data-fmt-pane]")) {
        pane.hidden = pane.dataset.fmtPane !== fmtTab;
      }
    }

    function syncTextColsSummary() {
      const summary = document.getElementById("slide-fmt-textcols-summary");
      if (!summary) return;
      if (!pendingTextCols) {
        summary.value = "";
        return;
      }
      const count = pendingTextCols.count;
      const label = count === 1 ? "한 열" : count + "열";
      const cm = host.__CONSORSOFFICE_SLIDE_TEXT_COLS__?.toCm?.(pendingTextCols.spacingCpt) ?? 0;
      summary.value = count === 1 ? label : label + ", " + cm + " cm";
    }

    function openTextColsDialog() {
      if (!pendingTextCols) return;
      host.__CONSORSOFFICE_SLIDE_TEXT_COLS__?.openDialog?.({
        count: pendingTextCols.count,
        spacingCpt: pendingTextCols.spacingCpt,
        onApply: (result) => {
          pendingTextCols = { count: result.count, spacingCpt: result.spacingCpt };
          syncTextColsSummary();
        },
      });
    }

    function syncFillRows() {
      const mode = kit.val("slide-fmt-fill-mode");
      const gradRow = document.getElementById("slide-fmt-grad-row");
      const picRow = document.getElementById("slide-fmt-pic-row");
      if (gradRow) gradRow.hidden = mode !== "gradient";
      if (picRow) picRow.hidden = mode !== "picture";
    }

    function openFormatShape() {
      const els = selected();
      const el = canvas.getSelectedElement();
      if (!el || els.length === 0) return say("개체를 먼저 선택하세요");
      const hex = (c, d) => "#" + codec.normalizeHex6(c, d).toLowerCase();
      const isShape = el.kind === "shape";
      const line = isShape ? { color: el.stroke, width: el.strokeWidthPt } : { color: el.outline?.color, width: el.outline?.widthPt };
      const hasLine = isShape ? Boolean(el.stroke) && el.strokeWidthPt > 0 : Boolean(el.outline);
      kit.note("slide-fmt-status", "");
      pendingFillPicture = el.fillExt?.kind === "picture" ? { ...el.fillExt } : null;
      const colsApi = host.__CONSORSOFFICE_SLIDE_TEXT_COLS__;
      pendingTextCols = TEXT_KINDS.has(el.kind)
        ? { count: el.textCols?.count ?? 1, spacingCpt: el.textCols?.spacingCpt ?? colsApi?.DEFAULT_SPACING_CPT ?? 3600 }
        : null;
      const colsSection = document.getElementById("slide-fmt-textcols-section");
      if (colsSection) colsSection.hidden = !TEXT_KINDS.has(el.kind);
      syncTextColsSummary();
      const fillMode = el.fillExt?.kind === "gradient" ? "gradient" : el.fillExt?.kind === "picture" ? "picture" : (el.fill ? "solid" : "none");
      kit.setSelect("slide-fmt-fill-mode", fillMode);
      kit.setVal("slide-fmt-fill", hex(el.fill, "2563EB"));
      kit.setVal("slide-fmt-grad-from", hex(el.fillExt?.from, "2563EB"));
      kit.setVal("slide-fmt-grad-to", hex(el.fillExt?.to, "7C3AED"));
      kit.setVal("slide-fmt-grad-angle", String(el.fillExt?.angleDeg ?? 45));
      syncFillRows();
      kit.setSelect("slide-fmt-line-mode", hasLine ? el.dash || "solid" : "none");
      kit.setVal("slide-fmt-line", hex(line.color, "1D4ED8"));
      kit.setVal("slide-fmt-line-w", String(line.width ?? (isShape ? 2 : 0.75)));
      const sh = el.shadow;
      kit.setChecked("slide-fmt-shadow", Boolean(sh));
      kit.setVal("slide-fmt-shadow-color", hex(sh?.color, "000000"));
      kit.setVal("slide-fmt-shadow-alpha", String(sh?.alphaPct ?? 40));
      kit.setVal("slide-fmt-shadow-blur", String(sh?.blurPt ?? 4));
      kit.setVal("slide-fmt-shadow-angle", String(sh?.angleDeg ?? 45));
      kit.setVal("slide-fmt-shadow-dist", String(sh?.distPt ?? 3));
      const sfx = el.shapeFx || {};
      kit.setChecked("slide-fmt-refl", Boolean(sfx.reflection));
      kit.setVal("slide-fmt-refl-alpha", String(sfx.reflection?.alphaPct ?? 50));
      kit.setVal("slide-fmt-refl-size", String(sfx.reflection?.sizePct ?? 40));
      kit.setVal("slide-fmt-refl-dist", String(sfx.reflection?.distPt ?? 0));
      kit.setChecked("slide-fmt-glow", Boolean(sfx.glow));
      kit.setVal("slide-fmt-glow-color", hex(sfx.glow?.color, "FFC000"));
      kit.setVal("slide-fmt-glow-radius", String(sfx.glow?.radiusPt ?? 8));
      kit.setVal("slide-fmt-glow-alpha", String(sfx.glow?.alphaPct ?? 60));
      kit.setVal("slide-fmt-soft-edge", String(sfx.softEdgePt ?? 0));
      kit.setSelect("slide-fmt-bevel", sfx.bevelPreset || "");
      kit.setVal("slide-fmt-bevel-pt", String(sfx.bevelPt ?? 6));
      kit.setVal("slide-fmt-rot", String(Math.round(el.rot || 0)));
      kit.setChecked("slide-fmt-flip-h", Boolean(el.flipH));
      kit.setChecked("slide-fmt-flip-v", Boolean(el.flipV));
      const section = document.getElementById("slide-fmt-fill-section");
      if (section) section.hidden = el.kind === "image";
      delete document.getElementById("slide-fmt-dialog")?.dataset?.eoOwner;
      kit.openDialog("slide-fmt-dialog");
      showFmtTab("fill");
      document.getElementById("btn-slide-fmt-ok")?.focus?.();
    }

    function shapePatch(el) {
      const hex = (id, d) => codec.normalizeHex6(kit.val(id), d);
      const patch = {};
      if (TEXT_KINDS.has(el.kind)) {
        const fmode = kit.val("slide-fmt-fill-mode");
        if (fmode === "gradient") {
          patch.fill = "";
          patch.fillExt = { kind: "gradient", from: hex("slide-fmt-grad-from", "2563EB"), to: hex("slide-fmt-grad-to", "7C3AED"), angleDeg: ((Math.round(num("slide-fmt-grad-angle", 45)) % 360) + 360) % 360 };
        } else if (fmode === "picture" && pendingFillPicture) {
          patch.fill = "";
          patch.fillExt = { ...pendingFillPicture };
        } else {
          patch.fillExt = undefined;
          patch.fill = fmode === "none" ? "" : hex("slide-fmt-fill", "2563EB");
        }
      }
      const mode = kit.val("slide-fmt-line-mode");
      const width = Math.min(24, Math.max(0, num("slide-fmt-line-w", 0.75)));
      patch.dash = mode === "dash" || mode === "dot" ? mode : "solid";
      if (el.kind === "shape") {
        patch.stroke = mode === "none" ? "" : hex("slide-fmt-line", "1D4ED8");
        patch.strokeWidthPt = width;
      } else {
        patch.outline = mode === "none" ? undefined : { color: hex("slide-fmt-line", "000000"), widthPt: width };
      }
      patch.shadow = kit.checked("slide-fmt-shadow") ? {
        color: hex("slide-fmt-shadow-color", "000000"), alphaPct: num("slide-fmt-shadow-alpha", 40), blurPt: num("slide-fmt-shadow-blur", 4),
        angleDeg: num("slide-fmt-shadow-angle", 45), distPt: num("slide-fmt-shadow-dist", 3),
      } : undefined;
      const sfx = {};
      if (kit.checked("slide-fmt-refl")) {
        sfx.reflection = { alphaPct: num("slide-fmt-refl-alpha", 50), sizePct: num("slide-fmt-refl-size", 40), distPt: num("slide-fmt-refl-dist", 0) };
      }
      if (kit.checked("slide-fmt-glow")) {
        sfx.glow = { color: hex("slide-fmt-glow-color", "FFC000"), radiusPt: num("slide-fmt-glow-radius", 8), alphaPct: num("slide-fmt-glow-alpha", 60) };
      }
      const se = num("slide-fmt-soft-edge", 0);
      if (se > 0) sfx.softEdgePt = se;
      const bevel = kit.val("slide-fmt-bevel");
      if (bevel) {
        sfx.bevelPreset = bevel;
        sfx.bevelPt = num("slide-fmt-bevel-pt", 6);
      }
      patch.shapeFx = Object.keys(sfx).length > 0 ? sfx : undefined;
      if (TEXT_KINDS.has(el.kind) && pendingTextCols) {
        patch.textCols = pendingTextCols.count <= 1 ? null : { count: pendingTextCols.count, spacingCpt: pendingTextCols.spacingCpt };
      }
      patch.rot = num("slide-fmt-rot", 0);
      patch.flipH = kit.checked("slide-fmt-flip-h");
      patch.flipV = kit.checked("slide-fmt-flip-v");
      return patch;
    }

    // The word processor window opens this dialog for its text box (`doc-text-box-format.js`) and applies it itself.
    const dialogOwner = () => document.getElementById("slide-fmt-dialog")?.dataset?.eoOwner;

    function applyFormatShape() {
      if (dialogOwner() === "doc") return;
      const els = selected();
      kit.closeDialog("slide-fmt-dialog");
      if (els.length === 0) return;
      pushUndoSnapshot(false);
      for (const el of els) canvas.updateElement(el.id, shapePatch(el), { recordUndo: false });
      pendingTextCols = null;
    }

    // ---- 단락 ------------------------------------------------------------------------------------

    function syncParaAlignButtons() {
      const value = kit.val("slide-para-align") || "left";
      for (const btn of document.querySelectorAll("#slide-para-dialog [data-para-align]")) {
        btn.setAttribute("aria-pressed", String(btn.dataset.paraAlign === value));
      }
    }

    function openParagraph() {
      const els = selected(TEXT_KINDS);
      const el = els.find((e) => e.id === canvas.getSelectedElement()?.id) || els[0];
      if (!el) return say("텍스트 상자나 도형을 먼저 선택하세요");
      const pIdx = Number.isInteger(el._eoParaIdx) ? el._eoParaIdx : -1;
      const richPara = pIdx >= 0 && el.paragraphs?.[pIdx] ? el.paragraphs[pIdx] : null;
      const fallbackPara = !richPara && Array.isArray(el.paragraphs) && el.paragraphs.length > 0 ? el.paragraphs[0] : null;
      const activePara = richPara || fallbackPara || {};
      const para = activePara.para || el.para || {};
      kit.note("slide-para-status", "");
      kit.setSelect("slide-para-align", para.justify ? "justify" : activePara.align || el.align || "left");
      kit.setSelect("slide-para-bullet", para.bullet?.kind === "char" ? para.bullet.char : "");
      kit.setSelect("slide-para-number", para.bullet?.kind === "number" ? para.bullet.style : "");
      kit.setSelect("slide-para-line-mode", "multiple");
      kit.setVal("slide-para-line", String((para.lineSpacingPct || 100) / 100));
      kit.setVal("slide-para-before", String(para.spaceBeforePt || 0));
      kit.setVal("slide-para-after", String(para.spaceAfterPt || 0));
      const pLvl = richPara ? richPara.level || 0 : (fallbackPara?.level || 0);
      kit.setSelect("slide-para-level", String(pLvl));
      kit.setSelect("slide-para-target", pIdx >= 0 ? String(pIdx) : "all");
      const tSel = document.getElementById("slide-para-target");
      if (tSel) {
        const lines = String(el.text ?? "").split("\n");
        kit.fillOptions("slide-para-target", [["all", "개체 전체"], ...lines.map((_, i) => [String(i), (i + 1) + "번 문단"])]);
        kit.setSelect("slide-para-target", pIdx >= 0 && pIdx < lines.length ? String(pIdx) : "all");
      }
      kit.openDialog("slide-para-dialog");
      syncParaAlignButtons();
      document.getElementById("btn-slide-para-ok")?.focus?.();
    }

    function paragraphPatch() {
      const align = kit.val("slide-para-align");
      const number = kit.val("slide-para-number"), char = kit.val("slide-para-bullet");
      const lines = Math.min(5, Math.max(0.5, num("slide-para-line", 1)));
      const bullet = number ? { kind: "number", style: number } : char ? { kind: "char", char } : undefined;
      const level = Math.min(4, Math.max(0, Math.round(num("slide-para-level", 0))));
      return {
        align: align === "justify" ? "left" : align,
        level,
        para: {
          justify: align === "justify", bullet, lineSpacingPct: Math.round(lines * 100),
          spaceBeforePt: Math.max(0, num("slide-para-before", 0)), spaceAfterPt: Math.max(0, num("slide-para-after", 0)),
        },
      };
    }

    function applyParagraph() {
      const els = selected(TEXT_KINDS);
      kit.closeDialog("slide-para-dialog");
      if (els.length === 0) return;
      const patch = paragraphPatch();
      const targetVal = kit.val("slide-para-target");
      const targetIdx = targetVal !== "" && targetVal !== "all" ? Number(targetVal) : -1;
      const parity = host.__CONSORSOFFICE_SLIDE_PARITY__;
      pushUndoSnapshot(false);
      for (const el of els) {
        if ((targetIdx >= 0 || patch.level > 0 || Array.isArray(el.paragraphs)) && parity?.applyParaPatchToElement) {
          const rich = parity.applyParaPatchToElement(el, targetIdx, patch);
          canvas.updateElement(el.id, targetIdx >= 0 ? rich : { align: patch.align, para: patch.para, ...rich }, { recordUndo: false });
        } else {
          canvas.updateElement(el.id, { align: patch.align, para: patch.para }, { recordUndo: false });
        }
      }
    }

    // ---- menu entry ------------------------------------------------------------------------------

    const ACTS = {
      group: groupSelection,
      ungroup: ungroupSelection,
      regroup: regroupSelection,
      "rotate-right": () => transformSelection({ angle: ROTATE_STEP }),
      "rotate-left": () => transformSelection({ angle: -ROTATE_STEP }),
      "flip-h": () => transformSelection({ flipH: true }),
      "flip-v": () => transformSelection({ flipV: true }),
      "format-shape": openFormatShape,
      "format-para": openParagraph,
    };

    // Runs a menu act of this module; false when the act is not one of its own.
    function run(act) {
      const fn = Object.hasOwn(ACTS, act) ? ACTS[act] : null;
      if (!fn) return false;
      fn();
      return true;
    }

    function bind() {
      const lazy = host.__CONSORSOFFICE_DIALOG_LAZY__;
      const whenHydrated = (id, fn) => {
        if (lazy?.onHydrate) lazy.onHydrate(id, fn, document);
        else fn();
      };
      document.getElementById("slide-fmt-fill-pic")?.addEventListener("change", async (ev) => {
        const input = ev.target;
        const file = input?.files?.[0];
        if (!file) return;
        try {
          if (typeof file.size === "number" && file.size > MAX_FILL_PICTURE_BYTES) return kit.note("slide-fmt-status", "그림은 32 MiB까지 넣을 수 있습니다.");
          const utils = host.__CONSORSOFFICE_SHEET_UTILS__;
          const bytes = new Uint8Array(await file.arrayBuffer());
          if (bytes.length === 0 || bytes.length > MAX_FILL_PICTURE_BYTES) return kit.note("slide-fmt-status", "그림은 32 MiB까지 넣을 수 있습니다.");
          const header = codec.parseImageHeader?.(bytes);
          if (!header || !utils?.registerDocImage) return kit.note("slide-fmt-status", "PNG 또는 JPEG 그림만 선택할 수 있습니다.");
          const area = utils.imageAreaProblem?.(header) || "";
          if (area) return kit.note("slide-fmt-status", area);
          pendingFillPicture = { kind: "picture", imageId: utils.registerDocImage(utils.bytesToBase64(bytes), header.format), mime: header.format === "jpg" ? "image/jpeg" : "image/png" };
          const nameEl = document.getElementById("slide-fmt-fill-pic-name");
          if (nameEl) nameEl.textContent = file.name;
          kit.note("slide-fmt-status", "채우기 그림 선택됨: " + file.name);
        } catch {
          kit.note("slide-fmt-status", "그림 파일을 읽지 못했습니다.");
        } finally {
          if (input) input.value = "";
        }
      });
      whenHydrated("slide-fmt-dialog", () => {
        kit.bindColors(["slide-fmt-fill", "slide-fmt-grad-from", "slide-fmt-grad-to", "slide-fmt-line", "slide-fmt-shadow-color", "slide-fmt-glow-color"]);
        const fmtTabs = [...document.querySelectorAll("#slide-fmt-dialog [data-fmt-tab]")];
        for (const tab of fmtTabs) {
          tab.addEventListener("click", () => showFmtTab(tab.dataset.fmtTab));
          tab.addEventListener("keydown", (ev) => {
            if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(ev.key)) return;
            const visible = fmtTabs.filter((b) => !b.disabled && b.offsetParent !== null);
            if (visible.length === 0) return;
            ev.preventDefault();
            const cur = visible.indexOf(tab);
            const nextIdx = ev.key === "Home" ? 0
              : ev.key === "End" ? visible.length - 1
              : (cur + (ev.key === "ArrowRight" ? 1 : -1) + visible.length) % visible.length;
            const nextTab = visible[nextIdx];
            if (!nextTab) return;
            showFmtTab(nextTab.dataset.fmtTab);
            nextTab.focus();
          });
        }
        document.getElementById("slide-fmt-fill-mode")?.addEventListener("change", syncFillRows);
        document.getElementById("btn-slide-fmt-fill-pic")?.addEventListener("click", () => {
          document.getElementById("slide-fmt-fill-pic")?.click();
        });
        document.getElementById("btn-slide-fmt-ok")?.addEventListener("click", applyFormatShape);
        document.getElementById("btn-slide-fmt-textcols-edit")?.addEventListener("click", openTextColsDialog);
        document.getElementById("slide-fmt-dialog")?.querySelectorAll?.("[data-dialog-close]").forEach((btn) => btn.addEventListener("click", () => kit.closeDialog("slide-fmt-dialog")));
      });
      whenHydrated("slide-para-dialog", () => {
        for (const btn of document.querySelectorAll("#slide-para-dialog [data-para-align]")) {
          btn.addEventListener("click", () => {
            kit.setSelect("slide-para-align", btn.dataset.paraAlign || "left");
            syncParaAlignButtons();
          });
        }
        document.getElementById("slide-para-align")?.addEventListener("change", syncParaAlignButtons);
        const bulletSel = document.getElementById("slide-para-bullet");
        const numberSel = document.getElementById("slide-para-number");
        const syncCustom = (el) => host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(el);
        bulletSel?.addEventListener("change", () => {
          if (!bulletSel.value || !numberSel) return;
          numberSel.value = "";
          syncCustom(numberSel);
        });
        numberSel?.addEventListener("change", () => {
          if (!numberSel.value || !bulletSel) return;
          bulletSel.value = "";
          syncCustom(bulletSel);
        });
        document.getElementById("slide-para-line-mode")?.addEventListener("change", () => {
          const mode = kit.val("slide-para-line-mode");
          if (mode === "1" || mode === "1.5" || mode === "2") kit.setVal("slide-para-line", mode);
        });
        document.getElementById("btn-slide-para-ok")?.addEventListener("click", applyParagraph);
        document.getElementById("slide-para-dialog")?.querySelectorAll?.("[data-dialog-close]").forEach((btn) => btn.addEventListener("click", () => kit.closeDialog("slide-para-dialog")));
      });
    }

    return { bind, run, groupSelection, ungroupSelection, regroupSelection, transformSelection, openFormatShape, openParagraph, closeAll: () => { lastUngrouped = { slideIdx: -1, groups: [] }; pendingFillPicture = null; pendingTextCols = null; ["slide-fmt-dialog", "slide-para-dialog"].forEach((id) => kit.closeDialog(id)); } };
  }

  host.__CONSORSOFFICE_CREATE_SLIDE_FORMAT__ = createSlideFormat;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
