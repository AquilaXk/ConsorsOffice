(function (host) {
  "use strict";

  // Paragraph, list, style, and ruler controls extracted from `doc-runs-ui.js`.

  const INDENT_LIMITS = { paddingLeft: [0, 192], textIndent: [-96, 192], paddingRight: [0, 192] };
  const RULER_PINS = {
    "ruler-pin-first-indent": "textIndent",
    "ruler-pin-left-margin": "paddingLeft",
    "ruler-pin-right-margin": "paddingRight",
  };
  const INDENT_STEP_PX = 4;
  const ALIGN_CSS = { left: "left", center: "center", right: "right", justify: "justify", distribute: "justify", divide: "justify" };
  const ALIGN_BUTTON_MODES = Object.keys(ALIGN_CSS);
  const MARKED_ALIGN_MODES = new Set(["distribute", "divide"]);
  const APPROXIMATED_ALIGN_LABEL = { divide: "나눔" };
  function alignStyles(mode) {
    const css = ALIGN_CSS[mode];
    if (!css) return null;
    const mark = MARKED_ALIGN_MODES.has(mode) ? mode : undefined;
    const last = mode === "distribute" ? "justify" : "";
    return { css, mark, last };
  }
  function writeBlockAlign(block, mode) {
    const spec = alignStyles(mode);
    if (!spec) return false;
    if (block.style.textAlign === spec.css && (block.style.textAlignLast || "") === spec.last && block.dataset.eoAlign === spec.mark) return false;
    block.style.textAlign = spec.css;
    if (spec.last) block.style.textAlignLast = spec.last;
    else block.style.textAlignLast = "";
    if (spec.mark) block.dataset.eoAlign = spec.mark;
    else delete block.dataset.eoAlign;
    return true;
  }
  const MIN_LINE_PERCENT = 5;
  const MAX_LINE_PERCENT = 1000;
  const DEFAULT_LINE_PERCENT = 108;
  const HWP_LINE_PERCENT = 160;
  const NON_PARAGRAPH_TAGS = new Set(["TD", "TH", "CAPTION"]);
  const HEADING_TAG_RE = /^H[1-6]$/;
  const STYLE_HEADING_RE = /^(?:개요|제목|머리말)\s+([1-6])$/;
  const PLAIN_STYLES = new Set(["바탕글", "표준", "본문"]);
  const PAGES_EXPLICIT_STYLES = { 제목: 1, 부제: 2, 부제목: 2, 머리말: 1 };
  const DOC_STYLE_OPTIONS = {
    doc: ["표준", "제목 1", "제목 2", "제목 3", "제목 4", "제목 5", "제목 6"],
    hwp: ["바탕글", "개요 1", "개요 2", "개요 3", "개요 4", "개요 5", "개요 6"],
    pages: ["본문", "제목", "부제", "머리말", "머리말 2", "머리말 3"],
  };
  const LIST_TAGS = { ordered: "OL", bullet: "UL", task: "UL" };
  const LIST_TAG_NAMES = new Set(Object.values(LIST_TAGS));
  const LIST_BUTTON_CMDS = { ordered: "para-numbering", bullet: "para-bullet", task: "para-checklist" };
  const CARRIED_STYLE_PROPS = [
    "paddingLeft", "paddingRight", "textIndent", "marginTop", "marginBottom", "lineHeight", "textAlign", "textAlignLast",
    "fontWeight", "fontStyle", "textDecoration", "fontSize", "fontFamily", "color", "backgroundColor",
  ];
  const CARRIED_ATTRS = ["class", "id", "lang"];
  const TWIPS_DATA_KEYS = {
    paddingLeft: "eoLeftTwips",
    paddingRight: "eoRightTwips",
    textIndent: "eoFirstLineTwips",
  };
  const PX_PER_MM = 96 / 25.4;
  const MIN_LABEL_SPACING_PX = 30;
  const MIN_TICK_SPACING_PX = 3.5;
  const MIN_LABEL_STEP_MM = 10;

  function readPx(blk, prop) {
    return Number.parseInt(blk.style[prop] || "0", 10) || 0;
  }

  function writePx(blk, prop, px) {
    const [lo, hi] = INDENT_LIMITS[prop];
    const next = Math.max(lo, Math.min(hi, Math.round(px)));
    blk.style[prop] = next ? next + "px" : "";
    const key = TWIPS_DATA_KEYS[prop];
    if (key && blk.dataset) delete blk.dataset[key];
    return next;
  }

  function writeIndentTwips(blk, prop, rawTwips) {
    const [loPx, hiPx] = INDENT_LIMITS[prop];
    const lo = loPx * 15;
    const hi = hiPx * 15;
    const twips = Math.max(lo, Math.min(hi, Math.round(Number(rawTwips) || 0)));
    const nextStyle = twips ? String(Math.round((twips / 15) * 1000) / 1000) + "px" : "";
    const key = TWIPS_DATA_KEYS[prop];
    const prevStyle = blk.style[prop] || "";
    const prevKey = key ? blk.dataset?.[key] : undefined;
    const nextKey = twips ? String(twips) : undefined;
    if (prevStyle === nextStyle && prevKey === nextKey) return false;
    blk.style[prop] = nextStyle;
    if (key && blk.dataset) {
      if (nextKey !== undefined) blk.dataset[key] = nextKey;
      else delete blk.dataset[key];
    }
    return true;
  }

  const PAGINATION_PROP_SPECS = [
    ["widowControl", "eoWidow", "1", (b, on) => { b.style.orphans = on ? "2" : ""; b.style.widows = on ? "2" : ""; }],
    ["keepNext", "eoKeepNext", "1", (b, on) => { b.style.breakAfter = on ? "avoid" : ""; }],
    ["keepLines", "eoKeepLines", "1", (b, on) => { b.style.breakInside = on ? "avoid" : ""; }],
    ["pageBreakBefore", "eoBreak", "page", (b, on) => { b.style.breakBefore = on ? "page" : ""; }],
  ];

  function niceStepCeil(value) {
    const safeValue = Number.isFinite(value) && value > 0 ? value : 1;
    const power = 10 ** Math.floor(Math.log10(safeValue));
    const normalized = safeValue / power;
    if (normalized <= 1) return power;
    return normalized <= 2 ? 2 * power : normalized <= 5 ? 5 * power : 10 * power;
  }

  function resolveRulerScale(zoom) {
    const pixelsPerMm = PX_PER_MM * (Number.isFinite(zoom) && zoom > 0 ? zoom : 1);
    return {
      labelStepMm: niceStepCeil(Math.max(MIN_LABEL_STEP_MM, MIN_LABEL_SPACING_PX / pixelsPerMm)),
      tickStepMm: niceStepCeil(MIN_TICK_SPACING_PX / pixelsPerMm),
    };
  }

  const RULER_UNIT_MM = { cm: 10, mm: 1, in: 25.4, pt: 25.4 / 72 };

  function resolveRulerTicks(unit, zoom) {
    const ratio = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
    const safeUnit = Object.prototype.hasOwnProperty.call(RULER_UNIT_MM, unit) ? unit : "cm";
    const unitMm = RULER_UNIT_MM[safeUnit];
    const scale = resolveRulerScale(ratio);
    if (safeUnit === "cm" || safeUnit === "mm") {
      return { unit: safeUnit, unitMm, tickStepMm: scale.tickStepMm, labelStepMm: scale.labelStepMm };
    }
    const pxPerUnitScreen = PX_PER_MM * unitMm * ratio;
    const minLabel = safeUnit === "pt" ? 24 : 1;
    const labelStep = niceStepCeil(Math.max(minLabel, MIN_LABEL_SPACING_PX / pxPerUnitScreen));
    const tickStep = niceStepCeil(Math.max(safeUnit === "pt" ? 6 : 0.05, MIN_TICK_SPACING_PX / pxPerUnitScreen));
    return { unit: safeUnit, unitMm, tickStepMm: tickStep * unitMm, labelStepMm: labelStep * unitMm };
  }

  function formatRulerValue(mm, unitMm) {
    const raw = Math.round((mm / unitMm) * 1000) / 1000;
    if (!Number.isFinite(raw)) return "";
    if (Number.isInteger(raw)) return String(raw);
    return String(raw).replace(/0+$/, "").replace(/\.$/, "");
  }

  function retag(el, tag) {
    const next = el.ownerDocument.createElement(tag);
    CARRIED_STYLE_PROPS.forEach((prop) => {
      if (el.style[prop]) next.style[prop] = el.style[prop];
    });
    Object.keys(el.dataset).forEach((key) => { next.dataset[key] = el.dataset[key]; });
    CARRIED_ATTRS.forEach((name) => {
      const value = el.getAttribute(name);
      if (value) next.setAttribute(name, value);
    });
    while (el.firstChild) next.appendChild(el.firstChild);
    el.parentNode.insertBefore(next, el);
    el.parentNode.removeChild(el);
    return next;
  }

  function hasElementChild(node) {
    return Array.from(node.childNodes).some((n) => n.nodeType === 1);
  }

  function isListItem(block) {
    return block.tagName === "LI" && LIST_TAG_NAMES.has(block.parentNode?.tagName);
  }

  function listKindOf(block) {
    if (!isListItem(block)) return null;
    if (block.parentNode.tagName === "OL") return "ordered";
    return block.parentNode.dataset?.eoList === "task" ? "task" : "bullet";
  }

  function sameListContainer(el, kind) {
    if (!el || el.nodeType !== 1 || el.tagName !== LIST_TAGS[kind]) return false;
    if (kind === "ordered") return true;
    return (el.dataset?.eoList === "task") === (kind === "task");
  }

  function itemToParagraph(li) {
    if (!isListItem(li)) {
      const plain = retag(li, "p");
      delete plain.dataset.eoListLevel;
      delete plain.dataset.eoListNum;
      delete plain.dataset.eoChecked;
      return plain;
    }
    const list = li.parentNode;
    const para = retag(li, "p");
    delete para.dataset.eoListLevel;
    delete para.dataset.eoListNum;
    delete para.dataset.eoChecked;
    const tail = [];
    for (let n = para.nextSibling; n; n = n.nextSibling) tail.push(n);
    const holder = list.parentNode;
    holder.insertBefore(para, list.nextSibling);
    if (tail.some((n) => n.nodeType === 1)) {
      const rest = list.cloneNode(false);
      tail.forEach((n) => rest.appendChild(n));
      holder.insertBefore(rest, para.nextSibling);
    }
    if (!hasElementChild(list)) holder.removeChild(list);
    return para;
  }

  function paragraphToItem(block, kind) {
    const listTag = LIST_TAGS[kind];
    const item = retag(block, "li");
    if (kind === "task") {
      item.dataset.eoChecked = item.dataset.eoChecked === "true" ? "true" : "false";
    } else {
      delete item.dataset.eoChecked;
    }
    const holder = item.parentNode;
    const prev = item.previousSibling;
    let list = sameListContainer(prev, kind) ? prev : null;
    if (!list) {
      list = item.ownerDocument.createElement(listTag);
      if (kind === "task") {
        list.className = "eo-task-list";
        list.dataset.eoList = "task";
      }
      holder.insertBefore(list, item);
    }
    list.appendChild(item);
    const next = list.nextSibling;
    if (sameListContainer(next, kind)) {
      while (next.firstChild) list.appendChild(next.firstChild);
      holder.removeChild(next);
    }
    return item;
  }

  function isItemOf(block, kind) {
    return listKindOf(block) === kind;
  }

  function createDocRunsPara(ctx) {
    const {
      document,
      byId,
      editor,
      getActiveModule,
      isDocModule,
      currentRange,
      setSelection,
      targetBlocks,
      setFeedback,
      setPressed,
      withUndo,
      onMutated,
      refocusEditor,
      syncToolbar,
      captureWorkspaceSnapshot,
      commitDeferredUndoSnapshot,
      docRestricted,
    } = ctx;

    const defaultLinePercent = () => (getActiveModule() === "HWP" ? HWP_LINE_PERCENT : DEFAULT_LINE_PERCENT);
    const lineSpacingKinds = () => host.__CONSORSOFFICE_DOC_LINE_SPACING__;

    function shiftIndent(deltaPx, options = {}) {
      const blocks = targetBlocks();
      if (blocks.length === 0) return { changed: false, blocks: 0 };
      const exec = () => {
        blocks.forEach((b) => writePx(b, "paddingLeft", readPx(b, "paddingLeft") + deltaPx));
        return { changed: true };
      };
      if (options.undo === false) exec();
      else withUndo(exec);
      syncRuler();
      return { changed: true, blocks: blocks.length };
    }

    function setBlockIndent(prop, px, blocks) {
      const targets = blocks || targetBlocks();
      targets.forEach((b) => writePx(b, prop, px));
      return targets.length;
    }

    function paragraphTargets() {
      return targetBlocks().filter((b) => !NON_PARAGRAPH_TAGS.has((b.tagName || "").toUpperCase()));
    }

    function alignmentTargets() {
      return targetBlocks().filter((b) => (b.tagName || "").toUpperCase() !== "CAPTION");
    }

    function runOnParagraphs(exec, hint, pick = paragraphTargets, options = {}) {
      if (!isDocModule()) return { changed: false, blocks: 0 };
      const blocks = pick();
      if (blocks.length === 0) {
        setFeedback(hint);
        return { changed: false, blocks: 0 };
      }
      const range = currentRange();
      const run = () => ({ changed: exec(blocks, range) !== false });
      const res = options.undo === false ? run() : withUndo(run);
      refocusEditor(editor());
      syncToolbar();
      return { changed: res.changed, blocks: blocks.length };
    }

    function restoreSelection(range, replaced) {
      if (!range) return;
      const map = (node) => replaced.get(node) || node;
      setSelection({
        startContainer: map(range.startContainer), startOffset: range.startOffset,
        endContainer: map(range.endContainer), endOffset: range.endOffset, collapsed: range.collapsed,
      });
    }

    function setAlign(mode) {
      const spec = alignStyles(mode);
      if (!spec) return { changed: false, blocks: 0 };
      const res = runOnParagraphs((blocks) => {
        let changed = false;
        for (const b of blocks) if (writeBlockAlign(b, mode)) changed = true;
        return changed;
      }, "정렬할 문단을 먼저 선택하세요", alignmentTargets);
      if (res.changed && APPROXIMATED_ALIGN_LABEL[mode]) {
        setFeedback(APPROXIMATED_ALIGN_LABEL[mode] + " 정렬은 저장할 때 양쪽 정렬로 기록됩니다");
      }
      return res;
    }

    function showLineSpacing(percent, special) {
      const select = byId("doc-linespacing-select");
      if (!select) return;
      lineSpacingKinds().showInSelect(select, percent, special);
      host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(select);
    }

    function setLineSpacing(percent) {
      const clamped = Math.max(MIN_LINE_PERCENT, Math.min(MAX_LINE_PERCENT, Number.isFinite(percent) ? Math.round(percent) : defaultLinePercent()));
      const spacingHelper = lineSpacingKinds();
      const rawMult = (clamped / 100).toFixed(2);
      const value = spacingHelper?.multipleCss ? spacingHelper.multipleCss(rawMult) : rawMult;
      const res = runOnParagraphs((blocks) => {
        const stale = blocks.filter((b) => b.style.lineHeight !== value);
        stale.forEach((b) => {
          b.style.lineHeight = value;
          b.dataset.eoLineSpacing = String(clamped);
          spacingHelper.clearSpecial(b);
        });
        return stale.length > 0;
      }, "줄 간격을 적용할 문단을 먼저 선택하세요", alignmentTargets);
      if (res.blocks === 0) showLineSpacing(lineSpacingOf(null));
      return res;
    }

    function setLineSpacingRule(kind, value) {
      if (kind === "multiple") return setLineSpacing(value);
      const res = runOnParagraphs((blocks) => blocks.filter((b) => lineSpacingKinds().writeSpecial(b, kind, value)).length > 0, "줄 간격을 적용할 문단을 먼저 선택하세요", alignmentTargets);
      if (res.blocks === 0) showLineSpacing(lineSpacingOf(null));
      return res;
    }

    function setSpacing(which, rawPt) {
      const helper = host.__CONSORSOFFICE_DOC_TABLE_RUNS__;
      if (!helper) return { changed: false, blocks: 0 };
      const pt = Number(rawPt);
      if (!Number.isFinite(pt)) return { changed: false, blocks: 0 };
      const clamped = Math.max(0, Math.min(helper.MAX_PARA_SPACING_PT, pt));
      return runOnParagraphs((blocks) => {
        let any = false;
        blocks.forEach((b) => {
          if (helper.writeSpacingPt(b, which, clamped)) any = true;
        });
        return any;
      }, "단락 간격을 적용할 문단을 먼저 선택하세요", paragraphTargets);
    }

    function applyParagraphProps(patch) {
      if (!patch || typeof patch !== "object") return { changed: false, blocks: 0 };
      const spacingHelper = lineSpacingKinds();
      const trHelper = host.__CONSORSOFFICE_DOC_TABLE_RUNS__;
      const alignMode = patch.align && alignStyles(patch.align) ? patch.align : null;
      const res = runOnParagraphs((blocks) => {
        let changed = false;
        blocks.forEach((b) => {
          if (alignMode && writeBlockAlign(b, alignMode)) changed = true;
          if (patch.leftTwips !== undefined && writeIndentTwips(b, "paddingLeft", patch.leftTwips)) changed = true;
          if (patch.rightTwips !== undefined && writeIndentTwips(b, "paddingRight", patch.rightTwips)) changed = true;
          if (patch.firstLineTwips !== undefined && writeIndentTwips(b, "textIndent", patch.firstLineTwips)) changed = true;
          if (trHelper && patch.spaceBeforePt !== undefined && trHelper.writeSpacingPt(b, "before", patch.spaceBeforePt)) changed = true;
          if (trHelper && patch.spaceAfterPt !== undefined && trHelper.writeSpacingPt(b, "after", patch.spaceAfterPt)) changed = true;
          if (patch.lineKind && spacingHelper) {
            if (patch.lineKind === "multiple") {
              const clamped = Math.max(MIN_LINE_PERCENT, Math.min(MAX_LINE_PERCENT, Number.isFinite(patch.lineValue) ? Math.round(patch.lineValue) : defaultLinePercent()));
              const rawMult = (clamped / 100).toFixed(2);
              const lh = spacingHelper.multipleCss ? spacingHelper.multipleCss(rawMult) : rawMult;
              if (b.style.lineHeight !== lh || spacingHelper.specialOf(b) !== null) {
                b.style.lineHeight = lh;
                b.dataset.eoLineSpacing = String(clamped);
                spacingHelper.clearSpecial(b);
                changed = true;
              }
            } else if (spacingHelper.writeSpecial(b, patch.lineKind, patch.lineValue)) {
              changed = true;
            }
          }
          for (const [propKey, dataKey, dataVal, applyStyle] of PAGINATION_PROP_SPECS) {
            if (typeof patch[propKey] !== "boolean") continue;
            const prev = b.dataset?.[dataKey] === dataVal;
            if (prev === patch[propKey]) continue;
            if (patch[propKey]) b.dataset[dataKey] = dataVal;
            else delete b.dataset[dataKey];
            applyStyle(b, patch[propKey]);
            changed = true;
          }
          if (typeof patch.outline === "string" && /^(?:text|[1-9])$/.test(patch.outline)) {
            const prev = b.dataset?.eoOutline || "text";
            if (prev !== patch.outline) {
              if (patch.outline === "text") delete b.dataset.eoOutline;
              else b.dataset.eoOutline = patch.outline;
              changed = true;
            }
          }
          if (typeof patch.asianRule === "boolean") {
            const had = b.dataset?.eoAsianRule === "1";
            if (had !== patch.asianRule) {
              if (patch.asianRule) b.dataset.eoAsianRule = "1";
              else delete b.dataset.eoAsianRule;
              b.style.lineBreak = patch.asianRule ? "strict" : "";
              changed = true;
            }
          }
          if (typeof patch.asianLatin === "boolean") {
            const had = b.dataset?.eoAsianLatin === "1";
            if (had !== patch.asianLatin) {
              if (patch.asianLatin) b.dataset.eoAsianLatin = "1";
              else delete b.dataset.eoAsianLatin;
              b.style.wordBreak = patch.asianLatin ? "break-all" : "";
              changed = true;
            }
          }
          if (typeof patch.asianHanging === "boolean") {
            const had = b.dataset?.eoAsianHanging === "1";
            if (had !== patch.asianHanging) {
              if (patch.asianHanging) b.dataset.eoAsianHanging = "1";
              else delete b.dataset.eoAsianHanging;
              b.style.hangingPunctuation = patch.asianHanging ? "allow-end" : "";
              changed = true;
            }
          }
        });
        return changed;
      }, "단락 서식을 적용할 문단을 먼저 선택하세요", paragraphTargets);
      if (res.changed) syncRuler();
      return res;
    }

    function toggleList(kind) {
      if (!LIST_TAGS[kind]) return { changed: false, blocks: 0 };
      const pick = () => paragraphTargets().filter((b) => b.tagName === "P" || b.tagName === "LI");
      return runOnParagraphs((blocks, range) => {
        const replaced = new Map();
        const off = blocks.every((b) => isItemOf(b, kind));
        blocks.forEach((b) => {
          if (off) replaced.set(b, itemToParagraph(b));
          else if (isItemOf(b, kind)) return;
          else replaced.set(b, paragraphToItem(isListItem(b) ? itemToParagraph(b) : b, kind));
        });
        restoreSelection(range, replaced);
      }, "번호·글머리표·체크리스트를 적용할 문단을 먼저 선택하세요", pick);
    }

    function clearList() {
      const pick = () => paragraphTargets().filter((b) => isListItem(b));
      return runOnParagraphs((blocks, range) => {
        const replaced = new Map();
        blocks.forEach((b) => {
          if (isListItem(b)) replaced.set(b, itemToParagraph(b));
        });
        restoreSelection(range, replaced);
      }, "목록을 해제할 문단을 먼저 선택하세요", pick);
    }

    function toggleTaskChecked(explicitItems) {
      const pick = Array.isArray(explicitItems)
        ? () => explicitItems.filter((b) => isItemOf(b, "task"))
        : () => paragraphTargets().filter((b) => isItemOf(b, "task"));
      return runOnParagraphs((items) => {
        const nextChecked = !items.every((li) => li.dataset.eoChecked === "true");
        items.forEach((li) => {
          li.dataset.eoChecked = nextChecked ? "true" : "false";
        });
        return items.length > 0;
      }, "체크 상태를 바꿀 체크리스트 항목을 먼저 선택하세요", pick);
    }

    function shiftListLevel(delta) {
      const step = Math.trunc(Number(delta)) || 0;
      if (step === 0) return { changed: false, blocks: 0 };
      const pick = () => paragraphTargets().filter((b) => isListItem(b));
      return runOnParagraphs((blocks) => {
        let changed = false;
        blocks.forEach((li) => {
          const cur = Math.max(0, Math.min(8, Number.parseInt(li.dataset.eoListLevel || "0", 10) || 0));
          const next = Math.max(0, Math.min(8, cur + step));
          if (next === cur) return;
          changed = true;
          if (next > 0) li.dataset.eoListLevel = String(next);
          else delete li.dataset.eoListLevel;
        });
        return changed;
      }, "단계를 변경할 목록 항목을 먼저 선택하세요", pick);
    }

    function docFlavorOf(modOverride, flavorOverride) {
      const mod = modOverride ?? document.getElementById("app")?.dataset?.module;
      if (mod === "HWP") return "hwp";
      const fl = flavorOverride ?? editor()?.dataset?.eoDocFlavor;
      return fl === "pages" ? "pages" : "doc";
    }

    function syncStyleOptions(modOverride, flavorOverride) {
      const select = byId("doc-style-select");
      if (!select) return;
      const list = DOC_STYLE_OPTIONS[docFlavorOf(modOverride, flavorOverride)] || DOC_STYLE_OPTIONS.doc;
      const curList = Array.from(select.querySelectorAll("option")).map((o) => o.value);
      if (curList.length !== list.length || curList.some((v, i) => v !== list[i])) {
        select.replaceChildren();
        for (const name of list) {
          const opt = document.createElement("option");
          opt.value = name;
          opt.textContent = name;
          select.appendChild(opt);
        }
      }
      select.value = styleNameOf(null, modOverride, flavorOverride);
      host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(select);
    }

    function setStyle(name, options = {}) {
      const explicitLevel = PAGES_EXPLICIT_STYLES[name];
      const level = explicitLevel || Number(STYLE_HEADING_RE.exec(name)?.[1] || 0);
      if (!level && !PLAIN_STYLES.has(name)) return { changed: false, blocks: 0 };
      const tag = level ? "h" + level : "p";
      const pick = () => paragraphTargets().filter((b) => b.tagName === "P" || HEADING_TAG_RE.test(b.tagName));
      const res = runOnParagraphs((blocks, range) => {
        const replaced = new Map();
        const roleChanged = !level && editor().dataset.styleRole !== name;
        if (!level) editor().dataset.styleRole = name;
        let metaChanged = false;
        blocks.forEach((b) => {
          const target = b.tagName.toLowerCase() !== tag ? retag(b, tag) : b;
          if (target !== b) replaced.set(b, target);
          if (explicitLevel) {
            if (target.dataset.eoPagesStyle !== name) { target.dataset.eoPagesStyle = name; metaChanged = true; }
          } else if (target.dataset?.eoPagesStyle) {
            delete target.dataset.eoPagesStyle;
            metaChanged = true;
          }
        });
        restoreSelection(range, replaced);
        return replaced.size > 0 || roleChanged || metaChanged;
      }, "스타일을 적용할 문단을 먼저 선택하세요", pick, options);
      if (res.blocks === 0) {
        const select = byId("doc-style-select");
        if (select) { select.value = styleNameOf(null); host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(select); }
      }
      return res;
    }

    function lineSpacingOf(block) {
      const spacingHelper = lineSpacingKinds();
      if (spacingHelper.specialOf(block)) return defaultLinePercent();
      const rawCss = block?.style?.lineHeight || editor()?.style?.lineHeight || "";
      const parsed = spacingHelper.parseMultipleCss ? spacingHelper.parseMultipleCss(rawCss) : Number.parseFloat(rawCss);
      return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed * 100) : defaultLinePercent();
    }

    function lineSpecOf(block) {
      const special = lineSpacingKinds().specialOf(block);
      return special ? { kind: special.kind, value: special.twips } : { kind: "multiple", value: lineSpacingOf(block) };
    }

    function styleNameOf(block, modOverride, flavorOverride) {
      const flavor = docFlavorOf(modOverride, flavorOverride);
      const level = HEADING_TAG_RE.test(block?.tagName || "") ? Number(block.tagName[1]) : 0;
      if (level >= 1 && level <= 6) {
        if (flavor === "hwp") return "개요 " + level;
        if (flavor === "pages") {
          if (level === 1 && block?.dataset?.eoPagesStyle === "제목") return "제목";
          if (level === 2 && (block?.dataset?.eoPagesStyle === "부제" || block?.dataset?.eoPagesStyle === "부제목")) return "부제";
          return level <= 1 ? "머리말" : level <= 3 ? "머리말 " + level : "머리말 3";
        }
        return "제목 " + level;
      }
      const fallback = flavor === "hwp" ? "바탕글" : flavor === "pages" ? "본문" : "표준";
      const role = editor()?.dataset?.styleRole;
      if (flavor === "hwp") return role === "바탕글" ? role : fallback;
      if (flavor === "pages") return role === "본문" ? role : fallback;
      return role === "표준" ? role : fallback;
    }

    function alignModeOf(block) {
      const mode = block?.dataset?.eoAlign;
      if (MARKED_ALIGN_MODES.has(mode)) return mode;
      const def = docFlavorOf() === "hwp" ? "justify" : "left";
      const css = (block?.style?.textAlign || editor()?.style?.textAlign || def).trim().toLowerCase();
      return ALIGN_BUTTON_MODES.includes(css) ? css : def;
    }

    function syncParagraphControls(blk) {
      if (!blk) return;
      const mode = alignModeOf(blk);
      ALIGN_BUTTON_MODES.forEach((m) => setPressed("btn-align-" + m, m === mode));
      const activeList = listKindOf(blk);
      Object.entries(LIST_BUTTON_CMDS).forEach(([kind, cmd]) => {
        const btn = document.querySelector('#icon-toolbar .tb-btn[data-studio-cmd="' + cmd + '"]');
        if (!btn) return;
        const on = kind === activeList;
        btn.setAttribute("aria-pressed", on ? "true" : "false");
        btn.classList.toggle("active", on);
      });
      showLineSpacing(lineSpacingOf(blk), lineSpacingKinds().specialOf(blk));
      const helper = host.__CONSORSOFFICE_DOC_TABLE_RUNS__;
      if (helper) {
        const beforeEl = byId("doc-space-before-input");
        if (beforeEl && document.activeElement !== beforeEl) beforeEl.value = String(helper.readSpacingPt(blk, "before"));
        const afterEl = byId("doc-space-after-input");
        if (afterEl && document.activeElement !== afterEl) afterEl.value = String(helper.readSpacingPt(blk, "after"));
      }
      const style = byId("doc-style-select");
      const name = styleNameOf(blk);
      if (style) style.value = name;
      const badge = byId("doc-style-role-badge");
      if (badge) badge.textContent = name;
    }

    function currentZoomRatio(overrideZoom) {
      if (Number.isFinite(overrideZoom) && overrideZoom > 0) return overrideZoom;
      const stageZoom = Number.parseFloat(document.querySelector(".canvas-stage")?.style?.zoom || "100");
      return Number.isFinite(stageZoom) && stageZoom > 0 ? stageZoom / 100 : 1;
    }

    function computedStyleOf(el) {
      const api = host.getComputedStyle || (typeof getComputedStyle === "function" ? getComputedStyle : null);
      try { return api && el ? api.call(host, el) : null; } catch { return null; }
    }

    function readRulerVar(name, fallback) {
      const root = document.documentElement;
      const value = computedStyleOf(root)?.getPropertyValue?.(name)?.trim();
      return value || fallback;
    }

    function readRulerPxVar(name, fallback) {
      const raw = Number.parseFloat(readRulerVar(name, ""));
      return Number.isFinite(raw) && raw > 0 ? raw : fallback;
    }

    function rulerLayoutRect(el) {
      if (!el) return null;
      const zoom = host.__CONSORSOFFICE_ZOOM__;
      const scale = Number.isFinite(zoom?.scale?.()) && zoom.scale() > 0 ? zoom.scale() : 1;
      const raw = zoom?.screenRect?.(el) || el.getBoundingClientRect?.();
      if (!raw) return null;
      const left = raw.left / scale;
      const top = raw.top / scale;
      const width = raw.width / scale;
      const height = raw.height / scale;
      return { left, top, width, height, right: left + width, bottom: top + height };
    }

    function drawRulerCanvas(canvas, cfg) {
      if (!canvas || typeof canvas.getContext !== "function") return;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      const width = Math.max(1, canvas.clientWidth || cfg.width);
      const height = Math.max(1, canvas.clientHeight || cfg.height);
      const ratio = (Number(host.devicePixelRatio) || 1) * (cfg.zoomRatio > 0 ? cfg.zoomRatio : 1);
      const backingW = Math.max(1, Math.round(width * ratio));
      const backingH = Math.max(1, Math.round(height * ratio));
      if (canvas.width !== backingW) canvas.width = backingW;
      if (canvas.height !== backingH) canvas.height = backingH;
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      const pal = cfg.palette;
      ctx.fillStyle = pal.bgMargin;
      ctx.fillRect(0, 0, width, height);
      const pageEnd = cfg.pageStart + cfg.pageLength;
      const bodyStart = Math.max(0, Math.min(cfg.bodyStart, cfg.bodyEnd));
      const bodyEnd = Math.min(cfg.axis === "h" ? width : height, Math.max(cfg.bodyStart, cfg.bodyEnd));
      ctx.fillStyle = pal.bgBody;
      if (cfg.axis === "h") {
        if (bodyEnd > bodyStart) ctx.fillRect(bodyStart, 0, bodyEnd - bodyStart, height);
      } else if (bodyEnd > bodyStart) {
        ctx.fillRect(0, bodyStart, width, bodyEnd - bodyStart);
      }
      ctx.fillStyle = pal.tick;
      if (cfg.axis === "h") {
        if (cfg.pageStart >= -1 && cfg.pageStart <= width + 1) ctx.fillRect(cfg.pageStart, 0, 1, height);
        if (pageEnd >= -1 && pageEnd <= width + 1) ctx.fillRect(pageEnd, 0, 1, height);
      } else {
        if (cfg.pageStart >= -1 && cfg.pageStart <= height + 1) ctx.fillRect(0, cfg.pageStart, width, 1);
        if (pageEnd >= -1 && pageEnd <= height + 1) ctx.fillRect(0, pageEnd, width, 1);
      }
      const longLen = readRulerPxVar("--ruler-tick-long", 10);
      const midLen = readRulerPxVar("--ruler-tick-mid", 6);
      const shortLen = readRulerPxVar("--ruler-tick-short", 3);
      const fontSize = readRulerPxVar("--ruler-label-size", 9);
      const tickStepMm = cfg.ticks.tickStepMm;
      const labelStepMm = cfg.ticks.labelStepMm;
      const labelEvery = Math.max(1, Math.round(labelStepMm / tickStepMm));
      const midEvery = Math.max(1, Math.round(labelEvery / 2));
      const lengthLimit = cfg.axis === "h" ? width : height;
      const tickCount = Math.floor((cfg.pageLength / PX_PER_MM) / tickStepMm);
      ctx.font = `${fontSize}px sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = cfg.axis === "h" ? "top" : "middle";
      for (let index = 0; index <= tickCount; index += 1) {
        const mm = index * tickStepMm;
        const pos = cfg.pageStart + mm * PX_PER_MM;
        if (pos < -10 || pos > lengthLimit + 10) continue;
        const isLabel = index % labelEvery === 0;
        const isMid = !isLabel && index % midEvery === 0;
        const len = isLabel ? longLen : isMid ? midLen : shortLen;
        if (isLabel && mm > 0) {
          const label = formatRulerValue(mm, cfg.ticks.unitMm);
          if (label) {
            const textWidth = ctx.measureText(label).width;
            if (pos - textWidth / 2 >= cfg.pageStart + 1 && pos + textWidth / 2 <= pageEnd - 1) {
              ctx.fillStyle = pal.text;
              if (cfg.axis === "h") {
                ctx.fillText(label, pos, 1);
              } else {
                ctx.save();
                ctx.translate(width / 2 - 2, pos);
                ctx.rotate(-Math.PI / 2);
                ctx.fillText(label, 0, 0);
                ctx.restore();
              }
            }
          }
        }
        ctx.fillStyle = pal.tick;
        if (cfg.axis === "h") ctx.fillRect(pos, height - len, 1, len);
        else ctx.fillRect(width - len, pos, len, 1);
      }
    }

    function syncRuler(overrideZoom, firstBlock) {
      const zoomRatio = currentZoomRatio(overrideZoom);
      const isHwp = docFlavorOf() === "hwp";
      const requestedUnit = isHwp ? "mm" : (host.__CONSORSOFFICE_DOC_OPTIONS__?.rulerUnit?.() || "cm");
      const ticks = resolveRulerTicks(requestedUnit, zoomRatio);
      const unitEl = byId("ruler-corner-unit") || byId("ruler-corner");
      if (unitEl) unitEl.textContent = ticks.unit;
      const hRuler = byId("h-ruler");
      const vRuler = byId("v-ruler");
      for (const [el, axis] of [[hRuler, "h"], [vRuler, "v"]]) {
        if (!el) continue;
        el.dataset.rulerUnit = ticks.unit;
        el.dataset.rulerAxis = axis;
        el.dataset.tickStepMm = String(ticks.tickStepMm);
        el.dataset.labelStepMm = String(ticks.labelStepMm);
        el.dataset.zoom = String(zoomRatio);
      }
      const docEl = byId("doc-editor");
      const style = computedStyleOf(docEl);
      const readPad = (prop) => {
        const value = Number.parseFloat(style?.[prop] ?? "");
        return Number.isFinite(value) ? value : 0;
      };
      const padLeft = readPad("paddingLeft");
      const padRight = readPad("paddingRight");
      const padTop = readPad("paddingTop");
      const padBottom = readPad("paddingBottom");
      const hRect = rulerLayoutRect(hRuler);
      const vRect = rulerLayoutRect(vRuler);
      const eRect = rulerLayoutRect(docEl);
      const palette = {
        bgMargin: readRulerVar("--ruler-bg", "#d0d0d0"),
        bgBody: readRulerVar("--ruler-body", "#ffffff"),
        tick: readRulerVar("--ruler-tick", "#555555"),
        text: readRulerVar("--ruler-text", "#333333"),
      };
      if (hRect && eRect) {
        const pageStart = eRect.left - hRect.left;
        const pageLength = eRect.width;
        const canvas = hRuler?.querySelector?.(".ruler-canvas");
        drawRulerCanvas(canvas, {
          axis: "h", width: hRect.width, height: hRect.height, pageStart, pageLength,
          bodyStart: pageStart + padLeft, bodyEnd: pageStart + pageLength - padRight,
          palette, ticks, zoomRatio,
        });
        const bodyLeft = pageStart + padLeft;
        const bodyRight = pageStart + pageLength - padRight;
        const blk = firstBlock || targetBlocks()[0];
        Object.entries(RULER_PINS).forEach(([id, prop]) => {
          const pin = byId(id);
          if (!pin) return;
          const left = blk ? readPx(blk, "paddingLeft") : 0;
          const px = blk ? readPx(blk, prop) : 0;
          let x = bodyLeft + px;
          if (prop === "textIndent") x = bodyLeft + left + px;
          if (prop === "paddingRight") x = bodyRight - px;
          pin.style.transform = "";
          pin.style.left = Number.isFinite(x) ? `${Math.round(x * 100) / 100}px` : "";
          pin.dataset.indentPx = String(px);
        });
      }
      if (vRect && eRect) {
        const pageStart = eRect.top - vRect.top;
        const pageLength = eRect.height;
        const canvas = vRuler?.querySelector?.(".ruler-canvas");
        drawRulerCanvas(canvas, {
          axis: "v", width: vRect.width, height: vRect.height, pageStart, pageLength,
          bodyStart: pageStart + padTop, bodyEnd: pageStart + pageLength - padBottom,
          palette, ticks, zoomRatio,
        });
      }
    }

    function bindRulerPin(pin, prop) {
      let drag = null;
      pin.addEventListener("pointerdown", (ev) => {
        const blocks = docRestricted() ? [] : targetBlocks();
        if (blocks.length === 0) return;
        ev.preventDefault?.();
        pin.setPointerCapture?.(ev.pointerId);
        const pre = typeof captureWorkspaceSnapshot === "function" ? captureWorkspaceSnapshot(false) : null;
        drag = { startX: ev.clientX, blocks, pre, base: blocks.map((b) => readPx(b, prop)), moved: false };
      });
      pin.addEventListener("pointermove", (ev) => {
        if (!drag) return;
        const zoomRatio = currentZoomRatio();
        const delta = Math.round((ev.clientX - drag.startX) / (INDENT_STEP_PX * zoomRatio)) * INDENT_STEP_PX;
        if (delta !== 0) drag.moved = true;
        const sign = prop === "paddingRight" ? -1 : 1;
        drag.blocks.forEach((b, i) => writePx(b, prop, drag.base[i] + sign * delta));
        syncRuler();
      });
      const finish = () => {
        if (!drag) return;
        const done = drag;
        drag = null;
        if (!done.moved) return;
        onMutated();
        if (done.pre && typeof commitDeferredUndoSnapshot === "function") commitDeferredUndoSnapshot(done.pre);
      };
      pin.addEventListener("pointerup", finish);
      pin.addEventListener("pointercancel", finish);
    }

    host.__CONSORSOFFICE_THEME__?.subscribe?.(() => syncRuler());

    return {
      RULER_PINS,
      paragraphTargets,
      shiftIndent,
      setBlockIndent,
      setAlign,
      setLineSpacing,
      setLineSpacingRule,
      lineSpecOf,
      showLineSpacing,
      setSpacing,
      applyParagraphProps,
      toggleList,
      clearList,
      toggleTaskChecked,
      shiftListLevel,
      setStyle,
      styleNameOf,
      syncStyleOptions,
      syncParagraphControls,
      syncRuler,
      bindRulerPin,
    };
  }

  host.__CONSORSOFFICE_DOC_RUNS_PARA__ = {
    RULER_PINS,
    isListItem,
    isItemOf,
    niceStepCeil,
    resolveRulerScale,
    resolveRulerTicks,
    formatRulerValue,
    createDocRunsPara,
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
