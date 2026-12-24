//! Dynamic array and structured reference integration suites.
//!
//! One integration test binary for the domain (PD-715). Run with `cargo test -p consorsoffice-sheet --test sheet_dynamic`.

#![allow(
    dead_code,
    reason = "merged integration test modules keep helpers unused by another suite"
)]

#[path = "../dynamic_support/mod.rs"]
mod dynamic_support;

mod sheet_dyn_range_pd327;
mod sheet_dynamic_bench;
mod sheet_dynamic_functions;
mod sheet_dynamic_gaps;
mod sheet_dynamic_isomitted;
mod sheet_dynamic_lambda;
mod sheet_dynamic_let;
mod sheet_dynamic_limits;
mod sheet_dynamic_property;
mod sheet_dynamic_randarray;
mod sheet_dynamic_sequence;
mod sheet_dynamic_sort_filter;
mod sheet_dynamic_spill;
mod sheet_dynamic_tables;
mod sheet_dynamic_take_drop;
mod sheet_dynamic_tocol_torow;
mod sheet_groupby_multi_fn;
mod sheet_groupby_pivotby;
mod sheet_structured_bench;
mod sheet_structured_refs;
