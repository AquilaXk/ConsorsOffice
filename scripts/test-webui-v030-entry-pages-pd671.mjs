import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { makeFixtureFile, pickFile } from "./test-support/fixture-files.mjs";
import { readText } from "./test-support/read-text.mjs";

const UI_DIR = new URL("../crates/consorsoffice-app/ui/", import.meta.url);
const readUi = (name) => readText(fileURLToPath(new URL(name, UI_DIR)));
const readAppSource = (name) => readText(fileURLToPath(new URL(`../crates/consorsoffice-app/src/${name}`, import.meta.url)));

// v0.3.0 device-check contracts (PD-671): the PDF studio, converter and slide entry screens show
// their own pane without a ribbon chrome, and a .pages file opened in a Pages window (pending open
// from Finder or recents) or an ordinary document window is decoded and displayed with Pages chrome.

function recordingShell(overrides = {}) {
  const calls = [];
  const commands = {};
  for (const name of [
    "open_document_window", "open_file_in_new_window", "take_pending_open", "report_window_state",
    "close_current_window", "list_recent_documents", "clear_recent_documents", "open_recent_document",
    "report_menu_state", "end_close_prompt", "ack_close_prompt", "confirm_close", "quit_app",
    "abandon_tracked_open",
  ]) {
    commands[name] = (args) => {
      calls.push({ name, args });
      return overrides[name] ? overrides[name](args) : null;
    };
  }
  return { commands, calls, named: (name) => calls.filter((call) => call.name === name) };
}

async function openWindow(search, shellOverrides = {}) {
  const shell = recordingShell(shellOverrides);
  const harness = await createWorkspaceHarness({ search, shellCommands: shell.commands });
  await flushAsyncTurns(12);
  return { ...harness, shell };
}

const hiddenPanes = (document, shown) => {
  for (const id of ["pane-doc", "pane-slide", "pane-pdf", "pane-converter", "pane-base", "pane-board"]) {
    if (id === shown) assert.equal(document.getElementById(id).hidden, false, `${id} is shown`);
    else assert.equal(document.getElementById(id).hidden, true, `${id} is hidden`);
  }
};

const visibleMenus = (document) =>
  document.querySelectorAll(".studio-menubar > .menu-item")
    .filter((menu) => !menu.hidden)
    .map((menu) => menu.querySelector(".menu-title").textContent);

test("PDF studio launch shows the PDF pane and its empty work area without ribbon chrome", async () => {
  const { document } = await openWindow("?module=PDF&win=w-pdf-entry");
  const app = document.getElementById("app");
  assert.equal(app.dataset.module, "PDF");
  hiddenPanes(document, "pane-pdf");
  assert.equal(app.dataset.eoRibbonChrome, undefined);
  assert.equal(document.getElementById("eo-ribbon-tabs").hidden, true);
  assert.equal(document.getElementById("eo-ribbon-tab-body").hidden, true);
  assert.equal(document.getElementById("icon-toolbar").hidden, true);
  assert.equal(document.getElementById("doc-style-bar").hidden, true);
  assert.deepEqual(visibleMenus(document), ["파일", "편집", "보기", "주석", "페이지", "도구", "도움말"]);

  const pane = document.getElementById("pane-pdf");
  assert.equal(pane.dataset.empty, "true");
  assert.equal(document.getElementById("pdf-page-card").hidden, true);
  assert.equal(document.getElementById("pdf-toolbar").hidden, false);
  for (const id of ["btn-pdf-rotate", "pdf-stamp-select", "pdf-watermark-input", "btn-pdf-form-toggle", "btn-pdf-apply"]) {
    assert.equal(document.getElementById(id).disabled, true, `${id} is disabled without a PDF file`);
  }
});

test("converter launch shows the converter pane with source, format and run controls without ribbon chrome", async () => {
  const { document, userClick } = await openWindow("?module=CONV&win=w-conv-entry");
  const app = document.getElementById("app");
  assert.equal(app.dataset.module, "CONV");
  hiddenPanes(document, "pane-converter");
  assert.equal(app.dataset.eoRibbonChrome, undefined);
  assert.equal(document.getElementById("eo-ribbon-tabs").hidden, true);
  assert.equal(document.getElementById("icon-toolbar").hidden, true);
  assert.deepEqual(visibleMenus(document), ["파일", "편집", "보기", "도구", "도움말"]);

  assert.equal(document.querySelector("#pane-converter h2").textContent, "통합 문서 포맷 변환기");
  const source = document.getElementById("conv-source-file");
  assert.match(source.getAttribute("accept"), /\.pages/);
  assert.match(source.getAttribute("accept"), /\.template/);
  for (const id of ["conv-src-fmt", "conv-dst-fmt"]) {
    const select = document.getElementById(id);
    assert.equal(select.querySelector('option[value="pages"]').textContent, "Pages (.pages)");
  }
  assert.equal(document.getElementById("btn-run-convert").textContent, "변환");
  assert.equal(document.getElementById("conv-result-box").textContent, "");
  assert.equal(document.getElementById("conv-source-name").textContent, "선택된 파일 없음");
  assert.equal(document.getElementById("btn-conv-clear-source").hidden, true);

  const input = document.getElementById("conv-source-file");
  input.files = [makeFixtureFile("메모.pages", { blocks: [{ type: "paragraph", runs: [{ text: "본문" }] }] })];
  input.dispatchEvent({ type: "change", target: input });
  await flushAsyncTurns(20);
  assert.match(document.getElementById("conv-source-name").textContent, /^메모\.pages \(\d+B\)$/);
  assert.equal(document.getElementById("conv-src-fmt").value, "pages");
  assert.equal(document.getElementById("btn-conv-clear-source").hidden, false);
  assert.match(document.getElementById("conv-result-box").textContent, /^원본 파일 선택됨: 메모\.pages$/);
  userClick(document.getElementById("btn-conv-clear-source"));
  assert.equal(document.getElementById("conv-source-name").textContent, "선택된 파일 없음");
  assert.equal(document.getElementById("btn-conv-clear-source").hidden, true);
});

