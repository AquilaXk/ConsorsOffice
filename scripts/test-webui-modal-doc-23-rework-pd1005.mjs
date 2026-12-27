import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";
import { createRunHarness, p } from "./test-support/doc-run-harness.mjs";
import { readText } from "./test-support/read-text.mjs";
import { designDocViolations, readTokenMap, tokenPx } from "./design-tokens.mjs";

// 모달 전수 매칭 배치 23 참조 앱 기준 재작업 (PD-1005):
// 페이지 색, 문서 개요/탐색, WordArt 갤러리의 구조·문구·동작 계약.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TOKENS = readText(path.join(REPO, "crates/consorsoffice-app/ui/tokens.css"));
const SHELL = readText(path.join(REPO, "crates/consorsoffice-app/ui/shell.css"));
const DESIGN_SYSTEM = readText(path.join(REPO, "docs/design-system.md"));
const POLICY = readText(path.join(REPO, "docs/policy-decisions.md"));
const PARITY = readText(path.join(REPO, "docs/parity/doc.md"));
const WEIGHTS = JSON.parse(readText(path.join(REPO, "scripts/node-test-weights.json")));

const byId = (h, id) => h.document.getElementById(id);

test("PD-1005 defines batch 23 width tokens (sm/md/lg/full) and aligns design doc", () => {
  const tokens = readTokenMap(TOKENS);
  assert.equal(tokenPx(tokens, "--control-inset-sm"), 10);
  assert.equal(tokenPx(tokens, "--modal-doc-box-width-sm"), 88);
  assert.equal(tokenPx(tokens, "--modal-doc-box-width-md"), 136);
  assert.equal(tokenPx(tokens, "--modal-doc-box-width-lg"), 200);
  assert.equal(TOKENS.includes("--modal-doc-box-width-short"), false);
  assert.equal(TOKENS.includes("--modal-doc-box-width-medium"), false);
  assert.deepEqual(designDocViolations(DESIGN_SYSTEM, TOKENS), []);
});

test("PD-1005 page color dialog exposes direct 색 없음 button, synced aria-pressed, and aligned picture labels", async () => {
  const h = await createRunHarness([p("본문")]);
  h.editor.dataset.eoWordMeta = JSON.stringify({ pageColor: "4472C4" });
  assert.equal(h.host.__CONSORSOFFICE_NATIVE_MENU__("page:doc-page-color"), true);
  await flushAsyncTurns(4);
  const dialog = byId(h, "doc-page-color-dialog");
  assert.equal(dialog.open, true);
  const noneBtn = byId(h, "btn-doc-pc-none");
  assert.ok(noneBtn);
  assert.equal(noneBtn.textContent.trim(), "색 없음");
  assert.equal(noneBtn.getAttribute("aria-pressed"), "false");
  h.userClick(noneBtn);
  await flushAsyncTurns(2);
  assert.equal(noneBtn.getAttribute("aria-pressed"), "true");
  assert.equal(byId(h, "doc-pc-color").value, "#ffffff");
  h.userClick(byId(h, "btn-doc-pc-ok"));
  await flushAsyncTurns(4);
  assert.equal(h.host.__CONSORSOFFICE_SAVE_DOC_META__.collectDocAnnotations(h.editor).pageColor, undefined);

  assert.equal(h.host.__CONSORSOFFICE_NATIVE_MENU__("page:doc-page-color"), true);
  await flushAsyncTurns(4);
  assert.equal(byId(h, "btn-doc-pc-none").getAttribute("aria-pressed"), "true");
  h.userClick(byId(h, "doc-pc-tab-picture"));
  await flushAsyncTurns(2);
  assert.deepEqual(
    Array.from(dialog.querySelectorAll("#doc-pc-pane-picture .dialog-label"), (el) => el.textContent.trim()),
    ["그림:", "파일:", "예제:"],
  );
  assert.equal(byId(h, "btn-doc-pc-file").textContent.trim(), "그림 선택…");
  assert.deepEqual(
    Array.from(dialog.querySelectorAll(".dialog-footer .dialog-btn"), (el) => el.textContent.trim()),
    ["취소", "확인"],
  );
  h.userClick(dialog.querySelector(".dialog-footer [data-dialog-close]"));
  await flushAsyncTurns(2);
});

