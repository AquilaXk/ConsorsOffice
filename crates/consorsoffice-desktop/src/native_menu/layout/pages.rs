//! The Pages document window's menu bar (PD-190, PD-399).
//!
//! The order follows the official menu bar of the reference Pages app: 파일, 편집, 삽입, 포맷, 정렬, 보기, 윈도우, 도움말
//! (the page's own 도구 menu sits before 윈도우). Every item is a command the document window already runs: the date and
//! time, the bookmark, the watermark and the picture commands are the word processor's (`doc-word-*.js`), and the
//! highlight and the capitals are the run commands of the font dialog. What `.pages` cannot hold is counted by the save
//! warnings (`doc_save_loss`, `pages_write_loss`). The 표 menu the bar had is the 표 submenu of 포맷.

use super::{
    menu, MenuSpec, TokenSubmenu, APP, EXPORT_DOC, HELP, NEW_DOCS, PASTE, S, SELECT_ALL, THEME,
    WINDOW,
};

pub const PAGES_TABLE: &str = "@pages-table";
pub const PAGES_CASE: &str = "@pages-case";
pub const PAGES_WRAP: &str = "@pages-wrap";
pub const PAGES_TRANSFORM: &str = "@pages-transform";
pub const PAGES_IMAGE: &str = "@pages-image";
pub const PAGES_TOC: &str = "@pages-toc";

/// The submenus of the bar below.
pub const PAGES_SUBMENUS: [TokenSubmenu; 6] = [
    TokenSubmenu {
        token: PAGES_TOC,
        title: "목차",
        lines: &[
            "insert:pages-toc-doc",
            "insert:pages-toc-section",
            "insert:pages-toc-next",
        ],
    },
    TokenSubmenu {
        token: PAGES_IMAGE,
        title: "그림",
        lines: &[
            "format:image-mask-edit",
            "format:image-mask-shape",
            "format:image-mask-selection",
            "format:image-mask-remove",
            S,
            "format:image-original-size",
        ],
    },
    TokenSubmenu {
        token: PAGES_TRANSFORM,
        title: "변환",
        lines: &[
            "edit:transform-upper",
            "edit:transform-lower",
            "edit:transform-title",
        ],
    },
    TokenSubmenu {
        token: PAGES_TABLE,
        title: "표",
        lines: &[
            "table:row-above",
            "table:add-row",
            "table:col-left",
            "table:col-right",
            "table:row-delete",
            "table:col-delete",
            S,
            "table:split",
            "table:merge",
            "table:col-equal",
            S,
            "table:border-bg",
            "table:cell-props",
            S,
            "table:sum",
            "table:sort",
        ],
    },
    TokenSubmenu {
        token: PAGES_CASE,
        title: "대문자",
        lines: &[
            "format:case-none",
            "format:case-all",
            "format:case-small",
            "format:case-title",
        ],
    },
    TokenSubmenu {
        token: PAGES_WRAP,
        title: "텍스트 줄 바꿈",
        lines: &[
            "arrange:wrap-inline",
            "arrange:wrap-square",
            "arrange:wrap-top-bottom",
            "arrange:wrap-behind",
            "arrange:wrap-front",
        ],
    },
];

/// The submenu a token of the Pages bar stands for.
pub fn pages_submenu(token: &str) -> Option<&'static TokenSubmenu> {
    PAGES_SUBMENUS.iter().find(|sub| sub.token == token)
}

