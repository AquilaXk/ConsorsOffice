import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { auditDocsDir } from "./docs-dir-contract.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const TOP_DOCS = [
  "DEVELOPMENT.md",
  "architecture.md",
  "design-system.md",
  "forecast-ets-cleanroom.md",
  "format-support.md",
  "keyboard-shortcuts.md",
  "office-parity.md",
  "performance.md",
  "policy-decisions.md",
  "product-spec.md",
  "rhwp-integration-design.md",
  "sheet-function-parity.md",
];
const SUBDIRS = ["images/", "media-src/", "parity/", "releases/"];

function architectureWithTree(omit = [], extra = []) {
  const tree = [
    "```text",
    "ConsorsOffice/",
    "├── docs/",
    ...TOP_DOCS.filter((name) => !omit.includes(name)).map((name) => `│   ├── ${name}  # 문서`),
    ...extra.map((name) => `│   ├── ${name}  # 문서`),
    ...SUBDIRS.filter((name) => !omit.includes(name)).map((name) => `│   ├── ${name}  # 디렉터리`),
    "└── .github/",
    "```",
  ];
  return `# 시스템 아키텍처\n\n${tree.join("\n")}\n`;
}

function fixtureFiles() {
  const links = TOP_DOCS
    .filter((name) => name !== "DEVELOPMENT.md")
    .map((name) => `[${name}](${name})`)
    .join(" ");
  return {
    "README.md": "[개발 문서](docs/DEVELOPMENT.md)\n",
    "docs/DEVELOPMENT.md": `# 개발 문서\n\n${links}\n\n![아이콘](images/icon.svg)\n`,
    "docs/architecture.md": architectureWithTree(),
    "docs/design-system.md": "# 디자인 시스템\n",
    "docs/forecast-ets-cleanroom.md": "# 클린룸 명세\n",
    "docs/format-support.md": "# 포맷 지원\n",
    "docs/keyboard-shortcuts.md": "# 키보드 단축키\n",
    "docs/office-parity.md": "# 공식 메뉴 대조표\n\n[문서](parity/doc.md)\n",
    "docs/performance.md": "# 성능\n",
    "docs/policy-decisions.md": "# Policy Decisions\n",
    "docs/product-spec.md": "# 제품 명세\n",
    "docs/rhwp-integration-design.md": "# 통합 설계\n",
    "docs/sheet-function-parity.md": "# 시트 함수 비교\n",
    "docs/images/icon.svg": '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"></svg>\n',
    "docs/media-src/README.md": "# 매체 원본\n\n| 파일 | 쓰임 |\n| --- | --- |\n| `sample.csv` | 예시 |\n",
    "docs/media-src/sample.csv": "이름,값\n가,1\n",
    "docs/parity/doc.md": "# 문서 대조표\n\n[요약](../office-parity.md)\n",
    "docs/releases/v0.3.0.md": "## 변경 사항\n\n- 바뀜\n\n## Changes\n\n- Changed\n",
  };
}

