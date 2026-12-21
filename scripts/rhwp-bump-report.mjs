/**
 * Patch-conflict diagnostics, WebKit DOM HWP log parsing, Markdown report rendering, and
 * workflow contract verification for semi-automated rhwp upstream bump checks.
 *
 * Pure helpers (Node built-in modules only) shared by scripts/rhwp-bump-check.mjs and
 * scripts/test-rhwp-bump-check.mjs.
 */

import fs from "node:fs";
import path from "node:path";
import { checkConfig, readConfig } from "./verify-rhwp-upstream.mjs";
import {
  checkRhwpPatchDirCoverage,
  checkRhwpPatchRecord,
  listUniquePatchEntries,
  loadRhwpPatches,
} from "./rhwp-local-patches.mjs";

export const BUMP_WORKFLOW_REL = ".github/workflows/rhwp-upstream-check.yml";
export const BUMP_GUARDED_SCRIPTS = [
  "scripts/rhwp-bump-check.mjs",
  "scripts/rhwp-local-patches.mjs",
  "scripts/checkout-rhwp.mjs",
  "scripts/update-rhwp.mjs",
];
export const MAX_LOG_BYTES = 8 * 1024 * 1024;
export const MAX_EXCERPT_LINES = 20;
export const MAX_EXCERPT_BYTES = 2048;
export const MAX_RAW_ERROR_BYTES = 8192;

function compareCodeUnits(a, b) {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

/** Parses unified diff text into Map<fileRel, [{ index, header, oldStart, oldCount, newStart, newCount, context }]>. */
export function parsePatchHunks(diffText) {
  const byFile = new Map();
  let currentFile = null;
  let hunkIndex = 0;

  for (const rawLine of String(diffText ?? "").replaceAll("\r\n", "\n").split("\n")) {
    const diffMatch = /^diff --git a\/(.+?) b\/(.+)$/.exec(rawLine);
    if (diffMatch) {
      currentFile = diffMatch[2];
      hunkIndex = 0;
      if (!byFile.has(currentFile)) byFile.set(currentFile, []);
      continue;
    }
    const hunkMatch = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/.exec(rawLine);
    if (hunkMatch && currentFile) {
      hunkIndex += 1;
      byFile.get(currentFile).push({
        index: hunkIndex,
        header: rawLine.trim(),
        oldStart: Number(hunkMatch[1]),
        oldCount: hunkMatch[2] === undefined ? 1 : Number(hunkMatch[2]),
        newStart: Number(hunkMatch[3]),
        newCount: hunkMatch[4] === undefined ? 1 : Number(hunkMatch[4]),
        context: hunkMatch[5].trim(),
      });
    }
  }
  return byFile;
}

/** Finds the closest hunk covering or starting at `lineNumber` in a file's parsed hunk list. */
function matchHunkForLine(hunks, lineNumber) {
  if (!Array.isArray(hunks) || hunks.length === 0) return null;
  const exact = hunks.find((h) => h.oldStart === lineNumber);
  if (exact) return exact;
  const containing = hunks.find(
    (h) => lineNumber >= h.oldStart && lineNumber <= h.oldStart + Math.max(h.oldCount, 1),
  );
  if (containing) return containing;
  let best = hunks[0];
  let bestDist = Math.abs(hunks[0].oldStart - lineNumber);
  for (let i = 1; i < hunks.length; i += 1) {
    const dist = Math.abs(hunks[i].oldStart - lineNumber);
    if (dist < bestDist) {
      best = hunks[i];
      bestDist = dist;
    }
  }
  return best;
}

/**
 * Parses `LC_ALL=C git apply --check --verbose` diagnostics into structured conflict files and
 * failed hunks so reports show exactly which file, line, and hunk context failed.
 */
export function parseGitApplyErrors(stderrText, hunksByFile = new Map()) {
  const conflictFiles = new Set();
  const failedHunks = [];
  const reasons = [];
  const lines = String(stderrText ?? "").replaceAll("\r\n", "\n").split("\n");
  let currentFile = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    const checking = /^Checking patch (.+)\.\.\.$/.exec(line);
    if (checking) {
      currentFile = checking[1];
      continue;
    }

    const patchFailed = /^error:\s+patch failed:\s+(.+):(\d+)$/.exec(line);
    if (patchFailed) {
      const file = patchFailed[1];
      const lineNumber = Number(patchFailed[2]);
      conflictFiles.add(file);
      const matched = matchHunkForLine(hunksByFile.get(file), lineNumber);
      failedHunks.push({
        file,
        line: lineNumber,
        hunkIndex: matched?.index ?? null,
        header: matched?.header ?? null,
        context: matched?.context ?? "",
        reason: "patch failed (context mismatch)",
      });
      continue;
    }

    const hunkFailed = /^Hunk #(\d+) failed at (\d+)\.$/.exec(line);
    if (hunkFailed && currentFile) {
      const idx = Number(hunkFailed[1]);
      const lineNumber = Number(hunkFailed[2]);
      conflictFiles.add(currentFile);
      const already = failedHunks.some((h) => h.file === currentFile && h.line === lineNumber);
      if (!already) {
        const list = hunksByFile.get(currentFile) ?? [];
        const matched = list.find((h) => h.index === idx) ?? matchHunkForLine(list, lineNumber);
        failedHunks.push({
          file: currentFile,
          line: lineNumber,
          hunkIndex: idx,
          header: matched?.header ?? null,
          context: matched?.context ?? "",
          reason: `hunk #${idx} failed at line ${lineNumber}`,
        });
      }
      continue;
    }

    const noFile = /^error:\s+(.+?):\s+(No such file or directory|does not exist in working tree)$/.exec(line);
    if (noFile) {
      conflictFiles.add(noFile[1]);
      reasons.push(`${noFile[1]}: ${noFile[2]}`);
      continue;
    }

    const notApply = /^error:\s+(.+?):\s+patch does not apply$/.exec(line);
    if (notApply) {
      conflictFiles.add(notApply[1]);
      reasons.push(`${notApply[1]}: patch does not apply`);
      continue;
    }

    if (line.startsWith("error:")) {
      reasons.push(line);
    }
  }

  return {
    conflictFiles: [...conflictFiles].sort(compareCodeUnits),
    failedHunks,
    reasons,
  };
}

