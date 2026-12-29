import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// PD-886: collaboration and sharing stay out of scope for the local single-user editor. This contract
// pins the parity rows and summary counts, the absence of share/collab commands, routes and assets,
// the author-label defaults used by notes and properties, and the duplicate doc rows repaired here.

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");

const PARITY_STATUSES = ["같음", "일부", "없음", "범위 밖", "미확인"];
const APPS = ["doc", "sheet", "slide", "hwp", "pages"];

function parityRows(markdown) {
  const lines = markdown.split(/\r?\n/);
  const start = lines.findIndex((line) => line.startsWith("| 탭/그룹 |"));
  assert.ok(start >= 0, "parity table header");
  const rows = [];
  for (let index = start + 2; index < lines.length && lines[index].trim().startsWith("|"); index += 1) {
    if (!lines[index].trim().startsWith("|")) continue;
    const cells = lines[index].trim().slice(1, -1).split("|").map((cell) => cell.trim());
    if (cells.length !== 6) continue;
    rows.push({ line: index + 1, group: cells[0], command: cells[1], ours: cells[2], status: cells[3], evidence: cells[4], memo: cells[5] });
  }
  return rows;
}

function parityRow(file, group, command) {
  const row = parityRows(read(`docs/parity/${file}.md`)).find((item) => item.group === group && item.command === command);
  assert.ok(row, `${file}: missing parity row ${group} / ${command}`);
  return row;
}

function summaryRows(markdown) {
  const out = new Map();
  for (const line of markdown.split(/\r?\n/)) {
    if (!line.startsWith("| ")) continue;
    const cells = line.trim().slice(1, -1).split("|").map((cell) => cell.trim());
    if (cells.length !== 10) continue;
    if (!/^\d+$/.test(cells[1] ?? "")) continue;
    out.set(cells[0], cells.slice(1).map(Number));
  }
  return out;
}

function rangeOutsideRows(markdown) {
  const lines = markdown.split(/\r?\n/);
  const start = lines.findIndex((line) => line.startsWith("| 묶음 | 항목 | 이유 |"));
  assert.ok(start >= 0, "range-outside table header");
  const rows = [];
  for (let index = start + 2; index < lines.length && lines[index].startsWith("|"); index += 1) {
    const cells = lines[index].trim().slice(1, -1).split("|").map((cell) => cell.trim());
    if (cells.length === 3) rows.push({ line: index + 1, group: cells[0], item: cells[1], reason: cells[2] });
  }
  return rows;
}

