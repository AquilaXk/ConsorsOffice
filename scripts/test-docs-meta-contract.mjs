import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { ROOT_META_DOCS, checkDocsMeta } from "./docs-meta-contract.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const FIXTURE_FILES = {
  "README.md": [
    "# Demo",
    "",
    "![아이콘](icon.png)",
    "",
    "[다운로드](#다운로드)",
    "[가이드](docs/guide.md#시작)",
    "[CONTRIBUTING.md](CONTRIBUTING.md)",
    "[SECURITY.md](SECURITY.md)",
    "[LICENSE](LICENSE)",
    "[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)",
    "",
    "Rust는 `.github/rust-toolchain-version`의 `1.2.3`, Node.js는 `.nvmrc`의 `22`를 씁니다.",
    "",
    "```sh",
    "node scripts/check.mjs",
    "node --test scripts/test-*.mjs",
    "cargo run -p app-pkg",
    "```",
    "",
    "`check.mjs`",
    "",
    "## 다운로드",
    "",
    '<a href="LICENSE"><img src="https://example.invalid/badge.svg" alt="License Apache-2.0" /></a>',
    "License-Apache--2.0",
    "",
    "[Apache-2.0](LICENSE)",
    "",
  ].join("\n"),
  "CONTRIBUTING.md": [
    "# 기여 안내",
    "",
    "- 보안 문제는 [SECURITY.md](SECURITY.md)를 이용합니다.",
    "- type: `feat`, `fix`, `chore`, `revert`",
    "- 전환: `[Feat]`, `[Fix]`, `[Chore]`",
    "",
  ].join("\n"),
  "SECURITY.md": [
    "# Security Policy",
    "",
    "| Version | Supported |",
    "| :--- | :--- |",
    "| `1.2.x` (latest `main`) | Yes |",
    "",
  ].join("\n"),
  LICENSE: [
    "",
    "                                 Apache License",
    "                           Version 2.0, January 2004",
    "",
    "   TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION",
    "",
    "   1. Definitions.",
    "",
    "   END OF TERMS AND CONDITIONS",
    "",
    "   APPENDIX: How to apply the Apache License to your work.",
    "",
    "   Copyright 2026 Tester",
    "",
  ].join("\n"),
  NOTICE: [
    "Demo",
    "Copyright 2026 Tester",
    "",
    "This product is licensed under the Apache License, Version 2.0 (see LICENSE).",
    "Sources and licenses of third-party code are listed in THIRD_PARTY_NOTICES.md.",
    "",
  ].join("\n"),
  "THIRD_PARTY_NOTICES.md": "# Third-party notices\n",
  "Cargo.toml": [
    "[workspace]",
    'members = ["crates/app-pkg"]',
    "",
    "[workspace.package]",
    'version = "1.2.3"',
    'license = "Apache-2.0"',
    "",
  ].join("\n"),
  "crates/app-pkg/Cargo.toml": "[package]\nname = \"app-pkg\"\n",
  "apps/quicklook/rust/Cargo.toml": "[package]\nname = \"quicklook\"\nlicense = \"Apache-2.0\"\n",
  ".github/rust-toolchain-version": "1.2.3\n",
  ".nvmrc": "22\n",
  "docs/guide.md": "# 가이드\n\n## 시작\n",
  "icon.png": "fixture icon\n",
  "scripts/check.mjs": "// fixture script\n",
  "scripts/test-sample.mjs": "// fixture test\n",
  "scripts/check-commit-messages.mjs": [
    'const TYPES = new Set(["feat", "fix", "chore", "revert"]);',
    "const LEGACY = /^\\[(?:Feat|Fix|Chore)\\] \\S/;",
    "",
  ].join("\n"),
};

function withFixture(overrides, callback) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "docs-meta-contract-"));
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

test("root meta documents satisfy the contract", () => {
  for (const rel of ROOT_META_DOCS) {
    assert.ok(fs.statSync(path.join(REPO, rel)).size > 0, `${rel} exists and is not empty`);
  }
  assert.deepEqual(checkDocsMeta(REPO), []);
});

test("a complete fixture passes, while missing meta documents and cross-links fail", () => {
  withFixture({}, (root) => assert.deepEqual(checkDocsMeta(root), []));

  withFixture({ NOTICE: null }, (root) => {
    assert.ok(checkDocsMeta(root).some((problem) => problem.includes("NOTICE: required root meta document is missing")));
  });

  withFixture({ "CONTRIBUTING.md": FIXTURE_FILES["CONTRIBUTING.md"].replace("[SECURITY.md](SECURITY.md)", "SECURITY.md") }, (root) => {
    assert.ok(checkDocsMeta(root).some((problem) => problem === "CONTRIBUTING.md: missing link to SECURITY.md"));
  });

  withFixture(replaceIn("README.md", "[SECURITY.md](SECURITY.md)", "SECURITY.md"), (root) => {
    assert.ok(checkDocsMeta(root).some((problem) => problem === "README.md: missing link to SECURITY.md"));
  });

  withFixture({ "NOTICE": FIXTURE_FILES.NOTICE.replace("THIRD_PARTY_NOTICES.md", "notices.txt") }, (root) => {
    assert.ok(checkDocsMeta(root).some((problem) => problem === "NOTICE: missing reference to THIRD_PARTY_NOTICES.md"));
  });
});

