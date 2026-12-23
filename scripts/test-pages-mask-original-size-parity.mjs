// Pages 원본 크기 with a mask parity row: neither the Korean manual nor the older guide states what
// 원본 크기 does to a masked picture or gives an official Korean name for the button. The existing
// behavior (keep the crop ratios, resize the picture to its file pixel size within 1~500 mm, say
// 원본 크기 (마스크 비율 유지)) and the current label stay; no alternate name or new behavior is added.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkParitySummary } from "./parity-summary-rule.mjs";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));

test("the parity row keeps the original-size label and records the no-evidence mask decision", () => {
  const markdown = read("docs/parity/pages.md");
  const line = markdown.split(/\r?\n/).find((entry) => entry.startsWith("| 정렬 탭 ▸ 크기 |"));
  assert.ok(line, "the 정렬 탭 ▸ 크기 row exists");
  const cells = line.slice(1, -1).split("|").map((cell) => cell.trim());
  assert.equal(cells.length, 6);
  assert.deepEqual(cells.slice(0, 4), ["정렬 탭 ▸ 크기", "원본 크기", "원본 크기", "같음"]);
  assert.equal(cells[2].includes("≠"), false, "the current label stays without an unverified difference mark");
  for (const token of [
    "ui/doc-word-image.js",
    "ui/doc-image.js",
    "ui/doc-word-model.js",
    "native_menu/layout/pages.rs",
    "PD-453",
    "PD-644",
    "검색 근거 없음",
    "15.4",
    "구판 5.2",
    "근거 없음",
    "가린 비율을 유지",
    "1~500mm",
    "원본 크기 (마스크 비율 유지)",
    "test-pages-mask-original-size-parity.mjs",
  ]) {
    assert.ok(cells.join(" | ").includes(token), `row names ${token}`);
  }
  assert.deepEqual(checkParitySummary(REPO), []);
});

test("PD-644 records the no-evidence decision and the unchanged summary counts", () => {
  const policy = read("docs/policy-decisions.md");
  const start = policy.indexOf("## PD-644:");
  assert.ok(start >= 0, "PD-644 is recorded");
  const next = policy.indexOf("\n## PD-", start + 1);
  const section = policy.slice(start, next < 0 ? undefined : next);
  for (const token of [
    "검색 근거 없음",
    "15.4·5.2",
    "PD-453",
    "PD-459",
    "가린 비율",
    "restoreOriginalSize",
    "eoImageCrop",
    "eoImageMask",
    "1~500mm",
    "원본 크기 (마스크 비율 유지)",
    "근거 없음",
    "test-pages-mask-original-size-parity.mjs",
    "test-webui-pages-parity-pd453.mjs",
  ]) {
    assert.ok(section.includes(token), `PD-644 names ${token}`);
  }
  const office = read("docs/office-parity.md");
  const note = office.split(/\r?\n/).find((entry) => entry.startsWith("- PD-644(Pages):"));
  assert.ok(note, "the parity summary carries the PD-644 note");
  assert.match(note, /검색 근거 없음/);
  assert.match(note, /가린 비율 유지/);
  assert.match(note, /상태 수 변화 없음/);
});

