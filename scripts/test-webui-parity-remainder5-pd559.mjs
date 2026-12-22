import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule } from "./test-support/modules.mjs";
import { readText } from "./test-support/read-text.mjs";

// PD-559: 패리티 잔여 5차 — 범위 밖 하위 항목 분리(XPS·EPUB·온라인 비디오)와
// 슬라이드 이동 경로·문서/Pages 내보내기·시트 함수 수 행을 구현·기존 구현 증거로 마감한다.

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const read = (rel) => readText(path.join(ROOT, rel));

async function openSlide() {
  const h = await createWorkspaceHarness({ search: "?module=SLIDE&win=w-rem5-slide" });
  await flushAsyncTurns(10);
  switchModule(h.document, "SLIDE");
  await flushAsyncTurns(6);
  return h;
}

const STATUSES = new Set(["같음", "일부", "없음", "범위 밖", "미확인"]);

function rowCells(line) {
  return line.split("|").slice(1, -1).map((cell) => cell.trim());
}

function countParityRows(text) {
  const counts = { items: 0, "같음": 0, "일부": 0, "없음": 0, "범위 밖": 0, "미확인": 0 };
  for (const line of text.split("\n")) {
    if (!line.startsWith("|")) continue;
    const cells = rowCells(line);
    if (cells.length !== 6 || !STATUSES.has(cells[3])) continue;
    counts.items += 1;
    counts[cells[3]] += 1;
  }
  return counts;
}

function rowStatus(text, official) {
  const line = text.split("\n").find((l) => l.startsWith("|") && rowCells(l)[1] === official);
  assert.ok(line, `missing parity row: ${official}`);
  return rowCells(line)[3];
}

test("parity tables and the summary match the split rows and totals", () => {
  const doc = read("docs/parity/doc.md");
  const sheet = read("docs/parity/sheet.md");
  const slide = read("docs/parity/slide.md");
  const pages = read("docs/parity/pages.md");
  const parity = read("docs/office-parity.md");

  assert.equal(rowStatus(doc, "내보내기 ▸ PDF/XPS 문서 만들기 ▸ PDF"), "같음");
  assert.equal(rowStatus(doc, "내보내기 ▸ PDF/XPS 문서 만들기 ▸ XPS"), "범위 밖");
  assert.equal(rowStatus(pages, "내보내기 ▸ PDF·DOCX·텍스트·RTF"), "같음");
  assert.equal(rowStatus(pages, "내보내기 ▸ EPUB"), "범위 밖");
  assert.equal(rowStatus(slide, "비디오 ▸ 내 PC의 비디오"), "같음");
  assert.equal(rowStatus(slide, "온라인 비디오"), "범위 밖");
  assert.equal(rowStatus(slide, "이동 경로"), "같음");
  assert.equal(rowStatus(sheet, "함수 수"), "같음");
  for (const text of [doc, sheet, slide, pages]) assert.match(text, /PD-559/);

  const rows = {
    문서: countParityRows(doc),
    시트: countParityRows(sheet),
    슬라이드: countParityRows(slide),
    한글: countParityRows(read("docs/parity/hwp.md")),
    Pages: countParityRows(pages),
  };
  const expected = {
    문서: { items: 177, "같음": 120, "일부": 30, "없음": 1, "범위 밖": 26, "미확인": 0 },
    시트: { items: 153, "같음": 121, "일부": 7, "없음": 2, "범위 밖": 23, "미확인": 0 },
    슬라이드: { items: 133, "같음": 98, "일부": 12, "없음": 2, "범위 밖": 21, "미확인": 0 },
    한글: { items: 115, "같음": 86, "일부": 14, "없음": 11, "범위 밖": 4, "미확인": 0 },
    Pages: { items: 87, "같음": 76, "일부": 3, "없음": 3, "범위 밖": 5, "미확인": 0 },
  };
  const sum = { items: 0, "같음": 0, "일부": 0, "없음": 0, "범위 밖": 0, "미확인": 0 };
  for (const [app, count] of Object.entries(rows)) {
    assert.deepEqual(count, expected[app], app);
    for (const key of Object.keys(sum)) sum[key] += count[key];
  }
  const summaryLine = parity.split("\n").find((l) => l.startsWith("| 합계 |"));
  const summary = rowCells(summaryLine).slice(1, 6).map(Number);
  assert.deepEqual(summary, [sum.items, sum["같음"], sum["일부"], sum["없음"], sum["범위 밖"]], "summary totals");
  assert.match(parity, /같음은 501개\(85\.5%\)/);
  assert.match(parity, /PDF\/XPS의 XPS, Pages EPUB 내보내기/);
  assert.match(parity, /온라인 비디오/);
});

test("DOC and Pages export offer the in-scope formats and leave XPS/EPUB out of scope", async () => {
  const h = await createWorkspaceHarness({ search: "?module=DOC&win=w-rem5-export" });
  await flushAsyncTurns(8);
  const ui = h.host.__CONSORSOFFICE_EXPORT_UI__;
  const docExts = ui.formatsForModule("DOC").map((item) => item.ext);
  assert.deepEqual(docExts, ["docx", "odt", "rtf", "pages", "md", "txt", "pdf"]);
  for (const ext of ["pdf", "docx", "rtf", "txt", "md", "odt"]) assert.ok(docExts.includes(ext), ext);
  assert.ok(!docExts.includes("xps"), "XPS is out of scope");
  assert.ok(!docExts.includes("epub"), "EPUB is out of scope");
  const allExts = Object.values(ui.EXPORT_SPECS).flat().map((item) => item.ext);
  assert.ok(!allExts.includes("xps") && !allExts.includes("epub"));
  assert.ok(h.document.querySelector('.md-item[data-export-format="pdf"]'), "PDF menu export exists");
  assert.ok(h.document.querySelector('.md-item[data-export-dialog]'), "export dialog exists");
});

