import fs from "node:fs";
import path from "node:path";

export const PARITY_APPS = [
  { label: "문서", file: "doc" },
  { label: "시트", file: "sheet" },
  { label: "슬라이드", file: "slide" },
  { label: "한글", file: "hwp" },
  { label: "Pages", file: "pages" },
];

export const PARITY_STATUSES = ["같음", "일부", "없음", "범위 밖", "미확인"];

const SUMMARY_COLUMNS = [
  "항목",
  "같음",
  "일부",
  "없음",
  "범위 밖",
  "미확인",
  "문구 불일치",
  "구성 차이",
  "문구 미검증",
];

function splitCells(line) {
  const trimmed = line.trim();
  if (!trimmed.startsWith("|") || !trimmed.endsWith("|")) return [];
  return trimmed.slice(1, -1).split("|").map((cell) => cell.trim());
}

function isSeparatorRow(cells) {
  return cells.length > 0 && cells.every((cell) => /^:?-+:?$/.test(cell));
}

function parseParityTable(markdown, relPath) {
  const lines = markdown.split(/\r?\n/);
  const start = lines.findIndex((line) => line.startsWith("| 탭/그룹 |"));
  if (start < 0) return { rows: [], problems: [`${relPath}: missing parity table header`] };

  const problems = [];
  const header = splitCells(lines[start]);
  if (header.length !== 6) {
    problems.push(`${relPath}:${start + 1} parity table header must have 6 cells, found ${header.length}`);
  }
  const separator = splitCells(lines[start + 1] ?? "");
  if (separator.length !== 6 || !isSeparatorRow(separator)) {
    problems.push(`${relPath}:${start + 2} parity table separator row is missing or malformed`);
  }

  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^#{1,6}\s/.test(lines[index])) {
      end = index;
      break;
    }
  }

  const entries = [];
  for (let index = start + 2; index < end; index += 1) {
    const line = lines[index];
    if (line.trim() === "" || !line.trim().startsWith("|")) continue;
    const cells = splitCells(line);
    if (cells.length !== 6) {
      problems.push(`${relPath}:${index + 1} parity row must have 6 cells, found ${cells.length}`);
      continue;
    }
    if (isSeparatorRow(cells)) continue;
    entries.push({ line: index + 1, cells });
  }

  if (entries.length > 0) {
    const firstLine = entries[0].line;
    const lastLine = entries[entries.length - 1].line;
    for (let lineNumber = firstLine + 1; lineNumber < lastLine; lineNumber += 1) {
      if (lines[lineNumber - 1].trim() === "") {
        problems.push(`${relPath}:${lineNumber} blank line inside parity table`);
      }
    }
  }

  const seen = new Map();
  const rows = [];
  for (const { line, cells } of entries) {
    if (!PARITY_STATUSES.includes(cells[3])) {
      problems.push(`${relPath}:${line} unknown parity status "${cells[3]}" for "${cells[1]}"`);
    }
    const key = `${cells[0]}\u0000${cells[1]}`;
    if (seen.has(key)) {
      problems.push(`${relPath}:${line} duplicate parity row for "${cells[1]}" (first at line ${seen.get(key)})`);
    } else {
      seen.set(key, line);
    }
    rows.push({ group: cells[0], command: cells[1], ours: cells[2], status: cells[3], evidence: cells[4], memo: cells[5] });
  }
  return { rows, problems };
}

function countRows(rows) {
  const counts = Object.fromEntries(PARITY_STATUSES.map((status) => [status, 0]));
  for (const row of rows) {
    if (row.status in counts) counts[row.status] += 1;
  }
  return {
    total: rows.length,
    ...counts,
    structure: rows.filter((row) => row.ours.includes("≠") && !row.ours.includes("≠?")).length,
    unverified: rows.filter((row) => row.ours.includes("≠?")).length,
  };
}

