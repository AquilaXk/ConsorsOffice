//! Opening the web or mail address of a sheet link in the system's own program (PD-218).
//!
//! This is the one command that takes an address from the page, so it does not trust it: the address
//! has to pass the policy of the cell links (`consorsoffice_formats::link_target`: a plain `http`, `https`
//! or `mailto` address, no control character or space, at most 2,048 characters), parse as a URL with a
//! host for the web schemes and carry no user name or password. `file:`, `javascript:`, `data:`, an
//! address inside the workbook (`#...`) and everything else are refused here as well as in the page.
//! The command opens nothing without a click on the cell (the page sends it from the click only) and
//! asks no question, as the document editor's links ask none.

use crate::shell_caller::ShellCaller;
use consorsoffice_app::copilot::types::NetworkMode;

/// The address to hand to the system, or `None` when it is not a plain web or mail address.
pub(crate) fn open_target(raw: &str) -> Option<String> {
    let kept = consorsoffice_formats::link_target(raw)?;
    let url = tauri::Url::parse(&kept).ok()?;
    let allowed = match url.scheme() {
        "http" | "https" => url.host_str().is_some_and(|host| !host.is_empty()),
        "mailto" => !url.path().is_empty() && !has_attachment_param(&url),
        _ => false,
    };
    (allowed && url.username().is_empty() && url.password().is_none()).then(|| url.to_string())
}

fn has_attachment_param(url: &tauri::Url) -> bool {
    url.query_pairs().any(|(key, _)| {
        matches!(
            key.to_ascii_lowercase().as_str(),
            "attach" | "attachment" | "attachments"
        )
    })
}

fn raw_authority_host(raw: &str) -> Option<&str> {
    let (_, rest) = raw.trim().split_once("://")?;
    let authority = rest.split(['/', '?', '#']).next()?;
    let hostport = authority.rsplit('@').next().unwrap_or(authority);
    if let Some(after_open) = hostport.strip_prefix('[') {
        let close = after_open.find(']')?;
        return Some(&after_open[..close]);
    }
    Some(hostport.split(':').next().unwrap_or(hostport))
}

/// Validates a link against both syntax/scheme rules and the active [`NetworkMode`].
/// Checks both the raw authority host (before URL normalization converts decimal/hex/octal IPs to
/// canonical dotted-quad form) and the parsed host. `mailto:` remains permitted locally.
pub(crate) fn open_target_for_network_mode(raw: &str, mode: NetworkMode) -> Result<String, String> {
    let target = open_target(raw).ok_or_else(|| "열 수 없는 주소입니다.".to_string())?;
    let url = tauri::Url::parse(&target).map_err(|_| "열 수 없는 주소입니다.".to_string())?;
    if matches!(url.scheme(), "http" | "https") {
        let host = url
            .host_str()
            .ok_or_else(|| "열 수 없는 주소입니다.".to_string())?;
        let raw_ok = mode == NetworkMode::Cloud
            || raw_authority_host(raw).is_some_and(|raw_host| {
                crate::enterprise_policy::host_allowed_for_network_mode(raw_host, mode, true)
            });
        if !raw_ok || !crate::enterprise_policy::host_allowed_for_network_mode(host, mode, true) {
            return Err("네트워크 분리 정책에 따라 외부 링크를 열 수 없습니다.".to_string());
        }
    }
    Ok(target)
}

/// Opens `url` in the default browser or mail program.
#[tauri::command]
pub async fn open_link(_caller: ShellCaller, url: String) -> Result<(), String> {
    let policy = crate::enterprise_policy::runtime_policy()
        .map_err(|_| "기업 정책 설정을 확인하지 못해 링크를 열 수 없습니다.".to_string())?;
    let target = open_target_for_network_mode(&url, policy.network_mode)?;
    tauri::async_runtime::spawn_blocking(move || crate::system_open::open_target(target))
        .await
        .map_err(|_| "주소를 열지 못했습니다.".to_string())?
        .map_err(|_| "주소를 열지 못했습니다.".to_string())
}

#[cfg(test)]
mod tests {
    use super::{open_target, open_target_for_network_mode};
    use consorsoffice_app::copilot::types::NetworkMode;

