use super::*;

#[test]
fn pipe_name_and_dacl_sddl_match_security_contract() {
    let sid = "S-1-5-21-3623811015-3361044348-30300820-1013";
    let name = pipe_name_for(1, sid).unwrap();
    assert!(name.starts_with(r"\\.\pipe\easyoffice-si-s1-"));
    let hash = name.rsplit('-').next().unwrap();
    assert_eq!(hash.len(), 16);
    assert!(hash.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')));
    // Deterministic across invocations and distinct across sessions/SIDs.
    assert_eq!(pipe_name_for(1, sid).unwrap(), name);
    assert_ne!(pipe_name_for(2, sid).unwrap(), name);
    assert_ne!(
        pipe_name_for(1, "S-1-5-21-3623811015-3361044348-30300820-1014").unwrap(),
        name
    );

    assert_eq!(
        user_dacl_sddl(sid).unwrap(),
        "D:P(A;;GA;;;S-1-5-21-3623811015-3361044348-30300820-1013)"
    );

    for bad in [
        "",
        "S-",
        "S-1",
        "S-1-5)(A;;GA;;;WD",
        "not-a-sid",
        "S-1-5-21-abc",
    ] {
        assert!(pipe_name_for(1, bad).is_err(), "{bad:?} must fail closed");
        assert!(user_dacl_sddl(bad).is_err(), "{bad:?} must fail closed");
    }
}

#[test]
fn win32_error_classification_covers_first_instance_and_high_il_safe_exit() {
    assert_eq!(
        classify_server_create_error(WIN_ERROR_ACCESS_DENIED),
        ServerCreateAction::SwitchToClient
    );
    assert_eq!(
        classify_server_create_error(WIN_ERROR_PIPE_BUSY),
        ServerCreateAction::SwitchToClient
    );
    assert_eq!(classify_server_create_error(87), ServerCreateAction::Fatal);

    assert_eq!(
        classify_client_open_error(WIN_ERROR_ACCESS_DENIED),
        ClientOpenAction::HighIlSafeExit
    );
    assert_eq!(
        classify_client_open_error(WIN_ERROR_PIPE_BUSY),
        ClientOpenAction::WaitAndRetry
    );
    assert_eq!(
        classify_client_open_error(WIN_ERROR_FILE_NOT_FOUND),
        ClientOpenAction::PrimaryGone
    );
    assert_eq!(classify_client_open_error(87), ClientOpenAction::Fatal);
    assert!(is_pipe_disconnected_error(WIN_ERROR_BROKEN_PIPE));
    assert!(is_pipe_disconnected_error(WIN_ERROR_NO_DATA));
    assert!(is_pipe_disconnected_error(WIN_ERROR_PIPE_NOT_CONNECTED));
    assert!(!is_pipe_disconnected_error(WIN_ERROR_ACCESS_DENIED));
}

/// Structural contract guard (checked on all platforms, including macOS/Linux): verifies the
/// Windows Named Pipe security flags, handle inheritance, cleanup, and SAFETY comments.
#[test]
fn windows_named_pipe_source_preserves_security_invariants_and_safety_comments() {
    let own = include_str!("windows.rs")
        .split("#[cfg(test)]")
        .next()
        .unwrap();
    for required in [
        "FILE_FLAG_FIRST_PIPE_INSTANCE",
        "PIPE_REJECT_REMOTE_CLIENTS",
        "FILE_FLAG_OVERLAPPED",
        "bInheritHandle: 0",
        "LocalFree",
        "ConvertStringSecurityDescriptorToSecurityDescriptorW",
        "ProcessIdToSessionId",
        "WaitNamedPipeW",
        "GetNamedPipeServerProcessId",
        "AllowSetForegroundWindow",
        "FlushFileBuffers",
        "DisconnectNamedPipe",
        "CancelIoEx",
    ] {
        assert!(
            own.contains(required),
            "missing Win32 invariant: {required}"
        );
    }
    let lines: Vec<&str> = own.lines().collect();
    for (at, line) in lines.iter().enumerate() {
        if line.contains("unsafe {") {
            assert!(
                lines[at.saturating_sub(5)..at]
                    .iter()
                    .any(|before| before.contains("// SAFETY:")),
                "unsafe block without SAFETY comment at line {}: {line}",
                at + 1
            );
        }
        if line.trim_start().starts_with("// SAFETY:") {
            let next = lines
                .get(at + 1)
                .map(|l| l.trim_start())
                .unwrap_or_default();
            assert!(
                !next.starts_with("while ")
                    && !next.starts_with("match ")
                    && !next.starts_with("if "),
                "SAFETY comment on control-flow statement at line {} risks clippy::unnecessary_safety_comment: {next}",
                at + 1
            );
        }
    }
}
