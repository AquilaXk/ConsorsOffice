// GitHub repository metadata contract (PD-810). Parses every tracked .github YAML file with a
// strict YAML subset (block mappings and sequences, flow sequences, quoted/plain scalars, literal and
// folded block scalars) and checks the issue forms, discussion form, contact links, release-notes
// categories, funding links and composite-action metadata. Repository paths linked from forms must
// exist and labels used by forms must be covered by the release-notes configuration or its excludes.
import fs from "node:fs";
import path from "node:path";

const META_FILES = {
  funding: ".github/FUNDING.yml",
  release: ".github/release.yml",
  issueConfig: ".github/ISSUE_TEMPLATE/config.yml",
  bugReport: ".github/ISSUE_TEMPLATE/bug_report.yml",
  discussionQa: ".github/DISCUSSION_TEMPLATE/q-a.yml",
};

const ELEMENT_TYPES = new Set(["markdown", "input", "textarea", "dropdown", "checkboxes"]);
const ELEMENT_KEYS = new Set(["type", "id", "attributes", "validations"]);
const INPUT_ATTRIBUTE_KEYS = new Set(["label", "description", "placeholder", "value"]);
const TEXTAREA_ATTRIBUTE_KEYS = new Set([...INPUT_ATTRIBUTE_KEYS, "render"]);
const DROPDOWN_ATTRIBUTE_KEYS = new Set(["label", "description", "multiple", "options"]);
const CHECKBOX_ATTRIBUTE_KEYS = new Set(["label", "description", "options"]);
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

