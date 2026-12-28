import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createWorkspaceHarness, flushAsyncTurns } from "./webui-dom-harness.mjs";
import { createRunHarness, p, rangeOf, textNodeOf } from "./test-support/doc-run-harness.mjs";
import { studioItem, switchModule } from "./test-support/modules.mjs";
import { readText } from "./test-support/read-text.mjs";

const REPO = new URL("../", import.meta.url);
const read = (rel) => readText(fileURLToPath(new URL(rel, REPO)));
const byId = (doc, id) => doc.getElementById(id);
const shown = (el) => Boolean(el && !el.hidden && !el.closest("[hidden]"));

async function openModule(mod, platform = "Win32") {
  const h = await createWorkspaceHarness({ search: `?module=${mod}&win=w-pd492-${mod.toLowerCase()}`, platform });
  await flushAsyncTurns(10);
  return h;
}

async function openPages(content = [p("가나다라")], win = "w-pd492-pages") {
  const h = await createRunHarness(content);
  h.editor.dataset.eoDocFlavor = "pages";
  h.document.defaultView.__CONSORSOFFICE_ACTIVATE_MODULE__("DOC");
  await flushAsyncTurns(10);
  return h;
}

test("PD-492 P1-1: zero visible native input[type=color], clean tooltips, custom #slide-nm-font, () shortcut separator", async () => {
  const h = await openModule("DOC");
  const { document, host } = h;
  host.__CONSORSOFFICE_DIALOG_LAZY__?.hydrateAll?.(document);

  const inputs = [...document.querySelectorAll('input[type="color"]')];
  const bare = inputs.filter((inp) => {
    if (inp.id === "sheet-tab-color-input" && inp.getAttribute("tabindex") === "-1") return false;
    const host = inp.closest(".sb-color-host");
    return !(host && host.querySelector("[data-color-toggle]") && host.querySelector(".sb-hl-palette"));
  });
  assert.deepEqual(bare.map((el) => el.id), [], "every color input sits inside custom .sb-color-host");

  const autoHosts = [...document.querySelectorAll(".sb-color-host[data-color-auto='1']")];
  assert.equal(autoHosts.length, 27, "all 27 converted color pickers register for eager initialization");
  const unreadyAuto = autoHosts.filter((host) => {
    const inp = host.querySelector('input[type="color"]');
    return !(
      inp
      && inp.classList.contains("eo-color-input")
      && inp.getAttribute("aria-hidden") === "true"
      && inp.getAttribute("tabindex") === "-1"
      && host.querySelectorAll(".sb-hl-palette .sb-hl-swatch").length >= 10
    );
  });
  assert.deepEqual(unreadyAuto.map((el) => el.id), [], "every auto-enhanced color picker initializes at startup");

  // Converted dialog/sidebar/master pickers wire swatch clicks -> input value + change/input events.
  const pbHost = byId(document, "doc-pb-color-host");
  assert.ok(pbHost?.classList?.contains("dialog-color-host"));
  byId(document, "doc-para-border-dialog").showModal();
  h.userClick(pbHost.querySelector("[data-color-toggle]"));
  assert.equal(pbHost.querySelector(".sb-hl-palette").hidden, false);
  const redSwatch = [...pbHost.querySelectorAll(".sb-hl-swatch")].find((b) => b.getAttribute("aria-label") === "#ff0000");
  assert.ok(redSwatch);
  let sawInput = false;
  let sawChange = false;
  byId(document, "doc-pb-color").addEventListener("input", () => { sawInput = true; });
  byId(document, "doc-pb-color").addEventListener("change", () => { sawChange = true; });
  h.userClick(redSwatch);
  assert.equal(byId(document, "doc-pb-color").value.toLowerCase(), "#ff0000");
  assert.equal(pbHost.querySelector(".dialog-swatch-chip")?.style?.getPropertyValue("--dialog-swatch").toLowerCase(), "#ff0000");
  assert.equal(sawInput, true);
  assert.equal(sawChange, true);
  assert.equal(pbHost.querySelector(".sb-hl-palette").hidden, true);
  byId(document, "doc-para-border-dialog").close();

  const shapeHost = byId(document, "pages-obj-shape-fill-host");
  h.userClick(shapeHost.querySelector("[data-color-toggle]"));
  const blueSwatch = [...shapeHost.querySelectorAll(".sb-hl-swatch")].find((b) => b.getAttribute("aria-label") === "#0000ff");
  assert.ok(blueSwatch);
  h.userClick(blueSwatch);
  assert.equal(byId(document, "pages-obj-shape-fill").value.toLowerCase(), "#0000ff");
  assert.equal(shapeHost.querySelector(".sb-hl-palette").hidden, true);

  const masterHost = byId(document, "slide-hm-bg-host");
  h.userClick(masterHost.querySelector("[data-color-toggle]"));
  const yellowSwatch = [...masterHost.querySelectorAll(".sb-hl-swatch")].find((b) => b.getAttribute("aria-label") === "#ffff00");
  assert.ok(yellowSwatch);
  h.userClick(yellowSwatch);
  assert.equal(byId(document, "slide-hm-bg").value.toLowerCase(), "#ffff00");
  assert.equal(masterHost.querySelector(".sb-hl-palette").hidden, true);

  // Explanatory tooltips replaced with concise feature/shortcut labels.
  assert.equal(byId(document, "btn-slide-anim-painter").getAttribute("title"), "애니메이션 복사");
  assert.equal(byId(document, "btn-copilot-ghost").getAttribute("title"), "텍스트 예측 (Tab)");
  assert.equal(byId(document, "btn-copilot-mode").getAttribute("title"), "편집");
  const modeMenu = byId(document, "copilot-mode-menu");
  h.userClick(modeMenu.querySelector('[data-mode-choice="ask"]'));
  assert.equal(byId(document, "btn-copilot-mode").getAttribute("title"), "질문");

  // #slide-nm-font is enhanced custom-select, not plain text input.
  const nmFont = byId(document, "slide-nm-font");
  assert.equal(nmFont.tagName, "SELECT");
  assert.ok(nmFont.classList.contains("sb-combo"));
  assert.equal(nmFont.parentElement?.dataset?.selectId, "slide-nm-font");

  // Slide button shortcut tooltips use () separator.
  assert.equal(byId(document, "btn-slide-delete").getAttribute("title"), "슬라이드 삭제 (Delete)");
  assert.equal(byId(document, "btn-slide-move-up").getAttribute("title"), "위로 이동 (Alt+↑)");
  assert.equal(byId(document, "btn-slide-move-down").getAttribute("title"), "아래로 이동 (Alt+↓)");
});

