(function (host) {
  "use strict";

  // 날짜 및 시간, 책갈피, 상호 참조, 캡션 삽입 and 필드 업데이트 (`ECMA-376-1` §§17.16.4, 17.16.5.45, 17.16.5.50,
  // `PD-395` / `PD-405` / `PD-415`): formats `DATE`/`TIME` picture switches (`\@ "..."`), evaluates `SEQ` numbering,
  // evaluates `REF`/`PAGEREF`/`REF \p` cross-references against `doc-pages.js` and document order (`위`/`아래`).

  const M = () => host.__CONSORSOFFICE_DOC_WORD_MODEL__;
  const DAYS = ["일요일", "월요일", "화요일", "수요일", "목요일", "금요일", "토요일"];
  const DATE_PICTURES = ["yyyy-MM-dd", "yyyy. M. d.", "yyyy'년' M'월' d'일'", "yyyy'년' M'월' d'일' dddd", "yy-MM-dd", "AM/PM h:mm", "HH:mm", "AM/PM h:mm:ss", "HH:mm:ss"];
  const DEFAULT_PICTURE = { DATE: "yyyy-MM-dd", TIME: "AM/PM h:mm" };
  const MAX_FIELDS = 5000;
  const MAX_SEQ_LABELS = 64;
  const MAX_REF_TEXT = 4096;
  const COLLATOR = new Intl.Collator();
  const MSG_MISSING_BOOKMARK = "오류! 책갈피가 정의되어 있지 않습니다.";
  const MSG_NO_PAGES = "오류! 페이지 번호를 알 수 없습니다.";
  const POSITION_TEXT = { above: "위", below: "아래" };
  // Caption labels and number formats of the reference caption dialog (PD-582).
  const DEFAULT_CAPTION_LABELS = Object.freeze(["그림", "표", "수식"]);
  const MAX_CAPTION_LABELS = 32;
  const MAX_CAPTION_LABEL_CHARS = 40;
  const CAPTION_NUMBER_FORMATS = Object.freeze([
    { value: "decimal", label: "1, 2, 3, …", field: "ARABIC" },
    { value: "lowerLetter", label: "a, b, c, …", field: "alphabetic" },
    { value: "upperLetter", label: "A, B, C, …", field: "ALPHABETIC" },
    { value: "lowerRoman", label: "ⅰ, ⅱ, ⅲ, …", field: "roman" },
    { value: "upperRoman", label: "Ⅰ, Ⅱ, Ⅲ, …", field: "ROMAN" },
    { value: "hangul", label: "가, 나, 다 …", field: "HANGUL" },
    { value: "jamo", label: "ㄱ, ㄴ, ㄷ …", field: "JAMO" },
  ]);
  const ROMAN_TABLE = [
    [1000, "m"], [900, "cm"], [500, "d"], [400, "cd"], [100, "c"], [90, "xc"],
    [50, "l"], [40, "xl"], [10, "x"], [9, "ix"], [5, "v"], [4, "iv"], [1, "i"],
  ];
  const HANGUL_NUMBERS = "가나다라마바사아자차카타파하";
  const JAMO_NUMBERS = "ㄱㄴㄷㄹㅁㅂㅅㅇㅈㅊㅋㅌㅍㅎ";
  const cleanCaptionLabel = (raw) =>
    Array.from(String(raw ?? "")).filter((c) => c >= " " && c !== "\u007f").join("").trim().slice(0, MAX_CAPTION_LABEL_CHARS);

  function romanNumber(n) {
    if (!Number.isInteger(n) || n < 1 || n > 3999) return String(n);
    let rest = n;
    let out = "";
    for (const [value, letters] of ROMAN_TABLE) {
      while (rest >= value) {
        out += letters;
        rest -= value;
      }
    }
    return out;
  }

  function alphaNumber(n) {
    let out = "";
    let rest = Math.max(1, Math.trunc(n));
    while (rest > 0) {
      rest -= 1;
      out = String.fromCharCode(97 + (rest % 26)) + out;
      rest = Math.floor(rest / 26);
    }
    return out;
  }

  function formatSeqNumber(number, field) {
    const n = Math.max(1, Math.trunc(Number(number) || 1));
    switch (String(field || "ARABIC")) {
      case "alphabetic": return alphaNumber(n);
      case "ALPHABETIC": return alphaNumber(n).toUpperCase();
      case "roman": return romanNumber(n);
      case "ROMAN": return romanNumber(n).toUpperCase();
      case "HANGUL": return HANGUL_NUMBERS[(n - 1) % HANGUL_NUMBERS.length];
      case "JAMO": return JAMO_NUMBERS[(n - 1) % JAMO_NUMBERS.length];
      default: return String(n);
    }
  }

  // A `SEQ <label> \* <format>` instruction; the label may contain spaces, so the format switch ends it.
  // Ignores general formatting switches like `\* MERGEFORMAT` when selecting the numbering format.
  function parseSeqCode(code) {
    const text = String(code ?? "").trim();
    const head = /^SEQ(?:\s+|$)/i.exec(text);
    if (!head) return { label: "", format: "ARABIC" };
    const rest = text.slice(head[0].length);
    let labelEnd = rest.length;
    let format = "ARABIC";
    for (const sw of rest.matchAll(/\\\*\s*([A-Za-z]+)/g)) {
      if (sw.index < labelEnd) labelEnd = sw.index;
      if (sw[1].toUpperCase() !== "MERGEFORMAT" && format === "ARABIC") format = sw[1];
    }
    return { label: rest.slice(0, labelEnd).trim(), format };
  }
  const seqLabelOf = (code) => parseSeqCode(code).label;
  const seqFormatOf = (code) => parseSeqCode(code).format;
  const captionFormatField = (value) => CAPTION_NUMBER_FORMATS.find((f) => f.value === value)?.field ?? "ARABIC";

  // ---- the date and time pictures

  const two = (n) => String(n).padStart(2, "0");
  const MONTHS_EN = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  const MONTHS_SHORT_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const DAYS_EN = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const DAYS_SHORT_EN = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

  // `picture` (`yyyy'년' M'월'`) shown for `date`: yyyy yy MMMM MM M dddd ddd dd d HH H hh h mm m ss s AM/PM; text in single
  // quotes is literal, any other character stands for itself. `options.language` selects English names and AM/PM and
  // `options.calendar` `dangi` adds the 2333-year Korean Dangi offset to the year tokens.
  function formatPicture(picture, date, options = {}) {
    const english = options.language === "en";
    const year = date.getFullYear() + (options.calendar === "dangi" ? 2333 : 0);
    let out = "";
    const src = String(picture);
    for (let i = 0; i < src.length; ) {
      const ch = src[i];
      if (ch === "'") {
        const end = src.indexOf("'", i + 1);
        out += src.slice(i + 1, end < 0 ? src.length : end);
        i = end < 0 ? src.length : end + 1;
        continue;
      }
      if (/^am\/pm/i.test(src.slice(i))) {
        out += english ? (date.getHours() < 12 ? "AM" : "PM") : date.getHours() < 12 ? "오전" : "오후";
        i += 5;
        continue;
      }
      let n = 1;
      while (src[i + n] === ch) n += 1;
      const h12 = date.getHours() % 12 || 12;
      const month = date.getMonth();
      const day = date.getDay();
      const token = {
        y: n >= 3 ? String(year) : two(year % 100),
        M: english
          ? n >= 4 ? MONTHS_EN[month] : n === 3 ? MONTHS_SHORT_EN[month] : n === 2 ? two(month + 1) : String(month + 1)
          : n >= 3 ? month + 1 + "월" : n === 2 ? two(month + 1) : String(month + 1),
        d: english
          ? n >= 4 ? DAYS_EN[day] : n === 3 ? DAYS_SHORT_EN[day] : n === 2 ? two(date.getDate()) : String(date.getDate())
          : n >= 4 ? DAYS[day] : n === 3 ? DAYS[day].slice(0, 1) : n === 2 ? two(date.getDate()) : String(date.getDate()),
        H: n >= 2 ? two(date.getHours()) : String(date.getHours()),
        h: n >= 2 ? two(h12) : String(h12),
        m: n >= 2 ? two(date.getMinutes()) : String(date.getMinutes()),
        s: n >= 2 ? two(date.getSeconds()) : String(date.getSeconds()),
      }[ch];
      out += token === undefined ? ch.repeat(n) : token;
      i += n;
    }
    return out;
  }

  const pictureOf = (code) => /\\@\s*"([^"]*)"/.exec(code)?.[1];
  const verbOf = (code) => String(code).trim().split(/\s+/)[0].toUpperCase();

  // ---- reading the fields and bookmarks of the editor

  const fieldsOf = (root) => Array.from(root.querySelectorAll("[data-eo-field-code]")).slice(0, MAX_FIELDS);
  const markers = (root) => Array.from(root.querySelectorAll("[data-eo-bookmark-start], [data-eo-bookmark-end]"));
  const isBookmarkMarker = (node) => node?.nodeType === 1 && (node.dataset?.eoBookmarkStart !== undefined || node.dataset?.eoBookmarkEnd !== undefined);

  const targetOf = (code) => String(code).trim().split(/\s+/)[1] ?? "";
  const isRefField = (node) => typeof node.dataset?.eoFieldCode === "string" && ["REF", "PAGEREF"].includes(verbOf(node.dataset.eoFieldCode));

  // The text between the markers of each bookmark in `wanted` (a Set of names), in document order, in one pass over `root`:
  // a name that is not there is not in the result. The result of another `REF` field is skipped (it would make nested
  // references grow with every level), each text stops at `MAX_REF_TEXT` characters, and the pass ends when every wanted
  // bookmark is closed.
  function bookmarkTexts(root, wanted) {
    const texts = new Map();
    const open = new Set();
    const closed = new Set();
    const filling = new Set();
    let remaining = wanted.size;
    const stack = [root];
    while (stack.length > 0 && remaining > 0) {
      const node = stack.pop();
      if (node.nodeType === 3) {
        const value = String(node.nodeValue || "");
        if (value) {
          for (const name of filling) {
            const next = (texts.get(name) + value).slice(0, MAX_REF_TEXT);
            texts.set(name, next);
            if (next.length >= MAX_REF_TEXT) filling.delete(name);
          }
        }
        continue;
      }
      if (node.nodeType !== 1 || isRefField(node)) continue;
      const start = node.dataset?.eoBookmarkStart;
      const end = node.dataset?.eoBookmarkEnd;
      if (start !== undefined && wanted.has(start) && !texts.has(start)) {
        texts.set(start, "");
        open.add(start);
        filling.add(start);
      }
      if (end !== undefined && open.delete(end)) {
        filling.delete(end);
        closed.add(end);
        remaining -= 1;
      }
      const kids = node.childNodes || [];
      for (let i = kids.length - 1; i >= 0; i -= 1) stack.push(kids[i]);
    }
    // A start marker without its end is not a bookmark (the reference shows the missing-bookmark error).
    const result = new Map();
    for (const name of closed) result.set(name, texts.get(name) ?? "");
    return result;
  }

  // The text between a bookmark's markers, in document order; null when the bookmark is not there.
  const bookmarkText = (root, name) => bookmarkTexts(root, new Set([name])).get(name) ?? null;

  // A field that shows where a bookmark is rather than its text: `PAGEREF`, and `REF` with the `\p` switch.
  const isPlaceField = (code) => verbOf(code) === "PAGEREF" || (verbOf(code) === "REF" && /\s\\p(?=\s|$)/.test(String(code)));
  // A `REF` field with `\r`, `\n`, or `\w` shows the paragraph number of the bookmarked numbered item (ECMA-376 §17.16.5.50).
  const isNumberField = (code) => verbOf(code) === "REF" && /\s\\[rnw](?=\s|$)/i.test(String(code));

  const MAX_NUMBERED_ITEMS = 2000;

  function ownItemText(li) {
    let out = "";
    for (const child of Array.from(li.childNodes || [])) {
      if (child.nodeType === 1 && (child.tagName === "OL" || child.tagName === "UL")) continue;
      out += String(child.textContent || "");
    }
    return out.trim();
  }

  function computeNumberedItems(root) {
    const items = [];
    const byEl = new Map();
    const walkList = (ol, prefix) => {
      if (items.length >= MAX_NUMBERED_ITEMS) return;
      const startAttr = Number(ol.getAttribute?.("start"));
      let idx = Number.isInteger(startAttr) && startAttr >= 1 ? startAttr : 1;
      for (const child of Array.from(ol.children || [])) {
        if (items.length >= MAX_NUMBERED_ITEMS) break;
        if (child.tagName !== "LI") continue;
        if (!inBody(child)) continue;
        const parts = [...prefix, idx];
        idx += 1;
        const number = parts.join(".") + ".";
        const text = ownItemText(child);
        if (text) {
          const entry = { li: child, number, text };
          items.push(entry);
          byEl.set(child, number);
        }
        for (const sub of Array.from(child.children || [])) {
          if (sub.tagName === "OL") walkList(sub, parts);
        }
      }
    };
    for (const ol of Array.from(root.querySelectorAll("ol"))) {
      if (items.length >= MAX_NUMBERED_ITEMS) break;
      if (!inBody(ol)) continue;
      if (ol.parentElement?.closest?.("ol")) continue;
      walkList(ol, []);
    }
    return { items, byEl };
  }

  function numberResult(field, starts, numberedByEl) {
    const start = starts.get(targetOf(field.dataset.eoFieldCode));
    if (!start) return MSG_MISSING_BOOKMARK;
    const li = start.closest?.("li");
    return (li && numberedByEl.get(li)) || "0";
  }

  // The document order of the fields and of the starts of the bookmarks, and the start marker of each bookmark name (the first).
  function placeIndex(root) {
    const order = new Map();
    const starts = new Map();
    Array.from(root.querySelectorAll("[data-eo-field-code], [data-eo-bookmark-start]")).forEach((el, i) => {
      order.set(el, i);
      const name = el.dataset.eoBookmarkStart;
      if (name !== undefined && !starts.has(name)) starts.set(name, el);
    });
    return { order, starts };
  }

  // What a `PAGEREF` or `REF \p` field shows: the page of the start of its bookmark, read from the page layout (null while there
  // is none: the field keeps its result), or 위 or 아래 for where the bookmark is from the field.
  function placeResult(field, { order, starts }, root = null) {
    const code = field.dataset.eoFieldCode;
    const start = starts.get(targetOf(code));
    if (!start) return MSG_MISSING_BOOKMARK;
    if (verbOf(code) === "REF") return order.get(start) < order.get(field) ? POSITION_TEXT.above : POSITION_TEXT.below;
    const pages = host.__CONSORSOFFICE_DOC_PAGES__;
    if (!pages || pages.pageCount() < 1) return null;
    const editor = root ?? field.closest?.("#doc-editor") ?? field.ownerDocument?.getElementById?.("doc-editor") ?? null;
    const pageStart = host.__CONSORSOFFICE_SAVE_DOC_META__?.pageStartOf?.(editor) ?? 1;
    return String(pages.pageOf(start) + pageStart - 1);
  }

  // The result a field shows now: the date or time as its picture says, the next number of a `SEQ` label (`counters`).
  function fieldResult(code, counters, now, field) {
    const verb = verbOf(code);
    if (verb === "DATE" || verb === "TIME") {
      const options = field?.dataset
        ? { language: field.dataset.eoDateLanguage === "en" ? "en" : "ko", calendar: field.dataset.eoDateCalendar === "dangi" ? "dangi" : "ad" }
        : undefined;
      return formatPicture(pictureOf(code) ?? DEFAULT_PICTURE[verb], now, options);
    }
    const target = verb === "SEQ" ? seqLabelOf(code) : targetOf(code);
    if (!counters.has(target) && counters.size >= MAX_SEQ_LABELS) return null;
    counters.set(target, (counters.get(target) ?? 0) + 1);
    return verb === "SEQ" ? formatSeqNumber(counters.get(target), seqFormatOf(code)) : String(counters.get(target));
  }

  const hasMergeFormat = (code) => /\\\*\s*MERGEFORMAT(?=\s|$)/i.test(String(code ?? ""));

  // 필드 업데이트: every field of the editor shows its result again. Numbers first, then the references to the text that holds
  // them (read once for all `REF` fields). When `\* MERGEFORMAT` is absent, inline direct styling on the field span is cleared.
  function updateFields(root, now = new Date()) {
    const counters = new Map();
    let changed = 0;
    const show = (field, result) => {
      if (result === null) return;
      if (!hasMergeFormat(field.dataset?.eoFieldCode) && field.getAttribute?.("style")) {
        field.removeAttribute("style");
        changed += 1;
      }
      if (field.textContent !== result) {
        field.textContent = result;
        changed += 1;
      }
    };
    const fields = fieldsOf(root);
    const refs = [];
    const places = [];
    const nums = [];
    for (const field of fields) {
      const code = field.dataset.eoFieldCode;
      const verb = verbOf(code);
      if (isPlaceField(code)) places.push(field);
      else if (isNumberField(code)) nums.push(field);
      else if (verb === "REF") refs.push(field);
      else if (verb === "DATE" || verb === "TIME" || verb === "SEQ") show(field, fieldResult(code, counters, now, field));
    }
    if (places.length > 0 || nums.length > 0) {
      const index = placeIndex(root);
      for (const field of places) show(field, placeResult(field, index, root));
      if (nums.length > 0) {
        const { byEl } = computeNumberedItems(root);
        for (const field of nums) show(field, numberResult(field, index.starts, byEl));
      }
    }
    if (refs.length > 0) {
      const texts = bookmarkTexts(root, new Set(refs.map((field) => targetOf(field.dataset.eoFieldCode))));
      for (const field of refs) show(field, texts.get(targetOf(field.dataset.eoFieldCode)) ?? MSG_MISSING_BOOKMARK);
    }
    return changed;
  }

  // Updates inline fields plus generated citation, bibliography, figure-list, and index blocks (F9 / field-update, PD-1120).
  function updateAllFields(root, now = new Date()) {
    let changed = updateFields(root, now);
    const citeApi = host.__CONSORSOFFICE_DOC_CITE__;
    if (citeApi?.refresh && (root.querySelector?.('[data-eo-field-code^="CITATION"]') || root.querySelector?.('nav.eo-doc-toc[data-eo-toc-source="bibliography"]'))) {
      const res = citeApi.refresh(root);
      changed += Number(res?.changed ?? 0);
    }
    const figApi = host.__CONSORSOFFICE_DOC_FIGURES__;
    if (figApi?.updateLists && root.querySelector?.('nav.eo-doc-toc[data-eo-toc-source^="captions:"]')) {
      const res = figApi.updateLists(root);
      if (res && !res.error) changed += Number(res.count ?? 0);
    }
    const idxApi = host.__CONSORSOFFICE_DOC_INDEX__;
    if (idxApi?.updateIndexes && root.querySelector?.('nav.eo-doc-toc[data-eo-toc-source^="index:"]')) {
      const res = idxApi.updateIndexes(root);
      if (res && !res.error) changed += Number(res.count ?? 0);
    }
    return changed;
  }

  // ---- inserting at the caret

  const inBody = (node) => {
    for (let cur = node; cur; cur = cur.parentNode) {
      const ds = cur.dataset;
      if (ds && (ds.eoHf !== undefined || ds.eoNotes !== undefined || ds.eoComments !== undefined)) return false;
    }
    return true;
  };

  // Puts `node` at the point (`container`, `offset`), splitting a text node in two.
  function insertAt(document, container, offset, node) {
    if (container.nodeType === 3) {
      const text = String(container.nodeValue ?? "");
      const parent = container.parentNode;
      const after = text.slice(offset);
      container.nodeValue = text.slice(0, offset);
      parent.insertBefore(node, container.nextSibling);
      if (after) parent.insertBefore(document.createTextNode(after), node.nextSibling);
      return;
    }
    container.insertBefore(node, container.childNodes[offset] ?? null);
  }

  function placeCaretAfter(document, node) {
    try {
      const sel = host.getSelection?.();
      const range = document.createRange?.();
      if (!sel || !range) return;
      range.setStartAfter(node);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
    } catch {
      // The caret stays where the browser keeps it.
    }
  }

  const feedback = (env, text) => {
    const el = env.document.getElementById("status-command-feedback");
    if (el) el.textContent = text;
  };

  function createField(document, code, text) {
    const span = document.createElement("span");
    span.className = M().FIELD_CLASS;
    span.dataset.eoFieldCode = code;
    span.setAttribute("contenteditable", "false");
    span.textContent = text;
    return span;
  }

  // The point the next insertion goes to: the end of the selection, inside the body.
  function caretPoint(env) {
    const range = env.runs.currentRange();
    if (!range || !env.editor.contains(range.endContainer) || !inBody(range.endContainer)) {
      feedback(env, "본문에서 삽입할 위치를 먼저 선택하세요");
      return null;
    }
    return { container: range.endContainer, offset: range.endOffset };
  }

  // `text` is the result, or a function that gives it once the field is in the document (a position depends on where it is).
  function insertField(env, code, text) {
    const point = caretPoint(env);
    if (!point) return null;
    const field = createField(env.document, code, typeof text === "function" ? "" : text);
    env.runs.withUndo(() => {
      insertAt(env.document, point.container, point.offset, field);
      if (typeof text === "function") field.textContent = text(field);
      return { changed: true };
    });
    placeCaretAfter(env.document, field);
    return field;
  }

  // ---- 날짜 및 시간

  const dateLanguage = (kit) => (kit.val("doc-dt-language") === "en" ? "en" : "ko");
  const dateCalendar = (kit) => (kit.val("doc-dt-calendar") === "dangi" ? "dangi" : "ad");
  const selectedDateTimePicture = (env) => {
    const list = env.document.getElementById("doc-dt-format");
    return list?.querySelector('li[aria-selected="true"]')?.dataset?.value || DATE_PICTURES[0];
  };

  function paintDateTimeFormats(env, now, language, calendar, selected) {
    const list = env.document.getElementById("doc-dt-format");
    if (!list) return;
    const chosen = DATE_PICTURES.includes(selected) ? selected : DATE_PICTURES[0];
    list.replaceChildren(
      ...DATE_PICTURES.map((picture) => {
        const item = env.document.createElement("li");
        item.setAttribute("role", "option");
        item.dataset.value = picture;
        item.textContent = formatPicture(picture, now, { language, calendar });
        item.setAttribute("aria-selected", picture === chosen ? "true" : "false");
        return item;
      })
    );
  }

  function selectDateTimePicture(env, picture) {
    const list = env.document.getElementById("doc-dt-format");
    if (!list) return;
    for (const item of Array.from(list.children)) item.setAttribute("aria-selected", item.dataset.value === picture ? "true" : "false");
  }

  function bindDateTimeDialog(env, kit) {
    const list = env.document.getElementById("doc-dt-format");
    if (!list || list.dataset.eoBound === "true") return;
    list.dataset.eoBound = "true";
    list.addEventListener("click", (event) => {
      const item = event.target?.closest?.("li");
      if (!item || !list.contains(item)) return;
      selectDateTimePicture(env, item.dataset.value);
    });
    list.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      event.preventDefault?.();
      const items = Array.from(list.children);
      const current = Math.max(0, items.findIndex((item) => item.getAttribute("aria-selected") === "true"));
      const next = items[Math.min(items.length - 1, Math.max(0, current + (event.key === "ArrowDown" ? 1 : -1)))];
      if (next) {
        selectDateTimePicture(env, next.dataset.value);
        next.scrollIntoView?.({ block: "nearest" });
      }
    });
    for (const id of ["doc-dt-language", "doc-dt-calendar"]) {
      env.document.getElementById(id)?.addEventListener("change", () => {
        paintDateTimeFormats(env, new Date(), dateLanguage(kit), dateCalendar(kit), selectedDateTimePicture(env));
      });
    }
    env.document.getElementById("btn-doc-dt-default")?.addEventListener("click", () => {
      kit.setSelect("doc-dt-language", "ko");
      kit.setSelect("doc-dt-calendar", "ad");
      kit.setChecked("doc-dt-update", false);
      paintDateTimeFormats(env, new Date(), "ko", "ad", DATE_PICTURES[0]);
    });
  }

  function openDateTime(env, kit) {
    bindDateTimeDialog(env, kit);
    kit.setSelect("doc-dt-language", "ko");
    kit.setSelect("doc-dt-calendar", "ad");
    kit.setChecked("doc-dt-update", false);
    paintDateTimeFormats(env, new Date(), "ko", "ad", DATE_PICTURES[0]);
    kit.openDialog("doc-datetime-dialog");
  }

  function applyDateTime(env, kit) {
    const picture = selectedDateTimePicture(env);
    const language = dateLanguage(kit);
    const calendar = dateCalendar(kit);
    const now = new Date();
    const text = formatPicture(picture, now, { language, calendar });
    const timeOnly = !/[yMd]/.test(picture.replaceAll(/'[^']*'/g, ""));
    kit.closeDialog("doc-datetime-dialog");
    if (kit.checked("doc-dt-update")) {
      const field = insertField(env, `${timeOnly ? "TIME" : "DATE"} \\@ "${picture}"`, text);
      if (field) {
        if (language === "en") field.dataset.eoDateLanguage = "en";
        if (calendar === "dangi") field.dataset.eoDateCalendar = "dangi";
      }
    } else {
      const point = caretPoint(env);
      if (!point) return;
      const node = env.document.createTextNode(text);
      env.runs.withUndo(() => {
        insertAt(env.document, point.container, point.offset, node);
        return { changed: true };
      });
      placeCaretAfter(env.document, node);
    }
    feedback(env, "날짜 및 시간 삽입 완료");
  }

  // ---- 책갈피

  const allBookmarks = (root) => {
    const starts = markers(root).filter((m) => m.dataset.eoBookmarkStart !== undefined);
    const ends = new Set(markers(root).map((m) => m.dataset.eoBookmarkEnd).filter(Boolean));
    return starts.map((m, position) => ({ name: m.dataset.eoBookmarkStart, position, marker: m })).filter((b) => ends.has(b.name));
  };
  const visibleBookmarks = (root) => allBookmarks(root).filter((b) => !b.name.startsWith("_"));

  function removeBookmark(root, name) {
    for (const m of markers(root)) if (m.dataset.eoBookmarkStart === name || m.dataset.eoBookmarkEnd === name) m.remove();
  }

  const marker = (document, kind, name) => {
    const span = document.createElement("span");
    span.className = "eo-bookmark-" + kind;
    if (kind === "start") span.dataset.eoBookmarkStart = name;
    else span.dataset.eoBookmarkEnd = name;
    span.setAttribute("contenteditable", "false");
    return span;
  };

  // The bookmark `name` over the selection: a bookmark of that name is moved. The end marker goes in first so the start point stays valid.
  function addBookmark(env, name) {
    if (!M().isBookmarkName(name)) return "책갈피 이름은 글자나 밑줄로 시작하는 40자 이하의 글자·숫자·밑줄이어야 합니다";
    const range = env.runs.currentRange();
    if (!range || range.collapsed || !env.editor.contains(range.startContainer) || !inBody(range.startContainer)) return "책갈피로 지정할 글을 먼저 선택하세요";
    env.runs.withUndo(() => {
      removeBookmark(env.editor, name);
      insertAt(env.document, range.endContainer, range.endOffset, marker(env.document, "end", name));
      insertAt(env.document, range.startContainer, range.startOffset, marker(env.document, "start", name));
      return { changed: true };
    });
    return "";
  }

  function goToBookmark(env, name) {
    const start = markers(env.editor).find((m) => m.dataset.eoBookmarkStart === name);
    if (!start) return;
    try {
      const sel = host.getSelection?.();
      const range = env.document.createRange?.();
      range?.setStartAfter(start);
      range?.collapse(true);
      sel?.removeAllRanges();
      if (range) sel?.addRange(range);
    } catch {
      // The marker still scrolls into view below.
    }
    start.scrollIntoView?.({ block: "center" });
  }

  function paintList(env, listId, items, selected, onPick) {
    const list = env.document.getElementById(listId);
    list.replaceChildren(
      ...items.map((item) => {
        const li = env.document.createElement("li");
        li.textContent = item.label;
        li.setAttribute("role", "option");
        li.setAttribute("aria-selected", item.value === selected ? "true" : "false");
        li.dataset.value = item.value;
        li.addEventListener("click", () => onPick(item.value));
        return li;
      })
    );
  }

  function bookmarkDialog(env, kit) {
    let picked = "";
    const name = env.document.getElementById("doc-bm-name");
    const status = (text) => kit.note("doc-bm-status", text);
    const sortKey = () => Array.from(env.document.querySelectorAll('input[name="doc-bm-sort"]')).find((input) => input.checked)?.value ?? "name";
    const refresh = () => {
      const byName = sortKey() !== "position";
      const bookmarks = kit.checked("doc-bm-hidden") ? allBookmarks(env.editor) : visibleBookmarks(env.editor);
      const items = bookmarks.sort((a, b) => (byName ? COLLATOR.compare(a.name, b.name) : a.position - b.position));
      paintList(env, "doc-bm-list", items.map((b) => ({ label: b.name, value: b.name })), picked, (value) => {
        picked = value;
        name.value = value;
        refresh();
      });
    };
    return { refresh, status, name, pick: () => picked || name.value, reset: () => { picked = ""; } };
  }

  // ---- 상호 참조

  const headings = (root) => Array.from(root.querySelectorAll("h1, h2, h3, h4, h5, h6")).filter((h) => inBody(h) && String(h.textContent).trim());
  const captions = (root) =>
    Array.from(root.querySelectorAll("[data-eo-caption]"))
      .filter((p) => inBody(p))
      .map((p) => ({ p, field: p.querySelector('[data-eo-field-code^="SEQ"]') }))
      .filter((c) => c.field && seqLabelOf(c.field.dataset.eoFieldCode));
  const labelOfSeq = (field) => seqLabelOf(field.dataset.eoFieldCode);
  const captionLabels = (root) => [...new Set(captions(root).map((c) => labelOfSeq(c.field)).filter(Boolean))];
  const customCaptionLabels = (root) => {
    try {
      const raw = JSON.parse(root?.dataset?.eoCaptionLabels || "[]");
      return Array.isArray(raw)
        ? [...new Set(raw.map(cleanCaptionLabel).filter((label) => label && !DEFAULT_CAPTION_LABELS.includes(label)))].slice(0, MAX_CAPTION_LABELS)
        : [];
    } catch {
      return [];
    }
  };
  const captionLabelList = (root) => [...DEFAULT_CAPTION_LABELS, ...customCaptionLabels(root)];
  const setCustomCaptionLabels = (root, list) => {
    const clean = [...new Set((list || []).map(cleanCaptionLabel).filter((label) => label && !DEFAULT_CAPTION_LABELS.includes(label)))].slice(0, MAX_CAPTION_LABELS);
    if (clean.length > 0) root.dataset.eoCaptionLabels = JSON.stringify(clean);
    else delete root.dataset.eoCaptionLabels;
  };

  function xrefTypes(root) {
    const hasNumbered = computeNumberedItems(root).items.length > 0;
    return [
      { value: "bookmark", label: "책갈피" },
      { value: "heading", label: "제목" },
      ...(hasNumbered ? [{ value: "numbered", label: "번호가 매겨진 항목" }] : []),
      ...captionLabels(root).map((label) => ({ value: "caption:" + label, label })),
    ];
  }

  function xrefItems(root, type) {
    if (type === "bookmark") return visibleBookmarks(root).map((b) => ({ value: b.name, label: b.name }));
    if (type === "heading") return headings(root).map((h, i) => ({ value: String(i), label: String(h.textContent).trim().slice(0, 80) }));
    if (type === "numbered") return computeNumberedItems(root).items.map((it, i) => ({ value: String(i), label: `${it.number} ${it.text}`.slice(0, 80) }));
    const label = type.slice("caption:".length);
    return captions(root).filter((c) => labelOfSeq(c.field) === label).map((c, i) => ({ value: String(i), label: String(c.p.textContent).trim().slice(0, 80) }));
  }

  const KIND_PARA_NUM = "단락 번호";
  const KIND_PAGE = "페이지 번호";
  const KIND_POSITION = "위/아래";
  const xrefKinds = (type) =>
    type === "bookmark"
      ? ["책갈피 텍스트", KIND_PAGE, KIND_POSITION]
      : type === "heading"
        ? ["제목 텍스트", KIND_PAGE, KIND_POSITION]
        : type === "numbered"
          ? [KIND_PARA_NUM, "단락 텍스트", KIND_PAGE, KIND_POSITION]
          : ["레이블 및 번호 전체", "전체 캡션", KIND_PAGE, KIND_POSITION];

  // A hidden bookmark (`_Ref<number>`) over the content nodes of `parent`, which the reference points at; one covering
  // the same nodes is reused instead of adding another pair of markers.
  let refCounter = 0;
  function freshRefName(used) {
    for (;;) {
      refCounter += 1;
      const name = "_Ref" + String((Date.now() % 1e6) * 1000 + (refCounter % 1000)).padStart(9, "0");
      if (!used.has(name)) return name;
    }
  }
  function hiddenBookmark(env, parent, content) {
    const nodes = Array.from(parent.childNodes);
    for (const node of nodes) {
      const name = node.dataset?.eoBookmarkStart;
      if (!name?.startsWith("_Ref")) continue;
      const start = nodes.indexOf(node);
      const end = nodes.findIndex((n, i) => i > start && n.dataset?.eoBookmarkEnd === name);
      if (end < 0) continue;
      const covered = nodes.slice(start + 1, end).filter((n) => !isBookmarkMarker(n));
      if (covered.length === content.length && covered.every((n, i) => n === content[i])) return name;
    }
    const used = new Set(nodes.map((n) => n.dataset?.eoBookmarkStart).filter(Boolean));
    const name = freshRefName(used);
    const first = content[0];
    const last = content[content.length - 1];
    parent.insertBefore(marker(env.document, "end", name), last.nextSibling);
    parent.insertBefore(marker(env.document, "start", name), first);
    return name;
  }

  // The bookmark a reference to `target` needs and the part of the target it covers.
  function referenceTarget(env, type, value, kind) {
    if (type === "bookmark") return value;
    if (typeof value !== "string" || !/^(0|[1-9]\d*)$/.test(value)) return null;
    const index = Number(value);
    const captionType = type.startsWith("caption:") ? type : null;
    if (!captionType && type !== "heading" && type !== "numbered") return null;
    const owner =
      type === "heading"
        ? headings(env.editor)[index]
        : type === "numbered"
          ? computeNumberedItems(env.editor).items[index]?.li
          : captions(env.editor).filter((c) => labelOfSeq(c.field) === captionType.slice(8))[index]?.p;
    if (!owner) return null;
    const children = Array.from(owner.childNodes).filter((n) => !isBookmarkMarker(n));
    if (children.length === 0) return null;
    let picked = children;
    if (type === "numbered") {
      let last = picked.length - 1;
      while (last >= 0 && picked[last].nodeType === 1 && (picked[last].tagName === "OL" || picked[last].tagName === "UL")) last -= 1;
      picked = picked.slice(0, last + 1);
    } else if (kind === 0 && type !== "heading") {
      const last = picked.findIndex((n) => n.nodeType === 1 && n.dataset?.eoFieldCode?.startsWith("SEQ"));
      if (last < 0) return null;
      picked = picked.slice(0, last + 1);
    }
    return picked.length === 0 ? null : hiddenBookmark(env, owner, picked);
  }

  function insertReference(env, kit, type, value, kind) {
    if (!xrefTypes(env.editor).some((entry) => entry.value === type)) return "참조할 항목을 선택하세요";
    const kinds = xrefKinds(type);
    if (!Number.isInteger(kind) || kind < 0 || kind >= kinds.length) return "참조할 항목을 선택하세요";
    if (!xrefItems(env.editor, type).some((item) => item.value === value)) return "참조할 항목을 선택하세요";
    const label = kinds[kind];
    const place = label === KIND_PAGE || label === KIND_POSITION;
    const paraNum = label === KIND_PARA_NUM;
    // A page or a position needs only the place of the target: a caption is marked whole.
    const name = referenceTarget(env, type, value, place || paraNum ? 1 : kind);
    if (!name) return "참조할 항목을 선택하세요";
    const link = kit.checked("doc-xref-link") ? " \\h" : "";
    if (place) {
      const code = label === KIND_PAGE ? `PAGEREF ${name}${link}` : `REF ${name} \\p${link}`;
      const field = insertField(env, code, (made) => placeResult(made, placeIndex(env.editor), env.editor) ?? MSG_NO_PAGES);
      return field ? "" : "삽입할 위치를 먼저 선택하세요";
    }
    if (paraNum) {
      const code = `REF ${name} \\r${link}`;
      const field = insertField(env, code, (made) => numberResult(made, placeIndex(env.editor).starts, computeNumberedItems(env.editor).byEl));
      return field ? "" : "삽입할 위치를 먼저 선택하세요";
    }
    const text = bookmarkText(env.editor, name) ?? MSG_MISSING_BOOKMARK;
    const field = insertField(env, `REF ${name}${link}`, text);
    return field ? "" : "삽입할 위치를 먼저 선택하세요";
  }

  // ---- 캡션

  const nextNumber = (root, label) => captions(root).filter((c) => labelOfSeq(c.field) === label).length + 1;

  // The block a caption goes next to: the table or picture at the caret, else the paragraph the caret is in.
  function captionAnchor(env) {
    const range = env.runs.currentRange();
    const node = range?.startContainer;
    const element = node?.nodeType === 1 ? node : node?.parentNode;
    const table = element?.closest?.("table");
    if (table && inBody(table)) return { block: table, label: "표" };
    const child = node?.nodeType === 1 ? node.childNodes?.[range.startOffset] : null;
    const image = element?.closest?.("img.doc-inline-image") ?? (child?.tagName === "IMG" ? child : null) ?? element?.querySelector?.("img.doc-inline-image");
    const block = image ? image.parentNode : element?.closest?.("p, h1, h2, h3, h4, h5, h6, li");
    return block && env.editor.contains(block) && inBody(block) ? { block, label: "그림" } : null;
  }

  function insertCaption(env, text, label, below, options = {}) {
    const anchor = captionAnchor(env);
    if (!anchor) return false;
    const document = env.document;
    const cleanLabel = cleanCaptionLabel(label) || DEFAULT_CAPTION_LABELS[0];
    const field = captionFormatField(options.format);
    const excludeLabel = options.excludeLabel === true;
    const number = nextNumber(env.editor, cleanLabel);
    const shown = formatSeqNumber(number, field);
    const paragraph = document.createElement("p");
    paragraph.className = "eo-caption";
    paragraph.dataset.eoCaption = "1";
    let restValue = String(text ?? "");
    for (const prefix of [`${cleanLabel} ${shown}`, `${cleanLabel} ${number}`, `${cleanLabel} `, `${cleanLabel}`]) {
      if (restValue.startsWith(prefix)) {
        restValue = restValue.slice(prefix.length);
        if (prefix === cleanLabel) restValue = restValue.replace(/^\s*\d*/, "");
        break;
      }
    }
    if (restValue === String(text ?? "")) {
      for (const prefix of [shown, String(number)]) {
        if (restValue.startsWith(prefix)) {
          restValue = restValue.slice(prefix.length);
          break;
        }
      }
    }
    if (!excludeLabel) paragraph.appendChild(document.createTextNode(cleanLabel + " "));
    paragraph.appendChild(createField(document, `SEQ ${cleanLabel} \\* ${field}`, shown));
    if (restValue) paragraph.appendChild(document.createTextNode(restValue));
    env.runs.withUndo(() => {
      anchor.block.parentNode.insertBefore(paragraph, below ? anchor.block.nextSibling : anchor.block);
      updateFields(env.editor);
      return { changed: true };
    });
    return true;
  }

  // ---- the commands

  function install(env0) {
    const document = env0.document;
    const kit = host.__CONSORSOFFICE_CREATE_SHEET_DIALOG_KIT__(document);
    const byId = (id) => document.getElementById(id);
    let env = env0;
    const bm = bookmarkDialog({ ...env0, get editor() { return env.editor; } }, kit);
    let xref = { type: "bookmark", value: "", kind: 0 };

    const paintXref = () => {
      kit.setSelect("doc-xref-kind", String(xref.kind));
      paintList(env, "doc-xref-list", xrefItems(env.editor, xref.type), xref.value, (value) => {
        xref.value = value;
        paintXref();
      });
    };

    byId("btn-doc-dt-ok")?.addEventListener("click", () => applyDateTime(env, kit));
    byId("btn-doc-bm-add")?.addEventListener("click", () => {
      const problem = addBookmark(env, bm.name.value.trim());
      bm.status(problem);
      if (!problem) kit.closeDialog("doc-bookmark-dialog");
    });
    byId("doc-bm-name")?.addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      byId("btn-doc-bm-add")?.click();
    });
    byId("btn-doc-bm-delete")?.addEventListener("click", () => {
      const name = bm.pick();
      env.runs.withUndo(() => (name ? (removeBookmark(env.editor, name), { changed: true }) : { changed: false }));
      bm.reset();
      bm.name.value = "";
      bm.refresh();
    });
    byId("btn-doc-bm-go")?.addEventListener("click", () => {
      goToBookmark(env, bm.pick());
      kit.closeDialog("doc-bookmark-dialog");
    });
    for (const input of document.querySelectorAll('input[name="doc-bm-sort"]')) input.addEventListener("change", bm.refresh);
    byId("doc-bm-hidden")?.addEventListener("change", bm.refresh);
    byId("doc-xref-type")?.addEventListener("change", () => {
      xref = { type: kit.val("doc-xref-type"), value: "", kind: 0 };
      const kinds = xrefKinds(xref.type);
      byId("doc-xref-kind").replaceChildren(...kinds.map((label, i) => Object.assign(document.createElement("option"), { value: String(i), textContent: label })));
      paintXref();
    });
    byId("doc-xref-kind")?.addEventListener("change", () => {
      const index = Number(kit.val("doc-xref-kind"));
      if (Number.isInteger(index) && index >= 0 && index < xrefKinds(xref.type).length) xref.kind = index;
    });
    byId("btn-doc-xref-insert")?.addEventListener("click", () => {
      const problem = insertReference(env, kit, xref.type, xref.value, xref.kind);
      kit.note("doc-xref-status", problem);
      if (!problem) kit.closeDialog("doc-xref-dialog");
    });
    const paintCaptionLabels = (selected) => {
      const select = byId("doc-cap-label");
      if (!select) return;
      const labels = captionLabelList(env.editor);
      select.replaceChildren(...labels.map((label) => Object.assign(document.createElement("option"), { value: label, textContent: label })));
      select.value = labels.includes(selected) ? selected : labels[0];
      host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(select);
    };
    const captionTextFor = (label = kit.val("doc-cap-label"), format = kit.val("doc-cap-format") || "decimal", exclude = Boolean(byId("doc-cap-exclude")?.checked)) => {
      const clean = cleanCaptionLabel(label) || DEFAULT_CAPTION_LABELS[0];
      const shown = formatSeqNumber(nextNumber(env.editor, clean), captionFormatField(format));
      return exclude ? shown : `${clean} ${shown}`;
    };
    const closeCaptionLabelDialog = () => {
      const dlg = byId("doc-caption-label-dialog");
      if (!dlg) return;
      if (typeof dlg.close === "function") dlg.close();
      else dlg.removeAttribute("open");
    };
    byId("btn-doc-cap-ok")?.addEventListener("click", () => {
      const label = kit.val("doc-cap-label");
      const ok = insertCaption(env, kit.val("doc-cap-text"), label, kit.val("doc-cap-pos") !== "above", {
        excludeLabel: kit.checked("doc-cap-exclude"),
        format: kit.val("doc-cap-format") || "decimal",
      });
      if (ok) kit.closeDialog("doc-caption-dialog");
      else feedback(env, "캡션을 붙일 그림이나 표를 먼저 선택하세요");
    });
    byId("doc-cap-label")?.addEventListener("change", () => {
      kit.setVal("doc-cap-text", captionTextFor());
    });
    byId("doc-cap-format")?.addEventListener("change", () => {
      kit.setVal("doc-cap-text", captionTextFor());
    });
    byId("doc-cap-exclude")?.addEventListener("change", () => {
      const input = byId("doc-cap-text");
      if (!input) return;
      const label = cleanCaptionLabel(kit.val("doc-cap-label")) || DEFAULT_CAPTION_LABELS[0];
      const value = String(input.value || "");
      if (kit.checked("doc-cap-exclude")) {
        if (value.startsWith(label + " ")) input.value = value.slice(label.length + 1);
        else if (value.startsWith(label)) input.value = value.slice(label.length).replace(/^\s+/, "");
      } else if (!value.startsWith(label + " ") && value !== label) {
        input.value = `${label} ${value}`.trim();
      }
    });
    byId("btn-doc-cap-new-label")?.addEventListener("click", () => {
      const input = byId("doc-cap-new-label");
      if (input) input.value = "";
      kit.note("doc-cap-new-label-status", "");
      const dlg = byId("doc-caption-label-dialog");
      if (!dlg) return;
      try {
        if (typeof dlg.showModal === "function") dlg.showModal();
        else dlg.setAttribute("open", "");
      } catch {
        dlg.setAttribute("open", "");
      }
      input?.focus?.();
    });
    byId("btn-doc-cap-label-ok")?.addEventListener("click", () => {
      const input = byId("doc-cap-new-label");
      const label = cleanCaptionLabel(input?.value);
      if (!label) {
        kit.note("doc-cap-new-label-status", "레이블 이름을 입력하세요");
        return;
      }
      if (!captionLabelList(env.editor).includes(label)) {
        setCustomCaptionLabels(env.editor, [...customCaptionLabels(env.editor), label]);
      }
      paintCaptionLabels(label);
      kit.setSelect("doc-cap-label", label);
      kit.setVal("doc-cap-text", captionTextFor(label));
      kit.note("doc-cap-new-label-status", "");
      closeCaptionLabelDialog();
    });
    byId("btn-doc-cap-delete-label")?.addEventListener("click", () => {
      const label = cleanCaptionLabel(kit.val("doc-cap-label"));
      const custom = customCaptionLabels(env.editor);
      if (!custom.includes(label)) {
        kit.note("doc-cap-status", "기본 레이블은 삭제할 수 없습니다");
        return;
      }
      setCustomCaptionLabels(env.editor, custom.filter((item) => item !== label));
      const next = captionLabelList(env.editor)[0] || DEFAULT_CAPTION_LABELS[0];
      paintCaptionLabels(next);
      kit.setSelect("doc-cap-label", next);
      kit.setVal("doc-cap-text", captionTextFor(next));
      kit.note("doc-cap-status", "");
    });
    byId("doc-cap-new-label")?.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") {
        ev.preventDefault?.();
        byId("btn-doc-cap-label-ok")?.click?.();
      }
    });

    const commands = host.__CONSORSOFFICE_DOC_WORD_COMMANDS__;
    commands.register("insert-datetime", (e) => ((env = e), openDateTime(e, kit)));
    commands.register("insert-bookmark", (e) => {
      env = e;
      bm.reset();
      bm.name.value = "";
      bm.status("");
      bm.refresh();
      kit.openDialog("doc-bookmark-dialog");
    });
    commands.register("insert-xref", (e) => {
      env = e;
      const types = xrefTypes(e.editor);
      byId("doc-xref-type").replaceChildren(...types.map((t) => Object.assign(document.createElement("option"), { value: t.value, textContent: t.label })));
      const first = types[0]?.value ?? "bookmark";
      xref = { type: first, value: "", kind: 0 };
      const kinds = xrefKinds(first);
      byId("doc-xref-kind").replaceChildren(...kinds.map((label, i) => Object.assign(document.createElement("option"), { value: String(i), textContent: label })));
      kit.setSelect("doc-xref-type", first);
      kit.setChecked("doc-xref-link", true);
      kit.note("doc-xref-status", "");
      paintXref();
      kit.openDialog("doc-xref-dialog");
    });
    commands.register("insert-caption", (e) => {
      env = e;
      const anchor = captionAnchor(e);
      const label = anchor?.label ?? "그림";
      kit.setSelect("doc-cap-format", "decimal");
      kit.setChecked("doc-cap-exclude", false);
      paintCaptionLabels(label);
      kit.setSelect("doc-cap-label", label);
      kit.setVal("doc-cap-text", captionTextFor(label, "decimal", false));
      kit.setSelect("doc-cap-pos", label === "표" ? "above" : "below");
      kit.note("doc-cap-status", "");
      kit.openDialog("doc-caption-dialog");
    });
    commands.register("field-update", (e) => {
      const changed = e.runs.withUndo(() => ({ changed: updateAllFields(e.editor) > 0 })).changed;
      feedback(e, changed ? "필드 업데이트 완료" : "업데이트할 필드가 없습니다");
    });
  }

  // The dialogs bind on the first use of one of the commands (the editor window is then there).
  let installed = false;
  for (const cmd of ["insert-datetime", "insert-bookmark", "insert-xref", "insert-caption", "field-update"]) {
    host.__CONSORSOFFICE_DOC_WORD_COMMANDS__?.register(cmd, (env) => {
      if (!installed) {
        installed = true;
        install(env);
      }
      host.__CONSORSOFFICE_DOC_WORD_COMMANDS__.run(cmd, env);
    });
  }

  host.__CONSORSOFFICE_DOC_WORD_FIELDS__ = { DATE_PICTURES, CAPTION_NUMBER_FORMATS, DEFAULT_CAPTION_LABELS, formatSeqNumber, captionLabelList, formatPicture, updateFields, bookmarkText, visibleBookmarks, allBookmarks, addBookmark, removeBookmark, insertCaption, insertField, insertAt, placeCaretAfter, caretPoint, computeNumberedItems, xrefTypes, xrefItems, xrefKinds, insertReference, install };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
