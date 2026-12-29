(function (host) {
  "use strict";

  // Reads the RTF of a clipboard (`text/rtf`) into HTML that the paste model already knows (`doc-paste-model.js`): paragraphs
  // with their alignment, tables with their cells, and runs with the character formats the model takes from legacy HTML
  // (`doc-runs.js` `readLegacyFormat`). Reuse (구현 원칙): (1) no library is used; (2) the limits and the model are those of
  // the paste path (`LIMITS` of `doc-paste-model.js`, `LIMITS.MAX_RTF_CHARS` of `doc-clipboard-images.js`); (3) the rest is a
  // bounded one-pass reader of the RTF groups and control words. Not carried: pictures, objects, list numbering, fields and
  // headers/footers; text of skipped destinations does not reach the HTML.

  const LIMITS = {
    MAX_RTF_CHARS: 32 * 1024 * 1024,
    MAX_HTML_CHARS: 4 * 1024 * 1024,
    MAX_GROUPS: 200000,
    MAX_DEPTH: 512,
  };

  const SKIP_DESTS = new Set([
    "stylesheet", "info", "pict", "object", "objdata", "result", "shp", "shpinst", "shprslt", "sp", "sn", "sv",
    "nonshppict", "mmath", "fldinst", "fldpriv", "flddata", "header", "headerl", "headerr", "headerf", "footer",
    "footerl", "footerr", "footerf", "footnote", "annotation", "atnid", "atnauthor", "atndate", "atnicn", "atnparent",
    "bkmkstart", "bkmkend", "xe", "tc", "rxe", "listtable", "listoverridetable", "listpicture", "revtbl", "rsidtbl",
    "generator", "themedata", "colorschememapping", "latentstyles", "datastore", "xmlnstbl", "filetbl", "file", "panose",
    "falt", "fontemb", "fontfile", "private", "buptim", "creatim", "revtim", "printim", "operator", "company", "manager",
    "category", "keywords", "comment", "doccomm", "hlinkbase", "template", "title", "subject", "author", "shppict",
  ]);

  const FONT_NAME_RE = /^[^\u0000-\u001f"'\\;{}<>`]{1,64}$/u;
  const HEX2 = /^[0-9a-fA-F]{2}$/;
  const CODE_PAGES = {
    437: "ibm866",
    850: "windows-1252",
    932: "shift_jis",
    936: "gbk",
    949: "euc-kr",
    950: "big5",
    1250: "windows-1250",
    1251: "windows-1251",
    1252: "windows-1252",
    10000: "macintosh",
    65001: "utf-8",
  };

  function escapeText(text) {
    return String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }

  function escapeAttr(text) {
    return String(text).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  }

  function decodeBytes(bytes, codePage) {
    const label = CODE_PAGES[codePage] || "windows-1252";
    try {
      if (typeof TextDecoder === "function") return new TextDecoder(label, { fatal: false }).decode(new Uint8Array(bytes));
    } catch {
      // An unknown label or no TextDecoder: the single-byte fallback below keeps the text readable.
    }
    return bytes.map((b) => String.fromCharCode(b)).join("");
  }

  function baseState() {
    return {
      bold: false, italic: false, underline: false, strike: false, sup: false, sub: false,
      size: null, fontIdx: null, colorIdx: null, highlightIdx: null, align: null, hidden: false,
      dest: null, skip: false, uc: 1, pendingSkip: 0,
      fontNum: null, fontName: "", r: 0, g: 0, b: 0, hasColor: false,
    };
  }

  function rtfToHtml(rtf, options = {}) {
    if (typeof rtf !== "string" || rtf === "") return "";
    const maxHtml = Math.min(LIMITS.MAX_HTML_CHARS, Math.max(0, Number(options.maxHtmlChars) || LIMITS.MAX_HTML_CHARS));
    if (rtf.length > LIMITS.MAX_RTF_CHARS || maxHtml === 0) return "";

    const fonts = new Map();
    const colors = [];
    let codePage = 1252;
    const out = [];
    let outLen = 0;
    let overflow = false;
    let groups = 0;

    const emit = (html) => {
      if (overflow || !html) return;
      if (outLen + html.length > maxHtml) {
        overflow = true;
        return;
      }
      out.push(html);
      outLen += html.length;
    };

    let stack = [baseState()];
    let pendingBytes = [];
    let pendingFontBytes = [];

    let paraOpen = false;
    let paraAlign = null;
    let paraParts = [];
    let runText = "";
    let runStyle = "";
    let inTable = false;
    let trOpen = false;
    let tdOpen = false;
    let hasVisibleContent = false;

    const top = () => stack[stack.length - 1];

    function styleOf(st) {
      const parts = [];
      if (st.bold) parts.push("font-weight:bold");
      if (st.italic) parts.push("font-style:italic");
      const deco = [];
      if (st.underline) deco.push("underline");
      if (st.strike) deco.push("line-through");
      if (deco.length > 0) parts.push("text-decoration:" + deco.join(" "));
      if (st.size !== null && Number.isFinite(st.size) && st.size >= 2 && st.size <= 8192) parts.push("font-size:" + st.size / 2 + "pt");
      if (st.fontIdx !== null) {
        const name = fonts.get(st.fontIdx);
        if (name && FONT_NAME_RE.test(name)) parts.push('font-family:"' + name.replace(/"/g, "") + '"');
      }
      const color = st.colorIdx !== null ? colors[st.colorIdx] : null;
      if (color) parts.push("color:#" + color);
      const highlight = st.highlightIdx !== null ? colors[st.highlightIdx] : null;
      if (highlight) parts.push("background-color:#" + highlight);
      if (st.sup) parts.push("vertical-align:super");
      else if (st.sub) parts.push("vertical-align:sub");
      return parts.join(";");
    }

    function flushRun() {
      if (runText === "") return;
      const html = runStyle ? `<span style="${escapeAttr(runStyle)}">${escapeText(runText)}</span>` : escapeText(runText);
      if (paraOpen) paraParts.push(html);
      else emit(html);
      runText = "";
      runStyle = "";
    }

    function closePara() {
      flushRun();
      if (!paraOpen) return;
      const align = paraAlign ? ` style="text-align:${paraAlign}"` : "";
      emit("<p" + align + ">" + paraParts.join("") + "</p>");
      paraOpen = false;
      paraAlign = null;
      paraParts = [];
    }

    function ensureTd() {
      if (tdOpen) return;
      emit("<td>");
      tdOpen = true;
    }

    function closeTd() {
      closePara();
      if (!tdOpen) return;
      emit("</td>");
      tdOpen = false;
    }

    function startRow() {
      if (trOpen) endRow();
      emit("<tr>");
      trOpen = true;
      tdOpen = false;
    }

    function endRow() {
      closeTd();
      if (!trOpen) return;
      emit("</tr>");
      trOpen = false;
    }

    function endTable() {
      if (trOpen) endRow();
      if (!inTable) return;
      emit("</table>");
      inTable = false;
    }

    function startTableRow() {
      closePara();
      if (!inTable) {
        emit("<table>");
        inTable = true;
      }
      if (trOpen) endRow();
      startRow();
    }

    function ensurePara(st) {
      if (paraOpen && st.align !== paraAlign) closePara();
      if (paraOpen) return;
      if (inTable) {
        if (!trOpen) endTable();
        else ensureTd();
      }
      paraOpen = true;
      paraAlign = st.align;
      paraParts = [];
    }

    function appendText(text, st) {
      if (!text || st.skip || st.hidden) return;
      ensurePara(st);
      const style = styleOf(st);
      if (style !== runStyle) {
        flushRun();
        runStyle = style;
      }
      runText += text;
      hasVisibleContent = true;
    }

    function lineBreak(st) {
      if (st.skip || st.hidden) return;
      ensurePara(st);
      flushRun();
      paraParts.push("<br>");
      runStyle = styleOf(st);
    }

    function flushFontBytes() {
      if (pendingFontBytes.length === 0) return;
      const st = top();
      const text = decodeBytes(pendingFontBytes, codePage);
      pendingFontBytes = [];
      if (!st.skip && st.dest === "fonttbl") st.fontName += text;
    }

    function flushBytes() {
      flushFontBytes();
      if (pendingBytes.length === 0) return;
      const text = decodeBytes(pendingBytes, codePage);
      pendingBytes = [];
      appendText(text, top());
    }

    function literalChar(ch, st) {
      if (st.skip) return;
      if (st.pendingSkip > 0) {
        st.pendingSkip -= 1;
        return;
      }
      appendText(ch, st);
    }

    function fontTableText(ch, st) {
      if (st.skip) return;
      if (st.pendingSkip > 0) {
        st.pendingSkip -= 1;
        return;
      }
      if (ch === ";") {
        const name = st.fontName.trim();
        if (st.fontNum !== null && name) fonts.set(st.fontNum, name);
        st.fontNum = null;
        st.fontName = "";
        return;
      }
      st.fontName += ch;
    }

    function colorTableText(ch, st) {
      if (st.skip || ch !== ";") return;
      if (st.hasColor) {
        const hex = [st.r, st.g, st.b].map((v) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, "0")).join("").toUpperCase();
        colors.push(hex);
      } else {
        colors.push(null);
      }
      st.r = 0;
      st.g = 0;
      st.b = 0;
      st.hasColor = false;
    }

    function resetPlain(st) {
      st.bold = false;
      st.italic = false;
      st.underline = false;
      st.strike = false;
      st.sup = false;
      st.sub = false;
      st.size = null;
      st.fontIdx = null;
      st.colorIdx = null;
      st.highlightIdx = null;
      st.hidden = false;
    }

    function onOff(param) {
      return param === null ? true : param !== 0;
    }

    function handleWord(word, param, st) {
      switch (word) {
        case "fonttbl":
          st.dest = "fonttbl";
          st.fontNum = null;
          st.fontName = "";
          return;
        case "colortbl":
          st.dest = "colortbl";
          st.r = 0;
          st.g = 0;
          st.b = 0;
          st.hasColor = false;
          return;
        case "ansicpg":
          if (Number.isInteger(param) && param > 0) codePage = param;
          return;
        case "mac":
          codePage = 10000;
          return;
        case "pc":
          codePage = 437;
          return;
        case "pca":
          codePage = 850;
          return;
        case "uc":
          st.uc = Math.max(0, Math.min(255, param ?? 1));
          return;
        case "u": {
          flushBytes();
          const code = param === null ? -1 : param < 0 ? param + 65536 : param;
          if (code >= 0 && code <= 65535) appendText(String.fromCharCode(code), st);
          st.pendingSkip = st.uc;
          return;
        }
        case "b":
          st.bold = onOff(param);
          return;
        case "i":
          st.italic = onOff(param);
          return;
        case "ul":
        case "uldb":
        case "uld":
        case "ulw":
        case "ulth":
        case "uldash":
        case "uldashd":
        case "uldashdd":
        case "ulwave":
        case "ulhwave":
        case "ululdbwave":
          st.underline = onOff(param);
          return;
        case "ulnone":
          st.underline = false;
          return;
        case "strike":
          st.strike = onOff(param);
          return;
        case "super":
          if (onOff(param)) {
            st.sup = true;
            st.sub = false;
          } else {
            st.sup = false;
          }
          return;
        case "sub":
          if (onOff(param)) {
            st.sub = true;
            st.sup = false;
          } else {
            st.sub = false;
          }
          return;
        case "nosupersub":
          st.sup = false;
          st.sub = false;
          return;
        case "fs":
          st.size = param !== null && param >= 2 && param <= 8192 ? param : null;
          return;
        case "f":
          st.fontIdx = param !== null && param >= 0 ? param : null;
          return;
        case "cf":
          st.colorIdx = param !== null && param >= 0 ? param : null;
          return;
        case "highlight":
        case "cb":
        case "chcbpat":
          st.highlightIdx = param !== null && param >= 0 ? param : null;
          return;
        case "v":
          st.hidden = onOff(param);
          return;
        case "plain":
          resetPlain(st);
          return;
        case "pard":
          if (paraOpen) closePara();
          st.align = null;
          return;
        case "ql":
          st.align = "left";
          return;
        case "qc":
          st.align = "center";
          return;
        case "qr":
          st.align = "right";
          return;
        case "qj":
          st.align = "justify";
          return;
        case "par":
        case "sect":
        case "page":
          closePara();
          return;
        case "line":
          lineBreak(st);
          return;
        case "tab":
          literalChar("\t", st);
          return;
        case "trowd":
          startTableRow();
          return;
        case "cell":
          if (inTable) {
            closePara();
            ensureTd();
            closeTd();
          }
          return;
        case "row":
          if (inTable) endRow();
          return;
        case "emdash":
          literalChar("\u2014", st);
          return;
        case "endash":
          literalChar("\u2013", st);
          return;
        case "lquote":
          literalChar("\u2018", st);
          return;
        case "rquote":
          literalChar("\u2019", st);
          return;
        case "ldblquote":
          literalChar("\u201c", st);
          return;
        case "rdblquote":
          literalChar("\u201d", st);
          return;
        case "bullet":
          literalChar("\u2022", st);
          return;
        case "fldrslt":
          return;
        case "rtf":
        case "ansi":
        case "deff":
        case "deflang":
        case "deflangfe":
        case "adeflang":
        case "loch":
        case "hich":
        case "dbch":
        case "ltrch":
        case "rtlch":
        case "lang":
        case "noproof":
        case "intbl":
          if (inTable && !trOpen) startRow();
          return;
        case "nestcell":
        case "nestrow":
        case "lastrow":
        case "trgaph":
        case "li":
        case "ri":
        case "fi":
        case "sb":
        case "sa":
        case "sl":
        case "slmult":
        case "widctlpar":
        case "nowidctlpar":
        case "keepn":
        case "keep":
        case "outlinelevel":
        case "s":
        case "fcharset":
        case "fprq":
        case "fnil":
        case "froman":
        case "fswiss":
        case "fmodern":
        case "fscript":
        case "fdecor":
        case "ftech":
        case "fbidi":
        case "af":
        case "red":
        case "green":
        case "blue":
          return;
        default:
          if (SKIP_DESTS.has(word)) {
            st.skip = true;
            return;
          }
          if (word.startsWith("ul")) {
            st.underline = onOff(param);
            return;
          }
          return;
      }
    }

    function handleFontTblWord(word, param, st) {
      if (word === "f") {
        st.fontNum = param !== null && param >= 0 ? param : null;
      } else if (word === "uc") {
        st.uc = Math.max(0, Math.min(255, param ?? 1));
      } else if (word === "u") {
        const code = param === null ? -1 : param < 0 ? param + 65536 : param;
        if (code >= 0 && code <= 65535) st.fontName += String.fromCharCode(code);
        st.pendingSkip = st.uc;
      } else if (word === "ansicpg" && Number.isInteger(param) && param > 0) {
        codePage = param;
      }
    }

    function handleColorTblWord(word, param, st) {
      if (param === null) return;
      if (word === "red") {
        st.r = param;
        st.hasColor = true;
      } else if (word === "green") {
        st.g = param;
        st.hasColor = true;
      } else if (word === "blue") {
        st.b = param;
        st.hasColor = true;
      }
    }

    let i = 0;
    const n = rtf.length;
    while (i < n && !overflow) {
      const ch = rtf[i];
      if (ch === "{") {
        flushBytes();
        groups += 1;
        if (groups > LIMITS.MAX_GROUPS || stack.length > LIMITS.MAX_DEPTH) return "";
        stack.push({ ...top() });
        i += 1;
        continue;
      }
      if (ch === "}") {
        flushBytes();
        if (stack.length > 1) stack.pop();
        i += 1;
        continue;
      }
      if (ch === "\\") {
        if (i + 1 >= n) break;
        const next = rtf[i + 1];
        if (next === "'") {
          const hex = rtf.slice(i + 2, i + 4);
          i += 4;
          if (!HEX2.test(hex)) continue;
          const byte = Number.parseInt(hex, 16);
          const st = top();
          if (st.skip || st.dest === "colortbl") continue;
          if (st.dest === "fonttbl") {
            if (st.pendingSkip > 0) {
              st.pendingSkip -= 1;
              continue;
            }
            pendingFontBytes.push(byte);
            continue;
          }
          if (st.pendingSkip > 0) {
            st.pendingSkip -= 1;
            continue;
          }
          pendingBytes.push(byte);
          continue;
        }
        flushBytes();
        const st = top();
        if (next === "\\" || next === "{" || next === "}") {
          literalChar(next, st);
          i += 2;
          continue;
        }
        if (next === "*") {
          st.skip = true;
          i += 2;
          continue;
        }
        if (next === "~") {
          literalChar("\u00a0", st);
          i += 2;
          continue;
        }
        if (next === "_") {
          literalChar("\u2011", st);
          i += 2;
          continue;
        }
        if (next === "-") {
          i += 2;
          continue;
        }
        if (next === ":" || next === "|") {
          i += 2;
          continue;
        }
        if (/[A-Za-z]/.test(next)) {
          let start = i + 1;
          i += 1;
          while (i < n && /[A-Za-z]/.test(rtf[i])) i += 1;
          const word = rtf.slice(start, i).toLowerCase();
          let sign = 1;
          if (rtf[i] === "-") {
            sign = -1;
            i += 1;
          }
          const numStart = i;
          while (i < n && rtf[i] >= "0" && rtf[i] <= "9") i += 1;
          const param = i > numStart ? sign * Number(rtf.slice(numStart, i)) : null;
          if (rtf[i] === " ") i += 1;
          if (word === "bin") {
            if (param !== null && param > 0) i = Math.min(n, i + param);
            continue;
          }
          if (st.skip) continue;
          if (st.dest === "fonttbl") {
            handleFontTblWord(word, param, st);
            continue;
          }
          if (st.dest === "colortbl") {
            handleColorTblWord(word, param, st);
            continue;
          }
          handleWord(word, param, st);
          continue;
        }
        i += 2;
        continue;
      }
      if (ch === "\r" || ch === "\n") {
        i += 1;
        continue;
      }
      flushBytes();
      const st = top();
      if (st.skip) {
        i += 1;
        continue;
      }
      if (st.dest === "fonttbl") {
        fontTableText(ch, st);
        i += 1;
        continue;
      }
      if (st.dest === "colortbl") {
        colorTableText(ch, st);
        i += 1;
        continue;
      }
      literalChar(ch, st);
      i += 1;
    }

    flushBytes();
    if (overflow || !hasVisibleContent) return "";
    closePara();
    if (inTable) endTable();
    return out.join("");
  }

  host.__CONSORSOFFICE_DOC_RTF__ = { rtfToHtml, LIMITS };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
