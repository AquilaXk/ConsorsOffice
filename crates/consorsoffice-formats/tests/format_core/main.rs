//! Container, codec, PDF, XML and security format integration suites.
//!
//! One integration test binary for the domain (PD-715). Run with `cargo test -p consorsoffice-formats --test format_core`.

#![allow(
    dead_code,
    reason = "merged integration test modules keep helpers unused by another suite"
)]

mod adversarial_security_budget;
mod amplification_budget_pd262;
mod batch2_parity_pd488;
mod batch3_parity_pd489;
mod batch_c_codecs_and_guards;
mod char_advanced_pd372;
mod char_fx_pd376;
mod char_open_type_pd376;
mod crc32_equivalence;
mod cross_os_render_parity;
mod decode_budget_ods;
mod decode_budget_ole2;
mod decode_budget_xlsx;
mod deflate_and_cross_engine_parity;
mod encrypted_containers_pd321;
mod encrypted_limits_pd1185;
mod font_east_asia_pd376;
mod font_face_pd368;
mod layout_lint_pd258;
mod ole2_stream_size_versions;
mod ole2_writer_boundary_pd269;
mod ooxml_crypto_pd424;
mod output_container_spec_validity;
mod parity_roundtrip_pd483;
mod pdf_codecs_parity;
mod pdf_crypto_pd472;
mod pdf_graph_budget_parity;
mod pdf_highlight;
mod pdf_line_wrap;
mod pdf_mixed_font_lines;
mod pdf_reader_boundary_pd269;
mod pdf_reader_streams_and_fonts;
mod pdf_writer_crate_boundary_pd269;
mod proptest_roundtrip;
mod svg_guard;
mod xml_safe_scan;
mod xml_scan_equivalence;
mod zip_crate_boundary_pd269;
mod zip_deflate_outputs;
