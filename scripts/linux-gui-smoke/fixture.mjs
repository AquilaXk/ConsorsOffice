import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export const FIXTURE_SOURCE = path.join(REPO, "fixtures/real-corpus/docx/docx-001.docx");
export const SMOKE_FILE_NAME = "smoke.docx";
export const EDIT_MARKER = "EOGUISMOKE7F3A";

/** Working directory for the copied fixture and failure captures. */
export function workDir() {
  return process.env.EO_SMOKE_WORKDIR
    ? path.resolve(process.env.EO_SMOKE_WORKDIR)
    : path.join(os.tmpdir(), "consorsoffice-linux-gui-smoke");
}

/** The writable fixture copy the desktop shell opens, edits and saves in place. */
export function fixturePath() {
  return path.join(workDir(), SMOKE_FILE_NAME);
}

/** Resets the working directory with a fresh copy of the source fixture. */
export function prepareFixture() {
  if (!fs.existsSync(FIXTURE_SOURCE)) {
    throw new Error(`Linux GUI smoke fixture is missing: ${FIXTURE_SOURCE}`);
  }
  fs.mkdirSync(workDir(), { recursive: true });
  const target = fixturePath();
  fs.copyFileSync(FIXTURE_SOURCE, target);
  return target;
}
