import assert from "node:assert/strict";
import { paste } from "./support.mjs";

// The document steps of the WebKit suite: real selection, caret and key handling of the editor surface.

const EDITOR = "#doc-editor";
const paragraphs = (page) => page.$$eval(`${EDITOR} > p:not(.manuscript-notice)`, (nodes) => nodes.map((p) => p.textContent));

// What an office suite puts on the clipboard: a namespace, a style block, `o:p` tags, a fragment marker.
const OFFICE_HTML = `<html xmlns:o="urn:schemas-microsoft-com:office:office"><head><style><!-- p.MsoNormal { margin:0cm; font-size:11.0pt } --></style></head><body lang=KO><!--StartFragment--><p class=MsoNormal><b><span style='font-size:14.0pt;color:#C00000'>제목</span></b><o:p></o:p></p><p class=MsoNormal>본문<o:p></o:p></p><!--EndFragment--></body></html>`;

async function typeFirstParagraph(page, text) {
  await page.click(`${EDITOR} p`);
  await page.keyboard.type(text);
}

/** Toggles a checkbox that sits in the hidden compatibility layer, whose click point the visible dialog would take. */
async function setHiddenCheckbox(page, selector, checked = true) {
  await page.$eval(selector, (el, value) => {
    el.checked = value;
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }, checked);
}

async function caretCell(page) {
  return page.evaluate(() => {
    const node = getSelection().anchorNode;
    const el = node?.nodeType === 1 ? node : node?.parentElement;
    return el?.closest("td")?.textContent ?? null;
  });
}

