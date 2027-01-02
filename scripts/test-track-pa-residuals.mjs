import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadUiModule } from "./test-support/load-ui-module.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI = (name) => path.join(REPO, "crates/consorsoffice-app/ui", name);

// ---------------------------------------------------------------------------
// 1. Deliverable 1B: verifyDocNumbersTool Map index equivalence & scan count reduction
// ---------------------------------------------------------------------------

test("verifyDocNumbersTool matches reference oracle across multi-table docs with deterministic scan count reduction", async () => {
  const env = {};
  loadUiModule(UI("copilot-text.js"), env);
  loadUiModule(UI("copilot-diff.js"), env);
  loadUiModule(UI("copilot-ext-ops.js"), env);

  // Build 12 tables x 10 numeric rows + 1 header + 1 total row across 120 paragraphs,
  // with surrounding body paragraphs citing multiple numbers each.
  const blocks = [];
  const makeCell = (text) => ({ textContent: text });
  const makeRow = (cells) => ({
    querySelectorAll: (sel) => (sel.includes("td") ? cells.map(makeCell) : []),
  });
  const makeTable = (rows) => ({
    tagName: "TABLE",
    classList: { contains: () => false },
    querySelectorAll: (sel) => (sel === "tr" ? rows.map(makeRow) : []),
  });
  const makePara = (text) => ({
    tagName: "P",
    textContent: text,
  });

  const TEAM_NAMES = ["가팀", "나팀", "다팀", "라팀", "마팀", "바팀", "사팀", "아팀", "자팀", "차팀"];
  const UNIT_TAGS = ["갑", "을", "병", "정", "무", "기", "경", "신", "임", "계"];

  for (let t = 0; t < 10; t += 1) {
    const base = (t + 1) * 100;
    blocks.push(makePara(`항목표 ${UNIT_TAGS[t]} (단위: 천원)`));
    const tableRows = [["부서", "상반기", "하반기", "합계"]];
    let col1Sum = 0;
    let col2Sum = 0;
    for (let r = 0; r < 10; r += 1) {
      const v1 = base + r * 7 + 1;
      const v2 = base + r * 11 + 3;
      col1Sum += v1;
      col2Sum += v2;
      tableRows.push([`${UNIT_TAGS[t]}${TEAM_NAMES[r]}`, String(v1), String(v2), String(v1 + v2)]);
    }
    tableRows.push(["합계", String(col1Sum), String(col2Sum), String(col1Sum + col2Sum)]);
    blocks.push(makeTable(tableRows));

    // Body paragraphs citing exact matches and one deliberate total mismatch
    blocks.push(makePara(`상반기 집행액은 ${col1Sum}천원으로 집계되었다.`));
    blocks.push(makePara(`하반기 합계는 ${col2Sum + 55}천원으로 보고되었다.`));
    blocks.push(makePara(`참고로 ${UNIT_TAGS[t]}가팀 소계는 ${(base + 1) + (base + 3)}천원이다.`));
    // Pad paragraphs so adjacent tables sit outside each other's +-12 paragraph proximity window
    for (let pad = 0; pad < 10; pad += 1) {
      blocks.push(makePara(`일반 설명 문단 ${UNIT_TAGS[t]} 수치 999999와 888888 언급.`));
    }
  }

  const fakeDoc = {
    getElementById: (id) => (id === "doc-editor" ? { children: blocks } : null),
  };
  const extOps = env.__CONSORSOFFICE_CREATE_COPILOT_EXT_OPS__({
    document: fakeDoc,
    getHwpHost: () => null,
  });

  const res = await extOps.verifyDocNumbersTool("DOC", { startIndex: 0, endIndex: 199 });
  assert.equal(res.tablesChecked, 10);
  assert.equal(res.ok, false, "deliberate body total mismatches must be detected");

  const bodyMatches = res.matched.filter((m) => m.kind === "body_vs_table_sum");
  const bodyMismatches = res.mismatched.filter((m) => m.kind === "body_vs_table_sum");
  assert.equal(bodyMatches.length, 20, "10 upper-half matches + 10 row-label matches");
  assert.equal(bodyMismatches.length, 10, "10 deliberate lower-half total mismatches");
  for (let t = 0; t < 10; t += 1) {
    assert.equal(bodyMismatches[t].delta, 55, `table ${t} mismatch delta must be exactly +55`);
  }

  // Verify 100% exact equivalence against a naive O(P*N*T) reference oracle on the same tableSums.
  const BODY_TOTAL_HINT_RE = /(?:합계|총계|소계|총액|총\s*\d|계\s*[:=]?\s*\d|total|sum)/i;
  const numbersMatchOracle = (aRaw, aScale, bRaw, bScale) => {
    const tol = (x, y) => Math.abs(x - y) <= Math.max(1e-6, Math.max(Math.abs(x), Math.abs(y)) * 1e-6);
    return tol(aRaw * aScale, bRaw * bScale) || tol(aRaw, bRaw);
  };
  const parseNumOracle = (tok) => {
    const scale = tok.endsWith("천원") ? 1e3 : 1;
    const rawValue = Number(tok.replace(/[^\d.-]/g, ""));
    return { rawValue, scale };
  };
  const oracleMatched = [];
  const oracleMismatched = [];
  let naiveChecks = 0;
  for (let i = 0; i < blocks.length; i += 1) {
    if (blocks[i].tagName === "TABLE") continue;
    const text = blocks[i].textContent;
    const tokens = text.match(/\d+(?:,\d{3})*(?:천원)?/g) || [];
    const hasTotalHint = BODY_TOTAL_HINT_RE.test(text);
    for (const tok of tokens) {
      const num = parseNumOracle(tok);
      const nearTables = res.tableSums.filter((ts) => Math.abs(ts.paragraphIndex - i) <= 12);
      if (nearTables.length === 0) continue;
      const labelTargets = nearTables.filter((ts) => {
        const clean = ts.label.replace(/\([^)]*\)/g, "").trim();
        return clean.length >= 2 && text.includes(clean);
      });
      const candidates = labelTargets.length > 0 ? labelTargets : (hasTotalHint ? nearTables : []);
      if (candidates.length === 0) continue;
      let hit = null;
      for (const ts of candidates) {
        naiveChecks += 1;
        if (numbersMatchOracle(ts.sum, ts.scale, num.rawValue, num.scale)) {
          hit = ts;
          break;
        }
      }
      if (hit) {
        oracleMatched.push({ tableIndex: hit.tableIndex, label: hit.label, expected: hit.sum, actual: num.rawValue, paragraphIndex: i });
      } else if (hasTotalHint) {
        const ref = candidates[0];
        oracleMismatched.push({ tableIndex: ref.tableIndex, label: ref.label, expected: ref.sum, actual: num.rawValue, delta: num.rawValue - ref.sum, paragraphIndex: i });
      }
    }
  }
  assert.deepEqual(
    bodyMatches.map(({ tableIndex, label, expected, actual, paragraphIndex }) => ({ tableIndex, label, expected, actual, paragraphIndex })),
    oracleMatched,
    "Map-indexed verifyDocNumbersTool matched results must equal naive O(P*N*T) oracle",
  );
  assert.deepEqual(
    bodyMismatches.map(({ tableIndex, label, expected, actual, delta, paragraphIndex }) => ({ tableIndex, label, expected, actual, delta, paragraphIndex })),
    oracleMismatched,
    "Map-indexed verifyDocNumbersTool mismatched results must equal naive O(P*N*T) oracle",
  );

  // Deterministic scan count reduction: Map index checks far fewer candidates than naive scan across all tableSums.
  const naiveFullTableScans = 80 * res.tableSums.length;
  assert.ok(res.scanStats && typeof res.scanStats.candidateChecks === "number", "exposes deterministic scanStats");
  assert.ok(
    res.scanStats.candidateChecks < naiveChecks && res.scanStats.candidateChecks < naiveFullTableScans / 20,
    `Map index must cut candidateChecks (${res.scanStats.candidateChecks} vs naive candidates=${naiveChecks}, full=${naiveFullTableScans})`,
  );
  assert.ok(res.scanStats.indexLookups > 0, "Map index lookups performed");

  // Negative power-of-two boundary regression: -1024 (-2^10, bucket 10:-65536) vs -1023.9999995 (bucket 9:-131072)
  // Both directions must match within 1e-6 relative tolerance just like the brute-force oracle.
  const negBoundaryBlocks = [
    makePara("음수 경계표"),
    makeTable([
      ["항목", "차액", "보정"],
      ["A", "-512", "-511.9999995"],
      ["B", "-512", "-512"],
      ["합계", "-1024", "-1023.9999995"],
    ]),
    makePara("차액 합계는 -1023.9999995로 확인되었다."),
    makePara("보정 합계는 -1024로 확인되었다."),
  ];
  const negExtOps = env.__CONSORSOFFICE_CREATE_COPILOT_EXT_OPS__({
    document: { getElementById: (id) => (id === "doc-editor" ? { children: negBoundaryBlocks } : null) },
    getHwpHost: () => null,
  });
  const negRes = await negExtOps.verifyDocNumbersTool("DOC", { startIndex: 0, endIndex: 10 });
  assert.equal(negRes.ok, true, `negative power-of-two boundary must match in both directions: ${JSON.stringify(negRes.mismatched)}`);
  assert.equal(negRes.matched.filter((m) => m.kind === "body_vs_table_sum").length, 2);
  assert.equal(negRes.mismatched.length, 0);
});

