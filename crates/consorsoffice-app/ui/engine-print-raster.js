(function (host) {
  "use strict";

  // Internal deterministic raster preview helper for official 인쇄 미리 보기 (`#print-preview-pane`).
  // Calls `convert_document_format` (`action: "render_engine_page"`) at fixed 144 DPI with
  // `includeSvg: false, includePng: true` and enforces strict Base64 + 32 MiB bounds.
  // Never exposes hash/DPI debug UI and never injects SVG into the DOM.

  const DEFAULT_DPI = 144;
  const MAX_PNG_BASE64_LEN = 32 * 1024 * 1024;
  const MAX_SOURCE_BASE64_LEN = Math.floor((64 * 1024 * 1024) / 3) * 4 + 16;
  const MAX_RASTER_PAGES = 200;
  const STRICT_BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
  const PT_TO_MM = 25.4 / 72;
  const FALLBACK_PAGE_MM = Object.freeze({ width: 210, height: 297 });

  const SUPPORTED_FORMATS = new Set([
    "docx", "dotx", "doc", "odt", "rtf",
    "xlsx", "xlsm", "xls", "ods",
    "pptx", "ppsx", "potx", "odp", "ppt",
    "hwpx", "hwp", "hwtx", "hwt",
    "pages",
  ]);
  const DEFAULT_FORMAT_BY_KIND = Object.freeze({
    DOC: "docx",
    SHEET: "xlsx",
    SLIDE: "pptx",
    HWP: "hwpx",
    PAGES: "docx",
  });

  function isValidBase64Payload(raw, maxLen = MAX_PNG_BASE64_LEN) {
    if (typeof raw !== "string") return false;
    if (raw.length === 0 || raw.length > maxLen) return false;
    if (raw.length % 4 !== 0) return false;
    return STRICT_BASE64_RE.test(raw);
  }

  function normalizeFormat(raw, fallbackKind) {
    const ext = String(raw || "").trim().toLowerCase().replace(/^\./, "");
    if (SUPPORTED_FORMATS.has(ext)) return ext;
    return DEFAULT_FORMAT_BY_KIND[fallbackKind] || "";
  }

  function pageSizeMmFromResponse(res) {
    const wPt = Number(res?.widthPt);
    const hPt = Number(res?.heightPt);
    if (Number.isFinite(wPt) && wPt > 0 && Number.isFinite(hPt) && hPt > 0) {
      return {
        width: Math.round(wPt * PT_TO_MM * 100) / 100,
        height: Math.round(hPt * PT_TO_MM * 100) / 100,
      };
    }
    return { width: FALLBACK_PAGE_MM.width, height: FALLBACK_PAGE_MM.height };
  }

  function isBridgeConnected(deps = {}) {
    if (typeof deps.isBridgeAvailable === "function") {
      return deps.isBridgeAvailable() === true;
    }
    if (typeof host.__CONSORSOFFICE_TEST_IPC__ === "function") return true;
    return deps.desktopBridge?.isAvailable?.() === true;
  }

  async function resolveDocumentSource(deps, kind, invokeIpc) {
    if (deps.explicitSource && typeof deps.explicitSource === "object") {
      const b64 = String(deps.explicitSource.sourceBase64 || "").trim();
      const fmt = normalizeFormat(deps.explicitSource.format, kind);
      if (isValidBase64Payload(b64, MAX_SOURCE_BASE64_LEN) && fmt) {
        return {
          ok: true,
          sourceBase64: b64,
          format: fmt,
          fileName: String(deps.explicitSource.fileName || `document.${fmt}`),
        };
      }
      return { ok: false, reason: "no-source" };
    }

    if (typeof deps.resolveSource === "function") {
      const resolved = await deps.resolveSource(kind);
      if (resolved && isValidBase64Payload(resolved.sourceBase64, MAX_SOURCE_BASE64_LEN)) {
        const fmt = normalizeFormat(resolved.format, kind);
        if (fmt) {
          return {
            ok: true,
            sourceBase64: resolved.sourceBase64,
            format: fmt,
            fileName: String(resolved.fileName || `document.${fmt}`),
          };
        }
      }
      return { ok: false, reason: "no-source" };
    }

    if (!Object.hasOwn(DEFAULT_FORMAT_BY_KIND, kind)) {
      return { ok: false, reason: "unsupported-kind" };
    }

    const isDirty = deps.isDirty?.() === true;
    if (kind === "HWP") {
      const hwpSession = deps.getHwpSession?.();
      const hwpSrc = await hwpSession?.getConverterSource?.("hwpx").catch(() => null);
      const hwpB64 = hwpSrc?.fields?.sourceBase64;
      if (isValidBase64Payload(hwpB64, MAX_SOURCE_BASE64_LEN)) {
        return {
          ok: true,
          sourceBase64: hwpB64,
          format: normalizeFormat(hwpSrc.format || "hwpx", "HWP"),
          fileName: String(hwpSrc.fields?.fileName || "document.hwpx"),
        };
      }
    }

    const fileOpen = deps.getFileOpen?.();
    const opened = fileOpen?.getLastOpenedSource?.(kind)
      || (kind === "PAGES" ? fileOpen?.getLastOpenedSource?.("DOC") : null);
    if (!isDirty && opened && isValidBase64Payload(opened.sourceBase64, MAX_SOURCE_BASE64_LEN)) {
      const fmt = normalizeFormat(opened.format, kind);
      if (fmt) {
        return {
          ok: true,
          sourceBase64: opened.sourceBase64,
          format: fmt,
          fileName: String(opened.fileName || `document.${fmt}`),
        };
      }
    }

    const tools = deps.getWorkspaceTools?.();
    if (tools && typeof tools.buildConversionContent === "function" && typeof invokeIpc === "function") {
      const targetMod = kind === "PAGES" ? "DOC" : kind;
      const fmt = DEFAULT_FORMAT_BY_KIND[kind];
      const title = tools.resolveSaveFileBase?.(targetMod) || `ConsorsOffice_${kind}`;
      const content = tools.buildConversionContent(targetMod);
      if (content && typeof content === "object") {
        try {
          const packed = await invokeIpc("convert_document_format", JSON.stringify({
            sourceFormat: fmt,
            targetFormat: fmt,
            title,
            ...content,
            forSave: true,
          }));
          const b64 = String(packed?.convertedBase64 || "");
          if (isValidBase64Payload(b64, MAX_SOURCE_BASE64_LEN)) {
            return {
              ok: true,
              sourceBase64: b64,
              format: fmt,
              fileName: `${title}.${fmt}`,
            };
          }
        } catch {
          // Fall through to opened source or DOM fallback.
        }
      }
    }

    if (opened && isValidBase64Payload(opened.sourceBase64, MAX_SOURCE_BASE64_LEN)) {
      const fmt = normalizeFormat(opened.format, kind);
      if (fmt) {
        return {
          ok: true,
          sourceBase64: opened.sourceBase64,
          format: fmt,
          fileName: String(opened.fileName || `document.${fmt}`),
        };
      }
    }

    return { ok: false, reason: "no-source" };
  }

  function buildRasterPageNode(document, pngBase64) {
    const page = document.createElement("div");
    page.className = "eo-print-page eo-print-engine-sheet";
    const img = document.createElement("img");
    img.className = "eo-print-engine-page";
    img.setAttribute("alt", "");
    img.setAttribute("src", "data:image/png;base64," + pngBase64);
    page.appendChild(img);
    return page;
  }

  async function renderDeterministicPreview(deps = {}) {
    const document = deps.document || host.document;
    const invokeIpc = typeof deps.invokeIpc === "function"
      ? deps.invokeIpc
      : (...args) => host.__CONSORSOFFICE_INVOKE_BACKEND__?.(...args);
    const kind = String(deps.kind || "DOC").toUpperCase();

    if (!document || !Object.hasOwn(DEFAULT_FORMAT_BY_KIND, kind)) {
      return { ok: false, reason: "unsupported-kind" };
    }
    if (!isBridgeConnected(deps) || typeof invokeIpc !== "function") {
      return { ok: false, reason: "bridge-unavailable" };
    }

    const source = await resolveDocumentSource(deps, kind, invokeIpc);
    if (!source.ok) return source;

    const requestPage = async (pageIndex) => {
      const req = {
        action: "render_engine_page",
        sourceBase64: source.sourceBase64,
        format: source.format,
        fileName: source.fileName,
        pageIndex,
        dpi: DEFAULT_DPI,
        includeSvg: false,
        includePng: true,
      };
      return invokeIpc("convert_document_format", JSON.stringify(req));
    };

    let first;
    try {
      first = await requestPage(0);
    } catch {
      return { ok: false, reason: "ipc-error" };
    }
    if (!first || first.status !== "OK") {
      return { ok: false, reason: "bad-status" };
    }
    if (!isValidBase64Payload(first.pngBase64, MAX_PNG_BASE64_LEN)) {
      return { ok: false, reason: "invalid-png-base64" };
    }

    const rawCount = Number.isInteger(first.pageCount) && first.pageCount > 0 ? first.pageCount : 1;
    const pageCount = Math.min(rawCount, MAX_RASTER_PAGES);
    const pages = [buildRasterPageNode(document, first.pngBase64)];
    const pageSizesMm = [pageSizeMmFromResponse(first)];

    for (let idx = 1; idx < pageCount; idx += 1) {
      let res;
      try {
        res = await requestPage(idx);
      } catch {
        return { ok: false, reason: "ipc-error" };
      }
      if (!res || res.status !== "OK") {
        return { ok: false, reason: "bad-status" };
      }
      if (!isValidBase64Payload(res.pngBase64, MAX_PNG_BASE64_LEN)) {
        return { ok: false, reason: "invalid-png-base64" };
      }
      pages.push(buildRasterPageNode(document, res.pngBase64));
      pageSizesMm.push(pageSizeMmFromResponse(res));
    }

    return {
      ok: true,
      pages,
      pageSizesMm,
      paperMm: pageSizesMm[0],
      dpi: DEFAULT_DPI,
    };
  }

  host.__CONSORSOFFICE_ENGINE_PRINT_RASTER__ = Object.freeze({
    renderDeterministicPreview,
    isValidBase64Payload,
    isBridgeConnected,
    defaultDpi: DEFAULT_DPI,
    maxPngBase64Len: MAX_PNG_BASE64_LEN,
    maxRasterPages: MAX_RASTER_PAGES,
  });
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
