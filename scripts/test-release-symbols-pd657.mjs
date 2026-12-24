// PD-293 / PD-657: release binaries drop their symbol tables and the release workflow keeps no
// symbol files of its own. The switch to retaining symbol-bearing rebuilds waits for a crash report
// that needs symbols; these source contracts keep the strip settings, the Quick Look strip order,
// the release asset list and the documented trigger from drifting.
import assert from "node:assert/strict";
import test from "node:test";
import { PLATFORMS, releaseFileNames } from "./release-assets.mjs";
import { readText } from "./test-support/read-text.mjs";

const read = (rel) => readText(new URL(`../${rel}`, import.meta.url));

function cargoSection(manifest, header) {
  const lines = manifest.split("\n");
  const start = lines.findIndex((line) => line.trim() === header);
  assert.notEqual(start, -1, `${header} exists`);
  const body = [];
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^\[/.test(lines[index].trim())) break;
    body.push(lines[index]);
  }
  return body.join("\n");
}

function markdownSection(markdown, headingStart) {
  const start = markdown.indexOf(headingStart);
  assert.notEqual(start, -1, `${headingStart} exists`);
  const level = headingStart.match(/^#+/)[0].length;
  const next = markdown.indexOf(`\n${"#".repeat(level)} `, start + headingStart.length);
  return markdown.slice(start, next < 0 ? undefined : next);
}

test("release profiles strip symbols while build scripts and Quick Look intermediates keep what they need", () => {
  const root = read("Cargo.toml");
  const release = cargoSection(root, "[profile.release]");
  assert.match(release, /^strip = "symbols"$/m);
  assert.match(release, /^lto = "thin"$/m);
  assert.match(release, /^codegen-units = 1$/m);
  assert.doesNotMatch(release, /panic\s*=\s*"abort"/, "panics stay catchable with unwind");
  assert.match(cargoSection(root, "[profile.release.build-override]"), /^strip = "none"$/m);

  const quicklook = read("apps/quicklook/rust/Cargo.toml");
  const quicklookRelease = cargoSection(quicklook, "[profile.release]");
  assert.match(quicklookRelease, /^strip = "debuginfo"$/m, "the static library is stripped again as a Swift slice");
  assert.doesNotMatch(quicklookRelease, /panic\s*=\s*"abort"/, "the Rust FFI stays catchable with unwind");
  assert.match(cargoSection(quicklook, "[profile.release.build-override]"), /^strip = "none"$/m);
});

test("the Quick Look build strips every Swift slice before lipo or copy and signs after stripping", () => {
  const script = read("scripts/build-quicklook-macos.mjs");
  const body = script.slice(script.indexOf("function buildExtension"));
  const swift = body.indexOf('run("xcrun", [');
  const strip = body.indexOf('run("xcrun", ["strip", output])');
  const copy = body.indexOf("copyFileSync(slices[0], executable)");
  const lipo = body.indexOf('run("lipo"');
  const codesign = body.indexOf('run("codesign"');
  assert.ok(swift > 0 && strip > swift, "strip runs after swiftc");
  assert.ok(copy > strip && lipo > strip, "the single slice copy and lipo run on the stripped slice");
  assert.ok(codesign > copy && codesign > lipo, "codesign runs after the stripped executable is in place");
  assert.equal(script.includes('["strip", "-x"'), false, "the slices get the full strip, not local symbols only");
});

test("the release asset list holds packages, signatures and latest.json but no symbol files", () => {
  const names = releaseFileNames();
  assert.equal(names.length, 17);
  const allowed = /\.(?:dmg|tar\.gz|exe|AppImage|deb|rpm|sig)$|^latest\.json$/;
  for (const name of names) assert.match(name, allowed, name);
  for (const platform of Object.values(PLATFORMS)) {
    for (const asset of platform.assets) {
      assert.doesNotMatch(asset.name, /symbol|\.pdb$|\.dSYM$/i, asset.name);
      assert.match(asset.extension, /^\.(?:dmg|app\.tar\.gz|exe|AppImage|deb|rpm)$/);
    }
  }
  assert.doesNotMatch(read("scripts/release-assets.mjs"), /\.pdb\b|\.dSYM\b|\bdSYM\b/i, "staging knows no symbol files");
});

test("the release workflow uploads only dist assets and has no symbol staging or upload step", () => {
  const workflow = read(".github/workflows/release.yml");
  const uploads = [...workflow.matchAll(/uses: actions\/upload-artifact@[^\n]*\n(?:[ \t]+[^\n]*\n){0,8}/g)];
  const distUploads = uploads.filter((upload) => /^\s+path: dist\/$/m.test(upload[0]));
  assert.equal(distUploads.length, 3, "macOS, Windows and Linux upload their staged assets");
  for (const upload of uploads) assert.doesNotMatch(upload[0], /symbol|\.pdb|\.dSYM/i, "no upload carries symbol files");
  assert.doesNotMatch(workflow, /\.pdb\b|\.dSYM\b|\bdSYM\b|debug-symbols|symbols\.(?:zip|tar|tgz)|upload[^\n]*symbol/i);
});

test("policy decisions pin the stripped release state, the missing symbol archive and the crash trigger", () => {
  const policy = read("docs/policy-decisions.md");
  const pd293 = markdownSection(policy, "## PD-293.");
  assert.match(pd293, /릴리스 프로필 `strip = "debuginfo"`를 `"symbols"`로 바꾼다/);
  assert.match(pd293, /심볼이 필요한 크래시 신고가 들어올 때\(심볼 파일을 따로 보관하는 쪽으로\)/);

  const pd657 = markdownSection(policy, "## PD-657:");
  for (const token of [
    "PD-293",
    'strip = "symbols"',
    "xcrun strip",
    "CARGO_PROFILE_RELEASE_STRIP=debuginfo",
    "심볼 파일을 만들거나 보관하거나 올리는 단계도 없다",
    "심볼이 필요한 크래시 신고",
    "릴리스 자산(`dist/`)에는 심볼 파일을 넣지 않는다",
    "같은 커밋·같은 도구체인",
    "별도 저장소·업로드 경로를 만들지 않는다",
    "Windows `.pdb` 생성·보관 여부와 심볼 보관 위치·기간은 정하지 않았다(미확인)",
  ]) {
    assert.ok(pd657.includes(token), `PD-657 records ${token}`);
  }

  const performance = read("docs/performance.md");
  const limits = markdownSection(performance, "### 8.6 한계");
  assert.ok(limits.includes("PD-293·PD-657"), "performance.md records the symbol retention status");
  assert.match(limits, /심볼 파일은 릴리스 자산\(`dist\/`\)에 넣지 않고 릴리스 때 따로 보관하지도 않는다/);
  assert.ok(limits.includes("CARGO_PROFILE_RELEASE_STRIP=debuginfo"));
});
