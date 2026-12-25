#!/usr/bin/env node
/**
 * Clean-container install and uninstall check of the built Linux packages (PD-697).
 *
 * `scripts/verify-linux-bundles.mjs` already checks the package contents, control metadata, desktop entry
 * fields, shared libraries and the GLIBC ceiling without installing anything. This script adds the missing
 * lifecycle check: each package is installed into a fresh container, the package manager must resolve its
 * declared runtime dependencies, the installed files and desktop/MIME registration are checked, the
 * package is removed, and no package-owned file or desktop database entry may remain. Every failure is
 * hard: a missing tool, a failed dependency resolution or install script, a timeout, an uninstall error
 * or any residue fails the gate.
 *
 * Images are pinned to the package baseline: `ubuntu:22.04` matches the build runner and GLIBC 2.35
 * ceiling, and the RPM container is pinned to the 44 release, which has GLIBC above 2.35 and still
 * provides `libxdo.so.3` required by the RPM (the 45 release moved to `libxdo.so.4`). Containers run with
 * `--rm`, mount only the package directory read-only and install without recommended or weak packages.
 * Logs are written to `linux-pkg-install-logs/<format>.log` for upload on failure.
 *
 * Usage: node scripts/verify-linux-pkg-install.mjs [--root <dir>] [--log-dir <dir>]
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { LINUX_ICON_NAME, NOTICES_FILE, PDF_FONT_FILES, REQUIRED_MIME_TYPES } from "./desktop-file-associations.mjs";
import { DESKTOP_FILE, MAIN_BINARY } from "./verify-linux-bundles.mjs";

export const CONTAINER_IMAGES = {
  deb: "ubuntu:22.04",
  rpm: "fedora:44",
};
export const LOG_DIR = "linux-pkg-install-logs";
export const CONTAINER_TIMEOUT_MS = 20 * 60 * 1000;
const MAX_OUTPUT_BYTES = 32 * 1024 * 1024;
const FORMATS = ["deb", "rpm"];
const MIME_TYPES = [...new Set(REQUIRED_MIME_TYPES.values())];
const MAIN_PATH = `/${MAIN_BINARY}`;
const DESKTOP_PATH = `/${DESKTOP_FILE}`;
const DESKTOP_NAME = path.posix.basename(DESKTOP_FILE);
const EXEC_NAME = path.posix.basename(MAIN_BINARY);

const compareCodeUnits = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const shellQuote = (value) => `'${String(value).replaceAll("'", `'\\''`)}'`;

function validateConstants() {
  for (const mime of MIME_TYPES) {
    if (!/^[A-Za-z0-9.+/-]+$/.test(mime)) throw new Error(`MIME type '${mime}' is not safe for the container script`);
  }
}

/** The bash program executed inside one fresh container after the package is mounted at /packages. */
export function containerScript(format) {
  validateConstants();
  const mimes = MIME_TYPES.map(shellQuote).join(" ");
  const fonts = PDF_FONT_FILES.map(shellQuote).join(" ");
  const installAndRemove =
    format === "deb"
      ? `export DEBIAN_FRONTEND=noninteractive
apt-get update -qq -o Acquire::Retries=3 -o Acquire::http::Timeout=30 -o Acquire::https::Timeout=30
apt-get install -y --no-install-recommends -o Acquire::Retries=3 "$PKG_FILE" desktop-file-utils
pkg="$(dpkg-deb -f "$PKG_FILE" Package)"`
      : `dnf install -y --setopt=install_weak_deps=False "$PKG_FILE" desktop-file-utils
pkg="$(rpm -qp --queryformat '%{NAME}' "$PKG_FILE")"`;
  const installedState =
    format === "deb"
      ? `if [ "$(dpkg-query -W -f='\${Status}' "$pkg")" != "install ok installed" ]; then
  echo "package $pkg is not in the installed state" >&2
  exit 1
fi`
      : `if ! rpm -q "$pkg" >/dev/null 2>&1; then
  echo "package $pkg is not installed" >&2
  exit 1
fi`;
  const listFiles =
    format === "deb"
      ? `dpkg-query -L "$pkg" | while IFS= read -r entry; do
  if [ ! -d "$entry" ]; then printf '%s\\n' "$entry"; fi
done > "$files"`
      : `rpm -ql "$pkg" | while IFS= read -r entry; do
  if [ ! -d "$entry" ]; then printf '%s\\n' "$entry"; fi
done > "$files"`;
  const remove =
    format === "deb"
      ? `apt-get purge -y -o Acquire::Retries=3 "$pkg"
if dpkg-query -s "$pkg" >/dev/null 2>&1; then
  echo "package $pkg is still registered after purge" >&2
  exit 1
fi`
      : `dnf remove -y "$pkg"
if rpm -q "$pkg" >/dev/null 2>&1; then
  echo "package $pkg is still registered after removal" >&2
  exit 1
fi`;
  return `set -euo pipefail
main_path=${shellQuote(MAIN_PATH)}
desktop_path=${shellQuote(DESKTOP_PATH)}
desktop_name=${shellQuote(DESKTOP_NAME)}
exec_name=${shellQuote(EXEC_NAME)}
icon_name=${shellQuote(LINUX_ICON_NAME)}
notices_file=${shellQuote(NOTICES_FILE)}
mime_types=(${mimes})
font_files=(${fonts})
files=/tmp/consorsoffice-package-files.txt

echo "== install $PKG_FILE"
${installAndRemove}

echo "== installed state, paths and executable permission"
${installedState}
if [ ! -x "$main_path" ]; then
  echo "installed binary is missing or not executable: $main_path" >&2
  exit 1
fi
if [ ! -f "$desktop_path" ]; then
  echo "installed desktop entry is missing: $desktop_path" >&2
  exit 1
fi
if [ ! -d /usr/share/icons/hicolor ]; then
  echo "installed icon theme directory is missing" >&2
  exit 1
fi
${listFiles}
if [ ! -s "$files" ]; then
  echo "package manager did not list any installed files for $pkg" >&2
  exit 1
fi
while IFS= read -r entry; do
  if [ ! -e "$entry" ] && [ ! -L "$entry" ]; then
    echo "installed path is missing: $entry" >&2
    exit 1
  fi
done < "$files"
if ! grep -Fxq "$main_path" "$files"; then
  echo "package file list does not contain $main_path" >&2
  exit 1
fi
if ! grep -Fxq "$desktop_path" "$files"; then
  echo "package file list does not contain $desktop_path" >&2
  exit 1
fi
shopt -s nullglob
icons=(/usr/share/icons/hicolor/*/apps/"$icon_name".*)
shopt -u nullglob
if [ "\${#icons[@]}" -eq 0 ]; then
  echo "installed icon is missing for $icon_name" >&2
  exit 1
fi
notices_path=""
while IFS= read -r entry; do
  case "$entry" in
    *"/$notices_file") notices_path="$entry" ;;
  esac
done < "$files"
if [ -z "$notices_path" ]; then
  echo "package file list does not contain $notices_file" >&2
  exit 1
fi
for font in "\${font_files[@]}"; do
  found=0
  while IFS= read -r entry; do
    case "$entry" in
      *"/$font") found=1 ;;
    esac
  done < "$files"
  if [ "$found" -ne 1 ]; then
    echo "package file list does not contain $font" >&2
    exit 1
  fi
done

echo "== desktop entry and MIME associations"
desktop-file-validate "$desktop_path"
if ! grep -Eq "^Exec=$exec_name([[:space:]]|$)" "$desktop_path"; then
  echo "$desktop_name does not execute the installed $exec_name binary" >&2
  exit 1
fi
if ! grep -Fxq "Icon=$icon_name" "$desktop_path"; then
  echo "$desktop_name does not declare Icon=$icon_name" >&2
  exit 1
fi
update-desktop-database /usr/share/applications
cache=/usr/share/applications/mimeinfo.cache
if [ ! -f "$cache" ]; then
  echo "desktop database was not generated: $cache" >&2
  exit 1
fi
for mime in "\${mime_types[@]}"; do
  if ! awk -v prefix="$mime=" -v desktop="$desktop_name" 'index($0, prefix) == 1 && index($0, desktop) > 0 { found = 1 } END { exit found ? 0 : 1 }' "$cache"; then
    echo "desktop entry $desktop_name is not registered for $mime" >&2
    exit 1
  fi
done

echo "== uninstall"
${remove}

echo "== residue"
while IFS= read -r entry; do
  if [ -e "$entry" ] || [ -L "$entry" ]; then
    echo "package file left behind after uninstall: $entry" >&2
    exit 1
  fi
done < "$files"
resource_dir="\${notices_path%/*}"
if [ -e "$resource_dir" ] || [ -L "$resource_dir" ]; then
  echo "resource directory left behind after uninstall: $resource_dir" >&2
  exit 1
fi
update-desktop-database /usr/share/applications
if [ -f "$cache" ] && grep -Fq "$desktop_name" "$cache"; then
  echo "desktop database still references $desktop_name after uninstall" >&2
  exit 1
fi
echo "== ok: $PKG_FILE"
`;
}

