import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { readText } from "./test-support/read-text.mjs";

// PD-544: regression guards for the shared font metrics data table and its consumers.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI = (name) => path.join(REPO, "crates/consorsoffice-app/ui", name);

test("font-metrics-data.js carries the verified hhea vertical metrics and widest digit advances", () => {
  const data = loadUiModule(UI("font-metrics-data.js"), {}).__CONSORSOFFICE_FONT_METRICS_DATA__;
  const expectedLine = {
    "맑은 고딕": 1.3301,
    "Malgun Gothic": 1.3301,
    Calibri: 1.2207,
    Aptos: 1.2207,
    "Times New Roman": 1.1499,
    Arial: 1.1499,
    Cambria: 1.1724,
    Georgia: 1.1362,
    "Apple SD Gothic Neo": 1.2,
    "Noto Sans KR": 1.448,
    "Noto Serif KR": 1.437,
    "Nanum Myeongjo": 1.25,
    "Nanum Gothic": 1.25,
    함초롬바탕: 1.3,
    함초롬돋움: 1.3,
    Tahoma: 1.207,
    Verdana: 1.2153,
    "Courier New": 1.1328,
    "Trebuchet MS": 1.1611,
    "Helvetica Neue": 1.193,
    바탕: 1.1416,
    굴림: 1.1416,
    돋움: 1.1416,
    궁서: 1.1416,
  };
  for (const [name, value] of Object.entries(expectedLine)) {
    assert.equal(data.fontLineMetric(name), value, `${name} vertical metric`);
  }
  assert.equal(data.DEFAULT_LINE_METRIC, 1.3301);
  assert.equal(data.FALLBACK_LINE_METRIC, 1.2);
  assert.equal(data.fontLineMetric("'Missing Face', 'Cambria', serif"), 1.1724);

  const expectedDigits = {
    "맑은 고딕": 1128,
    calibri: 1038,
    carlito: 1038,
    cambria: 1134,
    caladea: 1134,
    arial: 1139,
    "times new roman": 1024,
    "courier new": 1229,
    verdana: 1302,
    tahoma: 1118,
    georgia: 1257,
    "trebuchet ms": 1074,
    aptos: 1094,
    "aptos narrow": 1038,
    "aptos display": 1071,
    "aptos mono": 1229,
    "aptos serif": 1120,
  };
  for (const [name, value] of Object.entries(expectedDigits)) {
    assert.equal(data.DIGIT_ADVANCES[name], value, `${name} digit advance`);
  }
  assert.equal(data.DEFAULT_DIGIT_ADVANCE, 1038);
  assert.equal(data.DRAWINGML_SINGLE_LINE_FACTOR, 1.2);
});

test("Rust and WebUI digit advance tables stay in sync with the shared data table", () => {
  const data = loadUiModule(UI("font-metrics-data.js"), {}).__CONSORSOFFICE_FONT_METRICS_DATA__;
  const rust = readText(path.join(REPO, "crates/consorsoffice-formats/src/sheet_digit_width.rs"));
  assert.match(rust, /const MALGUN_ADVANCE: u16 = 1128;/);
  const rows = [...rust.matchAll(/^\s*\("([^"]+)",\s*(CALIBRI_ADVANCE|MALGUN_ADVANCE|\d+)\),?$/gm)];
  assert.ok(rows.length >= 20, "DIGIT_ADVANCES table rows found");
  for (const [, name, raw] of rows) {
    const advance = raw === "CALIBRI_ADVANCE" ? 1038 : raw === "MALGUN_ADVANCE" ? 1128 : Number(raw);
    assert.equal(data.DIGIT_ADVANCES[name], advance, `Rust table ${name}`);
  }
  const sheet = loadUiModule(UI("sheet-size-dialogs.js"), {});
  const units = sheet.__CONSORSOFFICE_SHEET_COL_UNITS__;
  assert.equal(units.workbookDigitPx(), 8, "Malgun Gothic 11 pt gives an 8 px digit");
  const published = units.charsToPx(8.38);
  assert.equal(published, 67, "8.38 characters at the 8 px digit round to 67 px");
});

test("CSS defaults, script order and rendering line factors use the shared metrics", () => {
  const data = loadUiModule(UI("font-metrics-data.js"), {}).__CONSORSOFFICE_FONT_METRICS_DATA__;
  const css = readText(UI("content.css"));
  assert.match(css, new RegExp(`--doc-line-metric:\\s*${data.DEFAULT_LINE_METRIC};`));
  assert.match(css, new RegExp(`var\\(--doc-line-metric,\\s*${data.DEFAULT_LINE_METRIC}\\)`));

  const html = readText(UI("index.html"));
  const chunkManifest = JSON.parse(readText(UI("chunks/manifest.json")));
  const chunkBySource = new Map();
  for (const chunk of chunkManifest.chunks || []) {
    for (const file of chunk.files || []) chunkBySource.set(file, chunk.output);
  }
  const dataAt = html.indexOf('<script src="./font-metrics-data.js"></script>');
  assert.ok(dataAt > 0, "index.html loads the metrics data table");
  for (const consumer of ["doc-line-spacing.js", "sheet-size-dialogs.js", "sheet-row-fit.js", "slide-fx.js", "slide-textwarp.js", "layout-lint-engine.js"]) {
    const scriptRef = chunkBySource.get(consumer) || consumer;
    const at = html.indexOf(`<script src="./${scriptRef}"></script>`);
    assert.ok(at > dataAt, `${consumer} (via ./${scriptRef}) loads after the metrics data table`);
  }

  const lint = readText(UI("layout-lint-engine.js"));
  assert.doesNotMatch(lint, /fontPt \* 1\.25/, "layout lint uses the DrawingML line factor");
  const pdfSlide = readText(path.join(REPO, "crates/consorsoffice-formats/src/slide_engine/pdf.rs"));
  assert.match(pdfSlide, /use super::oss_backend::/);
  assert.match(pdfSlide, /export_pptx_to_pdf_with_layout/);
  assert.doesNotMatch(pdfSlide, /\bpptx5\b/);
  assert.doesNotMatch(pdfSlide, /st\.pt \* 1\.28/);
});
