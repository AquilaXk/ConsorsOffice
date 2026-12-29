// 코파일럿 편집 방식(PD-386, PD-491). 기존 내용을 고치는 응답은 미리보기 뒤 수락/모두 수락·아래에 삽입·거절/모두 거절 및 항목별 개별 수락·거절로,
// 새 내용만 더하는 응답은 문서에 초안으로 바로 넣고 유지·되돌리기로 다룬다.
// 이 파일은 그 판정(`classifyEditMode`), 단추 목록, 항목별 상태 전이·인덱스 보정, 아래에 삽입으로의 연산 변환과 실행을 둔다.

(function (host) {
  "use strict";

  const REVIEW = "review";
  const DRAFT = "draft";
  const BULK_OVERWRITE_THRESHOLD = 500;
  const opKind = (op) => String(op?.op || op?.type || op?.kind || "").trim();

  const ALWAYS_DESTRUCTIVE_KINDS = new Set([
    "sheet.delete_sheet",
    "slide.delete",
    "slide.delete_element",
    "base.delete_records",
    "board.delete_node",
    "doc.scrub_pii",
    "pdf.redact_region",
  ]);
  const DESTRUCTIVE_STRUCTURE_ACTIONS = new Set(["delete_rows", "delete_cols"]);
  const DESTRUCTIVE_TABLE_ACTIONS = new Set(["delete_row", "delete_column"]);

  // R2-P0-2: Network / exfiltration spreadsheet formulas and external URL link detectors.
  const FORMULA_SMUGGLING_RE = /(?:\uDB40[\uDC00-\uDC7F]|[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF\u034F\u180E])/g;
  const EXFIL_FORMULA_FN_RE = /(?:^|[^A-Z0-9_])(?:(?:_XLFN|_XLWS)\.)*(?:WEBSERVICE|IMPORTDATA|IMPORTXML|IMPORTHTML|IMPORTFEED|IMPORTRANGE|FILTERXML|RTD|CALL|REGISTER\.ID|DDE)\s*\(/i;
  const DDE_PIPE_FORMULA_RE = /^[=+\-@]\s*(?:'[^'\r\n]{1,64}'|"[^"\r\n]{1,64}"|[A-Za-z0-9_.\\/-]{1,64})\s*\|[^\r\n]{1,512}!/;
  const HYPERLINK_FN_RE = /(?:^|[^A-Z0-9_])(?:(?:_XLFN|_XLWS)\.)*HYPERLINK\s*\(([\s\S]{0,2048})/i;
  const DANGEROUS_SCHEME_RE = /^(?:javascript:|vbscript:|file:|data:|cmd:|\/\/|\\\\)/i;
  const EXTERNAL_SCHEME_RE = /^(?:https?:\/\/|mailto:)/i;
  const EXTERNAL_URL_RE = /\b(?:https?:\/\/|mailto:)/i;
  const HTML_LINK_HREF_RE = /<a\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
  const MD_LINK_RE = /\[[^\]\r\n]{0,200}\]\(\s*(https?:\/\/[^)\s]+|mailto:[^)\s]+)\s*\)/gi;

  function extractFirstFormulaArg(argsPart) {
    let depth = 0;
    let inDq = false;
    for (let i = 0; i < argsPart.length; i += 1) {
      const ch = argsPart[i];
      if (ch === '"') {
        if (inDq && argsPart[i + 1] === '"') {
          i += 1;
          continue;
        }
        inDq = !inDq;
      } else if (!inDq) {
        if (ch === "(") depth += 1;
        else if (ch === ")") {
          if (depth === 0) return argsPart.slice(0, i).trim();
          depth -= 1;
        } else if ((ch === "," || ch === ";") && depth === 0) {
          return argsPart.slice(0, i).trim();
        }
      }
    }
    return argsPart.trim();
  }

  function unquotePureFormulaLiteral(arg) {
    const t = String(arg || "").trim();
    if (t.length < 2 || t[0] !== '"' || t[t.length - 1] !== '"') return null;
    const inner = t.slice(1, -1);
    let out = "";
    for (let i = 0; i < inner.length; i += 1) {
      if (inner[i] === '"') {
        if (inner[i + 1] === '"') {
          out += '"';
          i += 1;
          continue;
        }
        return null;
      }
      out += inner[i];
    }
    return out;
  }

  function isExfiltrationFormula(rawValue, allowedUrls = null) {
    const rawStr = String(rawValue ?? "");
    const text = rawStr.replace(FORMULA_SMUGGLING_RE, "").trim();
    if (!text) return false;
    if (rawStr.length > 8192 || text.length > 8192) return /^[=+\-@]/.test(text);
    if (!/^[=+\-@]/.test(text)) return false;
    if (EXFIL_FORMULA_FN_RE.test(text) || DDE_PIPE_FORMULA_RE.test(text)) return true;
    const hlMatch = HYPERLINK_FN_RE.exec(text);
    if (hlMatch) {
      const firstArg = extractFirstFormulaArg(hlMatch[1] || "");
      const literal = unquotePureFormulaLiteral(firstArg);
      // Any non-literal / dynamic first argument (`=HYPERLINK(A1, ...)`, `&`, CONCAT, TEXTJOIN) is blocked/reviewed.
      if (literal === null) return true;
      const compactUrl = literal.replace(/[\u0000-\u001F\u007F-\u009F\s]+/g, "");
      if (DANGEROUS_SCHEME_RE.test(compactUrl)) return true;
      if (EXTERNAL_SCHEME_RE.test(compactUrl)) {
        if (allowedUrls) {
          const docHtml = host.__CONSORSOFFICE_COPILOT_DOC_HTML__;
          if (docHtml?.isUrlAllowedInContext?.(compactUrl, allowedUrls)) {
            return false;
          }
        }
        return true;
      }
    }
    return false;
  }

  function collectOpTextStrings(op) {
    const out = [];
    if (!op || typeof op !== "object") return out;
    const pushStr = (v) => { if (typeof v === "string" && v) out.push(v); };
    pushStr(op.text);
    pushStr(op.replace);
    pushStr(op.replacement);
    pushStr(op.body);
    pushStr(op.lower);
    pushStr(op.title);
    pushStr(op.notes);
    for (const key of ["blocks", "paragraphs", "bullets", "replacements", "inserts", "elements"]) {
      const arr = op[key];
      if (!Array.isArray(arr)) continue;
      for (const item of arr) {
        if (typeof item === "string") pushStr(item);
        else if (item && typeof item === "object") {
          pushStr(item.text);
          pushStr(item.content);
          if (Array.isArray(item.items)) {
            for (const sub of item.items) pushStr(typeof sub === "string" ? sub : sub?.text);
          }
        }
      }
    }
    return out;
  }

  function findUnattributedExternalLinks(op, allowedUrls, isTainted) {
    const hits = [];
    const docHtml = host.__CONSORSOFFICE_COPILOT_DOC_HTML__;
    for (const text of collectOpTextStrings(op)) {
      if (!EXTERNAL_URL_RE.test(text)) continue;
      const candidates = [];
      HTML_LINK_HREF_RE.lastIndex = 0;
      let m;
      while ((m = HTML_LINK_HREF_RE.exec(text)) !== null) {
        const url = String(m[1] ?? m[2] ?? m[3] ?? "").trim();
        if (EXTERNAL_URL_RE.test(url)) candidates.push(url);
      }
      MD_LINK_RE.lastIndex = 0;
      while ((m = MD_LINK_RE.exec(text)) !== null) {
        const url = String(m[1] || "").trim();
        if (EXTERNAL_URL_RE.test(url)) candidates.push(url);
      }
      for (const url of candidates) {
        if (isTainted) {
          hits.push(url);
        } else if (allowedUrls !== undefined && allowedUrls !== null) {
          const allowed = docHtml?.isUrlAllowedInContext ? docHtml.isUrlAllowedInContext(url, allowedUrls) : false;
          if (!allowed) hits.push(url);
        } else if (/<a\b/i.test(text)) {
          // Unattributed external HTML <a> injected without allowlist still requires review.
          hits.push(url);
        }
      }
    }
    return hits;
  }

  function estimateOpCellCount(op) {
    const kind = opKind(op);
    if (kind === "sheet.write" && Array.isArray(op.cells)) return op.cells.length;
    if ((kind === "sheet.apply_range_formula" || kind === "sheet.normalize_column") && op.range) {
      const box = host.__CONSORSOFFICE_COPILOT_SHEET_OPS__?.parseRangeBox1?.(op.range);
      if (box) return (box.r2 - box.r1 + 1) * (box.c2 - box.c1 + 1);
    }
    return 0;
  }

  /**
   * 파괴적·고위험 변경 여부(interrupt/resume 승인 게이트)를 판정한다 (P1-3).
   * 1) toolRegistry.annotations.destructiveHint === true 또는 삭제 계열 연산(행/열/시트/문단/슬라이드/레코드/노드)
   * 2) 기존 수식(`=` 시작) 셀을 상수 리터럴로 덮어쓰는 연산
   * 3) 대량 덮어쓰기(> 500셀)
   * 4) 외부 MCP 쓰기/미승인 도구 호출
   */
  function requiresDestructiveApproval(operations, liveCtx = {}) {
    const ops = Array.isArray(operations) ? operations : [];
    const registry = liveCtx?.toolRegistry || host.__CONSORSOFFICE_COPILOT_TOOL_REGISTRY__?.getActiveRegistry?.() || null;
    const activeSheet = String(liveCtx?.activeSheet || "");
    const sheetDataStore = liveCtx?.sheetDataStore || null;
    const allowedUrls = liveCtx?.allowedUrls !== undefined ? liveCtx.allowedUrls : null;
    const isTainted = String(liveCtx?.sessionTaint?.integrity || "").toLowerCase() === "untrusted";
    const reasons = [];
    const destructiveOps = [];
    const externalMcpWrites = [];
    const exfilWrites = [];
    let formulaOverwrites = 0;
    let bulkOverwriteCells = 0;

    for (const op of ops) {
      if (!op || typeof op !== "object") continue;
      const kind = opKind(op);
      if (!kind) continue;

      if (kind.startsWith("mcp__")) {
        if (isTainted || op.approvalTier !== "allow" || op.readOnlyHint !== true) {
          externalMcpWrites.push(kind);
          reasons.push(isTainted ? `비신뢰 세션 외부 MCP 호출(${kind})` : `외부 MCP 쓰기 호출(${kind})`);
        }
        continue;
      }

      const regTool = registry?.getTool?.(kind) || null;
      const isStructureDelete = kind === "sheet.structure" && DESTRUCTIVE_STRUCTURE_ACTIONS.has(String(op.action || ""));
      const isTableDelete = kind === "doc.table" && DESTRUCTIVE_TABLE_ACTIONS.has(String(op.action || ""));
      const isParaDelete = kind === "doc.replace_paragraphs"
        && !Array.isArray(op.replacements)
        && ((Array.isArray(op.blocks) && op.blocks.length === 0) || (Array.isArray(op.paragraphs) && op.paragraphs.length === 0));
      const isHintDestructive = Boolean(regTool?.annotations?.destructiveHint)
        && !(kind === "sheet.structure" && (op.action === "freeze" || op.action === "unfreeze" || op.action === "insert_rows" || op.action === "insert_cols"))
        && !(kind === "doc.table" && !DESTRUCTIVE_TABLE_ACTIONS.has(String(op.action || "")));

      if (ALWAYS_DESTRUCTIVE_KINDS.has(kind) || isStructureDelete || isTableDelete || isParaDelete || isHintDestructive) {
        destructiveOps.push(kind);
        reasons.push(`파괴적 작업(${kind})`);
      }

      if (kind === "sheet.write" && Array.isArray(op.cells)) {
        const sh = String(op.sheet || activeSheet || "");
        const store = sheetDataStore?.[sh] || null;
        for (const cell of op.cells) {
          const coord = String(cell?.coord || "").trim().toUpperCase();
          if (!coord) continue;
          const nextRaw = String(cell?.raw ?? cell?.formula ?? cell?.value ?? "");
          if (isExfiltrationFormula(nextRaw, isTainted ? null : allowedUrls)) {
            exfilWrites.push(`${sh || "Sheet"}!${coord}`);
            reasons.push(`외부 네트워크 수식/하이퍼링크(${coord})`);
          }
          if (store) {
            const prev = store[coord];
            if (prev && typeof prev.formula === "string" && prev.formula.startsWith("=") && !nextRaw.startsWith("=")) {
              formulaOverwrites += 1;
            }
          }
        }
      }

      if (kind === "sheet.apply_range_formula" && isExfiltrationFormula(op.formula, isTainted ? null : allowedUrls)) {
        exfilWrites.push(String(op.range || "range"));
        reasons.push(`외부 네트워크 수식(${String(op.range || "범위")})`);
      }

      if (kind === "sheet.set_validation") {
        const candidates = [];
        if (op.min !== undefined && op.min !== null) candidates.push(op.min);
        if (op.max !== undefined && op.max !== null) candidates.push(op.max);
        if (Array.isArray(op.values)) candidates.push(...op.values);
        for (const expr of candidates) {
          if (isExfiltrationFormula(expr, isTainted ? null : allowedUrls)) {
            exfilWrites.push(String(op.range || "validation"));
            reasons.push(`외부 네트워크 유효성 수식(${String(op.range || "범위")})`);
            break;
          }
        }
      }

      const unattributedLinks = findUnattributedExternalLinks(op, allowedUrls, isTainted);
      if (unattributedLinks.length > 0) {
        for (const u of unattributedLinks) exfilWrites.push(u);
        reasons.push(`외부 링크 삽입(${unattributedLinks.length}건)`);
      }

      bulkOverwriteCells += estimateOpCellCount(op);
    }

    const mcpCalls = Array.isArray(liveCtx?.mcpToolCalls) ? liveCtx.mcpToolCalls : [];
    for (const tc of mcpCalls) {
      if (!tc || typeof tc !== "object") continue;
      const name = String(tc.name || "");
      if (!name.startsWith("mcp__")) continue;
      if (isTainted || tc.approvalTier !== "allow" || tc.readOnlyHint !== true) {
        externalMcpWrites.push(name);
        reasons.push(isTainted ? `비신뢰 세션 외부 MCP 호출(${name})` : `외부 MCP 쓰기 호출(${name})`);
      }
    }

    if (formulaOverwrites > 0) {
      reasons.push(`기존 수식 ${formulaOverwrites}셀 상수 덮어쓰기`);
    }
    if (bulkOverwriteCells > BULK_OVERWRITE_THRESHOLD) {
      reasons.push(`대량 셀 쓰기(${bulkOverwriteCells}셀 > ${BULK_OVERWRITE_THRESHOLD}셀)`);
    }

    const required = destructiveOps.length > 0
      || formulaOverwrites > 0
      || bulkOverwriteCells > BULK_OVERWRITE_THRESHOLD
      || externalMcpWrites.length > 0
      || exfilWrites.length > 0;
    return {
      required,
      tier: required ? "destructive" : "standard",
      reasons: [...new Set(reasons)],
      impacts: {
        destructiveOps,
        formulaOverwrites,
        bulkOverwriteCells,
        externalMcpWrites,
        exfilWrites,
      },
    };
  }

  // 원본을 건드리지 않고 새 것만 더하는 연산. 시트 쓰기는 빈 셀에만 쓸 때(아래 `isAdditive`)만 여기에 든다.
  const ADDITIVE_KINDS = Object.freeze({
    DOC: new Set(["doc.append"]),
    HWP: new Set(["doc.append"]),
    SLIDE: new Set(["slide.add", "slide.add_element"]),
    BASE: new Set(["base.add_field", "base.add_records"]),
    BOARD: new Set(["board.add_graph"]),
  });
  // 문단·범위의 글을 바꾸는 연산: 아래에 삽입은 이 연산에서만 보인다.
  const TEXT_REPLACE_KINDS = new Set(["doc.replace_span", "doc.replace_paragraphs"]);
  const INSERT_BELOW_KIND = "doc.insert_below";

  function sheetWriteIsAdditive(op, probe) {
    const cells = Array.isArray(op.cells) ? op.cells : [];
    if (cells.length === 0 || typeof probe?.isCellFilled !== "function") return false;
    return cells.every((cell) => !probe.isCellFilled(op, String(cell?.coord || "")));
  }

  function isAdditive(mod, op, probe) {
    const kind = opKind(op);
    if (mod === "SHEET") return kind === "sheet.write" && sheetWriteIsAdditive(op, probe);
    return ADDITIVE_KINDS[mod]?.has(kind) === true;
  }

  /**
   * `"draft"`: 모든 연산이 새 내용만 더한다(문서에 초안으로 바로 넣는다). `"review"`: 하나라도 기존 내용을 고치면(섞인 응답 포함) 미리보기를 거친다.
   * `probe.isCellFilled(op, coord)`는 시트 쓰기 대상 셀이 차 있는지 알려 준다. 없으면 시트 쓰기는 고치는 연산으로 본다.
   */
  function classifyEditMode(mod, operations, probe, liveCtx = null) {
    const ops = Array.isArray(operations) ? operations : [];
    if (ops.length === 0) return REVIEW;
    const approval = requiresDestructiveApproval(ops, liveCtx || { mod });
    if (approval.required) return REVIEW;
    return ops.every((op) => op && typeof op === "object" && isAdditive(mod, op, probe)) ? DRAFT : REVIEW;
  }

  /** 아래에 삽입은 DOC·HWP의 문단·범위 글 교체에만 있다. 글이 아닌 연산(개인정보 가리기 등)이 섞이면 없다. */
  function canInsertBelow(mod, operations) {
    if (mod !== "DOC" && mod !== "HWP") return false;
    const kinds = (Array.isArray(operations) ? operations : []).map(opKind);
    return kinds.some((kind) => TEXT_REPLACE_KINDS.has(kind)) && kinds.every((kind) => TEXT_REPLACE_KINDS.has(kind) || kind === "doc.append");
  }

  const REVIEW_ACTIONS = new Set(["accept", "insert-below", "reject", "keep", "discard", "keep_mine", "merge_ai"]);

  const RANGE_SHEET_KINDS = new Set([
    "sheet.apply_range_formula",
    "sheet.normalize_column",
    "sheet.merge_by_schema",
    "sheet.format",
  ]);

  function parseRangeBoxFallback(rawRange) {
    const parseBox = host.__CONSORSOFFICE_COPILOT_SHEET_OPS__?.parseRangeBox1;
    if (typeof parseBox === "function") return parseBox(rawRange);
    const parseRef = host.__CONSORSOFFICE_SHEET_REFS__?.parseRef;
    if (typeof parseRef !== "function") return null;
    const cleaned = String(rawRange || "").trim().toUpperCase().replace(/^[^!]+!/, "");
    if (!cleaned) return null;
    const parts = cleaned.split(":");
    const a = parseRef(parts[0]);
    if (!a) return null;
    const b = parts[1] ? parseRef(parts[1]) : a;
    if (!b) return null;
    return {
      r1: Math.min(a.row, b.row),
      c1: Math.min(a.col, b.col),
      r2: Math.max(a.row, b.row),
      c2: Math.max(a.col, b.col),
    };
  }

  function readBlockTextAt(source, idx) {
    if (!source) return undefined;
    if (Array.isArray(source)) return source[idx];
    if (source instanceof Map) return source.get(idx);
    if (typeof source === "object") {
      if (Object.hasOwn(source, idx)) return source[idx];
      if (Object.hasOwn(source, String(idx))) return source[String(idx)];
    }
    return undefined;
  }

  function compareBoxForOp(op, box) {
    if (!op || !box || op.compareColumn === undefined || op.compareColumn === null || op.compareColumn === "") return null;
    const colIndexFn = host.__CONSORSOFFICE_SHEET_REFS__?.colIndex;
    let cmpCol = null;
    if (Number.isInteger(op.compareColumn) && op.compareColumn >= 1 && op.compareColumn <= 16384) {
      cmpCol = op.compareColumn;
    } else if (typeof colIndexFn === "function") {
      const letters = String(op.compareColumn).trim().toUpperCase().replace(/[^A-Z]/g, "");
      const idx = letters ? colIndexFn(letters) : 0;
      if (Number.isInteger(idx) && idx >= 1 && idx <= 16384) cmpCol = idx;
    }
    if (!cmpCol) return null;
    const delta = cmpCol - box.c1;
    const c1 = box.c1 + delta;
    const c2 = box.c2 + delta;
    if (c1 < 1 || c2 > 16384) return null;
    return { r1: box.r1, r2: box.r2, c1, c2 };
  }

  /** 연산 목록이 건드리는 셀 좌표·범위·문단 인덱스를 추출한다(충돌 감지용). */
  function extractTouchedTargets(mod, operations, activeSheet = "") {
    const ops = Array.isArray(operations) ? operations : [];
    const sheetRefs = new Map();
    const sheetRanges = [];
    const docBlockIndices = new Set();
    const addSheetRef = (sheet, coord) => {
      const sh = String(sheet || activeSheet || "");
      const ref = String(coord || "").trim().toUpperCase();
      if (!ref) return;
      let set = sheetRefs.get(sh);
      if (!set) {
        set = new Set();
        sheetRefs.set(sh, set);
      }
      set.add(ref);
    };
    for (const op of ops) {
      if (!op || typeof op !== "object") continue;
      const kind = opKind(op);
      if (mod === "SHEET") {
        const sh = String(kind === "sheet.merge_by_schema" ? (op.targetSheet || activeSheet || "") : (op.sheet || activeSheet || ""));
        if (kind === "sheet.write" && Array.isArray(op.cells)) {
          for (const c of op.cells) addSheetRef(sh, c?.coord);
        } else if (kind === "sheet.note" && (op.coord || op.cell)) {
          addSheetRef(sh, op.coord || op.cell);
        } else if (op.range) {
          const box = parseRangeBoxFallback(op.range);
          if (box) {
            sheetRanges.push({ sheet: sh, ...box });
            const cmpBox = compareBoxForOp(op, box);
            if (cmpBox && (cmpBox.c1 !== box.c1 || cmpBox.c2 !== box.c2)) {
              sheetRanges.push({ sheet: sh, ...cmpBox });
            }
          }
        } else if (kind === "sheet.merge_by_schema" && op.affectedBounds) {
          const box = host.__CONSORSOFFICE_COPILOT_SHEET_OPS__?.normalizeBoundsBox1?.(op.affectedBounds);
          if (box) sheetRanges.push({ sheet: sh, ...box });
        }
      } else if (mod === "DOC" || mod === "HWP") {
        if (kind === "doc.replace_span" || kind === "doc.format_span" || kind === "doc.format_paragraph" || kind === "doc.table" || kind === "doc.table_patch_rows") {
          const idx = Number(op.index);
          if (Number.isInteger(idx) && idx >= 0) docBlockIndices.add(idx);
        } else if (kind === "doc.suggest_redline" || kind === "doc.add_comment") {
          const idx = Number(op.paragraphIndex ?? op.index);
          if (Number.isInteger(idx) && idx >= 0) docBlockIndices.add(idx);
        } else if (kind === "doc.replace_paragraphs" && Array.isArray(op.replacements)) {
          for (const rep of op.replacements) {
            const idx = Number(rep?.index);
            if (Number.isInteger(idx) && idx >= 0) docBlockIndices.add(idx);
          }
        } else if (kind === "doc.replace_paragraphs") {
          const start = Number.isInteger(op.startIndex) ? Math.max(0, op.startIndex) : 0;
          const end = Number.isInteger(op.endIndex) ? Math.max(start, op.endIndex) : start;
          for (let i = start; i <= Math.min(end, start + 2048); i += 1) docBlockIndices.add(i);
        } else if (kind === "doc.insert_below" && Array.isArray(op.inserts)) {
          for (const item of op.inserts) {
            const idx = Number(item?.after);
            if (Number.isInteger(idx) && idx >= 0) docBlockIndices.add(idx);
          }
        }
      }
    }
    return { sheetRefs, sheetRanges, docBlockIndices };
  }

  /**
   * `aiBaseRev` 대비 사용자 편집과의 셀·범위(`sheetRanges`)·블록(`docBlocks`) 단위 충돌을 판정한다.
   * `touchedRefs` (예: `{ sheet, refs: ["B2"] }` 또는 `["Sheet1!B2"]`) 및 `touchedBlocks` (`[0, 2]`),
   * 그리고 `baseValues`/`sheetDataStore` 및 `baseBlockTexts`/`liveBlockTexts`를 모두 비교한다.
   */
  function detectStagedCollision(change, liveCtx = {}) {
    if (!change || !Array.isArray(change.operations) || change.operations.length === 0) {
      return { hasCollision: false, conflictCells: [], conflictBlocks: [] };
    }
    const baseRev = Number(change.aiBaseRev);
    const liveRev = Number(liveCtx.liveEpoch);
    if (Number.isFinite(baseRev) && Number.isFinite(liveRev) && liveRev === baseRev && !liveCtx.forceCheck) {
      return { hasCollision: false, conflictCells: [], conflictBlocks: [] };
    }
    const mod = String(change.mod || liveCtx.mod || "").toUpperCase();
    const activeSheet = String(liveCtx.activeSheet || change.sheet || "");
    const targets = extractTouchedTargets(mod, change.operations, activeSheet);
    const parseRef = host.__CONSORSOFFICE_SHEET_REFS__?.parseRef;
    const conflictCells = [];
    const conflictBlocks = [];
    const seenCell = new Set();

    if (mod === "SHEET") {
      const checkRef = (sheet, rawCoord) => {
        const sh = String(sheet || activeSheet || "");
        const coord = String(rawCoord || "").trim().toUpperCase();
        if (!coord) return;
        const key = `${sh}!${coord}`;
        if (seenCell.has(key)) return;
        const shKey = sh.toLowerCase();
        const activeKey = activeSheet.toLowerCase();
        let directHit = false;
        for (const [k, refs] of targets.sheetRefs.entries()) {
          const kNorm = String(k || "").toLowerCase();
          if ((kNorm === shKey || (shKey === activeKey && kNorm === "")) && refs.has(coord)) {
            directHit = true;
            break;
          }
        }
        let rangeHit = false;
        if (!directHit && parseRef && targets.sheetRanges.length > 0) {
          const p = parseRef(coord);
          if (p) {
            rangeHit = targets.sheetRanges.some((box) =>
              (!box.sheet || String(box.sheet).toLowerCase() === shKey) && p.row >= box.r1 && p.row <= box.r2 && p.col >= box.c1 && p.col <= box.c2,
            );
          }
        }
        if (directHit || rangeHit) {
          seenCell.add(key);
          conflictCells.push({ sheet: sh, coord, ref: key });
        }
      };

      const touched = liveCtx.touchedRefs;
      if (Array.isArray(touched)) {
        for (const item of touched) {
          if (typeof item === "string") {
            const bang = item.indexOf("!");
            if (bang > 0) checkRef(item.slice(0, bang), item.slice(bang + 1));
            else checkRef(activeSheet, item);
          } else if (item && typeof item === "object") {
            checkRef(item.sheet || activeSheet, item.coord || item.cell || item.ref);
          }
        }
      } else if (touched && typeof touched === "object" && Array.isArray(touched.refs)) {
        for (const r of touched.refs) checkRef(touched.sheet || activeSheet, r);
      }

      // Live baseValues comparison across both direct sheetRefs and vector sheetRanges.
      if (change.baseValues && liveCtx.sheetDataStore) {
        const sheetsToCheck = new Set([...targets.sheetRefs.keys()]);
        for (const box of targets.sheetRanges) sheetsToCheck.add(box.sheet || activeSheet);
        for (const sh of sheetsToCheck) {
          const liveStore = liveCtx.sheetDataStore[sh] || {};
          const baseStore = change.baseValues[sh] || {};
          const refs = targets.sheetRefs.get(sh);
          if (refs) {
            for (const coord of refs) {
              const prevRaw = String(baseStore[coord] ?? "");
              const liveEntry = liveStore[coord];
              const liveRaw = liveEntry ? String(liveEntry.formula || liveEntry.value || "") : "";
              if (liveRaw !== prevRaw) checkRef(sh, coord);
            }
          }
          const boxesForSheet = targets.sheetRanges.filter((b) => !b.sheet || b.sheet === sh);
          if (boxesForSheet.length > 0 && parseRef) {
            const candidateCoords = new Set([...Object.keys(baseStore), ...Object.keys(liveStore)]);
            for (const rawKey of candidateCoords) {
              const coord = String(rawKey || "").trim().toUpperCase();
              const p = parseRef(coord);
              if (!p) continue;
              const inAny = boxesForSheet.some((box) => p.row >= box.r1 && p.row <= box.r2 && p.col >= box.c1 && p.col <= box.c2);
              if (!inAny) continue;
              const prevRaw = String(baseStore[rawKey] ?? baseStore[coord] ?? "");
              const liveEntry = liveStore[rawKey] || liveStore[coord];
              const liveRaw = liveEntry ? String(liveEntry.formula || liveEntry.value || "") : "";
              if (liveRaw !== prevRaw) checkRef(sh, coord);
            }
          }
        }
      }
    } else if (mod === "DOC" || mod === "HWP") {
      const seenBlocks = new Map();
      const addConflictBlock = (idx, extra = null) => {
        if (!Number.isInteger(idx) || !targets.docBlockIndices.has(idx)) return;
        const existing = seenBlocks.get(idx);
        if (existing) {
          if (extra) Object.assign(existing, extra);
          return;
        }
        const rec = extra ? { index: idx, ...extra } : { index: idx };
        seenBlocks.set(idx, rec);
        conflictBlocks.push(rec);
      };
      if (Array.isArray(liveCtx.touchedBlocks)) {
        for (const item of liveCtx.touchedBlocks) {
          const idx = typeof item === "number" ? item : Number(item?.index);
          addConflictBlock(idx);
        }
      }
      if (change.baseBlockTexts && liveCtx.liveBlockTexts) {
        for (const idx of targets.docBlockIndices) {
          const prev = readBlockTextAt(change.baseBlockTexts, idx);
          const cur = readBlockTextAt(liveCtx.liveBlockTexts, idx);
          if (prev !== undefined && cur !== undefined && String(cur) !== String(prev)) {
            addConflictBlock(idx, { before: String(prev), userText: String(cur) });
          }
        }
      }
    }

    return {
      hasCollision: conflictCells.length > 0 || conflictBlocks.length > 0,
      conflictCells,
      conflictBlocks,
    };
  }

  /** 충돌 셀·범위·블록을 제외해 사용자 수정을 보존하는 연산 필터 (`resolveConflict("keep_mine")`). */
  function filterConflictingOperations(mod, operations, conflictCells = [], conflictBlocks = [], activeSheet = "") {
    const parseRef = host.__CONSORSOFFICE_SHEET_REFS__?.parseRef;
    const normSheetKey = (s) => String(s || "").trim().toLowerCase();
    const activeSheetKey = normSheetKey(activeSheet);
    const cellSet = new Set();
    const conflictBySheet = new Map();
    const addConflictEntry = (sheet, coord) => {
      if (!coord) return;
      const shKey = normSheetKey(sheet);
      cellSet.add(`${shKey}!${coord}`);
      if (!shKey || shKey === activeSheetKey) cellSet.add(coord);
      let list = conflictBySheet.get(shKey);
      if (!list) {
        list = new Set();
        conflictBySheet.set(shKey, list);
      }
      list.add(coord);
    };
    for (const c of conflictCells) {
      if (typeof c === "string") {
        const trimmed = c.trim();
        const bang = trimmed.indexOf("!");
        if (bang > 0) addConflictEntry(trimmed.slice(0, bang), trimmed.slice(bang + 1).toUpperCase());
        else addConflictEntry(activeSheet, trimmed.toUpperCase());
      } else if (c && typeof c === "object") {
        const coord = String(c.coord || c.cell || "").trim().toUpperCase();
        const sh = String(c.sheet || activeSheet || "");
        addConflictEntry(sh, coord);
      }
    }
    const blockSet = new Set(conflictBlocks.map((b) => (typeof b === "number" ? b : Number(b?.index))).filter(Number.isInteger));
    const compareAscii = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
    const out = [];
    for (const op of Array.isArray(operations) ? operations : []) {
      if (!op || typeof op !== "object") continue;
      const kind = opKind(op);
      if (mod === "SHEET") {
        const sh = String(kind === "sheet.merge_by_schema" ? (op.targetSheet || activeSheet || "") : (op.sheet || activeSheet || ""));
        const shKey = normSheetKey(sh);
        if (kind === "sheet.write" && Array.isArray(op.cells)) {
          const kept = op.cells.filter((cell) => {
            const coord = String(cell?.coord || "").trim().toUpperCase();
            return !cellSet.has(`${shKey}!${coord}`) && !cellSet.has(coord);
          });
          if (kept.length > 0) out.push({ ...op, cells: kept });
          continue;
        }
        if (kind === "sheet.note" && (op.coord || op.cell)) {
          const coord = String(op.coord || op.cell).trim().toUpperCase();
          if (cellSet.has(`${shKey}!${coord}`) || cellSet.has(coord)) continue;
          out.push(op);
          continue;
        }
        if (RANGE_SHEET_KINDS.has(kind) || op.range) {
          const shConflicts = new Set([
            ...(conflictBySheet.get(shKey) || []),
            ...(shKey === activeSheetKey ? (conflictBySheet.get("") || []) : []),
          ]);
          if (shConflicts.size > 0) {
            const box = op.range ? parseRangeBoxFallback(op.range) : null;
            const cmpBox = box ? compareBoxForOp(op, box) : null;
            const boxes = box ? (cmpBox && (cmpBox.c1 !== box.c1 || cmpBox.c2 !== box.c2) ? [box, cmpBox] : [box]) : [];
            const matched = [];
            for (const coord of shConflicts) {
              if (boxes.length === 0 || !parseRef) {
                matched.push(coord);
              } else {
                const p = parseRef(coord);
                if (p && boxes.some((b) => p.row >= b.r1 && p.row <= b.r2 && p.col >= b.c1 && p.col <= b.c2)) {
                  matched.push(coord);
                }
              }
            }
            if (matched.length > 0) {
              const area = box ? (box.r2 - box.r1 + 1) * (box.c2 - box.c1 + 1) : Infinity;
              const mergedExclude = [...new Set([
                ...(Array.isArray(op.excludeRefs) ? op.excludeRefs.map((r) => String(r || "").trim().toUpperCase()).filter(Boolean) : []),
                ...matched,
              ])].sort(compareAscii);
              if (!cmpBox && mergedExclude.length >= area) continue;
              out.push({ ...op, excludeRefs: mergedExclude });
              continue;
            }
          }
        }
      }
      if ((mod === "DOC" || mod === "HWP") && blockSet.size > 0) {
        if (kind === "doc.replace_paragraphs" && Array.isArray(op.replacements)) {
          const kept = op.replacements.filter((rep) => !blockSet.has(Number(rep?.index)));
          if (kept.length > 0) out.push({ ...op, replacements: kept });
          continue;
        }
        if (kind === "doc.replace_paragraphs") {
          const start = Number.isInteger(op.startIndex) ? Math.max(0, op.startIndex) : 0;
          const end = Number.isInteger(op.endIndex) ? Math.max(start, op.endIndex) : start;
          let hasHit = false;
          for (let i = start; i <= Math.min(end, start + 2048); i += 1) {
            if (blockSet.has(i)) { hasHit = true; break; }
          }
          if (hasHit) {
            const items = Array.isArray(op.blocks) ? op.blocks : Array.isArray(op.paragraphs) ? op.paragraphs : null;
            if (items && items.length === end - start + 1 && items.every((it) => typeof it === "string" || typeof it?.text === "string")) {
              const keptReps = [];
              for (let i = start; i <= end; i += 1) {
                if (blockSet.has(i)) continue;
                const it = items[i - start];
                keptReps.push({ index: i, text: typeof it === "string" ? it : String(it.text ?? "") });
              }
              if (keptReps.length > 0) out.push({ op: "doc.replace_paragraphs", replacements: keptReps });
            }
            continue;
          }
        }
        if (
          (kind === "doc.replace_span" || kind === "doc.format_span" || kind === "doc.format_paragraph"
            || kind === "doc.table" || kind === "doc.table_patch_rows"
            || kind === "doc.suggest_redline" || kind === "doc.add_comment")
          && blockSet.has(Number(op.paragraphIndex ?? op.index))
        ) {
          continue;
        }
      }
      out.push(op);
    }
    return out;
  }

  const entryStatus = (entry) => (entry?.status ? entry.status : "pending");
  const pendingEntries = (change) => (Array.isArray(change?.changes?.entries) ? change.changes.entries.filter((e) => entryStatus(e) === "pending") : []);
  const pendingCount = (change) => {
    const entries = change?.changes?.entries;
    if (!Array.isArray(entries) || entries.length === 0) return Array.isArray(change?.operations) ? change.operations.length : 0;
    return pendingEntries(change).length + (Array.isArray(change?.changes?.omittedOps) ? change.changes.omittedOps.length : (Number(change?.changes?.omitted) || 0));
  };

  /** 인접한 같은 시트의 `sheet.write` 원자 연산을 하나로 합쳐 연산 개수 상한(64)과 범위 칩을 보존한다. */
  function coalesceSheetWrites(ops) {
    const out = [];
    for (const op of ops) {
      const prev = out.at(-1);
      if (
        prev && op
        && opKind(prev) === "sheet.write" && opKind(op) === "sheet.write"
        && String(prev.sheet || "") === String(op.sheet || "")
        && Array.isArray(prev.cells) && Array.isArray(op.cells)
      ) {
        out[out.length - 1] = { ...prev, cells: [...prev.cells, ...op.cells] };
      } else {
        out.push(op);
      }
    }
    return out;
  }

  /** 아직 결정되지 않은 항목의 원자 연산 목록. `omittedOps`가 있으면 뒤에 이어 붙인다. */
  function pendingOperations(change) {
    const entries = change?.changes?.entries;
    if (!Array.isArray(entries) || entries.length === 0 || !entries.every((e) => e && e.op)) {
      return Array.isArray(change?.operations) ? change.operations : [];
    }
    const ops = entries.filter((e) => entryStatus(e) === "pending" && e.op).map((e) => e.op);
    if (Array.isArray(change.changes.omittedOps) && change.changes.omittedOps.length > 0) {
      ops.push(...change.changes.omittedOps);
    }
    return coalesceSheetWrites(ops);
  }

  /** DOC/HWP 범위 교체가 문단 수를 바꿨을 때 뒤쪽 대기 항목과 omittedOps의 문단 번호를 보정하고, 겹치는 대기 항목은 중복 적용되지 않게 닫는다. */
  function adjustRemainingDocIndices(entries, appliedEntry, omittedOps = null) {
    if (!Array.isArray(entries) || !appliedEntry?.op) return;
    const op = appliedEntry.op;
    const kind = opKind(op);
    if (kind !== "doc.replace_paragraphs" || Array.isArray(op.replacements)) return;
    const idxKey = Number.isInteger(appliedEntry.hwpIndex) ? "hwpIndex" : "docIndex";
    const endKey = idxKey === "hwpIndex" ? "hwpEnd" : "docEnd";
    const start = Number.isInteger(appliedEntry[idxKey]) ? appliedEntry[idxKey] : Number(op.startIndex);
    const end = Number.isInteger(appliedEntry[endKey]) ? appliedEntry[endKey] : Number(op.endIndex);
    if (!Number.isInteger(start) || !Number.isInteger(end) || end < start) return;
    const items = Array.isArray(op.blocks) ? op.blocks : Array.isArray(op.paragraphs) ? op.paragraphs : op.text !== undefined ? [op.text] : [];
    const delta = items.length - (end - start + 1);
    const shiftOp = (targetOp) => {
      if (!targetOp || typeof targetOp !== "object" || delta === 0) return;
      if (Number.isInteger(targetOp.index) && targetOp.index > end) targetOp.index += delta;
      if (Number.isInteger(targetOp.startIndex) && targetOp.startIndex > end) targetOp.startIndex += delta;
      if (Number.isInteger(targetOp.endIndex) && targetOp.endIndex > end) targetOp.endIndex += delta;
      if (Array.isArray(targetOp.replacements)) {
        for (const rep of targetOp.replacements) {
          if (Number.isInteger(rep?.index) && rep.index > end) rep.index += delta;
        }
      }
    };
    for (const entry of entries) {
      if (entry === appliedEntry || entryStatus(entry) !== "pending") continue;
      const eStart = Number.isInteger(entry[idxKey]) ? entry[idxKey] : Number.isInteger(entry.location?.paragraphIndex) ? entry.location.paragraphIndex : null;
      const eEnd = Number.isInteger(entry[endKey]) ? entry[endKey] : eStart;
      if (eStart === null) continue;
      // 이미 적용된 범위와 겹치는 후속 대기 항목은 중복 덮어쓰기를 막기 위해 거절 처리한다.
      if (eStart <= end && eEnd >= start) {
        entry.status = "rejected";
        continue;
      }
      if (delta !== 0 && eStart > end) {
        if (Number.isInteger(entry[idxKey])) entry[idxKey] += delta;
        if (Number.isInteger(entry[endKey])) entry[endKey] += delta;
        if (entry.location && Number.isInteger(entry.location.paragraphIndex)) entry.location.paragraphIndex += delta;
        const nextStart = Number.isInteger(entry[idxKey]) ? entry[idxKey] : eStart + delta;
        const nextEnd = Number.isInteger(entry[endKey]) ? entry[endKey] : nextStart;
        entry.label = "문단 " + (nextStart + 1) + (nextEnd > nextStart ? "~" + (nextEnd + 1) : "");
        shiftOp(entry.op);
      }
    }
    if (delta !== 0 && Array.isArray(omittedOps)) {
      for (const extraOp of omittedOps) shiftOp(extraOp);
    }
  }

  /** 응답 아래에 놓을 단추: `[action, 라벨]`. 대기 중인 미리보기는 수락(2건 이상이면 모두 수락)·(아래에 삽입)·거절(모두 거절), 충돌 검토는 내 수정 유지·함께 적용·거절, 초안은 유지·되돌리기. */
  function reviewActions(change) {
    if (change?.state === "conflict") {
      return [["keep_mine", "내 수정 유지"], ["merge_ai", "함께 적용"], ["discard", "거절"]];
    }
    if (change?.state === "pending") {
      const multi = pendingCount(change) >= 2;
      return [
        ["accept", multi ? "모두 수락" : "수락"],
        ...(change.insertBelow ? [["insert-below", "아래에 삽입"]] : []),
        ["reject", multi ? "모두 거절" : "거절"],
      ];
    }
    return change?.state === "draft" ? [["keep", "유지"], ["discard", "되돌리기"]] : [];
  }

  /** 다음 요청이나 문서 전환으로 결정이 없어진 변경: 대기 중인 미리보기는 거절하고 초안은 유지한다. */
  function settle(change) {
    if (change?.state === "pending" || change?.state === "conflict") change.state = "rejected";
    else if (change?.state === "draft") change.state = "kept";
  }

  const isDiscarded = (change) => change?.state === "rejected" || change?.state === "discarded";
  const DISCARDED_LABEL = "거절됨";
  const discardedLabel = (change) => (change?.state === "discarded" ? "되돌림" : DISCARDED_LABEL);

  // 문단 하나의 글을 바꾸는 연산(`replace_span`, 문단별 교체)이 가리키는 문단의 모양. 표는 글로 바꿀 수 없어 거부하고, 목록은 항목 목록으로 짓는다.
  function paragraphShape(reader, index) {
    const shape = reader.shape?.(index) ?? { tag: "p", items: [] };
    if (shape.tag === "table") throw new Error("표 문단은 글로 바꿀 수 없어 아래에 삽입도 못 합니다. 표 안의 글은 수락으로 한 칸 안의 구간을 고치세요.");
    return shape;
  }

  // 겹치는 것까지 센 횟수(둘 이상이면 어디를 바꿀지 특정할 수 없다).
  function occurrences(text, search) {
    let count = 0;
    for (let at = text.indexOf(search); at >= 0 && count < 2; at = text.indexOf(search, at + 1)) count += 1;
    return count;
  }

  const listKindOf = (shape) => (shape.tag === "ol" ? "ordered" : "bullet");

  // `replace_span`의 새 글: 바꾼 뒤의 문단 전체. 목록이면 구간이 든 항목 하나만 바뀐 새 목록이다.
  function spanInsert(op, index, reader) {
    const shape = paragraphShape(reader, index);
    const search = String(op?.search ?? "");
    const replace = String(op?.replace ?? "");
    const isList = shape.tag === "ul" || shape.tag === "ol";
    const texts = isList ? shape.items : [reader.text(index)];
    if (texts.some((text) => text === null)) throw new Error("아래에 삽입할 문단의 글을 읽지 못했습니다.");
    const hits = search ? texts.reduce((sum, text) => sum + occurrences(text, search), 0) : 0;
    const holder = texts.findIndex((text) => text.includes(search));
    if (!search || hits !== 1) throw new Error("변경할 대상 구간을 문단에서 유일하게 찾을 수 없습니다.");
    const next = texts.map((text, at) => (at === holder ? text.replace(search, () => replace) : text));
    return { after: index, plain: true, blocks: [isList ? { list: listKindOf(shape), items: next } : next[0]] };
  }

  // 문단별 교체의 새 글. 목록이면 줄마다 항목인 새 목록이다.
  function replacementInsert(rep, index, reader) {
    const shape = paragraphShape(reader, index);
    const text = String(rep?.text ?? "");
    if (shape.tag !== "ul" && shape.tag !== "ol") return { after: index, blocks: [text] };
    return { after: index, blocks: [{ list: listKindOf(shape), items: host.__CONSORSOFFICE_COPILOT_DOC_HTML__.listItemLines(text) }] };
  }

  /**
   * 고치는 연산을 "원문은 두고 새 글을 원 문단(범위) 바로 아래 새 문단으로" 넣는 연산 하나(`doc.insert_below`)로 바꾼다.
   * `reader.count`는 문단 수, `reader.text(index)`는 지금 문단의 글(모르면 null), `reader.shape(index)`(없어도 된다)는 `{ tag, items }`로
   * 문단이 표·목록인지와 목록 항목의 글이다. 문단 번호는 모두 바꾸기 전 문서의 번호다.
   * 문단 끝 너머를 가리키는 교체나 `doc.append`는 문서 끝에 더하는 연산으로 남긴다.
   */
  function toInsertBelowOperations(operations, reader) {
    const inserts = [];
    const rest = [];
    const lastIndex = reader.count - 1;
    for (const op of operations) {
      const kind = opKind(op);
      if (kind === "doc.replace_span") {
        const index = Number(op?.index);
        if (!Number.isInteger(index) || index < 0 || index > lastIndex) throw new Error("아래에 삽입할 문단 번호가 범위를 벗어났습니다.");
        inserts.push(spanInsert(op, index, reader));
      } else if (kind === "doc.replace_paragraphs" && Array.isArray(op.replacements)) {
        for (const rep of op.replacements) {
          const index = Number(rep?.index);
          if (!Number.isInteger(index) || index < 0) continue;
          if (index > lastIndex) rest.push({ op: "doc.append", blocks: [String(rep?.text ?? "")] });
          else inserts.push(replacementInsert(rep, index, reader));
        }
      } else if (kind === "doc.replace_paragraphs") {
        const blocks = Array.isArray(op.blocks) ? op.blocks : Array.isArray(op.paragraphs) ? op.paragraphs : op.text !== undefined ? [String(op.text)] : [];
        const after = Number.isInteger(op.endIndex) ? Math.min(lastIndex, Math.max(0, op.endIndex)) : lastIndex;
        if (after < 0) rest.push({ op: "doc.append", blocks });
        else inserts.push({ after, blocks });
      } else {
        rest.push(op);
      }
    }
    return inserts.length > 0 ? [{ op: INSERT_BELOW_KIND, inserts }, ...rest] : rest;
  }

  // 문서에 있던 글로 지은 블록(문단 글 또는 `{ list, items }` 목록): 태그·엔티티 표기로 다시 읽지 않고 텍스트로 넣는다.
  function buildPlainBlock(document, docHtml, item) {
    if (typeof item === "string") {
      const paragraph = document.createElement("p");
      docHtml.appendPlainText(document, paragraph, item);
      return paragraph;
    }
    const list = document.createElement(item.list === "ordered" ? "ol" : "ul");
    for (const text of item.items) {
      const li = document.createElement("li");
      docHtml.appendPlainText(document, li, text);
      list.appendChild(li);
    }
    return list;
  }

  /**
   * `doc.insert_below`를 편집기에 넣는다. `existing`은 바꾸기 전 블록 목록이라 앞에서 넣은 문단이 뒤 번호를 밀지 않는다.
   * 같은 문단 아래에 여러 번 넣으면 넣은 순서대로 쌓는다. 변경 추적이 켜져 있으면 넣은 문단을 삽입으로 표시한다.
   */
  function applyInserts({ document, docHtml, editor, existing, inserts, tracking, buildBlock, locations }) {
    const tails = new Map();
    const revisionId = tracking ? docHtml.nextRevisionId(editor) : 0;
    const dateIso = tracking ? new Date().toISOString() : "";
    for (const entry of inserts) {
      const anchor = existing[entry.after];
      if (!anchor) throw new Error("아래에 삽입할 문단을 찾을 수 없습니다.");
      entry.blocks.forEach((item, offset) => {
        const block = entry.plain ? buildPlainBlock(document, docHtml, item) : buildBlock(item);
        if (!block) return;
        if (tracking) docHtml.wrapBlockInserted(document, block, revisionId, dateIso);
        const previous = tails.get(anchor) || anchor;
        previous.parentNode.insertBefore(block, previous.nextSibling);
        tails.set(anchor, block);
        const index = entry.after + 1 + offset;
        locations.push({ module: "DOC", label: "문단 " + (index + 1), paragraphIndex: index });
      });
    }
  }

  /** 미리보기 전체/개별 수락·거절·초안 유지/되돌리기 상태 전이 컨트롤러 (PD-386, PD-491). */
  function createChangeReviewController(deps) {
    const {
      copilotActions,
      isBusy,
      setRunning,
      getActiveRunToken,
      scrollControl,
      renderThread,
      syncComposerControls,
      setStatusFeedback,
      panelExtras,
      runTurn,
      onPresenceState,
      onPresenceExit,
      isInstantApply,
      cameraFsm,
      onConflictDetected,
      onReviewSettled,
    } = deps;

    function itemHandlersFor(msg) {
      return {
        onAcceptItem: (entry) => void acceptItem(msg, entry),
        onRejectItem: (entry) => rejectItem(msg, entry),
        isBusy,
      };
    }

    function showPendingPreview(msg) {
      const change = msg?.change;
      if (!change || change.state !== "pending") return;
      const handlers = itemHandlersFor(msg);
      if (typeof copilotActions.showPreview === "function") {
        copilotActions.showPreview(change.mod, change.changes, handlers);
      } else if (change.mod === "DOC") {
        copilotActions.showDocPreview?.(change.changes, handlers);
      }
    }

    function syncOverlayState() {
      copilotActions.setPreviewBusy?.(Boolean(isBusy()));
    }

    async function runVerifiedReview(msg, applyWork, options = {}) {
      const change = msg?.change;
      if (!change || change.state !== "pending" || isBusy()) return;
      const stickToBottom = scrollControl.isAtBottom ? scrollControl.isAtBottom() : true;
      const token = getActiveRunToken();
      setRunning(true);
      syncComposerControls();
      let shouldDrain = false;
      try {
        const curOps = pendingOperations(change);
        if (curOps.length === 0) {
          copilotActions.discardShadow?.();
          copilotActions.clearPreview();
          change.state = (change.changes?.entries || []).some((e) => e.status === "accepted") ? "accepted" : "rejected";
          msg.updatedInPlace = change.state === "accepted" && Boolean(msg.applied);
          cameraFsm?.cancel?.();
          onReviewSettled?.(msg, "empty");
          onPresenceExit?.();
          shouldDrain = true;
          return;
        }
        const freshOk = copilotActions.verifyFingerprintAsync
          ? await copilotActions.verifyFingerprintAsync(change.mod, curOps, change.fingerprint)
          : copilotActions.fingerprint(change.mod, curOps) === change.fingerprint;
        if (token !== getActiveRunToken() || change.state !== "pending") return;
        if (!freshOk) {
          const collision = typeof copilotActions.detectStagedCollision === "function"
            ? copilotActions.detectStagedCollision(change)
            : null;
          if (collision?.hasCollision) {
            change.phase = "CONFLICT_REVIEW";
            change.conflictCells = collision.conflictCells || [];
            change.conflictBlocks = collision.conflictBlocks || [];
            const liveRev = Number.isFinite(change.aiBaseRev) ? change.aiBaseRev + 1 : undefined;
            cameraFsm?.detectCollision?.(liveRev !== undefined ? { liveRev } : {});
            onConflictDetected?.(msg, collision);
          } else {
            cameraFsm?.cancel?.();
            onReviewSettled?.(msg, "stale");
          }
          copilotActions.clearPreview();
          change.state = "stale";
          onPresenceExit?.({ immediate: true });
          setStatusFeedback?.("문서가 바뀌어 적용할 수 없습니다");
          panelExtras?.clearQueue?.();
          return;
        }
        const opsToApply = typeof options.prepare === "function" ? options.prepare(curOps) : curOps;
        onPresenceState?.("reviewing");
        if (typeof copilotActions.reviewApplyOperations === "function") {
          const verdict = await copilotActions.reviewApplyOperations(
            change.mod,
            Array.isArray(options.reviewOperations) ? options.reviewOperations : opsToApply,
          );
          if (token !== getActiveRunToken() || change.state !== "pending") return;
          if (verdict && verdict.ok === false) {
            throw new Error((verdict.issues || []).join("; ") || "적용할 수 없는 편집입니다.");
          }
        } else if (typeof copilotActions.verifyApplyOperations === "function") {
          const verdict = await copilotActions.verifyApplyOperations(change.mod, opsToApply);
          if (token !== getActiveRunToken() || change.state !== "pending") return;
          if (verdict && verdict.ok === false) {
            throw new Error((verdict.issues || []).join("; ") || "적용할 수 없는 편집입니다.");
          }
        }
        if (token !== getActiveRunToken() || change.state !== "pending") return;
        // 미리보기는 재생 동안 남겨 두고, 적용이 끝난 뒤 각 수락 경로가 정리한다.
        shouldDrain = Boolean(await applyWork(change, opsToApply, token));
      } catch (err) {
        if (token !== getActiveRunToken()) return;
        copilotActions.discardShadow?.();
        copilotActions.clearPreview();
        if (change.state === "pending") change.state = "none";
        cameraFsm?.cancel?.();
        onReviewSettled?.(msg, "error");
        onPresenceExit?.({ immediate: true });
        msg.error = true;
        msg.reply = String(err?.message || "코파일럿 편집을 적용하지 못했습니다.");
      } finally {
        if (token === getActiveRunToken()) {
          setRunning(false);
          renderThread({ keepScroll: !stickToBottom });
          syncComposerControls({ forcePages: true });
          if (shouldDrain && !msg.error) panelExtras?.drainQueued((prompt) => void runTurn({ prompt }));
          else if (msg.error) panelExtras?.clearQueue?.();
        }
      }
    }

    async function accept(msg, { below = false, conflictResolution = null } = {}) {
      await runVerifiedReview(msg, async (change, opsToApply, token) => {
        onPresenceState?.("editing");
        const applyOpts = typeof isInstantApply === "function"
          ? { preReviewed: true, instantApply: Boolean(isInstantApply()) }
          : { preReviewed: true };
        const appliedRes = await copilotActions.applyOperationsAnimated(change.mod, "edit", opsToApply, msg.id, applyOpts);
        copilotActions.clearPreview();
        if (token !== getActiveRunToken()) return false;
        for (const entry of change.changes?.entries || []) {
          if (entryStatus(entry) === "pending") entry.status = "accepted";
        }
        change.state = "accepted";
        msg.applied = Boolean(msg.applied || appliedRes.applied);
        msg.updatedInPlace = msg.applied;
        if (appliedRes.locations?.length) {
          msg.locations = msg.locations.length === 0 ? appliedRes.locations : [...msg.locations, ...appliedRes.locations];
        }
        if (appliedRes.interrupted) setStatusFeedback?.("코파일럿 편집을 중지했습니다");
        if (conflictResolution) cameraFsm?.resolveConflict?.(conflictResolution);
        else cameraFsm?.accept?.();
        onReviewSettled?.(msg, "accepted");
        onPresenceExit?.({ immediate: Boolean(appliedRes.interrupted) });
        return !appliedRes.interrupted;
      }, below ? { prepare: (ops) => copilotActions.insertBelowOperations(msg.change.mod, ops) } : {});
    }

    /** STREAMING 또는 STAGED_REVIEW 중 사용자 편집과의 셀·블록 충돌을 감지해 `CONFLICT_REVIEW`로 전이한다. */
    function detectCollision(msg, liveCtx = {}) {
      const change = msg?.change;
      if (!change || (change.state !== "pending" && change.state !== "conflict")) return null;
      const collision = typeof copilotActions.detectStagedCollision === "function"
        ? copilotActions.detectStagedCollision(change, liveCtx)
        : detectStagedCollision(change, liveCtx);
      if (!collision?.hasCollision) return collision;
      change.phase = "CONFLICT_REVIEW";
      change.state = "conflict";
      change.conflictCells = collision.conflictCells || [];
      change.conflictBlocks = collision.conflictBlocks || [];
      const liveRev = Number.isFinite(liveCtx?.liveEpoch)
        ? liveCtx.liveEpoch
        : (Number.isFinite(change.aiBaseRev) ? change.aiBaseRev + 1 : undefined);
      cameraFsm?.detectCollision?.(liveRev !== undefined ? { liveRev } : {});
      onConflictDetected?.(msg, collision);
      renderThread({ keepScroll: true });
      syncComposerControls();
      return collision;
    }

    /** `CONFLICT_REVIEW`에서 `keep_mine` | `merge_ai` | `discard` 선택을 처리한다. */
    async function resolveConflict(msg, choice) {
      const change = msg?.change;
      if (!change || isBusy()) return false;
      const isConflict = change.phase === "CONFLICT_REVIEW" || change.state === "conflict" || (change.state === "stale" && (change.conflictCells?.length > 0 || change.conflictBlocks?.length > 0));
      if (!isConflict) return false;
      const action = String(choice || "").trim();
      if (action === "discard") {
        for (const entry of change.changes?.entries || []) {
          if (entryStatus(entry) === "pending") entry.status = "rejected";
        }
        change.state = "rejected";
        change.phase = "IDLE";
        change.conflictCells = [];
        change.conflictBlocks = [];
        copilotActions.discardShadow?.();
        copilotActions.clearPreview();
        cameraFsm?.resolveConflict?.("discard");
        onReviewSettled?.(msg, "discarded");
        onPresenceExit?.({ immediate: true });
        renderThread();
        syncComposerControls();
        return true;
      }
      if (action !== "keep_mine" && action !== "merge_ai") return false;
      const baseOps = pendingOperations(change);
      const nextOps = action === "keep_mine"
        ? filterConflictingOperations(change.mod, baseOps, change.conflictCells, change.conflictBlocks, change.sheet || "")
        : baseOps;
      change.conflictCells = [];
      change.conflictBlocks = [];
      change.phase = "STAGED_REVIEW";
      if (nextOps.length === 0) {
        change.state = "rejected";
        copilotActions.discardShadow?.();
        copilotActions.clearPreview();
        cameraFsm?.resolveConflict?.(action);
        onReviewSettled?.(msg, "kept_mine");
        onPresenceExit?.();
        renderThread();
        syncComposerControls();
        return true;
      }
      change.operations = nextOps;
      change.changes = copilotActions.buildChanges ? copilotActions.buildChanges(change.mod, nextOps) : change.changes;
      change.fingerprint = copilotActions.fingerprint(change.mod, nextOps);
      change.state = "pending";
      // Keep cameraFsm in CONFLICT_REVIEW until accept() commits cleanly; resolveConflict fires post-commit inside accept().
      await accept(msg, { conflictResolution: action });
      return true;
    }

    async function acceptItem(msg, entry) {
      if (!entry?.op || entryStatus(entry) !== "pending") return;
      await runVerifiedReview(msg, async (change, _curOps, token) => {
        onPresenceState?.("editing");
        const applyOpts = typeof isInstantApply === "function"
          ? { preReviewed: true, instantApply: Boolean(isInstantApply()) }
          : { preReviewed: true };
        const appliedRes = await copilotActions.applyOperationsAnimated(change.mod, "edit", [entry.op], msg.id, applyOpts);
        copilotActions.clearPreview();
        if (token !== getActiveRunToken()) return false;
        if (!appliedRes.applied) {
          onPresenceState?.("reviewing");
          showPendingPreview(msg);
          return false;
        }
        entry.status = "accepted";
        msg.applied = true;
        if (appliedRes.locations?.length) msg.locations = [...msg.locations, ...appliedRes.locations];
        adjustRemainingDocIndices(change.changes?.entries, entry, change.changes?.omittedOps);
        const restOps = pendingOperations(change);
        if (restOps.length === 0) {
          change.state = "accepted";
          msg.updatedInPlace = msg.applied;
          cameraFsm?.accept?.();
          onReviewSettled?.(msg, "accepted");
          onPresenceExit?.({ immediate: Boolean(appliedRes.interrupted) });
          return !appliedRes.interrupted;
        }
        change.operations = restOps;
        change.insertBelow = canInsertBelow(change.mod, restOps);
        change.fingerprint = copilotActions.fingerprint(change.mod, restOps);
        onPresenceState?.("reviewing");
        showPendingPreview(msg);
        return false;
      }, { prepare: () => [entry.op], reviewOperations: [entry.op] });
    }

    function rejectItem(msg, entry) {
      const change = msg?.change;
      if (!change || change.state !== "pending" || isBusy() || !entry || entryStatus(entry) !== "pending") return;
      entry.status = "rejected";
      const restOps = pendingOperations(change);
      if (restOps.length === 0) {
        copilotActions.discardShadow?.();
        copilotActions.clearPreview();
        const anyAccepted = (change.changes?.entries || []).some((e) => e.status === "accepted");
        change.state = anyAccepted ? "accepted" : "rejected";
        msg.updatedInPlace = anyAccepted && Boolean(msg.applied);
        cameraFsm?.cancel?.();
        onReviewSettled?.(msg, "rejected");
        onPresenceExit?.();
        renderThread({ keepScroll: true });
        syncComposerControls();
        panelExtras?.drainQueued((prompt) => void runTurn({ prompt }));
        return;
      }
      change.operations = restOps;
      change.insertBelow = canInsertBelow(change.mod, restOps);
      change.fingerprint = copilotActions.fingerprint(change.mod, restOps);
      showPendingPreview(msg);
      renderThread({ keepScroll: true });
      syncComposerControls();
    }

    function reject(msg) {
      if ((msg?.change?.state !== "pending" && msg?.change?.state !== "conflict") || isBusy()) return;
      for (const entry of msg.change.changes?.entries || []) {
        if (entryStatus(entry) === "pending") entry.status = "rejected";
      }
      const anyAccepted = (msg.change.changes?.entries || []).some((e) => e.status === "accepted");
      msg.change.state = anyAccepted ? "accepted" : "rejected";
      msg.change.phase = "IDLE";
      msg.updatedInPlace = anyAccepted && Boolean(msg.applied);
      copilotActions.discardShadow?.();
      copilotActions.clearPreview();
      cameraFsm?.cancel?.();
      onReviewSettled?.(msg, "rejected");
      onPresenceExit?.();
      renderThread();
      panelExtras?.drainQueued((prompt) => void runTurn({ prompt }));
    }

    function keep(msg) {
      if (msg?.change?.state !== "draft" || isBusy()) return;
      msg.change.state = "kept";
      onPresenceExit?.();
      renderThread();
    }

    async function discard(msg) {
      if (msg?.change?.state !== "draft" || isBusy()) return;
      if (!(await copilotActions.undoLastTurn(msg.id))) {
        setStatusFeedback?.("문서가 바뀌어 초안을 되돌릴 수 없습니다");
        renderThread();
        return;
      }
      msg.undone = true;
      msg.change.state = "discarded";
      onPresenceExit?.({ immediate: true });
      renderThread();
      syncComposerControls?.({ forcePages: true });
    }

    return {
      showPendingPreview,
      syncOverlayState,
      itemHandlersFor,
      detectCollision,
      resolveConflict,
      reviewHandlers: {
        accept,
        "insert-below": (msg) => accept(msg, { below: true }),
        reject,
        keep,
        discard,
        keep_mine: (msg) => resolveConflict(msg, "keep_mine"),
        merge_ai: (msg) => resolveConflict(msg, "merge_ai"),
      },
    };
  }

  host.__CONSORSOFFICE_COPILOT_EDIT_MODE__ = Object.freeze({
    REVIEW,
    DRAFT,
    BULK_OVERWRITE_THRESHOLD,
    INSERT_BELOW_KIND,
    REVIEW_ACTIONS,
    DISCARDED_LABEL,
    discardedLabel,
    isExfiltrationFormula,
    requiresDestructiveApproval,
    pendingEntries,
    pendingCount,
    pendingOperations,
    adjustRemainingDocIndices,
    extractTouchedTargets,
    detectStagedCollision,
    detectConflict: detectStagedCollision,
    filterConflictingOperations,
    createChangeReviewController,
    classifyEditMode,
    canInsertBelow,
    reviewActions,
    settle,
    isDiscarded,
    toInsertBelowOperations,
    applyInserts,
  });
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