// ---------------------------------------------------------------------------
// 2. Deliverable 2: sheet.unmerge_fill formula relative-row shifting & normalize_number_clean
// ---------------------------------------------------------------------------

test("sheet.unmerge_fill shifts relative rows accurately with and without sheet-ref-tokens and preserves $row, functions, and strings", async () => {
  for (const loadRefTokens of [true, false]) {
    const env = {};
    loadUiModule(UI("sheet-refs.js"), env);
    loadUiModule(UI("sheet-utils.js"), env);
    loadUiModule(UI("sheet-names.js"), env);
    if (loadRefTokens) loadUiModule(UI("sheet-ref-tokens.js"), env);
    loadUiModule(UI("sheet-layout.js"), env);
    loadUiModule(UI("copilot-sheet-ops.js"), env);

    const opsApi = env.__CONSORSOFFICE_COPILOT_SHEET_OPS__;
    const layout = env.__CONSORSOFFICE_SHEET_LAYOUT__;

    // Direct helper test: protects string literals ("A1") and function names (LOG10),
    // and shifts sheet-prefixed refs (=Sheet2!B2, ='Sheet 2'!B2) consistently with and without sheet-ref-tokens.
    assert.equal(
      opsApi.shiftFormulaRelativeRows('=LOG10(B2)+$C$2+"A1"+SUM(D2:D$5)+Sheet2!B2+\'Sheet 2\'!E2', 2),
      '=LOG10(B4)+$C$2+"A1"+SUM(D4:D$5)+Sheet2!B4+\'Sheet 2\'!E4',
      `shiftFormulaRelativeRows with loadRefTokens=${loadRefTokens}`,
    );

    // 2D merge A2:B4 with formula anchor and vertical merge C2:C4 with literal anchor
    const sheetDataStore = {
      Sheet1: {
        A2: { value: "42", formula: "=D2*$E$1+LOG10(F2)" },
        C2: { value: "기획팀", formula: "" },
      },
    };
    layout.addMerge("Sheet1", 2, 1, 4, 2); // A2:B4
    layout.addMerge("Sheet1", 2, 3, 4, 3); // C2:C4

    const res = await opsApi.executeVectorSheetOp(
      "sheet.unmerge_fill",
      { range: "A2:C4", sheet: "Sheet1" },
      { sheetName: "Sheet1", sheetDataStore, sheetRowCounts: { Sheet1: 12 }, locations: [] },
    );

    assert.equal(res.changedCount, 7, "5 cells from A2:B4 + 2 cells from C2:C4");
    assert.equal(layout.mergesIn("Sheet1", 1, 1, 10, 5).length, 0);
    // Anchor row (delta=0): B2 keeps formula at row 2
    assert.equal(sheetDataStore.Sheet1.B2.formula, "=D2*$E$1+LOG10(F2)");
    // Row 3 (delta=1)
    assert.equal(sheetDataStore.Sheet1.A3.formula, "=D3*$E$1+LOG10(F3)");
    assert.equal(sheetDataStore.Sheet1.B3.formula, "=D3*$E$1+LOG10(F3)");
    assert.equal(sheetDataStore.Sheet1.A3.value, "", "stale cached anchor value cleared for shifted formula");
    // Row 4 (delta=2)
    assert.equal(sheetDataStore.Sheet1.A4.formula, "=D4*$E$1+LOG10(F4)");
    assert.equal(sheetDataStore.Sheet1.B4.formula, "=D4*$E$1+LOG10(F4)");
    // Literal merge filled verbatim
    assert.equal(sheetDataStore.Sheet1.C3.value, "기획팀");
    assert.equal(sheetDataStore.Sheet1.C4.value, "기획팀");

    // Explicit op.merges fallback when layout has no stored merges
    const explicitStore = {
      Sheet1: {
        A5: { value: "", formula: "=B5+1" },
      },
    };
    const explicitRes = await opsApi.executeVectorSheetOp(
      "sheet.unmerge_fill",
      { range: "A5:A7", sheet: "Sheet1", merges: [{ r1: 5, c1: 1, r2: 7, c2: 1 }] },
      { sheetName: "Sheet1", sheetDataStore: explicitStore, sheetRowCounts: { Sheet1: 12 }, locations: [] },
    );
    assert.equal(explicitRes.changedCount, 2);
    assert.equal(explicitStore.Sheet1.A6.formula, "=B6+1");
    assert.equal(explicitStore.Sheet1.A7.formula, "=B7+1");
  }
});

