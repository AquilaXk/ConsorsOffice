import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { REPO } from "./support.mjs";
import {
  HWP_ALIGN_TOLERANCE_PX,
  HWP_LABEL_GAP_TOLERANCE_PX,
  analyzeHwpDialogAlignment,
  collectHwpDialogAlignment,
} from "./hwp-object-props-align.mjs";
import { readTokenMap, tokenPx } from "../design-tokens.mjs";

// HWP object-property dialogs in a real WebKit (PD-1206): every visible label keeps its control on the
// same line at the shared label-control gap and centre, and boxes stacked in the same label column share
// one start x. This catches a "모두" stepper wrapping to the left of its label and a stray row column.

const READY_MS = 40000;
const ALIGN_TOKENS = (() => {
  const map = readTokenMap(fs.readFileSync(path.join(REPO, "crates/consorsoffice-app/ui/tokens.css"), "utf8"));
  return {
    labelGap: tokenPx(map, "--label-control-gap"),
    tolerance: HWP_ALIGN_TOLERANCE_PX,
    gapTolerance: HWP_LABEL_GAP_TOLERANCE_PX,
  };
})();

async function connectedEditor(page) {
  await page.waitForSelector("#hwp-frame");
  await page.waitForFunction(() => document.querySelector(".hwp-host-status")?.hidden === true, undefined, { timeout: READY_MS });
  const frame = page.frames().find((f) => f.url().includes("hwp-studio"));
  if (!frame) throw new Error("hwp-studio frame not found");
  await frame.locator("canvas.document-page-canvas").first().waitFor({ timeout: READY_MS });
  return frame;
}

const fire = (page, id) => page.evaluate((cmd) => window.__eoCall("automation.execute", { id: cmd, allowDialog: true }).catch(() => {}), id);

async function closeDialogs(page, frame) {
  await frame.evaluate(() => {
    for (const ov of document.querySelectorAll(".modal-overlay, .dialog-overlay, dialog[open], .find-dialog")) {
      const close = ov.querySelector(".dialog-close, .dialog-btn:not(.dialog-btn-primary)");
      if (close) close.click();
    }
  });
  await page.waitForTimeout(100);
}

async function loadFixtureAndSelect(page, frame, fixtureRel, type, occurrence = 0) {
  const fixture = path.join(REPO, fixtureRel);
  const bytes = Array.from(fs.readFileSync(fixture));
  await page.evaluate(async ([data, name]) => {
    await window.__eoCall("loadFile", { data: new Uint8Array(data), fileName: name, skipUnsavedGuard: true });
  }, [bytes, path.basename(fixture)]);
  await page.waitForTimeout(700);
  await frame.locator("canvas.document-page-canvas").first().waitFor({ timeout: 20000 });
  await frame.waitForFunction(([wanted, occ]) => {
    const wasm = window.rhwpStudio?.automation?.options?.dispatcher?.services?.wasm;
    if (!wasm?.sessionId) return false;
    for (let p = 0; p < Math.max(1, wasm.pageCount); p += 1) {
      if ((wasm.getPageControlLayout(p)?.controls ?? []).filter((c) => c.type === wanted).length > occ) return true;
    }
    return false;
  }, [type, occurrence], { timeout: 15000 });
  const info = await frame.evaluate(([wanted, occ]) => {
    const wasm = window.rhwpStudio.automation.options.dispatcher.services.wasm;
    for (let p = 0; p < Math.max(1, wasm.pageCount); p += 1) {
      const item = (wasm.getPageControlLayout(p)?.controls ?? []).filter((c) => c.type === wanted)[occ];
      if (!item) continue;
      const pageInfo = wasm.getPageInfo(p);
      return { pageIndex: p, x: item.x, y: item.y, w: item.w, h: item.h, pageWidth: pageInfo.width, pageHeight: pageInfo.height };
    }
    return null;
  }, [type, occurrence]);
  if (!info) throw new Error(`HWP ${type} control not found`);
  let canvas = frame.locator(`canvas.document-page-canvas[data-rhwp-page="${info.pageIndex}"]`);
  if (!(await canvas.count())) canvas = frame.locator(".document-page-canvas").nth(info.pageIndex);
  const box = await canvas.boundingBox();
  if (!box) throw new Error(`HWP page ${info.pageIndex} canvas not visible`);
  await page.mouse.click(box.x + (info.x + info.w / 2) * (box.width / info.pageWidth), box.y + (info.y + info.h / 2) * (box.height / info.pageHeight));
  await page.waitForTimeout(320);
}

