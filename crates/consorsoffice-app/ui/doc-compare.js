(function (host) {
  "use strict";

  // DOC document comparison dialog controller (PD-418).
  // Extracts body paragraphs from `#doc-editor`, sends the chosen file to Rust
  // `run_smart_assistant` (`action: "compare_documents"`), and renders LCS diff lines
  // with explicit >512 paragraph cap warnings and error reporting.

  const MAX_COMPARE_FILE_BYTES = 10 * 1024 * 1024;
  const MAX_COMBINE_LINES = 2048;
  const BLOCK_SELECTOR = "p,div,h1,h2,h3,h4,h5,h6,li,blockquote,pre,tr";
  const NESTED_BLOCK_SELECTOR = "p,div,h1,h2,h3,h4,h5,h6,li,blockquote,pre,table,tr";
  const SKIP_TAGS = new Set(["FOOTER", "SCRIPT", "STYLE", "BUTTON", "TEMPLATE", "NOSCRIPT", "SVG"]);

  const tagOf = (el) => String(el?.tagName || "").toUpperCase();
  const isMeta = (el) =>
    SKIP_TAGS.has(tagOf(el)) ||
    el.id === "hwp-manuscript-preview" ||
    Boolean(el.classList?.contains("doc-table-toolbar")) ||
    (typeof el.hasAttribute === "function" && el.hasAttribute("hidden")) ||
    Boolean(el.dataset && (el.dataset.eoPgArtifact !== undefined || el.dataset.eoHf !== undefined || el.dataset.eoComments !== undefined || el.dataset.eoNotes !== undefined || el.dataset.eoTextbox !== undefined));

  function inBodyScope(el, root) {
    for (let cur = el; cur && cur !== root; cur = cur.parentElement) {
      if (isMeta(cur)) return false;
    }
    return true;
  }

  function extractParagraphs(editor) {
    if (!editor?.querySelectorAll) return [];
    const out = [];
    for (const block of editor.querySelectorAll(BLOCK_SELECTOR)) {
      if (!inBodyScope(block, editor)) continue;
      const tag = tagOf(block);
      if (tag === "TR") {
        const cells = [];
        for (const cell of block.querySelectorAll("td,th")) {
          cells.push(String(cell.textContent || "").trim());
        }
        if (cells.length > 0) out.push(cells.join("\t"));
        continue;
      }
      if (block.closest?.("tr") || block.querySelector?.(NESTED_BLOCK_SELECTOR)) continue;
      out.push(String(block.textContent || "").trim());
    }
    if (out.length === 0) {
      const parts = [];
      for (const child of Array.from(editor.childNodes || [])) {
        if (child.nodeType === 1 && isMeta(child)) continue;
        const txt = String(child.textContent || "").trim();
        if (txt) parts.push(txt);
      }
      if (parts.length > 0) out.push(parts.join(" "));
    }
    return out;
  }

  function clearChildren(el) {
    for (let child = el?.firstChild; child; child = el.firstChild) el.removeChild(child);
  }

  let activeEnv = null;
  let lastResult = null;
  let bound = false;
  let requestSeq = 0;

  function feedback(doc, text) {
    const el = doc.getElementById("status-command-feedback");
    if (el) el.textContent = text;
  }

  function syncCombineButton(doc) {
    const btn = doc.getElementById("btn-doc-compare-combine");
    if (!btn) return;
    const hasLines = Boolean(lastResult && Array.isArray(lastResult.lines) && lastResult.lines.length > 0 && lastResult.lines.length <= MAX_COMBINE_LINES);
    const blocked = Boolean(host.__CONSORSOFFICE_DOC_REVIEW_PANE__?.isEditingBlocked?.(activeEnv?.editor));
    btn.disabled = !hasLines || blocked;
  }

  function nextRevId(editor) {
    let maxId = 0;
    for (const el of editor.querySelectorAll?.("[data-eo-rev-id]") || []) {
      const n = Number(el.dataset?.eoRevId);
      if (Number.isInteger(n) && n > maxId) maxId = n;
    }
    return maxId + 1;
  }

  function combineIntoDocument(envOverride) {
    const env = envOverride || activeEnv;
    const doc = env?.document;
    const editor = env?.editor;
    if (!doc || !editor) return false;
    if (host.__CONSORSOFFICE_DOC_REVIEW_PANE__?.guardEditing?.(doc, editor)) return false;
    const lines = lastResult?.lines;
    if (!Array.isArray(lines) || lines.length === 0) return false;
    if (lines.length > MAX_COMBINE_LINES) {
      const statusEl = doc.getElementById("doc-compare-status");
      if (statusEl) statusEl.textContent = "결합 가능한 문단 한도(2048개)를 초과했습니다.";
      return false;
    }
    const author = host.__CONSORSOFFICE_DOC_NOTES__?.DEFAULT_AUTHOR || "작성자";
    const nowIso = new Date().toISOString();
    const apply = () => {
      let revId = nextRevId(editor);
      const keptMeta = [];
      for (const child of Array.from(editor.childNodes || [])) {
        if (child.nodeType === 1 && isMeta(child)) keptMeta.push(child);
        else child.remove?.();
      }
      const anchor = keptMeta[0] || null;
      for (const line of lines) {
        const kind = line.kind === "added" || line.kind === "removed" ? line.kind : "unchanged";
        const text = String(line.text ?? "");
        const p = doc.createElement("p");
        if (kind === "added" || kind === "removed") {
          const rev = doc.createElement(kind === "added" ? "ins" : "del");
          rev.className = kind === "added" ? "eo-rev-ins" : "eo-rev-del";
          rev.dataset.eoRevId = String(revId++);
          rev.dataset.eoRevAuthor = author;
          rev.dataset.eoRevDate = nowIso;
          if (text) rev.appendChild(doc.createTextNode(text));
          else rev.appendChild(doc.createElement("br"));
          p.appendChild(rev);
        } else if (text) {
          p.appendChild(doc.createTextNode(text));
        } else {
          p.appendChild(doc.createElement("br"));
        }
        if (anchor) editor.insertBefore(p, anchor);
        else editor.appendChild(p);
      }
      const notesApi = host.__CONSORSOFFICE_DOC_NOTES__;
      if (typeof notesApi?.syncNotesDom === "function") {
        notesApi.syncNotesDom(editor);
      } else {
        for (const sec of Array.from(editor.querySelectorAll?.("section.eo-doc-notes, section[data-eo-notes]") || [])) {
          const kind = sec.dataset?.eoNotes;
          const hasRef = kind
            ? Boolean(editor.querySelector?.(`sup.eo-note-ref[data-eo-note-kind="${kind}"]`))
            : Boolean(editor.querySelector?.("sup.eo-note-ref"));
          if (!hasRef) sec.remove?.();
        }
      }
      notesApi?.syncCommentsDom?.(editor);
      return { changed: true };
    };
    if (typeof env.runs?.withUndo === "function") env.runs.withUndo(apply);
    else apply();
    host.__CONSORSOFFICE_DOC_PAGES__?.schedule?.();
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(doc);
    kit.closeDialog("doc-compare-dialog");
    feedback(doc, "문서 결합 완료");
    return true;
  }

  function renderLines(doc) {
    const list = doc.getElementById("doc-compare-list");
    if (!list) return;
    clearChildren(list);
    if (!lastResult || !Array.isArray(lastResult.lines)) return;
    const onlyChanges = Boolean(doc.getElementById("doc-compare-only-changes")?.checked);
    let shown = 0;
    for (const line of lastResult.lines) {
      const kind = line.kind === "added" || line.kind === "removed" ? line.kind : "unchanged";
      if (onlyChanges && kind === "unchanged") continue;
      const row = doc.createElement("div");
      row.className = "doc-compare-line doc-compare-" + kind;
      row.dataset.diffKind = kind;
      const prefix = kind === "added" ? "+ " : kind === "removed" ? "- " : "  ";
      row.textContent = prefix + String(line.text ?? "");
      list.appendChild(row);
      shown += 1;
    }
    if (shown === 0) {
      const empty = doc.createElement("div");
      empty.className = "doc-compare-line doc-compare-unchanged";
      empty.textContent = onlyChanges ? "변경된 문단이 없습니다." : "비교할 문단이 없습니다.";
      list.appendChild(empty);
    }
  }

  async function compareBytes(fileName, bytes, envOverride) {
    const env = envOverride || activeEnv;
    if (!env || !env.document) return null;
    const seq = (requestSeq += 1);
    const doc = env.document;
    const nameEl = doc.getElementById("doc-compare-filename");
    const summaryEl = doc.getElementById("doc-compare-summary");
    const statusEl = doc.getElementById("doc-compare-status");
    const listEl = doc.getElementById("doc-compare-list");
    if (nameEl) nameEl.textContent = fileName || "선택 안 함";
    if (statusEl) statusEl.textContent = "";
    if (summaryEl) summaryEl.textContent = "";
    clearChildren(listEl);
    lastResult = null;
    syncCombineButton(doc);

    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
    if (u8.byteLength === 0) {
      if (statusEl) statusEl.textContent = "빈 파일은 비교할 수 없습니다.";
      return null;
    }
    if (u8.byteLength > MAX_COMPARE_FILE_BYTES) {
      if (statusEl) statusEl.textContent = "비교 파일 크기 한도(10 MiB)를 초과했습니다.";
      return null;
    }
    if (typeof env.invokeIpc !== "function") {
      if (statusEl) statusEl.textContent = "문서 비교 엔진에 연결할 수 없습니다.";
      return null;
    }

    try {
      const b64 = host.__CONSORSOFFICE_SHEET_UTILS__.bytesToBase64(u8);
      const before = extractParagraphs(env.editor);
      const raw = await env.invokeIpc(
        "run_smart_assistant",
        JSON.stringify({
          action: "compare_documents",
          before,
          afterFileName: fileName,
          afterSourceBase64: b64,
        })
      );
      if (seq !== requestSeq) return null;
      const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
      lastResult = parsed;
      const sum = parsed?.summary || { added: 0, removed: 0, unchanged: 0 };
      if (summaryEl) {
        summaryEl.textContent =
          "추가 " + (sum.added || 0) + " · 삭제 " + (sum.removed || 0) + " · 동일 " + (sum.unchanged || 0);
      }
      if (statusEl) statusEl.textContent = parsed?.warning || "";
      renderLines(doc);
      syncCombineButton(doc);
      feedback(doc, parsed?.truncated ? "문서 비교 완료(상위 512개 문단)" : "문서 비교 완료");
      return parsed;
    } catch (err) {
      if (seq !== requestSeq) return null;
      const msg = String(err?.message || err || "문서 비교에 실패했습니다.");
      if (statusEl) statusEl.textContent = msg;
      feedback(doc, "문서 비교 실패");
      return null;
    }
  }

  function bindDialog(doc) {
    if (bound) return;
    bound = true;
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(doc);
    const dlg = doc.getElementById("doc-compare-dialog");
    let input = doc.getElementById("doc-compare-file-input");
    if (!input && dlg) {
      input = doc.createElement("input");
      input.id = "doc-compare-file-input";
      input.type = "file";
      input.hidden = true;
      input.setAttribute("accept", ".docx,.doc,.odt,.rtf,.hwpx,.hwp,.pages,.md,.markdown,.txt");
      input.setAttribute("aria-label", "비교할 문서 선택");
      dlg.appendChild(input);
    }

    doc.getElementById("btn-doc-compare-pick")?.addEventListener("click", () => {
      if (!input) return;
      input.value = "";
      input.click();
    });

    input?.addEventListener("change", async () => {
      const file = input.files?.[0];
      if (!file) return;
      const size = Number(file.size);
      if (Number.isFinite(size) && size > MAX_COMPARE_FILE_BYTES) {
        requestSeq += 1;
        lastResult = null;
        const nameEl = doc.getElementById("doc-compare-filename");
        const summaryEl = doc.getElementById("doc-compare-summary");
        const statusEl = doc.getElementById("doc-compare-status");
        if (nameEl) nameEl.textContent = file.name || "선택 안 함";
        if (summaryEl) summaryEl.textContent = "";
        if (statusEl) statusEl.textContent = "비교 파일 크기 한도(10 MiB)를 초과했습니다.";
        clearChildren(doc.getElementById("doc-compare-list"));
        return;
      }
      const seq = requestSeq;
      const buf = typeof file.arrayBuffer === "function" ? await file.arrayBuffer() : new ArrayBuffer(0);
      if (seq !== requestSeq) return;
      await compareBytes(file.name, new Uint8Array(buf));
    });

    doc.getElementById("doc-compare-only-changes")?.addEventListener("change", () => renderLines(doc));
    doc.getElementById("btn-doc-compare-combine")?.addEventListener("click", () => combineIntoDocument());

    dlg?.querySelectorAll("[data-dialog-close]")?.forEach((btn) =>
      btn.addEventListener("click", () => {
        requestSeq += 1;
        kit.closeDialog("doc-compare-dialog");
      })
    );
  }

  function openDialog(env) {
    if (!env || env.module !== "DOC") return;
    const doc = env.document;
    bindDialog(doc);
    requestSeq += 1;
    activeEnv = env;
    lastResult = null;
    const nameEl = doc.getElementById("doc-compare-filename");
    const summaryEl = doc.getElementById("doc-compare-summary");
    const statusEl = doc.getElementById("doc-compare-status");
    const listEl = doc.getElementById("doc-compare-list");
    const onlyEl = doc.getElementById("doc-compare-only-changes");
    if (nameEl) nameEl.textContent = "선택 안 함";
    if (summaryEl) summaryEl.textContent = "";
    if (statusEl) statusEl.textContent = "";
    if (onlyEl) onlyEl.checked = false;
    clearChildren(listEl);
    syncCombineButton(doc);
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(doc);
    kit.openDialog("doc-compare-dialog");
  }

  host.__CONSORSOFFICE_DOC_WORD_COMMANDS__?.register("doc-compare", openDialog);
  host.__CONSORSOFFICE_DOC_COMPARE__ = {
    extractParagraphs,
    compareBytes,
    combineIntoDocument,
    openDialog,
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
