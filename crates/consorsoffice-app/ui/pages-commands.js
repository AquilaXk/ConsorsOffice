(function (host) {
  "use strict";

  // The Pages document window's own commands and names (PD-399). The commands are thin calls on what the document editor
  // already has: 하이라이트 is the 형광펜 of the style bar, and the three 대문자 choices set the 작은 대문자 and 모두 대문자 bits
  // of the packed text effects that the font dialog sets (`doc-text-fx.js`). The date and time, the bookmark, the watermark
  // and the picture layout commands are the word processor's (`doc-word-*.js`); `doc-word-commands.js` lets this window run them.
  // What `.pages` cannot hold of them is counted by the save warnings (`doc_save_loss`, `pages_write_loss`).

  const CAPS = { none: {}, all: { allCaps: true }, small: { smallCaps: true } };

  function setCapitals(kind, env) {
    const fx = host.__CONSORSOFFICE_DOC_TEXT_FX__;
    if (!fx || !env.runs?.applyPatch) return;
    env.runs.applyPatch({ textfx: { mask: fx.maskOf(["smallcaps", "allcaps"]), value: fx.pack(CAPS[kind]) } });
  }

  const commands = host.__CONSORSOFFICE_DOC_WORD_COMMANDS__;
  commands?.register("home-highlight", (env) => env.runs?.toggleColor?.("highlight"));
  for (const kind of Object.keys(CAPS)) commands?.register("text-case-" + kind, (env) => setCapitals(kind, env));
  // A native menu action argument has no capital letters, so 위/아래 has a second name for the word processor's `image-wrap-topBottom`.
  commands?.register("image-wrap-top-bottom", (env) => commands.run("image-wrap-topBottom", env));

  // Shared ribbon command names aligned with the reference app (PD-1097); Pages-unique commands keep their entries.
  const PALETTE_TITLES = Object.freeze({
    "home-bold": "굵게",
    "home-italic": "기울임꼴",
    "home-underline": "밑줄",
    "insert-shape": "도형",
    "insert-link": "링크",
    "mod-toc": "목차",
    "mod-footnote": "각주 삽입",
    "layout-paper": "페이지 설정",
    "review-comment": "새 메모",
    "review-stats": "단어 수",
  });
  const PALETTE_KEYS = Object.freeze({ "review-stats": "⇧⌘W", "review-comment": "⇧⌘K" });
  const PALETTE_EXTRA = Object.freeze([
    { id: "edit:pages-paste-match", title: "붙여넣기 및 스타일 일치", keys: "⌥⇧⌘V", section: "편집", english: "paste and match style" },
    { id: "edit:pages-delete", title: "삭제", keys: "", section: "편집", english: "delete" },
    { id: "page:break", title: "페이지 나누기", keys: "⌘Enter", section: "삽입", english: "page break" },
    { id: "insert:datetime", title: "날짜 및 시간…", keys: "", section: "삽입", english: "date time" },
    { id: "insert:pages-bookmark", title: "책갈피…", keys: "⌥⌘B", section: "삽입", english: "bookmark" },
    { id: "format:font-dialog", title: "글꼴…", keys: "⌘T", section: "서식", english: "font window" },
    { id: "format:highlight", title: "텍스트 강조 색", keys: "⇧⌘H", section: "서식", english: "highlight" },
    { id: "format:case-none", title: "대문자: 없음", keys: "", section: "서식", english: "capitalization none" },
    { id: "format:case-all", title: "대문자: 모두 대문자", keys: "", section: "서식", english: "capitalization all caps" },
    { id: "format:case-small", title: "대문자: 작은 대문자", keys: "", section: "서식", english: "capitalization small caps" },
    { id: "format:case-title", title: "대문자: 첫 글자만 대문자", keys: "", section: "서식", english: "capitalization title case" },
    { id: "arrange:watermark", title: "워터마크…", keys: "", section: "정렬", english: "watermark" },
    { id: "insert:doc-textbox", title: "텍스트 상자", keys: "", section: "삽입", english: "text box" },
    { id: "format:image-mask-shape", title: "도형으로 마스크…", keys: "", section: "서식", english: "mask with shape" },
    { id: "format:image-mask-selection", title: "선택 항목으로 마스크", keys: "", section: "서식", english: "mask with selection" },
    { id: "arrange:front", title: "맨 앞으로 가져오기", keys: "⇧⌘F", section: "정렬", english: "bring to front" },
    { id: "arrange:back", title: "맨 뒤로 보내기", keys: "⇧⌘B", section: "정렬", english: "send to back" },
    { id: "view:pages-layout", title: "레이아웃 보기", keys: "⇧⌘L", section: "보기", english: "show layout" },
    { id: "view:pages-ruler", title: "눈금자", keys: "⌘R", section: "보기", english: "show ruler" },
  ]);
  // The key bindings with `flavor: "pages"` (`ribbon-catalog.js`) by action name, each running the native menu item of the same command.
  const SHORTCUT_ITEMS = Object.freeze({
    "pages-font-window": "format:font-dialog",
    "pages-highlight": "format:highlight",
    "pages-bookmark": "insert:pages-bookmark",
    "pages-paste-match": "edit:pages-paste-match",
    "pages-word-count": "tool:review-stats",
    "pages-marks": "view:para-marks",
    "pages-comment": "tool:review-comment",
    "pages-ruler": "view:pages-ruler",
  });

  // The command search entries only this window has; `run` runs a native menu item (`runNativeMenu` of app.js), `fmt` writes a key.
  const paletteItems = (fmt, run) =>
    PALETTE_EXTRA.map(({ id, title, keys, section, english }) => ({ id: "pages:" + id, module: "DOC", title, shortcut: fmt(keys), searchKey: section + " " + title + " " + english + " " + fmt(keys), run: () => run(id) }));
  const shortcutActions = (run) => Object.fromEntries(Object.entries(SHORTCUT_ITEMS).map(([action, id]) => [action, () => void run(id)]));

  // Pages ribbon command/group helpers.
  const pCmd = (label, icon, target, options) => ({
    label,
    icon,
    target,
    dropdown: Boolean(options && options.dropdown),
    needs: (options && options.needs) || "",
    dropdownCommand: (options && options.dropdownCommand) || "",
  });
  const pGroup = (label, items) => ({ label, items });
  const pToolbar = (attr, value) => `#icon-toolbar [${attr}="${value}"]`;
  const pMenu = (cmdName) => `.md-item[data-studio-menu-cmd="${cmdName}"]`;
  const pCommand = (id) => `command:${id}`;

  // Pages ribbon groups: 10-tab reference app (Word) layout, icons and Korean wording (PD-1097),
  // preserving Pages-unique commands (구역 나누기, 잠금, 패널 토글) in reference app style.
  const PAGES_TAB_GROUPS = Object.freeze({
    insert: [
      pGroup("페이지", [
        pCmd("새 페이지", "new-page", pMenu("doc-mod-page-break")),
        pCmd("페이지\n나누기", "layout-breaks", pMenu("doc-mod-page-break")),
        pCmd("구역\n나누기", "layout-breaks", pMenu("section-break-next-page")),
      ]),
      pGroup("표", [
        pCmd("표", "table", pToolbar("data-studio-cmd", "insert-table"), { dropdown: true }),
        pCmd("그림", "image", pToolbar("data-studio-cmd", "insert-image"), { dropdown: true }),
        pCmd("클립아트", "clipart", pCommand("doc.clipart-gallery")),
        pCmd("도형", "shape", pToolbar("data-studio-cmd", "insert-shape"), { dropdown: true }),
        pCmd("차트", "chart-bar", pMenu("insert-chart"), { dropdown: true }),
      ]),
      pGroup("링크", [
        pCmd("링크", "link", pToolbar("data-studio-cmd", "insert-link")),
        pCmd("책갈피", "bookmark", pMenu("insert-bookmark")),
      ]),
      pGroup("머리글 및 바닥글", [
        pCmd("머리글", "header", pToolbar("data-studio-cmd", "mod-header"), { dropdown: true }),
        pCmd("바닥글", "footer", pToolbar("data-studio-cmd", "mod-footer"), { dropdown: true }),
        pCmd("페이지\n번호", "hash", pMenu("mod-footer"), { dropdown: true }),
      ]),
      pGroup("텍스트", [
        pCmd("텍스트\n상자", "text-box", pMenu("insert-textbox"), { dropdown: true }),
        pCmd("단락의 첫\n문자 장식", "drop-cap", pMenu("insert-dropcap-options"), { dropdown: true, needs: "doc-paragraph-text" }),
        pCmd("날짜 및\n시간", "datetime", pMenu("insert-datetime"), { dropdown: true }),
      ]),
      pGroup("기호", [
        pCmd("수식", "equation", pCommand("doc.insert-equation"), { dropdown: true, dropdownCommand: "doc.equation-gallery" }),
        pCmd("기호", "symbols", pToolbar("data-studio-cmd", "mod-symbol"), { dropdown: true }),
      ]),
      pGroup("배경", [
        pCmd("워터마크", "watermark", pMenu("layout-watermark"), { dropdown: true }),
      ]),
    ],
    design: [
      pGroup("페이지 배경", [
        pCmd("워터마크", "watermark", pMenu("layout-watermark"), { dropdown: true }),
        pCmd("페이지 색", "fill-color", pMenu("layout-page-color")),
        pCmd("페이지 테두리", "border-all", pMenu("layout-page-border")),
      ]),
    ],
    layout: [
      pGroup("페이지 설정", [
        pCmd("여백", "layout-margins", pMenu("layout-margins"), { dropdown: true }),
        pCmd("용지\n방향", "layout-orientation", pMenu("layout-orientation"), { dropdown: true }),
        pCmd("크기", "layout-size", pMenu("layout-paper"), { dropdown: true }),
        pCmd("단", "layout-columns", pMenu("layout-columns"), { dropdown: true }),
        pCmd("텍스트\n방향", "text-direction", pCommand("doc.text-direction"), { dropdown: true }),
        pCmd("나누기", "layout-breaks", pMenu("doc-mod-page-break"), { dropdown: true }),
        pCmd("줄 번호", "layout-line-numbers", pMenu("layout-linenumbers"), { dropdown: true }),
        pCmd("페이지\n설정", "layout-page-setup", pMenu("layout-paper")),
        pCmd("레이아웃\n설정", "layout-settings", pCommand("doc.layout-settings")),
      ]),
      pGroup("정렬", [
        pCmd("위치", "layout-position", pCommand("doc.position"), { dropdown: true, needs: "doc-object" }),
        pCmd("텍스트\n줄 바꿈", "layout-wrap", pMenu("image-wrap-square"), { dropdown: true, needs: "doc-object" }),
        pCmd("앞으로\n가져오기", "layout-forward", pMenu("doc-obj-forward"), { dropdown: true, needs: "doc-object" }),
        pCmd("뒤로\n보내기", "layout-backward", pMenu("doc-obj-backward"), { dropdown: true, needs: "doc-object" }),
        pCmd("맞춤", "layout-align", pMenu("doc-obj-align-left"), { dropdown: true }),
        pCmd("그룹", "layout-group", pMenu("doc-obj-group"), { dropdown: true, needs: "doc-object" }),
        pCmd("잠금", "lock", pMenu("doc-obj-lock"), { needs: "doc-object" }),
        pCmd("회전", "layout-rotate", pMenu("image-rotate-right"), { dropdown: true, needs: "doc-object" }),
        pCmd("선택 창", "layout-select-pane", pMenu("doc-obj-select-pane")),
      ]),
    ],
    reference: [
      pGroup("목차", [
        pCmd("목차", "toc", pMenu("pages-toc-doc"), { dropdown: true }),
        pCmd("목차\n업데이트", "toc-update", pMenu("doc-mod-toc-update"), { needs: "doc-toc" }),
      ]),
      pGroup("각주 표시", [
        pCmd("각주\n표시", "footnote", pMenu("note-show"), { dropdown: true }),
        pCmd("미주\n표시", "endnote", pMenu("note-show"), { dropdown: true }),
      ]),
      pGroup("각주", [
        pCmd("각주\n삽입", "footnote-insert", pToolbar("data-studio-cmd", "mod-footnote")),
        pCmd("이전\n각주", "chevron-left", pMenu("note-prev-footnote"), { needs: "doc-footnote" }),
        pCmd("다음\n각주", "chevron-right", pMenu("note-next-footnote"), { needs: "doc-footnote" }),
      ]),
      pGroup("미주", [
        pCmd("미주\n삽입", "endnote-insert", pToolbar("data-studio-cmd", "mod-endnote")),
        pCmd("이전\n미주", "chevron-left", pMenu("note-prev-endnote"), { needs: "doc-endnote" }),
        pCmd("다음\n미주", "chevron-right", pMenu("note-next-endnote"), { needs: "doc-endnote" }),
      ]),
      pGroup("캡션", [
        pCmd("캡션\n삽입", "caption", pMenu("insert-caption")),
      ]),
    ],
    review: [
      pGroup("검토", [
        pCmd("단어 수", "word-count", pMenu("review-stats")),
        pCmd("맞춤법 및\n문법 검사", "spell-check", pCommand("doc.spell-check"), { dropdown: true }),
        pCmd("번역", "translate", pCommand("doc.translate"), { dropdown: true }),
      ]),
      pGroup("메모", [
        pCmd("새 메모", "new-note", pMenu("review-comment")),
        pCmd("삭제", "note-delete", pMenu("comment-delete"), { dropdown: true, needs: "doc-comment" }),
        pCmd("이전", "comment-prev", pMenu("comment-prev"), { needs: "doc-comment" }),
        pCmd("다음", "comment-next", pMenu("comment-next"), { needs: "doc-comment" }),
      ]),
      pGroup("변경 내용", [
        pCmd("메모\n표시", "note-show", pMenu("comment-show")),
        pCmd("변경 내용\n추적", "revision-track", pMenu("review-track")),
        pCmd("변경 내용\n표시", "revision-show", pCommand("doc.markup-display"), { dropdown: true }),
      ]),
      pGroup("적용", [
        pCmd("적용", "accept", pMenu("review-accept"), { dropdown: true }),
        pCmd("취소", "reject", pMenu("review-reject"), { dropdown: true }),
        pCmd("이전", "revision-prev", pMenu("review-prev"), { needs: "doc-revision" }),
        pCmd("다음", "revision-next", pMenu("review-next"), { needs: "doc-revision" }),
      ]),
    ],
    view: [
      pGroup("보기 모드", [
        pCmd("인쇄\n모양", "doc-view-print", "#btn-doc-view-print"),
        pCmd("텍스트\n재정렬", "doc-reflow", "eo-action:doc-reading"),
        pCmd("여백없이\n보기", "doc-hide-margins", "eo-action:doc-reading"),
        pCmd("읽기\n모드", "doc-reading", pMenu("view-reading")),
        pCmd("발표\n모드", "doc-present", pMenu("view-fullscreen"), { dropdown: true }),
      ]),
      pGroup("확대/축소", [
        pCmd("확대/축소", "doc-zoom", pMenu("zoom-in"), { dropdown: true }),
        pCmd("100%", "doc-zoom-100", pMenu("view-zoom")),
        pCmd("한\n페이지", "doc-fit-page", pMenu("zoom-fit-page")),
        pCmd("두\n페이지", "doc-fit-two", pMenu("view-multipage")),
        pCmd("페이지\n너비", "doc-fit-width", pMenu("zoom-fit-width")),
      ]),
      pGroup("표시", [
        pCmd("눈금자", "doc-ruler", "eo-action:doc-ruler"),
        pCmd("눈금선", "doc-grid", "#btn-toggle-doc-grid"),
        pCmd("편안하게\n화면보기", "doc-comfort", pMenu("view-reading"), { dropdown: true }),
      ]),
      pGroup("패널", [
        pCmd("페이지\n썸네일", "sidebar", pMenu("view-page-thumbnails")),
        pCmd("목차\n보기", "toc", pMenu("view-pages-toc")),
        pCmd("레이아웃\n보기", "layout-settings", pMenu("pages-layout-view")),
        pCmd("서식\n패널", "styles", "eo-action:pages-format-sidebar"),
        pCmd("문서\n패널", "file-pages", "eo-action:pages-doc-sidebar"),
      ]),
      pGroup("창", [
        pCmd("새 창", "doc-window-new", pMenu("view-new-window")),
        pCmd("모두\n정렬", "doc-window-arrange", pMenu("view-arrange-all")),
        pCmd("나누기", "doc-window-split", pMenu("view-doc-split")),
        {
          stack: [
            pCmd("나란히 보기", "doc-window-side-by-side", pMenu("view-side-by-side")),
            pCmd("동시 스크롤", "doc-window-sync-scroll", pMenu("view-sync-scroll")),
            pCmd("창 위치 다시 정렬", "doc-window-reset-pos", pMenu("view-reset-window-pos")),
          ],
        },
        pCmd("창\n전환", "doc-window-switch", pCommand("doc.switch-windows"), { dropdown: true, dropdownCommand: "doc.switch-windows" }),
      ]),
    ],
    pen: [
      pGroup("펜 도구", [
        pCmd("형광펜", "pen-highlighter", pCommand("doc.pen.tool:highlighter")),
        pCmd("펜", "pen-felt", pCommand("doc.pen.tool:felt")),
        pCmd("자펜", "pen-ball", pCommand("doc.pen.tool:ball")),
        pCmd("지우개", "pen-eraser", pCommand("doc.pen.tool:eraser")),
        pCmd("모두\n지우기", "pen-clear", pCommand("doc.pen.clear"), { needs: "doc-ink" }),
      ]),
      pGroup("잉크", [
        pCmd("색", "pen-color", pCommand("doc.pen.color"), { dropdown: true }),
        pCmd("두께", "pen-width", pCommand("doc.pen.width"), { dropdown: true }),
        pCmd("잉크\n표시", "pen-ink-show", pCommand("doc.pen.show")),
      ]),
      pGroup("선택", [
        pCmd("올가미", "pen-lasso", pCommand("doc.pen.lasso")),
      ]),
    ],
    ai: [
      pGroup("AI 도구", [
        pCmd("번역", "translate", pCommand("doc.translate")),
      ]),
    ],
  });

  host.__CONSORSOFFICE_PAGES_COMMANDS__ = Object.freeze({ PALETTE_TITLES, PALETTE_KEYS, PALETTE_EXTRA, SHORTCUT_ITEMS, PAGES_TAB_GROUPS, paletteItems, shortcutActions });
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
