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
  LINUX_RPM_DEPENDS,
  LINUX_STARTUP_WM_CLASS,
  PDF_FONT_FILES,
  REQUIRED_MIME_TYPES,
} from "./desktop-file-associations.mjs";
import {
  checkDebControl,
  checkDesktopEntry,
  checkPayload,
  checkRpmDesktopMatchesDeb,
  checkRpmPackage,
  desktopValidationProblems,
  lddProblems,
  parseControl,
  parseDpkgContents,
  parseRpmDump,
  signatureProblems,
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
});

test("the payload must hold the binary, desktop file, icons, third-party notices and the PDF export font's license", () => {
  const fonts = PDF_FONT_FILES.map((font) => `./usr/lib/ConsorsOffice/${font}`);
  const good = [
    "./usr/bin/ConsorsOffice",
    "./usr/lib/ConsorsOffice/THIRD_PARTY_NOTICES.md",
    "./usr/share/applications/ConsorsOffice.desktop",
    "./usr/share/icons/hicolor/32x32/apps/ConsorsOffice.png",
    ...fonts,
  ];
  assert.deepEqual(checkPayload(good), []);
  const problems = checkPayload(["./usr/bin/ConsorsOffice"]).join("\n");
  assert.match(problems, /THIRD_PARTY_NOTICES\.md/);
  assert.match(problems, /\.desktop/);
  assert.match(problems, /usr\/share\/icons\/hicolor/);
  assert.match(problems, /pdf-fonts\/NotoSansKR-OFL\.txt/);
  assert.match(checkPayload(good.slice(0, 4)).join("\n"), /pdf-fonts\/NotoSansKR-OFL\.txt/);
  assert.match(checkPayload(good.filter((file) => !file.includes("/icons/"))).join("\n"), /usr\/share\/icons\/hicolor/);
});

test("a Linux package carrying the removed PDF font TTF copy is rejected", () => {
  const good = [
    "./usr/bin/ConsorsOffice",
    "./usr/lib/ConsorsOffice/THIRD_PARTY_NOTICES.md",
    "./usr/share/applications/ConsorsOffice.desktop",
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
  assert.match(verifyLinux, /APPIMAGE_EXTRACT_AND_RUN=1[\s\S]*?"\$APPIMAGE" --smoke/);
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

test("desktop-file-validate failures and a missing tool are reported as problems", () => {
  assert.deepEqual(desktopValidationProblems({ status: 0, stdout: "", stderr: "" }), []);
  const failed = desktopValidationProblems({ status: 1, stdout: "", stderr: "ConsorsOffice.desktop: error: value missing\n" }).join("\n");
  assert.match(failed, /desktop-file-validate: .*value missing/);
  assert.match(desktopValidationProblems({ status: 1, stdout: "", stderr: "" }).join("\n"), /exited with status 1/);
  assert.match(desktopValidationProblems({ error: new Error("spawnSync desktop-file-validate ENOENT") }).join("\n"), /could not run/);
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
const dump = (digest) =>
  `/usr/bin/ConsorsOffice 100 1700000000 ${"0".repeat(64)} 0100755 root root 0 0 0 X\n` +
  `/usr/share/applications/ConsorsOffice.desktop 300 1700000000 ${digest} 0100644 root root 0 0 0 X\n` +
  "/usr/share 0 1700000000 0000000000000000000000000000000000000000000000000000000000000000 040755 root root 0 0 0 X\n";

test("rpm --dump lines give the path and the file digest", () => {
  const entries = parseRpmDump(dump("ab".repeat(32)));
  assert.deepEqual(entries.map((e) => e.path), ["/usr/bin/ConsorsOffice", "/usr/share/applications/ConsorsOffice.desktop", "/usr/share"]);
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
