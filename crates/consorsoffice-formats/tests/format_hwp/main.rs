//! Hangul word processor format integration suites.
//!
//! One integration test binary for the domain (PD-715). Run with `cargo test -p consorsoffice-formats --test format_hwp`.

#![allow(
    dead_code,
    reason = "merged integration test modules keep helpers unused by another suite"
)]

#[path = "../image_fixture/mod.rs"]
mod image_fixture;
#[path = "../pages_fixture/mod.rs"]
mod pages_fixture;

mod hwp_cell_header_props_pd1208;
mod hwp_chart_data_pd1194;
mod hwp_chart_fixture_pd1210;
mod hwp_chart_remaining_pd1195;
mod hwp_chart_render_pd1210;
mod hwp_control_layout_pd1193;
mod hwp_defaults_pd311;
mod hwp_hwp2x_integration;
mod hwp_layout_boundaries_pd1194;
mod hwp_memo_pd1113;
mod hwp_nested_cells_pd1203;
mod hwp_nested_cells_remaining_pd1204;
mod hwp_nested_chart_select_pd1196;
mod hwp_note_chart_render_pd1197;
mod hwp_object_props_extended_pd1202;
mod hwp_object_props_remaining_pd1204;
mod hwp_object_props_render_pd1203;
mod hwp_reader_boundary_pd269;
mod hwp_remaining_dialogs_pd1201;
mod hwp_roundtrip_boundaries_pd1213;
mod hwpx_char_fx_pd379;
mod hwpx_codec_pd247;
mod hwpx_ksx6101_lossless;
mod hwpx_list_definitions;
mod hwpx_pages_ppt_pd332;
mod hwpx_table_in_run;
mod legacy_writers;
mod native_package_pd265;

mod hwp_note_output_paths_pd1198;

mod hwp_note_edit_pd1198;
mod hwp_note_props_render_pd1200;
mod hwp_note_reflow_ext_pd1199;
