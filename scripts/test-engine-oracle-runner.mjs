// Unit & contract tests for the Step 2 Tier-2 engine oracle corpus, fontconfig template,
// runner logic, and scheduled/manual CI workflow (PD-1216).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import {
  DEFAULT_FONTS_CONF_REL,
  DEFAULT_MANIFEST_REL,
  buildSummaryReport,
  dumpSpecForFormat,
  evaluateOracleDocument,
  inspectDumpContent,
  inspectPngInkMetrics,
  loadManifest,
  parseBboxWordCount,
  parseCliArgs,
  parsePdfPageCount,
  renderEffectiveFontsConf,
  selectDocuments,
  sha256File,
} from "./oracle/run-tier2-oracle.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function makeSyntheticRgbPng(width, height, paintPixel) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (width * 3 + 1);
    raw[rowStart] = 0; // filter None
    for (let x = 0; x < width; x += 1) {
      const [r, g, b] = paintPixel(x, y);
      raw[rowStart + 1 + x * 3] = r;
      raw[rowStart + 1 + x * 3 + 1] = g;
      raw[rowStart + 1 + x * 3 + 2] = b;
    }
  }
  const idat = deflateSync(raw);
  return Buffer.concat([sig, pngChunk("IHDR", ihdr), pngChunk("IDAT", idat), pngChunk("IEND", Buffer.alloc(0))]);
}

test("engine-oracle manifest covers 30 verified documents without duplicating real-corpus files", () => {
  const manifest = loadManifest(path.join(REPO, DEFAULT_MANIFEST_REL));
  assert.equal(manifest.total, 30);
  assert.deepEqual(manifest.counts, { docx: 10, pptx: 10, xlsx: 10 });
  assert.equal(manifest.documents.length, 30);

  const ids = new Set();
  const formatCounts = { docx: 0, pptx: 0, xlsx: 0 };
  let syntheticCount = 0;
  let realCorpusRefCount = 0;

  for (const doc of manifest.documents) {
    assert.equal(ids.has(doc.id), false, `duplicate corpus id ${doc.id}`);
    ids.add(doc.id);
    formatCounts[doc.format] += 1;

    const full = path.join(REPO, doc.path);
    assert.ok(fs.existsSync(full), `manifest document exists on disk: ${doc.path}`);
    assert.equal(fs.statSync(full).size, doc.bytes, `${doc.id} byte length matches`);
    assert.equal(sha256File(full), doc.sha256, `${doc.id} sha256 matches`);

    if (doc.path.startsWith("fixtures/engine-oracle/corpus/")) syntheticCount += 1;
    else if (doc.path.startsWith("fixtures/real-corpus/")) realCorpusRefCount += 1;
    else assert.fail(`unexpected corpus path root for ${doc.id}: ${doc.path}`);

    assert.equal(doc.dumpKind, dumpSpecForFormat(doc.format).kind);
  }

  assert.deepEqual(formatCounts, { docx: 10, pptx: 10, xlsx: 10 });
  assert.equal(syntheticCount, 7, "only the 7 synthetic KR/CJK OOXML files live under fixtures/engine-oracle/corpus/");
  assert.equal(realCorpusRefCount, 23, "the remaining 23 documents link directly to fixtures/real-corpus/");
});

test("selectDocuments balances formats across --sample N and filters by format/id", () => {
  const manifest = loadManifest(path.join(REPO, DEFAULT_MANIFEST_REL));
  const sample3 = selectDocuments(manifest.documents, { sample: 3 });
  assert.deepEqual(
    sample3.map((d) => d.id),
    ["docx-01", "pptx-01", "xlsx-01"],
    "--sample 3 picks 1 KR/CJK doc from each OOXML format",
  );
  assert.ok(sample3.every((d) => d.expectCjkPixels === true));

  const xlsxOnly = selectDocuments(manifest.documents, { format: "xlsx" });
  assert.equal(xlsxOnly.length, 10);
  const byId = selectDocuments(manifest.documents, { ids: ["docx-02", "xlsx-09"] });
  assert.deepEqual(byId.map((d) => d.id), ["docx-02", "xlsx-09"]);
  assert.throws(() => selectDocuments(manifest.documents, { sample: 0 }), /positive integer/);
});

test("fonts.conf template binds CJK and metric-compatible aliases and expands runtime placeholders", () => {
  const template = fs.readFileSync(path.join(REPO, DEFAULT_FONTS_CONF_REL), "utf8");
  for (const token of ["Malgun Gothic", "맑은 고딕", "Noto Sans KR", "Carlito", "Caladea", "<!-- @EXTRA_FONT_DIRS@ -->", "<!-- @CACHE_DIR@ -->"]) {
    assert.ok(template.includes(token), `fonts.conf contains ${token}`);
  }
  const rendered = renderEffectiveFontsConf(template, {
    extraFontDirs: ["/opt/fonts/truetype", "/tmp/a&b<dir>"],
    cacheDir: "/tmp/fc-cache",
  });
  assert.match(rendered, /<dir>\/opt\/fonts\/truetype<\/dir>/);
  assert.match(rendered, /<dir>\/tmp\/a&amp;b&lt;dir&gt;<\/dir>/);
  assert.match(rendered, /<cachedir>\/tmp\/fc-cache<\/cachedir>/);
  assert.equal(rendered.includes("@EXTRA_FONT_DIRS@"), false);
  assert.equal(rendered.includes("@CACHE_DIR@"), false);
});

