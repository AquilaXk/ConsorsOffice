import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  LINUX_DEB_DEPENDS,
  LINUX_DESKTOP_TEMPLATE,
  LINUX_ICON_NAME,
  LINUX_METAINFO_DESTINATION,
  LINUX_RPM_DEPENDS,
  LINUX_STARTUP_WM_CLASS,
  PDF_FONT_FILES,
  REQUIRED_MIME_TYPES,
} from "./desktop-file-associations.mjs";
import {
  appstreamValidationProblems,
  checkDebControl,
  checkDesktopEntry,
  checkPayload,
  checkRpmDesktopMatchesDeb,
  checkRpmMetaInfoMatchesDeb,
  checkRpmPackage,
  desktopValidationProblems,
  lddProblems,
  parseControl,
  parseDpkgContents,
  parseRpmDump,
  signatureProblems,
  verifyBundles,
  versionProblems,
} from "./verify-linux-bundles.mjs";
import { readText } from "./test-support/read-text.mjs";

const mimeLine = [...REQUIRED_MIME_TYPES.values()].join(";") + ";";
const desktop = (overrides = {}) => {
  const entry = {
    Type: "Application",
    Name: "ConsorsOffice",
    Exec: "ConsorsOffice %U",
    Icon: LINUX_ICON_NAME,
    StartupWMClass: LINUX_STARTUP_WM_CLASS,
    Categories: "Office;",
    MimeType: mimeLine,
    ...overrides,
  };
  return `[Desktop Entry]\n${Object.entries(entry).filter(([, v]) => v !== null).map(([k, v]) => `${k}=${v}`).join("\n")}\n`;
};

const control = `Package: consorsoffice
Version: 0.1.0
Architecture: amd64
Maintainer: ConsorsOffice
Installed-Size: 61000
Depends: ${LINUX_DEB_DEPENDS.join(", ")}
Recommends: xdg-utils
Description: ConsorsOffice offline office workspace
 ConsorsOffice is an offline desktop office workspace
 for documents, HWP, spreadsheets, slides, and PDF.
`;

test("a package control file is parsed with its continuation lines", () => {
  const fields = parseControl(control);
  assert.equal(fields.get("Architecture"), "amd64");
  assert.match(fields.get("Description"), /offline office workspace\nConsorsOffice is an offline/);
});

test("a deb with the right architecture and runtime dependencies passes", () => {
  assert.deepEqual(checkDebControl(parseControl(control), "amd64"), []);
});

test("a deb with another architecture, or missing or version-qualified dependencies, is judged by package name", () => {
  const stripped = control.replace("libxdo3", "libxdo3 (>= 1.0) | libxdo4").replace("libgtk-3-0, ", "");
  const problems = checkDebControl(parseControl(stripped), "arm64").join("\n");
  assert.match(problems, /Architecture is amd64, expected arm64/);
  assert.match(problems, /Depends must list libgtk-3-0/);
  assert.doesNotMatch(problems, /libxdo3/);
});

test("the desktop entry must carry the category, window class, icon, file field code and every MIME type", () => {
  assert.deepEqual(checkDesktopEntry(desktop()), []);
  const problems = checkDesktopEntry(
    desktop({ Categories: "Utility;", Exec: "ConsorsOffice", MimeType: "application/pdf;", StartupWMClass: "other", Icon: "other" })
  ).join("\n");
  assert.match(problems, /Categories must include Office/);
  assert.match(problems, /Exec must pass the opened files/);
  assert.match(problems, /StartupWMClass must be ConsorsOffice/);
  assert.match(problems, /Icon must be ConsorsOffice/);
  assert.match(problems, /MimeType must list application\/x-hwp/);
  assert.doesNotMatch(problems, /MimeType must list application\/pdf/);
  assert.match(checkDesktopEntry("Name=ConsorsOffice\n").join("\n"), /\[Desktop Entry\]/);
  assert.match(checkDesktopEntry(desktop({ StartupWMClass: null })).join("\n"), /StartupWMClass must be ConsorsOffice/);
  assert.match(checkDesktopEntry(desktop({ Icon: null })).join("\n"), /Icon must be ConsorsOffice/);
  assert.match(checkDesktopEntry(desktop({ MimeType: `${mimeLine}text/plain;` })).join("\n"), /MimeType must not list unregistered text\/plain/);
});

