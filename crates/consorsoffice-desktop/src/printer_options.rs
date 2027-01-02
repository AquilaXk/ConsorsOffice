//! Printer options of the sheet page setup dialog (PD-1042).
//!
//! The page's `옵션(O)...` button asks the shell to open the operating system's printer options
//! for the calling window. macOS shows the system print panel (`NSPrintPanel`) over the shared
//! `NSPrintInfo` and keeps the accepted settings as a keyed archive in
//! `<app_data_dir>/printer-options.bin`; wry prints with the shared `NSPrintInfo`, so the next
//! print uses them. Windows shows the default printer's driver property sheet
//! (`DocumentPropertiesW` with `DM_IN_PROMPT`) and writes the accepted `DEVMODE` back as the
//! per-user default (`SetPrinterW` level 9), which WebView2's print dialog reads. Linux has no
//! `GtkPrintUnixDialog` binding in gtk 0.18 and no way to hand print settings to WebKitGTK's print
//! operation, so the command reports that printer options are unsupported there.

use tauri::{AppHandle, WebviewWindow};

use crate::shell_caller::ShellCaller;
use crate::IpcError;

/// Restores the saved printer options at startup (macOS archive; the other platforms keep them in
/// the OS printer settings or do not support them).
#[cfg(not(target_os = "macos"))]
pub fn restore(_app: &AppHandle) {}

#[tauri::command]
pub fn printer_options(_caller: ShellCaller, window: WebviewWindow) -> Result<(), IpcError> {
    open(&window).map_err(|message| {
        eprintln!("printer_options: {message}");
        IpcError::new(message)
    })
}

#[cfg(target_os = "macos")]
fn open(window: &WebviewWindow) -> Result<(), String> {
    macos::open(window)
}

#[cfg(target_os = "macos")]
pub fn restore(app: &AppHandle) {
    macos::restore(app);
}

#[cfg(windows)]
fn open(window: &WebviewWindow) -> Result<(), String> {
    windows::open(window)
}

#[cfg(not(any(target_os = "macos", windows)))]
fn open(_window: &WebviewWindow) -> Result<(), String> {
    Err("이 운영체제에서는 프린터 옵션을 지원하지 않습니다.".to_string())
}

#[cfg(target_os = "macos")]
mod macos {
    use std::fs;
    use std::path::PathBuf;

    use objc2::rc::Retained;
    use objc2::runtime::AnyObject;
    use objc2::ClassType;
    use objc2_app_kit::{NSPrintInfo, NSPrintPanel, NSPrintPanelOptions, NSPrintPanelResult};
    use objc2_foundation::{
        MainThreadMarker, NSData, NSKeyedArchiver, NSKeyedUnarchiver, NSString,
    };
    use tauri::{AppHandle, Manager, WebviewWindow};

    const FILE_NAME: &str = "printer-options.bin";

    fn file_path(app: &AppHandle) -> Option<PathBuf> {
        app.path()
            .app_data_dir()
            .ok()
            .map(|dir| dir.join(FILE_NAME))
    }

    fn archive(info: &NSPrintInfo) -> Result<Retained<NSData>, ()> {
        let root: &AnyObject = info;
        // SAFETY: `info` is an NSPrintInfo object; secure coding is off because NSPrintInfo does
        // not conform to NSSecureCoding (the archive is only ever read back as NSPrintInfo).
        unsafe {
            NSKeyedArchiver::archivedDataWithRootObject_requiringSecureCoding_error(root, false)
        }
        .map_err(|_| ())
    }

    fn unarchive(data: &NSData) -> Result<Retained<NSPrintInfo>, ()> {
        // SAFETY: the archive root is an NSPrintInfo written by `archive`.
        let object = unsafe {
            NSKeyedUnarchiver::unarchivedObjectOfClass_fromData_error(NSPrintInfo::class(), data)
        }
        .map_err(|_| ())?;
        object.downcast::<NSPrintInfo>().map_err(|_| ())
    }

