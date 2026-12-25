import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";

// Hosted repository metadata settings: release-notes categories, funding links, the Q&A discussion
// form and the issue-form config that points at it. The repo has no YAML dependency, so a small
// strict parser covers the metadata subset (block mappings/sequences, flow sequences, quoted and
// plain scalars, literal/folded block scalars) and rejects malformed indentation and syntax.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));

const FUNDING_KEYS = new Set([
  "github",
  "patreon",
  "open_collective",
  "ko_fi",
  "tidelift",
  "community_bridge",
  "liberapay",
  "issuehunt",
  "lfx_crowdfunding",
  "polar",
  "buy_me_a_coffee",
  "thanks_dev",
  "custom",
]);
const ELEMENT_TYPES = new Set(["markdown", "input", "textarea", "dropdown", "checkboxes"]);

function parseYaml(text, label = "<yaml>") {
  const source = String(text).replace(/^\uFEFF/, "").replaceAll("\r\n", "\n").replaceAll("\r", "\n");
  const lines = source.split("\n");
  let index = 0;

  const fail = (message, line = index + 1) => {
    throw new Error(`${label}:${line}: ${message}`);
  };
  const skipTrivia = () => {
    while (index < lines.length) {
      const line = lines[index];
      if (line.trim() === "" || /^\s*#/.test(line)) {
        index += 1;
        continue;
      }
      break;
    }
  };
  const peek = () => {
    skipTrivia();
    if (index >= lines.length) return null;
    const raw = lines[index];
    const leading = /^[ \t]*/.exec(raw)[0];
    if (leading.includes("\t")) fail("tab indentation is not allowed", index + 1);
    return { indent: leading.length, content: raw.slice(leading.length), lineNo: index + 1 };
  };
  const isSequenceLine = (content) => content === "-" || content.startsWith("- ");

  const parseQuoted = (raw, lineNo) => {
    if (raw.startsWith('"')) {
      if (raw.length < 2 || !raw.endsWith('"')) fail("unterminated double-quoted scalar", lineNo);
      const inner = raw.slice(1, -1);
      let out = "";
      for (let i = 0; i < inner.length; i += 1) {
        const ch = inner[i];
        if (ch === "\\") {
          const next = inner[++i];
          const escapes = { n: "\n", t: "\t", r: "\r", '"': '"', "\\": "\\", "/": "/" };
          if (!(next in escapes)) fail(`unsupported escape '\\${next}'`, lineNo);
          out += escapes[next];
        } else {
          if (ch === '"') fail("unescaped quote in double-quoted scalar", lineNo);
          out += ch;
        }
      }
      return out;
    }
    if (!/^'(?:[^']|'')*'$/.test(raw)) fail("invalid single-quoted scalar", lineNo);
    return raw.slice(1, -1).replaceAll("''", "'");
  };

  const splitFlow = (inner, lineNo) => {
    const items = [];
    let current = "";
    let quote = null;
    for (let i = 0; i < inner.length; i += 1) {
      const ch = inner[i];
      if (quote) {
        current += ch;
        if (ch === quote && inner[i - 1] !== "\\") quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
        current += ch;
      } else if (ch === ",") {
        items.push(current.trim());
        current = "";
      } else {
        current += ch;
      }
    }
    if (quote) fail("unterminated quote in flow sequence", lineNo);
    items.push(current.trim());
    if (items.some((item) => item === "")) fail("empty item in flow sequence", lineNo);
    return items;
  };

  const parseInline = (raw, lineNo) => {
    if (raw.startsWith('"') || raw.startsWith("'")) return parseQuoted(raw, lineNo);
    if (raw.startsWith("[")) {
      if (!raw.endsWith("]")) fail("flow sequence must close with ]", lineNo);
      const inner = raw.slice(1, -1).trim();
      if (inner === "") return [];
      return splitFlow(inner, lineNo).map((item) => {
        if (item.startsWith("{") || item.startsWith("[")) fail("nested flow collections are not supported", lineNo);
        return parseInline(item, lineNo);
      });
    }
    if (raw.startsWith("{")) fail("flow mappings are not supported", lineNo);
    if (raw.includes(": ")) fail("plain scalar contains ': '", lineNo);
    if (/^(?:true|false)$/.test(raw)) return raw === "true";
    if (/^(?:null|~)$/.test(raw)) return null;
    return raw;
  };

  const parseBlockScalar = (parentIndent, header) => {
    const chomp = header.includes("-") ? "strip" : header.includes("+") ? "keep" : "clip";
    const folded = header.startsWith(">");
    const collected = [];
    let baseIndent = null;
    for (;;) {
      if (index >= lines.length) break;
      const raw = lines[index];
      if (raw.trim() === "") {
        let lookahead = index + 1;
        while (lookahead < lines.length && lines[lookahead].trim() === "") lookahead += 1;
        if (lookahead >= lines.length) break;
        const nextLead = /^[ \t]*/.exec(lines[lookahead])[0];
        if (nextLead.includes("\t")) fail("tab indentation is not allowed", lookahead + 1);
        if (nextLead.length <= parentIndent) break;
        collected.push(baseIndent === null ? "" : raw.slice(Math.min(baseIndent, raw.length)).trimEnd());
        index += 1;
        continue;
      }
      const leading = /^[ \t]*/.exec(raw)[0];
      if (leading.includes("\t")) fail("tab indentation is not allowed", index + 1);
      if (leading.length <= parentIndent) break;
      if (baseIndent === null) baseIndent = leading.length;
      if (leading.length < baseIndent) break;
      collected.push(raw.slice(baseIndent));
      index += 1;
    }
    let body;
    if (folded) {
      body = "";
      for (let i = 0; i < collected.length; i += 1) {
        const line = collected[i];
        if (line === "") body += "\n";
        else body += (body === "" || body.endsWith("\n") ? "" : " ") + line;
      }
    } else {
      body = collected.join("\n");
    }
    if (chomp === "strip") return body.replace(/\n+$/, "");
    if (chomp === "keep") return body.length > 0 ? `${body}\n` : "";
    return collected.length > 0 ? `${body}\n` : "";
  };

  const parseValue = (indent, rawRest, lineNo) => {
    if (rawRest === null || rawRest.trim() === "") {
      const next = peek();
      if (next && next.indent > indent) return parseNode(next.indent);
      return null;
    }
    const rest = rawRest.trim();
    if (/^[|>][-+]?\d?$/.test(rest)) return parseBlockScalar(indent, rest);
    return parseInline(rest, lineNo);
  };

  const parseMapping = (indent, firstEntry = null) => {
    const result = Object.create(null);
    const keys = new Set();
    const addEntry = (text, lineNo) => {
      const match = /^([A-Za-z0-9_.-]+):(?:[ \t]+(.*))?$/.exec(text);
      if (!match) fail(`invalid mapping entry '${text}'`, lineNo);
      const key = match[1];
      if (keys.has(key)) fail(`duplicate mapping key '${key}'`, lineNo);
      keys.add(key);
      result[key] = parseValue(indent, match[2] ?? null, lineNo);
    };
    if (firstEntry) addEntry(firstEntry.text, firstEntry.lineNo);
    for (;;) {
      const token = peek();
      if (!token) break;
      if (token.indent < indent) break;
      if (token.indent > indent) fail(`unexpected indentation ${token.indent} (expected ${indent})`, token.lineNo);
      if (isSequenceLine(token.content)) break;
      index += 1;
      addEntry(token.content, token.lineNo);
    }
    return result;
  };

  const parseSequence = (indent) => {
    const result = [];
    for (;;) {
      const token = peek();
      if (!token) break;
      if (token.indent < indent) break;
      if (token.indent > indent) fail(`unexpected indentation ${token.indent} (expected ${indent})`, token.lineNo);
      if (!isSequenceLine(token.content)) break;
      index += 1;
      const rest = token.content === "-" ? "" : token.content.slice(2).trim();
      if (rest === "") {
        const next = peek();
        if (next && next.indent > indent) result.push(parseNode(next.indent));
        else result.push(null);
      } else if (/^[A-Za-z0-9_.-]+:(?:\s|$)/.test(rest)) {
        result.push(parseMapping(indent + 2, { text: rest, lineNo: token.lineNo }));
      } else {
        result.push(parseInline(rest, token.lineNo));
      }
    }
    return result;
  };

  const parseNode = (indent) => {
    const token = peek();
    if (!token) return null;
    if (token.indent !== indent) fail(`expected indentation ${indent}, found ${token.indent}`, token.lineNo);
    if (isSequenceLine(token.content)) return parseSequence(indent);
    if (/^[A-Za-z0-9_.-]+:(?:\s|$)/.test(token.content)) return parseMapping(indent);
    fail(`expected a mapping or sequence, found '${token.content}'`, token.lineNo);
  };

  const first = peek();
  if (!first) fail("empty YAML document", 1);
  if (first.indent !== 0) fail("top-level content must start at column 0", first.lineNo);
  const value = parseNode(0);
  const rest = peek();
  if (rest) fail(`unexpected content at column ${rest.indent}`, rest.lineNo);
  return value;
}