/** Docker arguments for one clean container; the package directory is mounted read-only. */
export function dockerArgs(format, packageFile) {
  if (!FORMATS.includes(format)) throw new Error(`unknown Linux package format '${format}'`);
  const absolute = path.resolve(packageFile);
  const mount = `${path.dirname(absolute)}:/packages:ro`;
  const env = ["--env", `PKG_FILE=/packages/${path.basename(absolute)}`];
  if (format === "deb") env.push("--env", "DEBIAN_FRONTEND=noninteractive");
  return [
    "run",
    "--rm",
    "--pull=missing",
    "--volume",
    mount,
    ...env,
    CONTAINER_IMAGES[format],
    "bash",
    "-c",
    containerScript(format),
  ];
}

/** The built packages under `target/release/bundle/<format>/`; more than one is a failure, never a pick. */
export function locatePackages(root) {
  const found = {};
  for (const format of FORMATS) {
    const dir = path.join(root, "target/release/bundle", format);
    const matches = fs.existsSync(dir)
      ? fs
          .readdirSync(dir, { withFileTypes: true })
          .filter((entry) => entry.isFile() && entry.name.endsWith(`.${format}`))
          .map((entry) => path.join(dir, entry.name))
          .sort(compareCodeUnits)
      : [];
    found[format] = matches;
  }
  return found;
}