test("slide launch shows ribbon chrome with one empty 16:9 title slide and its tools", async () => {
  const { document } = await openWindow("?module=SLIDE&win=w-slide-entry");
  const app = document.getElementById("app");
  assert.equal(app.dataset.module, "SLIDE");
  hiddenPanes(document, "pane-slide");
  assert.equal(app.dataset.eoRibbonChrome, "true");
  assert.equal(app.dataset.eoRibbonTab, "home");
  assert.equal(document.getElementById("eo-ribbon-tabs").hidden, false);
  assert.equal(document.getElementById("icon-toolbar").hidden, false);
  assert.equal(document.getElementById("slide-toolbar").hidden, false);
  assert.equal(document.getElementById("slide-style-bar").hidden, false);
  assert.equal(document.getElementById("slide-workspace").hidden, false);

  const thumbs = document.querySelectorAll("#slide-thumb-list .slide-thumb");
  assert.equal(thumbs.length, 1);
  assert.equal(thumbs[0].classList.contains("active"), true);
  assert.equal(document.getElementById("slide-title-zone").textContent.trim(), "");
  assert.equal(document.getElementById("slide-lower-zone").textContent.trim(), "");
  assert.equal(document.getElementById("slide-presenter-notes").value, "");
  assert.match(document.getElementById("slide-meta-status").textContent, /슬라이드 1 \/ 1 · 전환: 없음/);
  const stage = document.getElementById("slide-stage-box");
  assert.equal(stage.dataset.layout, "titleSlide");
  assert.equal(stage.dataset.aspect, "16:9");
  assert.deepEqual(visibleMenus(document), ["파일", "편집", "보기", "삽입", "서식", "슬라이드", "슬라이드 쇼", "도구", "도움말"]);
});

