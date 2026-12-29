// 참조 구현: icip-cas/PPTAgent (MIT, eval() 배제) 시각 비평 루프 및 presenton/presenton (Apache-2.0) 레이아웃 검사 규칙.
//
// SLIDE 편집 후 결정적 레이아웃 비평(바운딩박스 IoU 겹침 > 0, 캔버스 여백 이탈, 텍스트 박스 오버플로,
// 최소 글꼴 크기 < 10pt, WCAG 대비율 미달)을 0토큰으로 수행해 수정 힌트를 에이전트 루프로 환류하고,
// Vision 허용 정책 시 선택적 VLM 시각 비평 훅을 제공한다.

(function (host) {
  "use strict";

  const DEFAULT_STAGE_W = 960;
  const DEFAULT_STAGE_H = 540;
  const DEFAULT_MARGIN = 24;
  const MIN_FONT_SIZE_PT = 10;
  const WCAG_NORMAL_CONTRAST = 4.5;
  const WCAG_LARGE_CONTRAST = 3.0;
  const LARGE_TEXT_PT = 18;
  const MAX_ISSUES = 32;
  const MAX_VLM_RETRIES = 2;

  function parseHexColor(raw) {
    const s = String(raw || "").trim();
    const m3 = /^#([0-9a-f]{3})$/i.exec(s);
    if (m3) {
      const h = m3[1];
      return {
        r: parseInt(h[0] + h[0], 16),
        g: parseInt(h[1] + h[1], 16),
        b: parseInt(h[2] + h[2], 16),
      };
    }
    const m6 = /^#([0-9a-f]{6})$/i.exec(s);
    if (m6) {
      const h = m6[1];
      return {
        r: parseInt(h.slice(0, 2), 16),
        g: parseInt(h.slice(2, 4), 16),
        b: parseInt(h.slice(4, 6), 16),
      };
    }
    return null;
  }

  function relativeLuminance(rgb) {
    const channel = (v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * channel(rgb.r) + 0.7152 * channel(rgb.g) + 0.0722 * channel(rgb.b);
  }

  function contrastRatio(fgHex, bgHex) {
    const fg = parseHexColor(fgHex);
    const bg = parseHexColor(bgHex);
    if (!fg || !bg) return null;
    const l1 = relativeLuminance(fg);
    const l2 = relativeLuminance(bg);
    const lighter = Math.max(l1, l2);
    const darker = Math.min(l1, l2);
    return (lighter + 0.05) / (darker + 0.05);
  }

  function computeBboxIoU(a, b) {
    const ax1 = Number(a.x);
    const ay1 = Number(a.y);
    const ax2 = ax1 + Number(a.w);
    const ay2 = ay1 + Number(a.h);
    const bx1 = Number(b.x);
    const by1 = Number(b.y);
    const bx2 = bx1 + Number(b.w);
    const by2 = by1 + Number(b.h);
    if (
      !Number.isFinite(ax1) || !Number.isFinite(ay1) || !Number.isFinite(ax2) || !Number.isFinite(ay2)
      || !Number.isFinite(bx1) || !Number.isFinite(by1) || !Number.isFinite(bx2) || !Number.isFinite(by2)
    ) {
      return 0;
    }
    const interW = Math.max(0, Math.min(ax2, bx2) - Math.max(ax1, bx1));
    const interH = Math.max(0, Math.min(ay2, by2) - Math.max(ay1, by1));
    const interArea = interW * interH;
    if (interArea <= 0) return 0;
    const areaA = Math.max(0, ax2 - ax1) * Math.max(0, ay2 - ay1);
    const areaB = Math.max(0, bx2 - bx1) * Math.max(0, by2 - by1);
    const union = areaA + areaB - interArea;
    return union > 0 ? interArea / union : 0;
  }

  function estimateTextOverflow(el, fontSizePt) {
    const text = String(el?.text || "").trim();
    if (!text) return false;
    const w = Number(el?.w);
    const h = Number(el?.h);
    if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return false;
    if (Number.isFinite(Number(el?.scrollHeight)) && Number.isFinite(Number(el?.clientHeight)) && Number(el.clientHeight) > 0) {
      return Number(el.scrollHeight) > Number(el.clientHeight) + 1;
    }
    const pt = Number.isFinite(fontSizePt) && fontSizePt > 0 ? fontSizePt : 14;
    const charPx = Math.max(6, pt * 1.15);
    const lineHeightPx = Math.max(12, pt * 1.45);
    const charsPerLine = Math.max(1, Math.floor(Math.max(16, w - 12) / charPx));
    let totalLines = 0;
    for (const para of text.split(/\r?\n/)) {
      const units = Array.from(para).reduce((acc, ch) => acc + (ch.charCodeAt(0) > 127 ? 1 : 0.6), 0);
      totalLines += Math.max(1, Math.ceil(units / charsPerLine));
    }
    return totalLines * lineHeightPx > h * 1.05;
  }

  function resolveStageSize(slide, stageSizeOf) {
    const aspect = String(slide?.aspect || "16:9");
    const size = typeof stageSizeOf === "function" ? stageSizeOf(aspect) : null;
    if (size && Number.isFinite(Number(size.w)) && Number.isFinite(Number(size.h))) {
      return { w: Number(size.w), h: Number(size.h) };
    }
    if (aspect === "4:3") return { w: 960, h: 720 };
    return { w: DEFAULT_STAGE_W, h: DEFAULT_STAGE_H };
  }

  function critiqueSlide(slide, slideIndex, { stageSizeOf, margin = DEFAULT_MARGIN } = {}) {
    const issues = [];
    if (!slide || typeof slide !== "object") return issues;
    const stage = resolveStageSize(slide, stageSizeOf);
    const elements = Array.isArray(slide.elements) ? slide.elements : [];
    const slideBg = String(slide.backgroundColor || slide.bgColor || "#FFFFFF").trim();

    const pushIssue = (entry) => {
      if (issues.length < MAX_ISSUES) issues.push(entry);
    };

    for (let i = 0; i < elements.length; i += 1) {
      const el = elements[i];
      if (!el || typeof el !== "object") continue;
      const elId = String(el.id || `el-${i + 1}`);
      const x = Number(el.x);
      const y = Number(el.y);
      const w = Number(el.w);
      const h = Number(el.h);
      const fontSize = Number(el.fontSize ?? el.fontSizePt ?? slide.bodyFontSize ?? 14);

      // 1. Canvas margin overflow
      if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(w) && Number.isFinite(h)) {
        if (x < margin || y < margin || x + w > stage.w - margin || y + h > stage.h - margin) {
          const safeX = Math.max(margin, Math.min(stage.w - margin - Math.min(w, stage.w - margin * 2), x));
          const safeY = Math.max(margin, Math.min(stage.h - margin - Math.min(h, stage.h - margin * 2), y));
          const safeW = Math.min(w, Math.max(40, stage.w - margin - safeX));
          const safeH = Math.min(h, Math.max(24, stage.h - margin - safeY));
          pushIssue({
            slideIndex,
            elementId: elId,
            code: "margin_overflow",
            message: `슬라이드 ${slideIndex + 1} 개체 '${elId}'가 안전 여백(${margin}px)을 벗어났습니다.`,
            fixHint: `slide.update_element(index:${slideIndex}, elementId:"${elId}", x:${Math.round(safeX)}, y:${Math.round(safeY)}, w:${Math.round(safeW)}, h:${Math.round(safeH)})`,
          });
        }
      }

      // 2. Min font size (< 10pt)
      if (Number.isFinite(fontSize) && fontSize > 0 && fontSize < MIN_FONT_SIZE_PT) {
        pushIssue({
          slideIndex,
          elementId: elId,
          code: "min_font_size",
          message: `슬라이드 ${slideIndex + 1} 개체 '${elId}'의 글꼴 크기(${fontSize}pt)가 최소 기준(${MIN_FONT_SIZE_PT}pt) 미만입니다.`,
          fixHint: `개체 '${elId}' 글꼴 크기를 ${MIN_FONT_SIZE_PT}pt 이상으로 높이십시오.`,
        });
      }

      // 3. Text-box overflow
      if (estimateTextOverflow(el, fontSize)) {
        pushIssue({
          slideIndex,
          elementId: elId,
          code: "text_overflow",
          message: `슬라이드 ${slideIndex + 1} 개체 '${elId}'의 텍스트가 상자 높이를 초과합니다.`,
          fixHint: `개체 '${elId}' 텍스트를 줄이거나 높이(h)를 확장하십시오.`,
        });
      }

      // 4. WCAG contrast check
      const fg = String(el.color || el.textColor || "").trim();
      const bg = String(el.bgColor || el.backgroundColor || el.fill || slideBg).trim();
      if (fg && bg) {
        const ratio = contrastRatio(fg, bg);
        const minRatio = fontSize >= LARGE_TEXT_PT ? WCAG_LARGE_CONTRAST : WCAG_NORMAL_CONTRAST;
        if (ratio !== null && ratio < minRatio) {
          pushIssue({
            slideIndex,
            elementId: elId,
            code: "low_contrast",
            message: `슬라이드 ${slideIndex + 1} 개체 '${elId}'의 전경/배경 대비율(${ratio.toFixed(2)}:1)이 기준(${minRatio}:1) 미만입니다.`,
            fixHint: `개체 '${elId}'의 글자색(${fg}) 또는 배경색(${bg}) 대비를 ${minRatio}:1 이상으로 조정하십시오.`,
          });
        }
      }
    }

    // 5. Pairwise bbox IoU overlap > 0
    for (let i = 0; i < elements.length; i += 1) {
      for (let j = i + 1; j < elements.length; j += 1) {
        const a = elements[i];
        const b = elements[j];
        if (!a || !b) continue;
        const iou = computeBboxIoU(a, b);
        if (iou > 0) {
          const idA = String(a.id || `el-${i + 1}`);
          const idB = String(b.id || `el-${j + 1}`);
          const suggestedY = Math.round(Number(a.y || 0) + Number(a.h || 0) + 16);
          pushIssue({
            slideIndex,
            elementId: idB,
            code: "overlap",
            iou: Number(iou.toFixed(4)),
            message: `슬라이드 ${slideIndex + 1} 개체 '${idA}'와 '${idB}'가 겹칩니다 (IoU=${iou.toFixed(2)}).`,
            fixHint: `slide.update_element(index:${slideIndex}, elementId:"${idB}", y:${suggestedY}) 또는 크기 축소로 겹침을 해소하십시오.`,
          });
        }
      }
    }

    return issues;
  }

  function critiqueSlideDeck(deck, options = {}) {
    const slides = Array.isArray(deck) ? deck : [];
    const targetIndices = Array.isArray(options.targetSlideIndices) && options.targetSlideIndices.length > 0
      ? options.targetSlideIndices.filter((idx) => Number.isInteger(idx) && idx >= 0 && idx < slides.length)
      : slides.map((_, idx) => idx);
    const issues = [];
    for (const idx of targetIndices) {
      const slideIssues = critiqueSlide(slides[idx], idx, options);
      for (const issue of slideIssues) {
        if (issues.length >= MAX_ISSUES) break;
        issues.push(issue);
      }
      if (issues.length >= MAX_ISSUES) break;
    }
    const score = Math.max(0, 100 - issues.length * 15);
    return {
      ok: issues.length === 0,
      score,
      issues,
      summary: issues.length === 0
        ? "슬라이드 레이아웃 점검 통과"
        : `슬라이드 레이아웃 결함 ${issues.length}건 감지`,
    };
  }

  async function runOptionalVlmCritique({
    invokeIpc,
    captureSlideImage,
    slideIndex = 0,
    provider,
    piiMode = "optional",
    enabled = true,
    attempt = 1,
  } = {}) {
    if (!enabled || piiMode === "block_egress" || attempt > MAX_VLM_RETRIES) {
      return { skipped: true, ok: true, issues: [] };
    }
    if (typeof captureSlideImage !== "function" || typeof invokeIpc !== "function") {
      return { skipped: true, ok: true, issues: [] };
    }
    const image = await captureSlideImage(slideIndex);
    if (!image || !image.data) {
      return { skipped: true, ok: true, issues: [] };
    }
    try {
      const raw = await invokeIpc("run_smart_assistant", JSON.stringify({
        action: "copilot_run",
        mode: "ask",
        module: "SLIDE",
        prompt: `슬라이드 ${slideIndex + 1}의 시각적 겹침·여백·대비 결함만 JSON으로 점검하십시오.`,
        images: [image],
        ...(provider ? { provider } : {}),
      }));
      const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
      const reply = String(parsed?.reply || "").trim();
      return {
        skipped: false,
        ok: true,
        reply,
        issues: Array.isArray(parsed?.issues) ? parsed.issues : [],
      };
    } catch {
      return { skipped: true, ok: true, issues: [] };
    }
  }

  host.__CONSORSOFFICE_COPILOT_SLIDE_CRITIC__ = Object.freeze({
    DEFAULT_STAGE_W,
    DEFAULT_STAGE_H,
    DEFAULT_MARGIN,
    MIN_FONT_SIZE_PT,
    WCAG_NORMAL_CONTRAST,
    WCAG_LARGE_CONTRAST,
    MAX_VLM_RETRIES,
    parseHexColor,
    contrastRatio,
    computeBboxIoU,
    critiqueSlide,
    critiqueSlideDeck,
    runOptionalVlmCritique,
  });
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
