import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import test from "node:test";
import {
  checkDesktopBundleConfig,
  checkLinuxDesktopMetadata,
  checkMacInfoPlist,
  inferredContentTypes,
  LINUX_DEB_DEPENDS,
  LINUX_DESKTOP_TEMPLATE,
  LINUX_ICON_NAME,
  LINUX_METAINFO_DESTINATION,
  LINUX_METAINFO_FILE,
  LINUX_METAINFO_ID,
  LINUX_METAINFO_SOURCE,
  LINUX_RPM_DEPENDS,
  LINUX_RPM_POST_REMOVE_SCRIPT,
  LINUX_STARTUP_WM_CLASS,
  LICENSE_FILES,
  MACOS_MIN_SYSTEM_VERSION,
  NOTICES_FILE,
  PDF_FONT_FILES,
  REQUIRED_ASSOCIATIONS,
  REQUIRED_MIME_TYPES,
  REQUIRED_UTIS,
  bundledContentTypes,
} from "./desktop-file-associations.mjs";

const confUrl = new URL("../crates/consorsoffice-desktop/tauri.conf.json", import.meta.url);
const desktopDir = new URL("../crates/consorsoffice-desktop/", import.meta.url);
const load = () => JSON.parse(fs.readFileSync(confUrl, "utf8"));
const repoFile = (rel) => new URL(`../${rel}`, import.meta.url);
const readRepo = (rel) => fs.readFileSync(repoFile(rel), "utf8");
const byCodeUnits = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** The plist tauri-utils 2.10.2 writes for `bundle.fileAssociations` and the minimum macOS version. */
function bundledPlist(conf) {
  const associations = conf.bundle.fileAssociations;
  const exported = associations
    .filter((assoc) => assoc.exportedType)
    .map((assoc) => ({
      UTTypeIdentifier: assoc.exportedType.identifier,
      ...(assoc.description !== undefined ? { UTTypeDescription: assoc.description } : {}),
      ...(assoc.exportedType.conformsTo !== undefined ? { UTTypeConformsTo: assoc.exportedType.conformsTo } : {}),
      UTTypeTagSpecification: {
        "public.filename-extension": assoc.ext,
        ...(assoc.mimeType !== undefined ? { "public.mime-type": assoc.mimeType } : {}),
      },
    }));
  const documentTypes = associations.map((assoc) => {
    const contentTypes = inferredContentTypes(assoc);
    return {
      ...(assoc.ext.length > 0 ? { CFBundleTypeExtensions: assoc.ext } : {}),
      ...(contentTypes.length > 0 ? { LSItemContentTypes: contentTypes } : {}),
      CFBundleTypeName: assoc.name ?? assoc.ext[0] ?? "",
      CFBundleTypeRole: assoc.role ?? "Editor",
      LSHandlerRank: assoc.rank ?? "Default",
    };
  });
  return {
    LSMinimumSystemVersion: conf.bundle.macOS.minimumSystemVersion,
    ...(exported.length > 0 ? { UTExportedTypeDeclarations: exported } : {}),
    ...(documentTypes.length > 0 ? { CFBundleDocumentTypes: documentTypes } : {}),
  };
}

test("the committed desktop bundle config satisfies the macOS, Windows and Linux contract", () => {
  assert.deepEqual(checkDesktopBundleConfig(load()), []);
});

test("every required extension is registered under its role", () => {
  const registered = new Map();
  for (const a of load().bundle.fileAssociations) for (const e of a.ext) registered.set(e, a.role);
  for (const [ext, role] of REQUIRED_ASSOCIATIONS) assert.equal(registered.get(ext), role, ext);
});

test("every required extension declares its Linux MIME type", () => {
  const mimeTypes = new Map();
  for (const a of load().bundle.fileAssociations) for (const e of a.ext) mimeTypes.set(e, a.mimeType);
  assert.deepEqual(Object.fromEntries(mimeTypes), Object.fromEntries(REQUIRED_MIME_TYPES));
});

test("the HWP formats declare the exported UTI of this app and the one other software declares", () => {
  const associations = load().bundle.fileAssociations;
  for (const [ext, uti] of REQUIRED_UTIS) {
    const assoc = associations.find((a) => a.ext.includes(ext));
    assert.deepEqual(assoc.contentTypes, [uti.exported], ext);
    const other = associations.find((a) => a.name === uti.externalName);
    assert.deepEqual(other.contentTypes, [uti.external], ext);
    assert.deepEqual(other.ext, [], "the other UTI rides on an association of its own, without an extension");
    assert.equal(other.rank, "Alternate", ext);
    assert.deepEqual(assoc.exportedType, { identifier: uti.exported, conformsTo: uti.conformsTo }, ext);
    assert.equal(assoc.rank, "Alternate", ext);
  }
});

