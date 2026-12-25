import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { auditDocsSite } from "./docs-site-contract.mjs";
import { codeBlockLocale } from "../docs-site/src/data/code-block-locale.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PNG = (() => {
  const buf = Buffer.alloc(24);
  Buffer.from("89504e470d0a1a0a", "hex").copy(buf, 0);
  buf.writeUInt32BE(1, 16);
  buf.writeUInt32BE(1, 20);
  return buf;
})();
const ICO = Buffer.from([0, 0, 1, 0, 1, 0, 1, 1, 0, 0, 0, 0]);
const WEBP = Buffer.from("RIFF$\0\0\0WEBPVP8X", "binary");
const MP4 = Buffer.from([0, 0, 0, 12, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
const WEBM = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x02, 0x03, 0x04]);
const GIF = Buffer.concat([Buffer.from("GIF89a", "ascii"), Buffer.from([1, 0, 1, 0, 0, 0, 0])]);

const SHOTS = [{ id: "hero" }];
const CLIPS = [{ id: "demo", gifName: "demo.gif" }];
const RELEASE_ASSETS = ["fixture-setup.exe"];

function fixtureFiles() {
  const pkg = {
    name: "docs-site-fixture",
    version: "0.0.1",
    private: true,
    type: "module",
    scripts: { build: "astro build" },
    devDependencies: { dep: "^1.0.0" },
  };
  const devDependencies = pkg.devDependencies;
  const lock = {
    name: pkg.name,
    version: pkg.version,
    lockfileVersion: 3,
    requires: true,
    packages: {
      "": { name: pkg.name, version: pkg.version, devDependencies },
      "node_modules/dep": {
        version: "1.0.0",
        resolved: "https://registry.npmjs.org/dep/-/dep-1.0.0.tgz",
        integrity: "sha512-fixture",
      },
    },
  };
  const files = {
    "docs-site/.gitignore": "dist/\n.astro/\nnode_modules/\n.env\n",
    "docs-site/package.json": `${JSON.stringify(pkg, null, 2)}\n`,
    "docs-site/package-lock.json": `${JSON.stringify(lock, null, 2)}\n`,
    "docs-site/tsconfig.json": `${JSON.stringify({ extends: "astro/tsconfigs/strict", include: [".astro/types.d.ts", "**/*"], exclude: ["dist"] }, null, 2)}\n`,
    "docs-site/astro.config.mjs": [
      'const SITE_ORIGIN = "https://example.invalid";',
      'const BASE_PATH = "/Docs";',
      "const SITE_URL = `${SITE_ORIGIN}${BASE_PATH}`;",
      "export default {",
      "  site: SITE_ORIGIN,",
      "  base: BASE_PATH,",
      '  css: ["./src/styles/site.css"],',
      "  head: [",
      '    { tag: "link", attrs: { href: `${BASE_PATH}/favicon.png` } },',
      '    { tag: "meta", attrs: { content: `${SITE_URL}/og.png` } },',
      "  ],",
      "};",
      "",
    ].join("\n"),
    "docs-site/src/styles/site.css": ":root { color-scheme: light dark; }\n",
    "docs-site/public/robots.txt": "User-agent: *\nAllow: /\n\nSitemap: https://example.invalid/Docs/sitemap-index.xml\n",
    "docs-site/public/favicon.ico": ICO,
    "docs-site/public/favicon.png": PNG,
    "docs-site/public/og.png": PNG,
    "docs-site/src/assets/logo.png": PNG,
    "docs-site/src/integrations/internal-links.mjs": 'export const SITE_ORIGIN = "https://example.invalid";\nexport const SITE_BASE = "/Docs";\n',
    "docs-site/src/components/Landing.astro": '<section id="download">Download</section>\n',
    "docs-site/src/components/SiteJsonLd.astro": "const SITE_URL = 'https://example.invalid/Docs';\n",
    "docs-site/src/content.config.ts": [
      'import { docsLoader, i18nLoader } from "@astrojs/starlight/loaders";',
      'import { docsSchema, i18nSchema } from "@astrojs/starlight/schema";',
      "export const collections = {",
      "  docs: defineCollection({ loader: docsLoader(), schema: docsSchema() }),",
      "  i18n: defineCollection({ loader: i18nLoader(), schema: i18nSchema() }),",
      "};",
      "",
    ].join("\n"),
    "docs-site/src/content/i18n/en.json": `${JSON.stringify({
      "expressiveCode.copyButtonCopied": "Copied!",
      "expressiveCode.copyButtonTooltip": "Copy to clipboard",
      "expressiveCode.terminalWindowFallbackTitle": "Terminal window",
    }, null, 2)}\n`,
    "docs-site/src/data/nav.ts": [
      "export const NAV = [",
      "  {",
      "    label: { ko: '기능', en: 'Features' },",
      "    links: [",
      "      { slug: 'features/overview', label: { ko: '개요', en: 'Overview' }, icon: 'M4 4H10V10H4Z' },",
      "    ],",
      "  },",
      "];",
      "",
    ].join("\n"),
    "docs-site/src/data/formats.ts": "export const FORMAT_ROWS = [\n  { name: 'DOCX', read: 'supported', write: 'supported', roundTrip: 'supported', note: { ko: '문서', en: 'Document' } },\n];\n",
    "docs-site/src/data/site.ts": [
      "const GITHUB_URL = 'https://github.com/example/fixture';",
      "const RELEASES_URL = `${GITHUB_URL}/releases`;",
      "const LATEST = `${RELEASES_URL}/latest/download`;",
      "export const DOWNLOADS = {",
      "  setup: `${LATEST}/fixture-setup.exe`,",
      "  checksums: `${LATEST}/SHA256SUMS.txt`,",
      "};",
      "",
    ].join("\n"),
    "docs-site/src/content/docs/index.mdx": '---\ntitle: "홈"\ndescription: "홈 설명"\ntemplate: splash\n---\n\nHome.\n',
    "docs-site/src/content/docs/en/index.mdx": '---\ntitle: "Home"\ndescription: "Home description"\ntemplate: splash\n---\n\nHome.\n',
    "docs-site/src/content/docs/features/overview.mdx": '---\ntitle: "개요"\ndescription: "개요 설명"\n---\n\n## 개요\n\n[홈](/#download)\n',
    "docs-site/src/content/docs/en/features/overview.mdx": '---\ntitle: "Overview"\ndescription: "Overview description"\n---\n\n## Overview\n\n[Home](/en/#download)\n',
  };
  for (const shot of SHOTS) {
    for (const theme of ["light", "dark"]) {
      files[`docs-site/public/media/shots/${shot.id}-${theme}.png`] = PNG;
      files[`docs-site/public/media/shots/${shot.id}-${theme}.webp`] = WEBP;
      files[`docs-site/public/media/shots/${shot.id}-${theme}-800.webp`] = WEBP;
    }
  }
  for (const clip of CLIPS) {
    for (const stem of [clip.id, `${clip.id}-dark`]) {
      files[`docs-site/public/media/clips/${stem}.mp4`] = MP4;
      files[`docs-site/public/media/clips/${stem}.webm`] = WEBM;
      files[`docs-site/public/media/clips/${stem}.webp`] = WEBP;
    }
    files[`docs-site/public/media/clips/${clip.gifName}`] = GIF;
  }
  return files;
}

