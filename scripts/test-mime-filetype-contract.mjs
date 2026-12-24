import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  REQUIRED_ASSOCIATIONS,
  REQUIRED_MIME_TYPES,
} from "./desktop-file-associations.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8").replaceAll("\r\n", "\n");
const sorted = (values) => [...new Set(values)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
const quoted = (source) => [...source.matchAll(/"([^"]+)"/g)].map((match) => match[1]);

const conf = JSON.parse(read("crates/consorsoffice-desktop/tauri.conf.json"));

function rustExtensionKinds() {
  const source = read("crates/consorsoffice-desktop/src/windows.rs");
  const start = source.indexOf("pub fn for_extension");
  const end = source.indexOf("pub fn for_path", start);
  assert.ok(start > 0 && end > start, "windows.rs for_extension block is present");
  const kinds = new Map();
  for (const match of source
    .slice(start, end)
    .matchAll(/((?:b"[a-z0-9]+"\s*\|?\s*)+)=>\s*\{?\s*Some\(Self::([A-Za-z]+)\)\s*\}?/g)) {
    const variant = match[2];
    for (const ext of [...match[1].matchAll(/b"([a-z0-9]+)"/g)].map((m) => m[1])) {
      kinds.set(ext, variant);
    }
  }
  return kinds;
}

function uiExtensionKinds() {
  const source = read("crates/consorsoffice-app/ui/window-bridge.js");
  const block = /const EXTENSION_KINDS = Object\.freeze\(\{([\s\S]*?)\n  \}\);/.exec(source)?.[1];
  assert.ok(block, "window-bridge.js EXTENSION_KINDS is present");
  const kinds = new Map();
  for (const match of block.matchAll(/([A-Z]+):\s*\[([^\]]*)\]/g)) {
    for (const ext of quoted(match[2])) kinds.set(ext, match[1]);
  }
  return kinds;
}

function openDialogExtensions() {
  const source = read("crates/consorsoffice-desktop/src/window_commands.rs");
  const body = /pub\(crate\) const OPEN_DIALOG_EXTENSIONS: &\[&str\] = &\[([\s\S]*?)\];/.exec(source)?.[1];
  assert.ok(body, "window_commands.rs OPEN_DIALOG_EXTENSIONS is present");
  return quoted(body);
}

function uiPickerExtensions() {
  const source = read("crates/consorsoffice-app/ui/file-open.js");
  const supported = /const SUPPORTED_EXTENSIONS = \[([\s\S]*?)\];/.exec(source)?.[1];
  const packages = /const PACKAGE_EXTENSIONS = \[([\s\S]*?)\];/.exec(source)?.[1];
  assert.ok(supported && packages, "file-open.js extension arrays are present");
  return { supported: quoted(supported), packages: quoted(packages) };
}

function engineFormats() {
  const source = read("crates/consorsoffice-formats/src/lib.rs");
  const extStart = source.indexOf("pub fn extension(&self)");
  const extEnd = source.indexOf("pub fn container_family", extStart);
  const primary = new Map();
  for (const match of source
    .slice(extStart, extEnd)
    .matchAll(/Self::([A-Za-z]+)\s*=>\s*"([a-z0-9]+)",/g)) {
    primary.set(match[1], match[2]);
  }
  const allBody = /pub const ALL: \[DocumentFormat; 20\] = \[([\s\S]*?)\];/.exec(source)?.[1];
  assert.ok(allBody, "DocumentFormat::ALL is present");
  const all = [...allBody.matchAll(/Self::([A-Za-z]+)/g)].map((match) => match[1]);
  const fromStart = source.indexOf("pub fn from_extension");
  const fromEnd = source.indexOf("/// Magic-byte", fromStart);
  const aliases = new Map();
  for (const match of source
    .slice(fromStart, fromEnd)
    .matchAll(/((?:"[a-z0-9]+"\s*\|?\s*)+)=>\s*Some\(Self::([A-Za-z]+)\)/g)) {
    for (const ext of quoted(match[1])) aliases.set(ext, match[2]);
  }
  return { primary, all, aliases };
}

