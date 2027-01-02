// 암호화 OOXML 경계 가드(PD-1185): 프로덕션 코드는 외부 엔진 크레이트의 직접 컨테이너 암호
// 열기·쓰기 API를 부르지 않고 우리 OLE2 판독기 경유 경로만 쓴다. 시험 코드 예외는 명시 목록과
// 정확히 같은 파일·횟수로 고정한다. ZIP 부분 재압축은 FreshZipPackage(방금 만든 패키지) 신뢰
// 입력에만 허용하고, 비신뢰 입력용 verified 모드가 inflate+CRC 검사를 제공한다.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const DIRECT_CONTAINER_APIS = [
  "decrypt_agile_ooxml_bytes",
  "encrypt_agile_ooxml_bytes",
  "from_encrypted_xlsx_bytes",
  "to_encrypted_xlsx_bytes",
  "read_agile_ole2_container",
  "write_agile_ole2_container",
];

// 시험 코드 예외: Step 5B에서 외부 xlsx6 크레이트 완전 제거 이후 예외 0건.
const TEST_EXCEPTIONS = new Map();

const read = (rel) => fs.readFileSync(path.join(REPO, ...rel.split("/")), "utf8");

function rustFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "target" || entry.name === "node_modules") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) rustFiles(full, out);
    else if (entry.name.endsWith(".rs")) out.push(path.relative(REPO, full).split(path.sep).join("/"));
  }
  return out;
}

const isTestFile = (rel) =>
  rel.includes("/tests/") || /(^|\/)tests\.rs$/.test(rel) || /_tests\.rs$/.test(rel);

function stripRustComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
}

function countToken(code, token) {
  let count = 0;
  for (let at = code.indexOf(token); at >= 0; at = code.indexOf(token, at + token.length)) {
    const before = at === 0 ? "" : code[at - 1];
    const after = code[at + token.length] ?? "";
    if (!/[A-Za-z0-9_]/.test(before) && !/[A-Za-z0-9_]/.test(after)) count += 1;
  }
  return count;
}

test("production code never calls the external engine's direct container crypto API", () => {
  const all = [...rustFiles(path.join(REPO, "crates")), ...rustFiles(path.join(REPO, "apps"))];
  const productionHits = [];
  const testHits = new Map();
  for (const rel of all) {
    const code = stripRustComments(read(rel));
    const hits = {};
    for (const api of DIRECT_CONTAINER_APIS) {
      const count = countToken(code, api);
      if (count > 0) hits[api] = count;
    }
    if (Object.keys(hits).length === 0) continue;
    if (isTestFile(rel)) testHits.set(rel, hits);
    else productionHits.push(`${rel}: ${JSON.stringify(hits)}`);
  }
  assert.deepEqual(productionHits, [], "production must open encrypted containers through our OLE2 reader");
  assert.deepEqual(
    [...testHits.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    [...TEST_EXCEPTIONS.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    "test-only direct container API use must match the explicit exception list exactly",
  );
});

test("production encrypted XLSX paths use our OLE2 reader and ooxml_crypto", () => {
  const xlsx = stripRustComments(read("crates/consorsoffice-formats/src/sheet_engine/codec_xlsx.rs"));
  for (const needle of [
    "crate::verify_encrypted_ooxml_container(bytes)?",
    "crate::ooxml_crypto::decrypt_ooxml(bytes, password)?",
    "crate::ooxml_crypto::encrypt_ooxml_agile(&plain, password)",
  ]) {
    assert.ok(xlsx.includes(needle), `codec_xlsx.rs must keep ${needle}`);
  }
  const crypto = stripRustComments(read("crates/consorsoffice-formats/src/ooxml_crypto.rs"));
  assert.match(
    crypto,
    /pub\(crate\) fn unpack_offcrypto_streams\([\s\S]*?Ole2ContainerCodec::unpack\(ole2_bytes\)/,
    "unpack_offcrypto_streams reads streams through our OLE2 reader",
  );
});

test("ZIP partial recompression keeps replace_entry_verified safety contract", () => {
  const all = [...rustFiles(path.join(REPO, "crates")), ...rustFiles(path.join(REPO, "apps"))]
    .filter((rel) => !isTestFile(rel));
  const trustedCallSites = [];
  const verifiedCallSites = [];
  for (const rel of all) {
    const code = stripRustComments(read(rel));
    for (const match of code.matchAll(/ZipArchiveCodec::replace_entry(?:_verified)?\s*\(/g)) {
      const call = match[0].includes("_verified") ? verifiedCallSites : trustedCallSites;
      call.push(rel);
    }
  }
  assert.deepEqual(
    trustedCallSites,
    [],
    "production code does not invoke untrusted replace_entry after removing legacy engine sidecar injection",
  );
  assert.deepEqual(verifiedCallSites, [], "no production untrusted package path needs verified mode yet");

  const zip = stripRustComments(read("crates/consorsoffice-formats/src/zip_codec.rs"));
  assert.match(
    zip,
    /pub\(crate\) fn replace_entry_verified\([\s\S]*?Self::replace_entry_impl\(bytes, target, new_data, policy, true\)/,
    "replace_entry_verified enables inflate+CRC verification for copied Deflate entries",
  );
  assert.match(
    zip,
    /else if verify_copied_entries \{\s*Self::verify_copied_deflate_entry\(record, payload, policy\)\?;/,
    "verified mode inflates and CRC-checks copied Deflate entries",
  );
  const tests = read("crates/consorsoffice-formats/src/zip_codec/tests.rs");
  assert.match(
    tests,
    /fn replace_entry_verified_inflates_and_crc_checks_copied_deflate_entries\(\)/,
    "verified mode tamper test is pinned",
  );
});
