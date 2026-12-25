import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { findIntakeViolations } from "./intake-rules.mjs";
import {
  checkGithubMeta,
  parseYamlSubset,
  validateActionConfig,
  validateDiscussionForm,
  validateFundingConfig,
  validateIssueConfig,
  validateIssueForm,
  validateReleaseConfig,
} from "./github-meta-contract.mjs";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const FORMS = [
  ".github/ISSUE_TEMPLATE/bug_report.yml",
  ".github/ISSUE_TEMPLATE/config.yml",
  ".github/DISCUSSION_TEMPLATE/q-a.yml",
];

test("allows the bug report issue form, the config and CONTRIBUTING", () => {
  assert.deepEqual(findIntakeViolations([...FORMS, "CONTRIBUTING.md"]), []);
});

test("requires the bug report and Q&A discussion forms", () => {
  for (const missing of [FORMS[0], FORMS[2]]) {
    const problems = findIntakeViolations(FORMS.filter((path) => path !== missing));
    assert.equal(problems.length, 1);
    assert.match(problems[0], /required (issue|discussion) form is missing/);
  }
});

test("rejects other issue forms, feature request form, dependabot config, pull request templates and label configuration", () => {
  const bad = [
    ".github/ISSUE_TEMPLATE/feature_request.yml",
    ".github/ISSUE_TEMPLATE/question.yml",
    ".github/PULL_REQUEST_TEMPLATE.md",
    "docs/pull_request_template.md",
    ".github/PULL_REQUEST_TEMPLATE/default.md",
    ".github/labels.yml",
    ".github/labeler.yaml",
    ".github/ISSUE_TEMPLATE.md",
    ".github/DISCUSSION_TEMPLATE/ideas.yml",
    ".github/CODEOWNERS",
    "CODEOWNERS",
    "docs/CODEOWNERS",
    ".github/dependabot.yml",
    ".github/dependabot.yaml",
  ];
  assert.equal(findIntakeViolations([...FORMS, ...bad]).length, bad.length);
});

test("feature request issue form stays absent and bug report form routes questions and feature ideas to Discussions", () => {
  assert.equal(fs.existsSync(path.join(REPO, ".github/ISSUE_TEMPLATE/feature_request.yml")), false);
  const form = readText(new URL("../.github/ISSUE_TEMPLATE/bug_report.yml", import.meta.url));
  assert.match(form, /^title: "\[Bug\]: "$/m);
  assert.match(form, /버그 신고 전용/);
  assert.match(form, /GitHub Discussions/);
});

test("the bug report form keeps the module, labels and required checks, and blank issues stay off", () => {
  const form = readText(new URL("../.github/ISSUE_TEMPLATE/bug_report.yml", import.meta.url));
  assert.match(form, /^ {4}id: module$/m);
  assert.match(form, /^labels: \["bug", "triage"\]$/m);
  assert.equal((form.match(/required: true/g) ?? []).length >= 9, true);
  const config = readText(new URL("../.github/ISSUE_TEMPLATE/config.yml", import.meta.url));
  assert.match(config, /^blank_issues_enabled: false$/m);
  assert.match(config, /security\/advisories\/new/);
});

test("the Q&A discussion form asks module, OS, version and question, and config links to Discussions", () => {
  const form = readText(new URL("../.github/DISCUSSION_TEMPLATE/q-a.yml", import.meta.url));
  const ids = [...form.matchAll(/^ {4}id: (\S+)$/gm)].map((match) => match[1]);
  assert.deepEqual(ids, ["module", "os", "version", "question"]);
  assert.equal((form.match(/required: true/g) ?? []).length, 4);
  const config = readText(new URL("../.github/ISSUE_TEMPLATE/config.yml", import.meta.url));
  assert.match(config, /github\.com\/[^/\s]+\/[^/\s]+\/discussions(?:\/categories\/q-a)?$/m);
});

test("the tracked tree follows the intake rules", () => {
  const tracked = execFileSync("git", ["ls-files"], { encoding: "utf8" }).split("\n").filter(Boolean);
  assert.deepEqual(findIntakeViolations(tracked), []);
});

test("the repository GitHub metadata satisfies the full contract", () => {
  assert.deepEqual(checkGithubMeta(REPO), []);
});

test("the YAML subset parser rejects malformed indentation, duplicates, quotes and flow sequences", () => {
  assert.throws(() => parseYamlSubset("a:\n\tb: 1\n", "bad"), /tab indentation/);
  assert.throws(() => parseYamlSubset("a: 1\na: 2\n", "bad"), /duplicate mapping key 'a'/);
  assert.throws(() => parseYamlSubset('a: "open\n', "bad"), /invalid double-quoted scalar/);
  assert.throws(() => parseYamlSubset("a: [one, two\n", "bad"), /flow sequence must close/);
  assert.throws(() => parseYamlSubset("a: {b: 1}\n", "bad"), /flow mappings are not supported/);
  assert.deepEqual(
    JSON.parse(JSON.stringify(parseYamlSubset("a:\n  b: [one, 'two words']\n  c: |\n    line 1\n\n    line 2\n", "ok"))),
    { a: { b: ["one", "two words"], c: "line 1\n\nline 2\n" } },
  );
});

