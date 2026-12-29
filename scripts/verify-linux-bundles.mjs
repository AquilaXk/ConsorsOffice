#!/usr/bin/env node
/**
 * Structure check of the built Linux packages (PD-086, PD-521), run in CI and in the release after
 * `tauri build`. Nothing is installed and the app is never started:
 *   - AppImage: `--appimage-extract` unpacks it and the extracted tree is inspected.
 *   - deb: control fields (architecture, runtime dependencies), the `dpkg -c` listing and the unpacked payload.
 *   - rpm: architecture, requirements, the `rpm -qpl` file list and the `.desktop` file's SHA-256 from the rpm's
 *     own file digests: the deb is built from the same template, so its already checked entry must hash the same.
 *     (The payload is not unpacked: `rpm2cpio` exits without a message on the Tauri-built rpm on the runner.)
 * Every package must carry the main binary, a `.desktop` file, AppStream metainfo under `usr/share/metainfo/`, icons under `usr/share/icons/hicolor/`,
 * THIRD_PARTY_NOTICES.md (MIT notice condition) and the license of the PDF export font (`pdf-fonts/`,
 * PD-114; the face is the editor's woff2, PD-397); the `.desktop` file must be in the Office menu category,
 * pass the opened files to the app, pass `desktop-file-validate` and declare the expected window class, icon
 * and the MIME type of every document format the app registers.
 * The extracted binary is run with `--version` (must print one `ConsorsOffice <version>` line matching
 * the expected version, PD-694), checked with `ldd` (no missing shared library) and its required GLIBC
 * symbol versions (ceiling 2.35, scripts/check-linux-glibc.mjs); the rpm requirements carrying GLIBC
 * versions are held to the same ceiling.
 *
 * With `--signed` (the release build, which makes updater signatures) every package must also have a
 * non-empty `.sig` file next to it, so a build that lost its signing key fails here, before staging.
 *
 * Usage: node scripts/verify-linux-bundles.mjs <linux-x64|linux-arm64> [--signed] [--version <x.y.z>]
 * (run from the repository root; --version defaults to the workspace package version)
 */