test("SLIDE 이동 경로 carries all eight official path commands and applies each preset", async () => {
  const h = await openSlide();
  const names = ["down", "up", "left", "right", "circle", "square", "triangle", "custom"];
  const labels = names.map((name) => h.document.querySelector(`#menu-bar [data-slide-act="anim-path:${name}"] .md-label`)?.textContent);
  assert.deepEqual(labels, [
    "선: 아래로", "선: 위로", "선: 왼쪽", "선: 오른쪽",
    "도형: 원", "도형: 사각형", "도형: 삼각형", "사용자 지정 경로",
  ]);
  const native = h.host.__CONSORSOFFICE_NATIVE_MENU_SLIDE__;
  const nativeIds = ["down", "up", "left", "right", "circle", "square", "triangle", "custom"];
  for (const name of nativeIds) {
    assert.equal(native.ACTIONS[`slide:anim-path-${name}`], "slide-menu");
    assert.equal(native.SLIDE_MENU_ACT[`slide:anim-path-${name}`], `anim-path:${name}`);
  }
  const pathApi = h.host.__CONSORSOFFICE_SLIDE_ANIM_PATH__;
  assert.deepEqual(Object.keys(pathApi.PRESETS), ["down", "up", "left", "right", "circle", "square", "triangle"]);
  assert.equal(pathApi.LABELS.custom, "사용자 지정 경로");

  const canvas = h.host.__CONSORSOFFICE_SLIDE_CANVAS__;
  canvas.addElement({ kind: "textbox", x: 40, y: 40, w: 260, h: 60, text: "경로", fontSizePt: 18 });
  canvas.selectElement(canvas.getElements()[0].id);
  const ext = h.host.__CONSORSOFFICE_SLIDE_EXT__;
  for (const name of Object.keys(pathApi.PRESETS)) {
    assert.equal(h.host.__CONSORSOFFICE_SLIDE_RUN_ACT__(`anim-path:${name}`), true, name);
    const anim = canvas.currentSlide().anims.at(-1);
    assert.equal(anim.class, "path");
    assert.equal(anim.effect, "motionPath");
    assert.equal(anim.path, ext.canonicalPath(pathApi.PRESETS[name]));
  }
  assert.equal(canvas.currentSlide().anims.length, 7);
  assert.equal(h.host.__CONSORSOFFICE_SLIDE_RUN_ACT__("anim-path:custom"), true);
  assert.ok(h.document.querySelector(".slide-path-draw"), "custom path drawing starts on the stage");
});

test("SLIDE video row carries only the PC video command; online video stays out of scope", async () => {
  const h = await openSlide();
  const item = h.document.querySelector('#menu-bar [data-slide-act="insert-video"]');
  assert.equal(item?.querySelector(".md-label")?.textContent, "내 PC의 비디오");
  assert.equal(h.host.__CONSORSOFFICE_NATIVE_MENU_SLIDE__.ACTIONS["slide:insert-video"], "slide-act:insert-video");
  const labels = [...h.document.querySelectorAll('#menu-bar [data-slide-act] .md-label')].map((el) => el.textContent);
  assert.ok(labels.includes("내 PC의 비디오"));
  assert.ok(!labels.includes("온라인 비디오"), "online video is not offered under the network policy");
  const input = h.document.getElementById("slide-video-file-input");
  assert.match(input.getAttribute("accept"), /\.mp4/);
  assert.match(input.getAttribute("accept"), /\.mov/);
  assert.equal(h.host.__CONSORSOFFICE_SLIDE_RUN_ACT__("insert-video"), true);
});

test("SHEET function count leaves only the fifteen policy-excluded functions", () => {
  const parity = read("docs/sheet-function-parity.md");
  assert.match(parity, /기준 목록 521개 중 우리 엔진은 \*\*506개\*\*/);
  assert.match(parity, /없는 것은 \*\*15개\*\*/);
  const section = parity.split("## 없는 함수 15개")[1].split("\n## ")[0];
  const rows = section.split("\n").filter((line) => line.startsWith("|") && !line.includes("---"));
  const names = rows.slice(1).map((line) => rowCells(line)[1].replaceAll("`", ""));
  assert.equal(names.length, 15);
  assert.deepEqual(new Set(names), new Set([
    "DETECTLANGUAGE", "TRANSLATE", "IMAGE", "RTD", "STOCKHISTORY",
    "CUBEKPIMEMBER", "CUBEMEMBER", "CUBEMEMBERPROPERTY", "CUBERANKEDMEMBER", "CUBESET", "CUBESETCOUNT", "CUBEVALUE",
    "CALL", "REGISTER.ID", "WEBSERVICE",
  ]));
  for (const line of rows.slice(1)) assert.match(line, /대상 아님|위와 같다|온라인|외부|네트워크|큐브/, line);
});
