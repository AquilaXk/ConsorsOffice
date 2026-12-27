import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

export const POLICY_REL = "docs/policy-decisions.md";

// Legacy numbers left unassigned when concurrent branches were merged with unique IDs.
// A new gap outside this list means a heading was dropped or misnumbered.
export const KNOWN_VACANT_PD_NUMBERS = new Set([
  295, 497, 578, 580, 583, 584, 585, 587, 588, 598, 600, 603, 604, 605, 606, 610, 675, 678,
  906, 907, 908, 909, 910, 911, 913, 932, 933, 934, 935, 936, 937, 938, 939, 940,
  941, 942, 943, 944, 945, 946, 947, 948, 950, 951, 952, 953, 954, 955, 956, 957,
  958, 959, 960, 961, 962, 963,
  965, 966, 967, 968, 969, 970, 971, 972, 973, 974, 975, 976, 977, 978, 979, 980,
  981, 982, 983, 984, 985, 986, 987, 988, 989, 990, 991, 992, 993, 994, 995, 996,
  998, 999, 1000, 1001, 1002, 1003, 1004, 1005, 1006, 1007, 1008, 1009, 1010,
  1011, 1012, 1013, 1014, 1015, 1016, 1017, 1018, 1019, 1020, 1021, 1022, 1023,
  1024, 1025, 1026, 1027, 1028, 1029, 1030, 1031,
  1033, 1034, 1035, 1036, 1037, 1038, 1039,
  1041, 1042, 1043, 1044, 1045, 1046, 1047, 1048, 1049, 1050, 1051, 1052, 1053, 1054, 1055,
  1056, 1057, 1058, 1059, 1060, 1061, 1062, 1063, 1064, 1065, 1066, 1067, 1068, 1069, 1070,
  1072, 1073, 1074, 1075, 1076, 1077, 1078, 1079,
  1081, 1082,
]);

// Test-only identifiers that are not policy decision numbers.
const FIXTURE_PD_REFS = new Map([
  ["scripts/test-rhwp-bump-check.mjs", new Set([901, 902])],
]);

// The contract test contains deliberately broken policy fixtures.
const SELF_TEST_FILES = new Set(["scripts/test-policy-decisions-contract.mjs"]);

const BINARY_EXTENSIONS = new Set([
  ".png", ".jpg", ".jpeg", ".webp", ".gif", ".ico", ".woff", ".woff2", ".ttf", ".otf",
  ".wasm", ".pdf", ".zip", ".docx", ".xlsx", ".pptx", ".hwp", ".hwpx", ".pages", ".bin",
  ".exe", ".dmg", ".deb", ".rpm", ".appimage", ".rlib", ".mp4", ".webm",
]);

const HEADING_RE = /^## PD-(\d{3,4})([:.] | — )(.+)$/;
const LOOSE_HEADING_RE = /^## PD-\d/;
const DECISION_LABEL_RE =
  /^- \*\*Decision\s*\(\s*(?:`?PD-\d+`?(?:\s*[/,&]\s*`?PD-\d+`?)*)\s*\)\*\*/;
const PD_REF_RE = /PD-(\d{3,4})(?!\d)/g;

const pad = (n) => String(n).padStart(3, "0");
const toPosix = (value) => value.split(path.sep).join("/");

function decodeUtf8(buffer) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  } catch {
    return null;
  }
}

function trackedFilesFromGit(root) {
  try {
    const raw = execFileSync("git", ["ls-files", "-z"], {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    });
    return raw.split("\0").filter(Boolean);
  } catch {
    return null;
  }
}

function collectLegacyIds(lines, start, end) {
  const ids = new Set();
  let inLegacyHeading = false;
  for (let i = start; i < end; i += 1) {
    const line = lines[i];
    if (line.startsWith("### ")) {
      inLegacyHeading = true;
      for (const match of line.matchAll(/PD-(\d{3,4})\s*~\s*PD-(\d{3,4})/g)) {
        const from = Number(match[1]);
        const to = Number(match[2]);
        for (let n = from; n <= to; n += 1) ids.add(n);
      }
      for (const match of line.matchAll(PD_REF_RE)) ids.add(Number(match[1]));
    } else if (line.startsWith("## ")) {
      inLegacyHeading = false;
    } else if (inLegacyHeading && DECISION_LABEL_RE.test(line)) {
      const label = DECISION_LABEL_RE.exec(line)[0];
      for (const match of label.matchAll(/PD-(\d+)/g)) ids.add(Number(match[1]));
    } else if (inLegacyHeading && /^\s+\d+\.\s+\*\*PD-\d+/.test(line)) {
      for (const match of line.matchAll(PD_REF_RE)) ids.add(Number(match[1]));
    }
  }
  return ids;
}

