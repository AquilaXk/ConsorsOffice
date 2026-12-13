// The site's media (QA 2026-12-04): the `shot:<id>` images of the docs pages and the README's media point at files that exist, no media file is
// bigger than 5 MiB, and the rehype plugin turns a shot image into one picture with a light and a dark source.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import rehypeShot from "../docs-site/src/integrations/rehype-shot.mjs";
import { SHOT_THEME_SCRIPT } from "../docs-site/src/data/shot-theme.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MEDIA = path.join(ROOT, "docs-site/public/media");
const MAX_BYTES = 5 * 1024 * 1024;

const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? walk(path.join(dir, entry.name)) : [path.join(dir, entry.name)]));

test("a shot image alone in its paragraph becomes a figure with a dark and a light source", () => {
  const image = { type: "element", tagName: "img", properties: { src: "shot:sheet", alt: "표" }, children: [] };
  const tree = { type: "root", children: [{ type: "element", tagName: "p", properties: {}, children: [image] }] };
  rehypeShot()(tree);
  const [figure] = tree.children;
  assert.equal(figure.tagName, "figure");
  const [picture] = figure.children;
  const [dark, light, img] = picture.children;
  assert.equal(dark.properties.srcSet, "/media/shots/sheet-dark.webp");
  assert.equal(dark.properties.media, "(prefers-color-scheme: dark)");
  assert.equal(light.properties.srcSet, "/media/shots/sheet-light.webp");
  assert.equal(img.properties.src, "/media/shots/sheet-light.png");
  assert.equal(img.properties.alt, "표");
  assert.equal(img.properties.loading, "lazy");
});

test("other images and shot images inside a sentence are left alone", () => {
  const plain = { type: "element", tagName: "p", properties: {}, children: [{ type: "element", tagName: "img", properties: { src: "/a.png" }, children: [] }] };
  const inline = { type: "element", tagName: "p", properties: {}, children: [{ type: "text", value: "x " }, { type: "element", tagName: "img", properties: { src: "shot:doc" }, children: [] }] };
  const tree = { type: "root", children: [plain, inline] };
  rehypeShot()(tree);
  assert.deepEqual(tree.children, [plain, inline]);
});

test("the theme script moves the dark source and the lazy tiles with the site's theme", () => {
  assert.match(SHOT_THEME_SCRIPT, /source\[data-eo-dark\]/);
  assert.match(SHOT_THEME_SCRIPT, /img\[data-eo-light\]/);
  assert.match(SHOT_THEME_SCRIPT, /attributeFilter: \['data-theme'\]/);
  assert.doesNotThrow(() => new Function(SHOT_THEME_SCRIPT));
});

test("every shot used by a docs page has its light and dark files", () => {
  const pages = walk(path.join(ROOT, "docs-site/src/content/docs")).filter((file) => /\.mdx?$/.test(file));
  const ids = new Set(pages.flatMap((file) => [...fs.readFileSync(file, "utf8").matchAll(/\]\(shot:([a-z0-9-]+)\)/g)].map((match) => match[1])));
  assert.ok(ids.size >= 8, `the feature pages use ${ids.size} shots`);
  for (const id of ids) {
    for (const theme of ["light", "dark"]) {
      for (const ext of ["webp", "png"]) assert.ok(fs.existsSync(path.join(MEDIA, "shots", `${id}-${theme}.${ext}`)), `${id}-${theme}.${ext}`);
    }
  }
});

