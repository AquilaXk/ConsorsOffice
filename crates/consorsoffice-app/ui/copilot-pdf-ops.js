// 코파일럿 PDF 주석·페이지 회전 실행 경로(PD-573). 기존 PDF 편집기가 다루는 범위만 연결한다:
// 형광펜·밑줄 주석(`pdf.markup`), 결재 스탬프(`pdf.stamp`), 워터마크(`pdf.watermark`), 문서 전체 회전(`pdf.rotate`).
// 빈 문구는 주석·스탬프·워터마크를 지운다. 쪽 삭제·순서 변경처럼 기존 편집기가 지원하지 않는 연산은 없다.
// 실행은 기존 PDF DOM 상태를 바꾸고 저장 시 `pdf-edit.js`의 `syncFromUi`가 셸로 보낸다(실행 취소 스냅숏이 그대로 되돌린다).

(function (host) {
  "use strict";

  const MARKUP_STYLES = new Set(["highlight", "underline"]);
  const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
  const CONTROL = /[\u0000-\u001F\u007F-\u009F]/;
  const MAX_OVERLAY_CHARS = 100;
  const MAX_MARKUP_CHARS = 200;

  function createPdfOps(deps) {
    const { document, getWorkspacePanels, getPdfRotationDeg, applyPdfRotationDom } = deps || {};
    const el = (id) => document?.getElementById?.(id) || null;
    const textOf = (id) => String(el(id)?.textContent ?? "").trim();
    const valueOf = (id) => String(el(id)?.value ?? "").trim();

    function normalizeDegrees(raw) {
      const n = Math.round(Number(raw) || 0);
      return ((n % 360) + 360) % 360;
    }

    function currentRotation() {
      const raw = Number(getPdfRotationDeg?.());
      if (Number.isFinite(raw)) return normalizeDegrees(raw);
      const match = /(-?\d+)/.exec(textOf("pdf-rotation-badge"));
      return match ? normalizeDegrees(match[1]) : 0;
    }

    function metric(text, maxChars) {
      const chars = Array.from(text);
      return chars.length > maxChars || CONTROL.test(text);
    }

    function applyMarkup(text, style, color) {
      if (typeof text !== "string") {
        throw new Error("형광펜·밑줄 주석 문구는 줄바꿈 없이 200자 이내여야 합니다.");
      }
      const trimmed = text.trim();
      if (metric(trimmed, MAX_MARKUP_CHARS)) {
        throw new Error("형광펜·밑줄 주석 문구는 줄바꿈 없이 200자 이내여야 합니다.");
      }
      const rawStyle = style ?? "";
      if (typeof rawStyle !== "string") throw new Error("지원하지 않는 주석 종류 또는 색상입니다.");
      const styleName = rawStyle.trim();
      if (styleName !== "" && !MARKUP_STYLES.has(styleName)) {
        throw new Error("지원하지 않는 주석 종류 또는 색상입니다.");
      }
      const kind = styleName === "underline" ? "underline" : "highlight";
      const rawColor = color ?? "";
      if (typeof rawColor !== "string") throw new Error("지원하지 않는 주석 종류 또는 색상입니다.");
      const paint = rawColor.trim() || "#FFFF00";
      if (!HEX_COLOR.test(paint)) throw new Error("지원하지 않는 주석 종류 또는 색상입니다.");
      const panels = getWorkspacePanels?.();
      if (typeof panels?.applyPdfHighlight !== "function") throw new Error("PDF 강조 표시를 적용할 수 없습니다.");
      panels.applyPdfHighlight({ text: trimmed, kind, color: paint });
      return trimmed
        ? (kind === "underline" ? "밑줄 주석" : "형광펜 주석")
        : "형광펜·밑줄 주석 지움";
    }

    function applyOverlayField(kind, text) {
      if (typeof text !== "string") throw new Error("스탬프와 워터마크 문구는 줄바꿈 없이 100자 이내여야 합니다.");
      const trimmed = text.trim();
      if (metric(trimmed, MAX_OVERLAY_CHARS)) throw new Error("스탬프와 워터마크 문구는 줄바꿈 없이 100자 이내여야 합니다.");
      if (kind === "pdf.stamp") {
        const badge = el("pdf-stamp-badge");
        if (badge) badge.textContent = trimmed;
        const select = el("pdf-stamp-select");
        if (select) {
          const options = Array.from(select.options || []);
          select.value = options.some((opt) => opt.value === trimmed) ? trimmed : "";
        }
        return trimmed ? "결재 스탬프: " + trimmed : "결재 스탬프 지움";
      }
      const input = el("pdf-watermark-input");
      if (input) input.value = trimmed;
      const layer = el("pdf-watermark-layer");
      if (layer) layer.textContent = trimmed;
      return trimmed ? "워터마크: " + trimmed : "워터마크 지움";
    }

    function applyRotation(degrees) {
      const delta = degrees;
      if (typeof delta !== "number" || !Number.isInteger(delta) || delta === 0 || delta % 90 !== 0 || delta < -360 || delta > 360) {
        throw new Error("PDF 회전 각도는 90의 배수여야 합니다.");
      }
      const next = normalizeDegrees(currentRotation() + delta);
      if (typeof applyPdfRotationDom === "function") {
        applyPdfRotationDom(next);
      } else {
        const badge = el("pdf-rotation-badge");
        if (badge) badge.textContent = "회전: " + next + "°";
        const card = el("pdf-page-card");
        if (card) {
          card.style.transform = "rotate(" + next + "deg)";
          card.dataset.rotatedQuarter = next % 180 !== 0 ? "true" : "false";
        }
      }
      return "페이지 회전 " + next + "°";
    }

    function applyOperation(kind, op, locations) {
      if (kind === "pdf.markup") {
        const label = applyMarkup(op?.text, op?.style, op?.color);
        locations?.push({ module: "PDF", label });
        return true;
      }
      if (kind === "pdf.stamp" || kind === "pdf.watermark") {
        const label = applyOverlayField(kind, op?.text);
        locations?.push({ module: "PDF", label });
        return true;
      }
      if (kind === "pdf.rotate") {
        const label = applyRotation(op?.degrees);
        locations?.push({ module: "PDF", label });
        return true;
      }
      return false;
    }

    function entries(op, entriesList, change) {
      const kind = String(op?.op || op?.type || op?.kind || "").trim();
      const textValue = (value) => (typeof value === "string" ? value.trim() : "");
      if (kind === "pdf.markup") {
        const before = valueOf("pdf-highlight-input");
        const after = textValue(op?.text);
        const styleSource = op?.style === undefined || op?.style === null || op?.style === "" ? valueOf("pdf-highlight-kind") : op.style;
        const style = (typeof styleSource === "string" && styleSource.trim() === "underline") ? "underline" : "highlight";
        const label = after
          ? (style === "underline" ? "밑줄 주석" : "형광펜 주석")
          : "형광펜·밑줄 주석 지움";
        const entryKind = before && after ? "replace" : (!before && after ? "insert" : "replace");
        entriesList.push(change(entryKind, label, before, after, { module: "PDF", label }, { op }));
        return;
      }
      if (kind === "pdf.stamp") {
        const before = textOf("pdf-stamp-badge");
        const after = textValue(op?.text);
        const label = after ? "결재 스탬프: " + after : "결재 스탬프 지움";
        entriesList.push(change(before && !after ? "replace" : (!before && after ? "insert" : "replace"), label, before, after, { module: "PDF", label }, { op }));
        return;
      }
      if (kind === "pdf.watermark") {
        const before = textOf("pdf-watermark-layer");
        const after = textValue(op?.text);
        const label = after ? "워터마크: " + after : "워터마크 지움";
        entriesList.push(change(before && !after ? "replace" : (!before && after ? "insert" : "replace"), label, before, after, { module: "PDF", label }, { op }));
        return;
      }
      if (kind === "pdf.rotate") {
        const before = currentRotation();
        const delta = typeof op?.degrees === "number" && Number.isInteger(op.degrees) ? op.degrees : 0;
        const after = normalizeDegrees(before + delta);
        entriesList.push(change("replace", "페이지 회전", before + "°", after + "°", { module: "PDF", label: "페이지 회전" }, { op }));
      }
    }

    function fingerprint() {
      return JSON.stringify({
        markup: [valueOf("pdf-highlight-input"), valueOf("pdf-highlight-kind"), valueOf("pdf-highlight-color")],
        stamp: [textOf("pdf-stamp-badge"), valueOf("pdf-stamp-select")],
        watermark: [valueOf("pdf-watermark-input"), textOf("pdf-watermark-layer")],
        rotation: currentRotation(),
      });
    }

    return { applyOperation, entries, fingerprint };
  }

  host.__CONSORSOFFICE_COPILOT_PDF_OPS__ = Object.freeze({ createPdfOps });
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
