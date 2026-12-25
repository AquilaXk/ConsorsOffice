import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { checkContributingSecurity } from "./contributing-security-contract.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const FIXTURE_FILES = {
  "README.md": [
    "# Demo",
    "",
    '[가이드](docs/guide.md#시작)',
    '![아이콘](icon.png)',
    '[CONTRIBUTING.md](CONTRIBUTING.md)',
    '[SECURITY.md](SECURITY.md)',
    '[이슈 양식](https://example.invalid/o/r/issues/new/choose)',
    '[Discussions](https://example.invalid/o/r/discussions)',
    "",
    "버그 신고와 기능 요청은 이슈 양식으로 받습니다. PR은 받지 않습니다.",
    "",
    "## 시작하기",
    "",
    "Rust는 `.github/rust-toolchain-version`의 `1.2.3`, Node.js는 `.nvmrc`의 `22`를 씁니다.",
    "",
    "```sh",
    "node scripts/check.mjs",
    "node --test scripts/test-*.mjs",
    "cargo run -p app-pkg",
    "cargo test --workspace --exclude app-pkg",
    "```",
    "",
    "`check.mjs`",
    "",
  ].join("\n"),
  "CONTRIBUTING.md": [
    "# 기여 안내",
    "",
    "- 이슈는 버그 신고와 기능 요청, 두 양식으로 받습니다. [이슈 양식](https://example.invalid/o/r/issues/new/choose)에서 고르세요. PR은 받지 않습니다.",
    "- 보안 문제는 [SECURITY.md](SECURITY.md)의 비공개 신고를 이용해 주세요.",
    "- 질문은 [Discussions](https://example.invalid/o/r/discussions)에 올려 주세요.",
    "- type: `feat`, `fix`, `chore`",
    "- 전환 기간에는 기존 `[Feat]`·`[Fix]` 접두사의 한국어 제목도 허용합니다.",
    "",
    "This is a personal project. Issues are accepted only through the two issue forms, bug report and feature request; blank issues are not accepted. Pull requests are not accepted. Report security problems privately as described in [SECURITY.md](SECURITY.md).",
    "",
  ].join("\n"),
  "SECURITY.md": [
    "# Security Policy",
    "",
    "## Supported Versions",
    "",
    "| Version | Supported |",
    "| :--- | :--- |",
    "| `1.2.x` (latest `main`) | Yes |",
    "",
    "## Security Architecture & Invariants",
    "",
    "Corrupted streams return explicit typed errors (`ConsorsOfficeError`).",
    "",
    "## Reporting a Vulnerability",
    "",
    "Please report suspected vulnerabilities privately via [advisories](https://example.invalid/o/r/security/advisories/new) rather than opening a public issue containing exploit payloads.",
    "",
  ].join("\n"),
  ".github/ISSUE_TEMPLATE/config.yml": [
    "blank_issues_enabled: false",
    "contact_links:",
    "  - name: Discussions",
    "    url: https://example.invalid/o/r/discussions",
    "  - name: Security",
    "    url: https://example.invalid/o/r/security/advisories/new",
    "",
  ].join("\n"),
  "Cargo.toml": [
    "[workspace]",
    'members = ["crates/app-pkg"]',
    "",
    "[workspace.package]",
    'version = "1.2.3"',
    "",
  ].join("\n"),
  "crates/app-pkg/Cargo.toml": [
    "[package]",
    'name = "app-pkg"',
    "",
  ].join("\n"),
  "crates/consorsoffice-formats/src/error.rs": "pub enum ConsorsOfficeError {}\n",
  ".github/rust-toolchain-version": "1.2.3\n",
  ".nvmrc": "22\n",
  "docs/guide.md": "# 가이드\n\n## 시작\n",
  "icon.png": "fixture icon\n",
  "scripts/check.mjs": "// fixture script\n",
  "scripts/test-sample.mjs": "// fixture test\n",
  "scripts/check-commit-messages.mjs": [
    'const TYPES = new Set(["feat", "fix", "chore"]);',
    "const LEGACY = /^\\[(?:Feat|Fix)\\] \\S/;",
    "",
  ].join("\n"),
};

