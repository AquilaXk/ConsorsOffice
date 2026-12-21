import assert from "node:assert/strict";
import test from "node:test";
import { createWebUiDom, flushAsyncTurns, requireShellToken } from "./webui-dom-harness.mjs";
import { studioItem } from "./test-support/modules.mjs";

// PD-539: DOCX lossless untouched paragraph XML carrier, blocked external linked image
// placeholder (zero <img>/network fetch + relationship preservation), and conflict recovery
// document save outcome handling in WebUI.

test("blocked external image renders non-fetching placeholder and roundtrips target on save", async () => {
  const { document, host } = await createWebUiDom();
  const openDoc = host.__CONSORSOFFICE_FILE_OPEN_DOC__;
  const utils = host.__CONSORSOFFICE_SHEET_UTILS__;
  const savePayload = host.__CONSORSOFFICE_SAVE_PAYLOAD__;

  const blocks = [
    {
      type: "paragraph",
      runs: [{ text: "앞 문단" }],
      sourceXml: "<w:p w14:paraId=\"12345678\"><w:r><w:t>앞 문단</w:t></w:r></w:p>",
      sourceFp: "0123456789abcdef",
    },
    {
      type: "externalImage",
      blocked: true,
      target: "https://tracker.invalid/pixel.png?id=99",
      alt: "추적 픽셀",
      widthEmu: 1905000,
      heightEmu: 952500,
      wrap: "square",
    },
  ];

  const specs = openDoc.buildEditorNodes(blocks);
  const editor = document.getElementById("doc-editor");
  utils.restoreDomChildren(editor, specs, document);

  // Must NOT create any <img> or element with src/href to the external URL.
  assert.equal(editor.querySelectorAll("img").length, 0, "external image must never render an <img> tag");
  assert.equal(editor.querySelectorAll("[src]").length, 0, "external image must never set src");
  assert.equal(editor.querySelectorAll("a[href]").length, 0, "external image must never render an active link");

  const fig = editor.querySelector("figure.eo-blocked-external-image");
  assert.ok(fig, "blocked external image placeholder must be rendered");
  assert.equal(fig.getAttribute("contenteditable"), "false");
  assert.match(fig.textContent, /외부 연결 그림 차단됨/);
  assert.match(fig.textContent, /추적 픽셀/);
  assert.match(fig.textContent, /tracker\.invalid/);
  assert.ok(!fig.textContent.includes("id=99"), "query string tokens must not leak into visible caption");

  // Save payload preserves both untouched paragraph sourceXml/sourceFp and externalImage target.
  const collected = savePayload.collectDocBlocks(editor, {});
  assert.equal(collected.length, 2);
  assert.equal(collected[0].sourceXml, "<w:p w14:paraId=\"12345678\"><w:r><w:t>앞 문단</w:t></w:r></w:p>");
  assert.equal(collected[0].sourceFp, "0123456789abcdef");
  assert.deepEqual(collected[1], {
    type: "externalImage",
    target: "https://tracker.invalid/pixel.png?id=99",
    alt: "추적 픽셀",
    widthEmu: 1905000,
    heightEmu: 952500,
    wrap: "square",
  });
});

test("non-http external image target redacts raw path in visible placeholder while preserving target for DOCX save", async () => {
  const { document, host } = await createWebUiDom();
  const openDoc = host.__CONSORSOFFICE_FILE_OPEN_DOC__;
  const utils = host.__CONSORSOFFICE_SHEET_UTILS__;
  const savePayload = host.__CONSORSOFFICE_SAVE_PAYLOAD__;

  const specs = openDoc.buildEditorNodes([
    {
      type: "externalImage",
      blocked: true,
      target: "file://server/share/secret.png",
      alt: "",
      widthEmu: 952500,
      heightEmu: 952500,
    },
  ]);
  const editor = document.getElementById("doc-editor");
  utils.restoreDomChildren(editor, specs, document);

  const fig = editor.querySelector("figure.eo-blocked-external-image");
  assert.ok(fig);
  assert.match(fig.textContent, /외부 경로/);
  assert.ok(!fig.textContent.includes("file://server"), "UNC/file URI must be redacted from visible DOM");

  const collected = savePayload.collectDocBlocks(editor, {});
  assert.equal(collected[0].type, "externalImage");
  assert.equal(collected[0].target, "file://server/share/secret.png");
});

