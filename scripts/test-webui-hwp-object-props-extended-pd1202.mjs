// PD-1202: extended picture/shape properties, document-swap selection reset,
// nested equation/hyperlink addressing and the insert:memo-here command.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readText } from "./test-support/read-text.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const read = (rel) => readText(path.join(REPO, rel));

async function importBridge() {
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
    const { WasmBridge } = await import("../apps/hwp-studio/src/core/wasm-bridge.ts");
    return WasmBridge;
  } finally {
    aliasHook.deregister();
  }
}

function nestedSnapshot() {
  return {
    revision: 0,
    sectionCount: 1,
    pageCount: 1,
    paraCounts: [1],
    sourceFormat: "hwp",
    pageInfos: [],
    editorCache: {
      sections: [{
        totalParagraphs: 1,
        paragraphs: [{
          text: "본문",
          controls: [
            { kind: "table", char_offset: 0, table_index: 0, rows: 1, cols: 1 },
            {
              kind: "footnote", char_offset: 0, number: 1, is_endnote: false, text: "a over b",
              paragraphs: [{
                text: "a over b",
                controls: [{
                  kind: "equation", char_offset: 0, script: "a over b", fontSize: 1100,
                  color: 0, width: 0, height: 0, treatAsChar: true, baseline: 0, fontName: "",
                }],
              }],
            },
          ],
          tables: [{
            tableIndex: 0,
            dims: { rows: 1, cols: 1 },
            bboxes: [],
            cells: [{
              row: 0, col: 0, rowSpan: 1, colSpan: 1,
              paragraphs: ["셀 링크글자 뒤", "x^2 + y^2"],
              paragraphControls: [
                [{
                  kind: "field", field_kind: "hyperlink", char_offset: 2, text: "링크글자",
                  name: "https://example.com/cell", command: "https://example.com/cell",
                  uri: "https://example.com/cell", fieldId: 1, fieldIndex: 0, charStart: 2, charEnd: 6,
                }],
                [{
                  kind: "equation", char_offset: 0, script: "x^2 + y^2", fontSize: 1200,
                  color: 0, width: 0, height: 0, treatAsChar: true, baseline: 0, fontName: "",
                }],
              ],
            }],
          }],
        }],
      }],
      headerFooters: {
        0: {
          section_index: 0,
          headers: [{
            apply_page: "both",
            text: "alpha + beta",
            paragraphs: ["alpha + beta"],
            is_page_number: false,
            paragraphControls: [[{
              kind: "equation", char_offset: 0, script: "alpha + beta", fontSize: 1100,
              color: 0, width: 0, height: 0, treatAsChar: true, baseline: 0, fontName: "",
            }]],
          }],
          footers: [],
        },
      },
    },
  };
}

function makeNestedRpc() {
  const sent = [];
  let revision = 0;
  const rpc = {
    async invoke(payload) {
      sent.push(payload);
      if (payload.op === "createBlank") {
        return { response: { ok: true, sessionId: "nested-session", snapshot: nestedSnapshot() } };
      }
      if (payload.op === "executeBatch" || payload.op === "executeCommand" || payload.op === "insertHyperlink"
        || payload.op.startsWith("insert") || payload.op.startsWith("update")
        || payload.op.startsWith("remove") || payload.op.startsWith("set") || payload.op.startsWith("delete")) {
        revision += 1;
        return {
          response: {
            ok: true, revision, pageCount: 1, sectionCount: 1, paraCounts: [1],
            canUndo: true, canRedo: false,
          },
        };
      }
      return { response: { ok: true } };
    },
    reply() { return { accepted: false }; },
    setDirectTransport() {},
    hasTransport() { return true; },
    relay: { add() { return () => {}; } },
  };
  return { rpc, sent };
}

