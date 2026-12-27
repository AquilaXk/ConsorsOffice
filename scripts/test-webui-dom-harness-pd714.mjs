import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, listWorkspaceScriptNames } from "./webui-dom-harness.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const INDEX_HTML = fs.readFileSync(path.join(REPO, "crates/consorsoffice-app/ui/index.html"), "utf8");

function classicScriptNamesFromIndex() {
  const names = [];
  const tagRe = /<script\b([^>]*)>/gi;
  const srcRe = /\bsrc\s*=\s*"\.\/([^"]+)"/i;
  const moduleRe = /\btype\s*=\s*"module"/i;
  let match;
  while ((match = tagRe.exec(INDEX_HTML)) !== null) {
    const attrs = match[1];
    const src = srcRe.exec(attrs);
    if (!src || moduleRe.test(attrs)) continue;
    names.push(src[1]);
  }
  return names;
}

const SAVED_AT_TEXT_RE = /^\d{4}\.\d{1,2}\.\d{1,2}\. (?:오전|오후) \d{1,2}:\d{2}에 마지막으로 저장되었습니다\.$/;
const FIXED_CLOCK_MS = Date.UTC(2026, 11, 27, 12, 29, 59, 900);

function documentSignature(node, parentId = "") {
  if (node.nodeType === 3) {
    const text = node.textContent;
    if (parentId === "status-save-time" && SAVED_AT_TEXT_RE.test(text)) {
      return ["#text", "<clock>에 마지막으로 저장되었습니다."];
    }
    return ["#text", text];
  }
  const id = node._attrs.get("id") || "";
  const attrs = [...node._attrs.entries()].map(([name, value]) =>
    name === "data-saved-at" ? [name, "<clock>"] : [name, value]
  );
  const children = node.childNodes.map((child) => documentSignature(child, id));
  const content =
    node.tagName === "TEMPLATE" && node.content
      ? node.content.childNodes.map((child) => documentSignature(child, ""))
      : null;
  return [node.tagName, attrs, children, content];
}

test("PD-714: the harness runs every classic index.html script in page order, including slide pen and ribbon", async () => {
  const expected = classicScriptNamesFromIndex();
  assert.equal(new Set(expected).size, expected.length, "index.html lists each classic script once");
  assert.deepEqual(listWorkspaceScriptNames(), expected);
  assert.ok(expected.includes("slide-pen.js"), "slide-pen.js is parsed from index.html");
  assert.ok(expected.includes("slide-ribbon-identical.js"), "slide-ribbon-identical.js is parsed from index.html");
  assert.ok(!expected.includes("solid-boot.js"), "the module script is left to the ESM runtime");
  assert.ok(expected.indexOf("slide-pen.js") < expected.indexOf("ribbon-chrome.js"));
  assert.ok(expected.indexOf("slide-ribbon-identical.js") < expected.indexOf("ribbon-chrome.js"));

  const h = await createWorkspaceHarness();
  assert.equal(typeof h.host.__CONSORSOFFICE_SLIDE_PEN__, "object", "slide-pen.js executed");
  assert.equal(typeof h.host.__CONSORSOFFICE_SLIDE_IDENTICAL__, "object", "slide-ribbon-identical.js executed");
  assert.equal(typeof h.sandbox.__CONSORSOFFICE_CREATE_OFFLINE_RPC__, "function", "test support loaded after sheet-utils");
  assert.equal(typeof h.host.__CONSORSOFFICE_SOLID__?.createSignal, "function", "Solid runtime is available");
});

test("PD-714: a cloned initial DOM matches a freshly parsed DOM and keeps its own nodes", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: FIXED_CLOCK_MS });
  const parsedFirst = await createWorkspaceHarness();
  const cloned = await createWorkspaceHarness();
  const parsedAgain = await createWorkspaceHarness({ transformHtml: (html) => html });

  const baseline = documentSignature(parsedAgain.document.documentElement);
  assert.deepEqual(documentSignature(parsedFirst.document.documentElement), baseline);
  assert.deepEqual(documentSignature(cloned.document.documentElement), baseline);

  const clonedApp = cloned.document.getElementById("app");
  const parsedApp = parsedAgain.document.getElementById("app");
  assert.ok(clonedApp && parsedApp, "id lookups work in both trees");
  assert.notEqual(clonedApp, parsedApp, "cloned tree does not share nodes with another tree");
  assert.notEqual(cloned.document.body, parsedAgain.document.body);

  const clonedStatus = cloned.document.getElementById("status-command-feedback");
  const parsedStatus = parsedAgain.document.getElementById("status-command-feedback");
  clonedStatus.textContent = "clone-only";
  assert.notEqual(parsedStatus.textContent, "clone-only");
  assert.equal(cloned.document.querySelector("#pane-sheet") !== null, parsedAgain.document.querySelector("#pane-sheet") !== null);
});

test("PD-714: minute-boundary save timestamps do not flake while real text differences still fail", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: FIXED_CLOCK_MS });
  const beforeMinuteRoll = await createWorkspaceHarness();
  t.mock.timers.tick(200); // crosses 21:29:59.900 -> 21:30:00.100 (KST) / 12:29:59.900 -> 12:30:00.100 (UTC)
  const afterMinuteRoll = await createWorkspaceHarness({ transformHtml: (html) => html });

  const beforeText = beforeMinuteRoll.document.getElementById("status-save-time").textContent;
  const afterText = afterMinuteRoll.document.getElementById("status-save-time").textContent;
  assert.match(beforeText, SAVED_AT_TEXT_RE);
  assert.match(afterText, SAVED_AT_TEXT_RE);
  assert.notEqual(beforeText, afterText, "minute boundary produces distinct formatted save times");

  const expectedSig = documentSignature(afterMinuteRoll.document.documentElement);
  assert.deepEqual(documentSignature(beforeMinuteRoll.document.documentElement), expectedSig);

  // Normalization stays scoped to valid saved-time text inside #status-save-time.
  beforeMinuteRoll.document.getElementById("status-save-time").textContent = "unexpected save text";
  assert.notDeepEqual(documentSignature(beforeMinuteRoll.document.documentElement), expectedSig);

  beforeMinuteRoll.document.getElementById("status-save-time").textContent = beforeText;
  assert.deepEqual(documentSignature(beforeMinuteRoll.document.documentElement), expectedSig);

  beforeMinuteRoll.document.getElementById("status-command-feedback").textContent = "drift";
  assert.notDeepEqual(documentSignature(beforeMinuteRoll.document.documentElement), expectedSig);
});
