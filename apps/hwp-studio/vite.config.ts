/**
 * ConsorsOffice self-contained build of apps/hwp-studio powered by vendored hwp2x v0.5.4 WASM
 * (vendor/hwp2x-core). Required MIT UI/editor sources live in ./src/upstream, ConsorsOffice
 * overlay/bridge modules live in ./src, and static assets live in ./static.
 *
 * Output: crates/consorsoffice-app/ui/hwp-studio (generated, not tracked).
 */
import { defineConfig, normalizePath } from 'vite';
import type { Plugin, UserConfig } from 'vite';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';

const here = import.meta.dirname;
const repoRoot = resolve(here, '../..');
const overlaySrc = resolve(here, 'src');
const upstreamSrcDefault = resolve(overlaySrc, 'upstream');
const staticDir = resolve(here, 'static');
const fontsDir = resolve(repoRoot, 'assets/fonts');

function listFiles(dir: string, extension: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(extension) && statSync(resolve(dir, name)).isFile())
    .sort((a, b) => a.localeCompare(b));
}

function walkRelativeFiles(dir: string, base = dir): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = resolve(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkRelativeFiles(full, base));
    else if (entry.isFile()) out.push(normalizePath(relative(base, full)));
  }
  return out.sort((a, b) => a.localeCompare(b));
}

const bundledFontFiles = listFiles(fontsDir, '.woff2').map((name) => `fonts/${name}`);

export interface StudioViteOptions {
  upstreamSrc: string;
  vendorWasm: string;
  outDir: string;
  version: string;
}

function findOverlayFile(relNoLeadingSlash: string): string | null {
  const base = resolve(overlaySrc, relNoLeadingSlash);
  for (const candidate of [base, `${base}.ts`, `${base}.js`, resolve(base, 'index.ts')]) {
    const norm = normalizePath(candidate);
    if (!norm.startsWith(`${normalizePath(overlaySrc)}/upstream/`) && existsSync(candidate) && statSync(candidate).isFile()) {
      return norm;
    }
  }
  return null;
}

/**
 * Automatically maps any `@/...` or relative import inside `src/upstream/` to `src/<rel>` when
 * an overlay/bridge file exists at that path, unless the import explicitly used `@upstream/...`
 * or originated from the overlay file itself.
 */
function consorsOfficeOverlays(upstreamSrc: string): Plugin {
  const normUpstream = `${normalizePath(upstreamSrc)}/`;
  const normOverlay = `${normalizePath(overlaySrc)}/`;
  return {
    name: 'consorsoffice-overlays',
    enforce: 'pre',
    async resolveId(source, importer) {
      if (!importer || source.startsWith('@upstream/')) return null;
      const rawSource = source.split('?')[0].replaceAll('\\', '/');
      const normImporter = normalizePath(importer.split('?')[0]);
      let relFromUpstream: string | null = null;
      if (rawSource.startsWith('@/')) {
        relFromUpstream = rawSource.slice(2);
      } else if (rawSource.startsWith(normUpstream)) {
        relFromUpstream = rawSource.slice(normUpstream.length);
      } else if (rawSource.startsWith('.')) {
        const target = normalizePath(resolve(dirname(normImporter), rawSource));
        if (target.startsWith(normUpstream)) {
          relFromUpstream = target.slice(normUpstream.length);
        } else if (target.startsWith(normOverlay) && !existsSync(target) && !existsSync(`${target}.ts`)) {
          // Overlay file importing a sibling upstream module via relative path
          const upRel = target.slice(normOverlay.length);
          for (const cand of [resolve(upstreamSrc, upRel), resolve(upstreamSrc, `${upRel}.ts`), resolve(upstreamSrc, `${upRel}.js`)]) {
            if (existsSync(cand) && statSync(cand).isFile()) return normalizePath(cand);
          }
        }
      }
      if (!relFromUpstream) return null;
      const overlayHit = findOverlayFile(relFromUpstream);
      if (overlayHit && overlayHit !== normImporter) return overlayHit;
      return null;
    },
  };
}