/** True for a plain YAML mapping/object value (not null and not an array). */
function isMapping(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function problemsForUnknownKeys(object, allowed, label, problems) {
  for (const key of Object.keys(object)) {
    if (!allowed.has(key)) problems.push(`${label}: unknown key '${key}'`);
  }
}

function leadingSpaces(line) {
  const leading = /^[ \t]*/.exec(line)[0];
  return leading;
}

class YamlSubsetParser {
  constructor(text, label) {
    this.lines = String(text).replace(/\r\n?/g, "\n").split("\n");
    this.label = label;
    this.index = 0;
  }

  fail(message, lineNo = this.index + 1) {
    throw new Error(`${this.label}:${lineNo}: ${message}`);
  }

  skipTrivia() {
    while (this.index < this.lines.length) {
      const line = this.lines[this.index];
      if (line.trim() === "" || /^\s*#/.test(line)) {
        this.index += 1;
        continue;
      }
      break;
    }
  }

  peek() {
    this.skipTrivia();
    if (this.index >= this.lines.length) return null;
    const raw = this.lines[this.index];
    const leading = leadingSpaces(raw);
    if (leading.includes("\t")) this.fail("tab indentation is not allowed", this.index + 1);
    return {
      indent: leading.length,
      content: raw.slice(leading.length),
      lineNo: this.index + 1,
    };
  }

  parseRoot() {
    const first = this.peek();
    if (!first) this.fail("empty YAML document", 1);
    if (first.indent !== 0) this.fail("top-level content must start at column 0", first.lineNo);
    const value = this.parseNode(0);
    const rest = this.peek();
    if (rest) this.fail(`unexpected content at column ${rest.indent}`, rest.lineNo);
    return value;
  }

  parseNode(indent) {
    const token = this.peek();
    if (!token) return null;
    if (token.indent !== indent) {
      this.fail(`expected indentation ${indent}, found ${token.indent}`, token.lineNo);
    }
    if (token.content === "-" || token.content.startsWith("- ")) return this.parseSequence(indent);
    if (/^[A-Za-z0-9_.-]+:(?:\s|$)/.test(token.content)) return this.parseMapping(indent);
    this.fail(`expected a mapping or sequence, found '${token.content}'`, token.lineNo);
  }

  parseMapping(indent, firstEntry = null) {
    const result = Object.create(null);
    const keys = new Set();
    const addEntry = (text, lineNo) => {
      const match = /^([A-Za-z0-9_.-]+):(?:\s+(.*))?$/.exec(text);
      if (!match) this.fail(`invalid mapping entry '${text}'`, lineNo);
      const key = match[1];
      if (keys.has(key)) this.fail(`duplicate mapping key '${key}'`, lineNo);
      keys.add(key);
      result[key] = this.parseValue(indent, match[2] ?? null, lineNo);
    };

    if (firstEntry) addEntry(firstEntry.text, firstEntry.lineNo);
    for (;;) {
      const token = this.peek();
      if (!token) break;
      if (token.indent < indent) break;
      if (token.indent > indent) {
        this.fail(`unexpected indentation ${token.indent} (expected ${indent})`, token.lineNo);
      }
      if (token.content === "-" || token.content.startsWith("- ")) break;
      this.index += 1;
      addEntry(token.content, token.lineNo);
    }
    return result;
  }

  parseValue(indent, rawRest, lineNo) {
    if (rawRest === null || rawRest.trim() === "") {
      const next = this.peek();
      if (next && next.indent > indent) return this.parseNode(next.indent);
      return null;
    }
    const rest = rawRest.trim();
    if (/^[|>][-+]?\d?$/.test(rest)) return this.parseBlockScalar(indent, rest, lineNo);
    return this.parseInlineScalar(rest, lineNo);
  }

  parseSequence(indent) {
    const result = [];
    for (;;) {
      const token = this.peek();
      if (!token) break;
      if (token.indent < indent) break;
      if (token.indent > indent) {
        this.fail(`unexpected indentation ${token.indent} (expected ${indent})`, token.lineNo);
      }
      const dashMatch = /^-(\s+|$)(.*)$/.exec(token.content);
      if (!dashMatch) break;
      this.index += 1;
      const spacing = dashMatch[1];
      const rest = dashMatch[2];
      if (rest === "") {
        const next = this.peek();
        result.push(next && next.indent > indent ? this.parseNode(next.indent) : null);
        continue;
      }
      if (/^[|>][-+]?\d?$/.test(rest)) {
        result.push(this.parseBlockScalar(indent, rest, token.lineNo));
        continue;
      }
      if (/^[A-Za-z0-9_.-]+:(?:\s|$)/.test(rest)) {
        const childIndent = indent + 1 + spacing.length;
        result.push(this.parseMapping(childIndent, { text: rest, lineNo: token.lineNo }));
        continue;
      }
      result.push(this.parseInlineScalar(rest.trim(), token.lineNo));
    }
    return result;
  }

  parseBlockScalar(parentIndent, header, headerLine) {
    const style = header[0];
    const chomp = /[-+]/.test(header) ? header[1] : "";
    const explicitIndent = /\d/.test(header) ? Number(header[header.length - 1]) : null;
    const rawLines = [];
    while (this.index < this.lines.length) {
      const line = this.lines[this.index];
      if (line.trim() === "") {
        rawLines.push({ blank: true, text: "", lineNo: this.index + 1 });
        this.index += 1;
        continue;
      }
      const leading = leadingSpaces(line);
      if (leading.includes("\t")) this.fail("tab indentation in block scalar", this.index + 1);
      if (leading.length <= parentIndent) break;
      rawLines.push({ blank: false, text: line, indent: leading.length, lineNo: this.index + 1 });
      this.index += 1;
    }
    const nonBlank = rawLines.filter((line) => !line.blank);
    if (nonBlank.length === 0) {
      return chomp === "+" ? "\n".repeat(rawLines.length) : "";
    }
    const contentIndent = explicitIndent === null ? nonBlank[0].indent : parentIndent + explicitIndent;
    const contents = rawLines.map((line) => {
      if (line.blank) return "";
      if (line.indent < contentIndent) {
        this.fail("block scalar line is less indented than its first content line", line.lineNo);
      }
      return line.text.slice(contentIndent);
    });
    let trailingBlank = 0;
    while (contents.length > 0 && contents[contents.length - 1] === "") {
      trailingBlank += 1;
      contents.pop();
    }
    let body;
    if (style === "|") {
      body = contents.join("\n");
    } else {
      body = "";
      for (let i = 0; i < contents.length; i += 1) {
        const current = contents[i];
        if (current === "") {
          body += "\n";
          continue;
        }
        if (i > 0 && contents[i - 1] !== "") body += " ";
        body += current;
      }
    }
    if (chomp === "-") return body;
    if (chomp === "+") return `${body}\n${"\n".repeat(trailingBlank)}`;
    return body === "" ? "" : `${body}\n`;
  }

  parseInlineScalar(raw, lineNo) {
    if (raw.startsWith('"')) {
      let value;
      try {
        value = JSON.parse(raw);
      } catch {
        this.fail(`invalid double-quoted scalar '${raw}'`, lineNo);
      }
      if (typeof value !== "string") this.fail('double-quoted scalar must be a string', lineNo);
      return value;
    }
    if (raw.startsWith("'")) {
      if (!/^'(?:[^']|'')*'$/.test(raw)) this.fail(`invalid single-quoted scalar '${raw}'`, lineNo);
      return raw.slice(1, -1).replaceAll("''", "'");
    }
    if (raw.startsWith("[")) {
      if (!raw.endsWith("]")) this.fail("flow sequence must close on the same line", lineNo);
      const inner = raw.slice(1, -1).trim();
      if (inner === "") return [];
      const items = [];
      let start = 0;
      let quote = null;
      for (let i = 0; i <= inner.length; i += 1) {
        const char = inner[i];
        if (quote) {
          if (char === quote) quote = null;
          continue;
        }
        if (char === '"' || char === "'") {
          quote = char;
          continue;
        }
        if (char === "," || i === inner.length) {
          const item = inner.slice(start, i).trim();
          if (item === "") this.fail("empty flow sequence item", lineNo);
          items.push(this.parseInlineScalar(item, lineNo));
          start = i + 1;
        }
      }
      if (quote) this.fail("unterminated quoted scalar in flow sequence", lineNo);
      return items;
    }
    if (raw.startsWith("{") || raw.startsWith("}")) {
      this.fail("flow mappings are not supported in this subset", lineNo);
    }
    if (raw === "true") return true;
    if (raw === "false") return false;
    if (raw === "null" || raw === "~") return null;
    return raw;
  }
}

