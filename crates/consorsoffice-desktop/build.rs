use std::path::Path;

include!("src/app_commands.rs");

fn main() {
    // The WebUI embeds the generated hwp-studio editor bundle (`frontendDist` is the app's ui dir).
    // It is never tracked in Git, so building the shell without it would ship a window whose HWP
    // editor is missing: fail here with the exact fix instead (PD-083).
    let bundle = Path::new(env!("CARGO_MANIFEST_DIR")).join("../consorsoffice-app/ui/hwp-studio");
    println!("cargo:rerun-if-changed=../consorsoffice-app/ui/hwp-studio/asset-manifest.json");
    for required in ["index.html", "asset-manifest.json"] {
        assert!(
            bundle.join(required).is_file(),
            "the hwp-studio editor bundle is missing ({} not found). Build it before the desktop shell: \
             run `node scripts/build-hwp-studio.mjs`, then run the build again.",
            bundle.join(required).display()
        );
    }

    // Declaring the app commands in the manifest makes them deny-by-default: the WebView may only
    // call what `capabilities/main-window.json` grants explicitly. The list is shared with the
    // crate (and checked against the capability file by a unit test).
    // PD-703: `.cargo/config.toml` links the full MSVC CRT statically (`+crt-static`, including
    // `libucrt.lib`). Disable `tauri-build`'s `static_vcruntime` hook so it does not emit
    // `/NODEFAULTLIB:libucrt.lib` + `/DEFAULTLIB:ucrt.lib` and re-introduce dynamic
    // `api-ms-win-crt-*.dll` imports rejected by `scripts/audit-windows-pe-imports.mjs`.
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(APP_COMMANDS))
            .windows_attributes(tauri_build::WindowsAttributes::new().static_vc_runtime(false)),
    )
    .expect("failed to run tauri-build");
}
