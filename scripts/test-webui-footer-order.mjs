import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { footerButtonsFromHtml, footerOrderViolations } from "./footer-order.mjs";
import { analyzeDialog } from "./webkit-dom/dialog-layout.mjs";

// Dialog footer button order guard (PD-999, PD-1000): every footer across formats puts cancel/dismiss
// before confirm/primary, and DOM order matches visual order and Tab order. Covers the static
// templates in index.html, the script-built footers of the WebUI, and the HWP dialog sources.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI_DIR = path.join(REPO, "crates/consorsoffice-app/ui");
const HWP_DIR = path.join(REPO, "apps/hwp-studio/src");
const read = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");

/** Every `<dialog>` footer block in index.html, with its dialog id and buttons in DOM order. */
function dialogFooters(html) {
  const out = [];
  const dialogRe = /<dialog\b[^>]*>[\s\S]*?<\/dialog>/g;
  let dialog;
  while ((dialog = dialogRe.exec(html))) {
    const id = (dialog[0].match(/\bid="([^"]+)"/) || [])[1] || "";
    const text = dialog[0];
    let cursor = 0;
    while ((cursor = text.indexOf("dialog-footer", cursor)) >= 0) {
      const openStart = text.lastIndexOf("<div", cursor);
      if (openStart < 0) { cursor += 5; continue; }
      const tagEnd = text.indexOf(">", cursor);
      let depth = 1;
      let pos = tagEnd + 1;
      while (pos < text.length && depth > 0) {
        const nextOpen = text.indexOf("<div", pos);
        const nextClose = text.indexOf("</div>", pos);
        if (nextClose < 0) break;
        if (nextOpen >= 0 && nextOpen < nextClose) { depth += 1; pos = nextOpen + 4; }
        else { depth -= 1; pos = nextClose + 6; }
      }
      const inner = text.slice(tagEnd + 1, pos - 6);
      out.push({ id, buttons: footerButtonsFromHtml(inner) });
      cursor = pos;
    }
  }
  return out;
}

test("footer order rule flags reversals, close after confirm, and visual reordering", () => {
  const button = (text, extra = {}) => ({ text, ...extra });
  assert.ok(footerOrderViolations([button("확인", { primary: true }), button("취소", { close: true })]).some((v) => v.rule === "footer-order"));
  assert.deepEqual(footerOrderViolations([button("취소", { close: true }), button("확인", { primary: true })]), []);
  assert.ok(footerOrderViolations([button("모두 적용"), button("확인", { primary: true }), button("취소", { close: true })]).some((v) => v.rule === "footer-order"));
  assert.deepEqual(footerOrderViolations([button("적용"), button("닫기", { close: true }), button("확인")]), []);
  assert.ok(footerOrderViolations([button("추가"), button("확인", { primary: true }), button("닫기", { close: true })]).some((v) => v.rule === "footer-order"));
  assert.deepEqual(footerOrderViolations([button("이름 추가", { primary: true }), button("닫기", { close: true })]), [], "a tool window with close last and no 확인 has no cancel/confirm pair");
  assert.deepEqual(footerOrderViolations([button("아니요"), button("예", { primary: true })]), []);
  assert.ok(footerOrderViolations([button("예", { primary: true }), button("아니요")]).some((v) => v.rule === "footer-order"));
  const visual = footerOrderViolations([
    button("취소", { close: true, x: 200, visible: true }),
    button("확인", { primary: true, x: 100, visible: true }),
  ]);
  assert.ok(visual.some((v) => v.rule === "footer-visual-order"));
  assert.deepEqual(footerOrderViolations([
    button("취소", { close: true, x: 100, visible: true }),
    button("확인", { primary: true, x: 180, visible: true }),
  ]), []);
  const analyzed = analyzeDialog({
    dialogId: "probe", controls: [], units: [], clipped: [], classes: [], labels: [],
    footerButtons: [button("확인", { primary: true, x: 180, visible: true }), button("취소", { close: true, x: 100, visible: true })],
  });
  assert.ok(analyzed.some((v) => v.key.includes(" footer-order ")) && analyzed.some((v) => v.key.includes(" footer-visual-order ")), "the WebKit dialog audit reports both footer rules");
});