test("the payload must hold the binary, desktop file, icons, third-party notices and the PDF export font's license", () => {
  const fonts = PDF_FONT_FILES.map((font) => `./usr/lib/ConsorsOffice/${font}`);
  const good = [
    "./usr/bin/ConsorsOffice",
    "./usr/lib/ConsorsOffice/THIRD_PARTY_NOTICES.md",
    "./usr/share/applications/ConsorsOffice.desktop",
    `./${LINUX_METAINFO_DESTINATION.replace(/^\//, "")}`,
    "./usr/share/icons/hicolor/32x32/apps/ConsorsOffice.png",
    ...fonts,
  ];
  assert.deepEqual(checkPayload(good), []);
  const problems = checkPayload(["./usr/bin/ConsorsOffice"]).join("\n");
  assert.match(problems, /THIRD_PARTY_NOTICES\.md/);
  assert.match(problems, /\.desktop/);
  assert.match(problems, /usr\/share\/metainfo\/com\.aquilaxk\.consorsoffice\.metainfo\.xml/);
  assert.match(problems, /usr\/share\/icons\/hicolor/);
  assert.match(problems, /pdf-fonts\/NotoSansKR-OFL\.txt/);
  assert.match(checkPayload(good.slice(0, 4)).join("\n"), /pdf-fonts\/NotoSansKR-OFL\.txt/);
  assert.match(checkPayload(good.filter((file) => !file.includes("/icons/"))).join("\n"), /usr\/share\/icons\/hicolor/);
  assert.match(checkPayload(good.filter((file) => !file.includes("/metainfo/"))).join("\n"), /usr\/share\/metainfo/);
  const wrongIcon = good.map((file) => file.replace("apps/ConsorsOffice.png", "apps/Other.png"));
  assert.match(checkPayload(wrongIcon).join("\n"), /icon named ConsorsOffice\.png/);
  const highDensity = good.map((file) => file.replace("hicolor/32x32/", "hicolor/128x128@2/"));
  assert.deepEqual(checkPayload(highDensity), []);
});

test("a Linux package carrying the removed PDF font TTF copy is rejected", () => {
  const good = [
    "./usr/bin/ConsorsOffice",
    "./usr/lib/ConsorsOffice/THIRD_PARTY_NOTICES.md",
    "./usr/share/applications/ConsorsOffice.desktop",
    `./${LINUX_METAINFO_DESTINATION.replace(/^\//, "")}`,
    "./usr/share/icons/hicolor/32x32/apps/ConsorsOffice.png",
    ...PDF_FONT_FILES.map((font) => `./usr/lib/ConsorsOffice/${font}`),
  ];
  const withTtf = [...good, "./usr/lib/ConsorsOffice/pdf-fonts/NotoSansKR-Regular.ttf"];
  assert.match(checkPayload(withTtf).join("\n"), /must not contain pdf-fonts\/NotoSansKR-Regular\.ttf/);
  assert.deepEqual(checkPayload(withTtf.filter((file) => !file.endsWith(".ttf"))), []);
});

test("Linux CI and release verify the package font license and the embedded PDF face", () => {
  const repo = new URL("../", import.meta.url);
  const read = (rel) => fs.readFileSync(new URL(rel, repo), "utf8");
  const jobNamed = (workflow, name) => {
    const start = workflow.indexOf(`\n  ${name}:\n`);
    assert.ok(start >= 0, `job ${name} exists`);
    const rest = workflow.slice(start + 1);
    const next = rest.slice(1).search(/\n  [a-z][\w-]*:\n/);
    return next < 0 ? rest : rest.slice(0, next + 1);
  };
  const ci = read(".github/workflows/ci-full.yml");
  const release = read(".github/workflows/release.yml");
  const verifyLinux = jobNamed(ci, "verify-linux");
  assert.match(verifyLinux, /node scripts\/verify-linux-bundles\.mjs linux-x64/);
  assert.match(verifyLinux, /target\/release\/ConsorsOffice --smoke/);
  assert.match(verifyLinux, /node scripts\/verify-linux-appimage-smoke\.mjs "\$\{IMAGES\[0\]\}" --log-dir artifacts\/linux-appimage-smoke/);
  const releaseLinux = jobNamed(release, "build-linux-release");
  assert.match(releaseLinux, /node scripts\/verify-linux-bundles\.mjs "\$PLATFORM" --signed/);
  assert.match(releaseLinux, /grep -aqF "\/hwp-studio\/fonts\/NotoSansKR-Regular\.woff2" target\/release\/ConsorsOffice/);
});

test("a dpkg -c listing yields the packaged paths, including symlink lines", () => {
  const listing = [
    "drwxr-xr-x root/root         0 2024-01-01 00:00 ./usr/",
    "-rwxr-xr-x root/root   1234567 2024-01-01 00:00 ./usr/bin/ConsorsOffice",
    "-rw-r--r-- root/root       300 2024-01-01 00:00 ./usr/share/applications/ConsorsOffice.desktop",
    "lrwxrwxrwx root/root         0 2024-01-01 00:00 ./usr/lib/ConsorsOffice/libfoo.so -> libfoo.so.1",
  ].join("\n");
  assert.deepEqual(parseDpkgContents(listing), [
    "usr/",
    "usr/bin/ConsorsOffice",
    "usr/share/applications/ConsorsOffice.desktop",
    "usr/lib/ConsorsOffice/libfoo.so",
  ]);
});

