// 슬라이드 문구(PD-455, PD-637): 공식 한국어 근거가 확인되지 않은 애니메이션 효과 이름(바퀴·분할·펄스·색 윤곽선·흔들기·올라가기),
// 효과 옵션 항목(원·상자·마름모·더하기, 1~8 스포크, 세로·가로 안쪽·바깥쪽), 실행 대화상자의 첫째 슬라이드·슬라이드…, 노트 마스터는
// 현재 표기를 그대로 둔다. 이미 확인된 도형·올라오기와 함께 웹·네이티브 메뉴, 패리티 표, 정책 결정의 기록을 계약으로 고정한다.
import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { checkParitySummary } from "./parity-summary-rule.mjs";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));

function parityRow(markdown, prefix) {
  const row = markdown.split("\n").find((line) => line.startsWith(prefix));
  assert.ok(row, `parity row exists: ${prefix}`);
  const cells = row.slice(1, -1).split("|").map((cell) => cell.trim());
  assert.equal(cells.length, 6, `${prefix} row has six cells`);
  return cells;
}

function selectBody(html, id) {
  const at = html.indexOf(`<select id="${id}"`);
  assert.ok(at >= 0, `select ${id} exists`);
  const end = html.indexOf("</select>", at);
  assert.ok(end > at, `select ${id} closes`);
  return html.slice(at, end);
}

function optionLabels(html, id) {
  return [...selectBody(html, id).matchAll(/<option value="([^"]+)"[^>]*>([^<]*)<\/option>/g)].map((m) => m[2]);
}