test("document replacement clears selection state in one place and the audit no longer relies on order", () => {
  const handler = read("apps/hwp-studio/src/upstream/engine/input-handler.ts");
  assert.match(handler, /resetDocumentScopedSelection\(\): void \{/);
  assert.match(handler, /eventBus\.on\('document-swapped', \(\) => \{[\s\S]*?this\.resetDocumentScopedSelection\(\);/);
  assert.match(handler, /deactivate\(\): void \{[\s\S]*?this\.resetDocumentScopedSelection\(\);/);
  assert.match(handler, /resetDerivedStateAfterHistoryJump\(\): void \{[\s\S]*?this\.resetDocumentScopedSelection\(\);/);
  const resetBody = handler.slice(handler.indexOf("resetDocumentScopedSelection(): void {"), handler.indexOf("private resetDerivedStateAfterHistoryJump"));
  assert.match(resetBody, /exitPictureObjectSelection\(\)/);
  assert.match(resetBody, /exitTableObjectSelection\(\)/);
  assert.match(resetBody, /exitCellSelectionMode\(\)/);
  assert.match(resetBody, /pictureObjectRenderer\?\.clear\(\)/);
  assert.match(resetBody, /tableObjectRenderer\?\.clear\(\)/);
  const pipeline = read("apps/hwp-studio/src/embed/open-pipeline.ts");
  assert.match(pipeline, /const docInfo = await wasm\.createNewDocument\(\);[\s\S]*?eventBus\.emit\('document-swapped'\);/);
  const audit = read("scripts/webkit-dom/audit-box-width.mjs");
  const listStart = audit.indexOf("const HWP_DIALOG_COMMANDS = [");
  const list = audit.slice(listStart, audit.indexOf("\n];", listStart));
  const fixtureAt = Math.max(
    list.indexOf('"equation-select"'),
    list.indexOf('"picture-select"'),
    list.indexOf('"shape-select"'),
  );
  const tableAt = list.indexOf('["HWP 표 개체 속성", "format:object-properties", "table-object"]');
  assert.ok(fixtureAt > 0 && tableAt > fixtureAt, "table object step sails after fixture selection steps (no order workaround)");
});

test("insert:memo-here routes to the native memo dialog and is included in the HWP audit", () => {
  const memo = read("apps/hwp-studio/src/command/memo.ts");
  assert.match(memo, /id: 'insert:memo-here'/);
  assert.match(memo, /openMemoDialog\(services, controller, \{ \.\.\.\(params \?\? \{\}\), compose: 'insert' \}, false\)/);
  assert.match(memo, /return \[memoCommand, memoHereCommand, memoListCommand, memoShapeCommand\]/);
  const audit = read("scripts/webkit-dom/audit-box-width.mjs");
  assert.ok(audit.includes('["HWP 메모 넣기", "insert:memo-here", "memo-select"]'));
  assert.match(audit, /const prepareMemoHere = async \(\) => \{[\s\S]*?focusTarget[\s\S]*?body_paragraph/);
  assert.match(audit, /if \(prep === "memo-select"\) \{\s*await prepareMemoHere\(\);/);
});

test("picture/shape extended fields are wired through the dialog, apply model and types", () => {
  const apply = read("apps/hwp-studio/src/upstream/ui/picture-props-apply-model.ts");
  assert.match(apply, /fillPatternSelectToType/);
  assert.match(apply, /gradientTypeFromSelect/);
  assert.match(apply, /appendNestedEffects/);
  assert.match(apply, /reflectionEnabled/);
  assert.match(apply, /shadowTransparency/);
  assert.match(apply, /gradientStartColor/);
  const dialog = read("apps/hwp-studio/src/upstream/ui/picture-props-dialog.ts");
  assert.match(dialog, /populateShadowFields\(/);
  assert.match(dialog, /populateEffectTabs\(/);
  assert.match(dialog, /populateShapeCaption\(/);
  assert.match(dialog, /fillPatternTypeToSelect\(sp\.fillPatType\)/);
  assert.match(dialog, /gradientSelectFromType\(sp\.gradientType\)/);
  assert.match(dialog, /this\.reflectionNoneCheck\.checked = !props\.reflectionEnabled/);
  assert.match(dialog, /this\.glowNoneCheck\.checked = !props\.glowEnabled/);
  assert.match(dialog, /this\.softEdgeNoneCheck\.checked = !props\.softEdgeEnabled/);
  const types = read("apps/hwp-studio/src/upstream/core/types.ts");
  for (const key of ["reflectionEnabled", "glowColor", "softEdgeSize", "shadowTransparency", "gradientEndColor", "fillPatType"]) {
    assert.ok(types.includes(key), `types declare ${key}`);
  }
  const session = read("crates/consorsoffice-formats/src/hwp_engine/session.rs");
  assert.match(session, /PICTURE_EXT_KEYS/);
  assert.match(session, /SHAPE_EXT_KEYS/);
  assert.match(session, /read_hwp_session_meta/);
  assert.match(session, /patch_exported_with_session_meta/);
});

test("bridge addresses cell, note and header equations and cell hyperlinks", async () => {
  const WasmBridge = await importBridge();
  const { rpc, sent } = makeNestedRpc();
  const bridge = new WasmBridge(rpc);
  await bridge.createNewDocument();
  const cellPath = [{ controlIndex: 0, cellIndex: 0, cellParaIndex: 0 }];
  const equationCellPath = [{ controlIndex: 0, cellIndex: 0, cellParaIndex: 1 }];

  const context = bridge.getHyperlinkContext({ section: 0, para: 0, cellPath: [[0, 0, 0]] });
  assert.equal(context.text, "셀 링크글자 뒤");
  assert.deepEqual(context.links, [{
    fieldId: 1, start: 2, end: 6, text: "링크글자", uri: "https://example.com/cell",
  }]);
  assert.equal(bridge.insertHyperlink({ section: 0, para: 0, cellPath: [[0, 0, 0]] }, 0, 2, "https://example.org/cell"), 1);

  assert.equal(bridge.getEquationProperties(0, 0, 0, undefined, undefined, equationCellPath).script, "x^2 + y^2");
  bridge.setEquationProperties(0, 0, 0, undefined, undefined, { script: "a^2", fontSize: 1400 }, equationCellPath);
  assert.equal(bridge.getEquationProperties(0, 0, 0, undefined, undefined, equationCellPath).script, "a^2");

  const headerFooter = { kind: "header", outerParaIdx: 0, outerControlIdx: 0 };
  assert.equal(bridge.getEquationProperties(0, 0, 0, undefined, undefined, undefined, headerFooter).script, "alpha + beta");
  bridge.setEquationProperties(0, 0, 0, undefined, undefined, { script: "gamma" }, undefined, headerFooter);

  const noteRef = { kind: "footnote", sectionIdx: 0, paraIdx: 0, controlIdx: 0, noteParaIdx: 0, innerControlIdx: 0 };
  assert.equal(bridge.getNoteEquationProperties(noteRef).script, "a over b");
  bridge.setNoteEquationProperties(noteRef, { script: "c over d" });

  const deleted = JSON.parse(bridge.deleteEquationControl(0, 0, 0, equationCellPath));
  assert.deepEqual(deleted, { ok: true });
  await bridge.flushPendingOps();

  const linkOp = sent.find((entry) => entry.op === "insertHyperlink");
  assert.deepEqual(linkOp.cellPath, cellPath);
  assert.equal(linkOp.uri, "https://example.org/cell");
  const setOps = sent.filter((entry) => entry.op === "setEquationProperties");
  assert.equal(setOps.length, 3);
  assert.deepEqual(setOps[0].cellPath, equationCellPath);
  assert.equal(setOps[0].properties.script, "a^2");
  assert.deepEqual(setOps[1].headerFooter, headerFooter);
  assert.equal(setOps[1].properties.script, "gamma");
  assert.equal(setOps[2].noteRef.kind, "footnote");
  assert.equal(setOps[2].properties.script, "c over d");
  const deleteOp = sent.find((entry) => entry.op === "deleteEquation");
  assert.deepEqual(deleteOp.cellPath, equationCellPath);
});
