(function (host) {
  "use strict";

  const MAIL_MERGE_TOKEN_RE = /\{\{([^}]+)\}\}/g;
  const MAIL_MERGE_TOKEN_TEST_RE = /\{\{([^}]+)\}\}/;
  const DEFAULT_MERGE_FIELDS = ["성명", "기관명", "일자"];
  const SHAPE_KINDS = new Set(["roundRect", "rect", "callout", "ellipse", "triangle", "diamond", "rightArrow"]);
  const CHART_LEGENDS = new Set(["right", "bottom", "top", "left", "none"]);
  const SVG_NS = "http://www.w3.org/2000/svg";

  function collectMergeTokens(docEditor) {
    const seen = new Set();
    const tokens = [];
    const text = String(docEditor?.textContent || "");
    for (const m of text.matchAll(MAIL_MERGE_TOKEN_RE)) {
      const inner = String(m[1] || "").trim();
      if (!inner) continue;
      let key = inner;
      if (inner.startsWith("GREETING:")) key = String(inner.slice(9).split("|")[1] || "").trim();
      else if (inner.startsWith("IF:")) key = String(inner.slice(3).split("|")[0] || "").trim();
      else if (inner.startsWith("SKIPIF:")) key = String(inner.slice(7).split("|")[0] || "").trim();
      else if (inner.startsWith("NEXTIF:")) key = String(inner.slice(7).split("|")[0] || "").trim();
      else if (inner.startsWith("ASK:") || inner.startsWith("FILLIN:") || inner.startsWith("SETBOOKMARK:") || inner.startsWith("REF:")) continue;
      else if (/^(?:MERGERC|MERGEREC|MERGESEQ)(?::|$)/.test(inner)) continue;
      else if (inner === "NEXT") continue;
      if (key && !seen.has(key)) {
        seen.add(key);
        tokens.push(key);
      }
    }
    return tokens;
  }

  function replaceTokensInText(text, valueMap, options) {
    const mmData = host.__CONSORSOFFICE_DOC_MAILMERGE_DATA__;
    const map = valueMap || Object.create(null);
    if (mmData?.renderMailMergeText) return mmData.renderMailMergeText(text, map, options);
    const afterRules = mmData?.evalMailRules ? mmData.evalMailRules(text, map, options) : String(text || "");
    return afterRules.replace(MAIL_MERGE_TOKEN_RE, (full, rawKey) => {
      const key = String(rawKey || "").trim();
      if (options?.prompts && Object.hasOwn(options.prompts, key)) return String(options.prompts[key] ?? "");
      return Object.hasOwn(map, key) ? map[key] : full;
    });
  }

  const EXCLUDED_MERGE_CONTAINERS = "#hwp-manuscript-preview, footer, .eo-doc-notes, [data-eo-comments], [data-eo-hf]";

  function isExcludedMergeNode(node) {
    if (!node || node.nodeType !== 1) return false;
    const tag = String(node.tagName || "").toUpperCase();
    if (tag === "FOOTER" || node.id === "hwp-manuscript-preview") return true;
    if (node.classList?.contains?.("eo-doc-notes")) return true;
    const ds = node.dataset;
    return Boolean(ds && (ds.eoComments !== undefined || ds.eoHf !== undefined));
  }

  const SET_BOOKMARK_TOKEN_RE = /\{\{SETBOOKMARK:([^}|]*)\|((?:[^{}]|\{\{[^{}]*\}\})*)\}\}/g;

  function appendMergedTextWithBookmarks(fragment, text, valueMap, options) {
    const parts = [];
    let last = 0;
    let replaced = 0;
    for (const m of String(text || "").matchAll(SET_BOOKMARK_TOKEN_RE)) {
      const before = text.slice(last, m.index);
      if (before) parts.push({ kind: "text", text: before });
      parts.push({ kind: "bookmark", name: String(m[1] || "").trim(), rawValue: String(m[2] || "") });
      last = m.index + m[0].length;
    }
    const tail = text.slice(last);
    if (tail) parts.push({ kind: "text", text: tail });
    for (const part of parts) {
      if (part.kind === "bookmark") {
        const name = part.name;
        if (!name) continue;
        const value = replaceTokensInText(part.rawValue, valueMap, options);
        if (options?.bookmarks) options.bookmarks[name] = value;
        const start = fragment.ownerDocument.createElement("span");
        start.className = "eo-bookmark-start";
        start.setAttribute("contenteditable", "false");
        start.dataset.eoBookmarkStart = name;
        const mid = fragment.ownerDocument.createTextNode(value);
        const end = fragment.ownerDocument.createElement("span");
        end.className = "eo-bookmark-end";
        end.setAttribute("contenteditable", "false");
        end.dataset.eoBookmarkEnd = name;
        fragment.appendChild(start);
        if (value) fragment.appendChild(mid);
        fragment.appendChild(end);
        replaced += 1;
      } else {
        const next = replaceTokensInText(part.text, valueMap, options);
        if (next !== part.text) replaced += 1;
        if (next) fragment.appendChild(fragment.ownerDocument.createTextNode(next));
      }
    }
    return replaced;
  }

  function mergeTokensInDom(docEditor, valueMap, options) {
    let replaced = 0;
    const opts = options && typeof options === "object" ? options : {};
    const walk = (node) => {
      if (!node || isExcludedMergeNode(node)) return;
      if (node.nodeType === 3) {
        const val = node.nodeValue || "";
        if (!val.includes("{{")) return;
        if (val.includes("{{SETBOOKMARK:")) {
          const doc = node.ownerDocument;
          const fragment = doc.createDocumentFragment();
          replaced += appendMergedTextWithBookmarks(fragment, val, valueMap, opts);
          const parent = node.parentNode;
          if (parent) {
            parent.insertBefore(fragment, node);
            node.remove();
          }
          return;
        }
        const nextVal = replaceTokensInText(val, valueMap, opts);
        if (nextVal !== val) {
          node.nodeValue = nextVal;
          replaced += 1;
        }
        return;
      }
      if (node.nodeType === 1 && (!node.childNodes || node.childNodes.length === 0)) {
        const raw = node.textContent || "";
        if (MAIL_MERGE_TOKEN_TEST_RE.test(raw) && !node.closest?.(EXCLUDED_MERGE_CONTAINERS)) {
          if (raw.includes("{{SETBOOKMARK:")) {
            const doc = node.ownerDocument;
            const fragment = doc.createDocumentFragment();
            replaced += appendMergedTextWithBookmarks(fragment, raw, valueMap, opts);
            node.replaceChildren(fragment);
            return;
          }
          const next = replaceTokensInText(raw, valueMap, opts);
          if (next !== raw) {
            node.textContent = next;
            replaced += 1;
          }
        }
        return;
      }
      Array.from(node.childNodes || []).forEach(walk);
    };
    walk(docEditor);
    return replaced;
  }

  function createDocDialogsExt(deps) {
    const {
      document,
      getDocRuns,
      getDocTable,
      insertTextAtSelection,
      withDocStyleUndo,
      computeSmartStats,
      renderModuleOutline,
      getActiveModule,
      openToolDialog,
      closeDialog,
      setFeedback,
    } = deps;

    const $ = (id) => document.getElementById(id);
    let pendingMailMergeRun = null;
    let mergeRecords = [];
    let mergeRecordIdx = 0;
    let mergeSourceName = "";
    let mergePreviewOn = false;
    let mergeLoadSeq = 0;
    let mergeExcluded = new Set();
    let mergeWizardStep = 1;
    let mergeFinishMode = "edit";
    let mergeInputResolver = null;
    let mergeBusy = false;
    let lastMergeMap = null;
    let editingShapeFig = null;
    let editingChartFig = null;
    let editingChartOriginalType = "";
    let bound = false;

    function addMergeFieldRow(name, val, fromRecord = false) {
      const list = $("doc-mailmerge-rows");
      if (!list) return;
      const row = document.createElement("div");
      row.className = "dialog-row doc-mailmerge-row";
      if (fromRecord) row.dataset.eoRecordField = "1";
      const keyInput = document.createElement("input");
      keyInput.type = "text";
      keyInput.className = "dialog-input doc-mm-key";
      keyInput.value = name;
      keyInput.setAttribute("aria-label", "필드 이름");
      const valInput = document.createElement("input");
      valInput.type = "text";
      valInput.className = "dialog-text-input doc-mm-val";
      valInput.value = val;
      valInput.setAttribute("aria-label", "필드 값");
      row.appendChild(keyInput);
      row.appendChild(valInput);
      list.appendChild(row);
      return { row, keyInput, valInput };
    }

    function mergeRecordEntries() {
      return mergeRecords
        .map((rec, index) => ({ rec, index }))
        .filter(({ index }) => !mergeExcluded.has(index));
    }

    function currentMergeEntry() {
      const entries = mergeRecordEntries();
      if (entries.length === 0) return null;
      mergeRecordIdx = Math.max(0, Math.min(entries.length - 1, mergeRecordIdx));
      return entries[mergeRecordIdx];
    }

    function mergeRecordTitle(rec, index) {
      const values = Object.values(rec || {}).map((v) => String(v ?? "").trim()).filter(Boolean);
      const raw = values[0] || ("레코드 " + (index + 1));
      return raw.length > 24 ? raw.slice(0, 23) + "…" : raw;
    }

    function syncMergeRecipientList(entries) {
      const box = $("doc-mailmerge-recipients");
      const list = $("doc-mailmerge-recipients-list");
      const count = $("doc-mailmerge-recipients-count");
      if (!box || !list) return;
      if (mergeRecords.length === 0) {
        box.hidden = true;
        list.replaceChildren();
        if (count) count.textContent = "";
        return;
      }
      box.hidden = false;
      list.replaceChildren();
      const cols = Object.keys(mergeRecords[0] || {}).slice(0, 4);
      const table = document.createElement("table");
      table.className = "doc-mm-rec-table";
      const thead = document.createElement("thead");
      const headRow = document.createElement("tr");
      const thCheck = document.createElement("th");
      thCheck.className = "doc-mm-rec-check";
      const allCb = document.createElement("input");
      allCb.type = "checkbox";
      allCb.checked = entries.length === mergeRecords.length;
      allCb.indeterminate = entries.length > 0 && entries.length < mergeRecords.length;
      allCb.dataset.eoRecordAll = "1";
      allCb.setAttribute("aria-label", "받는 사람 모두 선택");
      thCheck.appendChild(allCb);
      headRow.appendChild(thCheck);
      const thSrc = document.createElement("th");
      thSrc.textContent = "데이터 원본";
      headRow.appendChild(thSrc);
      for (const col of cols) {
        const th = document.createElement("th");
        th.textContent = col;
        headRow.appendChild(th);
      }
      thead.appendChild(headRow);
      table.appendChild(thead);
      const tbody = document.createElement("tbody");
      const srcLabel = mergeSourceName || "데이터 원본";
      for (let i = 0; i < mergeRecords.length; i += 1) {
        const rec = mergeRecords[i] || {};
        const tr = document.createElement("tr");
        const tdCheck = document.createElement("td");
        tdCheck.className = "doc-mm-rec-check";
        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.checked = !mergeExcluded.has(i);
        cb.dataset.eoRecordIndex = String(i);
        cb.setAttribute("aria-label", mergeRecordTitle(rec, i));
        tdCheck.appendChild(cb);
        tr.appendChild(tdCheck);
        const tdSrc = document.createElement("td");
        tdSrc.textContent = srcLabel;
        tr.appendChild(tdSrc);
        for (const col of cols) {
          const td = document.createElement("td");
          const raw = String(rec[col] ?? "").trim();
          td.textContent = raw.length > 24 ? raw.slice(0, 23) + "…" : raw;
          td.title = raw;
          tr.appendChild(td);
        }
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      list.appendChild(table);
      if (count) count.textContent = entries.length + " / " + mergeRecords.length + " 선택";
    }

    function syncMergeRecordUi() {
      const nav = $("doc-mailmerge-nav");
      const indicator = $("doc-mailmerge-rec-label");
      const batchBtn = $("btn-doc-mailmerge-all");
      const finishRow = $("doc-mm-finish-row");
      const entries = mergeRecordEntries();
      const hasData = entries.length > 0;
      if (nav) nav.hidden = !hasData;
      if (batchBtn) batchBtn.hidden = entries.length < 2;
      if (finishRow) finishRow.hidden = !hasData;
      if (hasData) {
        mergeRecordIdx = Math.max(0, Math.min(entries.length - 1, mergeRecordIdx));
        if (indicator) indicator.textContent = (mergeRecordIdx + 1) + " / " + entries.length;
        const rec = entries[mergeRecordIdx].rec || {};
        const list = $("doc-mailmerge-rows");
        if (list) {
          list.replaceChildren();
          const editorTokens = collectMergeTokens($("doc-editor"));
          const keys = [...new Set([...editorTokens, ...Object.keys(rec)])];
          for (const k of keys) addMergeFieldRow(k, rec[k] ?? "", Object.hasOwn(rec, k));
        }
      }
      syncMergeRecipientList(entries);
      syncMergePreview();
    }

    function syncMergePreview() {
      const box = $("doc-mailmerge-preview");
      const btn = $("btn-doc-mailmerge-preview");
      if (btn) btn.setAttribute("aria-pressed", mergePreviewOn ? "true" : "false");
      if (!box) return;
      if (!mergePreviewOn) {
        box.hidden = true;
        box.textContent = "";
        return;
      }
      const map = readMergeMapFromDialog();
      const mmData = host.__CONSORSOFFICE_DOC_MAILMERGE_DATA__;
      const editorText = String($("doc-editor")?.textContent || "");
      const entry = currentMergeEntry();
      const options = {
        prompts: mmData?.defaultPromptValues?.(editorText) || Object.create(null),
        bookmarks: Object.create(null),
        recordNumber: entry ? entry.index + 1 : 1,
        mergeSeq: 1,
      };
      box.hidden = false;
      box.textContent = mmData?.formatRecordPreview
        ? mmData.formatRecordPreview(editorText, map, replaceTokensInText, options)
        : replaceTokensInText(editorText, map, options);
    }

    function clearMergeRecords() {
      mergeRecords = [];
      mergeRecordIdx = 0;
      mergeExcluded = new Set();
      const list = $("doc-mailmerge-rows");
      if (list) {
        list.replaceChildren();
        const tokens = collectMergeTokens($("doc-editor"));
        const keys = tokens.length > 0 ? tokens : DEFAULT_MERGE_FIELDS;
        for (const key of keys) addMergeFieldRow(key, "");
      }
      syncMergeRecordUi();
    }

    function loadMergeDataText(rawText, fileName) {
      mergeLoadSeq += 1;
      const mmData = host.__CONSORSOFFICE_DOC_MAILMERGE_DATA__;
      const res = mmData?.parseDataSourceText?.(rawText, fileName);
      const st = $("doc-mailmerge-status");
      if (!res || res.error) {
        mergeWorkbookSheets = null;
        syncMergeSheetUi([], "");
        clearMergeRecords();
        if (st) st.textContent = res?.error || "데이터 원본을 읽지 못했습니다.";
        return false;
      }
      mergeWorkbookSheets = null;
      syncMergeSheetUi([], "");
      mergeRecords = res.records;
      mergeSourceName = String(fileName || "").trim() || "데이터 원본";
      mergeRecordIdx = 0;
      mergeExcluded = new Set();
      syncMergeRecordUi();
      if (st) st.textContent = "레코드 " + mergeRecords.length + "건 불러옴";
      return true;
    }

    let mergeWorkbookSheets = null;

    function syncMergeSheetUi(sheetNames, activeSheet) {
      const row = $("doc-mailmerge-sheet-row");
      const sel = $("doc-mailmerge-sheet");
      if (!row || !sel) return;
      if (!Array.isArray(sheetNames) || sheetNames.length === 0) {
        row.hidden = true;
        sel.replaceChildren();
        return;
      }
      sel.replaceChildren();
      for (const name of sheetNames) {
        const opt = document.createElement("option");
        opt.value = name;
        opt.textContent = name;
        sel.appendChild(opt);
      }
      sel.value = activeSheet || sheetNames[0];
      row.hidden = false;
    }

    function loadMergeWorkbookSheets(sheets, sheetName, outerSeq) {
      if (Number.isInteger(outerSeq)) {
        if (outerSeq !== mergeLoadSeq) return false;
      } else {
        mergeLoadSeq += 1;
      }
      const mmData = host.__CONSORSOFFICE_DOC_MAILMERGE_DATA__;
      const res = mmData?.parseWorkbookSheets?.(sheets, sheetName);
      const st = $("doc-mailmerge-status");
      if (res?.sheetNames?.length > 0) {
        mergeWorkbookSheets = sheets;
        syncMergeSheetUi(res.sheetNames, res.activeSheet);
      } else {
        mergeWorkbookSheets = null;
        syncMergeSheetUi([], "");
      }
      if (!res || res.error) {
        clearMergeRecords();
        if (st) st.textContent = res?.error || "시트 데이터를 읽지 못했습니다.";
        return false;
      }
      mergeRecords = res.records;
      mergeSourceName = res.activeSheet || "통합 문서";
      mergeRecordIdx = 0;
      mergeExcluded = new Set();
      syncMergeRecordUi();
      if (st) st.textContent = "레코드 " + mergeRecords.length + "건 불러옴 (" + res.activeSheet + ")";
      return true;
    }

    async function loadMergeXlsxBytes(bytes, fileName, outerSeq) {
      const seq = Number.isInteger(outerSeq) ? outerSeq : (mergeLoadSeq += 1);
      const st = $("doc-mailmerge-status");
      const mmData = host.__CONSORSOFFICE_DOC_MAILMERGE_DATA__;
      const decoded = await mmData?.decodeXlsxForMailMerge?.(
        bytes,
        fileName,
        host.__CONSORSOFFICE_INVOKE_BACKEND__,
        host.__CONSORSOFFICE_SHEET_UTILS__?.bytesToBase64,
        host.btoa,
      );
      if (seq !== mergeLoadSeq) return false;
      if (!decoded || decoded.error) {
        mergeWorkbookSheets = null;
        syncMergeSheetUi([], "");
        clearMergeRecords();
        if (st) st.textContent = decoded?.error || "통합 문서를 읽지 못했습니다.";
        return false;
      }
      return loadMergeWorkbookSheets(decoded.sheets, "", seq);
    }

    function syncMergeDocumentType() {
      const sel = $("doc-mailmerge-type");
      if (!sel) return;
      const allowed = new Set(Array.from(sel.options || []).map((o) => o.value));
      const saved = host.__CONSORSOFFICE_DOC_MAILINGS__?.readSettings?.()?.mailMerge?.documentType;
      sel.value = allowed.has(saved) ? saved : "letter";
    }

    const MERGE_STEP_HEADINGS = Object.freeze({
      1: "1/6단계: 문서 유형 선택",
      2: "2/6단계: 시작 문서 선택",
      3: "3/6단계: 받는 사람 선택",
      4: "4/6단계: 편지 작성",
      5: "5/6단계: 편지 미리 보기",
      6: "6/6단계: 병합 완료",
    });

    function setMergeStep(step, options = {}) {
      mergeWizardStep = Math.max(1, Math.min(6, Number(step) || 1));
      const heading = $("doc-mm-step-heading");
      if (heading) heading.textContent = MERGE_STEP_HEADINGS[mergeWizardStep] || MERGE_STEP_HEADINGS[1];
      for (const btn of document.querySelectorAll("#doc-mailmerge-dialog [data-mm-step]")) {
        const on = Number(btn.dataset.mmStep) === mergeWizardStep;
        btn.classList.toggle("dialog-btn-primary", on);
        btn.setAttribute("aria-current", on ? "step" : "false");
      }
      if (options.focus === false) return;
      let target = null;
      if (mergeWizardStep === 1) target = $("doc-mailmerge-type");
      else if (mergeWizardStep === 2) target = $("btn-doc-mailmerge-source");
      else if (mergeWizardStep === 3) {
        target = $("doc-mailmerge-recipients")?.hidden
          ? $("btn-doc-mailmerge-source")
          : ($("doc-mailmerge-recipients-list")?.querySelector("input") || $("btn-doc-mailmerge-source"));
      } else if (mergeWizardStep === 4) target = $("btn-doc-mm-open-addr") || $("doc-mailmerge-rows")?.querySelector("input") || $("btn-doc-mailmerge-add");
      else if (mergeWizardStep === 5) target = $("btn-doc-mailmerge-preview");
      else target = $("doc-mm-finish-row")?.hidden ? $("btn-doc-mailmerge-apply") : $("btn-doc-mailmerge-finish-edit");
      target?.focus?.();
      target?.scrollIntoView?.({ block: "nearest" });
    }

    function openMergeInputDialog(prompts) {
      return new Promise((resolve) => {
        const dlg = $("doc-mailmerge-input-dialog");
        const rows = $("doc-mailmerge-input-rows");
        if (!dlg || !rows) {
          const out = Object.create(null);
          for (const p of prompts) out[p.mapKey] = p.defaultValue ?? "";
          resolve(out);
          return;
        }
        bind();
        rows.replaceChildren();
        prompts.forEach((prompt, i) => {
          const stack = document.createElement("div");
          stack.className = "dialog-stack doc-mm-prompt-stack";
          const label = document.createElement("label");
          label.className = "dialog-label";
          label.htmlFor = "doc-mm-prompt-" + i;
          const full = String(prompt.label || prompt.key || "").trim() || "값";
          label.textContent = full;
          const input = document.createElement("input");
          input.type = "text";
          input.id = "doc-mm-prompt-" + i;
          input.className = "dialog-text-input";
          input.maxLength = 256;
          input.autocomplete = "off";
          input.value = prompt.defaultValue ?? "";
          input.dataset.mmPromptKey = prompt.mapKey;
          stack.appendChild(label);
          stack.appendChild(input);
          rows.appendChild(stack);
        });
        mergeInputResolver = (ok) => {
          mergeInputResolver = null;
          closeDialog?.("doc-mailmerge-input-dialog");
          if (!ok) {
            resolve(null);
            return;
          }
          const out = Object.create(null);
          for (const el of rows.querySelectorAll("[data-mm-prompt-key]")) {
            out[el.dataset.mmPromptKey] = String(el.value ?? "");
          }
          resolve(out);
        };
        const st = $("doc-mailmerge-input-status");
        if (st) st.textContent = "";
        openToolDialog("doc-mailmerge-input-dialog");
        rows.querySelector("input")?.focus?.();
      });
    }

    async function resolveMergePrompts(text) {
      const mmData = host.__CONSORSOFFICE_DOC_MAILMERGE_DATA__;
      const prompts = mmData?.collectMergePrompts?.(text) || [];
      if (prompts.length === 0) return Object.create(null);
      return await openMergeInputDialog(prompts);
    }

    function openMailMergeDialog(onSubmit) {
      bind();
      mergeLoadSeq += 1;
      pendingMailMergeRun = onSubmit;
      mergePreviewOn = false;
      mergeBusy = false;
      const editor = $("doc-editor");
      const list = $("doc-mailmerge-rows");
      if (!list) return;
      list.replaceChildren();
      const tokens = collectMergeTokens(editor);
      if (mergeRecords.length > 0) {
        syncMergeRecordUi();
      } else {
        const keys = tokens.length > 0 ? tokens : DEFAULT_MERGE_FIELDS;
        for (const key of keys) addMergeFieldRow(key, "");
        syncMergeRecordUi();
      }
      syncMergeDocumentType();
      setMergeStep(1, { focus: false });
      const st = $("doc-mailmerge-status");
      if (st) st.textContent = mergeRecords.length > 0 ? "레코드 " + mergeRecords.length + "건 연결됨" : tokens.length > 0 ? "문서 필드 " + tokens.length + "개" : "";
      openToolDialog("doc-mailmerge-dialog");
      list.querySelector(".doc-mm-val")?.focus?.();
    }

    function readMergeMapFromDialog() {
      const list = $("doc-mailmerge-rows");
      const map = Object.create(null);
      if (!list) return map;
      for (const row of list.querySelectorAll(".doc-mailmerge-row")) {
        const key = String(row.querySelector(".doc-mm-key")?.value || "").trim();
        const val = String(row.querySelector(".doc-mm-val")?.value ?? "");
        if (key && (val !== "" || row.dataset?.eoRecordField === "1")) map[key] = val;
      }
      return map;
    }

    const RULE_ONLY_TOKEN_RE = /\{\{\s*(?:ASK:|FILLIN:|SETBOOKMARK:|REF:|MERGERC|MERGEREC|MERGESEQ)/;

    async function applyMailMergeDialog() {
      if (mergeBusy) return;
      const values = readMergeMapFromDialog();
      const docText = String($("doc-editor")?.textContent || "");
      const st = $("doc-mailmerge-status");
      if (Object.keys(values).length === 0 && !RULE_ONLY_TOKEN_RE.test(docText)) {
        if (st) st.textContent = "치환할 필드 값이 없습니다.";
        return;
      }
      mergeBusy = true;
      let answers;
      try {
        answers = await resolveMergePrompts(docText);
      } finally {
        mergeBusy = false;
      }
      if (!answers) return;
      const run = pendingMailMergeRun;
      const entry = currentMergeEntry();
      lastMergeMap = { ...values };
      mergeLoadSeq += 1;
      pendingMailMergeRun = null;
      closeDialog?.("doc-mailmerge-dialog");
      const options = {
        prompts: answers,
        bookmarks: Object.create(null),
        recordNumber: entry ? entry.index + 1 : 1,
        mergeSeq: 1,
      };
      run?.(values, options);
    }

    // 인쇄하기 전에 연결된 데이터 업데이트 (PD-1119): re-applies the last mail-merge values to the tokens left in the editor.
    function refreshLinkedData(editor) {
      if (!editor || !lastMergeMap) return 0;
      return mergeTokensInDom(editor, lastMergeMap);
    }

    function openFinishMergeDialog(mode = "edit") {
      const entries = mergeRecordEntries();
      const st = $("doc-mailmerge-status");
      if (mergeRecords.length === 0) {
        if (st) st.textContent = "연결된 데이터 원본이 없습니다.";
        return false;
      }
      if (entries.length === 0) {
        if (st) st.textContent = "병합할 받는 사람이 없습니다.";
        return false;
      }
      mergeFinishMode = mode === "print" ? "print" : "edit";
      const title = $("doc-mm-finish-title");
      const legend = $("doc-mm-finish-legend");
      if (title) title.textContent = mergeFinishMode === "print" ? "프린터로 병합" : "새 문서로 병합";
      if (legend) legend.textContent = mergeFinishMode === "print" ? "레코드 인쇄" : "레코드 병합";
      const rAll = $("doc-mm-finish-all");
      const rCur = $("doc-mm-finish-current");
      const rRange = $("doc-mm-finish-range");
      if (rAll) rAll.checked = true;
      if (rCur) rCur.checked = false;
      if (rRange) rRange.checked = false;
      const fromEl = $("doc-mm-finish-from");
      const toEl = $("doc-mm-finish-to");
      if (fromEl) { fromEl.value = "1"; fromEl.max = String(entries.length); fromEl.disabled = true; }
      if (toEl) { toEl.value = String(entries.length); toEl.max = String(entries.length); toEl.disabled = true; }
      const fSt = $("doc-mm-finish-status");
      if (fSt) fSt.textContent = "";
      openToolDialog("doc-mailmerge-finish-dialog");
      return true;
    }

    async function finishMergeRecords(mode = "edit", selectedEntries = null) {
      const editor = $("doc-editor");
      const st = $("doc-mailmerge-status");
      if (!editor || mergeRecords.length === 0) {
        if (st) st.textContent = "연결된 데이터 원본이 없습니다.";
        return false;
      }
      const entries = Array.isArray(selectedEntries) ? selectedEntries : mergeRecordEntries();
      if (entries.length === 0) {
        if (st) st.textContent = "병합할 받는 사람이 없습니다.";
        return false;
      }
      const mmData = host.__CONSORSOFFICE_DOC_MAILMERGE_DATA__;
      const cap = mmData?.MAX_BATCH_MERGE_RECORDS || 100;
      const docText = String(editor.textContent || "");
      const slice = entries
        .filter(({ rec }) => !(mmData?.shouldSkipRecord?.(docText, rec)))
        .slice(0, cap);
      if (slice.length === 0) {
        if (st) st.textContent = "조건에 맞는 병합 레코드가 없습니다.";
        return false;
      }
      if (mergeBusy) return false;
      mergeBusy = true;
      let answers;
      try {
        answers = await resolveMergePrompts(docText);
      } finally {
        mergeBusy = false;
      }
      if (!answers) return false;
      const preserved = [];
      const templateNodes = [];
      for (const child of Array.from(editor.childNodes || [])) {
        if (isExcludedMergeNode(child)) preserved.push(child);
        else templateNodes.push(child);
      }
      if (templateNodes.length === 0) return false;
      mergeLoadSeq += 1;
      pendingMailMergeRun = null;
      closeDialog?.("doc-mailmerge-dialog");
      withDocStyleUndo(() => {
        const out = [];
        slice.forEach(({ rec, index }, idx) => {
          const clones = templateNodes.map((n) => n.cloneNode(true));
          if (idx > 0) {
            const firstEl = clones.find((c) => c.nodeType === 1);
            if (firstEl?.dataset) firstEl.dataset.eoBreak = "page";
          }
          const options = {
            prompts: answers,
            bookmarks: Object.create(null),
            recordNumber: index + 1,
            mergeSeq: idx + 1,
          };
          clones.forEach((c) => mergeTokensInDom(c, rec, options));
          out.push(...clones);
        });
        editor.replaceChildren(...out, ...preserved);
        host.__CONSORSOFFICE_DOC_WORD_FIELDS__?.updateFields?.(editor);
        computeSmartStats();
        renderModuleOutline(getActiveModule());
      });
      setFeedback?.("전체 레코드 병합 완료 (" + slice.length + "건)");
      if (mode === "print") {
        const printApi = host.__CONSORSOFFICE_OFFICE_PRINT__;
        if (typeof printApi?.print === "function") {
          try {
            await printApi.print();
          } catch {
            setFeedback?.("인쇄를 시작하지 못했습니다");
            return false;
          }
        } else {
          setFeedback?.("인쇄를 지원하지 않습니다");
          return false;
        }
      }
      return true;
    }

    function applyMailMergeAllRecords() {
      return finishMergeRecords("edit");
    }

    function insertMergeTokenField() {
      const firstKey = String($("doc-mailmerge-rows")?.querySelector(".doc-mm-key")?.value || "").trim() || "필드";
      const token = "{{" + firstKey + "}}";
      mergeLoadSeq += 1;
      closeDialog?.("doc-mailmerge-dialog");
      withDocStyleUndo(() => {
        if (!insertTextAtSelection(token)) {
          const editor = $("doc-editor");
          const p = document.createElement("p");
          p.textContent = token;
          if (editor) insertBlockAfterCaret(editor, p);
        }
        computeSmartStats();
      });
      setFeedback?.("병합 필드 삽입: " + token);
    }

    function buildShapeSvg(kind, wMm, hMm, fillHex, strokeHex, strokeW) {
      const svg = document.createElementNS(SVG_NS, "svg");
      svg.setAttribute("viewBox", "0 0 240 100");
      svg.setAttribute("aria-hidden", "true");
      svg.classList.add("eo-doc-shape-svg");
      svg.style.width = Math.max(24, Math.min(180, wMm)) + "mm";
      svg.style.height = Math.max(12, Math.min(120, hMm)) + "mm";
      let shapeEl;
      if (kind === "ellipse") {
        shapeEl = document.createElementNS(SVG_NS, "ellipse");
        shapeEl.setAttribute("cx", "120");
        shapeEl.setAttribute("cy", "50");
        shapeEl.setAttribute("rx", "114");
        shapeEl.setAttribute("ry", "44");
      } else if (kind === "callout") {
        shapeEl = document.createElementNS(SVG_NS, "path");
        shapeEl.setAttribute("d", "M 8 6 H 232 V 76 H 96 L 68 96 V 76 H 8 Z");
      } else if (kind === "triangle") {
        shapeEl = document.createElementNS(SVG_NS, "polygon");
        shapeEl.setAttribute("points", "120,6 234,94 6,94");
      } else if (kind === "diamond") {
        shapeEl = document.createElementNS(SVG_NS, "polygon");
        shapeEl.setAttribute("points", "120,6 234,50 120,94 6,50");
      } else if (kind === "rightArrow") {
        shapeEl = document.createElementNS(SVG_NS, "polygon");
        shapeEl.setAttribute("points", "6,28 152,28 152,6 234,50 152,94 152,72 6,72");
      } else {
        shapeEl = document.createElementNS(SVG_NS, "rect");
        shapeEl.setAttribute("x", "6");
        shapeEl.setAttribute("y", "6");
        shapeEl.setAttribute("width", "228");
        shapeEl.setAttribute("height", "88");
        if (kind === "roundRect") shapeEl.setAttribute("rx", "14");
      }
      shapeEl.setAttribute("fill", fillHex);
      shapeEl.setAttribute("stroke", strokeHex);
      shapeEl.setAttribute("stroke-width", String(Math.max(0, Math.min(12, Number(strokeW) || 2))));
      svg.appendChild(shapeEl);
      return svg;
    }

    function insertBlockAfterCaret(editor, node) {
      const range = getDocRuns?.()?.currentRange?.();
      let block = range?.startContainer || null;
      while (block && block.parentNode !== editor) block = block.parentNode;
      if (block && block.parentNode === editor) {
        editor.insertBefore(node, block.nextSibling);
        return;
      }
      const tail = Array.from(editor.children || []).find((el) => {
        const tag = String(el.tagName || "").toUpperCase();
        const ds = el.dataset;
        return tag === "FOOTER" || el.id === "hwp-manuscript-preview" || Boolean(ds && (ds.eoHf !== undefined || ds.eoNotes !== undefined || ds.eoComments !== undefined));
      });
      if (tail) editor.insertBefore(node, tail);
      else editor.appendChild(node);
    }

    function syncShapeSwatch(id) {
      const input = $(id);
      const chip = input?.parentElement?.querySelector?.(".dialog-swatch-chip");
      chip?.style?.setProperty?.("--dialog-swatch", input?.value || "");
    }

    function renderDocShapeInto(fig, spec) {
      fig.className = "eo-doc-shape";
      fig.dataset.eoShape = spec.kind;
      fig.dataset.eoShapeFill = spec.fillHex;
      fig.dataset.eoShapeStroke = spec.strokeHex;
      fig.dataset.eoShapeStrokeW = String(spec.strokeW);
      fig.dataset.eoShapeTextColor = spec.textColor;
      fig.dataset.eoShapeW = String(spec.wMm);
      fig.dataset.eoShapeH = String(spec.hMm);
      const cleanAlt = host.__CONSORSOFFICE_A11Y_CORE__?.cleanAltText || host.__CONSORSOFFICE_SAVE_PAYLOAD_TABLE__?.cleanAltText;
      const alt = cleanAlt ? cleanAlt(spec.alt) : String(spec.alt || "").replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim().slice(0, 1024);
      if (alt) {
        fig.dataset.eoAlt = alt;
        fig.setAttribute("aria-label", alt);
      } else {
        delete fig.dataset.eoAlt;
        fig.removeAttribute("aria-label");
      }
      const svg = buildShapeSvg(spec.kind, spec.wMm, spec.hMm, spec.fillHex, spec.strokeHex, spec.strokeW);
      const cap = document.createElement("p");
      cap.className = "eo-doc-shape-text";
      cap.setAttribute("contenteditable", "true");
      cap.style.color = spec.textColor;
      cap.textContent = spec.text;
      fig.replaceChildren(svg, cap);
    }

    const isDocEditBlocked = () => Boolean(host.__CONSORSOFFICE_DOC_REVIEW_PANE__?.guardEditing?.(document, $("doc-editor")));

    function openShapeDialog(existingFig) {
      bind();
      if (isDocEditBlocked()) return;
      editingShapeFig = existingFig?.classList?.contains?.("eo-doc-shape") ? existingFig : null;
      const ds = editingShapeFig?.dataset || {};
      if ($("doc-shape-type")) $("doc-shape-type").value = SHAPE_KINDS.has(ds.eoShape) ? ds.eoShape : "roundRect";
      if ($("doc-shape-text")) $("doc-shape-text").value = editingShapeFig ? (editingShapeFig.querySelector(".eo-doc-shape-text")?.textContent || "") : "도형";
      if ($("doc-shape-fill")) $("doc-shape-fill").value = ds.eoShapeFill || "#dbeafe";
      if ($("doc-shape-stroke")) $("doc-shape-stroke").value = ds.eoShapeStroke || "#2563eb";
      if ($("doc-shape-stroke-w")) $("doc-shape-stroke-w").value = ds.eoShapeStrokeW || "2";
      if ($("doc-shape-text-color")) $("doc-shape-text-color").value = ds.eoShapeTextColor || "#1f2937";
      if ($("doc-shape-w")) $("doc-shape-w").value = ds.eoShapeW || "64";
      if ($("doc-shape-h")) $("doc-shape-h").value = ds.eoShapeH || "28";
      if ($("doc-shape-alt")) $("doc-shape-alt").value = ds.eoAlt || "";
      const delBtn = $("btn-doc-shape-delete");
      if (delBtn) delBtn.hidden = !editingShapeFig;
      syncShapeSwatch("doc-shape-fill");
      syncShapeSwatch("doc-shape-stroke");
      syncShapeSwatch("doc-shape-text-color");
      const st = $("doc-shape-status");
      if (st) st.textContent = "";
      openToolDialog("doc-shape-dialog");
      $("doc-shape-text")?.focus?.();
    }

    function applyShapeDialog() {
      const editor = $("doc-editor");
      if (!editor || isDocEditBlocked()) {
        editingShapeFig = null;
        closeDialog?.("doc-shape-dialog");
        return;
      }
      const kindRaw = $("doc-shape-type")?.value || "roundRect";
      const colorOf = (id, fallback) => {
        const raw = String($(id)?.value || "").trim();
        if (!raw) return fallback;
        return /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(raw) ? raw : null;
      };
      const numberOf = (id, fallback, lo, hi) => {
        const raw = String($(id)?.value ?? "").trim();
        if (!raw) return fallback;
        const n = Number(raw);
        return Number.isFinite(n) && n >= lo && n <= hi ? n : null;
      };
      const fillHex = colorOf("doc-shape-fill", "#dbeafe");
      const strokeHex = colorOf("doc-shape-stroke", "#2563eb");
      const textColor = colorOf("doc-shape-text-color", "#1f2937");
      const strokeW = numberOf("doc-shape-stroke-w", 2, 0.25, 12);
      const wMm = numberOf("doc-shape-w", 64, 24, 180);
      const hMm = numberOf("doc-shape-h", 28, 12, 120);
      if (fillHex === null || strokeHex === null || textColor === null || strokeW === null || wMm === null || hMm === null) return;
      const spec = {
        kind: SHAPE_KINDS.has(kindRaw) ? kindRaw : "roundRect",
        text: String($("doc-shape-text")?.value || "").trim() || "도형",
        fillHex,
        strokeHex,
        strokeW,
        textColor,
        wMm,
        hMm,
        alt: String($("doc-shape-alt")?.value || "").trim().slice(0, 1024),
      };
      const target = editingShapeFig;
      editingShapeFig = null;
      closeDialog?.("doc-shape-dialog");
      withDocStyleUndo(() => {
        if (target && target.parentNode) {
          renderDocShapeInto(target, spec);
        } else {
          const fig = document.createElement("figure");
          renderDocShapeInto(fig, spec);
          insertBlockAfterCaret(editor, fig);
        }
        computeSmartStats();
        renderModuleOutline(getActiveModule());
      });
      setFeedback?.(target ? "도형 서식 수정 완료" : "도형 삽입 완료");
    }

    function readChartJson(ds) {
      if (!ds?.eoChartJson) return null;
      try {
        const parsed = JSON.parse(ds.eoChartJson);
        if (!Array.isArray(parsed?.categories) || !Array.isArray(parsed?.series)) return null;
        const categories = parsed.categories.map((c) => String(c ?? "").trim()).filter(Boolean).slice(0, 256);
        const series = parsed.series.slice(0, 32).map((s, idx) => ({
          name: String(s?.name ?? "").trim() || ("계열 " + (idx + 1)),
          values: Array.isArray(s?.values) ? s.values.slice(0, 256).map((v) => (Number.isFinite(Number(v)) ? Number(v) : 0)) : [],
        })).filter((s) => s.values.length > 0);
        return categories.length > 0 && series.length > 0 ? { categories, series } : null;
      } catch {
        return null;
      }
    }

    function formatChartCategories(categories) {
      return categories.map((c) => (/[,"]/.test(c) ? "\"" + c.replace(/"/g, "\"\"") + "\"" : c)).join(", ");
    }

    function parseChartCategories(raw) {
      const s = String(raw || "");
      const out = [];
      let cur = "";
      let inQuotes = false;
      for (let i = 0; i < s.length; i += 1) {
        const ch = s[i];
        if (inQuotes) {
          if (ch === "\"") {
            if (s[i + 1] === "\"") { cur += "\""; i += 1; }
            else inQuotes = false;
          } else cur += ch;
        } else if (ch === "\"" && cur.trim() === "") {
          inQuotes = true;
          cur = "";
        } else if (ch === ",") {
          const item = cur.trim();
          if (item) out.push(item);
          cur = "";
        } else {
          cur += ch;
        }
      }
      const last = cur.trim();
      if (last) out.push(last);
      return out;
    }

    function parseChartSeries(raw) {
      const series = [];
      for (const line of String(raw || "").split(/\r?\n/)) {
        const t = line.trim();
        if (!t) continue;
        const idx = t.lastIndexOf(":");
        if (idx < 0) continue;
        const name = t.slice(0, idx).trim();
        const values = t.slice(idx + 1).split(",").map((v) => v.trim()).filter(Boolean).map(Number).filter(Number.isFinite);
        if (name && values.length > 0) series.push({ name, values });
      }
      return series;
    }

    function parseChartInputs() {
      const rawCats = $("doc-chart-categories")?.value || $("doc-chart-categories")?.textContent || "";
      const categories = parseChartCategories(rawCats);
      const rawSeries = $("doc-chart-series")?.value || $("doc-chart-series")?.textContent || "";
      const series = parseChartSeries(rawSeries);
      return { categories, series, rawCats: String(rawCats).trim(), rawSeries: String(rawSeries).trim() };
    }

    function renderDocChartInto(fig, spec) {
      fig.className = "eo-doc-chart";
      fig.dataset.eoChart = spec.chartType;
      fig.dataset.eoChartTitle = spec.title;
      fig.dataset.eoChartLegend = spec.legend;
      fig.dataset.eoChartCats = spec.rawCats;
      fig.dataset.eoChartSeries = spec.rawSeries;
      fig.dataset.eoChartJson = JSON.stringify({ categories: spec.categories, series: spec.series });
      const cleanAlt = host.__CONSORSOFFICE_A11Y_CORE__?.cleanAltText || host.__CONSORSOFFICE_SAVE_PAYLOAD_TABLE__?.cleanAltText;
      const alt = cleanAlt ? cleanAlt(spec.alt) : String(spec.alt || "").replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim().slice(0, 1024);
      if (alt) {
        fig.dataset.eoAlt = alt;
        fig.setAttribute("aria-label", alt);
      } else {
        delete fig.dataset.eoAlt;
        fig.removeAttribute("aria-label");
      }
      const children = [];
      const cap = document.createElement("figcaption");
      const heading = document.createElement("p");
      heading.className = "eo-doc-chart-title";
      heading.textContent = spec.title;
      cap.appendChild(heading);
      children.push(cap);

      const svgApi = host.__CONSORSOFFICE_SHEET_CHART_SVG__;
      const utils = host.__CONSORSOFFICE_SHEET_UTILS__;
      if (svgApi?.renderChartSvg && utils?.colIndexToLetters) {
        const map = {};
        map.A1 = { value: "항목", t: "s" };
        spec.categories.forEach((cat, r) => { map["A" + (r + 2)] = { value: cat, t: "s" }; });
        spec.series.forEach((ser, sIdx) => {
          const col = utils.colIndexToLetters(sIdx + 1);
          map[col + "1"] = { value: ser.name, t: "s" };
          spec.categories.forEach((_, r) => {
            const num = Number.isFinite(ser.values[r]) ? ser.values[r] : 0;
            map[col + (r + 2)] = { value: String(num) };
          });
        });
        const svg = svgApi.renderChartSvg({
          document, sheetName: "DocChart", sheetDataStore: { DocChart: map },
          chart: { chartType: spec.chartType, title: spec.title, legend: spec.legend, dataRange: "A1:" + utils.colIndexToLetters(spec.series.length) + (spec.categories.length + 1) },
          width: 460, height: 240,
        });
        if (svg) children.push(svg);
      }

      const table = document.createElement("table");
      table.className = "doc-inline-table eo-doc-chart-data";
      const tbody = document.createElement("tbody");
      const hdr = document.createElement("tr");
      const th0 = document.createElement("td");
      th0.textContent = "항목";
      hdr.appendChild(th0);
      for (const s of spec.series) {
        const td = document.createElement("td");
        td.textContent = s.name;
        hdr.appendChild(td);
      }
      tbody.appendChild(hdr);
      spec.categories.forEach((cat, rIdx) => {
        const tr = document.createElement("tr");
        const c0 = document.createElement("td");
        c0.textContent = cat;
        tr.appendChild(c0);
        for (const s of spec.series) {
          const td = document.createElement("td");
          td.textContent = String(Number.isFinite(s.values[rIdx]) ? s.values[rIdx] : 0);
          tr.appendChild(td);
        }
        tbody.appendChild(tr);
      });
      table.appendChild(tbody);
      children.push(table);
      fig.replaceChildren(...children);
    }

    function openChartDialog(existingFig) {
      bind();
      if (isDocEditBlocked()) return;
      editingChartFig = existingFig?.classList?.contains?.("eo-doc-chart") ? existingFig : null;
      const ds = editingChartFig?.dataset || {};
      const typeSel = $("doc-chart-type");
      const origType = ds.eoChart || "column";
      editingChartOriginalType = editingChartFig ? origType : "";
      if (typeSel) {
        typeSel.value = origType;
        if (typeSel.value !== origType) {
          const opts = Array.from(typeSel.options || typeSel.children || []);
          if (!opts.some((o) => o.value === origType)) typeSel.value = opts[0]?.value || "column";
        }
      }
      if ($("doc-chart-legend")) $("doc-chart-legend").value = CHART_LEGENDS.has(ds.eoChartLegend) ? ds.eoChartLegend : "right";
      if ($("doc-chart-title-input")) $("doc-chart-title-input").value = ds.eoChartTitle || (editingChartFig ? editingChartFig.querySelector(".eo-doc-chart-title")?.textContent || "차트" : "분기별 실적");
      const structured = readChartJson(ds);
      const catsText = structured ? formatChartCategories(structured.categories) : (ds.eoChartCats || "1분기, 2분기, 3분기");
      const seriesText = structured
        ? structured.series.map((s) => s.name + ": " + s.values.join(", ")).join("\n")
        : (ds.eoChartSeries || "실적: 40, 65, 90");
      if ($("doc-chart-categories")) $("doc-chart-categories").value = catsText;
      const seriesEl = $("doc-chart-series");
      if (seriesEl) seriesEl.value = editingChartFig ? seriesText : (seriesEl.value || seriesEl.textContent || seriesText);
      if ($("doc-chart-alt")) $("doc-chart-alt").value = ds.eoAlt || "";
      const delBtn = $("btn-doc-chart-delete");
      if (delBtn) delBtn.hidden = !editingChartFig;
      const st = $("doc-chart-status");
      if (st) st.textContent = "";
      openToolDialog("doc-chart-dialog");
      $("doc-chart-title-input")?.focus?.();
    }

    function applyChartDialog() {
      const editor = $("doc-editor");
      if (!editor || isDocEditBlocked()) {
        editingChartFig = null;
        editingChartOriginalType = "";
        closeDialog?.("doc-chart-dialog");
        return;
      }
      const typeSel = $("doc-chart-type");
      const selVal = typeSel?.value || "";
      const hasOrigOption = editingChartOriginalType && Array.from(typeSel?.options || typeSel?.children || []).some((o) => o.value === editingChartOriginalType);
      const chartType = selVal && (hasOrigOption || !editingChartOriginalType || selVal !== (typeSel?.options?.[0]?.value || "column"))
        ? selVal
        : (editingChartOriginalType || "column");
      const legendRaw = $("doc-chart-legend")?.value || "right";
      const legend = CHART_LEGENDS.has(legendRaw) ? legendRaw : "right";
      const title = String($("doc-chart-title-input")?.value || "").trim() || "차트";
      const { categories, series, rawCats, rawSeries } = parseChartInputs();
      const st = $("doc-chart-status");
      if (categories.length === 0 || series.length === 0) {
        if (st) st.textContent = "항목과 계열 값이 비어 있습니다.";
        return;
      }
      const target = editingChartFig;
      editingChartFig = null;
      editingChartOriginalType = "";
      closeDialog?.("doc-chart-dialog");
      withDocStyleUndo(() => {
        const alt = String($("doc-chart-alt")?.value || "").trim().slice(0, 1024);
        const spec = { chartType, legend, title, categories, series, rawCats, rawSeries, alt };
        if (target && target.parentNode) {
          renderDocChartInto(target, spec);
        } else {
          const fig = document.createElement("figure");
          renderDocChartInto(fig, spec);
          insertBlockAfterCaret(editor, fig);
        }
        computeSmartStats();
        renderModuleOutline(getActiveModule());
      });
      setFeedback?.(target ? "차트 편집 완료" : "차트 삽입 완료");
    }

    function syncFnPreview() {
      const fn = $("doc-fn-name")?.value || "SUM";
      const dir = $("doc-fn-dir")?.value || "ABOVE";
      const prev = $("doc-fn-preview");
      if (prev) prev.textContent = "=" + fn + "(" + dir + ")";
    }

    function openFnWizardDialog() {
      bind();
      const evalBox = $("doc-fn-eval");
      if (evalBox && evalBox.checked === undefined) {
        evalBox.checked = evalBox.getAttribute?.("checked") !== null;
      }
      syncFnPreview();
      const st = $("doc-fn-status");
      const inTable = Boolean(getDocTable()?.selectionAt?.());
      if (st) st.textContent = inTable ? "" : "표 안의 셀을 먼저 선택해야 수식을 삽입할 수 있습니다.";
      openToolDialog("doc-fn-dialog");
      $("btn-doc-fn-ok")?.focus?.();
    }

    function applyFnWizardDialog() {
      const docTable = getDocTable();
      const sel = docTable?.selectionAt?.();
      const st = $("doc-fn-status");
      if (!sel || !sel.from) {
        if (st) st.textContent = "표 안에서 사용";
        return;
      }
      const fn = $("doc-fn-name")?.value || "SUM";
      const dir = $("doc-fn-dir")?.value || "ABOVE";
      const formula = "=" + fn + "(" + dir + ")";
      const autoEval = Boolean($("doc-fn-eval")?.checked);
      closeDialog?.("doc-fn-dialog");
      withDocStyleUndo(() => {
        sel.from.replaceChildren(document.createTextNode(formula));
        if (autoEval) docTable.recalculate();
        computeSmartStats();
      });
      setFeedback?.("표 수식 적용: " + formula);
    }

    function bind() {
      if (bound) return;
      bound = true;
      const lazy = host.__CONSORSOFFICE_DIALOG_LAZY__;
      const whenHydrated = (id, fn) => {
        if (lazy?.onHydrate) lazy.onHydrate(id, fn, document);
        else fn();
      };
      const submitOnEnter = (ev, handler) => {
        if (ev.key === "Enter" && !ev.isComposing && !ev.ctrlKey && !ev.metaKey && !ev.altKey && !ev.shiftKey) {
          ev.preventDefault();
          handler();
        }
      };
      whenHydrated("doc-mailmerge-dialog", () => {
        $("btn-doc-mailmerge-add")?.addEventListener("click", () => {
          const added = addMergeFieldRow("", "");
          added?.keyInput?.focus?.();
        });
        $("btn-doc-mailmerge-token")?.addEventListener("click", insertMergeTokenField);
        $("btn-doc-mailmerge-apply")?.addEventListener("click", applyMailMergeDialog);
        $("btn-doc-mailmerge-all")?.addEventListener("click", applyMailMergeAllRecords);
        $("btn-doc-mailmerge-source")?.addEventListener("click", () => $("doc-mailmerge-file-input")?.click?.());
        $("doc-mailmerge-file-input")?.addEventListener("change", async (ev) => {
          const file = ev.target?.files?.[0];
          if (!file) return;
          ev.target.value = "";
          const maxBytes = host.__CONSORSOFFICE_DOC_MAILMERGE_DATA__?.MAX_SOURCE_BYTES || (2 * 1024 * 1024);
          if (typeof file.size === "number" && (!Number.isFinite(file.size) || file.size < 0 || file.size > maxBytes)) {
            const st = $("doc-mailmerge-status");
            if (st) st.textContent = "데이터 원본 크기가 2 MiB 한도를 초과했습니다.";
            return;
          }
          const seq = (mergeLoadSeq += 1);
          try {
            if (String(file.name || "").toLowerCase().endsWith(".xlsx")) {
              const buf = new Uint8Array(await file.arrayBuffer());
              if (seq !== mergeLoadSeq) return;
              await loadMergeXlsxBytes(buf, file.name, seq);
            } else {
              const text = await file.text();
              if (seq !== mergeLoadSeq) return;
              loadMergeDataText(text, file.name);
            }
          } catch {
            if (seq !== mergeLoadSeq) return;
            const st = $("doc-mailmerge-status");
            if (st) st.textContent = "데이터 원본을 읽지 못했습니다.";
          }
        });
        $("doc-mailmerge-sheet")?.addEventListener("change", (ev) => {
          if (!mergeWorkbookSheets) return;
          loadMergeWorkbookSheets(mergeWorkbookSheets, ev.target?.value || "");
        });
        $("btn-doc-mailmerge-first")?.addEventListener("click", () => {
          const entries = mergeRecordEntries();
          if (entries.length === 0) return;
          mergeRecordIdx = 0;
          syncMergeRecordUi();
        });
        $("btn-doc-mailmerge-prev")?.addEventListener("click", () => {
          const entries = mergeRecordEntries();
          if (entries.length === 0) return;
          mergeRecordIdx = (mergeRecordIdx - 1 + entries.length) % entries.length;
          syncMergeRecordUi();
        });
        $("btn-doc-mailmerge-next")?.addEventListener("click", () => {
          const entries = mergeRecordEntries();
          if (entries.length === 0) return;
          mergeRecordIdx = (mergeRecordIdx + 1) % entries.length;
          syncMergeRecordUi();
        });
        $("btn-doc-mailmerge-last")?.addEventListener("click", () => {
          const entries = mergeRecordEntries();
          if (entries.length === 0) return;
          mergeRecordIdx = entries.length - 1;
          syncMergeRecordUi();
        });
        $("btn-doc-mailmerge-recipients-all")?.addEventListener("click", () => {
          mergeExcluded = new Set();
          syncMergeRecordUi();
        });
        $("btn-doc-mailmerge-recipients-none")?.addEventListener("click", () => {
          mergeExcluded = new Set(mergeRecords.map((_, i) => i));
          syncMergeRecordUi();
        });
        $("doc-mailmerge-recipients-list")?.addEventListener("change", (ev) => {
          const cb = ev.target;
          if (!cb || cb.type !== "checkbox") return;
          if (cb.dataset?.eoRecordAll === "1") {
            mergeExcluded = cb.checked ? new Set() : new Set(mergeRecords.map((_, i) => i));
            syncMergeRecordUi();
            return;
          }
          const idx = Number(cb.dataset?.eoRecordIndex);
          if (!Number.isInteger(idx) || idx < 0 || idx >= mergeRecords.length) return;
          if (cb.checked) mergeExcluded.delete(idx);
          else mergeExcluded.add(idx);
          syncMergeRecordUi();
        });
        $("btn-doc-mm-open-addr")?.addEventListener("click", () => document.querySelector('[data-studio-menu-cmd="doc-address-block"]')?.click());
        $("btn-doc-mm-open-greet")?.addEventListener("click", () => document.querySelector('[data-studio-menu-cmd="doc-greeting-line"]')?.click());
        $("btn-doc-mm-open-rules")?.addEventListener("click", () => document.querySelector('[data-studio-menu-cmd="doc-mail-rules"]')?.click());
        $("doc-mailmerge-type")?.addEventListener("change", (ev) => {
          const value = String(ev.target?.value || "letter");
          const mailings = host.__CONSORSOFFICE_DOC_MAILINGS__;
          const current = mailings?.readSettings?.() || {};
          mailings?.writeSettings?.({ mailMerge: { ...(current.mailMerge || {}), documentType: value } });
        });
        for (const btn of document.querySelectorAll("#doc-mailmerge-dialog [data-mm-step]")) {
          btn.addEventListener("click", () => setMergeStep(Number(btn.dataset.mmStep) || 1));
        }
        $("btn-doc-mailmerge-finish-edit")?.addEventListener("click", () => openFinishMergeDialog("edit"));
        $("btn-doc-mailmerge-finish-print")?.addEventListener("click", () => openFinishMergeDialog("print"));
        $("btn-doc-mailmerge-preview")?.addEventListener("click", () => {
          mergePreviewOn = !mergePreviewOn;
          syncMergePreview();
        });
        $("doc-mailmerge-rows")?.addEventListener("input", () => { if (mergePreviewOn) syncMergePreview(); });
        $("doc-mailmerge-rows")?.addEventListener("keydown", (ev) => {
          if (ev.target?.tagName === "INPUT") submitOnEnter(ev, applyMailMergeDialog);
        });
        const cancelMm = () => {
          mergeLoadSeq += 1;
          pendingMailMergeRun = null;
          closeDialog?.("doc-mailmerge-dialog");
        };
        $("doc-mailmerge-dialog")?.querySelectorAll?.("[data-dialog-close]").forEach((b) => b.addEventListener("click", cancelMm));
        $("doc-mailmerge-dialog")?.addEventListener("close", () => {
          mergeLoadSeq += 1;
          pendingMailMergeRun = null;
        });
      });
      whenHydrated("doc-mailmerge-finish-dialog", () => {
        const syncFinishRange = () => {
          const isRange = Boolean($("doc-mm-finish-range")?.checked);
          const fromEl = $("doc-mm-finish-from");
          const toEl = $("doc-mm-finish-to");
          if (fromEl) fromEl.disabled = !isRange;
          if (toEl) toEl.disabled = !isRange;
        };
        for (const id of ["doc-mm-finish-all", "doc-mm-finish-current", "doc-mm-finish-range"]) {
          $(id)?.addEventListener("change", syncFinishRange);
        }
        $("btn-doc-mm-finish-ok")?.addEventListener("click", () => {
          const entries = mergeRecordEntries();
          const fSt = $("doc-mm-finish-status");
          let slice = entries;
          if ($("doc-mm-finish-current")?.checked) {
            const cur = currentMergeEntry();
            slice = cur ? [cur] : [];
          } else if ($("doc-mm-finish-range")?.checked) {
            const from = Number($("doc-mm-finish-from")?.value || "");
            const to = Number($("doc-mm-finish-to")?.value || "");
            if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from || to > entries.length) {
              if (fSt) fSt.textContent = "범위는 1~" + entries.length + " 사이여야 합니다.";
              return;
            }
            slice = entries.slice(from - 1, to);
          }
          closeDialog?.("doc-mailmerge-finish-dialog");
          void finishMergeRecords(mergeFinishMode, slice);
        });
        $("doc-mailmerge-finish-dialog")?.querySelectorAll?.("[data-dialog-close]").forEach((b) =>
          b.addEventListener("click", () => closeDialog?.("doc-mailmerge-finish-dialog"))
        );
      });
      whenHydrated("doc-mailmerge-input-dialog", () => {
        $("btn-doc-mailmerge-input-ok")?.addEventListener("click", () => mergeInputResolver?.(true));
        $("doc-mailmerge-input-rows")?.addEventListener("keydown", (ev) => {
          if (ev.target?.tagName === "INPUT") submitOnEnter(ev, () => mergeInputResolver?.(true));
        });
        $("doc-mailmerge-input-dialog")?.querySelectorAll?.("[data-dialog-close]").forEach((b) =>
          b.addEventListener("click", () => mergeInputResolver?.(false))
        );
        $("doc-mailmerge-input-dialog")?.addEventListener("close", () => {
          if (mergeInputResolver) mergeInputResolver(false);
        });
      });
      whenHydrated("doc-shape-dialog", () => {
        $("btn-doc-shape-ok")?.addEventListener("click", applyShapeDialog);
        $("btn-doc-shape-delete")?.addEventListener("click", () => {
          const target = editingShapeFig;
          editingShapeFig = null;
          closeDialog?.("doc-shape-dialog");
          if (isDocEditBlocked()) return;
          if (target && target.parentNode) {
            withDocStyleUndo(() => { target.remove(); computeSmartStats(); renderModuleOutline(getActiveModule()); });
            setFeedback?.("도형 삭제 완료");
          }
        });
        ["doc-shape-text", "doc-shape-w", "doc-shape-h", "doc-shape-alt"].forEach((id) =>
          $(id)?.addEventListener("keydown", (ev) => submitOnEnter(ev, applyShapeDialog))
        );
        const picker = host.__CONSORSOFFICE_COLOR_PICKER__;
        for (const id of ["doc-shape-fill", "doc-shape-stroke"]) {
          const hostEl = $(id + "-host");
          const input = $(id);
          if (!hostEl || !input) continue;
          if (picker?.setupColorPicker && hostEl.querySelector?.("[data-color-toggle]") && hostEl.querySelector?.(".sb-hl-palette")) {
            picker.setupColorPicker(hostEl, (color) => {
              if (color) syncShapeSwatch(id);
            });
          } else {
            input.addEventListener?.("change", () => syncShapeSwatch(id));
          }
          syncShapeSwatch(id);
        }
      });
      whenHydrated("doc-chart-dialog", () => {
        $("btn-doc-chart-ok")?.addEventListener("click", applyChartDialog);
        $("btn-doc-chart-delete")?.addEventListener("click", () => {
          const target = editingChartFig;
          editingChartFig = null;
          closeDialog?.("doc-chart-dialog");
          if (isDocEditBlocked()) return;
          if (target && target.parentNode) {
            withDocStyleUndo(() => { target.remove(); computeSmartStats(); renderModuleOutline(getActiveModule()); });
            setFeedback?.("차트 삭제 완료");
          }
        });
        ["doc-chart-title-input", "doc-chart-categories", "doc-chart-alt"].forEach((id) =>
          $(id)?.addEventListener("keydown", (ev) => submitOnEnter(ev, applyChartDialog))
        );
      });
      whenHydrated("doc-fn-dialog", () => {
        $("doc-fn-name")?.addEventListener("change", syncFnPreview);
        $("doc-fn-dir")?.addEventListener("change", syncFnPreview);
        $("btn-doc-fn-ok")?.addEventListener("click", applyFnWizardDialog);
      });
      $("doc-editor")?.addEventListener("dblclick", (ev) => {
        const shapeFig = ev.target?.closest?.("figure.eo-doc-shape");
        if (shapeFig && !ev.target?.closest?.(".eo-doc-shape-text")) {
          ev.preventDefault();
          if (isDocEditBlocked()) return;
          openShapeDialog(shapeFig);
          return;
        }
        const chartFig = ev.target?.closest?.("figure.eo-doc-chart");
        if (chartFig) {
          ev.preventDefault();
          if (isDocEditBlocked()) return;
          openChartDialog(chartFig);
        }
      });
      host.__CONSORSOFFICE_DOC_FORM_CONTROLS__?.bindEditorInteractions?.(document, { document, runs: typeof getDocRuns === "function" ? getDocRuns() : null });
      const editorEl = $("doc-editor");
      if (editorEl && typeof host.MutationObserver === "function" && editorEl.dataset.eoChartWatch !== "1") {
        editorEl.dataset.eoChartWatch = "1";
        let queued = false;
        let batchDirty = false;
        const schedule = () => {
          if (queued) return;
          queued = true;
          (host.requestAnimationFrame ?? ((fn) => host.setTimeout(fn, 16)))(() => {
            queued = false;
            obs.disconnect();
            hydrateDocCharts(editorEl);
            obs.observe(editorEl, { childList: true, subtree: true });
          });
        };
        const obs = new host.MutationObserver(() => {
          if (host.__CONSORSOFFICE_DOC_BATCH__?.isBatchActive?.(editorEl)) {
            batchDirty = true;
            return;
          }
          schedule();
        });
        obs.observe(editorEl, { childList: true, subtree: true });
        host.__CONSORSOFFICE_DOC_BATCH__?.onBatchEnd?.(editorEl, () => {
          const pending = obs.takeRecords?.() || [];
          if (batchDirty || pending.length > 0) {
            batchDirty = false;
            schedule();
          }
        });
        hydrateDocCharts(editorEl);
      }
    }

    function hydrateDocCharts(root) {
      if (!root?.querySelectorAll) return;
      for (const fig of root.querySelectorAll("figure.eo-doc-chart")) {
        if (fig.querySelector("svg")) continue;
        const ds = fig.dataset || {};
        const structured = readChartJson(ds);
        const cats = structured ? structured.categories : parseChartCategories(ds.eoChartCats || "");
        const series = structured ? structured.series : parseChartSeries(ds.eoChartSeries || "");
        if (cats.length === 0 || series.length === 0) continue;
        renderDocChartInto(fig, {
          chartType: ds.eoChart || "column",
          legend: CHART_LEGENDS.has(ds.eoChartLegend) ? ds.eoChartLegend : "right",
          title: ds.eoChartTitle || "차트",
          categories: cats,
          series,
          rawCats: formatChartCategories(cats),
          rawSeries: ds.eoChartSeries || series.map((s) => s.name + ": " + s.values.join(", ")).join("\n"),
          alt: ds.eoAlt || "",
        });
      }
    }

    bind();

    host.__CONSORSOFFICE_DOC_MAILMERGE_UI__ = {
      getContext: () => ({
        records: mergeRecordEntries().map((e) => e.rec),
        allRecords: mergeRecords,
        columns: Object.keys(mergeRecords[0] || {}),
        recordIndex: mergeRecordIdx,
        sourceName: mergeSourceName,
      }),
    };

    return {
      openMailMergeDialog,
      loadMergeDataText,
      loadMergeWorkbookSheets,
      loadMergeXlsxBytes,
      hydrateDocCharts,
      mergeTokensInDom,
      refreshLinkedData,
      openShapeDialog,
      openChartDialog,
      openFnWizardDialog,
    };
  }

  host.__CONSORSOFFICE_CREATE_DOC_DIALOGS_EXT__ = createDocDialogsExt;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
