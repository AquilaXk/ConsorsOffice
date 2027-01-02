(function (host) {
  "use strict";

  // PDF studio edits on the opened file's objects (PD-170). In the desktop shell the PDF that a
  // window opens is also handed to the shell once (`pdf_edit_open`); the existing controls then
  // work on that file instead of on its text: the rotation control turns the pages, the stamp and
  // watermark controls lay text over them, 페이지 분할·병합 merges or splits, and saving writes the
  // edited PDF with the original's pictures, fonts and layout. Without the shell, or for a file the
  // shell refuses (encrypted, over a limit), nothing changes: the text model keeps working as it did.
  // The page never sees a path; it sends bytes once and gets names, counts and sentences back.

  const STAMP_BADGE_ID = "pdf-stamp-badge";
  const WATERMARK_LAYER_ID = "pdf-watermark-layer";
  const HIGHLIGHT_INPUT_ID = "pdf-highlight-input";
  const HIGHLIGHT_KIND_ID = "pdf-highlight-kind";
  const HIGHLIGHT_COLOR_ID = "pdf-highlight-color";
  const FORM_APPLICANT_ID = "pdf-form-applicant";
  const FORM_DEPT_ID = "pdf-form-dept";
  const MAX_REDACTION_REGIONS = 256;
  const MAX_REDACT_COORD_PT = 100000;
  const MAX_INK_STROKES = 512;
  const MAX_INK_POINTS_PER_STROKE = 2048;
  const MAX_INK_TOTAL_POINTS = 65536;
  const MIN_INK_WIDTH = 1;
  const MAX_INK_WIDTH = 24;
  const MAX_INK_COORD = 100000;
  const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
  const MAX_FORM_NAME_CHARS = 256;
  const MAX_FORM_VALUE_CHARS = 200;
  const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;

  function createPdfEdit(deps) {
    const { document, desktopBridge, getPdfRotationDeg } = deps;
    let active = false;
    let lastPageCount = 0;
    let sentMarkup = false;
    let sentForm = false;
    let sentRedactions = false;
    let formBaselines = new Map();
    let pendingFormFields = new Map();
    let redactionRegions = [];
    let inkStrokes = [];
    let openToken = 0;
    let openChain = Promise.resolve();

    const shell = () => (desktopBridge?.isAvailable?.() ? desktopBridge.pdfEdit : null);
    const reason = (err) => err?.message || String(err);

    function isActive() {
      return active;
    }

    function pageCount() {
      return lastPageCount;
    }

    function dropSessionState() {
      active = false;
      lastPageCount = 0;
      sentMarkup = false;
      sentForm = false;
      sentRedactions = false;
      formBaselines = new Map();
      pendingFormFields = new Map();
      redactionRegions = [];
      inkStrokes = [];
    }

    // Leaving the module or restoring another document drops the local session so a later save never
    // sends this window's edits to a PDF file that is no longer the open one.
    function reset() {
      openToken += 1;
      dropSessionState();
    }

    // Called after a PDF was decoded into the studio. Returns the text to add to the status line:
    // empty outside the shell, otherwise whether the original's objects are being edited.
    async function open(fileName, bytes, options) {
      const token = ++openToken;
      dropSessionState();
      formBaselines = new Map(
        Array.from(document.querySelectorAll("#pdf-form-extracted input[data-pdf-form-field]")).map((input) => [
          input.dataset.pdfFormField,
          input.value,
        ]),
      );
      const bridge = shell();
      if (!bridge) return "";
      try {
        const decB64 = typeof options?.decryptedPdfBase64 === "string" ? options.decryptedPdfBase64 : "";
        const rawB64 = typeof options?.sourceBase64 === "string" ? options.sourceBase64 : "";
        const b64 = decB64
          ? decB64
          : rawB64 && Math.abs(Math.floor((rawB64.length * 3) / 4) - bytes.length) <= 4
            ? rawB64
            : host.__CONSORSOFFICE_SHEET_UTILS__.bytesToBase64(bytes, (bin) => host.btoa(bin));
        // Shell opens run in call order so the shell's session always matches the last file opened.
        const run = openChain.then(() => bridge.open(fileName, b64));
        openChain = run.then(() => {}, () => {});
        const state = await run;
        if (token !== openToken) return "";
        active = true;
        lastPageCount = Number.isSafeInteger(state?.pages) && state.pages > 0 ? state.pages : 0;
        return " · 원본 PDF 편집 사용 (" + state.pages + "페이지 · 그림·글꼴·배치 보존)";
      } catch (err) {
        if (token !== openToken) return "";
        return " · 원본 PDF 편집 불가: " + reason(err) + " (읽어 온 텍스트만 편집합니다)";
      }
    }

    function textOf(id) {
      return (document.getElementById(id)?.textContent || "").trim();
    }

    function valOf(id) {
      return String(document.getElementById(id)?.value || "").trim();
    }

    function collectChangedFormFields() {
      const merged = new Map();
      for (const input of document.querySelectorAll("#pdf-form-extracted input[data-pdf-form-field]")) {
        if (input.value !== (formBaselines.get(input.dataset.pdfFormField) ?? "")) {
          merged.set(input.dataset.pdfFormField, input.value);
        }
      }
      for (const [name, value] of pendingFormFields.entries()) {
        merged.set(name, value);
      }
      return Array.from(merged.entries()).map(([name, value]) => ({ name, value }));
    }

    function markFormFieldsSaved() {
      for (const input of document.querySelectorAll("#pdf-form-extracted input[data-pdf-form-field]")) {
        formBaselines.set(input.dataset.pdfFormField, input.value);
      }
      pendingFormFields.clear();
    }

    // Queues a physical redaction rectangle for the open PDF (PD-1133 / PD-1158).
    // Fails closed when no original PDF shell session is active or when bounds/coordinates are invalid.
    function addRedactionRegion(region) {
      if (!active) {
        throw new Error("원본 PDF 편집 세션이 활성화되어 있지 않아 영구 가리기를 적용할 수 없습니다.");
      }
      if (!region || typeof region !== "object") {
        throw new Error("영구 가리기 영역 정보가 올바르지 않습니다.");
      }
      if (redactionRegions.length >= MAX_REDACTION_REGIONS) {
        throw new Error(`PDF 영구 가리기 영역 수가 한도(${MAX_REDACTION_REGIONS}개)를 초과합니다.`);
      }
      const page = Number(region.page);
      if (!Number.isSafeInteger(page) || page < 1 || (lastPageCount > 0 && page > lastPageCount)) {
        throw new Error(`영구 가리기 대상 쪽(${String(region.page)})이 올바르지 않습니다.`);
      }
      const x = Number(region.x);
      const y = Number(region.y);
      const width = Number(region.width ?? region.w);
      const height = Number(region.height ?? region.h);
      if (
        !Number.isFinite(x) ||
        !Number.isFinite(y) ||
        !Number.isFinite(width) ||
        !Number.isFinite(height) ||
        width <= 0 ||
        height <= 0 ||
        Math.abs(x) > MAX_REDACT_COORD_PT ||
        Math.abs(y) > MAX_REDACT_COORD_PT ||
        width > MAX_REDACT_COORD_PT ||
        height > MAX_REDACT_COORD_PT
      ) {
        throw new Error("영구 가리기 영역 좌표가 올바르지 않습니다.");
      }
      const normalized = {
        page,
        x: x === 0 ? 0 : x,
        y: y === 0 ? 0 : y,
        width,
        height,
        verifyZeroResidual: region.verifyZeroResidual !== false,
      };
      redactionRegions.push(normalized);
      return { ...normalized };
    }

    function getRedactionRegions() {
      return redactionRegions.map((r) => ({ ...r }));
    }

    function replaceRedactionRegions(list) {
      if (!active) return [];
      const items = Array.isArray(list) ? list : [];
      const next = [];
      for (let i = 0; i < items.length && next.length < MAX_REDACTION_REGIONS; i += 1) {
        const region = items[i];
        if (!region || typeof region !== "object") continue;
        const page = Number(region.page);
        if (!Number.isSafeInteger(page) || page < 1 || (lastPageCount > 0 && page > lastPageCount)) continue;
        const x = Number(region.x);
        const y = Number(region.y);
        const width = Number(region.width ?? region.w);
        const height = Number(region.height ?? region.h);
        if (
          !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) || !Number.isFinite(height) ||
          width <= 0 || height <= 0 ||
          Math.abs(x) > MAX_REDACT_COORD_PT || Math.abs(y) > MAX_REDACT_COORD_PT ||
          width > MAX_REDACT_COORD_PT || height > MAX_REDACT_COORD_PT
        ) continue;
        next.push({
          page,
          x: x === 0 ? 0 : x,
          y: y === 0 ? 0 : y,
          width,
          height,
          verifyZeroResidual: region.verifyZeroResidual !== false,
        });
      }
      redactionRegions = next;
      return getRedactionRegions();
    }

    function getInkStrokes() {
      return inkStrokes.map((s) => {
        const copy = {
          page: s.page,
          color: s.color,
          width: s.width,
          points: s.points.map((p) => [p[0], p[1]]),
        };
        if (s.viewWidth !== undefined && s.viewHeight !== undefined) {
          copy.viewWidth = s.viewWidth;
          copy.viewHeight = s.viewHeight;
        }
        return copy;
      });
    }

    // Validates and stores freehand ink strokes for ISO 32000-1 `/Subtype /Ink` persistence on save.
    // Rejects invalid coordinates, colors, widths, pages, or point/stroke counts over limits.
    function setInkStrokes(strokes) {
      if (!Array.isArray(strokes) || strokes.length === 0) {
        inkStrokes = [];
        return [];
      }
      const next = [];
      let totalPoints = 0;
      for (let i = 0; i < strokes.length && next.length < MAX_INK_STROKES; i += 1) {
        const raw = strokes[i];
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
        const page = Number(raw.page);
        if (!Number.isSafeInteger(page) || page < 1 || (lastPageCount > 0 && page > lastPageCount)) continue;
        const color = String(raw.color || "").trim().toLowerCase();
        if (!HEX_COLOR_RE.test(color)) continue;
        const width = Number(raw.width);
        if (!Number.isFinite(width) || width < MIN_INK_WIDTH || width > MAX_INK_WIDTH) continue;
        if (!Array.isArray(raw.points) || raw.points.length === 0 || raw.points.length > MAX_INK_POINTS_PER_STROKE) continue;
        if (totalPoints + raw.points.length > MAX_INK_TOTAL_POINTS) break;
        const cleanPoints = [];
        let pointsValid = true;
        for (let j = 0; j < raw.points.length; j += 1) {
          const pt = raw.points[j];
          if (!Array.isArray(pt) || pt.length < 2) {
            pointsValid = false;
            break;
          }
          const x = Number(pt[0]);
          const y = Number(pt[1]);
          if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x > MAX_INK_COORD || y > MAX_INK_COORD) {
            pointsValid = false;
            break;
          }
          cleanPoints.push([Math.round(x * 10) / 10, Math.round(y * 10) / 10]);
        }
        if (!pointsValid || cleanPoints.length === 0) continue;
        const entry = {
          page,
          color,
          width: Math.round(width * 10) / 10,
          points: cleanPoints,
        };
        const vw = Number(raw.viewWidth);
        const vh = Number(raw.viewHeight);
        if (Number.isFinite(vw) && Number.isFinite(vh) && vw > 0 && vh > 0 && vw <= MAX_INK_COORD && vh <= MAX_INK_COORD) {
          entry.viewWidth = Math.round(vw * 10) / 10;
          entry.viewHeight = Math.round(vh * 10) / 10;
        }
        next.push(entry);
        totalPoints += cleanPoints.length;
      }
      inkStrokes = next;
      return getInkStrokes();
    }

    // Updates an AcroForm field value (`/Tx`, `/Btn`, `/Ch`) by field name and syncs any matching
    // studio input (PD-1133 / PD-1158). Fails closed on invalid names/values or inactive session.
    function setFormFieldValue(fieldName, value) {
      const name = String(fieldName ?? "").trim();
      if (!name || Array.from(name).length > MAX_FORM_NAME_CHARS || CONTROL_CHAR_RE.test(name)) {
        throw new Error("양식 필드 이름은 제어문자 없이 256자 이내여야 합니다.");
      }
      const text = String(value ?? "").trim();
      if (Array.from(text).length > MAX_FORM_VALUE_CHARS || CONTROL_CHAR_RE.test(text)) {
        throw new Error("양식 필드 값은 줄바꿈 없이 200자 이내여야 합니다.");
      }
      const lower = name.toLowerCase();
      let matchedDom = false;
      const appEl = document.getElementById(FORM_APPLICANT_ID);
      const deptEl = document.getElementById(FORM_DEPT_ID);
      if (["applicant", "신청인", "성명", "이름", "신청자", "작성자"].includes(lower) && appEl) {
        appEl.value = text;
        matchedDom = true;
      } else if (["dept", "department", "부서", "부서명", "소속"].includes(lower) && deptEl) {
        deptEl.value = text;
        matchedDom = true;
      } else {
        for (const input of document.querySelectorAll("#pdf-form-extracted input[data-pdf-form-field]")) {
          const domName = String(input.dataset.pdfFormField || "").trim();
          if (domName === name || domName.toLowerCase() === lower) {
            input.value = text;
            matchedDom = true;
            break;
          }
        }
      }
      if (!active && !matchedDom) {
        throw new Error("원본 PDF 편집 세션이 활성화되어 있지 않아 양식 필드를 채울 수 없습니다.");
      }
      if (active) {
        pendingFormFields.set(name, text);
      }
      return { name, value: text };
    }

    // What the page shows now, as the shell needs it: rotation, stamp/watermark, markup,
    // applicant/department/generic AcroForm fields, and physical redaction regions.
    async function syncFromUi() {
      const bridge = shell();
      if (!active || !bridge) return null;
      const turn = ((Math.round(Number(getPdfRotationDeg()) || 0) % 360) + 360) % 360;
      await bridge.apply({ kind: "turn", degrees: turn });
      let last = await bridge.apply({ kind: "overlay", stamp: textOf(STAMP_BADGE_ID), watermark: textOf(WATERMARK_LAYER_ID) });
      const hlText = valOf(HIGHLIGHT_INPUT_ID);
      if (hlText !== "" || sentMarkup) {
        const style = valOf(HIGHLIGHT_KIND_ID) === "underline" ? "underline" : "highlight";
        const color = valOf(HIGHLIGHT_COLOR_ID) || "#FFFF00";
        last = await bridge.apply({ kind: "markup", text: hlText, style, color });
        sentMarkup = hlText !== "";
      }
      let applicant = valOf(FORM_APPLICANT_ID);
      let department = valOf(FORM_DEPT_ID);
      const rawFields = collectChangedFormFields();
      const fields = [];
      for (const f of rawFields) {
        const lower = String(f.name || "").trim().toLowerCase();
        if (!applicant && ["applicant", "신청인", "신청인 성명", "성명", "이름", "신청자", "작성자"].includes(lower)) {
          applicant = f.value;
        } else if (!department && ["dept", "department", "부서", "부서명", "소속", "소속 부서명"].includes(lower)) {
          department = f.value;
        } else {
          fields.push(f);
        }
      }
      if (applicant !== "" || department !== "" || fields.length > 0 || sentForm) {
        const op = { kind: "form", applicant, department };
        if (fields.length > 0) op.fields = fields;
        last = await bridge.apply(op);
        sentForm = applicant !== "" || department !== "";
        markFormFieldsSaved();
      }
      if (redactionRegions.length > 0 || sentRedactions) {
        last = await bridge.apply({
          kind: "redact",
          regions: redactionRegions.map((r) => ({
            page: r.page,
            x: r.x,
            y: r.y,
            width: r.width,
            height: r.height,
            verifyZeroResidual: r.verifyZeroResidual,
          })),
        });
        sentRedactions = redactionRegions.length > 0;
      }
      if (Number.isSafeInteger(last?.pages) && last.pages > 0) {
        lastPageCount = last.pages;
      }
      return last;
    }

    // Status text for the apply button; empty when the edit is not on the file.
    function noteApplied() {
      return active ? "스탬프·워터마크는 저장할 때 원본 PDF 위에 겹쳐 씁니다" : "";
    }

    // What the written file does not keep of the original, as the status line ends: the shell lists
    // each loss (annotations, structure it cannot write) and the page says so instead of staying silent.
    function warningNotes(warnings) {
      const list = Array.isArray(warnings) ? warnings.map(String).filter(Boolean) : [];
      return list.length > 0 ? " · 참고: " + list.join(" ") : "";
    }

    // Saves the edited PDF (the shell asks where). Resolves { cancelled } or { name, bytes, pages, notes }.
    async function save(fileName) {
      await syncFromUi();
      const openPassword = host.__CONSORSOFFICE_OFFICE_PASSWORD__?.getForModule?.("PDF") || "";
      const saveOpts = inkStrokes.length > 0 ? { inkStrokes: getInkStrokes() } : undefined;
      const res = await shell().save(fileName, openPassword, saveOpts);
      return res.status === "cancelled" ? { cancelled: true } : { cancelled: false, name: String(res.name || ""), bytes: res.bytes, pages: res.pages, notes: warningNotes(res.warnings) };
    }

    // ---- 페이지 분할·병합 dialog ---------------------------------------------------------------

    const RANGE_MISSING = "페이지 범위를 입력해 주세요";
    let pendingChoice = null;
    let dialogBound = false;

    const field = (id) => document.getElementById(id);

    function finishChoice(choice) {
      const resolve = pendingChoice;
      pendingChoice = null;
      if (resolve) resolve(choice);
    }

    function showError(text) {
      const error = field("pdf-splitmerge-error");
      error.textContent = text;
      error.hidden = !text;
    }

    function currentFileName() {
      const status = (document.getElementById("status-doc-filename")?.textContent || "").split(" —")[0].trim();
      if (status) return status;
      const title = (document.getElementById("eo-titlebar-filename")?.textContent || "").trim();
      return title && title !== "제목 없음" ? title : "문서.pdf";
    }

    function defaultMergeName(fileName) {
      const stem = fileName.replace(/\.[^.]+$/, "");
      return stem + "_병합.pdf";
    }

    function showMode(mode) {
      const isMerge = mode === "merge";
      const title = field("pdf-splitmerge-title");
      if (title) title.textContent = isMerge ? "PDF 병합" : "PDF 나누기";
      for (const tab of document.querySelectorAll("#pdf-splitmerge-dialog [data-pdf-sm-tab]")) {
        const active = (tab.dataset.pdfSmTab === "merge") === isMerge;
        tab.classList.toggle("active", active);
        tab.setAttribute("aria-selected", active ? "true" : "false");
        tab.tabIndex = active ? 0 : -1;
      }
      for (const pane of document.querySelectorAll("#pdf-splitmerge-dialog [data-pdf-sm-pane]")) {
        pane.hidden = (pane.dataset.pdfSmPane === "merge") !== isMerge;
      }
      if (!isMerge) {
        const individual = field("pdf-split-individual");
        const pageRadio = field("pdf-split-page-radio");
        const deleteRadio = field("pdf-split-delete-radio");
        if (individual) individual.checked = mode === "each";
        if (pageRadio) pageRadio.checked = mode !== "each";
        if (deleteRadio) deleteRadio.checked = false;
      }
    }

    function syncMode() {
      const mode = field("pdf-splitmerge-mode").value;
      showMode(mode);
      const range = field("pdf-splitmerge-range");
      if (range) range.disabled = mode !== "range";
      const deleteRange = field("pdf-split-delete-range");
      if (deleteRange) deleteRange.disabled = true;
      showError("");
    }

    function setMode(mode) {
      const select = field("pdf-splitmerge-mode");
      if (select && select.value !== mode) select.value = mode;
      syncMode();
    }

    function confirmChoice() {
      const mode = field("pdf-splitmerge-mode").value;
      const ranges = field("pdf-splitmerge-range").value.trim();
      if (mode === "range" && !ranges) {
        showError(RANGE_MISSING);
        return;
      }
      finishChoice({ mode, ranges: mode === "range" ? ranges : "" });
      field("pdf-splitmerge-dialog").close?.();
    }

    function bindDialog() {
      if (dialogBound) return;
      dialogBound = true;
      const dialog = field("pdf-splitmerge-dialog");
      field("pdf-splitmerge-mode").addEventListener("change", syncMode);
      field("btn-pdf-splitmerge-run").addEventListener("click", confirmChoice);
      for (const tab of dialog.querySelectorAll("[data-pdf-sm-tab]")) {
        tab.addEventListener("click", () => {
          if (tab.dataset.pdfSmTab === "merge") setMode("merge");
          else setMode(field("pdf-split-individual")?.checked ? "each" : "range");
        });
      }
      field("pdf-split-page-radio")?.addEventListener("change", () => { if (!field("pdf-split-individual")?.checked) setMode("range"); });
      field("pdf-split-individual")?.addEventListener("change", () => setMode(field("pdf-split-individual").checked ? "each" : "range"));
      // 찾아보기: the shell opens its native picker when the choice is executed, so browse starts the same flow.
      field("btn-pdf-merge-browse")?.addEventListener("click", confirmChoice);
      field("btn-pdf-split-browse")?.addEventListener("click", confirmChoice);
      // Close button, 취소 and Esc end the dialog without a choice.
      dialog.addEventListener("close", () => finishChoice(null));
      for (const closer of dialog.querySelectorAll("[data-dialog-close]")) closer.addEventListener("click", () => finishChoice(null));
    }

    // Shows the dialog and resolves what was chosen ({ mode, ranges }) or null.
    function chooseSplitMerge() {
      const dialog = field("pdf-splitmerge-dialog");
      if (!dialog || typeof dialog.showModal !== "function") return Promise.resolve(null);
      bindDialog();
      finishChoice(null);
      const mode = field("pdf-splitmerge-mode");
      mode.value = "merge";
      host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(mode);
      const name = currentFileName();
      if (field("pdf-merge-files")) field("pdf-merge-files").value = name;
      if (field("pdf-merge-savename")) field("pdf-merge-savename").value = defaultMergeName(name);
      if (field("pdf-split-filename")) field("pdf-split-filename").value = name;
      if (field("pdf-split-individual")) field("pdf-split-individual").checked = false;
      field("pdf-splitmerge-range").value = "";
      syncMode();
      return new Promise((resolve) => {
        pendingChoice = resolve;
        dialog.showModal();
      });
    }

    // 페이지 분할·병합: the dialog asks what to do, the shell asks which files or which folder and does
    // it. Resolves the sentence for the status line and the badge.
    async function splitMerge() {
      const choice = await chooseSplitMerge();
      if (!choice) return "페이지 분할·병합을 취소했습니다";
      try {
        if (choice.mode !== "merge") await syncFromUi();
        const res = await shell().splitMerge(choice);
        if (Number.isSafeInteger(res?.pages) && res.pages > 0) lastPageCount = res.pages;
        if (res.action === "merged") return "PDF " + res.count + "개를 이어 붙였습니다 (총 " + res.pages + "페이지 · 실행 취소로 되돌릴 수 없습니다)";
        if (res.action === "split") {
          return (choice.mode === "range" ? "페이지 범위 " + res.count + "개를 파일로 나누어 저장했습니다" : "페이지마다 " + res.count + "개 파일로 나누어 저장했습니다") + warningNotes(res.warnings);
        }
        return "페이지 분할·병합을 취소했습니다";
      } catch (err) {
        return "페이지 분할·병합 실패: " + reason(err);
      }
    }

    // Attaches to a cloned Rust `PdfEdits` session when this window was spawned via shared 새 창 (`PD-1140`).
    async function attachClonedSession() {
      const bridge = shell();
      if (!bridge) return false;
      const token = ++openToken;
      dropSessionState();
      formBaselines = new Map(
        Array.from(document.querySelectorAll("#pdf-form-extracted input[data-pdf-form-field]")).map((input) => [
          input.dataset.pdfFormField,
          input.value,
        ]),
      );
      try {
        const turn = ((Math.round(Number(getPdfRotationDeg()) || 0) % 360) + 360) % 360;
        const run = openChain.then(() => bridge.apply({ kind: "turn", degrees: turn }));
        openChain = run.then(() => {}, () => {});
        const state = await run;
        if (token !== openToken) return false;
        active = true;
        lastPageCount = Number.isSafeInteger(state?.pages) && state.pages > 0 ? state.pages : 0;
        return true;
      } catch {
        return false;
      }
    }

    return Object.freeze({
      isActive,
      pageCount,
      open,
      attachClonedSession,
      reset,
      syncFromUi,
      noteApplied,
      save,
      splitMerge,
      addRedactionRegion,
      getRedactionRegions,
      replaceRedactionRegions,
      setInkStrokes,
      getInkStrokes,
      setFormFieldValue,
    });
  }

  host.__CONSORSOFFICE_CREATE_PDF_EDIT__ = createPdfEdit;
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
