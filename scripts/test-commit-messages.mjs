import test from "node:test";
import assert from "node:assert/strict";
import { checkPullRequest, commitMessages, findProhibited } from "./check-commit-messages.mjs";
import { PROHIBITED_CONTENT_B64, prohibitedPatternsIn } from "./prohibited-terms.mjs";

const decode = (b64) => Buffer.from(b64, "base64").toString("utf8");
const TRAILER = decode("Q28tQXV0aG9yZWQtQnk6") + " someone <a@b.c>";
const SESSION = decode("Q2xhdWRlLVNlc3Npb246") + " https://example.invalid/x";

test("clean commits and title pass", () => {
  const commits = [{ sha: "a".repeat(40), message: "[Feat] 기능 추가\n\n- 설명" }];
  assert.deepEqual(checkPullRequest({ commits, title: "[Feat] 기능" }), []);
});

test("Conventional Commits subjects pass with and without scope and breaking marker", () => {
  const messages = [
    "feat: add sheet pivot",
    "fix(webui): keep sheet tab order",
    "feat(sheet)!: remove legacy cache",
    "fix!: drop old document format",
    "chore(data): refresh fixture index",
  ];
  const commits = messages.map((message, i) => ({ sha: String(i + 1).repeat(40), message: `${message}\n\n- body` }));
  assert.deepEqual(checkPullRequest({ commits, title: "ci: accept conventional commit subjects" }), []);
});

test("legacy bracketed Korean subjects remain accepted during the transition", () => {
  const prefixes = ["Feat", "Fix", "Test", "Chore", "Docs", "Refactor", "Perf", "Data"];
  const commits = prefixes.map((prefix, i) => ({
    sha: String(i + 1).repeat(40),
    message: `[${prefix}] 한국어 제목 그대로 유지한다`,
  }));
  assert.deepEqual(checkPullRequest({ commits, title: "[Fix] 한국어 제목" }), []);
});

test("merge commits are skipped by the subject check", () => {
  const commits = [{ sha: "a".repeat(40), message: "[Chore] 기존 병합" }, { sha: "b".repeat(40), message: "Merge branch 'main' into topic" }];
  assert.deepEqual(checkPullRequest({ commits }), []);
});

test("subject violations identify the commit and the reason", () => {
  const cases = [
    ["add feature without type", "must match"],
    ["Feat: uppercase type", "must be lowercase"],
    ["fix: end with a period.", "must not end with a period"],
    [`docs: ${"a".repeat(73)}`, "max 72"],
    ["feat: 한국어 제목", "English ASCII"],
  ];
  for (const [index, [message, reason]] of cases.entries()) {
    const sha = String(index + 1).repeat(40);
    const problems = checkPullRequest({ commits: [{ sha, message }] });
    assert.ok(problems.length >= 1, message);
    assert.ok(problems.every((p) => p.startsWith(`commit ${sha.slice(0, 8)}: `)), message);
    assert.ok(problems.some((p) => p.includes(reason)), `${message}: ${problems.join(" | ")}`);
  }
  const titleProblems = checkPullRequest({ commits: [], title: "Feat: uppercase type" });
  assert.ok(titleProblems.some((p) => p.startsWith("PR title: ")));
});

test("attribution trailers in any commit or the title are reported", () => {
  const commits = [
    { sha: "b".repeat(40), message: `[Fix] 수정\n\n${TRAILER}` },
    { sha: "c".repeat(40), message: `[Fix] 수정\n\n${SESSION}` },
  ];
  const problems = checkPullRequest({ commits, title: `[Fix] 제목 ${TRAILER}` });
  assert.equal(problems.length, 3);
  assert.ok(problems[0].startsWith("commit bbbbbbbb"));
  assert.ok(problems[1].startsWith("commit cccccccc"));
  assert.ok(problems[2].startsWith("PR title"));
  assert.ok(problems.every((p) => !p.includes(TRAILER)), "the report does not echo the term");
});

test("every shared prohibited term is caught case-insensitively", () => {
  for (const b64 of PROHIBITED_CONTENT_B64) {
    // Word-boundary entries (\b…\b) are matched as the bare word.
    const sample = decode(b64).replaceAll("\\b", "");
    assert.equal(findProhibited("t", `x ${sample.toUpperCase()} y`).length >= 1, true, b64);
  }
});

test("commit ranges are parsed from git log records and must be SHAs", () => {
  const fake = (cmd, args) => {
    assert.equal(cmd, "git");
    assert.equal(args.at(-1), "1111111..2222222");
    return `${"d".repeat(40)}\n첫 줄\n\n본문\n\u001e\n${"e".repeat(40)}\n둘째\n\u001e\n`;
  };
  assert.deepEqual(commitMessages("1111111", "2222222", fake), [
    { sha: "d".repeat(40), message: "첫 줄\n\n본문" },
    { sha: "e".repeat(40), message: "둘째" },
  ]);
  assert.throws(() => commitMessages("main", "HEAD", fake), /SHAs/);
});

test("word-boundary entries do not flag longer words that contain them", () => {
  assert.equal(findProhibited("t", "shop hopper chop shopping").length, 0);
});

test("PD-485 added commercial app and service tokens are caught in commits and patches", () => {
  const word = (...codes) => String.fromCharCode(...codes);
  const added = [
    word(50641, 49472),
    word(54028, 50892, 54252, 51064, 53944),
    word(50612, 46020, 48708),
    word(65, 112, 112, 108, 101, 32, 80, 97, 103, 101, 115),
    word(115, 117, 112, 112, 111, 114, 116, 46, 97, 112, 112, 108, 101, 46, 99, 111, 109),
    word(79, 110, 101, 68, 114, 105, 118, 101),
    word(83, 111, 110, 97, 114, 67, 108, 111, 117, 100),
  ];
  for (const term of added) {
    assert.ok(PROHIBITED_CONTENT_B64.includes(Buffer.from(term, "utf8").toString("base64")));
    assert.ok(findProhibited("commit", `설명: ${term}`).length >= 1);
    assert.ok(prohibitedPatternsIn("patches/rhwp/a.patch", `+ ${term}`).length >= 1);
  }
  const noticeBrand = added[3];
  assert.equal(prohibitedPatternsIn("THIRD_PARTY_NOTICES.md", `20 real ${noticeBrand} IWA bundles`).length, 0);
  assert.ok(prohibitedPatternsIn("docs/policy-decisions.md", `${noticeBrand} note`).length >= 1);
  assert.ok(prohibitedPatternsIn("THIRD_PARTY_NOTICES.md", `설명: ${added[0]}`).length >= 1);
});
