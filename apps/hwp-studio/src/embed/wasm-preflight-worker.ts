// ConsorsOffice: Web Worker entry point for pre-load HWP/HWPX structural bomb & memory preflight.
import { analyzeDocumentPreflight, type WasmPreflightOptions } from './wasm-preflight.ts';

interface PreflightWorkerRequest {
  data: Uint8Array;
  options?: WasmPreflightOptions;
}

self.onmessage = async (event: MessageEvent<PreflightWorkerRequest>) => {
  try {
    const { data, options } = event.data;
    const result = await analyzeDocumentPreflight(data, options);
    self.postMessage({ result });
  } catch (error) {
    self.postMessage({
      error: error instanceof Error ? error.message : String(error),
    });
  }
};
