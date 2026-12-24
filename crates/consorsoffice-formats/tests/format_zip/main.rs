//! ZIP allocation and guard mask integration suites.
//!
//! One integration test binary for the domain (PD-715). Run with `cargo test -p consorsoffice-formats --test format_zip`.

#![allow(
    dead_code,
    reason = "merged integration test modules keep helpers unused by another suite"
)]

#[path = "../support/alloc_tracking.rs"]
mod alloc_tracking;

mod zip_fallback_allocation_pd269;
mod zip_guard_mask_pd269;
