#!/usr/bin/env node
/**
 * ConsorsOffice 4-Tier Fidelity Regression Comparison Engine.
 *
 * Pure Node.js (zero external npm dependencies) implementing:
 *   1. Internal regression exact pixel diff (0% threshold, diff bounds + optional diff PNG)
 *   2. External Text Multiset recall/precision (100% target, Unicode NFC normalized)
 *   3. Page count agreement (>= 99% target)
 *   4. Layout Ledger box error (<= 1.5 pt target) + Windowed Luminance SSIM (>= 0.95 target)
 *
 * CLI usage:
 *   node scripts/oracle/fidelity-compare.mjs --mode internal|external --actual <dir> --expected <dir> --out <json>
 */

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import zlib from "node:zlib";

export const INTERNAL_MAX_DIFF_RATIO = 0;
export const EXTERNAL_MIN_TEXT_RECALL = 1.0;
export const EXTERNAL_MIN_TEXT_PRECISION = 1.0;
export const EXTERNAL_MIN_PAGE_AGREEMENT = 0.99;
export const EXTERNAL_MAX_BOX_ERROR_PT = 1.5;
export const EXTERNAL_MIN_SSIM = 0.95;

export const MAX_PNG_BYTES = 64 * 1024 * 1024;
export const MAX_PNG_DIM = 16_384;
export const MAX_PNG_PIXELS = 64_000_000;