/** Reads a bounded snippet around 1-based `lineNumber` from a candidate file (never unbounded). */
export function extractContextExcerpt(filePath, lineNumber, radius = 4) {
  if (!filePath || !Number.isInteger(lineNumber) || lineNumber < 1 || !fs.existsSync(filePath)) {
    return null;
  }
  const stat = fs.statSync(filePath);
  if (!stat.isFile() || stat.size > 4 * 1024 * 1024) return null;
  const lines = fs.readFileSync(filePath, "utf8").replaceAll("\r\n", "\n").split("\n");
  const start = Math.max(1, lineNumber - radius);
  const end = Math.min(lines.length, start + MAX_EXCERPT_LINES - 1, lineNumber + radius);
  if (start > lines.length) return null;
  const out = [];
  let bytes = 0;
  for (let n = start; n <= end; n += 1) {
    const marker = n === lineNumber ? ">" : " ";
    const formatted = `${marker}${String(n).padStart(5, " ")} | ${lines[n - 1]}`;
    const lineBytes = Buffer.byteLength(formatted, "utf8") + 1;
    if (bytes + lineBytes > MAX_EXCERPT_BYTES) break;
    out.push(formatted);
    bytes += lineBytes;
  }
  return out.length > 0 ? out.join("\n") : null;
}

/**
 * Parses `scripts/webkit-dom/run.mjs` (`EO_ONLY=hwp`) stdout/stderr log.
 * Fails closed (`valid: false`) when 0 HWP steps ran so an empty run can never be reported as passing.
 */
