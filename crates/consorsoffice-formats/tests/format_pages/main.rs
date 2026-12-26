//! Pages package format integration suites.
//!
//! One integration test binary for the domain (PD-715). Run with `cargo test -p consorsoffice-formats --test format_pages`.

#![allow(
    dead_code,
    reason = "merged integration test modules keep helpers unused by another suite"
)]

#[path = "../image_fixture/mod.rs"]
mod image_fixture;
#[path = "../pages_fixture/mod.rs"]
mod pages_fixture;
#[path = "../pages_picture_fixture/mod.rs"]
mod pages_picture_fixture;

mod pages_amplification_pd262;
mod pages_audit;
mod pages_bundle_index_zip_pd336;
mod pages_cells_v2;
mod pages_cleanroom_equivalence;
mod pages_cleanroom_synthetic;
mod pages_defaults_pd312;
mod pages_defaults_pd423;
mod pages_enhancements_pd477;
mod pages_extensions_pd430;
mod pages_fidelity_pd355;
mod pages_fixtures;
mod pages_images;
mod pages_notes;
mod pages_pd240;
mod pages_pgx2_integration;
mod pages_reader;
mod pages_real_sample;
mod pages_security;
mod pages_template_dotx_pd453;
mod pages_write;
mod pages_write_pd246;
mod real_corpus_tests;