import { execFileSync, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { binaryGlibcProblems, glibcCeilingProblems, MAX_GLIBC, parseGlibcVersions } from "./check-linux-glibc.mjs";
import {
  LINUX_DEB_DEPENDS,
  LINUX_DESKTOP_CATEGORY,
  LINUX_ICON_NAME,
  LINUX_METAINFO_DESTINATION,
  LINUX_RPM_DEPENDS,
  LINUX_STARTUP_WM_CLASS,
  NOTICES_FILE,
  PDF_FONT_FILES,
  REQUIRED_MIME_TYPES,
} from "./desktop-file-associations.mjs";
import { locateBundles, workspaceVersion } from "./release-assets.mjs";

export const MAIN_BINARY = "usr/bin/ConsorsOffice";
export const DESKTOP_FILE = "usr/share/applications/ConsorsOffice.desktop";
const METAINFO_FILE = LINUX_METAINFO_DESTINATION.replace(/^\//, "");
export const ICON_PATH = new RegExp(`^usr/share/icons/hicolor/\\d+x\\d+(?:@2)?/apps/${LINUX_ICON_NAME}\\.png$`);
const SHA256_HEX_LENGTH = 64;
const FILE_FIELD_CODE = /%[fFuU](\s|$)/;
const VERSION_LINE = /^ConsorsOffice (\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;
const REPO_CARGO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "Cargo.toml");
const ARCHITECTURES = {
  "linux-x64": { deb: "amd64", rpm: "x86_64" },
  "linux-arm64": { deb: "arm64", rpm: "aarch64" },
};

/** `Key: value` fields of a Debian control file, continuation lines joined with a newline. */
export function parseControl(text) {
  const fields = new Map();
  let last = null;
  for (const line of text.split(/\r?\n/)) {
    if (/^[ \t]/.test(line) && last) {
      fields.set(last, `${fields.get(last)}\n${line.trim()}`);
    } else if (line.includes(":")) {
      const index = line.indexOf(":");
      last = line.slice(0, index).trim();
      fields.set(last, line.slice(index + 1).trim());
    }
  }
  return fields;
}

/** Package names a Depends line names, ignoring version constraints and alternatives. */
function dependencyNames(depends) {
  return depends
    .split(/[,|]/)
    .map((part) => part.trim().split(/[\s(]/)[0])
    .filter(Boolean);
}

export function checkDebControl(fields, architecture) {
  const problems = [];
  if (fields.get("Architecture") !== architecture) {
    problems.push(`Architecture is ${fields.get("Architecture")}, expected ${architecture}`);
  }
  const names = dependencyNames(fields.get("Depends") ?? "");
  for (const dependency of LINUX_DEB_DEPENDS) {
    if (!names.includes(dependency)) problems.push(`Depends must list ${dependency}`);
  }
  return problems;
}

export function checkRpmPackage({ arch, requires }, architecture) {
  const problems = [];
  if (arch !== architecture) problems.push(`architecture is ${arch}, expected ${architecture}`);
  const required = requires.split(/\r?\n/).map((line) => line.trim().split(/\s/)[0]);
  for (const dependency of LINUX_RPM_DEPENDS) {
    if (!required.includes(dependency)) problems.push(`Requires must list ${dependency}`);
  }
  return problems;
}

export function checkDesktopEntry(text) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim() === "[Desktop Entry]");
  if (start < 0) return ["the .desktop file has no [Desktop Entry] section"];
  const entry = new Map();
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith("[")) break;
    const index = line.indexOf("=");
    if (index > 0) entry.set(line.slice(0, index), line.slice(index + 1));
  }
  const problems = [];
  if (entry.get("Type") !== "Application") problems.push("Type must be Application");
  if (!FILE_FIELD_CODE.test(entry.get("Exec") ?? "")) {
    problems.push("Exec must pass the opened files to the app (%U, %u, %F or %f)");
  }
  if (entry.get("StartupWMClass") !== LINUX_STARTUP_WM_CLASS) {
    problems.push(`StartupWMClass must be ${LINUX_STARTUP_WM_CLASS}`);
  }
  if (entry.get("Icon") !== LINUX_ICON_NAME) problems.push(`Icon must be ${LINUX_ICON_NAME}`);
  if (!(entry.get("Categories") ?? "").split(";").includes(LINUX_DESKTOP_CATEGORY)) {
    problems.push(`Categories must include ${LINUX_DESKTOP_CATEGORY}`);
  }
  const mimeTypes = (entry.get("MimeType") ?? "").split(";").filter(Boolean);
  const allowedMimeTypes = new Set(REQUIRED_MIME_TYPES.values());
  for (const mime of REQUIRED_MIME_TYPES.values()) {
    if (!mimeTypes.includes(mime)) problems.push(`MimeType must list ${mime}`);
  }
  for (const mime of mimeTypes) {
    if (!allowedMimeTypes.has(mime)) problems.push(`MimeType must not list unregistered ${mime}`);
  }
  return problems;
}

/**
 * File paths of a `dpkg -c` / `dpkg-deb --contents` listing, with an optional `./` or `/` prefix and
 * symlink suffix removed. The deb tar Tauri writes stores paths without a leading `./`, so the path
 * cannot be assumed to start with `./`.
 */
export function parseDpkgContents(text) {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const match = /(\S+)(?:\s+->\s+.*)?$/.exec(line);
      return match[1].replace(/^\.?\//, "");
    });
}

/** Entries of `rpm --dump`: `path size mtime digest mode owner group isconfig isdoc rdev symlink` per line. */
export function parseRpmDump(text) {
  return text
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [entryPath, , , digest] = line.split(" ");
      return { path: entryPath, digest };
    });
}

/** An rpm file must be byte for byte the deb's file, judged by the rpm's SHA-256 file digest. */
function checkRpmFileMatchesDeb(entries, suffix, debText, label) {
  const entry = entries.find((candidate) => candidate.path.endsWith(suffix));
  if (!entry) return []; // checkPayload reports the missing file
  if (debText === undefined) return [`there is no checked deb ${label} to compare the rpm's with`];
  if (entry.digest?.length !== SHA256_HEX_LENGTH) {
    return [`the rpm file digest of ${entry.path} is not SHA-256, so it cannot be compared with the deb's ${label}`];
  }
  const expected = crypto.createHash("sha256").update(debText).digest("hex");
  return entry.digest === expected ? [] : [`${entry.path} differs from the deb's ${label}`];
}