const isMapping = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isText = (value) => typeof value === "string" && value.trim() !== "";

function validateReleaseConfig(document, label = "release.yml") {
  const problems = [];
  if (!isMapping(document)) return [`${label}: top level must be a mapping`];
  for (const key of Object.keys(document)) if (key !== "changelog") problems.push(`${label}: unknown top-level key '${key}'`);
  const changelog = document.changelog;
  if (!isMapping(changelog)) return [...problems, `${label}: changelog must be a mapping`];
  for (const key of Object.keys(changelog)) {
    if (key !== "exclude" && key !== "categories") problems.push(`${label}: unknown changelog key '${key}'`);
  }
  const seen = new Map();
  const addLabel = (value, where) => {
    if (!isText(value)) {
      problems.push(`${where}: label must be a non-empty string`);
      return;
    }
    if (value !== "*" && !/^[A-Za-z0-9][A-Za-z0-9/_. -]*$/.test(value)) problems.push(`${where}: invalid label '${value}'`);
    const key = value.toLowerCase();
    if (seen.has(key)) problems.push(`${where}: label '${value}' duplicates ${seen.get(key)}`);
    else seen.set(key, where);
  };
  if ("exclude" in changelog) {
    const exclude = changelog.exclude;
    if (!isMapping(exclude)) problems.push(`${label}: changelog.exclude must be a mapping`);
    else {
      for (const key of Object.keys(exclude)) {
        if (key !== "labels" && key !== "authors") problems.push(`${label}: unknown exclude key '${key}'`);
      }
      if (!("labels" in exclude) && !("authors" in exclude)) {
        problems.push(`${label}: changelog.exclude must declare labels or authors`);
      }
      if ("labels" in exclude) {
        if (!Array.isArray(exclude.labels) || exclude.labels.length === 0) {
          problems.push(`${label}: changelog.exclude.labels must be a non-empty list`);
        } else {
          exclude.labels.forEach((item, i) => addLabel(item, `${label}: exclude.labels[${i}]`));
        }
      }
      if ("authors" in exclude) {
        if (!Array.isArray(exclude.authors) || exclude.authors.length === 0) {
          problems.push(`${label}: changelog.exclude.authors must be a non-empty list`);
        } else {
          const seenAuthors = new Map();
          exclude.authors.forEach((item, i) => {
            const where = `${label}: exclude.authors[${i}]`;
            if (!isText(item)) {
              problems.push(`${where}: author must be a non-empty string`);
              return;
            }
            if (item !== item.trim() || !/^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}(?:\[bot\])?$/.test(item)) {
              problems.push(`${where}: invalid author '${item}'`);
            }
            const key = item.toLowerCase();
            if (seenAuthors.has(key)) problems.push(`${where}: author '${item}' duplicates ${seenAuthors.get(key)}`);
            else seenAuthors.set(key, where);
          });
        }
      }
    }
  }
  const categories = changelog.categories;
  if (!Array.isArray(categories) || categories.length === 0) {
    problems.push(`${label}: changelog.categories must be a non-empty list`);
    return problems;
  }
  const titles = new Set();
  categories.forEach((category, categoryIndex) => {
    const where = `${label}: categories[${categoryIndex}]`;
    if (!isMapping(category)) {
      problems.push(`${where}: category must be a mapping`);
      return;
    }
    for (const key of Object.keys(category)) {
      if (key !== "title" && key !== "labels") problems.push(`${where}: unknown key '${key}'`);
    }
    if (!isText(category.title)) problems.push(`${where}: title must be a non-empty string`);
    else if (titles.has(category.title)) problems.push(`${where}: duplicate title '${category.title}'`);
    else titles.add(category.title);
    if (!Array.isArray(category.labels) || category.labels.length === 0) {
      problems.push(`${where}: labels must be a non-empty list`);
      return;
    }
    const hasWildcard = category.labels.includes("*");
    if (hasWildcard) {
      if (category.labels.length !== 1) problems.push(`${where}: the '*' label must be alone in its category`);
      if (categoryIndex !== categories.length - 1) problems.push(`${where}: the '*' category must be last`);
    }
    category.labels.forEach((item, labelIndex) => addLabel(item, `${where}.labels[${labelIndex}]`));
  });
  if (!seen.has("*")) problems.push(`${label}: a final '*' catch-all category is required`);
  return problems;
}

