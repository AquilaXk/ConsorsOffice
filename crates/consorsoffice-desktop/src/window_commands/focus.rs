//! Cross-platform window focus, unminimize, and macOS Dock reopen helpers (PD-482).
//!
//! Calling `window.unminimize(); window.show(); window.set_focus();` directly from a background
//! thread drops `set_focus()` on Windows and Linux because `tao` updates its minimized state
//! asynchronously (`execute_in_thread` on Windows; GTK `window-state-event` atomic on Linux) and
//! skips `set_focus()` while the stale minimized flag is still set. Running the sequence on the
//! main thread resolves the Windows race synchronously, and calling GTK `deiconify()` +
//! `set_startup_id()` + `present()` directly resolves the Linux Wayland/X11 focus drop.

use tauri::{AppHandle, Manager, WebviewWindow};

use crate::windows::PRIMARY_LABEL;

/// Unminimizes, shows, and focuses `win` directly on the UI main thread.
pub(crate) fn raise_window_now(win: &WebviewWindow, activation_token: Option<&str>) {
    #[cfg(target_os = "linux")]
    {
        use gtk::prelude::GtkWindowExt;
        if let Ok(gtk_win) = win.gtk_window() {
            if let Some(token) = activation_token.filter(|t| !t.is_empty()) {
                gtk_win.set_startup_id(token);
            }
            gtk_win.deiconify();
            gtk_win.present();
        }
    }
    #[cfg(not(target_os = "linux"))]
    let _ = activation_token;

    let _ = win.unminimize();
    let _ = win.show();
    let _ = win.set_focus();
}

/// Unminimizes, shows, and focuses `window` on the UI main thread, optionally applying a Linux
/// compositor activation token (`XDG_ACTIVATION_TOKEN` / `DESKTOP_STARTUP_ID`).
pub(crate) fn raise_window(window: &WebviewWindow, activation_token: Option<String>) {
    let win = window.clone();
    let app = window.app_handle().clone();
    let _ = app.run_on_main_thread(move || {
        raise_window_now(&win, activation_token.as_deref());
    });
}

pub(crate) fn raise(window: &WebviewWindow) {
    raise_window(window, None);
}

pub(crate) fn focus_window_with_token(
    app: &AppHandle,
    label: &str,
    activation_token: Option<String>,
) {
    if let Some(window) = app.get_webview_window(label) {
        raise_window(&window, activation_token);
    }
}

pub(crate) fn pick_existing_window_label(app: &AppHandle) -> Option<String> {
    let suppressed = super::is_reveal_suppressed(app, PRIMARY_LABEL);
    if !suppressed && app.get_webview_window(PRIMARY_LABEL).is_some() {
        Some(PRIMARY_LABEL.to_string())
    } else {
        app.webview_windows()
            .keys()
            .filter(|label| !super::is_reveal_suppressed(app, label))
            .min()
            .cloned()
    }
}

pub(crate) fn focus_existing_window(app: &AppHandle, activation_token: Option<String>) {
    if let Some(label) = pick_existing_window_label(app) {
        focus_window_with_token(app, &label, activation_token);
    }
}

/// Restores a minimized window when the user clicks the macOS Dock icon with no visible windows,
/// or opens a fresh home hub window if no window remains.
#[cfg(target_os = "macos")]
pub fn reopen_on_dock_click(app: &AppHandle) {
    if let Some(label) = pick_existing_window_label(app) {
        focus_window_with_token(app, &label, None);
    } else {
        let _ = super::create_primary_window(app, crate::windows::WindowKind::Start);
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn focus_and_reopen_wiring_preserves_main_thread_gtk_and_macos_reopen() {
        let focus_src = include_str!("focus.rs")
            .split("#[cfg(test)]")
            .next()
            .unwrap();
        for required in [
            "app.run_on_main_thread(",
            "win.gtk_window()",
            "gtk_win.set_startup_id(token)",
            "gtk_win.deiconify()",
            "gtk_win.present()",
            "win.unminimize()",
            "win.show()",
            "win.set_focus()",
        ] {
            assert!(
                focus_src.contains(required),
                "missing focus invariant: {required}"
            );
        }

        let main_src = include_str!("../main.rs")
            .split("#[cfg(test)]")
            .next()
            .unwrap();
        assert!(main_src.contains("tauri::RunEvent::Reopen"));
        assert!(main_src.contains("has_visible_windows: false"));
        assert!(main_src.contains("window_commands::reopen_on_dock_click(app)"));
        assert!(main_src.contains("app.resources_table().add(guard)"));
        assert!(!main_src.contains("tauri_plugin_single_instance"));
    }
}