/** Parses the YAML subset used by repository metadata. Throws with `label:line: message` on bad input. */
export function parseYamlSubset(text, label = "<yaml>") {
  return new YamlSubsetParser(text, label).parseRoot();
}

function validateFormBody(body, label, problems) {
  if (!Array.isArray(body) || body.length === 0) {
    problems.push(`${label}: body must be a non-empty list of form elements`);
    return;
  }
  const seenIds = new Set();
  body.forEach((element, index) => {
    const where = `${label}: body[${index}]`;
    if (!isMapping(element)) {
      problems.push(`${where} must be a mapping`);
      return;
    }
    problemsForUnknownKeys(element, ELEMENT_KEYS, where, problems);
    if (!ELEMENT_TYPES.has(element.type)) {
      problems.push(`${where}: unsupported type '${String(element.type)}'`);
      return;
    }
    if (!isMapping(element.attributes)) {
      problems.push(`${where}: attributes must be a mapping`);
      return;
    }
    const attributes = element.attributes;
    if (element.type === "markdown") {
      if ("id" in element) problems.push(`${where}: markdown elements must not declare an id`);
      if ("validations" in element) problems.push(`${where}: markdown elements must not declare validations`);
      for (const key of Object.keys(attributes)) {
        if (key !== "value") problems.push(`${where}: unknown markdown attribute '${key}'`);
      }
      if (!isNonEmptyString(attributes.value)) problems.push(`${where}: markdown value must be non-empty`);
      return;
    }
    if (!isNonEmptyString(element.id)) {
      problems.push(`${where}: id is required`);
    } else {
      if (!/^[A-Za-z0-9_-]+$/.test(element.id) || element.id.startsWith("_")) {
        problems.push(`${where}: id '${element.id}' may only use letters, digits, '-' and '_' and must not start with '_'`);
      }
      if (seenIds.has(element.id)) problems.push(`${where}: duplicate id '${element.id}'`);
      seenIds.add(element.id);
    }
    if (!isNonEmptyString(attributes.label)) problems.push(`${where}: attributes.label is required`);
    const attributeKeys =
      element.type === "input"
        ? INPUT_ATTRIBUTE_KEYS
        : element.type === "textarea"
          ? TEXTAREA_ATTRIBUTE_KEYS
          : element.type === "dropdown"
            ? DROPDOWN_ATTRIBUTE_KEYS
            : CHECKBOX_ATTRIBUTE_KEYS;
    problemsForUnknownKeys(attributes, attributeKeys, `${where} (${element.type})`, problems);
    for (const key of ["description", "placeholder", "value", "render"]) {
      if (key in attributes && typeof attributes[key] !== "string") {
        problems.push(`${where}: attributes.${key} must be a string`);
      }
    }
    if (element.type === "dropdown") {
      if ("multiple" in attributes && typeof attributes.multiple !== "boolean") {
        problems.push(`${where}: attributes.multiple must be a boolean`);
      }
      if (!Array.isArray(attributes.options) || attributes.options.length === 0) {
        problems.push(`${where}: dropdown options must be a non-empty list`);
      } else {
        const options = new Set();
        for (const option of attributes.options) {
          if (!isNonEmptyString(option)) {
            problems.push(`${where}: dropdown option must be a non-empty string`);
            continue;
          }
          if (options.has(option)) problems.push(`${where}: duplicate dropdown option '${option}'`);
          options.add(option);
        }
      }
    }
    if (element.type === "checkboxes") {
      if ("validations" in element) problems.push(`${where}: checkboxes do not accept element-level validations`);
      if (!Array.isArray(attributes.options) || attributes.options.length === 0) {
        problems.push(`${where}: checkbox options must be a non-empty list`);
      } else {
        attributes.options.forEach((option, optionIndex) => {
          const optionWhere = `${where}: options[${optionIndex}]`;
          if (!isMapping(option)) {
            problems.push(`${optionWhere} must be a mapping`);
            return;
          }
          for (const key of Object.keys(option)) {
            if (key !== "label" && key !== "required") problems.push(`${optionWhere}: unknown key '${key}'`);
          }
          if (!isNonEmptyString(option.label)) problems.push(`${optionWhere}: label is required`);
          if ("required" in option && typeof option.required !== "boolean") {
            problems.push(`${optionWhere}: required must be a boolean`);
          }
        });
      }
      return;
    }
    if (!isMapping(element.validations)) {
      problems.push(`${where}: ${element.type} requires a validations mapping`);
    } else {
      const validationKeys = element.type === "input" ? new Set(["required", "is_number"]) : new Set(["required"]);
      problemsForUnknownKeys(element.validations, validationKeys, `${where} validations`, problems);
      for (const key of Object.keys(element.validations)) {
        if (typeof element.validations[key] !== "boolean") {
          problems.push(`${where}: validations.${key} must be a boolean`);
        }
      }
    }
  });
}