test("normalize_number_clean handles ₩(1,200), 천 suffix, Korean accounting triangles, percentages, targetUnit, and fails closed on invalid strings", async () => {
  const env = {};
  loadUiModule(UI("sheet-refs.js"), env);
  loadUiModule(UI("sheet-utils.js"), env);
  loadUiModule(UI("sheet-names.js"), env);
  loadUiModule(UI("copilot-sheet-ops.js"), env);
  const opsApi = env.__CONSORSOFFICE_COPILOT_SHEET_OPS__;

  const cases = [
    ["₩(1,200)", null, "-1200"],
    ["₩ (1,200)", null, "-1200"],
    ["(₩1,200)", null, "-1200"],
    ["KRW (1,200)", null, "-1200"],
    ["₩(1,200)원", null, "-1200"],
    ["12.5천", null, "12500"],
    ["12.5천원", null, "12500"],
    ["₩(12.5천)", null, "-12500"],
    ["₩(12.5)천", null, "-12500"],
    ["(1,200)천", null, "-1200000"],
    ["△1,200", null, "-1200"],
    ["▲₩50천", null, "-50000"],
    ["3.5백만원", null, "3500000"],
    ["2억", null, "200000000"],
    ["12.5%", null, "0.125"],
    ["(12.5%)", null, "-0.125"],
    ["12.5%", "thousand", "0.125"],
    ["5,000,000원", "million", "5"],
    ["250,000", "thousand", "250"],
    ["1,200 KRW", null, "1200"],
  ];

  for (const [input, targetUnit, expected] of cases) {
    const res = opsApi.applyJsNormalizer(input, "number_clean", targetUnit);
    assert.equal(res.warned, false, `unexpected warning for ${input}: ${res.reason}`);
    assert.equal(res.value, expected, `input=${input} targetUnit=${targetUnit}`);
  }

  // End-to-end executeVectorSheetOp forwards op.targetUnit
  const store = {
    Sheet1: {
      A1: { value: "₩(1,200)", formula: "" },
      A2: { value: "12.5천", formula: "" },
      A3: { value: "500만원", formula: "" },
      A4: { value: "₩()", formula: "" },
      A5: { value: "천", formula: "" },
    },
  };
  const vecRes = await opsApi.executeVectorSheetOp(
    "sheet.normalize_column",
    { range: "A1:A5", normalizer: "number_clean", targetUnit: "thousand", sheet: "Sheet1" },
    { sheetName: "Sheet1", sheetDataStore: store, sheetRowCounts: { Sheet1: 12 }, locations: [] },
  );
  assert.equal(store.Sheet1.A1.value, "-1.2");
  assert.equal(store.Sheet1.A2.value, "12.5");
  assert.equal(store.Sheet1.A3.value, "5000");
  // Fail-closed invalid values remain untouched and emit coercionWarnings
  assert.equal(store.Sheet1.A4.value, "₩()");
  assert.equal(store.Sheet1.A5.value, "천");
  assert.equal(vecRes.coercionWarnings.length, 2);
});

