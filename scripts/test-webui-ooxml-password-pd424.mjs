import test from "node:test";
import assert from "node:assert/strict";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { switchModule } from "./test-support/modules.mjs";

const byId = (h, id) => h.document.getElementById(id);

test("PD-424: DOC/SHEET/SLIDE 암호로 암호화 대화상자 설정·불일치·해제 및 저장 IPC openPassword 전달", async () => {
  const sent = [];
  const h = await createWorkspaceHarness({
    search: "?module=DOC&win=w-doc-pwd",
    tauriInvoke: async (command, args) => {
      if (command === "get_workspace_bootstrap") {
        return JSON.stringify({ platform: "macOS", shortcutModifier: "⌘", sheetSessions: false, openTabs: [] });
      }
      if (command === "convert_document_format") {
        const parsed = JSON.parse(args.payload);
        sent.push(parsed);
        return JSON.stringify({
          status: "OK",
          sourceFormat: parsed.sourceFormat,
          targetFormat: parsed.targetFormat,
          convertedBase64: Buffer.from("PK\x03\x04mock").toString("base64"),
          warnings: [],
        });
      }
      return null;
    },
  });
  await flushAsyncTurns(10);

  const pwdApi = h.host.__CONSORSOFFICE_OFFICE_PASSWORD__;
  assert.ok(pwdApi, "office-password API must load");

  for (const mod of ["DOC", "SHEET", "SLIDE"]) {
    await switchModule(h.document, mod);
    assert.equal(h.host.__CONSORSOFFICE_NATIVE_MENU__("file:doc-encrypt"), true, `native file:doc-encrypt opens in ${mod}`);

    const dlg = byId(h, "office-password-dialog");
    assert.equal(dlg.open, true, `password dialog opens in ${mod}`);
    assert.equal(byId(h, "btn-office-pwd-clear").hidden, true);

    // Mismatch rejected fail-closed
    byId(h, "office-pwd-input").value = "Pass!123";
    byId(h, "office-pwd-confirm").value = "Different";
    h.userClick(byId(h, "btn-office-pwd-ok"));
    assert.equal(dlg.open, true);
    assert.match(byId(h, "office-pwd-status").textContent, /일치하지 않습니다/);

    // Matching password saved in memory and inputs wiped
    byId(h, "office-pwd-confirm").value = "Pass!123";
    h.userClick(byId(h, "btn-office-pwd-ok"));
    assert.equal(dlg.open, false);
    assert.equal(pwdApi.getForModule(mod), "Pass!123");
    assert.equal(byId(h, "office-pwd-input").value, "");
    assert.equal(byId(h, "office-pwd-confirm").value, "");

    // Reopen shows clear button and clears password
    const item = h.document.querySelector('#menu-bar .md-item[data-studio-menu-cmd="doc-encrypt"]');
    assert.ok(item);
    h.userClick(item);
    assert.equal(byId(h, "btn-office-pwd-clear").hidden, false);
    h.userClick(byId(h, "btn-office-pwd-clear"));
    assert.equal(dlg.open, false);
    assert.equal(pwdApi.getForModule(mod), "");
  }

  // Re-set for DOC and trigger save to confirm openPassword travels in IPC request
  await switchModule(h.document, "DOC");
  pwdApi.setForModule("DOC", "SaveSecret#9");
  sent.length = 0;
  h.userClick(h.document.querySelector('#menu-bar .md-item[data-studio-menu-cmd="studio-save"]'));
  await flushAsyncTurns(15);
  const saveReq = sent.find((r) => r.forSave === true && r.targetFormat === "docx");
  assert.ok(saveReq, "save IPC request sent");
  assert.equal(saveReq.openPassword, "SaveSecret#9");
});

