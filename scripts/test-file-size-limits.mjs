import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";

// The size limits a file meets on its way in (PD-150): the page checks before it sends, the engine
// checks what it receives. The two sides have to name the same numbers, so this reads both.

const read = (relative) => readText(fileURLToPath(new URL(relative, import.meta.url)));
const FILE_OPEN_JS = read("../crates/consorsoffice-app/ui/file-open.js");
const HWP_SESSION_JS = read("../crates/consorsoffice-app/ui/hwp-session.js");
const CONVERT_OPEN_RS = read("../crates/consorsoffice-app/src/convert_open.rs");
const INGEST_GATE_RS = read("../crates/consorsoffice-formats/src/ingest_gate.rs");
const WINDOWS_RS = read("../crates/consorsoffice-desktop/src/windows.rs");
const WINDOW_COMMANDS_RS = read("../crates/consorsoffice-desktop/src/window_commands.rs");
const MIB = 1024 * 1024;

const constant = (source, pattern, what) => {
  const match = pattern.exec(source);
  assert.ok(match, `${what} not found`);
  return Number(match[1]) * MIB;
};

test("the page's source limit for files sent through IPC equals the engine's", () => {
  const page = constant(FILE_OPEN_JS, /const MAX_FILE_BYTES = (\d+) \* 1024 \* 1024;/, "file-open.js MAX_FILE_BYTES");
  const engine = constant(CONVERT_OPEN_RS, /const MAX_SOURCE_BYTES: usize = (\d+) \* 1_048_576;/, "convert_open.rs MAX_SOURCE_BYTES");
  assert.equal(page, engine);
  assert.match(FILE_OPEN_JS, new RegExp(`const MAX_FILE_LABEL = "${page / MIB} MiB";`), "the label names the same number");
});

test("the Hangul editor limit is one number in both page files", () => {
  const fileOpen = constant(FILE_OPEN_JS, /const MAX_HWP_BYTES = (\d+) \* 1024 \* 1024;/, "file-open.js MAX_HWP_BYTES");
  const session = constant(HWP_SESSION_JS, /const MAX_HWP_BYTES = (\d+) \* 1024 \* 1024;/, "hwp-session.js MAX_HWP_BYTES");
  assert.equal(fileOpen, session);
  for (const source of [FILE_OPEN_JS, HWP_SESSION_JS]) {
    assert.match(source, new RegExp(`const MAX_HWP_LABEL = "${fileOpen / MIB} MiB";`));
  }
});

// The shell reads a file whole before the page sees it, so it applies the page's limit of the window
// kind first: a larger file is refused there, not after being read, encoded and copied (PD-177).
test("the shell's open limits equal the page's limits of the same kind", () => {
  const hwp = constant(WINDOWS_RS, /const MAX_HWP_OPEN_BYTES: u64 = (\d+) \* 1_048_576;/, "windows.rs MAX_HWP_OPEN_BYTES");
  const engine = constant(WINDOWS_RS, /const MAX_ENGINE_OPEN_BYTES: u64 = (\d+) \* 1_048_576;/, "windows.rs MAX_ENGINE_OPEN_BYTES");
  assert.equal(hwp, constant(FILE_OPEN_JS, /const MAX_HWP_BYTES = (\d+) \* 1024 \* 1024;/, "file-open.js MAX_HWP_BYTES"));
  assert.equal(engine, constant(FILE_OPEN_JS, /const MAX_FILE_BYTES = (\d+) \* 1024 \* 1024;/, "file-open.js MAX_FILE_BYTES"));
  assert.equal(engine, constant(CONVERT_OPEN_RS, /const MAX_SOURCE_BYTES: usize = (\d+) \* 1_048_576;/, "convert_open.rs MAX_SOURCE_BYTES"));
});

test("the engine upload compression gate uses the same open input limit", () => {
  const gate = constant(INGEST_GATE_RS, /pub const MAX_OPEN_INPUT_BYTES: usize = (\d+) \* 1024 \* 1024;/, "ingest_gate.rs MAX_OPEN_INPUT_BYTES");
  assert.equal(gate, constant(CONVERT_OPEN_RS, /const MAX_SOURCE_BYTES: usize = (\d+) \* 1_048_576;/, "convert_open.rs MAX_SOURCE_BYTES"));
});

// A file the page's picker or a drop accepts must map to a window kind in the shell and a format on
// the page: the three extension lists are one contract.
test("the page's format table and picker extensions equal the shell's open window kinds", () => {
  const byName = (a, b) => a.localeCompare(b);
  const strings = (block) => [...block.matchAll(/"([a-z0-9]+)"/g)].map((m) => m[1]);
  const supportedBlock = /const SUPPORTED_EXTENSIONS = \[([\s\S]*?)\];/.exec(FILE_OPEN_JS);
  const packageBlock = /const PACKAGE_EXTENSIONS = \[([\s\S]*?)\];/.exec(FILE_OPEN_JS);
  assert.ok(supportedBlock && packageBlock, "file-open.js extension lists found");
  const page = [...strings(supportedBlock[1]), ...strings(packageBlock[1])].sort(byName);
  const formatBlock = /const EXT_TO_FORMAT = Object\.freeze\(\{([\s\S]*?)\}\);/.exec(FILE_OPEN_JS);
  assert.ok(formatBlock, "file-open.js EXT_TO_FORMAT found");
  const formats = [...formatBlock[1].matchAll(/(?:^|[,{])\s*(?:([a-z0-9]+)|"([a-z0-9]+)")\s*:/g)].map((m) => m[1] ?? m[2]).sort(byName);
  assert.deepEqual(formats, [...strings(supportedBlock[1])].sort(byName), "every supported extension has one format and only those do");

  const kindFn = /pub fn for_extension\(ext: &str\) -> Option<Self> \{([\s\S]*?)\n    \}/.exec(WINDOWS_RS);
  assert.ok(kindFn, "windows.rs WindowKind::for_extension found");
  const shellKinds = [...kindFn[1].matchAll(/b"([a-z0-9]+)"/g)].map((m) => m[1]).sort(byName);
  assert.deepEqual(shellKinds, page, "the shell opens exactly the extensions the page accepts");

  const dialog = /pub\(crate\) const OPEN_DIALOG_EXTENSIONS: &\[&str\] = &\[([\s\S]*?)\];/.exec(WINDOW_COMMANDS_RS);
  assert.ok(dialog, "window_commands.rs OPEN_DIALOG_EXTENSIONS found");
  const dialogExts = [...dialog[1].matchAll(/"([a-z0-9]+)"/g)].map((m) => m[1]).sort(byName);
  assert.deepEqual(dialogExts, page, "the native open dialog offers exactly the supported extensions");
});