const FILE_PAGES: MenuSpec = menu(
    "파일",
    &[
        "file:new",
        NEW_DOCS,
        S,
        "file:open",
        "file:open-recent",
        "file:save",
        "file:save-as",
        EXPORT_DOC,
        "file:pages-template-chooser",
        "file:pages-template-save",
        S,
        "page:pages-paper",
        "file:print-preview",
        "file:print",
    ],
);
const EDIT_PAGES: MenuSpec = menu(
    "편집",
    &[
        "edit:undo",
        "edit:redo",
        S,
        "edit:cut",
        "edit:copy",
        PASTE,
        "edit:pages-paste-match",
        "edit:pages-delete",
        SELECT_ALL,
        S,
        "edit:find",
        "edit:replace",
        PAGES_TRANSFORM,
    ],
);
const INSERT_PAGES: MenuSpec = menu(
    "삽입",
    &[
        "insert:shape",
        "insert:image",
        "insert:chart",
        "insert:doc-textbox",
        "table:insert",
        S,
        "insert:link",
        "insert:pages-bookmark",
        "insert:datetime",
        S,
        "page:break",
        "insert:section-break",
        S,
        "insert:footnote",
        "insert:endnote",
        S,
        PAGES_TOC,
        "insert:toc-update",
        "page:header",
        "page:footer",
        S,
        "insert:pages-page-number",
        "insert:pages-total-pages",
        "tool:review-comment",
    ],
);
const FORMAT_PAGES: MenuSpec = menu(
    "서식",
    &[
        "format:bold",
        "format:italic",
        "format:underline",
        "format:strike",
        "format:superscript",
        "format:subscript",
        S,
        "format:font-dialog",
        "format:highlight",
        PAGES_CASE,
        S,
        "format:style",
        "format:pages-justify",
        S,
        "format:para-numbering",
        "format:para-bullet",
        "format:para-checklist",
        "format:indent-in",
        "format:indent-out",
        "format:doc-para-tabs",
        S,
        PAGES_IMAGE,
        PAGES_TABLE,
    ],
);
const ARRANGE_PAGES: MenuSpec = menu(
    "정렬",
    &[
        PAGES_WRAP,
        S,
        "arrange:crop",
        "arrange:rotate-right",
        "arrange:rotate-left",
        "arrange:flip-h",
        "arrange:flip-v",
        "arrange:rotate-free",
        S,
        "arrange:front",
        "arrange:forward",
        "arrange:backward",
        "arrange:back",
        "arrange:select-pane",
        S,
        "arrange:align-left",
        "arrange:align-center",
        "arrange:align-right",
        "arrange:align-top",
        "arrange:align-middle",
        "arrange:align-bottom",
        "arrange:dist-h",
        "arrange:dist-v",
        S,
        "arrange:group",
        "arrange:ungroup",
        "arrange:lock",
        S,
        "arrange:watermark",
    ],
);
const VIEW_PAGES: MenuSpec = menu(
    "보기",
    &[
        "view:zoom-in",
        "view:zoom-out",
        "view:zoom-100",
        S,
        "view:zoom-fit-page",
        "view:zoom-fit-width",
        S,
        "view:split",
        "view:pages-inspector",
        "view:page-thumbnails",
        "view:pages-toc-sidebar",
        "view:pages-ruler",
        "view:pages-layout",
        S,
        "view:doc-new-window",
        "view:doc-arrange-all",
        "view:doc-split",
        "view:doc-side-by-side",
        "view:doc-sync-scroll",
        "view:doc-reset-window-pos",
        "view:doc-switch-windows",
        S,
        THEME,
        "view:theme-toggle",
        S,
        "view:toolbar-labels",
        "view:para-marks",
        "tool:review-stats",
    ],
);
/// 도구 is the app's own menu (코파일럿, 문장 진단, 보안 검사): the reference Pages app has none. The engine diagnostic is
/// left to the command search.
const TOOL_PAGES: MenuSpec = menu(
    "도구",
    &[
        "tool:copilot",
        "tool:diagnose",
        "tool:scrub-pii",
        "tool:review-verify",
        "tool:doc-inspect",
        S,
        "tool:review-track",
        "tool:review-accept-all",
        "tool:review-reject-all",
        S,
        "tool:palette",
    ],
);

pub const PAGES: [&MenuSpec; 10] = [
    &APP,
    &FILE_PAGES,
    &EDIT_PAGES,
    &INSERT_PAGES,
    &FORMAT_PAGES,
    &ARRANGE_PAGES,
    &VIEW_PAGES,
    &TOOL_PAGES,
    &WINDOW,
    &HELP,
];