test("PD-1005 outline navigation pane shows title/close, 3 tabs, shared search, disclosure toggle, and page cards", async () => {
  const h = await createRunHarness([
    { tag: "h1", children: ["1장 개요"] },
    { tag: "h2", children: ["1.1 배경"] },
    p("본문 첫째 문단입니다."),
    { tag: "h1", children: ["2장 결론"] },
  ]);
  h.userClick(studioItem(h.document, "view-outline"));
  await flushAsyncTurns(4);
  const dialog = byId(h, "outline-dialog");
  assert.equal(dialog.open, true);
  assert.equal(dialog.classList.contains("doc-outline"), true);
  assert.equal(byId(h, "outline-dialog-title").textContent, "탐색");
  assert.ok(dialog.querySelector(".dialog-title .dialog-close"));
  assert.doesNotMatch(SHELL, /#outline-dialog\.doc-outline \.dialog-title[^{]*\{[^}]*display:\s*none/);
  assert.equal(byId(h, "doc-nav-search-row").hidden, false);
  assert.deepEqual(
    Array.from(byId(h, "doc-nav-tabs").querySelectorAll(".dialog-tab"), (el) => el.textContent.trim()),
    ["제목", "페이지", "결과"],
  );

  // Heading disclosure collapses and expands child headings while keeping li.textContent clean.
  const rowsBefore = Array.from(byId(h, "outline-list").querySelectorAll(".outline-item"));
  assert.deepEqual(rowsBefore.map((el) => el.textContent), ["1장 개요", "1.1 배경", "2장 결론"]);
  const toggle = rowsBefore[0].querySelector(".outline-disclosure");
  assert.ok(toggle);
  assert.equal(toggle.getAttribute("aria-expanded"), "true");
  assert.equal(toggle.querySelector(".eo-chevron").classList.contains("eo-chevron-right"), false);
  h.userClick(toggle);
  await flushAsyncTurns(2);
  const rowsCollapsed = Array.from(byId(h, "outline-list").querySelectorAll(".outline-item"));
  assert.deepEqual(rowsCollapsed.map((el) => el.textContent), ["1장 개요", "2장 결론"]);
  const toggleAfter = rowsCollapsed[0].querySelector(".outline-disclosure");
  assert.equal(toggleAfter.getAttribute("aria-expanded"), "false");
  assert.equal(toggleAfter.querySelector(".eo-chevron").classList.contains("eo-chevron-right"), true);
  h.userClick(toggleAfter);
  await flushAsyncTurns(2);
  assert.equal(byId(h, "outline-list").querySelectorAll(".outline-item").length, 3);

  // Pages tab renders page cards and clicking marks active.
  h.userClick(byId(h, "doc-nav-tab-pages"));
  await flushAsyncTurns(2);
  assert.equal(byId(h, "doc-nav-pane-pages").hidden, false);
  const pageCards = Array.from(byId(h, "doc-nav-pages-list").querySelectorAll(".outline-page-item"));
  assert.ok(pageCards.length >= 1);
  assert.equal(pageCards[0].querySelector(".outline-page-num").textContent, "1");
  h.userClick(pageCards[0]);
  await flushAsyncTurns(1);
  assert.equal(pageCards[0].getAttribute("aria-selected"), "true");

  // Typing in shared search input switches automatically to the results tab.
  const search = byId(h, "doc-nav-search-input");
  search.value = "본문";
  search.dispatchEvent({ type: "input", target: search, bubbles: true });
  await flushAsyncTurns(2);
  assert.equal(byId(h, "doc-nav-tab-results").getAttribute("aria-selected"), "true");
  assert.equal(byId(h, "doc-nav-pane-results").hidden, false);
  assert.equal(byId(h, "doc-nav-search-count").textContent, "1개 결과");
});

test("PD-1005 WordArt gallery shows 15 A tiles without tile labels and supports close button, Cancel, backdrop and Escape", async () => {
  const h = await createRunHarness([p("본문")]);
  assert.equal(h.host.__CONSORSOFFICE_NATIVE_MENU__("insert:doc-wordart"), true);
  await flushAsyncTurns(4);
  const dialog = byId(h, "doc-wa-gallery");
  assert.equal(dialog.open, true);
  assert.equal(byId(h, "doc-wa-gallery-title").textContent, "WordArt");
  const tiles = Array.from(byId(h, "doc-wa-grid").querySelectorAll(".slide-wa-style"));
  assert.equal(tiles.length, 15);
  assert.ok(tiles.every((t) => t.querySelector(".slide-wa-sample")?.textContent === "A"));
  assert.equal(dialog.querySelectorAll(".slide-wa-label").length, 0);

  // Close via title close button.
  h.userClick(dialog.querySelector(".dialog-title .dialog-close"));
  await flushAsyncTurns(2);
  assert.equal(dialog.open, false);

  // Close via footer Cancel button.
  assert.equal(h.host.__CONSORSOFFICE_NATIVE_MENU__("insert:doc-wordart"), true);
  await flushAsyncTurns(4);
  assert.equal(dialog.open, true);
  h.userClick(dialog.querySelector(".dialog-footer [data-dialog-close]"));
  await flushAsyncTurns(2);
  assert.equal(dialog.open, false);

  // Close via backdrop click (target === dialog).
  assert.equal(h.host.__CONSORSOFFICE_NATIVE_MENU__("insert:doc-wordart"), true);
  await flushAsyncTurns(4);
  assert.equal(dialog.open, true);
  dialog.dispatchEvent({ type: "click", target: dialog, bubbles: true });
  await flushAsyncTurns(2);
  assert.equal(dialog.open, false);

  // Close via Escape.
  assert.equal(h.host.__CONSORSOFFICE_NATIVE_MENU__("insert:doc-wordart"), true);
  await flushAsyncTurns(4);
  const esc = new Event("keydown", { bubbles: true });
  Object.defineProperty(esc, "key", { value: "Escape" });
  h.document.dispatchEvent(esc);
  await flushAsyncTurns(2);
  assert.equal(dialog.open, false);
});

test("PD-1005 policy entry, weight, and doc parity rows are registered", () => {
  assert.match(POLICY, /^## PD-1005:/m);
  assert.match(POLICY, /- \*\*Decision \(`PD-1005`\)\*\*/);
  assert.ok(Number.isFinite(WEIGHTS["test-webui-modal-doc-23-rework-pd1005.mjs"]) && WEIGHTS["test-webui-modal-doc-23-rework-pd1005.mjs"] >= 1);
  assert.equal((PARITY.match(/PD-1005/g) ?? []).length >= 3, true);
});
