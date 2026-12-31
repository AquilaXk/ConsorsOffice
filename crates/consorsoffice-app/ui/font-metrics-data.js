(function (host) {
  "use strict";

  // Shared rendering metrics data table (PD-544). The renderers read font and line metrics from here instead of
  // keeping private copies: one row per face family, with the names the document and workbook formats use.
  // - vertical metrics: hhea ascender, descender and lineGap over unitsPerEm (ECMA-376-1 §17.3.1.33 auto spacing)
  // - widestDigit: the widest advance of the digits 0..9, in 1/2048 em (ECMA-376-1 §18.3.1.13 col width)
  // The values are facts of the font files and the specifications, kept as data; no font outlines are included.
  const FONT_ROWS = Object.freeze([
    Object.freeze({ names: ["맑은 고딕", "malgun gothic"], unitsPerEm: 2048, ascent: 2229, descent: 495, lineGap: 0, widestDigit: 1128 }),
    Object.freeze({ names: ["calibri", "carlito"], unitsPerEm: 2048, ascent: 1536, descent: 512, lineGap: 452, widestDigit: 1038 }),
    Object.freeze({ names: ["aptos"], unitsPerEm: 2048, ascent: 1923, descent: 577, lineGap: 0, widestDigit: 1094 }),
    Object.freeze({ names: ["aptos display"], unitsPerEm: 2048, ascent: 1923, descent: 577, lineGap: 0, widestDigit: 1071 }),
    Object.freeze({ names: ["aptos narrow"], unitsPerEm: 2048, ascent: 1923, descent: 577, lineGap: 0, widestDigit: 1038 }),
    Object.freeze({ names: ["aptos mono"], unitsPerEm: 2048, ascent: 1923, descent: 577, lineGap: 0, widestDigit: 1229 }),
    Object.freeze({ names: ["aptos serif"], unitsPerEm: 2048, ascent: 1923, descent: 577, lineGap: 0, widestDigit: 1120 }),
    Object.freeze({ names: ["times new roman", "tinos", "liberation serif"], unitsPerEm: 2048, ascent: 1825, descent: 443, lineGap: 87, widestDigit: 1024 }),
    Object.freeze({ names: ["arial", "helvetica", "liberation sans"], unitsPerEm: 2048, ascent: 1854, descent: 434, lineGap: 67, widestDigit: 1139 }),
    Object.freeze({ names: ["cambria", "caladea"], unitsPerEm: 2048, ascent: 1946, descent: 455, lineGap: 0, widestDigit: 1134 }),
    Object.freeze({ names: ["georgia"], unitsPerEm: 2048, ascent: 1878, descent: 449, lineGap: 0, widestDigit: 1257 }),
    Object.freeze({ names: ["verdana"], unitsPerEm: 2048, ascent: 2059, descent: 430, lineGap: 0, widestDigit: 1302 }),
    Object.freeze({ names: ["tahoma"], unitsPerEm: 2048, ascent: 2049, descent: 423, lineGap: 0, widestDigit: 1118 }),
    Object.freeze({ names: ["courier new", "liberation mono", "cousine"], unitsPerEm: 2048, ascent: 1705, descent: 615, lineGap: 0, widestDigit: 1229 }),
    Object.freeze({ names: ["trebuchet ms"], unitsPerEm: 2048, ascent: 1923, descent: 455, lineGap: 0, widestDigit: 1074 }),
    Object.freeze({ names: ["apple sd gothic neo"], unitsPerEm: 1000, ascent: 900, descent: 300, lineGap: 0 }),
    Object.freeze({ names: ["noto sans kr"], unitsPerEm: 1000, ascent: 1160, descent: 288, lineGap: 0 }),
    // Decoded directly from bundled assets/fonts/*.woff2 (OFL-1.1) via ttf-parser.
    Object.freeze({ names: ["noto serif kr", "noto serif kr extralight"], unitsPerEm: 1000, ascent: 1151, descent: 286, lineGap: 0 }),
    Object.freeze({ names: ["nanum myeongjo", "nanummyeongjo", "나눔명조"], unitsPerEm: 1024, ascent: 819, descent: 205, lineGap: 256 }),
    Object.freeze({ names: ["nanum gothic", "nanumgothic", "나눔고딕"], unitsPerEm: 1000, ascent: 856, descent: 144, lineGap: 250 }),
    Object.freeze({ names: ["helvetica neue"], unitsPerEm: 1000, ascent: 952, descent: 213, lineGap: 28 }),
    Object.freeze({ names: ["함초롬바탕", "hcr batang"], unitsPerEm: 1000, ascent: 1070, descent: 230, lineGap: 0 }),
    Object.freeze({ names: ["함초롬돋움", "hcr dotum"], unitsPerEm: 1000, ascent: 1070, descent: 230, lineGap: 0 }),
    Object.freeze({ names: ["바탕", "batang"], unitsPerEm: 1024, ascent: 1024, descent: 145, lineGap: 0 }),
    Object.freeze({ names: ["굴림", "gulim"], unitsPerEm: 1024, ascent: 1024, descent: 145, lineGap: 0 }),
    Object.freeze({ names: ["돋움", "dotum"], unitsPerEm: 1024, ascent: 1024, descent: 145, lineGap: 0 }),
    Object.freeze({ names: ["궁서", "gungsuh"], unitsPerEm: 1024, ascent: 1024, descent: 145, lineGap: 0 }),
  ]);

  const round4 = (value) => Math.round(value * 10000) / 10000;
  const lineMetrics = {};
  const digitAdvances = {};
  for (const row of FONT_ROWS) {
    const ratio = round4((row.ascent + row.descent + row.lineGap) / row.unitsPerEm);
    for (const name of row.names) {
      lineMetrics[name] = ratio;
      if (row.widestDigit !== undefined) digitAdvances[name] = row.widestDigit;
    }
  }
  const FONT_LINE_METRICS = Object.freeze(lineMetrics);
  const DIGIT_ADVANCES = Object.freeze(digitAdvances);
  const DEFAULT_LINE_METRIC = FONT_LINE_METRICS["맑은 고딕"];
  const FALLBACK_LINE_METRIC = 1.2;

  // ECMA-376-1 §17.3.1.33 auto line spacing selects the font's own vertical metric; a stack uses its first known face.
  function fontLineMetric(fontFamily) {
    const raw = String(fontFamily || "").trim();
    if (!raw) return DEFAULT_LINE_METRIC;
    const parts = raw.split(",").map((p) => p.trim().replace(/^["']|["']$/g, "").toLowerCase()).filter(Boolean);
    if (parts.length === 0) return DEFAULT_LINE_METRIC;
    for (const name of parts) {
      if (Object.hasOwn(FONT_LINE_METRICS, name)) return FONT_LINE_METRICS[name];
    }
    return FALLBACK_LINE_METRIC;
  }

  host.__CONSORSOFFICE_FONT_METRICS_DATA__ = Object.freeze({
    FONT_ROWS,
    FONT_LINE_METRICS,
    DIGIT_ADVANCES,
    DEFAULT_LINE_METRIC,
    FALLBACK_LINE_METRIC,
    DEFAULT_DIGIT_ADVANCE: 1038,
    UNITS_PER_EM: 2048,
    MAX_DIGIT_PX: 64,
    DEFAULT_FONT_SIZE_PT: 11,
    WORD_DEFAULT_LINE_MULTIPLIER: 1.08,
    PAGES_DEFAULT_LINE_HEIGHT: 1.2,
    DRAWINGML_SINGLE_LINE_FACTOR: 1.2,
    DEFAULT_LINE_HEIGHT_FACTOR: 1.2,
    SHEET_WRAP_PAD_V: 3,
    fontLineMetric,
  });
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
