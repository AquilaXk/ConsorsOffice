//! Presentation (`SLIDE`) native menu bar layout, split from `layout/bars.rs` (`PD-490`).

use super::doc::DOC_INFO;
use super::{
    menu, MenuSpec, TokenSubmenu, APP, EXPORT_SLIDE, HELP, NEW_DOCS, PASTE, S, SELECT_ALL, THEME,
    WINDOW,
};

pub const SLIDE_PRINT_LAYOUT: &str = "@slide-print-layout";
pub const SLIDE_SELECT: &str = "@slide-select";
pub const SLIDE_VIEW_COLOR: &str = "@slide-view-color";
pub const SLIDE_TABLE: &str = "@slide-table";
pub const SLIDE_VIDEO: &str = "@slide-video";
pub const SLIDE_AUDIO: &str = "@slide-audio";
pub const SLIDE_CHAR_SPACING: &str = "@slide-char-spacing";
pub const SLIDE_TEXT_CASE: &str = "@slide-text-case";
pub const SLIDE_ALIGN: &str = "@slide-align";
pub const SLIDE_GROUP: &str = "@slide-group";
pub const SLIDE_ROTATE: &str = "@slide-rotate";
pub const SLIDE_TEXT_DIR: &str = "@slide-text-dir";
pub const SLIDE_TEXT_ANCHOR: &str = "@slide-text-anchor";
pub const SLIDE_TEXT_COLS: &str = "@slide-text-cols";
pub const SLIDE_LAYOUT: &str = "@slide-layout";
pub const SLIDE_SECTION: &str = "@slide-section";
pub const SLIDE_SIZE: &str = "@slide-size";
pub const SLIDE_CUSTOM_SHOW: &str = "@slide-custom-show";
pub const SLIDE_ANIM_ENTRANCE: &str = "@slide-anim-entrance";
pub const SLIDE_ANIM_EMPHASIS: &str = "@slide-anim-emphasis";
pub const SLIDE_ANIM_EXIT: &str = "@slide-anim-exit";
pub const SLIDE_ANIM_PATH: &str = "@slide-anim-path";