const PNG_SIGNATURE = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function compareCodeUnits(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) >>> 0 : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes, start = 0, end = bytes.length) {
  let c = 0xffffffff;
  for (let i = start; i < end; i += 1) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function readU32BE(buf, offset) {
  return (
    ((buf[offset] << 24) >>> 0) +
    (buf[offset + 1] << 16) +
    (buf[offset + 2] << 8) +
    buf[offset + 3]
  );
}

function writeU32BE(buf, offset, value) {
  buf[offset] = (value >>> 24) & 0xff;
  buf[offset + 1] = (value >>> 16) & 0xff;
  buf[offset + 2] = (value >>> 8) & 0xff;
  buf[offset + 3] = value & 0xff;
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function channelsForColorType(colorType) {
  switch (colorType) {
    case 0:
      return 1; // Grayscale
    case 2:
      return 3; // RGB
    case 4:
      return 2; // Grayscale + Alpha
    case 6:
      return 4; // RGBA
    default:
      throw new Error(`Unsupported PNG colorType=${colorType} (expected 0, 2, 4, or 6)`);
  }
}

/**
 * Decodes an 8-bit non-interlaced Grayscale / RGB / Grayscale+Alpha / RGBA PNG buffer into
 * normalized RGBA pixels. Fails closed on malformed headers, bad CRCs, unknown filter types,
 * truncated streams, or dimension/size limit violations.
 */
export function decodePng(input) {
  const bytes = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (bytes.length < 33) {
    throw new Error(`PNG payload too short (${bytes.length} bytes)`);
  }
  if (bytes.length > MAX_PNG_BYTES) {
    throw new Error(`PNG payload (${bytes.length} bytes) exceeds limit (${MAX_PNG_BYTES} bytes)`);
  }
  for (let i = 0; i < PNG_SIGNATURE.length; i += 1) {
    if (bytes[i] !== PNG_SIGNATURE[i]) {
      throw new Error("Invalid PNG magic signature");
    }
  }

  let offset = 8;
  let ihdr = null;
  let seenIend = false;
  const idatChunks = [];
  let totalIdatBytes = 0;

  while (offset < bytes.length) {
    if (offset + 12 > bytes.length) {
      throw new Error(`Truncated PNG chunk header at offset ${offset}`);
    }
    const length = readU32BE(bytes, offset);
    if (length > 0x7fffffff || offset + 12 + length > bytes.length) {
      throw new Error(`Invalid or truncated PNG chunk length=${length} at offset ${offset}`);
    }
    const type = bytes.subarray(offset + 4, offset + 8).toString("ascii");
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    const expectedCrc = readU32BE(bytes, dataEnd);
    const actualCrc = crc32(bytes, offset + 4, dataEnd);
    if (expectedCrc !== actualCrc) {
      throw new Error(`PNG CRC mismatch in chunk "${type}" at offset ${offset}`);
    }

    if (type === "IHDR") {
      if (ihdr !== null || offset !== 8 || length !== 13) {
        throw new Error("Malformed or duplicate IHDR chunk");
      }
      const width = readU32BE(bytes, dataStart);
      const height = readU32BE(bytes, dataStart + 4);
      const bitDepth = bytes[dataStart + 8];
      const colorType = bytes[dataStart + 9];
      const compression = bytes[dataStart + 10];
      const filterMethod = bytes[dataStart + 11];
      const interlace = bytes[dataStart + 12];
      if (width === 0 || height === 0 || width > MAX_PNG_DIM || height > MAX_PNG_DIM) {
        throw new Error(`PNG dimensions ${width}x${height} out of bounds (1..=${MAX_PNG_DIM})`);
      }
      if (width * height > MAX_PNG_PIXELS) {
        throw new Error(`PNG pixel count ${width * height} exceeds limit (${MAX_PNG_PIXELS})`);
      }
      if (bitDepth !== 8) {
        throw new Error(`Unsupported PNG bitDepth=${bitDepth} (only 8-bit is supported)`);
      }
      if (compression !== 0 || filterMethod !== 0 || interlace !== 0) {
        throw new Error(
          `Unsupported PNG header flags (compression=${compression}, filter=${filterMethod}, interlace=${interlace})`,
        );
      }
      const channels = channelsForColorType(colorType);
      ihdr = { width, height, bitDepth, colorType, channels };
    } else if (type === "IDAT") {
      if (ihdr === null || seenIend) {
        throw new Error("IDAT chunk appeared out of order");
      }
      totalIdatBytes += length;
      if (totalIdatBytes > MAX_PNG_BYTES) {
        throw new Error("PNG IDAT data exceeds maximum allowed size");
      }
      idatChunks.push(bytes.subarray(dataStart, dataEnd));
    } else if (type === "IEND") {
      if (ihdr === null || length !== 0) {
        throw new Error("Malformed IEND chunk");
      }
      seenIend = true;
      offset = dataEnd + 4;
      break;
    } else if (ihdr === null) {
      throw new Error(`Chunk "${type}" appeared before IHDR`);
    }

    offset = dataEnd + 4;
  }

  if (ihdr === null || !seenIend || idatChunks.length === 0) {
    throw new Error("Incomplete PNG: missing IHDR, IDAT, or IEND");
  }
  if (offset !== bytes.length) {
    throw new Error(`Trailing garbage after PNG IEND (${bytes.length - offset} bytes)`);
  }

  const { width, height, colorType, channels } = ihdr;
  const stride = width * channels;
  const expectedRawBytes = height * (1 + stride);
  const compressed = Buffer.concat(idatChunks, totalIdatBytes);

  let raw;
  try {
    raw = zlib.inflateSync(compressed, { maxOutputLength: expectedRawBytes + 1 });
  } catch (err) {
    throw new Error(`Failed to inflate PNG IDAT stream: ${err.message}`);
  }
  if (raw.length !== expectedRawBytes) {
    throw new Error(`Unexpected inflated PNG byte length: got ${raw.length}, expected ${expectedRawBytes}`);
  }

  const unfiltered = new Uint8Array(height * stride);
  for (let y = 0; y < height; y += 1) {
    const srcRow = y * (1 + stride);
    const filterType = raw[srcRow];
    const dstRow = y * stride;
    const prevRow = (y - 1) * stride;

    for (let x = 0; x < stride; x += 1) {
      const filt = raw[srcRow + 1 + x];
      const left = x >= channels ? unfiltered[dstRow + x - channels] : 0;
      const up = y > 0 ? unfiltered[prevRow + x] : 0;
      const upLeft = y > 0 && x >= channels ? unfiltered[prevRow + x - channels] : 0;
      let recon;
      if (filterType === 0) {
        recon = filt;
      } else if (filterType === 1) {
        recon = (filt + left) & 0xff;
      } else if (filterType === 2) {
        recon = (filt + up) & 0xff;
      } else if (filterType === 3) {
        recon = (filt + ((left + up) >>> 1)) & 0xff;
      } else if (filterType === 4) {
        recon = (filt + paethPredictor(left, up, upLeft)) & 0xff;
      } else {
        throw new Error(`Invalid PNG scanline filter type ${filterType} at row ${y}`);
      }
      unfiltered[dstRow + x] = recon;
    }
  }

  const rgba = new Uint8Array(width * height * 4);
  if (colorType === 6) {
    rgba.set(unfiltered);
  } else if (colorType === 2) {
    for (let i = 0, p = 0; i < width * height; i += 1, p += 3) {
      const o = i * 4;
      rgba[o] = unfiltered[p];
      rgba[o + 1] = unfiltered[p + 1];
      rgba[o + 2] = unfiltered[p + 2];
      rgba[o + 3] = 255;
    }
  } else if (colorType === 0) {
    for (let i = 0; i < width * height; i += 1) {
      const g = unfiltered[i];
      const o = i * 4;
      rgba[o] = g;
      rgba[o + 1] = g;
      rgba[o + 2] = g;
      rgba[o + 3] = 255;
    }
  } else if (colorType === 4) {
    for (let i = 0, p = 0; i < width * height; i += 1, p += 2) {
      const g = unfiltered[p];
      const o = i * 4;
      rgba[o] = g;
      rgba[o + 1] = g;
      rgba[o + 2] = g;
      rgba[o + 3] = unfiltered[p + 1];
    }
  }

  return { width, height, colorType, rgba };
}

function makePngChunk(type, data) {
  const chunk = Buffer.allocUnsafe(12 + data.length);
  writeU32BE(chunk, 0, data.length);
  chunk.write(type, 4, 4, "ascii");
  data.copy(chunk, 8);
  const checksum = crc32(chunk, 4, 8 + data.length);
  writeU32BE(chunk, 8 + data.length, checksum);
  return chunk;
}

/**
 * Encodes raw pixel bytes (`channels`: 1 Grayscale, 3 RGB, or 4 RGBA) into a valid PNG buffer.
 */
export function encodePng({ width, height, channels = 4, data }) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error(`Invalid PNG encode dimensions: ${width}x${height}`);
  }
  const colorType = channels === 1 ? 0 : channels === 3 ? 2 : channels === 4 ? 6 : -1;
  if (colorType < 0) {
    throw new Error(`Unsupported encode channels=${channels} (expected 1, 3, or 4)`);
  }
  const expected = width * height * channels;
  if (data.length !== expected) {
    throw new Error(`Pixel data length ${data.length} != expected ${expected}`);
  }

  const ihdrData = Buffer.alloc(13);
  writeU32BE(ihdrData, 0, width);
  writeU32BE(ihdrData, 4, height);
  ihdrData[8] = 8;
  ihdrData[9] = colorType;
  ihdrData[10] = 0;
  ihdrData[11] = 0;
  ihdrData[12] = 0;

  const stride = width * channels;
  const raw = Buffer.allocUnsafe(height * (1 + stride));
  for (let y = 0; y < height; y += 1) {
    const dst = y * (1 + stride);
    raw[dst] = 0; // Filter type None
    raw.set(data.subarray(y * stride, (y + 1) * stride), dst + 1);
  }
  const compressed = zlib.deflateSync(raw);

  return Buffer.concat([
    Buffer.from(PNG_SIGNATURE),
    makePngChunk("IHDR", ihdrData),
    makePngChunk("IDAT", compressed),
    makePngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function toDecodedImage(input) {
  if (input && typeof input === "object" && input.rgba instanceof Uint8Array) {
    return input;
  }
  return decodePng(input);
}

/**
 * Gate 1: Internal regression exact pixel diff (0% tolerance).
 */
export function compareExactPixels(actualInput, expectedInput, options = {}) {
  const actual = toDecodedImage(actualInput);
  const expected = toDecodedImage(expectedInput);
  const buildDiffPng = Boolean(options.buildDiffPng);

  if (actual.width !== expected.width || actual.height !== expected.height) {
    return {
      passed: false,
      dimensionMismatch: true,
      actualDims: { width: actual.width, height: actual.height },
      expectedDims: { width: expected.width, height: expected.height },
      totalPixels: Math.max(actual.width * actual.height, expected.width * expected.height),
      diffPixels: Math.max(actual.width * actual.height, expected.width * expected.height),
      diffRatio: 1,
      diffBounds: null,
      diffPng: null,
    };
  }

  const { width, height } = actual;
  const totalPixels = width * height;
  let diffPixels = 0;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  const diffRgba = buildDiffPng ? new Uint8Array(totalPixels * 4) : null;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      const same =
        actual.rgba[idx] === expected.rgba[idx] &&
        actual.rgba[idx + 1] === expected.rgba[idx + 1] &&
        actual.rgba[idx + 2] === expected.rgba[idx + 2] &&
        actual.rgba[idx + 3] === expected.rgba[idx + 3];
      if (!same) {
        diffPixels += 1;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
        if (diffRgba) {
          diffRgba[idx] = 255;
          diffRgba[idx + 1] = 32;
          diffRgba[idx + 2] = 32;
          diffRgba[idx + 3] = 255;
        }
      } else if (diffRgba) {
        // Dim identical pixels to light gray for contrast
        diffRgba[idx] = 200 + (expected.rgba[idx] >>> 3);
        diffRgba[idx + 1] = 200 + (expected.rgba[idx + 1] >>> 3);
        diffRgba[idx + 2] = 200 + (expected.rgba[idx + 2] >>> 3);
        diffRgba[idx + 3] = 255;
      }
    }
  }

  const diffRatio = totalPixels === 0 ? 0 : diffPixels / totalPixels;
  const diffBounds = diffPixels > 0 ? { minX, minY, maxX, maxY } : null;
  const diffPng =
    buildDiffPng && diffRgba !== null
      ? encodePng({ width, height, channels: 4, data: diffRgba })
      : null;

  return {
    passed: diffRatio <= INTERNAL_MAX_DIFF_RATIO && diffPixels === 0,
    dimensionMismatch: false,
    actualDims: { width, height },
    expectedDims: { width, height },
    totalPixels,
    diffPixels,
    diffRatio,
    diffBounds,
    diffPng,
  };
}

function addToken(map, rawToken, count = 1) {
  const token = String(rawToken).normalize("NFC").trim();
  if (!token || count <= 0) return;
  map.set(token, (map.get(token) ?? 0) + count);
}

/**
 * Extracts a Unicode NFC normalized token frequency map from a string, token list,
 * `LayoutLedger`, `PageLayerTree`, or plain object `{ token: count }`.
 */
export function buildTextMultiset(input) {
  const map = new Map();
  if (typeof input === "string") {
    const normalized = input.normalize("NFC");
    for (const token of normalized.split(/\s+/u)) {
      if (token.length > 0) addToken(map, token, 1);
    }
    return map;
  }
  if (Array.isArray(input)) {
    for (const item of input) {
      if (typeof item === "string") {
        for (const token of item.normalize("NFC").split(/\s+/u)) {
          if (token.length > 0) addToken(map, token, 1);
        }
      } else if (item && typeof item === "object" && typeof item.text === "string") {
        for (const token of item.text.normalize("NFC").split(/\s+/u)) {
          if (token.length > 0) addToken(map, token, 1);
        }
      }
    }
    return map;
  }
  if (input instanceof Map) {
    for (const [k, v] of input.entries()) {
      addToken(map, k, Number(v));
    }
    return map;
  }
  if (input && typeof input === "object") {
    if (input.text_multiset && typeof input.text_multiset === "object") {
      for (const [k, v] of Object.entries(input.text_multiset)) {
        addToken(map, k, Number(v));
      }
      return map;
    }
    if (Array.isArray(input.rows)) {
      return buildTextMultiset(input.rows);
    }
    if (Array.isArray(input.pages)) {
      const rows = extractRowsFromPageLayerTree(input);
      return buildTextMultiset(rows);
    }
    for (const [k, v] of Object.entries(input)) {
      addToken(map, k, Number(v));
    }
    return map;
  }
  throw new Error("Unsupported text multiset input");
}

/**
 * Gate 2: External Text Multiset recall/precision comparison (100% target, Unicode NFC).
 */
export function compareTextMultiset(actualInput, expectedInput, options = {}) {
  const minRecall = options.minRecall ?? EXTERNAL_MIN_TEXT_RECALL;
  const minPrecision = options.minPrecision ?? EXTERNAL_MIN_TEXT_PRECISION;

  const actualMap = buildTextMultiset(actualInput);
  const expectedMap = buildTextMultiset(expectedInput);

  let expectedCount = 0;
  let actualCount = 0;
  let matchedCount = 0;
  const missingTokens = [];
  const extraTokens = [];

  const allTokens = new Set([...expectedMap.keys(), ...actualMap.keys()]);
  const sortedTokens = [...allTokens].sort(compareCodeUnits);

  for (const token of sortedTokens) {
    const exp = expectedMap.get(token) ?? 0;
    const act = actualMap.get(token) ?? 0;
    expectedCount += exp;
    actualCount += act;
    matchedCount += Math.min(exp, act);
    if (act < exp) {
      missingTokens.push({ token, expected: exp, actual: act, missing: exp - act });
    } else if (act > exp) {
      extraTokens.push({ token, expected: exp, actual: act, extra: act - exp });
    }
  }

  const recall = expectedCount === 0 ? (actualCount === 0 ? 1 : 0) : matchedCount / expectedCount;
  const precision = actualCount === 0 ? (expectedCount === 0 ? 1 : 0) : matchedCount / actualCount;
  const f1 = recall + precision === 0 ? 0 : (2 * recall * precision) / (recall + precision);

  return {
    passed: recall >= minRecall && precision >= minPrecision,
    recall,
    precision,
    f1,
    expectedCount,
    actualCount,
    matchedCount,
    missingTokens,
    extraTokens,
    thresholds: { minRecall, minPrecision },
  };
}

/**
 * Gate 3: Page count agreement (>= 99% target).
 */
export function comparePageCount(actualPages, expectedPages, options = {}) {
  const minAgreement = options.minAgreement ?? EXTERNAL_MIN_PAGE_AGREEMENT;
  if (
    !Number.isInteger(actualPages) ||
    !Number.isInteger(expectedPages) ||
    actualPages < 0 ||
    expectedPages < 0
  ) {
    throw new Error(`Invalid page counts: actual=${actualPages}, expected=${expectedPages}`);
  }
  const denom = Math.max(actualPages, expectedPages);
  const agreement = denom === 0 ? 1 : 1 - Math.abs(actualPages - expectedPages) / denom;
  return {
    passed: agreement >= minAgreement,
    actualPages,
    expectedPages,
    delta: actualPages - expectedPages,
    agreement,
    threshold: minAgreement,
  };
}

/**
 * Extracts LayoutLedger rows from a serialized `PageLayerTree` JSON object.
 */
export function extractRowsFromPageLayerTree(tree) {
  if (!tree || typeof tree !== "object" || !Array.isArray(tree.pages)) {
    throw new Error("Expected PageLayerTree object with a pages array");
  }
  const pages = [...tree.pages].sort((a, b) => (a.page_index ?? 0) - (b.page_index ?? 0));
  const rows = [];
  for (const page of pages) {
    const layers = Array.isArray(page.layers) ? page.layers : [];
    for (const layer of layers) {
      const ops = Array.isArray(layer.ops) ? layer.ops : [];
      for (const op of ops) {
        if (op && op.op === "text_run" && op.anchor && op.bbox_pt) {
          rows.push({
            page_index: page.page_index,
            layer_kind: layer.kind,
            source_node_id: op.anchor.source_node_id,
            byte_range: op.anchor.byte_range ?? null,
            text: op.text ?? "",
            bbox_pt: op.bbox_pt,
          });
        }
      }
    }
  }
  return rows;
}

function normalizeLedgerRows(input) {
  if (Array.isArray(input)) return input;
  if (input && typeof input === "object") {
    if (Array.isArray(input.rows)) return input.rows;
    if (Array.isArray(input.pages)) return extractRowsFromPageLayerTree(input);
  }
  throw new Error("Expected LayoutLedger ({ rows }), PageLayerTree ({ pages }), or row array");
}

function indexLedgerRows(rows) {
  const counts = new Map();
  const indexed = new Map();
  for (const row of rows) {
    const pageIndex = Number(row.page_index ?? 0);
    const nodeId = String(row.source_node_id ?? "");
    const baseKey = `${pageIndex}\u0000${nodeId}`;
    const occurrence = counts.get(baseKey) ?? 0;
    counts.set(baseKey, occurrence + 1);
    const fullKey = `${baseKey}\u0000${occurrence}`;
    indexed.set(fullKey, {
      page_index: pageIndex,
      source_node_id: nodeId,
      occurrence,
      text: row.text ?? "",
      bbox_pt: row.bbox_pt,
    });
  }
  return indexed;
}

function validateBbox(bbox, label) {
  if (
    !bbox ||
    !Number.isFinite(bbox.x) ||
    !Number.isFinite(bbox.y) ||
    !Number.isFinite(bbox.width) ||
    !Number.isFinite(bbox.height) ||
    bbox.width < 0 ||
    bbox.height < 0
  ) {
    throw new Error(`Invalid bbox_pt for ${label}`);
  }
}

/**
 * Gate 4a: Layout Ledger bounding-box error comparison (<= 1.5 pt target).
 */
export function compareLayoutLedgers(actualInput, expectedInput, options = {}) {
  const maxBoxErrorPt = options.maxBoxErrorPt ?? EXTERNAL_MAX_BOX_ERROR_PT;
  const actualMap = indexLedgerRows(normalizeLedgerRows(actualInput));
  const expectedMap = indexLedgerRows(normalizeLedgerRows(expectedInput));

  const allKeys = [...new Set([...expectedMap.keys(), ...actualMap.keys()])].sort(compareCodeUnits);
  let maxErrorPt = 0;
  let sumErrorPt = 0;
  let comparedCount = 0;
  const mismatches = [];
  const missingNodes = [];
  const extraNodes = [];

  for (const key of allKeys) {
    const act = actualMap.get(key);
    const exp = expectedMap.get(key);
    if (!act && exp) {
      missingNodes.push({
        page_index: exp.page_index,
        source_node_id: exp.source_node_id,
        occurrence: exp.occurrence,
        expected_bbox_pt: exp.bbox_pt,
      });
      continue;
    }
    if (act && !exp) {
      extraNodes.push({
        page_index: act.page_index,
        source_node_id: act.source_node_id,
        occurrence: act.occurrence,
        actual_bbox_pt: act.bbox_pt,
      });
      continue;
    }
    validateBbox(act.bbox_pt, `actual:${act.source_node_id}`);
    validateBbox(exp.bbox_pt, `expected:${exp.source_node_id}`);

    const dx = Math.abs(act.bbox_pt.x - exp.bbox_pt.x);
    const dy = Math.abs(act.bbox_pt.y - exp.bbox_pt.y);
    const dr = Math.abs(act.bbox_pt.x + act.bbox_pt.width - (exp.bbox_pt.x + exp.bbox_pt.width));
    const db = Math.abs(act.bbox_pt.y + act.bbox_pt.height - (exp.bbox_pt.y + exp.bbox_pt.height));
    const errorPt = Math.max(dx, dy, dr, db);

    comparedCount += 1;
    sumErrorPt += errorPt;
    if (errorPt > maxErrorPt) maxErrorPt = errorPt;

    if (errorPt > maxBoxErrorPt) {
      mismatches.push({
        page_index: act.page_index,
        source_node_id: act.source_node_id,
        occurrence: act.occurrence,
        actual_bbox_pt: act.bbox_pt,
        expected_bbox_pt: exp.bbox_pt,
        error_pt: Number(errorPt.toFixed(6)),
        dx: Number(dx.toFixed(6)),
        dy: Number(dy.toFixed(6)),
        dr: Number(dr.toFixed(6)),
        db: Number(db.toFixed(6)),
      });
    }
  }

  const meanErrorPt = comparedCount === 0 ? 0 : sumErrorPt / comparedCount;
  return {
    passed:
      mismatches.length === 0 &&
      missingNodes.length === 0 &&
      extraNodes.length === 0 &&
      maxErrorPt <= maxBoxErrorPt,
    maxBoxErrorPt: Number(maxErrorPt.toFixed(6)),
    meanBoxErrorPt: Number(meanErrorPt.toFixed(6)),
    comparedCount,
    mismatchCount: mismatches.length,
    mismatches,
    missingNodes,
    extraNodes,
    threshold: maxBoxErrorPt,
  };
}

function rgbaToLuminance(rgba, width, height) {
  const count = width * height;
  const lum = new Float64Array(count);
  for (let i = 0; i < count; i += 1) {
    const o = i * 4;
    const alpha = rgba[o + 3] / 255;
    // Composite over white background so transparent areas match white paper.
    const r = rgba[o] * alpha + 255 * (1 - alpha);
    const g = rgba[o + 1] * alpha + 255 * (1 - alpha);
    const b = rgba[o + 2] * alpha + 255 * (1 - alpha);
    lum[i] = 0.299 * r + 0.587 * g + 0.114 * b;
  }
  return lum;
}

function windowPositions(length, winSize, stride) {
  if (length <= winSize) return [0];
  const positions = [];
  for (let p = 0; p + winSize <= length; p += stride) {
    positions.push(p);
  }
  const last = length - winSize;
  if (positions.at(-1) !== last) positions.push(last);
  return positions;
}

/**
 * Gate 4b: Windowed Luminance SSIM (Wang et al. 2004, C1=6.5025, C2=58.5225, target >= 0.95).
 */
export function computeWindowedSsim(actualInput, expectedInput, options = {}) {
  const minSsim = options.minSsim ?? EXTERNAL_MIN_SSIM;
  const reqWin = options.windowSize ?? 8;
  const reqStride = options.stride ?? 4;

  const actual = toDecodedImage(actualInput);
  const expected = toDecodedImage(expectedInput);

  if (actual.width !== expected.width || actual.height !== expected.height) {
    return {
      passed: false,
      dimensionMismatch: true,
      ssim: 0,
      minWindowSsim: 0,
      windowCount: 0,
      threshold: minSsim,
    };
  }

  const { width, height } = actual;
  const lumA = rgbaToLuminance(actual.rgba, width, height);
  const lumB = rgbaToLuminance(expected.rgba, width, height);

  const winW = Math.min(reqWin, width);
  const winH = Math.min(reqWin, height);
  const strideX = Math.max(1, Math.min(reqStride, winW));
  const strideY = Math.max(1, Math.min(reqStride, winH));
  const xs = windowPositions(width, winW, strideX);
  const ys = windowPositions(height, winH, strideY);
  const area = winW * winH;

  const C1 = 6.5025; // (0.01 * 255)^2
  const C2 = 58.5225; // (0.03 * 255)^2

  let ssimSum = 0;
  let minWindowSsim = 1;
  let windowCount = 0;

  for (const wy of ys) {
    for (const wx of xs) {
      let sumA = 0;
      let sumB = 0;
      let sumAA = 0;
      let sumBB = 0;
      let sumAB = 0;

      for (let dy = 0; dy < winH; dy += 1) {
        const row = (wy + dy) * width + wx;
        for (let dx = 0; dx < winW; dx += 1) {
          const a = lumA[row + dx];
          const b = lumB[row + dx];
          sumA += a;
          sumB += b;
          sumAA += a * a;
          sumBB += b * b;
          sumAB += a * b;
        }
      }

      const muA = sumA / area;
      const muB = sumB / area;
      const varA = Math.max(0, sumAA / area - muA * muA);
      const varB = Math.max(0, sumBB / area - muB * muB);
      const covAB = sumAB / area - muA * muB;

      const numerator = (2 * muA * muB + C1) * (2 * covAB + C2);
      const denominator = (muA * muA + muB * muB + C1) * (varA + varB + C2);
      const score = denominator === 0 ? 1 : numerator / denominator;
      ssimSum += score;
      if (score < minWindowSsim) minWindowSsim = score;
      windowCount += 1;
    }
  }

  const ssim = windowCount === 0 ? 1 : ssimSum / windowCount;
  return {
    passed: ssim >= minSsim,
    dimensionMismatch: false,
    ssim: Number(ssim.toFixed(6)),
    minWindowSsim: Number(minWindowSsim.toFixed(6)),
    windowCount,
    threshold: minSsim,
  };
}

function listPngFiles(dir) {
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    throw new Error(`Directory does not exist: ${dir}`);
  }
  return fs
    .readdirSync(dir)
    .filter((name) => name.toLowerCase().endsWith(".png"))
    .sort(compareCodeUnits);
}

