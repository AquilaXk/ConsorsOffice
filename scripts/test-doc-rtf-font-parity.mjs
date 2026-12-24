// PD-621: the PD-380 RTF font contract tests compare against stored files written by real programs,
// not only the hand-written control word patterns: two Word corpus RTF files and an output saved from
// the installed open-source word processor. This guard keeps the fixtures and the test references in place.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readText } from "./test-support/read-text.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readText(path.join(REPO, rel));
const readFixture = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");
const WORD_EN = "fixtures/real-corpus/rtf/rtf-014.rtf";
const WORD_CJK = "fixtures/real-corpus/rtf/rtf-015.rtf";
const OPEN_WRITER = "crates/consorsoffice-formats/tests/fixtures/rtf/open_writer_sample.rtf";

test("the stored Word corpus RTF files carry the real script-type words", () => {
  const latin = readFixture(WORD_EN);
  assert.ok(latin.includes(String.raw`\rtlch\fcs1 \af31507\afs22\alang1025`));
  assert.ok(latin.includes(String.raw`\ltrch\fcs0 \f31506\fs22`));
  assert.equal(latin.includes(String.raw`\dbch\af`), false, "rtf-014 has no double-byte face");

  const cjk = readFixture(WORD_CJK);
  assert.ok(cjk.includes(String.raw`\rtlch\fcs1 \af31507\afs22\alang1025`));
  assert.ok(cjk.includes(String.raw`\loch\af11\hich\af11\dbch\af11`));
  assert.ok(cjk.includes(String.raw`\loch\af11\hich\af11\dbch\f11`));
  assert.ok(cjk.includes(String.raw`\loch\af15\hich\af15\dbch\af15`));
  assert.ok(cjk.includes(String.raw`\loch\af15\hich\af15\dbch\f15`));
  assert.ok(cjk.includes(String.raw`\loch\af3\dbch\af31506\hich\f3`));
});

test("the stored open-source writer fixture carries the exported paragraph and run pattern", () => {
  const rtf = readFixture(OPEN_WRITER);
  assert.ok(rtf.startsWith(String.raw`{\rtf1\ansi\deff4\adeflang1025`));
  assert.ok(rtf.includes(String.raw`\rtlch\af8\afs24`));
  assert.ok(rtf.includes(String.raw`\ltrch\hich\af4\afs22`));
  assert.ok(rtf.includes(String.raw`\dbch\af6\langfe1042`));
  assert.ok(rtf.includes(String.raw`\loch\f4\fs22`));
  assert.ok(rtf.includes(String.raw`\hich\afs22\dbch\af7\loch\fs22`));
  assert.ok(rtf.includes(String.raw`\loch\af4\hich\af4\dbch\f7\fs22`));
  assert.ok(rtf.includes(String.raw`\u-15032\'3f`), "the Hangul run is stored as Unicode escapes");
});

test("the PD-380 test file decodes the stored program outputs directly", () => {
  const source = read("crates/consorsoffice-formats/tests/format_doc/rtf_af_context_pd380.rs");
  for (const rel of [WORD_EN, WORD_CJK]) {
    assert.ok(source.includes(rel), `the test reads ${rel}`);
  }
  assert.ok(source.includes("tests/fixtures/rtf/open_writer_sample.rtf"));
  for (const name of [
    "a_stored_word_document_does_not_turn_the_complex_script_face_into_east_asian",
    "a_stored_word_document_with_east_asian_text_reads_its_double_byte_faces",
    "a_stored_open_writer_document_reads_its_named_faces_by_text_type",
  ]) {
    assert.match(source, new RegExp(`fn ${name}\\(`), `the stored-file test ${name} exists`);
  }
  assert.equal(/std::process::Command/.test(source), false, "the tests decode stored files and run no external program");
});

test("PD-621 and PD-380 record the stored-file comparison", () => {
  const policy = read("docs/policy-decisions.md");
  const start = policy.indexOf("## PD-621");
  assert.ok(start >= 0, "PD-621 is recorded");
  const decision = policy.slice(start, policy.indexOf("\n## PD-", start + 1) < 0 ? undefined : policy.indexOf("\n## PD-", start + 1));
  for (const token of [WORD_EN, WORD_CJK, "open_writer_sample.rtf", "한국어판 Word"]) {
    assert.ok(decision.includes(token), `PD-621 mentions ${token}`);
  }
  const pd380Start = policy.indexOf("## PD-380");
  const pd380End = policy.indexOf("## PD-381", pd380Start);
  assert.ok(pd380Start >= 0 && pd380End > pd380Start);
  const pd380 = policy.slice(pd380Start, pd380End);
  assert.ok(pd380.includes("PD-621"), "PD-380 points to PD-621");
  assert.equal(pd380.includes("저장소에 RTF 표본이 없고"), false, "PD-380 no longer claims the repository has no RTF sample");
});