async function measureTabs(page, frame, { dialogSelector, tabs, label }) {
  const measured = [];
  for (const tab of tabs) {
    const button = frame.locator(`${dialogSelector} .dialog-tab[data-tab="${tab}"]`);
    if (!(await button.count())) continue;
    await button.click();
    await page.waitForTimeout(120);
    const measurement = await frame.evaluate(collectHwpDialogAlignment, [dialogSelector]);
    assert.ok(measurement, `${label} ${tab}: ${dialogSelector} is visible and measurable`);
    assert.ok(measurement.pairs.length > 0, `${label} ${tab}: labels and controls were measured`);
    const result = analyzeHwpDialogAlignment(measurement, ALIGN_TOKENS);
    measured.push({ tab, stats: result.stats, violations: result.violations });
  }
  return measured;
}

function assertAligned(label, measured) {
  const failures = measured.flatMap((entry) => entry.violations);
  assert.deepEqual(failures, [], `${label} alignment violations:\n${failures.map((v) => v.message).join("\n")}`);
  for (const entry of measured) {
    assert.ok(entry.stats.maxStartSpread <= ALIGN_TOKENS.tolerance, `${label} ${entry.tab}: box start spread ${entry.stats.maxStartSpread}px must be 0`);
    assert.ok(entry.stats.maxGapDelta <= ALIGN_TOKENS.gapTolerance, `${label} ${entry.tab}: label gap delta ${entry.stats.maxGapDelta}px`);
    assert.ok(entry.stats.maxCenterDelta <= ALIGN_TOKENS.tolerance, `${label} ${entry.tab}: label centre delta ${entry.stats.maxCenterDelta}px`);
  }
}

