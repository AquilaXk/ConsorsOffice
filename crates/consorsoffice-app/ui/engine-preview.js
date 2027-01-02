(function (host) {
  "use strict";

  // 엔진 일치 미리보기 대화상자 (`#engine-preview-dialog`, PD-1225).
  // 순수 Rust 소프트웨어 래스터라이저(`FontResolutionMode::DeterministicBundledOnly`)가 생성한
  // 100% OS-독립 PNG를 `convert_document_format` (`action: "render_engine_page"`) IPC로 받아 표시한다.
  // SVG는 `innerHTML`에 절대 주입하지 않으며, `pngBase64`는 엄격한 Base64·길이 상한 검증 후에만 사용한다.

  const DIALOG_ID = "engine-preview-dialog";
  const ALLOWED_DPIS = Object.freeze([96, 144, 192]);
  const DEFAULT_DPI = 144;
  const MAX_PNG_BASE64_LEN = 32 * 1024 * 1024;
  const MAX_SOURCE_BASE64_LEN = Math.floor((64 * 1024 * 1024) / 3) * 4 + 16;
  const STRICT_BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
  const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;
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

  function isValidSha256Hex(raw) {
    return typeof raw === "string" && SHA256_HEX_RE.test(raw);
  }

  function normalizeDpi(raw) {
    const num = Number(raw);
    return ALLOWED_DPIS.includes(num) ? num : DEFAULT_DPI;
  }

  function normalizeFormat(raw, fallbackKind) {
    const ext = String(raw || "").trim().toLowerCase().replace(/^\./, "");
    if (SUPPORTED_FORMATS.has(ext)) return ext;
    return DEFAULT_FORMAT_BY_KIND[fallbackKind] || "";
  }

  function createEnginePreview(deps = {}) {
    const document = deps.document || host.document;
    const shellChrome = deps.shellChrome || null;
    const desktopBridge = deps.desktopBridge || host.__CONSORSOFFICE_DESKTOP_BRIDGE__ || null;
    const invokeIpc = typeof deps.invokeIpc === "function"
      ? deps.invokeIpc
      : (...args) => host.__CONSORSOFFICE_INVOKE_BACKEND__?.(...args);
    const byId = (id) => document?.getElementById?.(id) || null;

    let previousFocusEl = null;
    let hydratedBound = false;
    let globalBound = false;
    let currentPageIndex = 0;
    let currentPageCount = 0;
    let currentDpi = DEFAULT_DPI;
    let fitMode = "fit";
    let currentHash = "";
    let cachedSource = null;
    let loading = false;
    let requestSeq = 0;

    function isBridgeConnected() {
      if (typeof deps.isBridgeAvailable === "function") {
        return deps.isBridgeAvailable() === true;
      }
      if (typeof host.__CONSORSOFFICE_TEST_IPC__ === "function") return true;
      if (desktopBridge?.isAvailable?.() === true) return true;
      const proto = host.location?.protocol;
      return (proto === "http:" || proto === "https:") && typeof host.fetch === "function";
    }

    function activeDocumentKind() {
      const mod = String(deps.getActiveModule?.() || "DOC").toUpperCase();
      if (mod === "DOC" && document?.getElementById?.("doc-editor")?.dataset?.eoDocFlavor === "pages") {
        return "PAGES";
      }
      return mod;
    }

    function setStatus(text) {
      const el = byId("engine-preview-status");
      if (el) el.textContent = String(text || "");
    }

    function clearPreviewSurface() {
      const img = byId("engine-preview-img");
      if (img) {
        img.removeAttribute("src");
        img.hidden = true;
      }
      currentHash = "";
      const hashEl = byId("engine-preview-hash");
      if (hashEl) {
        hashEl.textContent = "-";
        hashEl.setAttribute("title", "");
      }
      syncControls();
    }

    function syncControls() {
      const prevBtn = byId("btn-engine-preview-prev");
      const nextBtn = byId("btn-engine-preview-next");
      const pageInfo = byId("engine-preview-page-info");
      const copyBtn = byId("btn-engine-preview-copy-hash");
      const refreshBtn = byId("btn-engine-preview-refresh");
      if (prevBtn) prevBtn.disabled = loading || currentPageCount <= 0 || currentPageIndex <= 0;
      if (nextBtn) nextBtn.disabled = loading || currentPageCount <= 0 || currentPageIndex >= currentPageCount - 1;
      if (pageInfo) {
        pageInfo.textContent = currentPageCount > 0
          ? `${currentPageIndex + 1} / ${currentPageCount}`
          : "0 / 0";
      }
      if (copyBtn) copyBtn.disabled = loading || !currentHash;
      if (refreshBtn) refreshBtn.disabled = loading;
      syncFitMode();
    }

    function syncFitMode() {
      const stage = byId("engine-preview-stage");
      const fitBtn = byId("btn-engine-preview-fit");
      const isFit = fitMode !== "actual";
      if (stage) stage.dataset.fitMode = isFit ? "fit" : "actual";
      if (fitBtn) {
        fitBtn.textContent = isFit ? "맞춤" : "100%";
        fitBtn.setAttribute("aria-pressed", isFit ? "true" : "false");
      }
    }

    function setFitMode(nextMode) {
      fitMode = nextMode === "actual" ? "actual" : "fit";
      syncFitMode();
      return fitMode;
    }

    function toggleFitMode() {
      return setFitMode(fitMode === "fit" ? "actual" : "fit");
    }

    function isInteractiveFormTarget(target) {
      if (!target) return false;
      const tag = String(target.tagName || "").toUpperCase();
      if (tag === "SELECT" || tag === "INPUT" || tag === "TEXTAREA") return true;
      if (target.closest?.(".custom-select.open")) return true;
      if (target.classList?.contains?.("custom-select-option")) return true;
      return false;
    }

    async function resolveDocumentSource(explicitSource) {
      if (explicitSource && typeof explicitSource === "object") {
        const b64 = String(explicitSource.sourceBase64 || "").trim();
        const fmt = normalizeFormat(explicitSource.format, activeDocumentKind());
        if (isValidBase64Payload(b64, MAX_SOURCE_BASE64_LEN) && fmt) {
          return {
            ok: true,
            sourceBase64: b64,
            format: fmt,
            fileName: String(explicitSource.fileName || `document.${fmt}`),
          };
        }
        return { ok: false, status: "원본 문서 데이터 없음" };
      }

      if (typeof deps.resolveSource === "function") {
        const resolved = await deps.resolveSource();
        if (resolved && isValidBase64Payload(resolved.sourceBase64, MAX_SOURCE_BASE64_LEN)) {
          const fmt = normalizeFormat(resolved.format, activeDocumentKind());
          if (fmt) {
            return {
              ok: true,
              sourceBase64: resolved.sourceBase64,
              format: fmt,
              fileName: String(resolved.fileName || `document.${fmt}`),
            };
          }
        }
        return { ok: false, status: "원본 문서 데이터 없음" };
      }

      const kind = activeDocumentKind();
      if (!Object.hasOwn(DEFAULT_FORMAT_BY_KIND, kind)) {
        return { ok: false, status: "미지원 문서 형식" };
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
      const opened = fileOpen?.getLastOpenedSource?.(kind) || (kind === "PAGES" ? fileOpen?.getLastOpenedSource?.("DOC") : null);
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
            // Fall through to unavailable-source status below.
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

      return { ok: false, status: "원본 문서 데이터 없음" };
    }

    async function renderPage(pageIndex, options = {}) {
      const seq = ++requestSeq;
      const requestedPage = Number.isInteger(pageIndex) && pageIndex >= 0 ? pageIndex : 0;
      const requestedDpi = normalizeDpi(options.dpi ?? currentDpi);
      currentDpi = requestedDpi;

      const dpiSelect = byId("engine-preview-dpi");
      if (dpiSelect && String(dpiSelect.value) !== String(currentDpi)) {
        dpiSelect.value = String(currentDpi);
        host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(dpiSelect);
      }

      if (!isBridgeConnected() || typeof invokeIpc !== "function") {
        loading = false;
        currentPageIndex = 0;
        currentPageCount = 0;
        clearPreviewSurface();
        setStatus("엔진 브리지 미연결");
        return { ok: false, reason: "bridge-unavailable" };
      }

      loading = true;
      syncControls();
      setStatus("렌더링 중…");

      if (options.refreshSource || !cachedSource) {
        const resolved = await resolveDocumentSource(options.source);
        if (seq !== requestSeq) return { ok: false, reason: "stale" };
        if (!resolved.ok) {
          loading = false;
          currentPageIndex = 0;
          currentPageCount = 0;
          cachedSource = null;
          clearPreviewSurface();
          setStatus(resolved.status || "원본 문서 데이터 없음");
          return { ok: false, reason: "no-source" };
        }
        cachedSource = {
          sourceBase64: resolved.sourceBase64,
          format: resolved.format,
          fileName: resolved.fileName,
        };
      }

      let res;
      try {
        const req = {
          action: "render_engine_page",
          sourceBase64: cachedSource.sourceBase64,
          format: cachedSource.format,
          fileName: cachedSource.fileName,
          pageIndex: requestedPage,
          dpi: currentDpi,
          includeSvg: false,
          includePng: true,
        };
        res = await invokeIpc("convert_document_format", JSON.stringify(req));
      } catch (err) {
        if (seq !== requestSeq) return { ok: false, reason: "stale" };
        loading = false;
        clearPreviewSurface();
        setStatus("렌더링 실패: " + String(err?.message || "오류"));
        return { ok: false, reason: "ipc-error" };
      }

      if (seq !== requestSeq) return { ok: false, reason: "stale" };
      loading = false;

      if (!res || res.status !== "OK") {
        clearPreviewSurface();
        setStatus("렌더링 실패");
        return { ok: false, reason: "bad-status" };
      }

      if (!isValidBase64Payload(res.pngBase64, MAX_PNG_BASE64_LEN)) {
        clearPreviewSurface();
        setStatus("유효하지 않은 이미지 데이터");
        return { ok: false, reason: "invalid-png-base64" };
      }

      const nextCount = Number.isInteger(res.pageCount) && res.pageCount > 0 ? res.pageCount : 1;
      const nextIndex = Number.isInteger(res.pageIndex) && res.pageIndex >= 0 && res.pageIndex < nextCount
        ? res.pageIndex
        : Math.min(requestedPage, nextCount - 1);
      currentPageCount = nextCount;
      currentPageIndex = nextIndex;

      const img = byId("engine-preview-img");
      if (img) {
        img.setAttribute("src", "data:image/png;base64," + res.pngBase64);
        img.hidden = false;
      }

      const hash = isValidSha256Hex(res.pixelSha256) ? String(res.pixelSha256).toLowerCase() : "";
      currentHash = hash;
      const hashEl = byId("engine-preview-hash");
      if (hashEl) {
        hashEl.textContent = hash ? hash.slice(0, 12) : "-";
        hashEl.setAttribute("title", hash);
      }

      const dims = Number.isInteger(res.widthPx) && Number.isInteger(res.heightPx)
        ? ` · ${res.widthPx}×${res.heightPx}px`
        : "";
      setStatus(`${String(res.format || cachedSource.format).toUpperCase()} · ${currentDpi} DPI${dims}`);
      syncControls();
      return { ok: true, pageIndex: currentPageIndex, pageCount: currentPageCount, pixelSha256: currentHash };
    }

    async function copyHash() {
      if (!currentHash) return false;
      const writer = host.navigator?.clipboard?.writeText;
      if (typeof writer !== "function") {
        setStatus("클립보드 복사 불가");
        return false;
      }
      try {
        await writer.call(host.navigator.clipboard, currentHash);
        setStatus("검증 해시 복사됨");
        return true;
      } catch {
        setStatus("클립보드 복사 실패");
        return false;
      }
    }

    function restoreFocus() {
      const target = previousFocusEl;
      previousFocusEl = null;
      if (target && typeof target.focus === "function" && target.isConnected !== false) {
        target.focus();
      }
    }

    function close() {
      requestSeq += 1;
      loading = false;
      cachedSource = null;
      const dialog = byId(DIALOG_ID);
      if (dialog?.open && typeof dialog.close === "function") {
        dialog.close();
      }
      restoreFocus();
    }

    function bindDialogControls() {
      if (hydratedBound) return;
      const dialog = byId(DIALOG_ID);
      if (!dialog) return;
      hydratedBound = true;
      shellChrome?.enableDialogDrag?.(dialog);
      shellChrome?.enableDialogKeys?.(dialog);

      byId("btn-engine-preview-prev")?.addEventListener("click", () => {
        if (currentPageIndex > 0) void renderPage(currentPageIndex - 1);
      });
      byId("btn-engine-preview-next")?.addEventListener("click", () => {
        if (currentPageIndex < currentPageCount - 1) void renderPage(currentPageIndex + 1);
      });
      byId("engine-preview-dpi")?.addEventListener("change", (ev) => {
        const nextDpi = normalizeDpi(ev?.target?.value ?? byId("engine-preview-dpi")?.value);
        void renderPage(currentPageIndex, { dpi: nextDpi });
      });
      byId("btn-engine-preview-copy-hash")?.addEventListener("click", () => {
        void copyHash();
      });
      byId("btn-engine-preview-refresh")?.addEventListener("click", () => {
        void renderPage(currentPageIndex, { refreshSource: true });
      });
      byId("btn-engine-preview-fit")?.addEventListener("click", () => {
        toggleFitMode();
      });
      for (const closer of dialog.querySelectorAll("[data-dialog-close]")) {
        closer.addEventListener("click", () => close());
      }
      dialog.addEventListener("keydown", (ev) => {
        if (ev.key === "Escape") {
          ev.preventDefault?.();
          ev.stopPropagation?.();
          close();
          return;
        }
        if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
        if (isInteractiveFormTarget(ev.target || document.activeElement)) return;
        if (ev.key === "ArrowLeft" || ev.key === "PageUp") {
          if (!loading && currentPageIndex > 0) {
            ev.preventDefault?.();
            void renderPage(currentPageIndex - 1);
          }
        } else if (ev.key === "ArrowRight" || ev.key === "PageDown") {
          if (!loading && currentPageIndex < currentPageCount - 1) {
            ev.preventDefault?.();
            void renderPage(currentPageIndex + 1);
          }
        }
      });
      dialog.addEventListener("close", restoreFocus);
    }

    function open(options = {}) {
      const dialog = byId(DIALOG_ID);
      if (!dialog) return Promise.resolve({ ok: false, reason: "missing-dialog" });
      host.__CONSORSOFFICE_DIALOG_LAZY__?.hydrateDialog?.(DIALOG_ID, document);
      bindDialogControls();
      if (!dialog.open) {
        previousFocusEl = document.activeElement || null;
      }
      currentPageIndex = Number.isInteger(options.pageIndex) && options.pageIndex >= 0 ? options.pageIndex : 0;
      currentPageCount = 0;
      currentDpi = normalizeDpi(options.dpi ?? DEFAULT_DPI);
      fitMode = options.fitMode === "actual" ? "actual" : "fit";
      cachedSource = null;
      clearPreviewSurface();

      const dpiSelect = byId("engine-preview-dpi");
      if (dpiSelect) {
        dpiSelect.value = String(currentDpi);
        host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(dpiSelect);
      }

      if (typeof dialog.showModal === "function" && !dialog.open) {
        dialog.showModal();
      }
      const focusTarget = dialog.querySelector('.custom-select[data-select-id="engine-preview-dpi"] .custom-select-trigger')
        || byId("engine-preview-dpi")
        || byId("btn-engine-preview-close");
      focusTarget?.focus?.();
      return renderPage(currentPageIndex, { refreshSource: true, source: options.source, dpi: currentDpi });
    }

    function bind() {
      if (globalBound || !document) return;
      globalBound = true;
      for (const item of document.querySelectorAll("[data-engine-preview-open]")) {
        item.addEventListener("click", (ev) => {
          ev.stopPropagation?.();
          host.__CONSORSOFFICE_CLOSE_MENUS__?.(document);
          void open();
        });
      }
      const lazy = host.__CONSORSOFFICE_DIALOG_LAZY__;
      if (lazy?.onHydrate) lazy.onHydrate(DIALOG_ID, bindDialogControls, document);
      else bindDialogControls();
    }

    const api = Object.freeze({
      bind,
      open,
      close,
      renderPage,
      copyHash,
      setFitMode,
      toggleFitMode,
      getFitMode: () => fitMode,
      isValidBase64Payload,
      isValidSha256Hex,
      defaultDpi: DEFAULT_DPI,
      allowedDpis: ALLOWED_DPIS,
      maxPngBase64Len: MAX_PNG_BASE64_LEN,
    });
    host.__CONSORSOFFICE_ENGINE_PREVIEW__ = api;
    return api;
  }

  host.__CONSORSOFFICE_CREATE_ENGINE_PREVIEW__ = createEnginePreview;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