test("issue-form validation rejects duplicate ids, missing labels, invalid options and validations", () => {
  const validForm = {
    name: "Form",
    description: "Description",
    body: [
      { type: "markdown", attributes: { value: "Intro" } },
      { type: "input", id: "version", attributes: { label: "Version" }, validations: { required: true } },
      { type: "dropdown", id: "module", attributes: { label: "Module", options: ["A", "B"] }, validations: { required: true } },
      { type: "checkboxes", id: "checks", attributes: { label: "Checks", options: [{ label: "Checked", required: true }] } },
    ],
  };
  assert.deepEqual(validateIssueForm(validForm), []);
  const broken = structuredClone(validForm);
  broken.body.push({ type: "input", id: "version", attributes: {}, validations: { required: "yes" } });
  broken.body[2].attributes.options = ["A", "A"];
  broken.body[3].validations = { required: true };
  broken.body.push({ type: "markdown", id: "note", attributes: { value: "x" }, validations: { required: true } });
  broken.body.push({ type: "select", id: "bad", attributes: { label: "Bad" } });
  const problems = validateIssueForm(broken);
  assert.ok(problems.some((problem) => /duplicate id 'version'/.test(problem)));
  assert.ok(problems.some((problem) => /label is required/.test(problem)));
  assert.ok(problems.some((problem) => /required must be a boolean/.test(problem)));
  assert.ok(problems.some((problem) => /duplicate dropdown option/.test(problem)));
  assert.ok(problems.some((problem) => /checkboxes do not accept element-level validations/.test(problem)));
  assert.ok(problems.some((problem) => /markdown elements must not declare an id/.test(problem)));
  assert.ok(problems.some((problem) => /unsupported type 'select'/.test(problem)));
});

test("discussion, config, release and funding validators reject schema violations", () => {
  const discussion = { body: [{ type: "textarea", id: "question", attributes: { label: "Question" }, validations: { required: true } }] };
  assert.deepEqual(validateDiscussionForm(discussion), []);
  assert.ok(validateDiscussionForm({ name: "wrong key", body: [] }).some((problem) => /unknown key 'name'/.test(problem)));

  const config = {
    blank_issues_enabled: false,
    contact_links: [{ name: "Security", url: "https://github.com/owner/repo/security/advisories/new", about: "Private report" }],
  };
  assert.deepEqual(validateIssueConfig(config), []);
  const badConfig = validateIssueConfig({
    blank_issues_enabled: "false",
    contact_links: [{ name: "Security", url: "http://example.org", about: "" }],
  });
  assert.ok(badConfig.some((problem) => /blank_issues_enabled must be a boolean/.test(problem)));
  assert.ok(badConfig.some((problem) => /url must use https/.test(problem)));
  assert.ok(badConfig.some((problem) => /about is required/.test(problem)));

  const release = {
    changelog: {
      exclude: { labels: ["duplicate", "ci", "triage"], authors: ["dependabot", "github-actions[bot]"] },
      categories: [
        { title: "Fixes", labels: ["bug"] },
        { title: "Other", labels: ["*"] },
      ],
    },
  };
  assert.deepEqual(validateReleaseConfig(release), []);
  const badRelease = validateReleaseConfig({
    changelog: {
      exclude: { labels: ["bug"], authors: ["-bad", "bad--author", "bad-", "dependabot", "Dependabot"], teams: ["ops"] },
      categories: [
        { title: "Wildcard first", labels: ["*", "bug"] },
        { title: "Duplicate", labels: ["BUG"] },
      ],
    },
  });
  assert.ok(badRelease.some((problem) => /must be alone/.test(problem)));
  assert.ok(badRelease.some((problem) => /must be last/.test(problem)));
  assert.ok(badRelease.some((problem) => /duplicates/.test(problem)));
  assert.ok(badRelease.some((problem) => /author '-bad' is not a valid GitHub handle/.test(problem)));
  assert.ok(badRelease.some((problem) => /author 'bad--author' is not a valid GitHub handle/.test(problem)));
  assert.ok(badRelease.some((problem) => /author 'bad-' is not a valid GitHub handle/.test(problem)));
  assert.ok(badRelease.some((problem) => /author 'Dependabot' duplicates/.test(problem)));
  assert.ok(badRelease.some((problem) => /unknown key 'teams'/.test(problem)));
  assert.ok(
    validateReleaseConfig({ changelog: { exclude: {}, categories: [{ title: "Other", labels: ["*"] }] } }).some((problem) =>
      /must declare labels or authors/.test(problem),
    ),
  );
  assert.ok(
    validateReleaseConfig({ changelog: { exclude: { labels: [] }, categories: [{ title: "Other", labels: ["*"] }] } }).some((problem) =>
      /exclude\.labels must be a non-empty list/.test(problem),
    ),
  );
  assert.ok(
    validateReleaseConfig({ changelog: { exclude: { authors: [] }, categories: [{ title: "Other", labels: ["*"] }] } }).some((problem) =>
      /exclude\.authors must be a non-empty list/.test(problem),
    ),
  );

  assert.deepEqual(validateFundingConfig({ github: ["owner"] }), []);
  assert.ok(validateFundingConfig({ github: ["-bad"], unknown: "x" }).some((problem) => /unknown key/.test(problem)));
  assert.ok(validateFundingConfig({ custom: ["ftp://example.org"] }).some((problem) => /must use http or https/.test(problem)));
  assert.ok(validateFundingConfig({}).some((problem) => /at least one funding platform/.test(problem)));
});