test("desktop open dialog, Rust window kinds and Web UI picker keep the same 26 extensions", () => {
  const rust = rustExtensionKinds();
  const ui = uiExtensionKinds();
  const dialog = new Set(openDialogExtensions());
  const { supported, packages } = uiPickerExtensions();
  const picker = new Set([...supported, ...packages]);
  assert.equal(dialog.size, 26);
  assert.deepEqual(sorted(dialog), sorted(rust.keys()));
  assert.deepEqual(sorted(picker), sorted(rust.keys()));
  assert.deepEqual(sorted(ui.keys()), sorted(rust.keys()));

  const variantToUi = {
    Doc: "DOC",
    Pages: "PAGES",
    Hwp: "HWP",
    Sheet: "SHEET",
    Slide: "SLIDE",
    Base: "BASE",
    Board: "BOARD",
    Pdf: "PDF",
  };
  for (const [ext, variant] of rust) {
    assert.equal(ui.get(ext), variantToUi[variant], `.${ext} opens in the same module in Rust and the Web UI`);
  }
});

test("every openable extension resolves through DocumentFormat and every engine format is openable", () => {
  const { primary, all, aliases } = engineFormats();
  const { supported, packages } = uiPickerExtensions();
  const openable = [...supported, ...packages];
  assert.equal(all.length, 20);
  assert.equal(primary.size, 21); // 20 ALL formats plus experimental-write Pages
  for (const variant of all) {
    assert.ok(primary.has(variant), `DocumentFormat::${variant} has an extension`);
    const ext = primary.get(variant);
    assert.equal(aliases.get(ext), variant, `.${ext} maps back to DocumentFormat::${variant}`);
    assert.ok(openable.includes(ext), `.${ext} is in the open dialog and Web UI picker`);
  }
  assert.equal(primary.get("Pages"), "pages");
  assert.equal(aliases.get("pages"), "Pages");
  assert.equal(aliases.get("template"), "Pages");
  for (const ext of packages) {
    assert.equal(aliases.has(ext), false, `.${ext} is an edit package outside DocumentFormat`);
  }
  for (const ext of openable) {
    if (packages.includes(ext)) continue;
    assert.ok(aliases.has(ext), `.${ext} is accepted by DocumentFormat::from_extension`);
  }
  assert.equal(aliases.get("docm"), "Docx");
  assert.equal(aliases.get("dotm"), "Docx");
  assert.equal(aliases.get("xltx"), "Xlsx");
  assert.equal(aliases.get("xlsm"), "Xlsx");
  assert.equal(aliases.get("xltm"), "Xlsx");
  assert.equal(aliases.get("potx"), "Pptx");
  assert.equal(aliases.get("pptm"), "Pptx");
  assert.equal(aliases.get("potm"), "Pptx");
  assert.equal(aliases.get("markdown"), "Markdown");
});

test("desktop file associations stay inside the openable set and match the required maps", () => {
  const registered = conf.bundle.fileAssociations.flatMap((assoc) => assoc.ext);
  const openable = new Set(rustExtensionKinds().keys());
  assert.equal(registered.length, 16);
  assert.deepEqual(sorted(registered), sorted(REQUIRED_ASSOCIATIONS.keys()));
  assert.deepEqual(sorted(registered), sorted(REQUIRED_MIME_TYPES.keys()));
  for (const assoc of conf.bundle.fileAssociations) {
    for (const ext of assoc.ext) {
      assert.ok(openable.has(ext), `.${ext} file association is openable by WindowKind::for_extension`);
      assert.equal(assoc.mimeType, REQUIRED_MIME_TYPES.get(ext), `.${ext} MIME type`);
    }
  }
});

