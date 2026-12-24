//! What-if, solver, pivot and hidden row integration suites.
//!
//! One integration test binary for the domain (PD-715). Run with `cargo test -p consorsoffice-sheet --test sheet_analysis`.

#![allow(
    dead_code,
    reason = "merged integration test modules keep helpers unused by another suite"
)]

#[path = "../dynamic_support/mod.rs"]
mod dynamic_support;

mod sheet_getpivotdata;
mod sheet_hidden_rows;
mod sheet_hidden_rows_bench;
mod sheet_pivot_errors_pd263;
mod sheet_pivot_limits;
mod sheet_slot_memo_and_plan_cache;
mod sheet_sparse_aggregate_pivot_pd718;
mod solver_pd489;
mod whatif_analysis_pd470;
mod whatif_analysis_pd483;
mod whatif_data_table_scenario_pd464;
mod whatif_solver_flash_pd464;
mod whatif_solver_options_report_pd476;