    pub fn restore(app: &AppHandle) {
        let Some(path) = file_path(app) else {
            return;
        };
        let path = NSString::from_str(&path.to_string_lossy());
        let Some(data) = NSData::dataWithContentsOfFile(&path) else {
            return;
        };
        if let Ok(info) = unarchive(&data) {
            NSPrintInfo::setSharedPrintInfo(&info);
        }
    }

    pub fn open(window: &WebviewWindow) -> Result<(), String> {
        let app = window.app_handle().clone();
        let runner = app.clone();
        runner
            .run_on_main_thread(move || show(&app))
            .map_err(|err| {
                eprintln!("printer_options: run_on_main_thread failed: {err}");
                "프린터 옵션을 열지 못했습니다.".to_string()
            })
    }

    fn show(app: &AppHandle) {
        let Some(mtm) = MainThreadMarker::new() else {
            eprintln!("printer_options: not on the main thread");
            return;
        };
        let info = NSPrintInfo::sharedPrintInfo();
        let before = archive(&info).ok();
        let panel = NSPrintPanel::printPanel(mtm);
        panel.setOptions(
            NSPrintPanelOptions::ShowsCopies
                | NSPrintPanelOptions::ShowsPageRange
                | NSPrintPanelOptions::ShowsPaperSize
                | NSPrintPanelOptions::ShowsOrientation
                | NSPrintPanelOptions::ShowsScaling
                | NSPrintPanelOptions::ShowsPrintSelection
                | NSPrintPanelOptions::ShowsPageSetupAccessory,
        );
        panel.setDefaultButtonTitle(Some(&NSString::from_str("확인")));
        let result = panel.runModalWithPrintInfo(&info);
        if result == NSPrintPanelResult::Printed.0 {
            let chosen = panel.printInfo();
            if let Ok(data) = archive(&chosen) {
                if let Some(path) = file_path(app) {
                    if let Some(parent) = path.parent() {
                        let _ = fs::create_dir_all(parent);
                    }
                    let written = data
                        .writeToFile_atomically(&NSString::from_str(&path.to_string_lossy()), true);
                    if !written {
                        eprintln!("printer_options: could not save the printer options archive");
                    }
                }
            }
            NSPrintInfo::setSharedPrintInfo(&chosen);
        } else if let Some(before) = before {
            if let Ok(restored) = unarchive(&before) {
                NSPrintInfo::setSharedPrintInfo(&restored);
            }
        }
    }
}

#[cfg(windows)]
mod windows {
    use std::mem::size_of;
    use std::ptr::{null, null_mut};

    use tauri::{Manager, WebviewWindow};
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::Graphics::Gdi::{DEVMODEW, DM_IN_BUFFER, DM_IN_PROMPT, DM_OUT_BUFFER};
    use windows_sys::Win32::Graphics::Printing::{
        ClosePrinter, DocumentPropertiesW, GetDefaultPrinterW, OpenPrinterW, SetPrinterW,
        PRINTER_ACCESS_USE, PRINTER_DEFAULTSW, PRINTER_HANDLE, PRINTER_INFO_9W,
    };

    pub fn open(window: &WebviewWindow) -> Result<(), String> {
        let app = window.app_handle().clone();
        let hwnd = window
            .hwnd()
            .map_err(|err| {
                eprintln!("printer_options: hwnd failed: {err}");
                "프린터 옵션을 열지 못했습니다.".to_string()
            })?
            .0 as usize;
        app.run_on_main_thread(move || show(hwnd)).map_err(|err| {
            eprintln!("printer_options: run_on_main_thread failed: {err}");
            "프린터 옵션을 열지 못했습니다.".to_string()
        })
    }

    fn show(hwnd: usize) {
        if let Err(message) = show_inner(hwnd) {
            eprintln!("printer_options: {message}");
        }
    }

