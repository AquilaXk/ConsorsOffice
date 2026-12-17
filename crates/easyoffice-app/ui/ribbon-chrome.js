// 참조 구현: jupyterlab/lumino (BSD 3-Clause License, Copyright (c) 2019-2023 Project Jupyter Contributors;
// Copyright (c) 2014-2017, PhosphorJS Contributors, see THIRD_PARTY_NOTICES.md),
// 커밋 6586ee6a167e39a2fb8e1e0a0056919fd0e65044, packages/widgets/src/tabbar.ts:38-45 (ARROW_KEYS)와
// 843-926 (_evtKeyDown의 탭 목록 키보드 이동: Tab 통과, 탭 1개 조기 반환, 초점 요소가 없을 때 현재 탭 기준,
// 좌우 순환·Home/End, tabindex 0/-1 이동과 focus). 가로 탭 줄과 실제 <button> 탭에 맞춰 Enter/Space 수동
// 활성화 가지는 뺐고(네이티브 버튼 클릭 사용), 화살표로 초점을 옮길 때 기존 탭 전환 동작을 유지한다.
(function (host) {
  "use strict";

  // 상단 리본 크롬 골격(2단계 1단계): 타이틀바 38 + 리본 탭 줄 32 + 리본 80 = 150.
  // DOC/SHEET/SLIDE만 같은 골격을 쓰고 탭 목록만 모듈별로 달라진다. 파일 탭은 5단계 백스테이지 전까지
  // 기존 파일 메뉴 드롭다운을 연다. 홈 탭은 기존 도구줄을 80pt 리본으로 재배치하고, 나머지 탭은
  // 기존 명령을 호출하는 리본 그룹을 보여 준다.

  const document = host.document;
  if (!document) return;

  const TABS = Object.freeze({
    DOC: [
      ["file", "파일"], ["home", "홈"], ["insert", "삽입"], ["layout", "레이아웃"], ["reference", "참조"],
      ["review", "검토"], ["view", "보기"], ["pen", "펜"], ["ai", "AI 도구"],
    ],
    SHEET: [
      ["file", "파일"], ["home", "홈"], ["insert", "삽입"], ["layout", "레이아웃"], ["formula", "수식"],
      ["data", "데이터"], ["review", "검토"], ["view", "보기"], ["pen", "펜"], ["ai", "AI 도구"],
    ],
    SLIDE: [
      ["file", "파일"], ["home", "홈"], ["insert", "삽입"], ["artspace", "아트 스페이스"], ["design", "디자인"],
      ["transition", "화면 전환"], ["animation", "애니메이션"], ["slideshow", "슬라이드 쇼"], ["review", "검토"],
      ["view", "보기"], ["pen", "펜"], ["ai", "AI 도구"],
    ],
  });

  const MODULE_FILE_ICON = { DOC: "file-doc", SHEET: "file-sheet", SLIDE: "file-slide" };
  const MODULE_NEW_KIND = { DOC: "DOC", SHEET: "SHEET", SLIDE: "SLIDE" };

  const cmd = (label, icon, target, options) => ({
    label,
    icon,
    target,
    dropdown: Boolean(options && options.dropdown),
  });
  const group = (label, items) => ({ label, items });

  // 기존 명령을 변형하지 않고 호출한다. 대상은 기존 도구줄 버튼이거나 메뉴 항목, 또는 명령 레지스트리의 ID다.
  const TOOLBAR = (attr, value) => `#icon-toolbar [${attr}="${value}"]`;
  const MENU = (cmdName) => `.md-item[data-studio-menu-cmd="${cmdName}"]`;
  const SHEET = (act) => `.md-item[data-sheet-act="${act}"]`;
  const SLIDE = (act) => `.md-item[data-slide-act="${act}"]`;
  const COMMAND = (id) => `command:${id}`;

  const TAB_GROUPS = {
    DOC: {
      insert: [
        group("페이지", [
          cmd("새 페이지", "file-plus", MENU("doc-mod-page-break")),
          cmd("페이지\n나누기", "file-doc", MENU("doc-mod-page-break")),
        ]),
        group("표", [
          cmd("표", "table", TOOLBAR("data-studio-cmd", "insert-table")),
          cmd("그림", "image", TOOLBAR("data-studio-cmd", "insert-image")),
          cmd("도형", "shape", TOOLBAR("data-studio-cmd", "insert-shape"), { dropdown: true }),
          cmd("차트", "chart-bar", MENU("insert-chart"), { dropdown: true }),
        ]),
        group("텍스트", [
          cmd("텍스트\n상자", "text-box", MENU("insert-textbox")),
          cmd("첫 문자\n장식", "pilcrow", MENU("insert-dropcap-options"), { dropdown: true }),
          cmd("날짜 및\n시간", "calendar", MENU("insert-datetime")),
          cmd("워터마크", "watermark", MENU("layout-watermark")),
        ]),
        group("링크", [
          cmd("하이퍼\n링크", "link", TOOLBAR("data-studio-cmd", "insert-link")),
          cmd("책갈피", "bookmark", MENU("insert-bookmark")),
        ]),
        group("머리글과 바닥글", [
          cmd("머리글", "header", TOOLBAR("data-studio-cmd", "mod-header")),
          cmd("바닥글", "footer", TOOLBAR("data-studio-cmd", "mod-footer")),
          cmd("페이지\n번호", "hash", MENU("mod-footer")),
        ]),
        group("기호", [
          cmd("수식", "equation", COMMAND("doc.insert-equation"), { dropdown: true }),
          cmd("수식\n갤러리", "equation", COMMAND("doc.equation-gallery")),
          cmd("기호", "symbols", TOOLBAR("data-studio-cmd", "mod-symbol"), { dropdown: true }),
        ]),
      ],
      layout: [
        group("페이지 설정", [
          cmd("여백", "fit-page", MENU("layout-margins"), { dropdown: true }),
          cmd("용지\n방향", "file-doc", MENU("layout-orientation"), { dropdown: true }),
          cmd("크기", "settings", MENU("layout-paper")),
          cmd("단", "columns-3", MENU("layout-columns"), { dropdown: true }),
          cmd("텍스트\n방향", "text-direction", COMMAND("doc.text-direction")),
          cmd("나누기", "file-plus", MENU("doc-mod-page-break"), { dropdown: true }),
          cmd("페이지\n설정", "settings", MENU("layout-paper")),
        ]),
        group("정렬", [
          cmd("텍스트\n줄 바꿈", "text-wrap", MENU("image-wrap-square"), { dropdown: true }),
          cmd("앞으로", "layers-front", MENU("doc-obj-forward"), { dropdown: true }),
          cmd("뒤로", "layers-back", MENU("doc-obj-backward"), { dropdown: true }),
          cmd("맞춤", "align-left", MENU("doc-obj-align-left"), { dropdown: true }),
          cmd("그룹", "layers-front", MENU("doc-obj-group"), { dropdown: true }),
          cmd("회전", "rotate-cw", MENU("image-rotate-right"), { dropdown: true }),
          cmd("선택 창", "sidebar", MENU("doc-obj-select-pane")),
        ]),
        group("줄 번호", [
          cmd("줄 번호", "list-ordered", MENU("layout-linenumbers"), { dropdown: true }),
        ]),
        group("단락", [
          cmd("단락…", "pilcrow", COMMAND("doc.paragraph-dialog")),
        ]),
      ],
      reference: [
        group("목차", [
          cmd("목차", "list-ordered", MENU("doc-mod-toc")),
          cmd("목차\n업데이트", "history", MENU("doc-mod-toc-update")),
        ]),
        group("각주", [
          cmd("각주", "footnote", TOOLBAR("data-studio-cmd", "mod-footnote")),
          cmd("미주", "endnote", TOOLBAR("data-studio-cmd", "mod-endnote")),
          cmd("각주\n표시", "eye", MENU("note-show")),
          cmd("이전\n각주", "chevron-left", MENU("note-prev-footnote")),
          cmd("다음\n각주", "chevron-right", MENU("note-next-footnote")),
        ]),
        group("캡션", [
          cmd("캡션\n삽입", "caption", MENU("insert-caption")),
        ]),
      ],
      review: [
        group("검토", [
          cmd("단어 수", "activity", MENU("review-stats")),
          cmd("변경 내용\n추적", "history", MENU("review-track")),
          cmd("수락", "check", MENU("review-accept")),
          cmd("거부", "close", MENU("review-reject")),
          cmd("이전", "chevron-left", MENU("review-prev")),
          cmd("다음", "chevron-right", MENU("review-next")),
        ]),
        group("메모", [
          cmd("새 메모", "message-square", MENU("review-comment")),
          cmd("삭제", "trash", MENU("comment-delete")),
          cmd("메모\n표시", "eye", MENU("comment-show")),
          cmd("이전", "chevron-left", MENU("comment-prev")),
          cmd("다음", "chevron-right", MENU("comment-next")),
        ]),
      ],
      view: [
        group("보기 모드", [
          cmd("인쇄\n모양", "view-print", "#btn-doc-view-print"),
          cmd("텍스트\n재정렬", "text-wrap", "eo-action:doc-reading"),
          cmd("여백없이\n보기", "fit-width", "eo-action:doc-reading"),
          cmd("읽기\n모드", "view-reading", MENU("view-reading")),
          cmd("발표\n모드", "view-slide-show", MENU("view-fullscreen")),
        ]),
        group("확대/축소", [
          cmd("확대/축소", "zoom-in", MENU("zoom-in"), { dropdown: true }),
          cmd("100%", "percent", MENU("view-zoom")),
          cmd("한\n페이지", "fit-page", MENU("zoom-fit-page")),
          cmd("두\n페이지", "file-doc", MENU("view-multipage")),
          cmd("페이지\n너비", "fit-width", MENU("zoom-fit-width")),
        ]),
        group("표시", [
          cmd("눈금선", "grid", "#btn-toggle-doc-grid"),
          cmd("편안하게\n화면보기", "view-reading", MENU("view-reading")),
        ]),
      ],
    },
    SHEET: {
      insert: [
        group("표", [
          cmd("피벗\n테이블", "table", MENU("sheet-mod-pivot")),
          cmd("표", "table", TOOLBAR("data-studio-cmd", "insert-table"), { dropdown: true }),
          cmd("그림", "image", SHEET("insert-picture")),
          cmd("도형", "shape", TOOLBAR("data-studio-cmd", "insert-shape"), { dropdown: true }),
        ]),
        group("삽입", [
          cmd("텍스트\n상자", "text-box", SHEET("insert-textbox")),
          cmd("하이퍼\n링크", "link", TOOLBAR("data-studio-cmd", "insert-link")),
          cmd("기호", "symbols", TOOLBAR("data-studio-cmd", "mod-symbol")),
        ]),
      ],
      layout: [
        group("페이지 설정", [
          cmd("여백", "fit-page", SHEET("page-setup")),
          cmd("용지\n방향", "file-doc", SHEET("page-setup")),
          cmd("크기", "settings", SHEET("page-setup")),
          cmd("인쇄\n영역", "fit-width", SHEET("print-area-set")),
          cmd("페이지\n설정", "settings", SHEET("page-setup")),
          cmd("머리글", "header", SHEET("page-setup")),
        ]),
        group("정렬", [
          cmd("앞으로", "layers-front", SHEET("obj-bring-forward"), { dropdown: true }),
          cmd("뒤로", "layers-back", SHEET("obj-send-backward"), { dropdown: true }),
          cmd("맞춤", "align-left", SHEET("obj-align-left"), { dropdown: true }),
          cmd("그룹", "layers-front", SHEET("obj-group"), { dropdown: true }),
          cmd("회전", "rotate-cw", SHEET("obj-rotate-right"), { dropdown: true }),
          cmd("선택 창", "sidebar", SHEET("arrange-select-pane")),
        ]),
        group("틀 고정", [
          cmd("첫 행\n고정", "grid", SHEET("freeze-first-row")),
          cmd("첫 열\n고정", "columns-3", SHEET("freeze-first-col")),
        ]),
      ],
      formula: [
        group("계산", [
          cmd("지금 계산", "percent", SHEET("calc-now")),
          cmd("시트 계산", "grid", SHEET("calc-sheet")),
        ]),
      ],
      data: [
        group("정렬 및 필터", [
          cmd("오름차순\n정렬", "arrow-up", "eo-action:sheet-sort-asc"),
          cmd("내림차순\n정렬", "arrow-down", "eo-action:sheet-sort-desc"),
          cmd("정렬", "list-ordered", MENU("data-sort")),
          cmd("필터", "filter", SHEET("filter-toggle")),
          cmd("지우기", "filter-clear", SHEET("filter-clear")),
          cmd("다시\n적용", "history", SHEET("filter-reapply")),
        ]),
        group("데이터 도구", [
          cmd("데이터\n유효성", "list-checks", MENU("data-validation")),
          cmd("그룹", "layers-front", SHEET("group")),
          cmd("그룹\n해제", "layers-back", SHEET("ungroup")),
          cmd("하위 수준\n표시", "file-plus", SHEET("show-detail")),
          cmd("하위 수준\n숨기기", "file-doc", SHEET("hide-detail")),
        ]),
      ],
      review: [
        group("검토", [
          cmd("통합 문서\n통계", "activity", SHEET("workbook-stats")),
          cmd("새 메모", "message-square", MENU("review-comment")),
          cmd("이전", "chevron-left", SHEET("comment-prev")),
          cmd("다음", "chevron-right", SHEET("comment-next")),
        ]),
      ],
      view: [
        group("보기 모드", [
          cmd("기본", "view-normal", "#btn-sheet-view-normal"),
          cmd("페이지 나누기\n미리 보기", "view-page-break", "#btn-sheet-view-page-break"),
          cmd("읽기\n모드", "view-reading", "eo-action:sheet-reading"),
          cmd("발표\n모드", "view-slide-show", "eo-action:sheet-present"),
        ]),
        group("확대/축소", [
          cmd("확대/축소", "zoom-in", MENU("zoom-in"), { dropdown: true }),
          cmd("100%", "percent", MENU("view-zoom")),
          cmd("선택 영역\n확대/축소", "zoom-in", SHEET("zoom-selection")),
          cmd("편안하게\n화면보기", "view-reading", "eo-action:sheet-comfort"),
        ]),
        group("틀 고정", [
          cmd("틀 고정", "grid", SHEET("freeze-first-row"), { dropdown: true }),
        ]),
      ],
    },
    SLIDE: {
      insert: [
        group("미디어", [
          cmd("비디오", "file-slide", SLIDE("insert-video")),
          cmd("오디오", "file-slide", SLIDE("insert-audio")),
        ]),
        group("표와 개체", [
          cmd("표", "table", TOOLBAR("data-studio-cmd", "insert-table"), { dropdown: true }),
          cmd("도형", "shape", TOOLBAR("data-studio-cmd", "insert-shape"), { dropdown: true }),
          cmd("그림", "image", SLIDE("insert-picture")),
          cmd("텍스트\n상자", "text-box", COMMAND("slide.insert-textbox")),
        ]),
        group("텍스트", [
          cmd("머리글 및\n바닥글", "header", SLIDE("header-footer"), { dropdown: true }),
          cmd("날짜 및\n시간", "calendar", SLIDE("header-footer")),
          cmd("슬라이드\n번호", "hash", SLIDE("header-footer")),
        ]),
        group("기호와 링크", [
          cmd("하이퍼\n링크", "link", TOOLBAR("data-studio-cmd", "insert-link")),
          cmd("실행", "cursor", SLIDE("action-dialog")),
          cmd("수식", "equation", SLIDE("insert-equation")),
          cmd("기호", "symbols", TOOLBAR("data-studio-cmd", "mod-symbol")),
        ]),
      ],
      design: [
        group("디자인", [
          cmd("슬라이드\n크기", "fit-window", SLIDE("slide-size")),
          cmd("배경 서식", "image", SLIDE("format-background")),
          cmd("색", "styles", SLIDE("color-scheme")),
          cmd("배경\n스타일", "image", SLIDE("theme-gallery")),
          cmd("효과", "styles", SLIDE("theme-gallery")),
        ]),
      ],
      transition: [
        group("화면 전환", [
          cmd("미리 보기", "view-slide-show", SLIDE("transition-preview")),
        ]),
      ],
      animation: [
        group("애니메이션", [
          cmd("미리 보기", "view-slide-show", SLIDE("anim-preview")),
          cmd("애니메이션\n추가", "plus", SLIDE("anim:entrance:fade")),
          cmd("옵션", "settings", SLIDE("anim-pane")),
          cmd("창", "sidebar", SLIDE("anim-pane")),
        ]),
      ],
      slideshow: [
        group("슬라이드 쇼", [
          cmd("처음부터", "view-slide-show", "#btn-slide-show"),
          cmd("현재\n슬라이드부터", "view-slide-show", "#btn-slide-show-current"),
          cmd("발표자\n도구", "view-slide-normal", MENU("slide-mod-presenter")),
          cmd("현재 슬라이드\n숨기기", "eye-off", SLIDE("hide-slide")),
          cmd("슬라이드 쇼\n설정", "settings", SLIDE("show-setup")),
          cmd("레이저\n포인터", "cursor", "#btn-slide-laser"),
        ]),
      ],
      review: [
        group("검토", [
          cmd("새 메모", "message-square", MENU("review-comment")),
          cmd("삭제", "trash", SLIDE("comment-delete")),
          cmd("메모 표시", "eye", SLIDE("comments-show")),
          cmd("이전", "chevron-left", SLIDE("comment-prev")),
          cmd("다음", "chevron-right", SLIDE("comment-next")),
        ]),
      ],
      view: [
        group("보기 모드", [
          cmd("기본", "view-slide-normal", SLIDE("view-normal")),
          cmd("개요\n모드", "list-ordered", SLIDE("view-outline")),
          cmd("여러\n슬라이드", "view-normal", SLIDE("view-sorter")),
          cmd("읽기\n모드", "view-reading", SLIDE("view-reading")),
        ]),
        group("확대/축소", [
          cmd("확대/축소", "zoom-in", MENU("zoom-in"), { dropdown: true }),
          cmd("100%", "percent", MENU("view-zoom")),
          cmd("창에\n맞춤", "fit-window", "#btn-slide-fit-window"),
        ]),
        group("마스터 보기", [
          cmd("슬라이드\n마스터", "styles", MENU("slide-mod-master")),
          cmd("유인물\n마스터", "file-doc", SLIDE("handout-master")),
          cmd("슬라이드\n노트 마스터", "file-doc", SLIDE("notes-master")),
          cmd("슬라이드\n노트", "sidebar", "eo-action:slide-notes"),
        ]),
      ],
    },
  };

  const GROUP_LABELS = Object.freeze({
    clipboard: "클립보드",
    marks: "보기 표시",
    style: "스타일",
    paragraph: "단락",
    insert: "삽입",
    header: "머리글과 바닥글",
    number: "표시 형식",
    align: "맞춤",
    font: "글꼴",
    calc: "계산",
    slide: "슬라이드",
    color: "색",
    spacing: "줄 간격",
    paraSpacing: "단락 간격",
    format: "서식",
    mode: "보기",
  });

  const DROPDOWN_TARGETS = [
    "#icon-toolbar .tb-paste",
    "#icon-toolbar [data-studio-cmd=\"insert-table\"]",
    "#icon-toolbar [data-studio-cmd=\"insert-shape\"]",
    "#icon-toolbar [data-studio-cmd=\"mod-symbol\"]",
    "#doc-style-bar #btn-stylebar-textcolor",
    "#doc-style-bar #btn-stylebar-highlight",
  ];

  let currentModule = null;
  let activeTab = "home";
  let bound = false;
  let renderedTab = null;

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function findTarget(selector) {
    if (!selector) return null;
    let nodes = [];
    try {
      nodes = [...document.querySelectorAll(selector)];
    } catch {
      return null;
    }
    return nodes.find((node) => !node.hidden && !node.closest("[hidden]")) || nodes[0] || null;
  }

  function targetUnavailable(target) {
    if (!target) return true;
    if (target.disabled) return true;
    if (target.getAttribute?.("aria-disabled") === "true") return true;
    if (target.hidden || target.closest?.("[hidden]")) return true;
    return false;
  }

  // A ribbon tooltip carries the same platform shortcut the menu item or toolbar button advertises (C09).
  function shortcutForTarget(selector) {
    if (!selector || String(selector).startsWith("eo-action:")) return "";
    const target = findTarget(selector);
    if (!target) return "";
    const menuShortcut = target.querySelector?.(".md-shortcut")?.textContent?.trim();
    if (menuShortcut) return menuShortcut;
    const title = target.getAttribute?.("title") || "";
    const match = /\(([^()]+)\)\s*$/.exec(title);
    return match && /(?:⌘|⇧|⌥|⌃|Ctrl|Alt|Shift|F\d|\+)/.test(match[1]) ? match[1] : "";
  }

  function ribbonEligible(module) {
    if (!Object.prototype.hasOwnProperty.call(TABS, module)) return false;
    const menuKind = host.__EASYOFFICE_MENU_KINDS__?.menuKindOf?.(module, document);
    return menuKind !== "PAGES" && menuKind !== "HWP";
  }

  function syncTitle() {
    const nameEl = document.getElementById("eo-titlebar-filename");
    if (!nameEl) return;
    const raw = String(document.title || "")
      .replace(/^●\s*/, "")
      .replace(/\s+—\s+ConsorsOffice\s*$/, "")
      .trim();
    const next = raw && raw !== "ConsorsOffice" ? raw : "제목 없음";
    if (nameEl.textContent !== next) nameEl.textContent = next;
  }

  function syncModuleIcon(module) {
    const hostEl = document.getElementById("eo-titlebar-file-icon");
    if (!hostEl) return;
    const icon = MODULE_FILE_ICON[module] || "file-doc";
    if (hostEl.dataset.icon === icon && hostEl.querySelector("svg")) return;
    const icons = host.__EASYOFFICE_ICONS__;
    if (icons?.setIcon) icons.setIcon(document, hostEl, icon);
  }

  function invokeQuick(kind) {
    const app = document.getElementById("app");
    const module = app?.dataset?.module || "DOC";
    const selectors = {
      open: '.md-item[data-file-open="true"]',
      save: '.md-item[data-studio-menu-cmd="studio-save"]',
      undo: '.md-item[data-studio-menu-cmd="studio-undo"]',
      redo: '.md-item[data-studio-menu-cmd="studio-redo"]',
      print: '.md-item[data-studio-menu-cmd="print"]',
    };
    let selector = selectors[kind];
    if (kind === "new") selector = `.md-item[data-window-new="${MODULE_NEW_KIND[module] || "DOC"}"]`;
    const target = selector ? findTarget(selector) : null;
    if (target && !targetUnavailable(target)) target.click();
  }

  function bindQuickButtons() {
    for (const btn of document.querySelectorAll("#eo-titlebar [data-eo-quick]")) {
      if (btn.dataset.eoBound === "true") continue;
      btn.dataset.eoBound = "true";
      btn.addEventListener("click", () => invokeQuick(btn.dataset.eoQuick));
    }
  }

  function buildTabs(module) {
    const list = document.getElementById("eo-ribbon-tabs");
    if (!list) return;
    while (list.firstChild) list.firstChild.remove();
    const tabs = TABS[module] || [];
    list.setAttribute("aria-label", `${module === "DOC" ? "문서" : module === "SHEET" ? "스프레드시트" : "프레젠테이션"} 리본 탭`);
    for (const [key, label] of tabs) {
      const btn = el("button", "eo-ribbon-tab", label);
      btn.type = "button";
      btn.setAttribute("role", "tab");
      btn.id = `eo-ribbon-tab-${module.toLowerCase()}-${key}`;
      btn.dataset.ribbonTab = key;
      btn.setAttribute("aria-selected", key === activeTab ? "true" : "false");
      btn.setAttribute("aria-controls", "eo-ribbon-tab-body");
      btn.tabIndex = key === activeTab ? 0 : -1;
      const mark = el("span", "eo-ribbon-tab-mark");
      mark.setAttribute("aria-hidden", "true");
      btn.appendChild(mark);
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        if (key === "file") openFileMenu();
        else selectTab(module, key);
      });
      list.appendChild(btn);
    }
  }

  function openFileMenu() {
    const backstage = host.__EASYOFFICE_FILE_BACKSTAGE__;
    if (backstage) {
      backstage.toggle();
      return;
    }
    const item = document.querySelector('.studio-menubar .menu-item[data-menu="file"]');
    const title = item?.querySelector(":scope > .menu-title");
    if (!item || !title) return;
    if (item.classList.contains("open")) {
      host.__EASYOFFICE_CLOSE_MENUS__?.(document);
      return;
    }
    title.click();
    const first = item.querySelector(".menu-dropdown .md-item, .menu-dropdown .md-sub");
    if (first?.focus) first.focus();
  }

  function selectTab(module, key, options) {
    if (!TABS[module]?.some(([name]) => name === key)) return;
    activeTab = key;
    const app = document.getElementById("app");
    if (app) app.dataset.eoRibbonTab = key;
    const list = document.getElementById("eo-ribbon-tabs");
    for (const tab of list?.querySelectorAll(".eo-ribbon-tab") || []) {
      const selected = tab.dataset.ribbonTab === key;
      tab.setAttribute("aria-selected", selected ? "true" : "false");
      tab.tabIndex = selected ? 0 : -1;
    }
    renderTabBody(module, key);
    host.__EASYOFFICE_RIBBON_HOME__?.apply?.(module, key);
    host.__EASYOFFICE_RIBBON_TABS__?.sync?.(module, key);
    if (options?.focusTab) list?.querySelector(`.eo-ribbon-tab[data-ribbon-tab="${key}"]`)?.focus?.();
  }

  function renderTabBody(module, key) {
    const body = document.getElementById("eo-ribbon-tab-body");
    if (!body) return;
    const signature = `${module}:${key}`;
    if (renderedTab !== signature) {
      const parked = document.getElementById("btn-slide-anim-painter");
      const slot = document.getElementById("eo-slide-anim-copy-slot");
      if (parked && slot && body.contains(parked)) slot.appendChild(parked);
      renderedTab = signature;
      while (body.firstChild) body.firstChild.remove();
      body.setAttribute("aria-labelledby", `eo-ribbon-tab-${module.toLowerCase()}-${key}`);
      const groups = TAB_GROUPS[module]?.[key] || [];
      for (const groupDef of groups) {
        const groupEl = el("div", "eo-ribbon-tab-group");
        groupEl.setAttribute("role", "group");
        groupEl.setAttribute("aria-label", groupDef.label);
        groupEl.title = groupDef.label;
        const row = el("div", "eo-ribbon-tab-group-row");
        for (const item of groupDef.items) {
          const btn = el("button", "eo-ribbon-btn");
          btn.type = "button";
          const ariaLabel = item.label.replace(/\s+/g, " ").trim();
          btn.setAttribute("aria-label", ariaLabel);
          const shortcut = shortcutForTarget(item.target);
          btn.title = shortcut ? `${ariaLabel} (${shortcut})` : ariaLabel;
          btn.dataset.eoRibbonTarget = item.target;
          btn.dataset.eoRibbonCommand = item.label;
          if (String(item.target || "").startsWith("command:")) btn.dataset.eoCommand = item.target.slice(8);
          const icon = el("span", "eo-ribbon-btn-icon");
          icon.dataset.icon = item.icon;
          icon.setAttribute("aria-hidden", "true");
          btn.appendChild(icon);
          const label = el("span", "eo-ribbon-btn-label", item.label);
          btn.appendChild(label);
          if (item.dropdown) {
            const caret = el("span", "eo-ribbon-btn-caret");
            caret.setAttribute("aria-hidden", "true");
            caret.appendChild(el("span", "eo-chevron"));
            btn.appendChild(caret);
          }
          btn.addEventListener("click", () => {
            const targetSelector = btn.dataset.eoRibbonTarget;
            if (String(targetSelector || "").startsWith("eo-action:")) {
              host.__EASYOFFICE_RIBBON_TABS__?.runAction?.(targetSelector.slice(10), btn);
              return;
            }
            if (String(targetSelector || "").startsWith("command:")) {
              host.__EASYOFFICE_COMMAND_REGISTRY__?.tryRun?.(targetSelector.slice(8), { button: btn });
              return;
            }
            const target = findTarget(targetSelector);
            if (!targetUnavailable(target)) target.click();
          });
          row.appendChild(btn);
        }
        groupEl.appendChild(row);
        const labelEl = el("span", "eo-ribbon-tab-group-label", groupDef.label);
        labelEl.setAttribute("aria-hidden", "true");
        groupEl.appendChild(labelEl);
        body.appendChild(groupEl);
      }
      host.__EASYOFFICE_RIBBON_HOME__?.decorateTab?.(module, key, body);
      host.__EASYOFFICE_RIBBON_TABS__?.decorateTab?.(module, key, body);
      host.__EASYOFFICE_ICONS__?.applyIcons?.(document, body);
    }
    const isHome = key === "home";
    body.hidden = isHome;
    if (isHome) syncRibbonCommands();
  }

  function syncRibbonCommands() {
    for (const btn of document.querySelectorAll("#eo-ribbon-tab-body .eo-ribbon-btn")) {
      const targetSelector = btn.dataset.eoRibbonTarget;
      if (String(targetSelector || "").startsWith("eo-action:")) continue;
      if (String(targetSelector || "").startsWith("command:")) {
        const disabled = !host.__EASYOFFICE_COMMAND_REGISTRY__?.has?.(targetSelector.slice(8));
        if (btn.disabled !== disabled) btn.disabled = disabled;
        continue;
      }
      const target = findTarget(targetSelector);
      const disabled = targetUnavailable(target);
      if (btn.disabled !== disabled) btn.disabled = disabled;
      if (target && target.getAttribute) {
        const pressed = target.getAttribute("aria-pressed") ?? target.getAttribute("aria-checked");
        if (pressed === "true" || pressed === "false") {
          if (btn.getAttribute("aria-pressed") !== pressed) btn.setAttribute("aria-pressed", pressed);
        }
      }
    }
    host.__EASYOFFICE_RIBBON_TABS__?.sync?.();
  }

  function setGroupLabel(container, label) {
    if (!container) return;
    container.setAttribute("role", "group");
    container.setAttribute("aria-label", label);
    if (!container.title) container.title = label;
  }

  function annotateGroups() {
    const iconBar = document.getElementById("icon-toolbar");
    if (iconBar) {
      for (const g of iconBar.querySelectorAll(".tb-group")) {
        let label = GROUP_LABELS.insert;
        if (g.querySelector('[data-studio-cmd="clip-cut"], [data-studio-cmd="clip-copy"], [data-studio-cmd="clip-paste"]')) label = GROUP_LABELS.clipboard;
        else if (g.querySelector("#btn-toggle-ctrl-marks, #btn-toggle-para-marks, #btn-toggle-doc-grid")) label = GROUP_LABELS.marks;
        else if (g.querySelector('[data-studio-cmd="home-style"]')) label = GROUP_LABELS.style;
        else if (g.querySelector('[data-studio-cmd="para-numbering"], [data-sheet-look="dialog-border"]')) label = GROUP_LABELS.paragraph;
        else if (g.querySelector('[data-studio-cmd="mod-header"]')) label = GROUP_LABELS.header;
        else if (g.querySelector('[data-sheet-numfmt]')) label = GROUP_LABELS.number;
        else if (g.querySelector('[data-sheet-look="align-left"]')) label = GROUP_LABELS.align;
        else if (g.querySelector('[data-sheet-look="font-size-up"], [data-sheet-act="format-painter"], [data-studio-cmd="format-painter"]')) label = GROUP_LABELS.font;
        else if (g.querySelector("#btn-sheet-autosum")) label = GROUP_LABELS.calc;
        setGroupLabel(g, label);
      }
    }
    const docBar = document.getElementById("doc-style-bar");
    if (docBar) {
      setGroupLabel(docBar.querySelector(".sb-field-grid"), GROUP_LABELS.font);
      setGroupLabel(docBar.querySelector(".sb-character-group"), GROUP_LABELS.font);
      setGroupLabel(docBar.querySelector(".sb-color-group"), GROUP_LABELS.color);
      setGroupLabel(docBar.querySelector(".sb-align-group"), GROUP_LABELS.align);
      setGroupLabel(docBar.querySelector(".sb-ls-group"), GROUP_LABELS.spacing);
      setGroupLabel(docBar.querySelector(".sb-spacing-group"), GROUP_LABELS.paraSpacing);
    }
    const slideBar = document.getElementById("slide-toolbar");
    if (slideBar) {
      const groups = [...slideBar.querySelectorAll(".tb-group")];
      groups.forEach((g, index) => {
        const label = g.querySelector('[data-studio-cmd^="clip-"]')
          ? GROUP_LABELS.clipboard
          : index === 0 ? GROUP_LABELS.format : index === 1 ? GROUP_LABELS.slide : GROUP_LABELS.mode;
        setGroupLabel(g, label);
      });
      setGroupLabel(slideBar.querySelector(".sb-field-grid"), GROUP_LABELS.slide);
    }
    const slideStyleBar = document.getElementById("slide-style-bar");
    if (slideStyleBar) {
      const groups = [...slideStyleBar.querySelectorAll(".sb-group")];
      for (const g of groups) {
        let label = GROUP_LABELS.font;
        if (g.querySelector('[data-icon="text-color"]')) label = GROUP_LABELS.color;
        else if (g.querySelector('[data-icon="align-left"]')) label = GROUP_LABELS.align;
        setGroupLabel(g, label);
      }
    }
  }

  function markDropdowns() {
    for (const selector of DROPDOWN_TARGETS) {
      for (const btn of document.querySelectorAll(selector)) {
        if (btn.querySelector(".eo-ribbon-caret")) continue;
        const caret = el("span", "eo-ribbon-caret");
        caret.setAttribute("aria-hidden", "true");
        caret.appendChild(el("span", "eo-chevron"));
        btn.appendChild(caret);
      }
    }
  }

  const TAB_NAV_KEYS = Object.freeze(["ArrowLeft", "ArrowRight", "Home", "End"]);

  function handleTabKeydown(ev, list, module) {
    if (ev.key === "Tab" || !TAB_NAV_KEYS.includes(ev.key)) return;
    const all = [...list.querySelectorAll(".eo-ribbon-tab")];
    if (all.length <= 1) return;
    ev.preventDefault?.();
    ev.stopPropagation?.();
    const current = ev.target?.closest?.(".eo-ribbon-tab") || document.activeElement;
    let focusedIndex = all.indexOf(current);
    if (focusedIndex === -1) {
      focusedIndex = all.findIndex((tab) => tab.getAttribute("aria-selected") === "true");
    }
    if (focusedIndex === -1) focusedIndex = 0;
    let nextFocused = null;
    if (ev.key === "ArrowRight") nextFocused = all[focusedIndex + 1] ?? all[0];
    else if (ev.key === "ArrowLeft") nextFocused = all[focusedIndex - 1] ?? all[all.length - 1];
    else if (ev.key === "Home") nextFocused = all[0];
    else if (ev.key === "End") nextFocused = all[all.length - 1];
    if (!nextFocused) return;
    all[focusedIndex]?.setAttribute("tabindex", "-1");
    nextFocused.setAttribute("tabindex", "0");
    nextFocused.focus?.();
    const nextTab = nextFocused.dataset?.ribbonTab;
    if (module && nextTab && nextTab !== "file") {
      selectTab(module, nextTab, { focusTab: true });
    }
  }

  function bindTabs() {
    const list = document.getElementById("eo-ribbon-tabs");
    if (!list || list.dataset.eoBound === "true") return;
    list.dataset.eoBound = "true";
    list.addEventListener("keydown", (ev) => handleTabKeydown(ev, list, currentModule));
  }

  function observeChrome() {
    if (bound) return;
    bound = true;
    const icons = host.__EASYOFFICE_ICONS__;
    icons?.applyIcons?.(document);
    bindQuickButtons();
    bindTabs();
    host.__EASYOFFICE_COMMAND_REGISTRY__?.onChange?.(() => syncRibbonCommands());
    // WebKit on macOS does not focus a button clicked with a pointer: move focus to the pressed ribbon control
    // before its click handler runs so a dialog opened from it returns focus to that control when it closes.
    document.addEventListener?.("click", (ev) => {
      const btn = ev.target?.closest?.("#eo-ribbon-tabs .eo-ribbon-tab, #eo-ribbon-tab-body button, #eo-titlebar button, #icon-toolbar button, #doc-style-bar button, #slide-toolbar button, #slide-style-bar button");
      if (btn && !btn.disabled) btn.focus?.();
    }, true);
    syncTitle();
    const titleEl = document.querySelector("title");
    if (typeof host.MutationObserver === "function" && titleEl) {
      new host.MutationObserver(syncTitle).observe(titleEl, { childList: true, characterData: true, subtree: true });
    }
    if (typeof host.MutationObserver === "function" && document.body) {
      let scheduled = false;
      const observer = new host.MutationObserver((records) => {
        // Status bar state changes (save-time visibility, view toggles) must not resync the ribbon while a ribbon
        // checkbox click is still before its change event, or syncDocOptions puts the old checked value back.
        if (Array.isArray(records) && records.length > 0 && records.every((rec) => rec.target?.closest?.("#status-bar"))) return;
        if (scheduled) return;
        scheduled = true;
        const schedule = typeof host.queueMicrotask === "function"
          ? (fn) => host.queueMicrotask(fn)
          : typeof host.Promise === "function"
            ? (fn) => host.Promise.resolve().then(fn)
            : (fn) => host.setTimeout(fn, 0);
        schedule(() => {
          scheduled = false;
          syncRibbonCommands();
        });
      });
      observer.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["disabled", "hidden", "aria-disabled", "aria-pressed"] });
    }
  }

  function apply(module) {
    observeChrome();
    const app = document.getElementById("app");
    if (!app) return;
    const eligible = ribbonEligible(module);
    const tabs = document.getElementById("eo-ribbon-tabs");
    const body = document.getElementById("eo-ribbon-tab-body");
    if (!eligible) {
      delete app.dataset.eoRibbonChrome;
      delete app.dataset.eoRibbonTab;
      if (tabs) tabs.hidden = true;
      if (body) body.hidden = true;
      const openFile = document.querySelector(".studio-menubar .menu-item.open");
      if (openFile) host.__EASYOFFICE_CLOSE_MENUS__?.(document);
      currentModule = null;
      host.__EASYOFFICE_RIBBON_HOME__?.apply?.(null, null);
      return;
    }
    const changed = currentModule !== module;
    currentModule = module;
    if (changed) activeTab = "home";
    app.dataset.eoRibbonChrome = "true";
    app.dataset.eoRibbonTab = activeTab;
    if (tabs) tabs.hidden = false;
    if (changed || !tabs?.querySelector(".eo-ribbon-tab")) buildTabs(module);
    syncModuleIcon(module);
    annotateGroups();
    markDropdowns();
    selectTab(module, activeTab);
    syncTitle();
  }

  host.__EASYOFFICE_RIBBON_CHROME__ = { apply, selectTab, TABS };
})(globalThis.__EASYOFFICE_HOST_ENV__ || globalThis);