function withFixture(overrides, callback) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "contributing-security-contract-"));
  try {
    const files = { ...FIXTURE_FILES, ...overrides };
    for (const [rel, content] of Object.entries(files)) {
      if (content === null) continue;
      const full = path.join(root, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content);
    }
    return callback(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const replaceIn = (rel, from, to) => ({ [rel]: FIXTURE_FILES[rel].replace(from, to) });

test("the contribution and security guides satisfy the reference contract", () => {
  assert.deepEqual(checkContributingSecurity(REPO), []);
});

test("a complete fixture passes, while missing guides and broken references fail", () => {
  withFixture({}, (root) => assert.deepEqual(checkContributingSecurity(root), []));

  withFixture({ "CONTRIBUTING.md": null }, (root) => {
    assert.ok(checkContributingSecurity(root).includes("CONTRIBUTING.md: guide document is missing"));
  });

  withFixture(replaceIn("README.md", "docs/guide.md#시작", "docs/guide.md#없음"), (root) => {
    assert.ok(checkContributingSecurity(root).includes('README.md: missing anchor "#없음" in docs/guide.md'));
  });

  withFixture(replaceIn("README.md", "![아이콘](icon.png)", "![아이콘](missing.png)"), (root) => {
    assert.ok(checkContributingSecurity(root).includes('README.md: missing local link target "missing.png"'));
  });

  withFixture({ "README.md": `${FIXTURE_FILES["README.md"]}\n[밖](../outside.md)\n` }, (root) => {
    assert.ok(checkContributingSecurity(root).some((problem) => problem.includes("escapes the repository")));
  });
});

test("missing scripts, wildcard matches, repository paths and cargo packages fail", () => {
  withFixture({ "README.md": `${FIXTURE_FILES["README.md"]}\n\`\`\`sh\nnode scripts/missing.mjs\n\`\`\`\n` }, (root) => {
    assert.ok(checkContributingSecurity(root).includes('README.md: missing referenced path "scripts/missing.mjs"'));
  });

  withFixture({ "README.md": `${FIXTURE_FILES["README.md"]}\n\`missing-tool.mjs\`\n` }, (root) => {
    assert.ok(checkContributingSecurity(root).includes('README.md: missing referenced script "scripts/missing-tool.mjs"'));
  });

  withFixture({ "scripts/test-sample.mjs": null }, (root) => {
    assert.ok(checkContributingSecurity(root).includes('README.md: path pattern "scripts/test-*.mjs" matches no file'));
  });

  withFixture({ "docs/guide.md": null }, (root) => {
    const problems = checkContributingSecurity(root);
    assert.ok(problems.some((problem) => problem.includes('missing referenced path "docs/guide.md"')));
    assert.ok(problems.some((problem) => problem.includes('missing local link target "docs/guide.md#시작"')));
  });

  withFixture(replaceIn("README.md", "cargo run -p app-pkg", "cargo run -p missing-pkg"), (root) => {
    assert.ok(checkContributingSecurity(root).includes('README.md: cargo command names missing package "missing-pkg"'));
  });

  withFixture(replaceIn("README.md", "--exclude app-pkg", "--exclude missing-pkg"), (root) => {
    assert.ok(checkContributingSecurity(root).includes('README.md: cargo command excludes missing package "missing-pkg"'));
  });
});

test("supported version, typed error and reporting guidance stay aligned", () => {
  withFixture(replaceIn("SECURITY.md", "1.2.x", "1.0.x"), (root) => {
    assert.ok(checkContributingSecurity(root).includes('SECURITY.md: supported version "1.0.x" must match workspace 1.2.x'));
  });

  withFixture(replaceIn("SECURITY.md", "https://example.invalid/o/r/security/advisories/new", "https://example.invalid/o/r/security/advisories/old"), (root) => {
    assert.ok(checkContributingSecurity(root).includes("SECURITY.md: private reporting link must match the issue config"));
  });

  withFixture(replaceIn("SECURITY.md", "rather than opening a public issue ", ""), (root) => {
    assert.ok(checkContributingSecurity(root).includes("SECURITY.md: reporting section must steer away from a public issue"));
  });

  withFixture({ "crates/consorsoffice-formats/src/error.rs": "pub enum OtherError {}\n" }, (root) => {
    assert.ok(checkContributingSecurity(root).includes("crates/consorsoffice-formats/src/error.rs: ConsorsOfficeError is missing"));
  });

  withFixture(replaceIn("README.md", "[이슈 양식](https://example.invalid/o/r/issues/new/choose)", "[이슈 양식](https://example.invalid/o/r/issues/new)"), (root) => {
    assert.ok(checkContributingSecurity(root).includes("CONTRIBUTING.md and README.md: issue form link must match the repository"));
  });

  withFixture(replaceIn("CONTRIBUTING.md", "[Discussions](https://example.invalid/o/r/discussions)", "[Discussions](https://example.invalid/o/r/discussions/)"), (root) => {
    assert.ok(checkContributingSecurity(root).includes("CONTRIBUTING.md and README.md: discussions link must match the issue config"));
  });

  withFixture(replaceIn(".github/ISSUE_TEMPLATE/config.yml", "/discussions", "/discussions/categories/q-a"), (root) => {
    assert.deepEqual(checkContributingSecurity(root), []);
  });

  withFixture(replaceIn(".github/ISSUE_TEMPLATE/config.yml", "/discussions", "/discussions/categories/---"), (root) => {
    assert.ok(checkContributingSecurity(root).includes(".github/ISSUE_TEMPLATE/config.yml: discussions link is missing"));
  });

  withFixture(replaceIn(".github/ISSUE_TEMPLATE/config.yml", "https://example.invalid/o/r/discussions", "https://example.invalid/o/r#readme"), (root) => {
    assert.ok(checkContributingSecurity(root).includes(".github/ISSUE_TEMPLATE/config.yml: discussions link is missing"));
  });

  withFixture(replaceIn("README.md", "[SECURITY.md](SECURITY.md)", "SECURITY.md"), (root) => {
    assert.ok(checkContributingSecurity(root).includes("CONTRIBUTING.md and README.md: must link SECURITY.md"));
  });

  withFixture(replaceIn("CONTRIBUTING.md", "PR은 받지 않습니다.", ""), (root) => {
    assert.ok(checkContributingSecurity(root).includes('CONTRIBUTING.md: missing issue guidance "PR은 받지 않습니다."'));
  });

  withFixture(replaceIn("CONTRIBUTING.md", "bug report and feature request", "bug report only"), (root) => {
    assert.ok(checkContributingSecurity(root).includes('CONTRIBUTING.md: missing English issue guidance "bug report and feature request"'));
  });
});

test("CONTRIBUTING commit types and legacy prefixes stay synced with the commit guard", () => {
  withFixture(replaceIn("CONTRIBUTING.md", ", `chore`", ""), (root) => {
    assert.ok(checkContributingSecurity(root).some((problem) => problem.startsWith("CONTRIBUTING.md: commit types must match")));
  });

  withFixture(replaceIn("CONTRIBUTING.md", "·`[Fix]`", ""), (root) => {
    assert.ok(checkContributingSecurity(root).some((problem) => problem.startsWith("CONTRIBUTING.md: legacy prefixes must match")));
  });
});

test("README pinned Rust and Node.js versions are checked against repository pins", () => {
  withFixture(replaceIn("README.md", "`1.2.3`", "`1.2.4`"), (root) => {
    assert.ok(checkContributingSecurity(root).some((problem) => problem.startsWith("README.md: Rust version 1.2.4 does not match")));
  });

  withFixture(replaceIn("README.md", "`22`를", "`20`를"), (root) => {
    assert.ok(checkContributingSecurity(root).some((problem) => problem.startsWith("README.md: Node.js version 20 does not match")));
  });

  withFixture(replaceIn("README.md", "Rust는 `.github/rust-toolchain-version`의 `1.2.3`, Node.js는 `.nvmrc`의 `22`를 씁니다.", ""), (root) => {
    assert.ok(checkContributingSecurity(root).includes("README.md: missing pinned Rust/Node.js version guidance"));
  });
});
