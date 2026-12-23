// PD-681 contract: no visual diff gate, WebKit screenshots stay failure artifacts, and workflows use
// standard hosted runners only. Captures and replacement assertions are already implemented; this test
// freezes that state and the policy record so a later change must update the decision openly.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WORKFLOW_DIR = path.join(REPO, ".github/workflows");
const read = (rel) => readText(path.join(REPO, rel));

const workflowFiles = fs
  .readdirSync(WORKFLOW_DIR)
  .filter((name) => name.endsWith(".yml") || name.endsWith(".yaml"))
  .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
const workflowEntries = workflowFiles.map((name) => [`.github/workflows/${name}`, read(`.github/workflows/${name}`)]);

const ALLOWED_RUNNER_LABELS = new Set([
  "ubuntu-latest",
  "ubuntu-22.04",
  "ubuntu-22.04-arm",
  "windows-latest",
  "macos-15",
  "macos-15-intel",
]);
const VISUAL_DIFF_RE =
  /\b(?:pixelmatch|pngjs|resemblejs|looks-same|odiff|backstopjs|reg-suit|toMatchSnapshot|toMatchImageSnapshot)\b|visual[ -]?diff|pixel[ -]?diff|screenshot[ -]?diff/i;

function extractStepBlock(lines, lineIndex) {
  let start = lineIndex;
  while (start > 0 && !/^\s*-\s+/.test(lines[start])) start -= 1;
  const baseIndent = lines[start].search(/\S/);
  let end = start + 1;
  while (end < lines.length) {
    const line = lines[end];
    if (line.trim() !== "") {
      const indent = line.search(/\S/);
      if (indent < baseIndent || (/^\s*-\s+/.test(line) && indent <= baseIndent)) break;
    }
    end += 1;
  }
  return lines.slice(start, end).join("\n");
}

test("all workflows use standard hosted runner labels with no paid larger or self-hosted runner", () => {
  for (const [rel, text] of workflowEntries) {
    assert.doesNotMatch(text, /\bself-hosted\b/i, `${rel} must not select a self-hosted runner`);
    for (const match of text.matchAll(/^\s*runs-on:\s*(.+?)\s*$/gm)) {
      const target = match[1];
      if (target === "${{ matrix.runner }}") continue;
      assert.ok(ALLOWED_RUNNER_LABELS.has(target), `${rel} uses standard hosted runner label ${JSON.stringify(target)}`);
    }
  }
  const release = read(".github/workflows/release.yml");
  for (const match of release.matchAll(/^\s+runner:\s*(\S+)\s*$/gm)) {
    assert.ok(ALLOWED_RUNNER_LABELS.has(match[1]), `release matrix runner ${JSON.stringify(match[1])} is a standard hosted label`);
  }
});

test("WebKit captures are uploaded only on failure and workflows carry no visual diff gate", () => {
  const webkitScripts = fs
    .readdirSync(path.join(REPO, "scripts/webkit-dom"))
    .filter((name) => name.endsWith(".mjs"))
    .map((name) => [`scripts/webkit-dom/${name}`, read(`scripts/webkit-dom/${name}`)]);
  for (const [rel, text] of [...workflowEntries, ...webkitScripts]) {
    assert.doesNotMatch(text, VISUAL_DIFF_RE, `${rel} must not add a pixel or screenshot diff gate`);
  }
  for (const [rel, text] of workflowEntries) {
    assert.doesNotMatch(text, /measure-rendering-fidelity/, `${rel} keeps the fidelity harness manual and outside the gate`);
  }

  let captureUploads = 0;
  for (const [rel, text] of workflowEntries) {
    const lines = text.split("\n");
    for (let i = 0; i < lines.length; i += 1) {
      if (!lines[i].includes("actions/upload-artifact@")) continue;
      const step = extractStepBlock(lines, i);
      if (!/webkit-dom[^\n]*captures/.test(step)) continue;
      captureUploads += 1;
      assert.match(step, /^\s+if:\s*failure\(\)\s*$/m, `${rel}:${i + 1} uploads WebKit captures only on failure`);
      assert.match(step, /path:\s*\$\{\{\s*runner\.temp\s*\}\}\/webkit-dom/, `${rel}:${i + 1} uploads the WebKit capture directory`);
    }
  }
  assert.equal(captureUploads, 5, "ci.yml (2) and ci-full.yml (3) keep their failure-only WebKit capture uploads");

  const support = read("scripts/webkit-dom/support.mjs");
  assert.match(
    support,
    /const stem = path\.join\(captureDir[\s\S]*?await page\.screenshot\(\{ path: `\$\{stem\}\.png` \}\)\.catch\(\(\) => \{\}\);[\s\S]*?fs\.writeFileSync\(`\$\{stem\}\.txt`/,
    "support.mjs writes screenshot and text captures in the failed-step path",
  );
  assert.ok(fs.existsSync(path.join(REPO, "scripts/measure-rendering-fidelity.mjs")), "numeric fidelity harness remains available");
  assert.ok(fs.existsSync(path.join(REPO, "fixtures/rendering-fidelity/manifest.json")), "fidelity baselines remain versioned");
  assert.match(support, /export async function pixelsAt\(page, points\)/, "step-level pixel assertions remain available");
});

test("push and full gates keep cancellation hygiene and Linux WebKit execution", () => {
  const ci = read(".github/workflows/ci.yml");
  const ciFull = read(".github/workflows/ci-full.yml");
  assert.ok(ci.includes("cancel-in-progress: ${{ github.ref != 'refs/heads/main' }}"), "ci.yml cancels superseded non-main runs only");
  assert.match(ciFull, /^\s{2}cancel-in-progress:\s*false\s*$/m, "ci-full.yml never cancels a concurrent full run");
  const fullWebkit = ciFull.slice(ciFull.indexOf("\n  webkit-dom:\n") + 1);
  const nextJob = fullWebkit.slice(1).search(/\n  [a-z][\w-]*:\n/);
  const webkitJob = nextJob < 0 ? fullWebkit : fullWebkit.slice(0, nextJob + 1);
  assert.match(webkitJob, /^\s{6}fail-fast:\s*false\s*$/m, "one WebKit shard failure does not cancel sibling shards");
  assert.match(webkitJob, /^\s{4}runs-on:\s*ubuntu-22\.04\s*$/m, "WebKit shards stay on the Linux runner after the P0 move");
});

test("PD-681 records the visual diff skip, replacement coverage, and paid-runner revisit trigger", () => {
  const policy = read("docs/policy-decisions.md");
  assert.equal([...policy.matchAll(/^## PD-681:/gm)].length, 1, "PD-681 exists once");
  const start = policy.indexOf("## PD-681:");
  const rest = policy.slice(start + 1);
  const next = rest.search(/\n## /);
  const section = next < 0 ? policy.slice(start) : policy.slice(start, start + 1 + next);
  assert.match(section, /\*\*Status\*\* Decided/);
  for (const token of [
    "비주얼 diff",
    "실패 아티팩트",
    "pixelsAt",
    "measure-rendering-fidelity.mjs",
    "if: failure()",
    "유료 러너",
    "20회",
    "Revisit when",
  ]) {
    assert.ok(section.includes(token), `PD-681 names ${token}`);
  }
  assert.match(section, /취소/);
});
