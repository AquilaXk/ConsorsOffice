import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { flushAsyncTurns } from "./webui-dom-harness.mjs";
import { createRunHarness, rangeOf, p } from "./test-support/doc-run-harness.mjs";
import { checkParitySummary } from "./parity-summary-rule.mjs";
import { readText } from "./test-support/read-text.mjs";

// PD-376/PD-622: the official Korean help confirms the Font dialog's access keys (and the two tab keys Alt+N/Alt+V)
// but has no list of 글꼴 스타일, 밑줄 스타일, 강조점, 한글/영어 글꼴 labels or the preview note. Those words stay as
// recorded here; do not replace them with guessed wording.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const byId = (h, id) => h.document.getElementById(id);
const keydown = (h, init) => byId(h, "doc-font-dialog").dispatchEvent({ type: "keydown", bubbles: true, preventDefault() {}, ...init });

async function openDialog(h, tab = "font") {
  const node = h.blocks[0].childNodes[0];
  h.selection.addRange(rangeOf(node, 0, node, 1));
  h.document.dispatchEvent({ type: "selectionchange" });
  await flushAsyncTurns(10);
  h.userClick(h.document.querySelector('.md-item[data-studio-menu-cmd="font-dialog"]'));
  await flushAsyncTurns(4);
  h.userClick(byId(h, `doc-font-tab-${tab}`));
}

test("unverified 글꼴 dialog wording is pinned without inventing official words", async () => {
  const h = await createRunHarness([p("가나다")]);
  await openDialog(h);
  const labels = [...h.document.querySelectorAll("#doc-font-pane-font > label.dialog-label")].map((l) => l.textContent.trim());
  assert.deepEqual(labels, [
    "영어 글꼴(F):", "한글 글꼴(T):", "크기(S):", "글꼴 색(C):", "밑줄 스타일(U):", "밑줄 색(I):", "강조점(·):",
  ]);
  const style = byId(h, "doc-font-style");
  assert.deepEqual([...style.querySelectorAll("option")].map((o) => o.textContent), ["보통", "기울임꼴", "굵게", "굵게 기울임꼴"]);
  const underline = byId(h, "doc-font-underline-style");
  assert.deepEqual([...underline.querySelectorAll("option")].map((o) => o.textContent), [
    "(없음)", "한 줄", "단어만", "이중 선", "굵은 선", "점선", "굵은 점선", "파선", "굵은 파선", "긴 파선",
    "굵은 긴 파선", "1점 쇄선", "굵은 1점 쇄선", "2점 쇄선", "굵은 2점 쇄선", "물결선", "굵은 물결선", "이중 물결선",
  ]);
  assert.deepEqual([...underline.querySelectorAll("option")].map((o) => o.value), [
    "none", "0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12", "13", "14", "15", "16",
  ]);
  const emphasis = byId(h, "doc-font-emphasis");
  assert.deepEqual([...emphasis.querySelectorAll("option")].map((o) => o.textContent), ["(없음)", "점", "쉼표", "원", "아래 점"]);
  assert.deepEqual([...emphasis.querySelectorAll("option")].map((o) => o.value), ["0", "1", "2", "3", "4"]);
  assert.equal(byId(h, "doc-font-sample-note").textContent, "화면과 프린터 모두에 같은 글꼴이 사용됩니다.");
  assert.equal(byId(h, "doc-font-family").getAttribute("data-accesskey"), "t", "한글 글꼴(T) stays as recorded until its key is documented");
  assert.equal(emphasis.hasAttribute("data-accesskey"), false, "강조점(·) has no documented letter key");
});