function withFixture(options, callback) {
  const { files = {}, remove = [], untracked = {} } = options;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "docs-site-contract-"));
  try {
    const base = fixtureFiles();
    const trackedFiles = [...new Set([...Object.keys(base), ...Object.keys(files)])].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    for (const rel of remove) delete base[rel];
    Object.assign(base, files);
    for (const [rel, content] of Object.entries(base)) {
      const full = path.join(root, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content);
    }
    for (const [rel, content] of Object.entries(untracked)) {
      const full = path.join(root, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content);
    }
    return callback(root, trackedFiles);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const auditFixture = (options = {}) =>
  withFixture(options, (root, trackedFiles) => auditDocsSite(root, { trackedFiles, shots: SHOTS, clips: CLIPS, releaseAssets: RELEASE_ASSETS }));

test("the repository docs-site tree satisfies the tracked-file, manifest, page, link and media contract", () => {
  const audit = auditDocsSite(REPO);
  assert.deepEqual(audit.problems, []);
  assert.equal(audit.summary.trackedFiles, audit.summary.diskFiles);
  assert.equal(audit.summary.pages, 34);
  assert.equal(audit.summary.navLinks, 16);
  assert.equal(audit.summary.shots, 10);
  assert.equal(audit.summary.clips, 11);
  assert.equal(audit.summary.mediaFiles, 131);
  assert.ok(audit.summary.sourceLinks >= 40, `checked ${audit.summary.sourceLinks} internal source links`);
});

test("code blocks use the Korean root locale for Korean pages and English for /en pages", () => {
  for (const file of [
    { path: "/repo/docs-site/src/content/docs/features/document.md" },
    { path: "C:\\repo\\docs-site\\src\\content\\docs\\features\\document.md" },
    { path: "/repo/docs-site/src/content/docs/index.mdx" },
    { path: "/ConsorsOffice/features/document/" },
    { url: new URL("https://example.invalid/ConsorsOffice/features/document/") },
  ]) {
    assert.equal(codeBlockLocale(file), "ko", JSON.stringify(file));
  }
  for (const file of [
    { path: "/repo/docs-site/src/content/docs/en/features/document.md" },
    { path: "C:\\repo\\docs-site\\src\\content\\docs\\en\\features\\document.md" },
    { path: "/ConsorsOffice/en/features/document/" },
    { url: new URL("https://example.invalid/ConsorsOffice/en/features/document/") },
    { path: "/repo/docs-site/src/content/docs/en/features/with%20space.md" },
  ]) {
    assert.equal(codeBlockLocale(file), "en", JSON.stringify(file));
  }
  assert.equal(codeBlockLocale({}), "ko");
});

test("a clean minimal docs-site fixture passes every contract check", () => {
  const audit = auditFixture();
  assert.deepEqual(audit.problems, []);
  assert.equal(audit.summary.pages, 4);
  assert.equal(audit.summary.navLinks, 1);
  assert.equal(audit.summary.mediaFiles, 13);
});

test("missing, untracked and empty files fail closed", () => {
  const audit = auditFixture({
    remove: ["docs-site/src/styles/site.css"],
    untracked: { "docs-site/.DS_Store": "", "docs-site/notes.txt": "" },
  });
  const has = (text) => assert.ok(audit.problems.some((problem) => problem.includes(text)), `${text}: ${audit.problems.join(" | ")}`);
  has("docs-site/src/styles/site.css: tracked in Git but missing on disk");
  has("docs-site/astro.config.mjs: referenced file ./src/styles/site.css is missing");
  has("docs-site/.DS_Store: on disk but not tracked by Git");
  has("docs-site/.DS_Store: empty file");
});

test("missing pages, anchors, English counterparts and orphan pages fail closed", () => {
  const audit = auditFixture({
    files: {
      "docs-site/src/content/docs/features/overview.mdx": [
        "---",
        'title: "개요"',
        'description: "개요 설명"',
        "---",
        "",
        "## 개요",
        "",
        "[없는 페이지](/features/missing/)",
        "[없는 앵커](/features/overview/#없음)",
        "[같은 쪽](#없는-앵커)",
        "```md",
        "[코드 안 링크](/features/none/)",
        "```",
        "",
      ].join("\n"),
      "docs-site/src/content/docs/orphan.md": '---\ntitle: "고아"\ndescription: "설명"\n---\n\n본문\n',
    },
  });
  const has = (text) => assert.ok(audit.problems.some((problem) => problem.includes(text)), `${text}: ${audit.problems.join(" | ")}`);
  has("features/overview.mdx: internal link page /features/missing/ is missing");
  has("features/overview.mdx: fragment #없음 is missing in features/overview.mdx");
  has("features/overview.mdx: missing fragment #없는-앵커 on the same page");
  has("docs-site/src/content/docs/en/orphan.md: missing English counterpart");
  has("docs-site/src/content/docs/orphan: orphan page is not listed in nav.ts");
  assert.ok(!audit.problems.some((problem) => problem.includes("/features/none/")), "fenced code links must not be parsed");
});

test("manifest drift, bad translations and orphan or missing media fail closed", () => {
  const files = fixtureFiles();
  const pkg = JSON.parse(files["docs-site/package.json"]);
  const lock = JSON.parse(files["docs-site/package-lock.json"]);
  lock.version = "9.9.9";
  delete lock.packages["node_modules/dep"].integrity;
  const audit = auditFixture({
    files: {
      "docs-site/package-lock.json": `${JSON.stringify(lock, null, 2)}\n`,
      "docs-site/src/content/i18n/en.json": `${JSON.stringify({ "expressiveCode.copyButtonTooltip": "Copy" }, null, 2)}\n`,
      "docs-site/src/data/formats.ts": "export const FORMAT_ROWS = [\n  { name: 'DOCX', read: 'maybe', write: 'supported', roundTrip: 'supported', note: { ko: '문서', en: '' } },\n];\n",
      "docs-site/public/media/shots/extra-light.webp": WEBP,
      "docs-site/src/content/docs/features/overview.mdx": '---\ntitle: "개요"\ndescription: "설명"\n---\n\n![그림](shot:unknown)\n\n<Clip id="unknown-clip" label="x" caption="y" />\n',
    },
    remove: ["docs-site/public/media/clips/demo.gif"],
    untracked: { "docs-site/public/extra.txt": "extra\n" },
  });
  const has = (text) => assert.ok(audit.problems.some((problem) => problem.includes(text)), `${text}: ${audit.problems.join(" | ")}`);
  has("docs-site/package-lock.json: root version differs from package.json");
  has("docs-site/package-lock.json: dep has no integrity hash");
  has("docs-site/src/content/i18n/en.json: expressiveCode.copyButtonCopied must be");
  has("docs-site/src/data/formats.ts: unknown read status maybe for DOCX");
  has("docs-site/src/data/formats.ts: missing notes for DOCX");
  has("docs-site/public/media/shots/extra-light.webp: orphan shot media file is not in the manifest");
  has("docs-site/public/media/clips/demo.gif: expected clip media file is missing");
  has("docs-site/public/extra.txt: orphan public file");
  has("features/overview.mdx: shot:unknown is not in the site-media shot manifest");
  has("features/overview.mdx: Clip id unknown-clip is not in the site-media clip manifest");
  assert.equal(pkg.private, true);
});