pub const SLIDE_SUBMENUS: &[TokenSubmenu] = &[
    TokenSubmenu {
        token: SLIDE_PRINT_LAYOUT,
        title: "인쇄 모양",
        lines: &[
            "slide:print-slides",
            "slide:print-notes",
            "slide:print-outline",
            S,
            "slide:print-handout1",
            "slide:print-handout2",
            "slide:print-handout3",
            "slide:print-handout4",
            "slide:print-handout6",
            "slide:print-handout9",
        ],
    },
    TokenSubmenu {
        token: SLIDE_SELECT,
        title: "선택",
        lines: &[
            "slide:select-all",
            "slide:select-objects",
            "slide:select-pane",
        ],
    },
    TokenSubmenu {
        token: SLIDE_VIEW_COLOR,
        title: "컬러/회색조",
        lines: &[
            "slide:view-color-normal",
            "slide:view-color-gray",
            "slide:view-color-bw",
        ],
    },
    TokenSubmenu {
        token: SLIDE_TABLE,
        title: "표 편집",
        lines: &[
            "slide:table-row-above",
            "slide:table-row-below",
            "slide:table-col-left",
            "slide:table-col-right",
            "slide:table-row-delete",
            "slide:table-col-delete",
            S,
            "slide:table-merge",
            "slide:table-split",
            "slide:table-split-cell",
        ],
    },
    TokenSubmenu {
        token: SLIDE_VIDEO,
        title: "비디오",
        lines: &["slide:insert-video"],
    },
    TokenSubmenu {
        token: SLIDE_AUDIO,
        title: "오디오",
        lines: &["slide:insert-audio", "slide:record-audio"],
    },
    TokenSubmenu {
        token: SLIDE_CHAR_SPACING,
        title: "문자 간격",
        lines: &[
            "slide:char-spacing-very-tight",
            "slide:char-spacing-tight",
            "slide:char-spacing-normal",
            "slide:char-spacing-loose",
            "slide:char-spacing-very-loose",
            S,
            "slide:char-spacing-dialog",
        ],
    },
    TokenSubmenu {
        token: SLIDE_TEXT_CASE,
        title: "대/소문자 바꾸기",
        lines: &[
            "slide:text-case-sentence",
            "slide:text-case-lower",
            "slide:text-case-upper",
            "slide:text-case-title",
            "slide:text-case-toggle",
        ],
    },
    TokenSubmenu {
        token: SLIDE_ALIGN,
        title: "맞춤",
        lines: &[
            "slide:align-left",
            "slide:align-center",
            "slide:align-right",
            S,
            "slide:align-top",
            "slide:align-middle",
            "slide:align-bottom",
            S,
            "slide:distribute-h",
            "slide:distribute-v",
        ],
    },
    TokenSubmenu {
        token: SLIDE_GROUP,
        title: "그룹화",
        lines: &["slide:group", "slide:ungroup", "slide:regroup"],
    },
    TokenSubmenu {
        token: SLIDE_ROTATE,
        title: "회전",
        lines: &[
            "slide:rotate-right",
            "slide:rotate-left",
            "slide:flip-h",
            "slide:flip-v",
        ],
    },
    TokenSubmenu {
        token: SLIDE_TEXT_DIR,
        title: "텍스트 방향",
        lines: &[
            "slide:text-dir-horz",
            "slide:text-dir-90",
            "slide:text-dir-270",
            "slide:text-dir-stacked",
        ],
    },
    TokenSubmenu {
        token: SLIDE_TEXT_ANCHOR,
        title: "텍스트 맞춤",
        lines: &[
            "slide:text-anchor-top",
            "slide:text-anchor-middle",
            "slide:text-anchor-bottom",
        ],
    },
    TokenSubmenu {
        token: SLIDE_TEXT_COLS,
        title: "열 추가 또는 제거",
        lines: &[
            "slide:text-cols-one",
            "slide:text-cols-two",
            "slide:text-cols-three",
            S,
            "slide:text-cols-more",
        ],
    },
    TokenSubmenu {
        token: SLIDE_LAYOUT,
        title: "레이아웃",
        lines: &[
            "slide:layout-title-slide",
            "slide:layout-title-content",
            "slide:layout-section-header",
            "slide:layout-two-column",
            "slide:layout-comparison",
            "slide:layout-title-only",
            "slide:layout-blank",
            "slide:layout-content-caption",
            "slide:layout-picture-caption",
        ],
    },
    TokenSubmenu {
        token: SLIDE_SECTION,
        title: "구역",
        lines: &[
            "slide:section-add",
            "slide:section-rename",
            "slide:section-remove",
            "slide:section-remove-all",
            S,
            "slide:section-move-up",
            "slide:section-move-down",
            S,
            "slide:section-collapse",
            "slide:section-expand",
        ],
    },
    TokenSubmenu {
        token: SLIDE_SIZE,
        title: "슬라이드 크기",
        lines: &["slide:size-4x3", "slide:size-16x9", "slide:size-custom"],
    },
    TokenSubmenu {
        token: SLIDE_CUSTOM_SHOW,
        title: "사용자 지정 슬라이드 쇼",
        lines: &["slide:custom-shows"],
    },
    TokenSubmenu {
        token: SLIDE_ANIM_ENTRANCE,
        title: "나타내기",
        lines: &[
            "slide:anim-ent-appear",
            "slide:anim-ent-fade",
            "slide:anim-ent-fly",
            "slide:anim-ent-wipe",
            "slide:anim-ent-zoom",
            "slide:anim-ent-shape",
            "slide:anim-ent-wheel",
            "slide:anim-ent-split",
            "slide:anim-ent-float",
            "slide:anim-ent-blinds",
            "slide:anim-ent-swivel",
            "slide:anim-ent-checkerboard",
            "slide:anim-ent-random-bar",
            "slide:anim-ent-wedge",
            "slide:anim-ent-bounce",
            "slide:anim-ent-grow-and-turn",
        ],
    },
    TokenSubmenu {
        token: SLIDE_ANIM_EMPHASIS,
        title: "강조",
        lines: &[
            "slide:anim-emp-spin",
            "slide:anim-emp-grow-shrink",
            "slide:anim-emp-pulse",
            "slide:anim-emp-line-color",
            "slide:anim-emp-fill-color",
            "slide:anim-emp-font-color",
            "slide:anim-emp-teeter",
            "slide:anim-emp-transparency",
            "slide:anim-emp-lighten",
            "slide:anim-emp-darken",
        ],
    },
    TokenSubmenu {
        token: SLIDE_ANIM_EXIT,
        title: "끝내기",
        lines: &[
            "slide:anim-exit-appear",
            "slide:anim-exit-fade",
            "slide:anim-exit-fly",
            "slide:anim-exit-wipe",
            "slide:anim-exit-zoom",
            "slide:anim-exit-shape",
            "slide:anim-exit-wheel",
            "slide:anim-exit-split",
            "slide:anim-exit-float",
            "slide:anim-exit-blinds",
            "slide:anim-exit-swivel",
            "slide:anim-exit-checkerboard",
            "slide:anim-exit-random-bar",
            "slide:anim-exit-wedge",
            "slide:anim-exit-bounce",
            "slide:anim-exit-grow-and-turn",
        ],
    },
    TokenSubmenu {
        token: SLIDE_ANIM_PATH,
        title: "이동 경로",
        lines: &[
            "slide:anim-path-down",
            "slide:anim-path-up",
            "slide:anim-path-left",
            "slide:anim-path-right",
            "slide:anim-path-circle",
            "slide:anim-path-square",
            "slide:anim-path-triangle",
            S,
            "slide:anim-path-custom",
        ],
    },
];

pub fn slide_submenu(token: &str) -> Option<&'static TokenSubmenu> {
    SLIDE_SUBMENUS.iter().find(|sub| sub.token == token)
}