function optionMap(html, id) {
  return Object.fromEntries([...selectBody(html, id).matchAll(/<option value="([^"]+)"[^>]*>([^<]*)<\/option>/g)].map((m) => [m[1], m[2]]));
}

test("the animation effect labels stay in the module, the web menu and the animation dialog", () => {
  const anim = read("crates/consorsoffice-app/ui/slide-anim.js");
  for (const snippet of [
    '"entrance:shape": "도형", "entrance:wheel": "바퀴", "entrance:split": "분할", "entrance:float": "올라오기",',
    '"emphasis:spin": "회전", "emphasis:growShrink": "확대/축소", "emphasis:pulse": "펄스", "emphasis:lineColor": "색 윤곽선", "emphasis:teeter": "흔들기",',
    '"exit:shape": "도형", "exit:wheel": "바퀴", "exit:split": "분할", "exit:float": "올라가기",',
  ]) {
    assert.ok(anim.includes(snippet), snippet);
  }

  const html = read("crates/consorsoffice-app/ui/index.html");
  const menu = [
    ["anim:entrance:shape", "도형"],
    ["anim:entrance:wheel", "바퀴"],
    ["anim:entrance:split", "분할"],
    ["anim:entrance:float", "올라오기"],
    ["anim:emphasis:pulse", "펄스"],
    ["anim:emphasis:lineColor", "색 윤곽선"],
    ["anim:emphasis:teeter", "흔들기"],
    ["anim:exit:shape", "도형"],
    ["anim:exit:wheel", "바퀴"],
    ["anim:exit:split", "분할"],
    ["anim:exit:float", "올라가기"],
  ];
  for (const [act, label] of menu) {
    const at = html.indexOf(`data-slide-act="${act}"`);
    assert.ok(at >= 0 && html.slice(at, at + 300).includes(`<span class="md-label">${label}</span>`), act);
  }

  const effects = optionMap(html, "slide-anim-effect");
  for (const [value, label] of [
    ["entrance:shape", "도형"],
    ["entrance:wheel", "바퀴"],
    ["entrance:split", "분할"],
    ["entrance:float", "올라오기"],
    ["emphasis:pulse", "펄스"],
    ["emphasis:lineColor", "색 윤곽선"],
    ["emphasis:teeter", "흔들기"],
    ["exit:shape", "도형"],
    ["exit:wheel", "바퀴"],
    ["exit:split", "분할"],
    ["exit:float", "올라가기"],
  ]) {
    assert.equal(effects[value], label, value);
  }

  const native = read("crates/consorsoffice-desktop/src/native_menu/items_slide.rs");
  for (const [id, label] of [
    ["slide:anim-ent-shape", "도형"],
    ["slide:anim-ent-wheel", "시계 방향"],
    ["slide:anim-ent-split", "나누기"],
    ["slide:anim-ent-float", "올라오기"],
    ["slide:anim-emp-pulse", "펄스"],
    ["slide:anim-emp-line-color", "색 윤곽선"],
    ["slide:anim-emp-teeter", "흔들기"],
    ["slide:anim-exit-shape", "도형"],
    ["slide:anim-exit-wheel", "시계 방향"],
    ["slide:anim-exit-split", "나누기"],
    ["slide:anim-exit-float", "올라가기"],
  ]) {
    assert.ok(native.includes(`slm!("${id}", "${label}")`), id);
  }
});

test("the effect option items stay as they are in the animation module", () => {
  const anim = read("crates/consorsoffice-app/ui/slide-anim.js");
  for (const snippet of [
    'shape: [[0, "원"], [1, "상자"], [2, "마름모"], [3, "더하기"]],',
    'wheel: [[1, "1 스포크"], [2, "2 스포크"], [3, "3 스포크"], [4, "4 스포크"], [8, "8 스포크"]],',
    'split: [[2, "세로 안쪽"], [3, "세로 바깥쪽"], [0, "가로 안쪽"], [1, "가로 바깥쪽"]],',
  ]) {
    assert.ok(anim.includes(snippet), snippet);
  }
  const html = read("crates/consorsoffice-app/ui/index.html");
  assert.match(html, /<label class="dialog-label" for="slide-anim-option">효과 옵션<\/label><select id="slide-anim-option"/);
});

test("the action dialog keeps the first and slide-number targets", () => {
  const html = read("crates/consorsoffice-app/ui/index.html");
  const visible = ["다음 슬라이드", "이전 슬라이드", "첫째 슬라이드", "마지막 슬라이드", "슬라이드 번호…", "URL…"];
  assert.deepEqual(optionLabels(html, "sa-link-click"), visible);
  assert.deepEqual(optionLabels(html, "sa-link-hover"), visible);
  assert.deepEqual(optionLabels(html, "slide-action-target"), ["다음 슬라이드", "이전 슬라이드", "첫째 슬라이드", "마지막 슬라이드", "슬라이드…"]);
});

test("the notes master label stays in the web menu, the editor view, the ribbon and the native menu", () => {
  const html = read("crates/consorsoffice-app/ui/index.html");
  assert.match(html, /data-slide-act="notes-master"[^>]*><span class="md-label">노트 마스터<\/span>/);
  assert.match(html, /<strong id="slide-master-view-title" class="slide-master-title">노트 마스터<\/strong>/);
  const view = read("crates/consorsoffice-app/ui/slide-master-views.js");
  assert.ok(view.includes('if (title) title.textContent = isHandout ? "유인물 마스터" : isNotes ? "노트 마스터" : "";'));
  assert.ok(view.includes('say("노트 마스터를 적용했습니다");'));
  assert.ok(view.includes('say(mode === "handout" ? "유인물 마스터" : "노트 마스터");'));
  const ribbon = read("crates/consorsoffice-app/ui/ribbon-chrome.js");
  assert.ok(ribbon.includes('cmd("슬라이드\\n노트 마스터", "file-doc", SLIDE("notes-master"))'));
  const native = read("crates/consorsoffice-desktop/src/native_menu/items_slide.rs");
  assert.ok(native.includes('sl!("slide:notes-master", "노트 마스터", "notes-master")'));
  const layout = read("crates/consorsoffice-desktop/src/native_menu/layout/slide.rs");
  assert.ok(layout.includes('"slide:notes-master"'));
});

test("the parity table and policy record the missing evidence without changing status or counts", () => {
  const markdown = read("docs/parity/slide.md");
  assert.ok(markdown.includes("2026-12-24(PD-637)"), "intro records PD-637");
  assert.ok(markdown.includes("`노트 마스터`는 리포 추적 파일에서 공식 한국어 근거를 찾지 못해 현재 표기를 유지하고 근거 없음으로 적었다"), "intro records the kept wording");

  const rows = [
    ["| 애니메이션 ▸ 애니메이션 | 나타내기·페이드·날아오기·닦아내기·확대 |", "같음", ["도형", "올라오기", "바퀴", "분할", "근거 없음", "PD-637", "test-webui-slide-wording-pd455.mjs"]],
    ["| 애니메이션 ▸ 애니메이션 | 강조(회전·확대/축소·펄스·색 윤곽선·흔들기) |", "일부", ["펄스", "색 윤곽선", "흔들기", "근거 없음", "PD-637", "test-webui-slide-wording-pd455.mjs"]],
    ["| 애니메이션 ▸ 애니메이션 | 끝내기(사라지기·페이드·날아가기·닦아내기·축소·도형·바퀴·분할·올라가기) |", "같음", ["올라가기", "바퀴", "분할", "근거 없음", "PD-637", "test-webui-slide-wording-pd455.mjs"]],
    ["| 애니메이션 ▸ 애니메이션 | 효과 옵션 |", "같음", ["원", "상자", "마름모", "더하기", "1·2·3·4·8 스포크", "세로 안쪽", "세로 바깥쪽", "가로 안쪽", "가로 바깥쪽", "근거 없음", "PD-637", "test-webui-slide-wording-pd455.mjs"]],
    ["| 삽입 ▸ 링크 | 실행(동작) ▸ 하이퍼링크 |", "같음", ["첫째 슬라이드", "슬라이드…", "근거 없음", "PD-637", "test-webui-slide-wording-pd455.mjs"]],
    ["| 삽입 ▸ 링크 | 실행(동작) |", "같음", ["첫째 슬라이드", "슬라이드…", "근거 없음", "PD-637", "test-webui-slide-wording-pd455.mjs"]],
    ["| 보기 ▸ 마스터 보기 | 노트 마스터 |", "같음", ["노트 마스터", "근거 없음", "PD-637", "test-webui-slide-wording-pd455.mjs"]],
  ];
  for (const [prefix, status, tokens] of rows) {
    const columns = parityRow(markdown, prefix);
    assert.equal(columns[3], status, prefix);
    for (const token of tokens) assert.ok(columns[5].includes(token), `${prefix} names ${token}`);
  }

  const lines = markdown.split("\n");
  const source = (prefix) => {
    const line = lines.find((l) => l.startsWith(prefix));
    assert.ok(line, `source note exists: ${prefix}`);
    return line;
  };
  const s69 = source("- 공식 도움말 69:");
  for (const token of ["PD-637", "공식 한국어 근거 없음(PD-637)", "원", "상자", "마름모", "더하기", "1·2·3·4·8 스포크", "세로 안쪽", "가로 바깥쪽", "test-webui-slide-wording-pd455.mjs"]) {
    assert.ok(s69.includes(token), `source 69 names ${token}`);
  }
  const s70 = source("- 공식 도움말 70:");
  for (const token of ["PD-637", "첫째 슬라이드", "슬라이드…", "슬라이드 번호…", "공식 한국어 근거 없음(PD-637)", "test-webui-slide-wording-pd455.mjs"]) {
    assert.ok(s70.includes(token), `source 70 names ${token}`);
  }
  const s71 = source("- 공식 도움말 71:");
  for (const token of ["PD-637", "공식 한국어 이름 근거가 아니다", "펄스", "색 윤곽선", "흔들기", "바퀴", "분할", "올라가기", "test-webui-slide-wording-pd455.mjs"]) {
    assert.ok(s71.includes(token), `source 71 names ${token}`);
  }
  const s84 = source("- 검색 자료 84");
  for (const token of ["PD-637", "올라가기", "공식 한국어 근거 없음(PD-637)"]) {
    assert.ok(s84.includes(token), `source 84 names ${token}`);
  }

  const summary = read("docs/office-parity.md");
  assert.ok(summary.includes("- PD-637(슬라이드):"), "summary records PD-637");
  assert.match(summary, /- PD-637\(슬라이드\):[^\n]*근거 없음[^\n]*슬라이드 139·같음 108·일부 2·없음 4·범위 밖 25·구성 차이 21·문구 미검증 4/);
  assert.equal(/\| 슬라이드 \| 139 \| 108 \| 3 \| 4 \| 24 \| 0 \| 0 \| 21 \| 3 \|/.test(summary), true, "slide summary counts reflect PD-1135");

  const policy = read("docs/policy-decisions.md");
  const start = policy.indexOf("## PD-637:");
  assert.ok(start >= 0, "PD-637 is recorded");
  const next = policy.indexOf("\n## PD-", start + 1);
  const decision = policy.slice(start, next < 0 ? undefined : next);
  assert.match(decision, /\*\*Status\*\* Decided[^\n]*문구 변경 없음/);
  assert.match(decision, /시각 변경 없음/);
  assert.match(decision, /근거 없음/);
  for (const token of [
    "바퀴", "분할", "펄스", "색 윤곽선", "흔들기", "올라가기", "올라오기", "도형", "원", "상자", "마름모", "더하기",
    "1 스포크", "8 스포크", "세로 안쪽", "가로 바깥쪽", "첫째 슬라이드", "슬라이드…", "노트 마스터",
    "대체 이름을 지어내지 않는다", "공식 한국어 근거", "test-webui-slide-wording-pd455.mjs",
  ]) {
    assert.ok(decision.includes(token), `PD-637 names ${token}`);
  }
  assert.deepEqual(checkParitySummary(REPO), []);
});
