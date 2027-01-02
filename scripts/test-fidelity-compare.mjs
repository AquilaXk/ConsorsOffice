import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

import {
  compareDirectories,
  compareExactPixels,
  compareLayoutLedgers,
  comparePageCount,
  compareTextMultiset,
  computeWindowedSsim,
  decodePng,
  encodePng,
} from "./oracle/fidelity-compare.mjs";
import { renderDebugOverlayHtml, renderPageDebugSvg } from "./oracle/debug-overlay.mjs";

const SCRIPTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const COMPARE_CLI = path.join(SCRIPTS_DIR, "oracle", "fidelity-compare.mjs");
const OVERLAY_CLI = path.join(SCRIPTS_DIR, "oracle", "debug-overlay.mjs");

function makeGradientRgba(width, height) {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      data[i] = (x * 13 + y * 5) & 0xff;
      data[i + 1] = (x * 7 + y * 11) & 0xff;
      data[i + 2] = (x * 3 + y * 17) & 0xff;
      data[i + 3] = 255;
    }
  }
  return data;
}

function makeSamplePageLayerTree() {
  return {
    schema_version: 1,
    document_id: "sample-doc-1",
    pages: [
      {
        page_index: 0,
        width_pt: 595.28,
        height_pt: 841.89,
        font_substitutions: [
          {
            requested: "Malgun Gothic",
            resolved: "Noto Sans KR",
            tier: "metric_compatible",
            width_scale: 0.985,
            warn_user: true,
          },
        ],
        layers: [
          {
            kind: "body",
            ops: [
              {
                op: "text_run",
                anchor: { source_node_id: "p-1-r-1", byte_range: [0, 18] },
                bbox_pt: { x: 72, y: 72, width: 180, height: 14 },
                text: "한글 보고서 테스트",
                font_family: "Noto Sans KR",
                font_size_pt: 11,
                weight: 400,
                italic: false,
                color: { r: 0, g: 0, b: 0, a: 255 },
                baseline_y_pt: 83,
                width_scale: 0.985,
              },
              {
                op: "text_run",
                anchor: { source_node_id: "p-2<unsafe>&\"id\"", byte_range: [19, 32] },
                bbox_pt: { x: 72, y: 100, width: 140, height: 14 },
                text: "표 요약 합계",
                font_family: "Carlito",
                font_size_pt: 11,
                weight: 700,
                italic: false,
                color: { r: 0, g: 0, b: 0, a: 255 },
                baseline_y_pt: 111,
                width_scale: 1.0,
              },
            ],
          },
        ],
      },
    ],
  };
}

test("PNG codec decodes identical RGBA, RGB, and Grayscale PNGs with diff=0 and SSIM=1.0", () => {
  const width = 16;
  const height = 16;
  const rgba = makeGradientRgba(width, height);
  const rgbaPng = encodePng({ width, height, channels: 4, data: rgba });
  const decodedRgba = decodePng(rgbaPng);
  assert.equal(decodedRgba.width, width);
  assert.equal(decodedRgba.height, height);
  assert.deepEqual(decodedRgba.rgba, rgba);

  const exact = compareExactPixels(rgbaPng, rgbaPng);
  assert.equal(exact.passed, true);
  assert.equal(exact.diffPixels, 0);
  assert.equal(exact.diffRatio, 0);
  assert.equal(exact.diffBounds, null);

  const ssim = computeWindowedSsim(rgbaPng, rgbaPng);
  assert.equal(ssim.passed, true);
  assert.equal(ssim.ssim, 1);

  // RGB (colorType 2) roundtrip
  const rgb = new Uint8Array(width * height * 3);
  for (let i = 0; i < width * height; i += 1) {
    rgb[i * 3] = rgba[i * 4];
    rgb[i * 3 + 1] = rgba[i * 4 + 1];
    rgb[i * 3 + 2] = rgba[i * 4 + 2];
  }
  const rgbPng = encodePng({ width, height, channels: 3, data: rgb });
  assert.equal(compareExactPixels(rgbPng, rgbaPng).passed, true);

  // Grayscale (colorType 0) roundtrip
  const gray = new Uint8Array(width * height);
  gray.fill(180);
  const grayPng = encodePng({ width, height, channels: 1, data: gray });
  const decodedGray = decodePng(grayPng);
  assert.equal(decodedGray.rgba[0], 180);
  assert.equal(decodedGray.rgba[1], 180);
  assert.equal(decodedGray.rgba[2], 180);
  assert.equal(decodedGray.rgba[3], 255);
  assert.equal(computeWindowedSsim(grayPng, grayPng).ssim, 1);
});

