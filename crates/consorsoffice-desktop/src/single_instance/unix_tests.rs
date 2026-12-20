use super::super::wait_for_len;
use super::*;
use std::os::unix::fs::PermissionsExt;
use std::sync::{Barrier, Condvar, Mutex};

fn test_endpoint(temp: &tempfile::TempDir) -> EndpointDir {
    EndpointDir {
        path: temp.path().join("co-si"),
        create_parents: false,
    }
}

fn short_temp_dir() -> tempfile::TempDir {
    // Keep test paths short so macOS 104-byte `sun_path` is never exceeded.
    tempfile::Builder::new()
        .prefix("co-")
        .tempdir_in("/tmp")
        .unwrap()
}

#[test]
fn linux_endpoint_resolution_covers_xdg_flatpak_and_tmp_fallback() {
    assert_eq!(
        resolve_linux_dir(Some("/run/user/1000"), None, 1000),
        EndpointDir {
            path: PathBuf::from("/run/user/1000/co-si"),
            create_parents: false,
        }
    );
    assert_eq!(
        resolve_linux_dir(
            Some("/run/user/1000"),
            Some("io.github.AquilaXk.ConsorsOffice"),
            1000
        ),
        EndpointDir {
            path: PathBuf::from("/run/user/1000/app/io.github.AquilaXk.ConsorsOffice/co-si"),
            create_parents: true,
        }
    );
    // Path-traversal FLATPAK_ID is ignored rather than escaping XDG_RUNTIME_DIR.
    assert_eq!(
        resolve_linux_dir(Some("/run/user/1000"), Some("../escape"), 1000),
        EndpointDir {
            path: PathBuf::from("/run/user/1000/co-si"),
            create_parents: false,
        }
    );
    assert_eq!(
        resolve_linux_dir(None, None, 1000),
        EndpointDir {
            path: PathBuf::from("/tmp/co-si-1000"),
            create_parents: false,
        }
    );
    assert_eq!(
        resolve_linux_dir(Some("relative/path"), None, 1000),
        EndpointDir {
            path: PathBuf::from("/tmp/co-si-1000"),
            create_parents: false,
        }
    );
}

#[cfg(target_os = "macos")]
#[test]
fn macos_endpoint_uses_darwin_user_temp_dir_and_never_tmp() {
    let ep = default_endpoint_dir(current_euid()).expect("darwin temp dir");
    assert!(!ep.path.starts_with("/tmp"));
    assert!(ep.path.ends_with("co-si"));
}

