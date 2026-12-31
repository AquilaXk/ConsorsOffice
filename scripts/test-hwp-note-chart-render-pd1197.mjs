// PD-1197: footnote/endnote nested chart addresses and note-scoped control matching.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");

async function importStudioModules() {
  const { registerHooks } = await import("node:module");
  const hwpSrcRoot = path.join(REPO, "apps/hwp-studio/src");
  const hwpUpstreamRoot = path.join(hwpSrcRoot, "upstream");
  const resolveCandidate = (baseDir, rel) => {
    const clean = rel.replace(/\.(?:ts|js)$/, "");
    for (const cand of [
      path.join(baseDir, rel),
      path.join(baseDir, `${clean}.ts`),
      path.join(baseDir, clean, "index.ts"),
    ]) {
      if (fs.existsSync(cand) && fs.statSync(cand).isFile()) return cand;
    }
    return null;
  };
  const aliasHook = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier.startsWith("@/")) {
        const rel = specifier.slice(2);
        const hit = resolveCandidate(hwpSrcRoot, rel) || resolveCandidate(hwpUpstreamRoot, rel);
        if (hit) return nextResolve(pathToFileURL(hit).href, context);
      }
      if ((specifier.startsWith("./") || specifier.startsWith("../")) && context.parentURL?.startsWith("file://")) {
        const parentDir = path.dirname(fileURLToPath(context.parentURL));
        const direct = resolveCandidate(parentDir, specifier);
        if (direct) return nextResolve(pathToFileURL(direct).href, context);
        if (parentDir.startsWith(hwpUpstreamRoot)) {
          const relFromUpstream = path.relative(hwpUpstreamRoot, path.resolve(parentDir, specifier));
          const overlayHit = resolveCandidate(hwpSrcRoot, relFromUpstream);
          if (overlayHit) return nextResolve(pathToFileURL(overlayHit).href, context);
        }
      }
      return nextResolve(specifier, context);
    },
  });
  try {
    const target = await import("../apps/hwp-studio/src/upstream/core/chart-data-target.ts");
    const policy = await import("../apps/hwp-studio/src/upstream/engine/picture-hit-policy.ts");
    return { ...target, ...policy };
  } finally {
    aliasHook.deregister();
  }
}

const NOTES = [
  {
    index: 5, section: 0, paragraph: 0, control: 0,
    container: [{ kind: "footnote", control: 0, paragraph: 1 }],
  },
  {
    index: 6, section: 0, paragraph: 0, control: 0,
    container: [{ kind: "footnote", control: 1, paragraph: 0 }],
  },
  {
    index: 7, section: 0, paragraph: 0, control: 1,
    container: [{ kind: "endnote", control: 0, paragraph: 2 }],
  },
];

function noteSelection(overrides = {}) {
  return {
    sec: 0, ppi: 0, ci: 0, type: "ole",
    noteRef: { kind: "footnote", sectionIdx: 0, paraIdx: 0, controlIdx: 0, noteParaIdx: 1, innerControlIdx: 0 },
    chartContainer: [{ kind: "footnote", control: 0, paragraph: 1 }],
    ...overrides,
  };
}

test("note chart refs resolve distinctly by noteRef and chart container path", async () => {
  const { chartTargetFromSelection, matchChartRef } = await importStudioModules();
  const first = chartTargetFromSelection(noteSelection());
  assert.ok(first, "note selection normalizes");
  assert.deepEqual(first.chartContainer, [{ kind: "footnote", control: 0, paragraph: 1 }]);
  assert.deepEqual(first.noteRef, {
    kind: "footnote", sectionIdx: 0, paraIdx: 0, controlIdx: 0, noteParaIdx: 1, innerControlIdx: 0,
  });
  assert.equal(matchChartRef(NOTES, first)?.index, 5);

  const second = chartTargetFromSelection(noteSelection({
    ci: 0,
    noteRef: { kind: "footnote", sectionIdx: 0, paraIdx: 0, controlIdx: 1, noteParaIdx: 0, innerControlIdx: 0 },
    chartContainer: [{ kind: "footnote", control: 1, paragraph: 0 }],
  }));
  assert.equal(matchChartRef(NOTES, second)?.index, 6);

  const endnote = chartTargetFromSelection(noteSelection({
    ci: 1,
    noteRef: { kind: "endnote", sectionIdx: 0, paraIdx: 0, controlIdx: 0, noteParaIdx: 2, innerControlIdx: 1 },
    chartContainer: [{ kind: "endnote", control: 0, paragraph: 2 }],
  }));
  assert.equal(matchChartRef(NOTES, endnote)?.index, 7);
});

test("noteRef-only selection still matches the enumerated note chart", async () => {
  const { chartTargetFromSelection, matchChartRef } = await importStudioModules();
  const target = chartTargetFromSelection({
    sec: 0, ppi: 0, ci: 0, type: "ole",
    noteRef: { kind: "footnote", sectionIdx: 0, paraIdx: 0, controlIdx: 1, noteParaIdx: 0, innerControlIdx: 0 },
  });
  assert.ok(target);
  assert.equal(target.chartContainer, undefined);
  assert.equal(matchChartRef(NOTES, target)?.index, 6);
});

test("mismatched note paragraph or inner control fails closed", async () => {
  const { chartTargetFromSelection, matchChartRef } = await importStudioModules();
  const wrongNotePara = chartTargetFromSelection(noteSelection({
    noteRef: { kind: "footnote", sectionIdx: 0, paraIdx: 0, controlIdx: 0, noteParaIdx: 0, innerControlIdx: 0 },
    chartContainer: [{ kind: "footnote", control: 0, paragraph: 1 }],
  }));
  assert.equal(matchChartRef(NOTES, wrongNotePara), null);

  const wrongInner = chartTargetFromSelection(noteSelection({
    noteRef: { kind: "footnote", sectionIdx: 0, paraIdx: 0, controlIdx: 0, noteParaIdx: 1, innerControlIdx: 4 },
    chartContainer: [{ kind: "footnote", control: 0, paragraph: 1 }],
  }));
  assert.equal(matchChartRef(NOTES, wrongInner), null);

  const wrongKind = chartTargetFromSelection(noteSelection({
    noteRef: { kind: "endnote", sectionIdx: 0, paraIdx: 0, controlIdx: 0, noteParaIdx: 1, innerControlIdx: 0 },
    chartContainer: [{ kind: "endnote", control: 0, paragraph: 1 }],
  }));
  assert.equal(matchChartRef(NOTES, wrongKind), null);
});

test("note controls stay supported for pointer selection", async () => {
  const { isSupportedPictureControl, isMasterPageDecoration } = await importStudioModules();
  const noteChart = {
    type: "ole", x: 10, y: 20, w: 200, h: 120, plane: 2,
    secIdx: 0, paraIdx: 0, controlIdx: 0,
    noteRef: { kind: "footnote", sectionIdx: 0, paraIdx: 0, controlIdx: 0, noteParaIdx: 1, innerControlIdx: 0 },
    chartContainer: [{ kind: "footnote", control: 0, paragraph: 1 }],
  };
  assert.equal(isSupportedPictureControl(noteChart), true);
  assert.equal(isMasterPageDecoration(noteChart), false);
  const noteImage = { type: "image", plane: 2, noteRef: noteChart.noteRef };
  assert.equal(isSupportedPictureControl(noteImage), true);
});
