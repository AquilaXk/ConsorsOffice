// Label-to-control gap audit across every dialog the WebKit dialog layout suite opens (PD-912).
// Usage: EO_APP=<engine> EO_PW_DIR=<playwright-core dir> node scripts/audit-label-gap.mjs <out.json>
// Each dialog step is run once; the open dialog is measured with rendered label text bounds and every
// label/control pair is recorded, with totals of pairs over the side and above tokens.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeLabelGaps, collectLabelGaps } from "./webkit-dom/label-gap.mjs";
import { CONTROL_SELECTOR } from "./webkit-dom/dialog-layout.mjs";
import { BASE_DIALOGS, BOARD_DIALOGS, DOC_DIALOGS, PDF_DIALOGS, SHEET_DIALOGS, SLIDE_DIALOGS } from "./webkit-dom/dialogs.mjs";
import { findEngine, loadPlaywright, startEngine, tempCaptureDir, webkitLaunchOptions } from "./webkit-dom/support.mjs";
import { readTokenMap, tokenPx } from "./design-tokens.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TOKENS_CSS = fs.readFileSync(path.join(REPO, "crates/consorsoffice-app/ui/tokens.css"), "utf8");
const tokenMap = readTokenMap(TOKENS_CSS);
const tokens = {
  beside: tokenPx(tokenMap, "--label-control-gap"),
  above: tokenPx(tokenMap, "--label-control-gap-above"),
};

const outPath = process.argv[2];
if (!outPath) {
  console.error("usage: node scripts/audit-label-gap.mjs <out.json>");
  process.exit(2);
}

const groups = [
  { module: "SHEET", dialogs: SHEET_DIALOGS },
  { module: "DOC", dialogs: DOC_DIALOGS },
  { module: "SLIDE", dialogs: SLIDE_DIALOGS },
  { module: "PDF", dialogs: PDF_DIALOGS },
  { module: "BASE", dialogs: BASE_DIALOGS },
  { module: "BOARD", dialogs: BOARD_DIALOGS },
];

const only = process.env.EO_AUDIT_ONLY ? new Set(process.env.EO_AUDIT_ONLY.split(",").filter(Boolean)) : null;
const rows = [];
const failures = [];
const playwright = loadPlaywright();
const engine = await startEngine(findEngine());
const browser = await playwright.webkit.launch(webkitLaunchOptions());
let done = 0;
let total = groups.reduce((sum, g) => sum + g.dialogs.length, 0);
try {
  for (const { module, dialogs } of groups) {
    for (const [name, dialogId, opens] of dialogs) {
      if (only && !only.has(dialogId)) continue;
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await context.newPage();
      try {
        page.setDefaultTimeout(15000);
        await page.goto(`http://127.0.0.1:${engine.port}/?module=${module}&win=webkit-audit`);
        for (const open of opens) await open(page);
        await page.waitForSelector(`#${dialogId}[open]`);
        const pairs = await page.evaluate(collectLabelGaps, [dialogId, CONTROL_SELECTOR]);
        const violations = analyzeLabelGaps(dialogId, pairs, tokens);
        rows.push({ module, step: name, dialogId, pairs, violations });
      } catch (error) {
        failures.push({ module, step: name, dialogId, error: String(error?.message ?? error).split("\n")[0] });
      } finally {
        await context.close();
      }
      done += 1;
      if (done % 20 === 0) console.error(`measured ${done}/${total}`);
    }
  }
} finally {
  await browser.close();
  await engine.stop();
}

const allPairs = rows.flatMap((r) => r.pairs.map((p) => ({ ...p, module: r.module, step: r.step, dialogId: r.dialogId })));
const over = allPairs.filter((p) => (p.relation === "above" ? p.gap > tokens.above + 0.5 : p.gap > tokens.beside + 0.5));
const besideGaps = allPairs.filter((p) => p.relation === "beside").map((p) => p.gap).sort((a, b) => a - b);
const aboveGaps = allPairs.filter((p) => p.relation === "above").map((p) => p.gap).sort((a, b) => a - b);
const median = (values) => {
  if (!values.length) return null;
  const mid = Math.floor(values.length / 2);
  return values.length % 2 ? values[mid] : Math.round(((values[mid - 1] + values[mid]) / 2) * 100) / 100;
};
const summary = {
  tokens,
  stepsMeasured: rows.length,
  stepsFailed: failures.length,
  failures,
  dialogsMeasured: new Set(rows.map((r) => r.dialogId)).size,
  pairs: allPairs.length,
  beside: {
    count: besideGaps.length,
    over: besideGaps.filter((g) => g > tokens.beside + 0.5).length,
    min: besideGaps[0] ?? null,
    median: median(besideGaps),
    max: besideGaps.at(-1) ?? null,
  },
  above: {
    count: aboveGaps.length,
    over: aboveGaps.filter((g) => g > tokens.above + 0.5).length,
    min: aboveGaps[0] ?? null,
    median: median(aboveGaps),
    max: aboveGaps.at(-1) ?? null,
  },
  overToken: over,
  violations: rows.flatMap((r) => r.violations.map((v) => ({ module: r.module, step: r.step, dialogId: r.dialogId, ...v }))),
  rows,
};
fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(summary, null, 2));
console.log(JSON.stringify({ ...summary, rows: undefined, overToken: over.length, violations: summary.violations.length }, null, 2));