test("a Tauri deb listing stores paths without a ./ prefix and still passes the payload check", () => {
  const listing = [
    "drwxr-xr-x root/root         0 2026-12-18 19:54 usr/",
    "-rwxr-xr-x root/root   1234567 2026-12-18 19:54 usr/bin/ConsorsOffice",
    "-rw-r--r-- root/root       300 2026-12-18 19:54 usr/share/applications/ConsorsOffice.desktop",
    "-rw-r--r-- root/root       500 2026-12-18 19:54 usr/share/metainfo/com.aquilaxk.consorsoffice.metainfo.xml",
    "-rw-r--r-- root/root       300 2026-12-18 19:54 usr/share/icons/hicolor/32x32/apps/ConsorsOffice.png",
    "-rw-r--r-- root/root       300 2026-12-18 19:54 usr/lib/ConsorsOffice/THIRD_PARTY_NOTICES.md",
    "-rw-r--r-- root/root       300 2026-12-18 19:54 usr/lib/ConsorsOffice/pdf-fonts/NotoSansKR-OFL.txt",
    "lrwxrwxrwx root/root         0 2026-12-18 19:54 usr/lib/ConsorsOffice/libfoo.so -> libfoo.so.1",
  ].join("\n");
  const paths = parseDpkgContents(listing);
  assert.deepEqual(paths, [
    "usr/",
    "usr/bin/ConsorsOffice",
    "usr/share/applications/ConsorsOffice.desktop",
    "usr/share/metainfo/com.aquilaxk.consorsoffice.metainfo.xml",
    "usr/share/icons/hicolor/32x32/apps/ConsorsOffice.png",
    "usr/lib/ConsorsOffice/THIRD_PARTY_NOTICES.md",
    "usr/lib/ConsorsOffice/pdf-fonts/NotoSansKR-OFL.txt",
    "usr/lib/ConsorsOffice/libfoo.so",
  ]);
  assert.deepEqual(checkPayload(paths), []);
  const missing = parseDpkgContents(listing.replace("usr/bin/ConsorsOffice", "usr/bin/Other"));
  assert.match(checkPayload(missing).join("\n"), /must contain usr\/bin\/ConsorsOffice/);
});

test("ldd must resolve every shared library and cannot pass with empty or failed output", () => {
  const good = "linux-vdso.so.1 (0x00007ffd)\nlibgtk-3.so.0 => /lib/x86_64-linux-gnu/libgtk-3.so.0 (0x00007f)\n/lib64/ld-linux-x86-64.so.2 (0x00007f)\n";
  assert.deepEqual(lddProblems(good), []);
  const missing = lddProblems("libgtk-3.so.0 => not found\n", 1).join("\n");
  assert.match(missing, /missing shared library: libgtk-3\.so\.0 => not found/);
  assert.match(lddProblems("", 0).join("\n"), /no output/);
  assert.match(lddProblems("not a dynamic executable\n", 1).join("\n"), /no dynamic dependencies/);
  assert.match(lddProblems("libc.so.6 => /lib/libc.so.6 (0x00007f)\n", 1).join("\n"), /exited with status 1/);
});

test("--version must print one ConsorsOffice version line and match the expected version", () => {
  assert.deepEqual(versionProblems({ status: 0, stdout: "ConsorsOffice 0.3.0\n", stderr: "" }, "0.3.0"), []);
  assert.deepEqual(versionProblems({ status: 0, stdout: "ConsorsOffice 0.3.0-rc.1\n", stderr: "" }, "0.3.0-rc.1"), []);
  assert.match(versionProblems({ status: 0, stdout: "ConsorsOffice 0.2.0\n", stderr: "" }, "0.3.0").join("\n"), /reported 0\.2\.0, expected 0\.3\.0/);
  assert.match(versionProblems({ status: 1, stdout: "", stderr: "boom" }).join("\n"), /exited with status 1: boom/);
  assert.match(versionProblems({ status: 0, stdout: "", stderr: "" }).join("\n"), /one 'ConsorsOffice <version>' line/);
  assert.match(versionProblems({ status: 0, stdout: "ConsorsOffice 0.3.0\nwarning: extra\n", stderr: "" }).join("\n"), /one 'ConsorsOffice <version>' line/);
  assert.match(versionProblems({ status: 0, stdout: "other 0.3.0\n", stderr: "" }).join("\n"), /unexpected version line/);
  assert.match(versionProblems({ error: new Error("spawnSync ENOENT"), status: null }).join("\n"), /--version could not run/);
});

test("desktop-file-validate failures and a missing tool are reported as problems", () => {
  assert.deepEqual(desktopValidationProblems({ status: 0, stdout: "", stderr: "" }), []);
  const failed = desktopValidationProblems({ status: 1, stdout: "", stderr: "ConsorsOffice.desktop: error: value missing\n" }).join("\n");
  assert.match(failed, /desktop-file-validate: .*value missing/);
  assert.match(desktopValidationProblems({ status: 1, stdout: "", stderr: "" }).join("\n"), /exited with status 1/);
  assert.match(desktopValidationProblems({ error: new Error("spawnSync desktop-file-validate ENOENT") }).join("\n"), /could not run/);
});

test("appstreamcli validate failures and a missing tool are reported as problems", () => {
  assert.deepEqual(appstreamValidationProblems({ status: 0, stdout: "Validation was successful.\n", stderr: "" }), []);
  const failed = appstreamValidationProblems({
    status: 3,
    stdout: "Validation failed: errors: 1\n",
    stderr: "E: metainfo: appstreamcli: value missing\n",
  }).join("\n");
  assert.match(failed, /appstreamcli: Validation failed/);
  assert.match(failed, /appstreamcli: .*value missing/);
  assert.match(appstreamValidationProblems({ status: 1, stdout: "", stderr: "" }).join("\n"), /exited with status 1/);
  assert.match(appstreamValidationProblems({ error: new Error("spawnSync appstreamcli ENOENT") }).join("\n"), /could not run/);
});