test("PNG ink inspector distinguishes rendered CJK pixels from blank pages and fails closed on corrupt bytes", () => {
  const blankPng = makeSyntheticRgbPng(32, 32, () => [255, 255, 255]);
  const blankMetrics = inspectPngInkMetrics(blankPng);
  assert.equal(blankMetrics.width, 32);
  assert.equal(blankMetrics.height, 32);
  assert.equal(blankMetrics.nonWhitePixels, 0);

  const inkPng = makeSyntheticRgbPng(32, 32, (x, y) => (x >= 4 && x < 12 && y >= 4 && y < 12 ? [20, 20, 20] : [255, 255, 255]));
  const inkMetrics = inspectPngInkMetrics(inkPng);
  assert.equal(inkMetrics.nonWhitePixels, 64);
  assert.ok(inkMetrics.nonWhiteRatio > 0.05);

  assert.throws(() => inspectPngInkMetrics(Buffer.from("not a png")), /PNG/);
  assert.throws(() => inspectPngInkMetrics(blankPng.subarray(0, 20)), /PNG/);
});

test("oracle evaluator enforces per-format dumps, CJK non-blank pixels, and expected fail-closed docs", () => {
  assert.deepEqual(
    parseBboxWordCount('<word xMin="1">한글</word><word xMin="2">Hello</word>'),
    { wordCount: 2, cjkWordCount: 1 },
  );
  assert.equal(parsePdfPageCount("Title: Test\nPages:          8\n"), 8);
  assert.equal(inspectDumpContent("writer_layout_dump", "<root><page><txt/></page></root>").ok, true);
  assert.equal(inspectDumpContent("svg", '<svg><g class="Slide"></g></svg>').ok, true);
  assert.equal(inspectDumpContent("fods", '<office:body><table:table><table:table-cell table:formula="of:=1+1"/></table:table></office:body>').count, 1);

  const cjkDoc = { id: "docx-01", format: "docx", dumpKind: "writer_layout_dump", expectOracleStatus: "ok", expectCjkPixels: true };
  const blankFail = evaluateOracleDocument(cjkDoc, {
    pdfOk: true,
    pageCount: 1,
    wordCount: 10,
    cjkWordCount: 5,
    dumpOk: true,
    dumpDetail: "5 layout frame nodes",
    pngMetrics: { width: 100, height: 100, totalPixels: 10000, nonWhitePixels: 0, nonWhiteRatio: 0 },
  });
  assert.equal(blankFail.passed, false);
  assert.match(blankFail.errors[0], /CJK first-page pixel check failed/);

  const cjkPass = evaluateOracleDocument(cjkDoc, {
    pdfOk: true,
    pageCount: 2,
    wordCount: 10,
    cjkWordCount: 5,
    dumpOk: true,
    dumpDetail: "12 layout frame nodes",
    pngMetrics: { width: 100, height: 100, totalPixels: 10000, nonWhitePixels: 420, nonWhiteRatio: 0.042 },
  });
  assert.equal(cjkPass.passed, true);

  const brokenPivotDoc = { id: "xlsx-09", format: "xlsx", dumpKind: "fods", expectOracleStatus: "fail-closed", expectCjkPixels: false };
  const failClosedPass = evaluateOracleDocument(brokenPivotDoc, { pdfOk: false, pageCount: 0, dumpOk: false });
  assert.equal(failClosedPass.passed, true);
  assert.equal(failClosedPass.status, "expected-fail-closed");

  const summary = buildSummaryReport([cjkPass, failClosedPass]);
  assert.equal(summary.totals.passed, 2);
  assert.equal(summary.totals.failed, 0);

  const parsed = parseCliArgs(["--sample", "3", "--format", "docx", "--ids", "docx-01,docx-02"]);
  assert.equal(parsed.sample, 3);
  assert.equal(parsed.format, "docx");
  assert.deepEqual(parsed.ids, ["docx-01", "docx-02"]);
});

test("engine-oracle workflow stays non-blocking (schedule + workflow_dispatch) and runs run-tier2-oracle.mjs", () => {
  const wf = fs.readFileSync(path.join(REPO, ".github/workflows/engine-oracle.yml"), "utf8");
  assert.match(wf, /^\s{2}schedule:/m);
  assert.match(wf, /^\s{2}workflow_dispatch:/m);
  assert.doesNotMatch(wf, /^\s{2}(?:push|pull_request):/m, "oracle workflow must stay non-blocking off push/PR");
  assert.match(wf, /scripts\/oracle\/run-tier2-oracle\.mjs/);
  assert.match(wf, /actions\/upload-artifact@/);
});
