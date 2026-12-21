/**
 * Non-blocking source line-count advisory for repository hygiene (PD-543).
 *
 * File line counts no longer fail the hygiene guard. Files exceeding the advisory threshold
 * are reported as warnings so large modules stay visible without forcing artificial splits.
 */

export const LINE_COUNT_WARNING_THRESHOLD = 1000;

export const UI_JS_ROOT = "crates/consorsoffice-app/ui/";

export const SOURCE_ADVISORY_ROOTS = [
  "crates/consorsoffice-sheet/src/",
  "crates/consorsoffice-formats/src/",
  "crates/consorsoffice-layout/src/",
  "crates/consorsoffice-app/src/",
  "crates/consorsoffice-desktop/src/",
  "apps/hwp-studio/src/",
  "apps/quicklook/rust/src/",
];

export const SOURCE_ADVISORY_EXTENSIONS = [".rs", ".ts"];

function compareCodeUnits(a, b) {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

/** Counts logical lines in a UTF-8 source string in a single zero-allocation pass (LF and CRLF). */
export function countSourceLines(text) {
  if (!text) return 0;
  let lines = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) lines += 1;
  }
  return text.charCodeAt(text.length - 1) === 10 ? lines : lines + 1;
}

/** True when a repo-relative path is covered by the non-blocking line-count advisory. */
export function isLineAdvisoryScoped(rel) {
  if (rel.startsWith(UI_JS_ROOT)) {
    const tail = rel.slice(UI_JS_ROOT.length);
    return !tail.includes("/") && tail.endsWith(".js");
  }
  return (
    SOURCE_ADVISORY_ROOTS.some((root) => rel.startsWith(root)) &&
    SOURCE_ADVISORY_EXTENSIONS.some((ext) => rel.endsWith(ext))
  );
}

/**
 * Filters and sorts entries whose line count strictly exceeds `threshold` (> 1,000 by default).
 * Each entry may provide `{ rel, text }` or `{ rel, lineCount }`.
 */
export function collectLineCountWarnings(entries, threshold = LINE_COUNT_WARNING_THRESHOLD) {
  const warnings = [];
  for (const entry of entries) {
    if (!entry || typeof entry.rel !== "string" || !isLineAdvisoryScoped(entry.rel)) continue;
    const lineCount =
      typeof entry.lineCount === "number" ? entry.lineCount : countSourceLines(entry.text ?? "");
    if (lineCount > threshold) {
      warnings.push({ rel: entry.rel, lineCount });
    }
  }
  warnings.sort((a, b) => (b.lineCount - a.lineCount) || compareCodeUnits(a.rel, b.rel));
  return warnings;
}

/** Formats non-blocking advisory warnings, or returns "" when there are none. */
export function formatLineCountWarnings(warnings, threshold = LINE_COUNT_WARNING_THRESHOLD) {
  if (!warnings || warnings.length === 0) return "";
  const formattedThreshold = threshold.toLocaleString("en-US");
  return [
    `Repository hygiene advisory (non-blocking): ${warnings.length} source file(s) exceed ${formattedThreshold} lines:`,
    ...warnings.map(({ rel, lineCount }) => `  - ${rel} (${lineCount} lines)`),
  ].join("\n");
}

/**
 * Emits advisory warnings and failure/pass messages, returning the process exit code.
 * Non-blocking warnings never cause a non-zero exit code.
 */
export function reportHygieneOutcome({
  errors,
  warnings,
  passMessage,
  threshold = LINE_COUNT_WARNING_THRESHOLD,
  log = console.log,
  warn = console.warn,
  error = console.error,
}) {
  const warningText = formatLineCountWarnings(warnings, threshold);
  if (warningText) {
    warn(warningText);
  }
  if (errors.length > 0) {
    error(["Repository hygiene check failed:", ...errors.map((err) => `  - ${err}`)].join("\n"));
    return 1;
  }
  log(passMessage);
  return 0;
}