/** Checks one issue form mapping (name, description, optional title/labels/assignees, body). */
export function validateIssueForm(document, label = "issue form") {
  const problems = [];
  if (!isMapping(document)) return [`${label}: top level must be a mapping`];
  problemsForUnknownKeys(document, new Set(["name", "description", "title", "labels", "assignees", "body"]), label, problems);
  if (!isNonEmptyString(document.name)) problems.push(`${label}: name is required`);
  if (!isNonEmptyString(document.description)) problems.push(`${label}: description is required`);
  if ("title" in document && !isNonEmptyString(document.title)) problems.push(`${label}: title must be a non-empty string`);
  if ("labels" in document) {
    const labels = Array.isArray(document.labels)
      ? document.labels
      : typeof document.labels === "string"
        ? document.labels.split(",").map((item) => item.trim())
        : null;
    if (!labels || labels.some((item) => !isNonEmptyString(item))) {
      problems.push(`${label}: labels must be non-empty label names`);
    }
  }
  if ("assignees" in document) {
    const assignees = Array.isArray(document.assignees)
      ? document.assignees
      : typeof document.assignees === "string"
        ? document.assignees.split(",").map((item) => item.trim())
        : null;
    if (!assignees || assignees.some((item) => !isNonEmptyString(item))) {
      problems.push(`${label}: assignees must be non-empty user names`);
    }
  }
  validateFormBody(document.body, label, problems);
  return problems;
}

/** Checks one discussion category form mapping (optional title/labels, required body). */
export function validateDiscussionForm(document, label = "discussion form") {
  const problems = [];
  if (!isMapping(document)) return [`${label}: top level must be a mapping`];
  problemsForUnknownKeys(document, new Set(["title", "labels", "body"]), label, problems);
  if ("title" in document && !isNonEmptyString(document.title)) problems.push(`${label}: title must be a non-empty string`);
  if ("labels" in document) {
    const labels = Array.isArray(document.labels)
      ? document.labels
      : typeof document.labels === "string"
        ? document.labels.split(",").map((item) => item.trim())
        : null;
    if (!labels || labels.some((item) => !isNonEmptyString(item))) {
      problems.push(`${label}: labels must be non-empty label names`);
    }
  }
  validateFormBody(document.body, label, problems);
  return problems;
}

/** Checks the issue-template configuration mapping. */
export function validateIssueConfig(document, label = "issue config") {
  const problems = [];
  if (!isMapping(document)) return [`${label}: top level must be a mapping`];
  problemsForUnknownKeys(document, new Set(["blank_issues_enabled", "contact_links"]), label, problems);
  if (typeof document.blank_issues_enabled !== "boolean") {
    problems.push(`${label}: blank_issues_enabled must be a boolean`);
  }
  if ("contact_links" in document) {
    if (!Array.isArray(document.contact_links)) {
      problems.push(`${label}: contact_links must be a list`);
    } else {
      document.contact_links.forEach((link, index) => {
        const where = `${label}: contact_links[${index}]`;
        if (!isMapping(link)) {
          problems.push(`${where} must be a mapping`);
          return;
        }
        problemsForUnknownKeys(link, new Set(["name", "url", "about"]), where, problems);
        for (const key of ["name", "url", "about"]) {
          if (!isNonEmptyString(link[key])) problems.push(`${where}: ${key} is required`);
        }
        if (isNonEmptyString(link.url)) {
          try {
            const parsed = new URL(link.url);
            if (parsed.protocol !== "https:") problems.push(`${where}: url must use https`);
          } catch {
            problems.push(`${where}: url '${link.url}' is not a valid URL`);
          }
        }
      });
    }
  }
  return problems;
}