/** The static templates keep DOM order equal to source order, cancel before confirm, with no allowlist. */
test("index.html dialog footers follow cancel -> confirm with no allowlist", () => {
  const html = read("crates/consorsoffice-app/ui/index.html");
  const footers = dialogFooters(html);
  assert.ok(footers.length >= 213, `expected at least 213 dialog footers, parsed ${footers.length}`);
  const violations = [];
  for (const footer of footers) {
    for (const v of footerOrderViolations(footer.buttons)) {
      violations.push(`#${footer.id}: ${v.rule} ${v.message} [${footer.buttons.map((b) => b.text).join(" | ")}]`);
    }
  }
  assert.deepEqual(violations, []);
});

/** No CSS `order`, row-reverse or rtl may make the visual order differ from the DOM/Tab order of footer buttons. */
test("no stylesheet reorders dialog footer buttons away from DOM order", () => {
  const files = fs.readdirSync(UI_DIR).filter((name) => name.endsWith(".css"));
  const rules = [];
  for (const name of files) {
    const css = fs.readFileSync(path.join(UI_DIR, name), "utf8");
    for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const selector = match[1].trim();
      const body = match[2];
      if (!/dialog-footer/.test(selector)) continue;
      if (/(?:^|;)\s*order\s*:\s*(?!0(?:\s|;|$))/.test(body) || /flex-direction\s*:\s*row-reverse/.test(body) || /(?:^|;)\s*direction\s*:\s*rtl/.test(body)) {
        rules.push(`${name}: ${selector} { ${body.trim().slice(0, 120)} }`);
      }
    }
  }
  assert.deepEqual(rules, []);
});