function readJsonIfExists(filePath) {
  if (!fs.existsSync(filePath)) return null;
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function loadLedgerOrTree(dir) {
  const ledger = readJsonIfExists(path.join(dir, "layout-ledger.json"));
  if (ledger) return ledger;
  const tree = readJsonIfExists(path.join(dir, "page-layer-tree.json"));
  if (tree) return tree;
  return null;
}

function loadTextSource(dir, ledgerOrTree) {
  const txtPath = path.join(dir, "text.txt");
  if (fs.existsSync(txtPath)) {
    return fs.readFileSync(txtPath, "utf8");
  }
  if (ledgerOrTree) return ledgerOrTree;
  return null;
}

/**
 * Runs 4-tier fidelity comparison across two artifact directories (`actualDir` vs `expectedDir`).
 */
export function compareDirectories({ mode, actualDir, expectedDir, diffDir = null }) {
  if (mode !== "internal" && mode !== "external") {
    throw new Error(`Invalid --mode "${mode}" (expected "internal" or "external")`);
  }

  const actualPngs = listPngFiles(actualDir);
  const expectedPngs = listPngFiles(expectedDir);

  const actualLedger = loadLedgerOrTree(actualDir);
  const expectedLedger = loadLedgerOrTree(expectedDir);

  const actualPages =
    actualPngs.length > 0
      ? actualPngs.length
      : Number(actualLedger?.page_count ?? actualLedger?.pages?.length ?? 0);
  const expectedPages =
    expectedPngs.length > 0
      ? expectedPngs.length
      : Number(expectedLedger?.page_count ?? expectedLedger?.pages?.length ?? 0);

  const pageCountGate = comparePageCount(actualPages, expectedPages, {
    minAgreement: mode === "internal" ? 1.0 : EXTERNAL_MIN_PAGE_AGREEMENT,
  });

  const pairedCount = Math.min(actualPngs.length, expectedPngs.length);
  const pageVisuals = [];
  let minSsim = 1;
  let totalDiffPixels = 0;
  let visualPassed = actualPngs.length === expectedPngs.length;

  if (diffDir && mode === "internal") {
    fs.mkdirSync(diffDir, { recursive: true });
  }

  for (let i = 0; i < pairedCount; i += 1) {
    const actualFile = actualPngs[i];
    const expectedFile = expectedPngs[i];
    const actualImg = decodePng(fs.readFileSync(path.join(actualDir, actualFile)));
    const expectedImg = decodePng(fs.readFileSync(path.join(expectedDir, expectedFile)));

    if (mode === "internal") {
      const pixel = compareExactPixels(actualImg, expectedImg, { buildDiffPng: Boolean(diffDir) });
      totalDiffPixels += pixel.diffPixels;
      if (!pixel.passed) visualPassed = false;
      let diffPngPath = null;
      if (diffDir && pixel.diffPng && !pixel.passed) {
        diffPngPath = path.join(diffDir, `diff-${actualFile}`);
        fs.writeFileSync(diffPngPath, pixel.diffPng);
      }
      pageVisuals.push({
        page_index: i,
        actual_file: actualFile,
        expected_file: expectedFile,
        passed: pixel.passed,
        dimensionMismatch: pixel.dimensionMismatch,
        diffPixels: pixel.diffPixels,
        diffRatio: pixel.diffRatio,
        diffBounds: pixel.diffBounds,
        diffPngPath,
      });
    } else {
      const ssim = computeWindowedSsim(actualImg, expectedImg);
      if (ssim.ssim < minSsim) minSsim = ssim.ssim;
      if (!ssim.passed) visualPassed = false;
      pageVisuals.push({
        page_index: i,
        actual_file: actualFile,
        expected_file: expectedFile,
        ...ssim,
      });
    }
  }

  const actualText = loadTextSource(actualDir, actualLedger);
  const expectedText = loadTextSource(expectedDir, expectedLedger);
  const textMultisetGate =
    actualText !== null && expectedText !== null
      ? compareTextMultiset(actualText, expectedText)
      : null;

  const layoutLedgerGate =
    actualLedger !== null && expectedLedger !== null
      ? compareLayoutLedgers(actualLedger, expectedLedger)
      : null;

  const checks = [pageCountGate.passed];
  if (pairedCount > 0 || actualPngs.length !== expectedPngs.length) {
    checks.push(visualPassed);
  }
  if (textMultisetGate !== null) checks.push(textMultisetGate.passed);
  if (layoutLedgerGate !== null) checks.push(layoutLedgerGate.passed);

  return {
    mode,
    passed: checks.every(Boolean),
    gates: {
      pageCount: pageCountGate,
      visual:
        mode === "internal"
          ? {
              kind: "exact_pixel_diff",
              passed: visualPassed,
              totalDiffPixels,
              pages: pageVisuals,
            }
          : {
              kind: "windowed_luminance_ssim",
              passed: visualPassed,
              minSsim: pairedCount === 0 ? 1 : Number(minSsim.toFixed(6)),
              threshold: EXTERNAL_MIN_SSIM,
              pages: pageVisuals,
            },
      textMultiset: textMultisetGate,
      layoutLedger: layoutLedgerGate,
    },
  };
}

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--mode" || arg === "--actual" || arg === "--expected" || arg === "--out" || arg === "--diff-dir") {
      const val = argv[i + 1];
      if (!val || val.startsWith("--")) {
        throw new Error(`Missing value for ${arg}`);
      }
      opts[arg.slice(2)] = val;
      i += 1;
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`);
    }
  }
  if (!opts.mode || !opts.actual || !opts.expected || !opts.out) {
    throw new Error(
      "Usage: fidelity-compare.mjs --mode internal|external --actual <dir> --expected <dir> --out <json> [--diff-dir <dir>]",
    );
  }
  return opts;
}

function main() {
  try {
    const opts = parseArgs(process.argv.slice(2));
    const report = compareDirectories({
      mode: opts.mode,
      actualDir: path.resolve(opts.actual),
      expectedDir: path.resolve(opts.expected),
      diffDir: opts["diff-dir"] ? path.resolve(opts["diff-dir"]) : null,
    });
    const outPath = path.resolve(opts.out);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
    process.exit(report.passed ? 0 : 1);
  } catch (err) {
    console.error(`fidelity-compare failed: ${err.message}`);
    process.exit(1);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main();
}