test("composite action validation requires metadata and shell for run steps", () => {
  const action = {
    name: "Action",
    description: "Description",
    runs: { using: "composite", steps: [{ name: "Run", shell: "bash", run: "echo ok" }] },
  };
  assert.deepEqual(validateActionConfig(action), []);
  const broken = validateActionConfig({ name: "Action", runs: { using: "node20", steps: [{ run: "echo ok" }] } });
  assert.ok(broken.some((problem) => /description is required/.test(problem)));
  assert.ok(broken.some((problem) => /runs.using must be 'composite'/.test(problem)));
  assert.ok(broken.some((problem) => /requires shell/.test(problem)));
});

test("metadata contract catches missing files, missing linked paths and unlisted form labels", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "eo-github-meta-"));
  try {
    fs.cpSync(path.join(REPO, ".github"), path.join(dir, ".github"), { recursive: true });
    fs.copyFileSync(path.join(REPO, "SECURITY.md"), path.join(dir, "SECURITY.md"));
    fs.copyFileSync(path.join(REPO, "README.md"), path.join(dir, "README.md"));
    assert.deepEqual(checkGithubMeta(dir), []);

    const bugPath = path.join(dir, ".github/ISSUE_TEMPLATE/bug_report.yml");
    const originalBugForm = fs.readFileSync(bugPath, "utf8");
    const bugForm = originalBugForm.replace(
      /^labels: .*$/m,
      'labels: ["bug", "triage", "never-listed"]',
    );
    fs.writeFileSync(bugPath, bugForm);
    const labelProblems = checkGithubMeta(dir);
    assert.ok(labelProblems.some((problem) => /label 'never-listed' is not listed/.test(problem)));
    fs.writeFileSync(bugPath, originalBugForm);

    const configPath = path.join(dir, ".github/ISSUE_TEMPLATE/config.yml");
    const originalConfig = fs.readFileSync(configPath, "utf8");
    fs.writeFileSync(configPath, originalConfig.replace("/discussions", "/discussions/categories/q-a"));
    assert.deepEqual(checkGithubMeta(dir), []);
    fs.writeFileSync(configPath, originalConfig.replace("/discussions", "/discussions/categories/ideas"));
    assert.ok(checkGithubMeta(dir).some((problem) => /discussion category 'ideas' has no template file/.test(problem)));
    fs.writeFileSync(configPath, originalConfig.replace("/discussions", "/discussions/categories/---"));
    assert.ok(checkGithubMeta(dir).some((problem) => /must point to this repository's Discussions, security advisories or #readme/.test(problem)));
    fs.writeFileSync(configPath, "blank_issues_enabled: false\n");
    const noContactLinks = checkGithubMeta(dir);
    assert.ok(noContactLinks.some((problem) => /must include the Discussions link/.test(problem)));
    assert.ok(noContactLinks.some((problem) => /must include the private security advisory link/.test(problem)));
    fs.writeFileSync(configPath, originalConfig.replace("#readme", "/issues"));
    assert.ok(checkGithubMeta(dir).some((problem) => /must point to this repository's Discussions, security advisories or #readme/.test(problem)));
    fs.writeFileSync(configPath, originalConfig);

    fs.rmSync(path.join(dir, "README.md"));
    assert.ok(checkGithubMeta(dir).some((problem) => /requires README\.md/.test(problem)));

    fs.rmSync(path.join(dir, "SECURITY.md"));
    assert.ok(checkGithubMeta(dir).some((problem) => /links to missing repository path 'SECURITY.md'/.test(problem)));

    fs.rmSync(path.join(dir, ".github/FUNDING.yml"));
    assert.ok(checkGithubMeta(dir).some((problem) => /FUNDING\.yml: required GitHub metadata file is missing/.test(problem)));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