test("an rpm must be built for the architecture and require the runtime libraries", () => {
  const requires = LINUX_RPM_DEPENDS.join("\n") + "\nrpmlib(CompressedFileNames) <= 3.0.4-1\n";
  assert.deepEqual(checkRpmPackage({ name: "consorsoffice", arch: "x86_64", requires }, "x86_64"), []);
  const problems = checkRpmPackage({ name: "consorsoffice", arch: "aarch64", requires: "libgtk-3.so.0()(64bit)\n" }, "x86_64").join("\n");
  assert.match(problems, /architecture is aarch64, expected x86_64/);
  assert.match(problems, /Requires must list libwebkit2gtk-4\.1\.so\.0\(\)\(64bit\)/);
  assert.doesNotMatch(problems, /libgtk-3/);
});

const shellDir = new URL("../crates/consorsoffice-desktop/", import.meta.url);
// A Windows checkout has CRLF line ends; the bundler is only ever run on Linux, where .gitattributes keeps LF.
const template = readText(new URL(LINUX_DESKTOP_TEMPLATE, shellDir));

/** What the bundler's Handlebars renders for the template: `{{x}}` filled in, `{{#if}}` blocks kept. */
const render = (text) =>
  text
    .split("\n")
    .filter((line) => !/^\{\{[#/]/.test(line))
    .join("\n")
    .replaceAll("{{name}}", "ConsorsOffice")
    .replaceAll("{{comment}}", "ConsorsOffice offline office workspace")
    .replaceAll("{{exec}}", "ConsorsOffice")
    .replaceAll("{{icon}}", "ConsorsOffice");

test("the desktop entry template renders an entry the package check accepts", () => {
  const rendered = render(template);
  assert.deepEqual(checkDesktopEntry(rendered), []);
  assert.match(rendered, /^Exec=ConsorsOffice %F$/m);
  assert.match(rendered, /^Categories=Office;$/m);
});

test("the template lists exactly the registered MIME types and no template variable is left over", () => {
  const rendered = render(template);
  const line = rendered.split("\n").find((l) => l.startsWith("MimeType="));
  assert.deepEqual(line.slice("MimeType=".length).split(";").filter(Boolean), [...REQUIRED_MIME_TYPES.values()]);
  assert.doesNotMatch(rendered, /\{\{/);
});

test("the deb, rpm and AppImage bundles all take the template (the AppImage reuses the deb setting)", () => {
  const conf = JSON.parse(fs.readFileSync(new URL("tauri.conf.json", shellDir), "utf8"));
  assert.equal(conf.bundle.linux.deb.desktopTemplate, LINUX_DESKTOP_TEMPLATE);
  assert.equal(conf.bundle.linux.rpm.desktopTemplate, LINUX_DESKTOP_TEMPLATE);
});

const sha256 = (text) => crypto.createHash("sha256").update(text).digest("hex");
const dump = (digest, metainfoDigest = digest) =>
  `/usr/bin/ConsorsOffice 100 1700000000 ${"0".repeat(64)} 0100755 root root 0 0 0 X\n` +
  `/usr/share/applications/ConsorsOffice.desktop 300 1700000000 ${digest} 0100644 root root 0 0 0 X\n` +
  `/usr/share/metainfo/com.aquilaxk.consorsoffice.metainfo.xml 500 1700000000 ${metainfoDigest} 0100644 root root 0 0 0 X\n` +
  "/usr/share 0 1700000000 0000000000000000000000000000000000000000000000000000000000000000 040755 root root 0 0 0 X\n";

test("rpm --dump lines give the path and the file digest", () => {
  const entries = parseRpmDump(dump("ab".repeat(32)));
  assert.deepEqual(entries.map((e) => e.path), [
    "/usr/bin/ConsorsOffice",
    "/usr/share/applications/ConsorsOffice.desktop",
    "/usr/share/metainfo/com.aquilaxk.consorsoffice.metainfo.xml",
    "/usr/share",
  ]);
  assert.equal(entries[1].digest, "ab".repeat(32));
});

test("the rpm .desktop file must hash like the checked deb one", () => {
  const text = render(template);
  assert.deepEqual(checkRpmDesktopMatchesDeb(parseRpmDump(dump(sha256(text))), text), []);
  assert.match(checkRpmDesktopMatchesDeb(parseRpmDump(dump(sha256("other"))), text).join("\n"), /differs from the deb's \.desktop/);
  assert.match(checkRpmDesktopMatchesDeb(parseRpmDump(dump("abc123")), text).join("\n"), /not SHA-256/);
  assert.match(checkRpmDesktopMatchesDeb(parseRpmDump(dump(sha256(text))), undefined).join("\n"), /no checked deb/);
  assert.deepEqual(checkRpmDesktopMatchesDeb(parseRpmDump("/usr/bin/ConsorsOffice 1 1 aa 0100755 root root 0 0 0 X\n"), text), []);
});

test("the rpm AppStream metainfo must hash like the checked deb one", () => {
  const metainfo = readText(new URL("linux/com.aquilaxk.consorsoffice.metainfo.xml", shellDir));
  assert.deepEqual(checkRpmMetaInfoMatchesDeb(parseRpmDump(dump(sha256("desktop"), sha256(metainfo))), metainfo), []);
  assert.match(
    checkRpmMetaInfoMatchesDeb(parseRpmDump(dump(sha256("desktop"), sha256("other"))), metainfo).join("\n"),
    /differs from the deb's \.metainfo\.xml/
  );
  assert.match(checkRpmMetaInfoMatchesDeb(parseRpmDump(dump(sha256("desktop"))), undefined).join("\n"), /no checked deb/);
});

test("a release package needs a non-empty signature file next to it", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "signed-bundle-"));
  const deb = path.join(dir, "ConsorsOffice_0.1.0_amd64.deb");
  fs.writeFileSync(deb, "deb");
  assert.match(signatureProblems(deb).join("\n"), /ConsorsOffice_0\.1\.0_amd64\.deb\.sig is missing or empty/);
  fs.writeFileSync(`${deb}.sig`, "");
  assert.equal(signatureProblems(deb).length, 1, "an empty signature does not count");
  fs.writeFileSync(`${deb}.sig`, "c2ln");
  assert.deepEqual(signatureProblems(deb), []);
});

test("the desktop template MimeType line matches REQUIRED_MIME_TYPES and includes hwt, hwtx, dotx, ppsx and pages (PD-336)", () => {
  const rendered = render(template);
  const line = rendered.split("\n").find((l) => l.startsWith("MimeType="));
  assert.equal(line, `MimeType=${[...REQUIRED_MIME_TYPES.values()].join(";")};`);
  for (const mime of [
    "application/x-hwt",
    "application/x-hwtx",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.template",
    "application/vnd.openxmlformats-officedocument.presentationml.slideshow",
    "application/x-iwork-pages-sffpages",
  ]) {
    assert.ok(line.includes(`${mime};`), mime);
    const removed = rendered.replace(`${mime};`, "");
    assert.match(checkDesktopEntry(removed).join("\n"), new RegExp(`MimeType must list ${mime.replaceAll(".", "\\.")}`));
  }
});

const TEST_LINUX_VERSION = "0.3.0";

function writePackageTree(root, files) {
  for (const [relative, text] of Object.entries(files)) {
    const full = path.join(root, relative);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, text);
  }
}

function fakePackageFiles(desktopText) {
  return {
    "usr/bin/ConsorsOffice": "binary",
    "usr/share/applications/ConsorsOffice.desktop": desktopText,
    "usr/share/metainfo/com.aquilaxk.consorsoffice.metainfo.xml": "<component/>",
    "usr/share/icons/hicolor/32x32/apps/ConsorsOffice.png": "png",
    "usr/lib/ConsorsOffice/THIRD_PARTY_NOTICES.md": "notices",
    "usr/lib/ConsorsOffice/pdf-fonts/NotoSansKR-OFL.txt": "ofl",
  };
}

function fakeLinuxBundleRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "linux-bundles-contract-"));
  const bundles = {
    appimage: "ConsorsOffice_0.3.0_amd64.AppImage",
    deb: "ConsorsOffice_0.3.0_amd64.deb",
    rpm: "ConsorsOffice-0.3.0-1.x86_64.rpm",
  };
  for (const [dir, name] of Object.entries(bundles)) {
    const full = path.join(root, "target/release/bundle", dir);
    fs.mkdirSync(full, { recursive: true });
    fs.writeFileSync(path.join(full, name), `${dir} bytes`);
  }
  return root;
}

