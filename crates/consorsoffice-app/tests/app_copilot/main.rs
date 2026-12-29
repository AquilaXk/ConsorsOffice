//! Copilot, security, MCP and readback IPC integration suites.
//!
//! One integration test binary for the domain (PD-715). Run with `cargo test -p consorsoffice-app --test app_copilot`.

#![allow(
    dead_code,
    reason = "merged integration test modules keep helpers unused by another suite"
)]

mod audit_security_documents;
mod copilot_commercial_opt_pd369;
mod copilot_engine_pd253;
mod copilot_enterprise_security;
mod copilot_gaps_pd267;
mod copilot_harness_wave1a;
mod copilot_inline_mentions_pages_pd528;
mod copilot_instructions_pd553;
mod copilot_mcp_client_pd557;
mod copilot_overhaul_ipc;
mod copilot_provider_stream_pd653;
mod copilot_providers_pd253;
mod copilot_read_slides_pd390;
mod copilot_redline_mcp;
mod copilot_spec_compact_pd483;
mod copilot_stream_pd268;
mod copilot_token_opt_pd364;
mod copilot_transport_retry_pd483;
mod copilot_vision_pd557;
mod copilot_window_pd268;
mod filter_bench;
mod http_server_security;
mod mcp_stdio_pd528;
mod numfmt_bench;
mod ooxml_open_password_ipc_pd424;
mod pdf_crypto_ipc_pd472;
mod readback_output_budget_pd262;
mod readback_verify_pd248;