test("PD-886: collaboration and sharing rows stay out of scope with policy references", () => {
  const doc = read("docs/parity/doc.md");
  const sheet = read("docs/parity/sheet.md");
  const slide = read("docs/parity/slide.md");
  const pages = read("docs/parity/pages.md");
  const hwp = read("docs/parity/hwp.md");

  const cases = [
    [doc, "파일", "계정·공유·피드백", "범위 밖", /PD-393/],
    [doc, "검토 ▸ 보호", "작성자 차단", "범위 밖", /PD-393.*PD-567/],
    [sheet, "검토 ▸ 메모", "스레드 댓글", "범위 밖", /PD-393/],
    [sheet, "검토 ▸ 보호", "통합 문서 공유", "범위 밖", /PD-393.*PD-567/],
    [slide, "슬라이드 쇼 ▸ 슬라이드 쇼 시작", "온라인 프레젠테이션", "범위 밖", /PD-393/],
    [pages, "공유", "공동 작업·공유", "범위 밖", /PD-393/],
  ];
  for (const [text, group, command, status, evidence] of cases) {
    const row = parityRows(text).find((item) => item.group === group && item.command === command);
    assert.ok(row, `${group} / ${command}`);
    assert.equal(row.status, status, `${command} status`);
    assert.equal(row.ours, "—", `${command} has no UI`);
    assert.match(row.evidence, evidence, `${command} evidence`);
  }

  const slideComments = parityRow("slide", "검토 ▸ 메모", "새 메모·삭제·이전·다음·메모 표시");
  assert.match(slideComments.memo, /메모 답글 편집은 범위 밖\(PD-393\)/);

  const sheetTrack = parityRow("sheet", "검토 ▸ 보호", "변경 내용 추적");
  assert.equal(sheetTrack.status, "없음");
  assert.match(sheetTrack.evidence, /PD-564/);
  assert.match(sheetTrack.memo, /SHEET 메뉴·명령 팔레트에는 보이지 않는다/);
  assert.match(sheetTrack.memo, /엔진과 화면이 없다/);

  const hwpTrack = parityRow("hwp", "검토", "변경 내용 추적");
  assert.equal(hwpTrack.status, "일부");
  assert.match(hwpTrack.evidence, /PD-1116/);
  assert.match(hwpTrack.memo, /resolveTrackChange/);

  const office = read("docs/office-parity.md");
  const cloud = rangeOutsideRows(office).find((row) => row.group === "클라우드·계정");
  assert.ok(cloud);
  for (const word of ["계정·공유·피드백", "공동 작업", "온라인 프레젠테이션", "스레드 댓글"]) assert.ok(cloud.item.includes(word), word);
  assert.match(cloud.reason, /PD-393.*PD-416/);
  const policy = read("docs/policy-decisions.md");
  assert.match(policy, /^## PD-393 /m);
  assert.match(policy, /한글\(HWP\)·PDF·BASE·BOARD는 이 표에 넣지 않는다/);
  assert.match(policy, /클라우드 공동 편집/);
  assert.match(policy, /^## PD-416 /m);
  assert.match(policy, /PD-393`의 실시간 공동 편집 제외 기준/);
});

test("PD-886: no share or collaboration menus, commands or orphan assets exist in any module", () => {
  const forbidden = [
    "계정·공유", "공동 작업", "공동 편집", "통합 문서 공유", "공유 링크", "공유하기", "초대",
    "온라인 프레젠테이션", "스레드 댓글", "메모 답글", "작성자 차단", "버전 기록", "공유 설정", "링크 공유",
  ];
  const scanFiles = [
    ...fs.readdirSync(path.join(REPO, "crates/consorsoffice-app/ui")).filter((name) => name.endsWith(".js") || name.endsWith(".html")).map((name) => `crates/consorsoffice-app/ui/${name}`),
    ...fs.readdirSync(path.join(REPO, "crates/consorsoffice-desktop/src/native_menu"), { recursive: true }).filter((name) => name.endsWith(".rs")).map((name) => `crates/consorsoffice-desktop/src/native_menu/${name}`),
    "apps/hwp-studio/index.html",
    ...fs.readdirSync(path.join(REPO, "apps/hwp-studio/src"), { recursive: true }).filter((name) => name.endsWith(".ts")).map((name) => `apps/hwp-studio/src/${name}`),
  ];
  for (const rel of scanFiles) {
    const text = read(rel);
    for (const word of forbidden) assert.equal(text.includes(word), false, `${rel} must not carry ${word}`);
  }

  const html = read("crates/consorsoffice-app/ui/index.html");
  const trackItems = html.split(/\r?\n/).filter((line) => line.includes("data-studio-menu-cmd=\"review-track\""));
  assert.equal(trackItems.length, 1);
  assert.match(trackItems[0], /data-kinds="DOC PAGES"/, "SHEET/SLIDE/PDF/BASE/BOARD have no change-tracking menu item");

  const palette = read("crates/consorsoffice-app/ui/app-palette.js");
  for (const mod of ["SHEET", "SLIDE", "PDF"]) {
    const line = palette.split(/\r?\n/).find((item) => item.trimStart().startsWith(`${mod}: new Set(`));
    assert.ok(line, `${mod} palette exclusions`);
    assert.ok(line.includes("\"review-track\""), `${mod} excludes the unsupported review-track command`);
  }
  const layouts = fs.readdirSync(path.join(REPO, "crates/consorsoffice-desktop/src/native_menu/layout")).filter((name) => name.endsWith(".rs"));
  const trackOwners = layouts.filter((name) => read(`crates/consorsoffice-desktop/src/native_menu/layout/${name}`).includes("\"tool:review-track\"")).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  assert.deepEqual(trackOwners, ["doc.rs", "pages.rs"], "only DOC and Pages native menus carry change tracking");

  const files = execFileSync("git", ["ls-files"], { cwd: REPO, encoding: "utf8" }).split("\n").filter(Boolean);
  const shareAsset = /(^|[/_.-])(share|sharing|collab|collaboration|invite|share-link|shared-link)([/_.-]|$)/i;
  const contractTest = "scripts/test-collaboration-sharing-contract-pd886.mjs";
  assert.deepEqual(files.filter((file) => file !== contractTest && shareAsset.test(file)), [], "no share or collaboration asset files");
  const assets = files.filter((file) => file.startsWith("assets/"));
  assert.deepEqual(assets.filter((file) => /share|collab|invite/i.test(file)), []);
});

test("PD-886: no share IPC command or route is exposed", () => {
  const lib = read("crates/consorsoffice-app/src/lib.rs");
  const start = lib.indexOf("match command {");
  const end = lib.indexOf("other => Err", start);
  assert.ok(start > 0 && end > start, "IPC dispatch block");
  const block = lib.slice(start, end);
  const commands = [...block.matchAll(/"([a-z_]+)"/g)].map((match) => match[1])
    .filter((name) => name !== "bench" && name !== "run_engine_benchmark");
  assert.equal(commands.length, 16, "16 IPC commands");
  const shareLike = /(^|_)(share|sharing|collab|collaboration|invite|permission|expire)(_|$)/;
  assert.deepEqual(commands.filter((name) => shareLike.test(name)), []);

  const appCommands = [...read("crates/consorsoffice-desktop/src/app_commands.rs").matchAll(/"([a-z_]+)"/g)].map((match) => match[1]);
  assert.ok(appCommands.length > 0);
  assert.deepEqual(appCommands.filter((name) => shareLike.test(name)), []);

  const routes = [...read("crates/consorsoffice-app/src/http_server.rs").matchAll(/"(\/[A-Za-z0-9_./-]*)"/g)].map((match) => match[1]);
  assert.ok(routes.includes("/api/ipc"));
  assert.deepEqual(routes.filter((route) => /share|collab|invite/i.test(route)), []);
  const auth = read("crates/consorsoffice-app/src/http_server.rs");
  assert.match(auth, /127\.0\.0\.1/);
  assert.match(auth, /localhost/);
});

test("PD-886: author labels use 작성자, empty author input is refused and legacy DOCX invents no creator", () => {
  for (const rel of [
    "crates/consorsoffice-app/ui/doc-notes.js",
    "crates/consorsoffice-app/ui/slide-comments.js",
    "crates/consorsoffice-app/ui/sheet-note-ui.js",
  ]) {
    assert.match(read(rel), /const DEFAULT_AUTHOR = "작성자";/, `${rel} default author`);
  }
  assert.match(read("crates/consorsoffice-app/ui/doc-options.js"), /userName: "작성자"/);
  assert.match(read("crates/consorsoffice-app/ui/save-payload-doc-meta.js"), /eoAuthor \|\| "작성자"/);
  assert.match(read("crates/consorsoffice-app/ui/save-payload.js"), /eoRevAuthor \|\| "작성자"/);
  assert.match(read("crates/consorsoffice-app/ui/office-props.js"), /const KEYS = \["title", "subject", "author", "keywords", "comments"\];/);
  assert.match(read("crates/consorsoffice-app/ui/office-props.js"), /if \(!raw \|\| typeof raw !== "object" \|\| Array\.isArray\(raw\)\) return null;/);
  assert.match(read("crates/consorsoffice-app/ui/office-props.js"), /return any \? out : null;/);

  const sharedParts = read("crates/consorsoffice-formats/src/ooxml_shared_parts.rs");
  assert.equal(sharedParts.includes("dc:creator>ConsorsOffice"), false, "no invented creator in core properties");
  assert.match(sharedParts, /<dc:title>\{\}<\/dc:title>",\s*"<\/cp:coreProperties>"/);
  assert.match(sharedParts, /optional\("dc:creator", &properties\.author\)/);
  assert.match(read("crates/consorsoffice-formats/tests/format_core/output_container_spec_validity.rs"), /!core\.contains\("dc:creator"\)/);

  const docNotes = read("crates/consorsoffice-app/ui/doc-notes.js");
  assert.match(docNotes, /if \(!root \|\| !cleanText\) return \{ changed: false \};/, "empty comment text is refused");
  const slideComments = read("crates/consorsoffice-app/ui/slide-comments.js");
  assert.match(slideComments, /if \(!author \|\| text\.trim\(\) === ""/, "empty slide comment author or text is refused");
});

test("PD-886: multi-window editing is isolated by sheet session owner and expiry", () => {
  const session = read("crates/consorsoffice-app/src/sheet_session.rs");
  assert.match(session, /A\s+\/\/! session id is only valid for the window \(owner\) that opened it\./);
  assert.match(session, /pub\(crate\) const EXPIRED: &str = "\{\\"expired\\":true\}";/);
  assert.match(session, /No such session for this owner \(expired, evicted, closed, or another window's\)\./);
  const tests = read("crates/consorsoffice-app/src/sheet_session_tests.rs");
  for (const name of [
    "unknown_closed_and_owner_closed_sessions_answer_expired_not_an_error",
    "a_session_belongs_to_the_owner_that_opened_it",
    "an_idle_session_expires",
  ]) {
    assert.ok(tests.includes(`fn ${name}(`), name);
  }
});

test("PD-886: parity tables have no near-duplicate rows and repaired summary counts match", () => {
  for (const app of APPS) {
    const rows = parityRows(read(`docs/parity/${app}.md`));
    assert.ok(rows.length > 0, app);
    for (const row of rows) assert.ok(PARITY_STATUSES.includes(row.status), `${app}:${row.line} status`);
    const normalized = (command) => command.replace(/[\s·…()<>▸-]+/g, "");
    const seen = new Map();
    for (const row of rows) {
      const key = `${row.group}\u0000${normalized(row.command)}`;
      assert.equal(seen.has(key), false, `${app}.md:${row.line} duplicates line ${seen.get(key)}: ${row.group} / ${row.command}`);
      seen.set(key, row.line);
    }
  }

  const docRows = parityRows(read("docs/parity/doc.md"));
  const pdfRow = parityRow("doc", "파일", "내보내기 ▸ PDF/XPS 문서 만들기 ▸ PDF");
  assert.equal(pdfRow.status, "같음");
  assert.match(pdfRow.evidence, /PD-559/);
  assert.match(pdfRow.evidence, /PD-564/);
  const xpsRow = parityRow("doc", "파일", "내보내기 ▸ PDF/XPS 문서 만들기 ▸ XPS");
  assert.equal(xpsRow.status, "범위 밖");
  assert.match(xpsRow.evidence, /PD-559/);
  assert.match(xpsRow.evidence, /PD-564/);
  assert.equal(docRows.filter((row) => row.command.includes("PDF/XPS 문서 만들기")).length, 2, "one PDF row and one XPS row");

  const office = read("docs/office-parity.md");
  const rangeRows = rangeOutsideRows(office);
  const rangePairs = new Set();
  for (const row of rangeRows) {
    const key = `${row.group}\u0000${row.item}`;
    assert.equal(rangePairs.has(key), false, `office-parity.md:${row.line} duplicate range-outside row: ${row.group} / ${row.item}`);
    rangePairs.add(key);
  }
  const koreanRows = rangeRows.filter((row) => row.group === "한국어 전용");
  assert.equal(koreanRows.length, 1, "one 한국어 전용 row");
  const fileFormatRows = rangeRows.filter((row) => row.group === "파일 형식");
  assert.equal(fileFormatRows.length, 1, "one 파일 형식 row");
  assert.match(fileFormatRows[0].reason, /PD-564/);

  const summary = summaryRows(office);
  assert.deepEqual(summary.get("문서"), [188, 137, 18, 4, 29, 0, 0, 27, 14]);
  assert.deepEqual(summary.get("합계"), [694, 539, 47, 17, 91, 0, 0, 89, 29]);
  assert.match(office, /^- PD-886\(협업·공유 계약\):/m);
  assert.match(office, /^- PD-947\(모달 전수 매칭 배치 18\):/m);
});
