// PD-640: slide wording audit for PD-449. The official Korean glossary (source 77) confirms 비교·스택형·텍스트 방향
// and the official Korean help (source 56) confirms 가로·위쪽·아래쪽. The help's vertical alignment uses 가운데, so
// 텍스트 맞춤's 중간 has no search evidence. 제목만·캡션 있는 콘텐츠·캡션 있는 그림·컬러/회색조·메모 삭제 and the
// 90°/270° direction labels also have no official Korean evidence. The current wording stays as it is, recorded without
// invented replacements; the runtime shape of 메모 표시 and the ends of 이전·다음 remain device checks.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkParitySummary } from "./parity-summary-rule.mjs";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));

const cellsOf = (line) => line.slice(1, -1).split("|").map((cell) => cell.trim());

function parityRow(markdown, group, commandPrefix) {
  const line = markdown.split("\n").find((entry) => {
    if (!entry.startsWith(`| ${group} |`)) return false;
    const cells = cellsOf(entry);
    return cells[1]?.startsWith(commandPrefix);
  });
  assert.ok(line, `missing parity row ${group} ▸ ${commandPrefix}`);
  const cells = cellsOf(line);
  assert.equal(cells.length, 6, `${group} ▸ ${commandPrefix} has 6 cells`);
  return cells;
}

function labelOf(html, act) {
  const line = html.split("\n").find((entry) => entry.includes(`data-slide-act="${act}"`));
  assert.ok(line, `missing slide menu item ${act}`);
  const label = /<span class="md-label">([^<]+)<\/span>/.exec(line)?.[1];
  assert.ok(label, `slide menu item ${act} has a label`);
  return label;
}

test("the slide UI keeps the confirmed and no-evidence labels unchanged", () => {
  const html = read("crates/consorsoffice-app/ui/index.html");
  const expected = {
    "set-layout:comparison": "비교",
    "set-layout:titleOnly": "제목만",
    "set-layout:contentWithCaption": "캡션 있는 콘텐츠",
    "set-layout:pictureWithCaption": "캡션 있는 그림",
    "text-dir:horz": "가로",
    "text-dir:rotate90": "모든 텍스트를 90° 회전",
    "text-dir:rotate270": "모든 텍스트를 270° 회전",
    "text-dir:stacked": "스택형",
    "text-anchor:top": "위쪽",
    "text-anchor:middle": "중간",
    "text-anchor:bottom": "아래쪽",
    "comment-delete": "삭제",
    "comment-prev": "이전",
    "comment-next": "다음",
    "comments-show": "메모 표시",
    "view-color:color": "컬러",
    "view-color:grayscale": "회색조",
    "view-color:bw": "흑백",
  };
  for (const [act, label] of Object.entries(expected)) {
    assert.equal(labelOf(html, act), label, act);
  }

  const canvas = read("crates/consorsoffice-app/ui/slide-canvas.js");
  for (const pair of ['comparison: "비교"', 'titleOnly: "제목만"', 'contentWithCaption: "캡션 있는 콘텐츠"', 'pictureWithCaption: "캡션 있는 그림"']) {
    assert.ok(canvas.includes(pair), `slide-canvas LAYOUT_LABELS has ${pair}`);
  }
});

