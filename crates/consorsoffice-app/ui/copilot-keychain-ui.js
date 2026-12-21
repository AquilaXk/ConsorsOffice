// ConsorsOffice 코파일럿 OS 키체인 opt-in 저장 UI 제어기 (PD-498).

(function (host) {
  "use strict";

  const MAX_NOTICE_BYTES = 512;

  function cleanNotice(raw) {
    if (typeof raw !== "string" || raw.length > MAX_NOTICE_BYTES) return "";
    for (let i = 0; i < raw.length; i += 1) {
      const code = raw.charCodeAt(i);
      if ((code >= 0 && code <= 31) || code === 127) return "";
    }
    return raw.trim();
  }

  function createKeychainUiController({ document, isDesktopMode, isDialogDirty, onDirty } = {}) {
    let enabled = false;
    let notice = "";
    const byId = (id) => document.getElementById(id);
    const desktop = () => (typeof isDesktopMode === "function" ? Boolean(isDesktopMode()) : false);

    const isDialogPending = () => Boolean(host.__CONSORSOFFICE_DIALOG_LAZY__?.isPending?.("copilot-model-dialog", document));

    function syncDialog(force = false) {
      if (isDialogPending()) return;
      const toggle = byId("copilot-keychain-toggle");
      if (!toggle) return;
      const row = toggle.closest?.(".dialog-row");
      const show = desktop();
      if (row) row.hidden = !show;
      toggle.disabled = !show;
      if (show && (force || !(typeof isDialogDirty === "function" && isDialogDirty()))) {
        toggle.checked = enabled;
      }
    }

    function applySnapshot(snap, force = false) {
      if (!snap || typeof snap !== "object") return;
      enabled = Boolean(snap.keychainEnabled);
      notice = cleanNotice(snap.keychainNotice);
      if (isDialogPending()) return;
      syncDialog(force);
      const dialog = byId("copilot-model-dialog");
      const statusEl = byId("copilot-model-status");
      if (notice && dialog?.open && statusEl) statusEl.textContent = notice;
    }

    function bind() {
      const toggle = byId("copilot-keychain-toggle");
      toggle?.addEventListener("change", () => {
        onDirty?.();
      });
      syncDialog(true);
    }

    function applyToPatch(patch) {
      const toggle = byId("copilot-keychain-toggle");
      if (!toggle || toggle.disabled) return patch;
      const checked = Boolean(toggle.checked);
      if (checked !== enabled) patch.keychainEnabled = checked;
      return patch;
    }

    function handleCommitResult(result, statusEl) {
      const text = cleanNotice(result?.keychainNotice);
      if (!text) return { keepOpen: false };
      if (statusEl) statusEl.textContent = text;
      applySnapshot(result, true);
      if (statusEl) statusEl.textContent = text;
      return { keepOpen: true };
    }

    function handleDeleteResult(result, statusEl, fallbackText) {
      if (!statusEl) return;
      statusEl.textContent = cleanNotice(result?.keychainNotice) || fallbackText || "";
    }

    return {
      applySnapshot,
      syncDialog,
      bind,
      applyToPatch,
      handleCommitResult,
      handleDeleteResult,
    };
  }

  host.__CONSORSOFFICE_COPILOT_KEYCHAIN_UI__ = {
    MAX_NOTICE_BYTES,
    createKeychainUiController,
  };
})(globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis);