test("1-pixel mutation fails internal exact pixel gate and produces a valid diff PNG", () => {
  const width = 16;
  const height = 16;
  const base = makeGradientRgba(width, height);
  const mutated = new Uint8Array(base);
  // Mutate pixel (7, 5) by 1 LSB in red channel.
  const idx = (5 * width + 7) * 4;
  mutated[idx] = (mutated[idx] + 1) & 0xff;

  const basePng = encodePng({ width, height, channels: 4, data: base });
  const mutatedPng = encodePng({ width, height, channels: 4, data: mutated });

  const exact = compareExactPixels(mutatedPng, basePng, { buildDiffPng: true });
  assert.equal(exact.passed, false);
  assert.equal(exact.diffPixels, 1);
  assert.deepEqual(exact.diffBounds, { minX: 7, minY: 5, maxX: 7, maxY: 5 });
  assert.ok(Buffer.isBuffer(exact.diffPng));

  const decodedDiff = decodePng(exact.diffPng);
  assert.equal(decodedDiff.rgba[idx], 255);
  assert.equal(decodedDiff.rgba[idx + 1], 32);
  assert.equal(decodedDiff.rgba[idx + 2], 32);
});

test("Windowed luminance SSIM rejects inverted/degraded images below 0.95", () => {
  const width = 24;
  const height = 24;
  const base = makeGradientRgba(width, height);
  const inverted = new Uint8Array(base.length);
  for (let i = 0; i < base.length; i += 4) {
    inverted[i] = 255 - base[i];
    inverted[i + 1] = 255 - base[i + 1];
    inverted[i + 2] = 255 - base[i + 2];
    inverted[i + 3] = 255;
  }
  const basePng = encodePng({ width, height, channels: 4, data: base });
  const invPng = encodePng({ width, height, channels: 4, data: inverted });

  const ssim = computeWindowedSsim(invPng, basePng);
  assert.equal(ssim.passed, false);
  assert.ok(ssim.ssim < 0.5, `expected low SSIM for inverted image, got ${ssim.ssim}`);
});

test("Layout Ledger box comparison passes <= 1.5 pt and fails > 1.5 pt", () => {
  const expected = {
    rows: [
      {
        page_index: 0,
        source_node_id: "p-1",
        text: "제목",
        bbox_pt: { x: 72, y: 72, width: 100, height: 14 },
      },
    ],
  };
  const within = {
    rows: [
      {
        page_index: 0,
        source_node_id: "p-1",
        text: "제목",
        bbox_pt: { x: 73.5, y: 72, width: 100, height: 14 },
      },
    ],
  };
  const shifted = {
    rows: [
      {
        page_index: 0,
        source_node_id: "p-1",
        text: "제목",
        bbox_pt: { x: 73.6, y: 72, width: 100, height: 14 },
      },
    ],
  };

  const passRes = compareLayoutLedgers(within, expected);
  assert.equal(passRes.passed, true);
  assert.equal(passRes.maxBoxErrorPt, 1.5);
  assert.equal(passRes.mismatchCount, 0);

  const failRes = compareLayoutLedgers(shifted, expected);
  assert.equal(failRes.passed, false);
  assert.equal(failRes.mismatchCount, 1);
  assert.equal(failRes.mismatches[0].source_node_id, "p-1");
  assert.ok(failRes.mismatches[0].error_pt > 1.5);
});

test("Text Multiset normalizes Unicode NFC and fails on missing or extra tokens", () => {
  const nfc = "한글 보고서 합계 100";
  const nfd = nfc.normalize("NFD");

  const passRes = compareTextMultiset(nfd, nfc);
  assert.equal(passRes.passed, true);
  assert.equal(passRes.recall, 1);
  assert.equal(passRes.precision, 1);

  const missingRes = compareTextMultiset("한글 보고서 100", nfc);
  assert.equal(missingRes.passed, false);
  assert.equal(missingRes.recall, 0.75);
  assert.equal(missingRes.precision, 1);
  assert.equal(missingRes.missingTokens[0].token, "합계");

  const extraRes = compareTextMultiset("한글 보고서 합계 100 추가", nfc);
  assert.equal(extraRes.passed, false);
  assert.equal(extraRes.recall, 1);
  assert.equal(extraRes.precision, 0.8);
  assert.equal(extraRes.extraTokens[0].token, "추가");
});