export function parsePolicyDecisions(text) {
  const lines = text.split("\n");
  const sections = [];
  let current = null;
  let currentLines = [];
  const flush = () => {
    if (current) {
      current.lines = currentLines;
      sections.push(current);
    }
    current = null;
    currentLines = [];
  };
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const heading = HEADING_RE.exec(line);
    if (heading) {
      flush();
      current = { number: Number(heading[1]), line: index + 1, title: heading[3].trim() };
      continue;
    }
    if (line.startsWith("## ")) {
      flush();
      continue;
    }
    if (current) currentLines.push({ line: index + 1, text: line });
  }
  flush();

  const firstSectionLine = sections.length > 0 ? sections[0].line - 1 : lines.length;
  const legacyStart = lines.findIndex((line) => line.startsWith("## 초기 기록"));
  const legacyIds = collectLegacyIds(
    lines,
    legacyStart >= 0 ? legacyStart + 1 : 0,
    firstSectionLine
  );
  const validIds = new Set([...sections.map((section) => section.number), ...legacyIds]);
  return { lines, sections, legacyIds, validIds };
}

function checkTextIntegrity(buffer, problems) {
  if (buffer.length === 0) {
    problems.push(`${POLICY_REL} is empty`);
    return null;
  }
  if (buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    problems.push(`${POLICY_REL} starts with a UTF-8 BOM`);
  }
  if (buffer.includes(0)) problems.push(`${POLICY_REL} contains NUL bytes`);
  const text = decodeUtf8(buffer);
  if (text === null) {
    problems.push(`${POLICY_REL} is not valid UTF-8`);
    return null;
  }
  if (text.includes("\r")) problems.push(`${POLICY_REL} contains CR line endings`);
  if (text.includes("\uFFFD")) problems.push(`${POLICY_REL} contains U+FFFD replacement characters`);
  if (!text.endsWith("\n")) problems.push(`${POLICY_REL} does not end with a newline`);
  return text;
}

function checkExternalReferences(root, trackedFiles, validIds, problems) {
  let policyReferenced = false;
  for (const rel of trackedFiles) {
    if (rel === POLICY_REL || SELF_TEST_FILES.has(rel)) continue;
    if (rel.startsWith(".scratch/")) continue;
    if (BINARY_EXTENSIONS.has(path.extname(rel).toLowerCase())) continue;
    const full = path.join(root, ...rel.split("/"));
    if (!fs.existsSync(full)) continue;
    let buffer;
    try {
      buffer = fs.readFileSync(full);
    } catch {
      continue;
    }
    if (buffer.includes(0)) continue;
    if (!buffer.includes("PD-") && !buffer.includes("policy-decisions.md")) continue;
    const text = buffer.toString("utf8");
    if (text.includes("policy-decisions.md")) policyReferenced = true;
    const fixtureRefs = FIXTURE_PD_REFS.get(rel) ?? new Set();
    let lineNumber = 0;
    for (const line of text.split("\n")) {
      lineNumber += 1;
      for (const match of line.matchAll(PD_REF_RE)) {
        const number = Number(match[1]);
        if (validIds.has(number) || fixtureRefs.has(number)) continue;
        problems.push(`${rel}:${lineNumber} references missing PD-${pad(number)}`);
      }
    }
  }
  if (trackedFiles.length > 0 && !policyReferenced) {
    problems.push(`${POLICY_REL} is not referenced by any other tracked file`);
  }
}