test("the bundler result lists every UTI the Quick Look extensions support", () => {
  // An association with an exported type contributes only that type, so listing a second UTI on it is lost.
  const merged = { ext: ["hwp"], contentTypes: ["a.b", "c.d"], exportedType: { identifier: "a.b" } };
  assert.deepEqual(bundledContentTypes(merged), ["a.b"]);
  const bundled = load().bundle.fileAssociations.flatMap(bundledContentTypes);
  for (const uti of REQUIRED_UTIS.values()) {
    assert.ok(bundled.includes(uti.exported) && bundled.includes(uti.external), uti.exported);
  }
});

test("a missing or mismatched UTI declaration is reported", () => {
  const conf = load();
  const hwp = conf.bundle.fileAssociations.find((a) => a.ext.includes("hwp"));
  const hwpx = conf.bundle.fileAssociations.find((a) => a.ext.includes("hwpx"));
  hwp.contentTypes = [];
  conf.bundle.fileAssociations = conf.bundle.fileAssociations.filter((a) => a.name !== REQUIRED_UTIS.get("hwpx").externalName);
  hwpx.exportedType.conformsTo = ["public.data"];
  const problems = checkDesktopBundleConfig(conf).join("\n");
  assert.match(problems, /'\.hwp' must list contentTypes 'com\.aquilaxk\.consorsoffice\.hwp'/);
  assert.match(problems, new RegExp(`'${REQUIRED_UTIS.get("hwpx").externalName}' must list only contentTypes`));
  assert.match(problems, /'com\.aquilaxk\.consorsoffice\.hwpx' must conform to public\.data, public\.zip-archive/);
  delete hwp.exportedType;
  assert.match(checkDesktopBundleConfig(conf).join("\n"), /'\.hwp' must export the type/);
});

test("a missing extension, a wrong role or a pushy handler rank is reported", () => {
  const conf = load();
  conf.bundle.fileAssociations = conf.bundle.fileAssociations.filter((a) => !a.ext.includes("hwpx"));
  conf.bundle.fileAssociations.find((a) => a.ext.includes("pdf")).role = "Editor";
  conf.bundle.fileAssociations.find((a) => a.ext.includes("docx")).rank = "Owner";
  const problems = checkDesktopBundleConfig(conf).join("\n");
  assert.match(problems, /'\.hwpx' is missing/);
  assert.match(problems, /'\.pdf' must use role Viewer/);
  assert.match(problems, /rank Alternate/);
});

test("macOS bundle settings are required and a committed signing identity is rejected", () => {
  const conf = load();
  delete conf.bundle.macOS.minimumSystemVersion;
  conf.bundle.macOS.signingIdentity = "Developer ID Application: Someone";
  conf.bundle.targets = ["nsis"];
  conf.bundle.icon = conf.bundle.icon.filter((i) => !i.endsWith(".icns"));
  const problems = checkDesktopBundleConfig(conf).join("\n");
  assert.match(problems, /minimumSystemVersion/);
  assert.match(problems, /signingIdentity must not be committed/);
  assert.match(problems, /targets must include 'app'/);
  assert.match(problems, /icon.icns/);

  const wrongVersion = load();
  wrongVersion.bundle.macOS.minimumSystemVersion = "12.0";
  assert.match(checkDesktopBundleConfig(wrongVersion).join("\n"), /minimumSystemVersion must be "11\.0"/);
});

test("Linux packages must declare the WebKitGTK runtime libraries and the bundle targets", () => {
  const conf = load();
  assert.deepEqual(conf.bundle.linux.deb.depends, LINUX_DEB_DEPENDS);
  assert.deepEqual(conf.bundle.linux.rpm.depends, LINUX_RPM_DEPENDS);
  conf.bundle.linux.deb.depends = ["libgtk-3-0"];
  delete conf.bundle.linux.deb.desktopTemplate;
  delete conf.bundle.linux.rpm;
  conf.bundle.targets = ["nsis", "app", "dmg"];
  const problems = checkDesktopBundleConfig(conf).join("\n");
  assert.match(problems, /bundle\.linux\.deb\.depends must list 'libwebkit2gtk-4\.1-0'/);
  assert.match(problems, /bundle\.linux\.rpm\.depends must list 'libxdo\.so\.3\(\)\(64bit\)'/);
  assert.match(problems, /targets must include 'appimage'/);
  assert.match(problems, /bundle\.linux\.deb\.desktopTemplate must be '\.\/linux\/consorsoffice\.desktop'/);
  assert.match(problems, /bundle\.linux\.rpm\.desktopTemplate must be/);
  assert.match(problems, /bundle\.linux\.rpm\.postRemoveScript must be '\.\/linux\/rpm-post-remove\.sh'/);
  assert.equal(load().bundle.linux.rpm.desktopTemplate, LINUX_DESKTOP_TEMPLATE);
  assert.equal(load().bundle.linux.rpm.postRemoveScript, LINUX_RPM_POST_REMOVE_SCRIPT);
});

