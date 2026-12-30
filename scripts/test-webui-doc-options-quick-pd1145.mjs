import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { loadUiModule } from "./test-support/load-ui-module.mjs";
import { createMemoryStorage, studioItem } from "./test-support/modules.mjs";
import { createRunHarness, p } from "./test-support/doc-run-harness.mjs";

// PD-1145: DOC 옵션 ▸ 빠른 실행 도구 모음 탭 한국어 실캡처 1:1 정렬과 실배선
// (명령 필터·구분 기호·추가/제거/순서·수정…·표시/위치/항상 레이블·원래대로 2단계·가져오기/내보내기·리본 위/아래 실시간 반영).

const REPO = fileURLToPath(new URL("../", import.meta.url));
const byId = (h, id) => h.document.getElementById(id);
const run = async (h, cmd) => {
  h.userClick(studioItem(h.document, cmd));
  await flushAsyncTurns(8);
};
const tab = async (h, name) => {
  h.userClick(h.document.querySelector(`#doc-options-dialog [data-opt-tab="${name}"]`));
  await flushAsyncTurns(3);
};
const confirm = async (h) => {
  h.userClick(byId(h, "btn-doc-opt-ok"));
  await flushAsyncTurns(6);
};
const pickFilter = async (h, value) => {
  const sel = byId(h, "doc-opt-quick-filter");
  sel.value = value;
  sel.dispatchEvent({ type: "change", bubbles: true });
  await flushAsyncTurns(3);
};

