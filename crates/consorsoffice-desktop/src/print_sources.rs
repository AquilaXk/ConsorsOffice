//! Printer paper sources (PD-1045, PD-1056): the default printer's trays for the page setup dialog and
//! the selected tray for the print request.
//!
//! Windows reads the default printer's DEVMODE (`dmDefaultSource`) and its bins with
//! `DeviceCapabilitiesW` (`DC_BINS`, `DC_BINNAMES`); the bin numbers are the engine's
//! `RichPaperSource.first`/`other`. macOS lists the default printer's PPD `InputSlot` choices
//! through the system `lpoptions` tool and maps a numeric id back to the PPD option when printing
//! (the PPD option is put on the shared `NSPrintInfo` as the primary/secondary paper feed).
//! Linux lists the default printer's `InputSlot`/`MediaSource` choices from CUPS `lpoptions -l`
//! but cannot preselect a tray for the GTK dialog, so the list is reported with a reason saying
//! the dialog still owns the tray.

use serde::Serialize;
use tauri::WebviewWindow;

use crate::shell_caller::ShellCaller;
use crate::IpcError;

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PrintTray {
    pub id: u16,
    pub name: String,
    pub default: bool,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PrintSourceInfo {
    pub platform: &'static str,
    pub supported: bool,
    pub reason: String,
    pub printer: Option<String>,
    pub trays: Vec<PrintTray>,
}

/// Lists the default printer and its trays (`list_paper_sources`).
#[tauri::command]
pub fn list_paper_sources(_caller: ShellCaller) -> PrintSourceInfo {
    platform::source_info()
}

/// Opens the print dialog after applying the document's paper source (`print_webview_with`).
#[tauri::command]
pub fn print_webview_with(
    _caller: ShellCaller,
    window: WebviewWindow,
    first: Option<u16>,
    other: Option<u16>,
) -> Result<(), IpcError> {
    platform::apply_selection(first.unwrap_or(0), other.unwrap_or(0));
    window.print().map_err(|err| {
        eprintln!("print_webview_with: {err}");
        IpcError::new("인쇄 대화상자를 열지 못했습니다.")
    })
}

#[cfg(any(unix, test))]
mod cups {
    use super::PrintTray;
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    use std::path::Path;
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    use std::process::Command;

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    const LPDEFAULT_PATHS: [&str; 2] = ["/usr/bin/lpoptions", "/usr/local/bin/lpoptions"];

    #[derive(Clone, Debug, PartialEq, Eq)]
    pub(super) struct RawTray {
        pub(super) key: String,
        pub(super) value: String,
        pub(super) name: String,
        pub(super) default: bool,
    }

    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    pub(super) enum LpReadError {
        Missing,
        Failed,
    }

    // One `lpoptions -l` option line: `InputSlot/Media Source: *Auto Tray1 Tray2`.
    pub(super) fn parse_lpoptions(output: &str) -> Vec<RawTray> {
        let mut trays: Vec<RawTray> = Vec::new();
        for line in output.lines() {
            let Some((left, right)) = line.split_once(':') else {
                continue;
            };
            let key = left.split('/').next().unwrap_or("").trim();
            if key != "InputSlot" && key != "MediaSource" {
                continue;
            }
            trays.clear();
            for token in right.split_whitespace() {
                let has_slash = token.contains('/');
                let starts_choice = has_slash || token.starts_with('*');
                if !starts_choice {
                    if let Some(last) = trays.last_mut() {
                        if !last.name.is_empty() {
                            last.name.push(' ');
                        }
                        last.name.push_str(token.trim());
                    }
                    continue;
                }
                let (default, token) = match token.strip_prefix('*') {
                    Some(rest) => (true, rest),
                    None => (false, token),
                };
                let (value, name) = match token.split_once('/') {
                    Some((value, name)) => (value.trim(), name.trim()),
                    None => (token.trim(), token.trim()),
                };
                if value.is_empty() {
                    continue;
                }
                trays.push(RawTray {
                    key: key.to_string(),
                    value: value.to_string(),
                    name: if name.is_empty() {
                        value.to_string()
                    } else {
                        name.to_string()
                    },
                    default,
                });
            }
            if !trays.is_empty() {
                break;
            }
        }
        trays
    }

    pub(super) fn numbered_trays(raw: &[RawTray]) -> Vec<PrintTray> {
        raw.iter()
            .enumerate()
            .map(|(index, tray)| PrintTray {
                id: u16::try_from(index + 1).unwrap_or(u16::MAX),
                name: tray.name.clone(),
                default: tray.default,
            })
            .collect()
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    pub(super) fn lpoptions_program() -> Option<&'static str> {
        LPDEFAULT_PATHS
            .iter()
            .copied()
            .find(|path| Path::new(path).exists())
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    pub(super) fn run_lpoptions(printer: Option<&str>) -> Result<Vec<RawTray>, LpReadError> {
        let path = lpoptions_program().ok_or(LpReadError::Missing)?;
        let mut command = Command::new(path);
        if let Some(printer) = printer {
            command.args(["-p", printer]);
        }
        command.arg("-l");
        let output = command.output().map_err(|_| LpReadError::Missing)?;
        if !output.status.success() {
            return Err(LpReadError::Failed);
        }
        Ok(parse_lpoptions(&String::from_utf8_lossy(&output.stdout)))
    }
}

#[cfg(any(target_os = "macos", test))]
mod macos_pure {
    use super::cups::{numbered_trays, RawTray};
    use super::{PrintSourceInfo, PrintTray};

    pub(super) fn feed_pair(
        first: u16,
        other: u16,
        trays: &[RawTray],
    ) -> (Option<&RawTray>, Option<&RawTray>) {
        let tray_of = |bin: u16| -> Option<&RawTray> {
            if bin == 0 {
                return None;
            }
            trays.get(usize::from(bin) - 1)
        };
        let secondary_bin = if other != 0 { other } else { first };
        (tray_of(first), tray_of(secondary_bin))
    }

    pub(super) fn mac_source_info(
        has_printers: bool,
        printer: Option<String>,
        read: Result<Vec<RawTray>, super::cups::LpReadError>,
    ) -> PrintSourceInfo {
        let trays: Vec<PrintTray> = read
            .as_ref()
            .map_or_else(|_| Vec::new(), |raw| numbered_trays(raw));
        let reason = if !has_printers {
            "사용할 수 있는 프린터가 없습니다.".to_string()
        } else if printer.is_none() {
            "기본 프린터가 없습니다.".to_string()
        } else if read.is_err() {
            "프린터에서 용지함 정보를 읽지 못했습니다.".to_string()
        } else if trays.is_empty() {
            "이 프린터는 용지함 선택 항목을 알려 주지 않습니다.".to_string()
        } else {
            String::new()
        };
        PrintSourceInfo {
            platform: "macos",
            supported: true,
            reason,
            printer,
            trays,
        }
    }
}

#[cfg(any(windows, test))]
mod windows_pure {
    use super::{PrintSourceInfo, PrintTray};

    const BIN_NAME_SLOTS: usize = 24;

    fn bin_name(raw: &[u16], slot: usize) -> String {
        let start = slot.saturating_mul(BIN_NAME_SLOTS);
        let end = start.saturating_add(BIN_NAME_SLOTS).min(raw.len());
        if start >= raw.len() || end <= start {
            return String::new();
        }
        let slice = &raw[start..end];
        let stop = slice.iter().position(|&ch| ch == 0).unwrap_or(slice.len());
        String::from_utf16_lossy(&slice[..stop])
    }

    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    pub(super) enum TrayReadError {
        OpenPrinter,
        PrinterInfo,
        Capabilities,
    }

    pub(super) fn tray_entries(
        bins: &[u16],
        names: &[u16],
        got_names: usize,
        default_source: u16,
    ) -> Vec<PrintTray> {
        let mut trays = Vec::new();
        let mut seen: Vec<u16> = Vec::new();
        for (index, &bin) in bins.iter().enumerate() {
            if bin == 0 || seen.contains(&bin) {
                continue;
            }
            seen.push(bin);
            let raw_name = if index < got_names {
                bin_name(names, index)
            } else {
                String::new()
            };
            let name = if raw_name.trim().is_empty() {
                format!("용지함 {bin}")
            } else {
                raw_name
            };
            trays.push(PrintTray {
                id: bin,
                name,
                default: bin == default_source,
            });
        }
        trays
    }

    pub(super) fn windows_source_info(
        printer: Option<String>,
        read: Result<Vec<PrintTray>, TrayReadError>,
    ) -> PrintSourceInfo {
        let Some(printer) = printer else {
            return PrintSourceInfo {
                platform: "windows",
                supported: true,
                reason: "기본 프린터가 없습니다.".to_string(),
                printer: None,
                trays: Vec::new(),
            };
        };
        let (trays, reason) = match read {
            Ok(trays) if trays.is_empty() => (
                trays,
                "이 프린터는 용지함을 알려 주지 않습니다.".to_string(),
            ),
            Ok(trays) => (trays, String::new()),
            Err(_) => (
                Vec::new(),
                "프린터 드라이버에서 용지함 정보를 읽지 못했습니다.".to_string(),
            ),
        };
        PrintSourceInfo {
            platform: "windows",
            supported: true,
            reason,
            printer: Some(printer),
            trays,
        }
    }
}

#[cfg(any(target_os = "linux", test))]
mod linux_pure {
    use super::cups::{numbered_trays, LpReadError, RawTray};
    use super::PrintSourceInfo;

    pub(super) fn default_printer_name(
        lpdest: Option<&str>,
        printer_env: Option<&str>,
        lpstat_d: Option<&str>,
    ) -> Option<String> {
        let env_name = |value: Option<&str>| {
            value
                .map(str::trim)
                .filter(|name| !name.is_empty())
                .map(str::to_string)
        };
        env_name(lpdest)
            .or_else(|| env_name(printer_env))
            .or_else(|| {
                lpstat_d.and_then(|output| {
                    output.lines().find_map(|line| {
                        let (_, rest) = line.split_once(':')?;
                        let name = rest.trim();
                        if name.is_empty()
                            || name
                                .to_ascii_lowercase()
                                .contains("no system default destination")
                        {
                            None
                        } else {
                            Some(name.to_string())
                        }
                    })
                })
            })
    }

    pub(super) fn linux_source_info(
        printer: Option<String>,
        read: Result<Vec<RawTray>, LpReadError>,
    ) -> PrintSourceInfo {
        let Some(printer) = printer else {
            return PrintSourceInfo {
                platform: "linux",
                supported: false,
                reason: "기본 프린터가 없습니다.".to_string(),
                printer: None,
                trays: Vec::new(),
            };
        };
        let (trays, reason) = match read {
            Ok(raw) if raw.is_empty() => (
                Vec::new(),
                "이 프린터는 용지함 선택 항목을 알려 주지 않습니다.".to_string(),
            ),
            Ok(raw) => (
                numbered_trays(&raw),
                "Linux의 GTK 인쇄 대화상자는 용지함을 대화상자 안에서 고르며, 셸이 고른 용지함을 미리 적용할 수 없습니다.".to_string(),
            ),
            Err(LpReadError::Missing) => (
                Vec::new(),
                "Linux에서 용지함 정보를 읽을 lpoptions 명령을 찾지 못했습니다.".to_string(),
            ),
            Err(LpReadError::Failed) => (
                Vec::new(),
                "프린터 드라이버에서 용지함 정보를 읽지 못했습니다.".to_string(),
            ),
        };
        PrintSourceInfo {
            platform: "linux",
            supported: false,
            reason,
            printer: Some(printer),
            trays,
        }
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use super::cups::{self, RawTray};
    use super::PrintSourceInfo;
    use objc2_app_kit::{NSPrintInfo, NSPrinter};
    use objc2_foundation::{NSArray, NSString};
    use std::ffi::c_void;

    const PM_PRIMARY_PAPER_FEED: &str = "com.apple.print.PrintSettings.PMPrimaryPaperFeed";
    const PM_SECONDARY_PAPER_FEED: &str = "com.apple.print.PrintSettings.PMSecondaryPaperFeed";

    #[link(name = "ApplicationServices", kind = "framework")]
    extern "C" {
        fn PMPrintSettingsSetValue(
            settings: *mut c_void,
            key: *const c_void,
            value: *const c_void,
            locked: u8,
        ) -> i32;
    }

    fn printer_names() -> Vec<String> {
        let names = NSPrinter::printerNames();
        names.iter().map(|name| name.to_string()).collect()
    }

    fn default_printer_name() -> Option<String> {
        NSPrintInfo::defaultPrinter().map(|printer| printer.name().to_string())
    }

    fn trays_for(printer: &str) -> Vec<RawTray> {
        cups::run_lpoptions(Some(printer)).unwrap_or_default()
    }

    pub fn source_info() -> PrintSourceInfo {
        let printers = printer_names();
        let default = default_printer_name();
        let printer = default.or_else(|| {
            let shared = NSPrintInfo::sharedPrintInfo();
            Some(shared.printer().name().to_string())
        });
        let printer = printer.filter(|name| printers.iter().any(|known| known == name));
        let read = printer
            .as_deref()
            .map_or(Ok(Vec::new()), |name| cups::run_lpoptions(Some(name)));
        super::macos_pure::mac_source_info(!printers.is_empty(), printer, read)
    }

    fn set_feed(settings: *mut c_void, key: &str, tray: &RawTray) {
        let key_cf = NSString::from_str(key);
        let option_key = NSString::from_str(&tray.key);
        let option_value = NSString::from_str(&tray.value);
        let value = NSArray::from_retained_slice(&[option_key, option_value]);
        let status = unsafe {
            PMPrintSettingsSetValue(
                settings,
                &*key_cf as *const NSString as *const c_void,
                &*value as *const NSArray<NSString> as *const c_void,
                0,
            )
        };
        if status != 0 {
            eprintln!("paper feed {key}: PMPrintSettingsSetValue returned {status}");
        }
    }

    pub fn apply_selection(first: u16, other: u16) {
        let info = NSPrintInfo::sharedPrintInfo();
        let Some(printer_name) = default_printer_name() else {
            return;
        };
        let Some(printer) = NSPrinter::printerWithName(&NSString::from_str(&printer_name)) else {
            return;
        };
        info.setPrinter(&printer);
        let trays = trays_for(&printer_name);
        let (primary, secondary) = super::macos_pure::feed_pair(first, other, &trays);
        let settings = info.PMPrintSettings().as_ptr();
        if let Some(primary) = primary {
            set_feed(settings, PM_PRIMARY_PAPER_FEED, primary);
        }
        if let Some(secondary) = secondary {
            set_feed(settings, PM_SECONDARY_PAPER_FEED, secondary);
        }
        info.updateFromPMPrintSettings();
    }
}

#[cfg(windows)]
mod platform {
    use super::windows_pure::{tray_entries, windows_source_info, TrayReadError};
    use super::{PrintSourceInfo, PrintTray};
    use windows_sys::Win32::Graphics::Printing::{
        ClosePrinter, GetDefaultPrinterW, GetPrinterW, OpenPrinterW, PRINTER_HANDLE,
        PRINTER_INFO_2W,
    };
    use windows_sys::Win32::Storage::Xps::{DeviceCapabilitiesW, DC_BINNAMES, DC_BINS};

    fn default_printer_wide() -> Option<Vec<u16>> {
        let mut len: u32 = 0;
        unsafe {
            GetDefaultPrinterW(std::ptr::null_mut(), &mut len);
        }
        if len == 0 {
            return None;
        }
        let mut buffer = vec![0u16; len as usize];
        let ok = unsafe { GetDefaultPrinterW(buffer.as_mut_ptr(), &mut len) };
        if ok == 0 {
            return None;
        }
        buffer.truncate(len as usize);
        while buffer.last() == Some(&0) {
            buffer.pop();
        }
        Some(buffer)
    }

    fn trays_of(printer: &[u16]) -> Result<Vec<PrintTray>, TrayReadError> {
        let mut handle = PRINTER_HANDLE::default();
        let opened = unsafe { OpenPrinterW(printer.as_ptr(), &mut handle, std::ptr::null()) };
        if opened == 0 {
            return Err(TrayReadError::OpenPrinter);
        }
        let result = trays_of_open_printer(printer, handle);
        unsafe {
            ClosePrinter(handle);
        }
        result
    }

    fn trays_of_open_printer(
        printer: &[u16],
        handle: PRINTER_HANDLE,
    ) -> Result<Vec<PrintTray>, TrayReadError> {
        let mut needed: u32 = 0;
        unsafe {
            GetPrinterW(handle, 2, std::ptr::null_mut(), 0, &mut needed);
        }
        if needed == 0 {
            return Err(TrayReadError::PrinterInfo);
        }
        let words = (needed as usize).div_ceil(std::mem::size_of::<usize>());
        let mut buffer = vec![0usize; words];
        let ok = unsafe {
            GetPrinterW(
                handle,
                2,
                buffer.as_mut_ptr().cast::<u8>(),
                needed,
                &mut needed,
            )
        };
        if ok == 0 {
            return Err(TrayReadError::PrinterInfo);
        }
        let info = buffer.as_ptr() as *const PRINTER_INFO_2W;
        let devmode = unsafe { (*info).pDevMode };
        let default_source = if devmode.is_null() {
            0
        } else {
            unsafe { (*devmode).Anonymous1.Anonymous1.dmDefaultSource.max(0) as u16 }
        };
        let count = unsafe {
            DeviceCapabilitiesW(
                printer.as_ptr(),
                std::ptr::null(),
                DC_BINS,
                std::ptr::null_mut(),
                devmode,
            )
        };
        if count < 0 {
            return Err(TrayReadError::Capabilities);
        }
        if count == 0 {
            return Ok(Vec::new());
        }
        let count_usize = count as usize;
        let mut bins = vec![0u16; count_usize];
        let got_bins = unsafe {
            DeviceCapabilitiesW(
                printer.as_ptr(),
                std::ptr::null(),
                DC_BINS,
                bins.as_mut_ptr(),
                devmode,
            )
        };
        if got_bins < 0 {
            return Err(TrayReadError::Capabilities);
        }
        if got_bins == 0 {
            return Ok(Vec::new());
        }
        let entries = count_usize.min(got_bins as usize);
        bins.truncate(entries);
        let mut names = vec![0u16; count_usize.saturating_mul(24)];
        let got_names = unsafe {
            DeviceCapabilitiesW(
                printer.as_ptr(),
                std::ptr::null(),
                DC_BINNAMES,
                names.as_mut_ptr(),
                devmode,
            )
        };
        let got_names = usize::try_from(got_names).unwrap_or(0);
        if names.is_empty() {
            names.push(0);
        }
        Ok(tray_entries(&bins, &names, got_names, default_source))
    }

    pub fn source_info() -> PrintSourceInfo {
        let Some(name) = default_printer_wide() else {
            return windows_source_info(None, Ok(Vec::new()));
        };
        let printer_name = String::from_utf16_lossy(&name);
        windows_source_info(Some(printer_name), trays_of(&name))
    }

    pub fn apply_selection(_first: u16, _other: u16) {
        // wry's WebView2 print enters `window.print()`, whose print preview owns the printer and
        // tray; the shell cannot pass a DEVMODE into it (documented residual in PD-1045/PD-1056).
        // Saving a DEVMODE back onto the printer with DocumentPropertiesW/SetPrinterW would change
        // every later job and cannot be restored around the non-blocking dialog, so it is not done.
    }
}

#[cfg(target_os = "linux")]
mod platform {
    use super::cups;
    use super::linux_pure::{default_printer_name, linux_source_info};
    use super::PrintSourceInfo;
    use std::process::Command;

    fn default_printer() -> Option<String> {
        let lpdest = std::env::var("LPDEST").ok();
        let printer_env = std::env::var("PRINTER").ok();
        let lpstat = Command::new("lpstat")
            .args(["-d"])
            .env("LC_ALL", "C")
            .output()
            .ok()
            .filter(|output| output.status.success())
            .map(|output| String::from_utf8_lossy(&output.stdout).into_owned());
        default_printer_name(lpdest.as_deref(), printer_env.as_deref(), lpstat.as_deref())
    }

    pub fn source_info() -> PrintSourceInfo {
        let Some(printer) = default_printer() else {
            return linux_source_info(None, Ok(Vec::new()));
        };
        let read = cups::run_lpoptions(Some(&printer));
        linux_source_info(Some(printer), read)
    }

    pub fn apply_selection(_first: u16, _other: u16) {}
}

#[cfg(not(any(target_os = "macos", windows, target_os = "linux")))]
mod platform {
    use super::PrintSourceInfo;

    pub fn source_info() -> PrintSourceInfo {
        PrintSourceInfo {
            platform: "linux",
            supported: false,
            reason: "이 운영체제에서는 프린터 용지함 목록을 읽을 수 없습니다.".to_string(),
            printer: None,
            trays: Vec::new(),
        }
    }

    pub fn apply_selection(_first: u16, _other: u16) {}
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lpoptions_input_slot_lists_trays_with_the_default() {
        let output =
            "PageSize/Media Size: *A4 Letter\nInputSlot/Media Source: *Tray1 Tray2/Upper Tray\n";
        let trays = cups::parse_lpoptions(output);
        assert_eq!(trays.len(), 2);
        assert_eq!(trays[0].value, "Tray1");
        assert!(trays[0].default);
        assert_eq!(trays[1].value, "Tray2");
        assert_eq!(trays[1].name, "Upper Tray");
        assert!(!trays[1].default);
    }

    #[test]
    fn lpoptions_joins_continued_names_and_skips_other_options() {
        let output = "PageSize/Media Size: *A4\nMediaSource/Media Source: *Auto/Printer Auto Tray 1 Tray2/Upper Paper Tray\n";
        let trays = cups::parse_lpoptions(output);
        assert_eq!(trays.len(), 2);
        assert_eq!(
            (trays[0].key.as_str(), trays[0].value.as_str()),
            ("MediaSource", "Auto")
        );
        assert_eq!(trays[0].name, "Printer Auto Tray 1");
        assert!(trays[0].default);
        assert_eq!(trays[1].value, "Tray2");
        assert_eq!(trays[1].name, "Upper Paper Tray");
        assert!(!trays[1].default);
        let numbered = cups::numbered_trays(&trays);
        assert_eq!(numbered.iter().map(|t| t.id).collect::<Vec<_>>(), [1, 2]);
    }

    #[test]
    fn unsupported_platforms_explain_the_api_gap() {
        let info = platform::source_info();
        if info.platform == "linux" {
            assert!(!info.reason.is_empty());
        }
    }

    #[cfg(any(target_os = "macos", test))]
    #[test]
    fn macos_feed_pair_maps_bins_and_falls_back_the_secondary_to_the_first() {
        let trays =
            cups::parse_lpoptions("InputSlot/Media Source: *Tray1/Lower Tray Tray2/Upper Tray\n");
        let (first, second) = macos_pure::feed_pair(2, 0, &trays);
        assert_eq!(first.map(|t| t.value.as_str()), Some("Tray2"));
        assert_eq!(second.map(|t| t.value.as_str()), Some("Tray2"));
        let (first, second) = macos_pure::feed_pair(1, 2, &trays);
        assert_eq!(first.map(|t| t.value.as_str()), Some("Tray1"));
        assert_eq!(second.map(|t| t.value.as_str()), Some("Tray2"));
        let (first, second) = macos_pure::feed_pair(9, 0, &trays);
        assert!(first.is_none() && second.is_none());
        let (first, second) = macos_pure::feed_pair(0, 0, &trays);
        assert!(first.is_none() && second.is_none());
    }

    #[cfg(any(target_os = "macos", test))]
    #[test]
    fn macos_source_info_reports_empty_and_failed_reads() {
        let missing = macos_pure::mac_source_info(false, None, Err(cups::LpReadError::Missing));
        assert_eq!(missing.reason, "사용할 수 있는 프린터가 없습니다.");
        let empty = macos_pure::mac_source_info(true, Some("P".into()), Ok(Vec::new()));
        assert_eq!(
            empty.reason,
            "이 프린터는 용지함 선택 항목을 알려 주지 않습니다."
        );
        let failed =
            macos_pure::mac_source_info(true, Some("P".into()), Err(cups::LpReadError::Failed));
        assert_eq!(failed.reason, "프린터에서 용지함 정보를 읽지 못했습니다.");
        assert!(failed.trays.is_empty());
        let trays = cups::parse_lpoptions("InputSlot/Media Source: *Tray1/Tray1 Tray2/Tray2\n");
        let ok = macos_pure::mac_source_info(true, Some("P".into()), Ok(trays));
        assert_eq!(ok.reason, "");
        assert_eq!(ok.trays.len(), 2);
    }

    #[test]
    fn windows_tray_entries_keep_names_defaults_and_fallback_names() {
        let mut names = vec![0u16; 24 * 3];
        for (i, ch) in "Tray 2".encode_utf16().enumerate() {
            names[i] = ch;
        }
        for (i, ch) in "Manual Feed".encode_utf16().enumerate() {
            names[48 + i] = ch;
        }
        let trays = windows_pure::tray_entries(&[2, 2, 0, 7, 9], &names, 2, 7);
        assert_eq!(
            trays
                .iter()
                .map(|t| (t.id, t.name.as_str(), t.default))
                .collect::<Vec<_>>(),
            [
                (2, "Tray 2", false),
                (7, "용지함 7", true),
                (9, "용지함 9", false)
            ]
        );
    }

    #[test]
    fn windows_source_info_reports_driver_errors_and_empty_trays() {
        let none = windows_pure::windows_source_info(None, Ok(Vec::new()));
        assert_eq!(none.reason, "기본 프린터가 없습니다.");
        for error in [
            windows_pure::TrayReadError::OpenPrinter,
            windows_pure::TrayReadError::PrinterInfo,
            windows_pure::TrayReadError::Capabilities,
        ] {
            let failed =
                windows_pure::windows_source_info(Some("Office Printer".into()), Err(error));
            assert_eq!(failed.printer.as_deref(), Some("Office Printer"));
            assert_eq!(
                failed.reason,
                "프린터 드라이버에서 용지함 정보를 읽지 못했습니다."
            );
            assert!(failed.trays.is_empty());
        }
        let empty =
            windows_pure::windows_source_info(Some("Office Printer".into()), Ok(Vec::new()));
        assert_eq!(empty.reason, "이 프린터는 용지함을 알려 주지 않습니다.");
        let tray = PrintTray {
            id: 2,
            name: "Tray 2".into(),
            default: true,
        };
        let ok = windows_pure::windows_source_info(
            Some("Office Printer".into()),
            Ok(vec![tray.clone()]),
        );
        assert_eq!(ok.reason, "");
        assert_eq!(ok.trays, vec![tray]);
    }

    #[test]
    fn linux_default_printer_prefers_environment_then_lpstat() {
        assert_eq!(
            linux_pure::default_printer_name(Some(" EnvDest "), Some("EnvPrinter"), None),
            Some("EnvDest".to_string())
        );
        assert_eq!(
            linux_pure::default_printer_name(Some("  "), Some("EnvPrinter"), None),
            Some("EnvPrinter".to_string())
        );
        assert_eq!(
            linux_pure::default_printer_name(
                None,
                None,
                Some("system default destination: Office_Laser\n")
            ),
            Some("Office_Laser".to_string())
        );
        assert_eq!(
            linux_pure::default_printer_name(None, None, Some("no system default destination\n")),
            None
        );
    }

    #[test]
    fn linux_source_info_lists_trays_without_claiming_they_are_applied() {
        let none = linux_pure::linux_source_info(None, Ok(Vec::new()));
        assert_eq!(none.platform, "linux");
        assert!(!none.supported);
        assert_eq!(none.reason, "기본 프린터가 없습니다.");
        let missing = linux_pure::linux_source_info(
            Some("Office_Laser".into()),
            Err(cups::LpReadError::Missing),
        );
        assert!(missing.reason.contains("lpoptions"));
        let failed = linux_pure::linux_source_info(
            Some("Office_Laser".into()),
            Err(cups::LpReadError::Failed),
        );
        assert_eq!(
            failed.reason,
            "프린터 드라이버에서 용지함 정보를 읽지 못했습니다."
        );
        let empty = linux_pure::linux_source_info(Some("Office_Laser".into()), Ok(Vec::new()));
        assert_eq!(
            empty.reason,
            "이 프린터는 용지함 선택 항목을 알려 주지 않습니다."
        );
        let raw = cups::parse_lpoptions("InputSlot/Media Source: *Tray1/Tray1 Tray2/Tray2\n");
        let listed = linux_pure::linux_source_info(Some("Office_Laser".into()), Ok(raw));
        assert_eq!(listed.platform, "linux");
        assert!(!listed.supported);
        assert!(listed.reason.contains("GTK"));
        assert!(listed.reason.contains("미리 적용할 수 없습니다"));
        assert_eq!(listed.printer.as_deref(), Some("Office_Laser"));
        assert_eq!(listed.trays.len(), 2);
    }
}