export function checkPolicyDecisions(root, options = {}) {
  const problems = [];
  const full = path.join(root, ...POLICY_REL.split("/"));
  if (!fs.existsSync(full)) return [`Missing required policy file: ${POLICY_REL}`];
  const buffer = fs.readFileSync(full);
  const text = checkTextIntegrity(buffer, problems);
  if (text === null) return problems;

  const { lines, sections, validIds } = parsePolicyDecisions(text);

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (LOOSE_HEADING_RE.test(line) && !HEADING_RE.test(line)) {
      problems.push(`${POLICY_REL}:${index + 1} malformed PD heading: ${line.slice(0, 80)}`);
    }
  }

  const byNumber = new Map();
  const byTitle = new Map();
  for (const section of sections) {
    if (!byNumber.has(section.number)) byNumber.set(section.number, []);
    byNumber.get(section.number).push(section);
    const key = section.title.replace(/\s+/g, " ").trim();
    if (!byTitle.has(key)) byTitle.set(key, []);
    byTitle.get(key).push(section);
  }
  for (const [number, list] of byNumber) {
    if (list.length > 1) {
      problems.push(
        `PD-${pad(number)} has duplicate headings at lines ${list.map((s) => s.line).join(", ")}`
      );
    }
  }
  for (const [title, list] of byTitle) {
    if (list.length > 1) {
      problems.push(
        `Duplicate PD title "${title.slice(0, 60)}" at PD-${list.map((s) => pad(s.number)).join(", PD-")}`
      );
    }
  }

  for (const section of sections) {
    let hasDecision = false;
    for (const { line, text: bodyLine } of section.lines) {
      if (/^- \*\*Decision\b/.test(bodyLine)) hasDecision = true;
      if (!DECISION_LABEL_RE.test(bodyLine)) continue;
      const label = DECISION_LABEL_RE.exec(bodyLine)[0];
      const labelIds = [...label.matchAll(/PD-(\d+)/g)].map((match) => Number(match[1]));
      for (const id of labelIds) {
        if (id !== section.number) {
          problems.push(
            `${POLICY_REL}:${line} PD-${pad(section.number)} Decision label names PD-${pad(id)}`
          );
        }
      }
      if (labelIds.length > 1) {
        problems.push(
          `${POLICY_REL}:${line} PD-${pad(section.number)} Decision label lists multiple IDs`
        );
      }
    }
    if (!hasDecision) {
      problems.push(`${POLICY_REL}:${section.line} PD-${pad(section.number)} has no Decision field`);
    }
  }

  const numbers = [...byNumber.keys()].sort((a, b) => a - b);
  if (numbers.length > 0) {
    const min = numbers[0];
    const max = numbers[numbers.length - 1];
    for (let number = min; number <= max; number += 1) {
      if (!byNumber.has(number) && !KNOWN_VACANT_PD_NUMBERS.has(number)) {
        problems.push(`Unexpected missing PD number PD-${pad(number)} between PD-${pad(min)} and PD-${pad(max)}`);
      }
      if (byNumber.has(number) && KNOWN_VACANT_PD_NUMBERS.has(number)) {
        problems.push(`PD-${pad(number)} is listed as vacant but has a heading`);
      }
    }
    const last = sections[sections.length - 1];
    if (last.number !== max) {
      problems.push(`Highest PD number PD-${pad(max)} is not the last PD section (last is PD-${pad(last.number)})`);
    }
  }

  let currentSection = null;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const heading = HEADING_RE.exec(line);
    if (heading) currentSection = Number(heading[1]);
    for (const match of line.matchAll(PD_REF_RE)) {
      const number = Number(match[1]);
      if (validIds.has(number)) continue;
      problems.push(
        `${POLICY_REL}:${index + 1}${currentSection !== null ? ` (PD-${pad(currentSection)})` : ""} references missing PD-${pad(number)}`
      );
    }
  }

  const trackedFiles = options.trackedFiles ?? trackedFilesFromGit(root) ?? [];
  checkExternalReferences(root, trackedFiles.map(toPosix), validIds, problems);
  return problems;
}

export function policyDecisionStats(root) {
  const text = fs.readFileSync(path.join(root, ...POLICY_REL.split("/")), "utf8");
  const { sections, legacyIds } = parsePolicyDecisions(text);
  const numbers = sections.map((section) => section.number);
  const max = Math.max(...numbers);
  const min = Math.min(...numbers);
  const present = new Set(numbers);
  const vacant = [];
  for (let n = min; n <= max; n += 1) if (!present.has(n)) vacant.push(n);
  return {
    sections: sections.length,
    legacyIds: legacyIds.size,
    min,
    max,
    vacant,
    duplicates: numbers.length - present.size,
  };
}