test("PD-492 P1-2: no duplicate visible shortcuts per window, zoom Ctrl++ label without breaking Ctrl+= subscript, Sheet1 tab, status bar", async () => {
  const MODS = ["DOC", "PAGES", "HWP", "SHEET", "SLIDE", "PDF", "BASE", "BOARD", "START", "CONV"];
  for (const platform of ["Win32", "MacIntel"]) {
    for (const mod of MODS) {
      const h = await openModule(mod === "PAGES" ? "DOC" : mod, platform);
      if (mod === "PAGES") {
        byId(h.document, "doc-editor").dataset.eoDocFlavor = "pages";
        h.document.defaultView.__CONSORSOFFICE_ACTIVATE_MODULE__("DOC");
        await flushAsyncTurns(6);
      }
      const counts = new Map();
      for (const el of h.document.querySelectorAll("#menu-bar .md-item")) {
        if (!shown(el)) continue;
        const sc = el.querySelector(".md-shortcut")?.textContent?.trim();
        if (!sc) continue;
        counts.set(sc, (counts.get(sc) || 0) + 1);
      }
      const dupes = [...counts.entries()].filter(([, n]) => n > 1);
      assert.deepEqual(dupes, [], `${mod} (${platform}) has duplicate menu shortcuts`);
      const zoomLabel = h.document.querySelector('#menu-bar .md-item[data-studio-menu-cmd="zoom-in"] .md-shortcut')?.textContent;
      assert.equal(zoomLabel, platform === "MacIntel" ? "⌘+" : "Ctrl++", `${mod} (${platform}) zoom-in label`);
    }
  }

  // Native menu accelerator omits view:zoom-in for DOC/PAGES/HWP so Cmd+= does not intercept subscript.
  const nativeMenuRs = read("crates/consorsoffice-desktop/src/native_menu.rs");
  assert.match(nativeMenuRs, /MenuKind::Doc\s*\|\s*MenuKind::Pages\s*\|\s*MenuKind::Hwp[\s\S]{0,120}"view:zoom-in"/);

  // Sheet initial tab wording is Sheet1.
  const sheetH = await openModule("SHEET");
  const tabs = [...sheetH.document.querySelectorAll("#sheet-tab-bar .sheet-tab-btn[data-sheet-tab]")];
  assert.deepEqual(tabs.map((b) => [b.dataset.sheetTab, b.textContent]), [["Sheet1", "Sheet1"]]);

  // Status bar & zoom-fit wording per app (DOC vs PAGES vs HWP).
  const docH = await openModule("DOC");
  assert.equal(byId(docH.document, "status-studio-pos").textContent, "1/1 페이지");
  assert.match(byId(docH.document, "status-doc-filename").textContent, /페이지$/);
  assert.equal(byId(docH.document, "btn-zoom-fit-width").getAttribute("title"), "페이지 너비");
  assert.equal(byId(docH.document, "btn-zoom-fit-page").getAttribute("title"), "한 페이지");

  const pagesH = await openPages([p("본문")]);
  assert.match(byId(pagesH.document, "status-studio-pos").textContent, /페이지/);
  assert.match(byId(pagesH.document, "status-doc-filename").textContent, /페이지$/);
  assert.equal(byId(pagesH.document, "btn-zoom-fit-width").getAttribute("title"), "페이지 너비");
  assert.equal(byId(pagesH.document, "btn-zoom-fit-page").getAttribute("title"), "한 페이지");

  switchModule(docH.document, "HWP");
  await flushAsyncTurns(6);
  docH.host.__CONSORSOFFICE_DOC_STATUS_TEXT__.render({
    document: docH.document, module: "HWP", current: 1, total: 1, insertMode: "삽입",
  });
  assert.match(byId(docH.document, "status-studio-pos").textContent, /1\/1 쪽\s+1단/);
  assert.match(byId(docH.document, "doc-page-zone-indicator").textContent, /^1 \/ 1 쪽 · 구역: 1 \/ 1/);
  assert.equal(byId(docH.document, "btn-zoom-fit-width").getAttribute("title"), "폭 맞춤");
  assert.equal(byId(docH.document, "btn-zoom-fit-page").getAttribute("title"), "쪽 맞춤");

  // Main-keyboard Ctrl+= toggles subscript, Ctrl+Shift+= toggles superscript, while NumpadAdd Ctrl++ bubbles to zoom-in.
  const keyH = await createRunHarness([p("가나다라")], { search: "?module=DOC&win=w-pd492-keys" });
  const kd = keyH.document;
  await flushAsyncTurns(6);
  keyH.selection.addRange(rangeOf(textNodeOf(keyH.blocks[0]), 0, textNodeOf(keyH.blocks[0]), 2));
  kd.dispatchEvent({ type: "selectionchange" });
  await flushAsyncTurns(4);

  let reachedRoot = false;
  kd.documentElement.addEventListener("keydown", () => { reachedRoot = true; });
  const fireKey = (opts) => {
    reachedRoot = false;
    let prevented = false;
    let stopped = false;
    const ev = {
      type: "keydown",
      target: keyH.blocks[0],
      ctrlKey: true,
      code: opts.code || "",
      key: opts.key || "",
      shiftKey: Boolean(opts.shiftKey),
      altKey: false,
      metaKey: false,
      isComposing: false,
      bubbles: true,
      cancelable: true,
      get defaultPrevented() { return prevented; },
      preventDefault() { prevented = true; },
      stopPropagation() { stopped = true; },
    };
    const kept = keyH.blocks[0].dispatchEvent(ev);
    if (kept === false) prevented = true;
    if (reachedRoot && !stopped && !prevented) {
      kd.dispatchEvent(ev);
      if (!stopped && !prevented) {
        const wEv = keyH.sandbox.dispatchWindowKeydown(ev);
        if (wEv?.defaultPrevented) prevented = true;
      }
    }
    return { prevented, reachedRoot };
  };

  const subRes = fireKey({ code: "Equal", key: "=" });
  assert.equal(subRes.prevented, true);
  assert.equal(subRes.reachedRoot, false, "Ctrl+= is stopped inside DOC editor before reaching document");
  assert.ok(keyH.editor.querySelector('[data-eo-subscript="true"]'), "Ctrl+= applies subscript inside DOC editor");

  const zoomBefore = Number(keyH.host.__CONSORSOFFICE_ZOOM__?.current?.() || 100);
  const zoomLabelBefore = byId(kd, "status-zoom-label").textContent;
  const numAddRes = fireKey({ code: "NumpadAdd", key: "+" });
  await flushAsyncTurns(6);
  assert.equal(numAddRes.reachedRoot, true, "Numpad Ctrl++ bubbles out of DOC editor");
  assert.equal(numAddRes.prevented, true, "workspace zoom-in handles bubbled Numpad Ctrl++");
  assert.equal(Number(keyH.host.__CONSORSOFFICE_ZOOM__?.current?.() || 100) > zoomBefore, true, "Numpad Ctrl++ zooms in");
  assert.notEqual(byId(kd, "status-zoom-label").textContent, zoomLabelBefore, "status-zoom-label updates on Numpad Ctrl++");
  assert.equal(keyH.editor.querySelector('[data-eo-superscript="true"]'), null, "Numpad Ctrl++ does not toggle superscript");

  const supRes = fireKey({ code: "Equal", key: "+", shiftKey: true });
  assert.equal(supRes.prevented, true);
  assert.equal(supRes.reachedRoot, false);
  assert.ok(keyH.editor.querySelector('[data-eo-superscript="true"]'), "Ctrl+Shift+= applies superscript inside DOC editor");
});

