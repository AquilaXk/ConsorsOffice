(function (host) {
  "use strict";

  const MAX_ROWS = 1048576;
  const MAX_COLS = 16384;
  // Official ECMA-376 Korean default grid cell metrics (16.5pt = 22px row, 8.38 chars = 72px col, PD-305/PD-308/PD-528)
  // paired with C17 header chrome (HEAD_H: 19, ROW_HEAD_W: 28): the stylesheet tokens and grid/layout/default-font modules share this object.
  const GRID_METRICS = Object.freeze({ ROW_H: 22, HEAD_H: 19, ROW_HEAD_W: 28, DEFAULT_COL_W: 72 });
  // Horizontal cell inset (2px left + 2px right + 1px gridline = 5px, ECMA-376-1 §18.3.1.81 baseColWidth, PD-528).
  const CELL_INSET_PX = 5;
  const SAFE_SERIALIZED_ATTRS = ["id", "class", "contenteditable", "href", "target", "rel", "colspan", "rowspan", "title", "role", "aria-label", "aria-hidden", "tabindex"];
  const VALID_ROLES = new Set([
    "alert", "alertdialog", "application", "article", "banner", "blockquote", "button", "caption", "cell", "checkbox", "code",
    "columnheader", "combobox", "command", "comment", "complementary", "composite", "contentinfo", "definition", "deletion",
    "dialog", "directory", "document", "emphasis", "feed", "figure", "form", "generic", "grid", "gridcell", "group", "heading",
    "image", "img", "input", "insertion", "landmark", "link", "list", "listbox", "listitem", "log", "main", "mark", "marquee",
    "math", "menu", "menubar", "menuitem", "menuitemcheckbox", "menuitemradio", "meter", "navigation", "none", "note", "option",
    "paragraph", "presentation", "progressbar", "radio", "radiogroup", "range", "region", "roletype", "row", "rowgroup",
    "rowheader", "scrollbar", "search", "searchbox", "section", "sectionhead", "select", "separator", "slider", "spinbutton",
    "status", "strong", "structure", "subscript", "suggestion", "superscript", "switch", "tab", "table", "tablist", "tabpanel",
    "term", "textbox", "time", "timer", "toolbar", "tooltip", "tree", "treegrid", "treeitem", "widget", "window",
  ]);
  const ARIA_ID_LIST_ATTRS = new Set(["aria-labelledby", "aria-describedby", "aria-controls", "aria-owns", "aria-activedescendant"]);
  const ARIA_BOOLEAN_ATTRS = new Set(["aria-hidden", "aria-expanded", "aria-pressed", "aria-selected", "aria-checked", "aria-disabled", "aria-invalid", "aria-readonly", "aria-required", "aria-multiselectable", "aria-modal"]);
  const MAX_RESTORED_LABEL_CHARS = 1024;

  function cleanAccessibleText(raw, maxChars = MAX_RESTORED_LABEL_CHARS) {
    const text = String(raw ?? "").replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim();
    return text.length > maxChars ? text.slice(0, maxChars).trim() : text;
  }

  // Accessibility attributes restored from a snapshot or undo history are cleaned: malformed roles, empty labels,
  // non-boolean states and non-integer tab stops are dropped instead of copied into the live document.
  function sanitizeAccessibleAttr(name, raw) {
    const lower = String(name || "").toLowerCase();
    const value = String(raw ?? "");
    if (lower === "role") {
      const roles = value.trim().split(/\s+/).filter((token) => VALID_ROLES.has(token));
      return roles.length ? roles.join(" ") : null;
    }
    if (lower === "aria-label") {
      const text = cleanAccessibleText(value);
      return text || null;
    }
    if (ARIA_BOOLEAN_ATTRS.has(lower)) {
      const text = value.trim();
      return text === "true" || text === "false" ? text : null;
    }
    if (ARIA_ID_LIST_ATTRS.has(lower)) {
      const ids = value.trim().split(/\s+/).filter((token) => /^[A-Za-z_][\w:.-]*$/.test(token));
      return ids.length ? [...new Set(ids)].join(" ") : null;
    }
    if (lower === "tabindex") {
      const text = value.trim();
      if (!/^-?\d+$/.test(text)) return null;
      const n = Number(text);
      return Number.isSafeInteger(n) && n >= -32768 && n <= 32768 ? String(n) : null;
    }
    if (lower === "contenteditable") {
      const text = value.trim().toLowerCase();
      return text === "" || text === "true" || text === "false" || text === "plaintext-only" ? text : null;
    }
    return value;
  }

  function asciiUpperJs(str) {
    const s = String(str ?? "");
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c >= 97 && c <= 122) {
        let out = s.slice(0, i) + String.fromCharCode(c - 32);
        let start = i + 1;
        for (let j = start; j < s.length; j++) {
          const cj = s.charCodeAt(j);
          if (cj >= 97 && cj <= 122) {
            if (j > start) out += s.slice(start, j);
            out += String.fromCharCode(cj - 32);
            start = j + 1;
          }
        }
        return start < s.length ? out + s.slice(start) : out;
      }
    }
    return s;
  }

  function quoteFormulaSheetName(sheetName) {
    const raw = String(sheetName ?? "");
    if (!raw) return "''";
    const up = asciiUpperJs(raw);
    const hasEdgeSpace = raw !== raw.trim();
    const hasNonAlphaNum = !/^\w+$/.test(raw);
    const startsWithDigit = /^\d/.test(raw);
    const looksLikeCell = /^[A-Za-z]{1,3}\d+$/.test(raw) || /^(?:[Rr]\d*)?(?:[Cc]\d*)?$/.test(raw);
    const isReserved = up === "TRUE" || up === "FALSE";
    if (hasEdgeSpace || hasNonAlphaNum || startsWithDigit || looksLikeCell || isReserved) {
      return "'" + raw.replaceAll("'", "''") + "'";
    }
    return raw;
  }

  const refs = () => host.__CONSORSOFFICE_SHEET_REFS__;

  function parseStrictA1Coord(rawToken) {
    const str = String(rawToken ?? "").trim();
    const candidateMatch = /^\$?([A-Za-z]{1,3})\$?(\d+)$/.exec(str);
    if (!candidateMatch) {
      return { ok: false, errorCode: "#NAME?" };
    }
    const letters = asciiUpperJs(candidateMatch[1]);
    const digits = candidateMatch[2];
    if (digits.startsWith("0")) {
      return { ok: false, errorCode: "#REF!" };
    }
    const parsed = refs().parseRef(letters + digits);
    if (!parsed) {
      return { ok: false, errorCode: "#REF!" };
    }
    return {
      ok: true,
      col: parsed.col - 1,
      row: parsed.row,
      normRef: letters + String(parsed.row),
    };
  }

  function parseCellRefParts(ref) {
    const parsed = parseStrictA1Coord(String(ref ?? ""));
    if (!parsed.ok) return { col: 0, row: 1 };
    return { col: parsed.col, row: parsed.row };
  }

  function colIndexToLetters(colIdx) {
    return refs().colName(Math.max(0, Number(colIdx) || 0) + 1) || "A";
  }

  function colLettersToIndex(lettersRaw) {
    const letters = asciiUpperJs(String(lettersRaw ?? "").trim());
    if (!/^[A-Z]{1,3}$/.test(letters)) return 0;
    return Math.max(0, refs().colIndex(letters) - 1);
  }

  const GROUPED_NUMERIC_RE = /^[+-]?\d{1,3}(,\d{3})+(\.\d+)?$/;
  const CURRENCY_NUMERIC_RE = /^([+-]?)\s*[₩$€£¥]\s*([+-]?\d{1,3}(?:,\d{3})*(?:\.\d+)?|[+-]?\d+(?:\.\d+)?)$/;
  const PERCENT_NUMERIC_RE = /^([+-]?\d{1,3}(?:,\d{3})*(?:\.\d+)?|[+-]?\d+(?:\.\d+)?)\s*%$/;

  // Every pattern below needs a comma, a percent sign or a currency symbol; plain text and plain numbers skip them.
  const FORMAT_MARK_RE = /[,%₩$€£¥]/;

  function normalizeFormattedNumericCell(raw) {
    const trimmed = String(raw || "").trim();
    if (!FORMAT_MARK_RE.test(trimmed)) return trimmed;
    if (GROUPED_NUMERIC_RE.test(trimmed)) {
      return trimmed.replaceAll(",", "");
    }
    const curMatch = CURRENCY_NUMERIC_RE.exec(trimmed);
    if (curMatch) {
      const sign = curMatch[1] === "-" || curMatch[2].startsWith("-") ? "-" : "";
      const digits = curMatch[2].replace(/^[+-]/, "").replaceAll(",", "");
      return sign + digits;
    }
    const pctMatch = PERCENT_NUMERIC_RE.exec(trimmed);
    if (pctMatch) {
      return pctMatch[1].replaceAll(",", "");
    }
    return trimmed;
  }

  function isFormulaStringJs(rawSrc) {
    const trimmed = String(rawSrc ?? "").trim();
    const up = asciiUpperJs(trimmed.slice(0, 6));
    let body = trimmed;
    if (up.startsWith("OF:")) body = trimmed.slice(3).trimStart();
    else if (up.startsWith("OOOC:")) body = trimmed.slice(5).trimStart();
    else if (up.startsWith("MSOXL:")) body = trimmed.slice(6).trimStart();
    return body.startsWith("=");
  }

  function localScrubPii(rawInput, metadataObj) {
    if (typeof host.__CONSORSOFFICE_LOCAL_SCRUB_PII__ === "function") {
      return host.__CONSORSOFFICE_LOCAL_SCRUB_PII__(rawInput, metadataObj);
    }
    throw new Error("개인정보 마스킹은 Rust 백엔드(scrub_pii IPC)를 통해 수행해야 합니다.");
  }

  function serializeDomNode(node) {
    if (!node) return null;
    if (node.nodeType === 3) {
      return { t: "text", v: String(node.nodeValue ?? node.textContent ?? "") };
    }
    if (node.nodeType !== 1) return null;
    if (node.classList?.contains("doc-page-layer")) return null;
    // Spacer and repeated header rows the page layout inserts (`doc-pages.js`) are made again after a restore.
    if (node.dataset?.eoPgArtifact !== undefined) return null;
    const tag = String(node.tagName || "div").toLowerCase();
    const attrs = {};
    SAFE_SERIALIZED_ATTRS.forEach((name) => {
      if (typeof node.getAttribute === "function") {
        const val = node.getAttribute(name);
        if (val !== null && val !== undefined) {
          const clean = sanitizeAccessibleAttr(name, val);
          if (clean !== null) attrs[name] = clean;
        }
      } else if (name === "id" && node.id) {
        attrs.id = String(node.id);
      } else if (name === "class" && node.className) {
        attrs.class = String(node.className);
      }
    });
    if (node.hidden) {
      attrs.hidden = "";
    }
    const style = {};
    const styleProps = [
      "display", "fontWeight", "fontStyle", "textDecoration", "textDecorationStyle", "textDecorationColor", "textDecorationThickness",
      "fontSize", "color", "backgroundColor", "backgroundImage", "opacity", "letterSpacing", "fontKerning",
      "fontVariantCaps", "fontVariantLigatures", "fontVariantNumeric", "fontFeatureSettings", "textTransform",
      "textEmphasisStyle", "textEmphasisPosition", "webkitTextFillColor", "webkitTextStroke", "textShadow",
      "borderStyle", "borderColor", "borderWidth", "borderTop", "borderRight", "borderBottom", "borderLeft",
      "width", "height", "minHeight", "tableLayout", "columnCount", "columnGap", "columnRule", "clipPath", "writingMode", "textOrientation",
      "padding", "paddingLeft", "paddingRight", "textIndent", "marginTop", "marginBottom", "marginLeft", "marginRight",
      "fontFamily", "lineHeight", "textAlign", "verticalAlign", "outline", "transform", "transformOrigin",
    ];
    if (node.style) {
      styleProps.forEach((prop) => {
        const val = node.style[prop];
        if (val) style[prop] = String(val);
      });
    }
    const data = {};
    if (node.dataset && typeof node.dataset === "object") {
      Object.keys(node.dataset).forEach((k) => {
        // `eoPg` is the page layout's own mark (`doc-pages.js`), made again after a restore.
        if (k !== "eoPg" && node.dataset[k] !== undefined) data[k] = String(node.dataset[k]);
      });
    }
    const children = [];
    const childList = tag === "span" && data.icon ? [] : (node.childNodes || []);
    for (const child of childList) {
      const serialized = serializeDomNode(child);
      if (serialized) children.push(serialized);
    }
    const spec = { t: "el", tag, attrs, data, style, children };
    const cs = Number(node.getAttribute?.("colspan") || node.colSpan || 1);
    if (cs > 1) {
      attrs.colspan = String(cs);
      spec.colSpan = cs;
    }
    const rs = Number(node.getAttribute?.("rowspan") || node.rowSpan || 1);
    if (rs > 1) {
      attrs.rowspan = String(rs);
      spec.rowSpan = rs;
    }
    return spec;
  }

  function serializeDomChildren(container) {
    if (!container?.childNodes) return [];
    const out = [];
    for (const childNode of container.childNodes) {
      const item = serializeDomNode(childNode);
      if (item) out.push(item);
    }
    return out;
  }

  function buildDomNodeFromSpec(spec, doc) {
    if (!spec) return null;
    if (spec.t === "text") {
      return doc.createTextNode(String(spec.v ?? ""));
    }
    if (spec.t !== "el") return null;
    const el = doc.createElement(String(spec.tag || "div"));
    const attrs = spec.attrs || {};
    Object.keys(attrs).forEach((name) => {
      const lower = name.toLowerCase();
      if (lower === "style" || lower.startsWith("on")) return;
      if (lower === "hidden") {
        el.hidden = true;
        return;
      }
      const value = sanitizeAccessibleAttr(lower, attrs[name]);
      if (value === null) return;
      if (typeof el.setAttribute === "function") {
        el.setAttribute(lower, value);
      } else if (lower === "id") {
        el.id = value;
      } else if (lower === "class") {
        el.className = value;
      }
    });
    if (typeof spec.colSpan === "number" && spec.colSpan > 1) {
      el.colSpan = spec.colSpan;
    }
    if (typeof spec.rowSpan === "number" && spec.rowSpan > 1) {
      el.rowSpan = spec.rowSpan;
    }
    if (spec.style && el.style) {
      Object.keys(spec.style).forEach((prop) => {
        if (spec.style[prop]) {
          el.style[prop] = String(spec.style[prop]);
        }
      });
    }
    const data = spec.data || {};
    Object.keys(data).forEach((k) => {
      el.dataset[k] = String(data[k]);
    });
    const tagLower = String(spec.tag).toLowerCase();
    if (tagLower === "img" && data.eoImageId) hydrateDocImage(el, data);
    const iconApi = host.__CONSORSOFFICE_ICONS__;
    if (tagLower === "span" && data.icon && iconApi?.ICONS && Object.hasOwn(iconApi.ICONS, data.icon)) {
      iconApi.setIcon(doc, el, data.icon);
      return el;
    }
    const kids = Array.isArray(spec.children) ? spec.children : [];
    kids.forEach((childSpec) => {
      const childNode = buildDomNodeFromSpec(childSpec, doc);
      if (childNode) el.appendChild(childNode);
    });
    return el;
  }

  // ---------------------------------------------------------------- document pictures (PD-096)

  // Picture bytes stay out of the DOM and of undo snapshots: the editor holds an id (a data
  // attribute), this store holds the base64 bytes once, and the <img> gets a blob: URL.
  const MAX_DOC_IMAGES = 2048;
  const MAX_DOC_IMAGE_BYTES = 128 * 1024 * 1024;
  const DOC_IMAGE_MIME = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg" };
  const docImages = new Map();
  let docImageSeq = 0;
  let docImageTotalBytes = 0;

  function pruneDocImages(neededBytes) {
    while (
      docImages.size > 0 &&
      (docImages.size >= MAX_DOC_IMAGES || docImageTotalBytes + neededBytes > MAX_DOC_IMAGE_BYTES)
    ) {
      const oldestId = docImages.keys().next().value;
      const oldest = docImages.get(oldestId);
      if (!oldest) break;
      if (oldest.url) host.URL?.revokeObjectURL?.(oldest.url);
      docImageTotalBytes -= oldest.bytesLen || 0;
      docImages.delete(oldestId);
    }
  }

  // The most pixels a picture may have (`MAX_IMAGE_PIXELS` of the engine): a small PNG can declare a size that the browser
  // would decode into gigabytes. Returns the message for a picture over it, else "".
  const MAX_IMAGE_PIXELS = 50000000;
  const imageAreaProblem = (header) => (header && header.widthPx * header.heightPx > MAX_IMAGE_PIXELS ? "그림 화소 수가 한도(5천만)를 넘습니다" : "");

  function registerDocImage(base64, format) {
    const b64Str = String(base64);
    const approxBytes = Math.ceil((b64Str.length * 3) / 4);
    pruneDocImages(approxBytes);
    docImageSeq += 1;
    const id = "img" + docImageSeq;
    const entry = { base64: b64Str, format: String(format), url: null, bytesLen: approxBytes };
    docImages.set(id, entry);
    docImageTotalBytes += approxBytes;
    return id;
  }

  function getDocImage(id) {
    const key = String(id);
    const entry = docImages.get(key);
    if (!entry) return null;
    docImages.delete(key);
    docImages.set(key, entry);
    return entry;
  }

  const BASE64_CHUNK = 0x8000;

  // `atobFn` lets a caller with its own environment decode; the native `fromBase64` is used only
  // when the decoder is the webview's own `atob`.
  function base64ToBytes(base64, atobFn) {
    const dec = atobFn || host.atob;
    if (dec === globalThis.atob && typeof Uint8Array.fromBase64 === "function") {
      return Uint8Array.fromBase64(String(base64 || ""));
    }
    const bin = dec(base64);
    const len = bin.length;
    const out = new Uint8Array(len);
    let i = 0;
    const limit = len - 3;
    for (; i < limit; i += 4) {
      out[i] = bin.charCodeAt(i);
      out[i + 1] = bin.charCodeAt(i + 1);
      out[i + 2] = bin.charCodeAt(i + 2);
      out[i + 3] = bin.charCodeAt(i + 3);
    }
    for (; i < len; i += 1) out[i] = bin.charCodeAt(i);
    return out;
  }

  function bytesToBase64(bytes, btoaFn) {
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
    const enc = btoaFn || host.btoa || globalThis.btoa;
    if (!btoaFn && enc === globalThis.btoa && typeof u8.toBase64 === "function") {
      return u8.toBase64();
    }
    if (u8.length <= BASE64_CHUNK) {
      return enc(String.fromCharCode.apply(null, u8));
    }
    const chunks = [];
    for (let i = 0; i < u8.length; i += BASE64_CHUNK) {
      chunks.push(String.fromCharCode.apply(null, u8.subarray(i, i + BASE64_CHUNK)));
    }
    return enc(chunks.join(""));
  }

  // blob: URL of a stored picture (created once); "" when the host cannot make one.
  function docImageUrl(id) {
    const key = String(id);
    const entry = docImages.get(key);
    const mime = entry ? DOC_IMAGE_MIME[entry.format] : null;
    if (!entry || !mime) return "";
    docImages.delete(key);
    docImages.set(key, entry);
    if (entry.url === null) {
      const make = host.URL?.createObjectURL;
      try {
        entry.url = typeof make === "function" && typeof host.Blob === "function"
          ? make.call(host.URL, new host.Blob([base64ToBytes(entry.base64)], { type: mime }))
          : "";
      } catch {
        entry.url = "";
      }
    }
    return entry.url;
  }

  // Revokes the blob: URL of every stored picture that `root` no longer shows. The bytes stay (an
  // undo can bring the picture back, and `docImageUrl` then makes a fresh URL).
  function releaseDocImageUrls(root) {
    const shown = new Set();
    root?.querySelectorAll?.("img[data-eo-image-id]").forEach((img) => shown.add(img.dataset.eoImageId));
    docImages.forEach((entry, id) => {
      if (!entry.url || shown.has(id)) return;
      host.URL?.revokeObjectURL?.(entry.url);
      entry.url = null;
    });
  }

  function hydrateDocImage(el, data) {
    const url = docImageUrl(data.eoImageId);
    if (url) el.setAttribute("src", url);
    el.setAttribute("alt", String(data.eoImageAlt ?? "").replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim().slice(0, MAX_RESTORED_LABEL_CHARS));
  }

  function restoreDomChildren(container, specs, doc) {
    if (!container || !doc) return;
    const built = [];
    (Array.isArray(specs) ? specs : []).forEach((spec) => {
      const node = buildDomNodeFromSpec(spec, doc);
      if (node) built.push(node);
    });
    if (typeof container.replaceChildren === "function") {
      container.replaceChildren(...built);
    } else {
      container.innerHTML = "";
      built.forEach((n) => container.appendChild(n));
    }
  }

  function aggregateNumbers(nums) {
    const count = Array.isArray(nums) ? nums.length : 0;
    if (count === 0) return { count: 0, sum: 0, min: 0, max: 0, avg: 0 };
    let sum = 0;
    let min = Number(nums[0]);
    let max = min;
    for (let i = 0; i < count; i++) {
      const v = Number(nums[i]);
      sum += v;
      if (v < min) min = v;
      if (v > max) max = v;
    }
    return { count, sum, min, max, avg: sum / count };
  }

  const CELL_TYPE_TAGS = new Set(["n", "s", "b", "e", "f"]);
  const CELL_ERROR_LITERALS = new Set([
    "#NULL!", "#DIV/0!", "#VALUE!", "#REF!", "#NAME?", "#NUM!",
    "#N/A", "#SPILL!", "#CALC!", "#CONNECT!", "#BLOCKED!", "#GETTING_DATA", "#ERROR!",
  ]);
  const STRICT_CELL_NUM_RE = /^-?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

  function isStrictCellNumber(raw) {
    if (!raw || !STRICT_CELL_NUM_RE.test(raw)) return false;
    const n = Number(raw);
    if (!Number.isFinite(n)) return false;
    const unsigned = raw.charCodeAt(0) === 45 ? raw.slice(1) : raw;
    if (unsigned.charCodeAt(0) === 48 && unsigned.length > 1 && unsigned.charCodeAt(1) >= 48 && unsigned.charCodeAt(1) <= 57) {
      return false;
    }
    const mantissa = unsigned.split(/[eE]/)[0];
    const sig = mantissa.replace(".", "").replace(/^0+/, "").length;
    return sig <= 15 || (sig <= 17 && mantissa.includes(".") && String(n) === raw);
  }

  function inferCellTypeTag(raw) {
    const s = String(raw ?? "");
    if (!s) return "s";
    const c0 = s.charCodeAt(0);
    if (c0 === 61) return "f";
    if (c0 === 35) return CELL_ERROR_LITERALS.has(s) ? "e" : "s";
    if (c0 === 84 || c0 === 70) return s === "TRUE" || s === "FALSE" ? "b" : "s";
    if ((c0 >= 48 && c0 <= 57) || c0 === 45 || c0 === 46) return isStrictCellNumber(s) ? "n" : "s";
    return "s";
  }

  function needsTextPin(raw) {
    if (!raw) return false;
    return (
      inferCellTypeTag(raw) !== "s" ||
      raw.startsWith("'") ||
      normalizeFormattedNumericCell(raw) !== raw.trim() ||
      /^(?:true|false)$/i.test(raw.trim())
    );
  }

  function explicitCellTypeTag(raw, tag) {
    const s = String(raw ?? "");
    if (!s || !CELL_TYPE_TAGS.has(tag)) return undefined;
    if (tag === "s") return needsTextPin(s) ? "s" : undefined;
    return tag !== inferCellTypeTag(s) ? tag : undefined;
  }

  function wireCellTypeTag(raw, tag) {
    const s = String(raw ?? "");
    if (!s || !CELL_TYPE_TAGS.has(tag)) return undefined;
    return tag !== inferCellTypeTag(s) ? tag : undefined;
  }

  function editableCellRaw(value, formula, tag, numFmt) {
    if (formula) return formula;
    const val = String(value ?? "");
    if (!val) return "";
    if (tag === "s" && numFmt !== "@" && needsTextPin(val)) return "'" + val;
    if (val.startsWith("'")) return "'" + val;
    return val;
  }

  function parseTypedCellInput(rawInput, numFmt) {
    const raw = String(rawInput ?? "");
    if (raw.startsWith("'")) {
      const value = raw.slice(1);
      const t = explicitCellTypeTag(value, "s");
      return { value, formula: "", t, editable: editableCellRaw(value, "", t, numFmt) };
    }
    if (numFmt === "@") {
      const t = explicitCellTypeTag(raw, "s");
      return { value: raw, formula: "", t, editable: raw };
    }
    if (isFormulaStringJs(raw)) {
      return { value: "", formula: raw, t: undefined, editable: raw };
    }
    return { value: raw, formula: "", t: undefined, editable: raw };
  }

  host.__CONSORSOFFICE_SHEET_CELL_TYPE__ = {
    inferTag: inferCellTypeTag,
    explicitTag: explicitCellTypeTag,
    wireTag: wireCellTypeTag,
    editableRaw: editableCellRaw,
    parseTypedInput: parseTypedCellInput,
    isTextEntry: (entry) => entry?.t === "s" || entry?.style?.numFmt === "@",
  };

  // The workbook counts its dates from 1904 (the file's own setting, PD-263); a save sends it back.
  let workbookDate1904 = false;

  const sheetUtilsApi = {
    GRID_METRICS,
    CELL_INSET_PX,
    getDate1904: () => workbookDate1904,
    setDate1904: (on) => {
      workbookDate1904 = on === true;
    },
    asciiUpperJs,
    quoteFormulaSheetName,
    isFormulaStringJs,
    parseCellRefParts,
    colIndexToLetters,
    colLettersToIndex,
    normalizeFormattedNumericCell,
    aggregateNumbers,
    base64ToBytes,
    bytesToBase64,
    localScrubPii,
    serializeDomChildren,
    restoreDomChildren,
    MAX_IMAGE_PIXELS,
    imageAreaProblem,
    registerDocImage,
    getDocImage,
    docImageUrl,
    releaseDocImageUrls,
  };

  if (host.__CONSORSOFFICE__?.registerModule) {
    host.__CONSORSOFFICE__.registerModule("sheet", "utils", sheetUtilsApi, "__CONSORSOFFICE_SHEET_UTILS__");
  } else {
    host.__CONSORSOFFICE_SHEET_UTILS__ = sheetUtilsApi;
  }
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