function releaseLabelsOf(document) {
  const labels = new Set();
  const changelog = isMapping(document) ? document.changelog : null;
  if (!isMapping(changelog)) return labels;
  const exclude = isMapping(changelog.exclude) ? changelog.exclude.labels : null;
  if (Array.isArray(exclude)) for (const label of exclude) if (typeof label === "string") labels.add(label.toLowerCase());
  if (Array.isArray(changelog.categories)) {
    for (const category of changelog.categories) {
      if (!isMapping(category) || !Array.isArray(category.labels)) continue;
      for (const label of category.labels) {
        if (typeof label === "string" && label !== "*") labels.add(label.toLowerCase());
      }
    }
  }
  return labels;
}

/** Checks the GitHub release-notes configuration mapping. */
export function validateReleaseConfig(document, label = "release config") {
  const problems = [];
  if (!isMapping(document)) return [`${label}: top level must be a mapping`];
  problemsForUnknownKeys(document, new Set(["changelog"]), label, problems);
  const changelog = document.changelog;
  if (!isMapping(changelog)) {
    problems.push(`${label}: changelog must be a mapping`);
    return problems;
  }
  problemsForUnknownKeys(changelog, new Set(["exclude", "categories"]), `${label}: changelog`, problems);
  const seen = new Map();
  const addLabel = (raw, where) => {
    if (!isNonEmptyString(raw)) {
      problems.push(`${where}: label must be a non-empty string`);
      return null;
    }
    if (raw !== raw.trim()) problems.push(`${where}: label '${raw}' has outer whitespace`);
    const key = raw.toLowerCase();
    if (seen.has(key)) {
      problems.push(`${where}: label '${raw}' duplicates '${seen.get(key)}'`);
    } else {
      seen.set(key, raw);
    }
    return key;
  };
  if ("exclude" in changelog) {
    if (!isMapping(changelog.exclude)) {
      problems.push(`${label}: changelog.exclude must be a mapping`);
    } else {
      problemsForUnknownKeys(changelog.exclude, new Set(["labels", "authors"]), `${label}: changelog.exclude`, problems);
      if (!("labels" in changelog.exclude) && !("authors" in changelog.exclude)) {
        problems.push(`${label}: changelog.exclude must declare labels or authors`);
      }
      if ("labels" in changelog.exclude) {
        if (!Array.isArray(changelog.exclude.labels) || changelog.exclude.labels.length === 0) {
          problems.push(`${label}: changelog.exclude.labels must be a non-empty list`);
        } else {
          changelog.exclude.labels.forEach((item, index) => addLabel(item, `${label}: exclude.labels[${index}]`));
        }
      }
      if ("authors" in changelog.exclude) {
        if (!Array.isArray(changelog.exclude.authors) || changelog.exclude.authors.length === 0) {
          problems.push(`${label}: changelog.exclude.authors must be a non-empty list`);
        } else {
          const seenAuthors = new Map();
          changelog.exclude.authors.forEach((raw, index) => {
            const where = `${label}: exclude.authors[${index}]`;
            if (!isNonEmptyString(raw)) {
              problems.push(`${where}: author must be a non-empty string`);
              return;
            }
            if (raw !== raw.trim()) problems.push(`${where}: author '${raw}' has outer whitespace`);
            if (!/^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}(?:\[bot\])?$/.test(raw)) {
              problems.push(`${where}: author '${raw}' is not a valid GitHub handle`);
            }
            const key = raw.toLowerCase();
            if (seenAuthors.has(key)) problems.push(`${where}: author '${raw}' duplicates '${seenAuthors.get(key)}'`);
            else seenAuthors.set(key, raw);
          });
        }
      }
    }
  }
  if (!Array.isArray(changelog.categories) || changelog.categories.length === 0) {
    problems.push(`${label}: changelog.categories must be a non-empty list`);
    return problems;
  }
  let wildcardCategories = 0;
  changelog.categories.forEach((category, index) => {
    const where = `${label}: categories[${index}]`;
    if (!isMapping(category)) {
      problems.push(`${where} must be a mapping`);
      return;
    }
    problemsForUnknownKeys(category, new Set(["title", "labels"]), where, problems);
    if (!isNonEmptyString(category.title)) problems.push(`${where}: title is required`);
    if (!Array.isArray(category.labels) || category.labels.length === 0) {
      problems.push(`${where}: labels must be a non-empty list`);
      return;
    }
    const hasWildcard = category.labels.includes("*");
    if (hasWildcard) {
      wildcardCategories += 1;
      if (category.labels.length !== 1) problems.push(`${where}: the '*' label must be alone in its category`);
      if (index !== changelog.categories.length - 1) problems.push(`${where}: the '*' category must be last`);
    }
    category.labels.forEach((item, labelIndex) => {
      const key = addLabel(item, `${where}.labels[${labelIndex}]`);
      if (key === "*" && wildcardCategories > 1) problems.push(`${where}: '*' may only appear once`);
    });
  });
  return problems;
}

