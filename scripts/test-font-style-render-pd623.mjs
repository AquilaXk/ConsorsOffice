// PD-623: with no Windows/Linux device or reference word processor available, the pending font-style variant
// rendering check is recorded and the current screen contract is pinned: a run is drawn by its PostScript face
// and full font name only, while CSS font-weight and font-style come from the run's own bold/italic flags.
// The shell's style list carries each variant's weight, width and italic, but the run model does not keep them.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));

test("the run draws a variant by face and full name and sets no CSS weight or stretch from the variant", () => {
  const runs = read("crates/consorsoffice-app/ui/doc-runs.js");
  const family = /function familyToCss\(fmt\) \{([\s\S]*?)\n  \}/.exec(runs)?.[1] ?? "";
  assert.match(family, /\[fmt\.face, fmt\.font, fmt\.eastfont\]\.filter\(Boolean\)\.map\(\(name\) => '"' \+ name \+ '"'\)/);
  assert.equal(/fontStretch|font-stretch/.test(runs), false, "the run engine does not set font-stretch");

  const propWrites = (name) => {
    const pattern = name === "fontWeight"
      ? /(?:fontWeight:\s*|\.fontWeight\s*=\s*)([^\n;]+)/g
      : /(?:fontStyle:\s*|\.fontStyle\s*=\s*)([^\n;]+)/g;
    return [...runs.matchAll(pattern)].map((match) => match[1].trim().replace(/,$/, ""));
  };
  assert.deepEqual(propWrites("fontWeight"), ['fmt.bold ? "bold" : ""', 'fmt.bold ? "bold" : ""']);
  assert.deepEqual(propWrites("fontStyle"), ['fmt.italic ? "italic" : ""', 'fmt.italic ? "italic" : ""']);
});

test("the style popup keeps the shell's weight, width and italic metadata but patches only font and face", () => {
  const styles = read("crates/consorsoffice-app/ui/doc-font-styles.js");
  assert.match(styles, /return \{ face, fullName, style, weight: raw\.weight, width: raw\.width, italic: raw\.italic === true \};/);
  assert.match(styles, /return isPlain\(variant\) \? \{ font: group\.family, face: null \} : \{ font: variant\.fullName, face: variant\.face \};/);
  assert.equal(/fontWeight|fontStretch|font-weight|font-stretch/.test(styles), false, "the popup does not map variants to CSS weight or stretch");
});

test("the document model and shell list carry face, weight and width with the current boundaries", () => {
  const document = read("crates/consorsoffice-formats/src/rich_document.rs");
  assert.match(document, /pub font_face: Option<String>/);
  assert.equal(/pub (?:font_)?weight|pub (?:font_)?width|pub font_stretch/.test(document), false, "the model keeps no variant weight or width");

  const shell = read("crates/consorsoffice-desktop/src/font_styles.rs");
  assert.match(shell, /pub weight: u16/);
  assert.match(shell, /pub width: u16/);
  assert.match(shell, /pub italic: bool/);
  assert.match(shell, /const STRETCH_PERCENT: \[u16; 9\] = \[50, 62, 75, 87, 100, 112, 125, 150, 200\];/);
  assert.match(shell, /weight: info\.weight\.0\.clamp\(1, 1000\)/);
});
