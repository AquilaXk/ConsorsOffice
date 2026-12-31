import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UI_DIR = path.join(ROOT, "crates/consorsoffice-app/ui");

const decode = (b64) => Buffer.from(b64, "base64").toString("utf8");
const VENDOR = decode("TWljcm9zb2Z0");
const OFFICE = decode("T2ZmaWNl");
const SHEET_APP = decode("RXhjZWw=");
const SLIDE_APP = decode("UG93ZXJQb2ludA==");
const WORD = decode("V29yZA==");
const VENDOR_KO = decode("66eI7J2ItOuhnOyGjO2UhO2KuA==");
const SHEET_APP_KO = decode("7JeR7IWA");
const SLIDE_APP_KO = decode("7YyM7JuM7x+s7J247Yq4");

const FORBIDDEN_BRAND_PATTERNS = [
  ["vendor", new RegExp(VENDOR)],
  ["office", new RegExp(`(?<![A-Za-z])${OFFICE}(?![A-Za-z])`)],
  ["spreadsheet app", new RegExp(`\\b${SHEET_APP}\\b`)],
  ["presentation app", new RegExp(`\\b${SLIDE_APP}\\b`)],
  ["document app", new RegExp(`\\b${WORD}\\b`)],
  ["vendor ko", new RegExp(VENDOR_KO)],
  ["spreadsheet app ko", new RegExp(SHEET_APP_KO)],
  ["presentation app ko", new RegExp(SLIDE_APP_KO)],
  ["워드 제품 표기", /워드\s*(?:문서|옵션|에서|프로그램|개인|테마|배경|표시|작성)/],
];

const ALLOWED_USER_VISIBLE_LITERALS = [
  {
    text: `${VENDOR.toLowerCase()}/FreeHand (MIT License, Copyright (c) ${VENDOR} Corporation)`,
    reason: "third-party MIT copyright notice required by the license",
  },
  {
    text: `${WORD} 문서 (*.docx)`,
    reason: "DOCX file format name in the DOC options save-format list",
  },
  {
    text: `${WORD} 문서(.doc)로 내보내기`,
    reason: "legacy .doc file format name in the HWP export command",
  },
  {
    text: `Export as ${WORD} document (.doc)`,
    reason: "legacy .doc file format name in the HWP export command",
  },
  {
    text: `Exports an HTML-based .doc document that ${WORD} can open.`,
    reason: "HWP export compatibility notice naming the external application that opens .doc",
  },
  {
    text: `${WORD}가 열 수 있는 HTML 기반 .doc 문서로 내보냅니다.`,
    reason: "HWP export compatibility notice naming the external application that opens .doc",
  },
  {
    text: `"dialog.paraShape.buildExtendedPanel.label.x88aa1c": "${WORD}"`,
    reason: "English translation of the Korean word-unit label 단어, not a product name",
  },
];

const globFiles = (dir, predicate) => {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...globFiles(full, predicate));
    else if (predicate(full)) out.push(full);
  }
  return out;
};

const rel = (full) => path.relative(ROOT, full).split(path.sep).join("/");

function userVisibleFiles() {
  const uiTop = fs.readdirSync(UI_DIR, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.(?:js|html|css)$/.test(entry.name))
    .map((entry) => path.join(UI_DIR, entry.name));
  const chunks = globFiles(path.join(UI_DIR, "chunks"), (full) => full.endsWith(".bundle.js"));
  const hwp = [
    path.join(ROOT, "apps/hwp-studio/index.html"),
    path.join(ROOT, "apps/hwp-studio/src/upstream/i18n/locales/ko.ts"),
    path.join(ROOT, "apps/hwp-studio/src/upstream/i18n/locales/en.ts"),
  ];
  const nativeMenu = [
    path.join(ROOT, "crates/consorsoffice-desktop/src/native_menu.rs"),
    ...globFiles(path.join(ROOT, "crates/consorsoffice-desktop/src/native_menu"), (full) => full.endsWith(".rs")),
  ];
  const docsSite = globFiles(path.join(ROOT, "docs-site/src/content/docs"), (full) => /\.mdx?$/.test(full));
  const readme = path.join(ROOT, "README.md");
  return [...uiTop, ...chunks, ...hwp, ...nativeMenu, ...docsSite, readme]
    .filter((full) => fs.existsSync(full))
    .map(rel)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function withoutAllowedLiterals(text) {
  let rest = text;
  for (const { text: allowed } of ALLOWED_USER_VISIBLE_LITERALS) rest = rest.split(allowed).join("");
  return rest;
}

test("user-visible surfaces carry no reference product brand wording", () => {
  const files = userVisibleFiles();
  assert.ok(files.length > 50, `expected the user-visible surface inventory, got ${files.length}`);
  for (const file of files) {
    const text = withoutAllowedLiterals(fs.readFileSync(path.join(ROOT, file), "utf8"));
    for (const [label, pattern] of FORBIDDEN_BRAND_PATTERNS) {
      const match = pattern.exec(text);
      assert.ok(match === null, `${file} carries forbidden brand wording ${label}: ${match?.[0]}`);
    }
  }
});

test("the brand guard allowlist stays narrow and documents every allowed reference product literal", () => {
  assert.equal(ALLOWED_USER_VISIBLE_LITERALS.length, 7);
  for (const entry of ALLOWED_USER_VISIBLE_LITERALS) {
    assert.ok(entry.text.length > 0 && entry.reason.length > 0, "each allowed literal has text and a reason");
  }
  const hits = new Map(ALLOWED_USER_VISIBLE_LITERALS.map(({ text }) => [text, 0]));
  for (const file of userVisibleFiles()) {
    const text = fs.readFileSync(path.join(ROOT, file), "utf8");
    for (const [allowed] of hits) {
      const parts = text.split(allowed).length - 1;
      hits.set(allowed, hits.get(allowed) + parts);
    }
  }
  for (const [allowed, count] of hits) assert.ok(count > 0, `stale allowlist entry: ${allowed}`);
});
