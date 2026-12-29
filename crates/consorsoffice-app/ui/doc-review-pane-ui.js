(function (host) {
  "use strict";

  // Document Reviewing Pane (`검토 창`), Markup Display modes (`모든 변경 내용` · `단순 변경 내용` ·
  // `변경 내용 없음` · `원본`), and Restrict Editing (`편집 제한…`, `#doc-restrict-dialog`, `PD-471`).
  // Passwords are never stored in plaintext: SHA-256 over salt + password is stored when Web Crypto is available.

  const MARKUP_MODES = Object.freeze({
    all: "모든 변경 내용",
    simple: "단순 변경 내용",
    none: "변경 내용 없음",
    original: "원본",
  });
  const REVIEW_STORAGE_KEY = "consorsoffice.doc-review";
  const REVIEW_MARKUP_MODES = new Set(Object.keys(MARKUP_MODES));
  const REVIEW_ORIENTS = new Set(["vertical", "horizontal"]);

  function readReviewPrefs() {
    const fallback = { balloonMode: "all", reviewerFilter: "", markupMode: "", paneOrient: "" };
    try {
      const raw = JSON.parse(host.localStorage?.getItem?.(REVIEW_STORAGE_KEY) ?? "null");
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return fallback;
      return {
        balloonMode: raw.balloonMode === "comments" || raw.balloonMode === "inline" ? raw.balloonMode : "all",
        reviewerFilter: typeof raw.reviewerFilter === "string" ? raw.reviewerFilter.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 128) : "",
        markupMode: REVIEW_MARKUP_MODES.has(raw.markupMode) ? raw.markupMode : "",
        paneOrient: REVIEW_ORIENTS.has(raw.paneOrient) ? raw.paneOrient : "",
      };
    } catch {
      return fallback;
    }
  }

  function updateReviewPrefs(patch) {
    const next = readReviewPrefs();
    if (patch && typeof patch === "object") {
      if (Object.hasOwn(MARKUP_MODES, patch.markupMode)) next.markupMode = patch.markupMode;
      if (REVIEW_ORIENTS.has(patch.paneOrient)) next.paneOrient = patch.paneOrient;
    }
    try {
      host.localStorage?.setItem?.(REVIEW_STORAGE_KEY, JSON.stringify(next));
    } catch {
    }
    return next;
  }

  const UTF8_ENCODER = typeof TextEncoder === "function" ? new TextEncoder() : null;
  const EDIT_LABELS = Object.freeze({
    readOnly: "변경 내용 없음(읽기 전용)",
    comments: "메모",
    trackedChanges: "변경 내용 추적",
    forms: "양식 채우기",
  });

  const metaApi = () => host.__CONSORSOFFICE_SAVE_DOC_META__;

  const feedback = (document, text) => {
    const el = document?.getElementById?.("status-command-feedback");
    if (el) el.textContent = text;
  };

  function toHex(bytes) {
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }

  function randomSaltHex() {
    const buf = new Uint8Array(16);
    if (host.crypto?.getRandomValues) {
      host.crypto.getRandomValues(buf);
    } else {
      for (let i = 0; i < buf.length; i += 1) buf[i] = ((i * 73 + 19) ^ (Date.now() & 0xff)) & 0xff;
    }
    return toHex(buf);
  }

  async function hashPassword(password, saltHex) {
    const text = String(saltHex) + ":" + String(password);
    const data = UTF8_ENCODER ? UTF8_ENCODER.encode(text) : new Uint8Array([...text].map((ch) => ch.charCodeAt(0) & 0x7f));
    if (host.crypto?.subtle?.digest) {
      const digest = await host.crypto.subtle.digest("SHA-256", data);
      return toHex(new Uint8Array(digest));
    }
    // Deterministic fallback for headless environments without Web Crypto subtle.
    let h1 = 0x811c9dc5;
    let h2 = 0x01000193;
    for (let i = 0; i < data.length; i += 1) {
      h1 = Math.imul(h1 ^ data[i], 0x01000193) >>> 0;
      h2 = Math.imul(h2 ^ (data[i] + i), 0x85ebca6b) >>> 0;
    }
    return (h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0")).repeat(4);
  }

  // ---- Reviewing Pane + Markup Mode

  function updateReviewPaneSummary(document, editor, counts) {
    const pane = document.getElementById("doc-review-pane");
    const summary = document.getElementById("doc-review-summary");
    if (!pane || !editor) return;
    const insCount = counts?.revisions ? counts.revisions.filter((r) => r.kind === "insert").length : editor.querySelectorAll("ins[data-eo-rev-id]").length;
    const delCount = counts?.revisions ? counts.revisions.filter((r) => r.kind === "delete").length : editor.querySelectorAll("del[data-eo-rev-id]").length;
    const commentCount = counts?.comments ? counts.comments.length : editor.querySelectorAll("[data-eo-comments] > article[data-eo-comment-id]").length;
    if (summary) summary.textContent = `삽입 ${insCount} · 삭제 ${delCount} · 메모 ${commentCount}`;
  }

  function toggleReviewPane(env, orient) {
    const document = env.document;
    const pane = document.getElementById("doc-review-pane");
    const list = document.getElementById("doc-review-list");
    if (!pane) return;
    const nextOrient = orient === "horizontal" ? "horizontal" : "vertical";
    const sameOrient = (pane.dataset.eoReviewOrient || "vertical") === nextOrient;
    const nextOpen = pane.hidden || !sameOrient;
    pane.dataset.eoReviewOrient = nextOrient;
    updateReviewPrefs({ paneOrient: nextOrient });
    if (nextOpen) pane.dataset.eoReviewPinned = "1";
    else delete pane.dataset.eoReviewPinned;
    pane.hidden = !nextOpen;
    if (nextOpen) {
      host.__CONSORSOFFICE_DOC_NOTES_API__?.syncAll?.();
      updateReviewPaneSummary(document, env.editor);
      if (list && list.children.length === 0) {
        const empty = document.createElement("p");
        empty.className = "doc-review-text";
        empty.textContent = "검토 항목 0건";
        list.replaceChildren(empty);
      }
    }
    for (const item of document.querySelectorAll('.md-item[data-studio-menu-cmd="doc-review-pane-toggle"]')) {
      item.setAttribute("aria-checked", nextOpen ? "true" : "false");
    }
    host.__CONSORSOFFICE_DOCKED_PANELS__?.syncRightDockOffset?.(document);
    feedback(document, nextOpen ? (nextOrient === "horizontal" ? "검토 창(가로)" : "검토 창(세로)") : "검토 창 닫기");
  }

  function syncMarkupMenuState(document, mode) {
    for (const k of Object.keys(MARKUP_MODES)) {
      for (const item of document.querySelectorAll(`.md-item[data-studio-menu-cmd="doc-markup-${k}"]`)) {
        item.setAttribute("aria-checked", k === mode ? "true" : "false");
      }
    }
  }

  function setMarkupMode(env, mode) {
    if (!Object.hasOwn(MARKUP_MODES, mode) || !env.editor) return;
    env.editor.dataset.eoMarkupMode = mode;
    updateReviewPrefs({ markupMode: mode });
    syncMarkupMenuState(env.document, mode);
    feedback(env.document, "변경 내용 표시: " + MARKUP_MODES[mode]);
  }

  // ---- Restrict Editing (`편집 제한…`)

  function syncEditableDescendants(editor, mode) {
    const nodes = editor.querySelectorAll?.('[contenteditable], [data-eo-protection-prev-editable], .eo-form-ctrl[data-eo-form="text"]') || [];
    const restore = !mode || mode === "trackedChanges";
    for (const el of nodes) {
      const ce = el.getAttribute?.("contenteditable");
      const isEditableAttr = ce === "" || ce === "true" || ce === "plaintext-only";
      const hadPrev = el.dataset.eoProtectionPrevEditable !== undefined;
      const allowForms = mode === "forms" && el.classList?.contains?.("eo-form-ctrl") && el.dataset?.eoForm === "text";
      if (!isEditableAttr && !hadPrev && !allowForms) continue;
      if (restore || allowForms) {
        if (hadPrev) {
          const prev = el.dataset.eoProtectionPrevEditable;
          if (prev === "") el.removeAttribute?.("contenteditable");
          else el.setAttribute("contenteditable", prev);
          delete el.dataset.eoProtectionPrevEditable;
        } else if (allowForms) {
          el.setAttribute("contenteditable", "true");
        }
      } else {
        if (!hadPrev) {
          el.dataset.eoProtectionPrevEditable = ce === null || ce === undefined ? "" : ce;
        }
        el.setAttribute("contenteditable", "false");
      }
    }
  }

  // ---- Editing exceptions (permStart/permEnd ranges, PD-1119)

  function textNodesOf(root) {
    const out = [];
    const visit = (node) => {
      const children = node?.childNodes || [];
      for (const child of children) {
        if (child.nodeType === 3) out.push(child);
        else visit(child);
      }
    };
    visit(root);
    return out;
  }

  function offsetWithinTexts(root, node, offset, nodes) {
    if (!node) return null;
    if (node.nodeType === 3) {
      let total = 0;
      for (const t of nodes) {
        if (t === node) return total + Math.max(0, Math.min(Number(offset) || 0, String(t.textContent || "").length));
        total += String(t.textContent || "").length;
      }
      return null;
    }
    let total = 0;
    const children = node.childNodes || [];
    if (node === root) {
      const limit = Math.max(0, Math.min(Number(offset) || 0, children.length));
      for (let i = 0; i < limit; i += 1) {
        for (const t of textNodesOf(children[i])) total += String(t.textContent || "").length;
      }
      return total;
    }
    for (const t of textNodesOf(node)) total += String(t.textContent || "").length;
    return total;
  }

  function selectionRangeOffsets(document, editor) {
    const sel = document?.getSelection?.() || host.getSelection?.();
    if (!sel || !editor) return null;
    let startNode = null;
    let startOffset = 0;
    let endNode = null;
    let endOffset = 0;
    if (typeof sel.getRangeAt === "function") {
      let range = null;
      try {
        range = sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
      } catch {
        range = null;
      }
      if (!range) return null;
      startNode = range.startContainer;
      startOffset = range.startOffset;
      endNode = range.endContainer;
      endOffset = range.endOffset;
    } else {
      startNode = sel.anchorNode;
      startOffset = sel.anchorOffset;
      endNode = sel.focusNode;
      endOffset = sel.focusOffset;
    }
    if (!startNode || !endNode) return null;
    const inside = (node) => {
      let cur = node;
      while (cur) {
        if (cur === editor) return true;
        cur = cur.parentNode;
      }
      return false;
    };
    if (!inside(startNode) || !inside(endNode)) return null;
    const nodes = textNodesOf(editor);
    const a = offsetWithinTexts(editor, startNode, startOffset, nodes);
    const b = offsetWithinTexts(editor, endNode, endOffset, nodes);
    if (a === null || b === null) return null;
    const from = Math.min(a, b);
    const to = Math.max(a, b);
    return to > from ? { from, to } : null;
  }

  function clearExceptionMarks(editor) {
    for (const el of editor?.querySelectorAll?.("[data-eo-perm-exception]") || []) {
      delete el.dataset.eoPermException;
    }
  }

  function currentUserName() {
    return host.__CONSORSOFFICE_DOC_OPTIONS__?.userName?.() || "";
  }

  function exceptionApplies(exception, user) {
    return !exception.principal || exception.principal === user;
  }

  function applyExceptionMarks(editor, prot) {
    clearExceptionMarks(editor);
    if (!editor || !prot?.enforcement) return;
    if (prot.edit !== "readOnly" && prot.edit !== "comments") return;
    const exceptions = Array.isArray(prot.exceptions) ? prot.exceptions : [];
    if (exceptions.length === 0) return;
    const user = currentUserName();
    const nodes = textNodesOf(editor);
    if (nodes.length === 0) return;
    let cursor = 0;
    for (const textNode of nodes) {
      const len = String(textNode.textContent || "").length;
      const nodeFrom = cursor;
      const nodeTo = cursor + len;
      cursor = nodeTo;
      if (nodeTo <= nodeFrom) continue;
      const hit = exceptions.some((ex) => exceptionApplies(ex, user) && Number(ex.from) < nodeTo && Number(ex.to) > nodeFrom);
      if (!hit) continue;
      let block = textNode.parentNode;
      while (block && block.parentNode && block.parentNode !== editor) block = block.parentNode;
      if (!block || block === editor) continue;
      if (block.dataset.eoPermException === "1") continue;
      block.dataset.eoPermException = "1";
      const ce = block.getAttribute?.("contenteditable");
      if (block.dataset.eoProtectionPrevEditable === undefined) {
        block.dataset.eoProtectionPrevEditable = ce === null || ce === undefined ? "" : ce;
      }
      block.setAttribute?.("contenteditable", "true");
    }
  }

  function isExceptionEditable(editor, node) {
    if (!editor || !node) return false;
    let cur = node;
    while (cur && cur !== editor) {
      if (cur.dataset?.eoPermException === "1") return true;
      cur = cur.parentNode;
    }
    return false;
  }

  function selectionInException(document, editor) {
    const sel = document?.getSelection?.() || host.getSelection?.();
    if (!sel) return false;
    let node = sel.anchorNode || sel.focusNode || null;
    if (!node && typeof sel.getRangeAt === "function") {
      try {
        node = sel.rangeCount > 0 ? sel.getRangeAt(0)?.startContainer : null;
      } catch {
        node = null;
      }
    }
    return isExceptionEditable(editor, node);
  }

  function applyProtectionToEditor(document, editor, prot) {
    if (!editor) return;
    const active = Boolean(prot && prot.enforcement);
    const badge = document.getElementById("status-doc-protection");
    if (!active) {
      delete editor.dataset.eoProtection;
      delete editor.dataset.eoFormatRestricted;
      delete editor.dataset.eoHighlightExceptions;
      if (editor.dataset.eoProtectionPrevEditable !== undefined) {
        editor.setAttribute("contenteditable", editor.dataset.eoProtectionPrevEditable);
        delete editor.dataset.eoProtectionPrevEditable;
      } else {
        editor.setAttribute("contenteditable", "true");
      }
      syncEditableDescendants(editor, null);
      clearExceptionMarks(editor);
      if (badge) {
        badge.textContent = "";
        badge.hidden = true;
      }
      return;
    }
    const blocking = prot.edit === "readOnly" || prot.edit === "comments" || prot.edit === "forms";
    if (blocking) host.__CONSORSOFFICE_DOC_PAGE_FRAME__?.endEdit?.();
    editor.dataset.eoProtection = prot.edit;
    if (prot.formatting) editor.dataset.eoFormatRestricted = "true";
    else delete editor.dataset.eoFormatRestricted;
    if (editor.dataset.eoHighlightExceptions === undefined) editor.dataset.eoHighlightExceptions = "true";
    if (editor.dataset.eoProtectionPrevEditable === undefined) {
      editor.dataset.eoProtectionPrevEditable = editor.getAttribute("contenteditable") || "true";
    }
    if (blocking) {
      editor.setAttribute("contenteditable", "false");
    } else if (prot.edit === "trackedChanges") {
      editor.setAttribute("contenteditable", "true");
      editor.dataset.eoTrackChanges = "true";
    }
    syncEditableDescendants(editor, prot.edit);
    applyExceptionMarks(editor, prot);
    if (badge) {
      badge.textContent = "편집 제한: " + (EDIT_LABELS[prot.edit] || prot.edit);
      badge.hidden = false;
    }
  }

  function isEditingBlocked(editor) {
    const mode = editor?.dataset?.eoProtection;
    return mode === "readOnly" || mode === "comments" || mode === "forms";
  }

  function guardEditing(document, editor, target) {
    const ed = editor || document?.getElementById?.("doc-editor");
    if (!isEditingBlocked(ed)) return false;
    if (target ? isExceptionEditable(ed, target) : selectionInException(document, ed)) return false;
    feedback(document, "편집 제한이 적용된 문서입니다");
    return true;
  }

  function isTrackChangesLocked(editor) {
    return editor?.dataset?.eoProtection === "trackedChanges";
  }

  function isUndoBlocked(document, target, docTabStore) {
    const shell = document?.getElementById?.("app") || document?.querySelector?.(".app-shell");
    const activeMod = shell?.dataset?.module;
    if (activeMod && activeMod !== "DOC") {
      if (target?.activeModule !== "DOC") return false;
      const prot = readActiveDocProtection(document, docTabStore, activeMod);
      return Boolean(prot?.enforcement && (prot.edit === "readOnly" || prot.edit === "comments" || prot.edit === "forms"));
    }
    const editor = document?.getElementById?.("doc-editor");
    if (!isEditingBlocked(editor)) return false;
    return !target || target.scope !== "sheet";
  }

  function readActiveDocProtection(document, docTabStore, activeModule) {
    const M = metaApi();
    if (!M?.readWordMeta) return null;
    const raw = activeModule === "DOC"
      ? document?.getElementById?.("doc-editor")?.dataset?.eoWordMeta
      : docTabStore?.DOC?.layoutStyle?.eoWordMeta;
    return M.readWordMeta(raw)?.docProtection || null;
  }

  function applyProtectionToDocTab(docTab, prot) {
    if (!docTab) return;
    const M = metaApi();
    if (!M?.readWordMeta || !M?.packWordMeta) return;
    if (!docTab.layoutStyle) docTab.layoutStyle = {};
    const wm = M.readWordMeta(docTab.layoutStyle.eoWordMeta);
    if (prot) wm.docProtection = structuredClone(prot);
    else delete wm.docProtection;
    const packed = M.packWordMeta(wm);
    if (packed) docTab.layoutStyle.eoWordMeta = packed;
    else delete docTab.layoutStyle.eoWordMeta;
    if (prot?.enforcement && prot.edit === "trackedChanges") {
      docTab.layoutStyle.eoTrackChanges = "true";
    }
  }

  function readProtection(editor) {
    return metaApi()?.readWordMeta?.(editor?.dataset?.eoWordMeta)?.docProtection || null;
  }

  function writeProtection(env, prot) {
    const editor = env.editor;
    const M = metaApi();
    const cur = M.readWordMeta(editor.dataset.eoWordMeta);
    if (prot) cur.docProtection = prot;
    else delete cur.docProtection;
    const packed = M.packWordMeta(cur);
    if (packed) editor.dataset.eoWordMeta = packed;
    else delete editor.dataset.eoWordMeta;
    applyProtectionToEditor(env.document, editor, prot);
    env.runs?.onMutated?.();
  }

  function installRestrictDialog(env0) {
    const document = env0.document;
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(document);
    let env = env0;

    let nextRegionIndex = 0;

    const syncDialogState = () => {
      const cur = readProtection(env.editor);
      const enforcing = Boolean(cur && cur.enforcement);
      kit.setChecked("doc-restrict-format-enable", Boolean(cur?.formatting));
      kit.setChecked("doc-restrict-enable", enforcing || Boolean(cur));
      kit.setSelect("doc-restrict-edit", cur?.edit || "readOnly");
      kit.setVal("doc-restrict-pass", "");
      const exceptions = Array.isArray(cur?.exceptions) ? cur.exceptions : [];
      kit.setChecked("doc-restrict-everyone", exceptions.some((ex) => !ex.principal));
      const highlightCheck = document.getElementById("doc-restrict-highlight-regions");
      if (highlightCheck) highlightCheck.checked = env.editor?.dataset?.eoHighlightExceptions !== "false";
      const activeSection = document.getElementById("doc-restrict-active-section");
      if (activeSection) activeSection.hidden = !enforcing;
      const startBtn = document.getElementById("btn-doc-restrict-start");
      const stopBtn = document.getElementById("btn-doc-restrict-stop");
      if (startBtn) startBtn.hidden = enforcing;
      if (stopBtn) stopBtn.hidden = !enforcing;
      const list = document.getElementById("doc-restrict-exceptions");
      if (list) {
        list.textContent = exceptions.length === 0
          ? "등록된 예외 없음"
          : "예외 " + exceptions.length + "개: " + exceptions.map((ex) => ex.principal || "모든 사용자").join(", ");
      }
      kit.note("doc-restrict-status", enforcing ? "보호 적용 중: " + (EDIT_LABELS[cur.edit] || cur.edit) : "");
    };

    const addSelectedException = (explicitPrincipal) => {
      const cur = readProtection(env.editor) || {
        edit: kit.val("doc-restrict-edit") || "readOnly",
        formatting: kit.checked("doc-restrict-format-enable"),
        enforcement: false,
      };
      const range = selectionRangeOffsets(document, env.editor);
      if (!range) {
        kit.note("doc-restrict-status", "먼저 문서에서 예외로 둘 구역을 선택합니다");
        return false;
      }
      const principal = explicitPrincipal !== undefined
        ? explicitPrincipal
        : String(kit.val("doc-restrict-exception-principal") || "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 64);
      const exceptions = Array.isArray(cur.exceptions) ? cur.exceptions.slice() : [];
      if (exceptions.length >= 50) {
        kit.note("doc-restrict-status", "예외 항목은 50개까지 등록할 수 있습니다");
        return false;
      }
      exceptions.push({ from: range.from, to: range.to, principal });
      writeProtection(env, { ...cur, exceptions });
      kit.setVal("doc-restrict-exception-principal", "");
      syncDialogState();
      kit.note("doc-restrict-status", "예외 항목을 추가했습니다");
      return true;
    };

    document.getElementById("doc-restrict-everyone")?.addEventListener("change", (ev) => {
      if (ev.target?.checked) addSelectedException("");
    });

    document.getElementById("btn-doc-restrict-add-exception")?.addEventListener("click", () => {
      addSelectedException();
    });

    document.getElementById("btn-doc-restrict-clear-exceptions")?.addEventListener("click", () => {
      const cur = readProtection(env.editor);
      if (!cur) {
        syncDialogState();
        return;
      }
      const next = { ...cur };
      delete next.exceptions;
      writeProtection(env, next);
      syncDialogState();
      kit.note("doc-restrict-status", "예외 항목을 지웠습니다");
    });

    document.getElementById("doc-restrict-highlight-regions")?.addEventListener("change", (ev) => {
      if (env.editor) env.editor.dataset.eoHighlightExceptions = ev.target?.checked ? "true" : "false";
    });

    document.getElementById("btn-doc-restrict-next-region")?.addEventListener("click", () => {
      const regions = Array.from(env.editor?.querySelectorAll?.('[data-eo-perm-exception="1"]') || []);
      if (regions.length === 0) {
        kit.note("doc-restrict-status", "편집할 수 있는 예외 영역이 없습니다");
        return;
      }
      const target = regions[nextRegionIndex % regions.length];
      nextRegionIndex = (nextRegionIndex + 1) % regions.length;
      target.scrollIntoView?.({ block: "center" });
      kit.note("doc-restrict-status", `예외 영역 ${nextRegionIndex === 0 ? regions.length : nextRegionIndex}/${regions.length}`);
    });

    document.getElementById("btn-doc-restrict-start")?.addEventListener("click", async () => {
      const editEnabled = kit.checked("doc-restrict-enable");
      const formatEnabled = kit.checked("doc-restrict-format-enable");
      if (!editEnabled && !formatEnabled) {
        kit.note("doc-restrict-status", "서식 또는 편집 제한 유형을 선택합니다");
        return;
      }
      const edit = kit.val("doc-restrict-edit") || "readOnly";
      const pass = kit.val("doc-restrict-pass");
      const prev = readProtection(env.editor);
      const prot = { edit, enforcement: true };
      if (formatEnabled) prot.formatting = true;
      if (Array.isArray(prev?.exceptions) && prev.exceptions.length > 0) prot.exceptions = prev.exceptions.map((ex) => ({ ...ex }));
      if (pass) {
        const salt = randomSaltHex();
        prot.salt = salt;
        prot.passwordHash = await hashPassword(pass, salt);
      }
      writeProtection(env, prot);
      kit.closeDialog("doc-restrict-dialog");
      feedback(document, "편집 제한 적용: " + (EDIT_LABELS[edit] || edit));
    });

    document.getElementById("btn-doc-restrict-stop")?.addEventListener("click", async () => {
      const cur = readProtection(env.editor);
      if (cur?.passwordHash) {
        const entered = kit.val("doc-restrict-pass");
        const hashed = await hashPassword(entered, cur.salt || "");
        if (hashed !== cur.passwordHash) {
          kit.note("doc-restrict-status", "암호가 일치하지 않습니다");
          return;
        }
      }
      writeProtection(env, null);
      kit.closeDialog("doc-restrict-dialog");
      feedback(document, "편집 제한 중지");
    });

    return (e) => {
      env = e;
      syncDialogState();
      kit.openDialog("doc-restrict-dialog");
    };
  }

  let openRestrict = null;
  const commands = host.__CONSORSOFFICE_DOC_WORD_COMMANDS__;
  commands?.register("doc-review-pane-toggle", (env) => toggleReviewPane(env, env.document.getElementById("doc-review-pane")?.dataset.eoReviewOrient || "vertical"));
  commands?.register("doc-review-pane-horizontal", (env) => toggleReviewPane(env, "horizontal"));
  for (const mode of Object.keys(MARKUP_MODES)) {
    commands?.register("doc-markup-" + mode, (env) => setMarkupMode(env, mode));
  }
  commands?.register("doc-restrict-editing", (env) => {
    openRestrict ??= installRestrictDialog(env);
    openRestrict(env);
  });

  const initialReviewPrefs = readReviewPrefs();
  const initialDocument = host.document || globalThis.document;
  const initialEditor = initialDocument?.getElementById?.("doc-editor");
  if (initialEditor && Object.hasOwn(MARKUP_MODES, initialReviewPrefs.markupMode)) {
    initialEditor.dataset.eoMarkupMode = initialReviewPrefs.markupMode;
    syncMarkupMenuState(initialDocument, initialReviewPrefs.markupMode);
  }
  const initialPane = initialDocument?.getElementById?.("doc-review-pane");
  if (initialPane && Object.hasOwn({ vertical: 1, horizontal: 1 }, initialReviewPrefs.paneOrient)) {
    initialPane.dataset.eoReviewOrient = initialReviewPrefs.paneOrient;
  }

  host.__CONSORSOFFICE_DOC_REVIEW_PANE__ = {
    MARKUP_MODES,
    EDIT_LABELS,
    applyProtectionToEditor,
    updateReviewPaneSummary,
    setMarkupMode,
    isEditingBlocked,
    guardEditing,
    isExceptionEditable,
    selectionRangeOffsets,
    applyExceptionMarks,
    readProtection,
    isTrackChangesLocked,
    isUndoBlocked,
    readActiveDocProtection,
    applyProtectionToDocTab,
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
