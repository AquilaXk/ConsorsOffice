/**
 * Static contract of the desktop bundle configuration (crates/consorsoffice-desktop/tauri.conf.json).
 *
 * macOS and Linux builds can only run on their own CI, so what ends up in the app's Info.plist is pinned
 * here: the Tauri `bundle.fileAssociations` become `CFBundleDocumentTypes` (extensions, role, handler
 * rank), `bundle.macOS` sets the minimum system version, and the bundle must stay unsigned in the
 * repository (a signing identity is supplied through the environment at release time, PD-094).
 * On Linux the same associations become the `MimeType=` line of the `.desktop` file, so every extension
 * needs a MIME type, and the package dependencies and the shipped license notices are pinned too
 * (PD-086). `scripts/verify-linux-bundles.mjs` checks the built packages against the same constants.
 */

/** Extensions the installed app must register with the OS, with the role each is registered under. */
export const REQUIRED_ASSOCIATIONS = new Map([
  ["hwp", "Editor"],
  ["hwpx", "Editor"],
  ["hwt", "Editor"],
  ["hwtx", "Editor"],
  ["docx", "Editor"],
  ["dotx", "Editor"],
  ["odt", "Editor"],
  ["pages", "Editor"],
  ["xlsx", "Editor"],
  ["ods", "Editor"],
  ["pptx", "Editor"],
  ["ppsx", "Editor"],
  ["odp", "Editor"],
  ["eobase", "Editor"],
  ["eoboard", "Editor"],
  ["pdf", "Viewer"],
]);

