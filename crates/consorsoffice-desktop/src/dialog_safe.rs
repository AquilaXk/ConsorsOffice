//! Native message-dialog text hardening for Linux GTK3 `rfd 0.17.2` (PD-482).
//!
//! `rfd 0.17.2` passes the secondary message string directly as the `printf` format parameter of
//! `gtk_message_dialog_format_secondary_text(dialog, description)` instead of `"%s"`. Any user
//! file name containing `%` (such as `100%.docx` or `%n.hwp`) triggers a C format-string bug on
//! Linux. `tauri-plugin-dialog 2.9.0` (which ships `rfd 0.18.0` with the upstream `"%s"` fix)
//! requires Rust 1.94, whereas ConsorsOffice's CI toolchain is pinned at Rust 1.93.1.
//!
//! Until the toolchain moves to Rust 1.94+ and `rfd` upgrades to 0.18+, Linux doubles `%` to `%%`
//! right at the native dialog boundary (never in WebView toasts or IPC error strings), and every
//! platform strips interior NUL bytes so `CString::new` cannot panic. The `Cargo.lock` pin test
//! below fails as soon as `rfd` leaves `0.17.*`, preventing a double-`%%` display regression.

/// Escapes `%` as `%%` and strips NUL bytes for GTK3 `gtk_message_dialog_format_secondary_text`.
#[cfg_attr(
    not(target_os = "linux"),
    allow(
        dead_code,
        reason = "called on Linux; compiled everywhere for unit tests"
    )
)]
pub fn escape_gtk_format(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        match ch {
            '\0' => {}
            '%' => out.push_str("%%"),
            other => out.push(other),
        }
    }
    out
}

/// Prepares a message string for `tauri-plugin-dialog`'s native message dialog.
///
/// On Linux (`rfd 0.17.2` GTK3 backend), `%` is escaped to `%%` and NUL bytes are stripped.
/// On macOS and Windows, only NUL bytes are stripped so displayed text stays verbatim.
pub fn message_text(text: &str) -> String {
    #[cfg(target_os = "linux")]
    {
        escape_gtk_format(text)
    }
    #[cfg(not(target_os = "linux"))]
    {
        if text.contains('\0') {
            text.chars().filter(|&ch| ch != '\0').collect()
        } else {
            text.to_string()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn escape_gtk_format_doubles_percent_signs_and_strips_nul() {
        assert_eq!(escape_gtk_format("보고서.docx"), "보고서.docx");
        assert_eq!(escape_gtk_format("100% 완료.docx"), "100%% 완료.docx");
        assert_eq!(escape_gtk_format("%n%s%p%x.hwp"), "%%n%%s%%p%%x.hwp");
        assert_eq!(escape_gtk_format("a%%b\0c.pdf"), "a%%%%bc.pdf");
    }

    #[test]
    fn message_text_strips_nul_and_preserves_percent_on_non_linux() {
        let stripped = message_text("a\0b.docx");
        assert_eq!(stripped, "ab.docx");
        #[cfg(target_os = "linux")]
        assert_eq!(message_text("50%.docx"), "50%%.docx");
        #[cfg(not(target_os = "linux"))]
        assert_eq!(message_text("50%.docx"), "50%.docx");
    }

    /// Version pin guard (PD-482): fails if `Cargo.lock` upgrades `rfd` past `0.17.*`, alerting
    /// maintainers to remove the Linux `%` -> `%%` workaround once `rfd 0.18+` fixes PR #344 so
    /// native dialogs never display doubled `%%`.
    #[test]
    fn cargo_lock_pins_rfd_0_17_while_gtk_percent_escaping_is_active() {
        let lock = include_str!("../../../Cargo.lock");
        let mut versions = Vec::new();
        let mut lines = lock.lines();
        while let Some(line) = lines.next() {
            if line.trim() == r#"name = "rfd""# {
                if let Some(ver_line) = lines.next() {
                    let ver = ver_line
                        .trim()
                        .strip_prefix(r#"version = ""#)
                        .and_then(|s| s.strip_suffix('"'))
                        .expect("rfd version line in Cargo.lock");
                    versions.push(ver.to_string());
                }
            }
        }
        assert!(
            !versions.is_empty(),
            "expected rfd package entry in Cargo.lock"
        );
        for ver in &versions {
            assert!(
                ver.starts_with("0.17."),
                "rfd upgraded to {ver}; remove Linux `%` -> `%%` escaping in dialog_safe.rs (rfd 0.18+ includes PR #344)"
            );
        }
    }

    /// Structural guard: every native message dialog carrying a user file name routes its message
    /// through `dialog_safe::message_text`.
    #[test]
    fn all_five_filename_message_dialogs_use_dialog_safe_and_korean_ok_button() {
        let confirm = include_str!("confirm_dialog.rs")
            .split("#[cfg(test)]")
            .next()
            .unwrap();
        assert!(confirm.contains("crate::dialog_safe::message_text(spec.message)"));
        assert!(confirm.contains("crate::dialog_safe::message_text(&message)"));

        let main = include_str!("main.rs")
            .split("#[cfg(test)]")
            .next()
            .unwrap();
        assert_eq!(
            main.matches("dialog_safe::message_text(").count(),
            2,
            "both confirm_other_extension and save_tracked must wrap their dialog messages"
        );

        let save_err = include_str!("save_error.rs")
            .split("#[cfg(test)]")
            .next()
            .unwrap();
        assert!(save_err.contains("crate::dialog_safe::message_text(&err.dialog_body())"));
        assert!(save_err.contains(r#"MessageDialogButtons::OkCustom("확인".into())"#));
        assert!(!save_err.contains("MessageDialogButtons::Ok)"));

        let open_fb = include_str!("open_feedback.rs")
            .split("#[cfg(test)]")
            .next()
            .unwrap();
        assert!(open_fb.contains("crate::dialog_safe::message_text(&text)"));
        assert!(open_fb.contains(r#"MessageDialogButtons::OkCustom("확인".into())"#));
        assert!(!open_fb.contains("MessageDialogButtons::Ok)"));
    }
}
