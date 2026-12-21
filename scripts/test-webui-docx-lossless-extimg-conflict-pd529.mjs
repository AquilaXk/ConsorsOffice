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
  assert.equal(fig.getAttribute("tabindex"), "0");
  assert.ok(fig.classList.contains("eo-wrap-square"), "square wrap class must be applied");
  assert.equal(fig.style.width, "200px");
  assert.equal(fig.style.minHeight, "100px");
  assert.match(fig.textContent, /연결된 그림을 표시할 수 없습니다\./);
  assert.match(fig.textContent, /외부 연결 그림 차단됨/);
  assert.match(fig.textContent, /추적 픽셀/);
  assert.match(fig.textContent, /tracker\.invalid/);
  assert.ok(!fig.textContent.includes("id=99"), "query string tokens must not leak into visible caption");

  // 1:1 machine check against the MIT 24x24 prohibited-image source SVG (see THIRD_PARTY_NOTICES.md).
  const iconWrap = fig.querySelector(".eo-blocked-external-image-icon");
  assert.equal(iconWrap?.dataset?.icon, "image-prohibited");
  const svg = iconWrap?.querySelector("svg.eo-icon");
  assert.ok(svg, "blocked external image placeholder must render hydrated SVG icon");
  assert.equal(svg.getAttribute("viewBox"), "0 0 24 24");
  const paths = [...svg.querySelectorAll("path")].map((p) => p.getAttribute("d") || "");
  assert.equal(paths.length, 2, "image-prohibited icon renders 2 exact source-path layers (frame + prohibited badge)");
  const EXPECTED_IMAGE_PROHIBITED_SOURCE_D =
    "M6.5 12C9.53757 12 12 9.53757 12 6.5C12 3.46243 9.53757 1 6.5 1C3.46243 1 1 3.46243 1 6.5C1 9.53757 3.46243 12 6.5 12ZM6.5 10.5C5.6665 10.5 4.89255 10.2451 4.25185 9.80892L9.80892 4.25185C10.2451 4.89255 10.5 5.6665 10.5 6.5C10.5 8.70914 8.70914 10.5 6.5 10.5ZM3.19117 8.74828C2.75497 8.10756 2.5 7.33356 2.5 6.5C2.5 4.29086 4.29086 2.5 6.5 2.5C7.33356 2.5 8.10756 2.75497 8.74828 3.19117L3.19117 8.74828ZM4.5 12.6865C3.96653 12.5142 3.46321 12.2747 3 11.9782V17.75C3 19.5449 4.45507 21 6.25 21H17.75C19.5449 21 21 19.5449 21 17.75V6.25C21 4.45507 19.5449 3 17.75 3H11.9782C12.2747 3.46321 12.5142 3.96653 12.6865 4.5H17.75C18.7165 4.5 19.5 5.2835 19.5 6.25V17.75C19.5 17.9588 19.4634 18.159 19.3964 18.3447L13.5742 12.6431L13.4458 12.5266C12.5675 11.7885 11.2589 11.8273 10.4258 12.643L4.60326 18.3437C4.53643 18.1583 4.5 17.9584 4.5 17.75V12.6865ZM12.5247 13.7148L18.3305 19.4014C18.1489 19.4653 17.9535 19.5 17.75 19.5H6.25C6.04613 19.5 5.8504 19.4651 5.66845 19.4011L11.4752 13.7148L11.5588 13.644C11.8501 13.4316 12.2596 13.4553 12.5247 13.7148ZM17.5042 8.75212C17.5042 7.50831 16.4959 6.5 15.2521 6.5C14.0083 6.5 13 7.50831 13 8.75212C13 9.99592 14.0083 11.0042 15.2521 11.0042C16.4959 11.0042 17.5042 9.99592 17.5042 8.75212ZM14.5 8.75212C14.5 8.33673 14.8367 8 15.2521 8C15.6675 8 16.0042 8.33673 16.0042 8.75212C16.0042 9.1675 15.6675 9.50423 15.2521 9.50423C14.8367 9.50423 14.5 9.1675 14.5 8.75212Z";
  assert.equal(paths[1] + paths[0], EXPECTED_IMAGE_PROHIBITED_SOURCE_D, "1:1 exact SVG path match (mismatch 0)");

  // Undo/redo serialization roundtrip keeps hydrated SVG icon, dimensions, tabindex, and metadata intact.
  const serialized = utils.serializeDomChildren(editor);
  utils.restoreDomChildren(editor, serialized, document);
  const restoredFig = editor.querySelector("figure.eo-blocked-external-image");
  assert.ok(restoredFig);
  assert.equal(restoredFig.getAttribute("tabindex"), "0");
  assert.equal(restoredFig.style.minHeight, "100px");
  const restoredPaths = [...restoredFig.querySelectorAll("svg.eo-icon path")].map((p) => p.getAttribute("d") || "");
  assert.equal(restoredPaths[1] + restoredPaths[0], EXPECTED_IMAGE_PROHIBITED_SOURCE_D, "serialized roundtrip preserves 1:1 SVG");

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

test("blocked external image handles zero/extreme EMU bounds and ignores hostile wrap tokens fail-closed", async () => {
  const { document, host } = await createWebUiDom();
  const openDoc = host.__CONSORSOFFICE_FILE_OPEN_DOC__;
  const utils = host.__CONSORSOFFICE_SHEET_UTILS__;

  const specs = openDoc.buildEditorNodes([
    {
      type: "externalImage",
      blocked: true,
      target: "https://example.invalid/a.png",
      alt: "",
      widthEmu: 0,
      heightEmu: 0,
      wrap: "evil-class\" onclick=\"alert(1)",
    },
    {
      type: "externalImage",
      blocked: true,
      target: "https://example.invalid/b.png",
      alt: "초대형",
      widthEmu: 99999999,
      heightEmu: 99999999,
    },
  ]);
  const editor = document.getElementById("doc-editor");
  utils.restoreDomChildren(editor, specs, document);

  const figs = [...editor.querySelectorAll("figure.eo-blocked-external-image")];
  assert.equal(figs.length, 2);
  assert.equal(figs[0].className, "eo-blocked-external-image", "hostile wrap token must be rejected");
  assert.equal(figs[0].style.width, "320px", "zero widthEmu falls back to 320px");
  assert.equal(figs[0].style.minHeight || "", "", "zero heightEmu omits inline minHeight");
  assert.equal(figs[1].style.width, "602px", "extreme widthEmu clamps to 602px");
  assert.equal(figs[1].style.minHeight, "480px", "extreme heightEmu clamps to 480px");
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
