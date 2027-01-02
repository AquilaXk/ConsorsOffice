//! Desktop shell isolation, preview and screenshot integration suites.
//!
//! One integration test binary for the domain (PD-715). Run with `cargo test -p consorsoffice-desktop --test desktop`.

#![allow(
    dead_code,
    reason = "merged integration test modules keep helpers unused by another suite"
)]

#[path = "../../src/pdf_edit_budget.rs"]
mod pdf_edit_budget;
#[path = "../../src/pdf_edit_fixtures.rs"]
mod pdf_edit_fixtures;
#[path = "../../src/pdf_edit_os.rs"]
mod pdf_edit_os;
#[path = "../../src/pdf_edit_supervisor.rs"]
mod pdf_edit_supervisor;
#[path = "../../src/pdf_edit_wire.rs"]
mod pdf_edit_wire;

mod page_screenshot_pd258;
mod pdf_isolation;
mod pdf_preview;
mod pdf_renderer_step4;
