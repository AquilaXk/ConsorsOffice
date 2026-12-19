// ConsorsOffice (PD-529): a WASM trap leaves the wasm-bindgen handle borrowed (WasmRefCell), so every
// later method on it throws "recursive use of an object detected". The upstream releaseDocument
// releases font resources before it drops the handle, and that path touches the trapped handle
// (invalidateCanvasMetrics -> selectCanvasMetrics), so it throws before clearing `doc` and leaves the
// poisoned handle parked in the bridge. Detach the handle first, then let releaseDocument clean up.
import type { WasmBridge } from '@/core/wasm-bridge';
import type { HwpDocument } from '@wasm/rhwp.js';

export function dropTrappedDocument(wasm: WasmBridge): void {
  const holder = wasm as unknown as { doc: HwpDocument | null };
  const trapped = holder.doc;
  holder.doc = null;
  if (trapped) {
    try {
      trapped.free();
    } catch {
      /* a trapped handle may refuse to free; dropping the reference is what matters */
    }
  }
  try {
    wasm.releaseDocument();
  } catch (error) {
    console.error('[hwp-wasm-recovery] releasing document resources failed', error);
  }
}