/** Checks the funding configuration mapping. */
export function validateFundingConfig(document, label = "funding config") {
  const problems = [];
  if (!isMapping(document)) return [`${label}: top level must be a mapping`];
  problemsForUnknownKeys(document, FUNDING_KEYS, label, problems);
  const keys = Object.keys(document);
  if (keys.length === 0) problems.push(`${label}: at least one funding platform is required`);
  for (const key of keys) {
    const value = document[key];
    if (key === "github") {
      const handles = Array.isArray(value) ? value : [value];
      if (handles.length === 0 || handles.some((handle) => typeof handle !== "string" || !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(handle))) {
        problems.push(`${label}: github must be a handle or a non-empty list of handles`);
      }
      continue;
    }
    if (key === "custom") {
      if (!Array.isArray(value) || value.length === 0 || value.length > 4) {
        problems.push(`${label}: custom must be a list of 1 to 4 URLs`);
        continue;
      }
      for (const url of value) {
        if (typeof url !== "string") {
          problems.push(`${label}: custom entries must be URL strings`);
          continue;
        }
        try {
          const parsed = new URL(url);
          if (parsed.protocol !== "https:" && parsed.protocol !== "http:") problems.push(`${label}: custom URL '${url}' must use http or https`);
        } catch {
          problems.push(`${label}: custom URL '${url}' is not valid`);
        }
      }
      continue;
    }
    const entries = Array.isArray(value) ? value : [value];
    if (entries.length === 0 || entries.some((entry) => !isNonEmptyString(entry))) {
      problems.push(`${label}: ${key} must be a non-empty string or list of non-empty strings`);
    }
  }
  return problems;
}

const ACTION_TOP_KEYS = new Set(["name", "description", "author", "inputs", "outputs", "runs", "branding"]);

/** Checks composite-action metadata mappings. */
export function validateActionConfig(document, label = "action") {
  const problems = [];
  if (!isMapping(document)) return [`${label}: top level must be a mapping`];
  problemsForUnknownKeys(document, ACTION_TOP_KEYS, label, problems);
  if (!isNonEmptyString(document.name)) problems.push(`${label}: name is required`);
  if (!isNonEmptyString(document.description)) problems.push(`${label}: description is required`);
  if ("inputs" in document) {
    if (!isMapping(document.inputs)) {
      problems.push(`${label}: inputs must be a mapping`);
    } else {
      for (const [name, input] of Object.entries(document.inputs)) {
        const where = `${label}: inputs.${name}`;
        if (!isMapping(input)) {
          problems.push(`${where} must be a mapping`);
          continue;
        }
        problemsForUnknownKeys(input, new Set(["description", "required", "default", "deprecationMessage"]), where, problems);
        if (!isNonEmptyString(input.description)) problems.push(`${where}: description is required`);
        if ("required" in input && typeof input.required !== "boolean") problems.push(`${where}: required must be a boolean`);
      }
    }
  }
  if ("outputs" in document) {
    if (!isMapping(document.outputs)) {
      problems.push(`${label}: outputs must be a mapping`);
    } else {
      for (const [name, output] of Object.entries(document.outputs)) {
        const where = `${label}: outputs.${name}`;
        if (!isMapping(output)) {
          problems.push(`${where} must be a mapping`);
          continue;
        }
        problemsForUnknownKeys(output, new Set(["description", "value"]), where, problems);
        if (!isNonEmptyString(output.description)) problems.push(`${where}: description is required`);
        if (!isNonEmptyString(output.value)) problems.push(`${where}: value is required`);
      }
    }
  }
  const runs = document.runs;
  if (!isMapping(runs)) {
    problems.push(`${label}: runs must be a mapping`);
    return problems;
  }
  problemsForUnknownKeys(runs, new Set(["using", "steps"]), `${label}: runs`, problems);
  if (runs.using !== "composite") problems.push(`${label}: runs.using must be 'composite'`);
  if (!Array.isArray(runs.steps) || runs.steps.length === 0) {
    problems.push(`${label}: runs.steps must be a non-empty list`);
    return problems;
  }
  runs.steps.forEach((step, index) => {
    const where = `${label}: runs.steps[${index}]`;
    if (!isMapping(step)) {
      problems.push(`${where} must be a mapping`);
      return;
    }
    const keys = new Set(["name", "id", "if", "uses", "with", "env", "shell", "run", "working-directory"]);
    problemsForUnknownKeys(step, keys, where, problems);
    if ("uses" in step) {
      if (!isNonEmptyString(step.uses)) problems.push(`${where}: uses must be non-empty`);
    } else if ("run" in step) {
      if (!isNonEmptyString(step.run)) problems.push(`${where}: run must be non-empty`);
      if (!isNonEmptyString(step.shell)) problems.push(`${where}: composite run step requires shell`);
    } else {
      problems.push(`${where}: step needs uses or run`);
    }
  });
  return problems;
}

