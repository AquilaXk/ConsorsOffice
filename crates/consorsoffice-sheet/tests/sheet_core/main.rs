//! Core sheet 3D, UTF-8 and property integration suites.
//!
//! One integration test binary for the domain (PD-715). Run with `cargo test -p consorsoffice-sheet --test sheet_core`.

#![allow(
    dead_code,
    reason = "merged integration test modules keep helpers unused by another suite"
)]

mod names_bench;
mod proptest_sheet_roundtrip;
mod sheet_3d_endpoints;
mod sheet_3d_move;
mod sheet_3d_refs_pd338;
mod sheet_unicode_sheet_tests;