test("broken relative links, anchors, images and escaped paths are reported", () => {
  withFixture(replaceIn("README.md", "docs/guide.md#시작", "docs/guide.md#없음"), (root) => {
    assert.ok(checkDocsMeta(root).some((problem) => problem.includes('missing anchor "#없음" in docs/guide.md')));
  });

  withFixture({ "README.md": FIXTURE_FILES["README.md"].replaceAll("icon.png", "missing.png") }, (root) => {
    const problems = checkDocsMeta(root);
    assert.ok(problems.some((problem) => problem.includes('missing link target "missing.png"')));
  });

  withFixture({ "README.md": `${FIXTURE_FILES["README.md"]}\n[밖](../outside.md)\n` }, (root) => {
    assert.ok(checkDocsMeta(root).some((problem) => problem.includes('escapes repository root')));
  });
});

test("missing scripts, wildcard matches and cargo packages fail closed", () => {
  withFixture({ "README.md": `${FIXTURE_FILES["README.md"]}\n\`\`\`sh\nnode scripts/missing.mjs\n\`\`\`\n` }, (root) => {
    assert.ok(checkDocsMeta(root).some((problem) => problem === 'README.md: missing referenced path "scripts/missing.mjs"'));
  });

  withFixture({ "README.md": `${FIXTURE_FILES["README.md"]}\n\`missing-tool.mjs\`\n` }, (root) => {
    assert.ok(checkDocsMeta(root).some((problem) => problem === 'README.md: missing referenced script "scripts/missing-tool.mjs"'));
  });

  withFixture({ "scripts/test-sample.mjs": null }, (root) => {
    assert.ok(checkDocsMeta(root).some((problem) => problem === 'README.md: path pattern "scripts/test-*.mjs" matches no file'));
  });

  withFixture({ "README.md": `${FIXTURE_FILES["README.md"]}\n\`\`\`sh\ncargo run -p missing-pkg\n\`\`\`\n` }, (root) => {
    assert.ok(checkDocsMeta(root).some((problem) => problem === 'README.md: cargo command references missing package "missing-pkg"'));
  });
});

test("supported version, pinned tool versions and license/copyright drift fail", () => {
  withFixture(replaceIn("SECURITY.md", "1.2.x", "1.0.x"), (root) => {
    assert.ok(checkDocsMeta(root).some((problem) => problem === 'SECURITY.md: supported version "1.0.x" must match workspace 1.2.x'));
  });

  withFixture(replaceIn("README.md", "`1.2.3`", "`1.2.4`"), (root) => {
    assert.ok(checkDocsMeta(root).some((problem) => problem.includes("README.md: Rust version")));
  });

  withFixture(replaceIn("README.md", "`22`", "`20`"), (root) => {
    assert.ok(checkDocsMeta(root).some((problem) => problem.includes("README.md: Node.js version")));
  });

  withFixture({ LICENSE: FIXTURE_FILES.LICENSE.replace("END OF TERMS AND CONDITIONS", "END") }, (root) => {
    assert.ok(checkDocsMeta(root).some((problem) => problem.includes("LICENSE: missing Apache-2.0 text marker")));
  });

  withFixture(replaceIn("NOTICE", "Apache License, Version 2.0", "MIT"), (root) => {
    assert.ok(checkDocsMeta(root).some((problem) => problem === "NOTICE: license statement must name Apache License, Version 2.0"));
  });

  withFixture(replaceIn("NOTICE", "Copyright 2026 Tester", "Copyright 2025 Tester"), (root) => {
    assert.ok(checkDocsMeta(root).some((problem) => problem.includes("LICENSE: copyright line must match NOTICE")));
  });

  withFixture({ "apps/quicklook/rust/Cargo.toml": "[package]\nname = \"quicklook\"\nlicense = \"MIT\"\n" }, (root) => {
    assert.ok(checkDocsMeta(root).some((problem) => problem.includes('apps/quicklook/rust/Cargo.toml: license "MIT" must match workspace license "Apache-2.0"')));
  });
});

test("CONTRIBUTING commit types and legacy prefixes stay synced with the commit guard", () => {
  withFixture(replaceIn("CONTRIBUTING.md", ", `revert`", ""), (root) => {
    assert.ok(checkDocsMeta(root).some((problem) => problem.startsWith("CONTRIBUTING.md: commit types")));
  });

  withFixture(replaceIn("CONTRIBUTING.md", "`[Fix]`, ", ""), (root) => {
    assert.ok(checkDocsMeta(root).some((problem) => problem === "CONTRIBUTING.md: missing legacy commit prefix [Fix] allowed by guard"));
  });
});
