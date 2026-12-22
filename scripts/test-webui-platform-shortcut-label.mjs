import assert from "node:assert/strict";
import test from "node:test";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { createMemoryStorage, typeIntoDocParagraph } from "./test-support/modules.mjs";

// Platform shortcut text of the copilot tooltip (pages-ui) and the large workbook autosave status (workspace-session).

async function openDoc(platform, win) {
  const harness = await createWorkspaceHarness({
    search: `?module=DOC&win=${win}`,
    platform,
    localStorage: createMemoryStorage(),
  });
  await flushAsyncTurns(10);
  return harness;
}

test("the copilot tooltip names the macOS shortcut on macOS and Ctrl elsewhere", async () => {
  const mac = await openDoc("MacIntel", "platform-copilot-mac");
  const macButton = mac.document.getElementById("btn-copilot-toggle");
  assert.equal(macButton.getAttribute("title"), "코파일럿 (⇧⌘K)");
  assert.equal(macButton.getAttribute("aria-label"), "코파일럿");

  mac.document.getElementById("doc-editor").dataset.eoDocFlavor = "pages";
  mac.document.defaultView.__CONSORSOFFICE_ACTIVATE_MODULE__("DOC");
  await flushAsyncTurns(10);
  assert.equal(macButton.getAttribute("title"), "코파일럿", "the Pages window gives ⇧⌘K to 주석 추가");

  const win = await openDoc("Win32", "platform-copilot-win");
  assert.equal(win.document.getElementById("btn-copilot-toggle").getAttribute("title"), "코파일럿 (Ctrl+Shift+K)");
});

async function largeSheetSkipFeedback(platform, win) {
  const harness = await openDoc(platform, win);
  const cells = Object.create(null);
  for (let row = 1; row <= 1000; row += 1) {
    for (const col of "ABCDEFGHIJKLMNOPQRSTUVWXY") cells[`${col}${row}`] = { value: "1" };
  }
  harness.host.__CONSORSOFFICE_SHEET_CONTROLLER__.replaceLiveSheetDataStore({ Sheet1: cells }, { Sheet1: 1000 });
  typeIntoDocParagraph(harness.document, "대형 시트 전환");
  harness.advanceTimers(3000);
  await flushAsyncTurns(10);
  return harness.document.getElementById("status-command-feedback").textContent;
}

test("the large workbook autosave skip names the platform save key", async () => {
  assert.equal(
    await largeSheetSkipFeedback("MacIntel", "platform-big-mac"),
    "큰 시트(셀 2만 개 초과)는 자동 저장하지 않습니다. 저장(⌘S)으로 보관하세요"
  );
  assert.equal(
    await largeSheetSkipFeedback("Win32", "platform-big-win"),
    "큰 시트(셀 2만 개 초과)는 자동 저장하지 않습니다. 저장(Ctrl+S)으로 보관하세요"
  );
});