test("the RPM postRemoveScript safely prunes every nested resource directory only on complete removal", () => {
  const conf = load();
  const relScript = conf.bundle.linux.rpm.postRemoveScript;
  assert.equal(relScript, LINUX_RPM_POST_REMOVE_SCRIPT);
  const script = readRepo(`crates/consorsoffice-desktop/${relScript.replace(/^\.\//, "")}`);
  assert.ok(!script.includes("\r"), "rpm-post-remove.sh must use LF line endings");
  assert.match(script, /^#!\/bin\/sh\nset -eu\n/);
  assert.match(script, /if \[ "\$\{1:-\}" = "0" \]/, "must guard cleanup to full erasure ($1 == 0), never upgrades");
  assert.doesNotMatch(script, /\brm\s+/, "must use rmdir rather than rm so non-empty user data is never deleted");
  const resourceDir = `/usr/lib/${conf.productName}`;
  const nestedDirs = new Set();
  for (const installed of Object.values(conf.bundle.resources)) {
    const parts = installed.split("/").slice(0, -1);
    for (let i = 1; i <= parts.length; i += 1) {
      nestedDirs.add(`${resourceDir}/${parts.slice(0, i).join("/")}`);
    }
  }
  assert.ok(nestedDirs.has(`${resourceDir}/pdf-fonts`), "pdf-fonts is a nested resource directory");
  for (const dir of nestedDirs) {
    assert.ok(script.includes(`rmdir ${dir}`), `rpm-post-remove.sh must prune ${dir}`);
  }
  assert.ok(script.includes(`rmdir ${resourceDir}`), `rpm-post-remove.sh must prune ${resourceDir}`);
  const nestedIdx = script.indexOf(`rmdir ${resourceDir}/pdf-fonts`);
  const parentIdx = script.indexOf(`rmdir ${resourceDir}\n`) !== -1
    ? script.indexOf(`rmdir ${resourceDir}\n`)
    : script.indexOf(`rmdir ${resourceDir} `);
  assert.ok(nestedIdx >= 0 && parentIdx > nestedIdx, "nested resource directory must be pruned before its parent");
});

test("Linux bundles ship the AppStream metainfo in deb, rpm and AppImage and keep the app identity", () => {
  const conf = load();
  assert.equal(conf.identifier, LINUX_METAINFO_ID);
  assert.equal(conf.mainBinaryName, LINUX_STARTUP_WM_CLASS);
  assert.equal(conf.mainBinaryName, LINUX_ICON_NAME);
  assert.equal(LINUX_METAINFO_DESTINATION, `/usr/share/metainfo/${LINUX_METAINFO_FILE}`);
  for (const kind of ["deb", "rpm", "appimage"]) {
    assert.equal(conf.bundle.linux[kind].files[LINUX_METAINFO_DESTINATION], LINUX_METAINFO_SOURCE, kind);
  }
  for (const icon of ["icons/32x32.png", "icons/128x128.png", "icons/128x128@2x.png"]) {
    assert.ok(conf.bundle.icon.includes(icon), icon);
    assert.ok(fs.existsSync(repoFile(`crates/consorsoffice-desktop/${icon}`)), icon);
  }
  assert.ok(fs.existsSync(repoFile(`crates/consorsoffice-desktop/${LINUX_METAINFO_SOURCE.replace(/^\.\//, "")}`)));

  const broken = load();
  delete broken.bundle.linux.deb.files;
  broken.bundle.linux.rpm.files[LINUX_METAINFO_DESTINATION] = "./linux/other.metainfo.xml";
  delete broken.bundle.linux.appimage;
  broken.bundle.icon = broken.bundle.icon.filter((icon) => icon !== "icons/32x32.png");
  broken.identifier = "com.example.other";
  broken.mainBinaryName = "Other";
  const problems = checkDesktopBundleConfig(broken).join("\n");
  assert.match(problems, /bundle\.linux\.deb\.files must map '\/usr\/share\/metainfo\/com\.aquilaxk\.consorsoffice\.metainfo\.xml'/);
  assert.match(problems, /bundle\.linux\.rpm\.files must map/);
  assert.match(problems, /bundle\.linux\.appimage\.files must map/);
  assert.match(problems, /bundle\.icon must list 'icons\/32x32\.png'/);
  assert.match(problems, /identifier must be 'com\.aquilaxk\.consorsoffice'/);
  assert.match(problems, /mainBinaryName must be 'ConsorsOffice'/);
});

test("the Linux desktop template and AppStream metainfo match the real identity, icon, MIME types and file associations", () => {
  const conf = load();
  const template = readRepo(`crates/consorsoffice-desktop/${LINUX_DESKTOP_TEMPLATE.replace(/^\.\//, "")}`);
  const metainfo = readRepo(`crates/consorsoffice-desktop/linux/${LINUX_METAINFO_FILE}`);
  assert.deepEqual(checkLinuxDesktopMetadata(conf, template, metainfo), []);
  assert.match(metainfo, /<component type="desktop-application">/);
  assert.match(metainfo, /<launchable type="desktop-id">ConsorsOffice\.desktop<\/launchable>/);

  const wrongId = metainfo.replace(`<id>${conf.identifier}</id>`, "<id>com.example.other</id>");
  assert.match(checkLinuxDesktopMetadata(conf, template, wrongId).join("\n"), /AppStream metainfo id is "com\.example\.other"/);
  const wrongLaunchable = metainfo.replace("ConsorsOffice.desktop", "Other.desktop");
  assert.match(checkLinuxDesktopMetadata(conf, template, wrongLaunchable).join("\n"), /AppStream launchable is "Other\.desktop"/);
  const wrongLicense = metainfo.replace("CC0-1.0", "GPL-3.0-only");
  assert.match(checkLinuxDesktopMetadata(conf, template, wrongLicense).join("\n"), /metadata_license must be CC0-1\.0/);
  const missingHomepage = metainfo.replace(/\s*<url type="homepage">[^<]+<\/url>/, "");
  assert.match(checkLinuxDesktopMetadata(conf, template, missingHomepage).join("\n"), /https homepage url/);

  const hardcodedWmClass = template.replace("StartupWMClass={{exec}}", "StartupWMClass=Other");
  assert.match(checkLinuxDesktopMetadata(conf, hardcodedWmClass, metainfo).join("\n"), /must contain 'StartupWMClass=\{\{exec\}\}'/);
  const hardcodedIcon = template.replace("Icon={{icon}}", "Icon=Other");
  assert.match(checkLinuxDesktopMetadata(conf, hardcodedIcon, metainfo).join("\n"), /must contain 'Icon=\{\{icon\}\}'/);
  const wrongMime = template.replace("application/pdf;", "");
  assert.match(checkLinuxDesktopMetadata(conf, wrongMime, metainfo).join("\n"), /MimeType list is \[/);
  const extraMime = template.replace("MimeType=", "MimeType=text/plain;");
  assert.match(checkLinuxDesktopMetadata(conf, extraMime, metainfo).join("\n"), /MimeType list is \[.*text\/plain/s);
});

test("a missing MIME type on a file association is reported", () => {
  const conf = load();
  delete conf.bundle.fileAssociations.find((a) => a.ext.includes("docx")).mimeType;
  conf.bundle.fileAssociations.find((a) => a.ext.includes("pdf")).mimeType = "text/plain";
  const problems = checkDesktopBundleConfig(conf).join("\n");
  assert.match(problems, /'\.docx' must declare mimeType application\/vnd\.openxmlformats-officedocument\.wordprocessingml\.document/);
  assert.match(problems, /'\.pdf' must declare mimeType application\/pdf/);
});

test("the PDF export font's license must be shipped as a bundle resource, and no second copy of the font", () => {
  const conf = load();
  for (const installed of PDF_FONT_FILES) {
    assert.ok(Object.values(conf.bundle.resources).includes(installed), installed);
  }
  assert.deepEqual(
    Object.values(conf.bundle.resources).filter((installed) => /\.(ttf|otf|woff2?)$/i.test(installed)),
    [],
    "the face comes from the editor's woff2 (PD-397)",
  );
  const key = Object.keys(conf.bundle.resources).find((source) => source.endsWith("NotoSansKR-OFL.txt"));
  delete conf.bundle.resources[key];
  assert.match(checkDesktopBundleConfig(conf).join("\n"), /bundle\.resources must ship 'pdf-fonts\/NotoSansKR-OFL\.txt'/);
});

test("the PDF export face travels from the tracked editor woff2 to the embedded asset and the smoke PDF check", () => {
  const manifest = JSON.parse(readRepo("assets/fonts/fonts.json"));
  const face = manifest.fonts.find((font) => font.file === "NotoSansKR-Regular.woff2");
  assert.ok(face, "assets/fonts/fonts.json lists NotoSansKR-Regular.woff2");
  assert.equal(face.family, "Noto Sans KR");
  assert.equal(face.style, "Regular");
  assert.equal(face.license, "OFL-1.1");
  assert.equal(face.licenseFile, "licenses/NotoSansKR-OFL.txt");
  const woff2 = fs.readFileSync(repoFile("assets/fonts/NotoSansKR-Regular.woff2"));
  assert.equal(woff2.length, face.bytes);
  assert.equal(crypto.createHash("sha256").update(woff2).digest("hex"), face.sha256);

  // The editor build emits every assets/fonts/*.woff2 under fonts/ in the Tauri frontendDist.
  const vite = readRepo("apps/hwp-studio/vite.config.ts");
  assert.match(vite, /const fontsDir = resolve\(repoRoot, 'assets\/fonts'\)/);
  assert.match(vite, /for \(const name of listFiles\(fontsDir, '\.woff2'\)\)\s*\{?\s*emit\(this, `fonts\/\$\{name\}`, resolve\(fontsDir, name\)\);/);
  const conf = load();
  assert.equal(conf.build.frontendDist, "../consorsoffice-app/ui");
  assert.equal(conf.bundle.resources[`../../assets/fonts/${face.licenseFile}`], "pdf-fonts/NotoSansKR-OFL.txt");

  const faceSource = readRepo("crates/consorsoffice-desktop/src/pdf_font_face.rs");
  const asset = /pub const FACE_ASSET: &str = "([^"]+)";/.exec(faceSource);
  assert.ok(asset, "pdf_font_face.rs declares FACE_ASSET");
  assert.equal(asset[1], "hwp-studio/fonts/NotoSansKR-Regular.woff2");
  // `AssetKey` prefixes the root slash (tauri-utils assets.rs); release.yml greps the binary for "/<key>".
  const embeddedKey = `/${asset[1]}`;

  const main = readRepo("crates/consorsoffice-desktop/src/main.rs");
  assert.match(main, /tauri::utils::assets::AssetKey::from\(pdf_font_face::FACE_ASSET\)/);
  assert.match(main, /\.assets\(\)\s*\.get\(&key\)/);
  assert.match(main, /\.and_then\(\|woff2\| pdf_font_face::register\(&woff2\)\)/);
  assert.match(main, /register_bundled_pdf_face\(&context\);/);

  const job = readRepo("crates/consorsoffice-desktop/src/pdf_job.rs");
  assert.match(job, /ExportTarget::Check \{\s*bundled_font: crate::pdf_font_face::has_face\(&fonts\),\s*\}/);
  assert.match(job, /smoke_steps::verify_pdf\(pages, self\.has_text, &pdf, bundled_font\)/);
  const smoke = readRepo("crates/consorsoffice-desktop/src/smoke_steps.rs");
  assert.match(smoke, /if !bundled_font \{\s*return Err\(/);
  assert.match(smoke, /pdf_export::verify_exported_pdf\(pdf, pages, has_text\)/);

  assert.match(readRepo("crates/consorsoffice-app/ui/app.js"), /pdf: \(\) => hwpSession\.smokePdf\(\)/);
  const session = readRepo("crates/consorsoffice-app/ui/hwp-session.js");
  assert.match(session, /const SMOKE_PDF_NAME = "smoke\.pdf";/);
  assert.match(session, /async function smokePdf\(\)[\s\S]*?result\?\.status !== "saved" \|\| result\.name !== SMOKE_PDF_NAME/);

  const release = readRepo(".github/workflows/release.yml");
  assert.ok(release.includes(`grep -aqF "${embeddedKey}"`), "release.yml greps the embedded asset key");
  assert.equal(release.split(`grep -aqF "${embeddedKey}"`).length - 1, 3, "macOS, Windows and Linux release binaries are all checked");
});

test("the third-party notice file must be shipped as a bundle resource", () => {
  const conf = load();
  assert.equal(conf.bundle.resources[`../../${NOTICES_FILE}`], NOTICES_FILE);
  delete conf.bundle.resources;
  assert.match(checkDesktopBundleConfig(conf).join("\n"), /bundle\.resources must ship 'THIRD_PARTY_NOTICES\.md'/);
});

test("the license and NOTICE files must be shipped as bundle resources", () => {
  for (const file of LICENSE_FILES) {
    const conf = load();
    assert.equal(conf.bundle.resources[`../../${file}`], file);
    delete conf.bundle.resources[`../../${file}`];
    assert.match(checkDesktopBundleConfig(conf).join("\n"), new RegExp(`bundle\\.resources must ship '${file}'`));
  }
});

test("hwt, hwtx, dotx, ppsx and pages are registered as Editor with Alternate rank and standard MIME types (PD-336)", () => {
  const expected = [
    ["hwt", "Editor", "application/x-hwt"],
    ["hwtx", "Editor", "application/x-hwtx"],
    ["dotx", "Editor", "application/vnd.openxmlformats-officedocument.wordprocessingml.template"],
    ["ppsx", "Editor", "application/vnd.openxmlformats-officedocument.presentationml.slideshow"],
    ["pages", "Editor", "application/x-iwork-pages-sffpages"],
  ];
  const conf = load();
  assert.equal(MACOS_MIN_SYSTEM_VERSION, "11.0");
  assert.equal(conf.bundle.macOS.minimumSystemVersion, MACOS_MIN_SYSTEM_VERSION);
  for (const [ext, role, mimeType] of expected) {
    assert.equal(REQUIRED_ASSOCIATIONS.get(ext), role, `REQUIRED_ASSOCIATIONS.${ext}`);
    assert.equal(REQUIRED_MIME_TYPES.get(ext), mimeType, `REQUIRED_MIME_TYPES.${ext}`);
    const assoc = conf.bundle.fileAssociations.find((a) => Array.isArray(a.ext) && a.ext.includes(ext));
    assert.ok(assoc, `tauri.conf.json fileAssociations must include .${ext}`);
    assert.equal(assoc.role, role, ext);
    assert.equal(assoc.rank, "Alternate", ext);
    assert.equal(assoc.mimeType, mimeType, ext);
    assert.equal(checkDesktopBundleConfig(conf).length, 0);

    const missing = load();
    missing.bundle.fileAssociations = missing.bundle.fileAssociations.filter((a) => !a.ext.includes(ext));
    assert.match(checkDesktopBundleConfig(missing).join("\n"), new RegExp(`'\\.${ext}' is missing`));

    const badMime = load();
    badMime.bundle.fileAssociations.find((a) => a.ext.includes(ext)).mimeType = "application/octet-stream";
    assert.match(checkDesktopBundleConfig(badMime).join("\n"), new RegExp(`'\\.${ext}' must declare mimeType`));
  }
});

test("the generated macOS Info.plist registers all seven formats the old CI list skipped (PD-661)", () => {
  const conf = load();
  const plist = bundledPlist(conf);
  assert.deepEqual(checkMacInfoPlist(plist, conf), []);
  const seven = ["pages", "hwt", "hwtx", "dotx", "ppsx", "eobase", "eoboard"];
  for (const ext of seven) {
    const assoc = conf.bundle.fileAssociations.find((a) => Array.isArray(a.ext) && a.ext.includes(ext));
    assert.ok(assoc, `.${ext} is in bundle.fileAssociations`);
    const doc = plist.CFBundleDocumentTypes.find((type) => type.CFBundleTypeName === assoc.name);
    assert.ok(doc, `.${ext} has a CFBundleDocumentTypes entry in Info.plist`);
    assert.deepEqual(doc.CFBundleTypeExtensions, [ext], `.${ext} is registered by extension`);
    assert.equal(doc.CFBundleTypeRole, "Editor", `.${ext} is an Editor type`);
    assert.equal(doc.LSHandlerRank, "Alternate", `.${ext} never takes over the default handler`);
    assert.equal(doc.CFBundleTypeName, assoc.name, `.${ext} keeps its document type name`);
    assert.deepEqual(doc.LSItemContentTypes ?? [], inferredContentTypes(assoc), `.${ext} declares the same UTI list the config derives`);
    assert.equal(plist.LSMinimumSystemVersion, "11.0");
  }
  for (const ext of seven) {
    const missing = structuredClone(plist);
    const assoc = conf.bundle.fileAssociations.find((a) => Array.isArray(a.ext) && a.ext.includes(ext));
    missing.CFBundleDocumentTypes = missing.CFBundleDocumentTypes.filter((type) => type.CFBundleTypeName !== assoc.name);
    const problems = checkMacInfoPlist(missing, conf).join("\n");
    assert.match(problems, new RegExp(`CFBundleDocumentTypes is missing '${assoc.name}' for \\.${ext}`), ext);
    assert.match(problems, /CFBundleDocumentTypes has 17 entries, expected 18/, ext);
  }
});

test("the macOS Info.plist check reports wrong extensions, roles, ranks, UTIs, exported types and system version", () => {
  const conf = load();
  const base = bundledPlist(conf);
  const doc = (plist, name) => plist.CFBundleDocumentTypes.find((type) => type.CFBundleTypeName === name);

  const wrongExt = structuredClone(base);
  doc(wrongExt, "ConsorsOffice.Pages").CFBundleTypeExtensions = ["page"];
  assert.match(checkMacInfoPlist(wrongExt, conf).join("\n"), /'ConsorsOffice\.Pages': CFBundleTypeExtensions is \["page"\], expected \["pages"\]/);

  const wrongRole = structuredClone(base);
  doc(wrongRole, "ConsorsOffice.Hwt").CFBundleTypeRole = "Viewer";
  assert.match(checkMacInfoPlist(wrongRole, conf).join("\n"), /'ConsorsOffice\.Hwt': CFBundleTypeRole is "Viewer", expected "Editor"/);

  const wrongRank = structuredClone(base);
  doc(wrongRank, "ConsorsOffice.Hwtx").LSHandlerRank = "Owner";
  assert.match(checkMacInfoPlist(wrongRank, conf).join("\n"), /'ConsorsOffice\.Hwtx': LSHandlerRank is "Owner", expected "Alternate"/);

  const wrongUti = structuredClone(base);
  doc(wrongUti, "ConsorsOffice.Hwp").LSItemContentTypes = ["com.example.hwp"];
  assert.match(checkMacInfoPlist(wrongUti, conf).join("\n"), /'ConsorsOffice\.Hwp': LSItemContentTypes is \[.*\], expected \[.*consorsoffice\.hwp/);

  const extraUti = structuredClone(base);
  doc(extraUti, "ConsorsOffice.Base").LSItemContentTypes = ["com.example.base"];
  assert.match(checkMacInfoPlist(extraUti, conf).join("\n"), /'ConsorsOffice\.Base': LSItemContentTypes is \["com\.example\.base"\], expected \[\]/);

  const missingExport = structuredClone(base);
  missingExport.UTExportedTypeDeclarations = missingExport.UTExportedTypeDeclarations.filter((type) => type.UTTypeIdentifier !== "com.aquilaxk.consorsoffice.hwpx");
  const missingText = checkMacInfoPlist(missingExport, conf).join("\n");
  assert.match(missingText, /UTExportedTypeDeclarations is missing 'com\.aquilaxk\.consorsoffice\.hwpx'/);
  assert.match(missingText, /UTExportedTypeDeclarations has 1 entries, expected 2/);

  const wrongExport = structuredClone(base);
  wrongExport.UTExportedTypeDeclarations[0].UTTypeConformsTo = [];
  wrongExport.UTExportedTypeDeclarations[0].UTTypeTagSpecification["public.mime-type"] = "text/plain";
  const wrongText = checkMacInfoPlist(wrongExport, conf).join("\n");
  assert.match(wrongText, /'com\.aquilaxk\.consorsoffice\.hwp': UTTypeConformsTo is \[\], expected \["public\.data"\]/);
  assert.match(wrongText, /'com\.aquilaxk\.consorsoffice\.hwp': public\.mime-type is "text\/plain", expected "application\/x-hwp"/);

  const wrongMin = structuredClone(base);
  wrongMin.LSMinimumSystemVersion = "12.0";
  assert.match(checkMacInfoPlist(wrongMin, conf).join("\n"), /LSMinimumSystemVersion is "12\.0", expected "11\.0"/);

  const duplicateName = structuredClone(base);
  duplicateName.CFBundleDocumentTypes[1].CFBundleTypeName = duplicateName.CFBundleDocumentTypes[0].CFBundleTypeName;
  assert.match(checkMacInfoPlist(duplicateName, conf).join("\n"), /missing or duplicate CFBundleTypeName/);
});

test("the desktop config and capability files are valid JSON with matching schema references, identifiers and window patterns (PD-814)", () => {
  const conf = load();
  assert.equal(conf.$schema, "https://schema.tauri.app/config/2");
  assert.equal(conf.identifier, LINUX_METAINFO_ID);
  const appInfo = readRepo("crates/consorsoffice-desktop/Info.plist");
  assert.match(appInfo, /^<\?xml version="1\.0" encoding="UTF-8"\?>/);
  assert.match(appInfo, /<plist version="1\.0">[\s\S]*<\/plist>\s*$/);

  const windowsSource = readRepo("crates/consorsoffice-desktop/src/windows.rs");
  const primaryLabel = /pub const PRIMARY_LABEL: &str = "([^"]+)";/.exec(windowsSource)?.[1];
  const labelPrefix = /pub const LABEL_PREFIX: &str = "([^"]+)";/.exec(windowsSource)?.[1];
  assert.ok(primaryLabel && labelPrefix, "windows.rs declares the primary label and dynamic window prefix");

  const capDir = new URL("capabilities/", desktopDir);
  const capFiles = fs.readdirSync(capDir).filter((name) => name.endsWith(".json")).sort(byCodeUnits);
  assert.deepEqual(capFiles, ["main-window.json"]);
  const identifiers = [];
  for (const name of capFiles) {
    const cap = JSON.parse(fs.readFileSync(new URL(name, capDir), "utf8"));
    assert.equal(cap.$schema, "../gen/schemas/desktop-schema.json", `${name}: Tauri build writes its schema there`);
    assert.equal(
      new URL(cap.$schema, new URL(name, capDir)).pathname,
      new URL("gen/schemas/desktop-schema.json", desktopDir).pathname,
      `${name}: $schema resolves to the crate's generated schema`,
    );
    assert.equal(cap.identifier, name.replace(/\.json$/, ""), `${name}: identifier matches the file name`);
    assert.equal(cap.local, true, name);
    assert.equal(cap.remote, undefined, `${name}: no remote origin may call commands`);
    assert.equal(cap.webviews, undefined, name);
    assert.deepEqual(cap.windows, [primaryLabel, `${labelPrefix}*`], `${name}: windows cover every label windows.rs creates`);
    assert.ok(Array.isArray(cap.permissions), name);
    assert.equal(new Set(cap.permissions).size, cap.permissions.length, `${name}: no duplicate permission`);
    for (const id of cap.permissions) assert.equal(typeof id, "string", `${name}: permission ${JSON.stringify(id)}`);
    identifiers.push(cap.identifier);
  }
  assert.deepEqual(conf.app.security.capabilities, identifiers, "tauri.conf attaches exactly the committed capabilities");
});

test("every committed path referenced by the desktop config exists next to the crate (PD-814)", () => {
  const conf = load();
  const fileAt = (rel, label = rel) => {
    const target = new URL(rel, desktopDir);
    assert.ok(fs.statSync(target).isFile(), `${label} must be an existing file`);
    return target;
  };

  assert.ok(fs.statSync(new URL(conf.build.frontendDist, desktopDir)).isDirectory(), "frontendDist must be an existing directory");
  assert.ok(conf.bundle.icon.length > 0);
  for (const icon of conf.bundle.icon) fileAt(icon, `bundle.icon ${icon}`);
  assert.ok(Object.keys(conf.bundle.resources).length > 0);
  for (const source of Object.keys(conf.bundle.resources)) fileAt(source, `bundle.resources source ${source}`);
  for (const kind of ["deb", "rpm"]) {
    fileAt(conf.bundle.linux[kind].desktopTemplate, `bundle.linux.${kind}.desktopTemplate`);
  }
  fileAt(conf.bundle.linux.rpm.postRemoveScript, "bundle.linux.rpm.postRemoveScript");
  for (const kind of ["deb", "rpm", "appimage"]) {
    for (const source of Object.values(conf.bundle.linux[kind].files ?? {})) {
      fileAt(source, `bundle.linux.${kind}.files source ${source}`);
    }
  }

  const manifest = readRepo("crates/consorsoffice-desktop/Cargo.toml");
  const declaredBinary = /^\[\[bin\]\]\s*\nname = "([^"]+)"\s*\npath = "([^"]+)"/m.exec(manifest);
  assert.ok(declaredBinary, "Cargo.toml declares the desktop binary");
  assert.equal(declaredBinary[1], conf.mainBinaryName);
  fileAt(declaredBinary[2], "desktop binary source");

  // bundle.macOS.files copies the Quick Look staging output built before bundling, not a tracked input;
  // test-quicklook-config.mjs locks the exact extension names, destinations and build order.
  for (const [destination, source] of Object.entries(conf.bundle.macOS.files ?? {})) {
    assert.match(destination, /^PlugIns\/ConsorsOfficeQuickLook(?:Preview|Thumbnail)\.appex$/);
    assert.match(source, /^\.\.\/\.\.\/target\/quicklook\/PlugIns\/ConsorsOfficeQuickLook(?:Preview|Thumbnail)\.appex$/);
  }
});

test("the capability grants exactly the commands build.rs declares deny-by-default (PD-814)", () => {
  const cap = JSON.parse(readRepo("crates/consorsoffice-desktop/capabilities/main-window.json"));
  const commandsSource = readRepo("crates/consorsoffice-desktop/src/app_commands.rs");
  const list = /pub const APP_COMMANDS: &\[&str\] = &\[([\s\S]*?)\];/.exec(commandsSource)?.[1];
  assert.ok(list, "app_commands.rs declares APP_COMMANDS");
  const commands = [...list.matchAll(/"([a-z_]+)"/g)].map((match) => match[1]);
  assert.equal(new Set(commands).size, commands.length, "APP_COMMANDS has no duplicates");
  const expected = commands.map((command) => `allow-${command.replaceAll("_", "-")}`).sort(byCodeUnits);
  assert.deepEqual([...cap.permissions].sort(byCodeUnits), expected);
  for (const id of cap.permissions) {
    assert.match(id, /^allow-[a-z0-9-]+$/, `${id} must be a command permission with no core, plugin or scope prefix`);
  }

  const build = readRepo("crates/consorsoffice-desktop/build.rs");
  assert.match(build, /include!\("src\/app_commands\.rs"\)/);
  assert.match(build, /tauri_build::Attributes::new\(\)\s*\.app_manifest\(tauri_build::AppManifest::new\(\)\.commands\(APP_COMMANDS\)\)/);
});

test("the bundle identifier prefixes the exported UTIs and the desktop credential service (PD-814)", () => {
  const conf = load();
  const exported = conf.bundle.fileAssociations.flatMap((assoc) => (assoc?.exportedType ? [assoc.exportedType.identifier] : []));
  assert.ok(exported.length > 0, "the app exports its HWP document types");
  for (const identifier of exported) {
    assert.ok(identifier.startsWith(`${conf.identifier}.`), `${identifier} must start with ${conf.identifier}.`);
  }
  const keychain = readRepo("crates/consorsoffice-desktop/src/copilot_keychain.rs");
  const service = /pub const KEYCHAIN_SERVICE: &str = "([^"]+)";/.exec(keychain)?.[1];
  assert.equal(service, `${conf.identifier}.copilot`);
});
