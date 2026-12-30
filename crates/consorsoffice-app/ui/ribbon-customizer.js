// Clean-room SHEET & SLIDE Ribbon Customizer (`옵션 ▸ 리본 사용자 지정`, PD-1148):
// Fail-closed data model, real command catalog, 2-column tree editor (tabs/groups/commands),
// New Tab / New Group / Rename (+ symbol picker) / Reset (selected tab or all) /
// Import & Export (.exportedUI JSON), and live ribbon integration.

(function (host) {
  "use strict";

  const SCHEMA_VERSION = 1;
  const MAX_IMPORT_BYTES = 262144; // 256 KiB fail-closed cap
  const MAX_CUSTOM_TABS = 16;
  const MAX_TOTAL_TABS = 32;
  const MAX_CUSTOM_GROUPS_PER_TAB = 16;
  const MAX_TOTAL_GROUPS_PER_TAB = 32;
  const MAX_COMMANDS_PER_GROUP = 48;
  const MAX_LABEL_CHARS = 64;
  const SAFE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;
  const BANNED_KEYS = new Set(["__proto__", "constructor", "prototype"]);

  const SYMBOL_ICONS = Object.freeze([
    "home", "save", "printer", "cut", "copy", "paste",
    "undo", "redo", "search", "bold", "italic", "underline",
    "table", "chart-bar", "image", "shape", "link", "symbols",
    "filter", "sort-az", "new-note", "lock", "settings", "check",
  ]);
  const SYMBOL_ICON_SET = new Set(SYMBOL_ICONS);

  const MENU = (cmdName) => `.md-item[data-studio-menu-cmd="${cmdName}"]`;
  const SHEET = (act) => `.md-item[data-sheet-act="${act}"]`;
  const SLIDE = (act) => `.md-item[data-slide-act="${act}"]`;
  const TOOLBAR = (attr, value) => `#icon-toolbar [${attr}="${value}"]`;
  const COMMAND = (id) => `command:${id}`;

  const c = (id, label, icon, target, tab, group, extra = {}) => Object.freeze({
    id,
    label,
    icon,
    target,
    tab,
    group,
    popular: Boolean(extra.popular),
    notInRibbon: Boolean(extra.notInRibbon),
    dropdown: Boolean(extra.dropdown),
    dropdownCommand: extra.dropdownCommand || "",
  });

  // Real executable commands for SHEET, aligned with ribbon-chrome.js, ribbon-home-sheet.js, and index.html menus.
  const SHEET_COMMANDS = Object.freeze([
    // 홈
    c("sheet:paste", "붙여넣기", "paste", MENU("clip-paste"), "home", "clipboard", { popular: true }),
    c("sheet:cut", "잘라내기", "cut", MENU("clip-cut"), "home", "clipboard", { popular: true }),
    c("sheet:copy", "복사", "copy", MENU("clip-copy"), "home", "clipboard", { popular: true }),
    c("sheet:format-painter", "서식 복사", "paintbrush", SHEET("format-painter"), "home", "clipboard", { popular: true }),
    c("sheet:paste-special", "선택하여 붙여넣기…", "paste", MENU("sheet-paste-special"), "home", "clipboard", { popular: true }),
    c("sheet:bold", "굵게", "bold", MENU("home-bold"), "home", "font", { popular: true }),
    c("sheet:italic", "기울임꼴", "italic", MENU("home-italic"), "home", "font", { popular: true }),
    c("sheet:underline", "밑줄", "underline", MENU("home-underline"), "home", "font", { popular: true }),
    c("sheet:font-grow", "글꼴 크기 늘리기", "sheet-font-grow", '#icon-toolbar [data-sheet-look="font-size-up"]', "home", "font", { popular: true }),
    c("sheet:font-shrink", "글꼴 크기 줄이기", "sheet-font-shrink", '#icon-toolbar [data-sheet-look="font-size-down"]', "home", "font", { popular: true }),
    c("sheet:clear-formats", "서식 지우기", "sheet-clear-format", SHEET("clear-formats"), "home", "font"),
    c("sheet:align-left", "왼쪽 맞춤", "align-left", '#icon-toolbar [data-sheet-look="align-left"]', "home", "alignment"),
    c("sheet:align-center", "가운데 맞춤", "align-center", '#icon-toolbar [data-sheet-look="align-center"]', "home", "alignment", { popular: true }),
    c("sheet:align-right", "오른쪽 맞춤", "align-right", '#icon-toolbar [data-sheet-look="align-right"]', "home", "alignment"),
    c("sheet:merge-center", "병합하고 가운데 맞춤", "merge-cells", SHEET("merge-center"), "home", "alignment", { popular: true }),
    c("sheet:cell-format", "셀 서식…", "cell-format", '.md-item[data-sheet-numfmt="dialog"]', "home", "number", { popular: true }),
    c("sheet:percent", "백분율 스타일", "percent", '.md-item[data-sheet-numfmt="percent"]', "home", "number"),
    c("sheet:cond-format", "조건부 서식…", "conditional-format", MENU("sheet-mod-condfmt"), "home", "conditional-format", { popular: true }),
    c("sheet:cell-styles", "셀 스타일…", "styles", SHEET("cell-styles"), "", "", { notInRibbon: true }),
    c("sheet:cell-insert", "셀 삽입…", "cell-insert", SHEET("cell-insert"), "home", "cells", { popular: true }),
    c("sheet:cell-delete", "셀 삭제…", "cell-delete", SHEET("cell-delete"), "home", "cells", { popular: true }),
    c("sheet:autosum", "자동 합계", "sheet-autosum", MENU("data-autosum"), "home", "calculations", { popular: true }),
    c("sheet:home-sort", "정렬", "sort-az", "#btn-sheet-home-sort", "home", "calculations", { popular: true }),
    c("sheet:fill-series", "계열…", "fill-color", SHEET("fill-series"), "home", "editing"),
    c("sheet:find", "찾기 및 바꾸기", "search", MENU("find"), "home", "editing", { popular: true }),
    c("sheet:goto", "이동…", "search", SHEET("goto"), "home", "editing"),
    c("sheet:flash-fill", "빠른 채우기", "sheet-quick-fill", "#btn-sheet-home-flash-fill", "home", "editing", { popular: true }),
    c("sheet:home-filter", "필터", "filter", "#btn-sheet-home-filter", "home", "editing", { popular: true }),
    // 삽입
    c("sheet:pivot", "피벗 테이블", "sheet-pivot", MENU("sheet-mod-pivot"), "insert", "tables", { popular: true }),
    c("sheet:table", "표", "sheet-table-grid", TOOLBAR("data-studio-cmd", "insert-table"), "insert", "tables", { popular: true }),
    c("sheet:picture", "그림 삽입", "sheet-picture", SHEET("insert-picture"), "insert", "tables", { popular: true }),
    c("sheet:shape", "도형", "sheet-shape-tri", TOOLBAR("data-studio-cmd", "insert-shape"), "insert", "tables", { popular: true }),
    c("sheet:chart-column", "세로 막대형", "sheet-chart-column", "eo-action:sheet-chart:column", "insert", "charts", { popular: true }),
    c("sheet:chart-line", "꺾은선형", "sheet-chart-line", "eo-action:sheet-chart:line", "insert", "charts"),
    c("sheet:chart-pie", "원형 또는 도넛형", "sheet-chart-pie", "eo-action:sheet-chart:pie", "insert", "charts"),
    c("sheet:link", "링크", "link", TOOLBAR("data-studio-cmd", "insert-link"), "insert", "links", { popular: true }),
    c("sheet:textbox", "텍스트 상자", "text-box", SHEET("insert-textbox"), "insert", "text"),
    c("sheet:symbols", "기호", "symbols", TOOLBAR("data-studio-cmd", "mod-symbol"), "insert", "symbols"),
    // 페이지 레이아웃
    c("sheet:page-setup", "페이지 설정", "layout-page-setup", SHEET("page-setup"), "layout", "page-setup", { popular: true }),
    c("sheet:print-area", "인쇄 영역", "layout-print-area", SHEET("print-area-set"), "layout", "page-setup"),
    c("sheet:select-pane", "선택 창", "layout-select-pane", SHEET("arrange-select-pane"), "layout", "arrange"),
    // 수식
    c("sheet:fn-insert", "함수 삽입", "fn-math", MENU("data-fn-browser"), "formula", "functions", { popular: true }),
    c("sheet:calc-now", "지금 계산", "calc-now", SHEET("calc-now"), "formula", "calculation", { popular: true }),
    c("sheet:calc-sheet", "시트 계산", "calc-sheet", SHEET("calc-sheet"), "formula", "calculation"),
    // 데이터
    c("sheet:refresh-all", "모두 새로 고침", "sheet-refresh-all", COMMAND("sheet.data.refresh-all"), "data", "connections", { popular: true }),
    c("sheet:sort-asc", "오름차순 정렬", "sort-asc", "eo-action:sheet-sort-asc", "data", "sort-filter", { popular: true }),
    c("sheet:sort-desc", "내림차순 정렬", "sort-desc", "eo-action:sheet-sort-desc", "data", "sort-filter", { popular: true }),
    c("sheet:sort-custom", "사용자 지정 정렬…", "sort-az", MENU("data-sort"), "data", "sort-filter", { popular: true }),
    c("sheet:filter", "필터", "filter", SHEET("filter-toggle"), "data", "sort-filter", { popular: true }),
    c("sheet:data-validation", "데이터 유효성", "data-validation", MENU("data-validation"), "data", "data-tools"),
    c("sheet:outline-group", "그룹", "sheet-group", SHEET("group"), "data", "outline"),
    c("sheet:outline-ungroup", "그룹 해제", "sheet-ungroup", SHEET("ungroup"), "data", "outline"),
    // 검토
    c("sheet:translate", "번역", "translate", COMMAND("sheet.translate"), "review", "translate"),
    c("sheet:note-new", "새 메모", "sheet-note-new", SHEET("note-insert"), "review", "notes", { popular: true }),
    c("sheet:protect", "시트 보호", "sheet-protect", SHEET("sheet-protect"), "review", "protect"),
    c("sheet:wb-protect", "통합 문서 보호", "sheet-workbook-protect", SHEET("workbook-protect"), "review", "protect"),
    c("sheet:range-allow", "범위 편집 허용", "sheet-range-allow", SHEET("range-allow"), "review", "protect"),
    // 보기
    c("sheet:view-normal", "기본", "view-normal", "#btn-sheet-view-normal", "view", "view-modes"),
    c("sheet:view-page-break", "페이지 나누기 미리 보기", "view-page-break", "#btn-sheet-view-page-break", "view", "view-modes"),
    c("sheet:zoom-100", "100%", "percent", MENU("view-zoom"), "view", "zoom"),
    c("sheet:zoom-selection", "선택 영역 확대/축소", "zoom-in", SHEET("zoom-selection"), "view", "zoom"),
    c("sheet:freeze-panes", "틀 고정", "freeze-panes", SHEET("freeze-first-row"), "view", "freeze", { popular: true }),
    // 펜 / AI
    c("sheet:pen-highlighter", "형광펜", "pen-highlighter", COMMAND("sheet.pen.tool:highlighter"), "pen", "pen-tools"),
    c("sheet:pen-felt", "펜", "pen-felt", COMMAND("sheet.pen.tool:felt"), "pen", "pen-tools"),
    c("sheet:pen-eraser", "지우개", "pen-eraser", COMMAND("sheet.pen.tool:eraser"), "pen", "pen-tools"),
    c("sheet:ai-translate", "AI 번역", "translate", COMMAND("sheet.translate"), "ai", "ai-tools"),
    // 리본 메뉴에 없는 명령 (실제 메뉴·대화상자 명령)
    c("sheet:save", "저장", "save", MENU("studio-save"), "", "", { popular: true, notInRibbon: true }),
    c("sheet:save-as", "다른 이름으로 저장", "save", MENU("file-save-as"), "", "", { popular: true, notInRibbon: true }),
    c("sheet:undo", "실행 취소", "undo", MENU("studio-undo"), "", "", { popular: true, notInRibbon: true }),
    c("sheet:redo", "다시 실행", "redo", MENU("studio-redo"), "", "", { popular: true, notInRibbon: true }),
    c("sheet:print", "인쇄", "printer", MENU("print"), "", "", { popular: true, notInRibbon: true }),
    c("sheet:goal-seek", "목표값 찾기…", "calc-now", SHEET("goal-seek"), "", "", { notInRibbon: true }),
    c("sheet:dedupe", "중복된 항목 제거…", "filter-clear", SHEET("dedupe-dialog"), "", "", { notInRibbon: true }),
    c("sheet:consolidate", "통합…", "table", SHEET("consolidate"), "", "", { notInRibbon: true }),
    c("sheet:error-check", "오류 검사…", "circle-alert", SHEET("error-check"), "", "", { notInRibbon: true }),
    c("sheet:formula-eval", "수식 계산…", "calc-sheet", SHEET("formula-eval"), "", "", { notInRibbon: true }),
    c("sheet:goto-special", "이동 옵션…", "search", SHEET("goto-special"), "", "", { notInRibbon: true }),
    c("sheet:a11y-check", "접근성 검사", "check", '.md-item[data-verify-act="a11y-check"]', "", "", { notInRibbon: true }),
  ]);

  // Real executable commands for SLIDE, aligned with ribbon-chrome.js, ribbon-home.js, and index.html menus.
  const SLIDE_COMMANDS = Object.freeze([
    // 홈
    c("slide:paste", "붙여넣기", "paste", MENU("clip-paste"), "home", "clipboard", { popular: true }),
    c("slide:cut", "잘라내기", "cut", MENU("clip-cut"), "home", "clipboard", { popular: true }),
    c("slide:copy", "복사", "copy", MENU("clip-copy"), "home", "clipboard", { popular: true }),
    c("slide:format-copy", "서식 복사", "paintbrush", SLIDE("format-copy"), "home", "clipboard", { popular: true }),
    c("slide:new-slide", "새 슬라이드", "slide-new", "#btn-add-slide", "home", "slides", { popular: true }),
    c("slide:layout", "레이아웃", "slide-layout", COMMAND("slide.layout-menu"), "home", "slides", { popular: true }),
    c("slide:reset", "다시 설정", "slide-reset", SLIDE("slide-reset"), "home", "slides"),
    c("slide:bold", "굵게", "bold", "#btn-slide-style-bold", "home", "font", { popular: true }),
    c("slide:italic", "기울임꼴", "italic", "#btn-slide-style-italic", "home", "font", { popular: true }),
    c("slide:underline", "밑줄", "underline", "#btn-slide-style-underline", "home", "font", { popular: true }),
    c("slide:strike", "취소선", "strikethrough", "#btn-slide-home-strike", "home", "font"),
    c("slide:sub", "아래 첨자", "subscript", "#btn-slide-home-sub", "home", "font"),
    c("slide:sup", "위 첨자", "superscript", "#btn-slide-home-sup", "home", "font"),
    c("slide:font-grow", "글꼴 크기 크게", "font-increase", "#btn-slide-size-up", "home", "font", { popular: true }),
    c("slide:font-shrink", "글꼴 크기 작게", "font-decrease", "#btn-slide-size-down", "home", "font", { popular: true }),
    c("slide:align-left", "왼쪽 맞춤", "align-left", "#btn-slide-align-left", "home", "paragraph"),
    c("slide:align-center", "가운데 맞춤", "align-center", "#btn-slide-align-center", "home", "paragraph", { popular: true }),
    c("slide:align-right", "오른쪽 맞춤", "align-right", "#btn-slide-align-right", "home", "paragraph"),
    c("slide:bullet", "글머리 기호", "list-bullet", "#btn-slide-bullet", "home", "paragraph", { popular: true }),
    c("slide:para-dialog", "단락…", "paragraph", SLIDE("para-dialog"), "home", "paragraph"),
    c("slide:shape", "도형", "shape", TOOLBAR("data-studio-cmd", "insert-shape"), "home", "drawing", { popular: true }),
    c("slide:bring-front", "맨 앞으로 가져오기", "layers-front", SLIDE("bring-front"), "home", "drawing", { popular: true }),
    c("slide:send-back", "맨 뒤로 보내기", "layers-back", SLIDE("send-back"), "home", "drawing", { popular: true }),
    c("slide:group", "개체 그룹화", "layout-group", SLIDE("group"), "home", "drawing", { popular: true }),
    c("slide:ungroup", "개체 그룹 해제", "layout-group", SLIDE("ungroup"), "home", "drawing", { popular: true }),
    c("slide:find", "찾기 및 바꾸기", "search", MENU("find"), "", "", { popular: true, notInRibbon: true }),
    // 삽입
    c("slide:table", "표", "table", TOOLBAR("data-studio-cmd", "insert-table"), "insert", "insert", { popular: true }),
    c("slide:picture", "그림 삽입", "image", SLIDE("insert-picture"), "insert", "insert", { popular: true }),
    c("slide:chart", "차트", "chart-bar", COMMAND("slide.insert-chart"), "insert", "insert", { popular: true }),
    c("slide:video", "비디오", "video", SLIDE("insert-video"), "insert", "insert"),
    c("slide:audio", "오디오", "audio", SLIDE("insert-audio"), "insert", "insert"),
    c("slide:link", "링크", "link", TOOLBAR("data-studio-cmd", "insert-link"), "insert", "links", { popular: true }),
    c("slide:action", "실행", "action-run", SLIDE("action-dialog"), "insert", "links"),
    c("slide:header-footer", "머리글 및 바닥글", "header", SLIDE("header-footer"), "insert", "text", { popular: true }),
    c("slide:textbox", "텍스트 상자", "text-box", COMMAND("slide.insert-textbox"), "insert", "text", { popular: true }),
    c("slide:symbols", "기호", "symbols", TOOLBAR("data-studio-cmd", "mod-symbol"), "insert", "symbols"),
    // 아트 스페이스
    c("slide:artspace-library", "디자인 라이브러리", "artspace-library", COMMAND("slide.artspace.library"), "artspace", "artspace"),
    c("slide:artspace-resources", "디자인 리소스", "artspace-resources", COMMAND("slide.artspace.resources"), "artspace", "artspace"),
    // 디자인
    c("slide:size", "슬라이드 크기", "slide-size", SLIDE("slide-size"), "design", "design", { popular: true }),
    c("slide:background", "배경 서식…", "slide-background", SLIDE("format-background"), "design", "design", { popular: true }),
    c("slide:colors", "색", "slide-colors", SLIDE("color-scheme"), "design", "themes"),
    c("slide:theme-gallery", "배경 스타일", "slide-background-style", SLIDE("theme-gallery"), "design", "themes"),
    // 전환
    c("slide:transition-preview", "전환 미리보기", "slideshow-start", SLIDE("transition-preview"), "transition", "transition"),
    // 애니메이션
    c("slide:anim-preview", "애니메이션 미리 보기", "anim-preview", SLIDE("anim-preview"), "animation", "animation"),
    c("slide:anim-pane", "애니메이션 창", "anim-window", SLIDE("anim-pane"), "animation", "animation", { popular: true }),
    c("slide:anim-copy", "애니메이션 복사", "paintbrush", SLIDE("anim-copy"), "animation", "animation"),
    // 슬라이드 쇼
    c("slide:home-show-start", "처음부터", "slideshow-start", "#btn-slide-show", "home", "slideshow", { popular: true }),
    c("slide:home-show-current", "현재 슬라이드부터", "slideshow-current", "#btn-slide-show-current", "home", "slideshow", { popular: true }),
    c("slide:home-laser", "레이저 포인터", "laser-pointer", "#btn-slide-laser", "home", "slideshow"),
    c("slide:show-start", "처음부터", "slideshow-start", "#btn-slide-show", "slideshow", "slideshow", { popular: true }),
    c("slide:show-current", "현재 슬라이드부터", "slideshow-current", "#btn-slide-show-current", "slideshow", "slideshow", { popular: true }),
    c("slide:presenter", "발표자 도구", "presenter-tools", MENU("slide-mod-presenter"), "slideshow", "slideshow"),
    c("slide:hide-slide", "현재 슬라이드 숨기기", "hide-slide", SLIDE("hide-slide"), "slideshow", "slideshow"),
    // 검토
    c("slide:translate", "번역", "translate", COMMAND("slide.translate"), "review", "review"),
    c("slide:new-note", "새 메모", "new-note", MENU("review-comment"), "review", "review", { popular: true }),
    c("slide:note-delete", "삭제", "note-delete", SLIDE("comment-delete"), "review", "review"),
    // 보기
    c("slide:view-normal", "기본", "view-slide-normal", SLIDE("view-normal"), "view", "view-modes"),
    c("slide:view-outline", "개요 모드", "view-outline", SLIDE("view-outline"), "view", "view-modes"),
    c("slide:view-sorter", "여러 슬라이드", "view-sorter", SLIDE("view-sorter"), "view", "view-modes"),
    c("slide:view-reading", "읽기 모드", "view-reading", SLIDE("view-reading"), "view", "view-modes"),
    c("slide:zoom-100", "100%", "percent", MENU("view-zoom"), "view", "zoom"),
    c("slide:fit-window", "창에 맞춤", "fit-window", "#btn-slide-fit-window", "view", "zoom"),
    c("slide:master", "슬라이드 마스터", "styles", MENU("slide-mod-master"), "view", "masters"),
    c("slide:handout-master", "유인물 마스터", "file-doc", SLIDE("handout-master"), "view", "masters"),
    c("slide:notes-master", "슬라이드 노트 마스터", "file-doc", SLIDE("notes-master"), "view", "masters"),
    c("slide:notes-toggle", "슬라이드 노트", "sidebar", "eo-action:slide-notes", "view", "masters"),
    // 펜 / AI
    c("slide:pen-highlighter", "형광펜", "pen-highlighter", COMMAND("slide.pen.tool:highlighter"), "pen", "pen"),
    c("slide:pen-felt", "펜", "pen-felt", COMMAND("slide.pen.tool:felt"), "pen", "pen"),
    c("slide:pen-eraser", "지우개", "pen-eraser", COMMAND("slide.pen.tool:eraser"), "pen", "pen"),
    c("slide:ai-translate", "AI 번역", "translate", COMMAND("slide.translate"), "ai", "ai-tools"),
    // 리본 메뉴에 없는 명령
    c("slide:save", "저장", "save", MENU("studio-save"), "", "", { popular: true, notInRibbon: true }),
    c("slide:save-as", "다른 이름으로 저장", "save", MENU("file-save-as"), "", "", { popular: true, notInRibbon: true }),
    c("slide:undo", "실행 취소", "undo", MENU("studio-undo"), "", "", { popular: true, notInRibbon: true }),
    c("slide:redo", "다시 실행", "redo", MENU("studio-redo"), "", "", { popular: true, notInRibbon: true }),
    c("slide:print", "인쇄", "printer", MENU("print"), "", "", { popular: true, notInRibbon: true }),
    c("slide:format-shape", "개체 서식…", "settings", SLIDE("format-shape"), "", "", { popular: true, notInRibbon: true }),
    c("slide:char-spacing", "문자 간격…", "character-spacing", SLIDE("char-spacing-dialog"), "", "", { notInRibbon: true }),
    c("slide:select-pane", "선택 창…", "layout-select-pane", SLIDE("select-pane"), "", "", { notInRibbon: true }),
    c("slide:a11y-check", "접근성 검사", "check", '.md-item[data-verify-act="a11y-check"]', "", "", { notInRibbon: true }),
  ]);

  // Built-in tab & group hierarchy matching actual rendered SHEET & SLIDE ribbons 1:1.
  const BUILTIN_TREES = Object.freeze({
    SHEET: Object.freeze([
      {
        id: "home",
        label: "홈",
        groups: [
          { id: "clipboard", label: "클립보드", ariaLabel: "클립보드" },
          { id: "cells", label: "셀", ariaLabel: "셀" },
          { id: "font", label: "글꼴", ariaLabel: "글꼴" },
          { id: "alignment", label: "맞춤", ariaLabel: "맞춤" },
          { id: "number", label: "표시 형식", ariaLabel: "표시 형식" },
          { id: "conditional-format", label: "조건부 서식", ariaLabel: "조건부 서식" },
          { id: "calculations", label: "계산", ariaLabel: "계산" },
          { id: "editing", label: "편집", ariaLabel: "편집" },
        ],
      },
      {
        id: "insert",
        label: "삽입",
        groups: [
          { id: "tables", label: "표", ariaLabel: "표" },
          { id: "charts", label: "차트", ariaLabel: "차트" },
          { id: "links", label: "링크", ariaLabel: "링크" },
          { id: "text", label: "텍스트", ariaLabel: "텍스트" },
          { id: "symbols", label: "기호", ariaLabel: "기호" },
        ],
      },
      {
        id: "layout",
        label: "페이지 레이아웃",
        groups: [
          { id: "page-setup", label: "페이지 설정", ariaLabel: "페이지 설정" },
          { id: "scale-fit", label: "페이지 맞춤", ariaLabel: "페이지 맞춤" },
          { id: "sheet-show", label: "표시", ariaLabel: "표시" },
          { id: "arrange", label: "정렬", ariaLabel: "정렬" },
        ],
      },
      {
        id: "formula",
        label: "수식",
        groups: [
          { id: "functions", label: "함수", ariaLabel: "함수" },
          { id: "calculation", label: "계산", ariaLabel: "계산" },
        ],
      },
      {
        id: "data",
        label: "데이터",
        groups: [
          { id: "connections", label: "연결", ariaLabel: "연결" },
          { id: "sort-filter", label: "정렬 및 필터", ariaLabel: "정렬 및 필터" },
          { id: "data-tools", label: "데이터 도구", ariaLabel: "데이터 도구" },
          { id: "outline", label: "윤곽", ariaLabel: "윤곽" },
        ],
      },
      {
        id: "review",
        label: "검토",
        groups: [
          { id: "translate", label: "번역", ariaLabel: "번역" },
          { id: "notes", label: "메모", ariaLabel: "메모" },
          { id: "note-show", label: "메모 표시", ariaLabel: "메모 표시" },
          { id: "protect", label: "보호", ariaLabel: "보호" },
        ],
      },
      {
        id: "view",
        label: "보기",
        groups: [
          { id: "view-modes", label: "보기 모드", ariaLabel: "보기 모드" },
          { id: "zoom", label: "확대/축소", ariaLabel: "확대/축소" },
          { id: "screen-view", label: "화면 보기", ariaLabel: "화면 보기" },
          { id: "view-show", label: "표시", ariaLabel: "표시" },
          { id: "freeze", label: "틀 고정", ariaLabel: "틀 고정" },
        ],
      },
      {
        id: "pen",
        label: "펜",
        groups: [
          { id: "pen-tools", label: "펜 도구", ariaLabel: "펜 도구" },
          { id: "ink", label: "잉크", ariaLabel: "잉크" },
          { id: "pen-select", label: "선택", ariaLabel: "선택" },
        ],
      },
      {
        id: "ai",
        label: "AI 도구",
        groups: [{ id: "ai-tools", label: "AI 도구", ariaLabel: "AI 도구" }],
      },
    ]),
    SLIDE: Object.freeze([
      {
        id: "home",
        label: "홈",
        groups: [
          { id: "clipboard", label: "클립보드", ariaLabel: "클립보드" },
          { id: "slides", label: "슬라이드", ariaLabel: "슬라이드" },
          { id: "font", label: "글꼴", ariaLabel: "글꼴" },
          { id: "paragraph", label: "단락", ariaLabel: "단락" },
          { id: "drawing", label: "그리기", ariaLabel: "그리기" },
          { id: "slideshow", label: "슬라이드 쇼", ariaLabel: "슬라이드 쇼" },
        ],
      },
      {
        id: "insert",
        label: "삽입",
        groups: [
          { id: "slides", label: "슬라이드", ariaLabel: "슬라이드" },
          { id: "insert", label: "삽입", ariaLabel: "삽입" },
          { id: "links", label: "링크", ariaLabel: "링크" },
          { id: "text", label: "텍스트", ariaLabel: "텍스트" },
          { id: "symbols", label: "기호", ariaLabel: "기호" },
        ],
      },
      {
        id: "artspace",
        label: "아트 스페이스",
        groups: [
          { id: "artspace", label: "아트 스페이스", ariaLabel: "아트 스페이스" },
          { id: "artspace-help", label: "도움말", ariaLabel: "도움말" },
        ],
      },
      {
        id: "design",
        label: "디자인",
        groups: [
          { id: "design", label: "디자인", ariaLabel: "디자인" },
          { id: "themes", label: "테마", ariaLabel: "테마" },
        ],
      },
      {
        id: "transition",
        label: "전환",
        groups: [{ id: "transition", label: "화면 전환", ariaLabel: "화면 전환" }],
      },
      {
        id: "animation",
        label: "애니메이션",
        groups: [{ id: "animation", label: "애니메이션", ariaLabel: "애니메이션" }],
      },
      {
        id: "slideshow",
        label: "슬라이드 쇼",
        groups: [
          { id: "slideshow", label: "슬라이드 쇼", ariaLabel: "슬라이드 쇼" },
          { id: "monitor", label: "모니터", ariaLabel: "모니터" },
        ],
      },
      {
        id: "review",
        label: "검토",
        groups: [{ id: "review", label: "검토", ariaLabel: "검토" }],
      },
      {
        id: "view",
        label: "보기",
        groups: [
          { id: "view-modes", label: "보기 모드", ariaLabel: "보기 모드" },
          { id: "zoom", label: "확대/축소", ariaLabel: "확대/축소" },
          { id: "masters", label: "마스터 보기", ariaLabel: "마스터 보기" },
          { id: "view-show", label: "보기 표시", ariaLabel: "보기 표시" },
        ],
      },
      {
        id: "pen",
        label: "펜",
        groups: [
          { id: "pen", label: "펜", ariaLabel: "펜" },
          { id: "ink", label: "잉크", ariaLabel: "잉크" },
          { id: "pen-select", label: "선택", ariaLabel: "선택" },
        ],
      },
      {
        id: "ai",
        label: "AI 도구",
        groups: [{ id: "ai-tools", label: "AI 도구", ariaLabel: "AI 도구" }],
      },
    ]),
  });

  const COMMAND_LISTS = Object.freeze({ SHEET: SHEET_COMMANDS, SLIDE: SLIDE_COMMANDS });
  const COMMAND_MAPS = Object.freeze({
    SHEET: new Map(SHEET_COMMANDS.map((item) => [item.id, item])),
    SLIDE: new Map(SLIDE_COMMANDS.map((item) => [item.id, item])),
  });

  const KO_COLLATOR = new Intl.Collator("ko");

  function compareKo(a, b) {
    return KO_COLLATOR.compare(String(a || ""), String(b || ""));
  }

  function cleanLabel(raw, fallback) {
    if (typeof raw !== "string") return fallback;
    const stripped = raw.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim();
    if (!stripped) return fallback;
    const chars = [...stripped];
    return chars.length > MAX_LABEL_CHARS ? chars.slice(0, MAX_LABEL_CHARS).join("") : stripped;
  }

  function isSafeId(raw) {
    return typeof raw === "string" && SAFE_ID_RE.test(raw) && !BANNED_KEYS.has(raw);
  }

  function cleanSymbolIcon(raw) {
    return typeof raw === "string" && SYMBOL_ICON_SET.has(raw) ? raw : "";
  }

  function getCommandCatalog(moduleCode) {
    return COMMAND_LISTS[moduleCode] || [];
  }

  function getCommandById(moduleCode, id) {
    return COMMAND_MAPS[moduleCode]?.get(id) || null;
  }

  function getDefaultTree(moduleCode) {
    const base = BUILTIN_TREES[moduleCode] || [];
    return base.map((tab) => ({
      id: tab.id,
      custom: false,
      label: tab.label,
      defaultLabel: tab.label,
      hidden: false,
      groups: tab.groups.map((grp) => ({
        id: grp.id,
        custom: false,
        label: grp.label,
        defaultLabel: grp.label,
        ariaLabel: grp.ariaLabel,
        icon: "",
        hidden: false,
        commands: [],
      })),
    }));
  }

  function cloneTabs(tabs) {
    return tabs.map((tab) => ({
      id: tab.id,
      custom: Boolean(tab.custom),
      label: tab.label,
      defaultLabel: tab.defaultLabel || tab.label,
      hidden: Boolean(tab.hidden),
      groups: (tab.groups || []).map((grp) => ({
        id: grp.id,
        custom: Boolean(grp.custom),
        label: grp.label,
        defaultLabel: grp.defaultLabel || grp.label,
        ariaLabel: grp.ariaLabel || grp.defaultLabel || grp.label,
        icon: grp.icon || "",
        hidden: Boolean(grp.hidden),
        commands: (grp.commands || []).map((cmd) => ({
          id: cmd.id,
          label: cmd.label || "",
          icon: cmd.icon || "",
        })),
      })),
    }));
  }

  function isDefaultTabs(moduleCode, tabs) {
    const defaults = getDefaultTree(moduleCode);
    if (!Array.isArray(tabs) || tabs.length !== defaults.length) return false;
    for (let i = 0; i < defaults.length; i += 1) {
      const a = tabs[i];
      const b = defaults[i];
      if (a.id !== b.id || a.custom || a.hidden || a.label !== b.label) return false;
      if (!Array.isArray(a.groups) || a.groups.length !== b.groups.length) return false;
      for (let j = 0; j < b.groups.length; j += 1) {
        const ga = a.groups[j];
        const gb = b.groups[j];
        if (ga.id !== gb.id || ga.custom || ga.hidden || ga.label !== gb.label || ga.icon) return false;
        if (Array.isArray(ga.commands) && ga.commands.length > 0) return false;
      }
    }
    return true;
  }

  function serializeTabs(tabs) {
    return {
      v: SCHEMA_VERSION,
      tabs: tabs.map((tab) => ({
        id: tab.id,
        custom: Boolean(tab.custom),
        label: tab.label,
        hidden: Boolean(tab.hidden),
        groups: tab.groups.map((grp) => ({
          id: grp.id,
          custom: Boolean(grp.custom),
          label: grp.label,
          icon: grp.icon || "",
          hidden: Boolean(grp.hidden),
          commands: grp.custom
            ? grp.commands.map((cmd) => ({
                id: cmd.id,
                label: cmd.label || "",
                icon: cmd.icon || "",
              }))
            : [],
        })),
      })),
    };
  }

  // Fail-closed normalization for storage and import: invalid/corrupt payloads return null (defaults).
  function normalizeRibbonCustomization(moduleCode, raw) {
    if (moduleCode !== "SHEET" && moduleCode !== "SLIDE") return null;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    if (raw.v !== SCHEMA_VERSION || !Array.isArray(raw.tabs)) return null;

    const defaults = getDefaultTree(moduleCode);
    const builtinTabMap = new Map(defaults.map((t) => [t.id, t]));
    const cmdMap = COMMAND_MAPS[moduleCode];
    const seenTabs = new Set();
    const outTabs = [];
    let customTabCount = 0;

    for (const rawTab of raw.tabs) {
      if (outTabs.length >= MAX_TOTAL_TABS) break;
      if (!rawTab || typeof rawTab !== "object" || Array.isArray(rawTab)) continue;
      const id = rawTab.id;
      if (!isSafeId(id) || seenTabs.has(id)) continue;

      const builtinTab = builtinTabMap.get(id);
      const isCustomTab = !builtinTab;
      if (isCustomTab) {
        if (rawTab.custom !== true || customTabCount >= MAX_CUSTOM_TABS) continue;
        customTabCount += 1;
      }
      seenTabs.add(id);

      const builtinGroupMap = new Map((builtinTab?.groups || []).map((g) => [g.id, g]));
      const seenGroups = new Set();
      const outGroups = [];
      let customGroupCount = 0;
      const rawGroups = Array.isArray(rawTab.groups) ? rawTab.groups : [];

      for (const rawGrp of rawGroups) {
        if (outGroups.length >= MAX_TOTAL_GROUPS_PER_TAB) break;
        if (!rawGrp || typeof rawGrp !== "object" || Array.isArray(rawGrp)) continue;
        const gid = rawGrp.id;
        if (!isSafeId(gid) || seenGroups.has(gid)) continue;

        const builtinGrp = builtinGroupMap.get(gid);
        const isCustomGrp = !builtinGrp;
        if (isCustomGrp) {
          if (rawGrp.custom !== true || customGroupCount >= MAX_CUSTOM_GROUPS_PER_TAB) continue;
          customGroupCount += 1;
        }
        seenGroups.add(gid);

        const outCommands = [];
        if (isCustomGrp && Array.isArray(rawGrp.commands)) {
          const seenCmds = new Set();
          for (const rawCmd of rawGrp.commands) {
            if (outCommands.length >= MAX_COMMANDS_PER_GROUP) break;
            if (!rawCmd || typeof rawCmd !== "object" || Array.isArray(rawCmd)) continue;
            const cid = rawCmd.id;
            if (typeof cid !== "string" || !cmdMap.has(cid) || seenCmds.has(cid)) continue;
            seenCmds.add(cid);
            outCommands.push({
              id: cid,
              label: cleanLabel(rawCmd.label, ""),
              icon: cleanSymbolIcon(rawCmd.icon),
            });
          }
        }

        outGroups.push({
          id: gid,
          custom: isCustomGrp,
          label: cleanLabel(rawGrp.label, builtinGrp ? builtinGrp.label : "새 그룹"),
          defaultLabel: builtinGrp ? builtinGrp.label : "새 그룹",
          ariaLabel: builtinGrp ? builtinGrp.ariaLabel : cleanLabel(rawGrp.label, "새 그룹"),
          icon: isCustomGrp ? cleanSymbolIcon(rawGrp.icon) : "",
          hidden: isCustomGrp ? false : rawGrp.hidden === true,
          commands: outCommands,
        });
      }

      // Reconcile any built-in groups omitted from saved data so built-in structure stays intact.
      if (builtinTab) {
        for (const bg of builtinTab.groups) {
          if (!seenGroups.has(bg.id) && outGroups.length < MAX_TOTAL_GROUPS_PER_TAB) {
            outGroups.push({ ...bg, commands: [] });
          }
        }
      } else if (outGroups.length === 0) {
        outGroups.push({
          id: `custom-grp-${id}`,
          custom: true,
          label: "새 그룹",
          defaultLabel: "새 그룹",
          ariaLabel: "새 그룹",
          icon: "",
          hidden: false,
          commands: [],
        });
      }

      outTabs.push({
        id,
        custom: isCustomTab,
        label: cleanLabel(rawTab.label, builtinTab ? builtinTab.label : "새 탭"),
        defaultLabel: builtinTab ? builtinTab.label : "새 탭",
        hidden: rawTab.hidden === true,
        groups: outGroups,
      });
    }

    // Reconcile any built-in tabs omitted from saved data.
    for (const bt of defaults) {
      if (!seenTabs.has(bt.id) && outTabs.length < MAX_TOTAL_TABS) {
        outTabs.push(cloneTabs([bt])[0]);
      }
    }

    if (isDefaultTabs(moduleCode, outTabs)) return null;
    return serializeTabs(outTabs);
  }

  function resolveRibbonState(moduleCode, custom) {
    const normalized = normalizeRibbonCustomization(moduleCode, custom);
    if (!normalized) return getDefaultTree(moduleCode);
    const defaults = getDefaultTree(moduleCode);
    const builtinTabMap = new Map(defaults.map((t) => [t.id, t]));
    return normalized.tabs.map((tab) => {
      const bt = builtinTabMap.get(tab.id);
      const bgMap = new Map((bt?.groups || []).map((g) => [g.id, g]));
      return {
        id: tab.id,
        custom: Boolean(tab.custom),
        label: tab.label,
        defaultLabel: bt ? bt.label : "새 탭",
        hidden: Boolean(tab.hidden),
        groups: tab.groups.map((grp) => {
          const bg = bgMap.get(grp.id);
          return {
            id: grp.id,
            custom: Boolean(grp.custom),
            label: grp.label,
            defaultLabel: bg ? bg.label : "새 그룹",
            ariaLabel: bg ? bg.ariaLabel : grp.label,
            icon: grp.icon || "",
            hidden: Boolean(grp.hidden),
            commands: (grp.commands || []).map((cmd) => ({ ...cmd })),
          };
        }),
      };
    });
  }

  function exportRibbonCustomizationJson(moduleCode, tabsOrCustom) {
    const tabs = Array.isArray(tabsOrCustom) ? tabsOrCustom : resolveRibbonState(moduleCode, tabsOrCustom);
    const payload = {
      format: "consorsoffice-ribbon-ui",
      v: SCHEMA_VERSION,
      module: moduleCode,
      ...serializeTabs(tabs),
    };
    return JSON.stringify(payload, null, 2);
  }

  function parseImportedRibbonCustomization(moduleCode, rawText) {
    if (moduleCode !== "SHEET" && moduleCode !== "SLIDE") {
      return { ok: false, error: "지원하지 않는 모듈입니다" };
    }
    if (typeof rawText !== "string" || rawText.length === 0) {
      return { ok: false, error: "가져올 사용자 지정 파일이 비어 있습니다" };
    }
    const byteLen = typeof host.TextEncoder === "function"
      ? new host.TextEncoder().encode(rawText).length
      : rawText.length * 2;
    if (byteLen > MAX_IMPORT_BYTES) {
      return { ok: false, error: "사용자 지정 파일 크기가 상한(256 KB)을 초과했습니다" };
    }
    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return { ok: false, error: "올바른 사용자 지정 파일 형식이 아닙니다" };
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, error: "올바른 사용자 지정 파일 형식이 아닙니다" };
    }
    if (parsed.format !== "consorsoffice-ribbon-ui" || parsed.v !== SCHEMA_VERSION) {
      return { ok: false, error: "지원하지 않는 사용자 지정 파일 버전입니다" };
    }
    if (parsed.module !== moduleCode) {
      return { ok: false, error: "다른 앱의 사용자 지정 파일입니다" };
    }
    if (!Array.isArray(parsed.tabs)) {
      return { ok: false, error: "탭 구성이 올바르지 않습니다" };
    }
    const normalized = normalizeRibbonCustomization(moduleCode, { v: SCHEMA_VERSION, tabs: parsed.tabs });
    return { ok: true, state: normalized };
  }

  function filterCommands(moduleCode, sourceKey) {
    const all = getCommandCatalog(moduleCode);
    let list;
    if (sourceKey === "popular") list = all.filter((item) => item.popular);
    else if (sourceKey === "not-in-ribbon") list = all.filter((item) => item.notInRibbon);
    else if (sourceKey === "all") list = [...all];
    else if (sourceKey.startsWith("tab:")) {
      const tabId = sourceKey.slice(4);
      list = all.filter((item) => item.tab === tabId);
    } else {
      list = all.filter((item) => item.popular);
    }
    return [...list].sort((a, b) => compareKo(a.label, b.label));
  }

  function builtInCommandsForGroup(moduleCode, tabId, groupId) {
    return getCommandCatalog(moduleCode).filter((item) => item.tab === tabId && item.group === groupId);
  }

  // ---- Shared Rename Sub-Dialog (`#ribbon-rename-dialog`) ----------------------------------------
  let activeRenameCallback = null;
  const boundRenameDialogs = new WeakSet();

  function openRenameDialog(doc, kit, { title = "이름 바꾸기", label = "", icon = "", allowSymbol = false, onConfirm }) {
    const dlg = doc.getElementById("ribbon-rename-dialog");
    if (!dlg) return false;
    activeRenameCallback = onConfirm;
    let selectedSymbol = cleanSymbolIcon(icon);

    const renderSymbols = () => {
      const rack = doc.getElementById("ribbon-rename-symbols");
      const group = doc.getElementById("ribbon-rename-symbol-group");
      if (!rack || !group) return;
      group.hidden = !allowSymbol;
      if (!allowSymbol) return;
      rack.replaceChildren();
      for (const sym of SYMBOL_ICONS) {
        const btn = doc.createElement("button");
        btn.type = "button";
        btn.className = "ribbon-cust-symbol-cell" + (sym === selectedSymbol ? " active" : "");
        btn.dataset.ribbonSymbol = sym;
        btn.setAttribute("aria-label", sym);
        btn.setAttribute("aria-pressed", sym === selectedSymbol ? "true" : "false");
        const glyph = doc.createElement("span");
        glyph.className = "ribbon-cust-cmd-glyph";
        glyph.dataset.icon = sym;
        glyph.setAttribute("aria-hidden", "true");
        btn.appendChild(glyph);
        btn.addEventListener("click", () => {
          selectedSymbol = selectedSymbol === sym ? "" : sym;
          for (const node of rack.querySelectorAll("[data-ribbon-symbol]")) {
            const on = node.dataset.ribbonSymbol === selectedSymbol;
            node.classList.toggle("active", on);
            node.setAttribute("aria-pressed", on ? "true" : "false");
          }
        });
        rack.appendChild(btn);
      }
      host.__CONSORSOFFICE_ICONS__?.applyIcons?.(doc, rack);
    };

    if (!boundRenameDialogs.has(dlg)) {
      boundRenameDialogs.add(dlg);
      dlg.querySelectorAll("[data-dialog-close]").forEach((btn) => {
        btn.addEventListener("click", () => {
          activeRenameCallback = null;
          kit?.closeDialog?.("ribbon-rename-dialog") ?? dlg.close?.();
        });
      });
      doc.getElementById("btn-ribbon-rename-ok")?.addEventListener("click", () => {
        const inp = doc.getElementById("ribbon-rename-name");
        const chosen = cleanLabel(inp?.value || "", "");
        const rack = doc.getElementById("ribbon-rename-symbols");
        const activeSym = rack?.querySelector?.(".ribbon-cust-symbol-cell.active")?.dataset?.ribbonSymbol || "";
        const cb = activeRenameCallback;
        activeRenameCallback = null;
        kit?.closeDialog?.("ribbon-rename-dialog") ?? dlg.close?.();
        if (chosen && typeof cb === "function") cb({ label: chosen, icon: cleanSymbolIcon(activeSym) });
      });
      doc.getElementById("ribbon-rename-name")?.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter") {
          ev.preventDefault?.();
          doc.getElementById("btn-ribbon-rename-ok")?.click?.();
        }
      });
    }

    const titleEl = doc.getElementById("ribbon-rename-title");
    if (titleEl) titleEl.textContent = title;
    const inp = doc.getElementById("ribbon-rename-name");
    if (inp) inp.value = cleanLabel(label, "");
    renderSymbols();
    kit?.openDialog?.("ribbon-rename-dialog") ?? dlg.showModal?.();
    inp?.focus?.();
    inp?.select?.();
    return true;
  }

  // ---- Interactive 2-Column Ribbon Customizer Mount ----------------------------------------------
  function mount({ document: doc, moduleCode, prefix, ids = {}, kit }) {
    const byId = (suffix) => doc.getElementById(ids[suffix] || `${prefix}-${suffix}`);
    let draftTabs = getDefaultTree(moduleCode);
    let expandedTabs = new Set(["home"]);
    let expandedGroups = new Set();
    let selectedCmdId = "";
    let selectedNode = { kind: "tab", tabId: "home", groupId: "", cmdId: "" };
    let seq = 1;
    let openMenu = null;

    const setStatus = (msg) => {
      const el = byId("status");
      if (el) el.textContent = msg || "";
    };

    const nextId = (tag) => {
      let id = "";
      do {
        id = `custom-${tag}-${seq}`;
        seq += 1;
      } while (
        draftTabs.some((t) => t.id === id || t.groups.some((g) => g.id === id))
      );
      return id;
    };

    const populateSourceSelect = () => {
      const sel = byId("source");
      if (!sel) return;
      sel.replaceChildren();
      const entries = [
        ["popular", "많이 사용하는 명령"],
        ["not-in-ribbon", "리본 메뉴에 없는 명령"],
        ["all", "모든 명령"],
        ...(BUILTIN_TREES[moduleCode] || []).map((t) => [`tab:${t.id}`, `${t.label} 탭`]),
      ];
      for (const [val, text] of entries) {
        const opt = doc.createElement("option");
        opt.value = val;
        opt.textContent = text;
        sel.appendChild(opt);
      }
      sel.value = "popular";
      host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(sel);
    };

    const closePopupMenu = () => {
      if (!openMenu) return;
      openMenu.menu.hidden = true;
      openMenu.trigger.setAttribute("aria-expanded", "false");
      openMenu = null;
    };

    const findSelectedRefs = () => {
      const tIdx = draftTabs.findIndex((t) => t.id === selectedNode.tabId);
      const tab = tIdx >= 0 ? draftTabs[tIdx] : null;
      if (!tab) return { tIdx: -1, tab: null, gIdx: -1, group: null, cIdx: -1, cmd: null };
      if (selectedNode.kind === "tab") return { tIdx, tab, gIdx: -1, group: null, cIdx: -1, cmd: null };
      const visibleGroups = tab.groups.filter((g) => !g.hidden);
      const gIdx = visibleGroups.findIndex((g) => g.id === selectedNode.groupId);
      const group = gIdx >= 0 ? visibleGroups[gIdx] : null;
      if (!group || selectedNode.kind === "group") return { tIdx, tab, gIdx, group, cIdx: -1, cmd: null };
      const cIdx = group.custom ? group.commands.findIndex((cm) => cm.id === selectedNode.cmdId) : -1;
      const cmd = cIdx >= 0 ? group.commands[cIdx] : null;
      return { tIdx, tab, gIdx, group, cIdx, cmd };
    };

    const syncButtons = () => {
      const { tIdx, tab, gIdx, group, cIdx, cmd } = findSelectedRefs();
      const addBtn = byId("add");
      const remBtn = byId("remove");
      const upBtn = byId("up");
      const dnBtn = byId("down");
      const newTabBtn = byId("new-tab");
      const newGrpBtn = byId("new-group");
      const renameBtn = byId("rename");
      const resetTabItem = byId("reset-tab");

      const canAdd = Boolean(
        selectedCmdId &&
          group &&
          group.custom &&
          group.commands.length < MAX_COMMANDS_PER_GROUP &&
          !group.commands.some((cm) => cm.id === selectedCmdId),
      );
      if (addBtn) addBtn.disabled = !canAdd;

      const canRemove = Boolean(
        (selectedNode.kind === "tab" && tab?.custom) ||
          (selectedNode.kind === "group" && group) ||
          (selectedNode.kind === "cmd" && group?.custom && cmd),
      );
      if (remBtn) remBtn.disabled = !canRemove;

      let canUp = false;
      let canDown = false;
      if (selectedNode.kind === "tab" && tIdx >= 0) {
        canUp = tIdx > 0;
        canDown = tIdx < draftTabs.length - 1;
      } else if (selectedNode.kind === "group" && tab && gIdx >= 0) {
        const visibleGroups = tab.groups.filter((g) => !g.hidden);
        canUp = gIdx > 0;
        canDown = gIdx < visibleGroups.length - 1;
      } else if (selectedNode.kind === "cmd" && group?.custom && cIdx >= 0) {
        canUp = cIdx > 0;
        canDown = cIdx < group.commands.length - 1;
      }
      if (upBtn) upBtn.disabled = !canUp;
      if (dnBtn) dnBtn.disabled = !canDown;

      const customTabTotal = draftTabs.filter((t) => t.custom).length;
      if (newTabBtn) newTabBtn.disabled = customTabTotal >= MAX_CUSTOM_TABS || draftTabs.length >= MAX_TOTAL_TABS;
      const customGrpTotal = tab ? tab.groups.filter((g) => g.custom).length : MAX_CUSTOM_GROUPS_PER_TAB;
      if (newGrpBtn) newGrpBtn.disabled = !tab || customGrpTotal >= MAX_CUSTOM_GROUPS_PER_TAB || tab.groups.length >= MAX_TOTAL_GROUPS_PER_TAB;

      const canRename = Boolean(
        (selectedNode.kind === "tab" && tab) ||
          (selectedNode.kind === "group" && group) ||
          (selectedNode.kind === "cmd" && group?.custom && cmd),
      );
      if (renameBtn) renameBtn.disabled = !canRename;
      if (resetTabItem) resetTabItem.disabled = !tab || tab.custom;
    };

    const renderCommandList = () => {
      const box = byId("commands");
      const src = byId("source");
      if (!box) return;
      const items = filterCommands(moduleCode, src?.value || "popular");
      if (!items.some((it) => it.id === selectedCmdId)) selectedCmdId = items[0]?.id || "";
      box.replaceChildren();
      for (const item of items) {
        const on = item.id === selectedCmdId;
        const btn = doc.createElement("button");
        btn.type = "button";
        btn.className = "ribbon-cust-item" + (on ? " active" : "");
        btn.setAttribute("role", "option");
        btn.setAttribute("aria-selected", on ? "true" : "false");
        btn.dataset.ribbonCmdId = item.id;
        const glyph = doc.createElement("span");
        glyph.className = "ribbon-cust-cmd-glyph";
        glyph.dataset.icon = item.icon;
        glyph.setAttribute("aria-hidden", "true");
        const text = doc.createElement("span");
        text.className = "ribbon-cust-item-text";
        text.textContent = item.label;
        btn.appendChild(glyph);
        btn.appendChild(text);
        btn.addEventListener("click", () => {
          selectedCmdId = item.id;
          for (const node of box.querySelectorAll("[data-ribbon-cmd-id]")) {
            const active = node.dataset.ribbonCmdId === selectedCmdId;
            node.classList.toggle("active", active);
            node.setAttribute("aria-selected", active ? "true" : "false");
          }
          syncButtons();
        });
        btn.addEventListener("dblclick", () => {
          selectedCmdId = item.id;
          addSelectedCommand();
        });
        box.appendChild(btn);
      }
      host.__CONSORSOFFICE_ICONS__?.applyIcons?.(doc, box);
      syncButtons();
    };

    const renderTree = () => {
      const tree = byId("tree");
      const scopeSel = byId("scope");
      if (!tree) return;
      tree.replaceChildren();

      const header = doc.createElement("div");
      header.className = "ribbon-cust-tree-head";
      header.textContent = scopeSel?.value === "all" ? "모든 탭" : "기본 탭";
      tree.appendChild(header);

      const isSelected = (kind, tabId, groupId = "", cmdId = "") =>
        selectedNode.kind === kind &&
        selectedNode.tabId === tabId &&
        selectedNode.groupId === groupId &&
        selectedNode.cmdId === cmdId;

      for (const tab of draftTabs) {
        const visibleGroups = tab.groups.filter((g) => !g.hidden);
        const tabExpanded = expandedTabs.has(tab.id);
        const tabRow = doc.createElement("div");
        tabRow.className = "ribbon-cust-tree-row ribbon-cust-lvl-1" + (isSelected("tab", tab.id) ? " active" : "");
        tabRow.setAttribute("role", "treeitem");
        tabRow.setAttribute("aria-level", "1");
        tabRow.setAttribute("aria-expanded", tabExpanded ? "true" : "false");
        tabRow.setAttribute("aria-selected", isSelected("tab", tab.id) ? "true" : "false");
        tabRow.dataset.ribbonNodeKind = "tab";
        tabRow.dataset.ribbonTabId = tab.id;

        const disc = doc.createElement("button");
        disc.type = "button";
        disc.className = "ribbon-cust-disclosure";
        disc.setAttribute("aria-label", tabExpanded ? `${tab.label} 접기` : `${tab.label} 펼치기`);
        disc.dataset.icon = tabExpanded ? "opt-tree-collapse" : "opt-tree-expand";
        disc.addEventListener("click", (ev) => {
          ev.stopPropagation?.();
          if (expandedTabs.has(tab.id)) expandedTabs.delete(tab.id);
          else expandedTabs.add(tab.id);
          renderTree();
        });
        tabRow.appendChild(disc);

        const cb = doc.createElement("input");
        cb.type = "checkbox";
        cb.setAttribute("type", "checkbox");
        cb.className = "ribbon-cust-check";
        cb.checked = !tab.hidden;
        cb.setAttribute("aria-label", `${tab.label} 표시`);
        cb.dataset.ribbonTabVisible = tab.id;
        cb.addEventListener("click", (ev) => ev.stopPropagation?.());
        cb.addEventListener("change", () => {
          tab.hidden = !cb.checked;
        });
        tabRow.appendChild(cb);

        const labelSpan = doc.createElement("span");
        labelSpan.className = "ribbon-cust-item-text";
        labelSpan.textContent = tab.custom ? `${tab.label} (사용자 지정)` : tab.label;
        tabRow.appendChild(labelSpan);

        tabRow.addEventListener("click", () => {
          selectedNode = { kind: "tab", tabId: tab.id, groupId: "", cmdId: "" };
          renderTree();
        });
        tree.appendChild(tabRow);

        if (!tabExpanded) continue;

        for (const grp of visibleGroups) {
          const grpKey = `${tab.id}:${grp.id}`;
          const grpCommands = grp.custom
            ? grp.commands.map((cm) => {
                const meta = getCommandById(moduleCode, cm.id);
                return {
                  id: cm.id,
                  label: cm.label || meta?.label || cm.id,
                  icon: cm.icon || meta?.icon || "command",
                  custom: true,
                };
              })
            : builtInCommandsForGroup(moduleCode, tab.id, grp.id).map((meta) => ({
                id: meta.id,
                label: meta.label,
                icon: meta.icon,
                custom: false,
              }));
          const grpExpanded = expandedGroups.has(grpKey);
          const grpRow = doc.createElement("div");
          grpRow.className = "ribbon-cust-tree-row ribbon-cust-lvl-2" + (isSelected("group", tab.id, grp.id) ? " active" : "");
          grpRow.setAttribute("role", "treeitem");
          grpRow.setAttribute("aria-level", "2");
          if (grpCommands.length > 0) grpRow.setAttribute("aria-expanded", grpExpanded ? "true" : "false");
          grpRow.setAttribute("aria-selected", isSelected("group", tab.id, grp.id) ? "true" : "false");
          grpRow.dataset.ribbonNodeKind = "group";
          grpRow.dataset.ribbonTabId = tab.id;
          grpRow.dataset.ribbonGroupId = grp.id;

          if (grpCommands.length > 0) {
            const gDisc = doc.createElement("button");
            gDisc.type = "button";
            gDisc.className = "ribbon-cust-disclosure";
            gDisc.setAttribute("aria-label", grpExpanded ? `${grp.label} 접기` : `${grp.label} 펼치기`);
            gDisc.dataset.icon = grpExpanded ? "opt-tree-collapse" : "opt-tree-expand";
            gDisc.addEventListener("click", (ev) => {
              ev.stopPropagation?.();
              if (expandedGroups.has(grpKey)) expandedGroups.delete(grpKey);
              else expandedGroups.add(grpKey);
              renderTree();
            });
            grpRow.appendChild(gDisc);
          } else {
            const spacer = doc.createElement("span");
            spacer.className = "ribbon-cust-disclosure-pad";
            spacer.setAttribute("aria-hidden", "true");
            grpRow.appendChild(spacer);
          }

          if (grp.icon) {
            const gIcon = doc.createElement("span");
            gIcon.className = "ribbon-cust-cmd-glyph";
            gIcon.dataset.icon = grp.icon;
            gIcon.setAttribute("aria-hidden", "true");
            grpRow.appendChild(gIcon);
          }

          const gText = doc.createElement("span");
          gText.className = "ribbon-cust-item-text";
          gText.textContent = grp.custom ? `${grp.label} (사용자 지정)` : grp.label;
          grpRow.appendChild(gText);

          grpRow.addEventListener("click", () => {
            selectedNode = { kind: "group", tabId: tab.id, groupId: grp.id, cmdId: "" };
            renderTree();
          });
          tree.appendChild(grpRow);

          if (!grpExpanded) continue;

          for (const cm of grpCommands) {
            const cRow = doc.createElement("div");
            const active = isSelected("cmd", tab.id, grp.id, cm.id);
            cRow.className =
              "ribbon-cust-tree-row ribbon-cust-lvl-3" +
              (cm.custom ? "" : " ribbon-cust-readonly") +
              (active ? " active" : "");
            cRow.setAttribute("role", "treeitem");
            cRow.setAttribute("aria-level", "3");
            cRow.setAttribute("aria-selected", active ? "true" : "false");
            cRow.dataset.ribbonNodeKind = "cmd";
            cRow.dataset.ribbonTabId = tab.id;
            cRow.dataset.ribbonGroupId = grp.id;
            cRow.dataset.ribbonCmdId = cm.id;

            const cIcon = doc.createElement("span");
            cIcon.className = "ribbon-cust-cmd-glyph";
            cIcon.dataset.icon = cm.icon;
            cIcon.setAttribute("aria-hidden", "true");
            cRow.appendChild(cIcon);

            const cText = doc.createElement("span");
            cText.className = "ribbon-cust-item-text";
            cText.textContent = cm.label;
            cRow.appendChild(cText);

            cRow.addEventListener("click", () => {
              selectedNode = { kind: "cmd", tabId: tab.id, groupId: grp.id, cmdId: cm.id };
              renderTree();
            });
            tree.appendChild(cRow);
          }
        }
      }
      host.__CONSORSOFFICE_ICONS__?.applyIcons?.(doc, tree);
      syncButtons();
    };

    const addSelectedCommand = () => {
      if (!selectedCmdId) return;
      const { tab, group, cIdx } = findSelectedRefs();
      if (!tab || !group || !group.custom) return;
      if (group.commands.length >= MAX_COMMANDS_PER_GROUP) {
        setStatus(`그룹당 명령은 최대 ${MAX_COMMANDS_PER_GROUP}개까지 추가할 수 있습니다`);
        return;
      }
      if (group.commands.some((cm) => cm.id === selectedCmdId)) {
        setStatus("이미 해당 그룹에 추가된 명령입니다");
        return;
      }
      const entry = { id: selectedCmdId, label: "", icon: "" };
      if (selectedNode.kind === "cmd" && cIdx >= 0) {
        group.commands.splice(cIdx + 1, 0, entry);
      } else {
        group.commands.push(entry);
      }
      expandedTabs.add(tab.id);
      expandedGroups.add(`${tab.id}:${group.id}`);
      selectedNode = { kind: "cmd", tabId: tab.id, groupId: group.id, cmdId: selectedCmdId };
      setStatus("");
      renderTree();
    };

    const removeSelected = () => {
      const { tIdx, tab, gIdx, group, cIdx, cmd } = findSelectedRefs();
      if (selectedNode.kind === "tab" && tab?.custom && tIdx >= 0) {
        draftTabs.splice(tIdx, 1);
        const fallback = draftTabs[Math.min(tIdx, draftTabs.length - 1)];
        selectedNode = fallback ? { kind: "tab", tabId: fallback.id, groupId: "", cmdId: "" } : { kind: "tab", tabId: "", groupId: "", cmdId: "" };
        setStatus("");
        renderTree();
        return;
      }
      if (selectedNode.kind === "group" && tab && group && gIdx >= 0) {
        if (group.custom) {
          const rawIdx = tab.groups.indexOf(group);
          if (rawIdx >= 0) tab.groups.splice(rawIdx, 1);
        } else {
          group.hidden = true;
        }
        const remaining = tab.groups.filter((g) => !g.hidden);
        const nextGrp = remaining[Math.min(gIdx, remaining.length - 1)];
        selectedNode = nextGrp
          ? { kind: "group", tabId: tab.id, groupId: nextGrp.id, cmdId: "" }
          : { kind: "tab", tabId: tab.id, groupId: "", cmdId: "" };
        setStatus("");
        renderTree();
        return;
      }
      if (selectedNode.kind === "cmd" && tab && group?.custom && cmd && cIdx >= 0) {
        group.commands.splice(cIdx, 1);
        const nextCmd = group.commands[Math.min(cIdx, group.commands.length - 1)];
        selectedNode = nextCmd
          ? { kind: "cmd", tabId: tab.id, groupId: group.id, cmdId: nextCmd.id }
          : { kind: "group", tabId: tab.id, groupId: group.id, cmdId: "" };
        setStatus("");
        renderTree();
      }
    };

    const moveSelected = (delta) => {
      const { tIdx, tab, gIdx, group, cIdx } = findSelectedRefs();
      if (selectedNode.kind === "tab" && tIdx >= 0) {
        const next = tIdx + delta;
        if (next < 0 || next >= draftTabs.length) return;
        [draftTabs[tIdx], draftTabs[next]] = [draftTabs[next], draftTabs[tIdx]];
        renderTree();
        return;
      }
      if (selectedNode.kind === "group" && tab && group && gIdx >= 0) {
        const visibleGroups = tab.groups.filter((g) => !g.hidden);
        const next = gIdx + delta;
        if (next < 0 || next >= visibleGroups.length) return;
        const rawA = tab.groups.indexOf(visibleGroups[gIdx]);
        const rawB = tab.groups.indexOf(visibleGroups[next]);
        [tab.groups[rawA], tab.groups[rawB]] = [tab.groups[rawB], tab.groups[rawA]];
        renderTree();
        return;
      }
      if (selectedNode.kind === "cmd" && group?.custom && cIdx >= 0) {
        const next = cIdx + delta;
        if (next < 0 || next >= group.commands.length) return;
        [group.commands[cIdx], group.commands[next]] = [group.commands[next], group.commands[cIdx]];
        renderTree();
      }
    };

    const addNewTab = () => {
      const customTabTotal = draftTabs.filter((t) => t.custom).length;
      if (customTabTotal >= MAX_CUSTOM_TABS || draftTabs.length >= MAX_TOTAL_TABS) return;
      const tabId = nextId("tab");
      const grpId = nextId("grp");
      const newTab = {
        id: tabId,
        custom: true,
        label: "새 탭",
        defaultLabel: "새 탭",
        hidden: false,
        groups: [
          {
            id: grpId,
            custom: true,
            label: "새 그룹",
            defaultLabel: "새 그룹",
            ariaLabel: "새 그룹",
            icon: "",
            hidden: false,
            commands: [],
          },
        ],
      };
      const { tIdx } = findSelectedRefs();
      const insertAt = tIdx >= 0 ? tIdx + 1 : draftTabs.length;
      draftTabs.splice(insertAt, 0, newTab);
      expandedTabs.add(tabId);
      selectedNode = { kind: "group", tabId, groupId: grpId, cmdId: "" };
      setStatus("");
      renderTree();
    };

    const addNewGroup = () => {
      const { tab, group } = findSelectedRefs();
      if (!tab) return;
      const customGrpTotal = tab.groups.filter((g) => g.custom).length;
      if (customGrpTotal >= MAX_CUSTOM_GROUPS_PER_TAB || tab.groups.length >= MAX_TOTAL_GROUPS_PER_TAB) return;
      const grpId = nextId("grp");
      const newGrp = {
        id: grpId,
        custom: true,
        label: "새 그룹",
        defaultLabel: "새 그룹",
        ariaLabel: "새 그룹",
        icon: "",
        hidden: false,
        commands: [],
      };
      const rawIdx = group ? tab.groups.indexOf(group) : -1;
      if (rawIdx >= 0) tab.groups.splice(rawIdx + 1, 0, newGrp);
      else tab.groups.push(newGrp);
      expandedTabs.add(tab.id);
      selectedNode = { kind: "group", tabId: tab.id, groupId: grpId, cmdId: "" };
      setStatus("");
      renderTree();
    };

    const renameSelected = () => {
      const { tab, group, cmd } = findSelectedRefs();
      if (selectedNode.kind === "tab" && tab) {
        openRenameDialog(doc, kit, {
          title: "이름 바꾸기",
          label: tab.label,
          allowSymbol: false,
          onConfirm: ({ label }) => {
            tab.label = label;
            renderTree();
          },
        });
        return;
      }
      if (selectedNode.kind === "group" && group) {
        openRenameDialog(doc, kit, {
          title: "이름 바꾸기",
          label: group.label,
          icon: group.icon,
          allowSymbol: group.custom,
          onConfirm: ({ label, icon }) => {
            group.label = label;
            if (group.custom) group.icon = icon;
            renderTree();
          },
        });
        return;
      }
      if (selectedNode.kind === "cmd" && group?.custom && cmd) {
        const meta = getCommandById(moduleCode, cmd.id);
        openRenameDialog(doc, kit, {
          title: "이름 바꾸기",
          label: cmd.label || meta?.label || cmd.id,
          icon: cmd.icon || meta?.icon || "",
          allowSymbol: true,
          onConfirm: ({ label, icon }) => {
            cmd.label = label === meta?.label ? "" : label;
            cmd.icon = icon === meta?.icon ? "" : icon;
            renderTree();
          },
        });
      }
    };

    const resetSelectedTab = () => {
      closePopupMenu();
      const { tIdx, tab } = findSelectedRefs();
      if (!tab || tab.custom || tIdx < 0) return;
      const defaultTab = getDefaultTree(moduleCode).find((t) => t.id === tab.id);
      if (!defaultTab) return;
      draftTabs[tIdx] = defaultTab;
      selectedNode = { kind: "tab", tabId: defaultTab.id, groupId: "", cmdId: "" };
      setStatus(`${defaultTab.label} 탭을 원래대로 되돌렸습니다`);
      renderTree();
    };

    const resetAll = () => {
      closePopupMenu();
      draftTabs = getDefaultTree(moduleCode);
      expandedTabs = new Set(["home"]);
      expandedGroups = new Set();
      selectedNode = { kind: "tab", tabId: draftTabs[0]?.id || "home", groupId: "", cmdId: "" };
      setStatus("모든 리본 사용자 지정을 원래대로 되돌렸습니다");
      renderTree();
    };

    const exportFile = () => {
      closePopupMenu();
      const json = exportRibbonCustomizationJson(moduleCode, draftTabs);
      try {
        if (typeof host.Blob === "function" && typeof host.URL?.createObjectURL === "function") {
          const blob = new host.Blob([json], { type: "application/json;charset=utf-8" });
          const url = host.URL.createObjectURL(blob);
          const a = doc.createElement("a");
          a.href = url;
          a.download = `ConsorsOffice-${moduleCode}.exportedUI`;
          a.click?.();
          host.setTimeout?.(() => host.URL?.revokeObjectURL?.(url), 1000);
        }
      } catch {
        // Non-browser harness keeps export state testable via API.
      }
      setStatus("사용자 지정 파일을 내보냈습니다");
      return json;
    };

    const applyImportText = (rawText) => {
      const res = parseImportedRibbonCustomization(moduleCode, rawText);
      if (!res.ok) {
        setStatus(res.error);
        return false;
      }
      draftTabs = resolveRibbonState(moduleCode, res.state);
      expandedTabs = new Set(draftTabs.filter((t) => t.custom).map((t) => t.id));
      expandedTabs.add("home");
      expandedGroups = new Set();
      selectedNode = { kind: "tab", tabId: draftTabs[0]?.id || "home", groupId: "", cmdId: "" };
      setStatus("사용자 지정 파일을 가져왔습니다");
      renderTree();
      return true;
    };

    const togglePopupMenu = (triggerId, menuId) => {
      const trigger = byId(triggerId);
      const menu = byId(menuId);
      if (!trigger || !menu) return;
      const wasOpen = openMenu?.menu === menu;
      closePopupMenu();
      if (wasOpen) return;
      syncButtons();
      menu.hidden = false;
      trigger.setAttribute("aria-expanded", "true");
      openMenu = { trigger, menu };
      const firstItem = [...menu.querySelectorAll("button")].find((b) => !b.disabled);
      firstItem?.focus?.();
    };

    // Bind controls once.
    populateSourceSelect();
    byId("source")?.addEventListener("change", renderCommandList);
    byId("scope")?.addEventListener("change", renderTree);
    byId("add")?.addEventListener("click", addSelectedCommand);
    byId("remove")?.addEventListener("click", removeSelected);
    byId("up")?.addEventListener("click", () => moveSelected(-1));
    byId("down")?.addEventListener("click", () => moveSelected(1));
    byId("new-tab")?.addEventListener("click", addNewTab);
    byId("new-group")?.addEventListener("click", addNewGroup);
    byId("rename")?.addEventListener("click", renameSelected);
    byId("reset")?.addEventListener("click", (ev) => {
      ev.stopPropagation?.();
      togglePopupMenu("reset", "reset-menu");
    });
    byId("io")?.addEventListener("click", (ev) => {
      ev.stopPropagation?.();
      togglePopupMenu("io", "io-menu");
    });
    byId("reset-tab")?.addEventListener("click", resetSelectedTab);
    byId("reset-all")?.addEventListener("click", resetAll);
    byId("export")?.addEventListener("click", () => { exportFile(); });
    byId("import")?.addEventListener("click", () => {
      closePopupMenu();
      const input = byId("import-file");
      if (input) {
        input.value = "";
        input.click?.();
      }
    });
    byId("import-file")?.addEventListener("change", async (ev) => {
      const file = ev.target?.files?.[0];
      if (!file) return;
      if (typeof file.size === "number" && file.size > MAX_IMPORT_BYTES) {
        setStatus("사용자 지정 파일 크기가 상한(256 KB)을 초과했습니다");
        return;
      }
      try {
        const text = typeof file.text === "function" ? await file.text() : String(file.content || "");
        applyImportText(text);
      } catch {
        setStatus("사용자 지정 파일을 읽지 못했습니다");
      }
    });

    doc.addEventListener("click", (ev) => {
      if (!openMenu) return;
      if (openMenu.menu.contains?.(ev.target) || openMenu.trigger.contains?.(ev.target)) return;
      closePopupMenu();
    });
    doc.addEventListener("keydown", (ev) => {
      if (!openMenu) return;
      if (ev.key === "Escape") {
        ev.stopPropagation?.();
        const trigger = openMenu.trigger;
        closePopupMenu();
        trigger?.focus?.();
      }
    });

    return {
      load(rawCustom) {
        closePopupMenu();
        draftTabs = resolveRibbonState(moduleCode, rawCustom);
        expandedTabs = new Set(["home"]);
        expandedGroups = new Set();
        selectedNode = { kind: "tab", tabId: draftTabs[0]?.id || "home", groupId: "", cmdId: "" };
        setStatus("");
        const src = byId("source");
        if (src) {
          src.value = "popular";
          host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(src);
        }
        const scope = byId("scope");
        if (scope) {
          scope.value = "main";
          host.__CONSORSOFFICE_CUSTOM_SELECT__?.syncCustomSelect?.(scope);
        }
        renderCommandList();
        renderTree();
      },
      getCustomization() {
        return isDefaultTabs(moduleCode, draftTabs) ? null : serializeTabs(draftTabs);
      },
      exportJson() {
        return exportFile();
      },
      importJson(rawText) {
        return applyImportText(rawText);
      },
      closeMenus: closePopupMenu,
    };
  }

  host.__CONSORSOFFICE_RIBBON_CUSTOMIZER__ = Object.freeze({
    SCHEMA_VERSION,
    MAX_IMPORT_BYTES,
    MAX_CUSTOM_TABS,
    MAX_CUSTOM_GROUPS_PER_TAB,
    MAX_COMMANDS_PER_GROUP,
    SYMBOL_ICONS,
    getDefaultTree,
    getCommandCatalog,
    getCommandById,
    normalizeRibbonCustomization,
    resolveRibbonState,
    exportRibbonCustomizationJson,
    parseImportedRibbonCustomization,
    mount,
  });
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
