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
      ["file", "파일"], ["home", "홈"], ["insert", "삽입"], ["design", "디자인"], ["layout", "레이아웃"], ["reference", "참조"],
      ["review", "검토"], ["view", "보기"], ["pen", "펜"], ["ai", "AI 도구"],
    ],
    PAGES: [
      ["file", "파일"], ["home", "홈"], ["insert", "삽입"], ["design", "디자인"], ["layout", "레이아웃"], ["reference", "참조"],
      ["review", "검토"], ["view", "보기"], ["pen", "펜"], ["ai", "AI 도구"],
    ],
    SHEET: [
      ["file", "파일"], ["home", "홈"], ["insert", "삽입"], ["layout", "페이지 레이아웃"], ["formula", "수식"],
      ["data", "데이터"], ["review", "검토"], ["view", "보기"], ["pen", "펜"], ["ai", "AI 도구"],
    ],
    SLIDE: [
      ["file", "파일"], ["home", "홈"], ["insert", "삽입"], ["artspace", "아트 스페이스"], ["design", "디자인"],
      ["transition", "전환"], ["animation", "애니메이션"], ["slideshow", "슬라이드 쇼"], ["review", "검토"],
      ["view", "보기"], ["pen", "펜"], ["ai", "AI 도구"],
    ],
  });

  const MODULE_FILE_ICON = { DOC: "file-doc", PAGES: "file-pages", SHEET: "file-sheet", SLIDE: "file-slide" };
  const MODULE_NEW_KIND = { DOC: "DOC", PAGES: "PAGES", SHEET: "SHEET", SLIDE: "SLIDE" };

  const cmd = (label, icon, target, options) => ({
    label,
    icon,
    target,
    dropdown: Boolean(options && options.dropdown),
    needs: (options && options.needs) || "",
    dropdownCommand: (options && options.dropdownCommand) || "",
  });
  const group = (label, items) => ({ label, items });
  const stack = (items) => ({ stack: items });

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
          cmd("새 페이지", "new-page", MENU("doc-mod-page-break")),
          cmd("페이지\n나누기", "layout-breaks", MENU("doc-mod-page-break")),
        ]),
        group("표", [
          cmd("표", "table", TOOLBAR("data-studio-cmd", "insert-table"), { dropdown: true }),
          cmd("그림", "image", TOOLBAR("data-studio-cmd", "insert-image"), { dropdown: true }),
          cmd("클립아트", "clipart", COMMAND("doc.clipart-gallery")),
          cmd("도형", "shape", TOOLBAR("data-studio-cmd", "insert-shape"), { dropdown: true }),
          cmd("차트", "chart-bar", MENU("insert-chart"), { dropdown: true }),
        ]),
        group("링크", [
          cmd("링크", "link", TOOLBAR("data-studio-cmd", "insert-link")),
          cmd("책갈피", "bookmark", MENU("insert-bookmark")),
        ]),
        group("머리글 및 바닥글", [
          cmd("머리글", "header", TOOLBAR("data-studio-cmd", "mod-header"), { dropdown: true }),
          cmd("바닥글", "footer", TOOLBAR("data-studio-cmd", "mod-footer"), { dropdown: true }),
          cmd("페이지\n번호", "hash", MENU("mod-footer"), { dropdown: true }),
        ]),
        group("텍스트", [
          cmd("텍스트\n상자", "text-box", MENU("insert-textbox"), { dropdown: true }),
          cmd("단락의 첫\n문자 장식", "drop-cap", MENU("insert-dropcap-options"), { dropdown: true, needs: "doc-paragraph-text" }),
          cmd("날짜 및\n시간", "datetime", MENU("insert-datetime"), { dropdown: true }),
        ]),
        group("기호", [
          cmd("수식", "equation", COMMAND("doc.insert-equation"), { dropdown: true, dropdownCommand: "doc.equation-gallery" }),
          cmd("기호", "symbols", TOOLBAR("data-studio-cmd", "mod-symbol"), { dropdown: true }),
        ]),
        group("배경", [
          cmd("워터마크", "watermark", MENU("layout-watermark"), { dropdown: true }),
        ]),
      ],
      design: [
        group("페이지 배경", [
          cmd("워터마크", "watermark", MENU("layout-watermark"), { dropdown: true }),
          cmd("페이지 색", "fill-color", MENU("layout-page-color")),
          cmd("페이지 테두리", "border-all", MENU("layout-page-border")),
        ]),
      ],
      layout: [
        group("페이지 설정", [
          cmd("여백", "layout-margins", MENU("layout-margins"), { dropdown: true }),
          cmd("용지\n방향", "layout-orientation", MENU("layout-orientation"), { dropdown: true }),
          cmd("크기", "layout-size", MENU("layout-paper"), { dropdown: true }),
          cmd("단", "layout-columns", MENU("layout-columns"), { dropdown: true }),
          cmd("텍스트\n방향", "text-direction", COMMAND("doc.text-direction"), { dropdown: true }),
          cmd("나누기", "layout-breaks", MENU("doc-mod-page-break"), { dropdown: true }),
          cmd("줄 번호", "layout-line-numbers", MENU("layout-linenumbers"), { dropdown: true }),
          cmd("페이지\n설정", "layout-page-setup", MENU("layout-paper")),
          cmd("레이아웃\n설정", "layout-settings", COMMAND("doc.layout-settings")),
        ]),
        group("정렬", [
          cmd("위치", "layout-position", COMMAND("doc.position"), { dropdown: true, needs: "doc-object" }),
          cmd("텍스트\n줄 바꿈", "layout-wrap", MENU("image-wrap-square"), { dropdown: true, needs: "doc-object" }),
          cmd("앞으로\n가져오기", "layout-forward", MENU("doc-obj-forward"), { dropdown: true, needs: "doc-object" }),
          cmd("뒤로\n보내기", "layout-backward", MENU("doc-obj-backward"), { dropdown: true, needs: "doc-object" }),
          cmd("맞춤", "layout-align", MENU("doc-obj-align-left"), { dropdown: true }),
          cmd("그룹", "layout-group", MENU("doc-obj-group"), { dropdown: true, needs: "doc-object" }),
          cmd("회전", "layout-rotate", MENU("image-rotate-right"), { dropdown: true, needs: "doc-object" }),
          cmd("선택 창", "layout-select-pane", MENU("doc-obj-select-pane")),
        ]),
      ],
      reference: [
        group("목차", [
          cmd("목차", "toc", MENU("doc-mod-toc"), { dropdown: true }),
          cmd("목차\n업데이트", "toc-update", MENU("doc-mod-toc-update"), { needs: "doc-toc" }),
        ]),
        group("각주 표시", [
          cmd("각주\n표시", "footnote", MENU("note-show"), { dropdown: true }),
          cmd("미주\n표시", "endnote", MENU("note-show"), { dropdown: true }),
        ]),
        group("각주", [
          cmd("각주\n삽입", "footnote-insert", TOOLBAR("data-studio-cmd", "mod-footnote")),
          cmd("이전\n각주", "chevron-left", MENU("note-prev-footnote"), { needs: "doc-footnote" }),
          cmd("다음\n각주", "chevron-right", MENU("note-next-footnote"), { needs: "doc-footnote" }),
        ]),
        group("미주", [
          cmd("미주\n삽입", "endnote-insert", TOOLBAR("data-studio-cmd", "mod-endnote")),
          cmd("이전\n미주", "chevron-left", MENU("note-prev-endnote"), { needs: "doc-endnote" }),
          cmd("다음\n미주", "chevron-right", MENU("note-next-endnote"), { needs: "doc-endnote" }),
        ]),
        group("캡션", [
          cmd("캡션\n삽입", "caption", MENU("insert-caption")),
        ]),
      ],
      review: [
        group("검토", [
          cmd("단어 수", "word-count", MENU("review-stats")),
          cmd("맞춤법 및\n문법 검사", "spell-check", COMMAND("doc.spell-check"), { dropdown: true }),
          cmd("번역", "translate", COMMAND("doc.translate"), { dropdown: true }),
        ]),
        group("메모", [
          cmd("새 메모", "new-note", MENU("review-comment")),
          cmd("삭제", "note-delete", MENU("comment-delete"), { dropdown: true, needs: "doc-comment" }),
          cmd("이전", "comment-prev", MENU("comment-prev"), { needs: "doc-comment" }),
          cmd("다음", "comment-next", MENU("comment-next"), { needs: "doc-comment" }),
        ]),
        group("변경 내용", [
          cmd("메모\n표시", "note-show", MENU("comment-show")),
          cmd("변경 내용\n추적", "revision-track", MENU("review-track")),
          cmd("변경 내용\n표시", "revision-show", COMMAND("doc.markup-display"), { dropdown: true }),
          cmd("검토 창", "doc-review-pane", MENU("doc-review-pane-toggle"), { dropdown: true, dropdownCommand: "doc.review-pane-menu" }),
        ]),
        group("적용", [
          cmd("적용", "accept", MENU("review-accept"), { dropdown: true }),
          cmd("취소", "reject", MENU("review-reject"), { dropdown: true }),
          cmd("이전", "revision-prev", MENU("review-prev"), { needs: "doc-revision" }),
          cmd("다음", "revision-next", MENU("review-next"), { needs: "doc-revision" }),
        ]),
        group("보호", [
          cmd("편집 제한", "doc-restrict-edit", MENU("doc-restrict-editing")),
        ]),
      ],
      view: [
        group("보기 모드", [
          cmd("인쇄\n모양", "doc-view-print", "#btn-doc-view-print"),
          cmd("텍스트\n재정렬", "doc-reflow", "eo-action:doc-reading"),
          cmd("여백없이\n보기", "doc-hide-margins", "eo-action:doc-reading"),
          cmd("읽기\n모드", "doc-reading", MENU("view-reading")),
          cmd("발표\n모드", "doc-present", MENU("view-fullscreen"), { dropdown: true }),
        ]),
        group("확대/축소", [
          cmd("확대/축소", "doc-zoom", MENU("zoom-in"), { dropdown: true }),
          cmd("100%", "doc-zoom-100", MENU("view-zoom")),
          cmd("한\n페이지", "doc-fit-page", MENU("zoom-fit-page")),
          cmd("두\n페이지", "doc-fit-two", MENU("view-multipage")),
          cmd("페이지\n너비", "doc-fit-width", MENU("zoom-fit-width")),
        ]),
        group("표시", [
          cmd("눈금자", "doc-ruler", "eo-action:doc-ruler"),
          cmd("눈금선", "doc-grid", "#btn-toggle-doc-grid"),
          cmd("편안하게\n화면보기", "doc-comfort", MENU("view-reading"), { dropdown: true }),
        ]),
        group("창", [
          cmd("새 창", "doc-window-new", MENU("view-new-window")),
          cmd("모두\n정렬", "doc-window-arrange", MENU("view-arrange-all")),
          cmd("나누기", "doc-window-split", MENU("view-doc-split")),
          stack([
            cmd("나란히 보기", "doc-window-side-by-side", MENU("view-side-by-side")),
            cmd("동시 스크롤", "doc-window-sync-scroll", MENU("view-sync-scroll")),
            cmd("창 위치 다시 정렬", "doc-window-reset-pos", MENU("view-reset-window-pos")),
          ]),
          cmd("창\n전환", "doc-window-switch", COMMAND("doc.switch-windows"), { dropdown: true, dropdownCommand: "doc.switch-windows" }),
        ]),
      ],
      pen: [
        group("펜 도구", [
          cmd("형광펜", "pen-highlighter", COMMAND("doc.pen.tool:highlighter")),
          cmd("펜", "pen-felt", COMMAND("doc.pen.tool:felt")),
          cmd("자펜", "pen-ball", COMMAND("doc.pen.tool:ball")),
          cmd("지우개", "pen-eraser", COMMAND("doc.pen.tool:eraser")),
          cmd("모두\n지우기", "pen-clear", COMMAND("doc.pen.clear"), { needs: "doc-ink" }),
        ]),
        group("잉크", [
          cmd("색", "pen-color", COMMAND("doc.pen.color"), { dropdown: true }),
          cmd("두께", "pen-width", COMMAND("doc.pen.width"), { dropdown: true }),
          cmd("잉크\n표시", "pen-ink-show", COMMAND("doc.pen.show")),
        ]),
        group("선택", [
          cmd("올가미", "pen-lasso", COMMAND("doc.pen.lasso")),
        ]),
      ],
      ai: [
        group("AI 도구", [
          cmd("번역", "translate", COMMAND("doc.translate")),
        ]),
      ],
    },
    SHEET: {
      insert: [
        group("표", [
          cmd("피벗\n테이블", "sheet-pivot", MENU("sheet-mod-pivot")),
          cmd("표", "sheet-table-grid", TOOLBAR("data-studio-cmd", "insert-table"), { dropdown: true }),
          cmd("선택 영역\n그림 삽입", "sheet-selection-picture", COMMAND("sheet.insert-selection-picture"), { dropdown: true }),
          cmd("그림", "sheet-picture", SHEET("insert-picture"), { dropdown: true }),
          cmd("클립아트", "sheet-clipart", COMMAND("sheet.clipart-gallery")),
          cmd("도형", "sheet-shape-tri", TOOLBAR("data-studio-cmd", "insert-shape"), { dropdown: true }),
        ]),
        group("차트", [
          cmd("세로\n막대형", "sheet-chart-column", "eo-action:sheet-chart:column", { dropdown: true }),
          cmd("가로\n막대형", "sheet-chart-bar", "eo-action:sheet-chart:bar", { dropdown: true }),
          cmd("주식형", "sheet-chart-stock", "eo-action:sheet-chart:stock", { dropdown: true }),
          cmd("표면형", "sheet-chart-surface", "eo-action:sheet-chart:radar", { dropdown: true }),
          cmd("방사형", "sheet-chart-radar", "eo-action:sheet-chart:radar", { dropdown: true }),
          cmd("꺾은선형", "sheet-chart-line", "eo-action:sheet-chart:line", { dropdown: true }),
          cmd("영역형", "sheet-chart-area", "eo-action:sheet-chart:area", { dropdown: true }),
          cmd("원형 또는\n도넛형", "sheet-chart-pie", "eo-action:sheet-chart:pie", { dropdown: true }),
          cmd("분산형 또는\n거품형", "sheet-chart-scatter", "eo-action:sheet-chart:scatter", { dropdown: true }),
        ]),
        group("링크", [
          cmd("링크", "link", TOOLBAR("data-studio-cmd", "insert-link")),
        ]),
        group("텍스트", [
          cmd("텍스트\n상자", "text-box", SHEET("insert-textbox")),
        ]),
        group("기호", [
          cmd("기호", "symbols", TOOLBAR("data-studio-cmd", "mod-symbol"), { dropdown: true }),
        ]),
      ],
      layout: [
        group("페이지 설정", [
          cmd("여백", "layout-margins", SHEET("page-setup"), { dropdown: true }),
          cmd("용지\n방향", "layout-orientation", SHEET("page-setup"), { dropdown: true }),
          cmd("크기", "layout-size", SHEET("page-setup"), { dropdown: true }),
          cmd("인쇄\n영역", "layout-print-area", SHEET("print-area-set"), { dropdown: true }),
          cmd("페이지\n순서", "layout-print-order", COMMAND("sheet.page-order"), { dropdown: true }),
          cmd("페이지\n설정", "layout-page-setup", SHEET("page-setup"), { dropdown: true }),
        ]),
        group("페이지 맞춤", []),
        group("표시", []),
        group("정렬", [
          cmd("앞으로\n가져오기", "layout-forward", SHEET("obj-bring-forward"), { dropdown: true, needs: "sheet-object" }),
          cmd("뒤로\n보내기", "layout-backward", SHEET("obj-send-backward"), { dropdown: true, needs: "sheet-object" }),
          cmd("맞춤", "layout-align", SHEET("obj-align-left"), { dropdown: true, needs: "sheet-object" }),
          cmd("그룹", "layout-group", SHEET("obj-group"), { dropdown: true, needs: "sheet-object" }),
          cmd("회전", "layout-rotate", SHEET("obj-rotate-right"), { dropdown: true, needs: "sheet-object" }),
          cmd("선택 창", "layout-select-pane", SHEET("arrange-select-pane")),
        ]),
      ],
      formula: [
        group("계산", [
          cmd("계산\n옵션", "sheet-calc-options", COMMAND("sheet.calc-options"), { dropdown: true }),
          cmd("지금 계산", "calc-now", SHEET("calc-now")),
          cmd("시트 계산", "calc-sheet", SHEET("calc-sheet")),
        ]),
      ],
      data: [
        group("연결", [
          cmd("기존\n연결", "sheet-connection-existing", COMMAND("sheet.data.existing")),
          cmd("모두 새로\n고침", "sheet-refresh-all", COMMAND("sheet.data.refresh-all"), { dropdown: true }),
          cmd("연결", "sheet-connection-new", COMMAND("sheet.data.new")),
          cmd("속성", "sheet-connection-props", COMMAND("sheet.data.props"), { needs: "sheet-never" }),
        ]),
        group("정렬 및 필터", [
          cmd("오름차순\n정렬", "sort-asc", "eo-action:sheet-sort-asc"),
          cmd("내림차순\n정렬", "sort-desc", "eo-action:sheet-sort-desc"),
          cmd("정렬", "sort-az", MENU("data-sort")),
          cmd("필터", "filter", SHEET("filter-toggle")),
          cmd("지우기", "filter-clear", SHEET("filter-clear"), { needs: "sheet-filter" }),
          cmd("다시\n적용", "filter-reapply", SHEET("filter-reapply"), { needs: "sheet-filter" }),
        ]),
        group("데이터 도구", [
          cmd("데이터\n유효성", "data-validation", MENU("data-validation"), { dropdown: true }),
        ]),
        group("윤곽", [
          cmd("그룹", "sheet-group", SHEET("group")),
          cmd("그룹\n해제", "sheet-ungroup", SHEET("ungroup")),
          cmd("하위 수준\n표시", "outline-show", SHEET("show-detail"), { needs: "sheet-outline" }),
          cmd("하위 수준\n숨기기", "outline-hide", SHEET("hide-detail"), { needs: "sheet-outline" }),
        ]),
      ],
      review: [
        group("번역", [
          cmd("번역", "translate", COMMAND("sheet.translate"), { dropdown: true }),
        ]),
        group("메모", [
          cmd("새 메모", "sheet-note-new", SHEET("note-insert")),
          cmd("삭제", "sheet-note-delete", COMMAND("sheet.note-delete"), { needs: "sheet-note" }),
          cmd("이전", "sheet-note-prev", COMMAND("sheet.note-prev"), { needs: "sheet-note" }),
          cmd("다음", "sheet-note-next", COMMAND("sheet.note-next"), { needs: "sheet-note" }),
        ]),
        group("메모 표시", [
          cmd("메모\n표시/숨기기", "sheet-note-show", COMMAND("sheet.note-toggle-all"), { needs: "sheet-note" }),
          cmd("메모 모두 표시", "sheet-note-all", COMMAND("sheet.note-show-all")),
        ]),
        group("보호", [
          cmd("시트\n보호", "sheet-protect", SHEET("sheet-protect")),
          cmd("통합 문서\n보호", "sheet-workbook-protect", SHEET("workbook-protect")),
          cmd("범위 편집\n허용", "sheet-range-allow", SHEET("range-allow")),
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
        ]),
        group("화면 보기", [
          cmd("편안하게\n화면보기", "doc-comfort", "eo-action:sheet-comfort", { dropdown: true }),
        ]),
        group("표시", []),
        group("틀 고정", [
          cmd("틀 고정", "freeze-panes", SHEET("freeze-first-row")),
        ]),
        group("창", [
          cmd("새 창", "doc-window-new", MENU("view-new-window")),
          stack([
            cmd("모두 정렬", "doc-window-arrange", MENU("view-arrange-all")),
            cmd("나누기", "doc-window-split", MENU("view-sheet-split")),
            cmd("나란히 보기", "doc-window-side-by-side", MENU("view-side-by-side")),
          ]),
          stack([
            cmd("동시 스크롤", "doc-window-sync-scroll", MENU("view-sync-scroll")),
            cmd("창 위치 다시 정렬", "doc-window-reset-pos", MENU("view-reset-window-pos")),
          ]),
          cmd("창\n전환", "doc-window-switch", COMMAND("doc.switch-windows"), { dropdown: true, dropdownCommand: "doc.switch-windows" }),
        ]),
      ],
      pen: [
        group("펜 도구", [
          cmd("형광펜", "pen-highlighter", COMMAND("sheet.pen.tool:highlighter")),
          cmd("펜", "pen-felt", COMMAND("sheet.pen.tool:felt")),
          cmd("자펜", "pen-ball", COMMAND("sheet.pen.tool:ball")),
          cmd("지우개", "pen-eraser", COMMAND("sheet.pen.tool:eraser")),
          cmd("모두\n지우기", "pen-clear", COMMAND("sheet.pen.clear"), { needs: "sheet-ink" }),
        ]),
        group("잉크", [
          cmd("색", "pen-color", COMMAND("sheet.pen.color"), { dropdown: true }),
          cmd("두께", "pen-width", COMMAND("sheet.pen.width"), { dropdown: true }),
          cmd("잉크\n표시", "pen-ink-show", COMMAND("sheet.pen.show")),
        ]),
        group("선택", [
          cmd("올가미", "pen-lasso", COMMAND("sheet.pen.lasso")),
        ]),
      ],
      ai: [
        group("AI 도구", [
          cmd("번역", "translate", COMMAND("sheet.translate")),
        ]),
      ],
    },
    SLIDE: {
      insert: [
        group("슬라이드", [
          cmd("새\n슬라이드", "slide-new", "#btn-add-slide", { dropdown: true, dropdownCommand: "slide.new-slide-menu" }),
          cmd("레이아웃", "slide-layout", COMMAND("slide.layout-menu"), { dropdown: true }),
          cmd("다시\n설정", "slide-reset", SLIDE("slide-reset")),
        ]),
        group("삽입", [
          cmd("표", "table", TOOLBAR("data-studio-cmd", "insert-table"), { dropdown: true }),
          cmd("그림", "image", SLIDE("insert-picture"), { dropdown: true, dropdownCommand: "slide.picture-menu" }),
          cmd("클립아트", "clipart", COMMAND("slide.clipart-gallery")),
          cmd("도형", "shape", TOOLBAR("data-studio-cmd", "insert-shape"), { dropdown: true }),
          cmd("차트", "chart-bar", COMMAND("slide.insert-chart"), { dropdown: true, dropdownCommand: "slide.chart-menu" }),
          cmd("비디오", "video", SLIDE("insert-video"), { dropdown: true, dropdownCommand: "slide.video-menu" }),
          cmd("오디오", "audio", SLIDE("insert-audio"), { dropdown: true, dropdownCommand: "slide.audio-menu" }),
        ]),
        group("링크", [
          cmd("링크", "link", TOOLBAR("data-studio-cmd", "insert-link"), { needs: "slide-object" }),
          cmd("실행", "action-run", SLIDE("action-dialog"), { needs: "slide-object" }),
        ]),
        group("텍스트", [
          cmd("머리글 및 바닥글", "header", SLIDE("header-footer")),
          cmd("텍스트\n상자", "text-box", COMMAND("slide.insert-textbox"), { dropdown: true, dropdownCommand: "slide.textbox-menu" }),
          cmd("날짜 및\n시간", "datetime", SLIDE("header-footer")),
          cmd("슬라이드\n번호", "hash", SLIDE("header-footer")),
        ]),
        group("기호", [
          cmd("기호", "symbols", TOOLBAR("data-studio-cmd", "mod-symbol"), { dropdown: true, needs: "slide-text" }),
        ]),
      ],
      design: [
        group("디자인", [
          cmd("슬라이드\n크기", "slide-size", SLIDE("slide-size"), { dropdown: true, dropdownCommand: "slide.size-menu" }),
          cmd("배경 서식", "slide-background", SLIDE("format-background")),
        ]),
        group("테마", [
          cmd("색", "slide-colors", SLIDE("color-scheme"), { dropdown: true, dropdownCommand: "slide.colors-menu" }),
          cmd("배경\n스타일", "slide-background-style", SLIDE("theme-gallery"), { dropdown: true, dropdownCommand: "slide.bgstyle-menu" }),
          cmd("효과", "slide-effects", COMMAND("slide.effects-menu"), { dropdown: true, dropdownCommand: "slide.effects-menu" }),
        ]),
      ],
      transition: [
        group("화면 전환", [
          cmd("미리보기", "slideshow-start", SLIDE("transition-preview")),
        ]),
      ],
      slideshow: [
        group("슬라이드 쇼", [
          cmd("처음부터", "slideshow-start", "#btn-slide-show"),
          cmd("현재\n슬라이드부터", "slideshow-current", "#btn-slide-show-current"),
          cmd("발표자\n도구", "presenter-tools", MENU("slide-mod-presenter")),
          cmd("현재 슬라이드\n숨기기", "hide-slide", SLIDE("hide-slide")),
        ]),
      ],
      review: [
        group("검토", [
          cmd("번역", "translate", COMMAND("slide.translate"), { dropdown: true, dropdownCommand: "slide.translate-menu" }),
          cmd("새 메모", "new-note", MENU("review-comment")),
          cmd("삭제", "note-delete", SLIDE("comment-delete"), { dropdown: true, dropdownCommand: "slide.comment-delete-menu" }),
          cmd("이전", "comment-prev", SLIDE("comment-prev")),
          cmd("다음", "comment-next", SLIDE("comment-next")),
          cmd("메모\n표시", "note-show", SLIDE("comments-show"), { dropdown: true, dropdownCommand: "slide.comments-menu" }),
        ]),
      ],
      view: [
        group("보기 모드", [
          cmd("기본", "view-slide-normal", SLIDE("view-normal")),
          cmd("개요\n모드", "view-outline", SLIDE("view-outline")),
          cmd("여러\n슬라이드", "view-sorter", SLIDE("view-sorter")),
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
        group("창", [
          cmd("새 창", "doc-window-new", MENU("view-new-window")),
          stack([
            cmd("모두 정렬", "doc-window-arrange", MENU("view-arrange-all")),
            cmd("계단식 배열", "doc-window-cascade", MENU("view-cascade")),
          ]),
          cmd("창\n전환", "doc-window-switch", COMMAND("doc.switch-windows"), { dropdown: true, dropdownCommand: "doc.switch-windows" }),
        ]),
      ],
      pen: [
        group("펜", [
          cmd("형광펜", "pen-highlighter", COMMAND("slide.pen.tool:highlighter")),
          cmd("펜", "pen-felt", COMMAND("slide.pen.tool:felt")),
          cmd("자펜", "pen-ball", COMMAND("slide.pen.tool:ball")),
          cmd("지우개", "pen-eraser", COMMAND("slide.pen.tool:eraser")),
          cmd("모두\n지우기", "pen-clear", COMMAND("slide.pen.clear"), { needs: "slide-ink" }),
        ]),
        group("잉크", [
          cmd("색", "pen-color", COMMAND("slide.pen.color"), { dropdown: true }),
          cmd("두께", "pen-width", COMMAND("slide.pen.width"), { dropdown: true }),
          cmd("잉크\n표시", "pen-ink-show", COMMAND("slide.pen.show")),
        ]),
        group("선택", [
          cmd("올가미", "pen-lasso", COMMAND("slide.pen.lasso")),
        ]),
      ],
      ai: [
        group("AI 도구", [
          cmd("번역", "translate", COMMAND("slide.translate")),
        ]),
      ],
      artspace: [
        group("아트 스페이스", [
          cmd("디자인\n라이브러리", "artspace-library", COMMAND("slide.artspace.library")),
          cmd("클래스모피즘", "artspace-glass", COMMAND("slide.artspace.glass"), { dropdown: true }),
          cmd("뉴모피즘", "artspace-neu", COMMAND("slide.artspace.neu"), { dropdown: true }),
          cmd("디자인\n리소스", "artspace-resources", COMMAND("slide.artspace.resources")),
        ]),
        group("도움말", [
          cmd("아트 스페이스\n사용자 가이드", "artspace-guide", COMMAND("slide.artspace.guide")),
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
    header: "머리글 및 바닥글",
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
    "#icon-toolbar [data-studio-cmd=\"insert-table\"]",
    "#icon-toolbar [data-studio-cmd=\"insert-shape\"]",
    "#icon-toolbar [data-studio-cmd=\"mod-symbol\"]",
  ];

  let currentModule = null;
  let activeTab = "home";
  let bound = false;
  let renderedTab = null;
  let targetCache = new Map();

  function clearTargetCache() {
    if (targetCache.size > 0) targetCache.clear();
  }

  function scheduleFrame(fn) {
    if (typeof host.requestAnimationFrame === "function") return host.requestAnimationFrame(fn);
    if (typeof host.queueMicrotask === "function") return host.queueMicrotask(fn);
    return host.setTimeout(fn, 0);
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function findTarget(selector) {
    if (!selector) return null;
    const cached = targetCache.get(selector);
    if (cached && cached.parentElement && !cached.hidden && !cached.closest?.("[hidden]")) return cached;
    let nodes = [];
    try {
      nodes = [...document.querySelectorAll(selector)];
    } catch {
      return null;
    }
    const found = nodes.find((node) => !node.hidden && !node.closest("[hidden]")) || nodes[0] || null;
    if (found && found.parentElement && !found.hidden && !found.closest?.("[hidden]")) targetCache.set(selector, found);
    return found;
  }

  function targetUnavailable(target, allowHiddenProxy = false) {
    if (!target) return true;
    if (target.disabled) return true;
    if (target.getAttribute?.("aria-disabled") === "true") return true;
    if (!allowHiddenProxy && (target.hidden || target.closest?.("[hidden]"))) return true;
    return false;
  }

  function pagesAllowsHiddenProxy(selector) {
    if (currentModule !== "PAGES") return false;
    const sel = String(selector || "");
    if (sel.includes("layout-linenumbers")) return false;
    return sel.startsWith(".md-item[") || sel.startsWith("#icon-toolbar ");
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

  function ribbonKeyOf(module) {
    if (module === "DOC") {
      const menuKind = host.__CONSORSOFFICE_MENU_KINDS__?.menuKindOf?.(module, document);
      if (menuKind === "PAGES") return "PAGES";
    }
    return module;
  }

  function ribbonEligible(module) {
    const key = ribbonKeyOf(module);
    if (!Object.prototype.hasOwnProperty.call(TABS, key)) return false;
    const menuKind = host.__CONSORSOFFICE_MENU_KINDS__?.menuKindOf?.(module, document);
    return menuKind !== "HWP";
  }

  function getModuleRibbonState(module) {
    if (module !== "SHEET" && module !== "SLIDE") return null;
    const customizer = host.__CONSORSOFFICE_RIBBON_CUSTOMIZER__;
    const officeOpts = host.__CONSORSOFFICE_OFFICE_OPTIONS__;
    if (!customizer || !officeOpts) return null;
    const raw = module === "SHEET"
      ? officeOpts.sheetRibbonCustomization?.()
      : officeOpts.slideRibbonCustomization?.();
    return customizer.resolveRibbonState(module, raw);
  }

  function hasModuleCustomRibbon(module) {
    if (module !== "SHEET" && module !== "SLIDE") return false;
    const officeOpts = host.__CONSORSOFFICE_OFFICE_OPTIONS__;
    if (!officeOpts) return false;
    return Boolean(
      module === "SHEET"
        ? officeOpts.sheetRibbonCustomization?.()
        : officeOpts.slideRibbonCustomization?.(),
    );
  }

  function moduleTabEntries(module) {
    if (module === "DOC") {
      const hidden = hiddenDocTabs();
      return orderedDocTabs().filter(([key]) => key === "file" || !hidden.has(key));
    }
    if (module === "SHEET" || module === "SLIDE") {
      const resolved = getModuleRibbonState(module);
      if (resolved) {
        const out = [["file", "파일", false]];
        for (const tab of resolved) {
          if (!tab.hidden) out.push([tab.id, tab.label, Boolean(tab.custom)]);
        }
        return out;
      }
    }
    return (TABS[module] || []).map(([k, lbl]) => [k, lbl, false]);
  }

  function fallbackVisibleTab(module) {
    const entries = moduleTabEntries(module);
    return entries.find(([k]) => k !== "file")?.[0] || "file";
  }

  function tabExistsInModule(module, key) {
    if (TABS[module]?.some(([name]) => name === key)) return true;
    const resolved = getModuleRibbonState(module);
    return Boolean(resolved?.some((t) => t.id === key));
  }

  function fallbackVisibleDocTab() {
    const hidden = hiddenDocTabs();
    return orderedDocTabs().find(([k]) => k !== "file" && !hidden.has(k))?.[0] || "file";
  }

  function formatScreenTip(baseLabel, shortcut) {
    let style = "full";
    let showShortcuts = true;
    if (currentModule === "SHEET") {
      const sheetOpts = host.__CONSORSOFFICE_OFFICE_OPTIONS__;
      style = sheetOpts?.sheetScreenTipStyle?.() || "full";
    } else if (currentModule === "SLIDE") {
      const slideOpts = host.__CONSORSOFFICE_OFFICE_OPTIONS__;
      style = slideOpts?.slideScreenTipStyle?.() || "full";
      showShortcuts = slideOpts?.slideA11yScreenTipShortcuts?.() !== false;
    } else {
      const docOpts = host.__CONSORSOFFICE_DOC_OPTIONS__;
      style = docOpts?.screenTipStyle?.() || "full";
      showShortcuts = docOpts?.a11yScreenTipShortcuts?.() !== false;
    }
    if (style === "none") return "";
    if (!shortcut || !showShortcuts) return baseLabel;
    return `${baseLabel} (${shortcut})`;
  }

  function setButtonTitle(btn, tip) {
    if (tip) {
      btn.title = tip;
      btn.setAttribute("title", tip);
    } else {
      btn.title = "";
      btn.removeAttribute("title");
    }
  }

  function applyButtonScreenTip(btn, baseLabel, shortcut) {
    if (!btn) return;
    btn.dataset.eoTipBase = baseLabel;
    if (shortcut) btn.dataset.eoTipShortcut = shortcut;
    else delete btn.dataset.eoTipShortcut;
    setButtonTitle(btn, formatScreenTip(baseLabel, shortcut));
  }

  function syncScreenTips() {
    for (const btn of document.querySelectorAll("#eo-ribbon-tab-body .eo-ribbon-btn, #menu-bar [data-eo-quick], #eo-qat-below [data-eo-quick]")) {
      let base = btn.dataset.eoTipBase;
      let sc = btn.dataset.eoTipShortcut || "";
      if (!base) {
        const raw = btn.getAttribute("title") || btn.getAttribute("aria-label") || "";
        const m = /^(.*?)\s*\(([^()]+)\)\s*$/.exec(raw);
        base = m ? m[1].trim() : raw.trim();
        sc = m ? m[2].trim() : "";
        if (base) btn.dataset.eoTipBase = base;
        if (sc) btn.dataset.eoTipShortcut = sc;
      }
      if (!base) continue;
      setButtonTitle(btn, formatScreenTip(base, sc));
    }
  }

  let optionChangesBound = false;
  function bindOptionChanges() {
    if (optionChangesBound) return;
    optionChangesBound = true;
    document.addEventListener("eo-doc-options-change", () => {
      syncQuickVisibility();
      syncScreenTips();
      if (currentModule === "DOC") {
        const list = document.getElementById("eo-ribbon-tabs");
        if (!list) return;
        renderedTab = null;
        buildTabs("DOC");
        syncDocHomeCustomGroups();
        const visibleKeys = new Set(orderedDocTabs().filter(([k]) => k === "file" || !hiddenDocTabs().has(k)).map(([k]) => k));
        const next = activeTab !== "file" && visibleKeys.has(activeTab) ? activeTab : fallbackVisibleDocTab();
        selectTab("DOC", next);
        syncScreenTips();
        return;
      }
      if (currentModule === "SHEET" || currentModule === "SLIDE") {
        const list = document.getElementById("eo-ribbon-tabs");
        if (!list) return;
        renderedTab = null;
        buildTabs(currentModule);
        const visibleEntries = moduleTabEntries(currentModule);
        const stillVisible = activeTab === "file" || visibleEntries.some(([k]) => k === activeTab);
        const next = stillVisible ? activeTab : fallbackVisibleTab(currentModule);
        selectTab(currentModule, next);
        syncScreenTips();
      }
    });
  }

  function syncQuickTitles() {
    for (const [quick, baseLabel] of [
      ["redo", "다시 실행"],
      ["print", "인쇄"],
    ]) {
      const btn = document.querySelector(`[data-eo-quick="${quick}"]`);
      if (!btn) continue;
      const oldTitle = btn.getAttribute("title") || "";
      const shortcut = btn.dataset.eoTipShortcut || oldTitle.match(/\(([^)]+)\)$/)?.[1] || "";
      btn.setAttribute("aria-label", baseLabel);
      applyButtonScreenTip(btn, baseLabel, shortcut);
    }
    syncScreenTips();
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
    const icons = host.__CONSORSOFFICE_ICONS__;
    if (icons?.setIcon) icons.setIcon(document, hostEl, icon);
  }

  const QUICK_EXTRA_META = Object.freeze({
    new: { label: "새로 만들기", icon: "file-plus" },
    open: { label: "열기", icon: "folder-open" },
    save: { label: "저장", icon: "save" },
    undo: { label: "실행 취소", icon: "undo" },
    redo: { label: "다시 실행", icon: "redo" },
    print: { label: "인쇄", icon: "printer" },
    cut: { label: "잘라내기", icon: "cut" },
    copy: { label: "복사", icon: "copy" },
    paste: { label: "붙여넣기", icon: "paste" },
    find: { label: "찾기", icon: "search" },
    table: { label: "표", icon: "table" },
    comment: { label: "새 메모", icon: "new-note" },
  });

  function quickEntryMeta(key) {
    const opt = host.__CONSORSOFFICE_DOC_OPTIONS__?.quickMeta?.(key);
    if (key === "separator") return { label: opt?.label || "구분 기호", icon: opt?.icon || "separator", separator: true };
    if (opt && (opt.label || opt.icon)) return { label: opt.label || key, icon: opt.icon || "file-plus", separator: false };
    const legacy = QUICK_EXTRA_META[key];
    if (legacy) return { label: legacy.label, icon: legacy.icon, separator: false };
    const cmd = host.__CONSORSOFFICE_DOC_RIBBON_CUSTOM__?.CMD_BY_ID?.[key];
    if (cmd) return { label: cmd.label, icon: cmd.icon, separator: false };
    return { label: key, icon: "file-plus", separator: false };
  }

  function quickLabelFor(key, meta) {
    const labels = host.__CONSORSOFFICE_DOC_OPTIONS__?.quickLabels?.();
    const custom = labels && typeof labels === "object" ? labels[key] : "";
    return String(custom || meta.label || key);
  }

  function invokeQuick(kind) {
    if (!kind || kind === "separator") return;
    const app = document.getElementById("app");
    const module = ribbonKeyOf(app?.dataset?.module || "DOC");
    const selectors = {
      open: '.md-item[data-file-open="true"]',
      save: '.md-item[data-studio-menu-cmd="studio-save"]',
      undo: '.md-item[data-studio-menu-cmd="studio-undo"]',
      redo: '.md-item[data-studio-menu-cmd="studio-redo"]',
      print: '.md-item[data-studio-menu-cmd="print"]',
      cut: '.md-item[data-studio-menu-cmd="clip-cut"]',
      copy: '.md-item[data-studio-menu-cmd="clip-copy"]',
      paste: '.md-item[data-studio-menu-cmd="clip-paste"]',
      find: '.md-item[data-studio-menu-cmd="find"]',
      table: '#icon-toolbar [data-studio-cmd="insert-table"]',
      comment: '.md-item[data-studio-menu-cmd="review-comment"]',
    };
    let selector = selectors[kind];
    if (kind === "new") selector = `.md-item[data-window-new="${MODULE_NEW_KIND[module] || "DOC"}"]`;
    if (selector) {
      const target = findTarget(selector);
      if (target && !targetUnavailable(target)) target.click();
      return;
    }
    const meta = host.__CONSORSOFFICE_DOC_OPTIONS__?.quickMeta?.(kind);
    const cmdId = meta?.cmdId || (host.__CONSORSOFFICE_DOC_RIBBON_CUSTOM__?.CMD_BY_ID?.[kind] ? kind : "");
    if (cmdId) host.__CONSORSOFFICE_DOC_RIBBON_CUSTOM__?.invokeCommand?.(document, host, cmdId);
  }

  function createQuickButton(key, prefix) {
    const meta = quickEntryMeta(key);
    const btn = el("button", "eo-quick-btn");
    btn.type = "button";
    btn.id = `${prefix}-${String(key).replace(/[^A-Za-z0-9_-]/g, "-")}`;
    btn.dataset.eoQuick = key;
    btn.dataset.eoQuickDynamic = "1";
    const icon = el("span", "eo-quick-icon");
    icon.dataset.icon = meta.icon;
    icon.setAttribute("aria-hidden", "true");
    btn.appendChild(icon);
    btn.appendChild(el("span", "eo-quick-label"));
    return btn;
  }

  function createQuickSeparator() {
    const sep = el("span", "eo-quick-sep");
    sep.setAttribute("role", "separator");
    sep.setAttribute("aria-orientation", "vertical");
    sep.dataset.eoQuickSep = "1";
    sep.dataset.eoQuickDynamic = "1";
    return sep;
  }

  function syncQuickButtonLabel(btn, key, showLabels) {
    const meta = quickEntryMeta(key);
    const label = quickLabelFor(key, meta);
    const oldTitle = btn.getAttribute("title") || "";
    const shortcut = btn.dataset.eoTipShortcut || oldTitle.match(/\(([^)]+)\)$/)?.[1] || "";
    applyButtonScreenTip(btn, label, shortcut);
    let span = Array.from(btn.children || []).find((c) => c.classList?.contains("eo-quick-label"));
    if (showLabels) {
      if (!span) {
        span = el("span", "eo-quick-label");
        btn.appendChild(span);
      }
      span.textContent = label;
    } else if (span) {
      span.remove();
    }
  }

  function bindQuickButtons() {
    for (const btn of document.querySelectorAll("#eo-titlebar [data-eo-quick], #eo-quick-below [data-eo-quick], #menu-bar [data-eo-quick], #eo-qat-below [data-eo-quick]")) {
      if (btn.dataset.eoBound === "true") continue;
      btn.dataset.eoBound = "true";
      btn.addEventListener("click", () => invokeQuick(btn.dataset.eoQuick));
    }
  }

  // 옵션 ▸ 리본 사용자 지정·빠른 실행 도구 모음 (PD-1119, PD-1143): hidden tabs stay out of the DOC ribbon,
  // tab order, renamed labels, custom tabs, custom groups, and built-in group removals reflect live on the ribbon.
  function docRibbonConfig() {
    return host.__CONSORSOFFICE_DOC_OPTIONS__?.ribbonConfig?.() || null;
  }

  function docTabConfig(key) {
    return docRibbonConfig()?.tabs?.find((t) => t.id === key) || null;
  }

  function hiddenDocTabs() {
    return new Set(host.__CONSORSOFFICE_DOC_OPTIONS__?.hiddenRibbonTabs?.() || []);
  }

  function orderedDocTabs() {
    const base = TABS.DOC || [];
    const byKey = new Map(base.map((entry) => [entry[0], entry]));
    const cfg = docRibbonConfig();
    if (cfg && Array.isArray(cfg.tabs)) {
      const out = [];
      if (byKey.has("file")) out.push(byKey.get("file"));
      const seen = new Set(["file"]);
      for (const tab of cfg.tabs) {
        if (tab.kind !== "main" || seen.has(tab.id)) continue;
        out.push([tab.id, tab.label || byKey.get(tab.id)?.[1] || tab.id]);
        seen.add(tab.id);
      }
      for (const entry of base) {
        if (!seen.has(entry[0])) out.push(entry);
      }
      return out;
    }
    const customOrder = host.__CONSORSOFFICE_DOC_OPTIONS__?.ribbonTabOrder?.();
    const out = [];
    if (byKey.has("file")) out.push(byKey.get("file"));
    const seen = new Set(["file"]);
    if (Array.isArray(customOrder)) {
      for (const k of customOrder) {
        if (!seen.has(k) && byKey.has(k)) {
          out.push(byKey.get(k));
          seen.add(k);
        }
      }
    }
    for (const entry of base) {
      if (!seen.has(entry[0])) out.push(entry);
    }
    return out;
  }

  function buildCustomGroupElement(groupDef) {
    const ribbonApi = host.__CONSORSOFFICE_DOC_RIBBON_CUSTOM__;
    const groupEl = el("div", "eo-ribbon-tab-group eo-ribbon-custom-group");
    groupEl.setAttribute("role", "group");
    groupEl.setAttribute("aria-label", groupDef.label);
    groupEl.title = groupDef.label;
    groupEl.dataset.eoCustomGroup = groupDef.id;
    const row = el("div", "eo-ribbon-tab-group-row");
    for (const entry of groupDef.commands || []) {
      const def = ribbonApi?.CMD_BY_ID?.[entry.cmdId];
      if (!def) continue;
      const btn = el("button", "eo-ribbon-btn");
      btn.type = "button";
      const labelText = entry.label || def.label;
      btn.setAttribute("aria-label", labelText);
      const shortcut = host.__CONSORSOFFICE_DOC_OPTIONS__?.customShortcuts?.()?.[entry.cmdId] || shortcutForTarget(def.target);
      applyButtonScreenTip(btn, labelText, shortcut);
      btn.dataset.eoRibbonTarget = def.target;
      btn.dataset.eoCustomCmdId = entry.cmdId;
      const icon = el("span", "eo-ribbon-btn-icon");
      icon.dataset.icon = entry.icon || def.icon || "file-plus";
      icon.setAttribute("aria-hidden", "true");
      btn.appendChild(icon);
      btn.appendChild(el("span", "eo-ribbon-btn-label", labelText));
      btn.addEventListener("click", () => {
        ribbonApi?.invokeCommand?.(document, host, entry.cmdId);
      });
      row.appendChild(btn);
    }
    groupEl.appendChild(row);
    return groupEl;
  }

  function syncDocHomeCustomGroups() {
    const bar = document.getElementById("icon-toolbar");
    if (!bar) return;
    for (const stale of Array.from(bar.querySelectorAll(".eo-ribbon-custom-home-group"))) stale.remove();
    if (currentModule !== "DOC") return;
    const homeTab = docTabConfig("home");
    const customGroups = (homeTab?.groups || []).filter((g) => !g.builtin);
    if (customGroups.length === 0) return;
    const ribbonApi = host.__CONSORSOFFICE_DOC_RIBBON_CUSTOM__;
    const hostTrack = bar.querySelector(".tb-scroll-track") || bar;
    for (const groupDef of customGroups) {
      const wrap = el("div", "tb-group eo-home-group eo-ribbon-custom-home-group");
      wrap.setAttribute("role", "group");
      wrap.setAttribute("aria-label", groupDef.label);
      wrap.title = groupDef.label;
      wrap.dataset.eoCustomGroup = groupDef.id;
      for (const entry of groupDef.commands || []) {
        const def = ribbonApi?.CMD_BY_ID?.[entry.cmdId];
        if (!def) continue;
        const btn = el("button", "tb-btn");
        btn.type = "button";
        const labelText = entry.label || def.label;
        btn.setAttribute("aria-label", labelText);
        applyButtonScreenTip(btn, labelText, "");
        btn.dataset.eoCustomCmdId = entry.cmdId;
        const icon = el("span", "tb-icon-svg");
        icon.dataset.icon = entry.icon || def.icon || "file-plus";
        icon.setAttribute("aria-hidden", "true");
        btn.appendChild(icon);
        btn.appendChild(el("span", "tb-label", labelText));
        btn.addEventListener("click", () => {
          ribbonApi?.invokeCommand?.(document, host, entry.cmdId);
        });
        wrap.appendChild(btn);
      }
      hostTrack.appendChild(wrap);
      host.__CONSORSOFFICE_ICONS__?.applyIcons?.(document, wrap);
    }
  }

  function quickOptions() {
    const module = document.getElementById("app")?.dataset?.module;
    const office = host.__CONSORSOFFICE_OFFICE_OPTIONS__;
    if (module === "SHEET" && office) {
      return {
        showQuickToolbar: () => office.sheetShowQuickToolbar?.() !== false,
        quickCommands: () => office.sheetQuickCommands?.() ?? null,
        hiddenQuickCommands: () => office.sheetHiddenQuickCommands?.() || [],
        quickToolbarPosition: () => office.sheetQuickToolbarPosition?.() || "above",
      };
    }
    if (module === "SLIDE" && office) {
      return {
        showQuickToolbar: () => office.slideShowQuickToolbar?.() !== false,
        quickCommands: () => office.slideQuickCommands?.() ?? null,
        hiddenQuickCommands: () => office.slideHiddenQuickCommands?.() || [],
        quickToolbarPosition: () => office.slideQuickToolbarPosition?.() || "above",
      };
    }
    return host.__CONSORSOFFICE_DOC_OPTIONS__;
  }

  function placeQuickGroup(group, below) {
    let strip = document.getElementById("eo-qat-below");
    if (!below) {
      if (group.closest(".eo-qat-below")) {
        const titleBar = document.querySelector("#menu-bar > .eo-titlebar");
        const titleNode = titleBar?.querySelector(":scope > .eo-titlebar-title");
        if (titleBar) titleBar.insertBefore(group, titleNode || null);
      }
      strip?.remove();
      return;
    }
    if (!strip) {
      strip = el("div", "eo-qat-below");
      strip.id = "eo-qat-below";
    }
    let anchor = document.getElementById("eo-ribbon-tab-body");
    if (activeTab === "home") {
      if (currentModule === "SLIDE") {
        anchor = document.getElementById("slide-toolbar") || anchor;
      } else if (currentModule === "SHEET" || currentModule === "DOC" || currentModule === "PAGES") {
        anchor = document.getElementById("icon-toolbar") || anchor;
      }
    }
    const parent = anchor?.parentElement;
    if (parent) {
      const kids = [...parent.children];
      const anchorIndex = kids.indexOf(anchor);
      const next = kids.slice(anchorIndex + 1).find((node) => node !== strip) || null;
      if (kids[anchorIndex + 1] !== strip) parent.insertBefore(strip, next);
    } else {
      document.getElementById("app")?.appendChild?.(strip);
    }
    if (group.parentElement !== strip) strip.appendChild(group);
  }

  function syncQuickVisibility() {
    const module = document.getElementById("app")?.dataset?.module;
    if (module === "SHEET" || module === "SLIDE") {
      const opts = quickOptions();
      const group = document.querySelector(".eo-titlebar-quick");
      if (!group) return;
      const shown = opts?.showQuickToolbar ? opts.showQuickToolbar() !== false : true;
      const below = opts?.quickToolbarPosition?.() === "below";
      placeQuickGroup(group, below);
      group.hidden = !shown;
      const strip = document.getElementById("eo-qat-below");
      if (strip) strip.hidden = !shown;
      const activeOrder = opts?.quickCommands ? opts.quickCommands() : null;
      if (!Array.isArray(activeOrder)) {
        const hidden = new Set(opts?.hiddenQuickCommands?.() || []);
        for (const btn of group.querySelectorAll("[data-eo-quick]")) {
          btn.hidden = hidden.has(btn.dataset.eoQuick);
        }
        return;
      }
      const activeSet = new Set(activeOrder);
      const existing = new Map();
      for (const btn of Array.from(group.querySelectorAll("[data-eo-quick]"))) {
        existing.set(btn.dataset.eoQuick, btn);
      }
      for (const key of activeOrder) {
        let btn = existing.get(key);
        if (!btn && QUICK_EXTRA_META[key]) {
          const meta = QUICK_EXTRA_META[key];
          btn = el("button", "eo-quick-btn");
          btn.type = "button";
          btn.id = `eo-quick-${key}`;
          btn.dataset.eoQuick = key;
          btn.dataset.eoQuickDynamic = "1";
          applyButtonScreenTip(btn, meta.label, "");
          btn.setAttribute("aria-label", meta.label);
          const icon = el("span", "eo-quick-icon");
          icon.dataset.icon = meta.icon;
          icon.setAttribute("aria-hidden", "true");
          btn.appendChild(icon);
          existing.set(key, btn);
        }
        if (btn) {
          btn.hidden = false;
          group.appendChild(btn);
        }
      }
      for (const [key, btn] of existing.entries()) {
        if (!activeSet.has(key)) {
          if (btn.dataset.eoQuickDynamic === "1") btn.remove();
          else btn.hidden = true;
        }
      }
      bindQuickButtons();
      host.__CONSORSOFFICE_ICONS__?.applyIcons?.(document, group);
      return;
    }
    if (document.querySelector("#eo-titlebar .eo-titlebar-quick")?.closest?.(".eo-qat-below")) {
      placeQuickGroup(document.querySelector("#eo-titlebar .eo-titlebar-quick"), false);
    }
    const opts = host.__CONSORSOFFICE_DOC_OPTIONS__;
    const group = document.querySelector("#eo-titlebar .eo-titlebar-quick");
    const below = document.getElementById("eo-quick-below");
    if (!group && !below) return;
    const shown = opts?.showQuickToolbar ? opts.showQuickToolbar() !== false : true;
    const position = opts?.quickToolbarPosition?.() === "below" ? "below" : "above";
    const showLabels = opts?.quickShowLabels?.() === true;
    const activeOrder = opts?.quickCommands ? opts.quickCommands() : null;
    const hidden = new Set(opts?.hiddenQuickCommands?.() || []);
    const fallbackKeys = ["new", "open", "save", "undo", "redo", "print"].filter((k) => !hidden.has(k));
    const keys = Array.isArray(activeOrder) ? activeOrder : fallbackKeys;
    const desired = new Set(keys);
    if (group) {
      group.hidden = !(shown && position === "above");
      group.classList.toggle("eo-quick-with-labels", showLabels);
      const existing = new Map();
      for (const btn of Array.from(group.querySelectorAll("[data-eo-quick]"))) {
        existing.set(btn.dataset.eoQuick, btn);
      }
      for (const sep of Array.from(group.querySelectorAll("[data-eo-quick-sep]"))) sep.remove();
      for (const key of keys) {
        if (key === "separator") {
          group.appendChild(createQuickSeparator());
          continue;
        }
        let btn = existing.get(key);
        if (!btn) {
          btn = createQuickButton(key, "eo-quick");
          existing.set(key, btn);
        }
        btn.hidden = false;
        syncQuickButtonLabel(btn, key, showLabels);
        group.appendChild(btn);
      }
      for (const [key, btn] of existing.entries()) {
        if (desired.has(key)) continue;
        if (btn.dataset.eoQuickDynamic === "1") btn.remove();
        else btn.hidden = true;
      }
      bindQuickButtons();
      host.__CONSORSOFFICE_ICONS__?.applyIcons?.(document, group);
    }
    if (below) {
      below.hidden = !(shown && position === "below");
      below.classList.toggle("eo-quick-with-labels", showLabels);
      if (below.hidden) {
        below.replaceChildren?.();
      } else {
        const nodes = [];
        for (const key of keys) {
          if (key === "separator") {
            nodes.push(createQuickSeparator());
            continue;
          }
          const btn = createQuickButton(key, "eo-quick-below");
          syncQuickButtonLabel(btn, key, showLabels);
          nodes.push(btn);
        }
        below.replaceChildren?.(...nodes);
        bindQuickButtons();
        host.__CONSORSOFFICE_ICONS__?.applyIcons?.(document, below);
      }
    }
  }

  function buildTabs(module) {
    const list = document.getElementById("eo-ribbon-tabs");
    if (!list) return;
    while (list.firstChild) list.firstChild.remove();
    const tabs = moduleTabEntries(module);
    const ariaName = module === "PAGES" ? "Pages 문서" : module === "DOC" ? "문서" : module === "SHEET" ? "스프레드시트" : "프레젠테이션";
    list.setAttribute("aria-label", `${ariaName} 리본 탭`);
    for (const [key, label, isCustom] of tabs) {
      const btn = el("button", "eo-ribbon-tab", label);
      btn.type = "button";
      btn.setAttribute("role", "tab");
      btn.id = `eo-ribbon-tab-${module.toLowerCase()}-${key}`;
      btn.dataset.ribbonTab = key;
      if (isCustom) btn.dataset.ribbonCustomTab = "true";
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
    const backstage = host.__CONSORSOFFICE_FILE_BACKSTAGE__;
    if (backstage) {
      backstage.toggle();
      return;
    }
    const item = document.querySelector('.studio-menubar .menu-item[data-menu="file"]');
    const title = item?.querySelector(":scope > .menu-title");
    if (!item || !title) return;
    if (item.classList.contains("open")) {
      host.__CONSORSOFFICE_CLOSE_MENUS__?.(document);
      return;
    }
    title.click();
    const first = item.querySelector(".menu-dropdown .md-item, .menu-dropdown .md-sub");
    if (first?.focus) first.focus();
  }

  function selectTab(module, key, options) {
    if (module === "DOC") {
      const validTabs = orderedDocTabs();
      if (!validTabs.some(([name]) => name === key)) return;
    } else if (!tabExistsInModule(module, key)) {
      return;
    }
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
    host.__CONSORSOFFICE_RIBBON_HOME__?.apply?.(module, key);
    applyHomeRibbonCustomization(module, key);
    syncQuickVisibility();
    host.__CONSORSOFFICE_RIBBON_TABS__?.sync?.(module, key);
    if (module === "DOC") syncDocHomeCustomGroups();
    if (options?.focusTab) list?.querySelector(`.eo-ribbon-tab[data-ribbon-tab="${key}"]`)?.focus?.();
  }

  function buildRibbonButtonNode(item, compact) {
    const classes = ["eo-ribbon-btn"];
    if (compact) classes.push("eo-ribbon-btn-compact");
    else if (String(item.label).includes("\n")) classes.push("eo-ribbon-btn-multiline");
    const btn = el("button", classes.join(" "));
    btn.type = "button";
    const ariaLabel = item.label.replace(/\s+/g, " ").trim();
    btn.setAttribute("aria-label", ariaLabel);
    const shortcut = shortcutForTarget(item.target);
    applyButtonScreenTip(btn, ariaLabel, shortcut);
    btn.dataset.eoRibbonTarget = item.target;
    btn.dataset.eoRibbonCommand = item.label;
    if (item.customCommandId) btn.dataset.eoCustomCommandId = item.customCommandId;
    if (item.needs) btn.dataset.eoRibbonNeeds = item.needs;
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
      if (item.dropdownCommand) {
        btn.dataset.eoRibbonMenu = item.dropdownCommand;
        btn.setAttribute("aria-haspopup", "menu");
        btn.setAttribute("aria-expanded", "false");
      }
    }
    btn.addEventListener("click", (ev) => {
      const targetSelector = btn.dataset.eoRibbonTarget;
      const menuCommand = btn.dataset.eoRibbonMenu;
      if (menuCommand && ev.target?.closest?.(".eo-ribbon-btn-caret")) {
        host.__CONSORSOFFICE_COMMAND_REGISTRY__?.tryRun?.(menuCommand, { button: btn });
        return;
      }
      if (String(targetSelector || "").startsWith("eo-action:")) {
        host.__CONSORSOFFICE_RIBBON_TABS__?.runAction?.(targetSelector.slice(10), btn);
        return;
      }
      if (String(targetSelector || "").startsWith("command:")) {
        host.__CONSORSOFFICE_COMMAND_REGISTRY__?.tryRun?.(targetSelector.slice(8), { button: btn });
        return;
      }
      const target = findTarget(targetSelector);
      if (!targetUnavailable(target, pagesAllowsHiddenProxy(targetSelector))) target.click();
    });
    return btn;
  }

  function buildCustomGroupNode(module, grpDef, isHome) {
    const customizer = host.__CONSORSOFFICE_RIBBON_CUSTOMIZER__;
    const groupEl = el(
      "div",
      isHome ? "tb-group eo-home-group eo-ribbon-custom-home-group" : "eo-ribbon-tab-group eo-ribbon-custom-group",
    );
    groupEl.setAttribute("role", "group");
    groupEl.setAttribute("aria-label", grpDef.label);
    groupEl.title = grpDef.label;
    groupEl.dataset.ribbonCustomGroup = grpDef.id;
    const row = el("div", "eo-ribbon-tab-group-row");
    for (const cm of grpDef.commands || []) {
      const meta = customizer?.getCommandById?.(module, cm.id);
      if (!meta) continue;
      row.appendChild(
        buildRibbonButtonNode(
          {
            label: cm.label || meta.label,
            icon: cm.icon || meta.icon,
            target: meta.target,
            dropdown: meta.dropdown,
            dropdownCommand: meta.dropdownCommand,
            customCommandId: cm.id,
          },
          false,
        ),
      );
    }
    groupEl.appendChild(row);
    return groupEl;
  }

  function applyBodyGroupCustomization(module, key, body) {
    if ((module !== "SHEET" && module !== "SLIDE") || key === "home") return;
    for (const old of [...body.querySelectorAll(":scope > .eo-ribbon-custom-group")]) old.remove();
    for (const node of [...body.querySelectorAll(":scope > .eo-ribbon-tab-group")]) {
      node.removeAttribute?.("data-eo-ribbon-custom-hidden");
      delete node.dataset.eoRibbonCustomHidden;
      const base = node.dataset.eoRibbonGroupLabel || node.getAttribute("aria-label") || "";
      if (base) {
        node.dataset.eoRibbonGroupLabel = base;
        node.setAttribute("aria-label", base);
        node.title = base;
      }
    }
    const resolved = getModuleRibbonState(module);
    const tabDef = resolved?.find((t) => t.id === key);
    if (!tabDef) return;

    if (tabDef.custom) {
      for (const grp of tabDef.groups) {
        if (!grp.hidden) body.appendChild(buildCustomGroupNode(module, grp, false));
      }
      return;
    }

    const existing = new Map();
    for (const node of [...body.querySelectorAll(":scope > .eo-ribbon-tab-group")]) {
      const base = node.dataset.eoRibbonGroupLabel || node.getAttribute("aria-label") || "";
      if (base && !existing.has(base)) existing.set(base, node);
    }
    const orderedNodes = [];
    const knownLabels = new Set();
    for (const grp of tabDef.groups) {
      if (grp.custom) {
        orderedNodes.push(buildCustomGroupNode(module, grp, false));
        continue;
      }
      const label = grp.defaultLabel || grp.ariaLabel;
      if (label) knownLabels.add(label);
      const node = existing.get(label);
      if (!node) continue;
      if (grp.hidden) {
        node.dataset.eoRibbonCustomHidden = "true";
      } else {
        node.setAttribute("aria-label", grp.label);
        node.title = grp.label;
        orderedNodes.push(node);
      }
    }
    for (const [label, node] of existing) {
      if (label && !knownLabels.has(label)) orderedNodes.push(node);
    }
    for (const node of orderedNodes) body.appendChild(node);
  }

  function homeGroupTargets(module) {
    const map = new Map();
    if (module === "SHEET") {
      const bar = document.getElementById("icon-toolbar");
      if (!bar) return map;
      const add = (key, selector) => {
        const found = bar.querySelector(selector);
        const node = found?.closest?.(".tb-group") || found;
        if (node) map.set(key, [node]);
      };
      add("clipboard", "#btn-sheet-paste");
      add("cells", "#btn-sheet-home-cells");
      add("font", ".eo-home-sheet-font");
      add("alignment", ".eo-home-sheet-align");
      add("number", ".eo-home-sheet-numfmt");
      add("conditional-format", ".eo-home-sheet-cfgroup");
      add("calculations", ".eo-home-sheet-calc");
      add("editing", ".eo-home-sheet-quick");
      return map;
    }
    if (module === "SLIDE") {
      const bar = document.getElementById("slide-toolbar");
      if (!bar) return map;
      const track = bar.querySelector(".tb-scroll-track") || bar;
      const groups = [...track.querySelectorAll(".tb-group")];
      const clipboard = groups.find((g) => g.querySelector('[data-studio-cmd^="clip-"]')) || groups[0];
      const slide = groups.find((g) => g.querySelector("#btn-add-slide"));
      const show = groups.find((g) => g.querySelector("#btn-slide-show"));
      const styles = document.getElementById("slide-style-bar");
      const shape = groups.find((g) => g.querySelector("#eo-home-slide-shapes")) || (styles ? [...styles.querySelectorAll(".tb-group")].find((g) => g.querySelector("#eo-home-slide-shapes")) : null);
      const font = styles?.querySelector(".eo-home-slide-font-stack") || bar.querySelector(".eo-home-slide-font-stack");
      const para = styles?.querySelector(".eo-home-slide-para-stack") || bar.querySelector(".eo-home-slide-para-stack");
      const field = track.querySelector(":scope > .sb-field-grid") || bar.querySelector(".sb-field-grid");
      if (clipboard) map.set("clipboard", [clipboard]);
      if (slide || field) map.set("slides", [slide, field].filter(Boolean));
      if (font) map.set("font", [font]);
      if (para) map.set("paragraph", [para]);
      if (shape) map.set("drawing", [shape]);
      if (show) map.set("slideshow", [show]);
      return map;
    }
    return map;
  }

  function reorderHomeGroups(module, bar, orderedItems, targets) {
    if (!bar) return;
    const track = module === "SLIDE" ? (bar.querySelector(".tb-scroll-track") || bar) : bar;
    const styles = module === "SLIDE" ? (document.getElementById("slide-style-bar") || track.querySelector("#slide-style-bar")) : null;
    if (module === "SHEET") {
      const mapped = new Set();
      for (const nodes of targets.values()) for (const n of nodes) mapped.add(n);
      const mappedChildren = [...track.children].filter((c) => mapped.has(c));
      const marker = mappedChildren.length ? mappedChildren[mappedChildren.length - 1].nextSibling : null;
      for (const item of orderedItems) {
        for (const node of item.nodes) track.insertBefore(node, marker);
      }
      return;
    }
    const stackNodes = [];
    const trackNodes = [];
    const seen = new Set();
    const pushTrack = (node) => {
      if (!node || seen.has(node)) return;
      seen.add(node);
      trackNodes.push(node);
    };
    for (const item of orderedItems) {
      for (const node of item.nodes) {
        if (styles && styles.contains(node) && node !== styles) {
          stackNodes.push(node);
          pushTrack(styles);
        } else {
          pushTrack(node);
        }
      }
    }
    if (styles) {
      const children = [...styles.children];
      const stackSet = new Set(stackNodes);
      const last = [...children].reverse().find((c) => stackSet.has(c));
      const marker = last ? last.nextSibling : null;
      for (const node of stackNodes) styles.insertBefore(node, marker);
    }
    const meta = track.querySelector("#slide-meta-status");
    for (const node of trackNodes) track.insertBefore(node, meta || null);
  }

  function applyHomeRibbonCustomization(module, key) {
    for (const old of [...document.querySelectorAll(".eo-ribbon-custom-home-group")]) old.remove();
    if ((module !== "SHEET" && module !== "SLIDE") || key !== "home") return;
    const bar = module === "SHEET"
      ? (document.querySelector("#icon-toolbar .tb-scroll-track") || document.getElementById("icon-toolbar"))
      : document.getElementById("slide-toolbar");
    if (!bar) return;
    const targets = homeGroupTargets(module);
    const customizer = host.__CONSORSOFFICE_RIBBON_CUSTOMIZER__;
    const defaults = customizer?.getDefaultTree?.(module) || [];
    const defaultLabels = new Map();
    for (const grp of defaults.find((t) => t.id === "home")?.groups || []) {
      defaultLabels.set(grp.id, grp.label);
    }
    for (const [id, nodes] of targets) {
      const fallback = defaultLabels.get(id);
      for (const node of nodes) {
        node.removeAttribute?.("data-eo-ribbon-custom-hidden");
        delete node.dataset.eoRibbonCustomHidden;
        if (!node.dataset.eoRibbonGroupLabel && node.getAttribute("aria-label")) {
          node.dataset.eoRibbonGroupLabel = node.getAttribute("aria-label");
        }
        if (fallback !== undefined) {
          node.setAttribute("aria-label", fallback);
          node.title = fallback;
          node.setAttribute("role", "group");
        }
      }
    }
    if (host.__CONSORSOFFICE_RIBBON_HOME__?.decorateHome) {
      host.__CONSORSOFFICE_RIBBON_HOME__.decorateHome(module);
    }
    if (!hasModuleCustomRibbon(module)) return;
    const resolved = getModuleRibbonState(module);
    const homeTab = resolved?.find((t) => t.id === "home");
    if (!homeTab) return;

    const orderedItems = [];
    for (const grp of homeTab.groups) {
      if (grp.hidden) {
        for (const node of targets.get(grp.id) || []) {
          node.dataset.eoRibbonCustomHidden = "true";
        }
        continue;
      }
      if (grp.custom) {
        const customNode = buildCustomGroupNode(module, grp, true);
        orderedItems.push({ nodes: [customNode] });
        continue;
      }
      const nodes = targets.get(grp.id);
      if (!nodes || !nodes.length) continue;
      for (const node of nodes) {
        node.setAttribute("aria-label", grp.label);
        node.title = grp.label;
      }
      orderedItems.push({ nodes });
    }
    reorderHomeGroups(module, bar, orderedItems, targets);
    for (const item of orderedItems) {
      for (const node of item.nodes) {
        if (node.classList?.contains("eo-ribbon-custom-home-group")) {
          host.__CONSORSOFFICE_ICONS__?.applyIcons?.(document, node);
        }
      }
    }
  }

  function renderTabBody(module, key) {
    const body = document.getElementById("eo-ribbon-tab-body");
    if (!body) return;
    const signature = `${module}:${key}`;
    if (renderedTab !== signature) {
      const parked = document.getElementById("btn-slide-anim-painter");
      const slot = document.getElementById("eo-slide-anim-copy-slot");
      if (parked && slot && body.contains(parked)) slot.appendChild(parked);
      clearTargetCache();
      renderedTab = signature;
      while (body.firstChild) body.firstChild.remove();
      body.setAttribute("aria-labelledby", `eo-ribbon-tab-${module.toLowerCase()}-${key}`);
      const groups = (module === "PAGES" ? host.__CONSORSOFFICE_PAGES_COMMANDS__?.PAGES_TAB_GROUPS?.[key] : null)
        || TAB_GROUPS[module]?.[key]
        || [];
      for (const groupDef of groups) {
        const groupEl = el("div", "eo-ribbon-tab-group");
        groupEl.setAttribute("role", "group");
        groupEl.setAttribute("aria-label", groupDef.label);
        groupEl.title = groupDef.label;
        groupEl.dataset.eoRibbonGroupLabel = groupDef.label;
        const row = el("div", "eo-ribbon-tab-group-row");
        for (const item of groupDef.items) {
          if (Array.isArray(item.stack)) {
            const col = el("div", "eo-ribbon-btn-stack");
            for (const sub of item.stack) col.appendChild(buildRibbonButtonNode(sub, true));
            row.appendChild(col);
          } else {
            row.appendChild(buildRibbonButtonNode(item, false));
          }
        }
        groupEl.appendChild(row);
        body.appendChild(groupEl);
      }
      host.__CONSORSOFFICE_RIBBON_HOME__?.decorateTab?.(module, key, body);
      host.__CONSORSOFFICE_RIBBON_TABS__?.decorateTab?.(module, key, body);
      host.__CONSORSOFFICE_DOC_IDENTICAL__?.decorateTab?.(module, key, body);
      host.__CONSORSOFFICE_SHEET_IDENTICAL__?.decorateTab?.(module, key, body);
      host.__CONSORSOFFICE_SLIDE_IDENTICAL__?.decorateTab?.(module, key, body);
      // PD-1143: reconcile DOC built-in and custom tabs against user ribbonConfig (custom tabs/groups, renamed or removed groups, group order).
      if (module === "DOC" && key !== "home") {
        const tabCfg = docTabConfig(key);
        if (tabCfg) {
          if (!tabCfg.builtin) {
            body.replaceChildren();
            for (const gDef of tabCfg.groups || []) body.appendChild(buildCustomGroupElement(gDef));
          } else {
            const existingByLabel = new Map();
            for (const child of Array.from(body.children)) {
              const lbl = child.getAttribute?.("aria-label") || "";
              if (lbl && !existingByLabel.has(lbl)) existingByLabel.set(lbl, child);
            }
            const nextNodes = [];
            for (const gDef of tabCfg.groups || []) {
              if (gDef.builtin) {
                const node = existingByLabel.get(gDef.builtinKey);
                if (node) {
                  node.setAttribute("aria-label", gDef.label);
                  node.title = gDef.label;
                  nextNodes.push(node);
                }
              } else {
                nextNodes.push(buildCustomGroupElement(gDef));
              }
            }
            body.replaceChildren(...nextNodes);
          }
        }
      }
      host.__CONSORSOFFICE_ICONS__?.applyIcons?.(document, body);    }
    applyBodyGroupCustomization(module, key, body);
    host.__CONSORSOFFICE_ICONS__?.applyIcons?.(document, body);
    const isHome = key === "home";
    body.hidden = isHome;
    syncRibbonCommands();
  }

  function syncRibbonCommands() {
    for (const btn of document.querySelectorAll("#eo-ribbon-tab-body .eo-ribbon-btn")) {
      if (btn.dataset.eoRibbonNeeds) {
        host.__CONSORSOFFICE_SLIDE_IDENTICAL__?.updateNeeds?.(btn);
        continue;
      }
      const targetSelector = btn.dataset.eoRibbonTarget;
      if (String(targetSelector || "").startsWith("eo-action:")) continue;
      if (String(targetSelector || "").startsWith("command:")) {
        const disabled = !host.__CONSORSOFFICE_COMMAND_REGISTRY__?.has?.(targetSelector.slice(8));
        if (btn.disabled !== disabled) btn.disabled = disabled;
        continue;
      }
      const target = findTarget(targetSelector);
      const disabled = targetUnavailable(target, pagesAllowsHiddenProxy(targetSelector));
      if (btn.disabled !== disabled) btn.disabled = disabled;
      if (target && target.getAttribute) {
        const pressed = target.getAttribute("aria-pressed") ?? target.getAttribute("aria-checked");
        if (pressed === "true" || pressed === "false") {
          if (btn.getAttribute("aria-pressed") !== pressed) btn.setAttribute("aria-pressed", pressed);
        }
      }
    }
    host.__CONSORSOFFICE_DOC_IDENTICAL__?.sync?.(currentModule, activeTab);
    host.__CONSORSOFFICE_SHEET_IDENTICAL__?.sync?.(currentModule, activeTab);
    host.__CONSORSOFFICE_SLIDE_IDENTICAL__?.sync?.(currentModule, activeTab);
    host.__CONSORSOFFICE_RIBBON_TABS__?.sync?.();
    host.__CONSORSOFFICE_DOC_SPLIT__?.syncControls?.();
    host.__CONSORSOFFICE_SHEET_SPLIT__?.syncControls?.();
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
        if (g.classList.contains("eo-home-group")) {
          if (g.getAttribute("aria-label")) setGroupLabel(g, g.getAttribute("aria-label"));
          continue;
        }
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
      for (const g of groups) {
        if (g.classList.contains("eo-home-group")) continue;
        let label = g.getAttribute("aria-label") || GROUP_LABELS.mode;
        if (g.querySelector('[data-studio-cmd^="clip-"], #btn-slide-format-painter')) label = GROUP_LABELS.clipboard;
        else if (g.querySelector("#btn-add-slide")) label = GROUP_LABELS.slide;
        else if (g.querySelector("#btn-slide-show")) label = "슬라이드 쇼";
        setGroupLabel(g, label);
      }
      setGroupLabel(slideBar.querySelector(".sb-field-grid"), GROUP_LABELS.slide);
    }
    const slideStyleBar = document.getElementById("slide-style-bar");
    if (slideStyleBar) {
      const groups = [...slideStyleBar.querySelectorAll(".sb-group")];
      for (const g of groups) {
        if (g.closest(".eo-home-group")) continue;
        let label = GROUP_LABELS.font;
        if (g.closest(".eo-home-slide-para-stack")) {
          label = g.querySelector('[data-icon="align-left"], [data-studio-cmd*="align"]') ? GROUP_LABELS.align : GROUP_LABELS.paragraph;
        } else if (g.closest(".eo-home-slide-font-stack")) {
          label = GROUP_LABELS.font;
        } else if (g.querySelector('[data-icon="text-color"]')) {
          label = GROUP_LABELS.color;
        } else if (g.querySelector('[data-icon="align-left"]')) {
          label = GROUP_LABELS.align;
        }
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

  let ribbonCtxMenu = null;
  function closeRibbonContextMenu() {
    if (ribbonCtxMenu) ribbonCtxMenu.hidden = true;
  }

  function openRibbonContextMenu(ev) {
    if (currentModule !== "SHEET" && currentModule !== "SLIDE") return;
    ev.preventDefault?.();
    if (!ribbonCtxMenu) {
      ribbonCtxMenu = el("div", "context-menu eo-ribbon-ctx-menu");
      ribbonCtxMenu.id = "eo-ribbon-context-menu";
      ribbonCtxMenu.setAttribute("role", "menu");
      ribbonCtxMenu.setAttribute("aria-label", "리본 메뉴");
      const item = el("button", "md-item");
      item.type = "button";
      item.id = "eo-ribbon-ctx-customize";
      item.setAttribute("role", "menuitem");
      const lbl = el("span", "md-label", "리본 메뉴 사용자 지정…");
      item.appendChild(lbl);
      item.addEventListener("click", () => {
        closeRibbonContextMenu();
        const opts = host.__CONSORSOFFICE_OFFICE_OPTIONS__;
        if (currentModule === "SHEET") opts?.openSheetOptions?.({ document, tab: "ribbon" });
        else if (currentModule === "SLIDE") opts?.openSlideOptions?.({ document, tab: "ribbon" });
      });
      ribbonCtxMenu.appendChild(item);
      document.body?.appendChild?.(ribbonCtxMenu);
      document.addEventListener("mousedown", (e) => {
        if (!ribbonCtxMenu?.hidden && !ribbonCtxMenu.contains?.(e.target)) closeRibbonContextMenu();
      }, true);
      document.addEventListener("keydown", (e) => {
        if (!ribbonCtxMenu?.hidden && e.key === "Escape") closeRibbonContextMenu();
      });
    }
    const x = Math.max(0, Math.round(ev.clientX || 0));
    const y = Math.max(0, Math.round(ev.clientY || 0));
    ribbonCtxMenu.style.left = `${x}px`;
    ribbonCtxMenu.style.top = `${y}px`;
    ribbonCtxMenu.hidden = false;
  }

  function bindTabs() {
    const list = document.getElementById("eo-ribbon-tabs");
    if (!list || list.dataset.eoBound === "true") return;
    list.dataset.eoBound = "true";
    list.addEventListener("keydown", (ev) => handleTabKeydown(ev, list, currentModule));
    list.addEventListener("contextmenu", (ev) => {
      if (currentModule === "DOC") {
        ev.preventDefault?.();
        const editor = document.getElementById("doc-editor");
        host.__CONSORSOFFICE_DOC_WORD_COMMANDS__?.run?.("doc-options-ribbon", { document, editor });
        return;
      }
      openRibbonContextMenu(ev);
    });
    document.getElementById("eo-ribbon-tab-body")?.addEventListener("contextmenu", openRibbonContextMenu);
  }

  function observeChrome() {
    if (bound) return;
    bound = true;
    const icons = host.__CONSORSOFFICE_ICONS__;
    icons?.applyIcons?.(document);
    bindQuickButtons();
    bindTabs();
    host.__CONSORSOFFICE_COMMAND_REGISTRY__?.onChange?.(() => syncRibbonCommands());
    // WebKit on macOS does not focus a button clicked with a pointer: move focus to the pressed ribbon control
    // before its click handler runs so a dialog opened from it returns focus to that control when it closes.
    document.addEventListener?.("click", (ev) => {
      const btn = ev.target?.closest?.("#eo-ribbon-tabs .eo-ribbon-tab, #eo-ribbon-tab-body button, #eo-titlebar button, #eo-qat-below button, #icon-toolbar button, #doc-style-bar button, #slide-toolbar button, #slide-style-bar button");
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
        clearTargetCache();
        if (scheduled) return;
        scheduled = true;
        scheduleFrame(() => {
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
      if (openFile) host.__CONSORSOFFICE_CLOSE_MENUS__?.(document);
      currentModule = null;
      host.__CONSORSOFFICE_RIBBON_HOME__?.apply?.(null, null);
      return;
    }
    const key = ribbonKeyOf(module);
    const changed = currentModule !== key;
    currentModule = key;
    if (changed) activeTab = "home";
    if (key === "DOC" && activeTab !== "file" && hiddenDocTabs().has(activeTab)) activeTab = fallbackVisibleDocTab();
    if ((key === "SHEET" || key === "SLIDE") && activeTab !== "file") {
      const visibleEntries = moduleTabEntries(key);
      if (!visibleEntries.some(([k]) => k === activeTab)) activeTab = fallbackVisibleTab(key);
    }
    bindOptionChanges();
    app.dataset.eoRibbonChrome = "true";
    app.dataset.eoRibbonTab = activeTab;
    if (tabs) tabs.hidden = false;
    if (changed || !tabs?.querySelector(".eo-ribbon-tab")) buildTabs(key);
    syncQuickVisibility();
    syncModuleIcon(key);
    syncQuickTitles(key);
    annotateGroups();
    markDropdowns();
    selectTab(key, activeTab);
    syncTitle();
    if (key === "SHEET" || key === "SLIDE") {
      host.__CONSORSOFFICE_OFFICE_OPTIONS__?.syncModuleDomOptions?.(key, document);
    }
    host.__CONSORSOFFICE_A11Y_CHECK__?.syncStatusBar?.();
    syncScreenTips();
  }

  host.__CONSORSOFFICE_RIBBON_CHROME__ = { apply, selectTab, syncTitle, TABS };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
