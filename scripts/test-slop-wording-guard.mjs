// Slop wording guard (docs/design-system.md 4-1, PD-176, QA 2027-01-01): explanation paragraphs,
// hint blocks and guide sentences stay out of the WebUI and the HWP studio. Function labels,
// status and error messages, accessibility names and the explicit Help/Guide windows remain.
// This file is the source-of-truth list of the removed wording, so a merge that brings any
// approved screen back with the old paragraph fails here first.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI_DIR = path.join(REPO, "crates/consorsoffice-app/ui");
const HWP_DIR = path.join(REPO, "apps/hwp-studio");

function walk(dir, exts, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (/node_modules|vendor|chunks|\.vite/.test(entry.name)) continue;
      walk(full, exts, out);
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      out.push(full);
    }
  }
  return out;
}

const read = (file) => fs.readFileSync(file, "utf8");
const rel = (file) => path.relative(REPO, file).split(path.sep).join("/");

// Rendered source only: comments describe the history and never reach a screen.
function codeOf(file, source) {
  if (/\.(js|ts|mjs)$/.test(file)) {
    return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  }
  if (/\.(html|css)$/.test(file)) {
    return source.replace(/<!--[\s\S]*?-->/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
  }
  return source;
}

const WEBUI_SOURCES = [
  path.join(UI_DIR, "index.html"),
  ...fs.readdirSync(UI_DIR)
    .filter((name) => /\.(js|css)$/.test(name))
    .map((name) => path.join(UI_DIR, name)),
  ...walk(path.join(UI_DIR, "chunks"), [".js", ".json"]),
];
const HWP_SOURCES = [
  path.join(HWP_DIR, "index.html"),
  ...walk(path.join(HWP_DIR, "src"), [".ts", ".css", ".html"]),
];
const ALL_SOURCES = [...WEBUI_SOURCES, ...HWP_SOURCES];

// Every removed explanation/hint sentence, keyed by screen and format. The list keeps the
// approved-screen entries so a merge cannot drop their removal and extends to screens merged
// after the original wording pass.
const REMOVED = [
  { format: "SHEET", screen: "피벗 테이블 옵션 대체 텍스트 (승인 커밋 82657f985 경계)", text: "제목 및 설명에서는 표, 다이어그램, 이미지, 기타 개체에 들어 있는 정보를 텍스트로 대체하여 표현할 수 있습니다." },
  { format: "HWP", screen: "차트 데이터 편집 (승인 커밋 d5829f30f/0d23602a9 경계)", text: "셀을 우클릭하면 행·계열을 넣거나 지울 수 있습니다." },
  { format: "DOC", screen: "문서 보호", text: "암호를 잊으면 복구할 수 없습니다" },
  { format: "DOC", screen: "문서 보호", text: "암호는 대/소문자를 구분하며, 1024바이트까지 입력 가능합니다" },
  { format: "SLIDE", screen: "옵션 ▸ 언어 교정", text: "프레젠테이션에서 텍스트를 수정하거나 서식을 지정하는 방법을 선택합니다." },
  { format: "SHEET", screen: "옵션 ▸ 언어 교정", text: "스프레드시트에서 텍스트를 수정하거나 서식을 지정하는 방법을 선택합니다." },
  { format: "SHEET", screen: "사용자 지정 목록", text: "한 줄에 하나씩 입력" },
  { format: "DOC", screen: "목차 스타일", text: "색인 또는 목차 항목에 알맞은 스타일을 선택하세요." },
  { format: "DOC", screen: "목차 업데이트", text: "목차를 업데이트합니다. 다음 옵션 중 하나를 선택하세요." },
  { format: "SHEET", screen: "표 만들기·표 크기 조정", text: "머리글은 동일한 행에 유지되고 결과 표 범위는 원래 범위와 일치해야 합니다." },
  { format: "DOC", screen: "창 나누기 구분선", text: "끌어서 비율 조정 · 더블클릭으로 나누기 제거" },
  { format: "HWP", screen: "차트 데이터 편집", text: "원본이 빈 값(결측)이라 이 자리는 고칠 수 없습니다" },
  { format: "HWP", screen: "차트 데이터 편집", text: "원본에 이 계열의 값이 없던 자리입니다." },
  { format: "HWP", screen: "차트 데이터 편집", text: "이 계열은 이름 칸(c:tx)이 없어 이름을 넣을 자리가 없습니다." },
  { format: "HWP", screen: "차트 데이터 편집", text: "원형 차트는 첫 계열만 그리므로" },
  { format: "HWP", screen: "차트 데이터 편집", text: "주식형 캔들은 첫·끝 계열을 몸통으로 삼습니다" },
  { format: "HWP", screen: "차트 데이터 편집", text: "계열마다 X 가 달라 한 열로 편집할 수 없습니다." },
  { format: "HWP", screen: "차트 데이터 편집", text: "다층 또는 계열별 카테고리라 한 열로 편집할 수 없습니다." },
  { format: "HWP", screen: "차트 데이터 편집", text: "다층 카테고리 차트는 행 구조를 바꿀 수 없습니다." },
  { format: "HWP", screen: "차트 데이터 편집", text: "계열마다 라벨이 달라 행 구조를 바꿀 수 없습니다." },
  { format: "HWP", screen: "차트 데이터 편집", text: "마지막 행은 지울 수 없습니다." },
  { format: "HWP", screen: "차트 데이터 편집", text: "마지막 계열은 지울 수 없습니다." },
  { format: "HWP", screen: "옵션 ▸ 대표 글꼴", text: "대표 글꼴은 각 언어별 글꼴을 짝지어 한 번에 적용하는 글꼴 세트입니다." },
  { format: "HWP", screen: "옵션 ▸ 로컬 글꼴", text: "PC에 설치된 글꼴을 감지하여 글꼴 목록에 추가합니다." },
  { format: "HWP", screen: "옵션 ▸ 자동 저장", text: "대형 문서는 자동저장 시 전체 HWP 복구본을 만들기 때문에" },
  { format: "HWP", screen: "옵션 ▸ PDF로 저장", text: "안내를 끄면 PDF로 저장을 선택하는 즉시 문서 준비가 시작됩니다." },
  { format: "HWP", screen: "옵션 ▸ PDF 가져오기", text: "PDF를 열 때 본문 문단을 어떻게 배치할지 고릅니다." },
  { format: "HWP", screen: "문단 모양 미리 보기", text: "이것은 문단 미리보기입니다." },
  { format: "HWP", screen: "문단 모양 미리 보기", text: "두 번째 줄은 보통 여백만 적용됩니다." },
  { format: "HWP", screen: "스타일 편집", text: "스타일 이름은 다르지만 영문 이름이 같은 경우에는" },
  { format: "HWP", screen: "표 셀 속성 ▸ 크기", text: "※ 표 크기는 읽기 전용입니다 (셀 크기의 합)" },
  { format: "HWP", screen: "표 셀 속성 ▸ 셀 간격", text: "※ 표 테두리는 [셀 간격]에 값을 입력해야 나타납니다" },
  { format: "HWP", screen: "메모 창", text: "새 메모는 창을 열기 전의 커서 또는 한 문단 선택 범위에 연결됩니다." },
  { format: "HWP", screen: "연결된 문서 또는 앱 열기", text: "이 주소를 처리하는 앱이 기기에 설치되어 있어야 합니다." },
  { format: "HWP", screen: "연결된 문서 또는 앱 열기", text: "브라우저는 로컬 경로를 직접 읽을 수 없습니다." },
  { format: "HWP", screen: "수식 편집기 LaTeX 힌트", text: "💡 백슬래시" },
  { format: "HWP", screen: "그림 삽입", text: "그림을 넣을 위치를 문서 본문 또는 표 셀 안에서 클릭하거나 드래그하세요." },
  { format: "HWP", screen: "문단 모양 ▸ 탭·여백 표시", text: "더블클릭하여 복원" },
  { format: "PDF", screen: "PDF 나누기 옵션", text: "원본 PDF에서 나누기 할 페이지 번호나 범위를 입력하세요" },
  { format: "PDF", screen: "PDF 나누기 옵션", text: "원본 PDF에서 삭제할 페이지 번호나 범위를 입력하세요" },
  { format: "COPILOT", screen: "모델 설정", text: "모델 ID를 직접 입력해 주세요." },
  { format: "HWP", screen: "문서 이력 관리", text: "이력은 문단 stable_id가 보존된 IR 스냅샷(JSON)으로 저장됩니다." },
];

// Removed upstream i18n keys that used to carry the explanation sentences above.
const REMOVED_KEYS = [
  "command.insert.execute.message",
  "dialog.chartData.labelCell.tooltip",
  "dialog.chartData.labelCell.tooltip.x3df2db",
  "dialog.equationEditor.hintLink.text",
  "dialog.equationEditor.latexHint.text",
  "dialog.options.desc.text",
  "dialog.options.fontSetDesc.text",
  "dialog.options.localDesc.text",
  "dialog.options.pdfDesc.text",
  "dialog.options.pdfImportDesc.text",
  "dialog.paraShape.updatePreview.label",
  "dialog.paraShape.updatePreview.label.x9db5eb",
  "dialog.styleEdit.note.text",
  "dialog.tableCellProps.noteDiv.text",
  "dialog.tableCellProps.sizeNote.text",
  "dialog.memo.targetHelp",
  "dialog.history.hint.text",
];

// Every class token that contains desc/hint/note/guide/tip/prompt in the WebUI or HWP studio.
// The list holds functional field descriptions (doc-fld-desc, sheet-fmt-desc), reference labels
// (open-pwd-prompt, sheet-filter-prompt), status/result lines (sheet-link-bookmark-note), the
// comment/footnote feature classes (sheet-note-*, eo-note-ref), hidden accessibility prose
// (doc-font-sample-note), explicit help/guide surfaces and visual alignment guides. A new token
// fails the guard so it gets reviewed against 4-1.
const ALLOWED_CLASS_TOKENS = new Set([
  "about-license-note",
  "dialog-pdf-note",
  "doc-fld-desc",
  "doc-fld-desc-box",
  "doc-fld-desc-title",
  "doc-inspect-desc",
  "doc-mm-prompt-stack",
  "doc-toc-style-desc",
  "eo-copilot-menu-hint",
  "eo-note-ref",
  "md-hint",
  "office-opt-addins-detail-desc",
  "open-pwd-prompt",
  "pages-thumbs-note",
  "sheet-filter-prompt",
  "sheet-fmt-desc",
  "sheet-link-bookmark-note",
  "sheet-link-tip-wrap",
  "sheet-note-author",
  "sheet-note-body",
  "sheet-note-card",
  "sheet-note-layer",
  "sheet-note-text-row",
  "sheet-note-textarea",
  "slide-guide",
  "slide-guide-",
  "slide-guide-layer",
  "hf-edit-guide-canvas",
  "pp-desc-btn",
  "pp-desc-dialog",
  "pp-desc-error",
  "pp-desc-textarea",
  "table-size-guide-h",
  "table-size-guide-v",
  "tb-note-close",
  "tb-note-group",
  "tb-note-label",
]);

const CLASS_TOKEN_RE = /(?:^|-)(?:desc|hint|note|guide|tip|prompt)(?:$|-)/;

function classTokens(source) {
  const tokens = new Set();
  const add = (raw) => {
    for (const token of raw.split(/\s+/)) {
      if (token && CLASS_TOKEN_RE.test(token)) tokens.add(token);
    }
  };
  for (const match of source.matchAll(/class(?:Name)?\s*=\s*["'`]([^"'`]*)/g)) add(match[1]);
  for (const match of source.matchAll(/class="([^"]*)"/g)) add(match[1]);
  return tokens;
}

test("every removed explanation or hint sentence stays out of the WebUI and HWP studio sources", () => {
  const hits = [];
  for (const [id, text] of REMOVED.map((entry) => [`${entry.format} ${entry.screen}`, entry.text])) {
    for (const file of ALL_SOURCES) {
      if (codeOf(file, read(file)).includes(text)) hits.push(`${id} :: ${text} :: ${rel(file)}`);
    }
  }
  assert.deepEqual(hits, [], `removed wording came back:\n${hits.join("\n")}`);
});

test("removed HWP i18n explanation keys stay out of both catalogs and the source", () => {
  const ko = read(path.join(HWP_DIR, "src/upstream/i18n/locales/ko.ts"));
  const en = read(path.join(HWP_DIR, "src/upstream/i18n/locales/en.ts"));
  for (const key of REMOVED_KEYS) {
    assert.equal(ko.includes(`"${key}"`), false, `ko catalog still has ${key}`);
    assert.equal(en.includes(`"${key}"`), false, `en catalog still has ${key}`);
    const quoted = ["\"", "'", "`"].map((quote) => quote + key + quote);
    for (const file of HWP_SOURCES) {
      const source = codeOf(file, read(file));
      assert.equal(quoted.some((token) => source.includes(token)), false, `${rel(file)} still references ${key}`);
    }
  }
});

test("the WebUI carries no role=note block and no new hint class token", () => {
  for (const file of WEBUI_SOURCES) {
    assert.doesNotMatch(read(file), /role\s*=\s*["']note["']/, `${rel(file)} carries a note block`);
  }
  for (const token of classTokens(WEBUI_SOURCES.map(read).join("\n"))) {
    assert.ok(ALLOWED_CLASS_TOKENS.has(token), `new hint-like WebUI class token: ${token}`);
  }
  for (const file of HWP_SOURCES) {
    const source = read(file);
    for (const dead of ["chart-data-note", "opt-desc", "tcp-note", "se-note", "eq-latex-hint", "GRID_NOTE", "EMPTY_CELL_NOTE", "ABSENT_CELL_NOTE", "NO_NAME_NOTE", "PIE_EXTRA_SERIES_NOTE", "CANDLE_NOTE"]) {
      let present = false;
      for (let at = source.indexOf(dead); at >= 0; at = source.indexOf(dead, at + dead.length)) {
        const before = at === 0 ? "" : source[at - 1];
        const after = source[at + dead.length] ?? "";
        if (!/[A-Za-z0-9_-]/.test(before) && !/[A-Za-z0-9_-]/.test(after)) {
          present = true;
          break;
        }
      }
      assert.equal(present, false, `${rel(file)} still carries ${dead}`);
    }
  }
  for (const token of classTokens(HWP_SOURCES.map(read).join("\n"))) {
    assert.ok(ALLOWED_CLASS_TOKENS.has(token), `new hint-like HWP class token: ${token}`);
  }
});

test("the removed screens keep their function labels, errors and disabled states", () => {
  const html = read(path.join(UI_DIR, "index.html"));
  for (const label of [
    'id="office-open-pwd-prompt"',
    ">암호<",
    '>표에 사용할 데이터를 지정하십시오<',
    'id="btn-slide-opt-ac-open"',
    ">자동 고침 옵션…<",
    'id="doc-toc-style-select"',
    'id="doc-toc-update-pages"',
    'id="doc-toc-update-all"',
  ]) assert.ok(html.includes(label), `missing functional label ${label}`);

  const chartDialog = read(path.join(HWP_DIR, "src/upstream/ui/chart-data-dialog.ts"));
  assert.match(chartDialog, /disabled: rowsBlocked/, "chart row menu keeps its disabled state");
  assert.match(read(path.join(HWP_DIR, "src/upstream/ui/local-context-menu.ts")), /if \(item\.disabled\) row\.classList\.add\('disabled'\)/);
  const ko = read(path.join(HWP_DIR, "src/upstream/i18n/locales/ko.ts"));
  assert.ok(ko.includes('"dialog.memo.invalidTarget": "새 메모를 달려면 본문이나 표 셀의 한 문단 안에 커서를 놓거나 글자를 선택해 주세요."'), "memo error message stays");
  assert.ok(ko.includes('"dialog.chartData.showError.label": "쓸 수 없는 값이 있습니다 — 표시된 칸을 고쳐 주세요."'), "chart validation message stays");
});

test("UX P0 guards: no exposed native file input, English UI remnants, internal ko.ts jargon, or stripped focus rings", () => {
  const html = read(path.join(UI_DIR, "index.html"));
  const fileInputs = [...html.matchAll(/<input\b[^>]*type="file"[^>]*>/g)];
  assert.ok(fileInputs.length >= 25, "expected file inputs in index.html");
  for (const [tag] of fileInputs) {
    assert.match(tag, /\bhidden\b/, `exposed native file input: ${tag}`);
  }
  assert.doesNotMatch(html, /placeholder="예\)/, "index.html must not contain example placeholder");
  assert.equal(html.includes("변경 내용 추적:해제"), false, "colon spacing fixed on track-changes badge");

  const backstage = codeOf("file-backstage.js", read(path.join(UI_DIR, "file-backstage.js")));
  for (const oldLabel of ["WORD만 보기", "PAGES만 보기", "SHEET만 보기", "SLIDE만 보기"]) {
    assert.equal(backstage.includes(oldLabel), false, `file-backstage.js still has ${oldLabel}`);
  }
  const extras = codeOf("ribbon-home-extras.js", read(path.join(UI_DIR, "ribbon-home-extras.js")));
  assert.equal(extras.includes('"sec"'), false, 'ribbon-home-extras.js still uses English "sec" unit');
  const chrome = codeOf("shell-chrome.js", read(path.join(UI_DIR, "shell-chrome.js")));
  assert.equal(chrome.includes('"Version "'), false, 'shell-chrome.js still uses English "Version "');

  const ko = read(path.join(HWP_DIR, "src/upstream/i18n/locales/ko.ts"));
  for (const banned of ["rhwp", "stable_id", "identity(Map)", "id(Map)", "정렬(alignment)", "WASM 번들", "Chrome/Edge", "외부 CDN"]) {
    assert.equal(ko.includes(banned), false, `ko.ts still exposes internal term: ${banned}`);
  }

  const focusChecks = [
    ["home.css", /\.home-tpl-search-wrap:focus-within\s*\{[^}]*outline:/],
    ["home.css", /\.hwp-window-rows:focus-visible\s*\{[^}]*outline:/],
    ["styles.css", /\.sheet-viewport:focus-visible\s*\{[^}]*outline:/],
    ["styles.css", /\.sheet-grid td:focus-visible\s*\{[^}]*outline:/],
    ["styles.css", /\.slide-context-menu button:focus-visible:not\(\[disabled\]\)\s*\{[^}]*outline:/],
    ["menu-bar.css", /\.md-item:focus-visible\s*\{[^}]*outline:/],
    ["menu-bar.css", /\.md-sub:not\(\.disabled\):not\(\[aria-disabled="true"\]\):focus-visible\s*\{[^}]*outline:/],
    ["shell.css", /\.find-dialog \.dialog-input:focus\s*\{[^}]*box-shadow:/],
    ["copilot.css", /\.eo-copilot-popup-item:focus-visible\s*\{[^}]*box-shadow:/],
    ["base.css", /\.base-grid-table:focus-visible\s*\{[^}]*outline:/],
  ];
  for (const [cssFile, pattern] of focusChecks) {
    assert.match(read(path.join(UI_DIR, cssFile)), pattern, `${cssFile} missing focus ring rule ${pattern}`);
  }
});