/** Fake external tools for verifyBundles: success by default, state overrides for failure paths. */
function fakeLinuxTools(state = {}) {
  const desktopText = state.desktopText ?? render(template);
  const files = fakePackageFiles(desktopText);
  const desktopDigest = sha256(desktopText);
  const dump =
    Object.entries(files)
      .map(([relative]) => {
        const digest = relative.endsWith(".desktop") ? desktopDigest : relative.endsWith(".metainfo.xml") ? sha256(files[relative]) : "0".repeat(64);
        return `/${relative} 1 1700000000 ${digest} 0100644 root root 0 0 0 X`;
      })
      .join("\n") + "\n";
  const calls = [];
  const tools = {
    execFile(command, args, options = {}) {
      calls.push({ command, args });
      if (state.execFileError && state.execFileError.command === command) {
        throw state.execFileError.error;
      }
      if (command === "dpkg-deb") {
        if (args[0] === "--extract") {
          writePackageTree(args[2], files);
          return "";
        }
        if (args[0] === "--contents") {
          return (
            state.debListing ??
            Object.keys(files)
              .map((relative) => `-rw-r--r-- root/root 1 2026-12-24 00:00 ${relative}`)
              .join("\n")
          );
        }
        if (args[0] === "--field") return state.control ?? control;
      }
      if (command === "rpm") {
        const option = args[2];
        if (option === "--dump") return dump;
        if (option === "--requires") return `${LINUX_RPM_DEPENDS.join("\n")}\n`;
        if (option === "--queryformat") return "x86_64\n";
        if (option === "--list") {
          return (
            state.rpmList ??
            Object.keys(files)
              .map((relative) => `/${relative}`)
              .join("\n")
          );
        }
      }
      if (args[0] === "--appimage-extract") {
        writePackageTree(path.join(options.cwd, "squashfs-root"), files);
        return "";
      }
      throw new Error(`unexpected execFile ${command} ${args.join(" ")}`);
    },
    spawn(command, args) {
      calls.push({ command, args });
      if (command === "appstreamcli") {
        return state.appstreamResult ?? { status: 0, stdout: "", stderr: "" };
      }
      if (command === "desktop-file-validate") {
        return state.desktopResult ?? { status: 0, stdout: "", stderr: "" };
      }
      if (command === "ldd") {
        if (state.lddError) return { error: state.lddError, status: null, stdout: "", stderr: "" };
        return (
          state.lddResult ??
          {
            status: 0,
            stdout: "linux-vdso.so.1 (0x7f)\nlibgtk-3.so.0 => /lib/libgtk-3.so.0 (0x7f)\n",
            stderr: "",
          }
        );
      }
      if (String(command).endsWith("ConsorsOffice") && args[0] === "--version") {
        if (state.versionError) return { error: state.versionError, status: null, stdout: "", stderr: "" };
        return state.versionResult ?? { status: 0, stdout: `ConsorsOffice ${TEST_LINUX_VERSION}\n`, stderr: "" };
      }
      throw new Error(`unexpected spawn ${command} ${args.join(" ")}`);
    },
    glibc(binary) {
      calls.push({ command: "glibc", args: [binary] });
      return state.glibc ? state.glibc(binary) : [];
    },
  };
  return { tools, calls };
}