function parseSummaryTable(markdown, relPath) {
  const lines = markdown.split(/\r?\n/);
  const headerIndex = lines.findIndex((line) => line.startsWith("| 앱 | 항목 |"));
  if (headerIndex < 0) return { rows: new Map(), problems: [`${relPath}: missing parity summary header`] };

  const problems = [];
  const rows = new Map();
  for (let index = headerIndex + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line.trim().startsWith("|")) {
      if (line.trim() === "") continue;
      break;
    }
    const cells = splitCells(line);
    if (cells.length !== 10) {
      if (!isSeparatorRow(cells)) problems.push(`${relPath}:${index + 1} summary row must have 10 cells, found ${cells.length}`);
      continue;
    }
    if (isSeparatorRow(cells)) continue;
    if (index === headerIndex + 1) continue;
    const name = cells[0];
    if (rows.has(name)) problems.push(`${relPath}:${index + 1} duplicate summary row for "${name}"`);
    const numbers = cells.slice(1).map((cell) => Number(cell));
    if (numbers.some((value) => !Number.isFinite(value))) {
      problems.push(`${relPath}:${index + 1} summary row "${name}" has a non-numeric cell`);
      continue;
    }
    rows.set(name, numbers);
  }
  return { rows, problems };
}

export function checkParitySummary(root) {
  const errors = [];
  const countsByApp = new Map();
  for (const { label, file } of PARITY_APPS) {
    const relPath = `docs/parity/${file}.md`;
    const fullPath = path.join(root, relPath);
    if (!fs.existsSync(fullPath)) {
      errors.push(`${relPath} is missing`);
      continue;
    }
    const parsed = parseParityTable(fs.readFileSync(fullPath, "utf8"), relPath);
    for (const problem of parsed.problems) errors.push(problem);
    if (parsed.problems.length === 0) countsByApp.set(label, countRows(parsed.rows));
  }

  const summaryRel = "docs/office-parity.md";
  const summaryPath = path.join(root, summaryRel);
  if (!fs.existsSync(summaryPath)) {
    errors.push(`${summaryRel} is missing`);
    return errors;
  }
  const summary = parseSummaryTable(fs.readFileSync(summaryPath, "utf8"), summaryRel);
  for (const problem of summary.problems) errors.push(problem);
  if (countsByApp.size !== PARITY_APPS.length) return errors;

  const expectedNames = [...PARITY_APPS.map((app) => app.label), "합계"];
  for (const name of expectedNames) {
    if (!summary.rows.has(name)) errors.push(`${summaryRel}: missing summary row "${name}"`);
  }
  for (const name of summary.rows.keys()) {
    if (!expectedNames.includes(name)) errors.push(`${summaryRel}: unexpected summary row "${name}"`);
  }

  const expectedTotals = new Array(9).fill(0);
  for (const { label } of PARITY_APPS) {
    const counts = countsByApp.get(label);
    const expected = [
      counts.total,
      counts["같음"],
      counts["일부"],
      counts["없음"],
      counts["범위 밖"],
      counts["미확인"],
      0,
      counts.structure,
      counts.unverified,
    ];
    for (let index = 0; index < expected.length; index += 1) expectedTotals[index] += expected[index];
    const actual = summary.rows.get(label);
    if (!actual) continue;
    for (let index = 0; index < expected.length; index += 1) {
      if (actual[index] !== expected[index]) {
        errors.push(`${summaryRel}: ${label} ${SUMMARY_COLUMNS[index]} is ${actual[index]}, expected ${expected[index]}`);
      }
    }
  }

  const totalRow = summary.rows.get("합계");
  if (totalRow) {
    for (let index = 0; index < expectedTotals.length; index += 1) {
      if (totalRow[index] !== expectedTotals[index]) {
        errors.push(`${summaryRel}: 합계 ${SUMMARY_COLUMNS[index]} is ${totalRow[index]}, expected ${expectedTotals[index]}`);
      }
    }
  }
  return errors;
}
