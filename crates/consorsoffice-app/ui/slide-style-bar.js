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
          return;
        }
        applyMutation((el) => {
          const patch = { fontSizePt: pt };
          const paragraphs = applyRunDefaults(el, { fontSizePt: pt });
          if (paragraphs) patch.paragraphs = paragraphs;
          return patch;
        }, `글꼴 크기: ${pt} pt`);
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

      $("btn-slide-size-up")?.addEventListener("click", () => {
        const cur = selectedTargets()[0]?.fontSizePt || clampPt(sizeInp?.value) || 18;
        commitSize(nextStepSize(cur, 1));
      });
      $("btn-slide-size-down")?.addEventListener("click", () => {
        const cur = selectedTargets()[0]?.fontSizePt || clampPt(sizeInp?.value) || 18;
        commitSize(nextStepSize(cur, -1));
      });

      for (const [id, prop, label] of [
        ["btn-slide-style-bold", "bold", "굵게"],
        ["btn-slide-style-italic", "italic", "기울임꼴"],
        ["btn-slide-style-underline", "underline", "밑줄"],
      ]) {
        $(id)?.addEventListener("click", () => {
          applyMutation((el, primary) => {
            const nextVal = !Boolean(primary[prop]);
            const patch = { [prop]: nextVal };
            const paragraphs = applyRunDefaults(el, { [prop]: nextVal });
            if (paragraphs) patch.paragraphs = paragraphs;
            return patch;
          }, label);
        });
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
        $(id)?.addEventListener("click", () => {
          applyMutation((el) => {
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
        });
      }

      $("btn-slide-bullet")?.addEventListener("click", () => {
        applyMutation((el, primary) => {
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
      });

      sync();
    }

    return { bind, onRender: sync, onSelectionChange: sync };
  }

  host.__CONSORSOFFICE_CREATE_SLIDE_STYLE_BAR__ = createSlideStyleBar;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