test("verifyBundles runs --version and ldd on extracted binaries and accepts complete packages", () => {
  const root = fakeLinuxBundleRoot();
  try {
    const { tools, calls } = fakeLinuxTools();
    const problems = verifyBundles("linux-x64", root, { expectedVersion: TEST_LINUX_VERSION, tools });
    assert.deepEqual(problems, []);
    const versionRuns = calls.filter((call) => call.args?.[0] === "--version" && String(call.command).endsWith("ConsorsOffice"));
    assert.equal(versionRuns.length, 2, "deb and AppImage extracted binaries both run --version");
    const lddRuns = calls.filter((call) => call.command === "ldd");
    assert.equal(lddRuns.length, 2, "deb and AppImage extracted binaries both run ldd");
    const desktopValidatorRuns = calls.filter((call) => call.command === "desktop-file-validate");
    assert.equal(desktopValidatorRuns.length, 2, "deb and AppImage desktop entries both run desktop-file-validate");
    const appstreamRuns = calls.filter((call) => call.command === "appstreamcli");
    assert.equal(appstreamRuns.length, 2, "deb and AppImage metainfo files both run appstreamcli validate");
    for (const call of appstreamRuns) {
      assert.deepEqual(call.args.slice(0, 2), ["validate", "--no-net"]);
      assert.match(call.args[2].split(path.sep).join("/"), /usr\/share\/metainfo\/com\.aquilaxk\.consorsoffice\.metainfo\.xml$/);
    }
    assert.ok(calls.some((call) => call.command === "dpkg-deb" && call.args[0] === "--contents"), "deb listing is checked");
    assert.ok(calls.some((call) => call.command === "rpm" && call.args[2] === "--list"), "rpm listing is checked");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("verifyBundles reports version, ldd, payload-list and missing-tool failures instead of passing", () => {
  const root = fakeLinuxBundleRoot();
  try {
    const mismatch = fakeLinuxTools({ versionResult: { status: 0, stdout: "ConsorsOffice 0.2.0\n", stderr: "" } });
    const versionProblemsFound = verifyBundles("linux-x64", root, { expectedVersion: TEST_LINUX_VERSION, tools: mismatch.tools });
    assert.equal(versionProblemsFound.filter((problem) => /--version reported 0\.2\.0, expected 0\.3\.0/.test(problem)).length, 2);
    assert.equal(versionProblemsFound.length, 2);

    const missingVersion = fakeLinuxTools({ versionError: new Error("spawnSync ENOENT") });
    const missingVersionProblems = verifyBundles("linux-x64", root, { expectedVersion: TEST_LINUX_VERSION, tools: missingVersion.tools });
    assert.equal(missingVersionProblems.filter((problem) => /--version could not run/.test(problem)).length, 2);

    const unresolved = fakeLinuxTools({
      lddResult: { status: 0, stdout: "libgtk-3.so.0 => not found\n", stderr: "" },
    });
    const lddProblemsFound = verifyBundles("linux-x64", root, { expectedVersion: TEST_LINUX_VERSION, tools: unresolved.tools });
    assert.equal(lddProblemsFound.filter((problem) => /missing shared library: libgtk-3\.so\.0 => not found/.test(problem)).length, 2);

    const missingLdd = fakeLinuxTools({ lddError: new Error("spawnSync ldd ENOENT") });
    const missingLddProblems = verifyBundles("linux-x64", root, { expectedVersion: TEST_LINUX_VERSION, tools: missingLdd.tools });
    assert.equal(missingLddProblems.filter((problem) => /ldd could not run/.test(problem)).length, 2);

    const missingDesktop = fakeLinuxTools({
      debListing: "-rwxr-xr-x root/root 1 2026-12-24 00:00 usr/bin/ConsorsOffice",
      rpmList: "/usr/bin/ConsorsOffice",
    });
    const listingProblems = verifyBundles("linux-x64", root, { expectedVersion: TEST_LINUX_VERSION, tools: missingDesktop.tools }).join("\n");
    assert.match(listingProblems, /ConsorsOffice_0\.3\.0_amd64\.deb: the package must contain usr\/share\/applications\/ConsorsOffice\.desktop/);
    assert.match(listingProblems, /ConsorsOffice-0\.3\.0-1\.x86_64\.rpm: the package must contain an icon named ConsorsOffice\.png under usr\/share\/icons\/hicolor\/<size>\/apps\//);

    const missingDesktopValidator = fakeLinuxTools({
      desktopResult: { error: new Error("spawnSync desktop-file-validate ENOENT"), status: null, stdout: "", stderr: "" },
    });
    const validatorProblems = verifyBundles("linux-x64", root, { expectedVersion: TEST_LINUX_VERSION, tools: missingDesktopValidator.tools });
    assert.equal(validatorProblems.filter((problem) => /desktop-file-validate could not run/.test(problem)).length, 2);

    const failedDesktopValidator = fakeLinuxTools({
      desktopResult: { status: 1, stdout: "", stderr: "ConsorsOffice.desktop: error: value missing\n" },
    });
    const failedDesktopProblems = verifyBundles("linux-x64", root, { expectedVersion: TEST_LINUX_VERSION, tools: failedDesktopValidator.tools });
    assert.equal(failedDesktopProblems.filter((problem) => /desktop-file-validate: .*value missing/.test(problem)).length, 2);

    const missingAppstream = fakeLinuxTools({
      appstreamResult: { error: new Error("spawnSync appstreamcli ENOENT"), status: null, stdout: "", stderr: "" },
    });
    const appstreamMissingProblems = verifyBundles("linux-x64", root, { expectedVersion: TEST_LINUX_VERSION, tools: missingAppstream.tools });
    assert.equal(appstreamMissingProblems.filter((problem) => /appstreamcli could not run/.test(problem)).length, 2);

    const failedAppstream = fakeLinuxTools({
      appstreamResult: { status: 3, stdout: "Validation failed: errors: 1\n", stderr: "E: metainfo: value missing\n" },
    });
    const appstreamFailedProblems = verifyBundles("linux-x64", root, { expectedVersion: TEST_LINUX_VERSION, tools: failedAppstream.tools });
    assert.equal(appstreamFailedProblems.filter((problem) => /appstreamcli: Validation failed/.test(problem)).length, 2);

    const missingGlibcTool = fakeLinuxTools({ glibc: () => ["readelf could not inspect binary: spawnSync readelf ENOENT"] });
    const glibcProblems = verifyBundles("linux-x64", root, { expectedVersion: TEST_LINUX_VERSION, tools: missingGlibcTool.tools });
    assert.equal(glibcProblems.filter((problem) => /readelf could not inspect/.test(problem)).length, 2);

    const missingDpkg = new Error("spawnSync dpkg-deb ENOENT");
    assert.throws(
      () =>
        verifyBundles("linux-x64", root, {
          expectedVersion: TEST_LINUX_VERSION,
          tools: fakeLinuxTools({ execFileError: { command: "dpkg-deb", error: missingDpkg } }).tools,
        }),
      /spawnSync dpkg-deb ENOENT/,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("verifyBundles rejects a wrong StartupWMClass, icon and MIME list in deb and AppImage packages", () => {
  const root = fakeLinuxBundleRoot();
  try {
    const badDesktop = desktop({ StartupWMClass: "Other", Icon: "Other", MimeType: "application/pdf;" });
    const { tools } = fakeLinuxTools({ desktopText: badDesktop });
    const problems = verifyBundles("linux-x64", root, { expectedVersion: TEST_LINUX_VERSION, tools });
    for (const packageName of ["ConsorsOffice_0.3.0_amd64.deb", "ConsorsOffice_0.3.0_amd64.AppImage"]) {
      const packageProblems = problems.filter((problem) => problem.startsWith(`${packageName}: `)).join("\n");
      assert.match(packageProblems, /StartupWMClass must be ConsorsOffice/, packageName);
      assert.match(packageProblems, /Icon must be ConsorsOffice/, packageName);
      assert.match(packageProblems, /MimeType must list application\/x-hwp/, packageName);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("verifyBundles fails when a Linux artifact type is missing or has more than one match", () => {
  const root = fakeLinuxBundleRoot();
  try {
    const { tools } = fakeLinuxTools();
    for (const [dir, extension] of [
      ["appimage", ".AppImage"],
      ["deb", ".deb"],
      ["rpm", ".rpm"],
    ]) {
      const folder = path.join(root, "target/release/bundle", dir);
      const [name] = fs.readdirSync(folder);
      const file = path.join(folder, name);
      const backup = path.join(root, `${dir}-backup`);
      fs.renameSync(file, backup);
      assert.throws(
        () => verifyBundles("linux-x64", root, { expectedVersion: TEST_LINUX_VERSION, tools }),
        new RegExp(`expected exactly one \\${extension} .* found 0`),
        `${dir}: zero packages must fail`,
      );
      fs.renameSync(backup, file);
      fs.copyFileSync(file, path.join(folder, `duplicate${extension}`));
      assert.throws(
        () => verifyBundles("linux-x64", root, { expectedVersion: TEST_LINUX_VERSION, tools }),
        new RegExp(`expected exactly one \\${extension} .* found 2 \\(`),
        `${dir}: two packages must fail`,
      );
      fs.rmSync(path.join(folder, `duplicate${extension}`));
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Linux CI and release jobs hard-fail artifact verification without swallowed failures", () => {
  const repo = new URL("../", import.meta.url);
  const read = (rel) => fs.readFileSync(new URL(rel, repo), "utf8");
  const jobNamed = (workflow, name) => {
    const start = workflow.indexOf(`\n  ${name}:\n`);
    assert.ok(start >= 0, `job ${name} exists`);
    const rest = workflow.slice(start + 1);
    const next = rest.slice(1).search(/\n  [a-z][\w-]*:\n/);
    return next < 0 ? rest : rest.slice(0, next + 1);
  };
  const ci = read(".github/workflows/ci-full.yml");
  const release = read(".github/workflows/release.yml");
  const verifyLinux = jobNamed(ci, "verify-linux");
  const releaseLinux = jobNamed(release, "build-linux-release");
  assert.match(verifyLinux, /node scripts\/verify-linux-bundles\.mjs linux-x64/);
  assert.match(releaseLinux, /node scripts\/verify-linux-bundles\.mjs "\$PLATFORM" --signed --version "\$VERSION"/);
  for (const [label, job] of [
    ["verify-linux", verifyLinux],
    ["build-linux-release", releaseLinux],
  ]) {
    assert.doesNotMatch(job, /continue-on-error:/, `${label} must not swallow verification failures`);
    assert.doesNotMatch(job, /verify-linux-bundles\.mjs[^\n]*\|\|\s*true/, `${label} must not ignore verifier exit status`);
  }
});

test("signed bundle verification requires a non-empty .sig next to every package before release staging", () => {
  const root = fakeLinuxBundleRoot();
  try {
    const { tools } = fakeLinuxTools();
    const bundles = [
      "target/release/bundle/appimage/ConsorsOffice_0.3.0_amd64.AppImage",
      "target/release/bundle/deb/ConsorsOffice_0.3.0_amd64.deb",
      "target/release/bundle/rpm/ConsorsOffice-0.3.0-1.x86_64.rpm",
    ];
    const unsigned = verifyBundles("linux-x64", root, { signed: true, expectedVersion: TEST_LINUX_VERSION, tools });
    assert.equal(unsigned.length, bundles.length);
    for (const relative of bundles) {
      const file = path.join(root, relative);
      assert.ok(
        unsigned.some((problem) => problem.startsWith(`${path.basename(file)}: ${path.basename(file)}.sig is missing or empty`)),
        path.basename(file),
      );
      fs.writeFileSync(`${file}.sig`, "c2ln");
    }
    assert.deepEqual(verifyBundles("linux-x64", root, { signed: true, expectedVersion: TEST_LINUX_VERSION, tools }), []);

    const deb = path.join(root, bundles[1]);
    fs.writeFileSync(`${deb}.sig`, "");
    const empty = verifyBundles("linux-x64", root, { signed: true, expectedVersion: TEST_LINUX_VERSION, tools });
    assert.equal(empty.length, 1);
    assert.match(empty[0], /ConsorsOffice_0\.3\.0_amd64\.deb\.sig is missing or empty/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("release Linux verifies signed packages before staging and CI verify-linux stays on an unsigned build", () => {
  const read = (rel) => fs.readFileSync(new URL(rel, new URL("../", import.meta.url)), "utf8");
  const jobNamed = (workflow, name) => {
    const start = workflow.indexOf(`\n  ${name}:\n`);
    assert.ok(start >= 0, `job ${name} exists`);
    const rest = workflow.slice(start + 1);
    const next = rest.slice(1).search(/\n  [a-z][\w-]*:\n/);
    return next < 0 ? rest : rest.slice(0, next + 1);
  };
  const releaseLinux = jobNamed(read(".github/workflows/release.yml"), "build-linux-release");
  const verifyLinux = jobNamed(read(".github/workflows/ci-full.yml"), "verify-linux");
  assert.match(releaseLinux, /TAURI_SIGNING_PRIVATE_KEY: \$\{\{ secrets\.TAURI_SIGNING_PRIVATE_KEY \}\}/);
  const order = [
    'tauri.js" build --ci --bundles "$BUNDLES" --config',
    'verify-linux-bundles.mjs "$PLATFORM" --signed --version "$VERSION"',
    'release-assets.mjs stage "$PLATFORM" dist',
    'release-assets.mjs verify-platform "$PLATFORM" dist "$VERSION"',
    "name: release-${{ matrix.platform }}",
  ].map((needle) => releaseLinux.indexOf(needle));
  for (const [index, position] of order.entries()) {
    assert.ok(position >= 0, `release Linux step ${index} is present`);
    if (index > 0) assert.ok(position > order[index - 1], `release Linux step ${index} follows step ${index - 1}`);
  }
  assert.doesNotMatch(verifyLinux, /--signed/, "CI build has no signing key and stays on unsigned verification");
  assert.doesNotMatch(verifyLinux, /TAURI_SIGNING_PRIVATE_KEY/);
});
