import assert from "node:assert/strict";
import fs from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import test from "node:test";
import { REQUIRED_UTIS, bundledContentTypes } from "./desktop-file-associations.mjs";
import {
  EXTENSIONS, MIN_MACOS, RUST_TARGETS, byCodeUnits, appVersion, bundleFilesEntries, entitlements, ffiHeader, quicklookRoot, quicklookTargets, repoRoot,
  rustRoot, swiftTarget,
} from "./quicklook-config.mjs";
import { checkExtensionInfo } from "./verify-quicklook-bundle.mjs";

const read = (path) => fs.readFileSync(path, "utf8");
const conf = () => JSON.parse(read(join(repoRoot, "crates/consorsoffice-desktop/tauri.conf.json")));
const ours = [...REQUIRED_UTIS.values()].map((uti) => uti.exported).sort(byCodeUnits);
const supported = [...REQUIRED_UTIS.values()].flatMap((uti) => [uti.exported, uti.external]).sort(byCodeUnits);

/** `<key>name</key>` followed by a string value or an array of strings (the plist subset used here). */
function plistValue(text, key) {
  // nosemgrep: detect-non-literal-regexp key는 시험이 넘기는 plist 키 리터럴이다
  const match = text.match(new RegExp(`<key>${key}</key>\\s*(?:<string>([^<]*)</string>|<array>([\\s\\S]*?)</array>|<(true|false)/>)`));
  assert.ok(match, `${key} is missing`);
  if (match[1] !== undefined) return match[1];
  if (match[3] !== undefined) return match[3] === "true";
  return [...match[2].matchAll(/<string>([^<]*)<\/string>/g)].map((m) => m[1]);
}

