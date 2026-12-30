(function (host) {
  "use strict";

  // DOC 옵션 ▸ 리본 사용자 지정 데이터 모델·명령 카탈로그·트리 조작·가져오기/내보내기·바로 가기 키 매칭 (PD-1143).
  // Pure offline model with strict validation caps so corrupt storage or untrusted import files never mutate state.

  const EXPORT_SCHEMA = "consorsoffice.ribbon-customization.v1";
  const MAX_IMPORT_BYTES = 262144; // 256 KiB hard cap for untrusted customization JSON
  const MAX_CUSTOM_TABS = 24;
  const MAX_GROUPS_PER_TAB = 32;
  const MAX_CMDS_PER_GROUP = 48;
  const MAX_SHORTCUTS = 64;
  const MAX_LABEL_LEN = 64;
  const ICON_NAME_RE = /^[a-z0-9-]{1,40}$/;
  const ID_RE = /^[A-Za-z0-9_.:-]{1,80}$/;
  const KO_COLLATOR = new Intl.Collator("ko");

  const MENU = (cmd) => `.md-item[data-studio-menu-cmd="${cmd}"]`;
  const TOOLBAR = (cmd) => `#icon-toolbar [data-studio-cmd="${cmd}"]`;
  const CMD = (id) => `command:${id}`;
  const ACT = (id) => `eo-action:${id}`;

  // Built-in DOC command catalog wired 1:1 to real live DOC controls.
  const COMMAND_DEFS = Object.freeze([
    // File tab commands
    { id: "file.new", label: "새로 만들기", icon: "file-plus", target: '.md-item[data-window-new="DOC"]', cats: ["popular", "fileTab"] },
    { id: "file.open", label: "열기", icon: "folder-open", target: '.md-item[data-file-open="true"]', cats: ["popular", "fileTab"] },
    { id: "file.save", label: "저장", icon: "save", target: MENU("studio-save"), cats: ["popular", "fileTab"] },
    { id: "file.saveAs", label: "다른 이름으로 저장", icon: "save", target: MENU("studio-save-as"), cats: ["popular", "notInRibbon", "fileTab"] },
    { id: "file.print", label: "인쇄", icon: "printer", target: MENU("print"), cats: ["popular", "fileTab"] },
    { id: "file.printPreview", label: "인쇄 미리 보기", icon: "doc-view-print", target: MENU("print-preview"), cats: ["notInRibbon", "fileTab"] },
    { id: "file.export", label: "내보내기", icon: "file-plus", target: MENU("export-pdf"), cats: ["notInRibbon", "fileTab"] },
    { id: "file.encrypt", label: "암호로 암호화", icon: "opt-sym-lock", target: MENU("doc-encrypt"), cats: ["notInRibbon", "fileTab"] },
    { id: "file.props", label: "문서 속성", icon: "settings", target: MENU("doc-props"), cats: ["notInRibbon", "fileTab"] },
    { id: "file.inspect", label: "문서 검사", icon: "opt-trust-shield", target: MENU("layout-lint"), cats: ["notInRibbon", "fileTab"] },
    { id: "file.a11y", label: "접근성 검사", icon: "circle-alert", target: MENU("a11y-check"), cats: ["notInRibbon", "fileTab"] },
    { id: "file.options", label: "옵션", icon: "settings", target: MENU("doc-options"), cats: ["notInRibbon", "fileTab"] },

    // Home tab commands
    { id: "edit.undo", label: "실행 취소", icon: "undo", target: MENU("studio-undo"), cats: ["popular", "mainTabs"], tab: "home", group: "클립보드" },
    { id: "edit.redo", label: "다시 실행", icon: "redo", target: MENU("studio-redo"), cats: ["popular", "mainTabs"], tab: "home", group: "클립보드" },
    { id: "edit.cut", label: "잘라내기", icon: "cut", target: MENU("clip-cut"), cats: ["popular", "mainTabs"], tab: "home", group: "클립보드" },
    { id: "edit.copy", label: "복사", icon: "copy", target: MENU("clip-copy"), cats: ["popular", "mainTabs"], tab: "home", group: "클립보드" },
    { id: "edit.paste", label: "붙여넣기", icon: "paste", target: MENU("clip-paste"), cats: ["popular", "mainTabs"], tab: "home", group: "클립보드" },
    { id: "edit.pasteSpecial", label: "선택하여 붙여넣기", icon: "paste", target: MENU("clip-paste-special"), cats: ["notInRibbon", "mainTabs"], tab: "home", group: "클립보드" },
    { id: "edit.formatPainter", label: "서식복사", icon: "paintbrush", target: TOOLBAR("format-painter"), cats: ["popular", "mainTabs"], tab: "home", group: "클립보드" },
    { id: "font.bold", label: "굵게", icon: "bold", target: MENU("fmt-bold"), cats: ["popular", "mainTabs"], tab: "home", group: "글꼴" },
    { id: "font.italic", label: "기울임꼴", icon: "italic", target: MENU("fmt-italic"), cats: ["popular", "mainTabs"], tab: "home", group: "글꼴" },
    { id: "font.underline", label: "밑줄", icon: "underline", target: MENU("fmt-underline"), cats: ["popular", "mainTabs"], tab: "home", group: "글꼴" },
    { id: "font.strike", label: "취소선", icon: "strikethrough", target: MENU("fmt-strike"), cats: ["mainTabs"], tab: "home", group: "글꼴" },
    { id: "font.dialog", label: "글꼴 설정", icon: "text-color", target: MENU("fmt-font-dialog"), cats: ["notInRibbon", "mainTabs"], tab: "home", group: "글꼴" },
    { id: "font.clear", label: "모든 서식 지우기", icon: "paintbrush", target: MENU("fmt-clear"), cats: ["notInRibbon", "mainTabs"], tab: "home", group: "글꼴" },
    { id: "para.alignLeft", label: "왼쪽 맞춤", icon: "align-left", target: MENU("align-left"), cats: ["popular", "mainTabs"], tab: "home", group: "단락" },
    { id: "para.alignCenter", label: "가운데 맞춤", icon: "align-center", target: MENU("align-center"), cats: ["popular", "mainTabs"], tab: "home", group: "단락" },
    { id: "para.alignRight", label: "오른쪽 맞춤", icon: "align-right", target: MENU("align-right"), cats: ["popular", "mainTabs"], tab: "home", group: "단락" },
    { id: "para.alignJustify", label: "양쪽 맞춤", icon: "align-justify", target: MENU("align-justify"), cats: ["mainTabs"], tab: "home", group: "단락" },
    { id: "para.bullet", label: "글머리 기호", icon: "list-bullet", target: MENU("para-bullet"), cats: ["popular", "mainTabs"], tab: "home", group: "단락" },
    { id: "para.number", label: "번호 매기기", icon: "list-ordered", target: MENU("para-numbering"), cats: ["popular", "mainTabs"], tab: "home", group: "단락" },
    { id: "para.dialog", label: "단락", icon: "align-left", target: MENU("fmt-para-dialog"), cats: ["popular", "notInRibbon", "mainTabs"], tab: "home", group: "단락" },
    { id: "edit.find", label: "찾기", icon: "search", target: MENU("find"), cats: ["popular", "mainTabs"], tab: "home", group: "편집" },
    { id: "edit.replace", label: "바꾸기", icon: "search", target: MENU("replace"), cats: ["notInRibbon", "mainTabs"], tab: "home", group: "편집" },
    { id: "edit.selectAll", label: "모두 선택", icon: "check", target: MENU("select-all"), cats: ["notInRibbon", "mainTabs"], tab: "home", group: "편집" },
    { id: "edit.selectSimilar", label: "비슷한 서식의 텍스트 선택", icon: "filter", target: MENU("select-similar-format"), cats: ["notInRibbon", "mainTabs"], tab: "home", group: "편집" },

    // Insert tab commands
    { id: "insert.pageBreak", label: "페이지 나누기", icon: "layout-breaks", target: MENU("doc-mod-page-break"), cats: ["popular", "mainTabs"], tab: "insert", group: "페이지" },
    { id: "insert.table", label: "표", icon: "table", target: TOOLBAR("insert-table"), cats: ["popular", "mainTabs", "toolTabs"], tab: "insert", group: "표" },
    { id: "insert.image", label: "그림", icon: "image", target: TOOLBAR("insert-image"), cats: ["popular", "mainTabs", "toolTabs"], tab: "insert", group: "표" },
    { id: "insert.shape", label: "도형", icon: "shape", target: TOOLBAR("insert-shape"), cats: ["popular", "mainTabs"], tab: "insert", group: "표" },
    { id: "insert.chart", label: "차트", icon: "chart-bar", target: MENU("insert-chart"), cats: ["mainTabs"], tab: "insert", group: "표" },
    { id: "insert.link", label: "링크", icon: "link", target: TOOLBAR("insert-link"), cats: ["popular", "mainTabs"], tab: "insert", group: "링크" },
    { id: "insert.bookmark", label: "책갈피", icon: "bookmark", target: MENU("insert-bookmark"), cats: ["popular", "mainTabs"], tab: "insert", group: "링크" },
    { id: "insert.header", label: "머리글", icon: "header", target: TOOLBAR("mod-header"), cats: ["mainTabs", "toolTabs"], tab: "insert", group: "머리글 및 바닥글" },
    { id: "insert.footer", label: "바닥글", icon: "footer", target: TOOLBAR("mod-footer"), cats: ["mainTabs", "toolTabs"], tab: "insert", group: "머리글 및 바닥글" },
    { id: "insert.pageNum", label: "페이지 번호", icon: "hash", target: MENU("mod-footer"), cats: ["mainTabs", "toolTabs"], tab: "insert", group: "머리글 및 바닥글" },
    { id: "insert.textBox", label: "텍스트 상자", icon: "text-box", target: MENU("insert-textbox"), cats: ["popular", "mainTabs"], tab: "insert", group: "텍스트" },
    { id: "insert.dropCap", label: "단락의 첫 문자 장식", icon: "drop-cap", target: MENU("insert-dropcap-options"), cats: ["mainTabs"], tab: "insert", group: "텍스트" },
    { id: "insert.dateTime", label: "날짜 및 시간", icon: "datetime", target: MENU("insert-datetime"), cats: ["mainTabs"], tab: "insert", group: "텍스트" },
    { id: "insert.equation", label: "수식", icon: "equation", target: CMD("doc.insert-equation"), cats: ["mainTabs"], tab: "insert", group: "기호" },
    { id: "insert.symbol", label: "기호", icon: "symbols", target: TOOLBAR("mod-symbol"), cats: ["popular", "mainTabs"], tab: "insert", group: "기호" },

    // Design tab commands
    { id: "design.watermark", label: "워터마크", icon: "watermark", target: MENU("layout-watermark"), cats: ["mainTabs"], tab: "design", group: "페이지 배경" },
    { id: "design.pageColor", label: "페이지 색", icon: "fill-color", target: MENU("layout-page-color"), cats: ["mainTabs"], tab: "design", group: "페이지 배경" },
    { id: "design.pageBorder", label: "페이지 테두리", icon: "border-all", target: MENU("layout-page-border"), cats: ["mainTabs"], tab: "design", group: "페이지 배경" },

    // Layout tab commands
    { id: "layout.margins", label: "여백", icon: "layout-margins", target: MENU("layout-margins"), cats: ["popular", "mainTabs"], tab: "layout", group: "페이지 설정" },
    { id: "layout.orientation", label: "용지 방향", icon: "layout-orientation", target: MENU("layout-orientation"), cats: ["mainTabs"], tab: "layout", group: "페이지 설정" },
    { id: "layout.size", label: "크기", icon: "layout-size", target: MENU("layout-paper"), cats: ["mainTabs"], tab: "layout", group: "페이지 설정" },
    { id: "layout.columns", label: "단", icon: "layout-columns", target: MENU("layout-columns"), cats: ["mainTabs"], tab: "layout", group: "페이지 설정" },
    { id: "layout.lineNumbers", label: "줄 번호", icon: "layout-line-numbers", target: MENU("layout-linenumbers"), cats: ["mainTabs"], tab: "layout", group: "페이지 설정" },
    { id: "layout.selectPane", label: "선택 창", icon: "layout-select-pane", target: MENU("doc-obj-select-pane"), cats: ["mainTabs", "toolTabs"], tab: "layout", group: "정렬" },

    // Reference tab commands
    { id: "ref.toc", label: "목차", icon: "toc", target: MENU("doc-mod-toc"), cats: ["popular", "mainTabs"], tab: "reference", group: "목차" },
    { id: "ref.footnote", label: "각주 삽입", icon: "footnote-insert", target: TOOLBAR("mod-footnote"), cats: ["popular", "mainTabs"], tab: "reference", group: "각주" },
    { id: "ref.endnote", label: "미주 삽입", icon: "endnote-insert", target: TOOLBAR("mod-endnote"), cats: ["mainTabs"], tab: "reference", group: "미주" },
    { id: "ref.caption", label: "캡션 삽입", icon: "caption", target: MENU("insert-caption"), cats: ["mainTabs"], tab: "reference", group: "캡션" },

    // Review tab commands
    { id: "review.wordCount", label: "단어 수", icon: "word-count", target: MENU("review-stats"), cats: ["popular", "mainTabs"], tab: "review", group: "검토" },
    { id: "review.spellCheck", label: "맞춤법 및 문법 검사", icon: "spell-check", target: CMD("doc.spell-check"), cats: ["popular", "mainTabs"], tab: "review", group: "검토" },
    { id: "review.translate", label: "번역", icon: "translate", target: CMD("doc.translate"), cats: ["mainTabs"], tab: "review", group: "검토" },
    { id: "review.comment", label: "새 메모", icon: "new-note", target: MENU("review-comment"), cats: ["popular", "mainTabs"], tab: "review", group: "메모" },
    { id: "review.track", label: "변경 내용 추적", icon: "revision-track", target: MENU("review-track"), cats: ["popular", "mainTabs"], tab: "review", group: "변경 내용" },
    { id: "review.pane", label: "검토 창", icon: "doc-review-pane", target: MENU("doc-review-pane-toggle"), cats: ["mainTabs"], tab: "review", group: "변경 내용" },
    { id: "review.restrict", label: "편집 제한", icon: "doc-restrict-edit", target: MENU("doc-restrict-editing"), cats: ["mainTabs"], tab: "review", group: "보호" },

    // View tab commands
    { id: "view.print", label: "인쇄 모양", icon: "doc-view-print", target: "#btn-doc-view-print", cats: ["mainTabs"], tab: "view", group: "보기 모드" },
    { id: "view.reading", label: "읽기 모드", icon: "doc-reading", target: MENU("view-reading"), cats: ["mainTabs"], tab: "view", group: "보기 모드" },
    { id: "view.zoom", label: "확대/축소", icon: "doc-zoom", target: MENU("zoom-in"), cats: ["popular", "mainTabs"], tab: "view", group: "확대/축소" },
    { id: "view.ruler", label: "눈금자", icon: "doc-ruler", target: ACT("doc-ruler"), cats: ["mainTabs"], tab: "view", group: "표시" },
    { id: "view.grid", label: "눈금선", icon: "doc-grid", target: "#btn-toggle-doc-grid", cats: ["mainTabs"], tab: "view", group: "표시" },
    { id: "view.newWindow", label: "새 창", icon: "doc-window-new", target: MENU("view-new-window"), cats: ["mainTabs"], tab: "view", group: "창" },
    { id: "view.arrangeAll", label: "모두 정렬", icon: "doc-window-arrange", target: MENU("view-arrange-all"), cats: ["mainTabs"], tab: "view", group: "창" },
    { id: "view.split", label: "나누기", icon: "doc-window-split", target: MENU("view-doc-split"), cats: ["mainTabs"], tab: "view", group: "창" },

    // Pen & AI commands
    { id: "pen.highlighter", label: "형광펜", icon: "pen-highlighter", target: CMD("doc.pen.tool:highlighter"), cats: ["mainTabs"], tab: "pen", group: "펜 도구" },
    { id: "pen.felt", label: "펜", icon: "pen-felt", target: CMD("doc.pen.tool:felt"), cats: ["mainTabs"], tab: "pen", group: "펜 도구" },
    { id: "ai.translate", label: "AI 번역", icon: "translate", target: CMD("doc.translate"), cats: ["mainTabs"], tab: "ai", group: "AI 도구" },

    // Contextual tool tab commands
    { id: "tool.tableProps", label: "표 속성", icon: "table", target: MENU("table-properties"), cats: ["notInRibbon", "toolTabs"] },
    { id: "tool.imgRotate", label: "그림 회전", icon: "image", target: MENU("image-rotate-right"), cats: ["notInRibbon", "toolTabs"] },
  ]);

  const CMD_BY_ID = Object.freeze(Object.fromEntries(COMMAND_DEFS.map((c) => [c.id, c])));

  // Built-in DOC tabs and their official groups (mirroring ribbon-chrome.js + ribbon-home.js + ribbon-tabs.js + doc-identical.js).
  const BUILTIN_TAB_SPECS = Object.freeze([
    {
      id: "home",
      kind: "main",
      label: "홈",
      groups: [
        { key: "클립보드", cmds: ["edit.paste", "edit.cut", "edit.copy", "edit.formatPainter"] },
        { key: "글꼴", cmds: ["font.bold", "font.italic", "font.underline", "font.strike", "font.dialog", "font.clear"] },
        { key: "단락", cmds: ["para.bullet", "para.number", "para.alignLeft", "para.alignCenter", "para.alignRight", "para.alignJustify", "para.dialog"] },
        { key: "스타일", cmds: [] },
        { key: "편집", cmds: ["edit.find", "edit.replace", "edit.selectAll"] },
      ],
    },
    {
      id: "insert",
      kind: "main",
      label: "삽입",
      groups: [
        { key: "페이지", cmds: ["insert.pageBreak"] },
        { key: "표", cmds: ["insert.table", "insert.image", "insert.shape", "insert.chart"] },
        { key: "링크", cmds: ["insert.link", "insert.bookmark"] },
        { key: "머리글 및 바닥글", cmds: ["insert.header", "insert.footer", "insert.pageNum"] },
        { key: "텍스트", cmds: ["insert.textBox", "insert.dropCap", "insert.dateTime"] },
        { key: "기호", cmds: ["insert.equation", "insert.symbol"] },
        { key: "배경", cmds: ["design.watermark"] },
      ],
    },
    {
      id: "design",
      kind: "main",
      label: "디자인",
      groups: [
        { key: "문서 서식", cmds: [] },
        { key: "페이지 배경", cmds: ["design.watermark", "design.pageColor", "design.pageBorder"] },
      ],
    },
    {
      id: "layout",
      kind: "main",
      label: "레이아웃",
      groups: [
        { key: "페이지 설정", cmds: ["layout.margins", "layout.orientation", "layout.size", "layout.columns", "layout.lineNumbers"] },
        { key: "정렬", cmds: ["layout.selectPane"] },
      ],
    },
    {
      id: "reference",
      kind: "main",
      label: "참조",
      groups: [
        { key: "목차", cmds: ["ref.toc"] },
        { key: "각주 표시", cmds: [] },
        { key: "각주", cmds: ["ref.footnote"] },
        { key: "미주", cmds: ["ref.endnote"] },
        { key: "캡션", cmds: ["ref.caption"] },
      ],
    },
    {
      id: "review",
      kind: "main",
      label: "검토",
      groups: [
        { key: "검토", cmds: ["review.wordCount", "review.spellCheck", "review.translate"] },
        { key: "메모", cmds: ["review.comment"] },
        { key: "변경 내용", cmds: ["review.track", "review.pane"] },
        { key: "적용", cmds: [] },
        { key: "보호", cmds: ["review.restrict"] },
      ],
    },
    {
      id: "view",
      kind: "main",
      label: "보기",
      groups: [
        { key: "보기 모드", cmds: ["view.print", "view.reading"] },
        { key: "보기 표시", cmds: [] },
        { key: "확대/축소", cmds: ["view.zoom"] },
        { key: "표시", cmds: ["view.ruler", "view.grid"] },
        { key: "창", cmds: ["view.newWindow", "view.arrangeAll", "view.split"] },
      ],
    },
    {
      id: "pen",
      kind: "main",
      label: "펜",
      groups: [
        { key: "펜 도구", cmds: ["pen.highlighter", "pen.felt"] },
        { key: "잉크", cmds: [] },
        { key: "선택", cmds: [] },
      ],
    },
    {
      id: "ai",
      kind: "main",
      label: "AI 도구",
      groups: [
        { key: "AI 도구", cmds: ["ai.translate"] },
      ],
    },
    // Contextual tool tabs (shown under `도구 탭` / `모든 탭`)
    {
      id: "tool-table",
      kind: "tool",
      label: "표 도구",
      groups: [
        { key: "표", cmds: ["insert.table", "tool.tableProps"] },
      ],
    },
    {
      id: "tool-picture",
      kind: "tool",
      label: "그림 도구",
      groups: [
        { key: "그림", cmds: ["insert.image", "tool.imgRotate", "layout.selectPane"] },
      ],
    },
    {
      id: "tool-header-footer",
      kind: "tool",
      label: "머리글 및 바닥글 도구",
      groups: [
        { key: "머리글 및 바닥글", cmds: ["insert.header", "insert.footer", "insert.pageNum"] },
      ],
    },
  ]);

  const BUILTIN_TAB_MAP = Object.freeze(Object.fromEntries(BUILTIN_TAB_SPECS.map((t) => [t.id, t])));
  const MAIN_BUILTIN_IDS = Object.freeze(BUILTIN_TAB_SPECS.filter((t) => t.kind === "main").map((t) => t.id));

  // Curated 24 symbols for the Rename sub-dialog (`기호:`), mirroring reference symbol categories.
  const RENAME_SYMBOLS = Object.freeze([
    ["star", "별"],
    ["home", "홈"],
    ["bookmark", "책갈피"],
    ["opt-sym-pin", "고정"],
    ["opt-sym-lock", "잠금"],
    ["opt-sym-key", "열쇠"],
    ["opt-sym-bell", "알림"],
    ["opt-sym-flag", "깃발"],
    ["opt-trust-shield", "보안"],
    ["save", "저장"],
    ["file-plus", "새 파일"],
    ["folder-open", "폴더"],
    ["printer", "인쇄"],
    ["search", "검색"],
    ["pencil", "편집"],
    ["settings", "설정"],
    ["table", "표"],
    ["image", "그림"],
    ["link", "링크"],
    ["message-square", "메모"],
    ["circle-alert", "정보"],
    ["history", "기록"],
    ["filter", "필터"],
    ["check", "확인"],
  ]);

  function cleanLabel(v, fallback) {
    if (typeof v !== "string") return fallback;
    const s = v.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim();
    if (!s || [...s].length > MAX_LABEL_LEN) return fallback;
    return s;
  }

  function cleanIcon(v, fallback = "") {
    if (typeof v !== "string") return fallback;
    const s = v.trim();
    return ICON_NAME_RE.test(s) ? s : fallback;
  }

  function cleanId(v) {
    if (typeof v !== "string") return "";
    const s = v.trim();
    if (!ID_RE.test(s) || s === "__proto__" || s === "constructor" || s === "prototype") return "";
    return s;
  }

  function createDefaultBuiltinTab(spec) {
    return {
      id: spec.id,
      builtin: true,
      kind: spec.kind,
      label: spec.label,
      visible: true,
      groups: spec.groups.map((g) => ({
        id: `${spec.id}:${g.key}`,
        builtin: true,
        builtinKey: g.key,
        label: g.key,
        icon: "",
        commands: [],
      })),
    };
  }

  function createDefaultConfig() {
    return {
      tabs: BUILTIN_TAB_SPECS.map(createDefaultBuiltinTab),
    };
  }

  function cloneConfig(cfg) {
    const safe = normalizeConfig(cfg);
    return {
      tabs: safe.tabs.map((t) => ({
        id: t.id,
        builtin: t.builtin,
        kind: t.kind,
        label: t.label,
        visible: t.visible,
        groups: t.groups.map((g) => ({
          id: g.id,
          builtin: g.builtin,
          builtinKey: g.builtinKey,
          label: g.label,
          icon: g.icon,
          commands: g.commands.map((c) => ({ id: c.id, cmdId: c.cmdId, label: c.label, icon: c.icon })),
        })),
      })),
    };
  }

  function normalizeGroup(raw, tabSpec, seenGroupIds) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const isBuiltin = raw.builtin === true;
    if (isBuiltin) {
      if (!tabSpec) return null;
      const bKey = typeof raw.builtinKey === "string" ? raw.builtinKey : "";
      const specGroup = tabSpec.groups.find((g) => g.key === bKey);
      if (!specGroup) return null;
      const id = `${tabSpec.id}:${specGroup.key}`;
      if (seenGroupIds.has(id)) return null;
      seenGroupIds.add(id);
      return {
        id,
        builtin: true,
        builtinKey: specGroup.key,
        label: cleanLabel(raw.label, specGroup.key),
        icon: "",
        commands: [],
      };
    }
    const id = cleanId(raw.id);
    if (!id || seenGroupIds.has(id)) return null;
    seenGroupIds.add(id);
    const cmds = [];
    const seenCmdEntryIds = new Set();
    if (Array.isArray(raw.commands)) {
      for (const rc of raw.commands) {
        if (cmds.length >= MAX_CMDS_PER_GROUP) break;
        if (!rc || typeof rc !== "object" || Array.isArray(rc)) continue;
        const cmdId = typeof rc.cmdId === "string" ? rc.cmdId : "";
        const def = CMD_BY_ID[cmdId];
        if (!def) continue;
        const entryId = cleanId(rc.id) || `${id}:cmd:${cmds.length + 1}`;
        if (seenCmdEntryIds.has(entryId)) continue;
        seenCmdEntryIds.add(entryId);
        cmds.push({
          id: entryId,
          cmdId,
          label: cleanLabel(rc.label, def.label),
          icon: cleanIcon(rc.icon, def.icon),
        });
      }
    }
    return {
      id,
      builtin: false,
      builtinKey: "",
      label: cleanLabel(raw.label, "새 그룹"),
      icon: cleanIcon(raw.icon, ""),
      commands: cmds,
    };
  }

  function normalizeConfig(raw, legacyOrder, legacyHidden) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw) || !Array.isArray(raw.tabs)) {
      const def = createDefaultConfig();
      const hiddenSet = new Set(Array.isArray(legacyHidden) ? legacyHidden : []);
      for (const t of def.tabs) {
        if (t.kind === "main" && hiddenSet.has(t.id)) t.visible = false;
      }
      if (Array.isArray(legacyOrder) && legacyOrder.length > 0) {
        const byId = new Map(def.tabs.map((t) => [t.id, t]));
        const ordered = [];
        const used = new Set();
        for (const k of legacyOrder) {
          if (typeof k === "string" && byId.has(k) && !used.has(k)) {
            ordered.push(byId.get(k));
            used.add(k);
          }
        }
        for (const t of def.tabs) {
          if (!used.has(t.id)) ordered.push(t);
        }
        def.tabs = ordered;
      }
      return def;
    }

    const tabs = [];
    const seenTabIds = new Set();
    let customTabCount = 0;

    for (const rt of raw.tabs) {
      if (!rt || typeof rt !== "object" || Array.isArray(rt)) continue;
      const isBuiltin = rt.builtin === true;
      if (isBuiltin) {
        const id = typeof rt.id === "string" ? rt.id : "";
        const spec = BUILTIN_TAB_MAP[id];
        if (!spec || seenTabIds.has(id)) continue;
        seenTabIds.add(id);
        const groups = [];
        const seenGroupIds = new Set();
        if (Array.isArray(rt.groups)) {
          for (const rg of rt.groups) {
            if (groups.length >= MAX_GROUPS_PER_TAB) break;
            const norm = normalizeGroup(rg, spec, seenGroupIds);
            if (norm) groups.push(norm);
          }
        } else {
          for (const sg of spec.groups) {
            groups.push({ id: `${spec.id}:${sg.key}`, builtin: true, builtinKey: sg.key, label: sg.key, icon: "", commands: [] });
          }
        }
        tabs.push({
          id: spec.id,
          builtin: true,
          kind: spec.kind,
          label: cleanLabel(rt.label, spec.label),
          visible: rt.visible !== false,
          groups,
        });
      } else {
        if (customTabCount >= MAX_CUSTOM_TABS) continue;
        const id = cleanId(rt.id);
        if (!id || seenTabIds.has(id) || BUILTIN_TAB_MAP[id]) continue;
        seenTabIds.add(id);
        customTabCount += 1;
        const groups = [];
        const seenGroupIds = new Set();
        if (Array.isArray(rt.groups)) {
          for (const rg of rt.groups) {
            if (groups.length >= MAX_GROUPS_PER_TAB) break;
            const norm = normalizeGroup({ ...rg, builtin: false }, null, seenGroupIds);
            if (norm) groups.push(norm);
          }
        }
        tabs.push({
          id,
          builtin: false,
          kind: "main",
          label: cleanLabel(rt.label, "새 탭"),
          visible: rt.visible !== false,
          groups,
        });
      }
    }

    // Ensure every built-in tab exists even if an older save lacked newly added tabs.
    for (const spec of BUILTIN_TAB_SPECS) {
      if (!seenTabIds.has(spec.id)) {
        tabs.push(createDefaultBuiltinTab(spec));
      }
    }
    return { tabs };
  }

  function deriveHiddenTabs(cfg) {
    return (cfg?.tabs || []).filter((t) => t.kind === "main" && t.visible === false).map((t) => t.id);
  }

  function deriveTabOrder(cfg) {
    return (cfg?.tabs || []).filter((t) => t.kind === "main").map((t) => t.id);
  }

  function builtinGroupCommands(tabId, builtinKey) {
    const spec = BUILTIN_TAB_MAP[tabId];
    const g = spec?.groups.find((item) => item.key === builtinKey);
    return (g?.cmds || []).map((id) => CMD_BY_ID[id]).filter(Boolean);
  }

  function filterCommands(filterKey, ribbonCfg) {
    const list = [];
    if (filterKey === "all") {
      for (const c of COMMAND_DEFS) list.push(c);
    } else if (filterKey === "allTabs") {
      for (const c of COMMAND_DEFS) {
        if (c.cats.includes("mainTabs") || c.cats.includes("toolTabs") || c.cats.includes("fileTab")) list.push(c);
      }
    } else if (filterKey === "custom") {
      const seen = new Set();
      for (const t of ribbonCfg?.tabs || []) {
        for (const g of t.groups || []) {
          if (g.builtin) continue;
          for (const entry of g.commands || []) {
            if (seen.has(entry.cmdId)) continue;
            const def = CMD_BY_ID[entry.cmdId];
            if (def) {
              seen.add(entry.cmdId);
              list.push({ ...def, label: entry.label || def.label, icon: entry.icon || def.icon });
            }
          }
        }
      }
    } else {
      for (const c of COMMAND_DEFS) {
        if (c.cats.includes(filterKey)) list.push(c);
      }
    }
    return list.sort((a, b) => KO_COLLATOR.compare(a.label, b.label));
  }

  // Shortcut normalization & strict validation (`Ctrl+Alt+K`, `Ctrl+Shift+M`, `Alt+Shift+D`, `F2`..`F12`).
  const FUNCTION_KEY_RE = /^F(?:[2-9]|1[0-2])$/;
  const SIMPLE_KEY_RE = /^[A-Z0-9]$/;
  const SHORTCUT_RE = /^(?:(?:Ctrl|Alt|Shift)\+){1,3}(?:[A-Z0-9]|F(?:[2-9]|1[0-2]))$|^F(?:[2-9]|1[0-2])$/;

  function normalizeShortcutString(raw) {
    if (typeof raw !== "string") return "";
    const parts = raw.trim().split("+").map((p) => p.trim()).filter(Boolean);
    if (parts.length === 0 || parts.length > 4) return "";
    const mods = new Set();
    let key = "";
    for (const part of parts) {
      const lower = part.toLowerCase();
      if (lower === "ctrl" || lower === "control" || lower === "meta" || lower === "cmd") mods.add("Ctrl");
      else if (lower === "alt" || lower === "option") mods.add("Alt");
      else if (lower === "shift") mods.add("Shift");
      else if (!key) key = part.toUpperCase();
      else return "";
    }
    if (!key) return "";
    const isFn = FUNCTION_KEY_RE.test(key);
    if (!isFn && !SIMPLE_KEY_RE.test(key)) return "";
    // Plain Shift+<letter/digit> or bare letter/digit is refused so normal typing is never hijacked.
    if (!isFn && !mods.has("Ctrl") && !mods.has("Alt")) return "";
    const ordered = [];
    if (mods.has("Ctrl")) ordered.push("Ctrl");
    if (mods.has("Alt")) ordered.push("Alt");
    if (mods.has("Shift")) ordered.push("Shift");
    ordered.push(key);
    const out = ordered.join("+");
    return SHORTCUT_RE.test(out) ? out : "";
  }

  function formatShortcutEvent(ev) {
    if (!ev || typeof ev.key !== "string") return "";
    const k = ev.key;
    if (k === "Control" || k === "Shift" || k === "Alt" || k === "Meta" || k === "Tab" || k === "Escape" || k === "Enter" || k === " ") return "";
    const parts = [];
    if (ev.ctrlKey || ev.metaKey) parts.push("Ctrl");
    if (ev.altKey) parts.push("Alt");
    if (ev.shiftKey) parts.push("Shift");
    const upper = k.length === 1 ? k.toUpperCase() : k.toUpperCase();
    parts.push(upper);
    return normalizeShortcutString(parts.join("+"));
  }

  function cleanShortcuts(raw) {
    const out = {};
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
    let count = 0;
    for (const [cmdId, combo] of Object.entries(raw)) {
      if (count >= MAX_SHORTCUTS) break;
      if (!CMD_BY_ID[cmdId]) continue;
      const norm = normalizeShortcutString(combo);
      if (!norm) continue;
      // Ensure one shortcut maps to at most one command (last valid wins without duplicate collision).
      for (const [existingCmd, existingCombo] of Object.entries(out)) {
        if (existingCombo === norm) delete out[existingCmd];
      }
      out[cmdId] = norm;
      count += 1;
    }
    return out;
  }

  function cleanQuickLabels(raw) {
    const out = {};
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
    let count = 0;
    for (const [key, value] of Object.entries(raw)) {
      if (count >= 64) break;
      if (typeof key !== "string" || !ID_RE.test(key) || key === "separator") continue;
      const label = cleanLabel(value, "");
      if (!label) continue;
      out[key] = label;
      count += 1;
    }
    return out;
  }

  function exportPayload(ribbonCfg, quickCommands, showQuickToolbar, customShortcuts, quickExtras) {
    const extras = quickExtras && typeof quickExtras === "object" ? quickExtras : {};
    return JSON.stringify(
      {
        schema: EXPORT_SCHEMA,
        version: 1,
        ribbon: cloneConfig(ribbonCfg),
        quickCommands: Array.isArray(quickCommands) ? [...quickCommands] : [],
        showQuickToolbar: showQuickToolbar !== false,
        quickToolbarPosition: extras.quickToolbarPosition === "below" ? "below" : "above",
        quickShowLabels: extras.quickShowLabels === true,
        quickLabels: cleanQuickLabels(extras.quickLabels),
        customShortcuts: cleanShortcuts(customShortcuts),
      },
      null,
      2,
    );
  }

  function parseImportPayload(rawText) {
    if (typeof rawText !== "string") return { ok: false, error: "사용자 지정 파일 형식이 올바르지 않습니다" };
    if (rawText.length === 0 || rawText.length > MAX_IMPORT_BYTES) {
      return { ok: false, error: "사용자 지정 파일 크기가 허용 범위를 초과했습니다" };
    }
    // Reject prototype-pollution keys before parsing.
    if (/"(?:__proto__|constructor|prototype)"\s*:/.test(rawText)) {
      return { ok: false, error: "사용자 지정 파일 형식이 올바르지 않습니다" };
    }
    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return { ok: false, error: "사용자 지정 파일을 읽을 수 없습니다" };
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, error: "사용자 지정 파일 형식이 올바르지 않습니다" };
    }
    if (parsed.schema !== EXPORT_SCHEMA || parsed.version !== 1) {
      return { ok: false, error: "지원하지 않는 사용자 지정 파일 형식입니다" };
    }
    if (!parsed.ribbon || typeof parsed.ribbon !== "object" || !Array.isArray(parsed.ribbon.tabs)) {
      return { ok: false, error: "리본 구성 데이터가 올바르지 않습니다" };
    }
    const customTabCount = parsed.ribbon.tabs.filter((t) => t && t.builtin !== true).length;
    if (customTabCount > MAX_CUSTOM_TABS) {
      return { ok: false, error: "사용자 지정 탭 수가 상한을 초과했습니다" };
    }
    for (const t of parsed.ribbon.tabs) {
      if (t && Array.isArray(t.groups) && t.groups.length > MAX_GROUPS_PER_TAB) {
        return { ok: false, error: "사용자 지정 그룹 수가 상한을 초과했습니다" };
      }
      for (const g of t?.groups || []) {
        if (g && Array.isArray(g.commands) && g.commands.length > MAX_CMDS_PER_GROUP) {
          return { ok: false, error: "사용자 지정 명령 수가 상한을 초과했습니다" };
        }
      }
    }
    return {
      ok: true,
      ribbon: normalizeConfig(parsed.ribbon),
      quickCommands: Array.isArray(parsed.quickCommands) ? parsed.quickCommands.filter((k) => typeof k === "string") : null,
      showQuickToolbar: typeof parsed.showQuickToolbar === "boolean" ? parsed.showQuickToolbar : null,
      quickToolbarPosition: parsed.quickToolbarPosition === "below" || parsed.quickToolbarPosition === "above" ? parsed.quickToolbarPosition : null,
      quickShowLabels: typeof parsed.quickShowLabels === "boolean" ? parsed.quickShowLabels : null,
      quickLabels: parsed.quickLabels && typeof parsed.quickLabels === "object" && !Array.isArray(parsed.quickLabels)
        ? cleanQuickLabels(parsed.quickLabels)
        : null,
      customShortcuts: cleanShortcuts(parsed.customShortcuts),
    };
  }

  function invokeCommand(doc, targetHost, cmdId) {
    const def = CMD_BY_ID[cmdId];
    if (!def || !doc) return false;
    const selector = def.target;
    if (!selector) return false;
    if (selector.startsWith("command:")) {
      return Boolean(targetHost?.__CONSORSOFFICE_COMMAND_REGISTRY__?.tryRun?.(selector.slice(8), {}));
    }
    if (selector.startsWith("eo-action:")) {
      targetHost?.__CONSORSOFFICE_RIBBON_TABS__?.runAction?.(selector.slice(10), null);
      return true;
    }
    let nodes = [];
    try {
      nodes = [...doc.querySelectorAll(selector)];
    } catch {
      return false;
    }
    const node = nodes.find((n) => !n.hidden && !n.closest?.("[hidden]")) || nodes[0] || null;
    if (!node || node.disabled || node.getAttribute?.("aria-disabled") === "true") return false;
    node.click?.();
    return true;
  }

  host.__CONSORSOFFICE_DOC_RIBBON_CUSTOM__ = Object.freeze({
    EXPORT_SCHEMA,
    MAX_IMPORT_BYTES,
    MAX_CUSTOM_TABS,
    MAX_GROUPS_PER_TAB,
    MAX_CMDS_PER_GROUP,
    MAX_SHORTCUTS,
    COMMANDS: COMMAND_DEFS,
    CMD_BY_ID,
    BUILTIN_TAB_SPECS,
    BUILTIN_TAB_MAP,
    MAIN_BUILTIN_IDS,
    RENAME_SYMBOLS,
    cleanLabel,
    cleanIcon,
    createDefaultBuiltinTab,
    createDefaultConfig,
    cloneConfig,
    normalizeConfig,
    deriveHiddenTabs,
    deriveTabOrder,
    builtinGroupCommands,
    filterCommands,
    normalizeShortcutString,
    formatShortcutEvent,
    cleanShortcuts,
    exportPayload,
    parseImportPayload,
    invokeCommand,
  });
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
