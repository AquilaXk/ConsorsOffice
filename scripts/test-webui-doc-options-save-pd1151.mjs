import test from "node:test";
import assert from "node:assert/strict";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { createMemoryStorage, studioItem } from "./test-support/modules.mjs";
import { createRunHarness, p } from "./test-support/doc-run-harness.mjs";

// PD-1151: DOC 옵션 ▸ 저장 탭 한국어 실캡처 대조 (문서 저장·오프라인 편집 옵션·캐시 설정),
// 새 저장 항목의 영속화·Fail-Closed·캐시 삭제 버튼·글꼴 포함 하위 체크 활성 연동.

const DOC_OPTIONS_KEY = "consorsoffice.doc-options";
const RECOVERY_INDEX_KEY = "consorsoffice.workspace.recovery.index.v1";
const RECOVERY_ITEM_KEY = "consorsoffice.workspace.autosave.v1.rec-a";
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
const cancel = async (h) => {
  h.userClick(h.document.querySelector("#doc-options-dialog .dialog-footer [data-dialog-close]"));
  await flushAsyncTurns(4);
};
const optionsOf = (h, id) =>
  [...byId(h, id).querySelectorAll("option")].map((o) => [o.value, o.textContent.trim()]);

test("PD-1151 save tab matches the Korean capture sections, labels and defaults", async () => {
  const h = await createRunHarness([p("저장 탭 본문")]);
  await run(h, "doc-options");
  await tab(h, "save");
  const panel = h.document.querySelector('#doc-options-dialog [data-opt-panel="save"]');
  assert.ok(panel && !panel.hidden, "save panel is visible");

  const legends = [...panel.querySelectorAll("legend")].map((l) => l.textContent.trim());
  assert.deepEqual(legends, ["문서 저장", "문서 관리 서버 파일에 대한 오프라인 편집 옵션", "캐시 설정"]);
  const boxLabels = [...panel.querySelectorAll("label.dialog-checkbox span")].map((s) => s.textContent.trim());
  for (const text of [
    "기본적으로 Word에서 클라우드에 저장된 파일 자동 저장",
    "자동 복구 정보 저장 간격(A):",
    "저장하지 않고 닫은 경우 마지막으로 자동 복구된 버전 유지(U)",
    "바로 가기 키로 파일을 열거나 저장할 때 Backstage 표시 안 함(S)",
    "로그인 필요하더라도 추가 저장 위치 표시(S)",
    "기본적으로 컴퓨터에 저장(C)",
    "파일의 글꼴 포함(E)",
    "문서에 사용된 문자만 포함(파일 크기 줄어듦)(C)",
    "시스템 글꼴 포함 안 함(N)",
    "파일을 닫을 때 Office 문서 캐시에서 파일 삭제(C)",
  ]) {
    assert.ok(boxLabels.includes(text), `save panel keeps checkbox label ${text}`);
  }
  const rowLabels = [...panel.querySelectorAll("label.dialog-label")].map((l) => l.textContent.trim());
  assert.deepEqual(rowLabels, [
    "다음 형식으로 파일 저장(F):",
    "자동 복구 파일 위치(R):",
    "기본 로컬 파일 위치(I):",
    "기본 개인 서식 파일 위치(T):",
    "서버 임시 보관 위치(V):",
    "다음 문서를 공유할 때 정확도 유지(D):",
    "Office 문서 캐시 내 파일 보관 일수:",
  ]);
  assert.equal(panel.querySelector('label[for="doc-opt-save-fmt"]').textContent.trim(), "다음 형식으로 파일 저장(F):");
  assert.equal(panel.querySelector(".doc-opt-save-autorecover-row .dialog-unit").textContent.trim(), "분(M)");

  assert.deepEqual(optionsOf(h, "doc-opt-save-fmt"), [
    ["docx", "Word 문서 (*.docx)"],
    ["odt", "OpenDocument 텍스트 (*.odt)"],
    ["hwpx", "HWPX 문서 (*.hwpx)"],
    ["rtf", "서식 있는 텍스트 (*.rtf)"],
  ]);
  assert.deepEqual(optionsOf(h, "doc-opt-save-share-precision"), [["current", "문서 1"]]);
  assert.equal(byId(h, "btn-doc-opt-save-autorecover-browse").textContent.trim(), "찾아보기(B)…");
  assert.equal(byId(h, "btn-doc-opt-save-autorecover-browse").disabled, true);
  assert.equal(byId(h, "btn-doc-opt-save-local-browse").textContent.trim(), "찾아보기(B)…");
  assert.equal(byId(h, "btn-doc-opt-save-local-browse").disabled, true);
  assert.equal(byId(h, "btn-doc-opt-save-cache-delete").textContent.trim(), "캐시된 파일 삭제(D)");

  for (const [id, expected] of [
    ["doc-opt-save-autosave-cloud", true],
    ["doc-opt-save-autorecover-enabled", true],
    ["doc-opt-save-keep-recovered", true],
    ["doc-opt-save-backstage-off", false],
    ["doc-opt-save-show-locations", true],
    ["doc-opt-save-default-computer", false],
    ["doc-opt-save-embed-fonts", false],
    ["doc-opt-save-embed-used", false],
    ["doc-opt-save-embed-no-system", true],
    ["doc-opt-save-cache-delete-on-close", false],
  ]) {
    assert.equal(byId(h, id).checked, expected, `${id} default`);
  }
  assert.equal(byId(h, "doc-opt-save-fmt").value, "docx");
  assert.equal(byId(h, "doc-opt-autorecover-min").value, "10");
  assert.equal(byId(h, "doc-opt-autorecover-min").getAttribute("min"), "1");
  assert.equal(byId(h, "doc-opt-autorecover-min").getAttribute("max"), "120");
  assert.equal(byId(h, "doc-opt-save-autorecover-path").value, "%APPDATA%\\ConsorsOffice\\AutoRecover\\");
  assert.equal(byId(h, "doc-opt-save-local-path").value, "%USERPROFILE%\\Documents\\");
  assert.equal(byId(h, "doc-opt-save-template-path").value, "");
  assert.equal(byId(h, "doc-opt-save-server-draft-path").value, "%LOCALAPPDATA%\\ConsorsOffice\\ServerDraft\\");
  assert.equal(byId(h, "doc-opt-save-share-precision").value, "current");
  assert.equal(byId(h, "doc-opt-save-cache-days").value, "14");
  assert.equal(byId(h, "doc-opt-save-cache-days").getAttribute("min"), "1");
  assert.equal(byId(h, "doc-opt-save-cache-days").getAttribute("max"), "365");
  assert.equal(byId(h, "doc-opt-save-embed-used").disabled, true);
  assert.equal(byId(h, "doc-opt-save-embed-no-system").disabled, true);
  assert.equal(h.document.querySelectorAll("#doc-options-dialog .dialog-note").length, 0, "save tab adds no explanatory prose");
  await cancel(h);
});

