import test from "node:test";
import assert from "node:assert/strict";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { createMemoryStorage, studioItem } from "./test-support/modules.mjs";
import { createRunHarness, p } from "./test-support/doc-run-harness.mjs";

// PD-1146: DOC 옵션 ▸ 일반 탭 한국어 실캡처 대조 (다중 디스플레이·드래그 중 내용 업데이트·자동 리본 축소·
// 항상 개인 값 사용·ConsorsOffice 배경·ConsorsOffice 테마·개인 정보 설정 버튼)와 영속화·실시간 반영.

const DOC_OPTIONS_KEY = "consorsoffice.doc-options";
const byId = (h, id) => h.document.getElementById(id);
const run = async (h, cmd) => {
  h.userClick(studioItem(h.document, cmd));
  await flushAsyncTurns(8);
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

test("PD-1146 general tab matches the Korean capture sections, labels and defaults", async () => {
  const h = await createRunHarness([p("일반 탭 본문")]);
  await run(h, "doc-options");
  const dialog = byId(h, "doc-options-dialog");
  const panel = dialog.querySelector('[data-opt-panel="general"]');
  assert.ok(panel && !panel.hidden, "general panel is visible first");

  const generalLegends = [...panel.querySelectorAll("legend")].map((l) => l.textContent.trim());
  assert.equal(generalLegends.length, 3);
  assert.equal(generalLegends[0], "사용자 인터페이스 옵션");
  assert.equal(generalLegends[1], "ConsorsOffice 개인 설정");
  assert.equal(generalLegends[2], "개인 정보 설정");
  assert.equal(panel.querySelector(".doc-opt-subhead"), null, "multi-display heading removed");
  assert.equal(byId(h, "doc-opt-multi-display-best"), null);
  assert.equal(byId(h, "doc-opt-multi-display-compat"), null);
  assert.equal(byId(h, "doc-opt-drag-update"), null);
  assert.equal(byId(h, "doc-opt-auto-hide-ribbon"), null);
  assert.equal(byId(h, "doc-opt-screentip-style"), null);
  assert.equal(panel.querySelector('label[for="doc-opt-user-name"]').textContent.trim(), "사용자 이름");
  assert.equal(panel.querySelector('label[for="doc-opt-user-initials"]').textContent.trim(), "이니셜");
  assert.equal(panel.querySelector('label[for="doc-opt-office-background"]').textContent.trim(), "ConsorsOffice 배경");
  assert.equal(panel.querySelector('label[for="doc-opt-theme"]').textContent.trim(), "ConsorsOffice 테마");

  assert.equal(byId(h, "doc-opt-mini-toolbar").checked, true);
  assert.equal(byId(h, "doc-opt-live-preview").checked, true);
  assert.equal(byId(h, "doc-opt-always-use-personal").checked, false);
  assert.equal(byId(h, "doc-opt-keep-page-color").checked, false);
  assert.deepEqual(optionsOf(h, "doc-opt-office-background"), [["clouds", "구름"], ["none", "없음"]]);
  assert.deepEqual(optionsOf(h, "doc-opt-theme"), [
    ["system", "시스템 설정 사용"],
    ["light", "흰색"],
    ["dark", "짙은 회색"],
  ]);
  assert.equal(byId(h, "doc-opt-office-background").value, "clouds");
  assert.equal(byId(h, "btn-doc-opt-general-privacy").textContent.trim(), "개인 정보 설정…");
  assert.equal(dialog.querySelectorAll(".dialog-note").length, 0, "general tab adds no explanatory prose");

  const root = h.document.documentElement;
  assert.equal(root.dataset.eoMultiDisplay, undefined);
  assert.equal(root.dataset.eoDragUpdate, undefined);
  assert.equal(root.dataset.eoAutoHideRibbon, undefined);
  assert.equal(root.dataset.eoScreentipStyle, undefined);
  assert.equal(root.dataset.eoMiniToolbar, "true");
  assert.equal(root.dataset.eoLivePreview, "true");
  assert.equal(root.dataset.eoAlwaysUsePersonal, "false");
  assert.equal(root.dataset.eoOfficeBackground, "clouds");
  await cancel(h);
});

test("PD-1146 general settings persist on 확인, restore on reopen, and discard drafts on 취소", async () => {
  const storage = createMemoryStorage();
  const h = await createRunHarness([p("일반 탭 저장 본문")], { localStorage: storage });
  const opts = h.host.__CONSORSOFFICE_DOC_OPTIONS__;
  await run(h, "doc-options");

  byId(h, "doc-opt-always-use-personal").checked = true;
  byId(h, "doc-opt-office-background").value = "none";
  byId(h, "doc-opt-mini-toolbar").checked = false;
  byId(h, "doc-opt-live-preview").checked = false;
  byId(h, "doc-opt-user-name").value = "고네온";
  byId(h, "doc-opt-user-initials").value = "GN";
  await confirm(h);

  assert.equal(opts.alwaysUsePersonal(), true);
  assert.equal(opts.officeBackground(), "none");
  assert.equal(opts.miniToolbar(), false);
  assert.equal(opts.livePreview(), false);
  assert.equal(opts.userName(), "고네온");
  assert.equal(opts.userInitials(), "GN");
  const stored = JSON.parse(storage.getItem(DOC_OPTIONS_KEY));
  assert.equal(stored.alwaysUsePersonal, true);
  assert.equal(stored.officeBackground, "none");
  assert.equal(stored.miniToolbar, false);
  assert.equal(stored.livePreview, false);
  assert.equal("multiDisplay" in stored, false);
  assert.equal("dragUpdate" in stored, false);
  assert.equal("autoHideRibbon" in stored, false);
  assert.equal("screenTipStyle" in stored, false);
  const root = h.document.documentElement;
  assert.equal(root.dataset.eoAlwaysUsePersonal, "true");
  assert.equal(root.dataset.eoOfficeBackground, "none");
  assert.equal(root.dataset.eoMiniToolbar, "false");
  assert.equal(root.dataset.eoLivePreview, "false");

  await run(h, "doc-options");
  assert.equal(byId(h, "doc-opt-always-use-personal").checked, true);
  assert.equal(byId(h, "doc-opt-office-background").value, "none");
  assert.equal(byId(h, "doc-opt-mini-toolbar").checked, false);
  assert.equal(byId(h, "doc-opt-live-preview").checked, false);

  // 취소 discards every draft edit.
  byId(h, "doc-opt-always-use-personal").checked = false;
  byId(h, "doc-opt-office-background").value = "clouds";
  byId(h, "doc-opt-mini-toolbar").checked = true;
  byId(h, "doc-opt-live-preview").checked = true;
  byId(h, "doc-opt-user-name").value = "초안";
  await cancel(h);
  assert.equal(opts.alwaysUsePersonal(), true);
  assert.equal(opts.officeBackground(), "none");
  assert.equal(opts.miniToolbar(), false);
  assert.equal(opts.livePreview(), false);
  assert.equal(opts.userName(), "고네온");
});

test("PD-1146 removed general options fail closed, privacy button opens trust tab, and the ribbon never auto-hides", async () => {
  const storage = createMemoryStorage({
    [DOC_OPTIONS_KEY]: JSON.stringify({
      multiDisplay: "sideways",
      officeBackground: "galaxy",
      dragUpdate: "no",
      autoHideRibbon: 1,
      screenTipStyle: "none",
      alwaysUsePersonal: "yes",
    }),
  });
  const h = await createRunHarness([p("일반 탭 동작 본문")], { localStorage: storage });
  const opts = h.host.__CONSORSOFFICE_DOC_OPTIONS__;
  assert.equal(opts.officeBackground(), "clouds");
  assert.equal(opts.alwaysUsePersonal(), false);
  assert.equal(opts.getAll().multiDisplay, undefined);
  assert.equal(opts.getAll().dragUpdate, undefined);
  assert.equal(opts.getAll().autoHideRibbon, undefined);
  assert.equal(opts.getAll().screenTipStyle, undefined);
  assert.equal(Object.hasOwn(opts.getAll(), "multiDisplay"), false);

  await run(h, "doc-options");
  h.userClick(byId(h, "btn-doc-opt-general-privacy"));
  await flushAsyncTurns(3);
  assert.equal(byId(h, "doc-options-dialog").open, true, "privacy button keeps the options dialog open");
  assert.equal(h.document.querySelector('#doc-options-dialog [data-opt-tab="trust"]').classList.contains("active"), true);
  assert.equal(h.document.querySelector('#doc-options-dialog [data-opt-tab="trust"]').getAttribute("aria-selected"), "true");
  assert.equal(h.document.querySelector('#doc-options-dialog [data-opt-panel="trust"]').hidden, false);

  await confirm(h);
  const app = byId(h, "app");
  const command = byId(h, "btn-doc-home-proof");
  assert.ok(command && !command.disabled, "home ribbon exposes an enabled command");
  h.document.dispatchEvent({ type: "click", target: command });
  await flushAsyncTurns(16);
  assert.notEqual(app.dataset.eoRibbonCollapsed, "true", "the ribbon stays expanded after a ribbon command");
});
