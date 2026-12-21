/**
 * Isolated candidate Vite config for semi-automated rhwp upstream bump probing.
 *
 * Keeps apps/hwp-studio/vite.config.ts strictly bound to the pinned checkout and vendored WASM,
 * while letting scripts/rhwp-bump-check.mjs build a candidate rhwp WASM + rhwp-studio bundle into
 * an isolated staging directory without touching tracked files or crates/consorsoffice-app/ui/hwp-studio.
 */
import { existsSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { defineConfig } from 'vite';
import { buildStudioViteConfig } from './vite.config.ts';

function requireAbsolutePath(name: string): string {
  const raw = process.env[name];
  if (!raw || !isAbsolute(raw)) {
    throw new Error(`${name} must be set to an absolute path for candidate bundle builds`);
  }
  return resolve(raw);
}

const upstreamStudio = requireAbsolutePath('EO_RHWP_CANDIDATE_UPSTREAM_DIR');
const candidateWasmDir = requireAbsolutePath('EO_RHWP_CANDIDATE_WASM_DIR');
const outDir = requireAbsolutePath('EO_RHWP_CANDIDATE_OUT_DIR');
const version = process.env.EO_RHWP_CANDIDATE_VERSION ?? '';

if (!/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(version)) {
  throw new Error(`EO_RHWP_CANDIDATE_VERSION must be x.y.z (received ${JSON.stringify(version)})`);
}

const vendorWasm = resolve(candidateWasmDir, 'rhwp.js');
if (!existsSync(vendorWasm)) {
  throw new Error(`Candidate WASM entry is missing: ${vendorWasm}`);
}
if (!existsSync(resolve(upstreamStudio, 'src'))) {
  throw new Error(`Candidate rhwp-studio src directory is missing: ${upstreamStudio}`);
}

export default defineConfig(
  buildStudioViteConfig({
    upstreamStudio,
    vendorWasm,
    outDir,
    version,
    verifyBaseline: false,
  }),
);