export function parseWebkitDomLog(logText) {
  if (Buffer.byteLength(String(logText ?? ""), "utf8") > MAX_LOG_BYTES) {
    throw new Error(`webkit-dom log exceeds ${MAX_LOG_BYTES} bytes`);
  }
  const passedSteps = [];
  const failedSteps = [];
  for (const rawLine of String(logText ?? "").replaceAll("\r\n", "\n").split("\n")) {
    const okMatch = /^ok\s+hwp:\s+(.+?)\s+\(\d+\s*ms\)\s*$/.exec(rawLine);
    if (okMatch) {
      passedSteps.push(okMatch[1]);
      continue;
    }
    const failMatch = /^FAIL\s+hwp:\s+(.+)$/.exec(rawLine);
    if (failMatch) {
      failedSteps.push(failMatch[1].trim());
    }
  }
  const passed = passedSteps.length;
  const failed = failedSteps.length;
  const total = passed + failed;
  return {
    total,
    passed,
    failed,
    passedSteps,
    failedSteps,
    valid: total > 0,
  };
}

/** Computes the overall verdict from probe results and optional WASM/WebKit verification results. */
export function computeVerdict(probe, verification = null) {
  if (probe.status === "up-to-date") return "UP_TO_DATE";
  if (probe.status === "patches-conflict" || !probe.patches?.allClean) return "PATCH_CONFLICT";
  if (!verification) return "PATCHES_CLEAN_UNVERIFIED";
  const wasmOk = verification.wasmBuilt === true;
  const bundleOk = verification.bundleChecked === true;
  const webkitOk =
    verification.webkitExitCode === 0 &&
    verification.webkit?.valid === true &&
    verification.webkit?.failed === 0 &&
    verification.webkit?.passed > 0;
  return wasmOk && bundleOk && webkitOk ? "BUMP_CANDIDATE_READY" : "CANDIDATE_FAILED";
}

function formatPatchTable(patchResults) {
  const rows = [
    "| # | Patch | PD | Target Files | Upstream Base | Result |",
    "| --- | --- | --- | --- | --- | --- |",
  ];
  patchResults.forEach((p, idx) => {
    const filesLabel = p.files.map((f) => `\`${f.rel}\``).join(", ");
    const baseLabel = p.files.some((f) => f.upstreamState === "missing")
      ? "missing"
      : p.upstreamBaseChanged
        ? "changed"
        : "unchanged";
    const statusLabel =
      p.status === "applied"
        ? p.exactPatchedMatch
          ? "APPLIED (exact)"
          : "APPLIED (offset/rebase needed)"
        : p.alreadyUpstream
          ? "CONFLICT (already upstream — drop patch)"
          : "CONFLICT";
    rows.push(`| ${idx + 1} | \`${p.file}\` | ${p.ids.join(", ")} | ${filesLabel} | ${baseLabel} | **${statusLabel}** |`);
  });
  return rows.join("\n");
}

function formatConflictDetails(patchResults) {
  const conflicted = patchResults.filter((p) => p.status !== "applied");
  if (conflicted.length === 0) return [];
  const lines = ["### Patch Conflict Details", ""];
  for (const p of conflicted) {
    lines.push(`#### \`${p.file}\` (${p.ids.join(", ")})`);
    lines.push("");
    if (p.alreadyUpstream) {
      lines.push("- **Diagnosis**: Upstream already incorporates this patch (`git apply --reverse --check` succeeded or blob matches patched state). Candidate bump may drop this patch after review.");
    }
    for (const f of p.files) {
      const baseShort = f.base.slice(0, 10);
      const candShort = f.candidateBlob ? f.candidateBlob.slice(0, 10) : "missing";
      lines.push(`- File \`${f.rel}\`: upstream \`${f.upstreamState}\` (\`${baseShort}\` -> \`${candShort}\`)`);
    }
    if (p.conflictFiles.length > 0) {
      lines.push(`- Conflicting files: ${p.conflictFiles.map((f) => `\`${f}\``).join(", ")}`);
    }
    if (p.failedHunks.length > 0) {
      lines.push("- Failed hunks:");
      for (const h of p.failedHunks) {
        const hdr = h.header ? ` — \`${h.header}\`` : "";
        lines.push(`  - \`${h.file}:${h.line}\` (${h.reason})${hdr}`);
      }
    }
    if (p.rawError) {
      lines.push("");
      lines.push("```text");
      lines.push(p.rawError.trim());
      lines.push("```");
    }
    if (Array.isArray(p.excerpts) && p.excerpts.length > 0) {
      for (const ex of p.excerpts) {
        lines.push("");
        lines.push(`Candidate context around \`${ex.file}:${ex.line}\`:`);
        lines.push("```rust");
        lines.push(ex.snippet);
        lines.push("```");
      }
    }
    lines.push("");
  }
  return lines;
}