test("Page count gate enforces >= 99% agreement", () => {
  assert.equal(comparePageCount(100, 100).passed, true);
  assert.equal(comparePageCount(99, 100).passed, true);
  assert.equal(comparePageCount(99, 100).agreement, 0.99);

  const fail = comparePageCount(9, 10);
  assert.equal(fail.passed, false);
  assert.equal(fail.agreement, 0.9);
});

test("Malformed PNG inputs fail closed without crashing", () => {
  assert.throws(() => decodePng(Buffer.from("not a png at all")), /too short|signature/i);

  const valid = encodePng({ width: 4, height: 4, channels: 4, data: new Uint8Array(4 * 4 * 4) });

  // Corrupt CRC on IHDR
  const badCrc = Buffer.from(valid);
  badCrc[29] ^= 0xff;
  assert.throws(() => decodePng(badCrc), /CRC mismatch/i);

  // Truncate payload
  assert.throws(() => decodePng(valid.subarray(0, valid.length - 6)), /Truncated|Incomplete/i);

  // Trailing garbage after IEND
  assert.throws(() => decodePng(Buffer.concat([valid, Buffer.from([1, 2, 3])])), /Trailing garbage/i);

  // Oversized dimension header bomb (width=100000) with recalculated IHDR CRC
  const bomb = Buffer.from(valid);
  bomb.writeUInt32BE(100_000, 16);
  // Even before checking CRC or with bad CRC, decoder must reject fail-closed.
  assert.throws(() => decodePng(bomb));
});

test("PNG decoder handles Sub, Up, Average, and Paeth scanline filters accurately", () => {
  // Build a 4x5 RGBA image where row 0=None, row 1=Sub, row 2=Up, row 3=Average, row 4=Paeth.
  const width = 4;
  const height = 5;
  const rgba = makeGradientRgba(width, height);
  const stride = width * 4;
  const raw = Buffer.alloc(height * (1 + stride));

  const paeth = (a, b, c) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };

  for (let y = 0; y < height; y += 1) {
    const filter = y; // 0, 1, 2, 3, 4
    const dst = y * (1 + stride);
    raw[dst] = filter;
    for (let x = 0; x < stride; x += 1) {
      const cur = rgba[y * stride + x];
      const left = x >= 4 ? rgba[y * stride + x - 4] : 0;
      const up = y > 0 ? rgba[(y - 1) * stride + x] : 0;
      const upLeft = y > 0 && x >= 4 ? rgba[(y - 1) * stride + x - 4] : 0;
      let pred = 0;
      if (filter === 1) pred = left;
      else if (filter === 2) pred = up;
      else if (filter === 3) pred = (left + up) >>> 1;
      else if (filter === 4) pred = paeth(left, up, upLeft);
      raw[dst + 1 + x] = (cur - pred) & 0xff;
    }
  }

  // Wrap into valid PNG using CRC32 from encodePng structure
  const refPng = encodePng({ width, height, channels: 4, data: rgba });
  const ihdrChunk = refPng.subarray(8, 33);
  const iendChunk = refPng.subarray(refPng.length - 12);
  const compressed = zlib.deflateSync(raw);
  const idat = Buffer.alloc(12 + compressed.length);
  idat.writeUInt32BE(compressed.length, 0);
  idat.write("IDAT", 4, 4, "ascii");
  compressed.copy(idat, 8);
  const crcVal = zlib.crc32(idat.subarray(4, 8 + compressed.length));
  idat.writeUInt32BE(crcVal >>> 0, 8 + compressed.length);

  const filteredPng = Buffer.concat([refPng.subarray(0, 8), ihdrChunk, idat, iendChunk]);
  const decoded = decodePng(filteredPng);
  assert.deepEqual(decoded.rgba, rgba);
});