test("edit package MIME types and slide media extension/MIME tables match their consumers", () => {
  const packageSource = read("crates/consorsoffice-formats/src/native_package.rs");
  const packageExt = /pub fn extension\(self\) -> &'static str \{([\s\S]*?)\n    \}/.exec(packageSource)?.[1];
  const packageMime = /pub fn mime\(self\) -> &'static str \{([\s\S]*?)\n    \}/.exec(packageSource)?.[1];
  assert.ok(packageExt && packageMime, "native_package.rs extension and mime helpers are present");
  const extByKind = new Map([...packageExt.matchAll(/Self::([A-Za-z]+)\s*=>\s*"([^"]+)"/g)].map((m) => [m[1], m[2]]));
  for (const match of packageMime.matchAll(/Self::([A-Za-z]+)\s*=>\s*"([^"]+)"/g)) {
    const ext = extByKind.get(match[1]);
    assert.equal(REQUIRED_MIME_TYPES.get(ext), match[2], `.${ext} package MIME matches the desktop association`);
  }

  const mediaSource = read("crates/consorsoffice-formats/src/rich_slide_media.rs");
  const mediaExt = /pub const fn extension\(self\) -> &'static str \{([\s\S]*?)\n    \}/.exec(mediaSource)?.[1];
  const mediaMime = /pub const fn mime\(self\) -> &'static str \{([\s\S]*?)\n    \}/.exec(mediaSource)?.[1];
  const mediaKind = /pub const fn kind\(self\) -> MediaKind \{([\s\S]*?)\n    \}/.exec(mediaSource)?.[1];
  assert.ok(mediaExt && mediaMime && mediaKind, "MediaFormat helpers are present");
  const extOf = new Map([...mediaExt.matchAll(/Self::([A-Za-z0-9]+)\s*=>\s*"([^"]+)"/g)].map((m) => [m[1], m[2]]));
  const mimeOf = new Map([...mediaMime.matchAll(/Self::([A-Za-z0-9]+)\s*=>\s*"([^"]+)"/g)].map((m) => [m[1], m[2]]));
  const expectedByInput = new Map();
  for (const match of mediaKind.matchAll(/((?:Self::[A-Za-z0-9]+\s*\|?\s*)+)=>\s*MediaKind::([A-Za-z]+)/g)) {
    for (const variant of [...match[1].matchAll(/Self::([A-Za-z0-9]+)/g)].map((m) => m[1])) {
      const kind = match[2].toLowerCase();
      if (!expectedByInput.has(kind)) expectedByInput.set(kind, { extensions: [], mimes: [] });
      expectedByInput.get(kind).extensions.push(extOf.get(variant));
      expectedByInput.get(kind).mimes.push(mimeOf.get(variant));
    }
  }
  assert.deepEqual(sorted(expectedByInput.keys()), ["audio", "video"]);

  const html = read("crates/consorsoffice-app/ui/index.html");
  for (const [kind, inputId] of [["video", "slide-video-file-input"], ["audio", "slide-audio-file-input"]]) {
    const tag = html.split("\n").find((line) => line.includes(`id="${inputId}"`));
    const accept = tag?.match(/accept="([^"]+)"/)?.[1];
    assert.ok(accept, `${inputId} accepts media formats`);
    const tokens = accept.split(",").map((token) => token.trim());
    const gotExtensions = tokens.filter((token) => token.startsWith(".")).map((token) => token.slice(1));
    const gotMimes = tokens.filter((token) => token.includes("/"));
    const want = expectedByInput.get(kind);
    assert.deepEqual(sorted(gotExtensions), sorted(want.extensions), `${kind} picker extensions`);
    assert.deepEqual(sorted(gotMimes), sorted(want.mimes), `${kind} picker MIME types`);
  }
});

test("HTTP static MIME tables cover the WebUI and editor bundle extensions", () => {
  const webui = read("crates/consorsoffice-app/src/webui_assets.rs");
  const constants = new Map(
    [...webui.matchAll(/const ([A-Z0-9_]+): &str = "([^"]+)";/g)].map((match) => [match[1], match[2]]),
  );
  assert.equal(constants.get("HTML_CT"), "text/html; charset=utf-8");
  assert.equal(constants.get("CSS_CT"), "text/css; charset=utf-8");
  assert.equal(constants.get("JS_CT"), "application/javascript; charset=utf-8");
  assert.equal(constants.get("SVG_CT"), "image/svg+xml; charset=utf-8");
  assert.equal(constants.get("WOFF2_CT"), "font/woff2");

  const bundle = read("crates/consorsoffice-app/src/hwp_bundle.rs");
  const fnStart = bundle.indexOf("pub fn content_type_for");
  const fnEnd = bundle.indexOf("#[inline]\nfn hex_nibble", fnStart);
  assert.ok(fnStart > 0 && fnEnd > fnStart, "hwp_bundle.rs content_type_for is present");
  const body = bundle.slice(fnStart, fnEnd);
  const table = new Map();
  for (const branch of body.matchAll(/(?:else\s+)?if\s+([^{]+)\{\s*"([^"]+)"\s*\}/g)) {
    for (const match of branch[1].matchAll(/eq_ignore_ascii_case\("([a-z0-9]+)"\)/g)) {
      table.set(match[1], branch[2]);
    }
  }
  assert.deepEqual(Object.fromEntries([...table].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))), {
    css: "text/css; charset=utf-8",
    html: "text/html; charset=utf-8",
    ico: "image/x-icon",
    js: "text/javascript; charset=utf-8",
    json: "application/json; charset=utf-8",
    mjs: "text/javascript; charset=utf-8",
    png: "image/png",
    svg: "image/svg+xml; charset=utf-8",
    txt: "text/plain; charset=utf-8",
    wasm: "application/wasm",
    woff2: "font/woff2",
  });
  assert.match(body, /else\s*\{\s*"application\/octet-stream"\s*\}/, "unknown bundle extensions fall back to octet-stream");

  const server = read("crates/consorsoffice-app/src/http_server.rs");
  assert.ok(server.includes("Content-Type: {content_type}"), "static responses send a Content-Type header");
  assert.ok(server.includes("X-Content-Type-Options: nosniff"), "static responses disallow MIME sniffing");
  assert.ok(server.includes("Content-Type: text/event-stream; charset=utf-8"), "SSE responses keep the event-stream type");
  assert.ok(server.includes('"application/json; charset=utf-8"'), "IPC responses keep the JSON type");
});

