//! v0.3.0 macOS native menu contracts (PD-481, PD-119, PD-396): Window zoom and Bring All to Front,
//! Pages edit items, and the command-edit keys of the Hangul editor window.

use super::*;

/// The window menu of every kind has 최소화, 확대, 닫기, a separator and 모두 앞으로 가져오기, and the two
/// window actions are Rust branches before the page script (the page has no action for them).
#[test]
fn the_window_menu_has_zoom_and_bring_all_to_front_with_the_korean_labels() {
    for kind in MenuKind::ALL {
        assert_eq!(
            lines_of(kind, "윈도우"),
            [
                layout::MINIMIZE,
                WINDOW_ZOOM_ID,
                layout::CLOSE_WINDOW,
                layout::SEPARATOR,
                WINDOW_BRING_ALL_FRONT_ID,
            ],
            "{kind:?}"
        );
    }
    assert_eq!(WINDOW_ZOOM_LABEL, "확대");
    assert_eq!(WINDOW_BRING_ALL_FRONT_LABEL, "모두 앞으로 가져오기");
    assert_eq!(WINDOW_ZOOM_ID, "window:zoom");
    assert_eq!(WINDOW_BRING_ALL_FRONT_ID, "window:bring-all-front");

    let build = include_str!("../build.rs");
    assert!(build.contains("WINDOW_ZOOM_ID => builder.item(&window_zoom_item(app)?)"));
    assert!(build
        .contains("WINDOW_BRING_ALL_FRONT_ID => builder.item(&window_bring_all_front_item(app)?)"));

    let menu = include_str!("../../native_menu.rs");
    let production = menu.split("#[cfg(test)]").next().unwrap();
    let run_item = &production[production.find("fn run_item").unwrap()..];
    let before_script = &run_item[..run_item.find("dispatch_script(id)").unwrap()];
    let zoom = &before_script[before_script.find("if id == WINDOW_ZOOM_ID").unwrap()..];
    let zoom = &zoom[..zoom.find("return;").unwrap()];
    assert!(zoom.contains("is_focused()"), "{zoom}");
    assert!(zoom.contains("is_maximized()"), "{zoom}");
    assert!(
        zoom.contains("unmaximize()") && zoom.contains("maximize()"),
        "{zoom}"
    );
    let bring = &before_script[before_script
        .find("if id == WINDOW_BRING_ALL_FRONT_ID")
        .unwrap()..];
    let bring = &bring[..bring.find("return;").unwrap()];
    assert!(bring.contains("focused_label"), "{bring}");
    assert!(
        bring.contains("unminimize()") && bring.contains("show()") && bring.contains("set_focus()"),
        "{bring}"
    );
    assert!(
        bring.contains("focused_label.as_deref() == Some(window.label())"),
        "the focused window is raised last: {bring}"
    );
}

/// Pages 편집 has 붙여넣기 및 스타일 일치 (⌥⇧⌘V), 삭제 and 모두 선택 in that order after 붙여넣기,
/// with the same page commands and Korean labels as the web menu.
#[test]
fn the_pages_edit_menu_has_paste_and_match_style_delete_and_select_all_in_order() {
    let edit = lines_of(MenuKind::Pages, "편집");
    let at = |id: &str| {
        edit.iter()
            .position(|line| *line == id)
            .unwrap_or_else(|| panic!("{id}"))
    };
    assert!(at("edit:cut") < at("edit:copy"));
    assert!(at("edit:copy") < at(layout::PASTE));
    assert!(at(layout::PASTE) < at("edit:pages-paste-match"));
    assert!(at("edit:pages-paste-match") < at("edit:pages-delete"));
    assert!(at("edit:pages-delete") < at(layout::SELECT_ALL));
    assert!(at(layout::SELECT_ALL) < at("edit:find"));
    assert!(at("edit:find") < at("edit:replace"));

    let paste = spec("edit:pages-paste-match");
    assert_eq!(label_for(MenuKind::Pages, paste), "붙여넣기 및 스타일 일치");
    assert_eq!(
        action_for("edit:pages-paste-match"),
        Some("studio-cmd:paste-text-only")
    );
    assert_eq!(
        accelerator_for(MenuKind::Pages, paste),
        Some("CmdOrCtrl+Alt+Shift+V")
    );
    let delete = spec("edit:pages-delete");
    assert_eq!(label_for(MenuKind::Pages, delete), "삭제");
    assert_eq!(
        action_for("edit:pages-delete"),
        Some("studio-cmd:edit-delete")
    );
    assert_eq!(accelerator_for(MenuKind::Pages, delete), None);

    assert!(MACOS_SYSTEM_IDS.contains(&"edit:select-all"));
    assert_eq!(
        label_for(MenuKind::Pages, spec("edit:select-all")),
        "모두 선택"
    );
    let build = include_str!("../build.rs");
    assert!(
        build.contains("PredefinedMenuItem::select_all(app, Some(\"모두 선택\"))"),
        "the Pages 모두 선택 is the system item with the Korean label"
    );
}

/// The Hangul editor's 편집 menu keeps ⌘Z, ⇧⌘Z, ⌘X and ⌘C as custom items and ⌘F for 찾기, while
/// 붙이기 (⌘V) and 모두 선택 (⌘A) are the system items. The window keeps the official Korean labels.
#[test]
fn the_hangul_edit_menu_keeps_the_mac_command_edit_keys_and_find() {
    let edit = lines_of(MenuKind::Hwp, "편집");
    let at = |id: &str| {
        edit.iter()
            .position(|line| *line == id)
            .unwrap_or_else(|| panic!("{id}"))
    };
    assert!(at("edit:undo") < at("edit:redo"));
    assert!(at("edit:redo") < at("edit:cut"));
    assert!(at("edit:cut") < at("edit:copy"));
    assert!(at("edit:copy") < at(layout::PASTE));
    assert!(at(layout::PASTE) < at("edit:format-copy"));
    assert!(at("edit:format-paste") < at("edit:delete"));
    assert!(at("edit:delete") < at(layout::SELECT_ALL));
    assert!(at(layout::SELECT_ALL) < at("edit:find"));
    assert!(at("edit:find") < at("edit:replace"));

    for (id, keys) in [
        ("edit:undo", "CmdOrCtrl+Z"),
        ("edit:redo", "CmdOrCtrl+Shift+Z"),
        ("edit:cut", "CmdOrCtrl+X"),
        ("edit:copy", "CmdOrCtrl+C"),
        ("edit:find", "CmdOrCtrl+F"),
    ] {
        assert_eq!(accelerator_for(MenuKind::Hwp, spec(id)), Some(keys), "{id}");
        assert!(!MACOS_SYSTEM_IDS.contains(&id), "{id} is a custom item");
    }
    for id in ["edit:paste", "edit:select-all"] {
        assert!(MACOS_SYSTEM_IDS.contains(&id), "{id} is a system item");
    }
    for (id, label) in [
        ("edit:undo", "되돌리기"),
        ("edit:redo", "다시 실행"),
        ("edit:cut", "오려 두기"),
        ("edit:copy", "복사하기"),
        ("edit:paste", "붙이기"),
        ("edit:select-all", "모두 선택"),
        ("edit:find", "찾기"),
    ] {
        assert_eq!(label_for(MenuKind::Hwp, spec(id)), label, "{id}");
    }
    let build = include_str!("../build.rs");
    assert!(build.contains("PredefinedMenuItem::paste("));
    assert!(build.contains("PASTE => builder.item(&PredefinedMenuItem::paste("));
}
