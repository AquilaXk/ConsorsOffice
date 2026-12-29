//! Embedded Model Context Protocol (MCP) stdio server sharing the Copilot tool registry (PD-540).

pub mod client;
pub mod inspection;
pub mod schema_validate;
pub mod server;
pub mod tools;
pub mod write_tools;

use std::io;
use std::path::PathBuf;

use crate::cli_args::McpArgs;

pub const MCP_PROTOCOL_VERSION: &str = "2025-03-26";
pub const SUPPORTED_PROTOCOL_VERSIONS: &[&str] = &["2025-03-26", "2024-11-05"];

pub use server::McpServer;
pub use tools::{
    build_mcp_tool_catalog, mcp_registry_info_json, McpAccessPolicy, McpToolAnnotations,
};

/// Runs the MCP server over process stdin/stdout.
pub fn run_mcp_stdio(args: &McpArgs) -> Result<(), String> {
    let policy = McpAccessPolicy {
        pinned_document: args.document.as_ref().map(PathBuf::from),
        allowed_root: args.allowed_root.as_ref().map(PathBuf::from),
        allow_write: args.allow_write,
    };
    let mut server = McpServer::new(policy);
    let stdin = io::stdin();
    let stdout = io::stdout();
    server
        .run_stdio(stdin.lock(), stdout.lock())
        .map_err(|err| format!("MCP stdio 입출력 오류: {err}"))
}