function formatPreparation(preparation) {
  const lines = ["### Candidate Branch Preparation", ""];
  if (preparation.prepared) {
    lines.push("- **Result**: prepared locally and stopped for approval (no commit, merge, or push performed)");
    if (preparation.branch) lines.push(`- **Branch**: \`${preparation.branch}\``);
    if (preparation.worktreeDir) lines.push(`- **Worktree**: \`${preparation.worktreeDir}\``);
    if (preparation.note) lines.push(`- **Note**: ${preparation.note}`);
  } else {
    const reason = preparation.reason === "patches-conflict"
      ? "local patch re-application conflicted; no candidate branch or worktree was created"
      : preparation.reason === "up-to-date"
        ? "upstream is already at the pinned commit"
        : "candidate preparation is blocked pending manual review";
    lines.push(`- **Result**: not prepared — ${reason}`);
    if (preparation.branch) lines.push(`- **Requested branch**: \`${preparation.branch}\` (not created)`);
    if (Array.isArray(preparation.blockers) && preparation.blockers.length > 0) {
      lines.push("- **Blockers**:");
      for (const blocker of preparation.blockers) lines.push(`  - ${blocker}`);
    }
    if (preparation.note) lines.push(`- **Note**: ${preparation.note}`);
  }
  return lines.join("\n");
}