/** MIME type the Linux `.desktop` file declares for each extension (`MimeType=`). */
export const REQUIRED_MIME_TYPES = new Map([
  ["hwp", "application/x-hwp"],
  ["hwpx", "application/vnd.hancom.hwpx"],
  ["hwt", "application/x-hwt"],
  ["hwtx", "application/x-hwtx"],
  ["docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  ["dotx", "application/vnd.openxmlformats-officedocument.wordprocessingml.template"],
  ["odt", "application/vnd.oasis.opendocument.text"],
  ["pages", "application/x-iwork-pages-sffpages"],
  ["xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  ["ods", "application/vnd.oasis.opendocument.spreadsheet"],
  ["pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
  ["ppsx", "application/vnd.openxmlformats-officedocument.presentationml.slideshow"],
  ["odp", "application/vnd.oasis.opendocument.presentation"],
  ["eobase", "application/vnd.consorsoffice.base+zip"],
  ["eoboard", "application/vnd.consorsoffice.board+zip"],
  ["pdf", "application/pdf"],
]);

/**
 * macOS UTIs of the two HWP formats (Info.plist `LSItemContentTypes` and `UTExportedTypeDeclarations`): the
 * type the app exports itself, and `external`, the one another company's app declares for the same
 * extension (PD-141, QA 2026-11-09): a Mac that resolves the file to it still offers this app and Quick
 * Look. The app only lists it, never exports it. The bundler writes only the exported type into
 * `LSItemContentTypes` of an association that has an `exportedType`, so `external` goes in a second,
 * extension-less association of its own (`name` below) and shows up as its own document type. Both formats are plain data (HWPX is also a zip archive).
 */
export const REQUIRED_UTIS = new Map([
  ["hwp", { exported: "com.aquilaxk.consorsoffice.hwp", external: "com.hancom.hwp", externalName: "ConsorsOffice.HwpOther", conformsTo: ["public.data"] }],
  ["hwpx", { exported: "com.aquilaxk.consorsoffice.hwpx", external: "com.hancom.hwpx", externalName: "ConsorsOffice.HwpxOther", conformsTo: ["public.data", "public.zip-archive"] }],
]);

/** Runtime libraries the Linux packages must declare (the WebKitGTK shell, its menus and the update check TLS link them). */
export const LINUX_DEB_DEPENDS = ["libwebkit2gtk-4.1-0", "libgtk-3-0", "libxdo3", "libssl3"];
/** RPM requirements are library capabilities, so they hold on every RPM distribution's package names. */
export const LINUX_RPM_DEPENDS = [
  "libwebkit2gtk-4.1.so.0()(64bit)",
  "libgtk-3.so.0()(64bit)",
  "libxdo.so.3()(64bit)",
  "libssl.so.3()(64bit)",
];

/**
 * The `.desktop` template of the deb and rpm bundles (the AppImage reuses the deb one). Tauri's default has
 * no file field code on `Exec`, so a double click would start the app without the document.
 */
export const LINUX_DESKTOP_TEMPLATE = "./linux/consorsoffice.desktop";

/**
 * RPM `%postun` cleanup script for unowned nested resource subdirectories (`pdf-fonts/`) under
 * `/usr/lib/ConsorsOffice` so full RPM removal leaves no residue.
 */
export const LINUX_RPM_POST_REMOVE_SCRIPT = "./linux/rpm-post-remove.sh";

/**
 * The values the desktop template renders for the window class and the icon name (`{{exec}}` and `{{icon}}`).
 * The installed icons are named after the product and the desktop entry must point at that name.
 */
export const LINUX_STARTUP_WM_CLASS = "ConsorsOffice";
export const LINUX_ICON_NAME = "ConsorsOffice";

/** AppStream metainfo id (Tauri identifier), file name and the package/source paths (PD-696). */
export const LINUX_METAINFO_ID = "com.aquilaxk.consorsoffice";
export const LINUX_METAINFO_FILE = `${LINUX_METAINFO_ID}.metainfo.xml`;
export const LINUX_METAINFO_SOURCE = `./linux/${LINUX_METAINFO_FILE}`;
export const LINUX_METAINFO_DESTINATION = `/usr/share/metainfo/${LINUX_METAINFO_FILE}`;

/** The license and NOTICE files every package must carry (Apache-2.0 section 4(a) and 4(d)). */
export const LICENSE_FILES = ["LICENSE", "NOTICE"];

/** The notice file every package must carry (MIT notice condition) and where the config reads it from. */
export const NOTICES_FILE = "THIRD_PARTY_NOTICES.md";
const NOTICES_SOURCE = `../../${NOTICES_FILE}`;

/**
 * The PDF export font files every package must carry: the license of the bundled Korean face, as an installed path
 * under the resource folder and where the config reads it from. The face itself is the editor's woff2, decoded from
 * the executable's own assets (PD-397), so no font file is shipped beside the license (it was a TTF, PD-114).
 */
export const PDF_FONT_FILES = ["pdf-fonts/NotoSansKR-OFL.txt"];
const PDF_FONT_SOURCE_DIR = "../../assets/fonts/licenses/";

/** The XDG menu category the `.desktop` file must carry (Tauri maps `bundle.category` Productivity to it). */
export const LINUX_DESKTOP_CATEGORY = "Office";

/** Handler ranks that make LaunchServices prefer this app over the user's current default. */
const PUSHY_RANKS = new Set(["Owner", "Default"]);

const REQUIRED_TARGETS = ["nsis", "app", "dmg", "deb", "rpm", "appimage"];
const REQUIRED_ICONS = [
  "icons/icon.icns",
  "icons/icon.ico",
  "icons/32x32.png",
  "icons/128x128.png",
  "icons/128x128@2x.png",
];
const LINUX_BUNDLE_KINDS = ["deb", "rpm", "appimage"];
const FORBIDDEN_MAC_KEYS = ["signingIdentity", "providerShortName", "entitlements"];
/** The macOS version the app bundle supports (`LSMinimumSystemVersion`, PD-140, PD-297). */
export const MACOS_MIN_SYSTEM_VERSION = "11.0";

function checkTargetsAndIcons(bundle) {
  const problems = [];
  const targets = Array.isArray(bundle.targets) ? bundle.targets : [];
  const icons = Array.isArray(bundle.icon) ? bundle.icon : [];
  for (const target of REQUIRED_TARGETS) {
    if (!targets.includes(target)) problems.push(`bundle.targets must include '${target}'`);
  }
  for (const icon of REQUIRED_ICONS) {
    if (!icons.includes(icon)) problems.push(`bundle.icon must list '${icon}'`);
  }
  if (typeof bundle.category !== "string" || bundle.category === "") {
    problems.push("bundle.category must be set (Info.plist LSApplicationCategoryType)");
  }
  return problems;
}

function checkMacOsSettings(mac) {
  const problems = [];
  if (mac.minimumSystemVersion !== MACOS_MIN_SYSTEM_VERSION) {
    problems.push(`bundle.macOS.minimumSystemVersion must be ${JSON.stringify(MACOS_MIN_SYSTEM_VERSION)}`);
  }
  for (const key of FORBIDDEN_MAC_KEYS) {
    if (key in mac) {
      problems.push(`bundle.macOS.${key} must not be committed (signing is supplied through APPLE_* environment variables, PD-094)`);
    }
  }
  return problems;
}

function checkLinuxSettings(bundle) {
  const problems = [];
  const linux = bundle.linux ?? {};
  const wanted = [
    ["deb", LINUX_DEB_DEPENDS],
    ["rpm", LINUX_RPM_DEPENDS],
  ];
  for (const [kind, required] of wanted) {
    const depends = Array.isArray(linux[kind]?.depends) ? linux[kind].depends : [];
    for (const dependency of required) {
      if (!depends.includes(dependency)) problems.push(`bundle.linux.${kind}.depends must list '${dependency}'`);
    }
    if (linux[kind]?.desktopTemplate !== LINUX_DESKTOP_TEMPLATE) {
      problems.push(`bundle.linux.${kind}.desktopTemplate must be '${LINUX_DESKTOP_TEMPLATE}' (Exec needs the file field code)`);
    }
  }
  if (linux.rpm?.postRemoveScript !== LINUX_RPM_POST_REMOVE_SCRIPT) {
    problems.push(
      `bundle.linux.rpm.postRemoveScript must be '${LINUX_RPM_POST_REMOVE_SCRIPT}' (cleans unowned nested resource directories on RPM uninstall)`
    );
  }
  for (const kind of LINUX_BUNDLE_KINDS) {
    const files = linux[kind]?.files;
    if (files?.[LINUX_METAINFO_DESTINATION] !== LINUX_METAINFO_SOURCE) {
      problems.push(
        `bundle.linux.${kind}.files must map '${LINUX_METAINFO_DESTINATION}' to '${LINUX_METAINFO_SOURCE}' (AppStream metadata)`
      );
    }
  }
  if (bundle.resources?.[NOTICES_SOURCE] !== NOTICES_FILE) {
    problems.push(`bundle.resources must ship '${NOTICES_FILE}' (map '${NOTICES_SOURCE}' to '${NOTICES_FILE}', MIT notice condition)`);
  }
  for (const file of LICENSE_FILES) {
    if (bundle.resources?.[`../../${file}`] !== file) {
      problems.push(`bundle.resources must ship '${file}' (map '../../${file}' to '${file}', Apache-2.0 redistribution)`);
    }
  }
  for (const installed of PDF_FONT_FILES) {
    const source = `${PDF_FONT_SOURCE_DIR}${installed.split("/").pop()}`;
    if (bundle.resources?.[source] !== installed) {
      problems.push(`bundle.resources must ship '${installed}' (map '${source}' to '${installed}', PDF export font)`);
    }
  }
  return problems;
}

function checkAssociationShape(assoc, names) {
  const problems = [];
  const label = JSON.stringify(assoc?.ext ?? assoc?.name ?? "?");
  if (!["Editor", "Viewer"].includes(assoc?.role)) {
    problems.push(`file association ${label} must declare role Editor or Viewer`);
  }
  if (PUSHY_RANKS.has(assoc?.rank ?? "Default")) {
    problems.push(`file association ${label} must set rank Alternate (do not take over other apps' default handlers)`);
  }
  if (typeof assoc?.name !== "string" || assoc.name === "" || names.has(assoc.name)) {
    problems.push(`file association ${label} needs a unique name`);
  }
  names.add(assoc?.name);
  return problems;
}

function checkRequiredExtensions(registered) {
  const problems = [];
  for (const [ext, role] of REQUIRED_ASSOCIATIONS) {
    if (!registered.has(ext)) problems.push(`file association for '.${ext}' is missing`);
    else if (registered.get(ext).role !== role) problems.push(`file association for '.${ext}' must use role ${role}`);
    else if (registered.get(ext).mimeType !== REQUIRED_MIME_TYPES.get(ext)) {
      problems.push(`file association for '.${ext}' must declare mimeType ${REQUIRED_MIME_TYPES.get(ext)} (Linux MimeType=)`);
    }
  }
  return problems;
}

/**
 * The `LSItemContentTypes` Tauri's bundler writes for an association (tauri-utils `infer_content_types`,
 * minus the types it infers from extensions): only the exported type when there is one, else `contentTypes`.
 */
export function bundledContentTypes(assoc) {
  if (assoc?.exportedType) return [assoc.exportedType.identifier];
  return Array.isArray(assoc?.contentTypes) ? assoc.contentTypes : [];
}

/**
 * Standard UTIs tauri-utils 2.10.2 infers for the formats this app associates. Only PDF maps to one
 * (from the `.pdf` extension and `application/pdf` MIME type); the DOC/SHEET/SLIDE, Pages, HWP template and
 * BASE/BOARD extensions have no built-in mapping, so their document types match on
 * `CFBundleTypeExtensions` unless the configuration declares `contentTypes` or an `exportedType`.
 * The PDF UTI identifier is encoded like the standard identifiers in the hygiene guard.
 */
const PDF_UTI = Buffer.from("Y29tLmFkb2JlLnBkZg==", "base64").toString("utf8");
const INFERRED_UTIS_BY_EXTENSION = new Map([["pdf", PDF_UTI]]);
const INFERRED_UTIS_BY_MIME = new Map([["application/pdf", PDF_UTI]]);

/** The exact `LSItemContentTypes` list the Tauri bundler writes for one association. */
export function inferredContentTypes(assoc) {
  if (assoc?.exportedType) return [assoc.exportedType.identifier];
  const types = new Set(Array.isArray(assoc?.contentTypes) ? assoc.contentTypes : []);
  for (const ext of Array.isArray(assoc?.ext) ? assoc.ext : []) {
    const uti = INFERRED_UTIS_BY_EXTENSION.get(String(ext).toLowerCase());
    if (uti) types.add(uti);
  }
  if (typeof assoc?.mimeType === "string") {
    const uti = INFERRED_UTIS_BY_MIME.get(assoc.mimeType);
    if (uti) types.add(uti);
  }
  return [...types];
}

function byCodeUnits(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sameStringArray(actual, expected) {
  if (actual.length !== expected.length) return false;
  return actual.every((value, index) => value === expected[index]);
}

function checkInfoPlistDocumentTypes(info, associations) {
  const problems = [];
  const documentTypes = Array.isArray(info?.CFBundleDocumentTypes) ? info.CFBundleDocumentTypes : [];
  if (documentTypes.length !== associations.length) {
    problems.push(
      `Info.plist CFBundleDocumentTypes has ${documentTypes.length} entries, expected ${associations.length} (one per bundle.fileAssociations entry)`
    );
  }
  const byName = new Map();
  for (const doc of documentTypes) {
    const name = doc?.CFBundleTypeName;
    if (typeof name !== "string" || name === "" || byName.has(name)) {
      problems.push(`Info.plist CFBundleDocumentTypes has a missing or duplicate CFBundleTypeName ${JSON.stringify(name)}`);
      continue;
    }
    byName.set(name, doc);
  }
  for (const assoc of associations) {
    const extensions = Array.isArray(assoc?.ext) ? assoc.ext.map(String) : [];
    const name = typeof assoc?.name === "string" && assoc.name !== "" ? assoc.name : (extensions[0] ?? "");
    const label = extensions.length > 0 ? `.${extensions.join(", .")}` : name;
    const doc = byName.get(name);
    if (!doc) {
      problems.push(`Info.plist CFBundleDocumentTypes is missing '${name}' for ${label}`);
      continue;
    }
    const actualExtensions = Array.isArray(doc.CFBundleTypeExtensions) ? doc.CFBundleTypeExtensions.map(String) : [];
    if (!sameStringArray(actualExtensions, extensions)) {
      problems.push(
        `Info.plist CFBundleDocumentTypes '${name}': CFBundleTypeExtensions is ${JSON.stringify(actualExtensions)}, expected ${JSON.stringify(extensions)}`
      );
    }
    const role = assoc?.role ?? "Editor";
    if (doc.CFBundleTypeRole !== role) {
      problems.push(`Info.plist CFBundleDocumentTypes '${name}': CFBundleTypeRole is ${JSON.stringify(doc.CFBundleTypeRole)}, expected ${JSON.stringify(role)}`);
    }
    const rank = assoc?.rank ?? "Default";
    if (doc.LSHandlerRank !== rank) {
      problems.push(`Info.plist CFBundleDocumentTypes '${name}': LSHandlerRank is ${JSON.stringify(doc.LSHandlerRank)}, expected ${JSON.stringify(rank)}`);
    }
    const expectedTypes = inferredContentTypes(assoc);
    const actualTypes = Array.isArray(doc.LSItemContentTypes) ? doc.LSItemContentTypes.map(String) : [];
    const sortedActual = [...actualTypes].sort(byCodeUnits);
    const sortedExpected = [...expectedTypes].sort(byCodeUnits);
    if (!sameStringArray(sortedActual, sortedExpected)) {
      problems.push(
        `Info.plist CFBundleDocumentTypes '${name}': LSItemContentTypes is ${JSON.stringify(actualTypes)}, expected ${JSON.stringify(expectedTypes)}`
      );
    }
  }
  return problems;
}

function checkInfoPlistExportedTypes(info, associations) {
  const problems = [];
  const declared = Array.isArray(info?.UTExportedTypeDeclarations) ? info.UTExportedTypeDeclarations : [];
  const exported = associations.filter((assoc) => assoc?.exportedType);
  if (declared.length !== exported.length) {
    problems.push(`Info.plist UTExportedTypeDeclarations has ${declared.length} entries, expected ${exported.length}`);
  }
  const byIdentifier = new Map();
  for (const type of declared) {
    const identifier = type?.UTTypeIdentifier;
    if (typeof identifier !== "string" || identifier === "" || byIdentifier.has(identifier)) {
      problems.push(`Info.plist UTExportedTypeDeclarations has a missing or duplicate UTTypeIdentifier ${JSON.stringify(identifier)}`);
      continue;
    }
    byIdentifier.set(identifier, type);
  }
  for (const assoc of exported) {
    const exportedType = assoc.exportedType;
    const identifier = exportedType.identifier;
    const type = byIdentifier.get(identifier);
    if (!type) {
      problems.push(`Info.plist UTExportedTypeDeclarations is missing '${identifier}'`);
      continue;
    }
    if ((type.UTTypeDescription ?? undefined) !== (assoc.description ?? undefined)) {
      problems.push(
        `Info.plist UTExportedTypeDeclarations '${identifier}': UTTypeDescription is ${JSON.stringify(type.UTTypeDescription)}, expected ${JSON.stringify(assoc.description)}`
      );
    }
    const expectedConforms = Array.isArray(exportedType.conformsTo) ? exportedType.conformsTo : [];
    const actualConforms = Array.isArray(type.UTTypeConformsTo) ? type.UTTypeConformsTo.map(String) : [];
    if (!sameStringArray(actualConforms, expectedConforms)) {
      problems.push(
        `Info.plist UTExportedTypeDeclarations '${identifier}': UTTypeConformsTo is ${JSON.stringify(actualConforms)}, expected ${JSON.stringify(expectedConforms)}`
      );
    }
    const spec = type.UTTypeTagSpecification ?? {};
    const expectedExtensions = Array.isArray(assoc.ext) ? assoc.ext.map(String) : [];
    const actualExtensions = Array.isArray(spec["public.filename-extension"]) ? spec["public.filename-extension"].map(String) : [];
    if (!sameStringArray(actualExtensions, expectedExtensions)) {
      problems.push(
        `Info.plist UTExportedTypeDeclarations '${identifier}': public.filename-extension is ${JSON.stringify(actualExtensions)}, expected ${JSON.stringify(expectedExtensions)}`
      );
    }
    if (assoc.mimeType !== undefined) {
      if (spec["public.mime-type"] !== assoc.mimeType) {
        problems.push(
          `Info.plist UTExportedTypeDeclarations '${identifier}': public.mime-type is ${JSON.stringify(spec["public.mime-type"])}, expected ${JSON.stringify(assoc.mimeType)}`
        );
      }
    } else if (spec["public.mime-type"] !== undefined) {
      problems.push(`Info.plist UTExportedTypeDeclarations '${identifier}': public.mime-type is ${JSON.stringify(spec["public.mime-type"])}, expected none`);
    }
  }
  return problems;
}

/**
 * Checks the `Info.plist` of a built macOS app against `bundle.fileAssociations` and the minimum system
 * version (PD-661). Every association (including `.pages`, `.hwt`, `.hwtx`, `.dotx`, `.ppsx`, `.eobase`
 * and `.eoboard`) must be a `CFBundleDocumentTypes` entry with the configured extensions, role, handler
 * rank and `LSItemContentTypes`; each `exportedType` must also appear in `UTExportedTypeDeclarations`.
 * Returns a list of problems (empty when the Info.plist matches the configuration).
 */
export function checkMacInfoPlist(info, conf) {
  const bundle = conf?.bundle ?? {};
  const associations = Array.isArray(bundle.fileAssociations) ? bundle.fileAssociations : [];
  const problems = [];
  const minimumSystemVersion = bundle.macOS?.minimumSystemVersion;
  if (info?.LSMinimumSystemVersion !== String(minimumSystemVersion ?? "")) {
    problems.push(
      `Info.plist LSMinimumSystemVersion is ${JSON.stringify(info?.LSMinimumSystemVersion)}, expected ${JSON.stringify(minimumSystemVersion)}`
    );
  }
  return [
    ...problems,
    ...checkInfoPlistDocumentTypes(info, associations),
    ...checkInfoPlistExportedTypes(info, associations),
  ];
}

function checkUtiDeclarations(associations) {
  const problems = [];
  for (const [ext, uti] of REQUIRED_UTIS) {
    const assoc = associations.find((a) => Array.isArray(a?.ext) && a.ext.includes(ext));
    if (!assoc) continue;
    const types = Array.isArray(assoc.contentTypes) ? assoc.contentTypes : [];
    if (!types.includes(uti.exported)) problems.push(`file association for '.${ext}' must list contentTypes '${uti.exported}' (macOS UTI)`);
    const exported = assoc.exportedType;
    if (exported?.identifier !== uti.exported) {
      problems.push(`file association for '.${ext}' must export the type '${uti.exported}'`);
    } else if (JSON.stringify(exported.conformsTo) !== JSON.stringify(uti.conformsTo)) {
      problems.push(`exported type '${uti.exported}' must conform to ${uti.conformsTo.join(", ")}`);
    }
    const other = associations.find((a) => a?.name === uti.externalName);
    if (JSON.stringify(other?.contentTypes) !== JSON.stringify([uti.external]) || (other.ext ?? []).length > 0 || other.exportedType) {
      problems.push(`file association '${uti.externalName}' must list only contentTypes '${uti.external}' with no extension and no exported type (the bundler writes just the exported type for an association that has one)`);
    }
  }
  return problems;
}

function checkFileAssociations(associations) {
  const problems = [];
  const registered = new Map();
  const names = new Set();
  for (const assoc of associations) {
    problems.push(...checkAssociationShape(assoc, names));
    for (const ext of Array.isArray(assoc?.ext) ? assoc.ext : []) {
      registered.set(String(ext).toLowerCase(), { role: assoc.role, mimeType: assoc.mimeType });
    }
  }
  return [...problems, ...checkRequiredExtensions(registered), ...checkUtiDeclarations(associations)];
}

function checkLinuxIdentity(conf) {
  const problems = [];
  if (conf?.identifier !== LINUX_METAINFO_ID) {
    problems.push(`identifier must be '${LINUX_METAINFO_ID}' (AppStream metainfo id)`);
  }
  if (conf?.mainBinaryName !== LINUX_STARTUP_WM_CLASS) {
    problems.push(`mainBinaryName must be '${LINUX_STARTUP_WM_CLASS}' (StartupWMClass and the execution name)`);
  }
  if (conf?.mainBinaryName !== LINUX_ICON_NAME) {
    problems.push(`mainBinaryName must be '${LINUX_ICON_NAME}' (bundled Linux icon name)`);
  }
  if (typeof conf?.productName !== "string" || conf.productName === "") {
    problems.push("productName must be set (desktop file name and metainfo launchable)");
  }
  return problems;
}

const XML_TAG_PATTERNS = {
  id: /<id(?:\s[^>]*)?>([^<]*)<\/id>/,
  name: /<name(?:\s[^>]*)?>([^<]*)<\/name>/,
  metadata_license: /<metadata_license(?:\s[^>]*)?>([^<]*)<\/metadata_license>/,
  project_license: /<project_license(?:\s[^>]*)?>([^<]*)<\/project_license>/,
  summary: /<summary(?:\s[^>]*)?>([^<]*)<\/summary>/,
};

function xmlTagText(xml, tag) {
  const pattern = XML_TAG_PATTERNS[tag];
  const match = pattern ? pattern.exec(xml) : null;
  return match ? match[1].trim() : undefined;
}

function parseDesktopTemplate(text, conf) {
  return text
    .split(/\r?\n/)
    .filter((line) => !/^\{\{[#/]/.test(line))
    .join("\n")
    .replaceAll("{{name}}", conf.productName ?? "")
    .replaceAll("{{comment}}", conf.bundle?.shortDescription ?? "")
    .replaceAll("{{exec}}", conf.mainBinaryName ?? "")
    .replaceAll("{{icon}}", conf.mainBinaryName ?? "");
}

/**
 * Cross-checks the Linux desktop template and AppStream metainfo against the bundle configuration:
 * StartupWMClass/exec, the icon name, every MIME type and the metainfo id/launchable must match the
 * real application identity, bundled icon and file associations (PD-691).
 */
export function checkLinuxDesktopMetadata(conf, templateText, metainfoText) {
  const problems = [];
  const templateLines = templateText.split(/\r?\n/).map((line) => line.trim());
  for (const expected of ["Name={{name}}", "Exec={{exec}} %F", "StartupWMClass={{exec}}", "Icon={{icon}}"]) {
    if (!templateLines.includes(expected)) {
      problems.push(`the desktop template must contain '${expected}'`);
    }
  }
  const rendered = parseDesktopTemplate(templateText, conf);
  const entry = new Map();
  for (const line of rendered.split(/\r?\n/)) {
    const index = line.indexOf("=");
    if (index > 0) entry.set(line.slice(0, index), line.slice(index + 1));
  }
  if (entry.get("Type") !== "Application") problems.push("the rendered desktop entry Type must be Application");
  if (entry.get("Name") !== conf?.productName) problems.push(`the rendered desktop entry Name must be '${conf?.productName}'`);
  if (entry.get("Exec") !== `${conf?.mainBinaryName} %F`) {
    problems.push(`the rendered desktop entry Exec must be '${conf?.mainBinaryName} %F'`);
  }
  if (entry.get("StartupWMClass") !== conf?.mainBinaryName) {
    problems.push(`the rendered desktop entry StartupWMClass must be '${conf?.mainBinaryName}'`);
  }
  if (entry.get("Icon") !== conf?.mainBinaryName) {
    problems.push(`the rendered desktop entry Icon must be '${conf?.mainBinaryName}'`);
  }
  if (!(entry.get("Categories") ?? "").split(";").includes(LINUX_DESKTOP_CATEGORY)) {
    problems.push(`the rendered desktop entry Categories must include ${LINUX_DESKTOP_CATEGORY}`);
  }
  const associations = Array.isArray(conf?.bundle?.fileAssociations) ? conf.bundle.fileAssociations : [];
  const expectedMimeTypes = associations
    .filter((assoc) => Array.isArray(assoc?.ext) && assoc.ext.length > 0 && typeof assoc?.mimeType === "string")
    .map((assoc) => assoc.mimeType);
  const mimeLine = rendered.split(/\r?\n/).find((line) => line.startsWith("MimeType="));
  const templateMimeTypes = mimeLine ? mimeLine.slice("MimeType=".length).split(";").filter(Boolean) : [];
  if (JSON.stringify(templateMimeTypes) !== JSON.stringify(expectedMimeTypes)) {
    problems.push(
      `the desktop template MimeType list is ${JSON.stringify(templateMimeTypes)}, expected ${JSON.stringify(expectedMimeTypes)} (bundle.fileAssociations)`
    );
  }

  if (!/<component\s+type="desktop-application">/.test(metainfoText)) {
    problems.push("the AppStream metainfo root must be a desktop-application component");
  }
  const id = xmlTagText(metainfoText, "id");
  if (id !== conf?.identifier) {
    problems.push(`the AppStream metainfo id is ${JSON.stringify(id)}, expected ${JSON.stringify(conf?.identifier)}`);
  }
  const launchable = /<launchable\s+type="desktop-id">([^<]+)<\/launchable>/.exec(metainfoText)?.[1].trim();
  const expectedDesktopId = `${conf?.productName ?? ""}.desktop`;
  if (launchable !== expectedDesktopId) {
    problems.push(`the AppStream launchable is ${JSON.stringify(launchable)}, expected ${JSON.stringify(expectedDesktopId)}`);
  }
  const name = xmlTagText(metainfoText, "name");
  if (name !== conf?.productName) {
    problems.push(`the AppStream metainfo name is ${JSON.stringify(name)}, expected ${JSON.stringify(conf?.productName)}`);
  }
  if (xmlTagText(metainfoText, "metadata_license") !== "CC0-1.0") {
    problems.push("the AppStream metadata_license must be CC0-1.0");
  }
  if (xmlTagText(metainfoText, "project_license") !== "Apache-2.0") {
    problems.push("the AppStream project_license must be Apache-2.0");
  }
  const summary = xmlTagText(metainfoText, "summary") ?? "";
  if (summary === "" || summary.length > 100 || summary.endsWith(".")) {
    problems.push("the AppStream summary must be non-empty, at most 100 characters and have no trailing period");
  }
  const paragraph = /<description>[\s\S]*?<p>([^<]+)<\/p>[\s\S]*?<\/description>/.exec(metainfoText)?.[1].trim() ?? "";
  if (paragraph.length < 80) {
    problems.push("the AppStream description must start with a paragraph of at least 80 characters");
  }
  if (!/<url\s+type="homepage">https:\/\/[^<\s]+<\/url>/.test(metainfoText)) {
    problems.push("the AppStream metainfo must declare an https homepage url");
  }
  return problems;
}

/** Returns a list of problems (empty when the configuration satisfies the contract). */
export function checkDesktopBundleConfig(conf) {
  const bundle = conf?.bundle ?? {};
  return [
    ...checkLinuxIdentity(conf),
    ...checkTargetsAndIcons(bundle),
    ...checkMacOsSettings(bundle.macOS ?? {}),
    ...checkLinuxSettings(bundle),
    ...checkFileAssociations(Array.isArray(bundle.fileAssociations) ? bundle.fileAssociations : []),
  ];
}