test("PD-424: 암호화된 OOXML 열기 시 암호 입력·오류 재시도·취소 및 암호 기억 동작", async () => {
  const attempts = [];
  const h = await createWorkspaceHarness({
    search: "?module=DOC&win=w-doc-open-pwd",
    tauriInvoke: async (command, args) => {
      if (command === "get_workspace_bootstrap") {
        return JSON.stringify({ platform: "macOS", shortcutModifier: "⌘", sheetSessions: false, openTabs: [] });
      }
      if (command !== "convert_document_format") return null;
      const req = JSON.parse(args.payload);
      if (req.action !== "decode") return null;
      attempts.push(req.openPassword || "");
      if (!req.openPassword) return JSON.stringify({ status: "PASSWORD_REQUIRED", encrypted: true });
      if (req.openPassword !== "RightPw!42") {
        return JSON.stringify({ status: "WRONG_PASSWORD", encrypted: true, message: "암호가 올바르지 않습니다." });
      }
      return JSON.stringify({
        status: "OK",
        module: "DOC",
        format: "docx",
        encrypted: true,
        title: "encrypted.docx",
        blocks: [{ type: "paragraph", runs: [{ text: "복호화 성공 본문" }] }],
        warnings: [],
      });
    },
  });
  await flushAsyncTurns(10);

  const api = h.host.__CONSORSOFFICE_WORKSPACE_API__;
  const pwdApi = h.host.__CONSORSOFFICE_OFFICE_PASSWORD__;
  const fakeOle2 = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 1, 2, 3]);

  // First try wrong password then correct password via promptOpenPassword dialog
  const openPromise = api.openDocumentFromBytes("encrypted.docx", fakeOle2);
  await flushAsyncTurns(10);
  const dlg = byId(h, "office-open-password-dialog");
  assert.equal(dlg.open, true);
  byId(h, "office-open-pwd-input").value = "WrongPw";
  h.userClick(byId(h, "btn-office-open-pwd-ok"));

  await flushAsyncTurns(10);
  assert.equal(dlg.open, true);
  assert.match(byId(h, "office-open-pwd-status").textContent, /올바르지 않습니다/);
  byId(h, "office-open-pwd-input").value = "RightPw!42";
  h.userClick(byId(h, "btn-office-open-pwd-ok"));

  const res = await openPromise;
  assert.equal(res.ok, true);
  assert.deepEqual(attempts, ["", "WrongPw", "RightPw!42"]);
  assert.equal(pwdApi.getForModule("DOC"), "RightPw!42");
  assert.match(byId(h, "doc-editor").textContent, /복호화 성공 본문/);

  // Cancel flow returns cancelled without changing document
  const cancelPromise = api.openDocumentFromBytes("encrypted.docx", fakeOle2);
  await flushAsyncTurns(10);
  assert.equal(dlg.open, true);
  h.userClick(dlg.querySelector("[data-dialog-close]"));
  const cancelRes = await cancelPromise;
  assert.equal(cancelRes.cancelled, true);
});

test("PD-883: encryption dialog rejects empty, oversized and control-character input and keeps prior module state", async () => {
  const h = await createWorkspaceHarness({ search: "?module=DOC&win=w-pwd-contract" });
  await flushAsyncTurns(10);
  const pwd = h.host.__CONSORSOFFICE_OFFICE_PASSWORD__;
  const dlg = byId(h, "office-password-dialog");
  const open = () => assert.equal(pwd.openEncryptDialog({ document: h.document, module: "DOC" }), true);
  const submit = (pw, confirm = pw) => {
    byId(h, "office-pwd-input").value = pw;
    byId(h, "office-pwd-confirm").value = confirm;
    h.userClick(byId(h, "btn-office-pwd-ok"));
  };

  open();
  submit("");
  assert.equal(dlg.open, true);
  assert.match(byId(h, "office-pwd-status").textContent, /암호를 입력하세요/);
  submit("bad\npass");
  assert.equal(dlg.open, true);
  assert.match(byId(h, "office-pwd-status").textContent, /제어 문자/);
  submit("a".repeat(1025));
  assert.equal(dlg.open, true);
  assert.match(byId(h, "office-pwd-status").textContent, /허용 한도/);
  assert.equal(pwd.getForModule("DOC"), "", "invalid input never stores a password");
  submit("Valid#Pw1");
  assert.equal(dlg.open, false);
  assert.equal(pwd.getForModule("DOC"), "Valid#Pw1");

  for (const invalid of ["", "bad\npass", "bad\u0000pass", "a".repeat(1025), 42, null]) {
    pwd.setForModule("DOC", invalid);
    assert.equal(pwd.getForModule("DOC"), "Valid#Pw1", `setForModule rejects ${JSON.stringify(invalid)} without clearing`);
  }

  open();
  submit("Other#Pw2", "Different");
  assert.equal(dlg.open, true);
  assert.match(byId(h, "office-pwd-status").textContent, /일치하지 않습니다/);
  assert.equal(pwd.getForModule("DOC"), "Valid#Pw1", "a mismatch keeps the previous password");
  submit("Other#Pw2");
  assert.equal(dlg.open, false);
  assert.equal(pwd.getForModule("DOC"), "Other#Pw2", "setting again replaces the password");

  open();
  assert.equal(byId(h, "btn-office-pwd-clear").hidden, false);
  h.userClick(byId(h, "btn-office-pwd-clear"));
  assert.equal(dlg.open, false);
  assert.equal(pwd.getForModule("DOC"), "");
  pwd.setForModule("PAGES", "unsupported");
  assert.equal(pwd.getForModule("PAGES"), "", "Pages stays outside the shared password layer");
});

