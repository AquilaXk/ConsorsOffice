//! Presentation (`SLIDE`) native menu bar & `ItemMask` 1,024-slot capacity tests (`PD-490`).

use super::*;

/// Collects every item ID in a top-level menu of `MenuKind::Slide`, expanding one level of `@slide-*` / `@*` submenus.
fn slide_menu_ids(title: &str) -> Vec<&'static str> {
    let mut ids = Vec::new();
    for line in lines_of(MenuKind::Slide, title) {
        if let Some(sub) = layout::slide_submenu(line) {
            ids.extend(
                sub.lines
                    .iter()
                    .copied()
                    .filter(|id| *id != layout::SEPARATOR),
            );
        } else if *line != layout::SEPARATOR {
            ids.push(*line);
        }
    }
    ids
}

#[test]
fn item_mask_supports_1024_slots_and_preserves_word_boundaries() {
    const {
        assert!(ItemMask::CAPACITY >= 1024);
    }
    assert!(ITEMS.len() <= ItemMask::CAPACITY);

    let boundaries = [0usize, 127, 128, 767, 768, 1023];
    let mut mask = ItemMask::default();
    for &idx in &boundaries {
        assert!(!mask.contains(idx), "index {idx} starts unset");
        mask.insert(idx);
        assert!(mask.contains(idx), "index {idx} set");
    }
    for probe in [1usize, 126, 129, 766, 769, 1022] {
        assert!(!mask.contains(probe), "neighbor {probe} remains unset");
    }
}