// ---------------------------------------------------------------------------
// 3. Deliverable 3: HWP Studio highlight pill uses CSS tokens only (no inline hex/rgba)
// ---------------------------------------------------------------------------

test("HWP Studio copilot-bridge highlight overlay and floating pill use CSS tokens defined in eo-overrides.css with zero inline hex/rgba literals", async () => {
  const bridge = await import("../apps/hwp-studio/src/embed/copilot-bridge.ts");
  const eoOverridesCss = fs.readFileSync(path.join(REPO, "apps/hwp-studio/src/eo-overrides.css"), "utf8");

  const created = [];
  const host = {
    container: {
      querySelector: () => null,
      appendChild(el) { created.push(el); },
    },
    createElement(tag) {
      const attrs = {};
      return {
        tag,
        attributes: attrs,
        textContent: "",
        style: {},
        setAttribute(k, v) { attrs[k] = String(v); },
        remove() {},
      };
    },
    getParagraphRect: () => ({ left: 16, top: 48, width: 280, height: 22, visible: true }),
  };
  const wasm = {
    pageCount: 1,
    documentGeneration: 1,
    getSectionCount: () => 1,
    getParagraphCount: () => 2,
    getParagraphLength: () => 5,
    getTextRange: () => "hello",
    getControlTextPositions: () => [],
    replaceText: () => ({ ok: true }),
    insertText: () => ({ ok: true }),
    deleteText: () => ({ ok: true }),
    splitParagraph: () => ({ ok: true }),
    mergeParagraph: () => ({ ok: true }),
  };

  const hl = bridge.createHighlightController(host);
  const referencedVars = new Set();
  for (const kind of ["read", "edit", "verify"]) {
    created.length = 0;
    hl.highlightTarget(wasm, bridge.parseHighlightTargetParams({ paragraphIndex: 0, label: "검증 중", kind }));
    assert.equal(created.length, 2, `kind=${kind} creates box + pill`);
    for (const el of created) {
      for (const [prop, val] of Object.entries(el.style)) {
        const str = String(val);
        assert.doesNotMatch(str, /#[0-9a-fA-F]{3,8}\b/, `${kind} ${el.tag} style.${prop} must not contain inline hex: ${str}`);
        assert.doesNotMatch(str, /\brgba?\s*\(/i, `${kind} ${el.tag} style.${prop} must not contain inline rgb/rgba: ${str}`);
        for (const m of str.matchAll(/var\((--eo-copilot-hl-[a-z0-9-]+)\)/g)) {
          referencedVars.add(m[1]);
        }
      }
    }
  }
  assert.ok(referencedVars.size >= 11, `expected >= 11 --eo-copilot-hl-* tokens referenced, got ${referencedVars.size}`);
  for (const token of referencedVars) {
    assert.ok(
      eoOverridesCss.includes(`${token}:`),
      `CSS token ${token} referenced by copilot-bridge.ts must be defined in apps/hwp-studio/src/eo-overrides.css`,
    );
  }
});

// ---------------------------------------------------------------------------
// 4. Deliverable 4B: layout-lint-engine.js Onnara e-approval preflight check
// ---------------------------------------------------------------------------

test("layout-lint-engine.js lintOnnaraPreflight checks 5 MB budget, non-embedded fonts, and multi-page table repeat headers", () => {
  const env = {};
  loadUiModule(UI("layout-lint-engine.js"), env);
  const lintEng = env.__CONSORSOFFICE_LAYOUT_LINT_ENGINE__;
  assert.equal(typeof lintEng.lintOnnaraPreflight, "function");
  assert.equal(lintEng.ONNARA_MAX_ATTACHMENT_BYTES, 5 * 1024 * 1024);
  assert.equal(lintEng.ONNARA_MULTIPAGE_TABLE_MIN_ROWS, 15);

  const makeTableEl = (rowCount, { withThead = false, headerRowsAttr = null, repeatHeaderAttr = null } = {}) => {
    const trs = Array.from({ length: rowCount }, () => ({ tagName: "TR", dataset: {} }));
    const thead = withThead ? { querySelectorAll: (sel) => (sel === "tr" ? [trs[0]] : []) } : null;
    const dataset = {};
    if (headerRowsAttr !== null) dataset.eoHeaderRows = String(headerRowsAttr);
    if (repeatHeaderAttr !== null) dataset.eoRepeatHeader = String(repeatHeaderAttr);
    return {
      tagName: "TABLE",
      dataset,
      style: {},
      getAttribute: () => null,
      querySelector: (sel) => (sel === "thead" ? thead : null),
      querySelectorAll: (sel) => (sel === "tr" ? trs : []),
    };
  };

  // Failing document: >5 MB, non-embedded font, 16-row table without repeat header
  const badPara = {
    tagName: "P",
    dataset: { eoFont: "CustomMinistryFont" },
    style: { fontFamily: "'CustomMinistryFont', sans-serif" },
    getAttribute: () => null,
    querySelectorAll: () => [],
  };
  const badTable = makeTableEl(16);
  const badEditor = {
    children: [badPara, badTable],
    querySelectorAll: () => [],
  };

  const failReport = lintEng.lintOnnaraPreflight(badEditor, {
    documentBytes: 5 * 1024 * 1024 + 512,
  });
  assert.equal(failReport.ok, false);
  assert.equal(failReport.attachmentBudgetExceeded, true);
  assert.deepEqual(failReport.nonEmbeddedFonts, ["CustomMinistryFont"]);
  assert.deepEqual(failReport.missingRepeatHeaderTables, [1]);
  assert.equal(failReport.issueCount, 3);

  // Passing document: <=5 MB, standard Korean font + embedded custom font, 16-row table WITH thead/repeat header
  const goodPara = {
    tagName: "P",
    dataset: { eoFont: "함초롬바탕" },
    style: { fontFamily: "CustomMinistryFont" },
    getAttribute: () => null,
    querySelectorAll: () => [],
  };
  const goodTable = makeTableEl(16, { withThead: true });
  const goodTableAttr = makeTableEl(20, { headerRowsAttr: 1 });
  const goodEditor = {
    children: [goodPara, goodTable, goodTableAttr],
    querySelectorAll: () => [],
  };
  const passReport = lintEng.lintOnnaraPreflight(goodEditor, {
    documentBytes: 2 * 1024 * 1024,
    embeddedFonts: ["CustomMinistryFont"],
  });
  assert.equal(passReport.ok, true, JSON.stringify(passReport.issues));
  assert.equal(passReport.attachmentBudgetExceeded, false);
  assert.deepEqual(passReport.nonEmbeddedFonts, []);
  assert.deepEqual(passReport.missingRepeatHeaderTables, []);
});
