// Pages wording contract (PD-645): the 편집 ▸ 변환 item names and the format sidebar's third tab name and
// contents are implemented but lack official Korean evidence in the tracked repository files. This test
// pins the current wording, the native menu order and labels, the sidebar pane sections and the two
// unverified parity rows so a later change has to bring evidence with it.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkParitySummary } from "./parity-summary-rule.mjs";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));

test("Pages 편집 ▸ 변환 keeps the current web and native item names", () => {
  const html = read("crates/consorsoffice-app/ui/index.html");
  const submenu = /<div class="md-sub" data-kinds="PAGES"[^>]*>\s*<span class="md-label">변환<\/span>[\s\S]*?<div class="md-sub-panel[^"]*" role="menu" aria-label="변환">([\s\S]*?)<\/div>\s*<\/div>/.exec(html);
  assert.ok(submenu, "the Pages 변환 submenu exists");
  const labels = [...submenu[1].matchAll(/<span class="md-label">([^<]+)<\/span>/g)].map((match) => match[1]);
  const commands = [...submenu[1].matchAll(/data-studio-menu-cmd="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(labels, ["대문자로", "소문자로", "첫 글자를 대문자로"]);
  assert.deepEqual(commands, ["text-case-upper", "text-case-lower", "text-case-title"]);

  const items = read("crates/consorsoffice-desktop/src/native_menu/items_pages.rs");
  const nativeLabel = (id) => {
    const at = items.indexOf(`"${id}"`);
    if (at < 0) return undefined;
    const rest = items.slice(at + id.length + 2);
    return /^,\s*"([^"]+)"/.exec(rest)?.[1];
  };
  assert.equal(nativeLabel("edit:transform-upper"), "대문자로");
  assert.equal(nativeLabel("edit:transform-lower"), "소문자로");
  assert.equal(nativeLabel("edit:transform-title"), "첫 글자를 대문자로");
  const layout = read("crates/consorsoffice-desktop/src/native_menu/layout/pages.rs");
  const transform = /token: PAGES_TRANSFORM,\s*title: "([^"]+)",\s*lines: &\[([\s\S]*?)\],/.exec(layout);
  assert.ok(transform, "the native 변환 submenu exists");
  assert.equal(transform[1], "변환");
  assert.deepEqual(
    [...transform[2].matchAll(/"([^"]+)"/g)].map((match) => match[1]),
    ["edit:transform-upper", "edit:transform-lower", "edit:transform-title"]
  );
});

test("the Pages format sidebar third tab keeps 추가 and its more-content sections", () => {
  const html = read("crates/consorsoffice-app/ui/index.html");
  const tab = /<button id="btn-pages-tab-more"[^>]*>([^<]*)<\/button>/.exec(html);
  assert.ok(tab, "the third format sidebar tab exists");
  assert.equal(tab[1], "추가");
  assert.match(tab[0], /role="tab"/);
  assert.match(tab[0], /aria-controls="pages-pane-more"/);
  assert.match(tab[0], /data-pages-tab="more"/);

  const pane = /<div id="pages-pane-more"[\s\S]*?(?=<div id="pages-pane-toc")/.exec(html)?.[0];
  assert.ok(pane, "the pages-pane-more tab panel exists");
  const sections = [...pane.matchAll(/class="pages-insp-label"[^>]*>([^<]+)</g)].map((match) => match[1]);
  assert.deepEqual(sections, [
    "대문자",
    "합자",
    "기준선",
    "첫 글자 확대",
    "윤곽선 및 그림자",
    "페이지 나누기",
    "단락 테두리 및 규칙",
  ]);
  const checkboxLabels = [...pane.matchAll(/<label class="dialog-checkbox"><input[^>]*\/> ([^<]+)<\/label>/g)].map((match) => match[1]);
  assert.deepEqual(checkboxLabels, [
    "첫 글자 확대",
    "윤곽선",
    "그림자",
    "새로운 페이지에서 단락 시작",
    "다음 단락과 함께 유지",
    "같은 페이지에 줄 유지",
    "첫 줄 및 마지막 줄 분리 방지",
  ]);
  assert.ok(pane.includes(">단락 테두리 및 규칙…</button>"));
});

test("the two unverified parity rows keep ≠? with the PD-645 no-evidence note and summary stays consistent", () => {
  const lines = read("docs/parity/pages.md").split("\n");
  const transform = lines.find((line) => line.startsWith("| 편집 | 변환 ▸ 대문자로·소문자로·첫 글자를 대문자로 |"));
  const more = lines.find((line) => line.startsWith("| 사이드바 ▸ 포맷 | 텍스트 탭 ▸ 더 보기 |"));
  assert.ok(transform && more);
  const cells = (line) => line.slice(1, -1).split("|").map((cell) => cell.trim());
  assert.deepEqual(cells(transform).slice(0, 4), [
    "편집",
    "변환 ▸ 대문자로·소문자로·첫 글자를 대문자로",
    "≠? 대문자로·소문자로·첫 글자를 대문자로",
    "같음",
  ]);
  assert.deepEqual(cells(more).slice(0, 4), [
    "사이드바 ▸ 포맷",
    "텍스트 탭 ▸ 더 보기",
    "≠? 추가",
    "같음",
  ]);
  for (const row of [transform, more]) {
    assert.ok(row.includes("PD-645"), "the row records PD-645");
    assert.ok(row.includes("근거 없음"), "the row records no official evidence");
  }
  const decisions = read("docs/policy-decisions.md");
  assert.ok(decisions.includes("## PD-645:"));
  assert.ok(decisions.includes("근거 없음"));
  assert.deepEqual(checkParitySummary(REPO), []);
});
