import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { auditDocsLinks, githubHeadingSlug, markdownHeadingSlugs } from "./docs-link-contract.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function withDocs(files, callback) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "docs-link-contract-"));
  try {
    for (const [rel, content] of Object.entries(files)) {
      const full = path.join(root, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content);
    }
    return callback(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test("heading anchors match rendered Markdown slugs and duplicate headings get suffixes", () => {
  assert.equal(
    githubHeadingSlug("1. macOS 네이티브 Swift 6 + SwiftUI/AppKit 하이브리드 아키텍처 채택"),
    "1-macos-네이티브-swift-6--swiftuiappkit-하이브리드-아키텍처-채택",
  );
  assert.equal(githubHeadingSlug("25. 수직 눈금자(`0..24cm`)·수식 연산자(`+`/`%`)/`ISBLANK`"), "25-수직-눈금자024cm수식-연산자isblank");
  const slugs = markdownHeadingSlugs("# 같은 제목\n\n## 같은 제목\n\n```md\n# 코드 안 제목\n```\n");
  assert.deepEqual([...slugs].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)), ["같은-제목", "같은-제목-1"]);
});

test("every docs markdown link, anchor and image path resolves", () => {
  const audit = auditDocsLinks(REPO);
  assert.deepEqual(audit.problems, []);
  assert.ok(audit.files.length >= 20);
  assert.ok(audit.files.includes("docs/policy-decisions.md"));
  assert.ok(audit.files.includes("docs/parity/doc.md"));
  assert.ok(audit.files.includes("docs/releases/v0.3.0.md"));
  assert.ok(audit.links.length >= 45);
  const tocLinks = audit.links.filter((link) => link.file === "docs/policy-decisions.md" && link.target.startsWith("#"));
  assert.equal(tocLinks.length, 25);
  assert.ok(audit.links.some((link) => link.file === "docs/parity/slide.md" && link.target === "sheet.md#출처"));
});

test("missing files, anchors and images are reported with file and line", () => {
  withDocs(
    {
      "docs/a.md": "# 제목\n\n[ok](b.md#대상)\n![missing](images/none.png)\n[bad](b.md#없음)\n",
      "docs/b.md": "# 대상\n",
    },
    (root) => {
      const audit = auditDocsLinks(root);
      assert.equal(audit.problems.length, 2);
      assert.ok(audit.problems.some((problem) => problem.startsWith("docs/a.md:4:") && problem.includes('missing image target "images/none.png"')));
      assert.ok(audit.problems.some((problem) => problem.startsWith("docs/a.md:5:") && problem.includes('missing anchor "#없음" in docs/b.md')));
      assert.equal(audit.links.length, 3);
    },
  );
});

test("malformed link syntax, broken references and escaping paths fail closed", () => {
  withDocs(
    {
      "docs/a.md": [
        "# 제목",
        "[unclosed](b.md",
        "[empty]()",
        "[bad-title](b.md trailing)",
        "[encoded](b%ZZ.md)",
        "[escaped](../../outside.md)",
        "[ref][missing]",
        "[same](#없는-제목)",
        "[dup][x]",
        "[x]: b.md",
        "[x]: b.md",
        "",
      ].join("\n"),
      "docs/b.md": "# 제목\n",
    },
    (root) => {
      const problems = auditDocsLinks(root).problems;
      const has = (pattern) => assert.ok(problems.some((problem) => pattern.test(problem)), `${pattern}: ${problems.join(" | ")}`);
      has(/docs\/a\.md:2: unclosed link destination/);
      has(/docs\/a\.md:3: empty link destination/);
      has(/docs\/a\.md:4: malformed link title/);
      has(/docs\/a\.md:5: invalid percent-encoding/);
      has(/docs\/a\.md:6: link target escapes repository root/);
      has(/docs\/a\.md:7: undefined reference label "missing"/);
      has(/docs\/a\.md:8: missing anchor "#없는-제목"/);
      has(/docs\/a\.md:11: duplicate reference label "x"/);
    },
  );
});

test("code spans, fenced blocks, encoded anchors, references and HTML links are handled", () => {
  withDocs(
    {
      "docs/a.md": [
        "# 제목 A",
        "",
        "`[문구](없는.md)` and `<img src=\"없는.png\">` are code.",
        "",
        "~~~md",
        "[가짜](없는.md)",
        "~~~",
        "",
        "[encoded](b.md#%EC%A0%9C%EB%AA%A9-a)",
        "[ref][표]",
        "[표]: b.md#제목-a-1",
        "<a href=\"b.md\">b</a>",
        "<img src=\"images/pic.svg\" alt=\"p\">",
        "",
      ].join("\n"),
      "docs/b.md": "# 제목 A\n\n## 제목 A\n",
      "docs/images/pic.svg": "<svg xmlns=\"http://www.w3.org/2000/svg\"/>\n",
    },
    (root) => {
      const audit = auditDocsLinks(root);
      assert.deepEqual(audit.problems, []);
      assert.ok(audit.links.some((link) => link.syntax === "reference" && link.target === "b.md#제목-a-1"));
      assert.ok(audit.links.some((link) => link.syntax === "html" && link.kind === "image" && link.target === "images/pic.svg"));
      assert.equal(audit.links.filter((link) => link.kind === "link").length, 4);
    },
  );
});
