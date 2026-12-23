//! v0.3.0 macOS desktop contracts (PD-099, PD-126, PD-189): Dock recent items and the Dock terminate
//! save-prompt queue. Source contracts only: the real Dock menu and system terminate need a GUI run.

/// Opening a file or saving to a new path notes the document with the system recent list, and
/// clearing the in-app list leaves the Dock list alone. Finder opens (including Dock recent items)
/// reuse the same open queue.
#[test]
fn dock_recent_items_are_noted_on_open_and_new_path_save_and_clear_leaves_them_alone() {
    let recent = include_str!("../../os_recent.rs");
    assert!(recent.contains("NSDocumentController::sharedDocumentController"));
    assert!(recent.contains("noteNewRecentDocumentURL(&url)"));
    assert!(recent.contains("MainThreadMarker::new()"));
    assert!(recent.contains("app.run_on_main_thread"));
    assert!(recent.contains("#[cfg(not(target_os = \"macos\"))]"));
    let non_mac = &recent[recent.find("#[cfg(not(target_os = \"macos\"))]").unwrap()..];
    assert!(non_mac.contains("pub fn note_recent_document(_app: &AppHandle, _path: &Path) {}"));
    assert!(!non_mac.contains("NSDocumentController"));

    let commands = include_str!("../../window_commands.rs");
    let open = &commands[commands.find("fn open_path_with_token").unwrap()..];
    let open = &open[..open.find("\nfn read_open_target").unwrap()];
    assert!(open.contains("state.remember(app, &shown);"));
    assert!(open.contains("crate::os_recent::note_recent_document(app, &shown);"));

    let saved = &commands[commands.find("pub fn note_saved_path").unwrap()..];
    let saved = &saved[..saved.find("\npub fn tracked_file").unwrap()];
    assert!(saved.contains("state.remember(app, &shown);"));
    assert!(saved.contains("crate::os_recent::note_recent_document(app, &shown);"));

    let clear = &commands[commands.find("pub fn clear_recent_documents").unwrap()..];
    let clear = &clear[..clear.find("\npub async fn open_recent_document").unwrap()];
    assert!(clear.contains("clear_recents"));
    assert!(
        !clear.contains("os_recent"),
        "clearing the in-app list does not remove the system Dock list (PD-126)"
    );

    let open_recent = &commands[commands.find("pub async fn open_recent_document").unwrap()..];
    assert!(open_recent.contains("open_path(&handle, &path)"));
    let urls = &commands[commands.find("pub fn open_urls").unwrap()..];
    let urls = &urls[..urls.find("\npub fn handle_second_instance").unwrap()];
    assert!(urls.contains("open_files(&app, &file_url_paths(&urls))"));

    let main = include_str!("../../main.rs");
    let production = main.split("#[cfg(test)]").next().unwrap();
    let handler = &production[production.find("fn handle_run_event").unwrap()..];
    assert!(handler.contains("tauri::RunEvent::Opened { urls }"));
    assert!(handler.contains("window_commands::open_urls(app, urls)"));
    assert!(handler.contains("tauri::RunEvent::Reopen {"));
    assert!(handler.contains("has_visible_windows: false"));
    assert!(handler.contains("window_commands::reopen_on_dock_click(app)"));
}

/// The Dock terminate hook is installed on macOS after the event loop is built and before it runs,
/// and a cancelled save prompt answers the waiting system terminate with "cancel".
#[test]
fn dock_terminate_is_installed_before_the_event_loop_and_cancel_replies_false() {
    let main = include_str!("../../main.rs");
    let production = main.split("#[cfg(test)]").next().unwrap();
    let install = production
        .find("macos_terminate::install(app.handle())")
        .unwrap();
    let run = production.find("app.run(handle_run_event)").unwrap();
    assert!(install < run);
    let before = &production[install.saturating_sub(200)..install];
    assert!(
        before.contains("#[cfg(target_os = \"macos\")]"),
        "the terminate hook is macOS only: {before}"
    );
    let handler = &production[production.find("fn handle_run_event").unwrap()..];
    assert!(handler.contains("tauri::RunEvent::ExitRequested {"));
    assert!(handler.contains("code: None, api, .."));
    assert!(handler.contains("api.prevent_exit();"));
    assert!(handler.contains("app_quit::request_app_quit(app);"));

    let terminate = include_str!("../../macos_terminate.rs");
    let production = terminate.split("#[cfg(test)]").next().unwrap();
    assert!(production.contains("sel!(applicationShouldTerminate:)"));
    assert!(production.contains("app_quit::request_terminate"));
    assert!(production.contains("Some(Terminate::Later(_)) => TERMINATE_LATER"));
    assert!(production.contains("Some(Terminate::Now) | None => TERMINATE_NOW"));
    assert!(production.contains("replyToApplicationShouldTerminate(terminate)"));

    let quit = include_str!("../../app_quit.rs");
    let production = quit.split("#[cfg(test)]").next().unwrap();
    let request = &production[production.find("pub fn request_terminate").unwrap()..];
    let request = &request[..request.find("\n}\n").unwrap()];
    assert!(request.contains("terminate_decision(app, false)"));
    let cancel = &production[production.find("pub fn cancel_quit").unwrap()..];
    let cancel = &cancel[..cancel.find("\n}\n").unwrap()];
    assert!(cancel.contains("if app.state::<AppQuit>().cancel()"));
    assert!(cancel.contains("reply_to_terminate(app, false);"));
}