test("http external image target with embedded userinfo redacts credentials from visible placeholder while preserving target", async () => {
  const { document, host } = await createWebUiDom();
  const openDoc = host.__CONSORSOFFICE_FILE_OPEN_DOC__;
  const utils = host.__CONSORSOFFICE_SHEET_UTILS__;
  const savePayload = host.__CONSORSOFFICE_SAVE_PAYLOAD__;

  const specs = openDoc.buildEditorNodes([
    {
      type: "externalImage",
      blocked: true,
      target: "https://alice:s3cr3t@tracker.invalid:8443/pixel.png?token=xyz",
      alt: "로고",
      widthEmu: 952500,
      heightEmu: 952500,
    },
  ]);
  const editor = document.getElementById("doc-editor");
  utils.restoreDomChildren(editor, specs, document);

  const fig = editor.querySelector("figure.eo-blocked-external-image");
  assert.ok(fig);
  assert.match(fig.textContent, /tracker\.invalid:8443/);
  assert.ok(!fig.textContent.includes("alice"), "userinfo username must not leak into visible DOM");
  assert.ok(!fig.textContent.includes("s3cr3t"), "userinfo password must not leak into visible DOM");
  assert.ok(!fig.textContent.includes("token=xyz"), "query tokens must not leak into visible DOM");

  const collected = savePayload.collectDocBlocks(editor, {});
  assert.equal(collected[0].target, "https://alice:s3cr3t@tracker.invalid:8443/pixel.png?token=xyz");
});

test("desktop bridge accepts conflict_saved outcome and reports conflict recovery document name without path", async () => {
  const shellCalls = [];
  const { document, host, userClick } = await createWebUiDom({
    protocol: "http:",
    tauriInternals: {
      invoke: async (cmd, args, options) => {
        requireShellToken(options);
        shellCalls.push({ cmd, args });
        if (cmd === "ipc_dispatch") {
          const payload = args?.command === "get_workspace_bootstrap"
            ? { shortcutModifier: "Ctrl", platformLabel: "Test" }
            : {
                convertedBase64: "UEsDBAoAAAAAA==",
                outputBytes: 128,
                specification: "DOCX",
              };
          return JSON.stringify(payload);
        }
        if (cmd === "save_document_file") {
          return {
            status: "conflict_saved",
            name: "보고서 (충돌 복구 20261220-120000).docx",
            bytes: 128,
          };
        }
        if (cmd === "get_copilot_shared_state") return {};
        if (cmd === "set_copilot_shared_state") return args?.state || {};
        if (cmd === "report_menu_state" || cmd === "report_window_state") return null;
        if (cmd === "list_recent_documents" || cmd === "list_recovery_snapshots") return [];
        if (cmd === "take_pending_open") return null;
        if (cmd === "get_update_notice") return { enabled: false, available: false };
        return null;
      },
    },
  });
  await flushAsyncTurns(4);

  const res = await host.__CONSORSOFFICE_DESKTOP_BRIDGE__.saveFile("UEsDBAoAAAAAA==", "보고서.docx", { inPlace: true });
  assert.equal(res.status, "conflict_saved");
  assert.equal(res.name, "보고서 (충돌 복구 20261220-120000).docx");

  // Trigger real save command via UI and verify status bar conflict recovery message.
  const saveTrigger = studioItem(document, "studio-save");
  assert.ok(saveTrigger, "studio-save trigger must exist in DOM");
  userClick(saveTrigger);
  await flushAsyncTurns(10);
  const fb = document.getElementById("status-command-feedback")?.textContent || "";
  assert.match(fb, /외부 변경 충돌 감지/);
  assert.match(fb, /보고서 \(충돌 복구 20261220-120000\)\.docx/);
  assert.ok(!fb.includes("/") && !fb.includes("\\"), "status feedback must never expose a filesystem path");
  assert.ok(shellCalls.some((c) => c.cmd === "save_document_file"));
});
