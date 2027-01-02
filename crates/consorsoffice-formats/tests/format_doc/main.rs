//! Document, rich-text and page format integration suites.
//!
//! One integration test binary for the domain (PD-715). Run with `cargo test -p consorsoffice-formats --test format_doc`.

#![allow(
    dead_code,
    reason = "merged integration test modules keep helpers unused by another suite"
)]

#[path = "../image_fixture/mod.rs"]
mod image_fixture;
#[path = "../pages_fixture/mod.rs"]
mod pages_fixture;

mod alt_text_roundtrip_pd472;
mod commercial_format_parity_tests;
mod convert_block_order;
mod doc_bibliography_pd457;
mod doc_core_enhancements_pd474;
mod doc_defaults_roundtrip_pd363;
mod doc_docx4_integration;
mod doc_extensions_pd429;
mod doc_fidelity_pd328;
mod doc_generated_blocks_pd451;
mod doc_image_table_pd251;
mod doc_korean_defaults_pd307;
mod doc_notes_track_pd252;
mod doc_oss_backend;
mod doc_p15_pd421;
mod doc_page_look_pd446;
mod doc_pages_official_pd399;
mod doc_parity_pd395;
mod doc_parity_pd401;
mod doc_parity_pd405;
mod doc_parity_pd479;
mod doc_stage4_pd471;
mod doc_tasks_pd250;
mod doc_templates_forms_pd426;
mod docx_list_levels;
mod docx_lossless_byte_contract_pd710;
mod docx_lossless_extimg_gate_pd529;
mod docx_sections_frame_pd263;
mod docx_surgical_patcher;
mod double_strike_writers_pd376;
mod embedded_thumbnail;
mod letter_spacing_pd367;
mod line_spacing_kinds_pd366;
mod list_definitions;
mod markdown_table_cells;
mod odt_sections_columns_pd263;
mod office_properties_pd417;
mod page_frame;
mod page_frame_zones_pd249;
mod page_setup;
mod rich_decode_roundtrip;
mod rich_images;
mod rich_links;
mod rich_media_readback;
mod rich_page_break;
mod rich_run_formatting;
mod rich_script_and_layout;
mod rich_shared_pictures;
mod rich_toc;
mod rtf_af_context_pd380;
mod rtf_code_pages;
mod rtf_reader_fidelity;
mod rtf_unicode_fallback;
mod rtf_writer_roundtrip;
mod shared_picture_parts;
mod slice5_doc_table_cells_pd357;
mod table_cell_run_formats_pd376;
mod table_merge;
mod text_encoding_open;
mod upload_compression_gate_pd713;