test("원본 크기 keeps crop and mask data while restoring only the file pixel size", () => {
  const wordImage = read("crates/consorsoffice-app/ui/doc-word-image.js");
  const command = /commands\?\.register\("image-original-size",[\s\S]*?\n  \}\);/.exec(wordImage)?.[0] ?? "";
  assert.ok(command, "the image-original-size command exists");
  assert.match(command, /M\(\)\.imageLayoutOf\(img\)\.crop/);
  assert.match(command, /api\(\)\.restoreOriginalSize\(img\)/);
  assert.match(command, /"원본 크기 \(마스크 비율 유지\)"/);
  assert.match(command, /"원본 크기"/);
  assert.equal(/(?:delete\s+\w+\.crop|eoImageCrop\s*=|crop\s*[:=]\s*\{)/.test(command), false, "the command does not edit the mask");
  assert.match(wordImage, /decision PD-644 keeps this behavior and the name/);

  const image = read("crates/consorsoffice-app/ui/doc-image.js");
  assert.match(image, /const MIN_DIALOG_MM = 1;/);
  assert.match(image, /const MAX_DIALOG_MM = 500;/);
  const restore = /function restoreOriginalSize\(img\) \{[\s\S]*?\n    \}/.exec(image)?.[0] ?? "";
  assert.ok(restore, "restoreOriginalSize exists");
  assert.match(restore, /const nat = img && editor\(\)\?\.contains\(img\) \? naturalDimensionsPx\(img\) : null;/);
  assert.match(restore, /const wMm = \(nat\.widthPx \* EMU_PER_PX\) \/ EMU_PER_MM;/);
  assert.match(restore, /const hMm = \(nat\.heightPx \* EMU_PER_PX\) \/ EMU_PER_MM;/);
  assert.match(restore, /if \(wMm < MIN_DIALOG_MM \|\| hMm < MIN_DIALOG_MM \|\| wMm > MAX_DIALOG_MM \|\| hMm > MAX_DIALOG_MM\)/);
  assert.match(restore, /return \{ error: "원본 크기가 " \+ MIN_DIALOG_MM \+ "mm 이상 " \+ MAX_DIALOG_MM \+ "mm 이하 범위를 벗어나 적용하지 않았습니다" \};/);
  assert.match(restore, /applyImageSizeEmu\(img, nat\.widthPx \* EMU_PER_PX, nat\.heightPx \* EMU_PER_PX\);/);
  assert.equal(/crop|eoImageCrop|maskShape|eoImageMask/i.test(restore), false, "restoreOriginalSize leaves crop and mask data alone");

  const applySize = /function applyImageSizeEmu\(img, widthEmu, heightEmu\) \{[\s\S]*?\n  \}/.exec(image)?.[0] ?? "";
  assert.ok(applySize, "applyImageSizeEmu exists");
  assert.match(applySize, /img\.dataset\.eoImageWidthEmu = String\(w\);/);
  assert.match(applySize, /img\.dataset\.eoImageHeightEmu = String\(h\);/);
  assert.equal(/crop|mask/i.test(applySize), false, "sizing the picture never edits its mask");

  const model = read("crates/consorsoffice-app/ui/doc-word-model.js");
  const flags = /function imageFlags\(node\) \{[\s\S]*?\n  \}/.exec(model)?.[0] ?? "";
  assert.ok(flags, "imageFlags exists");
  assert.match(flags, /if \(crop\.left \|\| crop\.top \|\| crop\.right \|\| crop\.bottom\) out\.crop = crop;/);
  assert.match(flags, /if \(maskShape\) out\.maskShape = maskShape;/);
  assert.match(model, /const permille = \(v\) => String\(Math\.round\(v\) \/ 1000\) \+ "%";/);
  assert.match(model, /\[crop\.top, crop\.right, crop\.bottom, crop\.left\]\.map\(permille\)\.join\(" "\)/);
  assert.match(model, /if \(crop\.left \|\| crop\.top \|\| crop\.right \|\| crop\.bottom\) data\.eoImageCrop = \[crop\.left, crop\.top, crop\.right, crop\.bottom\]\.join\(","\);/);

  const domTest = read("scripts/test-webui-pages-parity-pd453.mjs");
  assert.match(domTest, /test\("원본 크기 keeps the mask as the part of the picture it hides"/);
  assert.match(domTest, /assert\.deepEqual\(saved\(h\)\.crop, \{ left: 10000, top: 0, right: 20000, bottom: 5000 \}/);
});

test("web, sidebar, context and native menus keep the current 원본 크기 label", () => {
  const html = read("crates/consorsoffice-app/ui/index.html");
  const menuLine = html.split(/\r?\n/).find((line) => line.includes('data-studio-menu-cmd="image-original-size"'));
  assert.ok(menuLine, "the web image-original-size item exists");
  assert.match(menuLine, /md-label">원본 크기</);
  const sideLine = html.split(/\r?\n/).find((line) => line.includes('data-pages-obj-cmd="image-original-size"'));
  assert.ok(sideLine, "the Pages format sidebar image-original-size button exists");
  assert.match(sideLine, />원본 크기</);

  const contextMenu = read("crates/consorsoffice-app/ui/doc-context-menu.js");
  assert.match(contextMenu, /\{ label: "원본 크기", edits: true, run: \(\) => wrapCommand\("image-original-size"\) \}/);

  const items = read("crates/consorsoffice-desktop/src/native_menu/items_pages.rs");
  assert.match(items, /sc!\(\s*"format:image-original-size",\s*"원본 크기",\s*"image-original-size"\s*\)/);
  const layout = read("crates/consorsoffice-desktop/src/native_menu/layout/pages.rs");
  assert.match(layout, /"format:image-original-size",/);
});