test("PD-492 P1-3: Pages contextual single tablist, cm units, checklist option, 2.0cm margin fallback, 11pt Pages default", async () => {
  const h = await openPages([p("일반 문단")]);
  const doc = h.document;

  const tablists = [...doc.querySelectorAll('#pages-format-sidebar [role="tablist"]')];
  assert.equal(tablists.length, 1, "Pages Format sidebar uses one single-row tablist");
  const visibleTabs = () =>
    [...doc.querySelectorAll('#pages-format-sidebar .pages-insp-tab[role="tab"]')]
      .filter((b) => !b.hidden)
      .map((b) => b.textContent);

  // Plain text context -> [스타일, 레이아웃, 추가]
  const selectRange = async (r) => {
    h.selection.addRange(r);
    doc.dispatchEvent({ type: "selectionchange" });
    await flushAsyncTurns(4);
  };
  await selectRange(rangeOf(textNodeOf(h.blocks[0]), 0, textNodeOf(h.blocks[0]), 2));
  assert.deepEqual(visibleTabs(), ["스타일", "레이아웃", "추가"]);
  assert.equal(byId(doc, "pages-insp-size").value, "11.0");
  assert.equal(byId(doc, "doc-font-size-input").value, "11.0");
  assert.equal(byId(doc, "pages-insp-margin-summary").textContent, "위쪽 2.0 · 아래쪽 2.0 · 왼쪽 2.0 · 오른쪽 2.0 cm");

  // Checklist option in 목록
  const listSel = byId(doc, "pages-insp-list");
  assert.deepEqual([...listSel.querySelectorAll("option")].map((o) => [o.value, o.textContent]), [
    ["", "없음"],
    ["bullet", "글머리 기호"],
    ["ordered", "번호 매기기"],
    ["task", "체크리스트"],
  ]);
  listSel.value = "task";
  listSel.dispatchEvent({ type: "change", target: listSel, bubbles: true });
  await flushAsyncTurns(4);
  assert.equal(h.editor.querySelector('ul[data-eo-list="task"]') !== null, true);

  // Plain text paragraph for real-click object deselection checks
  const plainP = doc.createElement("p");
  plainP.textContent = "일반 복귀 문단";
  h.editor.appendChild(plainP);

  // TOC caret -> [스타일, 레이아웃, 추가, 목차]
  const tocNav = doc.createElement("nav");
  tocNav.className = "eo-doc-toc";
  const tocP = doc.createElement("p");
  tocP.textContent = "제목 1";
  tocNav.appendChild(tocP);
  h.editor.appendChild(tocNav);
  await selectRange(rangeOf(tocP.firstChild, 0, tocP.firstChild, 1));
  assert.deepEqual(visibleTabs(), ["스타일", "레이아웃", "추가", "목차"]);

  // Table cell setup
  const tbl = doc.createElement("table");
  const td = doc.createElement("td");
  td.textContent = "셀";
  const tr = doc.createElement("tr");
  tr.appendChild(td);
  tbl.appendChild(tr);
  h.editor.appendChild(tbl);

  // Image click -> [이미지, 스타일], then real clicks onto <p>, <td>, and .eo-doc-toc clear selection cleanly
  const img = doc.createElement("img");
  img.className = "doc-inline-image";
  h.editor.appendChild(img);
  const clickNode = async (target) => {
    h.editor.dispatchEvent({ type: "click", target });
    await flushAsyncTurns(4);
  };
  await clickNode(img);
  assert.equal(img.classList.contains("eo-doc-obj-selected"), true);
  assert.deepEqual(visibleTabs(), ["그림", "스타일"]);
  assert.equal(byId(doc, "btn-pages-tab-image").getAttribute("aria-selected"), "true");

  // img -> <p>
  await clickNode(plainP);
  assert.equal(img.classList.contains("eo-doc-obj-selected"), false, "clicking <p> clears img selection");
  assert.deepEqual(visibleTabs(), ["스타일", "레이아웃", "추가"]);
  assert.equal(byId(doc, "btn-pages-tab-style").getAttribute("aria-selected"), "true");

  // img -> <td>
  await clickNode(img);
  assert.deepEqual(visibleTabs(), ["그림", "스타일"]);
  await clickNode(td);
  assert.equal(img.classList.contains("eo-doc-obj-selected"), false, "clicking <td> clears img selection");
  assert.deepEqual(visibleTabs(), ["표", "스타일", "레이아웃"]);

  // img -> .eo-doc-toc
  await clickNode(img);
  assert.deepEqual(visibleTabs(), ["그림", "스타일"]);
  await clickNode(tocP);
  assert.equal(img.classList.contains("eo-doc-obj-selected"), false, "clicking .eo-doc-toc clears img selection");
  assert.deepEqual(visibleTabs(), ["스타일", "레이아웃", "추가", "목차"]);

  // Shape selected -> [도형, 스타일, 레이아웃] + cm units, then shape -> <p>
  const tb = doc.createElement("div");
  tb.className = "eo-textbox";
  tb.dataset.eoTbW = String(70 * 36000);
  tb.dataset.eoTbH = String(40 * 36000);
  tb.textContent = "상자";
  h.editor.appendChild(tb);
  await clickNode(tb);
  assert.equal(tb.classList.contains("eo-doc-obj-selected"), true);
  assert.deepEqual(visibleTabs(), ["도형", "스타일", "레이아웃"]);
  assert.equal(byId(doc, "pages-obj-shape-w").value, "7");
  assert.equal(byId(doc, "pages-obj-shape-h").value, "4");
  const unitLabels = [...byId(doc, "pages-pane-shape").querySelectorAll(".pages-insp-unit")].map((u) => u.textContent);
  assert.equal(unitLabels.filter((u) => u === "cm").length, 2);

  // shape -> <p>
  await clickNode(plainP);
  assert.equal(tb.classList.contains("eo-doc-obj-selected"), false, "clicking <p> clears shape selection");
  assert.deepEqual(visibleTabs(), ["스타일", "레이아웃", "추가"]);
  assert.equal(byId(doc, "btn-pages-tab-style").getAttribute("aria-selected"), "true");

  // Chart selected -> [차트, 스타일], then chart -> <td> -> plain <p>
  const chart = doc.createElement("figure");
  chart.className = "eo-doc-chart";
  h.editor.appendChild(chart);
  await clickNode(chart);
  assert.deepEqual(visibleTabs(), ["차트", "스타일"]);

  await selectRange(rangeOf(td.firstChild, 0, td.firstChild, 1));
  await clickNode(td);
  assert.equal(chart.classList.contains("eo-doc-obj-selected"), false, "clicking <td> clears chart selection");
  assert.deepEqual(visibleTabs(), ["표", "스타일", "레이아웃"]);

  // Back to plain paragraph hides `표` and selects `스타일`
  await selectRange(rangeOf(plainP.firstChild, 0, plainP.firstChild, 1));
  await clickNode(plainP);
  assert.deepEqual(visibleTabs(), ["스타일", "레이아웃", "추가"]);
  assert.equal(byId(doc, "btn-pages-tab-style").getAttribute("aria-selected"), "true");
  assert.equal(byId(doc, "pages-pane-style").hidden, false);

  // Column gap & tab pos in layout pane use cm
  h.userClick(byId(doc, "btn-pages-tab-layout"));
  const unitFor = (id) => byId(doc, id).closest(".pages-insp-row")?.querySelector(".pages-insp-unit")?.textContent;
  const colGapUnit = unitFor("pages-insp-col-gap");
  const tabPosUnit = unitFor("pages-insp-tab-pos");
  assert.equal(colGapUnit, "cm");
  assert.equal(tabPosUnit, "cm");
  byId(doc, "pages-insp-tab-pos").value = "2.5";
  h.userClick(byId(doc, "btn-pages-insp-tab-add"));
  await flushAsyncTurns(4);
  assert.match(byId(doc, "pages-insp-tab-summary").textContent, /2\.5cm/);

  // DOC / HWP remain 10.0pt default (PD-307 preserved)
  const docH = await openModule("DOC");
  assert.equal(byId(docH.document, "doc-font-size-input").value, "10.0");
});