test("every media file the README, landing page, or docs clips name exists", () => {
  const readme = fs.readFileSync(path.join(ROOT, "README.md"), "utf8");
  const landing = fs.readFileSync(path.join(ROOT, "docs-site/src/components/Landing.astro"), "utf8");
  const paths = new Set([...readme.matchAll(/docs-site\/public\/media\/[\w./-]+/g)].map((match) => match[0]));
  assert.ok(paths.has("docs-site/public/media/clips/hero.gif"), "the README opens with the GIF");
  for (const gif of ["copilot.gif", "copilot-doc.gif", "copilot-hwp.gif", "copilot-slide.gif"]) {
    assert.ok(paths.has(`docs-site/public/media/clips/${gif}`), `the README shows ${gif}`);
  }
  for (const rel of paths) assert.ok(fs.existsSync(path.join(ROOT, rel)), rel);
  const demosBlock = landing.match(/const demos = \[([\s\S]*?)\];/)?.[1] || "";
  const galleryBlock = landing.match(/const gallery = \[([\s\S]*?)\];/)?.[1] || "";
  const demoIds = new Set([...demosBlock.matchAll(/id:\s*'([a-z0-9-]+)'/g)].map((match) => match[1]));
  const galleryIds = new Set([...galleryBlock.matchAll(/id:\s*'([a-z0-9-]+)'/g)].map((match) => match[1]));
  const allCopilotClipIds = ["copilot", "copilot-doc", "copilot-hwp", "copilot-slide", "copilot-base", "copilot-board", "copilot-pdf"];
  for (const id of allCopilotClipIds) {
    assert.ok(demoIds.has(id), `the landing page demos include ${id}`);
  }
  const nonFeaturedDemoCount = [...demosBlock.matchAll(/id:\s*'([a-z0-9-]+)'/g)].length - [...demosBlock.matchAll(/featured:\s*true/g)].length;
  assert.equal(nonFeaturedDemoCount % 2, 0, "the 2-column landing demos grid has an even number of non-featured tiles");
  for (const id of demoIds) {
    for (const stem of [id, `${id}-dark`]) {
      for (const ext of ["mp4", "webm", "webp"]) {
        assert.ok(fs.existsSync(path.join(MEDIA, "clips", `${stem}.${ext}`)), `landing demo ${stem}.${ext}`);
      }
    }
  }
  assert.ok(galleryIds.size >= 8, `the landing gallery lists ${galleryIds.size} modules`);
  for (const id of galleryIds) {
    for (const theme of ["light", "dark"]) {
      assert.ok(fs.existsSync(path.join(MEDIA, "shots", `${id}-${theme}-800.webp`)), `landing gallery ${id}-${theme}-800.webp`);
    }
  }
  const mdxPages = walk(path.join(ROOT, "docs-site/src/content/docs")).filter((file) => file.endsWith(".mdx"));
  const clipIds = new Set(mdxPages.flatMap((file) => [...fs.readFileSync(file, "utf8").matchAll(/<Clip\b[^>]*\bid="([a-z0-9-]+)"/g)].map((match) => match[1])));
  for (const id of allCopilotClipIds) {
    assert.ok(clipIds.has(id), `the copilot docs pages embed ${id}`);
  }
  for (const relDoc of ["docs-site/src/content/docs/features/copilot.mdx", "docs-site/src/content/docs/en/features/copilot.mdx"]) {
    const body = fs.readFileSync(path.join(ROOT, relDoc), "utf8");
    for (const id of allCopilotClipIds) {
      assert.match(body, new RegExp(`<Clip\\b[^>]*\\bid="${id}"`), `${relDoc} embeds ${id}`);
    }
  }
  for (const id of clipIds) {
    for (const stem of [id, `${id}-dark`]) {
      for (const ext of ["mp4", "webm", "webp"]) {
        assert.ok(fs.existsSync(path.join(MEDIA, "clips", `${stem}.${ext}`)), `${stem}.${ext}`);
      }
    }
  }
});

test("a clip comes in mp4, webm and a poster for both themes, each video under 600 kB, and no media file is over 5 MiB", () => {
  const clips = fs.readdirSync(path.join(MEDIA, "clips")).filter((name) => name.endsWith(".mp4")).map((name) => name.slice(0, -4));
  assert.ok(clips.length >= 6, "three clips in two themes at least");
  for (const id of clips.filter((name) => !name.endsWith("-dark"))) assert.ok(clips.includes(`${id}-dark`), `${id} has a dark clip`);
  for (const id of clips) {
    for (const ext of ["mp4", "webm", "webp"]) assert.ok(fs.existsSync(path.join(MEDIA, "clips", `${id}.${ext}`)), `${id}.${ext}`);
    for (const ext of ["mp4", "webm"]) assert.ok(fs.statSync(path.join(MEDIA, "clips", `${id}.${ext}`)).size <= 600 * 1000, `${id}.${ext} is over 600 kB`);
  }
  for (const file of walk(MEDIA)) assert.ok(fs.statSync(file).size <= MAX_BYTES, `${path.relative(ROOT, file)} is over 5 MiB`);
});