    #[test]
    fn web_and_mail_addresses_pass_as_the_system_reads_them() {
        assert_eq!(
            open_target(" https://example.com/a?b=1&c=2 ").as_deref(),
            Some("https://example.com/a?b=1&c=2")
        );
        assert_eq!(
            open_target("http://Example.COM").as_deref(),
            Some("http://example.com/")
        );
        assert_eq!(
            open_target("mailto:me@example.com?subject=hi").as_deref(),
            Some("mailto:me@example.com?subject=hi")
        );
    }

    #[test]
    fn every_other_address_is_refused() {
        for bad in [
            "",
            "javascript:alert(1)",
            " JaVaScRiPt:alert(1)",
            "file:///etc/passwd",
            "file://localhost/etc/passwd",
            "data:text/html,<script>alert(1)</script>",
            "vbscript:x",
            "ftp://example.com/",
            "tel:+8210",
            "ssh://example.com",
            "about:blank",
            "#Sheet1!A1",
            "https://",
            "https:///etc/passwd",
            "https://user:secret@example.com/",
            "https://user@example.com/",
            "https://exa mple.com/",
            "https://example.com/\u{7}",
            "mailto:",
            "mailto:victim@example.com?attach=/etc/passwd",
            "mailto:victim@example.com?ATTACHMENT=c:\\boot.ini",
            "mailto:victim@example.com?attachments=/etc/shadow",
            "mailto:victim@example.com?%61ttach=/etc/passwd",
            "example.com",
            "//example.com",
            "\\\\server\\share\\a.exe",
            "C:\\Windows\\System32\\calc.exe",
            "/Applications/Calculator.app",
            "-a Calculator",
        ] {
            assert_eq!(open_target(bad), None, "{bad:?}");
        }
        assert_eq!(
            open_target(&format!("https://example.com/{}", "x".repeat(2_048))),
            None
        );
    }

    #[test]
    fn network_mode_guards_http_links_and_keeps_mailto_local() {
        for url in [
            "https://example.com/docs",
            "http://10.0.0.10/wiki",
            "http://127.0.0.1:8080/",
            "mailto:ops@example.com?subject=hi",
        ] {
            assert!(
                open_target_for_network_mode(url, NetworkMode::Cloud).is_ok(),
                "{url}"
            );
        }
        for allowed_lb in [
            "http://127.0.0.1:8080/",
            "https://[::1]:8443/app",
            "http://localhost:3000/",
            "mailto:ops@example.com",
        ] {
            assert!(
                open_target_for_network_mode(allowed_lb, NetworkMode::LoopbackOnly).is_ok(),
                "{allowed_lb}"
            );
        }
        for blocked_lb in [
            "https://example.com/",
            "https://10.0.0.10/",
            "https://192.168.1.5/",
            "http://printer.local/",
            "http://intranet/",
            "http://2130706433/",
            "http://0x7f000001/",
            "http://0177.0.0.1/",
            "http://127.1/",
        ] {
            assert!(
                open_target_for_network_mode(blocked_lb, NetworkMode::LoopbackOnly).is_err(),
                "{blocked_lb}"
            );
        }
        for allowed_lan in [
            "http://127.0.0.1:8080/",
            "https://10.20.30.40/",
            "https://172.16.5.4/",
            "https://192.168.0.1/",
            "https://[fd00::1]/",
            "https://[fe80::1]/",
            "https://wiki.local/",
            "http://intranet/portal",
            "mailto:ops@example.com",
        ] {
            assert!(
                open_target_for_network_mode(allowed_lan, NetworkMode::LanOnly).is_ok(),
                "{allowed_lan}"
            );
        }
        for blocked_lan in [
            "https://example.com/",
            "https://8.8.8.8/",
            "http://169.254.169.254/latest/meta-data/",
            "https://172.32.0.1/",
            "https://100.64.0.1/",
            "https://[::ffff:127.0.0.1]/",
            "http://2130706433/",
            "http://0x7f000001/",
            "http://0177.0.0.1/",
            "http://127.1/",
        ] {
            assert!(
                open_target_for_network_mode(blocked_lan, NetworkMode::LanOnly).is_err(),
                "{blocked_lan}"
            );
        }
    }
}