function validateFundingConfig(document, label = "FUNDING.yml") {
  const problems = [];
  if (!isMapping(document)) return [`${label}: top level must be a mapping`];
  const keys = Object.keys(document);
  if (keys.length === 0) problems.push(`${label}: at least one funding platform is required`);
  for (const key of keys) {
    if (!FUNDING_KEYS.has(key)) problems.push(`${label}: unknown funding platform '${key}'`);
    const value = document[key];
    const values = Array.isArray(value) ? value : [value];
    if (values.length === 0 || values.some((item) => !isText(item))) {
      problems.push(`${label}: ${key} must be a platform handle or a non-empty list of handles`);
      continue;
    }
    for (const item of values) {
      if (key === "github" && !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(item)) {
        problems.push(`${label}: invalid github handle '${item}'`);
      }
      if (key === "custom" && !/^https?:\/\//.test(item)) problems.push(`${label}: custom URL must use http or https`);
    }
  }
  return problems;
}

function validateDiscussionForm(document, label = "q-a.yml") {
  const problems = [];
  if (!isMapping(document)) return [`${label}: top level must be a mapping`];
  for (const key of Object.keys(document)) {
    if (!new Set(["title", "labels", "body"]).has(key)) problems.push(`${label}: unknown key '${key}'`);
  }
  if ("labels" in document && (!Array.isArray(document.labels) || document.labels.some((item) => !isText(item)))) {
    problems.push(`${label}: labels must be a list of non-empty strings`);
  }
  if (!Array.isArray(document.body) || document.body.length === 0) {
    problems.push(`${label}: body must be a non-empty list`);
    return problems;
  }
  const ids = new Set();
  document.body.forEach((element, elementIndex) => {
    const where = `${label}: body[${elementIndex}]`;
    if (!isMapping(element)) {
      problems.push(`${where}: element must be a mapping`);
      return;
    }
    for (const key of Object.keys(element)) {
      if (!new Set(["type", "id", "attributes", "validations"]).has(key)) problems.push(`${where}: unknown key '${key}'`);
    }
    if (!ELEMENT_TYPES.has(element.type)) {
      problems.push(`${where}: unsupported type '${element.type}'`);
      return;
    }
    if (element.type === "markdown") {
      if ("id" in element) problems.push(`${where}: markdown elements must not declare an id`);
    } else {
      if (!isText(element.id) || !/^[A-Za-z0-9_-]+$/.test(element.id) || element.id.startsWith("_")) {
        problems.push(`${where}: invalid element id '${element.id}'`);
      } else if (ids.has(element.id)) {
        problems.push(`${where}: duplicate id '${element.id}'`);
      } else {
        ids.add(element.id);
      }
    }
    if (!isMapping(element.attributes)) {
      problems.push(`${where}: attributes must be a mapping`);
    } else if (element.type === "markdown") {
      if (!isText(element.attributes.value)) problems.push(`${where}: markdown requires a value`);
      for (const key of Object.keys(element.attributes)) {
        if (key !== "value") problems.push(`${where}: unknown markdown attribute '${key}'`);
      }
    } else {
      if (!isText(element.attributes.label)) problems.push(`${where}: label is required`);
      if (element.type === "dropdown") {
        const options = element.attributes.options;
        if (!Array.isArray(options) || options.length === 0 || options.some((item) => !isText(item))) {
          problems.push(`${where}: dropdown options must be a non-empty list of strings`);
        } else if (new Set(options).size !== options.length) {
          problems.push(`${where}: dropdown options contain duplicates`);
        }
      }
    }
    if ("validations" in element) {
      if (element.type === "markdown") problems.push(`${where}: markdown elements do not accept validations`);
      else if (!isMapping(element.validations)) problems.push(`${where}: validations must be a mapping`);
      else {
        for (const key of Object.keys(element.validations)) {
          if (key !== "required") problems.push(`${where}: unknown validation '${key}'`);
        }
        if ("required" in element.validations && typeof element.validations.required !== "boolean") {
          problems.push(`${where}: required must be a boolean`);
        }
      }
    }
  });
  return problems;
}

function githubLinksIn(value) {
  const links = [];
  const walk = (node) => {
    if (typeof node === "string") {
      for (const match of node.matchAll(/https:\/\/github\.com\/[^\s)\]"']+/g)) links.push(match[0].replace(/[.,;]+$/, ""));
    } else if (Array.isArray(node)) node.forEach(walk);
    else if (isMapping(node)) Object.values(node).forEach(walk);
  };
  walk(value);
  return links;
}

const releaseConfig = parseYaml(read(".github/release.yml"), ".github/release.yml");
const fundingConfig = parseYaml(read(".github/FUNDING.yml"), ".github/FUNDING.yml");
const discussionConfig = parseYaml(read(".github/DISCUSSION_TEMPLATE/q-a.yml"), ".github/DISCUSSION_TEMPLATE/q-a.yml");
const issueConfig = parseYaml(read(".github/ISSUE_TEMPLATE/config.yml"), ".github/ISSUE_TEMPLATE/config.yml");

test("the release-notes settings parse and define unique labels with one final wildcard", () => {
  assert.deepEqual(validateReleaseConfig(releaseConfig), []);
  const labels = new Set(releaseConfig.changelog.categories.flatMap((category) => category.labels));
  for (const label of releaseConfig.changelog.exclude?.labels ?? []) labels.add(label);
  for (const rel of [".github/ISSUE_TEMPLATE/bug_report.yml", ".github/DISCUSSION_TEMPLATE/q-a.yml"]) {
    const form = parseYaml(read(rel), rel);
    const formLabels = Array.isArray(form.labels) ? form.labels : typeof form.labels === "string" ? form.labels.split(",").map((item) => item.trim()) : [];
    for (const label of formLabels) assert.ok(labels.has(label), `${rel}: label '${label}' is not covered by release.yml`);
  }
});

test("the funding settings parse and name the repository owner as a GitHub sponsor handle", () => {
  assert.deepEqual(validateFundingConfig(fundingConfig), []);
  const handles = Array.isArray(fundingConfig.github) ? fundingConfig.github : [fundingConfig.github];
  const owner = [...JSON.stringify(issueConfig).matchAll(/https:\/\/github\.com\/([A-Za-z0-9-]+)\//g)].map((match) => match[1])[0];
  assert.ok(owner, "issue config links name the repository owner");
  assert.deepEqual(handles, [owner]);
  assert.ok(read("README.md").includes(`github.com/sponsors/${owner}`), "README sponsor link names the same handle");
});

test("the Q&A discussion form parses and its category and repository links resolve", () => {
  assert.deepEqual(validateDiscussionForm(discussionConfig), []);
  const qaIds = discussionConfig.body.filter((element) => element.id).map((element) => element.id);
  assert.deepEqual(qaIds, ["module", "os", "version", "question"]);
  const issueLinks = githubLinksIn(issueConfig);
  assert.ok(
    issueLinks.some((url) =>
      /^https:\/\/github\.com\/[^/#?]+\/[^/#?]+\/discussions(?:\/categories\/[a-z0-9]+(?:-[a-z0-9]+)*)?$/.test(url),
    ),
    "issue config links to Discussions",
  );
  const categoryLinks = JSON.stringify(issueConfig).match(/discussions\/categories\/([a-z0-9]+(?:-[a-z0-9]+)*)/g) ?? [];
  for (const match of categoryLinks) {
    const slug = match.slice("discussions/categories/".length);
    assert.ok(fs.existsSync(path.join(REPO, `.github/DISCUSSION_TEMPLATE/${slug}.yml`)), `discussion template for '${slug}' exists`);
  }
  const links = [...githubLinksIn(discussionConfig), ...issueLinks];
  const slugs = new Set(links.map((url) => /^https:\/\/github\.com\/([^/#?]+\/[^/#?]+)(?:\/|#|$)/.exec(url)?.[1]).filter(Boolean));
  assert.equal(slugs.size, 1, `repository links agree on one owner/repo: ${[...slugs].join(", ")}`);
  for (const url of links) {
    const repoPath = /^https:\/\/github\.com\/[^/]+\/[^/]+\/blob\/main\/([^#?]+)/.exec(url)?.[1];
    if (repoPath) assert.ok(fs.existsSync(path.join(REPO, repoPath)), `linked repository path '${repoPath}' exists`);
    if (/#readme$/.test(url)) assert.ok(fs.existsSync(path.join(REPO, "README.md")), "linked #readme target README.md exists");
  }
  assert.ok(links.some((url) => url.endsWith("/issues/new/choose")), "discussion form points at the issue forms");
  assert.ok(links.some((url) => url.endsWith("/security/advisories/new")), "issue config points at private vulnerability reports");
});

test("the metadata YAML parser and validators reject malformed syntax and schema drift", () => {
  assert.throws(() => parseYaml("a:\n\tb: 1\n", "bad"), /tab indentation/);
  assert.throws(() => parseYaml("a: 1\na: 2\n", "bad"), /duplicate mapping key 'a'/);
  assert.throws(() => parseYaml('a: "open\n', "bad"), /unterminated double-quoted scalar/);
  assert.throws(() => parseYaml("a: [one, two\n", "bad"), /flow sequence must close/);
  assert.throws(() => parseYaml("a: {b: 1}\n", "bad"), /flow mappings are not supported/);
  assert.deepEqual(
    JSON.parse(JSON.stringify(parseYaml("a:\n  b: [one, 'two words']\n  c: |\n    line 1\n\n    line 2\n", "ok"))),
    { a: { b: ["one", "two words"], c: "line 1\n\nline 2\n" } },
  );

  assert.ok(
    validateReleaseConfig({
      changelog: {
        exclude: { authors: ["dependabot", "github-actions[bot]"] },
        categories: [{ title: "Other", labels: ["*"] }],
      },
    }).length === 0,
  );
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
  assert.ok(badRelease.some((problem) => /invalid author '-bad'/.test(problem)));
  assert.ok(badRelease.some((problem) => /invalid author 'bad--author'/.test(problem)));
  assert.ok(badRelease.some((problem) => /invalid author 'bad-'/.test(problem)));
  assert.ok(badRelease.some((problem) => /author 'Dependabot' duplicates/.test(problem)));
  assert.ok(badRelease.some((problem) => /unknown exclude key 'teams'/.test(problem)));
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

  assert.ok(validateFundingConfig({ github: ["owner"] }).length === 0);
  assert.ok(validateFundingConfig({ github: ["-bad"], unknown: "x" }).some((problem) => /unknown funding platform/.test(problem)));
  assert.ok(validateFundingConfig({ custom: ["ftp://example.org"] }).some((problem) => /must use http or https/.test(problem)));
  assert.ok(validateFundingConfig({}).some((problem) => /at least one funding platform/.test(problem)));

  assert.ok(validateDiscussionForm({ body: [{ type: "textarea", id: "question", attributes: { label: "Question" }, validations: { required: true } }] }).length === 0);
  const badDiscussion = validateDiscussionForm({
    name: "wrong key",
    body: [
      { type: "input", id: "dup", attributes: {}, validations: { required: "yes" } },
      { type: "input", id: "dup", attributes: { label: "Duplicate" } },
      { type: "dropdown", id: "choices", attributes: { label: "Choices", options: ["A", "A"] } },
      { type: "markdown", id: "note", attributes: { value: "x" }, validations: { required: true } },
    ],
  });
  assert.ok(badDiscussion.some((problem) => /unknown key 'name'/.test(problem)));
  assert.ok(badDiscussion.some((problem) => /label is required/.test(problem)));
  assert.ok(badDiscussion.some((problem) => /required must be a boolean/.test(problem)));
  assert.ok(badDiscussion.some((problem) => /duplicate id 'dup'/.test(problem)));
  assert.ok(badDiscussion.some((problem) => /dropdown options contain duplicates/.test(problem)));
  assert.ok(badDiscussion.some((problem) => /markdown elements must not declare an id/.test(problem)));
});
