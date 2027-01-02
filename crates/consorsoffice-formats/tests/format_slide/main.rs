//! Presentation and slide format integration suites.
//!
//! One integration test binary for the domain (PD-715). Run with `cargo test -p consorsoffice-formats --test format_slide`.

#![allow(
    dead_code,
    reason = "merged integration test modules keep helpers unused by another suite"
)]

mod chart_kinds_pd402;
mod combo_chart_pd476;
mod pptx_fidelity_pd324;
mod pptx_relationship_paths;
mod slide_anim_action_pd455;
mod slide_batch_pd445;
mod slide_canvas_pd257;
mod slide_comments_pd449;
mod slide_ext_pd394;
mod slide_format_pd443;
mod slide_integrity_lint;
mod slide_korean_defaults_pd310;
mod slide_layouts_pd449;
mod slide_media_pd404;
mod slide_media_record_pd1108;
mod slide_odp_residual_pd1109;
mod slide_odp_section_sound_pd1111;
mod slide_oss_backend;
mod slide_parity_pd398;
mod slide_parity_pd427;
mod slide_parity_pd473;
mod slide_picture_crop_pd402;
mod slide_pptx5_integration;
mod slide_size_pd402;
mod slide_table_merge_pd402;
mod slide_text_body_pd449;
mod slide_text_cols_pd465;
mod slide_text_fx_pd408;
mod slide_transitions_animations_pd1104;
