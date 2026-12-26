(function (host) {
  "use strict";

  // 서식 > 도형 서식… for the text box of the word processor window (PD-405): the fill, the outline (none, solid, dashed, dotted,
  // color, width), the direction and the warp (PD-1079) of the text, and the size the box is dragged to. The dialog is the 도형 서식 dialog of the slide
  // editor (`slide-format.js`, PD-394), reused as it is: its 채우기 and 선 sections are shown, its 그림자 and 회전 sections are
  // hidden, and a 텍스트 방향 section is shown (the dialog marks which window opened it, `data-eo-owner`). The size is dragged
  // with the app's corner grip at the end corner of the box (`content.css`); when the pointer is released the new size goes into
  // the box's data and into one undo step. What the box keeps (`doc-word-blocks.js` `boxLook`, `boxData`, `boxStyle`) is saved
  // as DOCX `v:shape` (`fillcolor`, `strokecolor`, `strokeweight`, `v:stroke dashstyle`, `layout-flow`) and read from there and from
  // `wps:spPr` (`a:solidFill`, `a:ln`, `a:prstDash`, `wps:bodyPr vert`). Reuse (구현 원칙 3단계): (1) no library edits a box on the
  // editor's DOM; (2) the slide shape dialog, the dialog kit, the undo wrapper and the box lookup of `doc-text-box.js` are reused;
  // (3) the size commit, the mapping of the dialog to the box and the direction row are new.

  const PX_PER_EMU = 1 / 9525;
  const EMU_PER_PX = 9525;
  const MIN_EMU = 36000;
  const MAX_EMU = 20116800;
  const DIALOG = "slide-fmt-dialog";
  const HEX = /^#?([0-9a-f]{6})$/i;
  const DASH_MODE = { dashed: "dash", dotted: "dot" };
  const MODE_DASH = { dash: "dashed", dot: "dotted" };
  const DIRECTION_LABELS = { horizontal: "가로", rotate90: "모든 텍스트를 90° 회전", rotate270: "모든 텍스트를 270° 회전" };
  const MSG_NO_BOX = "도형 서식을 바꿀 텍스트 상자 안에 커서를 놓으세요";

  const blocks = () => host.__CONSORSOFFICE_DOC_WORD_BLOCKS__;
  const feedback = (document, text) => {
    const el = document.getElementById("status-command-feedback");
    if (el) el.textContent = text;
  };
  const hexOf = (value, fallback) => {
    const m = HEX.exec(String(value ?? "").trim());
    return (m ? m[1] : fallback).toUpperCase();
  };

  // The data of the box that the look keeps, and what each key of the look is on the element.
  const LOOK_KEYS = ["eoTbLine", "eoTbLineW", "eoTbDash", "eoTbDir", "eoTbWarp", "eoTbWarpAdj"];

  // Puts the look, the fill and the outline switch on `box`: its data and its style.
  function paint(box, { look, fill, border }) {
    const data = blocks().boxData(look);
    for (const key of LOOK_KEYS) {
      if (data[key]) box.dataset[key] = data[key];
      else delete box.dataset[key];
    }
    if (fill) box.dataset.eoTbFill = fill;
    else delete box.dataset.eoTbFill;
    box.style.backgroundColor = fill ? "#" + fill : "";
    if (border) box.dataset.eoTbBorder = "1";
    else delete box.dataset.eoTbBorder;
    Object.assign(box.style, blocks().boxStyle(look, border));
  }

  const lookOf = (box) => {
    const d = box.dataset;
    return blocks().boxLook({ outlineColor: d.eoTbLine, outlineEighths: Number(d.eoTbLineW), outlineDash: d.eoTbDash, direction: d.eoTbDir, warp: d.eoTbWarp, warpAdj: d.eoTbWarpAdj });
  };

  // ---- the dialog

  function openDialog(env, kit, box) {
    const look = lookOf(box);
    const d = box.dataset;
    const dialog = kit.$(DIALOG);
    dialog.dataset.eoOwner = "doc";
    // The slide editor hides the fill section for a picture; a text box always has one.
    const fillSection = kit.$("slide-fmt-fill-section");
    if (fillSection) fillSection.hidden = false;
    kit.note("slide-fmt-status", "");
    kit.setSelect("slide-fmt-fill-mode", d.eoTbFill ? "solid" : "none");
    kit.setVal("slide-fmt-fill", "#" + (d.eoTbFill || "FFFFFF").toLowerCase());
    kit.setSelect("slide-fmt-line-mode", d.eoTbBorder === "1" ? DASH_MODE[look.dash] ?? "solid" : "none");
    kit.setVal("slide-fmt-line", "#" + (look.color ?? "000000").toLowerCase());
    kit.setVal("slide-fmt-line-w", String((look.eighths ?? 6) / 8));
    kit.setSelect("slide-fmt-dir", look.direction ?? "horizontal");
    const warpPreset = look.warp && look.warp.preset !== "textPlain" ? look.warp.preset : "";
    kit.setSelect("slide-fmt-warp", warpPreset);
    kit.openDialog(DIALOG);
  }

  function applyDialog(env, kit, box) {
    const dialog = kit.$(DIALOG);
    const moduleName = host.document?.getElementById?.("app")?.dataset?.module;
    if (!box || !env?.editor?.contains?.(box) || box.isConnected === false || (moduleName && moduleName !== "DOC")) {
      box = null;
      if (dialog) delete dialog.dataset.eoOwner;
      kit.closeDialog(DIALOG);
      feedback(env?.document || host.document, MSG_NO_BOX);
      return;
    }
    const mode = kit.val("slide-fmt-line-mode");
    const width = Number(kit.val("slide-fmt-line-w"));
    if (mode !== "none" && !(width >= 0.25 && width <= 12)) return kit.note("slide-fmt-status", "선 너비는 0.25에서 12pt 사이여야 합니다");
    const direction = kit.val("slide-fmt-dir");
    const look = {};
    if (mode !== "none") {
      look.color = hexOf(kit.val("slide-fmt-line"), "000000");
      look.eighths = Math.round(width * 8);
      if (MODE_DASH[mode]) look.dash = MODE_DASH[mode];
    }
    if (DIRECTION_LABELS[direction] && direction !== "horizontal") look.direction = direction;
    const warp = kit.val("slide-fmt-warp");
    const boxWarp = box.dataset.eoTbWarp;
    if (warp && warp !== "textPlain") {
      const raw = warp === boxWarp ? box.dataset.eoTbWarpAdj || "" : "";
      const adj = [];
      for (const part of raw.split(",")) {
        const [name, value] = part.split(":");
        const n = Number(value);
        if (!["adj", "adj1", "adj2"].includes(name) || !Number.isInteger(n) || Math.abs(n) > 21600000) continue;
        if (adj.some(([k]) => k === name) || adj.length >= 2) continue;
        adj.push([name, n]);
      }
      look.warp = { preset: warp, adj };
    }
    const fill = kit.val("slide-fmt-fill-mode") === "none" ? "" : hexOf(kit.val("slide-fmt-fill"), "FFFFFF");
    kit.closeDialog(DIALOG);
    env.runs.withUndo(() => (paint(box, { look, fill, border: mode !== "none" }), { changed: true }));
    feedback(env.document, env.editor?.dataset?.eoDocFlavor === "pages" ? "도형 스타일 적용 완료" : "도형 서식 적용 완료");
  }

  // ---- the size the box is dragged to

  const sizeOf = (box) => ({ w: Number(box.dataset.eoTbW), h: Number(box.dataset.eoTbH) });
  const validSize = (w, h) =>
    Number.isInteger(w) && Number.isInteger(h) && w >= MIN_EMU && w <= MAX_EMU && h >= MIN_EMU && h <= MAX_EMU;

  // After a pointer release: a box whose style size is not the size it keeps was resized by the grip. The box goes back to its
  // size and the new one is applied in one undo step; a size past the bounds of the file is cut to them.
  function commitSizes(editor, runs) {
    const blocked = Boolean(host.__CONSORSOFFICE_DOC_REVIEW_PANE__?.isEditingBlocked?.(editor));
    for (const box of editor.querySelectorAll(".eo-textbox")) {
      const kept = sizeOf(box);
      if (!validSize(kept.w, kept.h)) continue;
      const now = { w: Number.parseFloat(box.style.width) * EMU_PER_PX, h: Number.parseFloat(box.style.height) * EMU_PER_PX };
      if (!Number.isFinite(now.w) || !Number.isFinite(now.h)) {
        box.style.width = Math.round(kept.w * PX_PER_EMU) + "px";
        box.style.height = Math.round(kept.h * PX_PER_EMU) + "px";
        continue;
      }
      const next = { w: Math.min(MAX_EMU, Math.max(MIN_EMU, Math.round(now.w))), h: Math.min(MAX_EMU, Math.max(MIN_EMU, Math.round(now.h))) };
      if (Math.abs(next.w - kept.w) < EMU_PER_PX && Math.abs(next.h - kept.h) < EMU_PER_PX) continue;
      box.style.width = Math.round(kept.w * PX_PER_EMU) + "px";
      box.style.height = Math.round(kept.h * PX_PER_EMU) + "px";
      if (blocked) continue;
      runs.withUndo(() => {
        box.dataset.eoTbW = String(next.w);
        box.dataset.eoTbH = String(next.h);
        box.style.width = Math.round(next.w * PX_PER_EMU) + "px";
        box.style.height = Math.round(next.h * PX_PER_EMU) + "px";
        return { changed: true };
      });
    }
  }

  // ---- install

  function install(env0) {
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(env0.document);
    let env = env0;
    let box = null;
    kit.$(DIALOG)?.addEventListener?.("close", () => {
      const dialog = kit.$(DIALOG);
      if (dialog?.dataset?.eoOwner === "doc") {
        box = null;
        delete dialog.dataset.eoOwner;
      }
    });
    kit.$("btn-slide-fmt-ok")?.addEventListener("click", () => {
      if (kit.$(DIALOG)?.dataset.eoOwner === "doc" && box) applyDialog(env, kit, box);
    });
    host.__CONSORSOFFICE_DOC_WORD_COMMANDS__.register("format-textbox", (e) => {
      env = e;
      box = host.__CONSORSOFFICE_DOC_TEXT_BOX__?.boxAtCaret(e) ?? null;
      const isPages = e.editor?.dataset?.eoDocFlavor === "pages";
      const noBox = isPages ? "도형 스타일을 바꿀 텍스트 상자 안에 커서를 놓으세요" : MSG_NO_BOX;
      if (!box) return feedback(e.document, noBox);
      openDialog(e, kit, box);
    });
  }

  let installed = false;
  host.__CONSORSOFFICE_DOC_WORD_COMMANDS__?.register("format-textbox", (env) => {
    if (!installed) {
      installed = true;
      install(env);
    }
    host.__CONSORSOFFICE_DOC_WORD_COMMANDS__.run("format-textbox", env);
  });

  const start = () => {
    const document = host.document;
    const editor = document?.getElementById?.("doc-editor");
    if (!editor) return;
    let settling = null;
    let dragging = false;
    const commit = () => {
      const runs = host.__CONSORSOFFICE_DOC_RUNS_UI__;
      if (!dragging && runs && editor.querySelector(".eo-textbox")) commitSizes(editor, runs);
    };
    const settle = () => {
      commit();
      if (settling !== null || !editor.querySelector(".eo-textbox")) return;
      settling = host.setTimeout(() => { settling = null; }, 500);
      Promise.resolve().then(commit);
      (host.requestAnimationFrame ?? ((fn) => host.setTimeout(fn, 16)))(commit);
    };
    const GRIP_PX = 10;
    const MIN_PX = 24;
    editor.addEventListener("pointerdown", (ev) => {
      if (ev.button !== undefined && ev.button !== 0) return;
      const box = ev.target?.closest?.(".eo-textbox");
      if (!box || !editor.contains(box)) return;
      const kept = sizeOf(box);
      if (!validSize(kept.w, kept.h)) return;
      const rect = box.getBoundingClientRect?.();
      if (!rect || !(rect.width > 0) || !(rect.height > 0)) return;
      const x = Number(ev.clientX) || 0;
      const y = Number(ev.clientY) || 0;
      const cornerLeft = box.style.writingMode === "vertical-rl";
      const onCornerX = cornerLeft
        ? x >= rect.left - GRIP_PX && x - rect.left <= GRIP_PX
        : x <= rect.right + GRIP_PX && rect.right - x <= GRIP_PX;
      if (!onCornerX || y < rect.bottom - GRIP_PX || y > rect.bottom + GRIP_PX) return;
      if (host.__CONSORSOFFICE_DOC_REVIEW_PANE__?.isEditingBlocked?.(editor)) return;
      ev.preventDefault?.();
      ev.stopPropagation?.();
      dragging = true;
      const startW = Number.parseFloat(box.style.width) || rect.width;
      const startH = Number.parseFloat(box.style.height) || rect.height;
      const startX = x;
      const startY = y;
      let moved = false;
      const onMove = (moveEv) => {
        const dx = (Number(moveEv.clientX) || 0) - startX;
        const dy = (Number(moveEv.clientY) || 0) - startY;
        const w = Math.max(MIN_PX, Math.round(startW + (cornerLeft ? -dx : dx)));
        const h = Math.max(MIN_PX, Math.round(startH + dy));
        if (w === Math.round(Number.parseFloat(box.style.width)) && h === Math.round(Number.parseFloat(box.style.height))) return;
        moved = true;
        box.style.width = w + "px";
        box.style.height = h + "px";
      };
      const onUp = () => {
        document.removeEventListener("pointermove", onMove, true);
        document.removeEventListener("pointerup", onUp, true);
        document.removeEventListener("pointercancel", onUp, true);
        dragging = false;
        if (moved) commit();
      };
      document.addEventListener("pointermove", onMove, true);
      document.addEventListener("pointerup", onUp, true);
      document.addEventListener("pointercancel", onUp, true);
    }, true);
    if (typeof host.MutationObserver === "function") {
      new host.MutationObserver(() => {
        if (settling !== null) commit();
      }).observe(editor, { attributes: true, attributeFilter: ["style"], subtree: true });
    }
    for (const target of [host, document]) {
      for (const type of ["pointerup", "mouseup", "pointercancel", "lostpointercapture"]) target?.addEventListener?.(type, settle, true);
    }
  };
  if (host.document?.readyState === "loading") host.document.addEventListener("DOMContentLoaded", start);
  else start();

  host.__CONSORSOFFICE_DOC_TEXT_BOX_FORMAT__ = { paint, commitSizes, lookOf, DIRECTION_LABELS };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
