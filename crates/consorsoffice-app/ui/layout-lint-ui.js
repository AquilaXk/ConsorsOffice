(function (host) {
  "use strict";

  const doc = host.document;
  if (!doc) return;
  const $ = (id) => doc.getElementById(id);
  const engine = () => host.__CONSORSOFFICE_LAYOUT_LINT_ENGINE__;

  let lastDocBlocks = [];
  let bound = false;

  function activeModuleCode() {
    const officePrint = host.__CONSORSOFFICE_OFFICE_PRINT__;
    const appEl = $("app");
    if (appEl?.dataset?.hwpEmbed === "true") return "HWP_EMBED";
    return officePrint?.getActiveModule?.() || appEl?.dataset?.module || "DOC";
  }

  function buildLocalWorkspaceLint() {
    const mod = activeModuleCode();
    const eng = engine();
    const collector = eng.createCollector();
    if (mod === "SLIDE") eng.lintSlides(collector);
    else if (mod === "DOC") lastDocBlocks = eng.lintDocument($("doc-editor"), collector);
    return { mod, collector };
  }

  function lintWorkspaceSync() {
    const { mod, collector } = buildLocalWorkspaceLint();
    return collector.finish(mod);
  }

  async function fetchBackendInspectIssues(mod) {
    const invoke = host.__CONSORSOFFICE_INVOKE_BACKEND__;
    if (typeof invoke !== "function") return [];
    try {
      if (mod === "SLIDE") {
        const deck = host.__CONSORSOFFICE_OFFICE_PRINT__?.slideDeckState || [];
        const codec = host.__CONSORSOFFICE_SLIDE_CANVAS_CODEC__;
        const slidePayload = codec?.serializeDeckPayload?.(deck, doc) || { slides: [] };
        const res = await invoke("convert_document_format", JSON.stringify({
          action: "inspect",
          sourceFormat: "pptx",
          ...slidePayload,
        }));
        return Array.isArray(res?.layoutLint?.issues) ? res.layoutLint.issues : [];
      }
      if (mod === "DOC") {
        const editor = $("doc-editor");
        const savePayload = host.__CONSORSOFFICE_SAVE_PAYLOAD__;
        if (!editor || !savePayload?.collectDocBlocks) return [];
        const blocks = savePayload.collectDocBlocks(editor);
        const pageFrame = savePayload.collectPageFrame?.(editor);
        const pageSetup = host.__CONSORSOFFICE_DOC_PAGE_SETUP_CORE__?.payloadOf?.(editor.dataset?.eoPage, editor.dataset?.eoWordMeta);
        const res = await invoke("convert_document_format", JSON.stringify({
          action: "inspect",
          sourceFormat: "docx",
          blocks,
          ...(pageFrame || {}),
          ...(pageSetup || {}),
        }));
        return Array.isArray(res?.layoutLint?.issues) ? res.layoutLint.issues : [];
      }
    } catch {
      return [];
    }
    return [];
  }

  async function lintWorkspace() {
    const { mod, collector } = buildLocalWorkspaceLint();
    const labels = engine().KIND_LABELS;
    const remoteIssues = await fetchBackendInspectIssues(mod);
    for (const remote of remoteIssues) {
      if (!remote || !labels[remote.kind]) continue;
      const pageNo = Math.max(1, Number(remote.pageOrSlide) || 1);
      const targetId = String(remote.targetId || "");
      collector.push({
        kind: remote.kind,
        pageOrSlide: pageNo,
        blockIndex: Number.isInteger(remote.blockIndex) ? remote.blockIndex : null,
        slideIndex: mod === "SLIDE" ? pageNo - 1 : undefined,
        elementId: mod === "SLIDE" && !targetId.startsWith("slide-") ? targetId : null,
        targetId,
        message: String(remote.message || ""),
      });
    }
    return collector.finish(mod);
  }

  function jumpToIssue(issue) {
    if (!issue) return false;
    const mod = activeModuleCode();
    if (mod === "SLIDE" || issue.slideIndex !== undefined) {
      const idx = Math.max(0, Number(issue.slideIndex ?? ((Number(issue.pageOrSlide) || 1) - 1)));
      const thumb = doc.querySelector(`#slide-thumb-list .slide-thumb[data-slide-idx="${idx}"]`);
      if (thumb && !thumb.classList.contains("active")) thumb.click();
      const canvasApi = host.__CONSORSOFFICE_SLIDE_CANVAS__;
      const targetId = String(issue.targetId || "");
      if (issue.elementId || (targetId && !targetId.startsWith("slide-"))) {
        const elId = issue.elementId || targetId;
        canvasApi?.selectElement?.(elId);
        $("slide-canvas-layer")?.querySelector(`.slide-el[data-element-id="${elId}"]`)?.focus?.();
      } else if (targetId.endsWith("-title")) {
        canvasApi?.clearSelection?.();
        $("slide-title-zone")?.focus?.();
      } else {
        canvasApi?.clearSelection?.();
        $("slide-lower-zone")?.focus?.();
      }
      return true;
    }

    const editor = $("doc-editor");
    if (!editor) return false;
    for (const prev of editor.querySelectorAll("[data-eo-lint-active]")) {
      delete prev.dataset.eoLintActive;
    }
    let targetEl = Number.isInteger(issue.blockIndex) ? lastDocBlocks[issue.blockIndex] : null;
    if (!targetEl && issue.targetId === "header") targetEl = editor.querySelector('[data-eo-hf*="Header"], [data-eo-hf="header"]') || editor;
    if (!targetEl && issue.targetId === "footer") targetEl = editor.querySelector('[data-eo-hf*="Footer"], [data-eo-hf="footer"]') || editor;
    if (!targetEl) return false;
    targetEl.dataset.eoLintActive = "true";
    targetEl.scrollIntoView?.({ block: "center" });
    targetEl.focus?.();
    editor.dispatchEvent({ type: "click", target: targetEl });
    return true;
  }

  function inspectDocPrivacy(editorOverride) {
    return engine().inspectDocPrivacy(editorOverride || $("doc-editor"));
  }

  function removeDocPrivacy(kind, editorOverride) {
    return engine().removeDocPrivacy(doc, editorOverride || $("doc-editor"), kind);
  }

  function isInspectChecked(input) {
    if (!input) return false;
    return input.checked === undefined ? input.hasAttribute("checked") : Boolean(input.checked);
  }

  function selectedInspectPrivacy() {
    return new Set(
      Array.from(doc.querySelectorAll("[data-doc-inspect-privacy]"))
        .filter(isInspectChecked)
        .map((input) => input.dataset.docInspectPrivacy || "")
        .filter(Boolean)
    );
  }

  function selectedInspectKinds() {
    const layoutInput = $("doc-inspect-check-layout");
    const placeholderInput = $("doc-inspect-check-placeholder");
    const kinds = new Set();
    if (isInspectChecked(layoutInput)) {
      kinds.add("overflow");
      kinds.add("overlap");
    }
    if (isInspectChecked(placeholderInput)) kinds.add("emptyPlaceholder");
    return kinds;
  }

  function renderDocPrivacy(mod) {
    const sec = $("doc-inspect-privacy-section");
    const list = $("doc-inspect-privacy-list");
    if (!sec || !list) return;
    if (mod !== "DOC") {
      sec.hidden = true;
      list.replaceChildren();
      return;
    }
    const selected = selectedInspectPrivacy();
    const items = inspectDocPrivacy().filter((item) => selected.has(item.key));
    if (items.length === 0) {
      sec.hidden = true;
      list.replaceChildren();
      return;
    }
    const blocked = Boolean(host.__CONSORSOFFICE_DOC_REVIEW_PANE__?.isEditingBlocked?.($("doc-editor")));
    sec.hidden = false;
    const rows = items.map((item) => {
      const li = doc.createElement("li");
      li.className = "doc-inspect-item";
      li.dataset.privacyKind = item.key;
      const desc = doc.createElement("span");
      desc.className = "doc-inspect-desc";
      desc.textContent = `${item.label} (${item.count}건)`;
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "dialog-btn";
      btn.dataset.privacyRemove = item.key;
      btn.textContent = "모두 제거";
      btn.disabled = item.count === 0 || blocked;
      btn.addEventListener("click", () => {
        if (removeDocPrivacy(item.key)) {
          void lintWorkspace().then((report) => renderReport(report));
        }
      });
      li.appendChild(desc);
      li.appendChild(btn);
      return li;
    });
    list.replaceChildren(...rows);
  }

  function renderReport(report) {
    const summaryEl = $("doc-inspect-summary");
    const listEl = $("doc-inspect-list");
    if (!summaryEl || !listEl) return;
    const mod = report?.module || activeModuleCode();
    for (const row of doc.querySelectorAll("[data-doc-inspect-row]")) row.hidden = mod !== "DOC";
    renderDocPrivacy(mod);

    const kinds = selectedInspectKinds();
    const issues = report && report.issueCount > 0 ? report.issues.filter((issue) => kinds.has(issue.kind)) : [];
    if (issues.length === 0) {
      summaryEl.textContent = "문제가 발견되지 않았습니다.";
      listEl.replaceChildren();
      return;
    }

    const counts = { overflow: 0, overlap: 0, emptyPlaceholder: 0 };
    for (const issue of issues) if (Object.hasOwn(counts, issue.kind)) counts[issue.kind] += 1;
    const labels = engine().KIND_LABELS;
    summaryEl.textContent =
      `검사 결과 ${issues.length}건 · 개체 넘침 ${counts.overflow} · 개체 겹침 ${counts.overlap} · 빈 자리표시자 ${counts.emptyPlaceholder}`;

    const rows = issues.map((issue) => {
      const li = doc.createElement("li");
      li.className = "doc-inspect-item";
      li.dataset.kind = issue.kind;
      li.dataset.targetId = String(issue.targetId || "");

      const badge = doc.createElement("span");
      badge.className = "doc-inspect-badge";
      badge.dataset.kind = issue.kind;
      badge.textContent = labels[issue.kind] || issue.kind;

      const desc = doc.createElement("span");
      desc.className = "doc-inspect-desc";
      desc.textContent = issue.message;

      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "dialog-btn doc-inspect-jump-btn";
      btn.textContent = "이동";
      btn.addEventListener("click", () => {
        jumpToIssue(issue);
      });

      li.appendChild(badge);
      li.appendChild(desc);
      li.appendChild(btn);
      return li;
    });
    listEl.replaceChildren(...rows);
  }

  async function open() {
    const mod = activeModuleCode();
    if (mod !== "DOC" && mod !== "SLIDE") {
      host.__CONSORSOFFICE_OFFICE_PRINT__?.notify?.("문서 검사는 문서 및 프레젠테이션 창에서 사용할 수 있습니다.");
      return null;
    }
    const dialog = $("doc-inspect-dialog");
    if (!dialog) return null;
    const report = await lintWorkspace();
    renderReport(report);
    if (!dialog.open) {
      if (typeof dialog.showModal === "function") dialog.showModal();
      else dialog.open = true;
    }
    return report;
  }

  function close() {
    const dialog = $("doc-inspect-dialog");
    if (!dialog?.open) return;
    if (typeof dialog.close === "function") dialog.close();
    else dialog.open = false;
  }

  function appendLintFeedbackAfterVerify() {
    const mod = activeModuleCode();
    if (mod !== "DOC" && mod !== "SLIDE") return;
    const report = lintWorkspaceSync();
    if (report.issueCount <= 0) return;
    const fb = $("status-command-feedback");
    if (fb && !String(fb.textContent || "").includes("문서 검사")) {
      fb.textContent = String(fb.textContent || "").trim() + ` · 문서 검사 ${report.issueCount}건`;
    }
  }

  function bind() {
    if (bound) return;
    const dialog = $("doc-inspect-dialog");
    if (!dialog) return;
    bound = true;

    for (const item of doc.querySelectorAll('.md-item[data-verify-act="doc-inspect"]')) {
      item.addEventListener("click", () => {
        host.__CONSORSOFFICE_CLOSE_MENUS__?.(doc);
        void open();
      });
    }

    const bindDialog = () => {
      $("btn-doc-inspect-rerun")?.addEventListener("click", () => {
        void lintWorkspace().then((report) => renderReport(report));
      });
      $("btn-doc-inspect-close")?.addEventListener("click", () => close());

      for (const closeEl of dialog.querySelectorAll("[data-dialog-close]")) {
        closeEl.addEventListener("click", () => close());
      }
    };
    const lazy = host.__CONSORSOFFICE_DIALOG_LAZY__;
    if (lazy?.onHydrate) lazy.onHydrate("doc-inspect-dialog", bindDialog, doc);
    else bindDialog();

    for (const verifyEl of doc.querySelectorAll('[data-studio-menu-cmd="review-verify"]')) {
      verifyEl.addEventListener("click", () => {
        void (async () => {
          for (let i = 0; i < 40; i += 1) await Promise.resolve();
          appendLintFeedbackAfterVerify();
        })();
      });
    }
  }

  const api = {
    open,
    close,
    lintWorkspace,
    lintWorkspaceSync,
    jumpToIssue,
    containsTemplateToken: (text) => engine().containsTemplateToken(text),
    appendLintFeedbackAfterVerify,
    inspectDocPrivacy,
    removeDocPrivacy,
  };
  host.__CONSORSOFFICE_LAYOUT_LINT__ = api;

  bind();
  doc.addEventListener("DOMContentLoaded", bind);
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