test("PD-1151 save settings persist on 확인, restore on reopen, toggle font sub-checks, and clear cached recovery files", async () => {
  const now = Date.now();
  const storage = createMemoryStorage({
    [RECOVERY_INDEX_KEY]: JSON.stringify([{ id: "rec-a", module: "DOC", title: "복구 문서", savedAt: now }]),
    [RECOVERY_ITEM_KEY]: JSON.stringify({ dirty: true, savedAt: now, snapshot: { activeModule: "DOC" } }),
    "unrelated.key": "keep",
  });
  const h = await createRunHarness([p("저장 탭 저장 본문")], { localStorage: storage });
  const opts = h.host.__CONSORSOFFICE_DOC_OPTIONS__;
  await run(h, "doc-options");
  await tab(h, "save");

  const embed = byId(h, "doc-opt-save-embed-fonts");
  embed.checked = true;
  embed.dispatchEvent({ type: "change", bubbles: true });
  assert.equal(byId(h, "doc-opt-save-embed-used").disabled, false, "상위 글꼴 포함 체크가 하위 체크를 활성화한다");
  assert.equal(byId(h, "doc-opt-save-embed-no-system").disabled, false);
  embed.checked = false;
  embed.dispatchEvent({ type: "change", bubbles: true });
  assert.equal(byId(h, "doc-opt-save-embed-used").disabled, true, "상위 체크 해제가 하위 체크를 다시 비활성화한다");
  embed.checked = true;
  embed.dispatchEvent({ type: "change", bubbles: true });

  byId(h, "doc-opt-save-autosave-cloud").checked = false;
  byId(h, "doc-opt-save-fmt").value = "hwpx";
  byId(h, "doc-opt-save-autorecover-enabled").checked = false;
  byId(h, "doc-opt-autorecover-min").value = "45";
  byId(h, "doc-opt-save-keep-recovered").checked = false;
  byId(h, "doc-opt-save-autorecover-path").value = "D:\\Auto\\";
  byId(h, "doc-opt-save-backstage-off").checked = true;
  byId(h, "doc-opt-save-show-locations").checked = false;
  byId(h, "doc-opt-save-default-computer").checked = true;
  byId(h, "doc-opt-save-local-path").value = "E:\\Docs\\";
  byId(h, "doc-opt-save-template-path").value = "F:\\Templates\\";
  byId(h, "doc-opt-save-server-draft-path").value = "G:\\Draft\\";
  byId(h, "doc-opt-save-embed-used").checked = true;
  byId(h, "doc-opt-save-embed-no-system").checked = false;
  byId(h, "doc-opt-save-cache-days").value = "30";
  byId(h, "doc-opt-save-cache-delete-on-close").checked = true;
  await confirm(h);

  assert.equal(opts.autoSaveCloud(), false);
  assert.equal(opts.defaultSaveFormat(), "hwpx");
  assert.equal(opts.autoRecoverEnabled(), false);
  assert.equal(opts.autoRecoverMinutes(), 45);
  assert.equal(opts.keepRecoveredVersion(), false);
  assert.equal(opts.autoRecoverPath(), "D:\\Auto\\");
  assert.equal(opts.backstageOffOnShortcut(), true);
  assert.equal(opts.showAdditionalSaveLocations(), false);
  assert.equal(opts.defaultSaveToComputer(), true);
  assert.equal(opts.localFilePath(), "E:\\Docs\\");
  assert.equal(opts.templateFilePath(), "F:\\Templates\\");
  assert.equal(opts.serverDraftPath(), "G:\\Draft\\");
  assert.equal(opts.embedFonts(), true);
  assert.equal(opts.embedFontsUsedOnly(), true);
  assert.equal(opts.embedFontsExcludeSystem(), false);
  assert.equal(opts.cacheDays(), 30);
  assert.equal(opts.cacheDeleteOnClose(), true);
  const stored = JSON.parse(storage.getItem(DOC_OPTIONS_KEY));
  assert.equal(stored.defaultSaveFormat, "hwpx");
  assert.equal(stored.autoRecoverEnabled, false);
  assert.equal(stored.autoRecoverPath, "D:\\Auto\\");
  assert.equal(stored.embedFonts, true);
  assert.equal(stored.cacheDays, 30);
  const root = h.document.documentElement;
  assert.equal(root.dataset.eoDefaultSaveFormat, "hwpx");
  assert.equal(root.dataset.eoAutoRecoverEnabled, "false");
  assert.equal(root.dataset.eoAutoRecoverMinutes, "45");
  assert.equal(root.dataset.eoAutoSaveCloud, "false");
  assert.equal(root.dataset.eoDefaultSaveToComputer, "true");
  assert.equal(root.dataset.eoEmbedFonts, "true");
  assert.equal(root.dataset.eoCacheDays, "30");

  await run(h, "doc-options");
  await tab(h, "save");
  assert.equal(byId(h, "doc-opt-save-autosave-cloud").checked, false);
  assert.equal(byId(h, "doc-opt-save-fmt").value, "hwpx");
  assert.equal(byId(h, "doc-opt-save-autorecover-enabled").checked, false);
  assert.equal(byId(h, "doc-opt-autorecover-min").value, "45");
  assert.equal(byId(h, "doc-opt-save-autorecover-path").value, "D:\\Auto\\");
  assert.equal(byId(h, "doc-opt-save-local-path").value, "E:\\Docs\\");
  assert.equal(byId(h, "doc-opt-save-template-path").value, "F:\\Templates\\");
  assert.equal(byId(h, "doc-opt-save-server-draft-path").value, "G:\\Draft\\");
  assert.equal(byId(h, "doc-opt-save-embed-fonts").checked, true);
  assert.equal(byId(h, "doc-opt-save-embed-used").disabled, false);
  assert.equal(byId(h, "doc-opt-save-embed-no-system").disabled, false);
  assert.equal(byId(h, "doc-opt-save-cache-days").value, "30");
  assert.equal(byId(h, "doc-opt-save-cache-delete-on-close").checked, true);

  h.userClick(byId(h, "btn-doc-opt-save-cache-delete"));
  await flushAsyncTurns(3);
  assert.equal(storage.getItem(RECOVERY_INDEX_KEY), null, "캐시된 파일 삭제(D)가 복구 인덱스를 지운다");
  assert.equal(storage.getItem(RECOVERY_ITEM_KEY), null, "캐시된 파일 삭제(D)가 복구 스냅샷을 지운다");
  assert.equal(storage.getItem("unrelated.key"), "keep", "다른 저장 항목은 유지한다");

  byId(h, "doc-opt-save-autosave-cloud").checked = true;
  byId(h, "doc-opt-save-fmt").value = "docx";
  byId(h, "doc-opt-save-cache-days").value = "7";
  await cancel(h);
  assert.equal(opts.autoSaveCloud(), false);
  assert.equal(opts.defaultSaveFormat(), "hwpx");
  assert.equal(opts.cacheDays(), 30);
});

