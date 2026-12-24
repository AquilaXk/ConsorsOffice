import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");

const DESKTOP = "crates/consorsoffice-desktop/src";
const incremental = read(`${DESKTOP}/pdf_edit_incremental.rs`);
const forms = read(`${DESKTOP}/pdf_edit_incremental_forms.rs`);
const locks = read(`${DESKTOP}/pdf_edit_incremental_locks.rs`);
const sanitize = read(`${DESKTOP}/pdf_edit_incremental_sanitize.rs`);
const build = read(`${DESKTOP}/pdf_edit_build.rs`);
const carry = read(`${DESKTOP}/pdf_edit_carry.rs`);
const inspect = read(`${DESKTOP}/pdf_edit_inspect.rs`);
const overlay = read(`${DESKTOP}/pdf_edit_overlay.rs`);
const formModel = read(`${DESKTOP}/pdf_edit_forms.rs`);

test("PDF incremental save keeps signed documents intact and verifies the result", () => {
  assert.ok(incremental.includes("/StructTreeRoot"));
  assert.ok(incremental.includes("`/FT /Sig`"));
  assert.match(incremental, /doc_info\.sigs\.sig_field_count == 0 && !doc_info\.sigs\.has_perms/);
  assert.ok(incremental.includes("MSG_SIGNED_LOCKED_EDIT"));
  assert.ok(incremental.includes("MSG_SIGNED_VISUAL_EDIT"));
  assert.ok(incremental.includes("MSG_SIGNED_ADDED_FORM_EDIT"));
  assert.ok(incremental.includes("MSG_SIGNED_FORM_EDIT"));
  assert.ok(incremental.includes("MSG_SIGNED_DANGEROUS_KEPT"));
  assert.match(incremental, /out_bytes\.get\(\.\.orig_len\) != Some\(orig\)/);
  assert.match(incremental, /after\.sigs\.sig_field_count < doc_info\.sigs\.sig_field_count/);
  assert.match(incremental, /after\.sigs\.signed_count < doc_info\.sigs\.signed_count/);
  assert.match(incremental, /doc_info\.sigs\.has_perms && !after\.sigs\.has_perms/);
  assert.match(incremental, /doc_info\.sigs\.doc_mdp_p == Some\(1\)/);
  assert.match(incremental, /doc_info\.sigs\.doc_mdp_p == Some\(2\) && added_new_fields/);
  assert.match(incremental, /!is_signed && dangerous\.has_unsafe_annot_action/);
  assert.match(sanitize, /has_unsafe_annot_action/);
});

