use super::*;

#[test]
fn pipe_name_and_dacl_sddl_match_security_contract() {
    let sid = "S-1-5-21-3623811015-3361044348-30300820-1013";
    let name = pipe_name_for(1, sid).unwrap();
    assert!(name.starts_with(r"\\.\pipe\consorsoffice-si-s1-"));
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

    assert_eq!(
        classify_connect_pipe_error(WIN_ERROR_PIPE_CONNECTED),
        ConnectPipeOutcome::Connected
    );
    assert_eq!(
        classify_connect_pipe_error(WIN_ERROR_IO_PENDING),
        ConnectPipeOutcome::Pending
    );
    for err in [
        WIN_ERROR_NO_DATA,
        WIN_ERROR_BROKEN_PIPE,
        WIN_ERROR_PIPE_NOT_CONNECTED,
    ] {
        assert_eq!(
            classify_connect_pipe_error(err),
            ConnectPipeOutcome::ResetAndRetry
        );
        assert_eq!(
            classify_connect_wait_error(Some(err)),
            WaitConnectOutcome::ResetAndRetry
        );
    }
    assert_eq!(
        classify_connect_pipe_error(WIN_ERROR_ACCESS_DENIED),
        ConnectPipeOutcome::Abort
    );
    assert_eq!(classify_connect_pipe_error(87), ConnectPipeOutcome::Abort);
    assert_eq!(
        classify_connect_wait_error(Some(87)),
        WaitConnectOutcome::Abort
    );
    assert_eq!(classify_connect_wait_error(None), WaitConnectOutcome::Abort);

    let mut failures = 0u32;
    assert_eq!(
        classify_reset_result(true, &mut failures),
        ResetRetryAction::RetryNow
    );
    assert_eq!(failures, 0);
    for expected in 1..MAX_CONSECUTIVE_RESET_FAILURES {
        assert_eq!(
            classify_reset_result(false, &mut failures),
            ResetRetryAction::BackoffAndRetry
        );
        assert_eq!(failures, expected);
    }
    assert_eq!(
        classify_reset_result(false, &mut failures),
        ResetRetryAction::Abort
    );
    assert_eq!(
        classify_reset_result(true, &mut failures),
        ResetRetryAction::RetryNow
    );
    assert_eq!(failures, 0);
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
        "wait_client_close_overlapped",
        "classify_connect_pipe_error",
        "classify_connect_wait_error",
        "reset_pipe_for_retry",
        "DisconnectNamedPipe",
        "CancelIoEx",
    ] {
        assert!(
            own.contains(required),
            "missing Win32 invariant: {required}"
        );
    }
    assert!(
        !own.contains("FlushFileBuffers"),
        "synchronous FlushFileBuffers bypasses IO_TIMEOUT and deadlocks shutdown"
    );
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

#[cfg(windows)]
mod win_tests {
    use super::super::native::{acquire_named, current_user_sid_string};
    use super::super::user_dacl_sddl;
    use crate::single_instance::{
        wait_for_len, AcquireOutcome, LaunchMessage, SingleInstanceGuard, CLIENT_CONNECT_TIMEOUT,
        IO_TIMEOUT,
    };
    use std::fs::OpenOptions;
    use std::io::Write;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::{Arc, Barrier, Condvar, Mutex};
    use std::thread;
    use std::time::Duration;

    fn unique_pipe(tag: &str) -> (String, String) {
        let sid = current_user_sid_string().unwrap();
        let sddl = user_dacl_sddl(&sid).unwrap();
        let name = format!(
            r"\\.\pipe\consorsoffice-si-test-{tag}-{}",
            std::process::id()
        );
        (name, sddl)
    }

    fn open_pipe_with_retry(pipe_name: &str) -> std::fs::File {
        for _ in 0..40 {
            match OpenOptions::new().read(true).write(true).open(pipe_name) {
                Ok(file) => return file,
                Err(_) => thread::sleep(Duration::from_millis(25)),
            }
        }
        OpenOptions::new()
            .read(true)
            .write(true)
            .open(pipe_name)
            .expect("open test named pipe")
    }