function write(root, rel, content) {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

function withFixture(options, callback) {
  const { files = {}, remove = [], untracked = {}, missingOnDisk = [] } = options;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "docs-dir-contract-"));
  try {
    const base = fixtureFiles();
    for (const rel of remove) delete base[rel];
    for (const [rel, content] of Object.entries(files)) base[rel] = content;
    const trackedFiles = [...new Set([...Object.keys(base), ...missingOnDisk])].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    for (const [rel, content] of Object.entries(base)) write(root, rel, content);
    for (const [rel, content] of Object.entries(untracked)) write(root, rel, content);
    return callback(root, trackedFiles);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const auditFixture = (options = {}) =>
  withFixture(options, (root, trackedFiles) => auditDocsDir(root, { trackedFiles }));

test("the repository docs directory satisfies the tracked, index, reference and media contract", () => {
  const audit = auditDocsDir(REPO);
  assert.deepEqual(audit.problems, []);
  assert.equal(audit.summary.trackedFiles, 28);
  assert.equal(audit.summary.diskFiles, 28);
  assert.equal(audit.summary.markdownFiles, 24);
  assert.equal(audit.summary.releaseNotes, 5);
  assert.equal(audit.summary.mediaFiles, 2);
  assert.equal(audit.summary.imageFiles, 3);
  assert.equal(audit.summary.parityFiles, 5);
  assert.equal(audit.summary.orphanDocuments, 0);
  assert.ok(audit.summary.referenceCount >= 20, `resolved ${audit.summary.referenceCount} docs references`);
});

test("a clean minimal docs fixture passes every contract check", () => {
  const audit = auditFixture();
  assert.deepEqual(audit.problems, []);
  assert.equal(audit.summary.trackedFiles, 17);
  assert.equal(audit.summary.diskFiles, 17);
  assert.equal(audit.summary.releaseNotes, 1);
  assert.equal(audit.summary.mediaFiles, 1);
  assert.equal(audit.summary.orphanDocuments, 0);
});

test("tracked and disk drift plus empty, invalid and malformed files fail closed", () => {
  const audit = auditFixture({
    files: {
      "docs/blank.md": "   \n\n",
      "docs/invalid-utf8.md": Buffer.from([0xff, 0xfe]),
      "docs/bom.md": "\uFEFF# 제목\n",
      "docs/bad-fence.md": "# 제목\n\n```md\n[링크](missing.md)\n",
      "docs/images/bad.svg": "not svg\n",
      "docs/media-src/bad.csv": "a,b\n1\n",
    },
    remove: ["docs/design-system.md"],
    missingOnDisk: ["docs/design-system.md"],
    untracked: { "docs/untracked.md": "# 추적 안 함\n" },
  });
  const has = (text) => assert.ok(audit.problems.some((problem) => problem.includes(text)), `${text}: ${audit.problems.join(" | ")}`);
  has("docs/design-system.md: tracked in Git but missing on disk");
  has("missing required docs file: docs/design-system.md");
  has("docs/untracked.md: on disk but not tracked by Git");
  has("docs/blank.md: whitespace-only text file");
  has("docs/invalid-utf8.md: invalid UTF-8 text");
  has("docs/bom.md: UTF-8 BOM is not allowed");
  has("docs/bad-fence.md: unclosed fenced code block");
  has("docs/images/bad.svg: malformed SVG document");
  has("docs/media-src/bad.csv:2: CSV row has 1 columns, expected 2");
});

test("missing references, orphan documents, manifest drift and release schema fail closed", () => {
  const base = fixtureFiles();
  const audit = auditFixture({
    files: {
      "scripts/broken-ref.mjs": 'export const target = "docs/missing-from-code.md";\n',
      "scripts/fixture-refs.mjs": 'export const a = "docs/a.md";\nexport const b = `docs/releases/v${VERSION}.md`;\n',
      "docs/DEVELOPMENT.md": `${base["docs/DEVELOPMENT.md"]}\n\`docs/ghost.md\`\n`,
      "docs/architecture.md": architectureWithTree(["keyboard-shortcuts.md"], ["ghost.md"]),
      "docs/orphan.md": "# 고아 문서\n\n본문\n",
      "docs/parity/extra.md": "# 추가 대조표\n",
      "docs/media-src/README.md": "# 매체 원본\n\n| 파일 | 쓰임 |\n| --- | --- |\n| `sample.csv` | 예시 |\n| `missing.csv` | 없음 |\n",
      "docs/media-src/extra.csv": "a,b\n1,2\n",
      "docs/releases/v0.3.0.md": "## 변경 사항\n\n- 바뀜\n",
      "docs/releases/bad-name.md": "## 변경 사항\n\n- 바뀜\n\n## Changes\n\n- Changed\n",
    },
  });
  const has = (text) => assert.ok(audit.problems.some((problem) => problem.includes(text)), `${text}: ${audit.problems.join(" | ")}`);
  has("scripts/broken-ref.mjs: referenced docs path docs/missing-from-code.md is missing");
  has("docs/DEVELOPMENT.md: referenced docs path docs/ghost.md is missing");
  has("docs/orphan.md: orphan document is not referenced by any tracked file");
  has("docs/parity/extra.md: orphan parity document is not in PARITY_APPS");
  has("docs/architecture.md: docs/ directory tree omits keyboard-shortcuts.md");
  has("docs/architecture.md: docs/ directory tree lists missing file ghost.md");
  has("docs/media-src/README.md: manifest entry missing.csv is missing on disk");
  has("docs/media-src/README.md: media file extra.csv is not listed in the manifest");
  has('docs/releases/v0.3.0.md: missing "## Changes" section');
  has("docs/releases/bad-name.md: release note name must match v<MAJOR>.<MINOR>.<PATCH>.md");
  assert.ok(!audit.problems.some((problem) => problem.includes("docs/a.md")), "fixture pseudo-paths are ignored");
  assert.ok(!audit.problems.some((problem) => problem.includes("docs/releases/v${VERSION}")), "templated release note paths are ignored");
});