export const hwpObjectPropsAlignSteps = [
  ["object property dialogs keep every label and box on the shared column start line (picture, shape, equation)", async (page) => {
    const frame = await connectedEditor(page);
    const summary = [];

    await closeDialogs(page, frame);
    await loadFixtureAndSelect(page, frame, "fixtures/real-corpus/hwp/hwp-015.hwp", "image");
    await fire(page, "insert:picture-props");
    await frame.waitForSelector(".pp-dialog", { timeout: 8000 });
    await page.waitForTimeout(200);
    const picture = await measureTabs(page, frame, {
      dialogSelector: ".pp-dialog",
      tabs: ["basic", "margin", "line", "picture", "shadow", "reflection", "glow", "softEdge"],
      label: "그림 속성",
    });
    assertAligned("그림 속성", picture);
    summary.push(...picture.map((entry) => ({ dialog: "picture", ...entry })));

    // The guard itself must reject a box that leaves the shared column line, and a label split from its control.
    const marginTab = frame.locator('.pp-dialog .dialog-tab[data-tab="margin"]');
    await marginTab.click();
    await page.waitForTimeout(120);
    const checkMutation = async (properties, rule) => {
      const applied = await frame.evaluate(([entries]) => {
        const row = document.querySelector(".pp-dialog .pp-sync-row");
        if (!row) return null;
        const computedRows = {};
        for (const [prop, val] of entries) {
          row.style[prop] = val;
          computedRows[prop] = getComputedStyle(row)[prop];
        }
        return { ...computedRows, width: getComputedStyle(row).width };
      }, [properties]);
      const mutated = analyzeHwpDialogAlignment(await frame.evaluate(collectHwpDialogAlignment, [".pp-dialog"]), ALIGN_TOKENS);
      await frame.evaluate(([entries]) => {
        const row = document.querySelector(".pp-dialog .pp-sync-row");
        if (row) for (const [prop] of entries) row.style[prop] = "";
      }, [properties]);
      const label = properties.map(([prop, val]) => `${prop}=${val}`).join(", ");
      assert.ok(mutated.violations.some((v) => v.rule === rule), `guard rejects ${rule} after ${label} (${JSON.stringify(applied)}): ${JSON.stringify(mutated.violations)}`);
    };
    await checkMutation([["flexWrap", "wrap"], ["width", "40px"]], "wrapped-control");
    await checkMutation([["paddingLeft", "9px"]], "start-line");
    const restored = analyzeHwpDialogAlignment(await frame.evaluate(collectHwpDialogAlignment, [".pp-dialog"]), ALIGN_TOKENS);
    assert.deepEqual(restored.violations, [], "margin tab is clean after the guard mutation check");

    await closeDialogs(page, frame);
    await loadFixtureAndSelect(page, frame, "fixtures/real-corpus/hwp/hwp-018.hwp", "shape");
    await fire(page, "format:object-properties");
    await frame.waitForSelector(".pp-dialog", { timeout: 8000 });
    await page.waitForTimeout(200);
    const shape = await measureTabs(page, frame, {
      dialogSelector: ".pp-dialog",
      tabs: ["basic", "margin", "line", "fill", "textbox", "shadow"],
      label: "도형 속성",
    });
    assertAligned("도형 속성", shape);
    summary.push(...shape.map((entry) => ({ dialog: "shape", ...entry })));

    await closeDialogs(page, frame);
    await loadFixtureAndSelect(page, frame, "fixtures/real-corpus/hwp/hwp-017.hwp", "equation");
    await fire(page, "format:object-properties");
    await frame.waitForSelector(".eq-props-dialog", { timeout: 8000 });
    await page.waitForTimeout(200);
    const equation = await measureTabs(page, frame, {
      dialogSelector: ".eq-props-dialog",
      tabs: ["basic", "margin", "equation"],
      label: "수식 속성",
    });
    assertAligned("수식 속성", equation);
    summary.push(...equation.map((entry) => ({ dialog: "equation", ...entry })));

    assert.ok(summary.length >= 15, `every object property tab was measured (${summary.length})`);
  }],

  ["table object property dialogs keep every label and box on the shared column start line", async (page) => {
    const frame = await connectedEditor(page);
    await page.evaluate(() => window.__eoCall("createBlankDocument", { skipUnsavedGuard: true }));
    await fire(page, "table:create");
    await frame.waitForSelector(".modal-overlay .dialog-wrap .dialog-btn-primary", { timeout: 8000 });
    await frame.locator(".modal-overlay .dialog-wrap .dialog-btn-primary").last().click();
    await page.waitForTimeout(400);

    const pressEscape = async () => {
      await frame.evaluate(() => {
        const ih = window.rhwpStudio.automation.options.dispatcher.services.getInputHandler();
        ih.handleDocumentNavigationKey(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      });
      await page.waitForTimeout(180);
    };
    await pressEscape();
    let context = await page.evaluate(() => window.__eoCall("automation.context", {}));
    if (!context?.inTable && !context?.inTableObjectSelection) {
      const info = await frame.evaluate(() => {
        const wasm = window.rhwpStudio.automation.options.dispatcher.services.wasm;
        for (let p = 0; p < Math.max(1, wasm.pageCount); p += 1) {
          const item = (wasm.getPageControlLayout(p)?.controls ?? []).find((c) => c.type === "table");
          if (!item) continue;
          const pageInfo = wasm.getPageInfo(p);
          return { pageIndex: p, x: item.x, y: item.y, w: item.w, h: item.h, pageWidth: pageInfo.width, pageHeight: pageInfo.height };
        }
        return null;
      });
      if (info) {
        const canvas = frame.locator(".document-page-canvas").nth(info.pageIndex);
        const box = await canvas.boundingBox();
        await page.mouse.click(box.x + (info.x + info.w / 2) * (box.width / info.pageWidth), box.y + (info.y + info.h / 2) * (box.height / info.pageHeight));
        await page.waitForTimeout(250);
        context = await page.evaluate(() => window.__eoCall("automation.context", {}));
        if (!context?.inTableObjectSelection) await pressEscape();
      }
    }
    assert.equal(context?.inTableObjectSelection, true, "table object selection is active");
    await fire(page, "format:object-properties");
    await frame.waitForSelector(".tcp-dialog", { timeout: 8000 });
    await page.waitForTimeout(200);
    const measured = await measureTabs(page, frame, {
      dialogSelector: ".tcp-dialog",
      tabs: ["basic", "margin", "border", "background", "table", "cell"],
      label: "표 개체 속성",
    });
    assertAligned("표 개체 속성", measured);
    assert.ok(measured.length >= 5, `table object tabs were measured (${measured.length})`);
  }],
];
