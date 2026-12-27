import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";
import { readText } from "./test-support/read-text.mjs";
import { KNOWN_VACANT_PD_NUMBERS } from "./policy-decisions-contract.mjs";

// PD-1056: platform print-source hardening (Linux CUPS tray listing with an explicit reason,
// Windows tray/error helpers, macOS feed-pair tests) and HWPX preservation of textDirection
// and docGrid.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const READ = (rel) => readText(path.join(REPO, rel));
const PRINT_SOURCES = READ("crates/consorsoffice-desktop/src/print_sources.rs");
const HWPX_PARTS = READ("crates/consorsoffice-formats/src/hwp_engine/hwpx_parts.rs");
const HWPX_CODEC = READ("crates/consorsoffice-formats/src/hwp_engine/hwpx.rs");
const HWPX_FRAME = READ("crates/consorsoffice-formats/src/hwp_engine/hwpx_rich/frame.rs");
const PAGE_SETUP_TEST = READ("crates/consorsoffice-formats/tests/format_doc/page_setup.rs");
const POLICY = READ("docs/policy-decisions.md");
const OFFICE_PARITY = READ("docs/office-parity.md");
const DOC_PARITY = READ("docs/parity/doc.md");
const DESIGN_SYSTEM = READ("docs/design-system.md");
const WEIGHTS = JSON.parse(READ("scripts/node-test-weights.json"));

const byId = (h, id) => h.document.getElementById(id);
const fire = (el, type = "change") => el.dispatchEvent({ type, target: el, bubbles: true });

function mockBridge(h, handler = () => null) {
  const bridge = h.host.__CONSORSOFFICE_DESKTOP_BRIDGE__;
  const saved = { isAvailable: bridge.isAvailable, windowCommand: bridge.windowCommand };
  bridge.isAvailable = () => true;
  bridge.windowCommand = async (key, args) => handler(key, args);
  return {
    restore() {
      bridge.isAvailable = saved.isAvailable;
      bridge.windowCommand = saved.windowCommand;
    },
  };
}

async function openDoc(win) {
  const h = await createWorkspaceHarness({ search: `?module=DOC&win=${win}` });
  await flushAsyncTurns(8);
  h.editor = byId(h, "doc-editor");
  h.editor.innerHTML = "<p>첫 문단</p><p>둘째 문단</p>";
  h.host.__CONSORSOFFICE_DOC_PAGES__.layoutNow();
  return h;
}

async function openPageSetup(h) {
  h.userClick(studioItem(h.document, "layout-paper"));
  await flushAsyncTurns(6);
  return byId(h, "doc-page-setup-dialog");
}

test("PD-1056 static contract: Linux tray listing, platform errors and HWPX flow round-trip", () => {
  for (const token of [
    "LPDEST",
    "lpstat",
    "\"PRINTER\"",
    "MediaSource",
    "run_lpoptions",
    "linux_source_info",
    "Linux의 GTK 인쇄 대화상자는 용지함을 대화상자 안에서 고르며",
    "미리 적용할 수 없습니다",
    "프린터 드라이버에서 용지함 정보를 읽지 못했습니다.",
    "tray_entries",
    "windows_source_info",
    "feed_pair",
    "macos_feed_pair_maps_bins_and_falls_back_the_secondary_to_the_first",
    "linux_default_printer_prefers_environment_then_lpstat",
    "windows_source_info_reports_driver_errors_and_empty_trays",
  ]) {
    assert.ok(PRINT_SOURCES.includes(token), `print_sources.rs has ${token}`);
  }
  for (const token of ["RichTextDirection", "RichDocGrid", "hwpx_grid_values", "textDirection=\\\"{text_direction}\\\"", "lineGrid=\\\"{line_grid}\\\""]) {
    assert.ok(HWPX_PARTS.includes(token), `hwpx_parts.rs has ${token}`);
  }
  for (const token of ["text_direction", "doc_grid"]) {
    assert.ok(HWPX_CODEC.includes(token), `hwpx_codec.rs has ${token}`);
  }
  for (const token of ["textDirection", "doc_grid_from_hwpx", "lineGrid", "charGrid"]) {
    assert.ok(HWPX_FRAME.includes(token), `rich_read_hwpx/frame.rs has ${token}`);
  }
  for (const token of ["custom_doc_grid_pitches_and_char_space_round_trip_in_docx", "text_direction_and_doc_grid_round_trip_in_hwpx", "w:charSpace=\\\"270\\\"", "lineGrid=\\\"2400\\\" charGrid=\\\"1350\\\""]) {
    assert.ok(PAGE_SETUP_TEST.includes(token), `page_setup.rs has ${token}`);
  }
  assert.match(POLICY, /## PD-1056: DOC 페이지 설정 잔여 보강/);
  assert.match(OFFICE_PARITY, /PD-1056/);
  assert.match(DOC_PARITY, /PD-1056/);
  assert.match(DESIGN_SYSTEM, /PD-1056/);
  assert.equal(WEIGHTS["test-webui-modal-doc-9-page-setup-pd1056.mjs"], 1);
  assert.ok(!KNOWN_VACANT_PD_NUMBERS.has(1056), "PD-1056 is a real section");
});

test("PD-1056: Linux lists CUPS trays, shows the unapplied reason, and keeps the selected bins", async () => {
  const reason = "Linux의 GTK 인쇄 대화상자는 용지함을 대화상자 안에서 고르며, 셸이 고른 용지함을 미리 적용할 수 없습니다.";
  const h = await openDoc("w-pd1056-linux");
  const bridge = mockBridge(h, (key) => {
    if (key === "listPaperSources") {
      return {
        platform: "linux",
        supported: false,
        reason,
        printer: "Office_Laser",
        trays: [
          { id: 1, name: "Tray 1", default: true },
          { id: 2, name: "Tray 2", default: false },
        ],
      };
    }
    return undefined;
  });
  try {
    await openPageSetup(h);
    await flushAsyncTurns(4);
    h.userClick(byId(h, "doc-ps-tab-paper"));
    const first = byId(h, "doc-ps-source-first");
    const other = byId(h, "doc-ps-source-other");
    const options = [...first.querySelectorAll("option")].map((o) => [o.value, o.textContent]);
    assert.deepEqual(options, [
      ["0", "기본 용지함"],
      ["1", "Tray 1"],
      ["2", "Tray 2"],
    ]);
    assert.equal(
      [...first.querySelectorAll("option")].find((o) => o.value === "1").dataset.eoDefault,
      "true"
    );
    assert.equal(first.title, reason);
    assert.equal(other.title, reason);
    first.value = "2";
    fire(first);
    other.value = "1";
    fire(other);
    h.userClick(byId(h, "btn-doc-ps-apply"));
    await flushAsyncTurns(6);
    const meta = h.host.__CONSORSOFFICE_SAVE_DOC_META__.readWordMeta(
      h.editor.dataset.eoWordMeta
    );
    assert.deepEqual(meta.paperSource, { first: 2, other: 1 });
    const payload = h.host.__CONSORSOFFICE_DOC_PAGE_SETUP_CORE__.payloadOf(
      h.editor.dataset.eoPage,
      h.editor.dataset.eoWordMeta
    );
    assert.deepEqual(payload.pageSetup.paperSource, { first: 2, other: 1 });
  } finally {
    bridge.restore();
  }
});
