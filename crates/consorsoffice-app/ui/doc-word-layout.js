(function (host) {
  "use strict";

  // 문서 속성, 줄 번호, 워터마크, 구역 나누기, 머리글 행 반복 and the conversion between text and a table of the word processor
  // window (PD-395). The settings of the document (properties, line numbers, watermark) are the editor root's `eoWordMeta`
  // (`save-payload-doc-meta.js`), so one undo step takes one dialog back and the workspace snapshots carry them. The text and
  // table conversion follows the Word program's 텍스트를 표로 변환 and 표를 텍스트로 변환 (separator: paragraph, comma, tab or one
  // character of the user's). Reuse (구현 원칙 3단계): (1) no library does this on the editor's DOM; (2) the table builder
  // of `doc-table.js`, the dialog kit and the undo wrapper are used; (3) the rest is plain DOM work.

  const TWIPS_PER_MM = 1440 / 25.4;
  const MAX_CONVERT_BLOCKS = 20000;
  const MAX_TABLE_COLUMNS = 63;
  const meta = () => host.__CONSORSOFFICE_SAVE_DOC_META__;
  const feedback = (env, text) => {
    const el = env.document.getElementById("status-command-feedback");
    if (el) el.textContent = text;
  };

  // The settings the editor holds now; `change(settings)` edits a copy and the editor keeps what comes back.
  function updateMeta(env, change) {
    const root = env.editor;
    const before = root.dataset.eoWordMeta || "";
    const settings = meta().readWordMeta(before);
    change(settings);
    const after = meta().packWordMeta(settings);
    if (after === before) return false;
    env.runs.withUndo(() => {
      if (after) root.dataset.eoWordMeta = after;
      else delete root.dataset.eoWordMeta;
      showWatermark(root, settings);
      syncLineNumbersView(env.document, root, settings.lineNumbers);
      syncPageExtras(root, settings);
      host.__CONSORSOFFICE_DOC_PAGE_LOOK__?.syncColor(root);
      return { changed: true };
    });
    host.__CONSORSOFFICE_DOC_PAGES__?.schedule?.();
    return true;
  }

  // The section direction and text direction of each top-level block (PD-1045): sections are runs of blocks split
  // by `data-eo-section-break`, so the RTL and vertical flow attributes are put on the blocks themselves (the print
  // pages clone them with the units). Header/footer and page-layer sections inherit the document flow.
  function syncSectionFlow(root, source) {
    if (!root) return;
    const setups = Array.isArray(source?.sectionSetups) ? source.sectionSetups : [];
    const defaultDir = source?.direction === "rtl" ? "rtl" : "ltr";
    const defaultText = source?.textDirection === "vertical" ? "vertical" : "horizontal";
    const rootVertical = (setups[0]?.textDirection || defaultText) === "vertical";
    const hasMixedText = rootVertical && setups.some((entry) => entry?.textDirection === "horizontal");
    if (hasMixedText) root.dataset.eoMixedTextDirection = "true";
    else delete root.dataset.eoMixedTextDirection;
    let sec = 0;
    for (const child of Array.from(root.children || [])) {
      const tag = String(child.tagName || "").toUpperCase();
      if (tag === "FOOTER" || child.dataset?.eoHf !== undefined) continue;
      const entry = setups[sec];
      const dir = entry?.direction || defaultDir;
      const text = entry?.textDirection || defaultText;
      if (dir === "rtl") child.setAttribute("dir", "rtl");
      else child.removeAttribute("dir");
      if (text === "vertical") child.dataset.eoTextDirection = "vertical";
      else delete child.dataset.eoTextDirection;
      if (child.dataset?.eoSectionBreak) sec += 1;
    }
  }

  // The section direction, character grid, text direction and drawing grid the editor shows from `eoWordMeta` (PD-1041 · PD-1045 · PD-1091).
  function syncPageExtras(root, settings) {
    if (!root) return;
    const source = typeof settings === "string" ? meta().readWordMeta(settings) : (settings || {});
    const sec0 = Array.isArray(source.sectionSetups) ? source.sectionSetups[0] : null;
    const direction = sec0?.direction || source.direction;
    const textDirection = sec0?.textDirection || source.textDirection;
    const grid = sec0?.docGrid || source.docGrid;
    const dg = source.drawingGrid;
    const set = (key, value) => {
      if (value !== "" && value !== undefined && value !== null) root.dataset[key] = String(value);
      else delete root.dataset[key];
    };
    set("eoSectionDirection", direction === "rtl" ? "rtl" : "");
    set("eoTextDirection", textDirection === "vertical" ? "vertical" : "");
    const activeGrid = grid && grid.type && grid.type !== "default";
    set("eoDocGridKind", activeGrid ? grid.type : "");
    set("eoDocGridChars", activeGrid ? grid.charsPerLine : "");
    set("eoDocGridLinesPerPage", activeGrid ? grid.linesPerPage : "");
    set("eoDocGridLinePitch", activeGrid && Number(grid.linePitch) > 0 ? grid.linePitch : "");
    set("eoDocGridCharSpace", activeGrid && Number(grid.charSpace) > 0 ? grid.charSpace : "");
    if (dg && typeof dg === "object") {
      set("eoDrawingGridDisplay", dg.display ? "true" : "");
      set("eoDrawingGridUseMargins", dg.useMargins === false ? "false" : "");
      set("eoDrawingGridH", Number(dg.horizontalSpacing) > 0 ? dg.horizontalSpacing : "");
      set("eoDrawingGridV", Number(dg.verticalSpacing) > 0 ? dg.verticalSpacing : "");
      set("eoDrawingGridOriginX", Number(dg.horizontalOrigin) > 0 ? dg.horizontalOrigin : "");
      set("eoDrawingGridOriginY", Number(dg.verticalOrigin) > 0 ? dg.verticalOrigin : "");
      set("eoDrawingGridEveryH", Number.isInteger(dg.horizontalEvery) ? dg.horizontalEvery : "");
      set("eoDrawingGridEveryV", Number.isInteger(dg.verticalEvery) ? dg.verticalEvery : "");
      if (dg.display) set("eoDocGridLines", "true");
    } else {
      for (const k of ["eoDrawingGridDisplay", "eoDrawingGridUseMargins", "eoDrawingGridH", "eoDrawingGridV", "eoDrawingGridOriginX", "eoDrawingGridOriginY", "eoDrawingGridEveryH", "eoDrawingGridEveryV"]) {
        delete root.dataset[k];
      }
    }
    syncSectionFlow(root, source);
  }

  function showWatermark(root, settings) {
    const source = typeof settings === "string" ? { watermark: settings } : (settings || {});
    const text = String(source.watermark ?? "").trim();
    const style = source.watermarkStyle && typeof source.watermarkStyle === "object" ? source.watermarkStyle : {};
    const picture = source.watermarkPicture && typeof source.watermarkPicture === "object" ? source.watermarkPicture : null;
    const kind = style.kind === "picture" && picture?.id ? "picture" : text ? "text" : "none";
    const set = (key, value) => {
      if (value) root.dataset[key] = String(value);
      else delete root.dataset[key];
    };
    set("eoWatermarkText", kind === "text" ? text : "");
    set("eoWatermarkKind", kind !== "none" ? kind : "");
    set("eoWatermarkLayout", kind === "text" ? (style.layout === "diagonal" ? "diagonal" : "horizontal") : "");
    set("eoWatermarkFont", kind === "text" ? (style.font || "맑은 고딕") : "");
    set("eoWatermarkSize", kind === "text" ? (style.size || "60") : "");
    set("eoWatermarkColor", kind === "text" ? (style.color || "#808080") : "");
    set("eoWatermarkTranslucent", kind === "text" && style.translucent === true ? "1" : "");
    set("eoWatermarkPicture", kind === "picture" ? picture.id : "");
    set("eoWatermarkScale", kind === "picture" ? (style.scale || "100") : "");
    set("eoWatermarkWashout", kind === "picture" ? (style.washout === false ? "0" : "1") : "");
  }

  function syncLineNumbersView(document, root, lineNumbers) {
    if (root) {
      if (lineNumbers?.restart) root.dataset.eoLineNumbers = lineNumbers.restart;
      else delete root.dataset.eoLineNumbers;
    }
    const active = lineNumbers?.restart || "none";
    const map = {
      none: "layout-linenumbers-none",
      continuous: "layout-linenumbers-continuous",
      newPage: "layout-linenumbers-page",
      newSection: "layout-linenumbers-section",
    };
    for (const [mode, cmd] of Object.entries(map)) {
      for (const el of document?.querySelectorAll?.(`.md-item[data-studio-menu-cmd="${cmd}"]`) || []) {
        el.setAttribute("aria-checked", active === mode ? "true" : "false");
      }
    }
  }

  function setLineNumbersQuick(env, restart, label) {
    updateMeta(env, (settings) => {
      if (!restart) {
        delete settings.lineNumbers;
      } else {
        const cur = settings.lineNumbers || { start: 1, countBy: 1, distance: 0 };
        settings.lineNumbers = {
          start: cur.start ?? 1,
          countBy: cur.countBy ?? 1,
          distance: cur.distance ?? 0,
          restart,
        };
      }
    });
    feedback(env, label);
  }

  const fileTitle = (document) => String(document.getElementById("status-doc-filename")?.textContent ?? "").split(" — ")[0].replace(/\.[^.]+$/, "").trim();

  // ---- 문서 속성

  function openProperties(env, kit) {
    const props = meta().readWordMeta(env.editor.dataset.eoWordMeta).props ?? {};
    const initial = props.title ?? fileTitle(env.document);
    for (const key of ["title", "subject", "author", "keywords", "comments"]) {
      kit.setVal("doc-prop-" + key, key === "title" ? initial : props[key] ?? "");
    }
    env.propertiesDefaultTitle = initial;
    const dlg = env.document.getElementById("doc-properties-dialog");
    if (dlg) dlg.dataset.eoOwner = "doc";
    kit.openDialog("doc-properties-dialog");
  }

  function applyProperties(env, kit) {
    const dlg = env.document.getElementById("doc-properties-dialog");
    if (dlg?.dataset?.eoOwner && dlg.dataset.eoOwner !== "doc") return;
    const changed = updateMeta(env, (settings) => {
      const next = {};
      for (const key of ["title", "subject", "author", "keywords", "comments"]) next[key] = kit.val("doc-prop-" + key).trim();
      // The title the user did not change stays the file's name.
      if (next.title === fileTitle(env.document) && !settings.props?.title) next.title = "";
      settings.props = next;
    });
    kit.closeDialog("doc-properties-dialog");
    feedback(env, changed ? "문서 속성 적용 완료" : "문서 속성이 그대로입니다");
  }

  // ---- 줄 번호

  const lineNumberRestart = (document, value = null) => {
    const inputs = Array.from(document.querySelectorAll('input[name="doc-ln-restart"]'));
    if (value !== null) for (const input of inputs) input.checked = input.value === value;
    return inputs.find((input) => input.checked)?.value ?? "newPage";
  };

  const syncLineNumberControls = (document, on) => {
    for (const id of ["doc-ln-start", "doc-ln-distance", "doc-ln-by"]) {
      const input = document.getElementById(id);
      if (input) input.disabled = !on;
    }
    for (const input of document.querySelectorAll('input[name="doc-ln-restart"]')) input.disabled = !on;
  };

  function openLineNumbers(env, kit) {
    const numbers = meta().readWordMeta(env.editor.dataset.eoWordMeta).lineNumbers;
    kit.setChecked("doc-ln-on", Boolean(numbers));
    kit.setVal("doc-ln-start", String(numbers?.start ?? 1));
    kit.setVal("doc-ln-by", String(numbers?.countBy ?? 1));
    kit.setVal("doc-ln-distance", ((numbers?.distance ?? 0) / TWIPS_PER_MM).toFixed(1));
    lineNumberRestart(env.document, numbers?.restart ?? "newPage");
    syncLineNumberControls(env.document, Boolean(numbers));
    kit.openDialog("doc-linenumbers-dialog");
  }

  function applyLineNumbers(env, kit) {
    const on = kit.checked("doc-ln-on");
    const lineNumbers = {
      start: Math.round(Number(kit.val("doc-ln-start"))),
      countBy: Math.round(Number(kit.val("doc-ln-by"))),
      distance: Math.round(Number(kit.val("doc-ln-distance") || 0) * TWIPS_PER_MM),
      restart: lineNumberRestart(env.document),
    };
    const settingsOk = !on || Boolean(meta().readWordMeta(JSON.stringify({ lineNumbers })).lineNumbers);
    if (!settingsOk) return feedback(env, "줄 번호 값이 범위를 벗어났습니다");
    updateMeta(env, (settings) => {
      if (on) settings.lineNumbers = lineNumbers;
      else delete settings.lineNumbers;
    });
    kit.closeDialog("doc-linenumbers-dialog");
    feedback(env, on ? "줄 번호 적용 완료" : "줄 번호를 껐습니다");
  }

  // 현재 단락에서 사용 안 함 (`w:suppressLineNumbers`): the paragraphs of the selection get no line number; a second use gives it back.
  function suppressLineNumbers(env) {
    const range = env.runs.currentRange();
    const blocks = range ? topBlocks(env, range) : [];
    if (blocks.length === 0) return feedback(env, "줄 번호를 끌 문단 안에 커서를 놓으세요");
    const off = blocks.some((b) => b.dataset.eoSuppressLn !== "1");
    env.runs.withUndo(() => {
      for (const block of blocks) {
        if (off) block.dataset.eoSuppressLn = "1";
        else delete block.dataset.eoSuppressLn;
      }
      return { changed: true };
    });
    feedback(env, off ? "현재 단락의 줄 번호를 껐습니다" : "현재 단락의 줄 번호를 다시 켰습니다");
  }

  // 텍스트 줄 바꿈 (`w:br w:type="textWrapping" w:clear="all"`): inserts a line break that clears floated objects and roundtrips via DOCX `w:clear="all"`.
  function textWrappingBreak(env) {
    const fields = host.__CONSORSOFFICE_DOC_WORD_FIELDS__;
    const point = fields.caretPoint(env);
    if (!point) return;
    const br = env.document.createElement("br");
    br.dataset.eoClear = "all";
    env.runs.withUndo(() => {
      fields.insertAt(env.document, point.container, point.offset, br);
      // A break at the end of a paragraph needs the placeholder line after it, as the browser's own Shift+Enter makes.
      if (!br.nextSibling) br.parentNode.appendChild(env.document.createElement("br"));
      return { changed: true };
    });
    fields.placeCaretAfter(env.document, br);
    feedback(env, "텍스트 줄 바꿈 삽입 완료");
  }

  // ---- 워터마크

  let wmPicked = null;
  let wmModeTouched = false;
  let wmOpenedMode = "none";
  let wmOpenedText = "";
  let wmEnv = null;
  let wmKit = null;

  function wmModeOf(document) {
    for (const input of document.querySelectorAll('input[name="doc-wm-mode"]')) {
      if (input.checked) return input.value;
    }
    return "none";
  }

  function syncWatermarkControls(document) {
    const mode = wmModeOf(document);
    for (const [id, enabled] of [["doc-wm-picture-box", mode === "picture"], ["doc-wm-text-box", mode === "text"]]) {
      const box = document.getElementById(id);
      if (!box) continue;
      box.dataset.disabled = enabled ? "false" : "true";
      for (const el of box.querySelectorAll("button, input, select")) el.disabled = !enabled;
    }
  }

  function wmLayoutOf(document) {
    const diagonal = document.getElementById("doc-wm-layout-diagonal");
    const horizontal = document.getElementById("doc-wm-layout-horizontal");
    return diagonal?.checked && !horizontal?.checked ? "diagonal" : "horizontal";
  }

  function syncWatermarkLayout(document) {
    const translucent = document.getElementById("doc-wm-translucent");
    const box = document.getElementById("doc-wm-text-box");
    if (!box) return;
    const layout = wmLayoutOf(document);
    box.dataset.layout = layout;
    if (translucent) translucent.disabled = wmModeOf(document) !== "text" || layout === "diagonal";
  }

  function setWatermarkMode(document, value) {
    for (const other of document.querySelectorAll('input[name="doc-wm-mode"]')) other.checked = other.value === value;
    syncWatermarkControls(document);
    syncWatermarkLayout(document);
  }

  function openWatermark(env, kit) {
    const settings = meta().readWordMeta(env.editor.dataset.eoWordMeta);
    const style = settings.watermarkStyle || {};
    const picture = settings.watermarkPicture || null;
    const mode = style.kind === "picture" && picture?.id ? "picture" : settings.watermark ? "text" : "none";
    wmPicked = picture?.id ? { id: picture.id } : null;
    wmModeTouched = false;
    wmOpenedMode = mode;
    wmOpenedText = settings.watermark ?? "";
    wmEnv = env;
    wmKit = kit;
    const document = env.document;
    setWatermarkMode(document, mode);
    kit.setVal("doc-wm-text", settings.watermark ?? "");
    kit.setSelect("doc-wm-language", style.language === "en" ? "en" : "ko");
    kit.setSelect("doc-wm-font", ["맑은 고딕", "바탕", "돋움", "Arial"].includes(style.font) ? style.font : "맑은 고딕");
    kit.setSelect("doc-wm-size", ["auto", "36", "48", "60", "72", "96"].includes(String(style.size ?? "")) ? String(style.size) : "60");
    kit.setSelect("doc-wm-scale", ["auto", "50", "100", "150", "200"].includes(String(style.scale ?? "")) ? String(style.scale) : "100");
    kit.setVal("doc-wm-color", /^#[0-9a-f]{6}$/i.test(String(style.color || "")) ? String(style.color) : "#808080");
    const layout = style.layout === "diagonal" ? "diagonal" : "horizontal";
    for (const input of document.querySelectorAll('input[name="doc-wm-layout"]')) input.checked = input.value === layout;
    const translucent = document.getElementById("doc-wm-translucent");
    if (translucent) translucent.checked = style.translucent === true;
    const washout = document.getElementById("doc-wm-washout");
    if (washout) washout.checked = style.washout !== false;
    syncWatermarkLayout(document);
    kit.openDialog("doc-watermark-dialog");
  }

  function pickWatermarkPicture(env, input) {
    const file = input?.files?.[0];
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      feedback(env, "워터마크 그림은 2MB 이하여야 합니다");
      return;
    }
    const Reader = host.FileReader || globalThis.FileReader;
    if (typeof Reader !== "function") return;
    const reader = new Reader();
    reader.onload = () => {
      const match = /^data:image\/(png|jpeg|jpg);base64,(.+)$/.exec(String(reader.result || ""));
      const utils = host.__CONSORSOFFICE_SHEET_UTILS__;
      if (!match || !utils?.registerDocImage) {
        feedback(env, "워터마크 그림을 읽지 못했습니다");
        return;
      }
      wmPicked = { id: utils.registerDocImage(match[2], match[1] === "png" ? "png" : "jpg") };
      wmModeTouched = true;
      setWatermarkMode(env.document, "picture");
    };
    reader.readAsDataURL(file);
  }

  function applyWatermark(env, kit, remove, options = {}) {
    const document = env.document;
    let mode = remove ? "none" : wmModeOf(document);
    const text = kit.val("doc-wm-text").trim();
    if (!remove && mode === "none" && !wmModeTouched && wmOpenedMode === "none" && text && text !== wmOpenedText) mode = "text";
    if (mode === "picture" && !wmPicked?.id) {
      feedback(env, "워터마크로 사용할 그림을 선택하세요");
      return false;
    }
    const layout = wmLayoutOf(document);
    const baseStyle = {
      language: kit.val("doc-wm-language") === "en" ? "en" : "ko",
      font: kit.val("doc-wm-font") || "맑은 고딕",
      size: kit.val("doc-wm-size") || "60",
      color: /^#[0-9a-f]{6}$/i.test(kit.val("doc-wm-color")) ? kit.val("doc-wm-color") : "#808080",
      layout,
      translucent: kit.checked("doc-wm-translucent") && layout === "horizontal",
      scale: kit.val("doc-wm-scale") || "100",
      washout: kit.checked("doc-wm-washout"),
    };
    const changed = updateMeta(env, (settings) => {
      if (mode === "none") {
        delete settings.watermark;
        delete settings.watermarkStyle;
        delete settings.watermarkPicture;
        return;
      }
      if (mode === "picture") {
        delete settings.watermark;
        settings.watermarkStyle = { ...baseStyle, kind: "picture" };
        settings.watermarkPicture = { id: wmPicked.id };
        return;
      }
      delete settings.watermarkPicture;
      settings.watermark = text;
      settings.watermarkStyle = { ...baseStyle, kind: "text" };
    });
    if (options.close !== false) kit.closeDialog("doc-watermark-dialog");
    if (mode === "none") feedback(env, "워터마크를 지웠습니다");
    else if (options.close !== false || changed) feedback(env, "워터마크 적용 완료");
    return true;
  }

  function bindWatermarkDialog(document, kit) {
    kit.bindColors?.(["doc-wm-color"]);
    for (const input of document.querySelectorAll('input[name="doc-wm-mode"]')) {
      input.addEventListener("change", () => {
        wmModeTouched = true;
        if (input.checked) for (const other of document.querySelectorAll('input[name="doc-wm-mode"]')) other.checked = other === input;
        syncWatermarkControls(document);
        syncWatermarkLayout(document);
      });
    }
    for (const id of ["doc-wm-layout-diagonal", "doc-wm-layout-horizontal"]) {
      const input = document.getElementById(id);
      input?.addEventListener("change", () => {
        if (input.checked) for (const other of document.querySelectorAll('input[name="doc-wm-layout"]')) other.checked = other === input;
        syncWatermarkLayout(document);
      });
    }
    document.getElementById("btn-doc-wm-pick")?.addEventListener("click", () => document.getElementById("doc-wm-file")?.click());
    document.getElementById("doc-wm-file")?.addEventListener("change", (ev) => {
      const input = ev.target || document.getElementById("doc-wm-file");
      pickWatermarkPicture(wmEnv, input);
      if (input) input.value = "";
    });
    document.getElementById("doc-wm-text")?.addEventListener("input", () => {
      if (!wmModeTouched) setWatermarkMode(document, "text");
    });
    document.getElementById("btn-doc-wm-apply")?.addEventListener("click", () => {
      if (wmEnv) applyWatermark(wmEnv, wmKit || kit, false, { close: false });
    });
  }

  // ---- 표: 머리글 행 반복, 텍스트와 표의 변환

  const tableAtCaret = (env) => {
    const node = env.runs.currentRange()?.startContainer;
    const element = node?.nodeType === 1 ? node : node?.parentNode;
    const table = element?.closest?.("table");
    return table && env.editor.contains(table) ? { table, element } : null;
  };

  // 머리글 행 반복: the rows from the top through the caret's row repeat on every page; a second use turns it off.
  function toggleHeaderRows(env) {
    const hit = tableAtCaret(env);
    if (!hit) return feedback(env, "머리글 행으로 반복할 표 안에 커서를 놓으세요");
    const row = hit.element.closest("tr");
    const rows = Array.from(hit.table.querySelectorAll("tr")).filter((tr) => tr.closest("table") === hit.table && tr.dataset?.eoPgArtifact === undefined);
    const count = rows.indexOf(row) + 1;
    if (count < 1) return feedback(env, "머리글 행으로 반복할 표 안에 커서를 놓으세요");
    const on = !hit.table.dataset.eoHeaderRows;
    env.runs.withUndo(() => {
      if (on) hit.table.dataset.eoHeaderRows = String(count);
      else delete hit.table.dataset.eoHeaderRows;
      return { changed: true };
    });
    feedback(env, on ? "머리글 행 반복 적용 완료" : "머리글 행 반복을 껐습니다");
  }

  const SEPARATORS = { comma: ",", tab: "\t" };

  const topBlocks = (env, range) =>
    host.__CONSORSOFFICE_DOC_RUNS__.blocksInRange(env.editor, range).filter((b) => /^(P|H[1-6])$/.test(b.tagName) && b.parentNode === env.editor).slice(0, MAX_CONVERT_BLOCKS);

  // The cells of the paragraphs `blocks` for a separator: a paragraph per cell, or a row per paragraph split at the separator.
  function gridOf(texts, sep, columns, other) {
    if (sep === "paragraph") {
      const cols = Math.max(1, Math.min(MAX_TABLE_COLUMNS, columns));
      const rows = [];
      for (let i = 0; i < texts.length; i += cols) rows.push(texts.slice(i, i + cols));
      return rows;
    }
    const char = sep === "other" ? other : SEPARATORS[sep];
    const rows = texts.map((text) => text.split(char).slice(0, MAX_TABLE_COLUMNS));
    return rows;
  }

  function textToTable(env, kit) {
    const range = env.runs.currentRange();
    const blocks = range ? topBlocks(env, range) : [];
    if (blocks.length === 0) return "표로 변환할 문단을 먼저 선택하세요";
    const sep = kit.val("doc-tc-sep");
    const other = kit.val("doc-tc-other");
    if (sep === "other" && !other) return "기타 구분 기호를 입력하세요";
    const grid = gridOf(blocks.map((b) => String(b.textContent ?? "").replace(/\n/g, " ")), sep, Math.round(Number(kit.val("doc-tc-cols"))) || 1, other);
    const columns = Math.max(...grid.map((r) => r.length));
    const table = host.__CONSORSOFFICE_DOC_TABLE__.buildTable(env.document, grid.length, columns);
    Array.from(table.querySelectorAll("tr")).forEach((tr, r) => {
      Array.from(tr.querySelectorAll("td")).forEach((td, c) => {
        if (grid[r][c]) td.replaceChildren(env.document.createTextNode(grid[r][c]));
      });
    });
    env.runs.withUndo(() => {
      env.editor.insertBefore(table, blocks[0]);
      for (const block of blocks) block.remove();
      return { changed: true };
    });
    return "";
  }

  function tableToText(env, kit) {
    const hit = tableAtCaret(env);
    if (!hit) return "텍스트로 변환할 표 안에 커서를 놓으세요";
    const sep = kit.val("doc-tc-sep");
    const char = sep === "other" ? kit.val("doc-tc-other") : SEPARATORS[sep];
    if (sep === "other" && !char) return "기타 구분 기호를 입력하세요";
    const paragraphs = [];
    for (const tr of Array.from(hit.table.querySelectorAll("tr")).filter((tr) => tr.closest("table") === hit.table && tr.dataset?.eoPgArtifact === undefined)) {
      const cells = Array.from(tr.children).filter((c) => /^(TD|TH)$/.test(String(c.tagName || "").toUpperCase())).map((c) => String(c.textContent ?? "").trim());
      if (sep === "paragraph") paragraphs.push(...cells);
      else paragraphs.push(cells.join(char));
    }
    env.runs.withUndo(() => {
      const parent = hit.table.parentNode;
      for (const text of paragraphs) {
        const p = env.document.createElement("p");
        if (text) p.appendChild(env.document.createTextNode(text));
        else p.appendChild(env.document.createElement("br"));
        parent.insertBefore(p, hit.table);
      }
      hit.table.remove();
      return { changed: true };
    });
    return "";
  }

  // ---- the commands

  function install(env0) {
    const document = env0.document;
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(document);
    const byId = (id) => document.getElementById(id);
    let env = env0;
    let convert = "text-to-table";
    const syncSeparator = () => {
      const sep = kit.val("doc-tc-sep");
      byId("doc-tc-other-row").hidden = sep !== "other";
      byId("doc-tc-cols-row").hidden = convert !== "text-to-table" || sep !== "paragraph";
    };
    byId("btn-doc-prop-ok")?.addEventListener("click", () => applyProperties(env, kit));
    byId("btn-doc-ln-ok")?.addEventListener("click", () => applyLineNumbers(env, kit));
    byId("doc-ln-on")?.addEventListener("change", () => syncLineNumberControls(env.document, kit.checked("doc-ln-on")));
    byId("btn-doc-wm-ok")?.addEventListener("click", () => applyWatermark(env, kit, false));
    byId("btn-doc-wm-remove")?.addEventListener("click", () => applyWatermark(env, kit, true));
    bindWatermarkDialog(document, kit);
    byId("doc-tc-sep")?.addEventListener("change", syncSeparator);
    byId("btn-doc-tc-ok")?.addEventListener("click", () => {
      const problem = convert === "text-to-table" ? textToTable(env, kit) : tableToText(env, kit);
      kit.note("doc-tc-status", problem);
      if (!problem) kit.closeDialog("doc-table-convert-dialog");
    });

    const commands = host.__CONSORSOFFICE_DOC_WORD_COMMANDS__;
    const openConvert = (kind) => (e) => {
      env = e;
      convert = kind;
      byId("doc-tc-title").textContent = kind === "text-to-table" ? "텍스트를 표로 변환" : "표를 텍스트로 변환";
      kit.setVal("doc-tc-cols", "2");
      kit.setSelect("doc-tc-sep", kind === "text-to-table" ? "paragraph" : "tab");
      kit.setVal("doc-tc-other", "");
      kit.note("doc-tc-status", "");
      syncSeparator();
      kit.openDialog("doc-table-convert-dialog");
    };
    commands.register("doc-properties", (e) => ((env = e), openProperties(e, kit)));
    commands.register("layout-linenumbers", (e) => ((env = e), openLineNumbers(e, kit)));
    commands.register("layout-linenumbers-none", (e) => setLineNumbersQuick(e, "", "줄 번호 없음"));
    commands.register("layout-linenumbers-continuous", (e) => setLineNumbersQuick(e, "continuous", "줄 번호: 연속"));
    commands.register("layout-linenumbers-page", (e) => setLineNumbersQuick(e, "newPage", "줄 번호: 페이지마다 다시 시작"));
    commands.register("layout-linenumbers-section", (e) => setLineNumbersQuick(e, "newSection", "줄 번호: 구역마다 다시 시작"));
    commands.register("layout-linenumbers-suppress", suppressLineNumbers);
    commands.register("layout-text-wrap-break", textWrappingBreak);
    commands.register("layout-watermark", (e) => ((env = e), openWatermark(e, kit)));
    commands.register("table-header-repeat", toggleHeaderRows);
    commands.register("table-from-text", openConvert("text-to-table"));
    commands.register("table-to-text", openConvert("table-to-text"));
  }

  const installed = { done: false };
  const lazy = [
    "doc-properties", "layout-linenumbers", "layout-linenumbers-none", "layout-linenumbers-continuous",
    "layout-linenumbers-page", "layout-linenumbers-section", "layout-linenumbers-suppress",
    "layout-text-wrap-break", "layout-watermark", "table-header-repeat", "table-from-text", "table-to-text",
  ];
  for (const cmd of lazy) {
    host.__CONSORSOFFICE_DOC_WORD_COMMANDS__?.register(cmd, (env) => {
      if (!installed.done) {
        installed.done = true;
        install(env);
      }
      host.__CONSORSOFFICE_DOC_WORD_COMMANDS__.run(cmd, env);
    });
  }

  // 구역 나누기: split the paragraph at the caret and end the section there.
  // Register both camelCase and kebab-case names (native menu actions are lowercase kebab-case, PD-420).
  for (const [kind, slug] of [["nextPage", "next-page"], ["continuous", "continuous"], ["evenPage", "even-page"], ["oddPage", "odd-page"]]) {
    const runBreak = (env) => {
      const pages = env.getPages?.() ?? host.__CONSORSOFFICE_DOC_PAGES__;
      if (!pages?.insertSectionBreak?.(kind)) feedback(env, "구역 나누기를 넣을 문단 안에 커서를 놓으세요");
      else feedback(env, "구역 나누기 삽입 완료");
    };
    host.__CONSORSOFFICE_DOC_WORD_COMMANDS__?.register("section-break-" + kind, runBreak);
    if (slug !== kind) host.__CONSORSOFFICE_DOC_WORD_COMMANDS__?.register("section-break-" + slug, runBreak);
  }

  host.__CONSORSOFFICE_DOC_WORD_LAYOUT__ = { gridOf, showWatermark, syncPageExtras, updateMeta, SEPARATORS };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