function describeResult(result) {
  if (result.error) return `could not run docker: ${result.error.message}`;
  if (result.signal) return `docker exited by signal ${result.signal}`;
  if (result.status !== 0) {
    const tail = `${result.stderr ?? ""}\n${result.stdout ?? ""}`
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .slice(-5)
      .join(" | ");
    return `docker exited with status ${result.status}${tail ? `: ${tail}` : ""}`;
  }
  return "";
}

function writeLog(logDir, format, packageFile, result) {
  fs.mkdirSync(logDir, { recursive: true });
  const status = result.error
    ? `runner error: ${result.error.message}`
    : `status: ${result.status ?? "null"} signal: ${result.signal ?? "none"}`;
  const lines = [
    `format: ${format}`,
    `package: ${path.basename(packageFile)}`,
    `image: ${CONTAINER_IMAGES[format]}`,
    status,
    "--- stdout ---",
    result.stdout ?? "",
    "--- stderr ---",
    result.stderr ?? "",
    "",
  ];
  fs.writeFileSync(path.join(logDir, `${format}.log`), lines.join("\n"));
}

function defaultRun(command, args, options) {
  return spawnSync(command, args, options);
}

/**
 * Runs the install/uninstall gate for every built package under `root`.
 * Returns one problem string per failure; empty means both containers passed.
 */
export function verifyLinuxPackageInstall({
  root = process.cwd(),
  logDir = path.join(root, LOG_DIR),
  run = defaultRun,
  timeoutMs = CONTAINER_TIMEOUT_MS,
} = {}) {
  const problems = [];
  const packages = locatePackages(root);
  for (const format of FORMATS) {
    const matches = packages[format];
    if (matches.length !== 1) {
      problems.push(`expected exactly one .${format} under target/release/bundle/${format}, found ${matches.length}`);
      continue;
    }
    const packageFile = matches[0];
    const args = dockerArgs(format, packageFile);
    let result;
    try {
      result = run("docker", args, {
        encoding: "utf8",
        timeout: timeoutMs,
        killSignal: "SIGKILL",
        maxBuffer: MAX_OUTPUT_BYTES,
      });
    } catch (err) {
      result = { status: null, signal: null, stdout: "", stderr: "", error: err };
    }
    result = { status: 0, signal: null, stdout: "", stderr: "", ...result };
    if (result.error?.code === "ETIMEDOUT" || result.timedOut === true) {
      result.error = result.error ?? new Error(`docker timed out after ${timeoutMs} ms`);
    }
    writeLog(logDir, format, packageFile, result);
    const failure = describeResult(result);
    if (failure) {
      problems.push(`${path.basename(packageFile)}: ${failure}`);
      console.error(`${format} ${path.basename(packageFile)}: ${failure}`);
    } else {
      console.log(`${format} ${path.basename(packageFile)}: install, desktop registration and uninstall clean`);
    }
  }
  return problems;
}

function parseCliArgs(argv) {
  const opts = { root: process.cwd(), logDir: "" };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const takeDirectory = () => {
      const value = argv[++index];
      if (!value || value.startsWith("--")) throw new Error(`${arg} requires a directory`);
      return value;
    };
    if (arg === "--root") opts.root = takeDirectory();
    else if (arg === "--log-dir") opts.logDir = takeDirectory();
    else throw new Error(`unknown option '${arg}'`);
  }
  return { root: path.resolve(opts.root), logDir: opts.logDir ? path.resolve(opts.logDir) : path.join(path.resolve(opts.root), LOG_DIR) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const opts = parseCliArgs(process.argv.slice(2));
    const problems = verifyLinuxPackageInstall(opts);
    for (const problem of problems) console.error(`::error::${problem}`);
    process.exit(problems.length ? 1 : 0);
  } catch (err) {
    console.error(`::error::${err.message}`);
    process.exit(1);
  }
}
