// Clean-room formatting toolbar for the slide editor (`#slide-style-bar`, PD-493):
// Chrome controls mirroring `#doc-style-bar`, synced bidirectionally with selected slide text objects.

(function (host) {
  "use strict";

  const TEXT_KINDS = new Set(["textbox", "shape"]);
  const SIZE_STEPS = Object.freeze([8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 40, 44, 48, 54, 60, 66, 72, 80, 88, 96]);
  const DEFAULT_COLOR = Object.freeze({ textbox: "1F2937", shape: "FFFFFF" });

  function cleanFace(raw) {
    const face = String(raw ?? "").replace(/[\u0000-\u001f\u007f-\u009f<>"&]/g, "").trim();
    return face ? [...face].slice(0, 64).join("") : "";
  }

  function cleanHex6(raw, fallback) {
    const hex = host.__CONSORSOFFICE_SLIDE_FX__?.hex6;
    if (hex) return hex(raw, fallback);
    const clean = String(raw ?? "").trim().replace(/^#/, "");
    return /^[0-9A-Fa-f]{6}$/.test(clean) ? clean.toUpperCase() : fallback;
  }

  function clampPt(v) {
    const n = Number.parseFloat(v);
    if (!Number.isFinite(n)) return null;
    return Math.max(8, Math.min(96, Math.round(n * 2) / 2));
  }

  function nextStepSize(current, dir) {
    const cur = Number.isFinite(Number(current)) ? Number(current) : 18;
    if (dir > 0) {
      const hit = SIZE_STEPS.find((s) => s > cur + 0.01);
      return hit ?? 96;
    }
    for (let i = SIZE_STEPS.length - 1; i >= 0; i -= 1) {
      if (SIZE_STEPS[i] < cur - 0.01) return SIZE_STEPS[i];
    }
    return 8;
  }

  function hasElementBullet(el) {
    if (el?.para?.bullet) return true;
    return Array.isArray(el?.paragraphs) && el.paragraphs.some((p) => Boolean(p?.para?.bullet));
  }

  function createSlideStyleBar(deps, canvas) {
    const { document, pushUndoSnapshot, noteActivity } = deps;
    const $ = (id) => document.getElementById(id);
    const say = (text) => {
      const fb = $("status-command-feedback");
      if (fb) fb.textContent = text;
    };
    let bound = false;
    let miniRoot = null;

    function slideOption(name, fallback) {
      const value = host.__CONSORSOFFICE_OFFICE_OPTIONS__?.[name]?.();
      return value === undefined ? fallback : value === true;
    }

    function hasOpenModal() {
      const docked = host.__CONSORSOFFICE_DOCKED_PANELS__;
      if (docked?.hasForegroundModal) return docked.hasForegroundModal(document);
      return Array.from(document.querySelectorAll?.("dialog") || []).some((dlg) => dlg.open);
    }

    function hasText(el) {
      if (String(el?.text ?? "").trim() !== "") return true;
      return Array.isArray(el?.paragraphs) && el.paragraphs.some(
        (p) => String(p?.text ?? "").trim() !== "" || (Array.isArray(p?.runs) && p.runs.some((r) => String(r?.text ?? "").trim() !== "")),
      );
    }

    function miniSeparator() {
      const sep = document.createElement("span");
      sep.className = "eo-doc-mini-sep";
      sep.setAttribute("role", "separator");
      sep.setAttribute("aria-orientation", "vertical");
      return sep;
    }

    function miniButton(attrs, label, icon, title, onClick, pressed = false, id = "") {
      const btn = document.createElement("button");
      btn.type = "button";
      if (id) btn.id = id;
      btn.className = "eo-glyph-btn";
      for (const [key, value] of Object.entries(attrs)) btn.dataset[key] = value;
      btn.dataset.icon = icon;
      btn.setAttribute("title", title);
      btn.setAttribute("aria-label", label);
      if (pressed) btn.setAttribute("aria-pressed", "false");
      btn.addEventListener("mousedown", (ev) => ev.preventDefault?.());
      btn.addEventListener("click", (ev) => {
        ev.preventDefault?.();
        ev.stopPropagation?.();
        onClick();
      });
      return btn;
    }

    function ensureMini() {
      if (miniRoot) return miniRoot;
      const body = document?.body;
      if (!body || typeof document.createElement !== "function") return null;
      miniRoot = document.createElement("div");
      miniRoot.id = "slide-mini-toolbar";
      miniRoot.className = "eo-sheet-mini-toolbar eo-slide-mini-toolbar";
      miniRoot.setAttribute("role", "toolbar");
      miniRoot.setAttribute("aria-label", "선택 영역 미니 도구 모음");
      miniRoot.hidden = true;
      for (const [prop, label, icon, title] of [
        ["bold", "굵게", "bold", "굵게 (Ctrl+B)"],
        ["italic", "기울임꼴", "italic", "기울임꼴 (Ctrl+I)"],
        ["underline", "밑줄", "underline", "밑줄 (Ctrl+U)"],
        ["strike", "취소선", "strikethrough", "취소선"],
      ]) {
        miniRoot.appendChild(miniButton({ eoSlideMiniFormat: prop }, label, icon, title, () => applyFormatProp(prop, label), true, "btn-slide-mini-" + prop));
      }
      miniRoot.appendChild(miniSeparator());
      miniRoot.appendChild(miniButton({ eoSlideMiniAct: "font-grow" }, "글꼴 크기 크게", "font-increase", "글꼴 크기 크게", () => stepFontSizeBy(1), false, "btn-slide-mini-font-grow"));
      miniRoot.appendChild(miniButton({ eoSlideMiniAct: "font-shrink" }, "글꼴 크기 작게", "font-decrease", "글꼴 크기 작게", () => stepFontSizeBy(-1), false, "btn-slide-mini-font-shrink"));
      miniRoot.appendChild(miniSeparator());
      const colorHost = document.createElement("div");
      colorHost.className = "sb-color-host eo-sheet-mini-color";
      const colorApply = document.createElement("button");
      colorApply.type = "button";
      colorApply.id = "btn-slide-mini-textcolor";
      colorApply.className = "eo-glyph-btn eo-sheet-mini-color-apply";
      colorApply.dataset.eoSlideMiniColorApply = "true";
      colorApply.dataset.icon = "text-color";
      colorApply.setAttribute("title", "글꼴 색");
      colorApply.setAttribute("aria-label", "글꼴 색 적용");
      colorApply.style.setProperty("--bar-color", "#" + DEFAULT_COLOR.textbox.toLowerCase());
      const colorToggle = document.createElement("button");
      colorToggle.type = "button";
      colorToggle.id = "slide-mini-textcolor-toggle";
      colorToggle.className = "sb-color-arrow";
      colorToggle.setAttribute("data-color-toggle", "");
      colorToggle.setAttribute("aria-haspopup", "true");
      colorToggle.setAttribute("aria-expanded", "false");
      colorToggle.setAttribute("title", "글꼴 색 선택");
      colorToggle.setAttribute("aria-label", "글꼴 색 선택");
      const chevron = document.createElement("span");
      chevron.className = "eo-chevron";
      chevron.setAttribute("aria-hidden", "true");
      colorToggle.appendChild(chevron);
      const colorInput = document.createElement("input");
      colorInput.type = "color";
      colorInput.id = "slide-mini-textcolor-input";
      colorInput.value = "#" + DEFAULT_COLOR.textbox.toLowerCase();
      colorInput.tabIndex = -1;
      colorInput.setAttribute("aria-label", "글꼴 색 선택");
      const colorPalette = document.createElement("div");
      colorPalette.id = "slide-mini-textcolor-palette";
      colorPalette.className = "sb-hl-palette";
      colorPalette.hidden = true;
      colorHost.appendChild(colorApply);
      colorHost.appendChild(colorToggle);
      colorHost.appendChild(colorInput);
      colorHost.appendChild(colorPalette);
      colorApply.addEventListener("mousedown", (ev) => ev.preventDefault?.());
      colorApply.addEventListener("click", (ev) => {
        ev.preventDefault?.();
        ev.stopPropagation?.();
        applyColor(colorInput.value || "#1F2937");
      });
      host.__CONSORSOFFICE_COLOR_PICKER__?.setupColorPicker(colorHost, (picked) => {
        if (!picked) return;
        colorInput.value = picked;
        applyColor(picked);
      });
      miniRoot.appendChild(colorHost);
      miniRoot.appendChild(miniSeparator());
      for (const [align, label, icon] of [
        ["left", "왼쪽 맞춤", "align-left"],
        ["center", "가운데 맞춤", "align-center"],
        ["right", "오른쪽 맞춤", "align-right"],
      ]) {
        miniRoot.appendChild(miniButton({ eoSlideMiniAlign: align }, label, icon, label, () => applyAlignProp(align, label), true, "btn-slide-mini-align-" + align));
      }
      miniRoot.appendChild(miniButton({ eoSlideMiniAct: "bullet" }, "글머리 기호", "list-bullet", "글머리 기호", () => toggleBulletProp(), true, "btn-slide-mini-bullet"));
      body.appendChild(miniRoot);
      host.__CONSORSOFFICE_ICONS__?.applyIcons?.(document, miniRoot);
      return miniRoot;
    }

    function syncMini(primary) {
      const mini = ensureMini();
      if (!mini) return;
      const paneVisible = $("pane-slide") ? !$("pane-slide").hidden : true;
      const ae = document?.activeElement;
      const editing = Boolean(ae && (ae.isContentEditable || ae.getAttribute?.("contenteditable") === "plaintext-only" || ae.tagName === "INPUT" || ae.tagName === "TEXTAREA" || ae.closest?.("#slide-title-zone, #slide-lower-zone")));
      const show = Boolean(primary) && hasText(primary) && paneVisible && !hasOpenModal() && !editing && slideOption("slideMiniToolbar", true);
      mini.hidden = !show;
      if (!show) return;
      for (const btn of Array.from(mini.querySelectorAll?.("[data-eo-slide-mini-format]") || [])) {
        const prop = btn.dataset.eoSlideMiniFormat;
        let pressed = Boolean(primary[prop]);
        if (prop === "strike" && !pressed) {
          pressed = Array.isArray(primary.paragraphs) && primary.paragraphs.some((p) => (p.runs || []).some((r) => r.strike === true));
        }
        btn.setAttribute("aria-pressed", String(pressed));
      }
      const align = primary.para?.justify ? "left" : (primary.align || "left");
      for (const btn of Array.from(mini.querySelectorAll?.("[data-eo-slide-mini-align]") || [])) {
        btn.setAttribute("aria-pressed", String(btn.dataset.eoSlideMiniAlign === align));
      }
      mini.querySelector?.('[data-eo-slide-mini-act="bullet"]')?.setAttribute("aria-pressed", String(hasElementBullet(primary)));
      const colorHex = cleanHex6(primary.color, DEFAULT_COLOR[primary.kind] || "1F2937");
      const colorApply = $("btn-slide-mini-textcolor");
      const colorInput = $("slide-mini-textcolor-input");
      if (colorApply) colorApply.style.setProperty("--bar-color", "#" + colorHex);
      if (colorInput && document.activeElement !== colorInput) colorInput.value = "#" + colorHex.toLowerCase();
      const hostEl = document.querySelector?.(`.slide-el[data-element-id="${String(primary.id).replace(/["\\]/g, "\\$&")}"]`);
      const rect = hostEl?.getBoundingClientRect?.() || { left: 0, top: 0, right: 240, bottom: 120 };
      const vw = host.innerWidth || document.documentElement?.clientWidth || 1200;
      const vh = host.innerHeight || document.documentElement?.clientHeight || 800;
      const width = mini.offsetWidth || 360;
      let left = rect.right - width;
      let top = rect.bottom + 6;
      if (left < 4) left = 4;
      if (left + width > vw - 4) left = Math.max(4, vw - width - 4);
      if (top + 36 > vh - 4) top = Math.max(4, rect.top - 40);
      mini.style.left = left + "px";
      mini.style.top = top + "px";
    }

    function applyFormatProp(prop, label) {
      return applyMutation((el, primary) => {
        const nextVal = !Boolean(primary[prop]);
        const patch = { [prop]: nextVal };
        const paragraphs = applyRunDefaults(el, { [prop]: nextVal });
        if (paragraphs) patch.paragraphs = paragraphs;
        return patch;
      }, label);
    }

    function selectedTargets() {
      if (!canvas) return [];
      const ids = canvas.getSelectedIds?.();
      const all = canvas.getElements?.() || [];
      if (ids && ids.size > 0) {
        return all.filter((e) => ids.has(e.id) && TEXT_KINDS.has(e.kind));
      }
      const one = canvas.getSelectedElement?.();
      return one && TEXT_KINDS.has(one.kind) ? [one] : [];
    }

    function ensureFontOption(selectEl, face) {
      if (!selectEl || !face) return;
      const options = Array.from(selectEl.options || []);
      if (options.some((o) => o.value === face)) return;
      const opt = document.createElement("option");
      opt.value = face;
      opt.textContent = face;
      selectEl.appendChild(opt);
    }

    function setPressed(id, on) {
      const btn = $(id);
      if (btn) btn.setAttribute("aria-pressed", on ? "true" : "false");
    }

    function sync() {
      const bar = $("slide-style-bar");
      if (!bar) return;
      const targets = selectedTargets();
      const primary = targets[0] || null;
      const fontSel = $("slide-font-select");
      const sizeInp = $("slide-font-size-input");
      const colorInp = $("slide-textcolor-input");
      const colorBtn = $("btn-slide-style-textcolor");

      if (!primary) {
        if (fontSel) {
          fontSel.value = "맑은 고딕";
          host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(fontSel);
        }
        if (sizeInp && document.activeElement !== sizeInp) sizeInp.value = "18";
        setPressed("btn-slide-style-bold", false);
        setPressed("btn-slide-style-italic", false);
        setPressed("btn-slide-style-underline", false);
        setPressed("btn-slide-align-left", false);
        setPressed("btn-slide-align-center", false);
        setPressed("btn-slide-align-right", false);
        setPressed("btn-slide-bullet", false);
        if (colorBtn) colorBtn.style.borderBottomColor = "";
        syncMini(null);
        return;
      }

      const face = cleanFace(primary.font || primary.eastFont) || "맑은 고딕";
      if (fontSel) {
        ensureFontOption(fontSel, face);
        if (fontSel.value !== face) fontSel.value = face;
        host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(fontSel);
      }
      if (sizeInp && document.activeElement !== sizeInp) {
        sizeInp.value = String(primary.fontSizePt || 18);
      }
      setPressed("btn-slide-style-bold", Boolean(primary.bold));
      setPressed("btn-slide-style-italic", Boolean(primary.italic));
      setPressed("btn-slide-style-underline", Boolean(primary.underline));

      const align = primary.para?.justify ? "left" : (primary.align || "left");
      setPressed("btn-slide-align-left", align === "left");
      setPressed("btn-slide-align-center", align === "center");
      setPressed("btn-slide-align-right", align === "right");
      setPressed("btn-slide-bullet", hasElementBullet(primary));

      const colorHex = cleanHex6(primary.color, DEFAULT_COLOR[primary.kind] || "1F2937");
      if (colorBtn) colorBtn.style.borderBottomColor = "#" + colorHex;
      if (colorInp && document.activeElement !== colorInp) colorInp.value = "#" + colorHex.toLowerCase();
      syncMini(primary);
    }

    function applyRunDefaults(el, charPatch) {
      if (!Array.isArray(el.paragraphs) || el.paragraphs.length === 0) return null;
      return el.paragraphs.map((p) => ({
        ...p,
        runs: Array.isArray(p.runs) ? p.runs.map((r) => ({ ...r, ...charPatch })) : p.runs,
      }));
    }

    function applyMutation(buildPatch, feedbackLabel) {
      const targets = selectedTargets();
      if (targets.length === 0) {
        say("텍스트 상자나 도형을 선택하세요.");
        return false;
      }
      pushUndoSnapshot?.(false);
      for (const el of targets) {
        const patch = buildPatch(el, targets[0]);
        if (patch) canvas.updateElement(el.id, patch, { recordUndo: false });
      }
      noteActivity?.();
      sync();
      if (feedbackLabel) say(feedbackLabel);
      return true;
    }

    function applyColor(rawHex) {
      const color = cleanHex6(rawHex, "1F2937");
      return applyMutation(
        (el) => {
          const patch = { color };
          const paragraphs = applyRunDefaults(el, { color });
          if (paragraphs) patch.paragraphs = paragraphs;
          return patch;
        },
        "글꼴 색 적용"
      );
    }

    function applyAlignProp(align, label) {
      return applyMutation((el) => {
        const patch = { align };
        if (el.para) {
          const nextPara = { ...el.para };
          delete nextPara.justify;
          patch.para = Object.keys(nextPara).length > 0 ? nextPara : undefined;
        }
        if (Array.isArray(el.paragraphs) && el.paragraphs.length > 0) {
          patch.paragraphs = el.paragraphs.map((p) => {
            const nextP = { ...p, align };
            if (nextP.para?.justify) {
              const np = { ...nextP.para };
              delete np.justify;
              nextP.para = np;
            }
            return nextP;
          });
        }
        return patch;
      }, label);
    }

    function toggleBulletProp() {
      return applyMutation((el, primary) => {
        const nextOn = !hasElementBullet(primary);
        const nextPara = { ...(el.para || {}) };
        if (nextOn) nextPara.bullet = { kind: "char", char: "•" };
        else delete nextPara.bullet;
        const patch = { para: Object.keys(nextPara).length > 0 ? nextPara : undefined };
        if (Array.isArray(el.paragraphs) && el.paragraphs.length > 0) {
          patch.paragraphs = el.paragraphs.map((p) => {
            const pPara = { ...(p.para || {}) };
            if (nextOn) pPara.bullet = { kind: "char", char: "•" };
            else delete pPara.bullet;
            if (Object.keys(pPara).length > 0) return { ...p, para: pPara };
            const nextP = { ...p };
            delete nextP.para;
            return nextP;
          });
        }
        return patch;
      }, "글머리 기호");
    }

    function applyFontSizePt(pt) {
      const targets = selectedTargets();
      const unchanged =
        targets.length > 0 &&
        targets.every(
          (el) =>
            Number(el.fontSizePt || 18) === pt &&
            (!Array.isArray(el.paragraphs) ||
              el.paragraphs.every((p) =>
                (p.runs || []).every((r) => Number(r.fontSizePt || el.fontSizePt || 18) === pt),
              )),
        );
      if (unchanged) {
        sync();
        return true;
      }
      return applyMutation((el) => {
        const patch = { fontSizePt: pt };
        const paragraphs = applyRunDefaults(el, { fontSizePt: pt });
        if (paragraphs) patch.paragraphs = paragraphs;
        return patch;
      }, `글꼴 크기: ${pt} pt`);
    }

    function stepFontSizeBy(dir) {
      const cur = selectedTargets()[0]?.fontSizePt || clampPt($("slide-font-size-input")?.value) || 18;
      return applyFontSizePt(nextStepSize(cur, dir));
    }

    function bind() {
      if (bound || !$("slide-style-bar")) return;
      bound = true;

      const fontSel = $("slide-font-select");
      fontSel?.addEventListener("change", () => {
        const face = cleanFace(fontSel.value);
        if (!face) return;
        applyMutation((el) => {
          const patch = { font: face, eastFont: face };
          const paragraphs = applyRunDefaults(el, { font: face, eastFont: face });
          if (paragraphs) patch.paragraphs = paragraphs;
          return patch;
        }, "글꼴: " + face);
      });

      const sizeInp = $("slide-font-size-input");
      let sizeCommittedOnEnter = false;
      const commitSize = (rawVal) => {
        const pt = clampPt(rawVal);
        if (pt === null) {
          sync();
          return;
        }
        applyFontSizePt(pt);
      };
      sizeInp?.addEventListener("input", () => {
        sizeCommittedOnEnter = false;
      });
      sizeInp?.addEventListener("change", () => {
        if (sizeCommittedOnEnter) {
          sizeCommittedOnEnter = false;
          return;
        }
        commitSize(sizeInp.value);
      });
      sizeInp?.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter") {
          ev.preventDefault();
          sizeCommittedOnEnter = true;
          commitSize(sizeInp.value);
          sizeInp.blur?.();
        }
      });

      $("btn-slide-size-up")?.addEventListener("click", () => stepFontSizeBy(1));
      $("btn-slide-size-down")?.addEventListener("click", () => stepFontSizeBy(-1));

      for (const [id, prop, label] of [
        ["btn-slide-style-bold", "bold", "굵게"],
        ["btn-slide-style-italic", "italic", "기울임꼴"],
        ["btn-slide-style-underline", "underline", "밑줄"],
      ]) {
        $(id)?.addEventListener("click", () => applyFormatProp(prop, label));
      }

      const colorBtn = $("btn-slide-style-textcolor");
      const colorHost = $("slide-textcolor-host");
      const colorInp = $("slide-textcolor-input");
      colorBtn?.addEventListener("click", () => {
        applyColor(colorInp?.value || "1F2937");
      });
      host.__CONSORSOFFICE_COLOR_PICKER__?.setupColorPicker(colorHost, (picked) => {
        if (!picked) return;
        if (colorBtn) colorBtn.style.borderBottomColor = picked;
        if (colorInp) colorInp.value = picked;
        applyColor(picked);
      });

      for (const [id, align, label] of [
        ["btn-slide-align-left", "left", "왼쪽 맞춤"],
        ["btn-slide-align-center", "center", "가운데 맞춤"],
        ["btn-slide-align-right", "right", "오른쪽 맞춤"],
      ]) {
        $(id)?.addEventListener("click", () => applyAlignProp(align, label));
      }

      $("btn-slide-bullet")?.addEventListener("click", () => toggleBulletProp());

      document.addEventListener("eo-doc-options-change", () => sync());
      const bodyEl = document?.body;
      for (const target of [document, bodyEl].filter(Boolean)) {
        target.addEventListener("pointerdown", (ev) => {
          if (!miniRoot || miniRoot.hidden) return;
          if (miniRoot.contains?.(ev?.target)) return;
          miniRoot.hidden = true;
        }, true);
        target.addEventListener("focusin", () => sync());
        target.addEventListener("click", () => {
          if (miniRoot && !miniRoot.hidden) host.setTimeout?.(() => sync(), 0);
        }, true);
      }
      sync();
    }

    return { bind, onRender: sync, onSelectionChange: sync };
  }

  host.__CONSORSOFFICE_CREATE_SLIDE_STYLE_BAR__ = createSlideStyleBar;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