test("PD-883: open-password prompt rejects empty, control and oversized input before IPC and keeps existing document state", async () => {
  const attempts = [];
  const fakeOle2 = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 1, 2, 3]);
  const corruptBytes = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 9, 9]);
  const corruptB64 = Buffer.from(corruptBytes).toString("base64");
  const h = await createWorkspaceHarness({
    search: "?module=DOC&win=w-pwd-open-contract",
    tauriInvoke: async (command, args) => {
      if (command === "get_workspace_bootstrap") {
        return JSON.stringify({ platform: "macOS", shortcutModifier: "⌘", sheetSessions: false, openTabs: [] });
      }
      if (command !== "convert_document_format") return null;
      const req = JSON.parse(args.payload);
      if (req.action !== "decode") return null;
      attempts.push(req.openPassword || "");
      if (req.sourceBase64 === corruptB64) throw new Error("손상된 암호 컨테이너입니다.");
      if (!req.openPassword) return JSON.stringify({ status: "PASSWORD_REQUIRED", encrypted: true });
      if (req.openPassword !== "RightPw!42") {
        return JSON.stringify({ status: "WRONG_PASSWORD", encrypted: true, message: "암호가 올바르지 않습니다." });
      }
      return JSON.stringify({
        status: "OK",
        module: "DOC",
        format: "docx",
        encrypted: true,
        title: "encrypted.docx",
        blocks: [{ type: "paragraph", runs: [{ text: "복호화 성공 본문" }] }],
        warnings: [],
      });
    },
  });
  await flushAsyncTurns(10);
  const api = h.host.__CONSORSOFFICE_WORKSPACE_API__;
  const pwd = h.host.__CONSORSOFFICE_OFFICE_PASSWORD__;
  const dlg = byId(h, "office-open-password-dialog");

  const emptyOpen = await api.openDocumentFromBytes("empty.docx", new Uint8Array(0));
  assert.equal(emptyOpen.ok, false);
  assert.match(emptyOpen.error, /빈 파일은 열 수 없습니다/);
  assert.deepEqual(attempts, [], "empty file rejected before IPC decode");

  const openPromise = api.openDocumentFromBytes("encrypted.docx", fakeOle2);
  await flushAsyncTurns(10);
  assert.equal(dlg.open, true);
  assert.deepEqual(attempts, [""], "initial encrypted probe only");
  const tryDialog = (pw) => {
    byId(h, "office-open-pwd-input").value = pw;
    h.userClick(byId(h, "btn-office-open-pwd-ok"));
  };
  tryDialog("");
  assert.equal(dlg.open, true);
  assert.match(byId(h, "office-open-pwd-status").textContent, /암호를 입력하세요/);
  tryDialog("bad\tpass");
  assert.equal(dlg.open, true);
  assert.match(byId(h, "office-open-pwd-status").textContent, /제어 문자/);
  tryDialog("a".repeat(1025));
  assert.equal(dlg.open, true);
  assert.match(byId(h, "office-open-pwd-status").textContent, /허용 한도/);
  assert.deepEqual(attempts, [""], "rejected inputs never reach IPC");
  tryDialog("RightPw!42");
  const opened = await openPromise;
  assert.equal(opened.ok, true);
  assert.deepEqual(attempts, ["", "RightPw!42"]);
  assert.equal(pwd.getForModule("DOC"), "RightPw!42");

  const corrupt = await api.openDocumentFromBytes("corrupt.docx", corruptBytes);
  assert.equal(corrupt.ok, false);
  assert.match(corrupt.error, /손상된 암호 컨테이너/);
  assert.equal(pwd.getForModule("DOC"), "RightPw!42", "failed corrupt open keeps the open document's password");

  const firstPrompt = pwd.promptOpenPassword(h.document);
  await flushAsyncTurns(5);
  const secondPrompt = pwd.promptOpenPassword(h.document);
  assert.equal(await firstPrompt, null, "a newer prompt resolves the older pending prompt without leaving an orphan");
  h.userClick(byId(h, "btn-office-open-pwd-cancel"));
  assert.equal(await secondPrompt, null);
});