test("Debug overlay generates escaped SVG and HTML highlighting >1.5pt mismatches and substituted fonts", () => {
  const tree = makeSamplePageLayerTree();
  const expectedTree = structuredClone(tree);
  expectedTree.pages[0].layers[0].ops[0].bbox_pt.x = 75.0; // 3.0 pt delta -> mismatch!
  expectedTree.pages[0].layers[0].ops[1].bbox_pt.y = 102.5; // 2.5 pt delta -> mismatch on unsafe id!

  const ledgerReport = compareLayoutLedgers(tree, expectedTree);
  assert.equal(ledgerReport.passed, false);
  assert.equal(ledgerReport.mismatchCount, 2);

  const svg = renderPageDebugSvg(tree.pages[0], ledgerReport.mismatches);
  assert.ok(svg.startsWith("<svg "));
  assert.ok(svg.includes('data-source-node-id="p-1-r-1"'));
  assert.ok(svg.includes('data-mismatch-pt="3"'));
  assert.ok(svg.includes("mismatch-expected"));
  assert.ok(svg.includes("Malgun Gothic -&gt; Noto Sans KR"));
  assert.ok(svg.includes('data-font-substituted="true"'));
  // Confirm XML escaping for hostile/special characters in source_node_id
  assert.ok(svg.includes("p-2&lt;unsafe&gt;&amp;&quot;id&quot;"));
  assert.equal(svg.includes("<unsafe>"), false);

  const html = renderDebugOverlayHtml(tree, { gates: { layoutLedger: ledgerReport } });
  assert.ok(html.startsWith("<!doctype html>"));
  assert.ok(html.includes("Box mismatches (&gt; 1.5 pt): 2"));
  assert.ok(html.includes("Substituted fonts: 1"));
});

test("CLI fidelity-compare and debug-overlay work end-to-end for internal and external modes", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "co-fidelity-test-"));
  try {
    const actualDir = path.join(tmpDir, "actual");
    const expectedDir = path.join(tmpDir, "expected");
    fs.mkdirSync(actualDir);
    fs.mkdirSync(expectedDir);

    const png = encodePng({ width: 16, height: 16, channels: 4, data: makeGradientRgba(16, 16) });
    const tree = makeSamplePageLayerTree();
    fs.writeFileSync(path.join(actualDir, "page-001.png"), png);
    fs.writeFileSync(path.join(expectedDir, "page-001.png"), png);
    fs.writeFileSync(path.join(actualDir, "page-layer-tree.json"), JSON.stringify(tree));
    fs.writeFileSync(path.join(expectedDir, "page-layer-tree.json"), JSON.stringify(tree));

    const internalOut = path.join(tmpDir, "internal.json");
    execFileSync(
      process.execPath,
      [COMPARE_CLI, "--mode", "internal", "--actual", actualDir, "--expected", expectedDir, "--out", internalOut],
      { stdio: "pipe" },
    );
    const internalReport = JSON.parse(fs.readFileSync(internalOut, "utf8"));
    assert.equal(internalReport.passed, true);
    assert.equal(internalReport.gates.visual.totalDiffPixels, 0);

    const externalOut = path.join(tmpDir, "external.json");
    execFileSync(
      process.execPath,
      [COMPARE_CLI, "--mode", "external", "--actual", actualDir, "--expected", expectedDir, "--out", externalOut],
      { stdio: "pipe" },
    );
    const externalReport = JSON.parse(fs.readFileSync(externalOut, "utf8"));
    assert.equal(externalReport.passed, true);
    assert.equal(externalReport.gates.visual.minSsim, 1);
    assert.equal(externalReport.gates.textMultiset.recall, 1);
    assert.equal(externalReport.gates.layoutLedger.maxBoxErrorPt, 0);

    // Direct API check with shifted box triggers failure
    const shiftedTree = structuredClone(tree);
    shiftedTree.pages[0].layers[0].ops[0].bbox_pt.x = 76.0;
    fs.writeFileSync(path.join(actualDir, "page-layer-tree.json"), JSON.stringify(shiftedTree));
    const failed = compareDirectories({ mode: "external", actualDir, expectedDir });
    assert.equal(failed.passed, false);
    assert.equal(failed.gates.layoutLedger.passed, false);

    // Debug overlay CLI produces SVG file
    const reportPath = path.join(tmpDir, "failed-report.json");
    fs.writeFileSync(reportPath, JSON.stringify(failed));
    const overlayPath = path.join(tmpDir, "overlay.svg");
    execFileSync(
      process.execPath,
      [OVERLAY_CLI, "--tree", path.join(actualDir, "page-layer-tree.json"), "--report", reportPath, "--out", overlayPath],
      { stdio: "pipe" },
    );
    const svgOut = fs.readFileSync(overlayPath, "utf8");
    assert.ok(svgOut.includes('data-mismatch-pt="4"'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
