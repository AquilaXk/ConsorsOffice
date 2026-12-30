/// Embedded WebUI asset checks: `(asset text, required marker)`.
pub(super) const WEBUI_ASSET_MARKERS: &[(&str, &str)] = &[
    (include_str!("../ui/index.html"), "ConsorsOffice"),
    (include_str!("../ui/tokens.css"), "--ui-menu-open"),
    (include_str!("../ui/styles.css"), "var(--ui-text)"),
    (include_str!("../ui/shell.css"), "var(--ui-bg-light)"),
    (include_str!("../ui/content.css"), "--doc-paper"),
    (include_str!("../ui/theme.js"), "__CONSORSOFFICE_THEME__"),
    (include_str!("../ui/home.css"), ".home-screen"),
    (include_str!("../ui/menu-bar.css"), ".md-sub-panel"),
    (include_str!("../ui/toolbar.css"), "#icon-toolbar"),
    (
        include_str!("../ui/home-screen.js"),
        "__CONSORSOFFICE_CREATE_HOME_SCREEN__",
    ),
    (
        include_str!("../ui/recent-documents-dialog.js"),
        "__CONSORSOFFICE_RECENT_DIALOG__",
    ),
    (
        include_str!("../ui/window-list-dialog.js"),
        "__CONSORSOFFICE_WINDOW_LIST_DIALOG__",
    ),
    (
        include_str!("../ui/update-notice.js"),
        "__CONSORSOFFICE_CREATE_UPDATE_NOTICE__",
    ),
    (include_str!("../ui/icons.js"), "__CONSORSOFFICE_ICONS__"),
    (
        include_str!("../ui/window-bridge.js"),
        "__CONSORSOFFICE_WINDOW_BRIDGE__",
    ),
    (
        include_str!("../ui/ipc-transport.js"),
        "__CONSORSOFFICE_CREATE_IPC_TRANSPORT__",
    ),
    (
        include_str!("../ui/menu-keyboard.js"),
        "__CONSORSOFFICE_CREATE_MENU_KEYBOARD__",
    ),
    (
        include_str!("../ui/menu-kinds.js"),
        "__CONSORSOFFICE_MENU_KINDS__",
    ),
    (include_str!("../ui/index.html"), "./shell.css"),
    (include_str!("../ui/index.html"), "./tokens.css"),
    (include_str!("../ui/index.html"), "./content.css"),
    (include_str!("../ui/index.html"), "./theme.js"),
    (include_str!("../ui/index.html"), "./home.css"),
    (include_str!("../ui/index.html"), "./menu-bar.css"),
    (include_str!("../ui/index.html"), "./toolbar.css"),
    (include_str!("../ui/index.html"), "./home-screen.js"),
    (
        include_str!("../ui/index.html"),
        "./recent-documents-dialog.js",
    ),
    (include_str!("../ui/index.html"), "./window-list-dialog.js"),
    (include_str!("../ui/index.html"), "./update-notice.js"),
    (include_str!("../ui/index.html"), "./core-registry.js"),
    (include_str!("../ui/core-registry.js"), "__CONSORSOFFICE__"),
    (include_str!("../ui/index.html"), "./icons.js"),
    (include_str!("../ui/index.html"), "./window-bridge.js"),
    (include_str!("../ui/index.html"), "./workspace-recovery.js"),
    (
        include_str!("../ui/index.html"),
        "./chunks/doc-core.bundle.js",
    ),
    (include_str!("../ui/index.html"), "./chunks/slide.bundle.js"),
    (
        include_str!("../ui/index.html"),
        "./chunks/sheet-workbench.bundle.js",
    ),
    (
        include_str!("../ui/base-board-host.js"),
        "./chunks/base-board.bundle.js",
    ),
    (
        include_str!("../ui/chunks/base-board.bundle.js"),
        "__CONSORSOFFICE_CREATE_BASE_BOARD_RUNTIME__",
    ),
    (include_str!("../ui/index.html"), "./ipc-transport.js"),
    (include_str!("../ui/index.html"), "./menu-keyboard.js"),
    (include_str!("../ui/index.html"), "./menu-kinds.js"),
    (
        include_str!("../ui/sheet-utils.js"),
        "__CONSORSOFFICE_SHEET_UTILS__",
    ),
    (
        include_str!("../ui/pii-dom-scrubber.js"),
        "__CONSORSOFFICE_CREATE_PII_SCRUBBER__",
    ),
    (
        include_str!("../ui/sheet-store.js"),
        "__CONSORSOFFICE_CREATE_SHEET_STORE__",
    ),
    (
        include_str!("../ui/ribbon-catalog.js"),
        "__CONSORSOFFICE_RIBBON_CATALOG__",
    ),
    (
        include_str!("../ui/file-backstage.js"),
        "__CONSORSOFFICE_FILE_BACKSTAGE__",
    ),
    (include_str!("../ui/index.html"), "./file-backstage.js"),
    (
        include_str!("../ui/command-registry.js"),
        "__CONSORSOFFICE_COMMAND_REGISTRY__",
    ),
    (include_str!("../ui/index.html"), "./command-registry.js"),
    (
        include_str!("../ui/ribbon-chrome.js"),
        "__CONSORSOFFICE_RIBBON_CHROME__",
    ),
    (
        include_str!("../ui/ribbon-home.js"),
        "__CONSORSOFFICE_RIBBON_HOME__",
    ),
    (include_str!("../ui/index.html"), "./ribbon-home.js"),
    (
        include_str!("../ui/ribbon-tabs.js"),
        "__CONSORSOFFICE_RIBBON_TABS__",
    ),
    (include_str!("../ui/index.html"), "./ribbon-tabs.js"),
    (
        include_str!("../ui/sheet-fn-dialog.js"),
        "__CONSORSOFFICE_SHEET_FN_DIALOG__",
    ),
    (include_str!("../ui/index.html"), "./sheet-fn-dialog.js"),
    (
        include_str!("../ui/save-payload.js"),
        "__CONSORSOFFICE_SAVE_PAYLOAD__",
    ),
    (
        include_str!("../ui/desktop-bridge.js"),
        "__CONSORSOFFICE_DESKTOP_BRIDGE__",
    ),
    (
        include_str!("../ui/custom-select.js"),
        "__CONSORSOFFICE_CUSTOM_SELECT__",
    ),
    (
        include_str!("../ui/number-stepper.js"),
        "__CONSORSOFFICE_NUMBER_STEPPER__",
    ),
    (
        include_str!("../ui/color-picker.js"),
        "__CONSORSOFFICE_COLOR_PICKER__",
    ),
    (
        include_str!("../ui/doc-symbol-dialog.js"),
        "__CONSORSOFFICE_CREATE_DOC_SYMBOL_DIALOG__",
    ),
    (
        include_str!("../ui/doc-dialogs-ext.js"),
        "__CONSORSOFFICE_CREATE_DOC_DIALOGS_EXT__",
    ),
    (
        include_str!("../ui/split-compare.js"),
        "__CONSORSOFFICE_SPLIT_COMPARE__",
    ),
    (
        include_str!("../ui/workspace-scrub.js"),
        "__CONSORSOFFICE_CREATE_WORKSPACE_SCRUB__",
    ),
    (
        include_str!("../ui/workspace-tools-chrome.js"),
        "__CONSORSOFFICE_CREATE_WORKSPACE_TOOLS_CHROME__",
    ),
    (
        include_str!("../ui/workspace-tools.js"),
        "__CONSORSOFFICE_CREATE_WORKSPACE_TOOLS__",
    ),
    (
        include_str!("../ui/doc-nav-pane.js"),
        "__CONSORSOFFICE_DOC_NAV_PANE__",
    ),
    (
        include_str!("../ui/workspace-panels.js"),
        "__CONSORSOFFICE_CREATE_WORKSPACE_PANELS__",
    ),
    (
        include_str!("../ui/sheet-grid.js"),
        "__CONSORSOFFICE_CREATE_SHEET_GRID__",
    ),
    (
        include_str!("../ui/sheet-clipboard.js"),
        "__CONSORSOFFICE_CREATE_SHEET_CLIPBOARD__",
    ),
    (
        include_str!("../ui/sheet-input.js"),
        "__CONSORSOFFICE_CREATE_SHEET_INPUT__",
    ),
    (
        include_str!("../ui/sheet-sort.js"),
        "__CONSORSOFFICE_CREATE_SHEET_SORT__",
    ),
    (
        include_str!("../ui/sheet-sort-ui.js"),
        "__CONSORSOFFICE_CREATE_SHEET_SORT_UI__",
    ),
    (
        include_str!("../ui/sheet-ops.js"),
        "__CONSORSOFFICE_CREATE_SHEET_OPS__",
    ),
    (
        include_str!("../ui/sheet-layout.js"),
        "__CONSORSOFFICE_SHEET_LAYOUT__",
    ),
    (
        include_str!("../ui/sheet-table-presets.js"),
        "__CONSORSOFFICE_SHEET_TABLE_PRESETS__",
    ),
    (
        include_str!("../ui/sheet-table-style.js"),
        "__CONSORSOFFICE_SHEET_TABLE_STYLE__",
    ),
    (
        include_str!("../ui/sheet-table-ops.js"),
        "__CONSORSOFFICE_SHEET_TABLE_OPS__",
    ),
    (
        include_str!("../ui/sheet-table-gallery.js"),
        "__CONSORSOFFICE_CREATE_SHEET_TABLE_GALLERY__",
    ),
    (
        include_str!("../ui/sheet-hidden-rows.js"),
        "__CONSORSOFFICE_CREATE_SHEET_HIDDEN_ROWS_SYNC__",
    ),
    (
        include_str!("../ui/sheet-table-bake.js"),
        "__CONSORSOFFICE_SHEET_TABLE_BAKE__",
    ),
    (
        include_str!("../ui/sheet-table-totals.js"),
        "__CONSORSOFFICE_SHEET_TABLE_TOTALS__",
    ),
    (
        include_str!("../ui/sheet-table-style-ui.js"),
        "__CONSORSOFFICE_CREATE_SHEET_TABLE_STYLE_UI__",
    ),
    (
        include_str!("../ui/sheet-table-dedupe.js"),
        "__CONSORSOFFICE_CREATE_SHEET_TABLE_DEDUPE_UI__",
    ),
    (
        include_str!("../ui/sheet-slicer.js"),
        "__CONSORSOFFICE_CREATE_SHEET_SLICER_UI__",
    ),
    (
        include_str!("../ui/sheet-table-grow.js"),
        "__CONSORSOFFICE_CREATE_SHEET_TABLE_GROW__",
    ),
    (
        include_str!("../ui/sheet-table-ui.js"),
        "__CONSORSOFFICE_CREATE_SHEET_TABLE_UI__",
    ),
    (
        include_str!("../ui/sheet-filter.js"),
        "__CONSORSOFFICE_CREATE_SHEET_FILTER__",
    ),
    (
        include_str!("../ui/sheet-filter-ui.js"),
        "__CONSORSOFFICE_CREATE_SHEET_FILTER_UI__",
    ),
    (
        include_str!("../ui/sheet-outline.js"),
        "__CONSORSOFFICE_SHEET_OUTLINE__",
    ),
    (
        include_str!("../ui/sheet-freeze.js"),
        "__CONSORSOFFICE_CREATE_SHEET_FREEZE__",
    ),
    (
        include_str!("../ui/sheet-view-ui.js"),
        "__CONSORSOFFICE_CREATE_SHEET_VIEW__",
    ),
    (
        include_str!("../ui/sheet-outline-ui.js"),
        "__CONSORSOFFICE_CREATE_SHEET_OUTLINE_UI__",
    ),
    (
        include_str!("../ui/sheet-tab-names.js"),
        "__CONSORSOFFICE_SHEET_TAB_NAMES__",
    ),
    (
        include_str!("../ui/sheet-tab-strip.js"),
        "__CONSORSOFFICE_SHEET_TAB_STRIP__",
    ),
    (
        include_str!("../ui/sheet-tabs.js"),
        "__CONSORSOFFICE_CREATE_SHEET_TABS__",
    ),
    (
        include_str!("../ui/sheet-tab-ui.js"),
        "__CONSORSOFFICE_CREATE_SHEET_TAB_UI__",
    ),
    (
        include_str!("../ui/sheet-tab-menu.js"),
        "__CONSORSOFFICE_CREATE_SHEET_TAB_MENU__",
    ),
    (
        include_str!("../ui/sheet-structure.js"),
        "__CONSORSOFFICE_CREATE_SHEET_STRUCTURE__",
    ),
    (
        include_str!("../ui/sheet-format.js"),
        "__CONSORSOFFICE_CREATE_SHEET_FORMAT__",
    ),
    (
        include_str!("../ui/sheet-view-state.js"),
        "__CONSORSOFFICE_SHEET_VIEW_STATE__",
    ),
    (
        include_str!("../ui/sheet-view-live.js"),
        "__CONSORSOFFICE_CREATE_SHEET_VIEW_LIVE__",
    ),
    (
        include_str!("../ui/zoom-range.js"),
        "__CONSORSOFFICE_ZOOM_RANGE__",
    ),
    (
        include_str!("../ui/sheet-controller.js"),
        "__CONSORSOFFICE_CREATE_SHEET_CONTROLLER__",
    ),
    (
        include_str!("../ui/ribbon-history.js"),
        "__CONSORSOFFICE_CREATE_RIBBON_HISTORY__",
    ),
    (
        include_str!("../ui/workspace-recovery.js"),
        "__CONSORSOFFICE_WORKSPACE_RECOVERY__",
    ),
    (
        include_str!("../ui/workspace-session.js"),
        "__CONSORSOFFICE_CREATE_WORKSPACE_SESSION__",
    ),
    (
        include_str!("../ui/doc-paragraph-dialog.js"),
        "__CONSORSOFFICE_DOC_PARAGRAPH_DIALOG__",
    ),
    (
        include_str!("../ui/file-open-doc.js"),
        "__CONSORSOFFICE_FILE_OPEN_DOC__",
    ),
    (
        include_str!("../ui/file-open.js"),
        "__CONSORSOFFICE_CREATE_FILE_OPEN__",
    ),
    (
        include_str!("../ui/pdf-edit.js"),
        "__CONSORSOFFICE_CREATE_PDF_EDIT__",
    ),
    (
        include_str!("../ui/office-options.js"),
        "__CONSORSOFFICE_OFFICE_OPTIONS__",
    ),
    (
        include_str!("../ui/slide-style-bar.js"),
        "__CONSORSOFFICE_CREATE_SLIDE_STYLE_BAR__",
    ),
    (
        include_str!("../ui/slide-studio.js"),
        "__CONSORSOFFICE_CREATE_SLIDE_STUDIO__",
    ),
    (
        include_str!("../ui/slide-thumb-view.js"),
        "__CONSORSOFFICE_CREATE_SLIDE_THUMB_VIEW__",
    ),
    (include_str!("../ui/index.html"), "./slide-thumb-view.js"),
    (
        include_str!("../ui/slide-master-views.js"),
        "__CONSORSOFFICE_CREATE_SLIDE_MASTER_VIEWS__",
    ),
    (
        include_str!("../ui/chunks/slide.bundle.js"),
        "__CONSORSOFFICE_CREATE_SLIDE_MASTER_VIEWS__",
    ),
    (
        include_str!("../ui/pages-object-tabs.js"),
        "__CONSORSOFFICE_CREATE_PAGES_OBJECT_TABS__",
    ),
    (include_str!("../ui/index.html"), "./pages-object-tabs.js"),
    (
        include_str!("../ui/doc-open-type.js"),
        "__CONSORSOFFICE_DOC_OPEN_TYPE__",
    ),
    (
        include_str!("../ui/doc-text-fx.js"),
        "__CONSORSOFFICE_DOC_TEXT_FX__",
    ),
    (
        include_str!("../ui/doc-runs.js"),
        "__CONSORSOFFICE_DOC_RUNS__",
    ),
    (
        include_str!("../ui/doc-runs-ui.js"),
        "__CONSORSOFFICE_CREATE_DOC_RUNS_UI__",
    ),
    (
        include_str!("../ui/hwp-host.js"),
        "__CONSORSOFFICE_CREATE_HWP_HOST__",
    ),
    (include_str!("../ui/index.html"), "id=\"pane-hwp\""),
    (
        include_str!("../ui/hwp-session.js"),
        "__CONSORSOFFICE_CREATE_HWP_SESSION__",
    ),
    (
        include_str!("../ui/hwp-print.js"),
        "__CONSORSOFFICE_CREATE_HWP_PRINT__",
    ),
    (include_str!("../ui/index.html"), "./hwp-host.js"),
    (include_str!("../ui/index.html"), "./hwp-print.js"),
    (include_str!("../ui/index.html"), "./hwp-session.js"),
    (include_str!("../ui/doc-ime.js"), "compositionstart"),
    (include_str!("../ui/app.js"), "CREATE_DOC_IME"),
    (
        include_str!("../ui/command-history.js"),
        "CREATE_COMMAND_HISTORY",
    ),
    (
        include_str!("../ui/doc-paste-dom.js"),
        "__CONSORSOFFICE_CREATE_DOC_PASTE_DOM__",
    ),
    (include_str!("../ui/doc-paste.js"), "CREATE_DOC_PASTE"),
    (
        include_str!("../ui/slide-compare-merge.js"),
        "__CONSORSOFFICE_SLIDE_COMPARE_MERGE__",
    ),
    (
        include_str!("../ui/chunks/slide.bundle.js"),
        "__CONSORSOFFICE_SLIDE_COMPARE_MERGE__",
    ),
    (
        include_str!("../ui/native-menu-slide.js"),
        "__CONSORSOFFICE_NATIVE_MENU_SLIDE__",
    ),
    (include_str!("../ui/index.html"), "./native-menu-slide.js"),
    (
        include_str!("../ui/doc-context-menu.js"),
        "__CONSORSOFFICE_CREATE_DOC_CONTEXT_MENU__",
    ),
    (include_str!("../ui/index.html"), "./doc-context-menu.js"),
    (
        include_str!("../ui/copilot-prefs.js"),
        "__CONSORSOFFICE_COPILOT_PREFS__",
    ),
    (
        include_str!("../ui/index.html"),
        "./chunks/copilot.bundle.js",
    ),
    (
        include_str!("../ui/chunks/copilot.bundle.js"),
        "__CONSORSOFFICE_COPILOT_PREFS__",
    ),
    (
        include_str!("../ui/copilot-keychain-ui.js"),
        "__CONSORSOFFICE_COPILOT_KEYCHAIN_UI__",
    ),
    (
        include_str!("../ui/chunks/copilot.bundle.js"),
        "__CONSORSOFFICE_COPILOT_KEYCHAIN_UI__",
    ),
    (
        include_str!("../ui/copilot-threads.js"),
        "__CONSORSOFFICE_COPILOT_THREADS__",
    ),
    (
        include_str!("../ui/chunks/copilot.bundle.js"),
        "__CONSORSOFFICE_COPILOT_THREADS__",
    ),
];
