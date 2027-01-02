//! Spreadsheet format integration suites.
//!
//! One integration test binary for the domain (PD-715). Run with `cargo test -p consorsoffice-formats --test format_sheet`.

#![allow(
    dead_code,
    reason = "merged integration test modules keep helpers unused by another suite"
)]

mod date1904_pd263;
mod ods_cell_values;
mod ods_filter_roundtrip;
mod ods_rules_sheet_names;
mod ods_sparklines_styles;
mod sheet_calc_options_pd309;
mod sheet_cell_styles_pd404;
mod sheet_cell_types;
mod sheet_chart_format_pd419;
mod sheet_charts_pd254;
mod sheet_col_width_pd302;
mod sheet_color_bench;
mod sheet_color_roundtrip;
mod sheet_custom_lists_cross_compat_pd1183;
mod sheet_custom_lists_encrypted_pd1182;
mod sheet_custom_lists_pd1181;
mod sheet_default_col_px_pd305;
mod sheet_default_col_width_pd303;
mod sheet_default_row_height;
mod sheet_defaults_formats_pd308;
mod sheet_display_options_pd1170;
mod sheet_engine_integration;
mod sheet_extensions_pd428;
mod sheet_external_links;
mod sheet_filter_roundtrip;
mod sheet_gridlines_pd444;
mod sheet_groupby_pivotby_audit;
mod sheet_korean_defaults_pd306;
mod sheet_layout_roundtrip;
mod sheet_links_look;
mod sheet_links_roundtrip;
mod sheet_links_scale;
mod sheet_look_roundtrip;
mod sheet_media_notes_pd256;
mod sheet_media_row_anchors;
mod sheet_names_roundtrip;
mod sheet_numfmt_roundtrip;
mod sheet_object_arrange_pd468;
mod sheet_ods_font_row_height_pd345;
mod sheet_ods_row_heights_pd300;
mod sheet_oss_backend;
mod sheet_page_roundtrip;
mod sheet_pdf_cell_font_pd340;
mod sheet_pdf_icon_sets_pd342;
mod sheet_pdf_row_heights;
mod sheet_pdf_rules_pd300;
mod sheet_pdf_wrap_height_pd343;
mod sheet_pivot_alt_text_pd1175;
mod sheet_pivot_encrypted_remaining_pd1184;
mod sheet_pivot_options_native_pd1179;
mod sheet_pivot_options_native_pd1180;
mod sheet_pivot_options_pd1178;
mod sheet_pivots_pd255;
mod sheet_protect_roundtrip;
mod sheet_remaining_pd470;
mod sheet_row_height_roundtrip;
mod sheet_rules_border;
mod sheet_rules_dxf_colors;
mod sheet_rules_roundtrip;
mod sheet_shapes_pd425;
mod sheet_slicers_font_pd244;
mod sheet_sparklines_pd406;
mod sheet_spill_roundtrip;
mod sheet_structured_files;
mod sheet_style_roundtrip;
mod sheet_table_styles_bench;
mod sheet_table_styles_roundtrip;
mod sheet_table_totals_roundtrip;
mod sheet_tables_bench;
mod sheet_tables_roundtrip;
mod sheet_view_roundtrip;
mod sheet_whatif_ods_pd476;
mod sheet_whatif_roundtrip_pd464;
mod xls_colors;
mod xls_formula_records;
mod xls_links;
mod xls_sheet_state;
mod xls_writer_limits;
mod xlsx_biff8_parity_pd322;
mod xlsx_cell_addressing;
mod xlsx_cse_ko_numfmt_pd330;
mod xlsx_formula_text_limits_pd363;
mod xlsx_phonetic_roundtrip;
mod xlsx_xleta_roundtrip;