#[test]
fn slide_menu_bar_omits_doc_leaks_and_syncs_all_slide_items() {
    assert_eq!(
        titles_of(MenuKind::Slide),
        [
            "ConsorsOffice",
            "파일",
            "편집",
            "보기",
            "삽입",
            "서식",
            "슬라이드",
            "슬라이드 쇼",
            "도구",
            "윈도우",
            "도움말",
        ]
    );

    let all_slide = layout::table_ids(MenuKind::Slide);
    for leak in [
        "page:paper",
        "page:doc-paper",
        "page:orientation",
        "view:split",
        "view:outline",
        "format:style",
        "tool:review-stats",
        "page:slide-transition",
    ] {
        assert!(!all_slide.contains(&leak), "SLIDE leaked {leak}");
    }

    assert_eq!(label_for(MenuKind::Slide, spec("edit:replace")), "바꾸기");

    let file = slide_menu_ids("파일");
    assert!(file.contains(&"file:doc-properties") && file.contains(&"file:doc-encrypt"));
    let print_layout = layout::slide_submenu("@slide-print-layout").expect("print layout submenu");
    assert_eq!(
        print_layout
            .lines
            .iter()
            .filter(|id| **id != layout::SEPARATOR)
            .count(),
        9
    );
    for id in [
        "slide:print-slides",
        "slide:print-notes",
        "slide:print-outline",
        "slide:print-handout1",
        "slide:print-handout2",
        "slide:print-handout3",
        "slide:print-handout4",
        "slide:print-handout6",
        "slide:print-handout9",
    ] {
        assert!(
            print_layout.lines.contains(&id),
            "missing print layout {id}"
        );
    }

    let edit = slide_menu_ids("편집");
    for id in [
        "slide:select-all",
        "slide:select-objects",
        "slide:select-pane",
    ] {
        assert!(edit.contains(&id), "편집 missing {id}");
    }

    let view = slide_menu_ids("보기");
    for id in [
        "slide:view-normal",
        "slide:view-outline",
        "slide:view-sorter",
        "slide:view-reading",
        "slide:notes-master",
        "slide:handout-master",
        "slide:view-ruler",
        "slide:view-grid",
        "slide:view-guides",
        "slide:view-color-normal",
        "slide:view-color-gray",
        "slide:view-color-bw",
        "view:zoom-fit-page",
        "view:zoom-fit-width",
        "view:zoom-100",
    ] {
        assert!(view.contains(&id), "보기 missing {id}");
    }

    let insert = slide_menu_ids("삽입");
    for id in [
        "table:insert",
        "slide:insert-textbox",
        "slide:table-row-above",
        "slide:table-row-below",
        "slide:table-col-left",
        "slide:table-col-right",
        "slide:table-row-delete",
        "slide:table-col-delete",
        "slide:table-merge",
        "slide:table-split",
        "slide:table-split-cell",
        "slide:insert-picture",
        "slide:insert-video",
        "slide:insert-audio",
        "insert:chart",
        "slide:action-dialog",
        "slide:insert-equation",
        "slide:insert-wordart",
        "insert:symbol",
        "insert:link",
    ] {
        assert!(insert.contains(&id), "삽입 missing {id}");
    }

    let format = slide_menu_ids("서식");
    for id in [
        "format:bold",
        "format:italic",
        "format:underline",
        "slide:font-dialog",
        "slide:font-grow",
        "slide:font-shrink",
        "slide:font-strike",
        "slide:char-spacing-very-tight",
        "slide:char-spacing-dialog",
        "slide:format-painter",
        "slide:format-paste",
        "slide:format-clear",
        "slide:text-case-sentence",
        "slide:text-case-toggle",
        "slide:image-crop",
        "slide:bring-front",
        "slide:bring-forward",
        "slide:send-backward",
        "slide:send-back",
        "slide:align-left",
        "slide:align-bottom",
        "slide:distribute-h",
        "slide:distribute-v",
        "slide:group",
        "slide:ungroup",
        "slide:regroup",
        "slide:rotate-right",
        "slide:rotate-left",
        "slide:flip-h",
        "slide:flip-v",
        "slide:delete-element",
        "slide:format-shape",
        "slide:quick-styles",
        "slide:format-para",
        "slide:text-dir-horz",
        "slide:text-dir-stacked",
        "slide:text-anchor-top",
        "slide:text-anchor-bottom",
        "slide:text-cols-one",
        "slide:text-cols-more",
        "slide:text-shadow",
        "slide:text-effects",
        "slide:edit-object",
        "slide:media-opts",
    ] {
        assert!(format.contains(&id), "서식 missing {id}");
    }

    let slide = slide_menu_ids("슬라이드");
    for id in [
        "slide:layout-title-slide",
        "slide:layout-picture-caption",
        "slide:reset",
        "slide:section-add",
        "slide:section-expand",
        "page:slide-master",
        "page:slide-snap",
        "slide:format-background",
        "slide:header-footer",
        "slide:theme-gallery",
        "slide:color-scheme",
        "slide:size-4x3",
        "slide:size-16x9",
        "slide:size-custom",
    ] {
        assert!(slide.contains(&id), "슬라이드 missing {id}");
    }

    let show = slide_menu_ids("슬라이드 쇼");
    for id in [
        "slide:show-setup",
        "slide:rehearse",
        "slide:transition-dialog",
        "slide:transition-preview",
        "slide:hide-slide",
        "slide:custom-shows",
        "slide:anim-ent-appear",
        "slide:anim-ent-blinds",
        "slide:anim-ent-swivel",
        "slide:anim-ent-checkerboard",
        "slide:anim-ent-random-bar",
        "slide:anim-ent-wedge",
        "slide:anim-ent-bounce",
        "slide:anim-ent-grow-and-turn",
        "slide:anim-emp-spin",
        "slide:anim-emp-fill-color",
        "slide:anim-emp-font-color",
        "slide:anim-emp-transparency",
        "slide:anim-emp-lighten",
        "slide:anim-emp-darken",
        "slide:anim-exit-appear",
        "slide:anim-exit-blinds",
        "slide:anim-exit-swivel",
        "slide:anim-exit-checkerboard",
        "slide:anim-exit-random-bar",
        "slide:anim-exit-wedge",
        "slide:anim-exit-bounce",
        "slide:anim-exit-grow-and-turn",
        "slide:anim-path-down",
        "slide:anim-path-custom",
        "slide:anim-pane",
        "slide:anim-options",
        "slide:anim-preview",
        "slide:anim-copy",
        "page:slide-presenter",
    ] {
        assert!(show.contains(&id), "슬라이드 쇼 missing {id}");
    }

    let tool = slide_menu_ids("도구");
    for id in [
        "tool:doc-inspect",
        "tool:a11y-check",
        "tool:review-comment",
        "slide:comment-delete",
        "slide:comment-prev",
        "slide:comment-next",
        "slide:comments-show",
        "slide:compare",
    ] {
        assert!(tool.contains(&id), "도구 missing {id}");
    }

    for (token, expected_title) in [
        ("@slide-view-color", "컬러/회색조"),
        ("@slide-group", "그룹화"),
        ("@slide-text-cols", "열 추가 또는 제거"),
        ("@slide-custom-show", "사용자 지정 슬라이드 쇼"),
    ] {
        let sub = layout::slide_submenu(token).expect("slide submenu");
        assert_eq!(
            sub.title, expected_title,
            "submenu {token} matches web title"
        );
    }
}
