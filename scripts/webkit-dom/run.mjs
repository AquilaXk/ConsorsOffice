// The WebUI in a real WebKit (PD-281): `node scripts/webkit-dom/run.mjs [captureDir]`. See support.mjs for what it needs
// (`EO_APP` or a debug build of the engine, `EO_PW_DIR` with playwright-core, the browser in PLAYWRIGHT_BROWSERS_PATH).
// Exit code 0 when every step passes. Captures of failed steps go to `captureDir` (default: a temp directory).
import { baseSteps } from "./base.mjs";
import { baseNewWindowPd1139Steps, boardNewWindowPd1139Steps } from "./base-board-new-window-pd1139.mjs";
import { copilotCursorHwpSteps, copilotCursorPagesSteps, copilotCursorPdfSteps } from "./copilot-cursor-p2.mjs";
import { copilotAdvPd553Steps, copilotDocSteps, copilotSlideSteps } from "./copilot.mjs";
import { copilotPd495Steps } from "./copilot-pd495.mjs";
import { copilotPd498Steps } from "./copilot-pd498.mjs";
import { copilotPd528Steps } from "./copilot-pd528.mjs";
import { copilotBasePointerSteps, copilotBoardPointerSteps, copilotSheetPointerSteps } from "./copilot-pointer.mjs";
import { copilotRealBaseSteps, copilotRealBoardSteps, copilotRealDocSteps, copilotRealSheetSteps, copilotRealSlideSteps } from "./copilot-real.mjs";
import { docA11yPd463Steps, sheetA11yPd463Steps, slideA11yPd463Steps } from "./a11y-pd463.mjs";
import { controlGallerySteps } from "./control-gallery.mjs";
import { baseDialogSteps, boardDialogSteps, docDialogSteps, pdfDialogSteps, sheetDialogSteps, slideDialogSteps } from "./dialogs.mjs";
import { docRightPanelPd548Steps } from "./right-panels-pd548.mjs";
import { docSteps } from "./doc.mjs";
import { iconButtonGuardStep } from "./icon-buttons.mjs";
import { docPd451Steps } from "./doc-pd451.mjs";
import { docPd457Steps } from "./doc-pd457.mjs";
import { docCitePd560Steps } from "./doc-cite-pd560.mjs";
import { docPagesPd471Steps } from "./doc-pages-pd471.mjs";
import { docTablePageSteps } from "./doc-table-pages.mjs";
import { docReviewPd549Steps } from "./doc-review-pd549.mjs";
import { pagesPd453Steps } from "./pages-pd453.mjs";
import { hwpInsertBelowSteps, hwpPointerSteps, keepEditorPort } from "./hwp.mjs";
import { hwpMenuSteps } from "./hwp-menu.mjs";
import { hwpMemoPd1113Steps } from "./hwp-memo-pd1113.mjs";
import { hwpBoxStartAlignSteps } from "./hwp-box-start-align.mjs";
import { hwpObjectPropsAlignSteps } from "./hwp-object-props-align-steps.mjs";
import { hwpMissingBundleSteps } from "./hwp-missing-bundle.mjs";
import { hwpNewWindowPd1137Steps } from "./hwp-new-window-pd1137.mjs";
import { hwpWindowListPd1152Steps } from "./hwp-window-list-pd1152.mjs";
import { hwpIconSizePd1211Steps } from "./icon-size-pd1211.mjs";
import { pagesNewWindowPd1140Steps, pdfNewWindowPd1140Steps } from "./pdf-pages-new-window-pd1140.mjs";
import { pdfSplitViewPd1141Steps } from "./pdf-split-view-pd1141.mjs";
import { sheetSteps } from "./sheet.mjs";
import { sheetPd448Steps } from "./sheet-pd448.mjs";
import { sheetPd454Steps } from "./sheet-pd454.mjs";
import { sheetPd468Steps } from "./sheet-pd468.mjs";
import { sheetPd470Steps } from "./sheet-pd470.mjs";
import { sheetNewWindowPd1135Steps, slideNewWindowPd1135Steps } from "./sheet-slide-new-window-pd1135.mjs";
import { sheetWindowSplitPd1142Steps } from "./sheet-window-split-pd1142.mjs";
import { docPd489Steps, sheetPd489Steps, slidePd489Steps } from "./parity-pd489.mjs";
import { slideShapeFormatSteps } from "./slide-shape-format.mjs";
import { docP0Pd490Steps, slideP0Pd490Steps } from "./p0-pd490.mjs";
import { docP1Pd492Steps, sheetP1Pd492Steps, slideP1Pd492Steps } from "./p1-pd492.mjs";
import { docP1Pd493Steps, sheetP1Pd493Steps, slideP1Pd493Steps } from "./p1-pd493.mjs";
import { docRibbonHomePhase2Steps, sheetRibbonHomePhase2Steps, slideRibbonHomePhase2Steps } from "./ribbon-home-phase2.mjs";
import { sheetPhase3Steps, slidePhase3Steps } from "./phase3-area.mjs";
import { docPhase4Steps, sheetPhase4Steps, slidePhase4Steps } from "./phase4-tabs.mjs";
import { docPhase5Steps, sheetPhase5Steps, slidePhase5Steps } from "./phase5-surfaces.mjs";
import { docPhase6Steps, sheetPhase6Steps, slidePhase6Steps } from "./phase6-c27-c30.mjs";
import { docOfficialUxFixSteps, sheetOfficialUxFixSteps, slideOfficialUxFixSteps } from "./official-ux-fix.mjs";
import { docPd494Steps, pdfPd494Steps, startPd494Steps } from "./ga-p0-pd494.mjs";
import { slideBatchSteps } from "./slide-batch.mjs";
import { slideParitySteps } from "./slide-parity.mjs";
import { slidePd449Steps } from "./slide-pd449.mjs";
import { slidePd455Steps } from "./slide-pd455.mjs";
import { slidePd467Steps } from "./slide-pd467.mjs";
import { docReadingPd465Steps, slidePd465Steps } from "./read-select-pd465.mjs";
import { zoomSteps } from "./zoom.mjs";
import {
  findEngine,
  loadPlaywright,
  parseOnlyMode,
  parseShardSpec,
  runSteps,
  selectShardGroups,
  startEngine,
  tempCaptureDir,
  webkitLaunchOptions,
} from "./support.mjs";

