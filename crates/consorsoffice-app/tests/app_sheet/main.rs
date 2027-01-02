//! Spreadsheet IPC and payload integration suites.
//!
//! One integration test binary for the domain (PD-715). Run with `cargo test -p consorsoffice-app --test app_sheet`.

#![allow(
    dead_code,
    reason = "merged integration test modules keep helpers unused by another suite"
)]

#[path = "../support/session_cleanup.rs"]
mod session_cleanup;

mod sheet_anchor_roundtrip_pd1100;
mod sheet_calc_options_ipc_pd309;
mod sheet_cell_info_ipc_pd331;
mod sheet_cell_styles_ipc_pd404;
mod sheet_chain_scale;
mod sheet_chart_format_ipc_pd419;
mod sheet_charts_ipc_pd254;
mod sheet_color_payload;
mod sheet_cross_format_loss_pd263;
mod sheet_custom_lists_cross_compat_pd1183;
mod sheet_custom_lists_encrypted_pd1182;
mod sheet_custom_lists_pd1181;
mod sheet_date1904_ipc_pd264;
mod sheet_date1904_pd263;
mod sheet_default_col_width_payload_pd303;
mod sheet_default_font_payload_pd306;
mod sheet_defaults_formats_ipc_pd308;
mod sheet_encrypted_limit_messages_pd1185;
mod sheet_filter_kinds_roundtrip;
mod sheet_filter_roundtrip;
mod sheet_getpivotdata_payload;
mod sheet_hidden_rows_payload;
mod sheet_look_payload;
mod sheet_media_notes_ipc_pd256;
mod sheet_names_payload;
mod sheet_numfmt_export;
mod sheet_oss_backend_ipc;
mod sheet_page_payload;
mod sheet_pdf_cell_font_pd340;
mod sheet_pdf_icon_sets_pd342;
mod sheet_pdf_rules_pd300;
mod sheet_pdf_wrap_height_pd343;
mod sheet_phonetic_ipc_pd319;
mod sheet_pivot_alt_text_pd1175;
mod sheet_pivot_encrypted_remaining_pd1184;
mod sheet_pivot_omitted_pd303;
mod sheet_pivot_options_pd1178;
mod sheet_pivots_ipc_pd255;
mod sheet_protect_payload;
mod sheet_remaining_ipc_pd470;
mod sheet_row_height_payload;
mod sheet_shapes_ipc_pd425;
mod sheet_slicers_font_ipc_pd244;
mod sheet_sparklines_ipc_pd406;
mod sheet_spill_merges;
mod sheet_spill_roundtrip;
mod sheet_structure_chart_refs_pd303;
mod sheet_structure_charts_pd302;
mod sheet_structured_refs_payload;
mod sheet_tables_payload;
mod sheet_tabs_payload;
mod sheet_view_payload;
mod sheet_whatif_ipc_pd464;
mod sheet_whatif_save_pd464;
mod structured_sheet_export;