test("documented access keys match the official Korean screen reader help, and Alt+N/Alt+V switch tabs", async () => {
  const h = await createRunHarness([p("가나다")]);
  await openDialog(h);
  const keyOf = (id) => byId(h, id).getAttribute("data-accesskey");
  assert.deepEqual(
    ["doc-font-latin", "doc-font-style", "doc-font-size", "doc-font-underline-style", "doc-font-strike",
      "doc-font-smallcaps", "doc-font-dstrike", "doc-font-allcaps", "doc-font-sup", "doc-font-hidden", "doc-font-sub",
      "btn-doc-font-default", "btn-doc-font-effects", "doc-font-tab-font", "doc-font-tab-advanced"].map(keyOf),
    ["f", "y", "s", "u", "k", "m", "l", "a", "p", "h", "b", "d", "e", "n", "v"],
  );
  assert.equal(byId(h, "doc-font-color-host").querySelector("[data-color-toggle]").getAttribute("data-accesskey"), "c");
  assert.equal(byId(h, "doc-font-underline-color-host").querySelector("[data-color-toggle]").getAttribute("data-accesskey"), "i");

  keydown(h, { altKey: true, code: "KeyV", key: "√" });
  assert.equal(byId(h, "doc-font-pane-advanced").hidden, false, "Alt+V opens the 고급 tab");
  assert.equal(byId(h, "doc-font-pane-font").hidden, true);
  assert.equal(h.document.activeElement, byId(h, "doc-font-tab-advanced"));
  keydown(h, { altKey: true, code: "KeyN", key: "ñ" });
  assert.equal(byId(h, "doc-font-pane-font").hidden, false, "Alt+N opens the 글꼴 tab");
  assert.equal(byId(h, "doc-font-pane-advanced").hidden, true);
  assert.equal(h.document.activeElement, byId(h, "doc-font-tab-font"));
});

test("font rows cite existing evidence files and policy decisions, and default font size bounds agree", () => {
  const policy = readText(path.join(REPO, "docs/policy-decisions.md"));
  const pds = new Set([...policy.matchAll(/^## PD-(\d+)\b/gm)].map((match) => match[1]));
  for (const app of ["doc", "sheet", "slide", "hwp", "pages"]) {
    const lines = readText(path.join(REPO, `docs/parity/${app}.md`)).split(/\r?\n/);
    for (const line of lines) {
      if (!line.startsWith("|") || !/(글꼴|서체|문자 간격|취소선|밑줄|첨자)/.test(line)) continue;
      const cells = line.split("|").map((cell) => cell.trim());
      if (cells.length < 7) continue;
      const evidence = cells[5];
      for (const [, pd] of evidence.matchAll(/PD-(\d+)/g)) assert.ok(pds.has(pd), `${app}: PD-${pd} is missing`);
      for (const [, ref] of evidence.matchAll(/(?:^|[\s,`])((?:ui|scripts|crates|native_menu)\/[A-Za-z0-9_./-]+\.(?:js|mjs|rs|css|html))/g)) {
        const candidates = [ref, path.join("crates/consorsoffice-app", ref), path.join("crates/consorsoffice-desktop/src", ref)];
        assert.ok(candidates.some((candidate) => fs.existsSync(path.join(REPO, candidate))), `${app}: ${ref} is missing`);
      }
    }
  }
  const html = readText(path.join(REPO, "crates/consorsoffice-app/ui/index.html"));
  const optionLine = html.split(/\r?\n/).find((line) => line.includes('id="sheet-opt-font-size"'));
  assert.match(optionLine, /min="1" max="409"/s);
  assert.match(readText(path.join(REPO, "crates/consorsoffice-app/ui/office-options.js")), /inRangeInt\(src\.defaultFontSizePt,\s*1,\s*409/);
  assert.match(readText(path.join(REPO, "crates/consorsoffice-app/ui/sheet-default-font.js")), /MIN_SIZE_PT = 1,\s*MAX_SIZE_PT = 409/);
  assert.match(readText(path.join(REPO, "crates/consorsoffice-formats/src/sheet_default_font.rs")), /MAX_FONT_SIZE_PT: f64 = 409\.0/);
  assert.match(readText(path.join(REPO, "docs/parity/sheet.md")), /\| 파일 \| 옵션 \| 옵션… \|[^\n]*기본 글꼴 크기/);
  const weights = JSON.parse(readText(path.join(REPO, "scripts/node-test-weights.json")));
  for (const name of Object.keys(weights)) {
    assert.ok(fs.existsSync(path.join(REPO, "scripts", name)), `orphan test weight for missing file ${name}`);
  }
});

test("the parity row records the wording verdict and the summary still adds up", () => {
  const parity = readText(path.join(REPO, "docs/parity/doc.md"));
  const row = parity.split(/\r?\n/).find((line) => line.startsWith("| 홈 ▸ 글꼴 | 글꼴 대화상자"));
  assert.ok(row, "the font dialog parity row exists");
  assert.match(row, /\| 일부 \|/);
  assert.match(row, /PD-376, PD-597, PD-622/);
  assert.deepEqual(checkParitySummary(REPO), []);
  assert.match(readText(path.join(REPO, "docs/policy-decisions.md")), /## PD-622: 글꼴 대화상자 문구 근거/);
});
