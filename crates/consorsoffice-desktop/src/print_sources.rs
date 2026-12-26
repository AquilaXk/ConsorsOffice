//! Printer paper sources (PD-1045): the default printer's trays for the page setup dialog and the
//! selected tray for the print request.
//!
//! Windows reads the default printer's DEVMODE (`dmDefaultSource`) and its bins with
//! `DeviceCapabilitiesW` (`DC_BINS`, `DC_BINNAMES`); the bin numbers are the engine's
//! `RichPaperSource.first`/`other`. macOS lists the default printer's PPD `InputSlot` choices
//! through the system `lpoptions` tool and maps a numeric id back to the PPD option when printing
//! (the PPD option is put on the shared `NSPrintInfo` as the primary/secondary paper feed).
//! Linux/GTK's print dialog takes its tray in the dialog itself and exposes no enumeration or
//! pre-selection to the shell, so the command reports why it is unsupported.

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

#[cfg(target_os = "macos")]
mod platform {
    use super::{PrintSourceInfo, PrintTray};
    use objc2_app_kit::{NSPrintInfo, NSPrinter};
    use objc2_foundation::{NSArray, NSString};
    use std::ffi::c_void;

    const LPDEFAULT_PATHS: [&str; 1] = ["/usr/bin/lpoptions"];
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

    #[derive(Clone, Debug, PartialEq, Eq)]
    pub(super) struct RawTray {
        pub(super) key: String,
        pub(super) value: String,
        pub(super) name: String,
        pub(super) default: bool,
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

    fn printer_names() -> Vec<String> {
        let names = NSPrinter::printerNames();
        names.iter().map(|name| name.to_string()).collect()
    }

    fn default_printer_name() -> Option<String> {
        NSPrintInfo::defaultPrinter().map(|printer| printer.name().to_string())
    }

    fn lpoptions_trays(printer: &str) -> Option<Vec<RawTray>> {
        let path = LPDEFAULT_PATHS
            .iter()
            .find(|path| std::path::Path::new(path).exists())?;
        let output = std::process::Command::new(path)
            .args(["-p", printer, "-l"])
            .output()
            .ok()?;
        if !output.status.success() {
            return None;
        }
        Some(parse_lpoptions(&String::from_utf8_lossy(&output.stdout)))
    }

    fn trays_for(printer: &str) -> Vec<RawTray> {
        lpoptions_trays(printer).unwrap_or_default()
    }

    pub fn source_info() -> PrintSourceInfo {
        let printers = printer_names();
        let default = default_printer_name();
        let printer = default.clone().or_else(|| {
            let shared = NSPrintInfo::sharedPrintInfo();
            Some(shared.printer().name().to_string())
        });
        let printer = printer.filter(|name| printers.iter().any(|known| known == name));
        let raw = printer.as_deref().map(trays_for).unwrap_or_default();
        let trays: Vec<PrintTray> = raw
            .iter()
            .enumerate()
            .map(|(index, tray)| PrintTray {
                id: u16::try_from(index + 1).unwrap_or(u16::MAX),
                name: tray.name.clone(),
                default: tray.default,
            })
            .collect();
        let reason = if printers.is_empty() {
            "사용할 수 있는 프린터가 없습니다.".to_string()
        } else if printer.is_none() {
            "기본 프린터가 없습니다.".to_string()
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
        let tray_of = |bin: u16| -> Option<&RawTray> {
            if bin == 0 {
                return None;
            }
            trays.get(usize::from(bin) - 1)
        };
        let settings = info.PMPrintSettings().as_ptr();
        if let Some(primary) = tray_of(first) {
            set_feed(settings, PM_PRIMARY_PAPER_FEED, primary);
        }
        let secondary_bin = if other != 0 { other } else { first };
        if let Some(secondary) = tray_of(secondary_bin) {
            set_feed(settings, PM_SECONDARY_PAPER_FEED, secondary);
        }
        info.updateFromPMPrintSettings();
    }
}

#[cfg(windows)]
mod platform {
    use super::{PrintSourceInfo, PrintTray};
    use windows_sys::Win32::Graphics::Gdi::DEVMODEW;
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

