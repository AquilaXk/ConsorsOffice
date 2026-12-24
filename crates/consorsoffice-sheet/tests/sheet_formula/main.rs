//! Formula, parity and formatting integration suites.
//!
//! One integration test binary for the domain (PD-715). Run with `cargo test -p consorsoffice-sheet --test sheet_formula`.

#![allow(
    dead_code,
    reason = "merged integration test modules keep helpers unused by another suite"
)]

#[path = "../dynamic_support/mod.rs"]
mod dynamic_support;

mod calc_options_pd309;
mod date_system_pd263;
mod format_render_bench;
mod numfmt_vectors;
mod sheet_cell_info_pd331;
mod sheet_consolidate_pd406;
mod sheet_date_parse_pd335;
mod sheet_distribution_functions;
mod sheet_external_refs;
mod sheet_filterxml;
mod sheet_fin_daycount;
mod sheet_forecast_ets;
mod sheet_func_parity_pd476;
mod sheet_function_parity_new;
mod sheet_hyperlink_address;
mod sheet_if_choose_cost;
mod sheet_implicit_single_pd322;
mod sheet_index_array_args;
mod sheet_korean_parity_pd330;
mod sheet_number_format_codes;
mod sheet_openformula_bench;
mod sheet_openformula_limits;
mod sheet_round13_parity;
mod sheet_sort_regex_pd719;
mod sheet_text_format_and_large_ranges;
mod sheet_text_locale_functions;
mod sheet_trimrange_pd329;
mod sheet_unavailable_functions;
mod xls_number_formats;