    fn show_inner(hwnd: usize) -> Result<(), String> {
        let device = default_printer()?;
        let mut printer = PRINTER_HANDLE::default();
        let defaults = PRINTER_DEFAULTSW {
            pDatatype: null_mut(),
            pDevMode: null_mut(),
            DesiredAccess: PRINTER_ACCESS_USE,
        };
        // SAFETY: `device` is a NUL-terminated UTF-16 printer name, `printer` is writable and
        // `defaults` is a valid PRINTER_DEFAULTSW.
        if unsafe { OpenPrinterW(device.as_ptr(), &mut printer, &defaults) } == 0 {
            return Err("OpenPrinterW failed".to_string());
        }
        let result = show_printer(hwnd as HWND, printer, device.as_ptr());
        // SAFETY: `printer` was opened by OpenPrinterW above.
        unsafe { ClosePrinter(printer) };
        result
    }

    fn show_printer(hwnd: HWND, printer: PRINTER_HANDLE, device: *const u16) -> Result<(), String> {
        // SAFETY: fMode 0 with null buffers returns the size of the DEVMODE the driver needs.
        let size = unsafe { DocumentPropertiesW(hwnd, printer, device, null_mut(), null(), 0) };
        if size <= 0 {
            return Err(format!("DocumentPropertiesW size failed: {size}"));
        }
        let size = size as usize;
        // A usize-backed buffer is aligned for DEVMODEW and holds at least `size` bytes.
        let mut buffer = vec![0usize; size.div_ceil(size_of::<usize>())];
        let devmode = buffer.as_mut_ptr().cast::<DEVMODEW>();
        // SAFETY: `devmode` points at a buffer of at least `size` bytes and the call only writes
        // the default DEVMODE into it.
        let filled =
            unsafe { DocumentPropertiesW(hwnd, printer, device, devmode, null(), DM_OUT_BUFFER) };
        if filled < 0 {
            return Err(format!("DocumentPropertiesW default failed: {filled}"));
        }
        // SAFETY: both DEVMODE pointers point at the buffer of the driver's DEVMODE size; the
        // prompt flag shows the driver's property sheet and writes the accepted values back.
        let shown = unsafe {
            DocumentPropertiesW(
                hwnd,
                printer,
                device,
                devmode,
                devmode,
                DM_IN_PROMPT | DM_IN_BUFFER | DM_OUT_BUFFER,
            )
        };
        if shown == 1 {
            let info = PRINTER_INFO_9W { pDevMode: devmode };
            // SAFETY: level 9 takes a PRINTER_INFO_9W whose pDevMode points at the accepted
            // DEVMODE; command 0 issues no control command.
            let stored =
                unsafe { SetPrinterW(printer, 9, std::ptr::from_ref(&info).cast::<u8>(), 0) };
            if stored == 0 {
                return Err("SetPrinterW level 9 failed".to_string());
            }
        }
        Ok(())
    }

    fn default_printer() -> Result<Vec<u16>, String> {
        let mut length: u32 = 0;
        // SAFETY: a null buffer asks GetDefaultPrinterW for the required length.
        unsafe { GetDefaultPrinterW(null_mut(), &mut length) };
        if length == 0 {
            return Err("no default printer".to_string());
        }
        let mut buffer = vec![0u16; length as usize];
        // SAFETY: `buffer` holds `length` UTF-16 units and the call writes at most that many.
        if unsafe { GetDefaultPrinterW(buffer.as_mut_ptr(), &mut length) } == 0 {
            return Err("GetDefaultPrinterW failed".to_string());
        }
        buffer.truncate(length as usize);
        Ok(buffer)
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_command_is_registered_and_the_button_uses_it() {
        let main_src = include_str!("main.rs");
        assert!(main_src.contains("mod printer_options;"));
        assert!(main_src.contains("printer_options::printer_options"));
        assert!(main_src.contains("printer_options::restore("));
        let bridge = include_str!("../../consorsoffice-app/ui/desktop-bridge.js");
        assert!(bridge.contains("printerOptions: \"printer_options\""));
        let page = include_str!("../../consorsoffice-app/ui/sheet-page.js");
        assert!(page.contains("windowCommand(\"printerOptions\")"));
        let html = include_str!("../../consorsoffice-app/ui/index.html");
        assert!(html.contains("id=\"btn-sheet-page-options\""));
    }
}
