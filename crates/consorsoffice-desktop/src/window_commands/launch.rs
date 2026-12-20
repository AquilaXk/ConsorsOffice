//! Launch-argument and macOS `file:` URL routing helpers shared by initial startup and
//! second-instance handoff (PD-088, PD-482).

use std::path::{Path, PathBuf};

use super::{OpenOutcome, MAX_OPEN_BATCH};

/// Command-line arguments that name an existing file, in order; opening reports the ones of an
/// unsupported kind. Everything else (flags such as `--smoke`, missing paths, directories) is ignored.
pub fn launch_files(args: impl Iterator<Item = impl Into<PathBuf>>) -> Vec<PathBuf> {
    args.map(Into::into)
        .filter(|path| crate::pages_bundle_dir::is_openable_target(path))
        .collect()
}

/// The files of a second launch: `argv[0]` is the executable, the rest are the launch arguments.
/// Relative arguments are resolved against `cwd` (when absolute) before checking whether they name
/// an openable file. When `cwd` is absent or relative, relative arguments are dropped instead of
/// resolving against the primary process's working directory.
pub fn second_instance_files_in(argv: Vec<String>, cwd: Option<&Path>) -> Vec<PathBuf> {
    let base = cwd.filter(|dir| dir.is_absolute());
    argv.into_iter()
        .skip(1)
        .filter_map(|arg| {
            if arg.is_empty() {
                return None;
            }
            let path = PathBuf::from(arg);
            if path.is_absolute() {
                Some(path)
            } else {
                base.map(|dir| dir.join(path))
            }
        })
        .filter(|path| crate::pages_bundle_dir::is_openable_target(path))
        .collect()
}

/// The files of a second launch without an explicit working directory.
#[cfg_attr(
    not(test),
    allow(dead_code, reason = "legacy helper covered by existing unit tests")
)]
pub fn second_instance_files(argv: Vec<String>) -> Vec<PathBuf> {
    second_instance_files_in(argv, None)
}

/// Opens every file through `open` (the shared open queue in production) and hands each failure to
/// `fail`. Returns whether any file was opened in a new window or focused in the window that
/// already shows it.
pub fn route_launch_files(
    files: &[PathBuf],
    mut open: impl FnMut(&Path) -> Result<OpenOutcome, String>,
    mut fail: impl FnMut(&str),
) -> bool {
    if files.len() > MAX_OPEN_BATCH {
        fail(&format!(
            "한 번에 열 수 있는 파일 한도({MAX_OPEN_BATCH}개)를 초과했습니다."
        ));
        return false;
    }
    let mut handled = false;
    for path in files {
        match open(path) {
            Ok(_) => handled = true,
            Err(message) => fail(&message),
        }
    }
    handled
}

/// The existing local files among `file:` URLs handed over by the macOS "open" Apple Event.
#[cfg_attr(
    not(target_os = "macos"),
    allow(dead_code, reason = "macOS Apple Event only")
)]
pub fn file_url_paths(urls: &[tauri::Url]) -> Vec<PathBuf> {
    urls.iter()
        .filter_map(|url| url.to_file_path().ok())
        .filter(|path| crate::pages_bundle_dir::is_openable_target(path))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn second_instance_resolves_relative_paths_against_absolute_cwd() {
        let dir = tempfile::tempdir().unwrap();
        let rel_doc = dir.path().join("상대문서.docx");
        let abs_dir = tempfile::tempdir().unwrap();
        let abs_doc = abs_dir.path().join("절대문서.hwpx");
        std::fs::write(&rel_doc, b"x").unwrap();
        std::fs::write(&abs_doc, b"x").unwrap();

        let argv = vec![
            "ConsorsOffice".to_string(),
            "--unknown".to_string(),
            "상대문서.docx".to_string(),
            "./missing.docx".to_string(),
            abs_doc.display().to_string(),
        ];
        let resolved = second_instance_files_in(argv.clone(), Some(dir.path()));
        assert_eq!(resolved, vec![rel_doc, abs_doc.clone()]);

        // Relative cwd is ignored rather than guessing against the primary's working directory.
        let ignored_rel_cwd = second_instance_files_in(argv, Some(Path::new("relative/cwd")));
        assert_eq!(ignored_rel_cwd, vec![abs_doc.clone()]);

        // An argument that happens to exist in the primary process's CWD must NOT be opened when
        // the secondary omitted `cwd` or sent a relative `cwd`.
        let primary_cwd = std::env::current_dir().unwrap();
        assert!(
            primary_cwd.join("Cargo.toml").is_file(),
            "test expects Cargo.toml in crate CWD"
        );
        let cwd_probe_argv = vec![
            "ConsorsOffice".to_string(),
            "Cargo.toml".to_string(),
            abs_doc.display().to_string(),
        ];
        assert_eq!(
            second_instance_files_in(cwd_probe_argv.clone(), None),
            vec![abs_doc.clone()],
            "relative arg must be dropped when cwd is None"
        );
        assert_eq!(
            second_instance_files_in(cwd_probe_argv.clone(), Some(Path::new("relative/cwd"))),
            vec![abs_doc.clone()],
            "relative arg must be dropped when cwd is relative"
        );
        assert_eq!(
            second_instance_files_in(cwd_probe_argv, Some(&primary_cwd)),
            vec![primary_cwd.join("Cargo.toml"), abs_doc],
            "relative arg resolves only when cwd is absolute"
        );

        // An empty argument must never resolve to `cwd` itself (e.g. a `.pages` bundle dir).
        let pages_dir = dir.path().join("Sample.pages");
        std::fs::create_dir(&pages_dir).unwrap();
        assert_eq!(
            second_instance_files_in(
                vec!["ConsorsOffice".to_string(), String::new()],
                Some(&pages_dir),
            ),
            Vec::<PathBuf>::new(),
            "empty argument must not resolve to a .pages cwd directory"
        );
    }
}
