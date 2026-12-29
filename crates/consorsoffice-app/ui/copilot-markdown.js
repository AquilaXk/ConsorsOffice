// 참조 구현:
// 1. microsoft/FreeHand (MIT License, Copyright (c) Microsoft Corporation),
//    커밋 67a968330f376e5b3791e2778caf27cd908c5781, src/freehand/web/md.js:849-862 (백틱·\| 인식 표 셀 분리기).
// 2. vercel/streamdown (`packages/remend`, Apache-2.0 License, Copyright (c) Vercel Inc., see THIRD_PARTY_NOTICES.md),
//    커밋 6058d2a20d5d2297a388a01a176c07e7f5bc43e2, packages/remend/src/{index,inline-code-handler,emphasis-handlers,link-image-handler}.ts
//    (스트리밍 중 미완성 인라인 코드·강조·취소선·링크·이미지·코드 펜스 자동 마감).
//
// CommonMark/GFM 스트리밍 버퍼(`copilot-stream.js`)와 짝을 이루는 안전 DOM 마크다운 렌더러.
// innerHTML/outerHTML/insertAdjacentHTML을 일절 쓰지 않고 허용된 DOM 요소와 검증된 URL만 생성한다.

(function (host) {
  "use strict";

  const MAX_MD_CHARS = 65536;
  const MAX_MD_LINES = 2048;
  const MAX_TABLE_COLS = 32;
  const MAX_HEAL_PASSES = 32;
  const MAX_LINK_DEST_SCAN = 2048;

  const isAsciiWs = (ch) => ch === " " || ch === "\t" || ch === "\n" || ch === "\r";
  const isAsciiAlnum = (ch) => {
    if (!ch) return false;
    const c = ch.charCodeAt(0);
    return (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
  };
  const isEscapedAt = (text, idx) => {
    let bs = 0;
    for (let k = idx - 1; k >= 0 && text[k] === "\\"; k -= 1) bs += 1;
    return (bs & 1) === 1;
  };

  function scanTrailingFenceState(text) {
    const len = text.length;
    let inFence = false;
    let fenceChar = "";
    let fenceLen = 0;
    let blockStart = 0;
    let i = 0;
    while (i < len) {
      let lineEnd = text.indexOf("\n", i);
      if (lineEnd < 0) lineEnd = len;
      const line = text.slice(i, lineEnd);
      const trimmed = line.trim();
      const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
      if (inFence) {
        if (fenceMatch && fenceMatch[1][0] === fenceChar && fenceMatch[1].length >= fenceLen && trimmed.slice(fenceMatch[1].length).trim() === "") {
          inFence = false;
          blockStart = lineEnd < len ? lineEnd + 1 : len;
        }
      } else if (fenceMatch) {
        inFence = true;
        fenceChar = fenceMatch[1][0];
        fenceLen = fenceMatch[1].length;
      } else if (!trimmed) {
        blockStart = lineEnd < len ? lineEnd + 1 : len;
      }
      i = lineEnd + 1;
    }
    return { inFence, fenceChar, fenceLen, blockStart };
  }

  function findOpenInlineCodeSpan(text, from) {
    let open = null;
    let i = from;
    const len = text.length;
    while (i < len) {
      if (text[i] === "\\" && !open) {
        i += 2;
        continue;
      }
      if (text[i] !== "`") {
        i += 1;
        continue;
      }
      let run = 0;
      while (i + run < len && text[i + run] === "`") run += 1;
      if (!open) {
        open = { start: i, runLength: run };
      } else if (run === open.runLength) {
        open = null;
      }
      i += run;
    }
    return open;
  }

  function healIncompleteInlineCode(text, blockStart) {
    const span = findOpenInlineCodeSpan(text, blockStart);
    if (!span) return text;
    let end = text.length;
    while (end > span.start && isAsciiWs(text[end - 1])) end -= 1;
    const content = text.slice(span.start + span.runLength, end);
    if (!content || /^[\s*_~`]+$/.test(content)) return text;
    let trailingRun = 0;
    for (let k = end - 1; k >= span.start + span.runLength && text[k] === "`"; k -= 1) trailingRun += 1;
    if (trailingRun >= span.runLength) return text;
    const runStart = end - trailingRun;
    const lineStart = text.lastIndexOf("\n", runStart - 1) + 1;
    const opensFence = trailingRun > 0 && span.runLength >= 3 && text.slice(lineStart, runStart).trim() === "";
    const closer = opensFence ? " " + "`".repeat(span.runLength) : "`".repeat(span.runLength - trailingRun);
    return text.slice(0, end) + closer + text.slice(end);
  }

  function buildInlineCodeMask(text, from) {
    const len = text.length;
    const mask = new Uint8Array(Math.max(0, len - from));
    let i = from;
    while (i < len) {
      if (text[i] === "\\") {
        i += 2;
        continue;
      }
      if (text[i] !== "`") {
        i += 1;
        continue;
      }
      let run = 0;
      while (i + run < len && text[i + run] === "`") run += 1;
      let closeAt = -1;
      let j = i + run;
      while (j < len) {
        if (text[j] !== "`") {
          j += 1;
          continue;
        }
        let closeRun = 0;
        while (j + closeRun < len && text[j + closeRun] === "`") closeRun += 1;
        if (closeRun === run) {
          closeAt = j + closeRun;
          break;
        }
        j += closeRun;
      }
      if (closeAt > 0) {
        mask.fill(1, i - from, closeAt - from);
        i = closeAt;
      } else {
        i += run;
      }
    }
    return mask;
  }

  function findLinkClosePos(text, openParen) {
    const limit = Math.min(text.length, openParen + 1 + MAX_LINK_DEST_SCAN);
    let depth = 0;
    let i = openParen + 1;
    while (i < limit && isAsciiWs(text[i])) i += 1;
    while (i < limit) {
      const ch = text[i];
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === "\n") return -2;
      if (ch === "(") depth += 1;
      else if (ch === ")") {
        if (depth === 0) return i;
        depth -= 1;
      }
      i += 1;
    }
    return limit === text.length ? -1 : -2;
  }

  function healIncompleteLinks(text, blockStart) {
    let cur = text;
    for (let pass = 0; pass < MAX_HEAL_PASSES; pass += 1) {
      const mask = buildInlineCodeMask(cur, blockStart);
      const inCode = (idx) => idx >= blockStart && mask[idx - blockStart] === 1;
      let next = cur;

      // 1. Incomplete URL part: `[label](partial` or `![alt](partial`
      const lastJoin = cur.lastIndexOf("](");
      if (lastJoin >= blockStart && !inCode(lastJoin) && !isEscapedAt(cur, lastJoin)) {
        const closePos = findLinkClosePos(cur, lastJoin + 1);
        if (closePos === -1) {
          let openBracket = -1;
          let depth = 0;
          for (let k = lastJoin - 1; k >= blockStart; k -= 1) {
            if (inCode(k) || isEscapedAt(cur, k)) continue;
            if (cur[k] === "]") depth += 1;
            else if (cur[k] === "[") {
              if (depth === 0) {
                openBracket = k;
                break;
              }
              depth -= 1;
            }
          }
          if (openBracket >= blockStart) {
            const isImage = openBracket > 0 && cur[openBracket - 1] === "!" && !isEscapedAt(cur, openBracket - 1);
            if (isImage) {
              next = cur.slice(0, openBracket - 1);
            } else {
              const label = cur.slice(openBracket + 1, lastJoin);
              next = cur.slice(0, openBracket) + label;
            }
          }
        }
      }

      // 2. Incomplete trailing image syntax `![partial` without `]`
      if (next === cur) {
        const imgAt = cur.lastIndexOf("![");
        if (imgAt >= blockStart && !inCode(imgAt) && !isEscapedAt(cur, imgAt)) {
          const rest = cur.slice(imgAt + 2);
          if (!rest.includes("]") && !rest.includes("\n")) {
            next = cur.slice(0, imgAt);
          }
        }
      }

      if (next === cur) break;
      cur = next;
    }
    return cur;
  }

  function healIncompleteEmphasis(text, blockStart) {
    let insertAt = text.length;
    while (insertAt > blockStart && isAsciiWs(text[insertAt - 1])) insertAt -= 1;
    if (insertAt > blockStart && text[insertAt - 1] === "\\" && !isEscapedAt(text, insertAt - 1)) insertAt -= 1;
    if (insertAt <= blockStart) return text;

    const lineStart = Math.max(blockStart, text.lastIndexOf("\n", insertAt - 1) + 1);
    const mask = buildInlineCodeMask(text, lineStart);
    const stack = [];
    let i = lineStart;

    while (i < insertAt) {
      if (mask[i - lineStart] === 1) {
        i += 1;
        continue;
      }
      const ch = text[i];
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === "~" && text[i + 1] === "~") {
        const prevTop = stack.lastIndexOf("~~");
        if (prevTop >= 0) {
          stack.splice(prevTop, 1);
        } else {
          const after = text[i + 2] || "";
          if (after && !isAsciiWs(after)) stack.push("~~");
        }
        i += 2;
        continue;
      }
      if (ch === "*") {
        let run = 0;
        while (i + run < insertAt && text[i + run] === "*") run += 1;
        if (run > 3) {
          i += run;
          continue;
        }
        const token = "*".repeat(run);
        const before = i > lineStart ? text[i - 1] : "";
        const after = i + run < insertAt ? text[i + run] : "";
        // Skip unordered list bullet `* item` at start of line.
        const isListBullet = run === 1 && text.slice(lineStart, i).trim() === "" && isAsciiWs(after);
        // Skip ASCII intra-word multiplication/glob like `2*3`, `hello*world`, `2**3`.
        const isIntraWord = isAsciiAlnum(before) && isAsciiAlnum(after);
        // Skip literal math/punctuation like `(+, -, *, /)`.
        const isLiteralSymbol = (before === "" || isAsciiWs(before)) && (after === "" || isAsciiWs(after) || after === "," || after === ";");

        const prevIdx = stack.lastIndexOf(token);
        if (prevIdx >= 0 && before && !isAsciiWs(before)) {
          stack.splice(prevIdx, 1);
        } else if (run === 1 && stack.lastIndexOf("***") >= 0 && before && !isAsciiWs(before)) {
          stack[stack.lastIndexOf("***")] = "**";
        } else if (run === 2 && stack.lastIndexOf("***") >= 0 && before && !isAsciiWs(before)) {
          stack[stack.lastIndexOf("***")] = "*";
        } else if (!isListBullet && !isIntraWord && !isLiteralSymbol && after && !isAsciiWs(after)) {
          stack.push(token);
        }
        i += run;
        continue;
      }
      i += 1;
    }

    if (stack.length === 0) return text;
    // Do not close if the tail consists only of markers/whitespace with no actual content.
    const lineContent = text.slice(lineStart, insertAt).replace(/[*~`\s]+/g, "");
    if (!lineContent) return text;
    const closers = stack.slice().reverse().join("");
    return text.slice(0, insertAt) + closers + text.slice(insertAt);
  }

  /**
   * 스트리밍 중인 미완성 마크다운(코드 펜스·인라인 코드·링크/이미지·굵게/기울임/취소선)을
   * 안전 상한 안에서 임시 마감해 원시 기호 깜빡임 없이 렌더링한다.
   */
  function remendMarkdown(rawText) {
    if (typeof rawText !== "string" || !rawText) return String(rawText ?? "");
    const clipped = rawText.slice(0, MAX_MD_CHARS);
    const trimmed = clipped.endsWith(" ") && !clipped.endsWith("  ") ? clipped.slice(0, -1) : clipped;
    if (!trimmed) return trimmed;

    const fence = scanTrailingFenceState(trimmed);
    if (fence.inFence) {
      const fenceClose = "\n" + fence.fenceChar.repeat(fence.fenceLen);
      return trimmed + fenceClose;
    }

    const trailingBackslash = trimmed.endsWith("\\") && !isEscapedAt(trimmed, trimmed.length - 1);
    const working = trailingBackslash ? trimmed.slice(0, -1) : trimmed;
    if (!working) return trimmed;

    let out = working;
    out = healIncompleteLinks(out, fence.blockStart);
    out = healIncompleteInlineCode(out, fence.blockStart);
    out = healIncompleteEmphasis(out, fence.blockStart);
    if (out.endsWith(" ") && !out.endsWith("  ")) out = out.slice(0, -1);
    return out;
  }

  function isSafeMarkdownUrl(raw) {
    if (typeof raw !== "string") return false;
    const str = raw.trim();
    if (!str || str.length > 2048) return false;
    for (let i = 0; i < str.length; i += 1) {
      const code = str.charCodeAt(i);
      if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return false;
    }
    if (str.startsWith("//") || str.startsWith("\\\\")) return false;
    const lower = str.toLowerCase();
    return (
      lower.startsWith("https://")
      || lower.startsWith("http://")
      || lower.startsWith("mailto:")
    );
  }

  function parseCitationMatch(match) {
    if (match[1] !== undefined) {
      const page = Number.parseInt(match[1], 10);
      if (Number.isInteger(page) && page >= 1) {
        return { kind: "pdf_page", module: "PDF", page, label: match[0] };
      }
      return null;
    }
    if (match[2] !== undefined) {
      const n = Number.parseInt(match[2], 10);
      if (Number.isInteger(n) && n >= 1) {
        return { kind: "doc_paragraph", module: "DOC", paragraphIndex: n - 1, label: match[0] };
      }
      return null;
    }
    if (match[3] !== undefined) {
      const n = Number.parseInt(match[3], 10);
      if (Number.isInteger(n) && n >= 1) {
        return { kind: "doc_table", module: "DOC", tableIndex: n - 1, label: match[0] };
      }
      return null;
    }
    if (match[4] !== undefined) {
      const n = Number.parseInt(match[4], 10);
      if (Number.isInteger(n) && n >= 1) {
        return { kind: "slide", module: "SLIDE", slideIndex: n - 1, label: match[0] };
      }
      return null;
    }
    if (match[5] !== undefined && match[6] !== undefined) {
      const rawSheet = match[5];
      const sheet = rawSheet.startsWith("'") && rawSheet.endsWith("'")
        ? rawSheet.slice(1, -1).replace(/''/g, "'")
        : rawSheet;
      const range = match[6].toUpperCase();
      return { kind: "sheet_range", module: "SHEET", sheet, range, label: match[0] };
    }
    return null;
  }

  function appendTextWithPageChips(document, parent, text, options) {
    if (!text) return;
    const onCiteClick = typeof options?.onCiteClick === "function" ? options.onCiteClick : null;
    const onPageJump = typeof options?.onPageJump === "function" ? options.onPageJump : null;
    if (!onCiteClick && !onPageJump) {
      parent.appendChild(document.createTextNode(text));
      return;
    }
    const citeRe = onCiteClick
      ? /\[(\d{1,5})\s*쪽\]|\[문단\s*(\d{1,6})\]|\[표\s*(\d{1,4})\]|\[슬라이드\s*(\d{1,4})\]|(?<![A-Za-z0-9_:/])('(?:[^'\n]{1,64})'|[A-Za-z가-힣_][A-Za-z0-9가-힣_-]{0,31})!(\$?[A-Za-z]{1,3}\$?\d{1,7}(?::\$?[A-Za-z]{1,3}\$?\d{1,7})?)\b/g
      : /\[(\d{1,5})\s*쪽\]/g;
    let lastIdx = 0;
    let match;
    while ((match = citeRe.exec(text)) !== null) {
      if (match.index > lastIdx) {
        parent.appendChild(document.createTextNode(text.slice(lastIdx, match.index)));
      }
      const target = parseCitationMatch(match);
      if (target) {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = target.kind === "pdf_page" ? "eo-copilot-page-chip eo-copilot-cite-chip" : "eo-copilot-cite-chip";
        chip.dataset.citeKind = target.kind;
        chip.dataset.citeTarget = target.label;
        if (target.kind === "pdf_page") chip.dataset.pdfPage = String(target.page);
        else if (target.kind === "doc_paragraph") chip.dataset.paragraphIndex = String(target.paragraphIndex);
        else if (target.kind === "doc_table") chip.dataset.tableIndex = String(target.tableIndex);
        else if (target.kind === "slide") chip.dataset.slideIndex = String(target.slideIndex);
        else if (target.kind === "sheet_range") {
          chip.dataset.sheet = target.sheet;
          chip.dataset.range = target.range;
        }
        chip.textContent = match[0];
        chip.addEventListener("click", () => {
          if (onCiteClick) onCiteClick(target);
          else if (target.kind === "pdf_page" && onPageJump) onPageJump(target.page);
        });
        parent.appendChild(chip);
      } else {
        parent.appendChild(document.createTextNode(match[0]));
      }
      lastIdx = match.index + match[0].length;
    }
    if (lastIdx < text.length) {
      parent.appendChild(document.createTextNode(text.slice(lastIdx)));
    }
  }

  function appendInlineMarkdown(document, parent, rawText, options, depth = 0) {
    const text = String(rawText ?? "");
    if (!text) return;
    if (depth > 6) {
      appendTextWithPageChips(document, parent, text, options);
      return;
    }
    // Single-pass token regex for inline code, links, bold+italic, bold, strike, and italic.
    const tokenRe = /`([^`\n]+)`|\[([^\]\n]{1,400})\]\(([^)\s\n]{1,2048})\)|\*\*\*([\s\S]+?)\*\*\*|\*\*([\s\S]+?)\*\*(?!\*(?:$|\s|[.,;:!?)]))|~~([\s\S]+?)~~|\*(?!\s)([^*\n]+?)(?<!\s)\*/g;
    let last = 0;
    let m;
    while ((m = tokenRe.exec(text)) !== null) {
      if (m.index > last) {
        appendTextWithPageChips(document, parent, text.slice(last, m.index), options);
      }
      if (m[1] !== undefined) {
        const code = document.createElement("code");
        code.className = "eo-copilot-md-inline-code";
        code.textContent = m[1];
        parent.appendChild(code);
      } else if (m[2] !== undefined && m[3] !== undefined) {
        if (isSafeMarkdownUrl(m[3])) {
          const a = document.createElement("a");
          a.className = "eo-copilot-md-link";
          a.setAttribute("href", m[3].trim());
          a.setAttribute("target", "_blank");
          a.setAttribute("rel", "noopener noreferrer");
          appendInlineMarkdown(document, a, m[2], options, depth + 1);
          parent.appendChild(a);
        } else {
          appendTextWithPageChips(document, parent, m[2] + " (" + m[3] + ")", options);
        }
      } else if (m[4] !== undefined) {
        const strong = document.createElement("strong");
        const em = document.createElement("em");
        appendInlineMarkdown(document, em, m[4], options, depth + 1);
        strong.appendChild(em);
        parent.appendChild(strong);
      } else if (m[5] !== undefined) {
        const strong = document.createElement("strong");
        appendInlineMarkdown(document, strong, m[5], options, depth + 1);
        parent.appendChild(strong);
      } else if (m[6] !== undefined) {
        const del = document.createElement("del");
        appendInlineMarkdown(document, del, m[6], options, depth + 1);
        parent.appendChild(del);
      } else if (m[7] !== undefined) {
        const em = document.createElement("em");
        appendInlineMarkdown(document, em, m[7], options, depth + 1);
        parent.appendChild(em);
      }
      last = m.index + m[0].length;
    }
    if (last < text.length) {
      appendTextWithPageChips(document, parent, text.slice(last), options);
    }
  }

  function splitPipeRow(line) {
    let text = String(line ?? "").trim();
    if (text.startsWith("|")) text = text.slice(1);
    if (text.endsWith("|") && !text.endsWith("\\|")) text = text.slice(0, -1);
    const out = [];
    let cell = "";
    let inCode = false;
    for (let at = 0; at < text.length; at += 1) {
      const ch = text[at];
      if (ch === "`") {
        inCode = !inCode;
        cell += ch;
        continue;
      }
      if (ch !== "|") {
        cell += ch;
        continue;
      }
      if (cell.endsWith("\\")) {
        cell = cell.slice(0, -1) + "|";
        continue;
      }
      if (inCode) {
        cell += ch;
        continue;
      }
      out.push(cell.trim());
      cell = "";
      if (out.length >= MAX_TABLE_COLS) return out;
    }
    if (out.length < MAX_TABLE_COLS) out.push(cell.trim());
    return out;
  }

  function isTableSeparatorLine(line) {
    const trimmed = line.trim();
    if (!trimmed.includes("|") || !trimmed.includes("-")) return false;
    const cells = splitPipeRow(trimmed);
    return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c));
  }

  function buildCodeBlockNode(document, lang, codeText, options) {
    const wrap = document.createElement("div");
    wrap.className = "eo-copilot-code-block";

    const head = document.createElement("div");
    head.className = "eo-copilot-code-head";

    const langEl = document.createElement("span");
    langEl.className = "eo-copilot-code-lang";
    langEl.textContent = lang || "코드";
    head.appendChild(langEl);

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "eo-copilot-code-copy";
    copyBtn.setAttribute("aria-label", "코드 복사");
    copyBtn.title = "복사";

    const iconHost = document.createElement("span");
    iconHost.className = "eo-copilot-code-copy-icon";
    iconHost.setAttribute("aria-hidden", "true");
    if (host.__CONSORSOFFICE_ICONS__?.setIcon) {
      host.__CONSORSOFFICE_ICONS__.setIcon(document, iconHost, "copy");
    }
    const labelEl = document.createElement("span");
    labelEl.className = "eo-copilot-code-copy-label";
    labelEl.textContent = "복사";
    copyBtn.appendChild(iconHost);
    copyBtn.appendChild(labelEl);

    let resetTimer = null;
    copyBtn.addEventListener("click", () => {
      const clipboard = document.defaultView?.navigator?.clipboard;
      if (!clipboard || typeof clipboard.writeText !== "function") {
        options?.onNotify?.("복사하지 못했습니다");
        return;
      }
      Promise.resolve(clipboard.writeText(codeText)).then(
        () => {
          labelEl.textContent = "복사됨";
          copyBtn.dataset.copied = "true";
          options?.onNotify?.("복사했습니다");
          if (resetTimer) clearTimeout(resetTimer);
          resetTimer = setTimeout(() => {
            labelEl.textContent = "복사";
            delete copyBtn.dataset.copied;
            resetTimer = null;
          }, 1500);
        },
        () => {
          options?.onNotify?.("복사하지 못했습니다");
        },
      );
    });
    head.appendChild(copyBtn);
    wrap.appendChild(head);

    const pre = document.createElement("pre");
    pre.className = "eo-copilot-md-pre";
    const code = document.createElement("code");
    code.className = "eo-copilot-md-code";
    if (lang) code.dataset.lang = lang;
    code.textContent = codeText;
    pre.appendChild(code);
    wrap.appendChild(pre);
    return wrap;
  }

  function buildTableNode(document, headerCells, bodyRows, options) {
    const wrap = document.createElement("div");
    wrap.className = "eo-copilot-md-table-wrap";
    wrap.setAttribute("tabindex", "0");
    wrap.setAttribute("role", "region");
    wrap.setAttribute("aria-label", "코파일럿 표");
    const table = document.createElement("table");
    table.className = "eo-copilot-md-table";
    const thead = document.createElement("thead");
    const headTr = document.createElement("tr");
    for (const cellText of headerCells) {
      const th = document.createElement("th");
      appendInlineMarkdown(document, th, cellText, options);
      headTr.appendChild(th);
    }
    thead.appendChild(headTr);
    table.appendChild(thead);
    if (bodyRows.length > 0) {
      const tbody = document.createElement("tbody");
      for (const row of bodyRows) {
        const tr = document.createElement("tr");
        for (let c = 0; c < headerCells.length; c += 1) {
          const td = document.createElement("td");
          appendInlineMarkdown(document, td, row[c] ?? "", options);
          tr.appendChild(td);
        }
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
    }
    wrap.appendChild(table);
    return wrap;
  }

  function renderMarkdownInto(document, container, rawSource, options = {}) {
    container.replaceChildren();
    const clipped = String(rawSource ?? "").slice(0, MAX_MD_CHARS);
    if (!clipped.trim()) {
      if (clipped) container.textContent = clipped;
      return container;
    }
    if (options.plainTextOnly) {
      container.textContent = clipped;
      return container;
    }

    const source = options.streaming ? remendMarkdown(clipped) : clipped;
    const lines = source.replaceAll("\r\n", "\n").split("\n").slice(0, MAX_MD_LINES);
    let i = 0;
    let paraLines = [];

    const flushParagraph = () => {
      if (paraLines.length === 0) return;
      const p = document.createElement("div");
      p.className = "eo-copilot-md-p";
      for (let idx = 0; idx < paraLines.length; idx += 1) {
        if (idx > 0) p.appendChild(document.createElement("br"));
        appendInlineMarkdown(document, p, paraLines[idx], options);
      }
      container.appendChild(p);
      paraLines = [];
    };

    while (i < lines.length) {
      const line = lines[i];
      const trimmed = line.trim();

      if (!trimmed) {
        flushParagraph();
        i += 1;
        continue;
      }

      // Fenced code block (``` or ~~~, length >= 3, CommonMark closing match)
      const openFence = /^(`{3,}|~{3,})(.*)$/.exec(trimmed);
      if (openFence) {
        flushParagraph();
        const fenceChar = openFence[1][0];
        const fenceLen = openFence[1].length;
        const lang = openFence[2].trim().slice(0, 32);
        i += 1;
        const codeLines = [];
        while (i < lines.length) {
          const curTrim = lines[i].trim();
          const closeFence = /^(`{3,}|~{3,})/.exec(curTrim);
          if (closeFence && closeFence[1][0] === fenceChar && closeFence[1].length >= fenceLen && curTrim.slice(closeFence[1].length).trim() === "") {
            break;
          }
          codeLines.push(lines[i]);
          i += 1;
        }
        if (i < lines.length) i += 1;
        container.appendChild(buildCodeBlockNode(document, lang, codeLines.join("\n"), options));
        continue;
      }

      // Heading (# .. ####)
      const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
      if (headingMatch) {
        flushParagraph();
        const level = Math.min(4, headingMatch[1].length);
        const h = document.createElement("h" + Math.min(6, level + 2));
        h.className = "eo-copilot-md-heading eo-copilot-md-h" + level;
        appendInlineMarkdown(document, h, headingMatch[2], options);
        container.appendChild(h);
        i += 1;
        continue;
      }

      // Pipe table
      if (trimmed.includes("|") && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1])) {
        flushParagraph();
        const headerCells = splitPipeRow(trimmed);
        i += 2;
        const bodyRows = [];
        while (i < lines.length && lines[i].trim().startsWith("|")) {
          bodyRows.push(splitPipeRow(lines[i]));
          i += 1;
        }
        container.appendChild(buildTableNode(document, headerCells, bodyRows, options));
        continue;
      }

      // Blockquote
      if (trimmed.startsWith(">")) {
        flushParagraph();
        const quoteLines = [];
        while (i < lines.length && lines[i].trim().startsWith(">")) {
          quoteLines.push(lines[i].trim().replace(/^>\s?/, ""));
          i += 1;
        }
        const bq = document.createElement("blockquote");
        bq.className = "eo-copilot-md-quote";
        for (let q = 0; q < quoteLines.length; q += 1) {
          if (q > 0) bq.appendChild(document.createElement("br"));
          appendInlineMarkdown(document, bq, quoteLines[q], options);
        }
        container.appendChild(bq);
        continue;
      }

      // Unordered or ordered list
      const ulMatch = /^[-*]\s+(.+)$/.exec(trimmed);
      const olMatch = /^\d+\.\s+(.+)$/.exec(trimmed);
      if (ulMatch || olMatch) {
        flushParagraph();
        const ordered = Boolean(olMatch);
        const listEl = document.createElement(ordered ? "ol" : "ul");
        listEl.className = "eo-copilot-md-list";
        while (i < lines.length) {
          const cur = lines[i].trim();
          const mItem = ordered ? /^\d+\.\s+(.+)$/.exec(cur) : /^[-*]\s+(.+)$/.exec(cur);
          if (!mItem) break;
          const li = document.createElement("li");
          const taskMatch = !ordered ? /^\[([ xX])\]\s+(.+)$/.exec(mItem[1]) : null;
          if (taskMatch) {
            const mark = taskMatch[1].toLowerCase() === "x" ? "☑ " : "☐ ";
            li.appendChild(document.createTextNode(mark));
            appendInlineMarkdown(document, li, taskMatch[2], options);
          } else {
            appendInlineMarkdown(document, li, mItem[1], options);
          }
          listEl.appendChild(li);
          i += 1;
        }
        container.appendChild(listEl);
        continue;
      }

      paraLines.push(line);
      i += 1;
    }

    flushParagraph();
    return container;
  }

  host.__CONSORSOFFICE_COPILOT_MARKDOWN__ = Object.freeze({
    isSafeMarkdownUrl,
    remendMarkdown,
    renderMarkdownInto,
  });
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