test("PD-1145 quick access tab matches Korean real captures with command filter, separator, modify, position, labels, reset menus and live toolbar", async () => {
  const h = await createRunHarness([p("빠른 실행 테스트 본문")]);
  const opts = h.host.__CONSORSOFFICE_DOC_OPTIONS__;
  await run(h, "doc-options");
  await tab(h, "quick");

  const panel = h.document.querySelector('#doc-options-dialog [data-opt-panel="quick"]');
  assert.ok(panel && !panel.hidden, "quick panel is active");
  assert.equal(panel.querySelector("legend")?.textContent?.trim(), "빠른 실행 도구 모음 사용자 지정");

  // Verified Korean labels and filter categories.
  assert.equal(byId(h, "btn-doc-opt-quick-add").textContent.trim(), "추가");
  assert.equal(byId(h, "btn-doc-opt-quick-remove").textContent.trim(), "제거");
  assert.equal(byId(h, "btn-doc-opt-quick-modify").textContent.trim(), "수정…");
  const filters = [...byId(h, "doc-opt-quick-filter").querySelectorAll("option")].map((o) => [o.value, o.textContent.trim()]);
  assert.deepEqual(filters, [
    ["popular", "많이 사용하는 명령"],
    ["notInRibbon", "리본 메뉴에 없는 명령"],
    ["all", "모든 명령"],
    ["fileTab", "파일 탭"],
    ["home", "홈 탭"],
    ["insert", "삽입 탭"],
    ["design", "디자인 탭"],
    ["layout", "레이아웃 탭"],
    ["reference", "참조 탭"],
    ["review", "검토 탭"],
    ["view", "보기 탭"],
    ["pen", "펜 탭"],
    ["ai", "AI 도구 탭"],
  ]);
  assert.equal(byId(h, "doc-opt-quick-scope").querySelector("option").textContent.trim(), "모든 문서(기본값)");
  assert.equal(byId(h, "doc-opt-quick-position").querySelectorAll("option").length, 2);
  assert.deepEqual(
    [...byId(h, "doc-opt-quick-position").querySelectorAll("option")].map((o) => [o.value, o.textContent.trim()]),
    [["above", "리본 위"], ["below", "리본 아래"]],
  );
  assert.equal(panel.querySelector('label[for="doc-opt-quick-position"]').textContent.trim(), "도구 모음 및 위치");
  assert.ok(panel.textContent.includes("빠른 실행 도구 모음 표시"));
  assert.ok(panel.textContent.includes("항상 명령 레이블 표시"));
  assert.equal(byId(h, "btn-doc-opt-quick-reset").textContent.trim(), "원래대로");
  assert.equal(byId(h, "btn-doc-opt-quick-reset-quick").textContent.trim(), "빠른 실행 도구 모음만 다시 설정");
  assert.equal(byId(h, "btn-doc-opt-quick-reset-all").textContent.trim(), "모든 사용자 지정 다시 설정");
  assert.equal(byId(h, "btn-doc-opt-quick-io").textContent.trim(), "가져오기/내보내기");
  assert.equal(byId(h, "btn-doc-opt-quick-import").textContent.trim(), "사용자 지정 파일 가져오기");
  assert.equal(byId(h, "btn-doc-opt-quick-export").textContent.trim(), "모든 사용자 지정 항목 내보내기");

  // Default active list shows the six default commands.
  const activeKeys = () => [...h.document.querySelectorAll("#doc-opt-quick-commands [data-quick-cmd-key]")].map((n) => n.dataset.quickCmdKey);
  assert.deepEqual(activeKeys(), ["new", "open", "save", "undo", "redo", "print"]);

  // Switching the filter to 모든 명령 shows the separator first and every catalog command.
  await pickFilter(h, "all");
  const allKeys = [...h.document.querySelectorAll("#doc-opt-quick-available [data-quick-cmd-key]")].map((n) => n.dataset.quickCmdKey);
  assert.equal(allKeys[0], "separator");
  assert.equal(h.document.querySelector('#doc-opt-quick-available [data-quick-cmd-key="separator"]').textContent.trim(), "구분 기호");
  assert.ok(allKeys.includes("insert.bookmark"), "catalog includes ribbon command outside the legacy quick list");
  await pickFilter(h, "fileTab");
  const fileKeys = [...h.document.querySelectorAll("#doc-opt-quick-available [data-quick-cmd-key]")].map((n) => n.dataset.quickCmdKey);
  assert.ok(fileKeys.includes("new") && fileKeys.includes("print") && !fileKeys.includes("cut"));

  // Separator can be added repeatedly; normal commands stay unique.
  await pickFilter(h, "all");
  h.userClick(h.document.querySelector('#doc-opt-quick-available [data-quick-cmd-key="separator"]'));
  await flushAsyncTurns(2);
  h.userClick(byId(h, "btn-doc-opt-quick-add"));
  await flushAsyncTurns(2);
  h.userClick(byId(h, "btn-doc-opt-quick-add"));
  await flushAsyncTurns(2);
  assert.deepEqual(activeKeys().slice(-2), ["separator", "separator"]);
  h.userClick(h.document.querySelector('#doc-opt-quick-available [data-quick-cmd-key="insert.bookmark"]'));
  h.userClick(byId(h, "btn-doc-opt-quick-add"));
  await flushAsyncTurns(2);
  assert.equal(activeKeys().at(-1), "insert.bookmark");
  assert.equal(byId(h, "btn-doc-opt-quick-add").disabled, true, "already active command cannot be added twice");

  // Selecting a separator disables 수정…; selecting a command opens the rename dialog.
  h.userClick(h.document.querySelector('#doc-opt-quick-commands [data-quick-cmd-key="separator"]'));
  await flushAsyncTurns(2);
  assert.equal(byId(h, "btn-doc-opt-quick-modify").disabled, true);
  const saveItem = h.document.querySelector('#doc-opt-quick-commands [data-quick-cmd-key="save"]');
  h.userClick(saveItem);
  await flushAsyncTurns(2);
  assert.equal(byId(h, "btn-doc-opt-quick-modify").disabled, false);
  h.userClick(byId(h, "btn-doc-opt-quick-modify"));
  await flushAsyncTurns(3);
  assert.equal(byId(h, "doc-opt-quick-modify-dialog").open, true);
  assert.equal(byId(h, "doc-opt-quick-modify-title").textContent.trim(), "명령 수정");
  assert.equal(byId(h, "doc-opt-quick-modify-input").value, "");
  byId(h, "doc-opt-quick-modify-input").value = "내 저장";
  h.userClick(byId(h, "btn-doc-opt-quick-modify-ok"));
  await flushAsyncTurns(3);
  assert.equal(byId(h, "doc-opt-quick-modify-dialog").open, false);
  assert.equal(h.document.querySelector('#doc-opt-quick-commands [data-quick-cmd-key="save"]').textContent.trim(), "내 저장");

  // Position below + always show labels.
  byId(h, "doc-opt-quick-position").value = "below";
  byId(h, "doc-opt-quick-labels").checked = true;
  await confirm(h);

  assert.equal(opts.quickToolbarPosition(), "below");
  assert.equal(opts.quickShowLabels(), true);
  assert.deepEqual(opts.quickLabels(), { save: "내 저장" });
  assert.deepEqual(opts.quickCommands().slice(-3), ["separator", "separator", "insert.bookmark"]);
  assert.equal(opts.getAll().quickToolbarPosition, "below");

  const titleGroup = h.document.querySelector("#eo-titlebar .eo-titlebar-quick");
  const belowBar = byId(h, "eo-quick-below");
  assert.equal(titleGroup.hidden, true, "titlebar quick bar hides when placed below the ribbon");
  assert.equal(belowBar.hidden, false, "quick bar renders below the ribbon");
  const belowKeys = [...belowBar.querySelectorAll("[data-eo-quick]")].map((b) => b.dataset.eoQuick);
  assert.equal(belowKeys[0], "new");
  assert.equal(belowKeys.at(-1), "insert.bookmark");
  assert.equal(belowBar.querySelectorAll("[data-eo-quick-sep]").length, 2, "separators render below the ribbon");
  assert.equal(belowBar.querySelector('[data-eo-quick="save"] .eo-quick-label').textContent, "내 저장");
  assert.equal(belowBar.querySelector('[data-eo-quick="open"] .eo-quick-label').textContent, "열기");
  assert.equal(belowBar.querySelector('[data-eo-quick="insert.bookmark"] .eo-quick-label').textContent, "책갈피");

  // The new-format command button actually invokes the live DOC command.
  h.userClick(belowBar.querySelector('[data-eo-quick="insert.bookmark"]'));
  await flushAsyncTurns(6);
  assert.equal(byId(h, "doc-bookmark-dialog").open, true, "below-ribbon QAT executes live DOC command");
  byId(h, "doc-bookmark-dialog").close?.();

  // The titlebar bar also gets labels and separators once moved back above.
  await run(h, "doc-options");
  await tab(h, "quick");
  byId(h, "doc-opt-quick-position").value = "above";
  await confirm(h);
  assert.equal(titleGroup.hidden, false);
  assert.equal(belowBar.hidden, true);
  assert.equal(titleGroup.classList.contains("eo-quick-with-labels"), true);
  assert.equal(titleGroup.querySelector('[data-eo-quick="save"] .eo-quick-label').textContent, "내 저장");
  assert.ok(titleGroup.querySelector("[data-eo-quick-sep]"));

  // Reset only the quick access toolbar restores defaults but keeps the custom label list? no: commands, labels, position, labels toggle.
  await run(h, "doc-options");
  await tab(h, "quick");
  h.userClick(byId(h, "btn-doc-opt-quick-reset"));
  await flushAsyncTurns(2);
  assert.equal(byId(h, "doc-opt-quick-reset-menu").hidden, false);
  h.userClick(byId(h, "btn-doc-opt-quick-reset-quick"));
  await flushAsyncTurns(3);
  assert.deepEqual(activeKeys(), ["new", "open", "save", "undo", "redo", "print"]);
  assert.equal(byId(h, "doc-opt-quick-position").value, "above");
  assert.equal(byId(h, "doc-opt-quick-labels").checked, false);
  await confirm(h);
  assert.equal(opts.quickToolbarPosition(), "above");
  assert.equal(opts.quickShowLabels(), false);
  assert.deepEqual(opts.quickLabels(), {});
  assert.deepEqual(opts.quickCommands(), ["new", "open", "save", "undo", "redo", "print"]);
  assert.equal(titleGroup.classList.contains("eo-quick-with-labels"), false);
  assert.equal(titleGroup.querySelector(".eo-quick-label"), null);
  assert.equal(titleGroup.querySelector("[data-eo-quick-sep]"), null);
  assert.equal(titleGroup.hidden, false);
});

