// ConsorsOffice: WASM entry guard. Embed RPC handlers are queued so two document operations
// never interleave across awaits, and a WASM trap poisons the wasm-bindgen handle into a state
// where every later call fails with "recursive use of an object detected". When that happens the
// document handle is replaced and the last opened bytes are loaded again, while the failing
// request still rejects and the event is recorded so no test can pass over a recovery.
import type { EmbedRpcHandlers } from './rpc-router.ts';
import type { WasmBridge } from '@/core/wasm-bridge';
import { dropTrappedDocument } from '../core/wasm-bridge-recovery.ts';

export interface WasmRecoveryEvent {
  at: string;
  method: string;
  message: string;
  stack: string | null;
  restored: 'bytes' | 'blank' | 'failed';
}

export interface WasmGuardOptions {
  wasm: WasmBridge;
  refreshDocument: () => Promise<void> | void;
}

interface RecoveryWindow extends Window {
  __eoWasmRecoveries?: WasmRecoveryEvent[];
}

const TRAP_PATTERNS = [
  'recursive use of an object detected which would lead to unsafe aliasing in rust',
  'RuntimeError',
  'capacity overflow',
  'panicked at',
  'wasm-bindgen',
  'unreachable executed',
  'memory access out of bounds',
  'null function or function signature mismatch',
  'null reference',
  'index out of bounds: the len is',
];

/** RPCs that resolve a pending promise of an in-flight handler and must not wait behind the queue. */
const QUEUE_BYPASS = new Set(['hostFontsReply']);

export function isWasmTrap(error: unknown): boolean {
  const text = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return TRAP_PATTERNS.some((pattern) => text.includes(pattern));
}

function releaseQuietly(wasm: WasmBridge): void {
  dropTrappedDocument(wasm);
}

let queueTail: Promise<unknown> = Promise.resolve();

function serialize<T>(operation: () => Promise<T> | T): Promise<T> {
  const run = () => Promise.resolve().then(operation);
  const next = queueTail.then(run, run);
  queueTail = next.then(() => undefined, () => undefined);
  return next;
}

export function guardEmbedRpcHandlers(
  handlers: EmbedRpcHandlers,
  options: WasmGuardOptions,
): EmbedRpcHandlers {
  let lastDocument: { bytes: Uint8Array; fileName: string } | null = null;
  let recovering = false;

  const recover = async (method: string, error: unknown): Promise<void> => {
    const event: WasmRecoveryEvent = {
      at: new Date().toISOString(),
      method,
      message: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack ?? null : null,
      restored: 'failed',
    };
    const list = ((window as RecoveryWindow).__eoWasmRecoveries ??= []);
    list.push(event);
    if (recovering) {
      console.error('[hwp-wasm-recovery]', JSON.stringify(event));
      window.dispatchEvent(new CustomEvent('eo-wasm-recovery', { detail: event }));
      return;
    }
    recovering = true;
    try {
      // Detach the trapped handle before releaseDocument touches it: releasing font resources calls
      // back into the document, and a trapped handle throws "recursive use of an object" there,
      // leaving the poisoned handle parked for every later call.
      releaseQuietly(options.wasm);
      try {
        if (lastDocument) {
          options.wasm.loadDocument(lastDocument.bytes.slice(), lastDocument.fileName);
          event.restored = 'bytes';
        } else {
          options.wasm.createNewDocument();
          event.restored = 'blank';
        }
      } catch (reopenError) {
        console.error('[hwp-wasm-recovery] reopening the last document failed', reopenError);
        // A trap inside createNewDocument leaves its half-built handle in the bridge, and a trapped
        // handle answers every later call with "recursive use of an object". Drop it before retrying.
        releaseQuietly(options.wasm);
        try {
          options.wasm.createNewDocument();
          event.restored = 'blank';
        } catch (blankError) {
          releaseQuietly(options.wasm);
          throw blankError;
        }
      }
    } catch (restoreError) {
      event.restored = 'failed';
      console.error('[hwp-wasm-recovery] restore failed', restoreError);
    } finally {
      recovering = false;
    }
    // The restored document is the recovery result; a view refresh can fail on its own without
    // making the document disappear. Report that separately instead of overwriting `restored`.
    if (event.restored !== 'failed') {
      try {
        await options.refreshDocument();
      } catch (refreshError) {
        console.error('[hwp-wasm-recovery] refreshing the restored document failed', refreshError);
      }
    }
    console.error('[hwp-wasm-recovery]', JSON.stringify(event));
    window.dispatchEvent(new CustomEvent('eo-wasm-recovery', { detail: event }));
  };

  const guarded: Record<string, unknown> = {};
  for (const [method, value] of Object.entries(handlers)) {
    if (typeof value !== 'function') {
      guarded[method] = value;
      continue;
    }
    guarded[method] = (...args: unknown[]) => {
      const invoke = async () => {
        try {
          const result = await (value as (...input: unknown[]) => unknown)(...args);
          if (method === 'loadFile' && args[0] instanceof Uint8Array && typeof args[1] === 'string') {
            lastDocument = { bytes: args[0].slice(), fileName: args[1] };
          } else if (method === 'createBlankDocument') {
            lastDocument = null;
          }
          return result;
        } catch (error) {
          if (isWasmTrap(error)) await recover(method, error);
          throw error;
        }
      };
      return QUEUE_BYPASS.has(method) ? invoke() : serialize(invoke);
    };
  }
  return guarded as unknown as EmbedRpcHandlers;
}
