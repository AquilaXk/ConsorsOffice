import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { readText } from "./test-support/read-text.mjs";

// PD-562: the slide action row splits supported hyperlink jumps from the security-excluded actions, and the window,
// monitor and Pages toolbar-customize rows that already had scope-out reasons are counted as 범위 밖.

const REPO = new URL("../", import.meta.url);
const read = (rel) => readText(fileURLToPath(new URL(rel, REPO)));
const UI = (name) => fileURLToPath(new URL("../crates/consorsoffice-app/ui/" + name, import.meta.url));
const STATUSES = new Set(["같음", "일부", "없음", "범위 밖"]);

function rowsOf(markdown) {
  const rows = [];
  for (const line of markdown.split("\n")) {
    if (!line.startsWith("|")) continue;
    const cells = line.split("|").slice(1, -1).map((cell) => cell.trim());
    if (cells.length < 6 || !STATUSES.has(cells[3])) continue;
    rows.push({ group: cells[0], official: cells[1], ours: cells[2], status: cells[3], evidence: cells[4], memo: cells[5] });
  }
  return rows;
}

function countByStatus(rows) {
  const counts = { 같음: 0, 일부: 0, 없음: 0, "범위 밖": 0 };
  for (const row of rows) counts[row.status] += 1;
  return counts;
}

function summaryOf(markdown) {
  const out = {};
  for (const line of markdown.split("\n")) {
    if (!line.startsWith("|")) continue;
    const cells = line.split("|").slice(1, -1).map((cell) => cell.trim());
    if (cells.length !== 10 || !["문서", "시트", "슬라이드", "한글", "Pages", "합계"].includes(cells[0])) continue;
    const values = cells.slice(1, 6).map(Number);
    if (values.every(Number.isFinite)) out[cells[0]] = values;
  }
  return out;
}

test("the parity tables and the office summary count the chosen rows as 범위 밖", () => {
  const doc = rowsOf(read("docs/parity/doc.md"));
  const sheet = rowsOf(read("docs/parity/sheet.md"));
  const slide = rowsOf(read("docs/parity/slide.md"));
  const hwp = rowsOf(read("docs/parity/hwp.md"));
  const pages = rowsOf(read("docs/parity/pages.md"));

  const slideLink = slide.find((row) => row.official === "실행(동작) ▸ 하이퍼링크");
  assert.ok(slideLink, "the hyperlink row is split out");
  assert.equal(slideLink.status, "같음");
  assert.match(slideLink.evidence, /PD-562/);
  assert.match(slideLink.memo, /하이퍼링크/);

  const slideExcluded = slide.find((row) => row.official.startsWith("실행(동작) ▸ 프로그램 실행"));
  assert.ok(slideExcluded, "the security-excluded actions have their own row");
  assert.equal(slideExcluded.status, "범위 밖");
  assert.match(slideExcluded.evidence, /PD-455/);
  assert.match(slideExcluded.evidence, /PD-\d+/);

  const monitor = slide.find((row) => row.official === "해상도·모니터 선택");
  assert.equal(monitor?.status, "범위 밖");
  assert.match(monitor.evidence, /PD-080/);
  const slideWindow = slide.find((row) => row.group === "보기 ▸ 창");
  assert.equal(slideWindow?.status, "같음");
  assert.match(slideWindow.evidence, /PD-1135/);

  const sheetWindow = sheet.find((row) => row.group === "보기 ▸ 창" && row.official.includes("새 창"));
  assert.equal(sheetWindow?.status, "같음");
  assert.match(sheetWindow.evidence, /PD-454/);
  assert.match(sheetWindow.evidence, /PD-1135/);
  const sheetHide = sheet.find((row) => row.group === "보기 ▸ 창" && row.official.includes("숨기기·숨기기 취소"));
  assert.equal(sheetHide?.status, "범위 밖");
  assert.match(sheetHide.evidence, /PD-454/);
  assert.match(sheetHide.evidence, /PD-562/);

  const pagesToolbar = pages.find((row) => row.official === "도구 막대 사용자화");
  assert.equal(pagesToolbar?.status, "범위 밖");
  assert.match(pagesToolbar.evidence, /PD-399/);
  assert.match(pagesToolbar.evidence, /PD-562/);

  const counts = {
    문서: [doc.length, countByStatus(doc)],
    시트: [sheet.length, countByStatus(sheet)],
    슬라이드: [slide.length, countByStatus(slide)],
    한글: [hwp.length, countByStatus(hwp)],
    Pages: [pages.length, countByStatus(pages)],
  };

  const summary = summaryOf(read("docs/office-parity.md"));
  const totals = [doc, sheet, slide, hwp, pages].map((rows) => {
    const c = countByStatus(rows);
    return [rows.length, c.같음, c.일부, c.없음, c["범위 밖"]];
  });
  assert.deepEqual(summary["합계"], [0, 1, 2, 3, 4].map((i) => totals.reduce((sum, row) => sum + row[i], 0)));
  assert.match(read("docs/office-parity.md"), /범위 안 항목\(범위 밖 제외\)은 \d+개이고 그중 같음은 \d+개\([\d.]+%\)다/);
});