/** The rpm's `.desktop` must be byte for byte the deb's (same template), judged by the rpm's SHA-256 file digest. */
export function checkRpmDesktopMatchesDeb(entries, debDesktopText) {
  return checkRpmFileMatchesDeb(entries, ".desktop", debDesktopText, ".desktop file");
}

/** The rpm's AppStream metainfo must be byte for byte the deb's, judged by the rpm's SHA-256 file digest. */
export function checkRpmMetaInfoMatchesDeb(entries, debMetaInfoText) {
  return checkRpmFileMatchesDeb(entries, ".metainfo.xml", debMetaInfoText, ".metainfo.xml file");
}

/** Paths (any leading `./` or `/`) a package unpacks to. */
export function checkPayload(paths) {
  const files = paths.map((entry) => entry.replace(/^\.?\//, ""));
  const problems = [];
  if (!files.includes(MAIN_BINARY)) problems.push(`the package must contain ${MAIN_BINARY}`);
  if (!files.some((file) => file.endsWith(`/${NOTICES_FILE}`))) problems.push(`the package must contain ${NOTICES_FILE}`);
  if (!files.includes(DESKTOP_FILE)) problems.push(`the package must contain ${DESKTOP_FILE}`);
  if (!files.includes(METAINFO_FILE)) problems.push(`the package must contain ${METAINFO_FILE}`);
  if (!files.some((file) => ICON_PATH.test(file))) {
    problems.push(
      `the package must contain an icon named ${LINUX_ICON_NAME}.png under usr/share/icons/hicolor/<size>/apps/`
    );
  }
  for (const font of PDF_FONT_FILES) {
    if (!files.some((file) => file.endsWith(`/${font}`))) problems.push(`the package must contain ${font} (PDF export font license)`);
  }
  if (files.some((file) => file.endsWith("/pdf-fonts/NotoSansKR-Regular.ttf"))) {
    problems.push("the package must not contain pdf-fonts/NotoSansKR-Regular.ttf (the face is the editor's woff2, PD-397)");
  }
  return problems;
}

/** Problems of an `ldd` run: every `not found` line fails, and an empty or failed run cannot pass silently. */
export function lddProblems(output, status = 0) {
  const lines = String(output)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const problems = lines.filter((line) => /\bnot found\b/.test(line)).map((line) => `missing shared library: ${line}`);
  if (lines.length === 0) return ["ldd produced no output"];
  if (!lines.some((line) => /=>|statically linked|linux-vdso/.test(line))) {
    problems.push(`ldd reported no dynamic dependencies: ${lines[0]}`);
  }
  if (status !== 0 && problems.length === 0) problems.push(`ldd exited with status ${status}`);
  return problems;
}

/**
 * Problems of a `--version` run (PD-691): the extracted binary must exit 0 and print exactly one
 * `ConsorsOffice <version>` line; a missing tool, non-zero exit or unexpected line fails. When
 * `expectedVersion` is given the printed version must match it.
 */
export function versionProblems(result, expectedVersion) {
  if (result.error) return [`--version could not run: ${result.error.message}`];
  const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`.trim();
  if (result.status !== 0) {
    const detail = output ? `: ${output.split(/\r?\n/)[0]}` : "";
    return [`--version exited with status ${result.status}${detail}`];
  }
  const lines = output ? output.split(/\r?\n/).map((line) => line.trim()).filter(Boolean) : [];
  if (lines.length !== 1) {
    return [`--version must print one 'ConsorsOffice <version>' line, got: ${output || "(no output)"}`];
  }
  const match = VERSION_LINE.exec(lines[0]);
  if (!match) return [`--version printed unexpected version line: ${lines[0]}`];
  if (expectedVersion !== undefined && match[1] !== expectedVersion) {
    return [`--version reported ${match[1]}, expected ${expectedVersion}`];
  }
  return [];
}

/** Problems reported by `desktop-file-validate`; a missing tool or non-zero status is a failure. */
export function desktopValidationProblems(result) {
  if (result.error) return [`desktop-file-validate could not run: ${result.error.message}`];
  const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`.trim();
  if (result.status !== 0) {
    if (!output) return [`desktop-file-validate exited with status ${result.status}`];
    return output.split(/\r?\n/).map((line) => `desktop-file-validate: ${line.trim()}`);
  }
  return [];
}

/** Problems reported by `appstreamcli validate`; a missing tool or non-zero status is a failure. */
export function appstreamValidationProblems(result) {
  if (result.error) return [`appstreamcli could not run: ${result.error.message}`];
  const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`.trim();
  if (result.status !== 0) {
    if (!output) return [`appstreamcli exited with status ${result.status}`];
    return output.split(/\r?\n/).map((line) => `appstreamcli: ${line.trim()}`);
  }
  return [];
}

function walk(root, dir = root) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(root, full) : [path.relative(root, full).split(path.sep).join("/")];
  });
}

const defaultTools = Object.freeze({
  execFile(command, args, options = {}) {
    return execFileSync(command, args, { encoding: "utf8", ...options });
  },
  spawn(command, args, options = {}) {
    return spawnSync(command, args, options);
  },
  glibc(binary) {
    return binaryGlibcProblems(binary);
  },
});

function desktopRelative(files) {
  return files.includes(DESKTOP_FILE) ? DESKTOP_FILE : files.find((file) => file.endsWith(".desktop"));
}

function desktopFile(root, files) {
  const relative = desktopRelative(files);
  return relative ? fs.readFileSync(path.join(root, relative), "utf8") : undefined;
}

function desktopProblems(root, files) {
  const text = desktopFile(root, files);
  return text === undefined ? [] : checkDesktopEntry(text);
}

function desktopValidation(root, files, tools) {
  const relative = desktopRelative(files);
  if (!relative) return [];
  return desktopValidationProblems(
    tools.spawn("desktop-file-validate", [path.join(root, relative)], { encoding: "utf8" }),
  );
}

function metainfoRelative(files) {
  return files.includes(METAINFO_FILE)
    ? METAINFO_FILE
    : files.find((file) => file.endsWith(".metainfo.xml") || file.endsWith(".appdata.xml"));
}

function metainfoFile(root, files) {
  const relative = metainfoRelative(files);
  return relative ? fs.readFileSync(path.join(root, relative), "utf8") : undefined;
}

function appstreamValidation(root, files, tools) {
  const relative = metainfoRelative(files);
  if (!relative) return [];
  return appstreamValidationProblems(
    tools.spawn("appstreamcli", ["validate", "--no-net", path.join(root, relative)], { encoding: "utf8" })
  );
}


function lddCheck(binary, tools) {
  const result = tools.spawn("ldd", [binary], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  if (result.error) return [`ldd could not run on ${binary}: ${result.error.message}`];
  return lddProblems(`${result.stdout ?? ""}\n${result.stderr ?? ""}`, result.status).map(
    (problem) => `${path.basename(binary)}: ${problem}`,
  );
}

function versionCheck(binary, expectedVersion, tools) {
  const result = tools.spawn(binary, ["--version"], {
    encoding: "utf8",
    timeout: 15_000,
    killSignal: "SIGKILL",
    maxBuffer: 1024 * 1024,
  });
  return versionProblems(result, expectedVersion).map(
    (problem) => `${path.basename(binary)}: ${problem}`,
  );
}

function rpmGlibcProblems(requires) {
  return glibcCeilingProblems(parseGlibcVersions(requires), MAX_GLIBC, { label: "rpm requirements", allowEmpty: true });
}

function inspectDeb(file, scratch, arch, context, tools) {
  const root = path.join(scratch, "deb");
  fs.mkdirSync(root);
  tools.execFile("dpkg-deb", ["--extract", file, root]);
  const files = walk(root);
  const listing = parseDpkgContents(tools.execFile("dpkg-deb", ["--contents", file]));
  const binary = path.join(root, MAIN_BINARY);
  context.debDesktop = desktopFile(root, files);
  context.debMetaInfo = metainfoFile(root, files);
  return [
    ...checkDebControl(parseControl(tools.execFile("dpkg-deb", ["--field", file])), arch.deb),
    ...checkPayload(files),
    ...checkPayload(listing),
    ...desktopProblems(root, files),
    ...desktopValidation(root, files, tools),
    ...appstreamValidation(root, files, tools),
    ...versionCheck(binary, context.expectedVersion, tools),
    ...lddCheck(binary, tools),
    ...tools.glibc(binary),
  ];
}

function inspectRpm(file, scratch, arch, context, tools) {
  const query = (...args) => tools.execFile("rpm", ["--query", "--package", ...args, file]);
  const entries = parseRpmDump(query("--dump"));
  const requires = query("--requires");
  return [
    ...checkRpmPackage({ arch: query("--queryformat", "%{ARCH}").trim(), requires }, arch.rpm),
    ...checkPayload(entries.map((entry) => entry.path)),
    ...checkPayload(query("--list").split(/\r?\n/).filter(Boolean)),
    ...checkRpmDesktopMatchesDeb(entries, context.debDesktop),
    ...checkRpmMetaInfoMatchesDeb(entries, context.debMetaInfo),
    ...rpmGlibcProblems(requires),
  ];
}

function inspectAppImage(file, scratch, arch, context, tools) {
  const root = path.join(scratch, "appimage");
  fs.mkdirSync(root);
  fs.chmodSync(file, 0o755);
  tools.execFile(path.resolve(file), ["--appimage-extract"], { cwd: root, stdio: "pipe" });
  const extracted = path.join(root, "squashfs-root");
  const files = walk(extracted);
  const binary = path.join(extracted, MAIN_BINARY);
  return [
    ...checkPayload(files),
    ...desktopProblems(extracted, files),
    ...desktopValidation(extracted, files, tools),
    ...appstreamValidation(extracted, files, tools),
    ...versionCheck(binary, context.expectedVersion, tools),
    ...lddCheck(binary, tools),
    ...tools.glibc(binary),
  ];
}

const INSPECTORS = {
  deb: inspectDeb,
  rpm: inspectRpm,
  appimage: inspectAppImage,
};

// The deb comes before the rpm: the rpm's .desktop file is compared with the deb's.
const INSPECTION_ORDER = ["appimage", "deb", "rpm"];

/** The problems with the updater signature next to a package (`<package>.sig`): none when it exists and is not empty. */
export function signatureProblems(file) {
  const signature = `${file}.sig`;
  return fs.existsSync(signature) && fs.statSync(signature).size > 0
    ? []
    : [`${path.basename(signature)} is missing or empty: the release build must be made with the updater signing key`];
}

/** Inspects the bundles of one platform under `root`; returns one message per problem. */
export function verifyBundles(
  platformId,
  root,
  { signed = false, expectedVersion = workspaceVersion(REPO_CARGO), tools = {} } = {},
) {
  const arch = ARCHITECTURES[platformId];
  if (!arch) throw new Error(`unknown Linux platform '${platformId}' (expected ${Object.keys(ARCHITECTURES).join(" or ")})`);
  const scratch = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP ?? os.tmpdir(), "linux-bundles-"));
  const runtime = { ...defaultTools, ...tools };
  try {
    const context = { expectedVersion };
    const bundles = locateBundles(platformId, root).sort(
      (a, b) => INSPECTION_ORDER.indexOf(a.asset.dir) - INSPECTION_ORDER.indexOf(b.asset.dir)
    );
    return bundles.flatMap(({ asset, file }) => {
      const problems = [
        ...INSPECTORS[asset.dir](file, scratch, arch, context, runtime),
        ...(signed ? signatureProblems(file) : []),
      ];
      console.log(`${asset.dir} ${path.basename(file)}: ${problems.length ? `${problems.length} problem(s)` : "ok"}`);
      return problems.map((problem) => `${path.basename(file)}: ${problem}`);
    });
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [platform = "", ...options] = process.argv.slice(2);
    let signed = false;
    let expectedVersion;
    for (let index = 0; index < options.length; index += 1) {
      const option = options[index];
      if (option === "--signed") {
        signed = true;
      } else if (option === "--version") {
        expectedVersion = options[index + 1];
        if (!expectedVersion || expectedVersion.startsWith("--")) {
          throw new Error("--version requires a value");
        }
        index += 1;
      } else {
        throw new Error(`unknown option '${option}'`);
      }
    }
    const problems = verifyBundles(platform, process.cwd(), { signed, expectedVersion });
    for (const problem of problems) console.error(`::error::${problem}`);
    process.exit(problems.length ? 1 : 0);
  } catch (err) {
    console.error(`::error::${err.message}`);
    process.exit(1);
  }
}