/** Builds a structured Markdown report for Step Summary, artifact upload, or local CLI output. */
export function buildBumpReport({ probe, verification = null, preparation = null }) {
  const verdict = computeVerdict(probe, verification);
  const lines = [
    `## rhwp Upstream Semi-Automated Bump Report — \`${verdict}\``,
    "",
    "> **Policy**: Fully automatic bump/push is prohibited. Apply the submodule pointer update only after maintainer approval.",
    "",
    "### Pin & Candidate Summary",
    "",
    `- **Pinned**: \`v${probe.pinned.version}\` @ \`${probe.pinned.commit}\` (Rust \`${probe.pinned.rustToolchain}\`, wasm-pack \`${probe.pinned.wasmPackVersion}\`)`,
  ];

  if (probe.candidate) {
    lines.push(
      `- **Candidate**: \`${probe.candidate.ref}\` @ \`${probe.candidate.commit}\` (Cargo.toml \`${probe.candidate.version ?? "unknown"}\`, Rust \`${probe.candidate.rustToolchain ?? "unknown"}\`)`,
    );
  }
  if (Array.isArray(probe.newerTags)) {
    lines.push(
      `- **Newer upstream tags**: ${probe.newerTags.length > 0 ? probe.newerTags.map((t) => `\`${t.tag}\` (\`${t.commit.slice(0, 8)}\`)`).join(", ") : "none"}`,
    );
  }
  if (probe.mainSha) {
    lines.push(`- **Upstream \`main\` HEAD**: \`${probe.mainSha}\``);
  }
  lines.push("");

  if (verdict === "UP_TO_DATE") {
    lines.push("Upstream has no newer commit than the pinned commit. No WASM rebuild or WebKit run was needed.");
    if (preparation) {
      lines.push("", formatPreparation(preparation));
    }
    lines.push("");
    return { verdict, markdown: lines.join("\n") };
  }

  const patchResults = probe.patches?.results ?? [];
  lines.push(
    `### Local Patches (${probe.patches.applied}/${probe.patches.total} applied, ${probe.patches.conflicted} conflicted)`,
    "",
    formatPatchTable(patchResults),
    "",
  );
  lines.push(...formatConflictDetails(patchResults));

  if (probe.overrides) {
    const changed = probe.overrides.changed ?? [];
    const missing = probe.overrides.missing ?? [];
    lines.push("### hwp-studio Override Baseline & svg2pdf Advisory", "");
    lines.push(
      `- **Override counterparts/assets changed**: ${changed.length > 0 ? changed.map((c) => `\`${c}\``).join(", ") : "none"}`,
    );
    lines.push(
      `- **Override counterparts/assets missing**: ${missing.length > 0 ? missing.map((m) => `\`${m}\``).join(", ") : "none"}`,
    );
    if (probe.svg2pdf) {
      const driftSummary = probe.svg2pdf.drift
        ? `${probe.svg2pdf.lines.join("; ")}`
        : "no drift";
      lines.push(`- **vendor/svg2pdf**: ${driftSummary}`);
      if (probe.svg2pdf.conflicts?.length > 0) {
        lines.push(`- **vendor/svg2pdf local patch conflicts**: ${probe.svg2pdf.conflicts.join("; ")}`);
      }
    }
    lines.push("");
  }

  if (preparation) {
    lines.push(formatPreparation(preparation), "");
  }

  if (verification) {
    const wk = verification.webkit;
    lines.push("### Candidate Build & WebKit DOM HWP Verification", "");
    lines.push(`- **Candidate WASM build**: ${verification.wasmBuilt ? "PASS" : "FAIL"}`);
    lines.push(`- **Candidate hwp-studio bundle check**: ${verification.bundleChecked ? "PASS" : "FAIL"}`);
    if (wk) {
      const wkStatus =
        verification.webkitExitCode === 0 && wk.valid && wk.failed === 0 ? "PASS" : "FAIL";
      lines.push(
        `- **webkit-dom HWP suite (\`EO_ONLY=hwp\`)**: **${wkStatus}** (${wk.passed}/${wk.total} passed, ${wk.failed} failed, exit=${verification.webkitExitCode})`,
      );
      if (!wk.valid) {
        lines.push("  - Fail-closed: 0 HWP steps were observed in the webkit-dom log.");
      }
      if (wk.failedSteps.length > 0) {
        lines.push("  - Failed steps:");
        for (const step of wk.failedSteps) lines.push(`    - ${step}`);
      }
    } else {
      lines.push("- **webkit-dom HWP suite**: not run");
    }
    lines.push("");
  }

  if (verdict === "BUMP_CANDIDATE_READY" && probe.candidate) {
    const tagArg = probe.candidate.tag ?? "<vX.Y.Z>";
    lines.push("### Approved Manual Bump Procedure (Lead Only)", "");
    lines.push("```bash");
    lines.push(`node scripts/update-rhwp.mjs ${tagArg} --dry-run`);
    lines.push(`# After reviewing override/svg2pdf/patch diffs and getting approval:`);
    lines.push(`node scripts/update-rhwp.mjs ${tagArg}`);
    lines.push(`# Rebuild WASM with pinned rustToolchain (${probe.candidate.rustToolchain ?? probe.pinned.rustToolchain}) and wasm-pack (${probe.pinned.wasmPackVersion})`);
    lines.push("node scripts/vendor-rhwp-core.mjs <outDir> --wasm-pack <abs>/wasm-pack --wasm-opt <abs>/wasm-opt --rustflags <rustflags>");
    lines.push("node scripts/verify-rhwp-upstream.mjs && node scripts/check-repo-hygiene.mjs");
    lines.push("```");
    lines.push("");
  }

  return { verdict, markdown: lines.join("\n") };
}

const AUTO_REFLECTION_PATTERNS = [
  [/\bgit\s+push\b/, "git push command"],
  [/\bgit\s+merge\b/, "git merge command"],
  [/\bgit\s+commit\b/, "git commit command"],
  [/\bgit\s+(?:checkout|switch)\s+(?:-B\s+)?main\b/, "main branch switch"],
  [/\bgh\s+pr\s+create\b/, "pull request creation command"],
];