    fn trays_of(printer: &[u16]) -> (Vec<PrintTray>, u16) {
        let mut handle = PRINTER_HANDLE::default();
        let opened = unsafe { OpenPrinterW(printer.as_ptr(), &mut handle, std::ptr::null()) };
        if opened == 0 {
            return (Vec::new(), 0);
        }
        let mut needed: u32 = 0;
        unsafe {
            GetPrinterW(handle, 2, std::ptr::null_mut(), 0, &mut needed);
        }
        if needed == 0 {
            unsafe {
                ClosePrinter(handle);
            }
            return (Vec::new(), 0);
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
            unsafe {
                ClosePrinter(handle);
            }
            return (Vec::new(), 0);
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
        let mut trays = Vec::new();
        if count > 0 {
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
            if got_bins > 0 {
                let entries = count_usize.min(got_bins as usize);
                for (index, &bin) in bins.iter().take(entries).enumerate() {
                    let raw_name = if got_names > 0 && index < got_names as usize {
                        let start = index * 24;
                        let slice = &names[start..(start + 24).min(names.len())];
                        let end = slice.iter().position(|&ch| ch == 0).unwrap_or(slice.len());
                        String::from_utf16_lossy(&slice[..end])
                    } else {
                        String::new()
                    };
                    let name = if raw_name.is_empty() {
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
            }
        }
        unsafe {
            ClosePrinter(handle);
        }
        (trays, default_source)
    }

    pub fn source_info() -> PrintSourceInfo {
        let Some(name) = default_printer_wide() else {
            return PrintSourceInfo {
                platform: "windows",
                supported: true,
                reason: "기본 프린터가 없습니다.".to_string(),
                printer: None,
                trays: Vec::new(),
            };
        };
        let printer_name = String::from_utf16_lossy(&name);
        let (trays, _) = trays_of(&name);
        let reason = if trays.is_empty() {
            "이 프린터는 용지함을 알려 주지 않습니다.".to_string()
        } else {
            String::new()
        };
        PrintSourceInfo {
            platform: "windows",
            supported: true,
            reason,
            printer: Some(printer_name),
            trays,
        }
    }

    pub fn apply_selection(_first: u16, _other: u16) {
        // wry's WebView2 print enters `window.print()`, whose system dialog owns the printer and
        // tray; the shell cannot pass a DEVMODE into it (documented residual in PD-1045).
    }
}

#[cfg(not(any(target_os = "macos", windows)))]
mod platform {
    use super::PrintSourceInfo;

    pub fn source_info() -> PrintSourceInfo {
        PrintSourceInfo {
            platform: "linux",
            supported: false,
            reason: "Linux의 GTK 인쇄 대화상자는 용지함을 대화상자 안에서 고르며, 셸이 용지함을 열거하거나 미리 고를 API가 없습니다.".to_string(),
            printer: None,
            trays: Vec::new(),
        }
    }

    pub fn apply_selection(_first: u16, _other: u16) {}
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(target_os = "macos")]
    #[test]
    fn lpoptions_input_slot_lists_trays_with_the_default() {
        let output =
            "PageSize/Media Size: *A4 Letter\nInputSlot/Media Source: *Tray1 Tray2/Upper Tray\n";
        let trays = platform::parse_lpoptions(output);
        assert_eq!(trays.len(), 2);
        assert_eq!(trays[0].value, "Tray1");
        assert!(trays[0].default);
        assert_eq!(trays[1].value, "Tray2");
        assert_eq!(trays[1].name, "Upper Tray");
        assert!(!trays[1].default);
    }

    #[test]
    fn unsupported_platforms_explain_the_api_gap() {
        let info = platform::source_info();
        if info.platform == "linux" {
            assert!(!info.supported);
            assert!(!info.reason.is_empty());
        }
    }
}
