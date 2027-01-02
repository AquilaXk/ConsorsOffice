// PD-1201: native HWP field, hyperlink and object property paths, converted document history and
// common confirm dialogs, and their inclusion in the HWP box-width audit.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readText } from "./test-support/read-text.mjs";
import { FULL_WIDTH_ALLOWLIST } from "./webkit-dom/box-width.mjs";
import { KNOWN_VACANT_PD_NUMBERS } from "./policy-decisions-contract.mjs";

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

function makeRpc({ text = "", controls = [] } = {}) {
  const sent = [];
  let revision = 0;
  const rpc = {
    async invoke(payload) {
      sent.push(payload);
      if (payload.op === "createBlank") {
        return {
          response: {
            ok: true,
            sessionId: "remaining-session",
            snapshot: {
              revision,
              sectionCount: 1,
              pageCount: 1,
              paraCounts: [1],
              sourceFormat: "blank",
              pageInfos: [],
              editorCache: {
                sections: [{ totalParagraphs: 1, paragraphs: [{ text, controls }] }],
              },
            },
          },
        };
      }
      if (payload.op === "executeBatch" || payload.op === "executeCommand" || payload.op.startsWith("insert") || payload.op.startsWith("update") || payload.op.startsWith("remove") || payload.op.startsWith("set")) {
        revision += 1;
        return {
          response: {
            ok: true,
            revision,
            pageCount: 1,
            sectionCount: 1,
            paraCounts: [1],
            canUndo: true,
            canRedo: false,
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

test("PD-1201 audit covers every remaining HWP dialog in both themes", () => {
  const audit = read("scripts/webkit-dom/audit-box-width.mjs");
  const start = audit.indexOf("const HWP_DIALOG_COMMANDS = [");
  assert.ok(start >= 0, "HWP dialog list exists");
  const block = audit.slice(start, audit.indexOf("\n];", start));
  const required = [
    ["HWP 수식 입력", "insert:equation", "reset"],
    ["HWP 수식 편집", "insert:equation-edit", "equation-select"],
    ["HWP 수식 속성", "format:object-properties", "equation-select"],
    ["HWP 그림 속성", "insert:picture-props", "picture-select"],
    ["HWP 도형 속성", "format:object-properties", "shape-select"],
    ["HWP 표 개체 속성", "format:object-properties", "table-object"],
    ["HWP 누름틀 고치기", "field:edit", "field-select"],
    ["HWP 기존 하이퍼링크 확인", "insert:hyperlink", "hyperlink-existing"],
    ["HWP 기존 하이퍼링크 고치기", "insert:hyperlink", "hyperlink-existing-edit"],
    ["HWP 하이퍼링크 삭제 확인", "dialog:hyperlink-delete", "dialog:hyperlink-delete"],
    ["HWP 하이퍼링크 연결 대상", "dialog:link-destination", "dialog:link-destination"],
    ["HWP 문서 이력", "edit:document-history"],
    ["HWP 공용 확인 대화상자", "dialog:confirm", "dialog:confirm"],
    ["HWP 저장 확인 대화상자", "dialog:unsaved", "dialog:unsaved"],
    ["HWP 드롭 확인 대화상자", "dialog:drop", "dialog:drop"],
    ["HWP 셀 블록 지우기 대화상자", "dialog:cell-delete", "dialog:cell-delete"],
  ];
  for (const [name, cmd, prep] of required) {
    assert.ok(block.includes(`["${name}", "${cmd}"${prep ? `, "${prep}"` : ""}]`), `${name} is listed`);
  }
  for (const marker of [
    "equation-select", "picture-select", "shape-select", "table-object", "field-select",
    "hyperlink-existing", "hyperlink-existing-edit", "dialog:hyperlink-delete",
    "dialog:link-destination", "dialog:confirm", "dialog:unsaved", "dialog:drop", "dialog:cell-delete",
  ]) {
    assert.ok(block.includes(`"${marker}"`), `HWP audit uses setup ${marker}`);
  }
  assert.match(audit, /\.eq-props-dialog \.dialog-tab\[data-tab="\$\{tabId\}"\]/);
  assert.match(audit, /\.pp-dialog \.dialog-tab\[data-tab="\$\{tabId\}"\]/);
  assert.match(audit, /\.tcp-dialog \.dialog-tab\[data-tab="\$\{tabId\}"\]/);
  assert.match(audit, /fixtures\/real-corpus\/hwp\/hwp-015\.hwp/);
  assert.match(audit, /fixtures\/real-corpus\/hwp\/hwp-018\.hwp/);
  assert.match(audit, /fixtures\/real-corpus\/hwp\/hwp-017\.hwp/);
  for (const id of ["#pp-pic-file-name", "#pp-fill-image-file", "#link-destination-uri", "textarea.eq-script", "textarea.eq-props-script"]) {
    assert.ok(FULL_WIDTH_ALLOWLIST.some((entry) => entry.id === id), `full-width allowlist has ${id}`);
  }
});

test("PD-1201 native field, hyperlink and object property bridge methods use the session RPCs", async () => {
  const WasmBridge = await importBridge();

  {
    const { rpc, sent } = makeRpc({
      text: "본문이름",
      controls: [{
        kind: "field", field_kind: "click_here", char_offset: 2, text: "이름", name: "field1",
        command: "Clickhere:pack:v1:Name:wstring:6:field1:Guide:wstring:2:이름:Memo:wstring:2:메모:Editable:0",
        guide: "이름", memo: "메모", editable: false, isGuide: true, fieldId: 1, fieldIndex: 0,
        charStart: 2, charEnd: 4,
      }],
    });
    const bridge = new WasmBridge(rpc);
    await bridge.createNewDocument();
    const list = JSON.parse(bridge.getFieldList());
    assert.equal(list.length, 1);
    assert.equal(list[0].fieldType, "clickhere");
    assert.equal(list[0].guide, "이름");
    const info = bridge.getFieldInfoAt({ sectionIndex: 0, paragraphIndex: 0, charOffset: 3 });
    assert.equal(info.inField, true);
    assert.equal(info.fieldType, "clickhere");
    assert.equal(info.fieldId, 1);
    assert.equal(info.isGuide, true);
    assert.deepEqual(bridge.getClickHereProps(1), { ok: true, guide: "이름", memo: "메모", name: "field1", editable: false });
    assert.equal(bridge.updateClickHereProps(1, "새 이름", "새 메모", "renamed", true).ok, true);
    assert.equal(bridge.removeFieldAt({ sectionIndex: 0, paragraphIndex: 0, charOffset: 3 }).ok, true);
    assert.deepEqual(bridge.insertClickHereField({ sectionIndex: 0, paragraphIndex: 0, charOffset: 2 }, "안내", "메모", "field2", true), { ok: true, charOffset: 4 });
    assert.equal(bridge.insertClickHereField({ sectionIndex: 0, paragraphIndex: 0, charOffset: 2 }, "가".repeat(251), "", "field3", true).ok, false);
    await bridge.flushPendingOps();
    const ops = sent.filter((entry) => ["updateClickHere", "removeFieldAt", "insertClickHere"].includes(entry.op));
    assert.deepEqual(ops.map((entry) => entry.op), ["updateClickHere", "removeFieldAt", "insertClickHere"]);
    assert.equal(ops[0].guide, "새 이름");
    assert.equal(ops[2].guide, "안내");
  }

  {
    const { rpc, sent } = makeRpc({
      text: "앞 링크글자 뒤",
      controls: [{
        kind: "field", field_kind: "hyperlink", char_offset: 2, text: "링크글자",
        name: "https://example.com", command: "https://example.com", uri: "https://example.com",
        fieldId: 1, fieldIndex: 0, charStart: 2, charEnd: 6,
      }],
    });
    const bridge = new WasmBridge(rpc);
    await bridge.createNewDocument();
    const context = bridge.getHyperlinkContext({ section: 0, para: 0, cellPath: [] });
    assert.equal(context.text, "앞 링크글자 뒤");
    assert.deepEqual(context.links, [{
      fieldId: 1, start: 2, end: 6, text: "링크글자", uri: "https://example.com",
    }]);
    assert.equal(bridge.insertHyperlink({ section: 0, para: 0, cellPath: [] }, 2, 6, "https://example.org"), 1);
    bridge.updateHyperlink({ section: 0, para: 0, cellPath: [] }, 1, "https://example.net");
    bridge.replaceHyperlinkText({ section: 0, para: 0, cellPath: [] }, 1, "새 링크");
    bridge.removeHyperlink({ section: 0, para: 0, cellPath: [] }, 1, true);
    await bridge.flushPendingOps();
    const ops = sent.filter((entry) => ["insertHyperlink", "updateHyperlink", "removeHyperlink"].includes(entry.op));
    assert.deepEqual(ops.map((entry) => entry.op), ["insertHyperlink", "updateHyperlink", "updateHyperlink", "removeHyperlink"]);
    assert.deepEqual({ start: ops[0].start, end: ops[0].end, uri: ops[0].uri }, { start: 2, end: 6, uri: "https://example.org" });
    assert.equal(ops[1].uri, "https://example.net");
    assert.equal(ops[2].text, "새 링크");
    assert.equal(ops[3].keepText, true);

    const cell = makeRpc();
    const cellBridge = new WasmBridge(cell.rpc);
    await cellBridge.createNewDocument();
    assert.equal(
      cellBridge.insertHyperlink({ section: 0, para: 0, cellPath: [[0, 0, 0]] }, 0, 2, "https://example.org/cell"),
      1,
    );
    await cellBridge.flushPendingOps();
    const cellOp = cell.sent.find((entry) => entry.op === "insertHyperlink");
    assert.deepEqual(cellOp.cellPath, [{ controlIndex: 0, cellIndex: 0, cellParaIndex: 0 }]);
  }

  {
    const { rpc, sent } = makeRpc({
      text: "",
      controls: [
        {
          kind: "picture", bin_item_id: 1, char_offset: 0,
          pictureProps: { width: 113386, height: 85039, treatAsChar: true, textWrap: "Square", description: "그림" },
        },
        {
          kind: "shape", char_offset: 0,
          shapeProps: { width: 141730, height: 56693, treatAsChar: true, textWrap: "TopAndBottom", fillType: "none" },
        },
      ],
    });
    const bridge = new WasmBridge(rpc);
    await bridge.createNewDocument();
    assert.equal(bridge.getPictureProperties(0, 0, 0).description, "그림");
    assert.equal(bridge.getShapeProperties(0, 0, 0).width, 141730);
    assert.equal(bridge.getPictureProperties(0, 0, 2), null);
    assert.equal(bridge.setPictureProperties(0, 0, 0, { width: 200000 }).includes('"ok":true'), true);
    assert.equal(bridge.getPictureProperties(0, 0, 0).width, 200000);
    bridge.setShapeProperties(0, 0, 0, { textWrap: "Square" });
    assert.equal(bridge.getShapeProperties(0, 0, 0).textWrap, "Square");
    await bridge.flushPendingOps();
    const ops = sent.filter((entry) => ["setPictureProperties", "setShapeProperties"].includes(entry.op));
    assert.deepEqual(ops.map((entry) => entry.op), ["setPictureProperties", "setShapeProperties"]);
    assert.equal(ops[0].controlIndex, 0);
  }
});

test("PD-1201 converts document history and common confirm dialogs to the modal kit tokens", () => {
  const history = read("apps/hwp-studio/src/upstream/ui/history-dialog.ts");
  assert.match(history, /export class HistoryDialog extends ModalDialog/);
  assert.match(history, /super\('문서 이력 관리', 480\)/);
  assert.doesNotMatch(history, /compare-dialog/);
  assert.match(history, /style\.width = 'var\(--control-width-xl\)'/);
  assert.match(history, /dataset\.buttonWidth = 'md'/);
  assert.match(history, /dataset\.buttonWidth = 'sm'/);
  assert.match(read("apps/hwp-studio/src/styles/modal-dialogs.css"), /\.history-dialog \.history-list/);

  for (const rel of [
    "apps/hwp-studio/src/upstream/ui/confirm-dialog.ts",
    "apps/hwp-studio/src/upstream/ui/unsaved-changes-dialog.ts",
    "apps/hwp-studio/src/upstream/ui/drop-confirm-dialog.ts",
    "apps/hwp-studio/src/upstream/ui/cell-block-delete-dialog.ts",
  ]) {
    const source = read(rel);
    assert.match(source, /dialog-message-body/, `${rel} uses shared message body`);
    assert.match(source, /buttonWidth/, `${rel} sets button width tokens`);
    assert.doesNotMatch(source, /padding = '16px 20px'/, `${rel} drops inline padding`);
  }
  const bridge = read("apps/hwp-studio/src/core/wasm-bridge.ts");
  assert.doesNotMatch(bridge, /getPageControlLayout\(_p: number\): \{ controls: never\[\] \}/);
  assert.match(bridge, /enqueueMutationOp\('insertClickHere'/);
  assert.match(bridge, /enqueueMutationOp\('insertHyperlink'/);
  assert.match(bridge, /enqueueMutationOp\('setPictureProperties'/);
  const host = read("crates/consorsoffice-app/ui/hwp-host.js");
  for (const op of ["insertClickHere", "updateClickHere", "removeFieldAt", "insertHyperlink", "removeHyperlink", "setPictureProperties", "setShapeProperties"]) {
    assert.ok(host.includes(`"${op}"`), `host allowlist includes ${op}`);
  }
  const session = read("crates/consorsoffice-formats/src/hwp_engine/session.rs");
  assert.match(session, /fn pack_clickhere_command/);
  assert.match(session, /pub fn insert_hyperlink_field/);
  assert.match(session, /fn picture_props_json/);
  assert.ok(fs.existsSync(path.join(REPO, "crates/consorsoffice-formats/tests/format_hwp/hwp_remaining_dialogs_pd1201.rs")));
});

test("PD-1201 policy, design note, policy contract and test weight are registered", () => {
  const policy = read("docs/policy-decisions.md");
  assert.match(policy, /^## PD-1201: .*HWP 남은 대화상자 네이티브 경로 구현과 감사 편입/m);
  assert.match(policy, /- \*\*Decision \(`PD-1201`\)\*\*/);
  assert.match(policy, /scripts\/test-webui-hwp-remaining-dialogs-pd1201\.mjs/);
  assert.match(read("docs/design-system.md"), /PD-1201/);
  const maxMatch = read("scripts/test-policy-decisions-contract.mjs").match(/assert\.equal\(stats\.max, (\d+)\);/);
  assert.ok(maxMatch && Number(maxMatch[1]) >= 1201, "policy contract test tracks stats.max >= 1201");
  const weights = JSON.parse(read("scripts/node-test-weights.json"));
  assert.ok(Number.isFinite(weights["test-webui-hwp-remaining-dialogs-pd1201.mjs"]) && weights["test-webui-hwp-remaining-dialogs-pd1201.mjs"] >= 1);
  assert.equal(KNOWN_VACANT_PD_NUMBERS.has(1201), false, "PD-1201 is used, not vacant");
});