/** Fails closed when any bump workflow or command script can merge, commit, or push automatically. */
export function verifyBumpNoAutoReflection({ workflowText, scriptTexts = [] }) {
  const errors = [];
  if (/\bcontents:\s*write\b/.test(workflowText)) {
    errors.push(`${BUMP_WORKFLOW_REL} must never grant contents: write permission`);
  }
  if (/\bpull-requests:\s*write\b/.test(workflowText)) {
    errors.push(`${BUMP_WORKFLOW_REL} must never grant pull-requests: write permission`);
  }
  if (/^\s+(?:actions|id-token|packages|deployments):\s*write\b/m.test(workflowText)) {
    errors.push(`${BUMP_WORKFLOW_REL} must stay read-only for every permission scope`);
  }
  for (const [pattern, label] of AUTO_REFLECTION_PATTERNS) {
    if (pattern.test(workflowText)) {
      errors.push(`${BUMP_WORKFLOW_REL} must never perform automatic bump reflection (${label} detected)`);
    }
  }
  for (const { rel, text } of scriptTexts) {
    for (const [pattern, label] of AUTO_REFLECTION_PATTERNS) {
      if (pattern.test(text)) {
        errors.push(`${rel} must never perform automatic bump reflection (${label} detected)`);
      }
    }
  }
  return errors;
}

/**
 * Local pre-check & CI regression contract verifier for the rhwp semi-automated bump setup.
 * Fails closed when config, patch coverage, or workflow/script safety invariants drift.
 */
export function verifyBumpWorkflowContract(root) {
  const errors = [];
  let config;
  try {
    config = readConfig(root);
    errors.push(...checkConfig(config));
  } catch (err) {
    errors.push(`config/rhwp-upstream.json unreadable: ${err.message}`);
  }

  const patches = loadRhwpPatches(root);
  errors.push(...checkRhwpPatchRecord(root, patches));
  errors.push(...checkRhwpPatchDirCoverage(root, patches));
  const unique = listUniquePatchEntries(patches);
  if (unique.length === 0) {
    errors.push("config/rhwp-local-patches.json must register at least one rhwp local patch");
  }

  const workflowPath = path.join(root, BUMP_WORKFLOW_REL);
  if (!fs.existsSync(workflowPath)) {
    errors.push(`${BUMP_WORKFLOW_REL} is missing`);
    return errors;
  }
  const wf = fs.readFileSync(workflowPath, "utf8");
  const scriptTexts = [];
  for (const rel of BUMP_GUARDED_SCRIPTS) {
    const file = path.join(root, rel);
    if (!fs.existsSync(file)) {
      errors.push(`${rel} is missing`);
      continue;
    }
    scriptTexts.push({ rel, text: fs.readFileSync(file, "utf8") });
  }
  errors.push(...verifyBumpNoAutoReflection({ workflowText: wf, scriptTexts }));

  if (!/^permissions:\s*\n\s+contents:\s*read\s*$/m.test(wf)) {
    errors.push(`${BUMP_WORKFLOW_REL} must restrict top-level permissions to contents: read only`);
  }
  if (!/^\s{2}schedule:\s*\n(?:\s+#.*\n)*\s+- cron:/m.test(wf)) {
    errors.push(`${BUMP_WORKFLOW_REL} must declare a scheduled cron trigger`);
  }
  if (!/^\s{2}workflow_dispatch:/m.test(wf)) {
    errors.push(`${BUMP_WORKFLOW_REL} must declare a workflow_dispatch trigger`);
  }
  if (!/node scripts\/rhwp-bump-check\.mjs/.test(wf)) {
    errors.push(`${BUMP_WORKFLOW_REL} must invoke scripts/rhwp-bump-check.mjs`);
  }
  if (!/EO_ONLY:\s*hwp/.test(wf)) {
    errors.push(`${BUMP_WORKFLOW_REL} must run webkit-dom with EO_ONLY: hwp`);
  }
  if (!/node scripts\/webkit-dom\/run\.mjs/.test(wf)) {
    errors.push(`${BUMP_WORKFLOW_REL} must invoke scripts/webkit-dom/run.mjs`);
  }
  if (!/wasm-pack"?\s+build/.test(wf)) {
    errors.push(`${BUMP_WORKFLOW_REL} must rebuild candidate WASM with wasm-pack build`);
  }
  if (/\$\{\{\s*inputs\.[^}]+\}\}/.test(wf.replace(/^\s+[A-Z0-9_]+:\s*\$\{\{\s*inputs\.[^}]+\}\}\s*$/gm, ""))) {
    errors.push(`${BUMP_WORKFLOW_REL} must pass inputs.* only via env: blocks (no inline shell interpolation)`);
  }
  return errors;
}
