import assert from "node:assert/strict";
import fs from "node:fs";
import test, { after } from "node:test";
import { closeNativeHwpEngine } from "./test-support/native-hwp-client.mjs";
import { DEFAULT_FIXTURE, EDIT_MARKER, readDocumentText } from "./windows-gui-smoke.mjs";

after(async () => {
  await closeNativeHwpEngine();
});

test("the Windows GUI smoke reads the committed HWP fixture with the native HWP engine", async () => {
  assert.match(EDIT_MARKER, /^[a-z0-9]+$/);
  assert.equal(fs.existsSync(DEFAULT_FIXTURE), true, "the fixture is tracked");
  const text = await readDocumentText(fs.readFileSync(DEFAULT_FIXTURE));
  assert.match(text, /가 문단/);
  assert.equal(text.includes(EDIT_MARKER), false);
});
