// Korean catalog wording checks for apps/hwp-studio (PD-493, PD-542) and built bundle.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { listFiles } from "./check-hwp-studio-bundle.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const KO_CATALOG = path.join(REPO, "apps/hwp-studio/src/upstream/i18n/locales/ko.ts");
const HWP_HTML = path.join(REPO, "apps/hwp-studio/index.html");
const BUNDLE = path.join(REPO, "crates/consorsoffice-app/ui/hwp-studio");
const OLD_TERM = "커맨드";
const OLD_PLACEHOLDER = "커맨드 검색";

const PD493_LABELS = {
  "ai.format.bold.off": "진하게 해제",
  "ai.format.bold.on": "진하게",
  "command.format.bold.registryLabel": "진하게",
  "dialog.charShape.buildFontList.tooltip": "진하게",
  "ui.btnBold.tooltip": "진하게 (Ctrl+B)",
  "ui.iconToolbarViewport.tooltip.x408313": "오려 두기 (Ctrl+X)",
};

test("hwp-studio index.html carries PD-493 official Hangul labels", () => {
  const html = fs.readFileSync(HWP_HTML, "utf8");
  assert.equal(html.includes('title="오려두기 (Ctrl+X)"'), false, "apps/hwp-studio/index.html should use 오려 두기 (Ctrl+X)");
  assert.ok(html.includes('title="오려 두기 (Ctrl+X)"'), 'apps/hwp-studio/index.html should contain title="오려 두기 (Ctrl+X)"');
  assert.equal(html.includes('title="굵게 (Ctrl+B)"'), false, "apps/hwp-studio/index.html should use 진하게 (Ctrl+B)");
  assert.ok(html.includes('title="진하게 (Ctrl+B)"'), 'apps/hwp-studio/index.html should contain title="진하게 (Ctrl+B)"');
});

test("baked ko catalog leaves no 커맨드/토글 and keeps PD-493 wording without obsolete spec notice", () => {
  const out = fs.readFileSync(KO_CATALOG, "utf8");
  assert.equal(out.includes(OLD_TERM), false);
  assert.equal(out.includes("토글"), false);
  assert.ok(out.includes("명령 검색…"));
  assert.ok(out.includes("글머리표 적용/해제"));
  assert.ok(out.includes("문단 번호 적용/해제"));
  assert.ok(out.includes('"ui.sbMessage.filePages": "{p1} — {p2}쪽"'));
  assert.ok(out.includes('"ui.sbMessage.filePagesTimed": "{p1} — {p2}쪽 ({p3}ms)"'));
  assert.ok(out.includes('"ui.sbMessage.newDocPages": "새 문서.hwp — {p1}쪽"'));
  assert.equal(out.includes("공개 문서를 참고하여 개발하였습니다"), false, "ko catalog carries no obsolete spec notice");
  for (const [key, expected] of Object.entries(PD493_LABELS)) {
    assert.ok(out.includes(`${JSON.stringify(key)}: ${JSON.stringify(expected)}`), `ko catalog missing ${key}`);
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
  assert.equal(text.includes("공개 문서를 참고하여 개발하였습니다"), false, "built bundle carries no obsolete spec notice");
});