/**
 * Rewrites any external CDN URL literals inside generated font-rule projections to an inert scheme
 * so the bundle contains zero external URLs.
 */
function neutralizeExternalFontUrls(): Plugin {
  return {
    name: 'consorsoffice-neutralize-external-font-urls',
    enforce: 'pre',
    transform(code, id) {
      if (!normalizePath(id).includes('/core/generated/font-rule-projections/')) return null;
      const inert = code
        .replace(/https?:\/\/cdn\.jsdelivr\.net\//g, 'blocked-external-font:')
        .replace(/https?:\/\//g, 'blocked-external-font://');
      return { code: inert, map: null };
    },
  };
}

/** Emits non-bundled static files (init scripts, print surface, icon sprites) and OFL fonts. */
function consorsOfficeStaticAssets(): Plugin {
  const emit = (
    ctx: { emitFile: (file: { type: 'asset'; fileName: string; source: Buffer }) => string },
    fileName: string,
    file: string,
  ) => {
    ctx.emitFile({ type: 'asset', fileName, source: readFileSync(file) });
  };
  return {
    name: 'consorsoffice-static-assets',
    generateBundle(_options, bundle) {
      for (const file of Object.values(bundle)) {
        if (file.type === 'asset' && file.fileName.endsWith('.css') && typeof file.source === 'string') {
          file.source = file.source.replaceAll('url(/images/', 'url(../images/');
        }
      }
      for (const rel of walkRelativeFiles(staticDir)) {
        emit(this, rel, resolve(staticDir, rel));
      }
      for (const name of listFiles(fontsDir, '.woff2')) {
        emit(this, `fonts/${name}`, resolve(fontsDir, name));
      }
      for (const name of listFiles(resolve(fontsDir, 'licenses'), '.txt')) {
        emit(this, `fonts/licenses/${name}`, resolve(fontsDir, 'licenses', name));
      }
    },
  };
}

export function buildStudioViteConfig(opts: StudioViteOptions): UserConfig {
  const upstreamSrc = resolve(opts.upstreamSrc);
  const vendorWasm = resolve(opts.vendorWasm);
  const outDir = resolve(opts.outDir);

  return {
    base: './',
    root: here,
    publicDir: false,
    // No ambient VITE_* environment variable reaches the client bundle.
    envPrefix: [],
    cacheDir: resolve(here, 'node_modules/.vite'),
    plugins: [
      consorsOfficeOverlays(upstreamSrc),
      neutralizeExternalFontUrls(),
      consorsOfficeStaticAssets(),
    ],
    define: {
      __APP_VERSION__: JSON.stringify(opts.version),
      __EO_BUNDLED_FONT_FILES__: JSON.stringify(bundledFontFiles),
    },
    resolve: {
      alias: [
        { find: '@wasm/hwp2x.js', replacement: vendorWasm },
        { find: /^@noble\/hashes\/(.*)$/, replacement: `${resolve(here, 'node_modules/@noble/hashes')}/$1` },
        { find: '@upstream', replacement: upstreamSrc },
        { find: '@', replacement: upstreamSrc },
      ],
    },
    build: {
      outDir,
      emptyOutDir: true,
      sourcemap: false,
      chunkSizeWarningLimit: 4000,
      target: 'es2022',
    },
    server: {
      host: '127.0.0.1',
      port: 7711,
      fs: { allow: [here, resolve(vendorWasm, '..'), fontsDir] },
    },
  };
}

export default defineConfig(() => {
  const hwp2xPkg = JSON.parse(readFileSync(resolve(repoRoot, 'vendor/hwp2x-core/package.json'), 'utf-8'));
  return buildStudioViteConfig({
    upstreamSrc: upstreamSrcDefault,
    vendorWasm: resolve(repoRoot, 'vendor/hwp2x-core/hwp2x.js'),
    outDir: resolve(repoRoot, 'crates/consorsoffice-app/ui/hwp-studio'),
    version: String(hwp2xPkg.version),
  });
});