test("the slide action dialog supports only 없음 and 하이퍼링크 jumps, and the excluded actions stay out", () => {
  const html = read("crates/consorsoffice-app/ui/index.html");
  const items = read("crates/consorsoffice-desktop/src/native_menu/items_slide.rs");
  const native = read("crates/consorsoffice-app/ui/native-menu-slide.js");
  const menu = html.match(/<div class="md-item"[^>]*data-slide-act="action-dialog"[^>]*><span class="md-label">([^<]+)<\/span>/g) || [];
  assert.equal(menu.length, 1);
  assert.match(menu[0], />실행…<\/span>/);
  assert.match(items, /sl!\("slide:action-dialog", "실행…", "action-dialog"\)/);
  assert.match(native, /"slide:action-dialog": "slide-act:action-dialog"/);

  const kind = html.match(/<select id="slide-action-kind"[^>]*>(.*?)<\/select>/s);
  assert.ok(kind);
  assert.deepEqual([...kind[1].matchAll(/<option value="([^"]+)">([^<]+)<\/option>/g)].map((m) => [m[1], m[2]]), [["none", "없음"], ["jump", "하이퍼링크"]]);
  assert.doesNotMatch(kind[1], /program|macro|object|sound|소리|매크로|개체 실행/);
  assert.match(html, /<div class="dialog-title"><span id="slide-action-dialog-title">실행 설정<\/span>/);
  assert.deepEqual([...html.matchAll(/data-sa-tab="([^"]+)"/g)].map((m) => m[1]), ["click", "hover"]);

  const env = {};
  loadUiModule(UI("slide-fx.js"), env);
  loadUiModule(UI("slide-actions.js"), env);
  const fx = env.__CONSORSOFFICE_SLIDE_FX__;
  const actions = env.__CONSORSOFFICE_SLIDE_ACTIONS__;
  for (const wire of ["next", "previous", "first", "last", "slide:1", "slide:2000"]) {
    assert.equal(fx.normalize({ actionClick: wire }, "textbox").actionClick, wire);
    assert.equal(fx.normalize({ actionHover: wire }, "shape").actionHover, wire);
  }
  for (const hostile of ["program", "ppaction://program", "macro", "object", "sound", "file:///etc/passwd", "https://example.test/", "slide:0", "slide:2001", "", 7, null]) {
    assert.equal(fx.normalize({ actionClick: hostile, actionHover: hostile }, "textbox").actionClick, undefined, String(hostile));
    assert.equal(fx.normalize({ actionClick: hostile, actionHover: hostile }, "textbox").actionHover, undefined, String(hostile));
  }
  assert.deepEqual(["next", "previous", "first", "last", "slide:2", "program", "sound"].map((wire) => actions.jumpTarget(wire, 1, 3)), [2, 0, 0, 2, 1, -1, -1]);
});

test("the scope-out window, monitor and Pages toolbar commands are not in the menus", () => {
  const html = read("crates/consorsoffice-app/ui/index.html");
  const menuStart = html.indexOf('id="menu-bar"');
  const menuEnd = html.indexOf("</nav>", menuStart);
  const menuBar = menuStart >= 0 && menuEnd > menuStart ? html.slice(menuStart, menuEnd) : html;
  for (const label of ["해상도", "모니터 선택", "도구 막대 사용자화"]) {
    assert.equal(menuBar.includes(`>${label}<`), false, label);
  }
  // 창 전환 is DOC/PAGES/SHEET/SLIDE/HWP/BASE/BOARD/PDF (PD-1119, PD-1135, PD-1137, PD-1139, PD-1140); START/CONV never expose it.
  const switchLines = html.split(/\r?\n/).filter((line) => line.includes(">창 전환<"));
  assert.ok(switchLines.length > 0, "창 전환 menu item exists");
  for (const line of switchLines) {
    assert.match(line, /data-kinds="DOC PAGES SHEET SLIDE HWP BASE BOARD PDF"/, "창 전환 stays DOC/PAGES/SHEET/SLIDE/HWP/BASE/BOARD/PDF-only");
  }
  // 계단식 배열 is SLIDE/BASE/BOARD/PDF-only (PD-1135, PD-1139, PD-1140).
  const cascadeLines = html.split(/\r?\n/).filter((line) => line.includes(">계단식 배열<"));
  assert.ok(cascadeLines.length > 0, "계단식 배열 menu item exists");
  for (const line of cascadeLines) {
    assert.match(line, /data-kinds="SLIDE BASE BOARD PDF"/, "계단식 배열 stays SLIDE/BASE/BOARD/PDF-only");
  }
  assert.equal(html.includes("window-hide"), false);
  assert.equal(html.includes("window-unhide"), false);
  for (const file of [
    "crates/consorsoffice-desktop/src/native_menu/items_slide.rs",
    "crates/consorsoffice-desktop/src/native_menu/items_sheet.rs",
    "crates/consorsoffice-desktop/src/native_menu/items_pages.rs",
  ]) {
    const source = read(file);
    for (const label of ["새 창", "모두 정렬", "계단식 배열", "창 전환", "해상도", "모니터 선택", "도구 막대 사용자화"]) {
      assert.equal(source.includes(`"${label}"`), false, `${file}: ${label}`);
    }
  }
  assert.equal(read("crates/consorsoffice-desktop/src/native_menu/layout/slide.rs").includes("monitor"), false);
});
