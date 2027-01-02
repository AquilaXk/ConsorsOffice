import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { EDIT_MARKER, FIXTURE_SOURCE, SMOKE_FILE_NAME, fixturePath } from "./fixture.mjs";

const sha256 = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
const sourceHash = sha256(fs.readFileSync(FIXTURE_SOURCE));

async function editorText() {
  return (await browser.$("#doc-editor").getText().catch(() => "")) || "";
}

async function waitForEditorText(fragment, timeout = 30000) {
  await browser.waitUntil(async () => (await editorText()).includes(fragment), {
    timeout,
    timeoutMsg: `the editor did not show ${JSON.stringify(fragment)}`,
  });
}

async function saveState() {
  return (await browser.$("#eo-titlebar-save-state").getAttribute("data-save-state").catch(() => "")) || "";
}

/**
 * Reads visible text via DOM `textContent` after verifying layout visibility.
 * WebKitGTK WebDriver's `getElementText()` returns `""` for flex spans styled with
 * `overflow: hidden; text-overflow: ellipsis; white-space: nowrap` (such as
 * `#eo-titlebar-filename` and `#status-command-feedback`), even when painted on screen.
 * Fails closed to `""` when the element is missing, hidden, or has a zero-area box.
 */
async function visibleText(selector) {
  const text = await browser
    .execute((sel) => {
      const el = document.querySelector(sel);
      if (!el || !el.isConnected) return "";
      const style = window.getComputedStyle(el);
      if (
        !style ||
        style.display === "none" ||
        style.visibility === "hidden" ||
        style.visibility === "collapse"
      ) {
        return "";
      }
      for (let node = el; node; node = node.parentElement) {
        if (node.hidden) return "";
        const nodeStyle = node === el ? style : window.getComputedStyle(node);
        if (!nodeStyle || nodeStyle.display === "none" || Number.parseFloat(nodeStyle.opacity) <= 0) {
          return "";
        }
      }
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return "";
      return el.textContent ?? "";
    }, selector)
    .catch(() => "");
  return typeof text === "string" ? text : "";
}

describe("Linux GUI smoke: fixture open, edit, save, reopen", () => {
  it("opens the copied fixture through the desktop shell", async () => {
    await waitForEditorText("Hello Open XML");
    const title = await visibleText("#eo-titlebar-filename");
    assert.equal(title.trim(), SMOKE_FILE_NAME);
    assert.equal(sha256(fs.readFileSync(fixturePath())), sourceHash, "opening must not rewrite the fixture");
  });

  it("edits the document in the editor surface", async () => {
    const editor = await browser.$("#doc-editor");
    await editor.click();
    await browser.keys(["Control", "End"]);
    await browser.keys(Array.from(EDIT_MARKER));
    await waitForEditorText(EDIT_MARKER);
    await browser.waitUntil(async () => (await saveState()) === "unsaved", {
      timeout: 10000,
      timeoutMsg: "editing the document did not mark it unsaved",
    });
  });

  it("saves back to the opened fixture in place", async () => {
    await browser.$("#eo-quick-save").click();
    await browser.waitUntil(async () => {
      const feedback = await visibleText("#status-command-feedback");
      return feedback.includes("문서 저장 완료") && (await saveState()) === "saved";
    }, {
      timeout: 60000,
      timeoutMsg: "saving the edited fixture did not complete",
    });
    const saved = fs.readFileSync(fixturePath());
    assert.ok(saved.length > 0, "the saved fixture is not empty");
    assert.notEqual(sha256(saved), sourceHash, "the saved fixture must differ from the original copy");
  });

  it("reopens the saved fixture and sees the edit", async () => {
    await browser.reloadSession();
    await waitForEditorText(EDIT_MARKER);
    const title = await visibleText("#eo-titlebar-filename");
    assert.equal(title.trim(), SMOKE_FILE_NAME);
    assert.ok((await editorText()).includes(EDIT_MARKER), "the reopened document keeps the saved edit");
  });
});