// Validate EO_ONLY and EO_SHARD and partition steps before spawning the engine or loading Playwright (PD-469).
const onlyMode = parseOnlyMode(process.env.EO_ONLY);
const shard = parseShardSpec(process.env.EO_SHARD);
const everything = [
  { module: "START", steps: [...startPd494Steps, iconButtonGuardStep("START", { requireZoom: false })] },
  { module: "SHEET", steps: [...sheetSteps, ...sheetPd448Steps, ...sheetPd454Steps, ...sheetPd468Steps, ...sheetPd470Steps, ...sheetNewWindowPd1135Steps, ...sheetWindowSplitPd1142Steps, ...sheetPd489Steps, ...sheetP1Pd492Steps, ...sheetP1Pd493Steps, ...sheetRibbonHomePhase2Steps, ...sheetPhase3Steps, ...sheetPhase4Steps, ...sheetPhase5Steps, ...sheetPhase6Steps, ...sheetOfficialUxFixSteps, ...sheetA11yPd463Steps, ...zoomSteps.sheet, ...sheetDialogSteps, ...copilotSheetPointerSteps, ...copilotRealSheetSteps] },
  { module: "DOC", steps: [...docSteps, ...docPd451Steps, ...docPd457Steps, ...docCitePd560Steps, ...docPagesPd471Steps, ...docRightPanelPd548Steps, ...docTablePageSteps, ...docReviewPd549Steps, ...docPd489Steps, ...docP0Pd490Steps, ...docP1Pd492Steps, ...docP1Pd493Steps, ...docRibbonHomePhase2Steps, ...docPhase4Steps, ...docPhase5Steps, ...docPhase6Steps, ...docOfficialUxFixSteps, ...docPd494Steps, ...docA11yPd463Steps, ...docReadingPd465Steps, ...pagesPd453Steps, ...pagesNewWindowPd1140Steps, ...zoomSteps.doc, ...copilotDocSteps, ...copilotAdvPd553Steps, ...copilotRealDocSteps, ...copilotPd495Steps, ...copilotPd498Steps, ...copilotPd528Steps, ...copilotCursorPagesSteps, ...docDialogSteps, ...controlGallerySteps] },
  { module: "HWP", initScript: keepEditorPort, recycleWeight: 10, steps: [...hwpMenuSteps, ...hwpMemoPd1113Steps, ...hwpMissingBundleSteps, ...hwpNewWindowPd1137Steps, ...hwpWindowListPd1152Steps, ...hwpBoxStartAlignSteps, ...hwpObjectPropsAlignSteps, ...hwpInsertBelowSteps, ...hwpPointerSteps, ...copilotCursorHwpSteps, ...hwpIconSizePd1211Steps] },
  { module: "SLIDE", steps: [...slideParitySteps, ...slideBatchSteps, ...slidePd449Steps, ...slidePd455Steps, ...slideA11yPd463Steps, ...slidePd465Steps, ...slidePd467Steps, ...slideNewWindowPd1135Steps, ...slidePd489Steps, ...slideP0Pd490Steps, ...slideP1Pd492Steps, ...slideP1Pd493Steps, ...slideRibbonHomePhase2Steps, ...slidePhase3Steps, ...slidePhase4Steps, ...slidePhase5Steps, ...slidePhase6Steps, ...slideOfficialUxFixSteps, ...zoomSteps.slide, ...copilotSlideSteps, ...copilotRealSlideSteps, ...slideDialogSteps, ...slideShapeFormatSteps] },
  { module: "BASE", steps: [...baseSteps, ...baseNewWindowPd1139Steps, ...copilotBasePointerSteps, ...copilotRealBaseSteps, ...baseDialogSteps, iconButtonGuardStep("BASE")] },
  { module: "BOARD", steps: [...boardNewWindowPd1139Steps, ...copilotBoardPointerSteps, ...copilotRealBoardSteps, ...boardDialogSteps, iconButtonGuardStep("BOARD")] },
  { module: "PDF", steps: [...pdfDialogSteps, ...pdfPd494Steps, ...pdfNewWindowPd1140Steps, ...pdfSplitViewPd1141Steps, ...copilotCursorPdfSteps, iconButtonGuardStep("PDF")] },
];
// EO_ONLY=zoom runs zoom steps alone; EO_ONLY=hwp runs all HWP steps alone; EO_ONLY=hwp-sort runs the 도구 ▸ 정렬 steps alone; EO_ONLY=gallery runs the control gallery snapshot and ARIA steps alone; EO_ONLY=prepush runs the pre-push WebKit regression steps alone; EO_ONLY=pd489 runs PD-489 steps; EO_ONLY=pd490 runs PD-490 steps; EO_ONLY=pd492 runs PD-492 steps; EO_ONLY=pd494 runs PD-494 steps; EO_ONLY=cursorp2 runs the HWP, PDF, and Pages cursor P2 steps alone.
const onlyNames =
  onlyMode === "zoom"
    ? new Set(Object.values(zoomSteps).flat().map(([name]) => name))
    : onlyMode === "hwp"
      ? new Set([...hwpMenuSteps, ...hwpMemoPd1113Steps, ...hwpMissingBundleSteps, ...hwpNewWindowPd1137Steps, ...hwpWindowListPd1152Steps, ...hwpBoxStartAlignSteps, ...hwpObjectPropsAlignSteps, ...hwpInsertBelowSteps, ...hwpPointerSteps, ...copilotCursorHwpSteps, ...hwpIconSizePd1211Steps].map(([name]) => name))
      : onlyMode === "hwp-memo"
        ? new Set(hwpMemoPd1113Steps.map(([name]) => name))
      : onlyMode === "hwp-missing"
        ? new Set(hwpMissingBundleSteps.map(([name]) => name))
      : onlyMode === "hwp-sort"
        ? new Set(hwpMenuSteps.filter(([name]) => name.startsWith("도구 ▸ 정렬")).map(([name]) => name))
      : onlyMode === "cursorp2"
        ? new Set([...copilotCursorHwpSteps, ...copilotCursorPagesSteps, ...copilotCursorPdfSteps].map(([name]) => name))
      : onlyMode === "gallery"
        ? new Set(controlGallerySteps.map(([name]) => name))
      : onlyMode === "pd489"
      ? new Set([...sheetPd489Steps, ...docPd489Steps, ...slidePd489Steps].map(([name]) => name))
      : onlyMode === "pd490"
        ? new Set([...docP0Pd490Steps, ...slideP0Pd490Steps].map(([name]) => name))
        : onlyMode === "pd492"
          ? new Set([...sheetP1Pd492Steps, ...docP1Pd492Steps, ...slideP1Pd492Steps].map(([name]) => name))
          : onlyMode === "pd493"
            ? new Set([...sheetP1Pd493Steps, ...docP1Pd493Steps, ...slideP1Pd493Steps].map(([name]) => name))
            : onlyMode === "pd494"
              ? new Set([...startPd494Steps, ...docPd494Steps, ...pdfPd494Steps].map(([name]) => name))
              : onlyMode === "pd495"
                ? new Set(copilotPd495Steps.map(([name]) => name))
                : onlyMode === "pd498"
                  ? new Set(copilotPd498Steps.map(([name]) => name))
                  : onlyMode === "pd560"
                    ? new Set(docCitePd560Steps.map(([name]) => name))
                    : onlyMode === "ribbonhome2"
                    ? new Set([...docRibbonHomePhase2Steps, ...sheetRibbonHomePhase2Steps, ...slideRibbonHomePhase2Steps].map(([name]) => name))
                    : onlyMode === "phase3"
                      ? new Set([...sheetPhase3Steps, ...slidePhase3Steps].map(([name]) => name))
                      : onlyMode === "phase4"
                        ? new Set([...docPhase4Steps, ...sheetPhase4Steps, ...slidePhase4Steps].map(([name]) => name))
                        : onlyMode === "phase5"
                          ? new Set([...docPhase5Steps, ...sheetPhase5Steps, ...slidePhase5Steps].map(([name]) => name))
                          : onlyMode === "phase6"
                            ? new Set([...docPhase6Steps, ...sheetPhase6Steps, ...slidePhase6Steps].map(([name]) => name))
                            : onlyMode === "prepush"
                              ? new Set([
                                  ...sheetPd470Steps.filter(([name]) => name.startsWith("콤보 차트 동적")).map(([name]) => name),
                                  ...docSteps.filter(([name]) => name.startsWith("공식 UX Pages:")).map(([name]) => name),
                                  ...docPd457Steps.filter(([name]) => name.startsWith("원본 관리자: 마스터 목록 tab")).map(([name]) => name),
                                  ...docRightPanelPd548Steps.map(([name]) => name),
                                ])
                              : null;