/** The text of one `[section]` of a Cargo manifest, up to the next section header. */
function tomlSection(text, name) {
  const start = text.indexOf(`[${name}]`);
  assert.ok(start >= 0, `[${name}] is missing`);
  const bodyStart = start + name.length + 2;
  const next = text.slice(bodyStart).search(/^\[/m);
  return text.slice(bodyStart, next < 0 ? undefined : bodyStart + next);
}

test("the desktop shell bundles exactly the extensions the build stages", () => {
  assert.deepEqual(conf().bundle.macOS.files, bundleFilesEntries());
});

test("each extension's Info.plist matches the table the build and the verifier use", () => {
  for (const ext of EXTENSIONS) {
    const plist = read(ext.infoPlist);
    assert.equal(plistValue(plist, "CFBundleIdentifier"), ext.bundleId);
    assert.equal(plistValue(plist, "CFBundleExecutable"), ext.moduleName);
    assert.equal(plistValue(plist, "NSExtensionPointIdentifier"), ext.pointIdentifier);
    assert.equal(plistValue(plist, "NSExtensionPrincipalClass"), ext.principalClass);
    assert.equal(plistValue(plist, "LSMinimumSystemVersion"), MIN_MACOS);
    assert.equal(plistValue(plist, "CFBundleShortVersionString"), "@VERSION@");
    assert.equal(plistValue(plist, "CFBundleVersion"), "@VERSION@");
    assert.match(plistValue(plist, "CFBundleIdentifier"), /^com\.aquilaxk\.consorsoffice\./);
  }
});

test("the extensions support only the UTIs the app exports or lists for HWP and HWPX", () => {
  for (const ext of EXTENSIONS) {
    assert.deepEqual([...plistValue(read(ext.infoPlist), "QLSupportedContentTypes")].sort(byCodeUnits), supported, ext.kind);
  }
  const exported = conf().bundle.fileAssociations.flatMap((a) => (a.exportedType ? [a.exportedType.identifier] : []));
  for (const uti of ours) assert.ok(exported.includes(uti), `${uti} is exported by the app`);
  const listed = conf().bundle.fileAssociations.flatMap(bundledContentTypes);
  for (const uti of supported) assert.ok(listed.includes(uti), `${uti} is in the document types the bundler writes`);
});

test("the principal class is a class of the extension's sources, in its module", () => {
  for (const ext of EXTENSIONS) {
    const [module, cls] = ext.principalClass.split(".");
    assert.equal(module, ext.moduleName);
    assert.ok(ext.sources.some((source) => new RegExp(`final class ${cls}\\b`).test(read(source))), cls);
    assert.equal(plistValue(read(ext.infoPlist), "CFBundlePackageType"), "XPC!");
  }
});

test("the extensions are sandboxed with read access to the opened file and nothing else", () => {
  const keys = [...read(entitlements).matchAll(/<key>([^<]+)<\/key>\s*<true\/>/g)].map((m) => m[1]).sort(byCodeUnits);
  assert.deepEqual(keys, ["com.apple.security.app-sandbox", "com.apple.security.files.user-selected.read-only"]);
  assert.equal((read(entitlements).match(/<key>/g) ?? []).length, 2);
});

test("the C header, the Swift status codes and the Rust crate agree", () => {
  const rust = read(join(rustRoot, "src/lib.rs"));
  const exported = [...rust.matchAll(/pub unsafe extern "C" fn (eo_ql_\w+)/g)].map((m) => m[1]).sort(byCodeUnits);
  const declared = [...read(ffiHeader).matchAll(/\b(eo_ql_\w+)\(/g)].map((m) => m[1]).sort(byCodeUnits);
  assert.deepEqual(declared, exported);
  assert.equal((rust.match(/#\[no_mangle\]/g) ?? []).length, exported.length);

  const rustCodes = Object.fromEntries(
    [...read(join(rustRoot, "src/status.rs")).matchAll(/pub const STATUS_(\w+): i32 = (\d+);/g)].map((m) => [m[1], Number(m[2])]),
  );
  const swift = read(join(quicklookRoot, "Sources/Shared/ConsorsOfficeQuickLookFFI.swift"));
  const swiftCodes = Object.fromEntries([...swift.matchAll(/case (\w+) = (\d+)/g)].map((m) => [m[1].replace(/[A-Z]/g, (c) => `_${c}`).toUpperCase(), Number(m[2])]));
  assert.deepEqual(swiftCodes, rustCodes);
});

test("the Rust crate unwinds into catch_unwind, links as a static library and has no network code", () => {
  const manifest = read(join(rustRoot, "Cargo.toml"));
  assert.match(manifest, /crate-type\s*=\s*\[[^\]]*"staticlib"/);
  assert.doesNotMatch(manifest, /panic\s*=\s*"abort"/, "a panic must stay catchable at the C boundary");
  const sources = fs.readdirSync(join(rustRoot, "src")).filter((f) => f.endsWith(".rs") && f !== "tests.rs").map((f) => read(join(rustRoot, "src", f))).join("\n");
  assert.match(sources, /catch_unwind/);
  assert.doesNotMatch(sources, /std::net|TcpStream|reqwest|ureq/);
  assert.match(manifest, /^\[workspace\]\s*$/m, "the crate is its own workspace, outside the CI --workspace jobs");
});

test("the Quick Look crate keeps its own workspace and Cargo.lock outside the root workspace", () => {
  const rootWorkspace = tomlSection(read(join(repoRoot, "Cargo.toml")), "workspace");
  assert.doesNotMatch(rootWorkspace, /apps\/quicklook/, "the root workspace does not own the Quick Look crate");
  const manifest = read(join(rustRoot, "Cargo.toml"));
  assert.match(manifest, /^\[workspace\]\s*$/m, "the Quick Look crate is its own workspace");
  const lockPath = join(rustRoot, "Cargo.lock");
  assert.ok(fs.existsSync(lockPath), "the Quick Look workspace keeps its own Cargo.lock");
  const lock = read(lockPath);
  assert.match(lock, /name = "consorsoffice-quicklook-ffi"/);
  assert.match(lock, /name = "consorsoffice-formats"/);
  assert.doesNotMatch(lock, /name = "consorsoffice-desktop"/, "the desktop shell stays outside the Quick Look lock");
});

test("cross-workspace #[path] includes stay on the three shared desktop guard modules", () => {
  const shared = new Map([
    ["crates/consorsoffice-desktop/src/raster_budget.rs", "raster_budget"],
    ["crates/consorsoffice-desktop/src/svg_budget.rs", "svg_budget"],
    ["crates/consorsoffice-desktop/src/pdf_font_fallbacks.rs", "pdf_font_fallbacks"],
  ]);
  const seen = new Set();
  const visit = (file) => {
    for (const match of read(file).matchAll(/#\[path\s*=\s*"([^"]+)"\]/g)) {
      const target = resolve(dirname(file), match[1]);
      assert.ok(fs.existsSync(target), `${relative(repoRoot, file)}: missing #[path] target ${match[1]}`);
      const rel = relative(repoRoot, target).replaceAll("\\", "/");
      if (!rel.startsWith("apps/quicklook/rust/")) {
        const sameDirectory = !match[1].split("/").includes("..") && relative(dirname(file), target).replaceAll("\\", "/").split("/").length === 1;
        assert.ok(shared.has(rel) || sameDirectory, `unexpected cross-workspace #[path] target: ${rel}`);
        if (shared.has(rel)) seen.add(rel);
      }
      if (shared.has(rel)) visit(target);
    }
  };
  const sourceDir = join(rustRoot, "src");
  for (const name of fs.readdirSync(sourceDir).filter((entry) => entry.endsWith(".rs"))) {
    visit(join(sourceDir, name));
  }
  assert.deepEqual([...seen].sort(byCodeUnits), [...shared.keys()].sort(byCodeUnits));
  const desktopMain = read(join(repoRoot, "crates/consorsoffice-desktop/src/main.rs"));
  for (const [rel, moduleName] of shared) {
    const source = read(join(repoRoot, rel));
    assert.doesNotMatch(source, /\bcrate::/, `${rel}: shared guard reaches into the desktop crate`);
    assert.doesNotMatch(source, /\buse (?:consorsoffice_|tauri|serde)/, `${rel}: shared guard imports a desktop dependency`);
    assert.match(desktopMain, new RegExp(`^mod ${moduleName};$`, "m"), `${moduleName} stays compiled by the desktop shell`);
  }
});

test("the app requires macOS 11.0 and the extensions 12.0, each architecture gets its matching Swift target", () => {
  assert.equal(conf().bundle.macOS.minimumSystemVersion, "11.0");
  assert.equal(MIN_MACOS, "12.0");
  const { arm64, x86_64 } = RUST_TARGETS;
  assert.equal(arm64, "aarch64-apple-darwin");
  assert.equal(x86_64, "x86_64-apple-darwin");
  assert.equal(swiftTarget(arm64), `arm64-apple-macosx${MIN_MACOS}`);
  assert.equal(swiftTarget(x86_64), `x86_64-apple-macosx${MIN_MACOS}`);
});

test("the workspace version feeds the extensions and a release version overrides it", () => {
  assert.match(appVersion(""), /^\d+\.\d+\.\d+$/);
  assert.equal(appVersion("1.2.3"), "1.2.3");
});

test("the extension build writes the app version into Info.plist and the release passes the same version to the app", () => {
  const build = read(join(repoRoot, "scripts/build-quicklook-macos.mjs"));
  assert.match(build, /const version = appVersion\(\);/);
  assert.match(build, /readFileSync\(ext\.infoPlist, "utf8"\)\.replaceAll\("@VERSION@", version\)/);

  const release = read(join(repoRoot, ".github/workflows/release.yml"));
  const macos = release.slice(release.indexOf("  release-macos:"), release.indexOf("  build-windows-release:"));
  const qlStep = macos.slice(macos.indexOf("Build the Quick Look preview and thumbnail extensions"), macos.indexOf("Build ConsorsOffice desktop shell"));
  assert.match(qlStep, /CONSORSOFFICE_VERSION:\s*\$\{\{\s*needs\.prepare\.outputs\.version\s*\}\}/);
  assert.match(qlStep, /run: node scripts\/build-quicklook-macos\.mjs --arch "\$ARCHS"/);
  const appStep = macos.slice(macos.indexOf("Build ConsorsOffice desktop shell"), macos.indexOf("Verify macOS bundle signature"));
  assert.match(appStep, /VERSION:\s*\$\{\{\s*needs\.prepare\.outputs\.version\s*\}\}/);
  assert.match(appStep, /--config [^\n]*\\"version\\":\\"\$\{VERSION\}\\"/);
});

test("the extensions register one preview and one thumbnail with the exact Quick Look identities", () => {
  assert.deepEqual(EXTENSIONS.map((ext) => [ext.kind, ext.appexName, ext.bundleId, ext.pointIdentifier]), [
    ["preview", "ConsorsOfficeQuickLookPreview.appex", "com.aquilaxk.consorsoffice.quicklook.preview", "com.apple.quicklook.preview"],
    ["thumbnail", "ConsorsOfficeQuickLookThumbnail.appex", "com.aquilaxk.consorsoffice.quicklook.thumbnail", "com.apple.quicklook.thumbnail"],
  ]);
  const preview = read(EXTENSIONS.find((ext) => ext.kind === "preview").infoPlist);
  assert.equal(plistValue(preview, "QLIsDataBasedPreview"), true);
  assert.equal(plistValue(preview, "QLSupportsSearchableItems"), false);
  const runtime = read(join(repoRoot, "scripts/verify-quicklook-runtime.mjs"));
  assert.match(runtime, /for \(const ext of EXTENSIONS\)/);
  assert.match(runtime, /text\.includes\(ext\.bundleId\)/);
});

test("the release profiles keep the PD-293 symbol stripping and strip each slice before lipo and codesign", () => {
  const root = read(join(repoRoot, "Cargo.toml"));
  const rootRelease = tomlSection(root, "profile.release");
  assert.match(rootRelease, /^lto\s*=\s*"thin"$/m);
  assert.match(rootRelease, /^codegen-units\s*=\s*1$/m);
  assert.match(rootRelease, /^strip\s*=\s*"symbols"$/m);
  assert.doesNotMatch(rootRelease, /panic\s*=\s*"abort"/);
  assert.match(tomlSection(root, "profile.release.build-override"), /^strip\s*=\s*"none"$/m);

  const quicklook = read(join(rustRoot, "Cargo.toml"));
  assert.match(tomlSection(quicklook, "profile.release"), /^strip\s*=\s*"debuginfo"$/m);
  assert.match(tomlSection(quicklook, "profile.release.build-override"), /^strip\s*=\s*"none"$/m);

  const build = read(join(repoRoot, "scripts/build-quicklook-macos.mjs"));
  const swiftc = build.indexOf('"swiftc"');
  const strip = build.indexOf('run("xcrun", ["strip", output])');
  const lipo = build.indexOf('run("lipo"');
  const codesign = build.indexOf('run("codesign"');
  assert.ok(swiftc > 0 && strip > swiftc && lipo > strip && codesign > lipo, "each slice is stripped before lipo and codesign");
});

test("the verifier accepts a right extension and names each way it can be wrong", () => {
  const externals = [...REQUIRED_UTIS.values()].map((uti) => uti.external);
  const app = {
    CFBundleShortVersionString: "1.0.0",
    CFBundleVersion: "1.0.0",
    UTExportedTypeDeclarations: ours.map((id) => ({ UTTypeIdentifier: id })),
    CFBundleDocumentTypes: [{ LSItemContentTypes: externals }],
  };
  for (const ext of EXTENSIONS) {
    const info = {
      CFBundleIdentifier: ext.bundleId, CFBundleExecutable: ext.moduleName, CFBundlePackageType: "XPC!",
      LSMinimumSystemVersion: MIN_MACOS, CFBundleShortVersionString: "1.0.0", CFBundleVersion: "1.0.0",
      NSExtension: {
        NSExtensionPointIdentifier: ext.pointIdentifier, NSExtensionPrincipalClass: ext.principalClass,
        NSExtensionAttributes: { QLSupportedContentTypes: supported },
      },
    };
    assert.deepEqual(checkExtensionInfo(info, ext, app), []);
    const wrong = structuredClone(info);
    wrong.CFBundleShortVersionString = "0.9.0";
    wrong.NSExtension.NSExtensionAttributes.QLSupportedContentTypes = ["com.example.unknown"];
    wrong.NSExtension.NSExtensionPointIdentifier = "com.apple.quicklook.other";
    const problems = checkExtensionInfo(wrong, ext, app).join("\n");
    assert.match(problems, /CFBundleShortVersionString/);
    assert.match(problems, /com\.example\.unknown/);
    assert.match(problems, /NSExtensionPointIdentifier/);
    const wrongBuild = structuredClone(info);
    wrongBuild.CFBundleVersion = "0.9.0";
    const buildProblems = checkExtensionInfo(wrongBuild, ext, app).join("\n");
    assert.match(buildProblems, /CFBundleVersion/);
    assert.doesNotMatch(buildProblems, /CFBundleShortVersionString/);
    assert.ok(checkExtensionInfo({}, ext, app).length >= 6);
    const unlisted = structuredClone(info);
    unlisted.NSExtension.NSExtensionAttributes.QLSupportedContentTypes = supported;
    assert.match(checkExtensionInfo(unlisted, ext, { ...app, CFBundleDocumentTypes: [] }).join("\n"), /neither exports nor opens/);
  }
});

test("the build covers one architecture by default and by --arch, two only on --universal (PD-297)", () => {
  const { arm64, x86_64 } = RUST_TARGETS;
  assert.deepEqual(quicklookTargets([], {}, "arm64"), [arm64]);
  assert.deepEqual(quicklookTargets([], {}, "x64"), [x86_64]);
  assert.deepEqual(quicklookTargets(["--arch", "x86_64"], {}, "arm64"), [x86_64], "an arm64 host can build the Intel slice");
  assert.deepEqual(quicklookTargets(["--arch", "arm64"], {}, "x64"), [arm64]);
  assert.deepEqual(quicklookTargets(["--universal"], {}, "arm64"), [arm64, x86_64]);
  assert.deepEqual(quicklookTargets(["--arch", "arm64"], { CONSORSOFFICE_QUICKLOOK_TARGETS: `${x86_64}` }, "arm64"), [x86_64], "the environment names targets outright");
  for (const bad of [["--arch"], ["--arch", "ppc64"], ["--arch", "x64"], ["--arch", ""]]) {
    assert.throws(() => quicklookTargets(bad, {}, "arm64"), /--arch/, JSON.stringify(bad));
  }
});

test("CI and the release build the extensions before the app and check the bundle after", () => {
  for (const [file, job] of [[".github/workflows/ci-full.yml", "verify"], [".github/workflows/release.yml", "release-macos"]]) {
    const text = read(join(repoRoot, file));
    const section = text.slice(text.indexOf(`  ${job}:`));
    const build = section.search(/build-quicklook-macos\.mjs --(universal|arch)/);
    const tauri = section.indexOf("@tauri-apps/cli");
    const verify = section.indexOf("verify-quicklook-bundle.mjs");
    assert.ok(build > 0 && tauri > build, `${file}: the extensions are built before tauri build`);
    assert.ok(verify > tauri, `${file}: the bundle is checked after tauri build`);
  }
});

test("the extensions keep the static link until Developer ID signing is available (PD-659)", () => {
  const build = read(join(repoRoot, "scripts/build-quicklook-macos.mjs"));
  const config = read(join(repoRoot, "scripts/quicklook-config.mjs"));
  const manifest = read(join(rustRoot, "Cargo.toml"));
  assert.match(manifest, /crate-type\s*=\s*\[[^\]]*"staticlib"/);
  assert.doesNotMatch(manifest, /crate-type\s*=\s*\[[^\]]*"cdylib"/, "the shared dylib waits for Developer ID signing");
  assert.match(build, /staticLibs\.get\(target\)/, "each extension links the static library for its target");
  assert.doesNotMatch(build, /libconsorsoffice_ql|Contents\/Frameworks|@rpath/, "no partial shared dylib switch");
  assert.doesNotMatch(config, /libconsorsoffice_ql|Contents\/Frameworks/, "no shared dylib staging before the switch");
  const files = Object.keys(conf().bundle.macOS.files);
  assert.ok(files.length === EXTENSIONS.length && files.every((path) => path.startsWith("PlugIns/")), "the bundle carries only the two appexes");
  assert.equal(build.match(/--options", "runtime"/g)?.length, 1, "the extensions keep hardened runtime");
  assert.match(build, /const identity = process\.env\.APPLE_SIGNING_IDENTITY \|\| "-"/, "the default identity is ad-hoc");
  assert.doesNotMatch(read(entitlements), /disable-library-validation|allow-unsigned|disable-executable-page-protection/);
  const policy = read(join(repoRoot, "docs/policy-decisions.md"));
  assert.match(policy, /## PD-659:[\s\S]*Contents\/Frameworks\/libconsorsoffice_ql\.dylib/, "the switch procedure is recorded");
});