/** Script-built footers use the same order: cancel before confirm/apply, with auxiliary buttons on the left. */
test("script-built dialog footers put cancel before confirm", () => {
  const cases = [
    ["crates/consorsoffice-app/ui/base-import.js", /appendAll\(el\("div", "dialog-footer"\), cancelBtn, applyBtn\)/, "base import"],
    ["crates/consorsoffice-app/ui/sheet-ribbon-identical.js", /footer\.appendChild\(cancel\); footer\.appendChild\(ok\)/g, "sheet translate/data connection"],
    ["crates/consorsoffice-app/ui/slide-ribbon-identical.js", /footer\.appendChild\(cancel\); footer\.appendChild\(ok\)/, "slide translate"],
    ["crates/consorsoffice-app/ui/doc-ribbon-identical.js", /footer\.appendChild\(cancel\);\n\s*footer\.appendChild\(apply\);/, "doc proof"],
    ["crates/consorsoffice-app/ui/doc-ribbon-identical.js", /footer\.appendChild\(cancel\);\n\s*footer\.appendChild\(ok\);/, "doc translate"],
    ["crates/consorsoffice-app/ui/slide-media.js", /footer\.appendChild\(cancel\);\n\s*footer\.appendChild\(insert\);/, "slide audio"],
    ["crates/consorsoffice-app/ui/recent-documents-dialog.js", /add\(footer, clearBtn, spacer, cancelBtn, openBtn\);/, "recent documents"],
  ];
  for (const [rel, pattern, label] of cases) {
    const source = read(rel);
    if (pattern.global) {
      assert.equal((source.match(pattern) || []).length, 2, `${label}: both footers put cancel first`);
    } else {
      assert.match(source, pattern, `${label}: cancel before confirm`);
    }
  }
  const baseStudio = read("crates/consorsoffice-app/ui/base-studio.js");
  const fieldFooter = baseStudio.slice(baseStudio.indexOf('appendAll(el("div", "dialog-footer")'), baseStudio.indexOf("appendAll(wrap, titleBar, body, footer)"));
  assert.ok(fieldFooter.includes("btnDel") && fieldFooter.indexOf('"취소"') < fieldFooter.indexOf('"확인"'), "base field dialog puts 취소 before 확인 after 필드 삭제");
  for (const rel of ["crates/consorsoffice-app/ui/doc-options.js", "crates/consorsoffice-app/ui/office-options.js"]) {
    const source = read(rel);
    assert.match(source, /"data-dialog-close": true, text: "취소"[\s\S]*?dialog-btn-primary", text: "확인"/, `${rel}: auto-correct footer 취소 -> 확인`);
  }
  const board = read("crates/consorsoffice-app/ui/board-studio.js");
  assert.match(board, /createDialogShell\("board-chart-dialog"[\s\S]*?\["btn-board-chart-cancel", "취소", false\], \["btn-board-chart-ok", "확인", true\]/, "board chart dialog 취소 -> 확인");
  const copilot = read("crates/consorsoffice-app/ui/copilot-ui.js");
  assert.ok(copilot.indexOf('btn-copilot-mcp-approve-deny') < copilot.indexOf('btn-copilot-mcp-approve-once'), "copilot MCP approval keeps deny first and allow-once last");
});

/** HWP dialogs keep the same footer order through the shared helper or direct construction. */
test("HWP dialog footers put cancel before confirm", () => {
  const base = read("apps/hwp-studio/src/upstream/ui/dialog.ts");
  assert.ok(base.indexOf("footer.appendChild(cancelBtn)") < base.indexOf("footer.appendChild(confirmBtn)"), "HWP base modal footer 취소 -> 확인");
  const symbols = read("apps/hwp-studio/src/upstream/ui/symbols-dialog.ts");
  assert.ok(symbols.indexOf("footer.appendChild(cancelBtn)") < symbols.indexOf("footer.appendChild(insertBtn)"), "HWP symbols footer 취소 -> 넣기");
  const equation = read("apps/hwp-studio/src/upstream/ui/equation-editor-dialog.ts");
  assert.ok(equation.indexOf("footer.append(cancelBtn, okBtn)") >= 0, "HWP equation editor footer 취소 -> 확인");
  for (const [rel, expected] of [
    ["apps/hwp-studio/src/upstream/ui/cell-block-delete-dialog.ts", /footer\.insertBefore\(keepBtn, cancelBtn\)/],
    ["apps/hwp-studio/src/upstream/ui/unsaved-changes-dialog.ts", /footer\?\.insertBefore\(discardBtn, cancelBtn \?\? null\)/],
  ]) {
    assert.match(read(rel), expected, `${rel}: auxiliary button sits left of cancel`);
  }
  const enforced = [
    "apps/hwp-studio/src/command/char-convert.ts",
    "apps/hwp-studio/src/command/document-info.ts",
    "apps/hwp-studio/src/command/file-name.ts",
    "apps/hwp-studio/src/command/hanja-convert.ts",
    "apps/hwp-studio/src/command/outline.ts",
    "apps/hwp-studio/src/command/security-settings.ts",
    "apps/hwp-studio/src/command/skin-settings.ts",
    "apps/hwp-studio/src/command/sort.ts",
    "apps/hwp-studio/src/embed/distribution-save-dialog.ts",
    "apps/hwp-studio/src/embed/password-change-dialog.ts",
    "apps/hwp-studio/src/memo/memo-dialog.ts",
    "apps/hwp-studio/src/memo/memo-shape-dialog.ts",
    "apps/hwp-studio/src/ui/formula-dialog.ts",
    "apps/hwp-studio/src/ui/new-number-dialog.ts",
    "apps/hwp-studio/src/ui/page-setup-dialog.ts",
    "apps/hwp-studio/src/ui/section-settings-dialog.ts",
    "apps/hwp-studio/src/ui/table-create-dialog.ts",
    "apps/hwp-studio/src/ui/table-row-column-dialog.ts",
    "apps/hwp-studio/src/ui/zoom-dialog.ts",
  ];
  for (const rel of enforced) {
    const source = read(rel);
    assert.match(source, /orderDialogFooterCancelFirst|insertBefore\(cancel, confirm\)/, `${rel}: enforces cancel -> confirm`);
  }
  const missing = read("apps/hwp-studio/src/command/missing-bundle.ts");
  assert.match(missing, /footer\.insertBefore\(cancel, confirm\)/, "missing-bundle dialogs enforce cancel -> confirm");
});