test("a .pages file opened into a Pages window through a pending open renders with Pages chrome and stays tracked", async () => {
  const model = {
    title: "보고서",
    blocks: [
      { type: "paragraph", heading: 1, runs: [{ text: "개요" }] },
      { type: "paragraph", runs: [{ text: "앞 " }, { text: "굵게", bold: true }] },
      { type: "table", rows: [[{ text: "부서" }, { text: "금액" }], [{ text: "기획" }, { text: "1,000" }]] },
      { type: "paragraph", runs: [{ text: "항목" }], list: "bullet" },
      { type: "paragraph", frameCopy: true, runs: [{ text: "머리글" }] },
    ],
    pageSetup: {
      paper: { width: 11906, height: 16838 },
      margins: { top: 1134, bottom: 1134, header: 709, footer: 850, left: 1134, right: 1134 },
    },
    warnings: [],
  };
  const bytes = Buffer.from("EOFIXTURE:" + JSON.stringify(model));
  const pending = { name: "보고서.pages", base64: bytes.toString("base64") };
  const { document, host, shell } = await openWindow("?module=DOC&flavor=pages&win=w-pages-display", {
    take_pending_open: () => pending,
  });
  const app = document.getElementById("app");
  const editor = document.getElementById("doc-editor");
  assert.equal(shell.named("take_pending_open").length, 1);
  assert.deepEqual(shell.named("abandon_tracked_open"), [], "a shown Pages file stays tracked by the shell");

  assert.equal(app.dataset.module, "DOC");
  assert.equal(editor.dataset.eoDocFlavor, "pages");
  assert.equal(app.dataset.docFlavor, "pages");
  assert.equal(editor.querySelector("h1").textContent, "개요");
  assert.equal(editor.querySelector("strong").textContent, "굵게");
  assert.deepEqual(
    Array.from(editor.querySelectorAll("table td")).map((td) => td.textContent),
    ["부서", "금액", "기획", "1,000"]
  );
  assert.equal(editor.querySelector("ul li").textContent, "항목");
  assert.equal(editor.querySelector('[data-eo-frame-copy="1"]').textContent, "머리글");
  assert.ok(editor.dataset.eoPage, "the Pages page setup is applied to the editor");

  assert.equal(document.title, "보고서.pages — ConsorsOffice");
  assert.equal(host.__CONSORSOFFICE_WINDOW_BRIDGE__.instance.getDocumentName("DOC"), "보고서.pages");
  assert.match(document.getElementById("status-command-feedback").textContent, /^열기 완료: 보고서\.pages \(PAGES, 문서 모듈/);
  assert.equal(app.dataset.eoRibbonChrome, "true");
  assert.equal(document.getElementById("eo-titlebar-file-icon").dataset.icon, "file-pages");
  assert.deepEqual(
    Array.from(document.querySelectorAll("#eo-ribbon-tabs .eo-ribbon-tab")).map((tab) => tab.dataset.ribbonTab),
    ["file", "home", "insert", "design", "layout", "reference", "review", "view", "pen", "ai"]
  );
  assert.deepEqual(visibleMenus(document), ["파일", "편집", "삽입", "서식", "정렬", "보기", "도구", "도움말"]);
  assert.equal(document.getElementById("pages-inspector").hidden, false);
  assert.equal(document.getElementById("pages-format-sidebar").hidden, false);
  const reported = shell.named("report_window_state").at(-1);
  assert.equal(reported?.args?.name, "보고서.pages");
});

test("the embedded asset tables serve every script and style index.html references in sorted order", () => {
  const html = readUi("index.html");
  const source = readAppSource("webui_assets.rs");
  const builder = readAppSource("../build.rs");
  assert.match(
    source,
    /include!\(concat!\(env!\("OUT_DIR"\), "\/webui_assets_tables\.rs"\)\);/,
    "webui_assets.rs includes the generated tables"
  );
  assert.ok(builder.includes("files.sort();"), "build.rs sorts the generated asset tables");
  const collect = (ext, dir = fileURLToPath(UI_DIR), base = dir) =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      if (entry.isDirectory()) {
        if (entry.name === "hwp-studio") return [];
        return collect(ext, path.join(dir, entry.name), base);
      }
      return entry.name.endsWith(ext)
        ? [path.relative(base, path.join(dir, entry.name)).replaceAll("\\", "/")]
        : [];
    });
  const js = collect(".js");
  const css = collect(".css");
  const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  for (const [label, names] of [["JS_ASSETS", js], ["CSS_ASSETS", css]]) {
    assert.deepEqual(names, [...names].sort(byName), `${label} stays sorted for binary search`);
    assert.equal(new Set(names).size, names.length, `${label} has no duplicate entries`);
  }
  const served = new Set(["favicon.svg", "math-editor.html", "frame-probe.html", ...js, ...css]);
  const referenced = [...html.matchAll(/(?:src|href)="\.\/([^"]+)"/g)]
    .map((match) => match[1])
    .filter((path) => !path.startsWith("hwp-studio/"));
  assert.ok(referenced.length > 100);
  assert.deepEqual(
    referenced.filter((path) => !served.has(path)),
    [],
    "every index.html script, stylesheet and icon is served by webui_assets::static_asset"
  );
  for (const name of ["border-styles.js", "copilot-pdf-ops.js", "doc-field-dialog.js", "doc-rtf.js"]) {
    assert.ok(js.includes(name), `${name} is served by --serve`);
  }
});

test("opening a .docx after a .pages file clears the Pages flavor, inspector and titlebar icon", async () => {
  const { document } = await openWindow("?module=DOC&win=w-pages-switch");
  const app = document.getElementById("app");
  const editor = document.getElementById("doc-editor");
  await pickFile(document, makeFixtureFile("메모.pages", {
    blocks: [{ type: "paragraph", runs: [{ text: "페이지 본문" }] }],
  }));
  assert.equal(editor.dataset.eoDocFlavor, "pages");
  assert.equal(app.dataset.docFlavor, "pages");
  assert.equal(document.getElementById("pages-inspector").hidden, false);
  assert.equal(document.getElementById("eo-titlebar-file-icon").dataset.icon, "file-pages");

  await pickFile(document, makeFixtureFile("보고서.docx", {
    blocks: [{ type: "paragraph", runs: [{ text: "문서 본문" }] }],
  }));
  assert.equal(editor.querySelector("p").textContent, "문서 본문");
  assert.equal(editor.dataset.eoDocFlavor, undefined);
  assert.equal(app.dataset.docFlavor, undefined);
  assert.equal(document.getElementById("pages-inspector").hidden, true);
  assert.equal(document.getElementById("eo-titlebar-file-icon").dataset.icon, "file-doc");
  assert.deepEqual(visibleMenus(document), ["파일", "편집", "보기", "삽입", "서식", "레이아웃", "표", "도구", "도움말"]);
});