export const docSteps = [
  ["an Office HTML paste keeps the runs and drops the markup around them", async (page) => {
    await typeFirstParagraph(page, "앞");
    await paste(page, { "text/html": OFFICE_HTML, "text/plain": "제목\n본문" });
    await page.waitForFunction(() => document.querySelector("#doc-editor .eo-run"));
    assert.deepEqual(await paragraphs(page), ["앞제목", "본문"]);
    const run = await page.$eval(`${EDITOR} .eo-run`, (el) => ({ text: el.textContent, bold: el.dataset.eoBold, color: el.dataset.eoColor, size: el.dataset.eoSize }));
    assert.deepEqual(run, { text: "제목", bold: "true", color: "C00000", size: "28" });
    assert.equal(await page.$eval(EDITOR, (el) => /Mso|<o:p|StartFragment/.test(el.innerHTML)), false, "no Office markup is left");
  }],

  ["a paste over a selected text replaces it", async (page) => {
    await typeFirstParagraph(page, "앞뒤 본문 글");
    await page.keyboard.press("Shift+ArrowLeft");
    await page.keyboard.press("Shift+ArrowLeft");
    assert.equal(await page.evaluate(() => getSelection().toString()), " 글");
    await paste(page, { "text/plain": "교체" });
    await page.waitForFunction(() => document.querySelector("#doc-editor p")?.textContent === "앞뒤 본문교체");
    assert.deepEqual(await paragraphs(page), ["앞뒤 본문교체"]);
  }],

  ["Tab walks the cells of a table and adds a row after the last one", async (page) => {
    await typeFirstParagraph(page, "앞");
    await paste(page, { "text/html": "<table><tr><td>a</td><td>b</td></tr><tr><td>c</td><td>d</td></tr></table>", "text/plain": "a\tb\nc\td" });
    await page.waitForSelector(`${EDITOR} table td`);
    await page.click(`${EDITOR} table tr:first-child td:first-child`);
    const seen = [];
    for (let i = 0; i < 3; i += 1) {
      await page.keyboard.press("Tab");
      seen.push(await caretCell(page));
    }
    assert.deepEqual(seen, ["b", "c", "d"]);
    assert.equal(await page.$$eval(`${EDITOR} table tr`, (rows) => rows.length), 2);
    await page.keyboard.press("Tab");
    assert.equal(await page.$$eval(`${EDITOR} table tr`, (rows) => rows.length), 3, "a new row after the last cell");
    await page.keyboard.press("Shift+Tab");
    assert.equal(await caretCell(page), "d", "Shift+Tab goes back to the previous cell");
  }],

  ["Word list markers and GIF/SVG data images paste cleanly in WebKit", async (page) => {
    await page.evaluate(() => {
      const ed = document.querySelector("#doc-editor");
      ed.innerHTML = "<p><br></p>";
      const r = document.createRange();
      r.setStart(ed.querySelector("p"), 0);
      r.collapse(true);
      const s = getSelection();
      s.removeAllRanges();
      s.addRange(r);
      ed.focus();
    });
    const gif1x1 = "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
    const svgB64 = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="12" height="10"><rect width="12" height="10"/></svg>', "utf8").toString("base64");
    const html = [
      '<p class="MsoListParagraph" style="mso-list:l0 level1 lfo1"><![if !supportLists]><span>(가)</span><![endif]>가나다 항목<o:p></o:p></p>',
      '<p class="MsoListParagraph" style="mso-list:l1 level1 lfo2"><![if !supportLists]><span style="font-family:Wingdings">l</span><![endif]>글머리 항목<o:p></o:p></p>',
      `<p><img src="data:image/gif;base64,${gif1x1}"><img src="data:image/svg+xml;base64,${svgB64}"></p>`,
    ].join("");
    await paste(page, { "text/html": html, "text/plain": "가나다 항목\n글머리 항목" });
    await page.waitForFunction(() => document.querySelectorAll("#doc-editor img.doc-inline-image").length === 2);
    const result = await page.evaluate(() => ({
      olNum: document.querySelector("#doc-editor ol > li")?.dataset?.eoListNum || null,
      olText: document.querySelector("#doc-editor ol > li")?.textContent || "",
      ulText: document.querySelector("#doc-editor ul > li")?.textContent || "",
      imgFormats: Array.from(document.querySelectorAll("#doc-editor img.doc-inline-image")).map((im) => im.dataset.eoImageFormat),
    }));
    assert.deepEqual(result, {
      olNum: "hangul:paren",
      olText: "가나다 항목",
      ulText: "글머리 항목",
      imgFormats: ["png", "png"],
    });
  }],

  // PD-366: the line-height of 최소, 고정 and 줄 사이 is a CSS length the browser really lays out.
  ["최소, 고정 and 줄 사이 line spacing lays the lines out at their lengths", async (page) => {
    await page.evaluate(() => {
      document.querySelector("#doc-editor").innerHTML = ["a", "b", "c", "d"].map((t) => `<p><span>${t}${"가".repeat(3)}<br>${t}${"나".repeat(3)}</span></p>`).join("");
    });
    const { heights, fontPx } = await page.evaluate(() => {
      const kinds = window.__CONSORSOFFICE_DOC_LINE_SPACING__;
      const paras = [...document.querySelectorAll("#doc-editor > p")];
      kinds.writeSpecial(paras[0], "exact", 600); // 40px
      kinds.writeSpecial(paras[1], "atLeast", 90); // 6px, less than one line of the text
      kinds.writeSpecial(paras[2], "atLeast", 900); // 60px
      kinds.writeSpecial(paras[3], "between", 300); // one line plus 20px
      const base = document.createElement("p");
      base.style.lineHeight = "1";
      base.innerHTML = "가<br>나";
      document.querySelector("#doc-editor").appendChild(base);
      return { heights: [...paras, base].map((p) => p.getBoundingClientRect().height), fontPx: Number.parseFloat(getComputedStyle(base).fontSize) };
    });
    const [exact, atLeastSmall, atLeastLarge, between, single] = heights;
    assert.ok(Math.abs(single - 2 * fontPx) < 1.5, `one line is the font size: ${single} vs ${fontPx}`);
    assert.ok(Math.abs(exact - 80) < 1.5, `exact 40px x 2 lines: ${exact}`);
    assert.ok(Math.abs(atLeastSmall - single) < 1.5, `at least 6px does not shrink the line: ${atLeastSmall} vs ${single}`);
    assert.ok(Math.abs(atLeastLarge - 120) < 1.5, `at least 60px x 2 lines: ${atLeastLarge}`);
    assert.ok(Math.abs(between - (single + 40)) < 1.5, `one line plus 20px per line: ${between} vs ${single}`);
  }],

  // PD-372: 글꼴 > 고급 sets 배율, 위치 and 글꼴 커닝 on the selected run; the real WebKit raises it and the save JSON carries them.
  ["글꼴 대화상자 고급 탭의 배율·위치·글꼴 커닝이 런과 저장 JSON에 닿는다", async (page) => {
    await typeFirstParagraph(page, "가나다라");
    await page.keyboard.press("Shift+ArrowLeft");
    await page.keyboard.press("Shift+ArrowLeft");
    await page.evaluate(() => document.querySelector('.md-item[data-studio-menu-cmd="font-dialog"]').click());
    await page.waitForSelector("#doc-font-dialog[open]");
    await page.click("#doc-font-tab-advanced");
    await page.fill("#doc-font-scale", "150");
    await page.selectOption("#doc-font-position-kind", "raised");
    await page.fill("#doc-font-position-value", "4");
    await setHiddenCheckbox(page, "#doc-font-kerning");
    await page.fill("#doc-font-kerning-value", "12");
    await page.click("#btn-doc-font-apply");
    await page.waitForSelector(`${EDITOR} .eo-run`);
    const run = await page.$eval(`${EDITOR} .eo-run`, (el) => {
      const style = getComputedStyle(el);
      const plain = el.parentElement.firstChild;
      const range = document.createRange();
      range.selectNodeContents(plain);
      const plainRect = range.getBoundingClientRect();
      const elRange = document.createRange();
      elRange.selectNodeContents(el);
      const elTextRect = elRange.getBoundingClientRect();
      const elRect = el.getBoundingClientRect();
      return {
        data: [el.dataset.eoScale, el.dataset.eoPosition, el.dataset.eoKerning],
        transform: style.transform,
        widthRatio: plainRect.width > 0 ? elRect.width / plainRect.width : 0,
        kerning: style.fontKerning,
        raised: plainRect.bottom - elTextRect.bottom,
      };
    });
    assert.deepEqual(run.data, ["150", "8", "24"]);
    assert.equal(run.transform, "matrix(1.5, 0, 0, 1, 0, 0)");
    assert.ok(run.widthRatio > 1.35, `scaled run renders wider than plain neighbour: ratio=${run.widthRatio}`);
    assert.equal(run.kerning, "normal");
    assert.ok(run.raised > 4.5, `the run sits 4 pt (5.3 px) above its neighbour's baseline: ${run.raised}`);
    const runs = await page.evaluate(() => window.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(document.querySelector("#doc-editor")).flatMap((b) => b.runs || []));
    assert.deepEqual(runs.filter((r) => r.scalePercent).map((r) => [r.text, r.scalePercent, r.positionHalfPt, r.kerningHalfPt]), [["다라", 150, 8, 24]]);
  }],

  // PD-376: 글꼴 > 고급 > OpenType 기능 and the 줄 눈금에 맞춤 box reach the run, its computed style in the real WebKit and the save JSON;
  // the 배율 field has its presets and the unit sits inside the value field.
  ["글꼴 대화상자 OpenType 기능과 줄 눈금 상자가 런과 저장 JSON에 닿고 값 칸에 단위가 든다", async (page) => {
    await typeFirstParagraph(page, "가나다라 1234");
    await page.keyboard.press("Shift+ArrowLeft");
    await page.keyboard.press("Shift+ArrowLeft");
    await page.evaluate(() => document.querySelector('.md-item[data-studio-menu-cmd="font-dialog"]').click());
    await page.waitForSelector("#doc-font-dialog[open]");
    await page.click("#doc-font-tab-advanced");
    assert.deepEqual(await page.$$eval("#doc-font-scale-presets option", (rows) => rows.map((r) => r.value)), ["200", "150", "100", "90", "80", "66", "50", "33"]);
    await page.fill("#doc-font-scale", "150");
    await page.selectOption("#doc-font-spacing-kind", "expanded");
    await page.fill("#doc-font-spacing-value", "");
    await page.keyboard.type("2pt");
    assert.equal(await page.inputValue("#doc-font-spacing-value"), "2", "a number field takes the digits; the unit is the label beside it");
    assert.equal(await page.textContent(".eo-stepper:has(#doc-font-spacing-value) > .dialog-unit"), "pt");
    await page.selectOption("#doc-font-num-spacing", "2");
    await page.selectOption("#doc-font-num-form", "1");
    await page.selectOption("#doc-font-style-set", "3");
    await setHiddenCheckbox(page, "#doc-font-grid", false);
    await page.click("#btn-doc-font-apply");
    await page.waitForSelector(`${EDITOR} .eo-run`);
    const style = await page.$eval(`${EDITOR} .eo-run`, (el) => ({ numeric: getComputedStyle(el).fontVariantNumeric, features: getComputedStyle(el).fontFeatureSettings }));
    assert.match(style.numeric, /lining-nums/);
    assert.match(style.numeric, /tabular-nums/);
    assert.match(style.features, /ss03/);
    const runs = await page.evaluate(() => window.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(document.querySelector("#doc-editor")).flatMap((b) => b.runs || []));
    const hit = runs.filter((r) => r.openType);
    assert.equal(hit.length, 1);
    assert.equal(hit[0].snapToGrid, false);
    assert.equal(hit[0].letterSpacingTwips, 40);
    assert.equal(hit[0].scalePercent, 150);
  }],

  // PD-376, PD-378, PD-477, PD-597, PD-940, PD-953, PD-1084: every visible field, combo box and colour button of the 글꼴 dialog has the
  // compact control box (24px high, 12px text). The reference layout pairs 영어 글꼴 with 크기 and 한글 글꼴 with 글꼴 색 on two rows,
  // shows 글꼴 스타일 as the two glyph toggles in 효과 (the old style combo is hidden compatibility state), and puts the 고급 fields on
  // the reference columns with their units inside the one-box stepper.
  ["글꼴 대화상자의 보이는 컨트롤이 콤팩트 규격의 높이·글자 크기를 쓰고 참조 좌표에 놓인다", async (page) => {
    await typeFirstParagraph(page, "가나다라");
    await page.evaluate(() => document.querySelector('.md-item[data-studio-menu-cmd="font-dialog"]').click());
    await page.waitForSelector("#doc-font-dialog[open]");
    const visibleBoxes = async (pane) => page.$$eval(
      `${pane} .eo-stepper, ${pane} .custom-select, ${pane} .sb-color-host`,
      (els) => els.filter((el) => !el.closest(".visually-hidden, [hidden]")).map((el) => {
        const text = el.matches(".custom-select") ? el.querySelector(".custom-select-value") : el.matches(".sb-color-host") ? el.querySelector(".dialog-swatch-text") : el.querySelector("input");
        const rect = el.getBoundingClientRect();
        return { id: el.id || el.dataset.selectId, left: rect.left, top: rect.top, width: rect.width, height: rect.height, font: getComputedStyle(text).fontSize };
      }),
    );
    for (const tab of ["font", "advanced"]) {
      await page.click(`#doc-font-tab-${tab}`);
      const boxes = await visibleBoxes(`#doc-font-pane-${tab}`);
      assert.ok(boxes.length >= 4, `${tab}: the visible controls are found`);
      for (const box of boxes) assert.deepEqual([box.height, box.font], [24, "12px"], `${tab}: ${box.id}`);
      for (let i = 0; i < boxes.length; i += 1) {
        for (let j = i + 1; j < boxes.length; j += 1) {
          const ox = Math.min(boxes[i].left + boxes[i].width, boxes[j].left + boxes[j].width) - Math.max(boxes[i].left, boxes[j].left);
          const oy = Math.min(boxes[i].top + boxes[i].height, boxes[j].top + boxes[j].height) - Math.max(boxes[i].top, boxes[j].top);
          assert.ok(ox <= 0.5 || oy <= 0.5, `${tab}: ${boxes[i].id} and ${boxes[j].id} overlap by ${ox}x${oy}px`);
        }
      }
    }
    await page.click("#doc-font-tab-font");
    const rows = await page.evaluate(() => {
      const rect = (selector) => document.querySelector(selector).getBoundingClientRect();
      const latin = rect('.custom-select[data-select-id="doc-font-latin"]');
      const family = rect('.custom-select[data-select-id="doc-font-family"]');
      const size = rect(".eo-stepper:has(#doc-font-size)");
      const color = rect("#doc-font-color-host");
      const underline = rect('.custom-select[data-select-id="doc-font-underline-style"]');
      const underlineColor = rect("#doc-font-underline-color-host");
      const emphasis = rect('.custom-select[data-select-id="doc-font-emphasis"]');
      const styleSelect = document.querySelector('.custom-select[data-select-id="doc-font-style"]');
      const glyphs = [...document.querySelectorAll("#doc-font-dialog .doc-font-glyph-option")].map((button) => {
        const r = button.getBoundingClientRect();
        return { id: button.id, visible: r.width > 0 && r.height > 0 && !button.closest(".visually-hidden, [hidden]") && getComputedStyle(button).visibility !== "hidden", height: r.height, top: r.top, bottom: r.bottom };
      });
      return {
        latin: { top: latin.top }, family: { top: family.top }, size: { top: size.top, width: size.width },
        color: { top: color.top }, underline: { top: underline.top, bottom: underline.bottom },
        underlineColor: { top: underlineColor.top }, emphasis: { top: emphasis.top },
        styleHidden: Boolean(styleSelect?.closest(".visually-hidden")), glyphs,
      };
    });
    assert.ok(Math.abs(rows.size.top - rows.latin.top) <= 1, `영어 글꼴 and 크기 start on one line: ${rows.latin.top} / ${rows.size.top}`);
    assert.ok(Math.abs(rows.color.top - rows.family.top) <= 1, `한글 글꼴 and 글꼴 색 start on one line: ${rows.family.top} / ${rows.color.top}`);
    assert.ok(Math.abs(rows.family.top - rows.latin.top - 50) <= 1, `the 한글 글꼴 row sits 50px below the 영어 글꼴 row: ${rows.family.top - rows.latin.top}`);
    assert.ok([rows.underline.top, rows.underlineColor.top, rows.emphasis.top].every((top) => Math.abs(top - rows.underline.top) <= 1), "밑줄 스타일, 밑줄 색 and 강조점 share one row");
    assert.ok(Math.abs(rows.underline.top - rows.family.top - 74.5) <= 1, `the underline row sits 74.5px below the 한글 글꼴 row: ${rows.underline.top - rows.family.top}`);
    assert.equal(rows.styleHidden, true, "the old style combo stays hidden compatibility state");
    const visibleGlyphs = rows.glyphs.filter((g) => g.visible);
    assert.deepEqual(visibleGlyphs.map((g) => g.id), [
      "btn-doc-font-bold", "btn-doc-font-italic", "btn-doc-font-strike-toggle", "btn-doc-font-dstrike-toggle", "btn-doc-font-sup-toggle", "btn-doc-font-sub-toggle",
    ]);
    for (const glyph of visibleGlyphs) assert.ok(Math.abs(glyph.height - 21) <= 0.5, `${glyph.id} is 21px high: ${glyph.height}`);
    assert.ok(visibleGlyphs.every((g) => g.top > rows.underline.bottom), "the 효과 glyphs sit below the underline row");
    assert.deepEqual([rows.size.width, rows.size.top], [136, rows.latin.top - 1], "크기 keeps the 136px one-box stepper form above the row");
    await page.click("#doc-font-tab-advanced");
    const edges = await page.evaluate(() => {
      const rect = (selector) => document.querySelector(selector).getBoundingClientRect();
      const stepper = (id) => rect(`#doc-font-pane-advanced .eo-stepper:has(#${id})`);
      const combo = (id) => rect(`#doc-font-pane-advanced .custom-select[data-select-id="${id}"]`);
      const scale = stepper("doc-font-scale");
      const kind = combo("doc-font-spacing-kind");
      const value = stepper("doc-font-spacing-value");
      const pkind = combo("doc-font-position-kind");
      const pvalue = stepper("doc-font-position-value");
      return {
        scale: { left: scale.left, top: scale.top, bottom: scale.bottom }, kind: { left: kind.left, top: kind.top },
        value: { left: value.left, top: value.top }, pkind: { left: pkind.left, top: pkind.top }, pvalue: { left: pvalue.left, top: pvalue.top },
        units: [
          document.querySelector("#doc-font-pane-advanced .eo-stepper:has(#doc-font-spacing-value) > .dialog-unit").textContent,
          document.querySelector("#doc-font-pane-advanced .eo-stepper:has(#doc-font-position-value) > .dialog-unit").textContent,
        ],
      };
    });
    assert.ok(Math.abs(edges.scale.left - edges.kind.left) <= 0.5 && Math.abs(edges.kind.left - edges.pkind.left) <= 0.5, `장평, 간격 and 위치 labels share the left edge: ${[edges.scale.left, edges.kind.left, edges.pkind.left]}`);
    assert.ok(Math.abs(edges.value.left - edges.kind.left - 178) <= 1, `값 boxes sit 178px right of the label column: ${edges.value.left - edges.kind.left}`);
    assert.ok(Math.abs(edges.value.top - edges.kind.top) <= 0.5, `간격 and 값 share one row: ${edges.kind.top} / ${edges.value.top}`);
    assert.ok(Math.abs(edges.pvalue.top - edges.pkind.top) <= 0.5, `위치 and 값 share one row: ${edges.pkind.top} / ${edges.pvalue.top}`);
    assert.ok(Math.abs(edges.pkind.top - edges.kind.top - 53) <= 1, `the 위치 row sits 53px below the 간격 row: ${edges.pkind.top - edges.kind.top}`);
    assert.ok(edges.scale.bottom < edges.kind.top, "장평 sits above the 간격 row");
    assert.deepEqual(edges.units, ["pt", "pt"], "값 steppers keep their pt unit inside the one-box stepper");
  }],

  // PD-377, PD-477, PD-946: the number field is one compact bordered box: the value and its unit sit together at
  // the left and the stacked up/down chevrons sit inside the box's right end (no separate box or divider).
  ["숫자 칸의 위·아래 단추가 값을 바꾸고 단추 열과 쉐브론이 칸과 선택 화살표 칸의 가운데에 맞는다", async (page) => {
    await typeFirstParagraph(page, "가나다라");
    await page.evaluate(() => document.querySelector('.md-item[data-studio-menu-cmd="font-dialog"]').click());
    await page.waitForSelector("#doc-font-dialog[open]");
    const buttons = ".eo-stepper:has(#doc-font-size) .eo-stepper-button";
    await page.fill("#doc-font-size", "10");
    await page.click(`${buttons} >> nth=0`);
    assert.equal(await page.inputValue("#doc-font-size"), "10.5", "up steps by half a point");
    await page.click(`${buttons} >> nth=1`);
    await page.click(`${buttons} >> nth=1`);
    assert.equal(await page.inputValue("#doc-font-size"), "9.5", "down steps back");
    await page.fill("#doc-font-size", "1638");
    await page.click(`${buttons} >> nth=0`);
    assert.equal(await page.inputValue("#doc-font-size"), "1638", "max clamps");
    await page.fill("#doc-font-size", "1");
    await page.click(`${buttons} >> nth=1`);
    assert.equal(await page.inputValue("#doc-font-size"), "1", "min clamps");
    await page.mouse.move(0, 0);
    const geometry = await page.evaluate(() => {
      const input = document.querySelector("#doc-font-size");
      const box = input.parentNode;
      const unit = box.querySelector(":scope > .dialog-unit");
      const cell = box.querySelector(".eo-stepper-buttons");
      const [up, down] = [...cell.querySelectorAll(".eo-stepper-button")];
      const rect = (el) => el.getBoundingClientRect();
      const middle = (r) => [(r.left + r.right) / 2, (r.top + r.bottom) / 2];
      const style = (el, name) => getComputedStyle(el)[name];
      const inside = (inner, outer) => inner.left >= outer.left && inner.right <= outer.right && inner.top >= outer.top && inner.bottom <= outer.bottom;
      const chevrons = [up, down].map((b) => ({ button: middle(rect(b)), chevron: middle(rect(b.querySelector(".eo-chevron"))) }));
      const arrow = document.querySelector('.custom-select[data-select-id="doc-font-family"] .custom-select-arrow');
      const before = getComputedStyle(arrow, "::before");
      return {
        box: rect(box).height, cell: rect(cell).height, cellWidth: rect(cell).width, cellRight: rect(cell).right, boxRight: rect(box).right,
        native: getComputedStyle(input).appearance,
        inputAlign: style(input, "textAlign"),
        unitInside: unit ? inside(rect(unit), rect(box)) : null,
        unitAfterValue: unit ? rect(unit).left >= rect(input).right - 1 && rect(unit).left - rect(input).right <= 2 : null,
        boxBorder: style(box, "borderTopWidth"),
        boxBackground: style(box, "backgroundColor"),
        cellInside: inside(rect(cell), rect(box)),
        cellBefore: getComputedStyle(cell, "::after").content,
        cellBackground: style(cell, "backgroundColor"),
        cellBorder: style(cell, "borderTopWidth"),
        glyphs: [up.querySelector(".eo-chevron"), down.querySelector(".eo-chevron")].map((g) => [style(g, "width"), style(g, "height")]),
        styleBar: (() => {
          const group = document.querySelector("#btn-size-up").closest(".sb-size-group");
          const col = document.querySelector("#btn-size-up").parentNode;
          const [high, low] = [document.querySelector("#btn-size-up"), document.querySelector("#btn-size-down")];
          const unitEl = group.querySelector(".sb-size-unit");
          const inputEl = group.querySelector(".sb-size-input");
          const boxRect = rect(group);
          return {
            column: rect(col).width, spans: [rect(high).left - rect(col).left, rect(low).left - rect(col).left, rect(col).right - rect(high).right, rect(col).right - rect(low).right],
            high: rect(high).height, low: rect(low).height, gap: rect(low).top - rect(high).top - rect(high).height,
            colBackground: style(col, "backgroundColor"), groupBorder: style(group, "borderTopWidth"),
            inside: inside(rect(col), boxRect), unitAdjacent: Math.abs(rect(unitEl).left - rect(inputEl).right) <= 2,
            colBefore: getComputedStyle(col, "::after").content,
          };
        })(),
        chevrons,
        arrowLeft: getComputedStyle(arrow).borderLeftWidth, arrowChevron: [before.width, before.height, before.maskImage || before.webkitMaskImage],
        arrowCenter: (() => { const a = rect(arrow); return a.left + a.width / 2; })(),
      };
    });
    assert.equal(geometry.box, 24, "the field box uses the 24px control height");
    assert.equal(geometry.cellWidth, 16, "the chevron column has the token width (--stepper-width)");
    assert.ok(geometry.cellInside, "the chevron column is inside the field box");
    assert.ok(Math.abs(geometry.boxRight - geometry.cellRight - 1) <= 1, "the chevron column sits inside the field box's right border");
    assert.equal(geometry.cellBefore, "none", "the separate stepper divider is gone");
    assert.equal(geometry.cellBackground, "rgba(0, 0, 0, 0)", "the chevron column has no separate fill");
    assert.equal(geometry.cellBorder, "0px", "the chevron column has no border");
    assert.equal(geometry.boxBorder, "1px", "one bordered field box carries the value and unit");
    assert.notEqual(geometry.boxBackground, "rgba(0, 0, 0, 0)", "the field box owns the surface fill");
    assert.equal(geometry.inputAlign, "left", "the value aligns left with its unit");
    if (geometry.unitInside !== null) assert.equal(geometry.unitInside, true, "the unit sits inside the field box");
    if (geometry.unitAfterValue !== null) assert.equal(geometry.unitAfterValue, true, "the unit sits immediately after the value");
    assert.deepEqual(geometry.glyphs, [["6px", "3.5px"], ["6px", "3.5px"]], "the stepper chevrons use the reference 6x3.5px glyph box");
    assert.equal(geometry.styleBar.column, 16, "the style bar's chevron column has the token width");
    assert.deepEqual(geometry.styleBar.spans, [0, 0, 0, 0], "the style bar's buttons fill its column");
    assert.ok(geometry.styleBar.inside, "the style bar's chevron column is inside the size box");
    assert.equal(geometry.styleBar.groupBorder, "1px", "the style bar's size box is one bordered field");
    assert.equal(geometry.styleBar.colBackground, "rgba(0, 0, 0, 0)", "the style bar's chevron column has no separate fill");
    assert.equal(geometry.styleBar.colBefore, "none", "the style bar's stepper has no divider");
    assert.equal(geometry.styleBar.unitAdjacent, true, "the style bar unit sits beside the value");
    assert.equal(geometry.native, "textfield", "the browser's own spin button is gone");
    for (const { button, chevron } of geometry.chevrons) assert.ok(Math.abs(button[0] - chevron[0]) <= 1 && Math.abs(button[1] - chevron[1]) <= 1, `a chevron is centered in its button: ${button} ${chevron}`);
    assert.equal(geometry.arrowLeft, "0px", "no divider in front of the combo box's chevron");
    assert.deepEqual(geometry.arrowChevron.slice(0, 2), ["12px", "12px"]);
    assert.match(geometry.arrowChevron[2], /svg/, "the chevron is an image mask");
  }],

  // PD-376: the 글꼴 탭's colors, underline style, double strikethrough, capitals, hidden text and emphasis reach the run, its computed style
  // in the real WebKit and the save JSON.
  ["글꼴 대화상자 글꼴 탭의 색·밑줄 스타일·이중 취소선·대문자·강조점이 런과 저장 JSON에 닿는다", async (page) => {
    await typeFirstParagraph(page, "가나다라 abc");
    await page.keyboard.press("Shift+ArrowLeft");
    await page.keyboard.press("Shift+ArrowLeft");
    await page.keyboard.press("Shift+ArrowLeft");
    await page.evaluate(() => document.querySelector('.md-item[data-studio-menu-cmd="font-dialog"]').click());
    await page.waitForSelector("#doc-font-dialog[open]");
    await page.fill("#doc-font-size", "12");
    await page.selectOption("#doc-font-style", "굵게");
    await page.click("#doc-font-color-host [data-color-toggle]");
    await page.click('#doc-font-color-host .sb-hl-swatch[aria-label="#ff0000"]');
    await page.selectOption("#doc-font-underline-style", "14");
    await page.click("#doc-font-underline-color-host [data-color-toggle]");
    await page.click('#doc-font-underline-color-host .sb-hl-swatch[aria-label="#0000ff"]');
    await setHiddenCheckbox(page, "#doc-font-dstrike");
    await setHiddenCheckbox(page, "#doc-font-allcaps");
    await page.selectOption("#doc-font-emphasis", "3");
    await page.selectOption("#doc-font-latin", "Pretendard");
    await page.selectOption("#doc-font-family", "바탕");
    await page.click("#btn-doc-font-apply");
    await page.waitForSelector(`${EDITOR} .eo-run`);
    const style = await page.$eval(`${EDITOR} .eo-run`, (el) => {
      const s = getComputedStyle(el);
      return { size: s.fontSize, color: s.color, line: s.textDecorationLine, kind: s.textDecorationStyle, lineColor: s.textDecorationColor, transform: s.textTransform, mark: s.textEmphasisStyle };
    });
    assert.equal(style.size, "16px");
    assert.equal(style.color, "rgb(255, 0, 0)");
    assert.match(style.line, /underline/);
    assert.match(style.line, /line-through/);
    assert.equal(style.kind, "wavy");
    assert.equal(style.lineColor, "rgb(0, 0, 255)");
    assert.equal(style.transform, "uppercase");
    assert.match(style.mark, /circle/);
    const runs = await page.evaluate(() => window.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(document.querySelector("#doc-editor")).flatMap((b) => b.runs || []));
    const hit = runs.find((r) => r.textFx);
    assert.equal(hit.text, "abc");
    assert.equal(hit.underline, true);
    assert.equal(hit.strike, undefined, "a double line is not a single one");
    assert.equal(hit.underlineColor, "0000FF");
    assert.equal(hit.color, "FF0000");
    assert.equal(hit.sizeHalfPt, 24);
    assert.equal(hit.bold, true, "the chosen 글꼴 스타일 reaches the run");
    assert.deepEqual([hit.font, hit.fontEastAsia], ["Pretendard", "바탕"], "영어 글꼴 and 한글 글꼴 are two run values");
    assert.equal(await page.$eval(`${EDITOR} .eo-run`, (el) => el.style.fontFamily.replaceAll('"', "")), "Pretendard, 바탕", "Latin first, then East Asian");
  }],

  // The Word-style features (PD-395) on the real selection: a section break splits the paragraph at the caret, a bookmark and a
  // field are markers and a chip in the real DOM, and the save payload carries them.
  ["구역 나누기 splits the paragraph at the caret and 책갈피, 날짜 및 시간 and 캡션 reach the save payload", async (page) => {
    await typeFirstParagraph(page, "앞뒤 본문");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    await page.evaluate(() => document.querySelector('[data-studio-menu-cmd="section-break-odd-page"]').click());
    assert.deepEqual(await paragraphs(page), ["앞뒤 ", "본문"]);
    assert.deepEqual(await page.$$eval(`${EDITOR} > p[data-eo-section-break]`, (nodes) => nodes.map((p) => [p.textContent, p.dataset.eoSectionBreak])), [["앞뒤 ", "oddPage"]]);
    await page.keyboard.press("Shift+ArrowRight");
    await page.keyboard.press("Shift+ArrowRight");
    await page.evaluate(() => document.querySelector('[data-studio-menu-cmd="insert-bookmark"]').click());
    await page.fill("#doc-bm-name", "본문표시");
    await page.click("#btn-doc-bm-add");
    await page.waitForFunction(() => !document.getElementById("doc-bookmark-dialog").open);
    await page.evaluate(() => document.querySelector('[data-studio-menu-cmd="insert-datetime"]').click());
    await page.check("#doc-dt-update");
    await page.click("#btn-doc-dt-ok");
    await page.waitForSelector(`${EDITOR} [data-eo-field-code^="DATE"]`);
    const blocks = await page.evaluate(() => window.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(document.getElementById("doc-editor")));
    assert.equal(blocks[0].sectionBreak, "oddPage");
    const runs = blocks.flatMap((b) => b.runs ?? []);
    assert.ok(runs.some((r) => r.bookmarkStart === "본문표시") && runs.some((r) => r.bookmarkEnd === "본문표시"), JSON.stringify(runs));
    assert.ok(runs.some((r) => r.fieldCode?.startsWith("DATE")), "the date is a field of the payload");
  }],

  // The paragraph and block features of PD-401 on the real layout: a tab stop puts the text at its position, the columns are
  // CSS columns, an equation is drawn as MathML, a drop cap floats, a text box takes typing and reaches the payload.
  ["탭 정지: a right stop puts the end of the text at its position and the leader is drawn", async (page) => {
    await page.evaluate(() => {
      const p = document.createElement("p");
      p.dataset.eoTabs = "7200:right:dot";
      p.textContent = "목차\t12";
      document.getElementById("doc-editor").replaceChildren(p);
    });
    await page.waitForFunction(() => parseFloat(document.querySelector("#doc-editor .eo-tab")?.style.width) > 50);
    const hit = await page.evaluate(() => {
      const p = document.querySelector("#doc-editor p");
      const tab = p.querySelector(".eo-tab");
      const range = document.createRange();
      range.selectNodeContents(tab.nextSibling);
      const cs = getComputedStyle(p);
      const left = p.getBoundingClientRect().left + parseFloat(cs.paddingLeft) + parseFloat(cs.borderLeftWidth);
      return { right: range.getBoundingClientRect().right - left, leader: tab.dataset.eoLeader, text: p.textContent, background: getComputedStyle(tab).backgroundImage };
    });
    assert.ok(Math.abs(hit.right - 480) < 3, `the text ends at the stop (480px): ${hit.right}`);
    assert.equal(hit.text, "목차\t12", "the spans leave the text as it was");
    assert.equal(hit.leader, "dot");
    assert.match(hit.background, /radial-gradient/, "the dotted leader is drawn");
    await page.evaluate(() => {
      const p = document.querySelector("#doc-editor p");
      getSelection().collapse(p.lastChild, p.lastChild.textContent.length);
    });
    await page.keyboard.type("3");
    await page.waitForFunction(() => document.querySelector("#doc-editor p").textContent === "목차\t123");
    assert.equal(await page.evaluate(() => document.querySelectorAll("#doc-editor .eo-tab").length), 1, "typing does not add or lose a span");
  }],

  ["단: the presets and the dialog draw CSS columns with a separator, and 단 나누기 breaks the column", async (page) => {
    await page.evaluate(() => {
      const editor = document.getElementById("doc-editor");
      editor.replaceChildren(...["가", "나", "다"].map((t) => Object.assign(document.createElement("p"), { textContent: t.repeat(30) })));
      editor.querySelectorAll("p")[1].dataset.eoColBreak = "1";
      document.querySelector('[data-studio-menu-cmd="layout-columns-2"]').click();
    });
    assert.equal(await page.$eval(EDITOR, (el) => getComputedStyle(el).columnCount), "2");
    await page.evaluate(() => document.querySelector('[data-studio-menu-cmd="layout-columns"]').click());
    await page.waitForSelector("#doc-columns-dialog[open]");
    await page.check("#doc-col-sep");
    await page.click("#btn-doc-col-ok");
    await page.waitForFunction(() => !document.getElementById("doc-columns-dialog").open);
    assert.match(await page.$eval(EDITOR, (el) => getComputedStyle(el).columnRuleStyle), /solid/);
    const lefts = await page.$$eval(`${EDITOR} > p`, (nodes) => nodes.slice(0, 2).map((p) => Math.round(p.getBoundingClientRect().left)));
    assert.ok(lefts[1] > lefts[0] + 40, `the paragraph after the column break starts in the next column: ${lefts}`);
    await page.evaluate(() => document.querySelector('[data-studio-menu-cmd="layout-columns-1"]').click());
    assert.equal(await page.$eval(EDITOR, (el) => getComputedStyle(el).columnCount), "auto");
  }],

  ["단: 미리 보기 첫째 단 상단과 모든 단이 페이지와 컨테이너 안에서 잘리지 않는다", async (page) => {
    await page.evaluate(() => {
      const editor = document.getElementById("doc-editor");
      editor.replaceChildren(...["가", "나", "다"].map((t) => Object.assign(document.createElement("p"), { textContent: t.repeat(12) })));
      document.querySelector('[data-studio-menu-cmd="layout-columns"]').click();
    });
    await page.waitForSelector("#doc-columns-dialog[open]");
    const configs = [
      { preset: "one", applyTo: "whole" },
      { preset: "two", applyTo: "whole" },
      { preset: "two", applyTo: "whole", sep: true },
      { preset: "three", applyTo: "whole", sep: true },
      { preset: "left", applyTo: "whole", sep: true },
      { preset: "right", applyTo: "whole", sep: true },
      { count: "4", applyTo: "whole", sep: true },
      { count: "12", applyTo: "whole", sep: true },
      { preset: "three", applyTo: "point", sep: true },
      { preset: "three", applyTo: "section", sep: true },
    ];
    for (const cfg of configs) {
      await page.evaluate((cfg) => {
        const doc = document;
        const fire = (el, type) => el.dispatchEvent(new Event(type, { bubbles: true }));
        if (cfg.preset) {
          const el = doc.getElementById("doc-col-preset-" + cfg.preset);
          el.checked = true;
          fire(el, "change");
          el.click();
        }
        if (cfg.count) {
          const el = doc.getElementById("doc-col-count");
          el.value = cfg.count;
          fire(el, "input");
          fire(el, "change");
        }
        const sep = doc.getElementById("doc-col-sep");
        sep.checked = Boolean(cfg.sep);
        fire(sep, "change");
        const apply = doc.getElementById("doc-col-apply-to");
        apply.value = cfg.applyTo;
        fire(apply, "change");
      }, cfg);
      const hit = await page.evaluate(() => {
        const svg = document.querySelector("#doc-col-preview svg");
        const pageEl = document.getElementById("doc-col-pv-page");
        const preview = document.getElementById("doc-col-preview");
        const fieldset = document.getElementById("doc-col-preview-section");
        const dialog = document.getElementById("doc-columns-dialog");
        const pageBox = pageEl.getBBox();
        const vb = svg.viewBox.baseVal;
        const svgRect = svg.getBoundingClientRect();
        const previewRect = preview.getBoundingClientRect();
        const fieldsetRect = fieldset.getBoundingClientRect();
        const lines = [...document.querySelectorAll("#doc-col-pv-cols line")].map((el) => {
          const r = el.getBoundingClientRect();
          return { cls: el.getAttribute("class"), x1: +el.getAttribute("x1"), y1: +el.getAttribute("y1"), x2: +el.getAttribute("x2"), y2: +el.getAttribute("y2"), left: r.left, right: r.right, top: r.top, bottom: r.bottom };
        });
        return {
          pageBox: { x: pageBox.x, y: pageBox.y, w: pageBox.width, h: pageBox.height },
          viewBox: { x: vb.x, y: vb.y, w: vb.width, h: vb.height },
          svgRect: { left: svgRect.left, right: svgRect.right, top: svgRect.top, bottom: svgRect.bottom },
          previewRect: { left: previewRect.left, right: previewRect.right, top: previewRect.top, bottom: previewRect.bottom, scrollTop: preview.scrollTop, scrollHeight: preview.scrollHeight, clientHeight: preview.clientHeight },
          fieldsetRect: { left: fieldsetRect.left, right: fieldsetRect.right, top: fieldsetRect.top, bottom: fieldsetRect.bottom },
          dialogScrollable: dialog.scrollHeight > dialog.clientHeight + 1,
          lines,
        };
      });
      const tag = JSON.stringify(cfg);
      assert.ok(hit.lines.length > 0, `${tag} paints preview lines`);
      assert.ok(hit.svgRect.top >= hit.previewRect.top - 0.5 && hit.svgRect.bottom <= hit.previewRect.bottom + 0.5, `${tag} svg is not clipped vertically by the preview box`);
      assert.ok(hit.svgRect.left >= hit.previewRect.left - 0.5 && hit.svgRect.right <= hit.previewRect.right + 0.5, `${tag} svg is not clipped horizontally by the preview box`);
      assert.ok(hit.svgRect.top >= hit.fieldsetRect.top - 0.5 && hit.svgRect.bottom <= hit.fieldsetRect.bottom + 0.5, `${tag} svg stays inside the preview fieldset`);
      assert.equal(hit.previewRect.scrollTop, 0, `${tag} preview is not scrolled`);
      assert.ok(hit.previewRect.scrollHeight <= hit.previewRect.clientHeight + 1, `${tag} preview has no hidden overflow`);
      assert.equal(hit.dialogScrollable, false, `${tag} dialog is not clipped by viewport scrolling`);
      for (const l of hit.lines) {
        for (const x of [l.x1, l.x2]) assert.ok(x >= hit.pageBox.x && x <= hit.pageBox.x + hit.pageBox.w, `${tag} x ${x} stays inside the page`);
        for (const y of [l.y1, l.y2]) assert.ok(y >= hit.pageBox.y && y <= hit.pageBox.y + hit.pageBox.h, `${tag} y ${y} stays inside the page`);
        for (const x of [l.x1, l.x2]) assert.ok(x >= hit.viewBox.x && x <= hit.viewBox.x + hit.viewBox.w, `${tag} x ${x} stays inside the viewBox`);
        for (const y of [l.y1, l.y2]) assert.ok(y >= hit.viewBox.y && y <= hit.viewBox.y + hit.viewBox.h, `${tag} y ${y} stays inside the viewBox`);
        assert.ok(l.top >= hit.svgRect.top - 0.5 && l.bottom <= hit.svgRect.bottom + 0.5, `${tag} painted line stays inside the rendered svg`);
        assert.ok(l.left >= hit.svgRect.left - 0.5 && l.right <= hit.svgRect.right + 0.5, `${tag} painted line stays inside the rendered svg horizontally`);
      }
      const columns = new Map();
      for (const l of hit.lines.filter((line) => line.cls === "doc-col-pv-line")) {
        if (!columns.has(l.x1)) columns.set(l.x1, []);
        columns.get(l.x1).push(l);
      }
      const sorted = [...columns.entries()].sort((a, b) => a[0] - b[0]);
      const tops = sorted.map(([, ls]) => Math.min(...ls.map((l) => l.y1)));
      assert.ok(tops.length >= 1, `${tag} draws at least one column`);
      assert.ok(tops[0] > hit.pageBox.y + 10, `${tag} first column top ${tops[0]} is not clipped at page top ${hit.pageBox.y}`);
      assert.ok(tops.every((top) => top === tops[0]), `${tag} every column starts on the same top line`);
      const firstTopScreen = Math.min(...sorted[0][1].map((l) => l.top));
      assert.ok(firstTopScreen > hit.svgRect.top, `${tag} first column top ${firstTopScreen} is below rendered svg top ${hit.svgRect.top}`);
    }
    await page.click("#btn-doc-col-cancel");
  }],

  ["단: 너비와 간격 박스 윗 테두리가 머리글에 가리지 않고 그려진다", async (page) => {
    await page.evaluate(() => {
      const editor = document.getElementById("doc-editor");
      editor.replaceChildren(...["가", "나", "다"].map((t) => Object.assign(document.createElement("p"), { textContent: t.repeat(6) })));
      document.querySelector('[data-studio-menu-cmd="layout-columns"]').click();
    });
    await page.waitForSelector("#doc-columns-dialog[open]");
    const round2 = (n) => Math.round(n * 100) / 100;
    const previousTheme = await page.evaluate(() => [document.documentElement.dataset.theme, document.documentElement.dataset.themeEffective]);
    for (const theme of ["light", "dark"]) {
      await page.evaluate((theme) => {
        document.documentElement.dataset.theme = theme;
        document.documentElement.dataset.themeEffective = theme;
      }, theme);
      for (const count of ["1", "2", "3"]) {
        await page.evaluate((count) => {
          const el = document.getElementById("doc-col-count");
          el.value = count;
          el.dispatchEvent(new Event("input", { bubbles: true }));
          el.dispatchEvent(new Event("change", { bubbles: true }));
        }, count);
        const hit = await page.evaluate(() => {
          const round = (n) => Math.round(n * 100) / 100;
          const rectOf = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; };
          const textRectOf = (el) => {
            const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
            let best = null;
            for (let node = walker.nextNode(); node; node = walker.nextNode()) {
              if (!node.textContent.trim()) continue;
              const range = document.createRange();
              range.selectNodeContents(node);
              for (const line of range.getClientRects()) {
                if (line.width <= 1 || line.height <= 1) continue;
                best = best
                  ? { left: Math.min(best.left, line.left), right: Math.max(best.right, line.right), top: Math.min(best.top, line.top), bottom: Math.max(best.bottom, line.bottom) }
                  : { left: line.left, right: line.right, top: line.top, bottom: line.bottom };
              }
            }
            return best ? { ...best, width: best.right - best.left, height: best.bottom - best.top } : null;
          };
          const table = document.getElementById("doc-col-ws-table");
          const scroll = table.closest(".doc-col-ws-scroll");
          const scrollRect = rectOf(scroll);
          const ths = [...table.querySelectorAll("thead th")].map((th) => ({ text: th.textContent.trim(), rect: rectOf(th), textRect: textRectOf(th) }));
          const rows = [...table.querySelectorAll("tbody tr")].filter((tr) => !tr.hidden).map((tr) => {
            const measureBox = (el, name) => {
              const rect = rectOf(el);
              const cs = getComputedStyle(el);
              const hitAtTopBorder = document.elementFromPoint(rect.left + rect.width / 2, rect.top + 0.5);
              return {
                name, rect, marginTop: cs.marginTop,
                borderTop: { width: cs.borderTopWidth, style: cs.borderTopStyle, color: cs.borderTopColor },
                borderLeft: { width: cs.borderLeftWidth, style: cs.borderLeftStyle },
                paddingLeft: cs.paddingLeft,
                hitInside: Boolean(hitAtTopBorder && el.contains(hitAtTopBorder)),
                hitTag: hitAtTopBorder?.tagName ?? null,
                insideScroll: rect.top >= scrollRect.top - 0.5 && rect.bottom <= scrollRect.bottom + 0.5,
              };
            };
            return {
              row: tr.dataset.eoWsRow,
              num: measureBox(tr.querySelector(".doc-col-ws-num-box"), "num"),
              width: measureBox(tr.querySelector(".doc-col-ws-cell .eo-stepper"), "width"),
              cellMarginTop: getComputedStyle(tr.querySelector(".doc-col-ws-cell")).marginTop,
            };
          });
          const labeled = (labelSel, controlSel) => {
            const label = textRectOf(document.querySelector(labelSel));
            const control = rectOf(document.querySelector(controlSel));
            return { gap: control.left - label.right, centerDy: (label.top + label.bottom) / 2 - (control.top + control.bottom) / 2 };
          };
          const widths = [document.getElementById("doc-col-ws-width-1").closest(".eo-stepper")];
          const spacings = [document.getElementById("doc-col-ws-spacing-1").closest(".eo-stepper")];
          return {
            scroll: { top: scrollRect.top, bottom: scrollRect.bottom, scrollTop: scroll.scrollTop, scrollHeight: scroll.scrollHeight, clientHeight: scroll.clientHeight },
            header: { bottom: ths[0].rect.bottom, ths },
            rows,
            gaps: {
              num: rows[0].num.rect.top - ths[0].textRect.bottom,
              width: rows[0].width.rect.top - ths[1].textRect.bottom,
              spacing: rectOf(spacings[0]).top - ths[2].textRect.bottom,
            },
            tokens: {
              besideCount: labeled("#doc-col-count-row .dialog-label", "#doc-col-count-row .eo-stepper"),
              besideApply: labeled("#doc-col-apply-row .dialog-label", "#doc-col-apply-row .custom-select"),
              numWidth: rows[0].num.rect.width,
              widthBox: rectOf(widths[0]),
              widthTextInset: parseFloat(getComputedStyle(widths[0]).paddingLeft) + parseFloat(getComputedStyle(widths[0]).borderLeftWidth),
            },
          };
        });
        const tag = `${theme} count ${count}`;
        assert.equal(hit.scroll.scrollTop, 0, `${tag}: table starts at scroll top`);
        for (const th of hit.header.ths) assert.ok(th.textRect && th.textRect.bottom < hit.header.bottom, `${tag}: header text ${th.text} has room above the row`);
        for (const [name, gap] of Object.entries(hit.gaps)) {
          assert.ok(Math.abs(gap - 10) <= 0.5, `${tag}: ${name} above-label gap ${round2(gap)} is within 10px token`);
        }
        const visibleRows = hit.rows;
        assert.equal(visibleRows.length, 3, `${tag}: shows three rows`);
        for (const row of visibleRows) {
          for (const box of [row.num, row.width]) {
            const label = `${tag} row ${row.row} ${box.name}`;
            assert.equal(box.marginTop, "0px", `${label}: no negative top margin`);
            assert.equal(box.borderTop.width, "1px", `${label}: 1px top border`);
            assert.equal(box.borderTop.style, "solid", `${label}: solid top border`);
            assert.doesNotMatch(box.borderTop.color, /rgba\(0, 0, 0, 0\)|transparent/, `${label}: top border colour is opaque`);
            assert.ok(box.rect.top >= hit.header.bottom - 0.05, `${label}: top ${box.rect.top} is not under sticky header bottom ${hit.header.bottom}`);
            assert.ok(box.insideScroll, `${label}: box stays inside the scroll clip area`);
            assert.ok(box.hitInside, `${label}: top border hit belongs to the box, not ${box.hitTag}`);
          }
          assert.equal(row.cellMarginTop, "0px", `${tag} row ${row.row}: cell has no negative top margin`);
        }
        assert.ok(Math.abs(hit.tokens.besideCount.gap - 8) <= 0.5 && Math.abs(hit.tokens.besideCount.centerDy) <= 1, `${tag}: count label gap ${round2(hit.tokens.besideCount.gap)} beside and centred ${round2(hit.tokens.besideCount.centerDy)}`);
        assert.ok(Math.abs(hit.tokens.besideApply.gap - 8) <= 0.5 && Math.abs(hit.tokens.besideApply.centerDy) <= 1, `${tag}: apply label gap ${round2(hit.tokens.besideApply.gap)} beside and centred ${round2(hit.tokens.besideApply.centerDy)}`);
        assert.ok(Math.abs(hit.tokens.numWidth - 52) <= 0.5, `${tag}: number box width token ${round2(hit.tokens.numWidth)}`);
        assert.ok(Math.abs(hit.tokens.widthBox.width - 88) <= 0.5 && Math.abs(hit.tokens.widthBox.height - 24) <= 0.5, `${tag}: width stepper is 88x24`);
        assert.ok(Math.abs(hit.tokens.widthTextInset - 10) <= 0.5, `${tag}: field text inset ${round2(hit.tokens.widthTextInset)}`);
      }
    }
    await page.evaluate(([theme, effective]) => {
      if (theme === undefined) delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = theme;
      if (effective === undefined) delete document.documentElement.dataset.themeEffective; else document.documentElement.dataset.themeEffective = effective;
    }, previousTheme);
    await page.click("#btn-doc-col-cancel");
    await page.waitForFunction(() => !document.getElementById("doc-columns-dialog").open);
  }],

  ["수식: the OMML of an opened equation is drawn as MathML with a fraction", async (page) => {
    await page.evaluate(() => {
      const p = document.createElement("p");
      p.append("값 ");
      const span = document.createElement("span");
      span.className = "eo-math";
      span.contentEditable = "false";
      span.dataset.eoOmml = "<m:oMath><m:f><m:num><m:r><m:t>1</m:t></m:r></m:num><m:den><m:r><m:t>x</m:t></m:r></m:den></m:f><m:r><m:t>=</m:t></m:r><m:rad><m:radPr><m:degHide m:val=\"1\"></m:degHide></m:radPr><m:e><m:r><m:t>2</m:t></m:r></m:e></m:rad></m:oMath>";
      span.dataset.eoMathText = "1x=2";
      p.append(span);
      document.getElementById("doc-editor").replaceChildren(p);
    });
    await page.waitForSelector(`${EDITOR} .eo-math math mfrac`);
    const hit = await page.evaluate(() => {
      const math = document.querySelector("#doc-editor .eo-math math");
      const rect = math.getBoundingClientRect();
      return { width: rect.width, height: rect.height, ns: math.namespaceURI, fraction: document.querySelector("#doc-editor mfrac").children.length, sqrt: Boolean(document.querySelector("#doc-editor msqrt")) };
    });
    assert.equal(hit.ns, "http://www.w3.org/1998/Math/MathML");
    assert.ok(hit.width > 10 && hit.height > 10, JSON.stringify(hit));
    assert.deepEqual([hit.fraction, hit.sqrt], [2, true]);
    const run = await page.evaluate(() => window.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(document.getElementById("doc-editor"))[0].runs.at(-1));
    assert.equal(run.text, "1x=2");
    assert.ok(run.math.startsWith("<m:oMath><m:f>"));
  }],

  ["드롭 캡 floats the first letter and 텍스트 상자 takes typing and reaches the payload", async (page) => {
    await page.evaluate(() => {
      const p = document.createElement("p");
      p.textContent = "가나다라마바사 ".repeat(20);
      document.getElementById("doc-editor").replaceChildren(p);
    });
    await page.click(`${EDITOR} p`);
    await page.evaluate(() => document.querySelector('[data-studio-menu-cmd="insert-dropcap-drop"]').click());
    const cap = await page.$eval(`${EDITOR} p[data-eo-dropcap]`, (el) => ({ float: getComputedStyle(el).float, text: el.textContent, size: parseFloat(getComputedStyle(el).fontSize) }));
    assert.deepEqual([cap.float, cap.text], ["left", "가"]);
    assert.ok(cap.size > 30, `the letter is as tall as three lines: ${cap.size}`);
    await page.click(`${EDITOR} p:not([data-eo-dropcap])`);
    await page.evaluate(() => document.querySelector('[data-studio-menu-cmd="insert-textbox"]').click());
    await page.waitForSelector(`${EDITOR} .eo-textbox`);
    await page.keyboard.type("상자 안");
    const box = await page.$eval(`${EDITOR} .eo-textbox`, (el) => ({ float: getComputedStyle(el).float, width: Math.round(el.getBoundingClientRect().width), text: el.textContent }));
    assert.deepEqual([box.float, box.width, box.text], ["left", 225, "상자 안"]);
    const blocks = await page.evaluate(() => window.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(document.getElementById("doc-editor")));
    assert.deepEqual(blocks[0].dropCap, { lines: 3, margin: false });
    const boxes = blocks.flatMap((b) => b.textBoxes ?? []);
    assert.equal(boxes.length, 1);
    assert.equal(boxes[0].paragraphs[0].runs.map((r) => r.text).join(""), "상자 안");
  }],

  ["보기 > 여러 페이지 opens the print preview layout in its two-page arrangement and a second use closes it", async (page) => {
    await page.evaluate(() => document.querySelector('[data-studio-menu-cmd="view-multipage"]').click());
    await page.waitForSelector("#print-preview-pane:not([hidden]) .print-preview-sheet");
    assert.equal(await page.$eval("#print-preview-stage", (el) => el.dataset.arrangement), "spread");
    await page.evaluate(() => document.querySelector('[data-studio-menu-cmd="view-multipage"]').click());
    await page.waitForSelector("#print-preview-pane[hidden]", { state: "attached" });
  }],

  // PD-405: 보기 > 전체 화면 opens the two-page view, asks the engine for the full screen, and a second use closes the view. The
  // engine under test may grant or refuse the full screen; either way the view is open and the status says which.
  ["보기 > 전체 화면 opens the two-page view and the second use closes it again", async (page) => {
    await page.evaluate(() => document.querySelector('[data-studio-menu-cmd="view-fullscreen"]').click());
    await page.waitForSelector("#print-preview-pane:not([hidden]) .print-preview-sheet");
    await page.waitForFunction(() => /전체 화면/.test(document.getElementById("status-command-feedback").textContent));
    const state = await page.evaluate(() => ({ full: Boolean(document.fullscreenElement), said: document.getElementById("status-command-feedback").textContent }));
    assert.equal(state.said, state.full ? "전체 화면" : "전체 화면을 쓸 수 없어 여러 페이지 보기만 열었습니다");
    if (state.full) {
      await page.evaluate(() => document.querySelector('[data-studio-menu-cmd="view-fullscreen"]').click());
      await page.waitForFunction(() => !document.fullscreenElement);
    } else {
      await page.evaluate(() => document.querySelector('[data-studio-menu-cmd="view-multipage"]').click());
    }
    await page.waitForSelector("#print-preview-pane[hidden]", { state: "attached" });
  }],

  // PD-405 / PD-474: in-place equation editor (`#doc-math-inline-panel`) with Alt+=, selectable math field font,
  // sandboxed frame (`math-editor.html`, opaque origin, bundled KaTeX fonts, zero shell CSP violations),
  // equation gallery presets, and Ink Equation dialog.
  ["삽입 > 수식 opens the in-place sandboxed equation field (Alt+=), supports field font, gallery presets, and double-click reopen", async (page) => {
    await page.evaluate(() => {
      window.__violations = [];
      document.addEventListener("securitypolicyviolation", (e) => window.__violations.push(`${e.violatedDirective} ${e.blockedURI}`));
      const p = document.createElement("p");
      p.textContent = "값 ";
      document.getElementById("doc-editor").replaceChildren(p);
    });
    await page.click(`${EDITOR} p`);
    await page.evaluate(() => {
      const p = document.querySelector("#doc-editor p");
      const r = document.createRange();
      r.selectNodeContents(p);
      r.collapse(false);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(r);
      document.dispatchEvent(new Event("selectionchange"));
    });
    await page.keyboard.press("Alt+Equal");
    await page.waitForSelector('#doc-math-inline-panel[data-eo-math-ready="1"]:not([hidden]) iframe#doc-math-frame', { timeout: 30000 });
    const panelBox = await page.$eval("#doc-math-inline-panel", (el) => el.getBoundingClientRect());
    assert.ok(panelBox.top >= 0 && panelBox.bottom <= 700 && panelBox.width >= 300, `in-place equation panel must stay inside viewport: ${JSON.stringify(panelBox)}`);
    const frame = page.frames().find((f) => f.url().includes("math-editor.html"));
    assert.ok(frame, "the equation page is a frame of the page");
    assert.equal(await page.$eval("#doc-math-frame", (el) => el.getAttribute("sandbox")), "allow-scripts");
    await frame.waitForFunction(() => document.querySelector("math-field")?.getValue, null, { timeout: 30000 });
    await frame.waitForFunction(() => {
      const loaded = Array.from(document.fonts).filter((f) => f.status === "loaded").map((f) => f.family);
      return loaded.includes("KaTeX_Main") && loaded.includes("KaTeX_Math");
    }, null, { timeout: 30000 });
    const inFrame = await frame.evaluate(() => {
      const mf = document.querySelector("math-field");
      return {
        opaque: window.origin,
        style: getComputedStyle(mf).display,
        parent: (() => { try { return Boolean(window.parent.document); } catch { return false; } })(),
        fontsFailed: document.body.classList.contains("ML__fonts-did-not-load"),
        hasContent: Boolean(mf.shadowRoot?.querySelector(".ML__content")),
      };
    });
    assert.deepEqual([inFrame.opaque, inFrame.style, inFrame.parent, inFrame.fontsFailed, inFrame.hasContent], ["null", "block", false, false, true], "an opaque origin that cannot reach the shell page, with its style sheet, bundled KaTeX WOFF2 fonts loaded, and rendered shadow DOM");
    await page.selectOption("#doc-math-font", "cambria");
    await frame.waitForFunction(() => document.querySelector("math-field")?.getAttribute("data-eo-math-font") === "cambria", null, { timeout: 5000 });
    await frame.evaluate(() => { document.querySelector("math-field").value = "\\frac{a+1}{2}+\\sqrt[3]{x}"; });
    await frame.waitForFunction(() => (document.querySelector("math-field")?.shadowRoot?.querySelector(".ML__content")?.textContent || "").includes("a+1"), null, { timeout: 10000 });
    await page.click("#btn-doc-math-inline-ok");
    await page.waitForSelector(`${EDITOR} .eo-math[data-eo-math-font="cambria"] math mfrac`);
    const saved = await page.evaluate(() => window.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(document.getElementById("doc-editor"))[0].runs.find((r) => r.math));
    assert.match(saved.math, /^<m:oMath><m:f><m:num>.*<\/m:f><m:r><m:t>\+<\/m:t><\/m:r><m:rad><m:deg>/);
    await page.dblclick(`${EDITOR} .eo-math`);
    await page.waitForSelector("#doc-math-inline-panel:not([hidden])");
    await page.waitForFunction(() => document.getElementById("btn-doc-math-inline-ok").textContent === "적용");
    await page.waitForTimeout(300);
    assert.equal(await frame.evaluate(() => document.querySelector("math-field").value), "\\frac{a+1}{2}+\\sqrt[3]{x}");
    await page.click("#btn-doc-math-inline-cancel");
    await page.waitForSelector("#doc-math-inline-panel[hidden]", { state: "attached" });
    // Equation gallery preset inserts cleanly in place through the visible 수식 dropdown caret (PD-515: one button).
    await page.click('.eo-ribbon-tab[data-ribbon-tab="insert"]');
    const equationCommand = '#eo-ribbon-tab-body .eo-ribbon-btn[aria-label="수식"]';
    await page.waitForSelector(equationCommand, { state: "visible" });
    assert.equal(await page.$('#eo-ribbon-tab-body .eo-ribbon-btn[aria-label="수식 갤러리"]'), null, "the separate gallery button is merged into the equation dropdown");
    await page.click(`${equationCommand} .eo-ribbon-btn-caret`);
    await page.waitForSelector("#doc-math-gallery:not([hidden])");
    assert.equal(await page.getAttribute(equationCommand, "aria-expanded"), "true");
    await page.click('#doc-math-gallery [data-eq-preset="quadratic"]');
    await page.waitForFunction(() => document.querySelectorAll("#doc-editor .eo-math").length === 2);
    assert.equal(await page.getAttribute(equationCommand, "aria-expanded"), "false");
    assert.deepEqual(await page.evaluate(() => window.__violations), [], "the shell page has no policy violation");
  }],

  ["도형 서식 of a text box: the outline and the direction are drawn, and the corner grip sizes the box into the payload", async (page) => {
    await page.evaluate(() => {
      const p = document.createElement("p");
      p.textContent = "가나다라마바사 ".repeat(10);
      document.getElementById("doc-editor").replaceChildren(p);
    });
    await page.click(`${EDITOR} p`);
    await page.evaluate(() => document.querySelector('[data-studio-menu-cmd="insert-textbox"]').click());
    await page.waitForSelector(`${EDITOR} .eo-textbox`);
    await page.keyboard.type("상자");
    await page.evaluate(() => document.querySelector('[data-studio-menu-cmd="format-textbox"]').click());
    await page.waitForSelector("#slide-fmt-dialog[open]");
    const sections = await page.evaluate(() => Object.fromEntries(["fill", "line", "dir", "shadow", "rot"].map((k) => [k, getComputedStyle(document.getElementById(`slide-fmt-${k}-section`)).display !== "none"])));
    assert.deepEqual(sections, { fill: true, line: true, dir: true, shadow: false, rot: false });
    await page.selectOption("#slide-fmt-line-mode", "dash");
    await page.fill("#slide-fmt-line-w", "2");
    await page.click("#slide-fmt-tab-size");
    assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById("slide-fmt-dir-section")).display !== "none"), true, "text direction is in the size tab");
    await page.selectOption("#slide-fmt-dir", "rotate90");
    await page.click("#btn-slide-fmt-ok");
    await page.waitForFunction(() => !document.getElementById("slide-fmt-dialog").open);
    const look = await page.$eval(`${EDITOR} .eo-textbox`, (el) => ({ style: getComputedStyle(el).borderTopStyle, width: getComputedStyle(el).borderTopWidth, mode: getComputedStyle(el).writingMode }));
    assert.deepEqual(look, { style: "dashed", width: "3px", mode: "vertical-rl" });
    // The grip of the browser sits at the end corner of the box's own writing mode: bottom left for text turned 90 degrees.
    const box = await page.$eval(`${EDITOR} .eo-textbox`, (el) => { const r = el.getBoundingClientRect(); return { left: r.left, bottom: r.bottom }; });
    await page.mouse.move(box.left + 4, box.bottom - 4);
    await page.mouse.down();
    await page.mouse.move(box.left - 80, box.bottom + 30, { steps: 6 });
    await page.mouse.up();
    const grown = await page.evaluate(() => window.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(document.getElementById("doc-editor")).flatMap((b) => b.textBoxes ?? [])[0]);
    assert.ok(grown.widthEmu > 225 * 9525 + 40 * 9525, `the width follows the grip: ${grown.widthEmu / 9525}px`);
    assert.deepEqual([grown.outlineDash, grown.direction, grown.border], ["dashed", "rotate90", true]);
  }],

  // The Pages window (PD-399): the menus stand in the reference app's order on the real layout, and 하이라이트 and 대문자 act on the
  // real selection through the menu items the page shows.
  ["the Pages window lays its menus out in the reference order and its 하이라이트 and 대문자 items format the selection", async (page) => {
    await typeFirstParagraph(page, "가나다");
    await page.evaluate(() => {
      document.getElementById("doc-editor").dataset.eoDocFlavor = "pages";
      window.__CONSORSOFFICE_ACTIVATE_MODULE__("DOC");
    });
    const menus = await page.$$eval(".studio-menubar > .menu-item", (items) =>
      items
        .filter((el) => !el.hidden)
        .map((el, idx) => ({
          title: el.querySelector(".menu-title").textContent,
          order: Number.parseInt(getComputedStyle(el).order || "0", 10) || 0,
          idx,
        }))
        .sort((a, b) => a.order - b.order || a.idx - b.idx));
    assert.deepEqual(menus.map((m) => m.title), ["파일", "편집", "삽입", "서식", "정렬", "보기", "도구", "도움말"]);
    const tabs = await page.$$eval("#eo-ribbon-tabs .eo-ribbon-tab", (items) =>
      items.filter((el) => el.offsetParent !== null).map((el) => ({ title: el.textContent.trim(), left: el.getBoundingClientRect().left })));
    assert.deepEqual(tabs.map((t) => t.title), ["파일", "홈", "삽입", "디자인", "레이아웃", "참조", "검토", "보기", "펜", "AI 도구"]);
    assert.ok(tabs.every((t, i) => i === 0 || t.left > tabs[i - 1].left), "ribbon tabs left to right in that order");
    await page.evaluate(() => getSelection().selectAllChildren(document.querySelector("#doc-editor p")));
    await page.evaluate(() => document.querySelector('.md-item[data-kinds="PAGES"][data-studio-menu-cmd="home-highlight"]').click());
    const runsOf = () => page.evaluate(() => window.__CONSORSOFFICE_SAVE_PAYLOAD__.collectDocBlocks(document.getElementById("doc-editor"))[0].runs);
    assert.ok((await runsOf()).some((r) => r.highlight), "하이라이트");
    await page.evaluate(() => getSelection().selectAllChildren(document.querySelector("#doc-editor p")));
    await page.evaluate(() => document.querySelector('.md-item[data-studio-menu-cmd="text-case-small"]').click());
    assert.ok((await runsOf()).every((r) => (r.textFx & 2) !== 0), "작은 대문자");

    // PD-533: real clicks on Pages ribbon hidden-proxy buttons, Review markup combo, and reading mode
    await page.click('.eo-ribbon-tab[data-ribbon-tab="layout"]');
    const beforePage = await page.evaluate(() => document.getElementById("doc-editor").dataset.eoPage || "");
    await page.click('#eo-ribbon-tab-body .eo-ribbon-btn[data-eo-ribbon-target*="layout-margins"]');
    await page.waitForFunction((prev) => (document.getElementById("doc-editor").dataset.eoPage || "") !== prev, beforePage, { timeout: 5000 });
    await page.click('#eo-ribbon-tab-body .eo-ribbon-btn[data-eo-ribbon-target*="layout-columns"]');
    await page.waitForFunction(() => Number(document.getElementById("doc-editor").style.columnCount || "1") >= 2, null, { timeout: 5000 });

    await page.click('.eo-ribbon-tab[data-ribbon-tab="insert"]');
    await page.click('#eo-ribbon-tab-body .eo-ribbon-btn[data-eo-ribbon-target*="mod-symbol"]');
    await page.waitForFunction(() => Boolean(document.getElementById("symbol-picker-dialog")?.open), null, { timeout: 5000 });
    await page.evaluate(() => document.getElementById("symbol-picker-dialog")?.close?.());

    await page.click('.eo-ribbon-tab[data-ribbon-tab="review"]');
    await page.waitForSelector("#doc-ribbon-markup-mode");
    await page.selectOption("#doc-ribbon-markup-mode", "all");
    assert.equal(await page.evaluate(() => document.getElementById("doc-editor").dataset.eoMarkupMode), "all", "Pages review markup combo applies doc-markup-all");
    await page.click('#eo-ribbon-tab-body .eo-ribbon-btn[data-eo-ribbon-target*="comment-show"]');
    assert.equal(await page.evaluate(() => !document.querySelector('#eo-ribbon-tab-body .eo-ribbon-btn[data-eo-ribbon-target*="comment-show"]').disabled), true, "Pages comment-show ribbon button stays enabled");

    await page.click('.eo-ribbon-tab[data-ribbon-tab="view"]');
    await page.click('#eo-ribbon-tab-body .eo-ribbon-btn[data-eo-ribbon-target*="view-reading"]');
    await page.waitForFunction(() => Boolean(document.getElementById("app").dataset.docReading), null, { timeout: 5000 });
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.getElementById("app").dataset.docReading, null, { timeout: 5000 });
  }],

  ["watermark stays clipped inside each page sheet, margin line numbers align in the gutter, and hyphenation enables CSS hyphens", async (page) => {
    await page.evaluate(() => {
      const ed = document.getElementById("doc-editor");
      ed.innerHTML = "<p>첫 번째 문단</p><p>두 번째 문단</p><p>세 번째 문단</p>";
      document.querySelector('[data-studio-menu-cmd="layout-watermark"]').click();
      document.getElementById("doc-wm-text").value = "CONFIDENTIAL DO NOT DISTRIBUTE";
      document.getElementById("btn-doc-wm-ok").click();
      document.querySelector('[data-studio-menu-cmd="layout-linenumbers"]').click();
      document.getElementById("doc-ln-on").checked = true;
      document.getElementById("btn-doc-ln-ok").click();
      document.querySelector('[data-studio-menu-cmd="layout-hyphen-auto"]').click();
      window.__CONSORSOFFICE_DOC_PAGES__?.refresh?.();
    });
    await page.waitForSelector(".doc-page-sheet .eo-page-watermark .eo-page-watermark-text");
    await page.waitForSelector(".doc-page-sheet .eo-page-linenums .eo-line-num");
    const box = await page.evaluate(() => {
      const ed = document.getElementById("doc-editor");
      const sheet = document.querySelector(".doc-page-sheet");
      const wm = sheet.querySelector(".eo-page-watermark");
      const firstP = ed.querySelector("p");
      const nums = [...sheet.querySelectorAll(".eo-line-num")].map((n) => ({ text: n.textContent, right: n.getBoundingClientRect().right }));
      const sr = sheet.getBoundingClientRect();
      const wr = wm.getBoundingClientRect();
      return {
        wmContained: wr.left >= sr.left - 1 && wr.right <= sr.right + 1 && wr.top >= sr.top - 1 && wr.bottom <= sr.bottom + 1,
        wmOverflow: getComputedStyle(wm).overflow,
        hyphens: getComputedStyle(ed).webkitHyphens || getComputedStyle(ed).hyphens,
        pLeft: firstP.getBoundingClientRect().left,
        nums,
      };
    });
    assert.equal(box.wmContained, true, "watermark wrapper must stay strictly inside the page sheet");
    assert.equal(box.wmOverflow, "hidden");
    assert.equal(box.hyphens, "auto");
    assert.ok(box.nums.length >= 3, `expected at least 3 margin line numbers, got ${box.nums.length}`);
    assert.ok(box.nums.every((n) => n.right < box.pLeft), "line numbers must sit to the left of body text");
  }],

  ["the page color fills every page sheet and the page border is a box inside it, from the page edge and from the text", async (page) => {
    await page.evaluate(() => {
      document.getElementById("doc-editor").innerHTML = "<p>첫 번째 문단</p><p>두 번째 문단</p>";
      const meta = { pageColor: "FFF2CC", pageBorder: { top: { style: "double", eighths: 12, color: "1F4E79", space: 12 }, right: { style: "double", eighths: 12, color: "1F4E79", space: 12 }, bottom: { style: "double", eighths: 12, color: "1F4E79", space: 12 }, left: { style: "double", eighths: 12, color: "1F4E79", space: 12 }, fromText: false, effect: "shadow" } };
      document.getElementById("doc-editor").dataset.eoWordMeta = JSON.stringify(meta);
      window.__CONSORSOFFICE_DOC_PAGE_LOOK__.syncColor(document.getElementById("doc-editor"));
      window.__CONSORSOFFICE_DOC_PAGES__?.refresh?.();
    });
    await page.waitForSelector(".doc-page-sheet .eo-page-border");
    const look = () => page.evaluate(() => {
      const sheet = document.querySelector(".doc-page-sheet");
      const box = sheet.querySelector(".eo-page-border");
      const sr = sheet.getBoundingClientRect();
      const br = box.getBoundingClientRect();
      const pr = document.querySelector("#doc-editor p").getBoundingClientRect();
      return {
        color: getComputedStyle(sheet).backgroundColor,
        top: getComputedStyle(box).borderTopStyle,
        shadow: getComputedStyle(box).boxShadow !== "none",
        gapLeft: br.left - sr.left,
        gapTop: br.top - sr.top,
        inside: br.left >= sr.left && br.right <= sr.right && br.top >= sr.top && br.bottom <= sr.bottom,
        aroundText: br.left < pr.left && br.top < pr.top,
      };
    });
    const fromPage = await look();
    assert.equal(fromPage.color, "rgb(255, 242, 204)");
    assert.equal(fromPage.top, "double");
    assert.equal(fromPage.shadow, true);
    assert.ok(Math.abs(fromPage.gapLeft - 16) <= 1 && Math.abs(fromPage.gapTop - 16) <= 1, `12 pt (16 px) from the page edge: ${fromPage.gapLeft}, ${fromPage.gapTop}`);
    assert.equal(fromPage.inside && fromPage.aroundText, true);
    await page.evaluate(() => {
      const ed = document.getElementById("doc-editor");
      const meta = JSON.parse(ed.dataset.eoWordMeta);
      meta.pageBorder.fromText = true;
      meta.pageBorder.effect = "none";
      ed.dataset.eoWordMeta = JSON.stringify(meta);
      window.__CONSORSOFFICE_DOC_PAGES__?.refresh?.();
    });
    await page.waitForFunction(() => getComputedStyle(document.querySelector(".doc-page-sheet .eo-page-border")).boxShadow === "none");
    const fromText = await look();
    assert.ok(fromText.gapLeft > fromPage.gapLeft, "measured from the text the box is further in than 12 pt from the edge");
    assert.equal(fromText.aroundText, true, "and still around the text");
  }],

  ["the paste options read the clipboard through the real parser: 서식 병합 drops the color and size, 선택하여 붙여넣기 lists the formats", async (page) => {
    await page.evaluate(() => {
      document.getElementById("doc-editor").innerHTML = "<p>앞뒤</p>";
      const html = '<p style="color:#ff0000;font-size:24pt"><b>굵게</b> <span style="color:#00ff00">초록</span></p><script>window.__eoPwned = 1</script><img src="https://evil.example/a.png" onerror="window.__eoPwned = 2">';
      const blobs = { "text/html": new Blob([html], { type: "text/html" }), "text/plain": new Blob(["굵게 초록"], { type: "text/plain" }) };
      const item = { types: Object.keys(blobs), getType: async (type) => blobs[type] };
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: { read: async () => [item], readText: async () => "굵게 초록" } });
    });
    await page.click(`${EDITOR} p`);
    await page.evaluate(() => {
      const p = document.querySelector("#doc-editor p");
      const range = document.createRange();
      range.selectNodeContents(p);
      range.collapse(false);
      const sel = getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
    });
    await page.evaluate(() => document.querySelector('[data-studio-menu-cmd="paste-merge"]').click());
    await page.waitForFunction(() => document.querySelector("#doc-editor").textContent.includes("굵게"));
    const merged = await page.$eval(EDITOR, (el) => ({ text: el.textContent, bold: Boolean(el.querySelector('[data-eo-bold="true"]')), colored: Boolean(el.querySelector("[data-eo-color], [data-eo-size]")), img: el.querySelectorAll("img, script").length, pwned: window.__eoPwned ?? 0 }));
    assert.deepEqual(merged, { text: "앞뒤굵게 초록", bold: true, colored: false, img: 0, pwned: 0 });
    await page.evaluate(() => document.querySelector('[data-studio-menu-cmd="paste-special"]').click());
    await page.waitForSelector("#doc-paste-special-dialog[open]");
    assert.deepEqual(await page.$$eval("#doc-ps-format option", (o) => o.map((x) => x.textContent)), ["HTML 형식", "서식 없는 텍스트", "그림"], "HTML text can also be drawn as a picture (PD-591)");
    await page.evaluate(() => document.querySelector("#doc-paste-special-dialog [data-dialog-close]").click());
  }],

  ["다음 각주 and 메모 표시 move the real caret, and 텍스트 추가 makes the paragraph a heading", async (page) => {
    await page.evaluate(() => {
      const ed = document.getElementById("doc-editor");
      ed.innerHTML = "<p>첫 문단</p><p>둘째 문단</p>";
      const api = window.__CONSORSOFFICE_DOC_NOTES_API__;
      const [p1, p2] = ed.querySelectorAll("p");
      const at = (p) => { const r = document.createRange(); r.setStart(p.firstChild, 2); r.collapse(true); getSelection().removeAllRanges(); getSelection().addRange(r); };
      at(p2);
      api.insertNote("footnote", "둘째 각주");
      at(p1);
      api.insertNote("footnote", "첫째 각주");
      const r = document.createRange();
      r.setStart(p1, 0);
      r.collapse(true);
      getSelection().removeAllRanges();
      getSelection().addRange(r);
    });
    const where = () => page.evaluate(() => {
      const sel = getSelection();
      const node = sel.anchorNode;
      const el = node?.nodeType === 1 ? node : node?.parentElement;
      return { inNote: Boolean(el?.closest(".eo-doc-note-body")), prev: node?.nodeType === 1 ? node.childNodes[sel.anchorOffset - 1]?.textContent ?? "" : "" };
    });
    const run = (cmd) => page.evaluate((c) => document.querySelector(`[data-studio-menu-cmd="${c}"]`).click(), cmd);
    await run("note-next-footnote");
    assert.equal((await where()).prev, "1)", "just after the first reference");
    await run("note-next-footnote");
    assert.equal((await where()).prev, "2)");
    await run("note-prev-footnote");
    assert.equal((await where()).prev, "1)");
    await run("note-show");
    assert.equal((await where()).inNote, true, "메모 표시 goes to the text of the note");
    await run("note-show");
    assert.equal((await where()).inNote, false, "and back");
    await page.evaluate(() => { const r = document.createRange(); const t = document.querySelector("#doc-editor p").firstChild; r.setStart(t, 1); r.collapse(true); getSelection().removeAllRanges(); getSelection().addRange(r); });
    await run("toc-add-level-2");
    assert.equal(await page.$eval(`${EDITOR} > :first-child`, (el) => el.tagName), "H2");
    await run("toc-add-level-0");
    assert.equal(await page.$eval(`${EDITOR} > :first-child`, (el) => el.tagName), "P");
  }],

  // PD-542: blocked external linked image placeholder renders 1:1 SVG without overflow, is skipped by Find & Replace,
  // and handles Backspace/Delete when focused without triggering WebKit history-back navigation.
  ["외부 연결 그림 차단 틀은 Backspace 삭제·Undo·찾기 제외와 좁은 폭 줄바꿈을 유지한다", async (page) => {
    let navigated = false;
    page.on("framenavigated", () => { navigated = true; });
    const layout = await page.evaluate(() => {
      const host = window.__CONSORSOFFICE_HOST_ENV__ || window;
      const openDoc = host.__CONSORSOFFICE_FILE_OPEN_DOC__;
      const utils = host.__CONSORSOFFICE_SHEET_UTILS__;
      const ed = document.getElementById("doc-editor");
      const specs = openDoc.buildEditorNodes([
        { type: "paragraph", runs: [{ text: "본문 그림 문단입니다." }] },
        {
          type: "externalImage",
          blocked: true,
          target: "https://tracker.invalid/logo.png?token=secret",
          alt: "회사 로고",
          widthEmu: 2857500,
          heightEmu: 1143000,
        },
        {
          type: "externalImage",
          blocked: true,
          target: "https://very-long-subdomain.tracker-example.invalid/path/img.png",
          alt: "초장문대체텍스트띄어쓰기없음ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890",
          widthEmu: 9525,
          heightEmu: 9525,
          wrap: "square",
        },
        { type: "paragraph", runs: [{ text: "아래 문단입니다." }] },
      ]);
      utils.restoreDomChildren(ed, specs, document);
      return [...ed.querySelectorAll("figure.eo-blocked-external-image")].map((f) => ({
        overflowX: f.scrollWidth > f.clientWidth + 1,
        svgPaths: [...f.querySelectorAll("svg.eo-icon path")].map((p) => p.getAttribute("d") || ""),
      }));
    });
    assert.equal(layout.length, 2);
    assert.equal(layout[0].overflowX, false, "normal placeholder must not overflow horizontally");
    assert.equal(layout[1].overflowX, false, "narrow 180px placeholder with long alt text must not overflow horizontally");
    assert.equal(layout[0].svgPaths.length, 2);

    // Find must skip blocked image placeholder UI text.
    const findTotal = await page.evaluate(() => {
      const host = window.__CONSORSOFFICE_HOST_ENV__ || window;
      const { buildMatcher, createFindIndex } = host.__CONSORSOFFICE_FIND_CORE__;
      const src = host.__CONSORSOFFICE_CREATE_DOC_FIND_SOURCE__({
        root: document.getElementById("doc-editor"),
        document,
        env: window,
        withUndo: (fn) => fn(),
      });
      const idx = createFindIndex();
      src.sync(idx);
      return idx.search(buildMatcher({ query: "그림", matchCase: false })).total;
    });
    assert.equal(findTotal, 1, "Find must match only body prose, not blocked external image chrome");

    // Read-only protection: clicking + Backspace must neither delete nor navigate away.
    await page.evaluate(() => { document.getElementById("doc-editor").dataset.eoProtection = "readOnly"; });
    await page.locator(`${EDITOR} figure.eo-blocked-external-image`).first().click();
    await page.keyboard.press("Backspace");
    assert.equal(navigated, false, "Backspace on focused blocked image in read-only doc must never trigger navigation");
    assert.equal(await page.locator(`${EDITOR} figure.eo-blocked-external-image`).count(), 2);

    // Editable: Backspace deletes the focused placeholder in 1 undo step, and Undo restores it with hydrated 1:1 SVG.
    await page.evaluate(() => { delete document.getElementById("doc-editor").dataset.eoProtection; });
    await page.locator(`${EDITOR} figure.eo-blocked-external-image`).first().click();
    await page.keyboard.press("Backspace");
    assert.equal(navigated, false, "Backspace delete on focused blocked image must never trigger navigation");
    assert.equal(await page.locator(`${EDITOR} figure.eo-blocked-external-image`).count(), 1);
    await page.evaluate(() => document.querySelector('[data-studio-menu-cmd="studio-undo"]')?.click());
    await page.waitForFunction(() => document.querySelectorAll("#doc-editor figure.eo-blocked-external-image").length === 2);
    const restoredPathCount = await page.evaluate(() => document.querySelector("#doc-editor figure.eo-blocked-external-image")?.querySelectorAll("svg.eo-icon path").length || 0);
    assert.equal(restoredPathCount, 2, "Undo must restore hydrated 2-layer SVG icon on blocked external image");

    // Delete again and press a second consecutive Backspace: focus stays inside editor and never navigates away.
    await page.locator(`${EDITOR} figure.eo-blocked-external-image`).first().click();
    await page.keyboard.press("Backspace");
    assert.equal(await page.locator(`${EDITOR} figure.eo-blocked-external-image`).count(), 1);
    await page.keyboard.press("Backspace");
    assert.equal(navigated, false, "consecutive Backspace after deletion must stay in editor without navigating");
  }],

  // PD-571: the Pages window's own official shortcut and menu words in a real WebKit.
  ["공식 UX Pages: 찾기 및 대치 ⌥⌘F·눈금자 보기 메뉴/네이티브·문맥 메뉴 용어", async (page) => {
    const errors = [];
    page.on("pageerror", (e) => errors.push(e?.message ?? String(e)));
    await page.waitForSelector(EDITOR);
    await page.evaluate(() => {
      document.getElementById("doc-editor").dataset.eoDocFlavor = "pages";
      window.__CONSORSOFFICE_ACTIVATE_MODULE__("DOC");
    });
    await page.waitForFunction(() => document.getElementById("app")?.dataset.docFlavor === "pages");
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    const labels = await page.evaluate(() => {
      const item = (cmd) => [...document.querySelectorAll(`.md-item[data-kinds~="PAGES"][data-studio-menu-cmd="${cmd}"]`)][0];
      const replace = item("replace");
      const ruler = item("doc-ruler");
      const platform = String(navigator.userAgentData?.platform || navigator.platform || "");
      return {
        mac: /mac|iphone|ipad/i.test(platform),
        replace: replace?.querySelector(".md-shortcut")?.textContent?.trim(),
        ruler: ruler?.querySelector(".md-shortcut")?.textContent?.trim(),
        checked: ruler?.getAttribute("aria-checked"),
        replaceHidden: Boolean(replace?.hidden || replace?.closest("[hidden]")),
        rulerHidden: Boolean(ruler?.hidden || ruler?.closest("[hidden]")),
      };
    });
    assert.equal(labels.replace, labels.mac ? "⌥⌘F" : "Ctrl+Alt+F");
    assert.equal(labels.ruler, labels.mac ? "⌘R" : "Ctrl+R");
    assert.equal(labels.replaceHidden, false);
    assert.equal(labels.rulerHidden, false);
    assert.equal(labels.checked, "false");

    await page.evaluate(() => window.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "f", code: "KeyF", metaKey: true, altKey: true })));
    await page.waitForFunction(() => document.getElementById("find-dialog")?.open === true);
    assert.equal(await page.locator("#find-dialog-title").textContent(), "찾기 및 바꾸기");
    assert.equal(await page.locator("#find-replace-row").isVisible(), true);
    await page.evaluate(() => document.getElementById("find-dialog").close());

    await page.evaluate(() => [...document.querySelectorAll('.md-item[data-kinds~="PAGES"][data-studio-menu-cmd="doc-ruler"]')][0].click());
    await page.waitForFunction(() => !document.getElementById("app").dataset.docRuler);
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('.md-item[data-kinds~="PAGES"][data-studio-menu-cmd="doc-ruler"]')][0].getAttribute("aria-checked")), "true");
    await page.evaluate(() => window.__CONSORSOFFICE_NATIVE_MENU__("view:pages-ruler"));
    await page.waitForFunction(() => document.getElementById("app").dataset.docRuler === "hidden");
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('.md-item[data-kinds~="PAGES"][data-studio-menu-cmd="doc-ruler"]')][0].getAttribute("aria-checked")), "false");

    await page.evaluate(() => {
      const p = document.querySelector("#doc-editor p") || document.getElementById("doc-editor");
      p.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 120, clientY: 140 }));
    });
    await page.waitForSelector("#doc-context-menu:not([hidden])");
    const menuLabels = await page.$$eval("#doc-context-menu > .md-item > .md-label, #doc-context-menu > .md-sub > .md-label", (els) => els.map((el) => el.textContent.trim()));
    assert.ok(menuLabels.includes("글꼴…"), `Pages context menu uses 글꼴… (PD-1097): ${JSON.stringify(menuLabels)}`);
    assert.equal(menuLabels.includes("서체 윈도우…"), false);
    assert.deepEqual(errors, [], `pageerror: ${errors.join("; ")}`);
  }],
];