    #[test]
    fn windows_pipe_contention_burst_and_cross_thread_shutdown() {
        let (pipe_name, sddl) = unique_pipe("contention");
        let workers = 6usize;
        let barrier = Arc::new(Barrier::new(workers));
        let primaries = Arc::new(Mutex::new(Vec::<SingleInstanceGuard>::new()));
        let secondaries = Arc::new(AtomicUsize::new(0));

        let mut handles = Vec::new();
        for idx in 0..workers {
            let p_name = pipe_name.clone();
            let s = sddl.clone();
            let b = Arc::clone(&barrier);
            let prim = Arc::clone(&primaries);
            let sec = Arc::clone(&secondaries);
            handles.push(thread::spawn(move || {
                let msg = LaunchMessage {
                    args: vec!["ConsorsOffice.exe".into(), format!("win-{idx}.docx")],
                    cwd: Some(r"C:\Docs".into()),
                    activation_token: None,
                };
                b.wait();
                match acquire_named(&p_name, &s, msg, CLIENT_CONNECT_TIMEOUT, IO_TIMEOUT).unwrap() {
                    AcquireOutcome::Primary(g) => prim.lock().unwrap().push(g),
                    AcquireOutcome::SecondaryHandled => {
                        sec.fetch_add(1, Ordering::SeqCst);
                    }
                    AcquireOutcome::Isolated => panic!("unexpected isolation"),
                }
            }));
        }
        for h in handles {
            h.join().unwrap();
        }
        assert_eq!(primaries.lock().unwrap().len(), 1);
        assert_eq!(secondaries.load(Ordering::SeqCst), workers - 1);

        let received = Arc::new((Mutex::new(Vec::new()), Condvar::new()));
        let sink = Arc::clone(&received);
        primaries.lock().unwrap()[0].attach(move |msg| {
            sink.0.lock().unwrap().push(msg);
            sink.1.notify_all();
        });
        assert_eq!(
            wait_for_len(&received, workers - 1, IO_TIMEOUT),
            workers - 1
        );

        let guard = primaries.lock().unwrap().pop().unwrap();
        thread::spawn(move || drop(guard)).join().unwrap();

        let next = acquire_named(
            &pipe_name,
            &sddl,
            LaunchMessage {
                args: vec!["ConsorsOffice.exe".into()],
                cwd: None,
                activation_token: None,
            },
            CLIENT_CONNECT_TIMEOUT,
            IO_TIMEOUT,
        )
        .unwrap();
        assert!(matches!(next, AcquireOutcome::Primary(_)));
    }

    #[test]
    fn windows_pipe_recovers_from_early_disconnect_and_stalled_ack_shutdown() {
        let (pipe_name, sddl) = unique_pipe("disconnect-ack");
        let guard = match acquire_named(
            &pipe_name,
            &sddl,
            LaunchMessage {
                args: vec!["ConsorsOffice.exe".into()],
                cwd: None,
                activation_token: None,
            },
            CLIENT_CONNECT_TIMEOUT,
            Duration::from_secs(30),
        )
        .unwrap()
        {
            AcquireOutcome::Primary(g) => g,
            _ => panic!("expected primary"),
        };

        let received = Arc::new((Mutex::new(Vec::new()), Condvar::new()));
        let sink = Arc::clone(&received);
        guard.attach(move |msg| {
            sink.0.lock().unwrap().push(msg);
            sink.1.notify_all();
        });

        // 1. Connect and immediately close without writing (exercises ERROR_NO_DATA / disconnect reset).
        for _ in 0..3 {
            let early = open_pipe_with_retry(&pipe_name);
            drop(early);
        }

        // A valid secondary launch must still succeed after early disconnects.
        let outcome = acquire_named(
            &pipe_name,
            &sddl,
            LaunchMessage {
                args: vec!["ConsorsOffice.exe".into(), "after-early-close.docx".into()],
                cwd: None,
                activation_token: None,
            },
            CLIENT_CONNECT_TIMEOUT,
            IO_TIMEOUT,
        )
        .unwrap();
        assert!(matches!(outcome, AcquireOutcome::SecondaryHandled));
        assert_eq!(wait_for_len(&received, 1, IO_TIMEOUT), 1);

        // 2. Write a valid frame and hold the client handle open without reading ACK; dropping the
        // guard must cancel the overlapped drain wait promptly without deadlocking `thread.join()`.
        let mut stalled = open_pipe_with_retry(&pipe_name);
        let frame = LaunchMessage {
            args: vec!["ConsorsOffice.exe".into(), "stalled-ack.docx".into()],
            cwd: None,
            activation_token: None,
        }
        .encode_frame()
        .unwrap();
        stalled.write_all(&frame).unwrap();
        stalled.flush().unwrap();
        thread::sleep(Duration::from_millis(50));

        thread::spawn(move || drop(guard)).join().unwrap();
        drop(stalled);
    }
}
