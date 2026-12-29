(function (host) {
  "use strict";

  // 파일 ▸ 옵션 (`일반` · `표시` · `언어 교정` · `저장` · `언어` · `접근성` · `고급` · `리본 사용자 지정` ·
  // `빠른 실행 도구 모음` · `보안 센터`, PD-462 + PD-471 + PD-1119).
  // Keeps every existing `표시` behavior 100% intact and wires all 10 tabs backed by localStorage
  // to live editor state (author name/initials, auto-correct, save format, ruler unit, drag-edit,
  // ribbon tab order/visibility, 2-column quick access toolbar customizer, and privacy warnings).

  const STORAGE_KEY = "consorsoffice.doc-options";
  const TAB_MARKS_ATTR = "eoShowTabMarks";
  const RULER_UNIT_ATTR = "eoRulerUnit";
  const MARK_SWITCHES = [
    ["doc-opt-para-marks", "btn-toggle-para-marks", "showParaMarks"],
    ["doc-opt-ctrl-marks", "btn-toggle-ctrl-marks", "showCtrlMarks"],
  ];
  const SAVE_FORMATS = ["docx", "odt", "hwpx", "rtf"];
  const RULER_UNITS = ["cm", "mm", "in", "pt"];
  const PASTE_MODES = ["keep", "merge", "text"];
  const SCREENTIP_STYLES = ["full", "name", "none"];
  const SOUND_SCHEMES = ["modern", "classic"];
  const DOC_LANGUAGES = ["ko-KR", "en-US", "en-GB", "ja-JP", "zh-CN", "zh-TW"];
  const LANGUAGE_NAMES = Object.freeze({
    "ko-KR": "한국어", "en-US": "영어(미국)", "en-GB": "영어(영국)", "ja-JP": "일본어",
    "zh-CN": "중국어(간체)", "zh-TW": "중국어(번체)",
  });
  const RIBBON_TAB_DEFS = Object.freeze([
    ["home", "홈"],
    ["insert", "삽입"],
    ["design", "디자인"],
    ["layout", "레이아웃"],
    ["reference", "참조"],
    ["review", "검토"],
    ["view", "보기"],
    ["pen", "펜"],
    ["ai", "AI 도구"],
  ]);
  const RIBBON_TABS = Object.freeze(RIBBON_TAB_DEFS.map(([k]) => k));
  const RIBBON_TAB_LABELS = Object.freeze(Object.fromEntries(RIBBON_TAB_DEFS));

  const QUICK_CMD_DEFS = Object.freeze([
    ["new", "새로 만들기", "file-plus"],
    ["open", "열기", "folder-open"],
    ["save", "저장", "save"],
    ["undo", "실행 취소", "undo"],
    ["redo", "다시 실행", "redo"],
    ["print", "인쇄", "printer"],
    ["cut", "잘라내기", "cut"],
    ["copy", "복사", "copy"],
    ["paste", "붙여넣기", "paste"],
    ["find", "찾기", "search"],
    ["table", "표", "table"],
    ["comment", "새 메모", "new-note"],
  ]);
  const ALL_QUICK_COMMANDS = Object.freeze(QUICK_CMD_DEFS.map(([k]) => k));
  const DEFAULT_QUICK_COMMANDS = Object.freeze(["new", "open", "save", "undo", "redo", "print"]);
  const QUICK_CMD_MAP = Object.freeze(Object.fromEntries(QUICK_CMD_DEFS.map(([k, label, icon]) => [k, { key: k, label, icon }])));

  const DEFAULTS = Object.freeze({
    // 표시 (PD-462 + PD-1119)
    tabMarks: false,
    showSpaces: false,
    showHighlight: true,
    printBackground: false,
    showPageGap: true,
    showHidden: true,
    showOptionalHyphens: false,
    showAnchors: false,
    showOptionalBreaks: false,
    docTooltips: true,
    printDrawings: true,
    printHidden: false,
    printUpdateFields: false,
    printUpdateLinks: false,
    printDocProps: false,
    // 일반
    userName: "작성자",
    userInitials: "",
    miniToolbar: true,
    livePreview: true,
    screenTipStyle: "full",
    keepPageColor: false,
    // 언어 교정
    autoCorrectQuotes: false,
    autoCorrectArrows: false,
    autoCorrectCap: false,
    // 저장
    defaultSaveFormat: "docx",
    autoRecoverMinutes: 10,
    // 언어 (PD-1119)
    defaultLanguage: "ko-KR",
    // 접근성 (PD-1119, PD-1136)
    a11yLiveCheck: false,
    a11ySound: false,
    a11ySoundScheme: "modern",
    a11yAnimation: true,
    a11yScreenTipShortcuts: true,
    showStartScreen: true,
    a11yExpandHeadings: false,
    // 고급
    rulerUnit: "cm",
    dragDropEdit: true,
    ctrlClickLink: true,
    defaultPasteMode: "keep",
    showBookmarks: false,
    showTextBounds: false,
    // 리본 사용자 지정 / 빠른 실행 도구 모음 (PD-1119)
    hiddenRibbonTabs: Object.freeze([]),
    ribbonTabOrder: RIBBON_TABS,
    hiddenQuickCommands: Object.freeze([]),
    quickCommands: DEFAULT_QUICK_COMMANDS,
    showQuickToolbar: true,
    // 보안 센터 (PD-1119)
    privacyWarnReview: false,
    privacyRemoveOnSave: false,
  });

  let options = { ...DEFAULTS };

  function cleanList(value, allowed) {
    if (!Array.isArray(value)) return [];
    const out = [];
    for (const item of value) {
      if (typeof item === "string" && allowed.includes(item) && !out.includes(item)) out.push(item);
      if (out.length >= allowed.length) break;
    }
    return out;
  }

  function cleanFullOrder(value, allowed) {
    const partial = cleanList(value, allowed);
    for (const item of allowed) {
      if (!partial.includes(item)) partial.push(item);
    }
    return partial;
  }

  function clampInt(v, lo, hi, fallback) {
    if (typeof v === "number") {
      return Number.isInteger(v) && v >= lo && v <= hi ? v : fallback;
    }
    if (typeof v !== "string") return fallback;
    const trimmed = v.trim();
    if (!/^[0-9]+$/.test(trimmed)) return fallback;
    const n = Number(trimmed);
    return Number.isSafeInteger(n) && n >= lo && n <= hi ? n : fallback;
  }

  function cleanStr(v, maxLen, fallback) {
    if (typeof v !== "string") return fallback;
    const s = v.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim();
    if (!s || [...s].length > maxLen) return fallback;
    return s;
  }

  function load() {
    try {
      const storage = host.localStorage;
      const stored = storage?.getItem(STORAGE_KEY);
      const raw = JSON.parse(stored ?? "null");
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        options = { ...DEFAULTS };
        return;
      }
      const hiddenQuick = cleanList(raw.hiddenQuickCommands, DEFAULT_QUICK_COMMANDS);
      const quickCommands = Array.isArray(raw.quickCommands)
        ? cleanList(raw.quickCommands, ALL_QUICK_COMMANDS)
        : DEFAULT_QUICK_COMMANDS.filter((k) => !hiddenQuick.includes(k));
      const derivedHiddenQuick = DEFAULT_QUICK_COMMANDS.filter((k) => !quickCommands.includes(k));
      options = {
        tabMarks: raw.tabMarks === true,
        showSpaces: raw.showSpaces === true,
        showHighlight: raw.showHighlight !== false,
        printBackground: raw.printBackground === true,
        showPageGap: raw.showPageGap !== false,
        showHidden: raw.showHidden !== false,
        showOptionalHyphens: raw.showOptionalHyphens === true,
        showAnchors: raw.showAnchors === true,
        showOptionalBreaks: raw.showOptionalBreaks === true,
        docTooltips: raw.docTooltips !== false,
        printDrawings: raw.printDrawings !== false,
        printHidden: raw.printHidden === true,
        printUpdateFields: raw.printUpdateFields === true,
        printUpdateLinks: raw.printUpdateLinks === true,
        printDocProps: raw.printDocProps === true,
        userName: cleanStr(raw.userName, 64, DEFAULTS.userName),
        userInitials: cleanStr(raw.userInitials, 16, ""),
        miniToolbar: raw.miniToolbar !== false,
        livePreview: raw.livePreview !== false,
        screenTipStyle: SCREENTIP_STYLES.includes(raw.screenTipStyle) ? raw.screenTipStyle : "full",
        keepPageColor: raw.keepPageColor === true,
        autoCorrectQuotes: raw.autoCorrectQuotes === true,
        autoCorrectArrows: raw.autoCorrectArrows === true,
        autoCorrectCap: raw.autoCorrectCap === true,
        defaultSaveFormat: SAVE_FORMATS.includes(raw.defaultSaveFormat) ? raw.defaultSaveFormat : "docx",
        autoRecoverMinutes: clampInt(raw.autoRecoverMinutes, 1, 120, 10),
        defaultLanguage: DOC_LANGUAGES.includes(raw.defaultLanguage) ? raw.defaultLanguage : "ko-KR",
        a11yLiveCheck: raw.a11yLiveCheck === true,
        a11ySound: raw.a11ySound === true,
        a11ySoundScheme: SOUND_SCHEMES.includes(raw.a11ySoundScheme) ? raw.a11ySoundScheme : "modern",
        a11yAnimation: raw.a11yAnimation !== false,
        a11yScreenTipShortcuts: raw.a11yScreenTipShortcuts !== false,
        showStartScreen: raw.showStartScreen !== false,
        a11yExpandHeadings: raw.a11yExpandHeadings === true,
        rulerUnit: RULER_UNITS.includes(raw.rulerUnit) ? raw.rulerUnit : "cm",
        dragDropEdit: raw.dragDropEdit !== false,
        ctrlClickLink: raw.ctrlClickLink !== false,
        defaultPasteMode: PASTE_MODES.includes(raw.defaultPasteMode) ? raw.defaultPasteMode : "keep",
        showBookmarks: raw.showBookmarks === true,
        showTextBounds: raw.showTextBounds === true,
        hiddenRibbonTabs: cleanList(raw.hiddenRibbonTabs, RIBBON_TABS),
        ribbonTabOrder: cleanFullOrder(raw.ribbonTabOrder, RIBBON_TABS),
        hiddenQuickCommands: derivedHiddenQuick,
        quickCommands,
        showQuickToolbar: raw.showQuickToolbar !== false,
        privacyWarnReview: raw.privacyWarnReview === true,
        privacyRemoveOnSave: raw.privacyRemoveOnSave === true,
      };
    } catch {
      options = { ...DEFAULTS };
    }
  }

  function save() {
    try {
      host.localStorage?.setItem(STORAGE_KEY, JSON.stringify(options));
    } catch {
      // A blocked store keeps the choice for this session only.
    }
  }

  // 문서 도구 설명 (PD-1119): hovering a comment, field or tracked revision shows its description when
  // `가리키면 문서 도구 설명 표시` is on. Only titles the dialog set itself are removed when turned off.
  function tooltipFor(el) {
    const ds = el?.dataset || {};
    if (ds.eoCommentId !== undefined) {
      const author = String(ds.eoInitials || "").trim();
      return author ? `메모: ${author}` : "메모";
    }
    if (ds.eoFieldCode !== undefined) {
      const code = String(ds.eoFieldCode || "").trim();
      return code ? `필드: ${code}` : "필드";
    }
    if (ds.eoRevId !== undefined) {
      const author = String(ds.eoRevAuthor || "").trim();
      return author ? `변경 내용: ${author}` : "변경 내용";
    }
    return "";
  }

  function syncDocTooltips() {
    const doc = host.document;
    const editor = doc?.getElementById?.("doc-editor");
    if (!editor?.querySelectorAll) return;
    const showTips = options.docTooltips && options.screenTipStyle !== "none";
    for (const el of editor.querySelectorAll("[data-eo-comment-id], [data-eo-field], [data-eo-rev-id]")) {
      if (showTips) {
        const text = tooltipFor(el);
        if (text && el.dataset.eoOwnTooltip !== "1") {
          el.setAttribute?.("title", text);
          el.dataset.eoOwnTooltip = "1";
        }
      } else if (el.dataset.eoOwnTooltip === "1") {
        el.removeAttribute?.("title");
        delete el.dataset.eoOwnTooltip;
      }
    }
  }

  const MAX_INLINE_MARK_OVERLAY = 1500;
  let inlineMarkFrame = 0;

  // 공백(·) 및 사용자 지정 하이픈(¬) 비파괴 시각 오버레이 (PD-1119): 본문 DOM·선택·실행 취소를 건드리지 않고
  // #doc-editor 바깥 형제 레이어에 표시한다.
  function renderInlineMarksOverlay() {
    const doc = host.document;
    const editor = doc?.getElementById?.("doc-editor");
    const container = editor?.parentElement;
    const existing = doc?.getElementById?.("eo-doc-space-marks");
    const wantSpaces = options.showSpaces || editor?.dataset?.showCtrlMarks === "true";
    const wantHyphens = options.showOptionalHyphens || editor?.dataset?.showCtrlMarks === "true";
    if (!doc || !editor || !container || (!wantSpaces && !wantHyphens)) {
      existing?.remove?.();
      return;
    }
    if (typeof doc.createRange !== "function" || typeof container.getBoundingClientRect !== "function") return;
    const hostRect = container.getBoundingClientRect();
    if (!hostRect || hostRect.width <= 0 || hostRect.height <= 0) return;
    const layer = existing || doc.createElement("div");
    layer.id = "eo-doc-space-marks";
    layer.setAttribute("aria-hidden", "true");
    const frag = doc.createDocumentFragment();
    const range = doc.createRange();
    let count = 0;
    const visit = (node) => {
      if (count >= MAX_INLINE_MARK_OVERLAY) return;
      if (node.nodeType === 3) {
        const text = String(node.nodeValue || "");
        for (let i = 0; i < text.length && count < MAX_INLINE_MARK_OVERLAY; i += 1) {
          const ch = text[i];
          const glyph = wantSpaces && ch === " " ? "\u00B7" : wantHyphens && ch === "\u00AD" ? "\u00AC" : "";
          if (!glyph) continue;
          try {
            range.setStart(node, i);
            range.setEnd(node, i + 1);
            const rect = range.getClientRects?.()?.[0];
            if (!rect || rect.height <= 0) continue;
            const mark = doc.createElement("span");
            mark.className = "eo-mark-dot";
            mark.textContent = glyph;
            mark.style.left = Math.round((rect.left - hostRect.left) * 10) / 10 + "px";
            mark.style.top = Math.round((rect.top - hostRect.top) * 10) / 10 + "px";
            frag.appendChild(mark);
            count += 1;
          } catch {
            // Detached or non-layout text node in synthetic DOM.
          }
        }
        return;
      }
      if (node.nodeType !== 1 || node.hidden) return;
      for (const child of node.childNodes || []) visit(child);
    };
    visit(editor);
    layer.replaceChildren(frag);
    if (!layer.parentElement) container.appendChild(layer);
  }

  function scheduleInlineMarksOverlay() {
    if (inlineMarkFrame) return;
    const run = () => {
      inlineMarkFrame = 0;
      renderInlineMarksOverlay();
    };
    if (typeof host.requestAnimationFrame === "function") inlineMarkFrame = host.requestAnimationFrame(run);
    else run();
  }

  function installInlineMarksListeners() {
    const doc = host.document;
    if (!doc?.addEventListener) return;
    doc.addEventListener("input", (ev) => {
      if ((options.showSpaces || options.showOptionalHyphens || doc.getElementById?.("doc-editor")?.dataset?.showCtrlMarks === "true")
          && ev?.target?.closest?.("#doc-editor")) {
        scheduleInlineMarksOverlay();
      }
    });
    doc.addEventListener("click", (ev) => {
      if (ev?.target?.closest?.("#btn-toggle-ctrl-marks")) scheduleInlineMarksOverlay();
      const link = ev?.target?.closest?.("#doc-editor a[data-eo-link][href]");
      if (link) {
        const wantsCtrl = options.ctrlClickLink !== false;
        const hasMod = Boolean(ev.ctrlKey || ev.metaKey);
        if (!wantsCtrl || hasMod) {
          const href = String(link.getAttribute?.("href") || "");
          const links = host.__CONSORSOFFICE_DOC_LINK__;
          if (href.startsWith("#")) {
            ev.preventDefault?.();
            links?.followAnchor?.(doc.getElementById?.("doc-editor"), href);
          } else {
            const safe = links?.normalizeUrl?.(href);
            if (safe) {
              ev.preventDefault?.();
              const bridge = host.__CONSORSOFFICE_DESKTOP_BRIDGE__;
              if (bridge?.isAvailable?.()) void Promise.resolve(bridge.openLink(safe)).catch(() => {});
              else host.open?.(safe, "_blank", "noopener,noreferrer");
            }
          }
        }
      }
    });
    host.addEventListener?.("resize", () => {
      if (options.showSpaces || options.showOptionalHyphens) scheduleInlineMarksOverlay();
    });
  }

  function applyDomOptions() {
    const doc = host.document;
    const root = doc?.documentElement;
    if (root) {
      root.dataset[TAB_MARKS_ATTR] = String(options.tabMarks);
      root.dataset.eoShowSpaces = String(options.showSpaces);
      root.dataset.eoShowHighlight = String(options.showHighlight);
      root.dataset.eoShowPageGap = String(options.showPageGap);
      root.dataset.eoShowHidden = String(options.showHidden);
      root.dataset.eoShowOptionalHyphens = String(options.showOptionalHyphens);
      root.dataset.eoShowAnchors = String(options.showAnchors);
      root.dataset.eoShowOptionalBreaks = String(options.showOptionalBreaks);
      root.dataset.eoDocTooltips = String(options.docTooltips);
      root.dataset.eoLivePreview = String(options.livePreview);
      root.dataset.eoScreentipStyle = options.screenTipStyle;
      root.dataset.eoKeepPageColor = String(options.keepPageColor);
      root.dataset.eoDefaultLanguage = options.defaultLanguage;
      root.dataset.eoA11yLive = String(options.a11yLiveCheck);
      root.dataset.eoA11ySound = String(options.a11ySound);
      root.dataset.eoA11ySoundScheme = options.a11ySoundScheme;
      root.dataset.eoReduceMotion = String(!options.a11yAnimation);
      root.dataset.eoScreentipShortcuts = String(options.a11yScreenTipShortcuts);
      root.dataset.eoShowStartScreen = String(options.showStartScreen);
      root.dataset.eoExpandHeadings = String(options.a11yExpandHeadings);
      root.dataset[RULER_UNIT_ATTR] = options.rulerUnit;
      root.dataset.eoMiniToolbar = String(options.miniToolbar);
      root.dataset.eoDragEdit = String(options.dragDropEdit);
      root.dataset.eoCtrlClickLink = String(options.ctrlClickLink);
      root.dataset.eoShowBookmarks = String(options.showBookmarks);
      root.dataset.eoShowTextBounds = String(options.showTextBounds);
    }
    if (options.a11yExpandHeadings) {
      const editor = doc?.getElementById?.("doc-editor");
      if (editor?.querySelectorAll) {
        for (const el of editor.querySelectorAll("[data-eo-collapsed]")) delete el.dataset.eoCollapsed;
      }
    }
    syncDocTooltips();
    scheduleInlineMarksOverlay();
    if (doc?.dispatchEvent) {
      const ev = typeof host.CustomEvent === "function"
        ? new host.CustomEvent("eo-doc-options-change")
        : { type: "eo-doc-options-change" };
      doc.dispatchEvent(ev);
    }
  }

  // A dynamically added comment, field or revision gets its description the first time it is hovered.
  function installDocTooltips() {
    const doc = host.document;
    if (!doc?.addEventListener) return;
    doc.addEventListener("mouseover", (ev) => {
      if (!options.docTooltips || options.screenTipStyle === "none") return;
      const target = ev?.target?.closest?.("[data-eo-comment-id], [data-eo-field], [data-eo-rev-id]");
      if (!target || target.dataset.eoOwnTooltip === "1") return;
      const text = tooltipFor(target);
      if (text) {
        target.setAttribute?.("title", text);
        target.dataset.eoOwnTooltip = "1";
      }
    });
  }

  const FRACTION_GLOBAL_RULES = [
    [/(?<![0-9/])1\/2(?![0-9/])/g, "\u00BD"],
    [/(?<![0-9/])1\/4(?![0-9/])/g, "\u00BC"],
    [/(?<![0-9/])3\/4(?![0-9/])/g, "\u00BE"],
  ];

  function autoCorrectText(text) {
    if (typeof text !== "string") return "";
    let out = text;
    if (options.autoCorrectArrows) {
      out = out.replace(/-->/g, "\u2192").replace(/<--/g, "\u2190");
      for (const [re, replacement] of FRACTION_GLOBAL_RULES) out = out.replace(re, replacement);
    }
    if (options.autoCorrectQuotes) {
      out = out
        .replace(/(^|[\s(])"([^\s"\n][^"\n]*)"/g, "$1\u201C$2\u201D")
        .replace(/(^|[\s(])'([^\s'\n][^'\n]*)'/g, "$1\u2018$2\u2019");
    }
    if (options.autoCorrectCap) {
      out = out.replace(/(^|[.!?]\s+|\n\s*)([a-z])/g, (_, pre, ch) => pre + ch.toUpperCase());
    }
    return out;
  }

  function autoCorrectAtCaret(prefix, atNodeStart = true) {
    if (typeof prefix !== "string") return "";
    let out = prefix;
    if (options.autoCorrectArrows) {
      out = out.replace(/(?:-->|<--)$/, (tok) => (tok === "-->" ? "\u2192" : "\u2190"));
      out = out.replace(/(?<![0-9/])(?:1\/2|1\/4|3\/4)$/, (tok) =>
        tok === "1/2" ? "\u00BD" : tok === "1/4" ? "\u00BC" : "\u00BE"
      );
    }
    if (options.autoCorrectQuotes) {
      const dqRe = atNodeStart ? /(^|[\s(])"([^\s"\n][^"\n]*)"$/ : /([\s(])"([^\s"\n][^"\n]*)"$/;
      const sqRe = atNodeStart ? /(^|[\s(])'([^\s'\n][^'\n]*)'$/ : /([\s(])'([^\s'\n][^'\n]*)'$/;
      out = out.replace(dqRe, "$1\u201C$2\u201D").replace(sqRe, "$1\u2018$2\u2019");
    }
    if (options.autoCorrectCap) {
      const capRe = atNodeStart ? /(^|[.!?]\s+|\n\s*)([a-z])$/ : /([.!?]\s+|\n\s*)([a-z])$/;
      out = out.replace(capRe, (_, pre, ch) => pre + ch.toUpperCase());
    }
    return out;
  }

  function install(env0) {
    const document = env0.document;
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(document);
    let env = env0;

    // Draft lists for Ribbon tab order/visibility and 2-column QAT customizer while the dialog is open.
    let draftRibbonOrder = [...RIBBON_TABS];
    let draftHiddenTabs = new Set();
    let selectedRibbonKey = RIBBON_TABS[0];

    let draftQuickActive = [...DEFAULT_QUICK_COMMANDS];
    let selectedQuickAvail = ALL_QUICK_COMMANDS[0];
    let selectedQuickActive = DEFAULT_QUICK_COMMANDS[0];

    const tabs = Array.from(document.querySelectorAll("#doc-options-dialog .dialog-tab"));
    const panels = Array.from(document.querySelectorAll("#doc-options-dialog [data-opt-panel]"));
    const activateTab = (tabName) => {
      for (const tab of tabs) {
        const on = tab.dataset.optTab === tabName;
        tab.classList.toggle("active", on);
        tab.setAttribute("aria-selected", on ? "true" : "false");
      }
      for (const panel of panels) panel.hidden = panel.dataset.optPanel !== tabName;
    };
    for (const tab of tabs) {
      tab.addEventListener("click", () => activateTab(tab.dataset.optTab || "general"));
    }

    const syncRibbonMoveButtons = () => {
      const idx = draftRibbonOrder.indexOf(selectedRibbonKey);
      const upBtn = document.getElementById("btn-doc-opt-ribbon-up");
      const dnBtn = document.getElementById("btn-doc-opt-ribbon-down");
      if (upBtn) upBtn.disabled = idx <= 0;
      if (dnBtn) dnBtn.disabled = idx < 0 || idx >= draftRibbonOrder.length - 1;
    };

    const renderRibbonList = () => {
      const box = document.getElementById("doc-opt-ribbon-tabs");
      if (!box) return;
      box.replaceChildren();
      for (const key of draftRibbonOrder) {
        const row = document.createElement("div");
        row.className = "doc-opt-order-item" + (key === selectedRibbonKey ? " active" : "");
        row.setAttribute("role", "option");
        row.setAttribute("aria-selected", key === selectedRibbonKey ? "true" : "false");
        row.dataset.ribbonOrderKey = key;
        const label = document.createElement("label");
        label.className = "dialog-checkbox";
        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.setAttribute("type", "checkbox");
        cb.setAttribute("data-ribbon-tab-key", key);
        cb.checked = !draftHiddenTabs.has(key);
        cb.addEventListener("change", () => {
          if (cb.checked) draftHiddenTabs.delete(key);
          else draftHiddenTabs.add(key);
        });
        const span = document.createElement("span");
        span.textContent = RIBBON_TAB_LABELS[key] || key;
        label.appendChild(cb);
        label.appendChild(span);
        row.appendChild(label);
        row.addEventListener("click", () => {
          selectedRibbonKey = key;
          for (const child of box.querySelectorAll("[data-ribbon-order-key]")) {
            const on = child.dataset.ribbonOrderKey === selectedRibbonKey;
            child.classList.toggle("active", on);
            child.setAttribute("aria-selected", on ? "true" : "false");
          }
          syncRibbonMoveButtons();
        });
        box.appendChild(row);
      }
      syncRibbonMoveButtons();
    };

    const syncDraftHiddenFromDom = () => {
      const box = document.getElementById("doc-opt-ribbon-tabs");
      if (!box) return;
      for (const cb of box.querySelectorAll("[data-ribbon-tab-key]")) {
        const key = cb.getAttribute("data-ribbon-tab-key");
        if (!key) continue;
        if (cb.checked) draftHiddenTabs.delete(key);
        else draftHiddenTabs.add(key);
      }
    };

    const moveRibbonSelected = (delta) => {
      syncDraftHiddenFromDom();
      const idx = draftRibbonOrder.indexOf(selectedRibbonKey);
      const next = idx + delta;
      if (idx < 0 || next < 0 || next >= draftRibbonOrder.length) return;
      const copy = [...draftRibbonOrder];
      [copy[idx], copy[next]] = [copy[next], copy[idx]];
      draftRibbonOrder = copy;
      renderRibbonList();
    };

    const makeQatItem = (key, selected, onClick) => {
      const meta = QUICK_CMD_MAP[key];
      const item = document.createElement("button");
      item.type = "button";
      item.className = "doc-opt-qat-item" + (selected ? " active" : "");
      item.setAttribute("role", "option");
      item.setAttribute("aria-selected", selected ? "true" : "false");
      item.dataset.quickCmdKey = key;
      const glyph = document.createElement("span");
      glyph.className = "doc-opt-cmd-glyph";
      glyph.dataset.icon = meta?.icon || "file-plus";
      glyph.setAttribute("aria-hidden", "true");
      const text = document.createElement("span");
      text.textContent = meta?.label || key;
      item.appendChild(glyph);
      item.appendChild(text);
      item.addEventListener("click", onClick);
      return item;
    };

    const renderQuickDual = () => {
      const availBox = document.getElementById("doc-opt-quick-available");
      const activeBox = document.getElementById("doc-opt-quick-commands");
      if (!availBox || !activeBox) return;
      if (!ALL_QUICK_COMMANDS.includes(selectedQuickAvail)) selectedQuickAvail = ALL_QUICK_COMMANDS[0];
      if (draftQuickActive.length > 0 && !draftQuickActive.includes(selectedQuickActive)) {
        selectedQuickActive = draftQuickActive[0];
      }
      availBox.replaceChildren(
        ...ALL_QUICK_COMMANDS.map((key) =>
          makeQatItem(key, key === selectedQuickAvail, () => {
            selectedQuickAvail = key;
            renderQuickDual();
          }),
        ),
      );
      activeBox.replaceChildren(
        ...draftQuickActive.map((key) =>
          makeQatItem(key, key === selectedQuickActive, () => {
            selectedQuickActive = key;
            renderQuickDual();
          }),
        ),
      );
      const addBtn = document.getElementById("btn-doc-opt-quick-add");
      const remBtn = document.getElementById("btn-doc-opt-quick-remove");
      const upBtn = document.getElementById("btn-doc-opt-quick-up");
      const dnBtn = document.getElementById("btn-doc-opt-quick-down");
      const activeIdx = draftQuickActive.indexOf(selectedQuickActive);
      if (addBtn) addBtn.disabled = !selectedQuickAvail || draftQuickActive.includes(selectedQuickAvail);
      if (remBtn) remBtn.disabled = activeIdx < 0;
      if (upBtn) upBtn.disabled = activeIdx <= 0;
      if (dnBtn) dnBtn.disabled = activeIdx < 0 || activeIdx >= draftQuickActive.length - 1;
      host.__CONSORSOFFICE_ICONS__?.applyIcons?.(document, availBox);
      host.__CONSORSOFFICE_ICONS__?.applyIcons?.(document, activeBox);
    };

    const currentDocLanguage = () => {
      const meta = host.__CONSORSOFFICE_SAVE_DOC_META__;
      const lang = meta?.readWordMeta?.(env.editor?.dataset?.eoWordMeta)?.language;
      return DOC_LANGUAGES.includes(lang) ? lang : options.defaultLanguage;
    };

    document.getElementById("btn-doc-opt-proof-check")?.addEventListener("click", () => {
      kit.closeDialog("doc-options-dialog");
      host.dispatchEvent?.(new host.CustomEvent("consorsoffice:doc-proof-open"));
    });
    document.getElementById("btn-doc-opt-ribbon-up")?.addEventListener("click", () => moveRibbonSelected(-1));
    document.getElementById("btn-doc-opt-ribbon-down")?.addEventListener("click", () => moveRibbonSelected(1));
    document.getElementById("btn-doc-opt-ribbon-reset")?.addEventListener("click", () => {
      draftRibbonOrder = [...RIBBON_TABS];
      draftHiddenTabs = new Set();
      selectedRibbonKey = RIBBON_TABS[0];
      renderRibbonList();
    });
    document.getElementById("btn-doc-opt-quick-add")?.addEventListener("click", () => {
      if (!selectedQuickAvail || draftQuickActive.includes(selectedQuickAvail)) return;
      draftQuickActive = [...draftQuickActive, selectedQuickAvail];
      selectedQuickActive = selectedQuickAvail;
      renderQuickDual();
    });
    document.getElementById("btn-doc-opt-quick-remove")?.addEventListener("click", () => {
      const idx = draftQuickActive.indexOf(selectedQuickActive);
      if (idx < 0) return;
      draftQuickActive = draftQuickActive.filter((k) => k !== selectedQuickActive);
      selectedQuickActive = draftQuickActive[Math.min(idx, draftQuickActive.length - 1)] || "";
      renderQuickDual();
    });
    document.getElementById("btn-doc-opt-quick-up")?.addEventListener("click", () => {
      const idx = draftQuickActive.indexOf(selectedQuickActive);
      if (idx <= 0) return;
      const copy = [...draftQuickActive];
      [copy[idx - 1], copy[idx]] = [copy[idx], copy[idx - 1]];
      draftQuickActive = copy;
      renderQuickDual();
    });
    document.getElementById("btn-doc-opt-quick-down")?.addEventListener("click", () => {
      const idx = draftQuickActive.indexOf(selectedQuickActive);
      if (idx < 0 || idx >= draftQuickActive.length - 1) return;
      const copy = [...draftQuickActive];
      [copy[idx], copy[idx + 1]] = [copy[idx + 1], copy[idx]];
      draftQuickActive = copy;
      renderQuickDual();
    });
    document.getElementById("btn-doc-opt-quick-reset")?.addEventListener("click", () => {
      draftQuickActive = [...DEFAULT_QUICK_COMMANDS];
      selectedQuickActive = DEFAULT_QUICK_COMMANDS[0];
      kit.setChecked("doc-opt-quick-show", true);
      renderQuickDual();
    });

    const syncSoundSchemeDisabled = () => {
      const soundCb = document.getElementById("doc-opt-a11y-sound");
      const schemeSel = document.getElementById("doc-opt-a11y-sound-scheme");
      if (schemeSel) schemeSel.disabled = !soundCb?.checked;
    };
    document.getElementById("doc-opt-a11y-sound")?.addEventListener("change", syncSoundSchemeDisabled);

    let syncingScreenTip = false;
    const syncScreenTipPair = (sourceId, targetId) => {
      if (syncingScreenTip) return;
      const src = document.getElementById(sourceId);
      const dst = document.getElementById(targetId);
      if (!src || !dst) return;
      const val = SCREENTIP_STYLES.includes(src.value) ? src.value : "full";
      if (dst.value === val) return;
      syncingScreenTip = true;
      try {
        kit.setSelect(targetId, val);
      } finally {
        syncingScreenTip = false;
      }
    };
    document.getElementById("doc-opt-screentip-style")?.addEventListener("change", () =>
      syncScreenTipPair("doc-opt-screentip-style", "doc-opt-a11y-screentip-style"));
    document.getElementById("doc-opt-a11y-screentip-style")?.addEventListener("change", () =>
      syncScreenTipPair("doc-opt-a11y-screentip-style", "doc-opt-screentip-style"));

    document.getElementById("btn-doc-opt-ok")?.addEventListener("click", () => {
      for (const [checkId, buttonId, key] of MARK_SWITCHES) {
        if (kit.checked(checkId) !== (env.editor?.dataset?.[key] === "true")) document.getElementById(buttonId)?.click();
      }
      const language = DOC_LANGUAGES.includes(kit.val("doc-opt-language")) ? kit.val("doc-opt-language") : "ko-KR";
      const themeChoice = kit.val("doc-opt-theme");
      if (themeChoice && host.__CONSORSOFFICE_THEME__?.getMode?.() !== themeChoice) {
        host.__CONSORSOFFICE_THEME__?.setMode?.(themeChoice);
      }
      // Read live checkbox state from the DOM too so direct test mutations on checkboxes stay honored.
      const ribbonBox = document.getElementById("doc-opt-ribbon-tabs");
      const hiddenTabsFromDom = ribbonBox?.querySelectorAll
        ? Array.from(ribbonBox.querySelectorAll("[data-ribbon-tab-key]"))
            .filter((el) => !el.checked)
            .map((el) => el.getAttribute("data-ribbon-tab-key"))
        : [...draftHiddenTabs];
      const nextQuick = cleanList(draftQuickActive, ALL_QUICK_COMMANDS);
      const nextHiddenQuick = DEFAULT_QUICK_COMMANDS.filter((k) => !nextQuick.includes(k));
      const a11yTipSel = document.getElementById("doc-opt-a11y-screentip-style");
      const genTipVal = kit.val("doc-opt-screentip-style");
      const a11yTipVal = a11yTipSel ? kit.val("doc-opt-a11y-screentip-style") : genTipVal;
      const rawTip = a11yTipVal !== options.screenTipStyle ? a11yTipVal : genTipVal;
      const tipStyle = SCREENTIP_STYLES.includes(rawTip) ? rawTip : "full";
      const soundScheme = SOUND_SCHEMES.includes(kit.val("doc-opt-a11y-sound-scheme"))
        ? kit.val("doc-opt-a11y-sound-scheme")
        : "modern";
      options = {
        tabMarks: kit.checked("doc-opt-tab-marks"),
        showSpaces: kit.checked("doc-opt-show-spaces"),
        showHighlight: kit.checked("doc-opt-show-highlight"),
        printBackground: kit.checked("doc-opt-print-background"),
        showPageGap: kit.checked("doc-opt-show-page-gap"),
        showHidden: kit.checked("doc-opt-show-hidden"),
        showOptionalHyphens: kit.checked("doc-opt-show-opt-hyphens"),
        showAnchors: kit.checked("doc-opt-show-anchors"),
        showOptionalBreaks: kit.checked("doc-opt-show-opt-breaks"),
        docTooltips: kit.checked("doc-opt-doc-tooltips"),
        printDrawings: kit.checked("doc-opt-print-drawings"),
        printHidden: kit.checked("doc-opt-print-hidden"),
        printUpdateFields: kit.checked("doc-opt-print-update-fields"),
        printUpdateLinks: kit.checked("doc-opt-print-update-links"),
        printDocProps: kit.checked("doc-opt-print-doc-props"),
        userName: cleanStr(kit.val("doc-opt-user-name"), 64, DEFAULTS.userName),
        userInitials: cleanStr(kit.val("doc-opt-user-initials"), 16, ""),
        miniToolbar: kit.checked("doc-opt-mini-toolbar"),
        livePreview: kit.checked("doc-opt-live-preview"),
        screenTipStyle: tipStyle,
        keepPageColor: kit.checked("doc-opt-keep-page-color"),
        autoCorrectQuotes: kit.checked("doc-opt-ac-quotes"),
        autoCorrectArrows: kit.checked("doc-opt-ac-arrows"),
        autoCorrectCap: kit.checked("doc-opt-ac-cap"),
        defaultSaveFormat: SAVE_FORMATS.includes(kit.val("doc-opt-save-fmt")) ? kit.val("doc-opt-save-fmt") : "docx",
        autoRecoverMinutes: clampInt(kit.val("doc-opt-autorecover-min"), 1, 120, 10),
        defaultLanguage: language,
        a11yLiveCheck: kit.checked("doc-opt-a11y-live"),
        a11ySound: kit.checked("doc-opt-a11y-sound"),
        a11ySoundScheme: soundScheme,
        a11yAnimation: kit.checked("doc-opt-a11y-animation"),
        a11yScreenTipShortcuts: kit.checked("doc-opt-a11y-shortcuts"),
        showStartScreen: kit.checked("doc-opt-a11y-start-screen"),
        a11yExpandHeadings: kit.checked("doc-opt-a11y-expand-headings"),
        rulerUnit: RULER_UNITS.includes(kit.val("doc-opt-ruler-unit")) ? kit.val("doc-opt-ruler-unit") : "cm",
        dragDropEdit: kit.checked("doc-opt-drag-edit"),
        ctrlClickLink: kit.checked("doc-opt-ctrl-click-link"),
        defaultPasteMode: PASTE_MODES.includes(kit.val("doc-opt-paste-mode")) ? kit.val("doc-opt-paste-mode") : "keep",
        showBookmarks: kit.checked("doc-opt-show-bookmarks"),
        showTextBounds: kit.checked("doc-opt-show-text-bounds"),
        hiddenRibbonTabs: cleanList(hiddenTabsFromDom, RIBBON_TABS),
        ribbonTabOrder: cleanFullOrder(draftRibbonOrder, RIBBON_TABS),
        hiddenQuickCommands: nextHiddenQuick,
        quickCommands: nextQuick,
        showQuickToolbar: kit.checked("doc-opt-quick-show"),
        privacyWarnReview: kit.checked("doc-opt-privacy-warn-review"),
        privacyRemoveOnSave: kit.checked("doc-opt-privacy-remove-save"),
      };
      save();
      applyDocumentLanguage(env.editor, language);
      kit.closeDialog("doc-options-dialog");
      applyDomOptions();
      if (options.a11ySound) playFeedbackSound("confirm");
    });

    return (e) => {
      env = e;
      for (const [checkId, , key] of MARK_SWITCHES) kit.setChecked(checkId, e.editor?.dataset?.[key] === "true");
      kit.setChecked("doc-opt-tab-marks", options.tabMarks);
      kit.setChecked("doc-opt-show-spaces", options.showSpaces);
      kit.setChecked("doc-opt-show-highlight", options.showHighlight);
      kit.setChecked("doc-opt-print-background", options.printBackground);
      kit.setChecked("doc-opt-show-page-gap", options.showPageGap);
      kit.setChecked("doc-opt-show-hidden", options.showHidden);
      kit.setChecked("doc-opt-show-opt-hyphens", options.showOptionalHyphens);
      kit.setChecked("doc-opt-show-anchors", options.showAnchors);
      kit.setChecked("doc-opt-show-opt-breaks", options.showOptionalBreaks);
      kit.setChecked("doc-opt-doc-tooltips", options.docTooltips);
      kit.setChecked("doc-opt-print-drawings", options.printDrawings);
      kit.setChecked("doc-opt-print-hidden", options.printHidden);
      kit.setChecked("doc-opt-print-update-fields", options.printUpdateFields);
      kit.setChecked("doc-opt-print-update-links", options.printUpdateLinks);
      kit.setChecked("doc-opt-print-doc-props", options.printDocProps);
      kit.setVal("doc-opt-user-name", options.userName);
      kit.setVal("doc-opt-user-initials", options.userInitials);
      kit.setChecked("doc-opt-mini-toolbar", options.miniToolbar);
      kit.setChecked("doc-opt-live-preview", options.livePreview);
      kit.setSelect("doc-opt-screentip-style", options.screenTipStyle);
      kit.setSelect("doc-opt-theme", host.__CONSORSOFFICE_THEME__?.getMode?.() || "system");
      kit.setChecked("doc-opt-keep-page-color", options.keepPageColor);
      kit.setChecked("doc-opt-ac-quotes", options.autoCorrectQuotes);
      kit.setChecked("doc-opt-ac-arrows", options.autoCorrectArrows);
      kit.setChecked("doc-opt-ac-cap", options.autoCorrectCap);
      kit.setSelect("doc-opt-save-fmt", options.defaultSaveFormat);
      kit.setVal("doc-opt-autorecover-min", String(options.autoRecoverMinutes));
      kit.setSelect("doc-opt-language", currentDocLanguage());
      kit.setChecked("doc-opt-a11y-live", options.a11yLiveCheck);
      kit.setChecked("doc-opt-a11y-sound", options.a11ySound);
      kit.setSelect("doc-opt-a11y-sound-scheme", options.a11ySoundScheme);
      syncSoundSchemeDisabled();
      kit.setChecked("doc-opt-a11y-animation", options.a11yAnimation);
      kit.setSelect("doc-opt-a11y-screentip-style", options.screenTipStyle);
      kit.setChecked("doc-opt-a11y-shortcuts", options.a11yScreenTipShortcuts);
      kit.setChecked("doc-opt-a11y-start-screen", options.showStartScreen);
      kit.setChecked("doc-opt-a11y-expand-headings", options.a11yExpandHeadings);
      kit.setSelect("doc-opt-ruler-unit", options.rulerUnit);
      kit.setChecked("doc-opt-drag-edit", options.dragDropEdit);
      kit.setChecked("doc-opt-ctrl-click-link", options.ctrlClickLink);
      kit.setSelect("doc-opt-paste-mode", options.defaultPasteMode);
      kit.setChecked("doc-opt-show-bookmarks", options.showBookmarks);
      kit.setChecked("doc-opt-show-text-bounds", options.showTextBounds);
      draftRibbonOrder = cleanFullOrder(options.ribbonTabOrder, RIBBON_TABS);
      draftHiddenTabs = new Set(options.hiddenRibbonTabs);
      selectedRibbonKey = draftRibbonOrder[0] || RIBBON_TABS[0];
      renderRibbonList();
      draftQuickActive = cleanList(options.quickCommands, ALL_QUICK_COMMANDS);
      selectedQuickAvail = ALL_QUICK_COMMANDS.find((k) => !draftQuickActive.includes(k)) || ALL_QUICK_COMMANDS[0];
      selectedQuickActive = draftQuickActive[0] || "";
      kit.setChecked("doc-opt-quick-show", options.showQuickToolbar);
      renderQuickDual();
      kit.setChecked("doc-opt-privacy-warn-review", options.privacyWarnReview);
      kit.setChecked("doc-opt-privacy-remove-save", options.privacyRemoveOnSave);
      activateTab("general");
      kit.openDialog("doc-options-dialog");
      host.__CONSORSOFFICE_ICONS__?.applyIcons?.(document, document.getElementById("doc-options-dialog"));
      bindTrustCenter();
    };
  }

  function bindTrustCenter() {
    const doc = host.document;
    const btn = doc?.getElementById?.("btn-doc-opt-privacy-check");
    if (!doc || !btn || doc.__eoTrustCenterBound) return;
    doc.__eoTrustCenterBound = true;
    btn.addEventListener?.("click", () => {
      host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__?.(doc)?.closeDialog?.("doc-options-dialog");
      void host.__CONSORSOFFICE_LAYOUT_LINT__?.open?.();
    });
  }

  // 언어 탭의 문서 교정 언어: 지금 문서의 `eoWordMeta.language`에 기록하고 저장 왕복에 실린다.
  function applyDocumentLanguage(editor, language) {
    const meta = host.__CONSORSOFFICE_SAVE_DOC_META__;
    if (!editor || !meta || !DOC_LANGUAGES.includes(language)) return false;
    const settings = meta.readWordMeta(editor.dataset?.eoWordMeta);
    if (settings.language === language) return false;
    settings.language = language;
    const packed = meta.packWordMeta(settings);
    if (packed) editor.dataset.eoWordMeta = packed;
    else delete editor.dataset.eoWordMeta;
    const lang = host.document?.getElementById?.("status-doc-language");
    if (lang) lang.textContent = languageLabel(language);
    return true;
  }

  load();
  installDocTooltips();
  installInlineMarksListeners();
  applyDomOptions();

  // 작업 완료 후 소리로 알림 (PD-1136): pure offline Web Audio tone (`modern`: soft sine chime, `classic`: crisp triangle beep).
  let audioCtx = null;
  function playFeedbackSound(kind = "complete") {
    if (!options.a11ySound) return false;
    const AudioCtor = host.AudioContext || host.webkitAudioContext;
    if (typeof AudioCtor !== "function") return true;
    try {
      audioCtx ??= new AudioCtor();
      if (audioCtx.state === "suspended") void audioCtx.resume?.();
      const now = audioCtx.currentTime || 0;
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      const isClassic = options.a11ySoundScheme === "classic";
      osc.type = isClassic ? "triangle" : "sine";
      const baseFreq = kind === "warn" ? 392 : isClassic ? 880 : 523.25;
      osc.frequency.setValueAtTime(baseFreq, now);
      if (!isClassic && kind !== "warn") osc.frequency.setValueAtTime(659.25, now + 0.035);
      gain.gain.setValueAtTime(0.04, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + (isClassic ? 0.055 : 0.08));
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(now);
      osc.stop(now + (isClassic ? 0.06 : 0.085));
      return true;
    } catch {
      return false;
    }
  }

  function languageLabel(code) {
    return LANGUAGE_NAMES[DOC_LANGUAGES.includes(code) ? code : options.defaultLanguage] || LANGUAGE_NAMES["ko-KR"];
  }

  function setTabMarks(shown) {
    if (typeof shown !== "boolean") return options.tabMarks;
    options = { ...options, tabMarks: shown };
    save();
    applyDomOptions();
    return options.tabMarks;
  }

  function setShowSpaces(shown) {
    if (typeof shown !== "boolean") return options.showSpaces;
    options = { ...options, showSpaces: shown };
    save();
    applyDomOptions();
    return options.showSpaces;
  }

  function setShowAnchors(shown) {
    if (typeof shown !== "boolean") return options.showAnchors;
    options = { ...options, showAnchors: shown };
    save();
    applyDomOptions();
    return options.showAnchors;
  }

  let open = null;
  host.__CONSORSOFFICE_DOC_WORD_COMMANDS__?.register("doc-options", (env) => {
    open ??= install(env);
    open(env);
  });

  host.__CONSORSOFFICE_DOC_OPTIONS__ = {
    printBackground: () => options.printBackground,
    savePdfField: () => (options.printBackground ? { pdf: { printBackground: true } } : {}),
    getAll: () => ({ ...options }),
    userName: () => options.userName,
    userInitials: () => options.userInitials,
    miniToolbar: () => options.miniToolbar,
    livePreview: () => options.livePreview,
    screenTipStyle: () => options.screenTipStyle,
    keepPageColor: () => options.keepPageColor,
    autoRecoverMinutes: () => options.autoRecoverMinutes,
    defaultSaveFormat: () => options.defaultSaveFormat,
    rulerUnit: () => options.rulerUnit,
    dragDropEdit: () => options.dragDropEdit,
    ctrlClickLink: () => options.ctrlClickLink,
    defaultPasteMode: () => options.defaultPasteMode,
    showBookmarks: () => options.showBookmarks,
    showTextBounds: () => options.showTextBounds,
    tabMarks: () => options.tabMarks,
    showSpaces: () => options.showSpaces,
    showHighlight: () => options.showHighlight,
    showPageGap: () => options.showPageGap,
    showHidden: () => options.showHidden,
    showOptionalHyphens: () => options.showOptionalHyphens,
    showAnchors: () => options.showAnchors,
    showOptionalBreaks: () => options.showOptionalBreaks,
    docTooltips: () => options.docTooltips,
    printDrawings: () => options.printDrawings,
    printHidden: () => options.printHidden,
    printUpdateFields: () => options.printUpdateFields,
    printUpdateLinks: () => options.printUpdateLinks,
    printDocProps: () => options.printDocProps,
    defaultLanguage: () => options.defaultLanguage,
    languageLabel,
    a11yLiveCheck: () => options.a11yLiveCheck,
    a11ySound: () => options.a11ySound,
    a11ySoundScheme: () => options.a11ySoundScheme,
    a11yAnimation: () => options.a11yAnimation,
    a11yScreenTipShortcuts: () => options.a11yScreenTipShortcuts,
    showStartScreen: () => options.showStartScreen,
    a11yExpandHeadings: () => options.a11yExpandHeadings,
    playFeedbackSound,
    hiddenRibbonTabs: () => [...options.hiddenRibbonTabs],
    ribbonTabOrder: () => [...options.ribbonTabOrder],
    hiddenQuickCommands: () => [...options.hiddenQuickCommands],
    quickCommands: () => [...options.quickCommands],
    showQuickToolbar: () => options.showQuickToolbar,
    privacyWarnReview: () => options.privacyWarnReview,
    privacyRemoveOnSave: () => options.privacyRemoveOnSave,
    setTabMarks,
    setShowSpaces,
    setShowAnchors,
    refreshInlineMarks: renderInlineMarksOverlay,
    autoCorrectText,
    autoCorrectAtCaret,
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