test("the parity rows record official Korean evidence and no-evidence names without invented labels", () => {
  const slide = read("docs/parity/slide.md");

  const layout = parityRow(slide, "홈 ▸ 슬라이드", "레이아웃 ▸");
  assert.equal(layout[3], "같음");
  for (const token of [
    "비교",
    "`Comparison`=`비교`",
    "출처 77",
    "제목만",
    "캡션 있는 콘텐츠",
    "캡션 있는 그림",
    "출처 58",
    "`캡션이 포함된 그림 레이아웃`",
    "검색 근거 없음(PD-640)",
    "QA 지정",
  ]) {
    assert.ok(layout.join(" | ").includes(token), `layout row records ${token}`);
  }

  const direction = parityRow(slide, "홈 ▸ 단락", "텍스트 방향 ▸");
  assert.equal(direction[3], "같음");
  assert.equal(direction[2], "서식 ▸ 텍스트 방향 ▸ 같은 이름");
  for (const token of [
    "텍스트 방향",
    "스택형",
    "`Text direction`",
    "`Stacked`",
    "출처 77",
    "가로",
    "출처 56",
    "모든 텍스트를 90° 회전",
    "모든 텍스트를 270° 회전",
    "검색 근거 없음(PD-458, PD-640)",
  ]) {
    assert.ok(direction.join(" | ").includes(token), `text direction row records ${token}`);
  }

  const align = parityRow(slide, "홈 ▸ 단락", "텍스트 맞춤 ▸");
  assert.equal(align[3], "같음");
  assert.equal(align[1], "텍스트 맞춤 ▸ 위쪽·중간·아래쪽");
  assert.equal(align[2], "서식 ▸ 텍스트 맞춤 ▸ 같은 이름");
  for (const token of [
    "위쪽·가운데·아래쪽",
    "출처 56",
    "위쪽",
    "아래쪽",
    "중간",
    "검색 근거 없음(PD-640)",
  ]) {
    assert.ok(align.join(" | ").includes(token), `text alignment row records ${token}`);
  }

  const comments = parityRow(slide, "검토 ▸ 메모", "새 메모·삭제");
  assert.equal(comments[3], "같음");
  for (const token of [
    "출처 57",
    "삭제",
    "이전",
    "다음",
    "검색 근거 없음(PD-640)",
    "메모 표시",
    "옆 창",
    "실기기 동작",
    "QA 지정",
  ]) {
    assert.ok(comments.join(" | ").includes(token), `comments row records ${token}`);
  }

  const color = parityRow(slide, "보기 ▸ 컬러/회색조", "컬러·회색조·흑백");
  assert.equal(color[3], "같음");
  for (const token of ["컬러/회색조", "컬러", "회색조", "흑백", "출처 56~58", "검색 근거 없음(PD-640)"]) {
    assert.ok(color.join(" | ").includes(token), `color view row records ${token}`);
  }

  const source56 = slide.split("\n").find((line) => line.startsWith("- 공식 도움말 56:"));
  assert.ok(source56.includes("가로") && source56.includes("위쪽·가운데·아래쪽"));
  const source57 = slide.split("\n").find((line) => line.startsWith("- 공식 도움말 57:"));
  assert.ok(source57.includes("메모 표시") && source57.includes("옆 창으로 열리는지") && source57.includes("이전") && source57.includes("다음"));
  const source58 = slide.split("\n").find((line) => line.startsWith("- 공식 도움말 58:"));
  assert.ok(source58.includes("캡션이 포함된 그림 레이아웃") && source58.includes("제목만") && source58.includes("캡션 있는 콘텐츠") && source58.includes("캡션 있는 그림"));

  const glossary = read("docs/parity/sheet.md").split("\n").find((line) => line.includes("공식 용어집 77"));
  assert.ok(glossary, "the shared source 77 glossary definition exists");
  for (const token of ["`Comparison`=`비교`", "`Stacked`=`스택형`", "`Text direction`=`텍스트 방향`"]) {
    assert.ok(glossary.includes(token), `glossary defines ${token}`);
  }

  const policy = read("docs/policy-decisions.md");
  const start = policy.indexOf("## PD-640:");
  assert.ok(start >= 0, "PD-640 is recorded");
  const next = policy.indexOf("\n## PD-", start + 1);
  const section = policy.slice(start, next < 0 ? undefined : next);
  for (const token of ["검색 근거 없음", "출처 77", "출처 56~58", "실기기 동작", "문구 변경 없음"]) {
    assert.ok(section.includes(token), `PD-640 records ${token}`);
  }
  assert.deepEqual(checkParitySummary(REPO), []);
});