test("format detector magic constants and size ceiling stay aligned with the documented contract", () => {
  const source = read("crates/consorsoffice-formats/src/lib.rs");
  assert.match(source, /pub const MAX_PAYLOAD_BYTES: usize = 512 \* 1024 \* 1024;/);
  assert.match(source, /pub const ZIP_MAGIC: \[u8; 4\] = \[0x50, 0x4B, 0x03, 0x04\];/);
  assert.match(source, /pub const OLE2_MAGIC: \[u8; 8\] = \[0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1\];/);
  assert.ok(source.includes('pub const PDF_MAGIC: [u8; 5] = *b"%PDF-";'));
  assert.ok(source.includes('pub const RTF_MAGIC: [u8; 5] = *b"{\\\\rtf";'));
  assert.match(source, /if bytes\.is_empty\(\)\s*\{\s*return Err\(ConsorsOfficeError::EmptyPayload\);/);
  assert.match(source, /if bytes\.len\(\) > Self::MAX_PAYLOAD_BYTES/);
  assert.match(source, /ContainerFamily::ZipOoxml[\s\S]*ContainerFamily::ZipIwork[\s\S]*ContainerFamily::Ole2Cfbf[\s\S]*ContainerFamily::PdfIso32000[\s\S]*ContainerFamily::PlainTextUtf8/);
  assert.match(source, /파일 확장자 \.\{\}에 ZIP\(PK\\\\x03\\\\x04\) 헤더가 없습니다/);
  assert.match(source, /파일 확장자 \.\{\}에 OLE2 CFBF 헤더가 없습니다/);
  assert.match(source, /PDF\(%PDF-\) 매직 시그니처가 없습니다/);
  assert.match(source, /RTF\(\{\\\\rtf\) 매직 시그니처가 없습니다/);

  const support = read("docs/format-support.md");
  assert.ok(support.includes("512 MiB") && support.includes("FormatDetector::MAX_PAYLOAD_BYTES"));
  const architecture = read("docs/architecture.md");
  assert.ok(architecture.includes("512 MiB"));
  assert.ok(architecture.includes("FormatDetector::detect"));
  assert.ok(architecture.includes("`{\\rtf`"), "architecture.md names the actual RTF magic prefix");
});

test("format-support references resolve to existing policy entries and source files", () => {
  const support = read("docs/format-support.md");
  const policies = read("docs/policy-decisions.md");
  for (const pd of new Set([...support.matchAll(/PD-\d+/g)].map((match) => match[0]))) {
    assert.ok(policies.includes(pd), `${pd} referenced by format-support.md exists in policy-decisions.md`);
  }

  const basenames = new Set();
  const pending = [ROOT];
  const skipDirs = new Set([".git", ".build", "target", "node_modules", "third_party", "vendor", ".worktrees", ".scratch", "dist"]);
  while (pending.length > 0) {
    const dir = pending.pop();
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!skipDirs.has(entry.name)) pending.push(path.join(dir, entry.name));
      } else if (entry.isFile()) {
        basenames.add(entry.name);
      }
    }
  }
  const fileTokens = [...support.matchAll(/`([^`]+)`/g)]
    .map((match) => match[1])
    .filter((token) => /^[A-Za-z0-9_./-]+\.(?:rs|js|mjs)$/.test(token) && !token.startsWith("/"));
  assert.ok(fileTokens.length >= 20, "format-support.md names its source files");
  for (const token of fileTokens) {
    const basename = token.split("/").pop();
    assert.ok(basenames.has(basename), `${token} referenced by format-support.md exists in the repository`);
  }

  const development = read("docs/DEVELOPMENT.md");
  const architecture = read("docs/architecture.md");
  const count = String(REQUIRED_ASSOCIATIONS.size);
  assert.ok(development.includes(`${count}개 확장자`), "DEVELOPMENT.md names the registered association count");
  assert.ok(architecture.includes(`${count}개 확장자`), "architecture.md names the registered association count");
  assert.ok(support.includes("16개 확장자"), "format-support.md names the registered association count");
});