function walkYamlFiles(root, relDir, collected) {
  const fullDir = path.join(root, relDir);
  if (!fs.existsSync(fullDir)) return collected;
  for (const entry of fs.readdirSync(fullDir, { withFileTypes: true })) {
    const rel = path.posix.join(relDir, entry.name);
    if (entry.isDirectory()) walkYamlFiles(root, rel, collected);
    else if (entry.isFile() && /\.ya?ml$/.test(entry.name)) collected.push(rel);
  }
  return collected;
}

function collectStringValues(value, collected) {
  if (typeof value === "string") {
    collected.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) collectStringValues(item, collected);
  } else if (isMapping(value)) {
    for (const item of Object.values(value)) collectStringValues(item, collected);
  }
}

/** All problems in the repository's GitHub metadata files; empty when the contracts hold. */
export function checkGithubMeta(root) {
  const problems = [];
  const yamlFiles = walkYamlFiles(root, ".github", []).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const parsed = new Map();
  for (const rel of yamlFiles) {
    const full = path.join(root, rel);
    const text = fs.readFileSync(full, "utf8").replaceAll("\r\n", "\n");
    try {
      parsed.set(rel, parseYamlSubset(text, rel));
    } catch (error) {
      problems.push(error.message);
    }
  }
  for (const rel of Object.values(META_FILES)) {
    if (!fs.existsSync(path.join(root, rel))) problems.push(`${rel}: required GitHub metadata file is missing`);
  }
  const addProblems = (rel, list) => {
    for (const problem of list) problems.push(`${rel}: ${problem}`);
  };
  const docs = new Map();
  for (const [rel, document] of parsed) {
    if (rel.startsWith(".github/actions/") && rel.endsWith("/action.yml")) {
      addProblems(rel, validateActionConfig(document, rel));
      docs.set(rel, document);
    } else if (rel === META_FILES.funding) {
      addProblems(rel, validateFundingConfig(document, rel));
      docs.set(rel, document);
    } else if (rel === META_FILES.release) {
      addProblems(rel, validateReleaseConfig(document, rel));
      docs.set(rel, document);
    } else if (rel === META_FILES.issueConfig) {
      addProblems(rel, validateIssueConfig(document, rel));
      docs.set(rel, document);
    } else if (rel === META_FILES.discussionQa) {
      addProblems(rel, validateDiscussionForm(document, rel));
      docs.set(rel, document);
    } else if (rel === META_FILES.bugReport) {
      addProblems(rel, validateIssueForm(document, rel));
      docs.set(rel, document);
    } else if (rel.startsWith(".github/workflows/")) {
      if (!isMapping(document)) problems.push(`${rel}: workflow top level must be a mapping`);
      else {
        if (!("on" in document)) problems.push(`${rel}: workflow is missing 'on'`);
        if (!isMapping(document.jobs)) problems.push(`${rel}: workflow jobs must be a mapping`);
      }
    } else if (rel.startsWith(".github/ISSUE_TEMPLATE/")) {
      addProblems(rel, validateIssueForm(document, rel));
      docs.set(rel, document);
    } else if (rel.startsWith(".github/DISCUSSION_TEMPLATE/")) {
      addProblems(rel, validateDiscussionForm(document, rel));
      docs.set(rel, document);
    }
  }

  const releaseDoc = docs.get(META_FILES.release);
  const knownLabels = releaseLabelsOf(releaseDoc);
  for (const rel of docs.keys()) {
    const isForm =
      (rel.startsWith(".github/ISSUE_TEMPLATE/") && rel !== META_FILES.issueConfig) ||
      rel.startsWith(".github/DISCUSSION_TEMPLATE/");
    if (!isForm) continue;
    const document = docs.get(rel);
    if (!isMapping(document) || !("labels" in document)) continue;
    const labels = Array.isArray(document.labels)
      ? document.labels
      : typeof document.labels === "string"
        ? document.labels.split(",").map((item) => item.trim())
        : [];
    for (const label of labels) {
      if (isNonEmptyString(label) && !knownLabels.has(label.toLowerCase())) {
        problems.push(`${rel}: label '${label}' is not listed in ${META_FILES.release} exclude or categories`);
      }
    }
  }

  const configDoc = docs.get(META_FILES.issueConfig);
  let ownerSlug = null;
  let repoSlug = null;
  if (isMapping(configDoc)) {
    if (!Array.isArray(configDoc.contact_links)) {
      if (!("contact_links" in configDoc)) {
        problems.push(`${META_FILES.issueConfig}: contact_links must include the Discussions link`);
        problems.push(`${META_FILES.issueConfig}: contact_links must include the private security advisory link`);
      }
    } else {
      let discussionsLink = null;
      let securityLink = null;
      for (const link of configDoc.contact_links) {
        if (!isMapping(link) || typeof link.url !== "string") continue;
        const match =
          /^https:\/\/github\.com\/([^/#?]+)\/([^/#?]+)(?:\/(discussions(?:\/categories\/([a-z0-9]+(?:-[a-z0-9]+)*))?|security\/advisories\/new)|(#readme))$/.exec(
            link.url,
          );
        if (!match) {
          problems.push(
            `${META_FILES.issueConfig}: contact link '${link.url}' must point to this repository's Discussions, security advisories or #readme`,
          );
          continue;
        }
        if (ownerSlug === null) {
          ownerSlug = match[1];
          repoSlug = match[2];
        } else if (ownerSlug !== match[1] || repoSlug !== match[2]) {
          problems.push(`${META_FILES.issueConfig}: contact link '${link.url}' points to another repository`);
        }
        if (match[3] === "discussions" || match[3]?.startsWith("discussions/categories/")) {
          discussionsLink = link.url;
          if (match[4] && !fs.existsSync(path.join(root, `.github/DISCUSSION_TEMPLATE/${match[4]}.yml`))) {
            problems.push(`${META_FILES.issueConfig}: discussion category '${match[4]}' has no template file`);
          }
        } else if (match[3] === "security/advisories/new") {
          securityLink = link.url;
        } else if (match[5] === "#readme" && !fs.existsSync(path.join(root, "README.md"))) {
          problems.push(`${META_FILES.issueConfig}: contact link '${link.url}' requires README.md`);
        }
      }
      if (!discussionsLink) problems.push(`${META_FILES.issueConfig}: contact_links must include the Discussions link`);
      if (!securityLink) problems.push(`${META_FILES.issueConfig}: contact_links must include the private security advisory link`);
    }
  }

  const fundingDoc = docs.get(META_FILES.funding);
  if (isMapping(fundingDoc) && "github" in fundingDoc && ownerSlug) {
    const handles = Array.isArray(fundingDoc.github) ? fundingDoc.github : [fundingDoc.github];
    const lowerHandles = handles.filter((handle) => typeof handle === "string").map((handle) => handle.toLowerCase());
    if (!lowerHandles.includes(ownerSlug.toLowerCase())) {
      problems.push(`${META_FILES.funding}: github handles must include the repository owner '${ownerSlug}'`);
    }
  }

  const linkedStrings = [];
  for (const document of docs.values()) collectStringValues(document, linkedStrings);
  const blobUrls = new Set();
  for (const text of linkedStrings) {
    for (const match of text.matchAll(/https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/blob\/[A-Za-z0-9_.-]+\/([A-Za-z0-9_./-]+)/g)) {
      blobUrls.add(match[1]);
    }
  }
  for (const relPath of [...blobUrls].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (!fs.existsSync(path.join(root, ...relPath.split("/")))) {
      problems.push(`GitHub metadata links to missing repository path '${relPath}'`);
    }
  }
  return problems;
}