test("PD-1145 quick toolbar settings persist, round-trip through import/export, and reset-all clears both tabs", async () => {
  const h = await createRunHarness([p("본문")]);
  const opts = h.host.__CONSORSOFFICE_DOC_OPTIONS__;

  await run(h, "doc-options");
  await tab(h, "quick");
  await pickFilter(h, "all");
  h.userClick(h.document.querySelector('#doc-opt-quick-available [data-quick-cmd-key="find"]'));
  h.userClick(byId(h, "btn-doc-opt-quick-add"));
  await flushAsyncTurns(2);
  byId(h, "doc-opt-quick-position").value = "below";
  byId(h, "doc-opt-quick-labels").checked = true;
  await confirm(h);

  assert.equal(opts.quickCommands().at(-1), "find");
  assert.equal(opts.quickToolbarPosition(), "below");
  assert.equal(opts.quickShowLabels(), true);

  const exported = opts.exportCustomizationJson();
  const parsed = JSON.parse(exported);
  assert.equal(parsed.quickToolbarPosition, "below");
  assert.equal(parsed.quickShowLabels, true);
  assert.equal(parsed.quickCommands.at(-1), "find");
  assert.deepEqual(parsed.quickLabels, {});

  // Reset all from the quick tab also clears ribbon customizations and quick extras.
  await run(h, "doc-options");
  await tab(h, "quick");
  h.userClick(byId(h, "btn-doc-opt-quick-reset"));
  await flushAsyncTurns(2);
  h.userClick(byId(h, "btn-doc-opt-quick-reset-all"));
  await flushAsyncTurns(3);
  await confirm(h);
  assert.equal(opts.quickToolbarPosition(), "above");
  assert.equal(opts.quickShowLabels(), false);
  assert.deepEqual(opts.quickCommands(), ["new", "open", "save", "undo", "redo", "print"]);

  // Importing the exported customization restores placement, labels toggle and command list.
  const ok = opts.importCustomizationJson(exported);
  assert.equal(ok.ok, true);
  assert.equal(opts.quickToolbarPosition(), "below");
  assert.equal(opts.quickShowLabels(), true);
  assert.equal(opts.quickCommands().at(-1), "find");
  assert.equal(byId(h, "eo-quick-below").hidden, false);
  assert.equal(h.document.querySelector("#eo-titlebar .eo-titlebar-quick").hidden, true);

  // Reset via the ribbon tab menu (모든 사용자 지정 다시 설정) also resets quick placement/labels.
  await run(h, "doc-options");
  await tab(h, "ribbon");
  h.userClick(byId(h, "btn-doc-opt-ribbon-reset"));
  await flushAsyncTurns(2);
  h.userClick(byId(h, "btn-doc-opt-ribbon-reset-all"));
  await flushAsyncTurns(3);
  await confirm(h);
  assert.equal(opts.quickToolbarPosition(), "above");
  assert.equal(opts.quickShowLabels(), false);
  assert.equal(byId(h, "eo-quick-below").hidden, true);
});

