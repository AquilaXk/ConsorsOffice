//! Desktop Copilot child-session orchestration and workspace indexing modules (`PD-1133 R2-P1-8`).

#[allow(
    dead_code,
    reason = "PD-1133 R2-P1-8 isolated map-reduce child-session API exercised by desktop unit tests and future IPC wiring"
)]
pub mod map_reduce;

#[allow(
    dead_code,
    reason = "PD-1133 R2-P1-8 zero-dependency BM25 workspace indexer exercised by desktop unit tests and future IPC wiring"
)]
pub mod workspace_index;