const FILE_SLIDE: MenuSpec = menu(
    "파일",
    &[
        "file:new",
        NEW_DOCS,
        S,
        "file:open",
        "file:open-recent",
        "file:save",
        "file:save-as",
        EXPORT_SLIDE,
        S,
        DOC_INFO,
        "file:doc-properties",
        "file:doc-encrypt",
        "file:print-preview",
        SLIDE_PRINT_LAYOUT,
        "file:print",
        S,
        "file:doc-options",
    ],
);

const EDIT_SLIDE: MenuSpec = menu(
    "편집",
    &[
        "edit:undo",
        "edit:redo",
        S,
        "edit:cut",
        "edit:copy",
        PASTE,
        SELECT_ALL,
        S,
        "edit:find",
        "edit:replace",
        SLIDE_SELECT,
    ],
);

const VIEW_SLIDE: MenuSpec = menu(
    "보기",
    &[
        "view:zoom-in",
        "view:zoom-out",
        "view:zoom-100",
        S,
        "view:zoom-fit-page",
        "view:zoom-fit-width",
        S,
        "slide:view-normal",
        "slide:view-outline",
        "slide:view-sorter",
        "slide:view-reading",
        "slide:notes-master",
        "slide:handout-master",
        S,
        "slide:view-ruler",
        "slide:view-grid",
        "slide:view-guides",
        S,
        SLIDE_VIEW_COLOR,
        S,
        "view:doc-new-window",
        "view:doc-arrange-all",
        "view:slide-cascade",
        "view:doc-switch-windows",
        S,
        THEME,
        "view:theme-toggle",
        S,
        "view:toolbar-labels",
    ],
);

const INSERT_SLIDE: MenuSpec = menu(
    "삽입",
    &[
        "slide:insert-textbox",
        "table:insert",
        SLIDE_TABLE,
        "slide:insert-picture",
        "insert:shape",
        SLIDE_VIDEO,
        SLIDE_AUDIO,
        "insert:chart",
        "slide:action-dialog",
        "slide:insert-equation",
        "slide:insert-wordart",
        "insert:symbol",
        "insert:link",
    ],
);

const FORMAT_SLIDE: MenuSpec = menu(
    "서식",
    &[
        "format:bold",
        "format:italic",
        "format:underline",
        "slide:font-dialog",
        "slide:font-grow",
        "slide:font-shrink",
        "slide:font-strike",
        SLIDE_CHAR_SPACING,
        "slide:format-painter",
        "slide:format-paste",
        "slide:format-clear",
        SLIDE_TEXT_CASE,
        "slide:image-crop",
        S,
        "slide:bring-front",
        "slide:bring-forward",
        "slide:send-backward",
        "slide:send-back",
        SLIDE_ALIGN,
        SLIDE_GROUP,
        SLIDE_ROTATE,
        "slide:delete-element",
        S,
        "slide:format-shape",
        "slide:quick-styles",
        "slide:format-para",
        SLIDE_TEXT_DIR,
        SLIDE_TEXT_ANCHOR,
        SLIDE_TEXT_COLS,
        "slide:text-shadow",
        "slide:text-effects",
        "slide:edit-object",
        "slide:media-opts",
    ],
);

const SLIDE_SLIDE: MenuSpec = menu(
    "슬라이드",
    &[
        "page:slide-master",
        "page:slide-snap",
        SLIDE_LAYOUT,
        "slide:reset",
        SLIDE_SECTION,
        S,
        "slide:format-background",
        "slide:header-footer",
        "slide:theme-gallery",
        "slide:color-scheme",
        SLIDE_SIZE,
    ],
);

const SLIDE_SHOW: MenuSpec = menu(
    "슬라이드 쇼",
    &[
        "slide:show-setup",
        "slide:rehearse",
        "slide:transition-dialog",
        "slide:transition-preview",
        "slide:hide-slide",
        SLIDE_CUSTOM_SHOW,
        S,
        SLIDE_ANIM_ENTRANCE,
        SLIDE_ANIM_EMPHASIS,
        SLIDE_ANIM_EXIT,
        SLIDE_ANIM_PATH,
        S,
        "slide:anim-pane",
        "slide:anim-options",
        "slide:anim-preview",
        "slide:anim-copy",
        S,
        "page:slide-presenter",
    ],
);

const TOOL_SLIDE: MenuSpec = menu(
    "도구",
    &[
        "tool:copilot",
        "tool:diagnose",
        "tool:scrub-pii",
        "tool:review-verify",
        "tool:doc-inspect",
        "tool:a11y-check",
        S,
        "tool:review-comment",
        "slide:comment-delete",
        "slide:comment-prev",
        "slide:comment-next",
        "slide:comments-show",
        S,
        "slide:compare",
        S,
        "tool:palette",
    ],
);

pub const SLIDE: [&MenuSpec; 11] = [
    &APP,
    &FILE_SLIDE,
    &EDIT_SLIDE,
    &VIEW_SLIDE,
    &INSERT_SLIDE,
    &FORMAT_SLIDE,
    &SLIDE_SLIDE,
    &SLIDE_SHOW,
    &TOOL_SLIDE,
    &WINDOW,
    &HELP,
];
