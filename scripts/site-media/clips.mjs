// The clips: a recording of one scene each, typed at a human pace with the pointer gliding to every button and menu entry.
// The recordings are of the real app at 1280x800, in the light and in the dark scheme. The copilot clip requires a real connected
// model (Google AI API key via the local loopback bridge or a local loopback model server); staged/fixture answers are never used.
import fs from "node:fs";
import path from "node:path";
import { insertChart, sumAndFill, typeTable } from "./sheet-scene.mjs";
import { writeReport } from "./doc-scene.mjs";
import { insertSlideChart, writeSlide } from "./slide-scene.mjs";
import { editTitle, openSample } from "./hwp-scene.mjs";
import {
  interactCopilotBase,
  interactCopilotBoard,
  interactCopilotDoc,
  interactCopilotHwp,
  interactCopilotPdf,
  interactCopilotSheet,
  interactCopilotSlide,
  keepHwpEditorPort,
  setupCopilotBase,
  setupCopilotBoard,
  setupCopilotDoc,
  setupCopilotHwp,
  setupCopilotPdf,
  setupCopilotSheet,
  setupCopilotSlide,
} from "./copilot-scene.mjs";
import { durationOf } from "./encode.mjs";
import { CLIP, READY, finish, openModule, sleep } from "./lib.mjs";

const HOLD_END_MS = 1800;

export const CLIPS = [
  { id: "doc", module: "DOC", caption: "document", scene: (page) => writeReport(page, 30) },
  {
    id: "sheet",
    module: "SHEET",
    caption: "sheet",
    gifName: "hero.gif",
    gifMaxSeconds: 14,
    scene: async (page) => {
      await typeTable(page, 35);
      await sumAndFill(page, 45);
      await insertChart(page);
    },
  },
  {
    id: "hwp",
    module: "HWP",
    caption: "hwp",
    scene: async (page) => {
      await openSample(page);
      await editTitle(page, 90);
    },
  },
  {
    id: "slide",
    module: "SLIDE",
    caption: "slide",
    scene: async (page) => {
      await writeSlide(page, 45);
      await insertSlideChart(page, 40);
    },
  },
  {
    id: "copilot",
    module: "SHEET",
    caption: "copilot",
    requiresModel: true,
    gifName: "copilot.gif",
    gifMaxSeconds: 26,
    gifAlign: "end",
    setup: setupCopilotSheet,
    scene: (page) => interactCopilotSheet(page),
  },
  {
    id: "copilot-doc",
    module: "DOC",
    caption: "copilot document",
    requiresModel: true,
    gifName: "copilot-doc.gif",
    gifMaxSeconds: 26,
    gifAlign: "end",
    setup: setupCopilotDoc,
    scene: (page) => interactCopilotDoc(page),
  },
  {
    id: "copilot-hwp",
    module: "HWP",
    caption: "copilot hwp",
    requiresModel: true,
    gifName: "copilot-hwp.gif",
    gifMaxSeconds: 26,
    gifAlign: "end",
    initScript: keepHwpEditorPort,
    setup: setupCopilotHwp,
    scene: (page) => interactCopilotHwp(page),
  },
  {
    id: "copilot-slide",
    module: "SLIDE",
    caption: "copilot slide",
    requiresModel: true,
    gifName: "copilot-slide.gif",
    gifMaxSeconds: 26,
    gifAlign: "end",
    setup: setupCopilotSlide,
    scene: (page) => interactCopilotSlide(page),
  },
  {
    id: "copilot-base",
    module: "BASE",
    caption: "copilot base",
    requiresModel: true,
    setup: setupCopilotBase,
    scene: (page) => interactCopilotBase(page),
  },
  {
    id: "copilot-board",
    module: "BOARD",
    caption: "copilot board",
    requiresModel: true,
    setup: setupCopilotBoard,
    scene: (page) => interactCopilotBoard(page),
  },
  {
    id: "copilot-pdf",
    module: "PDF",
    caption: "copilot pdf",
    requiresModel: true,
    needsPdf: true,
    setup: setupCopilotPdf,
    scene: (page) => interactCopilotPdf(page),
  },
];

/**
 * Computes `{ start, length }` in seconds for a recorded clip. Anchors to the actual encoded WebM end (`recordedDuration`)
 * when available so cold WebKit `newPage()` startup or setup-phase screencast drift never leaks setup frames or chops off the ending.
 */
export function computeClipSpan({ pageAt, cutAt, endAt, recordedDuration = null }) {
  const rawLength = Math.max(0.5, (endAt - cutAt) / 1000 - 0.5);
  const wallStart = Math.max(0, (cutAt - pageAt) / 1000 + 0.5);
  if (Number.isFinite(recordedDuration) && recordedDuration > 0) {
    const length = Math.min(rawLength, recordedDuration);
    const start = Math.max(0, recordedDuration - length);
    return { start, length };
  }
  return { start: wallStart, length: rawLength };
}

/** Records `clip` in `scheme` and returns `{ source, start, length }`: the recording and the span of it that holds the scene. */
export async function recordClip(session, clip, scheme, dir, context = {}) {
  const run = await openModule(session, { module: clip.module, scheme, viewport: CLIP, cursor: true, video: dir, waitFor: READY[clip.module], initScript: clip.initScript || null });
  if (clip.setup) await clip.setup(run.page, context);
  const cutAt = clip.setup ? Date.now() : run.readyAt;
  // The page fades in as it loads (or settles after setup): the cut starts after that.
  await sleep(700);
  await clip.scene(run.page, context);
  await sleep(HOLD_END_MS);
  const endAt = Date.now();
  const recorded = await finish(run);
  const source = path.join(dir, `${clip.id}-${scheme}.webm`);
  fs.renameSync(recorded, source);
  const recordedDuration = durationOf(source);
  const { start, length } = computeClipSpan({ pageAt: run.pageAt, cutAt, endAt, recordedDuration });
  return { source, start, length };
}
