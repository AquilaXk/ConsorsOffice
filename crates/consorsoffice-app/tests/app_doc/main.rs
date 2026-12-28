//! Document, slide and page IPC integration suites.
//!
//! One integration test binary for the domain (PD-715). Run with `cargo test -p consorsoffice-app --test app_doc`.

#![allow(
    dead_code,
    reason = "merged integration test modules keep helpers unused by another suite"
)]

mod chart_kinds_ipc_pd402;
mod doc_compare_ipc_pd418;
mod doc_core_ipc_pd474;
mod doc_cross_format_loss_pd263;
mod doc_image_table_ipc_pd251;
mod doc_notes_track_ipc_pd252;
mod doc_p15_ipc_pd421;
mod doc_page_look_ipc_pd446;
mod doc_roundtrip_pd243;
mod doc_stage4_ipc_pd471;
mod doc_templates_forms_ipc_pd426;
mod export_roundtrip_pd355;
mod hwp_shell_writer;
mod ingest_gate_extimg_lossless_pd529;
mod layout_lint_ipc_pd258;
mod native_package_ipc_pd265;
mod office_properties_ipc_pd417;
mod open_rejected_parts_pd263;
mod pages_frame_copy_ipc_pd312;
mod pdf_page_setup;
mod rich_pdf_renderer;
mod slice5_ipc_pd357;
mod slide_batch_ipc_pd445;
mod slide_batch_ipc_pd449;
mod slide_batch_ipc_pd455;
mod slide_canvas_ipc_pd257;
mod slide_defaults_ipc_pd310;
mod slide_format_ipc_pd443;
mod slide_guides_ipc_pd402;
mod slide_image_table_ipc_pd394;
mod slide_media_ipc_pd404;
mod slide_media_ipc_record_pd1108;
mod slide_parity_ipc_pd427;
mod slide_picture_crop_ipc_pd402;
mod slide_size_ipc_pd402;
mod slide_table_merge_ipc_pd402;
mod slide_text_cols_ipc_pd465;
mod slide_text_fx_ipc_pd408;
mod structured_pdf_slides;
mod structured_save_fidelity;