test("PD-1145 corrupt quick storage and import values fail closed to defaults", () => {
  const storage = createMemoryStorage({
    "consorsoffice.doc-options": JSON.stringify({
      quickCommands: ["new", "new", "separator", "separator", "bogus", 7, "save"],
      quickToolbarPosition: "sideways",
      quickShowLabels: "yes",
      quickLabels: { save: "저장!!", bogus: "나쁨", separator: "구분", open: "열기!" },
    }),
  });
  const env = {
    localStorage: storage,
    document: {
      documentElement: { dataset: {} },
      getElementById: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {},
    },
    CustomEvent: class { constructor(type) { this.type = type; } },
    dispatchEvent: () => {},
  };
  loadUiModule(path.join(REPO, "crates/consorsoffice-app/ui/doc-ribbon-custom.js"), env);
  loadUiModule(path.join(REPO, "crates/consorsoffice-app/ui/doc-options.js"), env);
  const api = env.__CONSORSOFFICE_DOC_OPTIONS__;
  const loaded = api.getAll();
  assert.deepEqual(loaded.quickCommands, ["new", "separator", "separator", "save"]);
  assert.equal(loaded.quickToolbarPosition, "above");
  assert.equal(loaded.quickShowLabels, false);
  assert.deepEqual(loaded.quickLabels, { save: "저장!!", open: "열기!" });

  assert.equal(
    api.importCustomizationJson(JSON.stringify({
      schema: "consorsoffice.ribbon-customization.v1",
      version: 1,
      ribbon: { tabs: [] },
      quickCommands: ["save", "sep-bad"],
      quickToolbarPosition: "sideways",
      quickShowLabels: true,
      quickLabels: { save: "내 저장", "bad key": "무시", separator: "무시" },
    })).ok,
    true,
  );
  const imported = api.getAll();
  assert.deepEqual(imported.quickCommands, ["save"], "unknown quick keys and duplicates are dropped");
  assert.equal(imported.quickToolbarPosition, "above", "invalid position falls back to above");
  assert.equal(imported.quickShowLabels, true);
  assert.deepEqual(imported.quickLabels, { save: "내 저장" }, "labels for separator or invalid keys are dropped");
});