test("split and orphan signature fields count once and inherit the parent signature value", () => {
  assert.ok(forms.includes("counted_sig_fields"));
  assert.ok(forms.includes("signature_field_owner"));
  assert.ok(forms.includes("seen_page_annots"));
  assert.match(forms, /if !sigs\.counted_sig_fields\.insert\(id\)/);
  assert.match(forms, /match cur\.get::<Object<'_>>\(b"V"\)/);
  assert.match(forms, /Some\(Object::Null\(_\)\) => break/);
  assert.match(forms, /let Some\(next_id\) = cur\.get_ref\(b"Parent"\)/);
  assert.match(forms, /return Ok\(None\);/);
  assert.ok(forms.includes("never overwriting"));
});

test("damaged signature lock and permission dictionaries fail closed", () => {
  assert.match(locks, /Some\(p\) if \(1\.\.=3\)\.contains\(&p\)/);
  assert.match(locks, /let Some\(action\) = params\.get::<Name<'_>>\(b"Action"\) else \{\s*sigs\.locked_all = true/);
  assert.match(locks, /if !container\.contains_key\(b"Fields"\)/);
  assert.match(locks, /A damaged `\/Lock` dictionary without `\/P` or `\/Action`/);
  assert.match(locks, /Missing or out-of-range certification permission: fail closed/);
  assert.match(locks, /MAX_FORM_FIELDS \* 4/);
});

test("full rewrite reports every signature it cannot carry", () => {
  assert.ok(formModel.includes("Cryptographic `/Sig` byte-range signatures cannot survive object renumbering"));
  assert.ok(carry.includes("catalog_declares_signature"));
  assert.ok(carry.includes("MSG_CATALOG_SIGNATURE"));
  assert.ok(carry.includes("skipped_fields_sentence"));
  assert.match(carry, /전자서명 등 지원하지 않는 양식 필드 \{count\}개는 저장하지 못했습니다\./);
  assert.match(build, /if forms_out\.skipped_fields > 0 \{[\s\S]*?\} else if carry\.catalog_signed\(\)/);
  assert.match(carry, /present\(b"DocMDP"\) \|\| present\(b"UR3"\) \|\| present\(b"UR"\)/);
  assert.match(carry, /SigFlags/);
});

test("empty and damaged PDF inputs and signature form requests are rejected", () => {
  assert.ok(inspect.includes("bytes.is_empty() || !has_header(bytes)"));
  assert.ok(inspect.includes("MSG_UNREADABLE"));
  assert.ok(inspect.includes("MSG_EMPTY"));
  assert.match(inspect, /LoadPdfError::Decryption\(_\) => MSG_ENCRYPTED/);
  assert.match(inspect, /LoadPdfError::Invalid => MSG_UNREADABLE/);
  const hostile = read(`${DESKTOP}/pdf_edit_hostile_tests.rs`);
  for (const name of [
    "files_that_are_not_pdfs_are_refused_with_one_sentence",
    "an_encrypted_file_is_refused_with_the_instruction_however_the_entry_is_spelled",
    "a_file_cut_in_the_middle_of_its_objects_ends_the_same_way",
  ]) {
    assert.ok(hostile.includes(`fn ${name}`), `missing hostile input test: ${name}`);
  }
  assert.match(overlay, /name\.is_empty\(\)/);
  assert.match(overlay, /name\.chars\(\)\.count\(\) > MAX_FORM_NAME_CHARS/);
  assert.match(overlay, /name\.chars\(\)\.any\(char::is_control\)/);
  assert.match(overlay, /trimmed\.chars\(\)\.any\(char::is_control\)/);
});

test("Rust tests pin signature preservation, invalidation, roundtrip, and orphan cases", () => {
  const tests = [
    read(`${DESKTOP}/pdf_edit_incremental_tests.rs`),
    read(`${DESKTOP}/pdf_edit_incremental_edge_tests.rs`),
    read(`${DESKTOP}/pdf_edit_carry_tests.rs`),
    read(`${DESKTOP}/pdf_edit_incremental_sanitize.rs`),
    read("crates/consorsoffice-desktop/tests/desktop/pdf_isolation.rs"),
  ].join("\n");
  for (const name of [
    "preserves_byte_prefix_tags_mcid_and_signature_across_edits",
    "never_overwrites_signature_field_named_applicant_and_updates_split_parent",
    "unsigned_tagged_strips_dangerous_entries_while_signed_locked_warns",
    "signed_doc_with_only_xfa_widget_aa_or_outline_action_keeps_bytes_and_warns",
    "split_signature_field_counts_once_and_orphan_parent_value_is_signed",
    "partial_field_locks_and_doc_mdp_p2_warn_only_when_violated",
    "damaged_signature_locks_fail_closed",
    "a_signature_field_is_reported_and_not_written",
    "catalog_signature_without_page_widget_is_reported",
    "tagged_and_signed_pdf_incremental_save_survives_worker_isolation",
    "hostile_next_cycle_depth_outline_cycle_and_partial_sig_loss_fail_closed",
  ]) {
    assert.ok(tests.includes(`fn ${name}`), `missing signature behaviour test: ${name}`);
  }
});

test("docs, parity, and policy cross references match the signature contract", () => {
  const formatSupport = read("docs/format-support.md");
  assert.ok(formatSupport.includes("/FT /Sig"));
  assert.ok(formatSupport.includes("PD-349"));
  assert.ok(formatSupport.includes("/ByteRange"));
  const architecture = read("docs/architecture.md");
  assert.ok(architecture.includes("/FT /Sig"));
  assert.ok(architecture.includes("pdf_edit_incremental.rs"));
  const productSpec = read("docs/product-spec.md");
  assert.ok(productSpec.includes("/FT /Sig"));
  assert.ok(productSpec.includes("PD-349"));
  const development = read("docs/DEVELOPMENT.md");
  assert.ok(development.includes("/FT /Sig"));
  assert.ok(development.includes("PD-349"));
  const docParity = read("docs/parity/doc.md");
  assert.match(docParity, /\| 삽입 ▸ 텍스트 \| 서명란 \| — \| 범위 밖 \|/);
  const sheetParity = read("docs/parity/sheet.md");
  assert.match(sheetParity, /\| 삽입 ▸ 텍스트 \| WordArt·서명란·개체 \| — \| 범위 밖 \|/);
  const policy = read("docs/policy-decisions.md");
  assert.match(policy, /^## PD-349 /m);
  assert.match(policy, /^## PD-885: /m);
  const pd885 = policy.slice(policy.indexOf("## PD-885: "));
  assert.ok(pd885.includes("PDF"));
  assert.ok(pd885.includes("/FT /Sig"));
  assert.ok(pd885.includes("Fail-Closed"));
  for (const rel of [
    "crates/consorsoffice-desktop/src/pdf_edit_incremental_forms.rs",
    "crates/consorsoffice-desktop/src/pdf_edit_incremental_locks.rs",
    "crates/consorsoffice-desktop/src/pdf_edit_carry.rs",
  ]) {
    assert.ok(pd885.includes(rel), `PD-885 must name ${rel}`);
    assert.ok(fs.existsSync(path.join(REPO, rel)), `referenced file missing: ${rel}`);
  }
});

test("signature contract test is registered in shard weights without orphan entries", () => {
  const weights = JSON.parse(read("scripts/node-test-weights.json"));
  assert.equal(weights["test-digital-signature-contract.mjs"], 1);
  assert.ok(weights["test-webui-pdf-edit.mjs"] > 0);
  assert.ok(fs.existsSync(path.join(REPO, "scripts/test-digital-signature-contract.mjs")));
});