const filtered = onlyNames
  ? everything.map((g) => ({ ...g, steps: g.steps.filter(([name]) => onlyNames.has(name)) })).filter((g) => g.steps.length)
  : everything;
const groups = selectShardGroups(filtered, shard);
if (shard) {
  const totalFiltered = filtered.reduce((sum, g) => sum + g.steps.length, 0);
  const totalSelected = groups.reduce((sum, g) => sum + g.steps.length, 0);
  console.log(`webkit-dom shard ${shard.index}/${shard.total}: ${totalSelected}/${totalFiltered} steps`);
}

const captureDir = process.argv[2] || tempCaptureDir();
const playwright = loadPlaywright();
const engine = await startEngine(findEngine());
let failed = 1;
try {
  // EO_BROWSER=chromium runs the same steps in Chromium (EO_CHROMIUM: the binary, when the cached build is not the one of the package).
  const launch = () => process.env.EO_BROWSER === "chromium"
    ? playwright.chromium.launch(process.env.EO_CHROMIUM ? { executablePath: process.env.EO_CHROMIUM } : {})
    : playwright.webkit.launch(webkitLaunchOptions());
  failed = await runSteps({ launch, baseUrl: `http://127.0.0.1:${engine.port}`, captureDir, groups });
  if (failed) console.log(`${failed} step(s) failed, captures in ${captureDir}`);
} finally {
  await engine.stop();
}
process.exit(failed ? 1 : 0);