test("PD-1151 corrupt save values fail closed to defaults", async () => {
  const storage = createMemoryStorage({
    [DOC_OPTIONS_KEY]: JSON.stringify({
      defaultSaveFormat: "pdf",
      autoSaveCloud: "yes",
      autoRecoverEnabled: 0,
      keepRecoveredVersion: null,
      autoRecoverPath: "x".repeat(300),
      backstageOffOnShortcut: "true",
      showAdditionalSaveLocations: 1,
      defaultSaveToComputer: "false",
      localFilePath: 42,
      templateFilePath: "bad\u0000path",
      serverDraftPath: ["G:\\Draft\\"],
      sharePrecisionDoc: "all",
      embedFonts: "on",
      embedFontsUsedOnly: "off",
      embedFontsExcludeSystem: 0,
      cacheDays: 9999,
      cacheDeleteOnClose: "true",
    }),
  });
  const h = await createRunHarness([p("저장 탭 손상 값 본문")], { localStorage: storage });
  const opts = h.host.__CONSORSOFFICE_DOC_OPTIONS__;
  assert.equal(opts.defaultSaveFormat(), "docx");
  assert.equal(opts.autoSaveCloud(), true);
  assert.equal(opts.autoRecoverEnabled(), true);
  assert.equal(opts.keepRecoveredVersion(), true);
  assert.equal(opts.autoRecoverPath(), "%APPDATA%\\ConsorsOffice\\AutoRecover\\");
  assert.equal(opts.backstageOffOnShortcut(), false);
  assert.equal(opts.showAdditionalSaveLocations(), true);
  assert.equal(opts.defaultSaveToComputer(), false);
  assert.equal(opts.localFilePath(), "%USERPROFILE%\\Documents\\");
  assert.equal(opts.templateFilePath(), "badpath");
  assert.equal(opts.serverDraftPath(), "%LOCALAPPDATA%\\ConsorsOffice\\ServerDraft\\");
  assert.equal(opts.sharePrecisionDoc(), "current");
  assert.equal(opts.embedFonts(), false);
  assert.equal(opts.embedFontsUsedOnly(), false);
  assert.equal(opts.embedFontsExcludeSystem(), true);
  assert.equal(opts.cacheDays(), 14);
  assert.equal(opts.cacheDeleteOnClose(), false);

  await run(h, "doc-options");
  await tab(h, "save");
  byId(h, "doc-opt-autorecover-min").value = "0";
  byId(h, "doc-opt-save-cache-days").value = "9999";
  byId(h, "doc-opt-save-fmt").value = "pdf";
  byId(h, "doc-opt-save-autorecover-path").value = "a".repeat(300);
  await confirm(h);
  assert.equal(opts.autoRecoverMinutes(), 10, "자동 복구 간격은 1~120 범위 밖 값을 기본값으로 되돌린다");
  assert.equal(opts.cacheDays(), 14, "캐시 보관 일수는 1~365 범위 밖 값을 기본값으로 되돌린다");
  assert.equal(opts.defaultSaveFormat(), "docx");
  assert.equal(opts.autoRecoverPath(), "%APPDATA%\\ConsorsOffice\\AutoRecover\\");
});