#[test]
fn multi_instance_contention_elects_one_primary_and_delivers_all_secondaries() {
    let temp = short_temp_dir();
    let endpoint = test_endpoint(&temp);
    let workers = 8usize;
    let barrier = Arc::new(Barrier::new(workers));
    let primaries = Arc::new(Mutex::new(Vec::<SingleInstanceGuard>::new()));
    let secondaries = Arc::new(std::sync::atomic::AtomicUsize::new(0));

    let mut handles = Vec::new();
    for idx in 0..workers {
        let ep = endpoint.clone();
        let b = Arc::clone(&barrier);
        let p = Arc::clone(&primaries);
        let s = Arc::clone(&secondaries);
        handles.push(thread::spawn(move || {
            let msg = LaunchMessage {
                args: vec!["ConsorsOffice".into(), format!("doc-{idx}.docx")],
                cwd: Some("/work".into()),
                activation_token: Some(format!("tok-{idx}")),
            };
            b.wait();
            match acquire_at(&ep, msg, CLIENT_CONNECT_TIMEOUT, IO_TIMEOUT).unwrap() {
                AcquireOutcome::Primary(guard) => p.lock().unwrap().push(guard),
                AcquireOutcome::SecondaryHandled => {
                    s.fetch_add(1, Ordering::SeqCst);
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

    // Wait on a Condvar because the server ACKs and disconnects before calling `dispatcher.emit`.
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

    // Cross-thread shutdown releases lock cleanly so a fresh primary can immediately acquire.
    let guard = primaries.lock().unwrap().pop().unwrap();
    thread::spawn(move || drop(guard)).join().unwrap();
    let next = acquire_at(
        &endpoint,
        LaunchMessage {
            args: vec!["ConsorsOffice".into()],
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
fn burst_secondaries_stale_socket_recovery_and_oversized_payload_rejection() {
    let temp = short_temp_dir();
    let endpoint = test_endpoint(&temp);

    // Simulate a stale/zombie socket left behind with no lock holder.
    std::fs::create_dir_all(&endpoint.path).unwrap();
    std::fs::set_permissions(&endpoint.path, std::fs::Permissions::from_mode(0o700)).unwrap();
    let stale_sock = endpoint.path.join(SOCKET_FILE_NAME);
    let stale_listener = UnixListener::bind(&stale_sock).unwrap();
    drop(stale_listener);
    assert!(stale_sock.exists());

    let guard = match acquire_at(
        &endpoint,
        LaunchMessage {
            args: vec!["ConsorsOffice".into()],
            cwd: None,
            activation_token: None,
        },
        CLIENT_CONNECT_TIMEOUT,
        IO_TIMEOUT,
    )
    .unwrap()
    {
        AcquireOutcome::Primary(g) => g,
        _ => panic!("expected primary recovery over stale socket"),
    };

    let received = Arc::new((Mutex::new(Vec::new()), Condvar::new()));
    let sink = Arc::clone(&received);
    guard.attach(move |msg| {
        sink.0.lock().unwrap().push(msg.args[1].clone());
        sink.1.notify_all();
    });

    // Oversized (>64 KiB) raw frame is rejected with no ACK and leaves the server healthy.
    {
        let mut bad = UnixStream::connect(&stale_sock).unwrap();
        bad.set_read_timeout(Some(IO_TIMEOUT)).unwrap();
        let oversized_len = (super::super::MAX_PAYLOAD_BYTES as u32) + 1;
        bad.write_all(&oversized_len.to_le_bytes()).unwrap();
        let mut ack = [0u8; 1];
        assert!(
            bad.read_exact(&mut ack).is_err(),
            "oversized payload must not be ACKed"
        );
    }

    // Slow/truncated client writing only 2 header bytes times out without blocking later launches.
    {
        let short_temp = short_temp_dir();
        let short_ep = test_endpoint(&short_temp);
        let short_timeout = Duration::from_millis(80);
        let short_guard = match acquire_at(
            &short_ep,
            LaunchMessage {
                args: vec!["ConsorsOffice".into()],
                cwd: None,
                activation_token: None,
            },
            CLIENT_CONNECT_TIMEOUT,
            short_timeout,
        )
        .unwrap()
        {
            AcquireOutcome::Primary(g) => g,
            _ => panic!("expected primary"),
        };
        let mut stalled = UnixStream::connect(short_ep.path.join(SOCKET_FILE_NAME)).unwrap();
        stalled.write_all(&[0x04, 0x00]).unwrap();
        let mut ack = [0u8; 1];
        assert!(
            stalled.read_exact(&mut ack).is_err(),
            "stalled partial client must be closed on I/O timeout"
        );
        let next = acquire_at(
            &short_ep,
            LaunchMessage {
                args: vec!["ConsorsOffice".into(), "after-stall.docx".into()],
                cwd: None,
                activation_token: None,
            },
            CLIENT_CONNECT_TIMEOUT,
            short_timeout,
        )
        .unwrap();
        assert!(matches!(next, AcquireOutcome::SecondaryHandled));
        drop(short_guard);
    }

    // Burst of 20 rapid secondary connections all succeed after the rejected malicious client.
    for idx in 0..20 {
        let outcome = acquire_at(
            &endpoint,
            LaunchMessage {
                args: vec!["ConsorsOffice".into(), format!("burst-{idx}.hwpx")],
                cwd: Some("/docs".into()),
                activation_token: None,
            },
            CLIENT_CONNECT_TIMEOUT,
            IO_TIMEOUT,
        )
        .unwrap();
        assert!(matches!(outcome, AcquireOutcome::SecondaryHandled));
    }
    assert_eq!(wait_for_len(&received, 20, IO_TIMEOUT), 20);
    drop(guard);
}

#[test]
fn contending_secondary_claims_primary_when_previous_lock_holder_exits_mid_handoff() {
    let temp = short_temp_dir();
    let endpoint = test_endpoint(&temp);
    let uid = current_euid();
    ensure_secure_dir(&endpoint, uid).unwrap();

    // Hold the lock without a socket (simulating an exiting primary that already unlinked `s`)
    // and release it shortly after the contender starts.
    let holder_fd = open_lock_file(&endpoint.path.join(LOCK_FILE_NAME), uid).unwrap();
    assert!(matches!(
        try_flock(holder_fd.as_raw_fd()).unwrap(),
        FlockResult::Acquired
    ));
    let ep_clone = endpoint.clone();
    let contender = thread::spawn(move || {
        acquire_at(
            &ep_clone,
            LaunchMessage {
                args: vec!["ConsorsOffice".into(), "restart.docx".into()],
                cwd: None,
                activation_token: None,
            },
            Duration::from_secs(10),
            IO_TIMEOUT,
        )
    });
    thread::sleep(Duration::from_millis(40));
    drop(holder_fd);

    let outcome = contender.join().unwrap().unwrap();
    assert!(matches!(outcome, AcquireOutcome::Primary(_)));
}

#[test]
fn shutdown_wakes_and_cancels_in_flight_stalled_client_immediately() {
    let temp = short_temp_dir();
    let endpoint = test_endpoint(&temp);
    // Use a long per-connection timeout so this test can only finish promptly if Drop cancels
    // the stalled client read via the self-pipe.
    let guard = match acquire_at(
        &endpoint,
        LaunchMessage {
            args: vec!["ConsorsOffice".into()],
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
    let mut stalled = UnixStream::connect(endpoint.path.join(SOCKET_FILE_NAME)).unwrap();
    stalled.write_all(&[0x10, 0x00]).unwrap();
    drop(guard);

    let mut ack = [0u8; 1];
    assert!(
        stalled.read_exact(&mut ack).is_err(),
        "stalled client must see disconnect once guard shuts down"
    );
}

#[test]
fn tampered_permissions_and_symlink_fail_closed_into_isolation() {
    let temp = short_temp_dir();

    // 1. World-writable directory (0777) -> Isolated, permissions untouched.
    let bad_perms_dir = temp.path().join("bad-perms");
    std::fs::create_dir(&bad_perms_dir).unwrap();
    std::fs::set_permissions(&bad_perms_dir, std::fs::Permissions::from_mode(0o777)).unwrap();
    let outcome = acquire_at(
        &EndpointDir {
            path: bad_perms_dir.clone(),
            create_parents: false,
        },
        LaunchMessage {
            args: vec!["ConsorsOffice".into()],
            cwd: None,
            activation_token: None,
        },
        CLIENT_CONNECT_TIMEOUT,
        IO_TIMEOUT,
    )
    .unwrap();
    assert!(matches!(outcome, AcquireOutcome::Isolated));
    assert_eq!(
        std::fs::symlink_metadata(&bad_perms_dir)
            .unwrap()
            .permissions()
            .mode()
            & 0o777,
        0o777,
        "preempted directory must not be mutated"
    );

    // 2. Symlink in place of endpoint directory -> Isolated.
    let real_target = temp.path().join("real");
    std::fs::create_dir(&real_target).unwrap();
    std::fs::set_permissions(&real_target, std::fs::Permissions::from_mode(0o700)).unwrap();
    let sym_dir = temp.path().join("sym-dir");
    std::os::unix::fs::symlink(&real_target, &sym_dir).unwrap();
    let outcome = acquire_at(
        &EndpointDir {
            path: sym_dir,
            create_parents: false,
        },
        LaunchMessage {
            args: vec!["ConsorsOffice".into()],
            cwd: None,
            activation_token: None,
        },
        CLIENT_CONNECT_TIMEOUT,
        IO_TIMEOUT,
    )
    .unwrap();
    assert!(matches!(outcome, AcquireOutcome::Isolated));

    // 3. Symlink in place of lock file -> Isolated (`O_NOFOLLOW`).
    let sym_lock_dir = temp.path().join("sym-lock");
    std::fs::create_dir(&sym_lock_dir).unwrap();
    std::fs::set_permissions(&sym_lock_dir, std::fs::Permissions::from_mode(0o700)).unwrap();
    let decoy = temp.path().join("decoy");
    std::fs::write(&decoy, b"x").unwrap();
    std::os::unix::fs::symlink(&decoy, sym_lock_dir.join(LOCK_FILE_NAME)).unwrap();
    let outcome = acquire_at(
        &EndpointDir {
            path: sym_lock_dir,
            create_parents: false,
        },
        LaunchMessage {
            args: vec!["ConsorsOffice".into()],
            cwd: None,
            activation_token: None,
        },
        CLIENT_CONNECT_TIMEOUT,
        IO_TIMEOUT,
    )
    .unwrap();
    assert!(matches!(outcome, AcquireOutcome::Isolated));
}

#[test]
fn accept_error_backoff_wakes_immediately_on_stop_or_pipe_signal() {
    let (wake_read, wake_write) = make_wakeup_pipe().unwrap();
    let stop = AtomicBool::new(false);

    // Without shutdown signal, a short backoff returns false so the loop retries safely.
    assert!(!wait_accept_error_backoff(wake_read.as_raw_fd(), &stop, 5));

    // A wakeup byte breaks a long backoff immediately and reports shutdown.
    let byte: u8 = 1;
    // SAFETY: `wake_write` is a valid non-blocking pipe write end and `byte` stays live.
    unsafe {
        libc::write(
            wake_write.as_raw_fd(),
            (&raw const byte).cast::<libc::c_void>(),
            1,
        );
    }
    assert!(wait_accept_error_backoff(
        wake_read.as_raw_fd(),
        &stop,
        5_000
    ));

    // When `stop` is already set, backoff returns true immediately without polling.
    stop.store(true, Ordering::Release);
    assert!(wait_accept_error_backoff(
        wake_read.as_raw_fd(),
        &stop,
        5_000
    ));

    // When the wakeup pipe's write end is closed (POLLHUP), backoff returns true immediately.
    let (hup_read, hup_write) = make_wakeup_pipe().unwrap();
    drop(hup_write);
    let running = AtomicBool::new(false);
    assert!(wait_accept_error_backoff(
        hup_read.as_raw_fd(),
        &running,
        5_000
    ));
}

#[test]
fn accept_poll_revents_stop_on_listener_or_wakeup_error_flags() {
    assert_eq!(
        classify_accept_poll_revents(libc::POLLIN, 0),
        AcceptPollAction::Accept
    );
    assert_eq!(
        classify_accept_poll_revents(0, 0),
        AcceptPollAction::Continue
    );
    for fatal_listener in [
        libc::POLLERR,
        libc::POLLHUP,
        libc::POLLNVAL,
        libc::POLLIN | libc::POLLERR,
    ] {
        assert_eq!(
            classify_accept_poll_revents(fatal_listener, 0),
            AcceptPollAction::Stop
        );
    }
    for wake_stop in [libc::POLLIN, libc::POLLHUP, libc::POLLERR, libc::POLLNVAL] {
        assert_eq!(
            classify_accept_poll_revents(libc::POLLIN, wake_stop),
            AcceptPollAction::Stop
        );
    }
}
