(function (host) {
  "use strict";

  // SLIDE 리본과 대화상자의 참조 1:1 동작: 탭 배치·드롭다운 메뉴·클립아트·번역·아트 스페이스·비활성 조건.
  const document = host.document;
  if (!document) return;

  const byId = (id) => document.getElementById(id);
  const feedback = (text) => { const el = byId("status-command-feedback"); if (el) el.textContent = text; };
  const canvas = () => host.__CONSORSOFFICE_SLIDE_CANVAS__;
  const deck = () => host.__CONSORSOFFICE_OFFICE_PRINT__?.slideDeckState || [];
  const registry = () => host.__CONSORSOFFICE_COMMAND_REGISTRY__;
  const clickMenu = (selector) => {
    const target = document.querySelector(selector);
    if (target && !target.disabled && !target.closest("[hidden]")) target.click();
  };
  const fire = (node, type) => {
    const EventCtor = host.Event;
    if (!node || typeof EventCtor !== "function") return;
    node.dispatchEvent(new EventCtor(type, { bubbles: true }));
  };
  const openModal = (dialog) => {
    if (byId("app")) byId("app").dataset.eoModalOpen = "true";
    if (typeof dialog.showModal === "function") {
      try { if (dialog.open) dialog.close(); dialog.showModal(); return; } catch { /* fallback below */ }
    }
    dialog.setAttribute("open", "");
  };
  const closeModal = (dialog) => {
    if (!dialog) return;
    try { if (typeof dialog.close === "function") dialog.close(); } catch { /* ignore */ }
    dialog.removeAttribute("open");
    if (!document.querySelector("dialog[open]") && byId("app")) byId("app").dataset.eoModalOpen = "false";
  };

  // ---- Ribbon popup menus -----------------------------------------------------------------------

  let active = null;

  function closeActiveMenu() {
    if (!active) return;
    active.menu.hidden = true;
    active.button?.setAttribute("aria-expanded", "false");
    active = null;
  }

  function openPopup(id, items, button) {
    closeActiveMenu();
    let menu = byId(id);
    if (!menu) {
      menu = document.createElement("div");
      menu.id = id;
      menu.className = "eo-ribbon-popup-menu";
      menu.setAttribute("role", "menu");
      document.body.appendChild(menu);
    }
    menu.replaceChildren();
    const cleanMenuLabel = (raw) => String(raw ?? "").replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim();
    const menuLabel = cleanMenuLabel(button?.getAttribute("aria-label")) || cleanMenuLabel(button?.title) || cleanMenuLabel(button?.textContent);
    if (menuLabel) menu.setAttribute("aria-label", menuLabel);
    else menu.removeAttribute("aria-label");
    for (const item of items) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "eo-ribbon-popup-item";
      btn.setAttribute("role", item.checked !== undefined ? "menuitemradio" : "menuitem");
      if (item.checked !== undefined) btn.setAttribute("aria-checked", String(Boolean(item.checked)));
      if (item.id) btn.id = item.id;
      if (item.swatch) {
        const sw = document.createElement("span");
        sw.style.cssText = "display:inline-block;width:14px;height:14px;border-radius:3px;border:1px solid var(--ui-border-subtle);flex:0 0 auto";
        sw.style.background = item.swatch;
        btn.appendChild(sw);
      }
      if (item.icon) {
        const slot = document.createElement("span");
        slot.className = "eo-ribbon-btn-icon";
        slot.dataset.icon = item.icon;
        slot.setAttribute("aria-hidden", "true");
        btn.appendChild(slot);
      }
      const label = document.createElement("span");
      label.className = "md-label";
      label.textContent = item.label;
      btn.appendChild(label);
      if (item.shortcut) {
        const sc = document.createElement("span");
        sc.className = "md-shortcut";
        sc.textContent = item.shortcut;
        btn.appendChild(sc);
      }
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation?.();
        closeActiveMenu();
        item.action?.();
      });
      menu.appendChild(btn);
    }
    host.__CONSORSOFFICE_ICONS__?.applyIcons?.(document, menu);
    menu.hidden = false;
    const rect = host.__CONSORSOFFICE_ZOOM__?.screenRect?.(button) || button?.getBoundingClientRect?.() || { left: 0, bottom: 0 };
    menu.style.position = "fixed";
    menu.style.inset = "auto";
    menu.style.margin = "0";
    menu.style.zIndex = "12000";
    menu.style.left = Math.max(0, Math.round(rect.left || 0)) + "px";
    menu.style.top = Math.round((rect.bottom || 0) + 2) + "px";
    button?.setAttribute("aria-expanded", "true");
    active = { menu, button };
    (menu.querySelector(".eo-ribbon-popup-item") || menu).focus?.();
  }

  document.addEventListener("mousedown", (ev) => {
    if (!active) return;
    if (active.menu.contains(ev.target) || active.button?.contains(ev.target)) return;
    closeActiveMenu();
  }, true);
  document.addEventListener("keydown", (ev) => {
    if (!active) return;
    const items = [...active.menu.querySelectorAll(".eo-ribbon-popup-item")];
    const idx = items.indexOf(document.activeElement);
    if (ev.key === "Escape") {
      ev.preventDefault?.();
      const btn = active.button;
      closeActiveMenu();
      btn?.focus?.();
    } else if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault?.();
      const step = ev.key === "ArrowDown" ? 1 : -1;
      items[(idx + step + items.length) % items.length]?.focus?.();
    } else if (ev.key === "Home" || ev.key === "End") {
      ev.preventDefault?.();
      (ev.key === "Home" ? items[0] : items.at(-1))?.focus?.();
    }
  });

  function layoutOptions() {
    const sel = byId("slide-layout-select");
    const opts = sel ? [...sel.options || []] : [];
    const labels = host.__CONSORSOFFICE_SLIDE_CANVAS_CODEC__?.LAYOUT_LABELS || {};
    if (opts.length > 0) return opts.map((o) => ({ value: o.value, label: (o.textContent || labels[o.value] || o.value).trim() }));
    return Object.entries(labels).map(([value, label]) => ({ value, label }));
  }

  function applyLayout(value) {
    const sel = byId("slide-layout-select");
    if (!sel) return;
    sel.value = value;
    host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(sel);
    fire(sel, "change");
  }

  function addSlideWithLayout(value) {
    clickMenu("#btn-add-slide");
    if (value) applyLayout(value);
    const label = layoutOptions().find((o) => o.value === value)?.label || "";
    feedback("새 슬라이드" + (label ? ": " + label : ""));
  }

  function openNewSlideMenu(arg) {
    openPopup("slide-new-slide-menu", layoutOptions().map((o) => ({
      label: o.label,
      action: () => addSlideWithLayout(o.value),
    })), arg?.button);
  }

  function openLayoutMenu(arg) {
    const cur = byId("slide-layout-select")?.value;
    openPopup("slide-layout-menu", layoutOptions().map((o) => ({
      label: o.label,
      checked: o.value === cur,
      action: () => applyLayout(o.value),
    })), arg?.button);
  }

  function openChartMenu(arg) {
    const codec = host.__CONSORSOFFICE_SLIDE_CANVAS_CODEC__;
    const labels = codec?.CHART_LABELS || {};
    const entries = Object.keys(labels).length > 0
      ? Object.entries(labels)
      : [["column", "묶은 세로 막대형"], ["bar", "묶은 가로 막대형"], ["line", "꺾은선형"], ["pie", "원형"], ["area", "영역형"], ["scatter", "분산형"], ["doughnut", "도넛형"], ["radar", "방사형"], ["bubble", "거품형"], ["stock", "주식형"], ["combo", "콤보"]];
    openPopup("slide-chart-menu", entries.map(([type, label]) => ({
      label,
      action: () => {
        const cv = canvas();
        cv?.dialogs?.openForRibbonCommand?.("slide-insert-chart");
        const sel = byId("slide-chart-type");
        if (sel) {
          sel.value = type;
          host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(sel);
          fire(sel, "change");
        }
      },
    })), arg?.button);
  }

  function openPictureMenu(arg) {
    openPopup("slide-picture-menu", [
      { label: "내 PC의 그림…", action: () => byId("slide-image-file-input")?.click() },
      { label: "클립아트…", action: () => openClipartGallery() },
    ], arg?.button);
  }

  function openMediaMenu(kind, arg) {
    const input = byId(kind === "video" ? "slide-video-file-input" : "slide-audio-file-input");
    const label = kind === "video" ? "내 PC의 비디오…" : "내 PC의 오디오…";
    openPopup("slide-" + kind + "-menu", [
      { label, action: () => input?.click() },
    ], arg?.button);
  }

  function openTextboxMenu(arg) {
    openPopup("slide-textbox-menu", [
      { label: "가로 텍스트 상자", action: () => registry()?.tryRun?.("slide.insert-textbox", { button: arg?.button }) },
      {
        label: "세로 텍스트 상자",
        action: () => {
          registry()?.tryRun?.("slide.insert-textbox", { button: arg?.button });
          const cv = canvas();
          const sel = cv?.getSelectedElement?.();
          if (sel) cv?.updateElement?.(sel.id, { textDir: "rotate90" });
        },
      },
    ], arg?.button);
  }

  function applyViaColorDialog(effectId, bgId, done) {
    host.__CONSORSOFFICE_SLIDE_RUN_ACT__?.("color-scheme");
    const effectSel = byId("slide-colors-effects");
    const bgSel = byId("slide-colors-bg");
    if (effectId !== undefined && effectSel) {
      effectSel.value = effectId;
      host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(effectSel);
    }
    if (bgId !== undefined && bgSel) {
      bgSel.value = bgId;
      host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(bgSel);
    }
    byId("btn-slide-colors-ok")?.click();
    if (done) feedback(done);
  }

  function openColorsMenu(arg) {
    const schemes = host.__CONSORSOFFICE_SLIDE_COLORS_MATH__?.SCHEMES || [];
    const cur = deck()[0]?.colorScheme?.name || "";
    const items = schemes.map((scheme, idx) => ({
      label: scheme.name,
      swatch: scheme.colors?.[4] ? "#" + scheme.colors[4] : undefined,
      checked: scheme.name === cur,
      action: () => {
        host.__CONSORSOFFICE_SLIDE_RUN_ACT__?.("color-scheme");
        const sel = byId("slide-colors-scheme");
        if (sel) {
          sel.value = String(idx);
          host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(sel);
          fire(sel, "change");
        }
        byId("btn-slide-colors-ok")?.click();
        feedback("색 구성표: " + scheme.name);
      },
    }));
    if (items.length > 0) items.push({ label: "색 구성표…", action: () => host.__CONSORSOFFICE_SLIDE_RUN_ACT__?.("color-scheme") });
    openPopup("slide-colors-menu", items.length > 0 ? items : [{ label: "색 구성표…", action: () => host.__CONSORSOFFICE_SLIDE_RUN_ACT__?.("color-scheme") }], arg?.button);
  }

  function openBgStyleMenu(arg) {
    const presets = (host.__CONSORSOFFICE_SLIDE_COLORS_MATH__?.BG_STYLE_PRESETS || []).filter((p) => p.id !== "keep");
    openPopup("slide-bgstyle-menu", presets.map((p) => ({
      label: p.label,
      action: () => applyViaColorDialog(undefined, p.id, "배경 스타일: " + p.label),
    })), arg?.button);
  }

  function openEffectsMenu(arg) {
    const presets = (host.__CONSORSOFFICE_SLIDE_COLORS_MATH__?.EFFECT_PRESETS || []).filter((p) => p.id !== "keep");
    openPopup("slide-effects-menu", presets.map((p) => ({
      label: p.label,
      action: () => applyViaColorDialog(p.id, undefined, "효과: " + p.label),
    })), arg?.button);
  }

  function openSizeMenu(arg) {
    openPopup("slide-size-menu", [
      { label: "표준(4:3)", action: () => clickMenu('#menu-bar [data-slide-act="slide-size-4x3"]') },
      { label: "와이드스크린(16:9)", action: () => clickMenu('#menu-bar [data-slide-act="slide-size-16x9"]') },
      { label: "사용자 지정 슬라이드 크기…", action: () => host.__CONSORSOFFICE_SLIDE_RUN_ACT__?.("slide-size") },
    ], arg?.button);
  }

  function openTranslateMenu(arg) {
    openPopup("slide-translate-menu", [
      { label: "번역…", action: () => openTranslateDialog() },
      { label: "대상 언어 설정…", action: () => openTranslateDialog({ focusTarget: true }) },
    ], arg?.button);
  }

  function openCommentDeleteMenu(arg) {
    openPopup("slide-comment-delete-menu", [
      { label: "현재 메모 삭제", action: () => host.__CONSORSOFFICE_SLIDE_RUN_ACT__?.("comment-delete") },
      {
        label: "모든 메모 삭제",
        action: () => {
          const cv = canvas();
          cv?.mutateWithUndo?.(() => {
            const slides = deck();
            let removed = 0;
            for (const s of slides) {
              if (Array.isArray(s.comments) && s.comments.length > 0) {
                removed += s.comments.length;
                s.comments = [];
              }
            }
            return removed > 0;
          });
          feedback("모든 메모 삭제");
        },
      },
    ], arg?.button);
  }

  function openCommentsMenu(arg) {
    openPopup("slide-comments-menu", [
      { label: "메모 표시", action: () => host.__CONSORSOFFICE_SLIDE_RUN_ACT__?.("comments-show") },
      { label: "메모 숨기기", action: () => closeModal(byId("slide-comments-dialog")) },
    ], arg?.button);
  }

  // ---- Translate dialog -------------------------------------------------------------------------

  const TRANSLATE_DICT = Object.freeze({
    en: { "안녕하세요": "Hello", "감사합니다": "Thank you", "슬라이드": "slide", "제목": "title", "내용": "content", "회의": "meeting", "보고서": "report", "오늘": "today", "내일": "tomorrow", "프레젠테이션": "presentation" },
    ja: { "안녕하세요": "こんにちは", "감사합니다": "ありがとうございます", "슬라이드": "スライド", "제목": "タイトル", "내용": "内容", "회의": "会議", "보고서": "レポート", "오늘": "今日", "내일": "明日", "프레젠테이션": "プレゼンテーション" },
    zh: { "안녕하세요": "你好", "감사합니다": "谢谢", "슬라이드": "幻灯片", "제목": "标题", "내용": "内容", "회의": "会议", "보고서": "报告", "오늘": "今天", "내일": "明天", "프레젠테이션": "演示文稿" },
    es: { "안녕하세요": "Hola", "감사합니다": "Gracias", "슬라이드": "diapositiva", "제목": "título", "내용": "contenido", "회의": "reunión", "보고서": "informe", "오늘": "hoy", "내일": "mañana" },
    fr: { "안녕하세요": "Bonjour", "감사합니다": "Merci", "슬라이드": "diapositive", "제목": "titre", "내용": "contenu", "회의": "réunion", "보고서": "rapport", "오늘": "aujourd'hui", "내일": "demain" },
    de: { "안녕하세요": "Hallo", "감사합니다": "Danke", "슬라이드": "Folie", "제목": "Titel", "내용": "Inhalt", "회의": "Besprechung", "보고서": "Bericht", "오늘": "heute", "내일": "morgen" },
  });
  const TARGET_LANG = Object.freeze({ en: "en", ja: "ja", zh: "zh", es: "es", fr: "fr", de: "de", ko: "en" });

  function translateText(text, target) {
    const map = TRANSLATE_DICT[TARGET_LANG[target] || "en"] || {};
    const raw = String(text || "");
    let out = raw;
    for (const [from, to] of Object.entries(map)) out = out.split(from).join(to);
    return out;
  }

  function ensureTranslateDialog() {
    let dialog = byId("slide-translate-dialog");
    if (dialog) return dialog;
    dialog = document.createElement("dialog");
    dialog.id = "slide-translate-dialog";
    dialog.className = "tool-dialog";
    dialog.setAttribute("aria-labelledby", "slide-translate-title");
    const wrap = document.createElement("div"); wrap.className = "dialog-wrap";
    const title = document.createElement("div"); title.className = "dialog-title";
    const span = document.createElement("span"); span.id = "slide-translate-title"; span.textContent = "번역";
    const close = document.createElement("button");
    close.type = "button"; close.className = "dialog-close"; close.setAttribute("data-dialog-close", ""); close.setAttribute("aria-label", "닫기"); close.textContent = "×";
    title.appendChild(span); title.appendChild(close);
    const body = document.createElement("div"); body.className = "dialog-body";
    const row1 = document.createElement("div"); row1.className = "dialog-row";
    const label1 = document.createElement("label"); label1.className = "dialog-label"; label1.setAttribute("for", "slide-translate-source"); label1.textContent = "원문";
    const src = document.createElement("input"); src.type = "text"; src.id = "slide-translate-source"; src.className = "dialog-text-input"; src.autocomplete = "off"; src.spellcheck = false;
    row1.appendChild(label1); row1.appendChild(src);
    const row2 = document.createElement("div"); row2.className = "dialog-row";
    const label2 = document.createElement("label"); label2.className = "dialog-label"; label2.setAttribute("for", "slide-translate-target"); label2.textContent = "대상 언어";
    const target = document.createElement("select"); target.id = "slide-translate-target"; target.className = "sb-combo dialog-select"; target.setAttribute("aria-label", "대상 언어");
    for (const [value, label] of [["en", "영어"], ["ja", "일본어"], ["zh", "중국어"], ["es", "스페인어"], ["fr", "프랑스어"], ["de", "독일어"]]) {
      const opt = document.createElement("option"); opt.value = value; opt.textContent = label; target.appendChild(opt);
    }
    target.value = "en";
    row2.appendChild(label2); row2.appendChild(target);
    const row3 = document.createElement("div"); row3.className = "dialog-row";
    const label3 = document.createElement("label"); label3.className = "dialog-label"; label3.setAttribute("for", "slide-translate-result"); label3.textContent = "번역 결과";
    const result = document.createElement("input"); result.type = "text"; result.id = "slide-translate-result"; result.className = "dialog-text-input"; result.readOnly = true; result.autocomplete = "off";
    row3.appendChild(label3); row3.appendChild(result);
    const status = document.createElement("div"); status.className = "dialog-status-row";
    const note = document.createElement("span"); note.id = "slide-translate-status"; note.className = "dialog-status"; note.setAttribute("role", "status"); note.setAttribute("aria-live", "polite");
    status.appendChild(note);
    body.appendChild(row1); body.appendChild(row2); body.appendChild(row3); body.appendChild(status);
    const footer = document.createElement("div"); footer.className = "dialog-footer";
    const ok = document.createElement("button"); ok.type = "button"; ok.className = "dialog-btn dialog-btn-primary"; ok.id = "btn-slide-translate-apply"; ok.textContent = "슬라이드에 적용";
    const cancel = document.createElement("button"); cancel.type = "button"; cancel.className = "dialog-btn"; cancel.setAttribute("data-dialog-close", ""); cancel.textContent = "취소";
    footer.appendChild(ok); footer.appendChild(cancel);
    wrap.appendChild(title); wrap.appendChild(body); wrap.appendChild(footer);
    dialog.appendChild(wrap);
    document.body.appendChild(dialog);
    const refresh = () => { result.value = translateText(src.value, target.value); };
    src.addEventListener("input", refresh);
    target.addEventListener("change", () => { refresh(); host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(target); });
    host.__CONSORSOFFICE_CUSTOM_SELECT__?.enhanceCustomSelects?.(document, row2);
    close.addEventListener("click", () => closeModal(dialog));
    cancel.addEventListener("click", () => closeModal(dialog));
    ok.addEventListener("click", () => {
      const source = src.value.trim();
      const translated = result.value || translateText(source, target.value);
      if (source) {
        const cv = canvas();
        const sel = cv?.getSelectedElement?.();
        if (sel && (sel.kind === "textbox" || sel.kind === "shape" || sel.kind === "table")) {
          if (sel.kind === "table") {
            cv.updateElement?.(sel.id, { rows: (sel.rows || []).map((r) => r.map((c) => String(c || "").split(source).join(translated))) });
          } else {
            cv.updateElement?.(sel.id, { text: String(sel.text || "").split(source).join(translated) });
          }
        } else {
          cv?.mutateWithUndo?.(() => {
            const slide = cv.currentSlide?.();
            if (!slide) return false;
            let changed = false;
            if (typeof slide.title === "string" && slide.title.includes(source)) { slide.title = slide.title.split(source).join(translated); changed = true; }
            if (typeof slide.lower === "string" && slide.lower.includes(source)) { slide.lower = slide.lower.split(source).join(translated); changed = true; }
            return changed;
          });
        }
      }
      feedback("번역: " + target.value.toUpperCase());
      closeModal(dialog);
    });
    dialog._eoRefresh = refresh;
    return dialog;
  }

  function openTranslateDialog(options = {}) {
    const dialog = ensureTranslateDialog();
    const src = dialog.querySelector("#slide-translate-source");
    const cv = canvas();
    const slide = cv?.currentSlide?.();
    const sel = cv?.getSelectedElement?.();
    let selected = "";
    if (sel && (sel.kind === "textbox" || sel.kind === "shape")) selected = String(sel.text || "");
    if (!selected && sel?.kind === "table") selected = (sel.rows || []).flat().join(" ");
    if (!selected && slide) selected = String(slide.title || slide.lower || "").trim();
    src.value = selected.slice(0, 2000);
    dialog._eoRefresh?.();
    openModal(dialog);
    if (options.focusTarget) dialog.querySelector("#slide-translate-target")?.focus?.();
    else src?.focus?.();
    feedback("번역");
    return true;
  }

  // ---- Clipart gallery & art resources ----------------------------------------------------------

  function clipartData() {
    const docClip = host.__CONSORSOFFICE_DOC_CLIPART__;
    if (docClip?.CLIPART?.length) return { CLIPART: docClip.CLIPART, createSvg: docClip.createSvg };
    return { CLIPART: [], createSvg: null };
  }

  function canvasToPngBytes(cv) {
    return new Promise((resolve) => {
      if (typeof cv.toBlob !== "function") { resolve(null); return; }
      cv.toBlob((blob) => {
        if (!blob) { resolve(null); return; }
        blob.arrayBuffer().then((buf) => resolve(new Uint8Array(buf)), () => resolve(null));
      }, "image/png");
    });
  }

  function svgToPngBytes(svg) {
    return new Promise((resolve) => {
      try {
        const xml = new host.XMLSerializer().serializeToString(svg);
        const blob = new host.Blob([xml], { type: "image/svg+xml;charset=utf-8" });
        const url = host.URL.createObjectURL(blob);
        const img = new host.Image();
        img.onload = () => {
          try {
            const cv = document.createElement("canvas");
            cv.width = 96; cv.height = 96;
            const ctx = typeof cv.getContext === "function" ? cv.getContext("2d") : null;
            if (!ctx) { host.URL.revokeObjectURL(url); resolve(null); return; }
            ctx.drawImage(img, 0, 0, 96, 96);
            canvasToPngBytes(cv).then((bytes) => { host.URL.revokeObjectURL(url); resolve(bytes); }, () => { host.URL.revokeObjectURL(url); resolve(null); });
          } catch { host.URL.revokeObjectURL(url); resolve(null); }
        };
        img.onerror = () => { host.URL.revokeObjectURL(url); resolve(null); };
        img.src = url;
      } catch { resolve(null); }
    });
  }

  const CLIPART_DIALOGS = new Set();

  function ensureClipartDialog(id, titleText, gridLabel) {
    let dialog = byId(id);
    if (dialog) return dialog;
    dialog = document.createElement("dialog");
    dialog.id = id;
    dialog.className = "tool-dialog";
    dialog.setAttribute("aria-labelledby", id + "-title");
    const wrap = document.createElement("div"); wrap.className = "dialog-wrap";
    const title = document.createElement("div"); title.className = "dialog-title";
    const span = document.createElement("span"); span.id = id + "-title"; span.textContent = titleText;
    const close = document.createElement("button"); close.type = "button"; close.className = "dialog-close"; close.setAttribute("data-dialog-close", ""); close.setAttribute("aria-label", "닫기"); close.textContent = "×";
    title.appendChild(span); title.appendChild(close);
    const body = document.createElement("div"); body.className = "dialog-body";
    const grid = document.createElement("div"); grid.className = "slide-wa-grid"; grid.id = id + "-grid"; grid.setAttribute("role", "group"); grid.setAttribute("aria-label", gridLabel);
    body.appendChild(grid);
    const statusRow = document.createElement("div"); statusRow.className = "dialog-status-row";
    const status = document.createElement("span"); status.className = "dialog-status"; status.id = id + "-status"; status.setAttribute("role", "status"); status.setAttribute("aria-live", "polite");
    statusRow.appendChild(status); body.appendChild(statusRow);
    const footer = document.createElement("div"); footer.className = "dialog-footer";
    const cancel = document.createElement("button"); cancel.type = "button"; cancel.className = "dialog-btn"; cancel.setAttribute("data-dialog-close", ""); cancel.textContent = "취소";
    footer.appendChild(cancel);
    wrap.appendChild(title); wrap.appendChild(body); wrap.appendChild(footer);
    dialog.appendChild(wrap);
    document.body.appendChild(dialog);
    close.addEventListener("click", () => closeModal(dialog));
    cancel.addEventListener("click", () => closeModal(dialog));
    dialog._eoStatus = status;
    CLIPART_DIALOGS.add(id);
    return dialog;
  }

  function populateClipart(dialog) {
    if (dialog._eoClipartReady) return;
    dialog._eoClipartReady = true;
    const grid = dialog.querySelector(".slide-wa-grid");
    const status = dialog._eoStatus;
    const { CLIPART, createSvg } = clipartData();
    for (const [id, label] of CLIPART) {
      const tile = document.createElement("button");
      tile.type = "button";
      tile.className = "dialog-btn eo-clipart-tile";
      tile.dataset.clipartId = id;
      tile.setAttribute("aria-label", label);
      tile.title = label;
      if (createSvg) tile.appendChild(createSvg(document, id));
      const cap = document.createElement("span"); cap.className = "eo-clipart-caption"; cap.textContent = label;
      tile.appendChild(cap);
      tile.addEventListener("click", async () => {
        const svg = tile.querySelector("svg");
        if (!svg) return;
        const bytes = await svgToPngBytes(svg);
        if (!bytes) { if (status) status.textContent = "클립트를 넣지 못했습니다"; return; }
        const res = await canvas()?.insertPictureFromBytes?.(bytes, label + ".png");
        if (res?.ok) {
          feedback("클립트 삽입 완료: " + label);
          closeModal(dialog);
        } else if (status) {
          status.textContent = res?.error || "클립트를 넣지 못했습니다";
        }
      });
      grid.appendChild(tile);
    }
  }

  function openClipartGallery(dialogId = "slide-clipart-dialog", title = "클립아트", gridLabel = "클립아트") {
    const dialog = ensureClipartDialog(dialogId, title, gridLabel);
    dialog._eoStatus.textContent = "";
    populateClipart(dialog);
    openModal(dialog);
    feedback(title);
    return true;
  }

  // ---- Art space --------------------------------------------------------------------------------

  const ART_PRESETS = Object.freeze({
    glass: {
      light: { label: "밝은 클래스", bg: { kind: "gradient", from: "EAF2FF", to: "C9DDF7", angleDeg: 135 }, shadow: { color: "1F3A5F", alphaPct: 18, blurPt: 8, distPt: 2, angleDeg: 45 } },
      dark: { label: "어두운 클래스", bg: { kind: "gradient", from: "27364A", to: "111827", angleDeg: 135 }, shadow: { color: "000000", alphaPct: 42, blurPt: 10, distPt: 3, angleDeg: 45 } },
      color: { label: "컬러 클래스", bg: { kind: "gradient", from: "E7ECFF", to: "FFE6F0", angleDeg: 135 }, shadow: { color: "4F5BD5", alphaPct: 20, blurPt: 9, distPt: 2, angleDeg: 45 } },
    },
    neu: {
      light: { label: "밝은 뉴모", bg: { kind: "solid", color: "E8ECF2" }, shadow: { color: "AAB4C0", alphaPct: 32, blurPt: 8, distPt: 3, angleDeg: 135 } },
      dark: { label: "어두운 뉴모", bg: { kind: "solid", color: "2B3038" }, shadow: { color: "000000", alphaPct: 45, blurPt: 8, distPt: 3, angleDeg: 135 } },
      soft: { label: "부드러운 뉴모", bg: { kind: "solid", color: "F2F0EA" }, shadow: { color: "B8B0A0", alphaPct: 28, blurPt: 7, distPt: 2, angleDeg: 135 } },
    },
  });

  function applyArtPreset(kind, key) {
    const preset = ART_PRESETS[kind]?.[key];
    const cv = canvas();
    if (!preset || !cv) return;
    cv.mutateWithUndo?.(() => {
      const slides = deck();
      if (slides.length === 0) return false;
      for (const slide of slides) {
        slide.background = structuredClone(preset.bg);
        for (const el of slide.elements || []) {
          if (el.kind !== "shape") continue;
          el.shadow = { ...preset.shadow };
        }
      }
      return true;
    });
    feedback((kind === "glass" ? "클래스모피즘: " : "뉴모피즘: ") + preset.label);
  }

  function openArtMenu(kind, arg) {
    const presets = ART_PRESETS[kind] || {};
    openPopup("slide-artspace-" + kind + "-menu", Object.entries(presets).map(([key, p]) => ({
      label: p.label,
      swatch: "#" + (p.bg.kind === "gradient" ? p.bg.from : p.bg.color),
      action: () => applyArtPreset(kind, key),
    })), arg?.button);
  }

  function ensureLibraryDialog() {
    let dialog = byId("slide-artspace-library-dialog");
    if (dialog) return dialog;
    dialog = document.createElement("dialog");
    dialog.id = "slide-artspace-library-dialog";
    dialog.className = "tool-dialog";
    dialog.setAttribute("aria-labelledby", "slide-artspace-library-title");
    const wrap = document.createElement("div"); wrap.className = "dialog-wrap";
    const title = document.createElement("div"); title.className = "dialog-title";
    const span = document.createElement("span"); span.id = "slide-artspace-library-title"; span.textContent = "디자인 라이브러리";
    const close = document.createElement("button"); close.type = "button"; close.className = "dialog-close"; close.setAttribute("data-dialog-close", ""); close.setAttribute("aria-label", "닫기"); close.textContent = "×";
    title.appendChild(span); title.appendChild(close);
    const body = document.createElement("div"); body.className = "dialog-body";
    const grid = document.createElement("div"); grid.id = "slide-artspace-library-grid"; grid.className = "eo-artspace-library-grid";
    grid.setAttribute("role", "group"); grid.setAttribute("aria-label", "디자인 라이브러리");
    body.appendChild(grid);
    const statusRow = document.createElement("div"); statusRow.className = "dialog-status-row";
    const status = document.createElement("span"); status.id = "slide-artspace-library-status"; status.className = "dialog-status"; status.setAttribute("role", "status"); status.setAttribute("aria-live", "polite");
    statusRow.appendChild(status); body.appendChild(statusRow);
    const footer = document.createElement("div"); footer.className = "dialog-footer";
    const cancel = document.createElement("button"); cancel.type = "button"; cancel.className = "dialog-btn"; cancel.setAttribute("data-dialog-close", ""); cancel.textContent = "닫기";
    footer.appendChild(cancel);
    wrap.appendChild(title); wrap.appendChild(body); wrap.appendChild(footer);
    dialog.appendChild(wrap);
    document.body.appendChild(dialog);
    close.addEventListener("click", () => closeModal(dialog));
    cancel.addEventListener("click", () => closeModal(dialog));
    dialog._eoStatus = status;
    return dialog;
  }

  function openLibrary() {
    const dialog = ensureLibraryDialog();
    const grid = dialog.querySelector("#slide-artspace-library-grid");
    const status = dialog._eoStatus;
    const themes = host.__CONSORSOFFICE_SLIDE_THEMES__?.THEMES || [];
    status.textContent = "";
    grid.replaceChildren();
    for (const theme of themes) {
      const card = document.createElement("button");
      card.type = "button";
      card.className = "dialog-btn eo-artspace-library-card";
      card.dataset.themeId = theme.id;
      card.setAttribute("aria-label", theme.name);
      card.title = theme.name;
      const preview = document.createElement("span");
      preview.className = "eo-artspace-library-preview";
      const colors = theme.colors || [];
      const bg = theme.background?.kind === "gradient" ? theme.background.from : theme.background?.color || "FFFFFF";
      preview.style.background = "#" + bg;
      const sample = document.createElement("span");
      sample.className = "eo-artspace-library-sample";
      sample.textContent = "가가";
      sample.style.color = "#" + (theme.masterDefaults?.titleColor || "1F2937");
      preview.appendChild(sample);
      const bar = document.createElement("span");
      bar.className = "eo-artspace-library-bar";
      for (const hex of colors.slice(4, 8)) {
        const chip = document.createElement("span");
        chip.style.background = "#" + hex;
        bar.appendChild(chip);
      }
      preview.appendChild(bar);
      card.appendChild(preview);
      const cap = document.createElement("span");
      cap.className = "eo-artspace-library-caption";
      cap.textContent = theme.name;
      card.appendChild(cap);
      card.addEventListener("click", () => {
        void Promise.resolve(host.__CONSORSOFFICE_SLIDE_THEMES_UI__?.applyThemeWithUndo?.(theme, { applyBackground: true })).then(() => {
          feedback("테마 적용: " + theme.name);
          closeModal(dialog);
        });
      });
      grid.appendChild(card);
    }
    openModal(dialog);
    return true;
  }

  function ensureGuideDialog() {
    let dialog = byId("slide-artspace-guide-dialog");
    if (dialog) return dialog;
    dialog = document.createElement("dialog");
    dialog.id = "slide-artspace-guide-dialog";
    dialog.className = "tool-dialog";
    dialog.setAttribute("aria-labelledby", "slide-artspace-guide-title");
    const wrap = document.createElement("div"); wrap.className = "dialog-wrap";
    const title = document.createElement("div"); title.className = "dialog-title";
    const span = document.createElement("span"); span.id = "slide-artspace-guide-title"; span.textContent = "아트 스페이스 사용자 가이드";
    const close = document.createElement("button"); close.type = "button"; close.className = "dialog-close"; close.setAttribute("data-dialog-close", ""); close.setAttribute("aria-label", "닫기"); close.textContent = "×";
    title.appendChild(span); title.appendChild(close);
    const body = document.createElement("div"); body.className = "dialog-body";
    const list = document.createElement("ul"); list.className = "dialog-list"; list.id = "slide-artspace-guide-list";
    for (const line of [
      "디자인 라이브러리에서 테마를 골라 슬라이드 전체의 색과 배경을 바꿀 수 있습니다.",
      "클래스모피즘과 뉴모피즘 메뉴에서 배경과 도형 그림자 스타일을 적용할 수 있습니다.",
      "디자인 리소스에서 클립아트를 골라 현재 슬라이드에 그림으로 넣을 수 있습니다.",
    ]) {
      const li = document.createElement("li");
      li.textContent = line;
      list.appendChild(li);
    }
    body.appendChild(list);
    const footer = document.createElement("div"); footer.className = "dialog-footer";
    const ok = document.createElement("button"); ok.type = "button"; ok.className = "dialog-btn dialog-btn-primary"; ok.setAttribute("data-dialog-close", ""); ok.textContent = "확인";
    footer.appendChild(ok);
    wrap.appendChild(title); wrap.appendChild(body); wrap.appendChild(footer);
    dialog.appendChild(wrap);
    document.body.appendChild(dialog);
    close.addEventListener("click", () => closeModal(dialog));
    ok.addEventListener("click", () => closeModal(dialog));
    return dialog;
  }

  // ---- Needs / state ----------------------------------------------------------------------------

  function needsState() {
    const cv = canvas();
    const selected = cv?.getSelectedElement?.() || null;
    const kind = selected?.kind || "";
    const ink = document.querySelectorAll("#slide-ink-layer [data-eo-ink-id]").length;
    return {
      "slide-object": Boolean(selected) || (cv?.getSelectedIds?.().length || 0) > 0,
      "slide-text": kind === "textbox" || kind === "shape" || kind === "table",
      "slide-ink": ink > 0,
    };
  }

  function updateNeeds(btn) {
    if (!btn?.dataset?.eoRibbonNeeds) return;
    const state = needsState();
    const need = btn.dataset.eoRibbonNeeds;
    if (!Object.prototype.hasOwnProperty.call(state, need)) return;
    const disabled = !state[need];
    if (btn.disabled !== disabled) btn.disabled = disabled;
    if (disabled && btn.getAttribute("aria-disabled") !== "true") btn.setAttribute("aria-disabled", "true");
    else if (!disabled && btn.hasAttribute("aria-disabled")) btn.removeAttribute("aria-disabled");
  }

  function sync(module, key) {
    if (module !== "SLIDE") return;
    for (const btn of document.querySelectorAll("#eo-ribbon-tab-body .eo-ribbon-btn[data-eo-ribbon-needs]")) updateNeeds(btn);
    if (key === "pen") {
      const pen = host.__CONSORSOFFICE_SLIDE_PEN__;
      const tool = pen?.state?.tool || "";
      for (const btn of document.querySelectorAll('#eo-ribbon-tab-body .eo-ribbon-btn[data-eo-command^="slide.pen."]')) {
        const cmd = btn.dataset.eoCommand || "";
        const toolId = cmd.startsWith("slide.pen.tool:") ? cmd.slice(15) : "";
        const active = cmd === "slide.pen.lasso" ? tool === "lasso" : toolId === tool;
        const pressed = String(active);
        if (btn.getAttribute("aria-pressed") !== pressed && !(btn.disabled && active)) btn.setAttribute("aria-pressed", pressed);
      }
    }
  }

  function decorateTab(module, key, body) {
    if (module !== "SLIDE") return;
    for (const btn of body.querySelectorAll(".eo-ribbon-btn[data-eo-ribbon-needs]")) updateNeeds(btn);
    if (key === "design") {
      const gallery = body.querySelector(".eo-ribbon-theme-gallery");
      const themeGroup = [...body.querySelectorAll(":scope > .eo-ribbon-tab-group")].find((g) => g.querySelector('[data-eo-ribbon-menu="slide.colors-menu"]'));
      if (gallery && themeGroup && gallery.compareDocumentPosition(themeGroup) & 2) body.insertBefore(themeGroup, gallery.nextSibling);
      body.querySelectorAll('.eo-ribbon-btn[data-eo-ribbon-menu^="slide."]').forEach((btn) => btn.setAttribute("aria-expanded", btn.getAttribute("aria-expanded") || "false"));
    }
    if (key === "pen") {
      for (const btn of body.querySelectorAll('.eo-ribbon-btn[data-eo-command^="slide.pen."]')) {
        btn.setAttribute("aria-pressed", btn.dataset.eoCommand === "slide.pen.show" ? "true" : "false");
      }
    }
    if (key === "artspace") {
      for (const btn of body.querySelectorAll('.eo-ribbon-btn[data-eo-ribbon-menu^="slide.artspace."]')) btn.setAttribute("aria-expanded", "false");
    }
  }

  function bindGlobal() {
    const reg = registry();
    const register = (id, fn, label) => reg?.register?.(id, fn, { label });
    register("slide.new-slide-menu", (arg) => openNewSlideMenu(arg), "새 슬라이드");
    register("slide.layout-menu", (arg) => openLayoutMenu(arg), "레이아웃");
    register("slide.picture-menu", (arg) => openPictureMenu(arg), "그림");
    register("slide.chart-menu", (arg) => openChartMenu(arg), "차트");
    register("slide.video-menu", (arg) => openMediaMenu("video", arg), "비디오");
    register("slide.audio-menu", (arg) => openMediaMenu("audio", arg), "오디오");
    register("slide.textbox-menu", (arg) => openTextboxMenu(arg), "텍스트 상자");
    register("slide.colors-menu", (arg) => openColorsMenu(arg), "색");
    register("slide.bgstyle-menu", (arg) => openBgStyleMenu(arg), "배경 스타일");
    register("slide.effects-menu", (arg) => openEffectsMenu(arg), "효과");
    register("slide.size-menu", (arg) => openSizeMenu(arg), "슬라이드 크기");
    register("slide.translate-menu", (arg) => openTranslateMenu(arg), "번역");
    register("slide.comment-delete-menu", (arg) => openCommentDeleteMenu(arg), "삭제");
    register("slide.comments-menu", (arg) => openCommentsMenu(arg), "메모 표시");
    register("slide.clipart-gallery", () => openClipartGallery(), "클립아트");
    register("slide.insert-chart", () => {
      canvas()?.dialogs?.openForRibbonCommand?.("slide-insert-chart");
    }, "차트");
    register("slide.translate", () => openTranslateDialog(), "번역");
    register("slide.artspace.library", () => openLibrary(), "디자인 라이브러리");
    register("slide.artspace.glass", (arg) => openArtMenu("glass", arg), "클래스모피즘");
    register("slide.artspace.neu", (arg) => openArtMenu("neu", arg), "뉴모피즘");
    register("slide.artspace.resources", () => openClipartGallery("slide-artspace-resources-dialog", "디자인 리소스", "디자인 리소스"), "디자인 리소스");
    register("slide.artspace.guide", () => {
      const dialog = ensureGuideDialog();
      openModal(dialog);
      feedback("아트 스페이스 사용자 가이드");
    }, "아트 스페이스 사용자 가이드");
    host.__CONSORSOFFICE_SLIDE_IDENTICAL__ = Object.freeze({
      decorateTab, sync, updateNeeds,
      openTranslateDialog, openClipartGallery, openLibrary,
      applyArtPreset, closeMenus: closeActiveMenu,
    });
  }

  bindGlobal();
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