test("PD-492 P1-4/P1-5/P1-6: SHEET, DOC, Pages, HWP confirmed wording & duplicate menu cleanup", async () => {
  const sheetH = await openModule("SHEET");
  const sd = sheetH.document;
  assert.equal(sd.querySelector('[data-sheet-look="rot-vertical"] .md-label')?.textContent, "세로 쓰기");
  assert.equal(sd.querySelector('[data-sheet-act="insert-equation"] .md-label')?.textContent, "새 수식 삽입…");
  assert.equal(byId(sd, "sheet-link-dialog-title").textContent, "하이퍼링크 삽입");
  assert.equal(byId(sd, "sheet-filter-dialog-title").textContent, "사용자 지정 자동 필터");
  assert.equal(sd.querySelector('[data-filter-act="custom"] .md-label')?.textContent, "사용자 지정 자동 필터…");
  assert.equal(byId(sd, "sheet-cfq-title").textContent, "새 서식 규칙");
  sheetH.userClick(sd.querySelector('[data-sheet-cf="new"]'));
  assert.equal(byId(sd, "sheet-cf-dialog-title").textContent, "새 서식 규칙");
  byId(sd, "sheet-cf-dialog").close();
  sheetH.userClick(sd.querySelector('[data-sheet-cf="manage"]'));
  assert.equal(byId(sd, "sheet-cf-dialog-title").textContent, "조건부 서식 규칙 관리자");
  byId(sd, "sheet-cf-dialog").close();

  const docH = await openModule("DOC");
  const dd = docH.document;
  assert.equal(dd.querySelector('.md-item[data-studio-menu-cmd="doc-mod-tableformula"] .md-label')?.textContent, "수식");
  assert.equal(byId(dd, "doc-fn-title").textContent, "수식");
  assert.equal(byId(dd, "doc-link-dialog-title").textContent, "하이퍼링크 삽입");
  assert.equal(dd.querySelector('.md-item[data-studio-menu-cmd="image-rotate-right"] .md-label')?.textContent, "오른쪽으로 90° 회전");
  assert.equal(dd.querySelector('.md-item[data-studio-menu-cmd="image-rotate-left"] .md-label')?.textContent, "왼쪽으로 90° 회전");
  assert.equal(dd.querySelector('.md-item[data-kinds="DOC"][data-studio-menu-cmd="doc-obj-dist-h"] .md-label')?.textContent, "가로 간격을 동일하게");
  assert.equal(dd.querySelector('.md-item[data-kinds="DOC"][data-studio-menu-cmd="doc-obj-dist-v"] .md-label')?.textContent, "세로 간격을 동일하게");

  // Pages toolbar, inspector, and duplicate menu cleanup (PD-1097 reference word-processor wording)
  const pagesH = await openPages([p("Pages 본문")]);
  const pd = pagesH.document;
  assert.equal(pd.querySelector('#icon-toolbar [data-studio-cmd="clip-cut"]')?.getAttribute("aria-label"), "잘라내기");
  assert.equal(pd.querySelector('#icon-toolbar [data-studio-cmd="mod-header"]')?.getAttribute("aria-label"), "머리글");
  assert.equal(pd.querySelector('#icon-toolbar [data-studio-cmd="mod-footer"]')?.getAttribute("aria-label"), "바닥글");
  assert.equal(byId(pd, "pages-doc-section-label").textContent, "구역 1");
  assert.equal(pd.querySelector('[data-pages-obj-cmd="table-col-equal"]').textContent, "열 너비를 같게");
  assert.equal(pd.querySelector('[data-pages-obj-cmd="table-split"]').textContent, "셀 분할");
  assert.equal(pd.querySelector('[data-pages-obj-cmd="table-sum"]').textContent, "합계");
  assert.equal(pd.querySelector('[data-pages-obj-cmd="image-rotate-right"]').textContent, "오른쪽으로 90° 회전");
  assert.equal(pd.querySelector('[data-pages-obj-cmd="image-rotate-left"]').textContent, "왼쪽으로 90° 회전");
  assert.equal(shown(studioItem(pd, "view-outline")), false, "Pages removes duplicate 보기 ▸ 문서 개요…");
  assert.equal(shown(studioItem(pd, "doc-mod-toc")), false, "Pages removes duplicate 삽입 ▸ 자동 목차 생성");
  assert.equal(shown(studioItem(pd, "view-pages-toc")), true, "Pages keeps 보기 ▸ 목차 보기");
  assert.equal(shown(studioItem(pd, "pages-toc-doc")), true, "Pages keeps 삽입 ▸ 목차 ▸ 문서");

  // HWP font size label bug fix
  switchModule(docH.document, "HWP");
  await flushAsyncTurns(4);
  assert.equal(byId(docH.document, "doc-font-size-input").getAttribute("aria-label"), "글자 크기");
  assert.equal(byId(docH.document, "btn-size-up").getAttribute("title"), "글자 크기 크게");

  // The style bar color word follows the active product: HWP keeps 글자 색, the others (including Pages in PD-1097) use 글꼴 색.
  const sheetColorH = await openModule("SHEET");
  const scDoc = sheetColorH.document;
  const scBtn = byId(scDoc, "btn-stylebar-textcolor");
  assert.equal(scBtn.getAttribute("title"), "글꼴 색");
  assert.equal(scBtn.getAttribute("aria-label"), "글꼴 색 적용");
  assert.equal(byId(scDoc, "doc-textcolor-input").getAttribute("aria-label"), "글꼴 색 선택");
  switchModule(scDoc, "HWP");
  await flushAsyncTurns(6);
  assert.equal(scBtn.getAttribute("title"), "글자 색");
  assert.equal(scBtn.getAttribute("aria-label"), "글자 색 적용");
  assert.equal(byId(scDoc, "doc-textcolor-input").getAttribute("aria-label"), "글자 색 선택");
  switchModule(scDoc, "DOC");
  await flushAsyncTurns(6);
  assert.equal(scBtn.getAttribute("title"), "글꼴 색");
  const pagesColorH = await openPages([p("색상 본문")]);
  assert.equal(byId(pagesColorH.document, "btn-stylebar-textcolor").getAttribute("title"), "글꼴 색");
  assert.equal(byId(pagesColorH.document, "doc-textcolor-input").getAttribute("aria-label"), "글꼴 색 선택");

  // Parity docs & Rust native menu & PD-492 checks
  assert.match(read("docs/parity/sheet.md"), /세로 쓰기/);
  assert.match(read("docs/parity/doc.md"), /텍스트 효과 및 타이포그래피/);
  assert.match(read("docs/parity/pages.md"), /구분점 및 목록/);
  assert.match(read("docs/parity/pages.md"), /단락 스타일/);
  assert.match(read("docs/policy-decisions.md"), /^## PD-492/m);
});

test("PD-526: the Pages inspector and the review pane dock in separate tracks without covering each other", async () => {
  const h = await openPages([p("양쪽 패널 본문")]);
  const { document } = h;
  const pane = byId(document, "doc-review-pane");
  const inspector = byId(document, "pages-inspector");
  assert.equal(inspector.hidden, false, "the Pages inspector is open in the Pages window");
  assert.equal(pane.hidden, true, "the review pane starts closed");
  assert.equal(document.documentElement.getAttribute("data-eo-right-dock-dense"), null);
  assert.equal(document.documentElement.style.getPropertyValue("--doc-side-width"), "260px");

  h.editor.dataset.eoTrackChanges = "true";
  h.host.__CONSORSOFFICE_DOC_NOTES_API__.syncAll();
  await flushAsyncTurns(8);
  assert.equal(pane.hidden, false, "the review pane opens beside the inspector when tracking is on");
  assert.equal(inspector.hidden, false);
  assert.equal(document.documentElement.getAttribute("data-eo-right-dock-dense"), "true");
  assert.equal(document.documentElement.style.getPropertyValue("--doc-side-width"), "220px");

  const css = read("crates/consorsoffice-app/ui/content.css");
  assert.match(
    css,
    /\.doc-studio-grid:has\(> #doc-review-pane:not\(\[hidden\]\)\):has\(> #pages-inspector:not\(\[hidden\]\)\)\s*\{[^}]*var\(--doc-side-width, 260px\) var\(--doc-side-width, 260px\);/,
    "the combined grid gives each side pane its own track",
  );
  assert.match(
    css,
    /\.doc-studio-grid:has\(> #doc-review-pane:not\(\[hidden\]\)\):has\(> #pages-inspector:not\(\[hidden\]\)\) > #doc-review-pane \{ grid-column: 3; \}/,
  );
  assert.match(
    css,
    /\.doc-studio-grid:has\(> #doc-review-pane:not\(\[hidden\]\)\):has\(> #pages-inspector:not\(\[hidden\]\)\) > #pages-inspector \{ grid-column: 4; \}/,
  );

  h.userClick(byId(document, "btn-doc-review-close"));
  await flushAsyncTurns(4);
  assert.equal(pane.hidden, true);
  assert.equal(document.documentElement.getAttribute("data-eo-right-dock-dense"), null);
  assert.equal(document.documentElement.style.getPropertyValue("--doc-side-width"), "260px");
});
