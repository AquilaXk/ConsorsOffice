// Key-level ko catalog overrides: unit cases plus the real upstream catalog and built bundle.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { applyKoOverrides, readKoOverrides } from "./hwp-studio-ko-overrides.mjs";
import { UPSTREAM_CHECKOUT_SKIP_REASON } from "./hwp-studio-overrides.mjs";
import { listFiles } from "./check-hwp-studio-bundle.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const UPSTREAM_KO = path.join(REPO, "third_party/rhwp/rhwp-studio/src/i18n/locales/ko.ts");
const HWP_HTML = path.join(REPO, "apps/hwp-studio/index.html");
const BUNDLE = path.join(REPO, "crates/consorsoffice-app/ui/hwp-studio");
const OLD_TERM = "커맨드";
const OLD_PLACEHOLDER = "커맨드 검색";

const PD493_OVERRIDES = {
  "ai.format.bold.off": "진하게 해제",
  "ai.format.bold.on": "진하게",
  "command.format.bold.registryLabel": "진하게",
  "dialog.charShape.buildFontList.tooltip": "진하게",
  "ui.btnBold.tooltip": "진하게 (Ctrl+B)",
  "ui.iconToolbarViewport.tooltip.x408313": "오려 두기 (Ctrl+X)",
};

test("applyKoOverrides replaces only the named value", () => {
  const code = 'const c = {\n  "a.b": "커맨드 검색...",\n  "a.c": "그대로",\n};\n';
  assert.equal(applyKoOverrides(code, { "a.b": "명령 검색…" }), 'const c = {\n  "a.b": "명령 검색…",\n  "a.c": "그대로",\n};\n');
});

test("applyKoOverrides rejects missing and duplicate keys", () => {
  assert.throws(() => applyKoOverrides('  "a": "x",\n', { b: "y" }), /matched 0 times/);
  assert.throws(() => applyKoOverrides('  "a": "x",\n  "a": "z",\n', { a: "y" }), /matched 2 times/);
});

test("ko overrides include PD-493 Hangul wording fixes in alphabetical order", () => {
  const overrides = readKoOverrides(REPO);
  const keys = Object.keys(overrides);
  const sorted = [...keys].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  assert.deepEqual(keys, sorted, "ko-overrides.json keys must stay ASCII alphabetical");
  for (const [key, expected] of Object.entries(PD493_OVERRIDES)) {
    assert.equal(overrides[key], expected, `missing/mismatched override for ${key}`);
  }
  for (const [key, value] of Object.entries(overrides)) {
    assert.equal(typeof value, "string", `override value for ${key} must be a string`);
    assert.ok(value.trim().length > 0, `override value for ${key} must not be empty`);
  }
  assert.equal("dialog.about.notice.text" in overrides, false, "HWP spec notice must stay intact in upstream catalog (PD-542)");
  const html = fs.readFileSync(HWP_HTML, "utf8");
  assert.equal(html.includes('title="오려두기 (Ctrl+X)"'), false, "apps/hwp-studio/index.html should use 오려 두기 (Ctrl+X)");
  assert.ok(html.includes('title="오려 두기 (Ctrl+X)"'), "apps/hwp-studio/index.html should contain title=\"오려 두기 (Ctrl+X)\"");
  assert.equal(html.includes('title="굵게 (Ctrl+B)"'), false, "apps/hwp-studio/index.html should use 진하게 (Ctrl+B)");
  assert.ok(html.includes('title="진하게 (Ctrl+B)"'), "apps/hwp-studio/index.html should contain title=\"진하게 (Ctrl+B)\"");
});

test("overrides leave no 커맨드 in the upstream ko catalog", { skip: !fs.existsSync(UPSTREAM_KO) && UPSTREAM_CHECKOUT_SKIP_REASON }, () => {
  const out = applyKoOverrides(fs.readFileSync(UPSTREAM_KO, "utf8"), readKoOverrides(REPO));
  assert.equal(out.includes(OLD_TERM), false);
  assert.equal(out.includes("토글"), false);
  assert.ok(out.includes("명령 검색…"));
  assert.ok(out.includes("글머리표 적용/해제"));
  assert.ok(out.includes("문단 번호 적용/해제"));
  assert.ok(out.includes('"ui.sbMessage.filePages": "{p1} — {p2}쪽"'));
  assert.ok(out.includes('"ui.sbMessage.filePagesTimed": "{p1} — {p2}쪽 ({p3}ms)"'));
  assert.ok(out.includes('"ui.sbMessage.newDocPages": "새 문서.hwp — {p1}쪽"'));
  assert.ok(out.includes("공개 문서를 참고하여 개발하였습니다"), "upstream ko catalog keeps HWP spec notice");
  for (const [key, expected] of Object.entries(PD493_OVERRIDES)) {
    assert.ok(out.includes(`${JSON.stringify(key)}: ${JSON.stringify(expected)}`), `upstream catalog missing ${key}`);
  }
});

test("built bundle shows 명령 검색… and PD-493 Hangul labels", { skip: !fs.existsSync(path.join(BUNDLE, "index.html")) }, () => {
  const text = listFiles(BUNDLE)
    .filter((rel) => /\.(js|html)$/.test(rel))
    .map((rel) => fs.readFileSync(path.join(BUNDLE, rel), "utf8"))
    .join("\n");
  assert.equal(text.includes(OLD_PLACEHOLDER), false);
  assert.ok(text.includes("명령 검색…"));
  assert.equal(text.includes("{p1} — {p2}페이지"), false);
  assert.ok(text.includes("{p1} — {p2}쪽"));
  assert.equal(text.includes('title="오려두기 (Ctrl+X)"'), false);
  assert.equal(text.includes('title="굵게 (Ctrl+B)"'), false);
  assert.ok(text.includes("진하게 (Ctrl+B)"));
  assert.ok(text.includes("오려 두기 (Ctrl+X)"));
  assert.ok(text.includes("공개 문서를 참고하여 개발하였습니다"), "built bundle retains HWP spec notice in about catalog");
});
